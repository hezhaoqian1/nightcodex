import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { resolveExploreOnboardingHint } from '../src/scenes/sceneHelpers';
import { createRun, step, type Direction, type RunState } from '../src/sim/index';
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
    readonly stepsTaken?: number;
    readonly battlesWon?: number;
    readonly pactsAttempted?: number;
    readonly pactsSucceeded?: number;
    readonly pactedSpeciesCount?: number;
    readonly relics?: RunState['relics'];
    readonly playerPos?: { readonly x: number; readonly y: number };
    readonly stairsUnlocked?: boolean;
    readonly telemetry?: Partial<FloorTelemetryView>;
  },
): { readonly state: RunState; readonly snapshot: UiViewModel } {
  const state: RunState = {
    ...base,
    phase: 'explore',
    floor: overrides.floor ?? base.floor,
    relics: overrides.relics ?? base.relics,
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
      playerPos: overrides.playerPos ?? base.dungeon.playerPos,
      stairsUnlocked: overrides.stairsUnlocked ?? base.dungeon.stairsUnlocked,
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
      stairsUnlocked: overrides.stairsUnlocked ?? baseVm.dungeon.stairsUnlocked,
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

      // 2. Adjacent (Manhattan distance 1) to discovered unlocked stairs
      const nearPos = {
        x: Math.max(0, stairsPos.x - 1),
        y: stairsPos.y,
      };
      const nearStairs = withExploreOverrides(base, {
        stepsTaken: 12,
        playerPos: nearPos,
        stairsUnlocked: true,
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
      expect(nearHint.text).toContain('[E]');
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

      for (const runCase of malformedCases) {
        let out: OnboardingHintView | null = null;
        expect(() => {
          out = runCase();
        }).not.toThrow();
        if (out !== null) {
          assertCleanOnboardingHint(out, 'malformed case output');
        }
      }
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
