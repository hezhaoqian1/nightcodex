import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  buildChronicleEntryFromRunState,
  cloneChronicleEntries,
  cloneChronicleEntry,
  cloneDifficultyClearRecord,
  cloneDifficultyRecords,
  containsUnsafeOwnKey,
  hasOnlyAllowedKeys,
  isConsistentDifficultyRecords,
  isConsistentRunChronicle,
  isPlainRecord,
  isValidChronicleEntry,
  isValidDifficultyClearRecord,
  isValidDifficultyRecords,
  isValidRunChronicle,
  isValidSafeIdArray,
  mergeChronicleEntries,
  mergeDifficultyRecords,
  readBoundedArrayLength,
  recordRunChronicleEntry,
  sanitizeChronicleForMeta,
  sanitizeDifficultyRecordsForMeta,
  updateDifficultyRecords,
  type DifficultyClearRecord,
  type DifficultyRecordsMap,
  type RunChronicleEntry,
} from '../src/save/chronicleCore';
import {
  buildHubRunLoadout,
  buildUnlockedRuleMap,
  cloneHubLastRunSummary,
  cloneMetaUnlockNotices,
  createDefaultMetaProgress,
  evaluateMetaProgress,
  mergeCodexMonotonic,
  resolveValidSelectedDifficultyId,
  resolveValidSelectedStarterIds,
  resolveValidSelectedStartingRelicId,
  settleRunToMeta,
  updateHubSelection,
  type HubLastRunSummary,
  type MetaProgress,
  type MetaUnlockNotice,
} from '../src/save/progression';
import {
  exportMetaBackupCode,
  importMetaBackupCode,
  isConsistentHubLastRunSummary,
  isConsistentMetaUnlockNotice,
  isValidCodexSnapshot,
  isValidCustomContentPackStructure,
  isValidHubLastRunSummary,
  isValidMetaProgress,
  isValidMetaUnlockNotice,
  isValidMetaUnlockNotices,
  mergeMetaProgressMonotonic,
  normalizeValidatedMetaProgress,
  resolveEffectiveKnownSets,
  summarizeMetaChronicle,
} from '../src/save/chronicle';
import {
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  commitSettledRunToStorage,
  hasNewRelics,
  loadMetaSave,
  mergeMetaFromRun,
  saveMetaProgress,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import { createRun, type CodexSnapshot, type ContentPack, type RunState } from '../src/sim/index';

const HUGE_SPARSE_LEN = 100_000_000;

function makeRevokedProxy<T extends object = Record<string, unknown>>(target?: T): T {
  const { proxy, revoke } = Proxy.revocable((target ?? {}) as T, {});
  revoke();
  return proxy;
}

function makeRevokedArrayProxy<T = unknown>(target: T[] = []): T[] {
  const { proxy, revoke } = Proxy.revocable(target, {});
  revoke();
  return proxy;
}

function makeThrowingOwnKeysProxy<T extends object = Record<string, unknown>>(target?: T): T {
  return new Proxy((target ?? {}) as T, {
    ownKeys() {
      throw new Error('boom_ownKeys');
    },
  });
}

function makeThrowingProtoProxy<T extends object = Record<string, unknown>>(target?: T): T {
  return new Proxy((target ?? {}) as T, {
    getPrototypeOf() {
      throw new Error('boom_proto');
    },
  });
}

function makeThrowingDescriptorProxy<T extends object = Record<string, unknown>>(target?: T): T {
  return new Proxy((target ?? {}) as T, {
    getOwnPropertyDescriptor() {
      throw new Error('boom_desc');
    },
  });
}

function makeThrowingGetProxy<T extends object = Record<string, unknown>>(target?: T): T {
  return new Proxy((target ?? {}) as T, {
    get() {
      throw new Error('boom_get');
    },
  });
}

function makeThrowingGetterObject(prop = 'evil'): Record<string, unknown> {
  const obj: Record<string, unknown> = {};
  Object.defineProperty(obj, prop, {
    enumerable: true,
    configurable: true,
    get() {
      throw new Error(`boom_getter_${prop}`);
    },
  });
  return obj;
}

function withThrowingGetter<T extends object>(base: T, prop: string): Record<string, unknown> {
  const obj: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  Object.defineProperty(obj, prop, {
    enumerable: true,
    configurable: true,
    get() {
      throw new Error(`boom_getter_${prop}`);
    },
  });
  return obj;
}

function makeThrowingArrayElement(index = 0): unknown[] {
  const arr: unknown[] = [];
  Object.defineProperty(arr, index, {
    enumerable: true,
    configurable: true,
    get() {
      throw new Error(`boom_elem_${String(index)}`);
    },
  });
  return arr;
}

function makeHugeSparseArray<T>(length = HUGE_SPARSE_LEN, firstItem?: T): T[] {
  const arr: T[] = [];
  if (firstItem !== undefined) {
    arr[0] = firstItem;
  }
  arr.length = length;
  return arr;
}

function makeBaseMeta(): MetaProgress {
  const base = createDefaultMetaProgress(CONTENT_PACK);
  return {
    ...base,
    bestFloor: 5,
    runsCompleted: 2,
    runsAttempted: 4,
    codex: {
      entries: {
        echo_eave: {
          speciesId: 'echo_eave',
          seenCount: 3,
          pactedCount: 1,
          discoveredAffixes: [CONTENT_PACK.affixes[0]!.id],
        },
        corrode_moss: {
          speciesId: 'corrode_moss',
          seenCount: 2,
          pactedCount: 1,
          discoveredAffixes: [],
        },
      },
      pactedSpeciesCount: 2,
      totalSpeciesCount: CONTENT_PACK.species.length,
      globalBonusBp: Math.floor((2 * 1000) / CONTENT_PACK.species.length),
    },
    unlockedRelicIds: [CONTENT_PACK.relics[0]!.id],
  };
}

function makeValidChronicleEntry(runNumber = 1): RunChronicleEntry {
  return {
    runNumber,
    seed: 15000 + runNumber,
    difficulty: 'standard',
    outcome: 'victory',
    maxFloor: 3,
    turns: 24,
    defeatedCount: 5,
    bondedCount: 1,
    partySpeciesIds: ['echo_eave', 'corrode_moss'],
    relicIds: [CONTENT_PACK.relics[0]!.id],
    recordedOrder: runNumber,
  };
}

function makeValidDifficultyRecord(): DifficultyClearRecord {
  return {
    runs: 2,
    victories: 1,
    currentStreak: 1,
    bestStreak: 1,
    bestFloor: 3,
    fastestVictoryTurns: 24,
  };
}

function makeTerminalRunState(phase: 'victory' | 'gameover' = 'victory'): RunState {
  const base = createRun(15001, {
    starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
    content: CONTENT_PACK,
  });
  return {
    ...base,
    phase,
    floor: 3,
    tick: 30,
    stats: {
      ...base.stats,
      maxFloorReached: 3,
      battlesWon: 4,
      stepsTaken: 30,
      pactsSucceeded: 1,
    },
  };
}

describe('R150 Core Audit [AUD-12A-5][P1]: chronicleCore & progression revoked/throwing Proxy fail-closed hardening', () => {
  describe('1. isPlainRecord, hasOnlyAllowedKeys, & readBoundedArrayLength', () => {
    it('isPlainRecord fails closed (false, never throws) on revoked Proxy, throwing-proto Proxy, throwing-descriptor Proxy, and non-plain objects', () => {
      const revokedObj = makeRevokedProxy();
      const revokedArr = makeRevokedArrayProxy();
      const throwingProto = makeThrowingProtoProxy();
      const throwingDesc = makeThrowingDescriptorProxy();
      const sparse = makeHugeSparseArray();

      expect(() => isPlainRecord(revokedObj)).not.toThrow();
      expect(isPlainRecord(revokedObj)).toBe(false);

      expect(() => isPlainRecord(revokedArr)).not.toThrow();
      expect(isPlainRecord(revokedArr)).toBe(false);

      expect(() => isPlainRecord(throwingProto)).not.toThrow();
      expect(isPlainRecord(throwingProto)).toBe(false);

      expect(() => isPlainRecord(throwingDesc)).not.toThrow();
      expect(isPlainRecord(throwingDesc)).toBe(false);

      expect(isPlainRecord(sparse)).toBe(false);
      expect(isPlainRecord(null)).toBe(false);
      expect(isPlainRecord(undefined)).toBe(false);
      expect(isPlainRecord(new Date())).toBe(false);
      expect(isPlainRecord(new Map())).toBe(false);
      expect(isPlainRecord({})).toBe(true);
      expect(isPlainRecord(Object.create(null))).toBe(true);
    });

    it('hasOnlyAllowedKeys fails closed (false, never throws) on revoked Proxy, throwing-ownKeys Proxy, and throwing-descriptor Proxy', () => {
      const allowed = new Set(['a', 'b']);
      expect(() => hasOnlyAllowedKeys(makeRevokedProxy(), allowed)).not.toThrow();
      expect(hasOnlyAllowedKeys(makeRevokedProxy(), allowed)).toBe(false);

      expect(() => hasOnlyAllowedKeys(makeThrowingOwnKeysProxy({ a: 1 }), allowed)).not.toThrow();
      expect(hasOnlyAllowedKeys(makeThrowingOwnKeysProxy({ a: 1 }), allowed)).toBe(false);

      expect(() =>
        hasOnlyAllowedKeys(makeThrowingDescriptorProxy({ a: 1 }), allowed),
      ).not.toThrow();
      expect(hasOnlyAllowedKeys(makeThrowingDescriptorProxy({ a: 1 }), allowed)).toBe(false);

      expect(hasOnlyAllowedKeys({ a: 1, b: 2 }, allowed)).toBe(true);
      expect(hasOnlyAllowedKeys({ a: 1, c: 3 }, allowed)).toBe(false);
    });

    it('readBoundedArrayLength fails closed (null, never throws) on revoked array Proxy and huge sparse arrays', () => {
      expect(readBoundedArrayLength(makeRevokedArrayProxy(), 100)).toBeNull();
      expect(readBoundedArrayLength(makeRevokedProxy(), 100)).toBeNull();
      expect(readBoundedArrayLength(makeHugeSparseArray(), 4096)).toBeNull();
    });
  });

  describe('2. containsUnsafeOwnKey fail-closed (returns true = unsafe, never throws)', () => {
    it('returns true (unsafe) on revoked Proxies, throwing-ownKeys Proxies, throwing-proto Proxies, throwing-descriptor Proxies, throwing getters, and throwing array elements', () => {
      // Exact verified repros from [AUD-12A-5]
      expect(() => containsUnsafeOwnKey(makeThrowingOwnKeysProxy())).not.toThrow();
      expect(containsUnsafeOwnKey(makeThrowingOwnKeysProxy())).toBe(true);

      expect(() => containsUnsafeOwnKey(makeThrowingGetterObject('evil'))).not.toThrow();
      expect(containsUnsafeOwnKey(makeThrowingGetterObject('evil'))).toBe(true);

      expect(() => containsUnsafeOwnKey(makeRevokedProxy())).not.toThrow();
      expect(containsUnsafeOwnKey(makeRevokedProxy())).toBe(true);

      expect(() => containsUnsafeOwnKey(makeRevokedArrayProxy())).not.toThrow();
      expect(containsUnsafeOwnKey(makeRevokedArrayProxy())).toBe(true);

      expect(() => containsUnsafeOwnKey(makeThrowingArrayElement(0))).not.toThrow();
      expect(containsUnsafeOwnKey(makeThrowingArrayElement(0))).toBe(true);

      expect(() => containsUnsafeOwnKey(makeThrowingProtoProxy())).not.toThrow();
      expect(containsUnsafeOwnKey(makeThrowingProtoProxy())).toBe(true);

      expect(() => containsUnsafeOwnKey(makeThrowingDescriptorProxy())).not.toThrow();
      expect(containsUnsafeOwnKey(makeThrowingDescriptorProxy())).toBe(true);

      // Nested inside objects and arrays
      expect(containsUnsafeOwnKey({ nested: makeRevokedProxy() })).toBe(true);
      expect(containsUnsafeOwnKey({ nested: [makeRevokedProxy()] })).toBe(true);
      expect(containsUnsafeOwnKey({ nested: makeThrowingOwnKeysProxy() })).toBe(true);
      expect(containsUnsafeOwnKey({ nested: makeThrowingGetterObject('boom') })).toBe(true);
      expect(containsUnsafeOwnKey({ nested: makeThrowingArrayElement(0) })).toBe(true);
      expect(containsUnsafeOwnKey([1, [makeThrowingOwnKeysProxy()]])).toBe(true);
      expect(containsUnsafeOwnKey([1, { nested: makeThrowingGetterObject('x') }])).toBe(true);
      expect(containsUnsafeOwnKey(makeThrowingGetProxy({ a: 1 }))).toBe(true);
      expect(containsUnsafeOwnKey(makeThrowingDescriptorProxy(['a']))).toBe(true);

      // Array Proxy whose length succeeds but getOwnPropertyDescriptor throws during index loop
      let descCalls = 0;
      const lateThrowDescArr = new Proxy(['a'], {
        getOwnPropertyDescriptor(t, p) {
          descCalls += 1;
          // Allow initial 3 own-key checks (__proto__, constructor, prototype), then throw on index '0'
          if (descCalls > 3) {
            throw new Error('boom_index_desc');
          }
          return Reflect.getOwnPropertyDescriptor(t, p);
        },
      });
      expect(containsUnsafeOwnKey(lateThrowDescArr)).toBe(true);
    });

    it('fails closed on self-revoking Proxies during key or array iteration and on hostile sparse arrays or bad depth', () => {
      // Object Proxy that revokes itself on reading key 'a' before key 'b' is read
      const { proxy: selfRevokingObj, revoke: revokeObj } = Proxy.revocable(
        { a: 1, b: 2 },
        {
          get(target, prop, receiver) {
            if (prop === 'a') {
              revokeObj();
            }
            return Reflect.get(target, prop, receiver);
          },
        },
      );
      expect(() => containsUnsafeOwnKey(selfRevokingObj)).not.toThrow();
      expect(containsUnsafeOwnKey(selfRevokingObj)).toBe(true);

      // Array Proxy that revokes itself on reading index 0 before index 1 is checked
      const { proxy: selfRevokingArr, revoke: revokeArr } = Proxy.revocable(['ok', 'boom'], {
        get(target, prop, receiver) {
          if (prop === '0') {
            revokeArr();
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      expect(() => containsUnsafeOwnKey(selfRevokingArr)).not.toThrow();
      expect(containsUnsafeOwnKey(selfRevokingArr)).toBe(true);

      // Non-enumerable throwing getter on __proto__ must be rejected without invoking getter
      let protoGetterCalled = false;
      const hiddenProtoObj = {};
      Object.defineProperty(hiddenProtoObj, '__proto__', {
        enumerable: false,
        configurable: true,
        get() {
          protoGetterCalled = true;
          throw new Error('must_not_run');
        },
      });
      expect(containsUnsafeOwnKey(hiddenProtoObj)).toBe(true);
      expect(protoGetterCalled).toBe(false);

      // Huge sparse 1e8 array rejected O(1)
      const t0 = performance.now();
      expect(containsUnsafeOwnKey(makeHugeSparseArray())).toBe(true);
      expect(performance.now() - t0).toBeLessThan(250);

      // Invalid depths fail closed
      expect(containsUnsafeOwnKey({ ok: 1 }, Number.NaN)).toBe(true);
      expect(containsUnsafeOwnKey({ ok: 1 }, -1)).toBe(true);
      expect(containsUnsafeOwnKey({ ok: 1 }, Number.POSITIVE_INFINITY)).toBe(true);

      // Clean objects pass
      expect(containsUnsafeOwnKey({ ok: 1, list: ['a', { b: 2 }] })).toBe(false);
    });
  });

  describe('3. chronicleCore.ts sibling validators, cloners, sanitizers, updaters, mergers, & builders', () => {
    it('validators (isValidSafeIdArray, isValidChronicleEntry, isValidRunChronicle, isValidDifficultyClearRecord, isValidDifficultyRecords, isConsistent*) fail closed without throwing', () => {
      const revoked = makeRevokedProxy();
      const revokedArr = makeRevokedArrayProxy();
      const throwingOwnKeys = makeThrowingOwnKeysProxy(makeValidChronicleEntry());
      const throwingEntryGetter = withThrowingGetter(makeValidChronicleEntry(), 'runNumber');
      const throwingRecGetter = withThrowingGetter(makeValidDifficultyRecord(), 'runs');
      const throwingDiffMapGetter = makeThrowingGetterObject('standard');
      const throwingArrElem = makeThrowingArrayElement(0);
      const sparse = makeHugeSparseArray();

      const t0 = performance.now();
      expect(isValidSafeIdArray(revokedArr)).toBe(false);
      expect(isValidSafeIdArray(throwingArrElem)).toBe(false);
      expect(isValidSafeIdArray(makeThrowingDescriptorProxy(['echo_eave']))).toBe(false);
      expect(isValidSafeIdArray(sparse)).toBe(false);

      expect(isValidChronicleEntry(revoked)).toBe(false);
      expect(isValidChronicleEntry(throwingOwnKeys)).toBe(false);
      expect(isValidChronicleEntry(throwingEntryGetter)).toBe(false);
      expect(isValidChronicleEntry(sparse)).toBe(false);

      expect(isValidRunChronicle(revokedArr)).toBe(false);
      expect(isValidRunChronicle([revoked])).toBe(false);
      expect(isValidRunChronicle(throwingArrElem)).toBe(false);
      expect(isValidRunChronicle([throwingEntryGetter])).toBe(false);
      expect(isValidRunChronicle(sparse)).toBe(false);

      expect(isValidDifficultyClearRecord(revoked)).toBe(false);
      expect(isValidDifficultyClearRecord(makeThrowingOwnKeysProxy(makeValidDifficultyRecord()))).toBe(
        false,
      );
      expect(isValidDifficultyClearRecord(throwingRecGetter)).toBe(false);

      expect(isValidDifficultyRecords(revoked)).toBe(false);
      expect(isValidDifficultyRecords(makeThrowingOwnKeysProxy({ standard: makeValidDifficultyRecord() }))).toBe(
        false,
      );
      expect(isValidDifficultyRecords(throwingDiffMapGetter)).toBe(false);
      expect(isValidDifficultyRecords({ standard: revoked })).toBe(false);
      expect(isValidDifficultyRecords({ standard: throwingRecGetter })).toBe(false);

      expect(
        isConsistentRunChronicle(revokedArr as unknown as readonly RunChronicleEntry[], 5, 2, 4),
      ).toBe(false);
      expect(
        isConsistentRunChronicle(
          throwingArrElem as unknown as readonly RunChronicleEntry[],
          5,
          2,
          4,
        ),
      ).toBe(false);
      expect(
        isConsistentRunChronicle(
          [withThrowingGetter(makeValidChronicleEntry(), 'maxFloor') as unknown as RunChronicleEntry],
          5,
          2,
          4,
        ),
      ).toBe(false);
      expect(
        isConsistentRunChronicle(
          [makeRevokedProxy<RunChronicleEntry>()],
          5,
          2,
          4,
        ),
      ).toBe(false);
      expect(
        isConsistentRunChronicle(sparse as unknown as readonly RunChronicleEntry[], 5, 2, 4),
      ).toBe(false);

      expect(
        isConsistentDifficultyRecords(revoked as unknown as DifficultyRecordsMap, 5, 2, 4),
      ).toBe(false);
      expect(
        isConsistentDifficultyRecords(
          throwingDiffMapGetter as unknown as DifficultyRecordsMap,
          5,
          2,
          4,
        ),
      ).toBe(false);
      expect(
        isConsistentDifficultyRecords(
          { standard: throwingRecGetter as unknown as DifficultyClearRecord },
          5,
          2,
          4,
        ),
      ).toBe(false);
      expect(performance.now() - t0).toBeLessThan(250);
    });

    it('cloners, sanitizers, recordRunChronicleEntry, updateDifficultyRecords, and mergers fail closed cleanly without throwing', () => {
      const validEntry = makeValidChronicleEntry(1);
      const validEntry2 = makeValidChronicleEntry(2);
      const validRec = makeValidDifficultyRecord();
      const revoked = makeRevokedProxy();
      const revokedArr = makeRevokedArrayProxy();
      const throwingOwnKeysEntry = makeThrowingOwnKeysProxy(validEntry);
      const throwingGetterEntry = withThrowingGetter(validEntry, 'partySpeciesIds');
      const throwingArrElem = makeThrowingArrayElement(0);
      const sparse = makeHugeSparseArray();

      const t0 = performance.now();

      // Cloners never throw and fail closed on hostile inputs
      expect(isValidChronicleEntry(cloneChronicleEntry(revoked as unknown as RunChronicleEntry))).toBe(
        false,
      );
      expect(
        isValidChronicleEntry(
          cloneChronicleEntry(throwingGetterEntry as unknown as RunChronicleEntry),
        ),
      ).toBe(false);
      expect(() =>
        cloneChronicleEntries(throwingArrElem as unknown as readonly RunChronicleEntry[]),
      ).not.toThrow();
      expect(
        isValidDifficultyClearRecord(
          cloneDifficultyClearRecord(revoked as unknown as DifficultyClearRecord),
        ),
      ).toBe(false);
      expect(
        cloneDifficultyRecords(revoked as unknown as DifficultyRecordsMap),
      ).toEqual({});
      expect(() =>
        cloneDifficultyRecords(makeThrowingGetterObject('standard') as unknown as DifficultyRecordsMap),
      ).not.toThrow();

      // Sanitizers drop hostile entries while preserving valid siblings
      expect(
        sanitizeChronicleForMeta(
          [revoked, throwingOwnKeysEntry, throwingGetterEntry, validEntry],
          5,
          2,
          4,
        ),
      ).toEqual([validEntry]);
      expect(sanitizeChronicleForMeta(revokedArr, 5, 2, 4)).toBeUndefined();
      expect(sanitizeChronicleForMeta(throwingArrElem, 5, 2, 4)).toEqual([]);
      expect(sanitizeChronicleForMeta(sparse, 5, 2, 4)).toBeUndefined();

      expect(sanitizeDifficultyRecordsForMeta(revoked, 5, 2, 4)).toBeUndefined();
      expect(
        sanitizeDifficultyRecordsForMeta(makeThrowingGetterObject('standard'), 5, 2, 4),
      ).toEqual({});
      expect(
        sanitizeDifficultyRecordsForMeta(
          {
            standard: validRec,
            ashen: revoked,
            abyssal: withThrowingGetter(validRec, 'runs'),
          },
          5,
          2,
          4,
        ),
      ).toEqual({ standard: validRec });

      // recordRunChronicleEntry rejects revoked, throwing-ownKeys, and throwing-getter entry / prev
      expect(
        recordRunChronicleEntry([validEntry], revoked as unknown as RunChronicleEntry),
      ).toEqual([validEntry]);
      expect(
        recordRunChronicleEntry([validEntry], throwingOwnKeysEntry as unknown as RunChronicleEntry),
      ).toEqual([validEntry]);
      expect(
        recordRunChronicleEntry([validEntry], throwingGetterEntry as unknown as RunChronicleEntry),
      ).toEqual([validEntry]);
      expect(
        recordRunChronicleEntry(
          revokedArr as unknown as readonly RunChronicleEntry[],
          validEntry2,
        ),
      ).toEqual([validEntry2]);
      expect(
        recordRunChronicleEntry(
          throwingArrElem as unknown as readonly RunChronicleEntry[],
          validEntry2,
        ),
      ).toEqual([validEntry2]);
      expect(
        recordRunChronicleEntry(
          sparse as unknown as readonly RunChronicleEntry[],
          validEntry2,
        ),
      ).toEqual([validEntry2]);

      // updateDifficultyRecords fails closed on hostile prevRecords / update / bounds
      expect(() =>
        updateDifficultyRecords(revoked as unknown as DifficultyRecordsMap, {
          difficulty: 'standard',
          outcome: 'victory',
          maxFloor: 3,
          turns: 20,
        }),
      ).not.toThrow();
      expect(
        updateDifficultyRecords(
          { standard: validRec },
          revoked as unknown as Parameters<typeof updateDifficultyRecords>[1],
          revoked as unknown as Parameters<typeof updateDifficultyRecords>[2],
        ),
      ).toEqual({ standard: validRec });

      // Mergers fail closed cleanly
      expect(
        mergeChronicleEntries(
          [revoked as unknown as RunChronicleEntry, validEntry],
          throwingArrElem as unknown as readonly RunChronicleEntry[],
        ),
      ).toEqual([validEntry]);
      expect(
        mergeDifficultyRecords(
          revoked as unknown as DifficultyRecordsMap,
          { standard: validRec, ashen: revoked as unknown as DifficultyClearRecord },
        ),
      ).toEqual({ standard: validRec });
      expect(
        mergeDifficultyRecords(
          makeThrowingGetterObject('standard') as unknown as DifficultyRecordsMap,
          { standard: validRec },
        ),
      ).toEqual({ standard: validRec });

      expect(performance.now() - t0).toBeLessThan(250);
    });

    it('buildChronicleEntryFromRunState never throws on revoked, throwing-ownKeys, throwing-getter, or sparse 1e8 RunState/params and always returns a valid RunChronicleEntry', () => {
      const revokedState = makeRevokedProxy<RunState>();
      const revokedParams = makeRevokedProxy<Parameters<typeof buildChronicleEntryFromRunState>[1]>();
      const throwingOwnKeysState = makeThrowingOwnKeysProxy(makeTerminalRunState('victory'));
      const throwingGetterState = makeThrowingGetProxy(makeTerminalRunState('gameover'));
      const sparseState = makeHugeSparseArray() as unknown as RunState;
      const nestedHostileState = {
        ...makeTerminalRunState('gameover'),
        stats: makeThrowingGetterObject('deathCause'),
        party: { members: makeThrowingArrayElement(0) },
        relics: makeHugeSparseArray(),
        battle: { enemies: makeRevokedArrayProxy() },
        dungeon: {
          encounters: makeThrowingArrayElement(0),
          playerPos: makeRevokedProxy(),
        },
        codex: { entries: makeRevokedProxy() },
      } as unknown as RunState;

      const t0 = performance.now();
      const cases = [
        buildChronicleEntryFromRunState(revokedState, {
          runNumber: 1,
          difficulty: 'standard',
          floorReached: 2,
        }),
        buildChronicleEntryFromRunState(makeTerminalRunState('victory'), revokedParams),
        buildChronicleEntryFromRunState(throwingOwnKeysState, {
          runNumber: 2,
          difficulty: 'standard',
          floorReached: 3,
        }),
        buildChronicleEntryFromRunState(throwingGetterState, {
          runNumber: 3,
          difficulty: 'standard',
          floorReached: 3,
        }),
        buildChronicleEntryFromRunState(sparseState, {
          runNumber: 4,
          difficulty: 'standard',
          floorReached: 1,
        }),
        buildChronicleEntryFromRunState(nestedHostileState, {
          runNumber: 5,
          difficulty: 'standard',
          floorReached: 3,
          knownSpeciesIds: makeRevokedProxy<ReadonlySet<string>>(new Set()),
        }),
      ];
      expect(performance.now() - t0).toBeLessThan(250);

      for (const entry of cases) {
        expect(isValidChronicleEntry(entry)).toBe(true);
      }
    });
  });

  describe('4. progression.ts fail-closed hardening (evaluateMetaProgress, mergeCodexMonotonic, settleRunToMeta, updateHubSelection, buildHubRunLoadout, cloners)', () => {
    it('evaluateMetaProgress fails closed on revoked, throwing-ownKeys, throwing-getter, and sparse 1e8 meta & content', () => {
      const revokedMeta = makeRevokedProxy<MetaProgress>();
      const revokedPack = makeRevokedProxy<ContentPack>();
      const throwingOwnKeysMeta = makeThrowingOwnKeysProxy(makeBaseMeta());
      const throwingGetterMeta = makeThrowingGetProxy(makeBaseMeta());
      const sparseMeta = makeHugeSparseArray() as unknown as MetaProgress;
      const nestedHostileMeta = {
        ...makeBaseMeta(),
        codex: {
          entries: makeThrowingOwnKeysProxy({
            echo_eave: makeThrowingGetterObject('pactedCount'),
          }),
        },
      } as unknown as MetaProgress;
      const nestedRevokedEntriesMeta = {
        ...makeBaseMeta(),
        codex: { entries: makeRevokedProxy() },
      } as unknown as MetaProgress;
      const nestedThrowingEntryMeta = {
        ...makeBaseMeta(),
        codex: {
          entries: withThrowingGetter({ echo_eave: makeRevokedProxy() }, 'corrode_moss'),
        },
      } as unknown as MetaProgress;

      const t0 = performance.now();
      for (const meta of [
        revokedMeta,
        throwingOwnKeysMeta,
        throwingGetterMeta,
        sparseMeta,
        nestedHostileMeta,
        nestedRevokedEntriesMeta,
        nestedThrowingEntryMeta,
      ]) {
        const res = evaluateMetaProgress(meta, CONTENT_PACK);
        expect(res.unlockedDifficultyIds).toContain('standard');
        expect(res.unlockedStarterIds.length).toBeGreaterThanOrEqual(1);
      }

      const resRevokedPack = evaluateMetaProgress(makeBaseMeta(), revokedPack);
      expect(resRevokedPack.unlockedDifficultyIds).toContain('standard');

      const resHostilePack = evaluateMetaProgress(
        makeBaseMeta(),
        makeThrowingGetProxy(CONTENT_PACK),
      );
      expect(resHostilePack.unlockedDifficultyIds).toContain('standard');
      expect(performance.now() - t0).toBeLessThan(250);
    });

    it('mergeCodexMonotonic fails closed on revoked, throwing-ownKeys, throwing-getter, and sparse 1e8 prev/incoming codex', () => {
      const revoked = makeRevokedProxy<CodexSnapshot>();
      const validCodex = makeBaseMeta().codex;
      const throwingEntriesCodex = {
        entries: makeThrowingOwnKeysProxy({ echo_eave: { pactedCount: 1, seenCount: 1 } }),
        pactedSpeciesCount: 1,
        totalSpeciesCount: CONTENT_PACK.species.length,
        globalBonusBp: 0,
      } as unknown as CodexSnapshot;
      const throwingGetterCodex = {
        entries: withThrowingGetter(
          { corrode_moss: makeThrowingGetProxy({ pactedCount: 1, seenCount: 1 }) },
          'echo_eave',
        ),
        pactedSpeciesCount: 1,
        totalSpeciesCount: CONTENT_PACK.species.length,
        globalBonusBp: 0,
      } as unknown as CodexSnapshot;
      const sparseAffixesCodex = {
        entries: {
          echo_eave: {
            speciesId: 'echo_eave',
            seenCount: 2,
            pactedCount: 1,
            discoveredAffixes: makeHugeSparseArray(HUGE_SPARSE_LEN, CONTENT_PACK.affixes[0]!.id),
          },
        },
        pactedSpeciesCount: 1,
        totalSpeciesCount: CONTENT_PACK.species.length,
        globalBonusBp: 0,
      } as unknown as CodexSnapshot;

      const t0 = performance.now();
      expect(mergeCodexMonotonic(revoked, revoked).pactedSpeciesCount).toBe(0);
      expect(mergeCodexMonotonic(revoked, validCodex).pactedSpeciesCount).toBe(2);
      expect(mergeCodexMonotonic(validCodex, revoked).pactedSpeciesCount).toBe(2);
      expect(mergeCodexMonotonic(throwingEntriesCodex, throwingGetterCodex).pactedSpeciesCount).toBe(0);
      expect(mergeCodexMonotonic(validCodex, throwingEntriesCodex).pactedSpeciesCount).toBe(2);
      expect(mergeCodexMonotonic(undefined, sparseAffixesCodex).entries['echo_eave']?.discoveredAffixes).toEqual([]);
      expect(
        mergeCodexMonotonic(
          validCodex,
          validCodex,
          null,
          makeRevokedProxy<{ readonly knownSpeciesIds?: ReadonlySet<string> }>(),
        ).pactedSpeciesCount,
      ).toBe(2);
      expect(performance.now() - t0).toBeLessThan(250);
    });

    it('settleRunToMeta never throws on revoked, throwing-ownKeys, throwing-getter, or sparse 1e8 prevMeta, terminalState, content, or options', () => {
      const revokedMeta = makeRevokedProxy<MetaProgress>();
      const revokedState = makeRevokedProxy<RunState>();
      const revokedPack = makeRevokedProxy<ContentPack>();
      const revokedOptions = makeRevokedProxy<{
        readonly alreadyCountedAttempt?: boolean;
        readonly recordedOrder?: number;
      }>();
      const terminalVictory = makeTerminalRunState('victory');
      const nonTerminal = createRun(15002, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });

      const t0 = performance.now();
      const results: MetaProgress[] = [
        settleRunToMeta(revokedMeta, terminalVictory, CONTENT_PACK),
        settleRunToMeta(makeBaseMeta(), revokedState, CONTENT_PACK),
        settleRunToMeta(revokedMeta, revokedState, revokedPack, revokedOptions),
        settleRunToMeta(makeThrowingGetProxy(makeBaseMeta()), terminalVictory, CONTENT_PACK),
        settleRunToMeta(makeBaseMeta(), makeThrowingGetProxy(terminalVictory), CONTENT_PACK),
        settleRunToMeta(makeThrowingOwnKeysProxy(makeBaseMeta()), terminalVictory, CONTENT_PACK),
        settleRunToMeta(
          makeHugeSparseArray() as unknown as MetaProgress,
          makeHugeSparseArray() as unknown as RunState,
          CONTENT_PACK,
        ),
        settleRunToMeta(revokedMeta, nonTerminal, CONTENT_PACK),
        settleRunToMeta(makeThrowingGetProxy(makeBaseMeta()), nonTerminal, CONTENT_PACK),
        settleRunToMeta(
          { ...makeBaseMeta(), lastRunSummary: makeRevokedProxy<HubLastRunSummary>() },
          nonTerminal,
          CONTENT_PACK,
        ),
        settleRunToMeta(
          {
            ...makeBaseMeta(),
            chronicle: [
              makeRevokedProxy<RunChronicleEntry>(),
              makeThrowingOwnKeysProxy(makeValidChronicleEntry()),
            ],
            difficultyRecords: makeThrowingGetterObject('standard') as unknown as DifficultyRecordsMap,
          },
          {
            ...terminalVictory,
            relics: makeHugeSparseArray() as unknown as RunState['relics'],
            codex: makeRevokedProxy<CodexSnapshot>(),
            stats: makeThrowingGetProxy(terminalVictory.stats),
          },
          CONTENT_PACK,
        ),
      ];
      expect(performance.now() - t0).toBeLessThan(250);

      for (const meta of results) {
        expect(isValidMetaProgress(meta, { content: CONTENT_PACK })).toBe(true);
      }
    });

    it('updateHubSelection, buildHubRunLoadout, createDefaultMetaProgress, and summary/notice cloners fail closed without throwing', () => {
      const revokedMeta = makeRevokedProxy<MetaProgress>();
      const revokedPack = makeRevokedProxy<ContentPack>();
      const throwingOwnKeysMeta = makeThrowingOwnKeysProxy(makeBaseMeta());
      const throwingGetterMeta = makeThrowingGetProxy(makeBaseMeta());

      const t0 = performance.now();
      expect(() => updateHubSelection(revokedMeta, {}, CONTENT_PACK)).not.toThrow();
      expect(updateHubSelection(revokedMeta, {}, CONTENT_PACK).ok).toBe(true);
      expect(() =>
        updateHubSelection(
          makeBaseMeta(),
          makeRevokedProxy<Parameters<typeof updateHubSelection>[1]>(),
          revokedPack,
        ),
      ).not.toThrow();
      expect(() =>
        updateHubSelection(
          { ...makeBaseMeta(), lastRunUnlocks: makeRevokedArrayProxy<MetaUnlockNotice>() },
          { starterIds: ['echo_eave'] },
          CONTENT_PACK,
        ),
      ).not.toThrow();
      expect(() =>
        updateHubSelection(throwingOwnKeysMeta, { starterIds: ['echo_eave'] }, CONTENT_PACK),
      ).not.toThrow();
      expect(() =>
        updateHubSelection(throwingGetterMeta, { starterIds: ['echo_eave'] }, CONTENT_PACK),
      ).not.toThrow();
      expect(
        updateHubSelection(
          makeBaseMeta(),
          { starterIds: makeThrowingArrayElement(0) as unknown as readonly string[] },
          CONTENT_PACK,
        ),
      ).toEqual({ ok: false, reason: 'duplicate_or_invalid_starter' });
      expect(
        updateHubSelection(
          makeBaseMeta(),
          makeThrowingGetterObject('starterIds') as Parameters<typeof updateHubSelection>[1],
          CONTENT_PACK,
        ),
      ).toEqual({ ok: false, reason: 'duplicate_or_invalid_starter' });
      expect(
        updateHubSelection(
          makeBaseMeta(),
          makeThrowingGetterObject('startingRelicId') as Parameters<typeof updateHubSelection>[1],
          CONTENT_PACK,
        ),
      ).toEqual({ ok: false, reason: 'locked_or_unknown_relic' });
      expect(
        updateHubSelection(
          makeBaseMeta(),
          makeThrowingGetterObject('difficultyId') as Parameters<typeof updateHubSelection>[1],
          CONTENT_PACK,
        ),
      ).toEqual({ ok: false, reason: 'locked_or_unknown_difficulty' });

      const loadout1 = buildHubRunLoadout(revokedMeta, revokedPack);
      expect(loadout1.starterParty.length).toBeGreaterThanOrEqual(1);
      const loadout2 = buildHubRunLoadout(
        throwingGetterMeta,
        CONTENT_PACK,
        makeRevokedProxy<NonNullable<Parameters<typeof buildHubRunLoadout>[2]>>(),
      );
      expect(loadout2.starterParty.length).toBeGreaterThanOrEqual(1);

      const defaultMeta = createDefaultMetaProgress(revokedPack);
      expect(isValidMetaProgress(defaultMeta, { content: CONTENT_PACK })).toBe(true);

      const badSummaryClone = cloneHubLastRunSummary(makeRevokedProxy<HubLastRunSummary>());
      expect(isValidHubLastRunSummary(badSummaryClone)).toBe(false);
      expect(
        cloneMetaUnlockNotices(makeThrowingArrayElement(0) as unknown as readonly MetaUnlockNotice[]),
      ).toEqual([]);
      expect(
        cloneMetaUnlockNotices([makeRevokedProxy<MetaUnlockNotice>()]),
      ).toEqual([]);
      expect(performance.now() - t0).toBeLessThan(250);
    });
  });

  describe('5. End-to-end save/meta entry points (isValidMetaProgress, exportMetaBackupCode, summarizeMetaChronicle, mergeMetaFromRun, mergeMetaProgressMonotonic, normalizeValidatedMetaProgress)', () => {
    it('isValidMetaProgress & exportMetaBackupCode reject top-level and nested revoked/throwing/sparse inputs cleanly without throwing', () => {
      const base = makeBaseMeta();
      const hostileMetas: readonly unknown[] = [
        makeRevokedProxy(),
        makeRevokedArrayProxy(),
        makeThrowingOwnKeysProxy(base),
        makeThrowingProtoProxy(base),
        makeThrowingDescriptorProxy(base),
        makeThrowingGetterObject('evil'),
        makeHugeSparseArray(),
        { ...base, codex: makeRevokedProxy() },
        { ...base, codex: { ...base.codex, entries: makeThrowingOwnKeysProxy(base.codex.entries) } },
        { ...base, codex: { ...base.codex, entries: makeThrowingGetterObject('echo_eave') } },
        { ...base, unlockedRelicIds: makeRevokedArrayProxy() },
        { ...base, unlockedRelicIds: makeThrowingArrayElement(0) },
        { ...base, chronicle: [makeRevokedProxy()] },
        { ...base, chronicle: [makeThrowingOwnKeysProxy(makeValidChronicleEntry())] },
        { ...base, chronicle: makeThrowingArrayElement(0) },
        { ...base, difficultyRecords: makeRevokedProxy() },
        { ...base, difficultyRecords: makeThrowingOwnKeysProxy({ standard: makeValidDifficultyRecord() }) },
        { ...base, difficultyRecords: makeThrowingGetterObject('standard') },
        { ...base, lastRunSummary: makeRevokedProxy() },
        { ...base, lastRunUnlocks: [makeRevokedProxy()] },
      ];

      const t0 = performance.now();
      for (const candidate of hostileMetas) {
        expect(() =>
          isValidMetaProgress(candidate, { content: CONTENT_PACK }),
        ).not.toThrow();
        expect(isValidMetaProgress(candidate, { content: CONTENT_PACK })).toBe(false);

        expect(() =>
          exportMetaBackupCode(candidate as MetaProgress, { content: CONTENT_PACK }),
        ).not.toThrow();
        expect(
          exportMetaBackupCode(candidate as MetaProgress, { content: CONTENT_PACK }),
        ).toEqual({ ok: false, reason: 'invalid_meta' });
      }
      // Revoked options.content and revoked options object also fail closed
      expect(
        isValidMetaProgress(base, { content: makeRevokedProxy<ContentPack>() }),
      ).toBe(false);
      expect(
        isValidMetaProgress(
          base,
          makeRevokedProxy<NonNullable<Parameters<typeof isValidMetaProgress>[1]>>(),
        ),
      ).toBe(false);
      expect(
        exportMetaBackupCode(base, { content: makeRevokedProxy<ContentPack>() }),
      ).toEqual({ ok: false, reason: 'invalid_meta' });
      expect(
        exportMetaBackupCode(
          base,
          makeRevokedProxy<NonNullable<Parameters<typeof exportMetaBackupCode>[1]>>(),
        ),
      ).toEqual({ ok: false, reason: 'invalid_meta' });
      expect(performance.now() - t0).toBeLessThan(250);
    });

    it('summarizeMetaChronicle fails closed on revoked top-level meta and nested revoked/throwing/sparse fields', () => {
      const base = makeBaseMeta();
      const t0 = performance.now();

      const fromRevoked = summarizeMetaChronicle(makeRevokedProxy<MetaProgress>(), CONTENT_PACK);
      expect(fromRevoked.totalRuns).toBe(0);
      expect(fromRevoked.recentRuns).toEqual([]);

      const fromRevokedPack = summarizeMetaChronicle(base, makeRevokedProxy<ContentPack>());
      expect(fromRevokedPack.totalRuns).toBe(base.runsAttempted);

      const fromThrowingOwnKeys = summarizeMetaChronicle(
        makeThrowingOwnKeysProxy(base),
        CONTENT_PACK,
      );
      expect(fromThrowingOwnKeys.totalRuns).toBe(base.runsAttempted);

      const fromThrowingGetter = summarizeMetaChronicle(
        makeThrowingGetProxy(base),
        CONTENT_PACK,
      );
      expect(fromThrowingGetter.totalRuns).toBe(0);
      expect(fromThrowingGetter.recentRuns).toEqual([]);

      const fromSparse = summarizeMetaChronicle(
        makeHugeSparseArray() as unknown as MetaProgress,
        CONTENT_PACK,
      );
      expect(fromSparse.totalRuns).toBe(0);

      const fromNestedHostile = summarizeMetaChronicle(
        {
          ...base,
          codex: { ...base.codex, entries: makeThrowingOwnKeysProxy() } as unknown as CodexSnapshot,
          chronicle: [
            makeRevokedProxy<RunChronicleEntry>(),
            makeThrowingOwnKeysProxy(makeValidChronicleEntry()),
            makeValidChronicleEntry(2),
          ],
          difficultyRecords: makeRevokedProxy<DifficultyRecordsMap>(),
        },
        CONTENT_PACK,
      );
      expect(fromNestedHostile.recentRuns).toEqual([makeValidChronicleEntry(2)]);
      expect(performance.now() - t0).toBeLessThan(250);
    });

    it('mergeMetaFromRun, mergeMetaProgressMonotonic, & normalizeValidatedMetaProgress fail closed on revoked/throwing/sparse inputs', () => {
      const base = makeBaseMeta();
      const run = createRun(15003, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      const t0 = performance.now();

      // mergeMetaFromRun with top-level revoked/throwing/sparse prev, RunState, and options
      expect(() =>
        mergeMetaFromRun(base, makeRevokedProxy<RunState>(), { content: CONTENT_PACK }),
      ).not.toThrow();
      expect(() =>
        mergeMetaFromRun(makeRevokedProxy<MetaProgress>(), run, { content: CONTENT_PACK }),
      ).not.toThrow();
      expect(() =>
        mergeMetaFromRun(
          makeThrowingGetProxy(base),
          makeThrowingOwnKeysProxy(run),
          makeRevokedProxy<NonNullable<Parameters<typeof mergeMetaFromRun>[2]>>(),
        ),
      ).not.toThrow();
      expect(() =>
        mergeMetaFromRun(
          makeHugeSparseArray() as unknown as MetaProgress,
          makeHugeSparseArray() as unknown as RunState,
          { content: makeRevokedProxy<ContentPack>() },
        ),
      ).not.toThrow();
      expect(() =>
        mergeMetaFromRun(
          {
            ...base,
            codex: makeRevokedProxy<CodexSnapshot>(),
            chronicle: [makeRevokedProxy<RunChronicleEntry>()],
            difficultyRecords: makeRevokedProxy<DifficultyRecordsMap>(),
          },
          run,
          { content: CONTENT_PACK },
        ),
      ).not.toThrow();

      // mergeMetaProgressMonotonic with top-level revoked/throwing/sparse existing, incoming, and content
      for (const hostile of [
        makeRevokedProxy<MetaProgress>(),
        makeThrowingOwnKeysProxy(base),
        makeThrowingGetProxy(base),
        makeHugeSparseArray() as unknown as MetaProgress,
      ]) {
        expect(
          isValidMetaProgress(
            mergeMetaProgressMonotonic(hostile, base, CONTENT_PACK),
            { content: CONTENT_PACK },
          ),
        ).toBe(true);
        expect(
          isValidMetaProgress(
            mergeMetaProgressMonotonic(base, hostile, CONTENT_PACK),
            { content: CONTENT_PACK },
          ),
        ).toBe(true);
      }
      expect(
        isValidMetaProgress(
          mergeMetaProgressMonotonic(
            makeRevokedProxy<MetaProgress>(),
            makeRevokedProxy<MetaProgress>(),
            makeRevokedProxy<ContentPack>(),
          ),
          { content: CONTENT_PACK },
        ),
      ).toBe(true);

      // mergeMetaProgressMonotonic with nested hostile fields
      const merged = mergeMetaProgressMonotonic(
        {
          ...base,
          codex: {
            ...base.codex,
            entries: makeThrowingOwnKeysProxy(),
          } as unknown as CodexSnapshot,
          chronicle: [makeRevokedProxy<RunChronicleEntry>()],
          difficultyRecords: makeRevokedProxy<DifficultyRecordsMap>(),
          lastRunSummary: makeRevokedProxy<HubLastRunSummary>(),
          lastRunUnlocks: [makeRevokedProxy<MetaUnlockNotice>()],
        },
        base,
        CONTENT_PACK,
      );
      expect(isValidMetaProgress(merged, { content: CONTENT_PACK })).toBe(true);

      // normalizeValidatedMetaProgress with top-level & nested revoked/throwing/sparse entries
      expect(() =>
        normalizeValidatedMetaProgress(
          makeRevokedProxy<MetaProgress>(),
          makeRevokedProxy<ContentPack>(),
        ),
      ).not.toThrow();
      expect(() =>
        normalizeValidatedMetaProgress(makeThrowingGetProxy(base), CONTENT_PACK),
      ).not.toThrow();
      expect(() =>
        normalizeValidatedMetaProgress(
          makeHugeSparseArray() as unknown as MetaProgress,
          CONTENT_PACK,
        ),
      ).not.toThrow();
      const normalized = normalizeValidatedMetaProgress(
        {
          ...base,
          chronicle: [makeRevokedProxy<RunChronicleEntry>(), makeValidChronicleEntry(1)],
          difficultyRecords: makeRevokedProxy<DifficultyRecordsMap>(),
          lastRunSummary: makeRevokedProxy<HubLastRunSummary>(),
          lastRunUnlocks: [makeRevokedProxy<MetaUnlockNotice>()],
        },
        CONTENT_PACK,
      );
      expect(normalized.chronicle).toEqual([makeValidChronicleEntry(1)]);
      expect(normalized.lastRunSummary).toBeNull();
      expect(normalized.lastRunUnlocks).toEqual([]);
      expect(performance.now() - t0).toBeLessThan(250);
    });

    it('preserves normal valid round-trip behavior for exportMetaBackupCode -> importMetaBackupCode and settleRunToMeta', () => {
      const settled = settleRunToMeta(makeBaseMeta(), makeTerminalRunState('victory'), CONTENT_PACK);
      expect(isValidMetaProgress(settled, { content: CONTENT_PACK })).toBe(true);
      const exported = exportMetaBackupCode(settled, { content: CONTENT_PACK });
      expect(exported.ok).toBe(true);
      if (exported.ok) {
        const imported = importMetaBackupCode(exported.code, undefined, { content: CONTENT_PACK });
        expect(imported.ok).toBe(true);
        if (imported.ok) {
          expect(imported.meta.runsCompleted).toBe(settled.runsCompleted);
          expect(imported.meta.chronicle?.length).toBe(1);
        }
      }
    });
  });

  describe('6. R2 Red-Team Hardening ([P0-1], [P1-1..4], [P2-1])', () => {
    class TrackingStorage implements StorageLike {
      public readonly store = new Map<string, string>();
      public setCalls = 0;
      public removeCalls = 0;

      public getItem(key: string): string | null {
        return this.store.get(key) ?? null;
      }

      public setItem(key: string, value: string): void {
        this.setCalls += 1;
        this.store.set(key, value);
      }

      public removeItem(key: string): void {
        this.removeCalls += 1;
        this.store.delete(key);
      }

      public resetCounters(): void {
        this.setCalls = 0;
        this.removeCalls = 0;
      }
    }

    it('[P0-1] commitSettledRunToStorage deep-snapshots prevMeta & terminalState and performs 0 storage mutations on self-revoking, read-#2-throwing, non-enumerable-hostile, or nested-hostile inputs', () => {
      const storage = new TrackingStorage();
      const richMeta = makeBaseMeta();
      const activeRun = createRun(15099, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
        content: CONTENT_PACK,
      });
      expect(saveMetaProgress(richMeta, storage, () => 1798000001000, { content: CONTENT_PACK })).toEqual({
        ok: true,
      });
      expect(saveRunState(activeRun, storage, () => 1798000001000, { content: CONTENT_PACK })).toEqual({
        ok: true,
      });
      const existingMetaRaw = storage.getItem(META_STORAGE_KEY);
      const existingRunRaw = storage.getItem(RUN_STORAGE_KEY);
      storage.resetCounters();

      const validVictory = makeTerminalRunState('victory');

      // (a) Self-revoking prevMeta that revokes itself during snapshot traversal (on 2nd property read) -> MUST fail closed with 0 writes
      let prevGetCalls = 0;
      const selfRevokingMidScanPrev = Proxy.revocable(richMeta, {
        get(t, p, r) {
          prevGetCalls += 1;
          if (prevGetCalls >= 2) {
            selfRevokingMidScanPrev.revoke();
          }
          return Reflect.get(t, p, r);
        },
      });
      const r1a = commitSettledRunToStorage(
        selfRevokingMidScanPrev.proxy,
        validVictory,
        CONTENT_PACK,
        storage,
        () => 1798000002000,
      );
      expect(r1a.metaWrite).toEqual({ ok: false, reason: 'invalid_meta_fields' });

      // (a2) Self-revoking prevMeta that revokes itself on 1st getPrototypeOf -> MUST fail closed with 0 writes
      const selfRevokingProtoPrev = Proxy.revocable(richMeta, {
        getPrototypeOf(t) {
          selfRevokingProtoPrev.revoke();
          return Reflect.getPrototypeOf(t);
        },
      });
      const r1b = commitSettledRunToStorage(
        selfRevokingProtoPrev.proxy,
        validVictory,
        CONTENT_PACK,
        storage,
        () => 1798000002500,
      );
      expect(r1b.metaWrite).toEqual({ ok: false, reason: 'invalid_meta_fields' });

      // (b) Read-#2-throwing prevMeta.bestFloor
      let bestFloorReads = 0;
      const read2ThrowingPrev: Record<string, unknown> = { ...richMeta };
      Object.defineProperty(read2ThrowingPrev, 'bestFloor', {
        enumerable: true,
        configurable: true,
        get() {
          bestFloorReads += 1;
          if (bestFloorReads >= 2) {
            throw new Error('read2_boom');
          }
          return 5;
        },
      });
      const r2 = commitSettledRunToStorage(
        read2ThrowingPrev as unknown as MetaProgress,
        validVictory,
        CONTENT_PACK,
        storage,
        () => 1798000003000,
      );
      expect(r2.metaWrite).toEqual({ ok: false, reason: 'invalid_meta_fields' });

      // (c) Non-enumerable hostile property on prevMeta
      const nonEnumHostilePrev: Record<string, unknown> = { ...richMeta };
      Object.defineProperty(nonEnumHostilePrev, 'hidden', {
        enumerable: false,
        configurable: true,
        value: JSON.parse('{"__proto__":{"polluted":true}}') as unknown,
      });
      const r3 = commitSettledRunToStorage(
        nonEnumHostilePrev as unknown as MetaProgress,
        validVictory,
        CONTENT_PACK,
        storage,
        () => 1798000004000,
      );
      expect(r3.metaWrite).toEqual({ ok: false, reason: 'invalid_meta_fields' });

      // (d) Nested hostile terminalState cases (nested revoked codex, throwing stats, 1e8 sparse relics, nested __proto__)
      const hostileTerminals: readonly RunState[] = [
        { ...validVictory, codex: makeRevokedProxy<CodexSnapshot>() },
        { ...validVictory, stats: makeThrowingGetProxy(validVictory.stats) },
        { ...validVictory, relics: makeHugeSparseArray() as unknown as RunState['relics'] },
        {
          ...validVictory,
          stats: {
            ...validVictory.stats,
            extra: JSON.parse('{"__proto__":{"p":1}}') as unknown,
          } as unknown as RunState['stats'],
        },
      ];
      for (const badTerm of hostileTerminals) {
        const res = commitSettledRunToStorage(
          richMeta,
          badTerm,
          CONTENT_PACK,
          storage,
          () => 1798000005000,
        );
        expect(res.metaWrite).toEqual({ ok: false, reason: 'invalid_run_fields' });
      }

      // (e) Revoked options passed to commitSettledRunToStorage
      const rOpt = commitSettledRunToStorage(
        richMeta,
        validVictory,
        CONTENT_PACK,
        storage,
        () => 1798000006000,
        makeRevokedProxy<{ readonly alreadyCountedAttempt?: boolean }>(),
      );
      expect(rOpt.metaWrite.ok).toBe(false);

      // ZERO storage mutations across every single hostile commit attempt!
      expect(storage.setCalls).toBe(0);
      expect(storage.removeCalls).toBe(0);
      expect(storage.getItem(META_STORAGE_KEY)).toBe(existingMetaRaw);
      expect(storage.getItem(RUN_STORAGE_KEY)).toBe(existingRunRaw);
      const loaded = loadMetaSave(storage, { content: CONTENT_PACK });
      expect(loaded.status).toBe('ok');
      if (loaded.status === 'ok') {
        expect(loaded.data.runsAttempted).toBe(richMeta.runsAttempted);
        expect(loaded.data.runsCompleted).toBe(richMeta.runsCompleted);
      }
    });

    it('[P1-1] isValidMetaProgress & isValidCodexSnapshot defeat multi-read TOCTOU .length DoS (5M) and element-flip bypass', () => {
      const validRelicId = CONTENT_PACK.relics[0]!.id;
      const validAffixId = CONTENT_PACK.affixes[0]!.id;

      // (a) Proxy array flipping .length to 5_000_000 on read #3 -> O(1) bounded, zero DoS
      let lengthReads = 0;
      let indexReads = 0;
      const flipLenRelics = new Proxy([validRelicId], {
        get(t, p, r) {
          if (p === 'length') {
            lengthReads += 1;
            return lengthReads <= 2 ? 1 : 5_000_000;
          }
          if (typeof p === 'string' && /^\d+$/.test(p)) {
            indexReads += 1;
            if (indexReads > 1000) {
              throw new Error('TOCTOU_DOS_UNBOUNDED_SCAN');
            }
          }
          return Reflect.get(t, p, r);
        },
      });
      const t0 = performance.now();
      expect(() =>
        isValidMetaProgress({ ...makeBaseMeta(), unlockedRelicIds: flipLenRelics }, { content: CONTENT_PACK }),
      ).not.toThrow();
      expect(performance.now() - t0).toBeLessThan(250);
      expect(indexReads).toBeLessThanOrEqual(4);

      // (b) Proxy array flipping [0] from validRelicId to FORGED_RELIC_ID after initial reads
      let elem0Reads = 0;
      const flipElemRelics = new Proxy([validRelicId], {
        get(t, p, r) {
          if (p === '0') {
            elem0Reads += 1;
            return elem0Reads <= 2 ? validRelicId : 'FORGED_RELIC_ID';
          }
          return Reflect.get(t, p, r);
        },
        getOwnPropertyDescriptor(t, p) {
          if (p === '0') {
            elem0Reads += 1;
            return {
              value: elem0Reads <= 2 ? validRelicId : 'FORGED_RELIC_ID',
              writable: true,
              enumerable: true,
              configurable: true,
            };
          }
          return Reflect.getOwnPropertyDescriptor(t, p);
        },
      });
      // Since snapshot is materialized in a single pass, elem0 is read strictly once (<= 1 or 2) and never changes between checks
      const metaWithFlipRelic = { ...makeBaseMeta(), unlockedRelicIds: flipElemRelics };
      const resFlipRelic = isValidMetaProgress(metaWithFlipRelic, { content: CONTENT_PACK });
      expect(elem0Reads).toBeLessThanOrEqual(2);
      // And if it flips on read #2 while direct isValidCodexSnapshot reads discoveredAffixes:
      let affixLenReads = 0;
      let affixIdxReads = 0;
      const flipLenAffixes = new Proxy([validAffixId], {
        get(t, p, r) {
          if (p === 'length') {
            affixLenReads += 1;
            return affixLenReads <= 1 ? 1 : 5_000_000;
          }
          if (typeof p === 'string' && /^\d+$/.test(p)) {
            affixIdxReads += 1;
            if (affixIdxReads > 1000) {
              throw new Error('TOCTOU_AFFIX_DOS');
            }
          }
          return Reflect.get(t, p, r);
        },
      });
      const baseCodex = makeBaseMeta().codex;
      const flipCodex: CodexSnapshot = {
        ...baseCodex,
        entries: {
          ...baseCodex.entries,
          echo_eave: {
            ...baseCodex.entries['echo_eave']!,
            discoveredAffixes: flipLenAffixes,
          },
        },
      };
      const t1 = performance.now();
      expect(() => isValidCodexSnapshot(flipCodex)).not.toThrow();
      expect(performance.now() - t1).toBeLessThan(50);
      expect(affixIdxReads).toBeLessThanOrEqual(4);
      void resFlipRelic;
    });

    it('[P1-2] exportMetaBackupCode & importMetaBackupCode defeat self-revoking TOCTOU and NEVER export or merge wiped zeroes', () => {
      const richMeta = makeBaseMeta();

      // (a) Self-revoking meta in exportMetaBackupCode (revokes on 3rd getPrototypeOf)
      let exportProtoCalls = 0;
      const selfRevokingExport = Proxy.revocable(richMeta, {
        getPrototypeOf(t) {
          exportProtoCalls += 1;
          if (exportProtoCalls >= 3) {
            selfRevokingExport.revoke();
          }
          return Reflect.getPrototypeOf(t);
        },
      });
      const expRes = exportMetaBackupCode(selfRevokingExport.proxy, { content: CONTENT_PACK });
      if (expRes.ok) {
        // If single-pass snapshotted before revocation, the exported backup MUST contain richMeta (NOT wiped zeroes!)
        const decoded = importMetaBackupCode(expRes.code, undefined, { content: CONTENT_PACK });
        expect(decoded.ok).toBe(true);
        if (decoded.ok) {
          expect(decoded.meta.runsAttempted).toBe(richMeta.runsAttempted);
          expect(decoded.meta.runsCompleted).toBe(richMeta.runsCompleted);
          expect(decoded.meta.bestFloor).toBe(richMeta.bestFloor);
        }
      } else {
        expect(expRes).toEqual({ ok: false, reason: 'invalid_meta' });
      }

      // (b) Self-revoking meta that revokes itself during snapshot traversal (on 1st getPrototypeOf / 2nd get) MUST fail closed with invalid_meta
      const selfRevokingExportProto = Proxy.revocable(richMeta, {
        getPrototypeOf(t) {
          selfRevokingExportProto.revoke();
          return Reflect.getPrototypeOf(t);
        },
      });
      expect(exportMetaBackupCode(selfRevokingExportProto.proxy, { content: CONTENT_PACK })).toEqual({
        ok: false,
        reason: 'invalid_meta',
      });
      let expGetCalls = 0;
      const selfRevokingExportMid = Proxy.revocable(richMeta, {
        get(t, p, r) {
          expGetCalls += 1;
          if (expGetCalls >= 2) {
            selfRevokingExportMid.revoke();
          }
          return Reflect.get(t, p, r);
        },
      });
      expect(exportMetaBackupCode(selfRevokingExportMid.proxy, { content: CONTENT_PACK })).toEqual({
        ok: false,
        reason: 'invalid_meta',
      });

      // (c) Self-revoking existingMeta in importMetaBackupCode(..., existingMeta, { mode: 'merge' })
      const validExport = exportMetaBackupCode(createDefaultMetaProgress(CONTENT_PACK), {
        content: CONTENT_PACK,
      });
      expect(validExport.ok).toBe(true);
      if (validExport.ok) {
        let mergeProtoCalls = 0;
        const selfRevokingExisting = Proxy.revocable(richMeta, {
          getPrototypeOf(t) {
            mergeProtoCalls += 1;
            if (mergeProtoCalls >= 3) {
              selfRevokingExisting.revoke();
            }
            return Reflect.getPrototypeOf(t);
          },
        });
        const impRes = importMetaBackupCode(validExport.code, selfRevokingExisting.proxy, {
          mode: 'merge',
          content: CONTENT_PACK,
        });
        if (impRes.ok) {
          // MUST preserve richMeta, NEVER wipe existingMeta to zeroes!
          expect(impRes.meta.runsAttempted).toBe(richMeta.runsAttempted);
          expect(impRes.meta.runsCompleted).toBe(richMeta.runsCompleted);
          expect(impRes.meta.bestFloor).toBe(richMeta.bestFloor);
        } else {
          expect(impRes).toEqual({ ok: false, reason: 'invalid_meta' });
        }

        // Revoking mid-snapshot MUST fail closed
        let mergeGetCalls = 0;
        const selfRevokingExistingMid = Proxy.revocable(richMeta, {
          get(t, p, r) {
            mergeGetCalls += 1;
            if (mergeGetCalls >= 2) {
              selfRevokingExistingMid.revoke();
            }
            return Reflect.get(t, p, r);
          },
        });
        expect(
          importMetaBackupCode(validExport.code, selfRevokingExistingMid.proxy, {
            mode: 'merge',
            content: CONTENT_PACK,
          }),
        ).toEqual({ ok: false, reason: 'invalid_meta' });
      }
    });

    it('[P1-3] containsUnsafeOwnKey defeats depth-30 diamond DAG DoS (<50ms), detects cycles, non-enumerable nested __proto__/revoked Proxy, accessors, and array non-index props', () => {
      // (a) Non-enumerable own prop containing nested __proto__ or revoked Proxy
      const nonEnumProto = {};
      Object.defineProperty(nonEnumProto, 'hidden', {
        enumerable: false,
        configurable: true,
        value: JSON.parse('{"__proto__":{"polluted":true}}') as unknown,
      });
      expect(containsUnsafeOwnKey(nonEnumProto)).toBe(true);

      const nonEnumRevoked = {};
      Object.defineProperty(nonEnumRevoked, 'hidden', {
        enumerable: false,
        configurable: true,
        value: makeRevokedProxy(),
      });
      expect(containsUnsafeOwnKey(nonEnumRevoked)).toBe(true);

      // (b) Non-enumerable & enumerable accessors rejected WITHOUT invoking getter
      let nonEnumGetterCalled = false;
      const nonEnumAccessor = {};
      Object.defineProperty(nonEnumAccessor, 'hidden', {
        enumerable: false,
        configurable: true,
        get() {
          nonEnumGetterCalled = true;
          return 'ok';
        },
      });
      expect(containsUnsafeOwnKey(nonEnumAccessor)).toBe(true);
      expect(nonEnumGetterCalled).toBe(false);

      let enumGetterCalled = false;
      const enumAccessor = {};
      Object.defineProperty(enumAccessor, 'lazy', {
        enumerable: true,
        configurable: true,
        get() {
          enumGetterCalled = true;
          return 'ok';
        },
      });
      expect(containsUnsafeOwnKey(enumAccessor)).toBe(true);
      expect(enumGetterCalled).toBe(false);

      // (c) Array carrying non-index own property with nested __proto__ or revoked Proxy
      const arrExtraProto: unknown[] = ['ok'];
      Object.defineProperty(arrExtraProto, 'extra', {
        enumerable: true,
        configurable: true,
        value: JSON.parse('{"__proto__":{"p":1}}') as unknown,
      });
      expect(containsUnsafeOwnKey(arrExtraProto)).toBe(true);

      const arrNonEnumRevoked: unknown[] = ['ok'];
      Object.defineProperty(arrNonEnumRevoked, 'hidden', {
        enumerable: false,
        configurable: true,
        value: makeRevokedProxy(),
      });
      expect(containsUnsafeOwnKey(arrNonEnumRevoked)).toBe(true);

      // (d) Direct cycle -> true (unsafe)
      const cyclic: Record<string, unknown> = {};
      cyclic['self'] = cyclic;
      expect(containsUnsafeOwnKey(cyclic)).toBe(true);

      // (e) Depth-30 diamond DAG (previously 2^30 visits!)
      let dag30: Record<string, unknown> = { leaf: 1 };
      for (let i = 0; i < 30; i += 1) {
        dag30 = { a: dag30, b: dag30 };
      }
      const t0 = performance.now();
      expect(containsUnsafeOwnKey(dag30)).toBe(false);
      expect(performance.now() - t0).toBeLessThan(250);

      // (f) Depth-33 diamond DAG exceeds MAX_SAFE_JSON_SCAN_DEPTH=32 -> true (unsafe) in <50ms
      let dag33: Record<string, unknown> = { leaf: 1 };
      for (let i = 0; i < 33; i += 1) {
        dag33 = { a: dag33, b: dag33 };
      }
      const t1 = performance.now();
      expect(containsUnsafeOwnKey(dag33)).toBe(true);
      expect(performance.now() - t1).toBeLessThan(50);
    });

    it('[P1-4] all sibling exported predicates & helpers fail closed cleanly on revoked/throwing Proxies without throwing', () => {
      const base = makeBaseMeta();
      const validExport = exportMetaBackupCode(base, { content: CONTENT_PACK });
      expect(validExport.ok).toBe(true);
      const validCode = validExport.ok ? validExport.code : '';
      const revokedSet = makeRevokedProxy<ReadonlySet<string>>(new Set());
      const revokedMap = makeRevokedProxy<Parameters<typeof isConsistentMetaUnlockNotice>[1]>(
        new Map(),
      );

      // importMetaBackupCode with revoked/throwing options
      expect(
        importMetaBackupCode(
          validCode,
          undefined,
          makeRevokedProxy<NonNullable<Parameters<typeof importMetaBackupCode>[2]>>(),
        ),
      ).toEqual({ ok: false, reason: 'invalid_meta' });
      expect(
        importMetaBackupCode(
          validCode,
          undefined,
          makeThrowingGetterObject('mode') as NonNullable<Parameters<typeof importMetaBackupCode>[2]>,
        ),
      ).toEqual({ ok: false, reason: 'invalid_meta' });
      expect(
        importMetaBackupCode(
          validCode,
          undefined,
          makeThrowingGetterObject('content') as NonNullable<Parameters<typeof importMetaBackupCode>[2]>,
        ),
      ).toEqual({ ok: false, reason: 'invalid_meta' });

      // isValidCodexSnapshot
      expect(isValidCodexSnapshot(makeRevokedProxy())).toBe(false);
      expect(
        isValidCodexSnapshot({ ...base.codex, entries: makeThrowingOwnKeysProxy(base.codex.entries) }),
      ).toBe(false);
      expect(isValidCodexSnapshot(base.codex, revokedSet, revokedSet)).toBe(false);

      // HubLastRunSummary & MetaUnlockNotice validators & consistency checks
      const validSummary: HubLastRunSummary = {
        outcome: 'victory',
        floorReached: 3,
        maxFloors: 5,
        newlyPactedSpeciesIds: ['echo_eave'],
        battlesWon: 4,
        difficultyId: 'standard',
        deathCause: null,
      };
      const validNotice: MetaUnlockNotice = {
        id: 'default_starter_echo_eave',
        kind: 'starter_species',
        title: '檐鸣兽',
        detail: '初始解锁',
        speciesId: 'echo_eave',
      };
      expect(isValidHubLastRunSummary(makeRevokedProxy())).toBe(false);
      expect(isValidHubLastRunSummary(withThrowingGetter(validSummary, 'outcome'))).toBe(false);
      expect(
        isConsistentHubLastRunSummary(
          makeRevokedProxy<HubLastRunSummary>(),
          base.codex,
          5,
          2,
          4,
          new Set(['standard']),
        ),
      ).toBe(false);
      expect(
        isConsistentHubLastRunSummary(
          validSummary,
          makeRevokedProxy<CodexSnapshot>(),
          5,
          2,
          4,
          revokedSet,
        ),
      ).toBe(false);
      expect(
        isConsistentHubLastRunSummary(
          { ...validSummary, newlyPactedSpeciesIds: makeHugeSparseArray() },
          base.codex,
          5,
          2,
          4,
          new Set(['standard']),
        ),
      ).toBe(false);
      expect(isValidMetaUnlockNotice(makeRevokedProxy())).toBe(false);
      expect(isValidMetaUnlockNotice(withThrowingGetter(validNotice, 'id'))).toBe(false);
      expect(isValidMetaUnlockNotices(makeRevokedArrayProxy())).toBe(false);
      expect(isValidMetaUnlockNotices(makeThrowingArrayElement(0))).toBe(false);
      expect(
        isConsistentMetaUnlockNotice(
          makeRevokedProxy<MetaUnlockNotice>(),
          revokedMap,
          revokedSet,
          revokedSet,
          revokedSet,
        ),
      ).toBe(false);

      // isValidCustomContentPackStructure & resolveEffectiveKnownSets
      expect(isValidCustomContentPackStructure(makeRevokedProxy())).toBe(false);
      expect(isValidCustomContentPackStructure(makeThrowingGetProxy(CONTENT_PACK))).toBe(false);
      expect(() =>
        resolveEffectiveKnownSets(
          makeRevokedProxy<NonNullable<Parameters<typeof resolveEffectiveKnownSets>[0]>>(),
        ),
      ).not.toThrow();
      expect(() =>
        resolveEffectiveKnownSets({ content: makeRevokedProxy<ContentPack>() }),
      ).not.toThrow();

      // hasNewRelics
      const run = makeTerminalRunState('victory');
      expect(hasNewRelics(makeRevokedProxy<MetaProgress>(), makeRevokedProxy<RunState>())).toBe(false);
      expect(
        hasNewRelics(
          { ...base, unlockedRelicIds: makeThrowingArrayElement(0) as unknown as readonly string[] },
          { ...run, relics: makeThrowingArrayElement(0) as unknown as RunState['relics'] },
        ),
      ).toBe(false);
      expect(hasNewRelics(makeThrowingGetProxy(base), makeThrowingGetProxy(run))).toBe(false);

      // sanitizeDifficultyRecordsForMeta with revoked authDifficultySet
      expect(
        sanitizeDifficultyRecordsForMeta(
          { standard: makeValidDifficultyRecord() },
          5,
          2,
          4,
          revokedSet,
        ),
      ).toEqual({});

      // progression.ts selection helpers & buildUnlockedRuleMap
      expect(
        resolveValidSelectedStarterIds(['echo_eave'], revokedSet, ['echo_eave']),
      ).toEqual(['echo_eave']);
      expect(
        resolveValidSelectedStarterIds(
          makeRevokedArrayProxy<string>(),
          revokedSet,
          makeRevokedArrayProxy<string>(),
        ),
      ).toEqual([]);
      expect(resolveValidSelectedStartingRelicId('relic_night_lantern', revokedSet)).toBeNull();
      expect(resolveValidSelectedDifficultyId('ashen', revokedSet)).toBe('standard');
      expect(
        buildUnlockedRuleMap(makeRevokedProxy<ReturnType<typeof evaluateMetaProgress>>()).size,
      ).toBe(0);
    });

    it('[P2-1] settleRunToMeta, updateHubSelection, buildHubRunLoadout, & mergeMetaFromRun never leak raw Proxies into returned MetaProgress/Loadout', () => {
      const base = makeBaseMeta();
      const nonTerminal = createRun(15098, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });

      const validSummary: HubLastRunSummary = {
        outcome: 'victory',
        floorReached: 3,
        maxFloors: 5,
        newlyPactedSpeciesIds: ['echo_eave'],
        battlesWon: 4,
        difficultyId: 'standard',
        deathCause: null,
      };
      const validNotice: MetaUnlockNotice = {
        id: 'default_starter_echo_eave',
        kind: 'starter_species',
        title: '檐鸣兽',
        detail: '初始解锁',
        speciesId: 'echo_eave',
      };

      const revCodex = Proxy.revocable(base.codex, {});
      const revSummary = Proxy.revocable(validSummary, {});
      const revNotice = Proxy.revocable(validNotice, {});
      const revExtra = Proxy.revocable({ poisoned: 1 }, {});
      const metaWithProxies = {
        ...base,
        codex: revCodex.proxy,
        lastRunSummary: revSummary.proxy,
        lastRunUnlocks: [revNotice.proxy],
        sneakyExtra: revExtra.proxy,
      } as unknown as MetaProgress;

      const settledNonTerm = settleRunToMeta(metaWithProxies, nonTerminal, CONTENT_PACK);
      const updated = updateHubSelection(metaWithProxies, { starterIds: ['echo_eave'] }, CONTENT_PACK);
      const loadout = buildHubRunLoadout(metaWithProxies, CONTENT_PACK);
      const mergedFromRun = mergeMetaFromRun(
        {
          ...metaWithProxies,
          selectedStarterIds: [123 as unknown as string, 'echo_eave'],
          selectedStartingRelicId: { bad: 1 } as unknown as string,
          selectedDifficultyId: { bad: 2 } as unknown as string,
        },
        nonTerminal,
        { content: CONTENT_PACK },
      );

      // Now REVOKE every input Proxy — any leaked Proxy reference will IMMEDIATELY explode on JSON.stringify / validation!
      revCodex.revoke();
      revSummary.revoke();
      revNotice.revoke();
      revExtra.revoke();

      expect(() => JSON.stringify(settledNonTerm)).not.toThrow();
      expect(containsUnsafeOwnKey(settledNonTerm)).toBe(false);
      expect(isValidMetaProgress(settledNonTerm, { content: CONTENT_PACK })).toBe(true);

      expect(updated.ok).toBe(true);
      if (updated.ok) {
        expect(() => JSON.stringify(updated.meta)).not.toThrow();
        expect(containsUnsafeOwnKey(updated.meta)).toBe(false);
        expect(isValidMetaProgress(updated.meta, { content: CONTENT_PACK })).toBe(true);
      }

      expect(() => JSON.stringify(loadout.codex)).not.toThrow();
      expect(containsUnsafeOwnKey(loadout.codex)).toBe(false);

      expect(() => JSON.stringify(mergedFromRun)).not.toThrow();
      expect(containsUnsafeOwnKey(mergedFromRun)).toBe(false);
      expect(mergedFromRun.selectedStarterIds).toEqual(['echo_eave']);
      expect(mergedFromRun.selectedStartingRelicId).toBeUndefined();
      expect(mergedFromRun.selectedDifficultyId).toBeUndefined();
    });
  });

  describe('7. R3 Red-Team Residuals ([R2-P1-1..3], [R2-P2-1])', () => {
    it('[R2-P1-1] rejects throwing-getPrototypeOf array Proxies and Array subclasses in snapshotPlainMetaNode & snapshotPlainRunValue (isValidMetaProgress, exportMetaBackupCode, commitSettledRunToStorage)', () => {
      const validRelicId = CONTENT_PACK.relics[0]!.id;
      const throwingProtoArr = new Proxy([validRelicId], {
        getPrototypeOf() {
          throw new Error('boom_arr_proto');
        },
      });
      class EvilArr<T> extends Array<T> {}
      const subclassArr = new EvilArr<string>(validRelicId);

      // MetaProgress path (snapshotPlainMetaNode)
      expect(
        isValidMetaProgress(
          { ...makeBaseMeta(), unlockedRelicIds: throwingProtoArr },
          { content: CONTENT_PACK },
        ),
      ).toBe(false);
      expect(
        isValidMetaProgress(
          { ...makeBaseMeta(), unlockedRelicIds: subclassArr },
          { content: CONTENT_PACK },
        ),
      ).toBe(false);
      expect(
        exportMetaBackupCode(
          { ...makeBaseMeta(), unlockedRelicIds: throwingProtoArr },
          { content: CONTENT_PACK },
        ),
      ).toEqual({ ok: false, reason: 'invalid_meta' });
      expect(
        exportMetaBackupCode(
          { ...makeBaseMeta(), unlockedRelicIds: subclassArr },
          { content: CONTENT_PACK },
        ),
      ).toEqual({ ok: false, reason: 'invalid_meta' });

      // RunState path (snapshotPlainRunValue via commitSettledRunToStorage)
      const validVictory = makeTerminalRunState('victory');
      const throwingProtoRelics = new Proxy([...validVictory.relics], {
        getPrototypeOf() {
          throw new Error('boom_run_arr_proto');
        },
      });
      const subclassRelics = new EvilArr<(typeof validVictory.relics)[number]>(
        ...validVictory.relics,
      );

      const store = new Map<string, string>();
      let writes = 0;
      const storage: StorageLike = {
        getItem: (k) => store.get(k) ?? null,
        setItem: (k, v) => {
          writes += 1;
          store.set(k, v);
        },
        removeItem: (k) => {
          writes += 1;
          store.delete(k);
        },
      };

      expect(
        commitSettledRunToStorage(
          makeBaseMeta(),
          { ...validVictory, relics: throwingProtoRelics },
          CONTENT_PACK,
          storage,
        ).metaWrite,
      ).toEqual({ ok: false, reason: 'invalid_run_fields' });
      expect(
        commitSettledRunToStorage(
          makeBaseMeta(),
          { ...validVictory, relics: subclassRelics },
          CONTENT_PACK,
          storage,
        ).metaWrite,
      ).toEqual({ ok: false, reason: 'invalid_run_fields' });
      expect(writes).toBe(0);
    });

    it('[R2-P1-2] containsUnsafeOwnKey bounds both per-object key count and cumulative names.length across many Proxies', () => {
      // (a) Exact R2 repro: 60 Proxies × 50,000 ownKeys -> rejected immediately on Proxy #1 with 0 loop descriptor reads!
      const fiftyKKeys = Array.from({ length: 50_000 }, (_, i) => `k${String(i)}`);
      let ownKeysCalls50k = 0;
      let descriptorCalls50k = 0;
      const makeHugeKeyProxy = (
        keys: readonly string[],
        onOwnKeys: () => void,
        onDescriptor?: () => void,
      ): Record<string, unknown> =>
        new Proxy(
          {},
          {
            ownKeys() {
              onOwnKeys();
              return keys;
            },
            getOwnPropertyDescriptor(_t, p) {
              onDescriptor?.();
              if (p === '__proto__' || p === 'constructor' || p === 'prototype') {
                return undefined;
              }
              return { value: 1, enumerable: true, configurable: true, writable: true };
            },
            get() {
              return 1;
            },
          },
        );

      const many50kProxies = Array.from({ length: 60 }, () =>
        makeHugeKeyProxy(
          fiftyKKeys,
          () => {
            ownKeysCalls50k += 1;
          },
          () => {
            descriptorCalls50k += 1;
          },
        ),
      );
      expect(containsUnsafeOwnKey(many50kProxies)).toBe(true);
      expect(ownKeysCalls50k).toBe(1);
      // Only the 3 upfront __proto__/constructor/prototype checks ran; 0 of the 50,000 keys were scanned!
      expect(descriptorCalls50k).toBeLessThanOrEqual(3);

      // (b) Cumulative budget test: 100 Proxies × 5,000 ownKeys (under per-object cap 8,192, total 500k > 200k)
      // Must abort strictly once cumulative budget.nodes exceeds 200,000 (<= 42 Proxies, not all 100!)
      const fiveKKeys = Array.from({ length: 5_000 }, (_, i) => `m${String(i)}`);
      let ownKeysCalls5k = 0;
      const many5kProxies = Array.from({ length: 100 }, () =>
        makeHugeKeyProxy(fiveKKeys, () => {
          ownKeysCalls5k += 1;
        }),
      );
      expect(containsUnsafeOwnKey(many5kProxies)).toBe(true);
      expect(ownKeysCalls5k).toBeLessThanOrEqual(42);
    });

    it('[R2-P1-3] normalizeValidatedMetaProgress & cloneCodexSnapshotCanonical never throw or leak revoked Proxies inside unlockedRelicIds or codex entries', () => {
      const base = makeBaseMeta();
      const revoked1 = makeRevokedProxy<string & object>();
      const revoked2 = makeRevokedProxy<string & object>();
      const revoked3 = makeRevokedProxy<number & object>();

      const hostileMeta = {
        ...base,
        unlockedRelicIds: [revoked1, CONTENT_PACK.relics[0]!.id, revoked2],
        codex: {
          ...base.codex,
          entries: {
            echo_eave: {
              speciesId: revoked1,
              seenCount: revoked3,
              pactedCount: revoked3,
              discoveredAffixes: [revoked1, CONTENT_PACK.affixes[0]!.id, revoked2],
            },
          },
        },
      } as unknown as MetaProgress;

      let normalized!: MetaProgress;
      expect(() => {
        normalized = normalizeValidatedMetaProgress(hostileMeta, CONTENT_PACK);
      }).not.toThrow();
      expect(() => JSON.stringify(normalized)).not.toThrow();
      expect(containsUnsafeOwnKey(normalized)).toBe(false);
      // Invalid elements coerced to sentinel strings/numbers (never leaking Proxies!)
      expect(normalized.unlockedRelicIds.every((id) => typeof id === 'string')).toBe(true);
      const echoEntry = normalized.codex.entries['echo_eave'];
      expect(echoEntry).toBeDefined();
      if (echoEntry !== undefined) {
        expect(typeof echoEntry.speciesId).toBe('string');
        expect(typeof echoEntry.seenCount).toBe('number');
        expect(typeof echoEntry.pactedCount).toBe('number');
        expect(echoEntry.discoveredAffixes.every((id) => typeof id === 'string')).toBe(true);
      }
    });

    it('[R2-P2-1] snapshotPlainRunValue rejects non-enumerable array elements, array accessors, write-only accessors, and lying data-descriptor Proxies in commitSettledRunToStorage & saveRunState', () => {
      const validVictory = makeTerminalRunState('victory');
      const activeRun = createRun(15097, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      const store = new Map<string, string>();
      let writes = 0;
      const storage: StorageLike = {
        getItem: (k) => store.get(k) ?? null,
        setItem: (k, v) => {
          writes += 1;
          store.set(k, v);
        },
        removeItem: (k) => {
          writes += 1;
          store.delete(k);
        },
      };

      // (a) Non-enumerable array element on relics
      const nonEnumRelics: unknown[] = [];
      Object.defineProperty(nonEnumRelics, 0, {
        value: { id: CONTENT_PACK.relics[0]!.id, active: true },
        enumerable: false,
        configurable: true,
        writable: true,
      });
      expect(
        commitSettledRunToStorage(
          makeBaseMeta(),
          { ...validVictory, relics: nonEnumRelics as unknown as RunState['relics'] },
          CONTENT_PACK,
          storage,
        ).metaWrite,
      ).toEqual({ ok: false, reason: 'invalid_run_fields' });

      // (b) Accessor descriptor on array element
      let arrGetterCalled = false;
      const accessorRelics: unknown[] = [];
      Object.defineProperty(accessorRelics, 0, {
        enumerable: true,
        configurable: true,
        get() {
          arrGetterCalled = true;
          return { id: CONTENT_PACK.relics[0]!.id, active: true };
        },
      });
      expect(
        commitSettledRunToStorage(
          makeBaseMeta(),
          { ...validVictory, relics: accessorRelics as unknown as RunState['relics'] },
          CONTENT_PACK,
          storage,
        ).metaWrite,
      ).toEqual({ ok: false, reason: 'invalid_run_fields' });
      expect(arrGetterCalled).toBe(false);

      // (c) Lying data-descriptor Proxy on object property (desc.value !== get())
      const lyingStats = new Proxy(validVictory.stats, {
        get(t, p, r) {
          if (p === 'battlesWon') {
            return 999_999;
          }
          return Reflect.get(t, p, r);
        },
      });
      expect(
        commitSettledRunToStorage(
          makeBaseMeta(),
          { ...validVictory, stats: lyingStats },
          CONTENT_PACK,
          storage,
        ).metaWrite,
      ).toEqual({ ok: false, reason: 'invalid_run_fields' });

      // (d) Lying data-descriptor Proxy on array element (desc.value !== get())
      const lyingPartyMembers = new Proxy([...activeRun.party.members], {
        get(t, p, r) {
          if (p === '0') {
            return { ...t[0]!, hp: 999_999 };
          }
          return Reflect.get(t, p, r);
        },
      });
      expect(
        saveRunState(
          { ...activeRun, party: { ...activeRun.party, members: lyingPartyMembers } },
          storage,
        ),
      ).toEqual({ ok: false, reason: 'invalid_run_fields' });

      // (e) Write-only setter accessor on object property
      const writeOnlyStats: Record<string, unknown> = { ...validVictory.stats };
      Object.defineProperty(writeOnlyStats, 'deathCause', {
        enumerable: true,
        configurable: true,
        set() {
          // write-only
        },
      });
      expect(
        commitSettledRunToStorage(
          makeBaseMeta(),
          { ...validVictory, stats: writeOnlyStats as unknown as RunState['stats'] },
          CONTENT_PACK,
          storage,
        ).metaWrite,
      ).toEqual({ ok: false, reason: 'invalid_run_fields' });

      expect(writes).toBe(0);
    });
  });
});
