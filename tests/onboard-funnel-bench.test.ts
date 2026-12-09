import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  DEFAULT_BROWSER_RUN_MODE_FLAGS,
  buildBrowserRunModeLoadoutPatch,
} from '../src/save/browserModes';
import { createRun, type RunState, type SimEvent } from '../src/sim';
import {
  DEFAULT_MAX_FLOORS,
  DEFAULT_MAX_STEPS_PER_RUN,
  DEFAULT_SEED_START,
  FUNNEL_MILESTONE_IDS,
  MAX_BOUNDED_FLOORS,
  NOVICE_ARCHETYPE_IDS,
  aggregateArchetypeMetrics,
  computeNoviceFunnelReportHash,
  didAchieveFiveFloorVictory,
  didActiveSkillExecute,
  didManualSwitchExecute,
  formatNoviceFunnelHelp,
  formatNoviceFunnelMarkdown,
  isPreTurnActionIgnored,
  normalizeBenchmarkOptions,
  parseNoviceFunnelCliArgs,
  runNoviceFunnelBenchmark,
  selectExploreStepInput,
  simulateNoviceRun,
  type ArchetypeFunnelMetrics,
  type NoviceArchetypeId,
  type NoviceFunnelBenchmarkReport,
  type NoviceRunResult,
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

  it('[P1-1] distinguishes pre-turn action_ignored from mid-turn invalidation + turn resolution', () => {
    const preTurnOnly: readonly SimEvent[] = [
      { type: 'action_ignored', inputType: 'use_skill', reason: 'skill_on_cooldown' },
    ];
    expect(isPreTurnActionIgnored(preTurnOnly)).toBe(true);

    const midTurnStacksLost: readonly SimEvent[] = [
      {
        type: 'attack_resolved',
        actorUid: 'enemy_1',
        targetUid: 'beast_1',
        skillId: 'enemy_strike',
        damage: 14,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 0,
      },
      { type: 'action_ignored', inputType: 'use_skill', reason: 'stacks_lost_mid_turn' },
    ];
    expect(isPreTurnActionIgnored(midTurnStacksLost)).toBe(false);

    const midTurnPactAndGameover: readonly SimEvent[] = [
      {
        type: 'attack_resolved',
        actorUid: 'enemy_1',
        targetUid: 'beast_1',
        skillId: 'enemy_strike',
        damage: 99,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 0,
      },
      { type: 'action_ignored', inputType: 'attempt_pact', reason: 'pact_condition_invalidated_mid_turn' },
      { type: 'unit_fainted', uid: 'beast_1', side: 'player' },
      { type: 'phase_changed', from: 'battle', to: 'gameover' },
    ];
    expect(isPreTurnActionIgnored(midTurnPactAndGameover)).toBe(false);
    expect(isPreTurnActionIgnored([])).toBe(false);
    expect(isPreTurnActionIgnored(null)).toBe(false);
  });

  it('[P1-2] prevents pre-action KO from falsely crediting first_party_switch or first_skill_cast', () => {
    // Faster enemy KOs active ally before player switch executes -> auto-promotion switch is NOT manual switch
    const preSwitchKoEvents: readonly SimEvent[] = [
      {
        type: 'attack_resolved',
        actorUid: 'enemy_1',
        targetUid: 'beast_0',
        skillId: 'enemy_strike',
        damage: 80,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 0,
      },
      { type: 'unit_fainted', uid: 'beast_0', side: 'player' },
      { type: 'active_switched', fromIndex: 0, toIndex: 1 },
    ];
    expect(didManualSwitchExecute(preSwitchKoEvents, 0, 1, 'beast_0')).toBe(false);

    // Genuine manual switch before any faint executes cleanly
    const realSwitchEvents: readonly SimEvent[] = [
      { type: 'active_switched', fromIndex: 0, toIndex: 1 },
      {
        type: 'attack_resolved',
        actorUid: 'enemy_1',
        targetUid: 'beast_1',
        skillId: 'enemy_strike',
        damage: 12,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 0,
      },
    ];
    expect(didManualSwitchExecute(realSwitchEvents, 0, 1, 'beast_0')).toBe(true);
    expect(didManualSwitchExecute(realSwitchEvents, 0, 2, 'beast_0')).toBe(false);
    expect(
      didManualSwitchExecute(
        [{ type: 'action_ignored', inputType: 'switch_active', reason: 'member_fainted' }],
        0,
        1,
        'beast_0',
      ),
    ).toBe(false);

    // Faster enemy KOs active ally (including enemy self-status) before player skill executes -> NOT skill cast
    const preSkillKoEvents: readonly SimEvent[] = [
      {
        type: 'attack_resolved',
        actorUid: 'enemy_1',
        targetUid: 'beast_0',
        skillId: 'ember_kindle',
        damage: 85,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 0,
      },
      { type: 'status_applied', targetUid: 'enemy_1', statusId: 'ember', stacks: 2 },
      { type: 'unit_fainted', uid: 'beast_0', side: 'player' },
      { type: 'active_switched', fromIndex: 0, toIndex: 1 },
    ];
    expect(didActiveSkillExecute(preSkillKoEvents, 'beast_0')).toBe(false);

    // Mid-turn stacks_lost_mid_turn -> NOT skill cast
    const midTurnStacksLost: readonly SimEvent[] = [
      {
        type: 'attack_resolved',
        actorUid: 'enemy_1',
        targetUid: 'beast_0',
        skillId: 'enemy_strike',
        damage: 10,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 0,
      },
      { type: 'action_ignored', inputType: 'use_skill', reason: 'stacks_lost_mid_turn' },
    ];
    expect(didActiveSkillExecute(midTurnStacksLost, 'beast_0')).toBe(false);

    // Player acts before later faint -> DOES count as skill cast
    const actedThenFaintedEvents: readonly SimEvent[] = [
      {
        type: 'attack_resolved',
        actorUid: 'beast_0',
        targetUid: 'enemy_1',
        skillId: 'echo_bell',
        damage: 20,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 0,
      },
      {
        type: 'attack_resolved',
        actorUid: 'enemy_1',
        targetUid: 'beast_0',
        skillId: 'enemy_strike',
        damage: 90,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 0,
      },
      { type: 'unit_fainted', uid: 'beast_0', side: 'player' },
    ];
    expect(didActiveSkillExecute(actedThenFaintedEvents, 'beast_0')).toBe(true);

    // Player uses non-damage heal/weakness skill (e.g. uni_moss_dew) and survives -> DOES count
    const nonDamageSkillEvents: readonly SimEvent[] = [
      {
        type: 'heal_resolved',
        actorUid: 'beast_1',
        targetUid: 'beast_1',
        amount: 12,
        resultingHp: 84,
      },
      { type: 'weakness_applied', targetUid: 'enemy_1', stacks: 2, totalWeakness: 2 },
    ];
    expect(didActiveSkillExecute(nonDamageSkillEvents, 'beast_1')).toBe(true);
  });

  it('[P1-3] hardens exported helpers against prototype keys, null/sparse arrays, and malformed CLI values', () => {
    const protoAgg = aggregateArchetypeMetrics('__proto__' as NoviceArchetypeId, [], 5);
    expect(protoAgg.archetype).toBe('blind_j');
    expect(typeof protoAgg.label).toBe('string');
    expect(protoAgg.label.length).toBeGreaterThan(0);
    expect(protoAgg.runs).toBe(0);

    const nullElemAgg = aggregateArchetypeMetrics(
      'blind_j',
      [null as unknown as NoviceRunResult, undefined as unknown as NoviceRunResult],
      5,
    );
    expect(nullElemAgg.runs).toBe(0);
    expect(nullElemAgg.deathsByFloor).toHaveLength(5);

    const nullListAgg = aggregateArchetypeMetrics(
      'blind_j',
      null as unknown as readonly NoviceRunResult[],
      5,
    );
    expect(nullListAgg.runs).toBe(0);

    const protoSim = simulateNoviceRun('__proto__' as NoviceArchetypeId, 1001, {
      maxStepsPerRun: 1,
    });
    expect(protoSim.archetype).toBe('blind_j');
    expect(protoSim.maxFloors).toBe(DEFAULT_MAX_FLOORS);

    const dirtyCli = parseNoviceFunnelCliArgs([
      null as unknown as string,
      123 as unknown as string,
      '--runs=2',
    ]);
    expect(dirtyCli.unknownFlags).toEqual([]);
    expect(dirtyCli.options.runs).toBe(2);

    const nullCli = parseNoviceFunnelCliArgs(null as unknown as readonly string[]);
    expect(nullCli.unknownFlags).toEqual([]);
    expect(nullCli.options).toEqual({});

    // Malformed CLI flag values parse cleanly and normalize safely without throwing
    const malformedCli = parseNoviceFunnelCliArgs([
      '--runs=abc',
      '--seedStart=Infinity',
      '--maxStepsPerRun=0',
      '--maxFloors=NaN',
      '--archetypes=bogus',
    ]);
    expect(malformedCli.unknownFlags).toEqual([]);
    const normalizedMalformed = normalizeBenchmarkOptions(malformedCli.options);
    expect(normalizedMalformed.runs).toBe(0);
    expect(normalizedMalformed.seedStart).toBe(DEFAULT_SEED_START);
    expect(normalizedMalformed.maxStepsPerRun).toBe(1);
    expect(normalizedMalformed.maxFloors).toBe(DEFAULT_MAX_FLOORS);
    expect(normalizedMalformed.archetypes).toEqual([...NOVICE_ARCHETYPE_IDS]);

    const negativeRunsCli = parseNoviceFunnelCliArgs(['--runs=-5']);
    expect(normalizeBenchmarkOptions(negativeRunsCli.options).runs).toBe(0);
  });

  it('[P2-1] resolves pending explore prompts before emergency fainted-active switch', () => {
    const base = createRun(1001, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
      maxFloors: 5,
      rollStarterAffixes: true,
      ...buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS),
    });

    const faintedActiveParty = {
      ...base.party,
      activeIndex: 0,
      members: base.party.members.map((m, idx) => (idx === 0 ? { ...m, hp: 0 } : m)),
    };

    const withShrinePending: RunState = {
      ...base,
      party: faintedActiveParty,
      pendingShrineOffer: {
        shrineId: 'shrine-1-0',
        relicIds: ['relic_moon_lantern', 'relic_jade_bell'],
      },
    };
    const shrineDecision = selectExploreStepInput(withShrinePending, 'guided_pact_and_switch', 1);
    expect(shrineDecision.input.type).toBe('choose_reward');
    expect(shrineDecision.isManualSwitch).toBe(false);

    const withSanctuaryPending: RunState = {
      ...base,
      party: faintedActiveParty,
      pendingSanctuaryId: 'sanctuary-1-0',
    };
    const sanctuaryDecision = selectExploreStepInput(
      withSanctuaryPending,
      'explorer_no_pact',
      1,
    );
    expect(sanctuaryDecision.input).toEqual({ type: 'choose_sanctuary', choice: 'kindle' });
    expect(sanctuaryDecision.isManualSwitch).toBe(false);

    // Without any pending prompt, fainted active still triggers emergency switch (not manual)
    const noPending: RunState = {
      ...base,
      party: faintedActiveParty,
    };
    const switchDecision = selectExploreStepInput(noPending, 'blind_j', 1);
    expect(switchDecision.input).toEqual({ type: 'switch_active', memberIndex: 1 });
    expect(switchDecision.isManualSwitch).toBe(false);
  });

  it('[P2-2] requires cleared && maxFloors >= 5 for milestones.f5_victory (no false credit on F6 defeat)', () => {
    expect(didAchieveFiveFloorVictory(false, 6)).toBe(false);
    expect(didAchieveFiveFloorVictory(true, 6)).toBe(true);
    expect(didAchieveFiveFloorVictory(true, 5)).toBe(true);
    expect(didAchieveFiveFloorVictory(false, 5)).toBe(false);
    expect(didAchieveFiveFloorVictory(true, 4)).toBe(false);

    // A maxFloors=6 run defeated on Floor 6 must NOT report f5_victory
    const defeatedOnF6Run: NoviceRunResult = {
      archetype: 'guided_pact_and_switch',
      seed: 1001,
      maxFloors: 6,
      cleared: false,
      gameover: true,
      timedOut: false,
      maxFloorReached: 6,
      deathFloor: 6,
      deathCause: 'ember_brazier',
      killerSpeciesId: 'ember_brazier',
      stepsTaken: 300,
      ticksTaken: 400,
      battlesWon: 12,
      relicsCollected: 9,
      pactsAttempted: 2,
      pactsSucceeded: 1,
      milestones: {
        entered_f1: true,
        first_battle: true,
        first_skill_cast: true,
        first_party_switch: true,
        first_pact_attempted: true,
        first_pact_succeeded: true,
        first_relic_claimed: true,
        f1_cleared_f2_entered: true,
        f2_cleared_f3_entered: true,
        f5_victory: didAchieveFiveFloorVictory(false, 6),
      },
      finalStateHash: 'deadbeef',
    };
    const agg = aggregateArchetypeMetrics('guided_pact_and_switch', [defeatedOnF6Run], 6);
    expect(agg.clearCount).toBe(0);
    expect(agg.gameoverCount).toBe(1);
    expect(agg.milestoneCounts.f5_victory).toBe(0);
    expect(agg.milestoneRates.f5_victory).toBe(0);
  });
});
