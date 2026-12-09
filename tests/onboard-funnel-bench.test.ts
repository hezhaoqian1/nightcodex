import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { findForbiddenTerm } from '../src/data/index';
import {
  DEFAULT_MAX_FLOORS,
  DEFAULT_MAX_STEPS_PER_RUN,
  DEFAULT_SEED_START,
  FUNNEL_MILESTONE_IDS,
  MAX_BOUNDED_FLOORS,
  NOVICE_ARCHETYPE_IDS,
  aggregateArchetypeMetrics,
  computeNoviceFunnelReportHash,
  formatNoviceFunnelHelp,
  formatNoviceFunnelMarkdown,
  normalizeBenchmarkOptions,
  parseNoviceFunnelCliArgs,
  runNoviceFunnelBenchmark,
  simulateNoviceRun,
  type ArchetypeFunnelMetrics,
  type NoviceArchetypeId,
  type NoviceFunnelBenchmarkReport,
} from '../tools/balance/onboarding-funnel-bench';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const BENCH_SCRIPT_REL = 'tools/balance/onboarding-funnel-bench.ts';
const TS_LOADER_REL = './tools/balance/ts-loader.mjs';
const HEX8_RE = /^[0-9a-f]{8}$/;
const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;

function getArchetypeRow(
  report: NoviceFunnelBenchmarkReport,
  archetype: NoviceArchetypeId,
): ArchetypeFunnelMetrics {
  const found = report.archetypes.find((row) => row.archetype === archetype);
  expect(found, `missing archetype ${archetype}`).toBeDefined();
  return found!;
}

describe('M5-2 Deterministic Headless Novice Funnel Benchmark', { timeout: 30_000 }, () => {
  it('replays deterministically with bit-exact metrics and identical FNV-1a reportHash', () => {
    const reportA = runNoviceFunnelBenchmark({ runs: 6, seedStart: 1001 });
    const reportB = runNoviceFunnelBenchmark({ runs: 6, seedStart: 1001 });
    const reportOtherSeed = runNoviceFunnelBenchmark({ runs: 6, seedStart: 2001 });

    expect(reportA.version).toBe(1);
    expect(reportA.default11Enabled).toBe(true);
    expect(reportA.runs).toBe(6);
    expect(reportA.seedStart).toBe(1001);
    expect(reportA.maxFloors).toBe(DEFAULT_MAX_FLOORS);
    expect(reportA.maxStepsPerRun).toBe(DEFAULT_MAX_STEPS_PER_RUN);
    expect(reportA.reportHash).toMatch(HEX8_RE);
    expect(reportA.reportHash).toBe(reportB.reportHash);
    expect(reportA).toEqual(reportB);
    expect(reportOtherSeed.reportHash).toMatch(HEX8_RE);
    expect(reportOtherSeed.reportHash).not.toBe(reportA.reportHash);

    const { reportHash, ...body } = reportA;
    expect(computeNoviceFunnelReportHash(body)).toBe(reportHash);

    expect(reportA.archetypes.map((a) => a.archetype)).toEqual([...NOVICE_ARCHETYPE_IDS]);
    for (const row of reportA.archetypes) {
      expect(row.runs).toBe(6);
      expect(row.clearCount + row.gameoverCount + row.timeoutCount).toBe(row.runs);
      expect(row.archetypeStateHash).toMatch(HEX8_RE);
      expect(row.deathsByFloor).toHaveLength(DEFAULT_MAX_FLOORS);
      expect(row.deathsByFloor.map((d) => d.floor)).toEqual([1, 2, 3, 4, 5]);
      expect(row.milestoneRates.entered_f1).toBe(1);
      expect(row.milestoneRates.f1_cleared_f2_entered).toBe(row.f1ClearRate);
      expect(row.milestoneRates.f2_cleared_f3_entered).toBe(row.f2ClearRate);
      expect(row.milestoneRates.f5_victory).toBe(row.f5ClearRate);
      for (const id of FUNNEL_MILESTONE_IDS) {
        expect(row.milestoneRates[id]).toBeGreaterThanOrEqual(0);
        expect(row.milestoneRates[id]).toBeLessThanOrEqual(1);
        expect(row.milestoneCounts[id]).toBeGreaterThanOrEqual(0);
        expect(row.milestoneCounts[id]).toBeLessThanOrEqual(row.runs);
      }
    }
  });

  it('differentiates blind_j, explorer_no_pact, and guided_pact_and_switch behavior cleanly', () => {
    const report = runNoviceFunnelBenchmark({ runs: 10, seedStart: 1001 });
    const blind = getArchetypeRow(report, 'blind_j');
    const explorer = getArchetypeRow(report, 'explorer_no_pact');
    const guided = getArchetypeRow(report, 'guided_pact_and_switch');

    // blind_j: never pacts, never switches manually, minimal relics
    expect(blind.avgPactsAttempted).toBe(0);
    expect(blind.avgPactsSucceeded).toBe(0);
    expect(blind.pactSuccessRate).toBe(0);
    expect(blind.milestoneRates.first_party_switch).toBe(0);
    expect(blind.milestoneRates.first_pact_attempted).toBe(0);
    expect(blind.milestoneRates.first_pact_succeeded).toBe(0);
    expect(blind.milestoneRates.first_battle).toBe(1);
    expect(blind.milestoneRates.first_skill_cast).toBe(1);

    // explorer_no_pact: explores rooms, switches on low vitality, claims relics, never pacts
    expect(explorer.avgPactsAttempted).toBe(0);
    expect(explorer.avgPactsSucceeded).toBe(0);
    expect(explorer.pactSuccessRate).toBe(0);
    expect(explorer.milestoneRates.first_pact_attempted).toBe(0);
    expect(explorer.milestoneRates.first_pact_succeeded).toBe(0);
    expect(explorer.avgRelics).toBeGreaterThan(blind.avgRelics);
    expect(explorer.milestoneRates.first_relic_claimed).toBeGreaterThan(0);
    expect(explorer.milestoneRates.first_party_switch).toBeGreaterThan(0);

    // guided_pact_and_switch: switches to weakness setter, stacks weakness, attempts & succeeds pacts
    expect(guided.avgPactsAttempted).toBeGreaterThan(0);
    expect(guided.avgPactsSucceeded).toBeGreaterThan(0);
    expect(guided.pactSuccessRate).toBeGreaterThan(0);
    expect(guided.milestoneRates.first_pact_attempted).toBeGreaterThan(0);
    expect(guided.milestoneRates.first_pact_succeeded).toBeGreaterThan(0);
    expect(guided.milestoneRates.first_party_switch).toBeGreaterThan(0);
    expect(guided.milestoneRates.first_relic_claimed).toBeGreaterThan(0);
    expect(guided.avgRelics).toBeGreaterThan(blind.avgRelics);

    // Cliff killer surfacing on Floor 3 for blind_j (hits F3 wall without relics/combos)
    const blindF3 = blind.deathsByFloor.find((d) => d.floor === 3);
    expect(blindF3).toBeDefined();
    expect(blindF3!.deaths).toBeGreaterThan(0);
    expect(blindF3!.topKillers.length).toBeGreaterThan(0);
    for (const killer of blindF3!.topKillers) {
      expect(killer.speciesId.length).toBeGreaterThan(0);
      expect(killer.speciesName.length).toBeGreaterThan(0);
      expect(killer.deaths).toBeGreaterThan(0);
      expect(killer.shareOfFloorDeaths).toBeGreaterThan(0);
      expect(killer.shareOfFloorDeaths).toBeLessThanOrEqual(1);
    }

    // Markdown table includes all three sections and F2/F3 spotlight
    const md = formatNoviceFunnelMarkdown(report);
    expect(md).toContain(report.reportHash);
    expect(md).toContain('## 1. Archetype Progression Comparison');
    expect(md).toContain('## 2. Funnel Milestone Completion Rates');
    expect(md).toContain('## 3. Per-Floor Deaths & Cliff Killers (F2 & F3 Spotlight)');
    expect(md).toContain('`blind_j`');
    expect(md).toContain('`explorer_no_pact`');
    expect(md).toContain('`guided_pact_and_switch`');
    expect(md).toContain('**F2**');
    expect(md).toContain('**F3**');
  });

  it('hardens boundary and malformed inputs without throwing or looping', () => {
    for (const badRuns of [0, -5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const zeroReport = runNoviceFunnelBenchmark({ runs: badRuns, seedStart: 1001 });
      expect(zeroReport.runs).toBe(0);
      expect(zeroReport.reportHash).toMatch(HEX8_RE);
      expect(zeroReport.archetypes).toHaveLength(3);
      for (const row of zeroReport.archetypes) {
        expect(row.runs).toBe(0);
        expect(row.f1ClearRate).toBe(0);
        expect(row.f2ClearRate).toBe(0);
        expect(row.f3ClearRate).toBe(0);
        expect(row.f5ClearRate).toBe(0);
        expect(row.avgMaxFloor).toBe(0);
        expect(row.avgSteps).toBe(0);
        expect(row.avgPactsAttempted).toBe(0);
        expect(row.pactSuccessRate).toBe(0);
        expect(row.deathsByFloor).toHaveLength(DEFAULT_MAX_FLOORS);
        for (const f of row.deathsByFloor) {
          expect(f.deaths).toBe(0);
          expect(f.topKillers).toEqual([]);
        }
      }
      const zeroMd = formatNoviceFunnelMarkdown(zeroReport);
      expect(zeroMd).toContain('(0 runs)');
    }

    // maxStepsPerRun: 1 terminates immediately and safely
    const oneStepReport = runNoviceFunnelBenchmark({
      runs: 2,
      seedStart: Number.NaN,
      maxStepsPerRun: 1,
      maxFloors: 5,
    });
    expect(oneStepReport.runs).toBe(2);
    expect(oneStepReport.seedStart).toBe(DEFAULT_SEED_START);
    expect(oneStepReport.maxStepsPerRun).toBe(1);
    expect(oneStepReport.reportHash).toMatch(HEX8_RE);
    for (const row of oneStepReport.archetypes) {
      expect(row.runs).toBe(2);
      expect(row.timeoutCount).toBe(2);
      expect(row.avgSteps).toBeLessThanOrEqual(1);
    }

    // Negative seedStart, non-finite maxFloors / maxStepsPerRun, and malformed arrays
    const normalized = normalizeBenchmarkOptions({
      runs: 2.8,
      seedStart: -42,
      maxStepsPerRun: -10,
      maxFloors: 999,
      starterSpeciesIds: ['__proto__', 'nonexistent_beast'],
    });
    expect(normalized.runs).toBe(2);
    expect(normalized.seedStart).toBe(0);
    expect(normalized.maxStepsPerRun).toBe(1);
    expect(normalized.maxFloors).toBe(MAX_BOUNDED_FLOORS);
    expect(normalized.starterSpeciesIds).toEqual(['echo_eave', 'corrode_moss', 'ember_candle']);

    // Direct exported helper hardening
    const aggNaN = aggregateArchetypeMetrics('blind_j', [], Number.NaN);
    expect(aggNaN.deathsByFloor).toHaveLength(DEFAULT_MAX_FLOORS);

    const singleRes = simulateNoviceRun('guided_pact_and_switch', Number.NaN, {
      maxStepsPerRun: 0,
      maxFloors: Number.NaN,
      starterSpeciesIds: ['constructor'],
    });
    expect(singleRes.seed).toBe(DEFAULT_SEED_START);
    expect(singleRes.maxFloors).toBe(DEFAULT_MAX_FLOORS);
    expect(singleRes.timedOut).toBe(true);

    // CLI parser checks
    const parsedCli = parseNoviceFunnelCliArgs([
      '--runs=4',
      '--seedStart=2025',
      '--maxStepsPerRun=500',
      '--maxFloors=3',
      '--archetypes=blind_j,guided_pact_and_switch',
      '--json',
    ]);
    expect(parsedCli.unknownFlags).toEqual([]);
    expect(parsedCli.json).toBe(true);
    expect(parsedCli.help).toBe(false);
    expect(parsedCli.options).toEqual({
      runs: 4,
      seedStart: 2025,
      maxStepsPerRun: 500,
      maxFloors: 3,
      archetypes: ['blind_j', 'guided_pact_and_switch'],
    });

    const parsedBad = parseNoviceFunnelCliArgs(['--unknown-flag']);
    expect(parsedBad.unknownFlags).toEqual(['--unknown-flag']);
  });

  it('executes cleanly via Node ts-loader CLI (--runs=3 --json) with matching reportHash', () => {
    const stdout = execFileSync(
      process.execPath,
      [
        '--import',
        TS_LOADER_REL,
        BENCH_SCRIPT_REL,
        '--runs=3',
        '--seedStart=1001',
        '--json',
      ],
      {
        cwd: WORKTREE_ROOT,
        encoding: 'utf8',
      },
    );

    const cliReport = JSON.parse(stdout) as NoviceFunnelBenchmarkReport;
    const apiReport = runNoviceFunnelBenchmark({ runs: 3, seedStart: 1001 });

    expect(cliReport.reportHash).toMatch(HEX8_RE);
    expect(cliReport.reportHash).toBe(apiReport.reportHash);
    expect(cliReport).toEqual(apiReport);

    // Help exits cleanly (0) and unknown flags exit with status 2
    const helpRes = spawnSync(
      process.execPath,
      ['--import', TS_LOADER_REL, BENCH_SCRIPT_REL, '--help'],
      { cwd: WORKTREE_ROOT, encoding: 'utf8' },
    );
    expect(helpRes.status).toBe(0);
    expect(helpRes.stdout).toContain('--seedStart=');

    const badRes = spawnSync(
      process.execPath,
      ['--import', TS_LOADER_REL, BENCH_SCRIPT_REL, '--definitely-unknown-flag'],
      { cwd: WORKTREE_ROOT, encoding: 'utf8' },
    );
    expect(badRes.status).toBe(2);
    expect(badRes.stderr).toContain('Unknown flag(s)');
  });

  it('satisfies copy hygiene, public-sim-API-only, and determinism redlines', () => {
    const source = fs.readFileSync(path.resolve(WORKTREE_ROOT, BENCH_SCRIPT_REL), 'utf8');

    // Zero Math.random or wall-clock timestamp leakage
    expect(source).not.toContain('Math.random');
    expect(source).not.toContain('Date.now');
    expect(source).not.toContain('new Date');
    expect(source).not.toContain('performance.now');

    // Zero internal src/sim/** deep imports (only public src/sim entry allowed)
    expect(source).not.toMatch(/from\s+['"][^'"]*src\/sim\/(?!index['"])[^'"]+['"]/);
    expect(source).toMatch(/from\s+['"]\.\.\/\.\.\/src\/sim['"]/);

    // Zero forbidden originality terms & zero modern gaming slang in source, help, Markdown, JSON
    expect(findForbiddenTerm(source)).toBeNull();
    expect(source).not.toMatch(SLANG_RE);

    const helpText = formatNoviceFunnelHelp();
    expect(findForbiddenTerm(helpText)).toBeNull();
    expect(helpText).not.toMatch(SLANG_RE);

    const sampleReport = runNoviceFunnelBenchmark({ runs: 2, seedStart: 1001 });
    const sampleJson = JSON.stringify(sampleReport);
    const sampleMd = formatNoviceFunnelMarkdown(sampleReport);

    expect(findForbiddenTerm(sampleJson)).toBeNull();
    expect(sampleJson).not.toMatch(SLANG_RE);
    expect(findForbiddenTerm(sampleMd)).toBeNull();
    expect(sampleMd).not.toMatch(SLANG_RE);
    expect(sampleMd).not.toContain('undefined');
    expect(sampleMd).not.toContain('NaN');
  });
});
