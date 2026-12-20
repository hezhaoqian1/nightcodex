import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  BACKUP_KEY_SUFFIX,
  SETTLEMENT_TXN_SCHEMA_VERSION,
  SETTLEMENT_TXN_STORAGE_KEY,
  atomicWriteWithShadowBackup,
  classifyStandardLoadResult,
  computeSettlementFingerprint,
  executeTransactionalSettlement,
  getBackupStorageKey,
  loadWithShadowBackupFallback,
  recoverPendingSettlementTxn,
  removeSlotWithBackup,
  type AtomicStorageLike,
  type AtomicWriteOptions,
  type ExecuteTransactionalSettlementOptions,
  type LoadWithShadowBackupOptions,
  type RecoverSettlementTxnOptions,
  type RemoveSlotOptions,
  type SettlementFingerprintInput,
} from '../src/save/atomicStorage';
import {
  BROWSER_PREVIEW_RUN_MODE_FLAGS,
  DEFAULT_BROWSER_RUN_MODE_FLAGS,
  buildBrowserRunModeLoadoutPatch,
  resolveBrowserRunModeFlags,
  type BrowserRunModeFlags,
} from '../src/save/browserModes';
import { createDefaultMetaProgress, type MetaProgress } from '../src/save/progression';
import {
  RUN_STORAGE_KEY,
  computePreRunBaselineHash,
  parseBootQuery,
  resolveBootPlan,
  type BootQueryOptions,
  type LoadResult,
  type RunPreRunBaseline,
  type RunSavePayload,
  type StorageLike,
} from '../src/save/storage';
import { resolveNextSettlementUnlockGoal } from '../src/save/unlockGoals';
import {
  createRun,
  stateHash,
  type CodexSnapshot,
  type ContentPack,
  type RunState,
} from '../src/sim/index';

function makeRevokedProxy<T extends object = Record<string, unknown>>(target: T = {} as T): T {
  const { proxy, revoke } = Proxy.revocable(target, {});
  revoke();
  return proxy;
}

function makeMemoryStorage(): AtomicStorageLike & StorageLike & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem(key: string): string | null {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      map.set(key, value);
    },
    removeItem(key: string): void {
      map.delete(key);
    },
  };
}

function makeThrowingGetterObject(propNames: readonly string[], base: Record<string, unknown> = {}): Record<string, unknown> {
  const obj: Record<string, unknown> = { ...base };
  for (const prop of propNames) {
    Object.defineProperty(obj, prop, {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error(`hostile getter exploded on "${prop}"`);
      },
    });
  }
  return obj;
}

describe('[R160-4][P1] src/save/atomicStorage.ts — hostile input & single-read hardening across all 8 public exports', () => {
  it('1. getBackupStorageKey fails closed on Symbol, revoked Proxy, throwing toString, null/non-string while preserving valid keys', () => {
    expect(getBackupStorageKey('nightcodex.meta.v1')).toBe(`nightcodex.meta.v1${BACKUP_KEY_SUFFIX}`);
    expect(getBackupStorageKey('nightcodex.run.v1')).toBe('nightcodex.run.v1.bak');

    const badToString = {
      toString() {
        throw new Error('toString boom');
      },
    };
    const nullProto = Object.create(null) as unknown;
    const revoked = makeRevokedProxy();

    const hostileKeys: readonly unknown[] = [
      Symbol('key'),
      revoked,
      badToString,
      nullProto,
      null,
      undefined,
      123,
      {},
      [],
    ];

    for (const key of hostileKeys) {
      let out: string | undefined;
      expect(() => {
        out = getBackupStorageKey(key as unknown as string);
      }).not.toThrow();
      expect(out).toBe('');
    }
  });

  it('2. atomicWriteWithShadowBackup fails closed on null/primitive/Array/revoked Proxy/throwing getters/Symbol and preserves valid writes', () => {
    const storage = makeMemoryStorage();
    const hostileInputs: readonly unknown[] = [
      null,
      undefined,
      42,
      'str',
      Symbol('opts'),
      [],
      makeRevokedProxy(),
      makeThrowingGetterObject(['storage']),
      makeThrowingGetterObject(['primaryKey'], { storage }),
      makeThrowingGetterObject(['nextPayload'], { storage, primaryKey: 'slot.a' }),
      makeThrowingGetterObject(['validateExistingPrimary'], {
        storage,
        primaryKey: 'slot.a',
        nextPayload: '{"v":1}',
      }),
      makeThrowingGetterObject(['reclaimBackupOnQuota'], {
        storage,
        primaryKey: 'slot.a',
        nextPayload: '{"v":1}',
      }),
      { storage, primaryKey: Symbol('k'), nextPayload: '{"v":1}' },
      { storage, primaryKey: 'slot.a', nextPayload: Symbol('p') },
      { storage: makeRevokedProxy(), primaryKey: 'slot.a', nextPayload: '{"v":1}' },
    ];

    for (const input of hostileInputs) {
      let res: ReturnType<typeof atomicWriteWithShadowBackup> | undefined;
      expect(() => {
        res = atomicWriteWithShadowBackup(input as AtomicWriteOptions);
      }).not.toThrow();
      expect(res).toEqual({
        ok: false,
        reason: 'unavailable',
        preservedExistingPrimary: false,
      });
    }
    expect(storage.map.size).toBe(0);

    // Single-read TOCTOU: getter read at most once
    let primaryKeyReads = 0;
    const singleReadOpts: Record<string, unknown> = {
      storage,
      nextPayload: '{"v":1}',
    };
    Object.defineProperty(singleReadOpts, 'primaryKey', {
      enumerable: true,
      get() {
        primaryKeyReads += 1;
        if (primaryKeyReads > 1) {
          throw new Error('TOCTOU double read on primaryKey');
        }
        return 'slot.single';
      },
    });
    expect(atomicWriteWithShadowBackup(singleReadOpts as unknown as AtomicWriteOptions)).toEqual({
      ok: true,
      rotatedBackup: false,
    });
    expect(primaryKeyReads).toBe(1);
    expect(storage.map.get('slot.single')).toBe('{"v":1}');

    // Overwrite rotates valid existing primary into .bak
    const overwrite = atomicWriteWithShadowBackup({
      storage,
      primaryKey: 'slot.single',
      nextPayload: '{"v":2}',
    });
    expect(overwrite).toEqual({ ok: true, rotatedBackup: true });
    expect(storage.map.get('slot.single')).toBe('{"v":2}');
    expect(storage.map.get('slot.single.bak')).toBe('{"v":1}');
  });

  it('3. classifyStandardLoadResult fails closed on null/primitive/revoked Proxy/throwing getters and single-reads status/reason', () => {
    const hostileResults: readonly unknown[] = [
      null,
      undefined,
      0,
      'ok',
      Symbol('status'),
      [],
      makeRevokedProxy(),
      makeThrowingGetterObject(['status']),
      makeThrowingGetterObject(['reason'], { status: 'empty' }),
      makeThrowingGetterObject(['reason'], { status: 'corrupted' }),
    ];

    for (const candidate of hostileResults) {
      let out: ReturnType<typeof classifyStandardLoadResult> | undefined;
      expect(() => {
        out = classifyStandardLoadResult(
          candidate as { readonly status: string; readonly reason?: string },
        );
      }).not.toThrow();
      expect(out).toBe('non_recoverable_corruption');
    }

    // Single-read TOCTOU on status + reason
    let statusReads = 0;
    let reasonReads = 0;
    const flipping = {};
    Object.defineProperty(flipping, 'status', {
      enumerable: true,
      get() {
        statusReads += 1;
        if (statusReads > 1) {
          throw new Error('status read more than once');
        }
        return 'corrupted';
      },
    });
    Object.defineProperty(flipping, 'reason', {
      enumerable: true,
      get() {
        reasonReads += 1;
        if (reasonReads > 1) {
          throw new Error('reason read more than once');
        }
        return 'invalid_json';
      },
    });
    expect(
      classifyStandardLoadResult(flipping as { readonly status: string; readonly reason?: string }),
    ).toBe('recoverable_corruption');
    expect(statusReads).toBe(1);
    expect(reasonReads).toBe(1);

    // Standard classification round-trip
    expect(classifyStandardLoadResult({ status: 'ok' })).toBe('ok');
    expect(classifyStandardLoadResult({ status: 'version_mismatch' })).toBe('version_mismatch');
    expect(classifyStandardLoadResult({ status: 'empty', reason: 'not_found' })).toBe('empty');
    expect(classifyStandardLoadResult({ status: 'empty', reason: 'terminal_phase' })).toBe(
      'terminal',
    );
    expect(classifyStandardLoadResult({ status: 'empty', reason: 'storage_unavailable' })).toBe(
      'non_recoverable_corruption',
    );
    expect(classifyStandardLoadResult({ status: 'corrupted', reason: 'non_object_payload' })).toBe(
      'recoverable_corruption',
    );
    expect(classifyStandardLoadResult({ status: 'corrupted', reason: 'meta_hash_mismatch' })).toBe(
      'non_recoverable_corruption',
    );
  });

  it('4. loadWithShadowBackupFallback fails closed on null/primitive/revoked Proxy/throwing getters and preserves .bak recovery', () => {
    const storage = makeMemoryStorage();
    storage.map.set('slot.k', '{broken');
    storage.map.set('slot.k.bak', '{"ok":true}');

    const parseMock = (raw: string) => {
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (typeof parsed === 'object' && parsed !== null) {
          return { status: 'ok' as const, data: parsed };
        }
        return { status: 'corrupted' as const, reason: 'non_object_payload' };
      } catch {
        return { status: 'corrupted' as const, reason: 'invalid_json' };
      }
    };

    const hostileOptions: readonly unknown[] = [
      null,
      undefined,
      123,
      'bad',
      Symbol('load'),
      [],
      makeRevokedProxy(),
      makeThrowingGetterObject(['storage']),
      makeThrowingGetterObject(['primaryKey'], {
        storage,
        parseAndValidate: parseMock,
        classifyResult: classifyStandardLoadResult,
      }),
      makeThrowingGetterObject(['parseAndValidate'], {
        storage,
        primaryKey: 'slot.k',
        classifyResult: classifyStandardLoadResult,
      }),
      makeThrowingGetterObject(['classifyResult'], {
        storage,
        primaryKey: 'slot.k',
        parseAndValidate: parseMock,
      }),
      makeThrowingGetterObject(['maxPayloadChars'], {
        storage,
        primaryKey: 'slot.k',
        parseAndValidate: parseMock,
        classifyResult: classifyStandardLoadResult,
      }),
      makeThrowingGetterObject(['healPrimaryOnRecovery'], {
        storage,
        primaryKey: 'slot.k',
        parseAndValidate: parseMock,
        classifyResult: classifyStandardLoadResult,
      }),
    ];

    for (const opts of hostileOptions) {
      let out: ReturnType<typeof loadWithShadowBackupFallback> | undefined;
      expect(() => {
        out = loadWithShadowBackupFallback(opts as LoadWithShadowBackupOptions<unknown>);
      }).not.toThrow();
      expect(out?.recoveredFromBackup).toBe(false);
      expect(out?.primaryHealed).toBe(false);
      expect(out?.primaryClassification).toBe('storage_unavailable');
    }

    // Hostile throwing reason getter on primaryResult during backup recovery (extractReasonFromResult)
    const hostileReasonResult = makeThrowingGetterObject(['reason'], { status: 'corrupted' });
    const recoveredWithHostileReason = loadWithShadowBackupFallback({
      storage,
      primaryKey: 'slot.k',
      parseAndValidate: (raw: string) => (raw === '{broken' ? hostileReasonResult : parseMock(raw)),
      classifyResult: (res) =>
        res === hostileReasonResult
          ? 'recoverable_corruption'
          : classifyStandardLoadResult(res as { readonly status: string; readonly reason?: string }),
      healPrimaryOnRecovery: false,
    });
    expect(recoveredWithHostileReason.recoveredFromBackup).toBe(true);
    expect(recoveredWithHostileReason.primaryCorruptionReason).toBe('recoverable_corruption');

    // Valid recovery + self-healing round-trip
    const recovered = loadWithShadowBackupFallback({
      storage,
      primaryKey: 'slot.k',
      parseAndValidate: parseMock,
      classifyResult: classifyStandardLoadResult,
    });
    expect(recovered.recoveredFromBackup).toBe(true);
    expect(recovered.primaryHealed).toBe(true);
    expect(storage.map.get('slot.k')).toBe('{"ok":true}');
  });

  it('5. removeSlotWithBackup fails closed on revoked Proxy/throwing getter/non-object options and Symbol primaryKey without mutating storage', () => {
    const storage = makeMemoryStorage();
    storage.map.set('slot.r', '{"a":1}');
    storage.map.set('slot.r.bak', '{"a":0}');

    const hostileOptionCases: readonly unknown[] = [
      makeRevokedProxy(),
      makeThrowingGetterObject(['onlyRemoveBackupIfPresent']),
      123,
      'false',
      Symbol('opt'),
      [],
    ];

    for (const opts of hostileOptionCases) {
      let res: ReturnType<typeof removeSlotWithBackup> | undefined;
      expect(() => {
        res = removeSlotWithBackup(storage, 'slot.r', opts as RemoveSlotOptions);
      }).not.toThrow();
      expect(res).toEqual({ primaryRemoved: false, backupRemoved: false });
    }
    // Zero storage mutation on hostile options!
    expect(storage.map.get('slot.r')).toBe('{"a":1}');
    expect(storage.map.get('slot.r.bak')).toBe('{"a":0}');

    // Hostile storage & primaryKey
    expect(removeSlotWithBackup(makeRevokedProxy(), 'slot.r')).toEqual({
      primaryRemoved: false,
      backupRemoved: false,
    });
    expect(removeSlotWithBackup(storage, Symbol('k') as unknown as string)).toEqual({
      primaryRemoved: false,
      backupRemoved: false,
    });
    expect(removeSlotWithBackup(storage, makeRevokedProxy() as unknown as string)).toEqual({
      primaryRemoved: false,
      backupRemoved: false,
    });

    // Valid removal still removes both .bak and primary
    expect(removeSlotWithBackup(storage, 'slot.r')).toEqual({
      primaryRemoved: true,
      backupRemoved: true,
    });
    expect(storage.map.size).toBe(0);
  });

  it('6. computeSettlementFingerprint fails closed on null/primitive/revoked Proxy/throwing getters, single-reads fields, and preserves valid 16-hex digest', () => {
    const validInput: SettlementFingerprintInput = {
      runStateHash: 'abcd1234abcd1234',
      seed: 20260309,
      floor: 5,
      phase: 'victory',
      tick: 120,
      metaHashAfter: 'fedcba9876543210',
    };

    const hostileInputs: readonly unknown[] = [
      null,
      undefined,
      123,
      'bad',
      Symbol('fp'),
      [],
      makeRevokedProxy(),
      makeThrowingGetterObject(['runStateHash'], validInput as unknown as Record<string, unknown>),
      makeThrowingGetterObject(['seed'], validInput as unknown as Record<string, unknown>),
      makeThrowingGetterObject(['floor'], validInput as unknown as Record<string, unknown>),
      makeThrowingGetterObject(['phase'], validInput as unknown as Record<string, unknown>),
      makeThrowingGetterObject(['tick'], validInput as unknown as Record<string, unknown>),
      makeThrowingGetterObject(['metaHashAfter'], validInput as unknown as Record<string, unknown>),
    ];

    for (const input of hostileInputs) {
      let digest: string | undefined;
      expect(() => {
        digest = computeSettlementFingerprint(input as SettlementFingerprintInput);
      }).not.toThrow();
      expect(digest).toBe('');
    }

    // Symbol fields do not throw
    expect(() =>
      computeSettlementFingerprint({
        runStateHash: Symbol('r') as unknown as string,
        seed: Symbol('s') as unknown as number,
        floor: Symbol('f') as unknown as number,
        phase: Symbol('p') as unknown as string,
        tick: Symbol('t') as unknown as number,
        metaHashAfter: Symbol('m') as unknown as string,
      }),
    ).not.toThrow();

    // Single-read TOCTOU: runStateHash getter read once
    let hashReads = 0;
    const singleReadInput: Record<string, unknown> = { ...validInput };
    Object.defineProperty(singleReadInput, 'runStateHash', {
      enumerable: true,
      get() {
        hashReads += 1;
        if (hashReads > 1) {
          throw new Error('runStateHash double read');
        }
        return validInput.runStateHash;
      },
    });
    const fp1 = computeSettlementFingerprint(singleReadInput as unknown as SettlementFingerprintInput);
    const fp2 = computeSettlementFingerprint(validInput);
    expect(hashReads).toBe(1);
    expect(fp1).toMatch(/^[0-9a-f]{16}$/);
    expect(fp1).toBe(fp2);
  });

  it('7. executeTransactionalSettlement fails closed on null/primitive/revoked Proxy/throwing getters with zero storage mutations and preserves valid settlement', () => {
    const storage = makeMemoryStorage();
    storage.map.set('meta.k', '{"runs":0}');
    storage.map.set('run.k', '{"active":true}');

    const validTxnId = computeSettlementFingerprint({
      runStateHash: 'runhash00000001',
      seed: 42,
      floor: 5,
      phase: 'victory',
      tick: 50,
      metaHashAfter: 'metahash00000002',
    });

    const baseOpts: ExecuteTransactionalSettlementOptions = {
      storage,
      metaKey: 'meta.k',
      runKey: 'run.k',
      txnId: validTxnId,
      runStateHash: 'runhash00000001',
      metaHashBefore: 'metahash00000001',
      metaHashAfter: 'metahash00000002',
      metaPayload: '{"runs":1}',
      createdAt: 1700000000000,
    };

    const hostileInputs: readonly unknown[] = [
      null,
      undefined,
      99,
      'opts',
      Symbol('txn'),
      [],
      makeRevokedProxy(),
      makeThrowingGetterObject(['txnKey'], baseOpts as unknown as Record<string, unknown>),
      makeThrowingGetterObject(['meta'], baseOpts as unknown as Record<string, unknown>),
      makeThrowingGetterObject(['txnId'], baseOpts as unknown as Record<string, unknown>),
      makeThrowingGetterObject(['metaKey'], baseOpts as unknown as Record<string, unknown>),
      makeThrowingGetterObject(['runKey'], baseOpts as unknown as Record<string, unknown>),
      makeThrowingGetterObject(['metaPayload'], baseOpts as unknown as Record<string, unknown>),
      makeThrowingGetterObject(['storage'], baseOpts as unknown as Record<string, unknown>),
      makeThrowingGetterObject(['validateNextMeta'], baseOpts as unknown as Record<string, unknown>),
      makeThrowingGetterObject(['validateExistingMeta'], baseOpts as unknown as Record<string, unknown>),
    ];

    for (const opts of hostileInputs) {
      let res: ReturnType<typeof executeTransactionalSettlement> | undefined;
      expect(() => {
        res = executeTransactionalSettlement(opts as ExecuteTransactionalSettlementOptions);
      }).not.toThrow();
      expect(res?.ok).toBe(false);
      expect(res?.metaWritten).toBe(false);
      expect(res?.runCleared).toBe(false);
    }
    // Zero storage mutations during hostile calls
    expect(storage.map.get('meta.k')).toBe('{"runs":0}');
    expect(storage.map.get('run.k')).toBe('{"active":true}');
    expect(storage.map.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(false);

    // Valid settlement round-trip
    const ok = executeTransactionalSettlement(baseOpts);
    expect(ok.ok).toBe(true);
    expect(ok.metaWritten).toBe(true);
    expect(ok.runCleared).toBe(true);
    expect(ok.txnCleared).toBe(true);
    expect(storage.map.get('meta.k')).toBe('{"runs":1}');
    expect(storage.map.get('meta.k.bak')).toBe('{"runs":0}');
    expect(storage.map.has('run.k')).toBe(false);
  });

  it('8. recoverPendingSettlementTxn fails closed on null/primitive/revoked Proxy/throwing getters and preserves valid crash recovery', () => {
    const storage = makeMemoryStorage();
    const txnId = computeSettlementFingerprint({
      runStateHash: 'runhash00000001',
      seed: 7,
      floor: 3,
      phase: 'gameover',
      tick: 30,
      metaHashAfter: 'metahash00000002',
    });
    const txnRaw = JSON.stringify({
      schemaVersion: SETTLEMENT_TXN_SCHEMA_VERSION,
      txnId,
      runStateHash: 'runhash00000001',
      metaHashBefore: 'metahash00000001',
      metaHashAfter: 'metahash00000002',
      phase: 'meta_committed',
      createdAt: 1700000000000,
    });
    storage.map.set(SETTLEMENT_TXN_STORAGE_KEY, txnRaw);
    storage.map.set('meta.k', '{"runs":1}');
    storage.map.set('run.k', '{"active":true}');

    const baseOpts: RecoverSettlementTxnOptions = {
      storage,
      metaKey: 'meta.k',
      runKey: 'run.k',
      inspectCurrentMeta: () => ({ status: 'ok', metaHash: 'metahash00000002' }),
      inspectCurrentRun: () => ({ exists: true, stateHash: 'runhash00000001' }),
    };

    const hostileInputs: readonly unknown[] = [
      null,
      undefined,
      1,
      'bad',
      Symbol('rec'),
      [],
      makeRevokedProxy(),
      makeThrowingGetterObject(['txnKey'], baseOpts as unknown as Record<string, unknown>),
      makeThrowingGetterObject(['storage'], baseOpts as unknown as Record<string, unknown>),
      makeThrowingGetterObject(['metaKey'], baseOpts as unknown as Record<string, unknown>),
      makeThrowingGetterObject(['runKey'], baseOpts as unknown as Record<string, unknown>),
      makeThrowingGetterObject(['inspectCurrentMeta'], baseOpts as unknown as Record<string, unknown>),
      makeThrowingGetterObject(['inspectCurrentRun'], baseOpts as unknown as Record<string, unknown>),
      makeThrowingGetterObject(['validatePendingMetaPayload'], baseOpts as unknown as Record<string, unknown>),
      makeThrowingGetterObject(['validateExistingMeta'], baseOpts as unknown as Record<string, unknown>),
    ];

    for (const opts of hostileInputs) {
      let res: ReturnType<typeof recoverPendingSettlementTxn> | undefined;
      expect(() => {
        res = recoverPendingSettlementTxn(opts as RecoverSettlementTxnOptions);
      }).not.toThrow();
      expect(res?.status).toBe('none');
    }
    // Storage completely untouched on invalid options
    expect(storage.map.has('run.k')).toBe(true);
    expect(storage.map.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(true);

    // Callbacks returning revoked Proxy / throwing getter object fail closed cleanly
    const badCbRes = recoverPendingSettlementTxn({
      ...baseOpts,
      inspectCurrentMeta: () => makeRevokedProxy() as ReturnType<RecoverSettlementTxnOptions['inspectCurrentMeta']>,
      inspectCurrentRun: () => makeRevokedProxy() as ReturnType<RecoverSettlementTxnOptions['inspectCurrentRun']>,
    });
    expect(badCbRes.status).toBe('rolled_back_stale');
    expect(badCbRes.reason).toBe('meta_unreadable');
    expect(storage.map.has('run.k')).toBe(true);

    // Valid recovery completes lingering run + txn cleanup
    const okRes = recoverPendingSettlementTxn(baseOpts);
    expect(okRes.status).toBe('completed_cleanup');
    expect(okRes.runCleared).toBe(true);
    expect(okRes.txnCleared).toBe(true);
    expect(storage.map.has('run.k')).toBe(false);
    expect(storage.map.has(SETTLEMENT_TXN_STORAGE_KEY)).toBe(false);
  });
});

describe('[R160-6][P1] src/save/unlockGoals.ts — revoked Proxy, throwing getters, and 10M sparse array DoS hardening', () => {
  it('never throws or returns NaN on revoked Proxy inputs (codex, content, meta, nested fields)', () => {
    const revokedCodex = makeRevokedProxy() as unknown as CodexSnapshot;
    const revokedContent = makeRevokedProxy() as unknown as ContentPack;
    const revokedMeta = makeRevokedProxy() as unknown as MetaProgress;

    for (const args of [
      [revokedCodex, CONTENT_PACK, null],
      [null, revokedContent, null],
      [null, CONTENT_PACK, revokedMeta],
      [revokedCodex, revokedContent, revokedMeta],
      [{ entries: makeRevokedProxy() }, CONTENT_PACK, null],
      [null, CONTENT_PACK, { codex: makeRevokedProxy(), bestFloor: 2 }],
      [null, { ...CONTENT_PACK, species: makeRevokedProxy() }, null],
      [null, { ...CONTENT_PACK, relics: makeRevokedProxy() }, null],
      [null, { ...CONTENT_PACK, unlockRules: makeRevokedProxy() }, null],
      [null, { ...CONTENT_PACK, difficulties: makeRevokedProxy() }, null],
    ] as const) {
      let goal: ReturnType<typeof resolveNextSettlementUnlockGoal> | undefined;
      expect(() => {
        goal = resolveNextSettlementUnlockGoal(
          args[0] as CodexSnapshot | null,
          args[1] as ContentPack | null,
          args[2] as MetaProgress | null,
        );
      }).not.toThrow();
      if (goal !== null && goal !== undefined) {
        expect(Number.isSafeInteger(goal.remaining)).toBe(true);
        expect(goal.label).not.toContain('NaN');
      }
    }
  });

  it('does not invoke arbitrary throwing getters via object spread in sanitizePack and handles throwing getters on codex/meta/pack/rules', () => {
    // Unknown extra throwing getter on content pack (catches `{ ...base }` spread!)
    const packWithExtraTrap = makeThrowingGetterObject(['unrelatedHostileTrap'], {
      ...(CONTENT_PACK as unknown as Record<string, unknown>),
    }) as unknown as ContentPack;
    let extraTrapGoal: ReturnType<typeof resolveNextSettlementUnlockGoal> | undefined;
    expect(() => {
      extraTrapGoal = resolveNextSettlementUnlockGoal(null, packWithExtraTrap, null);
    }).not.toThrow();
    expect(extraTrapGoal).not.toBeNull();
    expect(extraTrapGoal?.label).not.toContain('NaN');

    // Throwing getters on core pack sections
    const hostilePackSections = makeThrowingGetterObject([
      'version',
      'species',
      'skills',
      'affixes',
      'relics',
      'encounters',
      'unlockRules',
      'difficulties',
      'defaultStarterSpeciesIds',
    ]) as unknown as ContentPack;
    expect(() => resolveNextSettlementUnlockGoal(null, hostilePackSections, null)).not.toThrow();

    // Throwing getters on meta fields & codex entries
    const hostileMeta = makeThrowingGetterObject(['bestFloor', 'runsCompleted', 'codex']) as unknown as MetaProgress;
    const hostileCodex = makeThrowingGetterObject(['entries']) as unknown as CodexSnapshot;
    const hostileEntriesProxy = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error('ownKeys boom');
        },
        get() {
          throw new Error('entry get boom');
        },
      },
    );
    const throwingEntryObj: Record<string, unknown> = {};
    Object.defineProperty(throwingEntryObj, 'echo_eave', {
      enumerable: true,
      get() {
        throw new Error('echo_eave getter boom');
      },
    });
    const throwingPactedEntry = {
      echo_eave: makeThrowingGetterObject(['pactedCount']),
    };

    expect(() => resolveNextSettlementUnlockGoal(hostileCodex, CONTENT_PACK, hostileMeta)).not.toThrow();
    expect(() =>
      resolveNextSettlementUnlockGoal(
        { entries: hostileEntriesProxy } as unknown as CodexSnapshot,
        CONTENT_PACK,
        hostileMeta,
      ),
    ).not.toThrow();
    expect(() =>
      resolveNextSettlementUnlockGoal(
        { entries: throwingEntryObj } as unknown as CodexSnapshot,
        CONTENT_PACK,
        null,
      ),
    ).not.toThrow();
    expect(() =>
      resolveNextSettlementUnlockGoal(
        { entries: throwingPactedEntry } as unknown as CodexSnapshot,
        CONTENT_PACK,
        null,
      ),
    ).not.toThrow();

    // Throwing getters inside rule / species / relic items
    const hostileRule = makeThrowingGetterObject(['title'], {
      id: 'rule_throwing_title',
      order: 1,
      reward: { kind: 'starter_species', speciesId: 'seal_stele' },
      condition: { kind: 'codex_bound_count', count: 2 },
    });
    const packWithHostileItems = {
      ...CONTENT_PACK,
      species: [
        makeThrowingGetterObject(['id', 'clan', 'name']),
        ...CONTENT_PACK.species,
      ],
      relics: [
        makeThrowingGetterObject(['id', 'name']),
        ...CONTENT_PACK.relics,
      ],
      unlockRules: [
        makeThrowingGetterObject(['id', 'reward', 'condition']),
        hostileRule,
      ],
    } as unknown as ContentPack;
    let itemGoal: ReturnType<typeof resolveNextSettlementUnlockGoal> | undefined;
    expect(() => {
      itemGoal = resolveNextSettlementUnlockGoal(null, packWithHostileItems, null);
    }).not.toThrow();
    expect(itemGoal?.id).toBe('rule_throwing_title');
    expect(itemGoal?.title).toBe('碑印兽');
    expect(Number.isSafeInteger(itemGoal!.remaining)).toBe(true);
  });

  it('handles 10M sparse arrays in content.species/relics/skills/affixes/encounters/unlockRules/difficulties in bounded time without OOM or hang', () => {
    const sparseSpecies = new Array<unknown>(10_000_000);
    sparseSpecies[0] = CONTENT_PACK.species[0];
    sparseSpecies[1] = CONTENT_PACK.species[1];
    let tailAccessed = false;
    Object.defineProperty(sparseSpecies, 9_999_999, {
      enumerable: true,
      get() {
        tailAccessed = true;
        throw new Error('unbounded sparse tail scan');
      },
    });
    const sparseRelics = new Array<unknown>(10_000_000);
    sparseRelics[0] = CONTENT_PACK.relics[0];
    const sparseSkills = new Array<unknown>(10_000_000);
    const sparseAffixes = new Array<unknown>(10_000_000);
    const sparseEncounters = new Array<unknown>(10_000_000);
    const sparseRules = new Array<unknown>(10_000_000);
    const sparseDiffs = new Array<unknown>(10_000_000);
    const sparseStarters = new Array<unknown>(10_000_000);

    const sparsePack = {
      ...CONTENT_PACK,
      species: sparseSpecies,
      relics: sparseRelics,
      skills: sparseSkills,
      affixes: sparseAffixes,
      encounters: sparseEncounters,
      unlockRules: sparseRules,
      difficulties: sparseDiffs,
      defaultStarterSpeciesIds: sparseStarters,
    } as unknown as ContentPack;

    const start = Date.now();
    let result: ReturnType<typeof resolveNextSettlementUnlockGoal> | undefined;
    expect(() => {
      result = resolveNextSettlementUnlockGoal(null, sparsePack, null);
    }).not.toThrow();
    const elapsedMs = Date.now() - start;
    expect(tailAccessed).toBe(false);
    expect(elapsedMs).toBeLessThan(100);
    expect(result).toBeNull();
  });

  it('preserves valid settlement unlock goal resolution round-trip', () => {
    const run = createRun(20261220, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const goal = resolveNextSettlementUnlockGoal(run.codex, CONTENT_PACK, null);
    expect(goal).not.toBeNull();
    expect(goal?.id).toBe('starter_seal_stele');
    expect(Number.isSafeInteger(goal!.remaining)).toBe(true);
    expect(goal!.remaining).toBeGreaterThanOrEqual(1);
    expect(goal!.label).not.toContain('NaN');
  });
});

describe('[R160-7a-save][P1] src/save/storage.ts & src/save/browserModes.ts — fail-closed hardening', () => {
  it('computePreRunBaselineHash fails closed on null/primitive/revoked Proxy/throwing getters/10M sparse arrays and preserves valid 16-hex hash', () => {
    const validBaseline: RunPreRunBaseline = {
      bestFloor: 3,
      unlockedRelicIds: ['relic_night_lantern'],
      unboundStarterIds: ['echo_eave'],
    };
    const validHash = computePreRunBaselineHash('0123456789abcdef', validBaseline);
    expect(validHash).toMatch(/^[0-9a-f]{16}$/);
    expect(computePreRunBaselineHash('0123456789abcdef', { ...validBaseline })).toBe(validHash);

    const sparse10M = new Array<string>(10_000_000);
    sparse10M[0] = 'relic_night_lantern';

    const throwingElemArr: unknown[] = ['ok'];
    Object.defineProperty(throwingElemArr, 0, {
      enumerable: true,
      get() {
        throw new Error('array elem boom');
      },
    });

    const hostileCases: ReadonlyArray<readonly [unknown, unknown]> = [
      [null, null],
      [undefined, undefined],
      ['0123456789abcdef', null],
      ['0123456789abcdef', undefined],
      ['0123456789abcdef', 123],
      ['0123456789abcdef', []],
      ['0123456789abcdef', makeRevokedProxy()],
      [makeRevokedProxy(), validBaseline],
      [Symbol('hash'), validBaseline],
      ['0123456789abcdef', makeThrowingGetterObject(['bestFloor'], validBaseline as unknown as Record<string, unknown>)],
      ['0123456789abcdef', makeThrowingGetterObject(['unlockedRelicIds'], validBaseline as unknown as Record<string, unknown>)],
      ['0123456789abcdef', makeThrowingGetterObject(['unboundStarterIds'], validBaseline as unknown as Record<string, unknown>)],
      ['0123456789abcdef', { ...validBaseline, unlockedRelicIds: makeRevokedProxy() }],
      ['0123456789abcdef', { ...validBaseline, unboundStarterIds: makeRevokedProxy() }],
      ['0123456789abcdef', { ...validBaseline, unlockedRelicIds: sparse10M }],
      ['0123456789abcdef', { ...validBaseline, unlockedRelicIds: throwingElemArr }],
      ['0123456789abcdef', { ...validBaseline, unlockedRelicIds: [Symbol('r')] }],
    ];

    const start = Date.now();
    for (const [h, baseline] of hostileCases) {
      let out: string | undefined;
      expect(() => {
        out = computePreRunBaselineHash(h as string, baseline as RunPreRunBaseline);
      }).not.toThrow();
      expect(out).toBe('');
    }
    expect(Date.now() - start).toBeLessThan(500);
  });

  it('resolveBootPlan fails closed on null/primitive/revoked Proxy/throwing getters across all parameters and preserves valid resume/fresh flows', () => {
    const defaultMeta = createDefaultMetaProgress(CONTENT_PACK);
    const validQuery = parseBootQuery('');
    const validMetaRes: LoadResult<MetaProgress> = { status: 'ok', data: defaultMeta };
    const activeRun = createRun(20261220, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const validRunPayload: RunSavePayload = {
      schemaVersion: 1,
      savedAt: 1700000000000,
      stateHash: stateHash(activeRun),
      state: activeRun,
    };
    const validRunRes: LoadResult<RunSavePayload> = { status: 'ok', data: validRunPayload };
    const validDefaults = {
      defaultSeed: 20260309,
      defaultFloors: 5,
      authoritativeTotalSpecies: CONTENT_PACK.species.length,
      content: CONTENT_PACK,
    };

    // Hostile top-level null / primitive / revoked Proxy / throwing getters
    const hostileCalls: ReadonlyArray<readonly [unknown, unknown, unknown, unknown, unknown?]> = [
      [null, null, null, null],
      [undefined, undefined, undefined, undefined],
      [123, 'meta', [], 456],
      [makeRevokedProxy(), validMetaRes, validRunRes, validDefaults],
      [validQuery, makeRevokedProxy(), validRunRes, validDefaults],
      [validQuery, validMetaRes, makeRevokedProxy(), validDefaults],
      [validQuery, validMetaRes, validRunRes, makeRevokedProxy()],
      [validQuery, validMetaRes, validRunRes, validDefaults, makeRevokedProxy()],
      [makeThrowingGetterObject(['freshMeta', 'explicitSeed', 'explicitFloors', 'forceResume']), validMetaRes, validRunRes, validDefaults],
      [validQuery, makeThrowingGetterObject(['status', 'data', 'reason']), validRunRes, validDefaults],
      [validQuery, validMetaRes, makeThrowingGetterObject(['status', 'data']), validDefaults],
      [validQuery, validMetaRes, validRunRes, makeThrowingGetterObject(['defaultSeed', 'defaultFloors', 'storage', 'authoritativeTotalSpecies', 'content'])],
      // Nested hostile payloads
      [validQuery, { status: 'ok', data: makeRevokedProxy() }, { status: 'empty', reason: 'not_found' }, validDefaults],
      [validQuery, { status: 'ok', data: makeThrowingGetterObject(['codex', 'unlockedRelicIds']) }, { status: 'empty', reason: 'not_found' }, validDefaults],
      [validQuery, { status: 'ok', data: { ...defaultMeta, codex: makeRevokedProxy() } }, { status: 'empty', reason: 'not_found' }, validDefaults],
      [validQuery, validMetaRes, { status: 'ok', data: makeRevokedProxy() }, validDefaults],
      [validQuery, validMetaRes, { status: 'ok', data: { state: makeRevokedProxy() } }, validDefaults],
      [validQuery, validMetaRes, { status: 'ok', data: { state: makeThrowingGetterObject(['seed', 'maxFloors', 'codex', 'difficultyId', 'startingRelicIds']) } }, validDefaults],
    ];

    for (const [q, m, r, d, s] of hostileCalls) {
      let plan: ReturnType<typeof resolveBootPlan> | undefined;
      expect(() => {
        plan = resolveBootPlan(
          q as BootQueryOptions,
          m as LoadResult<MetaProgress>,
          r as LoadResult<RunSavePayload>,
          d as Parameters<typeof resolveBootPlan>[3],
          s as StorageLike | null | undefined,
        );
      }).not.toThrow();
      expect(plan).toBeDefined();
      expect(Number.isSafeInteger(plan!.seed)).toBe(true);
      expect(Number.isSafeInteger(plan!.maxFloors)).toBe(true);
      expect(plan!.maxFloors).toBeGreaterThanOrEqual(1);
    }

    // Verify all-null fails closed on persistence flags
    const allNullPlan = resolveBootPlan(
      null as unknown as BootQueryOptions,
      null as unknown as LoadResult<MetaProgress>,
      null as unknown as LoadResult<RunSavePayload>,
      null as unknown as Parameters<typeof resolveBootPlan>[3],
    );
    expect(allNullPlan.mode).toBe('fresh');
    expect(allNullPlan.resumedState).toBeNull();
    expect(allNullPlan.persistRun).toBe(false);
    expect(allNullPlan.persistMeta).toBe(false);

    // 10M sparse startingRelicIds on resumed state does not hang and fails closed
    const sparseRelics = new Array<string>(10_000_000);
    sparseRelics[0] = 'relic_night_lantern';
    const sparseStateRunRes = {
      status: 'ok' as const,
      data: {
        ...validRunPayload,
        state: {
          ...activeRun,
          startingRelicIds: sparseRelics,
        } as unknown as RunState,
      },
    };
    const t0 = Date.now();
    const sparsePlan = resolveBootPlan(validQuery, validMetaRes, sparseStateRunRes, validDefaults);
    expect(Date.now() - t0).toBeLessThan(500);
    expect(sparsePlan.mode).toBe('fresh');
    expect(sparsePlan.notice).toBe('run_degraded');

    // Valid round-trip resume
    const resumed = resolveBootPlan(validQuery, validMetaRes, validRunRes, validDefaults);
    expect(resumed.mode).toBe('resume');
    expect(resumed.resumedState?.seed).toBe(20261220);
    expect(resumed.notice).toBe('resumed');
    expect(resumed.persistRun).toBe(true);
    expect(resumed.persistMeta).toBe(true);
  });

  it('buildBrowserRunModeLoadoutPatch guards missing/null explicitOverrides, revoked Proxy, and throwing getters without throwing while preserving valid modes', () => {
    // Missing explicitOverrides (`{}`) — previously crashed!
    expect(buildBrowserRunModeLoadoutPatch({} as unknown as BrowserRunModeFlags)).toEqual({});
    expect(
      buildBrowserRunModeLoadoutPatch({} as unknown as BrowserRunModeFlags, {
        trapMode: true,
        vaultMode: true,
      }),
    ).toEqual({
      trapMode: true,
      vaultMode: true,
    });

    // Partial flags with missing/null explicitOverrides
    expect(
      buildBrowserRunModeLoadoutPatch({
        shrineChoiceMode: true,
        explicitOverrides: null,
      } as unknown as BrowserRunModeFlags),
    ).toEqual({ shrineChoiceMode: true });

    // Hostile flags: primitives, Array, revoked Proxy, throwing getters, revoked explicitOverrides
    const hostileFlags: readonly unknown[] = [
      42,
      'legacy',
      Symbol('flags'),
      [],
      makeRevokedProxy(),
      makeThrowingGetterObject(['explicitOverrides']),
      { explicitOverrides: makeRevokedProxy() },
      { explicitOverrides: 123 },
      { explicitOverrides: [] },
    ];
    for (const flags of hostileFlags) {
      let patch: ReturnType<typeof buildBrowserRunModeLoadoutPatch> | undefined;
      expect(() => {
        patch = buildBrowserRunModeLoadoutPatch(flags as BrowserRunModeFlags, {
          trapMode: true,
        });
      }).not.toThrow();
      expect(patch).toEqual({});
    }

    // Throwing getter on individual flag or override key degrades safely without throwing
    const throwingSingleFlag = makeThrowingGetterObject(['shrineChoiceMode'], {
      trapMode: true,
      explicitOverrides: {},
    });
    expect(
      buildBrowserRunModeLoadoutPatch(throwingSingleFlag as unknown as BrowserRunModeFlags),
    ).toEqual({ trapMode: true });

    const throwingOverrideKey = {
      explicitOverrides: makeThrowingGetterObject(['trapMode']),
    };
    expect(
      buildBrowserRunModeLoadoutPatch(throwingOverrideKey as unknown as BrowserRunModeFlags, {
        trapMode: true,
        vaultMode: true,
      }),
    ).toEqual({ vaultMode: true });

    // Hostile prevState (revoked Proxy / throwing getter)
    expect(() =>
      buildBrowserRunModeLoadoutPatch(
        BROWSER_PREVIEW_RUN_MODE_FLAGS,
        makeRevokedProxy() as Parameters<typeof buildBrowserRunModeLoadoutPatch>[1],
      ),
    ).not.toThrow();
    expect(
      buildBrowserRunModeLoadoutPatch(
        BROWSER_PREVIEW_RUN_MODE_FLAGS,
        makeThrowingGetterObject(['trapMode'], { vaultMode: true }) as Parameters<
          typeof buildBrowserRunModeLoadoutPatch
        >[1],
      ),
    ).toEqual({ vaultMode: true });

    // Valid round-trips preserved 100%
    const expectedAll11 = {
      shrineChoiceMode: true,
      sanctuaryMode: true,
      vaultMode: true,
      trapMode: true,
      floorThemeMode: true,
      dedupeFloorEncounters: true,
      battleRewardMode: true,
      relicSynergyMode: true,
      eliteTrialMode: true,
      altarMode: true,
      secretRoomMode: true,
    };
    expect(buildBrowserRunModeLoadoutPatch(undefined)).toEqual(expectedAll11);
    expect(buildBrowserRunModeLoadoutPatch(null)).toEqual(expectedAll11);
    expect(buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS)).toEqual(expectedAll11);
    expect(buildBrowserRunModeLoadoutPatch(BROWSER_PREVIEW_RUN_MODE_FLAGS)).toEqual({});
    const trapDisabled = resolveBrowserRunModeFlags('?trap=0');
    expect(
      buildBrowserRunModeLoadoutPatch(trapDisabled, {
        trapMode: true,
        vaultMode: true,
      }).trapMode,
    ).toBeUndefined();
  });
});

describe('[R160 R2 Red-Team Findings] RT-1..RT-4 fail-closed regression guards', () => {
  it('[R160-4-RT-1][P1] recoverPendingSettlementTxn rejects non-function inspectCurrentMeta/inspectCurrentRun BEFORE any storage I/O or txn deletion', () => {
    const map = new Map<string, string>([
      [SETTLEMENT_TXN_STORAGE_KEY, '{corrupt_json_that_must_not_be_deleted'],
      ['meta.k', '{"runs":1}'],
      ['run.k', '{"active":true}'],
    ]);
    let getCalls = 0;
    let setCalls = 0;
    let removeCalls = 0;
    const trackedStorage: AtomicStorageLike = {
      getItem(key: string): string | null {
        getCalls += 1;
        return map.get(key) ?? null;
      },
      setItem(key: string, value: string): void {
        setCalls += 1;
        map.set(key, value);
      },
      removeItem(key: string): void {
        removeCalls += 1;
        map.delete(key);
      },
    };

    const validInspectMeta = () => ({ status: 'ok' as const, metaHash: 'metahash00000001' });
    const validInspectRun = () => ({ exists: true, stateHash: 'runhash00000001' });
    const badFns: readonly unknown[] = [undefined, null, 123, 'fn', {}, [], Symbol('fn')];

    for (const bad of badFns) {
      const r1 = recoverPendingSettlementTxn({
        storage: trackedStorage,
        metaKey: 'meta.k',
        runKey: 'run.k',
        inspectCurrentMeta: bad as RecoverSettlementTxnOptions['inspectCurrentMeta'],
        inspectCurrentRun: validInspectRun,
      });
      expect(r1).toEqual({ status: 'none', reason: 'invalid_options' });

      const r2 = recoverPendingSettlementTxn({
        storage: trackedStorage,
        metaKey: 'meta.k',
        runKey: 'run.k',
        inspectCurrentMeta: validInspectMeta,
        inspectCurrentRun: bad as RecoverSettlementTxnOptions['inspectCurrentRun'],
      });
      expect(r2).toEqual({ status: 'none', reason: 'invalid_options' });
    }

    // Zero storage reads/writes/deletes and corrupt txn slot remains untouched
    expect(getCalls).toBe(0);
    expect(setCalls).toBe(0);
    expect(removeCalls).toBe(0);
    expect(map.get(SETTLEMENT_TXN_STORAGE_KEY)).toBe('{corrupt_json_that_must_not_be_deleted');
    expect(map.get('meta.k')).toBe('{"runs":1}');
    expect(map.get('run.k')).toBe('{"active":true}');
  });

  it('[R160-7a-RT-2][P1] resolveBootPlan short-circuits on hostile query/defaults/defaults.content with fail-closed fresh plan and ZERO clearRunSave mutations', () => {
    const defaultMeta = createDefaultMetaProgress(CONTENT_PACK);
    const baseRun = createRun(20261221, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    // Non-standard / custom-pack run that would fail unlock check against default CONTENT_PACK
    const customRun: RunState = {
      ...baseRun,
      difficultyId: 'custom_pack_only_diff' as RunState['difficultyId'],
      startingRelicIds: ['relic_night_lantern'],
    };
    const customRunPayload: RunSavePayload = {
      schemaVersion: 1,
      savedAt: 1700000000000,
      stateHash: stateHash(customRun),
      state: customRun,
    };
    const validQuery = parseBootQuery('?resume=1');
    const validMetaOk: LoadResult<MetaProgress> = { status: 'ok', data: defaultMeta };
    const validMetaEmpty: LoadResult<MetaProgress> = { status: 'empty', reason: 'not_found' };
    const validRunRes: LoadResult<RunSavePayload> = { status: 'ok', data: customRunPayload };

    const makeTrackedStorage = () => {
      const map = new Map<string, string>([
        [RUN_STORAGE_KEY, '{"preserved":"custom-pack-run"}'],
        [`${RUN_STORAGE_KEY}.bak`, '{"preserved":"backup"}'],
      ]);
      let removeCalls = 0;
      let setCalls = 0;
      const storage: StorageLike = {
        getItem: (k: string) => map.get(k) ?? null,
        setItem: (k: string, v: string) => {
          setCalls += 1;
          map.set(k, v);
        },
        removeItem: (k: string) => {
          removeCalls += 1;
          map.delete(k);
        },
      };
      return { map, storage, getRemoveCalls: () => removeCalls, getSetCalls: () => setCalls };
    };

    const hostileCases: ReadonlyArray<{
      readonly label: string;
      readonly query: unknown;
      readonly meta: LoadResult<MetaProgress>;
      readonly makeDefaults: (storage: StorageLike) => unknown;
      readonly expectedSeed: number;
      readonly expectedFloors: number;
    }> = [
      {
        label: 'defaults.content = revoked Proxy (meta ok)',
        query: validQuery,
        meta: validMetaOk,
        makeDefaults: (storage) => ({
          defaultSeed: 777,
          defaultFloors: 5,
          content: makeRevokedProxy(),
          storage,
        }),
        expectedSeed: 777,
        expectedFloors: 5,
      },
      {
        label: 'defaults.content = revoked Proxy (meta empty not_found)',
        query: parseBootQuery(''),
        meta: validMetaEmpty,
        makeDefaults: (storage) => ({
          defaultSeed: 888,
          defaultFloors: 4,
          content: makeRevokedProxy(),
          storage,
        }),
        expectedSeed: 888,
        expectedFloors: 4,
      },
      {
        label: 'defaults.content = null',
        query: parseBootQuery(''),
        meta: validMetaOk,
        makeDefaults: (storage) => ({
          defaultSeed: 999,
          defaultFloors: 5,
          content: null,
          storage,
        }),
        expectedSeed: 999,
        expectedFloors: 5,
      },
      {
        label: 'defaults.content = primitive / array',
        query: parseBootQuery(''),
        meta: validMetaOk,
        makeDefaults: (storage) => ({
          defaultSeed: 555,
          defaultFloors: 5,
          content: [],
          storage,
        }),
        expectedSeed: 555,
        expectedFloors: 5,
      },
      {
        label: 'hostile query = revoked Proxy with valid defaults + storage',
        query: makeRevokedProxy(),
        meta: validMetaOk,
        makeDefaults: (storage) => ({
          defaultSeed: 333,
          defaultFloors: 5,
          content: CONTENT_PACK,
          storage,
        }),
        expectedSeed: 333,
        expectedFloors: 5,
      },
      {
        label: 'hostile query = throwing getter with valid defaults + storage',
        query: makeThrowingGetterObject(['forceResume']),
        meta: validMetaOk,
        makeDefaults: (storage) => ({
          defaultSeed: 444,
          defaultFloors: 6,
          content: CONTENT_PACK,
          storage,
        }),
        expectedSeed: 444,
        expectedFloors: 6,
      },
      {
        label: 'hostile defaults = revoked Proxy with explicit storage argument',
        query: validQuery,
        meta: validMetaOk,
        makeDefaults: () => makeRevokedProxy(),
        expectedSeed: 1,
        expectedFloors: 5,
      },
    ];

    for (const tc of hostileCases) {
      const tracked = makeTrackedStorage();
      const plan = resolveBootPlan(
        tc.query as BootQueryOptions,
        tc.meta,
        validRunRes,
        tc.makeDefaults(tracked.storage) as Parameters<typeof resolveBootPlan>[3],
        tracked.storage,
      );
      expect(plan, tc.label).toEqual({
        mode: 'fresh',
        resumedState: null,
        seed: tc.expectedSeed,
        maxFloors: tc.expectedFloors,
        initialCodex: undefined,
        initialUnlockedRelicIds: undefined,
        metaLoaded: false,
        persistRun: false,
        persistMeta: false,
        notice: 'none',
      });
      expect(tracked.getRemoveCalls(), `${tc.label}: removeCalls`).toBe(0);
      expect(tracked.getSetCalls(), `${tc.label}: setCalls`).toBe(0);
      expect(tracked.map.get(RUN_STORAGE_KEY), `${tc.label}: run slot preserved`).toBe(
        '{"preserved":"custom-pack-run"}',
      );
    }
  });

  it('[R160-4-RT-3][P2] loadWithShadowBackupFallback normalizes invalid/hostile classifyResult return values to non_recoverable_corruption without .bak fallback', () => {
    const storage = makeMemoryStorage();
    storage.map.set('slot.cls', '{"v":1}');
    storage.map.set('slot.cls.bak', '{"v":0}');

    const bogusClassifications: readonly unknown[] = [
      makeRevokedProxy(),
      Symbol('cls'),
      null,
      undefined,
      123,
      'bogus_classification',
      '__proto__',
      {},
      [],
    ];

    for (const bogus of bogusClassifications) {
      const out = loadWithShadowBackupFallback({
        storage,
        primaryKey: 'slot.cls',
        parseAndValidate: (raw: string) => ({ status: 'ok', raw }),
        classifyResult: () => bogus as ReturnType<LoadWithShadowBackupOptions<unknown>['classifyResult']>,
      });
      expect(out.recoveredFromBackup).toBe(false);
      expect(out.primaryHealed).toBe(false);
      expect(out.primaryClassification).toBe('non_recoverable_corruption');
    }
    expect(storage.map.get('slot.cls')).toBe('{"v":1}');
  });

  it('[R160-4-RT-4][P2] executeTransactionalSettlement and recoverPendingSettlementTxn fail closed on explicit txnKey: null instead of redirecting to Slot 0 nightcodex.txn.v1', () => {
    const storage = makeMemoryStorage();
    const validTxnId = computeSettlementFingerprint({
      runStateHash: 'runhash00000001',
      seed: 42,
      floor: 5,
      phase: 'victory',
      tick: 50,
      metaHashAfter: 'metahash00000002',
    });
    const slot0TxnRaw = JSON.stringify({
      schemaVersion: SETTLEMENT_TXN_SCHEMA_VERSION,
      txnId: validTxnId,
      runStateHash: 'runhash00000001',
      metaHashBefore: 'metahash00000001',
      metaHashAfter: 'metahash00000002',
      phase: 'meta_committed',
      createdAt: 1700000000000,
    });
    storage.map.set(SETTLEMENT_TXN_STORAGE_KEY, slot0TxnRaw);
    storage.map.set('slot1.meta', '{"runs":0}');
    storage.map.set('slot1.run', '{"active":true}');

    // executeTransactionalSettlement with explicit txnKey: null MUST fail closed & leave Slot 0 txn untouched
    const execRes = executeTransactionalSettlement({
      storage,
      metaKey: 'slot1.meta',
      runKey: 'slot1.run',
      txnKey: null as unknown as string,
      txnId: validTxnId,
      runStateHash: 'runhash00000001',
      metaHashBefore: 'metahash00000001',
      metaHashAfter: 'metahash00000002',
      metaPayload: '{"runs":1}',
      createdAt: 1700000000001,
    });
    expect(execRes.ok).toBe(false);
    expect(execRes.reason).toBe('invalid_txn_input');
    expect(execRes.metaWritten).toBe(false);
    expect(execRes.runCleared).toBe(false);
    expect(storage.map.get(SETTLEMENT_TXN_STORAGE_KEY)).toBe(slot0TxnRaw);
    expect(storage.map.get('slot1.meta')).toBe('{"runs":0}');
    expect(storage.map.get('slot1.run')).toBe('{"active":true}');

    // recoverPendingSettlementTxn with explicit txnKey: null MUST fail closed & leave Slot 0 txn untouched
    const recRes = recoverPendingSettlementTxn({
      storage,
      metaKey: 'slot1.meta',
      runKey: 'slot1.run',
      txnKey: null as unknown as string,
      inspectCurrentMeta: () => ({ status: 'ok', metaHash: 'metahash00000002' }),
      inspectCurrentRun: () => ({ exists: true, stateHash: 'runhash00000001' }),
    });
    expect(recRes).toEqual({ status: 'none', reason: 'invalid_keys' });
    expect(storage.map.get(SETTLEMENT_TXN_STORAGE_KEY)).toBe(slot0TxnRaw);
    expect(storage.map.get('slot1.run')).toBe('{"active":true}');
  });
});
