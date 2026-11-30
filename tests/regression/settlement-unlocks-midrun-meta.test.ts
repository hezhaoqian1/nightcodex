import { describe, expect, it, vi } from 'vitest';

// Minimal Phaser stub strictly required because `ExploreScene.ts` imports Phaser at module top-level.
// All simulation, save, and progression logic under test runs unmocked.
vi.mock('phaser', () => ({
  default: {
    Scene: class {},
  },
}));

import { CONTENT_PACK } from '../../src/data/content-pack';
import {
  META_SCHEMA_VERSION,
  RUN_STORAGE_KEY,
  buildHubRunLoadout,
  commitSettledRunToStorage,
  createDefaultMetaProgress,
  loadMetaSave,
  loadRunSave,
  mergeMetaFromRun,
  saveMetaProgress,
  saveRunState,
  settleRunToMeta,
  updateHubSelection,
  type MetaProgress,
  type StorageLike,
} from '../../src/save/storage';
import { buildPreRunSettlementBaseline } from '../../src/scenes/ExploreScene';
import {
  createRun,
  step,
  type Direction,
  type EncounterNode,
  type RunState,
} from '../../src/sim/index';

class MemoryStorage implements StorageLike {
  private readonly store = new Map<string, string>();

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

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function walkIntoMatchingEncounter(
  state: RunState,
  predicate: (enc: EncounterNode) => boolean,
): RunState | null {
  let current = state;
  for (let steps = 0; steps < 120 && current.phase === 'explore'; steps += 1) {
    const { width, height, tiles, playerPos, encounters } = current.dungeon;
    const targets = new Set(
      encounters.filter((e) => !e.resolved && predicate(e)).map((e) => `${e.pos.x},${e.pos.y}`),
    );
    if (targets.size === 0) {
      return null;
    }
    const visited = new Set<string>([`${playerPos.x},${playerPos.y}`]);
    const queue: Array<{ x: number; y: number; firstDir: Direction | null }> = [
      { x: playerPos.x, y: playerPos.y, firstDir: null },
    ];
    let chosenDir: Direction | null = null;
    while (queue.length > 0 && chosenDir === null) {
      const cur = queue.shift();
      if (cur === undefined) break;
      for (const d of DIRS) {
        const nx = cur.x + d.dx;
        const ny = cur.y + d.dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const key = `${nx},${ny}`;
        if (visited.has(key) || tiles[ny * width + nx] === 'wall') continue;
        visited.add(key);
        const firstDir = cur.firstDir ?? d.dir;
        if (targets.has(key)) {
          chosenDir = firstDir;
          break;
        }
        queue.push({ x: nx, y: ny, firstDir });
      }
    }
    if (chosenDir === null) {
      return null;
    }
    current = step(current, { type: 'move', dir: chosenDir }, CONTENT_PACK);
  }
  return current.phase === 'battle' && current.battle !== null ? current : null;
}

/**
 * Plays real exploration + battle turns (`move`, `use_skill`, `attempt_pact`, `flee`)
 * until `targetNewPacts` distinct wild species have been genuinely bound through `step()`,
 * so `codex` and `stats.newlyPactedSpeciesIds` are populated exclusively by `src/sim`.
 */
function pactRealWildSpecies(initialState: RunState, targetNewPacts: number): RunState {
  let state = initialState;
  for (
    let encAttempt = 0;
    encAttempt < 12 && state.stats.newlyPactedSpeciesIds.length < targetNewPacts;
    encAttempt += 1
  ) {
    const battle = walkIntoMatchingEncounter(
      state,
      (e) => e.tier !== 'boss' && (state.codex.entries[e.speciesId]?.pactedCount ?? 0) === 0,
    );
    if (battle === null) {
      break;
    }

    let current = battle;
    for (
      let turn = 0;
      turn < 12 &&
      current.phase === 'battle' &&
      current.battle !== null &&
      current.stats.newlyPactedSpeciesIds.length < targetNewPacts;
      turn += 1
    ) {
      const targetIdx = current.battle.enemies.findIndex(
        (enemy) => enemy.hp > 0 && (current.codex.entries[enemy.speciesId]?.pactedCount ?? 0) === 0,
      );
      if (targetIdx < 0) {
        current = step(current, { type: 'flee' }, CONTENT_PACK);
        break;
      }
      const target = current.battle.enemies[targetIdx]!;
      const triedPact = step(current, { type: 'attempt_pact', targetIndex: targetIdx }, CONTENT_PACK);
      const pactEv = triedPact.lastEvents.find((ev) => ev.type === 'pact_resolved');
      if (pactEv !== undefined && pactEv.type === 'pact_resolved' && pactEv.succeeded) {
        current = triedPact;
        if (current.phase === 'battle') {
          current = step(current, { type: 'flee' }, CONTENT_PACK);
        }
        break;
      }
      if (target.hp > Math.max(5, Math.floor(target.maxHp * 0.35))) {
        current = step(
          current,
          { type: 'use_skill', skillIndex: 0, targetIndex: targetIdx },
          CONTENT_PACK,
        );
      } else {
        current = triedPact;
      }
    }

    if (current.phase === 'battle') {
      current = step(current, { type: 'flee' }, CONTENT_PACK);
    }
    if (current.phase !== 'explore') {
      throw new Error(`Unexpected phase "${current.phase}" during wild pact loop`);
    }
    state = current;
  }

  expect(state.stats.newlyPactedSpeciesIds).toHaveLength(targetNewPacts);
  return state;
}

describe('Regression Guard #1: Mid-run meta persistence preserves lastRunUnlocks at settlement (fbaead2)', () => {
  it('emits newly crossed starter & relic unlocks after real wild pacts, mid-run mergeMetaFromRun, reload, and settlement, and clears active run slot', () => {
    const storage = new MemoryStorage();
    const fixedNow = (): number => 1796100100000;

    // 1. Start fresh default meta and embark Run 1 with the 3 default starters.
    const defaultMeta = createDefaultMetaProgress(CONTENT_PACK);
    const run1Start = createRun(20261128, buildHubRunLoadout(defaultMeta, CONTENT_PACK));
    expect(run1Start.codex.pactedSpeciesCount).toBe(3);

    // Sync initial Run-1 starter codex (3/48 bound, 0 unlocks crossed beyond defaults).
    const preRunMeta: MetaProgress = mergeMetaFromRun(defaultMeta, run1Start, {
      authoritativeTotalSpecies: CONTENT_PACK.species.length,
      content: CONTENT_PACK,
    });
    expect(saveMetaProgress(preRunMeta, storage, fixedNow, { content: CONTENT_PACK })).toEqual({
      ok: true,
    });
    expect(preRunMeta.codex.pactedSpeciesCount).toBe(3);
    expect(preRunMeta.unlockedStarterIds).not.toContain('seal_stele');
    expect(preRunMeta.unlockedStarterIds).not.toContain('corrode_rust');
    expect(preRunMeta.unlockedStartingRelicIds).not.toContain('relic_night_lantern');

    // 2. Mid-run: execute real wild `attempt_pact` battles to bind 3 new species (3 -> 6 bound):
    //    seed 20261128 deterministically binds `echo_clepsydra`, `corrode_silt`, and `corrode_rust`:
    //    - 5 bound crosses `starter_seal_stele` (seal_stele)
    //    - 6 bound crosses `relic_start_night_lantern` (relic_night_lantern)
    //    - 3 corrode bound (`corrode_moss` + `corrode_silt` + `corrode_rust`) crosses `starter_corrode_rust` (corrode_rust)
    const afterPacts = pactRealWildSpecies(run1Start, 3);
    expect(afterPacts.codex.pactedSpeciesCount).toBe(6);
    expect(afterPacts.stats.pactsSucceeded).toBe(3);
    expect(afterPacts.stats.newlyPactedSpeciesIds).toEqual([
      'echo_clepsydra',
      'corrode_silt',
      'corrode_rust',
    ]);

    // Crash-resilient mid-run persistence eagerly saves both meta and active run slot.
    const midRunMeta = mergeMetaFromRun(preRunMeta, afterPacts, {
      authoritativeTotalSpecies: CONTENT_PACK.species.length,
      content: CONTENT_PACK,
    });
    expect(saveMetaProgress(midRunMeta, storage, fixedNow, { content: CONTENT_PACK })).toEqual({
      ok: true,
    });
    expect(saveRunState(afterPacts, storage, fixedNow)).toEqual({ ok: true });
    expect(storage.getItem(RUN_STORAGE_KEY)).not.toBeNull();

    // 3. Simulate a real browser reload mid-run: ExploreScene resumes from storage ONLY
    //    (preRunBestFloor = reloadedMeta.bestFloor, preRunUnlockedRelicIds = reloadedMeta.unlockedRelicIds,
    //    preRunUnboundStarterIds = []). Rewind must succeed solely via persisted RunState.stats.newlyPactedSpeciesIds.
    const reloadedMetaRes = loadMetaSave(storage, { content: CONTENT_PACK });
    const reloadedRunRes = loadRunSave(storage);
    expect(reloadedMetaRes.status).toBe('ok');
    expect(reloadedRunRes.status).toBe('ok');
    if (reloadedMetaRes.status !== 'ok' || reloadedRunRes.status !== 'ok') {
      return;
    }
    expect(reloadedMetaRes.data.codex.pactedSpeciesCount).toBe(6);
    expect(reloadedRunRes.data.state.stats.newlyPactedSpeciesIds).toEqual(
      afterPacts.stats.newlyPactedSpeciesIds,
    );

    // 4. Run terminates in gameover.
    const terminalState: RunState = {
      ...reloadedRunRes.data.state,
      phase: 'gameover',
      stats: {
        ...reloadedRunRes.data.state.stats,
        deathFloor: reloadedRunRes.data.state.floor,
        deathCause: 'party_defeated',
      },
    };

    // Control proof: settling directly against already-mutated mid-run meta WOULD swallow lastRunUnlocks.
    const naiveSettled = settleRunToMeta(reloadedMetaRes.data, terminalState, CONTENT_PACK);
    expect(naiveSettled.lastRunUnlocks).toEqual([]);

    // Fixed production path on resumed run: pass post-reload meta values (not pre-reload memory).
    const baseline = buildPreRunSettlementBaseline(
      reloadedMetaRes.data,
      terminalState,
      reloadedMetaRes.data.bestFloor,
      [...reloadedMetaRes.data.unlockedRelicIds],
      [],
    );
    expect(baseline?.codex.pactedSpeciesCount).toBe(3);

    const committed = commitSettledRunToStorage(
      baseline,
      terminalState,
      CONTENT_PACK,
      storage,
      fixedNow,
    );

    expect(committed.metaWrite).toEqual({ ok: true });
    const unlockIds = (committed.meta.lastRunUnlocks ?? []).map((u) => u.id);
    expect(unlockIds).toEqual([
      'starter_seal_stele',
      'relic_start_night_lantern',
      'starter_corrode_rust',
    ]);
    expect(committed.meta.lastRunUnlocks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'starter_seal_stele',
          kind: 'starter_species',
          speciesId: 'seal_stele',
        }),
        expect.objectContaining({
          id: 'relic_start_night_lantern',
          kind: 'starting_relic',
          relicId: 'relic_night_lantern',
        }),
        expect.objectContaining({
          id: 'starter_corrode_rust',
          kind: 'starter_species',
          speciesId: 'corrode_rust',
        }),
      ]),
    );
    expect(committed.meta.unlockedStarterIds).toContain('seal_stele');
    expect(committed.meta.unlockedStarterIds).toContain('corrode_rust');
    expect(committed.meta.unlockedStartingRelicIds).toContain('relic_night_lantern');
    expect(committed.meta.codex.pactedSpeciesCount).toBe(6);

    // Saved meta slot must reload cleanly as valid v2 with intact lastRunUnlocks.
    const postSettleMeta = loadMetaSave(storage, { content: CONTENT_PACK });
    expect(postSettleMeta.status).toBe('ok');
    if (postSettleMeta.status !== 'ok') {
      return;
    }
    expect(postSettleMeta.data.schemaVersion).toBe(META_SCHEMA_VERSION);
    expect(postSettleMeta.data.lastRunUnlocks.map((u) => u.id)).toEqual(unlockIds);
    expect(postSettleMeta.data.lastRunSummary?.outcome).toBe('gameover');

    // Active run save slot `nightcodex.run.v1` MUST be cleared on settlement.
    expect(storage.getItem(RUN_STORAGE_KEY)).toBeNull();
    expect(loadRunSave(storage)).toEqual({ status: 'empty', reason: 'not_found' });

    // 5. Subsequent run with no new species must NOT spuriously re-emit previously earned unlocks.
    const nextRunStart = createRun(999, buildHubRunLoadout(postSettleMeta.data, CONTENT_PACK));
    const nextRunTerminal: RunState = {
      ...nextRunStart,
      phase: 'gameover',
      stats: { ...nextRunStart.stats, deathFloor: 1, deathCause: 'party_defeated' },
    };
    const nextBaseline = buildPreRunSettlementBaseline(
      postSettleMeta.data,
      nextRunTerminal,
      postSettleMeta.data.bestFloor,
      [...postSettleMeta.data.unlockedRelicIds],
      [],
    );
    const nextCommitted = commitSettledRunToStorage(
      nextBaseline,
      nextRunTerminal,
      CONTENT_PACK,
      storage,
      fixedNow,
    );
    expect(nextCommitted.metaWrite).toEqual({ ok: true });
    expect(nextCommitted.meta.lastRunUnlocks).toEqual([]);
  });

  it('emits 6-species relic unlock on Run 2 when newly unlocked starter seal_stele binds via createRun (extraRewindSpeciesIds)', () => {
    const storage = new MemoryStorage();
    const fixedNow = (): number => 1796100200000;

    // 1. Complete Run 1 with 2 real wild pacts (3 -> 5 bound) so `seal_stele` unlocks as a starter
    //    while still unbound in codex, and `relic_night_lantern` (6 bound species) remains locked.
    const defaultMeta = createDefaultMetaProgress(CONTENT_PACK);
    const run1Start = createRun(20261128, buildHubRunLoadout(defaultMeta, CONTENT_PACK));
    const run1Pacted = pactRealWildSpecies(run1Start, 2);
    expect(run1Pacted.codex.pactedSpeciesCount).toBe(5);
    expect(run1Pacted.codex.entries['seal_stele']?.pactedCount ?? 0).toBe(0);

    const run1Terminal: RunState = {
      ...run1Pacted,
      phase: 'gameover',
      stats: { ...run1Pacted.stats, deathFloor: 1, deathCause: 'party_defeated' },
    };

    const run1Commit = commitSettledRunToStorage(
      defaultMeta,
      run1Terminal,
      CONTENT_PACK,
      storage,
      fixedNow,
    );
    expect(run1Commit.metaWrite).toEqual({ ok: true });
    expect(run1Commit.meta.codex.pactedSpeciesCount).toBe(5);
    expect(run1Commit.meta.codex.entries['seal_stele']?.pactedCount ?? 0).toBe(0);
    expect(run1Commit.meta.unlockedStarterIds).toContain('seal_stele');
    expect(run1Commit.meta.unlockedStartingRelicIds).not.toContain('relic_night_lantern');
    expect((run1Commit.meta.lastRunUnlocks ?? []).map((u) => u.id)).toEqual(['starter_seal_stele']);

    // 2. Hub selection for Run 2 picks the newly unlocked unbound starter `seal_stele`.
    const selectedRes = updateHubSelection(
      run1Commit.meta,
      { starterIds: ['seal_stele', 'echo_eave', 'corrode_moss'] },
      CONTENT_PACK,
    );
    expect(selectedRes.ok).toBe(true);
    if (!selectedRes.ok) {
      return;
    }

    const preRun2Meta = selectedRes.meta;
    const preRun2UnboundStarterIds = (preRun2Meta.selectedStarterIds ?? []).filter(
      (id) => (preRun2Meta.codex.entries[id]?.pactedCount ?? 0) === 0,
    );
    expect(preRun2UnboundStarterIds).toEqual(['seal_stele']);

    // 3. Embark Run 2: `createRun` binds `seal_stele` (5 -> 6) without adding it to `newlyPactedSpeciesIds`.
    const run2Start = createRun(101, buildHubRunLoadout(preRun2Meta, CONTENT_PACK));
    expect(run2Start.codex.pactedSpeciesCount).toBe(6);
    expect(run2Start.codex.entries['seal_stele']?.pactedCount).toBe(1);
    expect(run2Start.stats.newlyPactedSpeciesIds).toEqual([]);

    // Mid-run crash-resilient save writes the 6/48 codex into meta AND saves active run.
    const midRun2Meta = mergeMetaFromRun(preRun2Meta, run2Start, {
      authoritativeTotalSpecies: CONTENT_PACK.species.length,
      content: CONTENT_PACK,
    });
    expect(saveMetaProgress(midRun2Meta, storage, fixedNow, { content: CONTENT_PACK })).toEqual({
      ok: true,
    });
    expect(saveRunState(run2Start, storage, fixedNow)).toEqual({ ok: true });
    expect(midRun2Meta.codex.pactedSpeciesCount).toBe(6);

    // 4. Run 2 ends in gameover with zero wild pacts.
    const run2Terminal: RunState = {
      ...run2Start,
      phase: 'gameover',
      stats: { ...run2Start.stats, deathFloor: 1, deathCause: 'party_defeated' },
    };

    // Control proof: WITHOUT `extraRewindSpeciesIds`, `seal_stele` is not rewound and relic unlock is swallowed!
    const baselineWithoutExtra = buildPreRunSettlementBaseline(
      midRun2Meta,
      run2Terminal,
      preRun2Meta.bestFloor,
      preRun2Meta.unlockedRelicIds,
      [],
    );
    expect(settleRunToMeta(baselineWithoutExtra, run2Terminal, CONTENT_PACK).lastRunUnlocks).toEqual(
      [],
    );

    // Fixed path: WITH `extraRewindSpeciesIds`, the 5 -> 6 unlock diff is preserved.
    const run2Baseline = buildPreRunSettlementBaseline(
      midRun2Meta,
      run2Terminal,
      preRun2Meta.bestFloor,
      preRun2Meta.unlockedRelicIds,
      preRun2UnboundStarterIds,
    );
    expect(run2Baseline?.codex.pactedSpeciesCount).toBe(5);

    const run2Commit = commitSettledRunToStorage(
      run2Baseline,
      run2Terminal,
      CONTENT_PACK,
      storage,
      fixedNow,
    );

    expect(run2Commit.metaWrite).toEqual({ ok: true });
    expect((run2Commit.meta.lastRunUnlocks ?? []).map((u) => u.id)).toEqual([
      'relic_start_night_lantern',
    ]);
    expect(run2Commit.meta.lastRunUnlocks?.[0]?.relicId).toBe('relic_night_lantern');
    expect(run2Commit.meta.unlockedStartingRelicIds).toContain('relic_night_lantern');

    const loadedRun2Meta = loadMetaSave(storage, { content: CONTENT_PACK });
    expect(loadedRun2Meta.status).toBe('ok');
    if (loadedRun2Meta.status === 'ok') {
      expect(loadedRun2Meta.data.schemaVersion).toBe(META_SCHEMA_VERSION);
      expect(loadedRun2Meta.data.lastRunUnlocks.map((u) => u.id)).toEqual([
        'relic_start_night_lantern',
      ]);
      expect(loadedRun2Meta.data.codex.pactedSpeciesCount).toBe(6);
    }
    expect(storage.getItem(RUN_STORAGE_KEY)).toBeNull();
    expect(loadRunSave(storage)).toEqual({ status: 'empty', reason: 'not_found' });
  });

  it('preserves both mid-run species unlocks and victory difficulty unlock (abyssal) while rewinding bestFloor/relics cleanly', () => {
    const storage = new MemoryStorage();
    const fixedNow = (): number => 1796100250000;

    const defaultMeta = createDefaultMetaProgress(CONTENT_PACK);
    const runStart = createRun(20261128, buildHubRunLoadout(defaultMeta, CONTENT_PACK));
    const preRunMeta = mergeMetaFromRun(defaultMeta, runStart, {
      authoritativeTotalSpecies: CONTENT_PACK.species.length,
      content: CONTENT_PACK,
    });
    expect(preRunMeta.bestFloor).toBe(1);
    expect(preRunMeta.unlockedRelicIds).toEqual([]);
    expect(preRunMeta.unlockedDifficultyIds).toEqual(['standard']);

    // Mid-run: pact 2 real wild species (3 -> 5, crossing `starter_seal_stele`),
    // collect a relic, reach Floor 5, and eagerly persist mid-run meta + active run.
    const afterTwoPacts = pactRealWildSpecies(runStart, 2);
    const floor5Active: RunState = {
      ...afterTwoPacts,
      floor: 5,
      dungeon: {
        ...afterTwoPacts.dungeon,
        floorIndex: 5,
      },
      relics: [
        {
          id: 'relic_corrode_censer',
          active: true,
          charges: 0,
          maxCharges: 0,
          triggeredCount: 0,
        },
      ],
      stats: { ...afterTwoPacts.stats, maxFloorReached: 5, battlesWon: 8 },
    };
    const midRunMeta = mergeMetaFromRun(preRunMeta, floor5Active, {
      authoritativeTotalSpecies: CONTENT_PACK.species.length,
      content: CONTENT_PACK,
    });
    expect(midRunMeta.bestFloor).toBe(5);
    expect(midRunMeta.unlockedRelicIds).toContain('relic_corrode_censer');
    expect(saveMetaProgress(midRunMeta, storage, fixedNow, { content: CONTENT_PACK })).toEqual({
      ok: true,
    });
    expect(saveRunState(floor5Active, storage, fixedNow)).toEqual({ ok: true });
    expect(loadRunSave(storage).status).toBe('ok');

    const victoryState: RunState = {
      ...floor5Active,
      phase: 'victory',
    };

    // Control proof: naive settlement without baseline emits ONLY `difficulty_abyssal` and swallows `starter_seal_stele`!
    const naiveVictory = settleRunToMeta(midRunMeta, victoryState, CONTENT_PACK);
    expect((naiveVictory.lastRunUnlocks ?? []).map((u) => u.id)).toEqual(['difficulty_abyssal']);

    // Fixed path: baseline rewinds codex, bestFloor, and unlockedRelicIds; settlement monotonically restores all of them.
    const baseline = buildPreRunSettlementBaseline(
      midRunMeta,
      victoryState,
      preRunMeta.bestFloor,
      preRunMeta.unlockedRelicIds,
    );
    expect(baseline?.bestFloor).toBe(1);
    expect(baseline?.unlockedRelicIds).toEqual([]);
    expect(baseline?.codex.pactedSpeciesCount).toBe(3);

    const committed = commitSettledRunToStorage(
      baseline,
      victoryState,
      CONTENT_PACK,
      storage,
      fixedNow,
    );

    expect(committed.metaWrite).toEqual({ ok: true });
    expect(committed.meta.runsCompleted).toBe(1);
    expect(committed.meta.bestFloor).toBe(5);
    expect(committed.meta.unlockedRelicIds).toContain('relic_corrode_censer');
    expect(committed.meta.unlockedStarterIds).toContain('seal_stele');
    expect(committed.meta.unlockedDifficultyIds).toContain('abyssal');
    expect((committed.meta.lastRunUnlocks ?? []).map((u) => u.id)).toEqual([
      'starter_seal_stele',
      'difficulty_abyssal',
    ]);
    expect(committed.meta.lastRunSummary?.outcome).toBe('victory');
    expect(storage.getItem(RUN_STORAGE_KEY)).toBeNull();

    const reloaded = loadMetaSave(storage, { content: CONTENT_PACK });
    expect(reloaded.status).toBe('ok');
    if (reloaded.status === 'ok') {
      expect(reloaded.data.schemaVersion).toBe(META_SCHEMA_VERSION);
      expect(reloaded.data.lastRunUnlocks.map((u) => u.id)).toEqual([
        'starter_seal_stele',
        'difficulty_abyssal',
      ]);
      expect(reloaded.data.bestFloor).toBe(5);
      expect(reloaded.data.unlockedRelicIds).toContain('relic_corrode_censer');
    }
  });
});
