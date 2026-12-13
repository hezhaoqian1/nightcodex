import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BACKUP_KEY_SUFFIX,
  MAX_PENDING_META_PAYLOAD_CHARS,
  MAX_SETTLEMENT_TXN_CHARS,
  SETTLEMENT_TXN_SCHEMA_VERSION,
  SETTLEMENT_TXN_STORAGE_KEY,
  atomicWriteWithShadowBackup,
  classifyStandardLoadResult,
  computeSettlementFingerprint,
  executeTransactionalSettlement,
  getBackupStorageKey,
  loadWithShadowBackupFallback,
  parseSettlementTxn,
  recoverPendingSettlementTxn,
  removeSlotWithBackup,
  type AtomicStorageLike,
  type MetaInspection,
  type RunInspection,
} from '../src/save/atomicStorage';

// ---------------------------------------------------------------------------
// Programmable Fault-Injection Storage Harness
// ---------------------------------------------------------------------------

interface StorageOpTrace {
  readonly op: 'get' | 'set' | 'remove';
  readonly key: string;
  readonly outcome: 'ok' | 'quota' | 'torn' | 'security';
}

interface SnapshotEntry {
  readonly opIndex: number;
  readonly op: 'set' | 'remove';
  readonly key: string;
  readonly snapshot: Map<string, string>;
}

class FaultyStorage implements AtomicStorageLike {
  public readonly store = new Map<string, string>();
  public readonly ops: StorageOpTrace[] = [];
  public readonly mutationSnapshots: SnapshotEntry[] = [];

  public getCalls = 0;
  public setCalls = 0;
  public removeCalls = 0;

  public maxBytes: number | null = null;
  public throwSecurityOnGet = false;
  public throwSecurityOnSet = false;
  public throwSecurityOnRemove = false;
  public failAllSets = false;

  /** 1-indexed `setItem` call numbers that throw QuotaExceededError atomically. */
  public readonly failSetOnCall = new Set<number>();
  /** Specific keys whose writes throw QuotaExceededError atomically. */
  public readonly failSetKeys = new Set<string>();
  /** 1-indexed `removeItem` call numbers that throw SecurityError/IOError. */
  public readonly failRemoveOnCall = new Set<number>();
  /** Specific keys whose removals throw SecurityError/IOError. */
  public readonly failRemoveKeys = new Set<string>();
  /** 1-indexed `setItem` call number -> truncate length K (writes prefix then throws). */
  public readonly tornWriteOnCall = new Map<number, number>();
  /** Key -> truncate length K on next write (consumed once). */
  public readonly tornWriteOnKeyOnce = new Map<string, number>();
  /** Record a deep clone of `store` after every successful mutation (`setItem` / `removeItem`). */
  public recordMutationSnapshots = false;

  public static fromSnapshot(snapshot: ReadonlyMap<string, string>): FaultyStorage {
    const next = new FaultyStorage();
    for (const [k, v] of snapshot.entries()) {
      next.store.set(k, v);
    }
    return next;
  }

  public totalChars(): number {
    let total = 0;
    for (const [k, v] of this.store.entries()) {
      total += k.length + v.length;
    }
    return total;
  }

  public keys(): string[] {
    return [...this.store.keys()];
  }

  public cloneStore(): Map<string, string> {
    return new Map(this.store);
  }

  public getItem(key: string): string | null {
    this.getCalls += 1;
    if (this.throwSecurityOnGet) {
      this.ops.push({ op: 'get', key, outcome: 'security' });
      throw new Error('SecurityError: storage get blocked');
    }
    this.ops.push({ op: 'get', key, outcome: 'ok' });
    return this.store.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
    this.setCalls += 1;
    const callNo = this.setCalls;

    if (this.throwSecurityOnSet) {
      this.ops.push({ op: 'set', key, outcome: 'security' });
      throw new Error('SecurityError: storage set blocked');
    }

    const tornByCall = this.tornWriteOnCall.get(callNo);
    const tornByKey = this.tornWriteOnKeyOnce.get(key);
    const tornLen = tornByCall ?? tornByKey;
    if (tornLen !== undefined) {
      if (tornByKey !== undefined) {
        this.tornWriteOnKeyOnce.delete(key);
      }
      this.store.set(key, value.slice(0, Math.max(0, tornLen)));
      this.ops.push({ op: 'set', key, outcome: 'torn' });
      if (this.recordMutationSnapshots) {
        this.mutationSnapshots.push({
          opIndex: this.mutationSnapshots.length + 1,
          op: 'set',
          key,
          snapshot: this.cloneStore(),
        });
      }
      throw new Error('SimulatedTornWriteError: power loss mid-write');
    }

    if (this.failAllSets || this.failSetOnCall.has(callNo) || this.failSetKeys.has(key)) {
      this.ops.push({ op: 'set', key, outcome: 'quota' });
      throw new Error('QuotaExceededError: injected write failure');
    }

    if (this.maxBytes !== null) {
      const existing = this.store.get(key);
      const existingContribution = existing !== undefined ? key.length + existing.length : 0;
      const nextContribution = key.length + value.length;
      const projected = this.totalChars() - existingContribution + nextContribution;
      if (projected > this.maxBytes) {
        this.ops.push({ op: 'set', key, outcome: 'quota' });
        throw new Error(`QuotaExceededError: ${projected} > ${this.maxBytes}`);
      }
    }

    this.store.set(key, value);
    this.ops.push({ op: 'set', key, outcome: 'ok' });
    if (this.recordMutationSnapshots) {
      this.mutationSnapshots.push({
        opIndex: this.mutationSnapshots.length + 1,
        op: 'set',
        key,
        snapshot: this.cloneStore(),
      });
    }
  }

  public removeItem(key: string): void {
    this.removeCalls += 1;
    const callNo = this.removeCalls;
    if (
      this.throwSecurityOnRemove ||
      this.failRemoveOnCall.has(callNo) ||
      this.failRemoveKeys.has(key)
    ) {
      this.ops.push({ op: 'remove', key, outcome: 'security' });
      throw new Error('SecurityError: storage remove blocked');
    }
    this.store.delete(key);
    this.ops.push({ op: 'remove', key, outcome: 'ok' });
    if (this.recordMutationSnapshots) {
      this.mutationSnapshots.push({
        opIndex: this.mutationSnapshots.length + 1,
        op: 'remove',
        key,
        snapshot: this.cloneStore(),
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Synthetic Save Fixtures (Pure, Decoupled From storage.ts)
// ---------------------------------------------------------------------------

const TEST_META_KEY = 'nightcodex.meta.v1';
const TEST_RUN_KEY = 'nightcodex.run.v1';

interface MockMetaPayload {
  readonly schemaVersion: 2;
  readonly metaHash: string;
  readonly runsAttempted: number;
  readonly runsCompleted: number;
  readonly bestFloor: number;
  readonly padding?: string;
}

interface MockRunPayload {
  readonly schemaVersion: 1;
  readonly stateHash: string;
  readonly phase: 'explore' | 'battle' | 'victory' | 'gameover';
  readonly floor: number;
  readonly padding?: string;
}

type MockLoadResult<T> =
  | { readonly status: 'ok'; readonly data: T }
  | {
      readonly status: 'empty';
      readonly reason: 'not_found' | 'storage_unavailable' | 'terminal_phase';
    }
  | { readonly status: 'version_mismatch'; readonly foundVersion: unknown }
  | { readonly status: 'corrupted'; readonly reason: string };

function makeMockMetaHash(runsAttempted: number, runsCompleted: number, bestFloor: number): string {
  return computeSettlementFingerprint({
    runStateHash: `meta_a${runsAttempted}_c${runsCompleted}`,
    seed: runsAttempted,
    floor: bestFloor,
    phase: 'meta',
    tick: runsCompleted,
    metaHashAfter: `b${bestFloor}`,
  });
}

function makeMockMetaJson(
  runsAttempted: number,
  runsCompleted: number,
  bestFloor: number,
  padding?: string,
): { readonly json: string; readonly hash: string; readonly payload: MockMetaPayload } {
  const hash = makeMockMetaHash(runsAttempted, runsCompleted, bestFloor);
  const payload: MockMetaPayload = {
    schemaVersion: 2,
    metaHash: hash,
    runsAttempted,
    runsCompleted,
    bestFloor,
    ...(padding !== undefined ? { padding } : {}),
  };
  return { json: JSON.stringify(payload), hash, payload };
}

function makeMockRunJson(
  stateHash: string,
  phase: MockRunPayload['phase'] = 'explore',
  floor = 3,
  padding?: string,
): string {
  const payload: MockRunPayload = {
    schemaVersion: 1,
    stateHash,
    phase,
    floor,
    ...(padding !== undefined ? { padding } : {}),
  };
  return JSON.stringify(payload);
}

function parseMockMeta(raw: string): MockLoadResult<MockMetaPayload> {
  if (raw.trim().length === 0) {
    return { status: 'empty', reason: 'not_found' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return { status: 'corrupted', reason: 'invalid_json' };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { status: 'corrupted', reason: 'non_object_payload' };
  }
  const rec = parsed as Record<string, unknown>;
  const ver = rec['schemaVersion'];
  if (typeof ver === 'string' || (typeof ver === 'number' && ver > 2)) {
    return { status: 'version_mismatch', foundVersion: ver };
  }
  if (ver !== 2) {
    return { status: 'corrupted', reason: 'missing_schema_version' };
  }
  const runsAttempted = rec['runsAttempted'];
  const runsCompleted = rec['runsCompleted'];
  const bestFloor = rec['bestFloor'];
  const metaHash = rec['metaHash'];
  if (
    typeof runsAttempted !== 'number' ||
    typeof runsCompleted !== 'number' ||
    typeof bestFloor !== 'number' ||
    typeof metaHash !== 'string' ||
    runsAttempted < 0 ||
    runsCompleted < 0 ||
    runsCompleted > runsAttempted
  ) {
    return { status: 'corrupted', reason: 'invalid_meta_fields' };
  }
  if (rec['forgedUnlock'] === true) {
    return { status: 'corrupted', reason: 'tampered_meta_unlocks' };
  }
  const expectedHash = makeMockMetaHash(runsAttempted, runsCompleted, bestFloor);
  if (metaHash !== expectedHash) {
    return { status: 'corrupted', reason: 'meta_hash_mismatch' };
  }
  return {
    status: 'ok',
    data: {
      schemaVersion: 2,
      metaHash,
      runsAttempted,
      runsCompleted,
      bestFloor,
    },
  };
}

function parseMockRun(raw: string): MockLoadResult<MockRunPayload> {
  if (raw.trim().length === 0) {
    return { status: 'empty', reason: 'not_found' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return { status: 'corrupted', reason: 'invalid_json' };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { status: 'corrupted', reason: 'non_object_payload' };
  }
  const rec = parsed as Record<string, unknown>;
  const ver = rec['schemaVersion'];
  if (typeof ver === 'string' || (typeof ver === 'number' && ver !== 1)) {
    return { status: 'version_mismatch', foundVersion: ver };
  }
  if (ver !== 1) {
    return { status: 'corrupted', reason: 'missing_schema_version' };
  }
  const stateHash = rec['stateHash'];
  const phase = rec['phase'];
  const floor = rec['floor'];
  if (
    typeof stateHash !== 'string' ||
    stateHash.length === 0 ||
    (phase !== 'explore' && phase !== 'battle' && phase !== 'victory' && phase !== 'gameover') ||
    typeof floor !== 'number'
  ) {
    return { status: 'corrupted', reason: 'invalid_run_fields' };
  }
  if (rec['tamperedStateHash'] === true) {
    return { status: 'corrupted', reason: 'state_hash_mismatch' };
  }
  if (rec['tamperedBaseline'] === true) {
    return { status: 'corrupted', reason: 'baseline_hash_mismatch' };
  }
  if (phase === 'victory' || phase === 'gameover') {
    return { status: 'empty', reason: 'terminal_phase' };
  }
  return {
    status: 'ok',
    data: { schemaVersion: 1, stateHash, phase, floor },
  };
}

function isValidMockMetaRaw(raw: string): boolean {
  return parseMockMeta(raw).status === 'ok';
}

function inspectMockMetaWithFallback(storage: AtomicStorageLike, metaKey: string): MetaInspection {
  const loaded = loadWithShadowBackupFallback({
    storage,
    primaryKey: metaKey,
    parseAndValidate: parseMockMeta,
    classifyResult: classifyStandardLoadResult,
    unavailableResult: { status: 'empty', reason: 'storage_unavailable' },
    notFoundResult: { status: 'empty', reason: 'not_found' },
    healPrimaryOnRecovery: true,
  });
  if (loaded.result.status === 'ok') {
    return { status: 'ok', metaHash: loaded.result.data.metaHash };
  }
  if (loaded.result.status === 'version_mismatch') {
    return { status: 'version_mismatch' };
  }
  if (loaded.result.status === 'empty' && loaded.result.reason === 'not_found') {
    return { status: 'empty' };
  }
  if (loaded.primaryClassification === 'recoverable_corruption') {
    return { status: 'recoverable_corrupted' };
  }
  return { status: 'unreadable' };
}

function inspectMockRun(storage: AtomicStorageLike, runKey: string): RunInspection {
  let raw: string | null;
  try {
    raw = storage.getItem(runKey);
  } catch {
    return { exists: false, stateHash: null };
  }
  if (raw === null || raw.trim().length === 0) {
    return { exists: false, stateHash: null };
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const hash = typeof parsed['stateHash'] === 'string' ? parsed['stateHash'] : null;
    const phase = parsed['phase'];
    const isTerminal = phase === 'victory' || phase === 'gameover';
    return { exists: true, stateHash: hash, isTerminal };
  } catch {
    return { exists: true, stateHash: null, isTerminal: false };
  }
}

function validateMockPendingMeta(
  raw: string,
): { readonly ok: true; readonly metaHash: string } | { readonly ok: false } {
  const res = parseMockMeta(raw);
  if (res.status !== 'ok') {
    return { ok: false };
  }
  return { ok: true, metaHash: res.data.metaHash };
}

// ===========================================================================
// 1. Key Constants & Deterministic Settlement Fingerprinting
// ===========================================================================

describe('Stage 2 Atomic Storage — Key Constants & Deterministic Fingerprints', () => {
  it('exports exact schema/key constants and derives `.bak` keys deterministically', () => {
    expect(BACKUP_KEY_SUFFIX).toBe('.bak');
    expect(SETTLEMENT_TXN_STORAGE_KEY).toBe('nightcodex.txn.v1');
    expect(SETTLEMENT_TXN_SCHEMA_VERSION).toBe(1);
    expect(getBackupStorageKey(TEST_META_KEY)).toBe('nightcodex.meta.v1.bak');
    expect(getBackupStorageKey(TEST_RUN_KEY)).toBe('nightcodex.run.v1.bak');
  });

  it('computes deterministic 16-char FNV-1a 64-bit hex fingerprints sensitive to every field and boundary', () => {
    const base = {
      runStateHash: 'a1b2c3d4e5f6071892a3b4c5d6e7f809',
      seed: 20261209,
      floor: 5,
      phase: 'victory',
      tick: 142,
      metaHashAfter: '0123456789abcdef',
    };
    const fp1 = computeSettlementFingerprint(base);
    const fp2 = computeSettlementFingerprint({ ...base });
    expect(fp1).toMatch(/^[0-9a-f]{16}$/);
    expect(fp1).toBe(fp2);

    // Every single field changes the fingerprint
    expect(computeSettlementFingerprint({ ...base, runStateHash: 'ffff0000' })).not.toBe(fp1);
    expect(computeSettlementFingerprint({ ...base, seed: base.seed + 1 })).not.toBe(fp1);
    expect(computeSettlementFingerprint({ ...base, floor: 4 })).not.toBe(fp1);
    expect(computeSettlementFingerprint({ ...base, phase: 'gameover' })).not.toBe(fp1);
    expect(computeSettlementFingerprint({ ...base, tick: 143 })).not.toBe(fp1);
    expect(computeSettlementFingerprint({ ...base, metaHashAfter: 'fedcba9876543210' })).not.toBe(
      fp1,
    );

    // Length-prefixed encoding prevents concatenation collisions: ("ab","c") !== ("a","bc")
    const boundaryA = computeSettlementFingerprint({
      ...base,
      runStateHash: 'ab',
      phase: 'c',
    });
    const boundaryB = computeSettlementFingerprint({
      ...base,
      runStateHash: 'a',
      phase: 'bc',
    });
    expect(boundaryA).not.toBe(boundaryB);

    // -0 normalizes identically to +0
    expect(computeSettlementFingerprint({ ...base, tick: -0 })).toBe(
      computeSettlementFingerprint({ ...base, tick: 0 }),
    );
  });
});

// ===========================================================================
// 2. Rotate-Only-On-Overwrite Atomic Write Engine
// ===========================================================================

describe('Stage 2 Atomic Storage — atomicWriteWithShadowBackup', () => {
  it('Contract #1: first write into empty slot creates NO .bak, keeps keys()[0] primary, and passes tight single-slot quota', () => {
    const storage = new FaultyStorage();
    const v1 = makeMockMetaJson(1, 0, 2).json;
    // Exact single-slot budget: fits primary key+value ONLY, zero headroom for `.bak`
    storage.maxBytes = TEST_META_KEY.length + v1.length;

    const write = atomicWriteWithShadowBackup({
      storage,
      primaryKey: TEST_META_KEY,
      nextPayload: v1,
      validateExistingPrimary: isValidMockMetaRaw,
    });

    expect(write).toEqual({ ok: true, rotatedBackup: false });
    expect(storage.keys()).toEqual([TEST_META_KEY]);
    expect(storage.keys()[0]).toBe(TEST_META_KEY);
    expect(storage.store.has(getBackupStorageKey(TEST_META_KEY))).toBe(false);

    // Blank / whitespace primary also does NOT create `.bak`
    const blankStorage = new FaultyStorage();
    blankStorage.store.set(TEST_META_KEY, '   ');
    const blankWrite = atomicWriteWithShadowBackup({
      storage: blankStorage,
      primaryKey: TEST_META_KEY,
      nextPayload: v1,
      validateExistingPrimary: isValidMockMetaRaw,
    });
    expect(blankWrite).toEqual({ ok: true, rotatedBackup: false });
    expect(blankStorage.store.has(getBackupStorageKey(TEST_META_KEY))).toBe(false);
  });

  it('Contract #2: second write rotates valid first payload into .bak, and invalid primary NEVER overwrites valid .bak', () => {
    const storage = new FaultyStorage();
    const bakKey = getBackupStorageKey(TEST_META_KEY);
    const v1 = makeMockMetaJson(1, 0, 2).json;
    const v2 = makeMockMetaJson(2, 1, 5).json;
    const v3 = makeMockMetaJson(3, 2, 5).json;

    // 1st write: no `.bak`
    expect(
      atomicWriteWithShadowBackup({
        storage,
        primaryKey: TEST_META_KEY,
        nextPayload: v1,
        validateExistingPrimary: isValidMockMetaRaw,
      }),
    ).toEqual({ ok: true, rotatedBackup: false });
    expect(storage.store.get(bakKey)).toBeUndefined();

    // 2nd write: rotates v1 into `.bak`
    expect(
      atomicWriteWithShadowBackup({
        storage,
        primaryKey: TEST_META_KEY,
        nextPayload: v2,
        validateExistingPrimary: isValidMockMetaRaw,
      }),
    ).toEqual({ ok: true, rotatedBackup: true });
    expect(storage.store.get(TEST_META_KEY)).toBe(v2);
    expect(storage.store.get(bakKey)).toBe(v1);

    // Identical write does NOT unnecessarily rotate `.bak`
    const prevSetCalls = storage.setCalls;
    expect(
      atomicWriteWithShadowBackup({
        storage,
        primaryKey: TEST_META_KEY,
        nextPayload: v2,
        validateExistingPrimary: isValidMockMetaRaw,
      }),
    ).toEqual({ ok: true, rotatedBackup: false });
    expect(storage.setCalls).toBe(prevSetCalls + 1);
    expect(storage.store.get(bakKey)).toBe(v1);

    // Corrupt primary manually; writing v3 MUST NOT rotate corrupted primary into `.bak`!
    storage.store.set(TEST_META_KEY, '{"schemaVersion":2,"corrupt":true');
    expect(
      atomicWriteWithShadowBackup({
        storage,
        primaryKey: TEST_META_KEY,
        nextPayload: v3,
        validateExistingPrimary: isValidMockMetaRaw,
      }),
    ).toEqual({ ok: true, rotatedBackup: false });
    expect(storage.store.get(TEST_META_KEY)).toBe(v3);
    // Older valid `.bak` (v1) stayed untouched instead of being clobbered with corrupt JSON!
    expect(storage.store.get(bakKey)).toBe(v1);
  });

  it('proceeds with primary write even when best-effort .bak write fails due to quota', () => {
    const storage = new FaultyStorage();
    const bakKey = getBackupStorageKey(TEST_META_KEY);
    const v1 = makeMockMetaJson(1, 0, 2).json;
    const v2 = makeMockMetaJson(2, 1, 5).json;

    storage.store.set(TEST_META_KEY, v1);
    storage.failSetKeys.add(bakKey);

    const write = atomicWriteWithShadowBackup({
      storage,
      primaryKey: TEST_META_KEY,
      nextPayload: v2,
      validateExistingPrimary: isValidMockMetaRaw,
    });

    expect(write).toEqual({ ok: true, rotatedBackup: false });
    expect(storage.store.get(TEST_META_KEY)).toBe(v2);
    expect(storage.store.has(bakKey)).toBe(false);
  });

  it('reclaims newly-rotated .bak on atomic QuotaExceededError and succeeds without losing existing primary', () => {
    const storage = new FaultyStorage();
    const bakKey = getBackupStorageKey(TEST_META_KEY);
    const v1 = makeMockMetaJson(1, 0, 2).json;
    const v2 = makeMockMetaJson(2, 1, 5, 'X'.repeat(80)).json;

    // Budget fits `v1 + v1` (so rotating v1 -> `.bak` succeeds!), and fits `v2` alone,
    // but does NOT fit `v1 (.bak) + v2 (primary)` simultaneously!
    storage.store.set(TEST_META_KEY, v1);
    const pairOldSize = TEST_META_KEY.length + v1.length + bakKey.length + v1.length;
    const newPrimaryOnlySize = TEST_META_KEY.length + v2.length;
    const pairNewSize = bakKey.length + v1.length + TEST_META_KEY.length + v2.length;
    storage.maxBytes = Math.max(pairOldSize, newPrimaryOnlySize);
    expect(storage.maxBytes).toBeLessThan(pairNewSize);

    const write = atomicWriteWithShadowBackup({
      storage,
      primaryKey: TEST_META_KEY,
      nextPayload: v2,
      validateExistingPrimary: isValidMockMetaRaw,
    });

    expect(write).toEqual({
      ok: true,
      rotatedBackup: false,
      reclaimedBackupOnQuota: true,
    });
    expect(storage.store.get(TEST_META_KEY)).toBe(v2);
    expect(storage.store.has(bakKey)).toBe(false);
  });

  it('NEVER deletes .bak when primary write suffers a torn write (preserves sole intact copy for auto-rollback)', () => {
    const storage = new FaultyStorage();
    const bakKey = getBackupStorageKey(TEST_META_KEY);
    const v1 = makeMockMetaJson(1, 0, 2).json;
    const v2 = makeMockMetaJson(2, 1, 5).json;

    storage.store.set(TEST_META_KEY, v1);
    // Call 1 = rotate v1 -> .bak (succeeds); Call 2 = torn write to primary (writes 24 chars, throws!)
    storage.tornWriteOnCall.set(2, 24);

    const write = atomicWriteWithShadowBackup({
      storage,
      primaryKey: TEST_META_KEY,
      nextPayload: v2,
      validateExistingPrimary: isValidMockMetaRaw,
      reclaimBackupOnQuota: true,
    });

    expect(write).toEqual({
      ok: false,
      reason: 'quota_or_write_error',
      preservedExistingPrimary: true,
    });
    // Primary is torn, `.bak` MUST remain intact with v1!
    expect(storage.store.get(TEST_META_KEY)).toBe(v2.slice(0, 24));
    expect(storage.store.get(bakKey)).toBe(v1);

    // Subsequent load auto-recovers v1 from `.bak` and heals primary!
    const loaded = loadWithShadowBackupFallback({
      storage,
      primaryKey: TEST_META_KEY,
      parseAndValidate: parseMockMeta,
      classifyResult: classifyStandardLoadResult,
    });
    expect(loaded.recoveredFromBackup).toBe(true);
    expect(loaded.primaryHealed).toBe(true);
    expect(loaded.result).toEqual(parseMockMeta(v1));
    expect(storage.store.get(TEST_META_KEY)).toBe(v1);
  });

  it('NEVER deletes an existing valid .bak when primary was empty or corrupt and primary write fails', () => {
    const bakKey = getBackupStorageKey(TEST_META_KEY);
    const v1 = makeMockMetaJson(1, 0, 2).json;
    const v2 = makeMockMetaJson(2, 1, 5).json;

    // Case A: Primary is missing, `.bak` holds valid v1, writing v2 hits quota
    const sEmpty = new FaultyStorage();
    sEmpty.store.set(bakKey, v1);
    sEmpty.failAllSets = true;

    const rEmpty = atomicWriteWithShadowBackup({
      storage: sEmpty,
      primaryKey: TEST_META_KEY,
      nextPayload: v2,
      validateExistingPrimary: isValidMockMetaRaw,
      reclaimBackupOnQuota: true,
    });
    expect(rEmpty).toEqual({
      ok: false,
      reason: 'quota_or_write_error',
      preservedExistingPrimary: false,
    });
    expect(sEmpty.store.get(bakKey)).toBe(v1);

    // Case B: Primary is corrupt, `.bak` holds valid v1, writing v2 hits quota
    const sCorrupt = new FaultyStorage();
    sCorrupt.store.set(TEST_META_KEY, '{broken');
    sCorrupt.store.set(bakKey, v1);
    sCorrupt.failAllSets = true;

    const rCorrupt = atomicWriteWithShadowBackup({
      storage: sCorrupt,
      primaryKey: TEST_META_KEY,
      nextPayload: v2,
      validateExistingPrimary: isValidMockMetaRaw,
      reclaimBackupOnQuota: true,
    });
    expect(rCorrupt).toEqual({
      ok: false,
      reason: 'quota_or_write_error',
      preservedExistingPrimary: false,
    });
    expect(sCorrupt.store.get(bakKey)).toBe(v1);
  });

  it('degrades gracefully without throwing under null storage and SecurityError on get/set/remove', () => {
    const v1 = makeMockMetaJson(1, 0, 2).json;
    expect(
      atomicWriteWithShadowBackup({
        storage: null,
        primaryKey: TEST_META_KEY,
        nextPayload: v1,
      }),
    ).toEqual({
      ok: false,
      reason: 'unavailable',
      preservedExistingPrimary: false,
    });

    const sec = new FaultyStorage();
    sec.throwSecurityOnGet = true;
    sec.throwSecurityOnSet = true;
    sec.throwSecurityOnRemove = true;
    expect(() =>
      atomicWriteWithShadowBackup({
        storage: sec,
        primaryKey: TEST_META_KEY,
        nextPayload: v1,
      }),
    ).not.toThrow();
    expect(
      atomicWriteWithShadowBackup({
        storage: sec,
        primaryKey: TEST_META_KEY,
        nextPayload: v1,
      }),
    ).toEqual({
      ok: false,
      reason: 'quota_or_write_error',
      preservedExistingPrimary: false,
    });
  });
});

// ===========================================================================
// 3. Shadow Backup Fallback Coordinator & Minimal-Call Slot Removal
// ===========================================================================

describe('Stage 2 Atomic Storage — loadWithShadowBackupFallback & removeSlotWithBackup', () => {
  it('returns valid primary untouched without reading .bak', () => {
    const storage = new FaultyStorage();
    const bakKey = getBackupStorageKey(TEST_META_KEY);
    const v1 = makeMockMetaJson(1, 0, 2).json;
    const v2 = makeMockMetaJson(2, 1, 5).json;
    storage.store.set(TEST_META_KEY, v2);
    storage.store.set(bakKey, v1);

    const out = loadWithShadowBackupFallback({
      storage,
      primaryKey: TEST_META_KEY,
      parseAndValidate: parseMockMeta,
      classifyResult: classifyStandardLoadResult,
    });

    expect(out.recoveredFromBackup).toBe(false);
    expect(out.primaryHealed).toBe(false);
    expect(out.primaryClassification).toBe('ok');
    expect(out.result).toEqual(parseMockMeta(v2));
    expect(storage.getCalls).toBe(1);
    expect(storage.setCalls).toBe(0);
  });

  it('auto-recovers from .bak on torn JSON, non-object JSON, missing primary, or blank primary and heals primary', () => {
    const bakKey = getBackupStorageKey(TEST_META_KEY);
    const v1 = makeMockMetaJson(3, 2, 5).json;

    const recoverableCases: ReadonlyArray<{
      readonly label: string;
      readonly primaryValue: string | null;
      readonly expectedReason: string;
    }> = [
      { label: 'torn JSON', primaryValue: v1.slice(0, 30), expectedReason: 'invalid_json' },
      { label: 'non-object array', primaryValue: '[1,2,3]', expectedReason: 'non_object_payload' },
      { label: 'non-object primitive', primaryValue: '42', expectedReason: 'non_object_payload' },
      { label: 'missing primary', primaryValue: null, expectedReason: 'not_found' },
      { label: 'blank primary', primaryValue: '   ', expectedReason: 'not_found' },
    ];

    for (const tc of recoverableCases) {
      const storage = new FaultyStorage();
      if (tc.primaryValue !== null) {
        storage.store.set(TEST_META_KEY, tc.primaryValue);
      }
      storage.store.set(bakKey, v1);

      const out = loadWithShadowBackupFallback({
        storage,
        primaryKey: TEST_META_KEY,
        parseAndValidate: parseMockMeta,
        classifyResult: classifyStandardLoadResult,
        notFoundResult: { status: 'empty', reason: 'not_found' },
      });

      expect(out.recoveredFromBackup, tc.label).toBe(true);
      expect(out.primaryHealed, tc.label).toBe(true);
      expect(out.primaryCorruptionReason, tc.label).toBe(tc.expectedReason);
      expect(out.result, tc.label).toEqual(parseMockMeta(v1));
      expect(storage.store.get(TEST_META_KEY), tc.label).toBe(v1);

      // Second read hits healed primary directly (no longer recovering from `.bak`)
      const second = loadWithShadowBackupFallback({
        storage,
        primaryKey: TEST_META_KEY,
        parseAndValidate: parseMockMeta,
        classifyResult: classifyStandardLoadResult,
      });
      expect(second.recoveredFromBackup, tc.label).toBe(false);
      expect(second.result, tc.label).toEqual(parseMockMeta(v1));
    }
  });

  it('ignores heal write errors when recovering from .bak and honors healPrimaryOnRecovery: false', () => {
    const bakKey = getBackupStorageKey(TEST_META_KEY);
    const v1 = makeMockMetaJson(2, 1, 4).json;

    const storageQuota = new FaultyStorage();
    storageQuota.store.set(TEST_META_KEY, '{truncated');
    storageQuota.store.set(bakKey, v1);
    storageQuota.failAllSets = true;

    const recovered = loadWithShadowBackupFallback({
      storage: storageQuota,
      primaryKey: TEST_META_KEY,
      parseAndValidate: parseMockMeta,
      classifyResult: classifyStandardLoadResult,
    });
    expect(recovered.recoveredFromBackup).toBe(true);
    expect(recovered.primaryHealed).toBe(false);
    expect(recovered.result).toEqual(parseMockMeta(v1));

    const storageNoHeal = new FaultyStorage();
    storageNoHeal.store.set(TEST_META_KEY, '{truncated');
    storageNoHeal.store.set(bakKey, v1);
    const noHeal = loadWithShadowBackupFallback({
      storage: storageNoHeal,
      primaryKey: TEST_META_KEY,
      parseAndValidate: parseMockMeta,
      classifyResult: classifyStandardLoadResult,
      healPrimaryOnRecovery: false,
    });
    expect(noHeal.recoveredFromBackup).toBe(true);
    expect(noHeal.primaryHealed).toBe(false);
    expect(storageNoHeal.setCalls).toBe(0);
    expect(storageNoHeal.store.get(TEST_META_KEY)).toBe('{truncated');
  });

  it('Contract #3: NEVER falls back to .bak or touches primary/.bak on future version_mismatch, terminal_phase, or tamper/semantic rejections', () => {
    const metaBak = makeMockMetaJson(1, 0, 2).json;
    const runBak = makeMockRunJson('valid-run-hash', 'explore', 2);

    // 1. Meta future version_mismatch (numeric & string)
    for (const futureRaw of [
      JSON.stringify({ schemaVersion: 99, savedAt: 1 }),
      JSON.stringify({ schemaVersion: 'v3-future', savedAt: 1 }),
    ]) {
      const s = new FaultyStorage();
      s.store.set(TEST_META_KEY, futureRaw);
      s.store.set(getBackupStorageKey(TEST_META_KEY), metaBak);
      const out = loadWithShadowBackupFallback({
        storage: s,
        primaryKey: TEST_META_KEY,
        parseAndValidate: parseMockMeta,
        classifyResult: classifyStandardLoadResult,
      });
      expect(out.recoveredFromBackup).toBe(false);
      expect(out.primaryClassification).toBe('version_mismatch');
      expect(out.result.status).toBe('version_mismatch');
      expect(s.store.get(TEST_META_KEY)).toBe(futureRaw);
      expect(s.store.get(getBackupStorageKey(TEST_META_KEY))).toBe(metaBak);
      expect(s.setCalls).toBe(0);
      expect(s.removeCalls).toBe(0);
    }

    // 2. Terminal phase in run slot NEVER resurrects `.bak`
    for (const phase of ['victory', 'gameover'] as const) {
      const s = new FaultyStorage();
      const terminalRaw = makeMockRunJson('term-hash', phase, 5);
      s.store.set(TEST_RUN_KEY, terminalRaw);
      s.store.set(getBackupStorageKey(TEST_RUN_KEY), runBak);
      const out = loadWithShadowBackupFallback({
        storage: s,
        primaryKey: TEST_RUN_KEY,
        parseAndValidate: parseMockRun,
        classifyResult: classifyStandardLoadResult,
      });
      expect(out.recoveredFromBackup).toBe(false);
      expect(out.primaryClassification).toBe('terminal');
      expect(out.result).toEqual({ status: 'empty', reason: 'terminal_phase' });
      expect(s.setCalls).toBe(0);
    }

    // 3. Meta tamper/semantic rejections NEVER fall back to `.bak`
    const metaTamperPayloads: ReadonlyArray<{ readonly reason: string; readonly raw: string }> = [
      {
        reason: 'missing_schema_version',
        raw: JSON.stringify({ runsAttempted: 1, runsCompleted: 0, bestFloor: 1 }),
      },
      {
        reason: 'invalid_meta_fields',
        raw: JSON.stringify({
          schemaVersion: 2,
          metaHash: '0123456789abcdef',
          runsAttempted: 1,
          runsCompleted: 5, // impossible: completed > attempted
          bestFloor: 1,
        }),
      },
      {
        reason: 'meta_hash_mismatch',
        raw: JSON.stringify({
          schemaVersion: 2,
          metaHash: 'deadbeefdeadbeef',
          runsAttempted: 2,
          runsCompleted: 1,
          bestFloor: 4,
        }),
      },
      {
        reason: 'tampered_meta_unlocks',
        raw: JSON.stringify({
          schemaVersion: 2,
          metaHash: makeMockMetaHash(1, 0, 1),
          runsAttempted: 1,
          runsCompleted: 0,
          bestFloor: 1,
          forgedUnlock: true,
        }),
      },
    ];

    for (const tc of metaTamperPayloads) {
      const s = new FaultyStorage();
      s.store.set(TEST_META_KEY, tc.raw);
      s.store.set(getBackupStorageKey(TEST_META_KEY), metaBak);
      const out = loadWithShadowBackupFallback({
        storage: s,
        primaryKey: TEST_META_KEY,
        parseAndValidate: parseMockMeta,
        classifyResult: classifyStandardLoadResult,
      });
      expect(out.recoveredFromBackup, tc.reason).toBe(false);
      expect(out.primaryClassification, tc.reason).toBe('non_recoverable_corruption');
      expect(out.result, tc.reason).toEqual({ status: 'corrupted', reason: tc.reason });
      expect(s.setCalls, tc.reason).toBe(0);
      expect(s.getCalls, tc.reason).toBe(1); // Never even touched `.bak`
    }

    // 4. Run tamper/semantic rejections NEVER fall back to `.bak`
    const runTamperPayloads: ReadonlyArray<{ readonly reason: string; readonly raw: string }> = [
      {
        reason: 'invalid_run_fields',
        raw: JSON.stringify({ schemaVersion: 1, stateHash: '', phase: 'explore', floor: 1 }),
      },
      {
        reason: 'state_hash_mismatch',
        raw: JSON.stringify({
          schemaVersion: 1,
          stateHash: 'abc',
          phase: 'explore',
          floor: 1,
          tamperedStateHash: true,
        }),
      },
      {
        reason: 'baseline_hash_mismatch',
        raw: JSON.stringify({
          schemaVersion: 1,
          stateHash: 'abc',
          phase: 'explore',
          floor: 1,
          tamperedBaseline: true,
        }),
      },
    ];

    for (const tc of runTamperPayloads) {
      const s = new FaultyStorage();
      s.store.set(TEST_RUN_KEY, tc.raw);
      s.store.set(getBackupStorageKey(TEST_RUN_KEY), runBak);
      const out = loadWithShadowBackupFallback({
        storage: s,
        primaryKey: TEST_RUN_KEY,
        parseAndValidate: parseMockRun,
        classifyResult: classifyStandardLoadResult,
      });
      expect(out.recoveredFromBackup, tc.reason).toBe(false);
      expect(out.primaryClassification, tc.reason).toBe('non_recoverable_corruption');
      expect(out.result, tc.reason).toEqual({ status: 'corrupted', reason: tc.reason });
      expect(s.getCalls, tc.reason).toBe(1);
    }
  });

  it('returns primary result untouched when .bak is missing or itself invalid, and handles storage unavailability cleanly', () => {
    const sNoBak = new FaultyStorage();
    sNoBak.store.set(TEST_META_KEY, '{broken_json');
    const noBak = loadWithShadowBackupFallback({
      storage: sNoBak,
      primaryKey: TEST_META_KEY,
      parseAndValidate: parseMockMeta,
      classifyResult: classifyStandardLoadResult,
    });
    expect(noBak.recoveredFromBackup).toBe(false);
    expect(noBak.result).toEqual({ status: 'corrupted', reason: 'invalid_json' });

    const sBadBak = new FaultyStorage();
    sBadBak.store.set(TEST_META_KEY, '{broken_primary');
    sBadBak.store.set(getBackupStorageKey(TEST_META_KEY), '{broken_backup');
    const badBak = loadWithShadowBackupFallback({
      storage: sBadBak,
      primaryKey: TEST_META_KEY,
      parseAndValidate: parseMockMeta,
      classifyResult: classifyStandardLoadResult,
    });
    expect(badBak.recoveredFromBackup).toBe(false);
    expect(badBak.result).toEqual({ status: 'corrupted', reason: 'invalid_json' });

    const sec = new FaultyStorage();
    sec.throwSecurityOnGet = true;
    const unavail = loadWithShadowBackupFallback({
      storage: sec,
      primaryKey: TEST_META_KEY,
      parseAndValidate: parseMockMeta,
      classifyResult: classifyStandardLoadResult,
      unavailableResult: { status: 'empty', reason: 'storage_unavailable' },
    });
    expect(unavail.recoveredFromBackup).toBe(false);
    expect(unavail.primaryClassification).toBe('storage_unavailable');
    expect(unavail.result).toEqual({ status: 'empty', reason: 'storage_unavailable' });
  });

  it('removeSlotWithBackup removes .bak ONLY when present (zero extra removeItem calls when absent)', () => {
    const sNoBak = new FaultyStorage();
    sNoBak.store.set(TEST_RUN_KEY, makeMockRunJson('r1'));
    const res1 = removeSlotWithBackup(sNoBak, TEST_RUN_KEY);
    expect(res1).toEqual({ primaryRemoved: true, backupRemoved: false });
    expect(sNoBak.removeCalls).toBe(1);
    expect(sNoBak.store.size).toBe(0);

    const sWithBak = new FaultyStorage();
    sWithBak.store.set(TEST_RUN_KEY, makeMockRunJson('r2'));
    sWithBak.store.set(getBackupStorageKey(TEST_RUN_KEY), makeMockRunJson('r1'));
    const res2 = removeSlotWithBackup(sWithBak, TEST_RUN_KEY);
    expect(res2).toEqual({ primaryRemoved: true, backupRemoved: true });
    expect(sWithBak.removeCalls).toBe(2);
    expect(sWithBak.store.size).toBe(0);
    // Crash-safe ordering: `.bak` MUST be removed BEFORE primary so a crash mid-removal
    // can never leave `primary = null` next to a lingering `.bak` that could resurrect!
    const removeOps = sWithBak.ops.filter((op) => op.op === 'remove').map((op) => op.key);
    expect(removeOps).toEqual([getBackupStorageKey(TEST_RUN_KEY), TEST_RUN_KEY]);

    const sForce = new FaultyStorage();
    sForce.store.set(TEST_RUN_KEY, makeMockRunJson('r3'));
    const res3 = removeSlotWithBackup(sForce, TEST_RUN_KEY, { onlyRemoveBackupIfPresent: false });
    expect(res3).toEqual({ primaryRemoved: true, backupRemoved: true });
    expect(sForce.removeCalls).toBe(2);

    const sec = new FaultyStorage();
    sec.throwSecurityOnRemove = true;
    sec.throwSecurityOnGet = true;
    expect(removeSlotWithBackup(sec, TEST_RUN_KEY)).toEqual({
      primaryRemoved: false,
      backupRemoved: false,
    });
    expect(removeSlotWithBackup(null, TEST_RUN_KEY)).toEqual({
      primaryRemoved: false,
      backupRemoved: false,
    });
  });
});

// ===========================================================================
// 4. Settlement Transaction Parsing & Adversarial Security Tests
// ===========================================================================

describe('Stage 2 Atomic Storage — parseSettlementTxn Adversarial Hardening', () => {
  const validTxnId = computeSettlementFingerprint({
    runStateHash: 'runhash001',
    seed: 1001,
    floor: 5,
    phase: 'victory',
    tick: 88,
    metaHashAfter: '0123456789abcdef',
  });

  it('parses valid prepared (compact + embedded) and meta_committed records', () => {
    const m = makeMockMetaJson(1, 1, 5);
    const full = JSON.stringify({
      schemaVersion: 1,
      txnId: validTxnId,
      runStateHash: 'runhash001',
      metaHashBefore: null,
      metaHashAfter: m.hash,
      phase: 'prepared',
      createdAt: 1796100200000,
      pendingMetaPayload: m.json,
    });
    const parsedFull = parseSettlementTxn(full);
    expect(parsedFull).toEqual({
      status: 'ok',
      record: {
        schemaVersion: 1,
        txnId: validTxnId,
        runStateHash: 'runhash001',
        metaHashBefore: null,
        metaHashAfter: m.hash,
        phase: 'prepared',
        createdAt: 1796100200000,
        pendingMetaPayload: m.json,
      },
    });

    const committed = JSON.stringify({
      schemaVersion: 1,
      txnId: validTxnId,
      runStateHash: 'runhash001',
      metaHashBefore: 'aaaaaaaaaaaaaaaa',
      metaHashAfter: m.hash,
      phase: 'meta_committed',
      createdAt: 1796100200001,
    });
    const parsedCommitted = parseSettlementTxn(committed);
    expect(parsedCommitted.status).toBe('ok');
    if (parsedCommitted.status === 'ok') {
      expect(parsedCommitted.record.phase).toBe('meta_committed');
      expect(parsedCommitted.record.pendingMetaPayload).toBeUndefined();
    }
  });

  it('rejects prototype pollution, oversized payloads, future schema versions, and malformed fields fail-closed', () => {
    expect(parseSettlementTxn(null)).toEqual({ status: 'empty' });
    expect(parseSettlementTxn('')).toEqual({ status: 'empty' });
    expect(parseSettlementTxn('   ')).toEqual({ status: 'empty' });

    // Oversized DoS payload
    expect(parseSettlementTxn('x'.repeat(MAX_SETTLEMENT_TXN_CHARS + 1))).toEqual({
      status: 'corrupted',
      reason: 'oversized_payload',
    });

    // Broken JSON & non-objects
    expect(parseSettlementTxn('{broken')).toEqual({ status: 'corrupted', reason: 'invalid_json' });
    expect(parseSettlementTxn('[]')).toEqual({ status: 'corrupted', reason: 'non_object_payload' });
    expect(parseSettlementTxn('null')).toEqual({
      status: 'corrupted',
      reason: 'non_object_payload',
    });

    // Prototype pollution via raw JSON own keys
    expect(
      parseSettlementTxn(
        `{"schemaVersion":1,"txnId":"${validTxnId}","runStateHash":"r1","metaHashBefore":null,"metaHashAfter":"0123456789abcdef","phase":"prepared","createdAt":1,"__proto__":{"polluted":true}}`,
      ),
    ).toEqual({ status: 'corrupted', reason: 'unsafe_keys' });
    expect(
      parseSettlementTxn(
        `{"schemaVersion":1,"txnId":"${validTxnId}","runStateHash":"r1","metaHashBefore":null,"metaHashAfter":"0123456789abcdef","phase":"prepared","createdAt":1,"constructor":{"x":1}}`,
      ),
    ).toEqual({ status: 'corrupted', reason: 'unsafe_keys' });
    expect(
      parseSettlementTxn(
        `{"schemaVersion":1,"txnId":"${validTxnId}","runStateHash":"r1","metaHashBefore":null,"metaHashAfter":"0123456789abcdef","phase":"prepared","createdAt":1,"prototype":{}}`,
      ),
    ).toEqual({ status: 'corrupted', reason: 'unsafe_keys' });

    // Future schema versions -> version_mismatch (NOT corrupted!)
    expect(parseSettlementTxn(JSON.stringify({ schemaVersion: 2, txnId: validTxnId }))).toEqual({
      status: 'version_mismatch',
      foundVersion: 2,
    });
    expect(parseSettlementTxn(JSON.stringify({ schemaVersion: '2', txnId: validTxnId }))).toEqual({
      status: 'version_mismatch',
      foundVersion: '2',
    });

    // Missing or invalid schemaVersion
    expect(parseSettlementTxn(JSON.stringify({ txnId: validTxnId }))).toEqual({
      status: 'corrupted',
      reason: 'missing_schema_version',
    });
    expect(parseSettlementTxn(JSON.stringify({ schemaVersion: 0 }))).toEqual({
      status: 'corrupted',
      reason: 'missing_schema_version',
    });

    // Extra unknown key, invalid txnId, invalid phase, oversized pendingMetaPayload
    const baseValid = {
      schemaVersion: 1,
      txnId: validTxnId,
      runStateHash: 'runhash001',
      metaHashBefore: null,
      metaHashAfter: '0123456789abcdef',
      phase: 'prepared',
      createdAt: 1000,
    };
    expect(parseSettlementTxn(JSON.stringify({ ...baseValid, extra: 1 }))).toEqual({
      status: 'corrupted',
      reason: 'invalid_txn_fields',
    });
    expect(parseSettlementTxn(JSON.stringify({ ...baseValid, txnId: 'NOT-HEX' }))).toEqual({
      status: 'corrupted',
      reason: 'invalid_txn_fields',
    });
    expect(parseSettlementTxn(JSON.stringify({ ...baseValid, phase: 'rolled_back' }))).toEqual({
      status: 'corrupted',
      reason: 'invalid_txn_fields',
    });
    expect(parseSettlementTxn(JSON.stringify({ ...baseValid, createdAt: -5 }))).toEqual({
      status: 'corrupted',
      reason: 'invalid_txn_fields',
    });
    expect(
      parseSettlementTxn(
        JSON.stringify({
          ...baseValid,
          pendingMetaPayload: 'a'.repeat(MAX_PENDING_META_PAYLOAD_CHARS + 1),
        }),
      ),
    ).toEqual({ status: 'corrupted', reason: 'invalid_txn_fields' });
  });
});

// ===========================================================================
// 5. Crash-Safe Transactional Settlement & Exhaustive Every-Step Crash Matrix
// ===========================================================================

describe('Stage 2 Atomic Storage — Transactional Settlement & Every-Step Crash Recovery', () => {
  it('pre-validates inputs with ZERO storage mutations on invalid txnId, invalid metaPayload, or unavailable storage', () => {
    const storage = new FaultyStorage();
    const m0 = makeMockMetaJson(1, 0, 2);
    const runRaw = makeMockRunJson('run-hash-1');
    storage.store.set(TEST_META_KEY, m0.json);
    storage.store.set(TEST_RUN_KEY, runRaw);
    const txnId = computeSettlementFingerprint({
      runStateHash: 'run-hash-1',
      seed: 42,
      floor: 3,
      phase: 'gameover',
      tick: 50,
      metaHashAfter: m0.hash,
    });

    // Invalid txnId -> 0 mutations
    const badTxn = executeTransactionalSettlement({
      storage,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      txnId: 'short',
      runStateHash: 'run-hash-1',
      metaHashBefore: m0.hash,
      metaHashAfter: m0.hash,
      metaPayload: m0.json,
      createdAt: 1000,
    });
    expect(badTxn.ok).toBe(false);
    expect(badTxn.reason).toBe('invalid_txn_input');

    // Invalid metaPayload -> 0 mutations
    const badPayload = executeTransactionalSettlement({
      storage,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      txnId,
      runStateHash: 'run-hash-1',
      metaHashBefore: m0.hash,
      metaHashAfter: m0.hash,
      metaPayload: '{broken-json',
      createdAt: 1000,
    });
    expect(badPayload.ok).toBe(false);
    expect(badPayload.reason).toBe('invalid_meta_payload');

    // Custom validateNextMeta rejects -> 0 mutations
    const rejectedMeta = executeTransactionalSettlement({
      storage,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      txnId,
      runStateHash: 'run-hash-1',
      metaHashBefore: m0.hash,
      metaHashAfter: m0.hash,
      metaPayload: '{"schemaVersion":2,"metaHash":"wrong","runsAttempted":1,"runsCompleted":0,"bestFloor":1}',
      createdAt: 1000,
      validateNextMeta: isValidMockMetaRaw,
    });
    expect(rejectedMeta.ok).toBe(false);
    expect(rejectedMeta.reason).toBe('invalid_meta_payload');

    // Unavailable storage -> 0 mutations
    const unavail = executeTransactionalSettlement({
      storage: null,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      txnId,
      runStateHash: 'run-hash-1',
      metaHashBefore: m0.hash,
      metaHashAfter: m0.hash,
      metaPayload: m0.json,
      createdAt: 1000,
    });
    expect(unavail.ok).toBe(false);
    expect(unavail.reason).toBe('unavailable');

    expect(storage.setCalls).toBe(0);
    expect(storage.removeCalls).toBe(0);
    expect(storage.store.get(TEST_META_KEY)).toBe(m0.json);
    expect(storage.store.get(TEST_RUN_KEY)).toBe(runRaw);
  });

  it('recovers with ZERO data loss and ZERO double-settlement from power loss after EVERY SINGLE mutation step (embedded payload mode)', () => {
    const m0 = makeMockMetaJson(1, 0, 2);
    const m1 = makeMockMetaJson(2, 1, 5);
    const runHash = 'runhash-victory-f5-001';
    const runRaw = makeMockRunJson(runHash, 'explore', 5);
    const runBakRaw = makeMockRunJson('runhash-older-f4', 'explore', 4);
    const txnId = computeSettlementFingerprint({
      runStateHash: runHash,
      seed: 20261209,
      floor: 5,
      phase: 'victory',
      tick: 210,
      metaHashAfter: m1.hash,
    });

    const storage = new FaultyStorage();
    storage.store.set(TEST_META_KEY, m0.json);
    storage.store.set(TEST_RUN_KEY, runRaw);
    storage.store.set(getBackupStorageKey(TEST_RUN_KEY), runBakRaw);
    storage.recordMutationSnapshots = true;

    const result = executeTransactionalSettlement({
      storage,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      txnId,
      runStateHash: runHash,
      metaHashBefore: m0.hash,
      metaHashAfter: m1.hash,
      metaPayload: m1.json,
      createdAt: 1796200000000,
      meta: m1.payload,
      validateExistingMeta: isValidMockMetaRaw,
      validateNextMeta: isValidMockMetaRaw,
      embedPendingMetaPayload: true,
    });

    expect(result.ok).toBe(true);
    expect(result.meta).toEqual(m1.payload);
    expect(result.metaWritten).toBe(true);
    expect(result.rotatedMetaBackup).toBe(true);
    expect(result.runCleared).toBe(true);
    expect(result.txnCleared).toBe(true);
    expect(storage.store.get(TEST_META_KEY)).toBe(m1.json);
    expect(storage.store.get(getBackupStorageKey(TEST_META_KEY))).toBe(m0.json);
    expect(storage.store.has(TEST_RUN_KEY)).toBe(false);
    expect(storage.store.has(getBackupStorageKey(TEST_RUN_KEY))).toBe(false);
    expect(storage.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(false);

    // Must have recorded every single step in exact crash-safe order:
    // 1. set txn (prepared)
    // 2. set meta.bak (m0)
    // 3. set meta (m1)
    // 4. set txn (meta_committed)
    // 5. remove run.bak
    // 6. remove run
    // 7. remove txn
    expect(storage.mutationSnapshots.map((s) => `${s.op}:${s.key}`)).toEqual([
      `set:${SETTLEMENT_TXN_STORAGE_KEY}`,
      `set:${getBackupStorageKey(TEST_META_KEY)}`,
      `set:${TEST_META_KEY}`,
      `set:${SETTLEMENT_TXN_STORAGE_KEY}`,
      `remove:${getBackupStorageKey(TEST_RUN_KEY)}`,
      `remove:${TEST_RUN_KEY}`,
      `remove:${SETTLEMENT_TXN_STORAGE_KEY}`,
    ]);

    // Simulate power loss right after EACH intermediate snapshot 1..7 and reboot!
    for (const snap of storage.mutationSnapshots) {
      const rebootStorage = FaultyStorage.fromSnapshot(snap.snapshot);
      const recovery = recoverPendingSettlementTxn({
        storage: rebootStorage,
        metaKey: TEST_META_KEY,
        runKey: TEST_RUN_KEY,
        inspectCurrentMeta: inspectMockMetaWithFallback,
        inspectCurrentRun: inspectMockRun,
        validatePendingMetaPayload: validateMockPendingMeta,
        validateExistingMeta: isValidMockMetaRaw,
      });

      if (snap.opIndex <= 2) {
        // Crashed BEFORE meta write -> rolls forward using validated pendingMetaPayload!
        expect(recovery.status, `crash after op #${snap.opIndex} (${snap.op} ${snap.key})`).toBe(
          'rolled_forward',
        );
        expect(recovery.metaWritten).toBe(true);
        expect(recovery.runCleared).toBe(true);
        expect(recovery.txnCleared).toBe(true);
      } else if (snap.opIndex <= 6) {
        // Crashed AFTER meta write -> completes cleanup with ZERO double-settlement!
        expect(recovery.status, `crash after op #${snap.opIndex} (${snap.op} ${snap.key})`).toBe(
          'completed_cleanup',
        );
        expect(recovery.metaWritten).toBe(false);
        expect(recovery.txnCleared).toBe(true);
      } else {
        // Snapshot #7 is post-txn-delete (fully completed)
        expect(recovery.status, `crash after op #${snap.opIndex}`).toBe('none');
      }

      // Universal post-recovery invariant across ALL 7 crash points:
      // 1. META is cleanly at m1 (runsAttempted === 2, runsCompleted === 1, ZERO double-count!)
      const finalMeta = loadWithShadowBackupFallback({
        storage: rebootStorage,
        primaryKey: TEST_META_KEY,
        parseAndValidate: parseMockMeta,
        classifyResult: classifyStandardLoadResult,
      });
      expect(finalMeta.result, `meta after op #${snap.opIndex}`).toEqual({
        status: 'ok',
        data: m1.payload,
      });
      // 2. Lingering RUN and RUN.bak are GONE (cannot double-settle on reboot!)
      expect(rebootStorage.store.has(TEST_RUN_KEY), `run after op #${snap.opIndex}`).toBe(false);
      expect(
        rebootStorage.store.has(getBackupStorageKey(TEST_RUN_KEY)),
        `run.bak after op #${snap.opIndex}`,
      ).toBe(false);
      // 3. Transaction log is cleanly removed
      expect(
        rebootStorage.store.has(SETTLEMENT_TXN_STORAGE_KEY),
        `txn after op #${snap.opIndex}`,
      ).toBe(false);

      // 4. Recovery is strictly idempotent on a second boot!
      const secondRecovery = recoverPendingSettlementTxn({
        storage: rebootStorage,
        metaKey: TEST_META_KEY,
        runKey: TEST_RUN_KEY,
        inspectCurrentMeta: inspectMockMetaWithFallback,
        inspectCurrentRun: inspectMockRun,
        validatePendingMetaPayload: validateMockPendingMeta,
      });
      expect(secondRecovery).toEqual({ status: 'none' });
    }
  });

  it('recovers cleanly from EVERY crash point in compact WAL mode (without pendingMetaPayload): pre-meta rolls back safely, post-meta cleans up cleanly', () => {
    const m0 = makeMockMetaJson(1, 0, 2);
    const m1 = makeMockMetaJson(2, 1, 5);
    const runHash = 'runhash-compact-002';
    const runRaw = makeMockRunJson(runHash, 'explore', 5);
    const txnId = computeSettlementFingerprint({
      runStateHash: runHash,
      seed: 9999,
      floor: 5,
      phase: 'victory',
      tick: 100,
      metaHashAfter: m1.hash,
    });

    const storage = new FaultyStorage();
    storage.store.set(TEST_META_KEY, m0.json);
    storage.store.set(TEST_RUN_KEY, runRaw);
    storage.recordMutationSnapshots = true;

    const result = executeTransactionalSettlement({
      storage,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      txnId,
      runStateHash: runHash,
      metaHashBefore: m0.hash,
      metaHashAfter: m1.hash,
      metaPayload: m1.json,
      createdAt: 1796200000100,
      validateExistingMeta: isValidMockMetaRaw,
      validateNextMeta: isValidMockMetaRaw,
      embedPendingMetaPayload: false,
    });
    expect(result.ok).toBe(true);
    expect(storage.mutationSnapshots.length).toBe(6);

    for (const snap of storage.mutationSnapshots) {
      const rebootStorage = FaultyStorage.fromSnapshot(snap.snapshot);
      const recovery = recoverPendingSettlementTxn({
        storage: rebootStorage,
        metaKey: TEST_META_KEY,
        runKey: TEST_RUN_KEY,
        inspectCurrentMeta: inspectMockMetaWithFallback,
        inspectCurrentRun: inspectMockRun,
        validatePendingMetaPayload: validateMockPendingMeta,
      });

      if (snap.opIndex <= 2) {
        // Pre-meta crash with compact WAL -> safely rolls back stale txn; BOTH m0 and run stay intact!
        expect(recovery.status, `compact op #${snap.opIndex}`).toBe('rolled_back_stale');
        expect(rebootStorage.store.get(TEST_META_KEY)).toBe(m0.json);
        expect(rebootStorage.store.get(TEST_RUN_KEY)).toBe(runRaw);
        expect(rebootStorage.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(false);
      } else if (snap.opIndex <= 5) {
        // Post-meta crash -> completes cleanup, zero double-settlement!
        expect(recovery.status, `compact op #${snap.opIndex}`).toBe('completed_cleanup');
        expect(rebootStorage.store.get(TEST_META_KEY)).toBe(m1.json);
        expect(rebootStorage.store.has(TEST_RUN_KEY)).toBe(false);
        expect(rebootStorage.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(false);
      } else {
        expect(recovery.status).toBe('none');
      }
    }
  });

  it('recovers 100% from a torn META write during settlement — both WITH existing .bak and on the VERY FIRST meta save (no .bak)', () => {
    const m0 = makeMockMetaJson(1, 0, 2);
    const m1 = makeMockMetaJson(2, 1, 5);
    const runHash = 'runhash-torn-meta';
    const runRaw = makeMockRunJson(runHash, 'explore', 5);
    const txnId = computeSettlementFingerprint({
      runStateHash: runHash,
      seed: 777,
      floor: 5,
      phase: 'victory',
      tick: 120,
      metaHashAfter: m1.hash,
    });

    // Scenario A: Existing META (m0) + embedded payload -> torn write on META -> rolls forward cleanly!
    const sA = new FaultyStorage();
    sA.store.set(TEST_META_KEY, m0.json);
    sA.store.set(TEST_RUN_KEY, runRaw);
    sA.tornWriteOnKeyOnce.set(TEST_META_KEY, 25);

    const resA = executeTransactionalSettlement({
      storage: sA,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      txnId,
      runStateHash: runHash,
      metaHashBefore: m0.hash,
      metaHashAfter: m1.hash,
      metaPayload: m1.json,
      createdAt: 1796200000200,
      validateExistingMeta: isValidMockMetaRaw,
      validateNextMeta: isValidMockMetaRaw,
    });
    expect(resA.ok).toBe(false);
    expect(sA.store.get(getBackupStorageKey(TEST_META_KEY))).toBe(m0.json);
    expect(sA.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(true);
    expect(sA.store.get(TEST_RUN_KEY)).toBe(runRaw);

    const recA = recoverPendingSettlementTxn({
      storage: sA,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      inspectCurrentMeta: inspectMockMetaWithFallback,
      inspectCurrentRun: inspectMockRun,
      validatePendingMetaPayload: validateMockPendingMeta,
      validateExistingMeta: isValidMockMetaRaw,
    });
    expect(recA.status).toBe('rolled_forward');
    expect(sA.store.get(TEST_META_KEY)).toBe(m1.json);
    expect(sA.store.has(TEST_RUN_KEY)).toBe(false);
    expect(sA.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(false);

    // Scenario B: Existing META (m0) + compact WAL (no payload) -> torn META -> healed from `.bak` (m0), RUN preserved!
    const sB = new FaultyStorage();
    sB.store.set(TEST_META_KEY, m0.json);
    sB.store.set(TEST_RUN_KEY, runRaw);
    sB.tornWriteOnKeyOnce.set(TEST_META_KEY, 20);

    const resB = executeTransactionalSettlement({
      storage: sB,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      txnId,
      runStateHash: runHash,
      metaHashBefore: m0.hash,
      metaHashAfter: m1.hash,
      metaPayload: m1.json,
      createdAt: 1796200000300,
      validateExistingMeta: isValidMockMetaRaw,
      validateNextMeta: isValidMockMetaRaw,
      embedPendingMetaPayload: false,
    });
    expect(resB.ok).toBe(false);

    const recB = recoverPendingSettlementTxn({
      storage: sB,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      inspectCurrentMeta: inspectMockMetaWithFallback,
      inspectCurrentRun: inspectMockRun,
      validatePendingMetaPayload: validateMockPendingMeta,
    });
    expect(recB.status).toBe('rolled_back_stale');
    expect(sB.store.get(TEST_META_KEY)).toBe(m0.json); // Healed from `.bak`!
    expect(sB.store.get(TEST_RUN_KEY)).toBe(runRaw); // Preserved intact!
    expect(sB.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(false);

    // Scenario C: VERY FIRST meta save (no prior META, so NO `.bak`!) -> torn write on META ->
    // `pendingMetaPayload` in `nightcodex.txn.v1` STILL rolls forward with ZERO data loss!
    const mFirst = makeMockMetaJson(1, 1, 5);
    const txnFirst = computeSettlementFingerprint({
      runStateHash: runHash,
      seed: 101,
      floor: 5,
      phase: 'victory',
      tick: 95,
      metaHashAfter: mFirst.hash,
    });
    const sC = new FaultyStorage();
    sC.store.set(TEST_RUN_KEY, runRaw);
    sC.tornWriteOnKeyOnce.set(TEST_META_KEY, 18);

    const resC = executeTransactionalSettlement({
      storage: sC,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      txnId: txnFirst,
      runStateHash: runHash,
      metaHashBefore: null,
      metaHashAfter: mFirst.hash,
      metaPayload: mFirst.json,
      createdAt: 1796200000400,
      validateExistingMeta: isValidMockMetaRaw,
      validateNextMeta: isValidMockMetaRaw,
    });
    expect(resC.ok).toBe(false);
    expect(sC.store.has(getBackupStorageKey(TEST_META_KEY))).toBe(false);

    const recC = recoverPendingSettlementTxn({
      storage: sC,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      inspectCurrentMeta: inspectMockMetaWithFallback,
      inspectCurrentRun: inspectMockRun,
      validatePendingMetaPayload: validateMockPendingMeta,
      validateExistingMeta: isValidMockMetaRaw,
    });
    expect(recC.status).toBe('rolled_forward');
    expect(sC.store.get(TEST_META_KEY)).toBe(mFirst.json);
    expect(sC.store.has(TEST_RUN_KEY)).toBe(false);
    expect(sC.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(false);
  });

  it('survives a nested crash DURING roll-forward recovery without double-settling', () => {
    const m0 = makeMockMetaJson(1, 0, 2);
    const m1 = makeMockMetaJson(2, 1, 5);
    const runHash = 'runhash-nested-recovery';
    const runRaw = makeMockRunJson(runHash, 'explore', 5);
    const txnId = computeSettlementFingerprint({
      runStateHash: runHash,
      seed: 333,
      floor: 5,
      phase: 'victory',
      tick: 80,
      metaHashAfter: m1.hash,
    });

    // Crash state #1: prepared txn + m0 + run
    const s1 = new FaultyStorage();
    s1.store.set(TEST_META_KEY, m0.json);
    s1.store.set(TEST_RUN_KEY, runRaw);
    s1.store.set(
      SETTLEMENT_TXN_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: 1,
        txnId,
        runStateHash: runHash,
        metaHashBefore: m0.hash,
        metaHashAfter: m1.hash,
        phase: 'prepared',
        createdAt: 1796200000500,
        pendingMetaPayload: m1.json,
      }),
    );
    s1.recordMutationSnapshots = true;

    const rec1 = recoverPendingSettlementTxn({
      storage: s1,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      inspectCurrentMeta: inspectMockMetaWithFallback,
      inspectCurrentRun: inspectMockRun,
      validatePendingMetaPayload: validateMockPendingMeta,
      validateExistingMeta: isValidMockMetaRaw,
    });
    expect(rec1.status).toBe('rolled_forward');

    // Exhaustive nested crash recovery across EVERY intermediate snapshot in `s1.mutationSnapshots`!
    expect(s1.mutationSnapshots.length).toBeGreaterThanOrEqual(4);
    for (const snap of s1.mutationSnapshots) {
      const s2 = FaultyStorage.fromSnapshot(snap.snapshot);
      const rec2 = recoverPendingSettlementTxn({
        storage: s2,
        metaKey: TEST_META_KEY,
        runKey: TEST_RUN_KEY,
        inspectCurrentMeta: inspectMockMetaWithFallback,
        inspectCurrentRun: inspectMockRun,
        validatePendingMetaPayload: validateMockPendingMeta,
        validateExistingMeta: isValidMockMetaRaw,
      });

      const finalMeta = loadWithShadowBackupFallback({
        storage: s2,
        primaryKey: TEST_META_KEY,
        parseAndValidate: parseMockMeta,
        classifyResult: classifyStandardLoadResult,
      });
      expect(finalMeta.result, `nested crash op #${snap.opIndex} (${snap.op}:${snap.key})`).toEqual(
        { status: 'ok', data: m1.payload },
      );
      expect(s2.store.has(TEST_RUN_KEY), `nested run op #${snap.opIndex}`).toBe(false);
      expect(
        s2.store.has(getBackupStorageKey(TEST_RUN_KEY)),
        `nested run.bak op #${snap.opIndex}`,
      ).toBe(false);
      expect(s2.store.has(SETTLEMENT_TXN_STORAGE_KEY), `nested txn op #${snap.opIndex}`).toBe(
        false,
      );

      if (snap.op === 'set' && snap.key === TEST_META_KEY) {
        expect(rec2.status).toBe('completed_cleanup');
        expect(rec2.metaWritten).toBe(false);
        expect(rec2.runCleared).toBe(true);
        expect(rec2.txnCleared).toBe(true);
      }

      // Idempotent third boot
      expect(
        recoverPendingSettlementTxn({
          storage: s2,
          metaKey: TEST_META_KEY,
          runKey: TEST_RUN_KEY,
          inspectCurrentMeta: inspectMockMetaWithFallback,
          inspectCurrentRun: inspectMockRun,
          validatePendingMetaPayload: validateMockPendingMeta,
        }),
      ).toEqual({ status: 'none' });
    }
  });

  it('handles tight quota pressure safely: shrinks txn / reclaims .bak first, evicts RUN only as last resort, and NEVER loses RUN on permanent write failure', () => {
    const m0 = makeMockMetaJson(1, 0, 2, 'A'.repeat(120));
    const m1 = makeMockMetaJson(2, 1, 5, 'B'.repeat(220));
    const runHash = 'runhash-quota-001';
    const runRaw = makeMockRunJson(runHash, 'explore', 5, 'R'.repeat(600));
    const txnId = computeSettlementFingerprint({
      runStateHash: runHash,
      seed: 555,
      floor: 5,
      phase: 'victory',
      tick: 60,
      metaHashAfter: m1.hash,
    });

    // Case 1: Budget fits `m1 + run + compact txn`, does NOT fit `m1 + m0.bak + full txn + run`
    const sTight = new FaultyStorage();
    sTight.store.set(TEST_META_KEY, m0.json);
    sTight.store.set(TEST_RUN_KEY, runRaw);
    const compactTxnLen =
      SETTLEMENT_TXN_STORAGE_KEY.length +
      JSON.stringify({
        schemaVersion: 1,
        txnId,
        runStateHash: runHash,
        metaHashBefore: m0.hash,
        metaHashAfter: m1.hash,
        phase: 'meta_committed',
        createdAt: 1796200000600,
      }).length;
    sTight.maxBytes =
      TEST_META_KEY.length + m1.json.length + TEST_RUN_KEY.length + runRaw.length + compactTxnLen;

    const rTight = executeTransactionalSettlement({
      storage: sTight,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      txnId,
      runStateHash: runHash,
      metaHashBefore: m0.hash,
      metaHashAfter: m1.hash,
      metaPayload: m1.json,
      createdAt: 1796200000600,
      validateExistingMeta: isValidMockMetaRaw,
      validateNextMeta: isValidMockMetaRaw,
    });
    expect(rTight.ok).toBe(true);
    expect(rTight.clearedRunEarlyForQuota).toBe(false);
    expect(sTight.store.get(TEST_META_KEY)).toBe(m1.json);
    expect(sTight.store.has(TEST_RUN_KEY)).toBe(false);

    // Case 2: Ultra-tight budget where `m0 + run` fits, `m1 + run` does NOT fit, but `m1` alone fits
    const sUltra = new FaultyStorage();
    sUltra.store.set(TEST_META_KEY, m0.json);
    sUltra.store.set(TEST_RUN_KEY, runRaw);
    sUltra.maxBytes = TEST_META_KEY.length + m0.json.length + TEST_RUN_KEY.length + runRaw.length;
    expect(TEST_META_KEY.length + m1.json.length + TEST_RUN_KEY.length + runRaw.length).toBeGreaterThan(
      sUltra.maxBytes,
    );

    const rUltra = executeTransactionalSettlement({
      storage: sUltra,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      txnId,
      runStateHash: runHash,
      metaHashBefore: m0.hash,
      metaHashAfter: m1.hash,
      metaPayload: m1.json,
      createdAt: 1796200000700,
      validateExistingMeta: isValidMockMetaRaw,
      validateNextMeta: isValidMockMetaRaw,
    });
    expect(rUltra.ok).toBe(true);
    expect(rUltra.clearedRunEarlyForQuota).toBe(true);
    expect(sUltra.store.get(TEST_META_KEY)).toBe(m1.json);
    expect(sUltra.store.has(TEST_RUN_KEY)).toBe(false);

    // Case 3: Impossible budget (`m1` alone exceeds maxBytes) -> fails cleanly AND restores `RUN`!
    const mHuge = makeMockMetaJson(2, 1, 5, 'H'.repeat(2000));
    const sImpossible = new FaultyStorage();
    sImpossible.store.set(TEST_META_KEY, m0.json);
    sImpossible.store.set(TEST_RUN_KEY, runRaw);
    sImpossible.maxBytes =
      TEST_META_KEY.length + m0.json.length + TEST_RUN_KEY.length + runRaw.length + 50;

    const rImpossible = executeTransactionalSettlement({
      storage: sImpossible,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      txnId,
      runStateHash: runHash,
      metaHashBefore: m0.hash,
      metaHashAfter: mHuge.hash,
      metaPayload: mHuge.json,
      createdAt: 1796200000800,
      validateExistingMeta: isValidMockMetaRaw,
      validateNextMeta: isValidMockMetaRaw,
    });
    expect(rImpossible.ok).toBe(false);
    expect(rImpossible.reason).toBe('quota_or_write_error');
    expect(sImpossible.store.get(TEST_META_KEY)).toBe(m0.json);
    expect(sImpossible.store.get(TEST_RUN_KEY)).toBe(runRaw);
    expect(sImpossible.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(false);

    // Case 4: Unconditional `failAllSets` / read-only SecurityError -> NEVER deletes `RUN`!
    const sReadOnly = new FaultyStorage();
    sReadOnly.store.set(TEST_META_KEY, m0.json);
    sReadOnly.store.set(TEST_RUN_KEY, runRaw);
    sReadOnly.failAllSets = true;

    const rReadOnly = executeTransactionalSettlement({
      storage: sReadOnly,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      txnId,
      runStateHash: runHash,
      metaHashBefore: m0.hash,
      metaHashAfter: m1.hash,
      metaPayload: m1.json,
      createdAt: 1796200000900,
      validateExistingMeta: isValidMockMetaRaw,
      validateNextMeta: isValidMockMetaRaw,
    });
    expect(rReadOnly.ok).toBe(false);
    expect(sReadOnly.store.get(TEST_META_KEY)).toBe(m0.json);
    expect(sReadOnly.store.get(TEST_RUN_KEY)).toBe(runRaw);
  });

  it('enforces strict security & isolation boundaries during boot recovery (tampered txn payload, unrelated active run, diverged meta, future version)', () => {
    const m0 = makeMockMetaJson(1, 0, 2);
    const m1 = makeMockMetaJson(2, 1, 5);
    const m2 = makeMockMetaJson(3, 2, 5);
    const txnId = computeSettlementFingerprint({
      runStateHash: 'old-run-hash',
      seed: 123,
      floor: 5,
      phase: 'victory',
      tick: 50,
      metaHashAfter: m1.hash,
    });

    // 1. Tampered `pendingMetaPayload` (forged unlock / hash mismatch) -> rejected & cleared, meta untouched!
    const sTampered = new FaultyStorage();
    sTampered.store.set(TEST_META_KEY, m0.json);
    sTampered.store.set(TEST_RUN_KEY, makeMockRunJson('old-run-hash'));
    sTampered.store.set(
      SETTLEMENT_TXN_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: 1,
        txnId,
        runStateHash: 'old-run-hash',
        metaHashBefore: m0.hash,
        metaHashAfter: m1.hash,
        phase: 'prepared',
        createdAt: 1000,
        pendingMetaPayload: JSON.stringify({
          schemaVersion: 2,
          metaHash: m1.hash,
          runsAttempted: 2,
          runsCompleted: 1,
          bestFloor: 5,
          forgedUnlock: true,
        }),
      }),
    );
    const rTampered = recoverPendingSettlementTxn({
      storage: sTampered,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      inspectCurrentMeta: inspectMockMetaWithFallback,
      inspectCurrentRun: inspectMockRun,
      validatePendingMetaPayload: validateMockPendingMeta,
    });
    expect(rTampered).toEqual({
      status: 'corrupted_cleared',
      txnId,
      metaWritten: false,
      runCleared: false,
      txnCleared: true,
      reason: 'invalid_pending_meta_payload',
    });
    expect(sTampered.store.get(TEST_META_KEY)).toBe(m0.json);
    expect(sTampered.store.has(TEST_RUN_KEY)).toBe(true);

    // 2. Unrelated newer active RUN is NOT wiped when cleaning up an already-committed older txn!
    const sNewRun = new FaultyStorage();
    const newerRunRaw = makeMockRunJson('brand-new-active-run', 'explore', 1);
    sNewRun.store.set(TEST_META_KEY, m1.json);
    sNewRun.store.set(TEST_RUN_KEY, newerRunRaw);
    sNewRun.store.set(
      SETTLEMENT_TXN_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: 1,
        txnId,
        runStateHash: 'old-run-hash',
        metaHashBefore: m0.hash,
        metaHashAfter: m1.hash,
        phase: 'meta_committed',
        createdAt: 1000,
      }),
    );
    const rNewRun = recoverPendingSettlementTxn({
      storage: sNewRun,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      inspectCurrentMeta: inspectMockMetaWithFallback,
      inspectCurrentRun: inspectMockRun,
    });
    expect(rNewRun.status).toBe('completed_cleanup');
    expect(rNewRun.runCleared).toBe(false);
    expect(rNewRun.txnCleared).toBe(true);
    expect(sNewRun.store.get(TEST_RUN_KEY)).toBe(newerRunRaw);

    // 3. Diverged/newer META (`m2`) is NEVER regressed by a stale prepared txn for `m0 -> m1`!
    const sDiverged = new FaultyStorage();
    sDiverged.store.set(TEST_META_KEY, m2.json);
    sDiverged.store.set(
      SETTLEMENT_TXN_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: 1,
        txnId,
        runStateHash: 'old-run-hash',
        metaHashBefore: m0.hash,
        metaHashAfter: m1.hash,
        phase: 'prepared',
        createdAt: 1000,
        pendingMetaPayload: m1.json,
      }),
    );
    const rDiverged = recoverPendingSettlementTxn({
      storage: sDiverged,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      inspectCurrentMeta: inspectMockMetaWithFallback,
      inspectCurrentRun: inspectMockRun,
      validatePendingMetaPayload: validateMockPendingMeta,
    });
    expect(rDiverged.status).toBe('rolled_back_stale');
    expect(rDiverged.reason).toBe('meta_diverged');
    expect(sDiverged.store.get(TEST_META_KEY)).toBe(m2.json);
    expect(sDiverged.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(false);

    // 4. Future `version_mismatch` on META is NEVER overwritten by roll-forward!
    const sFutureMeta = new FaultyStorage();
    const futureMetaRaw = JSON.stringify({ schemaVersion: 9, savedAt: 999 });
    sFutureMeta.store.set(TEST_META_KEY, futureMetaRaw);
    sFutureMeta.store.set(
      SETTLEMENT_TXN_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: 1,
        txnId,
        runStateHash: 'old-run-hash',
        metaHashBefore: m0.hash,
        metaHashAfter: m1.hash,
        phase: 'prepared',
        createdAt: 1000,
        pendingMetaPayload: m1.json,
      }),
    );
    const rFutureMeta = recoverPendingSettlementTxn({
      storage: sFutureMeta,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      inspectCurrentMeta: inspectMockMetaWithFallback,
      inspectCurrentRun: inspectMockRun,
      validatePendingMetaPayload: validateMockPendingMeta,
    });
    expect(rFutureMeta.status).toBe('rolled_back_stale');
    expect(rFutureMeta.reason).toBe('meta_version_mismatch');
    expect(rFutureMeta.txnCleared).toBe(false);
    expect(sFutureMeta.store.get(TEST_META_KEY)).toBe(futureMetaRaw);

    // 5. Future `version_mismatch` on txn journal itself is preserved untouched!
    const sFutureTxn = new FaultyStorage();
    const futureTxnRaw = JSON.stringify({ schemaVersion: 2, txnId });
    sFutureTxn.store.set(SETTLEMENT_TXN_STORAGE_KEY, futureTxnRaw);
    const rFutureTxn = recoverPendingSettlementTxn({
      storage: sFutureTxn,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      inspectCurrentMeta: inspectMockMetaWithFallback,
      inspectCurrentRun: inspectMockRun,
    });
    expect(rFutureTxn).toEqual({ status: 'none', reason: 'version_mismatch' });
    expect(sFutureTxn.store.get(SETTLEMENT_TXN_STORAGE_KEY)).toBe(futureTxnRaw);

    // 6. Corrupted / prototype-polluted txn journal is cleared while leaving META & RUN untouched!
    const sCorruptTxn = new FaultyStorage();
    sCorruptTxn.store.set(TEST_META_KEY, m0.json);
    sCorruptTxn.store.set(TEST_RUN_KEY, newerRunRaw);
    sCorruptTxn.store.set(SETTLEMENT_TXN_STORAGE_KEY, '{"__proto__":{"x":1},"schemaVersion":1}');
    const rCorruptTxn = recoverPendingSettlementTxn({
      storage: sCorruptTxn,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      inspectCurrentMeta: inspectMockMetaWithFallback,
      inspectCurrentRun: inspectMockRun,
    });
    expect(rCorruptTxn).toEqual({
      status: 'corrupted_cleared',
      metaWritten: false,
      runCleared: false,
      txnCleared: true,
      reason: 'unsafe_keys',
    });
    expect(sCorruptTxn.store.get(TEST_META_KEY)).toBe(m0.json);
    expect(sCorruptTxn.store.get(TEST_RUN_KEY)).toBe(newerRunRaw);
    expect(sCorruptTxn.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(false);

    // 7. Orphaned `RUN.bak` (primary RUN absent, `.bak` lingering alongside committed txn) is cleaned up
    //    so shadow-backup fallback cannot resurrect an already-settled run!
    const sOrphanBak = new FaultyStorage();
    sOrphanBak.store.set(TEST_META_KEY, m1.json);
    sOrphanBak.store.set(getBackupStorageKey(TEST_RUN_KEY), makeMockRunJson('old-run-hash'));
    sOrphanBak.store.set(
      SETTLEMENT_TXN_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: 1,
        txnId,
        runStateHash: 'old-run-hash',
        metaHashBefore: m0.hash,
        metaHashAfter: m1.hash,
        phase: 'meta_committed',
        createdAt: 1000,
      }),
    );
    const rOrphan = recoverPendingSettlementTxn({
      storage: sOrphanBak,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      inspectCurrentMeta: inspectMockMetaWithFallback,
      inspectCurrentRun: inspectMockRun,
    });
    expect(rOrphan.status).toBe('completed_cleanup');
    expect(sOrphanBak.store.has(getBackupStorageKey(TEST_RUN_KEY))).toBe(false);
    expect(sOrphanBak.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(false);
  });
});

// ===========================================================================
// 6. Red-Team R1 Regression Locks (P1-1..P1-5 + P2-1..P2-3)
// ===========================================================================

describe('Stage 2 Atomic Storage — Red-Team R1 Regression Locks', () => {
  it('[P1-1] boot roll-forward under failAllSets NEVER deletes runKey or runKey.bak, and reports runCleared accurately if run restore fails', () => {
    const m0 = makeMockMetaJson(1, 0, 2);
    const m1 = makeMockMetaJson(2, 1, 5);
    const runHash = 'runhash-p1-1';
    const runRaw = makeMockRunJson(runHash, 'explore', 5);
    const runBakRaw = makeMockRunJson('runhash-p1-1-older', 'explore', 4);
    const txnId = computeSettlementFingerprint({
      runStateHash: runHash,
      seed: 101,
      floor: 5,
      phase: 'victory',
      tick: 55,
      metaHashAfter: m1.hash,
    });
    const fullTxn = JSON.stringify({
      schemaVersion: 1,
      txnId,
      runStateHash: runHash,
      metaHashBefore: m0.hash,
      metaHashAfter: m1.hash,
      phase: 'prepared',
      createdAt: 1796300000001,
      pendingMetaPayload: m1.json,
    });

    // Case A: read-only / `failAllSets = true` -> MUST preserve `runKey`, `runKey.bak`, `metaKey`, `txnKey`!
    const sReadOnly = new FaultyStorage();
    sReadOnly.store.set(TEST_META_KEY, m0.json);
    sReadOnly.store.set(TEST_RUN_KEY, runRaw);
    sReadOnly.store.set(getBackupStorageKey(TEST_RUN_KEY), runBakRaw);
    sReadOnly.store.set(SETTLEMENT_TXN_STORAGE_KEY, fullTxn);
    sReadOnly.failAllSets = true;

    const rReadOnly = recoverPendingSettlementTxn({
      storage: sReadOnly,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      inspectCurrentMeta: inspectMockMetaWithFallback,
      inspectCurrentRun: inspectMockRun,
      validatePendingMetaPayload: validateMockPendingMeta,
      validateExistingMeta: isValidMockMetaRaw,
    });
    expect(rReadOnly).toEqual({
      status: 'rolled_back_stale',
      txnId,
      metaWritten: false,
      runCleared: false,
      txnCleared: false,
      reason: 'roll_forward_write_failed',
    });
    expect(sReadOnly.store.get(TEST_RUN_KEY)).toBe(runRaw);
    expect(sReadOnly.store.get(getBackupStorageKey(TEST_RUN_KEY))).toBe(runBakRaw);
    expect(sReadOnly.store.get(TEST_META_KEY)).toBe(m0.json);
    expect(sReadOnly.store.get(SETTLEMENT_TXN_STORAGE_KEY)).toBe(fullTxn);

    // Case B: `runKey` eviction happens (compact txn write succeeded), meta write fails,
    // AND restoring `runKey` also fails -> `runCleared` truthfully reports `true`!
    const sRestoreFail = new FaultyStorage();
    sRestoreFail.store.set(TEST_META_KEY, m0.json);
    sRestoreFail.store.set(TEST_RUN_KEY, runRaw);
    sRestoreFail.store.set(SETTLEMENT_TXN_STORAGE_KEY, fullTxn);
    sRestoreFail.failSetKeys.add(TEST_META_KEY);
    sRestoreFail.failSetKeys.add(TEST_RUN_KEY);

    const rRestoreFail = recoverPendingSettlementTxn({
      storage: sRestoreFail,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      inspectCurrentMeta: inspectMockMetaWithFallback,
      inspectCurrentRun: inspectMockRun,
      validatePendingMetaPayload: validateMockPendingMeta,
      validateExistingMeta: isValidMockMetaRaw,
    });
    expect(rRestoreFail.status).toBe('rolled_back_stale');
    expect(rRestoreFail.reason).toBe('roll_forward_write_failed');
    expect(rRestoreFail.runCleared).toBe(true);
    expect(sRestoreFail.store.has(TEST_RUN_KEY)).toBe(false);
  });

  it('[P1-2] boot roll-forward guards against torn meta writes and restores full txnKey with pendingMetaPayload after transient meta failures so boot #2 succeeds', () => {
    const m0 = makeMockMetaJson(1, 0, 2);
    const m1 = makeMockMetaJson(2, 1, 5);
    const runHash = 'runhash-p1-2';
    const runRaw = makeMockRunJson(runHash, 'explore', 5);
    const txnId = computeSettlementFingerprint({
      runStateHash: runHash,
      seed: 102,
      floor: 5,
      phase: 'victory',
      tick: 65,
      metaHashAfter: m1.hash,
    });
    const fullTxn = JSON.stringify({
      schemaVersion: 1,
      txnId,
      runStateHash: runHash,
      metaHashBefore: m0.hash,
      metaHashAfter: m1.hash,
      phase: 'prepared',
      createdAt: 1796300000002,
      pendingMetaPayload: m1.json,
    });

    // Case A: Torn `metaKey` write during boot #1 roll-forward -> MUST NOT shrink `txnKey` or evict `runKey`!
    const sTorn = new FaultyStorage();
    sTorn.store.set(TEST_META_KEY, m0.json);
    sTorn.store.set(TEST_RUN_KEY, runRaw);
    sTorn.store.set(SETTLEMENT_TXN_STORAGE_KEY, fullTxn);
    sTorn.tornWriteOnKeyOnce.set(TEST_META_KEY, 22);

    const rTorn1 = recoverPendingSettlementTxn({
      storage: sTorn,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      inspectCurrentMeta: inspectMockMetaWithFallback,
      inspectCurrentRun: inspectMockRun,
      validatePendingMetaPayload: validateMockPendingMeta,
      validateExistingMeta: isValidMockMetaRaw,
    });
    expect(rTorn1.status).toBe('rolled_back_stale');
    expect(rTorn1.reason).toBe('roll_forward_write_failed');
    expect(rTorn1.runCleared).toBe(false);
    expect(rTorn1.txnCleared).toBe(false);
    expect(sTorn.store.get(SETTLEMENT_TXN_STORAGE_KEY)).toBe(fullTxn); // pendingMetaPayload intact!
    expect(sTorn.store.get(TEST_RUN_KEY)).toBe(runRaw); // runKey never evicted!
    expect(sTorn.store.get(getBackupStorageKey(TEST_META_KEY))).toBe(m0.json); // meta.bak intact!

    // Boot #2 after torn write: heals meta from `.bak` and rolls forward cleanly to `m1`!
    const rTorn2 = recoverPendingSettlementTxn({
      storage: sTorn,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      inspectCurrentMeta: inspectMockMetaWithFallback,
      inspectCurrentRun: inspectMockRun,
      validatePendingMetaPayload: validateMockPendingMeta,
      validateExistingMeta: isValidMockMetaRaw,
    });
    expect(rTorn2.status).toBe('rolled_forward');
    expect(sTorn.store.get(TEST_META_KEY)).toBe(m1.json);
    expect(sTorn.store.has(TEST_RUN_KEY)).toBe(false);
    expect(sTorn.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(false);

    // Case B: Transient `metaKey`-only write failure during boot #1 (shrinking `txnKey` succeeds,
    // all retries fail) -> MUST restore full `txnKey` (with `pendingMetaPayload`) so boot #2 succeeds!
    const sTransient = new FaultyStorage();
    sTransient.store.set(TEST_META_KEY, m0.json);
    sTransient.store.set(TEST_RUN_KEY, runRaw);
    sTransient.store.set(SETTLEMENT_TXN_STORAGE_KEY, fullTxn);
    sTransient.failSetKeys.add(TEST_META_KEY);

    const rTrans1 = recoverPendingSettlementTxn({
      storage: sTransient,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      inspectCurrentMeta: inspectMockMetaWithFallback,
      inspectCurrentRun: inspectMockRun,
      validatePendingMetaPayload: validateMockPendingMeta,
      validateExistingMeta: isValidMockMetaRaw,
    });
    expect(rTrans1.status).toBe('rolled_back_stale');
    expect(rTrans1.reason).toBe('roll_forward_write_failed');
    expect(rTrans1.runCleared).toBe(false);
    expect(rTrans1.txnCleared).toBe(false);
    expect(sTransient.store.get(TEST_RUN_KEY)).toBe(runRaw);
    expect(sTransient.store.get(SETTLEMENT_TXN_STORAGE_KEY)).toBe(fullTxn);

    // Boot #2: transient `metaKey` fault clears -> rolls forward using preserved `pendingMetaPayload`!
    sTransient.failSetKeys.delete(TEST_META_KEY);
    const rTrans2 = recoverPendingSettlementTxn({
      storage: sTransient,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      inspectCurrentMeta: inspectMockMetaWithFallback,
      inspectCurrentRun: inspectMockRun,
      validatePendingMetaPayload: validateMockPendingMeta,
      validateExistingMeta: isValidMockMetaRaw,
    });
    expect(rTrans2.status).toBe('rolled_forward');
    expect(rTrans2.metaWritten).toBe(true);
    expect(rTrans2.runCleared).toBe(true);
    expect(rTrans2.txnCleared).toBe(true);
    expect(sTransient.store.get(TEST_META_KEY)).toBe(m1.json);
    expect(sTransient.store.has(TEST_RUN_KEY)).toBe(false);
    expect(sTransient.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(false);
  });

  it('[P1-3] removeSlotWithBackup preserves primary when .bak removal fails, and neither settlement nor recovery ever deletes txnKey while run/run.bak cleanup failed', () => {
    const runBakKey = getBackupStorageKey(TEST_RUN_KEY);
    const runRaw = makeMockRunJson('runhash-p1-3', 'explore', 5);
    const runBakRaw = makeMockRunJson('runhash-p1-3-older', 'explore', 4);

    // 1. `removeSlotWithBackup` default mode (`onlyRemoveBackupIfPresent: true`)
    const sRem1 = new FaultyStorage();
    sRem1.store.set(TEST_RUN_KEY, runRaw);
    sRem1.store.set(runBakKey, runBakRaw);
    sRem1.failRemoveKeys.add(runBakKey);
    expect(removeSlotWithBackup(sRem1, TEST_RUN_KEY)).toEqual({
      primaryRemoved: false,
      backupRemoved: false,
    });
    expect(sRem1.store.get(TEST_RUN_KEY)).toBe(runRaw); // primary NOT deleted while `.bak` remains!
    expect(sRem1.store.get(runBakKey)).toBe(runBakRaw);

    // 2. `removeSlotWithBackup` unconditional mode (`onlyRemoveBackupIfPresent: false`)
    const sRem2 = new FaultyStorage();
    sRem2.store.set(TEST_RUN_KEY, runRaw);
    sRem2.store.set(runBakKey, runBakRaw);
    sRem2.failRemoveKeys.add(runBakKey);
    expect(
      removeSlotWithBackup(sRem2, TEST_RUN_KEY, { onlyRemoveBackupIfPresent: false }),
    ).toEqual({
      primaryRemoved: false,
      backupRemoved: false,
    });
    expect(sRem2.store.get(TEST_RUN_KEY)).toBe(runRaw);

    const m0 = makeMockMetaJson(1, 0, 2);
    const m1 = makeMockMetaJson(2, 1, 5);
    const m2 = makeMockMetaJson(3, 2, 5);
    const txnId = computeSettlementFingerprint({
      runStateHash: 'runhash-p1-3',
      seed: 103,
      floor: 5,
      phase: 'victory',
      tick: 75,
      metaHashAfter: m1.hash,
    });

    // 3. `executeTransactionalSettlement` Step 4 fails to remove `runKey` -> MUST keep `txnKey`!
    const sExecRunFail = new FaultyStorage();
    sExecRunFail.store.set(TEST_META_KEY, m0.json);
    sExecRunFail.store.set(TEST_RUN_KEY, runRaw);
    sExecRunFail.failRemoveKeys.add(TEST_RUN_KEY);

    const rExecRunFail = executeTransactionalSettlement({
      storage: sExecRunFail,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      txnId,
      runStateHash: 'runhash-p1-3',
      metaHashBefore: m0.hash,
      metaHashAfter: m1.hash,
      metaPayload: m1.json,
      createdAt: 1796300000003,
      validateExistingMeta: isValidMockMetaRaw,
      validateNextMeta: isValidMockMetaRaw,
    });
    expect(rExecRunFail.ok).toBe(true);
    expect(rExecRunFail.metaWritten).toBe(true);
    expect(rExecRunFail.runCleared).toBe(false);
    expect(rExecRunFail.txnCleared).toBe(false);
    expect(sExecRunFail.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(true);
    expect(sExecRunFail.store.get(TEST_RUN_KEY)).toBe(runRaw);

    // Recovery Case A: `removeItem(runKey)` still fails -> MUST STILL keep `txnKey`!
    const rCaseAFail = recoverPendingSettlementTxn({
      storage: sExecRunFail,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      inspectCurrentMeta: inspectMockMetaWithFallback,
      inspectCurrentRun: inspectMockRun,
    });
    expect(rCaseAFail.status).toBe('completed_cleanup');
    expect(rCaseAFail.runCleared).toBe(false);
    expect(rCaseAFail.txnCleared).toBe(false);
    expect(sExecRunFail.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(true);

    // Once `removeItem(runKey)` succeeds, Case A finishes cleanup and deletes `txnKey`!
    sExecRunFail.failRemoveKeys.delete(TEST_RUN_KEY);
    const rCaseAOk = recoverPendingSettlementTxn({
      storage: sExecRunFail,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      inspectCurrentMeta: inspectMockMetaWithFallback,
      inspectCurrentRun: inspectMockRun,
    });
    expect(rCaseAOk.status).toBe('completed_cleanup');
    expect(rCaseAOk.runCleared).toBe(true);
    expect(rCaseAOk.txnCleared).toBe(true);
    expect(sExecRunFail.store.has(TEST_RUN_KEY)).toBe(false);
    expect(sExecRunFail.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(false);

    // 4. Recovery Case B (`meta_advanced`): `runKey.bak` removal fails -> MUST preserve `txnKey`!
    const sCaseB = new FaultyStorage();
    sCaseB.store.set(TEST_META_KEY, m2.json);
    sCaseB.store.set(runBakKey, runBakRaw); // Orphaned run.bak with primary absent
    sCaseB.store.set(
      SETTLEMENT_TXN_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: 1,
        txnId,
        runStateHash: 'runhash-p1-3',
        metaHashBefore: m0.hash,
        metaHashAfter: m1.hash,
        phase: 'meta_committed',
        createdAt: 1796300000004,
      }),
    );
    sCaseB.failRemoveKeys.add(runBakKey);
    const rCaseBFail = recoverPendingSettlementTxn({
      storage: sCaseB,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      inspectCurrentMeta: inspectMockMetaWithFallback,
      inspectCurrentRun: inspectMockRun,
    });
    expect(rCaseBFail.status).toBe('completed_cleanup');
    expect(rCaseBFail.txnCleared).toBe(false);
    expect(sCaseB.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(true);

    // 5. Recovery Case C (roll-forward succeeds, but `runKey` removal fails):
    // MUST transition `txnKey` to compact `meta_committed` instead of deleting it!
    const sCaseC = new FaultyStorage();
    sCaseC.store.set(TEST_META_KEY, m0.json);
    sCaseC.store.set(TEST_RUN_KEY, runRaw);
    sCaseC.store.set(
      SETTLEMENT_TXN_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: 1,
        txnId,
        runStateHash: 'runhash-p1-3',
        metaHashBefore: m0.hash,
        metaHashAfter: m1.hash,
        phase: 'prepared',
        createdAt: 1796300000005,
        pendingMetaPayload: m1.json,
      }),
    );
    sCaseC.failRemoveKeys.add(TEST_RUN_KEY);

    const rCaseC1 = recoverPendingSettlementTxn({
      storage: sCaseC,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      inspectCurrentMeta: inspectMockMetaWithFallback,
      inspectCurrentRun: inspectMockRun,
      validatePendingMetaPayload: validateMockPendingMeta,
      validateExistingMeta: isValidMockMetaRaw,
    });
    expect(rCaseC1.status).toBe('rolled_forward');
    expect(rCaseC1.metaWritten).toBe(true);
    expect(rCaseC1.runCleared).toBe(false);
    expect(rCaseC1.txnCleared).toBe(false);
    expect(sCaseC.store.get(TEST_META_KEY)).toBe(m1.json);
    const persistedTxnAfterC1 = parseSettlementTxn(
      sCaseC.store.get(SETTLEMENT_TXN_STORAGE_KEY) ?? null,
    );
    expect(persistedTxnAfterC1.status).toBe('ok');
    if (persistedTxnAfterC1.status === 'ok') {
      expect(persistedTxnAfterC1.record.phase).toBe('meta_committed');
      expect(persistedTxnAfterC1.record.pendingMetaPayload).toBeUndefined();
    }

    // Boot #2 once removal works: cleans up `runKey` and `txnKey` with zero double-settlement!
    sCaseC.failRemoveKeys.delete(TEST_RUN_KEY);
    const rCaseC2 = recoverPendingSettlementTxn({
      storage: sCaseC,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      inspectCurrentMeta: inspectMockMetaWithFallback,
      inspectCurrentRun: inspectMockRun,
    });
    expect(rCaseC2.status).toBe('completed_cleanup');
    expect(rCaseC2.runCleared).toBe(true);
    expect(rCaseC2.txnCleared).toBe(true);
    expect(sCaseC.store.has(TEST_RUN_KEY)).toBe(false);
    expect(sCaseC.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(false);

    // 6. `executeTransactionalSettlement` with `clearedRunEarlyForQuota === true` while `runKey.bak`
    // removal failed -> MUST preserve compact `meta_committed` `txnKey` so next boot removes `runKey.bak`!
    const mBig = makeMockMetaJson(2, 1, 5, 'M'.repeat(220));
    const runLarge = makeMockRunJson('runhash-p1-3-early', 'explore', 5, 'L'.repeat(500));
    const sEarlyBakFail = new FaultyStorage();
    sEarlyBakFail.store.set(TEST_META_KEY, m0.json);
    sEarlyBakFail.store.set(TEST_RUN_KEY, runLarge);
    sEarlyBakFail.store.set(runBakKey, runBakRaw);
    sEarlyBakFail.failRemoveKeys.add(runBakKey);
    // Budget fits `m0 + runLarge + runBakRaw`, fits `mBig + runBakRaw + compactTxn`, NOT `mBig + runLarge + runBakRaw`
    sEarlyBakFail.maxBytes =
      TEST_META_KEY.length +
      m0.json.length +
      TEST_RUN_KEY.length +
      runLarge.length +
      runBakKey.length +
      runBakRaw.length;

    const rEarly = executeTransactionalSettlement({
      storage: sEarlyBakFail,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      txnId,
      runStateHash: 'runhash-p1-3-early',
      metaHashBefore: m0.hash,
      metaHashAfter: mBig.hash,
      metaPayload: mBig.json,
      createdAt: 1796300000006,
      validateExistingMeta: isValidMockMetaRaw,
      validateNextMeta: isValidMockMetaRaw,
    });
    expect(rEarly.ok).toBe(true);
    expect(rEarly.clearedRunEarlyForQuota).toBe(true);
    expect(rEarly.txnCleared).toBe(false);
    expect(sEarlyBakFail.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(true);
    expect(sEarlyBakFail.store.has(runBakKey)).toBe(true);
  });

  it('[P1-4] atomicWriteWithShadowBackup defaults validateExistingPrimary to strict JSON object validation (never rotates torn primary over valid .bak or reclaims valid .bak)', () => {
    const bakKey = getBackupStorageKey(TEST_META_KEY);
    const v1 = makeMockMetaJson(1, 0, 2).json;
    const v3 = makeMockMetaJson(3, 2, 5).json;

    // 1. Torn primary + valid `.bak`, `validateExistingPrimary` OMITTED -> writing v3 MUST NOT clobber `.bak`!
    const s1 = new FaultyStorage();
    s1.store.set(TEST_META_KEY, '{"schemaVersion":2,"torn');
    s1.store.set(bakKey, v1);

    const w1 = atomicWriteWithShadowBackup({
      storage: s1,
      primaryKey: TEST_META_KEY,
      nextPayload: v3,
    });
    expect(w1).toEqual({ ok: true, rotatedBackup: false });
    expect(s1.store.get(TEST_META_KEY)).toBe(v3);
    expect(s1.store.get(bakKey)).toBe(v1);

    // 2. Torn primary + valid `.bak`, `validateExistingPrimary` OMITTED, primary write hits quota ->
    // MUST NOT reclaim/delete valid `.bak`!
    const s2 = new FaultyStorage();
    s2.store.set(TEST_META_KEY, '{"schemaVersion":2,"torn');
    s2.store.set(bakKey, v1);
    s2.failAllSets = true;

    const w2 = atomicWriteWithShadowBackup({
      storage: s2,
      primaryKey: TEST_META_KEY,
      nextPayload: v3,
      reclaimBackupOnQuota: true,
    });
    expect(w2).toEqual({
      ok: false,
      reason: 'quota_or_write_error',
      preservedExistingPrimary: false,
    });
    expect(s2.store.get(bakKey)).toBe(v1);

    // 3. Empty primary + corrupt `.bak` garbage, `validateExistingPrimary` OMITTED -> safely reclaims garbage `.bak`!
    const s3 = new FaultyStorage();
    s3.store.set(bakKey, '{garbage_not_json');
    s3.maxBytes = TEST_META_KEY.length + v3.length;

    const w3 = atomicWriteWithShadowBackup({
      storage: s3,
      primaryKey: TEST_META_KEY,
      nextPayload: v3,
      reclaimBackupOnQuota: true,
    });
    expect(w3).toEqual({
      ok: true,
      rotatedBackup: false,
      reclaimedBackupOnQuota: true,
    });
    expect(s3.store.get(TEST_META_KEY)).toBe(v3);
    expect(s3.store.has(bakKey)).toBe(false);
  });

  it('[P1-5] Stage 2d strictly honors allowRunEvictionOnQuota: false AND restores runKey under reclaimBackupOnQuota: false impossible budgets', () => {
    const m0 = makeMockMetaJson(1, 0, 2, 'A'.repeat(120));
    const m1 = makeMockMetaJson(2, 1, 5, 'B'.repeat(240));
    const mHuge = makeMockMetaJson(2, 1, 5, 'H'.repeat(2000));
    const runHash = 'runhash-p1-5';
    const runRaw = makeMockRunJson(runHash, 'explore', 5, 'R'.repeat(600));
    const txnId = computeSettlementFingerprint({
      runStateHash: runHash,
      seed: 105,
      floor: 5,
      phase: 'victory',
      tick: 85,
      metaHashAfter: m1.hash,
    });

    // Case A: `allowRunEvictionOnQuota: false` with `embedPendingMetaPayload: true` (txnWritten & txnEmbeddedPayload = true):
    // `metaKey` fails write -> Stage 2d MUST NOT evict `runKey`!
    const sNoEvict = new FaultyStorage();
    sNoEvict.store.set(TEST_META_KEY, m0.json);
    sNoEvict.store.set(TEST_RUN_KEY, runRaw);
    sNoEvict.failSetKeys.add(TEST_META_KEY);

    const rNoEvict = executeTransactionalSettlement({
      storage: sNoEvict,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      txnId,
      runStateHash: runHash,
      metaHashBefore: m0.hash,
      metaHashAfter: m1.hash,
      metaPayload: m1.json,
      createdAt: 1796300000010,
      validateExistingMeta: isValidMockMetaRaw,
      validateNextMeta: isValidMockMetaRaw,
      embedPendingMetaPayload: true,
      allowRunEvictionOnQuota: false,
    });
    expect(rNoEvict.ok).toBe(false);
    expect(rNoEvict.runCleared).toBe(false);
    expect(sNoEvict.store.get(TEST_RUN_KEY)).toBe(runRaw);
    expect(sNoEvict.ops.some((op) => op.op === 'remove' && op.key === TEST_RUN_KEY)).toBe(false);

    // Case A2: `allowRunEvictionOnQuota: false` when `txnEmbeddedPayload` REMAINS `true` entering Stage 2d
    // (Stage 2b shrink & remove of `txnKey` both fail so `txnEmbeddedPayload === true` at Stage 2d!)
    const sNoEvictEmbedded = new FaultyStorage();
    sNoEvictEmbedded.store.set(TEST_META_KEY, m0.json);
    sNoEvictEmbedded.store.set(TEST_RUN_KEY, runRaw);
    sNoEvictEmbedded.failSetKeys.add(TEST_META_KEY);
    // Call 1 = Step 1 write full `txn` (succeeds); Call 2 = rotate `m0 -> meta.bak`;
    // Call 3 = primary meta (fails); Call 4 = quota-reclaim retry primary meta (fails);
    // Call 5 = Stage 2b shrink `txn` -> fail it so `txnEmbeddedPayload` remains `true` entering Stage 2d!
    sNoEvictEmbedded.failSetOnCall.add(5);
    sNoEvictEmbedded.failRemoveKeys.add(SETTLEMENT_TXN_STORAGE_KEY);

    const rNoEvictEmbedded = executeTransactionalSettlement({
      storage: sNoEvictEmbedded,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      txnId,
      runStateHash: runHash,
      metaHashBefore: m0.hash,
      metaHashAfter: m1.hash,
      metaPayload: m1.json,
      createdAt: 1796300000010,
      validateExistingMeta: isValidMockMetaRaw,
      validateNextMeta: isValidMockMetaRaw,
      embedPendingMetaPayload: true,
      allowRunEvictionOnQuota: false,
    });
    expect(rNoEvictEmbedded.ok).toBe(false);
    expect(rNoEvictEmbedded.txnEmbeddedPayload).toBe(true);
    expect(rNoEvictEmbedded.runCleared).toBe(false);
    expect(sNoEvictEmbedded.store.get(TEST_RUN_KEY)).toBe(runRaw);
    expect(
      sNoEvictEmbedded.ops.some((op) => op.op === 'remove' && op.key === TEST_RUN_KEY),
    ).toBe(false);

    // Case B: `reclaimBackupOnQuota: false` + impossible budget (`mHuge > maxBytes`) where Stage 2d
    // evicts `runKey`, writes a brand-new `metaKey.bak = m0`, then fails writing `mHuge`:
    // MUST remove the newly-created `metaKey.bak` so restoring `runKey` SUCCEEDS (`runCleared: false`)!
    const sReclaimFalse = new FaultyStorage();
    sReclaimFalse.store.set(TEST_META_KEY, m0.json);
    sReclaimFalse.store.set(TEST_RUN_KEY, runRaw);
    // Exact budget = `m0 + runRaw + 20`: fits `m0 + m0.bak` after removing `runRaw`,
    // does NOT fit `m0 + m0.bak + runRaw`, and does NOT fit `mHuge`!
    sReclaimFalse.maxBytes =
      TEST_META_KEY.length + m0.json.length + TEST_RUN_KEY.length + runRaw.length + 20;

    const rReclaimFalse = executeTransactionalSettlement({
      storage: sReclaimFalse,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      txnId,
      runStateHash: runHash,
      metaHashBefore: m0.hash,
      metaHashAfter: mHuge.hash,
      metaPayload: mHuge.json,
      createdAt: 1796300000011,
      validateExistingMeta: isValidMockMetaRaw,
      validateNextMeta: isValidMockMetaRaw,
      reclaimBackupOnQuota: false,
    });
    expect(rReclaimFalse.ok).toBe(false);
    expect(rReclaimFalse.runCleared).toBe(false);
    expect(sReclaimFalse.store.get(TEST_META_KEY)).toBe(m0.json);
    expect(sReclaimFalse.store.get(TEST_RUN_KEY)).toBe(runRaw);
    expect(sReclaimFalse.store.has(getBackupStorageKey(TEST_META_KEY))).toBe(false);

    // Case B2 (R2 P1-1): Pre-existing smaller `metaKey.bak = v0` (~100B) alongside larger
    // `metaKey = v1` (~500B) and `runKey = runRaw` (~600B) with `reclaimBackupOnQuota: false`
    // and impossible `v2Huge`: Stage 2d overwrites `metaKey.bak` with larger `v1` (+400B bloat),
    // blocking `runKey` restore -> MUST restore `metaKey.bak` back to `v0` so `runKey` restores!
    const v0Small = makeMockMetaJson(1, 0, 1);
    const v1Large = makeMockMetaJson(2, 1, 3, 'V'.repeat(400));
    const v2Huge = makeMockMetaJson(3, 2, 5, 'H'.repeat(2500));
    const metaBakKey = getBackupStorageKey(TEST_META_KEY);
    const sBloatBak = new FaultyStorage();
    sBloatBak.store.set(TEST_META_KEY, v1Large.json);
    sBloatBak.store.set(metaBakKey, v0Small.json);
    sBloatBak.store.set(TEST_RUN_KEY, runRaw);
    // Exact budget fits `v1Large + v0Small + runRaw + 20`:
    // fits `v1Large + v1Large.bak` after evicting `runRaw`, does NOT fit `v1Large + v1Large.bak + runRaw`,
    // and does NOT fit `v2Huge`!
    sBloatBak.maxBytes =
      TEST_META_KEY.length +
      v1Large.json.length +
      metaBakKey.length +
      v0Small.json.length +
      TEST_RUN_KEY.length +
      runRaw.length +
      20;
    expect(
      TEST_META_KEY.length +
        v1Large.json.length +
        metaBakKey.length +
        v1Large.json.length +
        TEST_RUN_KEY.length +
        runRaw.length,
    ).toBeGreaterThan(sBloatBak.maxBytes);

    const rBloatBak = executeTransactionalSettlement({
      storage: sBloatBak,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      txnId,
      runStateHash: runHash,
      metaHashBefore: v1Large.hash,
      metaHashAfter: v2Huge.hash,
      metaPayload: v2Huge.json,
      createdAt: 1796300000013,
      validateExistingMeta: isValidMockMetaRaw,
      validateNextMeta: isValidMockMetaRaw,
      reclaimBackupOnQuota: false,
    });
    expect(rBloatBak.ok).toBe(false);
    expect(rBloatBak.runCleared).toBe(false);
    expect(sBloatBak.store.get(TEST_META_KEY)).toBe(v1Large.json);
    expect(sBloatBak.store.get(metaBakKey)).toBe(v0Small.json);
    expect(sBloatBak.store.get(TEST_RUN_KEY)).toBe(runRaw);

    // Case C: If restoring `runKey` truly fails, `executeTransactionalSettlement` reports `runCleared: true`!
    const sRestoreLost = new FaultyStorage();
    sRestoreLost.store.set(TEST_META_KEY, m0.json);
    sRestoreLost.store.set(TEST_RUN_KEY, runRaw);
    sRestoreLost.failSetKeys.add(TEST_META_KEY);
    sRestoreLost.failSetKeys.add(TEST_RUN_KEY);

    const rRestoreLost = executeTransactionalSettlement({
      storage: sRestoreLost,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      txnId,
      runStateHash: runHash,
      metaHashBefore: m0.hash,
      metaHashAfter: m1.hash,
      metaPayload: m1.json,
      createdAt: 1796300000012,
      validateExistingMeta: isValidMockMetaRaw,
      validateNextMeta: isValidMockMetaRaw,
    });
    expect(rRestoreLost.ok).toBe(false);
    expect(rRestoreLost.runCleared).toBe(true);
    expect(sRestoreLost.store.has(TEST_RUN_KEY)).toBe(false);
  });

  it('[P2-1 & P2-2] rejects oversized whitespace bombs, prototype-polluted pendingMetaPayload, whitespace/colliding 5-keys, and normalizes non-finite fingerprint numbers', () => {
    const m0 = makeMockMetaJson(1, 0, 2);
    const txnId = computeSettlementFingerprint({
      runStateHash: 'runhash-p2',
      seed: Number.NaN,
      floor: Number.POSITIVE_INFINITY,
      phase: 'victory',
      tick: Number.NEGATIVE_INFINITY,
      metaHashAfter: m0.hash,
    });
    const txnIdZero = computeSettlementFingerprint({
      runStateHash: 'runhash-p2',
      seed: 0,
      floor: 0,
      phase: 'victory',
      tick: 0,
      metaHashAfter: m0.hash,
    });
    expect(txnId).toBe(txnIdZero);

    // 1. Oversized whitespace bomb in `parseSettlementTxn` & `recoverPendingSettlementTxn`
    const giantWhitespace = ' '.repeat(MAX_SETTLEMENT_TXN_CHARS + 1);
    expect(parseSettlementTxn(giantWhitespace)).toEqual({
      status: 'corrupted',
      reason: 'oversized_payload',
    });

    const sBomb = new FaultyStorage();
    sBomb.store.set(TEST_META_KEY, m0.json);
    sBomb.store.set(SETTLEMENT_TXN_STORAGE_KEY, giantWhitespace);
    const rBomb = recoverPendingSettlementTxn({
      storage: sBomb,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      inspectCurrentMeta: inspectMockMetaWithFallback,
      inspectCurrentRun: inspectMockRun,
    });
    expect(rBomb).toEqual({
      status: 'corrupted_cleared',
      metaWritten: false,
      runCleared: false,
      txnCleared: true,
      reason: 'oversized_payload',
    });
    expect(sBomb.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(false);

    // Oversized whitespace `metaPayload` rejected before `.trim()` with 0 storage mutations
    const giantMetaWhitespace = ' '.repeat(MAX_PENDING_META_PAYLOAD_CHARS + 1);
    const rGiantMeta = executeTransactionalSettlement({
      storage: sBomb,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      txnId,
      runStateHash: 'runhash-p2',
      metaHashBefore: m0.hash,
      metaHashAfter: m0.hash,
      metaPayload: giantMetaWhitespace,
      createdAt: 1000,
    });
    expect(rGiantMeta.ok).toBe(false);
    expect(rGiantMeta.reason).toBe('invalid_meta_payload');

    // 2. Prototype-polluted & malformed `pendingMetaPayload` rejected directly by `parseSettlementTxn`
    const pollutedPendingTxn = JSON.stringify({
      schemaVersion: 1,
      txnId,
      runStateHash: 'runhash-p2',
      metaHashBefore: null,
      metaHashAfter: m0.hash,
      phase: 'prepared',
      createdAt: 1000,
      pendingMetaPayload: '{"__proto__":{"polluted":true},"schemaVersion":2}',
    });
    expect(parseSettlementTxn(pollutedPendingTxn)).toEqual({
      status: 'corrupted',
      reason: 'invalid_txn_fields',
    });
    const nonJsonPendingTxn = JSON.stringify({
      schemaVersion: 1,
      txnId,
      runStateHash: 'runhash-p2',
      metaHashBefore: null,
      metaHashAfter: m0.hash,
      phase: 'prepared',
      createdAt: 1000,
      pendingMetaPayload: '{not-valid-json',
    });
    expect(parseSettlementTxn(nonJsonPendingTxn)).toEqual({
      status: 'corrupted',
      reason: 'invalid_txn_fields',
    });

    // 3. Whitespace-only keys & colliding 5-key sets (`{ meta, meta.bak, run, run.bak, txn }`)
    const sCollision = new FaultyStorage();
    const collidingSets: ReadonlyArray<{
      readonly metaKey: string;
      readonly runKey: string;
      readonly txnKey: string;
    }> = [
      { metaKey: '   ', runKey: TEST_RUN_KEY, txnKey: SETTLEMENT_TXN_STORAGE_KEY },
      { metaKey: TEST_META_KEY, runKey: '\t\n', txnKey: SETTLEMENT_TXN_STORAGE_KEY },
      { metaKey: TEST_META_KEY, runKey: TEST_RUN_KEY, txnKey: '   ' },
      { metaKey: TEST_META_KEY, runKey: TEST_RUN_KEY, txnKey: getBackupStorageKey(TEST_META_KEY) },
      { metaKey: TEST_META_KEY, runKey: TEST_RUN_KEY, txnKey: getBackupStorageKey(TEST_RUN_KEY) },
      { metaKey: TEST_META_KEY, runKey: getBackupStorageKey(TEST_META_KEY), txnKey: SETTLEMENT_TXN_STORAGE_KEY },
      { metaKey: getBackupStorageKey(TEST_RUN_KEY), runKey: TEST_RUN_KEY, txnKey: SETTLEMENT_TXN_STORAGE_KEY },
    ];
    for (const keys of collidingSets) {
      const resExec = executeTransactionalSettlement({
        storage: sCollision,
        metaKey: keys.metaKey,
        runKey: keys.runKey,
        txnKey: keys.txnKey,
        txnId,
        runStateHash: 'runhash-p2',
        metaHashBefore: null,
        metaHashAfter: m0.hash,
        metaPayload: m0.json,
        createdAt: 1000,
      });
      expect(resExec.ok).toBe(false);
      expect(resExec.reason).toBe('invalid_txn_input');

      const resRec = recoverPendingSettlementTxn({
        storage: sCollision,
        metaKey: keys.metaKey,
        runKey: keys.runKey,
        txnKey: keys.txnKey,
        inspectCurrentMeta: inspectMockMetaWithFallback,
        inspectCurrentRun: inspectMockRun,
      });
      expect(resRec.status).toBe('none');
      expect(resRec.reason).toBe('invalid_keys');
    }
    expect(sCollision.setCalls).toBe(0);
    expect(sCollision.removeCalls).toBe(0);

    // Whitespace-only primaryKey also rejected by `atomicWriteWithShadowBackup` & `removeSlotWithBackup`
    expect(
      atomicWriteWithShadowBackup({
        storage: sCollision,
        primaryKey: '   ',
        nextPayload: m0.json,
      }),
    ).toEqual({
      ok: false,
      reason: 'unavailable',
      preservedExistingPrimary: false,
    });
    expect(removeSlotWithBackup(sCollision, '   ')).toEqual({
      primaryRemoved: false,
      backupRemoved: false,
    });
  });

  it('[R2 P1-2] safeInspectRun fails closed on exception during Case A and Case B recovery, preserving runKey, runKey.bak, and txnKey untouched', () => {
    const m0 = makeMockMetaJson(1, 0, 2);
    const m1 = makeMockMetaJson(2, 1, 5);
    const m2 = makeMockMetaJson(3, 2, 5);
    const runRaw = makeMockRunJson('runhash-r2-p1-2', 'explore', 5);
    const runBakKey = getBackupStorageKey(TEST_RUN_KEY);
    const runBakRaw = makeMockRunJson('runhash-r2-p1-2-older', 'explore', 4);
    const txnId = computeSettlementFingerprint({
      runStateHash: 'runhash-r2-p1-2',
      seed: 202,
      floor: 5,
      phase: 'victory',
      tick: 90,
      metaHashAfter: m1.hash,
    });
    const committedTxn = JSON.stringify({
      schemaVersion: 1,
      txnId,
      runStateHash: 'runhash-r2-p1-2',
      metaHashBefore: m0.hash,
      metaHashAfter: m1.hash,
      phase: 'meta_committed',
      createdAt: 1796400000001,
    });
    const throwingRunInspector = (): RunInspection => {
      throw new Error('Simulated inspectCurrentRun exception');
    };

    // Case A (`meta === metaHashAfter`): throwing `inspectCurrentRun` MUST NOT delete `runKey`, `runKey.bak`, or `txnKey`!
    const sCaseA = new FaultyStorage();
    sCaseA.store.set(TEST_META_KEY, m1.json);
    sCaseA.store.set(TEST_RUN_KEY, runRaw);
    sCaseA.store.set(runBakKey, runBakRaw);
    sCaseA.store.set(SETTLEMENT_TXN_STORAGE_KEY, committedTxn);

    const rCaseA = recoverPendingSettlementTxn({
      storage: sCaseA,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      inspectCurrentMeta: inspectMockMetaWithFallback,
      inspectCurrentRun: throwingRunInspector,
    });
    expect(rCaseA).toEqual({
      status: 'completed_cleanup',
      txnId,
      metaWritten: false,
      runCleared: false,
      txnCleared: false,
      reason: 'run_cleanup_failed',
    });
    expect(sCaseA.store.get(TEST_RUN_KEY)).toBe(runRaw);
    expect(sCaseA.store.get(runBakKey)).toBe(runBakRaw);
    expect(sCaseA.store.get(SETTLEMENT_TXN_STORAGE_KEY)).toBe(committedTxn);

    // Case B (`meta_committed` & `meta` advanced to `m2`): throwing `inspectCurrentRun` MUST NOT delete `runKey`, `runKey.bak`, or `txnKey`!
    const sCaseB = new FaultyStorage();
    sCaseB.store.set(TEST_META_KEY, m2.json);
    sCaseB.store.set(TEST_RUN_KEY, runRaw);
    sCaseB.store.set(runBakKey, runBakRaw);
    sCaseB.store.set(SETTLEMENT_TXN_STORAGE_KEY, committedTxn);

    const rCaseB = recoverPendingSettlementTxn({
      storage: sCaseB,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      inspectCurrentMeta: inspectMockMetaWithFallback,
      inspectCurrentRun: throwingRunInspector,
    });
    expect(rCaseB).toEqual({
      status: 'completed_cleanup',
      txnId,
      metaWritten: false,
      runCleared: false,
      txnCleared: false,
      reason: 'run_cleanup_failed',
    });
    expect(sCaseB.store.get(TEST_RUN_KEY)).toBe(runRaw);
    expect(sCaseB.store.get(runBakKey)).toBe(runBakRaw);
    expect(sCaseB.store.get(SETTLEMENT_TXN_STORAGE_KEY)).toBe(committedTxn);
  });

  it('[R2 P2-1] Case A transitions prepared txn to compact meta_committed when run cleanup fails, so Case B still cleans up runKey even if meta advances before boot #2', () => {
    const m0 = makeMockMetaJson(1, 0, 2);
    const m1 = makeMockMetaJson(2, 1, 5);
    const m2 = makeMockMetaJson(3, 2, 5);
    const runHash = 'runhash-r2-p2-1';
    const runRaw = makeMockRunJson(runHash, 'explore', 5);
    const txnId = computeSettlementFingerprint({
      runStateHash: runHash,
      seed: 203,
      floor: 5,
      phase: 'victory',
      tick: 95,
      metaHashAfter: m1.hash,
    });

    // Boot #1: `meta` already reached `m1` (`metaHashAfter`), `txn` is still `prepared` (crash right after meta write),
    // and `removeItem(runKey)` fails!
    const storage = new FaultyStorage();
    storage.store.set(TEST_META_KEY, m1.json);
    storage.store.set(TEST_RUN_KEY, runRaw);
    storage.store.set(
      SETTLEMENT_TXN_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: 1,
        txnId,
        runStateHash: runHash,
        metaHashBefore: m0.hash,
        metaHashAfter: m1.hash,
        phase: 'prepared',
        createdAt: 1796400000002,
        pendingMetaPayload: m1.json,
      }),
    );
    storage.failRemoveKeys.add(TEST_RUN_KEY);

    const r1 = recoverPendingSettlementTxn({
      storage,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      inspectCurrentMeta: inspectMockMetaWithFallback,
      inspectCurrentRun: inspectMockRun,
    });
    expect(r1).toEqual({
      status: 'completed_cleanup',
      txnId,
      metaWritten: false,
      runCleared: false,
      txnCleared: false,
      reason: 'run_cleanup_failed',
    });

    // `txnKey` MUST now be compact `meta_committed` (NOT still `prepared`)!
    const txnAfterBoot1 = parseSettlementTxn(storage.store.get(SETTLEMENT_TXN_STORAGE_KEY) ?? null);
    expect(txnAfterBoot1.status).toBe('ok');
    if (txnAfterBoot1.status === 'ok') {
      expect(txnAfterBoot1.record.phase).toBe('meta_committed');
      expect(txnAfterBoot1.record.pendingMetaPayload).toBeUndefined();
    }

    // Before Boot #2: META advances independently to `m2` (e.g., hub selection / backup edit), and removal recovers!
    storage.store.set(TEST_META_KEY, m2.json);
    storage.failRemoveKeys.delete(TEST_RUN_KEY);

    const r2 = recoverPendingSettlementTxn({
      storage,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      inspectCurrentMeta: inspectMockMetaWithFallback,
      inspectCurrentRun: inspectMockRun,
    });
    expect(r2).toEqual({
      status: 'completed_cleanup',
      txnId,
      metaWritten: false,
      runCleared: true,
      txnCleared: true,
      reason: 'meta_advanced',
    });
    expect(storage.store.get(TEST_META_KEY)).toBe(m2.json);
    expect(storage.store.has(TEST_RUN_KEY)).toBe(false);
    expect(storage.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(false);
  });

  it('[Cross-Seam P1-3] rolls forward on 0-byte torn meta write (metaKey = "") even when metaHashBefore !== null and no .bak exists', () => {
    const m0 = makeMockMetaJson(1, 0, 2);
    const m1 = makeMockMetaJson(2, 1, 5);
    const runHash = 'runhash-zero-byte-torn';
    const runRaw = makeMockRunJson(runHash, 'explore', 5);
    const txnId = computeSettlementFingerprint({
      runStateHash: runHash,
      seed: 303,
      floor: 5,
      phase: 'victory',
      tick: 111,
      metaHashAfter: m1.hash,
    });

    const storage = new FaultyStorage();
    storage.store.set(TEST_META_KEY, m0.json);
    storage.store.set(TEST_RUN_KEY, runRaw);
    // `.bak` rotation fails AND primary write suffers a 0-byte torn write (`metaKey = ""`)!
    storage.failSetKeys.add(getBackupStorageKey(TEST_META_KEY));
    storage.tornWriteOnKeyOnce.set(TEST_META_KEY, 0);

    const execRes = executeTransactionalSettlement({
      storage,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      txnId,
      runStateHash: runHash,
      metaHashBefore: m0.hash,
      metaHashAfter: m1.hash,
      metaPayload: m1.json,
      createdAt: 1796500000001,
      validateExistingMeta: isValidMockMetaRaw,
      validateNextMeta: isValidMockMetaRaw,
      embedPendingMetaPayload: true,
    });

    expect(execRes.ok).toBe(false);
    expect(storage.store.get(TEST_META_KEY)).toBe('');
    expect(storage.store.has(getBackupStorageKey(TEST_META_KEY))).toBe(false);
    expect(storage.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(true);

    // Next boot: `.bak` fault cleared, `inspectCurrentMeta` returns `{ status: 'empty' }` for `""`.
    // Recovery MUST roll forward to `m1` instead of deleting `txnKey` and losing BOTH `m0` and `m1`!
    storage.failSetKeys.delete(getBackupStorageKey(TEST_META_KEY));
    const rec = recoverPendingSettlementTxn({
      storage,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      inspectCurrentMeta: inspectMockMetaWithFallback,
      inspectCurrentRun: inspectMockRun,
      validatePendingMetaPayload: validateMockPendingMeta,
      validateExistingMeta: isValidMockMetaRaw,
    });

    expect(rec).toEqual({
      status: 'rolled_forward',
      txnId,
      metaWritten: true,
      runCleared: true,
      txnCleared: true,
    });
    expect(storage.store.get(TEST_META_KEY)).toBe(m1.json);
    expect(storage.store.has(TEST_RUN_KEY)).toBe(false);
    expect(storage.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(false);
  });

  it('[Cross-Seam P1-4] fails closed WITHOUT deleting txnKey when inspectCurrentMeta throws or returns unreadable, allowing next boot to recover cleanly', () => {
    const m0 = makeMockMetaJson(1, 0, 2);
    const m1 = makeMockMetaJson(2, 1, 5);
    const runHash = 'runhash-unreadable-meta';
    const runRaw = makeMockRunJson(runHash, 'explore', 5);
    const txnId = computeSettlementFingerprint({
      runStateHash: runHash,
      seed: 304,
      floor: 5,
      phase: 'victory',
      tick: 112,
      metaHashAfter: m1.hash,
    });
    const throwingMetaInspector = (): MetaInspection => {
      throw new Error('Transient inspectCurrentMeta failure');
    };

    // Case A: Post-meta crash (`meta_committed`, meta already at m1, run still present) + throwing meta inspector
    // Deleting txnKey here would cause double-settlement on next boot!
    const committedTxn = JSON.stringify({
      schemaVersion: 1,
      txnId,
      runStateHash: runHash,
      metaHashBefore: m0.hash,
      metaHashAfter: m1.hash,
      phase: 'meta_committed',
      createdAt: 1796500000002,
    });
    const sCommitted = new FaultyStorage();
    sCommitted.store.set(TEST_META_KEY, m1.json);
    sCommitted.store.set(TEST_RUN_KEY, runRaw);
    sCommitted.store.set(SETTLEMENT_TXN_STORAGE_KEY, committedTxn);

    const rCommittedThrow = recoverPendingSettlementTxn({
      storage: sCommitted,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      inspectCurrentMeta: throwingMetaInspector,
      inspectCurrentRun: inspectMockRun,
    });
    expect(rCommittedThrow).toEqual({
      status: 'rolled_back_stale',
      txnId,
      metaWritten: false,
      runCleared: false,
      txnCleared: false,
      reason: 'meta_unreadable',
    });
    expect(sCommitted.store.get(SETTLEMENT_TXN_STORAGE_KEY)).toBe(committedTxn);
    expect(sCommitted.store.get(TEST_RUN_KEY)).toBe(runRaw);

    // Boot #2 once meta read recovers -> finishes cleanup with zero double-settlement!
    const rCommittedRetry = recoverPendingSettlementTxn({
      storage: sCommitted,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      inspectCurrentMeta: inspectMockMetaWithFallback,
      inspectCurrentRun: inspectMockRun,
    });
    expect(rCommittedRetry.status).toBe('completed_cleanup');
    expect(rCommittedRetry.runCleared).toBe(true);
    expect(rCommittedRetry.txnCleared).toBe(true);
    expect(sCommitted.store.has(TEST_RUN_KEY)).toBe(false);
    expect(sCommitted.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(false);

    // Case B: Pre-meta crash (`prepared` with `pendingMetaPayload: m1`) + explicit `{ status: 'unreadable' }`
    // Deleting txnKey here would permanently lose `pendingMetaPayload`!
    const preparedTxn = JSON.stringify({
      schemaVersion: 1,
      txnId,
      runStateHash: runHash,
      metaHashBefore: m0.hash,
      metaHashAfter: m1.hash,
      phase: 'prepared',
      createdAt: 1796500000003,
      pendingMetaPayload: m1.json,
    });
    const sPrepared = new FaultyStorage();
    sPrepared.store.set(TEST_META_KEY, m0.json);
    sPrepared.store.set(TEST_RUN_KEY, runRaw);
    sPrepared.store.set(SETTLEMENT_TXN_STORAGE_KEY, preparedTxn);

    const rPreparedUnreadable = recoverPendingSettlementTxn({
      storage: sPrepared,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      inspectCurrentMeta: () => ({ status: 'unreadable' }),
      inspectCurrentRun: inspectMockRun,
      validatePendingMetaPayload: validateMockPendingMeta,
    });
    expect(rPreparedUnreadable).toEqual({
      status: 'rolled_back_stale',
      txnId,
      metaWritten: false,
      runCleared: false,
      txnCleared: false,
      reason: 'meta_unreadable',
    });
    expect(sPrepared.store.get(SETTLEMENT_TXN_STORAGE_KEY)).toBe(preparedTxn);

    // Boot #2 once meta read recovers -> rolls forward to `m1` cleanly!
    const rPreparedRetry = recoverPendingSettlementTxn({
      storage: sPrepared,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      inspectCurrentMeta: inspectMockMetaWithFallback,
      inspectCurrentRun: inspectMockRun,
      validatePendingMetaPayload: validateMockPendingMeta,
      validateExistingMeta: isValidMockMetaRaw,
    });
    expect(rPreparedRetry.status).toBe('rolled_forward');
    expect(sPrepared.store.get(TEST_META_KEY)).toBe(m1.json);
    expect(sPrepared.store.has(TEST_RUN_KEY)).toBe(false);
    expect(sPrepared.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(false);
  });

  it('[Cross-Seam P2-2] enforces isAtomicStorageLike guard, string nextPayload validation, throwing parser/classifier catch, and size caps before .trim()', () => {
    const m0 = makeMockMetaJson(1, 0, 2);
    const txnId = computeSettlementFingerprint({
      runStateHash: 'runhash-p2-2',
      seed: 305,
      floor: 2,
      phase: 'victory',
      tick: 12,
      metaHashAfter: m0.hash,
    });

    // 1. Malformed / hostile storage objects fail closed across all 5 exported APIs
    const hostileStorage = Object.defineProperty({}, 'getItem', {
      get() {
        throw new Error('HostileStorageGetter');
      },
      enumerable: true,
    }) as unknown as AtomicStorageLike;
    const partialStorage = { getItem: () => null } as unknown as AtomicStorageLike;

    for (const badStorage of [hostileStorage, partialStorage, {} as unknown as AtomicStorageLike]) {
      expect(
        atomicWriteWithShadowBackup({
          storage: badStorage,
          primaryKey: TEST_META_KEY,
          nextPayload: m0.json,
        }),
      ).toEqual({
        ok: false,
        reason: 'unavailable',
        preservedExistingPrimary: false,
      });

      const loadRes = loadWithShadowBackupFallback({
        storage: badStorage,
        primaryKey: TEST_META_KEY,
        parseAndValidate: parseMockMeta,
        classifyResult: classifyStandardLoadResult,
        unavailableResult: { status: 'empty', reason: 'storage_unavailable' },
      });
      expect(loadRes.primaryClassification).toBe('storage_unavailable');
      expect(loadRes.result).toEqual({ status: 'empty', reason: 'storage_unavailable' });

      expect(removeSlotWithBackup(badStorage, TEST_META_KEY)).toEqual({
        primaryRemoved: false,
        backupRemoved: false,
      });

      const settleRes = executeTransactionalSettlement({
        storage: badStorage,
        metaKey: TEST_META_KEY,
        runKey: TEST_RUN_KEY,
        txnId,
        runStateHash: 'runhash-p2-2',
        metaHashBefore: null,
        metaHashAfter: m0.hash,
        metaPayload: m0.json,
        createdAt: 1000,
      });
      expect(settleRes.ok).toBe(false);
      expect(settleRes.reason).toBe('unavailable');

      const recRes = recoverPendingSettlementTxn({
        storage: badStorage,
        metaKey: TEST_META_KEY,
        runKey: TEST_RUN_KEY,
        inspectCurrentMeta: inspectMockMetaWithFallback,
        inspectCurrentRun: inspectMockRun,
      });
      expect(recRes).toEqual({ status: 'none', reason: 'storage_unavailable' });
    }

    // 2. Non-string nextPayload in atomicWriteWithShadowBackup fails closed with 0 mutations
    const sPayload = new FaultyStorage();
    sPayload.store.set(TEST_META_KEY, m0.json);
    for (const badPayload of [null, undefined, 123, { a: 1 }, []] as readonly unknown[]) {
      expect(
        atomicWriteWithShadowBackup({
          storage: sPayload,
          primaryKey: TEST_META_KEY,
          nextPayload: badPayload as string,
        }),
      ).toEqual({
        ok: false,
        reason: 'unavailable',
        preservedExistingPrimary: false,
      });
    }
    expect(sPayload.setCalls).toBe(0);
    expect(sPayload.removeCalls).toBe(0);
    expect(sPayload.store.get(TEST_META_KEY)).toBe(m0.json);

    // 3. Throwing primary parseAndValidate / classifyResult caught cleanly without falling back to `.bak`
    //    AND NEVER returns `empty/not_found` or `storage_unavailable` (R2 P1 fail-closed fix).
    const sThrow = new FaultyStorage();
    sThrow.store.set(TEST_META_KEY, m0.json);
    sThrow.store.set(getBackupStorageKey(TEST_META_KEY), m0.json);

    // 3a. Standard unavailableResult + notFoundResult -> must return corrupted/parse_error (NOT storage_unavailable or not_found!)
    const parseThrowStandardOut = loadWithShadowBackupFallback<MockLoadResult<MockMetaPayload>>({
      storage: sThrow,
      primaryKey: TEST_META_KEY,
      parseAndValidate: () => {
        throw new Error('PrimaryParseBoom');
      },
      classifyResult: classifyStandardLoadResult,
      unavailableResult: { status: 'empty', reason: 'storage_unavailable' },
      notFoundResult: { status: 'empty', reason: 'not_found' },
    });
    expect(parseThrowStandardOut.recoveredFromBackup).toBe(false);
    expect(parseThrowStandardOut.primaryClassification).toBe('non_recoverable_corruption');
    expect(parseThrowStandardOut.result).toEqual({ status: 'corrupted', reason: 'parse_error' });

    // 3b. notFoundResult only -> must return corrupted/parse_error (NOT empty/not_found!)
    const parseThrowNotFoundOnlyOut = loadWithShadowBackupFallback<MockLoadResult<MockMetaPayload>>({
      storage: sThrow,
      primaryKey: TEST_META_KEY,
      parseAndValidate: () => {
        throw new Error('PrimaryParseBoom');
      },
      classifyResult: classifyStandardLoadResult,
      notFoundResult: { status: 'empty', reason: 'not_found' },
    });
    expect(parseThrowNotFoundOnlyOut.recoveredFromBackup).toBe(false);
    expect(parseThrowNotFoundOnlyOut.primaryClassification).toBe('non_recoverable_corruption');
    expect(parseThrowNotFoundOnlyOut.result).toEqual({ status: 'corrupted', reason: 'parse_error' });

    // 3c. Omitted fallback options where parseAndValidate('') returns not_found while non-empty throws -> must return corrupted/parse_error!
    const parseThrowOmittedOut = loadWithShadowBackupFallback<MockLoadResult<MockMetaPayload>>({
      storage: sThrow,
      primaryKey: TEST_META_KEY,
      parseAndValidate: (raw: string) => {
        if (raw.length === 0) {
          return { status: 'empty', reason: 'not_found' };
        }
        throw new Error('NonEmptyParseBoom');
      },
      classifyResult: classifyStandardLoadResult,
    });
    expect(parseThrowOmittedOut.recoveredFromBackup).toBe(false);
    expect(parseThrowOmittedOut.primaryClassification).toBe('non_recoverable_corruption');
    expect(parseThrowOmittedOut.result).toEqual({ status: 'corrupted', reason: 'parse_error' });

    // 3d. Explicit parseErrorResult overrides default corrupted/parse_error cleanly
    const parseThrowCustomOut = loadWithShadowBackupFallback<MockLoadResult<MockMetaPayload>>({
      storage: sThrow,
      primaryKey: TEST_META_KEY,
      parseAndValidate: () => {
        throw new Error('CustomParseBoom');
      },
      classifyResult: classifyStandardLoadResult,
      unavailableResult: { status: 'empty', reason: 'storage_unavailable' },
      parseErrorResult: { status: 'corrupted', reason: 'custom_parse_boom' },
    });
    expect(parseThrowCustomOut.recoveredFromBackup).toBe(false);
    expect(parseThrowCustomOut.primaryClassification).toBe('non_recoverable_corruption');
    expect(parseThrowCustomOut.result).toEqual({ status: 'corrupted', reason: 'custom_parse_boom' });

    // 3e. Throwing parseAndValidate('') on missing primary without notFoundResult -> corrupted/parse_error (NOT storage_unavailable)
    const sEmptyThrow = new FaultyStorage();
    sEmptyThrow.store.set(getBackupStorageKey(TEST_META_KEY), m0.json);
    let emptyParseCalls = 0;
    const emptyThrowOut = loadWithShadowBackupFallback<MockLoadResult<MockMetaPayload>>({
      storage: sEmptyThrow,
      primaryKey: TEST_META_KEY,
      parseAndValidate: () => {
        emptyParseCalls += 1;
        throw new Error('EmptyParseBoom');
      },
      classifyResult: classifyStandardLoadResult,
      unavailableResult: { status: 'empty', reason: 'storage_unavailable' },
    });
    expect(emptyParseCalls).toBe(1);
    expect(emptyThrowOut.recoveredFromBackup).toBe(false);
    expect(emptyThrowOut.primaryClassification).toBe('non_recoverable_corruption');
    expect(emptyThrowOut.result).toEqual({ status: 'corrupted', reason: 'parse_error' });

    // 3f. [R2 P2] Malformed return shapes from inspectCurrentRun / validatePendingMetaPayload fail closed without TypeError
    const sMalformedCb = new FaultyStorage();
    const mMalBefore = makeMockMetaJson(1, 0, 2);
    const mMalNext = makeMockMetaJson(2, 1, 3);
    const rMalHash = 'deadbeefcafebabe0011223344556677';
    const rMalJson = makeMockRunJson(rMalHash, 'explore', 3);
    const rMalTxnId = computeSettlementFingerprint({
      runStateHash: rMalHash,
      seed: 99,
      floor: 3,
      phase: 'victory',
      tick: 120,
      metaHashAfter: mMalNext.hash,
    });
    sMalformedCb.store.set(TEST_META_KEY, mMalBefore.json);
    sMalformedCb.store.set(TEST_RUN_KEY, rMalJson);
    const malTxnJson = JSON.stringify({
      schemaVersion: 1,
      txnId: rMalTxnId,
      runStateHash: rMalHash,
      metaHashBefore: mMalBefore.hash,
      metaHashAfter: mMalNext.hash,
      phase: 'prepared',
      createdAt: 1799000100000,
      pendingMetaPayload: mMalNext.json,
    });
    sMalformedCb.store.set(SETTLEMENT_TXN_STORAGE_KEY, malTxnJson);
    // Malformed validatePendingMetaPayload returning null -> fails closed without throwing
    const badValidateRes = recoverPendingSettlementTxn({
      storage: sMalformedCb,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      validatePendingMetaPayload: () => null as unknown as { ok: false },
      inspectCurrentMeta: () => ({ status: 'ok', metaHash: mMalBefore.hash }),
      inspectCurrentRun: () => ({ exists: true, stateHash: rMalHash }),
    });
    expect(badValidateRes.status).toBe('corrupted_cleared');
    expect(badValidateRes.txnCleared).toBe(true);
    expect(sMalformedCb.store.get(TEST_META_KEY)).toBe(mMalBefore.json);
    // Malformed inspectCurrentRun returning null -> rolls forward meta safely, then fails closed on unreadable run preserving runKey & txnKey
    sMalformedCb.store.set(SETTLEMENT_TXN_STORAGE_KEY, malTxnJson);
    const badRunInspectRes = recoverPendingSettlementTxn({
      storage: sMalformedCb,
      metaKey: TEST_META_KEY,
      runKey: TEST_RUN_KEY,
      validatePendingMetaPayload: () => ({ ok: true, metaHash: mMalNext.hash }),
      inspectCurrentMeta: () => ({ status: 'ok', metaHash: mMalBefore.hash }),
      inspectCurrentRun: () => null as unknown as { exists: false; stateHash: null },
    });
    expect(badRunInspectRes.status).toBe('rolled_forward');
    expect(badRunInspectRes.metaWritten).toBe(true);
    expect(badRunInspectRes.runCleared).toBe(false);
    expect(badRunInspectRes.txnCleared).toBe(false);
    expect(sMalformedCb.store.get(TEST_RUN_KEY)).toBe(rMalJson);
    expect(sMalformedCb.store.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(true);

    const classifyThrowOut = loadWithShadowBackupFallback({
      storage: sThrow,
      primaryKey: TEST_META_KEY,
      parseAndValidate: parseMockMeta,
      classifyResult: () => {
        throw new Error('PrimaryClassifyBoom');
      },
    });
    expect(classifyThrowOut.recoveredFromBackup).toBe(false);
    expect(classifyThrowOut.primaryClassification).toBe('non_recoverable_corruption');
    expect(classifyThrowOut.result).toEqual(parseMockMeta(m0.json));

    // 4. Oversized whitespace payload in primary MUST be rejected by size cap before `.trim()` and NEVER fall back to `.bak`
    const sBigSpace = new FaultyStorage();
    const oversizedSpaces = ' '.repeat(1024 * 1024 + 1);
    sBigSpace.store.set(TEST_META_KEY, oversizedSpaces);
    sBigSpace.store.set(getBackupStorageKey(TEST_META_KEY), m0.json);
    let parserCalledOnOversized = false;
    const bigSpaceOut = loadWithShadowBackupFallback({
      storage: sBigSpace,
      primaryKey: TEST_META_KEY,
      parseAndValidate: (raw: string) => {
        parserCalledOnOversized = true;
        return parseMockMeta(raw);
      },
      classifyResult: classifyStandardLoadResult,
      notFoundResult: { status: 'empty', reason: 'not_found' },
    });
    expect(parserCalledOnOversized).toBe(false);
    expect(bigSpaceOut.recoveredFromBackup).toBe(false);
    expect(bigSpaceOut.primaryClassification).toBe('non_recoverable_corruption');
    expect(bigSpaceOut.result).toEqual({ status: 'corrupted', reason: 'oversized_payload' });

    // Oversized whitespace within 1MB but exceeding caller's 256KB meta cap MUST NOT bypass `parseAndValidate` via `notFoundResult`!
    const sMetaCapSpace = new FaultyStorage();
    const metaOversizedSpaces = ' '.repeat(MAX_PENDING_META_PAYLOAD_CHARS + 1);
    sMetaCapSpace.store.set(TEST_META_KEY, metaOversizedSpaces);
    sMetaCapSpace.store.set(getBackupStorageKey(TEST_META_KEY), m0.json);
    const metaCapOut = loadWithShadowBackupFallback({
      storage: sMetaCapSpace,
      primaryKey: TEST_META_KEY,
      parseAndValidate: (raw: string): MockLoadResult<MockMetaPayload> => {
        if (raw.length > MAX_PENDING_META_PAYLOAD_CHARS) {
          return { status: 'corrupted', reason: 'oversized_payload' };
        }
        return parseMockMeta(raw);
      },
      classifyResult: classifyStandardLoadResult,
      notFoundResult: { status: 'empty', reason: 'not_found' },
    });
    expect(metaCapOut.recoveredFromBackup).toBe(false);
    expect(metaCapOut.primaryClassification).toBe('non_recoverable_corruption');
    expect(metaCapOut.result).toEqual({ status: 'corrupted', reason: 'oversized_payload' });
  });
});

// ===========================================================================
// 7. Static Architecture, Acyclic DAG, Browser-Safety & Originality Redlines
// ===========================================================================

describe('Stage 2 Atomic Storage — Static Architecture & Originality Redline Guards', () => {
  const atomicSource = readFileSync(
    resolve(import.meta.dirname, '..', 'src/save/atomicStorage.ts'),
    'utf8',
  );

  it('obeys strict leaf-module acyclic DAG and zero Node-only / non-deterministic APIs', () => {
    // Zero import/export-from statements (pure self-contained leaf)
    expect(atomicSource).not.toMatch(/\bimport\s+[\s\S]*?\bfrom\b/);
    expect(atomicSource).not.toMatch(/\brequire\s*\(/);
    expect(atomicSource).not.toMatch(/node:/);
    expect(atomicSource).not.toMatch(/\bBuffer\b/);
    expect(atomicSource).not.toMatch(/\bprocess\./);
    expect(atomicSource).not.toMatch(/\bMath\.random\b/);
    expect(atomicSource).not.toMatch(/\blocaleCompare\b/);
  });

  it('contains zero originality-redline terms in atomicStorage.ts and tests/save-atomic-crash-recovery.test.ts', () => {
    const fromCodes = (codes: readonly number[]): string => String.fromCharCode(...codes);
    const forbiddenTerms: readonly string[] = [
      // Encoded English terms
      fromCodes([112, 111, 107, 101, 109, 111, 110]),
      fromCodes([112, 111, 107, 233, 109, 111, 110]),
      fromCodes([112, 111, 107, 101]),
      fromCodes([112, 111, 99, 107, 101, 116, 32, 109, 111, 110, 115, 116, 101, 114]),
      // Encoded CJK terms
      fromCodes([31934, 28789, 29699]),
      fromCodes([22823, 24072, 29699]),
      fromCodes([37326, 20861]),
      fromCodes([25910, 26381]),
      fromCodes([39535, 20861]),
      fromCodes([25429, 20861]),
      fromCodes([31934, 28789]),
      fromCodes([25429, 33719]),
      fromCodes([25429, 25417]),
      fromCodes([25235, 25429]),
      fromCodes([22270, 37492]),
      fromCodes([36947, 39302]),
      fromCodes([35757, 32451, 23478]),
      fromCodes([35757, 32451, 24072]),
      fromCodes([23453, 21487, 26790]),
      fromCodes([21475, 34955, 22934, 24618]),
    ];

    const testSource = readFileSync(
      resolve(import.meta.dirname, 'save-atomic-crash-recovery.test.ts'),
      'utf8',
    );
    for (const [label, content] of [
      ['src/save/atomicStorage.ts', atomicSource],
      ['tests/save-atomic-crash-recovery.test.ts', testSource],
    ] as const) {
      const lowerContent = content.toLowerCase();
      for (const term of forbiddenTerms) {
        expect(lowerContent.includes(term), `${label} matched forbidden term`).toBe(false);
      }
    }
  });

  it('[Deep Audit P1 & P2] preserves txnKey on unreadable/post-write-throw primary, detects pre-existing .bak preservation, and fails closed on null/undefined options', () => {
    const metaKey = 'nightcodex.meta.v2';
    const runKey = 'nightcodex.run.v1';
    const txnKey = SETTLEMENT_TXN_STORAGE_KEY;
    const m0Hash = '0123456789abcdef';
    const m1Hash = 'fedcba9876543210';
    const runHash = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const m0 = JSON.stringify({ schemaVersion: 2, metaHash: m0Hash, runsCompleted: 1 });
    const m1 = JSON.stringify({ schemaVersion: 2, metaHash: m1Hash, runsCompleted: 2 });
    const r0 = JSON.stringify({ schemaVersion: 1, stateHash: runHash, phase: 'victory' });
    const txnId = computeSettlementFingerprint({
      runStateHash: runHash,
      seed: 1001,
      floor: 5,
      phase: 'victory',
      tick: 99,
      metaHashAfter: m1Hash,
    });

    const inspectMeta = (raw: string | null): MetaInspection => {
      if (raw === null) return { status: 'empty' };
      try {
        const parsed = JSON.parse(raw) as { metaHash?: string };
        if (typeof parsed.metaHash === 'string') {
          return { status: 'ok', metaHash: parsed.metaHash };
        }
        return { status: 'recoverable_corrupted' };
      } catch {
        return { status: 'recoverable_corrupted' };
      }
    };
    const inspectRun = (raw: string | null): RunInspection => {
      if (raw === null) return { exists: false, stateHash: null };
      try {
        const parsed = JSON.parse(raw) as { stateHash?: string; phase?: string };
        if (typeof parsed.stateHash === 'string') {
          return {
            exists: true,
            stateHash: parsed.stateHash,
            isTerminal: parsed.phase === 'victory' || parsed.phase === 'gameover',
          };
        }
        return { exists: true, stateHash: null };
      } catch {
        return { exists: true, stateHash: null };
      }
    };
    const validatePendingMeta = (raw: string) => {
      const inspected = inspectMeta(raw);
      return inspected.status === 'ok'
        ? ({ ok: true, metaHash: inspected.metaHash } as const)
        : ({ ok: false } as const);
    };

    // P1-A: Torn write to metaKey followed by transient getItem(metaKey) throw MUST fail closed
    // and preserve txnKey so recovery rolls forward once storage reads resume.
    {
      const map = new Map<string, string>([
        [metaKey, m0],
        [runKey, r0],
      ]);
      let metaTornTriggered = false;
      let throwMetaGet = false;
      const hostile: AtomicStorageLike = {
        getItem(k: string) {
          if (k === metaKey && throwMetaGet) {
            throw new Error('transient_io_get_error');
          }
          return map.get(k) ?? null;
        },
        setItem(k: string, v: string) {
          if (k === getBackupStorageKey(metaKey)) {
            throw new Error('quota_no_backup_room');
          }
          if (k === metaKey && v === m1 && !metaTornTriggered) {
            metaTornTriggered = true;
            map.set(metaKey, '{"v":1,"'); // torn prefix
            throwMetaGet = true; // subsequent getItem(metaKey) also throws!
            throw new Error('torn_meta_write_boom');
          }
          map.set(k, v);
        },
        removeItem(k: string) {
          map.delete(k);
        },
      };

      const settleRes = executeTransactionalSettlement({
        storage: hostile,
        metaKey,
        runKey,
        txnKey,
        txnId,
        runStateHash: runHash,
        metaHashBefore: m0Hash,
        metaHashAfter: m1Hash,
        metaPayload: m1,
        createdAt: 1799000001000,
      });
      expect(settleRes.ok).toBe(false);
      // WAL MUST survive so m1 can roll forward when storage recovers!
      expect(map.has(txnKey)).toBe(true);

      // Now storage heals: recoverPendingSettlementTxn rolls forward m1 cleanly!
      throwMetaGet = false;
      const rec = recoverPendingSettlementTxn({
        storage: hostile,
        metaKey,
        runKey,
        txnKey,
        inspectCurrentMeta: () => inspectMeta(map.get(metaKey) ?? null),
        inspectCurrentRun: () => inspectRun(map.get(runKey) ?? null),
        validatePendingMetaPayload: validatePendingMeta,
      });
      expect(rec.status).toBe('rolled_forward');
      expect(map.get(metaKey)).toBe(m1);
      expect(map.has(runKey)).toBe(false);
      expect(map.has(txnKey)).toBe(false);
    }

    // P1-B: Post-write throw AFTER persisting full m1 into metaKey (healthy getItem!)
    // MUST preserve txnKey so next boot hits Case A cleanup and NEVER double-settles r0!
    {
      const map = new Map<string, string>([
        [metaKey, m0],
        [runKey, r0],
      ]);
      let postWriteThrowOnce = false;
      const postThrowStorage: AtomicStorageLike = {
        getItem(k: string) {
          return map.get(k) ?? null;
        },
        setItem(k: string, v: string) {
          map.set(k, v);
          if (k === metaKey && v === m1 && !postWriteThrowOnce) {
            postWriteThrowOnce = true;
            throw new Error('post_write_sync_error');
          }
        },
        removeItem(k: string) {
          map.delete(k);
        },
      };

      const settleRes = executeTransactionalSettlement({
        storage: postThrowStorage,
        metaKey,
        runKey,
        txnKey,
        txnId,
        runStateHash: runHash,
        metaHashBefore: m0Hash,
        metaHashAfter: m1Hash,
        metaPayload: m1,
        createdAt: 1799000002000,
      });
      expect(settleRes.ok).toBe(false);
      expect(map.get(metaKey)).toBe(m1);
      // WAL MUST remain so next boot cleans up r0 instead of double-settling!
      expect(map.has(txnKey)).toBe(true);

      const rec = recoverPendingSettlementTxn({
        storage: postThrowStorage,
        metaKey,
        runKey,
        txnKey,
        inspectCurrentMeta: () => inspectMeta(map.get(metaKey) ?? null),
        inspectCurrentRun: () => inspectRun(map.get(runKey) ?? null),
        validatePendingMetaPayload: validatePendingMeta,
      });
      expect(rec.status).toBe('completed_cleanup');
      expect(map.get(metaKey)).toBe(m1);
      expect(map.has(runKey)).toBe(false);
      expect(map.has(txnKey)).toBe(false);
    }

    // P2-A: atomicWriteWithShadowBackup reports preservedExistingPrimary: true when .bak
    // already holds existingPrimary (e.g. post-recovery) even if rotatedBackup === false.
    {
      const bakKey = getBackupStorageKey(metaKey);
      const map = new Map<string, string>([
        [metaKey, m0],
        [bakKey, m0],
      ]);
      const preBackedStorage: AtomicStorageLike = {
        getItem(k: string) {
          return map.get(k) ?? null;
        },
        setItem(k: string, v: string) {
          if (k === bakKey) {
            throw new Error('bak_write_denied');
          }
          if (k === metaKey) {
            map.set(metaKey, '{"torn":');
            throw new Error('primary_torn_boom');
          }
          map.set(k, v);
        },
        removeItem(k: string) {
          map.delete(k);
        },
      };
      const wr = atomicWriteWithShadowBackup({
        storage: preBackedStorage,
        primaryKey: metaKey,
        nextPayload: m1,
        reclaimBackupOnQuota: false,
      });
      expect(wr.ok).toBe(false);
      if (!wr.ok) {
        expect(wr.preservedExistingPrimary).toBe(true);
      }
    }

    // P2-B: null / undefined / primitive options fail closed without uncaught TypeError across all 3 APIs.
    expect(() => loadWithShadowBackupFallback(null as never)).not.toThrow();
    expect(() => loadWithShadowBackupFallback(undefined as never)).not.toThrow();
    expect(loadWithShadowBackupFallback(null as never).primaryClassification).toBe(
      'storage_unavailable',
    );

    expect(() => executeTransactionalSettlement(null as never)).not.toThrow();
    expect(() => executeTransactionalSettlement(undefined as never)).not.toThrow();
    expect(executeTransactionalSettlement(null as never)).toMatchObject({
      ok: false,
      reason: 'invalid_txn_input',
      txnId: '',
    });

    expect(() => recoverPendingSettlementTxn(null as never)).not.toThrow();
    expect(() => recoverPendingSettlementTxn(undefined as never)).not.toThrow();
    expect(recoverPendingSettlementTxn(null as never)).toEqual({
      status: 'none',
      reason: 'storage_unavailable',
    });
  });

  it('[Stage 15.1] reclaims optional NCR1 replay sidecar on quota BEFORE sacrificing .bak or failing critical meta/run/WAL writes, protects NCR2+ future replays, and restores on non-quota failures', async () => {
    const {
      commitSettledRunToStorage,
      createDefaultMetaProgress,
      saveMetaProgress,
      saveRunState,
    } = await import('../src/save/storage');
    const { createSlotScopedStorage, getSlotStorageKeys } = await import('../src/save/slots');
    const { CONTENT_PACK } = await import('../src/data/content-pack');
    const { createRun } = await import('../src/sim/index');

    const replayKey = 'nightcodex.replay.v1';
    const ncr1Blob = `NCR1-0123456789abcdef-${'A'.repeat(12_000)}`;
    const ncr2Blob = `NCR2-0123456789abcdef-${'B'.repeat(12_000)}`;
    const m0 = makeMockMetaJson(1, 0, 2);
    const m1 = makeMockMetaJson(2, 1, 5);

    // 1. Atomic write under tight quota: reclaiming optional replay sidecar rescues BOTH primary AND .bak!
    {
      const s = new FaultyStorage();
      s.store.set(TEST_META_KEY, m0.json);
      s.store.set(replayKey, ncr1Blob);
      // Quota fits m0 (.bak) + m1 (primary) with keys, NOT m0 + m1 + 12KB replay!
      s.maxBytes =
        TEST_META_KEY.length +
        m1.json.length +
        getBackupStorageKey(TEST_META_KEY).length +
        m0.json.length +
        64;

      const res = atomicWriteWithShadowBackup({
        storage: s,
        primaryKey: TEST_META_KEY,
        nextPayload: m1.json,
        validateExistingPrimary: isValidMockMetaRaw,
        reclaimBackupOnQuota: true,
        reclaimOptionalKeysOnQuota: [
          { key: replayKey, canReclaim: (raw) => !/^\s*NCR([2-9]|\d{2,})-/i.test(raw) },
        ],
      });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.rotatedBackup).toBe(true);
        expect(res.reclaimedOptionalKeysOnQuota).toEqual([replayKey]);
      }
      expect(s.store.get(TEST_META_KEY)).toBe(m1.json);
      expect(s.store.get(getBackupStorageKey(TEST_META_KEY))).toBe(m0.json);
      expect(s.store.has(replayKey)).toBe(false);
    }

    // 2. Future-version NCR2+ replay sidecar is NEVER deleted even under quota failure!
    {
      const s = new FaultyStorage();
      s.store.set(TEST_META_KEY, m0.json);
      s.store.set(replayKey, ncr2Blob);
      s.maxBytes = s.totalChars() + 1; // strictly too tight for larger m1 or .bak

      const res = atomicWriteWithShadowBackup({
        storage: s,
        primaryKey: TEST_META_KEY,
        nextPayload: `${m1.json}${' '.repeat(100)}`,
        validateExistingPrimary: isValidMockMetaRaw,
        reclaimBackupOnQuota: true,
        reclaimOptionalKeysOnQuota: [
          { key: replayKey, canReclaim: (raw) => !/^\s*NCR([2-9]|\d{2,})-/i.test(raw) },
        ],
      });
      expect(res.ok).toBe(false);
      expect(s.store.get(replayKey)).toBe(ncr2Blob);
    }

    // 3. Permanent non-quota write error restores optional sidecar best-effort (never drops replay on SecurityError!)
    {
      const s = new FaultyStorage();
      s.store.set(TEST_META_KEY, m0.json);
      s.store.set(replayKey, ncr1Blob);
      s.failSetKeys.add(TEST_META_KEY);

      const res = atomicWriteWithShadowBackup({
        storage: s,
        primaryKey: TEST_META_KEY,
        nextPayload: m1.json,
        validateExistingPrimary: isValidMockMetaRaw,
        reclaimOptionalKeysOnQuota: [{ key: replayKey }],
      });
      expect(res.ok).toBe(false);
      expect(s.store.get(replayKey)).toBe(ncr1Blob);
    }

    // 4. Safety guard: passing primaryKey, backupKey, or SETTLEMENT_TXN_STORAGE_KEY in reclaimOptionalKeysOnQuota is ignored
    {
      const s = new FaultyStorage();
      const bakKey = getBackupStorageKey(TEST_META_KEY);
      s.store.set(TEST_META_KEY, m0.json);
      s.store.set(bakKey, m0.json);
      s.store.set(SETTLEMENT_TXN_STORAGE_KEY, '{"schemaVersion":1,"txnId":"abcd"}');
      s.maxBytes = s.totalChars() + 1;

      const res = atomicWriteWithShadowBackup({
        storage: s,
        primaryKey: TEST_META_KEY,
        nextPayload: `${m1.json}${' '.repeat(100)}`,
        validateExistingPrimary: isValidMockMetaRaw,
        reclaimBackupOnQuota: false,
        reclaimOptionalKeysOnQuota: [
          { key: TEST_META_KEY },
          { key: bakKey },
          { key: SETTLEMENT_TXN_STORAGE_KEY },
        ],
      });
      expect(res.ok).toBe(false);
      expect(s.store.get(SETTLEMENT_TXN_STORAGE_KEY)).toBe('{"schemaVersion":1,"txnId":"abcd"}');
      expect(s.store.get(bakKey)).toBe(m0.json);
    }

    // 5. End-to-end Slot 2 scoped saveMetaProgress, saveRunState, and WAL commitSettledRunToStorage rescue on quota
    //    while keeping Slot 1's replay sidecar 100% untouched!
    {
      const rawStorage = new FaultyStorage();
      const slot1Storage = createSlotScopedStorage(rawStorage, 1);
      const slot1Keys = getSlotStorageKeys(1);
      const slot1ReplayKey = 'nightcodex.slot1.replay.v1';

      // Seed Slot 1 (slotId=0) replay sidecar to verify cross-slot isolation
      rawStorage.store.set(replayKey, 'NCR1-slot0keep-eyJ2IjoxfQ');

      const baseMeta = createDefaultMetaProgress(CONTENT_PACK);
      expect(saveMetaProgress(baseMeta, slot1Storage, undefined, { content: CONTENT_PACK }).ok).toBe(
        true,
      );
      const runState = createRun(15101, {
        starterParty: [{ speciesId: 'echo_eave' }],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      expect(saveRunState(runState, slot1Storage).ok).toBe(true);

      // Add large 20KB Slot 2 replay sidecar and cap quota right at current usage so next larger save MUST reclaim it
      const hugeSlot2Replay = `NCR1-0123456789abcdef-${'R'.repeat(20_000)}`;
      rawStorage.store.set(slot1ReplayKey, hugeSlot2Replay);
      rawStorage.maxBytes = rawStorage.totalChars() + 5;

      // 5a. saveMetaProgress on Slot 2 succeeds by reclaiming nightcodex.slot1.replay.v1
      const updatedMeta = {
        ...baseMeta,
        bestFloor: 4,
        runsAttempted: 2,
        unlockedRelicIds: ['relic_night_lantern', 'relic_ash_bell'],
      };
      const metaRes = saveMetaProgress(updatedMeta, slot1Storage, undefined, {
        content: CONTENT_PACK,
      });
      expect(metaRes.ok).toBe(true);
      expect(rawStorage.store.has(slot1ReplayKey)).toBe(false);
      expect(rawStorage.store.has(slot1Keys.metaKey)).toBe(true);
      expect(rawStorage.store.has(slot1Keys.metaBackupKey)).toBe(true);
      expect(rawStorage.store.get(replayKey)).toBe('NCR1-slot0keep-eyJ2IjoxfQ');

      // 5b. WAL Victory settlement on Slot 2 ALSO reclaims Slot 2 replay sidecar under tight quota!
      rawStorage.maxBytes = null;
      rawStorage.store.set(slot1ReplayKey, hugeSlot2Replay);
      rawStorage.maxBytes = rawStorage.totalChars() + 5;

      const victoryRun = { ...runState, phase: 'victory' as const, floor: 5 };
      const walCommit = commitSettledRunToStorage(
        updatedMeta,
        victoryRun,
        CONTENT_PACK,
        slot1Storage,
        undefined,
        { useTransactionLog: true, clearRun: true },
      );
      expect(walCommit.metaWrite.ok).toBe(true);
      expect(rawStorage.store.has(slot1ReplayKey)).toBe(false);
      expect(rawStorage.store.has(slot1Keys.runKey)).toBe(false);
      expect(rawStorage.store.get(replayKey)).toBe('NCR1-slot0keep-eyJ2IjoxfQ');
    }

    // 6. Torn primary write NEVER triggers optional sidecar reclamation or masks the crash!
    {
      const s = new FaultyStorage();
      const bakKey = getBackupStorageKey(TEST_META_KEY);
      s.store.set(TEST_META_KEY, m0.json);
      s.store.set(replayKey, ncr1Blob);
      s.tornWriteOnKeyOnce.set(TEST_META_KEY, 16);

      const res = atomicWriteWithShadowBackup({
        storage: s,
        primaryKey: TEST_META_KEY,
        nextPayload: m1.json,
        validateExistingPrimary: isValidMockMetaRaw,
        reclaimBackupOnQuota: true,
        reclaimOptionalKeysOnQuota: [{ key: replayKey }],
      });
      expect(res).toEqual({
        ok: false,
        reason: 'quota_or_write_error',
        preservedExistingPrimary: true,
      });
      // Torn primary + intact `.bak` + untouched optional replay sidecar!
      expect(s.store.get(TEST_META_KEY)).toBe(m1.json.slice(0, 16));
      expect(s.store.get(bakKey)).toBe(m0.json);
      expect(s.store.get(replayKey)).toBe(ncr1Blob);
    }

    // 7. If Stage A retry itself suffers a torn write after reclaiming optional replay, Stage B MUST NOT delete valid `.bak`!
    {
      const s = new FaultyStorage();
      const bakKey = getBackupStorageKey(TEST_META_KEY);
      s.store.set(TEST_META_KEY, m0.json);
      s.store.set(replayKey, ncr1Blob);
      // Call 1 = rotate m0 -> .bak (succeeds); Call 2 = atomic quota fail on primary;
      // Stage A removes replayKey; Call 3 = torn write on primary retry!
      s.failSetOnCall.add(2);
      s.tornWriteOnCall.set(3, 18);

      const res = atomicWriteWithShadowBackup({
        storage: s,
        primaryKey: TEST_META_KEY,
        nextPayload: m1.json,
        validateExistingPrimary: isValidMockMetaRaw,
        reclaimBackupOnQuota: true,
        reclaimOptionalKeysOnQuota: [{ key: replayKey }],
      });
      expect(res).toEqual({
        ok: false,
        reason: 'quota_or_write_error',
        preservedExistingPrimary: true,
      });
      expect(s.store.get(TEST_META_KEY)).toBe(m1.json.slice(0, 18));
      expect(s.store.get(bakKey)).toBe(m0.json);
      expect(s.store.get(replayKey)).toBe(ncr1Blob);
    }
  });

  it('[Stage 16.1] propagates reclaimedOptionalKeysOnQuota and reclaimedReplayOnQuota on tight-quota reclamation while keeping normal writes plain { ok: true }', async () => {
    const {
      commitSettledRunToStorage,
      createDefaultMetaProgress,
      saveMetaProgress,
      saveRunState,
    } = await import('../src/save/storage');
    const { CONTENT_PACK } = await import('../src/data/content-pack');
    const { createRun } = await import('../src/sim/index');

    const replayKey = 'nightcodex.replay.v1';
    const ncr1Blob = `NCR1-0123456789abcdef-${'R'.repeat(16_000)}`;
    const m0 = makeMockMetaJson(1, 0, 2);
    const m1 = makeMockMetaJson(2, 1, 5);

    // 1. executeTransactionalSettlement: normal write omits reclaimedOptionalKeysOnQuota; tight-quota write includes it
    {
      const normalStorage = new FaultyStorage();
      normalStorage.store.set(TEST_META_KEY, m0.json);
      normalStorage.store.set(TEST_RUN_KEY, JSON.stringify({ schemaVersion: 1, stateHash: '1234abcd' }));
      const normalTxn = executeTransactionalSettlement({
        storage: normalStorage,
        metaKey: TEST_META_KEY,
        runKey: TEST_RUN_KEY,
        txnId: '1111222233334444',
        runStateHash: '1234abcd',
        metaHashBefore: m0.hash,
        metaHashAfter: m1.hash,
        metaPayload: m1.json,
        createdAt: 1_799_600_000_000,
        reclaimOptionalKeysOnQuota: [{ key: replayKey }],
      });
      expect(normalTxn.ok).toBe(true);
      expect(normalTxn.reclaimedOptionalKeysOnQuota).toBeUndefined();
      expect('reclaimedOptionalKeysOnQuota' in normalTxn).toBe(false);

      const tightStorage = new FaultyStorage();
      tightStorage.store.set(TEST_META_KEY, m0.json);
      tightStorage.store.set(TEST_RUN_KEY, JSON.stringify({ schemaVersion: 1, stateHash: '1234abcd' }));
      tightStorage.store.set(replayKey, ncr1Blob);
      tightStorage.maxBytes =
        TEST_META_KEY.length +
        m1.json.length +
        getBackupStorageKey(TEST_META_KEY).length +
        m0.json.length +
        1024;
      const tightTxn = executeTransactionalSettlement({
        storage: tightStorage,
        metaKey: TEST_META_KEY,
        runKey: TEST_RUN_KEY,
        txnId: '5555666677778888',
        runStateHash: '1234abcd',
        metaHashBefore: m0.hash,
        metaHashAfter: m1.hash,
        metaPayload: m1.json,
        createdAt: 1_799_600_001_000,
        reclaimOptionalKeysOnQuota: [{ key: replayKey }],
      });
      expect(tightTxn.ok).toBe(true);
      expect(tightTxn.reclaimedOptionalKeysOnQuota).toEqual([replayKey]);
      expect(tightStorage.store.has(replayKey)).toBe(false);
    }

    // 2. saveMetaProgress, saveRunState, and commitSettledRunToStorage (WAL & non-WAL)
    const rawStorage = new FaultyStorage();
    const baseMeta = createDefaultMetaProgress(CONTENT_PACK);
    expect(saveMetaProgress(baseMeta, rawStorage, undefined, { content: CONTENT_PACK })).toEqual({
      ok: true,
    });
    const runState = createRun(16101, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    expect(saveRunState(runState, rawStorage)).toEqual({ ok: true });

    // 2a. Tight-quota saveMetaProgress -> { ok: true, reclaimedReplayOnQuota: true }
    rawStorage.store.set(replayKey, ncr1Blob);
    rawStorage.maxBytes = rawStorage.totalChars() + 5;
    const upgradedMeta = {
      ...baseMeta,
      bestFloor: 4,
      runsAttempted: 2,
      unlockedRelicIds: ['relic_night_lantern', 'relic_ash_bell'],
    };
    const metaTightRes = saveMetaProgress(upgradedMeta, rawStorage, undefined, {
      content: CONTENT_PACK,
    });
    expect(metaTightRes).toEqual({ ok: true, reclaimedReplayOnQuota: true });
    expect(rawStorage.store.has(replayKey)).toBe(false);

    // 2b. Tight-quota saveRunState -> { ok: true, reclaimedReplayOnQuota: true }
    rawStorage.maxBytes = null;
    rawStorage.store.set(replayKey, ncr1Blob);
    rawStorage.maxBytes = rawStorage.totalChars() - 100;
    const progressedRun = { ...runState, tick: runState.tick + 1 };
    const runTightRes = saveRunState(progressedRun, rawStorage);
    expect(runTightRes).toEqual({ ok: true, reclaimedReplayOnQuota: true });
    expect(rawStorage.store.has(replayKey)).toBe(false);

    // 2c. WAL commitSettledRunToStorage -> plain { ok: true } when normal, { ok: true, reclaimedReplayOnQuota: true } on tight quota
    const victoryRun = { ...progressedRun, phase: 'victory' as const, floor: 5 };
    rawStorage.maxBytes = null;
    const normalWalCommit = commitSettledRunToStorage(
      upgradedMeta,
      victoryRun,
      CONTENT_PACK,
      rawStorage,
      undefined,
      { useTransactionLog: true, clearRun: true },
    );
    expect(normalWalCommit.metaWrite).toEqual({ ok: true });

    rawStorage.store.set(replayKey, ncr1Blob);
    rawStorage.maxBytes = rawStorage.totalChars() - 100;
    const tightWalCommit = commitSettledRunToStorage(
      upgradedMeta,
      victoryRun,
      CONTENT_PACK,
      rawStorage,
      undefined,
      { useTransactionLog: true, clearRun: true },
    );
    expect(tightWalCommit.metaWrite).toEqual({ ok: true, reclaimedReplayOnQuota: true });
    expect(rawStorage.store.has(replayKey)).toBe(false);

    // 2d. Non-WAL commitSettledRunToStorage -> plain { ok: true } when normal, { ok: true, reclaimedReplayOnQuota: true } on tight quota
    rawStorage.maxBytes = null;
    const normalNonWalCommit = commitSettledRunToStorage(
      upgradedMeta,
      victoryRun,
      CONTENT_PACK,
      rawStorage,
      undefined,
      { useTransactionLog: false, clearRun: true },
    );
    expect(normalNonWalCommit.metaWrite).toEqual({ ok: true });

    rawStorage.store.set(replayKey, ncr1Blob);
    rawStorage.maxBytes = rawStorage.totalChars() - 100;
    const tightNonWalCommit = commitSettledRunToStorage(
      upgradedMeta,
      victoryRun,
      CONTENT_PACK,
      rawStorage,
      undefined,
      { useTransactionLog: false, clearRun: true },
    );
    expect(tightNonWalCommit.metaWrite).toEqual({ ok: true, reclaimedReplayOnQuota: true });
    expect(rawStorage.store.has(replayKey)).toBe(false);
  });
});
