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
import {
  createRun,
  step,
  type BattleState,
  type CreatureInstance,
  type RunState,
  type SimEvent,
  type SkillDef,
} from '../src/sim';
import {
  DEFAULT_MAX_FLOORS,
  DEFAULT_MAX_STEPS_PER_RUN,
  DEFAULT_SEED_START,
  FUNNEL_MILESTONE_IDS,
  MAX_BFS_CELLS,
  MAX_BOUNDED_FLOORS,
  NOVICE_ARCHETYPE_IDS,
  aggregateArchetypeMetrics,
  applyBattleSwitchTrackingUpdate,
  buildCastableSkillCandidates,
  chooseBattleDecision,
  computeNoviceFunnelReportHash,
  didAchieveFiveFloorVictory,
  didActiveSkillExecute,
  didManualSwitchExecute,
  estimateSkillStrike,
  fnv1aHash,
  formatNoviceFunnelHelp,
  formatNoviceFunnelMarkdown,
  isPreTurnActionIgnored,
  normalizeBenchmarkOptions,
  parseNoviceFunnelCliArgs,
  resolveAttackerModifiers,
  resolveRowWeightBp,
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

  it('[P1-4] aligns rowWeightBp, enemy_all aggregation, Ember hp_pct order, and relicSynergyMode with Default-11 sim', () => {
    const baseRun = createRun(1001, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
      maxFloors: 5,
      rollStarterAffixes: false,
      ...buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS),
    });

    const makeUnit = (overrides: Partial<CreatureInstance>): CreatureInstance => ({
      uid: 'unit_test',
      speciesId: 'ember_candle',
      element: 'fire',
      clan: 'ember',
      row: 'front',
      level: 1,
      hp: 100,
      maxHp: 100,
      shield: 0,
      atk: 20,
      def: 10,
      spd: 12,
      charge: 4,
      maxCharge: 4,
      weakness: 0,
      hostility: 0,
      skillIds: [],
      affixes: [],
      statuses: [],
      ...overrides,
    });

    const makeBattle = (enemies: readonly CreatureInstance[]): BattleState => ({
      turn: 1,
      encounterId: 'enc-p1-4',
      enemies,
      enemyIntents: [],
      enemyEnrageStacks: 0,
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      skillCooldowns: {},
      pactAttempts: 0,
      maxPactAttempts: 3,
      pactTargetUid: enemies[0]?.uid ?? null,
      pactFactors: {
        weakness: 0,
        sameClanCount: 0,
        hostility: 0,
        chanceBp: 2500,
        breakdown: {
          baseBp: 2500,
          weaknessBp: 0,
          sameClanBp: 0,
          hostilityPenaltyBp: 0,
        },
        bondCondition: null,
        conditionMet: true,
      },
      awaitingAction: 'player',
      isBoss: false,
    });

    // 1. resolveRowWeightBp alignment: 10000 when !hasLivingFront, 8500 when enemy_all + living front, 6000 when single-target back + living front
    expect(resolveRowWeightBp('front', 'enemy_active', undefined, true)).toBe(10000);
    expect(resolveRowWeightBp('back', 'enemy_active', undefined, false)).toBe(10000);
    expect(resolveRowWeightBp('back', 'enemy_all', undefined, true)).toBe(8500);
    expect(resolveRowWeightBp('back', 'enemy_active', undefined, true)).toBe(6000);
    expect(resolveRowWeightBp('back', 'enemy_active', 'back', true)).toBe(10000);

    const attacker = makeUnit({
      uid: 'ally_row_test',
      speciesId: 'corrode_moss',
      clan: 'corrode',
      element: 'earth',
      atk: 20,
      skillIds: ['seal_etch', 'ember_altar_ash'], // seal_etch: enemy_active power 18 earth; ember_altar_ash: enemy_all power 8 earth (clan ember)
    });
    const soloBackEnemy = makeUnit({
      uid: 'enemy_back_solo',
      speciesId: 'wild_seal_01',
      clan: 'seal',
      element: 'earth',
      row: 'back',
      hp: 100,
      maxHp: 100,
      def: 10,
    });
    const livingFrontEnemy = makeUnit({
      uid: 'enemy_front',
      speciesId: 'wild_seal_01',
      clan: 'seal',
      element: 'earth',
      row: 'front',
      hp: 100,
      maxHp: 100,
      def: 10,
    });
    const stateNoRelics: RunState = {
      ...baseRun,
      phase: 'battle',
      relics: [],
      party: { ...baseRun.party, activeIndex: 0, members: [attacker] },
    };

    // Solo back-row enemy (!hasLivingFront) must receive full 10000 bp damage (not 6000 bp)
    const soloBackBattle = makeBattle([soloBackEnemy]);
    const soloBackState: RunState = { ...stateNoRelics, battle: soloBackBattle };
    const soloBackCands = buildCastableSkillCandidates(
      soloBackState,
      soloBackBattle,
      attacker,
      0,
      soloBackEnemy,
    );
    const soloEtch = soloBackCands.find((c) => c.skillId === 'seal_etch')!;
    const soloStepRes = step(soloBackState, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    const soloActualAttack = soloStepRes.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === attacker.uid,
    );
    expect(soloActualAttack?.type).toBe('attack_resolved');
    if (soloActualAttack?.type === 'attack_resolved') {
      expect(soloEtch.estDamage).toBe(soloActualAttack.damage);
    }

    // Living front + living back: single-target hitting back uses 6000 bp, while enemy_all hitting front+back uses 10000 + 8500 bp!
    const duoBattle = makeBattle([livingFrontEnemy, soloBackEnemy]);
    const duoState: RunState = { ...stateNoRelics, battle: duoBattle };
    const duoBackSingleCands = buildCastableSkillCandidates(
      duoState,
      duoBattle,
      attacker,
      1,
      soloBackEnemy,
    );
    const duoBackEtch = duoBackSingleCands.find((c) => c.skillId === 'seal_etch')!;
    expect(duoBackEtch.estDamage).toBeLessThan(soloEtch.estDamage);

    // 2. enemy_all aggregation across ALL living enemy targets (matching real sim total damage!)
    const aoeAttacker = makeUnit({
      uid: 'ally_aoe',
      speciesId: 'corrode_moss',
      clan: 'corrode',
      element: 'wood',
      atk: 20,
      skillIds: ['corrode_cap_mist', 'corrode_spore'], // corrode_cap_mist: enemy_all power 6 wood; corrode_spore: single-target
    });
    const aoeFront = makeUnit({
      uid: 'enemy_aoe_front',
      speciesId: 'wild_seal_01',
      clan: 'seal',
      element: 'fire', // neutral vs wood
      row: 'front',
      hp: 80,
      maxHp: 80,
      def: 10,
    });
    const aoeBackFull = makeUnit({
      uid: 'enemy_aoe_back_full',
      speciesId: 'wild_seal_01',
      clan: 'seal',
      element: 'fire', // neutral vs wood
      row: 'back',
      hp: 80, // non-overkill so sim emits exact raw 8500 bp back-row damage
      maxHp: 80,
      def: 10,
    });
    const aoeNonOverkillBattle = makeBattle([aoeFront, aoeBackFull]);
    const aoeNonOverkillState: RunState = {
      ...stateNoRelics,
      party: { ...baseRun.party, activeIndex: 0, members: [aoeAttacker] },
      battle: aoeNonOverkillBattle,
    };
    const aoeNonOverkillStepRes = step(
      aoeNonOverkillState,
      { type: 'use_skill', skillIndex: 0 },
      CONTENT_PACK,
    );
    const aoeNonOverkillHits = aoeNonOverkillStepRes.lastEvents.filter(
      (ev): ev is Extract<SimEvent, { readonly type: 'attack_resolved' }> =>
        ev.type === 'attack_resolved' && ev.actorUid === aoeAttacker.uid,
    );
    expect(aoeNonOverkillHits).toHaveLength(2);
    const expectedNonOverkillAoeTotalDmg = aoeNonOverkillHits.reduce(
      (acc, ev) => acc + ev.damage + ev.blockedByShield,
      0,
    );
    const aoeNonOverkillFrontDmg = aoeNonOverkillHits.find((ev) => ev.targetUid === aoeFront.uid)!.damage;
    const aoeNonOverkillBackDmg = aoeNonOverkillHits.find((ev) => ev.targetUid === aoeBackFull.uid)!.damage;
    const corrodeCapMistDef = CONTENT_PACK.skills.find((s) => s.id === 'corrode_cap_mist')!;
    const back6000Dmg = estimateSkillStrike(
      aoeAttacker,
      aoeBackFull,
      corrodeCapMistDef,
      10000,
      10000,
      100,
      6000,
    ).totalDamage;
    expect(aoeNonOverkillBackDmg).toBeGreaterThan(back6000Dmg);
    expect(aoeNonOverkillBackDmg).toBeLessThan(aoeNonOverkillFrontDmg);
    const aoeNonOverkillCands = buildCastableSkillCandidates(
      aoeNonOverkillState,
      aoeNonOverkillBattle,
      aoeAttacker,
      0,
      aoeFront,
    );
    const aoeNonOverkillCand = aoeNonOverkillCands.find((c) => c.skillId === 'corrode_cap_mist')!;
    // Exact parity: front (10000 bp) + back (8500 bp), strictly distinct from 6000 bp back weight
    expect(aoeNonOverkillCand.estDamage).toBe(expectedNonOverkillAoeTotalDmg);
    expect(aoeNonOverkillCand.estDamage).not.toBe(aoeNonOverkillFrontDmg + back6000Dmg);
    expect(aoeNonOverkillCand.primaryEstDamage).toBe(aoeNonOverkillFrontDmg);

    const aoeBackLow = makeUnit({
      uid: 'enemy_aoe_back',
      speciesId: 'wild_seal_01',
      clan: 'seal',
      element: 'fire', // neutral vs wood
      row: 'back',
      hp: 6, // killed by AoE!
      maxHp: 60,
      def: 10,
    });
    const aoeBattle = makeBattle([aoeFront, aoeBackLow]);
    const aoeState: RunState = {
      ...stateNoRelics,
      party: { ...baseRun.party, activeIndex: 0, members: [aoeAttacker] },
      battle: aoeBattle,
    };
    const aoeStepRes = step(aoeState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const aoeHits = aoeStepRes.lastEvents.filter(
      (ev): ev is Extract<SimEvent, { readonly type: 'attack_resolved' }> =>
        ev.type === 'attack_resolved' && ev.actorUid === aoeAttacker.uid,
    );
    expect(aoeHits).toHaveLength(2);
    const expectedAoeTotalDmg = aoeHits.reduce((acc, ev) => acc + ev.damage + ev.blockedByShield, 0);
    const aoeFrontDmg = aoeHits.find((ev) => ev.targetUid === aoeFront.uid)!.damage;
    expect(expectedAoeTotalDmg).toBeGreaterThan(aoeFrontDmg);

    const aoeCands = buildCastableSkillCandidates(aoeState, aoeBattle, aoeAttacker, 0, aoeFront);
    const aoeCand = aoeCands.find((c) => c.skillId === 'corrode_cap_mist')!;
    // Must aggregate across BOTH front (10000 bp) and back (8500 bp), NOT just front alone
    expect(aoeCand.estDamage).toBe(expectedNonOverkillAoeTotalDmg);
    expect(aoeCand.primaryEstDamage).toBe(aoeFrontDmg);
    expect(aoeCand.estDamage).toBeGreaterThan(aoeCand.primaryEstDamage);
    // Must detect lethal on the low-HP back add while keeping primary target kill/weakness tracked separately
    expect(aoeCand.isLethal).toBe(true);
    expect(aoeCand.killCount).toBe(1);
    expect(aoeCand.primaryIsLethal).toBe(false);
    expect(aoeCand.weaknessGain).toBeGreaterThan(0);
    const aoeDecision = chooseBattleDecision(aoeState, aoeBattle, 'guided_pact_and_switch', false, false, -100, 0);
    expect(aoeDecision.input).toEqual({ type: 'use_skill', skillIndex: 0, targetIndex: 0 });

    // Direct estimateSkillStrike check: Ember hp_pct cost deducted BEFORE missing-HP bonus
    const emberSearDef = CONTENT_PACK.skills.find((s) => s.id === 'ember_sear')!;
    const emberActor = makeUnit({
      uid: 'ally_ember_full',
      speciesId: 'ember_candle',
      clan: 'ember',
      element: 'fire',
      hp: 100,
      maxHp: 100,
      atk: 20,
      spd: 30,
      skillIds: ['ember_sear'], // hp_pct: 1000 (10 HP), damage power: 26, fire/ember
    });
    const emberTarget = makeUnit({
      uid: 'enemy_ember_target',
      speciesId: 'wild_seal_01',
      clan: 'seal',
      element: 'earth', // neutral vs fire
      row: 'front',
      hp: 100,
      maxHp: 100,
      def: 10,
      spd: 5,
    });
    expect(
      estimateSkillStrike(emberActor, emberTarget, emberSearDef, 10000, 10000, 100, 10000, 0).totalDamage,
    ).toBe(32);
    const emberBattle = makeBattle([emberTarget]);
    const emberState: RunState = {
      ...stateNoRelics,
      party: { ...baseRun.party, activeIndex: 0, members: [emberActor] },
      battle: emberBattle,
    };
    const emberStepRes = step(emberState, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    const emberHit = emberStepRes.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === emberActor.uid,
    );
    expect(emberHit?.type).toBe('attack_resolved');
    const emberCands = buildCastableSkillCandidates(
      emberState,
      emberBattle,
      emberActor,
      0,
      emberTarget,
    );
    const emberSearCand = emberCands.find((c) => c.skillId === 'ember_sear')!;
    if (emberHit?.type === 'attack_resolved') {
      // Exact match: 32 (with 10% missing HP after hp_pct recoil), NOT 31 (at full 100/100 HP)
      expect(emberSearCand.estDamage).toBe(emberHit.damage);
      expect(emberSearCand.estDamage).toBe(32);
    }

    // 4. Active relicSynergyMode bonuses in resolveAttackerModifiers (offenseBp, detonateOffenseBp, breakWeaknessBonus, selfHpCostDeltaBp)
    const makeRelic = (id: string) => ({
      id,
      active: true,
      charges: 0,
      maxCharges: null,
      triggeredCount: 0,
    });

    // Ember 2pc (relic_moss_gourd + relic_dew_cup: neither has on_hit effects!) -> offenseBp +600, selfHpCostDeltaBp -1500
    const ember2pcState: RunState = {
      ...baseRun,
      relicSynergyMode: true,
      relics: [makeRelic('relic_moss_gourd'), makeRelic('relic_dew_cup')],
    };
    const ember2pcOffState: RunState = { ...ember2pcState, relicSynergyMode: false };
    const ember2pcMod = resolveAttackerModifiers(ember2pcState, emberActor, 'fire', undefined);
    const ember2pcOffMod = resolveAttackerModifiers(ember2pcOffState, emberActor, 'fire', undefined);
    expect(ember2pcMod.offenseBp).toBe(10600);
    expect(ember2pcMod.selfHpCostDeltaBp).toBe(-1500);
    expect(ember2pcOffMod.offenseBp).toBe(10000);
    expect(ember2pcOffMod.selfHpCostDeltaBp).toBe(0);

    // Corrode 3pc (relic_still_incense + relic_brine_jar + relic_corrode_censer: none have add_damage_bp!) -> detonateOffenseBp +1500, offenseBp +400
    const corrode3pcState: RunState = {
      ...baseRun,
      relicSynergyMode: true,
      relics: [
        makeRelic('relic_still_incense'),
        makeRelic('relic_brine_jar'),
        makeRelic('relic_corrode_censer'),
      ],
    };
    const corrode3pcMod = resolveAttackerModifiers(corrode3pcState, aoeAttacker, 'wood', undefined);
    expect(corrode3pcMod.detonateOffenseBp).toBe(11500);
    expect(corrode3pcMod.offenseBp).toBe(10400);

    // Breaker 2pc (relic_corrode_censer + relic_splinter_halberd: neither has on_break!) -> breakWeaknessBonus +1, offenseBp +400
    const breaker2pcState: RunState = {
      ...baseRun,
      relicSynergyMode: true,
      relics: [makeRelic('relic_corrode_censer'), makeRelic('relic_splinter_halberd')],
    };
    const breaker2pcMod = resolveAttackerModifiers(breaker2pcState, aoeAttacker, 'wood', undefined);
    expect(breaker2pcMod.breakWeaknessBonus).toBe(1);
    expect(breaker2pcMod.offenseBp).toBe(10400);

    // Duplicate relic IDs must NOT activate 2pc synergy
    const dupRelicState: RunState = {
      ...baseRun,
      relicSynergyMode: true,
      relics: [makeRelic('relic_moss_gourd'), makeRelic('relic_moss_gourd')],
    };
    const dupMod = resolveAttackerModifiers(dupRelicState, emberActor, 'fire', undefined);
    expect(dupMod.offenseBp).toBe(10000);
    expect(dupMod.selfHpCostDeltaBp).toBe(0);
  });

  it('[P1-5] hardens didActiveSkillExecute for undefined/empty prevActiveUid, empty events, and seal_bulwark pre-enemy-attack signals', () => {
    const enemyUids = new Set<string>(['enemy_1']);

    // Guard undefined / null / empty / non-string prevActiveUid (fail closed without throwing)
    expect(
      didActiveSkillExecute(
        [{ type: 'weakness_applied', targetUid: 'enemy_1', stacks: 1, totalWeakness: 1 }],
        undefined as unknown as string,
        enemyUids,
      ),
    ).toBe(false);
    expect(
      didActiveSkillExecute(
        [{ type: 'weakness_applied', targetUid: 'enemy_1', stacks: 1, totalWeakness: 1 }],
        null,
        enemyUids,
      ),
    ).toBe(false);
    expect(
      didActiveSkillExecute(
        [{ type: 'weakness_applied', targetUid: 'enemy_1', stacks: 1, totalWeakness: 1 }],
        '',
        enemyUids,
      ),
    ).toBe(false);

    // Empty events MUST return false (never true)
    expect(didActiveSkillExecute([], 'beast_0', enemyUids)).toBe(false);

    // seal_bulwark: player applies status_applied on enemy BEFORE enemy attacks and KOs player -> MUST return true
    const sealBulwarkThenKo: readonly SimEvent[] = [
      { type: 'status_applied', targetUid: 'enemy_1', statusId: 'seal', stacks: 2 },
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
    expect(didActiveSkillExecute(sealBulwarkThenKo, 'beast_0', enemyUids)).toBe(true);

    // Phantom non-existent 'hostility_changed' event must NOT be accepted as proof of execution
    const phantomHostilityThenKo = [
      { type: 'hostility_changed', targetUid: 'enemy_1', delta: -10 },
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
    ] as unknown as readonly SimEvent[];
    expect(didActiveSkillExecute(phantomHostilityThenKo, 'beast_0', enemyUids)).toBe(false);

    // Real step() outputs: seal_bulwark & full-HP echo_lullaby followed by same-turn enemy KO
    const realBaseRun = createRun(1001, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      rollStarterAffixes: false,
      ...buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS),
    });
    const makeSupportBattleState = (params: {
      readonly activeSkillId: string;
      readonly activeSpd: number;
      readonly activeCharge: number;
      readonly enemySpd: number;
      readonly enemyHostility: number;
      readonly benchSkillIds?: readonly string[];
      readonly includeBench?: boolean;
    }): { readonly state: RunState; readonly activeUid: string; readonly enemyUid: string } => {
      const activeUnit: CreatureInstance = {
        uid: 'ally_support_0',
        speciesId: 'echo_eave',
        element: 'water',
        clan: 'echo',
        row: 'front',
        level: 1,
        hp: 40,
        maxHp: 40,
        shield: 0,
        atk: 12,
        def: 5,
        spd: params.activeSpd,
        charge: params.activeCharge,
        maxCharge: 4,
        weakness: 0,
        hostility: 0,
        skillIds: [params.activeSkillId],
        affixes: [],
        statuses: [],
      };
      const benchUnit: CreatureInstance = {
        ...activeUnit,
        uid: 'ally_bench_1',
        speciesId: 'corrode_moss',
        element: 'wood',
        clan: 'corrode',
        row: 'back',
        hp: 100,
        maxHp: 100,
        spd: 10,
        charge: 1,
        skillIds: params.benchSkillIds ?? ['corrode_spore'],
      };
      const lethalEnemy: CreatureInstance = {
        uid: 'enemy_ko_1',
        speciesId: 'wild_seal_01',
        element: 'earth',
        clan: 'seal',
        row: 'front',
        level: 3,
        hp: 120,
        maxHp: 120,
        shield: 0,
        atk: 160,
        def: 10,
        spd: params.enemySpd,
        charge: 0,
        maxCharge: 4,
        weakness: 0,
        hostility: params.enemyHostility,
        skillIds: ['seal_etch'],
        affixes: [],
        statuses: [],
      };
      const battle: BattleState = {
        turn: 1,
        encounterId: 'enc-real-support',
        enemies: [lethalEnemy],
        enemyIntents: [],
        enemyEnrageStacks: 0,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        skillCooldowns: {},
        pactAttempts: 0,
        maxPactAttempts: 3,
        pactTargetUid: lethalEnemy.uid,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: params.enemyHostility,
          chanceBp: 2500,
          breakdown: {
            baseBp: 2500,
            weaknessBp: 0,
            sameClanBp: 0,
            hostilityPenaltyBp: params.enemyHostility * 50,
          },
          bondCondition: null,
          conditionMet: true,
        },
        awaitingAction: 'player',
        isBoss: false,
      };
      return {
        state: {
          ...realBaseRun,
          phase: 'battle',
          relics: [],
          party: {
            ...realBaseRun.party,
            activeIndex: 0,
            members: params.includeBench === false ? [activeUnit] : [activeUnit, benchUnit],
          },
          battle,
        },
        activeUid: activeUnit.uid,
        enemyUid: lethalEnemy.uid,
      };
    };

    // Real step(): fast caster uses seal_bulwark (emits status_applied before enemy attack) then gets KO'd
    const realSeal = makeSupportBattleState({
      activeSkillId: 'seal_bulwark',
      activeSpd: 30,
      activeCharge: 1,
      enemySpd: 5,
      enemyHostility: 20,
    });
    const realSealNext = step(realSeal.state, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(
      realSealNext.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.side === 'player' && ev.uid === realSeal.activeUid,
      ),
    ).toBe(true);
    expect(
      didActiveSkillExecute(
        realSealNext.lastEvents,
        realSeal.activeUid,
        new Set([realSeal.enemyUid]),
      ),
    ).toBe(true);
    expect(
      didActiveSkillExecute(
        realSealNext.lastEvents,
        realSeal.activeUid,
        new Set([realSeal.enemyUid]),
        realSeal.state,
        realSealNext,
      ),
    ).toBe(true);

    // Real step(): fast caster uses full-HP echo_lullaby (ZERO skill events!) then gets KO'd in same turn
    const realLullaby = makeSupportBattleState({
      activeSkillId: 'echo_lullaby',
      activeSpd: 30,
      activeCharge: 4, // even at maxCharge + full HP + 0 hostility, cooldown delta proves execution!
      enemySpd: 5,
      enemyHostility: 0,
    });
    const realLullabyNext = step(
      realLullaby.state,
      { type: 'use_skill', skillIndex: 0 },
      CONTENT_PACK,
    );
    expect(
      realLullabyNext.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.side === 'player' && ev.uid === realLullaby.activeUid,
      ),
    ).toBe(true);
    expect(
      realLullabyNext.lastEvents.some(
        (ev) => ev.type === 'heal_resolved' || ev.type === 'status_applied',
      ),
    ).toBe(false);
    expect(
      didActiveSkillExecute(
        realLullabyNext.lastEvents,
        realLullaby.activeUid,
        new Set([realLullaby.enemyUid]),
        realLullaby.state,
        realLullabyNext,
      ),
    ).toBe(true);

    // Real step(): solo full-HP echo_lullaby + same-turn enemy KO into gameover (battle === null, charge delta proves cast)
    const realSoloLullaby = makeSupportBattleState({
      activeSkillId: 'echo_lullaby',
      activeSpd: 30,
      activeCharge: 1,
      enemySpd: 5,
      enemyHostility: 20,
      includeBench: false,
    });
    const realSoloLullabyNext = step(
      realSoloLullaby.state,
      { type: 'use_skill', skillIndex: 0 },
      CONTENT_PACK,
    );
    expect(realSoloLullabyNext.phase).toBe('gameover');
    expect(realSoloLullabyNext.battle).toBeNull();
    expect(
      didActiveSkillExecute(
        realSoloLullabyNext.lastEvents,
        realSoloLullaby.activeUid,
        new Set([realSoloLullaby.enemyUid]),
        realSoloLullaby.state,
        realSoloLullabyNext,
      ),
    ).toBe(true);

    // Real step() counter-check: faster enemy KOs active BEFORE echo_lullaby executes (even if promoted bench has on_enter calm_hostility!) -> MUST return false
    const realPreKoLullaby = makeSupportBattleState({
      activeSkillId: 'echo_lullaby',
      activeSpd: 5,
      activeCharge: 1,
      enemySpd: 30,
      enemyHostility: 20,
      benchSkillIds: ['seal_decree'], // on_enter calm_hostility -8
    });
    const realPreKoLullabyNext = step(
      realPreKoLullaby.state,
      { type: 'use_skill', skillIndex: 0 },
      CONTENT_PACK,
    );
    expect(
      didActiveSkillExecute(
        realPreKoLullabyNext.lastEvents,
        realPreKoLullaby.activeUid,
        new Set([realPreKoLullaby.enemyUid]),
        realPreKoLullaby.state,
        realPreKoLullabyNext,
      ),
    ).toBe(false);

    // Enemy-targeted shield_broken (e.g. strip_shield) BEFORE enemy attack and KO -> MUST return true
    const shieldBreakThenKo: readonly SimEvent[] = [
      { type: 'shield_broken', targetUid: 'enemy_1' },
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
    expect(didActiveSkillExecute(shieldBreakThenKo, 'beast_0', enemyUids)).toBe(true);

    // Enemy attacks FIRST, then applies status_applied on itself before player faints -> MUST STILL return false!
    const enemyAttackThenSelfStatusKo: readonly SimEvent[] = [
      {
        type: 'attack_resolved',
        actorUid: 'enemy_1',
        targetUid: 'beast_0',
        skillId: 'ember_kindle',
        damage: 90,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 0,
      },
      { type: 'status_applied', targetUid: 'enemy_1', statusId: 'ember', stacks: 2 },
      { type: 'unit_fainted', uid: 'beast_0', side: 'player' },
    ];
    expect(didActiveSkillExecute(enemyAttackThenSelfStatusKo, 'beast_0', enemyUids)).toBe(false);
  });

  it('[P1-6] guards selectExploreStepInput, BFS MAX_BFS_CELLS cap, fnv1aHash, report hash, and markdown formatting against malformed inputs', () => {
    // selectExploreStepInput on null / undefined / malformed objects
    expect(selectExploreStepInput(null as unknown as RunState, 'blind_j')).toEqual({
      input: { type: 'wait' },
      isManualSwitch: false,
    });
    expect(selectExploreStepInput(undefined as unknown as RunState, 'guided_pact_and_switch')).toEqual({
      input: { type: 'wait' },
      isManualSwitch: false,
    });
    expect(selectExploreStepInput({} as unknown as RunState, 'explorer_no_pact')).toEqual({
      input: { type: 'wait' },
      isManualSwitch: false,
    });

    // Adversarial 100000x100000 dungeon dimensions must NOT throw RangeError / OOM
    expect(MAX_BFS_CELLS).toBe(65536);
    const base = createRun(1001, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      ...buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS),
    });
    const hugeDungeonState: RunState = {
      ...base,
      dungeon: {
        ...base.dungeon,
        width: 100_000,
        height: 100_000,
        stairsUnlocked: true,
        playerPos: { x: 0, y: 0 },
        stairsPos: { x: 99_999, y: 99_999 },
      },
    };
    expect(selectExploreStepInput(hugeDungeonState, 'guided_pact_and_switch', 1)).toEqual({
      input: { type: 'wait' },
      isManualSwitch: false,
    });

    // fnv1aHash & computeNoviceFunnelReportHash on null / undefined / circular inputs
    expect(fnv1aHash(null as unknown as string)).toMatch(HEX8_RE);
    expect(fnv1aHash(undefined as unknown as string)).toMatch(HEX8_RE);
    expect(
      computeNoviceFunnelReportHash(
        undefined as unknown as Omit<NoviceFunnelBenchmarkReport, 'reportHash'>,
      ),
    ).toMatch(HEX8_RE);
    expect(
      computeNoviceFunnelReportHash(
        null as unknown as Omit<NoviceFunnelBenchmarkReport, 'reportHash'>,
      ),
    ).toMatch(HEX8_RE);
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(
      computeNoviceFunnelReportHash(
        circular as unknown as Omit<NoviceFunnelBenchmarkReport, 'reportHash'>,
      ),
    ).toMatch(HEX8_RE);

    // formatNoviceFunnelMarkdown on null / undefined / sparse / non-finite fields
    const mdFromNull = formatNoviceFunnelMarkdown(null as unknown as NoviceFunnelBenchmarkReport);
    expect(typeof mdFromNull).toBe('string');
    expect(mdFromNull).not.toContain('NaN');
    expect(mdFromNull).not.toContain('undefined');

    const malformedReport = {
      version: 1,
      runs: Number.NaN,
      seedStart: Number.POSITIVE_INFINITY,
      maxFloors: undefined,
      maxStepsPerRun: null,
      default11Enabled: true,
      starterSpeciesIds: null,
      reportHash: undefined,
      archetypes: [
        null,
        {
          archetype: 'blind_j',
          runs: Number.NaN,
          f1ClearRate: Number.NaN,
          f2ClearRate: Number.POSITIVE_INFINITY,
          f3ClearRate: undefined,
          f5ClearRate: null,
          avgMaxFloor: Number.NaN,
          avgBattlesWon: undefined,
          avgSteps: Number.NEGATIVE_INFINITY,
          avgRelics: null,
          avgPactsAttempted: Number.NaN,
          avgPactsSucceeded: undefined,
          pactSuccessRate: Number.NaN,
          milestoneRates: null,
          deathsByFloor: [
            null,
            {
              floor: 2,
              enteredRuns: Number.NaN,
              deaths: undefined,
              floorMortalityRate: Number.NaN,
              topKillers: [null, { speciesId: 'x', speciesName: 'X', deaths: 1 }],
            },
          ],
        },
      ],
    } as unknown as NoviceFunnelBenchmarkReport;
    const mdFromMalformed = formatNoviceFunnelMarkdown(malformedReport);
    expect(mdFromMalformed).not.toContain('NaN');
    expect(mdFromMalformed).not.toContain('undefined');
    expect(mdFromMalformed).toContain('0.0%');
  });

  it('[P2-4] preserves deterministic explore BFS parity while eliminating per-BFS Set, relic spread, and duplicate stairs BFS', () => {
    const source = fs.readFileSync(path.resolve(WORKTREE_ROOT, BENCH_SCRIPT_REL), 'utf8');

    // Allocation & redundancy elimination invariants
    expect(source).not.toContain('new Set<number>()');
    expect(source).toContain('blockedStamp');
    expect(source).not.toContain('[...def.effects, def.downside]');
    expect(source).toContain('RELIC_EFFECTS_BY_ID');
    expect(source).toContain('cachedSafeStairsDir');
    expect(source).toContain('cachedDirectStairsDir');
    // Stairs resolution block must NOT rerun BFS
    const stairsBlockStart = source.lastIndexOf(
      'if (floor.stairsUnlocked && floor.stairsPos != null) {',
    );
    const stairsBlockEnd = source.indexOf('export function selectExploreStepInput(');
    expect(stairsBlockStart).toBeGreaterThan(-1);
    expect(stairsBlockEnd).toBeGreaterThan(stairsBlockStart);
    expect(source.slice(stairsBlockStart, stairsBlockEnd)).not.toContain('runBfsFromPlayer(');

    // Deterministic BFS parity on explore pathfinding across safe/direct passes & stairs
    const base = createRun(1001, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
      maxFloors: 5,
      ...buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS),
    });

    // Build a deterministic 5x3 corridor where row 1 has an unresolved encounter blocking the direct route,
    // while row 2 offers a safe detour to stairs!
    const width = 5;
    const height = 3;
    const tiles = Array.from({ length: width * height }, () => 'floor' as const);
    const corridorFloor: RunState = {
      ...base,
      floor: 2,
      dungeon: {
        ...base.dungeon,
        width,
        height,
        tiles,
        playerPos: { x: 0, y: 1 },
        stairsPos: { x: 4, y: 1 },
        stairsUnlocked: true,
        shrines: [],
        sanctuaries: [],
        vaults: [],
        altars: [],
        secretRooms: [],
        traps: [],
        encounters: [
          {
            id: 'enc-block',
            speciesId: 'wild_seal_01',
            pos: { x: 1, y: 1 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 0,
            resolved: false,
          },
        ],
      },
      stats: { ...base.stats, pactsAttempted: 1, pactsSucceeded: 1 },
      codex: {
        ...base.codex,
        entries: {
          ...base.codex.entries,
          wild_seal_01: {
            speciesId: 'wild_seal_01',
            seenCount: 1,
            pactedCount: 1,
            discoveredAffixes: [],
          },
        },
      },
    };

    // Guided safe pass (step <= 36) MUST detour around encounter ('up' or 'down', NOT 'right' into encounter)
    const guidedSafe1 = selectExploreStepInput(corridorFloor, 'guided_pact_and_switch', 1);
    const guidedSafe2 = selectExploreStepInput(corridorFloor, 'guided_pact_and_switch', 1);
    expect(guidedSafe1).toEqual(guidedSafe2);
    expect(guidedSafe1.input.type).toBe('move');
    if (guidedSafe1.input.type === 'move') {
      expect(guidedSafe1.input.dir).not.toBe('right');
    }

    // Blind_j ignores encounters and takes shortest direct step ('right')
    const blindDirect = selectExploreStepInput(corridorFloor, 'blind_j', 1);
    expect(blindDirect.input).toEqual({ type: 'move', dir: 'right' });

    // If encounter blocks the ONLY corridor (rows 0 & 2 are walls), guided falls back to direct route ('right')
    const walledTiles = tiles.map((_, idx) => {
      const y = Math.trunc(idx / width);
      return y === 1 ? ('floor' as const) : ('wall' as const);
    });
    const walledState: RunState = {
      ...corridorFloor,
      dungeon: { ...corridorFloor.dungeon, tiles: walledTiles },
    };
    const guidedFallback = selectExploreStepInput(walledState, 'guided_pact_and_switch', 1);
    expect(guidedFallback.input).toEqual({ type: 'move', dir: 'right' });
  });

  it('[P2-5] gates floorDeaths on gameover && deathFloor <= cappedFloor and updates battle-switch flags only after didManualSwitchExecute', () => {
    const emptyMilestones = {
      entered_f1: true,
      first_battle: true,
      first_skill_cast: true,
      first_party_switch: false,
      first_pact_attempted: false,
      first_pact_succeeded: false,
      first_relic_claimed: false,
      f1_cleared_f2_entered: true,
      f2_cleared_f3_entered: false,
      f5_victory: false,
    };

    // 1. Cleared run with stray deathFloor must NEVER increment floorDeaths or topKillers
    const clearedWithStrayDeath: NoviceRunResult = {
      archetype: 'guided_pact_and_switch',
      seed: 1001,
      maxFloors: 5,
      cleared: true,
      gameover: false,
      timedOut: false,
      maxFloorReached: 5,
      deathFloor: 2,
      deathCause: 'wild_seal_01',
      killerSpeciesId: 'wild_seal_01',
      stepsTaken: 200,
      ticksTaken: 250,
      battlesWon: 10,
      relicsCollected: 5,
      pactsAttempted: 1,
      pactsSucceeded: 1,
      milestones: emptyMilestones,
      finalStateHash: 'aaaaaaaa',
    };
    // 2. Timed-out run with stray deathFloor must NEVER increment floorDeaths
    const timeoutWithStrayDeath: NoviceRunResult = {
      ...clearedWithStrayDeath,
      seed: 1002,
      cleared: false,
      gameover: false,
      timedOut: true,
      maxFloorReached: 3,
      deathFloor: 3,
      finalStateHash: 'bbbbbbbb',
    };
    // 3. Gameover run with deathFloor > maxFloorReached (cappedFloor) must NOT increment unentered floorDeaths
    const gameoverOutOfRangeDeath: NoviceRunResult = {
      ...clearedWithStrayDeath,
      seed: 1003,
      cleared: false,
      gameover: true,
      timedOut: false,
      maxFloorReached: 2,
      deathFloor: 4,
      finalStateHash: 'cccccccc',
    };
    // 4. Genuine gameover run on Floor 2 (<= maxFloorReached 2) MUST increment floorDeaths[2]
    const genuineGameoverF2: NoviceRunResult = {
      ...clearedWithStrayDeath,
      seed: 1004,
      cleared: false,
      gameover: true,
      timedOut: false,
      maxFloorReached: 2,
      deathFloor: 2,
      killerSpeciesId: 'ember_brazier',
      finalStateHash: 'dddddddd',
    };

    const agg = aggregateArchetypeMetrics(
      'guided_pact_and_switch',
      [
        clearedWithStrayDeath,
        timeoutWithStrayDeath,
        gameoverOutOfRangeDeath,
        genuineGameoverF2,
      ],
      5,
    );
    expect(agg.deathsByFloor.find((d) => d.floor === 2)?.deaths).toBe(1);
    expect(agg.deathsByFloor.find((d) => d.floor === 2)?.topKillers.map((k) => k.speciesId)).toEqual([
      'ember_brazier',
    ]);
    expect(agg.deathsByFloor.find((d) => d.floor === 3)?.deaths).toBe(0);
    expect(agg.deathsByFloor.find((d) => d.floor === 4)?.deaths).toBe(0);

    // Battle-switch tracking flags must NOT be mutated on failed/pre-KO/ignored switch attempts
    const initialTracking = {
      switchedInCurrentBattle: false,
      switchedForPactInBattle: false,
      lastStalemateSwitchTurn: -100,
    };
    const pactStalemateSwitchDecision = {
      isManualSwitch: true,
      didPactSwitch: true,
      didStalemateSwitch: true,
    };
    const preKoSwitchEvents: readonly SimEvent[] = [
      {
        type: 'attack_resolved',
        actorUid: 'enemy_1',
        targetUid: 'beast_0',
        skillId: 'enemy_strike',
        damage: 99,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 0,
      },
      { type: 'unit_fainted', uid: 'beast_0', side: 'player' },
      { type: 'active_switched', fromIndex: 0, toIndex: 1 },
    ];
    const ignoredSwitchEvents: readonly SimEvent[] = [
      { type: 'action_ignored', inputType: 'switch_active', reason: 'member_fainted' },
    ];
    const executedSwitchEvents: readonly SimEvent[] = [
      { type: 'active_switched', fromIndex: 0, toIndex: 1 },
    ];

    // Failed pre-KO auto-promotion switch must leave all 3 tracking flags untouched
    const afterPreKo = applyBattleSwitchTrackingUpdate(
      initialTracking,
      pactStalemateSwitchDecision,
      9,
      didManualSwitchExecute(preKoSwitchEvents, 0, 1, 'beast_0'),
    );
    expect(afterPreKo).toEqual(initialTracking);

    // Rejected pre-turn action_ignored switch must leave all 3 tracking flags untouched
    const afterIgnored = applyBattleSwitchTrackingUpdate(
      initialTracking,
      pactStalemateSwitchDecision,
      9,
      didManualSwitchExecute(ignoredSwitchEvents, 0, 1, 'beast_0'),
    );
    expect(afterIgnored).toEqual(initialTracking);

    // Genuine executed manual switch MUST update tracking flags
    const afterExecuted = applyBattleSwitchTrackingUpdate(
      initialTracking,
      pactStalemateSwitchDecision,
      9,
      didManualSwitchExecute(executedSwitchEvents, 0, 1, 'beast_0'),
    );
    expect(afterExecuted).toEqual({
      switchedInCurrentBattle: true,
      switchedForPactInBattle: true,
      lastStalemateSwitchTurn: 9,
    });

    // Source invariant: simulateNoviceRun must NOT mutate battle-switch flags before step()
    const source = fs.readFileSync(path.resolve(WORKTREE_ROOT, BENCH_SCRIPT_REL), 'utf8');
    const stepCallIdx = source.indexOf('let nextState = step(state, nextInput, CONTENT_PACK);');
    expect(stepCallIdx).toBeGreaterThan(-1);
    const beforeStepSlice = source.slice(
      source.indexOf('const decision = chooseBattleDecision('),
      stepCallIdx,
    );
    expect(beforeStepSlice).not.toContain('switchedInCurrentBattle = true');
    expect(beforeStepSlice).not.toContain('switchedForPactInBattle = true');
    expect(beforeStepSlice).not.toContain('lastStalemateSwitchTurn = state.battle.turn');
    expect(beforeStepSlice).not.toContain('applyBattleSwitchTrackingUpdate');
  });

  it('[164566cc P0-1] guards sparse party.members: [null] in altar prompt and missing stats in relic scoring', () => {
    const baseRun = createRun(1001, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      rollStarterAffixes: false,
      ...buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS),
    });

    // [P0-1] Sparse party.members: [null] + pendingAltarId MUST NOT throw TypeError
    const sparseAltarState: RunState = {
      ...baseRun,
      altarMode: true,
      pendingAltarId: 'altar_sparse_01',
      party: {
        ...baseRun.party,
        activeIndex: 0,
        members: [null as unknown as CreatureInstance],
      },
    };
    expect(selectExploreStepInput(sparseAltarState, 'guided_pact_and_switch', 1)).toEqual({
      input: { type: 'choose_altar', choice: 'leave' },
      isManualSwitch: false,
    });

    // [P0-1 micro-hardening] scoreOfferedRelic with missing stats MUST NOT throw
    const missingStatsRewardState: RunState = {
      ...baseRun,
      stats: undefined as unknown as RunState['stats'],
      pendingBattleReward: {
        encounterId: 'enc-reward',
        source: 'elite',
        relicIds: ['relic_vermilion_cord', 'relic_moss_gourd'],
      },
    };
    const rewardChoice = selectExploreStepInput(
      missingStatsRewardState,
      'guided_pact_and_switch',
      1,
    );
    expect(rewardChoice.input.type).toBe('choose_reward');
  });

  it('[164566cc P1-1] defaults estimateSkillStrike hasLivingFront=true when rowWeightBp is omitted', () => {
    const makeUnit = (overrides: Partial<CreatureInstance>): CreatureInstance => ({
      uid: 'unit_audit',
      speciesId: 'corrode_moss',
      element: 'earth',
      clan: 'corrode',
      row: 'front',
      level: 1,
      hp: 100,
      maxHp: 100,
      shield: 0,
      atk: 20,
      def: 10,
      spd: 12,
      charge: 4,
      maxCharge: 4,
      weakness: 0,
      hostility: 0,
      skillIds: ['seal_etch'],
      affixes: [],
      statuses: [],
      ...overrides,
    });
    const attacker = makeUnit({ uid: 'ally_row_default', element: 'earth', atk: 20 });
    const backTarget = makeUnit({ uid: 'enemy_back_default', element: 'earth', row: 'back', def: 10 });
    const frontTarget = makeUnit({ uid: 'enemy_front_default', element: 'earth', row: 'front', def: 10 });
    const singleSkill = CONTENT_PACK.skills.find((s) => s.id === 'seal_etch')!;
    const aoeSkill = CONTENT_PACK.skills.find((s) => s.id === 'corrode_cap_mist')!;
    const backSnipeSkill = CONTENT_PACK.skills.find((s) => s.id === 'echo_bell')!;

    const defaultBackSingle = estimateSkillStrike(attacker, backTarget, singleSkill, 10000, 10000, 100);
    const explicit6000Single = estimateSkillStrike(attacker, backTarget, singleSkill, 10000, 10000, 100, 6000);
    const explicit10000Single = estimateSkillStrike(attacker, backTarget, singleSkill, 10000, 10000, 100, 10000);
    expect(defaultBackSingle.totalDamage).toBe(explicit6000Single.totalDamage);
    expect(defaultBackSingle.totalDamage).toBeLessThan(explicit10000Single.totalDamage);

    const defaultBackAoe = estimateSkillStrike(attacker, backTarget, aoeSkill, 10000, 10000, 100);
    const explicit8500Aoe = estimateSkillStrike(attacker, backTarget, aoeSkill, 10000, 10000, 100, 8500);
    const explicit10000Aoe = estimateSkillStrike(attacker, backTarget, aoeSkill, 10000, 10000, 100, 10000);
    expect(defaultBackAoe.totalDamage).toBe(explicit8500Aoe.totalDamage);
    expect(defaultBackAoe.totalDamage).toBeLessThan(explicit10000Aoe.totalDamage);

    const defaultBackSnipe = estimateSkillStrike(attacker, backTarget, backSnipeSkill, 10000, 10000, 100);
    const explicit10000Snipe = estimateSkillStrike(attacker, backTarget, backSnipeSkill, 10000, 10000, 100, 10000);
    expect(defaultBackSnipe.totalDamage).toBe(explicit10000Snipe.totalDamage);

    const defaultFrontSingle = estimateSkillStrike(attacker, frontTarget, singleSkill, 10000, 10000, 100);
    expect(defaultFrontSingle.totalDamage).toBe(explicit10000Single.totalDamage);
  });

  it('[164566cc P1-3] requires strict inst.active === true in resolveAttackerModifiers (ignoring active: 1)', () => {
    const baseRun = createRun(1001, {
      starterParty: [{ speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      rollStarterAffixes: false,
      ...buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS),
    });
    const metalActor: CreatureInstance = {
      uid: 'ally_metal',
      speciesId: 'corrode_moss',
      element: 'metal',
      clan: 'corrode',
      row: 'front',
      level: 1,
      hp: 100,
      maxHp: 100,
      shield: 0,
      atk: 20,
      def: 10,
      spd: 12,
      charge: 4,
      maxCharge: 4,
      weakness: 0,
      hostility: 0,
      skillIds: ['seal_etch'],
      affixes: [],
      statuses: [],
    };
    const truthyNumRelicState: RunState = {
      ...baseRun,
      relicSynergyMode: true,
      relics: [
        {
          id: 'relic_cold_iron_awl', // +2800 on_hit add_damage_bp for metal
          active: 1 as unknown as boolean,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        },
      ],
    };
    const strictTrueRelicState: RunState = {
      ...baseRun,
      relicSynergyMode: true,
      relics: [
        {
          id: 'relic_cold_iron_awl',
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        },
      ],
    };
    expect(resolveAttackerModifiers(truthyNumRelicState, metalActor, 'metal', undefined).offenseBp).toBe(10000);
    expect(resolveAttackerModifiers(strictTrueRelicState, metalActor, 'metal', undefined).offenseBp).toBe(12800);
  });

  it('[164566cc P1-5] guards skillDef.cost === null, sparse battle.enemies: [null, foe], missing actor.affixes, and null state', () => {
    const baseRun = createRun(1001, {
      starterParty: [{ speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      rollStarterAffixes: false,
      ...buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS),
    });
    const makeUnit = (overrides: Partial<CreatureInstance>): CreatureInstance => ({
      uid: 'unit_p1_5',
      speciesId: 'corrode_moss',
      element: 'earth',
      clan: 'corrode',
      row: 'front',
      level: 1,
      hp: 100,
      maxHp: 100,
      shield: 0,
      atk: 20,
      def: 10,
      spd: 12,
      charge: 4,
      maxCharge: 4,
      weakness: 0,
      hostility: 0,
      skillIds: ['seal_etch'],
      affixes: [],
      statuses: [],
      ...overrides,
    });
    const attacker = makeUnit({ uid: 'ally_cost_null', element: 'earth', atk: 20 });
    const frontTarget = makeUnit({ uid: 'enemy_front_cost', element: 'earth', row: 'front', def: 10 });
    const singleSkill = CONTENT_PACK.skills.find((s) => s.id === 'seal_etch')!;
    const explicit10000Single = estimateSkillStrike(attacker, frontTarget, singleSkill, 10000, 10000, 100, 10000);
    const nullCostSkill: SkillDef = {
      ...singleSkill,
      cost: null as unknown as SkillDef['cost'],
    };
    expect(
      estimateSkillStrike(attacker, frontTarget, nullCostSkill, 10000, 10000, 100, 10000).totalDamage,
    ).toBe(explicit10000Single.totalDamage);

    const sparseFoe = makeUnit({
      uid: 'enemy_sparse_1',
      speciesId: 'wild_seal_01',
      clan: 'seal',
      element: 'earth',
      row: 'front',
      hp: 80,
      maxHp: 80,
    });
    const sparseActor = makeUnit({
      uid: 'ally_sparse_skills',
      element: 'wood',
      skillIds: ['corrode_cap_mist', 'echo_bell', 'corrode_rend', 'seal_etch'],
      affixes: undefined as unknown as readonly string[],
    });
    const sparseBattle: BattleState = {
      turn: 1,
      encounterId: 'enc-sparse',
      enemies: [null as unknown as CreatureInstance, sparseFoe],
      enemyIntents: [],
      enemyEnrageStacks: 0,
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      skillCooldowns: {},
      pactAttempts: 0,
      maxPactAttempts: 3,
      pactTargetUid: sparseFoe.uid,
      pactFactors: {
        weakness: 0,
        sameClanCount: 0,
        hostility: 0,
        chanceBp: 2500,
        breakdown: {
          baseBp: 2500,
          weaknessBp: 0,
          sameClanBp: 0,
          hostilityPenaltyBp: 0,
        },
        bondCondition: null,
        conditionMet: true,
      },
      awaitingAction: 'player',
      isBoss: false,
    };
    const sparseBattleState: RunState = {
      ...baseRun,
      phase: 'battle',
      relics: [],
      party: { ...baseRun.party, activeIndex: 0, members: [sparseActor] },
      battle: sparseBattle,
    };
    const sparseCands = buildCastableSkillCandidates(
      sparseBattleState,
      sparseBattle,
      sparseActor,
      1,
      sparseFoe,
    );
    expect(sparseCands.length).toBeGreaterThan(0);
    expect(sparseCands.every((c) => c.targetIndex === 1)).toBe(true);
    const sparseDecision = chooseBattleDecision(
      sparseBattleState,
      sparseBattle,
      'guided_pact_and_switch',
      false,
      false,
      -100,
      0,
    );
    expect(sparseDecision.input.type).toBe('use_skill');

    const nullStateMod = resolveAttackerModifiers(
      null as unknown as RunState,
      sparseActor,
      'wood',
      undefined,
    );
    expect(nullStateMod.offenseBp).toBe(10000);
    expect(nullStateMod.detonateOffenseBp).toBe(10000);
  });

  it('[164566cc P2-1] preserves perf invariants (synergy early-return <2 relics, per-turn hoist, zero per-call Element Map, safe BFS sizing)', () => {
    const source = fs.readFileSync(path.resolve(WORKTREE_ROOT, BENCH_SCRIPT_REL), 'utf8');
    expect(source).not.toContain('new Map<Element');
    expect(source).not.toContain("evType === 'hostility_changed'");
    expect(source).toContain('state.relics.length < 2');
    expect(source).toContain('Number.isSafeInteger(product) && product <= MAX_BFS_CELLS');
    const chooseBattleStart = source.indexOf('export function chooseBattleDecision(');
    const chooseBattleEnd = source.indexOf('function resolveKillerSpeciesId(');
    expect(chooseBattleStart).toBeGreaterThan(-1);
    expect(chooseBattleEnd).toBeGreaterThan(chooseBattleStart);
    expect(source.slice(chooseBattleStart, chooseBattleEnd)).toContain(
      'evaluateActiveRelicSynergyBonuses(state)',
    );

    // Behavioral parity for inline element modifier cache across 4 distinct elements + 2pc synergy
    const baseRun = createRun(1001, {
      starterParty: [{ speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      rollStarterAffixes: false,
      ...buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS),
    });
    const multiElemActor: CreatureInstance = {
      uid: 'ally_multi_elem',
      speciesId: 'corrode_moss',
      element: 'wood',
      clan: 'corrode',
      row: 'front',
      level: 1,
      hp: 100,
      maxHp: 100,
      shield: 0,
      atk: 20,
      def: 10,
      spd: 12,
      charge: 4,
      maxCharge: 4,
      weakness: 0,
      hostility: 0,
      // wood (corrode_spore), metal (corrode_rend), earth (seal_etch), fire (ember_sear)
      skillIds: ['corrode_spore', 'corrode_rend', 'seal_etch', 'ember_sear'],
      affixes: [],
      statuses: [],
    };
    const dummyFoe: CreatureInstance = {
      ...multiElemActor,
      uid: 'enemy_multi_elem',
      speciesId: 'wild_seal_01',
      element: 'earth',
      clan: 'seal',
      skillIds: ['seal_etch'],
    };
    const multiBattle: BattleState = {
      turn: 1,
      encounterId: 'enc-multi-elem',
      enemies: [dummyFoe],
      enemyIntents: [],
      enemyEnrageStacks: 0,
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      skillCooldowns: {},
      pactAttempts: 0,
      maxPactAttempts: 3,
      pactTargetUid: dummyFoe.uid,
      pactFactors: {
        weakness: 0,
        sameClanCount: 0,
        hostility: 0,
        chanceBp: 2500,
        breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
        bondCondition: null,
        conditionMet: true,
      },
      awaitingAction: 'player',
      isBoss: false,
    };
    const multiState: RunState = {
      ...baseRun,
      phase: 'battle',
      relicSynergyMode: true,
      relics: [
        { id: 'relic_moss_gourd', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        { id: 'relic_dew_cup', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        { id: 'relic_cold_iron_awl', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      ],
      party: { ...baseRun.party, activeIndex: 0, members: [multiElemActor] },
      battle: multiBattle,
    };
    const multiCands = buildCastableSkillCandidates(
      multiState,
      multiBattle,
      multiElemActor,
      0,
      dummyFoe,
    );
    expect(multiCands).toHaveLength(4);
    for (const cand of multiCands) {
      const def = CONTENT_PACK.skills.find((s) => s.id === cand.skillId)!;
      const directMod = resolveAttackerModifiers(multiState, multiElemActor, def.element, undefined);
      const directStrike = estimateSkillStrike(
        multiElemActor,
        dummyFoe,
        def,
        directMod.offenseBp,
        directMod.detonateOffenseBp,
        100,
        10000,
        directMod.selfHpCostDeltaBp,
      );
      expect(cand.estDamage).toBe(directStrike.totalDamage);
    }
  });

  it('[31a96347 P1-2 FP] returns false when outsped slow active triggers on_hit passives (uni_tide_calm, uni_rubble_ward, seal_glare, corrode_lime) before second faster enemy KO', () => {
    const cases: ReadonlyArray<{
      readonly label: string;
      readonly speciesId: string;
      readonly expectEventType: 'heal_resolved' | 'weakness_applied' | 'status_applied';
    }> = [
      { label: 'uni_tide_calm', speciesId: 'echo_tide', expectEventType: 'heal_resolved' },
      { label: 'uni_rubble_ward', speciesId: 'corrode_salt', expectEventType: 'weakness_applied' },
      { label: 'seal_glare', speciesId: 'seal_mirror', expectEventType: 'status_applied' },
      { label: 'corrode_lime', speciesId: 'corrode_loam', expectEventType: 'status_applied' },
    ];

    const makeBattleEnvelope = (
      baseRun: RunState,
      members: readonly CreatureInstance[],
      enemies: readonly CreatureInstance[],
    ): RunState => {
      const firstEnemy = enemies[0]!;
      const battle: BattleState = {
        turn: 1,
        encounterId: 'enc-d2-p1-2-fp',
        enemies,
        enemyIntents: [],
        enemyEnrageStacks: 0,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        skillCooldowns: {},
        pactAttempts: 0,
        maxPactAttempts: 3,
        pactTargetUid: firstEnemy.uid,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: firstEnemy.hostility,
          chanceBp: 2500,
          breakdown: {
            baseBp: 2500,
            weaknessBp: 0,
            sameClanBp: 0,
            hostilityPenaltyBp: firstEnemy.hostility * 50,
          },
          bondCondition: null,
          conditionMet: true,
        },
        awaitingAction: 'player',
        isBoss: false,
      };
      return {
        ...baseRun,
        phase: 'battle',
        relics: [],
        party: {
          ...baseRun.party,
          activeIndex: 0,
          members,
        },
        battle,
      };
    };

    for (const tc of cases) {
      const baseRun = createRun(20261210, {
        starterParty: [{ speciesId: tc.speciesId }, { speciesId: 'ember_candle' }],
        content: CONTENT_PACK,
        maxFloors: 5,
        rollStarterAffixes: false,
        ...buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS),
      });
      const lead = baseRun.party.members[0]!;
      const bench = baseRun.party.members[1]!;

      const slowLead: CreatureInstance = {
        ...lead,
        hp: 40,
        maxHp: 60,
        shield: 0,
        def: 10,
        spd: 1,
        charge: 0,
        statuses: [],
      };
      const healthyBench: CreatureInstance = {
        ...bench,
        hp: bench.maxHp,
      };
      const chipEnemy: CreatureInstance = {
        uid: `enemy_chip_${tc.label}`,
        speciesId: 'seal_stele',
        element: 'earth',
        clan: 'seal',
        row: 'front',
        level: 1,
        hp: 120,
        maxHp: 120,
        shield: 0,
        atk: 1,
        def: 10,
        spd: 20,
        charge: 0,
        maxCharge: 4,
        weakness: 0,
        hostility: 30,
        skillIds: ['seal_etch'],
        affixes: [],
        statuses: [],
      };
      const lethalEnemy: CreatureInstance = {
        ...chipEnemy,
        uid: `enemy_lethal_${tc.label}`,
        row: 'back',
        atk: 500,
        spd: 15,
      };

      const battleState = makeBattleEnvelope(
        baseRun,
        [slowLead, healthyBench],
        [chipEnemy, lethalEnemy],
      );
      const after = step(battleState, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);

      expect(after.phase, `${tc.label}: battle continues`).toBe('battle');
      expect(after.party.activeIndex, `${tc.label}: bench promoted`).toBe(1);
      expect(
        after.lastEvents.some(
          (ev) => ev.type === 'unit_fainted' && ev.side === 'player' && ev.uid === slowLead.uid,
        ),
        `${tc.label}: slow lead fainted`,
      ).toBe(true);
      expect(
        after.lastEvents.some((ev) => ev.type === 'attack_resolved' && ev.actorUid === slowLead.uid),
        `${tc.label}: outsped slow lead never attacked`,
      ).toBe(false);
      expect(
        after.lastEvents.some((ev) => ev.type === tc.expectEventType),
        `${tc.label}: on_hit passive emitted ${tc.expectEventType}`,
      ).toBe(true);

      const enemyUidSet = new Set([chipEnemy.uid, lethalEnemy.uid]);
      expect(
        didActiveSkillExecute(after.lastEvents, slowLead.uid, enemyUidSet, battleState, after),
        `${tc.label}: outsped on_hit passive must NOT count as active skill execution`,
      ).toBe(false);
      expect(
        didActiveSkillExecute(after.lastEvents, slowLead.uid, undefined, battleState, after),
        `${tc.label}: omitted enemyUids must also return false`,
      ).toBe(false);
    }

    // Effective speed with seal >= 3 slow: base spd 10 with 4 seal stacks -> effective spd 8, outsped by E1 (20) & E2 (9)
    const sealSlowRun = createRun(20261210, {
      starterParty: [{ speciesId: 'echo_tide' }, { speciesId: 'ember_candle' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      rollStarterAffixes: false,
      ...buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS),
    });
    const sealSlowLead: CreatureInstance = {
      ...sealSlowRun.party.members[0]!,
      hp: 40,
      maxHp: 60,
      shield: 0,
      def: 10,
      spd: 10,
      charge: 0,
      statuses: [{ id: 'seal', stacks: 4, duration: 0 }],
    };
    const e1Fast: CreatureInstance = {
      uid: 'enemy_seal_slow_chip',
      speciesId: 'seal_stele',
      element: 'earth',
      clan: 'seal',
      row: 'front',
      level: 1,
      hp: 120,
      maxHp: 120,
      shield: 0,
      atk: 1,
      def: 10,
      spd: 20,
      charge: 0,
      maxCharge: 4,
      weakness: 0,
      hostility: 30,
      skillIds: ['seal_etch'],
      affixes: [],
      statuses: [],
    };
    const e2FasterThanSlowed: CreatureInstance = {
      ...e1Fast,
      uid: 'enemy_seal_slow_ko',
      row: 'back',
      atk: 500,
      spd: 9,
    };
    const sealSlowState = makeBattleEnvelope(
      sealSlowRun,
      [sealSlowLead, sealSlowRun.party.members[1]!],
      [e1Fast, e2FasterThanSlowed],
    );
    const afterSealSlow = step(
      sealSlowState,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterSealSlow.lastEvents.some((ev) => ev.type === 'heal_resolved')).toBe(true);
    expect(
      didActiveSkillExecute(
        afterSealSlow.lastEvents,
        sealSlowLead.uid,
        new Set([e1Fast.uid, e2FasterThanSlowed.uid]),
        sealSlowState,
        afterSealSlow,
      ),
    ).toBe(false);

    // Malformed spd: 0 / NaN clamps to 1 (matching sim effectiveUnitSpd) so outsped seal_decree promotion stays false
    const decreeSpecies = CONTENT_PACK.species.find((sp) => sp.skillIds.includes('seal_decree'))!;
    expect(decreeSpecies).toBeDefined();
    for (const badSpd of [0, Number.NaN] as const) {
      const badSpdRun = createRun(20261210, {
        starterParty: [{ speciesId: 'echo_well' }, { speciesId: decreeSpecies.id }],
        content: CONTENT_PACK,
        maxFloors: 5,
        rollStarterAffixes: false,
        ...buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS),
      });
      const wellLead: CreatureInstance = {
        ...badSpdRun.party.members[0]!,
        hp: 1,
        shield: 0,
        def: 0,
        spd: badSpd,
        charge: 0,
        statuses: [],
      };
      const decreeBench: CreatureInstance = {
        ...badSpdRun.party.members[1]!,
      };
      const fastKiller: CreatureInstance = {
        ...e1Fast,
        uid: `enemy_bad_spd_${String(badSpd)}`,
        spd: 99,
        atk: 500,
        hostility: 30,
      };
      const badSpdState = makeBattleEnvelope(badSpdRun, [wellLead, decreeBench], [fastKiller]);
      const lullabyIdx = wellLead.skillIds.indexOf('echo_lullaby');
      const afterBadSpd = step(
        badSpdState,
        { type: 'use_skill', skillIndex: lullabyIdx, targetIndex: 0 },
        CONTENT_PACK,
      );
      expect(afterBadSpd.phase).toBe('battle');
      expect(afterBadSpd.party.activeIndex).toBe(1);
      expect(afterBadSpd.battle!.enemies[0]!.hostility).toBeLessThan(30);
      expect(
        didActiveSkillExecute(
          afterBadSpd.lastEvents,
          wellLead.uid,
          new Set([fastKiller.uid]),
          badSpdState,
          afterBadSpd,
        ),
        `badSpd=${String(badSpd)} must clamp to 1 and return false`,
      ).toBe(false);
    }

    // Positive control: slow active genuinely executes active attack_resolved before dying to faster enemy counter
    const counterEvents: readonly SimEvent[] = [
      {
        type: 'attack_resolved',
        actorUid: sealSlowLead.uid,
        targetUid: e2FasterThanSlowed.uid,
        skillId: 'echo_surge',
        damage: 12,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 0,
      },
      {
        type: 'attack_resolved',
        actorUid: e2FasterThanSlowed.uid,
        targetUid: sealSlowLead.uid,
        skillId: 'counter_strike',
        damage: 20,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 0,
      },
      { type: 'unit_fainted', uid: sealSlowLead.uid, side: 'player' },
    ];
    expect(
      didActiveSkillExecute(
        counterEvents,
        sealSlowLead.uid,
        new Set([e1Fast.uid, e2FasterThanSlowed.uid]),
        sealSlowState,
        afterSealSlow,
      ),
    ).toBe(true);
  });

  it('[31a96347 P1-2 FN-1] returns true when solo full-HP maxCharge echo_well casts echo_lullaby and is KOed into gameover by slower/tied enemy or EOT echo_discharge/corrode_seep/echo_wind', () => {
    const baseRun = createRun(20261210, {
      starterParty: [{ speciesId: 'echo_well' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      rollStarterAffixes: false,
      ...buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS),
    });
    const baseWell = baseRun.party.members[0]!;
    const lullabyIdx = baseWell.skillIds.indexOf('echo_lullaby');
    expect(lullabyIdx).toBeGreaterThanOrEqual(0);
    const lullabyInput = { type: 'use_skill' as const, skillIndex: lullabyIdx, targetIndex: 0 };

    const makeSoloBattle = (
      wellOverrides: Partial<CreatureInstance>,
      enemyOverrides: Partial<CreatureInstance>,
    ): { readonly state: RunState; readonly wellUid: string; readonly enemyUid: string } => {
      const well: CreatureInstance = {
        ...baseWell,
        hp: 5,
        maxHp: 5,
        shield: 0,
        def: 0,
        spd: 1,
        charge: baseWell.maxCharge,
        statuses: [],
        ...wellOverrides,
      };
      const enemy: CreatureInstance = {
        uid: 'enemy_fn1',
        speciesId: 'seal_stele',
        element: 'earth',
        clan: 'seal',
        row: 'front',
        level: 3,
        hp: 120,
        maxHp: 120,
        shield: 0,
        atk: 500,
        def: 10,
        spd: 1,
        charge: 0,
        maxCharge: 4,
        weakness: 0,
        hostility: 30,
        skillIds: ['seal_etch'],
        affixes: [],
        statuses: [],
        ...enemyOverrides,
      };
      const battle: BattleState = {
        turn: 1,
        encounterId: 'enc-d2-p1-2-fn1',
        enemies: [enemy],
        enemyIntents: [],
        enemyEnrageStacks: 0,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        skillCooldowns: {},
        pactAttempts: 0,
        maxPactAttempts: 3,
        pactTargetUid: enemy.uid,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: enemy.hostility,
          chanceBp: 2500,
          breakdown: {
            baseBp: 2500,
            weaknessBp: 0,
            sameClanBp: 0,
            hostilityPenaltyBp: enemy.hostility * 50,
          },
          bondCondition: null,
          conditionMet: true,
        },
        awaitingAction: 'player',
        isBoss: false,
      };
      return {
        state: {
          ...baseRun,
          phase: 'battle',
          relics: [],
          party: { ...baseRun.party, activeIndex: 0, members: [well] },
          battle,
        },
        wellUid: well.uid,
        enemyUid: enemy.uid,
      };
    };

    // 1. Slower / tied-speed enemy KO into gameover (spd 1 vs spd 1, player wins ties; and spd 10 vs spd 1)
    for (const pair of [
      { label: 'tied_spd_1v1', wellSpd: 1, enemySpd: 1 },
      { label: 'slower_enemy_10v1', wellSpd: 10, enemySpd: 1 },
    ] as const) {
      const setup = makeSoloBattle(
        { spd: pair.wellSpd, charge: baseWell.maxCharge },
        { uid: `enemy_${pair.label}`, spd: pair.enemySpd, atk: 500, skillIds: ['seal_etch'] },
      );
      const after = step(setup.state, lullabyInput, CONTENT_PACK);
      expect(after.phase, `${pair.label}: gameover`).toBe('gameover');
      expect(after.battle, `${pair.label}: battle null`).toBeNull();
      expect(
        after.lastEvents.some((ev) => ev.type === 'heal_resolved' || ev.type === 'status_applied'),
        `${pair.label}: full-HP echo_lullaby emits zero events`,
      ).toBe(false);
      expect(
        didActiveSkillExecute(
          after.lastEvents,
          setup.wellUid,
          new Set([setup.enemyUid]),
          setup.state,
          after,
        ),
        `${pair.label}: solo full-HP maxCharge echo_lullaby -> gameover must return true`,
      ).toBe(true);
    }

    // 2. Faster echo_eave (spd 99) hits well's shield with echo_bell (0 HP dmg), slow well (spd 1) casts full-HP maxCharge echo_lullaby, then EOT echo_discharge KOs well into gameover
    const echoDischargeSetup = makeSoloBattle(
      { hp: 5, maxHp: 5, shield: 25, def: 10, spd: 1, charge: baseWell.maxCharge },
      {
        uid: 'enemy_echo_discharge_fn1',
        speciesId: 'echo_eave',
        element: 'metal',
        clan: 'echo',
        skillIds: ['echo_bell'],
        spd: 99,
        atk: 20,
      },
    );
    const afterDischarge = step(echoDischargeSetup.state, lullabyInput, CONTENT_PACK);
    expect(afterDischarge.phase).toBe('gameover');
    expect(afterDischarge.battle).toBeNull();
    expect(afterDischarge.lastEvents.some((ev) => ev.type === 'heal_resolved')).toBe(false);
    expect(
      afterDischarge.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.skillId === 'echo_bell' && ev.damage === 0,
      ),
    ).toBe(true);
    expect(
      afterDischarge.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.skillId === 'echo_discharge' && ev.damage > 0,
      ),
    ).toBe(true);
    expect(
      didActiveSkillExecute(
        afterDischarge.lastEvents,
        echoDischargeSetup.wellUid,
        new Set([echoDischargeSetup.enemyUid]),
        echoDischargeSetup.state,
        afterDischarge,
      ),
    ).toBe(true);

    // 3. Faster enemy (spd 99) casts seal_bulwark in turn queue, slow well (spd 1) casts full-HP maxCharge echo_lullaby, then EOT corrode_seep / echo_wind KOs well into gameover
    for (const ep of [
      { speciesId: 'corrode_abyss', passiveId: 'corrode_seep', element: 'water' as const, clan: 'corrode' as const },
      { speciesId: 'echo_eave', passiveId: 'echo_wind', element: 'metal' as const, clan: 'echo' as const },
    ] as const) {
      const eotSetup = makeSoloBattle(
        { hp: 5, maxHp: 5, shield: 0, def: 0, spd: 1, charge: baseWell.maxCharge },
        {
          uid: `enemy_eot_${ep.passiveId}`,
          speciesId: ep.speciesId,
          element: ep.element,
          clan: ep.clan,
          skillIds: ['seal_bulwark', ep.passiveId],
          spd: 99,
          atk: 100,
        },
      );
      const afterEot = step(eotSetup.state, lullabyInput, CONTENT_PACK);
      expect(afterEot.phase, `${ep.passiveId}: gameover`).toBe('gameover');
      expect(afterEot.battle, `${ep.passiveId}: battle null`).toBeNull();
      expect(afterEot.lastEvents.some((ev) => ev.type === 'heal_resolved')).toBe(false);
      expect(
        afterEot.lastEvents.some(
          (ev) => ev.type === 'attack_resolved' && ev.skillId === ep.passiveId && ev.damage > 0,
        ),
        `${ep.passiveId}: EOT passive dealt lethal damage`,
      ).toBe(true);
      expect(
        didActiveSkillExecute(
          afterEot.lastEvents,
          eotSetup.wellUid,
          new Set([eotSetup.enemyUid]),
          eotSetup.state,
          afterEot,
        ),
        `${ep.passiveId}: solo full-HP maxCharge echo_lullaby -> EOT gameover must return true`,
      ).toBe(true);
    }
  });

  it('[31a96347 P1-2 FN-2] returns true when faster enemy chips slow shielded solo caster (maxCharge), caster executes seal_bulwark, and EOT echo_discharge KOs caster into gameover', () => {
    const baseRun = createRun(20261210, {
      starterParty: [{ speciesId: 'seal_stele' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      rollStarterAffixes: false,
      ...buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS),
    });
    const baseStele = baseRun.party.members[0]!;
    const soloCaster: CreatureInstance = {
      ...baseStele,
      uid: 'ally_solo_bulwark',
      hp: 5,
      maxHp: 40,
      shield: 85,
      def: 10,
      spd: 1,
      charge: 4,
      maxCharge: 4,
      skillIds: ['seal_bulwark'],
      statuses: [],
    };
    const fastEchoEnemy: CreatureInstance = {
      uid: 'enemy_fast_echo_fn2',
      speciesId: 'echo_eave',
      element: 'metal',
      clan: 'echo',
      row: 'front',
      level: 3,
      hp: 120,
      maxHp: 120,
      shield: 0,
      atk: 140,
      def: 10,
      spd: 99,
      charge: 0,
      maxCharge: 4,
      weakness: 0,
      hostility: 30,
      skillIds: ['echo_bell'],
      affixes: [],
      statuses: [],
    };
    const battle: BattleState = {
      turn: 1,
      encounterId: 'enc-d2-p1-2-fn2',
      enemies: [fastEchoEnemy],
      enemyIntents: [],
      enemyEnrageStacks: 0,
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      skillCooldowns: {},
      pactAttempts: 0,
      maxPactAttempts: 3,
      pactTargetUid: fastEchoEnemy.uid,
      pactFactors: {
        weakness: 0,
        sameClanCount: 0,
        hostility: 30,
        chanceBp: 2500,
        breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 1500 },
        bondCondition: null,
        conditionMet: true,
      },
      awaitingAction: 'player',
      isBoss: false,
    };
    const battleState: RunState = {
      ...baseRun,
      phase: 'battle',
      relics: [],
      party: { ...baseRun.party, activeIndex: 0, members: [soloCaster] },
      battle,
    };

    const after = step(battleState, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(after.phase).toBe('gameover');
    expect(after.battle).toBeNull();
    const bellIdx = after.lastEvents.findIndex(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === fastEchoEnemy.uid && ev.skillId === 'echo_bell',
    );
    const sealIdx = after.lastEvents.findIndex(
      (ev) => ev.type === 'status_applied' && ev.targetUid === fastEchoEnemy.uid && ev.statusId === 'seal',
    );
    const dischargeIdx = after.lastEvents.findIndex(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === fastEchoEnemy.uid && ev.skillId === 'echo_discharge' && ev.damage > 0,
    );
    expect(bellIdx).toBeGreaterThanOrEqual(0);
    expect(sealIdx).toBeGreaterThan(bellIdx);
    expect(dischargeIdx).toBeGreaterThan(sealIdx);

    expect(
      didActiveSkillExecute(
        after.lastEvents,
        soloCaster.uid,
        new Set([fastEchoEnemy.uid]),
        battleState,
        after,
      ),
    ).toBe(true);
    expect(
      didActiveSkillExecute(after.lastEvents, soloCaster.uid, undefined, battleState, after),
    ).toBe(true);
  });

  it('[31a96347 P2-3] guards null/undefined/malformed battle.skillCooldowns in buildCastableSkillCandidates and chooseBattleDecision without throwing', () => {
    const baseRun = createRun(20261210, {
      starterParty: [{ speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      rollStarterAffixes: false,
      ...buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS),
    });
    const actor: CreatureInstance = {
      ...baseRun.party.members[0]!,
      uid: 'ally_p2_3',
      hp: 100,
      maxHp: 100,
      charge: 4,
      maxCharge: 4,
      skillIds: ['corrode_spore', 'seal_etch'],
    };
    const enemy: CreatureInstance = {
      ...actor,
      uid: 'enemy_p2_3',
      speciesId: 'wild_seal_01',
      clan: 'seal',
      element: 'earth',
      skillIds: ['seal_etch'],
    };
    const baseBattle: BattleState = {
      turn: 1,
      encounterId: 'enc-d2-p2-3',
      enemies: [enemy],
      enemyIntents: [],
      enemyEnrageStacks: 0,
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      skillCooldowns: {},
      pactAttempts: 0,
      maxPactAttempts: 3,
      pactTargetUid: enemy.uid,
      pactFactors: {
        weakness: 0,
        sameClanCount: 0,
        hostility: 0,
        chanceBp: 2500,
        breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
        bondCondition: null,
        conditionMet: true,
      },
      awaitingAction: 'player',
      isBoss: false,
    };

    const malformedCooldownValues: readonly unknown[] = [null, undefined, 42, 'bad', []];
    for (const badCooldowns of malformedCooldownValues) {
      const battleWithBadCd: BattleState = {
        ...baseBattle,
        skillCooldowns: badCooldowns as unknown as BattleState['skillCooldowns'],
      };
      const stateWithBadCd: RunState = {
        ...baseRun,
        phase: 'battle',
        relics: [],
        party: { ...baseRun.party, activeIndex: 0, members: [actor] },
        battle: battleWithBadCd,
      };
      const cands = buildCastableSkillCandidates(stateWithBadCd, battleWithBadCd, actor, 0, enemy);
      expect(cands.length).toBeGreaterThan(0);
      expect(cands.map((c) => c.skillId)).toContain('corrode_spore');

      const decision = chooseBattleDecision(
        stateWithBadCd,
        battleWithBadCd,
        'guided_pact_and_switch',
        false,
        false,
        -100,
        0,
      );
      expect(decision.input.type).toBe('use_skill');
    }
  });

  it('[f93cfd32 P2-1] returns false when prevActive is already fainted (hp <= 0) before step even on phase_changed->gameover or empty events with state delta', () => {
    const baseRun = createRun(20261210, {
      starterParty: [{ speciesId: 'echo_well' }, { speciesId: 'ember_candle' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      rollStarterAffixes: false,
      ...buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS),
    });
    const faintedLead: CreatureInstance = {
      ...baseRun.party.members[0]!,
      uid: 'ally_already_fainted',
      hp: 0,
      maxHp: 40,
      charge: 2,
      maxCharge: 4,
    };
    const benchAlly: CreatureInstance = {
      ...baseRun.party.members[1]!,
      uid: 'ally_bench_p2_1',
      hp: 40,
      maxHp: 40,
      charge: 1,
      maxCharge: 4,
    };
    const enemy: CreatureInstance = {
      uid: 'enemy_p2_1',
      speciesId: 'seal_stele',
      element: 'earth',
      clan: 'seal',
      row: 'front',
      level: 1,
      hp: 100,
      maxHp: 100,
      shield: 0,
      atk: 20,
      def: 10,
      spd: 10,
      charge: 0,
      maxCharge: 4,
      weakness: 0,
      hostility: 30,
      skillIds: ['seal_etch'],
      affixes: [],
      statuses: [],
    };
    const battle: BattleState = {
      turn: 1,
      encounterId: 'enc-f93cfd32-p2-1',
      enemies: [enemy],
      enemyIntents: [],
      enemyEnrageStacks: 0,
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      skillCooldowns: {},
      pactAttempts: 0,
      maxPactAttempts: 3,
      pactTargetUid: enemy.uid,
      pactFactors: {
        weakness: 0,
        sameClanCount: 0,
        hostility: 30,
        chanceBp: 2500,
        breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 1500 },
        bondCondition: null,
        conditionMet: true,
      },
      awaitingAction: 'player',
      isBoss: false,
    };
    const prevState: RunState = {
      ...baseRun,
      phase: 'battle',
      relics: [],
      party: { ...baseRun.party, activeIndex: 0, members: [faintedLead, benchAlly] },
      battle,
    };
    const gameoverState: RunState = {
      ...prevState,
      phase: 'gameover',
      battle: null,
    };
    const enemyUids = new Set([enemy.uid]);

    // 1. Already-fainted active (hp: 0) + non-empty phase_changed->gameover (no unit_fainted in events) MUST return false
    const phaseChangedEvents: readonly SimEvent[] = [
      { type: 'phase_changed', from: 'battle', to: 'gameover' },
    ];
    expect(
      didActiveSkillExecute(phaseChangedEvents, faintedLead.uid, enemyUids, prevState, gameoverState),
    ).toBe(false);
    expect(
      didActiveSkillExecute(phaseChangedEvents, faintedLead.uid, undefined, prevState, gameoverState),
    ).toBe(false);

    // 2. Already-fainted active (hp: 0) + empty events with incidental state delta MUST also return false
    const nextStateWithIncidentalDelta: RunState = {
      ...prevState,
      party: {
        ...prevState.party,
        members: [faintedLead, { ...benchAlly, charge: benchAlly.charge + 1 }],
      },
      battle: {
        ...battle,
        skillCooldowns: { [`${faintedLead.uid}:echo_lullaby`]: 2 },
      },
    };
    expect(
      didActiveSkillExecute([], faintedLead.uid, enemyUids, prevState, nextStateWithIncidentalDelta),
    ).toBe(false);

    // 3. Non-finite hp (NaN) on prevActive is also treated as fainted -> false
    const nanHpState: RunState = {
      ...prevState,
      party: {
        ...prevState.party,
        members: [{ ...faintedLead, hp: Number.NaN }, benchAlly],
      },
    };
    expect(
      didActiveSkillExecute(phaseChangedEvents, faintedLead.uid, enemyUids, nanHpState, gameoverState),
    ).toBe(false);
  });

  it('[f93cfd32 P2-2] credits zero-event cast when a mid-turn summoned add (outside turn-start enemyUids/prevEnemies) KOs slow active via EOT attack_resolved', () => {
    const baseRun = createRun(20261210, {
      starterParty: [{ speciesId: 'echo_well' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      rollStarterAffixes: false,
      ...buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS),
    });
    const slowWell: CreatureInstance = {
      ...baseRun.party.members[0]!,
      uid: 'ally_solo_well_p2_2',
      hp: 5,
      maxHp: 5,
      shield: 0,
      def: 0,
      spd: 1,
      charge: baseRun.party.members[0]!.maxCharge,
      statuses: [],
    };
    const fastBoss: CreatureInstance = {
      uid: 'enemy_fast_boss_p2_2',
      speciesId: 'seal_stele',
      element: 'earth',
      clan: 'seal',
      row: 'front',
      level: 3,
      hp: 150,
      maxHp: 150,
      shield: 0,
      atk: 20,
      def: 10,
      spd: 99,
      charge: 0,
      maxCharge: 4,
      weakness: 0,
      hostility: 30,
      skillIds: ['seal_etch'],
      affixes: [],
      statuses: [],
    };
    const battle: BattleState = {
      turn: 1,
      encounterId: 'enc-f93cfd32-p2-2',
      enemies: [fastBoss],
      enemyIntents: [],
      enemyEnrageStacks: 0,
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      skillCooldowns: {},
      pactAttempts: 0,
      maxPactAttempts: 3,
      pactTargetUid: fastBoss.uid,
      pactFactors: {
        weakness: 0,
        sameClanCount: 0,
        hostility: 30,
        chanceBp: 2500,
        breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 1500 },
        bondCondition: null,
        conditionMet: true,
      },
      awaitingAction: 'player',
      isBoss: true,
    };
    const prevState: RunState = {
      ...baseRun,
      phase: 'battle',
      relics: [],
      party: { ...baseRun.party, activeIndex: 0, members: [slowWell] },
      battle,
    };
    const nextState: RunState = {
      ...prevState,
      phase: 'gameover',
      battle: null,
      party: {
        ...prevState.party,
        members: [{ ...slowWell, hp: 0 }],
      },
    };

    // Explicit turn-start enemyUids Set contains ONLY fastBoss — NOT the mid-turn summoned add
    const turnStartEnemyUids = new Set([fastBoss.uid]);
    const summonedAddUid = 'enemy_summoned_add_p2_2';

    // 1. Fast boss chips slowWell during turn queue, slowWell casts zero-event echo_lullaby, then summoned add KOs slowWell via EOT corrode_seep
    const chipThenSummonedAddEotEvents: readonly SimEvent[] = [
      {
        type: 'attack_resolved',
        actorUid: fastBoss.uid,
        targetUid: slowWell.uid,
        skillId: 'seal_etch',
        damage: 2,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 0,
      },
      {
        type: 'attack_resolved',
        actorUid: summonedAddUid,
        targetUid: slowWell.uid,
        skillId: 'corrode_seep',
        damage: 10,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 0,
      },
      { type: 'unit_fainted', uid: slowWell.uid, side: 'player' },
      { type: 'phase_changed', from: 'battle', to: 'gameover' },
    ];
    expect(
      didActiveSkillExecute(
        chipThenSummonedAddEotEvents,
        slowWell.uid,
        turnStartEnemyUids,
        prevState,
        nextState,
      ),
    ).toBe(true);

    // 2. Summoned add alone KOs slowWell via EOT echo_discharge (no prior fastBoss hit) with explicit turn-start enemyUids Set
    const summonedAddEotOnlyEvents: readonly SimEvent[] = [
      {
        type: 'attack_resolved',
        actorUid: summonedAddUid,
        targetUid: slowWell.uid,
        skillId: 'echo_discharge',
        damage: 10,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 0,
      },
      { type: 'unit_fainted', uid: slowWell.uid, side: 'player' },
      { type: 'phase_changed', from: 'battle', to: 'gameover' },
    ];
    expect(
      didActiveSkillExecute(
        summonedAddEotOnlyEvents,
        slowWell.uid,
        turnStartEnemyUids,
        prevState,
        nextState,
      ),
    ).toBe(true);
  });

  it('[9bb137f8 P1-1a] tracks echoDischargeBreakTargetUid and gates heal/shield_broken/weakness/status with !inPostTurnQueuePhase in didActiveSkillExecute', () => {
    const baseRun = createRun(20261210, {
      starterParty: [{ speciesId: 'echo_well' }, { speciesId: 'ember_candle' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      rollStarterAffixes: false,
      ...buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS),
    });
    const lead: CreatureInstance = {
      ...baseRun.party.members[0]!,
      uid: 'ally_lead_p1_1a',
      hp: 20,
      maxHp: 40,
      shield: 0,
      spd: 5,
      charge: 2,
      maxCharge: 4,
      statuses: [],
    };
    const bench: CreatureInstance = {
      ...baseRun.party.members[1]!,
      uid: 'ally_bench_p1_1a',
      hp: 40,
      maxHp: 40,
      shield: 0,
      spd: 5,
      charge: 0,
      maxCharge: 4,
      statuses: [],
    };
    const enemy1: CreatureInstance = {
      uid: 'enemy_1_p1_1a',
      speciesId: 'seal_stele',
      element: 'earth',
      clan: 'seal',
      row: 'front',
      level: 2,
      hp: 100,
      maxHp: 100,
      shield: 10,
      atk: 20,
      def: 10,
      spd: 20,
      charge: 0,
      maxCharge: 4,
      weakness: 0,
      hostility: 30,
      skillIds: ['seal_etch'],
      affixes: [],
      statuses: [],
    };
    const enemy2: CreatureInstance = {
      ...enemy1,
      uid: 'enemy_2_p1_1a',
    };
    const battle: BattleState = {
      turn: 1,
      encounterId: 'enc-9bb137f8-p1-1a',
      enemies: [enemy1, enemy2],
      enemyIntents: [],
      enemyEnrageStacks: 0,
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      skillCooldowns: {},
      pactAttempts: 0,
      maxPactAttempts: 3,
      pactTargetUid: enemy1.uid,
      pactFactors: {
        weakness: 0,
        sameClanCount: 0,
        hostility: 30,
        chanceBp: 2500,
        breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 1500 },
        bondCondition: null,
        conditionMet: true,
      },
      awaitingAction: 'player',
      isBoss: false,
    };
    const prevState: RunState = {
      ...baseRun,
      phase: 'battle',
      relics: [],
      party: { ...baseRun.party, activeIndex: 0, members: [lead, bench] },
      battle,
    };
    const nextState: RunState = {
      ...prevState,
      party: {
        ...prevState.party,
        activeIndex: 1,
        members: [{ ...lead, hp: 0 }, bench],
      },
      battle: { ...battle, turn: 2 },
    };
    const enemyUids = new Set([enemy1.uid, enemy2.uid]);
    const summonedKillerUid = 'enemy_summoned_p1_1a';

    // 1. Ally echo_discharge breaks enemy1 shield + relic weakness_applied on enemy1, then unknown-speed summoned add KOs lead -> MUST return false
    const echoDischargeBreakEvents: readonly SimEvent[] = [
      {
        type: 'attack_resolved',
        actorUid: lead.uid,
        targetUid: enemy1.uid,
        skillId: 'echo_discharge',
        damage: 8,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 10,
      },
      { type: 'shield_broken', targetUid: enemy1.uid },
      { type: 'weakness_applied', targetUid: enemy1.uid, stacks: 1, totalWeakness: 1 },
      {
        type: 'attack_resolved',
        actorUid: summonedKillerUid,
        targetUid: lead.uid,
        skillId: 'seal_etch',
        damage: 25,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 0,
      },
      { type: 'unit_fainted', uid: lead.uid, side: 'player' },
      { type: 'active_switched', fromIndex: 0, toIndex: 1 },
    ];
    expect(
      didActiveSkillExecute(echoDischargeBreakEvents, lead.uid, enemyUids, prevState, nextState),
      'echo_discharge shield_broken + weakness_applied on same target must NOT count as active skill',
    ).toBe(false);

    // 2. Positive contrast: shield_broken / weakness_applied on a DIFFERENT enemy (or after echoDischargeBreakTargetUid resets) STILL returns true
    const echoDischargeThenOtherEnemyBreak: readonly SimEvent[] = [
      {
        type: 'attack_resolved',
        actorUid: lead.uid,
        targetUid: enemy1.uid,
        skillId: 'echo_discharge',
        damage: 8,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 0,
      },
      { type: 'shield_broken', targetUid: enemy2.uid },
      { type: 'unit_fainted', uid: lead.uid, side: 'player' },
    ];
    expect(
      didActiveSkillExecute(
        echoDischargeThenOtherEnemyBreak,
        lead.uid,
        enemyUids,
        prevState,
        nextState,
      ),
      'shield_broken on different enemy target still counts as active skill',
    ).toBe(true);

    // 3. Post-turn-queue phase (entered via EOT corrode status_damage on enemy1) followed by heal_resolved / shield_broken / weakness_applied / status_applied before unit_fainted -> ALL MUST return false
    const eotPrefix: SimEvent = {
      type: 'status_damage',
      targetUid: enemy1.uid,
      statusId: 'corrode',
      damage: 4,
      blockedByShield: 0,
      remainingHp: 96,
      stacks: 1,
    };
    const postTurnCases: ReadonlyArray<{ readonly label: string; readonly ev: SimEvent }> = [
      {
        label: 'heal_resolved',
        ev: {
          type: 'heal_resolved',
          actorUid: lead.uid,
          targetUid: lead.uid,
          amount: 6,
          resultingHp: 26,
        },
      },
      {
        label: 'shield_broken',
        ev: { type: 'shield_broken', targetUid: enemy1.uid },
      },
      {
        label: 'weakness_applied',
        ev: { type: 'weakness_applied', targetUid: enemy1.uid, stacks: 1, totalWeakness: 1 },
      },
      {
        label: 'status_applied',
        ev: { type: 'status_applied', targetUid: enemy1.uid, statusId: 'seal', stacks: 1 },
      },
    ];
    for (const tc of postTurnCases) {
      const events: readonly SimEvent[] = [
        eotPrefix,
        tc.ev,
        { type: 'unit_fainted', uid: lead.uid, side: 'player' },
      ];
      expect(
        didActiveSkillExecute(events, lead.uid, enemyUids, prevState, nextState),
        `post-turn-queue ${tc.label} before faint must NOT count as active skill`,
      ).toBe(false);
    }
  });

  it('[9bb137f8 P1-1b] recognizes summoned-enemy targets outside turn-start enemyUids in isEnemyTargetInStates while still rejecting ally UIDs', () => {
    const baseRun = createRun(20261210, {
      starterParty: [{ speciesId: 'seal_stele' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      rollStarterAffixes: false,
      ...buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS),
    });
    const lead: CreatureInstance = {
      ...baseRun.party.members[0]!,
      uid: 'ally_lead_p1_1b',
      hp: 20,
      maxHp: 40,
      spd: 5,
      charge: 2,
      maxCharge: 4,
    };
    const bench: CreatureInstance = {
      ...baseRun.party.members[1]!,
      uid: 'ally_bench_p1_1b',
      hp: 40,
      maxHp: 40,
      spd: 5,
      charge: 0,
      maxCharge: 4,
    };
    const boss: CreatureInstance = {
      uid: 'enemy_boss_p1_1b',
      speciesId: 'seal_stele',
      element: 'earth',
      clan: 'seal',
      row: 'front',
      level: 3,
      hp: 150,
      maxHp: 150,
      shield: 0,
      atk: 30,
      def: 10,
      spd: 5,
      charge: 0,
      maxCharge: 4,
      weakness: 0,
      hostility: 30,
      skillIds: ['seal_etch'],
      affixes: [],
      statuses: [],
    };
    const battle: BattleState = {
      turn: 1,
      encounterId: 'enc-9bb137f8-p1-1b',
      enemies: [boss],
      enemyIntents: [],
      enemyEnrageStacks: 0,
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      skillCooldowns: {},
      pactAttempts: 0,
      maxPactAttempts: 3,
      pactTargetUid: boss.uid,
      pactFactors: {
        weakness: 0,
        sameClanCount: 0,
        hostility: 30,
        chanceBp: 2500,
        breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 1500 },
        bondCondition: null,
        conditionMet: true,
      },
      awaitingAction: 'player',
      isBoss: true,
    };
    const prevState: RunState = {
      ...baseRun,
      phase: 'battle',
      relics: [],
      party: { ...baseRun.party, activeIndex: 0, members: [lead, bench] },
      battle,
    };
    const nextState: RunState = {
      ...prevState,
      party: { ...prevState.party, activeIndex: 1, members: [{ ...lead, hp: 0 }, bench] },
      battle: { ...battle, turn: 2 },
    };

    const turnStartEnemyUids = new Set([boss.uid]);
    const summonedAddUid = 'enemy_summoned_add_p1_1b';

    const summonedTargetEvents: ReadonlyArray<{ readonly label: string; readonly ev: SimEvent }> = [
      { label: 'shield_broken', ev: { type: 'shield_broken', targetUid: summonedAddUid } },
      {
        label: 'weakness_applied',
        ev: { type: 'weakness_applied', targetUid: summonedAddUid, stacks: 1, totalWeakness: 1 },
      },
      {
        label: 'status_applied',
        ev: { type: 'status_applied', targetUid: summonedAddUid, statusId: 'seal', stacks: 2 },
      },
    ];
    for (const tc of summonedTargetEvents) {
      const events: readonly SimEvent[] = [
        tc.ev,
        {
          type: 'attack_resolved',
          actorUid: summonedAddUid,
          targetUid: lead.uid,
          skillId: 'seal_etch',
          damage: 30,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        { type: 'unit_fainted', uid: lead.uid, side: 'player' },
      ];
      expect(
        didActiveSkillExecute(events, lead.uid, turnStartEnemyUids, prevState, nextState),
        `summoned enemy target (${tc.label}) with explicit turn-start enemyUids must return true`,
      ).toBe(true);
    }

    // Negative control: bench ally UID must NOT be treated as an enemy target
    const benchTargetEvents: readonly SimEvent[] = [
      { type: 'status_applied', targetUid: bench.uid, statusId: 'seal', stacks: 1 },
      { type: 'weakness_applied', targetUid: bench.uid, stacks: 1, totalWeakness: 1 },
      { type: 'shield_broken', targetUid: bench.uid },
      { type: 'unit_fainted', uid: lead.uid, side: 'player' },
    ];
    expect(
      didActiveSkillExecute(benchTargetEvents, lead.uid, turnStartEnemyUids, prevState, nextState),
      'bench ally UID must NOT be classified as enemy target',
    ).toBe(false);

    // [2e94ad41 P1-1] 3-arg signature (omitting prevState/nextState) MUST honor explicit enemyUids whitelist
    expect(
      didActiveSkillExecute(benchTargetEvents, lead.uid, turnStartEnemyUids),
      '3-arg didActiveSkillExecute with explicit enemyUids must reject non-listed bench ally UID',
    ).toBe(false);
  });

  it('[9bb137f8 P1-2a] ignores corrode_seep pre-attack status_applied(corrode) while preserving active corrode skills in didActiveSkillExecute', () => {
    const enemyUids = new Set(['enemy_1', 'enemy_2']);

    // 1. Single-enemy corrode_seep EOT ordering: status_applied(corrode) BEFORE attack_resolved(corrode_seep) -> MUST return false
    const singleEnemyCorrodeSeep: readonly SimEvent[] = [
      { type: 'status_applied', targetUid: 'enemy_1', statusId: 'corrode', stacks: 1 },
      {
        type: 'attack_resolved',
        actorUid: 'beast_0',
        targetUid: 'enemy_1',
        skillId: 'corrode_seep',
        damage: 4,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 0,
      },
      { type: 'shield_broken', targetUid: 'enemy_1' },
      { type: 'weakness_applied', targetUid: 'enemy_1', stacks: 1, totalWeakness: 1 },
      { type: 'unit_fainted', uid: 'beast_0', side: 'player' },
    ];
    expect(
      didActiveSkillExecute(singleEnemyCorrodeSeep, 'beast_0', enemyUids),
      'single-enemy corrode_seep pre-attack status_applied(corrode) must NOT count as active skill',
    ).toBe(false);

    // 2. Multi-enemy corrode_seep EOT ordering: contiguous status_applied(corrode) on enemy_1 & enemy_2 before attack_resolved(corrode_seep) -> MUST return false
    const multiEnemyCorrodeSeep: readonly SimEvent[] = [
      { type: 'status_applied', targetUid: 'enemy_1', statusId: 'corrode', stacks: 1 },
      { type: 'status_applied', targetUid: 'enemy_2', statusId: 'corrode', stacks: 1 },
      {
        type: 'attack_resolved',
        actorUid: 'beast_0',
        targetUid: 'enemy_1',
        skillId: 'corrode_seep',
        damage: 4,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 0,
      },
      { type: 'unit_fainted', uid: 'beast_0', side: 'player' },
    ];
    expect(
      didActiveSkillExecute(multiEnemyCorrodeSeep, 'beast_0', enemyUids),
      'multi-enemy corrode_seep pre-attack status_applied(corrode) must NOT count as active skill',
    ).toBe(false);

    // 3. Positive control: active non-damage corrode skill (e.g. full-HP corrode_distill) followed by enemy KO -> MUST return true
    const activeCorrodeSkill: readonly SimEvent[] = [
      { type: 'status_applied', targetUid: 'enemy_1', statusId: 'corrode', stacks: 1 },
      {
        type: 'attack_resolved',
        actorUid: 'enemy_1',
        targetUid: 'beast_0',
        skillId: 'seal_etch',
        damage: 50,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 0,
      },
      { type: 'unit_fainted', uid: 'beast_0', side: 'player' },
    ];
    expect(
      didActiveSkillExecute(activeCorrodeSkill, 'beast_0', enemyUids),
      'active corrode skill must still return true',
    ).toBe(true);

    // 4. Positive control: active corrode_distill immediately followed by EOT corrode_seep on same targets -> MUST return true
    const activeDistillThenCorrodeSeep: readonly SimEvent[] = [
      { type: 'status_applied', targetUid: 'enemy_1', statusId: 'corrode', stacks: 1 },
      { type: 'status_applied', targetUid: 'enemy_2', statusId: 'corrode', stacks: 1 },
      { type: 'status_applied', targetUid: 'enemy_1', statusId: 'corrode', stacks: 1 },
      { type: 'status_applied', targetUid: 'enemy_2', statusId: 'corrode', stacks: 1 },
      {
        type: 'attack_resolved',
        actorUid: 'beast_0',
        targetUid: 'enemy_1',
        skillId: 'corrode_seep',
        damage: 4,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 0,
      },
      { type: 'unit_fainted', uid: 'beast_0', side: 'player' },
    ];
    expect(
      didActiveSkillExecute(activeDistillThenCorrodeSeep, 'beast_0', enemyUids),
      'active corrode_distill immediately before EOT corrode_seep must still return true',
    ).toBe(true);
  });

  it('[9bb137f8 P1-2b] allows bench-charge (b), shield-gain (c), and calm hostility (d) deltas in didActiveSkillExecute even when another ally fainted earlier in the turn', () => {
    const baseRun = createRun(20261210, {
      starterParty: [
        { speciesId: 'echo_well' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
      maxFloors: 5,
      rollStarterAffixes: false,
      ...buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS),
    });
    const lead: CreatureInstance = {
      ...baseRun.party.members[0]!,
      uid: 'ally_lead_p1_2b',
      hp: 15,
      maxHp: 40,
      shield: 0,
      spd: 5,
      charge: 4,
      maxCharge: 4,
      skillIds: ['echo_lullaby'],
      statuses: [],
    };
    const bench1: CreatureInstance = {
      ...baseRun.party.members[1]!,
      uid: 'ally_bench1_p1_2b',
      hp: 1,
      maxHp: 40,
      shield: 0,
      spd: 5,
      charge: 0,
      maxCharge: 4,
      skillIds: ['corrode_spore'],
      statuses: [],
    };
    const bench2: CreatureInstance = {
      ...baseRun.party.members[2]!,
      uid: 'ally_bench2_p1_2b',
      hp: 50,
      maxHp: 50,
      shield: 0,
      spd: 5,
      charge: 1,
      maxCharge: 4,
      skillIds: ['ember_kindle'],
      statuses: [],
    };
    const bench3: CreatureInstance = {
      ...bench2,
      uid: 'ally_bench3_p1_2b',
      charge: 1,
    };
    const enemy: CreatureInstance = {
      uid: 'enemy_sniper_p1_2b',
      speciesId: 'seal_stele',
      element: 'earth',
      clan: 'seal',
      row: 'front',
      level: 2,
      hp: 100,
      maxHp: 100,
      shield: 0,
      atk: 30,
      def: 10,
      spd: 99,
      charge: 0,
      maxCharge: 4,
      weakness: 0,
      hostility: 30,
      skillIds: ['seal_pin'],
      affixes: [],
      statuses: [],
    };
    const battle: BattleState = {
      turn: 1,
      encounterId: 'enc-9bb137f8-p1-2b',
      enemies: [enemy],
      enemyIntents: [],
      enemyEnrageStacks: 0,
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      skillCooldowns: {},
      pactAttempts: 0,
      maxPactAttempts: 3,
      pactTargetUid: enemy.uid,
      pactFactors: {
        weakness: 0,
        sameClanCount: 0,
        hostility: 30,
        chanceBp: 2500,
        breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 1500 },
        bondCondition: null,
        conditionMet: true,
      },
      awaitingAction: 'player',
      isBoss: false,
    };
    const prevState: RunState = {
      ...baseRun,
      phase: 'battle',
      relics: [],
      party: { ...baseRun.party, activeIndex: 0, members: [lead, bench1, bench2, bench3] },
      battle,
    };
    const enemyUids = new Set([enemy.uid]);
    const summonedKillerUid = 'enemy_summoned_p1_2b';

    // Faster enemy kills bench1 first (otherAllyFaintedBeforePrevActive = true), then summoned killer KOs lead
    const baseEvents: readonly SimEvent[] = [
      {
        type: 'attack_resolved',
        actorUid: enemy.uid,
        targetUid: bench1.uid,
        skillId: 'seal_pin',
        damage: 20,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 0,
      },
      { type: 'unit_fainted', uid: bench1.uid, side: 'player' },
      {
        type: 'attack_resolved',
        actorUid: summonedKillerUid,
        targetUid: lead.uid,
        skillId: 'seal_etch',
        damage: 20,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 0,
      },
      { type: 'unit_fainted', uid: lead.uid, side: 'player' },
      { type: 'active_switched', fromIndex: 0, toIndex: 2 },
    ];

    // Branch (b): surviving non-promoted bench3 gained charge (+1)
    const nextBenchCharge: RunState = {
      ...prevState,
      party: {
        ...prevState.party,
        activeIndex: 2,
        members: [
          { ...lead, hp: 0 },
          { ...bench1, hp: 0 },
          bench2,
          { ...bench3, charge: bench3.charge + 1 },
        ],
      },
      battle: { ...battle, turn: 2 },
    };
    expect(
      didActiveSkillExecute(baseEvents, lead.uid, enemyUids, prevState, nextBenchCharge),
      'branch (b) bench charge gain with otherAllyFaintedBeforePrevActive must return true',
    ).toBe(true);

    // Branch (c): lead gained shield absorbed before first HP hit (blockedByShield > prevShield)
    const shieldEvents: readonly SimEvent[] = [
      baseEvents[0]!,
      baseEvents[1]!,
      {
        type: 'attack_resolved',
        actorUid: summonedKillerUid,
        targetUid: lead.uid,
        skillId: 'seal_etch',
        damage: 15,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 10,
      },
      { type: 'shield_broken', targetUid: lead.uid },
      { type: 'unit_fainted', uid: lead.uid, side: 'player' },
      { type: 'active_switched', fromIndex: 0, toIndex: 2 },
    ];
    const nextShieldDelta: RunState = {
      ...prevState,
      party: {
        ...prevState.party,
        activeIndex: 2,
        members: [{ ...lead, hp: 0, shield: 0 }, { ...bench1, hp: 0 }, bench2, bench3],
      },
      battle: { ...battle, turn: 2 },
    };
    expect(
      didActiveSkillExecute(shieldEvents, lead.uid, enemyUids, prevState, nextShieldDelta),
      'branch (c) shield gain with otherAllyFaintedBeforePrevActive must return true',
    ).toBe(true);

    // Branch (d): enemy hostility decreased (no on_hit calm on lead, no on_enter calm on promoted bench2)
    const nextCalmDelta: RunState = {
      ...prevState,
      party: {
        ...prevState.party,
        activeIndex: 2,
        members: [{ ...lead, hp: 0 }, { ...bench1, hp: 0 }, bench2, bench3],
      },
      battle: {
        ...battle,
        turn: 2,
        enemies: [{ ...enemy, hostility: 20 }],
      },
    };
    expect(
      didActiveSkillExecute(baseEvents, lead.uid, enemyUids, prevState, nextCalmDelta),
      'branch (d) hostility calm delta with otherAllyFaintedBeforePrevActive must return true',
    ).toBe(true);

    // Guardrail preservation: if promoted bench2 has on_enter calm (seal_decree), branch (d) MUST still return false!
    const nextCalmWithPromotedPassive: RunState = {
      ...nextCalmDelta,
      party: {
        ...nextCalmDelta.party,
        members: [
          { ...lead, hp: 0 },
          { ...bench1, hp: 0 },
          { ...bench2, skillIds: ['seal_decree'] },
          bench3,
        ],
      },
    };
    expect(
      didActiveSkillExecute(
        baseEvents,
        lead.uid,
        enemyUids,
        prevState,
        nextCalmWithPromotedPassive,
      ),
      'promotedHasPassiveCalm guard must still block branch (d) false positive',
    ).toBe(false);
  });

  it('[9bb137f8 E1-R2 P1-1] bounds isCorrodeSeepPreAttackStatus lookahead in didActiveSkillExecute to O(1) per event (no O(N^2)/O(N^3) blowup)', () => {
    // (a) 200 distinct enemy status_applied(corrode) events with no trailing corrode_seep + faint:
    //     unbounded O(N^3) executes ~1.33M element reads; bounded MAX_CORRODE_SEEP_LOOKAHEAD=16 executes < 35,000.
    const distinctRaw: SimEvent[] = [
      ...Array.from({ length: 200 }, (_, i) => ({
        type: 'status_applied' as const,
        targetUid: `foe_bench_dos_${i}`,
        statusId: 'corrode' as const,
        stacks: 1,
      })),
      { type: 'unit_fainted', uid: 'p1', side: 'player' },
    ];
    let distinctReads = 0;
    const distinctProxy = new Proxy(distinctRaw, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          distinctReads += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    expect(didActiveSkillExecute(distinctProxy, 'p1')).toBe(true);
    expect(distinctReads).toBeLessThan(35_000);

    // (b) 1 enemy status_applied(corrode) followed by 199 null entries:
    //     unbounded lookahead scans all 199 trailing nulls; bounded lookahead stops at index 16 (<= 225 reads).
    const sparseRaw: unknown[] = [
      { type: 'status_applied', targetUid: 'foe_bench_sparse_0', statusId: 'corrode', stacks: 1 },
      ...Array.from({ length: 199 }, () => null),
    ];
    let sparseReads = 0;
    const sparseProxy = new Proxy(sparseRaw, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          sparseReads += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    expect(didActiveSkillExecute(sparseProxy as unknown as readonly SimEvent[], 'p1')).toBe(true);
    expect(sparseReads).toBeLessThanOrEqual(225);
  });

  it('[860338e7 P1-2b] rejects non-attack on_turn_end passive-only turns (seal_rebound, echo_xiao_lull, uni_ink_mist, ember_bath) in didActiveSkillExecute while preserving genuine active skills', () => {
    const cases: ReadonlyArray<{
      readonly label: string;
      readonly speciesId: string;
      readonly makeEotEvents: (leadUid: string, enemyUid: string) => readonly SimEvent[];
      readonly leadShieldDelta?: number;
      readonly enemyHostilityDelta?: number;
    }> = [
      {
        label: 'seal_rebound',
        speciesId: 'seal_stele',
        makeEotEvents: (_leadUid, enemyUid) => [
          { type: 'status_applied', targetUid: enemyUid, statusId: 'seal', stacks: 1 },
        ],
        leadShieldDelta: 10,
      },
      {
        label: 'echo_xiao_lull',
        speciesId: 'echo_xiao',
        makeEotEvents: (_leadUid, enemyUid) => [
          { type: 'status_applied', targetUid: enemyUid, statusId: 'echo', stacks: 1 },
        ],
        enemyHostilityDelta: -6,
      },
      {
        label: 'uni_ink_mist',
        speciesId: 'seal_ink',
        makeEotEvents: (leadUid) => [
          {
            type: 'heal_resolved',
            actorUid: leadUid,
            targetUid: leadUid,
            amount: 6,
            resultingHp: 46,
          },
        ],
        enemyHostilityDelta: -6,
      },
      {
        label: 'ember_bath',
        speciesId: 'ember_spring',
        makeEotEvents: (leadUid) => [
          {
            type: 'heal_resolved',
            actorUid: leadUid,
            targetUid: leadUid,
            amount: 3,
            resultingHp: 43,
          },
          { type: 'status_applied', targetUid: leadUid, statusId: 'ember', stacks: 1 },
        ],
        enemyHostilityDelta: -4,
      },
    ];

    for (const tc of cases) {
      const baseRun = createRun(20261226, {
        starterParty: [{ speciesId: tc.speciesId }, { speciesId: 'corrode_moss' }],
        content: CONTENT_PACK,
        maxFloors: 5,
        rollStarterAffixes: false,
        ...buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS),
      });
      const lead: CreatureInstance = {
        ...baseRun.party.members[0]!,
        uid: `ally_${tc.label}`,
        hp: 40,
        maxHp: 90,
        shield: 0,
        spd: 10,
        charge: 1,
        statuses: [],
      };
      const bench: CreatureInstance = {
        ...baseRun.party.members[1]!,
        uid: `bench_${tc.label}`,
        hp: 60,
        maxHp: 60,
        shield: 0,
        spd: 5,
        charge: 0,
        statuses: [],
      };
      const enemy: CreatureInstance = {
        uid: `enemy_${tc.label}`,
        speciesId: 'seal_slip',
        element: 'wood',
        clan: 'seal',
        row: 'front',
        level: 2,
        hp: 120,
        maxHp: 120,
        shield: 0,
        atk: 40,
        def: 10,
        spd: 5,
        charge: 0,
        maxCharge: 4,
        weakness: 0,
        hostility: 30,
        skillIds: ['seal_bulwark', 'seal_flutter'],
        affixes: [],
        statuses: [],
      };
      const battle: BattleState = {
        turn: 1,
        encounterId: `enc-860338e7-p1-2b-${tc.label}`,
        enemies: [enemy],
        enemyIntents: [],
        enemyEnrageStacks: 0,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        skillCooldowns: {},
        pactAttempts: 0,
        maxPactAttempts: 3,
        pactTargetUid: enemy.uid,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 30,
          chanceBp: 2500,
          breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 1500 },
          bondCondition: null,
          conditionMet: true,
        },
        awaitingAction: 'player',
        isBoss: false,
      };
      const prevState: RunState = {
        ...baseRun,
        phase: 'battle',
        relics: [],
        party: { ...baseRun.party, activeIndex: 0, members: [lead, bench] },
        battle,
      };
      const eotEvents = tc.makeEotEvents(lead.uid, enemy.uid);
      const enemyUids = new Set([enemy.uid]);

      // (a) Surviving EOT-passive-only events (no active skill cooldown/charge/attack delta) -> MUST return false
      const survivingNext: RunState = {
        ...prevState,
        party: {
          ...prevState.party,
          members: [{ ...lead, shield: lead.shield + (tc.leadShieldDelta ?? 0) }, bench],
        },
        battle: {
          ...battle,
          enemies: [{ ...enemy, hostility: enemy.hostility + (tc.enemyHostilityDelta ?? 0) }],
        },
      };
      expect(
        didActiveSkillExecute(eotEvents, lead.uid, enemyUids, prevState, survivingNext),
        `${tc.label}: surviving EOT-passive-only must return false`,
      ).toBe(false);

      // (b) EOT-passive-only followed by EOT faint -> MUST return false
      const faintNext: RunState = {
        ...prevState,
        party: {
          ...prevState.party,
          activeIndex: 1,
          members: [{ ...lead, hp: 0, shield: 0 }, bench],
        },
        battle: {
          ...battle,
          turn: 2,
          enemies: [{ ...enemy, hostility: enemy.hostility + (tc.enemyHostilityDelta ?? 0) }],
        },
      };
      const faintEvents: readonly SimEvent[] = [
        ...eotEvents,
        {
          type: 'attack_resolved',
          actorUid: enemy.uid,
          targetUid: lead.uid,
          skillId: 'seal_flutter',
          damage: 46,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: tc.leadShieldDelta ?? 0,
        },
        ...(tc.leadShieldDelta ? [{ type: 'shield_broken' as const, targetUid: lead.uid }] : []),
        { type: 'unit_fainted', uid: lead.uid, side: 'player' },
        { type: 'active_switched', fromIndex: 0, toIndex: 1 },
      ];
      expect(
        didActiveSkillExecute(faintEvents, lead.uid, enemyUids, prevState, faintNext),
        `${tc.label}: EOT-passive-only + EOT KO must return false`,
      ).toBe(false);
    }
  });

  it('[860338e7 P1-2c] does not swallow active corrode status_applied capping enemy at 99 stacks before EOT corrode_seep in didActiveSkillExecute', () => {
    const baseRun = createRun(20261227, {
      starterParty: [{ speciesId: 'corrode_abyss' }, { speciesId: 'ember_candle' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      rollStarterAffixes: false,
      ...buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS),
    });
    const lead: CreatureInstance = {
      ...baseRun.party.members[0]!,
      uid: 'ally_abyss_99',
      hp: 50,
      maxHp: 50,
      shield: 0,
      spd: 10,
      charge: 1,
      statuses: [],
    };
    const bench: CreatureInstance = {
      ...baseRun.party.members[1]!,
      uid: 'ally_bench_99',
      hp: 50,
      maxHp: 50,
      shield: 0,
      spd: 5,
      charge: 0,
      statuses: [],
    };
    const makeEnemy = (uid: string, corrodeStacks: number): CreatureInstance => ({
      uid,
      speciesId: 'seal_stele',
      element: 'earth',
      clan: 'seal',
      row: 'front',
      level: 2,
      hp: 200,
      maxHp: 200,
      shield: 20,
      atk: 20,
      def: 10,
      spd: 5,
      charge: 0,
      maxCharge: 4,
      weakness: 0,
      hostility: 30,
      skillIds: ['seal_etch'],
      affixes: [],
      statuses: corrodeStacks > 0 ? [{ id: 'corrode', stacks: corrodeStacks, duration: 0 }] : [],
    });

    const makeState = (enemy: CreatureInstance): RunState => ({
      ...baseRun,
      phase: 'battle',
      relics: [],
      party: { ...baseRun.party, activeIndex: 0, members: [lead, bench] },
      battle: {
        turn: 1,
        encounterId: `enc-860338e7-p1-2c-${enemy.uid}`,
        enemies: [enemy],
        enemyIntents: [],
        enemyEnrageStacks: 0,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        skillCooldowns: {},
        pactAttempts: 0,
        maxPactAttempts: 3,
        pactTargetUid: enemy.uid,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 30,
          chanceBp: 2500,
          breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 1500 },
          bondCondition: null,
          conditionMet: true,
        },
        awaitingAction: 'player',
        isBoss: false,
      },
    });

    // (1) Enemy at 98 corrode stacks: active skill with real cooldown delta caps 98 -> 99 before corrode_seep -> true!
    const enemy98 = makeEnemy('enemy_bench_corrode_98', 98);
    const prevState98 = makeState(enemy98);
    const nextState98Active: RunState = {
      ...prevState98,
      party: { ...prevState98.party, activeIndex: 1, members: [{ ...lead, hp: 0 }, bench] },
      battle: {
        ...prevState98.battle!,
        skillCooldowns: { [`${lead.uid}:corrode_distill`]: 2 },
      },
    };
    const nextState98ZeroDelta: RunState = {
      ...prevState98,
      party: { ...prevState98.party, activeIndex: 1, members: [{ ...lead, hp: 0 }, bench] },
    };
    const events98: readonly SimEvent[] = [
      { type: 'status_applied', targetUid: enemy98.uid, statusId: 'corrode', stacks: 1 },
      {
        type: 'attack_resolved',
        actorUid: lead.uid,
        targetUid: enemy98.uid,
        skillId: 'corrode_seep',
        damage: 0,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 4,
      },
      { type: 'unit_fainted', uid: lead.uid, side: 'player' },
    ];
    expect(
      didActiveSkillExecute(events98, lead.uid, new Set([enemy98.uid]), prevState98, nextState98Active),
      '98->99 active skill with cooldown delta before corrode_seep MUST return true',
    ).toBe(true);
    expect(
      didActiveSkillExecute(events98, lead.uid, new Set([enemy98.uid]), prevState98, nextState98ZeroDelta),
      '[860338e7 G2-R2 P1-2] 98->99 pure EOT corrode_seep with zero active state delta MUST return false',
    ).toBe(false);

    // (2) Negative contrast: uncapped enemy (prevCorrode = 5, 5 + 1 < 99) -> corrode_seep pre-attack status STILL returns false!
    const enemy5 = makeEnemy('enemy_bench_corrode_5', 5);
    const prevState5 = makeState(enemy5);
    const nextState5: RunState = {
      ...prevState5,
      party: { ...prevState5.party, activeIndex: 1, members: [{ ...lead, hp: 0 }, bench] },
    };
    const events5: readonly SimEvent[] = [
      { type: 'status_applied', targetUid: enemy5.uid, statusId: 'corrode', stacks: 1 },
      {
        type: 'attack_resolved',
        actorUid: lead.uid,
        targetUid: enemy5.uid,
        skillId: 'corrode_seep',
        damage: 0,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 4,
      },
      { type: 'unit_fainted', uid: lead.uid, side: 'player' },
    ];
    expect(
      didActiveSkillExecute(events5, lead.uid, new Set([enemy5.uid]), prevState5, nextState5),
      'uncapped 5->6 corrode_seep pre-attack status MUST still return false',
    ).toBe(false);
  });

  it('[860338e7 P1-4a] enforces explicit enemyUids whitelist when prevState/nextState party.members is empty or has no valid non-empty uid', () => {
    const baseRun = createRun(20261228, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      rollStarterAffixes: false,
      ...buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS),
    });
    const enemyUids = new Set(['enemy_only_listed']);
    const unlistedBenchEvents: readonly SimEvent[] = [
      { type: 'status_applied', targetUid: 'bench_ally_unlisted', statusId: 'seal', stacks: 2 },
      { type: 'weakness_applied', targetUid: 'bench_ally_unlisted', stacks: 1, totalWeakness: 1 },
      { type: 'shield_broken', targetUid: 'bench_ally_unlisted' },
      { type: 'unit_fainted', uid: 'lead_ally', side: 'player' },
    ];

    const malformedRosters: ReadonlyArray<{
      readonly label: string;
      readonly members: unknown[];
    }> = [
      { label: 'empty []', members: [] },
      { label: 'sparse [null]', members: [null] },
      { label: 'empty uid string', members: [{ uid: '' }] },
      { label: 'whitespace uid string', members: [{ uid: '   ' }] },
    ];

    for (const tc of malformedRosters) {
      const partialState = {
        ...baseRun,
        party: { ...baseRun.party, members: tc.members as unknown as readonly CreatureInstance[] },
      } as RunState;
      expect(
        didActiveSkillExecute(
          unlistedBenchEvents,
          'lead_ally',
          enemyUids,
          partialState,
          partialState,
        ),
        `${tc.label} party.members must NOT bypass explicit enemyUids whitelist`,
      ).toBe(false);
    }
  });

  it('[860338e7 P2-2] validates real createRun + step() combat turns (seal_stele, seal_ink, corrode_abyss 98->99) and 20-run deterministic reportHash', () => {
    const makeRealBattle = (
      starterSpeciesIds: readonly string[],
      leadOverrides: Partial<CreatureInstance>,
      benchOverrides: Partial<CreatureInstance>,
      enemyOverrides: Partial<CreatureInstance>,
    ): RunState => {
      const run = createRun(20261229, {
        starterParty: starterSpeciesIds.map((speciesId) => ({ speciesId })),
        content: CONTENT_PACK,
        maxFloors: 5,
        rollStarterAffixes: false,
        ...buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS),
      });
      const lead: CreatureInstance = { ...run.party.members[0]!, ...leadOverrides };
      const bench: CreatureInstance = { ...run.party.members[1]!, ...benchOverrides };
      const enemy: CreatureInstance = {
        uid: 'enemy_real_bench_p2_2',
        speciesId: 'seal_stele',
        element: 'earth',
        clan: 'seal',
        row: 'front',
        level: 2,
        hp: 200,
        maxHp: 200,
        shield: 0,
        atk: 80,
        def: 10,
        spd: 99,
        charge: 0,
        maxCharge: 4,
        weakness: 0,
        hostility: 30,
        skillIds: ['seal_pin'],
        affixes: [],
        statuses: [],
        ...enemyOverrides,
      };
      return {
        ...run,
        phase: 'battle',
        relics: [],
        party: { ...run.party, activeIndex: 0, members: [lead, bench] },
        battle: {
          turn: 1,
          encounterId: `enc-real-p2-2-${starterSpeciesIds[0]}`,
          enemies: [enemy],
          enemyIntents: [],
          enemyEnrageStacks: 0,
          enemyShieldBroken: false,
          enemyAdvantageHits: 0,
          skillCooldowns: {},
          pactAttempts: 0,
          maxPactAttempts: 3,
          pactTargetUid: enemy.uid,
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: enemy.hostility,
            chanceBp: 2500,
            breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 1500 },
            bondCondition: null,
            conditionMet: true,
          },
          awaitingAction: 'player',
          isBoss: false,
        },
      };
    };

    // (1) Real step(): seal_stele (seal_rebound) surviving failed switch_active -> didActiveSkillExecute === false; real seal_bulwark -> true
    const steleState = makeRealBattle(
      ['seal_stele', 'corrode_moss'],
      { hp: 80, maxHp: 104, shield: 0, spd: 8, charge: 0 },
      { hp: 1, maxHp: 40, shield: 0, def: 0, spd: 5, charge: 0 },
      { uid: 'enemy_bench_real_stele', skillIds: ['seal_pin'], spd: 99, atk: 80 },
    );
    const steleLead = steleState.party.members[0]!;
    const afterSteleFailSwitch = step(steleState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(
      afterSteleFailSwitch.lastEvents.some(
        (e) => e.type === 'status_applied' && e.statusId === 'seal' && e.stacks === 1,
      ),
    ).toBe(true);
    expect(
      didActiveSkillExecute(
        afterSteleFailSwitch.lastEvents,
        steleLead.uid,
        new Set(['enemy_bench_real_stele']),
        steleState,
        afterSteleFailSwitch,
      ),
      'real step() seal_stele failed switch_active (seal_rebound only) must return false',
    ).toBe(false);
    const afterSteleBulwark = step(
      steleState,
      { type: 'use_skill', skillIndex: steleLead.skillIds.indexOf('seal_bulwark'), targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(
      didActiveSkillExecute(
        afterSteleBulwark.lastEvents,
        steleLead.uid,
        new Set(['enemy_bench_real_stele']),
        steleState,
        afterSteleBulwark,
      ),
      'real step() seal_stele casting seal_bulwark must return true',
    ).toBe(true);

    // (2) Real step(): seal_ink (uni_ink_mist) surviving failed switch_active -> false; real seal_scroll -> true
    const inkState = makeRealBattle(
      ['seal_ink', 'corrode_moss'],
      { hp: 40, maxHp: 90, shield: 0, spd: 10, charge: 1 },
      { hp: 1, maxHp: 40, shield: 0, def: 0, spd: 5, charge: 0 },
      { uid: 'enemy_bench_real_ink', skillIds: ['seal_pin'], spd: 99, atk: 80 },
    );
    const inkLead = inkState.party.members[0]!;
    const afterInkFailSwitch = step(inkState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(
      afterInkFailSwitch.lastEvents.some(
        (e) => e.type === 'heal_resolved' && e.actorUid === inkLead.uid,
      ),
    ).toBe(true);
    expect(
      didActiveSkillExecute(
        afterInkFailSwitch.lastEvents,
        inkLead.uid,
        new Set(['enemy_bench_real_ink']),
        inkState,
        afterInkFailSwitch,
      ),
      'real step() seal_ink failed switch_active (uni_ink_mist only) must return false',
    ).toBe(false);
    const afterInkScroll = step(
      inkState,
      { type: 'use_skill', skillIndex: inkLead.skillIds.indexOf('seal_scroll'), targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(
      didActiveSkillExecute(
        afterInkScroll.lastEvents,
        inkLead.uid,
        new Set(['enemy_bench_real_ink']),
        inkState,
        afterInkScroll,
      ),
      'real step() seal_ink casting seal_scroll must return true',
    ).toBe(true);

    // (3) Real step(): corrode_abyss casting corrode_distill at 98->99 corrode stacks immediately before EOT corrode_seep -> true
    const abyssState = makeRealBattle(
      ['corrode_abyss', 'corrode_moss'],
      {
        hp: 100,
        maxHp: 100,
        shield: 0,
        spd: 16,
        charge: 1,
        skillIds: ['corrode_distill', 'corrode_spore', 'corrode_seep'],
      },
      { hp: 50, maxHp: 50, shield: 0, spd: 5, charge: 0 },
      {
        uid: 'enemy_bench_real_abyss_98',
        speciesId: 'echo_well',
        skillIds: ['echo_lullaby'],
        hp: 500,
        maxHp: 500,
        shield: 50,
        spd: 5,
        atk: 10,
        statuses: [{ id: 'corrode', stacks: 98, duration: 0 }],
      },
    );
    const abyssLead = abyssState.party.members[0]!;
    const afterAbyss98 = step(
      abyssState,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    const seepIdx = afterAbyss98.lastEvents.findIndex(
      (e) => e.type === 'attack_resolved' && e.actorUid === abyssLead.uid && e.skillId === 'corrode_seep',
    );
    expect(seepIdx).toBeGreaterThan(0);
    expect(
      didActiveSkillExecute(
        afterAbyss98.lastEvents,
        abyssLead.uid,
        new Set(['enemy_bench_real_abyss_98']),
        abyssState,
        afterAbyss98,
      ),
      'real step() corrode_abyss 98->99 corrode_distill + corrode_seep must return true',
    ).toBe(true);

    // (3b) [860338e7 G2-R2 P1-2] Real step() failed switch_active at 98 corrode -> EOT corrode_seep 98->99 -> MUST return false!
    const abyssFailedSwitchState = makeRealBattle(
      ['corrode_abyss', 'corrode_moss'],
      {
        hp: 100,
        maxHp: 100,
        shield: 0,
        spd: 5,
        charge: 0,
        skillIds: ['corrode_distill', 'corrode_spore', 'corrode_seep'],
      },
      { hp: 1, maxHp: 40, shield: 0, def: 0, spd: 5, charge: 0 },
      {
        uid: 'enemy_bench_real_switch_98',
        speciesId: 'seal_stele',
        skillIds: ['seal_pin'],
        hp: 500,
        maxHp: 500,
        shield: 50,
        spd: 30,
        atk: 50,
        statuses: [{ id: 'corrode', stacks: 98, duration: 0 }],
      },
    );
    const abyssSwitchLead = abyssFailedSwitchState.party.members[0]!;
    const afterBenchSwitch98 = step(
      abyssFailedSwitchState,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(
      didActiveSkillExecute(
        afterBenchSwitch98.lastEvents,
        abyssSwitchLead.uid,
        new Set(['enemy_bench_real_switch_98']),
        abyssFailedSwitchState,
        afterBenchSwitch98,
      ),
      '[860338e7 G2-R2 P1-2] real step() failed switch_active at 98 corrode must return false',
    ).toBe(false);

    // (3c) [860338e7 G2-R2 P1-1] Real step() with clan status-bonus relics (relic_corrode_censer, relic_seal_shackle, relic_bone_flute) on failed switch_active -> MUST return false!
    const relicCases = [
      {
        relicId: 'relic_corrode_censer',
        party: ['corrode_abyss', 'corrode_moss'] as readonly [string, string],
        skills: ['corrode_distill', 'corrode_spore', 'corrode_seep'],
      },
      {
        relicId: 'relic_seal_shackle',
        party: ['seal_stele', 'corrode_moss'] as readonly [string, string],
        skills: ['seal_pin', 'seal_bulwark', 'seal_rebound'],
      },
      {
        relicId: 'relic_bone_flute',
        party: ['echo_xiao', 'corrode_moss'] as readonly [string, string],
        skills: ['echo_strike', 'echo_lullaby', 'echo_xiao_lull'],
      },
    ];
    for (const rc of relicCases) {
      const baseB = makeRealBattle(
        rc.party,
        { hp: 100, maxHp: 100, shield: 0, spd: 5, charge: 0, skillIds: rc.skills },
        { hp: 1, maxHp: 40, shield: 0, def: 0, spd: 5, charge: 0 },
        {
          uid: `enemy_bench_relic_${rc.relicId}`,
          speciesId: 'seal_stele',
          skillIds: ['seal_pin'],
          hp: 500,
          maxHp: 500,
          shield: 50,
          spd: 30,
          atk: 50,
          statuses: [],
        },
      );
      const relicBattle: RunState = {
        ...baseB,
        relics: [{ id: rc.relicId, active: true, charges: 0, maxCharges: null, triggeredCount: 0 }],
      };
      const rLead = relicBattle.party.members[0]!;
      const rAfter = step(relicBattle, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
      expect(
        didActiveSkillExecute(
          rAfter.lastEvents,
          rLead.uid,
          new Set([`enemy_bench_relic_${rc.relicId}`]),
          relicBattle,
          rAfter,
        ),
        `[860338e7 G2-R2 P1-1] real step() failed switch_active with ${rc.relicId} must return false`,
      ).toBe(false);
    }

    // (3d) [860338e7 G2-R2 P2-1] 2/3-arg didActiveSkillExecute (omitting prevState/nextState) for self-shield/buff active skill + enemy corrode status_damage MUST return true!
    const selfBuffPlusEnemyDot: readonly SimEvent[] = [
      {
        type: 'status_damage',
        targetUid: 'enemy_dot_p2_1',
        statusId: 'corrode',
        damage: 5,
        blockedByShield: 0,
        remainingHp: 195,
        stacks: 1,
      },
    ];
    expect(
      didActiveSkillExecute(selfBuffPlusEnemyDot, 'ally_lead_p2_1'),
      '[860338e7 G2-R2 P2-1] 2-arg didActiveSkillExecute for self-shield/buff + enemy status_damage must return true',
    ).toBe(true);
    expect(
      didActiveSkillExecute(selfBuffPlusEnemyDot, 'ally_lead_p2_1', new Set(['enemy_dot_p2_1'])),
      '[860338e7 G2-R2 P2-1] 3-arg didActiveSkillExecute for self-shield/buff + enemy status_damage must return true',
    ).toBe(true);

    // (4) Deterministic 20-run benchmark reportHash parity across two independent runs
    const run20A = runNoviceFunnelBenchmark({ runs: 20, seedStart: DEFAULT_SEED_START });
    const run20B = runNoviceFunnelBenchmark({ runs: 20, seedStart: DEFAULT_SEED_START });
    expect(run20A.reportHash).toMatch(HEX8_RE);
    expect(run20A.reportHash).toBe(run20B.reportHash);
    expect(run20A).toEqual(run20B);
  });

  it('[82b90c4a P1-1 & P2-1] supports all 24 bonusStatus affixes (0 relics, dedup, MAX_STATUS_BONUS=10 cap) and hardens sparse Array.prototype[0] & MAX_SKILL_SCAN=32', () => {
    const makeAffixBattle = (
      starterSpeciesIds: readonly [string, string],
      leadOverrides: Partial<CreatureInstance>,
      enemyUid: string,
      relics: RunState['relics'] = [],
    ): RunState => {
      const run = createRun(20261230, {
        starterParty: starterSpeciesIds.map((speciesId) => ({ speciesId })),
        content: CONTENT_PACK,
        maxFloors: 5,
        rollStarterAffixes: false,
        ...buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS),
      });
      const lead: CreatureInstance = {
        ...run.party.members[0]!,
        hp: 100,
        maxHp: 100,
        shield: 0,
        spd: 5,
        charge: 0,
        affixes: [],
        statuses: [],
        ...leadOverrides,
      };
      const bench: CreatureInstance = {
        ...run.party.members[1]!,
        hp: 1,
        maxHp: 40,
        shield: 0,
        def: 0,
        spd: 5,
        charge: 0,
        affixes: [],
        statuses: [],
      };
      const enemy: CreatureInstance = {
        uid: enemyUid,
        speciesId: 'seal_stele',
        element: 'earth',
        clan: 'seal',
        row: 'front',
        level: 2,
        hp: 500,
        maxHp: 500,
        shield: 50,
        atk: 50,
        def: 10,
        spd: 30,
        charge: 0,
        maxCharge: 4,
        weakness: 0,
        hostility: 30,
        skillIds: ['seal_pin'],
        affixes: [],
        statuses: [],
      };
      return {
        ...run,
        phase: 'battle',
        relics,
        party: { ...run.party, activeIndex: 0, members: [lead, bench] },
        battle: {
          turn: 1,
          encounterId: `enc-affix-${enemyUid}`,
          enemies: [enemy],
          enemyIntents: [],
          enemyEnrageStacks: 0,
          enemyShieldBroken: false,
          enemyAdvantageHits: 0,
          skillCooldowns: {},
          pactAttempts: 0,
          maxPactAttempts: 3,
          pactTargetUid: enemy.uid,
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: enemy.hostility,
            chanceBp: 2500,
            breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 1500 },
            bondCondition: null,
            conditionMet: true,
          },
          awaitingAction: 'player',
          isBoss: false,
        },
      };
    };

    const statusTemplates = {
      corrode: makeAffixBattle(
        ['corrode_abyss', 'corrode_moss'],
        { skillIds: ['corrode_distill', 'corrode_spore', 'corrode_seep'] },
        'enemy_bench_affix_corrode',
      ),
      seal: makeAffixBattle(
        ['seal_stele', 'corrode_moss'],
        { skillIds: ['seal_pin', 'seal_bulwark', 'seal_rebound'] },
        'enemy_bench_affix_seal',
      ),
      echo: makeAffixBattle(
        ['echo_xiao', 'corrode_moss'],
        { skillIds: ['echo_strike', 'echo_lullaby', 'echo_xiao_lull'] },
        'enemy_bench_affix_echo',
      ),
    } as const;

    const enemyStatusAffixes: Array<{
      readonly affixId: string;
      readonly statusId: 'corrode' | 'seal' | 'echo';
      readonly bonusStacks: number;
    }> = [];
    for (const affix of CONTENT_PACK.affixes) {
      for (const eff of affix.effects ?? []) {
        if (
          eff.hook === 'on_hit' &&
          eff.op.op === 'apply_status' &&
          eff.op.target === 'enemy' &&
          (eff.op.statusId === 'corrode' || eff.op.statusId === 'seal' || eff.op.statusId === 'echo')
        ) {
          enemyStatusAffixes.push({
            affixId: affix.id,
            statusId: eff.op.statusId,
            bonusStacks: eff.op.stacks,
          });
        }
      }
    }
    expect(enemyStatusAffixes).toHaveLength(24);

    // 1. All 24 bonusStatus affixes with 0 relics on real step() failed switch_active -> didActiveSkillExecute === false
    for (const item of enemyStatusAffixes) {
      const tpl = statusTemplates[item.statusId];
      const lead: CreatureInstance = { ...tpl.party.members[0]!, affixes: [item.affixId] };
      const battle: RunState = {
        ...tpl,
        relics: [],
        party: { ...tpl.party, members: [lead, tpl.party.members[1]!] },
      };
      const enemyUid = tpl.battle!.enemies[0]!.uid;
      const after = step(battle, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
      expect(
        after.lastEvents.some(
          (e) =>
            e.type === 'status_applied' &&
            e.targetUid === enemyUid &&
            e.statusId === item.statusId &&
            e.stacks === 1 + item.bonusStacks,
        ),
        `[82b90c4a P1-1] ${item.affixId}: real step() with 0 relics must emit stacks=${1 + item.bonusStacks}`,
      ).toBe(true);
      expect(
        didActiveSkillExecute(after.lastEvents, lead.uid, new Set([enemyUid]), battle, after),
        `[82b90c4a P1-1] ${item.affixId} (${item.statusId}) failed switch_active with 0 relics must return false`,
      ).toBe(false);
    }

    // 2. Duplicate identical affix deduplicates to +1 (stacks=2 false, stacks=3 true)
    const sealTpl = statusTemplates.seal;
    const dupLead: CreatureInstance = {
      ...sealTpl.party.members[0]!,
      affixes: ['affix_carved_vein', 'affix_carved_vein'],
    };
    const dupBattle: RunState = {
      ...sealTpl,
      relics: [],
      party: { ...sealTpl.party, members: [dupLead, sealTpl.party.members[1]!] },
    };
    const benchUid = sealTpl.party.members[1]!.uid;
    const dupAfter = step(dupBattle, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(
      didActiveSkillExecute(
        dupAfter.lastEvents,
        dupLead.uid,
        new Set(['enemy_bench_affix_seal']),
        dupBattle,
        dupAfter,
      ),
      'duplicate affix_carved_vein real step() stacks=2 must return false',
    ).toBe(false);
    expect(
      didActiveSkillExecute(
        [
          { type: 'unit_fainted', uid: benchUid, side: 'player' },
          { type: 'status_applied', targetUid: 'enemy_bench_affix_seal', statusId: 'seal', stacks: 3 },
        ],
        dupLead.uid,
        new Set(['enemy_bench_affix_seal']),
        dupBattle,
        dupAfter,
      ),
      'duplicate affix_carved_vein must deduplicate to max 2; stacks=3 must return true',
    ).toBe(true);

    // 3. MAX_STATUS_BONUS = 10 cap: 4x relic_seal_scepter (+12) + affix_carved_vein (+1) caps bonus at 10 -> max 11
    const cappedLead: CreatureInstance = {
      ...sealTpl.party.members[0]!,
      affixes: ['affix_carved_vein'],
    };
    const cappedBattle: RunState = {
      ...sealTpl,
      relics: [
        { id: 'relic_seal_scepter', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        { id: 'relic_seal_scepter', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        { id: 'relic_seal_scepter', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        { id: 'relic_seal_scepter', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      ],
      party: { ...sealTpl.party, members: [cappedLead, sealTpl.party.members[1]!] },
    };
    const cappedAfter = step(cappedBattle, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(
      didActiveSkillExecute(
        cappedAfter.lastEvents,
        cappedLead.uid,
        new Set(['enemy_bench_affix_seal']),
        cappedBattle,
        cappedAfter,
      ),
      'capped stacks=11 real step() EOT passive must return false',
    ).toBe(false);
    expect(
      didActiveSkillExecute(
        [
          { type: 'unit_fainted', uid: benchUid, side: 'player' },
          { type: 'status_applied', targetUid: 'enemy_bench_affix_seal', statusId: 'seal', stacks: 12 },
        ],
        cappedLead.uid,
        new Set(['enemy_bench_affix_seal']),
        cappedBattle,
        cappedAfter,
      ),
      'stacks=12 exceeds 1+MAX_STATUS_BONUS=11 cap and must return true',
    ).toBe(true);

    // 4. Positive control: affixed seal_stele casting real seal_bulwark -> true
    const affixedBulwarkBattle: RunState = {
      ...sealTpl,
      relics: [],
      party: { ...sealTpl.party, members: [cappedLead, sealTpl.party.members[1]!] },
    };
    const afterBulwark = step(
      affixedBulwarkBattle,
      { type: 'use_skill', skillIndex: cappedLead.skillIds.indexOf('seal_bulwark'), targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(
      didActiveSkillExecute(
        afterBulwark.lastEvents,
        cappedLead.uid,
        new Set(['enemy_bench_affix_seal']),
        affixedBulwarkBattle,
        afterBulwark,
      ),
      'affixed seal_stele casting real seal_bulwark must return true',
    ).toBe(true);

    // 5. [82b90c4a P2-1] Sparse Array.prototype[0] pollution immunity & MAX_SKILL_SCAN=32 bound
    const cleanLead = sealTpl.party.members[0]!;
    const sparseRelicBattle: RunState = {
      ...sealTpl,
      relics: new Array(1) as unknown as RunState['relics'],
    };
    Object.defineProperty(Array.prototype, '0', {
      value: { id: 'relic_seal_shackle', active: true },
      configurable: true,
      writable: true,
    });
    try {
      expect(
        didActiveSkillExecute(
          [
            { type: 'unit_fainted', uid: benchUid, side: 'player' },
            { type: 'status_applied', targetUid: 'enemy_bench_affix_seal', statusId: 'seal', stacks: 2 },
          ],
          cleanLead.uid,
          new Set(['enemy_bench_affix_seal']),
          sparseRelicBattle,
          sparseRelicBattle,
        ),
        '[82b90c4a P2-1] sparse relics must ignore Array.prototype[0] pollution',
      ).toBe(true);
    } finally {
      delete (Array.prototype as unknown as Record<string, unknown>)['0'];
    }

    const sparseAffixLead: CreatureInstance = {
      ...cleanLead,
      affixes: new Array(1) as unknown as readonly string[],
    };
    const sparseAffixBattle: RunState = {
      ...sealTpl,
      party: { ...sealTpl.party, members: [sparseAffixLead, sealTpl.party.members[1]!] },
    };
    Object.defineProperty(Array.prototype, '0', {
      value: 'affix_carved_vein',
      configurable: true,
      writable: true,
    });
    try {
      expect(
        didActiveSkillExecute(
          [
            { type: 'unit_fainted', uid: benchUid, side: 'player' },
            { type: 'status_applied', targetUid: 'enemy_bench_affix_seal', statusId: 'seal', stacks: 2 },
          ],
          sparseAffixLead.uid,
          new Set(['enemy_bench_affix_seal']),
          sparseAffixBattle,
          sparseAffixBattle,
        ),
        '[82b90c4a P2-1] sparse affixes must ignore Array.prototype[0] pollution',
      ).toBe(true);
    } finally {
      delete (Array.prototype as unknown as Record<string, unknown>)['0'];
    }

    const sparseSkillLead: CreatureInstance = {
      ...cleanLead,
      skillIds: new Array(1) as unknown as readonly string[],
    };
    const sparseSkillBattle: RunState = {
      ...sealTpl,
      party: { ...sealTpl.party, members: [sparseSkillLead, sealTpl.party.members[1]!] },
    };
    Object.defineProperty(Array.prototype, '0', {
      value: 'seal_rebound',
      configurable: true,
      writable: true,
    });
    try {
      expect(
        didActiveSkillExecute(
          [
            { type: 'unit_fainted', uid: benchUid, side: 'player' },
            { type: 'status_applied', targetUid: 'enemy_bench_affix_seal', statusId: 'seal', stacks: 1 },
          ],
          sparseSkillLead.uid,
          new Set(['enemy_bench_affix_seal']),
          sparseSkillBattle,
          sparseSkillBattle,
        ),
        '[82b90c4a P2-1] sparse skillIds must ignore Array.prototype[0] pollution',
      ).toBe(true);
    } finally {
      delete (Array.prototype as unknown as Record<string, unknown>)['0'];
    }

    const oversizedSkills: string[] = new Array(40).fill('seal_pin');
    oversizedSkills[35] = 'seal_rebound';
    const boundedSkillLead: CreatureInstance = { ...cleanLead, skillIds: oversizedSkills };
    const boundedSkillBattle: RunState = {
      ...sealTpl,
      party: { ...sealTpl.party, members: [boundedSkillLead, sealTpl.party.members[1]!] },
    };
    expect(
      didActiveSkillExecute(
        [
          { type: 'unit_fainted', uid: benchUid, side: 'player' },
          { type: 'status_applied', targetUid: 'enemy_bench_affix_seal', statusId: 'seal', stacks: 1 },
        ],
        boundedSkillLead.uid,
        new Set(['enemy_bench_affix_seal']),
        boundedSkillBattle,
        boundedSkillBattle,
      ),
      '[82b90c4a P2-1] skillId at index 35 beyond MAX_SKILL_SCAN=32 must not match unitHasSkillId',
    ).toBe(true);
  });

  it('[6c06064c P1-1] respects battle.triggeredOnceKeys across turns for effectIdx=0 (affix_carved_vein) and effectIdx=1 guard (affix_ancient_bulwark) affixes on real step()', () => {
    const cases: ReadonlyArray<{
      readonly label: string;
      readonly affixId: string;
      readonly expectedEffectIdx: 0 | 1;
    }> = [
      { label: 'effectIdx=0 affix_carved_vein', affixId: 'affix_carved_vein', expectedEffectIdx: 0 },
      { label: 'effectIdx=1 guard affix_ancient_bulwark', affixId: 'affix_ancient_bulwark', expectedEffectIdx: 1 },
    ];

    for (const tc of cases) {
      const run = createRun(20261210, {
        starterParty: [{ speciesId: 'seal_stele', affixes: [tc.affixId] }],
        content: CONTENT_PACK,
        maxFloors: 5,
        rollStarterAffixes: false,
        ...buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS),
      });
      const baseLead = run.party.members[0]!;
      const bulwarkIdx = baseLead.skillIds.indexOf('seal_bulwark');
      expect(bulwarkIdx, `${tc.label}: seal_bulwark present`).toBeGreaterThanOrEqual(0);
      expect(baseLead.skillIds, `${tc.label}: seal_rebound present`).toContain('seal_rebound');

      const leadT1: CreatureInstance = {
        ...baseLead,
        hp: 31,
        maxHp: 60,
        shield: 0,
        def: 10,
        spd: 20,
        charge: baseLead.maxCharge,
        affixes: [tc.affixId],
        statuses: [],
      };
      const enemyT1: CreatureInstance = {
        uid: `enemy_bench_smudge_${tc.affixId}`,
        speciesId: 'corrode_smudge_foe',
        element: 'fire',
        clan: 'corrode',
        row: 'front',
        level: 1,
        hp: 500,
        maxHp: 500,
        shield: 0,
        atk: 12,
        def: 10,
        spd: 10,
        charge: 0,
        maxCharge: 4,
        weakness: 0,
        hostility: 100,
        skillIds: ['corrode_smudge'],
        affixes: [],
        statuses: [],
      };
      const battleT1: RunState = {
        ...run,
        phase: 'battle',
        relics: [],
        party: { ...run.party, activeIndex: 0, members: [leadT1] },
        battle: {
          turn: 1,
          encounterId: `enc-6c06064c-${tc.affixId}`,
          enemies: [enemyT1],
          enemyIntents: [],
          enemyEnrageStacks: 0,
          enemyShieldBroken: false,
          enemyAdvantageHits: 0,
          skillCooldowns: {},
          pactAttempts: 0,
          maxPactAttempts: 3,
          pactTargetUid: enemyT1.uid,
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: enemyT1.hostility,
            chanceBp: 500,
            breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 5000 },
            bondCondition: null,
            conditionMet: true,
          },
          awaitingAction: 'player',
          isBoss: false,
          triggeredOnceKeys: [],
        },
      };

      const enemyUids = new Set([enemyT1.uid]);

      // T1: failed attempt_pact -> EOT seal_rebound emits stacks=2 & consumes onceKey -> didActiveSkillExecute === false
      const afterT1 = step(battleT1, { type: 'attempt_pact', targetIndex: 0 }, CONTENT_PACK);
      expect(afterT1.phase, `${tc.label}: T1 stays in battle`).toBe('battle');
      expect(
        afterT1.lastEvents.some((e) => e.type === 'pact_resolved' && e.succeeded === false),
        `${tc.label}: T1 attempt_pact failed`,
      ).toBe(true);
      expect(
        afterT1.lastEvents.some(
          (e) =>
            e.type === 'status_applied' &&
            e.targetUid === enemyT1.uid &&
            e.statusId === 'seal' &&
            e.stacks === 2,
        ),
        `${tc.label}: T1 EOT seal_rebound applied 2 seal stacks`,
      ).toBe(true);
      const expectedOnceKey = `${leadT1.uid}:affix:${tc.affixId}:${tc.expectedEffectIdx}`;
      expect(
        afterT1.battle?.triggeredOnceKeys,
        `${tc.label}: T1 consumed ${expectedOnceKey}`,
      ).toContain(expectedOnceKey);
      expect(
        didActiveSkillExecute(afterT1.lastEvents, leadT1.uid, enemyUids, battleT1, afterT1),
        `[6c06064c P1-1] ${tc.label}: T1 failed attempt_pact + seal_rebound must return false`,
      ).toBe(false);

      // T2: seal_bulwark (+2 seal, affix already consumed) + 2-hit piercing corrode_smudge KO -> gameover -> true
      const afterT2 = step(
        afterT1,
        { type: 'use_skill', skillIndex: bulwarkIdx, targetIndex: 0 },
        CONTENT_PACK,
      );
      expect(afterT2.phase, `${tc.label}: T2 gameover`).toBe('gameover');
      expect(afterT2.battle, `${tc.label}: T2 battle null`).toBeNull();
      expect(
        afterT2.lastEvents.some(
          (e) =>
            e.type === 'status_applied' &&
            e.targetUid === enemyT1.uid &&
            e.statusId === 'seal' &&
            e.stacks === 2,
        ),
        `${tc.label}: T2 seal_bulwark applied 2 seal stacks`,
      ).toBe(true);
      const t2SmudgeHits = afterT2.lastEvents.filter(
        (e) =>
          e.type === 'attack_resolved' &&
          e.actorUid === enemyT1.uid &&
          e.targetUid === leadT1.uid &&
          e.skillId === 'corrode_smudge' &&
          e.damage > 0 &&
          e.blockedByShield === 0,
      );
      expect(t2SmudgeHits.length, `${tc.label}: T2 2-hit piercing corrode_smudge dealt 2 HP hits`).toBe(2);
      expect(
        didActiveSkillExecute(afterT2.lastEvents, leadT1.uid, enemyUids, afterT1, afterT2),
        `[6c06064c P1-1] ${tc.label}: T2 seal_bulwark KO into gameover MUST return true`,
      ).toBe(true);
    }

    // Verify effectIdx=1 consumption vs wrong effectIdx=:0 for affix_ancient_bulwark (seal), affix_salt_crust (corrode), affix_crisp_chime (echo)
    const guardTriplet: ReadonlyArray<{
      readonly speciesId: string;
      readonly affixId: string;
      readonly statusId: 'corrode' | 'seal' | 'echo';
      readonly eventsForStacks2: (benchUid: string, enemyUid: string, leadUid: string) => readonly SimEvent[];
    }> = [
      {
        speciesId: 'corrode_abyss',
        affixId: 'affix_salt_crust',
        statusId: 'corrode',
        eventsForStacks2: (benchUid, enemyUid, leadUid) => [
          { type: 'unit_fainted', uid: benchUid, side: 'player' },
          { type: 'status_applied', targetUid: enemyUid, statusId: 'corrode', stacks: 2 },
          {
            type: 'attack_resolved',
            actorUid: leadUid,
            targetUid: enemyUid,
            skillId: 'corrode_seep',
            damage: 4,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
        ],
      },
      {
        speciesId: 'seal_stele',
        affixId: 'affix_ancient_bulwark',
        statusId: 'seal',
        eventsForStacks2: (benchUid, enemyUid) => [
          { type: 'unit_fainted', uid: benchUid, side: 'player' },
          { type: 'status_applied', targetUid: enemyUid, statusId: 'seal', stacks: 2 },
        ],
      },
      {
        speciesId: 'echo_xiao',
        affixId: 'affix_crisp_chime',
        statusId: 'echo',
        eventsForStacks2: (benchUid, enemyUid) => [
          { type: 'unit_fainted', uid: benchUid, side: 'player' },
          { type: 'status_applied', targetUid: enemyUid, statusId: 'echo', stacks: 2 },
        ],
      },
    ];
    for (const gt of guardTriplet) {
      const gtRun = createRun(20261213, {
        starterParty: [{ speciesId: gt.speciesId, affixes: [gt.affixId] }, { speciesId: 'corrode_moss' }],
        content: CONTENT_PACK,
        maxFloors: 5,
        rollStarterAffixes: false,
        ...buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS),
      });
      const gtLead: CreatureInstance = { ...gtRun.party.members[0]!, affixes: [gt.affixId], statuses: [] };
      const gtBench: CreatureInstance = { ...gtRun.party.members[1]! };
      const gtEnemy: CreatureInstance = {
        uid: `enemy_bench_guard_${gt.affixId}`,
        speciesId: 'seal_stele',
        element: 'earth',
        clan: 'seal',
        row: 'front',
        level: 1,
        hp: 500,
        maxHp: 500,
        shield: 0,
        atk: 12,
        def: 10,
        spd: 10,
        charge: 0,
        maxCharge: 4,
        weakness: 0,
        hostility: 30,
        skillIds: ['seal_pin'],
        affixes: [],
        statuses: [],
      };
      const gtConsumedState: RunState = {
        ...gtRun,
        phase: 'battle',
        relics: [],
        party: { ...gtRun.party, activeIndex: 0, members: [gtLead, gtBench] },
        battle: {
          turn: 2,
          encounterId: `enc-bench-guard-${gt.affixId}`,
          enemies: [gtEnemy],
          enemyIntents: [],
          enemyEnrageStacks: 0,
          enemyShieldBroken: false,
          enemyAdvantageHits: 0,
          skillCooldowns: {},
          pactAttempts: 0,
          maxPactAttempts: 3,
          pactTargetUid: gtEnemy.uid,
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: 30,
            chanceBp: 2500,
            breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 1500 },
            bondCondition: null,
            conditionMet: true,
          },
          awaitingAction: 'player',
          isBoss: false,
          triggeredOnceKeys: [`${gtLead.uid}:affix:${gt.affixId}:1`],
        },
      };
      const gtWrongIdxState: RunState = {
        ...gtConsumedState,
        battle: { ...gtConsumedState.battle!, triggeredOnceKeys: [`${gtLead.uid}:affix:${gt.affixId}:0`] },
      };
      const evs = gt.eventsForStacks2(gtBench.uid, gtEnemy.uid, gtLead.uid);
      const gtEnemyUids = new Set([gtEnemy.uid]);
      expect(
        didActiveSkillExecute(evs, gtLead.uid, gtEnemyUids, gtConsumedState, gtConsumedState),
        `[6c06064c P1-1] bench consumed ${gt.affixId}:1 drops maxExpected to 1 -> stacks=2 returns true`,
      ).toBe(true);
      expect(
        didActiveSkillExecute(evs, gtLead.uid, gtEnemyUids, gtWrongIdxState, gtWrongIdxState),
        `[6c06064c P1-1] bench wrong index ${gt.affixId}:0 keeps maxExpected at 2 -> passive stacks=2 returns false`,
      ).toBe(false);
    }
  });

  it('[6c06064c P1-1] hardens bench triggeredOnceKeys against huge sparse arrays (1e7), Array.prototype[0] pollution, Object.create prototype inheritance, and 2/3-arg calls', () => {
    const run = createRun(20261212, {
      starterParty: [{ speciesId: 'seal_stele', affixes: ['affix_carved_vein'] }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      rollStarterAffixes: false,
      ...buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS),
    });
    const lead: CreatureInstance = {
      ...run.party.members[0]!,
      hp: 100,
      maxHp: 100,
      shield: 0,
      spd: 5,
      charge: 0,
      affixes: ['affix_carved_vein'],
      statuses: [],
    };
    const bench: CreatureInstance = {
      ...run.party.members[1]!,
      hp: 1,
      maxHp: 40,
      shield: 0,
      def: 0,
      spd: 5,
      charge: 0,
      affixes: [],
      statuses: [],
    };
    const enemy: CreatureInstance = {
      uid: 'enemy_bench_sparse_once',
      speciesId: 'seal_stele',
      element: 'earth',
      clan: 'seal',
      row: 'front',
      level: 2,
      hp: 500,
      maxHp: 500,
      shield: 50,
      atk: 50,
      def: 10,
      spd: 30,
      charge: 0,
      maxCharge: 4,
      weakness: 0,
      hostility: 30,
      skillIds: ['seal_pin'],
      affixes: [],
      statuses: [],
    };
    const baseBattle: RunState = {
      ...run,
      phase: 'battle',
      relics: [],
      party: { ...run.party, activeIndex: 0, members: [lead, bench] },
      battle: {
        turn: 1,
        encounterId: 'enc-6c06064c-sparse',
        enemies: [enemy],
        enemyIntents: [],
        enemyEnrageStacks: 0,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        skillCooldowns: {},
        pactAttempts: 0,
        maxPactAttempts: 3,
        pactTargetUid: enemy.uid,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 30,
          chanceBp: 2500,
          breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 1500 },
          bondCondition: null,
          conditionMet: true,
        },
        awaitingAction: 'player',
        isBoss: false,
      },
    };
    const afterRealSwitchFail = step(baseBattle, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(
      afterRealSwitchFail.lastEvents.some(
        (e) => e.type === 'status_applied' && e.targetUid === enemy.uid && e.statusId === 'seal' && e.stacks === 2,
      ),
    ).toBe(true);
    const enemyUids = new Set([enemy.uid]);
    const pollutedKey = `${lead.uid}:affix:affix_carved_vein:0`;

    // (a) Huge sparse array (1e7) + Array.prototype[0] pollution
    const sparsePrev: RunState = {
      ...baseBattle,
      battle: {
        ...baseBattle.battle!,
        triggeredOnceKeys: new Array(1e7) as unknown as readonly string[],
      },
    };
    Object.defineProperty(Array.prototype, '0', {
      value: pollutedKey,
      configurable: true,
      writable: true,
    });
    try {
      expect(
        didActiveSkillExecute(afterRealSwitchFail.lastEvents, lead.uid, enemyUids, sparsePrev, afterRealSwitchFail),
        '[6c06064c P1-1] huge sparse triggeredOnceKeys with Array.prototype[0] must not crash or skip affix',
      ).toBe(false);
    } finally {
      delete (Array.prototype as unknown as Record<string, unknown>)['0'];
    }

    // (b) Prototype-inherited battle.triggeredOnceKeys via Object.create({ triggeredOnceKeys: [...] })
    const protoBattle = Object.assign(
      Object.create({ triggeredOnceKeys: [pollutedKey] }),
      baseBattle.battle!,
    ) as NonNullable<RunState['battle']>;
    delete (protoBattle as { triggeredOnceKeys?: readonly string[] }).triggeredOnceKeys;
    const protoPrev: RunState = { ...baseBattle, battle: protoBattle };
    expect(
      didActiveSkillExecute(afterRealSwitchFail.lastEvents, lead.uid, enemyUids, protoPrev, afterRealSwitchFail),
      '[6c06064c P1-1] Object.create({ triggeredOnceKeys }) must not skip affix',
    ).toBe(false);

    // (c) Direct Object.prototype.triggeredOnceKeys pollution on plain battle without own triggeredOnceKeys
    const plainBattleWithoutOwn = { ...baseBattle.battle! };
    delete (plainBattleWithoutOwn as { triggeredOnceKeys?: readonly string[] }).triggeredOnceKeys;
    const plainPrev: RunState = { ...baseBattle, battle: plainBattleWithoutOwn };
    Object.defineProperty(Object.prototype, 'triggeredOnceKeys', {
      value: [pollutedKey],
      configurable: true,
      writable: true,
    });
    try {
      expect(
        didActiveSkillExecute(afterRealSwitchFail.lastEvents, lead.uid, enemyUids, plainPrev, afterRealSwitchFail),
        '[6c06064c P1-1] Object.prototype.triggeredOnceKeys must not skip affix',
      ).toBe(false);
    } finally {
      delete (Object.prototype as unknown as Record<string, unknown>)['triggeredOnceKeys'];
    }

    // (d) 2-arg and 3-arg calls plus null prevState/battle remain safe
    expect(
      didActiveSkillExecute(
        [{ type: 'status_applied', targetUid: enemy.uid, statusId: 'seal', stacks: 2 }],
        lead.uid,
      ),
    ).toBe(true);
    expect(
      didActiveSkillExecute(
        [{ type: 'status_applied', targetUid: enemy.uid, statusId: 'seal', stacks: 2 }],
        lead.uid,
        enemyUids,
      ),
    ).toBe(true);
    expect(
      didActiveSkillExecute(
        [{ type: 'status_applied', targetUid: enemy.uid, statusId: 'seal', stacks: 2 }],
        lead.uid,
        enemyUids,
        { ...baseBattle, battle: null },
        afterRealSwitchFail,
      ),
      'null prevState.battle must not throw and still treats unconsumed affix_carved_vein stacks=2 as passive',
    ).toBe(false);
    expect(
      didActiveSkillExecute(
        [{ type: 'status_applied', targetUid: enemy.uid, statusId: 'seal', stacks: 3 }],
        lead.uid,
        enemyUids,
        { ...baseBattle, battle: null },
        afterRealSwitchFail,
      ),
      'null prevState.battle must not throw and credits active stacks=3',
    ).toBe(true);
  });
});
