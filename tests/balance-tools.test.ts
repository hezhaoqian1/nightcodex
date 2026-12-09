import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { CODEX_DATASET, type CodexDataset, type SkillDef, type SpeciesDef } from '../src/data/index';
import { createRun, type BattleState, type RunState } from '../src/sim/index';
import {
  createSeedRange as createLiveSeedRange,
  parseLiveBenchCliArgs,
  resolveBenchAttackerModifiers,
  runLiveEngineBench,
  simulateLiveRun,
} from '../tools/balance/live-sim-bench';
import {
  parseParityCliArgs,
  projectRealBattleFrame,
  verifyLiveBenchLockstep,
} from '../tools/balance/parity-check';
import {
  createSeedRange as createSimSeedRange,
  formatSimHelp,
  parseSimCliArgs,
  runBatchSimulation,
  simulateRun,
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

      for (const badBonus of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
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

  describe('tools/balance/sim.ts WeakMap cache & draft equivalence', () => {
    it('produces bit-identical results across cached dataset reuse, fresh clones, and varied maxFloor values', () => {
      const seeds = createSimSeedRange(10001, 25);
      const freshCloneA: CodexDataset = { ...CODEX_DATASET };
      const freshCloneB: CodexDataset = { ...CODEX_DATASET };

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
      const f7Fresh = simulateRun({ ...CODEX_DATASET }, 10001, { maxFloor: 7 });
      expect(f7Cached.runHash).toBe(f7Fresh.runHash);

      // Explicit startingSpeciesIds draft matches & rejects unknown species
      const explicitA = simulateRun(CODEX_DATASET, 10001, {
        maxFloor: 2,
        startingSpeciesIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
      });
      const explicitB = simulateRun({ ...CODEX_DATASET }, 10001, {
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
      ];
      for (const badArgs of invalidCases) {
        const res = parseSimCliArgs(badArgs);
        expect(res.kind, `Expected error for args: ${badArgs.join(' ')}`).toBe('error');
      }
    });

    it('handles --help cleanly and rejects malformed CLI flags with exit code 2 without running sims', () => {
      const helpRes = runToolCli('tools/balance/sim.ts', ['--help']);
      expect(helpRes.status).toBe(0);
      expect(helpRes.stdout).toContain('--runs=');
      expect(helpRes.stdout).not.toContain('Result Hash');

      for (const badArgs of [
        ['--unknown'],
        ['--runs=10abc'],
        ['--runs=0'],
        ['--max-floor=0.5'],
        ['--codex-bonus=NaN'],
      ]) {
        const res = runToolCli('tools/balance/sim.ts', badArgs);
        expect(res.status, `sim.ts ${badArgs.join(' ')} should exit 2`).toBe(2);
        expect(res.stderr.trim().length).toBeGreaterThan(0);
        expect(res.stdout.trim()).toBe('');
      }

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
      expect(valid.kind).toBe('run');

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

      for (const badArgs of [
        ['--runs=10abc'],
        ['--max-floors=10000000000'],
        ['--starters=fake_species_id'],
      ]) {
        const res = runToolCli('tools/balance/live-sim-bench.ts', badArgs);
        expect(res.status, `live-sim-bench ${badArgs.join(' ')} should exit 2`).toBe(2);
        expect(res.stderr.trim().length).toBeGreaterThan(0);
        expect(res.stdout.trim()).toBe('');
      }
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
        '--scenario=normalized_spd_initiative',
        '--seeds=10001,10002',
        '--max-floors=5',
      ]);
      expect(valid.kind).toBe('run');

      const badCases: readonly (readonly string[])[] = [
        ['--unknown'],
        ['--max-steps=10'],
        ['--limit=5'],
        ['--seeds='],
        ['--seeds=abc'],
        ['--seeds=10001,abc'],
        ['--seeds=10001xyz'],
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

      // Subprocess check: --scenario=bad WITHOUT --skip-live must exit 2 cleanly (NOT crash with exit 1 after lockstep)
      for (const badArgs of [
        ['--seeds=10001,abc'],
        ['--seeds=-1'],
        ['--scenario='],
        ['--scenario=bad'],
        ['--max-floors=0'],
        ['--max-steps=10'],
      ]) {
        const res = runToolCli('tools/balance/parity-check.ts', badArgs);
        expect(res.status, `parity-check ${badArgs.join(' ')} should exit 2`).toBe(2);
        expect(res.stderr.trim().length).toBeGreaterThan(0);
        expect(res.stdout.trim()).toBe('');
      }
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
});
