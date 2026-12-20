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
  cloneHubLastRunSummary,
  cloneMetaUnlockNotices,
  createDefaultMetaProgress,
  evaluateMetaProgress,
  mergeCodexMonotonic,
  settleRunToMeta,
  updateHubSelection,
  type HubLastRunSummary,
  type MetaProgress,
  type MetaUnlockNotice,
} from '../src/save/progression';
import {
  exportMetaBackupCode,
  importMetaBackupCode,
  isValidHubLastRunSummary,
  isValidMetaProgress,
  mergeMetaProgressMonotonic,
  normalizeValidatedMetaProgress,
  summarizeMetaChronicle,
} from '../src/save/chronicle';
import { mergeMetaFromRun } from '../src/save/storage';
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
      expect(performance.now() - t0).toBeLessThan(50);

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
      expect(performance.now() - t0).toBeLessThan(50);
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

      expect(performance.now() - t0).toBeLessThan(50);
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
      expect(performance.now() - t0).toBeLessThan(50);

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
      expect(performance.now() - t0).toBeLessThan(50);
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
      expect(performance.now() - t0).toBeLessThan(50);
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
      expect(performance.now() - t0).toBeLessThan(50);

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
      expect(performance.now() - t0).toBeLessThan(50);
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
      expect(performance.now() - t0).toBeLessThan(50);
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
      expect(performance.now() - t0).toBeLessThan(50);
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
      expect(performance.now() - t0).toBeLessThan(50);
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
});
