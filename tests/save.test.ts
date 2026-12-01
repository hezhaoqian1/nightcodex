import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  META_SCHEMA_VERSION,
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  clearRunSave,
  hasCodexChanged,
  hasNewRelics,
  loadMetaSave,
  loadRunSave,
  mergeMetaFromRun,
  parseBootQuery,
  resolveBootPlan,
  resolveDefaultStorage,
  saveMetaProgress,
  saveRunState,
  type MetaProgress,
  type StorageLike,
} from '../src/save/storage';
import { findPath } from '../src/sim/dungeon/movement';
import { createRun, stateHash, step, type Direction, type RunState } from '../src/sim/index';

class MemoryStorage implements StorageLike {
  public readonly store = new Map<string, string>();
  public throwOnSet = false;
  public throwOnGet = false;

  public getItem(key: string): string | null {
    if (this.throwOnGet) {
      throw new Error('SecurityError');
    }
    return this.store.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
    if (this.throwOnSet) {
      throw new Error('QuotaExceededError');
    }
    this.store.set(key, value);
  }

  public removeItem(key: string): void {
    this.store.delete(key);
  }
}

function stepDir(from: { x: number; y: number }, to: { x: number; y: number }): Direction | null {
  if (to.x > from.x) return 'right';
  if (to.x < from.x) return 'left';
  if (to.y > from.y) return 'down';
  if (to.y < from.y) return 'up';
  return null;
}

function advanceIntoBattle(seed: number): RunState {
  let state = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    content: CONTENT_PACK,
  });
  for (let i = 0; i < 80 && state.phase === 'explore'; i += 1) {
    const enc = state.dungeon.encounters.find((e) => !e.resolved);
    if (enc === undefined) break;
    const p = findPath(state.dungeon, state.dungeon.playerPos, enc.pos);
    if (p === null || p.length < 2) break;
    const dir = stepDir(state.dungeon.playerPos, p[1]!);
    if (dir === null) break;
    state = step(state, { type: 'move', dir }, CONTENT_PACK);
  }
  return state;
}

describe('M0-D dual-slot local save (nightcodex.meta.v1 + nightcodex.run.v1)', () => {
  it('saves and loads MetaProgress with schemaVersion and external savedAt while keeping RunState free of timestamps', () => {
    const storage = new MemoryStorage();
    const initial = createRun(20261128, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });

    const meta = mergeMetaFromRun(null, initial, { incrementAttempted: true });
    const write = saveMetaProgress(meta, storage, () => 1795910400000);
    expect(write).toEqual({ ok: true });
    expect(storage.store.has(META_STORAGE_KEY)).toBe(true);
    expect(storage.store.has(RUN_STORAGE_KEY)).toBe(false);

    const loaded = loadMetaSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(loaded.data.schemaVersion).toBe(META_SCHEMA_VERSION);
      expect(loaded.data.savedAt).toBe(1795910400000);
      expect(loaded.data.codex.pactedSpeciesCount).toBe(2);
      expect(loaded.data.bestFloor).toBe(1);
      expect(loaded.data.runsAttempted).toBe(1);
      expect(loaded.data.runsCompleted).toBe(0);
    }

    // Wall-clock timestamp must never leak into RunState
    expect('savedAt' in initial).toBe(false);
  });

  it('persists mid-explore and mid-battle RunState and resumes with identical stateHash and next-step determinism', () => {
    const storage = new MemoryStorage();

    // 1. Mid-battle save & exact resume (including skillCooldowns & charge)
    const battle0 = advanceIntoBattle(20261128);
    expect(battle0.phase).toBe('battle');
    const battle1 = step(battle0, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const battle2 = step(battle1, { type: 'use_skill', skillIndex: 2 }, CONTENT_PACK); // uni_moss_dew sets cooldown: 2!
    expect(battle2.phase).toBe('battle');
    const activeUid = battle2.party.members[battle2.party.activeIndex]!.uid;
    expect(battle2.battle!.skillCooldowns[`${activeUid}:uni_moss_dew`]).toBe(2);

    const write = saveRunState(battle2, storage, () => 1795910500000);
    expect(write).toEqual({ ok: true });

    const loaded = loadRunSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(loaded.data.schemaVersion).toBe(SAVE_SCHEMA_VERSION);
      expect(loaded.data.savedAt).toBe(1795910500000);
      expect(loaded.data.stateHash).toBe(stateHash(battle2));
      expect(stateHash(loaded.data.state)).toBe(stateHash(battle2));

      // Resumed state continues identically step-for-step!
      const nextFromOriginal = step(battle2, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      const nextFromResumed = step(
        loaded.data.state,
        { type: 'use_skill', skillIndex: 0 },
        CONTENT_PACK,
      );
      expect(stateHash(nextFromResumed)).toBe(stateHash(nextFromOriginal));
    }

    clearRunSave(storage);
    expect(loadRunSave(storage)).toEqual({ status: 'empty', reason: 'not_found' });
  });

  it('prevents terminal victory/gameover runs from resurrecting and auto-clears terminal run payloads', () => {
    const storage = new MemoryStorage();
    const base = createRun(4040, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 1,
      content: CONTENT_PACK,
    });
    const victoryState = step(
      {
        ...base,
        dungeon: { ...base.dungeon, playerPos: base.dungeon.stairsPos, stairsUnlocked: true },
      },
      { type: 'descend' },
      CONTENT_PACK,
    );
    expect(victoryState.phase).toBe('victory');

    // First write a valid explore save, then saveRunState on victory must clear it
    expect(saveRunState(base, storage).ok).toBe(true);
    expect(storage.store.has(RUN_STORAGE_KEY)).toBe(true);
    expect(saveRunState(victoryState, storage)).toEqual({ ok: false, reason: 'invalid_phase' });
    expect(storage.store.has(RUN_STORAGE_KEY)).toBe(false);

    // Manually injected terminal payload with valid stateHash is also cleared cleanly on load
    storage.setItem(
      RUN_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: SAVE_SCHEMA_VERSION,
        savedAt: 1000,
        stateHash: stateHash(victoryState),
        state: victoryState,
      }),
    );
    expect(loadRunSave(storage)).toEqual({ status: 'empty', reason: 'terminal_phase' });
    expect(storage.store.has(RUN_STORAGE_KEY)).toBe(false);
  });

  it('rejects tampered stateHash, broken JSON, and schema version mismatch while preserving valid meta slot', () => {
    const storage = new MemoryStorage();
    const state = advanceIntoBattle(5050);
    const meta = mergeMetaFromRun(null, state, { incrementAttempted: true });
    expect(saveMetaProgress(meta, storage).ok).toBe(true);
    expect(saveRunState(state, storage).ok).toBe(true);

    // 1. Tamper 1 field in run state -> state_hash_mismatch, clears run slot, preserves meta slot
    const rawRun = JSON.parse(storage.getItem(RUN_STORAGE_KEY)!) as {
      schemaVersion: number;
      savedAt: number;
      stateHash: string;
      state: RunState;
    };
    const tampered = {
      ...rawRun,
      state: {
        ...rawRun.state,
        party: {
          ...rawRun.state.party,
          members: rawRun.state.party.members.map((m, i) =>
            i === 0 ? { ...m, hp: Math.max(1, m.hp - 1) } : m,
          ),
        },
      },
    };
    storage.setItem(RUN_STORAGE_KEY, JSON.stringify(tampered));
    const tamperedRes = loadRunSave(storage);
    expect(tamperedRes).toEqual({ status: 'corrupted', reason: 'state_hash_mismatch' });
    expect(storage.store.has(RUN_STORAGE_KEY)).toBe(false);
    expect(loadMetaSave(storage).status).toBe('ok');

    // 2. Broken JSON in run slot -> corrupted & cleared, meta intact
    storage.setItem(RUN_STORAGE_KEY, '{broken_json');
    expect(loadRunSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_json' });
    expect(storage.store.has(RUN_STORAGE_KEY)).toBe(false);
    expect(loadMetaSave(storage).status).toBe('ok');

    // 3. Future schemaVersion in run slot -> version_mismatch & cleared, meta intact
    storage.setItem(RUN_STORAGE_KEY, JSON.stringify({ schemaVersion: 2, savedAt: 1 }));
    expect(loadRunSave(storage)).toEqual({ status: 'version_mismatch', foundVersion: 2 });
    expect(storage.store.has(RUN_STORAGE_KEY)).toBe(false);

    // 4. Future schemaVersion in meta slot -> version_mismatch WITHOUT wiping raw meta slot
    storage.setItem(META_STORAGE_KEY, JSON.stringify({ schemaVersion: 9, savedAt: 1 }));
    expect(loadMetaSave(storage)).toEqual({ status: 'version_mismatch', foundVersion: 9 });
    expect(storage.store.has(META_STORAGE_KEY)).toBe(true);
  });

  it('degrades gracefully when localStorage is unavailable or throws QuotaExceededError/SecurityError', () => {
    expect(loadMetaSave(null)).toEqual({ status: 'empty', reason: 'storage_unavailable' });
    expect(loadRunSave(null)).toEqual({ status: 'empty', reason: 'storage_unavailable' });

    const base = createRun(6060, { starterParty: [{ speciesId: 'echo_eave' }], content: CONTENT_PACK });
    const meta = mergeMetaFromRun(null, base);
    expect(saveMetaProgress(meta, null)).toEqual({ ok: false, reason: 'unavailable' });
    expect(saveRunState(base, null)).toEqual({ ok: false, reason: 'unavailable' });

    const throwing = new MemoryStorage();
    throwing.throwOnSet = true;
    expect(saveMetaProgress(meta, throwing)).toEqual({ ok: false, reason: 'quota_or_write_error' });
    expect(saveRunState(base, throwing)).toEqual({ ok: false, reason: 'quota_or_write_error' });

    throwing.throwOnGet = true;
    expect(loadMetaSave(throwing)).toEqual({ status: 'empty', reason: 'storage_unavailable' });
    expect(loadRunSave(throwing)).toEqual({ status: 'empty', reason: 'storage_unavailable' });
  });

  it('resolves boot query precedence cleanly and merges meta monotonically across runs', () => {
    const storage = new MemoryStorage();
    const state = advanceIntoBattle(7070);
    const meta0: MetaProgress = mergeMetaFromRun(null, state, { incrementAttempted: true });
    saveMetaProgress(meta0, storage);
    saveRunState(state, storage);

    const metaRes = loadMetaSave(storage);
    const runRes = loadRunSave(storage);
    const defaults = { defaultSeed: 20261128, defaultFloors: 5 };

    // Default URL auto-resumes valid saved run
    const defaultPlan = resolveBootPlan(parseBootQuery(''), metaRes, runRes, defaults);
    expect(defaultPlan.mode).toBe('resume');
    expect(defaultPlan.notice).toBe('resumed');
    expect(defaultPlan.resumedState).not.toBeNull();

    // Explicit ?seed= forces deterministic fresh run without resuming or injecting stale meta
    const seededPlan = resolveBootPlan(
      parseBootQuery('?seed=20261128&floors=5'),
      metaRes,
      runRes,
      defaults,
    );
    expect(seededPlan.mode).toBe('fresh');
    expect(seededPlan.seed).toBe(20261128);
    expect(seededPlan.initialCodex).toBeUndefined();
    expect(seededPlan.notice).toBe('none');

    // Explicit ?seed=...&resume=1 still resumes saved run
    const forceResumePlan = resolveBootPlan(
      parseBootQuery('?seed=20261128&resume=1'),
      metaRes,
      runRes,
      defaults,
    );
    expect(forceResumePlan.mode).toBe('resume');
    expect(forceResumePlan.notice).toBe('resumed');

    // Mismatched ?floors=2 starts fresh with loaded meta codex
    const floorsMismatchPlan = resolveBootPlan(
      parseBootQuery('?floors=2'),
      metaRes,
      runRes,
      defaults,
    );
    expect(floorsMismatchPlan.mode).toBe('fresh');
    expect(floorsMismatchPlan.maxFloors).toBe(2);
    expect(floorsMismatchPlan.initialCodex).toBeDefined();
    expect(floorsMismatchPlan.notice).toBe('meta_loaded');

    // Corrupted run slot degrades to fresh run while preserving meta
    const degradedPlan = resolveBootPlan(
      parseBootQuery(''),
      metaRes,
      { status: 'corrupted', reason: 'state_hash_mismatch' },
      defaults,
    );
    expect(degradedPlan.mode).toBe('fresh');
    expect(degradedPlan.initialCodex).toBeDefined();
    expect(degradedPlan.notice).toBe('run_degraded');

    // Monotonic codex/relic/floor meta merge + change detectors
    const nextRun = createRun(8080, {
      starterParty: [{ speciesId: 'seal_stele' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    expect(hasCodexChanged(state.codex, state.codex)).toBe(false);
    expect(hasCodexChanged(state.codex, nextRun.codex)).toBe(true);

    const withRelic: RunState = {
      ...nextRun,
      floor: 3,
      relics: [{ id: 'relic_night_lantern', active: true, charges: 0, maxCharges: null, triggeredCount: 0 }],
      stats: { ...nextRun.stats, maxFloorReached: 3 },
    };
    expect(hasNewRelics(meta0, withRelic)).toBe(true);
    const merged = mergeMetaFromRun(meta0, withRelic, { incrementCompleted: true });
    expect(hasNewRelics(merged, withRelic)).toBe(false);
    expect(merged.bestFloor).toBe(3);
    expect(merged.runsCompleted).toBe(1);
    expect(merged.runsAttempted).toBe(1);
    expect(merged.unlockedRelicIds).toEqual(['relic_night_lantern']);
    expect(merged.codex.entries['echo_eave']?.pactedCount).toBe(1);
    expect(merged.codex.entries['seal_stele']?.pactedCount).toBe(1);
    expect(merged.codex.pactedSpeciesCount).toBe(4);
  });

  it('blocks prototype pollution keys, enforces persistence isolation (?seed=, ?fresh=1, future meta), and handles hostile storage globals', () => {
    const storage = new MemoryStorage();
    const state = advanceIntoBattle(9090);
    const meta = mergeMetaFromRun(null, state, { incrementAttempted: true });
    saveMetaProgress(meta, storage);
    saveRunState(state, storage);
    const metaRes = loadMetaSave(storage);
    const runRes = loadRunSave(storage);
    const defaults = { defaultSeed: 20261128, defaultFloors: 5 };

    // 1. Prototype pollution payloads in meta codex.entries & run battle.skillCooldowns are rejected
    for (const unsafeKey of ['__proto__', 'constructor', 'prototype']) {
      const poisonedMetaJson = `{"schemaVersion":1,"savedAt":1000,"unlockedRelicIds":[],"bestFloor":1,"runsCompleted":0,"runsAttempted":1,"codex":{"entries":{"${unsafeKey}":{"speciesId":"${unsafeKey}","seenCount":1,"pactedCount":1,"discoveredAffixes":[]}},"pactedSpeciesCount":1,"totalSpeciesCount":24,"globalBonusBp":41}}`;
      storage.setItem(META_STORAGE_KEY, poisonedMetaJson);
      expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_meta_fields' });

      const poisonedRunState = JSON.parse(JSON.stringify(state)) as Record<string, unknown>;
      const battleObj = poisonedRunState['battle'] as Record<string, unknown>;
      battleObj['skillCooldowns'] = JSON.parse(`{"${unsafeKey}": 2}`);
      storage.setItem(
        RUN_STORAGE_KEY,
        JSON.stringify({
          schemaVersion: SAVE_SCHEMA_VERSION,
          savedAt: 1000,
          stateHash: 'placeholder',
          state: poisonedRunState,
        }),
      );
      expect(loadRunSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });
      expect(storage.store.has(RUN_STORAGE_KEY)).toBe(false);
    }

    // 2. Corrupted JSON / invalid fields in meta slot degrade cleanly without throwing
    storage.setItem(META_STORAGE_KEY, '{bad_meta_json');
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_json' });
    storage.setItem(META_STORAGE_KEY, JSON.stringify({ schemaVersion: 1, savedAt: -5 }));
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_meta_fields' });

    // 3. Non-string getItem return (e.g. undefined) never throws TypeError
    const weirdStorage: StorageLike = {
      getItem: () => undefined as unknown as string | null,
      setItem: () => {},
      removeItem: () => {},
    };
    expect(loadMetaSave(weirdStorage)).toEqual({ status: 'empty', reason: 'not_found' });
    expect(loadRunSave(weirdStorage)).toEqual({ status: 'empty', reason: 'not_found' });

    // 4. resolveDefaultStorage() returns null safely when globalThis.localStorage getter throws SecurityError
    const origDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    try {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        get() {
          throw new Error('SecurityError: blocked in private browsing');
        },
      });
      expect(resolveDefaultStorage()).toBeNull();
    } finally {
      if (origDesc !== undefined) {
        Object.defineProperty(globalThis, 'localStorage', origDesc);
      } else {
        delete (globalThis as { localStorage?: unknown }).localStorage;
      }
    }

    // 5. Persistence isolation flags across ?seed=, ?fresh=1, and future-version meta
    const defaultPlan = resolveBootPlan(parseBootQuery(''), metaRes, runRes, defaults);
    expect(defaultPlan.persistRun).toBe(true);
    expect(defaultPlan.persistMeta).toBe(true);

    const seedPlan = resolveBootPlan(parseBootQuery('?seed=12345'), metaRes, runRes, defaults);
    expect(seedPlan.mode).toBe('fresh');
    expect(seedPlan.persistRun).toBe(false);
    expect(seedPlan.persistMeta).toBe(false);

    const freshPlan = resolveBootPlan(parseBootQuery('?fresh=1'), metaRes, runRes, defaults);
    expect(freshPlan.mode).toBe('fresh');
    expect(freshPlan.resumedState).toBeNull();
    expect(freshPlan.initialCodex).toBeUndefined();
    expect(freshPlan.persistRun).toBe(false);
    expect(freshPlan.persistMeta).toBe(false);

    const futureMetaPlan = resolveBootPlan(
      parseBootQuery(''),
      { status: 'version_mismatch', foundVersion: 9 },
      runRes,
      defaults,
    );
    expect(futureMetaPlan.mode).toBe('resume');
    expect(futureMetaPlan.persistRun).toBe(true);
    expect(futureMetaPlan.persistMeta).toBe(false);
  });

  it('rejects deeply corrupted run/meta payloads even when paired with a matching stateHash', () => {
    const storage = new MemoryStorage();
    const baseBattle = advanceIntoBattle(6161);
    expect(baseBattle.phase).toBe('battle');

    const expectCorrupted = (mutatedState: unknown, label: string): void => {
      const payload = {
        schemaVersion: SAVE_SCHEMA_VERSION,
        savedAt: 1000,
        stateHash: stateHash(mutatedState as RunState),
        state: mutatedState,
      };
      storage.setItem(RUN_STORAGE_KEY, JSON.stringify(payload));
      const res = loadRunSave(storage);
      expect(res.status, label).toBe('corrupted');
      expect(storage.store.has(RUN_STORAGE_KEY), `${label} cleared`).toBe(false);
    };

    // 1. Null enemy in battle.enemies & all-dead enemies in battle
    expectCorrupted(
      { ...baseBattle, battle: { ...baseBattle.battle!, enemies: [null] } },
      'null enemy',
    );
    expectCorrupted(
      {
        ...baseBattle,
        battle: {
          ...baseBattle.battle!,
          enemies: baseBattle.battle!.enemies.map((e) => ({ ...e, hp: 0 })),
        },
      },
      'all enemies dead',
    );
    expectCorrupted(
      { ...baseBattle, battle: { ...baseBattle.battle!, enemyIntents: [null] } },
      'null intent',
    );
    expectCorrupted(
      { ...baseBattle, battle: { ...baseBattle.battle!, pactFactors: {} } },
      'empty pactFactors',
    );

    // 2. Corrupted creature fields (null statuses, hp > maxHp, dead active beast in resumable phase)
    expectCorrupted(
      {
        ...baseBattle,
        party: {
          ...baseBattle.party,
          members: baseBattle.party.members.map((m, i) => (i === 0 ? { ...m, statuses: null } : m)),
        },
      },
      'null statuses',
    );
    expectCorrupted(
      {
        ...baseBattle,
        party: {
          ...baseBattle.party,
          members: baseBattle.party.members.map((m, i) => (i === 0 ? { ...m, hp: m.maxHp + 10 } : m)),
        },
      },
      'hp exceeds maxHp',
    );
    expectCorrupted(
      {
        ...baseBattle,
        party: {
          ...baseBattle.party,
          members: baseBattle.party.members.map((m, i) => (i === 0 ? { ...m, hp: 0 } : m)),
        },
      },
      'dead active creature in battle',
    );

    // 3. Corrupted dungeon/relics/stats/-0/spoofed codex summary
    expectCorrupted(
      { ...baseBattle, dungeon: { ...baseBattle.dungeon, playerPos: { x: -1, y: 999 } } },
      'out-of-bounds playerPos',
    );
    expectCorrupted(
      { ...baseBattle, dungeon: { ...baseBattle.dungeon, encounters: [null] } },
      'null encounter',
    );
    expectCorrupted({ ...baseBattle, relics: [null] }, 'null relic');
    expectCorrupted(
      { ...baseBattle, stats: { stepsTaken: 0, maxFloorReached: 1 } },
      'missing stats fields',
    );
    expectCorrupted({ ...baseBattle, floorHostility: 1.5 }, 'float floorHostility');
    expectCorrupted(
      {
        ...baseBattle,
        codex: { ...baseBattle.codex, pactedSpeciesCount: 999, globalBonusBp: 999999 },
      },
      'spoofed codex summary',
    );

    // 4. Raw JSON `-0` on tick or floorHostility rejected cleanly
    const rawValidJson = JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1000,
      stateHash: stateHash({ ...baseBattle, floorHostility: 0 }),
      state: { ...baseBattle, floorHostility: 0 },
    });
    storage.setItem(RUN_STORAGE_KEY, rawValidJson.replace('"floorHostility":0', '"floorHostility":-0'));
    expect(loadRunSave(storage).status).toBe('corrupted');

    // 5. mergeMetaFromRun recomputes codex summary monotonically even when prev === null
    const spoofedRun: RunState = {
      ...baseBattle,
      codex: {
        ...baseBattle.codex,
        pactedSpeciesCount: 999,
        globalBonusBp: 999999,
      },
    };
    const sanitizedMeta = mergeMetaFromRun(null, spoofedRun);
    expect(sanitizedMeta.codex.pactedSpeciesCount).toBe(3);
    expect(sanitizedMeta.codex.globalBonusBp).toBeLessThanOrEqual(1000);

    // 6. Corrupted lastEvents entries (null, moved with to:null, shrine_claimed with pos:null, unknown type) rejected cleanly
    expectCorrupted({ ...baseBattle, lastEvents: [null] }, 'null lastEvents item');
    expectCorrupted(
      {
        ...baseBattle,
        lastEvents: [{ type: 'moved', dir: 'up', from: { x: 1, y: 1 }, to: null, floor: 1 }],
      },
      'moved event with null to',
    );
    expectCorrupted(
      {
        ...baseBattle,
        lastEvents: [{ type: 'shrine_claimed', shrineId: 's1', pos: null }],
      },
      'shrine_claimed event with null pos',
    );
    expectCorrupted(
      {
        ...baseBattle,
        lastEvents: [{ type: 'encounter_moved', encounterId: 'e1', from: { x: 1, y: 1 }, to: null, aiState: 'chasing' }],
      },
      'encounter_moved event with null to',
    );
    expectCorrupted(
      { ...baseBattle, lastEvents: [{ type: 'unknown_event_kind' }] },
      'unknown event type',
    );

    // 7. saveMetaProgress sanitizes NaN / Infinity / negative counters instead of serializing null
    const writeRes = saveMetaProgress(
      {
        ...sanitizedMeta,
        bestFloor: Number.NaN,
        runsCompleted: Number.POSITIVE_INFINITY,
        runsAttempted: -3,
      },
      storage,
      () => 2000,
    );
    expect(writeRes.ok).toBe(true);
    const reloadedMeta = loadMetaSave(storage);
    expect(reloadedMeta.status).toBe('ok');
    if (reloadedMeta.status === 'ok') {
      expect(reloadedMeta.data.bestFloor).toBe(0);
      expect(reloadedMeta.data.runsCompleted).toBe(0);
      expect(reloadedMeta.data.runsAttempted).toBe(0);
    }

    // 8. Non-canonical or corrupted BattleState.triggeredOnceKeys rejected cleanly, canonical accepted
    if (baseBattle.battle !== null) {
      expectCorrupted(
        { ...baseBattle, battle: { ...baseBattle.battle, triggeredOnceKeys: [] } },
        'empty triggeredOnceKeys array',
      );
      expectCorrupted(
        {
          ...baseBattle,
          battle: { ...baseBattle.battle, triggeredOnceKeys: ['relic:a:0', 'relic:a:0'] },
        },
        'duplicate triggeredOnceKeys',
      );
      expectCorrupted(
        {
          ...baseBattle,
          battle: { ...baseBattle.battle, triggeredOnceKeys: ['relic:z:0', 'relic:a:0'] },
        },
        'unsorted triggeredOnceKeys',
      );
      expectCorrupted(
        {
          ...baseBattle,
          battle: { ...baseBattle.battle, triggeredOnceKeys: ['__proto__'] },
        },
        'unsafe prototype key in triggeredOnceKeys',
      );
      expectCorrupted(
        {
          ...baseBattle,
          battle: { ...baseBattle.battle, triggeredOnceKeys: [123] },
        },
        'non-string triggeredOnceKeys item',
      );
      // R33 tightened triggeredOnceKeys validation to verify real participant ownership and oncePerBattle effect bounds.
      const activeUid = baseBattle.party.members[0]!.uid;
      const validOnceAffixKey = `${activeUid}:affix:affix_deep_miasma:0`;
      const validOnceBattle: RunState = {
        ...baseBattle,
        party: {
          ...baseBattle.party,
          members: baseBattle.party.members.map((member, idx) =>
            idx === 0
              ? {
                  ...member,
                  affixes: member.affixes.includes('affix_deep_miasma')
                    ? member.affixes
                    : [...member.affixes, 'affix_deep_miasma'],
                }
              : member,
          ),
        },
        battle: { ...baseBattle.battle, triggeredOnceKeys: [validOnceAffixKey] },
      };
      expect(saveRunState(validOnceBattle, storage, () => 2500).ok).toBe(true);
      const loadedOnce = loadRunSave(storage);
      expect(loadedOnce.status).toBe('ok');
      if (loadedOnce.status === 'ok') {
        expect(loadedOnce.data.state.battle?.triggeredOnceKeys).toEqual([validOnceAffixKey]);
      }
    }
  });
});
