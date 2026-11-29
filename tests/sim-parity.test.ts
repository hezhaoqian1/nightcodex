import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CODEX_DATASET } from '../src/data/index';
import {
  findUnknownLiveBenchFlags,
  formatLiveBenchHelp,
  simulateLiveRun,
} from '../tools/balance/live-sim-bench';
import {
  computePillarStatus,
  findUnknownFlags,
  formatParityCompactSummary,
  formatParityReportMarkdown,
  runLegacyVsRealParitySuite,
  verifyLiveBenchLockstep,
  type LegacyScenarioResult,
} from '../tools/balance/parity-check';
import {
  computeCanonicalFrameHash,
  runStandaloneBattleTrace,
  type CanonicalBattleFrameBody,
} from '../tools/balance/sim';

function requireScenario(
  scenarios: readonly LegacyScenarioResult[],
  id: string,
): LegacyScenarioResult {
  const found = scenarios.find((s) => s.id === id);
  expect(found, `Expected scenario "${id}" to exist`).toBeDefined();
  if (found === undefined) {
    throw new Error(`Missing scenario "${id}"`);
  }
  return found;
}

describe('Nightcodex frame-by-frame engine parity harness', () => {
  it('verifies 100% frame-by-frame lockstep and mid-run JSON round-trip between live-sim-bench and src/sim', () => {
    const seeds = [10001, 10002, 10003] as const;
    const reportA = verifyLiveBenchLockstep(seeds, 5);
    const reportB = verifyLiveBenchLockstep(seeds, 5);

    expect(reportA.allMatched).toBe(true);
    expect(reportA.firstDivergenceFrame).toBeNull();
    expect(reportA.firstDivergenceSeed).toBeNull();
    expect(reportA.matchedFrames).toBe(reportA.totalFrames);
    expect(reportA.totalFrames).toBeGreaterThan(300);
    expect(reportA.reportHash).toBe(reportB.reportHash);
    expect(reportA).toEqual(reportB);

    expect(reportA.seedResults).toHaveLength(3);
    for (const row of reportA.seedResults) {
      expect(row.passed).toBe(true);
      expect(row.roundTripHashMatched).toBe(true);
      expect(row.firstDivergenceFrame).toBeNull();
      expect(row.matchedFrames).toBe(row.totalFrames);
      expect(row.serializedRoundTripFrame).toBeGreaterThan(0);
    }

    // Recording steps must be 100% side-effect free vs default simulateLiveRun
    const untraced = simulateLiveRun(10001, { maxFloors: 5 });
    const traced = simulateLiveRun(10001, { maxFloors: 5, recordSteps: true });
    expect(untraced.initialStateHash).toBeUndefined();
    expect(untraced.recordedSteps).toBeUndefined();
    expect(traced.initialStateHash).toMatch(/^[0-9a-f]+$/);
    expect(traced.recordedSteps).toBeDefined();
    expect(traced.finalStateHash).toBe(untraced.finalStateHash);
    expect(traced.stepsTaken).toBe(untraced.stepsTaken);
    expect(traced.ticksTaken).toBe(untraced.ticksTaken);
    expect(traced.cleared).toBe(untraced.cleared);
    expect(traced.gameover).toBe(untraced.gameover);
    expect(traced.floorReached).toBe(untraced.floorReached);
    if (traced.recordedSteps !== undefined) {
      expect(traced.recordedSteps.length).toBeGreaterThan(50);
      const lastStep = traced.recordedSteps[traced.recordedSteps.length - 1];
      expect(lastStep?.frameIndex).toBe(traced.recordedSteps.length);
      expect(lastStep?.stateHash).toBe(traced.finalStateHash);
    }
  });

  it('deterministically pinpoints Frame 0 raw divergence and Frame 1 normalized divergences between sim.ts and src/sim', () => {
    const suiteA = runLegacyVsRealParitySuite();
    const suiteB = runLegacyVsRealParitySuite();

    expect(suiteA.reportHash).toBe(suiteB.reportHash);
    expect(suiteA).toEqual(suiteB);
    expect(suiteA.scenarioCount).toBe(7);
    // M2-D3 (e992397) + pure-integer sim.ts + effectiveDef/spd projection aligned 4/7 scenarios to 0 diffs!
    expect(suiteA.matchedScenarioCount).toBe(4);
    expect(suiteA.divergedScenarioCount).toBe(3);

    // 1. raw_encounter_entry: M2-D3 enemySlots[] aligns ALL 10 dual-enemy stat fields (enemies.length=2, front+back, hp/maxHp/atk/def/spd),
    // while Frame 0 still diverges on starter affixes, starting charge (1 vs 0), hostility & active row convention
    const rawEntry = requireScenario(suiteA.scenarios, 'raw_encounter_entry');
    expect(rawEntry.frame0Matched).toBe(false);
    expect(rawEntry.firstDivergenceFrame).toBe(0);
    expect(rawEntry.fieldDiffs.length).toBeGreaterThan(0);
    const rawFields = new Set(rawEntry.fieldDiffs.map((d) => d.field));
    expect(rawFields.has('enemies.length')).toBe(false);
    expect(rawFields.has('enemies[0].speciesId')).toBe(false);
    expect(rawFields.has('enemies[1].speciesId')).toBe(false);
    expect(rawFields.has('enemies[0].row')).toBe(false);
    expect(rawFields.has('enemies[1].row')).toBe(false);
    expect(rawFields.has('enemies[0].maxHp')).toBe(false);
    expect(rawFields.has('enemies[0].atk')).toBe(false);
    expect(rawFields.has('enemies[1].maxHp')).toBe(false);
    expect(rawFields.has('enemies[1].atk')).toBe(false);
    expect(rawFields.has('party[0].row')).toBe(true);
    expect(rawFields.has('party[0].charge')).toBe(true);

    // 2. All 6 normalized_* scenarios match bit-for-bit at Frame 0; 4/6 are 100% ZERO-DIFF across ALL frames!
    for (const id of [
      'normalized_basic_attack',
      'normalized_hp_pct_finisher',
      'normalized_charge_gated_skill',
      'normalized_switch_and_sweep',
    ] as const) {
      const aligned = requireScenario(suiteA.scenarios, id);
      expect(aligned.frame0Matched, `${id} should match at Frame 0`).toBe(true);
      expect(aligned.firstDivergenceFrame, `${id} should be 100% zero-diff`).toBeNull();
      expect(aligned.fieldDiffs, `${id} should have zero diffs`).toEqual([]);
    }

    // Scenario 4: verify both engines still explicitly reject charge:2 with insufficient_charge at Frame 1
    const chargeGate = requireScenario(suiteA.scenarios, 'normalized_charge_gated_skill');
    expect(chargeGate.actionRejectionDiff).toBeNull();
    expect(chargeGate.frameComparisons[1]?.realRejectedReason).toBe('insufficient_charge');
    expect(chargeGate.frameComparisons[1]?.standaloneRejectedReason).toBe('insufficient_charge');

    // Scenario 6: M2-D3 aligned ALL of Frame 0 & Frame 1 (uni_moss_dew calm_hostility -10, heal +12, corrode DoT/DEF shred, pactChanceBp=6800)!
    // First divergence moves to Frame 2 (post-pact recruit party.length 3 vs 2, battle status clear & 10% post-battle heal).
    const pactEnrage = requireScenario(suiteA.scenarios, 'normalized_pact_and_enrage');
    expect(pactEnrage.frame0Matched).toBe(true);
    expect(pactEnrage.frameComparisons[1]?.matched).toBe(true);
    expect(pactEnrage.firstDivergenceFrame).toBe(2);
    const pactFields = new Set(pactEnrage.fieldDiffs.map((d) => d.field));
    expect(pactFields.has('party.length')).toBe(true);

    // Scenario 7: Director Pillar 4 — M2-D3 aligned speed order, uni_root_crack on_break, seal_rebound (+10 shield -> 27===27), def & charge!
    // ONLY 1 single field (1 HP: 73 vs 72) remains due to post-skill (combat.ts:2249) vs mid-multihit (sim.ts:1012) on_break ordering.
    const spdInit = requireScenario(suiteA.scenarios, 'normalized_spd_initiative');
    expect(spdInit.frame0Matched).toBe(true);
    expect(spdInit.firstDivergenceFrame).toBe(1);
    expect(spdInit.fieldDiffs).toHaveLength(1);
    const spdHpDiff = spdInit.fieldDiffs[0];
    expect(spdHpDiff?.field).toBe('party[0].hp');
    expect(spdHpDiff?.realEngine).toBe('73');
    expect(spdHpDiff?.standaloneSim).toBe('72');

    // Explicit non-commutative differential proof: turnOrder='spd' vs 'player_first' diverge solely due to turn order
    const spdBaseConfig = {
      seed: 10006,
      floor: 1,
      starterSpeciesIds: ['seal_stele', 'corrode_moss'] as const,
      enemySpeciesId: 'corrode_thorn',
      mode: 'normalized_entry' as const,
      actions: [{ type: 'use_skill' as const, skillIndex: 1 }],
    };
    const traceSpdOrder = runStandaloneBattleTrace(CODEX_DATASET, {
      ...spdBaseConfig,
      turnOrder: 'spd',
    });
    const tracePlayerFirst = runStandaloneBattleTrace(CODEX_DATASET, {
      ...spdBaseConfig,
      turnOrder: 'player_first',
    });
    expect(traceSpdOrder.frames[0]?.frameHash).toBe(tracePlayerFirst.frames[0]?.frameHash);
    expect(traceSpdOrder.frames[1]?.frameHash).not.toBe(tracePlayerFirst.frames[1]?.frameHash);
    expect(traceSpdOrder.frames[1]?.party[0]?.hp).toBe(72);
    expect(tracePlayerFirst.frames[1]?.party[0]?.hp).toBe(104);
    expect(traceSpdOrder.frames[1]?.party[0]?.shield).toBe(27);
    expect(tracePlayerFirst.frames[1]?.party[0]?.shield).toBe(15);

    // Pre-enemy validation gate under turnOrder='spd': rejected player input MUST NOT let faster enemies attack
    const rejectedSpdTrace = runStandaloneBattleTrace(CODEX_DATASET, {
      seed: 10007,
      floor: 1,
      starterSpeciesIds: ['ember_brazier', 'seal_stele'],
      enemySpeciesId: 'corrode_thorn',
      mode: 'normalized_entry',
      turnOrder: 'spd',
      actions: [{ type: 'use_skill', skillIndex: 1 }], // ember_molten requires charge=2, starts at charge=1
    });
    expect(rejectedSpdTrace.steps[0]?.actionConsumedTurn).toBe(false);
    expect(rejectedSpdTrace.steps[0]?.actionRejectedReason).toBe('insufficient_charge');
    expect(rejectedSpdTrace.frames[1]?.party[0]?.hp).toBe(rejectedSpdTrace.frames[0]?.party[0]?.hp);
    expect(rejectedSpdTrace.frames[1]?.party[0]?.shield).toBe(
      rejectedSpdTrace.frames[0]?.party[0]?.shield,
    );

    // Filtered single-scenario run & unknown scenario rejection
    const filtered = runLegacyVsRealParitySuite(['normalized_charge_gated_skill']);
    expect(filtered.scenarioCount).toBe(1);
    expect(filtered.matchedScenarioCount).toBe(1);
    expect(filtered.divergedScenarioCount).toBe(0);
    expect(() => runLegacyVsRealParitySuite(['nonexistent_scenario'])).toThrow(/Unknown scenario/);

    // Pillar board (both live=null and liveReport provided) & compact / verbose null-live formatting
    const pillarsNoLive = computePillarStatus(null, suiteA);
    expect(pillarsNoLive.length).toBe(5);
    expect(pillarsNoLive.find((p) => p.id === 'skill_cost_gates')?.aligned).toBe(true);
    expect(pillarsNoLive.find((p) => p.id === 'pillar_enemy_ai')?.aligned).toBe(true);
    expect(pillarsNoLive.find((p) => p.id === 'pillar_dual_enemies')?.aligned).toBe(false);
    expect(pillarsNoLive.find((p) => p.id === 'pillar_spd_initiative')?.aligned).toBe(false);

    const liveSample = verifyLiveBenchLockstep([10001], 2);
    const pillarsWithLive = computePillarStatus(liveSample, suiteA);
    expect(pillarsWithLive.length).toBe(6);
    expect(pillarsWithLive.find((p) => p.id === 'single_sim_lockstep')?.aligned).toBe(true);

    const compactMd = formatParityCompactSummary(null, suiteA);
    expect(compactMd).toContain('| 场景 | 第几帧 | 哪个字段 | 实机 (`src/sim`) | 模拟器 (`sim.ts`) | 类别 |');
    expect(compactMd).toContain('`party[0].hp`');
    expect(compactMd).toContain('M2-C 双敌前后排已对齐（enemies.length=2, front+back）');
    expect(compactMd).toContain('`normalized_spd_initiative`');
    expect(compactMd).toContain('导演支柱 4：速度先手');
    expect(compactMd).toContain('`normalized_basic_attack` | 无分叉');
    expect(compactMd).toContain('`normalized_hp_pct_finisher` | 无分叉');
    expect(compactMd).toContain('`normalized_charge_gated_skill` | 无分叉');
    expect(compactMd).toContain('`normalized_switch_and_sweep` | 无分叉');
    expect(compactMd).toContain('`truncated`');

    const onlyDivergedMd = formatParityCompactSummary(null, suiteA, {
      onlyDiverged: true,
      maxRowsPerScenario: Number.POSITIVE_INFINITY,
    });
    expect(onlyDivergedMd).not.toContain('`normalized_basic_attack` | 无分叉');
    expect(onlyDivergedMd).not.toContain('`normalized_charge_gated_skill` | 无分叉');
    expect(onlyDivergedMd).not.toContain('`truncated`');
    expect(onlyDivergedMd).toContain('`party[0].hp`');

    // Unknown CLI flag validator
    expect(
      findUnknownFlags([
        '--verbose',
        '--all-diffs',
        '--only-diverged',
        '--skip-live',
        '--scenario=normalized_spd_initiative',
        '--seeds=10001,10002',
        '--max-floors=5',
        '-h',
      ]),
    ).toEqual([]);
    expect(findUnknownFlags(['--scneario=foo', '--strict', '--bad'])).toEqual([
      '--scneario=foo',
      '--bad',
    ]);

    // Live-sim-bench CLI flag validation & handoff help text
    expect(
      findUnknownLiveBenchFlags([
        '--runs=2000',
        '--seed=10001',
        '--max-floors=5',
        '--max-steps=1200',
        '--starters=echo_eave,corrode_moss,ember_candle',
        '--json',
        '--help',
        '-h',
      ]),
    ).toEqual([]);
    expect(findUnknownLiveBenchFlags(['--run=200', '--runs=200', '--bad'])).toEqual([
      '--run=200',
      '--bad',
    ]);
    const benchHelp = formatLiveBenchHelp();
    expect(benchHelp).toContain('--runs=<N>');
    expect(benchHelp).toContain('--starters=<a,b,c>');
    expect(benchHelp).toContain('--json');

    const skippedVerboseMd = formatParityReportMarkdown(null, suiteA);
    expect(skippedVerboseMd).toContain('SKIPPED (`--skip-live`)');
    expect(skippedVerboseMd).toContain('`normalized_spd_initiative`');

    // Verify canonical frame hash key-order invariance & standalone trace determinism
    const traceA = runStandaloneBattleTrace(CODEX_DATASET, {
      seed: 10001,
      floor: 1,
      starterSpeciesIds: ['ember_candle', 'corrode_moss'],
      enemySpeciesId: 'corrode_moss',
      mode: 'normalized_entry',
      actions: [{ type: 'use_skill', skillIndex: 0 }],
    });
    const traceB = runStandaloneBattleTrace(CODEX_DATASET, {
      seed: 10001,
      floor: 1,
      starterSpeciesIds: ['ember_candle', 'corrode_moss'],
      enemySpeciesId: 'corrode_moss',
      mode: 'normalized_entry',
      actions: [{ type: 'use_skill', skillIndex: 0 }],
    });
    expect(traceA.traceHash).toBe(traceB.traceHash);
    expect(traceA.frames).toEqual(traceB.frames);

    const frame0 = traceA.frames[0];
    expect(frame0).toBeDefined();
    if (frame0 !== undefined) {
      const reordered: CanonicalBattleFrameBody = {
        enemies: frame0.enemies,
        party: frame0.party,
        pactConditionMet: frame0.pactConditionMet,
        pactChanceBp: frame0.pactChanceBp,
        enemyAdvantageHits: frame0.enemyAdvantageHits,
        enemyShieldBroken: frame0.enemyShieldBroken,
        floorHostility: frame0.floorHostility,
        activeIndex: frame0.activeIndex,
        phase: frame0.phase,
        turn: frame0.turn,
        frame: frame0.frame,
      };
      expect(computeCanonicalFrameHash(reordered)).toBe(frame0.frameHash);
    }

    // Verify markdown formatting contains both report hashes and every scenario id
    const liveReport = verifyLiveBenchLockstep([10001], 2);
    const md = formatParityReportMarkdown(liveReport, suiteA);
    expect(md).toContain(liveReport.reportHash);
    expect(md).toContain(suiteA.reportHash);
    for (const sc of suiteA.scenarios) {
      expect(md).toContain(sc.id);
    }
  });

  it('enforces strict src/sim/index-only import boundary across parity-check, live-sim-bench, sim, and sim-parity tests', () => {
    const rootDir = process.cwd();
    const filesToCheck: readonly { readonly relPath: string; readonly mustImportSim: boolean }[] = [
      { relPath: 'tools/balance/parity-check.ts', mustImportSim: true },
      { relPath: 'tools/balance/live-sim-bench.ts', mustImportSim: true },
      { relPath: 'tools/balance/sim.ts', mustImportSim: false },
      { relPath: 'tests/sim-parity.test.ts', mustImportSim: false },
    ];

    const importSpecifierRe = /\b(?:import|export)\b[\s\S]*?\bfrom\s*['"]([^'"]+)['"]/g;
    const bareImportRe = /\bimport\s+['"]([^'"]+)['"]/g;
    const dynamicImportRe = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;

    for (const { relPath, mustImportSim } of filesToCheck) {
      const content = readFileSync(resolve(rootDir, relPath), 'utf8');
      const specifiers: string[] = [];

      for (const match of content.matchAll(importSpecifierRe)) {
        if (match[1] !== undefined) {
          specifiers.push(match[1]);
        }
      }
      for (const match of content.matchAll(bareImportRe)) {
        if (match[1] !== undefined) {
          specifiers.push(match[1]);
        }
      }
      for (const match of content.matchAll(dynamicImportRe)) {
        if (match[1] !== undefined) {
          specifiers.push(match[1]);
        }
      }

      const simImports = specifiers.filter((spec) => spec.includes('src/sim'));
      if (mustImportSim) {
        expect(simImports.length, `${relPath} should import from src/sim/index`).toBeGreaterThan(0);
      }
      for (const simImport of simImports) {
        expect(
          simImport.endsWith('src/sim/index'),
          `${relPath} has forbidden deep src/sim import: "${simImport}"`,
        ).toBe(true);
      }
    }
  });
});
