import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { createRun, stateHash, step, type ContentPack, type Input, type Loadout, type RunState } from '../src/sim/index';
import {
  MAX_REPLAY_CHECKPOINTS,
  MAX_REPLAY_CODE_CHARS,
  REPLAY_STORAGE_KEY,
  clearRunReplayLog,
  createReplayRecorder,
  decodeReplayCode,
  encodeReplayCode,
  loadRunReplayLog,
  replayRun,
  resumeReplayRecorderFromLog,
  saveRunReplayLog,
  type ReplayLogV1,
  type ReplayStorageLike,
} from '../src/save/replay';
import {
  copySaveSlot,
  createSlotScopedStorage,
  deleteSaveSlot,
  getSlotStorageKeys,
  listSaveSlots,
  resolveSlotStorageKey,
  type SaveSlotId,
} from '../src/save/slots';
import {
  createDefaultMetaProgress,
  saveMetaProgress,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';

class TrackedStorage implements StorageLike, ReplayStorageLike {
  readonly store = new Map<string, string>();
  setCalls = 0;
  removeCalls = 0;
  getCalls = 0;
  throwOnGet = false;
  throwOnSet = false;
  throwOnRemove = false;
  failOnGetKey: string | null = null;
  failOnSetKey: string | null = null;
  failOnRemoveKey: string | null = null;

  resetCounters(): void {
    this.setCalls = 0;
    this.removeCalls = 0;
    this.getCalls = 0;
  }

  getItem(key: string): string | null {
    this.getCalls += 1;
    if (this.throwOnGet || this.failOnGetKey === key) {
      throw new Error(`SecurityError: getItem(${key})`);
    }
    return this.store.has(key) ? this.store.get(key)! : null;
  }

  setItem(key: string, value: string): void {
    this.setCalls += 1;
    if (this.throwOnSet || this.failOnSetKey === key) {
      throw new Error(`QuotaExceededError: setItem(${key})`);
    }
    this.store.set(key, value);
  }

  removeItem(key: string): void {
    this.removeCalls += 1;
    if (this.throwOnRemove || this.failOnRemoveKey === key) {
      throw new Error(`SecurityError: removeItem(${key})`);
    }
    this.store.delete(key);
  }
}

function makeStandardLoadout(): Loadout {
  return {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    difficultyId: 'standard',
    content: CONTENT_PACK,
  };
}

function pickDeterministicInputs(seed: number, count: number): readonly Input[] {
  const dirs: readonly ('up' | 'down' | 'left' | 'right')[] = ['right', 'down', 'left', 'up'];
  const inputs: Input[] = [];
  let s = createRun(seed, makeStandardLoadout());
  for (let i = 0; i < count; i += 1) {
    let chosen: Input;
    if (s.phase === 'explore') {
      chosen = { type: 'move', dir: dirs[i % dirs.length]! };
    } else if (s.phase === 'battle') {
      chosen = { type: 'use_skill', skillIndex: 0, targetIndex: 0 };
    } else if (s.phase === 'reward') {
      chosen = { type: 'choose_reward', optionIndex: 0 };
    } else {
      break;
    }
    inputs.push(chosen);
    s = step(s, chosen, CONTENT_PACK);
  }
  return inputs;
}

describe('Stage 6.2A — Slot-Scoped Replay Persistence & O(1) Resume Hydration', () => {
  describe('saveRunReplayLog / loadRunReplayLog / clearRunReplayLog', () => {
    it('round-trips a valid ReplayLogV1 via REPLAY_STORAGE_KEY and validates expectedFinalStateHash', () => {
      const storage = new TrackedStorage();
      const seed = 20261211;
      const inputs = pickDeterministicInputs(seed, 6);
      const rec = createReplayRecorder(seed, makeStandardLoadout(), {
        content: CONTENT_PACK,
        label: 'slot0-smoke',
        now: () => 1700001000000,
      });
      for (const inp of inputs) {
        rec.recordStep(inp);
      }
      const log = rec.finalize();
      const currentHash = stateHash(rec.getCurrentState());

      const saved = saveRunReplayLog(log, storage);
      expect(saved.ok).toBe(true);
      if (saved.ok) {
        expect(saved.codeLength).toBeGreaterThan(20);
      }
      const raw = storage.store.get(REPLAY_STORAGE_KEY);
      expect(typeof raw).toBe('string');
      expect(raw!.startsWith('NCR1-')).toBe(true);

      const loaded = loadRunReplayLog(storage, {
        content: CONTENT_PACK,
        expectedFinalStateHash: currentHash,
      });
      expect(loaded.status).toBe('ok');
      if (loaded.status === 'ok') {
        expect(loaded.log.seed).toBe(seed >>> 0);
        expect(loaded.log.inputs).toEqual(inputs);
        expect(loaded.log.initialStateHash).toBe(log.initialStateHash);
        expect(loaded.log.finalStateHash).toBe(currentHash);
        expect(loaded.log.metadata?.label).toBe('slot0-smoke');
      }

      // Uppercase 32-hex expectedFinalStateHash is case-normalized cleanly
      const loadedUpper = loadRunReplayLog(storage, {
        content: CONTENT_PACK,
        expectedFinalStateHash: currentHash.toUpperCase(),
      });
      expect(loadedUpper.status).toBe('ok');

      // Mismatched expectedFinalStateHash fails closed; preserves key unless cleanupOnError=true
      const wrongHash = '00000000000000000000000000000000';
      const mismatchKeep = loadRunReplayLog(storage, {
        content: CONTENT_PACK,
        expectedFinalStateHash: wrongHash,
      });
      expect(mismatchKeep).toEqual({ status: 'error', reason: 'state_hash_mismatch' });
      expect(storage.store.has(REPLAY_STORAGE_KEY)).toBe(true);

      const mismatchClean = loadRunReplayLog(storage, {
        content: CONTENT_PACK,
        expectedFinalStateHash: wrongHash,
        cleanupOnError: true,
      });
      expect(mismatchClean).toEqual({ status: 'error', reason: 'state_hash_mismatch' });
      expect(storage.store.has(REPLAY_STORAGE_KEY)).toBe(false);
    });

    it('fails closed on corrupted, oversized, future-version, fingerprint-mismatch, invalid-options, and hostile storage', () => {
      const storage = new TrackedStorage();
      expect(loadRunReplayLog(storage)).toEqual({ status: 'empty' });
      expect(loadRunReplayLog(null)).toEqual({ status: 'error', reason: 'storage_unavailable' });
      expect(saveRunReplayLog({} as ReplayLogV1, null)).toEqual({
        ok: false,
        reason: 'storage_unavailable',
      });
      expect(saveRunReplayLog({} as ReplayLogV1, storage)).toEqual({
        ok: false,
        reason: 'invalid_replay_log',
      });

      // Invalid options (non-hex hash, non-boolean cleanupOnError, hostile getter)
      expect(
        loadRunReplayLog(storage, { expectedFinalStateHash: 'not-hex' }),
      ).toEqual({ status: 'error', reason: 'invalid_options' });
      expect(
        loadRunReplayLog(storage, { cleanupOnError: 'yes' as unknown as boolean }),
      ).toEqual({ status: 'error', reason: 'invalid_options' });
      const hostileOpts = Object.defineProperty({}, 'content', {
        get() {
          throw new Error('HostileOpts');
        },
        enumerable: true,
      });
      expect(loadRunReplayLog(storage, hostileOpts as never)).toEqual({
        status: 'error',
        reason: 'invalid_options',
      });

      // Corrupted & blank payloads cleaned ONLY when cleanupOnError: true
      for (const badRaw of ['   ', 'NCR1-deadbeefdeadbeef-bad', 'x'.repeat(MAX_REPLAY_CODE_CHARS + 16)]) {
        storage.store.set(REPLAY_STORAGE_KEY, badRaw);
        expect(loadRunReplayLog(storage, { cleanupOnError: false })).toEqual({
          status: 'error',
          reason: 'corrupted',
        });
        expect(storage.store.has(REPLAY_STORAGE_KEY)).toBe(true);
        expect(loadRunReplayLog(storage, { cleanupOnError: true })).toEqual({
          status: 'error',
          reason: 'corrupted',
        });
        expect(storage.store.has(REPLAY_STORAGE_KEY)).toBe(false);
      }

      // Future version NCR2-... MUST NEVER be deleted even when cleanupOnError: true!
      const futureCode = 'NCR2-0123456789abcdef-e30';
      storage.store.set(REPLAY_STORAGE_KEY, futureCode);
      expect(loadRunReplayLog(storage, { cleanupOnError: true })).toEqual({
        status: 'error',
        reason: 'unsupported_version',
      });
      expect(storage.store.get(REPLAY_STORAGE_KEY)).toBe(futureCode);

      // Content fingerprint mismatch & invalid custom content pack MUST NEVER delete valid stored replay!
      const rec = createReplayRecorder(4242, makeStandardLoadout(), { content: CONTENT_PACK });
      rec.recordStep({ type: 'move', dir: 'right' });
      expect(saveRunReplayLog(rec.finalize(), storage).ok).toBe(true);
      const storedValid = storage.store.get(REPLAY_STORAGE_KEY)!;

      const subsetPack: ContentPack = {
        ...CONTENT_PACK,
        species: CONTENT_PACK.species.slice(0, 5),
        encounters: CONTENT_PACK.encounters.filter((e) =>
          CONTENT_PACK.species.slice(0, 5).some((s) => s.id === e.speciesId),
        ),
      };
      expect(
        loadRunReplayLog(storage, { content: subsetPack, cleanupOnError: true }),
      ).toEqual({ status: 'error', reason: 'content_fingerprint_mismatch' });
      expect(storage.store.get(REPLAY_STORAGE_KEY)).toBe(storedValid);

      const brokenPack = { ...CONTENT_PACK, species: null } as unknown as ContentPack;
      expect(
        loadRunReplayLog(storage, { content: brokenPack, cleanupOnError: true }),
      ).toEqual({ status: 'error', reason: 'invalid_content_pack' });
      expect(storage.store.get(REPLAY_STORAGE_KEY)).toBe(storedValid);

      // Quota & SecurityError handling
      storage.throwOnSet = true;
      expect(saveRunReplayLog(rec.finalize(), storage)).toEqual({
        ok: false,
        reason: 'quota_or_write_error',
      });
      storage.throwOnSet = false;
      storage.throwOnGet = true;
      expect(loadRunReplayLog(storage)).toEqual({ status: 'error', reason: 'storage_unavailable' });
      expect(clearRunReplayLog(storage)).toBe(false);
      storage.throwOnGet = false;

      // clearRunReplayLog clean removeItem discipline
      storage.resetCounters();
      expect(clearRunReplayLog(storage)).toBe(true);
      expect(storage.removeCalls).toBe(1);
      expect(storage.store.has(REPLAY_STORAGE_KEY)).toBe(false);

      // Already absent -> 0 removeItem calls!
      storage.resetCounters();
      expect(clearRunReplayLog(storage)).toBe(true);
      expect(storage.removeCalls).toBe(0);

      // Throwing removeItem returns false
      storage.store.set(REPLAY_STORAGE_KEY, storedValid);
      storage.throwOnRemove = true;
      expect(clearRunReplayLog(storage)).toBe(false);
      storage.throwOnRemove = false;
      expect(clearRunReplayLog(null)).toBe(false);

      // [Red-Team Bug #1] clearRunReplayLog with preserveFutureVersion: true preserves valid-format NCR2+ (0 removeItem calls)
      storage.store.set(REPLAY_STORAGE_KEY, futureCode);
      storage.resetCounters();
      expect(clearRunReplayLog(storage, { preserveFutureVersion: true })).toBe(true);
      expect(storage.removeCalls).toBe(0);
      expect(storage.store.get(REPLAY_STORAGE_KEY)).toBe(futureCode);
      // Malformed 'NCR2-bad' (missing 3-segment 16-hex checksum) is NOT a valid future version -> cleaned cleanly!
      storage.store.set(REPLAY_STORAGE_KEY, 'NCR2-bad');
      storage.resetCounters();
      expect(clearRunReplayLog(storage, { preserveFutureVersion: true })).toBe(true);
      expect(storage.removeCalls).toBe(1);
      expect(storage.store.has(REPLAY_STORAGE_KEY)).toBe(false);
      // But still removes v1 NCR1 or corrupted payloads cleanly under preserveFutureVersion: true
      storage.store.set(REPLAY_STORAGE_KEY, storedValid);
      storage.resetCounters();
      expect(clearRunReplayLog(storage, { preserveFutureVersion: true })).toBe(true);
      expect(storage.removeCalls).toBe(1);
      expect(storage.store.has(REPLAY_STORAGE_KEY)).toBe(false);
      // And avoids spurious removeItem when hostile getItem returns undefined
      const undefinedGetStorage: ReplayStorageLike = {
        getItem: () => undefined as unknown as string | null,
        setItem: () => {},
        removeItem: () => {
          throw new Error('ShouldNotRemoveWhenUndefined');
        },
      };
      expect(clearRunReplayLog(undefinedGetStorage)).toBe(true);

      // [Stage 17.3] saveRunReplayLog with preserveFutureVersion: true refuses to overwrite valid NCR2+ future replays!
      storage.store.set(REPLAY_STORAGE_KEY, futureCode);
      storage.resetCounters();
      expect(saveRunReplayLog(rec.finalize(), storage, { preserveFutureVersion: true })).toEqual({
        ok: false,
        reason: 'future_version_protected',
      });
      expect(storage.setCalls).toBe(0);
      expect(storage.store.get(REPLAY_STORAGE_KEY)).toBe(futureCode);

      // Malformed 'NCR2-bad' is NOT a valid future version -> preserveFutureVersion: true overwrites cleanly
      storage.store.set(REPLAY_STORAGE_KEY, 'NCR2-bad');
      storage.resetCounters();
      expect(saveRunReplayLog(rec.finalize(), storage, { preserveFutureVersion: true }).ok).toBe(true);
      expect(storage.setCalls).toBe(1);
      expect(storage.store.get(REPLAY_STORAGE_KEY)!.startsWith('NCR1-')).toBe(true);

      // Invalid/hostile options on saveRunReplayLog fail closed with invalid_options (0 setCalls)
      storage.resetCounters();
      expect(
        saveRunReplayLog(rec.finalize(), storage, { preserveFutureVersion: 'yes' as unknown as boolean }),
      ).toEqual({ ok: false, reason: 'invalid_options' });
      expect(saveRunReplayLog(rec.finalize(), storage, null as never)).toEqual({
        ok: false,
        reason: 'invalid_options',
      });
      const hostileSaveOpts = Object.defineProperty({}, 'preserveFutureVersion', {
        get() {
          throw new Error('HostileSaveOpts');
        },
        enumerable: true,
      });
      expect(saveRunReplayLog(rec.finalize(), storage, hostileSaveOpts as never)).toEqual({
        ok: false,
        reason: 'invalid_options',
      });
      expect(storage.setCalls).toBe(0);

      // SecurityError on getItem when preserveFutureVersion: true fails closed as storage_unavailable (0 setCalls)
      storage.throwOnGet = true;
      storage.resetCounters();
      expect(saveRunReplayLog(rec.finalize(), storage, { preserveFutureVersion: true })).toEqual({
        ok: false,
        reason: 'storage_unavailable',
      });
      expect(storage.setCalls).toBe(0);
      storage.throwOnGet = false;
    });
  });

  describe('resumeReplayRecorderFromLog (O(1) hydration across multiple refresh boundaries)', () => {
    it('continues recording seamlessly across two save/refresh cycles and verifies 100% zero-divergence against an unbroken run', () => {
      const storage = new TrackedStorage();
      const seed = 20261299;
      const allInputs = pickDeterministicInputs(seed, 14);
      expect(allInputs.length).toBeGreaterThanOrEqual(10);

      const split1 = Math.floor(allInputs.length / 3);
      const split2 = Math.floor((allInputs.length * 2) / 3);

      // Reference unbroken run
      const refRec = createReplayRecorder(seed, makeStandardLoadout(), {
        content: CONTENT_PACK,
        label: 'continuous',
      });
      for (const inp of allInputs) {
        refRec.recordStep(inp);
      }
      const refLog = refRec.finalize();

      // Segment 1: frames 0..split1 -> save
      const rec1 = createReplayRecorder(seed, makeStandardLoadout(), {
        content: CONTENT_PACK,
        label: 'multi-refresh',
        now: () => 1700002000000,
      });
      for (const inp of allInputs.slice(0, split1)) {
        rec1.recordStep(inp);
      }
      const stateAfterSeg1 = JSON.parse(JSON.stringify(rec1.getCurrentState())) as RunState;
      expect(saveRunReplayLog(rec1.finalize(), storage).ok).toBe(true);

      // Refresh #1: load + O(1) hydrate -> play frames split1..split2 via recordTransition -> save
      const loaded1 = loadRunReplayLog(storage, {
        content: CONTENT_PACK,
        expectedFinalStateHash: stateHash(stateAfterSeg1),
      });
      expect(loaded1.status).toBe('ok');
      if (loaded1.status !== 'ok') return;

      const rec2 = resumeReplayRecorderFromLog(loaded1.log, stateAfterSeg1, {
        content: CONTENT_PACK,
        now: () => 1700002005000,
      });
      expect(rec2.getFrameCount()).toBe(split1);
      expect(stateHash(rec2.initialState)).toBe(refLog.initialStateHash);
      expect(stateHash(rec2.getCurrentState())).toBe(stateHash(stateAfterSeg1));

      let liveState = stateAfterSeg1;
      for (const inp of allInputs.slice(split1, split2)) {
        liveState = step(liveState, inp, CONTENT_PACK);
        rec2.recordTransition(inp, liveState);
      }
      const stateAfterSeg2 = JSON.parse(JSON.stringify(liveState)) as RunState;
      expect(saveRunReplayLog(rec2.finalize(), storage).ok).toBe(true);

      // Refresh #2: load + O(1) hydrate -> play frames split2..end via recordStep -> export NCR1 -> verify!
      const loaded2 = loadRunReplayLog(storage, {
        content: CONTENT_PACK,
        expectedFinalStateHash: stateHash(stateAfterSeg2),
      });
      expect(loaded2.status).toBe('ok');
      if (loaded2.status !== 'ok') return;

      const rec3 = resumeReplayRecorderFromLog(loaded2.log, stateAfterSeg2, {
        content: CONTENT_PACK,
        now: () => 1700002010000,
      });
      expect(rec3.getFrameCount()).toBe(split2);
      for (const inp of allInputs.slice(split2)) {
        rec3.recordStep(inp);
      }
      const finalLog = rec3.finalize();

      expect(finalLog.inputs).toEqual(refLog.inputs);
      expect(finalLog.initialStateHash).toBe(refLog.initialStateHash);
      expect(finalLog.finalStateHash).toBe(refLog.finalStateHash);
      expect(finalLog.metadata?.label).toBe('multi-refresh');
      expect(finalLog.createdAt).toBe(1700002010000);

      const encoded = encodeReplayCode(finalLog);
      expect(encoded.ok).toBe(true);
      if (!encoded.ok) return;

      const decoded = decodeReplayCode(encoded.code);
      expect(decoded.ok).toBe(true);
      if (!decoded.ok) return;

      const verification = replayRun(decoded.log, { content: CONTENT_PACK });
      expect(verification.ok).toBe(true);
      expect(verification.verifiedFrames).toBe(allInputs.length);
      expect(verification.firstDivergenceFrame).toBeNull();
      expect(verification.finalStateHash).toBe(refLog.finalStateHash);
    });

    it('rejects tampered/mismatched logs, invalid states, and enforces MAX_REPLAY_CHECKPOINTS across repeated resumes', () => {
      const seed = 778899;
      const rec = createReplayRecorder(seed, makeStandardLoadout(), { content: CONTENT_PACK });
      const s1 = rec.recordStep({ type: 'move', dir: 'right' });
      const s2 = rec.recordStep({ type: 'move', dir: 'down' });
      const logAt2 = rec.finalize();

      // Invalid log / state / options -> TypeError
      expect(() => resumeReplayRecorderFromLog({} as ReplayLogV1, s2)).toThrow(TypeError);
      expect(() => resumeReplayRecorderFromLog(logAt2, {} as RunState)).toThrow(TypeError);
      expect(() =>
        resumeReplayRecorderFromLog(logAt2, s2, 'bad' as never),
      ).toThrow(TypeError);
      expect(() =>
        resumeReplayRecorderFromLog(logAt2, s2, { now: 'bad' as never }),
      ).toThrow(TypeError);

      // Mismatched currentState (s1 instead of s2) -> RangeError
      expect(() =>
        resumeReplayRecorderFromLog(logAt2, s1, { content: CONTENT_PACK }),
      ).toThrow(RangeError);

      // Tampered initialStateHash -> RangeError
      expect(() =>
        resumeReplayRecorderFromLog(
          { ...logAt2, initialStateHash: 'ffffffffffffffffffffffffffffffff' },
          s2,
          { content: CONTENT_PACK },
        ),
      ).toThrow(RangeError);

      // Mismatched contentFingerprint -> RangeError
      expect(() =>
        resumeReplayRecorderFromLog(
          { ...logAt2, contentFingerprint: '0123456789abcdef' },
          s2,
          { content: CONTENT_PACK },
        ),
      ).toThrow(RangeError);

      // Mismatched metadata.finalPhase -> RangeError
      expect(() =>
        resumeReplayRecorderFromLog(
          {
            ...logAt2,
            metadata: {
              ...(logAt2.metadata ?? {}),
              finalPhase: s2.phase === 'explore' ? 'battle' : 'explore',
            },
          },
          s2,
          { content: CONTENT_PACK },
        ),
      ).toThrow(RangeError);

      // Forged inflated metadata.floorReached or checkpoint.floor without restart -> RangeError
      expect(() =>
        resumeReplayRecorderFromLog(
          {
            ...logAt2,
            metadata: {
              ...(logAt2.metadata ?? {}),
              floorReached: s2.floor + 2,
            },
          },
          s2,
          { content: CONTENT_PACK },
        ),
      ).toThrow(RangeError);
      expect(() =>
        resumeReplayRecorderFromLog(
          {
            ...logAt2,
            checkpoints: [
              ...logAt2.checkpoints.slice(0, 1),
              {
                frame: 1,
                stateHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
                floor: s2.floor + 2,
                phase: 'explore',
              },
              ...logAt2.checkpoints.slice(1),
            ],
          },
          s2,
          { content: CONTENT_PACK },
        ),
      ).toThrow(RangeError);

      // Checkpoint cap guard: resuming from a log already at MAX_REPLAY_CHECKPOINTS and recording another step never exceeds MAX_REPLAY_CHECKPOINTS!
      const manyInputs = pickDeterministicInputs(seed, MAX_REPLAY_CHECKPOINTS + 2);
      if (manyInputs.length >= 2) {
        // Synthesize a valid-shape log at frame count = MAX_REPLAY_CHECKPOINTS by checking finalize cap directly via repeated valid frames or minimal synthetic checkpoints
        const recSmall = createReplayRecorder(seed, makeStandardLoadout(), {
          content: CONTENT_PACK,
          checkpointInterval: 1,
        });
        let cur = recSmall.initialState;
        const syntheticInputs: Input[] = [];
        const syntheticCheckpoints = [
          {
            frame: 0,
            stateHash: stateHash(cur),
            floor: cur.floor,
            phase: cur.phase,
          },
        ];
        // Build 5000 valid checkpoints cheaply by repeating a known no-crash move/input up to 4999 frames?
        // Instead verify cap with a synthetic valid log where finalFrame === MAX_REPLAY_CHECKPOINTS - 1 and checkpoints.length === MAX_REPLAY_CHECKPOINTS!
        const singleMove: Input = { type: 'move', dir: 'up' };
        for (let f = 1; f < MAX_REPLAY_CHECKPOINTS; f += 1) {
          syntheticInputs.push(singleMove);
          syntheticCheckpoints.push({
            frame: f,
            stateHash: f === MAX_REPLAY_CHECKPOINTS - 1 ? stateHash(cur) : 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            floor: cur.floor,
            phase: cur.phase,
          });
        }
        const cappedLog: ReplayLogV1 = {
          ...logAt2,
          inputs: syntheticInputs,
          initialStateHash: stateHash(cur),
          finalStateHash: stateHash(cur),
          checkpoints: syntheticCheckpoints,
          metadata: { finalPhase: cur.phase, floorReached: cur.floor },
        };
        expect(cappedLog.checkpoints.length).toBe(MAX_REPLAY_CHECKPOINTS);
        const resumedCapped = resumeReplayRecorderFromLog(cappedLog, cur, {
          content: CONTENT_PACK,
          checkpointInterval: 1,
        });
        resumedCapped.recordStep(singleMove);
        const finalizedCapped = resumedCapped.finalize();
        expect(finalizedCapped.checkpoints.length).toBeLessThanOrEqual(MAX_REPLAY_CHECKPOINTS);
        expect(finalizedCapped.checkpoints[0]?.frame).toBe(0);
        expect(finalizedCapped.checkpoints[finalizedCapped.checkpoints.length - 1]?.frame).toBe(
          MAX_REPLAY_CHECKPOINTS,
        );
      }
    });
  });

  describe('3-slot replay key isolation in slots.ts (copySaveSlot & deleteSaveSlot)', () => {
    it('copies active replay across slots, strips stale target replay on meta-only copy, rolls back on error, and cleans on deleteSaveSlot', () => {
      const storage = new TrackedStorage();

      // Verify getSlotStorageKeys keeps its exact 6-key backward-compatible contract
      expect(Object.keys(getSlotStorageKeys(0)).sort()).toEqual([
        'metaBackupKey',
        'metaKey',
        'runBackupKey',
        'runKey',
        'slotId',
        'txnKey',
      ]);
      expect(resolveSlotStorageKey(0, REPLAY_STORAGE_KEY)).toBe('nightcodex.replay.v1');
      expect(resolveSlotStorageKey(1, REPLAY_STORAGE_KEY)).toBe('nightcodex.slot1.replay.v1');
      expect(resolveSlotStorageKey(2, REPLAY_STORAGE_KEY)).toBe('nightcodex.slot2.replay.v1');

      const slot0 = createSlotScopedStorage(storage, 0);
      const slot1 = createSlotScopedStorage(storage, 1);
      const slot2 = createSlotScopedStorage(storage, 2);

      const meta0 = createDefaultMetaProgress(CONTENT_PACK);
      const rec0 = createReplayRecorder(50501, makeStandardLoadout(), { content: CONTENT_PACK });
      rec0.recordStep({ type: 'move', dir: 'right' });
      const run0 = rec0.getCurrentState();
      expect(saveMetaProgress(meta0, slot0, () => 1000).ok).toBe(true);
      expect(saveRunState(run0, slot0, () => 1100).ok).toBe(true);
      expect(saveRunReplayLog(rec0.finalize(), slot0).ok).toBe(true);

      // Copy Slot 0 -> Slot 1 copies meta + run + replay cleanly
      expect(copySaveSlot(0, 1, storage)).toEqual({
        ok: true,
        sourceSlot: 0,
        targetSlot: 1,
        copiedMeta: true,
        copiedRun: true,
      });
      expect(storage.store.get(resolveSlotStorageKey(1, REPLAY_STORAGE_KEY))).toBe(
        storage.store.get(resolveSlotStorageKey(0, REPLAY_STORAGE_KEY)),
      );
      const loadedSlot1Replay = loadRunReplayLog(slot1, {
        content: CONTENT_PACK,
        expectedFinalStateHash: stateHash(run0),
      });
      expect(loadedSlot1Replay.status).toBe('ok');

      // Slot 2 has meta ONLY + a stray orphaned replay key -> copying Slot 2 -> Slot 1 (overwrite)
      // MUST clear Slot 1's old replay key and MUST NOT copy Slot 2's orphaned replay!
      expect(saveMetaProgress({ ...meta0, bestFloor: 4 }, slot2, () => 2000).ok).toBe(true);
      storage.store.set(resolveSlotStorageKey(2, REPLAY_STORAGE_KEY), 'NCR1-orphaned-stale');
      expect(listSaveSlots(storage)[2]?.hasActiveRun).toBe(false);

      // First test rollback: failing setItem on target metaKey MUST restore Slot 1's previous replay key!
      const prevSlot1Replay = storage.store.get(resolveSlotStorageKey(1, REPLAY_STORAGE_KEY))!;
      storage.failOnSetKey = getSlotStorageKeys(1).metaKey;
      expect(copySaveSlot(2, 1, storage, { overwrite: true })).toEqual({
        ok: false,
        reason: 'quota_or_write_error',
      });
      storage.failOnSetKey = null;
      expect(storage.store.get(resolveSlotStorageKey(1, REPLAY_STORAGE_KEY))).toBe(prevSlot1Replay);

      // Now succeed overwrite copy Slot 2 (meta only) -> Slot 1: old Slot 1 replay is removed!
      expect(copySaveSlot(2, 1, storage, { overwrite: true })).toEqual({
        ok: true,
        sourceSlot: 2,
        targetSlot: 1,
        copiedMeta: true,
        copiedRun: false,
      });
      expect(storage.store.has(resolveSlotStorageKey(1, REPLAY_STORAGE_KEY))).toBe(false);

      // Quota failure specifically on targetReplayKey during Slot 0 -> Slot 1 copy:
      // meta + run copy STILL succeeds, and stale target replay is absent!
      storage.store.set(resolveSlotStorageKey(1, REPLAY_STORAGE_KEY), 'stale-target-replay');
      storage.failOnSetKey = resolveSlotStorageKey(1, REPLAY_STORAGE_KEY);
      expect(copySaveSlot(0, 1, storage, { overwrite: true })).toEqual({
        ok: true,
        sourceSlot: 0,
        targetSlot: 1,
        copiedMeta: true,
        copiedRun: true,
      });
      storage.failOnSetKey = null;
      expect(storage.store.has(resolveSlotStorageKey(1, REPLAY_STORAGE_KEY))).toBe(false);

      // Re-copy Slot 0 -> Slot 1 cleanly, then test deleteSaveSlot(1) removes replayKey + rollback on error
      expect(copySaveSlot(0, 1, storage, { overwrite: true }).ok).toBe(true);
      const slot1ReplayKey = resolveSlotStorageKey(1, REPLAY_STORAGE_KEY);
      const slot1ReplayRaw = storage.store.get(slot1ReplayKey)!;
      expect(typeof slot1ReplayRaw).toBe('string');

      storage.failOnRemoveKey = getSlotStorageKeys(1).metaKey;
      expect(deleteSaveSlot(1, storage)).toEqual({ ok: false, reason: 'quota_or_write_error' });
      storage.failOnRemoveKey = null;
      expect(storage.store.get(slot1ReplayKey)).toBe(slot1ReplayRaw);

      const del1 = deleteSaveSlot(1, storage);
      expect(del1.ok).toBe(true);
      if (del1.ok) {
        expect(del1.removedKeys).toContain(slot1ReplayKey);
      }
      expect(storage.store.has(slot1ReplayKey)).toBe(false);
      // Slot 0 replay is untouched!
      expect(storage.store.has(resolveSlotStorageKey(0, REPLAY_STORAGE_KEY))).toBe(true);

      // Deleting Slot 2 with no replay key doesn't touch nonexistent replay keys
      storage.store.delete(resolveSlotStorageKey(2, REPLAY_STORAGE_KEY));
      storage.resetCounters();
      const del2 = deleteSaveSlot(2 as SaveSlotId, storage);
      expect(del2.ok).toBe(true);
      if (del2.ok) {
        expect(del2.removedKeys).toEqual([getSlotStorageKeys(2).metaKey]);
      }
      expect(storage.removeCalls).toBe(1);

      // Source run recovered from run.v1.bak -> copySaveSlot MUST NOT copy desynced primary replay sidecar!
      const bakStorage = new TrackedStorage();
      const bakSlot0 = createSlotScopedStorage(bakStorage, 0);
      const recBak = createReplayRecorder(60601, makeStandardLoadout(), { content: CONTENT_PACK });
      const runBak1 = recBak.recordStep({ type: 'move', dir: 'right' });
      const runBak2 = recBak.recordStep({ type: 'move', dir: 'down' });
      expect(saveRunState(runBak1, bakSlot0, () => 1000).ok).toBe(true);
      expect(saveRunState(runBak2, bakSlot0, () => 1100).ok).toBe(true);
      expect(saveRunReplayLog(recBak.finalize(), bakSlot0).ok).toBe(true);
      // Tear Slot 0 primary run.v1 so copySaveSlot recovers runBak1 from run.v1.bak!
      bakStorage.store.set(getSlotStorageKeys(0).runKey, '{torn_primary_run');
      // Seed stale target replay on Slot 1 so overwrite copy must strip it too
      bakStorage.store.set(resolveSlotStorageKey(1, REPLAY_STORAGE_KEY), 'NCR1-stale-slot1');
      expect(copySaveSlot(0, 1, bakStorage, { overwrite: true })).toEqual({
        ok: true,
        sourceSlot: 0,
        targetSlot: 1,
        copiedMeta: false,
        copiedRun: true,
      });
      expect(bakStorage.store.has(resolveSlotStorageKey(1, REPLAY_STORAGE_KEY))).toBe(false);
    });
  });
});
