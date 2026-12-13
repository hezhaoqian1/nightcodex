import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  buildBackFoeMiniTokens,
  findWeaknessBenchAllyWithRisk,
  isNearUnlockedStairs,
  isStandingOnUnlockedStairs,
  resolveBossBattleTacticalHint,
  resolveExploreOnboardingHint,
} from '../src/scenes/sceneHelpers';
import {
  createRun,
  step,
  type ContentPack,
  type Direction,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type {
  FloorTelemetryView,
  OnboardingHintView,
  UiViewModel,
} from '../src/ui/viewModel';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const FALSE_HP_PACT_RE = /(?:压低敌兽血量|血量压低|压低血量)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;

function assertCleanOnboardingHint(hint: OnboardingHintView | null, label: string): OnboardingHintView {
  expect(hint, `${label}: expected non-null onboarding hint`).not.toBeNull();
  const resolved = hint!;
  for (const [field, value] of [
    ['stepTag', resolved.stepTag],
    ['text', resolved.text],
  ] as const) {
    expect(value.trim().length, `${label}.${field} must be non-empty`).toBeGreaterThan(0);
    expect(findForbiddenTerm(value), `${label}.${field} contains forbidden term`).toBeNull();
    expect(value, `${label}.${field} contains banned gaming slang`).not.toMatch(SLANG_RE);
    expect(value, `${label}.${field} contains false HP-pact claim`).not.toMatch(FALSE_HP_PACT_RE);
    expect(value, `${label}.${field} contains English stat abbrev`).not.toMatch(ENG_STAT_RE);
    expect(value, `${label}.${field} leaked undefined`).not.toContain('undefined');
    expect(value, `${label}.${field} leaked NaN`).not.toContain('NaN');
  }
  if (resolved.mode === 'explore') {
    expect(resolved.highlightAction).toBeNull();
    // 720p explore onboarding strip clearance budget (<= 2 lines at 560px)
    expect(resolved.text.length, `${label} explore copy too long for 720p clearance`).toBeLessThanOrEqual(60);
  }
  return resolved;
}

function makeFreshExploreRun(seed = 20261128): RunState {
  return createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
    sanctuaryMode: true,
    vaultMode: true,
    altarMode: true,
  });
}

function walkIntoFirstBattle(seed = 20261128): RunState {
  let state = makeFreshExploreRun(seed);
  const dirs: readonly Direction[] = ['up', 'right', 'down', 'left'];
  for (let i = 0; i < 120 && state.phase !== 'battle'; i += 1) {
    const dir = dirs[Math.floor(i / 4) % dirs.length]!;
    state = step(state, { type: 'move', dir }, CONTENT_PACK);
  }
  expect(state.phase).toBe('battle');
  expect(state.battle).not.toBeNull();
  return state;
}

function withExploreOverrides(
  base: RunState,
  overrides: {
    readonly floor?: number;
    readonly maxFloors?: number;
    readonly stepsTaken?: number;
    readonly battlesWon?: number;
    readonly pactsAttempted?: number;
    readonly pactsSucceeded?: number;
    readonly pactedSpeciesCount?: number;
    readonly relics?: RunState['relics'];
    readonly partyMembers?: RunState['party']['members'];
    readonly playerPos?: { readonly x: number; readonly y: number };
    readonly stairsPos?: RunState['dungeon']['stairsPos'];
    readonly stairsUnlocked?: boolean;
    readonly stairsUnlockedRaw?: unknown;
    readonly stairsExplored?: boolean;
    readonly tiles?: RunState['dungeon']['tiles'];
    readonly encounters?: RunState['dungeon']['encounters'];
    readonly telemetry?: Partial<FloorTelemetryView>;
  },
): { readonly state: RunState; readonly snapshot: UiViewModel } {
  const effectiveStairsPos =
    overrides.stairsPos !== undefined ? overrides.stairsPos : base.dungeon.stairsPos;
  const effectivePlayerPos = overrides.playerPos ?? base.dungeon.playerPos;
  const width = base.dungeon.width;
  const height = base.dungeon.height;
  const nextExplored = [...base.dungeon.explored];
  if (
    effectiveStairsPos != null &&
    Number.isInteger(effectiveStairsPos.x) &&
    Number.isInteger(effectiveStairsPos.y) &&
    effectiveStairsPos.x >= 0 &&
    effectiveStairsPos.x < width &&
    effectiveStairsPos.y >= 0 &&
    effectiveStairsPos.y < height
  ) {
    const stairsIdx = effectiveStairsPos.y * width + effectiveStairsPos.x;
    if (overrides.stairsExplored !== undefined) {
      nextExplored[stairsIdx] = overrides.stairsExplored;
    } else if (
      overrides.telemetry?.stairsStatus === 'unlocked' ||
      (effectivePlayerPos.x === effectiveStairsPos.x &&
        effectivePlayerPos.y === effectiveStairsPos.y)
    ) {
      nextExplored[stairsIdx] = true;
    }
  }
  const effectiveStairsUnlocked =
    'stairsUnlockedRaw' in overrides
      ? (overrides.stairsUnlockedRaw as boolean)
      : (overrides.stairsUnlocked ?? base.dungeon.stairsUnlocked);
  const state: RunState = {
    ...base,
    phase: 'explore',
    floor: overrides.floor ?? base.floor,
    maxFloors: overrides.maxFloors ?? base.maxFloors,
    relics: overrides.relics ?? base.relics,
    party: {
      ...base.party,
      members: overrides.partyMembers ?? base.party.members,
    },
    codex: {
      ...base.codex,
      pactedSpeciesCount: overrides.pactedSpeciesCount ?? base.codex.pactedSpeciesCount,
    },
    stats: {
      ...base.stats,
      stepsTaken: overrides.stepsTaken ?? base.stats.stepsTaken,
      battlesWon: overrides.battlesWon ?? base.stats.battlesWon,
      pactsAttempted: overrides.pactsAttempted ?? base.stats.pactsAttempted,
      pactsSucceeded: overrides.pactsSucceeded ?? base.stats.pactsSucceeded,
    },
    dungeon: {
      ...base.dungeon,
      playerPos: effectivePlayerPos,
      stairsPos: effectiveStairsPos,
      stairsUnlocked: effectiveStairsUnlocked,
      explored: nextExplored,
      tiles: overrides.tiles ?? base.dungeon.tiles,
      encounters: overrides.encounters ?? base.dungeon.encounters,
    },
  };
  const baseVm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
  const defaultTelemetry: FloorTelemetryView = baseVm.dungeon.floorTelemetry ?? {
    exploredPct: 20,
    remainingRoamers: 2,
    discoveredUnclaimedRelics: 0,
    discoveredUnclaimedSanctuaries: 0,
    stairsStatus: 'undiscovered',
    stairsLabel: '石阶·未寻',
  };
  const snapshot: UiViewModel = {
    ...baseVm,
    dungeon: {
      ...baseVm.dungeon,
      stairsUnlocked:
        'stairsUnlockedRaw' in overrides
          ? (overrides.stairsUnlockedRaw as boolean)
          : (overrides.stairsUnlocked ?? baseVm.dungeon.stairsUnlocked),
      floorTelemetry: {
        ...defaultTelemetry,
        ...overrides.telemetry,
      },
    },
  };
  return { state, snapshot };
}

function withBattleOverrides(
  baseBattle: RunState,
  overrides: {
    readonly floor?: number;
    readonly battlesWon?: number;
    readonly pactsAttempted?: number;
    readonly pactsSucceeded?: number;
    readonly activeIndex?: number;
    readonly activeCharge?: number;
    readonly benchFainted?: boolean;
    readonly foeHp?: number;
    readonly foeWeakness?: number;
    readonly foeElement?: 'metal' | 'wood' | 'water' | 'fire' | 'earth';
    readonly chanceBp?: number;
    readonly conditionMet?: boolean;
    readonly bondConditionLabel?: string | null;
  },
): { readonly state: RunState; readonly snapshot: UiViewModel } {
  const foe0 = baseBattle.battle!.enemies[0]!;
  const activeIdx = overrides.activeIndex ?? baseBattle.party.activeIndex;
  const members = baseBattle.party.members.map((m, idx) => {
    if (idx === activeIdx) {
      return {
        ...m,
        charge: overrides.activeCharge ?? m.charge,
      };
    }
    if (overrides.benchFainted) {
      return { ...m, hp: 0 };
    }
    return m;
  });
  const updatedFoe = {
    ...foe0,
    hp: overrides.foeHp ?? Math.max(1, foe0.maxHp - 12),
    weakness: overrides.foeWeakness ?? 0,
    element: overrides.foeElement ?? foe0.element,
  };
  const state: RunState = {
    ...baseBattle,
    floor: overrides.floor ?? baseBattle.floor,
    party: {
      ...baseBattle.party,
      activeIndex: activeIdx,
      members,
    },
    stats: {
      ...baseBattle.stats,
      battlesWon: overrides.battlesWon ?? baseBattle.stats.battlesWon,
      pactsAttempted: overrides.pactsAttempted ?? baseBattle.stats.pactsAttempted,
      pactsSucceeded: overrides.pactsSucceeded ?? baseBattle.stats.pactsSucceeded,
    },
    battle: {
      ...baseBattle.battle!,
      turn: 2,
      enemies: baseBattle.battle!.enemies.map((e, idx) => (idx === 0 ? updatedFoe : e)),
      pactTargetUid: updatedFoe.uid,
      pactFactors: {
        ...baseBattle.battle!.pactFactors,
        weakness: updatedFoe.weakness,
        chanceBp: overrides.chanceBp ?? 4400,
        conditionMet: overrides.conditionMet ?? true,
      },
    },
  };
  const baseVm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
  const snapshot: UiViewModel = {
    ...baseVm,
    battle: baseVm.battle
      ? {
          ...baseVm.battle,
          binding: baseVm.battle.binding
            ? {
                ...baseVm.battle.binding,
                chancePct: Math.round((overrides.chanceBp ?? 4400) / 100),
                conditionMet: overrides.conditionMet ?? true,
                bondConditionLabel:
                  overrides.bondConditionLabel !== undefined
                    ? overrides.bondConditionLabel
                    : baseVm.battle.binding.bondConditionLabel,
              }
            : null,
        }
      : null,
  };
  return { state, snapshot };
}

describe('First-Night Run 1 Progressive Onboarding Flow (resolveExploreOnboardingHint)', () => {
  describe('Stage 1: Floor 1 pre-battle explore does NOT retire early at stepsTaken > 6', () => {
    it('keeps 初入夜墟 · 1/2 for stepsTaken <= 6 and transitions smoothly to contextual explore guidance for stepsTaken > 6', () => {
      const base = makeFreshExploreRun();

      // stepsTaken = 0 and boundary stepsTaken = 6
      for (const steps of [0, 6]) {
        const { state, snapshot } = withExploreOverrides(base, {
          stepsTaken: steps,
          telemetry: {
            remainingRoamers: 3,
            discoveredUnclaimedRelics: 0,
            discoveredUnclaimedSanctuaries: 0,
            stairsStatus: 'undiscovered',
          },
        });
        const hint = assertCleanOnboardingHint(
          resolveExploreOnboardingHint(state, snapshot, 0, false, CONTENT_PACK),
          `steps=${steps}`,
        );
        expect(hint.mode).toBe('explore');
        expect(hint.stepTag).toBe('初入夜墟 · 1/2');
        expect(hint.text).toContain('WASD');
        expect(hint.text).toContain('[E]');
        expect(hint.text).toContain('[C]');
      }

      // Boundary stepsTaken = 7 and mid-corridor stepsTaken = 18 -> must NOT vanish!
      for (const steps of [7, 18]) {
        const { state, snapshot } = withExploreOverrides(base, {
          stepsTaken: steps,
          telemetry: {
            remainingRoamers: 3,
            discoveredUnclaimedRelics: 0,
            discoveredUnclaimedSanctuaries: 0,
            stairsStatus: 'undiscovered',
          },
        });
        const hint = assertCleanOnboardingHint(
          resolveExploreOnboardingHint(state, snapshot, 0, false, CONTENT_PACK),
          `corridor steps=${steps}`,
        );
        expect(hint.mode).toBe('explore');
        expect(hint.stepTag).toBe('夜墟探路 · 1/4');
        expect(hint.text).toContain('WASD');
        expect(hint.text).toContain('结契');
      }
    });

    it('coaches [E] descend with level-up + 20% heal + 25% revive when standing on or near unlocked stairs, but NOT on locked stairs', () => {
      const base = makeFreshExploreRun();
      const stairsPos = base.dungeon.stairsPos;

      // 1. Standing directly on unlocked stairs_down tile
      const onStairs = withExploreOverrides(base, {
        stepsTaken: 10,
        playerPos: stairsPos,
        stairsUnlocked: true,
        telemetry: {
          remainingRoamers: 2,
          stairsStatus: 'unlocked',
        },
      });
      const onStairsHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(onStairs.state, onStairs.snapshot, 0, false, CONTENT_PACK),
        'pre-battle standing on stairs',
      );
      expect(onStairsHint.stepTag).toBe('石阶下探 · 4/4');
      expect(onStairsHint.text).toContain('[E]');
      expect(onStairsHint.text).toContain('升级');
      expect(onStairsHint.text).toContain('20%');
      expect(onStairsHint.text).toContain('25%');

      // 2. Adjacent (Manhattan distance 1) to discovered unlocked stairs (guaranteed distinct from stairsPos)
      const nearPos =
        stairsPos.x > 0
          ? { x: stairsPos.x - 1, y: stairsPos.y }
          : { x: stairsPos.x + 1, y: stairsPos.y };
      expect(nearPos).not.toEqual(stairsPos);
      const nearStairs = withExploreOverrides(base, {
        stepsTaken: 12,
        playerPos: nearPos,
        stairsUnlocked: true,
        stairsExplored: true,
        telemetry: {
          remainingRoamers: 2,
          stairsStatus: 'unlocked',
        },
      });
      const nearHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(nearStairs.state, nearStairs.snapshot, 0, false, CONTENT_PACK),
        'pre-battle near stairs',
      );
      expect(nearHint.stepTag).toBe('石阶下探 · 4/4');
      expect(nearHint.text).toContain('石阶已启：踏上石阶按 [E]');
      expect(nearHint.text).toContain('20%');
      expect(nearHint.text).toContain('25%');

      // 3. Standing on LOCKED stairs -> must NOT coach [E] descend!
      const lockedStairs = withExploreOverrides(base, {
        stepsTaken: 12,
        playerPos: stairsPos,
        stairsUnlocked: false,
        telemetry: {
          remainingRoamers: 2,
          stairsStatus: 'locked_boss',
        },
      });
      const lockedHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(lockedStairs.state, lockedStairs.snapshot, 0, false, CONTENT_PACK),
        'locked stairs fallback',
      );
      expect(lockedHint.stepTag).not.toBe('石阶下探 · 4/4');
      expect(lockedHint.text).not.toContain('按 [E] 下探');
    });

    it('coaches visiting discovered unclaimed relic shrine, sanctuary, vault, and altar landmarks for stepsTaken > 6', () => {
      const base = makeFreshExploreRun();

      const cases: ReadonlyArray<{
        readonly name: string;
        readonly telemetry: Partial<FloorTelemetryView>;
        readonly expectedSubstr: string;
      }> = [
        {
          name: 'relic + sanctuary',
          telemetry: { discoveredUnclaimedRelics: 1, discoveredUnclaimedSanctuaries: 1 },
          expectedSubstr: '遗物神龛与篝火憩息',
        },
        {
          name: 'relic shrine only',
          telemetry: { discoveredUnclaimedRelics: 1, discoveredUnclaimedSanctuaries: 0 },
          expectedSubstr: '遗物神龛',
        },
        {
          name: 'sanctuary only',
          telemetry: { discoveredUnclaimedRelics: 0, discoveredUnclaimedSanctuaries: 1 },
          expectedSubstr: '篝火憩息',
        },
        {
          name: 'vault only',
          telemetry: {
            discoveredUnclaimedRelics: 0,
            discoveredUnclaimedSanctuaries: 0,
            discoveredUnopenedVaults: 1,
          },
          expectedSubstr: '暗库宝匣',
        },
        {
          name: 'altar only',
          telemetry: {
            discoveredUnclaimedRelics: 0,
            discoveredUnclaimedSanctuaries: 0,
            altarUnspent: 1,
          },
          expectedSubstr: '夜祭古坛',
        },
      ];

      for (const item of cases) {
        const { state, snapshot } = withExploreOverrides(base, {
          stepsTaken: 9,
          telemetry: {
            remainingRoamers: 2,
            stairsStatus: 'undiscovered',
            ...item.telemetry,
          },
        });
        const hint = assertCleanOnboardingHint(
          resolveExploreOnboardingHint(state, snapshot, 0, false, CONTENT_PACK),
          `landmark ${item.name}`,
        );
        expect(hint.stepTag).toBe('夜墟机缘 · 3/4');
        expect(hint.text).toContain(item.expectedSubstr);
      }
    });
  });

  describe('Stage 2: Honest Turn-2 pact coaching (never falsely claims 已现破绽 when weakness === 0)', () => {
    it('suggests [P] OR active castable weakness skill when weakness === 0 and chancePct >= 40', () => {
      const battle = walkIntoFirstBattle();
      const { state, snapshot } = withBattleOverrides(battle, {
        activeIndex: 1, // corrode_moss has [L] 冷苔润契 castable
        foeWeakness: 0,
        chanceBp: 4400,
        conditionMet: true,
      });

      const hint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(state, snapshot, 0, false, CONTENT_PACK),
        'Turn 2 weakness=0 active castable',
      );
      expect(hint.mode).toBe('battle_pact');
      expect(hint.stepTag).toBe('结契时机 · 2/2');
      expect(hint.highlightAction).toBe('pact');
      expect(hint.text).toContain('44%');
      expect(hint.text).toContain('[P]');
      expect(hint.text).toContain('[L]');
      expect(hint.text).toContain('冷苔润契');
      expect(hint.text).toContain('+8%');
      expect(hint.text).not.toContain('已现破绽');
    });

    it('suggests [P] OR ready bench weakness ally (with WuXing counter caution when countered) when weakness === 0 and chancePct >= 40', () => {
      const battle = walkIntoFirstBattle();

      // Neutral foe -> bench [2] 苔蚀兽 without counter warning
      const safe = withBattleOverrides(battle, {
        activeIndex: 0, // echo_eave at charge 0 -> cannot cast 余音震律
        activeCharge: 0,
        foeWeakness: 0,
        foeElement: 'water',
        chanceBp: 4600,
        conditionMet: true,
      });
      const safeHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(safe.state, safe.snapshot, 0, false, CONTENT_PACK),
        'Turn 2 weakness=0 safe bench',
      );
      expect(safeHint.mode).toBe('battle_pact');
      expect(safeHint.highlightAction).toBe('pact');
      expect(safeHint.text).toContain('46%');
      expect(safeHint.text).toContain('[P]');
      expect(safeHint.text).toContain('[2]');
      expect(safeHint.text).toContain('苔蚀兽');
      expect(safeHint.text).toContain('冷苔润契');
      expect(safeHint.text).not.toContain('已现破绽');

      // Metal foe counters wood 苔蚀兽 -> includes honest element counter caution
      const countered = withBattleOverrides(battle, {
        activeIndex: 0,
        activeCharge: 0,
        foeWeakness: 0,
        foeElement: 'metal',
        chanceBp: 4600,
        conditionMet: true,
      });
      const counteredHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(countered.state, countered.snapshot, 0, false, CONTENT_PACK),
        'Turn 2 weakness=0 countered bench',
      );
      expect(counteredHint.mode).toBe('battle_pact');
      expect(counteredHint.highlightAction).toBe('pact');
      expect(counteredHint.text).toContain('遭金行克制');
      expect(counteredHint.text).not.toContain('已现破绽');
    });

    it('gives clean direct [P] coaching without 已现破绽 when weakness === 0 and no ready weakness skill or chancePct === 100', () => {
      const battle = walkIntoFirstBattle();

      // No weakness skills available (active ember_candle, bench fainted)
      const noWeak = withBattleOverrides(battle, {
        activeIndex: 2,
        benchFainted: true,
        foeWeakness: 0,
        chanceBp: 5200,
        conditionMet: true,
      });
      const noWeakHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(noWeak.state, noWeak.snapshot, 0, false, CONTENT_PACK),
        'Turn 2 weakness=0 no weakness skill',
      );
      expect(noWeakHint.mode).toBe('battle_pact');
      expect(noWeakHint.highlightAction).toBe('pact');
      expect(noWeakHint.text).toContain('52%');
      expect(noWeakHint.text).toContain('[P]');
      expect(noWeakHint.text).not.toContain('已现破绽');
      expect(noWeakHint.text).not.toContain('叠虚弱');

      // Already 100% chance -> skips redundant "stack weakness" clause
      const guaranteed = withBattleOverrides(battle, {
        activeIndex: 1,
        foeWeakness: 0,
        chanceBp: 10000,
        conditionMet: true,
      });
      const guaranteedHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(guaranteed.state, guaranteed.snapshot, 0, false, CONTENT_PACK),
        'Turn 2 weakness=0 100%',
      );
      expect(guaranteedHint.mode).toBe('battle_pact');
      expect(guaranteedHint.highlightAction).toBe('pact');
      expect(guaranteedHint.text).toContain('100%');
      expect(guaranteedHint.text).not.toContain('已现破绽');
      expect(guaranteedHint.text).not.toContain('冷苔润契');
    });

    it('reports real weakness stack count when foeWeakness >= 1 and includes specific rare bondConditionLabel when unmet', () => {
      const battle = walkIntoFirstBattle();

      // foeWeakness = 2
      const weakened = withBattleOverrides(battle, {
        foeWeakness: 2,
        chanceBp: 4800,
        conditionMet: true,
      });
      const weakenedHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(weakened.state, weakened.snapshot, 0, false, CONTENT_PACK),
        'weakness=2',
      );
      expect(weakenedHint.mode).toBe('battle_pact');
      expect(weakenedHint.highlightAction).toBe('pact');
      expect(weakenedHint.text).toContain('2 层虚弱破绽');
      expect(weakenedHint.text).toContain('[P]');

      // conditionMet = false with specific bondConditionLabel
      const unmetWithLabel = withBattleOverrides(battle, {
        foeWeakness: 2,
        chanceBp: 5500,
        conditionMet: false,
        bondConditionLabel: '需先击破其护盾',
      });
      const unmetLabelHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(
          unmetWithLabel.state,
          unmetWithLabel.snapshot,
          0,
          false,
          CONTENT_PACK,
        ),
        'unmet condition with label',
      );
      expect(unmetLabelHint.mode).toBe('battle_attack');
      expect(unmetLabelHint.highlightAction).toBe('skill0');
      expect(unmetLabelHint.text).toContain('稀有结契条件');
      expect(unmetLabelHint.text).toContain('需先击破其护盾');
      expect(unmetLabelHint.text).not.toContain('已现破绽');

      // conditionMet = false with blank label falls back cleanly
      const unmetBlank = withBattleOverrides(battle, {
        foeWeakness: 2,
        chanceBp: 5500,
        conditionMet: false,
        bondConditionLabel: '   ',
      });
      const unmetBlankHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(
          unmetBlank.state,
          unmetBlank.snapshot,
          0,
          false,
          CONTENT_PACK,
        ),
        'unmet condition blank label',
      );
      expect(unmetBlankHint.text).toContain('稀有结契条件');
      expect(unmetBlankHint.text).toContain('先达成左侧条件');
    });
  });

  describe('Stage 3: Post-first-battle without pact keeps Floor 1 onboarding active and retires on Floor 2', () => {
    it('follows exact Floor 1 post-victory explore priority: standing on stairs > remaining roamers > landmark > unlocked stairs > search stairs', () => {
      const base = makeFreshExploreRun();
      const stairsPos = base.dungeon.stairsPos;

      // Priority 1: Standing on unlocked stairs overrides remaining roamers
      const p1 = withExploreOverrides(base, {
        stepsTaken: 15,
        battlesWon: 1,
        pactsAttempted: 0,
        playerPos: stairsPos,
        stairsUnlocked: true,
        telemetry: {
          remainingRoamers: 2,
          discoveredUnclaimedRelics: 1,
          stairsStatus: 'unlocked',
        },
      });
      const h1 = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(p1.state, p1.snapshot, 0, false, CONTENT_PACK),
        'post-win P1 standing on stairs',
      );
      expect(h1.stepTag).toBe('石阶下探 · 4/4');
      expect(h1.text).toContain('[E]');
      expect(h1.text).toContain('20%');
      expect(h1.text).toContain('25%');

      // Priority 2: Not on stairs + remaining roamers -> coach trying [P] pact
      const p2 = withExploreOverrides(base, {
        stepsTaken: 15,
        battlesWon: 1,
        pactsAttempted: 0,
        telemetry: {
          remainingRoamers: 2,
          discoveredUnclaimedRelics: 1,
          stairsStatus: 'unlocked',
        },
      });
      const h2 = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(p2.state, p2.snapshot, 0, false, CONTENT_PACK),
        'post-win P2 remaining roamers',
      );
      expect(h2.stepTag).toBe('结契未试 · 3/4');
      expect(h2.text).toContain('[P]');
      expect(h2.text).toContain('兽谱共鸣');

      // Priority 3: No roamers left + discovered unclaimed shrine/sanctuary -> coach landmark
      const p3 = withExploreOverrides(base, {
        stepsTaken: 20,
        battlesWon: 2,
        pactsAttempted: 0,
        telemetry: {
          remainingRoamers: 0,
          discoveredUnclaimedRelics: 1,
          discoveredUnclaimedSanctuaries: 0,
          stairsStatus: 'unlocked',
        },
      });
      const h3 = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(p3.state, p3.snapshot, 0, false, CONTENT_PACK),
        'post-win P3 landmark',
      );
      expect(h3.stepTag).toBe('夜墟机缘 · 3/4');
      expect(h3.text).toContain('遗物神龛');

      // Priority 4: No roamers + no landmarks + stairs unlocked -> coach [E] descend
      const p4 = withExploreOverrides(base, {
        stepsTaken: 25,
        battlesWon: 2,
        pactsAttempted: 0,
        telemetry: {
          remainingRoamers: 0,
          discoveredUnclaimedRelics: 0,
          discoveredUnclaimedSanctuaries: 0,
          stairsStatus: 'unlocked',
        },
      });
      const h4 = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(p4.state, p4.snapshot, 0, false, CONTENT_PACK),
        'post-win P4 unlocked stairs',
      );
      expect(h4.stepTag).toBe('石阶下探 · 4/4');
      expect(h4.text).toContain('[E]');
      expect(h4.text).toContain('升级');
      expect(h4.text).toContain('20%');
      expect(h4.text).toContain('25%');

      // Fallback: No roamers + no landmarks + stairs undiscovered -> search for stairs
      const p5 = withExploreOverrides(base, {
        stepsTaken: 25,
        battlesWon: 2,
        pactsAttempted: 0,
        telemetry: {
          remainingRoamers: 0,
          discoveredUnclaimedRelics: 0,
          discoveredUnclaimedSanctuaries: 0,
          stairsStatus: 'undiscovered',
        },
      });
      const h5 = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(p5.state, p5.snapshot, 0, false, CONTENT_PACK),
        'post-win fallback search stairs',
      );
      expect(h5.stepTag).toBe('石阶寻路 · 4/4');
      expect(h5.text).toContain('[E]');
    });

    it('keeps coaching Floor 1 Battle 2+ with 结契补课 / 结契指引 when player won Battle 1 without trying [P], and retires on Floor 2', () => {
      const battle = walkIntoFirstBattle();

      // Floor 1 Battle 2 weakness setup -> 结契补课
      const f1Setup = withBattleOverrides(battle, {
        floor: 1,
        battlesWon: 1,
        pactsAttempted: 0,
        activeIndex: 0,
        activeCharge: 0,
        foeWeakness: 0,
        chanceBp: 2400,
      });
      const setupHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(f1Setup.state, f1Setup.snapshot, 0, false, CONTENT_PACK),
        'Floor 1 Battle 2 weakness setup',
      );
      expect(setupHint.mode).toBe('battle_attack');
      expect(setupHint.stepTag).toBe('结契补课');

      // Floor 1 Battle 2 pact-ready (weakness=0, chance 48%) -> 结契指引, honest without 已现破绽
      const f1Pact = withBattleOverrides(battle, {
        floor: 1,
        battlesWon: 1,
        pactsAttempted: 0,
        activeIndex: 1,
        foeWeakness: 0,
        chanceBp: 4800,
      });
      const pactHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(f1Pact.state, f1Pact.snapshot, 0, false, CONTENT_PACK),
        'Floor 1 Battle 2 pact ready',
      );
      expect(pactHint.mode).toBe('battle_pact');
      expect(pactHint.stepTag).toBe('结契指引');
      expect(pactHint.highlightAction).toBe('pact');
      expect(pactHint.text).not.toContain('已现破绽');

      // Floor 2 after winning a battle -> retires cleanly in both explore & battle!
      const f2Battle = withBattleOverrides(battle, {
        floor: 2,
        battlesWon: 1,
        pactsAttempted: 0,
        foeWeakness: 0,
        chanceBp: 2400,
      });
      expect(
        resolveExploreOnboardingHint(f2Battle.state, f2Battle.snapshot, 0, false, CONTENT_PACK),
      ).toBeNull();

      const f2Explore = withExploreOverrides(makeFreshExploreRun(), {
        floor: 2,
        stepsTaken: 2,
        battlesWon: 1,
        pactsAttempted: 0,
      });
      expect(
        resolveExploreOnboardingHint(f2Explore.state, f2Explore.snapshot, 0, false, CONTENT_PACK),
      ).toBeNull();
    });
  });

  describe('Stage 4: Post-pact contextual restraint, prior-run retirement & dismissal', () => {
    it('shows only standing-on-stairs or first-relic shrine hint after pacting on Floor 1, and returns null everywhere else', () => {
      const base = makeFreshExploreRun();
      const stairsPos = base.dungeon.stairsPos;

      // 1. Mid-hallway after pacting -> null (no nagging)
      const midHall = withExploreOverrides(base, {
        stepsTaken: 14,
        battlesWon: 1,
        pactsAttempted: 1,
        pactsSucceeded: 1,
        telemetry: {
          remainingRoamers: 2,
          discoveredUnclaimedRelics: 1,
          stairsStatus: 'undiscovered',
        },
      });
      expect(
        resolveExploreOnboardingHint(midHall.state, midHall.snapshot, 0, false, CONTENT_PACK),
      ).toBeNull();

      // 2. Standing on unlocked stairs after pacting -> concise descend reminder
      const onStairs = withExploreOverrides(base, {
        stepsTaken: 18,
        battlesWon: 1,
        pactsAttempted: 1,
        playerPos: stairsPos,
        stairsUnlocked: true,
        telemetry: { stairsStatus: 'unlocked' },
      });
      const stairsHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(onStairs.state, onStairs.snapshot, 0, false, CONTENT_PACK),
        'post-pact standing on stairs',
      );
      expect(stairsHint.stepTag).toBe('石阶下探 · 4/4');
      expect(stairsHint.text).toContain('[E]');
      expect(stairsHint.text).toContain('20%');
      expect(stairsHint.text).toContain('25%');

      // 3. Stairs unlocked + 0 relics + unclaimed relic shrine discovered -> concise first-relic reminder
      const shrineReminder = withExploreOverrides(base, {
        stepsTaken: 18,
        battlesWon: 1,
        pactsAttempted: 1,
        relics: [],
        telemetry: {
          stairsStatus: 'unlocked',
          discoveredUnclaimedRelics: 1,
        },
      });
      const shrineHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(
          shrineReminder.state,
          shrineReminder.snapshot,
          0,
          false,
          CONTENT_PACK,
        ),
        'post-pact first relic shrine',
      );
      expect(shrineHint.stepTag).toBe('夜墟机缘 · 3/4');
      expect(shrineHint.text).toContain('遗物神龛');
      expect(shrineHint.text).toContain('[E]');

      // 4. Same situation once player already owns a relic -> null!
      const alreadyHasRelic = withExploreOverrides(base, {
        stepsTaken: 18,
        battlesWon: 1,
        pactsAttempted: 1,
        relics: [
          {
            id: CONTENT_PACK.relics[0]!.id,
            active: true,
            charges: 0,
            maxCharges: null,
            triggeredCount: 0,
          },
        ],
        telemetry: {
          stairsStatus: 'unlocked',
          discoveredUnclaimedRelics: 1,
        },
      });
      expect(
        resolveExploreOnboardingHint(
          alreadyHasRelic.state,
          alreadyHasRelic.snapshot,
          0,
          false,
          CONTENT_PACK,
        ),
      ).toBeNull();

      // 5. Battle after pacting -> null!
      const battleAfterPact = withBattleOverrides(walkIntoFirstBattle(), {
        battlesWon: 1,
        pactsAttempted: 1,
      });
      expect(
        resolveExploreOnboardingHint(
          battleAfterPact.state,
          battleAfterPact.snapshot,
          0,
          false,
          CONTENT_PACK,
        ),
      ).toBeNull();
    });

    it('retires all non-boss onboarding when metaRunsAttempted > 0 or dismissed === true or in non-explore/battle phases', () => {
      const base = makeFreshExploreRun();
      const onStairs = withExploreOverrides(base, {
        stepsTaken: 10,
        playerPos: base.dungeon.stairsPos,
        stairsUnlocked: true,
        telemetry: { stairsStatus: 'unlocked' },
      });

      // Prior run retires even Floor 1 explore standing on stairs
      expect(
        resolveExploreOnboardingHint(onStairs.state, onStairs.snapshot, 1, false, CONTENT_PACK),
      ).toBeNull();

      // Dismissed suppresses immediately
      expect(
        resolveExploreOnboardingHint(onStairs.state, onStairs.snapshot, 0, true, CONTENT_PACK),
      ).toBeNull();

      // Non-explore/non-battle phases return null
      for (const phase of ['reward', 'gameover', 'victory'] as const) {
        const phaseState: RunState = { ...onStairs.state, phase };
        expect(
          resolveExploreOnboardingHint(phaseState, onStairs.snapshot, 0, false, CONTENT_PACK),
        ).toBeNull();
      }
    });
  });

  describe('Defensive null/NaN/malformed guards & static red-line invariants', () => {
    it('survives malformed dungeon, tiles, playerPos, floorTelemetry, relics, enemies, and nullish snapshot without throwing', () => {
      const base = makeFreshExploreRun();
      const battle = walkIntoFirstBattle();
      const baseVm = projectRunStateToViewModel(base, { content: CONTENT_PACK });

      const malformedCases: ReadonlyArray<() => OnboardingHintView | null> = [
        () =>
          resolveExploreOnboardingHint(
            null as unknown as RunState,
            null as unknown as UiViewModel,
            0,
            false,
            CONTENT_PACK,
          ),
        () =>
          resolveExploreOnboardingHint(
            {
              ...base,
              floor: Number.NaN,
              dungeon: null as unknown as RunState['dungeon'],
            },
            null as unknown as UiViewModel,
            Number.NaN,
            false,
            CONTENT_PACK,
          ),
        () =>
          resolveExploreOnboardingHint(
            {
              ...base,
              stats: { ...base.stats, stepsTaken: 12, battlesWon: 1 },
              relics: 'corrupt' as unknown as RunState['relics'],
              dungeon: {
                ...base.dungeon,
                width: Number.NaN,
                height: -3,
                tiles: {} as unknown as RunState['dungeon']['tiles'],
                playerPos: { x: Number.NaN, y: -1 },
                stairsPos: null as unknown as RunState['dungeon']['stairsPos'],
                encounters: [
                  null as unknown as RunState['dungeon']['encounters'][number],
                  undefined as unknown as RunState['dungeon']['encounters'][number],
                  { ...base.dungeon.encounters[0]!, resolved: false },
                ],
              },
            },
            {
              ...baseVm,
              dungeon: {
                ...baseVm.dungeon,
                floorTelemetry: {
                  exploredPct: Number.NaN,
                  remainingRoamers: Number.NaN,
                  discoveredUnclaimedRelics: Number.NaN,
                  discoveredUnclaimedSanctuaries: -2,
                  discoveredUnopenedVaults: Number.POSITIVE_INFINITY,
                  altarUnspent: '2' as unknown as number,
                  stairsStatus: 'unlocked',
                  stairsLabel: '石阶·已启',
                },
              },
            },
            0,
            false,
            CONTENT_PACK,
          ),
        () => {
          const foe = battle.battle!.enemies[0]!;
          const badBattleState: RunState = {
            ...battle,
            battle: {
              ...battle.battle!,
              enemies: [{ ...foe, hp: Math.max(1, foe.maxHp - 5), weakness: Number.NaN }],
              pactFactors: {
                ...battle.battle!.pactFactors,
                chanceBp: Number.NaN,
                conditionMet: true,
              },
            },
          };
          const badBattleVm: UiViewModel = {
            ...projectRunStateToViewModel(battle, { content: CONTENT_PACK }),
            battle: {
              ...projectRunStateToViewModel(battle, { content: CONTENT_PACK }).battle!,
              binding: {
                ...projectRunStateToViewModel(battle, { content: CONTENT_PACK }).battle!.binding!,
                chancePct: Number.POSITIVE_INFINITY,
                conditionMet: true,
                bondConditionLabel: 123 as unknown as string,
              },
            },
          };
          return resolveExploreOnboardingHint(badBattleState, badBattleVm, 0, false, CONTENT_PACK);
        },
      ];

      const nullStateOut = malformedCases[0]!();
      expect(nullStateOut).toBeNull();

      const nanFloorOut = malformedCases[1]!();
      expect(nanFloorOut).toBeNull();

      let postWinMalformedOut: OnboardingHintView | null = null;
      expect(() => {
        postWinMalformedOut = malformedCases[2]!();
      }).not.toThrow();
      const verifiedPostWinMalformed = assertCleanOnboardingHint(
        postWinMalformedOut,
        'malformed case 3 post-win encounters',
      );
      expect(verifiedPostWinMalformed.stepTag).toBe('结契未试 · 3/4');

      let battleMalformedOut: OnboardingHintView | null = null;
      expect(() => {
        battleMalformedOut = malformedCases[3]!();
      }).not.toThrow();
      assertCleanOnboardingHint(battleMalformedOut, 'malformed case 4 battle NaN');
    });

    it('[R1 P1-1] prevents stairs fog-of-war spoilers, rejects negative/OOB coords, non-boolean stairsUnlocked, and aligns standing-on-stairs with sim', () => {
      const base = makeFreshExploreRun();
      const stairsPos = base.dungeon.stairsPos;
      const nearPos =
        stairsPos.x > 0
          ? { x: stairsPos.x - 1, y: stairsPos.y }
          : { x: stairsPos.x + 1, y: stairsPos.y };

      // 1. Fog-of-war anti-spoiler: dist === 1 with stale telemetry 'unlocked' but explored[stairsIdx] === false -> MUST NOT spoil stairs!
      const fogNear = withExploreOverrides(base, {
        stepsTaken: 12,
        playerPos: nearPos,
        stairsUnlocked: true,
        stairsExplored: false,
        telemetry: { remainingRoamers: 2, stairsStatus: 'unlocked' },
      });
      const fogNearHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(fogNear.state, fogNear.snapshot, 0, false, CONTENT_PACK),
        'fog-of-war near stairs',
      );
      expect(fogNearHint.stepTag).not.toBe('石阶下探 · 4/4');
      expect(fogNearHint.text).not.toContain('石阶已启');

      // 2. Fog-of-war anti-spoiler for stairsDiscoveredUnlocked when roamers === 0 (post-win)
      const fogCleared = withExploreOverrides(base, {
        stepsTaken: 20,
        battlesWon: 1,
        playerPos: nearPos,
        stairsUnlocked: true,
        stairsExplored: false,
        telemetry: { remainingRoamers: 0, stairsStatus: 'unlocked' },
      });
      const fogClearedHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(fogCleared.state, fogCleared.snapshot, 0, false, CONTENT_PACK),
        'fog-of-war cleared stairs',
      );
      expect(fogClearedHint.stepTag).toBe('石阶寻路 · 4/4');

      // 3. Negative playerPos (-1, -1) near stairsPos (0, 0) -> MUST NOT trigger near-stairs coaching!
      const negCoords = withExploreOverrides(base, {
        stepsTaken: 12,
        playerPos: { x: -1, y: -1 },
        stairsPos: { x: 0, y: 0 },
        stairsUnlocked: true,
        stairsExplored: true,
        telemetry: { remainingRoamers: 2, stairsStatus: 'unlocked' },
      });
      const negHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(negCoords.state, negCoords.snapshot, 0, false, CONTENT_PACK),
        'negative playerPos near (0,0)',
      );
      expect(negHint.stepTag).not.toBe('石阶下探 · 4/4');
      expect(negHint.text).not.toContain('石阶已启');

      // 4. Out-of-bounds playerPos (width, sy) adjacent to stairsPos (width - 1, sy) -> MUST NOT trigger near-stairs coaching!
      const oobX = base.dungeon.width;
      const oobNear = withExploreOverrides(base, {
        stepsTaken: 12,
        playerPos: { x: oobX, y: 0 },
        stairsPos: { x: oobX - 1, y: 0 },
        stairsUnlocked: true,
        stairsExplored: true,
        telemetry: { remainingRoamers: 2, stairsStatus: 'unlocked' },
      });
      const oobHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(oobNear.state, oobNear.snapshot, 0, false, CONTENT_PACK),
        'OOB playerPos near stairs',
      );
      expect(oobHint.stepTag).not.toBe('石阶下探 · 4/4');

      // 5. Corrupt non-boolean stairsUnlocked (undefined) -> MUST NOT treat as unlocked!
      const undefUnlocked = withExploreOverrides(base, {
        stepsTaken: 12,
        playerPos: stairsPos,
        stairsUnlockedRaw: undefined,
        stairsExplored: true,
        telemetry: { remainingRoamers: 2, stairsStatus: 'unlocked' },
      });
      const undefHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(
          undefUnlocked.state,
          undefUnlocked.snapshot,
          0,
          false,
          CONTENT_PACK,
        ),
        'undefined stairsUnlocked',
      );
      expect(undefHint.stepTag).not.toBe('石阶下探 · 4/4');
      expect(undefHint.text).not.toContain('按 [E]');

      // 6. Standing on stairs tile while telemetry says 'undiscovered' or explored[idx] === false -> MUST NOT coach [E]!
      const undiscoveredOnStairs = withExploreOverrides(base, {
        stepsTaken: 12,
        playerPos: stairsPos,
        stairsUnlocked: true,
        stairsExplored: true,
        telemetry: { remainingRoamers: 2, stairsStatus: 'undiscovered' },
      });
      const undiscHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(
          undiscoveredOnStairs.state,
          undiscoveredOnStairs.snapshot,
          0,
          false,
          CONTENT_PACK,
        ),
        'standing on stairs with undiscovered telemetry',
      );
      expect(undiscHint.stepTag).not.toBe('石阶下探 · 4/4');

      const unexploredOnStairs = withExploreOverrides(base, {
        stepsTaken: 12,
        playerPos: stairsPos,
        stairsUnlocked: true,
        stairsExplored: false,
        telemetry: { remainingRoamers: 2, stairsStatus: 'unlocked' },
      });
      const unexpHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(
          unexploredOnStairs.state,
          unexploredOnStairs.snapshot,
          0,
          false,
          CONTENT_PACK,
        ),
        'standing on stairs with explored=false',
      );
      expect(unexpHint.stepTag).not.toBe('石阶下探 · 4/4');

      // 7. Sim alignment: tiles[playerIdx] === 'stairs_down' does NOT count as standing on stairs when stairsPos is elsewhere!
      const farPos = {
        x: stairsPos.x > 4 ? 0 : base.dungeon.width - 1,
        y: stairsPos.y > 4 ? 0 : base.dungeon.height - 1,
      };
      const fakeTiles = [...base.dungeon.tiles];
      fakeTiles[farPos.y * base.dungeon.width + farPos.x] = 'stairs_down';
      const mismatchStairs = withExploreOverrides(base, {
        stepsTaken: 12,
        playerPos: farPos,
        stairsPos,
        stairsUnlocked: true,
        stairsExplored: true,
        tiles: fakeTiles,
        telemetry: { remainingRoamers: 2, stairsStatus: 'unlocked' },
      });
      const mismatchExplored = [...mismatchStairs.state.dungeon.explored];
      mismatchExplored[farPos.y * base.dungeon.width + farPos.x] = true;
      const mismatchState: RunState = {
        ...mismatchStairs.state,
        dungeon: { ...mismatchStairs.state.dungeon, explored: mismatchExplored },
      };
      const mismatchHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(
          mismatchState,
          mismatchStairs.snapshot,
          0,
          false,
          CONTENT_PACK,
        ),
        'mismatched tiles vs stairsPos',
      );
      expect(mismatchHint.stepTag).not.toBe('石阶下探 · 4/4');
    });

    it('[R1 P1-2] skips lethalRisk bench switch in Stage 2 and returns null when pact attempts are exhausted or zero', () => {
      const battle = walkIntoFirstBattle();

      // 1. Stage 2 with bench [2] ready weakness ally marked lethalRisk: true -> MUST NOT coach switching to [2]!
      const stage2Base = withBattleOverrides(battle, {
        activeIndex: 0, // echo_eave at charge 0 -> no castable active weakness
        activeCharge: 0,
        foeWeakness: 0,
        foeElement: 'water',
        chanceBp: 4600,
        conditionMet: true,
      });
      const lethalForecast = {
        estimatedIncomingDamage: 95,
        estimatedNetDamage: 95,
        matchup: 'disadvantage' as const,
        counteredByEnemyElement: null,
        countersEnemyElement: null,
        highRisk: true,
        lethalRisk: true,
        isForcedSwitch: false,
        badgeLabel: '致命险 !',
        badgeTone: 'lethal' as const,
        tooltip: '切入预计被击倒',
      };
      const lethalBenchVm: UiViewModel = {
        ...stage2Base.snapshot,
        party: stage2Base.snapshot.party.map((u, idx) =>
          idx === 1 ? { ...u, switchForecast: lethalForecast } : u,
        ),
        battle: stage2Base.snapshot.battle
          ? {
              ...stage2Base.snapshot.battle,
              allies: stage2Base.snapshot.battle.allies.map((u, idx) =>
                idx === 1 ? { ...u, switchForecast: lethalForecast } : u,
              ),
            }
          : null,
      };
      const stage2LethalHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(stage2Base.state, lethalBenchVm, 0, false, CONTENT_PACK),
        'Stage 2 lethal bench switch skipped',
      );
      expect(stage2LethalHint.mode).toBe('battle_pact');
      expect(stage2LethalHint.highlightAction).toBe('pact');
      expect(stage2LethalHint.text).not.toContain('[2]');
      expect(stage2LethalHint.text).not.toContain('苔蚀兽');
      expect(stage2LethalHint.text).not.toContain('再结契更稳');

      // 1b. Stage 1 (chanceBp < 4000) also skips lethalRisk: true bench ally when active is living
      const stage1Base = withBattleOverrides(battle, {
        activeIndex: 0,
        activeCharge: 0,
        foeWeakness: 0,
        foeElement: 'water',
        chanceBp: 2400,
        conditionMet: true,
      });
      const stage1LethalVm: UiViewModel = {
        ...stage1Base.snapshot,
        party: stage1Base.snapshot.party.map((u, idx) =>
          idx === 1 ? { ...u, switchForecast: lethalForecast } : u,
        ),
        battle: stage1Base.snapshot.battle
          ? {
              ...stage1Base.snapshot.battle,
              allies: stage1Base.snapshot.battle.allies.map((u, idx) =>
                idx === 1 ? { ...u, switchForecast: lethalForecast } : u,
              ),
            }
          : null,
      };
      const stage1LethalHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(stage1Base.state, stage1LethalVm, 0, false, CONTENT_PACK),
        'Stage 1 lethal bench switch skipped',
      );
      expect(stage1LethalHint.mode).toBe('battle_attack');
      expect(stage1LethalHint.text).not.toContain('苔蚀兽');

      // 2. Exhausted pact attempts via bindingView.attemptsRemaining === 0 -> MUST return null (never pulse disabled [P])
      const exhaustedVm: UiViewModel = {
        ...stage2Base.snapshot,
        battle: stage2Base.snapshot.battle
          ? {
              ...stage2Base.snapshot.battle,
              binding: stage2Base.snapshot.battle.binding
                ? { ...stage2Base.snapshot.battle.binding, attemptsRemaining: 0 }
                : null,
            }
          : null,
      };
      expect(
        resolveExploreOnboardingHint(stage2Base.state, exhaustedVm, 0, false, CONTENT_PACK),
      ).toBeNull();

      // 3. Exhausted pact attempts via state.battle.pactAttempts >= maxPactAttempts (even with snapshot.battle === null)
      const exhaustedState: RunState = {
        ...stage2Base.state,
        battle: {
          ...stage2Base.state.battle!,
          pactAttempts: 3,
          maxPactAttempts: 3,
        },
      };
      expect(
        resolveExploreOnboardingHint(
          exhaustedState,
          { ...stage2Base.snapshot, battle: null },
          0,
          false,
          CONTENT_PACK,
        ),
      ).toBeNull();

      // 4. maxPactAttempts === 0 -> MUST return null
      const zeroMaxState: RunState = {
        ...stage2Base.state,
        battle: {
          ...stage2Base.state.battle!,
          pactAttempts: 0,
          maxPactAttempts: 0,
        },
      };
      expect(
        resolveExploreOnboardingHint(
          zeroMaxState,
          { ...stage2Base.snapshot, battle: null },
          0,
          false,
          CONTENT_PACK,
        ),
      ).toBeNull();
    });

    it('[R1 P1-3] clamps negative/fractional stats and returns null on Floor 1 explore when party is empty or all-fainted', () => {
      const base = makeFreshExploreRun();
      const battle = walkIntoFirstBattle();

      // 1. Negative & fractional battlesWon (-1, 0.5) must stay in battlesWon === 0 branch (NOT 已克首敌！)
      for (const badWins of [-1, 0.5]) {
        const exp = withExploreOverrides(base, {
          stepsTaken: 10,
          battlesWon: badWins,
          pactsAttempted: -2,
          pactsSucceeded: -1,
          pactedSpeciesCount: -3,
          telemetry: { remainingRoamers: 2, stairsStatus: 'undiscovered' },
        });
        const expHint = assertCleanOnboardingHint(
          resolveExploreOnboardingHint(exp.state, exp.snapshot, 0, false, CONTENT_PACK),
          `explore bad battlesWon=${badWins}`,
        );
        expect(expHint.stepTag).toBe('夜墟探路 · 1/4');
        expect(expHint.text).not.toContain('已克首敌');

        const bat = withBattleOverrides(battle, {
          battlesWon: badWins,
          foeWeakness: 0,
          chanceBp: 2400,
        });
        const batHint = assertCleanOnboardingHint(
          resolveExploreOnboardingHint(bat.state, bat.snapshot, 0, false, CONTENT_PACK),
          `battle bad battlesWon=${badWins}`,
        );
        expect(batHint.stepTag).toBe('首战指引 · 2/2');
      }

      // 2. Empty party on Floor 1 explore standing on unlocked stairs -> MUST return null (avoid gameover coaching!)
      const emptyParty = withExploreOverrides(base, {
        stepsTaken: 10,
        partyMembers: [],
        playerPos: base.dungeon.stairsPos,
        stairsUnlocked: true,
        stairsExplored: true,
        telemetry: { stairsStatus: 'unlocked' },
      });
      expect(
        resolveExploreOnboardingHint(emptyParty.state, emptyParty.snapshot, 0, false, CONTENT_PACK),
      ).toBeNull();

      // 3. All-fainted party on Floor 1 explore standing on unlocked stairs -> MUST return null!
      const faintedParty = withExploreOverrides(base, {
        stepsTaken: 10,
        partyMembers: base.party.members.map((m) => ({ ...m, hp: 0 })),
        playerPos: base.dungeon.stairsPos,
        stairsUnlocked: true,
        stairsExplored: true,
        telemetry: { stairsStatus: 'unlocked' },
      });
      expect(
        resolveExploreOnboardingHint(
          faintedParty.state,
          faintedParty.snapshot,
          0,
          false,
          CONTENT_PACK,
        ),
      ).toBeNull();
    });

    it('[R1 P2-1] sanitizes rare bondConditionLabel and highlights castable strip_shield skill when primaryFoe.shield > 0', () => {
      const battle = walkIntoFirstBattle();

      // 1. Duplicated prefix + outer parens -> cleaned cleanly without duplication
      const dupCond = withBattleOverrides(battle, {
        foeWeakness: 1,
        chanceBp: 5200,
        conditionMet: false,
        bondConditionLabel: '（稀有结契条件：需先击破其护盾）',
      });
      const dupHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(dupCond.state, dupCond.snapshot, 0, false, CONTENT_PACK),
        'duplicated bondConditionLabel',
      );
      expect(dupHint.text).toContain('此兽有稀有结契条件（需先击破其护盾）');
      expect(dupHint.text).not.toContain('（（');
      expect(dupHint.text.match(/稀有结契条件/g)?.length).toBe(1);

      // 2. Control chars & newlines stripped/collapsed cleanly
      const ctrlCond = withBattleOverrides(battle, {
        foeWeakness: 1,
        chanceBp: 5200,
        conditionMet: false,
        bondConditionLabel: '需先\n击破\t其护盾\u0007',
      });
      const ctrlHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(ctrlCond.state, ctrlCond.snapshot, 0, false, CONTENT_PACK),
        'control char bondConditionLabel',
      );
      expect(ctrlHint.text).not.toMatch(/[\u0000-\u001F\u007F]/);
      expect(ctrlHint.text).toContain('需先 击破 其护盾');

      // 3. Sentinels ('undefined', 'NaN', 'null') and overlong > 28 chars fall back cleanly
      for (const badLabel of [
        'undefined',
        'NaN',
        'null',
        'NULL',
        '需先在三回合内连续三次以五行克制并击碎目标全部护盾后再完成结契测试超长文案',
      ]) {
        const badCond = withBattleOverrides(battle, {
          foeWeakness: 1,
          chanceBp: 5200,
          conditionMet: false,
          bondConditionLabel: badLabel,
        });
        const badHint = assertCleanOnboardingHint(
          resolveExploreOnboardingHint(badCond.state, badCond.snapshot, 0, false, CONTENT_PACK),
          `sentinel/overlong label=${badLabel.slice(0, 12)}`,
        );
        expect(badHint.text).toContain('先达成左侧条件');
        expect(badHint.text).not.toContain('null');
      }

      // 4. primaryFoe.shield > 0 + shield-break condition + castable [K] strip_shield skill -> highlights 'skill1'
      const foe0 = battle.battle!.enemies[0]!;
      const shieldedBattleState: RunState = {
        ...battle,
        party: {
          ...battle.party,
          activeIndex: 0,
          members: battle.party.members.map((m, idx) =>
            idx === 0
              ? {
                  ...m,
                  charge: 2,
                  skillIds: ['echo_bell', 'corrode_dissolve', 'probe_weakness'],
                }
              : m,
          ),
        },
        battle: {
          ...battle.battle!,
          turn: 2,
          enemies: battle.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, shield: 14, weakness: 1, hp: Math.max(1, foe0.maxHp - 5) } : e,
          ),
          pactTargetUid: foe0.uid,
          pactFactors: {
            ...battle.battle!.pactFactors,
            chanceBp: 5200,
            conditionMet: false,
          },
        },
      };
      const baseShieldVm = projectRunStateToViewModel(shieldedBattleState, {
        content: CONTENT_PACK,
      });
      const shieldVm: UiViewModel = {
        ...baseShieldVm,
        battle: baseShieldVm.battle
          ? {
              ...baseShieldVm.battle,
              binding: baseShieldVm.battle.binding
                ? {
                    ...baseShieldVm.battle.binding,
                    conditionMet: false,
                    bondConditionLabel: '需先击破其护盾',
                  }
                : null,
            }
          : null,
      };
      const stripHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(shieldedBattleState, shieldVm, 0, false, CONTENT_PACK),
        'shielded unmet condition highlights [K] strip_shield',
      );
      expect(stripHint.mode).toBe('battle_attack');
      expect(stripHint.highlightAction).toBe('skill1');
    });

    it('[R1 P2-2] avoids duplicate active-skill scan in Stage 2 and zero-alloc relics check on Floor 1 explore', () => {
      const battle = walkIntoFirstBattle();
      const stage2 = withBattleOverrides(battle, {
        activeIndex: 0, // echo_eave at charge 0 -> active has no castable weakness, bench [2] does
        activeCharge: 0,
        foeWeakness: 0,
        foeElement: 'water',
        chanceBp: 4600,
        conditionMet: true,
      });
      let activeSkillsReads = 0;
      const origActiveAlly = stage2.snapshot.battle!.allies[0]!;
      const origSkills = origActiveAlly.skills;
      const trackedActiveAlly = {
        ...origActiveAlly,
        get skills() {
          activeSkillsReads += 1;
          return origSkills;
        },
      };
      const trackedVm: UiViewModel = {
        ...stage2.snapshot,
        battle: {
          ...stage2.snapshot.battle!,
          allies: [trackedActiveAlly, ...stage2.snapshot.battle!.allies.slice(1)],
        },
      };
      const hint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(stage2.state, trackedVm, 0, false, CONTENT_PACK),
        'Stage 2 single active skill scan',
      );
      expect(hint.mode).toBe('battle_pact');
      expect(hint.text).toContain('苔蚀兽');
      // With ContentPack present, resolveActiveWeaknessSkillsForUnit reads activeView.skills once (no duplicate scan in bench search)
      expect(activeSkillsReads).toBe(1);

      const src = fs.readFileSync(
        path.resolve(WORKTREE_ROOT, 'src/scenes/sceneHelpers.ts'),
        'utf8',
      );
      expect(src).not.toContain('state.relics.filter((relic) => relic != null).length');
    });

    it('[R1 P2-3] skips back-row weakness skills on front-row primaryFoe with living back foe, gates maxFloors <= 1 copy, and ignores primitive encounters', () => {
      // 1. Back-row weakness skill (`echo_pluck` 焦弦惊尾) with living back-row enemy vs front-row primaryFoe
      const backSkillRun = createRun(20261128, {
        starterParty: [
          { speciesId: 'echo_string' }, // [J] echo_pluck (rowTarget: 'back', applies weakness)
          { speciesId: 'ember_phosphor' }, // [J] ember_wisp (rowTarget: 'back', applies weakness)
          { speciesId: 'ember_candle' },
        ],
        content: CONTENT_PACK,
      });
      let backBattle = backSkillRun;
      const dirs: readonly Direction[] = ['up', 'right', 'down', 'left'];
      for (let i = 0; i < 120 && backBattle.phase !== 'battle'; i += 1) {
        backBattle = step(backBattle, { type: 'move', dir: dirs[Math.floor(i / 4) % dirs.length]! }, CONTENT_PACK);
      }
      expect(backBattle.phase).toBe('battle');
      const templateFoe = backBattle.battle!.enemies[0]!;
      const frontFoe = {
        ...templateFoe,
        uid: 'foe_front',
        row: 'front' as const,
        hp: Math.max(1, templateFoe.maxHp - 10),
        weakness: 0,
      };
      const backFoe = {
        ...templateFoe,
        uid: 'foe_back',
        row: 'back' as const,
        hp: Math.max(1, templateFoe.maxHp - 5),
        weakness: 0,
      };
      const dualRowState: RunState = {
        ...backBattle,
        party: { ...backBattle.party, activeIndex: 0 },
        battle: {
          ...backBattle.battle!,
          turn: 2,
          enemies: [frontFoe, backFoe],
          pactTargetUid: frontFoe.uid,
          pactFactors: {
            ...backBattle.battle!.pactFactors,
            weakness: 0,
            chanceBp: 4600,
            conditionMet: true,
          },
        },
      };
      const dualRowVmBase = projectRunStateToViewModel(dualRowState, { content: CONTENT_PACK });
      const dualRowVm: UiViewModel = {
        ...dualRowVmBase,
        battle: dualRowVmBase.battle
          ? {
              ...dualRowVmBase.battle,
              binding: dualRowVmBase.battle.binding
                ? { ...dualRowVmBase.battle.binding, chancePct: 46, conditionMet: true }
                : null,
            }
          : null,
      };
      const dualRowHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(dualRowState, dualRowVm, 0, false, CONTENT_PACK),
        'Stage 2 skips back-row echo_pluck & ember_wisp for front-row primaryFoe',
      );
      expect(dualRowHint.mode).toBe('battle_pact');
      expect(dualRowHint.highlightAction).toBe('pact');
      expect(dualRowHint.text).not.toContain('焦弦惊尾');
      expect(dualRowHint.text).not.toContain('寒磷掠影');

      // Once back-row enemy faints, echo_pluck spills over to front row -> coached normally!
      const singleFrontState: RunState = {
        ...dualRowState,
        battle: {
          ...dualRowState.battle!,
          enemies: [frontFoe, { ...backFoe, hp: 0 }],
        },
      };
      const singleFrontVmBase = projectRunStateToViewModel(singleFrontState, {
        content: CONTENT_PACK,
      });
      const singleFrontVm: UiViewModel = {
        ...singleFrontVmBase,
        battle: singleFrontVmBase.battle
          ? {
              ...singleFrontVmBase.battle,
              binding: singleFrontVmBase.battle.binding
                ? { ...singleFrontVmBase.battle.binding, chancePct: 46, conditionMet: true }
                : null,
            }
          : null,
      };
      const spilloverHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(singleFrontState, singleFrontVm, 0, false, CONTENT_PACK),
        'Stage 2 coaches echo_pluck once back foe fainted',
      );
      expect(spilloverHint.text).toContain('焦弦惊尾');

      // 2. maxFloors <= 1 gates 下探二层 / 全员升级 copy on Floor 1 explore
      const base = makeFreshExploreRun();
      const stairsPos = base.dungeon.stairsPos;
      const singleFloorCases = [
        withExploreOverrides(base, {
          maxFloors: 1,
          stepsTaken: 10,
          playerPos: stairsPos,
          stairsUnlocked: true,
          stairsExplored: true,
          telemetry: { stairsStatus: 'unlocked', remainingRoamers: 2 },
        }),
        withExploreOverrides(base, {
          maxFloors: 1,
          stepsTaken: 12,
          battlesWon: 1,
          pactsAttempted: 1,
          playerPos: stairsPos,
          stairsUnlocked: true,
          stairsExplored: true,
          telemetry: { stairsStatus: 'unlocked' },
        }),
        withExploreOverrides(base, {
          maxFloors: 1,
          stepsTaken: 15,
          battlesWon: 1,
          telemetry: { remainingRoamers: 0, stairsStatus: 'undiscovered' },
        }),
      ];
      for (const [idx, item] of singleFloorCases.entries()) {
        const hint = assertCleanOnboardingHint(
          resolveExploreOnboardingHint(item.state, item.snapshot, 0, false, CONTENT_PACK),
          `maxFloors=1 case ${idx}`,
        );
        expect(hint.text).not.toContain('下探二层');
        expect(hint.text).not.toContain('全员升级');
        expect(hint.text).toMatch(/通关出口|完成本夜探索/);
      }

      // 3. Primitive corrupt entries in encounters (e.g. [123, 'bad']) MUST NOT be counted as living roamers
      const primEnc = withExploreOverrides(base, {
        stepsTaken: 15,
        battlesWon: 1,
        encounters: [
          123 as unknown as RunState['dungeon']['encounters'][number],
          'bad' as unknown as RunState['dungeon']['encounters'][number],
          true as unknown as RunState['dungeon']['encounters'][number],
          null as unknown as RunState['dungeon']['encounters'][number],
        ],
        telemetry: {
          remainingRoamers: Number.NaN,
          stairsStatus: 'undiscovered',
        },
      });
      const primHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(primEnc.state, primEnc.snapshot, 0, false, CONTENT_PACK),
        'primitive encounters ignored',
      );
      expect(primHint.stepTag).toBe('石阶寻路 · 4/4');
      expect(primHint.stepTag).not.toBe('结契未试 · 3/4');
    });

    it('[R1 P2-4] clamps negative/fractional foeWeakness, out-of-range chancePct, and handles pactsSucceeded / pactedSpeciesCount post-pact explore', () => {
      const battle = walkIntoFirstBattle();

      // 1. Negative / fractional primaryFoe.weakness
      for (const weak of [-2, 0.7]) {
        const w = withBattleOverrides(battle, {
          activeIndex: 2,
          benchFainted: true,
          foeWeakness: weak,
          chanceBp: 4600,
          conditionMet: true,
        });
        const h = assertCleanOnboardingHint(
          resolveExploreOnboardingHint(w.state, w.snapshot, 0, false, CONTENT_PACK),
          `weakness=${weak}`,
        );
        expect(h.mode).toBe('battle_pact');
        expect(h.text).not.toContain('已现破绽');
      }
      const fracWeak = withBattleOverrides(battle, {
        foeWeakness: 1.9,
        chanceBp: 4800,
        conditionMet: true,
      });
      const fracHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(fracWeak.state, fracWeak.snapshot, 0, false, CONTENT_PACK),
        'weakness=1.9',
      );
      expect(fracHint.text).toContain('1 层虚弱破绽');

      // 2. Out-of-range chancePct (< 0 and > 100)
      const negChance = withBattleOverrides(battle, {
        activeIndex: 1,
        foeWeakness: 0,
        chanceBp: -1500,
        conditionMet: true,
      });
      const negChanceHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(negChance.state, negChance.snapshot, 0, false, CONTENT_PACK),
        'chancePct=-15',
      );
      expect(negChanceHint.mode).toBe('battle_attack');

      const overChance = withBattleOverrides(battle, {
        activeIndex: 1,
        foeWeakness: 0,
        chanceBp: 14500,
        conditionMet: true,
      });
      const overChanceHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(overChance.state, overChance.snapshot, 0, false, CONTENT_PACK),
        'chancePct=145',
      );
      expect(overChanceHint.mode).toBe('battle_pact');
      expect(overChanceHint.text).toContain('100%');
      expect(overChanceHint.text).not.toContain('冷苔润契');

      // 3. Post-pact explore via pactsSucceeded > 0 (with pactsAttempted: 0) & pactedSpeciesCount > members.length
      const base = makeFreshExploreRun();
      const bySucceeded = withExploreOverrides(base, {
        stepsTaken: 14,
        battlesWon: 1,
        pactsAttempted: 0,
        pactsSucceeded: 1,
        telemetry: { remainingRoamers: 2, stairsStatus: 'undiscovered' },
      });
      expect(
        resolveExploreOnboardingHint(
          bySucceeded.state,
          bySucceeded.snapshot,
          0,
          false,
          CONTENT_PACK,
        ),
      ).toBeNull();

      const byCodex = withExploreOverrides(base, {
        stepsTaken: 14,
        battlesWon: 1,
        pactsAttempted: 0,
        pactsSucceeded: 0,
        pactedSpeciesCount: base.party.members.length + 1,
        telemetry: { remainingRoamers: 2, stairsStatus: 'undiscovered' },
      });
      expect(
        resolveExploreOnboardingHint(byCodex.state, byCodex.snapshot, 0, false, CONTENT_PACK),
      ).toBeNull();
    });

    it('[ONB-AUD-12] guards sparse null slots in unitView.skills (weakness + strip_shield) and foe.statuses in buildBackFoeMiniTokens', () => {
      const battle = walkIntoFirstBattle();
      const baseVm = projectRunStateToViewModel(battle, { content: CONTENT_PACK });

      // 1. Sparse unitView.skills = [null, slot] through weakness resolution (with AND without CONTENT_PACK)
      const sparseSkillsVm: UiViewModel = {
        ...baseVm,
        party: baseVm.party.map((u) => ({
          ...u,
          skills: [
            null as unknown as NonNullable<typeof u.skills>[number],
            ...(u.skills ?? []).slice(0, 2),
          ],
        })),
        battle: baseVm.battle
          ? {
              ...baseVm.battle,
              allies: baseVm.battle.allies.map((u) => ({
                ...u,
                skills: [
                  null as unknown as NonNullable<typeof u.skills>[number],
                  ...(u.skills ?? []).slice(0, 2),
                ],
              })),
            }
          : null,
      };
      expect(() =>
        resolveExploreOnboardingHint(battle, sparseSkillsVm, 0, false, CONTENT_PACK),
      ).not.toThrow();
      expect(() =>
        resolveExploreOnboardingHint(battle, sparseSkillsVm, 0, false, undefined),
      ).not.toThrow();
      expect(() =>
        findWeaknessBenchAllyWithRisk(battle, sparseSkillsVm, CONTENT_PACK),
      ).not.toThrow();
      expect(() =>
        findWeaknessBenchAllyWithRisk(battle, sparseSkillsVm, undefined),
      ).not.toThrow();

      // 2. Sparse unitView.skills = [null, slot] through strip_shield resolution (boss tactical coach with AND without CONTENT_PACK)
      const foe0 = battle.battle!.enemies[0]!;
      const bossBattleState: RunState = {
        ...battle,
        battle: {
          ...battle.battle!,
          isBoss: true,
          enemies: [{ ...foe0, shield: 18, maxHp: 120, hp: 120 }],
        },
      };
      expect(() =>
        resolveBossBattleTacticalHint(bossBattleState, sparseSkillsVm, CONTENT_PACK),
      ).not.toThrow();
      expect(() =>
        resolveBossBattleTacticalHint(bossBattleState, sparseSkillsVm, undefined),
      ).not.toThrow();

      // 3. Sparse foe.statuses = [null, invalid, valid] in buildBackFoeMiniTokens
      const tokens = buildBackFoeMiniTokens({
        weakness: 1,
        statuses: [
          null as unknown as NonNullable<UiViewModel['party'][number]['statuses']>[number],
          undefined as unknown as NonNullable<UiViewModel['party'][number]['statuses']>[number],
          {
            id: 'corrode',
            shortLabel: null as unknown as string,
            stacks: 2,
            duration: 2,
            tone: 'corrode',
          },
          { id: 'seal', shortLabel: '印', stacks: 3, duration: 2, tone: 'seal' },
        ],
      });
      expect(tokens.map((t) => t.text)).toEqual(['弱1', '印3↓']);
    });

    it('[AUD-c7395be7 #1a] guards sparse content.species in resolveExploreOnboardingHint (conditionMet: false)', () => {
      const battle = walkIntoFirstBattle();
      const sparseSpeciesPack: ContentPack = {
        ...CONTENT_PACK,
        species: [
          null as unknown as ContentPack['species'][number],
          undefined as unknown as ContentPack['species'][number],
          ...CONTENT_PACK.species,
        ],
      };

      const rareCase = withBattleOverrides(battle, {
        foeWeakness: 0,
        conditionMet: false,
        bondConditionLabel: '先击碎护盾',
      });
      const rareHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(rareCase.state, rareCase.snapshot, 0, false, sparseSpeciesPack),
        'sparse species in resolveExploreOnboardingHint',
      );
      expect(rareHint.mode).toBe('battle_attack');
    });

    it('[AUD-c7395be7 #1a-boss] guards sparse content.species in resolveBossBattleTacticalHint', () => {
      const battle = walkIntoFirstBattle();
      const sparseSpeciesPack: ContentPack = {
        ...CONTENT_PACK,
        species: [
          null as unknown as ContentPack['species'][number],
          undefined as unknown as ContentPack['species'][number],
          ...CONTENT_PACK.species,
        ],
      };

      const foe0 = battle.battle!.enemies[0]!;
      const bossState: RunState = {
        ...battle,
        battle: {
          ...battle.battle!,
          isBoss: true,
          enemies: [{ ...foe0, row: 'front', shield: 20, maxHp: 120, hp: 120 }],
        },
      };
      const bossVm = projectRunStateToViewModel(bossState, { content: CONTENT_PACK });
      const bossHint = assertCleanOnboardingHint(
        resolveBossBattleTacticalHint(bossState, bossVm, sparseSpeciesPack),
        'sparse species in resolveBossBattleTacticalHint',
      );
      expect(bossHint.stepTag).toBe('镇守破盾');
    });

    it('[AUD-c7395be7 #1b] guards sparse content.species in findWeaknessBenchAllyInternal', () => {
      const battle = walkIntoFirstBattle();
      const sparseSpeciesPack: ContentPack = {
        ...CONTENT_PACK,
        species: [
          null as unknown as ContentPack['species'][number],
          undefined as unknown as ContentPack['species'][number],
          ...CONTENT_PACK.species,
        ],
      };

      const benchCase = withBattleOverrides(battle, {
        activeIndex: 0, // echo_eave (no immediate weakness skill) while slot 2 is corrode_moss
        foeWeakness: 0,
        chanceBp: 3000,
        conditionMet: true,
      });
      const activeUid = benchCase.state.party.members[0]!.uid;
      const strippedBenchVm: UiViewModel = {
        ...benchCase.snapshot,
        party: benchCase.snapshot.party.filter((u) => u.instanceId === activeUid),
        battle: benchCase.snapshot.battle
          ? {
              ...benchCase.snapshot.battle,
              allies: benchCase.snapshot.battle.allies.filter((u) => u.instanceId === activeUid),
            }
          : null,
      };
      const benchAlly = findWeaknessBenchAllyWithRisk(
        benchCase.state,
        strippedBenchVm,
        sparseSpeciesPack,
      );
      expect(benchAlly).not.toBeNull();
      expect(benchAlly!.slotNumber).toBe(2);
      expect(benchAlly!.name).toBe('苔蚀兽');
    });

    it('[AUD-c7395be7 #1c] blocks Object.prototype leakage in STATUS_DISPLAY_LABELS (statusId=toString) and WUXING_COUNTER_BY_DEFENDER (element=toString)', () => {
      const battle = walkIntoFirstBattle();
      const foe0 = battle.battle!.enemies[0]!;
      const baseCase = withBattleOverrides(battle, {
        foeWeakness: 0,
        chanceBp: 2800,
        conditionMet: true,
      });

      // (c1) prototype key statusId: 'toString' in STATUS_DISPLAY_LABELS must NOT leak 'function toString()'
      const protoStacksSkill: SkillDef = {
        id: 'audit_proto_stacks_weak',
        name: '幽契叠弱',
        description: '需前置层数方可施加虚弱。',
        element: 'water',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'apply_weakness',
        power: 8,
        weaknessStacks: 1,
        cost: { type: 'stacks', statusId: 'toString', amount: 2, from: 'self' },
      };
      const protoPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, protoStacksSkill],
      };
      const protoActive = {
        ...battle.party.members[0]!,
        skillIds: ['audit_proto_stacks_weak'],
        statuses: [],
      };
      const protoBattleState: RunState = {
        ...baseCase.state,
        party: {
          ...baseCase.state.party,
          activeIndex: 0,
          members: [
            protoActive,
            ...baseCase.state.party.members.slice(1).map((m) => ({ ...m, hp: 0 })),
          ],
        },
        battle: {
          ...baseCase.state.battle!,
          pactFactors: {
            ...baseCase.state.battle!.pactFactors,
            chanceBp: 2800,
            conditionMet: true,
          },
        },
      };
      const protoVmBase = projectRunStateToViewModel(protoBattleState, { content: protoPack });
      const protoVm: UiViewModel = {
        ...protoVmBase,
        battle: protoVmBase.battle
          ? {
              ...protoVmBase.battle,
              binding: protoVmBase.battle.binding
                ? {
                    ...protoVmBase.battle.binding,
                    chancePct: 28,
                    conditionMet: true,
                  }
                : null,
            }
          : null,
      };
      const protoHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(protoBattleState, protoVm, 0, false, protoPack),
        'prototype key in STATUS_DISPLAY_LABELS',
      );
      expect(protoHint.text).toContain('前置状态');
      expect(protoHint.text).not.toContain('toString');
      expect(protoHint.text).not.toContain('function');

      // (c2) prototype key element: 'toString' / '__proto__' / 'constructor' in WUXING_COUNTER_BY_DEFENDER
      for (const badElement of ['toString', '__proto__', 'constructor'] as const) {
        const protoBossState: RunState = {
          ...battle,
          battle: {
            ...battle.battle!,
            isBoss: true,
            enemies: [
              {
                ...foe0,
                row: 'front',
                shield: 0,
                maxHp: 120,
                hp: 120,
                element: badElement as unknown as typeof foe0.element,
              },
            ],
            bossState: {
              archetypeId: 'f3_abyss',
              bossUid: foe0.uid,
              phase: 1,
              maxPhases: 2,
              phaseThresholdsBp: [5000],
              turnsSinceCharge: 0,
              summonCount: 0,
              charge: {
                ultimateId: 'abyss_deluge',
                element: 'water',
                targetRow: 'front',
                basePower: 30,
                pierceShield: false,
                remainingTurns: 1,
                totalTurns: 2,
                interruptKinds: ['counter_element'],
                backlashDamageBp: 1500,
                backlashWeakness: 2,
                backlashVulnerable: 1,
              },
            },
          },
        };
        const protoBossVm = projectRunStateToViewModel(protoBossState, { content: CONTENT_PACK });
        const protoBossHint = assertCleanOnboardingHint(
          resolveBossBattleTacticalHint(protoBossState, protoBossVm, CONTENT_PACK),
          `prototype key ${badElement} in WUXING_COUNTER_BY_DEFENDER`,
        );
        expect(protoBossHint.text).toContain('水行');
        expect(protoBossHint.text).not.toContain(badElement);
        expect(protoBossHint.text).not.toContain('function');
      }
    });

    it('[AUD-c7395be7 #2a] fails closed on truncated dungeon.explored=[] (never spoils unexplored stairs)', () => {
      const base = makeFreshExploreRun();
      const stairsPos = base.dungeon.stairsPos;
      expect(stairsPos).not.toBeNull();
      const farPlayerPos = {
        x: stairsPos!.x === 0 ? 1 : 0,
        y: stairsPos!.y === 0 ? 1 : 0,
      };
      const basePostWin = withExploreOverrides(base, {
        stepsTaken: 16,
        battlesWon: 1,
        playerPos: farPlayerPos,
        stairsUnlocked: true,
        stairsExplored: true,
        telemetry: {
          remainingRoamers: 0,
          discoveredUnclaimedRelics: 0,
          discoveredUnclaimedSanctuaries: 0,
          stairsStatus: 'unlocked',
        },
      });
      const truncHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(
          {
            ...basePostWin.state,
            dungeon: { ...basePostWin.state.dungeon, explored: [] },
          },
          basePostWin.snapshot,
          0,
          false,
          CONTENT_PACK,
        ),
        'truncated dungeon.explored=[]',
      );
      expect(truncHint.stepTag).toBe('石阶寻路 · 4/4');
      expect(truncHint.stepTag).not.toBe('石阶下探 · 4/4');
      expect(truncHint.text).not.toContain('石阶已启');

      const nearPlayerPos = {
        x: stairsPos!.x > 0 ? stairsPos!.x - 1 : stairsPos!.x + 1,
        y: stairsPos!.y,
      };
      const baseNear = withExploreOverrides(base, {
        stepsTaken: 10,
        battlesWon: 0,
        playerPos: nearPlayerPos,
        stairsUnlocked: true,
        stairsExplored: true,
        telemetry: {
          remainingRoamers: 2,
          discoveredUnclaimedRelics: 0,
          discoveredUnclaimedSanctuaries: 0,
          stairsStatus: 'unlocked',
        },
      });
      const nearHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(
          {
            ...baseNear.state,
            dungeon: { ...baseNear.state.dungeon, explored: [] },
          },
          baseNear.snapshot,
          0,
          false,
          CONTENT_PACK,
        ),
        'near stairs with dungeon.explored=[]',
      );
      expect(nearHint.stepTag).toBe('夜墟探路 · 1/4');
      expect(nearHint.stepTag).not.toBe('石阶下探 · 4/4');

      const baseOnStairs = withExploreOverrides(base, {
        stepsTaken: 16,
        battlesWon: 1,
        playerPos: stairsPos!,
        stairsUnlocked: true,
        stairsExplored: true,
        telemetry: {
          remainingRoamers: 0,
          discoveredUnclaimedRelics: 0,
          discoveredUnclaimedSanctuaries: 0,
          stairsStatus: 'unlocked',
        },
      });
      const standHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(
          {
            ...baseOnStairs.state,
            dungeon: { ...baseOnStairs.state.dungeon, explored: [] },
          },
          baseOnStairs.snapshot,
          0,
          false,
          CONTENT_PACK,
        ),
        'standing on stairs with dungeon.explored=[]',
      );
      expect(standHint.stepTag).toBe('石阶寻路 · 4/4');
      expect(standHint.text).not.toContain('已立于石阶');
    });

    it('[AUD-c7395be7 #2b] fails closed on invalid dungeon.width=0 with tracked explored array (never spoils unexplored stairs)', () => {
      const base = makeFreshExploreRun();
      const stairsPos = base.dungeon.stairsPos;
      expect(stairsPos).not.toBeNull();
      const farPlayerPos = {
        x: stairsPos!.x === 0 ? 1 : 0,
        y: stairsPos!.y === 0 ? 1 : 0,
      };
      const basePostWin = withExploreOverrides(base, {
        stepsTaken: 16,
        battlesWon: 1,
        playerPos: farPlayerPos,
        stairsUnlocked: true,
        stairsExplored: true,
        telemetry: {
          remainingRoamers: 0,
          discoveredUnclaimedRelics: 0,
          discoveredUnclaimedSanctuaries: 0,
          stairsStatus: 'unlocked',
        },
      });
      const widthHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(
          {
            ...basePostWin.state,
            dungeon: { ...basePostWin.state.dungeon, width: 0 },
          },
          basePostWin.snapshot,
          0,
          false,
          CONTENT_PACK,
        ),
        'invalid dungeon.width=0',
      );
      expect(widthHint.stepTag).toBe('石阶寻路 · 4/4');
      expect(widthHint.stepTag).not.toBe('石阶下探 · 4/4');
      expect(widthHint.text).not.toContain('石阶已启');

      const nearPlayerPos = {
        x: stairsPos!.x > 0 ? stairsPos!.x - 1 : stairsPos!.x + 1,
        y: stairsPos!.y,
      };
      const baseNear = withExploreOverrides(base, {
        stepsTaken: 10,
        battlesWon: 0,
        playerPos: nearPlayerPos,
        stairsUnlocked: true,
        stairsExplored: true,
        telemetry: {
          remainingRoamers: 2,
          discoveredUnclaimedRelics: 0,
          discoveredUnclaimedSanctuaries: 0,
          stairsStatus: 'unlocked',
        },
      });
      const nearHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(
          {
            ...baseNear.state,
            dungeon: { ...baseNear.state.dungeon, width: 0 },
          },
          baseNear.snapshot,
          0,
          false,
          CONTENT_PACK,
        ),
        'near stairs with dungeon.width=0',
      );
      expect(nearHint.stepTag).toBe('夜墟探路 · 1/4');
      expect(nearHint.stepTag).not.toBe('石阶下探 · 4/4');

      const baseOnStairs = withExploreOverrides(base, {
        stepsTaken: 16,
        battlesWon: 1,
        playerPos: stairsPos!,
        stairsUnlocked: true,
        stairsExplored: true,
        telemetry: {
          remainingRoamers: 0,
          discoveredUnclaimedRelics: 0,
          discoveredUnclaimedSanctuaries: 0,
          stairsStatus: 'unlocked',
        },
      });
      const standHint = assertCleanOnboardingHint(
        resolveExploreOnboardingHint(
          {
            ...baseOnStairs.state,
            dungeon: { ...baseOnStairs.state.dungeon, width: 0 },
          },
          baseOnStairs.snapshot,
          0,
          false,
          CONTENT_PACK,
        ),
        'standing on stairs with dungeon.width=0',
      );
      expect(standHint.stepTag).toBe('石阶寻路 · 4/4');
      expect(standHint.text).not.toContain('已立于石阶');
    });

    describe('[AUD-c7395be7 #3] Boss strip_shield skips single-target rowTarget=back when front Boss has living back-row add', () => {
      const backSnipeStripSkill: SkillDef = {
        id: 'audit_back_snipe_strip',
        name: '越排裂盾箭',
        description: '直击后排单体并剥除护盾。',
        element: 'metal',
        trigger: 'active',
        target: 'enemy_active',
        rowTarget: 'back',
        effect: 'strip_shield',
        power: 10,
        cost: { type: 'none', amount: 0 },
        effects: [
          { kind: 'damage', power: 10 },
          { kind: 'strip_shield', power: 18 },
        ],
      };
      const customPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, backSnipeStripSkill],
      };

      function buildBossStripScenario(opts: {
        readonly activeHasBackStrip: boolean;
        readonly benchHasBackStrip: boolean;
        readonly charging: boolean;
        readonly backAddAlive: boolean;
      }): { readonly state: RunState; readonly snapshot: UiViewModel } {
        const battle = walkIntoFirstBattle();
        const foe0 = battle.battle!.enemies[0]!;
        const frontBoss = {
          ...foe0,
          uid: 'boss_front_1',
          row: 'front' as const,
          element: 'metal' as const,
          maxHp: 140,
          hp: 140,
          shield: 24,
        };
        const backAdd = {
          ...foe0,
          uid: 'add_back_1',
          row: 'back' as const,
          element: 'metal' as const,
          maxHp: 50,
          hp: opts.backAddAlive ? 50 : 0,
          shield: 0,
        };
        const m0 = {
          ...battle.party.members[0]!,
          element: 'metal' as const,
          hp: battle.party.members[0]!.maxHp,
          skillIds: opts.activeHasBackStrip ? ['audit_back_snipe_strip'] : ['basic_strike'],
        };
        const m1 = {
          ...battle.party.members[1]!,
          element: 'metal' as const,
          hp: opts.benchHasBackStrip ? battle.party.members[1]!.maxHp : 0,
          skillIds: opts.benchHasBackStrip ? ['audit_back_snipe_strip'] : ['basic_strike'],
        };
        const m2 = {
          ...battle.party.members[2]!,
          hp: 0,
        };
        const state: RunState = {
          ...battle,
          party: {
            ...battle.party,
            activeIndex: 0,
            members: [m0, m1, m2],
          },
          battle: {
            ...battle.battle!,
            isBoss: true,
            brokenEnemyUids: [],
            enemyShieldBroken: false,
            pactTargetUid: frontBoss.uid,
            enemies: [frontBoss, backAdd],
            ...(opts.charging
              ? {
                  bossState: {
                    archetypeId: 'f3_abyss' as const,
                    bossUid: frontBoss.uid,
                    phase: 1 as const,
                    maxPhases: 2 as const,
                    phaseThresholdsBp: [5000],
                    turnsSinceCharge: 0,
                    summonCount: 1,
                    charge: {
                      ultimateId: 'abyss_deluge',
                      element: 'metal' as const,
                      targetRow: 'front' as const,
                      basePower: 30,
                      pierceShield: false,
                      remainingTurns: 2,
                      totalTurns: 2,
                      interruptKinds: ['shield_break' as const],
                      backlashDamageBp: 1500,
                      backlashWeakness: 2,
                      backlashVulnerable: 1,
                    },
                  },
                }
              : { bossState: undefined }),
          },
        };
        const snapshot = projectRunStateToViewModel(state, { content: customPack });
        return { state, snapshot };
      }

      it('Priority 0.5 charging Boss (shield_break): guides [Tab] lock (highlightAction=null) for active rowTarget=back strip_shield when back add is alive and fails closed when bindingView is null', () => {
        const scenario = buildBossStripScenario({
          activeHasBackStrip: true,
          benchHasBackStrip: false,
          charging: true,
          backAddAlive: true,
        });
        const hint = assertCleanOnboardingHint(
          resolveBossBattleTacticalHint(scenario.state, scenario.snapshot, customPack),
          'Priority 0.5 active back-row strip_shield',
        );
        expect(hint.stepTag).toBe('蓄力打断');
        expect(hint.highlightAction).toBeNull();
        expect(hint.text).toContain('先按 [Tab] 锁定镇守');
        expect(hint.text).toContain('越排裂盾箭');

        const nullBindingSnapshot: UiViewModel = {
          ...scenario.snapshot,
          battle: scenario.snapshot.battle ? { ...scenario.snapshot.battle, binding: null } : null,
        };
        const nullHint = assertCleanOnboardingHint(
          resolveBossBattleTacticalHint(scenario.state, nullBindingSnapshot, customPack),
          'Priority 0.5 active back-row strip_shield null binding',
        );
        expect(nullHint.highlightAction).toBeNull();
        expect(nullHint.text).not.toContain('越排裂盾箭');
      });

      it('Priority 0.5 charging Boss (shield_break): guides [Tab] lock (highlightAction=null) for bench rowTarget=back strip_shield when back add is alive and fails closed when bindingView is null', () => {
        const scenario = buildBossStripScenario({
          activeHasBackStrip: false,
          benchHasBackStrip: true,
          charging: true,
          backAddAlive: true,
        });
        const hint = assertCleanOnboardingHint(
          resolveBossBattleTacticalHint(scenario.state, scenario.snapshot, customPack),
          'Priority 0.5 bench back-row strip_shield',
        );
        expect(hint.stepTag).toBe('蓄力打断');
        expect(hint.highlightAction).toBeNull();
        expect(hint.text).toContain('切出');
        expect(hint.text).toContain('后按 [Tab] 锁定镇守，');
        expect(hint.text).toContain('越排裂盾箭');

        const nullBindingSnapshot: UiViewModel = {
          ...scenario.snapshot,
          battle: scenario.snapshot.battle ? { ...scenario.snapshot.battle, binding: null } : null,
        };
        const nullHint = assertCleanOnboardingHint(
          resolveBossBattleTacticalHint(scenario.state, nullBindingSnapshot, customPack),
          'Priority 0.5 bench back-row strip_shield null binding',
        );
        expect(nullHint.highlightAction).toBeNull();
        expect(nullHint.text).not.toContain('越排裂盾箭');
        expect(nullHint.text).not.toContain('切出');
      });

      it('Priority 1 intact Boss shield: guides [Tab] lock (highlightAction=null) for active rowTarget=back strip_shield when back add is alive and fails closed when bindingView is null', () => {
        const scenario = buildBossStripScenario({
          activeHasBackStrip: true,
          benchHasBackStrip: false,
          charging: false,
          backAddAlive: true,
        });
        const hint = assertCleanOnboardingHint(
          resolveBossBattleTacticalHint(scenario.state, scenario.snapshot, customPack),
          'Priority 1 active back-row strip_shield',
        );
        expect(hint.stepTag).toBe('镇守破盾');
        expect(hint.highlightAction).toBeNull();
        expect(hint.text).toContain('先按 [Tab] 锁定镇守');
        expect(hint.text).toContain('越排裂盾箭');

        const nullBindingSnapshot: UiViewModel = {
          ...scenario.snapshot,
          battle: scenario.snapshot.battle ? { ...scenario.snapshot.battle, binding: null } : null,
        };
        const nullHint = assertCleanOnboardingHint(
          resolveBossBattleTacticalHint(scenario.state, nullBindingSnapshot, customPack),
          'Priority 1 active back-row strip_shield null binding',
        );
        expect(nullHint.highlightAction).toBeNull();
        expect(nullHint.text).not.toContain('越排裂盾箭');
      });

      it('Priority 1 intact Boss shield: guides [Tab] lock (highlightAction=null) for bench rowTarget=back strip_shield when back add is alive and fails closed when bindingView is null', () => {
        const scenario = buildBossStripScenario({
          activeHasBackStrip: false,
          benchHasBackStrip: true,
          charging: false,
          backAddAlive: true,
        });
        const hint = assertCleanOnboardingHint(
          resolveBossBattleTacticalHint(scenario.state, scenario.snapshot, customPack),
          'Priority 1 bench back-row strip_shield',
        );
        expect(hint.stepTag).toBe('镇守破盾');
        expect(hint.highlightAction).toBeNull();
        expect(hint.text).toContain('切出');
        expect(hint.text).toContain('后按 [Tab] 锁定镇守，');
        expect(hint.text).toContain('越排裂盾箭');

        const nullBindingSnapshot: UiViewModel = {
          ...scenario.snapshot,
          battle: scenario.snapshot.battle ? { ...scenario.snapshot.battle, binding: null } : null,
        };
        const nullHint = assertCleanOnboardingHint(
          resolveBossBattleTacticalHint(scenario.state, nullBindingSnapshot, customPack),
          'Priority 1 bench back-row strip_shield null binding',
        );
        expect(nullHint.highlightAction).toBeNull();
        expect(nullHint.text).not.toContain('越排裂盾箭');
        expect(nullHint.text).not.toContain('切出');
      });

      it('control: recommends rowTarget=back strip_shield (active & bench) once back-row add is defeated', () => {
        const p05Control = buildBossStripScenario({
          activeHasBackStrip: true,
          benchHasBackStrip: false,
          charging: true,
          backAddAlive: false,
        });
        const p05Hint = assertCleanOnboardingHint(
          resolveBossBattleTacticalHint(p05Control.state, p05Control.snapshot, customPack),
          'Priority 0.5 control (no living back add)',
        );
        expect(p05Hint.text).toContain('越排裂盾箭');

        const p1Control = buildBossStripScenario({
          activeHasBackStrip: false,
          benchHasBackStrip: true,
          charging: false,
          backAddAlive: false,
        });
        const p1Hint = assertCleanOnboardingHint(
          resolveBossBattleTacticalHint(p1Control.state, p1Control.snapshot, customPack),
          'Priority 1 control bench (no living back add)',
        );
        expect(p1Hint.text).toContain('越排裂盾箭');
        expect(p1Hint.text).toContain('切出');
      });
    });

    describe('[AUD-4b879820 S1] Direct regression tests for Findings #2-#6 in sceneHelpers.ts', () => {
      it('[AUD-4b879820 #2] Run-1 Boss battle returns null (never falls through to 首战指引) when resolveBossBattleTacticalHint returns null', () => {
        const battle = walkIntoFirstBattle();
        const foe0 = battle.battle!.enemies[0]!;
        const frontBoss = {
          ...foe0,
          uid: 'audit_boss_front',
          row: 'front' as const,
          shield: 0,
          maxHp: 140,
          hp: 100,
          weakness: 0,
        };
        const backAdd = {
          ...foe0,
          uid: 'audit_add_back',
          row: 'back' as const,
          shield: 0,
          maxHp: 60,
          hp: 60,
          weakness: 0,
        };
        const bossState: RunState = {
          ...battle,
          floor: 1,
          stats: {
            ...battle.stats,
            battlesWon: 0,
            pactsAttempted: 0,
            pactsSucceeded: 0,
          },
          battle: {
            ...battle.battle!,
            isBoss: true,
            brokenEnemyUids: [],
            enemyShieldBroken: false,
            enemies: [frontBoss, backAdd],
            pactTargetUid: backAdd.uid,
            bossState: {
              archetypeId: 'f3_abyss',
              bossUid: frontBoss.uid,
              phase: 1,
              maxPhases: 2,
              phaseThresholdsBp: [5000],
              turnsSinceCharge: 0,
              summonCount: 1,
              charge: null,
            },
            pactFactors: {
              ...battle.battle!.pactFactors,
              weakness: 0,
              chanceBp: 2400,
              conditionMet: true,
            },
          },
        };
        const baseVm = projectRunStateToViewModel(bossState, { content: CONTENT_PACK });
        const bossVm: UiViewModel = {
          ...baseVm,
          battle: baseVm.battle
            ? {
                ...baseVm.battle,
                binding: baseVm.battle.binding
                  ? { ...baseVm.battle.binding, targetInstanceId: backAdd.uid }
                  : null,
              }
            : null,
        };

        // Precondition: Boss tactical coach itself returns null here
        expect(resolveBossBattleTacticalHint(bossState, bossVm, CONTENT_PACK)).toBeNull();
        // #2: resolveExploreOnboardingHint MUST NOT fall through to Run-1 non-boss 首战指引 · 2/2
        expect(resolveExploreOnboardingHint(bossState, bossVm, 0, false, CONTENT_PACK)).toBeNull();
      });

      it('[AUD-4b879820 #3a] resolveBossBattleTacticalHint survives undefined boss.speciesId without TypeError', () => {
        const battle = walkIntoFirstBattle();
        const foe0 = battle.battle!.enemies[0]!;
        const makeShieldedBossState = (speciesId: string): RunState => ({
          ...battle,
          battle: {
            ...battle.battle!,
            isBoss: true,
            brokenEnemyUids: [],
            enemyShieldBroken: false,
            enemies: [
              {
                ...foe0,
                uid: 'audit_boss_name',
                speciesId,
                row: 'front',
                shield: 24,
                maxHp: 140,
                hp: 140,
              },
            ],
            pactTargetUid: 'audit_boss_name',
          },
        });
        const undefSpeciesState = makeShieldedBossState(undefined as unknown as string);
        const baseVm = projectRunStateToViewModel(makeShieldedBossState(foe0.speciesId), {
          content: CONTENT_PACK,
        });
        const emptyNameVm: UiViewModel = {
          ...baseVm,
          battle: baseVm.battle
            ? {
                ...baseVm.battle,
                foes: baseVm.battle.foes.map((f, idx) => (idx === 0 ? { ...f, name: '' } : f)),
              }
            : null,
        };
        let hintA: OnboardingHintView | null = null;
        expect(() => {
          hintA = resolveBossBattleTacticalHint(undefSpeciesState, emptyNameVm, CONTENT_PACK);
        }).not.toThrow();
        const cleanA = assertCleanOnboardingHint(hintA, '#3a undefined boss.speciesId');
        expect(cleanA.stepTag).toBe('镇守破盾');
        expect(cleanA.text).toContain('镇庭首领');
      });

      it('[AUD-4b879820 #3b] resolveBossBattleTacticalHint survives numeric snapshot.battle.foes[0].name without TypeError', () => {
        const battle = walkIntoFirstBattle();
        const foe0 = battle.battle!.enemies[0]!;
        const bossState: RunState = {
          ...battle,
          battle: {
            ...battle.battle!,
            isBoss: true,
            brokenEnemyUids: [],
            enemyShieldBroken: false,
            enemies: [
              {
                ...foe0,
                uid: 'audit_boss_name',
                row: 'front',
                shield: 24,
                maxHp: 140,
                hp: 140,
              },
            ],
            pactTargetUid: 'audit_boss_name',
          },
        };
        const baseVm = projectRunStateToViewModel(bossState, { content: CONTENT_PACK });
        const numericViewNameVm: UiViewModel = {
          ...baseVm,
          battle: baseVm.battle
            ? {
                ...baseVm.battle,
                foes: baseVm.battle.foes.map((f, idx) =>
                  idx === 0 ? { ...f, name: 123 as unknown as string } : f,
                ),
              }
            : null,
        };
        let hintB: OnboardingHintView | null = null;
        expect(() => {
          hintB = resolveBossBattleTacticalHint(bossState, numericViewNameVm, CONTENT_PACK);
        }).not.toThrow();
        const cleanB = assertCleanOnboardingHint(hintB, '#3b numeric foes[0].name');
        expect(cleanB.stepTag).toBe('镇守破盾');
      });

      it('[AUD-4b879820 #3c] resolveBossBattleTacticalHint survives numeric content.species[i].name (and triple-malformed names) without TypeError', () => {
        const battle = walkIntoFirstBattle();
        const foe0 = battle.battle!.enemies[0]!;
        const makeShieldedBossState = (speciesId: string): RunState => ({
          ...battle,
          battle: {
            ...battle.battle!,
            isBoss: true,
            brokenEnemyUids: [],
            enemyShieldBroken: false,
            enemies: [
              {
                ...foe0,
                uid: 'audit_boss_name',
                speciesId,
                row: 'front',
                shield: 24,
                maxHp: 140,
                hp: 140,
              },
            ],
            pactTargetUid: 'audit_boss_name',
          },
        });
        const baseState = makeShieldedBossState(foe0.speciesId);
        const baseVm = projectRunStateToViewModel(baseState, { content: CONTENT_PACK });
        const emptyNameVm: UiViewModel = {
          ...baseVm,
          battle: baseVm.battle
            ? {
                ...baseVm.battle,
                foes: baseVm.battle.foes.map((f, idx) => (idx === 0 ? { ...f, name: '' } : f)),
              }
            : null,
        };
        const malformedSpeciesPack: ContentPack = {
          ...CONTENT_PACK,
          species: CONTENT_PACK.species.map((sp) =>
            sp.id === foe0.speciesId ? { ...sp, name: 42 as unknown as string } : sp,
          ),
        };
        let hintC: OnboardingHintView | null = null;
        expect(() => {
          hintC = resolveBossBattleTacticalHint(baseState, emptyNameVm, malformedSpeciesPack);
        }).not.toThrow();
        const cleanC = assertCleanOnboardingHint(hintC, '#3c numeric species[i].name');
        expect(cleanC.stepTag).toBe('镇守破盾');

        // Triple-malformed simultaneous check -> falls back cleanly to 镇庭首领
        const numericViewNameVm: UiViewModel = {
          ...baseVm,
          battle: baseVm.battle
            ? {
                ...baseVm.battle,
                foes: baseVm.battle.foes.map((f, idx) =>
                  idx === 0 ? { ...f, name: 123 as unknown as string } : f,
                ),
              }
            : null,
        };
        let hintD: OnboardingHintView | null = null;
        expect(() => {
          hintD = resolveBossBattleTacticalHint(
            makeShieldedBossState(undefined as unknown as string),
            numericViewNameVm,
            malformedSpeciesPack,
          );
        }).not.toThrow();
        const cleanD = assertCleanOnboardingHint(hintD, '#3d triple malformed boss names');
        expect(cleanD.text).toContain('镇庭首领');
      });

      it('[AUD-4b879820 #4] fails closed to 石阶寻路 · 4/4 when stairsPos is null/undefined with width=0 or explored=[]', () => {
        const base = makeFreshExploreRun();
        const postWin = withExploreOverrides(base, {
          stepsTaken: 16,
          battlesWon: 1,
          pactsAttempted: 0,
          stairsUnlocked: true,
          telemetry: {
            remainingRoamers: 0,
            discoveredUnclaimedRelics: 0,
            discoveredUnclaimedSanctuaries: 0,
            stairsStatus: 'unlocked',
          },
        });

        // (4a) stairsPos: null, width: 0, explored: []
        const nullStairsWidthZeroState: RunState = {
          ...postWin.state,
          dungeon: {
            ...postWin.state.dungeon,
            stairsUnlocked: true,
            stairsPos: null as unknown as RunState['dungeon']['stairsPos'],
            width: 0,
            explored: [],
          },
        };
        const hintA = assertCleanOnboardingHint(
          resolveExploreOnboardingHint(
            nullStairsWidthZeroState,
            postWin.snapshot,
            0,
            false,
            CONTENT_PACK,
          ),
          '#4a null stairsPos + width=0 + explored=[]',
        );
        expect(hintA.stepTag).toBe('石阶寻路 · 4/4');
        expect(hintA.stepTag).not.toBe('石阶下探 · 4/4');
        expect(hintA.text).not.toContain('石阶已启');

        // (4b) stairsPos: null, valid width/height, explored: [] (unexplored floor)
        const nullStairsEmptyExploredState: RunState = {
          ...postWin.state,
          dungeon: {
            ...postWin.state.dungeon,
            stairsUnlocked: true,
            stairsPos: null as unknown as RunState['dungeon']['stairsPos'],
            explored: [],
          },
        };
        const hintB = assertCleanOnboardingHint(
          resolveExploreOnboardingHint(
            nullStairsEmptyExploredState,
            postWin.snapshot,
            0,
            false,
            CONTENT_PACK,
          ),
          '#4b null stairsPos + explored=[]',
        );
        expect(hintB.stepTag).toBe('石阶寻路 · 4/4');
        expect(hintB.text).not.toContain('石阶已启');
      });

      it('[AUD-4b879820 #5a] Priority 0.5 caps bench counter_element scan to 3 active skills (skips unreachable 4th skill)', () => {
        const battle = walkIntoFirstBattle();
        const foe0 = battle.battle!.enemies[0]!;
        const fireBoss = {
          ...foe0,
          uid: 'audit_fire_boss',
          row: 'front' as const,
          element: 'fire' as const, // countered by water
          shield: 0,
          maxHp: 160,
          hp: 160,
          weakness: 0,
        };
        const nonCounterActive = {
          ...battle.party.members[0]!,
          uid: 'audit_active_0',
          element: 'earth' as const,
          hp: battle.party.members[0]!.maxHp,
          skillIds: ['seal_bulwark'],
        };
        const faintedSlot = {
          ...battle.party.members[2]!,
          uid: 'audit_fainted_2',
          hp: 0,
        };
        const makeCounterChargeState = (members: RunState['party']['members']): RunState => ({
          ...battle,
          party: { ...battle.party, activeIndex: 0, members },
          battle: {
            ...battle.battle!,
            isBoss: true,
            brokenEnemyUids: [],
            enemyShieldBroken: false,
            enemies: [fireBoss],
            pactTargetUid: fireBoss.uid,
            bossState: {
              archetypeId: 'f3_abyss',
              bossUid: fireBoss.uid,
              phase: 1,
              maxPhases: 2,
              phaseThresholdsBp: [5000],
              turnsSinceCharge: 0,
              summonCount: 0,
              charge: {
                ultimateId: 'abyss_deluge',
                element: 'fire',
                targetRow: 'front',
                basePower: 40,
                pierceShield: false,
                remainingTurns: 2,
                totalTurns: 2,
                interruptKinds: ['counter_element'],
                backlashDamageBp: 1500,
                backlashWeakness: 2,
                backlashVulnerable: 1,
              },
            },
          },
        });

        const benchFourSkills = {
          ...battle.party.members[1]!,
          uid: 'audit_bench_4sk',
          speciesId: 'echo_well',
          element: 'water' as const,
          hp: battle.party.members[1]!.maxHp,
          skillIds: ['basic_strike', 'ember_kindle', 'corrode_spore', 'echo_ripple'],
        };
        const fourSkillState = makeCounterChargeState([
          nonCounterActive,
          benchFourSkills,
          faintedSlot,
        ]);
        const fourSkillVm = projectRunStateToViewModel(fourSkillState, { content: CONTENT_PACK });
        const fourSkillHint = assertCleanOnboardingHint(
          resolveBossBattleTacticalHint(fourSkillState, fourSkillVm, CONTENT_PACK),
          '#5a 4th active skill counter_element cap',
        );
        expect(fourSkillHint.stepTag).toBe('蓄力打断');
        expect(fourSkillHint.text).not.toContain('切出');
        expect(fourSkillHint.text).not.toContain('[2]');

        // Control: when water counter skill is in 3rd active slot (index 2), it IS recommended
        const benchThreeSkills = {
          ...benchFourSkills,
          skillIds: ['basic_strike', 'ember_kindle', 'echo_ripple'],
        };
        const threeSkillState = makeCounterChargeState([
          nonCounterActive,
          benchThreeSkills,
          faintedSlot,
        ]);
        const threeSkillVm = projectRunStateToViewModel(threeSkillState, { content: CONTENT_PACK });
        const threeSkillHint = assertCleanOnboardingHint(
          resolveBossBattleTacticalHint(threeSkillState, threeSkillVm, CONTENT_PACK),
          '#5a control 3rd active skill',
        );
        expect(threeSkillHint.text).toContain('按 [2] 切出');
      });

      it('[AUD-4b879820 #5b] Priority 0.5 uses findPartyUnitView on sparse party.members=[active, null, bench] to honor lethalRisk and names', () => {
        const battle = walkIntoFirstBattle();
        const foe0 = battle.battle!.enemies[0]!;
        const fireBoss = {
          ...foe0,
          uid: 'audit_fire_boss',
          row: 'front' as const,
          element: 'fire' as const,
          shield: 0,
          maxHp: 160,
          hp: 160,
          weakness: 0,
        };
        const nonCounterActive = {
          ...battle.party.members[0]!,
          uid: 'audit_active_0',
          element: 'earth' as const,
          hp: battle.party.members[0]!.maxHp,
          skillIds: ['seal_bulwark'],
        };
        const lethalBenchCounter = {
          ...battle.party.members[2]!,
          uid: 'audit_sparse_bench',
          speciesId: 'echo_well',
          element: 'water' as const,
          hp: 20,
          maxHp: 100,
          skillIds: ['echo_ripple', 'uni_night_tide'],
        };
        const makeChargingBossState = (
          members: RunState['party']['members'],
          opts?: {
            readonly interruptKinds?: readonly (
              | 'shield_break'
              | 'counter_element'
              | 'min_weakness'
              | 'charge_lock'
              | 'clear_adds'
            )[];
            readonly targetRow?: 'front' | 'back';
          },
        ): RunState => ({
          ...battle,
          party: { ...battle.party, activeIndex: 0, members },
          battle: {
            ...battle.battle!,
            isBoss: true,
            brokenEnemyUids: [],
            enemyShieldBroken: false,
            enemies: [fireBoss],
            pactTargetUid: fireBoss.uid,
            bossState: {
              archetypeId: 'f3_abyss',
              bossUid: fireBoss.uid,
              phase: 1,
              maxPhases: 2,
              phaseThresholdsBp: [5000],
              turnsSinceCharge: 0,
              summonCount: 0,
              charge: {
                ultimateId: 'abyss_deluge',
                element: 'fire',
                targetRow: opts?.targetRow ?? 'front',
                basePower: 40,
                pierceShield: false,
                remainingTurns: 2,
                totalTurns: 2,
                interruptKinds: [...(opts?.interruptKinds ?? ['counter_element'])],
                backlashDamageBp: 1500,
                backlashWeakness: 2,
                backlashVulnerable: 1,
              },
            },
          },
        });

        const sparseCounterState = makeChargingBossState([
          nonCounterActive,
          null as unknown as RunState['party']['members'][number],
          lethalBenchCounter,
        ]);
        const baseTwoVm = projectRunStateToViewModel(
          makeChargingBossState([nonCounterActive, lethalBenchCounter]),
          { content: CONTENT_PACK },
        );
        const lethalForecast = {
          estimatedIncomingDamage: 95,
          estimatedNetDamage: 95,
          matchup: 'advantage' as const,
          counteredByEnemyElement: null,
          countersEnemyElement: 'fire' as const,
          highRisk: true,
          lethalRisk: true,
          isForcedSwitch: false,
          badgeLabel: '致命险 !',
          badgeTone: 'lethal' as const,
          tooltip: '切入预计被击倒',
        };
        const compactViews = baseTwoVm.party.map((u) =>
          u.instanceId === lethalBenchCounter.uid
            ? { ...u, name: '稀阵井灵', switchForecast: lethalForecast }
            : u,
        );
        const sparseLethalVm: UiViewModel = {
          ...baseTwoVm,
          party: compactViews,
          battle: baseTwoVm.battle ? { ...baseTwoVm.battle, allies: compactViews } : null,
        };
        const sparseCounterHint = assertCleanOnboardingHint(
          resolveBossBattleTacticalHint(sparseCounterState, sparseLethalVm, CONTENT_PACK),
          '#5b sparse counter_element lethal bench',
        );
        expect(sparseCounterHint.stepTag).toBe('蓄力打断');
        expect(sparseCounterHint.text).not.toContain('切出');
        expect(sparseCounterHint.text).not.toContain('[3]');

        // Sparse charge_lock & back-snipe lethal checks also honor findPartyUnitView
        const sparseControlState = makeChargingBossState(
          [
            nonCounterActive,
            null as unknown as RunState['party']['members'][number],
            lethalBenchCounter,
          ],
          { interruptKinds: ['charge_lock'], targetRow: 'back' },
        );
        const sparseControlHint = assertCleanOnboardingHint(
          resolveBossBattleTacticalHint(sparseControlState, sparseLethalVm, CONTENT_PACK),
          '#5b sparse charge_lock + back-snipe lethal bench',
        );
        expect(sparseControlHint.stepTag).toBe('蓄力打断');
        expect(sparseControlHint.text).not.toContain('切出');
        expect(sparseControlHint.text).toContain('稀阵井灵');
        expect(sparseControlHint.text).toContain('切忌盲目换入致死位');
        expect(sparseControlHint.text).not.toContain('按 [3] 换阵');
      });

      it('[AUD-4b879820 #6a] fails closed when activeMember.charge is NaN on charge-gated weakness skill (echo_shatter)', () => {
        const battle = walkIntoFirstBattle();
        const nanChargeBase = withBattleOverrides(battle, {
          activeIndex: 0, // echo_eave has [K] echo_shatter (charge: 2)
          activeCharge: Number.NaN,
          benchFainted: true,
          foeWeakness: 0,
          chanceBp: 2400,
          conditionMet: true,
        });
        const nanChargeHint = assertCleanOnboardingHint(
          resolveExploreOnboardingHint(
            nanChargeBase.state,
            nanChargeBase.snapshot,
            0,
            false,
            CONTENT_PACK,
          ),
          '#6a NaN charge on echo_shatter',
        );
        expect(nanChargeHint.mode).toBe('battle_attack');
        expect(nanChargeHint.highlightAction).toBe('skill0');
        expect(nanChargeHint.text).not.toContain('按 [K] 施放「余音震律」');
      });

      it('[AUD-4b879820 #6b] fails closed when activeMember.maxHp is NaN on hp_pct weakness skill (ember_pine -> ember_sap)', () => {
        const pineRun = createRun(20261128, {
          starterParty: [
            { speciesId: 'ember_pine' },
            { speciesId: 'ember_candle' },
            { speciesId: 'echo_eave' },
          ],
          content: CONTENT_PACK,
        });
        let pineBattle = pineRun;
        const dirs: readonly Direction[] = ['up', 'right', 'down', 'left'];
        for (let i = 0; i < 120 && pineBattle.phase !== 'battle'; i += 1) {
          pineBattle = step(
            pineBattle,
            { type: 'move', dir: dirs[Math.floor(i / 4) % dirs.length]! },
            CONTENT_PACK,
          );
        }
        expect(pineBattle.phase).toBe('battle');
        const pineBase = withBattleOverrides(pineBattle, {
          activeIndex: 0,
          benchFainted: true,
          foeWeakness: 0,
          chanceBp: 2400,
          conditionMet: true,
        });
        const nanMaxHpState: RunState = {
          ...pineBase.state,
          party: {
            ...pineBase.state.party,
            members: pineBase.state.party.members.map((m, idx) =>
              idx === 0 ? { ...m, maxHp: Number.NaN, hp: 40 } : m,
            ),
          },
        };
        const nanMaxHpVm = projectRunStateToViewModel(nanMaxHpState, { content: CONTENT_PACK });
        const nanMaxHpHint = assertCleanOnboardingHint(
          resolveExploreOnboardingHint(nanMaxHpState, nanMaxHpVm, 0, false, CONTENT_PACK),
          '#6b NaN maxHp on ember_pine ember_sap',
        );
        expect(nanMaxHpHint.mode).toBe('battle_attack');
        expect(nanMaxHpHint.highlightAction).toBe('skill0');
        expect(nanMaxHpHint.text).toContain('当前气血不足以发动「灼松饲焰」');
        expect(nanMaxHpHint.text).not.toContain('按 [K] 施放「灼松饲焰」');
      });

      it('[AUD-4b879820 #6c] fails closed when battle.skillCooldowns[cdKey] is NaN in charging Boss battle (isBenchSkillReadyNextTurn)', () => {
        const battle = walkIntoFirstBattle();
        const foe0 = battle.battle!.enemies[0]!;
        const fireBoss = {
          ...foe0,
          uid: 'audit_cd_boss',
          row: 'front' as const,
          element: 'fire' as const,
          shield: 0,
          maxHp: 160,
          hp: 160,
          weakness: 0,
        };
        const nonCounterActive = {
          ...battle.party.members[0]!,
          uid: 'audit_cd_active',
          element: 'earth' as const,
          hp: battle.party.members[0]!.maxHp,
          skillIds: ['seal_bulwark'],
        };
        const benchCounter = {
          ...battle.party.members[1]!,
          uid: 'audit_cd_bench',
          speciesId: 'echo_well',
          element: 'water' as const,
          hp: battle.party.members[1]!.maxHp,
          skillIds: ['echo_ripple'],
        };
        const fainted = {
          ...battle.party.members[2]!,
          uid: 'audit_cd_fainted',
          hp: 0,
        };
        const cdKey = `${benchCounter.uid}:echo_ripple`;
        const nanCdBossState: RunState = {
          ...battle,
          party: {
            ...battle.party,
            activeIndex: 0,
            members: [nonCounterActive, benchCounter, fainted],
          },
          battle: {
            ...battle.battle!,
            isBoss: true,
            brokenEnemyUids: [],
            enemyShieldBroken: false,
            enemies: [fireBoss],
            pactTargetUid: fireBoss.uid,
            skillCooldowns: {
              ...(battle.battle!.skillCooldowns ?? {}),
              [cdKey]: Number.NaN,
            },
            bossState: {
              archetypeId: 'f3_abyss',
              bossUid: fireBoss.uid,
              phase: 1,
              maxPhases: 2,
              phaseThresholdsBp: [5000],
              turnsSinceCharge: 0,
              summonCount: 0,
              charge: {
                ultimateId: 'abyss_deluge',
                element: 'fire',
                targetRow: 'front',
                basePower: 40,
                pierceShield: false,
                remainingTurns: 2,
                totalTurns: 2,
                interruptKinds: ['counter_element'],
                backlashDamageBp: 1500,
                backlashWeakness: 2,
                backlashVulnerable: 1,
              },
            },
          },
        };
        const nanCdVm = projectRunStateToViewModel(nanCdBossState, { content: CONTENT_PACK });
        const nanCdHint = assertCleanOnboardingHint(
          resolveBossBattleTacticalHint(nanCdBossState, nanCdVm, CONTENT_PACK),
          '#6c NaN skillCooldowns[cdKey] in charging Boss battle',
        );
        expect(nanCdHint.stepTag).toBe('蓄力打断');
        expect(nanCdHint.text).not.toContain('切出');
        expect(nanCdHint.text).not.toContain('[2]');
      });
    });

    describe('[AUD-a919dff2 Batch A1] Regression tests for sceneHelpers P0 skill.cost null, Ember synergy, name & 0x0 stairs', () => {
      it('[AUD-a919dff2 #1a] survives skill.cost === null (and non-object) in resolveExploreOnboardingHint & findWeaknessBenchAllyWithRisk', () => {
        const battle = walkIntoFirstBattle();
        const nullCostPack: ContentPack = {
          ...CONTENT_PACK,
          skills: CONTENT_PACK.skills.map((sk) =>
            sk.id === 'echo_shatter'
              ? ({ ...sk, cost: null as unknown as SkillDef['cost'] } as SkillDef)
              : sk,
          ),
        };
        const primitiveCostPack: ContentPack = {
          ...CONTENT_PACK,
          skills: CONTENT_PACK.skills.map((sk) =>
            sk.id === 'echo_shatter'
              ? ({ ...sk, cost: 'none' as unknown as SkillDef['cost'] } as SkillDef)
              : sk,
          ),
        };

        // Active echo_eave with 0 charge -> evaluateWeaknessSkillGate must treat null/non-object cost as 'none' without throwing
        const activeBase = withBattleOverrides(battle, {
          activeIndex: 0,
          activeCharge: 0,
          benchFainted: true,
          foeWeakness: 0,
          chanceBp: 2400,
          conditionMet: true,
        });
        // Strip projected slotView castable=false so evaluateWeaknessSkillGate executes cost inspection cleanly
        const activeVmNoSkills: UiViewModel = {
          ...activeBase.snapshot,
          battle: activeBase.snapshot.battle
            ? {
                ...activeBase.snapshot.battle,
                allies: activeBase.snapshot.battle.allies.map((u, idx) =>
                  idx === 0 ? { ...u, skills: [] } : u,
                ),
              }
            : null,
        };
        const activeHint = assertCleanOnboardingHint(
          resolveExploreOnboardingHint(activeBase.state, activeVmNoSkills, 0, false, nullCostPack),
          '#1a active skill.cost === null',
        );
        expect(activeHint.mode).toBe('battle_attack');
        expect(activeHint.text).toContain('余音震律');

        // Bench echo_eave (slot 2) with 0 charge, active ember_candle (slot 3 -> idx 2) has no weakness skill
        const benchBase = withBattleOverrides(battle, {
          activeIndex: 2,
          foeWeakness: 0,
          chanceBp: 2400,
          conditionMet: true,
        });
        const benchState: RunState = {
          ...benchBase.state,
          party: {
            ...benchBase.state.party,
            activeIndex: 2,
            members: benchBase.state.party.members.map((m, idx) =>
              idx === 0
                ? { ...m, charge: 0, hp: m.maxHp, shield: 80 }
                : idx === 1
                  ? { ...m, hp: 0 }
                  : m,
            ),
          },
        };
        const benchVm = projectRunStateToViewModel(benchState, { content: CONTENT_PACK });
        const benchCandidate = findWeaknessBenchAllyWithRisk(benchState, benchVm, nullCostPack);
        expect(benchCandidate).not.toBeNull();
        expect(benchCandidate!.slotNumber).toBe(1);
        expect(benchCandidate!.skillName).toBe('余音震律');

        const benchPrimitive = findWeaknessBenchAllyWithRisk(benchState, benchVm, primitiveCostPack);
        expect(benchPrimitive).not.toBeNull();
        expect(benchPrimitive!.slotNumber).toBe(1);
        expect(benchPrimitive!.skillName).toBe('余音震律');
      });

      it('[AUD-a919dff2 #1b] survives def.cost === null in resolveBossBattleTacticalHint (isBenchSkillReadyNextTurn)', () => {
        const battle = walkIntoFirstBattle();
        const foe0 = battle.battle!.enemies[0]!;
        const fireBoss = {
          ...foe0,
          uid: 'a919_boss_null_cost',
          row: 'front' as const,
          element: 'fire' as const,
          shield: 0,
          maxHp: 160,
          hp: 160,
          weakness: 0,
        };
        const nonCounterActive = {
          ...battle.party.members[0]!,
          uid: 'a919_active_null_cost',
          element: 'earth' as const,
          hp: battle.party.members[0]!.maxHp,
          skillIds: ['seal_bulwark'],
        };
        const benchWater = {
          ...battle.party.members[1]!,
          uid: 'a919_bench_null_cost',
          speciesId: 'echo_well',
          element: 'water' as const,
          hp: battle.party.members[1]!.maxHp,
          shield: 80,
          skillIds: ['echo_ripple'],
        };
        const fainted = {
          ...battle.party.members[2]!,
          uid: 'a919_fainted_null_cost',
          hp: 0,
        };
        const bossState: RunState = {
          ...battle,
          party: {
            ...battle.party,
            activeIndex: 0,
            members: [nonCounterActive, benchWater, fainted],
          },
          battle: {
            ...battle.battle!,
            isBoss: true,
            brokenEnemyUids: [],
            enemyShieldBroken: false,
            enemies: [fireBoss],
            pactTargetUid: fireBoss.uid,
            bossState: {
              archetypeId: 'f3_abyss',
              bossUid: fireBoss.uid,
              phase: 1,
              maxPhases: 2,
              phaseThresholdsBp: [5000],
              turnsSinceCharge: 0,
              summonCount: 0,
              charge: {
                ultimateId: 'abyss_deluge',
                element: 'fire',
                targetRow: 'front',
                basePower: 40,
                pierceShield: false,
                remainingTurns: 2,
                totalTurns: 2,
                interruptKinds: ['counter_element'],
                backlashDamageBp: 1500,
                backlashWeakness: 2,
                backlashVulnerable: 1,
              },
            },
          },
        };
        const bossVm = projectRunStateToViewModel(bossState, { content: CONTENT_PACK });
        const nullCostPack: ContentPack = {
          ...CONTENT_PACK,
          skills: CONTENT_PACK.skills.map((sk) =>
            sk.id === 'echo_ripple'
              ? ({ ...sk, cost: null as unknown as SkillDef['cost'] } as SkillDef)
              : sk,
          ),
        };
        const hint = assertCleanOnboardingHint(
          resolveBossBattleTacticalHint(bossState, bossVm, nullCostPack),
          '#1b boss bench skill def.cost === null',
        );
        expect(hint.stepTag).toBe('蓄力打断');
        expect(hint.text).toContain('[2]');
        expect(hint.text).toContain('切出');
      });

      it('[AUD-a919dff2 #5a] honors state.relicSynergyMode Ember 2pc (-1500bp) & 3pc (-2500bp) self-HP-cost reduction in Turn-2 weakness coach', () => {
        const pineRun = createRun(20261128, {
          starterParty: [
            { speciesId: 'ember_candle' },
            { speciesId: 'ember_pine' },
            { speciesId: 'echo_eave' },
          ],
          content: CONTENT_PACK,
        });
        let pineBattle = pineRun;
        const dirs: readonly Direction[] = ['up', 'right', 'down', 'left'];
        for (let i = 0; i < 120 && pineBattle.phase !== 'battle'; i += 1) {
          pineBattle = step(
            pineBattle,
            { type: 'move', dir: dirs[Math.floor(i / 4) % dirs.length]! },
            CONTENT_PACK,
          );
        }
        expect(pineBattle.phase).toBe('battle');

        // Verify both chosen Ember relics exist in CONTENT_PACK with 'ember' tag and zero direct modify_self_hp_cost_bp trigger
        for (const relicId of ['relic_ember_wick', 'relic_moss_gourd', 'relic_dark_iron_bell']) {
          const def = CONTENT_PACK.relics.find((r) => r.id === relicId);
          expect(def?.synergyTags).toContain('ember');
          const allTrigs = [...(def?.effects ?? []), ...(def?.downside ? [def.downside] : [])];
          expect(allTrigs.some((t) => t.op.op === 'modify_self_hp_cost_bp')).toBe(false);
        }

        const buildEmberState = (
          pineHp: number,
          relicSynergyMode: boolean,
          relics: RunState['relics'],
        ): { readonly state: RunState; readonly snapshot: UiViewModel } => {
          const base = withBattleOverrides(pineBattle, {
            activeIndex: 0, // ember_candle has no weakness skill
            foeWeakness: 0,
            chanceBp: 2400,
            conditionMet: true,
          });
          const state: RunState = {
            ...base.state,
            relicSynergyMode,
            relics,
            party: {
              ...base.state.party,
              activeIndex: 0,
              members: base.state.party.members.map((m, idx) =>
                idx === 1
                  ? { ...m, maxHp: 100, hp: pineHp, shield: 80 }
                  : idx === 2
                    ? { ...m, hp: 0 }
                    : m,
              ),
            },
          };
          const snapshot = projectRunStateToViewModel(state, { content: CONTENT_PACK });
          return { state, snapshot };
        };

        const twoEmberRelics: RunState['relics'] = [
          { id: 'relic_ember_wick', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
          { id: 'relic_moss_gourd', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        ];
        const threeEmberRelics: RunState['relics'] = [
          ...twoEmberRelics,
          { id: 'relic_dark_iron_bell', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        ];

        // 2pc active (deltaBp = -1500): ember_sap 800bp on maxHp=100 -> hpCost = 7 < hp(8) -> castable!
        const syn2 = buildEmberState(8, true, twoEmberRelics);
        const bench2 = findWeaknessBenchAllyWithRisk(syn2.state, syn2.snapshot, CONTENT_PACK);
        expect(bench2).not.toBeNull();
        expect(bench2!.slotNumber).toBe(2);
        expect(bench2!.name).toBe('松烬兽');
        expect(bench2!.skillName).toBe('灼松饲焰');

        const hint2 = assertCleanOnboardingHint(
          resolveExploreOnboardingHint(syn2.state, syn2.snapshot, 0, false, CONTENT_PACK),
          '#5a Turn-2 Ember 2pc synergy',
        );
        expect(hint2.text).toContain('按 [2] 切出「松烬兽」施放「灼松饲焰」');

        // Control: relicSynergyMode = false -> hpCost = 8 >= hp(8) -> NOT castable
        const synOff = buildEmberState(8, false, twoEmberRelics);
        expect(findWeaknessBenchAllyWithRisk(synOff.state, synOff.snapshot, CONTENT_PACK)).toBeNull();
        const hintOff = assertCleanOnboardingHint(
          resolveExploreOnboardingHint(synOff.state, synOff.snapshot, 0, false, CONTENT_PACK),
          '#5a control relicSynergyMode=false',
        );
        expect(hintOff.text).not.toContain('灼松饲焰');

        // Control: duplicate relic ID must NOT count as 2 unique Ember relics
        const synDup = buildEmberState(8, true, [
          { id: 'relic_ember_wick', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
          { id: 'relic_ember_wick', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        ]);
        expect(findWeaknessBenchAllyWithRisk(synDup.state, synDup.snapshot, CONTENT_PACK)).toBeNull();

        // Control: inactive second relic must NOT count toward 2pc
        const synInactive = buildEmberState(8, true, [
          { id: 'relic_ember_wick', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
          { id: 'relic_moss_gourd', active: false, charges: 0, maxCharges: null, triggeredCount: 0 },
        ]);
        expect(
          findWeaknessBenchAllyWithRisk(synInactive.state, synInactive.snapshot, CONTENT_PACK),
        ).toBeNull();

        // 3pc active (deltaBp = -2500): hpCost = 6 < hp(7) -> castable, whereas 2pc at hp=7 has hpCost=7 (not castable)
        const syn2At7 = buildEmberState(7, true, twoEmberRelics);
        expect(findWeaknessBenchAllyWithRisk(syn2At7.state, syn2At7.snapshot, CONTENT_PACK)).toBeNull();

        const syn3At7 = buildEmberState(7, true, threeEmberRelics);
        const bench3 = findWeaknessBenchAllyWithRisk(syn3At7.state, syn3At7.snapshot, CONTENT_PACK);
        expect(bench3).not.toBeNull();
        expect(bench3!.skillName).toBe('灼松饲焰');

        // [164566cc P2-1] Duplicate 2-distinct Ember relics (A, A, B, B) stay at 2pc (NOT 3pc),
        // while interleaved duplicates with 3 distinct IDs (A, B, A, C) still reach 3pc
        const synDup2At7 = buildEmberState(7, true, [
          { id: 'relic_ember_wick', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
          { id: 'relic_ember_wick', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
          { id: 'relic_moss_gourd', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
          { id: 'relic_moss_gourd', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        ]);
        expect(findWeaknessBenchAllyWithRisk(synDup2At7.state, synDup2At7.snapshot, CONTENT_PACK)).toBeNull();

        const synDup3At7 = buildEmberState(7, true, [
          { id: 'relic_ember_wick', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
          { id: 'relic_moss_gourd', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
          { id: 'relic_ember_wick', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
          { id: 'relic_dark_iron_bell', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        ]);
        const benchDup3 = findWeaknessBenchAllyWithRisk(synDup3At7.state, synDup3At7.snapshot, CONTENT_PACK);
        expect(benchDup3).not.toBeNull();
        expect(benchDup3!.skillName).toBe('灼松饲焰');

        // Zero-allocation guard: computeSelfHpCostDeltaBpForCoach must NOT allocate new Set
        const shSrc = fs.readFileSync(path.resolve(WORKTREE_ROOT, 'src/scenes/sceneHelpers.ts'), 'utf8');
        const fnStart = shSrc.indexOf('function computeSelfHpCostDeltaBpForCoach(');
        const fnEnd = shSrc.indexOf('function keyHintToHighlightAction(', fnStart);
        expect(fnStart).toBeGreaterThan(-1);
        expect(fnEnd).toBeGreaterThan(fnStart);
        expect(shSrc.slice(fnStart, fnEnd)).not.toContain('new Set');
      });

      it('[AUD-a919dff2 #5b] honors state.relicSynergyMode Ember 2pc (-1500bp) & 3pc (-2500bp) self-HP-cost reduction in Boss coach', () => {
        const battle = walkIntoFirstBattle();
        const foe0 = battle.battle!.enemies[0]!;
        const earthBoss = {
          ...foe0,
          uid: 'a919_ember_boss',
          row: 'front' as const,
          element: 'earth' as const,
          shield: 0,
          maxHp: 160,
          hp: 160,
          weakness: 0,
        };
        const nonInterruptActive = {
          ...battle.party.members[0]!,
          uid: 'a919_ember_active',
          element: 'earth' as const,
          hp: battle.party.members[0]!.maxHp,
          skillIds: ['seal_bulwark'],
        };
        const fainted = {
          ...battle.party.members[2]!,
          uid: 'a919_ember_fainted',
          hp: 0,
        };

        const buildBossEmberState = (
          pineHp: number,
          relicSynergyMode: boolean,
          relics: RunState['relics'],
          interruptKinds: readonly ('counter_element' | 'min_weakness')[],
          pineSkillIds: readonly string[],
        ): { readonly state: RunState; readonly snapshot: UiViewModel } => {
          const benchPine = {
            ...battle.party.members[1]!,
            uid: 'a919_ember_pine_bench',
            speciesId: 'ember_pine',
            clan: 'ember' as const,
            element: 'wood' as const,
            maxHp: 100,
            hp: pineHp,
            shield: 80,
            skillIds: [...pineSkillIds],
          };
          const state: RunState = {
            ...battle,
            relicSynergyMode,
            relics,
            party: {
              ...battle.party,
              activeIndex: 0,
              members: [nonInterruptActive, benchPine, fainted],
            },
            battle: {
              ...battle.battle!,
              isBoss: true,
              brokenEnemyUids: [],
              enemyShieldBroken: false,
              enemies: [earthBoss],
              pactTargetUid: earthBoss.uid,
              bossState: {
                archetypeId: 'f3_kiln',
                bossUid: earthBoss.uid,
                phase: 1,
                maxPhases: 2,
                phaseThresholdsBp: [5000],
                turnsSinceCharge: 0,
                summonCount: 0,
                charge: {
                  ultimateId: 'kiln_quench',
                  element: 'earth',
                  targetRow: 'front',
                  basePower: 40,
                  pierceShield: false,
                  remainingTurns: 2,
                  totalTurns: 2,
                  interruptKinds: [...interruptKinds],
                  interruptMinWeakness: 1,
                  backlashDamageBp: 1500,
                  backlashWeakness: 2,
                  backlashVulnerable: 1,
                },
              },
            },
          };
          const snapshot = projectRunStateToViewModel(state, { content: CONTENT_PACK });
          return { state, snapshot };
        };

        const twoEmberRelics: RunState['relics'] = [
          { id: 'relic_ember_wick', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
          { id: 'relic_moss_gourd', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        ];
        const threeEmberRelics: RunState['relics'] = [
          ...twoEmberRelics,
          { id: 'relic_dark_iron_bell', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        ];

        // Min-weakness Boss interrupt with default ember_pine kit (only ember_sap applies weakness)
        const boss2Weak = buildBossEmberState(
          8,
          true,
          twoEmberRelics,
          ['min_weakness'],
          ['ember_resin', 'ember_sap', 'ember_char'],
        );
        const hint2Weak = assertCleanOnboardingHint(
          resolveBossBattleTacticalHint(boss2Weak.state, boss2Weak.snapshot, CONTENT_PACK),
          '#5b Boss min_weakness Ember 2pc',
        );
        expect(hint2Weak.stepTag).toBe('蓄力打断');
        expect(hint2Weak.text).toContain('按 [2] 切出「松烬兽」');
        expect(hint2Weak.text).toContain('灼松饲焰');

        // Counter-element Boss interrupt with wood ember_sap vs earth Boss
        const boss2Counter = buildBossEmberState(
          8,
          true,
          twoEmberRelics,
          ['counter_element'],
          ['ember_sap'],
        );
        const hint2Counter = assertCleanOnboardingHint(
          resolveBossBattleTacticalHint(boss2Counter.state, boss2Counter.snapshot, CONTENT_PACK),
          '#5b Boss counter_element Ember 2pc',
        );
        expect(hint2Counter.stepTag).toBe('蓄力打断');
        expect(hint2Counter.text).toContain('按 [2] 切出「松烬兽」');

        // Control: relicSynergyMode = false -> hpCost=8 >= hp(8) -> must NOT suggest [2]
        const bossOff = buildBossEmberState(
          8,
          false,
          twoEmberRelics,
          ['min_weakness'],
          ['ember_resin', 'ember_sap', 'ember_char'],
        );
        const hintOff = assertCleanOnboardingHint(
          resolveBossBattleTacticalHint(bossOff.state, bossOff.snapshot, CONTENT_PACK),
          '#5b Boss control relicSynergyMode=false',
        );
        expect(hintOff.text).not.toContain('切出「松烬兽」');

        // 3pc check at hp=7: 2pc fails (hpCost=7), 3pc succeeds (hpCost=6 < 7)
        const boss2At7 = buildBossEmberState(
          7,
          true,
          twoEmberRelics,
          ['min_weakness'],
          ['ember_resin', 'ember_sap', 'ember_char'],
        );
        const hint2At7 = assertCleanOnboardingHint(
          resolveBossBattleTacticalHint(boss2At7.state, boss2At7.snapshot, CONTENT_PACK),
          '#5b Boss Ember 2pc at hp=7',
        );
        expect(hint2At7.text).not.toContain('切出「松烬兽」');

        const boss3At7 = buildBossEmberState(
          7,
          true,
          threeEmberRelics,
          ['min_weakness'],
          ['ember_resin', 'ember_sap', 'ember_char'],
        );
        const hint3At7 = assertCleanOnboardingHint(
          resolveBossBattleTacticalHint(boss3At7.state, boss3At7.snapshot, CONTENT_PACK),
          '#5b Boss Ember 3pc at hp=7',
        );
        expect(hint3At7.text).toContain('按 [2] 切出「松烬兽」');
        expect(hint3At7.text).toContain('灼松饲焰');
      });

      it('[AUD-a919dff2 #7a] sanitizes malformed bench ally names (empty string, numeric, missing speciesId) in findWeaknessBenchAllyWithRisk & Turn-2 onboarding hint', () => {
        const battle = walkIntoFirstBattle();
        const base = withBattleOverrides(battle, {
          activeIndex: 2, // ember_candle has no weakness skill
          foeWeakness: 0,
          chanceBp: 2400,
          conditionMet: true,
        });
        const readyBenchState: RunState = {
          ...base.state,
          party: {
            ...base.state.party,
            activeIndex: 2,
            members: base.state.party.members.map((m, idx) =>
              idx === 0
                ? { ...m, charge: 2, hp: m.maxHp, shield: 80 }
                : idx === 1
                  ? { ...m, hp: 0 }
                  : m,
            ),
          },
        };
        const baseVm = projectRunStateToViewModel(readyBenchState, { content: CONTENT_PACK });

        const withBenchViewName = (rawName: unknown): UiViewModel => ({
          ...baseVm,
          party: baseVm.party.map((u, idx) =>
            idx === 0 ? { ...u, name: rawName as string } : u,
          ),
          battle: baseVm.battle
            ? {
                ...baseVm.battle,
                allies: baseVm.battle.allies.map((u, idx) =>
                  idx === 0 ? { ...u, name: rawName as string } : u,
                ),
              }
            : null,
        });

        // Case 1: empty string memberView.name -> must fall back to CONTENT_PACK species name '檐鸣兽', never leak 「」
        const emptyNameVm = withBenchViewName('');
        const emptyBench = findWeaknessBenchAllyWithRisk(readyBenchState, emptyNameVm, CONTENT_PACK);
        expect(emptyBench).not.toBeNull();
        expect(emptyBench!.name).toBe('檐鸣兽');
        const emptyHint = assertCleanOnboardingHint(
          resolveExploreOnboardingHint(readyBenchState, emptyNameVm, 0, false, CONTENT_PACK),
          '#7a empty bench view name',
        );
        expect(emptyHint.text).toContain('「檐鸣兽」');
        expect(emptyHint.text).not.toContain('「」');

        // Case 2: numeric memberView.name (123 as any) -> must fall back to '檐鸣兽', never leak 「123」
        const numNameVm = withBenchViewName(123);
        const numBench = findWeaknessBenchAllyWithRisk(readyBenchState, numNameVm, CONTENT_PACK);
        expect(numBench).not.toBeNull();
        expect(numBench!.name).toBe('檐鸣兽');
        const numHint = assertCleanOnboardingHint(
          resolveExploreOnboardingHint(readyBenchState, numNameVm, 0, false, CONTENT_PACK),
          '#7a numeric bench view name',
        );
        expect(numHint.text).toContain('「檐鸣兽」');
        expect(numHint.text).not.toContain('「123」');

        // Case 3: undefined memberView.name AND missing member.speciesId -> must fall back to '夜兽', never leak 「undefined」
        const missingSpeciesState: RunState = {
          ...readyBenchState,
          party: {
            ...readyBenchState.party,
            members: readyBenchState.party.members.map((m, idx) =>
              idx === 0 ? { ...m, speciesId: undefined as unknown as string } : m,
            ),
          },
        };
        const undefNameVm = withBenchViewName(undefined);
        const undefBench = findWeaknessBenchAllyWithRisk(
          missingSpeciesState,
          undefNameVm,
          CONTENT_PACK,
        );
        expect(undefBench).not.toBeNull();
        expect(undefBench!.name).toBe('夜兽');
        const undefHint = assertCleanOnboardingHint(
          resolveExploreOnboardingHint(missingSpeciesState, undefNameVm, 0, false, CONTENT_PACK),
          '#7a missing bench speciesId',
        );
        expect(undefHint.text).toContain('「夜兽」');
        expect(undefHint.text).not.toContain('「undefined」');
      });

      it('[AUD-a919dff2 #7b] fails closed on corrupted 0x0 dungeon with stairsUnlocked: true & explored: undefined in BOTH isStandingOnUnlockedStairs and isNearUnlockedStairs', () => {
        const base = makeFreshExploreRun();
        const standBase = withExploreOverrides(base, {
          stepsTaken: 16,
          battlesWon: 1,
          pactsAttempted: 1,
          pactsSucceeded: 1,
          playerPos: { x: 2, y: 2 },
          stairsPos: { x: 2, y: 2 },
          stairsUnlocked: true,
          stairsExplored: true,
          telemetry: {
            remainingRoamers: 0,
            discoveredUnclaimedRelics: 0,
            discoveredUnclaimedSanctuaries: 0,
            stairsStatus: 'unlocked',
          },
        });
        const corruptedStand0x0State: RunState = {
          ...standBase.state,
          dungeon: {
            ...standBase.state.dungeon,
            width: 0,
            height: 0,
            explored: undefined as unknown as boolean[],
          },
        };
        const nearBase = withExploreOverrides(base, {
          stepsTaken: 10,
          battlesWon: 0,
          playerPos: { x: 1, y: 2 },
          stairsPos: { x: 2, y: 2 },
          stairsUnlocked: true,
          stairsExplored: true,
          telemetry: {
            remainingRoamers: 2,
            discoveredUnclaimedRelics: 0,
            discoveredUnclaimedSanctuaries: 0,
            stairsStatus: 'unlocked',
          },
        });
        const corruptedNear0x0State: RunState = {
          ...nearBase.state,
          dungeon: {
            ...nearBase.state.dungeon,
            width: 0,
            height: 0,
            explored: undefined as unknown as boolean[],
          },
        };

        // Direct checks: BOTH helpers must return false on corrupted 0x0 dungeons with explored: undefined
        expect(isStandingOnUnlockedStairs(corruptedStand0x0State, standBase.snapshot)).toBe(false);
        expect(isNearUnlockedStairs(corruptedNear0x0State, nearBase.snapshot, 2)).toBe(false);

        // Also check width=0 with positive height & positive width with height=0
        expect(
          isStandingOnUnlockedStairs(
            {
              ...corruptedStand0x0State,
              dungeon: { ...corruptedStand0x0State.dungeon, width: 0, height: 10 },
            },
            standBase.snapshot,
          ),
        ).toBe(false);
        expect(
          isNearUnlockedStairs(
            {
              ...corruptedNear0x0State,
              dungeon: { ...corruptedNear0x0State.dungeon, width: 10, height: 0 },
            },
            nearBase.snapshot,
            2,
          ),
        ).toBe(false);

        // End-to-end check: post-pact explore on corrupted 0x0 dungeon must NOT report standing on stairs
        const postPactHint = resolveExploreOnboardingHint(
          corruptedStand0x0State,
          standBase.snapshot,
          0,
          false,
          CONTENT_PACK,
        );
        expect(postPactHint).toBeNull();

        // Control: valid non-zero dungeon dimensions with explored: undefined still detect standing / near unlocked stairs
        expect(
          isStandingOnUnlockedStairs(
            {
              ...standBase.state,
              dungeon: { ...standBase.state.dungeon, explored: undefined as unknown as boolean[] },
            },
            standBase.snapshot,
          ),
        ).toBe(true);
        expect(
          isNearUnlockedStairs(
            {
              ...nearBase.state,
              dungeon: { ...nearBase.state.dungeon, explored: undefined as unknown as boolean[] },
            },
            nearBase.snapshot,
            2,
          ),
        ).toBe(true);
      });

      it('[164566cc P1-5] returns false safely when null/undefined state is passed to isStandingOnUnlockedStairs or isNearUnlockedStairs', () => {
        expect(() => isStandingOnUnlockedStairs(null as unknown as RunState, null)).not.toThrow();
        expect(isStandingOnUnlockedStairs(null as unknown as RunState, null)).toBe(false);
        expect(isStandingOnUnlockedStairs(undefined as unknown as RunState, undefined)).toBe(false);

        expect(() => isNearUnlockedStairs(undefined as unknown as RunState, null)).not.toThrow();
        expect(isNearUnlockedStairs(undefined as unknown as RunState, null)).toBe(false);
        expect(isNearUnlockedStairs(null as unknown as RunState, undefined)).toBe(false);
      });
    });

    it('source guard: sceneHelpers.ts keeps exact 5-arg signature, zero Math.random, zero forbidden terms, zero slang, and zero false HP-pact claims', () => {
      const src = fs.readFileSync(
        path.resolve(WORKTREE_ROOT, 'src/scenes/sceneHelpers.ts'),
        'utf8',
      );
      expect(src).not.toContain('Math.random');
      expect(findForbiddenTerm(src)).toBeNull();
      expect(src).not.toMatch(SLANG_RE);
      expect(src).not.toMatch(FALSE_HP_PACT_RE);
      expect(src).toMatch(
        /export function resolveExploreOnboardingHint\(\s*state: RunState,\s*snapshot: UiViewModel,\s*metaRunsAttempted: number,\s*dismissed: boolean,\s*content\?: ContentPack,?\s*\): OnboardingHintView \| null/,
      );
    });
  });
});
