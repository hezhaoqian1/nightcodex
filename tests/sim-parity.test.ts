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
    // M2-B aligned normalized_charge_gated_skill to 0 divergences (1 matched, 6 diverged)
    expect(suiteA.matchedScenarioCount).toBe(1);
    expect(suiteA.divergedScenarioCount).toBe(6);

    // 1. raw_encounter_entry: M2-C aligns dual-enemy formation (enemies.length=2, front+back, authored species),
    // while Frame 0 still diverges on levelScale, starter affixes, starting charge/hostility & active row convention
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
    expect(rawFields.has('enemies[0].maxHp')).toBe(true);
    expect(rawFields.has('party[0].row')).toBe(true);
    expect(rawFields.has('party[0].charge')).toBe(true);

    // 2. All 6 normalized_* scenarios match bit-for-bit at Frame 0
    const normalizedDivergingIds = [
      'normalized_basic_attack',
      'normalized_hp_pct_finisher',
      'normalized_switch_and_sweep',
      'normalized_pact_and_enrage',
      'normalized_spd_initiative',
    ] as const;

    for (const id of normalizedDivergingIds) {
      const scenario = requireScenario(suiteA.scenarios, id);
      expect(scenario.frame0Matched, `${id} should match at Frame 0`).toBe(true);
      expect(scenario.firstDivergenceFrame, `${id} should diverge at Frame 1`).toBe(1);
      expect(scenario.fieldDiffs.length, `${id} should report concrete field diffs`).toBeGreaterThan(0);
    }

    // Scenario 2: Post-M2-D3 + v1.2 CONTENT_PACK — party[0].hp (64===64), party[0].charge (2===2), enemies[0].charge (2===2) ALL ALIGNED!
    // Remaining 2 diffs: party[0].def (raw vs effectiveDef projection in parity-check) and enemies[0].hp (62 vs 63: real SPD order vs sim player_first).
    const basicAttack = requireScenario(suiteA.scenarios, 'normalized_basic_attack');
    const basicFields = new Set(basicAttack.fieldDiffs.map((d) => d.field));
    expect(basicFields.has('party[0].charge')).toBe(false);
    expect(basicFields.has('party[0].hp')).toBe(false);
    expect(basicFields.has('enemies[0].hp')).toBe(true);
    expect(basicFields.has('party[0].def')).toBe(true);

    // Scenario 3: Post-M2-D3 — ember_sear now applies +14 self-shield (9 left after EOT corrode 5); remaining gap is SPD order (real moss acts at full HP vs sim player_first).
    const hpPctFinisher = requireScenario(suiteA.scenarios, 'normalized_hp_pct_finisher');
    const hpPctFields = new Set(hpPctFinisher.fieldDiffs.map((d) => d.field));
    expect(hpPctFields.has('party[0].hp')).toBe(true);
    expect(hpPctFields.has('party[0].shield')).toBe(true);
    expect(hpPctFields.has('enemies[0].hp')).toBe(true);
    const shieldDiff = hpPctFinisher.fieldDiffs.find((d) => d.field === 'party[0].shield');
    expect(shieldDiff?.realEngine).toBe('9');
    expect(shieldDiff?.standaloneSim).toBe('14');

    // Scenario 4: M2-B aligned charge cost gate — BOTH engines reject with insufficient_charge & bit-identical hashes at Frame 0 & 1!
    const chargeGate = requireScenario(suiteA.scenarios, 'normalized_charge_gated_skill');
    expect(chargeGate.frame0Matched).toBe(true);
    expect(chargeGate.firstDivergenceFrame).toBeNull();
    expect(chargeGate.actionRejectionDiff).toBeNull();
    expect(chargeGate.fieldDiffs).toEqual([]);
    expect(chargeGate.frameComparisons[1]?.realRejectedReason).toBe('insufficient_charge');
    expect(chargeGate.frameComparisons[1]?.standaloneRejectedReason).toBe('insufficient_charge');

    // Scenario 5: Post-M2-D3 — Frame 1 party[1].hp (103===103), party[1].shield (10===10 via seal_rebound), AND Frame 2 party[0].hp/party[1].hp/enemies[0].hp ALL ALIGNED!
    // Only remaining diffs are raw vs effective def/spd projection in parity-check.ts.
    const switchSweep = requireScenario(suiteA.scenarios, 'normalized_switch_and_sweep');
    const switchFrame1Fields = new Set(switchSweep.fieldDiffs.map((d) => d.field));
    expect(switchFrame1Fields.has('party[1].shield')).toBe(false);
    expect(switchFrame1Fields.has('party[1].hp')).toBe(false);
    expect(switchFrame1Fields.has('party[1].def')).toBe(true);
    const switchFrame2 = switchSweep.frameComparisons[2];
    expect(switchFrame2).toBeDefined();
    expect(switchFrame2?.fieldDiffs.find((d) => d.field === 'party[0].hp')).toBeUndefined();

    // Scenario 6: Post-M2-D3 — Frame 1 party[0].hp (66===66), enemies[0].hostility (8===8 via calm_hostility), pactChanceBp (6800===6800) ALL ALIGNED!
    // Only remaining Frame 1 diff is raw vs effective party[0].def projection.
    const pactEnrage = requireScenario(suiteA.scenarios, 'normalized_pact_and_enrage');
    const pactFields = new Set(pactEnrage.fieldDiffs.map((d) => d.field));
    expect(pactFields.has('enemies[0].hp')).toBe(false);
    expect(pactFields.has('party[0].hp')).toBe(false);
    expect(pactFields.has('enemies[0].hostility')).toBe(false);
    expect(pactFields.has('pactChanceBp')).toBe(false);
    expect(pactFields.has('party[0].def')).toBe(true);

    // Scenario 7: Director Pillar 4 — non-commutative SPD initiative (slow seal_stele SPD=8 vs fast corrode_thorn SPD=14)
    // Post-M2-D3: party[0].shield (27===27 via seal_bulwark+seal_rebound-corrode), party[0].charge (2===2), enemies[0].charge (2===2) ALL ALIGNED!
    // Remaining 2 diffs: 1-HP float vs integer rounding on corrode_briar + uni_root_crack (73 vs 72) and raw vs effective def projection!
    const spdInit = requireScenario(suiteA.scenarios, 'normalized_spd_initiative');
    const spdFields = new Set(spdInit.fieldDiffs.map((d) => d.field));
    expect(spdFields.has('party[0].hp')).toBe(true);
    expect(spdFields.has('party[0].shield')).toBe(false);
    expect(spdFields.has('party[0].charge')).toBe(false);
    const spdHpDiff = spdInit.fieldDiffs.find((d) => d.field === 'party[0].hp');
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
    expect(pillarsNoLive.find((p) => p.id === 'pillar_dual_enemies')?.aligned).toBe(false);
    expect(pillarsNoLive.find((p) => p.id === 'pillar_spd_initiative')?.aligned).toBe(false);

    const liveSample = verifyLiveBenchLockstep([10001], 2);
    const pillarsWithLive = computePillarStatus(liveSample, suiteA);
    expect(pillarsWithLive.length).toBe(6);
    expect(pillarsWithLive.find((p) => p.id === 'single_sim_lockstep')?.aligned).toBe(true);

    const compactMd = formatParityCompactSummary(null, suiteA);
    expect(compactMd).toContain('| 场景 | 第几帧 | 哪个字段 | 实机 (`src/sim`) | 模拟器 (`sim.ts`) | 类别 |');
    expect(compactMd).toContain('`enemies[0].hp`');
    expect(compactMd).toContain('M2-C 双敌前后排已对齐（enemies.length=2, front+back）');
    expect(compactMd).toContain('`normalized_spd_initiative`');
    expect(compactMd).toContain('导演支柱 4：速度先手');
    expect(compactMd).toContain('`normalized_charge_gated_skill` | 无分叉');
    expect(compactMd).toContain('`truncated`');

    const onlyDivergedMd = formatParityCompactSummary(null, suiteA, {
      onlyDiverged: true,
      maxRowsPerScenario: Number.POSITIVE_INFINITY,
    });
    expect(onlyDivergedMd).not.toContain('`normalized_charge_gated_skill` | 无分叉');
    expect(onlyDivergedMd).not.toContain('`truncated`');
    expect(onlyDivergedMd).toContain('`enemies[0].hp`');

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
