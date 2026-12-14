import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  createRun,
  step,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type EncounterNode,
  type RunState,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

const DIRS: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
  { dir: 'right', dx: 1, dy: 0 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'up', dx: 0, dy: -1 },
];

function assertCleanPlayerCopy(text: string | null | undefined, label: string): void {
  expect(text, `${label}: expected non-empty copy`).toBeTruthy();
  const s = text!;
  expect(findForbiddenTerm(s), `${label}: forbidden term`).toBeNull();
  expect(s, `${label}: literal U+2605 star`).not.toContain('\u2605');
  expect(s, `${label}: leaked NaN`).not.toContain('NaN');
  expect(s, `${label}: leaked undefined`).not.toContain('undefined');
  expect(s, `${label}: leaked Infinity`).not.toContain('Infinity');
}

function createRealRun(seed = 20270163): RunState {
  return createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    content: CONTENT_PACK,
    shrineChoiceMode: true,
    sanctuaryMode: true,
    vaultMode: true,
    trapMode: true,
    floorThemeMode: true,
    dedupeFloorEncounters: true,
    battleRewardMode: true,
    relicSynergyMode: true,
    eliteTrialMode: true,
    altarMode: true,
    secretRoomMode: true,
  });
}

function enterNormalFloor1Battle(baseRun: RunState, encounter?: EncounterNode): RunState {
  const target = encounter ?? baseRun.dungeon.encounters.find((e) => !e.resolved && e.tier !== 'boss');
  if (target === undefined) {
    throw new Error('Expected at least one unresolved non-boss encounter');
  }
  const { width, height, tiles } = baseRun.dungeon;
  const spot = DIRS.find((d) => {
    const px = target.pos.x - d.dx;
    const py = target.pos.y - d.dy;
    return (
      px >= 0 &&
      py >= 0 &&
      px < width &&
      py < height &&
      tiles[py * width + px] !== 'wall' &&
      !(baseRun.dungeon.eliteTrials ?? []).some((t) => !t.resolved && t.pos.x === px && t.pos.y === py)
    );
  });
  if (spot === undefined) {
    throw new Error(`No walkable adjacent cell for encounter ${target.id}`);
  }
  const staged: RunState = {
    ...baseRun,
    dungeon: {
      ...baseRun.dungeon,
      playerPos: { x: target.pos.x - spot.dx, y: target.pos.y - spot.dy },
      encounters: baseRun.dungeon.encounters.map((enc) =>
        enc.id === target.id ? enc : { ...enc, resolved: true },
      ),
    },
  };
  const entered = step(staged, { type: 'move', dir: spot.dir }, CONTENT_PACK);
  if (entered.phase !== 'battle' || entered.battle === null) {
    throw new Error(`Expected battle phase entering encounter ${target.id}`);
  }
  return entered;
}

function buildTwoFoeBattleState(): RunState {
  const baseBattle = enterNormalFloor1Battle(createRealRun(20270163));
  const b = baseBattle.battle!;
  const foe0: CreatureInstance = {
    ...b.enemies[0]!,
    uid: 'foe_default_0',
    hp: Math.max(20, b.enemies[0]!.hp),
    weakness: 0,
    hostility: 2,
  };
  const foe1: CreatureInstance = {
    ...b.enemies[0]!,
    uid: 'foe_alt_1',
    hp: Math.max(20, b.enemies[0]!.hp),
    weakness: 1,
    hostility: 4,
  };
  return {
    ...baseBattle,
    floorHostility: 6,
    battle: {
      ...b,
      pactTargetUid: foe0.uid,
      enemies: [foe0, foe1],
      maxPactAttempts: 3,
      pactAttempts: 1,
    },
  };
}

function assertBindingFiniteAndClean(
  binding: NonNullable<NonNullable<ReturnType<typeof projectRunStateToViewModel>['battle']>['binding']>,
  label: string,
): void {
  expect(Number.isFinite(binding.chancePct), `${label}: chancePct finite`).toBe(true);
  expect(Number.isInteger(binding.chancePct), `${label}: chancePct integer`).toBe(true);
  expect(binding.chancePct, `${label}: chancePct >= 5`).toBeGreaterThanOrEqual(5);
  expect(binding.chancePct, `${label}: chancePct <= 95`).toBeLessThanOrEqual(95);

  expect(Number.isFinite(binding.effectiveHostility), `${label}: effectiveHostility finite`).toBe(true);
  expect(Number.isInteger(binding.effectiveHostility), `${label}: effectiveHostility integer`).toBe(true);
  expect(binding.effectiveHostility!, `${label}: effectiveHostility >= 0`).toBeGreaterThanOrEqual(0);

  expect(Number.isFinite(binding.breakdown.weaknessBonusPct), `${label}: weaknessBonusPct finite`).toBe(true);
  expect(Number.isInteger(binding.breakdown.weaknessBonusPct), `${label}: weaknessBonusPct integer`).toBe(true);
  expect(binding.breakdown.weaknessBonusPct, `${label}: weaknessBonusPct >= 0`).toBeGreaterThanOrEqual(0);

  expect(Number.isFinite(binding.breakdown.hostilityPenaltyPct), `${label}: hostilityPenaltyPct finite`).toBe(true);
  expect(Number.isInteger(binding.breakdown.hostilityPenaltyPct), `${label}: hostilityPenaltyPct integer`).toBe(true);
  expect(binding.breakdown.hostilityPenaltyPct, `${label}: hostilityPenaltyPct >= 0`).toBeGreaterThanOrEqual(0);

  expect(Number.isFinite(binding.breakdown.sameClanBonusPct), `${label}: sameClanBonusPct finite`).toBe(true);
  expect(Number.isFinite(binding.breakdown.sameClanCount), `${label}: sameClanCount finite`).toBe(true);
  if (binding.breakdown.basePct !== undefined) {
    expect(Number.isFinite(binding.breakdown.basePct), `${label}: basePct finite`).toBe(true);
  }
  if (binding.breakdown.floorHostility !== undefined) {
    expect(Number.isFinite(binding.breakdown.floorHostility), `${label}: floorHostility finite`).toBe(true);
    expect(Number.isInteger(binding.breakdown.floorHostility), `${label}: floorHostility integer`).toBe(true);
    expect(binding.breakdown.floorHostility, `${label}: floorHostility >= 0`).toBeGreaterThanOrEqual(0);
  }
  if (binding.breakdown.targetHostility !== undefined) {
    expect(Number.isFinite(binding.breakdown.targetHostility), `${label}: targetHostility finite`).toBe(true);
    expect(Number.isInteger(binding.breakdown.targetHostility), `${label}: targetHostility integer`).toBe(true);
    expect(binding.breakdown.targetHostility, `${label}: targetHostility >= 0`).toBeGreaterThanOrEqual(0);
  }
  if (binding.pactSetupHint !== null && binding.pactSetupHint !== undefined) {
    assertCleanPlayerCopy(binding.pactSetupHint, `${label}: pactSetupHint`);
  }
}

describe('[AUD-10Z-3] liveAdapter pact & hostility float64 overflow guards', () => {
  describe('1. effectiveSignedHostility float64 Infinity overflow & safeNonNegInt fallback guard', () => {
    it('1a. prevents Infinity leak on default target when floorHostility=1e308, enemy.hostility=1e308, and pactFactors.hostility=NaN', () => {
      const base = buildTwoFoeBattleState();
      for (const hugeVal of [1e308, Number.MAX_VALUE]) {
        const corrupted: RunState = {
          ...base,
          floorHostility: hugeVal,
          battle: {
            ...base.battle!,
            enemies: [
              { ...base.battle!.enemies[0]!, hostility: hugeVal },
              base.battle!.enemies[1]!,
            ],
            pactFactors: {
              ...base.battle!.pactFactors,
              hostility: Number.NaN,
            },
          },
        };
        const vm = projectRunStateToViewModel(corrupted, { content: CONTENT_PACK });
        const binding = vm.battle?.binding;
        expect(binding).not.toBeNull();
        expect(binding!.targetInstanceId).toBe('foe_default_0');
        assertBindingFiniteAndClean(binding!, `default-target-huge-${hugeVal}`);
      }
    });

    it('1b. prevents Infinity leak on non-default target (selectedTargetIndex=1) when floorHostility=1e308 and enemy.hostility=1e308', () => {
      const base = buildTwoFoeBattleState();
      for (const hugeVal of [1e308, Number.MAX_VALUE]) {
        const corrupted: RunState = {
          ...base,
          floorHostility: hugeVal,
          battle: {
            ...base.battle!,
            enemies: [
              base.battle!.enemies[0]!,
              { ...base.battle!.enemies[1]!, hostility: hugeVal },
            ],
          },
        };
        const vm = projectRunStateToViewModel(corrupted, {
          content: CONTENT_PACK,
          selectedTargetIndex: 1,
        });
        const binding = vm.battle?.binding;
        expect(binding).not.toBeNull();
        expect(binding!.targetInstanceId).toBe('foe_alt_1');
        assertBindingFiniteAndClean(binding!, `non-default-huge-${hugeVal}`);
        expect(binding!.chancePct).toBe(5);
      }
    });

    it('1c. prevents Infinity leak in bossStage.effectiveHostility when floorHostility=1e308 and boss.hostility=1e308', () => {
      const base = buildTwoFoeBattleState();
      const bossUnit: CreatureInstance = {
        ...base.battle!.enemies[0]!,
        uid: 'boss_f3_abyss_uid',
        speciesId: 'abyss_maw',
        hp: 90,
        maxHp: 120,
        weakness: 1e307,
        hostility: 1e308,
      };
      const corruptedBoss: RunState = {
        ...base,
        floor: 3,
        floorHostility: 1e308,
        battle: {
          ...base.battle!,
          isBoss: true,
          pactTargetUid: bossUnit.uid,
          enemies: [bossUnit],
          bossState: {
            archetypeId: 'f3_abyss',
            bossUid: bossUnit.uid,
            phase: 1,
            maxPhases: 2,
            phaseThresholdsBp: [5000],
            turnsSinceCharge: 0,
            summonCount: 0,
            charge: null,
          },
          pactFactors: {
            ...base.battle!.pactFactors,
            hostility: Number.NaN,
          },
        },
      };
      const vm = projectRunStateToViewModel(corruptedBoss, { content: CONTENT_PACK });
      expect(vm.battle?.bossStage).toBeDefined();
      expect(Number.isFinite(vm.battle!.bossStage!.effectiveHostility)).toBe(true);
      expect(Number.isInteger(vm.battle!.bossStage!.effectiveHostility)).toBe(true);
      expect(vm.battle!.bossStage!.effectiveHostility).toBeGreaterThanOrEqual(0);
      expect(Number.isFinite(vm.battle!.bossStage!.weakness)).toBe(true);
      expect(vm.battle!.bossStage!.weakness).toBeLessThanOrEqual(5);
      assertBindingFiniteAndClean(vm.battle!.binding!, 'boss-huge-hostility');
    });
  });

  describe('2. Non-default target Infinity - Infinity = NaN overflow guard in projectBattle', () => {
    it('2a. prevents chanceBp=NaN and 0% floor violation when non-default target has weakness=1e307 and floorHostility=1e307', () => {
      const base = buildTwoFoeBattleState();
      const cases = [
        { label: '1e307-pair', weakness: 1e307, floorHostility: 1e307, targetHostility: 4 },
        { label: '1e308-pair', weakness: 1e308, floorHostility: 1e308, targetHostility: 1e308 },
        { label: 'MAX_VALUE-pair', weakness: Number.MAX_VALUE, floorHostility: Number.MAX_VALUE, targetHostility: Number.MAX_VALUE },
      ] as const;

      for (const tc of cases) {
        const corrupted: RunState = {
          ...base,
          floorHostility: tc.floorHostility,
          battle: {
            ...base.battle!,
            enemies: [
              base.battle!.enemies[0]!,
              {
                ...base.battle!.enemies[1]!,
                weakness: tc.weakness,
                hostility: tc.targetHostility,
              },
            ],
          },
        };
        const vm = projectRunStateToViewModel(corrupted, {
          content: CONTENT_PACK,
          selectedTargetIndex: 1,
        });
        const binding = vm.battle?.binding;
        expect(binding, tc.label).not.toBeNull();
        expect(binding!.targetInstanceId, tc.label).toBe('foe_alt_1');
        assertBindingFiniteAndClean(binding!, tc.label);
        // Weakness caps at 5 stacks (5 * 8% = 40%), never Infinity/0; hostility penalty dominates -> 5% floor.
        expect(binding!.breakdown.weaknessBonusPct, tc.label).toBe(40);
        expect(binding!.breakdown.hostilityPenaltyPct, tc.label).toBeGreaterThan(0);
        expect(binding!.chancePct, tc.label).toBe(5);
      }
    });

    it('2b. guards custom huge speciesDef.basePactBp=1e308 alongside huge floorHostility=1e308 on non-default target', () => {
      const base = buildTwoFoeBattleState();
      const targetSpeciesId = base.battle!.enemies[1]!.speciesId;
      const customContent: ContentPack = {
        ...CONTENT_PACK,
        species: CONTENT_PACK.species.map((s) =>
          s.id === targetSpeciesId ? { ...s, basePactBp: 1e308 } : s,
        ),
      };
      const corrupted: RunState = {
        ...base,
        floorHostility: 1e308,
        battle: {
          ...base.battle!,
          enemies: [
            base.battle!.enemies[0]!,
            {
              ...base.battle!.enemies[1]!,
              weakness: 1e307,
              hostility: 1e308,
            },
          ],
        },
      };
      const vm = projectRunStateToViewModel(corrupted, {
        content: customContent,
        selectedTargetIndex: 1,
      });
      const binding = vm.battle?.binding;
      expect(binding).not.toBeNull();
      assertBindingFiniteAndClean(binding!, 'huge-basePactBp');
    });
  });

  describe('3. Signed finite hostility parity & extreme opposite-sign pairs', () => {
    it('3a. preserves signed hostility parity for extreme (-1e308, 1e308) and finite (-15, 10) / (-4, 10) pairs', () => {
      const base = buildTwoFoeBattleState();

      // Extreme opposite signs: -1e308 + 1e308 => 0 (and -MAX_VALUE + MAX_VALUE => 0)
      for (const mag of [1e308, Number.MAX_VALUE]) {
        const extremeOpposite: RunState = {
          ...base,
          floorHostility: -mag,
          battle: {
            ...base.battle!,
            enemies: [
              base.battle!.enemies[0]!,
              { ...base.battle!.enemies[1]!, hostility: mag, weakness: 1 },
            ],
          },
        };
        const vm = projectRunStateToViewModel(extremeOpposite, {
          content: CONTENT_PACK,
          selectedTargetIndex: 1,
        });
        const binding = vm.battle?.binding;
        expect(binding).not.toBeNull();
        expect(binding!.effectiveHostility).toBe(0);
        expect(binding!.breakdown.hostilityPenaltyPct).toBe(0);
        expect(binding!.breakdown.floorHostility).toBe(0);
        assertBindingFiniteAndClean(binding!, `extreme-opposite-${mag}`);
      }

      // Finite signed parity: (-15, 10) -> 0 and (-4, 10) -> 6
      const zeroFloorVm = projectRunStateToViewModel(
        {
          ...base,
          floorHostility: 0,
          battle: {
            ...base.battle!,
            enemies: [base.battle!.enemies[0]!, { ...base.battle!.enemies[1]!, hostility: 10 }],
          },
        },
        { content: CONTENT_PACK, selectedTargetIndex: 1 },
      );
      const neg15Vm = projectRunStateToViewModel(
        {
          ...base,
          floorHostility: -15,
          battle: {
            ...base.battle!,
            enemies: [base.battle!.enemies[0]!, { ...base.battle!.enemies[1]!, hostility: 10 }],
          },
        },
        { content: CONTENT_PACK, selectedTargetIndex: 1 },
      );
      const neg4Vm = projectRunStateToViewModel(
        {
          ...base,
          floorHostility: -4,
          battle: {
            ...base.battle!,
            enemies: [base.battle!.enemies[0]!, { ...base.battle!.enemies[1]!, hostility: 10 }],
          },
        },
        { content: CONTENT_PACK, selectedTargetIndex: 1 },
      );

      expect(neg15Vm.battle!.binding!.effectiveHostility).toBe(0);
      expect(neg15Vm.battle!.binding!.breakdown.hostilityPenaltyPct).toBe(0);
      expect(neg15Vm.battle!.binding!.chancePct).toBe(zeroFloorVm.battle!.binding!.chancePct + 5);

      expect(neg4Vm.battle!.binding!.effectiveHostility).toBe(6);
      expect(neg4Vm.battle!.binding!.breakdown.hostilityPenaltyPct).toBe(3);
      expect(neg4Vm.battle!.binding!.chancePct).toBe(zeroFloorVm.battle!.binding!.chancePct + 2);
    });
  });

  describe('4. Single-read TOCTOU flipping-getter guards on floorHostility / hostility / weakness', () => {
    function buildToctouFixture(): {
      readonly base: RunState;
      readonly baseFoe1: CreatureInstance;
      readonly controlState: RunState;
    } {
      const base = buildTwoFoeBattleState();
      // Pick a species with no bondCondition, non-party clan ('seal'), and low basePactBp so chancePct < 55
      // and computePactSetupHint executes skill simulations + hostility/weakness reads inside projectBattle.
      const cleanSpecies =
        CONTENT_PACK.species.find(
          (s) =>
            (s.bondCondition === undefined || s.bondCondition.kind === 'none') &&
            s.clan === 'seal' &&
            (s.basePactBp ?? 2500) <= 3000,
        ) ??
        CONTENT_PACK.species.find(
          (s) => s.bondCondition === undefined || s.bondCondition.kind === 'none',
        ) ??
        CONTENT_PACK.species[0]!;
      const foe1SkillId = cleanSpecies.skillIds[0] ?? 'basic_strike';
      const baseFoe1: CreatureInstance = {
        ...base.battle!.enemies[1]!,
        speciesId: cleanSpecies.id,
        clan: 'seal',
        element: cleanSpecies.element,
        hp: 120,
        maxHp: 120,
        weakness: 2,
        hostility: 20,
      };
      const foe1Intent = {
        actorUid: baseFoe1.uid,
        skillId: foe1SkillId,
        targetRow: 'front' as const,
        targetSide: 'player' as const,
        estimatedDamage: 8,
      };
      const baseWithIntent: RunState = {
        ...base,
        floorHostility: 10,
        codex: { ...base.codex, entries: {} },
        battle: {
          ...base.battle!,
          enemies: [base.battle!.enemies[0]!, baseFoe1],
          enemyIntents: [...(base.battle!.enemyIntents ?? []), foe1Intent],
        },
      };
      return { base: baseWithIntent, baseFoe1, controlState: baseWithIntent };
    }

    it('4a. projectBattle (incl. computePactSetupHint) single-reads state.floorHostility on a flipping getter and matches control pactSetupHint', () => {
      const { base, baseFoe1, controlState } = buildToctouFixture();
      const controlVm = projectRunStateToViewModel(controlState, {
        content: CONTENT_PACK,
        selectedTargetIndex: 1,
      });
      expect(controlVm.battle?.binding?.pactSetupHint).toBeTruthy();

      let floorHostilityReadsInBattle = 0;
      const flippingStateBase: Record<string, unknown> = {
        ...base,
        battle: {
          ...base.battle!,
          enemies: [base.battle!.enemies[0]!, baseFoe1],
        },
      };
      delete flippingStateBase.floorHostility;
      Object.defineProperty(flippingStateBase, 'floorHostility', {
        enumerable: true,
        get() {
          if (!(new Error().stack ?? '').includes('projectBattle')) {
            return 10;
          }
          floorHostilityReadsInBattle += 1;
          return floorHostilityReadsInBattle === 1 ? 10 : 1e308;
        },
      });

      const vm = projectRunStateToViewModel(flippingStateBase as unknown as RunState, {
        content: CONTENT_PACK,
        selectedTargetIndex: 1,
      });
      const binding = vm.battle!.binding!;
      expect(binding.conditionMet).toBe(true);
      expect(binding.chancePct).toBeLessThan(55);
      expect(floorHostilityReadsInBattle).toBe(1);
      expect(binding.breakdown.floorHostility).toBe(10);
      expect(binding.breakdown.targetHostility).toBe(20);
      expect(binding.effectiveHostility).toBe(30);
      expect(binding.breakdown.hostilityPenaltyPct).toBe(15);
      expect(vm.battle?.binding?.pactSetupHint).toEqual(controlVm.battle?.binding?.pactSetupHint);
      assertBindingFiniteAndClean(binding, 'toctou-floorHostility');
    });

    it('4b. projectBattle single-reads target.hostility across all downstream helpers without diverging foes, binding, or pactSetupHint', () => {
      const { base, baseFoe1, controlState } = buildToctouFixture();
      const controlVm = projectRunStateToViewModel(controlState, {
        content: CONTENT_PACK,
        selectedTargetIndex: 1,
      });
      expect(controlVm.battle?.binding?.pactSetupHint).toBeTruthy();

      let targetHostilityReadsInBattle = 0;
      const flippingFoe1: Record<string, unknown> = { ...baseFoe1 };
      delete flippingFoe1.hostility;
      Object.defineProperty(flippingFoe1, 'hostility', {
        enumerable: true,
        get() {
          if (!(new Error().stack ?? '').includes('projectBattle')) {
            return 20;
          }
          targetHostilityReadsInBattle += 1;
          return targetHostilityReadsInBattle === 1 ? 20 : 1e308;
        },
      });

      const stateWithFlip: RunState = {
        ...base,
        battle: {
          ...base.battle!,
          enemies: [base.battle!.enemies[0]!, flippingFoe1 as unknown as CreatureInstance],
        },
      };

      const vm = projectRunStateToViewModel(stateWithFlip, {
        content: CONTENT_PACK,
        selectedTargetIndex: 1,
      });
      const binding = vm.battle!.binding!;
      expect(targetHostilityReadsInBattle).toBe(1);
      expect(vm.battle!.foes[1]!.hostility).toBe(20);
      expect(binding.breakdown.targetHostility).toBe(20);
      expect(binding.effectiveHostility).toBe(30);
      expect(binding.breakdown.hostilityPenaltyPct).toBe(15);
      expect(vm.battle?.binding?.pactSetupHint).toEqual(controlVm.battle?.binding?.pactSetupHint);
      assertBindingFiniteAndClean(binding, 'toctou-targetHostility');
    });

    it('4c. projectBattle single-reads target.weakness across all downstream helpers without diverging foes, binding, or pactSetupHint', () => {
      const { base, baseFoe1, controlState } = buildToctouFixture();
      const controlVm = projectRunStateToViewModel(controlState, {
        content: CONTENT_PACK,
        selectedTargetIndex: 1,
      });
      expect(controlVm.battle?.binding?.pactSetupHint).toBeTruthy();

      let targetWeaknessReadsInBattle = 0;
      const flippingFoe1: Record<string, unknown> = { ...baseFoe1 };
      delete flippingFoe1.weakness;
      Object.defineProperty(flippingFoe1, 'weakness', {
        enumerable: true,
        get() {
          if (!(new Error().stack ?? '').includes('projectBattle')) {
            return 2;
          }
          targetWeaknessReadsInBattle += 1;
          return targetWeaknessReadsInBattle === 1 ? 2 : 1e307;
        },
      });

      const stateWithFlip: RunState = {
        ...base,
        battle: {
          ...base.battle!,
          enemies: [base.battle!.enemies[0]!, flippingFoe1 as unknown as CreatureInstance],
        },
      };

      const vm = projectRunStateToViewModel(stateWithFlip, {
        content: CONTENT_PACK,
        selectedTargetIndex: 1,
      });
      const binding = vm.battle!.binding!;
      expect(targetWeaknessReadsInBattle).toBe(1);
      expect(vm.battle!.foes[1]!.weakness).toBe(2);
      expect(binding.breakdown.weaknessBonusPct).toBe(16);
      expect(vm.battle?.binding?.pactSetupHint).toEqual(controlVm.battle?.binding?.pactSetupHint);
      assertBindingFiniteAndClean(binding, 'toctou-targetWeakness');
    });
  });

  describe('5. Malformed effectivePactFactors.breakdown === null resilience', () => {
    it('5a. does not throw TypeError in projectBattle or computePactSetupHint when pactFactors.breakdown is null', () => {
      const base = buildTwoFoeBattleState();
      const corruptedNullBreakdown: RunState = {
        ...base,
        codex: { ...base.codex, entries: {} },
        battle: {
          ...base.battle!,
          pactFactors: {
            ...base.battle!.pactFactors,
            chanceBp: 2500,
            conditionMet: true,
            breakdown: null as unknown as RunState['battle'] extends infer B
              ? B extends { readonly pactFactors: { readonly breakdown: infer BD } }
                ? BD
                : never
              : never,
          },
        },
      };

      let vm: ReturnType<typeof projectRunStateToViewModel> | undefined;
      expect(() => {
        vm = projectRunStateToViewModel(corruptedNullBreakdown, { content: CONTENT_PACK });
      }).not.toThrow();

      const binding = vm?.battle?.binding;
      expect(binding).not.toBeNull();
      expect(binding!.chancePct).toBe(25);
      expect(binding!.breakdown.basePct).toBe(0);
      expect(binding!.breakdown.weaknessBonusPct).toBe(0);
      expect(binding!.breakdown.sameClanBonusPct).toBe(0);
      expect(binding!.breakdown.hostilityPenaltyPct).toBe(0);
      assertBindingFiniteAndClean(binding!, 'null-breakdown');
    });
  });
});
