import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildContentPack, CONTENT_PACK } from '../src/data/content-pack';
import { CODEX_DATASET, type CodexDataset, type EncounterDef, type SkillDef, type SpeciesDef } from '../src/data/index';
import { createRun, step, type BattleState, type RunState } from '../src/sim/index';
import {
  parseCliArgs as parseBossBenchCliArgs,
  runBossBenchmark,
  summarizeBossBenchRows,
  type BenchProfileId,
  type BossBenchOptions,
  type BossBenchRow,
  type BossCaseId,
} from '../tools/balance/boss-bench';
import {
  createSeedRange as createLiveSeedRange,
  findUnknownLiveBenchFlags,
  parseLiveBenchCliArgs,
  resolveBenchAttackerModifiers,
  runLiveEngineBench,
  simulateLiveRun,
} from '../tools/balance/live-sim-bench';
import {
  findUnknownFlags,
  parseParityCliArgs,
  projectRealBattleFrame,
  runLegacyVsRealParitySuite,
  verifyLiveBenchLockstep,
} from '../tools/balance/parity-check';
import {
  createBatchSimulationAccumulator,
  createSeedRange as createSimSeedRange,
  formatSimHelp,
  parseSimCliArgs,
  runBatchSimulation,
  runStandaloneBattleTrace,
  simulateRun,
  usesCanonicalIndexedTables,
  type CanonicalBattleFrame,
  type LockstepBattleAction,
} from '../tools/balance/sim';

const WORKSPACE_ROOT = process.cwd();

interface CliRunResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function runToolCli(scriptRelPath: string, args: readonly string[]): CliRunResult {
  const proc = spawnSync(
    process.execPath,
    ['--import', './tools/balance/ts-loader.mjs', resolve(WORKSPACE_ROOT, scriptRelPath), ...args],
    {
      cwd: WORKSPACE_ROOT,
      encoding: 'utf8',
      timeout: 20_000,
    },
  );
  if (proc.error !== undefined) {
    throw proc.error;
  }
  return {
    status: proc.status,
    stdout: proc.stdout ?? '',
    stderr: proc.stderr ?? '',
  };
}

function makePrototypeKeyDataset(): CodexDataset {
  const mkSkill = (id: string, name: string): SkillDef => ({
    id,
    name,
    clan: 'ember',
    element: 'fire',
    trigger: 'active',
    target: 'enemy_single',
    cost: { type: 'none' },
    chargeGain: 1,
    effects: [{ kind: 'damage', power: 18 }],
    tags: [],
    description: `Synthetic prototype-key test skill ${id}`,
  });

  const mkSpecies = (id: string, name: string, skillId: string): SpeciesDef => ({
    id,
    name,
    clan: 'ember',
    element: 'fire',
    rarity: 'common',
    role: 'striker',
    preferredRow: 'front',
    stats: { hp: 90, atk: 24, def: 10, spd: 12 },
    baseHostility: 10,
    baseBondRate: 0.1,
    skillIds: [skillId, skillId, skillId],
    weaknessNote: 'Test weakness',
    weaknessTags: [],
    lore: `Synthetic prototype-key species ${id}`,
  });

  const enemySpecies: SpeciesDef = {
    id: 'proto_dummy_enemy',
    name: 'Dummy',
    clan: 'corrode',
    element: 'wood',
    rarity: 'common',
    role: 'striker',
    preferredRow: 'front',
    stats: { hp: 30, atk: 6, def: 4, spd: 5 },
    baseHostility: 50,
    baseBondRate: 0.05,
    skillIds: ['proto_dummy_hit', 'proto_dummy_hit', 'proto_dummy_hit'],
    weaknessNote: 'Test enemy weakness',
    weaknessTags: [],
    lore: 'Synthetic test enemy',
  };

  return {
    species: [
      mkSpecies('toString', 'ToStringBeast', 'toString'),
      mkSpecies('valueOf', 'ValueOfBeast', 'valueOf'),
      mkSpecies('constructor', 'ConstructorBeast', 'constructor'),
      enemySpecies,
    ],
    skills: [
      mkSkill('toString', 'ToStringStrike'),
      mkSkill('valueOf', 'ValueOfStrike'),
      mkSkill('constructor', 'ConstructorStrike'),
      mkSkill('proto_dummy_hit', 'DummyHit'),
    ],
    relics: [],
    affixes: [],
    encounters: [
      {
        id: 'enc_proto_f1',
        name: 'Proto Encounter',
        floorMin: 1,
        floorMax: 1,
        kind: 'normal',
        weight: 10,
        allowEvade: false,
        rewardRelicChoices: 0,
        enemies: [{ speciesId: 'proto_dummy_enemy', row: 'front', levelScale: 1 }],
      },
    ],
  };
}

describe('Balance tools hardening & performance guards', { timeout: 30_000 }, () => {
  describe('tools/balance/sim.ts boundary guards', () => {
    it('rejects invalid startSeed and count in createSeedRange with RangeError', () => {
      expect(createSimSeedRange(10001, 0)).toEqual([]);
      expect(createSimSeedRange(-2, 3)).toEqual([-2, -1, 0]);

      for (const badStart of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1.5]) {
        expect(() => createSimSeedRange(badStart, 5)).toThrow(RangeError);
      }
      for (const badCount of [
        -1,
        -100,
        1.5,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
        1_000_001,
      ]) {
        expect(() => createSimSeedRange(10001, badCount)).toThrow(RangeError);
      }
      expect(() => createSimSeedRange(Number.MAX_SAFE_INTEGER, 2)).toThrow(RangeError);
    });

    it('rejects invalid maxFloor and codexCompletionBonus in simulateRun and runBatchSimulation with RangeError', () => {
      for (const badFloor of [0, -1, 0.5, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 101, 1e9]) {
        expect(() => simulateRun(CODEX_DATASET, 10001, { maxFloor: badFloor })).toThrow(RangeError);
        expect(() => runBatchSimulation(CODEX_DATASET, [], { maxFloor: badFloor })).toThrow(
          RangeError,
        );
      }

      for (const badBonus of [
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
        -0.01,
        -1,
        10.01,
        1e307,
      ]) {
        expect(() =>
          simulateRun(CODEX_DATASET, 10001, { maxFloor: 1, codexCompletionBonus: badBonus }),
        ).toThrow(RangeError);
        expect(() =>
          runBatchSimulation(CODEX_DATASET, [], { maxFloor: 1, codexCompletionBonus: badBonus }),
        ).toThrow(RangeError);
      }

      // Valid boundaries remain accepted
      const valid = simulateRun(CODEX_DATASET, 10001, { maxFloor: 1, codexCompletionBonus: 0.05 });
      expect(valid.maxFloor).toBe(1);
      expect(valid.battles.length).toBeGreaterThan(0);
      const validUpper = simulateRun(CODEX_DATASET, 10001, { maxFloor: 1, codexCompletionBonus: 10 });
      expect(validUpper.maxFloor).toBe(1);
      expect(Number.isFinite(validUpper.totalTurns)).toBe(true);
    });
  });

  describe('tools/balance/sim.ts prototype-key safety', () => {
    it('uses null-prototype counters and safe reads when species/skill IDs collide with Object.prototype', () => {
      const protoDataset = makePrototypeKeyDataset();
      const starters = ['toString', 'valueOf', 'constructor'] as const;

      const run = simulateRun(protoDataset, 10001, {
        maxFloor: 1,
        startingSpeciesIds: starters,
      });

      expect(Object.getPrototypeOf(run.speciesDamageDealt)).toBeNull();
      expect(Object.getPrototypeOf(run.speciesActiveTurns)).toBeNull();
      expect(Object.getPrototypeOf(run.skillUseCount)).toBeNull();
      expect(Object.getPrototypeOf(run.skillDamageDealt)).toBeNull();

      expect(typeof run.speciesDamageDealt['toString']).toBe('number');
      expect(Number.isFinite(run.speciesDamageDealt['toString'])).toBe(true);
      expect(run.speciesDamageDealt['toString']).toBeGreaterThan(0);

      expect(typeof run.speciesActiveTurns['toString']).toBe('number');
      expect(run.speciesActiveTurns['toString']).toBeGreaterThan(0);

      expect(typeof run.skillUseCount['toString']).toBe('number');
      expect(run.skillUseCount['toString']).toBeGreaterThan(0);

      expect(typeof run.skillDamageDealt['toString']).toBe('number');
      expect(run.skillDamageDealt['toString']).toBeGreaterThan(0);

      const batch = runBatchSimulation(protoDataset, [10001, 10002], {
        maxFloor: 1,
        startingSpeciesIds: starters,
      });
      const toStringRow = batch.speciesStats.find((s) => s.id === 'toString');
      const constructorRow = batch.speciesStats.find((s) => s.id === 'constructor');
      expect(toStringRow).toBeDefined();
      expect(Number.isFinite(toStringRow?.avgDamageDealt)).toBe(true);
      expect(Number.isFinite(toStringRow?.avgOnFieldTurns)).toBe(true);
      expect(toStringRow?.onFieldRuns).toBe(2);
      // Benched species with 0 active turns must NOT treat Object.prototype.constructor as truthy/numeric
      expect(constructorRow).toBeDefined();
      expect(constructorRow?.onFieldRuns).toBe(0);
      expect(constructorRow?.avgOnFieldTurns).toBe(0);
    });
  });

  describe('tools/balance/sim.ts canonical DatasetIndex cache & draft equivalence', () => {
    const cloneFreshIndexedDataset = (): CodexDataset => ({
      ...CODEX_DATASET,
      species: [...CODEX_DATASET.species],
      skills: [...CODEX_DATASET.skills],
      relics: [...CODEX_DATASET.relics],
      encounters: [...CODEX_DATASET.encounters],
    });

    it('produces bit-identical results across cached dataset reuse, fresh clones, and varied maxFloor values', () => {
      const seeds = createSimSeedRange(10001, 25);
      const freshCloneA = cloneFreshIndexedDataset();
      const freshCloneB = cloneFreshIndexedDataset();
      expect(usesCanonicalIndexedTables(CODEX_DATASET)).toBe(true);
      expect(usesCanonicalIndexedTables(freshCloneA)).toBe(false);
      expect(usesCanonicalIndexedTables(freshCloneB)).toBe(false);

      const reportCached1 = runBatchSimulation(CODEX_DATASET, seeds);
      const reportCached2 = runBatchSimulation(CODEX_DATASET, seeds);
      const reportFreshA = runBatchSimulation(freshCloneA, seeds);

      expect(reportCached1.resultHash).toBe(reportCached2.resultHash);
      expect(reportCached1.resultHash).toBe(reportFreshA.resultHash);
      expect(reportCached1).toEqual(reportFreshA);

      // Vary maxFloor on same cached dataset object (below and above datasetMaxFloor)
      const f3Cached = simulateRun(CODEX_DATASET, 10001, { maxFloor: 3 });
      const f3Fresh = simulateRun(freshCloneB, 10001, { maxFloor: 3 });
      expect(f3Cached.runHash).toBe(f3Fresh.runHash);

      const f7Cached = simulateRun(CODEX_DATASET, 10001, { maxFloor: 7 });
      const f7Fresh = simulateRun(cloneFreshIndexedDataset(), 10001, { maxFloor: 7 });
      expect(f7Cached.runHash).toBe(f7Fresh.runHash);

      // Explicit startingSpeciesIds draft matches & rejects unknown species
      const explicitA = simulateRun(CODEX_DATASET, 10001, {
        maxFloor: 2,
        startingSpeciesIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
      });
      const explicitB = simulateRun(cloneFreshIndexedDataset(), 10001, {
        maxFloor: 2,
        startingSpeciesIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
      });
      expect(explicitA.runHash).toBe(explicitB.runHash);
      expect(() =>
        simulateRun(CODEX_DATASET, 10001, {
          maxFloor: 1,
          startingSpeciesIds: ['echo_eave', 'unknown_species', 'ember_candle'],
        }),
      ).toThrow(/Unknown starting species ID/);
    });

    it('builds floor encounter buckets lazily (no DoS/OOM on huge floorMax) and guards unbounded default effectiveMaxFloor (P1-1)', () => {
      const firstEnc = CODEX_DATASET.encounters[0]!;
      const makeHugeFloorDataset = (hugeFloorMax: number): CodexDataset => ({
        ...CODEX_DATASET,
        encounters: [
          ...CODEX_DATASET.encounters,
          {
            ...firstEnc,
            id: `enc_huge_${String(hugeFloorMax)}`,
            floorMin: 1,
            floorMax: hugeFloorMax,
          },
        ],
      });

      // Medium-large floorMax first so eager prebuild fails <500ms cleanly without OOMing worker
      const mediumHugeDs = makeHugeFloorDataset(500_000);
      const t0 = performance.now();
      const medRun = simulateRun(mediumHugeDs, 10001, { maxFloor: 1 });
      const medTrace = runStandaloneBattleTrace(mediumHugeDs, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['ember_candle', 'corrode_moss'],
        enemySpeciesId: 'corrode_moss',
        mode: 'normalized_entry',
        actions: [{ type: 'use_skill', skillIndex: 0 }],
      });
      const elapsedMed = performance.now() - t0;
      expect(medRun.maxFloor).toBe(1);
      expect(medTrace.frames.length).toBeGreaterThan(0);
      expect(elapsedMed).toBeLessThan(500);

      // Truly huge / infinite floorMax must also run instantaneously with explicit maxFloor / trace
      for (const hugeMax of [1e9, Number.POSITIVE_INFINITY]) {
        const hugeDs = makeHugeFloorDataset(hugeMax);
        const start = performance.now();
        const run = simulateRun(hugeDs, 10001, { maxFloor: 1 });
        const trace = runStandaloneBattleTrace(hugeDs, {
          seed: 10001,
          floor: 1,
          starterSpeciesIds: ['ember_candle', 'corrode_moss'],
          enemySpeciesId: 'corrode_moss',
          mode: 'normalized_entry',
          actions: [{ type: 'use_skill', skillIndex: 0 }],
        });
        expect(performance.now() - start).toBeLessThan(500);
        expect(run.maxFloor).toBe(1);
        expect(trace.frames.length).toBeGreaterThan(0);

        // Omitting maxFloor must reject unbounded datasetMaxFloor with RangeError
        expect(() => simulateRun(hugeDs, 10001)).toThrow(RangeError);
        expect(() => runBatchSimulation(hugeDs, [])).toThrow(RangeError);
      }
    });

    it('invalidates WeakMap dataset cache when species or encounters arrays are mutated or replaced in place (P2-1)', () => {
      const base = makePrototypeKeyDataset();
      const mutableSpecies: SpeciesDef[] = [...base.species];
      const mutableEncounters: EncounterDef[] = [...base.encounters];
      const mutableDs: {
        species: SpeciesDef[];
        skills: readonly SkillDef[];
        relics: CodexDataset['relics'];
        affixes: CodexDataset['affixes'];
        encounters: EncounterDef[];
      } = {
        species: mutableSpecies,
        skills: base.skills,
        relics: base.relics,
        affixes: base.affixes,
        encounters: mutableEncounters,
      };

      // First run populates WeakMap cache for mutableDs
      const firstRun = simulateRun(mutableDs, 10001, {
        maxFloor: 1,
        startingSpeciesIds: ['toString', 'valueOf', 'constructor'],
      });
      expect(firstRun.battles[0]?.encounterId).toBe('enc_proto_f1');

      // 1. In-place push to species must be visible on next run (not rejected as unknown by stale speciesMap)
      const addedSpecies: SpeciesDef = {
        ...base.species[0]!,
        id: 'mutated_added_species',
        name: 'MutatedAdded',
      };
      mutableSpecies.push(addedSpecies);
      const afterSpeciesPush = simulateRun(mutableDs, 10001, {
        maxFloor: 1,
        startingSpeciesIds: ['mutated_added_species', 'valueOf', 'constructor'],
      });
      expect(afterSpeciesPush.startingSpeciesIds[0]).toBe('mutated_added_species');

      // 2. Replacing encounters array in-place must invalidate cached floorBuckets
      mutableDs.encounters = [
        {
          ...base.encounters[0]!,
          id: 'enc_proto_replaced_f1',
          name: 'Replaced Encounter',
        },
      ];
      const afterEncounterReplace = simulateRun(mutableDs, 10001, {
        maxFloor: 1,
        startingSpeciesIds: ['mutated_added_species', 'valueOf', 'constructor'],
      });
      expect(afterEncounterReplace.battles[0]?.encounterId).toBe('enc_proto_replaced_f1');

      // 3. In-place push of a Floor 2 encounter must update datasetMaxFloor & floorBuckets
      mutableDs.encounters.push({
        ...base.encounters[0]!,
        id: 'enc_proto_pushed_f2',
        floorMin: 2,
        floorMax: 2,
      });
      const afterEncounterPush = simulateRun(mutableDs, 10001, {
        startingSpeciesIds: ['mutated_added_species', 'valueOf', 'constructor'],
      });
      expect(afterEncounterPush.maxFloor).toBe(2);
      expect(afterEncounterPush.battles.some((b) => b.encounterId === 'enc_proto_pushed_f2')).toBe(
        true,
      );
    });

    it('[Q5 P1-1] prevents stale WeakMap reads & split-brain on same-length in-place element replacement', () => {
      const ds: {
        species: SpeciesDef[];
        skills: SkillDef[];
        relics: CodexDataset['relics'][number][];
        affixes: CodexDataset['affixes'][number][];
        encounters: EncounterDef[];
      } = {
        species: [...CODEX_DATASET.species],
        skills: [...CODEX_DATASET.skills],
        relics: [...CODEX_DATASET.relics],
        affixes: [...CODEX_DATASET.affixes],
        encounters: [...CODEX_DATASET.encounters],
      };

      const starters = ['echo_eave', 'corrode_moss', 'ember_candle'] as const;
      const r1 = simulateRun(ds, 10001, { maxFloor: 3, startingSpeciesIds: starters });
      const t1 = runStandaloneBattleTrace(ds, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['echo_eave', 'corrode_moss'],
        enemySpeciesId: 'corrode_moss',
        mode: 'normalized_entry',
        actions: [{ type: 'use_skill', skillIndex: 0 }],
      });

      // Same-length in-place replacement on ds.species[i] (same array reference, same length!)
      const idx = ds.species.findIndex((s) => s.id === 'echo_eave');
      expect(idx).toBeGreaterThanOrEqual(0);
      ds.species[idx] = {
        ...ds.species[idx]!,
        stats: { hp: 9999, atk: 999, def: 999, spd: 99 },
      };

      const r2Cached = simulateRun(ds, 10001, { maxFloor: 3, startingSpeciesIds: starters });
      const r2Fresh = simulateRun(
        { ...ds, species: [...ds.species] },
        10001,
        { maxFloor: 3, startingSpeciesIds: starters },
      );
      expect(r2Cached.runHash).toBe(r2Fresh.runHash);
      expect(r2Cached.runHash).not.toBe(r1.runHash);

      // runBatchSimulation on the same mutated clone must also match a fresh clone
      const batchMutated = runBatchSimulation(ds, [10001, 10002], {
        maxFloor: 3,
        startingSpeciesIds: starters,
      });
      const batchFresh = runBatchSimulation({ ...ds, species: [...ds.species] }, [10001, 10002], {
        maxFloor: 3,
        startingSpeciesIds: starters,
      });
      expect(batchMutated.resultHash).toBe(batchFresh.resultHash);

      // runStandaloneBattleTrace must also observe same-length in-place replacement
      const t2 = runStandaloneBattleTrace(ds, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['echo_eave', 'corrode_moss'],
        enemySpeciesId: 'corrode_moss',
        mode: 'normalized_entry',
        actions: [{ type: 'use_skill', skillIndex: 0 }],
      });
      expect(t2.frames[0]?.party[0]?.maxHp).toBe(9999);
      expect(t2.traceHash).not.toBe(t1.traceHash);

      // Same-length in-place encounter replacement must also be visible (no stale floorBuckets)
      const firstBattleEncId = r2Cached.battles[0]?.encounterId;
      const encIdx = ds.encounters.findIndex((e) => e.id === firstBattleEncId);
      expect(encIdx).toBeGreaterThanOrEqual(0);
      ds.encounters[encIdx] = {
        ...ds.encounters[encIdx]!,
        id: 'enc_q5_in_place_replaced',
      };
      const r3Cached = simulateRun(ds, 10001, { maxFloor: 3, startingSpeciesIds: starters });
      const r3Fresh = simulateRun(
        { ...ds, encounters: [...ds.encounters] },
        10001,
        { maxFloor: 3, startingSpeciesIds: starters },
      );
      expect(r3Cached.runHash).toBe(r3Fresh.runHash);
      expect(r3Cached.runHash).not.toBe(r2Cached.runHash);
      expect(r3Cached.battles[0]?.encounterId).toBe('enc_q5_in_place_replaced');

      // Frozen dataset with frozen 4 arrays matches canonical CODEX_DATASET
      const frozenDs: CodexDataset = Object.freeze({
        species: Object.freeze([...CODEX_DATASET.species]),
        skills: Object.freeze([...CODEX_DATASET.skills]),
        relics: Object.freeze([...CODEX_DATASET.relics]),
        affixes: Object.freeze([...CODEX_DATASET.affixes]),
        encounters: Object.freeze([...CODEX_DATASET.encounters]),
      });
      const canonicalRun = simulateRun(CODEX_DATASET, 10001, { maxFloor: 2, startingSpeciesIds: starters });
      const frozenRun1 = simulateRun(frozenDs, 10001, { maxFloor: 2, startingSpeciesIds: starters });
      const frozenRun2 = simulateRun(frozenDs, 10001, { maxFloor: 2, startingSpeciesIds: starters });
      expect(frozenRun1.runHash).toBe(canonicalRun.runHash);
      expect(frozenRun2.runHash).toBe(canonicalRun.runHash);
    });

    it('[Q6 P2-2] prevents stale floorBuckets split-brain when an encounter element inside a shallow-frozen dataset array is mutated', () => {
      const starters: readonly [string, string, string] = ['echo_eave', 'corrode_moss', 'ember_candle'];
      const probe = simulateRun(CODEX_DATASET, 10001, { maxFloor: 3, startingSpeciesIds: starters });
      const firstBattleEncId = probe.battles[0]?.encounterId;
      expect(firstBattleEncId).toBeDefined();
      const encIdx = CODEX_DATASET.encounters.findIndex((e) => e.id === firstBattleEncId);
      expect(encIdx).toBeGreaterThanOrEqual(0);

      const mutableEnc = { ...CODEX_DATASET.encounters[encIdx]! };
      const encountersCopy = [...CODEX_DATASET.encounters];
      encountersCopy[encIdx] = mutableEnc;
      const shallowFrozenDs: CodexDataset = Object.freeze({
        species: Object.freeze([...CODEX_DATASET.species]),
        skills: Object.freeze([...CODEX_DATASET.skills]),
        relics: Object.freeze([...CODEX_DATASET.relics]),
        affixes: Object.freeze([...CODEX_DATASET.affixes]),
        encounters: Object.freeze(encountersCopy),
      });

      // Prime any dataset index cache on shallowFrozenDs
      const beforeMut = simulateRun(shallowFrozenDs, 10001, { maxFloor: 3, startingSpeciesIds: starters });
      expect(beforeMut.battles[0]?.encounterId).toBe(firstBattleEncId);

      // Mutate element property in place (allowed despite Object.freeze on outer array!)
      (mutableEnc as { id: string; floorMin: number }).id = 'enc_q6_shallow_frozen_mutated';
      (mutableEnc as { id: string; floorMin: number }).floorMin = 99;

      const afterSim = simulateRun(shallowFrozenDs, 10001, { maxFloor: 3, startingSpeciesIds: starters });
      const afterFresh = simulateRun(
        { ...shallowFrozenDs, encounters: [...shallowFrozenDs.encounters] },
        10001,
        { maxFloor: 3, startingSpeciesIds: starters },
      );
      const batchAfter = runBatchSimulation(shallowFrozenDs, [10001], {
        maxFloor: 3,
        startingSpeciesIds: starters,
      });
      const batchFresh = runBatchSimulation(
        { ...shallowFrozenDs, encounters: [...shallowFrozenDs.encounters] },
        [10001],
        { maxFloor: 3, startingSpeciesIds: starters },
      );

      expect(afterSim.battles[0]?.encounterId).not.toBe('enc_q6_shallow_frozen_mutated');
      expect(afterSim.battles[0]?.encounterId).not.toBe(firstBattleEncId);
      expect(afterSim.runHash).toBe(afterFresh.runHash);
      expect(batchAfter.resultHash).toBe(batchFresh.resultHash);
    });

    it('[Q6 P1-1] reuses canonical DatasetIndex for affix-only spreads of CODEX_DATASET while refusing non-canonical or shallow-frozen clones', () => {
      const singleAffixSpread: CodexDataset = {
        ...CODEX_DATASET,
        affixes: [CODEX_DATASET.affixes[0]!],
      };
      const allAffixesSpread: CodexDataset = {
        ...CODEX_DATASET,
        affixes: [...CODEX_DATASET.affixes],
      };
      expect(usesCanonicalIndexedTables(CODEX_DATASET)).toBe(true);
      expect(usesCanonicalIndexedTables(singleAffixSpread)).toBe(true);
      expect(usesCanonicalIndexedTables(allAffixesSpread)).toBe(true);

      // Replacing any of the 4 indexed tables must bypass canonical index reuse
      expect(usesCanonicalIndexedTables({ ...CODEX_DATASET, species: [...CODEX_DATASET.species] })).toBe(false);
      expect(usesCanonicalIndexedTables({ ...CODEX_DATASET, skills: [...CODEX_DATASET.skills] })).toBe(false);
      expect(usesCanonicalIndexedTables({ ...CODEX_DATASET, relics: [...CODEX_DATASET.relics] })).toBe(false);
      expect(usesCanonicalIndexedTables({ ...CODEX_DATASET, encounters: [...CODEX_DATASET.encounters] })).toBe(false);

      const shallowFrozenClone: CodexDataset = Object.freeze({
        species: Object.freeze([...CODEX_DATASET.species]),
        skills: Object.freeze([...CODEX_DATASET.skills]),
        relics: Object.freeze([...CODEX_DATASET.relics]),
        affixes: Object.freeze([...CODEX_DATASET.affixes]),
        encounters: Object.freeze([...CODEX_DATASET.encounters]),
      });
      expect(usesCanonicalIndexedTables(shallowFrozenClone)).toBe(false);

      // Bit-identical simulation parity across canonical CODEX_DATASET and affix-only spreads
      const canonRun = simulateRun(CODEX_DATASET, 10001, { maxFloor: 5 });
      const spreadSameRun = simulateRun(allAffixesSpread, 10001, { maxFloor: 5 });
      expect(spreadSameRun.runHash).toBe(canonRun.runHash);

      const singleAffixSingle = simulateRun(singleAffixSpread, 10001, { maxFloor: 5 });
      const singleAffixBatch = runBatchSimulation(singleAffixSpread, [10001], { maxFloor: 5 });
      const singleAffixFresh = runBatchSimulation(
        { ...singleAffixSpread, species: [...CODEX_DATASET.species] },
        [10001],
        { maxFloor: 5 },
      );
      expect(singleAffixBatch.resultHash).toBe(singleAffixFresh.resultHash);
      expect(singleAffixSingle.cleared).toBe(singleAffixBatch.clearRate === 1);
    });
  });

  describe('tools/balance/sim.ts strict CLI flag parsing', () => {
    it('validates all valid, help, unknown, and malformed CLI flags in parseSimCliArgs', () => {
      expect(formatSimHelp()).toContain('--runs=');
      expect(parseSimCliArgs(['--help'])).toEqual({ kind: 'help' });
      expect(parseSimCliArgs(['-h'])).toEqual({ kind: 'help' });

      const validOk = parseSimCliArgs([
        '--single',
        '--runs=10',
        '--seed=10001',
        '--max-floor=3',
        '--codex-bonus=0.05',
      ]);
      expect(validOk.kind).toBe('run');
      if (validOk.kind === 'run') {
        expect(validOk.single).toBe(true);
        expect(validOk.runs).toBe(10);
        expect(validOk.seed).toBe(10001);
        expect(validOk.maxFloor).toBe(3);
        expect(validOk.codexBonus).toBe(0.05);
      }

      // P2-3: -0 must be normalized to +0 (never leak negative zero)
      const negZeroSim = parseSimCliArgs(['--seed=-0', '--codex-bonus=-0']);
      expect(negZeroSim.kind).toBe('run');
      if (negZeroSim.kind === 'run') {
        expect(Object.is(negZeroSim.seed, -0)).toBe(false);
        expect(negZeroSim.seed).toBe(0);
        expect(Object.is(negZeroSim.codexBonus, -0)).toBe(false);
        expect(negZeroSim.codexBonus).toBe(0);
      }

      const invalidCases: readonly (readonly string[])[] = [
        ['--unknown'],
        ['--run=10'],
        ['--runs='],
        ['--runs=10abc'],
        ['--runs=0'],
        ['--runs=-5'],
        ['--runs=1.5'],
        ['--runs=1000001'],
        ['--seed='],
        ['--seed=abc'],
        ['--seed=10abc'],
        ['--seed=1.5'],
        ['--max-floor='],
        ['--max-floor=0'],
        ['--max-floor=-1'],
        ['--max-floor=0.5'],
        ['--max-floor=1e9'],
        ['--max-floor=101'],
        ['--codex-bonus='],
        ['--codex-bonus=NaN'],
        ['--codex-bonus=Infinity'],
        ['--codex-bonus=0.1abc'],
        ['--codex-bonus=-0.01'],
        ['--codex-bonus=-1'],
        ['--codex-bonus=10.01'],
        ['--codex-bonus=1e307'],
      ];
      for (const badArgs of invalidCases) {
        const res = parseSimCliArgs(badArgs);
        expect(res.kind, `Expected error for args: ${badArgs.join(' ')}`).toBe('error');
      }

      const maxBonusOk = parseSimCliArgs(['--codex-bonus=10']);
      expect(maxBonusOk).toEqual({
        kind: 'run',
        single: false,
        runs: 1000,
        seed: 10001,
        codexBonus: 10,
      });
    });

    it('handles --help cleanly and rejects malformed CLI flags with exit code 2 without running sims', () => {
      const helpRes = runToolCli('tools/balance/sim.ts', ['--help']);
      expect(helpRes.status).toBe(0);
      expect(helpRes.stdout).toContain('--runs=');
      expect(helpRes.stdout).not.toContain('Result Hash');

      const badRes = runToolCli('tools/balance/sim.ts', ['--codex-bonus=1e307']);
      expect(badRes.status).toBe(2);
      expect(badRes.stderr.trim().length).toBeGreaterThan(0);
      expect(badRes.stdout.trim()).toBe('');

      const okRes = runToolCli('tools/balance/sim.ts', [
        '--single',
        '--seed=10001',
        '--max-floor=1',
      ]);
      expect(okRes.status).toBe(0);
      expect(okRes.stdout).toContain('Single Run Trace');
    });
  });

  describe('tools/balance/live-sim-bench.ts boundary guards, hot-loop maps, and strict CLI', () => {
    it('rejects invalid seed ranges, maxFloors, maxSteps, and starterSpeciesIds with RangeError', () => {
      expect(createLiveSeedRange(10001, 0)).toEqual([]);
      expect(createLiveSeedRange(10001, 2)).toEqual([10001, 10002]);

      for (const badStart of [Number.NaN, Number.POSITIVE_INFINITY, 1.5]) {
        expect(() => createLiveSeedRange(badStart, 2)).toThrow(RangeError);
      }
      for (const badCount of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 1_000_001]) {
        expect(() => createLiveSeedRange(10001, badCount)).toThrow(RangeError);
      }
      expect(() => createLiveSeedRange(Number.MAX_SAFE_INTEGER, 2)).toThrow(RangeError);

      // OOM-prone & invalid maxFloors must throw RangeError BEFORE allocating Int32Array
      for (const badFloors of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 101, 10_000_000_000]) {
        expect(() => runLiveEngineBench([], { maxFloors: badFloors })).toThrow(RangeError);
        expect(() => simulateLiveRun(10001, { maxFloors: badFloors })).toThrow(RangeError);
      }

      for (const badSteps of [0, -5, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 1_000_001]) {
        expect(() => runLiveEngineBench([], { maxSteps: badSteps })).toThrow(RangeError);
        expect(() => simulateLiveRun(10001, { maxSteps: badSteps })).toThrow(RangeError);
      }

      for (const badStarters of [
        [],
        ['echo_eave', 'corrode_moss', 'ember_candle', 'seal_stele'],
        ['nonexistent_species_id'],
        ['echo_eave', 'not_real'],
      ]) {
        expect(() => runLiveEngineBench([], { starterSpeciesIds: badStarters })).toThrow(RangeError);
        expect(() => simulateLiveRun(10001, { starterSpeciesIds: badStarters })).toThrow(RangeError);
      }
    });

    it('matches reference relic downside + affix on_hit modifier calculation in resolveBenchAttackerModifiers', () => {
      const relicWithDownside = CONTENT_PACK.relics.find(
        (r) => r.downside !== undefined && r.downside.hook === 'on_hit',
      );
      const weaknessAffix = CONTENT_PACK.affixes.find(
        (a) =>
          a.effects !== undefined &&
          a.effects.some(
            (e) =>
              e.hook === 'on_hit' &&
              e.triggerStatusId === 'weakness' &&
              (e.op.op === 'apply_weakness' ||
                (e.op.op === 'apply_status' && e.op.statusId === 'weakness')),
          ),
      );
      expect(relicWithDownside).toBeDefined();
      expect(weaknessAffix).toBeDefined();
      if (relicWithDownside === undefined || weaknessAffix === undefined) {
        return;
      }

      const baseRun = createRun(10001, {
        starterParty: [{ speciesId: 'echo_eave', affixes: [weaknessAffix.id] }],
        content: CONTENT_PACK,
        maxFloors: 1,
      });
      const stateWithRelic: RunState = {
        ...baseRun,
        relics: [
          {
            id: relicWithDownside.id,
            active: true,
            charges: 0,
            maxCharges: null,
            triggeredCount: 0,
          },
        ],
      };
      const actor = stateWithRelic.party.members[0]!;
      const skillElement = actor.element;

      // Compute reference values directly from CONTENT_PACK without relying on module maps
      let expectedOffenseDelta = 0;
      let expectedDetonateDelta = 0;
      let expectedHpCostDelta = 0;
      const allRelicTrigs =
        relicWithDownside.downside !== undefined
          ? [...relicWithDownside.effects, relicWithDownside.downside]
          : [...relicWithDownside.effects];
      for (const trig of allRelicTrigs) {
        if (trig.hook !== 'on_hit') continue;
        if (trig.clanFilter !== undefined && trig.clanFilter !== actor.clan) continue;
        if (trig.elementFilter !== undefined && trig.elementFilter !== skillElement) continue;
        if (trig.op.op === 'add_damage_bp') {
          expectedOffenseDelta += trig.op.value;
          const isGlobalPenalty =
            trig.op.value < 0 &&
            trig.clanFilter === undefined &&
            trig.elementFilter === undefined;
          if (!isGlobalPenalty) {
            expectedDetonateDelta += trig.op.value;
          }
        } else if (trig.op.op === 'modify_self_hp_cost_bp') {
          expectedHpCostDelta += trig.op.value;
        }
      }

      const actual = resolveBenchAttackerModifiers(
        stateWithRelic,
        actor,
        skillElement,
        new Set<string>(),
      );
      expect(actual.offenseBp).toBe(Math.max(2500, Math.min(30000, 10000 + expectedOffenseDelta)));
      expect(actual.detonateOffenseBp).toBe(
        Math.max(2500, Math.min(30000, 10000 + expectedDetonateDelta)),
      );
      expect(actual.selfHpCostDeltaBp).toBe(Math.max(-7500, Math.min(10000, expectedHpCostDelta)));
      expect(actual.weaknessStatusBonus + actual.onceWeaknessStatusBonus).toBeGreaterThan(0);

      // Verify oncePerBattle key gating on affix still suppresses onceWeaknessStatusBonus
      const onceKeys = new Set<string>(
        (weaknessAffix.effects ?? []).map(
          (_, idx) => `${actor.uid}:affix:${weaknessAffix.id}:${String(idx)}`,
        ),
      );
      const afterOnce = resolveBenchAttackerModifiers(
        stateWithRelic,
        actor,
        skillElement,
        onceKeys,
      );
      expect(afterOnce.onceWeaknessStatusBonus).toBe(0);
    });

    it('rejects all malformed live-sim-bench CLI flags via parser and subprocess with exit code 2', () => {
      expect(parseLiveBenchCliArgs(['--help'])).toEqual({ kind: 'help' });
      expect(parseLiveBenchCliArgs(['-h'])).toEqual({ kind: 'help' });

      const valid = parseLiveBenchCliArgs([
        '--runs=5',
        '--seed=10001',
        '--max-floors=3',
        '--max-steps=500',
        '--starters=echo_eave,corrode_moss',
        '--json',
      ]);
      expect(valid).toEqual({
        kind: 'run',
        runs: 5,
        startSeed: 10001,
        maxFloors: 3,
        maxSteps: 500,
        starterSpeciesIds: ['echo_eave', 'corrode_moss'],
        jsonOutput: true,
      });

      // P2-3: --seed=-0 must normalize to +0 in live-sim-bench
      const negZeroBench = parseLiveBenchCliArgs(['--seed=-0']);
      expect(negZeroBench.kind).toBe('run');
      if (negZeroBench.kind === 'run') {
        expect(Object.is(negZeroBench.startSeed, -0)).toBe(false);
        expect(negZeroBench.startSeed).toBe(0);
      }

      const badCases: readonly (readonly string[])[] = [
        ['--unknown'],
        ['--runs='],
        ['--runs=10abc'],
        ['--runs=abc'],
        ['--runs=0'],
        ['--runs=-5'],
        ['--runs=1000001'],
        ['--seed='],
        ['--seed=abc'],
        ['--seed=10abc'],
        ['--max-floors='],
        ['--max-floors=0'],
        ['--max-floors=101'],
        ['--max-floors=10000000000'],
        ['--max-steps='],
        ['--max-steps=0'],
        ['--max-steps=1000001'],
        ['--starters='],
        ['--starters=echo_eave,'],
        ['--starters=echo_eave,corrode_moss,ember_candle,seal_stele'],
        ['--starters=fake_species_id'],
      ];
      for (const badArgs of badCases) {
        expect(
          parseLiveBenchCliArgs(badArgs).kind,
          `live-sim-bench should reject ${badArgs.join(' ')}`,
        ).toBe('error');
      }

      const helpBench = runToolCli('tools/balance/live-sim-bench.ts', ['--help']);
      expect(helpBench.status).toBe(0);
      expect(helpBench.stdout).toContain('--max-floors=');

      const badBench = runToolCli('tools/balance/live-sim-bench.ts', ['--max-floors=10000000000']);
      expect(badBench.status).toBe(2);
      expect(badBench.stderr.trim().length).toBeGreaterThan(0);
      expect(badBench.stdout.trim()).toBe('');
    });
  });

  describe('tools/balance/parity-check.ts strict CLI and multi-hit finishing advantage count', () => {
    it('validates all parity-check CLI flags strictly and rejects bad --scenario before live lockstep', () => {
      expect(parseParityCliArgs(['--help'])).toEqual({ kind: 'help' });
      expect(parseParityCliArgs(['-h'])).toEqual({ kind: 'help' });

      const valid = parseParityCliArgs([
        '--strict',
        '--all-diffs',
        '--only-diverged',
        '--verbose',
        '--skip-live',
        '--json',
        '--scenario=normalized_spd_initiative',
        '--seeds=10001,10002',
        '--max-floors=5',
      ]);
      expect(valid).toEqual({
        kind: 'run',
        strict: true,
        allDiffs: true,
        onlyDiverged: true,
        verbose: true,
        skipLive: true,
        jsonOutput: true,
        scenarioIds: ['normalized_spd_initiative'],
        seeds: [10001, 10002],
        maxFloors: 5,
      });

      const badCases: readonly (readonly string[])[] = [
        ['--unknown'],
        ['--max-steps=10'],
        ['--limit=5'],
        ['--seeds='],
        ['--seeds=abc'],
        ['--seeds=10001,abc'],
        ['--seeds=10001xyz'],
        ['--seeds=-0'],
        ['--seeds=10001,-0'],
        ['--seeds=-1'],
        ['--seeds=10001,'],
        ['--scenario='],
        ['--scenario=bad'],
        ['--scenario=normalized_spd_initiative,bad'],
        ['--max-floors='],
        ['--max-floors=0'],
        ['--max-floors=-1'],
        ['--max-floors=101'],
        ['--max-floors=5abc'],
      ];
      for (const badArgs of badCases) {
        expect(
          parseParityCliArgs(badArgs).kind,
          `parity-check should reject ${badArgs.join(' ')}`,
        ).toBe('error');
      }

      // Programmatic maxFloors guard on verifyLiveBenchLockstep
      expect(() => verifyLiveBenchLockstep([10001], 0)).toThrow(RangeError);
      expect(() => verifyLiveBenchLockstep([10001], 101)).toThrow(RangeError);

      // Subprocess smoke checks: --help exits 0; --scenario=bad WITHOUT --skip-live exits 2 cleanly (NOT crash with exit 1 after lockstep)
      const helpParity = runToolCli('tools/balance/parity-check.ts', ['--help']);
      expect(helpParity.status).toBe(0);
      expect(helpParity.stdout).toContain('--scenario=');

      const badParity = runToolCli('tools/balance/parity-check.ts', ['--scenario=bad']);
      expect(badParity.status).toBe(2);
      expect(badParity.stderr.trim().length).toBeGreaterThan(0);
      expect(badParity.stdout.trim()).toBe('');
    });

    it('counts all matching advantage attack_resolved events on multi-hit and AoE finishing blows', () => {
      const baseRun = createRun(10001, {
        starterParty: [{ speciesId: 'ember_candle' }, { speciesId: 'corrode_moss' }],
        content: CONTENT_PACK,
        maxFloors: 1,
      });
      const player = baseRun.party.members[0]!;
      const enemyA = { ...baseRun.party.members[1]!, uid: 'enemy_finish_a', hp: 10 };
      const enemyB = { ...baseRun.party.members[1]!, uid: 'enemy_finish_b', hp: 10 };

      const lastBattle: BattleState = {
        encounterId: 'enc_finish_test',
        tier: 'common',
        turn: 2,
        enemies: [enemyA, enemyB],
        enemyEnrageStacks: 0,
        enemyShieldBroken: false,
        enemyAdvantageHits: 1,
        pactFactors: {
          baseRateBp: 2000,
          weaknessBonusBp: 0,
          sameClanBonusBp: 0,
          hostilityPenaltyBp: 0,
          relicBonusBp: 0,
          affixBonusBp: 0,
          rawChanceBp: 2000,
          chanceBp: 2000,
          conditionMet: true,
        },
        triggeredOnceKeys: [],
        lastSkillId: null,
      } as unknown as BattleState;

      // Multi-hit finishing blow: 2 advantage hits on enemyA + 1 neutral hit on enemyA + 1 advantage hit on player (must NOT count)
      const finishedMultiHitState: RunState = {
        ...baseRun,
        phase: 'explore',
        battle: null,
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: player.uid,
            targetUid: enemyA.uid,
            skillId: 'echo_reed',
            damage: 8,
            relation: 'advantage',
            isCrit: false,
            blockedByShield: 0,
          },
          {
            type: 'attack_resolved',
            actorUid: player.uid,
            targetUid: enemyA.uid,
            skillId: 'echo_reed',
            damage: 8,
            relation: 'advantage',
            isCrit: false,
            blockedByShield: 0,
          },
          {
            type: 'attack_resolved',
            actorUid: player.uid,
            targetUid: enemyA.uid,
            skillId: 'echo_reed',
            damage: 5,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
          {
            type: 'attack_resolved',
            actorUid: enemyA.uid,
            targetUid: player.uid,
            skillId: 'corrode_bite',
            damage: 4,
            relation: 'advantage',
            isCrit: false,
            blockedByShield: 0,
          },
        ],
      };

      const multiHitFrame = projectRealBattleFrame(finishedMultiHitState, 3, lastBattle);
      expect(multiHitFrame.enemyAdvantageHits).toBe(3);

      // AoE finishing blow hitting both enemyA and enemyB with elemental advantage
      const finishedAoeState: RunState = {
        ...baseRun,
        phase: 'explore',
        battle: null,
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: player.uid,
            targetUid: enemyA.uid,
            skillId: 'ember_sweep',
            damage: 12,
            relation: 'advantage',
            isCrit: false,
            blockedByShield: 0,
          },
          {
            type: 'attack_resolved',
            actorUid: player.uid,
            targetUid: enemyB.uid,
            skillId: 'ember_sweep',
            damage: 12,
            relation: 'advantage',
            isCrit: false,
            blockedByShield: 0,
          },
        ],
      };

      const aoeFrame = projectRealBattleFrame(finishedAoeState, 3, lastBattle);
      expect(aoeFrame.enemyAdvantageHits).toBe(3);
    });
  });

  describe('docs/PARITY.md §6 sim.ts line citation sync (P2-2)', () => {
    it('matches all 13 cited tools/balance/sim.ts function line numbers exactly', () => {
      const parityDoc = readFileSync(resolve(WORKSPACE_ROOT, 'docs/PARITY.md'), 'utf8');
      const simLines = readFileSync(resolve(WORKSPACE_ROOT, 'tools/balance/sim.ts'), 'utf8').split(
        /\r?\n/,
      );

      const citedFunctions = [
        'evaluateBondChance',
        'applyBondFailure',
        'createPlayerUnit',
        'createEnemyUnit',
        'computeRawSkillDamage',
        'isSkillAffordable',
        'effectiveDefTenths',
        'applyDamageHit',
        'applyStatusEffect',
        'executeSkill',
        'resolveEffect',
        'processEndOfTurnEffects',
        'runStandaloneBattleTrace',
      ] as const;

      for (const fnName of citedFunctions) {
        const pattern = new RegExp(`^(?:export )?function ${fnName}\\b`);
        const lineNum = simLines.findIndex((line) => pattern.test(line)) + 1;
        expect(lineNum, `Could not find function ${fnName} in tools/balance/sim.ts`).toBeGreaterThan(
          0,
        );
        expect(
          parityDoc,
          `docs/PARITY.md §6 must cite \`${fnName}\` (\`L${String(lineNum)}\`)`,
        ).toContain(`\`${fnName}\` (\`L${String(lineNum)}\`)`);

        // Also ensure no stale line number for the same function remains in §6
        const allMatches = [...parityDoc.matchAll(new RegExp(`\`${fnName}\` \\(\`L(\\d+)\`\\)`, 'g'))];
        expect(allMatches.length, `Expected at least one §6 citation for ${fnName}`).toBeGreaterThan(
          0,
        );
        for (const m of allMatches) {
          expect(
            Number(m[1]),
            `Stale line citation L${String(m[1])} for ${fnName} in docs/PARITY.md (actual L${String(lineNum)})`,
          ).toBe(lineNum);
        }
      }
    });
  });

  describe('tools/balance/ts-loader.mjs and boss-bench.ts hardening (Q4 P2-6)', () => {
    it('resolves ?query/#hash relative .ts & /index.ts imports, bare . and .., and skips directories via statSync.isFile()', () => {
      const tmpRoot = mkdtempSync(join(tmpdir(), 'nightcodex-ts-loader-q4-'));
      try {
        const subDir = join(tmpRoot, 'sub');
        const dirTsFolder = join(subDir, 'dir.ts');
        const dirPkg = join(subDir, 'dir');
        mkdirSync(dirTsFolder, { recursive: true });
        mkdirSync(dirPkg, { recursive: true });

        writeFileSync(
          join(tmpRoot, 'index.ts'),
          "export const tag = 'parent-index';\nexport const url = import.meta.url;\n",
          'utf8',
        );
        writeFileSync(
          join(subDir, 'index.ts'),
          "export const tag = 'dot-index';\nexport const url = import.meta.url;\n",
          'utf8',
        );
        writeFileSync(
          join(dirPkg, 'index.ts'),
          "export const tag = 'dir-index-not-dir-ts';\nexport const url = import.meta.url;\n",
          'utf8',
        );
        writeFileSync(
          join(subDir, 'mod.ts'),
          "export const tag = 'mod-ts';\nexport const url = import.meta.url;\n",
          'utf8',
        );
        writeFileSync(
          join(subDir, 'entry.ts'),
          [
            "import { tag as dotTag, url as dotUrl } from '.';",
            "import { tag as dotQTag, url as dotQUrl } from '.?q=dot#h1';",
            "import { tag as parentTag, url as parentUrl } from '..';",
            "import { tag as parentQTag, url as parentQUrl } from '..?q=parent#h2';",
            "import { tag as modTag, url as modUrl } from './mod?x=1#frag';",
            "import { tag as dirTag, url as dirUrl } from './dir?x=2#frag2';",
            'console.log(JSON.stringify({ dotTag, dotUrl, dotQTag, dotQUrl, parentTag, parentUrl, parentQTag, parentQUrl, modTag, modUrl, dirTag, dirUrl }));',
          ].join('\n'),
          'utf8',
        );

        const proc = spawnSync(
          process.execPath,
          ['--import', './tools/balance/ts-loader.mjs', join(subDir, 'entry.ts')],
          {
            cwd: WORKSPACE_ROOT,
            encoding: 'utf8',
            timeout: 20_000,
          },
        );
        if (proc.error !== undefined) {
          throw proc.error;
        }
        expect(proc.status, `ts-loader entry.ts failed:\n${proc.stderr}`).toBe(0);
        const out = JSON.parse(proc.stdout.trim()) as Record<string, string>;
        expect(out.dotTag).toBe('dot-index');
        expect(out.dotUrl).toMatch(/\/sub\/index\.ts$/);
        expect(out.dotQTag).toBe('dot-index');
        expect(out.dotQUrl).toMatch(/\/sub\/index\.ts\?q=dot(?:#h1)?$/);
        expect(out.parentTag).toBe('parent-index');
        expect(out.parentUrl).toMatch(/\/index\.ts$/);
        expect(out.parentQTag).toBe('parent-index');
        expect(out.parentQUrl).toMatch(/\/index\.ts\?q=parent(?:#h2)?$/);
        expect(out.modTag).toBe('mod-ts');
        expect(out.modUrl).toMatch(/\/sub\/mod\.ts\?x=1(?:#frag)?$/);
        expect(out.dirTag).toBe('dir-index-not-dir-ts');
        expect(out.dirUrl).toMatch(/\/sub\/dir\/index\.ts\?x=2(?:#frag2)?$/);
      } finally {
        rmSync(tmpRoot, { recursive: true, force: true });
      }
    });

    it('rejects null/non-object/array options in runBossBenchmark and invalid rows in summarizeBossBenchRows with RangeError', () => {
      for (const badOpts of [null, [], 'bad', 42, true]) {
        expect(() => runBossBenchmark(badOpts as unknown as BossBenchOptions)).toThrow(RangeError);
      }
      expect(() =>
        runBossBenchmark({ bossIds: 'f3_abyss' as unknown as readonly BossCaseId[] }),
      ).toThrow(RangeError);
      expect(() =>
        runBossBenchmark({ profiles: 'blind' as unknown as BossBenchOptions['profiles'] }),
      ).toThrow(RangeError);

      for (const badRows of [null, undefined, {}, 'rows', 123]) {
        expect(() => summarizeBossBenchRows(badRows as unknown as readonly BossBenchRow[])).toThrow(
          RangeError,
        );
      }
      for (const badRowEntry of [null, undefined, [], 'row', 0]) {
        expect(() =>
          summarizeBossBenchRows([badRowEntry] as unknown as readonly BossBenchRow[]),
        ).toThrow(RangeError);
      }
      expect(() =>
        summarizeBossBenchRows(new Array(1) as unknown as readonly BossBenchRow[]),
      ).toThrow(RangeError);

      // Valid empty rows remains accepted
      const emptySummary = summarizeBossBenchRows([]);
      expect(emptySummary.totalFights).toBe(0);
      expect(emptySummary.winRate).toBe(0);
    });
  });

  describe('terminal-floor promoted Guardian Elite phantom relic guard (Q6 P2-6)', () => {
    it('does not log [Relic] or award a phantom post-victory relic after clearing promoted Floor 4 Guardian Elite', () => {
      const run10003 = simulateRun(CODEX_DATASET, 10003, { maxFloor: 4, recordTrace: true });
      expect(run10003.cleared).toBe(true);
      expect(run10003.floorReached).toBe(4);
      const lastBattle = run10003.battles[run10003.battles.length - 1];
      expect(lastBattle?.floor).toBe(4);
      expect(lastBattle?.kind).toBe('elite');
      expect(lastBattle?.outcome).toBe('win');

      // Find the trace marker for the final Floor 4 elite battle and assert zero [Relic] lines follow it
      let lastBattleTraceIdx = -1;
      for (let i = run10003.trace.length - 1; i >= 0; i -= 1) {
        if (run10003.trace[i]!.startsWith('Floor 4 [elite]')) {
          lastBattleTraceIdx = i;
          break;
        }
      }
      expect(lastBattleTraceIdx).toBeGreaterThanOrEqual(0);
      const postFinalBattleRelics = run10003.trace
        .slice(lastBattleTraceIdx)
        .filter((line) => line.includes('[Relic]'));
      expect(postFinalBattleRelics).toEqual([]);

      // Across multiple cleared maxFloor:4 runs, acquiredRelicIds must never include a phantom relic from the terminal F4 Guardian Elite
      let clearedF4Runs = 0;
      for (const seed of createSimSeedRange(10001, 40)) {
        const res = simulateRun(CODEX_DATASET, seed, { maxFloor: 4, recordTrace: true });
        if (!res.cleared) continue;
        clearedF4Runs += 1;
        expect(
          res.trace[res.trace.length - 1] ?? '',
          `Seed ${String(seed)} maxFloor:4 cleared run must not end trace with a phantom [Relic] award`,
        ).not.toContain('[Relic]');
        const relicLines = res.trace.filter((line) => line.includes('[Relic]'));
        expect(res.acquiredRelicIds.length).toBe(relicLines.length);
      }
      expect(clearedF4Runs).toBeGreaterThan(0);
    });
  });

  describe('Q7 retrospective audit hardening (enemyAdvantageHits parity, seed/row/lockstep/CLI guards)', () => {
    it('[Q7-3] matches src/sim enemyAdvantageHits on non-damage detonate_status (echo_wall -> +0) and 2-enemy AoE advantage (corrode_scree -> +2)', () => {
      // 1. echo_ocarina casts echo_hum (slot 0, gains 1 charge), then echo_wall (slot 1, earth detonate_status -> shield, ZERO damage) vs water corrode_abyss
      const wallTrace = runStandaloneBattleTrace(CODEX_DATASET, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['echo_ocarina'],
        enemySpeciesId: 'corrode_abyss',
        mode: 'normalized_entry',
        actions: [
          { type: 'use_skill', skillIndex: 0 },
          { type: 'use_skill', skillIndex: 1 },
        ],
      });
      const hitsBeforeWall = wallTrace.frames[1]!.enemyAdvantageHits;
      const hitsAfterWall = wallTrace.frames[2]!.enemyAdvantageHits;
      expect(hitsAfterWall - hitsBeforeWall).toBe(0);

      // 2. corrode_ruin casts corrode_scree (slot 0, earth enemy_all damage) vs 2 water corrode_abyss enemies -> +2 advantage hits
      const twoWaterDs: CodexDataset = {
        ...CODEX_DATASET,
        encounters: [
          {
            id: 'enc_q7_two_water',
            name: '双水测试',
            floorMin: 1,
            floorMax: 1,
            kind: 'normal',
            weight: 10,
            enemies: [
              { speciesId: 'corrode_abyss', row: 'front', levelScale: 0.7 },
              { speciesId: 'corrode_abyss', row: 'back', levelScale: 0.7 },
            ],
            allowEvade: true,
            rewardRelicChoices: 0,
          },
        ],
      };
      const aoeTrace = runStandaloneBattleTrace(twoWaterDs, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['corrode_ruin'],
        enemySpeciesId: 'corrode_abyss',
        encounterId: 'enc_q7_two_water',
        mode: 'raw_encounter',
        actions: [{ type: 'use_skill', skillIndex: 0 }],
      });
      expect(aoeTrace.frames[1]!.enemyAdvantageHits).toBe(2);
    });

    it('[Q7-5b] rejects malformed boss-bench rows (no NaN summary), normalizes -0 seed, and clones bossIds/profiles', () => {
      expect(() => summarizeBossBenchRows([{} as unknown as BossBenchRow])).toThrow(RangeError);
      expect(() =>
        summarizeBossBenchRows([
          {
            bossId: 'f3_abyss',
            floor: 3,
            leadSpeciesId: 'corrode_abyss',
            profile: 'blind',
            fights: NaN,
            wins: 0,
            losses: 0,
            timeouts: 0,
            winRate: 0,
            avgTurns: 0,
            avgPartyDamage: 0,
            avgPartyFainted: 0,
            phase2Rate: 0,
            phase3Rate: 0,
            ultimatesTelegraphed: 0,
            ultimatesInterrupted: 0,
            ultimatesUnleashed: 0,
            interruptRate: 0,
            rowStateHash: '0',
          },
        ]),
      ).toThrow(RangeError);

      const bossIds: BossCaseId[] = ['f3_abyss'];
      const profiles: BenchProfileId[] = ['blind'];
      const rep = runBossBenchmark({ runs: 1, seed: -0, bossIds, profiles });
      expect(Object.is(rep.seed, -0)).toBe(false);
      expect(rep.seed).toBe(0);
      expect(rep.bossIds).not.toBe(bossIds);
      expect(rep.profiles).not.toBe(profiles);
    });

    it('[Q7-5c] rejects non-safe-integer seeds (NaN/Infinity/float) in simulateRun, runBatchSimulation, and runStandaloneBattleTrace', () => {
      for (const badSeed of [NaN, Infinity, -Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1] as const) {
        expect(() => simulateRun(CODEX_DATASET, badSeed, { maxFloor: 1 })).toThrow(RangeError);
        expect(() => runBatchSimulation(CODEX_DATASET, [badSeed], { maxFloor: 1 })).toThrow(RangeError);
        expect(() =>
          runStandaloneBattleTrace(CODEX_DATASET, {
            seed: badSeed,
            floor: 1,
            starterSpeciesIds: ['echo_eave'],
            enemySpeciesId: 'corrode_moss',
            mode: 'normalized_entry',
            actions: [],
          }),
        ).toThrow(RangeError);
      }
      // -0 must normalize cleanly to +0
      const zeroRun = simulateRun(CODEX_DATASET, -0, { maxFloor: 1 });
      expect(Object.is(zeroRun.seed, -0)).toBe(false);
      expect(zeroRun.seed).toBe(0);
    });

    it('[Q7-5d] rejects empty/negative/fractional seeds in verifyLiveBenchLockstep and negative --seed in parseLiveBenchCliArgs', () => {
      expect(() => verifyLiveBenchLockstep([])).toThrow(RangeError);
      expect(() => verifyLiveBenchLockstep([-1])).toThrow(RangeError);
      expect(() => verifyLiveBenchLockstep([1.5])).toThrow(RangeError);
      expect(() => verifyLiveBenchLockstep([NaN])).toThrow(RangeError);
      expect(() => verifyLiveBenchLockstep([0xffffffff + 1])).toThrow(RangeError);

      const negSeedCli = parseLiveBenchCliArgs(['--seed=-1']);
      expect(negSeedCli.kind).toBe('error');
      const hugeSeedCli = parseLiveBenchCliArgs(['--seed=4294967296']);
      expect(hugeSeedCli.kind).toBe('error');

      // [Q7 RT P1-1 & P1-2] Reject uint32 seed overflow in parity-check --seeds and uint32 wraparound in live-sim-bench --seed/--runs
      expect(parseParityCliArgs(['--seeds=4294967296']).kind).toBe('error');
      const parityHugeCli = runToolCli('tools/balance/parity-check.ts', [
        '--seeds=4294967296',
        '--max-floors=1',
      ]);
      expect(parityHugeCli.status).toBe(2);

      const liveWrapCli = parseLiveBenchCliArgs(['--seed=4294967295', '--runs=2']);
      expect(liveWrapCli.kind).toBe('error');
      // Exact boundary (4294967295 with runs=1) stays valid
      expect(parseLiveBenchCliArgs(['--seed=4294967295', '--runs=1']).kind).toBe('run');
    });

    it('[Q8-2] enforces uint32 [0, 0xffffffff] seed bounds and Array.isArray checks in live-sim-bench programmatic APIs', () => {
      for (const badSeed of [-1, 1.5, NaN, 0x1_0000_0000] as const) {
        expect(() => simulateLiveRun(badSeed, { maxFloors: 1, maxSteps: 5 })).toThrow(RangeError);
        expect(() => runLiveEngineBench([badSeed], { maxFloors: 1, maxSteps: 5 })).toThrow(RangeError);
      }
      expect(() => createLiveSeedRange(-1, 2)).toThrow(RangeError);
      expect(() => createLiveSeedRange(0xffffffff, 2)).toThrow(RangeError);
      expect(createLiveSeedRange(0xffffffff, 1)).toEqual([0xffffffff]);
      expect(() => runLiveEngineBench(null as unknown as readonly number[])).toThrow(RangeError);
      expect(() =>
        simulateLiveRun(10001, {
          maxFloors: 1,
          maxSteps: 5,
          starterSpeciesIds: { length: 1 } as unknown as readonly string[],
        }),
      ).toThrow(RangeError);

      const negZeroLive = simulateLiveRun(-0, { maxFloors: 1, maxSteps: 5 });
      expect(Object.is(negZeroLive.seed, -0)).toBe(false);
      expect(negZeroLive.seed).toBe(0);
    });

    it('[Q8-5] validates floor & normalizes -0 seed in runStandaloneBattleTrace/verifyLiveBenchLockstep and rejects empty/oversized startingSpeciesIds', () => {
      for (const badFloor of [NaN, -5, 0, 1.5, 101] as const) {
        expect(() =>
          runStandaloneBattleTrace(CODEX_DATASET, {
            seed: 10001,
            floor: badFloor,
            starterSpeciesIds: ['echo_eave'],
            enemySpeciesId: 'corrode_moss',
            mode: 'normalized_entry',
            actions: [],
          }),
        ).toThrow(RangeError);
      }

      const traceNegZero = runStandaloneBattleTrace(CODEX_DATASET, {
        seed: -0,
        floor: 1,
        starterSpeciesIds: ['echo_eave'],
        enemySpeciesId: 'corrode_moss',
        mode: 'normalized_entry',
        actions: [],
      });
      expect(Object.is(traceNegZero.seed, -0)).toBe(false);
      expect(traceNegZero.seed).toBe(0);

      const lockstepNegZero = verifyLiveBenchLockstep([-0], 1);
      expect(Object.is(lockstepNegZero.seeds[0], -0)).toBe(false);
      expect(lockstepNegZero.seeds[0]).toBe(0);

      expect(() =>
        simulateRun(CODEX_DATASET, 10001, {
          maxFloor: 1,
          startingSpeciesIds: [] as unknown as readonly [string, string, string],
        }),
      ).toThrow(RangeError);
      expect(() =>
        simulateRun(CODEX_DATASET, 10001, {
          maxFloor: 1,
          startingSpeciesIds: [
            'echo_eave',
            'corrode_moss',
            'ember_candle',
            'seal_stele',
          ] as unknown as readonly [string, string, string],
        }),
      ).toThrow(RangeError);
    });

    it('[Q8-6] rejects Infinity overflow and out-of-range phase rates in summarizeBossBenchRows', () => {
      const validRow: BossBenchRow = {
        bossId: 'f3_abyss',
        floor: 3,
        leadSpeciesId: 'corrode_abyss',
        profile: 'blind',
        fights: 10,
        wins: 0,
        losses: 10,
        timeouts: 0,
        winRate: 0,
        avgTurns: 5,
        avgPartyDamage: 100,
        avgPartyFainted: 3,
        phase2Rate: 0.5,
        phase3Rate: 0,
        ultimatesTelegraphed: 5,
        ultimatesInterrupted: 2,
        ultimatesUnleashed: 3,
        interruptRate: 0.4,
        rowStateHash: '0',
      };
      expect(() => summarizeBossBenchRows([{ ...validRow, avgTurns: 1e308 }])).toThrow(RangeError);
      expect(() => summarizeBossBenchRows([{ ...validRow, avgPartyDamage: 1e308 }])).toThrow(RangeError);
      expect(() => summarizeBossBenchRows([{ ...validRow, phase2Rate: 1.5 }])).toThrow(RangeError);
      expect(() => summarizeBossBenchRows([{ ...validRow, phase3Rate: 1.5 }])).toThrow(RangeError);
      // [Q8 RT P2] Reject integer accumulator overflow on secondary counters (wins / ultimates)
      expect(() =>
        summarizeBossBenchRows([
          { ...validRow, fights: 1, wins: Number.MAX_SAFE_INTEGER },
          { ...validRow, fights: 1, wins: 1 },
        ]),
      ).toThrow(RangeError);
      expect(() =>
        summarizeBossBenchRows([
          { ...validRow, fights: 1, ultimatesInterrupted: Number.MAX_SAFE_INTEGER, ultimatesUnleashed: 1 },
        ]),
      ).toThrow(RangeError);
    });

    it('[Q9-4] rejects 50M sparse bossIds/profiles in runBossBenchmark in O(1) without spreading huge sparse arrays', () => {
      const sparseBossIds: unknown[] = [];
      sparseBossIds[50_000_000] = 'f3_abyss';
      const t0 = performance.now();
      expect(() =>
        runBossBenchmark({
          bossIds: sparseBossIds as unknown as readonly BossCaseId[],
          runs: 1,
        }),
      ).toThrow(RangeError);
      expect(performance.now() - t0).toBeLessThan(20);

      const sparseProfiles: unknown[] = [];
      sparseProfiles[50_000_000] = 'blind';
      const t1 = performance.now();
      expect(() =>
        runBossBenchmark({
          profiles: sparseProfiles as unknown as readonly BenchProfileId[],
          runs: 1,
        }),
      ).toThrow(RangeError);
      expect(performance.now() - t1).toBeLessThan(20);

      // [Q9 RT P2-1] Null-prototype elements in bossIds/profiles must throw RangeError, never TypeError from String(obj)
      expect(() =>
        runBossBenchmark({
          bossIds: [Object.create(null) as unknown as BossCaseId],
          runs: 1,
        }),
      ).toThrow(RangeError);
      expect(() =>
        runBossBenchmark({
          profiles: [Object.create(null) as unknown as BenchProfileId],
          runs: 1,
        }),
      ).toThrow(RangeError);
    });

    it('[Q9-5] rejects malformed options, startingRelicIds, Symbol species IDs, and malformed runStandaloneBattleTrace configs with RangeError (zero uncaught TypeError or sparse DoS)', () => {
      expect(() =>
        simulateRun(CODEX_DATASET, 10001, null as unknown as Parameters<typeof simulateRun>[2]),
      ).toThrow(RangeError);
      expect(() =>
        simulateRun(CODEX_DATASET, 10001, {
          maxFloor: 1,
          startingRelicIds: 123 as unknown as readonly string[],
        }),
      ).toThrow(RangeError);
      const sparseRelics: string[] = [];
      sparseRelics[50_000_000] = 'relic_watch_buckler';
      const t0 = performance.now();
      expect(() =>
        simulateRun(CODEX_DATASET, 10001, {
          maxFloor: 1,
          startingRelicIds: sparseRelics,
        }),
      ).toThrow(RangeError);
      expect(performance.now() - t0).toBeLessThan(20);
      expect(() =>
        simulateRun(CODEX_DATASET, 10001, {
          maxFloor: 1,
          startingSpeciesIds: [Symbol('x')] as unknown as readonly [string, string, string],
        }),
      ).toThrow(RangeError);

      expect(() =>
        runStandaloneBattleTrace(
          CODEX_DATASET,
          null as unknown as Parameters<typeof runStandaloneBattleTrace>[1],
        ),
      ).toThrow(RangeError);
      expect(() =>
        runStandaloneBattleTrace(CODEX_DATASET, {
          seed: 1,
          floor: 1,
          starterSpeciesIds: { length: 1 } as unknown as readonly string[],
          enemySpeciesId: 'corrode_moss',
          mode: 'normalized_entry',
          actions: [],
        }),
      ).toThrow(RangeError);
      expect(() =>
        runStandaloneBattleTrace(CODEX_DATASET, {
          seed: 1,
          floor: 1,
          starterSpeciesIds: [Symbol('x')] as unknown as readonly string[],
          enemySpeciesId: 'corrode_moss',
          mode: 'normalized_entry',
          actions: [],
        }),
      ).toThrow(RangeError);
      expect(() =>
        runStandaloneBattleTrace(CODEX_DATASET, {
          seed: 1,
          floor: 1,
          starterSpeciesIds: ['echo_eave'],
          enemySpeciesId: 123 as unknown as string,
          mode: 'normalized_entry',
          actions: [],
        }),
      ).toThrow(RangeError);
      expect(() =>
        runStandaloneBattleTrace(CODEX_DATASET, {
          seed: 1,
          floor: 1,
          starterSpeciesIds: ['echo_eave'],
          enemySpeciesId: 'corrode_moss',
          mode: 'normalized_entry',
          actions: null as unknown as Parameters<typeof runStandaloneBattleTrace>[1]['actions'],
        }),
      ).toThrow(RangeError);
      expect(() =>
        runStandaloneBattleTrace(CODEX_DATASET, {
          seed: 1,
          floor: 1,
          starterSpeciesIds: ['echo_eave'],
          enemySpeciesId: 'corrode_moss',
          mode: 'normalized_entry',
          actions: [null] as unknown as Parameters<typeof runStandaloneBattleTrace>[1]['actions'],
        }),
      ).toThrow(RangeError);
    });

    it('[Q9-6] never awards a post-victory phantom relic on a terminal normal-only floor without bosses or elites', () => {
      const f1Normal = CODEX_DATASET.encounters.find(
        (e) => e.floorMin === 1 && e.kind === 'normal',
      )!;
      const normalOnlyDataset: CodexDataset = {
        ...CODEX_DATASET,
        encounters: [
          {
            ...f1Normal,
            id: 'enc_f1_terminal_normal',
            floorMin: 1,
            floorMax: 1,
            kind: 'normal',
            rewardRelicChoices: 3,
            enemies: f1Normal.enemies.map((slot) => ({ ...slot, levelScale: 0.4 })),
          },
        ],
      };
      const res = simulateRun(normalOnlyDataset, 10001, {
        maxFloor: 1,
        startingSpeciesIds: ['ember_kiln', 'ember_brazier', 'seal_edict'],
        recordTrace: true,
      });
      expect(res.cleared).toBe(true);
      expect(res.acquiredRelicIds).toEqual([]);
      expect(res.trace.some((line) => line.includes('[Relic]'))).toBe(false);
    });

    it('[Q10-2] uses first-wins lookup for duplicate species/skills/relics in sim.ts matching content-pack.ts and validate.ts', () => {
      const moss = CODEX_DATASET.species.find((s) => s.id === 'corrode_moss')!;
      const dupDs: CodexDataset = {
        ...CODEX_DATASET,
        species: [
          { ...moss, stats: { ...moss.stats, hp: 84 } },
          { ...moss, stats: { ...moss.stats, hp: 999 } },
          ...CODEX_DATASET.species.filter((s) => s.id !== 'corrode_moss'),
        ],
      };
      const trace = runStandaloneBattleTrace(dupDs, {
        seed: 1,
        floor: 1,
        starterSpeciesIds: ['corrode_moss'],
        enemySpeciesId: 'echo_eave',
        mode: 'normalized_entry',
        actions: [],
      });
      expect(trace.frames[0]?.party[0]?.maxHp).toBe(84);
    });

    it('[Q10-3] validates use_skill.skillIndex as integer (blocking prototype keys & null-proto TypeError) and rejects unknown action.type in runStandaloneBattleTrace', () => {
      expect(() =>
        runStandaloneBattleTrace(CODEX_DATASET, {
          seed: 1,
          floor: 1,
          starterSpeciesIds: ['echo_eave'],
          enemySpeciesId: 'corrode_moss',
          mode: 'normalized_entry',
          actions: [{ type: 'totally_bogus' } as unknown as Parameters<typeof runStandaloneBattleTrace>[1]['actions'][number]],
        }),
      ).toThrow(RangeError);

      const protoTrace = runStandaloneBattleTrace(CODEX_DATASET, {
        seed: 1,
        floor: 1,
        starterSpeciesIds: ['echo_eave'],
        enemySpeciesId: 'corrode_moss',
        mode: 'normalized_entry',
        actions: [
          { type: 'use_skill', skillIndex: 'toString' as unknown as number },
          { type: 'use_skill', skillIndex: Object.create(null) as unknown as number },
        ],
      });
      expect(protoTrace.steps[0]?.actionRejectedReason).toBe('skill_index_out_of_bounds');
      expect(protoTrace.steps[1]?.actionRejectedReason).toBe('skill_index_out_of_bounds');
    });

    it('[Q10-5] rejects sparse/non-array/null-proto scenarioIds in runLegacyVsRealParitySuite in O(1) with RangeError', () => {
      expect(() =>
        runLegacyVsRealParitySuite(null as unknown as readonly string[]),
      ).toThrow(RangeError);
      expect(() =>
        runLegacyVsRealParitySuite({ length: 1 } as unknown as readonly string[]),
      ).toThrow(RangeError);
      expect(() =>
        runLegacyVsRealParitySuite('raw_encounter_entry' as unknown as readonly string[]),
      ).toThrow(RangeError);
      expect(() =>
        runLegacyVsRealParitySuite([Object.create(null) as unknown as string]),
      ).toThrow(RangeError);

      const sparseScenarios: string[] = [];
      sparseScenarios[10_000_000] = 'raw_encounter_entry';
      const t0 = performance.now();
      expect(() => runLegacyVsRealParitySuite(sparseScenarios)).toThrow(RangeError);
      expect(performance.now() - t0).toBeLessThan(20);
    });

    it('[Q10-8] throws RangeError (never TypeError) for null-prototype inputs across boss-bench, sim, live-sim-bench, and parity-check, plus dataset=null and live-sim-bench options=null', () => {
      const np = Object.create(null);
      expect(() => runBossBenchmark({ runs: np })).toThrow(RangeError);
      expect(() => summarizeBossBenchRows([{ fights: np } as unknown as BossBenchRow])).toThrow(RangeError);
      expect(() => simulateRun(CODEX_DATASET, np)).toThrow(RangeError);
      expect(() => simulateRun(CODEX_DATASET, 1, { maxFloor: np })).toThrow(RangeError);
      expect(() => createSimSeedRange(np, 1)).toThrow(RangeError);
      expect(() => createLiveSeedRange(np, 1)).toThrow(RangeError);
      expect(() => simulateRun(null as unknown as CodexDataset, 1)).toThrow(RangeError);
      expect(() => runBatchSimulation(null as unknown as CodexDataset, [1])).toThrow(RangeError);
      expect(() =>
        runStandaloneBattleTrace(null as unknown as CodexDataset, {
          seed: 1,
          floor: 1,
          starterSpeciesIds: ['echo_eave'],
          enemySpeciesId: 'corrode_moss',
          mode: 'normalized_entry',
          actions: [],
        }),
      ).toThrow(RangeError);
      expect(() => simulateLiveRun(np, { maxFloors: 1, maxSteps: 10 })).toThrow(RangeError);
      expect(() =>
        simulateLiveRun(1, { maxFloors: 1, maxSteps: 10, starterSpeciesIds: [np] }),
      ).toThrow(RangeError);
      expect(() =>
        simulateLiveRun(1, null as unknown as Parameters<typeof simulateLiveRun>[1]),
      ).toThrow(RangeError);
      expect(() =>
        runLiveEngineBench([1], null as unknown as Parameters<typeof runLiveEngineBench>[1]),
      ).toThrow(RangeError);
      expect(() => verifyLiveBenchLockstep([np], 1)).toThrow(RangeError);
      expect(() => verifyLiveBenchLockstep([1], np)).toThrow(RangeError);
    });

    it('[Q10c-2] enforces turnOrder=spd speed initiative on switch_active in runStandaloneBattleTrace (faster enemy hits outgoing before switch & cancels switch if outgoing faints)', () => {
      // seal_stele (SPD=8) switching to corrode_moss vs faster corrode_thorn (SPD=14):
      // In src/sim, corrode_thorn acts BEFORE switch_active, damaging seal_stele while leaving corrode_moss at full HP.
      const trace = runStandaloneBattleTrace(CODEX_DATASET, {
        seed: 10006,
        floor: 1,
        starterSpeciesIds: ['seal_stele', 'corrode_moss'],
        enemySpeciesId: 'corrode_thorn',
        mode: 'normalized_entry',
        turnOrder: 'spd',
        actions: [{ type: 'switch_active', partyIndex: 1 }],
      });
      const f0 = trace.frames[0]!;
      const f1 = trace.frames[1]!;
      expect(f1.party[0]!.hp + f1.party[0]!.shield).toBeLessThan(f0.party[0]!.hp + f0.party[0]!.shield);
      expect(f1.party[1]!.hp).toBe(f0.party[1]!.hp);
      expect(f1.activeIndex).toBe(1);

      // If faster enemy KOs outgoing before the switch slot, voluntary switch_active must NOT override forced replacement
      const fastKillerSkill: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10c_oneshot',
        name: '疾斩',
        cost: { type: 'none' },
        target: 'enemy_single',
        effects: [{ kind: 'damage', power: 200 }],
      };
      const slowFragile: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'seal_stele')!,
        id: 'sp_q10c_slow',
        stats: { hp: 20, atk: 10, def: 8, spd: 5 },
        startingShield: 0,
      };
      const benchA: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'corrode_moss')!,
        id: 'sp_q10c_bench_a',
        stats: { hp: 120, atk: 10, def: 10, spd: 10 },
      };
      const benchB: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'ember_candle')!,
        id: 'sp_q10c_bench_b',
        stats: { hp: 120, atk: 10, def: 10, spd: 10 },
      };
      const fastEnemy: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'corrode_thorn')!,
        id: 'sp_q10c_fast_killer',
        stats: { hp: 150, atk: 40, def: 10, spd: 30 },
        skillIds: ['sk_q10c_oneshot', 'sk_q10c_oneshot', 'sk_q10c_oneshot'],
      };
      const koDs: CodexDataset = {
        ...CODEX_DATASET,
        skills: [fastKillerSkill, ...CODEX_DATASET.skills],
        species: [slowFragile, benchA, benchB, fastEnemy, ...CODEX_DATASET.species],
      };
      const koTrace = runStandaloneBattleTrace(koDs, {
        seed: 10006,
        floor: 1,
        starterSpeciesIds: ['sp_q10c_slow', 'sp_q10c_bench_a', 'sp_q10c_bench_b'],
        enemySpeciesId: 'sp_q10c_fast_killer',
        mode: 'normalized_entry',
        turnOrder: 'spd',
        actions: [{ type: 'switch_active', partyIndex: 2 }],
      });
      const koF1 = koTrace.frames[1]!;
      expect(koF1.party[0]!.hp).toBe(0);
      expect(koF1.activeIndex).toBe(1);

      // If outgoing's switch-out dischargeEcho kills the last living enemy, activeIndex & rows must STILL switch
      // (matching src/sim/battle/combat.ts:2177-2189), while incoming on_enter is skipped after victory.
      const echoEnterSkill: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10c_echo_enter',
        name: '入场回响',
        trigger: 'on_enter',
        cost: { type: 'none' },
        target: 'enemy_single',
        effects: [{ kind: 'damage', power: 20, echoRatio: 0.5 }],
      };
      const inEnterChargeSkill: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10c_in_enter_charge',
        name: '入场聚能',
        trigger: 'on_enter',
        cost: { type: 'none' },
        target: 'self',
        effects: [{ kind: 'gain_charge', chargeGain: 2 }],
      };
      const echoOutSp: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'echo_eave')!,
        id: 'sp_q10c_echo_out',
        stats: { hp: 120, atk: 20, def: 10, spd: 20 },
        skillIds: ['sk_q10c_echo_enter', 'corrode_spore', 'corrode_spore'],
      };
      const inSp: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'seal_stele')!,
        id: 'sp_q10c_in_sp',
        stats: { hp: 120, atk: 10, def: 10, spd: 10 },
        startingShield: 0,
        skillIds: ['sk_q10c_in_enter_charge', 'corrode_spore', 'corrode_spore'],
      };
      const fragileEnemy: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'corrode_moss')!,
        id: 'sp_q10c_fragile_enemy',
        stats: { hp: 35, atk: 8, def: 8, spd: 8 },
        startingShield: 0,
      };
      const echoKillDs: CodexDataset = {
        ...CODEX_DATASET,
        skills: [echoEnterSkill, inEnterChargeSkill, ...CODEX_DATASET.skills],
        species: [echoOutSp, inSp, fragileEnemy, ...CODEX_DATASET.species],
        encounters: [
          {
            ...CODEX_DATASET.encounters[0]!,
            id: 'enc_q10c_echo_kill',
            floorMin: 1,
            floorMax: 1,
            kind: 'normal',
            enemies: [{ speciesId: 'sp_q10c_fragile_enemy', row: 'front', levelScale: 1 }],
          },
          ...CODEX_DATASET.encounters,
        ],
      };
      const echoKillTrace = runStandaloneBattleTrace(echoKillDs, {
        seed: 10006,
        floor: 1,
        starterSpeciesIds: ['sp_q10c_echo_out', 'sp_q10c_in_sp'],
        enemySpeciesId: 'sp_q10c_fragile_enemy',
        encounterId: 'enc_q10c_echo_kill',
        mode: 'raw_encounter',
        turnOrder: 'spd',
        actions: [{ type: 'switch_active', partyIndex: 1 }],
      });
      const ekF0 = echoKillTrace.frames[0]!;
      const ekF1 = echoKillTrace.frames[1]!;
      expect(ekF0.phase).toBe('battle');
      expect(ekF0.enemies[0]!.hp).toBeGreaterThan(0);
      expect(ekF1.phase).toBe('explore');
      expect(ekF1.enemies[0]!.hp).toBe(0);
      expect(ekF1.activeIndex).toBe(1);
      expect(ekF1.party[0]!.row).toBe('back');
      expect(ekF1.party[1]!.row).toBe('front');
      // Incoming on_enter gain_charge (+2) must NOT fire after victory (charge remains 1, not 3)
      expect(ekF1.party[1]!.charge).toBe(ekF0.party[1]!.charge);
    });

    it('[Q10c-7] createBatchSimulationAccumulator produces bit-identical BatchReport snapshots to runBatchSimulation', () => {
      const acc = createBatchSimulationAccumulator(CODEX_DATASET, { maxFloor: 5 });
      const seeds10 = createSimSeedRange(10001, 10);
      const seeds20 = createSimSeedRange(10001, 20);
      for (let i = 0; i < 10; i += 1) {
        acc.addRun(simulateRun(CODEX_DATASET, seeds20[i]!, { maxFloor: 5 }));
      }
      expect(acc.count).toBe(10);
      expect(acc.buildReport()).toEqual(runBatchSimulation(CODEX_DATASET, seeds10));
      for (let i = 10; i < 20; i += 1) {
        acc.addRun(simulateRun(CODEX_DATASET, seeds20[i]!, { maxFloor: 5 }));
      }
      expect(acc.count).toBe(20);
      expect(acc.buildReport()).toEqual(runBatchSimulation(CODEX_DATASET, seeds20));
    });

    it('[Q10d-1] validates createBatchSimulationAccumulator.addRun atomically with RangeError (zero partial state corruption or NaN/Infinity poisoning)', () => {
      const acc = createBatchSimulationAccumulator(CODEX_DATASET, { maxFloor: 5 });
      expect(() => acc.addRun(null as unknown as ReturnType<typeof simulateRun>)).toThrow(RangeError);
      expect(acc.count).toBe(0);
      const validRun = simulateRun(CODEX_DATASET, 10001, { maxFloor: 5 });
      expect(() =>
        acc.addRun({ ...validRun, battles: null as unknown as typeof validRun.battles }),
      ).toThrow(RangeError);
      expect(acc.count).toBe(0);
      expect(acc.buildReport().seedCount).toBe(0);
      expect(() =>
        acc.addRun({ ...validRun, floorReached: Number.NaN }),
      ).toThrow(RangeError);
      expect(() =>
        acc.addRun({ ...validRun, totalTurns: Number.POSITIVE_INFINITY }),
      ).toThrow(RangeError);
      expect(acc.count).toBe(0);
      acc.addRun(validRun);
      expect(acc.count).toBe(1);
      expect(Number.isFinite(acc.buildReport().avgFloorReached)).toBe(true);
    });

    it('[Q10d-4] promotes replacement with synced front row immediately when incoming switch_active on_enter dies to enemy on_hit counter', () => {
      const enterHitSkill: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10d_enter_hit',
        name: '入场突击',
        trigger: 'on_enter',
        cost: { type: 'none' },
        target: 'enemy_single',
        effects: [{ kind: 'damage', power: 15 }],
      };
      const counterKillSkill: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10d_counter_kill',
        name: '反震致死',
        trigger: 'on_hit',
        cost: { type: 'none' },
        target: 'enemy_single',
        effects: [{ kind: 'damage', power: 120 }],
      };
      const outSp: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'seal_stele')!,
        id: 'sp_q10d_out',
        stats: { hp: 120, atk: 10, def: 10, spd: 20 },
        startingShield: 0,
      };
      const inFragile: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'corrode_moss')!,
        id: 'sp_q10d_in_fragile',
        stats: { hp: 20, atk: 10, def: 8, spd: 10 },
        startingShield: 0,
        skillIds: ['sk_q10d_enter_hit', 'corrode_spore', 'corrode_spore'],
      };
      const slowEnemy: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'seal_stele')!,
        id: 'sp_q10d_slow_enemy',
        stats: { hp: 200, atk: 30, def: 10, spd: 5 },
        startingShield: 0,
        skillIds: ['sk_q10d_counter_kill', 'corrode_spore', 'corrode_spore'],
      };
      const ds: CodexDataset = {
        ...CODEX_DATASET,
        skills: [enterHitSkill, counterKillSkill, ...CODEX_DATASET.skills],
        species: [outSp, inFragile, slowEnemy, ...CODEX_DATASET.species],
      };
      const trace = runStandaloneBattleTrace(ds, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['sp_q10d_out', 'sp_q10d_in_fragile'],
        enemySpeciesId: 'sp_q10d_slow_enemy',
        mode: 'normalized_entry',
        turnOrder: 'spd',
        actions: [{ type: 'switch_active', partyIndex: 1 }],
      });
      const f1 = trace.frames[1]!;
      expect(f1.party[1]!.hp).toBe(0);
      expect(f1.activeIndex).toBe(0);
      expect(f1.party[0]!.row).toBe('front');
      // Slower enemy must have hit promoted sp_q10d_out after incoming died during on_enter
      expect(f1.party[0]!.hp).toBeLessThan(120);
    });

    it('[Q10d-5] enforces wins+losses+timeouts===fights & ultimate bounds in summarizeBossBenchRows and guards non-array/Symbol/sparse argv in boss-bench parseCliArgs', () => {
      const validRow: BossBenchRow = {
        bossId: 'f3_abyss',
        leadSpeciesId: 'corrode_abyss',
        floor: 3,
        profile: 'blind',
        fights: 10,
        wins: 4,
        losses: 5,
        timeouts: 1,
        winRate: 0.4,
        avgTurns: 5,
        avgPartyDamage: 100,
        avgPartyFainted: 1,
        phase2Rate: 0.5,
        phase3Rate: 0,
        ultimatesTelegraphed: 10,
        ultimatesInterrupted: 6,
        ultimatesUnleashed: 4,
        interruptRate: 0.6,
        rowStateHash: '00000000',
      };
      expect(() => summarizeBossBenchRows([{ ...validRow, fights: 1, wins: 5, losses: 0, timeouts: 0 }])).toThrow(RangeError);
      expect(() => summarizeBossBenchRows([{ ...validRow, fights: 10, wins: 1, losses: 1, timeouts: 1 }])).toThrow(RangeError);
      expect(() => summarizeBossBenchRows([{ ...validRow, ultimatesTelegraphed: 5, ultimatesInterrupted: 4, ultimatesUnleashed: 3 }])).toThrow(RangeError);
      expect(() => parseBossBenchCliArgs(null as unknown as readonly string[])).toThrow(RangeError);
      expect(() => parseBossBenchCliArgs([Symbol('s') as unknown as string])).toThrow(RangeError);
      const sparseArgs: string[] = [];
      sparseArgs[1_000_000] = '--json';
      expect(() => parseBossBenchCliArgs(sparseArgs)).toThrow(RangeError);
    });

    it('[Q10d-6] deduplicates repeated --scenario flags in parseParityCliArgs and guards non-array/Symbol/sparse argv in parity-check & live-sim-bench CLI parsers', () => {
      const repeated = Array(8).fill('raw_encounter_entry').join(',');
      const parsed = parseParityCliArgs([`--scenario=${repeated}`, '--skip-live']);
      expect(parsed.kind).toBe('run');
      if (parsed.kind === 'run') {
        expect(parsed.scenarioIds).toEqual(['raw_encounter_entry']);
        expect(() => runLegacyVsRealParitySuite(parsed.scenarioIds)).not.toThrow();
      }
      const sparseArgs: string[] = [];
      sparseArgs[1_000_000] = '--json';
      expect(() => findUnknownFlags(null as unknown as readonly string[])).toThrow(RangeError);
      expect(() => findUnknownFlags([Symbol('a') as unknown as string])).toThrow(RangeError);
      expect(() => findUnknownFlags(sparseArgs)).toThrow(RangeError);
      expect(() => parseParityCliArgs(null as unknown as readonly string[])).toThrow(RangeError);
      expect(() => findUnknownLiveBenchFlags(null as unknown as readonly string[])).toThrow(RangeError);
      expect(() => findUnknownLiveBenchFlags([Symbol('b') as unknown as string])).toThrow(RangeError);
      expect(() => parseLiveBenchCliArgs(sparseArgs)).toThrow(RangeError);
    });

    it('[Q10e-1] skips post-victory EOT corrode DoT in runStandaloneBattleTrace when slower enemy dies mid-turn', () => {
      const waitSkill: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10e_wait',
        name: '守势',
        cost: { type: 'none' },
        target: 'self',
        effects: [{ kind: 'gain_charge', chargeGain: 1 }],
      };
      const corSkill: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10e_corrode',
        name: '剧蚀',
        element: 'earth',
        cost: { type: 'none' },
        target: 'enemy_single',
        effects: [
          { kind: 'apply_status', status: { statusId: 'corrode', stacks: 5, target: 'target' } },
          { kind: 'damage', power: 10 },
        ],
      };
      const killCounter: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10e_counter_kill',
        name: '反斩',
        trigger: 'on_hit',
        cost: { type: 'none' },
        target: 'enemy_single',
        effects: [{ kind: 'damage', power: 200 }],
      };
      const heroSp: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'seal_stele')!,
        id: 'sp_q10e_hero',
        stats: { hp: 16, atk: 30, def: 8, spd: 20 },
        startingShield: 0,
        skillIds: ['sk_q10e_wait', 'sk_q10e_counter_kill', 'corrode_spore'],
      };
      const slowFoe: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'corrode_moss')!,
        id: 'sp_q10e_foe',
        stats: { hp: 20, atk: 12, def: 6, spd: 5 },
        startingShield: 0,
        skillIds: ['sk_q10e_corrode', 'sk_q10e_corrode', 'sk_q10e_corrode'],
      };
      const ds: CodexDataset = {
        ...CODEX_DATASET,
        skills: [waitSkill, corSkill, killCounter, ...CODEX_DATASET.skills],
        species: [heroSp, slowFoe, ...CODEX_DATASET.species],
      };
      // Hero waits (no damage); slow foe hits hero for ~10 HP and applies 5 corrode;
      // hero survives and kills slow foe via on_hit counter (enemies[0].hp === 0, battle won!).
      // Post-victory EOT corrode DoT (11 dmg) must NOT fire and flip the won battle into gameover.
      const trace = runStandaloneBattleTrace(ds, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['sp_q10e_hero'],
        enemySpeciesId: 'sp_q10e_foe',
        mode: 'normalized_entry',
        turnOrder: 'spd',
        actions: [{ type: 'use_skill', skillIndex: 0 }],
      });
      const f1 = trace.frames[1]!;
      expect(f1.enemies[0]!.hp).toBe(0);
      expect(f1.phase).toBe('explore');
      expect(f1.party[0]!.hp).toBeGreaterThan(0);
    });

    it('[Q10e-1b] skips post-victory EOT corrode DoT when getActivePlayer promotion on_enter passive kills the last enemy', () => {
      const waitSkill: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10e1b_wait',
        name: '守势',
        cost: { type: 'none' },
        target: 'self',
        effects: [{ kind: 'gain_charge', chargeGain: 1 }],
      };
      const corrodePoke: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10e1b_poke',
        name: '蚀击',
        element: 'earth',
        cost: { type: 'none' },
        target: 'enemy_single',
        effects: [
          { kind: 'damage', power: 20 },
          { kind: 'apply_status', status: { statusId: 'corrode', stacks: 5, target: 'target' } },
        ],
      };
      const enterKill: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10e1b_enter_kill',
        name: '入场斩',
        trigger: 'on_enter',
        // Charge 2 ensures Frame-0 on_enter (charge=1) stays dormant until Turn 1 waitSkill grants +1 charge
        cost: { type: 'charge', value: 2 },
        target: 'enemy_single',
        effects: [{ kind: 'damage', power: 200 }],
      };
      // Turn 1: shielded u0 (24 HP, startingShield 25) survives jab + Turn-1 corrode EOT at low HP with 4 corrode left (9 EOT dmg).
      // Turn 2: switch_active(1) to 0-DEF u1 (24 HP) -> slow foe one-shots u1 -> getActivePlayer(ctx) promotes u0 ->
      // u0's on_enter passive kills foe (enemies[0].hp === 0, battle won!).
      // Without re-checking resolvePhase() === 'battle' after getActivePlayer(ctx), post-victory EOT corrode kills u0 (gameover)!
      const u0: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'seal_stele')!,
        id: 'sp_q10e1b_u0',
        stats: { hp: 24, atk: 20, def: 0, spd: 20 },
        startingShield: 25,
        skillIds: ['sk_q10e1b_wait', 'sk_q10e1b_enter_kill', 'corrode_spore'],
      };
      const u1: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'seal_stele')!,
        id: 'sp_q10e1b_u1',
        stats: { hp: 24, atk: 10, def: 0, spd: 20 },
        startingShield: 0,
        skillIds: ['sk_q10e1b_wait', 'sk_q10e1b_wait', 'sk_q10e1b_wait'],
      };
      const foe: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'corrode_moss')!,
        id: 'sp_q10e1b_foe',
        stats: { hp: 55, atk: 20, def: 6, spd: 5 },
        startingShield: 0,
        skillIds: ['sk_q10e1b_poke', 'sk_q10e1b_poke', 'sk_q10e1b_poke'],
      };
      const ds: CodexDataset = {
        ...CODEX_DATASET,
        skills: [waitSkill, corrodePoke, enterKill, ...CODEX_DATASET.skills],
        species: [u0, u1, foe, ...CODEX_DATASET.species],
      };
      // Turn 1: u0 waits -> foe hits u0 (applies 5 corrode) -> EOT corrode ticks u0 down to low HP (4 corrode left = 9 EOT dmg).
      // Turn 2: switch_active(1) to fragile u1 -> foe kills u1 -> getActivePlayer promotes u0 -> u0's on_enter kills foe!
      // Without re-checking resolvePhase() after getActivePlayer(ctx), post-victory EOT corrode kills u0 (phase === 'gameover')!
      const trace = runStandaloneBattleTrace(ds, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['sp_q10e1b_u0', 'sp_q10e1b_u1'],
        enemySpeciesId: 'sp_q10e1b_foe',
        mode: 'normalized_entry',
        turnOrder: 'spd',
        actions: [
          { type: 'use_skill', skillIndex: 0 },
          { type: 'switch_active', partyIndex: 1 },
        ],
      });
      const f2 = trace.frames[2]!;
      expect(f2.enemies[0]!.hp).toBe(0);
      expect(f2.phase).toBe('explore');
      expect(f2.party[0]!.hp).toBeGreaterThan(0);
    });

    it('[Q10e-3] rejects null, non-array, sparse, and non-string argv in parseSimCliArgs in O(1) with RangeError', () => {
      expect(() => parseSimCliArgs(null as unknown as readonly string[])).toThrow(RangeError);
      expect(() => parseSimCliArgs({} as unknown as readonly string[])).toThrow(RangeError);
      expect(() => parseSimCliArgs(new Array(1) as unknown as readonly string[])).toThrow(RangeError);
      expect(() => parseSimCliArgs([Symbol('x') as unknown as string])).toThrow(RangeError);
      expect(() => parseSimCliArgs([Object.create(null) as unknown as string])).toThrow(RangeError);
      expect(() => parseSimCliArgs([42 as unknown as string])).toThrow(RangeError);
      const sparseArgs: string[] = [];
      sparseArgs[10_000_000] = '--single';
      const t0 = performance.now();
      expect(() => parseSimCliArgs(sparseArgs)).toThrow(RangeError);
      expect(performance.now() - t0).toBeLessThan(20);
    });

    it('[Q10e-5] rejects empty scenarioIds array [] in runLegacyVsRealParitySuite with RangeError instead of silently running all 7 scenarios', () => {
      expect(() => runLegacyVsRealParitySuite([])).toThrow(RangeError);
    });

    it('[Q10f-3] snapshots and validates RunResult atomically in createBatchSimulationAccumulator.addRun (zero partial mutation on throwing battle.outcome or second-read getter)', () => {
      const acc = createBatchSimulationAccumulator(CODEX_DATASET, { maxFloor: 5 });
      const baseRun = simulateRun(CODEX_DATASET, 10001, { maxFloor: 1 });

      // 1. Throwing battle.outcome getter must not leave partial seedCount / runHashes mutation
      const badBattle = Object.defineProperty({}, 'outcome', {
        enumerable: true,
        get() {
          throw new Error('BOOM_OUTCOME');
        },
      });
      expect(() => acc.addRun({ ...baseRun, battles: [badBattle as unknown as typeof baseRun.battles[number]] })).toThrow();
      expect(acc.count).toBe(0);
      expect(acc.buildReport().seedCount).toBe(0);

      // 2. Invalid battle.outcome string must throw RangeError with zero partial mutation
      expect(() =>
        acc.addRun({
          ...baseRun,
          battles: [{ ...baseRun.battles[0]!, outcome: 'bogus_outcome' as unknown as 'win' }],
        }),
      ).toThrow(RangeError);
      expect(acc.count).toBe(0);

      // 3. Second-read throwing getter on speciesDamageDealt must never be read twice (snapshot-once semantics)
      let dmgReads = 0;
      const toctouRun = {
        ...baseRun,
        get speciesDamageDealt() {
          dmgReads += 1;
          if (dmgReads > 1) {
            throw new Error('BOOM_SECOND_READ');
          }
          return baseRun.speciesDamageDealt;
        },
      };
      expect(() => acc.addRun(toctouRun)).not.toThrow();
      expect(dmgReads).toBe(1);
      expect(acc.count).toBe(1);
    });

    it('[Q10f-4] validates config.mode, config.turnOrder, and config.encounterId in runStandaloneBattleTrace with RangeError (no BigInt JSON crash or silent fallback)', () => {
      expect(() =>
        runStandaloneBattleTrace(CODEX_DATASET, {
          seed: 1,
          floor: 1,
          starterSpeciesIds: ['echo_eave'],
          enemySpeciesId: 'corrode_moss',
          mode: 'normalized_entry',
          encounterId: 1n as unknown as string,
          actions: [],
        }),
      ).toThrow(RangeError);
      expect(() =>
        runStandaloneBattleTrace(CODEX_DATASET, {
          seed: 1,
          floor: 1,
          starterSpeciesIds: ['echo_eave'],
          enemySpeciesId: 'corrode_moss',
          mode: 'normalized_entry',
          encounterId: '',
          actions: [],
        }),
      ).toThrow(RangeError);
      expect(() =>
        runStandaloneBattleTrace(CODEX_DATASET, {
          seed: 1,
          floor: 1,
          starterSpeciesIds: ['echo_eave'],
          enemySpeciesId: 'corrode_moss',
          mode: 'totally_invalid_mode' as unknown as 'normalized_entry',
          actions: [],
        }),
      ).toThrow(RangeError);
      expect(() =>
        runStandaloneBattleTrace(CODEX_DATASET, {
          seed: 1,
          floor: 1,
          starterSpeciesIds: ['echo_eave'],
          enemySpeciesId: 'corrode_moss',
          mode: 'normalized_entry',
          turnOrder: 'bogus_order' as unknown as 'spd',
          actions: [],
        }),
      ).toThrow(RangeError);
      // Single-read TOCTOU snapshot: getter returning valid string on read 1 and BigInt on read 2+ must not crash
      let encIdReads = 0;
      const toctouConfig = {
        seed: 1,
        floor: 1,
        starterSpeciesIds: ['echo_eave'] as const,
        enemySpeciesId: 'corrode_moss',
        mode: 'normalized_entry' as const,
        turnOrder: 'spd' as const,
        get encounterId() {
          encIdReads += 1;
          return (encIdReads === 1 ? 'enc_q10f_ok' : 1n) as unknown as string;
        },
        actions: [] as const,
      };
      const trace = runStandaloneBattleTrace(CODEX_DATASET, toctouConfig);
      expect(encIdReads).toBe(1);
      expect(trace.encounterId).toBe('enc_q10f_ok');
    });

    it('[Q10f-6] snapshots starterSpeciesIds in a single read in resolveValidatedStarterSpeciesIds (blocks TOCTOU second-read bypass)', () => {
      let reads = 0;
      const toctouArr = ['echo_eave'];
      Object.defineProperty(toctouArr, 0, {
        enumerable: true,
        get() {
          reads += 1;
          return reads === 1 ? 'echo_eave' : 'NONEXISTENT_SPECIES';
        },
      });
      const res = simulateLiveRun(10001, {
        maxFloors: 1,
        maxSteps: 1,
        starterSpeciesIds: toctouArr,
      });
      expect(reads).toBe(1);
      expect(res.stepsTaken).toBeGreaterThanOrEqual(0);

      // Mutating getter pushing extra entries during iteration must not bypass the 1..3 length bound
      const growingArr: string[] = ['echo_eave'];
      Object.defineProperty(growingArr, 0, {
        enumerable: true,
        get() {
          if (growingArr.length < 4) {
            growingArr.push('corrode_moss', 'ember_candle', 'seal_stele');
          }
          return 'echo_eave';
        },
      });
      const res2 = simulateLiveRun(10001, {
        maxFloors: 1,
        maxSteps: 1,
        starterSpeciesIds: growingArr,
      });
      expect(res2.stepsTaken).toBeGreaterThanOrEqual(0);
    });

    it('[Q10g-1] snapshots each action object into a plain clone in runStandaloneBattleTrace (blocks TOCTOU action.type/index mutation)', () => {
      let typeReads = 0;
      let skillIdxReads = 0;
      const toctouAction = {
        get type(): 'use_skill' {
          typeReads += 1;
          return (typeReads === 1 ? 'use_skill' : 'bogus_noop_type') as 'use_skill';
        },
        get skillIndex(): number {
          skillIdxReads += 1;
          return skillIdxReads === 1 ? 0 : 999;
        },
      };
      const trace = runStandaloneBattleTrace(CODEX_DATASET, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['echo_eave'],
        enemySpeciesId: 'corrode_moss',
        mode: 'normalized_entry',
        turnOrder: 'player_first',
        actions: [toctouAction],
      });
      expect(typeReads).toBe(1);
      expect(skillIdxReads).toBe(1);
      expect(trace.steps[0]?.action.type).toBe('use_skill');
      expect(trace.steps[0]?.actionConsumedTurn).toBe(true);
      expect(trace.steps[0]?.actionRejectedReason).toBeNull();
    });

    it('[Q10g-2] snapshots SimRunOptions once in simulateRun and runBatchSimulation (blocks multi-read TOCTOU validation bypass)', () => {
      let bonusReads = 0;
      let maxFloorReads = 0;
      let starterReads = 0;
      const starterArr: [string, string, string] = ['echo_eave', 'corrode_moss', 'ember_candle'];
      Object.defineProperty(starterArr, 0, {
        enumerable: true,
        get() {
          starterReads += 1;
          return starterReads === 1 ? 'echo_eave' : 'NONEXISTENT_SPECIES_ID';
        },
      });
      const toctouOptions = {
        get maxFloor(): number {
          maxFloorReads += 1;
          return maxFloorReads === 1 ? 1 : 99;
        },
        get codexCompletionBonus(): number {
          bonusReads += 1;
          return bonusReads === 1 ? 0 : Number.NaN;
        },
        startingSpeciesIds: starterArr,
      };
      const run = simulateRun(CODEX_DATASET, 10001, toctouOptions);
      expect(maxFloorReads).toBe(1);
      expect(bonusReads).toBe(1);
      expect(starterReads).toBe(1);
      expect(run.floorReached).toBeLessThanOrEqual(1);
      expect(run.startingSpeciesIds).toEqual(['echo_eave', 'corrode_moss', 'ember_candle']);

      let batchBonusReads = 0;
      let batchMaxFloorReads = 0;
      const batchOptions = {
        get maxFloor(): number {
          batchMaxFloorReads += 1;
          return batchMaxFloorReads === 1 ? 1 : 99;
        },
        get codexCompletionBonus(): number {
          batchBonusReads += 1;
          return batchBonusReads === 1 ? 0 : 999;
        },
      };
      const report = runBatchSimulation(CODEX_DATASET, [10001], batchOptions);
      expect(batchMaxFloorReads).toBe(1);
      expect(batchBonusReads).toBe(1);
      expect(report.seedCount).toBe(1);
    });

    it('[Q10g-3] snapshots array lengths and enforces upper bounds in createBatchSimulationAccumulator.addRun (blocks live-push inflation/OOM)', () => {
      const acc = createBatchSimulationAccumulator(CODEX_DATASET, { maxFloor: 5 });
      const baseRun = simulateRun(CODEX_DATASET, 10001, { maxFloor: 1 });
      const b0 = baseRun.battles[0]!;

      // Getter pushing new battles during iteration must NOT exceed the initial snapshotted length (1)
      const winBattle = { ...b0, outcome: 'win' as const };
      const growingBattles = [winBattle];
      Object.defineProperty(growingBattles, 0, {
        enumerable: true,
        get() {
          if (growingBattles.length < 5) {
            growingBattles.push(winBattle);
          }
          return winBattle;
        },
      });
      acc.addRun({ ...baseRun, totalTurns: 10, battles: growingBattles });
      expect(acc.count).toBe(1);
      expect(acc.buildReport().avgTurnsPerBattle).toBe(10);

      // Oversized battles / startingSpeciesIds / acquiredRelicIds must throw RangeError with zero partial mutation
      const hugeBattles = new Array(10_001).fill(b0);
      expect(() => acc.addRun({ ...baseRun, battles: hugeBattles })).toThrow(RangeError);
      const hugeStarters = new Array(1_001).fill('echo_eave');
      expect(() => acc.addRun({ ...baseRun, startingSpeciesIds: hugeStarters })).toThrow(RangeError);
      const hugeRelics = new Array(1_001).fill('relic_bronze_ruler');
      expect(() => acc.addRun({ ...baseRun, acquiredRelicIds: hugeRelics })).toThrow(RangeError);
      expect(acc.count).toBe(1);
    });

    it('[Q10g-7] snapshots CLI argv in a single read across all 4 balance CLI parsers (blocks TOCTOU type-flip TypeError)', () => {
      const makeFlippingArgs = (flag: string): { readonly arr: string[]; reads: () => number } => {
        let count = 0;
        const arr = [flag];
        Object.defineProperty(arr, 0, {
          enumerable: true,
          get() {
            count += 1;
            return (count === 1 ? flag : 12345) as unknown as string;
          },
        });
        return { arr, reads: () => count };
      };

      const simA = makeFlippingArgs('--runs=10');
      const simRes = parseSimCliArgs(simA.arr);
      expect(simA.reads()).toBe(1);
      expect(simRes.kind).toBe('run');

      const parityA = makeFlippingArgs('--verbose');
      const parityRes = parseParityCliArgs(parityA.arr);
      expect(parityA.reads()).toBe(1);
      expect(parityRes.kind).toBe('run');

      const parityUnknownA = makeFlippingArgs('--bogus-flag');
      expect(findUnknownFlags(parityUnknownA.arr)).toEqual(['--bogus-flag']);
      expect(parityUnknownA.reads()).toBe(1);

      const liveA = makeFlippingArgs('--runs=10');
      const liveRes = parseLiveBenchCliArgs(liveA.arr);
      expect(liveA.reads()).toBe(1);
      expect(liveRes.kind).toBe('run');

      const liveUnknownA = makeFlippingArgs('--bogus-live');
      expect(findUnknownLiveBenchFlags(liveUnknownA.arr)).toEqual(['--bogus-live']);
      expect(liveUnknownA.reads()).toBe(1);

      const bossA = makeFlippingArgs('--runs=5');
      const bossRes = parseBossBenchCliArgs(bossA.arr);
      expect(bossA.reads()).toBe(1);
      expect(bossRes.options.runs).toBe(5);
    });

    it('[Q10g-8] keeps every src/sim and tools/balance/sim.ts function line citation in docs/PARITY.md §6 exact', () => {
      const parityDoc = readFileSync(resolve(WORKSPACE_ROOT, 'docs/PARITY.md'), 'utf8');
      const sec6Start = parityDoc.indexOf('## 六、');
      expect(sec6Start).toBeGreaterThan(-1);
      const sec6 = parityDoc.slice(sec6Start);

      const fileCache = new Map<string, readonly string[]>();
      const getLines = (relPath: string): readonly string[] => {
        let lines = fileCache.get(relPath);
        if (lines === undefined) {
          lines = readFileSync(resolve(WORKSPACE_ROOT, relPath), 'utf8').split(/\r?\n/);
          fileCache.set(relPath, lines);
        }
        return lines;
      };

      const simFileMap: Record<string, string> = {
        'combat.ts': 'src/sim/battle/combat.ts',
        'damage.ts': 'src/sim/battle/damage.ts',
        'effects.ts': 'src/sim/battle/effects.ts',
      };

      // Check every `fnName` (`file.ts:NNN`) citation in §6
      const srcSimRegex = /`([A-Za-z0-9_]+)`\s*\(`(combat\.ts|damage\.ts|effects\.ts):(\d+)`\)/g;
      let srcMatches = 0;
      for (const m of sec6.matchAll(srcSimRegex)) {
        srcMatches += 1;
        const fnName = m[1]!;
        const fileKey = m[2]!;
        const lineNum = Number(m[3]!);
        const line = getLines(simFileMap[fileKey]!)[lineNum - 1] ?? '';
        expect(
          line,
          `docs/PARITY.md §6 cites ${fnName} at ${fileKey}:${String(lineNum)}, actual line: ${line}`,
        ).toContain(`function ${fnName}`);
      }
      expect(srcMatches).toBeGreaterThanOrEqual(15);

      // Check every `fnName` (`LNNN`) citation in §6 for tools/balance/sim.ts
      const balSimRegex = /`([A-Za-z0-9_]+)`\s*\(`L(\d+)`\)/g;
      let balMatches = 0;
      for (const m of sec6.matchAll(balSimRegex)) {
        balMatches += 1;
        const fnName = m[1]!;
        const lineNum = Number(m[2]!);
        const line = getLines('tools/balance/sim.ts')[lineNum - 1] ?? '';
        expect(
          line,
          `docs/PARITY.md §6 cites ${fnName} at tools/balance/sim.ts:L${String(lineNum)}, actual line: ${line}`,
        ).toContain(`function ${fnName}`);
      }
      expect(balMatches).toBeGreaterThanOrEqual(15);
    });

    it('[Q10g-11] reads row.floor once, snapshots array lengths, and enforces hasOwnProperty in summarizeBossBenchRows and runBossBenchmark', () => {
      let floorReads = 0;
      const baseRow: BossBenchRow = {
        bossId: 'f3_abyss',
        floor: 3,
        leadSpeciesId: 'corrode_abyss',
        profile: 'counter',
        fights: 1,
        wins: 1,
        losses: 0,
        timeouts: 0,
        winRate: 1,
        avgTurns: 5,
        avgPartyDamage: 10,
        avgPartyFainted: 0,
        phase2Rate: 1,
        phase3Rate: 0,
        ultimatesTelegraphed: 1,
        ultimatesInterrupted: 1,
        ultimatesUnleashed: 0,
        interruptRate: 1,
        rowStateHash: 'deadbeef',
      };
      const toctouRow = {
        ...baseRow,
        get floor(): 3 | 5 {
          floorReads += 1;
          return floorReads === 1 ? 3 : 5;
        },
      };
      const summary = summarizeBossBenchRows([toctouRow]);
      expect(floorReads).toBe(1);
      expect(summary.f5Fights).toBe(0);

      // Live-push getter on rows must NOT exceed snapshotted length (1)
      const growingRows: BossBenchRow[] = [baseRow];
      Object.defineProperty(growingRows, 0, {
        enumerable: true,
        get() {
          if (growingRows.length < 4) {
            growingRows.push(baseRow);
          }
          return baseRow;
        },
      });
      expect(summarizeBossBenchRows(growingRows).totalFights).toBe(1);

      // Oversized rows (> 10_000) must throw RangeError
      expect(() => summarizeBossBenchRows(new Array(10_001).fill(baseRow))).toThrow(RangeError);

      // Live-push getter on bossIds / profiles in runBossBenchmark must NOT bypass initial length snapshot
      const growingBossIds: BossCaseId[] = ['f3_abyss'];
      Object.defineProperty(growingBossIds, 0, {
        enumerable: true,
        get() {
          if (growingBossIds.length < 2) {
            growingBossIds.push('f3_kiln');
          }
          return 'f3_abyss';
        },
      });
      const growingProfiles: BenchProfileId[] = ['counter'];
      Object.defineProperty(growingProfiles, 0, {
        enumerable: true,
        get() {
          if (growingProfiles.length < 2) {
            growingProfiles.push('blind');
          }
          return 'counter';
        },
      });
      const bench = runBossBenchmark({
        runs: 1,
        seed: 20001,
        bossIds: growingBossIds,
        profiles: growingProfiles,
      });
      expect(bench.rows).toHaveLength(1);
    });

    it('[Q10g-12] snapshots array lengths and enforces own-property checks in live-sim-bench and parity-check APIs', () => {
      // 1. Live-push getter on seeds in runLiveEngineBench & verifyLiveBenchLockstep
      const growingSeeds1: number[] = [10001];
      Object.defineProperty(growingSeeds1, 0, {
        enumerable: true,
        get() {
          if (growingSeeds1.length < 3) {
            growingSeeds1.push(10002, 10003);
          }
          return 10001;
        },
      });
      const liveRep = runLiveEngineBench(growingSeeds1, { maxFloors: 1, maxSteps: 1 });
      expect(liveRep.runCount).toBe(1);

      const growingSeeds2: number[] = [10001];
      Object.defineProperty(growingSeeds2, 0, {
        enumerable: true,
        get() {
          if (growingSeeds2.length < 3) {
            growingSeeds2.push(10002, 10003);
          }
          return 10001;
        },
      });
      const lockstepRep = verifyLiveBenchLockstep(growingSeeds2, 1);
      expect(lockstepRep.seeds).toEqual([10001]);

      // 2. Live-push getter on scenarioIds in runLegacyVsRealParitySuite
      const growingScenarios: string[] = ['normalized_basic_attack'];
      Object.defineProperty(growingScenarios, 0, {
        enumerable: true,
        get() {
          if (growingScenarios.length < 2) {
            growingScenarios.push('raw_encounter_entry');
          }
          return 'normalized_basic_attack';
        },
      });
      const parityRep = runLegacyVsRealParitySuite(growingScenarios);
      expect(parityRep.scenarios).toHaveLength(1);

      // 3. Prototype-inherited sparse hole must be rejected via hasOwnProperty (not accepted by `i in arr`)
      const sparseWithProto = new Array<string>(2);
      sparseWithProto[0] = 'echo_eave';
      const sparseScenarios = new Array<string>(2);
      sparseScenarios[0] = 'normalized_basic_attack';
      Object.defineProperty(Array.prototype, 1, {
        value: 'corrode_moss',
        configurable: true,
        writable: true,
      });
      try {
        expect(() =>
          simulateLiveRun(10001, { maxFloors: 1, maxSteps: 1, starterSpeciesIds: sparseWithProto }),
        ).toThrow(RangeError);
        expect(() => runLegacyVsRealParitySuite(sparseScenarios)).toThrow(RangeError);
      } finally {
        delete (Array.prototype as unknown as Record<number, unknown>)[1];
      }
    });

    it('[Q10h-1] clears pendingEchoDamage BEFORE on_break passives in dischargeEcho so echo_knell_ring follow-up echo is preserved (matching src/sim/battle/effects.ts:1165)', () => {
      const waitSkill: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10h1_wait',
        name: '静候',
        trigger: 'active',
        target: 'self',
        cost: { type: 'none' },
        effects: [{ kind: 'shield', power: 1 }],
      };
      const echoAtk: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10h1_atk',
        name: '鸣击',
        trigger: 'active',
        target: 'enemy_single',
        cost: { type: 'none' },
        effects: [{ kind: 'damage', power: 10, echoRatio: 1.0 }],
      };
      const onBreakEcho: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10h1_brk',
        name: '破鸣',
        trigger: 'on_break',
        target: 'enemy_single',
        cost: { type: 'none' },
        effects: [{ kind: 'damage', power: 20, echoRatio: 1.0 }],
      };
      const pUnit: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'echo_eave')!,
        id: 'sp_q10h1_p',
        stats: { hp: 200, atk: 20, def: 10, spd: 20 },
        startingShield: 0,
        skillIds: ['sk_q10h1_atk', 'sk_q10h1_wait', 'sk_q10h1_brk'],
      };
      const eUnit: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'corrode_moss')!,
        id: 'sp_q10h1_e',
        stats: { hp: 200, atk: 5, def: 10, spd: 5 },
        startingShield: 20,
        skillIds: ['sk_q10h1_wait', 'sk_q10h1_wait', 'sk_q10h1_wait'],
      };
      const ds: CodexDataset = {
        ...CODEX_DATASET,
        skills: [waitSkill, echoAtk, onBreakEcho, ...CODEX_DATASET.skills],
        species: [pUnit, eUnit, ...CODEX_DATASET.species],
      };
      // Turn 1: echoAtk chips shield & stores echo; EOT dischargeEcho breaks shield -> triggers onBreakEcho (stores NEW echo).
      // Turn 2: waitSkill deals 0 direct dmg; EOT dischargeEcho MUST discharge the newly queued onBreakEcho damage!
      const trace = runStandaloneBattleTrace(ds, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['sp_q10h1_p'],
        enemySpeciesId: 'sp_q10h1_e',
        mode: 'normalized_entry',
        turnOrder: 'spd',
        actions: [
          { type: 'use_skill', skillIndex: 0 },
          { type: 'use_skill', skillIndex: 1 },
        ],
      });
      const hpAfterTurn1 = trace.frames[1]!.enemies[0]!.hp;
      const hpAfterTurn2 = trace.frames[2]!.enemies[0]!.hp;
      expect(hpAfterTurn1).toBeLessThan(200);
      expect(hpAfterTurn2).toBeLessThan(hpAfterTurn1);
    });

    it('[Q10h-2] re-validates stacks skill cost and recomputes attempt_pact condition/odds after faster enemies act in runStandaloneBattleTrace (turnOrder=spd)', () => {
      // Part A: stacks skill cost lost mid-turn when faster enemy detonates/clears its own corrode stacks
      const applyCorrode: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10h2_apply',
        name: '覆蚀',
        trigger: 'active',
        target: 'enemy_single',
        cost: { type: 'none' },
        effects: [
          { kind: 'damage', power: 5 },
          { kind: 'apply_status', status: { statusId: 'corrode', stacks: 3, target: 'target' } },
        ],
      };
      const spendCorrode: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10h2_spend',
        name: '蚀斩',
        trigger: 'active',
        target: 'enemy_single',
        cost: { type: 'stacks', statusId: 'corrode', value: 2, from: 'target' },
        effects: [{ kind: 'damage', power: 40 }],
      };
      const clearSelfCorrode: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10h2_clear',
        name: '清蚀',
        trigger: 'active',
        target: 'self',
        cost: { type: 'none' },
        effects: [
          {
            kind: 'detonate_status',
            detonate: { statusId: 'corrode', from: 'self', consumeAll: true, powerPerStack: 1, bonusEffect: 'shield' },
          },
        ],
      };
      const waitSkill: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10h2_wait',
        name: '静候',
        trigger: 'active',
        target: 'self',
        cost: { type: 'none' },
        effects: [{ kind: 'shield', power: 1 }],
      };
      const pSlow: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'corrode_moss')!,
        id: 'sp_q10h2_slow',
        stats: { hp: 200, atk: 20, def: 10, spd: 5 },
        startingShield: 0,
        skillIds: ['sk_q10h2_apply', 'sk_q10h2_spend', 'sk_q10h2_wait'],
      };
      const eFast: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'echo_eave')!,
        id: 'sp_q10h2_fast',
        stats: { hp: 200, atk: 10, def: 10, spd: 25 },
        startingShield: 0,
        skillIds: ['sk_q10h2_clear', 'sk_q10h2_clear', 'sk_q10h2_clear'],
      };
      const dsA: CodexDataset = {
        ...CODEX_DATASET,
        skills: [applyCorrode, spendCorrode, clearSelfCorrode, waitSkill, ...CODEX_DATASET.skills],
        species: [pSlow, eFast, ...CODEX_DATASET.species],
      };
      const traceA = runStandaloneBattleTrace(dsA, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['sp_q10h2_slow'],
        enemySpeciesId: 'sp_q10h2_fast',
        mode: 'normalized_entry',
        turnOrder: 'spd',
        actions: [
          { type: 'use_skill', skillIndex: 0 },
          { type: 'use_skill', skillIndex: 1 },
        ],
      });
      // Turn 1: eFast clears (0 stacks), pSlow applies 3 corrode -> EOT decays to 2 stacks.
      // Turn 2: eFast acts first & clears all 2 corrode stacks -> pSlow's stacks-cost spendCorrode MUST skip (enemy HP unchanged)!
      expect(traceA.frames[2]!.enemies[0]!.hp).toBe(traceA.frames[1]!.enemies[0]!.hp);

      // Part B: attempt_pact must re-check bondCondition (hp_below_pct) after faster enemy heals itself above threshold
      const bigHeal: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10h2_heal',
        name: '回春',
        trigger: 'active',
        target: 'self',
        cost: { type: 'none' },
        effects: [{ kind: 'heal', power: 200 }],
      };
      const bigHit: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10h2_hit',
        name: '重击',
        trigger: 'active',
        target: 'enemy_single',
        cost: { type: 'none' },
        effects: [{ kind: 'damage', power: 80 }],
      };
      const eFastHeal: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'echo_eave')!,
        id: 'sp_q10h2_heal_foe',
        rarity: 'rare',
        baseBondRate: 1.0,
        bondCondition: { type: 'hp_below_pct', pct: 60, description: '血量低于60%' },
        stats: { hp: 100, atk: 10, def: 10, spd: 25 },
        startingShield: 0,
        skillIds: ['sk_q10h2_heal', 'sk_q10h2_heal', 'sk_q10h2_heal'],
      };
      const pSlowHit: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'corrode_moss')!,
        id: 'sp_q10h2_hit_p',
        stats: { hp: 200, atk: 20, def: 10, spd: 5 },
        startingShield: 0,
        skillIds: ['sk_q10h2_hit', 'sk_q10h2_wait', 'sk_q10h2_wait'],
      };
      const dsB: CodexDataset = {
        ...CODEX_DATASET,
        skills: [bigHeal, bigHit, waitSkill, ...CODEX_DATASET.skills],
        species: [pSlowHit, eFastHeal, ...CODEX_DATASET.species],
      };
      // Turn 1: eFastHeal heals at full HP, pSlowHit knocks eFastHeal below 60% HP.
      // Turn 2: attempt_pact passes pre-turn check, then eFastHeal acts first and heals back to 100% HP ->
      // pact condition is NO LONGER met mid-turn, so pact MUST NOT succeed (phase stays 'battle', enemy not bonded)!
      const traceB = runStandaloneBattleTrace(dsB, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['sp_q10h2_hit_p'],
        enemySpeciesId: 'sp_q10h2_heal_foe',
        mode: 'normalized_entry',
        turnOrder: 'spd',
        actions: [
          { type: 'use_skill', skillIndex: 0 },
          { type: 'attempt_pact' },
        ],
      });
      expect(traceB.frames[1]!.enemies[0]!.hp).toBeLessThan(60);
      expect(traceB.frames[2]!.enemies[0]!.hp).toBe(100);
      expect(traceB.frames[2]!.phase).toBe('battle');
    });

    it('[Q10i-1] aborts remaining effects, multi-hits, echo queueing, and post-cast chargeGain when caster dies to an on_hit counter (no dead-caster resurrection)', () => {
      const counterSkill: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10i1_counter',
        name: '反刺',
        trigger: 'on_hit',
        target: 'enemy_single',
        cost: { type: 'none' },
        effects: [{ kind: 'damage', power: 200 }],
      };
      const waitSkill: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10i1_wait',
        name: '静候',
        trigger: 'active',
        target: 'self',
        cost: { type: 'none' },
        effects: [{ kind: 'shield', power: 1 }],
      };
      const dmgHealShield: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10i1_combo',
        name: '噬击',
        trigger: 'active',
        target: 'enemy_single',
        cost: { type: 'none' },
        chargeGain: 1,
        effects: [
          { kind: 'damage', power: 10, hits: 3, echoRatio: 1.0 },
          { kind: 'heal', power: 30 },
          { kind: 'shield', power: 15 },
        ],
      };
      const fragileCaster: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'corrode_moss')!,
        id: 'sp_q10i1_p',
        stats: { hp: 30, atk: 20, def: 10, spd: 25 },
        startingShield: 0,
        skillIds: ['sk_q10i1_combo', 'sk_q10i1_wait', 'sk_q10i1_wait'],
      };
      const thornyEnemy: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'echo_eave')!,
        id: 'sp_q10i1_e',
        stats: { hp: 200, atk: 30, def: 10, spd: 5 },
        startingShield: 0,
        skillIds: ['sk_q10i1_wait', 'sk_q10i1_wait', 'sk_q10i1_counter'],
      };
      const ds: CodexDataset = {
        ...CODEX_DATASET,
        skills: [counterSkill, waitSkill, dmgHealShield, ...CODEX_DATASET.skills],
        species: [fragileCaster, thornyEnemy, ...CODEX_DATASET.species],
      };
      const trace = runStandaloneBattleTrace(ds, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['sp_q10i1_p'],
        enemySpeciesId: 'sp_q10i1_e',
        mode: 'normalized_entry',
        turnOrder: 'spd',
        actions: [{ type: 'use_skill', skillIndex: 0 }],
      });
      // After hit 1 triggers lethal on_hit counter, caster MUST stay dead (hp=0, shield=0, charge unchanged=1, phase='gameover')
      // and must NOT land hits 2-3 (enemy took only 1 hit, so hp > 175) or queue echo damage.
      const f1 = trace.frames[1]!;
      expect(f1.phase).toBe('gameover');
      expect(f1.party[0]!.hp).toBe(0);
      expect(f1.party[0]!.shield).toBe(0);
      expect(f1.party[0]!.charge).toBe(1);
      expect(f1.enemies[0]!.hp).toBeGreaterThan(175);
    });

    it('[Q10i-6] preserves depth-2 passive cascades (active -> on_break -> on_hit), aborts strip_shield mid-loop on caster KO, and stops subsequent passives before paying costs', () => {
      // Part A: depth-2 cascade (active enemy_all strip_shield -> on_break dmg -> enemy on_hit lethal counter)
      // must kill caster after enemy[0] breaks and abort strip_shield BEFORE stripping enemy[1].
      const aoeStrip: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10i6_strip',
        name: '裂壁',
        trigger: 'active',
        target: 'enemy_all',
        cost: { type: 'none' },
        effects: [{ kind: 'strip_shield', power: 20 }],
      };
      const onBreakHit: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10i6_brk',
        name: '破袭',
        trigger: 'on_break',
        target: 'enemy_single',
        cost: { type: 'none' },
        effects: [{ kind: 'damage', power: 10 }],
      };
      const lethalCounter: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10i6_cnt',
        name: '绝反',
        trigger: 'on_hit',
        target: 'enemy_single',
        cost: { type: 'none' },
        effects: [{ kind: 'damage', power: 200 }],
      };
      const waitSkill: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10i6_wait',
        name: '静候',
        trigger: 'active',
        target: 'self',
        cost: { type: 'none' },
        chargeGain: 0,
        effects: [{ kind: 'shield', power: 1 }],
      };
      const pStripper: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'corrode_moss')!,
        id: 'sp_q10i6_p',
        stats: { hp: 25, atk: 20, def: 10, spd: 30 },
        startingShield: 0,
        skillIds: ['sk_q10i6_strip', 'sk_q10i6_wait', 'sk_q10i6_brk'],
      };
      const eFront: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'echo_eave')!,
        id: 'sp_q10i6_e0',
        preferredRow: 'front',
        stats: { hp: 200, atk: 30, def: 10, spd: 5 },
        startingShield: 10,
        skillIds: ['sk_q10i6_wait', 'sk_q10i6_wait', 'sk_q10i6_cnt'],
      };
      const eBack: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'echo_eave')!,
        id: 'sp_q10i6_e1',
        preferredRow: 'back',
        stats: { hp: 200, atk: 5, def: 10, spd: 5 },
        startingShield: 25,
        skillIds: ['sk_q10i6_wait', 'sk_q10i6_wait', 'sk_q10i6_wait'],
      };
      const encStrip = {
        id: 'enc_q10i6_strip',
        name: '破盾反刺试炼',
        floorMin: 1,
        floorMax: 1,
        kind: 'normal' as const,
        weight: 10,
        allowEvade: true,
        rewardRelicChoices: 0,
        enemies: [
          { speciesId: 'sp_q10i6_e0', row: 'front' as const, levelScale: 1 },
          { speciesId: 'sp_q10i6_e1', row: 'back' as const, levelScale: 1 },
        ],
      };
      const dsA: CodexDataset = {
        ...CODEX_DATASET,
        skills: [aoeStrip, onBreakHit, lethalCounter, waitSkill, ...CODEX_DATASET.skills],
        species: [pStripper, eFront, eBack, ...CODEX_DATASET.species],
        encounters: [encStrip, ...CODEX_DATASET.encounters],
      };
      const traceA = runStandaloneBattleTrace(dsA, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['sp_q10i6_p'],
        enemySpeciesId: 'sp_q10i6_e0',
        encounterId: 'enc_q10i6_strip',
        mode: 'raw_encounter',
        turnOrder: 'spd',
        actions: [{ type: 'use_skill', skillIndex: 0 }],
      });
      const f1A = traceA.frames[1]!;
      expect(f1A.phase).toBe('gameover');
      expect(f1A.party[0]!.hp).toBe(0);
      expect(f1A.enemies[0]!.shield).toBe(0);
      expect(f1A.enemies[1]!.shield).toBe(25);

      // Part B: two on_turn_end passives — when passive 1 triggers lethal on_hit counter,
      // passive 2 (cost: charge 1) MUST NOT run or deduct charge from the fainted unit.
      const eotPoke: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10i6_eot1',
        name: '尾刺',
        trigger: 'on_turn_end',
        target: 'enemy_single',
        cost: { type: 'none' },
        effects: [{ kind: 'damage', power: 10, pierceShield: true }],
      };
      const eotSpendCharge: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10i6_eot2',
        name: '尾耗',
        trigger: 'on_turn_end',
        target: 'self',
        cost: { type: 'charge', value: 1 },
        effects: [{ kind: 'shield', power: 10 }],
      };
      const pTwoEot: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'corrode_moss')!,
        id: 'sp_q10i6_p2',
        stats: { hp: 25, atk: 20, def: 10, spd: 30 },
        startingShield: 0,
        skillIds: ['sk_q10i6_wait', 'sk_q10i6_eot1', 'sk_q10i6_eot2'],
      };
      const dsB: CodexDataset = {
        ...CODEX_DATASET,
        skills: [eotPoke, eotSpendCharge, lethalCounter, waitSkill, ...CODEX_DATASET.skills],
        species: [pTwoEot, eFront, ...CODEX_DATASET.species],
      };
      const traceB = runStandaloneBattleTrace(dsB, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['sp_q10i6_p2'],
        enemySpeciesId: 'sp_q10i6_e0',
        mode: 'normalized_entry',
        turnOrder: 'spd',
        actions: [{ type: 'use_skill', skillIndex: 0 }],
      });
      const f1B = traceB.frames[1]!;
      expect(f1B.phase).toBe('gameover');
      expect(f1B.party[0]!.hp).toBe(0);
      expect(f1B.party[0]!.charge).toBe(1);
    });

    it('[Q10i-2] snapshots waveHasLivingFront once across enemy_all AoE waves so killing the front enemy does not strip 15% back-row mitigation mid-wave', () => {
      const aoeWater: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10i2_aoe',
        name: '潮涌',
        element: 'water',
        trigger: 'active',
        target: 'enemy_all',
        cost: { type: 'none' },
        effects: [{ kind: 'damage', power: 20 }],
      };
      const waitSkill: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10i2_wait',
        name: '静候',
        trigger: 'active',
        target: 'self',
        cost: { type: 'none' },
        effects: [{ kind: 'shield', power: 1 }],
      };
      const attacker: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'corrode_moss')!,
        id: 'sp_q10i2_p',
        clan: 'seal',
        element: 'water',
        stats: { hp: 200, atk: 20, def: 10, spd: 30 },
        startingShield: 0,
        skillIds: ['sk_q10i2_aoe', 'sk_q10i2_wait', 'sk_q10i2_wait'],
      };
      const frontFragile: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'corrode_moss')!,
        id: 'sp_q10i2_front_low',
        clan: 'seal',
        element: 'water',
        preferredRow: 'front',
        stats: { hp: 5, atk: 5, def: 10, spd: 5 },
        startingShield: 0,
        skillIds: ['sk_q10i2_wait', 'sk_q10i2_wait', 'sk_q10i2_wait'],
      };
      const frontTank: SpeciesDef = {
        ...frontFragile,
        id: 'sp_q10i2_front_hi',
        stats: { hp: 200, atk: 5, def: 10, spd: 5 },
      };
      const backTarget: SpeciesDef = {
        ...frontFragile,
        id: 'sp_q10i2_back',
        preferredRow: 'back',
        stats: { hp: 200, atk: 5, def: 10, spd: 5 },
      };
      const encLow = {
        id: 'enc_q10i2_low',
        name: '潮涌试炼',
        floorMin: 1,
        floorMax: 1,
        kind: 'normal' as const,
        weight: 10,
        allowEvade: true,
        rewardRelicChoices: 0,
        enemies: [
          { speciesId: 'sp_q10i2_front_low', row: 'front' as const, levelScale: 1 },
          { speciesId: 'sp_q10i2_back', row: 'back' as const, levelScale: 1 },
        ],
      };
      const encHi = {
        ...encLow,
        id: 'enc_q10i2_hi',
        enemies: [
          { speciesId: 'sp_q10i2_front_hi', row: 'front' as const, levelScale: 1 },
          { speciesId: 'sp_q10i2_back', row: 'back' as const, levelScale: 1 },
        ],
      };
      const ds: CodexDataset = {
        ...CODEX_DATASET,
        skills: [aoeWater, waitSkill, ...CODEX_DATASET.skills],
        species: [attacker, frontFragile, frontTank, backTarget, ...CODEX_DATASET.species],
        encounters: [encLow, encHi, ...CODEX_DATASET.encounters],
      };
      const traceLow = runStandaloneBattleTrace(ds, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['sp_q10i2_p'],
        enemySpeciesId: 'sp_q10i2_front_low',
        encounterId: 'enc_q10i2_low',
        mode: 'raw_encounter',
        turnOrder: 'spd',
        actions: [{ type: 'use_skill', skillIndex: 0 }],
      });
      const traceHi = runStandaloneBattleTrace(ds, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['sp_q10i2_p'],
        enemySpeciesId: 'sp_q10i2_front_hi',
        encounterId: 'enc_q10i2_hi',
        mode: 'raw_encounter',
        turnOrder: 'spd',
        actions: [{ type: 'use_skill', skillIndex: 0 }],
      });
      const backHpWhenFrontDies = traceLow.frames[1]!.enemies.find((e) => e.speciesId === 'sp_q10i2_back')!.hp;
      const backHpWhenFrontLives = traceHi.frames[1]!.enemies.find((e) => e.speciesId === 'sp_q10i2_back')!.hp;
      expect(backHpWhenFrontDies).toBe(backHpWhenFrontLives);
    });

    it('[Q10i-3] excludes fainted (hp<=0) party members from sameClanCount pact bonus (matching src/sim/battle/combat.ts:1738-1742)', () => {
      const waitSkill: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10i3_wait',
        name: '静候',
        trigger: 'active',
        target: 'self',
        cost: { type: 'none' },
        effects: [{ kind: 'shield', power: 1 }],
      };
      const nukeSkill: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10i3_nuke',
        name: '猛击',
        trigger: 'active',
        target: 'enemy_single',
        cost: { type: 'none' },
        effects: [{ kind: 'damage', power: 100 }],
      };
      const fragileCorrode: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'corrode_moss')!,
        id: 'sp_q10i3_p_cor',
        clan: 'corrode',
        stats: { hp: 10, atk: 10, def: 10, spd: 5 },
        startingShield: 0,
        skillIds: ['sk_q10i3_wait', 'sk_q10i3_wait', 'sk_q10i3_wait'],
      };
      const tankEcho: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'echo_eave')!,
        id: 'sp_q10i3_p_echo',
        clan: 'echo',
        stats: { hp: 200, atk: 10, def: 10, spd: 5 },
        startingShield: 0,
        skillIds: ['sk_q10i3_wait', 'sk_q10i3_wait', 'sk_q10i3_wait'],
      };
      const fastCorrodeEnemy: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'corrode_moss')!,
        id: 'sp_q10i3_e_cor',
        clan: 'corrode',
        rarity: 'common',
        baseBondRate: 0.4,
        baseHostility: 20,
        stats: { hp: 100, atk: 20, def: 10, spd: 30 },
        startingShield: 0,
        skillIds: ['sk_q10i3_nuke', 'sk_q10i3_nuke', 'sk_q10i3_nuke'],
      };
      const ds: CodexDataset = {
        ...CODEX_DATASET,
        skills: [waitSkill, nukeSkill, ...CODEX_DATASET.skills],
        species: [fragileCorrode, tankEcho, fastCorrodeEnemy, ...CODEX_DATASET.species],
      };
      const trace = runStandaloneBattleTrace(ds, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['sp_q10i3_p_cor', 'sp_q10i3_p_echo'],
        enemySpeciesId: 'sp_q10i3_e_cor',
        mode: 'normalized_entry',
        turnOrder: 'spd',
        actions: [{ type: 'use_skill', skillIndex: 0 }],
      });
      // Frame 0: sp_q10i3_p_cor alive -> sameClanCount = 1 (+800bp pact bonus).
      // Frame 1: enemy KOs sp_q10i3_p_cor (hp=0) -> sameClanCount MUST drop to 0 (-800bp)!
      expect(trace.frames[0]!.party[0]!.hp).toBeGreaterThan(0);
      expect(trace.frames[1]!.party[0]!.hp).toBe(0);
      expect(trace.frames[0]!.pactChanceBp).not.toBeNull();
      expect(trace.frames[1]!.pactChanceBp).toBe(trace.frames[0]!.pactChanceBp! - 800);
    });

    it('[Q10j-4] reconciles unpaid stacks cost remainder after partial/non-consumeAll detonate_status (matching src/sim countDetonatedStacksForCost)', () => {
      const gainEmber: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10j4_gain',
        name: '聚薪',
        trigger: 'active',
        target: 'self',
        cost: { type: 'none' },
        effects: [{ kind: 'apply_status', status: { statusId: 'ember', stacks: 3, target: 'self' } }],
      };
      const partialDet: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10j4_det',
        name: '微燃',
        trigger: 'active',
        target: 'enemy_single',
        cost: { type: 'stacks', statusId: 'ember', value: 2, from: 'self' },
        effects: [
          {
            kind: 'detonate_status',
            detonate: { statusId: 'ember', from: 'self', consumeAll: false, powerPerStack: 4, bonusEffect: 'damage' },
          },
        ],
      };
      const waitSkill: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10j4_wait',
        name: '静候',
        trigger: 'active',
        target: 'self',
        cost: { type: 'none' },
        chargeGain: 0,
        effects: [{ kind: 'shield', power: 1 }],
      };
      const pUnit: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'ember_candle')!,
        id: 'sp_q10j4_p',
        stats: { hp: 200, atk: 20, def: 10, spd: 30 },
        startingShield: 0,
        skillIds: ['sk_q10j4_gain', 'sk_q10j4_det', 'sk_q10j4_wait'],
      };
      const eUnit: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'corrode_moss')!,
        id: 'sp_q10j4_e',
        stats: { hp: 300, atk: 5, def: 10, spd: 5 },
        startingShield: 0,
        skillIds: ['sk_q10j4_wait', 'sk_q10j4_wait', 'sk_q10j4_wait'],
      };
      const ds: CodexDataset = {
        ...CODEX_DATASET,
        skills: [gainEmber, partialDet, waitSkill, ...CODEX_DATASET.skills],
        species: [pUnit, eUnit, ...CODEX_DATASET.species],
      };
      // Turn 1: gain 3 ember.
      // Turn 2: cast partialDet (cost: 2 ember, consumeAll: false detonate consumes 1 + 1 unpaid remainder -> leaves 1 ember).
      // Turn 3: casting partialDet again MUST be rejected (insufficient_stacks) and enemy HP MUST NOT drop again!
      const trace = runStandaloneBattleTrace(ds, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['sp_q10j4_p'],
        enemySpeciesId: 'sp_q10j4_e',
        mode: 'normalized_entry',
        turnOrder: 'spd',
        actions: [
          { type: 'use_skill', skillIndex: 0 },
          { type: 'use_skill', skillIndex: 1 },
          { type: 'use_skill', skillIndex: 1 },
        ],
      });
      expect(trace.frames[2]!.enemies[0]!.hp).toBeLessThan(300);
      expect(trace.steps[2]!.actionRejectedReason).toBe('insufficient_stacks');
      expect(trace.steps[2]!.actionConsumedTurn).toBe(false);
      expect(trace.frames[3]!.enemies[0]!.hp).toBe(trace.frames[2]!.enemies[0]!.hp);
    });

    it('[Q10j-5] replays enemy damage and shield_broken events onto gameover frame in projectRealBattleFrame when battle is null', () => {
      const fakeLastBattle = {
        turn: 1,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        pactFactors: { chanceBp: 0, conditionMet: false },
        enemies: [
          {
            uid: 'enemy_0',
            speciesId: 'echo_eave',
            row: 'front',
            hp: 200,
            maxHp: 200,
            atk: 20,
            def: 10,
            spd: 10,
            shield: 10,
            charge: 1,
            weakness: 0,
            hostility: 20,
            statuses: [],
          },
        ],
      };
      const fakeGameoverState = {
        phase: 'gameover',
        battle: null,
        floorHostility: 0,
        party: {
          activeIndex: 0,
          members: [
            {
              uid: 'party_0',
              speciesId: 'corrode_moss',
              row: 'front',
              hp: 0,
              maxHp: 30,
              atk: 20,
              def: 10,
              spd: 25,
              shield: 0,
              charge: 1,
              weakness: 0,
              hostility: 0,
              statuses: [],
            },
          ],
        },
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: 'party_0',
            targetUid: 'enemy_0',
            skillId: 'test_atk',
            damage: 20,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 10,
          },
          { type: 'shield_broken', targetUid: 'enemy_0' },
        ],
      };
      const frame = projectRealBattleFrame(
        fakeGameoverState as unknown as Parameters<typeof projectRealBattleFrame>[0],
        1,
        fakeLastBattle as unknown as Parameters<typeof projectRealBattleFrame>[2],
      );
      expect(frame.phase).toBe('gameover');
      expect(frame.enemyShieldBroken).toBe(true);
      expect(frame.enemies[0]!.shield).toBe(0);
      expect(frame.enemies[0]!.hp).toBe(180);
    });

    it('[Q10j-6] catches throwing Proxy getPrototypeOf traps inside safeFormatValue across all 4 balance tools (throws RangeError, not raw trap Error)', () => {
      const hostileProxy = new Proxy(
        {},
        {
          getPrototypeOf() {
            throw new Error('UNCAUGHT_PROXY_PROTO_TRAP');
          },
        },
      );
      expect(() => createSimSeedRange(hostileProxy as unknown as number, 1)).toThrow(RangeError);
      expect(() => runBossBenchmark({ runs: hostileProxy as unknown as number })).toThrow(RangeError);
      expect(() =>
        verifyLiveBenchLockstep([10001], hostileProxy as unknown as number),
      ).toThrow(RangeError);
      expect(() =>
        runLiveEngineBench([10001], { maxFloors: hostileProxy as unknown as number }),
      ).toThrow(RangeError);
    });

    it('[Q10k-3] records mid-turn stacks_lost_mid_turn and pact_condition_invalidated_mid_turn rejection reasons in runStandaloneBattleTrace', () => {
      const waitSkill: SkillDef = {
        id: 'sk_q10k3_wait',
        name: '静息',
        clan: 'echo',
        element: 'metal',
        trigger: 'active',
        target: 'self',
        cost: { type: 'none' },
        effects: [{ kind: 'shield', power: 1 }],
        tags: [],
        description: '静息。',
      };
      const heavyHit: SkillDef = {
        id: 'sk_q10k3_hit',
        name: '重击',
        clan: 'echo',
        element: 'metal',
        trigger: 'active',
        target: 'enemy_single',
        cost: { type: 'none' },
        effects: [{ kind: 'damage', power: 60 }],
        tags: [],
        description: '造成伤害。',
      };
      const enemySelfHeal: SkillDef = {
        id: 'sk_q10k3_heal',
        name: '回生',
        clan: 'echo',
        element: 'metal',
        trigger: 'active',
        target: 'self',
        cost: { type: 'none' },
        effects: [{ kind: 'heal', power: 80 }],
        tags: [],
        description: '回复生命。',
      };
      const slowPlayer: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'corrode_moss')!,
        id: 'sp_q10k3_p',
        stats: { hp: 200, atk: 30, def: 10, spd: 5 },
        startingShield: 0,
        skillIds: ['sk_q10k3_hit', 'sk_q10k3_wait', 'sk_q10k3_wait'],
      };
      const fastRareEnemy: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.rarity === 'rare')!,
        id: 'sp_q10k3_e',
        stats: { hp: 100, atk: 5, def: 5, spd: 40 },
        startingShield: 0,
        bondCondition: { type: 'hp_below_pct', pct: 50, description: '生命低于半数后可结契。' },
        skillIds: ['sk_q10k3_heal', 'sk_q10k3_heal', 'sk_q10k3_heal'],
      };
      // Also test stacks_lost_mid_turn: player applies ember to enemy on T1, T2 queues target-ember stacks skill,
      // but faster enemy detonates/clears its own ember before player's speed slot.
      const applyEnemyEmber: SkillDef = {
        id: 'sk_q10k3_apply_ember',
        name: '附烬',
        clan: 'ember',
        element: 'fire',
        trigger: 'active',
        target: 'enemy_single',
        cost: { type: 'none' },
        effects: [{ kind: 'apply_status', status: { statusId: 'ember', stacks: 2, target: 'target' } }],
        tags: [],
        description: '施加余烬。',
      };
      const spendEnemyEmber: SkillDef = {
        id: 'sk_q10k3_spend_ember',
        name: '引烬',
        clan: 'ember',
        element: 'fire',
        trigger: 'active',
        target: 'enemy_single',
        cost: { type: 'stacks', statusId: 'ember', value: 2, from: 'target' },
        effects: [{ kind: 'damage', power: 30 }],
        tags: [],
        description: '消耗目标余烬造成伤害。',
      };
      const enemyPurgeSelfEmber: SkillDef = {
        id: 'sk_q10k3_purge_ember',
        name: '散烬',
        clan: 'ember',
        element: 'fire',
        trigger: 'active',
        target: 'self',
        cost: { type: 'none' },
        effects: [
          {
            kind: 'detonate_status',
            detonate: { statusId: 'ember', from: 'self', powerPerStack: 1, consumeAll: true, bonusEffect: 'shield' },
          },
        ],
        tags: [],
        description: '清散自身余烬化为护盾。',
      };
      const slowEmberPlayer: SpeciesDef = {
        ...slowPlayer,
        id: 'sp_q10k3_p2',
        skillIds: ['sk_q10k3_apply_ember', 'sk_q10k3_spend_ember', 'sk_q10k3_wait'],
      };
      const fastEmberEnemy: SpeciesDef = {
        ...fastRareEnemy,
        id: 'sp_q10k3_e2',
        skillIds: ['sk_q10k3_purge_ember', 'sk_q10k3_purge_ember', 'sk_q10k3_purge_ember'],
      };
      const ds: CodexDataset = {
        ...CODEX_DATASET,
        skills: [
          waitSkill,
          heavyHit,
          enemySelfHeal,
          applyEnemyEmber,
          spendEnemyEmber,
          enemyPurgeSelfEmber,
          ...CODEX_DATASET.skills,
        ],
        species: [slowPlayer, fastRareEnemy, slowEmberPlayer, fastEmberEnemy, ...CODEX_DATASET.species],
      };

      // Case 1: pact_condition_invalidated_mid_turn
      // T1: fast enemy heals (still 100/100), slow player hits for >50 dmg -> enemy drops <50% HP.
      // T2: player queues attempt_pact (valid at turn start), fast enemy heals back to 100/100 first!
      const pactTrace = runStandaloneBattleTrace(ds, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['sp_q10k3_p'],
        enemySpeciesId: 'sp_q10k3_e',
        mode: 'normalized_entry',
        turnOrder: 'spd',
        actions: [{ type: 'use_skill', skillIndex: 0 }, { type: 'attempt_pact' }],
      });
      expect(pactTrace.frames[1]!.enemies[0]!.hp).toBeLessThan(50);
      expect(pactTrace.frames[2]!.enemies[0]!.hp).toBe(100);
      expect(pactTrace.steps[1]!.actionConsumedTurn).toBe(true);
      expect(pactTrace.steps[1]!.actionRejectedReason).toBe('pact_condition_invalidated_mid_turn');

      // Case 2: stacks_lost_mid_turn
      // T1: fast enemy purges (0 ember), slow player applies 2 ember to enemy.
      // T2: player queues spendEnemyEmber (cost 2 target ember, affordable at turn start), fast enemy purges self ember first!
      const stacksTrace = runStandaloneBattleTrace(ds, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['sp_q10k3_p2'],
        enemySpeciesId: 'sp_q10k3_e2',
        mode: 'normalized_entry',
        turnOrder: 'spd',
        actions: [
          { type: 'use_skill', skillIndex: 0 },
          { type: 'use_skill', skillIndex: 1 },
        ],
      });
      expect(stacksTrace.steps[1]!.actionConsumedTurn).toBe(true);
      expect(stacksTrace.steps[1]!.actionRejectedReason).toBe('stacks_lost_mid_turn');
      expect(stacksTrace.frames[2]!.enemies[0]!.hp).toBe(100);
    });

    it('[Q10k-4] ticks corrode DoT and decays transient debuffs on living bench party members at end of turn in runStandaloneBattleTrace', () => {
      const waitSkill: SkillDef = {
        id: 'sk_q10k4_wait',
        name: '静息',
        clan: 'echo',
        element: 'metal',
        trigger: 'active',
        target: 'self',
        cost: { type: 'none' },
        effects: [{ kind: 'shield', power: 0 as unknown as number }],
        tags: [],
        description: '静息。',
      };
      const applyCorrode3: SkillDef = {
        id: 'sk_q10k4_corrode',
        name: '蚀息',
        clan: 'corrode',
        element: 'wood',
        trigger: 'active',
        target: 'enemy_single',
        cost: { type: 'none' },
        effects: [{ kind: 'apply_status', status: { statusId: 'corrode', stacks: 3, target: 'target' } }],
        tags: [],
        description: '施加蚀毒。',
      };
      const noopHeal: SkillDef = {
        id: 'sk_q10k4_noop',
        name: '凝神',
        clan: 'echo',
        element: 'metal',
        trigger: 'active',
        target: 'self',
        cost: { type: 'none' },
        effects: [{ kind: 'gain_charge', chargeGain: 1 }],
        tags: [],
        description: '获得蓄力。',
      };
      const pA: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'corrode_moss')!,
        id: 'sp_q10k4_pa',
        stats: { hp: 120, atk: 15, def: 20, spd: 30 },
        startingShield: 0,
        skillIds: ['sk_q10k4_noop', 'sk_q10k4_noop', 'sk_q10k4_noop'],
      };
      const pB: SpeciesDef = {
        ...pA,
        id: 'sp_q10k4_pb',
        stats: { hp: 120, atk: 15, def: 20, spd: 30 },
      };
      const eCorrode: SpeciesDef = {
        ...pA,
        id: 'sp_q10k4_e',
        stats: { hp: 200, atk: 5, def: 10, spd: 5 },
        skillIds: ['sk_q10k4_corrode', 'sk_q10k4_noop', 'sk_q10k4_noop'],
      };
      const ds: CodexDataset = {
        ...CODEX_DATASET,
        skills: [waitSkill, applyCorrode3, noopHeal, ...CODEX_DATASET.skills],
        species: [pA, pB, eCorrode, ...CODEX_DATASET.species],
      };
      // T1: pA uses noop, enemy applies 3 corrode to pA; EOT T1 ticks 3 corrode on active pA (round(9*0.75)=7 dmg -> hp=113, corrode 3->2, def=17).
      // T2: player switches to pB (benching pA with 2 corrode); EOT T2 MUST tick 2 corrode on benched pA (round(6*0.75)=5 dmg -> hp=108, corrode 2->1, def=19).
      const trace = runStandaloneBattleTrace(ds, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['sp_q10k4_pa', 'sp_q10k4_pb'],
        enemySpeciesId: 'sp_q10k4_e',
        mode: 'normalized_entry',
        turnOrder: 'spd',
        actions: [{ type: 'use_skill', skillIndex: 0 }, { type: 'switch_active', partyIndex: 1 }],
      });
      expect(trace.frames[1]!.party[0]!.hp).toBe(113);
      expect(trace.frames[1]!.party[0]!.def).toBe(17);
      expect(trace.frames[2]!.party[0]!.hp).toBe(108);
      expect(trace.frames[2]!.party[0]!.def).toBe(19);
    });

    it('[Q10k-5] does not consume detonate_status stacks on dead targets when bonus !== shield in strictLiveParity', () => {
      const gainEmber3: SkillDef = {
        id: 'sk_q10k5_gain',
        name: '聚烬',
        clan: 'ember',
        element: 'fire',
        trigger: 'active',
        target: 'self',
        cost: { type: 'none' },
        effects: [{ kind: 'apply_status', status: { statusId: 'ember', stacks: 3, target: 'self' } }],
        tags: [],
        description: '获得余烬。',
      };
      const killThenDetonate: SkillDef = {
        id: 'sk_q10k5_kill_det',
        name: '先斩后引',
        clan: 'ember',
        element: 'fire',
        trigger: 'active',
        target: 'enemy_single',
        cost: { type: 'none' },
        effects: [
          { kind: 'damage', power: 80 },
          {
            kind: 'detonate_status',
            detonate: { statusId: 'ember', from: 'self', powerPerStack: 10, consumeAll: true, bonusEffect: 'damage' },
          },
        ],
        tags: [],
        description: '先击杀目标再引爆余烬。',
      };
      const probeEmber3: SkillDef = {
        id: 'sk_q10k5_probe',
        name: '三烬验真',
        clan: 'ember',
        element: 'fire',
        trigger: 'active',
        target: 'enemy_single',
        cost: { type: 'stacks', statusId: 'ember', value: 3, from: 'self' },
        effects: [{ kind: 'damage', power: 20 }],
        tags: [],
        description: '消耗三层余烬造成伤害。',
      };
      const waitSkill: SkillDef = {
        id: 'sk_q10k5_wait',
        name: '静息',
        clan: 'echo',
        element: 'metal',
        trigger: 'active',
        target: 'self',
        cost: { type: 'none' },
        effects: [{ kind: 'gain_charge', chargeGain: 1 }],
        tags: [],
        description: '获得蓄力。',
      };
      const pUnit: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'corrode_moss')!,
        id: 'sp_q10k5_p',
        stats: { hp: 200, atk: 25, def: 10, spd: 30 },
        startingShield: 0,
        skillIds: ['sk_q10k5_gain', 'sk_q10k5_kill_det', 'sk_q10k5_probe'],
      };
      const eWeak: SpeciesDef = {
        ...pUnit,
        id: 'sp_q10k5_eweak',
        stats: { hp: 20, atk: 5, def: 5, spd: 5 },
        skillIds: ['sk_q10k5_wait', 'sk_q10k5_wait', 'sk_q10k5_wait'],
      };
      const eTank: SpeciesDef = {
        ...eWeak,
        id: 'sp_q10k5_etank',
        stats: { hp: 300, atk: 5, def: 10, spd: 5 },
      };
      const encTwo: CodexDataset['encounters'][number] = {
        id: 'enc_q10k5',
        name: '双敌试炼',
        kind: 'normal',
        floorMin: 1,
        floorMax: 1,
        weight: 10,
        enemies: [
          { speciesId: 'sp_q10k5_eweak', row: 'front', levelScale: 1, extraShield: 0 },
          { speciesId: 'sp_q10k5_etank', row: 'back', levelScale: 1, extraShield: 0 },
        ],
        allowEvade: true,
        rewardRelicChoices: 0,
      };
      // Case 2: target-detonate (bonus: 'damage' vs bonus: 'shield') on dead enemy
      // Apply 2 corrode to both enemies on T1; on T2 kill eWeak (front) then detonate target corrode (enemy_all):
      // - bonus: 'damage' must NOT consume corrode on dead eWeak (def stays corroded) while still detonating living eTank
      // - bonus: 'shield' MUST still harvest corrode from newly-KO'd eWeak (granting shield from both eWeak + eTank)
      const applyCorrodeAll: SkillDef = {
        id: 'sk_q10k5_corrode_all',
        name: '漫蚀',
        clan: 'corrode',
        element: 'wood',
        trigger: 'active',
        target: 'enemy_all',
        cost: { type: 'none' },
        effects: [{ kind: 'apply_status', status: { statusId: 'corrode', stacks: 2, target: 'enemy_all' } }],
        tags: [],
        description: '对全体施加蚀毒。',
      };
      const killThenTargetDetDmg: SkillDef = {
        id: 'sk_q10k5_tdet_dmg',
        name: '斩蚀引爆',
        clan: 'corrode',
        element: 'wood',
        trigger: 'active',
        target: 'enemy_all',
        cost: { type: 'none' },
        effects: [
          { kind: 'damage', power: 80 },
          {
            kind: 'detonate_status',
            detonate: { statusId: 'corrode', from: 'target', powerPerStack: 10, consumeAll: true, bonusEffect: 'damage' },
          },
        ],
        tags: [],
        description: '先击杀前排再引爆目标蚀毒。',
      };
      const killThenTargetDetShield: SkillDef = {
        id: 'sk_q10k5_tdet_sh',
        name: '斩蚀化盾',
        clan: 'corrode',
        element: 'wood',
        trigger: 'active',
        target: 'enemy_all',
        cost: { type: 'none' },
        effects: [
          { kind: 'damage', power: 80 },
          {
            kind: 'detonate_status',
            detonate: { statusId: 'corrode', from: 'target', powerPerStack: 5, consumeAll: true, bonusEffect: 'shield' },
          },
        ],
        tags: [],
        description: '先击杀前排再化目标蚀毒为护盾。',
      };
      const pTargetDet: SpeciesDef = {
        ...pUnit,
        id: 'sp_q10k5_ptdet',
        skillIds: ['sk_q10k5_corrode_all', 'sk_q10k5_tdet_dmg', 'sk_q10k5_tdet_sh'],
      };
      const ds: CodexDataset = {
        ...CODEX_DATASET,
        skills: [
          gainEmber3,
          killThenDetonate,
          probeEmber3,
          waitSkill,
          applyCorrodeAll,
          killThenTargetDetDmg,
          killThenTargetDetShield,
          ...CODEX_DATASET.skills,
        ],
        species: [pUnit, pTargetDet, eWeak, eTank, ...CODEX_DATASET.species],
        encounters: [encTwo, ...CODEX_DATASET.encounters],
      };
      // Case 1 (det.from === 'self'): T1 gain 3 ember; T2 killThenDetonate kills eWeak on effect 0 -> effect 1 must NOT wipe self ember on dead target!
      // T3: probeEmber3 (cost 3 self ember) on remaining eTank MUST succeed (actionRejectedReason === null, eTank.hp < 300).
      const trace = runStandaloneBattleTrace(ds, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['sp_q10k5_p'],
        enemySpeciesId: 'sp_q10k5_eweak',
        encounterId: 'enc_q10k5',
        mode: 'raw_encounter',
        turnOrder: 'spd',
        actions: [
          { type: 'use_skill', skillIndex: 0 },
          { type: 'use_skill', skillIndex: 1 },
          { type: 'use_skill', skillIndex: 2 },
        ],
      });
      expect(trace.frames[2]!.enemies[0]!.hp).toBe(0);
      expect(trace.steps[2]!.actionRejectedReason).toBeNull();
      expect(trace.frames[3]!.enemies[1]!.hp).toBeLessThan(300);

      // Case 2a (det.from === 'target', bonus === 'damage'): dead eWeak keeps its remaining 1 corrode stack (def < 5, specifically 4) instead of being wiped to 0 (def 5)
      const traceTargetDmg = runStandaloneBattleTrace(ds, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['sp_q10k5_ptdet'],
        enemySpeciesId: 'sp_q10k5_eweak',
        encounterId: 'enc_q10k5',
        mode: 'raw_encounter',
        turnOrder: 'spd',
        actions: [
          { type: 'use_skill', skillIndex: 0 },
          { type: 'use_skill', skillIndex: 1 },
        ],
      });
      expect(traceTargetDmg.frames[2]!.enemies[0]!.hp).toBe(0);
      expect(traceTargetDmg.frames[2]!.enemies[0]!.def).toBe(4);
      // Living eTank had its corrode detonated (0 stacks -> full def 10)
      expect(traceTargetDmg.frames[2]!.enemies[1]!.def).toBe(10);

      // Case 2b (det.from === 'target', bonus === 'shield'): newly-KO'd eWeak IS still harvested for shield (eWeak def back to 5, shield harvested from BOTH enemies)
      const traceTargetSh = runStandaloneBattleTrace(ds, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['sp_q10k5_ptdet'],
        enemySpeciesId: 'sp_q10k5_eweak',
        encounterId: 'enc_q10k5',
        mode: 'raw_encounter',
        turnOrder: 'spd',
        actions: [
          { type: 'use_skill', skillIndex: 0 },
          { type: 'use_skill', skillIndex: 2 },
        ],
      });
      expect(traceTargetSh.frames[2]!.enemies[0]!.hp).toBe(0);
      expect(traceTargetSh.frames[2]!.enemies[0]!.def).toBe(5);
      expect(traceTargetSh.frames[2]!.party[0]!.shield).toBeGreaterThanOrEqual(10);
    });

    it('[Q10k-6] preserves unpierced shield on pierceShield unit_fainted and replays weakness_applied/status_applied on gameover frame', () => {
      const fakeLastBattle = {
        turn: 1,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        pactFactors: { chanceBp: 0, conditionMet: false },
        enemies: [
          {
            uid: 'enemy_0',
            speciesId: 'echo_eave',
            row: 'front',
            hp: 20,
            maxHp: 20,
            atk: 20,
            def: 10,
            spd: 10,
            shield: 15,
            charge: 1,
            weakness: 0,
            hostility: 20,
            statuses: [],
          },
          {
            uid: 'enemy_1',
            speciesId: 'corrode_moss',
            row: 'back',
            hp: 200,
            maxHp: 200,
            atk: 40,
            def: 20,
            spd: 15,
            shield: 0,
            charge: 1,
            weakness: 0,
            hostility: 20,
            statuses: [],
          },
        ],
      };
      const fakeGameoverState = {
        phase: 'gameover',
        battle: null,
        floorHostility: 0,
        party: {
          activeIndex: 0,
          members: [
            {
              uid: 'party_0',
              speciesId: 'corrode_moss',
              row: 'front',
              hp: 0,
              maxHp: 30,
              atk: 20,
              def: 10,
              spd: 25,
              shield: 0,
              charge: 1,
              weakness: 0,
              hostility: 0,
              statuses: [],
            },
          ],
        },
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: 'party_0',
            targetUid: 'enemy_0',
            skillId: 'pierce_ko',
            damage: 20,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
          { type: 'unit_fainted', uid: 'enemy_0', side: 'enemy' },
          { type: 'weakness_applied', targetUid: 'enemy_1', stacks: 2, totalWeakness: 2 },
          { type: 'status_applied', targetUid: 'enemy_1', statusId: 'corrode', stacks: 2 },
          { type: 'status_applied', targetUid: 'enemy_1', statusId: 'seal', stacks: 4 },
        ],
      };
      const frame = projectRealBattleFrame(
        fakeGameoverState as unknown as Parameters<typeof projectRealBattleFrame>[0],
        1,
        fakeLastBattle as unknown as Parameters<typeof projectRealBattleFrame>[2],
      );
      expect(frame.phase).toBe('gameover');
      // pierceShield KO preserves remaining shield (15), matching src/sim & sim.ts
      expect(frame.enemies[0]!.hp).toBe(0);
      expect(frame.enemies[0]!.shield).toBe(15);
      // weakness_applied + corrode (def 20 -> 17) + seal 4 (spd 15 -> 13) replayed on surviving enemy
      expect(frame.enemies[1]!.weakness).toBe(2);
      expect(frame.enemies[1]!.def).toBe(17);
      expect(frame.enemies[1]!.spd).toBe(13);
    });

    it('[Q10l-1] clamps unit charge at DEFAULT_MAX_CHARGE=4 in runStandaloneBattleTrace (strictLiveParity)', () => {
      const trace = runStandaloneBattleTrace(CODEX_DATASET, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['corrode_moss'],
        enemySpeciesId: 'corrode_moss',
        mode: 'normalized_entry',
        turnOrder: 'spd',
        actions: [
          { type: 'use_skill', skillIndex: 0 },
          { type: 'use_skill', skillIndex: 0 },
          { type: 'use_skill', skillIndex: 0 },
          { type: 'use_skill', skillIndex: 0 },
        ],
      });
      // Starts at charge=1; +1/turn caps at 4 on T3 and stays 4 on T4 (matching src/sim DEFAULT_MAX_CHARGE=4)
      expect(trace.frames[3]!.party[0]!.charge).toBe(4);
      expect(trace.frames[4]!.party[0]!.charge).toBe(4);
    });

    it('[Q10l-2] protects same-turn cooldowns from immediate EOT decay and ticks bench unit cooldowns in runStandaloneBattleTrace', () => {
      // 2a: echo_well skill[2] is echo_lullaby (cooldown: 2).
      // Cast on T1 -> blocked on T2 (cd=2) AND T3 (cd=1), ready on T4 (matching src/sim advanceSkillCooldownsBatch).
      const traceSameTurn = runStandaloneBattleTrace(CODEX_DATASET, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['echo_well'],
        enemySpeciesId: 'seal_stele',
        mode: 'normalized_entry',
        turnOrder: 'spd',
        actions: [
          { type: 'use_skill', skillIndex: 2 },
          { type: 'use_skill', skillIndex: 0 },
          { type: 'use_skill', skillIndex: 2 },
        ],
      });
      expect(traceSameTurn.steps[0]!.actionRejectedReason).toBeNull();
      expect(traceSameTurn.steps[1]!.actionRejectedReason).toBeNull();
      expect(traceSameTurn.steps[2]!.actionRejectedReason).toBe('skill_on_cooldown');
      expect(traceSameTurn.steps[2]!.actionConsumedTurn).toBe(false);

      // 2b: cooldown: 3 skill cast on T1 -> switched to bench T2, ally acts T3, switched back T4 -> ready on T5 (cd ticked while benched)
      const cd3Skill: SkillDef = {
        id: 'sk_q10l2_cd3',
        name: '三息印',
        clan: 'seal',
        element: 'earth',
        trigger: 'active',
        target: 'self',
        cost: { type: 'cooldown', value: 3 },
        effects: [{ kind: 'shield', power: 5 }],
        tags: [],
        description: '冷却三回合凝盾。',
      };
      const waitSkill: SkillDef = {
        id: 'sk_q10l2_wait',
        name: '静息',
        clan: 'seal',
        element: 'earth',
        trigger: 'active',
        target: 'self',
        cost: { type: 'none' },
        effects: [{ kind: 'shield', power: 1 }],
        tags: [],
        description: '静息。',
      };
      const pA: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'seal_stele')!,
        id: 'sp_q10l2_pa',
        stats: { hp: 200, atk: 10, def: 20, spd: 30 },
        startingShield: 0,
        skillIds: ['sk_q10l2_cd3', 'sk_q10l2_wait', 'sk_q10l2_wait'],
      };
      const pB: SpeciesDef = { ...pA, id: 'sp_q10l2_pb', skillIds: ['sk_q10l2_wait', 'sk_q10l2_wait', 'sk_q10l2_wait'] };
      const eDummy: SpeciesDef = { ...pB, id: 'sp_q10l2_e', stats: { hp: 300, atk: 5, def: 10, spd: 5 } };
      const ds: CodexDataset = {
        ...CODEX_DATASET,
        skills: [cd3Skill, waitSkill, ...CODEX_DATASET.skills],
        species: [pA, pB, eDummy, ...CODEX_DATASET.species],
      };
      const traceBenchCd = runStandaloneBattleTrace(ds, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['sp_q10l2_pa', 'sp_q10l2_pb'],
        enemySpeciesId: 'sp_q10l2_e',
        mode: 'normalized_entry',
        turnOrder: 'spd',
        actions: [
          { type: 'use_skill', skillIndex: 0 }, // T1: apply cd=3 (EOT T1 skips newlyApplied -> still 3)
          { type: 'switch_active', partyIndex: 1 }, // T2: switch to pB (EOT T2: pA cd 3 -> 2 on bench)
          { type: 'use_skill', skillIndex: 0 }, // T3: pB acts (EOT T3: pA cd 2 -> 1 on bench)
          { type: 'switch_active', partyIndex: 0 }, // T4: switch back to pA (EOT T4: pA cd 1 -> 0)
          { type: 'use_skill', skillIndex: 0 }, // T5: pA recasts cd3Skill -> MUST succeed!
        ],
      });
      expect(traceBenchCd.steps[4]!.actionRejectedReason).toBeNull();
      expect(traceBenchCd.steps[4]!.actionConsumedTurn).toBe(true);
    });

    it('[Q10l-3] promotes surviving back-row enemy to front row via syncEnemyRows when front enemy faints in runStandaloneBattleTrace', () => {
      const trace = runStandaloneBattleTrace(CODEX_DATASET, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['ember_brazier', 'corrode_moss', 'ember_candle'],
        enemySpeciesId: 'corrode_moss',
        encounterId: 'enc_f1_moss_candle',
        mode: 'raw_encounter',
        turnOrder: 'spd',
        actions: [
          { type: 'use_skill', skillIndex: 0 },
          { type: 'use_skill', skillIndex: 0 },
        ],
      });
      expect(trace.frames[0]!.enemies[1]!.row).toBe('back');
      expect(trace.frames[2]!.enemies[0]!.hp).toBe(0);
      expect(trace.frames[2]!.enemies[1]!.hp).toBeGreaterThan(0);
      expect(trace.frames[2]!.enemies[1]!.row).toBe('front');

      // Blocker 1 guard: nested depth>0 on_break passive during an enemy_all AoE wave must NOT promote E1 to 'front'
      // before E1 takes its AoE hit (preserving E1's 15% back-row mitigation matching live src/sim: E1.hp === 64, not 58).
      const aoeWaveSkill: SkillDef = {
        id: 'sk_q10l3_aoe',
        name: '震浪',
        clan: 'echo',
        element: 'earth',
        trigger: 'active',
        target: 'enemy_all',
        cost: { type: 'none' },
        effects: [{ kind: 'damage', power: 40 }],
        tags: [],
        description: '全体土伤。',
      };
      const waitSkill: SkillDef = {
        id: 'sk_q10l3_wait',
        name: '静息',
        clan: 'echo',
        element: 'earth',
        trigger: 'active',
        target: 'self',
        cost: { type: 'none' },
        effects: [{ kind: 'shield', power: 1 }],
        tags: [],
        description: '静息。',
      };
      const pBreakAoe: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'seal_stele')!,
        id: 'sp_q10l3_p',
        element: 'earth',
        stats: { hp: 200, atk: 20, def: 10, spd: 30 },
        startingShield: 0,
        skillIds: ['sk_q10l3_aoe', 'uni_iron_break', 'sk_q10l3_wait'],
      };
      const e0Front: SpeciesDef = {
        ...pBreakAoe,
        id: 'sp_q10l3_e0',
        stats: { hp: 20, atk: 5, def: 10, spd: 5 },
        startingShield: 5,
        skillIds: ['sk_q10l3_wait', 'sk_q10l3_wait', 'sk_q10l3_wait'],
      };
      const e1Back: SpeciesDef = {
        ...e0Front,
        id: 'sp_q10l3_e1',
        stats: { hp: 100, atk: 5, def: 10, spd: 5 },
        startingShield: 0,
      };
      const encBreakAoe: CodexDataset['encounters'][number] = {
        id: 'enc_q10l3_aoe',
        name: '破盾浪试',
        kind: 'normal',
        floorMin: 1,
        floorMax: 1,
        weight: 10,
        enemies: [
          { speciesId: 'sp_q10l3_e0', row: 'front', levelScale: 1, extraShield: 0 },
          { speciesId: 'sp_q10l3_e1', row: 'back', levelScale: 1, extraShield: 0 },
        ],
        allowEvade: true,
        rewardRelicChoices: 0,
      };
      // Blocker 2 guard: simultaneous enemy EOT corrode KO on both E0 (front) and E1 (back) must run syncEnemyRows
      // AFTER the entire enemy EOT loop (so dead E1 stays row='back', matching live src/sim/battle/combat.ts:3731).
      const corrodeAll7: SkillDef = {
        id: 'sk_q10l3_cor7',
        name: '七蚀',
        clan: 'corrode',
        element: 'wood',
        trigger: 'active',
        target: 'enemy_all',
        cost: { type: 'none' },
        effects: [{ kind: 'apply_status', status: { statusId: 'corrode', stacks: 7, target: 'enemy_all' } }],
        tags: [],
        description: '对全体施加七层蚀毒。',
      };
      const pCor7: SpeciesDef = {
        ...pBreakAoe,
        id: 'sp_q10l3_pcor',
        skillIds: ['sk_q10l3_cor7', 'sk_q10l3_wait', 'sk_q10l3_wait'],
      };
      const e1Fragile: SpeciesDef = {
        ...e0Front,
        id: 'sp_q10l3_e1f',
        stats: { hp: 20, atk: 5, def: 10, spd: 5 },
        startingShield: 0,
      };
      const encBothCorrode: CodexDataset['encounters'][number] = {
        ...encBreakAoe,
        id: 'enc_q10l3_cor',
        enemies: [
          { speciesId: 'sp_q10l3_e1f', row: 'front', levelScale: 1, extraShield: 0 },
          { speciesId: 'sp_q10l3_e1f', row: 'back', levelScale: 1, extraShield: 0 },
        ],
      };
      const ds: CodexDataset = {
        ...CODEX_DATASET,
        skills: [aoeWaveSkill, waitSkill, corrodeAll7, ...CODEX_DATASET.skills],
        species: [pBreakAoe, pCor7, e0Front, e1Back, e1Fragile, ...CODEX_DATASET.species],
        encounters: [encBreakAoe, encBothCorrode, ...CODEX_DATASET.encounters],
      };

      const traceBreakAoe = runStandaloneBattleTrace(ds, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['sp_q10l3_p'],
        enemySpeciesId: 'sp_q10l3_e0',
        encounterId: 'enc_q10l3_aoe',
        mode: 'raw_encounter',
        turnOrder: 'spd',
        actions: [{ type: 'use_skill', skillIndex: 0 }],
      });
      expect(traceBreakAoe.frames[1]!.enemies[0]!.hp).toBe(0);
      expect(traceBreakAoe.frames[1]!.enemies[1]!.hp).toBe(64);
      expect(traceBreakAoe.frames[1]!.enemies[1]!.row).toBe('front');

      const traceBothCor = runStandaloneBattleTrace(ds, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['sp_q10l3_pcor'],
        enemySpeciesId: 'sp_q10l3_e1f',
        encounterId: 'enc_q10l3_cor',
        mode: 'raw_encounter',
        turnOrder: 'spd',
        actions: [{ type: 'use_skill', skillIndex: 0 }],
      });
      expect(traceBothCor.frames[1]!.phase).toBe('explore');
      expect(traceBothCor.frames[1]!.enemies[0]!.hp).toBe(0);
      expect(traceBothCor.frames[1]!.enemies[1]!.hp).toBe(0);
      expect(traceBothCor.frames[1]!.enemies[1]!.row).toBe('back');
    });

    it('[Q10l-4] replays state.lastEvents onto victory (phase=explore) frame in projectRealBattleFrame so pierceShield KO preserves shield and killing-turn corrode updates def', () => {
      const fakeLastBattle = {
        turn: 1,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        pactFactors: { chanceBp: 0, conditionMet: false },
        enemies: [
          {
            uid: 'enemy_0',
            speciesId: 'echo_eave',
            row: 'front',
            hp: 25,
            maxHp: 25,
            atk: 10,
            def: 10,
            spd: 10,
            shield: 30,
            charge: 1,
            weakness: 0,
            hostility: 20,
            statuses: [],
          },
        ],
      };
      const fakeVictoryState = {
        phase: 'explore',
        battle: null,
        floorHostility: 0,
        party: {
          activeIndex: 0,
          members: [
            {
              uid: 'party_0',
              speciesId: 'corrode_moss',
              row: 'front',
              hp: 100,
              maxHp: 100,
              atk: 20,
              def: 10,
              spd: 25,
              shield: 0,
              charge: 2,
              weakness: 0,
              hostility: 0,
              statuses: [],
            },
          ],
        },
        lastEvents: [
          { type: 'status_applied', targetUid: 'enemy_0', statusId: 'corrode', stacks: 2 },
          {
            type: 'attack_resolved',
            actorUid: 'party_0',
            targetUid: 'enemy_0',
            skillId: 'pierce_ko',
            damage: 25,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
          { type: 'unit_fainted', uid: 'enemy_0', side: 'enemy' },
        ],
      };
      const frame = projectRealBattleFrame(
        fakeVictoryState as unknown as Parameters<typeof projectRealBattleFrame>[0],
        1,
        fakeLastBattle as unknown as Parameters<typeof projectRealBattleFrame>[2],
      );
      expect(frame.phase).toBe('explore');
      expect(frame.enemies[0]!.hp).toBe(0);
      expect(frame.enemies[0]!.shield).toBe(30);
      expect(frame.enemies[0]!.def).toBe(7);
    });

    it('[Q10l-5] enforces maxPactAttempts=3 (pact_attempts_exhausted), floorHostility += 5, and src/sim integer enrage scaling on failed pact in runStandaloneBattleTrace', () => {
      const waitSkill: SkillDef = {
        id: 'sk_q10l5_wait',
        name: '静息',
        clan: 'seal',
        element: 'earth',
        trigger: 'active',
        target: 'self',
        cost: { type: 'none' },
        effects: [{ kind: 'shield', power: 1 }],
        tags: [],
        description: '静息。',
      };
      const pUnit: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'corrode_moss')!,
        id: 'sp_q10l5_p',
        clan: 'corrode',
        stats: { hp: 300, atk: 10, def: 20, spd: 30 },
        startingShield: 0,
        skillIds: ['sk_q10l5_wait', 'sk_q10l5_wait', 'sk_q10l5_wait'],
      };
      const eHighHost: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'seal_stele')!,
        id: 'sp_q10l5_e',
        clan: 'seal',
        rarity: 'common',
        baseBondRate: 0.15,
        baseHostility: 60,
        stats: { hp: 300, atk: 14, def: 15, spd: 5 },
        startingShield: 0,
        skillIds: ['sk_q10l5_wait', 'sk_q10l5_wait', 'sk_q10l5_wait'],
      };
      const ds: CodexDataset = {
        ...CODEX_DATASET,
        skills: [waitSkill, ...CODEX_DATASET.skills],
        species: [pUnit, eHighHost, ...CODEX_DATASET.species],
      };
      // 4 pact attempts vs 5%-clamped enemy (seed=10001 fails first 3):
      // Each failure: floorHostility += 5, enemy hostility += 15, atk 14 -> 17 -> 21 -> 26, def 15 -> 17 -> 19 -> 21.
      // 4th attempt MUST be rejected with 'pact_attempts_exhausted'!
      const trace = runStandaloneBattleTrace(ds, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['sp_q10l5_p'],
        enemySpeciesId: 'sp_q10l5_e',
        mode: 'normalized_entry',
        turnOrder: 'spd',
        actions: [
          { type: 'attempt_pact' },
          { type: 'attempt_pact' },
          { type: 'attempt_pact' },
          { type: 'attempt_pact' },
        ],
      });
      expect(trace.steps[0]!.actionRejectedReason).toBeNull();
      expect(trace.steps[1]!.actionRejectedReason).toBeNull();
      expect(trace.steps[2]!.actionRejectedReason).toBeNull();
      expect(trace.steps[3]!.actionRejectedReason).toBe('pact_attempts_exhausted');
      expect(trace.steps[3]!.actionConsumedTurn).toBe(false);
      expect(trace.frames[1]!.floorHostility).toBe(5);
      expect(trace.frames[1]!.enemies[0]!.atk).toBe(17);
      expect(trace.frames[1]!.enemies[0]!.def).toBe(17);
      expect(trace.frames[3]!.floorHostility).toBe(15);
      expect(trace.frames[3]!.enemies[0]!.atk).toBe(26);
      expect(trace.frames[3]!.enemies[0]!.def).toBe(21);
      expect(trace.frames[4]!.enemies[0]!.enrageStacks).toBe(3);
    });

    it('[Q10m-1] rejects NaN/-1 Array Proxy length across all balance tools, batch APIs, and CLI parsers with RangeError', () => {
      const makeBogusProxy = <T>(backing: T[], lenVal: number): T[] =>
        new Proxy(backing, {
          get(target, prop, receiver) {
            if (prop === 'length') return lenVal;
            return Reflect.get(target, prop, receiver);
          },
        });
      expect(() => verifyLiveBenchLockstep(makeBogusProxy([10001], Number.NaN))).toThrow(RangeError);
      expect(() => runLegacyVsRealParitySuite(makeBogusProxy(['raw_encounter_entry'], -1))).toThrow(RangeError);
      expect(() => runBossBenchmark({ bossIds: makeBogusProxy(['f3_abyss'] as never[], Number.NaN) })).toThrow(RangeError);
      expect(() => summarizeBossBenchRows(makeBogusProxy([{ invalid: true }] as never[], Number.NaN))).toThrow(RangeError);
      expect(() => runBatchSimulation(CODEX_DATASET, makeBogusProxy(['bad'] as unknown as number[], Number.NaN))).toThrow(RangeError);
      expect(() => runLiveEngineBench(makeBogusProxy(['bad'] as unknown as number[], -1))).toThrow(RangeError);
      expect(() =>
        runStandaloneBattleTrace(CODEX_DATASET, {
          seed: 10001,
          floor: 1,
          starterSpeciesIds: makeBogusProxy(['corrode_moss'], Number.NaN),
          enemySpeciesId: 'corrode_moss',
          mode: 'normalized_entry',
          turnOrder: 'spd',
          actions: [],
        }),
      ).toThrow(RangeError);
      expect(() => parseSimCliArgs(makeBogusProxy(['--invalid-flag'], Number.NaN))).toThrow(RangeError);
      expect(() => parseParityCliArgs(makeBogusProxy(['--invalid-flag'], Number.NaN))).toThrow(RangeError);
      expect(() => parseLiveBenchCliArgs(makeBogusProxy(['--invalid-flag'], -1))).toThrow(RangeError);
      expect(() => parseBossBenchCliArgs(makeBogusProxy(['--invalid-flag'], Number.NaN))).toThrow(RangeError);
    });

    it('[Q10m-2] replays failed-pact enrage, front-KO row promotion, and terminal detonate_status stack consumption in projectRealBattleFrame', () => {
      // 2a. Failed pact enrage -> gameover
      const fakeLastBattleEnrage = {
        turn: 1,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        pactFactors: { chanceBp: 3900, conditionMet: true },
        enemies: [
          {
            uid: 'enemy_0',
            speciesId: 'corrode_moss',
            row: 'front',
            hp: 50,
            maxHp: 50,
            atk: 14,
            def: 10,
            spd: 10,
            shield: 0,
            charge: 1,
            weakness: 0,
            hostility: 18,
            statuses: [],
          },
        ],
      };
      const fakeGameoverEnrage = {
        phase: 'gameover',
        battle: null,
        floorHostility: 5,
        party: {
          activeIndex: 0,
          members: [
            {
              uid: 'party_0',
              speciesId: 'echo_eave',
              row: 'front',
              hp: 0,
              maxHp: 30,
              atk: 10,
              def: 10,
              spd: 20,
              shield: 0,
              charge: 1,
              weakness: 0,
              hostility: 0,
              statuses: [],
            },
          ],
        },
        lastEvents: [
          { type: 'pact_attempted', speciesId: 'corrode_moss', targetUid: 'enemy_0', chanceBp: 3900 },
          { type: 'pact_resolved', speciesId: 'corrode_moss', succeeded: false, chanceBp: 3900, enraged: true },
        ],
      };
      const fEnrage = projectRealBattleFrame(
        fakeGameoverEnrage as unknown as Parameters<typeof projectRealBattleFrame>[0],
        1,
        fakeLastBattleEnrage as unknown as Parameters<typeof projectRealBattleFrame>[2],
      );
      expect(fEnrage.enemies[0]!.atk).toBe(17);
      expect(fEnrage.enemies[0]!.def).toBe(11);
      expect(fEnrage.enemies[0]!.hostility).toBe(33);
      expect(fEnrage.enemies[0]!.enrageStacks).toBe(1);

      // 2b. Front enemy KO + back enemy kills player -> gameover promotes surviving back enemy to 'front'
      const fakeLastBattleRow = {
        ...fakeLastBattleEnrage,
        enemies: [
          { ...fakeLastBattleEnrage.enemies[0]!, uid: 'enemy_0', row: 'front', hp: 10 },
          { ...fakeLastBattleEnrage.enemies[0]!, uid: 'enemy_1', speciesId: 'ember_candle', row: 'back', hp: 31 },
        ],
      };
      const fakeGameoverRow = {
        ...fakeGameoverEnrage,
        floorHostility: 0,
        lastEvents: [
          { type: 'unit_fainted', uid: 'enemy_0', side: 'enemy' },
          { type: 'unit_fainted', uid: 'party_0', side: 'player' },
        ],
      };
      const fRow = projectRealBattleFrame(
        fakeGameoverRow as unknown as Parameters<typeof projectRealBattleFrame>[0],
        1,
        fakeLastBattleRow as unknown as Parameters<typeof projectRealBattleFrame>[2],
      );
      expect(fRow.enemies[0]!.hp).toBe(0);
      expect(fRow.enemies[1]!.row).toBe('front');

      // 2c. Terminal pure detonate_status (corrode_bloom, priorDamageHits=0, consumeAll: true) clears corrode stacks on target -> def returns to raw 15
      const fakeLastBattleDet = {
        ...fakeLastBattleEnrage,
        enemies: [
          {
            ...fakeLastBattleEnrage.enemies[0]!,
            uid: 'enemy_0',
            speciesId: 'seal_stele',
            hp: 15,
            maxHp: 100,
            def: 15,
            statuses: [{ id: 'corrode', stacks: 5 }],
          },
        ],
      };
      const fakeVictoryDet = {
        ...fakeGameoverEnrage,
        phase: 'explore',
        floorHostility: 0,
        party: {
          activeIndex: 0,
          members: [{ ...fakeGameoverEnrage.party.members[0]!, hp: 80 }],
        },
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: 'party_0',
            targetUid: 'enemy_0',
            skillId: 'corrode_bloom',
            damage: 15,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
          { type: 'unit_fainted', uid: 'enemy_0', side: 'enemy' },
        ],
      };
      const fDet = projectRealBattleFrame(
        fakeVictoryDet as unknown as Parameters<typeof projectRealBattleFrame>[0],
        1,
        fakeLastBattleDet as unknown as Parameters<typeof projectRealBattleFrame>[2],
      );
      expect(fDet.phase).toBe('explore');
      expect(fDet.enemies[0]!.def).toBe(15);

      // 2d. [Q10m-B1] Effect-1 KO by damage+detonate skill (corrode_sulfur, cost=charge) skips detonate_status -> target keeps corrode stacks (def 9 with 3 corrode = 5, wait: effectiveDefInt(9, 3) = floor((90 - 45 + 5)/10) = 5; with 2 corrode: floor((90 - 30 + 5)/10) = 6)
      const fakeLastBattleSulfur = {
        ...fakeLastBattleEnrage,
        enemies: [
          {
            ...fakeLastBattleEnrage.enemies[0]!,
            uid: 'enemy_0',
            speciesId: 'echo_eave',
            hp: 21,
            maxHp: 82,
            def: 9,
            statuses: [{ id: 'corrode', stacks: 2 }],
          },
        ],
      };
      const fakeVictorySulfur = {
        ...fakeVictoryDet,
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: 'party_0',
            targetUid: 'enemy_0',
            skillId: 'corrode_sulfur',
            damage: 21,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
          { type: 'unit_fainted', uid: 'enemy_0', side: 'enemy' },
        ],
      };
      const fSulfur = projectRealBattleFrame(
        fakeVictorySulfur as unknown as Parameters<typeof projectRealBattleFrame>[0],
        1,
        fakeLastBattleSulfur as unknown as Parameters<typeof projectRealBattleFrame>[2],
      );
      expect(fSulfur.enemies[0]!.def).toBe(6);

      // 2e. [Q10m-B1] Effect-1 KO by stack-cost damage+detonate skill (seal_cinnabar, cost=2 seal) skips detonate_status but deducts unpaid 2 seal stacks (5 -> 3, slow=1, spd 15 -> 14; vs 0 stacks=15 or 5 stacks=12)
      const fakeLastBattleCinnabar = {
        ...fakeLastBattleEnrage,
        enemies: [
          {
            ...fakeLastBattleEnrage.enemies[0]!,
            uid: 'enemy_0',
            speciesId: 'echo_eave',
            hp: 15,
            maxHp: 82,
            spd: 15,
            statuses: [{ id: 'seal', stacks: 5 }],
          },
        ],
      };
      const fakeVictoryCinnabar = {
        ...fakeVictoryDet,
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: 'party_0',
            targetUid: 'enemy_0',
            skillId: 'seal_cinnabar',
            damage: 15,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
          { type: 'unit_fainted', uid: 'enemy_0', side: 'enemy' },
        ],
      };
      const fCinnabar = projectRealBattleFrame(
        fakeVictoryCinnabar as unknown as Parameters<typeof projectRealBattleFrame>[0],
        1,
        fakeLastBattleCinnabar as unknown as Parameters<typeof projectRealBattleFrame>[2],
      );
      expect(fCinnabar.enemies[0]!.spd).toBe(14);
    });

    it('[Q10m-3] routes enemy enemy_back and enemy_all skills to bench party members with 0.6x back-row AoE mitigation in strictLiveParity', () => {
      // echo_eave has echo_bell (enemy_back, 2 hits) and echo_wind (on_turn_end, enemy_back) -> MUST snipe back bench ember_candle, NOT front seal_stele!
      const trace = runStandaloneBattleTrace(CODEX_DATASET, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['seal_stele', 'ember_candle'],
        enemySpeciesId: 'echo_eave',
        mode: 'normalized_entry',
        turnOrder: 'spd',
        actions: [{ type: 'use_skill', skillIndex: 0 }],
      });
      // Backline ember_candle took direct hits from echo_bell + echo_wind (hp < 84), while front seal_stele kept full HP (104) & only took echo discharge on shield
      expect(trace.frames[1]!.party[1]!.hp).toBe(60);
      expect(trace.frames[1]!.party[0]!.hp).toBe(104);
      expect(trace.frames[1]!.party[0]!.shield).toBe(23);

      // 3b. Enemy enemy_all AoE hits BOTH front (100% -> 24 dmg -> 80 HP) and back bench (60% -> 14 dmg -> 90 HP)
      const waitSkill: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10m3_wait',
        name: '静守',
        element: 'earth',
        trigger: 'active',
        target: 'self',
        cost: { type: 'none' },
        effects: [{ kind: 'gain_charge', chargeGain: 1 }],
      };
      const aoeAllSkill: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10m3_aoe_all',
        name: '地裂',
        element: 'earth',
        trigger: 'active',
        target: 'enemy_all',
        cost: { type: 'none' },
        effects: [{ kind: 'damage', power: 20 }],
      };
      const pDummy: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'seal_stele')!,
        id: 'sp_q10m3_p',
        element: 'earth',
        stats: { hp: 104, atk: 10, def: 15, spd: 8 },
        startingShield: 0,
        skillIds: ['sk_q10m3_wait', 'sk_q10m3_wait', 'sk_q10m3_wait'],
      };
      const pDummy2: SpeciesDef = { ...pDummy, id: 'sp_q10m3_p2' };
      const eAoe: SpeciesDef = {
        ...pDummy,
        id: 'sp_q10m3_e',
        stats: { hp: 200, atk: 20, def: 10, spd: 30 },
        skillIds: ['sk_q10m3_aoe_all', 'sk_q10m3_aoe_all', 'sk_q10m3_aoe_all'],
      };
      const dsAoe: CodexDataset = {
        ...CODEX_DATASET,
        skills: [waitSkill, aoeAllSkill, ...CODEX_DATASET.skills],
        species: [pDummy, pDummy2, eAoe, ...CODEX_DATASET.species],
      };
      const traceAoe = runStandaloneBattleTrace(dsAoe, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['sp_q10m3_p', 'sp_q10m3_p2'],
        enemySpeciesId: 'sp_q10m3_e',
        mode: 'normalized_entry',
        turnOrder: 'spd',
        actions: [{ type: 'use_skill', skillIndex: 0 }],
      });
      expect(traceAoe.frames[1]!.party[0]!.hp).toBe(80);
      expect(traceAoe.frames[1]!.party[1]!.hp).toBe(90);
    });

    it('[Q10m-4] performs 3/3 full-party replacement on pact success and projects battle-wide enemyEnrageStacks to all enemies in runStandaloneBattleTrace', () => {
      // 4a. Full-party (3/3) pact recruit of uncommon echo_well replaces lower-rarity bench common ember_candle
      const traceFullRecruit = runStandaloneBattleTrace(CODEX_DATASET, {
        seed: 10002,
        floor: 1,
        starterSpeciesIds: ['corrode_moss', 'seal_stele', 'ember_candle'],
        enemySpeciesId: 'echo_well',
        mode: 'normalized_entry',
        turnOrder: 'spd',
        actions: [{ type: 'attempt_pact' }],
      });
      expect(traceFullRecruit.frames[1]!.phase).toBe('explore');
      expect(traceFullRecruit.frames[1]!.party.map((u) => u.speciesId)).toEqual([
        'corrode_moss',
        'seal_stele',
        'echo_well',
      ]);

      // 4b. Dual-enemy failed pact increments battle-wide enemyEnrageStacks projected onto ALL enemies
      const traceEnrage = runStandaloneBattleTrace(CODEX_DATASET, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['ember_candle'],
        enemySpeciesId: 'corrode_moss',
        encounterId: 'enc_f1_moss_candle',
        mode: 'raw_encounter',
        turnOrder: 'spd',
        actions: [{ type: 'attempt_pact' }],
      });
      expect(traceEnrage.frames[1]!.enemies[0]!.enrageStacks).toBe(1);
      expect(traceEnrage.frames[1]!.enemies[1]!.enrageStacks).toBe(1);
    });

    it('[Q10m-5] executes battle-start on_enter passives in normalized_entry mode at Frame 0 matching src/sim', () => {
      // echo_chime has on_enter passive (echo_resonance / strip_shield) which reduces seal_stele's 22 startingShield to 6 at Frame 0!
      const trace = runStandaloneBattleTrace(CODEX_DATASET, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['echo_chime', 'corrode_moss'],
        enemySpeciesId: 'seal_stele',
        mode: 'normalized_entry',
        turnOrder: 'spd',
        actions: [],
      });
      expect(trace.frames[0]!.enemies[0]!.shield).toBe(6);
    });

    it('[Q10m-B2] throws RangeError (never TypeError) when an Array Proxy returns null-prototype Object for .length', () => {
      const makeNullProtoLenProxy = <T>(backing: T[]): T[] =>
        new Proxy(backing, {
          get(target, prop, receiver) {
            if (prop === 'length') return Object.create(null);
            return Reflect.get(target, prop, receiver);
          },
        });
      expect(() => runBatchSimulation(CODEX_DATASET, makeNullProtoLenProxy([10001]))).toThrow(RangeError);
      expect(() => runLiveEngineBench(makeNullProtoLenProxy([10001]))).toThrow(RangeError);
      expect(() =>
        runLiveEngineBench([10001], {
          starterSpeciesIds: makeNullProtoLenProxy(['corrode_moss']),
        }),
      ).toThrow(RangeError);
      expect(() => summarizeBossBenchRows(makeNullProtoLenProxy([] as never[]))).toThrow(RangeError);
    });

    it('[Q10m-B3] aligns enemy AI detonate_status scoring with src/sim (checks active target only, not bench stack sums)', () => {
      const trace = runStandaloneBattleTrace(CODEX_DATASET, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['corrode_fume', 'seal_stele'],
        enemySpeciesId: 'echo_eave',
        mode: 'normalized_entry',
        turnOrder: 'spd',
        actions: [
          { type: 'use_skill', skillIndex: 0 },
          { type: 'use_skill', skillIndex: 0 },
        ],
      });
      // Frame 2: echo_eave sees 0 echo on active corrode_fume (bench seal_stele's 3 echo ignored by src/sim AI) -> casts echo_bell, NOT echo_shatter
      expect(trace.frames[2]!.enemies[0]!.charge).toBe(3);
      expect(trace.frames[2]!.party[0]!.weakness).toBe(0);
      expect(trace.frames[2]!.party[1]!.weakness).toBe(0);
      expect(trace.frames[2]!.party[0]!.hp).toBe(76);
      expect(trace.frames[2]!.party[1]!.hp).toBe(72);
    });

    it('[Q10m-B4] snapshots waveTargetRows before AoE waves and restricts strictLiveParity enemy_front/enemy_back to single target for both sides', () => {
      // 4a. Enemy enemy_all AoE breaks & KOs active front player on target 0 + on_break passive triggers getActivePlayer promoting bench to front:
      // bench MUST still keep pre-wave 'back' row (60% AoE dmg = 14 -> 90 HP, NOT 100% = 24 -> 80 HP).
      const waitSkill: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10mb4_wait',
        name: '静守',
        element: 'earth',
        trigger: 'active',
        target: 'self',
        cost: { type: 'none' },
        effects: [{ kind: 'gain_charge', chargeGain: 1 }],
      };
      const aoeAll: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10mb4_aoe',
        name: '震地',
        element: 'earth',
        trigger: 'active',
        target: 'enemy_all',
        cost: { type: 'none' },
        effects: [{ kind: 'damage', power: 20 }],
      };
      const breakTrigger: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10mb4_onbreak',
        name: '破阵',
        element: 'earth',
        trigger: 'on_break',
        target: 'self',
        cost: { type: 'none' },
        effects: [{ kind: 'shield', power: 5 }],
      };
      const pFront: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'seal_stele')!,
        id: 'sp_q10mb4_pf',
        element: 'earth',
        stats: { hp: 24, atk: 10, def: 0, spd: 8 },
        startingShield: 5,
        skillIds: ['sk_q10mb4_wait', 'sk_q10mb4_wait', 'sk_q10mb4_wait'],
      };
      const pBack: SpeciesDef = {
        ...pFront,
        id: 'sp_q10mb4_pb',
        stats: { hp: 104, atk: 10, def: 15, spd: 8 },
        startingShield: 0,
      };
      const eWave: SpeciesDef = {
        ...pFront,
        id: 'sp_q10mb4_e',
        stats: { hp: 200, atk: 20, def: 10, spd: 30 },
        startingShield: 0,
        skillIds: ['sk_q10mb4_aoe', 'sk_q10mb4_onbreak', 'sk_q10mb4_wait'],
      };
      const encDualFront: CodexDataset['encounters'][number] = {
        id: 'enc_q10mb4_dual_front',
        name: '双前排试',
        kind: 'normal',
        floorMin: 1,
        floorMax: 1,
        weight: 10,
        enemies: [
          { speciesId: 'sp_q10mb4_pb', row: 'front', levelScale: 1, extraShield: 0 },
          { speciesId: 'sp_q10mb4_pb', row: 'front', levelScale: 1, extraShield: 0 },
        ],
        allowEvade: true,
        rewardRelicChoices: 0,
      };
      const dsB4: CodexDataset = {
        ...CODEX_DATASET,
        skills: [waitSkill, aoeAll, breakTrigger, ...CODEX_DATASET.skills],
        species: [pFront, pBack, eWave, ...CODEX_DATASET.species],
        encounters: [encDualFront, ...CODEX_DATASET.encounters],
      };
      const traceWave = runStandaloneBattleTrace(dsB4, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['sp_q10mb4_pf', 'sp_q10mb4_pb'],
        enemySpeciesId: 'sp_q10mb4_e',
        mode: 'normalized_entry',
        turnOrder: 'spd',
        actions: [{ type: 'use_skill', skillIndex: 0 }],
      });
      expect(traceWave.frames[1]!.party[0]!.hp).toBe(0);
      // Pre-wave back-row pBack MUST take 60% AoE (14 dmg -> 90 HP), NOT 100% (24 dmg -> 80 HP)
      expect(traceWave.frames[1]!.party[1]!.hp).toBe(90);

      // 4b. Player enemy_back (echo_bell) against 2 front-row enemies hits ONLY enemies[0], leaving enemies[1] untouched
      const traceSingleRow = runStandaloneBattleTrace(dsB4, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['echo_eave'],
        enemySpeciesId: 'sp_q10mb4_pb',
        encounterId: 'enc_q10mb4_dual_front',
        mode: 'raw_encounter',
        turnOrder: 'spd',
        actions: [{ type: 'use_skill', skillIndex: 0 }],
      });
      expect(traceSingleRow.frames[1]!.enemies[0]!.hp).toBeLessThan(104);
      expect(traceSingleRow.frames[1]!.enemies[1]!.hp).toBe(104);
    });

    it('[Q10m-B5] applies floor > 1 level growth (+3 maxHp / +1 atk / +1 def per gained level) to pact-recruited units in runStandaloneBattleTrace', () => {
      const trace = runStandaloneBattleTrace(CODEX_DATASET, {
        seed: 10002,
        floor: 3,
        starterSpeciesIds: ['corrode_moss'],
        enemySpeciesId: 'echo_well',
        mode: 'normalized_entry',
        turnOrder: 'spd',
        actions: [{ type: 'attempt_pact' }],
      });
      expect(trace.frames[1]!.phase).toBe('explore');
      const recruited = trace.frames[1]!.party[1]!;
      expect(recruited.speciesId).toBe('echo_well');
      // Floor 3 -> gainedLevels = 2: base (106/15/12) + (6/2/2) = (112/17/14) matching src/sim/battle/combat.ts:1166-1190
      expect(recruited.maxHp).toBe(112);
      expect(recruited.atk).toBe(17);
      expect(recruited.def).toBe(14);
    });

    it('[Q10n-1] applies 0.60x back-row mitigation for non-enemy_all/non-enemy_back player hits on back-row enemies in strictLiveParity', () => {
      // AoE breaks back-row enemy shield while front-row enemy lives -> triggers player on_break (enemy_single):
      // src/sim/battle/effects.ts:323-324 deals 0.60x (16 dmg -> 77 HP), NOT 1.00x (26 dmg -> 67 HP).
      const waitSkill: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10n1_wait',
        name: '静守',
        element: 'earth',
        trigger: 'active',
        target: 'self',
        cost: { type: 'none' },
        effects: [{ kind: 'gain_charge', chargeGain: 1 }],
      };
      const aoePoke: SkillDef = {
        ...waitSkill,
        id: 'sk_q10n1_aoe',
        name: '尘波',
        target: 'enemy_all',
        effects: [{ kind: 'damage', power: 10 }],
      };
      const breakFollow: SkillDef = {
        ...waitSkill,
        id: 'sk_q10n1_break',
        name: '破追',
        trigger: 'on_break',
        target: 'enemy_single',
        effects: [{ kind: 'damage', power: 20 }],
      };
      const pBreak: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'seal_stele')!,
        id: 'sp_q10n1_p',
        element: 'earth',
        stats: { hp: 100, atk: 20, def: 10, spd: 30 },
        startingShield: 0,
        skillIds: ['sk_q10n1_aoe', 'sk_q10n1_break', 'sk_q10n1_wait'],
      };
      const eDummy: SpeciesDef = {
        ...pBreak,
        id: 'sp_q10n1_e',
        stats: { hp: 100, atk: 5, def: 10, spd: 5 },
        skillIds: ['sk_q10n1_wait', 'sk_q10n1_wait', 'sk_q10n1_wait'],
      };
      const enc: EncounterDef = {
        id: 'enc_q10n1_backbreak',
        name: '后破试',
        kind: 'normal',
        floorMin: 1,
        floorMax: 1,
        weight: 10,
        enemies: [
          { speciesId: 'sp_q10n1_e', row: 'front', levelScale: 1, extraShield: 0 },
          { speciesId: 'sp_q10n1_e', row: 'back', levelScale: 1, extraShield: 5 },
        ],
        allowEvade: true,
        rewardRelicChoices: 0,
      };
      const ds: CodexDataset = {
        ...CODEX_DATASET,
        skills: [waitSkill, aoePoke, breakFollow, ...CODEX_DATASET.skills],
        species: [pBreak, eDummy, ...CODEX_DATASET.species],
        encounters: [enc, ...CODEX_DATASET.encounters],
      };
      const trace = runStandaloneBattleTrace(ds, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['sp_q10n1_p'],
        enemySpeciesId: 'sp_q10n1_e',
        encounterId: 'enc_q10n1_backbreak',
        mode: 'raw_encounter',
        turnOrder: 'spd',
        actions: [{ type: 'use_skill', skillIndex: 0 }],
      });
      expect(trace.frames[1]!.enemies[1]!.hp).toBe(77);
    });

    it('[Q10n-2] promotes bench replacement and fires on_enter mid-wave when enemy AoE breaks & KOs active front player even without enemy on_break passive', () => {
      const waitSkill: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10n2_wait',
        name: '静守',
        element: 'earth',
        trigger: 'active',
        target: 'self',
        cost: { type: 'none' },
        effects: [{ kind: 'gain_charge', chargeGain: 1 }],
      };
      const aoeAll: SkillDef = {
        ...waitSkill,
        id: 'sk_q10n2_aoe',
        name: '震地',
        target: 'enemy_all',
        effects: [{ kind: 'damage', power: 20 }],
      };
      const enterShield: SkillDef = {
        ...waitSkill,
        id: 'sk_q10n2_enter',
        name: '入盾',
        trigger: 'on_enter',
        target: 'self',
        effects: [{ kind: 'shield', power: 20 }],
      };
      const pFront: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'seal_stele')!,
        id: 'sp_q10n2_pf',
        element: 'earth',
        stats: { hp: 24, atk: 10, def: 0, spd: 8 },
        startingShield: 5,
        skillIds: ['sk_q10n2_wait', 'sk_q10n2_wait', 'sk_q10n2_wait'],
      };
      const pBack: SpeciesDef = {
        ...pFront,
        id: 'sp_q10n2_pb',
        stats: { hp: 100, atk: 10, def: 15, spd: 8 },
        startingShield: 0,
        skillIds: ['sk_q10n2_wait', 'sk_q10n2_enter', 'sk_q10n2_wait'],
      };
      const eAoe: SpeciesDef = {
        ...pFront,
        id: 'sp_q10n2_e',
        stats: { hp: 200, atk: 20, def: 10, spd: 30 },
        startingShield: 0,
        skillIds: ['sk_q10n2_aoe', 'sk_q10n2_aoe', 'sk_q10n2_aoe'],
      };
      const ds: CodexDataset = {
        ...CODEX_DATASET,
        skills: [waitSkill, aoeAll, enterShield, ...CODEX_DATASET.skills],
        species: [pFront, pBack, eAoe, ...CODEX_DATASET.species],
      };
      const trace = runStandaloneBattleTrace(ds, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['sp_q10n2_pf', 'sp_q10n2_pb'],
        enemySpeciesId: 'sp_q10n2_e',
        mode: 'normalized_entry',
        turnOrder: 'spd',
        actions: [{ type: 'use_skill', skillIndex: 0 }],
      });
      // Mid-wave promotion fires pBack's on_enter (+20 shield) BEFORE Hit 2 (14 back-row AoE dmg) -> hp=100, shield=6
      expect(trace.frames[1]!.party[0]!.hp).toBe(0);
      expect(trace.frames[1]!.party[1]!.hp).toBe(100);
      expect(trace.frames[1]!.party[1]!.shield).toBe(6);
    });

    it('[Q10n-3] replays enemy charge, self-shield, non-damage corrode_siphon/calm_hostility, and victory mid-turn row promotion in projectRealBattleFrame against real src/sim step()', () => {
      const enterRealSingleBattle = (
        pack: ReturnType<typeof buildContentPack>,
        starters: readonly string[],
        enemySpeciesId: string,
        seed = 10001,
      ): RunState => {
        const singlePack = {
          ...pack,
          encounters: [{ floorMin: 1, floorMax: 1, speciesId: enemySpeciesId, weight: 10, tier: 'common' as const }],
        };
        let state = createRun(seed, {
          starterParty: starters.map((speciesId) => ({ speciesId })),
          content: singlePack,
          maxFloors: 1,
        });
        const dirs = ['up', 'right', 'down', 'left'] as const;
        for (let stepCount = 0; stepCount < 200 && state.phase === 'explore'; stepCount += 1) {
          const f = state.dungeon;
          const start = f.playerPos.y * f.width + f.playerPos.x;
          const dist = new Int32Array(f.width * f.height).fill(-1);
          const first = new Int8Array(f.width * f.height).fill(-1);
          const q = [start];
          dist[start] = 0;
          const dx = [0, 1, 0, -1];
          const dy = [-1, 0, 1, 0];
          for (let h = 0; h < q.length; h += 1) {
            const c = q[h]!;
            const cx = c % f.width;
            const cy = Math.trunc(c / f.width);
            for (let d = 0; d < 4; d += 1) {
              const nx = cx + dx[d]!;
              const ny = cy + dy[d]!;
              if (nx < 0 || nx >= f.width || ny < 0 || ny >= f.height) continue;
              const ni = ny * f.width + nx;
              if (dist[ni] !== -1 || f.tiles[ni] === 'wall') continue;
              dist[ni] = dist[c]! + 1;
              first[ni] = first[c] === -1 ? d : first[c]!;
              q.push(ni);
            }
          }
          const enc = f.encounters.find((e) => !e.resolved && dist[e.pos.y * f.width + e.pos.x]! > 0);
          if (enc === undefined) break;
          state = step(state, { type: 'move', dir: dirs[first[enc.pos.y * f.width + enc.pos.x]!]! }, singlePack);
        }
        return state;
      };

      // 3a & 3c-i: Real src/sim gameover replay of enemy charge gain (echo_eave echo_bell: 1 -> 2) & self-shield (ember_candle ember_sear: 0 -> 14)
      const frailSpecies: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'corrode_moss')!,
        id: 'sp_q10n3_frail',
        stats: { hp: 1, atk: 1, def: 0, spd: 1 },
        startingShield: 0,
      };
      const fastMoss: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'corrode_moss')!,
        id: 'sp_q10n3_fastmoss',
        stats: { hp: 1, atk: 1, def: 0, spd: 30 },
        startingShield: 0,
      };
      const customPack = buildContentPack({
        ...CODEX_DATASET,
        species: [frailSpecies, fastMoss, ...CODEX_DATASET.species],
      });

      const sBell0 = enterRealSingleBattle(customPack, ['sp_q10n3_frail'], 'echo_eave');
      expect(sBell0.battle).not.toBeNull();
      const sBell1 = step(sBell0, { type: 'use_skill', skillIndex: 0 }, customPack);
      expect(sBell1.phase).toBe('gameover');
      const fBell = projectRealBattleFrame(sBell1, 1, sBell0.battle!);
      expect(fBell.enemies[0]!.charge).toBe(2);

      const sSear0 = enterRealSingleBattle(customPack, ['sp_q10n3_frail'], 'ember_candle');
      const sSear1 = step(sSear0, { type: 'use_skill', skillIndex: 0 }, customPack);
      expect(sSear1.phase).toBe('gameover');
      const fSear = projectRealBattleFrame(sSear1, 1, sSear0.battle!);
      expect(fSear.enemies[0]!.shield).toBe(14);

      // 3c-ii: Real src/sim fast player casts uni_moss_dew (-10 hostility on corrode_moss 18 -> 8), then enemy KOs player -> gameover
      const sDew0 = enterRealSingleBattle(customPack, ['sp_q10n3_fastmoss'], 'corrode_moss');
      const sDew1 = step(sDew0, { type: 'use_skill', skillIndex: 2 }, customPack);
      expect(sDew1.phase).toBe('gameover');
      const fDew = projectRealBattleFrame(sDew1, 1, sDew0.battle!, { type: 'use_skill', skillIndex: 2 });
      expect(fDew.enemies[0]!.hostility).toBe(8);

      // 3b: Non-damage detonate_status (corrode_siphon, bonusEffect='shield') consumes corrode on target before gameover -> def 15
      const fakeLastSiphon = {
        turn: 1,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        pactFactors: { chanceBp: 4000, conditionMet: true },
        enemies: [
          {
            uid: 'enemy_0',
            speciesId: 'seal_stele',
            row: 'front' as const,
            hp: 80,
            maxHp: 100,
            atk: 20,
            def: 15,
            spd: 8,
            shield: 0,
            charge: 1,
            weakness: 0,
            hostility: 22,
            statuses: [{ id: 'corrode', stacks: 4 }],
          },
        ],
      };
      const fakeOverSiphon = {
        phase: 'gameover' as const,
        battle: null,
        floorHostility: 0,
        party: {
          activeIndex: 0,
          members: [
            {
              uid: 'party_0',
              speciesId: 'corrode_salt',
              row: 'front' as const,
              hp: 0,
              maxHp: 80,
              atk: 12,
              def: 10,
              spd: 20,
              shield: 0,
              charge: 0,
              weakness: 0,
              hostility: 0,
              skillIds: ['corrode_brine', 'corrode_siphon', 'corrode_salt_crust'],
              statuses: [],
            },
          ],
        },
        lastEvents: [
          { type: 'weakness_applied', targetUid: 'enemy_0', stacks: 2, totalWeakness: 2 },
          {
            type: 'attack_resolved',
            actorUid: 'enemy_0',
            targetUid: 'party_0',
            skillId: 'seal_etch',
            damage: 80,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
          { type: 'unit_fainted', uid: 'party_0', side: 'player' },
        ],
      };
      const fSiphon = projectRealBattleFrame(
        fakeOverSiphon as unknown as RunState,
        1,
        fakeLastSiphon as unknown as BattleState,
        { type: 'use_skill', skillIndex: 1 },
      );
      expect(fSiphon.enemies[0]!.def).toBe(15);

      // 3d: Victory (explore) where front enemy dies to player attack (promoting back enemy to 'front'), then back enemy dies to EOT corrode
      const fakeLastPromoWin = {
        ...fakeLastSiphon,
        enemies: [
          { ...fakeLastSiphon.enemies[0]!, uid: 'enemy_0', row: 'front' as const, hp: 10, statuses: [] },
          { ...fakeLastSiphon.enemies[0]!, uid: 'enemy_1', row: 'back' as const, hp: 6, statuses: [{ id: 'corrode', stacks: 4 }] },
        ],
      };
      const fakeWinPromo = {
        ...fakeOverSiphon,
        phase: 'explore' as const,
        party: {
          activeIndex: 0,
          members: [{ ...fakeOverSiphon.party.members[0]!, hp: 80 }],
        },
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: 'party_0',
            targetUid: 'enemy_0',
            skillId: 'corrode_spore',
            damage: 10,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
          { type: 'unit_fainted', uid: 'enemy_0', side: 'enemy' },
          {
            type: 'status_damage',
            targetUid: 'enemy_1',
            statusId: 'corrode',
            damage: 6,
            blockedByShield: 0,
            remainingHp: 0,
            stacks: 4,
          },
          { type: 'unit_fainted', uid: 'enemy_1', side: 'enemy' },
        ],
      };
      const fWinPromo = projectRealBattleFrame(
        fakeWinPromo as unknown as RunState,
        1,
        fakeLastPromoWin as unknown as BattleState,
      );
      expect(fWinPromo.phase).toBe('explore');
      expect(fWinPromo.enemies[1]!.row).toBe('front');
    });

    it('[Q10n-4] matches live src/sim selectEnemySkill across all 5 previously diverging real CODEX_DATASET species (echo_bamboo/ember_pine/corrode_mire/seal_inkstone/seal_gate)', () => {
      const checkSpeciesTurn1Parity = (enemySpeciesId: string): void => {
        const singlePack = {
          ...CONTENT_PACK,
          encounters: [{ floorMin: 1, floorMax: 1, speciesId: enemySpeciesId, weight: 10, tier: 'common' as const }],
        };
        let state = createRun(10001, {
          starterParty: [{ speciesId: 'seal_stele' }, { speciesId: 'ember_candle' }],
          content: singlePack,
          maxFloors: 1,
        });
        const dirs = ['up', 'right', 'down', 'left'] as const;
        for (let i = 0; i < 200 && state.phase === 'explore'; i += 1) {
          const f = state.dungeon;
          const start = f.playerPos.y * f.width + f.playerPos.x;
          const dist = new Int32Array(f.width * f.height).fill(-1);
          const first = new Int8Array(f.width * f.height).fill(-1);
          const q = [start];
          dist[start] = 0;
          const dx = [0, 1, 0, -1];
          const dy = [-1, 0, 1, 0];
          for (let h = 0; h < q.length; h += 1) {
            const c = q[h]!;
            const cx = c % f.width;
            const cy = Math.trunc(c / f.width);
            for (let d = 0; d < 4; d += 1) {
              const nx = cx + dx[d]!;
              const ny = cy + dy[d]!;
              if (nx < 0 || nx >= f.width || ny < 0 || ny >= f.height) continue;
              const ni = ny * f.width + nx;
              if (dist[ni] !== -1 || f.tiles[ni] === 'wall') continue;
              dist[ni] = dist[c]! + 1;
              first[ni] = first[c] === -1 ? d : first[c]!;
              q.push(ni);
            }
          }
          const enc = f.encounters.find((e) => !e.resolved && dist[e.pos.y * f.width + e.pos.x]! > 0);
          if (enc === undefined) break;
          state = step(state, { type: 'move', dir: dirs[first[enc.pos.y * f.width + enc.pos.x]!]! }, singlePack);
        }
        const b0 = state.battle!;
        const s1 = step(state, { type: 'use_skill', skillIndex: 0 }, singlePack);
        const realFrame1 = projectRealBattleFrame(s1, 1, b0, { type: 'use_skill', skillIndex: 0 });
        const simTrace = runStandaloneBattleTrace(CODEX_DATASET, {
          seed: 10001,
          floor: 1,
          starterSpeciesIds: ['seal_stele', 'ember_candle'],
          enemySpeciesId,
          mode: 'normalized_entry',
          turnOrder: 'spd',
          actions: [{ type: 'use_skill', skillIndex: 0 }],
        });
        expect(simTrace.frames[1]!.frameHash, `Frame 1 parity mismatch for real species ${enemySpeciesId}`).toBe(
          realFrame1.frameHash,
        );
      };

      for (const spId of ['echo_bamboo', 'ember_pine', 'corrode_mire', 'seal_inkstone', 'seal_gate'] as const) {
        checkSpeciesTurn1Parity(spId);
      }
    });

    it('[Q10n-R1..R5] closes all 5 Red-Team blockers: sole-player KO skips on_break, non-shield KO promotes mid-wave on bench hit, dead enemy skips calm_hostility, pre-turn active & silent non-damage skill replay, and enemy detonate(shield)/on_break charge replay', () => {
      const enterRealBattle = (
        pack: ReturnType<typeof buildContentPack>,
        starters: readonly string[],
        enemySpeciesId: string,
        seed = 10001,
      ): RunState => {
        const singlePack = {
          ...pack,
          encounters: [{ floorMin: 1, floorMax: 1, speciesId: enemySpeciesId, weight: 10, tier: 'common' as const }],
        };
        let state = createRun(seed, {
          starterParty: starters.map((speciesId) => ({ speciesId })),
          content: singlePack,
          maxFloors: 1,
        });
        const dirs = ['up', 'right', 'down', 'left'] as const;
        for (let stepCount = 0; stepCount < 200 && state.phase === 'explore'; stepCount += 1) {
          const f = state.dungeon;
          const start = f.playerPos.y * f.width + f.playerPos.x;
          const dist = new Int32Array(f.width * f.height).fill(-1);
          const first = new Int8Array(f.width * f.height).fill(-1);
          const q = [start];
          dist[start] = 0;
          const dx = [0, 1, 0, -1];
          const dy = [-1, 0, 1, 0];
          for (let h = 0; h < q.length; h += 1) {
            const c = q[h]!;
            const cx = c % f.width;
            const cy = Math.trunc(c / f.width);
            for (let d = 0; d < 4; d += 1) {
              const nx = cx + dx[d]!;
              const ny = cy + dy[d]!;
              if (nx < 0 || nx >= f.width || ny < 0 || ny >= f.height) continue;
              const ni = ny * f.width + nx;
              if (dist[ni] !== -1 || f.tiles[ni] === 'wall') continue;
              dist[ni] = dist[c]! + 1;
              first[ni] = first[c] === -1 ? d : first[c]!;
              q.push(ni);
            }
          }
          const enc = f.encounters.find((e) => !e.resolved && dist[e.pos.y * f.width + e.pos.x]! > 0);
          if (enc === undefined) break;
          state = step(state, { type: 'move', dir: dirs[first[enc.pos.y * f.width + enc.pos.x]!]! }, singlePack);
        }
        return state;
      };

      const waitSkill: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_q10nr_wait',
        name: '静守',
        element: 'earth',
        trigger: 'active',
        target: 'self',
        cost: { type: 'none' },
        effects: [{ kind: 'gain_charge', chargeGain: 1 }],
      };
      const aoe2Hit: SkillDef = {
        ...waitSkill,
        id: 'sk_q10nr_aoe2',
        name: '双震',
        target: 'enemy_all',
        effects: [{ kind: 'damage', power: 20, hits: 2 }],
      };
      const enterShield20: SkillDef = {
        ...waitSkill,
        id: 'sk_q10nr_enter20',
        name: '入壁',
        trigger: 'on_enter',
        target: 'self',
        effects: [{ kind: 'shield', power: 20 }],
      };
      const pSoleSh: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'seal_stele')!,
        id: 'sp_q10nr_solesh',
        element: 'earth',
        stats: { hp: 1, atk: 1, def: 0, spd: 1 },
        startingShield: 2,
        skillIds: ['sk_q10nr_wait', 'sk_q10nr_wait', 'sk_q10nr_wait'],
      };
      const eIronBreak: SpeciesDef = {
        ...pSoleSh,
        id: 'sp_q10nr_eiron',
        stats: { hp: 100, atk: 20, def: 10, spd: 30 },
        startingShield: 0,
        skillIds: ['seal_etch', 'uni_iron_break', 'sk_q10nr_wait'],
      };
      const pFrontNoSh: SpeciesDef = {
        ...pSoleSh,
        id: 'sp_q10nr_pf0',
        stats: { hp: 24, atk: 10, def: 2, spd: 8 },
        startingShield: 0,
      };
      const pBackEnter: SpeciesDef = {
        ...pSoleSh,
        id: 'sp_q10nr_pb20',
        stats: { hp: 100, atk: 10, def: 15, spd: 8 },
        startingShield: 0,
        skillIds: ['sk_q10nr_wait', 'sk_q10nr_enter20', 'sk_q10nr_wait'],
      };
      const eAoe2: SpeciesDef = {
        ...eIronBreak,
        id: 'sp_q10nr_eaoe2',
        skillIds: ['sk_q10nr_aoe2', 'sk_q10nr_aoe2', 'sk_q10nr_aoe2'],
      };
      const eFrailHostile: SpeciesDef = {
        ...pSoleSh,
        id: 'sp_q10nr_efrail',
        stats: { hp: 5, atk: 5, def: 0, spd: 1 },
        startingShield: 0,
        baseHostility: 50,
      };
      const pFastDew: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'corrode_moss')!,
        id: 'sp_q10nr_fastdew',
        stats: { hp: 1, atk: 1, def: 0, spd: 30 },
        startingShield: 1,
      };
      const pSlowFrail: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'seal_stele')!,
        id: 'sp_q10nr_slowfrail',
        stats: { hp: 1, atk: 1, def: 0, spd: 1 },
        startingShield: 0,
      };
      const eAoeCap: SpeciesDef = {
        ...eIronBreak,
        id: 'sp_q10nr_ecap',
        stats: { hp: 100, atk: 20, def: 10, spd: 10 },
        baseHostility: 30,
        skillIds: ['corrode_cap_mist', 'corrode_cap_mist', 'corrode_cap_mist'],
      };
      const pFastWell: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'echo_well')!,
        id: 'sp_q10nr_fastwell',
        stats: { hp: 1, atk: 1, def: 0, spd: 30 },
        startingShield: 0,
      };
      const dsR: CodexDataset = {
        ...CODEX_DATASET,
        skills: [waitSkill, aoe2Hit, enterShield20, ...CODEX_DATASET.skills],
        species: [
          pSoleSh,
          eIronBreak,
          pFrontNoSh,
          pBackEnter,
          eAoe2,
          eFrailHostile,
          pFastDew,
          pSlowFrail,
          eAoeCap,
          pFastWell,
          ...CODEX_DATASET.species,
        ],
      };
      const packR = buildContentPack(dsR);

      // Blocker 1: Sole player shield-broken KO MUST skip enemy on_break passive (uni_iron_break -> charge stays 2, not 3)
      const tB1 = runStandaloneBattleTrace(dsR, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['sp_q10nr_solesh'],
        enemySpeciesId: 'sp_q10nr_eiron',
        mode: 'normalized_entry',
        turnOrder: 'spd',
        actions: [{ type: 'use_skill', skillIndex: 0 }],
      });
      expect(tB1.frames[1]!.phase).toBe('gameover');
      expect(tB1.frames[1]!.enemies[0]!.charge).toBe(2);

      // Blocker 2: Non-shield-broken KO of active front player + Hit 1 damaging pBack promotes pBack & fires on_enter (+20 shield) BEFORE Hit 2 (matches live src/sim frameHash!)
      const sB2_0 = enterRealBattle(packR, ['sp_q10nr_pf0', 'sp_q10nr_pb20'], 'sp_q10nr_eaoe2');
      const sB2_1 = step(sB2_0, { type: 'use_skill', skillIndex: 0 }, packR);
      const fB2 = projectRealBattleFrame(sB2_1, 1, sB2_0.battle!, { type: 'use_skill', skillIndex: 0 }, sB2_0.party);
      const tB2 = runStandaloneBattleTrace(dsR, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['sp_q10nr_pf0', 'sp_q10nr_pb20'],
        enemySpeciesId: 'sp_q10nr_eaoe2',
        mode: 'normalized_entry',
        turnOrder: 'spd',
        actions: [{ type: 'use_skill', skillIndex: 0 }],
      });
      expect(tB2.frames[1]!.party[0]!.hp).toBe(0);
      expect(tB2.frames[1]!.party[1]!.hp).toBe(86);
      expect(tB2.frames[1]!.party[1]!.shield).toBe(6);
      expect(tB2.frames[1]!.frameHash).toBe(fB2.frameHash);

      // Blocker 3: Killing blow with damaging calm_hostility (echo_well echo_ripple) skips calm_hostility on dead enemy (hostility stays 50, not 42)
      const sB3_0 = enterRealBattle(packR, ['echo_well'], 'sp_q10nr_efrail');
      const sB3_1 = step(sB3_0, { type: 'use_skill', skillIndex: 0 }, packR);
      expect(sB3_1.phase).toBe('explore');
      const fB3 = projectRealBattleFrame(sB3_1, 1, sB3_0.battle!, { type: 'use_skill', skillIndex: 0 }, sB3_0.party);
      expect(fB3.enemies[0]!.hostility).toBe(50);

      // Blocker 4a: 2-member party where pre-turn active p0 casts uni_moss_dew (-10 hostility 30->20), then AoE wipes p0->p1
      const sB4a_0 = enterRealBattle(packR, ['sp_q10nr_fastdew', 'sp_q10nr_slowfrail'], 'sp_q10nr_ecap');
      const sB4a_1 = step(sB4a_0, { type: 'use_skill', skillIndex: 2 }, packR);
      expect(sB4a_1.phase).toBe('gameover');
      const fB4a = projectRealBattleFrame(sB4a_1, 1, sB4a_0.battle!, { type: 'use_skill', skillIndex: 2 }, sB4a_0.party);
      expect(fB4a.enemies[0]!.hostility).toBe(20);

      // Blocker 4b: Full-HP echo_well casts echo_lullaby (skillIndex 1, silent heal at full HP, calm_hostility -14 -> 30->16) before slower enemy KOs it
      const sB4b_0 = enterRealBattle(packR, ['sp_q10nr_fastwell'], 'sp_q10nr_ecap');
      const sB4b_1 = step(sB4b_0, { type: 'use_skill', skillIndex: 1 }, packR);
      expect(sB4b_1.phase).toBe('gameover');
      const fB4b = projectRealBattleFrame(sB4b_1, 1, sB4b_0.battle!, { type: 'use_skill', skillIndex: 1 }, sB4b_0.party);
      expect(fB4b.enemies[0]!.hostility).toBe(16);

      // Blocker 4c (negative guard): Slower echo_well (spd 1 < enemy spd 10) KO'd before acting MUST NOT replay calm_hostility (stays 30)
      const pSlowWell: SpeciesDef = { ...pFastWell, id: 'sp_q10nr_slowwell', stats: { hp: 1, atk: 1, def: 0, spd: 1 } };
      const packRSlow = buildContentPack({ ...dsR, species: [pSlowWell, ...dsR.species] });
      const sB4c_0 = enterRealBattle(packRSlow, ['sp_q10nr_slowwell'], 'sp_q10nr_ecap');
      const sB4c_1 = step(sB4c_0, { type: 'use_skill', skillIndex: 1 }, packRSlow);
      expect(sB4c_1.phase).toBe('gameover');
      const fB4c = projectRealBattleFrame(sB4c_1, 1, sB4c_0.battle!, { type: 'use_skill', skillIndex: 1 }, sB4c_0.party);
      expect(fB4c.enemies[0]!.hostility).toBe(30);

      // Blocker 5a: Enemy detonate_status(bonusEffect='shield') (ember_char self-detonating 4 ember -> +20 shield) on gameover
      const fakeLastEmberChar = {
        turn: 1,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        pactFactors: { chanceBp: 4000, conditionMet: true },
        enemies: [
          {
            uid: 'enemy_0',
            speciesId: 'ember_shrine',
            row: 'front' as const,
            hp: 80,
            maxHp: 100,
            atk: 18,
            def: 12,
            spd: 15,
            shield: 0,
            charge: 2,
            weakness: 0,
            hostility: 22,
            skillIds: ['ember_hearth_glow', 'ember_char', 'ember_ash_ward'],
            statuses: [{ id: 'ember', stacks: 4 }],
          },
        ],
      };
      const fakeOverEmberChar = {
        phase: 'gameover' as const,
        battle: null,
        floorHostility: 0,
        party: {
          activeIndex: 0,
          members: [
            {
              uid: 'party_0',
              speciesId: 'seal_stele',
              row: 'front' as const,
              hp: 0,
              maxHp: 100,
              atk: 12,
              def: 10,
              spd: 8,
              shield: 0,
              charge: 1,
              weakness: 0,
              hostility: 0,
              skillIds: ['seal_etch'],
              statuses: [],
            },
          ],
        },
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: 'enemy_0',
            targetUid: 'party_0',
            skillId: 'ember_char',
            damage: 20,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
          { type: 'unit_fainted', uid: 'party_0', side: 'player' },
        ],
      };
      const fB5a = projectRealBattleFrame(
        fakeOverEmberChar as unknown as RunState,
        1,
        fakeLastEmberChar as unknown as BattleState,
      );
      expect(fB5a.enemies[0]!.shield).toBe(20);

      // Blocker 5b: Enemy corrode_rust (corrode_dissolve strip_shield triggers uni_iron_break +1 charge before follow-up KO)
      const pSoleSh24: SpeciesDef = {
        ...pSoleSh,
        id: 'sp_q10nr_solesh24',
        stats: { hp: 24, atk: 4, def: 2, spd: 2 },
        startingShield: 2,
      };
      const dsR5b: CodexDataset = { ...dsR, species: [pSoleSh24, ...dsR.species] };
      const packR5b = buildContentPack(dsR5b);
      const sB5b_0 = enterRealBattle(packR5b, ['sp_q10nr_solesh24'], 'corrode_rust');
      const sB5b_1 = step(sB5b_0, { type: 'use_skill', skillIndex: 0 }, packR5b);
      expect(sB5b_1.phase).toBe('gameover');
      const fB5b = projectRealBattleFrame(sB5b_1, 1, sB5b_0.battle!, { type: 'use_skill', skillIndex: 0 }, sB5b_0.party);
      const tB5b = runStandaloneBattleTrace(dsR5b, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['sp_q10nr_solesh24'],
        enemySpeciesId: 'corrode_rust',
        mode: 'normalized_entry',
        turnOrder: 'spd',
        actions: [{ type: 'use_skill', skillIndex: 0 }],
      });
      expect(fB5b.enemies[0]!.charge).toBe(1);
      expect(fB5b.enemies[0]!.charge).toBe(tB5b.frames[1]!.enemies[0]!.charge);
      expect(fB5b.frameHash).toBe(tB5b.frames[1]!.frameHash);
    });

    it('[Q10n-RA..RE] closes all 5 Red-Team round-2 parity-check blockers on real CODEX_DATASET lockstep replays', () => {
      const realPack = buildContentPack(CODEX_DATASET);
      const runPair = (
        starters: readonly string[],
        enemySpeciesId: string,
        actions: readonly LockstepBattleAction[],
      ): { real: CanonicalBattleFrame; sim: CanonicalBattleFrame; phase: string } => {
        const singlePack = {
          ...realPack,
          encounters: [{ floorMin: 1, floorMax: 1, speciesId: enemySpeciesId, weight: 10, tier: 'common' as const }],
        };
        let state = createRun(10001, {
          starterParty: starters.map((speciesId) => ({ speciesId })),
          content: singlePack,
          maxFloors: 1,
        });
        const dirs = ['up', 'right', 'down', 'left'] as const;
        for (let stepCount = 0; stepCount < 200 && state.phase === 'explore'; stepCount += 1) {
          const f = state.dungeon;
          const start = f.playerPos.y * f.width + f.playerPos.x;
          const dist = new Int32Array(f.width * f.height).fill(-1);
          const first = new Int8Array(f.width * f.height).fill(-1);
          const q = [start];
          dist[start] = 0;
          const dx = [0, 1, 0, -1];
          const dy = [-1, 0, 1, 0];
          for (let h = 0; h < q.length; h += 1) {
            const c = q[h]!;
            const cx = c % f.width;
            const cy = Math.trunc(c / f.width);
            for (let d = 0; d < 4; d += 1) {
              const nx = cx + dx[d]!;
              const ny = cy + dy[d]!;
              if (nx < 0 || nx >= f.width || ny < 0 || ny >= f.height) continue;
              const ni = ny * f.width + nx;
              if (dist[ni] !== -1 || f.tiles[ni] === 'wall') continue;
              dist[ni] = dist[c]! + 1;
              first[ni] = first[c] === -1 ? d : first[c]!;
              q.push(ni);
            }
          }
          const enc = f.encounters.find((e) => !e.resolved && dist[e.pos.y * f.width + e.pos.x]! > 0);
          if (enc === undefined) break;
          state = step(state, { type: 'move', dir: dirs[first[enc.pos.y * f.width + enc.pos.x]!]! }, singlePack);
        }
        const realFrames: CanonicalBattleFrame[] = [projectRealBattleFrame(state, 0, state.battle!)];
        for (const act of actions) {
          if (state.phase !== 'battle' || state.battle === null) break;
          const prevBattle = state.battle;
          const prevParty = state.party;
          const simIn =
            act.type === 'use_skill'
              ? { type: 'use_skill' as const, skillIndex: act.skillIndex }
              : act.type === 'switch_active'
                ? { type: 'switch_active' as const, memberIndex: act.partyIndex }
                : { type: 'attempt_pact' as const };
          state = step(state, simIn, singlePack);
          realFrames.push(projectRealBattleFrame(state, realFrames.length, prevBattle, act, prevParty));
        }
        const trace = runStandaloneBattleTrace(CODEX_DATASET, {
          seed: 10001,
          floor: 1,
          starterSpeciesIds: starters,
          enemySpeciesId,
          mode: 'normalized_entry',
          turnOrder: 'spd',
          actions,
        });
        expect(realFrames.length).toBe(trace.frames.length);
        return {
          real: realFrames[realFrames.length - 1]!,
          sim: trace.frames[trace.frames.length - 1]!,
          phase: state.phase,
        };
      };

      const spam0 = (n: number): LockstepBattleAction[] =>
        Array.from({ length: n }, () => ({ type: 'use_skill' as const, skillIndex: 0 }));
      const cycle001 = (n: number): LockstepBattleAction[] =>
        Array.from({ length: n }, (_, i) => ({ type: 'use_skill' as const, skillIndex: i % 3 === 2 ? 1 : 0 }));

      // R-A: echo_well + seal_stele vs echo_string (T3 explore: echo_discharge finishes off enemy after echo_ripple calm_hostility -8)
      const rA = runPair(['echo_well', 'seal_stele'], 'echo_string', spam0(6));
      expect(rA.phase).toBe('explore');
      expect(rA.real.enemies[0]!.hostility).toBe(rA.sim.enemies[0]!.hostility);
      expect(rA.real.frameHash).toBe(rA.sim.frameHash);

      // R-B: corrode_moss + corrode_salt vs ember_hook (T9 gameover: slower corrode_salt KO'd before corrode_siphon despite ember_rake_coal self status_applied)
      const rB = runPair(['corrode_moss', 'corrode_salt'], 'ember_hook', cycle001(12));
      expect(rB.phase).toBe('gameover');
      expect(rB.real.enemies[0]!.def).toBe(rB.sim.enemies[0]!.def);
      expect(rB.real.frameHash).toBe(rB.sim.frameHash);

      // R-C: echo_well + seal_stele vs corrode_ruin (T13 gameover: enemy_all corrode_collapse must NOT harvest corrode from pre-fainted echo_well corpse)
      const rC = runPair(['echo_well', 'seal_stele'], 'corrode_ruin', spam0(16));
      expect(rC.phase).toBe('gameover');
      expect(rC.real.enemies[0]!.shield).toBe(rC.sim.enemies[0]!.shield);
      expect(rC.real.frameHash).toBe(rC.sim.frameHash);

      // R-D: corrode_moss + corrode_salt vs corrode_niter (T10 gameover: 2nd corrode_niter_flare on_break trigger in same turn)
      const rD = runPair(['corrode_moss', 'corrode_salt'], 'corrode_niter', cycle001(14));
      expect(rD.phase).toBe('gameover');
      expect(rD.real.enemies[0]!.shield).toBe(rD.sim.enemies[0]!.shield);
      expect(rD.real.frameHash).toBe(rD.sim.frameHash);

      // R-E: echo_well + seal_stele vs seal_gate (T8 gameover: non-damage enemy on_hit seal_arch_seal +3 shield / +1 charge)
      const rE = runPair(['echo_well', 'seal_stele'], 'seal_gate', spam0(12));
      expect(rE.phase).toBe('gameover');
      expect(rE.real.enemies[0]!.shield).toBe(rE.sim.enemies[0]!.shield);
      expect(rE.real.enemies[0]!.charge).toBe(rE.sim.enemies[0]!.charge);
      expect(rE.real.frameHash).toBe(rE.sim.frameHash);
    });

    it('[Q10o-1..4] closes all 4 Post-Q10n deep-audit regressions: depth-2 on_hit poisoning, cascading on_break shield drop, echo_discharge masking non-damage player calm_hostility, and echo_discharge false enemy on_hit', () => {
      const enterReal = (
        pack: ReturnType<typeof buildContentPack>,
        starters: readonly string[],
        enemySpeciesId: string,
      ): { state: RunState; singlePack: ReturnType<typeof buildContentPack> } => {
        const singlePack = {
          ...pack,
          encounters: [{ floorMin: 1, floorMax: 1, speciesId: enemySpeciesId, weight: 10, tier: 'common' as const }],
        };
        let state = createRun(10001, {
          starterParty: starters.map((speciesId) => ({ speciesId })),
          content: singlePack,
          maxFloors: 1,
        });
        const dirs = ['up', 'right', 'down', 'left'] as const;
        for (let stepCount = 0; stepCount < 200 && state.phase === 'explore'; stepCount += 1) {
          const f = state.dungeon;
          const start = f.playerPos.y * f.width + f.playerPos.x;
          const dist = new Int32Array(f.width * f.height).fill(-1);
          const first = new Int8Array(f.width * f.height).fill(-1);
          const q = [start];
          dist[start] = 0;
          const dx = [0, 1, 0, -1];
          const dy = [-1, 0, 1, 0];
          for (let h = 0; h < q.length; h += 1) {
            const c = q[h]!;
            const cx = c % f.width;
            const cy = Math.trunc(c / f.width);
            for (let d = 0; d < 4; d += 1) {
              const nx = cx + dx[d]!;
              const ny = cy + dy[d]!;
              if (nx < 0 || nx >= f.width || ny < 0 || ny >= f.height) continue;
              const ni = ny * f.width + nx;
              if (dist[ni] !== -1 || f.tiles[ni] === 'wall') continue;
              dist[ni] = dist[c]! + 1;
              first[ni] = first[c] === -1 ? d : first[c]!;
              q.push(ni);
            }
          }
          const enc = f.encounters.find((e) => !e.resolved && dist[e.pos.y * f.width + e.pos.x]! > 0);
          if (enc === undefined) break;
          state = step(state, { type: 'move', dir: dirs[first[enc.pos.y * f.width + enc.pos.x]!]! }, singlePack);
        }
        return { state, singlePack };
      };

      // Q10o-1 (P0): Canonical CODEX_DATASET ['seal_stele','echo_well','corrode_salt'] vs echo_knell Turn 1:
      // depth-3 rejected on_hit MUST NOT poison onHitTriggeredThisTurn so depth-2 uni_rubble_ward fires (+7 shield, +1 weakness, pactChanceBp=3200).
      const realPack = buildContentPack(CODEX_DATASET);
      const q1Enter = enterReal(realPack, ['seal_stele', 'echo_well', 'corrode_salt'], 'echo_knell');
      const q1After = step(q1Enter.state, { type: 'use_skill', skillIndex: 0 }, q1Enter.singlePack);
      const q1RealFrame = projectRealBattleFrame(
        q1After,
        1,
        q1Enter.state.battle!,
        { type: 'use_skill', skillIndex: 0 },
        q1Enter.state.party,
      );
      const q1SimTrace = runStandaloneBattleTrace(CODEX_DATASET, {
        seed: 10001,
        floor: 1,
        starterSpeciesIds: ['seal_stele', 'echo_well', 'corrode_salt'],
        enemySpeciesId: 'echo_knell',
        mode: 'normalized_entry',
        turnOrder: 'spd',
        actions: [{ type: 'use_skill', skillIndex: 0 }],
      });
      expect(q1SimTrace.frames[1]!.party[2]!.shield).toBe(7);
      expect(q1SimTrace.frames[1]!.enemies[0]!.weakness).toBe(1);
      expect(q1SimTrace.frames[1]!.pactChanceBp).toBe(3200);
      expect(q1SimTrace.frames[1]!.frameHash).toBe(q1RealFrame.frameHash);

      // Q10o-2 (P1): Consecutive cascading enemy on_break (corrode_niter_flare) on promoted players must accumulate both +4 shields (= 8)
      const frail2ShBase = CODEX_DATASET.species.find((s) => s.id === 'seal_stele')!;
      const pFrail0: SpeciesDef = { ...frail2ShBase, id: 'sp_q10o_p0', element: 'earth', stats: { hp: 1, atk: 1, def: 0, spd: 1 }, startingShield: 2 };
      const pFrail1: SpeciesDef = { ...pFrail0, id: 'sp_q10o_p1' };
      const pFrail2: SpeciesDef = { ...pFrail0, id: 'sp_q10o_p2' };
      const eCascadeFlare: SpeciesDef = {
        ...frail2ShBase,
        id: 'sp_q10o_eflare',
        element: 'earth',
        stats: { hp: 100, atk: 20, def: 10, spd: 30 },
        startingShield: 0,
        skillIds: ['seal_etch', 'corrode_niter_flare', 'corrode_spore'],
      };
      const dsQ2: CodexDataset = {
        ...CODEX_DATASET,
        species: [pFrail0, pFrail1, pFrail2, eCascadeFlare, ...CODEX_DATASET.species],
      };
      const packQ2 = buildContentPack(dsQ2);
      const q2Enter = enterReal(packQ2, ['sp_q10o_p0', 'sp_q10o_p1', 'sp_q10o_p2'], 'sp_q10o_eflare');
      const q2After = step(q2Enter.state, { type: 'use_skill', skillIndex: 0 }, q2Enter.singlePack);
      expect(q2After.phase).toBe('gameover');
      const q2Frame = projectRealBattleFrame(
        q2After,
        1,
        q2Enter.state.battle!,
        { type: 'use_skill', skillIndex: 0 },
        q2Enter.state.party,
      );
      expect(q2Frame.enemies[0]!.shield).toBe(8);

      // Q10o-3 (P1): echo_discharge finishing enemy MUST NOT mask non-damage echo_lullaby calm_hostility (-14 -> 30 -> 16)
      const q3LastBattle = {
        turn: 1,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        pactFactors: { chanceBp: 4000, conditionMet: true },
        enemies: [
          {
            uid: 'enemy_0',
            speciesId: 'seal_stele',
            row: 'front' as const,
            hp: 5,
            maxHp: 100,
            atk: 12,
            def: 10,
            spd: 8,
            shield: 0,
            charge: 1,
            weakness: 0,
            hostility: 30,
            skillIds: ['seal_etch'],
            statuses: [],
          },
        ],
      };
      const q3Party = {
        activeIndex: 0,
        members: [
          {
            uid: 'party_0',
            speciesId: 'echo_well',
            row: 'front' as const,
            hp: 90,
            maxHp: 90,
            atk: 15,
            def: 10,
            spd: 14,
            shield: 10,
            charge: 2,
            weakness: 0,
            hostility: 0,
            skillIds: ['echo_ripple', 'echo_lullaby', 'uni_night_tide'],
            statuses: [],
          },
        ],
      };
      const q3State = {
        phase: 'explore' as const,
        battle: null,
        floorHostility: 0,
        party: q3Party,
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: 'party_0',
            targetUid: 'enemy_0',
            skillId: 'echo_discharge',
            damage: 5,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
          { type: 'unit_fainted', uid: 'enemy_0', side: 'enemy' },
        ],
      };
      const q3Frame = projectRealBattleFrame(
        q3State as unknown as RunState,
        1,
        q3LastBattle as unknown as BattleState,
        { type: 'use_skill', skillIndex: 1 },
        q3Party as unknown as RunState['party'],
      );
      expect(q3Frame.enemies[0]!.hostility).toBe(16);

      // Q10o-4 (P1): echo_discharge MUST NOT falsely trigger enemy non-damage on_hit passive (seal_arch_seal +3 shield / +1 charge)
      const q4LastBattle = {
        turn: 1,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        pactFactors: { chanceBp: 4000, conditionMet: true },
        enemies: [
          {
            uid: 'enemy_0',
            speciesId: 'seal_gate',
            row: 'front' as const,
            hp: 80,
            maxHp: 114,
            atk: 17,
            def: 15,
            spd: 8,
            shield: 0,
            charge: 1,
            weakness: 0,
            hostility: 22,
            skillIds: ['seal_pillar_press', 'seal_timber', 'seal_arch_seal'],
            statuses: [],
          },
        ],
      };
      const q4PreParty = {
        activeIndex: 0,
        members: [
          {
            uid: 'party_0',
            speciesId: 'echo_well',
            row: 'front' as const,
            hp: 1,
            maxHp: 90,
            atk: 15,
            def: 10,
            spd: 14,
            shield: 0,
            charge: 1,
            weakness: 0,
            hostility: 0,
            skillIds: ['echo_ripple', 'echo_lullaby', 'uni_night_tide'],
            statuses: [{ id: 'corrode', stacks: 2 }],
          },
        ],
      };
      const q4PostState = {
        phase: 'gameover' as const,
        battle: null,
        floorHostility: 0,
        party: {
          activeIndex: 0,
          members: [{ ...q4PreParty.members[0]!, hp: 0 }],
        },
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: 'party_0',
            targetUid: 'enemy_0',
            skillId: 'echo_discharge',
            damage: 8,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
          { type: 'status_damage', targetUid: 'party_0', statusId: 'corrode', stacks: 2, damage: 1, blockedByShield: 0, remainingHp: 0 },
          { type: 'unit_fainted', uid: 'party_0', side: 'player' },
        ],
      };
      const q4Frame = projectRealBattleFrame(
        q4PostState as unknown as RunState,
        1,
        q4LastBattle as unknown as BattleState,
        { type: 'use_skill', skillIndex: 1 },
        q4PreParty as unknown as RunState['party'],
      );
      expect(q4Frame.enemies[0]!.shield).toBe(0);
      expect(q4Frame.enemies[0]!.charge).toBe(1);
    });

    it('[Q10p-1..6] closes all 6 Post-Q10o live-lockstep & terminal-projection bugs: EOT dischargeEcho promotion order, EOT on_break calm_hostility latch, player on_hit calm_hostility replay, mid-cast enemy KO post-damage shield/charge gating, non-breaking strip_shield, and strip_shield->on_break lethal gameover charge/shield', () => {
      const enterRealSeed = (
        pack: ReturnType<typeof buildContentPack>,
        seed: number,
        starters: readonly string[],
        enemySpeciesId: string,
      ): { state: RunState; singlePack: ReturnType<typeof buildContentPack> } => {
        const singlePack = {
          ...pack,
          encounters: [{ floorMin: 1, floorMax: 1, speciesId: enemySpeciesId, weight: 10, tier: 'common' as const }],
        };
        let state = createRun(seed, {
          starterParty: starters.map((speciesId) => ({ speciesId })),
          content: singlePack,
          maxFloors: 1,
        });
        const dirs = ['up', 'right', 'down', 'left'] as const;
        for (let stepCount = 0; stepCount < 200 && state.phase === 'explore'; stepCount += 1) {
          const f = state.dungeon;
          const start = f.playerPos.y * f.width + f.playerPos.x;
          const dist = new Int32Array(f.width * f.height).fill(-1);
          const first = new Int8Array(f.width * f.height).fill(-1);
          const q = [start];
          dist[start] = 0;
          const dx = [0, 1, 0, -1];
          const dy = [-1, 0, 1, 0];
          for (let h = 0; h < q.length; h += 1) {
            const c = q[h]!;
            const cx = c % f.width;
            const cy = Math.trunc(c / f.width);
            for (let d = 0; d < 4; d += 1) {
              const nx = cx + dx[d]!;
              const ny = cy + dy[d]!;
              if (nx < 0 || nx >= f.width || ny < 0 || ny >= f.height) continue;
              const ni = ny * f.width + nx;
              if (dist[ni] !== -1 || f.tiles[ni] === 'wall') continue;
              dist[ni] = dist[c]! + 1;
              first[ni] = first[c] === -1 ? d : first[c]!;
              q.push(ni);
            }
          }
          const enc = f.encounters.find((e) => !e.resolved && dist[e.pos.y * f.width + e.pos.x]! > 0);
          if (enc === undefined) break;
          state = step(state, { type: 'move', dir: dirs[first[enc.pos.y * f.width + enc.pos.x]!]! }, singlePack);
        }
        return { state, singlePack };
      };

      const runFullLockstep = (
        ds: CodexDataset,
        seed: number,
        starters: readonly string[],
        enemySpeciesId: string,
        turns: number,
      ) => {
        const pack = buildContentPack(ds);
        const actions = Array.from({ length: turns }, () => ({ type: 'use_skill' as const, skillIndex: 0 }));
        const entered = enterRealSeed(pack, seed, starters, enemySpeciesId);
        let state = entered.state;
        const simTrace = runStandaloneBattleTrace(ds, {
          seed,
          floor: 1,
          starterSpeciesIds: starters,
          enemySpeciesId,
          mode: 'normalized_entry',
          turnOrder: 'spd',
          actions,
        });
        const pairs: { frame: number; real: ReturnType<typeof projectRealBattleFrame>; sim: (typeof simTrace.frames)[number] }[] = [];
        for (let i = 0; i < actions.length && state.phase === 'battle'; i += 1) {
          const lastBattle = state.battle!;
          const preParty = state.party;
          state = step(state, { type: 'use_skill', skillIndex: 0 }, entered.singlePack);
          const real = projectRealBattleFrame(state, i + 1, lastBattle, actions[i], preParty);
          const sim = simTrace.frames[i + 1]!;
          pairs.push({ frame: i + 1, real, sim });
        }
        return { pairs, finalPhase: state.phase };
      };

      // Q10p-1 (P0): Canonical ['seal_jade','echo_bamboo'] vs echo_knell (seed 20260701):
      // Turn 3 enemy dischargeEcho kills seal_jade -> MUST promote echo_bamboo (on_enter echo_rustle -> vulnerable: 2)
      // BEFORE echo_knell's EOT decay (2 -> 1), so Turn 5 echo_knell has vulnerable=0 and hp=8 (NOT 4).
      const p1 = runFullLockstep(CODEX_DATASET, 20260701, ['seal_jade', 'echo_bamboo'], 'echo_knell', 6);
      expect(p1.pairs.length).toBeGreaterThanOrEqual(5);
      expect(p1.pairs[4]!.real.phase).toBe('battle');
      expect(p1.pairs[4]!.real.enemies[0]!.hp).toBe(8);
      expect(p1.pairs[4]!.sim.enemies[0]!.hp).toBe(8);
      for (const pair of p1.pairs) {
        expect(pair.sim.frameHash, `Q10p-1 frame ${String(pair.frame)}`).toBe(pair.real.frameHash);
      }

      // Q10p-2 (P1): EOT on_turn_end (echo_wind) -> shield_broken -> on_break (uni_root_crack) finishing enemy
      // MUST preserve inPostCastEot latch so player's earlier non-damage echo_lullaby calm_hostility (-14: 30 -> 16) applies,
      // while mid-turn ember_recoil status_damage MUST NOT prematurely latch inPostCastEot.
      const p2LastBattle = {
        turn: 1,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        pactFactors: { chanceBp: 4000, conditionMet: true },
        enemies: [
          {
            uid: 'enemy_0',
            speciesId: 'seal_stele',
            row: 'front' as const,
            hp: 5,
            maxHp: 100,
            atk: 12,
            def: 10,
            spd: 8,
            shield: 3,
            charge: 1,
            weakness: 0,
            hostility: 30,
            skillIds: ['seal_etch'],
            statuses: [],
          },
        ],
      };
      const p2Party = {
        activeIndex: 0,
        members: [
          {
            uid: 'party_0',
            speciesId: 'echo_well',
            row: 'front' as const,
            hp: 90,
            maxHp: 90,
            atk: 15,
            def: 10,
            spd: 14,
            shield: 10,
            charge: 2,
            weakness: 0,
            hostility: 0,
            skillIds: ['echo_ripple', 'echo_lullaby', 'echo_wind'],
            statuses: [],
          },
        ],
      };
      const p2StateEotBreak = {
        phase: 'explore' as const,
        battle: null,
        floorHostility: 0,
        party: p2Party,
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: 'party_0',
            targetUid: 'enemy_0',
            skillId: 'echo_wind',
            damage: 0,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 3,
          },
          { type: 'shield_broken', targetUid: 'enemy_0' },
          {
            type: 'attack_resolved',
            actorUid: 'party_0',
            targetUid: 'enemy_0',
            skillId: 'uni_root_crack',
            damage: 5,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
          { type: 'unit_fainted', uid: 'enemy_0', side: 'enemy' },
        ],
      };
      const p2FrameA = projectRealBattleFrame(
        p2StateEotBreak as unknown as RunState,
        1,
        p2LastBattle as unknown as BattleState,
        { type: 'use_skill', skillIndex: 1 },
        p2Party as unknown as RunState['party'],
      );
      expect(p2FrameA.enemies[0]!.hostility).toBe(16);

      // Part B: mid-turn ember_recoil + mid-turn non-EOT KO before slower player acts MUST NOT apply echo_lullaby calm_hostility
      const p2StateMidRecoil = {
        phase: 'explore' as const,
        battle: null,
        floorHostility: 0,
        party: p2Party,
        lastEvents: [
          {
            type: 'status_damage',
            targetUid: 'enemy_0',
            statusId: 'ember_recoil',
            damage: 2,
            blockedByShield: 0,
            remainingHp: 3,
            stacks: 1,
          },
          {
            type: 'attack_resolved',
            actorUid: 'party_0',
            targetUid: 'enemy_0',
            skillId: 'echo_rustle',
            damage: 3,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
          { type: 'unit_fainted', uid: 'enemy_0', side: 'enemy' },
        ],
      };
      const p2FrameB = projectRealBattleFrame(
        p2StateMidRecoil as unknown as RunState,
        1,
        p2LastBattle as unknown as BattleState,
        { type: 'use_skill', skillIndex: 1 },
        p2Party as unknown as RunState['party'],
      );
      expect(p2FrameB.enemies[0]!.hostility).toBe(30);

      // Q10p-3 (P1): Player non-damage on_hit calm_hostility (uni_tide_calm -8) on terminal gameover frames
      const p3a = runFullLockstep(CODEX_DATASET, 20260701, ['echo_tide'], 'echo_knell', 8);
      expect(p3a.finalPhase).toBe('gameover');
      const p3aLast = p3a.pairs[p3a.pairs.length - 1]!;
      expect(p3aLast.real.enemies[0]!.hostility).toBe(2);
      expect(p3aLast.real.frameHash).toBe(p3aLast.sim.frameHash);

      const p3b = runFullLockstep(CODEX_DATASET, 20260701, ['echo_tide'], 'ember_locust', 6);
      expect(p3b.finalPhase).toBe('gameover');
      const p3bLast = p3b.pairs[p3b.pairs.length - 1]!;
      expect(p3bLast.real.enemies[0]!.hostility).toBe(34);
      expect(p3bLast.real.frameHash).toBe(p3bLast.sim.frameHash);

      // Q10p-4 (P1): Enemy killed mid-cast by promoted bench on_enter (echo_rustle) MUST NOT gain post-damage shield/charge,
      // while an enemy that finishes its cast before post-cast promotion (0-shield player KO) MUST keep post-damage shield/charge.
      for (const [enemyId, maxTurns, expectedShield, expectedCharge] of [
        ['ember_clay', 10, 0, 1],
        ['ember_mound', 14, 0, 0],
        ['echo_cymbal', 10, 0, 1],
      ] as const) {
        const p4 = runFullLockstep(CODEX_DATASET, 20260701, ['seal_stele', 'echo_bamboo'], enemyId, maxTurns);
        expect(p4.finalPhase, `Q10p-4 ${enemyId} phase`).toBe('explore');
        const last = p4.pairs[p4.pairs.length - 1]!;
        expect(last.real.enemies[0]!.shield, `Q10p-4 ${enemyId} shield`).toBe(expectedShield);
        expect(last.real.enemies[0]!.charge, `Q10p-4 ${enemyId} charge`).toBe(expectedCharge);
        for (const pair of p4.pairs) {
          expect(pair.real.frameHash, `Q10p-4 ${enemyId} frame ${String(pair.frame)}`).toBe(pair.sim.frameHash);
        }
      }

      // Case 1 positive guard: 0-shield player KO (no mid-cast cascade) -> enemy finishes ember_mound_pack (+5 shield, +1 charge)
      // BEFORE bench echo_bamboo promotes & finishes enemy with echo_rustle.
      const baseStele = CODEX_DATASET.species.find((s) => s.id === 'seal_stele')!;
      const baseMound = CODEX_DATASET.species.find((s) => s.id === 'ember_mound')!;
      const p4Frail0: SpeciesDef = {
        ...baseStele,
        id: 'sp_q10p4_frail0',
        stats: { hp: 24, atk: 4, def: 2, spd: 2 },
        startingShield: 0,
      };
      const e4LowMound: SpeciesDef = {
        ...baseMound,
        id: 'sp_q10p4_mound',
        stats: { hp: 20, atk: 55, def: 2, spd: 30 },
        startingShield: 0,
        skillIds: ['ember_mound_pack', 'ember_mound_pack', 'ember_mound_pack'],
      };
      const p4StrongBamboo: SpeciesDef = {
        ...CODEX_DATASET.species.find((s) => s.id === 'echo_bamboo')!,
        id: 'sp_q10p4_bamboo',
        stats: { hp: 82, atk: 60, def: 8, spd: 16 },
        startingShield: 0,
      };
      const dsP4PostCast: CodexDataset = {
        ...CODEX_DATASET,
        species: [p4Frail0, e4LowMound, p4StrongBamboo, ...CODEX_DATASET.species],
      };
      const p4Post = runFullLockstep(dsP4PostCast, 20260701, ['sp_q10p4_frail0', 'sp_q10p4_bamboo'], 'sp_q10p4_mound', 2);
      expect(p4Post.finalPhase).toBe('explore');
      const p4PostLast = p4Post.pairs[p4Post.pairs.length - 1]!;
      expect(p4PostLast.sim.enemies[0]!.charge).toBe(2);
      expect(p4PostLast.real.enemies[0]!.charge).toBe(2);
      expect(p4PostLast.real.enemies[0]!.shield).toBe(p4PostLast.sim.enemies[0]!.shield);
      expect(p4PostLast.real.frameHash).toBe(p4PostLast.sim.frameHash);

      // Q10p-5 (P1): Non-breaking player strip_shield (echo_surge strip 8) on terminal gameover frames
      // MUST deduct stripped shield before ev.blockedByShield (seal_edict 15-8-5=2, seal_gate 15-8=7).
      const p5a = runFullLockstep(CODEX_DATASET, 10001, ['echo_tide'], 'seal_edict', 12);
      expect(p5a.finalPhase).toBe('gameover');
      const p5aLast = p5a.pairs[p5a.pairs.length - 1]!;
      expect(p5aLast.real.enemies[0]!.shield).toBe(2);
      expect(p5aLast.real.frameHash).toBe(p5aLast.sim.frameHash);

      const p5b = runFullLockstep(CODEX_DATASET, 10001, ['echo_tide'], 'seal_gate', 10);
      expect(p5b.finalPhase).toBe('gameover');
      const p5bLast = p5b.pairs[p5b.pairs.length - 1]!;
      expect(p5bLast.real.enemies[0]!.shield).toBe(7);
      expect(p5bLast.real.frameHash).toBe(p5bLast.sim.frameHash);

      // Q10p-6 (P1): Enemy strip_shield -> on_break (uni_root_crack) killing sole player BEFORE enemy active skill
      // emits attack_resolved (corrode_thorn T4 corrode_briar) MUST still replay corrode_briar post-cast chargeGain (+1 -> 3).
      const p6 = runFullLockstep(CODEX_DATASET, 10001, ['echo_tide'], 'corrode_thorn', 6);
      expect(p6.finalPhase).toBe('gameover');
      const p6Last = p6.pairs[p6.pairs.length - 1]!;
      expect(p6Last.real.enemies[0]!.charge).toBe(3);
      expect(p6Last.real.frameHash).toBe(p6Last.sim.frameHash);
    });

    it('[Q10p-R1..R7] closes all 6 Red-Team P1 blockers + P2 passive-promotion parity: partial active_switched stack flush, strip-only enemyShieldBrokenByStrip consume, nested/sibling/simultaneous-break on_break observable player/enemy on_hit replay, multi-enemy bounded strip_shield lookahead, and passive-depth promotion parity', () => {
      const enterRealCommon = (
        pack: ReturnType<typeof buildContentPack>,
        seed: number,
        starters: readonly string[],
        enemySpeciesId: string,
        partnerSpeciesId?: string,
      ): { state: RunState; singlePack: ReturnType<typeof buildContentPack> } => {
        const singlePack = {
          ...pack,
          encounters: [
            {
              floorMin: 1,
              floorMax: 1,
              speciesId: enemySpeciesId,
              ...(partnerSpeciesId !== undefined ? { partnerSpeciesId } : {}),
              weight: 10,
              tier: 'common' as const,
            },
          ],
        };
        let state = createRun(seed, {
          starterParty: starters.map((speciesId) => ({ speciesId })),
          content: singlePack,
          maxFloors: 1,
        });
        const dirs = ['up', 'right', 'down', 'left'] as const;
        const dx = [0, 1, 0, -1];
        const dy = [-1, 0, 1, 0];
        for (let stepCount = 0; stepCount < 200 && state.phase === 'explore'; stepCount += 1) {
          const f = state.dungeon;
          const w = f.width;
          const h = f.height;
          let chosenDir = -1;
          for (const avoidElite of [true, false]) {
            const blocked = new Uint8Array(w * h);
            for (const sh of f.shrines) {
              if (!sh.claimed) blocked[sh.pos.y * w + sh.pos.x] = 1;
            }
            for (const e of f.encounters) {
              if (!e.resolved && (e.tier !== 'common' || e.speciesId !== enemySpeciesId)) {
                blocked[e.pos.y * w + e.pos.x] = 1;
                if (avoidElite) {
                  for (let y = 0; y < h; y += 1) {
                    for (let x = 0; x < w; x += 1) {
                      if (Math.abs(x - e.pos.x) + Math.abs(y - e.pos.y) <= e.aggroRadius + 1) {
                        blocked[y * w + x] = 1;
                      }
                    }
                  }
                }
              }
            }
            const start = f.playerPos.y * w + f.playerPos.x;
            blocked[start] = 0;
            const q = [start];
            const dist = new Int32Array(w * h).fill(-1);
            const first = new Int8Array(w * h).fill(-1);
            dist[start] = 0;
            for (let head = 0; head < q.length; head += 1) {
              const c = q[head]!;
              const cx = c % w;
              const cy = Math.trunc(c / w);
              for (let d = 0; d < 4; d += 1) {
                const nx = cx + dx[d]!;
                const ny = cy + dy[d]!;
                if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
                const ni = ny * w + nx;
                if (dist[ni] !== -1 || f.tiles[ni] === 'wall' || blocked[ni] === 1) continue;
                dist[ni] = dist[c]! + 1;
                first[ni] = first[c] === -1 ? d : first[c]!;
                q.push(ni);
              }
            }
            const enc = f.encounters.find(
              (e) =>
                !e.resolved &&
                e.tier === 'common' &&
                e.speciesId === enemySpeciesId &&
                dist[e.pos.y * w + e.pos.x]! > 0,
            );
            if (enc !== undefined) {
              chosenDir = first[enc.pos.y * w + enc.pos.x]!;
              break;
            }
          }
          if (chosenDir < 0) break;
          state = step(state, { type: 'move', dir: dirs[chosenDir]! }, singlePack);
        }
        return { state, singlePack };
      };

      const baseStele = CODEX_DATASET.species.find((s) => s.id === 'seal_stele')!;
      const baseBamboo = CODEX_DATASET.species.find((s) => s.id === 'echo_bamboo')!;
      const baseNiter = CODEX_DATASET.species.find((s) => s.id === 'corrode_niter')!;
      const baseKnell = CODEX_DATASET.species.find((s) => s.id === 'echo_knell')!;
      const baseTide = CODEX_DATASET.species.find((s) => s.id === 'echo_tide')!;
      const baseThorn = CODEX_DATASET.species.find((s) => s.id === 'corrode_thorn')!;
      const baseRust = CODEX_DATASET.species.find((s) => s.id === 'corrode_rust')!;

      const runCustomSingle = (
        ds: CodexDataset,
        starters: readonly string[],
        enemyId: string,
        turns = 3,
        seed = 10001,
      ) => {
        const pack = buildContentPack(ds);
        const actions = Array.from({ length: turns }, () => ({ type: 'use_skill' as const, skillIndex: 0 }));
        const entered = enterRealCommon(pack, seed, starters, enemyId);
        let state = entered.state;
        const simTrace = runStandaloneBattleTrace(ds, {
          seed,
          floor: 1,
          starterSpeciesIds: starters,
          enemySpeciesId: enemyId,
          mode: 'normalized_entry',
          turnOrder: 'spd',
          actions,
        });
        let lastReal = projectRealBattleFrame(state, 0, state.battle!);
        let lastSim = simTrace.frames[0]!;
        for (let i = 0; i < actions.length && state.phase === 'battle'; i += 1) {
          const lb = state.battle!;
          const pp = state.party;
          state = step(state, { type: 'use_skill', skillIndex: 0 }, entered.singlePack);
          lastReal = projectRealBattleFrame(state, i + 1, lb, actions[i], pp);
          lastSim = simTrace.frames[i + 1]!;
        }
        return { real: lastReal, sim: lastSim, phase: state.phase };
      };

      // R1 (P1 #1): active_switched MUST flush only the completed inner on_break frame (corrode_niter_flare),
      // NOT the still-paused outer active cast (corrode_niter_bite), when promoted echo_bamboo kills corrode_niter mid-cascade.
      const r1P0: SpeciesDef = { ...baseStele, id: 'sp_r1_p0', stats: { hp: 24, atk: 4, def: 2, spd: 2 }, startingShield: 5 };
      const r1P1: SpeciesDef = { ...baseBamboo, id: 'sp_r1_p1', stats: { hp: 82, atk: 80, def: 8, spd: 16 }, startingShield: 0 };
      const r1E0: SpeciesDef = { ...baseNiter, id: 'sp_r1_e0', stats: { hp: 20, atk: 85, def: 2, spd: 30 }, startingShield: 0 };
      const r1a = runCustomSingle(
        { ...CODEX_DATASET, species: [r1P0, r1P1, r1E0, ...CODEX_DATASET.species] },
        ['sp_r1_p0', 'sp_r1_p1'],
        'sp_r1_e0',
        2,
      );
      expect(r1a.phase).toBe('explore');
      expect(r1a.sim.enemies[0]!.charge).toBe(1);
      expect(r1a.real.enemies[0]!.charge).toBe(1);
      expect(r1a.real.frameHash).toBe(r1a.sim.frameHash);

      // R1B (pure Q10p-4 nested active + on_break): corrode_niter_bite breaks & KOs P0 -> P1 promotes ->
      // corrode_niter_flare KOs 0-shield P1 -> P2 echo_bamboo promotes & KOs corrode_niter mid-bite -> charge stays 1!
      const r1bP0: SpeciesDef = { ...baseStele, id: 'sp_r1b_p0', stats: { hp: 24, atk: 4, def: 2, spd: 2 }, startingShield: 12 };
      const r1bP1: SpeciesDef = { ...baseStele, id: 'sp_r1b_p1', stats: { hp: 24, atk: 4, def: 2, spd: 2 }, startingShield: 0 };
      const r1b = runCustomSingle(
        { ...CODEX_DATASET, species: [r1bP0, r1bP1, r1P1, r1E0, ...CODEX_DATASET.species] },
        ['sp_r1b_p0', 'sp_r1b_p1', 'sp_r1_p1'],
        'sp_r1_e0',
        2,
      );
      expect(r1b.phase).toBe('explore');
      expect(r1b.sim.enemies[0]!.charge).toBe(1);
      expect(r1b.real.enemies[0]!.charge).toBe(1);
      expect(r1b.real.frameHash).toBe(r1b.sim.frameHash);

      // R2 (P1 #2): Non-strip on_break (corrode_niter_flare) MUST NOT consume enemyShieldBrokenByStrip,
      // so outer corrode_niter_bite damage does not double-strip enemy's fresh uni_rubble_ward (+7 shield).
      const r2P0: SpeciesDef = { ...baseNiter, id: 'sp_r2_p0', stats: { hp: 24, atk: 12, def: 2, spd: 30 }, startingShield: 0 };
      const r2E0: SpeciesDef = {
        ...baseStele,
        id: 'sp_r2_e0',
        stats: { hp: 100, atk: 55, def: 12, spd: 8 },
        startingShield: 5,
        skillIds: ['ember_mound_pack', 'ember_mound_pack', 'uni_rubble_ward'],
      };
      const r2 = runCustomSingle(
        { ...CODEX_DATASET, species: [r2P0, r2E0, ...CODEX_DATASET.species] },
        ['sp_r2_p0'],
        'sp_r2_e0',
        2,
      );
      expect(r2.phase).toBe('gameover');
      expect(r2.real.enemies[0]!.shield).toBe(r2.sim.enemies[0]!.shield);
      expect(r2.real.frameHash).toBe(r2.sim.frameHash);

      // R3 (P1 #3): Nested depth-2 on_break returning to depth-1 on_break AND sibling depth-1 on_break
      // MUST replay echo_tide's uni_tide_calm (-8 hostility) accurately when observable in state.lastEvents.
      const r3aP0: SpeciesDef = { ...baseStele, id: 'sp_r3a_p0', stats: { hp: 24, atk: 4, def: 2, spd: 2 }, startingShield: 5 };
      const r3aP1: SpeciesDef = { ...baseStele, id: 'sp_r3a_p1', stats: { hp: 24, atk: 4, def: 2, spd: 2 }, startingShield: 2 };
      const r3aP2: SpeciesDef = { ...baseTide, id: 'sp_r3a_p2', stats: { hp: 30, atk: 4, def: 8, spd: 2 }, startingShield: 0 };
      const r3aE0: SpeciesDef = { ...baseKnell, id: 'sp_r3a_e0', stats: { hp: 100, atk: 18, def: 14, spd: 30 }, startingShield: 0 };
      const r3a = runCustomSingle(
        { ...CODEX_DATASET, species: [r3aP0, r3aP1, r3aP2, r3aE0, ...CODEX_DATASET.species] },
        ['sp_r3a_p0', 'sp_r3a_p1', 'sp_r3a_p2'],
        'sp_r3a_e0',
        2,
      );
      expect(r3a.phase).toBe('gameover');
      expect(r3a.real.enemies[0]!.hostility).toBe(r3a.sim.enemies[0]!.hostility);
      expect(r3a.real.frameHash).toBe(r3a.sim.frameHash);

      const r3bP0: SpeciesDef = { ...baseStele, id: 'sp_r3b_p0', stats: { hp: 24, atk: 4, def: 2, spd: 2 }, startingShield: 2 };
      const r3bP1: SpeciesDef = { ...baseTide, id: 'sp_r3b_p1', stats: { hp: 32, atk: 4, def: 8, spd: 2 }, startingShield: 2 };
      const r3bE0: SpeciesDef = {
        ...baseKnell,
        id: 'sp_r3b_e0',
        stats: { hp: 100, atk: 24, def: 12, spd: 30 },
        startingShield: 0,
        skillIds: ['echo_cymbal_wave', 'echo_cymbal_wave', 'uni_root_crack'],
      };
      const r3b = runCustomSingle(
        { ...CODEX_DATASET, species: [r3bP0, r3bP1, r3bE0, ...CODEX_DATASET.species] },
        ['sp_r3b_p0', 'sp_r3b_p1'],
        'sp_r3b_e0',
        2,
      );
      expect(r3b.phase).toBe('gameover');
      expect(r3b.real.enemies[0]!.hostility).toBe(r3b.sim.enemies[0]!.hostility);
      expect(r3b.real.frameHash).toBe(r3b.sim.frameHash);

      // R4 (P1 #4): 2-enemy encounter where E0's strip_shield -> on_break kills P0 (emitting no E0 active attack_resolved)
      // and E1 subsequently uses strip_shield (corrode_rend) on P1 -> forward lookahead MUST NOT cross actors into E1!
      const r4P0: SpeciesDef = { ...baseStele, id: 'sp_r4_p0', stats: { hp: 24, atk: 4, def: 2, spd: 2 }, startingShield: 5 };
      const r4P1: SpeciesDef = { ...baseStele, id: 'sp_r4_p1', stats: { hp: 24, atk: 4, def: 2, spd: 2 }, startingShield: 0 };
      const r4E0: SpeciesDef = { ...baseThorn, id: 'sp_r4_e0', stats: { hp: 100, atk: 70, def: 10, spd: 35 }, startingShield: 0 };
      const r4E1: SpeciesDef = {
        ...baseRust,
        id: 'sp_r4_e1',
        stats: { hp: 100, atk: 70, def: 10, spd: 25 },
        startingShield: 0,
        skillIds: ['corrode_rend', 'corrode_rend', 'uni_iron_break'],
      };
      const dsR4: CodexDataset = {
        ...CODEX_DATASET,
        species: [r4P0, r4P1, r4E0, r4E1, ...CODEX_DATASET.species],
      };
      const packR4 = buildContentPack(dsR4);
      const r4Enter = enterRealCommon(packR4, 10001, ['sp_r4_p0', 'sp_r4_p1'], 'sp_r4_e0', 'sp_r4_e1');
      const r4LastB = r4Enter.state.battle!;
      const r4PreP = r4Enter.state.party;
      const r4After = step(r4Enter.state, { type: 'use_skill', skillIndex: 0 }, r4Enter.singlePack);
      expect(r4After.phase).toBe('gameover');
      const r4Frame = projectRealBattleFrame(
        r4After,
        1,
        r4LastB,
        { type: 'use_skill', skillIndex: 0 },
        r4PreP,
      );
      expect(r4Frame.enemies[0]!.charge).toBe(2);
      expect(r4Frame.enemies[1]!.charge).toBe(2);

      // R5 (P2 #5): Enemy on_turn_end passive breaking shield & killing P0 MUST finish its post-damage shield
      // BEFORE bench echo_bamboo promotes (matching src/sim/battle/passives.ts:340-372).
      const skEotDmgShield: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_r5_eot_dmg_sh',
        name: '末息震壁',
        trigger: 'on_turn_end',
        target: 'enemy_single',
        cost: { type: 'none' },
        effects: [
          { kind: 'damage', power: 40 },
          { kind: 'shield', power: 8 },
        ],
      };
      const skPassWait: SkillDef = {
        ...CODEX_DATASET.skills[0]!,
        id: 'sk_r5_wait',
        name: '静守',
        trigger: 'active',
        target: 'self',
        cost: { type: 'none' },
        chargeGain: 0,
        effects: [{ kind: 'shield', power: 1 }],
      };
      const r5P0: SpeciesDef = { ...baseStele, id: 'sp_r5_p0', stats: { hp: 24, atk: 4, def: 2, spd: 2 }, startingShield: 2, skillIds: ['sk_r5_wait', 'sk_r5_wait', 'sk_r5_wait'] };
      const r5E0: SpeciesDef = { ...baseStele, id: 'sp_r5_e0', stats: { hp: 50, atk: 40, def: 10, spd: 30 }, startingShield: 0, skillIds: ['sk_r5_wait', 'sk_r5_wait', 'sk_r5_eot_dmg_sh'] };
      const r5 = runCustomSingle(
        {
          ...CODEX_DATASET,
          skills: [skEotDmgShield, skPassWait, ...CODEX_DATASET.skills],
          species: [r5P0, r5E0, ...CODEX_DATASET.species],
        },
        ['sp_r5_p0', 'echo_bamboo'],
        'sp_r5_e0',
        1,
      );
      expect(r5.phase).toBe('battle');
      expect(r5.sim.enemies[0]!.hp).toBe(r5.real.enemies[0]!.hp);
      expect(r5.sim.enemies[0]!.shield).toBe(r5.real.enemies[0]!.shield);
      expect(r5.real.frameHash).toBe(r5.sim.frameHash);

      // R6 (Round-2 P1 #1): Simultaneous shield-break + non-lethal HP damage in depth-1 echo_knell_ring
      // triggers depth-2 echo_knell_ring BEFORE P1's uni_tide_calm (-8 hostility -> 26).
      // didNonDamageOnHitExecute MUST scan past the intervening on_break wave to observe P1's uni_tide_calm!
      const r6P0: SpeciesDef = { ...baseStele, id: 'sp_r6_p0', stats: { hp: 24, atk: 4, def: 6, spd: 2 }, startingShield: 5 };
      const r6P1: SpeciesDef = { ...baseTide, id: 'sp_r6_p1', stats: { hp: 34, atk: 4, def: 6, spd: 2 }, startingShield: 2 };
      const r6P2: SpeciesDef = { ...baseStele, id: 'sp_r6_p2', stats: { hp: 24, atk: 4, def: 6, spd: 2 }, startingShield: 0 };
      const r6E0: SpeciesDef = { ...baseKnell, id: 'sp_r6_e0', stats: { hp: 100, atk: 55, def: 10, spd: 30 }, startingShield: 0 };
      const r6 = runCustomSingle(
        { ...CODEX_DATASET, species: [r6P0, r6P1, r6P2, r6E0, ...CODEX_DATASET.species] },
        ['sp_r6_p0', 'sp_r6_p1', 'sp_r6_p2'],
        'sp_r6_e0',
        2,
        20260701,
      );
      expect(r6.phase).toBe('gameover');
      expect(r6.sim.enemies[0]!.hostility).toBe(26);
      expect(r6.real.enemies[0]!.hostility).toBe(26);
      expect(r6.real.frameHash).toBe(r6.sim.frameHash);

      // R7 (Round-2 P1 #2): Depth-2 passive executeSkill MUST NOT call getActivePlayer(ctx) to promote P1 mid-passive
      // when depth-1 echo_knell_ring KO'd P0 and broke P1's shield (matching src/sim/battle/passives.ts:182: activeIndex stays 0!).
      const r7P0: SpeciesDef = { ...baseStele, id: 'sp_r7_p0', stats: { hp: 24, atk: 4, def: 4, spd: 2 }, startingShield: 5 };
      const r7P1: SpeciesDef = { ...baseTide, id: 'sp_r7_p1', stats: { hp: 34, atk: 4, def: 4, spd: 2 }, startingShield: 2 };
      const r7P2: SpeciesDef = { ...baseStele, id: 'sp_r7_p2', stats: { hp: 24, atk: 4, def: 4, spd: 2 }, startingShield: 0 };
      const r7 = runCustomSingle(
        { ...CODEX_DATASET, species: [r7P0, r7P1, r7P2, r6E0, ...CODEX_DATASET.species] },
        ['sp_r7_p0', 'sp_r7_p1', 'sp_r7_p2'],
        'sp_r6_e0',
        2,
        20260701,
      );
      expect(r7.phase).toBe('gameover');
      expect(r7.real.activeIndex).toBe(0);
      expect(r7.sim.activeIndex).toBe(0);
      expect(r7.real.frameHash).toBe(r7.sim.frameHash);
    });
  });
});
