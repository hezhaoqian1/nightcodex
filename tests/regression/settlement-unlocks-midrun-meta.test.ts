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
  resolvePackUnlockRules,
  saveMetaProgress,
  saveRunState,
  settleRunToMeta,
  updateHubSelection,
  type MetaProgress,
  type MetaUnlockNotice,
  type RunPreRunBaseline,
  type StorageLike,
} from '../../src/save/storage';
import { buildPreRunSettlementBaseline } from '../../src/scenes/ExploreScene';
import {
  createRun,
  step,
  type BattleRow,
  type Direction,
  type EncounterNode,
  type RunState,
  type SkillDef,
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

const MAX_DYNAMIC_SEED_SCAN = 200;

function buildCandidateRunSeeds(limit = MAX_DYNAMIC_SEED_SCAN): readonly number[] {
  const preferred = [20261128, 42, 101, 7, 13, 19, 23];
  const seen = new Set<number>();
  const seeds: number[] = [];
  for (const seed of preferred) {
    if (seeds.length >= limit) break;
    if (!seen.has(seed)) {
      seen.add(seed);
      seeds.push(seed);
    }
  }
  for (let seed = 1; seeds.length < limit; seed += 1) {
    if (!seen.has(seed)) {
      seen.add(seed);
      seeds.push(seed);
    }
  }
  return seeds;
}

function findFirstStepToTargets(
  state: RunState,
  targets: ReadonlySet<string>,
  avoidHazards: boolean,
): Direction | null {
  const { width, height, tiles, playerPos, encounters, shrines, sanctuaries, vaults } =
    state.dungeon;
  const hazards = avoidHazards
    ? new Set<string>([
        ...encounters
          .filter((e) => !e.resolved && !targets.has(`${e.pos.x},${e.pos.y}`))
          .map((e) => `${e.pos.x},${e.pos.y}`),
        ...shrines.filter((s) => !s.claimed).map((s) => `${s.pos.x},${s.pos.y}`),
        ...(sanctuaries ?? []).filter((s) => !s.used).map((s) => `${s.pos.x},${s.pos.y}`),
        ...(vaults ?? []).filter((v) => !v.opened).map((v) => `${v.pos.x},${v.pos.y}`),
      ])
    : null;

  const visited = new Set<string>([`${playerPos.x},${playerPos.y}`]);
  const queue: Array<{ x: number; y: number; firstDir: Direction | null }> = [
    { x: playerPos.x, y: playerPos.y, firstDir: null },
  ];
  while (queue.length > 0) {
    const cur = queue.shift();
    if (cur === undefined) break;
    for (const d of DIRS) {
      const nx = cur.x + d.dx;
      const ny = cur.y + d.dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const key = `${nx},${ny}`;
      if (visited.has(key) || tiles[ny * width + nx] === 'wall') continue;
      const firstDir = cur.firstDir ?? d.dir;
      if (targets.has(key)) {
        return firstDir;
      }
      if (hazards !== null && hazards.has(key)) continue;
      visited.add(key);
      queue.push({ x: nx, y: ny, firstDir });
    }
  }
  return null;
}

function walkIntoMatchingEncounter(
  state: RunState,
  predicate: (enc: EncounterNode) => boolean,
): RunState | null {
  let current = state;
  for (let steps = 0; steps < 120 && current.phase === 'explore'; steps += 1) {
    const targets = new Set(
      current.dungeon.encounters
        .filter((e) => !e.resolved && predicate(e))
        .map((e) => `${e.pos.x},${e.pos.y}`),
    );
    if (targets.size === 0) {
      return null;
    }
    const chosenDir =
      findFirstStepToTargets(current, targets, true) ??
      findFirstStepToTargets(current, targets, false);
    if (chosenDir === null) {
      return null;
    }
    current = step(current, { type: 'move', dir: chosenDir }, CONTENT_PACK);
  }
  return current.phase === 'battle' && current.battle !== null ? current : null;
}

function selectChipSkillIndex(state: RunState, targetRow: BattleRow): number {
  const actor = state.party.members[state.party.activeIndex];
  if (actor === undefined || actor.skillIds.length === 0) {
    return 0;
  }
  const cooldowns = state.battle?.skillCooldowns ?? {};
  const candidates: Array<{ readonly index: number; readonly skill: SkillDef }> = [];

  for (let i = 0; i < actor.skillIds.length; i += 1) {
    const skillId = actor.skillIds[i];
    const skill = CONTENT_PACK.skills.find((sk) => sk.id === skillId);
    if (skill === undefined || skill.trigger !== 'active') continue;
    const { cost } = skill;
    const affordable =
      cost.type === 'none' ||
      (cost.type === 'charge' && actor.charge >= cost.amount) ||
      (cost.type === 'cooldown' && (cooldowns[`${actor.uid}:${skill.id}`] ?? 0) === 0);
    if (!affordable) continue;
    candidates.push({ index: i, skill });
  }

  const isEnemyTargeting = (skill: SkillDef): boolean =>
    skill.target === 'enemy_active' || skill.target === 'enemy_all';
  const isOffensive = (skill: SkillDef): boolean =>
    skill.effect === 'damage' ||
    skill.effect === 'strip_shield' ||
    skill.effect === 'apply_weakness' ||
    (skill.effects?.some((eff) => eff.kind === 'damage' || eff.kind === 'strip_shield') ?? false);

  return (
    candidates.find(
      (c) =>
        c.skill.cost.type === 'none' &&
        isEnemyTargeting(c.skill) &&
        isOffensive(c.skill) &&
        (c.skill.rowTarget === undefined || c.skill.rowTarget === targetRow),
    )?.index ??
    candidates.find(
      (c) => c.skill.cost.type === 'none' && isEnemyTargeting(c.skill) && isOffensive(c.skill),
    )?.index ??
    candidates.find((c) => isEnemyTargeting(c.skill) && isOffensive(c.skill))?.index ??
    candidates.find((c) => isEnemyTargeting(c.skill))?.index ??
    candidates[0]?.index ??
    0
  );
}

function walkToStairsAndDescend(state: RunState): RunState | null {
  let current = state;
  const stairsTargets = new Set<string>([
    `${current.dungeon.stairsPos.x},${current.dungeon.stairsPos.y}`,
  ]);
  for (let steps = 0; steps < 120 && current.phase === 'explore'; steps += 1) {
    if (
      current.dungeon.playerPos.x === current.dungeon.stairsPos.x &&
      current.dungeon.playerPos.y === current.dungeon.stairsPos.y
    ) {
      return step(current, { type: 'interact' }, CONTENT_PACK);
    }
    const chosenDir =
      findFirstStepToTargets(current, stairsTargets, true) ??
      findFirstStepToTargets(current, stairsTargets, false);
    if (chosenDir === null) {
      return null;
    }
    current = step(current, { type: 'move', dir: chosenDir }, CONTENT_PACK);
  }
  return null;
}

/**
 * Plays real exploration + battle turns (`move`, `use_skill`, `attempt_pact`, `flee`, `interact`)
 * until `targetNewPacts` distinct wild species have been genuinely bound through `step()`,
 * so `codex` and `stats.newlyPactedSpeciesIds` are populated exclusively by `src/sim`.
 */
function tryPactRealWildSpecies(initialState: RunState, targetNewPacts: number): RunState {
  let state = initialState;
  const fledEncounterIds = new Set<string>();
  for (
    let encAttempt = 0;
    encAttempt < 14 &&
    state.phase === 'explore' &&
    state.stats.newlyPactedSpeciesIds.length < targetNewPacts;
    encAttempt += 1
  ) {
    const battle =
      walkIntoMatchingEncounter(
        state,
        (e) =>
          !fledEncounterIds.has(e.id) &&
          e.tier === 'common' &&
          (state.codex.entries[e.speciesId]?.pactedCount ?? 0) === 0,
      ) ??
      walkIntoMatchingEncounter(
        state,
        (e) =>
          !fledEncounterIds.has(e.id) &&
          e.tier !== 'boss' &&
          (state.codex.entries[e.speciesId]?.pactedCount ?? 0) === 0,
      );
    if (battle === null) {
      if (state.dungeon.stairsUnlocked && state.floor < state.maxFloors) {
        const nextFloor = walkToStairsAndDescend(state);
        if (nextFloor !== null && nextFloor.phase === 'explore' && nextFloor.floor > state.floor) {
          state = nextFloor;
          fledEncounterIds.clear();
          continue;
        }
      }
      break;
    }

    const encounterId = battle.battle?.encounterId ?? '';
    const beforePacts = battle.stats.newlyPactedSpeciesIds.length;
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
        const skillIndex = selectChipSkillIndex(current, target.row);
        current = step(
          current,
          { type: 'use_skill', skillIndex, targetIndex: targetIdx },
          CONTENT_PACK,
        );
      } else {
        current = triedPact;
      }
    }

    if (current.phase === 'battle') {
      current = step(current, { type: 'flee' }, CONTENT_PACK);
    }
    if (current.stats.newlyPactedSpeciesIds.length === beforePacts && encounterId.length > 0) {
      fledEncounterIds.add(encounterId);
    }
    state = current;
  }

  return state;
}

function assertUnlockNoticesTransitioned(
  preMeta: MetaProgress,
  postMeta: MetaProgress,
  notices: readonly MetaUnlockNotice[],
): void {
  for (const notice of notices) {
    if (notice.kind === 'starter_species') {
      expect(notice.speciesId, `starter_species notice ${notice.id} must specify speciesId`).toBeDefined();
      expect(preMeta.unlockedStarterIds).not.toContain(notice.speciesId);
      expect(postMeta.unlockedStarterIds).toContain(notice.speciesId);
    } else if (notice.kind === 'starting_relic') {
      expect(notice.relicId, `starting_relic notice ${notice.id} must specify relicId`).toBeDefined();
      expect(preMeta.unlockedStartingRelicIds).not.toContain(notice.relicId);
      expect(postMeta.unlockedStartingRelicIds).toContain(notice.relicId);
    } else if (notice.kind === 'difficulty') {
      expect(notice.difficultyId, `difficulty notice ${notice.id} must specify difficultyId`).toBeDefined();
      expect(preMeta.unlockedDifficultyIds).not.toContain(notice.difficultyId);
      expect(postMeta.unlockedDifficultyIds).toContain(notice.difficultyId);
    }
  }
}

describe('Regression Guard #1: Mid-run meta persistence preserves lastRunUnlocks at settlement (fbaead2, 1035af1)', () => {
  it('emits newly crossed starter & relic unlocks after real wild pacts, mid-run mergeMetaFromRun, reload, and settlement, and clears active run slot', () => {
    const storage = new MemoryStorage();
    const fixedNow = (): number => 1796100100000;

    // 1. Start fresh default meta and dynamically scan up to 200 seeds (early exit on first match)
    //    to bind 3 distinct wild species through real exploration/battles (3 -> 6 bound).
    const defaultMeta = createDefaultMetaProgress(CONTENT_PACK);
    let preRunMeta: MetaProgress | null = null;
    let afterPacts: RunState | null = null;
    for (const seed of buildCandidateRunSeeds()) {
      const runStart = createRun(seed, buildHubRunLoadout(defaultMeta, CONTENT_PACK));
      const candidatePreMeta: MetaProgress = mergeMetaFromRun(defaultMeta, runStart, {
        authoritativeTotalSpecies: CONTENT_PACK.species.length,
        content: CONTENT_PACK,
      });
      const candidatePacted = tryPactRealWildSpecies(runStart, 3);
      if (
        candidatePacted.phase === 'explore' &&
        candidatePacted.stats.newlyPactedSpeciesIds.length === 3
      ) {
        preRunMeta = candidatePreMeta;
        afterPacts = candidatePacted;
        break;
      }
    }
    expect(preRunMeta, 'should initialize pre-run meta on a candidate seed').not.toBeNull();
    expect(afterPacts, 'should bind 3 real wild species on a candidate seed').not.toBeNull();
    if (preRunMeta === null || afterPacts === null) {
      return;
    }

    const initialBoundCount = preRunMeta.codex.pactedSpeciesCount;
    expect(initialBoundCount).toBe(3);
    expect(saveMetaProgress(preRunMeta, storage, fixedNow, { content: CONTENT_PACK })).toEqual({
      ok: true,
    });

    // 2. Verify 3 genuine, distinct, previously unbound wild species were bound through `step()`.
    expect(afterPacts.codex.pactedSpeciesCount).toBe(initialBoundCount + 3);
    expect(afterPacts.stats.pactsSucceeded).toBe(3);
    expect(afterPacts.stats.newlyPactedSpeciesIds).toHaveLength(3);
    expect(new Set(afterPacts.stats.newlyPactedSpeciesIds).size).toBe(3);
    for (const speciesId of afterPacts.stats.newlyPactedSpeciesIds) {
      expect(preRunMeta.codex.entries[speciesId]?.pactedCount ?? 0).toBe(0);
      expect(afterPacts.codex.entries[speciesId]?.pactedCount ?? 0).toBeGreaterThanOrEqual(1);
    }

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
    expect(reloadedMetaRes.data.codex.pactedSpeciesCount).toBe(initialBoundCount + 3);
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

    // Authoritative expected unlock list computed dynamically against clean uncontaminated `preRunMeta`.
    const expectedFromClean = settleRunToMeta(preRunMeta, terminalState, CONTENT_PACK);
    const expectedUnlocks = expectedFromClean.lastRunUnlocks ?? [];
    expect(expectedUnlocks.length).toBeGreaterThanOrEqual(2);
    expect(
      expectedUnlocks.some((u) => u.kind === 'starter_species' && typeof u.speciesId === 'string'),
    ).toBe(true);
    expect(
      expectedUnlocks.some((u) => u.kind === 'starting_relic' && typeof u.relicId === 'string'),
    ).toBe(true);

    // Control proof: settling directly against already-mutated mid-run meta WOULD swallow all unlocks.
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
    expect(baseline?.codex.pactedSpeciesCount).toBe(initialBoundCount);

    const committed = commitSettledRunToStorage(
      baseline,
      terminalState,
      CONTENT_PACK,
      storage,
      fixedNow,
    );

    expect(committed.metaWrite).toEqual({ ok: true });
    expect(committed.meta.lastRunUnlocks).toEqual(expectedUnlocks);
    assertUnlockNoticesTransitioned(preRunMeta, committed.meta, expectedUnlocks);
    expect(committed.meta.codex.pactedSpeciesCount).toBe(initialBoundCount + 3);

    // Saved meta slot must reload cleanly as valid v2 with intact lastRunUnlocks.
    const postSettleMeta = loadMetaSave(storage, { content: CONTENT_PACK });
    expect(postSettleMeta.status).toBe('ok');
    if (postSettleMeta.status !== 'ok') {
      return;
    }
    expect(postSettleMeta.data.schemaVersion).toBe(META_SCHEMA_VERSION);
    expect(postSettleMeta.data.lastRunUnlocks).toEqual(expectedUnlocks);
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

  it('persists RunPreRunBaseline across saveRunState -> loadRunSave F5 reload and emits the next codex_bound_count starting-relic unlock on Run 2 when an unbound starter binds via createRun (1035af1)', () => {
    const fixedNow = (): number => 1796100200000;

    // Dynamically discover the lowest codex_bound_count starting_relic rule and derive exact before/after thresholds!
    const unlockRules = resolvePackUnlockRules(CONTENT_PACK);
    const targetRelicRule = unlockRules
      .filter(
        (r) =>
          r.reward.kind === 'starting_relic' &&
          r.condition.kind === 'codex_bound_count' &&
          r.condition.count >= 4,
      )
      .sort((a, b) =>
        a.condition.kind === 'codex_bound_count' && b.condition.kind === 'codex_bound_count'
          ? a.condition.count - b.condition.count
          : 0,
      )[0];
    expect(targetRelicRule).toBeDefined();
    if (
      targetRelicRule === undefined ||
      targetRelicRule.reward.kind !== 'starting_relic' ||
      targetRelicRule.condition.kind !== 'codex_bound_count'
    ) {
      return;
    }
    const targetBoundThreshold = targetRelicRule.condition.count;
    const preRun2BoundTarget = targetBoundThreshold - 1;
    const targetRelicId = targetRelicRule.reward.relicId;
    const targetRuleId = targetRelicRule.id;
    const targetRuleTitle = targetRelicRule.title;

    // 1. Complete Run 1 reaching `preRun2BoundTarget` bound species using dynamic seed scan
    //    and dynamically pick ANY unlocked starter still unbound in codex.
    let storage: MemoryStorage | null = null;
    let run1Meta: MetaProgress | null = null;
    let unboundStarterId: string | undefined;

    for (const seed of buildCandidateRunSeeds()) {
      const candidateStorage = new MemoryStorage();
      const defaultMeta = createDefaultMetaProgress(CONTENT_PACK);
      const run1Start = createRun(seed, buildHubRunLoadout(defaultMeta, CONTENT_PACK));
      const wildPactsNeeded = Math.max(1, preRun2BoundTarget - run1Start.codex.pactedSpeciesCount);
      const run1Pacted = tryPactRealWildSpecies(run1Start, wildPactsNeeded);
      if (
        run1Pacted.phase !== 'explore' ||
        run1Pacted.stats.newlyPactedSpeciesIds.length !== wildPactsNeeded
      ) {
        continue;
      }
      const run1Terminal: RunState = {
        ...run1Pacted,
        phase: 'gameover',
        stats: { ...run1Pacted.stats, deathFloor: run1Pacted.floor, deathCause: 'party_defeated' },
      };
      const expectedRun1Unlocks =
        settleRunToMeta(defaultMeta, run1Terminal, CONTENT_PACK).lastRunUnlocks ?? [];
      const run1Commit = commitSettledRunToStorage(
        defaultMeta,
        run1Terminal,
        CONTENT_PACK,
        candidateStorage,
        fixedNow,
      );
      if (!run1Commit.metaWrite.ok) {
        continue;
      }
      const candidateUnbound = (run1Commit.meta.unlockedStarterIds ?? []).find(
        (id) => (run1Commit.meta.codex.entries[id]?.pactedCount ?? 0) === 0,
      );
      if (candidateUnbound !== undefined) {
        expect(run1Commit.meta.codex.pactedSpeciesCount).toBe(preRun2BoundTarget);
        expect(run1Commit.meta.lastRunUnlocks).toEqual(expectedRun1Unlocks);
        expect(
          expectedRun1Unlocks.some(
            (u) => u.kind === 'starter_species' && u.speciesId === candidateUnbound,
          ),
        ).toBe(true);
        storage = candidateStorage;
        run1Meta = run1Commit.meta;
        unboundStarterId = candidateUnbound;
        break;
      }
    }

    expect(storage, 'dynamic seed scan should settle Run 1 cleanly').not.toBeNull();
    expect(
      run1Meta,
      `dynamic seed scan should produce Run 1 meta with ${preRun2BoundTarget} bound species`,
    ).not.toBeNull();
    expect(
      unboundStarterId,
      'dynamic seed scan should unlock at least one starter that is still unbound in codex',
    ).toBeDefined();
    if (storage === null || run1Meta === null || unboundStarterId === undefined) {
      return;
    }

    // 2. Hub selection for Run 2 picks the newly unlocked unbound starter + 2 already-bound starters.
    const boundCompanions = (run1Meta.selectedStarterIds ?? [])
      .filter(
        (id) => id !== unboundStarterId && (run1Meta.codex.entries[id]?.pactedCount ?? 0) > 0,
      )
      .slice(0, 2);
    expect(boundCompanions).toHaveLength(2);

    const selectedRes = updateHubSelection(
      run1Meta,
      { starterIds: [unboundStarterId, ...boundCompanions] },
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
    expect(preRun2UnboundStarterIds).toEqual([unboundStarterId]);

    const preRunBaseline: RunPreRunBaseline = {
      bestFloor: preRun2Meta.bestFloor,
      unlockedRelicIds: [...preRun2Meta.unlockedRelicIds],
      unboundStarterIds: [...preRun2UnboundStarterIds],
    };

    // 3. Embark Run 2: `createRun` binds the unbound starter (`preRun2BoundTarget -> targetBoundThreshold`)
    //    without adding it to `newlyPactedSpeciesIds`.
    const run2Start = createRun(101, buildHubRunLoadout(preRun2Meta, CONTENT_PACK));
    expect(run2Start.codex.pactedSpeciesCount).toBe(targetBoundThreshold);
    expect(run2Start.codex.entries[unboundStarterId]?.pactedCount).toBe(1);
    expect(run2Start.stats.newlyPactedSpeciesIds).toEqual([]);

    // Mid-run crash-resilient save writes the updated codex into meta AND persists `preRunBaseline`
    // alongside the active run save (`saveRunState(state, storage, fixedNow, { preRunBaseline })`).
    const midRun2Meta = mergeMetaFromRun(preRun2Meta, run2Start, {
      authoritativeTotalSpecies: CONTENT_PACK.species.length,
      content: CONTENT_PACK,
    });
    expect(saveMetaProgress(midRun2Meta, storage, fixedNow, { content: CONTENT_PACK })).toEqual({
      ok: true,
    });
    expect(saveRunState(run2Start, storage, fixedNow, { preRunBaseline })).toEqual({ ok: true });
    expect(midRun2Meta.codex.pactedSpeciesCount).toBe(targetBoundThreshold);

    // 4. Simulate a real mid-run F5 reload: restore BOTH meta and run save (including `preRunBaseline`)
    //    strictly from `storage` without relying on any pre-reload in-memory fields.
    const reloadedRun2MetaRes = loadMetaSave(storage, { content: CONTENT_PACK });
    const reloadedRun2SaveRes = loadRunSave(storage);
    expect(reloadedRun2MetaRes.status).toBe('ok');
    expect(reloadedRun2SaveRes.status).toBe('ok');
    if (reloadedRun2MetaRes.status !== 'ok' || reloadedRun2SaveRes.status !== 'ok') {
      return;
    }
    expect(reloadedRun2SaveRes.data.preRunBaseline).toEqual(preRunBaseline);
    const restoredBaseline = reloadedRun2SaveRes.data.preRunBaseline;
    expect(restoredBaseline).toBeDefined();
    if (restoredBaseline === undefined) {
      return;
    }

    // 5. Run 2 ends in gameover after F5 reload with zero wild pacts.
    const run2Terminal: RunState = {
      ...reloadedRun2SaveRes.data.state,
      phase: 'gameover',
      stats: { ...reloadedRun2SaveRes.data.state.stats, deathFloor: 1, deathCause: 'party_defeated' },
    };

    // Authoritative expected unlock list computed dynamically against clean `preRun2Meta`.
    const expectedRun2FromClean = settleRunToMeta(preRun2Meta, run2Terminal, CONTENT_PACK);
    const expectedRun2Unlocks = expectedRun2FromClean.lastRunUnlocks ?? [];
    expect(expectedRun2Unlocks.length).toBeGreaterThanOrEqual(1);
    expect(
      expectedRun2Unlocks.some((u) => u.kind === 'starting_relic' && typeof u.relicId === 'string'),
    ).toBe(true);
    expect(
      expectedRun2Unlocks.some(
        (u) =>
          u.id === targetRuleId &&
          u.kind === 'starting_relic' &&
          u.relicId === targetRelicId &&
          u.title === targetRuleTitle,
      ),
    ).toBe(true);

    // Control proof: WITHOUT persisted `preRunBaseline.unboundStarterIds` (pre-1035af1 F5 reload behavior),
    // a legacy save omits `preRunBaseline`, the unbound starter is not rewound, and the unlock is swallowed!
    const legacyStorage = new MemoryStorage();
    expect(saveRunState(run2Start, legacyStorage, fixedNow)).toEqual({ ok: true });
    const legacyLoadRes = loadRunSave(legacyStorage);
    expect(legacyLoadRes.status).toBe('ok');
    if (legacyLoadRes.status === 'ok') {
      expect(legacyLoadRes.data.preRunBaseline).toBeUndefined();
    }
    const baselineWithoutPersisted = buildPreRunSettlementBaseline(
      reloadedRun2MetaRes.data,
      run2Terminal,
      reloadedRun2MetaRes.data.bestFloor,
      [...reloadedRun2MetaRes.data.unlockedRelicIds],
      [],
    );
    expect(
      settleRunToMeta(baselineWithoutPersisted, run2Terminal, CONTENT_PACK).lastRunUnlocks,
    ).toEqual([]);

    // Fixed 1035af1 F5 path: feed `loadRunSave(storage).data.preRunBaseline` directly into
    // `buildPreRunSettlementBaseline` (mirroring ExploreScene resume + settlement).
    const run2Baseline = buildPreRunSettlementBaseline(
      reloadedRun2MetaRes.data,
      run2Terminal,
      restoredBaseline.bestFloor,
      restoredBaseline.unlockedRelicIds,
      restoredBaseline.unboundStarterIds,
    );
    expect(run2Baseline?.codex.pactedSpeciesCount).toBe(preRun2BoundTarget);

    const run2Commit = commitSettledRunToStorage(
      run2Baseline,
      run2Terminal,
      CONTENT_PACK,
      storage,
      fixedNow,
    );

    expect(run2Commit.metaWrite).toEqual({ ok: true });
    expect(run2Commit.meta.lastRunUnlocks).toEqual(expectedRun2Unlocks);
    expect(
      run2Commit.meta.lastRunUnlocks?.some(
        (u) =>
          u.id === targetRuleId &&
          u.kind === 'starting_relic' &&
          u.relicId === targetRelicId &&
          u.title === targetRuleTitle,
      ),
    ).toBe(true);
    expect(run2Commit.meta.lastRunSummary?.codexBoundBefore).toBe(preRun2BoundTarget);
    assertUnlockNoticesTransitioned(preRun2Meta, run2Commit.meta, expectedRun2Unlocks);

    const loadedRun2Meta = loadMetaSave(storage, { content: CONTENT_PACK });
    expect(loadedRun2Meta.status).toBe('ok');
    if (loadedRun2Meta.status === 'ok') {
      expect(loadedRun2Meta.data.schemaVersion).toBe(META_SCHEMA_VERSION);
      expect(loadedRun2Meta.data.lastRunUnlocks).toEqual(expectedRun2Unlocks);
      expect(loadedRun2Meta.data.lastRunSummary?.codexBoundBefore).toBe(preRun2BoundTarget);
      expect(loadedRun2Meta.data.codex.pactedSpeciesCount).toBe(targetBoundThreshold);
    }
    expect(storage.getItem(RUN_STORAGE_KEY)).toBeNull();
    expect(loadRunSave(storage)).toEqual({ status: 'empty', reason: 'not_found' });
  });

  it('preserves both mid-run species unlocks and victory difficulty unlock (abyssal) while rewinding bestFloor/relics cleanly across F5 reload', () => {
    const storage = new MemoryStorage();
    const fixedNow = (): number => 1796100250000;

    const defaultMeta = createDefaultMetaProgress(CONTENT_PACK);
    let preRunMeta: MetaProgress | null = null;
    let afterTwoPacts: RunState | null = null;
    for (const seed of buildCandidateRunSeeds()) {
      const runStart = createRun(seed, buildHubRunLoadout(defaultMeta, CONTENT_PACK));
      const candidatePreMeta = mergeMetaFromRun(defaultMeta, runStart, {
        authoritativeTotalSpecies: CONTENT_PACK.species.length,
        content: CONTENT_PACK,
      });
      const candidatePacted = tryPactRealWildSpecies(runStart, 2);
      if (
        candidatePacted.phase === 'explore' &&
        candidatePacted.stats.newlyPactedSpeciesIds.length === 2
      ) {
        preRunMeta = candidatePreMeta;
        afterTwoPacts = candidatePacted;
        break;
      }
    }
    expect(preRunMeta, 'dynamic seed scan should initialize pre-run meta').not.toBeNull();
    expect(afterTwoPacts, 'dynamic seed scan should bind 2 real wild species').not.toBeNull();
    if (preRunMeta === null || afterTwoPacts === null) {
      return;
    }

    expect(preRunMeta.bestFloor).toBe(1);
    expect(preRunMeta.unlockedRelicIds).toEqual([]);
    expect(preRunMeta.unlockedDifficultyIds).toEqual(['standard']);

    const sampleRelicId = CONTENT_PACK.relics[0]?.id;
    expect(sampleRelicId).toBeDefined();
    if (sampleRelicId === undefined) {
      return;
    }

    const preRunBaseline: RunPreRunBaseline = {
      bestFloor: preRunMeta.bestFloor,
      unlockedRelicIds: [...preRunMeta.unlockedRelicIds],
      unboundStarterIds: [],
    };

    // Mid-run: pact 2 real wild species (3 -> 5, crossing species-milestone unlock(s)),
    // collect a relic, reach Floor 5, and eagerly persist mid-run meta + active run with preRunBaseline.
    const floor5Active: RunState = {
      ...afterTwoPacts,
      floor: 5,
      dungeon: {
        ...afterTwoPacts.dungeon,
        floorIndex: 5,
      },
      relics: [
        {
          id: sampleRelicId,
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
    expect(midRunMeta.unlockedRelicIds).toContain(sampleRelicId);
    expect(saveMetaProgress(midRunMeta, storage, fixedNow, { content: CONTENT_PACK })).toEqual({
      ok: true,
    });
    expect(saveRunState(floor5Active, storage, fixedNow, { preRunBaseline })).toEqual({ ok: true });
    const reloadedMidRunMeta = loadMetaSave(storage, { content: CONTENT_PACK });
    const reloadedFloor5Save = loadRunSave(storage);
    expect(reloadedMidRunMeta.status).toBe('ok');
    expect(reloadedFloor5Save.status).toBe('ok');
    if (reloadedMidRunMeta.status !== 'ok' || reloadedFloor5Save.status !== 'ok') {
      return;
    }
    expect(reloadedFloor5Save.data.preRunBaseline).toEqual(preRunBaseline);
    const restoredPreRun = reloadedFloor5Save.data.preRunBaseline;
    expect(restoredPreRun).toBeDefined();
    if (restoredPreRun === undefined) {
      return;
    }

    const victoryState: RunState = {
      ...reloadedFloor5Save.data.state,
      phase: 'victory',
    };

    // Authoritative expected unlock list computed dynamically against clean `preRunMeta`.
    const expectedFromClean = settleRunToMeta(preRunMeta, victoryState, CONTENT_PACK);
    const expectedUnlocks = expectedFromClean.lastRunUnlocks ?? [];
    expect(expectedUnlocks.some((u) => u.id === 'difficulty_abyssal')).toBe(true);
    expect(
      expectedUnlocks.some((u) => u.kind === 'starter_species' || u.kind === 'starting_relic'),
    ).toBe(true);

    // Control proof: naive settlement without baseline emits ONLY `difficulty_abyssal` and swallows species unlocks!
    const naiveVictory = settleRunToMeta(reloadedMidRunMeta.data, victoryState, CONTENT_PACK);
    expect((naiveVictory.lastRunUnlocks ?? []).map((u) => u.id)).toEqual(['difficulty_abyssal']);

    // Fixed path: restored F5 preRunBaseline rewinds codex, bestFloor, and unlockedRelicIds;
    // settlement monotonically restores all of them.
    const baseline = buildPreRunSettlementBaseline(
      reloadedMidRunMeta.data,
      victoryState,
      restoredPreRun.bestFloor,
      restoredPreRun.unlockedRelicIds,
      restoredPreRun.unboundStarterIds,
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
    expect(committed.meta.unlockedRelicIds).toContain(sampleRelicId);
    expect(committed.meta.unlockedDifficultyIds).toContain('abyssal');
    expect(committed.meta.lastRunUnlocks).toEqual(expectedUnlocks);
    assertUnlockNoticesTransitioned(preRunMeta, committed.meta, expectedUnlocks);
    expect(committed.meta.lastRunSummary?.outcome).toBe('victory');
    expect(storage.getItem(RUN_STORAGE_KEY)).toBeNull();

    const reloaded = loadMetaSave(storage, { content: CONTENT_PACK });
    expect(reloaded.status).toBe('ok');
    if (reloaded.status === 'ok') {
      expect(reloaded.data.schemaVersion).toBe(META_SCHEMA_VERSION);
      expect(reloaded.data.lastRunUnlocks).toEqual(expectedUnlocks);
      expect(reloaded.data.bestFloor).toBe(5);
      expect(reloaded.data.unlockedRelicIds).toContain(sampleRelicId);
    }
  });
});
