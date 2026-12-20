import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  BattleEntranceDirector,
  disposeBattleEntranceCaches,
  getBattleEntranceFloorTheme,
  resolveEntranceFloor,
  type BattleEntranceStartOptions,
} from '../src/render/battleEntrance';
import {
  disposeBattleStageAtmosphereCaches,
  drawFloorBattleDaisAtmosphere,
  getFloorBattleAtmospherePalette,
  hasBattleAtmosphereDrawPrimitives,
  type BattleStageAtmosphereParams,
} from '../src/render/battleStageAtmosphere';
import {
  ACTIVE_SAVE_SLOT_KEY,
  copySaveSlot,
  createSlotScopedStorage,
  deleteSaveSlot,
  getSlotStorageKeys,
  listSaveSlots,
  setActiveSaveSlot,
  type CopySaveSlotOptions,
  type DeleteSaveSlotOptions,
  type ListSaveSlotsOptions,
} from '../src/save/slots';
import {
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  commitSettledRunToStorage,
  createDefaultMetaProgress,
  exportMetaBackupCode,
  importMetaBackupCode,
  importMetaBackupToStorage,
  isValidMetaProgress,
  loadMetaSave,
  loadRunSave,
  mergeMetaFromRun,
  saveMetaProgress,
  saveRunState,
  type MetaBackupStorageImportOptions,
  type MetaProgress,
  type StorageLike,
} from '../src/save/storage';
import { createRun, type ContentPack, type RunState } from '../src/sim/index';

class MemoryStorage implements StorageLike {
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

  public resetWriteCounters(): void {
    this.setCalls = 0;
    this.removeCalls = 0;
  }
}

function makeRevokedProxy<T extends object = Record<string, unknown>>(target?: T): T {
  const { proxy, revoke } = Proxy.revocable((target ?? {}) as T, {});
  revoke();
  return proxy;
}

function makeThrowingGetterObject<T extends object>(
  base: Record<string, unknown>,
  throwingKey: string,
): T {
  const obj: Record<string, unknown> = { ...base };
  Object.defineProperty(obj, throwingKey, {
    enumerable: true,
    configurable: true,
    get() {
      throw new Error(`hostile_getter_${throwingKey}`);
    },
  });
  return obj as T;
}

function makeSingleReadTrackedObject<T extends object>(
  entries: Record<string, unknown>,
): { readonly obj: T; readonly counts: Record<string, number> } {
  const counts: Record<string, number> = {};
  const obj: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(entries)) {
    counts[key] = 0;
    Object.defineProperty(obj, key, {
      enumerable: true,
      configurable: true,
      get() {
        counts[key] = (counts[key] ?? 0) + 1;
        if (counts[key]! > 1) {
          throw new Error(`double_read_toctou_${key}`);
        }
        return value;
      },
    });
  }
  return { obj: obj as T, counts };
}

function createSampleRun(seed = 7701): RunState {
  return createRun(seed, {
    starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
    maxFloors: 5,
    content: CONTENT_PACK,
  });
}

function createSampleMeta(): MetaProgress {
  const base = createDefaultMetaProgress(CONTENT_PACK);
  const firstSpeciesId = CONTENT_PACK.species[0]!.id;
  const firstAffixId = CONTENT_PACK.affixes[0]!.id;
  const firstRelicId = CONTENT_PACK.relics[0]!.id;
  const totalSpeciesCount = CONTENT_PACK.species.length;
  return {
    ...base,
    codex: {
      entries: {
        [firstSpeciesId]: {
          speciesId: firstSpeciesId,
          seenCount: 2,
          pactedCount: 1,
          discoveredAffixes: [firstAffixId],
        },
      },
      pactedSpeciesCount: 1,
      totalSpeciesCount,
      globalBonusBp: Math.min(1000, Math.floor(1000 / totalSpeciesCount)),
    },
    unlockedRelicIds: [firstRelicId],
    bestFloor: 2,
    runsCompleted: 1,
    runsAttempted: 2,
  };
}

function createMockAtmosphereCtx(): {
  readonly ctx: CanvasRenderingContext2D;
  readonly saveCount: () => number;
  readonly restoreCount: () => number;
} {
  let saves = 0;
  let restores = 0;
  const noop = (): void => {};
  const ctx = {
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    font: '14px sans-serif',
    textAlign: 'center',
    textBaseline: 'middle',
    save(): void {
      saves += 1;
    },
    restore(): void {
      restores += 1;
    },
    translate: noop,
    scale: noop,
    rotate: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
    ellipse: noop,
    stroke: noop,
    fill: noop,
    fillRect: noop,
    strokeRect: noop,
    fillText: noop,
    strokeText: noop,
    setLineDash: noop,
    measureText: (text: string) => ({ width: text.length * 8 }),
    createRadialGradient: () => ({ addColorStop: noop }),
    createLinearGradient: () => ({ addColorStop: noop }),
  } as unknown as CanvasRenderingContext2D;
  return {
    ctx,
    saveCount: () => saves,
    restoreCount: () => restores,
  };
}

function makeValidAtmosphereParams(): BattleStageAtmosphereParams {
  return {
    floor: 3,
    width: 1280,
    height: 720,
    daisCx: 640,
    daisCy: 420,
    outerRx: 340,
    outerRy: 128,
    innerRx: 210,
    innerRy: 76,
    elapsedSec: 2.5,
    reducedMotion: false,
    reducedStimulus: false,
    isBoss: true,
  };
}

function makeValidEntranceOptions(): BattleEntranceStartOptions {
  return {
    isBoss: true,
    reducedMotion: false,
    fastNonBoss: false,
    enemyWorldPos: { x: 8, y: 5 },
    playerWorldPos: { x: 5, y: 5 },
    enemyName: 'Stone Sentinel',
    roundLabel: 'Round 1',
    seed: 0x13572468,
    floor: 3,
  };
}

describe('R157-5: Save & slot option readers fail closed on revoked Proxy / throwing getters', () => {
  it('loadMetaSave fails closed on revoked Proxy, throwing getters, and throwing Set.has without throwing or mutating storage', () => {
    const storage = new MemoryStorage();
    const meta = createSampleMeta();
    expect(saveMetaProgress(meta, storage, () => 1798000000000)).toEqual({ ok: true });
    const rawBefore = storage.store.get(META_STORAGE_KEY);
    storage.resetWriteCounters();

    const revokedOpts = makeRevokedProxy<{
      readonly content?: ContentPack;
      readonly knownSpeciesIds?: ReadonlySet<string>;
      readonly knownAffixIds?: ReadonlySet<string>;
      readonly knownRelicIds?: ReadonlySet<string>;
    }>();
    expect(() => loadMetaSave(storage, revokedOpts)).not.toThrow();
    expect(loadMetaSave(storage, revokedOpts)).toEqual({
      status: 'corrupted',
      reason: 'invalid_meta_fields',
    });

    for (const key of ['content', 'knownSpeciesIds', 'knownAffixIds', 'knownRelicIds'] as const) {
      const throwingOpts = makeThrowingGetterObject<NonNullable<Parameters<typeof loadMetaSave>[1]>>(
        {},
        key,
      );
      expect(() => loadMetaSave(storage, throwingOpts)).not.toThrow();
      expect(loadMetaSave(storage, throwingOpts)).toEqual({
        status: 'corrupted',
        reason: 'invalid_meta_fields',
      });
    }

    // [P1-3] Reject non-Set / proxied / tampered sets even when arrays like unlockedRelicIds are empty
    const revokedSet = makeRevokedProxy<ReadonlySet<string>>(new Set());
    const proxiedRealSet = new Proxy(new Set(CONTENT_PACK.species.map((s) => s.id)), {});
    const duckNoSize = { has: () => true } as unknown as ReadonlySet<string>;
    const duckWithSize = { size: 1, has: () => true } as unknown as ReadonlySet<string>;
    const mapNotSet = new Map<string, boolean>() as unknown as ReadonlySet<string>;
    const protoOnlySet = Object.create(Set.prototype) as ReadonlySet<string>;
    const tamperedOwnHasSet = new Set<string>(CONTENT_PACK.relics.map((r) => r.id));
    Object.defineProperty(tamperedOwnHasSet, 'has', {
      value: () => {
        throw new Error('hostile_own_set_has');
      },
    });
    const tamperedOwnSizeSet = new Set<string>(CONTENT_PACK.species.map((s) => s.id));
    Object.defineProperty(tamperedOwnSizeSet, 'size', { value: Number.NaN });
    const throwingHasSet = {
      get size() {
        return 1;
      },
      has() {
        throw new Error('hostile_set_has');
      },
    } as unknown as ReadonlySet<string>;
    const badSets: readonly ReadonlySet<string>[] = [
      revokedSet,
      proxiedRealSet,
      duckNoSize,
      duckWithSize,
      mapNotSet,
      [] as unknown as ReadonlySet<string>,
      protoOnlySet,
      tamperedOwnHasSet,
      tamperedOwnSizeSet,
      throwingHasSet,
    ];
    for (const badSet of badSets) {
      expect(loadMetaSave(storage, { knownSpeciesIds: badSet })).toEqual({
        status: 'corrupted',
        reason: 'invalid_meta_fields',
      });
      expect(loadMetaSave(storage, { knownAffixIds: badSet })).toEqual({
        status: 'corrupted',
        reason: 'invalid_meta_fields',
      });
      expect(loadMetaSave(storage, { knownRelicIds: badSet })).toEqual({
        status: 'corrupted',
        reason: 'invalid_meta_fields',
      });
    }

    // [R3 P1-1] Reject Set subclasses, prototype-mutated Sets, Proxy-prototype Sets, and tampered Set.prototype
    class SpoofSizeSet extends Set<string> {
      override get size(): number {
        return 1;
      }
    }
    class StatefulSizeSet extends Set<string> {
      private reads = 0;
      override get size(): number {
        this.reads += 1;
        return this.reads === 1 ? 1 : Number.NaN;
      }
    }
    class SpoofHasSet extends Set<string> {
      override has(_value: string): boolean {
        return true;
      }
    }
    const spoofSizeSet = new SpoofSizeSet(CONTENT_PACK.species.map((s) => s.id));
    const statefulSizeSet = new StatefulSizeSet(CONTENT_PACK.species.map((s) => s.id));
    const spoofHasSet = new SpoofHasSet();
    const mutatedProtoSet = new Set<string>(CONTENT_PACK.species.map((s) => s.id));
    Object.setPrototypeOf(mutatedProtoSet, {
      get size() {
        return 1;
      },
      has() {
        return true;
      },
    });
    let proxyProtoTrapCalls = 0;
    const proxyProtoSet = new Set<string>(CONTENT_PACK.species.map((s) => s.id));
    Object.setPrototypeOf(
      proxyProtoSet,
      new Proxy(Set.prototype, {
        get(target, prop, receiver) {
          proxyProtoTrapCalls += 1;
          return Reflect.get(target, prop, receiver);
        },
      }),
    );

    const subclassAndProtoTamperedSets: readonly ReadonlySet<string>[] = [
      spoofSizeSet,
      statefulSizeSet,
      spoofHasSet,
      mutatedProtoSet,
      proxyProtoSet,
    ];
    for (const badSet of subclassAndProtoTamperedSets) {
      expect(loadMetaSave(storage, { knownSpeciesIds: badSet })).toEqual({
        status: 'corrupted',
        reason: 'invalid_meta_fields',
      });
      expect(loadMetaSave(storage, { knownAffixIds: badSet })).toEqual({
        status: 'corrupted',
        reason: 'invalid_meta_fields',
      });
      expect(loadMetaSave(storage, { knownRelicIds: badSet })).toEqual({
        status: 'corrupted',
        reason: 'invalid_meta_fields',
      });
    }
    // Proxy-prototype getters/methods must never be invoked by isSafeStringSet
    expect(proxyProtoTrapCalls).toBe(0);

    // [P1-3 & R3 P1-1] Empty unlockedRelicIds must still fail closed on hostile/non-Set/subclass/proto-mutated knownRelicIds
    const emptyRelicsStorage = new MemoryStorage();
    expect(
      saveMetaProgress(createDefaultMetaProgress(CONTENT_PACK), emptyRelicsStorage, () => 1798000000500),
    ).toEqual({ ok: true });
    for (const badSet of [
      duckNoSize,
      proxiedRealSet,
      mapNotSet,
      tamperedOwnHasSet,
      throwingHasSet,
      ...subclassAndProtoTamperedSets,
    ]) {
      expect(loadMetaSave(emptyRelicsStorage, { knownRelicIds: badSet })).toEqual({
        status: 'corrupted',
        reason: 'invalid_meta_fields',
      });
    }
    expect(proxyProtoTrapCalls).toBe(0);

    // [R3 P1-1] Temporarily tampered Set.prototype.has or Set.prototype.size getter must also fail closed
    const realSpeciesSet = new Set(CONTENT_PACK.species.map((s) => s.id));
    const origHasDesc = Object.getOwnPropertyDescriptor(Set.prototype, 'has')!;
    const origSizeDesc = Object.getOwnPropertyDescriptor(Set.prototype, 'size')!;
    try {
      Object.defineProperty(Set.prototype, 'has', {
        configurable: true,
        writable: true,
        value: () => true,
      });
      expect(loadMetaSave(storage, { knownSpeciesIds: realSpeciesSet })).toEqual({
        status: 'corrupted',
        reason: 'invalid_meta_fields',
      });
    } finally {
      Object.defineProperty(Set.prototype, 'has', origHasDesc);
    }
    try {
      Object.defineProperty(Set.prototype, 'size', {
        configurable: true,
        get() {
          return 1;
        },
      });
      expect(loadMetaSave(storage, { knownSpeciesIds: realSpeciesSet })).toEqual({
        status: 'corrupted',
        reason: 'invalid_meta_fields',
      });
    } finally {
      Object.defineProperty(Set.prototype, 'size', origSizeDesc);
    }

    // Single-read anti-TOCTOU check: every option property is read at most once
    const speciesIds = new Set(CONTENT_PACK.species.map((s) => s.id));
    const affixIds = new Set(CONTENT_PACK.affixes.map((a) => a.id));
    const relicIds = new Set(CONTENT_PACK.relics.map((r) => r.id));
    const tracked = makeSingleReadTrackedObject<NonNullable<Parameters<typeof loadMetaSave>[1]>>({
      content: CONTENT_PACK,
      knownSpeciesIds: speciesIds,
      knownAffixIds: affixIds,
      knownRelicIds: relicIds,
    });
    const loaded = loadMetaSave(storage, tracked.obj);
    expect(loaded.status).toBe('ok');
    expect(tracked.counts['content']).toBe(1);
    expect(tracked.counts['knownSpeciesIds']).toBe(1);
    expect(tracked.counts['knownAffixIds']).toBe(1);
    expect(tracked.counts['knownRelicIds']).toBe(1);

    expect(storage.store.get(META_STORAGE_KEY)).toBe(rawBefore);
    expect(storage.setCalls).toBe(0);
    expect(storage.removeCalls).toBe(0);

    // Empty storage also never throws with revoked options
    const emptyStorage = new MemoryStorage();
    expect(loadMetaSave(emptyStorage, revokedOpts)).toEqual({
      status: 'empty',
      reason: 'not_found',
    });
  });

  it('loadRunSave fails closed on revoked Proxy & throwing getter options without deleting valid run save', () => {
    const storage = new MemoryStorage();
    const run = createSampleRun();
    expect(saveRunState(run, storage, () => 1798000001000)).toEqual({ ok: true });
    const rawBefore = storage.store.get(RUN_STORAGE_KEY);
    storage.resetWriteCounters();

    const revokedOpts = makeRevokedProxy<{ readonly content?: ContentPack }>();
    expect(() => loadRunSave(storage, revokedOpts)).not.toThrow();
    expect(loadRunSave(storage, revokedOpts)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    const throwingOpts = makeThrowingGetterObject<{ readonly content?: ContentPack }>({}, 'content');
    expect(() => loadRunSave(storage, throwingOpts)).not.toThrow();
    expect(loadRunSave(storage, throwingOpts)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // Must preserve valid run save in storage (never delete on hostile caller options)
    expect(storage.store.get(RUN_STORAGE_KEY)).toBe(rawBefore);
    expect(storage.removeCalls).toBe(0);

    // Single-read anti-TOCTOU check
    const tracked = makeSingleReadTrackedObject<{ readonly content?: ContentPack }>({
      content: CONTENT_PACK,
    });
    const loaded = loadRunSave(storage, tracked.obj);
    expect(loaded.status).toBe('ok');
    expect(tracked.counts['content']).toBe(1);

    // Empty storage also never throws with revoked options
    const emptyStorage = new MemoryStorage();
    expect(loadRunSave(emptyStorage, revokedOpts)).toEqual({
      status: 'empty',
      reason: 'not_found',
    });

    // [P2-2] Hostile options must NOT delete future-version, corrupt JSON, non-object, unsafe-key, or oversized run saves
    const nonDeletableRawPayloads: readonly string[] = [
      JSON.stringify({ schemaVersion: 99, savedAt: 1, stateHash: 'abc', state: {} }),
      '{not-valid-json',
      '123',
      '{"schemaVersion":1,"__proto__":{}}',
      'x'.repeat(2_000_000),
    ];
    for (const rawPayload of nonDeletableRawPayloads) {
      const preservedStorage = new MemoryStorage();
      preservedStorage.store.set(RUN_STORAGE_KEY, rawPayload);
      preservedStorage.resetWriteCounters();
      expect(loadRunSave(preservedStorage, revokedOpts)).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
      expect(loadRunSave(preservedStorage, throwingOpts)).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
      expect(preservedStorage.removeCalls).toBe(0);
      expect(preservedStorage.store.get(RUN_STORAGE_KEY)).toBe(rawPayload);
    }
  });

  it('importMetaBackupToStorage fails closed on revoked Proxy & throwing getters and reads each option once', () => {
    const storage = new MemoryStorage();
    const meta = createSampleMeta();
    const exported = exportMetaBackupCode(meta);
    expect(exported.ok).toBe(true);
    const code = exported.ok ? exported.code : '';

    const revokedOpts = makeRevokedProxy<MetaBackupStorageImportOptions>();
    expect(() => importMetaBackupToStorage(code, storage, revokedOpts)).not.toThrow();
    expect(importMetaBackupToStorage(code, storage, revokedOpts)).toEqual({
      ok: false,
      reason: 'invalid_meta',
    });

    for (const key of ['content', 'mode', 'now'] as const) {
      const throwingOpts = makeThrowingGetterObject<MetaBackupStorageImportOptions>({}, key);
      expect(() => importMetaBackupToStorage(code, storage, throwingOpts)).not.toThrow();
      expect(importMetaBackupToStorage(code, storage, throwingOpts)).toEqual({
        ok: false,
        reason: 'invalid_meta',
      });
    }

    expect(storage.setCalls).toBe(0);
    expect(storage.store.size).toBe(0);

    // Single-read anti-TOCTOU check across merge mode (previously read options.content 7 times!)
    expect(saveMetaProgress(createDefaultMetaProgress(CONTENT_PACK), storage, () => 1000)).toEqual({
      ok: true,
    });
    const tracked = makeSingleReadTrackedObject<MetaBackupStorageImportOptions>({
      content: CONTENT_PACK,
      mode: 'merge',
      now: () => 1798000002000,
    });
    const res = importMetaBackupToStorage(code, storage, tracked.obj);
    expect(res.ok).toBe(true);
    expect(tracked.counts['content']).toBe(1);
    expect(tracked.counts['mode']).toBe(1);
    expect(tracked.counts['now']).toBe(1);
  });

  it('sibling storage.ts exported APIs remain fail-closed on revoked Proxy & throwing options', () => {
    const storage = new MemoryStorage();
    const meta = createSampleMeta();
    const run = createSampleRun();
    const exported = exportMetaBackupCode(meta);
    expect(exported.ok).toBe(true);
    const code = exported.ok ? exported.code : '';
    const revoked = makeRevokedProxy();

    expect(() => saveMetaProgress(meta, storage, () => 1000, revoked)).not.toThrow();
    expect(saveMetaProgress(meta, storage, () => 1000, revoked).ok).toBe(false);

    expect(() => saveRunState(run, storage, () => 1000, revoked)).not.toThrow();
    expect(saveRunState(run, storage, () => 1000, revoked).ok).toBe(false);

    expect(() =>
      commitSettledRunToStorage(meta, run, CONTENT_PACK, storage, () => 1000, revoked),
    ).not.toThrow();
    expect(
      commitSettledRunToStorage(meta, run, CONTENT_PACK, storage, () => 1000, revoked).metaWrite.ok,
    ).toBe(false);

    expect(() => mergeMetaFromRun(meta, run, revoked)).not.toThrow();
    expect(() => exportMetaBackupCode(meta, revoked)).not.toThrow();
    expect(exportMetaBackupCode(meta, revoked).ok).toBe(false);
    expect(() => importMetaBackupCode(code, meta, revoked)).not.toThrow();
    expect(importMetaBackupCode(code, meta, revoked).ok).toBe(false);
    expect(() => isValidMetaProgress(meta, revoked)).not.toThrow();
    expect(isValidMetaProgress(meta, revoked)).toBe(false);
  });

  it('listSaveSlots fails closed on revoked Proxy & throwing options.content and reads content once', () => {
    const storage = new MemoryStorage();
    const slot0 = createSlotScopedStorage(storage, 0);
    expect(saveMetaProgress(createSampleMeta(), slot0, () => 1000)).toEqual({ ok: true });
    expect(saveRunState(createSampleRun(), slot0, () => 1100)).toEqual({ ok: true });
    storage.resetWriteCounters();

    const revokedOpts = makeRevokedProxy<ListSaveSlotsOptions>();
    const throwingOpts = makeThrowingGetterObject<ListSaveSlotsOptions>({}, 'content');

    for (const badOpts of [revokedOpts, throwingOpts]) {
      expect(() => listSaveSlots(storage, badOpts)).not.toThrow();
      const summaries = listSaveSlots(storage, badOpts);
      expect(summaries).toHaveLength(3);
      // Populated slot 0 fails closed as corrupted (never silently validates against default pack)
      expect(summaries[0]?.status).toBe('corrupted');
      expect(summaries[0]?.metaStatus).toBe('corrupted');
      expect(summaries[0]?.runStatus).toBe('corrupted');
      // Empty slots remain empty with safe fallback species count
      expect(summaries[1]?.status).toBe('empty');
      expect(summaries[1]?.totalSpeciesCount).toBe(CONTENT_PACK.species.length);
      expect(summaries[2]?.status).toBe('empty');
      expect(summaries[2]?.totalSpeciesCount).toBe(CONTENT_PACK.species.length);

      // Unavailable storage also returns 3 storage_unavailable records without throwing
      const unavailable = listSaveSlots(null, badOpts);
      expect(unavailable).toHaveLength(3);
      expect(unavailable.every((s) => s.status === 'storage_unavailable')).toBe(true);
    }

    expect(storage.setCalls).toBe(0);
    expect(storage.removeCalls).toBe(0);

    // Single-read anti-TOCTOU check across all 3 slots
    const tracked = makeSingleReadTrackedObject<ListSaveSlotsOptions>({ content: CONTENT_PACK });
    const okSummaries = listSaveSlots(storage, tracked.obj);
    expect(okSummaries[0]?.status).toBe('ok');
    expect(tracked.counts['content']).toBe(1);
  });

  it('copySaveSlot fails closed on revoked Proxy & throwing content/overwrite getters with single reads', () => {
    const storage = new MemoryStorage();
    const slot0 = createSlotScopedStorage(storage, 0);
    const slot1 = createSlotScopedStorage(storage, 1);
    expect(saveMetaProgress(createSampleMeta(), slot0, () => 1000)).toEqual({ ok: true });
    expect(saveRunState(createSampleRun(7701), slot0, () => 1100)).toEqual({ ok: true });
    expect(saveMetaProgress(createDefaultMetaProgress(CONTENT_PACK), slot1, () => 1200)).toEqual({
      ok: true,
    });
    const slot1MetaBefore = storage.store.get(getSlotStorageKeys(1).metaKey);
    storage.resetWriteCounters();

    const revokedOpts = makeRevokedProxy<CopySaveSlotOptions>();
    expect(() => copySaveSlot(0, 1, storage, revokedOpts)).not.toThrow();
    expect(copySaveSlot(0, 1, storage, revokedOpts)).toEqual({
      ok: false,
      reason: 'invalid_options',
    });

    const throwingContent = makeThrowingGetterObject<CopySaveSlotOptions>(
      { overwrite: true },
      'content',
    );
    expect(() => copySaveSlot(0, 1, storage, throwingContent)).not.toThrow();
    expect(copySaveSlot(0, 1, storage, throwingContent)).toEqual({
      ok: false,
      reason: 'invalid_options',
    });

    // [P1-2] Throwing overwrite getter must fail closed (invalid_options) with 0 writes on BOTH occupied slot 1 AND empty slot 2
    const throwingOverwrite = makeThrowingGetterObject<CopySaveSlotOptions>(
      { content: CONTENT_PACK },
      'overwrite',
    );
    expect(() => copySaveSlot(0, 1, storage, throwingOverwrite)).not.toThrow();
    expect(copySaveSlot(0, 1, storage, throwingOverwrite)).toEqual({
      ok: false,
      reason: 'invalid_options',
    });

    // Proxy that revokes itself during `content` read must still fail closed with invalid_options
    const revocableAfterContent = Proxy.revocable<CopySaveSlotOptions>(
      { overwrite: true },
      {
        get(target, prop, receiver) {
          if (prop === 'content') {
            revocableAfterContent.revoke();
            return CONTENT_PACK;
          }
          return Reflect.get(target, prop, receiver);
        },
      },
    );
    expect(copySaveSlot(0, 1, storage, revocableAfterContent.proxy)).toEqual({
      ok: false,
      reason: 'invalid_options',
    });
    expect(storage.store.get(getSlotStorageKeys(1).metaKey)).toBe(slot1MetaBefore);

    // [P1-2] Throwing overwrite getter on EMPTY target slot 2 must fail closed with 0 writes (never fail open)
    expect(copySaveSlot(0, 2, storage, throwingOverwrite)).toEqual({
      ok: false,
      reason: 'invalid_options',
    });
    expect(storage.store.has(getSlotStorageKeys(2).metaKey)).toBe(false);
    expect(storage.store.has(getSlotStorageKeys(2).runKey)).toBe(false);
    expect(storage.setCalls).toBe(0);
    expect(storage.removeCalls).toBe(0);

    // Valid plain options carrying a malformed ContentPack still fail closed with source_unreadable and 0 writes
    expect(copySaveSlot(0, 2, storage, { content: {} as ContentPack })).toEqual({
      ok: false,
      reason: 'source_unreadable',
    });
    expect(storage.store.has(getSlotStorageKeys(2).metaKey)).toBe(false);
    expect(storage.store.has(getSlotStorageKeys(2).runKey)).toBe(false);
    expect(storage.setCalls).toBe(0);
    expect(storage.removeCalls).toBe(0);

    // Single-read anti-TOCTOU check when overwriting occupied slot 1
    const tracked = makeSingleReadTrackedObject<CopySaveSlotOptions>({
      content: CONTENT_PACK,
      overwrite: true,
    });
    expect(copySaveSlot(0, 1, storage, tracked.obj)).toEqual({
      ok: true,
      sourceSlot: 0,
      targetSlot: 1,
      copiedMeta: true,
      copiedRun: true,
    });
    expect(tracked.counts['content']).toBe(1);
    expect(tracked.counts['overwrite']).toBe(1);
  });

  it('deleteSaveSlot fails closed with invalid_options and 0 mutations on revoked Proxy & throwing resetActiveToDefault getter', () => {
    const storage = new MemoryStorage();
    const slot1 = createSlotScopedStorage(storage, 1);
    const slot2 = createSlotScopedStorage(storage, 2);
    expect(saveMetaProgress(createSampleMeta(), slot1, () => 1000)).toEqual({ ok: true });
    expect(saveMetaProgress(createSampleMeta(), slot2, () => 1000)).toEqual({ ok: true });
    expect(setActiveSaveSlot(1, storage)).toEqual({ ok: true, slotId: 1 });
    const slot1MetaBefore = storage.store.get(getSlotStorageKeys(1).metaKey);
    const slot2MetaBefore = storage.store.get(getSlotStorageKeys(2).metaKey);
    storage.resetWriteCounters();

    // [P1-1] Revoked Proxy options: fails closed with invalid_options, preserves slot keys & ACTIVE_SAVE_SLOT_KEY, 0 writes/removes
    const revokedOpts = makeRevokedProxy<DeleteSaveSlotOptions>();
    expect(() => deleteSaveSlot(1, storage, revokedOpts)).not.toThrow();
    expect(deleteSaveSlot(1, storage, revokedOpts)).toEqual({
      ok: false,
      reason: 'invalid_options',
    });
    expect(storage.store.get(ACTIVE_SAVE_SLOT_KEY)).toBe('1');
    expect(storage.store.get(getSlotStorageKeys(1).metaKey)).toBe(slot1MetaBefore);
    expect(storage.setCalls).toBe(0);
    expect(storage.removeCalls).toBe(0);

    // [P1-1] Throwing getter options on active slot 2: fails closed with invalid_options, preserves slot keys & active slot, 0 writes/removes
    expect(setActiveSaveSlot(2, storage)).toEqual({ ok: true, slotId: 2 });
    storage.resetWriteCounters();
    const throwingOpts = makeThrowingGetterObject<DeleteSaveSlotOptions>({}, 'resetActiveToDefault');
    expect(deleteSaveSlot(2, storage, throwingOpts)).toEqual({
      ok: false,
      reason: 'invalid_options',
    });
    expect(storage.store.get(ACTIVE_SAVE_SLOT_KEY)).toBe('2');
    expect(storage.store.get(getSlotStorageKeys(2).metaKey)).toBe(slot2MetaBefore);
    expect(storage.setCalls).toBe(0);
    expect(storage.removeCalls).toBe(0);

    // Single-read anti-TOCTOU check when resetActiveToDefault is true
    const tracked = makeSingleReadTrackedObject<DeleteSaveSlotOptions>({
      resetActiveToDefault: true,
    });
    const resetRes = deleteSaveSlot(2, storage, tracked.obj);
    expect(resetRes.ok).toBe(true);
    if (resetRes.ok) {
      expect(resetRes.activeSlot).toBe(0);
    }
    expect(tracked.counts['resetActiveToDefault']).toBe(1);
    expect(storage.store.get(ACTIVE_SAVE_SLOT_KEY)).toBe('0');
  });

  it('[P2-1] rejects non-object options (primitives, plain functions, revoked function Proxy, and arrays) across all 6 save/slot APIs', () => {
    const storage = new MemoryStorage();
    const slot0 = createSlotScopedStorage(storage, 0);
    const meta = createSampleMeta();
    const run = createSampleRun(7702);
    expect(saveMetaProgress(meta, slot0, () => 1000)).toEqual({ ok: true });
    expect(saveRunState(run, slot0, () => 1100)).toEqual({ ok: true });
    const exported = exportMetaBackupCode(meta);
    expect(exported.ok).toBe(true);
    const code = exported.ok ? exported.code : '';
    const rawMetaBefore = storage.store.get(META_STORAGE_KEY);
    const rawRunBefore = storage.store.get(RUN_STORAGE_KEY);
    storage.resetWriteCounters();

    const revokedFn = Proxy.revocable(() => {}, {});
    revokedFn.revoke();
    const nonRecordOptions: readonly unknown[] = [
      42,
      'invalid',
      true,
      () => {},
      revokedFn.proxy,
      [],
      [CONTENT_PACK],
    ];

    for (const badOpt of nonRecordOptions) {
      expect(loadMetaSave(storage, badOpt as Parameters<typeof loadMetaSave>[1])).toEqual({
        status: 'corrupted',
        reason: 'invalid_meta_fields',
      });
      expect(loadRunSave(storage, badOpt as Parameters<typeof loadRunSave>[1])).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
      expect(
        importMetaBackupToStorage(code, storage, badOpt as MetaBackupStorageImportOptions),
      ).toEqual({
        ok: false,
        reason: 'invalid_meta',
      });
      const summaries = listSaveSlots(storage, badOpt as ListSaveSlotsOptions);
      expect(summaries).toHaveLength(3);
      expect(summaries[0]?.status).toBe('corrupted');
      expect(summaries[1]?.status).toBe('empty');
      expect(copySaveSlot(0, 1, storage, badOpt as CopySaveSlotOptions)).toEqual({
        ok: false,
        reason: 'invalid_options',
      });
      expect(deleteSaveSlot(0, storage, badOpt as DeleteSaveSlotOptions)).toEqual({
        ok: false,
        reason: 'invalid_options',
      });
    }

    expect(storage.setCalls).toBe(0);
    expect(storage.removeCalls).toBe(0);
    expect(storage.store.get(META_STORAGE_KEY)).toBe(rawMetaBefore);
    expect(storage.store.get(RUN_STORAGE_KEY)).toBe(rawRunBefore);
  });
});

describe('R157-6a: drawFloorBattleDaisAtmosphere guards params against revoked Proxy & throwing getters', () => {
  it('returns false with zero ctx.save() calls on null, undefined, primitive, revoked Proxy, and throwing property getters', () => {
    const rec = createMockAtmosphereCtx();

    for (const badParams of [
      null,
      undefined,
      42,
      'invalid',
      makeRevokedProxy<BattleStageAtmosphereParams>(),
    ]) {
      expect(() =>
        drawFloorBattleDaisAtmosphere(rec.ctx, badParams as BattleStageAtmosphereParams),
      ).not.toThrow();
      expect(
        drawFloorBattleDaisAtmosphere(rec.ctx, badParams as BattleStageAtmosphereParams),
      ).toBe(false);
    }

    const baseParams = makeValidAtmosphereParams() as unknown as Record<string, unknown>;
    const allParamKeys: readonly (keyof BattleStageAtmosphereParams)[] = [
      'floor',
      'width',
      'height',
      'daisCx',
      'daisCy',
      'outerRx',
      'outerRy',
      'innerRx',
      'innerRy',
      'elapsedSec',
      'reducedMotion',
      'reducedStimulus',
      'isBoss',
    ];
    for (const key of allParamKeys) {
      const throwingParams = makeThrowingGetterObject<BattleStageAtmosphereParams>(baseParams, key);
      expect(() => drawFloorBattleDaisAtmosphere(rec.ctx, throwingParams), `getter ${key}`).not.toThrow();
      expect(drawFloorBattleDaisAtmosphere(rec.ctx, throwingParams), `getter ${key}`).toBe(false);
    }

    expect(rec.saveCount()).toBe(0);
    expect(rec.restoreCount()).toBe(0);
  });

  it('reads every params property at most once (no elapsedSec multi-read TOCTOU) and preserves sibling safety', () => {
    const rec = createMockAtmosphereCtx();
    const tracked = makeSingleReadTrackedObject<BattleStageAtmosphereParams>(
      makeValidAtmosphereParams() as unknown as Record<string, unknown>,
    );

    expect(drawFloorBattleDaisAtmosphere(rec.ctx, tracked.obj)).toBe(true);
    expect(rec.saveCount()).toBeGreaterThan(0);
    expect(rec.saveCount()).toBe(rec.restoreCount());
    for (const count of Object.values(tracked.counts)) {
      expect(count).toBeLessThanOrEqual(1);
    }

    // Sibling exported helpers never throw on revoked Proxy
    const revoked = makeRevokedProxy();
    expect(hasBattleAtmosphereDrawPrimitives(revoked)).toBe(false);
    expect(() => disposeBattleStageAtmosphereCaches(revoked as unknown as CanvasRenderingContext2D)).not.toThrow();
    expect(() => getFloorBattleAtmospherePalette(revoked as unknown as number)).not.toThrow();
  });
});

describe('R157-6b: BattleEntranceDirector.start guards options against null/undefined/revoked Proxy/throwing getters', () => {
  it('fails closed without throwing or corrupting idle or active internal state', () => {
    // 1. From idle state: stays idle, input unlocked
    const idleDir = new BattleEntranceDirector();
    for (const badOpts of [
      null,
      undefined,
      123,
      'invalid',
      makeRevokedProxy<BattleEntranceStartOptions>(),
    ]) {
      expect(() => idleDir.start(badOpts as BattleEntranceStartOptions)).not.toThrow();
      expect(idleDir.isActive()).toBe(false);
      expect(idleDir.isInputLocked()).toBe(false);
      expect(idleDir.getSnapshot().phase).toBe('idle');
    }

    // 2. From an already-active valid entrance: throwing getters at ANY field (including late fields like `seed`
    //    and nested `playerWorldPos`/`enemyWorldPos`) must leave the existing active state 100% uncorrupted
    const activeDir = new BattleEntranceDirector();
    activeDir.start(makeValidEntranceOptions());
    activeDir.update(0.15);
    const snapBefore = {
      active: activeDir.isActive(),
      floor: activeDir.getFloor(),
      mode: activeDir.getSnapshot().mode,
      phase: activeDir.getSnapshot().phase,
      elapsedMs: activeDir.getSnapshot().elapsedMs,
      totalMs: activeDir.getSnapshot().totalMs,
      enemyX: activeDir.getSnapshot().enemyWorldPos.x,
      enemyY: activeDir.getSnapshot().enemyWorldPos.y,
    };

    const baseOpts = makeValidEntranceOptions() as unknown as Record<string, unknown>;
    const topKeys: readonly (keyof BattleEntranceStartOptions)[] = [
      'isBoss',
      'reducedMotion',
      'fastNonBoss',
      'enemyWorldPos',
      'playerWorldPos',
      'enemyName',
      'roundLabel',
      'seed',
      'floor',
    ];
    const hostileCases: Array<{ readonly label: string; readonly opts: BattleEntranceStartOptions }> =
      [
        { label: 'revoked top-level options', opts: makeRevokedProxy<BattleEntranceStartOptions>() },
        ...topKeys.map((key) => ({
          label: `throwing options.${key}`,
          opts: makeThrowingGetterObject<BattleEntranceStartOptions>(baseOpts, key),
        })),
        {
          label: 'revoked playerWorldPos',
          opts: {
            ...makeValidEntranceOptions(),
            playerWorldPos: makeRevokedProxy<{ x: number; y: number }>(),
          },
        },
        {
          label: 'revoked enemyWorldPos',
          opts: {
            ...makeValidEntranceOptions(),
            enemyWorldPos: makeRevokedProxy<{ x: number; y: number }>(),
          },
        },
        {
          label: 'throwing playerWorldPos.x',
          opts: {
            ...makeValidEntranceOptions(),
            playerWorldPos: makeThrowingGetterObject<{ x: number; y: number }>({ x: 1, y: 2 }, 'x'),
          },
        },
        {
          label: 'throwing enemyWorldPos.y',
          opts: {
            ...makeValidEntranceOptions(),
            enemyWorldPos: makeThrowingGetterObject<{ x: number; y: number }>({ x: 3, y: 4 }, 'y'),
          },
        },
      ];

    for (const c of hostileCases) {
      expect(() => activeDir.start(c.opts), c.label).not.toThrow();
      expect(activeDir.isActive(), c.label).toBe(snapBefore.active);
      expect(activeDir.getFloor(), c.label).toBe(snapBefore.floor);
      expect(activeDir.getSnapshot().mode, c.label).toBe(snapBefore.mode);
      expect(activeDir.getSnapshot().phase, c.label).toBe(snapBefore.phase);
      expect(activeDir.getSnapshot().elapsedMs, c.label).toBe(snapBefore.elapsedMs);
      expect(activeDir.getSnapshot().totalMs, c.label).toBe(snapBefore.totalMs);
      expect(activeDir.getSnapshot().enemyWorldPos.x, c.label).toBe(snapBefore.enemyX);
      expect(activeDir.getSnapshot().enemyWorldPos.y, c.label).toBe(snapBefore.enemyY);
    }
  });

  it('reads every BattleEntranceStartOptions property and coordinate once (no double-read TOCTOU) and preserves sibling safety', () => {
    const playerTracked = makeSingleReadTrackedObject<{ readonly x: number; readonly y: number }>({
      x: 5,
      y: 6,
    });
    const enemyTracked = makeSingleReadTrackedObject<{ readonly x: number; readonly y: number }>({
      x: 9,
      y: 4,
    });
    const optsTracked = makeSingleReadTrackedObject<BattleEntranceStartOptions>({
      isBoss: true,
      reducedMotion: false,
      fastNonBoss: false,
      enemyWorldPos: enemyTracked.obj,
      playerWorldPos: playerTracked.obj,
      enemyName: 'Bell Warden',
      roundLabel: 'Boss Round 1',
      seed: 0x24681357,
      floor: 5,
    });

    const dir = new BattleEntranceDirector();
    expect(() => dir.start(optsTracked.obj)).not.toThrow();
    expect(dir.isActive()).toBe(true);
    expect(dir.getFloor()).toBe(5);
    expect(dir.getSnapshot().mode).toBe('boss');
    expect(dir.getSnapshot().enemyWorldPos).toEqual({ x: 9, y: 4 });
    for (const count of Object.values(optsTracked.counts)) {
      expect(count).toBe(1);
    }
    expect(playerTracked.counts['x']).toBe(1);
    expect(playerTracked.counts['y']).toBe(1);
    expect(enemyTracked.counts['x']).toBe(1);
    expect(enemyTracked.counts['y']).toBe(1);

    // Sibling public methods & exported helpers tolerate revoked Proxy / null / undefined
    const revoked = makeRevokedProxy();
    expect(() => dir.update(revoked as unknown as number)).not.toThrow();
    expect(() =>
      dir.drawExploreAlert(revoked as unknown as CanvasRenderingContext2D, 100, 100, 48, 1280, 720),
    ).not.toThrow();
    expect(() =>
      dir.drawOverlay(revoked as unknown as CanvasRenderingContext2D, 1280, 720),
    ).not.toThrow();
    expect(() =>
      dir.prewarm(revoked as unknown as CanvasRenderingContext2D, 1280, 720),
    ).not.toThrow();
    expect(() =>
      dir.invalidateRenderCaches(revoked as unknown as CanvasRenderingContext2D),
    ).not.toThrow();
    expect(() => disposeBattleEntranceCaches(revoked as unknown as CanvasRenderingContext2D)).not.toThrow();
    expect(resolveEntranceFloor(revoked as unknown as number)).toBe(1);
    expect(() => getBattleEntranceFloorTheme(revoked as unknown as number)).not.toThrow();
  });
});
