import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  SETTLEMENT_TXN_STORAGE_KEY,
  atomicWriteWithShadowBackup,
  classifyStandardLoadResult,
  computeSettlementFingerprint,
  executeTransactionalSettlement,
  getBackupStorageKey,
  loadWithShadowBackupFallback,
  recoverPendingSettlementTxn,
  type AtomicStorageLike,
  type MetaInspection,
  type RunInspection,
} from '../src/save/atomicStorage';
import {
  createAutosaveController,
  type AutosaveFlushTrigger,
} from '../src/save/autosave';
import {
  copySaveSlot,
  createSlotScopedStorage,
  deleteSaveSlot,
  getSlotStorageKeys,
  listSaveSlots,
  switchSaveSlot,
} from '../src/save/slots';
import {
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  createDefaultMetaProgress,
  loadMetaSave,
  loadRunSave,
  saveMetaProgress,
  saveRunState,
  settleRunToMeta,
  type MetaProgress,
  type StorageLike,
} from '../src/save/storage';
import { createRun, stateHash, step, type RunState } from '../src/sim/index';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(TEST_DIR, '..');

class SeamFaultyStorage implements StorageLike, AtomicStorageLike {
  public readonly store = new Map<string, string>();
  public readonly ops: Array<{ readonly op: 'set' | 'remove'; readonly key: string; readonly snapshot: Map<string, string> }> = [];
  public recordSnapshots = false;
  public readonly failGetKeys = new Set<string>();
  public readonly failSetKeys = new Set<string>();
  public readonly tornWriteOnKeyOnce = new Map<string, number>();

  public static fromSnapshot(snapshot: ReadonlyMap<string, string>): SeamFaultyStorage {
    const next = new SeamFaultyStorage();
    for (const [k, v] of snapshot.entries()) {
      next.store.set(k, v);
    }
    return next;
  }

  public getItem(key: string): string | null {
    if (this.failGetKeys.has(key)) {
      throw new Error(`SecurityError: getItem blocked for ${key}`);
    }
    return this.store.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
    const tornLen = this.tornWriteOnKeyOnce.get(key);
    if (tornLen !== undefined) {
      this.tornWriteOnKeyOnce.delete(key);
      this.store.set(key, value.slice(0, Math.max(0, tornLen)));
      if (this.recordSnapshots) {
        this.ops.push({ op: 'set', key, snapshot: new Map(this.store) });
      }
      throw new Error(`SimulatedTornWriteError: ${key}`);
    }
    if (this.failSetKeys.has(key)) {
      throw new Error(`QuotaExceededError: ${key}`);
    }
    this.store.set(key, value);
    if (this.recordSnapshots) {
      this.ops.push({ op: 'set', key, snapshot: new Map(this.store) });
    }
  }

  public removeItem(key: string): void {
    this.store.delete(key);
    if (this.recordSnapshots) {
      this.ops.push({ op: 'remove', key, snapshot: new Map(this.store) });
    }
  }
}

function makeSingleKeyProxy(targetKey: string, raw: string): StorageLike {
  return {
    getItem: (key) => (key === targetKey ? raw : null),
    setItem: () => {},
    removeItem: () => {},
  };
}

function serializeRealMetaPayload(meta: MetaProgress, savedAt: number): { readonly raw: string; readonly metaHash: string } {
  const scratch = new SeamFaultyStorage();
  const written = saveMetaProgress(meta, scratch, () => savedAt, { content: CONTENT_PACK });
  expect(written.ok).toBe(true);
  const raw = scratch.store.get(META_STORAGE_KEY)!;
  const loaded = loadMetaSave(scratch, { content: CONTENT_PACK });
  expect(loaded.status).toBe('ok');
  return {
    raw,
    metaHash: loaded.status === 'ok' ? loaded.data.metaHash : '',
  };
}

function serializeRealRunPayload(run: RunState, savedAt: number): { readonly raw: string; readonly runStateHash: string } {
  const scratch = new SeamFaultyStorage();
  const written = saveRunState(run, scratch, () => savedAt, { content: CONTENT_PACK });
  expect(written.ok).toBe(true);
  const raw = scratch.store.get(RUN_STORAGE_KEY)!;
  return { raw, runStateHash: stateHash(run) };
}

function createExploreRun(seed: number, maxFloors = 1): RunState {
  return createRun(seed, {
    starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
    maxFloors,
    content: CONTENT_PACK,
  });
}

function finishVictoryRun(activeRun: RunState): RunState {
  return step(
    {
      ...activeRun,
      dungeon: {
        ...activeRun.dungeon,
        playerPos: activeRun.dungeon.stairsPos,
        stairsUnlocked: true,
      },
    },
    { type: 'descend' },
    CONTENT_PACK,
  );
}

function inspectRealMetaWithFallback(storage: AtomicStorageLike, metaKey: string): MetaInspection {
  const outcome = loadWithShadowBackupFallback({
    storage,
    primaryKey: metaKey,
    parseAndValidate: (raw: string) =>
      loadMetaSave(makeSingleKeyProxy(META_STORAGE_KEY, raw), { content: CONTENT_PACK }),
    classifyResult: classifyStandardLoadResult,
    unavailableResult: { status: 'empty', reason: 'storage_unavailable' },
    notFoundResult: { status: 'empty', reason: 'not_found' },
    healPrimaryOnRecovery: true,
  });
  if (outcome.result.status === 'ok') {
    return { status: 'ok', metaHash: outcome.result.data.metaHash };
  }
  if (outcome.result.status === 'version_mismatch') {
    return { status: 'version_mismatch' };
  }
  if (outcome.result.status === 'empty' && outcome.result.reason === 'not_found') {
    return { status: 'empty' };
  }
  if (outcome.primaryClassification === 'recoverable_corruption') {
    return { status: 'recoverable_corrupted' };
  }
  return { status: 'unreadable' };
}

function inspectRealRun(storage: AtomicStorageLike, runKey: string): RunInspection {
  const raw = storage.getItem(runKey);
  if (raw === null || raw.trim().length === 0) {
    return { exists: false, stateHash: null };
  }
  const loaded = loadRunSave(makeSingleKeyProxy(RUN_STORAGE_KEY, raw), { content: CONTENT_PACK });
  if (loaded.status === 'ok') {
    return { exists: true, stateHash: loaded.data.stateHash, isTerminal: false };
  }
  if (loaded.status === 'empty' && loaded.reason === 'terminal_phase') {
    return { exists: true, stateHash: null, isTerminal: true };
  }
  return { exists: true, stateHash: null, isTerminal: false };
}

function validateRealPendingMeta(
  raw: string,
): { readonly ok: true; readonly metaHash: string } | { readonly ok: false } {
  const loaded = loadMetaSave(makeSingleKeyProxy(META_STORAGE_KEY, raw), { content: CONTENT_PACK });
  if (loaded.status !== 'ok') {
    return { ok: false };
  }
  return { ok: true, metaHash: loaded.data.metaHash };
}

function isValidRealMetaRaw(raw: string): boolean {
  return loadMetaSave(makeSingleKeyProxy(META_STORAGE_KEY, raw), { content: CONTENT_PACK }).status === 'ok';
}

describe('Cross-module persistence seams (slots + atomicStorage + storage + autosave)', () => {
  it('blocks copySaveSlot mid-settlement across real scoped slots, then succeeds cleanly after boot WAL recovery with zero double-settlement', () => {
    const baseStorage = new SeamFaultyStorage();
    const switched = switchSaveSlot(1, baseStorage);
    expect(switched.ok).toBe(true);
    if (!switched.ok) return;

    const slot1 = switched.scopedStorage;
    const slot2 = createSlotScopedStorage(baseStorage, 2);

    // Seed Slot 1 with real initial meta + active run
    const meta0 = createDefaultMetaProgress(CONTENT_PACK);
    const serializedM0 = serializeRealMetaPayload(meta0, 1700000100000);
    expect(
      atomicWriteWithShadowBackup({
        storage: slot1,
        primaryKey: META_STORAGE_KEY,
        nextPayload: serializedM0.raw,
        validateExistingPrimary: isValidRealMetaRaw,
      }).ok,
    ).toBe(true);

    const activeRun = createExploreRun(20261210, 1);
    const serializedRun = serializeRealRunPayload(activeRun, 1700000200000);
    expect(
      atomicWriteWithShadowBackup({
        storage: slot1,
        primaryKey: RUN_STORAGE_KEY,
        nextPayload: serializedRun.raw,
      }).ok,
    ).toBe(true);

    // Finish victory run and settle transactionally while recording every intermediate snapshot
    const victoryRun = finishVictoryRun(activeRun);
    expect(victoryRun.phase).toBe('victory');
    const meta1 = settleRunToMeta(meta0, victoryRun, CONTENT_PACK);
    const serializedM1 = serializeRealMetaPayload(meta1, 1700000300000);
    const txnId = computeSettlementFingerprint({
      runStateHash: serializedRun.runStateHash,
      seed: victoryRun.seed,
      floor: victoryRun.floor,
      phase: victoryRun.phase,
      tick: victoryRun.tick,
      metaHashAfter: serializedM1.metaHash,
    });

    baseStorage.recordSnapshots = true;
    const settled = executeTransactionalSettlement({
      storage: slot1,
      metaKey: META_STORAGE_KEY,
      runKey: RUN_STORAGE_KEY,
      txnId,
      runStateHash: serializedRun.runStateHash,
      metaHashBefore: serializedM0.metaHash,
      metaHashAfter: serializedM1.metaHash,
      metaPayload: serializedM1.raw,
      createdAt: 1700000300000,
      validateExistingMeta: isValidRealMetaRaw,
      validateNextMeta: isValidRealMetaRaw,
    });
    expect(settled.ok).toBe(true);

    // For EVERY mid-settlement snapshot where txnKey exists (ops 1..6), copySaveSlot(1 -> 2) MUST fail closed!
    const slot1Keys = getSlotStorageKeys(1);
    let midTxnCount = 0;
    for (const entry of baseStorage.ops) {
      const crashStore = SeamFaultyStorage.fromSnapshot(entry.snapshot);
      if (crashStore.store.has(slot1Keys.txnKey)) {
        midTxnCount += 1;
        expect(copySaveSlot(1, 2, crashStore), `copy mid-txn after ${entry.op}:${entry.key}`).toEqual({
          ok: false,
          reason: 'source_unreadable',
        });

        // After recovering Slot 1 via scoped storage, copySaveSlot(1 -> 2) MUST succeed cleanly!
        const crashSlot1 = createSlotScopedStorage(crashStore, 1);
        const rec = recoverPendingSettlementTxn({
          storage: crashSlot1,
          metaKey: META_STORAGE_KEY,
          runKey: RUN_STORAGE_KEY,
          inspectCurrentMeta: inspectRealMetaWithFallback,
          inspectCurrentRun: inspectRealRun,
          validatePendingMetaPayload: validateRealPendingMeta,
          validateExistingMeta: isValidRealMetaRaw,
        });
        expect(rec.status === 'rolled_forward' || rec.status === 'completed_cleanup').toBe(true);
        expect(copySaveSlot(1, 2, crashStore)).toEqual({
          ok: true,
          sourceSlot: 1,
          targetSlot: 2,
          copiedMeta: true,
          copiedRun: false,
        });
        const clonedMeta = loadMetaSave(createSlotScopedStorage(crashStore, 2), { content: CONTENT_PACK });
        expect(clonedMeta.status).toBe('ok');
        if (clonedMeta.status === 'ok') {
          expect(clonedMeta.data.runsCompleted).toBe(1);
          expect(clonedMeta.data.metaHash).toBe(serializedM1.metaHash);
        }
        expect(loadRunSave(createSlotScopedStorage(crashStore, 2), { content: CONTENT_PACK })).toEqual({
          status: 'empty',
          reason: 'not_found',
        });
      }
    }
    expect(midTxnCount).toBeGreaterThanOrEqual(4);

    // Completed Slot 1 copies cleanly to Slot 2
    expect(copySaveSlot(1, 2, baseStorage)).toEqual({
      ok: true,
      sourceSlot: 1,
      targetSlot: 2,
      copiedMeta: true,
      copiedRun: false,
    });
    const m2 = loadMetaSave(slot2, { content: CONTENT_PACK });
    expect(m2.status === 'ok' && m2.data.runsCompleted).toBe(1);
  });

  it('recovers 0-byte torn real meta write during settlement when metaHashBefore !== null and no .bak exists', () => {
    const baseStorage = new SeamFaultyStorage();
    const slot1 = createSlotScopedStorage(baseStorage, 1);
    const k1 = getSlotStorageKeys(1);

    const meta0 = createDefaultMetaProgress(CONTENT_PACK);
    const serializedM0 = serializeRealMetaPayload(meta0, 1700001000000);
    const activeRun = createExploreRun(20261211, 1);
    const serializedRun = serializeRealRunPayload(activeRun, 1700001100000);
    baseStorage.store.set(k1.metaKey, serializedM0.raw);
    baseStorage.store.set(k1.runKey, serializedRun.raw);

    const victoryRun = finishVictoryRun(activeRun);
    const meta1 = settleRunToMeta(meta0, victoryRun, CONTENT_PACK);
    const serializedM1 = serializeRealMetaPayload(meta1, 1700001200000);
    const txnId = computeSettlementFingerprint({
      runStateHash: serializedRun.runStateHash,
      seed: victoryRun.seed,
      floor: victoryRun.floor,
      phase: victoryRun.phase,
      tick: victoryRun.tick,
      metaHashAfter: serializedM1.metaHash,
    });

    // Inject `.bak` rotation quota failure + 0-byte torn primary meta write
    baseStorage.failSetKeys.add(k1.metaBackupKey);
    baseStorage.tornWriteOnKeyOnce.set(k1.metaKey, 0);

    const exec = executeTransactionalSettlement({
      storage: slot1,
      metaKey: META_STORAGE_KEY,
      runKey: RUN_STORAGE_KEY,
      txnId,
      runStateHash: serializedRun.runStateHash,
      metaHashBefore: serializedM0.metaHash,
      metaHashAfter: serializedM1.metaHash,
      metaPayload: serializedM1.raw,
      createdAt: 1700001200000,
      validateExistingMeta: isValidRealMetaRaw,
      validateNextMeta: isValidRealMetaRaw,
    });
    expect(exec.ok).toBe(false);
    expect(baseStorage.store.get(k1.metaKey)).toBe('');
    expect(baseStorage.store.has(k1.txnKey)).toBe(true);

    // Boot recovery rolls forward real v2 MetaSavePayload cleanly!
    baseStorage.failSetKeys.delete(k1.metaBackupKey);
    const rec = recoverPendingSettlementTxn({
      storage: slot1,
      metaKey: META_STORAGE_KEY,
      runKey: RUN_STORAGE_KEY,
      inspectCurrentMeta: inspectRealMetaWithFallback,
      inspectCurrentRun: inspectRealRun,
      validatePendingMetaPayload: validateRealPendingMeta,
      validateExistingMeta: isValidRealMetaRaw,
    });
    expect(rec.status).toBe('rolled_forward');
    expect(rec.metaWritten).toBe(true);
    expect(rec.runCleared).toBe(true);
    expect(rec.txnCleared).toBe(true);

    const loaded = loadMetaSave(slot1, { content: CONTENT_PACK });
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(loaded.data.metaHash).toBe(serializedM1.metaHash);
      expect(loaded.data.runsCompleted).toBe(1);
    }
    expect(baseStorage.store.has(k1.runKey)).toBe(false);
    expect(baseStorage.store.has(k1.txnKey)).toBe(false);
  });

  it('preserves txnKey when real metaKey read transiently throws, then completes cleanup on next boot with zero double-settlement', () => {
    const baseStorage = new SeamFaultyStorage();
    const slot2 = createSlotScopedStorage(baseStorage, 2);
    const k2 = getSlotStorageKeys(2);

    const meta0 = createDefaultMetaProgress(CONTENT_PACK);
    const serializedM0 = serializeRealMetaPayload(meta0, 1700002000000);
    const activeRun = createExploreRun(20261212, 1);
    const serializedRun = serializeRealRunPayload(activeRun, 1700002100000);
    const victoryRun = finishVictoryRun(activeRun);
    const meta1 = settleRunToMeta(meta0, victoryRun, CONTENT_PACK);
    const serializedM1 = serializeRealMetaPayload(meta1, 1700002200000);
    const txnId = computeSettlementFingerprint({
      runStateHash: serializedRun.runStateHash,
      seed: victoryRun.seed,
      floor: victoryRun.floor,
      phase: victoryRun.phase,
      tick: victoryRun.tick,
      metaHashAfter: serializedM1.metaHash,
    });

    // Simulate crash right after meta_committed while runKey still lingers
    baseStorage.store.set(k2.metaKey, serializedM1.raw);
    baseStorage.store.set(k2.runKey, serializedRun.raw);
    baseStorage.store.set(
      k2.txnKey,
      JSON.stringify({
        schemaVersion: 1,
        txnId,
        runStateHash: serializedRun.runStateHash,
        metaHashBefore: serializedM0.metaHash,
        metaHashAfter: serializedM1.metaHash,
        phase: 'meta_committed',
        createdAt: 1700002200000,
      }),
    );

    // Transient getItem throw on Slot 2 metaKey during Boot #1
    baseStorage.failGetKeys.add(k2.metaKey);
    const rec1 = recoverPendingSettlementTxn({
      storage: slot2,
      metaKey: META_STORAGE_KEY,
      runKey: RUN_STORAGE_KEY,
      inspectCurrentMeta: inspectRealMetaWithFallback,
      inspectCurrentRun: inspectRealRun,
    });
    expect(rec1).toEqual({
      status: 'rolled_back_stale',
      txnId,
      metaWritten: false,
      runCleared: false,
      txnCleared: false,
      reason: 'meta_unreadable',
    });
    expect(baseStorage.store.has(k2.txnKey)).toBe(true);
    expect(baseStorage.store.has(k2.runKey)).toBe(true);

    // Boot #2 once metaKey read recovers -> cleans up runKey & txnKey with zero double-settlement!
    baseStorage.failGetKeys.delete(k2.metaKey);
    const rec2 = recoverPendingSettlementTxn({
      storage: slot2,
      metaKey: META_STORAGE_KEY,
      runKey: RUN_STORAGE_KEY,
      inspectCurrentMeta: inspectRealMetaWithFallback,
      inspectCurrentRun: inspectRealRun,
    });
    expect(rec2.status).toBe('completed_cleanup');
    expect(rec2.runCleared).toBe(true);
    expect(rec2.txnCleared).toBe(true);
    expect(baseStorage.store.has(k2.runKey)).toBe(false);
    expect(baseStorage.store.has(k2.txnKey)).toBe(false);
  });

  it('wires autosave controller end-to-end with slot-scoped atomicStorage + real storage.ts, torn .bak recovery, and crash-safe deleteSaveSlot', () => {
    const baseStorage = new SeamFaultyStorage();
    const switched = switchSaveSlot(2, baseStorage);
    expect(switched.ok).toBe(true);
    if (!switched.ok) return;

    const slot2 = switched.scopedStorage;
    const k2 = getSlotStorageKeys(2);

    let nowMs = 10_000;
    const scheduled: Array<() => void> = [];
    const flushes: AutosaveFlushTrigger[] = [];

    const controller = createAutosaveController({
      config: { debounceMs: 350, maxDirtySteps: 3, maxDirtyMs: 2500 },
      now: () => nowMs,
      scheduleTimer: (fn) => {
        scheduled.push(fn);
        return scheduled.length;
      },
      clearTimer: () => {},
      persistRun: (state, trigger) => {
        flushes.push(trigger);
        const { raw } = serializeRealRunPayload(state, nowMs);
        return atomicWriteWithShadowBackup({
          storage: slot2,
          primaryKey: RUN_STORAGE_KEY,
          nextPayload: raw,
        }).ok;
      },
      clearTerminalRun: (state, trigger) => {
        flushes.push(trigger);
        const prevMetaRes = loadMetaSave(slot2, { content: CONTENT_PACK });
        const prevMeta = prevMetaRes.status === 'ok' ? prevMetaRes.data : null;
        const nextMeta = settleRunToMeta(prevMeta, state, CONTENT_PACK);
        const nextMetaSerialized = serializeRealMetaPayload(nextMeta, nowMs);
        const prevRunRes = loadRunSave(slot2, { content: CONTENT_PACK });
        const runHashForTxn = prevRunRes.status === 'ok' ? prevRunRes.data.stateHash : stateHash(state);
        const txnId = computeSettlementFingerprint({
          runStateHash: runHashForTxn,
          seed: state.seed,
          floor: state.floor,
          phase: state.phase,
          tick: state.tick,
          metaHashAfter: nextMetaSerialized.metaHash,
        });
        return executeTransactionalSettlement({
          storage: slot2,
          metaKey: META_STORAGE_KEY,
          runKey: RUN_STORAGE_KEY,
          txnId,
          runStateHash: runHashForTxn,
          metaHashBefore: prevMetaRes.status === 'ok' ? prevMetaRes.data.metaHash : null,
          metaHashAfter: nextMetaSerialized.metaHash,
          metaPayload: nextMetaSerialized.raw,
          createdAt: nowMs,
          validateExistingMeta: isValidRealMetaRaw,
          validateNextMeta: isValidRealMetaRaw,
        }).ok;
      },
    });

    // Take 3 real explore wait steps -> triggers max_dirty_steps_backstop -> writes Slot 2 run primary
    let cur = createExploreRun(20261213, 1);
    for (let i = 0; i < 3; i += 1) {
      nowMs += 100;
      const next = step(cur, { type: 'wait' }, CONTENT_PACK);
      controller.handleStep(cur, next, { type: 'wait' });
      cur = next;
    }
    expect(flushes).toEqual(['max_dirty_steps_backstop']);
    expect(baseStorage.store.has(k2.runKey)).toBe(true);
    expect(baseStorage.store.has(k2.runBackupKey)).toBe(false); // Contract #1: first write creates NO `.bak`

    // Take 3 more explore wait steps -> second write rotates valid first run into `runKey.bak`
    for (let i = 0; i < 3; i += 1) {
      nowMs += 100;
      const next = step(cur, { type: 'wait' }, CONTENT_PACK);
      controller.handleStep(cur, next, { type: 'wait' });
      cur = next;
    }
    expect(baseStorage.store.has(k2.runBackupKey)).toBe(true);

    // Tear primary runKey on Slot 2 -> listSaveSlots and copySaveSlot(2 -> 1) MUST BOTH recover from runKey.bak!
    const validRunBakRaw = baseStorage.store.get(k2.runBackupKey)!;
    baseStorage.store.set(k2.runKey, validRunBakRaw.slice(0, 16));
    const listBeforeCopy = listSaveSlots(baseStorage, { content: CONTENT_PACK });
    expect(listBeforeCopy[2]?.hasActiveRun).toBe(true);
    expect(listBeforeCopy[2]?.runStatus).toBe('ok');
    expect(copySaveSlot(2, 1, baseStorage, { content: CONTENT_PACK })).toEqual({
      ok: true,
      sourceSlot: 2,
      targetSlot: 1,
      copiedMeta: false,
      copiedRun: true,
    });
    expect(baseStorage.store.get(getSlotStorageKeys(1).runKey)).toBe(validRunBakRaw);
    expect(baseStorage.store.has(getSlotStorageKeys(1).runBackupKey)).toBe(false);

    // Heal Slot 2 run primary and complete victory -> autosave triggers terminal_settle -> transactional WAL settlement!
    baseStorage.store.set(k2.runKey, validRunBakRaw);
    const victory = finishVictoryRun(cur);
    nowMs += 200;
    const termOutcome = controller.handleStep(cur, victory, { type: 'descend' });
    expect(termOutcome.flushed).toBe(true);
    expect(termOutcome.trigger).toBe('terminal_settle');
    expect(baseStorage.store.has(k2.metaKey)).toBe(true);
    expect(baseStorage.store.has(k2.runKey)).toBe(false);
    expect(baseStorage.store.has(k2.runBackupKey)).toBe(false);
    expect(baseStorage.store.has(k2.txnKey)).toBe(false);
    expect(baseStorage.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(false);

    // Delete Slot 2 -> crash-safe order removes any `.bak`/`txn` before primaries
    baseStorage.store.set(getBackupStorageKey(k2.metaKey), baseStorage.store.get(k2.metaKey)!);
    baseStorage.ops.length = 0;
    baseStorage.recordSnapshots = true;
    const del = deleteSaveSlot(2, baseStorage);
    expect(del.ok).toBe(true);
    expect(baseStorage.ops.map((o) => `${o.op}:${o.key}`)).toEqual([
      `remove:${k2.metaBackupKey}`,
      `remove:${k2.metaKey}`,
    ]);
    // Slot 1 clone remains 100% untouched
    expect(loadRunSave(createSlotScopedStorage(baseStorage, 1), { content: CONTENT_PACK }).status).toBe('ok');
  });

  it('keeps tests/save-cross-module-seams.test.ts free of forbidden originality terms', () => {
    const decode = (codes: readonly number[]): string => String.fromCharCode(...codes);
    const selfSource = readFileSync(resolve(REPO_ROOT, 'tests/save-cross-module-seams.test.ts'), 'utf8');
    const lines = selfSource.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      expect(findForbiddenTerm(lines[i]!), `line ${i + 1}`).toBeNull();
    }
    const patterns: readonly RegExp[] = [
      new RegExp(decode([112, 111, 107, 101, 109, 111, 110]), 'i'),
      new RegExp(decode([112, 111, 107, 233, 109, 111, 110]), 'i'),
      new RegExp(`\\b${decode([112, 111, 107, 101])}`, 'i'),
      new RegExp(decode([112, 111, 99, 107, 101, 116, 32, 109, 111, 110, 115, 116, 101, 114]), 'i'),
      new RegExp(decode([31934, 28789, 29699])),
      new RegExp(decode([22823, 24072, 29699])),
      new RegExp(decode([37326, 20861])),
      new RegExp(decode([25910, 26381])),
      new RegExp(decode([39535, 20861])),
      new RegExp(decode([25429, 20861])),
      new RegExp(decode([31934, 28789])),
      new RegExp(decode([25429, 33719])),
      new RegExp(decode([25429, 25417])),
      new RegExp(decode([25235, 25429])),
      new RegExp(decode([22270, 37492])),
      new RegExp(decode([36947, 39302])),
      new RegExp(decode([35757, 32451, 23478])),
      new RegExp(decode([35757, 32451, 24072])),
      new RegExp(decode([23453, 21487, 26790])),
      new RegExp(decode([21475, 34955, 22934, 24618])),
    ];
    for (const pat of patterns) {
      expect(pat.test(selfSource), `matched ${pat.source}`).toBe(false);
    }
  });
});
