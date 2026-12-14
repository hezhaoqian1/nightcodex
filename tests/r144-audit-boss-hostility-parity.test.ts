import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { computePactFactors } from '../src/sim/battle/combat';
import {
  createRun,
  type BossBattleState,
  type CreatureInstance,
  type RunState,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

function assertCleanCopy(text: string | null | undefined, label: string): void {
  expect(text, `${label}: expected non-empty string`).toBeTruthy();
  const s = text!;
  expect(findForbiddenTerm(s), `${label}: forbidden term`).toBeNull();
  expect(s, `${label}: leaked NaN`).not.toContain('NaN');
  expect(s, `${label}: leaked Infinity`).not.toContain('Infinity');
  expect(s, `${label}: leaked undefined`).not.toContain('undefined');
  expect(s, `${label}: literal U+2605 star`).not.toContain('\u2605');
}

function makeUnit(
  overrides: Partial<CreatureInstance> & Pick<CreatureInstance, 'uid' | 'speciesId'>,
): CreatureInstance {
  const species = CONTENT_PACK.species.find((s) => s.id === overrides.speciesId);
  return {
    uid: overrides.uid,
    speciesId: overrides.speciesId,
    element: overrides.element ?? species?.element ?? 'water',
    clan: overrides.clan ?? species?.clan ?? 'corrode',
    row: overrides.row ?? 'front',
    level: overrides.level ?? 1,
    hp: overrides.hp ?? 140,
    maxHp: overrides.maxHp ?? 180,
    shield: overrides.shield ?? 0,
    atk: overrides.atk ?? 20,
    def: overrides.def ?? 10,
    spd: overrides.spd ?? 28,
    charge: overrides.charge ?? 4,
    maxCharge: overrides.maxCharge ?? 4,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? 10,
    skillIds: overrides.skillIds ?? species?.skillIds ?? ['basic_strike'],
    affixes: overrides.affixes ?? [],
    statuses: overrides.statuses ?? [],
    ...(overrides.powerScaleBp !== undefined ? { powerScaleBp: overrides.powerScaleBp } : {}),
  };
}

interface BossBattleFixtureOptions {
  readonly floorHostility: number;
  readonly bossHostility: number;
  readonly bossWeakness?: number;
  readonly activeSkillIds?: readonly string[];
  readonly includeBench?: boolean;
  readonly includeAddAsDefaultTarget?: boolean;
  readonly forceNaNPactHostility?: boolean;
}

function buildBossBattleState(opts: BossBattleFixtureOptions): {
  readonly state: RunState;
  readonly boss: CreatureInstance;
  readonly selectedTargetIndex?: number;
} {
  const base = createRun(20270144, {
    starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'ember_candle' }],
    maxFloors: 5,
    content: CONTENT_PACK,
    relicSynergyMode: true,
    battleRewardMode: true,
  });

  // Use a non-same-clan active ally ('echo') against boss ('corrode' abyss_maw) so pact chance stays < 55%
  // and computePactSetupHint executes full candidate evaluation.
  const activeAlly = makeUnit({
    uid: 'ally_active_r144',
    speciesId: 'echo_eave',
    clan: 'echo',
    element: 'metal',
    row: 'front',
    hp: 150,
    maxHp: 150,
    shield: 0,
    spd: 30,
    charge: 4,
    maxCharge: 4,
    skillIds: opts.activeSkillIds ?? ['echo_lullaby', 'probe_weakness'],
  });
  const benchAlly = makeUnit({
    uid: 'ally_bench_r144',
    speciesId: 'ember_candle',
    clan: 'ember',
    element: 'fire',
    row: 'back',
    hp: 120,
    maxHp: 120,
    shield: 0,
    spd: 24,
    charge: 2,
    maxCharge: 4,
    skillIds: ['basic_strike', 'probe_weakness'],
  });
  const partyMembers = opts.includeBench ? [activeAlly, benchAlly] : [activeAlly];
  const party = {
    ...base.party,
    activeIndex: 0,
    members: partyMembers,
  };

  const boss = makeUnit({
    uid: 'boss_f3_r144',
    speciesId: 'abyss_maw',
    clan: 'corrode',
    element: 'water',
    row: 'front',
    hp: 110,
    maxHp: 200,
    shield: 0,
    atk: 18,
    def: 12,
    spd: 22,
    weakness: opts.bossWeakness ?? 0,
    hostility: opts.bossHostility,
  });

  const add = makeUnit({
    uid: 'add_f3_r144',
    speciesId: 'corrode_moss',
    clan: 'corrode',
    element: 'wood',
    row: 'back',
    hp: 80,
    maxHp: 80,
    shield: 0,
    weakness: 0,
    hostility: 4,
  });

  const enemies = opts.includeAddAsDefaultTarget ? [add, boss] : [boss];
  const defaultTarget = enemies[0]!;
  const bossState: BossBattleState = {
    archetypeId: 'f3_abyss',
    bossUid: boss.uid,
    phase: 2,
    maxPhases: 2,
    phaseThresholdsBp: [5000],
    turnsSinceCharge: 0,
    summonCount: 0,
    charge: null,
  };

  const rawFactors = computePactFactors(
    defaultTarget,
    party,
    opts.floorHostility,
    defaultTarget.uid === boss.uid,
    true,
    enemies.length,
    CONTENT_PACK,
    0,
    0,
    [boss.uid],
    undefined,
    false,
  );
  const pactFactors = opts.forceNaNPactHostility
    ? { ...rawFactors, hostility: Number.NaN }
    : rawFactors;

  const state: RunState = {
    ...base,
    floor: 3,
    phase: 'battle',
    floorHostility: opts.floorHostility,
    relics: [],
    codex: { ...base.codex, entries: {} },
    party,
    battle: {
      encounterId: 'enc_boss_r144',
      turn: 2,
      awaitingAction: 'player',
      isBoss: true,
      allowEvade: false,
      enemies,
      pactTargetUid: defaultTarget.uid,
      pactAttempts: 0,
      maxPactAttempts: 3,
      enemyShieldBroken: true,
      brokenEnemyUids: [boss.uid],
      enemyAdvantageHits: 0,
      enemyEnrageStacks: 0,
      skillCooldowns: {},
      triggeredOnceKeys: [],
      enemyIntents: [
        {
          actorUid: boss.uid,
          skillId: boss.skillIds[0] ?? 'basic_strike',
          targetRow: 'front',
          targetSide: 'player',
          estimatedDamage: 12,
        },
      ],
      bossState,
      pactFactors,
    },
  };

  return {
    state,
    boss,
    ...(opts.includeAddAsDefaultTarget ? { selectedTargetIndex: 1 } : {}),
  };
}

describe('[AUD-11G-4][P1] Boss hostility & pactSetupHint signed-hostility parity', () => {
  it('1. (-4, 10) keeps binding.effectiveHostility === 6, bossStage.effectiveHostility === 6, and consistent pactSetupHint (+3% calm gain)', () => {
    for (const includeAddAsDefaultTarget of [false, true] as const) {
      const { state, selectedTargetIndex } = buildBossBattleState({
        floorHostility: -4,
        bossHostility: 10,
        activeSkillIds: ['echo_lullaby'], // pure calm_hostility (-14), zero weakness
        includeAddAsDefaultTarget,
      });

      const vm = projectRunStateToViewModel(state, {
        content: CONTENT_PACK,
        ...(selectedTargetIndex !== undefined ? { selectedTargetIndex } : {}),
      });
      const binding = vm.battle?.binding;
      const bossStage = vm.battle?.bossStage;

      expect(binding, `includeAdd=${includeAddAsDefaultTarget}`).not.toBeNull();
      expect(bossStage, `includeAdd=${includeAddAsDefaultTarget}`).toBeDefined();
      expect(binding!.effectiveHostility, `includeAdd=${includeAddAsDefaultTarget}`).toBe(6);
      expect(bossStage!.effectiveHostility, `includeAdd=${includeAddAsDefaultTarget}`).toBe(6);
      expect(binding!.breakdown.hostilityPenaltyPct).toBe(3);
      // Calming boss hostility 10 -> 0 with floorHostility -4 reduces effective hostility 6 -> 0 (+3%, NOT +5% from 10 -> 0)
      assertCleanCopy(binding!.pactSetupHint, `neg4-pos10-hint-${includeAddAsDefaultTarget}`);
      expect(binding!.pactSetupHint).toContain('(+3%)');
    }
  });

  it('2. (-1e308, 1e308) and (-MAX_VALUE, MAX_VALUE) keep binding.effectiveHostility === 0 and bossStage.effectiveHostility === 0 (no 1_000_000 spike)', () => {
    for (const mag of [1e308, Number.MAX_VALUE]) {
      for (const [floorH, bossH] of [
        [-mag, mag],
        [mag, -mag],
      ] as const) {
        for (const includeAddAsDefaultTarget of [false, true] as const) {
          const { state, selectedTargetIndex } = buildBossBattleState({
            floorHostility: floorH,
            bossHostility: bossH,
            activeSkillIds: ['echo_lullaby', 'probe_weakness'],
            includeAddAsDefaultTarget,
          });
          const vm = projectRunStateToViewModel(state, {
            content: CONTENT_PACK,
            ...(selectedTargetIndex !== undefined ? { selectedTargetIndex } : {}),
          });
          const binding = vm.battle?.binding;
          const bossStage = vm.battle?.bossStage;
          const tag = `(${floorH}, ${bossH}) add=${includeAddAsDefaultTarget}`;

          expect(binding, tag).not.toBeNull();
          expect(bossStage, tag).toBeDefined();
          expect(binding!.effectiveHostility, tag).toBe(0);
          expect(bossStage!.effectiveHostility, tag).toBe(0);
          expect(Number.isFinite(binding!.chancePct), tag).toBe(true);
          expect(binding!.breakdown.hostilityPenaltyPct, tag).toBe(0);
          if (binding!.pactSetupHint !== null && binding!.pactSetupHint !== undefined) {
            assertCleanCopy(binding!.pactSetupHint, tag);
          }
        }
      }
    }
  });

  it('3. (20, -10) gives binding.effectiveHostility === 10, bossStage.effectiveHostility === 10, and computePactSetupHint matches (10, 0) effective hostility', () => {
    for (const activeSkillIds of [
      ['echo_lullaby'] as const,
      ['echo_lullaby', 'probe_weakness'] as const,
    ]) {
      for (const includeAddAsDefaultTarget of [false, true] as const) {
        const signedFixture = buildBossBattleState({
          floorHostility: 20,
          bossHostility: -10,
          activeSkillIds,
          includeAddAsDefaultTarget,
        });
        const controlFixture = buildBossBattleState({
          floorHostility: 10,
          bossHostility: 0,
          activeSkillIds,
          includeAddAsDefaultTarget,
        });

        const signedVm = projectRunStateToViewModel(signedFixture.state, {
          content: CONTENT_PACK,
          ...(signedFixture.selectedTargetIndex !== undefined
            ? { selectedTargetIndex: signedFixture.selectedTargetIndex }
            : {}),
        });
        const controlVm = projectRunStateToViewModel(controlFixture.state, {
          content: CONTENT_PACK,
          ...(controlFixture.selectedTargetIndex !== undefined
            ? { selectedTargetIndex: controlFixture.selectedTargetIndex }
            : {}),
        });

        const tag = `skills=${activeSkillIds.join(',')} add=${includeAddAsDefaultTarget}`;
        expect(signedVm.battle!.binding!.effectiveHostility, tag).toBe(10);
        expect(signedVm.battle!.bossStage!.effectiveHostility, tag).toBe(10);
        expect(controlVm.battle!.binding!.effectiveHostility, tag).toBe(10);
        expect(controlVm.battle!.bossStage!.effectiveHostility, tag).toBe(10);
        expect(signedVm.battle!.binding!.chancePct, tag).toBe(controlVm.battle!.binding!.chancePct);
        expect(signedVm.battle!.binding!.pactSetupHint, tag).toEqual(
          controlVm.battle!.binding!.pactSetupHint,
        );
      }
    }

    // Architectural parity guard: projectBattle must pass signed finiteTargetHostility (not clamped non-negative)
    // into computePactSetupHint, and computePactSetupHint must preserve signed targetCurHostility before clamping
    // curEffectiveHostility.
    const adapterSrc = fs.readFileSync(path.resolve('src/ui/liveAdapter.ts'), 'utf8');
    const hintFnStart = adapterSrc.indexOf('function computePactSetupHint(');
    const hintFnEnd = adapterSrc.indexOf('function projectBattle(', hintFnStart);
    expect(hintFnStart).toBeGreaterThan(0);
    expect(hintFnEnd).toBeGreaterThan(hintFnStart);
    const hintBody = adapterSrc.slice(hintFnStart, hintFnEnd);
    expect(hintBody).not.toContain('clampNonNegIntView(rawPactTarget.hostility');

    const battleFnStart = adapterSrc.indexOf('function projectBattle(');
    const battleFnEnd = adapterSrc.indexOf('function refineAlreadyMetWeaknessInterruptLabel(', battleFnStart);
    expect(battleFnStart).toBeGreaterThan(0);
    expect(battleFnEnd).toBeGreaterThan(battleFnStart);
    const battleBody = adapterSrc.slice(battleFnStart, battleFnEnd);
    const hintCallStart = battleBody.indexOf('computePactSetupHint(');
    const hintCallEnd = battleBody.indexOf('const isPactTargetPhaseLocked', hintCallStart);
    const hintCallSnippet = battleBody.slice(hintCallStart, hintCallEnd);
    expect(hintCallSnippet).toContain('targetHostility: finiteTargetHostility');
    expect(hintCallSnippet).not.toContain('targetHostility: safeTargetHostilityForBinding');
  });

  it('4. (1e308, 1e308), (NaN, 12), (12, Infinity), and (12, -Infinity) produce clean finite clamped outputs matching across binding & bossStage', () => {
    const cases: ReadonlyArray<{
      readonly label: string;
      readonly floorHostility: number;
      readonly bossHostility: number;
      readonly expectedEffective: number;
    }> = [
      {
        label: '(1e308, 1e308)',
        floorHostility: 1e308,
        bossHostility: 1e308,
        expectedEffective: 2_000_000,
      },
      {
        label: '(NaN, 12)',
        floorHostility: Number.NaN,
        bossHostility: 12,
        expectedEffective: 12,
      },
      {
        label: '(12, Infinity)',
        floorHostility: 12,
        bossHostility: Number.POSITIVE_INFINITY,
        expectedEffective: 12,
      },
      {
        label: '(12, -Infinity)',
        floorHostility: 12,
        bossHostility: Number.NEGATIVE_INFINITY,
        expectedEffective: 12,
      },
    ];

    for (const tc of cases) {
      for (const includeAddAsDefaultTarget of [false, true] as const) {
        const { state, selectedTargetIndex } = buildBossBattleState({
          floorHostility: tc.floorHostility,
          bossHostility: tc.bossHostility,
          activeSkillIds: ['echo_lullaby', 'probe_weakness'],
          includeAddAsDefaultTarget,
          forceNaNPactHostility: !includeAddAsDefaultTarget,
        });
        const vm = projectRunStateToViewModel(state, {
          content: CONTENT_PACK,
          ...(selectedTargetIndex !== undefined ? { selectedTargetIndex } : {}),
        });
        const binding = vm.battle?.binding;
        const bossStage = vm.battle?.bossStage;
        const tag = `${tc.label} add=${includeAddAsDefaultTarget}`;

        expect(binding, tag).not.toBeNull();
        expect(bossStage, tag).toBeDefined();
        expect(Number.isFinite(binding!.effectiveHostility), tag).toBe(true);
        expect(Number.isInteger(binding!.effectiveHostility), tag).toBe(true);
        expect(Number.isFinite(bossStage!.effectiveHostility), tag).toBe(true);
        expect(Number.isInteger(bossStage!.effectiveHostility), tag).toBe(true);
        expect(binding!.effectiveHostility, tag).toBe(tc.expectedEffective);
        expect(bossStage!.effectiveHostility, tag).toBe(tc.expectedEffective);
        expect(Number.isFinite(binding!.chancePct), tag).toBe(true);
        expect(binding!.chancePct, tag).toBeGreaterThanOrEqual(5);
        expect(binding!.chancePct, tag).toBeLessThanOrEqual(95);
        if (binding!.pactSetupHint !== null && binding!.pactSetupHint !== undefined) {
          assertCleanCopy(binding!.pactSetupHint, tag);
        }
      }
    }
  });

  describe('5. Single-read TOCTOU flipping getters on boss.hostility and state.floorHostility', () => {
    it('5a. single-reads boss.hostility on a flipping getter (-10 -> 1e308) with zero divergence across binding, bossStage, and pactSetupHint', () => {
      for (const includeBench of [false, true] as const) {
        const { state: controlState, boss, selectedTargetIndex } = buildBossBattleState({
          floorHostility: 20,
          bossHostility: -10,
          activeSkillIds: ['echo_lullaby', 'probe_weakness'],
          includeBench,
          includeAddAsDefaultTarget: true,
        });
        const controlVm = projectRunStateToViewModel(controlState, {
          content: CONTENT_PACK,
          selectedTargetIndex,
        });
        expect(controlVm.battle?.binding?.pactSetupHint).toBeTruthy();

        let totalBossHostilityReads = 0;
        let battleBossHostilityReads = 0;
        const flippingBoss: Record<string, unknown> = { ...boss };
        delete flippingBoss.hostility;
        Object.defineProperty(flippingBoss, 'hostility', {
          enumerable: true,
          get() {
            totalBossHostilityReads += 1;
            const inProjectBattle = (new Error().stack ?? '').includes('projectBattle');
            if (!inProjectBattle) {
              return -10;
            }
            battleBossHostilityReads += 1;
            return battleBossHostilityReads === 1 ? -10 : 1e308;
          },
        });

        const flippingState: RunState = {
          ...controlState,
          battle: {
            ...controlState.battle!,
            enemies: [
              controlState.battle!.enemies[0]!,
              flippingBoss as unknown as CreatureInstance,
            ],
          },
        };

        const vm = projectRunStateToViewModel(flippingState, {
          content: CONTENT_PACK,
          selectedTargetIndex,
        });

        const tag = `boss-flip-neg10 includeBench=${includeBench}`;
        expect(battleBossHostilityReads, tag).toBe(1);
        if (!includeBench) {
          expect(totalBossHostilityReads, tag).toBe(1);
        }
        expect(vm.battle!.binding!.effectiveHostility, tag).toBe(10);
        expect(vm.battle!.bossStage!.effectiveHostility, tag).toBe(10);
        expect(vm.battle!.binding!.pactSetupHint, tag).toEqual(
          controlVm.battle!.binding!.pactSetupHint,
        );
      }
    });

    it('5b. single-reads boss.hostility (10 -> 1e308) with floorHostility=-4 and matches control binding, bossStage, and calm pactSetupHint', () => {
      const { state: controlState, boss, selectedTargetIndex } = buildBossBattleState({
        floorHostility: -4,
        bossHostility: 10,
        activeSkillIds: ['echo_lullaby'],
        includeBench: false,
        includeAddAsDefaultTarget: true,
      });
      const controlVm = projectRunStateToViewModel(controlState, {
        content: CONTENT_PACK,
        selectedTargetIndex,
      });
      expect(controlVm.battle?.binding?.pactSetupHint).toContain('(+3%)');

      let totalBossHostilityReads = 0;
      const flippingBoss: Record<string, unknown> = { ...boss };
      delete flippingBoss.hostility;
      Object.defineProperty(flippingBoss, 'hostility', {
        enumerable: true,
        get() {
          totalBossHostilityReads += 1;
          return totalBossHostilityReads === 1 ? 10 : 1e308;
        },
      });

      const flippingState: RunState = {
        ...controlState,
        battle: {
          ...controlState.battle!,
          enemies: [
            controlState.battle!.enemies[0]!,
            flippingBoss as unknown as CreatureInstance,
          ],
        },
      };

      const vm = projectRunStateToViewModel(flippingState, {
        content: CONTENT_PACK,
        selectedTargetIndex,
      });

      expect(totalBossHostilityReads).toBe(1);
      expect(vm.battle!.binding!.effectiveHostility).toBe(6);
      expect(vm.battle!.bossStage!.effectiveHostility).toBe(6);
      expect(vm.battle!.binding!.pactSetupHint).toEqual(controlVm.battle!.binding!.pactSetupHint);
    });

    it('5c. single-reads state.floorHostility (-4 -> 1e308) in projectBattle with zero divergence across binding, bossStage, and pactSetupHint', () => {
      const { state: controlState, selectedTargetIndex } = buildBossBattleState({
        floorHostility: -4,
        bossHostility: 10,
        activeSkillIds: ['echo_lullaby'],
        includeBench: true,
        includeAddAsDefaultTarget: true,
      });
      const controlVm = projectRunStateToViewModel(controlState, {
        content: CONTENT_PACK,
        selectedTargetIndex,
      });
      expect(controlVm.battle?.binding?.pactSetupHint).toContain('(+3%)');

      let battleFloorHostilityReads = 0;
      const flippingState: Record<string, unknown> = { ...controlState };
      delete flippingState.floorHostility;
      Object.defineProperty(flippingState, 'floorHostility', {
        enumerable: true,
        get() {
          if (!(new Error().stack ?? '').includes('projectBattle')) {
            return -4;
          }
          battleFloorHostilityReads += 1;
          return battleFloorHostilityReads === 1 ? -4 : 1e308;
        },
      });

      const vm = projectRunStateToViewModel(flippingState as unknown as RunState, {
        content: CONTENT_PACK,
        selectedTargetIndex,
      });

      expect(battleFloorHostilityReads).toBe(1);
      expect(vm.battle!.binding!.effectiveHostility).toBe(6);
      expect(vm.battle!.bossStage!.effectiveHostility).toBe(6);
      expect(vm.battle!.binding!.pactSetupHint).toEqual(controlVm.battle!.binding!.pactSetupHint);
    });
  });
});
