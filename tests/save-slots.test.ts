import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  SETTLEMENT_TXN_SCHEMA_VERSION,
  classifyStandardLoadResult,
  computeSettlementFingerprint,
  loadWithShadowBackupFallback,
} from '../src/save/atomicStorage';
import {
  ACTIVE_SAVE_SLOT_KEY,
  META_BACKUP_STORAGE_KEY,
  REPLAY_SLOT_STORAGE_KEY,
  RUN_BACKUP_STORAGE_KEY,
  SAVE_SLOT_COUNT,
  SAVE_SLOT_IDS,
  SAVE_STORAGE_SOFT_WARN_CHARS,
  TXN_STORAGE_KEY,
  buildSaveHealthDiagnosticReport,
  classifyCrossTabStorageEvent,
  copySaveSlot,
  createSlotScopedStorage,
  deleteSaveSlot,
  formatSaveHealthDiagnosticText,
  getActiveSaveSlot,
  getSlotStorageKeys,
  inspectSaveSlotsWithUsage,
  isValidSaveSlotId,
  listSaveSlots,
  measureSaveSlotStorageUsage,
  resolveSlotStorageKey,
  setActiveSaveSlot,
  switchSaveSlot,
  type CrossTabStorageEventEffect,
  type SaveHealthDiagnosticReport,
  type SaveSlotId,
} from '../src/save/slots';
import {
  META_SCHEMA_VERSION,
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  clearRunSave,
  commitSettledRunToStorage,
  computeMetaHash,
  createDefaultMetaProgress,
  exportMetaBackupCode,
  importMetaBackupToStorage,
  loadMetaSave,
  loadRunSave,
  mergeMetaFromRun,
  parseBootQuery,
  resolveBootPlan,
  saveMetaProgress,
  saveRunState,
  type MetaProgress,
  type RunPreRunBaseline,
  type StorageLike,
} from '../src/save/storage';
import { findPath } from '../src/sim/dungeon/movement';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type Direction,
  type RunState,
} from '../src/sim/index';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(TEST_DIR, '..');

class TrackedMemoryStorage implements StorageLike {
  public readonly store = new Map<string, string>();
  public getCalls = 0;
  public setCalls = 0;
  public removeCalls = 0;
  public readonly removedKeyLog: string[] = [];
  public readonly setKeyLog: string[] = [];

  public throwOnGet = false;
  public throwOnSet = false;
  public throwOnRemove = false;
  public failOnGetKey: string | null = null;
  public failOnSetKey: string | null = null;
  public failOnRemoveKey: string | null = null;
  public failOnSetCount: number | null = null;

  public resetCounters(): void {
    this.getCalls = 0;
    this.setCalls = 0;
    this.removeCalls = 0;
    this.removedKeyLog.length = 0;
    this.setKeyLog.length = 0;
  }

  public getItem(key: string): string | null {
    this.getCalls += 1;
    if (this.throwOnGet || (this.failOnGetKey !== null && key === this.failOnGetKey)) {
      throw new Error('SecurityError');
    }
    return this.store.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
    this.setCalls += 1;
    this.setKeyLog.push(key);
    if (
      this.throwOnSet ||
      (this.failOnSetKey !== null && key === this.failOnSetKey) ||
      (this.failOnSetCount !== null && this.setCalls === this.failOnSetCount)
    ) {
      throw new Error('QuotaExceededError');
    }
    this.store.set(key, value);
  }

  public removeItem(key: string): void {
    this.removeCalls += 1;
    this.removedKeyLog.push(key);
    if (this.throwOnRemove || (this.failOnRemoveKey !== null && key === this.failOnRemoveKey)) {
      throw new Error('SecurityError');
    }
    this.store.delete(key);
  }
}

function createExploreRun(
  seed: number,
  options?: {
    readonly starterSpecies?: readonly string[];
    readonly maxFloors?: number;
    readonly difficultyId?: string;
  },
): RunState {
  const starterParty = (options?.starterSpecies ?? ['echo_eave', 'corrode_moss']).map(
    (speciesId) => ({ speciesId }),
  );
  return createRun(seed, {
    starterParty,
    maxFloors: options?.maxFloors ?? 5,
    content: CONTENT_PACK,
    ...(options?.difficultyId !== undefined ? { difficultyId: options.difficultyId } : {}),
  });
}

function stepDir(from: { x: number; y: number }, to: { x: number; y: number }): Direction | null {
  if (to.x > from.x) return 'right';
  if (to.x < from.x) return 'left';
  if (to.y > from.y) return 'down';
  if (to.y < from.y) return 'up';
  return null;
}

function advanceRunIntoBattle(seed: number): RunState {
  let state = createExploreRun(seed, {
    starterSpecies: ['echo_eave', 'corrode_moss', 'ember_candle'],
    maxFloors: 5,
  });
  for (let i = 0; i < 120 && state.phase === 'explore'; i += 1) {
    const enc = state.dungeon.encounters.find((e) => !e.resolved);
    if (enc === undefined) {
      break;
    }
    const path = findPath(state.dungeon, state.dungeon.playerPos, enc.pos);
    if (path === null || path.length < 2) {
      break;
    }
    const dir = stepDir(state.dungeon.playerPos, path[1]!);
    if (dir === null) {
      break;
    }
    state = step(state, { type: 'move', dir }, CONTENT_PACK);
  }
  return state;
}

function buildVictoryRun(seed: number): RunState {
  const base = createExploreRun(seed, { starterSpecies: ['echo_eave'], maxFloors: 1 });
  return step(
    {
      ...base,
      dungeon: {
        ...base.dungeon,
        playerPos: base.dungeon.stairsPos,
        stairsUnlocked: true,
      },
    },
    { type: 'descend' },
    CONTENT_PACK,
  );
}

function buildMetaWithStats(options: {
  readonly pactedIds?: readonly string[];
  readonly bestFloor: number;
  readonly runsCompleted: number;
  readonly runsAttempted: number;
  readonly unlockedRelicIds?: readonly string[];
}): MetaProgress {
  const base = createDefaultMetaProgress(CONTENT_PACK);
  const entries = { ...base.codex.entries };
  const pactedIds = options.pactedIds ?? ['echo_eave', 'corrode_moss'];
  for (const speciesId of pactedIds) {
    entries[speciesId] = {
      speciesId,
      seenCount: 2,
      pactedCount: 1,
      discoveredAffixes: [],
    };
  }
  const pactedCount = Object.values(entries).filter((e) => e.pactedCount > 0).length;
  const totalSpeciesCount = CONTENT_PACK.species.length;
  return {
    ...base,
    codex: {
      entries,
      pactedSpeciesCount: pactedCount,
      totalSpeciesCount,
      globalBonusBp: Math.min(1000, Math.floor((pactedCount * 1000) / totalSpeciesCount)),
    },
    unlockedRelicIds: options.unlockedRelicIds ?? [],
    bestFloor: options.bestFloor,
    runsCompleted: options.runsCompleted,
    runsAttempted: Math.max(options.runsCompleted, options.runsAttempted),
  };
}

describe('Stage 4.1 Multi-Slot Save Manager (src/save/slots.ts)', () => {
  describe('slot constants, validation, and key mapping', () => {
    it('exposes 3 slot constants and strictly validates slot IDs 0 | 1 | 2', () => {
      expect(SAVE_SLOT_COUNT).toBe(3);
      expect(SAVE_SLOT_IDS).toEqual([0, 1, 2]);
      expect(Object.isFrozen(SAVE_SLOT_IDS)).toBe(true);
      expect(ACTIVE_SAVE_SLOT_KEY).toBe('nightcodex.activeSlot.v1');
      expect(META_BACKUP_STORAGE_KEY).toBe('nightcodex.meta.v1.bak');
      expect(RUN_BACKUP_STORAGE_KEY).toBe('nightcodex.run.v1.bak');
      expect(TXN_STORAGE_KEY).toBe('nightcodex.txn.v1');

      expect(isValidSaveSlotId(0)).toBe(true);
      expect(isValidSaveSlotId(1)).toBe(true);
      expect(isValidSaveSlotId(2)).toBe(true);

      expect(isValidSaveSlotId(-0)).toBe(false);
      expect(isValidSaveSlotId(-1)).toBe(false);
      expect(isValidSaveSlotId(3)).toBe(false);
      expect(isValidSaveSlotId(1.5)).toBe(false);
      expect(isValidSaveSlotId(Number.NaN)).toBe(false);
      expect(isValidSaveSlotId(Number.POSITIVE_INFINITY)).toBe(false);
      expect(isValidSaveSlotId('0')).toBe(false);
      expect(isValidSaveSlotId('1')).toBe(false);
      expect(isValidSaveSlotId(null)).toBe(false);
      expect(isValidSaveSlotId(undefined)).toBe(false);
      expect(isValidSaveSlotId({})).toBe(false);
    });

    it('maps Slot 0 directly to legacy unprefixed keys and Slots 1/2 to isolated namespaced keys', () => {
      expect(getSlotStorageKeys(0)).toEqual({
        slotId: 0,
        metaKey: 'nightcodex.meta.v1',
        runKey: 'nightcodex.run.v1',
        metaBackupKey: 'nightcodex.meta.v1.bak',
        runBackupKey: 'nightcodex.run.v1.bak',
        txnKey: 'nightcodex.txn.v1',
      });
      expect(getSlotStorageKeys(1)).toEqual({
        slotId: 1,
        metaKey: 'nightcodex.slot1.meta.v1',
        runKey: 'nightcodex.slot1.run.v1',
        metaBackupKey: 'nightcodex.slot1.meta.v1.bak',
        runBackupKey: 'nightcodex.slot1.run.v1.bak',
        txnKey: 'nightcodex.slot1.txn.v1',
      });
      expect(getSlotStorageKeys(2)).toEqual({
        slotId: 2,
        metaKey: 'nightcodex.slot2.meta.v1',
        runKey: 'nightcodex.slot2.run.v1',
        metaBackupKey: 'nightcodex.slot2.meta.v1.bak',
        runBackupKey: 'nightcodex.slot2.run.v1.bak',
        txnKey: 'nightcodex.slot2.txn.v1',
      });

      expect(() => getSlotStorageKeys(3 as SaveSlotId)).toThrow(RangeError);
      expect(() => getSlotStorageKeys(-0 as SaveSlotId)).toThrow(RangeError);
      expect(() => getSlotStorageKeys('__proto__' as unknown as SaveSlotId)).toThrow(RangeError);
    });

    it('translates canonical, backup, txn, future nightcodex.*, and global keys cleanly', () => {
      expect(resolveSlotStorageKey(0, META_STORAGE_KEY)).toBe(META_STORAGE_KEY);
      expect(resolveSlotStorageKey(0, RUN_STORAGE_KEY)).toBe(RUN_STORAGE_KEY);
      expect(resolveSlotStorageKey(0, TXN_STORAGE_KEY)).toBe(TXN_STORAGE_KEY);

      expect(resolveSlotStorageKey(1, META_STORAGE_KEY)).toBe('nightcodex.slot1.meta.v1');
      expect(resolveSlotStorageKey(1, RUN_STORAGE_KEY)).toBe('nightcodex.slot1.run.v1');
      expect(resolveSlotStorageKey(1, META_BACKUP_STORAGE_KEY)).toBe('nightcodex.slot1.meta.v1.bak');
      expect(resolveSlotStorageKey(1, RUN_BACKUP_STORAGE_KEY)).toBe('nightcodex.slot1.run.v1.bak');
      expect(resolveSlotStorageKey(1, TXN_STORAGE_KEY)).toBe('nightcodex.slot1.txn.v1');
      expect(resolveSlotStorageKey(1, 'nightcodex.future.v2')).toBe('nightcodex.slot1.future.v2');
      // Idempotent if already prefixed for this slot
      expect(resolveSlotStorageKey(1, 'nightcodex.slot1.meta.v1')).toBe('nightcodex.slot1.meta.v1');
      // Cannot access another slot's physical key
      expect(resolveSlotStorageKey(1, 'nightcodex.slot2.meta.v1')).toBe(
        'nightcodex.slot1.slot2.meta.v1',
      );
      // Global active slot key is NEVER namespaced
      expect(resolveSlotStorageKey(1, ACTIVE_SAVE_SLOT_KEY)).toBe(ACTIVE_SAVE_SLOT_KEY);
      expect(resolveSlotStorageKey(2, ACTIVE_SAVE_SLOT_KEY)).toBe(ACTIVE_SAVE_SLOT_KEY);
      // Non-nightcodex and prototype-named keys use disjoint :raw: sub-prefix on Slots 1/2
      expect(resolveSlotStorageKey(2, 'external.pref')).toBe('nightcodex.slot2:raw:external.pref');
      expect(resolveSlotStorageKey(2, '__proto__')).toBe('nightcodex.slot2:raw:__proto__');
      expect(resolveSlotStorageKey(2, 'constructor')).toBe('nightcodex.slot2:raw:constructor');

      expect(() => resolveSlotStorageKey(9 as SaveSlotId, META_STORAGE_KEY)).toThrow(RangeError);
    });

    it('guarantees pairwise key disjointness across Slots 0/1/2 for non-nightcodex keys and consistent non-string TypeError', () => {
      const weirdKeys = ['meta.v1', '__proto__', 'nightcodex', '', 'external.pref'];
      for (const rawKey of weirdKeys) {
        const k0 = resolveSlotStorageKey(0, rawKey);
        const k1 = resolveSlotStorageKey(1, rawKey);
        const k2 = resolveSlotStorageKey(2, rawKey);
        expect(k0).toBe(rawKey);
        expect(k1).toBe(`nightcodex.slot1:raw:${rawKey}`);
        expect(k2).toBe(`nightcodex.slot2:raw:${rawKey}`);
        // Pairwise disjoint across all 3 slots
        expect(new Set([k0, k1, k2]).size).toBe(3);
        // Also never collides with any canonical nightcodex.slot{1|2}.* key or ACTIVE_SAVE_SLOT_KEY
        expect(k1.startsWith('nightcodex.slot1.')).toBe(false);
        expect(k2.startsWith('nightcodex.slot2.')).toBe(false);
        expect(k1).not.toBe(ACTIVE_SAVE_SLOT_KEY);
        expect(k2).not.toBe(ACTIVE_SAVE_SLOT_KEY);
      }

      // Consistent TypeError on non-string keys across all 3 slots (including Slot 0!)
      const badKeys: readonly unknown[] = [null, undefined, 123, {}, []];
      for (const slotId of SAVE_SLOT_IDS) {
        for (const badKey of badKeys) {
          expect(() => resolveSlotStorageKey(slotId, badKey as string)).toThrow(TypeError);
        }
      }
    });

    it('handles hostile StorageLike getters and Object.create(null) slotId without uncaught getter/coercion crashes', () => {
      const hostileStorage = Object.defineProperty({}, 'getItem', {
        get() {
          throw new Error('HostileStorageGetter');
        },
        enumerable: true,
      }) as unknown as StorageLike;

      expect(getActiveSaveSlot(hostileStorage)).toBe(0);
      expect(setActiveSaveSlot(1, hostileStorage)).toEqual({
        ok: false,
        reason: 'storage_unavailable',
      });
      expect(switchSaveSlot(1, hostileStorage)).toEqual({
        ok: false,
        reason: 'storage_unavailable',
      });
      expect(copySaveSlot(0, 1, hostileStorage)).toEqual({
        ok: false,
        reason: 'storage_unavailable',
      });
      expect(deleteSaveSlot(1, hostileStorage)).toEqual({
        ok: false,
        reason: 'storage_unavailable',
      });
      const hostileList = listSaveSlots(hostileStorage);
      expect(hostileList).toHaveLength(3);
      for (const s of hostileList) {
        expect(s.status).toBe('storage_unavailable');
      }
      expect(() => createSlotScopedStorage(hostileStorage, 1)).toThrow(TypeError);

      // Object.create(null) has no toString/valueOf — must still throw clean RangeError (not TypeError!)
      const nullProtoSlot = Object.create(null) as SaveSlotId;
      expect(() => getSlotStorageKeys(nullProtoSlot)).toThrow(RangeError);
      expect(() => resolveSlotStorageKey(nullProtoSlot, META_STORAGE_KEY)).toThrow(RangeError);
      expect(() => createSlotScopedStorage(new TrackedMemoryStorage(), nullProtoSlot)).toThrow(
        RangeError,
      );
      expect(setActiveSaveSlot(nullProtoSlot, new TrackedMemoryStorage())).toEqual({
        ok: false,
        reason: 'invalid_slot',
      });
      expect(copySaveSlot(nullProtoSlot, 1, new TrackedMemoryStorage())).toEqual({
        ok: false,
        reason: 'invalid_slot',
      });
      expect(deleteSaveSlot(nullProtoSlot, new TrackedMemoryStorage())).toEqual({
        ok: false,
        reason: 'invalid_slot',
      });
      expect(switchSaveSlot(nullProtoSlot, new TrackedMemoryStorage())).toEqual({
        ok: false,
        reason: 'invalid_slot',
      });
    });
  });

  describe('Slot 0 legacy backward compatibility and SlotScopedStorage adapter', () => {
    it('keeps Slot 0 as a zero-overhead pass-through and interoperates 100% with legacy un-scoped saves', () => {
      const storage = new TrackedMemoryStorage();
      const slot0 = createSlotScopedStorage(storage, 0);
      expect(slot0).toBe(storage);

      // 1. Legacy direct writes appear immediately in Slot 0 and listSaveSlots
      const run0 = createExploreRun(20261209);
      const meta0 = mergeMetaFromRun(null, run0, { incrementAttempted: true });
      expect(saveMetaProgress(meta0, storage, () => 1700000100000).ok).toBe(true);
      expect(saveRunState(run0, storage, () => 1700000200000).ok).toBe(true);

      const loadedMeta = loadMetaSave(slot0);
      const loadedRun = loadRunSave(slot0);
      expect(loadedMeta.status).toBe('ok');
      expect(loadedRun.status).toBe('ok');
      if (loadedRun.status === 'ok') {
        expect(loadedRun.data.stateHash).toBe(stateHash(run0));
      }

      const slots = listSaveSlots(storage);
      expect(slots[0]?.status).toBe('ok');
      expect(slots[0]?.hasMeta).toBe(true);
      expect(slots[0]?.hasActiveRun).toBe(true);
      expect(slots[0]?.pactedSpeciesCount).toBe(2);
      expect(slots[0]?.lastSavedAt).toBe(1700000200000);

      // 2. Writes via Slot 0 scoped storage land directly on legacy unprefixed keys
      const updatedMeta = buildMetaWithStats({
        pactedIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
        bestFloor: 3,
        runsCompleted: 1,
        runsAttempted: 2,
      });
      expect(saveMetaProgress(updatedMeta, slot0, () => 1700000300000).ok).toBe(true);
      expect(storage.store.has(META_STORAGE_KEY)).toBe(true);
      expect(storage.store.has('nightcodex.slot0.meta.v1')).toBe(false);

      const directMeta = loadMetaSave(storage);
      expect(directMeta.status).toBe('ok');
      if (directMeta.status === 'ok') {
        expect(directMeta.data.bestFloor).toBe(3);
        expect(directMeta.data.codex.pactedSpeciesCount).toBe(3);
      }
    });

    it('reads legacy v1 meta in Slot 0 via listSaveSlots without mutating it and copies it cleanly to Slot 1', () => {
      const storage = new TrackedMemoryStorage();
      const firstSpeciesId = CONTENT_PACK.species[0]!.id;
      const legacyV1MetaRaw = JSON.stringify({
        schemaVersion: SAVE_SCHEMA_VERSION,
        savedAt: 1700000001234,
        codex: {
          entries: {
            [firstSpeciesId]: {
              speciesId: firstSpeciesId,
              seenCount: 3,
              pactedCount: 2,
              discoveredAffixes: [],
            },
          },
          pactedSpeciesCount: 1,
          totalSpeciesCount: CONTENT_PACK.species.length,
          globalBonusBp: Math.floor(1000 / CONTENT_PACK.species.length),
        },
        unlockedRelicIds: [],
        bestFloor: 3,
        runsCompleted: 1,
        runsAttempted: 2,
      });
      storage.store.set(META_STORAGE_KEY, legacyV1MetaRaw);

      storage.resetCounters();
      const summaries = listSaveSlots(storage);
      expect(storage.setCalls).toBe(0);
      expect(storage.removeCalls).toBe(0);
      expect(storage.store.get(META_STORAGE_KEY)).toBe(legacyV1MetaRaw);
      expect(summaries[0]?.status).toBe('ok');
      expect(summaries[0]?.hasMeta).toBe(true);
      expect(summaries[0]?.bestFloor).toBe(3);
      expect(summaries[0]?.pactedSpeciesCount).toBe(1);
      expect(summaries[0]?.lastSavedAt).toBe(1700000001234);

      expect(copySaveSlot(0, 1, storage)).toEqual({
        ok: true,
        sourceSlot: 0,
        targetSlot: 1,
        copiedMeta: true,
        copiedRun: false,
      });
      const migratedSlot1 = loadMetaSave(createSlotScopedStorage(storage, 1));
      expect(migratedSlot1.status).toBe('ok');
      if (migratedSlot1.status === 'ok') {
        expect(migratedSlot1.data.migratedFromVersion).toBe(1);
        expect(migratedSlot1.data.bestFloor).toBe(3);
      }
    });

    it('rejects invalid slotId or malformed storage in createSlotScopedStorage and propagates storage errors', () => {
      const storage = new TrackedMemoryStorage();
      expect(() => createSlotScopedStorage(storage, 3 as SaveSlotId)).toThrow(RangeError);
      expect(() => createSlotScopedStorage(storage, -0 as SaveSlotId)).toThrow(RangeError);
      expect(() => createSlotScopedStorage(null as unknown as StorageLike, 1)).toThrow(TypeError);
      expect(() => createSlotScopedStorage({} as unknown as StorageLike, 2)).toThrow(TypeError);

      // Throwing baseStorage must still surface QuotaExceededError / SecurityError through scoped adapter
      const slot1 = createSlotScopedStorage(storage, 1);
      storage.throwOnSet = true;
      const meta = buildMetaWithStats({ bestFloor: 2, runsCompleted: 0, runsAttempted: 1 });
      expect(saveMetaProgress(meta, slot1)).toEqual({ ok: false, reason: 'quota_or_write_error' });
      storage.throwOnSet = false;
      storage.throwOnGet = true;
      expect(loadMetaSave(slot1)).toEqual({ status: 'empty', reason: 'storage_unavailable' });
    });
  });

  describe('3-slot full isolation and storage.ts interoperability', () => {
    it('isolates meta, run, .bak, and txn keys across Slots 0, 1, and 2 with zero leakage', () => {
      const storage = new TrackedMemoryStorage();
      const slot0 = createSlotScopedStorage(storage, 0);
      const slot1 = createSlotScopedStorage(storage, 1);
      const slot2 = createSlotScopedStorage(storage, 2);

      const run0 = createExploreRun(1001, { starterSpecies: ['echo_eave'] });
      const run1 = createExploreRun(2002, { starterSpecies: ['echo_eave', 'corrode_moss'] });
      const run2 = createExploreRun(3003, {
        starterSpecies: ['echo_eave', 'corrode_moss', 'ember_candle'],
      });

      const meta0 = buildMetaWithStats({
        pactedIds: ['echo_eave'],
        bestFloor: 1,
        runsCompleted: 0,
        runsAttempted: 1,
      });
      const meta1 = buildMetaWithStats({
        pactedIds: ['echo_eave', 'corrode_moss'],
        bestFloor: 3,
        runsCompleted: 1,
        runsAttempted: 2,
      });
      const meta2 = buildMetaWithStats({
        pactedIds: ['echo_eave', 'corrode_moss', 'ember_candle', 'seal_chime'],
        bestFloor: 5,
        runsCompleted: 2,
        runsAttempted: 4,
      });

      expect(saveMetaProgress(meta0, slot0, () => 1000).ok).toBe(true);
      expect(saveRunState(run0, slot0, () => 1100).ok).toBe(true);
      slot0.setItem(META_BACKUP_STORAGE_KEY, 'bak-meta-0');
      slot0.setItem(RUN_BACKUP_STORAGE_KEY, 'bak-run-0');
      slot0.setItem(TXN_STORAGE_KEY, 'txn-0');

      expect(saveMetaProgress(meta1, slot1, () => 2000).ok).toBe(true);
      expect(saveRunState(run1, slot1, () => 2100).ok).toBe(true);
      slot1.setItem(META_BACKUP_STORAGE_KEY, 'bak-meta-1');
      slot1.setItem(RUN_BACKUP_STORAGE_KEY, 'bak-run-1');
      slot1.setItem(TXN_STORAGE_KEY, 'txn-1');

      expect(saveMetaProgress(meta2, slot2, () => 3000).ok).toBe(true);
      expect(saveRunState(run2, slot2, () => 3100).ok).toBe(true);
      slot2.setItem(META_BACKUP_STORAGE_KEY, 'bak-meta-2');
      slot2.setItem(RUN_BACKUP_STORAGE_KEY, 'bak-run-2');
      slot2.setItem(TXN_STORAGE_KEY, 'txn-2');

      // Verify exact physical keys stored in base storage
      for (const id of SAVE_SLOT_IDS) {
        const k = getSlotStorageKeys(id);
        expect(storage.store.has(k.metaKey)).toBe(true);
        expect(storage.store.has(k.runKey)).toBe(true);
        expect(storage.store.get(k.metaBackupKey)).toBe(`bak-meta-${id}`);
        expect(storage.store.get(k.runBackupKey)).toBe(`bak-run-${id}`);
        expect(storage.store.get(k.txnKey)).toBe(`txn-${id}`);
      }

      // Clearing Slot 1 run leaves Slot 0 and Slot 2 intact
      clearRunSave(slot1);
      expect(loadRunSave(slot1)).toEqual({ status: 'empty', reason: 'not_found' });
      expect(loadRunSave(slot0).status).toBe('ok');
      expect(loadRunSave(slot2).status).toBe('ok');

      // Verify each slot loads its own meta cleanly
      const m0 = loadMetaSave(slot0);
      const m1 = loadMetaSave(slot1);
      const m2 = loadMetaSave(slot2);
      expect(m0.status === 'ok' && m0.data.bestFloor).toBe(1);
      expect(m1.status === 'ok' && m1.data.bestFloor).toBe(3);
      expect(m2.status === 'ok' && m2.data.bestFloor).toBe(5);
    });

    it('works seamlessly with commitSettledRunToStorage, resolveBootPlan, and importMetaBackupToStorage on non-zero slots', () => {
      const storage = new TrackedMemoryStorage();
      const slot0 = createSlotScopedStorage(storage, 0);
      const slot1 = createSlotScopedStorage(storage, 1);
      const slot2 = createSlotScopedStorage(storage, 2);

      // Seed Slot 0 with untouched data
      const slot0Meta = buildMetaWithStats({ bestFloor: 2, runsCompleted: 0, runsAttempted: 1 });
      const slot0Run = createExploreRun(7001);
      expect(saveMetaProgress(slot0Meta, slot0, () => 1000).ok).toBe(true);
      expect(saveRunState(slot0Run, slot0, () => 1100).ok).toBe(true);

      // 1. commitSettledRunToStorage on Slot 1 settles meta & clears ONLY Slot 1 run
      const activeSlot1Run = createExploreRun(7002);
      expect(saveRunState(activeSlot1Run, slot1, () => 2000).ok).toBe(true);
      const victorySlot1 = buildVictoryRun(7002);
      const committed = commitSettledRunToStorage(
        null,
        victorySlot1,
        CONTENT_PACK,
        slot1,
        () => 2500,
      );
      expect(committed.metaWrite.ok).toBe(true);
      expect(loadRunSave(slot1)).toEqual({ status: 'empty', reason: 'not_found' });
      expect(loadMetaSave(slot1).status).toBe('ok');
      // Slot 0 run MUST still be intact
      expect(loadRunSave(slot0).status).toBe('ok');

      // 2. importMetaBackupToStorage on Slot 2 writes ONLY to Slot 2
      const exported = exportMetaBackupCode(
        buildMetaWithStats({
          pactedIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
          bestFloor: 4,
          runsCompleted: 1,
          runsAttempted: 3,
        }),
        { content: CONTENT_PACK },
      );
      expect(exported.ok).toBe(true);
      if (exported.ok) {
        const imported = importMetaBackupToStorage(exported.code, slot2, {
          mode: 'replace',
          content: CONTENT_PACK,
          now: () => 3000,
        });
        expect(imported.ok).toBe(true);
      }
      const m2 = loadMetaSave(slot2);
      expect(m2.status).toBe('ok');
      if (m2.status === 'ok') {
        expect(m2.data.bestFloor).toBe(4);
      }
      // Slot 0 meta remains bestFloor 2
      const m0 = loadMetaSave(slot0);
      expect(m0.status === 'ok' && m0.data.bestFloor).toBe(2);

      // 3. resolveBootPlan with cross-slot-locked difficulty run on Slot 2 clears ONLY Slot 2 run
      const lockedRun = createExploreRun(7003, { difficultyId: 'abyssal' });
      expect(saveRunState(lockedRun, slot2, () => 3100).ok).toBe(true);
      const bootPlan = resolveBootPlan(
        parseBootQuery(''),
        { status: 'empty', reason: 'not_found' },
        loadRunSave(slot2),
        { defaultSeed: 1, defaultFloors: 5, content: CONTENT_PACK, storage: slot2 },
        slot2,
      );
      expect(bootPlan.mode).toBe('fresh');
      expect(bootPlan.notice).toBe('run_degraded');
      expect(loadRunSave(slot2)).toEqual({ status: 'empty', reason: 'not_found' });
      // Slot 0 run STILL untouched!
      expect(loadRunSave(slot0).status).toBe('ok');
    });
  });

  describe('active slot persistence (getActiveSaveSlot, setActiveSaveSlot, switchSaveSlot)', () => {
    it('defaults cleanly to 0 on missing, corrupted, unavailable, or throwing storage', () => {
      expect(getActiveSaveSlot(null)).toBe(0);

      const storage = new TrackedMemoryStorage();
      expect(getActiveSaveSlot(storage)).toBe(0);

      const badValues = [
        '99',
        '-1',
        '3',
        '01',
        ' 1 ',
        '1.0',
        '-0',
        '__proto__',
        'constructor',
        'toString',
        '',
        'true',
        'null',
      ];
      for (const bad of badValues) {
        storage.store.set(ACTIVE_SAVE_SLOT_KEY, bad);
        expect(getActiveSaveSlot(storage)).toBe(0);
      }

      storage.throwOnGet = true;
      expect(getActiveSaveSlot(storage)).toBe(0);
    });

    it('persists valid active slots and rejects invalid slots or write failures cleanly', () => {
      const storage = new TrackedMemoryStorage();

      expect(setActiveSaveSlot(1, storage)).toEqual({ ok: true, slotId: 1 });
      expect(storage.store.get(ACTIVE_SAVE_SLOT_KEY)).toBe('1');
      expect(getActiveSaveSlot(storage)).toBe(1);

      expect(setActiveSaveSlot(2, storage)).toEqual({ ok: true, slotId: 2 });
      expect(storage.store.get(ACTIVE_SAVE_SLOT_KEY)).toBe('2');
      expect(getActiveSaveSlot(storage)).toBe(2);

      expect(setActiveSaveSlot(0, storage)).toEqual({ ok: true, slotId: 0 });
      expect(storage.store.get(ACTIVE_SAVE_SLOT_KEY)).toBe('0');
      expect(getActiveSaveSlot(storage)).toBe(0);

      expect(setActiveSaveSlot(3 as SaveSlotId, storage)).toEqual({
        ok: false,
        reason: 'invalid_slot',
      });
      expect(setActiveSaveSlot(-0 as SaveSlotId, storage)).toEqual({
        ok: false,
        reason: 'invalid_slot',
      });
      expect(setActiveSaveSlot('1' as unknown as SaveSlotId, storage)).toEqual({
        ok: false,
        reason: 'invalid_slot',
      });
      expect(setActiveSaveSlot(1, null)).toEqual({
        ok: false,
        reason: 'storage_unavailable',
      });

      storage.throwOnSet = true;
      expect(setActiveSaveSlot(2, storage)).toEqual({
        ok: false,
        reason: 'quota_or_write_error',
      });
      expect(storage.store.get(ACTIVE_SAVE_SLOT_KEY)).toBe('0');
    });

    it('switches active slot, returns previousSlot + activeSlot + scopedStorage, and fails closed on errors', () => {
      const storage = new TrackedMemoryStorage();

      const sw1 = switchSaveSlot(2, storage);
      expect(sw1.ok).toBe(true);
      if (sw1.ok) {
        expect(sw1.previousSlot).toBe(0);
        expect(sw1.activeSlot).toBe(2);
        const meta = buildMetaWithStats({ bestFloor: 3, runsCompleted: 1, runsAttempted: 1 });
        expect(saveMetaProgress(meta, sw1.scopedStorage, () => 4000).ok).toBe(true);
        expect(storage.store.has(getSlotStorageKeys(2).metaKey)).toBe(true);
        expect(storage.store.has(META_STORAGE_KEY)).toBe(false);
      }

      // Corrupted active slot string normalizes previousSlot to 0 and repairs ACTIVE_SAVE_SLOT_KEY
      storage.store.set(ACTIVE_SAVE_SLOT_KEY, '__proto__');
      const sw2 = switchSaveSlot(1, storage);
      expect(sw2.ok).toBe(true);
      if (sw2.ok) {
        expect(sw2.previousSlot).toBe(0);
        expect(sw2.activeSlot).toBe(1);
        expect(storage.store.get(ACTIVE_SAVE_SLOT_KEY)).toBe('1');
      }

      // Switching back to Slot 0 returns zero-overhead pass-through storage
      const sw0 = switchSaveSlot(0, storage);
      expect(sw0.ok).toBe(true);
      if (sw0.ok) {
        expect(sw0.previousSlot).toBe(1);
        expect(sw0.activeSlot).toBe(0);
        expect(sw0.scopedStorage).toBe(storage);
      }

      // Error cases
      expect(switchSaveSlot(99 as SaveSlotId, storage)).toEqual({
        ok: false,
        reason: 'invalid_slot',
      });
      expect(switchSaveSlot(1, null)).toEqual({
        ok: false,
        reason: 'storage_unavailable',
      });
      storage.throwOnSet = true;
      expect(switchSaveSlot(1, storage)).toEqual({
        ok: false,
        reason: 'quota_or_write_error',
      });
    });
  });

  describe('non-destructive read-only listing (listSaveSlots)', () => {
    it('summarizes empty, explore, battle, difficulty, and lastSavedAt fields accurately across all 3 slots', () => {
      const storage = new TrackedMemoryStorage();
      expect(setActiveSaveSlot(1, storage).ok).toBe(true);

      // Slot 0: meta only (savedAt = 0 edge case)
      const meta0 = buildMetaWithStats({
        pactedIds: ['echo_eave'],
        bestFloor: 2,
        runsCompleted: 0,
        runsAttempted: 1,
      });
      expect(saveMetaProgress(meta0, createSlotScopedStorage(storage, 0), () => 0).ok).toBe(true);

      // Slot 1: meta + mid-battle run with higher run savedAt
      const battleRun1 = advanceRunIntoBattle(20261128);
      expect(battleRun1.phase).toBe('battle');
      const meta1 = buildMetaWithStats({
        pactedIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
        bestFloor: 4,
        runsCompleted: 1,
        runsAttempted: 3,
      });
      const slot1 = createSlotScopedStorage(storage, 1);
      expect(saveMetaProgress(meta1, slot1, () => 5000).ok).toBe(true);
      expect(saveRunState(battleRun1, slot1, () => 8500).ok).toBe(true);

      // Slot 2: explore run with explicit 'ashen' difficulty and no meta
      const ashenRun2 = createExploreRun(9901, { difficultyId: 'ashen' });
      const slot2 = createSlotScopedStorage(storage, 2);
      expect(saveRunState(ashenRun2, slot2, () => 9200).ok).toBe(true);

      storage.resetCounters();
      const summaries = listSaveSlots(storage);

      expect(summaries).toHaveLength(3);
      expect(storage.setCalls).toBe(0);
      expect(storage.removeCalls).toBe(0);

      expect(summaries[0]).toEqual({
        slotId: 0,
        isActive: false,
        status: 'ok',
        hasMeta: true,
        hasActiveRun: false,
        metaStatus: 'ok',
        runStatus: 'empty',
        pactedSpeciesCount: 1,
        totalSpeciesCount: CONTENT_PACK.species.length,
        bestFloor: 2,
        runsCompleted: 0,
        runsAttempted: 1,
        activeRunFloor: null,
        activeRunPhase: null,
        activeRunDifficultyId: null,
        lastSavedAt: 0,
      });

      expect(summaries[1]).toEqual({
        slotId: 1,
        isActive: true,
        status: 'ok',
        hasMeta: true,
        hasActiveRun: true,
        metaStatus: 'ok',
        runStatus: 'ok',
        pactedSpeciesCount: 3,
        totalSpeciesCount: CONTENT_PACK.species.length,
        bestFloor: 4,
        runsCompleted: 1,
        runsAttempted: 3,
        activeRunFloor: battleRun1.floor,
        activeRunPhase: 'battle',
        activeRunDifficultyId: 'standard',
        lastSavedAt: 8500,
      });

      expect(summaries[2]).toEqual({
        slotId: 2,
        isActive: false,
        status: 'ok',
        hasMeta: false,
        hasActiveRun: true,
        metaStatus: 'empty',
        runStatus: 'ok',
        pactedSpeciesCount: 0,
        totalSpeciesCount: CONTENT_PACK.species.length,
        bestFloor: 0,
        runsCompleted: 0,
        runsAttempted: 0,
        activeRunFloor: ashenRun2.floor,
        activeRunPhase: 'explore',
        activeRunDifficultyId: 'ashen',
        lastSavedAt: 9200,
      });
    });

    it('is 100% read-only and NEVER mutates or deletes corrupted, tampered, terminal, or future-version saves', () => {
      const storage = new TrackedMemoryStorage();

      // Slot 0: valid meta + corrupted run JSON (loadRunSave normally deletes RUN_STORAGE_KEY!)
      const meta0 = buildMetaWithStats({ bestFloor: 3, runsCompleted: 1, runsAttempted: 2 });
      expect(saveMetaProgress(meta0, storage, () => 1234).ok).toBe(true);
      const corruptRunRaw = '{broken_run_json';
      storage.store.set(getSlotStorageKeys(0).runKey, corruptRunRaw);

      // Slot 1: empty meta + future schemaVersion: 99 run payload
      const futureRunRaw = JSON.stringify({ schemaVersion: 99, savedAt: 7777, state: {} });
      storage.store.set(getSlotStorageKeys(1).runKey, futureRunRaw);

      // Slot 2: future schemaVersion: 99 meta payload + terminal victory run payload
      const futureMetaRaw = JSON.stringify({ schemaVersion: 99, savedAt: 8888 });
      const victory = buildVictoryRun(5555);
      const terminalRunRaw = JSON.stringify({
        schemaVersion: SAVE_SCHEMA_VERSION,
        savedAt: 8899,
        stateHash: stateHash(victory),
        state: victory,
      });
      storage.store.set(getSlotStorageKeys(2).metaKey, futureMetaRaw);
      storage.store.set(getSlotStorageKeys(2).runKey, terminalRunRaw);

      storage.resetCounters();
      const summaries = listSaveSlots(storage);

      // Zero side effects guaranteed!
      expect(storage.setCalls).toBe(0);
      expect(storage.removeCalls).toBe(0);

      // Raw storage entries are completely untouched byte-for-byte
      expect(storage.store.get(getSlotStorageKeys(0).runKey)).toBe(corruptRunRaw);
      expect(storage.store.get(getSlotStorageKeys(1).runKey)).toBe(futureRunRaw);
      expect(storage.store.get(getSlotStorageKeys(2).metaKey)).toBe(futureMetaRaw);
      expect(storage.store.get(getSlotStorageKeys(2).runKey)).toBe(terminalRunRaw);

      // Status reporting
      expect(summaries[0]?.status).toBe('ok');
      expect(summaries[0]?.metaStatus).toBe('ok');
      expect(summaries[0]?.runStatus).toBe('corrupted');
      expect(summaries[0]?.hasMeta).toBe(true);
      expect(summaries[0]?.hasActiveRun).toBe(false);
      expect(summaries[0]?.lastSavedAt).toBe(1234);

      expect(summaries[1]?.status).toBe('version_mismatch');
      expect(summaries[1]?.metaStatus).toBe('empty');
      expect(summaries[1]?.runStatus).toBe('version_mismatch');
      expect(summaries[1]?.hasMeta).toBe(false);
      expect(summaries[1]?.hasActiveRun).toBe(false);
      expect(summaries[1]?.lastSavedAt).toBeNull();

      expect(summaries[2]?.status).toBe('version_mismatch');
      expect(summaries[2]?.metaStatus).toBe('version_mismatch');
      expect(summaries[2]?.runStatus).toBe('empty');
      expect(summaries[2]?.hasMeta).toBe(false);
      expect(summaries[2]?.hasActiveRun).toBe(false);
      expect(summaries[2]?.lastSavedAt).toBeNull();
    });

    it('reports corrupted meta and storage_unavailable states cleanly without throwing', () => {
      const storage = new TrackedMemoryStorage();
      storage.store.set(getSlotStorageKeys(0).metaKey, '{corrupt_meta');
      storage.store.set(getSlotStorageKeys(1).runKey, '{corrupt_run');

      storage.resetCounters();
      const corruptedList = listSaveSlots(storage);
      expect(storage.setCalls).toBe(0);
      expect(storage.removeCalls).toBe(0);
      expect(corruptedList[0]?.status).toBe('corrupted');
      expect(corruptedList[0]?.metaStatus).toBe('corrupted');
      expect(corruptedList[1]?.status).toBe('corrupted');
      expect(corruptedList[1]?.runStatus).toBe('corrupted');
      expect(corruptedList[2]?.status).toBe('empty');

      // null storage
      const nullList = listSaveSlots(null);
      expect(nullList).toHaveLength(3);
      for (const s of nullList) {
        expect(s.status).toBe('storage_unavailable');
        expect(s.metaStatus).toBe('storage_unavailable');
        expect(s.runStatus).toBe('storage_unavailable');
        expect(s.isActive).toBe(s.slotId === 0);
      }

      // throwing getItem storage
      storage.throwOnGet = true;
      const throwingList = listSaveSlots(storage);
      for (const s of throwingList) {
        expect(s.status).toBe('storage_unavailable');
        expect(s.metaStatus).toBe('storage_unavailable');
        expect(s.runStatus).toBe('storage_unavailable');
      }
    });
  });

  describe('copySaveSlot (validation, guards, overwrite cleanup, and partial quota rollback)', () => {
    it('copies meta-only and meta+run slots cleanly while never copying .bak or txn keys', () => {
      const storage = new TrackedMemoryStorage();
      const slot0 = createSlotScopedStorage(storage, 0);
      const slot1 = createSlotScopedStorage(storage, 1);
      const slot2 = createSlotScopedStorage(storage, 2);

      // 1. Meta-only copy: Slot 0 -> Slot 1 (with .bak & blank txn present on Slot 0)
      const meta0 = buildMetaWithStats({
        pactedIds: ['echo_eave', 'corrode_moss'],
        bestFloor: 3,
        runsCompleted: 1,
        runsAttempted: 2,
      });
      expect(saveMetaProgress(meta0, slot0, () => 1111).ok).toBe(true);
      storage.store.set(getSlotStorageKeys(0).metaBackupKey, 'stale-bak-0');
      storage.store.set(getSlotStorageKeys(0).txnKey, '   ');

      const copy01 = copySaveSlot(0, 1, storage);
      expect(copy01).toEqual({
        ok: true,
        sourceSlot: 0,
        targetSlot: 1,
        copiedMeta: true,
        copiedRun: false,
      });
      expect(storage.store.get(getSlotStorageKeys(1).metaKey)).toBe(
        storage.store.get(getSlotStorageKeys(0).metaKey),
      );
      expect(storage.store.has(getSlotStorageKeys(1).runKey)).toBe(false);
      expect(storage.store.has(getSlotStorageKeys(1).metaBackupKey)).toBe(false);
      expect(storage.store.has(getSlotStorageKeys(1).runBackupKey)).toBe(false);
      expect(storage.store.has(getSlotStorageKeys(1).txnKey)).toBe(false);

      // 2. Meta + Run copy: Slot 1 -> Slot 2
      const run1 = createExploreRun(4444);
      expect(saveRunState(run1, slot1, () => 2222).ok).toBe(true);
      storage.store.set(getSlotStorageKeys(1).runBackupKey, 'stale-run-bak-1');

      const copy12 = copySaveSlot(1, 2, storage);
      expect(copy12).toEqual({
        ok: true,
        sourceSlot: 1,
        targetSlot: 2,
        copiedMeta: true,
        copiedRun: true,
      });

      const loadedMeta2 = loadMetaSave(slot2);
      const loadedRun2 = loadRunSave(slot2);
      expect(loadedMeta2.status).toBe('ok');
      expect(loadedRun2.status).toBe('ok');
      if (loadedMeta2.status === 'ok') {
        expect(loadedMeta2.data.bestFloor).toBe(3);
        expect(loadedMeta2.data.savedAt).toBe(1111);
      }
      if (loadedRun2.status === 'ok') {
        expect(loadedRun2.data.stateHash).toBe(stateHash(run1));
        expect(loadedRun2.data.savedAt).toBe(2222);
      }
      expect(storage.store.has(getSlotStorageKeys(2).runBackupKey)).toBe(false);
    });

    it('enforces invalid_slot, same_slot, source_empty, source_unreadable, and target_occupied guards', () => {
      const storage = new TrackedMemoryStorage();

      // Invalid & same-slot guards
      expect(copySaveSlot(3 as SaveSlotId, 1, storage)).toEqual({
        ok: false,
        reason: 'invalid_slot',
      });
      expect(copySaveSlot(0, -1 as SaveSlotId, storage)).toEqual({
        ok: false,
        reason: 'invalid_slot',
      });
      expect(copySaveSlot(1, 1, storage)).toEqual({ ok: false, reason: 'same_slot' });
      expect(copySaveSlot(0, 1, null)).toEqual({ ok: false, reason: 'storage_unavailable' });

      // Empty source (even if orphaned .bak exists on source)
      storage.store.set(getSlotStorageKeys(0).metaBackupKey, 'orphan-bak');
      expect(copySaveSlot(0, 1, storage)).toEqual({ ok: false, reason: 'source_empty' });
      storage.store.delete(getSlotStorageKeys(0).metaBackupKey);

      // Corrupted meta source -> source_unreadable
      storage.store.set(getSlotStorageKeys(0).metaKey, '{bad_json');
      expect(copySaveSlot(0, 1, storage)).toEqual({ ok: false, reason: 'source_unreadable' });

      // Future-version meta source -> source_unreadable
      storage.store.set(
        getSlotStorageKeys(0).metaKey,
        JSON.stringify({ schemaVersion: META_SCHEMA_VERSION + 10, savedAt: 1 }),
      );
      expect(copySaveSlot(0, 1, storage)).toEqual({ ok: false, reason: 'source_unreadable' });

      // Valid meta + corrupted run source -> source_unreadable (and source run NOT deleted!)
      const meta0 = buildMetaWithStats({ bestFloor: 2, runsCompleted: 0, runsAttempted: 1 });
      expect(saveMetaProgress(meta0, storage, () => 1000).ok).toBe(true);
      storage.store.set(getSlotStorageKeys(0).runKey, '{broken_run');
      expect(copySaveSlot(0, 1, storage)).toEqual({ ok: false, reason: 'source_unreadable' });
      expect(storage.store.get(getSlotStorageKeys(0).runKey)).toBe('{broken_run');

      // Valid meta + future-version run source -> source_unreadable
      storage.store.set(
        getSlotStorageKeys(0).runKey,
        JSON.stringify({ schemaVersion: 99, savedAt: 2 }),
      );
      expect(copySaveSlot(0, 1, storage)).toEqual({ ok: false, reason: 'source_unreadable' });
      storage.store.delete(getSlotStorageKeys(0).runKey);

      // Target occupied guard triggers on primary, .bak, or txn keys when overwrite !== true
      const slot1Keys = getSlotStorageKeys(1);
      for (const occupiedKey of [
        slot1Keys.metaKey,
        slot1Keys.runKey,
        slot1Keys.metaBackupKey,
        slot1Keys.runBackupKey,
        slot1Keys.txnKey,
      ]) {
        storage.store.set(occupiedKey, 'existing-data');
        expect(copySaveSlot(0, 1, storage)).toEqual({ ok: false, reason: 'target_occupied' });
        expect(copySaveSlot(0, 1, storage, { overwrite: false })).toEqual({
          ok: false,
          reason: 'target_occupied',
        });
        storage.store.delete(occupiedKey);
      }
    });

    it('cleans stale target run/.bak/txn on overwrite and rolls back cleanly on partial quota failure', () => {
      const storage = new TrackedMemoryStorage();
      const slot0 = createSlotScopedStorage(storage, 0);
      const slot1 = createSlotScopedStorage(storage, 1);
      const slot2 = createSlotScopedStorage(storage, 2);

      const meta0 = buildMetaWithStats({
        pactedIds: ['echo_eave', 'corrode_moss'],
        bestFloor: 4,
        runsCompleted: 1,
        runsAttempted: 2,
      });
      const run0 = createExploreRun(8080);
      expect(saveMetaProgress(meta0, slot0, () => 1000).ok).toBe(true);
      expect(saveRunState(run0, slot0, () => 1500).ok).toBe(true);

      // 1. Partial quota failure into EMPTY Slot 1: meta succeeds, run throws -> Slot 1 rolled back to empty!
      storage.failOnSetKey = getSlotStorageKeys(1).runKey;
      const failEmpty = copySaveSlot(0, 1, storage);
      storage.failOnSetKey = null;
      expect(failEmpty).toEqual({ ok: false, reason: 'quota_or_write_error' });
      expect(storage.store.has(getSlotStorageKeys(1).metaKey)).toBe(false);
      expect(storage.store.has(getSlotStorageKeys(1).runKey)).toBe(false);

      // 2. Partial quota failure into OCCUPIED Slot 2 (overwrite: true): meta overwrites, run throws -> original Slot 2 100% restored!
      const oldMeta2 = buildMetaWithStats({
        pactedIds: ['echo_eave'],
        bestFloor: 1,
        runsCompleted: 0,
        runsAttempted: 1,
      });
      const oldRun2 = createExploreRun(9090);
      expect(saveMetaProgress(oldMeta2, slot2, () => 500).ok).toBe(true);
      expect(saveRunState(oldRun2, slot2, () => 600).ok).toBe(true);
      storage.store.set(getSlotStorageKeys(2).metaBackupKey, 'old-bak-2');
      storage.store.set(getSlotStorageKeys(2).txnKey, 'old-txn-2');

      const origMeta2Raw = storage.store.get(getSlotStorageKeys(2).metaKey);
      const origRun2Raw = storage.store.get(getSlotStorageKeys(2).runKey);

      storage.failOnSetKey = getSlotStorageKeys(2).runKey;
      const failOccupied = copySaveSlot(0, 2, storage, { overwrite: true });
      storage.failOnSetKey = null;

      expect(failOccupied).toEqual({ ok: false, reason: 'quota_or_write_error' });
      expect(storage.store.get(getSlotStorageKeys(2).metaKey)).toBe(origMeta2Raw);
      expect(storage.store.get(getSlotStorageKeys(2).runKey)).toBe(origRun2Raw);
      expect(storage.store.get(getSlotStorageKeys(2).metaBackupKey)).toBe('old-bak-2');
      expect(storage.store.get(getSlotStorageKeys(2).txnKey)).toBe('old-txn-2');

      // 3. Overwrite Slot 2 with meta-only Slot 1 (after seeding Slot 1 meta-only) cleans stale run/.bak/txn on Slot 2
      expect(saveMetaProgress(meta0, slot1, () => 2000).ok).toBe(true);
      const overwriteClean = copySaveSlot(1, 2, storage, { overwrite: true });
      expect(overwriteClean).toEqual({
        ok: true,
        sourceSlot: 1,
        targetSlot: 2,
        copiedMeta: true,
        copiedRun: false,
      });
      expect(storage.store.get(getSlotStorageKeys(2).metaKey)).toBe(
        storage.store.get(getSlotStorageKeys(1).metaKey),
      );
      expect(storage.store.has(getSlotStorageKeys(2).runKey)).toBe(false);
      expect(storage.store.has(getSlotStorageKeys(2).metaBackupKey)).toBe(false);
      expect(storage.store.has(getSlotStorageKeys(2).runBackupKey)).toBe(false);
      expect(storage.store.has(getSlotStorageKeys(2).txnKey)).toBe(false);

      // 4. Stale cleanup removeItem failure during overwrite rolls back metaKey cleanly
      const run2Fresh = createExploreRun(9191);
      expect(saveRunState(run2Fresh, slot2, () => 2500).ok).toBe(true);
      const beforeOverwriteMeta2 = storage.store.get(getSlotStorageKeys(2).metaKey);
      const beforeOverwriteRun2 = storage.store.get(getSlotStorageKeys(2).runKey);
      const newerMeta1 = buildMetaWithStats({ bestFloor: 5, runsCompleted: 2, runsAttempted: 4 });
      expect(saveMetaProgress(newerMeta1, slot1, () => 2600).ok).toBe(true);
      storage.failOnRemoveKey = getSlotStorageKeys(2).runKey;
      const failCleanup = copySaveSlot(1, 2, storage, { overwrite: true });
      storage.failOnRemoveKey = null;
      expect(failCleanup).toEqual({ ok: false, reason: 'quota_or_write_error' });
      expect(storage.store.get(getSlotStorageKeys(2).metaKey)).toBe(beforeOverwriteMeta2);
      expect(storage.store.get(getSlotStorageKeys(2).runKey)).toBe(beforeOverwriteRun2);

      // 5. Terminal-phase run is treated as empty (not copied alongside meta, and alone yields source_empty)
      const victory = buildVictoryRun(5151);
      const terminalRunRaw = JSON.stringify({
        schemaVersion: SAVE_SCHEMA_VERSION,
        savedAt: 3000,
        stateHash: stateHash(victory),
        state: victory,
      });
      storage.store.clear();
      storage.store.set(getSlotStorageKeys(0).runKey, terminalRunRaw);
      expect(copySaveSlot(0, 1, storage)).toEqual({ ok: false, reason: 'source_empty' });

      expect(saveMetaProgress(meta0, slot0, () => 3100).ok).toBe(true);
      expect(copySaveSlot(0, 1, storage)).toEqual({
        ok: true,
        sourceSlot: 0,
        targetSlot: 1,
        copiedMeta: true,
        copiedRun: false,
      });
      expect(storage.store.has(getSlotStorageKeys(1).runKey)).toBe(false);
    });
  });

  describe('deleteSaveSlot (clean removeItem discipline, isolation, and active-slot contract)', () => {
    it('removes ONLY present primary/.bak/txn keys, leaves other slots intact, and works even under write quota exhaustion', () => {
      const storage = new TrackedMemoryStorage();
      const slot0 = createSlotScopedStorage(storage, 0);
      const slot1 = createSlotScopedStorage(storage, 1);
      const slot2 = createSlotScopedStorage(storage, 2);

      const meta = buildMetaWithStats({ bestFloor: 2, runsCompleted: 0, runsAttempted: 1 });
      const run = createExploreRun(3030);
      expect(saveMetaProgress(meta, slot0, () => 1000).ok).toBe(true);
      expect(saveRunState(run, slot0, () => 1100).ok).toBe(true);
      expect(saveMetaProgress(meta, slot1, () => 2000).ok).toBe(true);
      storage.store.set(getSlotStorageKeys(1).txnKey, 'txn-1');
      expect(saveMetaProgress(meta, slot2, () => 3000).ok).toBe(true);
      expect(saveRunState(run, slot2, () => 3100).ok).toBe(true);
      storage.store.set(getSlotStorageKeys(2).metaBackupKey, 'bak-m-2');
      storage.store.set(getSlotStorageKeys(2).runBackupKey, 'bak-r-2');
      storage.store.set(getSlotStorageKeys(2).txnKey, 'txn-2');

      // Clean removeItem discipline on Slot 1 (only meta + txn exist -> exactly 2 removeItem calls!)
      storage.resetCounters();
      storage.throwOnSet = true; // Deleting must succeed even when quota prevents setItem!
      const del1 = deleteSaveSlot(1, storage);
      storage.throwOnSet = false;

      expect(del1).toEqual({
        ok: true,
        slotId: 1,
        removedKeys: [getSlotStorageKeys(1).txnKey, getSlotStorageKeys(1).metaKey],
        activeSlot: 0,
      });
      expect(storage.removeCalls).toBe(2);
      expect(storage.removedKeyLog).toEqual([
        getSlotStorageKeys(1).txnKey,
        getSlotStorageKeys(1).metaKey,
      ]);

      // Slot 0 and Slot 2 are 100% untouched
      expect(loadMetaSave(slot0).status).toBe('ok');
      expect(loadRunSave(slot0).status).toBe('ok');
      expect(loadMetaSave(slot2).status).toBe('ok');
      expect(loadRunSave(slot2).status).toBe('ok');

      // Deleting Slot 2 cleans all 5 physical keys in crash-safe order (txn/.bak BEFORE primaries)
      storage.resetCounters();
      const del2 = deleteSaveSlot(2, storage);
      expect(del2.ok).toBe(true);
      if (del2.ok) {
        expect(del2.removedKeys).toEqual([
          getSlotStorageKeys(2).txnKey,
          getSlotStorageKeys(2).metaBackupKey,
          getSlotStorageKeys(2).runBackupKey,
          getSlotStorageKeys(2).runKey,
          getSlotStorageKeys(2).metaKey,
        ]);
      }
      expect(storage.removeCalls).toBe(5);

      // Deleting an already-empty slot executes 0 removeItem calls
      storage.resetCounters();
      const delEmpty = deleteSaveSlot(2, storage);
      expect(delEmpty).toEqual({ ok: true, slotId: 2, removedKeys: [], activeSlot: 0 });
      expect(storage.removeCalls).toBe(0);
    });

    it('preserves ACTIVE_SAVE_SLOT_KEY by default and supports explicit resetActiveToDefault', () => {
      const storage = new TrackedMemoryStorage();
      const meta = buildMetaWithStats({ bestFloor: 2, runsCompleted: 0, runsAttempted: 1 });
      expect(saveMetaProgress(meta, createSlotScopedStorage(storage, 1), () => 1000).ok).toBe(true);
      expect(saveMetaProgress(meta, createSlotScopedStorage(storage, 2), () => 2000).ok).toBe(true);

      // Active slot is 1 -> default delete preserves ACTIVE_SAVE_SLOT_KEY === '1' with zero setItem calls
      expect(setActiveSaveSlot(1, storage).ok).toBe(true);
      storage.resetCounters();
      const delDefault = deleteSaveSlot(1, storage);
      expect(delDefault.ok).toBe(true);
      if (delDefault.ok) {
        expect(delDefault.activeSlot).toBe(1);
      }
      expect(storage.setCalls).toBe(0);
      expect(storage.store.get(ACTIVE_SAVE_SLOT_KEY)).toBe('1');
      expect(getActiveSaveSlot(storage)).toBe(1);

      // Active slot is 2 -> deleting non-active Slot 1 with resetActiveToDefault: true keeps activeSlot === 2
      expect(saveMetaProgress(meta, createSlotScopedStorage(storage, 1), () => 1500).ok).toBe(true);
      expect(setActiveSaveSlot(2, storage).ok).toBe(true);
      storage.resetCounters();
      const delNonActive = deleteSaveSlot(1, storage, { resetActiveToDefault: true });
      expect(delNonActive.ok).toBe(true);
      if (delNonActive.ok) {
        expect(delNonActive.activeSlot).toBe(2);
      }
      expect(storage.setCalls).toBe(0);
      expect(storage.store.get(ACTIVE_SAVE_SLOT_KEY)).toBe('2');

      // Active slot is 2 -> resetActiveToDefault: true resets ACTIVE_SAVE_SLOT_KEY cleanly to '0'
      const delReset = deleteSaveSlot(2, storage, { resetActiveToDefault: true });
      expect(delReset.ok).toBe(true);
      if (delReset.ok) {
        expect(delReset.activeSlot).toBe(0);
      }
      expect(storage.store.get(ACTIVE_SAVE_SLOT_KEY)).toBe('0');
      expect(getActiveSaveSlot(storage)).toBe(0);

      // Active slot is 0 -> resetActiveToDefault: true does not perform redundant setItem calls
      expect(saveMetaProgress(meta, createSlotScopedStorage(storage, 0), () => 2500).ok).toBe(true);
      storage.resetCounters();
      const delSlot0 = deleteSaveSlot(0, storage, { resetActiveToDefault: true });
      expect(delSlot0.ok).toBe(true);
      if (delSlot0.ok) {
        expect(delSlot0.activeSlot).toBe(0);
      }
      expect(storage.setCalls).toBe(0);
      expect(storage.store.get(ACTIVE_SAVE_SLOT_KEY)).toBe('0');
    });

    it('handles invalid slot, unavailable storage, and throwing removeItem with rollback', () => {
      const storage = new TrackedMemoryStorage();
      expect(deleteSaveSlot(3 as SaveSlotId, storage)).toEqual({
        ok: false,
        reason: 'invalid_slot',
      });
      expect(deleteSaveSlot(0, null)).toEqual({
        ok: false,
        reason: 'storage_unavailable',
      });

      const slot1 = createSlotScopedStorage(storage, 1);
      const meta = buildMetaWithStats({ bestFloor: 2, runsCompleted: 0, runsAttempted: 1 });
      const run = createExploreRun(6161);
      expect(saveMetaProgress(meta, slot1, () => 1000).ok).toBe(true);
      expect(saveRunState(run, slot1, () => 1100).ok).toBe(true);
      const rawMeta = storage.store.get(getSlotStorageKeys(1).metaKey);
      const rawRun = storage.store.get(getSlotStorageKeys(1).runKey);

      storage.throwOnGet = true;
      expect(deleteSaveSlot(1, storage)).toEqual({ ok: false, reason: 'storage_unavailable' });
      storage.throwOnGet = false;

      // Throwing removeItem on metaKey rolls back already-removed runKey
      storage.failOnRemoveKey = getSlotStorageKeys(1).metaKey;
      expect(deleteSaveSlot(1, storage)).toEqual({ ok: false, reason: 'quota_or_write_error' });
      storage.failOnRemoveKey = null;
      expect(storage.store.get(getSlotStorageKeys(1).metaKey)).toBe(rawMeta);
      expect(storage.store.get(getSlotStorageKeys(1).runKey)).toBe(rawRun);
    });

    it('preserves slot atomicity when deleteSaveSlot(..., { resetActiveToDefault: true }) encounters read/write/remove failures', () => {
      const storage = new TrackedMemoryStorage();
      const slot1 = createSlotScopedStorage(storage, 1);
      const meta = buildMetaWithStats({ bestFloor: 3, runsCompleted: 1, runsAttempted: 2 });
      const run = createExploreRun(7272);
      expect(saveMetaProgress(meta, slot1, () => 1000).ok).toBe(true);
      expect(saveRunState(run, slot1, () => 1100).ok).toBe(true);
      expect(setActiveSaveSlot(1, storage).ok).toBe(true);

      const rawMeta = storage.store.get(getSlotStorageKeys(1).metaKey);
      const rawRun = storage.store.get(getSlotStorageKeys(1).runKey);

      // 1. Failing getItem on ACTIVE_SAVE_SLOT_KEY fails closed BEFORE mutating any slot keys
      storage.resetCounters();
      storage.failOnGetKey = ACTIVE_SAVE_SLOT_KEY;
      const readFail = deleteSaveSlot(1, storage, { resetActiveToDefault: true });
      storage.failOnGetKey = null;
      expect(readFail).toEqual({ ok: false, reason: 'storage_unavailable' });
      expect(storage.removeCalls).toBe(0);
      expect(storage.setCalls).toBe(0);
      expect(storage.store.get(getSlotStorageKeys(1).metaKey)).toBe(rawMeta);
      expect(storage.store.get(getSlotStorageKeys(1).runKey)).toBe(rawRun);
      expect(storage.store.get(ACTIVE_SAVE_SLOT_KEY)).toBe('1');

      // 2. Failing setItem specifically on ACTIVE_SAVE_SLOT_KEY aborts BEFORE removing any slot keys
      storage.resetCounters();
      storage.failOnSetKey = ACTIVE_SAVE_SLOT_KEY;
      const activeWriteFail = deleteSaveSlot(1, storage, { resetActiveToDefault: true });
      storage.failOnSetKey = null;
      expect(activeWriteFail).toEqual({ ok: false, reason: 'quota_or_write_error' });
      expect(storage.removeCalls).toBe(0);
      expect(storage.store.get(getSlotStorageKeys(1).metaKey)).toBe(rawMeta);
      expect(storage.store.get(getSlotStorageKeys(1).runKey)).toBe(rawRun);
      expect(storage.store.get(ACTIVE_SAVE_SLOT_KEY)).toBe('1');

      // 3. Global throwOnSet = true with resetActiveToDefault: true also aborts BEFORE removing any slot keys
      storage.resetCounters();
      storage.throwOnSet = true;
      const quotaWriteFail = deleteSaveSlot(1, storage, { resetActiveToDefault: true });
      storage.throwOnSet = false;
      expect(quotaWriteFail).toEqual({ ok: false, reason: 'quota_or_write_error' });
      expect(storage.removeCalls).toBe(0);
      expect(storage.store.get(getSlotStorageKeys(1).metaKey)).toBe(rawMeta);
      expect(storage.store.get(getSlotStorageKeys(1).runKey)).toBe(rawRun);
      expect(storage.store.get(ACTIVE_SAVE_SLOT_KEY)).toBe('1');

      // 4. Failing removeItem mid-delete on final key rolls back BOTH removed slot keys AND ACTIVE_SAVE_SLOT_KEY back to '1'
      storage.failOnRemoveKey = getSlotStorageKeys(1).metaKey;
      const removeFail = deleteSaveSlot(1, storage, { resetActiveToDefault: true });
      storage.failOnRemoveKey = null;
      expect(removeFail).toEqual({ ok: false, reason: 'quota_or_write_error' });
      expect(storage.store.get(getSlotStorageKeys(1).metaKey)).toBe(rawMeta);
      expect(storage.store.get(getSlotStorageKeys(1).runKey)).toBe(rawRun);
      expect(storage.store.get(ACTIVE_SAVE_SLOT_KEY)).toBe('1');
    });
  });

  describe('R1 red-team hardening: malformed options.content, hash-tamper inspection, and deep copy rollback', () => {
    it('never throws on malformed options.content (null, {}, sparse/empty species, hostile getters) and supports valid custom ContentPack', () => {
      const storage = new TrackedMemoryStorage();
      const slot0 = createSlotScopedStorage(storage, 0);
      const meta = buildMetaWithStats({ bestFloor: 2, runsCompleted: 0, runsAttempted: 1 });
      const run = createExploreRun(3344);
      expect(saveMetaProgress(meta, slot0, () => 1000).ok).toBe(true);
      expect(saveRunState(run, slot0, () => 1100).ok).toBe(true);

      const sparseSpecies: Array<{ readonly id: string }> = [];
      sparseSpecies[1] = { id: 'echo_eave' };

      const hostileSpeciesGetter = Object.defineProperty({}, 'species', {
        get() {
          throw new Error('HostileSpeciesGetter');
        },
        enumerable: true,
      });

      const hostileSkillsGetter = Object.defineProperty(
        { species: CONTENT_PACK.species },
        'skills',
        {
          get() {
            throw new Error('HostileSkillsGetter');
          },
          enumerable: true,
        },
      );

      const malformedPacks: readonly unknown[] = [
        null,
        {},
        { species: [] },
        { species: sparseSpecies },
        { species: [{ id: '' }] },
        hostileSpeciesGetter,
        hostileSkillsGetter,
      ];

      for (const badPack of malformedPacks) {
        storage.resetCounters();
        const summaries = listSaveSlots(storage, {
          content: badPack as ContentPack,
        });
        expect(summaries).toHaveLength(3);
        expect(storage.setCalls).toBe(0);
        expect(storage.removeCalls).toBe(0);
        // Empty slots fall back cleanly to CONTENT_PACK.species.length (except hostileSkillsGetter which still has valid species)
        if (badPack !== hostileSkillsGetter) {
          expect(summaries[1]?.totalSpeciesCount).toBe(CONTENT_PACK.species.length);
        }
        // Slot 0 has saved payloads that cannot validate against malformed pack -> corrupted, never throws
        expect(summaries[0]?.status).toBe('corrupted');
        expect(summaries[0]?.metaStatus).toBe('corrupted');
        expect(summaries[0]?.runStatus).toBe('corrupted');

        // copySaveSlot must fail closed with source_unreadable and never throw
        expect(
          copySaveSlot(0, 1, storage, { content: badPack as ContentPack }),
        ).toEqual({
          ok: false,
          reason: 'source_unreadable',
        });
        expect(storage.store.has(getSlotStorageKeys(1).metaKey)).toBe(false);
        expect(storage.store.has(getSlotStorageKeys(1).runKey)).toBe(false);
      }

      // Valid custom ContentPack (subset with 3 species) works cleanly on both listSaveSlots and copySaveSlot
      const customPack: ContentPack = {
        ...CONTENT_PACK,
        species: CONTENT_PACK.species.slice(0, 3),
        encounters: CONTENT_PACK.encounters.filter((e) =>
          CONTENT_PACK.species.slice(0, 3).some((s) => s.id === e.speciesId),
        ),
      };
      const customStorage = new TrackedMemoryStorage();
      const customSpeciesId = customPack.species[0]!.id;
      const customMeta: MetaProgress = {
        codex: {
          entries: {
            [customSpeciesId]: {
              speciesId: customSpeciesId,
              seenCount: 1,
              pactedCount: 1,
              discoveredAffixes: [],
            },
          },
          pactedSpeciesCount: 1,
          totalSpeciesCount: customPack.species.length,
          globalBonusBp: Math.floor(1000 / customPack.species.length),
        },
        unlockedRelicIds: [],
        bestFloor: 1,
        runsCompleted: 0,
        runsAttempted: 1,
      };
      expect(
        saveMetaProgress(customMeta, customStorage, () => 2000, { content: customPack }).ok,
      ).toBe(true);

      const customSummaries = listSaveSlots(customStorage, { content: customPack });
      expect(customSummaries[0]?.status).toBe('ok');
      expect(customSummaries[0]?.totalSpeciesCount).toBe(3);
      expect(customSummaries[1]?.status).toBe('empty');
      expect(customSummaries[1]?.totalSpeciesCount).toBe(3);

      expect(copySaveSlot(0, 1, customStorage, { content: customPack })).toEqual({
        ok: true,
        sourceSlot: 0,
        targetSlot: 1,
        copiedMeta: true,
        copiedRun: false,
      });
    });

    it('keeps valid-JSON hash-tampered (stateHash, baselineHash, metaHash, forged unlocks) payloads intact on listSaveSlots and rejects them in copySaveSlot', () => {
      const storage = new TrackedMemoryStorage();
      const slot0 = createSlotScopedStorage(storage, 0);
      const slot1 = createSlotScopedStorage(storage, 1);
      const slot2 = createSlotScopedStorage(storage, 2);

      // Slot 0: valid JSON run with tampered stateHash + valid JSON meta with tampered metaHash
      const run0 = createExploreRun(4501);
      const meta0 = buildMetaWithStats({ bestFloor: 2, runsCompleted: 0, runsAttempted: 1 });
      expect(saveMetaProgress(meta0, slot0, () => 1000).ok).toBe(true);
      expect(saveRunState(run0, slot0, () => 1100).ok).toBe(true);
      const parsedRun0 = JSON.parse(storage.store.get(getSlotStorageKeys(0).runKey)!) as Record<
        string,
        unknown
      >;
      const parsedMeta0 = JSON.parse(storage.store.get(getSlotStorageKeys(0).metaKey)!) as Record<
        string,
        unknown
      >;
      const tamperedStateHashRaw = JSON.stringify({
        ...parsedRun0,
        stateHash: 'deadbeefdeadbeef',
      });
      const tamperedMetaHashRaw = JSON.stringify({
        ...parsedMeta0,
        metaHash: '0000000000000000',
      });
      storage.store.set(getSlotStorageKeys(0).runKey, tamperedStateHashRaw);
      storage.store.set(getSlotStorageKeys(0).metaKey, tamperedMetaHashRaw);

      // Slot 1: valid JSON run with tampered baselineHash
      const run1 = createExploreRun(4502);
      const baseline1: RunPreRunBaseline = {
        bestFloor: 1,
        unlockedRelicIds: [],
        unboundStarterIds: [],
      };
      expect(saveRunState(run1, slot1, () => 2000, { preRunBaseline: baseline1 }).ok).toBe(true);
      const parsedRun1 = JSON.parse(storage.store.get(getSlotStorageKeys(1).runKey)!) as Record<
        string,
        unknown
      >;
      const tamperedBaselineRaw = JSON.stringify({
        ...parsedRun1,
        baselineHash: 'ffffffffffffffff',
      });
      storage.store.set(getSlotStorageKeys(1).runKey, tamperedBaselineRaw);

      // Slot 2: valid JSON meta with recomputed metaHash but FORGED unearned difficulty unlock ('abyssal')
      const baseMeta2 = buildMetaWithStats({ bestFloor: 1, runsCompleted: 0, runsAttempted: 1 });
      expect(saveMetaProgress(baseMeta2, slot2, () => 3000).ok).toBe(true);
      const parsedMeta2 = JSON.parse(storage.store.get(getSlotStorageKeys(2).metaKey)!) as Record<
        string,
        unknown
      >;
      const forgedDifficultyIds = ['standard', 'abyssal'];
      const forgedBody = {
        schemaVersion: META_SCHEMA_VERSION,
        codex: parsedMeta2['codex'] as MetaProgress['codex'],
        unlockedRelicIds: parsedMeta2['unlockedRelicIds'] as readonly string[],
        bestFloor: parsedMeta2['bestFloor'] as number,
        runsCompleted: parsedMeta2['runsCompleted'] as number,
        runsAttempted: parsedMeta2['runsAttempted'] as number,
        unlockedStarterIds: parsedMeta2['unlockedStarterIds'] as readonly string[],
        unlockedStartingRelicIds: parsedMeta2['unlockedStartingRelicIds'] as readonly string[],
        unlockedDifficultyIds: forgedDifficultyIds,
        unlockedRuleIds: parsedMeta2['unlockedRuleIds'] as readonly string[],
        selectedStarterIds: parsedMeta2['selectedStarterIds'] as readonly string[],
        selectedStartingRelicId: parsedMeta2['selectedStartingRelicId'] as string | null,
        selectedDifficultyId: 'abyssal',
        lastRunSummary: parsedMeta2['lastRunSummary'] as MetaProgress['lastRunSummary'] & null,
        lastRunUnlocks: parsedMeta2['lastRunUnlocks'] as NonNullable<
          MetaProgress['lastRunUnlocks']
        >,
      };
      const forgedMetaRaw = JSON.stringify({
        ...parsedMeta2,
        unlockedDifficultyIds: forgedDifficultyIds,
        selectedDifficultyId: 'abyssal',
        metaHash: computeMetaHash(forgedBody),
      });
      storage.store.set(getSlotStorageKeys(2).metaKey, forgedMetaRaw);

      // listSaveSlots MUST be 100% read-only and leave every tampered payload byte-for-byte untouched
      storage.resetCounters();
      const summaries = listSaveSlots(storage);
      expect(storage.setCalls).toBe(0);
      expect(storage.removeCalls).toBe(0);

      expect(summaries[0]?.status).toBe('corrupted');
      expect(summaries[0]?.metaStatus).toBe('corrupted');
      expect(summaries[0]?.runStatus).toBe('corrupted');
      expect(summaries[1]?.status).toBe('corrupted');
      expect(summaries[1]?.runStatus).toBe('corrupted');
      expect(summaries[2]?.status).toBe('corrupted');
      expect(summaries[2]?.metaStatus).toBe('corrupted');

      expect(storage.store.get(getSlotStorageKeys(0).runKey)).toBe(tamperedStateHashRaw);
      expect(storage.store.get(getSlotStorageKeys(0).metaKey)).toBe(tamperedMetaHashRaw);
      expect(storage.store.get(getSlotStorageKeys(1).runKey)).toBe(tamperedBaselineRaw);
      expect(storage.store.get(getSlotStorageKeys(2).metaKey)).toBe(forgedMetaRaw);

      // copySaveSlot MUST reject all 3 with source_unreadable
      expect(copySaveSlot(0, 1, storage, { overwrite: true })).toEqual({
        ok: false,
        reason: 'source_unreadable',
      });
      expect(copySaveSlot(1, 2, storage, { overwrite: true })).toEqual({
        ok: false,
        reason: 'source_unreadable',
      });
      expect(copySaveSlot(2, 0, storage, { overwrite: true })).toEqual({
        ok: false,
        reason: 'source_unreadable',
      });
    });

    it('overwrites meta-bearing target from run-only source, rolls back on every cleanup key failure, and fails closed on selective target getItem throw', () => {
      const storage = new TrackedMemoryStorage();
      const slot0 = createSlotScopedStorage(storage, 0);
      const slot2 = createSlotScopedStorage(storage, 2);

      // Source Slot 0: run-only (no meta)
      const sourceRun = createExploreRun(6601);
      expect(saveRunState(sourceRun, slot0, () => 4000).ok).toBe(true);

      // Target Slot 2: full meta + run + meta.bak + run.bak + txn
      const targetMeta = buildMetaWithStats({ bestFloor: 4, runsCompleted: 1, runsAttempted: 3 });
      const targetRun = createExploreRun(6602);
      expect(saveMetaProgress(targetMeta, slot2, () => 1000).ok).toBe(true);
      expect(saveRunState(targetRun, slot2, () => 1100).ok).toBe(true);
      const targetKeys = getSlotStorageKeys(2);
      storage.store.set(targetKeys.metaBackupKey, 't-meta-bak');
      storage.store.set(targetKeys.runBackupKey, 't-run-bak');
      storage.store.set(targetKeys.txnKey, 't-txn');

      const origMetaRaw = storage.store.get(targetKeys.metaKey);
      const origRunRaw = storage.store.get(targetKeys.runKey);

      // 1. Selective failOnGetKey on EVERY target key fails closed with storage_unavailable without mutating anything
      for (const tKey of [
        targetKeys.metaKey,
        targetKeys.runKey,
        targetKeys.metaBackupKey,
        targetKeys.runBackupKey,
        targetKeys.txnKey,
      ]) {
        storage.resetCounters();
        storage.failOnGetKey = tKey;
        expect(copySaveSlot(0, 2, storage, { overwrite: true })).toEqual({
          ok: false,
          reason: 'storage_unavailable',
        });
        storage.failOnGetKey = null;
        expect(storage.setCalls).toBe(0);
        expect(storage.removeCalls).toBe(0);
      }

      // 2. Failing removeItem on each stale cleanup key (metaKey, metaBackupKey, runBackupKey, txnKey) rolls back ALL prior target writes/removals
      for (const failKey of [
        targetKeys.metaKey,
        targetKeys.metaBackupKey,
        targetKeys.runBackupKey,
        targetKeys.txnKey,
      ]) {
        storage.failOnRemoveKey = failKey;
        expect(copySaveSlot(0, 2, storage, { overwrite: true })).toEqual({
          ok: false,
          reason: 'quota_or_write_error',
        });
        storage.failOnRemoveKey = null;
        // Every single target key must be restored to exact pre-copy value!
        expect(storage.store.get(targetKeys.metaKey)).toBe(origMetaRaw);
        expect(storage.store.get(targetKeys.runKey)).toBe(origRunRaw);
        expect(storage.store.get(targetKeys.metaBackupKey)).toBe('t-meta-bak');
        expect(storage.store.get(targetKeys.runBackupKey)).toBe('t-run-bak');
        expect(storage.store.get(targetKeys.txnKey)).toBe('t-txn');
      }

      // 3. Successful run-only overwrite cleans stale target meta + all .bak/txn keys
      expect(copySaveSlot(0, 2, storage, { overwrite: true })).toEqual({
        ok: true,
        sourceSlot: 0,
        targetSlot: 2,
        copiedMeta: false,
        copiedRun: true,
      });
      expect(storage.store.has(targetKeys.metaKey)).toBe(false);
      expect(storage.store.get(targetKeys.runKey)).toBe(
        storage.store.get(getSlotStorageKeys(0).runKey),
      );
      expect(storage.store.has(targetKeys.metaBackupKey)).toBe(false);
      expect(storage.store.has(targetKeys.runBackupKey)).toBe(false);
      expect(storage.store.has(targetKeys.txnKey)).toBe(false);
    });
  });

  describe('Cross-seam audit regressions (P1-1, P1-2, P2-3)', () => {
    it('[P1-1a] copySaveSlot fails closed on active, future-version, corrupted, or unreadable source txnKey', () => {
      const storage = new TrackedMemoryStorage();
      const slot0 = createSlotScopedStorage(storage, 0);
      const slot0Keys = getSlotStorageKeys(0);
      const slot1Keys = getSlotStorageKeys(1);

      const meta0 = buildMetaWithStats({ bestFloor: 3, runsCompleted: 1, runsAttempted: 2 });
      const run0 = createExploreRun(7701);
      expect(saveMetaProgress(meta0, slot0, () => 1000).ok).toBe(true);
      expect(saveRunState(run0, slot0, () => 1100).ok).toBe(true);

      const metaRaw = storage.store.get(slot0Keys.metaKey)!;
      const loadedMeta = loadMetaSave(slot0);
      expect(loadedMeta.status).toBe('ok');
      const metaHash = loadedMeta.status === 'ok' ? loadedMeta.data.metaHash : '0000000000000000';
      const txnId = computeSettlementFingerprint({
        runStateHash: stateHash(run0),
        seed: run0.seed,
        floor: run0.floor,
        phase: 'victory',
        tick: run0.tick,
        metaHashAfter: metaHash,
      });

      // 1. Active `prepared` txn (with pendingMetaPayload) -> source_unreadable
      storage.store.set(
        slot0Keys.txnKey,
        JSON.stringify({
          schemaVersion: SETTLEMENT_TXN_SCHEMA_VERSION,
          txnId,
          runStateHash: stateHash(run0),
          metaHashBefore: null,
          metaHashAfter: metaHash,
          phase: 'prepared',
          createdAt: 1200,
          pendingMetaPayload: metaRaw,
        }),
      );
      expect(copySaveSlot(0, 1, storage)).toEqual({ ok: false, reason: 'source_unreadable' });
      expect(storage.store.has(slot1Keys.metaKey)).toBe(false);
      expect(storage.store.has(slot1Keys.runKey)).toBe(false);

      // 2. Active `meta_committed` txn (post-meta / pre-run-delete crash) -> source_unreadable
      storage.store.set(
        slot0Keys.txnKey,
        JSON.stringify({
          schemaVersion: SETTLEMENT_TXN_SCHEMA_VERSION,
          txnId,
          runStateHash: stateHash(run0),
          metaHashBefore: null,
          metaHashAfter: metaHash,
          phase: 'meta_committed',
          createdAt: 1200,
        }),
      );
      expect(copySaveSlot(0, 1, storage)).toEqual({ ok: false, reason: 'source_unreadable' });

      // 3. Future-version txn (`schemaVersion: 2`) -> source_unreadable
      storage.store.set(slot0Keys.txnKey, JSON.stringify({ schemaVersion: 2, txnId }));
      expect(copySaveSlot(0, 1, storage)).toEqual({ ok: false, reason: 'source_unreadable' });

      // 4. Corrupt / torn txn (`{torn_txn` or garbage string) -> source_unreadable
      for (const badTxn of ['{torn_txn', 'stale-txn-0', '{"__proto__":{"x":1}}']) {
        storage.store.set(slot0Keys.txnKey, badTxn);
        expect(copySaveSlot(0, 1, storage), badTxn).toEqual({
          ok: false,
          reason: 'source_unreadable',
        });
      }

      // 5. Throwing getItem on source txnKey -> storage_unavailable
      storage.store.delete(slot0Keys.txnKey);
      storage.failOnGetKey = slot0Keys.txnKey;
      expect(copySaveSlot(0, 1, storage)).toEqual({ ok: false, reason: 'storage_unavailable' });
      storage.failOnGetKey = null;

      // 6. Active txn on otherwise-empty slot (crashed before first meta write) -> source_unreadable (not source_empty)
      storage.store.clear();
      storage.store.set(
        slot0Keys.txnKey,
        JSON.stringify({
          schemaVersion: SETTLEMENT_TXN_SCHEMA_VERSION,
          txnId,
          runStateHash: stateHash(run0),
          metaHashBefore: null,
          metaHashAfter: metaHash,
          phase: 'prepared',
          createdAt: 1200,
          pendingMetaPayload: metaRaw,
        }),
      );
      expect(copySaveSlot(0, 1, storage)).toEqual({ ok: false, reason: 'source_unreadable' });
    });

    it('[P1-1b] listSaveSlots and copySaveSlot stay 100% consistent on .bak fallback recovery and never resurrect stale .bak on target', () => {
      const storage = new TrackedMemoryStorage();
      const slot0 = createSlotScopedStorage(storage, 0);
      const slot1 = createSlotScopedStorage(storage, 1);
      const slot2 = createSlotScopedStorage(storage, 2);
      const k0 = getSlotStorageKeys(0);
      const k1 = getSlotStorageKeys(1);
      const k2 = getSlotStorageKeys(2);

      const meta0 = buildMetaWithStats({
        pactedIds: ['echo_eave', 'corrode_moss'],
        bestFloor: 4,
        runsCompleted: 1,
        runsAttempted: 2,
      });
      const run0 = createExploreRun(7702);
      expect(saveMetaProgress(meta0, slot0, () => 2000).ok).toBe(true);
      expect(saveRunState(run0, slot0, () => 2100).ok).toBe(true);
      const validMetaRaw = storage.store.get(k0.metaKey)!;
      const validRunRaw = storage.store.get(k0.runKey)!;

      // Torn primary meta + missing primary run, with valid `.bak` shadows on Slot 0
      storage.store.set(k0.metaKey, validMetaRaw.slice(0, 24));
      storage.store.set(k0.metaBackupKey, validMetaRaw);
      storage.store.delete(k0.runKey);
      storage.store.set(k0.runBackupKey, validRunRaw);

      // listSaveSlots recovers read-only (0 writes/removes!)
      storage.resetCounters();
      const summaries = listSaveSlots(storage);
      expect(storage.setCalls).toBe(0);
      expect(storage.removeCalls).toBe(0);
      expect(summaries[0]?.status).toBe('ok');
      expect(summaries[0]?.hasMeta).toBe(true);
      expect(summaries[0]?.hasActiveRun).toBe(true);
      expect(summaries[0]?.bestFloor).toBe(4);
      expect(summaries[0]?.lastSavedAt).toBe(2100);

      // copySaveSlot agrees 100%, copies recovered raw `.bak` payloads into target primaries (NO target `.bak` created)
      expect(copySaveSlot(0, 1, storage)).toEqual({
        ok: true,
        sourceSlot: 0,
        targetSlot: 1,
        copiedMeta: true,
        copiedRun: true,
      });
      expect(storage.store.get(k1.metaKey)).toBe(validMetaRaw);
      expect(storage.store.get(k1.runKey)).toBe(validRunRaw);
      expect(storage.store.has(k1.metaBackupKey)).toBe(false);
      expect(storage.store.has(k1.runBackupKey)).toBe(false);
      expect(loadMetaSave(slot1).status).toBe('ok');
      expect(loadRunSave(slot1).status).toBe('ok');

      // Contract #3 symmetry: tampered primary metaHash + valid `.bak` MUST NOT fall back in EITHER listSaveSlots OR copySaveSlot!
      const tamperedMeta = JSON.stringify({
        ...(JSON.parse(validMetaRaw) as Record<string, unknown>),
        metaHash: '0000000000000000',
      });
      storage.store.set(k0.metaKey, tamperedMeta);
      const tamperedSummaries = listSaveSlots(storage);
      expect(tamperedSummaries[0]?.metaStatus).toBe('corrupted');
      expect(copySaveSlot(0, 2, storage)).toEqual({ ok: false, reason: 'source_unreadable' });
      expect(storage.store.has(k2.metaKey)).toBe(false);
    });

    it('[P1-2] deleteSaveSlot and copySaveSlot remove target txn/.bak BEFORE primaries so mid-operation crash never resurrects stale saves', () => {
      const storage = new TrackedMemoryStorage();
      const slot0 = createSlotScopedStorage(storage, 0);
      const slot2 = createSlotScopedStorage(storage, 2);
      const k2 = getSlotStorageKeys(2);

      const metaSrc = buildMetaWithStats({ bestFloor: 5, runsCompleted: 2, runsAttempted: 3 });
      expect(saveMetaProgress(metaSrc, slot0, () => 5000).ok).toBe(true);

      const oldMeta2 = buildMetaWithStats({ bestFloor: 1, runsCompleted: 0, runsAttempted: 1 });
      const oldRun2 = createExploreRun(7703);
      expect(saveMetaProgress(oldMeta2, slot2, () => 1000).ok).toBe(true);
      expect(saveRunState(oldRun2, slot2, () => 1100).ok).toBe(true);
      const oldMeta2Raw = storage.store.get(k2.metaKey)!;
      const oldRun2Raw = storage.store.get(k2.runKey)!;
      storage.store.set(k2.metaBackupKey, oldMeta2Raw);
      storage.store.set(k2.runBackupKey, oldRun2Raw);
      storage.store.set(k2.txnKey, 'stale-target-txn');

      // Track EVERY mutation order during copySaveSlot overwrite (meta-only Slot 0 -> full Slot 2)
      const mutationOrder: string[] = [];
      const snapshots: Array<{ readonly op: string; readonly state: Map<string, string> }> = [];
      const recordingStorage: StorageLike = {
        getItem: (key) => storage.getItem(key),
        setItem: (key, value) => {
          storage.setItem(key, value);
          mutationOrder.push(`set:${key}`);
          snapshots.push({ op: `set:${key}`, state: new Map(storage.store) });
        },
        removeItem: (key) => {
          storage.removeItem(key);
          mutationOrder.push(`remove:${key}`);
          snapshots.push({ op: `remove:${key}`, state: new Map(storage.store) });
        },
      };

      expect(copySaveSlot(0, 2, recordingStorage, { overwrite: true })).toEqual({
        ok: true,
        sourceSlot: 0,
        targetSlot: 2,
        copiedMeta: true,
        copiedRun: false,
      });

      // Stale target txn, meta.bak, run.bak, and absent primary run MUST be removed strictly BEFORE writing new meta!
      expect(mutationOrder).toEqual([
        `remove:${k2.txnKey}`,
        `remove:${k2.metaBackupKey}`,
        `remove:${k2.runBackupKey}`,
        `remove:${k2.runKey}`,
        `set:${k2.metaKey}`,
      ]);

      // Zero Frankenstein cross-slot snapshots: NO intermediate crash state ever pairs new source meta with old target run or `.bak`!
      const srcMetaRaw = storage.store.get(getSlotStorageKeys(0).metaKey)!;
      for (const snap of snapshots) {
        const hasNewMeta = snap.state.get(k2.metaKey) === srcMetaRaw;
        if (hasNewMeta) {
          expect(snap.state.has(k2.runKey), snap.op).toBe(false);
          expect(snap.state.has(k2.metaBackupKey), snap.op).toBe(false);
          expect(snap.state.has(k2.runBackupKey), snap.op).toBe(false);
          expect(snap.state.has(k2.txnKey), snap.op).toBe(false);
        }
      }

      // Crash-mid-delete test: snapshot after EVERY removeItem of deleteSaveSlot on a 5-key slot
      const delStore = new TrackedMemoryStorage();
      delStore.store.set(k2.metaKey, oldMeta2Raw);
      delStore.store.set(k2.runKey, oldRun2Raw);
      delStore.store.set(k2.metaBackupKey, oldMeta2Raw);
      delStore.store.set(k2.runBackupKey, oldRun2Raw);
      delStore.store.set(k2.txnKey, 'txn-2');

      const delSnapshots: Array<{ readonly key: string; readonly state: Map<string, string> }> = [];
      const delRecorder: StorageLike = {
        getItem: (key) => delStore.getItem(key),
        setItem: (key, value) => delStore.setItem(key, value),
        removeItem: (key) => {
          delStore.removeItem(key);
          delSnapshots.push({ key, state: new Map(delStore.store) });
        },
      };
      expect(deleteSaveSlot(2, delRecorder).ok).toBe(true);
      expect(delSnapshots.map((s) => s.key)).toEqual([
        k2.txnKey,
        k2.metaBackupKey,
        k2.runBackupKey,
        k2.runKey,
        k2.metaKey,
      ]);

      // Once runKey is removed, run.bak is ALREADY gone so shadow fallback CANNOT resurrect run!
      const afterRunDeleted = delSnapshots[3]!.state;
      const runSnapStorage: StorageLike = {
        getItem: (k) => afterRunDeleted.get(k) ?? null,
        setItem: () => {},
        removeItem: () => {},
      };
      const runFallback = loadWithShadowBackupFallback({
        storage: createSlotScopedStorage(runSnapStorage, 2),
        primaryKey: RUN_STORAGE_KEY,
        parseAndValidate: (raw: string) =>
          loadRunSave({
            getItem: (k) => (k === RUN_STORAGE_KEY ? raw : null),
            setItem: () => {},
            removeItem: () => {},
          }),
        classifyResult: classifyStandardLoadResult,
        notFoundResult: { status: 'empty', reason: 'not_found' },
        healPrimaryOnRecovery: false,
      });
      expect(runFallback.recoveredFromBackup).toBe(false);
      expect(runFallback.result).toEqual({ status: 'empty', reason: 'not_found' });

      // Once metaKey is removed, meta.bak is ALREADY gone so shadow fallback CANNOT resurrect meta!
      const afterMetaDeleted = delSnapshots[4]!.state;
      const metaSnapStorage: StorageLike = {
        getItem: (k) => afterMetaDeleted.get(k) ?? null,
        setItem: () => {},
        removeItem: () => {},
      };
      expect(listSaveSlots(metaSnapStorage)[2]?.status).toBe('empty');
    });

    it('[P2-3] validates storage once in switchSaveSlot, rejects non-plain prototypes in resolveDefaultTotalSpecies, and keeps :raw: keys idempotent', () => {
      // 1. switchSaveSlot performs a SINGLE isStorageLike check (getter accessed once per method, never throws after writing)
      const backing = new Map<string, string>();
      let getItemAccessCount = 0;
      const singleCheckStorage = {} as StorageLike;
      Object.defineProperties(singleCheckStorage, {
        getItem: {
          enumerable: true,
          get() {
            getItemAccessCount += 1;
            if (getItemAccessCount > 2) {
              // Access 1 = isStorageLike check; Access 2 = readActiveSaveSlotFromTarget call.
              // Any extra isStorageLike validation would trigger >= 3 accesses and throw!
              throw new Error('TOCTOU extra isStorageLike access');
            }
            return (key: string) => backing.get(key) ?? null;
          },
        },
        setItem: {
          enumerable: true,
          value: (key: string, value: string) => {
            backing.set(key, value);
          },
        },
        removeItem: {
          enumerable: true,
          value: (key: string) => {
            backing.delete(key);
          },
        },
      });
      const switched = switchSaveSlot(1, singleCheckStorage);
      expect(switched.ok).toBe(true);
      expect(getItemAccessCount).toBe(2);
      expect(backing.get(ACTIVE_SAVE_SLOT_KEY)).toBe('1');

      // 2. Non-plain object ContentPack / species item falls back to CONTENT_PACK.species.length
      class FakePack {
        public readonly species = [{ id: 'fake_species_a' }];
      }
      class FakeSpecies {
        public readonly id = 'fake_species_b';
      }
      const emptyStorage = new TrackedMemoryStorage();
      const fakePackSummaries = listSaveSlots(emptyStorage, {
        content: new FakePack() as unknown as ContentPack,
      });
      expect(fakePackSummaries[0]?.totalSpeciesCount).toBe(CONTENT_PACK.species.length);

      const fakeItemSummaries = listSaveSlots(emptyStorage, {
        content: { species: [new FakeSpecies()] } as unknown as ContentPack,
      });
      expect(fakeItemSummaries[0]?.totalSpeciesCount).toBe(CONTENT_PACK.species.length);

      // 3. resolveSlotStorageKey is strictly idempotent on `nightcodex.slot{slotId}:raw:` keys while preserving cross-slot isolation
      for (const slotId of [1, 2] as const) {
        for (const rawKey of ['external.pref', '__proto__', 'meta.v1', '']) {
          const once = resolveSlotStorageKey(slotId, rawKey);
          const twice = resolveSlotStorageKey(slotId, once);
          expect(twice, `slot=${slotId} raw=${rawKey}`).toBe(once);
        }
      }
      expect(resolveSlotStorageKey(1, 'nightcodex.slot2:raw:external.pref')).toBe(
        'nightcodex.slot1.slot2:raw:external.pref',
      );
    });

    it('[R2 P2] copySaveSlot rolls back torn primary setItem writes and clears old target run before overwriting target meta', () => {
      // 1. Torn write on target metaKey rolls back cleanly to previous valid target meta
      const tornStorage = new TrackedMemoryStorage();
      const srcScoped = createSlotScopedStorage(tornStorage, 0);
      const dstScoped = createSlotScopedStorage(tornStorage, 1);
      const srcRun = createExploreRun(6101);
      const dstRun = createExploreRun(6102);
      const srcMeta = buildMetaWithStats({ bestFloor: 4, runsCompleted: 1, runsAttempted: 2 });
      const dstMeta = buildMetaWithStats({ bestFloor: 2, runsCompleted: 0, runsAttempted: 1 });
      expect(saveMetaProgress(srcMeta, srcScoped, () => 1799000201000).ok).toBe(true);
      expect(saveRunState(srcRun, srcScoped, () => 1799000201001).ok).toBe(true);
      expect(saveMetaProgress(dstMeta, dstScoped, () => 1799000202000).ok).toBe(true);
      expect(saveRunState(dstRun, dstScoped, () => 1799000202001).ok).toBe(true);

      const dstKeys = getSlotStorageKeys(1);
      const prevDstMeta = tornStorage.getItem(dstKeys.metaKey)!;
      const prevDstRun = tornStorage.getItem(dstKeys.runKey)!;

      let toreOnce = false;
      const tearingProxy: StorageLike = {
        getItem: (k) => tornStorage.getItem(k),
        removeItem: (k) => tornStorage.removeItem(k),
        setItem: (k, v) => {
          if (!toreOnce && k === dstKeys.metaKey) {
            toreOnce = true;
            // Simulate torn write: truncates primary before throwing QuotaExceededError!
            tornStorage.setItem(k, v.slice(0, 12));
            throw new Error('TornWriteQuotaExceeded');
          }
          tornStorage.setItem(k, v);
        },
      };

      const tornCopy = copySaveSlot(0, 1, tearingProxy, { overwrite: true });
      expect(tornCopy).toEqual({ ok: false, reason: 'quota_or_write_error' });
      // Target meta & run MUST be restored cleanly to their original intact values (no torn prefix left behind!)
      expect(tornStorage.getItem(dstKeys.metaKey)).toBe(prevDstMeta);
      expect(tornStorage.getItem(dstKeys.runKey)).toBe(prevDstRun);

      // 2. Torn write on target runKey ALSO rolls back BOTH target metaKey AND torn target runKey cleanly
      const tornRunStorage = new TrackedMemoryStorage();
      const s0 = createSlotScopedStorage(tornRunStorage, 0);
      const s1 = createSlotScopedStorage(tornRunStorage, 1);
      expect(saveMetaProgress(srcMeta, s0, () => 1799000203000).ok).toBe(true);
      expect(saveRunState(srcRun, s0, () => 1799000203001).ok).toBe(true);
      expect(saveMetaProgress(dstMeta, s1, () => 1799000204000).ok).toBe(true);
      expect(saveRunState(dstRun, s1, () => 1799000204001).ok).toBe(true);
      const prevRunDstMeta = tornRunStorage.getItem(dstKeys.metaKey)!;
      const prevRunDstRun = tornRunStorage.getItem(dstKeys.runKey)!;

      let toreRunOnce = false;
      const tearingRunProxy: StorageLike = {
        getItem: (k) => tornRunStorage.getItem(k),
        removeItem: (k) => tornRunStorage.removeItem(k),
        setItem: (k, v) => {
          if (!toreRunOnce && k === dstKeys.runKey) {
            toreRunOnce = true;
            tornRunStorage.setItem(k, v.slice(0, 10));
            throw new Error('TornRunWriteQuotaExceeded');
          }
          tornRunStorage.setItem(k, v);
        },
      };
      const tornRunCopy = copySaveSlot(0, 1, tearingRunProxy, { overwrite: true });
      expect(tornRunCopy).toEqual({ ok: false, reason: 'quota_or_write_error' });
      expect(tornRunStorage.getItem(dstKeys.metaKey)).toBe(prevRunDstMeta);
      expect(tornRunStorage.getItem(dstKeys.runKey)).toBe(prevRunDstRun);
    });
  });

  describe('architecture boundaries, acyclic DAG, and originality redlines', () => {
    it('enforces acyclic DAG imports and zero Node/DOM/Phaser/Math.random/localeCompare dependencies in src/save/slots.ts', () => {
      const source = readFileSync(resolve(REPO_ROOT, 'src/save/slots.ts'), 'utf8');

      // Extract all import specifiers
      const importSpecifiers: string[] = [];
      const importRegex = /from\s+['"]([^'"]+)['"]/g;
      let match: RegExpExecArray | null = importRegex.exec(source);
      while (match !== null) {
        if (match[1] !== undefined) {
          importSpecifiers.push(match[1]);
        }
        match = importRegex.exec(source);
      }

      expect(importSpecifiers.length).toBeGreaterThan(0);
      const allowedImports = new Set([
        './storage',
        './atomicStorage',
        '../sim/index',
        '../data/content-pack',
      ]);
      for (const spec of importSpecifiers) {
        expect(allowedImports.has(spec)).toBe(true);
      }

      // Zero Node-only, DOM, Phaser, RNG, or locale-dependent APIs
      expect(source).not.toMatch(/\bnode:/);
      expect(source).not.toMatch(/\bBuffer\b/);
      expect(source).not.toMatch(/\bprocess\./);
      expect(source).not.toMatch(/\bMath\.random\b/);
      expect(source).not.toMatch(/\blocaleCompare\b/);
      expect(source).not.toMatch(/\bwindow\b/);
      expect(source).not.toMatch(/\bdocument\b/);
      expect(source).not.toMatch(/\bphaser\b/i);
    });

    it('contains zero originality redline terms across src/save/slots.ts and tests/save-slots.test.ts', () => {
      const decode = (codes: readonly number[]): string => String.fromCharCode(...codes);
      const forbidden = new RegExp(
        [
          decode([112, 111, 107, 101, 109, 111, 110]),
          decode([112, 111, 107, 233, 109, 111, 110]),
          `\\b${decode([112, 111, 107, 101])}`,
          decode([112, 111, 99, 107, 101, 116, 32, 109, 111, 110, 115, 116, 101, 114]),
          decode([31934, 28789, 29699]),
          decode([22823, 24072, 29699]),
          decode([37326, 20861]),
          decode([25910, 26381]),
          decode([39535, 20861]),
          decode([25429, 20861]),
          decode([31934, 28789]),
          decode([25429, 33719]),
          decode([25429, 25417]),
          decode([25235, 25429]),
          decode([22270, 37492]),
          decode([36947, 39302]),
          decode([35757, 32451, 23478]),
          decode([35757, 32451, 24072]),
          decode([23453, 21487, 26790]),
          decode([21475, 34955, 22934, 24618]),
        ].join('|'),
        'i',
      );

      const slotsSource = readFileSync(resolve(REPO_ROOT, 'src/save/slots.ts'), 'utf8');
      const testSource = readFileSync(resolve(REPO_ROOT, 'tests/save-slots.test.ts'), 'utf8');

      expect(slotsSource).not.toMatch(forbidden);
      expect(testSource).not.toMatch(forbidden);
    });

    it('[Audit Bug #6] rolls back torn removeItem and torn ACTIVE_SAVE_SLOT_KEY reset in deleteSaveSlot without data loss', () => {
      // 6a. Torn delete: removeItem mutates storage (deletes metaKey) BEFORE throwing.
      const backing = new Map<string, string>();
      const slot1Keys = getSlotStorageKeys(1);
      backing.set(ACTIVE_SAVE_SLOT_KEY, '1');
      backing.set(slot1Keys.metaKey, '{"meta":"primary"}');
      backing.set(slot1Keys.metaBackupKey, '{"meta":"backup"}');
      backing.set(slot1Keys.runKey, '{"run":"primary"}');
      backing.set(slot1Keys.runBackupKey, '{"run":"backup"}');
      backing.set(slot1Keys.txnKey, '{"txn":"pending"}');

      let threwOnce = false;
      const tornDeleteStorage: StorageLike = {
        getItem(k: string) {
          return backing.get(k) ?? null;
        },
        setItem(k: string, v: string) {
          backing.set(k, v);
        },
        removeItem(k: string) {
          backing.delete(k);
          if (k === slot1Keys.metaKey && !threwOnce) {
            threwOnce = true;
            throw new Error('torn_delete_boom');
          }
        },
      };

      const delRes = deleteSaveSlot(1, tornDeleteStorage, { resetActiveToDefault: true });
      expect(delRes).toEqual({ ok: false, reason: 'quota_or_write_error' });
      // Every single key — INCLUDING the torn-deleted metaKey and active slot — MUST be restored!
      expect(backing.get(slot1Keys.metaKey)).toBe('{"meta":"primary"}');
      expect(backing.get(slot1Keys.metaBackupKey)).toBe('{"meta":"backup"}');
      expect(backing.get(slot1Keys.runKey)).toBe('{"run":"primary"}');
      expect(backing.get(slot1Keys.runBackupKey)).toBe('{"run":"backup"}');
      expect(backing.get(slot1Keys.txnKey)).toBe('{"txn":"pending"}');
      expect(backing.get(ACTIVE_SAVE_SLOT_KEY)).toBe('1');

      // 6b. Torn active-slot reset: setItem(ACTIVE_SAVE_SLOT_KEY, '0') writes '0' BEFORE throwing.
      const backing2 = new Map<string, string>();
      backing2.set(ACTIVE_SAVE_SLOT_KEY, '2');
      const slot2Keys = getSlotStorageKeys(2);
      backing2.set(slot2Keys.metaKey, '{"meta":"slot2"}');
      let threwActiveOnce = false;
      const tornActiveStorage: StorageLike = {
        getItem(k: string) {
          return backing2.get(k) ?? null;
        },
        setItem(k: string, v: string) {
          backing2.set(k, v);
          if (k === ACTIVE_SAVE_SLOT_KEY && v === '0' && !threwActiveOnce) {
            threwActiveOnce = true;
            throw new Error('torn_active_reset_boom');
          }
        },
        removeItem(k: string) {
          backing2.delete(k);
        },
      };

      const delRes2 = deleteSaveSlot(2, tornActiveStorage, { resetActiveToDefault: true });
      expect(delRes2).toEqual({ ok: false, reason: 'quota_or_write_error' });
      expect(backing2.get(ACTIVE_SAVE_SLOT_KEY)).toBe('2');
      expect(backing2.get(slot2Keys.metaKey)).toBe('{"meta":"slot2"}');
    });

    it('[Post-Stage-2.3 Audit Finding 5] avoids redundant custom ContentPack re-validation across 3 slots in listSaveSlots and copySaveSlot', () => {
      const storage = new TrackedMemoryStorage();
      const customPackBase = { ...CONTENT_PACK };
      // Seed all 3 slots with valid meta + run + `.bak` (and tear Slot 1 primary to force `.bak` fallback)
      for (const slotId of SAVE_SLOT_IDS) {
        const scoped = createSlotScopedStorage(storage, slotId);
        const meta = createDefaultMetaProgress(CONTENT_PACK);
        const run1 = createRun(5000 + slotId, {
          starterParty: [{ speciesId: 'echo_eave' }],
          maxFloors: 5,
          content: CONTENT_PACK,
        });
        const run2 = createRun(6000 + slotId, {
          starterParty: [{ speciesId: 'echo_eave' }],
          maxFloors: 5,
          content: CONTENT_PACK,
        });
        expect(saveMetaProgress(meta, scoped, () => 1799400001000 + slotId)).toEqual({ ok: true });
        expect(saveMetaProgress({ ...meta, bestFloor: 2, runsAttempted: 1 }, scoped, () => 1799400002000 + slotId)).toEqual({ ok: true });
        expect(saveRunState(run1, scoped, () => 1799400003000 + slotId)).toEqual({ ok: true });
        expect(saveRunState(run2, scoped, () => 1799400004000 + slotId)).toEqual({ ok: true });
      }
      const slot1Keys = getSlotStorageKeys(1);
      storage.setItem(slot1Keys.metaKey, '{torn_slot1_meta');
      storage.setItem(slot1Keys.runKey, '{torn_slot1_run');

      let speciesReads = 0;
      let encountersReads = 0;
      const countedPack = { ...customPackBase };
      Object.defineProperty(countedPack, 'species', {
        enumerable: true,
        configurable: true,
        get() {
          speciesReads += 1;
          return CONTENT_PACK.species;
        },
      });
      Object.defineProperty(countedPack, 'encounters', {
        enumerable: true,
        configurable: true,
        get() {
          encountersReads += 1;
          return CONTENT_PACK.encounters;
        },
      });

      const summaries = listSaveSlots(storage, { content: countedPack as unknown as typeof CONTENT_PACK });
      expect(summaries).toHaveLength(3);
      expect(summaries.every((s) => s.status === 'ok' && s.hasMeta && s.hasActiveRun)).toBe(true);
      // Must NOT re-validate the custom ContentPack 12 times across 3 slots × 2 kinds × primary+.bak!
      // `encounters` is read only during structural validation & lookup building (<= 3 across all 3 slots).
      expect(encountersReads).toBeLessThanOrEqual(3);
      expect(speciesReads).toBeLessThanOrEqual(12);
      // listSaveSlots MUST remain strictly read-only (torn Slot 1 primaries untouched!)
      expect(storage.getItem(slot1Keys.metaKey)).toBe('{torn_slot1_meta');
      expect(storage.getItem(slot1Keys.runKey)).toBe('{torn_slot1_run');

      // Also verify copySaveSlot validates custom ContentPack once & recovers Slot 1 from `.bak` cleanly
      encountersReads = 0;
      const copied = copySaveSlot(1, 2, storage, {
        overwrite: true,
        content: countedPack as unknown as typeof CONTENT_PACK,
      });
      expect(copied).toEqual({
        ok: true,
        sourceSlot: 1,
        targetSlot: 2,
        copiedMeta: true,
        copiedRun: true,
      });
      expect(encountersReads).toBeLessThanOrEqual(3);
    });

    it('[Post-Stage-2.3 R2-4] rejects oversized whitespace bombs under invalid custom ContentPack as corrupted instead of empty', () => {
      const storage = new TrackedMemoryStorage();
      const slot1Keys = getSlotStorageKeys(1);
      const slot2Keys = getSlotStorageKeys(2);
      storage.setItem(slot1Keys.metaKey, ' '.repeat(256 * 1024 + 8));
      storage.setItem(slot2Keys.runKey, ' '.repeat(1024 * 1024 + 8));

      const invalidPack = { ...CONTENT_PACK, species: [] } as unknown as typeof CONTENT_PACK;
      const summaries = listSaveSlots(storage, { content: invalidPack });
      const s0 = summaries.find((s) => s.slotId === 0)!;
      const s1 = summaries.find((s) => s.slotId === 1)!;
      const s2 = summaries.find((s) => s.slotId === 2)!;

      expect(s0.status).toBe('empty');
      expect(s1.metaStatus).toBe('corrupted');
      expect(s1.status).toBe('corrupted');
      expect(s2.runStatus).toBe('corrupted');
      expect(s2.status).toBe('corrupted');

      expect(copySaveSlot(1, 0, storage, { overwrite: true, content: invalidPack })).toEqual({
        ok: false,
        reason: 'source_unreadable',
      });
      expect(copySaveSlot(2, 0, storage, { overwrite: true, content: invalidPack })).toEqual({
        ok: false,
        reason: 'source_unreadable',
      });
    });

    it('[Stage 7.1] measureSaveSlotStorageUsage reports exact per-slot char & key counts read-only and fails closed on hostile/unavailable storage', () => {
      const storage = new TrackedMemoryStorage();
      const emptyReport = measureSaveSlotStorageUsage(storage);
      expect(emptyReport).toEqual({
        available: true,
        activeSlotId: 0,
        activeSlotKeyChars: 0,
        slots: [
          { slotId: 0, metaChars: 0, runChars: 0, backupChars: 0, txnChars: 0, replayChars: 0, totalChars: 0, keyCount: 0 },
          { slotId: 1, metaChars: 0, runChars: 0, backupChars: 0, txnChars: 0, replayChars: 0, totalChars: 0, keyCount: 0 },
          { slotId: 2, metaChars: 0, runChars: 0, backupChars: 0, txnChars: 0, replayChars: 0, totalChars: 0, keyCount: 0 },
        ],
        totalChars: 0,
        totalKeyCount: 0,
      });

      const slot0Keys = getSlotStorageKeys(0);
      const slot1Keys = getSlotStorageKeys(1);
      const slot2ReplayKey = resolveSlotStorageKey(2, REPLAY_SLOT_STORAGE_KEY);
      storage.store.set(ACTIVE_SAVE_SLOT_KEY, '1');
      storage.store.set(slot0Keys.metaKey, 'meta-00000'); // 10
      storage.store.set(slot0Keys.metaBackupKey, 'mbak-0'); // 6
      storage.store.set(slot1Keys.runKey, 'run-11111111'); // 12
      storage.store.set(slot1Keys.runBackupKey, 'rbak-11'); // 7
      storage.store.set(slot1Keys.txnKey, 'txn-1'); // 5
      storage.store.set(resolveSlotStorageKey(1, REPLAY_SLOT_STORAGE_KEY), 'NCR1-replay-slot1'); // 17
      storage.store.set(slot2ReplayKey, 'NCR1-2'); // 6

      storage.resetCounters();
      const report = measureSaveSlotStorageUsage(storage);
      // Strictly read-only (0 writes/deletes!)
      expect(storage.setCalls).toBe(0);
      expect(storage.removeCalls).toBe(0);
      expect(report.available).toBe(true);
      expect(report.activeSlotId).toBe(1);
      expect(report.activeSlotKeyChars).toBe(1);
      expect(report.slots[0]).toEqual({
        slotId: 0,
        metaChars: 10,
        runChars: 0,
        backupChars: 6,
        txnChars: 0,
        replayChars: 0,
        totalChars: 16,
        keyCount: 2,
      });
      expect(report.slots[1]).toEqual({
        slotId: 1,
        metaChars: 0,
        runChars: 12,
        backupChars: 7,
        txnChars: 5,
        replayChars: 17,
        totalChars: 41,
        keyCount: 4,
      });
      expect(report.slots[2]).toEqual({
        slotId: 2,
        metaChars: 0,
        runChars: 0,
        backupChars: 0,
        txnChars: 0,
        replayChars: 6,
        totalChars: 6,
        keyCount: 1,
      });
      expect(report.totalChars).toBe(1 + 16 + 41 + 6);
      expect(report.totalKeyCount).toBe(1 + 2 + 4 + 1);

      // Unavailable & throwing storage fail closed without throwing
      expect(measureSaveSlotStorageUsage(null).available).toBe(false);
      storage.throwOnGet = true;
      const errReport = measureSaveSlotStorageUsage(storage);
      storage.throwOnGet = false;
      expect(errReport.available).toBe(false);
      expect(errReport.totalChars).toBe(0);
      expect(errReport.slots).toHaveLength(3);
    });

    it('[Stage 8.2] buildSaveHealthDiagnosticReport & formatSaveHealthDiagnosticText produce deterministic read-only 3-slot diagnostics and fail closed', () => {
      const storage = new TrackedMemoryStorage();
      const slot0 = createSlotScopedStorage(storage, 0);
      const slot0Keys = getSlotStorageKeys(0);
      const slot1Keys = getSlotStorageKeys(1);

      const meta0 = buildMetaWithStats({
        pactedIds: ['echo_eave', 'corrode_moss'],
        bestFloor: 3,
        runsCompleted: 1,
        runsAttempted: 2,
      });
      const run0 = createExploreRun(8201);
      expect(saveMetaProgress(meta0, slot0, () => 1796500000000).ok).toBe(true);
      expect(saveMetaProgress(meta0, slot0, () => 1796500001000).ok).toBe(true); // creates meta.bak
      expect(saveRunState(run0, slot0, () => 1796500002000).ok).toBe(true);
      storage.store.set(resolveSlotStorageKey(0, REPLAY_SLOT_STORAGE_KEY), 'NCR1-0123456789abcdef-e30');
      storage.store.set(slot1Keys.metaKey, '{corrupted_json');
      storage.store.set(slot1Keys.txnKey, '{"schemaVersion":1,"pending":true}');
      storage.store.set(ACTIVE_SAVE_SLOT_KEY, '0');

      storage.resetCounters();
      const report = buildSaveHealthDiagnosticReport(storage, { content: CONTENT_PACK });
      expect(storage.setCalls).toBe(0);
      expect(storage.removeCalls).toBe(0);
      expect(report.available).toBe(true);
      expect(report.activeSlotId).toBe(0);
      expect(report.nearStorageQuota).toBe(false);
      expect(report.warnThresholdChars).toBe(SAVE_STORAGE_SOFT_WARN_CHARS);
      expect(report.totalChars).toBeGreaterThan(0);
      expect(report.totalKeyCount).toBeGreaterThanOrEqual(6);
      expect(report.slots).toHaveLength(3);

      const d0 = report.slots[0]!;
      expect(d0.slotId).toBe(0);
      expect(d0.isActive).toBe(true);
      expect(d0.status).toBe('ok');
      expect(d0.hasMeta).toBe(true);
      expect(d0.hasActiveRun).toBe(true);
      expect(d0.hasShadowBackup).toBe(true);
      expect(d0.hasPendingTxn).toBe(false);
      expect(d0.hasReplaySidecar).toBe(true);
      expect(d0.replayChars).toBe('NCR1-0123456789abcdef-e30'.length);
      expect(d0.totalChars).toBeGreaterThan(d0.replayChars);

      const d1 = report.slots[1]!;
      expect(d1.slotId).toBe(1);
      expect(d1.status).toBe('corrupted');
      expect(d1.hasPendingTxn).toBe(true);
      expect(d1.hasReplaySidecar).toBe(false);

      const d2 = report.slots[2]!;
      expect(d2.slotId).toBe(2);
      expect(d2.status).toBe('empty');
      expect(d2.totalChars).toBe(0);
      expect(d2.keyCount).toBe(0);

      const text = formatSaveHealthDiagnosticText(report);
      expect(text).toContain('Nightcodex');
      expect(text).toContain('档位 1');
      expect(text).toContain('档位 2');
      expect(text).toContain('档位 3');
      expect(text).toContain('.bak');
      expect(text).toContain('replay');
      expect(text).toContain('txn');
      expect(text).not.toContain('{corrupted_json'); // never leaks raw storage payloads!
      expect(slot0Keys.metaKey).toBe(META_STORAGE_KEY);

      // Unavailable & throwing storage fail closed cleanly
      const nullReport = buildSaveHealthDiagnosticReport(null, { content: CONTENT_PACK });
      expect(nullReport.available).toBe(false);
      expect(nullReport.slots.every((s) => s.status === 'storage_unavailable')).toBe(true);
      expect(formatSaveHealthDiagnosticText(nullReport)).toContain('不可用');

      storage.throwOnGet = true;
      const throwReport = buildSaveHealthDiagnosticReport(storage, { content: CONTENT_PACK });
      storage.throwOnGet = false;
      expect(throwReport.available).toBe(false);
    });

    it('[Audit #3] scans storage in a single pass (<= 19 getItem calls, atomic activeSlotId snapshot) and hardens formatSaveHealthDiagnosticText against malformed inputs', () => {
      const storage = new TrackedMemoryStorage();
      const slot0 = createSlotScopedStorage(storage, 0);
      const meta0 = buildMetaWithStats({
        pactedIds: ['echo_eave'],
        bestFloor: 2,
        runsCompleted: 1,
        runsAttempted: 1,
      });
      expect(saveMetaProgress(meta0, slot0, () => 1796500000000).ok).toBe(true);
      storage.store.set(ACTIVE_SAVE_SLOT_KEY, '0');

      // 1. Single-pass read budget: 1 ACTIVE_SAVE_SLOT_KEY + 3 slots * 6 keys = 19 keys max
      storage.resetCounters();
      const report = buildSaveHealthDiagnosticReport(storage, { content: CONTENT_PACK });
      expect(report.available).toBe(true);
      expect(storage.setCalls).toBe(0);
      expect(storage.removeCalls).toBe(0);
      expect(storage.getCalls).toBeLessThanOrEqual(19);

      // 2. Simulated cross-tab active-slot mutation mid-call MUST NOT cause activeSlotId / isActive drift
      let activeKeyReads = 0;
      const driftingStorage: StorageLike = {
        getItem(key: string): string | null {
          if (key === ACTIVE_SAVE_SLOT_KEY) {
            activeKeyReads += 1;
            return activeKeyReads === 1 ? '0' : '2';
          }
          return storage.getItem(key);
        },
        setItem(key: string, value: string): void {
          storage.setItem(key, value);
        },
        removeItem(key: string): void {
          storage.removeItem(key);
        },
      };
      const atomicReport = buildSaveHealthDiagnosticReport(driftingStorage, {
        content: CONTENT_PACK,
      });
      expect(atomicReport.available).toBe(true);
      expect(activeKeyReads).toBe(1);
      expect(atomicReport.activeSlotId).toBe(0);
      expect(atomicReport.slots.filter((s) => s.isActive).map((s) => s.slotId)).toEqual([0]);

      // 3. Malformed / null / NaN reports never throw and never emit 'NaN'
      expect(
        formatSaveHealthDiagnosticText(null as unknown as SaveHealthDiagnosticReport),
      ).toContain('不可用');
      const malformedText = formatSaveHealthDiagnosticText({
        available: true,
        activeSlotId: Number.NaN as unknown as SaveSlotId,
        nearStorageQuota: false,
        totalChars: Number.NaN,
        totalKeyCount: -5,
        warnThresholdChars: 0,
        slots: null as unknown as SaveHealthDiagnosticReport['slots'],
      });
      expect(malformedText).toContain('Nightcodex 存档诊断');
      expect(malformedText).toContain('活跃档位: 1');
      expect(malformedText).not.toContain('NaN');

      const partialBadSlotText = formatSaveHealthDiagnosticText({
        ...report,
        slots: [
          null as unknown as SaveHealthDiagnosticReport['slots'][number],
          {
            ...report.slots[0]!,
            slotId: Number.NaN as unknown as SaveSlotId,
            pactedSpeciesCount: Number.NaN,
            totalSpeciesCount: Number.POSITIVE_INFINITY,
            bestFloor: -3,
            runsAttempted: Number.NaN,
            runsCompleted: Number.NaN,
            keyCount: Number.NaN,
          },
        ],
      });
      expect(partialBadSlotText).not.toContain('NaN');
      expect(partialBadSlotText).not.toContain('Infinity');

      // 4. Hostile options.content getter never throws in buildSaveHealthDiagnosticReport
      const hostileContent = Object.defineProperty({}, 'species', {
        get() {
          throw new Error('HostileDiagnosticContentGetter');
        },
        enumerable: true,
      });
      const hostileReport = buildSaveHealthDiagnosticReport(storage, {
        content: hostileContent as ContentPack,
      });
      expect(hostileReport.slots).toHaveLength(3);
    });

    it('[Stage 9.1] inspectSaveSlotsWithUsage performs <= 19 getItem calls (0 set/remove), maintains atomic activeSlotId snapshot, and fails closed on null/throwing storage or hostile options.content', () => {
      const storage = new TrackedMemoryStorage();
      const slot0 = createSlotScopedStorage(storage, 0);
      const meta0 = buildMetaWithStats({
        pactedIds: ['echo_eave'],
        bestFloor: 2,
        runsCompleted: 1,
        runsAttempted: 1,
      });
      expect(saveMetaProgress(meta0, slot0, () => 1796500000000).ok).toBe(true);
      storage.store.set(ACTIVE_SAVE_SLOT_KEY, '0');

      storage.resetCounters();
      const snapshot = inspectSaveSlotsWithUsage(storage, { content: CONTENT_PACK });
      expect(snapshot.slots).toHaveLength(3);
      expect(snapshot.usage.available).toBe(true);
      expect(storage.setCalls).toBe(0);
      expect(storage.removeCalls).toBe(0);
      expect(storage.getCalls).toBeGreaterThan(0);
      expect(storage.getCalls).toBeLessThanOrEqual(19);

      // Atomic activeSlotId snapshot under simulated cross-tab mutation mid-call
      let activeKeyReads = 0;
      const driftingStorage: StorageLike = {
        getItem(key: string): string | null {
          if (key === ACTIVE_SAVE_SLOT_KEY) {
            activeKeyReads += 1;
            return activeKeyReads === 1 ? '0' : '2';
          }
          return storage.getItem(key);
        },
        setItem(key: string, value: string): void {
          storage.setItem(key, value);
        },
        removeItem(key: string): void {
          storage.removeItem(key);
        },
      };
      const atomicSnap = inspectSaveSlotsWithUsage(driftingStorage, { content: CONTENT_PACK });
      expect(activeKeyReads).toBe(1);
      expect(atomicSnap.usage.available).toBe(true);
      expect(atomicSnap.usage.activeSlotId).toBe(0);
      expect(atomicSnap.slots.filter((s) => s.isActive).map((s) => s.slotId)).toEqual([0]);

      // Fails closed on null or throwing storage
      const nullSnapshot = inspectSaveSlotsWithUsage(null, { content: CONTENT_PACK });
      expect(nullSnapshot.usage.available).toBe(false);
      expect(nullSnapshot.slots[0]?.status).toBe('storage_unavailable');

      storage.throwOnGet = true;
      const throwSnapshot = inspectSaveSlotsWithUsage(storage, { content: CONTENT_PACK });
      storage.throwOnGet = false;
      expect(throwSnapshot.usage.available).toBe(false);
      expect(throwSnapshot.slots[0]?.status).toBe('storage_unavailable');

      // Hostile content options fails closed gracefully
      const hostileContent = Object.defineProperty({}, 'species', {
        get() {
          throw new Error('HostileInspectContent');
        },
        enumerable: true,
      });
      const hostileSnapshot = inspectSaveSlotsWithUsage(storage, {
        content: hostileContent as ContentPack,
      });
      expect(hostileSnapshot.slots).toHaveLength(3);

      // [Audit #2] Buggy custom StorageLike returning undefined/number/object instead of string | null
      const buggyStorage: StorageLike = {
        getItem(key: string): string | null {
          if (key === ACTIVE_SAVE_SLOT_KEY) return undefined as unknown as string | null;
          if (key.includes('meta')) return 12345 as unknown as string | null;
          return {} as unknown as string | null;
        },
        setItem(): void {},
        removeItem(): void {},
      };
      const buggyDiag = buildSaveHealthDiagnosticReport(buggyStorage, { content: CONTENT_PACK });
      expect(buggyDiag.available).toBe(true);
      expect(buggyDiag.totalChars).toBe(0);
      const buggyUnified = inspectSaveSlotsWithUsage(buggyStorage, { content: CONTENT_PACK });
      expect(buggyUnified.usage.available).toBe(true);
      expect(buggyUnified.usage.totalChars).toBe(0);
    });
  });

  describe('Stage 17.2 classifyCrossTabStorageEvent', () => {
    it('classifies null clear(), undefined, empty string, active pointer, all 6 keys per slot, unrelated keys, and invalid activeSlotId', () => {
      // 1. localStorage.clear() emits key: null -> active_slot_mutated
      for (const activeId of SAVE_SLOT_IDS) {
        const res: CrossTabStorageEventEffect = classifyCrossTabStorageEvent(null, activeId);
        expect(res).toEqual({ kind: 'active_slot_mutated', key: null });
      }

      // 2. undefined / empty string -> ignore
      expect(classifyCrossTabStorageEvent(undefined, 0)).toEqual({ kind: 'ignore' });
      expect(classifyCrossTabStorageEvent('', 0)).toEqual({ kind: 'ignore' });
      expect(classifyCrossTabStorageEvent(undefined, 2)).toEqual({ kind: 'ignore' });
      expect(classifyCrossTabStorageEvent('', 2)).toEqual({ kind: 'ignore' });

      // 3. ACTIVE_SAVE_SLOT_KEY -> active_slot_pointer_changed
      expect(classifyCrossTabStorageEvent(ACTIVE_SAVE_SLOT_KEY, 0)).toEqual({
        kind: 'active_slot_pointer_changed',
      });
      expect(classifyCrossTabStorageEvent(ACTIVE_SAVE_SLOT_KEY, 2)).toEqual({
        kind: 'active_slot_pointer_changed',
      });

      // 4. All 6 keys of each slot across all activeSlotIds
      const getSixKeysForSlot = (slotId: SaveSlotId): readonly string[] => {
        const keys = getSlotStorageKeys(slotId);
        return [
          keys.metaKey,
          keys.runKey,
          keys.metaBackupKey,
          keys.runBackupKey,
          keys.txnKey,
          resolveSlotStorageKey(slotId, REPLAY_SLOT_STORAGE_KEY),
        ];
      };

      for (const activeId of SAVE_SLOT_IDS) {
        for (const keySlotId of SAVE_SLOT_IDS) {
          for (const key of getSixKeysForSlot(keySlotId)) {
            const effect = classifyCrossTabStorageEvent(key, activeId);
            if (keySlotId === activeId) {
              expect(effect).toEqual({ kind: 'active_slot_mutated', key });
            } else {
              expect(effect).toEqual({ kind: 'other_slot_mutated', slotId: keySlotId, key });
            }
          }
        }
      }

      // 5. Unrelated keys -> ignore
      expect(classifyCrossTabStorageEvent('nightcodex.motion', 0)).toEqual({ kind: 'ignore' });
      expect(classifyCrossTabStorageEvent('nightcodex.motion', 1)).toEqual({ kind: 'ignore' });
      expect(classifyCrossTabStorageEvent('foo', 0)).toEqual({ kind: 'ignore' });
      expect(classifyCrossTabStorageEvent('nightcodex.slot9.meta.v1', 0)).toEqual({
        kind: 'ignore',
      });

      // 6. Invalid activeSlotId falls back safely to slot 0
      const slot0Meta = getSlotStorageKeys(0).metaKey;
      const slot1Meta = getSlotStorageKeys(1).metaKey;
      expect(classifyCrossTabStorageEvent(slot0Meta, -1 as SaveSlotId)).toEqual({
        kind: 'active_slot_mutated',
        key: slot0Meta,
      });
      expect(classifyCrossTabStorageEvent(slot0Meta, -0 as SaveSlotId)).toEqual({
        kind: 'active_slot_mutated',
        key: slot0Meta,
      });
      expect(classifyCrossTabStorageEvent(slot1Meta, 3 as SaveSlotId)).toEqual({
        kind: 'other_slot_mutated',
        slotId: 1,
        key: slot1Meta,
      });
      expect(classifyCrossTabStorageEvent(slot0Meta, '1' as unknown as SaveSlotId)).toEqual({
        kind: 'active_slot_mutated',
        key: slot0Meta,
      });
    });
  });
});
