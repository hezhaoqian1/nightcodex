import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  MAX_CODEX_ENTRIES,
  MAX_SAFE_JSON_SCAN_DEPTH,
  containsUnsafeOwnKey,
  snapshotPlainMetaValue,
} from '../src/save/chronicleCore';
import {
  exportMetaBackupCode,
  importMetaBackupCode,
  isValidCodexSnapshot,
  isValidMetaProgress,
  mergeMetaProgressMonotonic,
  normalizeValidatedMetaProgress,
} from '../src/save/chronicle';
import {
  createDefaultMetaProgress,
  evaluateMetaProgress,
  mergeCodexMonotonic,
  settleRunToMeta,
  type MetaProgress,
} from '../src/save/progression';
import {
  loadMetaSave,
  mergeMetaFromRun,
  saveMetaProgress,
  type StorageLike,
} from '../src/save/storage';
import { createRun, type CodexEntry, type CodexSnapshot, type RunState } from '../src/sim/index';

const HUGE_ENTRY_COUNT = 200_000;
const PER_OBJECT_KEY_CAP = 8192;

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

function makeBaseMeta(): MetaProgress {
  const base = createDefaultMetaProgress(CONTENT_PACK);
  const codex: CodexSnapshot = {
    entries: {
      corrode_moss: {
        speciesId: 'corrode_moss',
        seenCount: 2,
        pactedCount: 1,
        discoveredAffixes: [],
      },
      echo_eave: {
        speciesId: 'echo_eave',
        seenCount: 3,
        pactedCount: 1,
        discoveredAffixes: [CONTENT_PACK.affixes[0]!.id],
      },
    },
    pactedSpeciesCount: 2,
    totalSpeciesCount: CONTENT_PACK.species.length,
    globalBonusBp: Math.min(1000, Math.floor((2 * 1000) / CONTENT_PACK.species.length)),
  };
  const evaluated = evaluateMetaProgress(
    {
      codex,
      unlockedRelicIds: [CONTENT_PACK.relics[0]!.id],
      bestFloor: 3,
      runsCompleted: 1,
      runsAttempted: 2,
    },
    CONTENT_PACK,
  );
  return {
    ...base,
    codex,
    unlockedRelicIds: [CONTENT_PACK.relics[0]!.id],
    bestFloor: 3,
    runsCompleted: 1,
    runsAttempted: 2,
    unlockedStarterIds: evaluated.unlockedStarterIds,
    unlockedStartingRelicIds: evaluated.unlockedStartingRelicIds,
    unlockedDifficultyIds: evaluated.unlockedDifficultyIds,
    unlockedRuleIds: evaluated.unlockedRuleIds,
  };
}

function makeHugeEntries(count: number, prefix = 'sp_'): Record<string, CodexEntry> {
  const entries: Record<string, CodexEntry> = {};
  for (let i = 0; i < count; i += 1) {
    const id = `${prefix}${String(i)}`;
    entries[id] = {
      speciesId: id,
      seenCount: 1,
      pactedCount: 1,
      discoveredAffixes: [],
    };
  }
  return entries;
}

function makeHugeCodex(count = HUGE_ENTRY_COUNT): CodexSnapshot {
  return {
    entries: makeHugeEntries(count),
    pactedSpeciesCount: count,
    totalSpeciesCount: Math.max(CONTENT_PACK.species.length, count),
    globalBonusBp: 1000,
  };
}

function makeTerminalRun(phase: 'victory' | 'gameover' = 'victory', codexOverride?: CodexSnapshot): RunState {
  const base = createRun(15305, {
    starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
    content: CONTENT_PACK,
  });
  return {
    ...base,
    phase,
    floor: 3,
    tick: 25,
    codex: codexOverride ?? base.codex,
    stats: {
      ...base.stats,
      maxFloorReached: 3,
      battlesWon: 4,
      stepsTaken: 25,
      pactsSucceeded: 1,
    },
  };
}

function makeBinaryDiamondDag(depth: number): {
  readonly root: Record<string, unknown>;
  readonly leaf: Record<string, unknown>;
} {
  const leaf: Record<string, unknown> = { value: 42, tag: 'r153_leaf' };
  let node: Record<string, unknown> = leaf;
  for (let i = 0; i < depth; i += 1) {
    node = { a: node, b: node };
  }
  return { root: node, leaf };
}

describe('R153 Core Audit [R153-5][P1]: codex.entries 512 cap & snapshotPlainMetaNode DAG memoization + key cap', () => {
  describe('1. 200k-key codex.entries bounded enumeration & MAX_CODEX_ENTRIES (512) enforcement', () => {
    // Shared 200k codex fixture built once so test time measures only the functions under test.
    const hugeCodex = makeHugeCodex(HUGE_ENTRY_COUNT);

    it('mergeCodexMonotonic bounds 200k-key codex.entries to <= MAX_CODEX_ENTRIES (512), preserves valid sibling side, and stays fast', () => {
      const validMeta = makeBaseMeta();

      const t0 = performance.now();
      const single = mergeCodexMonotonic(undefined, hugeCodex, CONTENT_PACK.species.length);
      const dtSingle = performance.now() - t0;

      expect(Object.keys(single.entries).length).toBeLessThanOrEqual(MAX_CODEX_ENTRIES);
      expect(single.pactedSpeciesCount).toBeLessThanOrEqual(MAX_CODEX_ENTRIES);
      expect(isValidCodexSnapshot(single)).toBe(true);
      expect(dtSingle).toBeLessThan(250);

      // Valid prev + poisoned 200k incoming preserves prev entries intact
      const t1 = performance.now();
      const prevWins = mergeCodexMonotonic(validMeta.codex, hugeCodex, CONTENT_PACK.species.length);
      const dtPrev = performance.now() - t1;
      expect(Object.keys(prevWins.entries).length).toBe(2);
      expect(prevWins.entries['echo_eave']?.pactedCount).toBe(1);
      expect(prevWins.entries['corrode_moss']?.pactedCount).toBe(1);
      expect(prevWins.pactedSpeciesCount).toBe(2);
      expect(isValidCodexSnapshot(prevWins)).toBe(true);
      expect(dtPrev).toBeLessThan(250);

      // Poisoned 200k prev + valid incoming preserves incoming entries intact
      const t2 = performance.now();
      const incomingWins = mergeCodexMonotonic(hugeCodex, validMeta.codex, CONTENT_PACK.species.length);
      const dtIncoming = performance.now() - t2;
      expect(Object.keys(incomingWins.entries).length).toBe(2);
      expect(incomingWins.entries['echo_eave']?.pactedCount).toBe(1);
      expect(incomingWins.pactedSpeciesCount).toBe(2);
      expect(isValidCodexSnapshot(incomingWins)).toBe(true);
      expect(dtIncoming).toBeLessThan(250);
    });

    it('mergeMetaFromRun caps 200k-key codex.entries to <= MAX_CODEX_ENTRIES (512) and keeps downstream saveMetaProgress valid', () => {
      const validMeta = makeBaseMeta();
      const hugeRun = makeTerminalRun('victory', hugeCodex);

      const t0 = performance.now();
      const merged = mergeMetaFromRun(validMeta, hugeRun, {
        incrementCompleted: true,
        incrementAttempted: true,
        authoritativeTotalSpecies: CONTENT_PACK.species.length,
        content: CONTENT_PACK,
      });
      const dt = performance.now() - t0;

      expect(Object.keys(merged.codex.entries).length).toBeLessThanOrEqual(MAX_CODEX_ENTRIES);
      expect(merged.codex.entries['echo_eave']?.pactedCount).toBe(1);
      expect(merged.codex.entries['corrode_moss']?.pactedCount).toBe(1);
      expect(dt).toBeLessThan(250);

      const storage = new MemoryStorage();
      expect(saveMetaProgress(merged, storage, () => 1798000001000, { content: CONTENT_PACK })).toEqual({
        ok: true,
      });
      expect(loadMetaSave(storage, { content: CONTENT_PACK }).status).toBe('ok');
    });

    it('settleRunToMeta caps 200k-key codex.entries in terminalState or prevMeta to <= MAX_CODEX_ENTRIES (512) and stays save-valid', () => {
      const validMeta = makeBaseMeta();
      const hugeRun = makeTerminalRun('victory', hugeCodex);

      const t0 = performance.now();
      const settledFromHugeRun = settleRunToMeta(validMeta, hugeRun, CONTENT_PACK);
      const dtRun = performance.now() - t0;

      expect(Object.keys(settledFromHugeRun.codex.entries).length).toBeLessThanOrEqual(MAX_CODEX_ENTRIES);
      expect(settledFromHugeRun.codex.entries['echo_eave']?.pactedCount).toBe(1);
      expect(dtRun).toBeLessThan(250);

      const storage1 = new MemoryStorage();
      expect(
        saveMetaProgress(settledFromHugeRun, storage1, () => 1798000002000, {
          content: CONTENT_PACK,
        }),
      ).toEqual({ ok: true });
      expect(loadMetaSave(storage1, { content: CONTENT_PACK }).status).toBe('ok');

      // Also when prevMeta itself carries 200k codex entries
      const hugePrevMeta: MetaProgress = { ...validMeta, codex: hugeCodex };
      const validRun = makeTerminalRun('victory');
      const t1 = performance.now();
      const settledFromHugePrev = settleRunToMeta(hugePrevMeta, validRun, CONTENT_PACK);
      const dtPrev = performance.now() - t1;

      expect(Object.keys(settledFromHugePrev.codex.entries).length).toBeLessThanOrEqual(MAX_CODEX_ENTRIES);
      expect(dtPrev).toBeLessThan(250);

      const storage2 = new MemoryStorage();
      expect(
        saveMetaProgress(settledFromHugePrev, storage2, () => 1798000003000, {
          content: CONTENT_PACK,
        }),
      ).toEqual({ ok: true });
      expect(loadMetaSave(storage2, { content: CONTENT_PACK }).status).toBe('ok');
    });

    it('normalizeValidatedMetaProgress (cloneCodexSnapshotCanonical) caps 200k-key codex.entries to <= MAX_CODEX_ENTRIES (512) and stays fast', () => {
      const validMeta = makeBaseMeta();
      const hugeMeta: MetaProgress = {
        ...validMeta,
        codex: hugeCodex,
      };

      const t0 = performance.now();
      const normalized = normalizeValidatedMetaProgress(hugeMeta, CONTENT_PACK);
      const dt = performance.now() - t0;

      expect(Object.keys(normalized.codex.entries).length).toBeLessThanOrEqual(MAX_CODEX_ENTRIES);
      expect(normalized.codex.pactedSpeciesCount).toBeLessThanOrEqual(MAX_CODEX_ENTRIES);
      expect(isValidCodexSnapshot(normalized.codex)).toBe(true);
      expect(isValidMetaProgress(normalized, { content: CONTENT_PACK })).toBe(true);
      expect(dt).toBeLessThan(250);
    });
  });

  describe('2. Mid-range oversized codex.entries (513..8192): deterministic cap, commutativity, known-species priority, & prototype safety', () => {
    it('mergeCodexMonotonic deterministically caps 1,000 entries to 512, keeps all known species over alphabetically-earlier unknown keys, and is insertion-order independent', () => {
      const allKnownIds = CONTENT_PACK.species.map((s) => s.id);
      const pairs: [string, CodexEntry][] = [];
      // 900 unknown keys starting with 'a_' (alphabetically BEFORE 'corrode_*', 'echo_*', 'ember_*', 'seal_*')
      for (let i = 0; i < 900; i += 1) {
        const id = `a_unknown_${String(i).padStart(4, '0')}`;
        pairs.push([
          id,
          {
            speciesId: id,
            seenCount: i % 5 === 0 ? 4 : 1,
            pactedCount: i % 5 === 0 ? 2 : 0,
            discoveredAffixes: [],
          },
        ]);
      }
      for (const spId of allKnownIds) {
        pairs.push([
          spId,
          {
            speciesId: spId,
            seenCount: 2,
            pactedCount: 1,
            discoveredAffixes: [],
          },
        ]);
      }

      const forwardEntries: Record<string, CodexEntry> = {};
      for (const [k, v] of pairs) {
        forwardEntries[k] = v;
      }
      const reverseEntries: Record<string, CodexEntry> = {};
      for (let i = pairs.length - 1; i >= 0; i -= 1) {
        const [k, v] = pairs[i]!;
        reverseEntries[k] = v;
      }

      const codexFwd: CodexSnapshot = {
        entries: forwardEntries,
        pactedSpeciesCount: pairs.length,
        totalSpeciesCount: 1000,
        globalBonusBp: 1000,
      };
      const codexRev: CodexSnapshot = {
        entries: reverseEntries,
        pactedSpeciesCount: pairs.length,
        totalSpeciesCount: 1000,
        globalBonusBp: 1000,
      };

      const resFwd = mergeCodexMonotonic(undefined, codexFwd, 1000);
      const resRev = mergeCodexMonotonic(undefined, codexRev, 1000);

      expect(Object.keys(resFwd.entries).length).toBe(MAX_CODEX_ENTRIES);
      expect(resFwd).toEqual(resRev);
      expect(Object.keys(resFwd.entries)).toEqual(Object.keys(resRev.entries));

      // ALL known species survive despite 900 alphabetically-earlier 'a_unknown_*' entries!
      for (const spId of allKnownIds) {
        expect(resFwd.entries[spId], `known species ${spId} must survive 512 cap`).toBeDefined();
      }
      // Pacted unknown entries (i % 5 === 0 -> 180 entries) prioritized over seen-only unknown entries
      expect(resFwd.entries['a_unknown_0000']?.pactedCount).toBe(2);
      expect(resFwd.entries['a_unknown_0895']?.pactedCount).toBe(2);
      expect(isValidCodexSnapshot(resFwd)).toBe(true);
    });

    it('mergeCodexMonotonic is strictly commutative and idempotent when merging two 512-entry codexes (union > 512)', () => {
      const allKnownIds = CONTENT_PACK.species.map((s) => s.id);
      const unknownCap = MAX_CODEX_ENTRIES - allKnownIds.length;

      const build512Codex = (prefix: string, pactedCount: number): CodexSnapshot => {
        const entries: Record<string, CodexEntry> = {};
        for (const spId of allKnownIds) {
          entries[spId] = { speciesId: spId, seenCount: 2, pactedCount: 1, discoveredAffixes: [] };
        }
        for (let i = 0; i < unknownCap; i += 1) {
          const id = `${prefix}${String(i).padStart(4, '0')}`;
          entries[id] = {
            speciesId: id,
            seenCount: pactedCount + 1,
            pactedCount,
            discoveredAffixes: [],
          };
        }
        return {
          entries,
          pactedSpeciesCount: MAX_CODEX_ENTRIES,
          totalSpeciesCount: 1000,
          globalBonusBp: Math.floor((MAX_CODEX_ENTRIES * 1000) / 1000),
        };
      };

      const codexA = build512Codex('a_dev_', 1);
      const codexB = build512Codex('b_dev_', 2);

      const ab = mergeCodexMonotonic(codexA, codexB, 1000);
      const ba = mergeCodexMonotonic(codexB, codexA, 1000);
      const abb = mergeCodexMonotonic(ab, codexB, 1000);

      expect(Object.keys(ab.entries).length).toBe(MAX_CODEX_ENTRIES);
      expect(ab).toEqual(ba);
      expect(Object.keys(ab.entries)).toEqual(Object.keys(ba.entries));
      expect(abb).toEqual(ab);
      expect(isValidCodexSnapshot(ab)).toBe(true);
      // Higher-pacted b_dev_* entries beat lower-pacted a_dev_* entries; all known species preserved
      for (const spId of allKnownIds) {
        expect(ab.entries[spId]).toBeDefined();
      }
      expect(ab.entries['b_dev_0000']?.pactedCount).toBe(2);
    });

    it('normalizeValidatedMetaProgress (cloneCodexSnapshotCanonical) deterministically caps 700 entries to <= 512 independent of key order and never leaks prototype keys', () => {
      const base = makeBaseMeta();
      const fwdEntries: Record<string, CodexEntry> = {};
      const revEntries: Record<string, CodexEntry> = {};
      for (let i = 0; i < 700; i += 1) {
        const id = `sp_mid_${String(i).padStart(4, '0')}`;
        fwdEntries[id] = { speciesId: id, seenCount: 1, pactedCount: 1, discoveredAffixes: [] };
      }
      for (let i = 699; i >= 0; i -= 1) {
        const id = `sp_mid_${String(i).padStart(4, '0')}`;
        revEntries[id] = { speciesId: id, seenCount: 1, pactedCount: 1, discoveredAffixes: [] };
      }

      const normFwd = normalizeValidatedMetaProgress(
        {
          ...base,
          codex: {
            entries: fwdEntries,
            pactedSpeciesCount: 700,
            totalSpeciesCount: 700,
            globalBonusBp: 1000,
          },
        },
        CONTENT_PACK,
      );
      const normRev = normalizeValidatedMetaProgress(
        {
          ...base,
          codex: {
            entries: revEntries,
            pactedSpeciesCount: 700,
            totalSpeciesCount: 700,
            globalBonusBp: 1000,
          },
        },
        CONTENT_PACK,
      );

      expect(Object.keys(normFwd.codex.entries).length).toBe(MAX_CODEX_ENTRIES);
      expect(normFwd.codex).toEqual(normRev.codex);
      expect(Object.keys(normFwd.codex.entries)).toEqual(Object.keys(normRev.codex.entries));

      // Prototype keys (__proto__, constructor, prototype) are never leaked into merged or canonical codex
      const protoPoisoned = Object.create(null) as Record<string, CodexEntry>;
      protoPoisoned['__proto__'] = { speciesId: '__proto__', seenCount: 9, pactedCount: 9, discoveredAffixes: [] };
      protoPoisoned['constructor'] = { speciesId: 'constructor', seenCount: 9, pactedCount: 9, discoveredAffixes: [] };
      protoPoisoned['prototype'] = { speciesId: 'prototype', seenCount: 9, pactedCount: 9, discoveredAffixes: [] };
      protoPoisoned['echo_eave'] = { speciesId: 'echo_eave', seenCount: 2, pactedCount: 1, discoveredAffixes: [] };

      const mergedClean = mergeCodexMonotonic(
        undefined,
        {
          entries: protoPoisoned,
          pactedSpeciesCount: 4,
          totalSpeciesCount: CONTENT_PACK.species.length,
          globalBonusBp: 0,
        },
        CONTENT_PACK.species.length,
      );
      expect(Object.keys(mergedClean.entries)).toEqual(['echo_eave']);
      expect(Object.prototype.hasOwnProperty.call(mergedClean.entries, '__proto__')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(mergedClean.entries, 'constructor')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(mergedClean.entries, 'prototype')).toBe(false);
      expect(containsUnsafeOwnKey(mergedClean)).toBe(false);
    });
  });

  describe('3. snapshotPlainMetaNode DAG memoization, cycle rejection, depth checks, & per-object 8192 key cap', () => {
    it('snapshots a 23-node binary diamond DAG (2^22 paths) in < 20ms matching containsUnsafeOwnKey, with zero shared mutable refs to input', () => {
      const { root, leaf } = makeBinaryDiamondDag(22);

      // Baseline: containsUnsafeOwnKey already handles this 23-node DAG via cleanSubtreeHeight
      expect(containsUnsafeOwnKey(root)).toBe(false);

      const t0 = performance.now();
      const snap = snapshotPlainMetaValue(root);
      const dt = performance.now() - t0;

      expect(dt).toBeLessThan(20);
      expect(snap.ok).toBe(true);
      if (!snap.ok) {
        return;
      }

      // Snapshot itself passes unsafe-key scan & is detached from input mutations
      expect(containsUnsafeOwnKey(snap.value)).toBe(false);
      expect(snap.value === root).toBe(false);

      // Walk down both left and right branches of the snapshotted DAG to the leaf
      let leftCursor = snap.value as Record<string, unknown>;
      let rightCursor = snap.value as Record<string, unknown>;
      for (let i = 0; i < 22; i += 1) {
        expect(Object.isFrozen(leftCursor)).toBe(true);
        leftCursor = leftCursor['a'] as Record<string, unknown>;
        rightCursor = rightCursor['b'] as Record<string, unknown>;
      }
      expect(leftCursor === leaf).toBe(false);
      expect(leftCursor['value']).toBe(42);
      expect(rightCursor['value']).toBe(42);

      // Mutating the original input leaf after snapshotting MUST NOT affect the snapshot
      leaf['value'] = 9999;
      expect(leftCursor['value']).toBe(42);
      expect(rightCursor['value']).toBe(42);
    });

    it('rejects all true cyclic references (direct, mutual, array cycle, and cycle buried in a DAG)', () => {
      const selfCycle: Record<string, unknown> = { ok: 1 };
      selfCycle['self'] = selfCycle;

      const nodeA: Record<string, unknown> = {};
      const nodeB: Record<string, unknown> = { a: nodeA };
      nodeA['b'] = nodeB;

      const cyclicArr: unknown[] = [];
      cyclicArr.push(cyclicArr);

      const cyclicShared: Record<string, unknown> = { v: 1 };
      cyclicShared['loop'] = cyclicShared;
      const dagWithCycle: Record<string, unknown> = {
        left: cyclicShared,
        right: cyclicShared,
      };

      for (const hostile of [selfCycle, nodeA, cyclicArr, dagWithCycle]) {
        expect(containsUnsafeOwnKey(hostile)).toBe(true);
        expect(snapshotPlainMetaValue(hostile)).toEqual({ ok: false });
      }

      const validMeta = makeBaseMeta();
      const cyclicMeta = { ...validMeta } as unknown as Record<string, unknown>;
      cyclicMeta['self'] = cyclicMeta;
      expect(isValidMetaProgress(cyclicMeta, { content: CONTENT_PACK })).toBe(false);
    });

    it('enforces MAX_SAFE_JSON_SCAN_DEPTH (32) accurately across shared DAG nodes reached at different depths', () => {
      // Build a shared subtree of object-height 10 (10 nested levels below shared)
      let shared: Record<string, unknown> = { leaf: 1 };
      for (let i = 0; i < 10; i += 1) {
        shared = { next: shared };
      }

      // First reached at depth 2 (2 + 10 = 12 <= 32), second reached at depth 24 (24 + 10 = 34 > 32)
      let deepBranch: Record<string, unknown> = shared;
      for (let i = 0; i < 23; i += 1) {
        deepBranch = { wrap: deepBranch };
      }
      const mixedDepthDag = {
        shallow: { ref: shared },
        deep: deepBranch,
      };
      expect(snapshotPlainMetaValue(mixedDepthDag)).toEqual({ ok: false });

      // 33-level binary diamond DAG exceeds MAX_SAFE_JSON_SCAN_DEPTH (32) and fails closed fast
      const { root: tooDeepDag } = makeBinaryDiamondDag(MAX_SAFE_JSON_SCAN_DEPTH + 1);
      const t0 = performance.now();
      expect(snapshotPlainMetaValue(tooDeepDag)).toEqual({ ok: false });
      expect(performance.now() - t0).toBeLessThan(20);

      // Exact boundary: shared subtree of height 10 reached at depth 2 and depth 22 (22 + 10 = 32 <= 32) passes
      let exactBranch: Record<string, unknown> = shared;
      for (let i = 0; i < 21; i += 1) {
        exactBranch = { wrap: exactBranch };
      }
      const exactDepthDag = {
        shallow: { ref: shared },
        deep: exactBranch,
      };
      expect(snapshotPlainMetaValue(exactDepthDag).ok).toBe(true);
    });

    it('enforces per-object MAX_SAFE_UNSAFE_KEY_OBJECT_KEYS (8192) cap in snapshotPlainMetaValue without scanning trailing keys', () => {
      // Exact cap boundary: 8192 keys passes, 8193 keys rejected
      const atCapObj: Record<string, number> = {};
      for (let i = 0; i < PER_OBJECT_KEY_CAP; i += 1) {
        atCapObj[`k${String(i)}`] = i;
      }
      expect(containsUnsafeOwnKey(atCapObj)).toBe(false);
      expect(snapshotPlainMetaValue(atCapObj).ok).toBe(true);

      const overCapObj: Record<string, number> = { ...atCapObj, k_overflow: 1 };
      expect(containsUnsafeOwnKey(overCapObj)).toBe(true);
      expect(snapshotPlainMetaValue(overCapObj)).toEqual({ ok: false });

      // Hostile 50,000-key Proxy rejected upfront with <= 3 descriptor calls (0 key-loop descriptor reads)
      const fiftyKKeys = Array.from({ length: 50_000 }, (_, i) => `p${String(i)}`);
      let descCalls = 0;
      const hugeKeyProxy = new Proxy(
        {},
        {
          ownKeys() {
            return fiftyKKeys;
          },
          getOwnPropertyDescriptor(_t, p) {
            descCalls += 1;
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
      const t0 = performance.now();
      expect(snapshotPlainMetaValue(hugeKeyProxy)).toEqual({ ok: false });
      expect(performance.now() - t0).toBeLessThan(50);
      expect(descCalls).toBeLessThanOrEqual(3);
    });
  });

  describe('4. Valid codex, shared immutable subtrees, & save/backup parity', () => {
    it('preserves 100% parity for valid MetaProgress with shared immutable arrays across validation, storage, and backup export/import', () => {
      const sharedEmptyAffixes: readonly string[] = [];
      const sharedParty: readonly string[] = ['echo_eave', 'corrode_moss'];
      const base = makeBaseMeta();

      const validWithShared: MetaProgress = {
        ...base,
        codex: {
          entries: {
            corrode_moss: {
              speciesId: 'corrode_moss',
              seenCount: 4,
              pactedCount: 2,
              discoveredAffixes: sharedEmptyAffixes,
            },
            echo_eave: {
              speciesId: 'echo_eave',
              seenCount: 5,
              pactedCount: 2,
              discoveredAffixes: sharedEmptyAffixes,
            },
          },
          pactedSpeciesCount: 2,
          totalSpeciesCount: CONTENT_PACK.species.length,
          globalBonusBp: Math.min(1000, Math.floor((2 * 1000) / CONTENT_PACK.species.length)),
        },
        chronicle: [
          {
            runNumber: 2,
            seed: 15302,
            difficulty: 'standard',
            outcome: 'victory',
            maxFloor: 3,
            turns: 20,
            defeatedCount: 5,
            bondedCount: 1,
            partySpeciesIds: sharedParty,
            relicIds: [],
          },
          {
            runNumber: 1,
            seed: 15301,
            difficulty: 'standard',
            outcome: 'defeat',
            maxFloor: 2,
            turns: 14,
            defeatedCount: 3,
            bondedCount: 0,
            partySpeciesIds: sharedParty,
            relicIds: [],
          },
        ],
      };

      expect(isValidMetaProgress(validWithShared, { content: CONTENT_PACK })).toBe(true);

      const storage = new MemoryStorage();
      expect(
        saveMetaProgress(validWithShared, storage, () => 1798000010000, { content: CONTENT_PACK }),
      ).toEqual({ ok: true });
      const loaded = loadMetaSave(storage, { content: CONTENT_PACK });
      expect(loaded.status).toBe('ok');

      const exported = exportMetaBackupCode(validWithShared, { content: CONTENT_PACK });
      expect(exported.ok).toBe(true);
      if (!exported.ok) {
        return;
      }

      const importedReplace = importMetaBackupCode(exported.code, undefined, {
        mode: 'replace',
        content: CONTENT_PACK,
      });
      expect(importedReplace.ok).toBe(true);

      const importedMerge = importMetaBackupCode(exported.code, validWithShared, {
        mode: 'merge',
        content: CONTENT_PACK,
      });
      expect(importedMerge.ok).toBe(true);
      if (importedMerge.ok) {
        expect(importedMerge.meta.codex).toEqual(validWithShared.codex);
        expect(isValidMetaProgress(importedMerge.meta, { content: CONTENT_PACK })).toBe(true);
      }

      const mergedDirect = mergeMetaProgressMonotonic(validWithShared, validWithShared, CONTENT_PACK);
      expect(mergedDirect.codex).toEqual(validWithShared.codex);
    });
  });
});
