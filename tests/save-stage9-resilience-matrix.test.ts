import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  createReplayRecorder,
  loadRunReplayLog,
  replayRun,
  resumeReplayRecorderFromLog,
  saveRunReplayLog,
} from '../src/save/replay';
import {
  ACTIVE_SAVE_SLOT_KEY,
  REPLAY_SLOT_STORAGE_KEY,
  buildSaveHealthDiagnosticReport,
  copySaveSlot,
  createSlotScopedStorage,
  deleteSaveSlot,
  formatSaveHealthDiagnosticText,
  getSlotStorageKeys,
  inspectSaveSlotsWithUsage,
  resolveSlotStorageKey,
} from '../src/save/slots';
import {
  commitSettledRunToStorage,
  createDefaultMetaProgress,
  exportMetaBackupCode,
  importMetaBackupToStorage,
  inspectMetaBackupCode,
  loadMetaSave,
  loadRunSave,
  mergeMetaFromRun,
  saveMetaProgress,
  saveRunState,
  settleRunToMeta,
  type MetaProgress,
  type StorageLike,
} from '../src/save/storage';
import { createRun, stateHash, step, type Direction, type Loadout, type RunState } from '../src/sim/index';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(TEST_DIR, '..');

class TrackedMatrixStorage implements StorageLike {
  public readonly store = new Map<string, string>();
  public getCalls = 0;
  public setCalls = 0;
  public removeCalls = 0;
  public tearOnSetKeyOnce: string | null = null;
  public throwOnSet = false;

  public getItem(key: string): string | null {
    this.getCalls += 1;
    return this.store.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
    this.setCalls += 1;
    if (this.throwOnSet) {
      throw new Error('QuotaExceededError');
    }
    if (this.tearOnSetKeyOnce !== null && key === this.tearOnSetKeyOnce) {
      this.tearOnSetKeyOnce = null;
      this.store.set(key, value.slice(0, Math.max(1, Math.floor(value.length / 2))));
      throw new Error('SimulatedTornWrite');
    }
    this.store.set(key, value);
  }

  public removeItem(key: string): void {
    this.removeCalls += 1;
    this.store.delete(key);
  }

  public resetMetrics(): void {
    this.getCalls = 0;
    this.setCalls = 0;
    this.removeCalls = 0;
  }
}

const TEST_LOADOUT: Loadout = {
  starterParty: [
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_moss' },
    { speciesId: 'ember_candle' },
  ],
  maxFloors: 5,
  content: CONTENT_PACK,
};

function advanceReplayRecorder(seed: number, steps: number): {
  readonly recorder: ReturnType<typeof createReplayRecorder>;
  readonly state: RunState;
} {
  const recorder = createReplayRecorder(seed, TEST_LOADOUT, { content: CONTENT_PACK });
  const dirs: readonly Direction[] = ['right', 'down', 'left', 'up'];
  for (let i = 0; i < steps; i += 1) {
    const cur = recorder.getCurrentState();
    let moved = false;
    for (const dir of dirs) {
      const next = step(cur, { type: 'move', dir }, CONTENT_PACK);
      if (next.phase === 'explore' && next.stats.stepsTaken > cur.stats.stepsTaken) {
        recorder.recordTransition({ type: 'move', dir }, next);
        moved = true;
        break;
      }
    }
    if (!moved) {
      const waited = step(cur, { type: 'wait' }, CONTENT_PACK);
      recorder.recordTransition({ type: 'wait' }, waited);
    }
  }
  return { recorder, state: recorder.getCurrentState() };
}

describe('Stage 9.3 — Cross-Subsystem 3-Slot Multi-Fault Resilience Matrix', () => {
  it('1. inspects 3 simultaneous multi-fault slots in <= 19 getItem calls with 0 writes, 0 mutations, and zero payload leakage', () => {
    const storage = new TrackedMatrixStorage();
    const slot0 = createSlotScopedStorage(storage, 0);
    const slot1 = createSlotScopedStorage(storage, 1);
    const slot0Keys = getSlotStorageKeys(0);
    const slot1Keys = getSlotStorageKeys(1);
    const slot2Keys = getSlotStorageKeys(2);

    // Slot 0: healthy meta + .bak shadow backup + active run + matching NCR1 replay sidecar
    const { recorder: rec0, state: run0 } = advanceReplayRecorder(93001, 2);
    const meta0 = mergeMetaFromRun(createDefaultMetaProgress(CONTENT_PACK), run0, {
      authoritativeTotalSpecies: CONTENT_PACK.species.length,
    });
    expect(saveMetaProgress(meta0, slot0, () => 1797000001000, { content: CONTENT_PACK }).ok).toBe(true);
    expect(saveMetaProgress(meta0, slot0, () => 1797000002000, { content: CONTENT_PACK }).ok).toBe(true); // rotates .bak
    expect(saveRunState(run0, slot0, () => 1797000003000).ok).toBe(true);
    expect(saveRunReplayLog(rec0.finalize(), slot0).ok).toBe(true);

    // Slot 1: real torn-write WAL settlement crash (corrupted primary meta + valid .bak + prepared txn + residual run)
    const run1Base = createRun(93002, TEST_LOADOUT);
    const meta1 = mergeMetaFromRun(createDefaultMetaProgress(CONTENT_PACK), run1Base, {
      authoritativeTotalSpecies: CONTENT_PACK.species.length,
    });
    const terminalRun1: RunState = {
      ...run1Base,
      phase: 'victory',
      floor: 5,
      maxFloors: 5,
      stats: { ...run1Base.stats, battlesWon: 6, maxFloorReached: 5 },
    };
    expect(saveMetaProgress(meta1, slot1, () => 1797000004000, { content: CONTENT_PACK }).ok).toBe(true);
    expect(saveRunState(run1Base, slot1, () => 1797000005000).ok).toBe(true);
    storage.tearOnSetKeyOnce = slot1Keys.metaKey;
    const crashed = commitSettledRunToStorage(
      meta1,
      terminalRun1,
      CONTENT_PACK,
      slot1,
      () => 1797000006000,
      { useTransactionLog: true },
    );
    expect(crashed.metaWrite.ok).toBe(false);
    expect(storage.store.has(slot1Keys.txnKey)).toBe(true);

    // Slot 2: future-schema (schemaVersion: 99) meta + future-schema NCR2 replay sidecar
    const secretMarker = 'FUTURE_SECRET_MARKER_99';
    storage.store.set(
      slot2Keys.metaKey,
      JSON.stringify({ schemaVersion: 99, savedAt: 1797000007000, secretMarker }),
    );
    storage.store.set(
      resolveSlotStorageKey(2, REPLAY_SLOT_STORAGE_KEY),
      `NCR2-0123456789abcdef-${secretMarker}`,
    );
    storage.store.set(ACTIVE_SAVE_SLOT_KEY, '0');

    const snapshotBefore = new Map(storage.store);

    // Verify buildSaveHealthDiagnosticReport: <= 19 getItem, 0 set/remove, exact per-slot flags
    storage.resetMetrics();
    const report = buildSaveHealthDiagnosticReport(storage, { content: CONTENT_PACK });
    expect(storage.getCalls).toBeGreaterThan(0);
    expect(storage.getCalls).toBeLessThanOrEqual(19);
    expect(storage.setCalls).toBe(0);
    expect(storage.removeCalls).toBe(0);
    expect(report.available).toBe(true);
    expect(report.activeSlotId).toBe(0);
    expect(report.slots).toHaveLength(3);

    const d0 = report.slots[0]!;
    expect(d0.status).toBe('ok');
    expect(d0.isActive).toBe(true);
    expect(d0.hasMeta).toBe(true);
    expect(d0.hasActiveRun).toBe(true);
    expect(d0.hasShadowBackup).toBe(true);
    expect(d0.hasPendingTxn).toBe(false);
    expect(d0.hasReplaySidecar).toBe(true);

    const d1 = report.slots[1]!;
    expect(d1.isActive).toBe(false);
    expect(d1.hasShadowBackup).toBe(true);
    expect(d1.hasPendingTxn).toBe(true);
    expect(d1.hasActiveRun).toBe(true);
    expect(d1.hasReplaySidecar).toBe(false);

    const d2 = report.slots[2]!;
    expect(d2.status).toBe('version_mismatch');
    expect(d2.hasReplaySidecar).toBe(true);
    expect(d2.hasPendingTxn).toBe(false);

    // Verify inspectSaveSlotsWithUsage: <= 19 getItem, 0 set/remove, exact agreement with report
    storage.resetMetrics();
    const unified = inspectSaveSlotsWithUsage(storage, { content: CONTENT_PACK });
    expect(storage.getCalls).toBeGreaterThan(0);
    expect(storage.getCalls).toBeLessThanOrEqual(19);
    expect(storage.setCalls).toBe(0);
    expect(storage.removeCalls).toBe(0);
    expect(unified.usage.available).toBe(true);
    expect(unified.usage.activeSlotId).toBe(0);
    expect(unified.slots.map((s) => s.status)).toEqual(report.slots.map((s) => s.status));

    // Verify zero key mutation across all 3 slots
    expect(storage.store.size).toBe(snapshotBefore.size);
    for (const [k, v] of snapshotBefore.entries()) {
      expect(storage.store.get(k)).toBe(v);
    }

    // Verify formatSaveHealthDiagnosticText never leaks raw JSON or future-schema payload strings
    const text = formatSaveHealthDiagnosticText(report);
    expect(text).toContain('Nightcodex 存档诊断');
    expect(text).toContain('.bak');
    expect(text).toContain('replay');
    expect(text).toContain('txn');
    expect(text).toContain('高版本锁');
    expect(text).not.toContain(secretMarker);
    expect(text).not.toContain('schemaVersion');
    expect(slot0Keys.metaKey).not.toBe(slot1Keys.metaKey);
  });

  it('2. copies healthy slot + O(1)-hydratable replay without .bak/txn, blocks copy of pending-WAL slot, and deletes future slot cleanly', () => {
    const storage = new TrackedMatrixStorage();
    const slot0 = createSlotScopedStorage(storage, 0);
    const slot1 = createSlotScopedStorage(storage, 1);
    const slot0Keys = getSlotStorageKeys(0);
    const slot1Keys = getSlotStorageKeys(1);
    const slot2Keys = getSlotStorageKeys(2);

    // Seed Slot 0 with healthy meta + .bak + active run + NCR1 replay sidecar
    const { recorder: rec0, state: run0 } = advanceReplayRecorder(93011, 2);
    const meta0 = mergeMetaFromRun(createDefaultMetaProgress(CONTENT_PACK), run0, {
      authoritativeTotalSpecies: CONTENT_PACK.species.length,
    });
    expect(saveMetaProgress(meta0, slot0, () => 1797000011000, { content: CONTENT_PACK }).ok).toBe(true);
    expect(saveMetaProgress(meta0, slot0, () => 1797000012000, { content: CONTENT_PACK }).ok).toBe(true);
    expect(saveRunState(run0, slot0, () => 1797000013000).ok).toBe(true);
    expect(saveRunReplayLog(rec0.finalize(), slot0).ok).toBe(true);
    expect(storage.store.has(slot0Keys.metaBackupKey)).toBe(true);

    // Copy Slot 0 -> empty Slot 1: meta + run + replay copied, .bak & txn NOT copied
    const copyRes = copySaveSlot(0, 1, storage, { content: CONTENT_PACK });
    expect(copyRes).toEqual({
      ok: true,
      sourceSlot: 0,
      targetSlot: 1,
      copiedMeta: true,
      copiedRun: true,
    });
    expect(storage.store.has(slot1Keys.metaKey)).toBe(true);
    expect(storage.store.has(slot1Keys.runKey)).toBe(true);
    expect(storage.store.has(resolveSlotStorageKey(1, REPLAY_SLOT_STORAGE_KEY))).toBe(true);
    expect(storage.store.has(slot1Keys.metaBackupKey)).toBe(false);
    expect(storage.store.has(slot1Keys.txnKey)).toBe(false);

    // Copied Slot 1 replay sidecar hydrates O(1) onto Slot 1's loaded RunState and verifies 100%
    const loadedRun1 = loadRunSave(slot1);
    const loadedReplay1 = loadRunReplayLog(slot1);
    expect(loadedRun1.status).toBe('ok');
    expect(loadedReplay1.status).toBe('ok');
    if (loadedRun1.status === 'ok' && loadedReplay1.status === 'ok') {
      const resumed = resumeReplayRecorderFromLog(loadedReplay1.log, loadedRun1.data.state, {
        content: CONTENT_PACK,
      });
      const extraStep = step(loadedRun1.data.state, { type: 'wait' }, CONTENT_PACK);
      resumed.recordTransition({ type: 'wait' }, extraStep);
      const verified = replayRun(resumed.finalize(), {
        content: CONTENT_PACK,
        verifyContentFingerprint: true,
      });
      expect(verified.ok).toBe(true);
      expect(verified.finalStateHash).toBe(stateHash(extraStep));
    }

    // Seed pending WAL on Slot 1 -> copySaveSlot(1, 2) MUST fail closed with source_unreadable
    storage.store.set(
      slot1Keys.txnKey,
      JSON.stringify({ schemaVersion: 1, txnId: 'pending93011', phase: 'prepared' }),
    );
    const copyBlocked = copySaveSlot(1, 2, storage, { content: CONTENT_PACK });
    expect(copyBlocked).toEqual({ ok: false, reason: 'source_unreadable' });
    expect(storage.store.has(slot2Keys.metaKey)).toBe(false);
    expect(storage.store.has(slot2Keys.runKey)).toBe(false);

    // Seed future-schema payload on Slot 2 -> deleteSaveSlot(2) clears Slot 2 cleanly without touching Slot 0 or Slot 1
    storage.store.set(slot2Keys.metaKey, JSON.stringify({ schemaVersion: 99 }));
    storage.store.set(resolveSlotStorageKey(2, REPLAY_SLOT_STORAGE_KEY), 'NCR2-deadbeefdeadbeef-e30');
    const slot0MetaRaw = storage.store.get(slot0Keys.metaKey);
    const slot1MetaRaw = storage.store.get(slot1Keys.metaKey);
    expect(deleteSaveSlot(2, storage).ok).toBe(true);
    expect(storage.store.has(slot2Keys.metaKey)).toBe(false);
    expect(storage.store.has(resolveSlotStorageKey(2, REPLAY_SLOT_STORAGE_KEY))).toBe(false);
    expect(storage.store.get(slot0Keys.metaKey)).toBe(slot0MetaRaw);
    expect(storage.store.get(slot1Keys.metaKey)).toBe(slot1MetaRaw);
  });

  it('3. enforces read-only NC1 inspection, prototype-pollution immunity, and quota-safe storage rollback', () => {
    const storage = new TrackedMatrixStorage();
    const base = createDefaultMetaProgress(CONTENT_PACK);
    const sp0 = CONTENT_PACK.species[0]!.id;
    const affix0 = CONTENT_PACK.affixes[0]!.id;
    const richRun = createRun(93021, TEST_LOADOUT);
    const richTerminal: RunState = {
      ...richRun,
      phase: 'victory',
      floor: 5,
      maxFloors: 5,
      relics: [
        {
          id: 'relic_night_lantern',
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        },
      ],
      codex: {
        ...richRun.codex,
        entries: {
          ...richRun.codex.entries,
          [sp0]: {
            speciesId: sp0,
            seenCount: 2,
            pactedCount: 1,
            discoveredAffixes: [affix0],
          },
        },
        pactedSpeciesCount: Math.max(1, richRun.codex.pactedSpeciesCount),
      },
      stats: { ...richRun.stats, battlesWon: 8, maxFloorReached: 5 },
    };
    const richerMeta: MetaProgress = settleRunToMeta(base, richTerminal, CONTENT_PACK);
    expect(saveMetaProgress(richerMeta, storage, () => 1797000021000, { content: CONTENT_PACK }).ok).toBe(true);

    // Inspecting against live MetaSavePayload (from loadMetaSave) works without mutating payload or storage
    const loadedPayload = loadMetaSave(storage, { content: CONTENT_PACK });
    expect(loadedPayload.status).toBe('ok');
    if (loadedPayload.status !== 'ok') return;

    const baseCodeRes = exportMetaBackupCode(base, { content: CONTENT_PACK });
    expect(baseCodeRes.ok).toBe(true);
    if (!baseCodeRes.ok) return;

    const payloadBefore = JSON.stringify(loadedPayload.data);
    storage.resetMetrics();
    const inspected = inspectMetaBackupCode(baseCodeRes.code, loadedPayload.data, {
      content: CONTENT_PACK,
    });
    expect(inspected.ok).toBe(true);
    if (inspected.ok) {
      expect(inspected.isDowngradeVsCurrent).toBe(true);
      expect(inspected.current?.bestFloor).toBe(5);
    }
    expect(JSON.stringify(loadedPayload.data)).toBe(payloadBefore);
    expect(storage.setCalls).toBe(0);
    expect(storage.removeCalls).toBe(0);

    // Prototype-polluted crafted NC1 payload fails closed with zero Object.prototype mutation
    const pollutedBody =
      '{"schemaVersion":1,"meta":{"__proto__":{"ncStage9Polluted":true},"constructor":{"prototype":{"ncStage9Admin":true}}}}';
    const b64url = Buffer.from(pollutedBody, 'utf8')
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/g, '');
    const pollutedRes = inspectMetaBackupCode(`NC1-0123456789abcdef-${b64url}`, richerMeta, {
      content: CONTENT_PACK,
    });
    expect(pollutedRes.ok).toBe(false);
    expect((Object.prototype as Record<string, unknown>)['ncStage9Polluted']).toBeUndefined();
    expect((Object.prototype as Record<string, unknown>)['ncStage9Admin']).toBeUndefined();

    // Quota exhaustion on importMetaBackupToStorage leaves existing signed save 100% intact
    const prevRawMeta = storage.store.get(getSlotStorageKeys(0).metaKey);
    storage.throwOnSet = true;
    const quotaFail = importMetaBackupToStorage(baseCodeRes.code, storage, {
      mode: 'replace',
      content: CONTENT_PACK,
    });
    storage.throwOnSet = false;
    expect(quotaFail.ok).toBe(false);
    expect(storage.store.get(getSlotStorageKeys(0).metaKey)).toBe(prevRawMeta);
  });

  it('4. contains zero originality redline terms', () => {
    const forbidden = [
      String.fromCharCode(0x70, 0x6f, 0x6b, 0x65, 0x6d, 0x6f, 0x6e),
      String.fromCharCode(0x70, 0x6f, 0x6b, 0xe9, 0x6d, 0x6f, 0x6e),
      String.fromCharCode(0x70, 0x6f, 0x6b, 0x65),
      String.fromCharCode(0x70, 0x6f, 0x63, 0x6b, 0x65, 0x74, 0x20, 0x6d, 0x6f, 0x6e, 0x73, 0x74, 0x65, 0x72),
      String.fromCharCode(0x7cbe, 0x7075),
      String.fromCharCode(0x91ce, 0x517d),
      String.fromCharCode(0x6536, 0x670d),
      String.fromCharCode(0x9a6f, 0x517d),
      String.fromCharCode(0x6355, 0x517d),
      String.fromCharCode(0x6355, 0x83b7),
      String.fromCharCode(0x6355, 0x6349),
      String.fromCharCode(0x6293, 0x6355),
      String.fromCharCode(0x56fe, 0x9274),
      String.fromCharCode(0x9053, 0x9986),
      String.fromCharCode(0x8bad, 0x7ec3, 0x5bb6),
      String.fromCharCode(0x8bad, 0x7ec3, 0x5e08),
      String.fromCharCode(0x5b9d, 0x53ef, 0x68a6),
      String.fromCharCode(0x53e3, 0x888b, 0x5996, 0x602a),
    ];
    const src = readFileSync(resolve(REPO_ROOT, 'tests/save-stage9-resilience-matrix.test.ts'), 'utf8').toLowerCase();
    for (const word of forbidden) {
      expect(src).not.toContain(word);
    }
  });
});
