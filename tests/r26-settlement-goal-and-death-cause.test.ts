import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { SANCTUARY_UNLOCK_RULES, findForbiddenTerm } from '../src/data/index';
import { createDefaultMetaProgress, type MetaProgress } from '../src/save/progression';
import { resolveNextSettlementUnlockGoal } from '../src/save/unlockGoals';
import {
  createRun,
  type BattleState,
  type CodexSnapshot,
  type ContentPack,
  type CreatureInstance,
  type RunState,
  type SpeciesDef,
  type UnlockRuleDef,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

function makeCodexWithSpecies(
  speciesIds: readonly string[],
  totalSpeciesCount: number = CONTENT_PACK.species.length,
): CodexSnapshot {
  const entries: Record<
    string,
    {
      readonly speciesId: string;
      readonly seenCount: number;
      readonly pactedCount: number;
      readonly discoveredAffixes: readonly string[];
    }
  > = {};
  for (const id of speciesIds) {
    entries[id] = {
      speciesId: id,
      seenCount: 1,
      pactedCount: 1,
      discoveredAffixes: [],
    };
  }
  const pactedSpeciesCount = Object.keys(entries).length;
  return {
    entries,
    pactedSpeciesCount,
    totalSpeciesCount,
    globalBonusBp:
      totalSpeciesCount > 0
        ? Math.min(1000, Math.floor((pactedSpeciesCount * 1000) / totalSpeciesCount))
        : 0,
  };
}

function makeBattleEnemy(
  speciesId: string,
  overrides?: Partial<CreatureInstance>,
): CreatureInstance {
  const sp = CONTENT_PACK.species.find((s) => s.id === speciesId);
  return {
    uid: `foe_${speciesId}_${overrides?.row ?? 'front'}`,
    speciesId,
    element: sp?.element ?? 'water',
    clan: sp?.clan ?? 'corrode',
    row: overrides?.row ?? 'front',
    level: 1,
    hp: overrides?.hp ?? 40,
    maxHp: overrides?.maxHp ?? 40,
    shield: overrides?.shield ?? 0,
    atk: 12,
    def: 8,
    spd: 10,
    charge: 0,
    maxCharge: 3,
    weakness: 0,
    hostility: 10,
    affixes: [],
    skillIds: sp?.skillIds ?? ['basic_strike'],
    statuses: [],
    ...overrides,
  };
}

function makeExpanded60Pack(): ContentPack {
  const baseTemplate = CONTENT_PACK.species[0]!;
  const extraSpecies: SpeciesDef[] = [];
  const clans = ['corrode', 'seal', 'echo', 'ember'] as const;
  const elements = ['water', 'earth', 'metal', 'fire', 'wood'] as const;
  for (let i = CONTENT_PACK.species.length; i < 60; i += 1) {
    extraSpecies.push({
      ...baseTemplate,
      id: `batch6a_species_${i + 1}`,
      name: `增补夜兽${i + 1}`,
      clan: clans[i % clans.length]!,
      element: elements[i % elements.length]!,
    });
  }
  return {
    ...CONTENT_PACK,
    species: [...CONTENT_PACK.species, ...extraSpecies],
  };
}

describe('R26 Settlement Actionable Unlock-Goal Countdown (src/save/unlockGoals.ts + liveAdapter)', () => {
  it('surfaces exact 碑印兽 next-unlock countdown on Run-1 defeat (3 bound), invariant across 48/60/72+ species packs and dynamic rule thresholds', () => {
    const steleRule = SANCTUARY_UNLOCK_RULES.find((r) => r.id === 'starter_seal_stele');
    if (!steleRule || steleRule.condition.kind !== 'codex_bound_count') {
      throw new Error('Expected codex_bound_count rule: starter_seal_stele');
    }
    const expectedRemaining = steleRule.condition.count - 3;
    const expectedLabel = `距解锁新首发「碑印兽」还差 ${expectedRemaining} 种入谱`;

    const packs: readonly ContentPack[] = [CONTENT_PACK, makeExpanded60Pack()];
    for (const pack of packs) {
      const run = createRun(20261130, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        maxFloors: 5,
        content: pack,
      });

      const goal = resolveNextSettlementUnlockGoal(run.codex, pack, null);
      expect(goal).toEqual({
        kind: 'starter_species',
        id: 'starter_seal_stele',
        title: '碑印兽',
        remaining: expectedRemaining,
        label: expectedLabel,
      });
      expect(findForbiddenTerm(goal!.label)).toBeNull();

      const defeatedRun: RunState = {
        ...run,
        phase: 'gameover',
        stats: {
          ...run.stats,
          maxFloorReached: 2,
          deathFloor: 2,
          deathCause: 'corrode_abyss',
        },
      };
      const vm = projectRunStateToViewModel(defeatedRun, { content: pack });
      expect(vm.settlement?.nextMilestoneLabel).toContain(expectedLabel);
      expect(vm.settlement?.nextMilestoneLabel).toContain('再结契 1 种新夜兽');
      expect(vm.settlement?.carryoverBullets).toHaveLength(3);
      expect(vm.settlement?.carryoverBullets?.[2]).toContain(expectedLabel);
      expect(vm.settlement?.codexTotalSpecies).toBe(pack.species.length);
    }
  });

  it('surfaces 夜巡竹灯 (remaining=1) starting relic unlock countdown at (lanternTarget - 1) bound species and ignores in-run shrine loot in meta.unlockedRelicIds', () => {
    const lanternRule = SANCTUARY_UNLOCK_RULES.find((r) => r.id === 'relic_start_night_lantern');
    if (!lanternRule || lanternRule.condition.kind !== 'codex_bound_count') {
      throw new Error('Expected codex_bound_count rule: relic_start_night_lantern');
    }
    const lanternTarget = lanternRule.condition.count;
    // Build a (lanternTarget - 1)-species codex containing all 3 default starters with no locked clan at 2/3
    const preLanternSpecies =
      lanternTarget - 1 === 4
        ? ['echo_eave', 'corrode_moss', 'ember_candle', 'seal_stele']
        : ['echo_eave', 'corrode_moss', 'ember_candle', 'echo_bamboo', 'echo_string'];
    expect(preLanternSpecies).toHaveLength(lanternTarget - 1);
    const codexBeforeLantern = makeCodexWithSpecies(preLanternSpecies);
    // Full MetaProgress where player collected relic_night_lantern from a floor shrine during a run,
    // yet has NOT unlocked it as a starting relic yet (unlockedStartingRelicIds: []).
    const metaWithShrineLoot: MetaProgress = {
      ...createDefaultMetaProgress(CONTENT_PACK),
      codex: codexBeforeLantern,
      unlockedRelicIds: ['relic_night_lantern'],
      unlockedStartingRelicIds: [],
      bestFloor: 2,
      runsCompleted: 0,
      runsAttempted: 1,
    };

    const goal = resolveNextSettlementUnlockGoal(codexBeforeLantern, CONTENT_PACK, metaWithShrineLoot);
    expect(goal).toEqual({
      kind: 'starting_relic',
      id: 'relic_start_night_lantern',
      title: '夜巡竹灯',
      remaining: 1,
      label: '距解锁开局遗物「夜巡竹灯」还差 1 种入谱',
    });
    expect(findForbiddenTerm(goal!.label)).toBeNull();

    const run = createRun(20261131, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
      codex: codexBeforeLantern,
    });
    const vm = projectRunStateToViewModel(
      { ...run, phase: 'gameover', stats: { ...run.stats, deathCause: 'party_defeated' } },
      { content: CONTENT_PACK },
    );
    expect(vm.settlement?.nextMilestoneLabel).toContain('距解锁开局遗物「夜巡竹灯」还差 1 种入谱');
    expect(vm.settlement?.carryoverBullets?.[2]).toContain(
      '距解锁开局遗物「夜巡竹灯」还差 1 种入谱',
    );
  });

  it('formats clan codex, reach_floor, and runs_completed rules and obeys deterministic tie-breaking across rule permutations', () => {
    // 6 bound (echo=3 unlocks echo_well, total=6 unlocks seal_stele & night_lantern, corrode=1 -> 2 left for corrode_rust)
    const codex6 = makeCodexWithSpecies([
      'echo_eave',
      'corrode_moss',
      'ember_candle',
      'echo_bamboo',
      'echo_string',
      'seal_stele',
    ]);
    const clanGoal = resolveNextSettlementUnlockGoal(codex6, CONTENT_PACK, null);
    expect(clanGoal).toEqual({
      kind: 'starter_species',
      id: 'starter_corrode_rust',
      title: '锈蚀兽',
      remaining: 2,
      label: '距解锁新首发「锈蚀兽」还差 2 种蚀渊族入谱',
    });

    // Tie-break: equal remaining=1 -> starter_species beats starting_relic regardless of input order
    const tieRules: readonly UnlockRuleDef[] = [
      {
        id: 'relic_tie',
        order: 5,
        reward: { kind: 'starting_relic', relicId: 'relic_night_lantern' },
        condition: { kind: 'codex_bound_count', count: 4 },
        title: '夜巡竹灯',
        conditionLabel: '入谱 4 种',
      },
      {
        id: 'starter_tie',
        order: 15,
        reward: { kind: 'starter_species', speciesId: 'seal_stele' },
        condition: { kind: 'codex_bound_count', count: 4 },
        title: '碑印兽',
        conditionLabel: '入谱 4 种',
      },
      {
        id: 'floor_rule',
        order: 1,
        reward: { kind: 'starting_relic', relicId: 'relic_bronze_ruler' },
        condition: { kind: 'reach_floor', floor: 3 },
        title: '青铜镇尺',
        conditionLabel: '到达第 3 层',
      },
    ];
    const codex3 = makeCodexWithSpecies(['echo_eave', 'corrode_moss', 'ember_candle']);
    const packForward: ContentPack = { ...CONTENT_PACK, unlockRules: tieRules };
    const packReversed: ContentPack = { ...CONTENT_PACK, unlockRules: [...tieRules].reverse() };

    const gForward = resolveNextSettlementUnlockGoal(codex3, packForward, { bestFloor: 2 });
    const gReversed = resolveNextSettlementUnlockGoal(codex3, packReversed, { bestFloor: 2 });
    expect(gForward).toEqual(gReversed);
    expect(gForward?.id).toBe('starter_tie');
    expect(gForward?.kind).toBe('starter_species');

    // When only reach_floor rule remains locked, formats crisp floor label
    const floorOnlyPack: ContentPack = {
      ...CONTENT_PACK,
      unlockRules: [
        {
          id: 'floor_relic',
          order: 10,
          reward: { kind: 'starting_relic', relicId: 'relic_bronze_ruler' },
          condition: { kind: 'reach_floor', floor: 4 },
          title: '青铜镇尺',
          conditionLabel: '到达第 4 层',
        },
      ],
    };
    const floorGoal = resolveNextSettlementUnlockGoal(codex3, floorOnlyPack, { bestFloor: 2 });
    expect(floorGoal).toEqual({
      kind: 'starting_relic',
      id: 'floor_relic',
      title: '青铜镇尺',
      remaining: 2,
      label: '距解锁开局遗物「青铜镇尺」还需到达第 4 层',
    });
    expect(findForbiddenTerm(floorGoal!.label)).toBeNull();
  });

  it('returns null cleanly when all unlock rules are satisfied or unlockRules is empty, and Settlement falls back cleanly', () => {
    const allSpeciesIds = CONTENT_PACK.species.map((s) => s.id);
    const fullCodex = makeCodexWithSpecies(allSpeciesIds);

    expect(
      resolveNextSettlementUnlockGoal(fullCodex, CONTENT_PACK, {
        bestFloor: 5,
        runsCompleted: 1,
      }),
    ).toBeNull();

    const emptyRulesPack: ContentPack = { ...CONTENT_PACK, unlockRules: [] };
    expect(resolveNextSettlementUnlockGoal(fullCodex, emptyRulesPack, null)).toBeNull();

    const run = createRun(20261132, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
      codex: fullCodex,
    });
    const victoryVm = projectRunStateToViewModel(
      { ...run, phase: 'victory', floor: 5, stats: { ...run.stats, maxFloorReached: 5 } },
      { content: CONTENT_PACK },
    );
    expect(victoryVm.settlement?.nextMilestoneLabel).toContain('全谱满阶共鸣 +10%');
    expect(victoryVm.settlement?.carryoverBullets).toHaveLength(3);
    expect(victoryVm.settlement?.carryoverBullets?.[2]).toContain('已解锁');
  });

  it('guards null/undefined/malformed codex, meta, and pack rules without throwing or producing NaN', () => {
    expect(() => resolveNextSettlementUnlockGoal(null, CONTENT_PACK, null)).not.toThrow();
    expect(() => resolveNextSettlementUnlockGoal(undefined, undefined, undefined)).not.toThrow();

    const hostileCodex = {
      entries: {
        __proto__: { pactedCount: 99 },
        constructor: { pactedCount: 99 },
        echo_eave: { pactedCount: Number.NaN },
        corrode_moss: { pactedCount: -5 },
        ember_candle: { pactedCount: Number.POSITIVE_INFINITY },
        nonexistent_species: { pactedCount: 5 },
      },
      pactedSpeciesCount: Number.NaN,
      totalSpeciesCount: Number.NaN,
      globalBonusBp: Number.NaN,
    } as unknown as CodexSnapshot;

    const hostileMeta = {
      bestFloor: Number.NaN,
      runsCompleted: -10,
      unlockedStarterIds: 'not-an-array',
      unlockedStartingRelicIds: [null, 42, '__proto__'],
    } as unknown as MetaProgress;

    const goal = resolveNextSettlementUnlockGoal(hostileCodex, CONTENT_PACK, hostileMeta);
    expect(goal).not.toBeNull();
    expect(Number.isSafeInteger(goal!.remaining)).toBe(true);
    // With 0 valid bound species (all hostile entries rejected), clan_bound_count(corrode)=3 is closest (3 < 5)
    expect(goal!.id).toBe('starter_corrode_rust');
    expect(goal!.remaining).toBe(3);
    expect(goal!.label).toBe('距解锁新首发「锈蚀兽」还差 3 种蚀渊族入谱');
    expect(goal!.label).not.toContain('NaN');
    expect(goal!.label).not.toContain('Infinity');

    const malformedPack = {
      ...CONTENT_PACK,
      unlockRules: [
        null,
        {
          id: 'bad_nan_count',
          order: Number.NaN,
          reward: { kind: 'starter_species', speciesId: 'seal_stele' },
          condition: { kind: 'codex_bound_count', count: Number.NaN },
          title: '碑印兽',
          conditionLabel: '损坏测试',
        },
        {
          id: 'bad_target',
          order: 1,
          reward: { kind: 'starter_species', speciesId: 'ghost_nonexistent' },
          condition: { kind: 'codex_bound_count', count: 1 },
          title: '无效兽',
          conditionLabel: '无效目标',
        },
      ],
    } as unknown as ContentPack;
    const malformedGoal = resolveNextSettlementUnlockGoal(null, malformedPack, null);
    expect(malformedGoal).not.toBeNull();
    expect(malformedGoal?.id).toBe('bad_nan_count');
    expect(Number.isSafeInteger(malformedGoal!.remaining)).toBe(true);
    expect(malformedGoal!.label).not.toContain('NaN');
  });
});

function makeBattleState(
  enemies: readonly CreatureInstance[],
  encounterId = 'enc_test_abyss',
): BattleState {
  return {
    turn: 4,
    encounterId,
    enemies,
    enemyIntents: [],
    enemyEnrageStacks: 0,
    enemyShieldBroken: false,
    enemyAdvantageHits: 0,
    skillCooldowns: {},
    pactAttempts: 0,
    maxPactAttempts: 2,
    pactTargetUid: enemies[0]?.uid ?? null,
    pactFactors: {
      weakness: 0,
      sameClanCount: 0,
      hostility: 10,
      chanceBp: 3500,
      breakdown: {
        baseBp: 3500,
        weaknessBp: 0,
        sameClanBp: 0,
        hostilityPenaltyBp: 0,
      },
      bondCondition: null,
      conditionMet: true,
    },
    awaitingAction: 'resolved',
    isBoss: false,
    triggeredOnceKeys: [],
  };
}

describe('R26 DoT & Status Death-Cause Enemy Attribution (src/ui/liveAdapter.ts)', () => {
  it('enriches corrode DoT defeat inside battle with living/front corrode_abyss to 侵蚀余毒 · 渊蚀兽', () => {
    const run = createRun(20261133, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const inBattleCorrode: RunState = {
      ...run,
      phase: 'gameover',
      battle: makeBattleState([
        makeBattleEnemy('echo_eave', { row: 'back', hp: 25 }),
        makeBattleEnemy('corrode_abyss', { row: 'front', hp: 38 }),
      ]),
      stats: {
        ...run.stats,
        deathFloor: 3,
        deathCause: 'corrode',
      },
    };

    const vmCorrode = projectRunStateToViewModel(inBattleCorrode, { content: CONTENT_PACK });
    expect(vmCorrode.settlement?.deathCauseName).toBe('侵蚀余毒 · 渊蚀兽');
    expect(findForbiddenTerm(vmCorrode.settlement?.deathCauseName ?? '')).toBeNull();

    const vmCorrodeDot = projectRunStateToViewModel(
      { ...inBattleCorrode, stats: { ...inBattleCorrode.stats, deathCause: 'corrode_dot' } },
      { content: CONTENT_PACK },
    );
    expect(vmCorrodeDot.settlement?.deathCauseName).toBe('侵蚀余毒 · 渊蚀兽');

    const vmEmberDot = projectRunStateToViewModel(
      { ...inBattleCorrode, stats: { ...inBattleCorrode.stats, deathCause: 'ember_dot' } },
      { content: CONTENT_PACK },
    );
    expect(vmEmberDot.settlement?.deathCauseName).toBe('余烬灼伤 · 渊蚀兽');

    const vmSelfHpCost = projectRunStateToViewModel(
      { ...inBattleCorrode, stats: { ...inBattleCorrode.stats, deathCause: 'self_hp_cost' } },
      { content: CONTENT_PACK },
    );
    expect(vmSelfHpCost.settlement?.deathCauseName).toBe('燃血反噬 · 渊蚀兽');

    // Prefers living enemy over already-fainted front enemy
    const deadFrontVm = projectRunStateToViewModel(
      {
        ...inBattleCorrode,
        battle: {
          ...inBattleCorrode.battle!,
          enemies: [
            makeBattleEnemy('corrode_abyss', { row: 'front', hp: 0 }),
            makeBattleEnemy('echo_eave', { row: 'back', hp: 22 }),
          ],
        },
      },
      { content: CONTENT_PACK },
    );
    expect(deadFrontVm.settlement?.deathCauseName).toBe('侵蚀余毒 · 檐鸣兽');
  });

  it('falls back cleanly to 侵蚀余毒 when battle is null, enemies is empty, or enemy speciesId is unknown', () => {
    const run = createRun(20261134, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });

    // 1. Non-battle (battle: null)
    const nonBattleVm = projectRunStateToViewModel(
      {
        ...run,
        phase: 'gameover',
        battle: null,
        stats: { ...run.stats, deathCause: 'corrode' },
      },
      { content: CONTENT_PACK },
    );
    expect(nonBattleVm.settlement?.deathCauseName).toBe('侵蚀余毒');

    // 2. Unknown enemy speciesId in battle
    const unknownEnemyVm = projectRunStateToViewModel(
      {
        ...run,
        phase: 'gameover',
        battle: makeBattleState(
          [makeBattleEnemy('unregistered_phantom_999', { row: 'front', hp: 30 })],
          'enc_unknown',
        ),
        stats: { ...run.stats, deathCause: 'corrode' },
      },
      { content: CONTENT_PACK },
    );
    expect(unknownEnemyVm.settlement?.deathCauseName).toBe('侵蚀余毒');

    // 3. Prototype-polluting deathCause keys never throw or hit Object.prototype
    const protoVm = projectRunStateToViewModel(
      {
        ...run,
        phase: 'gameover',
        battle: null,
        stats: { ...run.stats, deathCause: 'constructor' },
      },
      { content: CONTENT_PACK },
    );
    expect(typeof protoVm.settlement?.deathCauseName).toBe('string');
    expect(protoVm.settlement?.deathCauseName).not.toContain('function ');
    expect(protoVm.settlement?.deathCauseName).not.toContain('[native code]');
  });

  it('contains zero forbidden originality terms across new and edited source files', () => {
    for (const rel of ['src/save/unlockGoals.ts', 'src/ui/liveAdapter.ts']) {
      const content = readFileSync(resolve(rel), 'utf8');
      expect(findForbiddenTerm(content), `${rel} must contain zero forbidden terms`).toBeNull();
    }
  });
});
