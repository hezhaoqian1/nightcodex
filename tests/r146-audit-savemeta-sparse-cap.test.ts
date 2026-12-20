import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  MAX_CHRONICLE_ENTRIES,
  MAX_ID_ARRAY_LEN,
  MAX_META_UNLOCK_NOTICES,
  containsUnsafeOwnKey,
  isValidChronicleEntry,
  isValidRunChronicle,
  readBoundedArrayLength,
  sanitizeChronicleForMeta,
} from '../src/save/chronicleCore';
import {
  isValidHubLastRunSummary,
  normalizeValidatedMetaProgress,
} from '../src/save/chronicle';
import {
  createDefaultMetaProgress,
  exportMetaBackupCode,
  hasCodexChanged,
  importMetaBackupCode,
  isValidMetaProgress,
  loadMetaSave,
  mergeChronicleEntries,
  mergeMetaFromRun,
  mergeMetaProgressMonotonic,
  recordRunChronicleEntry,
  resolveDefaultStarterSpeciesIds,
  saveMetaProgress,
  settleRunToMeta,
  summarizeMetaChronicle,
  updateHubSelection,
  type HubLastRunSummary,
  type MetaProgress,
  type MetaUnlockNotice,
  type RunChronicleEntry,
  type StorageLike,
} from '../src/save/storage';
import { createRun, type ContentPack, type UnlockRuleDef } from '../src/sim/index';

const HUGE_SPARSE_LEN = 100_000_000;
const FAIL_FAST_INDEX_CAP = 4096;
const INDEX_KEY_RE = /^(0|[1-9]\d*)$/;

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

interface CountingArraySpy<T> {
  readonly proxy: readonly T[];
  readonly getIndexReads: () => number;
  readonly getMaxIndexTouched: () => number;
  readonly getLengthReads: () => number;
  readonly didExceedCap: () => boolean;
  readonly getTouchedIndices: () => ReadonlySet<number>;
}

/**
 * Wraps a real Array (sparse or dense) in a Proxy that counts numeric index touches
 * across `get`, `has`, and `getOwnPropertyDescriptor`, and throws fast if index
 * reads exceed `failFastLimit` so BEFORE-RED fails in milliseconds instead of hanging.
 */
function createCountingArraySpy<T>(
  target: T[],
  failFastLimit = FAIL_FAST_INDEX_CAP,
): CountingArraySpy<T> {
  let indexReads = 0;
  let maxIndexTouched = -1;
  let lengthReads = 0;
  let exceededCap = false;
  const touchedIndices = new Set<number>();

  const recordIndexTouch = (prop: string | symbol): void => {
    if (typeof prop === 'string' && INDEX_KEY_RE.test(prop)) {
      const idx = Number(prop);
      indexReads += 1;
      touchedIndices.add(idx);
      if (idx > maxIndexTouched) {
        maxIndexTouched = idx;
      }
      if (indexReads > failFastLimit) {
        exceededCap = true;
        throw new Error(`UNBOUNDED_INDEX_SCAN: indexReads=${String(indexReads)} exceeded ${String(failFastLimit)}`);
      }
    }
  };

  const proxy = new Proxy(target, {
    get(t, prop, receiver) {
      if (prop === 'length') {
        lengthReads += 1;
      } else {
        recordIndexTouch(prop);
      }
      return Reflect.get(t, prop, receiver);
    },
    has(t, prop) {
      recordIndexTouch(prop);
      return Reflect.has(t, prop);
    },
    getOwnPropertyDescriptor(t, prop) {
      recordIndexTouch(prop);
      return Reflect.getOwnPropertyDescriptor(t, prop);
    },
  });

  return {
    proxy,
    getIndexReads: () => indexReads,
    getMaxIndexTouched: () => maxIndexTouched,
    getLengthReads: () => lengthReads,
    didExceedCap: () => exceededCap,
    getTouchedIndices: () => touchedIndices,
  };
}

function makeSparseArray<T>(length: number, entries?: Readonly<Record<number, T>>): T[] {
  const arr: T[] = [];
  if (entries !== undefined) {
    for (const [k, v] of Object.entries(entries)) {
      arr[Number(k)] = v;
    }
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
    seed: 14600 + runNumber,
    difficulty: 'standard',
    outcome: 'victory',
    maxFloor: 3,
    turns: 25,
    defeatedCount: 6,
    bondedCount: 1,
    partySpeciesIds: ['echo_eave', 'corrode_moss'],
    relicIds: [CONTENT_PACK.relics[0]!.id],
    recordedOrder: runNumber,
  };
}

function makeValidUnlockNotice(ruleId = 'default_starter_echo_eave'): MetaUnlockNotice {
  return {
    id: ruleId,
    kind: 'starter_species',
    title: '檐鸣兽',
    detail: '初始解锁',
    speciesId: 'echo_eave',
  };
}

function makeManyRulesPack(ruleCount: number): {
  readonly pack: ContentPack;
  readonly notices: readonly MetaUnlockNotice[];
} {
  const extraRules: UnlockRuleDef[] = [];
  const notices: MetaUnlockNotice[] = [];
  for (let i = 0; i < ruleCount; i += 1) {
    const id = `r146_rule_${String(i).padStart(3, '0')}`;
    extraRules.push({
      id,
      order: 100 + i,
      reward: { kind: 'starter_species', speciesId: 'echo_eave' },
      condition: { kind: 'default' },
      title: `规则${String(i)}`,
      conditionLabel: '初始解锁',
      detail: `测试解锁${String(i)}`,
    });
    notices.push({
      id,
      kind: 'starter_species',
      title: `规则${String(i)}`,
      detail: `测试解锁${String(i)}`,
      speciesId: 'echo_eave',
    });
  }
  const pack: ContentPack = {
    ...CONTENT_PACK,
    unlockRules: [...(CONTENT_PACK.unlockRules ?? []), ...extraRules],
  };
  return { pack, notices };
}

function makeManyRelicsPack(relicCount: number): {
  readonly pack: ContentPack;
  readonly relicIds: readonly string[];
} {
  const templateRelic = CONTENT_PACK.relics[0]!;
  const extraRelics = [];
  const relicIds: string[] = [];
  for (let i = 0; i < relicCount; i += 1) {
    const id = `relic_r146_${String(i).padStart(3, '0')}`;
    extraRelics.push({
      ...templateRelic,
      id,
    });
    relicIds.push(id);
  }
  const pack: ContentPack = {
    ...CONTENT_PACK,
    relics: [...CONTENT_PACK.relics, ...extraRelics],
  };
  return { pack, relicIds };
}

describe('R146 Core Audit [AUD-11L-1][P1]: saveMetaProgress & sanitizeChronicleForMeta sparse/oversized array caps', () => {
  describe('(a) meta.unlockedRelicIds sparse & oversized array bounds', () => {
    it('completes in O(1) (< 50ms, 0 index reads) on huge sparse unlockedRelicIds (empty & populated index 0) and keeps loadMetaSave valid', () => {
      const cases = [
        {
          label: 'empty sparse length=100_000_000',
          raw: makeSparseArray<string>(HUGE_SPARSE_LEN),
        },
        {
          label: 'sparse length=100_000_000 with valid item at index 0',
          raw: makeSparseArray<string>(HUGE_SPARSE_LEN, { 0: CONTENT_PACK.relics[0]!.id }),
        },
      ] as const;

      for (const tc of cases) {
        const storage = new MemoryStorage();
        const spy = createCountingArraySpy<string>(tc.raw);
        const meta: MetaProgress = {
          ...makeBaseMeta(),
          unlockedRelicIds: spy.proxy,
        };

        const t0 = performance.now();
        const res = saveMetaProgress(meta, storage, () => 1797000001000, { content: CONTENT_PACK });
        const elapsedMs = performance.now() - t0;

        expect(spy.didExceedCap(), `${tc.label}: must not spin past cap`).toBe(false);
        expect(spy.getIndexReads(), `${tc.label}: O(1) reject without touching indices`).toBe(0);
        expect(spy.getLengthReads(), `${tc.label}: single-read .length`).toBe(1);
        expect(elapsedMs, `${tc.label}: must complete < 50ms`).toBeLessThan(50);
        expect(res, `${tc.label}: saveMetaProgress succeeds safely`).toEqual({ ok: true });

        const loaded = loadMetaSave(storage, { content: CONTENT_PACK });
        expect(loaded.status, `${tc.label}: loadMetaSave must never be corrupted`).toBe('ok');
        if (loaded.status === 'ok') {
          expect(loaded.data.unlockedRelicIds).toEqual([]);
        }
      }
    });

    it('stops immediately at MAX_ID_ARRAY_LEN (256) on moderately-oversized dense unlockedRelicIds without reading trailing elements', () => {
      const { pack, relicIds } = makeManyRelicsPack(320);
      const storage = new MemoryStorage();
      const spy = createCountingArraySpy<string>([...relicIds]);
      const meta: MetaProgress = {
        ...makeBaseMeta(),
        unlockedRelicIds: spy.proxy,
      };

      const t0 = performance.now();
      const res = saveMetaProgress(meta, storage, () => 1797000002000, { content: pack });
      const elapsedMs = performance.now() - t0;

      expect(res).toEqual({ ok: true });
      expect(elapsedMs).toBeLessThan(50);
      expect(spy.didExceedCap()).toBe(false);
      expect(spy.getLengthReads()).toBe(1);
      expect(spy.getMaxIndexTouched()).toBe(MAX_ID_ARRAY_LEN - 1);

      const loaded = loadMetaSave(storage, { content: pack });
      expect(loaded.status).toBe('ok');
      if (loaded.status === 'ok') {
        expect(loaded.data.unlockedRelicIds.length).toBe(MAX_ID_ARRAY_LEN);
      }
    });
  });

  describe('(b) meta.lastRunUnlocks sparse & dense oversized bounds (break, not continue)', () => {
    it('completes in O(1) (< 50ms, 0 index reads) on huge sparse (100M) AND huge dense (10_000) lastRunUnlocks', () => {
      const notice = makeValidUnlockNotice();
      const dense10k = new Array<MetaUnlockNotice>(10_000).fill(notice);
      const cases = [
        {
          label: 'empty sparse length=100_000_000',
          raw: makeSparseArray<MetaUnlockNotice>(HUGE_SPARSE_LEN),
        },
        {
          label: 'sparse length=100_000_000 with valid notice at index 0',
          raw: makeSparseArray<MetaUnlockNotice>(HUGE_SPARSE_LEN, { 0: notice }),
        },
        {
          label: 'dense oversized 10_000 valid notices',
          raw: dense10k,
        },
      ] as const;

      for (const tc of cases) {
        const storage = new MemoryStorage();
        const spy = createCountingArraySpy<MetaUnlockNotice>(tc.raw);
        const meta: MetaProgress = {
          ...makeBaseMeta(),
          lastRunUnlocks: spy.proxy,
        };

        const t0 = performance.now();
        const res = saveMetaProgress(meta, storage, () => 1797000003000, { content: CONTENT_PACK });
        const elapsedMs = performance.now() - t0;

        expect(spy.didExceedCap(), `${tc.label}: must not spin past cap`).toBe(false);
        expect(spy.getIndexReads(), `${tc.label}: O(1) upfront length cap`).toBe(0);
        expect(spy.getLengthReads(), `${tc.label}: single-read .length`).toBe(1);
        expect(elapsedMs, `${tc.label}: must complete < 50ms`).toBeLessThan(50);
        expect(res).toEqual({ ok: true });

        const loaded = loadMetaSave(storage, { content: CONTENT_PACK });
        expect(loaded.status, `${tc.label}: loadMetaSave never corrupted`).toBe('ok');
        if (loaded.status === 'ok') {
          expect(loaded.data.lastRunUnlocks).toEqual([]);
        }
      }
    });

    it('breaks immediately upon reaching MAX_META_UNLOCK_NOTICES (128) on dense array (zero extra reads past index 127)', () => {
      const { pack, notices } = makeManyRulesPack(150);
      // 150 unique valid notices + 850 extra notices = 1_000 total dense items (<= 4096)
      const dense1000: MetaUnlockNotice[] = [...notices];
      while (dense1000.length < 1000) {
        dense1000.push(notices[dense1000.length % notices.length]!);
      }

      const storage = new MemoryStorage();
      const spy = createCountingArraySpy<MetaUnlockNotice>(dense1000);
      const meta: MetaProgress = {
        ...makeBaseMeta(),
        lastRunUnlocks: spy.proxy,
      };

      const t0 = performance.now();
      const res = saveMetaProgress(meta, storage, () => 1797000004000, { content: pack });
      const elapsedMs = performance.now() - t0;

      expect(res).toEqual({ ok: true });
      expect(elapsedMs).toBeLessThan(50);
      expect(spy.didExceedCap()).toBe(false);
      expect(spy.getLengthReads()).toBe(1);
      // Must break BEFORE reading index 128 (`continue` bug would have touched indices 128..999!)
      expect(spy.getMaxIndexTouched()).toBe(MAX_META_UNLOCK_NOTICES - 1);
      expect(spy.getTouchedIndices().size).toBe(MAX_META_UNLOCK_NOTICES);

      const loaded = loadMetaSave(storage, { content: pack });
      expect(loaded.status).toBe('ok');
      if (loaded.status === 'ok') {
        expect(loaded.data.lastRunUnlocks.length).toBe(MAX_META_UNLOCK_NOTICES);
        expect(loaded.data.lastRunUnlocks[0]?.id).toBe(notices[0]!.id);
        expect(loaded.data.lastRunUnlocks[MAX_META_UNLOCK_NOTICES - 1]?.id).toBe(
          notices[MAX_META_UNLOCK_NOTICES - 1]!.id,
        );
      }
    });
  });

  describe('(c) meta.chronicle & sanitizeChronicleForMeta sparse arrays (outer + nested partySpeciesIds/relicIds)', () => {
    it('completes in O(1) (< 50ms, 0 index reads) on huge sparse chronicle in both saveMetaProgress and standalone sanitizeChronicleForMeta', () => {
      const validEntry = makeValidChronicleEntry(1);
      const cases = [
        {
          label: 'empty sparse chronicle length=100_000_000',
          raw: makeSparseArray<RunChronicleEntry>(HUGE_SPARSE_LEN),
        },
        {
          label: 'sparse chronicle length=100_000_000 with valid entry at index 0',
          raw: makeSparseArray<RunChronicleEntry>(HUGE_SPARSE_LEN, { 0: validEntry }),
        },
      ] as const;

      for (const tc of cases) {
        // 1. Standalone sanitizeChronicleForMeta
        const standaloneSpy = createCountingArraySpy<RunChronicleEntry>(tc.raw);
        const t0 = performance.now();
        const sanitized = sanitizeChronicleForMeta(standaloneSpy.proxy, 5, 2, 4);
        const elapsedStandalone = performance.now() - t0;

        expect(standaloneSpy.didExceedCap(), `${tc.label} standalone: no spin`).toBe(false);
        expect(standaloneSpy.getIndexReads(), `${tc.label} standalone: 0 index reads`).toBe(0);
        expect(standaloneSpy.getLengthReads(), `${tc.label} standalone: single-read .length`).toBe(1);
        expect(elapsedStandalone).toBeLessThan(50);
        expect(sanitized).toBeUndefined();

        // 2. End-to-end saveMetaProgress -> loadMetaSave
        const storage = new MemoryStorage();
        const saveSpy = createCountingArraySpy<RunChronicleEntry>(tc.raw);
        const meta: MetaProgress = {
          ...makeBaseMeta(),
          chronicle: saveSpy.proxy,
        };
        const t1 = performance.now();
        const res = saveMetaProgress(meta, storage, () => 1797000005000, { content: CONTENT_PACK });
        const elapsedSave = performance.now() - t1;

        expect(saveSpy.didExceedCap(), `${tc.label} save: no spin`).toBe(false);
        expect(saveSpy.getIndexReads(), `${tc.label} save: 0 index reads`).toBe(0);
        expect(saveSpy.getLengthReads(), `${tc.label} save: single-read .length`).toBe(1);
        expect(elapsedSave).toBeLessThan(50);
        expect(res).toEqual({ ok: true });

        const loaded = loadMetaSave(storage, { content: CONTENT_PACK });
        expect(loaded.status, `${tc.label}: loadMetaSave valid`).toBe('ok');
        if (loaded.status === 'ok') {
          expect(loaded.data.chronicle).toBeUndefined();
        }
      }
    });

    it('rejects huge sparse nested chronicle partySpeciesIds and relicIds in O(1) while preserving valid sibling chronicle entries', () => {
      const sparseParty = createCountingArraySpy<string>(
        makeSparseArray<string>(HUGE_SPARSE_LEN, { 0: 'echo_eave' }),
      );
      const sparseRelics = createCountingArraySpy<string>(
        makeSparseArray<string>(HUGE_SPARSE_LEN, { 0: CONTENT_PACK.relics[0]!.id }),
      );
      const goodEntry = makeValidChronicleEntry(3);

      const storage = new MemoryStorage();
      const meta: MetaProgress = {
        ...makeBaseMeta(),
        chronicle: [
          { ...makeValidChronicleEntry(1), partySpeciesIds: sparseParty.proxy },
          { ...makeValidChronicleEntry(2), relicIds: sparseRelics.proxy },
          goodEntry,
        ],
      };

      const t0 = performance.now();
      const res = saveMetaProgress(meta, storage, () => 1797000006000, { content: CONTENT_PACK });
      const elapsedMs = performance.now() - t0;

      expect(res).toEqual({ ok: true });
      expect(elapsedMs).toBeLessThan(50);
      expect(sparseParty.didExceedCap()).toBe(false);
      expect(sparseParty.getIndexReads()).toBe(0);
      expect(sparseParty.getLengthReads()).toBe(1);
      expect(sparseRelics.didExceedCap()).toBe(false);
      expect(sparseRelics.getIndexReads()).toBe(0);
      expect(sparseRelics.getLengthReads()).toBe(1);

      const loaded = loadMetaSave(storage, { content: CONTENT_PACK });
      expect(loaded.status).toBe('ok');
      if (loaded.status === 'ok') {
        expect(loaded.data.chronicle).toEqual([goodEntry]);
      }
    });

    it('blocks post-validation getter TOCTOU flipping chronicle partySpeciesIds/relicIds to huge sparse arrays before clone', () => {
      const sparseParty = createCountingArraySpy<string>(makeSparseArray<string>(HUGE_SPARSE_LEN));
      const sparseRelics = createCountingArraySpy<string>(makeSparseArray<string>(HUGE_SPARSE_LEN));

      const flippingPartyEntry: Record<string, unknown> = { ...makeValidChronicleEntry(1) };
      let partyGetterCalls = 0;
      Object.defineProperty(flippingPartyEntry, 'partySpeciesIds', {
        enumerable: true,
        configurable: true,
        get() {
          partyGetterCalls += 1;
          return partyGetterCalls === 1 ? ['echo_eave'] : sparseParty.proxy;
        },
      });

      const flippingRelicEntry: Record<string, unknown> = { ...makeValidChronicleEntry(2) };
      let relicGetterCalls = 0;
      Object.defineProperty(flippingRelicEntry, 'relicIds', {
        enumerable: true,
        configurable: true,
        get() {
          relicGetterCalls += 1;
          return relicGetterCalls === 1 ? [CONTENT_PACK.relics[0]!.id] : sparseRelics.proxy;
        },
      });

      const storage = new MemoryStorage();
      const meta = {
        ...makeBaseMeta(),
        chronicle: [flippingPartyEntry, flippingRelicEntry],
      } as unknown as MetaProgress;

      const t0 = performance.now();
      const res = saveMetaProgress(meta, storage, () => 1797000007000, { content: CONTENT_PACK });
      const elapsedMs = performance.now() - t0;

      expect(elapsedMs).toBeLessThan(50);
      expect(sparseParty.didExceedCap()).toBe(false);
      expect(sparseParty.getIndexReads()).toBe(0);
      expect(sparseRelics.didExceedCap()).toBe(false);
      expect(sparseRelics.getIndexReads()).toBe(0);
      expect(res).toEqual({ ok: true });

      const loaded = loadMetaSave(storage, { content: CONTENT_PACK });
      expect(loaded.status).toBe('ok');
      if (loaded.status === 'ok') {
        expect(loaded.data.chronicle ?? []).toEqual([]);
      }
    });

    it('truncates moderately-oversized chronicle (50 entries) to MAX_CHRONICLE_ENTRIES (10) without touching indices 10..49', () => {
      const entries: RunChronicleEntry[] = [];
      for (let i = 1; i <= 50; i += 1) {
        entries.push(makeValidChronicleEntry(i));
      }
      const spy = createCountingArraySpy<RunChronicleEntry>(entries);
      const storage = new MemoryStorage();
      const meta: MetaProgress = {
        ...makeBaseMeta(),
        chronicle: spy.proxy,
      };

      const res = saveMetaProgress(meta, storage, () => 1797000008000, { content: CONTENT_PACK });
      expect(res).toEqual({ ok: true });
      expect(spy.getLengthReads()).toBe(1);
      expect(spy.getMaxIndexTouched()).toBe(MAX_CHRONICLE_ENTRIES - 1);

      const loaded = loadMetaSave(storage, { content: CONTENT_PACK });
      expect(loaded.status).toBe('ok');
      if (loaded.status === 'ok') {
        expect(loaded.data.chronicle?.length).toBe(MAX_CHRONICLE_ENTRIES);
        expect(loaded.data.chronicle?.map((e) => e.runNumber)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      }
    });
  });

  describe('(d) Sibling array fields, hostile Proxy .length getters, TOCTOU length flips, & sibling helpers', () => {
    it('bounds huge sparse codex.entries[k].discoveredAffixes, lastRunSummary.newlyPactedSpeciesIds, and selectedStarterIds in O(1)', () => {
      const sparseAffixes = createCountingArraySpy<string>(
        makeSparseArray<string>(HUGE_SPARSE_LEN, { 0: CONTENT_PACK.affixes[0]!.id }),
      );
      const sparseNewlyPacted = createCountingArraySpy<string>(
        makeSparseArray<string>(HUGE_SPARSE_LEN, { 0: 'echo_eave' }),
      );
      const sparseStarters = createCountingArraySpy<string>(
        makeSparseArray<string>(HUGE_SPARSE_LEN, { 0: 'echo_eave' }),
      );

      const base = makeBaseMeta();
      const summary: HubLastRunSummary = {
        outcome: 'victory',
        floorReached: 5,
        maxFloors: 5,
        newlyPactedSpeciesIds: sparseNewlyPacted.proxy,
        battlesWon: 4,
        difficultyId: 'standard',
        deathCause: null,
      };
      const meta: MetaProgress = {
        ...base,
        selectedStarterIds: sparseStarters.proxy,
        lastRunSummary: summary,
        codex: {
          ...base.codex,
          entries: {
            ...base.codex.entries,
            echo_eave: {
              ...base.codex.entries['echo_eave']!,
              discoveredAffixes: sparseAffixes.proxy,
            },
          },
        },
      };

      const storage = new MemoryStorage();
      const t0 = performance.now();
      const res = saveMetaProgress(meta, storage, () => 1797000009000, { content: CONTENT_PACK });
      const elapsedMs = performance.now() - t0;

      expect(res).toEqual({ ok: true });
      expect(elapsedMs).toBeLessThan(50);
      expect(sparseAffixes.didExceedCap()).toBe(false);
      expect(sparseAffixes.getIndexReads()).toBe(0);
      expect(sparseNewlyPacted.didExceedCap()).toBe(false);
      expect(sparseNewlyPacted.getIndexReads()).toBe(0);
      expect(sparseStarters.didExceedCap()).toBe(false);
      expect(sparseStarters.getIndexReads()).toBe(0);

      const loaded = loadMetaSave(storage, { content: CONTENT_PACK });
      expect(loaded.status).toBe('ok');
      if (loaded.status === 'ok') {
        expect(loaded.data.codex.entries['echo_eave']?.discoveredAffixes).toEqual([]);
        expect(loaded.data.lastRunSummary).toBeNull();
        expect(loaded.data.selectedStarterIds.length).toBeGreaterThanOrEqual(1);
      }
    });

    it('blocks getter TOCTOU flipping lastRunSummary.newlyPactedSpeciesIds to a huge sparse array during clone', () => {
      const sparseNewlyPacted = createCountingArraySpy<string>(
        makeSparseArray<string>(HUGE_SPARSE_LEN),
      );
      const flippingSummary: Record<string, unknown> = {
        outcome: 'victory',
        floorReached: 5,
        maxFloors: 5,
        battlesWon: 4,
        difficultyId: 'standard',
        deathCause: null,
      };
      let reads = 0;
      Object.defineProperty(flippingSummary, 'newlyPactedSpeciesIds', {
        enumerable: true,
        configurable: true,
        get() {
          reads += 1;
          return reads === 1 ? ['echo_eave'] : sparseNewlyPacted.proxy;
        },
      });

      const storage = new MemoryStorage();
      const meta = {
        ...makeBaseMeta(),
        lastRunSummary: flippingSummary,
      } as unknown as MetaProgress;

      const t0 = performance.now();
      const res = saveMetaProgress(meta, storage, () => 1797000010000, { content: CONTENT_PACK });
      const elapsedMs = performance.now() - t0;

      expect(res).toEqual({ ok: true });
      expect(elapsedMs).toBeLessThan(50);
      expect(sparseNewlyPacted.didExceedCap()).toBe(false);
      expect(sparseNewlyPacted.getIndexReads()).toBe(0);

      const loaded = loadMetaSave(storage, { content: CONTENT_PACK });
      expect(loaded.status).toBe('ok');
      if (loaded.status === 'ok') {
        expect(loaded.data.lastRunSummary).toBeNull();
      }
    });

    it('handles hostile Proxy .length getters (throwing, NaN, -1, Infinity, 1.5, TOCTOU 1 -> 100M) without throwing or hanging', () => {
      const makeHostileLengthProxy = <T>(
        mode: 'throw' | 'nan' | 'neg' | 'inf' | 'float' | 'toctou_flip',
        initialItem?: T,
      ): { readonly proxy: readonly T[]; readonly getIndexReads: () => number; readonly getLengthReads: () => number } => {
        const target: T[] = initialItem !== undefined ? [initialItem] : [];
        let lengthReads = 0;
        let indexReads = 0;
        const proxy = new Proxy(target, {
          get(t, prop, receiver) {
            if (prop === 'length') {
              lengthReads += 1;
              if (mode === 'throw') throw new Error('hostile length getter boom');
              if (mode === 'nan') return Number.NaN;
              if (mode === 'neg') return -1;
              if (mode === 'inf') return Number.POSITIVE_INFINITY;
              if (mode === 'float') return 1.5;
              return lengthReads === 1 ? 1 : HUGE_SPARSE_LEN;
            }
            if (prop === Symbol.iterator) {
              throw new Error('must not invoke Symbol.iterator on meta arrays');
            }
            if (typeof prop === 'string' && INDEX_KEY_RE.test(prop)) {
              indexReads += 1;
              if (indexReads > FAIL_FAST_INDEX_CAP) {
                throw new Error('UNBOUNDED_INDEX_SCAN');
              }
            }
            return Reflect.get(t, prop, receiver);
          },
          getOwnPropertyDescriptor(t, prop) {
            if (typeof prop === 'string' && INDEX_KEY_RE.test(prop)) {
              indexReads += 1;
              if (indexReads > FAIL_FAST_INDEX_CAP) {
                throw new Error('UNBOUNDED_INDEX_SCAN');
              }
            }
            return Reflect.getOwnPropertyDescriptor(t, prop);
          },
        });
        return {
          proxy,
          getIndexReads: () => indexReads,
          getLengthReads: () => lengthReads,
        };
      };

      const modes = ['throw', 'nan', 'neg', 'inf', 'float', 'toctou_flip'] as const;
      for (const mode of modes) {
        const relicProxy = makeHostileLengthProxy<string>(mode, CONTENT_PACK.relics[0]!.id);
        const unlockProxy = makeHostileLengthProxy<MetaUnlockNotice>(mode, makeValidUnlockNotice());
        const chronicleProxy = makeHostileLengthProxy<RunChronicleEntry>(mode, makeValidChronicleEntry(1));
        const starterProxy = makeHostileLengthProxy<string>(mode, 'echo_eave');
        const affixProxy = makeHostileLengthProxy<string>(mode, CONTENT_PACK.affixes[0]!.id);

        const base = makeBaseMeta();
        const meta: MetaProgress = {
          ...base,
          unlockedRelicIds: relicProxy.proxy,
          lastRunUnlocks: unlockProxy.proxy,
          chronicle: chronicleProxy.proxy,
          selectedStarterIds: starterProxy.proxy,
          codex: {
            ...base.codex,
            entries: {
              ...base.codex.entries,
              echo_eave: {
                ...base.codex.entries['echo_eave']!,
                discoveredAffixes: affixProxy.proxy,
              },
            },
          },
        };

        const storage = new MemoryStorage();
        const t0 = performance.now();
        let res!: ReturnType<typeof saveMetaProgress>;
        expect(() => {
          res = saveMetaProgress(meta, storage, () => 1797000011000, { content: CONTENT_PACK });
        }, `mode=${mode}: must never throw`).not.toThrow();
        const elapsedMs = performance.now() - t0;

        expect(elapsedMs, `mode=${mode}: < 50ms`).toBeLessThan(50);
        expect(res, `mode=${mode}: saves cleanly`).toEqual({ ok: true });
        expect(relicProxy.getLengthReads(), `mode=${mode}: relic single-read length`).toBe(1);
        expect(unlockProxy.getLengthReads(), `mode=${mode}: unlock single-read length`).toBe(1);
        expect(chronicleProxy.getLengthReads(), `mode=${mode}: chronicle single-read length`).toBe(1);
        expect(starterProxy.getLengthReads(), `mode=${mode}: starter single-read length`).toBe(1);
        expect(relicProxy.getIndexReads(), `mode=${mode}: bounded relic reads`).toBeLessThanOrEqual(2);
        expect(unlockProxy.getIndexReads(), `mode=${mode}: bounded unlock reads`).toBeLessThanOrEqual(2);
        expect(chronicleProxy.getIndexReads(), `mode=${mode}: bounded chronicle reads`).toBeLessThanOrEqual(2);
        expect(starterProxy.getIndexReads(), `mode=${mode}: bounded starter reads`).toBeLessThanOrEqual(2);

        const loaded = loadMetaSave(storage, { content: CONTENT_PACK });
        expect(loaded.status, `mode=${mode}: loadMetaSave ok`).toBe('ok');
      }
    });

    it('bounds sibling meta/chronicle helpers (recordRunChronicleEntry, mergeChronicleEntries, isValidMetaProgress, summarizeMetaChronicle, mergeMetaFromRun, mergeMetaProgressMonotonic, settleRunToMeta) on huge sparse arrays', () => {
      const sparseChronicle1 = createCountingArraySpy<RunChronicleEntry>(
        makeSparseArray<RunChronicleEntry>(HUGE_SPARSE_LEN),
      );
      const sparseChronicle2 = createCountingArraySpy<RunChronicleEntry>(
        makeSparseArray<RunChronicleEntry>(HUGE_SPARSE_LEN),
      );
      const sparseRelics = createCountingArraySpy<string>(
        makeSparseArray<string>(HUGE_SPARSE_LEN),
      );
      const sparseUnlocks = createCountingArraySpy<MetaUnlockNotice>(
        makeSparseArray<MetaUnlockNotice>(HUGE_SPARSE_LEN),
      );
      const validEntry = makeValidChronicleEntry(1);

      const t0 = performance.now();
      expect(recordRunChronicleEntry(sparseChronicle1.proxy, validEntry)).toEqual([validEntry]);
      expect(mergeChronicleEntries(sparseChronicle1.proxy, sparseChronicle2.proxy)).toEqual([]);

      const metaWithSparse: MetaProgress = {
        ...makeBaseMeta(),
        unlockedRelicIds: sparseRelics.proxy,
        lastRunUnlocks: sparseUnlocks.proxy,
        chronicle: sparseChronicle1.proxy,
      };
      expect(isValidMetaProgress(metaWithSparse, { content: CONTENT_PACK })).toBe(false);
      expect(summarizeMetaChronicle(metaWithSparse, CONTENT_PACK).recentRuns).toEqual([]);

      const run = createRun(14612, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      const mergedFromRun = mergeMetaFromRun(metaWithSparse, run, { content: CONTENT_PACK });
      expect(mergedFromRun.unlockedRelicIds).toEqual([]);

      const mergedMonotonic = mergeMetaProgressMonotonic(
        metaWithSparse,
        makeBaseMeta(),
        CONTENT_PACK,
      );
      expect(mergedMonotonic.unlockedRelicIds).toEqual([CONTENT_PACK.relics[0]!.id]);

      const settledNonTerm = settleRunToMeta(metaWithSparse, run, CONTENT_PACK);
      expect(settledNonTerm.unlockedRelicIds).toEqual([]);

      const elapsedMs = performance.now() - t0;
      expect(elapsedMs).toBeLessThan(50);
      expect(sparseChronicle1.didExceedCap()).toBe(false);
      expect(sparseChronicle1.getIndexReads()).toBe(0);
      expect(sparseChronicle2.didExceedCap()).toBe(false);
      expect(sparseChronicle2.getIndexReads()).toBe(0);
      expect(sparseRelics.didExceedCap()).toBe(false);
      expect(sparseRelics.getIndexReads()).toBe(0);
      expect(sparseUnlocks.didExceedCap()).toBe(false);
      expect(sparseUnlocks.getIndexReads()).toBe(0);
    });
  });

  describe('(e) Normal valid saveMetaProgress -> loadMetaSave round-trip & bounded sparse cleanup', () => {
    it('preserves 100% lossless round-trip for a full valid MetaProgress payload', () => {
      const storage = new MemoryStorage();
      const validSummary: HubLastRunSummary = {
        outcome: 'victory',
        floorReached: 5,
        maxFloors: 5,
        newlyPactedSpeciesIds: ['echo_eave'],
        battlesWon: 7,
        difficultyId: 'standard',
        deathCause: null,
        relicsCollected: 2,
        codexBoundBefore: 1,
      };
      const validChronicle: readonly RunChronicleEntry[] = [
        makeValidChronicleEntry(2),
        makeValidChronicleEntry(1),
      ];
      const validNotices: readonly MetaUnlockNotice[] = [makeValidUnlockNotice()];
      const fullMeta: MetaProgress = {
        ...makeBaseMeta(),
        selectedStarterIds: ['echo_eave', 'corrode_moss'],
        selectedDifficultyId: 'standard',
        lastRunSummary: validSummary,
        lastRunUnlocks: validNotices,
        chronicle: validChronicle,
        difficultyRecords: {
          standard: {
            runs: 4,
            victories: 2,
            currentStreak: 1,
            bestStreak: 2,
            bestFloor: 5,
            fastestVictoryTurns: 25,
          },
        },
      };

      expect(saveMetaProgress(fullMeta, storage, () => 1797000012000, { content: CONTENT_PACK })).toEqual({
        ok: true,
      });
      const loaded = loadMetaSave(storage, { content: CONTENT_PACK });
      expect(loaded.status).toBe('ok');
      if (loaded.status === 'ok') {
        expect(loaded.data.unlockedRelicIds).toEqual(fullMeta.unlockedRelicIds);
        expect(loaded.data.selectedStarterIds).toEqual(['echo_eave', 'corrode_moss']);
        expect(loaded.data.lastRunSummary).toEqual(validSummary);
        expect(loaded.data.lastRunUnlocks).toEqual(validNotices);
        expect(loaded.data.chronicle).toEqual(validChronicle);
        expect(loaded.data.difficultyRecords).toEqual(fullMeta.difficultyRecords);
        expect(loaded.data.codex.entries['echo_eave']?.discoveredAffixes).toEqual([
          CONTENT_PACK.affixes[0]!.id,
        ]);
      }
    });

    it('cleanly skips holes inside a small bounded sparse unlockedRelicIds array (len <= 4096)', () => {
      const storage = new MemoryStorage();
      const r0 = CONTENT_PACK.relics[0]!.id;
      const r1 = CONTENT_PACK.relics[1]!.id;
      const smallSparse = makeSparseArray<string>(32, { 3: r1, 17: r0 });
      const meta: MetaProgress = {
        ...makeBaseMeta(),
        unlockedRelicIds: smallSparse,
      };

      expect(saveMetaProgress(meta, storage, () => 1797000013000, { content: CONTENT_PACK })).toEqual({
        ok: true,
      });
      const loaded = loadMetaSave(storage, { content: CONTENT_PACK });
      expect(loaded.status).toBe('ok');
      if (loaded.status === 'ok') {
        expect(loaded.data.unlockedRelicIds).toEqual([r0, r1].sort());
      }
    });

    it('completes in < 50ms on raw unwrapped native sparse arrays (length = 100_000_000) across every meta array slot', () => {
      const storage = new MemoryStorage();
      const base = makeBaseMeta();
      const rawSparseRelics = makeSparseArray<string>(HUGE_SPARSE_LEN, {
        0: CONTENT_PACK.relics[0]!.id,
      });
      const rawSparseUnlocks = makeSparseArray<MetaUnlockNotice>(HUGE_SPARSE_LEN, {
        0: makeValidUnlockNotice(),
      });
      const rawSparseChronicle = makeSparseArray<RunChronicleEntry>(HUGE_SPARSE_LEN, {
        0: makeValidChronicleEntry(1),
      });
      const rawSparseAffixes = makeSparseArray<string>(HUGE_SPARSE_LEN, {
        0: CONTENT_PACK.affixes[0]!.id,
      });
      const rawSparseNewlyPacted = makeSparseArray<string>(HUGE_SPARSE_LEN, { 0: 'echo_eave' });
      const rawSparseStarters = makeSparseArray<string>(HUGE_SPARSE_LEN, { 0: 'echo_eave' });

      const meta: MetaProgress = {
        ...base,
        unlockedRelicIds: rawSparseRelics,
        lastRunUnlocks: rawSparseUnlocks,
        chronicle: rawSparseChronicle,
        selectedStarterIds: rawSparseStarters,
        lastRunSummary: {
          outcome: 'victory',
          floorReached: 5,
          maxFloors: 5,
          newlyPactedSpeciesIds: rawSparseNewlyPacted,
          battlesWon: 3,
          difficultyId: 'standard',
          deathCause: null,
        },
        codex: {
          ...base.codex,
          entries: {
            ...base.codex.entries,
            echo_eave: {
              ...base.codex.entries['echo_eave']!,
              discoveredAffixes: rawSparseAffixes,
            },
          },
        },
      };

      const t0 = performance.now();
      const res = saveMetaProgress(meta, storage, () => 1797000014000, { content: CONTENT_PACK });
      const elapsedMs = performance.now() - t0;

      expect(res).toEqual({ ok: true });
      expect(elapsedMs).toBeLessThan(50);

      const loaded = loadMetaSave(storage, { content: CONTENT_PACK });
      expect(loaded.status).toBe('ok');
      if (loaded.status === 'ok') {
        expect(loaded.data.unlockedRelicIds).toEqual([]);
        expect(loaded.data.lastRunUnlocks).toEqual([]);
        expect(loaded.data.chronicle).toBeUndefined();
        expect(loaded.data.lastRunSummary).toBeNull();
        expect(loaded.data.codex.entries['echo_eave']?.discoveredAffixes).toEqual([]);
      }
    });
  });

  describe('R2 Red-Team Hardening ([P1-1], [P2-1..3], & containsUnsafeOwnKey)', () => {
    function makeFlippingChronicleEntry(
      runNumber: number,
      field: 'partySpeciesIds' | 'relicIds',
      validReads: number,
      validValue: readonly string[],
      flippedValue: readonly string[],
    ): RunChronicleEntry {
      const entry: Record<string, unknown> = { ...makeValidChronicleEntry(runNumber) };
      let reads = 0;
      Object.defineProperty(entry, field, {
        enumerable: true,
        configurable: true,
        get() {
          reads += 1;
          return reads <= validReads ? validValue : flippedValue;
        },
      });
      return entry as unknown as RunChronicleEntry;
    }

    function makeFlippingSummary(
      validReads: number,
      flippedNewlyPacted: readonly string[],
    ): HubLastRunSummary {
      const summary: Record<string, unknown> = {
        outcome: 'victory',
        floorReached: 5,
        maxFloors: 5,
        battlesWon: 4,
        difficultyId: 'standard',
        deathCause: null,
      };
      let reads = 0;
      Object.defineProperty(summary, 'newlyPactedSpeciesIds', {
        enumerable: true,
        configurable: true,
        get() {
          reads += 1;
          return reads <= validReads ? ['echo_eave'] : flippedNewlyPacted;
        },
      });
      return summary as unknown as HubLastRunSummary;
    }

    it('[P1-1a] summarizeMetaChronicle drops TOCTOU-flipped entry instead of leaking [""] sentinel', () => {
      const spy = createCountingArraySpy<string>(makeSparseArray<string>(HUGE_SPARSE_LEN));
      const flippingEntry = makeFlippingChronicleEntry(1, 'partySpeciesIds', 1, ['echo_eave'], spy.proxy);
      const meta: MetaProgress = { ...makeBaseMeta(), chronicle: [flippingEntry] };
      const t0 = performance.now();
      const summary = summarizeMetaChronicle(meta, CONTENT_PACK);
      expect(performance.now() - t0).toBeLessThan(50);
      expect(spy.didExceedCap()).toBe(false);
      expect(spy.getIndexReads()).toBe(0);
      expect(summary.recentRuns).toEqual([]);
    });

    it('[P1-1b] standalone sanitizeChronicleForMeta and non-terminal settleRunToMeta drop TOCTOU [""] sentinel', () => {
      const spy1 = createCountingArraySpy<string>(makeSparseArray<string>(HUGE_SPARSE_LEN));
      const flipping1 = makeFlippingChronicleEntry(1, 'partySpeciesIds', 1, ['echo_eave'], spy1.proxy);
      const cleaned = sanitizeChronicleForMeta([flipping1], 5, 2, 4);
      expect(spy1.didExceedCap()).toBe(false);
      expect(spy1.getIndexReads()).toBe(0);
      expect(cleaned).toEqual([]);

      const spy2 = createCountingArraySpy<string>(makeSparseArray<string>(HUGE_SPARSE_LEN));
      const flipping2 = makeFlippingChronicleEntry(2, 'relicIds', 1, [CONTENT_PACK.relics[0]!.id], spy2.proxy);
      const activeRun = createRun(14620, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      const settled = settleRunToMeta(
        { ...makeBaseMeta(), chronicle: [flipping2] },
        activeRun,
        CONTENT_PACK,
      );
      expect(spy2.didExceedCap()).toBe(false);
      expect(spy2.getIndexReads()).toBe(0);
      expect(settled.chronicle).toEqual([]);
      expect(isValidMetaProgress(settled, { content: CONTENT_PACK })).toBe(true);
    });

    it('[P1-1c] recordRunChronicleEntry drops TOCTOU-flipped prevChronicle entry without leaking [""] sentinel', () => {
      const spy = createCountingArraySpy<string>(makeSparseArray<string>(HUGE_SPARSE_LEN));
      const flippingPrev = makeFlippingChronicleEntry(1, 'partySpeciesIds', 1, ['echo_eave'], spy.proxy);
      const freshEntry = makeValidChronicleEntry(2);
      const recorded = recordRunChronicleEntry([flippingPrev], freshEntry);
      expect(spy.didExceedCap()).toBe(false);
      expect(spy.getIndexReads()).toBe(0);
      expect(recorded).toEqual([freshEntry]);
      expect(isValidRunChronicle(recorded)).toBe(true);
    });

    it('[P1-1d] mergeChronicleEntries prevents BOTH read #2 JSON.stringify DoS AND read #3 [""] sentinel leak', () => {
      // Read #2 flip (previously fed 100M sparse array into JSON.stringify in chronicleEntryFingerprint)
      const spyRead2 = createCountingArraySpy<string>(makeSparseArray<string>(HUGE_SPARSE_LEN));
      const flipRead2 = makeFlippingChronicleEntry(1, 'partySpeciesIds', 1, ['echo_eave'], spyRead2.proxy);
      const t0 = performance.now();
      const merged2 = mergeChronicleEntries([flipRead2], []);
      expect(performance.now() - t0).toBeLessThan(50);
      expect(spyRead2.didExceedCap()).toBe(false);
      expect(spyRead2.getIndexReads()).toBe(0);
      expect(merged2).toEqual([]);

      // Read #3 flip (previously passed fingerprint on read #2, then leaked [''] on read #3 clone)
      const spyRead3 = createCountingArraySpy<string>(makeSparseArray<string>(HUGE_SPARSE_LEN));
      const flipRead3 = makeFlippingChronicleEntry(1, 'partySpeciesIds', 2, ['echo_eave'], spyRead3.proxy);
      const t1 = performance.now();
      const merged3 = mergeChronicleEntries([flipRead3], []);
      expect(performance.now() - t1).toBeLessThan(50);
      expect(spyRead3.didExceedCap()).toBe(false);
      expect(spyRead3.getIndexReads()).toBe(0);
      expect(merged3 !== undefined && isValidRunChronicle(merged3)).toBe(true);
      for (const e of merged3 ?? []) {
        expect(isValidChronicleEntry(e)).toBe(true);
        expect(e.partySpeciesIds).not.toContain('');
      }
    });

    it('[P1-1e] mergeMetaProgressMonotonic -> pickConsistentSummary blocks TOCTOU DoS and [""] sentinel leak', () => {
      for (const validReads of [1, 2, 3, 4] as const) {
        const spy = createCountingArraySpy<string>(makeSparseArray<string>(HUGE_SPARSE_LEN));
        const flippingSummary = makeFlippingSummary(validReads, spy.proxy);
        const t0 = performance.now();
        const merged = mergeMetaProgressMonotonic(
          { ...makeBaseMeta(), lastRunSummary: flippingSummary },
          makeBaseMeta(),
          CONTENT_PACK,
        );
        expect(performance.now() - t0, `validReads=${String(validReads)}`).toBeLessThan(50);
        expect(spy.didExceedCap(), `validReads=${String(validReads)}: no spin`).toBe(false);
        expect(spy.getIndexReads(), `validReads=${String(validReads)}: 0 sparse reads`).toBe(0);
        if (merged.lastRunSummary !== null && merged.lastRunSummary !== undefined) {
          expect(isValidHubLastRunSummary(merged.lastRunSummary)).toBe(true);
          expect(merged.lastRunSummary.newlyPactedSpeciesIds).not.toContain('');
        }
        if (validReads === 1) {
          expect(merged.lastRunSummary).toBeNull();
        }
      }
    });

    it('[P1-1f] normalizeValidatedMetaProgress and exportMetaBackupCode reject post-clone [""] sentinels and invalid post-clone meta', () => {
      // Direct normalizeValidatedMetaProgress must never leak ['']
      const spySummary = createCountingArraySpy<string>(makeSparseArray<string>(HUGE_SPARSE_LEN));
      const spyChronicle = createCountingArraySpy<string>(makeSparseArray<string>(HUGE_SPARSE_LEN));
      const normalized = normalizeValidatedMetaProgress(
        {
          ...makeBaseMeta(),
          lastRunSummary: {
            outcome: 'victory',
            floorReached: 5,
            maxFloors: 5,
            newlyPactedSpeciesIds: spySummary.proxy,
            battlesWon: 4,
            difficultyId: 'standard',
            deathCause: null,
          },
          chronicle: [{ ...makeValidChronicleEntry(1), partySpeciesIds: spyChronicle.proxy }],
        },
        CONTENT_PACK,
      );
      expect(spySummary.getIndexReads()).toBe(0);
      expect(spyChronicle.getIndexReads()).toBe(0);
      expect(normalized.lastRunSummary).toBeNull();
      expect(normalized.chronicle).toEqual([]);

      // exportMetaBackupCode with TOCTOU flip on chronicle[0].partySpeciesIds
      const spyExportParty = createCountingArraySpy<string>(makeSparseArray<string>(HUGE_SPARSE_LEN));
      const flipExportChronicle = makeFlippingChronicleEntry(
        1,
        'partySpeciesIds',
        2,
        ['echo_eave'],
        spyExportParty.proxy,
      );
      const exportRes1 = exportMetaBackupCode(
        { ...makeBaseMeta(), chronicle: [flipExportChronicle] },
        { content: CONTENT_PACK },
      );
      expect(spyExportParty.didExceedCap()).toBe(false);
      expect(spyExportParty.getIndexReads()).toBe(0);
      if (exportRes1.ok) {
        const imported1 = importMetaBackupCode(exportRes1.code, undefined, { content: CONTENT_PACK });
        expect(imported1.ok, 'exported backup code must always be cleanly importable').toBe(true);
        if (imported1.ok) {
          expect(imported1.meta.chronicle ?? []).toEqual([]);
        }
      }

      // exportMetaBackupCode with TOCTOU flip producing inconsistent post-clone meta (maxFloor 2 -> 5 with bestFloor=2)
      // Read #1 containsUnsafeOwnKey, #2 isValidChronicleEntry, #3 isConsistentRunChronicle, #4 cloneChronicleEntry
      const baseFloor2: MetaProgress = { ...makeBaseMeta(), bestFloor: 2 };
      const flipMaxFloor: Record<string, unknown> = { ...makeValidChronicleEntry(1), maxFloor: 2 };
      let mfReads = 0;
      Object.defineProperty(flipMaxFloor, 'maxFloor', {
        enumerable: true,
        configurable: true,
        get() {
          mfReads += 1;
          return mfReads <= 3 ? 2 : 5;
        },
      });
      const exportRes2 = exportMetaBackupCode(
        { ...baseFloor2, chronicle: [flipMaxFloor as unknown as RunChronicleEntry] },
        { content: CONTENT_PACK },
      );
      // R150 [AUD-12A-5] single-pass snapshot rejects accessor descriptors up front without invoking getters (mfReads === 0).
      expect(mfReads).toBe(0);
      expect(exportRes2).toEqual({ ok: false, reason: 'invalid_meta' });
    });

    it('[P1-1g] mergeMetaFromRun single-reads prev.chronicle, never throws on hostile getters, and never leaks [""] sentinel', () => {
      const run = createRun(14621, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });

      // Flipping entry partySpeciesIds on clone read must NOT leak ['']
      const spy = createCountingArraySpy<string>(makeSparseArray<string>(HUGE_SPARSE_LEN));
      const flippingEntry = makeFlippingChronicleEntry(1, 'partySpeciesIds', 1, ['echo_eave'], spy.proxy);
      const merged = mergeMetaFromRun(
        { ...makeBaseMeta(), chronicle: [flippingEntry] },
        run,
        { content: CONTENT_PACK },
      );
      expect(spy.didExceedCap()).toBe(false);
      expect(spy.getIndexReads()).toBe(0);
      expect(merged.chronicle).toBeUndefined();

      // Single-read getter on prev.chronicle throwing on read #2 succeeds cleanly
      const singleReadMeta: Record<string, unknown> = { ...makeBaseMeta() };
      const validChronicle = [makeValidChronicleEntry(1)];
      let chronicleGetterReads = 0;
      Object.defineProperty(singleReadMeta, 'chronicle', {
        enumerable: true,
        configurable: true,
        get() {
          chronicleGetterReads += 1;
          if (chronicleGetterReads > 1) {
            throw new Error('prev.chronicle must only be read once');
          }
          return validChronicle;
        },
      });
      let mergedSingle!: MetaProgress;
      expect(() => {
        mergedSingle = mergeMetaFromRun(singleReadMeta as unknown as MetaProgress, run, {
          content: CONTENT_PACK,
        });
      }).not.toThrow();
      expect(chronicleGetterReads).toBe(1);
      expect(mergedSingle.chronicle).toEqual(validChronicle);

      // Throwing getter on prev.chronicle read #1 does not throw uncaught
      const throwingMeta: Record<string, unknown> = { ...makeBaseMeta() };
      Object.defineProperty(throwingMeta, 'chronicle', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('prev.chronicle boom');
        },
      });
      let mergedThrowing!: MetaProgress;
      expect(() => {
        mergedThrowing = mergeMetaFromRun(throwingMeta as unknown as MetaProgress, run, {
          content: CONTENT_PACK,
        });
      }).not.toThrow();
      expect(mergedThrowing.chronicle).toBeUndefined();
    });

    it('[P2-1] bounds hasCodexChanged on 100_000_000 sparse discoveredAffixes and hostile Proxy .length getters', () => {
      const baseCodex = makeBaseMeta().codex;

      // 1. Two distinct 100M sparse discoveredAffixes arrays -> O(1) fail-closed `true`, 0 index reads
      const spyA = createCountingArraySpy<string>(makeSparseArray<string>(HUGE_SPARSE_LEN));
      const spyB = createCountingArraySpy<string>(makeSparseArray<string>(HUGE_SPARSE_LEN));
      const codexA = {
        ...baseCodex,
        entries: {
          ...baseCodex.entries,
          echo_eave: { ...baseCodex.entries['echo_eave']!, discoveredAffixes: spyA.proxy },
        },
      };
      const codexB = {
        ...baseCodex,
        entries: {
          ...baseCodex.entries,
          echo_eave: { ...baseCodex.entries['echo_eave']!, discoveredAffixes: spyB.proxy },
        },
      };
      const t0 = performance.now();
      expect(hasCodexChanged(codexA, codexB)).toBe(true);
      expect(performance.now() - t0).toBeLessThan(50);
      expect(spyA.didExceedCap()).toBe(false);
      expect(spyB.didExceedCap()).toBe(false);
      expect(spyA.getIndexReads()).toBe(0);
      expect(spyB.getIndexReads()).toBe(0);
      expect(spyA.getLengthReads()).toBe(1);
      expect(spyB.getLengthReads()).toBe(1);

      // 2. Hostile Proxy .length getter (throwing & TOCTOU flip 1 -> 100M) -> never throws, fails closed `true`
      for (const mode of ['throw', 'toctou_flip'] as const) {
        let lenReads = 0;
        let idxReads = 0;
        const hostileProxy = new Proxy(['affix_sharp_fang'], {
          get(t, prop, receiver) {
            if (prop === 'length') {
              lenReads += 1;
              if (mode === 'throw') throw new Error('hasCodexChanged length boom');
              return lenReads === 1 ? 1 : HUGE_SPARSE_LEN;
            }
            if (typeof prop === 'string' && INDEX_KEY_RE.test(prop)) {
              idxReads += 1;
              if (idxReads > FAIL_FAST_INDEX_CAP) {
                throw new Error('UNBOUNDED_INDEX_SCAN');
              }
            }
            return Reflect.get(t, prop, receiver);
          },
        });
        const hostileCodex = {
          ...baseCodex,
          entries: {
            ...baseCodex.entries,
            echo_eave: { ...baseCodex.entries['echo_eave']!, discoveredAffixes: hostileProxy },
          },
        };
        const otherCodex = {
          ...baseCodex,
          entries: {
            ...baseCodex.entries,
            echo_eave: { ...baseCodex.entries['echo_eave']!, discoveredAffixes: ['affix_sharp_fang'] },
          },
        };
        let changed = false;
        expect(() => {
          changed = hasCodexChanged(hostileCodex, otherCodex);
        }, `hasCodexChanged mode=${mode}: must not throw`).not.toThrow();
        expect(lenReads, `hasCodexChanged mode=${mode}: single-read .length`).toBe(1);
        expect(idxReads, `hasCodexChanged mode=${mode}: bounded index reads`).toBeLessThanOrEqual(2);
        if (mode === 'throw') {
          expect(changed).toBe(true);
        }
      }

      // 3. Normal equal vs differing discoveredAffixes still exact
      const copySame = {
        ...baseCodex,
        entries: {
          ...baseCodex.entries,
          echo_eave: {
            ...baseCodex.entries['echo_eave']!,
            discoveredAffixes: [...baseCodex.entries['echo_eave']!.discoveredAffixes],
          },
        },
      };
      expect(hasCodexChanged(baseCodex, copySame)).toBe(false);
    });

    it('[P2-2] single-reads defaultStarterSpeciesIds.length in resolveDefaultStarterSpeciesIds and starterIds in updateHubSelection', () => {
      // 1. resolveDefaultStarterSpeciesIds single-read .length
      const starterSpy = createCountingArraySpy<string>(['echo_eave', 'corrode_moss']);
      const customPack: ContentPack = {
        ...CONTENT_PACK,
        defaultStarterSpeciesIds: starterSpy.proxy,
      };
      const resolved = resolveDefaultStarterSpeciesIds(customPack);
      expect(resolved).toEqual(['echo_eave', 'corrode_moss']);
      expect(starterSpy.getLengthReads()).toBe(1);

      // 2. updateHubSelection single-read selection.starterIds
      let getterReads = 0;
      const selection: Record<string, unknown> = {};
      Object.defineProperty(selection, 'starterIds', {
        enumerable: true,
        configurable: true,
        get() {
          getterReads += 1;
          if (getterReads > 1) {
            throw new Error('selection.starterIds must only be read once');
          }
          return ['echo_eave', 'corrode_moss'];
        },
      });
      const selRes = updateHubSelection(
        makeBaseMeta(),
        selection as Parameters<typeof updateHubSelection>[1],
        CONTENT_PACK,
      );
      expect(getterReads).toBe(1);
      expect(selRes.ok).toBe(true);
    });

    it('[P2-3] rejects NaN, Infinity, negative, fractional, and non-number maxLen in readBoundedArrayLength', () => {
      const sample = ['a', 'b'];
      expect(readBoundedArrayLength(sample, Number.NaN)).toBeNull();
      expect(readBoundedArrayLength(sample, Number.POSITIVE_INFINITY)).toBeNull();
      expect(readBoundedArrayLength(sample, Number.NEGATIVE_INFINITY)).toBeNull();
      expect(readBoundedArrayLength(sample, -1)).toBeNull();
      expect(readBoundedArrayLength(sample, 1.5)).toBeNull();
      expect(readBoundedArrayLength(sample, '10' as unknown as number)).toBeNull();
      expect(readBoundedArrayLength(sample, 2)).toBe(2);
      expect(readBoundedArrayLength([], 0)).toBe(0);
    });

    it('[Bonus] containsUnsafeOwnKey rejects length=65537 arrays with smuggled __proto__ AND in-memory arrays with own non-index unsafe keys', () => {
      // 1. Oversized array (65537 > 65536) with smuggled __proto__ at index 65536 -> rejected O(1) with 0 index reads
      const smuggled = Object.create(null) as Record<string, unknown>;
      Object.defineProperty(smuggled, '__proto__', {
        value: { polluted: true },
        enumerable: true,
        configurable: true,
      });
      const oversizedArr = makeSparseArray<unknown>(65537, { 65536: smuggled });
      const oversizedSpy = createCountingArraySpy<unknown>(oversizedArr);
      expect(containsUnsafeOwnKey(oversizedSpy.proxy)).toBe(true);
      expect(oversizedSpy.getIndexReads()).toBe(0);

      // 2. Small in-memory arrays carrying own non-index '__proto__', 'constructor', or 'prototype' properties
      for (const unsafeKey of ['__proto__', 'constructor', 'prototype'] as const) {
        const arr: unknown[] = ['safe_element'];
        Object.defineProperty(arr, unsafeKey, {
          value: { evil: true },
          enumerable: true,
          configurable: true,
        });
        expect(
          containsUnsafeOwnKey(arr),
          `array with own ${unsafeKey} property must be rejected`,
        ).toBe(true);
      }
    });
  });
});
