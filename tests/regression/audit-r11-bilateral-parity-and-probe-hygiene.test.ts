/**
 * Audit R11 Regression Guards (closing strict 4-category Red-Team audit `a6d0f823` Findings #1–#5):
 * 1. [P0/#1 + P1/#2] True bilateral engine-mirror parity directly against live `ExploreScene.ts`:
 *    - `ExploreScene.resolveDuplicateAwarePactReplaceSlot` === `strategy.resolveEngineExpectedPactReplaceSlot`
 *      across living-active duplicate (`-1`), bench duplicate, fainted active, BigInt HP tiebreak,
 *      non-array, sparse/null member, and NaN/Infinity HP.
 *    - `ExploreScene.resolveSelectedTargetIndex` === `BattleUiMirror.resolveSelectedTargetIndex`
 *      across 2-foe manual lock -> escort kill (`livingFoeCount < 2` clears `hasManualTargetSelection`)
 *      -> Phase-2 summon back-row add (stays auto-snipe `false`) -> dead-target fallback -> empty/null battle.
 * 2. [P1/#3] Zero Forced Synchronous Layout Reflow in default `PASSIVE_PROBE_SCRIPT.readDom()`:
 *    - Getter spy proves default `readDom()` performs 0 geometry reads (`clientWidth`/`scrollWidth`/etc.)
 *      while explicit `readUiLayoutOverflows()` skips intentional `overflow-x: auto` (verified against
 *      real `src/ui/styles.css`) and still catches real clipping.
 * 3. [P1/#4] `markGameplayReadyAndAnchor(page)` after `resetPerfBuffers(page)` anchors `prevRafTs >= gameplayReadyTs`
 *    even under BeginMainFrame clock skew (`ts < performance.now()`), ensuring an immediate Run 2 `[Enter]`
 *    embark stall lands in `gameplayFrameDeltas` (never dropped and never misrouted into `bootFrameDeltas`).
 * 4. [P2/#5] Symmetric `matchesPerfPauseRange` tail boundary: a gameplay LongTask starting `0.5ms` before
 *    `wEnd` and running `79.5ms` into live gameplay MUST NOT be erased, while pause-dominated LongTasks ARE filtered.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = { exists: () => false, remove: () => {}, createCanvas: () => null };
      public readonly add = { image: () => null };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = { off: () => {}, once: () => {} };
      public readonly game = { canvas: null };
      constructor(_cfg?: unknown) {}
    },
    Scenes: { Events: { SHUTDOWN: 'shutdown', DESTROY: 'destroy' } },
  },
}));

import { CONTENT_PACK } from '../../src/data/content-pack';
import { CODEX_DATASET } from '../../src/data/index';
import { BossStageDirector } from '../../src/render/bossStage';
import {
  BATTLE_TURN_CADENCE_REDUCED_SEC,
  BATTLE_TURN_CADENCE_SEC,
  BATTLE_TURN_SAME_SKILL_BOUNCE_GUARD_REDUCED_SEC,
  BATTLE_TURN_SAME_SKILL_BOUNCE_GUARD_SEC,
  ExploreScene,
  doesBossPhaseTransitionCleanseMinor,
  resolveDuplicateAwarePactReplaceSlot,
} from '../../src/scenes/ExploreScene';
import {
  canBufferPostBattleExitMove,
  canFastFinishBattleOutroForExploreMove,
  hasActiveBattleOutroState,
} from '../../src/scenes/exploreSceneHelpers';
import {
  isBattleOutroBlockedKey,
  resolveBossBattleTacticalHint,
} from '../../src/scenes/sceneHelpers';
import { isBossPhaseLockedForPact } from '../../src/sim/boss';
import { getBossArchetypeSpec } from '../../src/sim/boss/registry';
import {
  step,
  type BossChargeState,
  type CreatureInstance,
  type Rarity,
  type RelicDef,
  type RunState,
} from '../../src/sim/index';
import { mountHud } from '../../src/ui/hud';
import { projectRunStateToViewModel } from '../../src/ui/liveAdapter';
import type { BattleView } from '../../src/ui/viewModel';
import {
  LOW_HZ_NON_COMPARABLE_TAG,
  SHOTS_ON_NON_COMPARABLE_TAG,
  attachMeasuredHzToEnvironment,
  buildManagedChromeSpawnOptions,
  effectiveHzFromMedianMs,
  isLowHzFramePacing,
  isLowHzMedianMs,
  resolveEffectiveMeasuredHz,
  resolveKeyDescriptor,
  type BrowserErrorEvent,
  type CdpPage,
} from '../../tools/playtest/cdp';
import {
  MIN_BATTLE_ENTRY_FRAMES_FOR_OWN_HZ,
  PASSIVE_PROBE_SCRIPT,
  aggregateProbeTelemetry,
  collectProbeTelemetrySegment,
  isHardUiLayoutViolationKind,
  markGameplayReady,
  markGameplayReadyAndAnchor,
  pausePerfRecording,
  resetPerfBuffers,
  resumePerfRecordingWithStatus,
  type AttributedLongTaskEvent,
  type AttributedSlowFrameEvent,
  type BaseCampSnapshot,
  type DomSnapshot,
  type FramePacingSummary,
  type LongTaskSummary,
  type ProbeTelemetrySegment,
  type UiLayoutOverflowSample,
} from '../../tools/playtest/probe';
import {
  LIVE_BATTLE_POPOVER_DEEP_CHECKPOINTS,
  LIVE_BATTLE_POPOVER_SELECTORS,
  REQUIRED_LIVE_BATTLE_POPOVER_SELECTORS,
  collectBattleOutroDomViolations,
  collectHardUiLayoutFailures,
  collectUnopenedRequiredBattlePopoverErrors,
  computeBaseCampRevealTimeoutMs,
  configureMotionPreset,
  dispatchDirectDomClick,
  extractEnemySpeciesIds,
  hasActiveDownsideRelicInShadow,
  inspectDeepLiveBattlePopovers,
  inspectLiveBattlePopovers,
  playRunOnPage,
  resolveBattleAutoScreenshotName,
  resolveBattleSameActionCadenceWaitMs,
  resolveBattleTargetPactUnlockState,
  resolveEligibleDeepBattlePopoverCheckpoints,
  resolveLeadEnemySpeciesId,
  resolveReloadPausedMs,
  serializeBattleTurnActionSignature,
  settlePreGameplayReady,
  shouldCaptureCourtyardHearthKindledShot,
  shouldCaptureFloor3SpecialRoomApproachShot,
  shouldCaptureLanternLitShot,
  shouldCaptureRevealedSecretRoomInlayApproachShot,
  shouldCaptureSpecialRoomInlayApproachShot,
  shouldCaptureVaultApproachShot,
  summarizeBattleEntryMetrics,
  toReloadSegmentMetrics,
  validateBattleEntries,
  validateCrossRunHzComparability,
  validateCrossRunPerfComparability,
  validateRunPerfBudget,
  waitForBaseCampOpen,
} from '../../tools/playtest/playthrough';
import {
  BASECAMP_SUBMODAL_SPECS,
  applySettlementLayoutFailures,
  captureBaseCampCodexVisualShot,
  collectCampaignRunHzSamples,
  formatCampaignUiLayoutWarningsLine,
  inspectBaseCampSubModals,
  parseBaseCampSubModalPerfSample,
  readPreReloadSaveForMidRunF5,
  recordCampaignUiLayoutSamples,
  resolveCampaignMeasuredHz,
  routeCampaignPhaseLayoutSamples,
  runInterPhaseLayoutCheck,
  runPostReloadManualSaveCheck,
  runWithPerfPaused,
  settleRun2EmbarkAndVerify,
  type CampaignReport,
  type MutableUiLayoutWarning,
} from '../../tools/playtest/campaign';
import {
  auditPlaytestDocSyntax,
  collectCampaignHzSamples,
  collectSuiteHzSamples,
  evaluatePlaythroughOutcomeFailures,
  formatBaseCampSubModalPerfLine,
  formatCampaignSuiteHeaderLines,
  formatFramePacingLine,
  formatPerfAttributionLines,
  formatPlaythroughIntegrityLine,
  formatReloadSegmentsLine,
  printCampaignHumanReport,
  formatWalkBurstHeaderLine,
  hasConstituentLowHz,
  parseCliArgs,
  validateCampaignCrossMotionBattleEntries,
  validateWalkBurstPerf,
  verifySeededQuickRestartUrlSync,
} from '../../tools/playtest/run';
import {
  BattleUiMirror,
  bfsPath,
  chooseBestShrineOptionIndex,
  computeBattleTabPresses,
  createShadowRun,
  decideBattleAction,
  decideExploreAction,
  findFloor1WalkCorridor,
  getActiveSkillSlots,
  hasEncounterMoveCoordLeak,
  inspectCourtyardHearthsForView,
  inspectSteleBraziersForView,
  hasAutoBackRowSnipeDivergence,
  resolveEngineExpectedPactReplaceSlot,
  shouldAcceptBloodPactAltar,
  shouldAcceptEliteTrial,
  stepShadow,
  verifyDomMatchesShadow,
} from '../../tools/playtest/strategy';

interface ExploreSceneTargetAccess {
  isPreview: boolean;
  runState: RunState | null;
  selectedTargetIndex: number;
  hasManualTargetSelection: boolean;
  resolveSelectedTargetIndex(battle: BattleView | null): number;
  cycleBattleTarget(): void;
  refreshViewModel: () => void;
  redrawStage: () => void;
}

const RARITY_BY_SPECIES: ReadonlyMap<string, Rarity> = new Map(
  CONTENT_PACK.species.map((s) => [s.id, s.rarity]),
);

function mkUnit(
  uid: string,
  speciesId: string,
  row: 'front' | 'back',
  overrides: Partial<CreatureInstance> = {},
): CreatureInstance {
  const sp = CONTENT_PACK.species.find((s) => s.id === speciesId);
  if (!sp) {
    throw new Error(`Unknown speciesId in test fixture: ${speciesId}`);
  }
  return {
    uid,
    speciesId: sp.id,
    clan: sp.clan,
    element: sp.element,
    row,
    level: 2,
    maxHp: sp.baseStats.maxHp,
    hp: sp.baseStats.maxHp,
    atk: sp.baseStats.atk,
    def: sp.baseStats.def,
    spd: sp.baseStats.spd,
    shield: 0,
    weakness: 0,
    charge: 0,
    maxCharge: 4,
    hostility: 0,
    skillIds: [...sp.skillIds],
    statuses: [],
    affixes: [],
    ...overrides,
  };
}

interface ControlledProbeEnv {
  readonly page: CdpPage;
  readonly tickRaf: (deltaMs: number, tsOverride?: number) => void;
  readonly emitLongTask: (startTime: number, duration: number, name?: string) => void;
  readonly dispatchKeydown: (event: { readonly code?: string; readonly key?: string }) => void;
  readonly getListenerRegistrations: () => ReadonlyArray<{ readonly type: string; readonly options: unknown }>;
  readonly advanceNow: (ms: number) => void;
  readonly getNow: () => number;
  readonly getTelemetry: () => {
    readonly errors: readonly BrowserErrorEvent[];
    readonly framePacing: FramePacingSummary;
    readonly longTasks: LongTaskSummary;
    readonly resumeTimeoutCount?: number;
    readonly battleEntries?: readonly { readonly entranceDurationMs: number }[];
  };
  readonly getRawFrames: () => {
    readonly gameplayFrameDeltas: readonly number[];
    readonly bootFrameDeltas: readonly number[];
  };
  readonly restore: () => void;
}

function installControlledProbeEnv(options?: {
  readonly querySelector?: (selector: string) => unknown;
  readonly querySelectorAll?: (selector: string) => unknown[];
  readonly getComputedStyle?: (el: unknown) => unknown;
  readonly performanceObserverMode?: 'normal' | 'throws' | 'missing';
}): ControlledProbeEnv {
  const g = globalThis as Record<string, unknown>;
  const prevWin = g.window;
  const prevDoc = g.document;
  const prevPerf = g.performance;
  const prevRaf = g.requestAnimationFrame;
  const prevPerfObs = g.PerformanceObserver;

  let nowMs = 1000;
  let rafQueue: Array<(ts: number) => void> = [];
  let ltCallback: ((list: { getEntries: () => Array<{ startTime: number; duration: number; name?: string }> }) => void) | null =
    null;
  const keydownListeners: Array<(ev: unknown) => void> = [];
  const listenerRegistrations: Array<{ readonly type: string; readonly options: unknown }> = [];

  class FakePerformanceObserver {
    private readonly cb: (list: { getEntries: () => Array<{ startTime: number; duration: number; name?: string }> }) => void;
    constructor(cb: (list: { getEntries: () => Array<{ startTime: number; duration: number; name?: string }> }) => void) {
      this.cb = cb;
    }
    observe(opts: { type?: string; entryTypes?: readonly string[] }): void {
      if (options?.performanceObserverMode === 'throws') {
        throw new Error('simulated PerformanceObserver longtask failure');
      }
      if (opts.type === 'longtask' || opts.entryTypes?.includes('longtask')) {
        ltCallback = this.cb;
      }
    }
  }

  const perfObserverCtor =
    options?.performanceObserverMode === 'missing' ? undefined : FakePerformanceObserver;

  const fakeDoc = {
    querySelector: options?.querySelector ?? (() => null),
    querySelectorAll: options?.querySelectorAll ?? (() => []),
  };
  const fakePerf = { now: () => nowMs };
  const fakeRaf = (cb: (ts: number) => void): number => {
    rafQueue.push(cb);
    return rafQueue.length;
  };
  const fakeWin: Record<string, unknown> = {
    document: fakeDoc,
    performance: fakePerf,
    requestAnimationFrame: fakeRaf,
    ...(perfObserverCtor !== undefined ? { PerformanceObserver: perfObserverCtor } : {}),
    addEventListener: (type: string, cb: (ev: unknown) => void, opts?: unknown) => {
      listenerRegistrations.push({ type, options: opts });
      if (type === 'keydown') {
        keydownListeners.push(cb);
      }
    },
    removeEventListener: () => {},
    ...(options?.getComputedStyle !== undefined ? { getComputedStyle: options.getComputedStyle } : {}),
  };

  g.window = fakeWin;
  g.document = fakeDoc;
  g.performance = fakePerf;
  g.requestAnimationFrame = fakeRaf;
  if (perfObserverCtor !== undefined) {
    g.PerformanceObserver = perfObserverCtor;
  } else {
    delete g.PerformanceObserver;
  }

  new Function(PASSIVE_PROBE_SCRIPT)();

  const page = {
    evaluate: async <T>(expression: string, awaitPromise = false): Promise<T> => {
      const fn = new Function(`return (${expression});`);
      const res = fn();
      return awaitPromise ? await res : res;
    },
  } as unknown as CdpPage;

  const probe = fakeWin.__ncPlaytestProbe as {
    readonly getTelemetry: () => {
      readonly errors: readonly BrowserErrorEvent[];
      readonly framePacing: FramePacingSummary;
      readonly longTasks: LongTaskSummary;
    };
    readonly getRawFrameDeltas: () => {
      readonly gameplayFrameDeltas: readonly number[];
      readonly bootFrameDeltas: readonly number[];
    };
  };

  return {
    page,
    tickRaf(deltaMs: number, tsOverride?: number) {
      nowMs += deltaMs;
      const batch = rafQueue;
      rafQueue = [];
      const ts = tsOverride ?? nowMs;
      for (const cb of batch) {
        cb(ts);
      }
    },
    emitLongTask(startTime: number, duration: number, name = 'self') {
      if (ltCallback) {
        ltCallback({ getEntries: () => [{ startTime, duration, name }] });
      }
    },
    dispatchKeydown(event: { readonly code?: string; readonly key?: string }) {
      for (const listener of keydownListeners) {
        listener(event);
      }
    },
    getListenerRegistrations: () => listenerRegistrations,
    advanceNow(ms: number) {
      nowMs += ms;
    },
    getNow: () => nowMs,
    getTelemetry: () => probe.getTelemetry(),
    getRawFrames: () => probe.getRawFrameDeltas(),
    restore() {
      if (prevWin === undefined) delete g.window;
      else g.window = prevWin;
      if (prevDoc === undefined) delete g.document;
      else g.document = prevDoc;
      if (prevPerf === undefined) delete g.performance;
      else g.performance = prevPerf;
      if (prevRaf === undefined) delete g.requestAnimationFrame;
      else g.requestAnimationFrame = prevRaf;
      if (prevPerfObs === undefined) delete g.PerformanceObserver;
      else g.PerformanceObserver = prevPerfObs;
    },
  };
}

describe('Audit R11: Bilateral ExploreScene Parity, Zero-Reflow Polling, Embark Anchor & Tail LongTask Symmetry', () => {
  let probeEnv: ControlledProbeEnv | null = null;

  afterEach(() => {
    if (probeEnv !== null) {
      probeEnv.restore();
      probeEnv = null;
    }
    vi.useRealTimers();
  });

  it('Finding #1/#2 [P0/P1]: strategy.resolveEngineExpectedPactReplaceSlot matches live ExploreScene.resolveDuplicateAwarePactReplaceSlot 1:1 across full matrix', () => {
    const rareThree = CONTENT_PACK.species.filter((s) => s.rarity === 'rare').slice(0, 3);
    expect(rareThree.length).toBe(3);

    const cases: ReadonlyArray<{
      readonly label: string;
      readonly members: readonly CreatureInstance[];
      readonly activeIndex: number;
      readonly targetSpeciesId?: string;
      readonly expected: number;
    }> = [
      {
        label: 'living-active duplicate ONLY -> -1 ([0] codex only)',
        members: [
          mkUnit('m0', 'echo_eave', 'front', { hp: 78, maxHp: 78 }),
          mkUnit('m1', 'corrode_moss', 'back', { hp: 80, maxHp: 84 }),
          mkUnit('m2', 'ember_candle', 'back', { hp: 70, maxHp: 84 }),
        ],
        activeIndex: 0,
        targetSpeciesId: 'echo_eave',
        expected: -1,
      },
      {
        label: 'living active + bench duplicate -> bench duplicate slot 2',
        members: [
          mkUnit('m0', 'echo_eave', 'front', { hp: 78, maxHp: 78 }),
          mkUnit('m1', 'corrode_moss', 'back', { hp: 80, maxHp: 84 }),
          mkUnit('m2', 'echo_eave', 'back', { hp: 78, maxHp: 78 }),
        ],
        activeIndex: 0,
        targetSpeciesId: 'echo_eave',
        expected: 2,
      },
      {
        label: 'fainted active duplicate -> slot 0',
        members: [
          mkUnit('m0', 'echo_eave', 'front', { hp: 0, maxHp: 78 }),
          mkUnit('m1', 'corrode_moss', 'back', { hp: 80, maxHp: 84 }),
          mkUnit('m2', 'ember_candle', 'back', { hp: 70, maxHp: 84 }),
        ],
        activeIndex: 0,
        targetSpeciesId: 'echo_eave',
        expected: 0,
      },
      {
        label: 'two bench duplicates -> exact BigInt lower HP ratio wins',
        members: [
          mkUnit('m0', 'seal_stele', 'front', { hp: 90, maxHp: 90 }),
          mkUnit('m1', 'echo_eave', 'back', { hp: 31, maxHp: 100 }),
          mkUnit('m2', 'echo_eave', 'back', { hp: 30, maxHp: 100 }),
        ],
        activeIndex: 0,
        targetSpeciesId: 'echo_eave',
        expected: 2,
      },
      {
        label: 'no duplicate, all alive -> lower rarity bench wins',
        members: [
          mkUnit('m0', 'seal_stele', 'front', { hp: 90, maxHp: 90 }),
          mkUnit('m1', rareThree[0]!.id, 'back', { hp: 40, maxHp: 100 }),
          mkUnit('m2', 'echo_eave', 'back', { hp: 78, maxHp: 78 }),
        ],
        activeIndex: 0,
        targetSpeciesId: 'corrode_moss',
        expected: 2,
      },
      {
        label: 'non-array members -> -1',
        members: null as unknown as CreatureInstance[],
        activeIndex: 0,
        targetSpeciesId: 'echo_eave',
        expected: -1,
      },
      {
        label: 'sparse/null bench slot -> skips null without throwing',
        members: [
          mkUnit('m0', rareThree[0]!.id, 'front', { hp: 100, maxHp: 100 }),
          null as unknown as CreatureInstance,
          mkUnit('m2', rareThree[1]!.id, 'back', { hp: 100, maxHp: 100 }),
        ],
        activeIndex: 0,
        targetSpeciesId: 'echo_eave',
        expected: 2,
      },
      {
        label: 'NaN/Infinity hp boundary -> NaN active treated as fainted first',
        members: [
          mkUnit('m0', rareThree[0]!.id, 'front', { hp: Number.NaN, maxHp: 100 }),
          mkUnit('m1', rareThree[1]!.id, 'back', { hp: Number.POSITIVE_INFINITY, maxHp: Number.NaN }),
          mkUnit('m2', rareThree[2]!.id, 'back', { hp: 100, maxHp: 100 }),
        ],
        activeIndex: 0,
        targetSpeciesId: 'echo_eave',
        expected: 0,
      },
    ];

    for (const c of cases) {
      const engineSlot = resolveDuplicateAwarePactReplaceSlot(
        c.members,
        c.activeIndex,
        RARITY_BY_SPECIES,
        c.targetSpeciesId,
      );
      const strategySlot = resolveEngineExpectedPactReplaceSlot(
        c.members,
        c.activeIndex,
        c.targetSpeciesId,
      );
      expect(engineSlot, `${c.label} (ExploreScene)`).toBe(c.expected);
      expect(strategySlot, `${c.label} (strategy === ExploreScene)`).toBe(engineSlot);
    }
  });

  it('Finding #1/#2 [P0/P1]: BattleUiMirror.resolveSelectedTargetIndex stays 1:1 synced with live ExploreScene.resolveSelectedTargetIndex through R64-1 boss summon lifecycle', () => {
    const scene = new ExploreScene() as unknown as ExploreSceneTargetAccess;
    const mirror = new BattleUiMirror();
    const base = createShadowRun(42, 5);

    const buildBattleState = (enemies: readonly CreatureInstance[]): RunState => ({
      ...base,
      phase: 'battle',
      battle: {
        encounterId: 'enc_f3_boss_fume',
        isBoss: true,
        turn: 2,
        enemies: [...enemies],
        enemyIntents: [],
        pactTargetUid: enemies[0]?.uid ?? '',
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 0,
          chanceBp: 3000,
          breakdown: { baseBp: 3000, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
          bondCondition: null,
          conditionMet: true,
        },
        pactAttempts: 0,
        maxPactAttempts: 3,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        awaitingAction: 'player',
        skillCooldowns: {},
      },
    });

    const assertSynced = (state: RunState | null, label: string): void => {
      const battleView =
        state === null
          ? null
          : projectRunStateToViewModel(state, { content: CONTENT_PACK }).battle;
      const sceneIdx = scene.resolveSelectedTargetIndex(battleView);
      const mirrorIdx = mirror.resolveSelectedTargetIndex(state?.battle ?? null);
      expect(mirrorIdx, `${label}: selectedTargetIndex`).toBe(sceneIdx);
      expect(mirror.hasManualTargetSelection, `${label}: hasManualTargetSelection`).toBe(
        scene.hasManualTargetSelection,
      );
    };

    // Step 1: 2 living foes -> player manually [Tab]-locks front boss idx=0
    scene.selectedTargetIndex = 0;
    scene.hasManualTargetSelection = true;
    mirror.selectedTargetIndex = 0;
    mirror.hasManualTargetSelection = true;

    const twoLiving = buildBattleState([
      mkUnit('boss0', 'corrode_fume', 'front', { hp: 120, maxHp: 120 }),
      mkUnit('add1', 'corrode_thorn', 'back', { hp: 50, maxHp: 50 }),
    ]);
    assertSynced(twoLiving, '2 living foes manual lock preserved');
    expect(scene.hasManualTargetSelection).toBe(true);

    // Step 2: Back-row escort dies -> livingFoeCount === 1 < 2 -> BOTH clear manual lock!
    const escortDead = buildBattleState([
      mkUnit('boss0', 'corrode_fume', 'front', { hp: 90, maxHp: 120 }),
      mkUnit('add1', 'corrode_thorn', 'back', { hp: 0, maxHp: 50 }),
    ]);
    assertSynced(escortDead, '1 living foe clears stale manual lock (R64-1)');
    expect(scene.hasManualTargetSelection).toBe(false);
    expect(mirror.hasManualTargetSelection).toBe(false);

    // Step 3: Phase-2 boss summons a fresh back-row add -> BOTH remain unlocked (auto-back-snipe restored!)
    const phase2Summon = buildBattleState([
      mkUnit('boss0', 'corrode_fume', 'front', { hp: 60, maxHp: 120 }),
      mkUnit('add2', 'corrode_thorn', 'back', { hp: 60, maxHp: 60 }),
    ]);
    assertSynced(phase2Summon, 'Phase-2 summon stays unlocked');
    expect(scene.hasManualTargetSelection).toBe(false);
    expect(mirror.hasManualTargetSelection).toBe(false);

    // Step 4: Manual lock on dead target with 2+ living others -> BOTH fall back to first living & clear lock
    scene.selectedTargetIndex = 1;
    scene.hasManualTargetSelection = true;
    mirror.selectedTargetIndex = 1;
    mirror.hasManualTargetSelection = true;
    const deadTargetFallback = buildBattleState([
      mkUnit('boss0', 'corrode_fume', 'front', { hp: 60, maxHp: 120 }),
      mkUnit('add2', 'corrode_thorn', 'back', { hp: 0, maxHp: 60 }),
      mkUnit('add3', 'corrode_moss', 'back', { hp: 40, maxHp: 40 }),
    ]);
    assertSynced(deadTargetFallback, 'dead locked target falls back to index 0 and clears lock');
    expect(mirror.selectedTargetIndex).toBe(0);
    expect(mirror.hasManualTargetSelection).toBe(false);

    // Step 5: Null battle resets both cleanly
    scene.hasManualTargetSelection = true;
    mirror.hasManualTargetSelection = true;
    assertSynced(null, 'null battle clears manual lock');
    expect(mirror.hasManualTargetSelection).toBe(false);
  });

  it('Finding #3 [P1]: default PASSIVE_PROBE_SCRIPT.readDom() performs 0 layout geometry reads (zero forced reflow), while readUiLayoutOverflows() honors styles.css overflow-x: auto', () => {
    const stylesCss = fs.readFileSync(
      path.resolve(REPO_ROOT, 'src/ui/styles.css'),
      'utf8',
    );
    const synergyRule = /\.nc-synergy-strip\s*\{[\s\S]*?\}/.exec(stylesCss);
    expect(synergyRule).not.toBeNull();
    expect(synergyRule![0]).toMatch(/overflow-x:\s*auto/);

    const g = globalThis as Record<string, unknown>;
    const prevWin = g.window;
    const prevDoc = g.document;
    const prevPerf = g.performance;
    const prevRaf = g.requestAnimationFrame;

    let layoutReads = 0;
    const makeTrackedEl = (opts: {
      readonly textContent?: string;
      readonly clientWidth: number;
      readonly scrollWidth: number;
      readonly clientHeight: number;
      readonly scrollHeight: number;
      readonly overflowX?: string;
      readonly overflowY?: string;
      readonly pills?: number;
    }) => {
      const el: Record<string, unknown> = {
        hidden: false,
        textContent: opts.textContent ?? 'sample',
        style: {
          overflowX: opts.overflowX ?? 'hidden',
          overflowY: opts.overflowY ?? 'hidden',
        },
        classList: { contains: () => false },
        closest: () => null,
        getAttribute: () => null,
        querySelector: () => null,
        querySelectorAll: (sel: string) =>
          sel === '.nc-synergy-pill' ? new Array(opts.pills ?? 0).fill({}) : [],
      };
      for (const prop of ['clientWidth', 'scrollWidth', 'clientHeight', 'scrollHeight'] as const) {
        Object.defineProperty(el, prop, {
          get() {
            layoutReads += 1;
            return opts[prop];
          },
        });
      }
      return el;
    };

    const whisperEl = makeTrackedEl({
      textContent: '长低语文案溢出检测',
      clientWidth: 360,
      scrollWidth: 440,
      clientHeight: 24,
      scrollHeight: 24,
      overflowX: 'hidden',
    });
    const synergyEl = makeTrackedEl({
      clientWidth: 410,
      scrollWidth: 540,
      clientHeight: 28,
      scrollHeight: 28,
      overflowX: 'auto', // matches src/ui/styles.css!
      overflowY: 'hidden',
      pills: 8,
    });
    const floorTelemetryEl = {
      hidden: false,
      closest: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    const chipEl = makeTrackedEl({
      textContent: '秘境 1/1',
      clientWidth: 50,
      scrollWidth: 64,
      clientHeight: 20,
      scrollHeight: 20,
      overflowX: 'hidden',
    });

    try {
      const fakeDoc = {
        querySelector: (sel: string) => {
          if (sel === '.nc-whisper-bar') return whisperEl;
          if (sel === '.nc-synergy-strip') return synergyEl;
          if (sel === '.nc-floor-telemetry') return floorTelemetryEl;
          return null;
        },
        querySelectorAll: (sel: string) => {
          if (sel === '.nc-floor-telemetry .nc-floor-chip') return [chipEl];
          return [];
        },
      };
      const fakeWin: Record<string, unknown> = {
        document: fakeDoc,
        performance: { now: () => 1000 },
        requestAnimationFrame: () => 0,
        addEventListener: () => {},
        removeEventListener: () => {},
        getComputedStyle: (el: { style?: { overflowX?: string; overflowY?: string } }) => ({
          overflowX: el?.style?.overflowX ?? 'visible',
          overflowY: el?.style?.overflowY ?? 'visible',
        }),
      };
      g.window = fakeWin;
      g.document = fakeDoc;
      g.performance = fakeWin.performance;
      g.requestAnimationFrame = fakeWin.requestAnimationFrame;

      new Function(PASSIVE_PROBE_SCRIPT)();
      const probe = fakeWin.__ncPlaytestProbe as {
        readonly readDom: (includeLayoutCheck?: boolean) => { readonly uiLayoutOverflows?: readonly UiLayoutOverflowSample[] };
        readonly readUiLayoutOverflows: () => readonly UiLayoutOverflowSample[];
      };

      // Default readDom() (used by runWalkBurst / waitForDomSync / outroDeadline) MUST do ZERO geometry reads!
      const domDefault = probe.readDom();
      expect(domDefault.uiLayoutOverflows).toBeUndefined();
      expect(layoutReads).toBe(0);

      // Explicit readUiLayoutOverflows() catches whisper & floor chip, and SKIPS .nc-synergy-strip overflow-x: auto!
      const samples = probe.readUiLayoutOverflows();
      expect(layoutReads).toBeGreaterThan(0);
      const kinds = samples.map((s) => s.kind);
      expect(kinds).toContain('whisper_overflow');
      expect(kinds).toContain('floor_chip_overflow');
      expect(kinds).not.toContain('synergy_strip_overflow');
    } finally {
      if (prevWin === undefined) delete g.window;
      else g.window = prevWin;
      if (prevDoc === undefined) delete g.document;
      else g.document = prevDoc;
      if (prevPerf === undefined) delete g.performance;
      else g.performance = prevPerf;
      if (prevRaf === undefined) delete g.requestAnimationFrame;
      else g.requestAnimationFrame = prevRaf;
    }
  });

  it('Finding #4 [P1]: markGameplayReadyAndAnchor after resetPerfBuffers handles BeginMainFrame clock skew so immediate Run 2 [Enter] embark stall lands in gameplayFrameDeltas', async () => {
    vi.useFakeTimers();
    probeEnv = installControlledProbeEnv();

    // Base Camp F5 frames accumulate before Run 2 embark
    probeEnv.tickRaf(16.7);
    probeEnv.tickRaf(16.7);

    // Mirror campaign.ts:1364-1365 right before pressing [Enter]
    await resetPerfBuffers(probeEnv.page);
    let anchorSettled = false;
    const anchorPromise = markGameplayReadyAndAnchor(probeEnv.page, 500).then((ok) => {
      anchorSettled = true;
      return ok;
    });

    // With 0 rAFs since resetPerfBuffers (prevRafTs === null), anchor MUST remain pending!
    await vi.advanceTimersByTimeAsync(0);
    expect(anchorSettled).toBe(false);

    // Frame 1 suffers Chromium BeginMainFrame clock skew (ts = gameplayReadyTs - 1.5ms):
    // must STILL remain pending because prevRafTs < gameplayReadyTs would misroute embark into bootFrameDeltas!
    const skewedTs = probeEnv.getNow() - 1.5;
    probeEnv.tickRaf(16.7, skewedTs);
    await vi.advanceTimersByTimeAsync(0);
    expect(anchorSettled).toBe(false);

    // Frame 2 advances ts >= gameplayReadyTs: anchor MUST now settle true
    probeEnv.tickRaf(16.7);
    await expect(anchorPromise).resolves.toBe(true);
    expect(anchorSettled).toBe(true);

    // Now simulate pressing [Enter] to embark Run 2 -> 68ms embark stall frame!
    probeEnv.tickRaf(68.0);

    const raw = probeEnv.getRawFrames();
    expect(raw.gameplayFrameDeltas.some((d) => d >= 67.5)).toBe(true);
    expect(raw.bootFrameDeltas.every((d) => d < 50)).toBe(true);
    expect(probeEnv.getTelemetry().framePacing.maxFrameMs).toBeGreaterThanOrEqual(68);
  });

  it('Finding #5 [P2]: matchesPerfPauseRange tail boundary is symmetric — live gameplay LongTask starting 0.5ms before wEnd is preserved while pause-dominated LongTask is filtered', async () => {
    vi.useFakeTimers();
    probeEnv = installControlledProbeEnv();

    await markGameplayReady(probeEnv.page);
    probeEnv.tickRaf(16.7);

    // Pause perf recording around a simulated screenshot capture
    await pausePerfRecording(probeEnv.page); // wStart = 1016.7
    const pauseStart = probeEnv.getNow();

    // Emit a genuine 80ms screenshot readback LongTask fully inside the pause window
    probeEnv.emitLongTask(pauseStart + 10, 80);
    probeEnv.advanceNow(100);

    const resumePromise = resumePerfRecordingWithStatus(probeEnv.page, 600);
    // Single post-pause rAF closes the pause window at wEnd = 1133.4
    probeEnv.tickRaf(16.7);
    const wEnd = probeEnv.getNow();
    await expect(resumePromise).resolves.toBe(true);

    // Emit a real 80ms gameplay LongTask that starts 0.5ms before wEnd and runs 79.5ms in live gameplay!
    // Overlap with pause window is 0.5ms / 80ms = 0.625% <= 50% -> MUST be preserved as gameplay LongTask!
    probeEnv.emitLongTask(wEnd - 0.5, 80);

    const lt = probeEnv.getTelemetry().longTasks;
    expect(lt.gameplayCount).toBe(1);
    expect(lt.gameplayMaxMs).toBe(80);
  });

  it(
    'Core [R66-3a/3b] + cycleBattleTarget Bilateral Parity + Default-11 maxSteps=1200 + 100% 5F Boss (seed=7 f5_warden_brazier & seed=3 f5_abyss_fume): sparse/non-array ExploreScene===BattleUiMirror, living-order Tab cycle & playthrough-aligned termination',
    () => {
      // (1) True bilateral [R66-3a/3b]: ExploreScene.resolveSelectedTargetIndex === BattleUiMirror on non-array & sparse/null enemies
      const scene = new ExploreScene() as unknown as ExploreSceneTargetAccess;
      scene.isPreview = false;
      scene.refreshViewModel = () => {};
      scene.redrawStage = () => {};
      const mirror = new BattleUiMirror();
      scene.selectedTargetIndex = 1;
      scene.hasManualTargetSelection = true;
      mirror.selectedTargetIndex = 1;
      mirror.hasManualTargetSelection = true;

      const nonArrayBattle = {
        encounterId: 'enc_malformed',
        isBoss: false,
        turn: 1,
        enemies: null as unknown as CreatureInstance[],
        enemyIntents: [],
        pactTargetUid: '',
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 0,
          chanceBp: 3000,
          breakdown: { baseBp: 3000, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
          bondCondition: null,
          conditionMet: true,
        },
        pactAttempts: 0,
        maxPactAttempts: 3,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        awaitingAction: 'player' as const,
        skillCooldowns: {},
      };
      const nonArrayView = { foes: null } as unknown as BattleView;
      expect(mirror.resolveSelectedTargetIndex(nonArrayBattle)).toBe(
        scene.resolveSelectedTargetIndex(nonArrayView),
      );
      expect(mirror.selectedTargetIndex).toBe(0);
      expect(mirror.hasManualTargetSelection).toBe(scene.hasManualTargetSelection);
      expect(mirror.hasManualTargetSelection).toBe(false);

      const sparseEnemies = new Array<CreatureInstance>(3);
      sparseEnemies[0] = null as unknown as CreatureInstance;
      sparseEnemies[2] = mkUnit('b2', 'corrode_fume', 'front', { hp: 80, maxHp: 80 });
      const sparseFoesView = {
        foes: [null, undefined, { hp: 80, row: 'front' }],
      } as unknown as BattleView;
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = true;
      mirror.selectedTargetIndex = 0;
      mirror.hasManualTargetSelection = true;
      expect(mirror.resolveSelectedTargetIndex({ ...nonArrayBattle, enemies: sparseEnemies })).toBe(
        scene.resolveSelectedTargetIndex(sparseFoesView),
      );
      expect(mirror.selectedTargetIndex).toBe(2);
      expect(mirror.hasManualTargetSelection).toBe(scene.hasManualTargetSelection);
      expect(mirror.hasManualTargetSelection).toBe(false);

      // (2) True bilateral `ExploreScene.cycleBattleTarget()` living-order Tab cycle (skipping dead middle foe & clearing lock at <2 living)
      const base = createShadowRun(42, 5);
      const cycleState: RunState = {
        ...base,
        phase: 'battle',
        battle: {
          ...nonArrayBattle,
          enemies: [
            mkUnit('e0', 'corrode_fume', 'front', { hp: 90, maxHp: 90 }),
            mkUnit('e1', 'corrode_thorn', 'back', { hp: 0, maxHp: 50 }),
            mkUnit('e2', 'corrode_abyss', 'back', { hp: 60, maxHp: 60 }),
          ],
        },
      };
      scene.runState = cycleState;
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = false;
      scene.cycleBattleTarget(); // [R105-Play-1] echo_eave front+back: 1st Tab locks front 0
      expect(scene.selectedTargetIndex).toBe(0);
      expect(scene.hasManualTargetSelection).toBe(true);
      scene.cycleBattleTarget(); // living=[0,2]: 0 -> 2
      expect(scene.selectedTargetIndex).toBe(2);
      expect(scene.hasManualTargetSelection).toBe(true);
      scene.cycleBattleTarget(); // living=[0,2]: 2 -> 0
      expect(scene.selectedTargetIndex).toBe(0);
      expect(scene.hasManualTargetSelection).toBe(true);
      // Drop to 1 living foe -> cycleBattleTarget MUST clear hasManualTargetSelection and focus sole survivor!
      scene.runState = {
        ...cycleState,
        battle: {
          ...cycleState.battle!,
          enemies: [
            mkUnit('e0', 'corrode_fume', 'front', { hp: 0, maxHp: 90 }),
            mkUnit('e1', 'corrode_thorn', 'back', { hp: 0, maxHp: 50 }),
            mkUnit('e2', 'corrode_abyss', 'back', { hp: 60, maxHp: 60 }),
          ],
        },
      };
      scene.cycleBattleTarget();
      expect(scene.selectedTargetIndex).toBe(2);
      expect(scene.hasManualTargetSelection).toBe(false);

      // (2b) Bilateral [R105-Play-1] (`ed948057`/`f7bbc68f`) Tab-count parity:
      //      replaying `computeBattleTabPresses` & `decideBattleAction` emitted `'Tab'` keys
      //      directly on real `ExploreScene.cycleBattleTarget()` MUST land on the exact target!
      const replayTabsOnLiveScene = (
        st: RunState,
        startIdx: number,
        startManual: boolean,
        tabs: number,
      ): { readonly selectedTargetIndex: number; readonly hasManualTargetSelection: boolean } => {
        scene.runState = st;
        scene.selectedTargetIndex = startIdx;
        scene.hasManualTargetSelection = startManual;
        for (let t = 0; t < tabs; t += 1) {
          scene.cycleBattleTarget();
        }
        return {
          selectedTargetIndex: scene.selectedTargetIndex,
          hasManualTargetSelection: scene.hasManualTargetSelection,
        };
      };

      // Case A: echo_eave (back-snipe `echo_snap`) + [front0, dead1, back2], unlocked ->
      //   desired=0 (lock front): 1 Tab locks 0; desired=2 (reach back): 2 Tabs reach 2!
      expect(
        hasAutoBackRowSnipeDivergence(cycleState, cycleState.battle!.enemies, 0, false),
      ).toBe(true);
      const tabsLockFront = computeBattleTabPresses(
        cycleState,
        cycleState.battle!.enemies,
        0,
        0,
        false,
      );
      expect(tabsLockFront).toBe(1);
      expect(replayTabsOnLiveScene(cycleState, 0, false, tabsLockFront)).toEqual({
        selectedTargetIndex: 0,
        hasManualTargetSelection: true,
      });

      const tabsReachBack = computeBattleTabPresses(
        cycleState,
        cycleState.battle!.enemies,
        0,
        2,
        false,
      );
      expect(tabsReachBack).toBe(2);
      expect(replayTabsOnLiveScene(cycleState, 0, false, tabsReachBack)).toEqual({
        selectedTargetIndex: 2,
        hasManualTargetSelection: true,
      });

      // Case B: already manually locked (`hasManualTargetSelection=true`) -> 1 Tab reaches 2
      expect(
        computeBattleTabPresses(cycleState, cycleState.battle!.enemies, 0, 2, true),
      ).toBe(1);
      expect(replayTabsOnLiveScene(cycleState, 0, true, 1)).toEqual({
        selectedTargetIndex: 2,
        hasManualTargetSelection: true,
      });

      // Case C: active WITHOUT back-snipe skill (`seal_stele`) -> 1 Tab reaches 2 even when unlocked!
      const noBackSnipeState: RunState = {
        ...cycleState,
        party: {
          ...cycleState.party,
          activeIndex: 0,
          members: [mkUnit('a_stele', 'seal_stele', 'front', { hp: 80, maxHp: 80 })],
        },
      };
      expect(
        hasAutoBackRowSnipeDivergence(noBackSnipeState, noBackSnipeState.battle!.enemies, 0, false),
      ).toBe(false);
      const steleTabs = computeBattleTabPresses(
        noBackSnipeState,
        noBackSnipeState.battle!.enemies,
        0,
        2,
        false,
      );
      expect(steleTabs).toBe(1);
      expect(replayTabsOnLiveScene(noBackSnipeState, 0, false, steleTabs)).toEqual({
        selectedTargetIndex: 2,
        hasManualTargetSelection: true,
      });

      // Case D: end-to-end `decideBattleAction` with `echo_eave` (front bound, back unbound common foe) ->
      //         MUST emit 2 `'Tab'` keys (`['Tab', 'Tab', 'KeyP']`) so live `ExploreScene` actually lands on back index 2!
      const frontBoundBackUnbound: RunState = {
        ...cycleState,
        battle: {
          ...cycleState.battle!,
          isBoss: false,
          enemies: [
            mkUnit('e0', 'corrode_fume', 'front', { hp: 90, maxHp: 90 }),
            mkUnit('e1', 'corrode_thorn', 'back', { hp: 0, maxHp: 50 }),
            mkUnit('e2', 'seal_ink', 'back', { hp: 20, maxHp: 60, hostility: 0, weakness: 2 }),
          ],
        },
        codex: {
          ...cycleState.codex,
          entries: {
            ...cycleState.codex.entries,
            corrode_fume: {
              speciesId: 'corrode_fume',
              seenCount: 1,
              pactedCount: 1,
              discoveredAffixes: [],
            },
          },
        },
      };
      const mirrorE2e = new BattleUiMirror();
      const e2ePlan = decideBattleAction(frontBoundBackUnbound, mirrorE2e);
      const e2eTabs = e2ePlan.keys.filter((k) => k === 'Tab').length;
      expect(e2eTabs).toBe(2);
      expect(mirrorE2e.selectedTargetIndex).toBe(2);
      expect(replayTabsOnLiveScene(frontBoundBackUnbound, 0, false, e2eTabs)).toEqual({
        selectedTargetIndex: 2,
        hasManualTargetSelection: true,
      });

      // Case E: sparse leading-hole `[undefined, front1, back2]` with `echo_eave` unlocked -> 2 Tabs reach 2!
      const sparseFrontBack: CreatureInstance[] = [];
      sparseFrontBack[1] = mkUnit('e_sp1', 'corrode_fume', 'front', { hp: 90, maxHp: 90 });
      sparseFrontBack[2] = mkUnit('e_sp2', 'corrode_abyss', 'back', { hp: 60, maxHp: 60 });
      const sparseCycleState: RunState = {
        ...cycleState,
        battle: { ...cycleState.battle!, enemies: sparseFrontBack },
      };
      const sparseTabs = computeBattleTabPresses(sparseCycleState, sparseFrontBack, 1, 2, false);
      expect(sparseTabs).toBe(2);
      expect(replayTabsOnLiveScene(sparseCycleState, 1, false, sparseTabs)).toEqual({
        selectedTargetIndex: 2,
        hasManualTargetSelection: true,
      });

      // Case F (R29 StrictAudit #1 [P2]): `clear_adds` charging boss at index 1 (`back`, `remainingTurns: 2`)
      // + sole living add ALREADY highlighted at index 0 (`front`, `hp: 40` so 1 hit chips it without
      // 1-shotting via `activeInterruptsBossDirectly`) + active WITHOUT back-snipe skill (`seal_stele`,
      // `hasAutoBackRowSnipeDivergence === false`): `decideBattleAction` hits the `soleAddIdx` chip branch
      // (`clearAddsTargetIdx === 0 === selectedTargetIndex`) and MUST emit 0 `'Tab'` keys (never redundant
      // `livingIndices.length` wrap-around Tabs!).
      const makeClearAddsBossState = (bossUid: string, remainingTurns: number) => ({
        archetypeId: 'f3_fume' as const,
        bossUid,
        phase: 1 as const,
        maxPhases: 2 as const,
        phaseThresholdsBp: [5000] as readonly number[],
        turnsSinceCharge: 0,
        summonCount: 1,
        charge: {
          ultimateId: 'fume_blight',
          element: 'wood' as const,
          targetRow: 'all' as const,
          basePower: 40,
          pierceShield: true,
          remainingTurns,
          totalTurns: 2,
          interruptKinds: ['clear_adds' as const],
          backlashDamageBp: 800,
          backlashWeakness: 2,
          backlashVulnerable: 1,
        },
      });
      const clearAddsNoDivState: RunState = {
        ...noBackSnipeState,
        party: {
          ...noBackSnipeState.party,
          activeIndex: 0,
          members: [
            mkUnit('a_stele_single', 'seal_stele', 'front', {
              hp: 80,
              maxHp: 80,
              skillIds: ['seal_etch'],
            }),
          ],
        },
        battle: {
          ...noBackSnipeState.battle!,
          encounterId: 'enc_f3_boss_fume',
          isBoss: true,
          enemies: [
            mkUnit('add_front_0', 'corrode_moss', 'front', { hp: 40, maxHp: 60, shield: 0 }),
            mkUnit('boss_back_1', 'corrode_fume', 'back', { hp: 180, maxHp: 200, shield: 0 }),
          ],
          bossState: makeClearAddsBossState('boss_back_1', 2),
        },
      };
      expect(
        hasAutoBackRowSnipeDivergence(
          clearAddsNoDivState,
          clearAddsNoDivState.battle!.enemies,
          0,
          false,
        ),
      ).toBe(false);
      const mirrorClearNoDiv = new BattleUiMirror();
      const planClearNoDiv = decideBattleAction(clearAddsNoDivState, mirrorClearNoDiv);
      expect(planClearNoDiv.keys.filter((k) => k === 'Tab')).toEqual([]);
      expect(mirrorClearNoDiv.selectedTargetIndex).toBe(0);
      expect(mirrorClearNoDiv.hasManualTargetSelection).toBe(false);

      // Case G (R29 StrictAudit #1 [P2] divergence pair): same `clear_adds` layout `[frontAdd0, backBoss1]`
      // with active HOLDING a back-snipe skill (`echo_eave`, `hasAutoBackRowSnipeDivergence === true`,
      // `echo_bell` at slot 0): MUST emit 1 `'Tab'` to lock front add 0 so `echo_bell` hits the front
      // add instead of auto-sniping the back boss!
      const clearAddsWithDivState: RunState = {
        ...clearAddsNoDivState,
        party: {
          ...clearAddsNoDivState.party,
          activeIndex: 0,
          members: [
            mkUnit('a_eave_div', 'echo_eave', 'front', {
              hp: 80,
              maxHp: 80,
              skillIds: ['echo_bell', 'echo_snap'],
            }),
          ],
        },
        battle: {
          ...clearAddsNoDivState.battle!,
          enemies: [
            mkUnit('add_front_0', 'corrode_moss', 'front', { hp: 6, maxHp: 60, shield: 0 }),
            mkUnit('boss_back_1', 'corrode_fume', 'back', { hp: 180, maxHp: 200, shield: 0 }),
          ],
          bossState: makeClearAddsBossState('boss_back_1', 1),
        },
      };
      expect(
        hasAutoBackRowSnipeDivergence(
          clearAddsWithDivState,
          clearAddsWithDivState.battle!.enemies,
          0,
          false,
        ),
      ).toBe(true);
      const mirrorClearWithDiv = new BattleUiMirror();
      const planClearWithDiv = decideBattleAction(clearAddsWithDivState, mirrorClearWithDiv);
      const clearDivTabs = planClearWithDiv.keys.filter((k) => k === 'Tab').length;
      expect(clearDivTabs).toBe(1);
      expect(mirrorClearWithDiv.selectedTargetIndex).toBe(0);
      expect(mirrorClearWithDiv.hasManualTargetSelection).toBe(true);
      expect(replayTabsOnLiveScene(clearAddsWithDivState, 0, false, clearDivTabs)).toEqual({
        selectedTargetIndex: 0,
        hasManualTargetSelection: true,
      });

      // Cases H–L (`@mon-core [R113-1][P1]` / `[R110-5]` `b5401963`):
      // `hasAutoBackRowSnipeDivergence` & `computeBattleTabPresses` MUST match live `ExploreScene.ts`
      // 3-active-slot cap (`MAX_PLAYER_ACTIVE_SKILL_SLOTS=3`) AND `isActiveBackSnipeSkillCastableNow`
      // (cooldowns, charge, stacks, hp_pct) 1:1 on live `ExploreScene.cycleBattleTarget()`!
      // Case H: charge-gated `uni_jade_bolt` (`cost: { type: 'charge', amount: 1 }`)
      const makeUnitCycleState = (
        activeUnit: CreatureInstance,
        overrides?: {
          readonly skillCooldowns?: Readonly<Record<string, number>>;
          readonly frontStatuses?: ReadonlyArray<{ readonly id: 'echo' | 'corrode' | 'seal' | 'ember' | 'vulnerable'; readonly stacks: number; readonly duration: number }>;
          readonly backStatuses?: ReadonlyArray<{ readonly id: 'echo' | 'corrode' | 'seal' | 'ember' | 'vulnerable'; readonly stacks: number; readonly duration: number }>;
          readonly frontBoundBackUnbound?: boolean;
        },
      ): RunState => {
        const base = overrides?.frontBoundBackUnbound ? frontBoundBackUnbound : cycleState;
        const frontEnemyBase = base.battle!.enemies[0]!;
        const backEnemyBase = base.battle!.enemies[2]!;
        const enemies: CreatureInstance[] = [
          {
            ...frontEnemyBase,
            ...(overrides?.frontStatuses !== undefined ? { statuses: [...overrides.frontStatuses] } : {}),
          },
          base.battle!.enemies[1]!,
          {
            ...backEnemyBase,
            ...(overrides?.backStatuses !== undefined ? { statuses: [...overrides.backStatuses] } : {}),
          },
        ];
        return {
          ...base,
          party: { ...base.party, activeIndex: 0, members: [activeUnit] },
          battle: {
            ...base.battle!,
            enemies,
            ...(overrides?.skillCooldowns !== undefined
              ? { skillCooldowns: overrides.skillCooldowns }
              : {}),
          },
        };
      };

      const chargeUnreadyState = makeUnitCycleState(
        mkUnit('a_jade_0', 'seal_stele', 'front', {
          hp: 80,
          maxHp: 80,
          charge: 0,
          skillIds: ['seal_etch', 'uni_jade_bolt'],
        }),
      );
      expect(
        hasAutoBackRowSnipeDivergence(chargeUnreadyState, chargeUnreadyState.battle!.enemies, 0, false),
      ).toBe(false);
      const charge0Tabs = computeBattleTabPresses(
        chargeUnreadyState,
        chargeUnreadyState.battle!.enemies,
        0,
        2,
        false,
      );
      expect(charge0Tabs).toBe(1);
      expect(replayTabsOnLiveScene(chargeUnreadyState, 0, false, charge0Tabs)).toEqual({
        selectedTargetIndex: 2,
        hasManualTargetSelection: true,
      });

      const chargeReadyState = makeUnitCycleState(
        mkUnit('a_jade_1', 'seal_stele', 'front', {
          hp: 80,
          maxHp: 80,
          charge: 1,
          skillIds: ['seal_etch', 'uni_jade_bolt'],
        }),
      );
      expect(
        hasAutoBackRowSnipeDivergence(chargeReadyState, chargeReadyState.battle!.enemies, 0, false),
      ).toBe(true);
      const charge1Tabs = computeBattleTabPresses(
        chargeReadyState,
        chargeReadyState.battle!.enemies,
        0,
        2,
        false,
      );
      expect(charge1Tabs).toBe(2);
      expect(replayTabsOnLiveScene(chargeReadyState, 0, false, charge1Tabs)).toEqual({
        selectedTargetIndex: 2,
        hasManualTargetSelection: true,
      });

      // Case I: stacks-gated `echo_snap` (`cost: { type: 'stacks', amount: 2, statusId: 'echo', from: 'target' }`)
      // Front enemy having `echo: 3` MUST NOT satisfy `firstLivingBackEnemy` having only `echo: 1`!
      const stacksUnreadyState = makeUnitCycleState(
        mkUnit('a_snap_0', 'seal_stele', 'front', {
          hp: 80,
          maxHp: 80,
          skillIds: ['seal_etch', 'echo_snap'],
        }),
        {
          frontStatuses: [{ id: 'echo', stacks: 3, duration: 2 }],
          backStatuses: [{ id: 'echo', stacks: 1, duration: 2 }],
        },
      );
      expect(
        hasAutoBackRowSnipeDivergence(stacksUnreadyState, stacksUnreadyState.battle!.enemies, 0, false),
      ).toBe(false);
      const snapUnreadyTabs = computeBattleTabPresses(
        stacksUnreadyState,
        stacksUnreadyState.battle!.enemies,
        0,
        2,
        false,
      );
      expect(snapUnreadyTabs).toBe(1);
      expect(replayTabsOnLiveScene(stacksUnreadyState, 0, false, snapUnreadyTabs)).toEqual({
        selectedTargetIndex: 2,
        hasManualTargetSelection: true,
      });

      const stacksReadyState = makeUnitCycleState(
        mkUnit('a_snap_2', 'seal_stele', 'front', {
          hp: 80,
          maxHp: 80,
          skillIds: ['seal_etch', 'echo_snap'],
        }),
        { backStatuses: [{ id: 'echo', stacks: 2, duration: 2 }] },
      );
      expect(
        hasAutoBackRowSnipeDivergence(stacksReadyState, stacksReadyState.battle!.enemies, 0, false),
      ).toBe(true);
      const snapReadyTabs = computeBattleTabPresses(
        stacksReadyState,
        stacksReadyState.battle!.enemies,
        0,
        2,
        false,
      );
      expect(snapReadyTabs).toBe(2);
      expect(replayTabsOnLiveScene(stacksReadyState, 0, false, snapReadyTabs)).toEqual({
        selectedTargetIndex: 2,
        hasManualTargetSelection: true,
      });

      // Case J: cooldown-gated `echo_bell` via `battle.skillCooldowns`
      const cdBlockedState = makeUnitCycleState(
        mkUnit('a_cd_block', 'seal_stele', 'front', {
          hp: 80,
          maxHp: 80,
          skillIds: ['seal_etch', 'echo_bell'],
        }),
        { skillCooldowns: { 'a_cd_block:echo_bell': 2 } },
      );
      expect(
        hasAutoBackRowSnipeDivergence(cdBlockedState, cdBlockedState.battle!.enemies, 0, false),
      ).toBe(false);
      const cdBlockedTabs = computeBattleTabPresses(
        cdBlockedState,
        cdBlockedState.battle!.enemies,
        0,
        2,
        false,
      );
      expect(cdBlockedTabs).toBe(1);
      expect(replayTabsOnLiveScene(cdBlockedState, 0, false, cdBlockedTabs)).toEqual({
        selectedTargetIndex: 2,
        hasManualTargetSelection: true,
      });

      const cdReadyState = makeUnitCycleState(
        mkUnit('a_cd_ready', 'seal_stele', 'front', {
          hp: 80,
          maxHp: 80,
          skillIds: ['seal_etch', 'echo_bell'],
        }),
        { skillCooldowns: { 'a_cd_ready:echo_bell': 0 } },
      );
      expect(
        hasAutoBackRowSnipeDivergence(cdReadyState, cdReadyState.battle!.enemies, 0, false),
      ).toBe(true);
      const cdReadyTabs = computeBattleTabPresses(
        cdReadyState,
        cdReadyState.battle!.enemies,
        0,
        2,
        false,
      );
      expect(cdReadyTabs).toBe(2);
      expect(replayTabsOnLiveScene(cdReadyState, 0, false, cdReadyTabs)).toEqual({
        selectedTargetIndex: 2,
        hasManualTargetSelection: true,
      });

      // Case J edge guards (R31 StrictAudit #4): NaN cooldown blocks (`false`/1 Tab),
      // fractional `0.9` floors to `0` (`true`/2 Tabs), and prototype-inherited cooldown does NOT block (`true`/2 Tabs)!
      const cdNanState = makeUnitCycleState(
        mkUnit('a_cd_nan', 'seal_stele', 'front', {
          hp: 80,
          maxHp: 80,
          skillIds: ['seal_etch', 'echo_bell'],
        }),
        { skillCooldowns: { 'a_cd_nan:echo_bell': Number.NaN } },
      );
      expect(hasAutoBackRowSnipeDivergence(cdNanState, cdNanState.battle!.enemies, 0, false)).toBe(false);
      const cdNanTabs = computeBattleTabPresses(cdNanState, cdNanState.battle!.enemies, 0, 2, false);
      expect(cdNanTabs).toBe(1);
      expect(replayTabsOnLiveScene(cdNanState, 0, false, cdNanTabs)).toEqual({
        selectedTargetIndex: 2,
        hasManualTargetSelection: true,
      });

      const cdFracState = makeUnitCycleState(
        mkUnit('a_cd_frac', 'seal_stele', 'front', {
          hp: 80,
          maxHp: 80,
          skillIds: ['seal_etch', 'echo_bell'],
        }),
        { skillCooldowns: { 'a_cd_frac:echo_bell': 0.9 } },
      );
      expect(hasAutoBackRowSnipeDivergence(cdFracState, cdFracState.battle!.enemies, 0, false)).toBe(true);
      const cdFracTabs = computeBattleTabPresses(cdFracState, cdFracState.battle!.enemies, 0, 2, false);
      expect(cdFracTabs).toBe(2);
      expect(replayTabsOnLiveScene(cdFracState, 0, false, cdFracTabs)).toEqual({
        selectedTargetIndex: 2,
        hasManualTargetSelection: true,
      });

      const protoCdMap = Object.create({ 'a_cd_proto:echo_bell': 2 }) as Readonly<Record<string, number>>;
      const cdProtoState = makeUnitCycleState(
        mkUnit('a_cd_proto', 'seal_stele', 'front', {
          hp: 80,
          maxHp: 80,
          skillIds: ['seal_etch', 'echo_bell'],
        }),
        { skillCooldowns: protoCdMap },
      );
      expect(hasAutoBackRowSnipeDivergence(cdProtoState, cdProtoState.battle!.enemies, 0, false)).toBe(true);
      const cdProtoTabs = computeBattleTabPresses(cdProtoState, cdProtoState.battle!.enemies, 0, 2, false);
      expect(cdProtoTabs).toBe(2);
      expect(replayTabsOnLiveScene(cdProtoState, 0, false, cdProtoTabs)).toEqual({
        selectedTargetIndex: 2,
        hasManualTargetSelection: true,
      });

      // Case K: 4th active slot overflow (`MAX_PLAYER_ACTIVE_SKILL_SLOTS = 3`) vs skipped passive (`seal_rebound`)
      const nonSnipeActives = CONTENT_PACK.skills
        .filter((sk) => sk.trigger === 'active' && sk.rowTarget !== 'back')
        .slice(0, 3)
        .map((sk) => sk.id);
      expect(nonSnipeActives).toHaveLength(3);
      const fourthSlotState = makeUnitCycleState(
        mkUnit('a_slot4', 'seal_stele', 'front', {
          hp: 80,
          maxHp: 80,
          skillIds: [nonSnipeActives[0]!, nonSnipeActives[1]!, nonSnipeActives[2]!, 'echo_bell'],
        }),
      );
      expect(
        hasAutoBackRowSnipeDivergence(fourthSlotState, fourthSlotState.battle!.enemies, 0, false),
      ).toBe(false);
      const slot4Tabs = computeBattleTabPresses(
        fourthSlotState,
        fourthSlotState.battle!.enemies,
        0,
        2,
        false,
      );
      expect(slot4Tabs).toBe(1);
      expect(replayTabsOnLiveScene(fourthSlotState, 0, false, slot4Tabs)).toEqual({
        selectedTargetIndex: 2,
        hasManualTargetSelection: true,
      });

      const passiveSkippedThirdSlotState = makeUnitCycleState(
        mkUnit('a_slot3_passive', 'seal_stele', 'front', {
          hp: 80,
          maxHp: 80,
          skillIds: ['seal_rebound', nonSnipeActives[0]!, nonSnipeActives[1]!, 'echo_bell'],
        }),
      );
      expect(
        hasAutoBackRowSnipeDivergence(
          passiveSkippedThirdSlotState,
          passiveSkippedThirdSlotState.battle!.enemies,
          0,
          false,
        ),
      ).toBe(true);
      const passiveSlot3Tabs = computeBattleTabPresses(
        passiveSkippedThirdSlotState,
        passiveSkippedThirdSlotState.battle!.enemies,
        0,
        2,
        false,
      );
      expect(passiveSlot3Tabs).toBe(2);
      expect(replayTabsOnLiveScene(passiveSkippedThirdSlotState, 0, false, passiveSlot3Tabs)).toEqual({
        selectedTargetIndex: 2,
        hasManualTargetSelection: true,
      });

      // Case K edge guards (R31 StrictAudit #4): unknown `skillId` (`def === undefined`) MUST consume an
      // active slot (`echo_bell` pushed to slot 4 -> `false`/1 Tab), while blank `'   '` is skipped (`true`/2 Tabs)!
      const unknownSlotConsumedState = makeUnitCycleState(
        mkUnit('a_slot_unknown', 'seal_stele', 'front', {
          hp: 80,
          maxHp: 80,
          skillIds: ['unknown_custom_skill', nonSnipeActives[0]!, nonSnipeActives[1]!, 'echo_bell'],
        }),
      );
      expect(
        hasAutoBackRowSnipeDivergence(
          unknownSlotConsumedState,
          unknownSlotConsumedState.battle!.enemies,
          0,
          false,
        ),
      ).toBe(false);
      const unknownSlotTabs = computeBattleTabPresses(
        unknownSlotConsumedState,
        unknownSlotConsumedState.battle!.enemies,
        0,
        2,
        false,
      );
      expect(unknownSlotTabs).toBe(1);
      expect(replayTabsOnLiveScene(unknownSlotConsumedState, 0, false, unknownSlotTabs)).toEqual({
        selectedTargetIndex: 2,
        hasManualTargetSelection: true,
      });

      const blankSkippedSlotState = makeUnitCycleState(
        mkUnit('a_slot_blank', 'seal_stele', 'front', {
          hp: 80,
          maxHp: 80,
          skillIds: ['   ', nonSnipeActives[0]!, nonSnipeActives[1]!, 'echo_bell'],
        }),
      );
      expect(
        hasAutoBackRowSnipeDivergence(
          blankSkippedSlotState,
          blankSkippedSlotState.battle!.enemies,
          0,
          false,
        ),
      ).toBe(true);
      const blankSlotTabs = computeBattleTabPresses(
        blankSkippedSlotState,
        blankSkippedSlotState.battle!.enemies,
        0,
        2,
        false,
      );
      expect(blankSlotTabs).toBe(2);
      expect(replayTabsOnLiveScene(blankSkippedSlotState, 0, false, blankSlotTabs)).toEqual({
        selectedTargetIndex: 2,
        hasManualTargetSelection: true,
      });

      // Case L: end-to-end `decideBattleAction` with uncastable `uni_jade_bolt` (`charge: 0`) facing
      // `[frontBound, dead, backUnbound]` MUST emit 1 `'Tab'` (NOT 2!) so live `ExploreScene` lands on 2!
      const e2eUncastableState = makeUnitCycleState(
        mkUnit('a_e2e_jade0', 'seal_stele', 'front', {
          hp: 80,
          maxHp: 80,
          charge: 0,
          skillIds: ['seal_etch', 'uni_jade_bolt'],
        }),
        { frontBoundBackUnbound: true },
      );
      const mirrorE2eUncast = new BattleUiMirror();
      const planE2eUncast = decideBattleAction(e2eUncastableState, mirrorE2eUncast);
      const e2eUncastTabs = planE2eUncast.keys.filter((k) => k === 'Tab').length;
      expect(e2eUncastTabs).toBe(1);
      expect(mirrorE2eUncast.selectedTargetIndex).toBe(2);
      expect(replayTabsOnLiveScene(e2eUncastableState, 0, false, e2eUncastTabs)).toEqual({
        selectedTargetIndex: 2,
        hasManualTargetSelection: true,
      });

      // (3) Default maxSteps === 1200 AND CLI rejects dead `--campaign --seed` / `--campaign --seeds` combinations
      const defaultOpts = parseCliArgs([]);
      expect(defaultOpts.maxSteps).toBe(1200);
      expect(parseCliArgs(['--campaign', '--floors=5']).campaign).toBe(true);
      expect(() => parseCliArgs(['--campaign', '--seed=42'])).toThrow(/--campaign/i);
      expect(() => parseCliArgs(['--campaign', '--seeds=1,2'])).toThrow(/--campaign/i);

      // (4) Exact playthrough.ts-aligned explore loop: pin deterministic 5F boss archetypes for both
      //     `f5_warden_brazier` and `f5_abyss_fume` via bounded seed window with 0 action_ignored within default maxSteps
      const runShadowCampaignSeed = (seed: number) => {
        let st = createShadowRun(seed, 5);
        const runMirror = new BattleUiMirror();
        const recentExplorePos: string[] = [];
        let acts = 0;
        let stepsOnFloor = 0;
        let battlesOnFloor = 0;
        let actionIgnoredCount = 0;
        let saw5FBossArchetype: string | null = null;
        while (acts < defaultOpts.maxSteps && st.phase !== 'victory' && st.phase !== 'gameover') {
          const curPosKey = `${st.floor}:${st.dungeon.playerPos.x},${st.dungeon.playerPos.y}`;
          const isOsc = recentExplorePos.filter((k) => k === curPosKey).length >= 2;
          const plan =
            st.phase === 'battle'
              ? decideBattleAction(st, runMirror)
              : decideExploreAction(st, { stepsOnFloor, battlesOnFloor, avoidEncounters: !isOsc });
          const next = stepShadow(st, plan.simInput);
          if (next.lastEvents.some((ev) => ev.type === 'action_ignored')) {
            actionIgnoredCount += 1;
          }
          const enteringBattle = st.phase !== 'battle' && next.phase === 'battle';
          const leavingBattle = st.phase === 'battle' && next.phase === 'explore';
          if (enteringBattle) {
            runMirror.reset();
            battlesOnFloor += 1;
            if (next.floor === 5 && next.battle?.isBoss) {
              saw5FBossArchetype = next.battle.bossState?.archetypeId ?? null;
            }
          } else if (leavingBattle) {
            runMirror.reset();
          } else if (next.floor > st.floor) {
            stepsOnFloor = 0;
            battlesOnFloor = 0;
            recentExplorePos.length = 0;
          } else if (st.phase === 'explore' && next.phase === 'explore' && plan.simInput.type === 'move') {
            stepsOnFloor += 1;
            const revealedSecret = next.lastEvents.some((ev) => ev.type === 'secret_room_revealed');
            if (!revealedSecret) {
              recentExplorePos.push(`${next.floor}:${next.dungeon.playerPos.x},${next.dungeon.playerPos.y}`);
              if (recentExplorePos.length > 8) {
                recentExplorePos.shift();
              }
            }
          }
          st = next;
          acts += 1;
        }
        return { st, acts, actionIgnoredCount, saw5FBossArchetype };
      };

      // Scan a bounded deterministic seed window until both 5F boss archetypes are verified
      // (decoupled from single-seed RNG shifts under CONTENT_PACK expansions while asserting
      // zero ignored actions and clean termination on every scanned seed).
      const seen5FBossArchetypes = new Set<string>();
      const candidateSeeds = [
        7, 3, 1, 2, 4, 5, 6, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
        21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40,
      ];
      for (const seed of candidateSeeds) {
        const res = runShadowCampaignSeed(seed);
        expect(res.actionIgnoredCount).toBe(0);
        expect(res.st.phase === 'victory' || res.st.phase === 'gameover').toBe(true);
        expect(res.acts).toBeLessThan(defaultOpts.maxSteps);
        if (
          res.st.floor === 5 &&
          (res.saw5FBossArchetype === 'f5_warden_brazier' ||
            res.saw5FBossArchetype === 'f5_abyss_fume')
        ) {
          seen5FBossArchetypes.add(res.saw5FBossArchetype);
          if (seen5FBossArchetypes.size >= 2) {
            break;
          }
        }
      }
      expect(seen5FBossArchetypes.has('f5_warden_brazier')).toBe(true);
      expect(seen5FBossArchetypes.has('f5_abyss_fume')).toBe(true);
    },
    15_000,
  );

  it('Audit R12 Finding #2 [P1]: f5_abyss_fume tactical safety — P3 bench Metal interrupter beats risky pact AND P1 bench Water interrupter emits clean DigitN without bogus Tab focus pollution', () => {
    const baseRaw = createShadowRun(42, 5);
    const spec = getBossArchetypeSpec('f5_abyss_fume');
    expect(spec).toBeDefined();

    // Scenario A: f5_abyss_fume Phase 3 (wood, 440 pierceShield ultimate, remainingTurns=2, pact unlocked at P3,
    // high pact chance >=45%), active cannot interrupt (corrode_moss wood), bench slot 2 has healthy Metal
    // interrupter (echo_eave) with confirmed followInterrupt -> MUST switch slot 2 instead of risking attempt_pact!
    const p3ChargeSpec = spec!.phaseCharges[3]!;
    const p3Charge: BossChargeState = {
      ultimateId: p3ChargeSpec.ultimateId,
      element: p3ChargeSpec.element,
      remainingTurns: 2,
      totalTurns: p3ChargeSpec.chargeTurns,
      interruptKinds: [...p3ChargeSpec.interruptKinds],
      targetRow: p3ChargeSpec.targetRow,
      basePower: p3ChargeSpec.basePower,
      pierceShield: p3ChargeSpec.pierceShield,
      backlashDamageBp: p3ChargeSpec.backlashDamageBp,
      backlashWeakness: p3ChargeSpec.backlashWeakness,
      backlashVulnerable: p3ChargeSpec.backlashVulnerable,
    };
    const p3Boss = mkUnit('boss_f5_p3', 'corrode_fume', 'front', {
      element: 'wood',
      level: 5,
      maxHp: 220,
      hp: 70,
      atk: 24,
      def: 16,
      spd: 14,
      shield: 44,
      weakness: 4,
    });
    const p3Active = mkUnit('p0', 'corrode_moss', 'front', {
      level: 5,
      maxHp: 140,
      hp: 130,
      atk: 20,
      def: 16,
      spd: 12,
      charge: 2,
    });
    const p3MetalBench = mkUnit('p1', 'echo_eave', 'back', {
      level: 5,
      maxHp: 140,
      hp: 140,
      atk: 26,
      def: 16,
      spd: 18,
      charge: 2,
    });
    const p3State: RunState = {
      ...baseRaw,
      floor: 5,
      phase: 'battle',
      codex: { ...baseRaw.codex, entries: {}, pactedSpeciesCount: 0 },
      party: { activeIndex: 0, maxSize: 3, members: [p3Active, p3MetalBench] },
      battle: {
        encounterId: 'enc_f5_elite_abyss_fume',
        isBoss: true,
        turn: 6,
        enemies: [p3Boss],
        enemyIntents: [],
        pactTargetUid: p3Boss.uid,
        pactFactors: {
          weakness: 4,
          sameClanCount: 1,
          hostility: 0,
          chanceBp: 5500,
          breakdown: { baseBp: 3000, weaknessBp: 2500, sameClanBp: 0, hostilityPenaltyBp: 0 },
          bondCondition: null,
          conditionMet: true,
        },
        pactAttempts: 0,
        maxPactAttempts: 3,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        awaitingAction: 'player',
        skillCooldowns: {},
        bossState: {
          archetypeId: 'f5_abyss_fume',
          bossUid: p3Boss.uid,
          phase: 3,
          maxPhases: 3,
          phaseThresholdsBp: [6500, 3500],
          turnsSinceCharge: 0,
          summonCount: 1,
          charge: p3Charge,
        },
      },
    };
    const p3Mirror = new BattleUiMirror();
    const p3Plan = decideBattleAction(p3State, p3Mirror);
    expect(p3Plan.simInput).toEqual({ type: 'switch_active', memberIndex: 1 });
    expect(p3Plan.keys).toEqual(['Digit2']);

    // Scenario B: f5_abyss_fume Phase 1 (fire, ['clear_adds', 'counter_element'], remainingTurns=2) with
    // sole unbound add `corrode_abyss` (high pact chance >=45%) and healthy Water bench interrupter `seal_ink`!
    // Section 2 MUST NOT pollute Section 4c with bogus `['Tab', 'Digit2']` or lock manual target onto the add!
    const p1ChargeSpec = spec!.phaseCharges[1]!;
    const p1Charge: BossChargeState = {
      ultimateId: p1ChargeSpec.ultimateId,
      element: p1ChargeSpec.element,
      remainingTurns: 2,
      totalTurns: p1ChargeSpec.chargeTurns,
      interruptKinds: [...p1ChargeSpec.interruptKinds],
      targetRow: p1ChargeSpec.targetRow,
      basePower: p1ChargeSpec.basePower,
      pierceShield: p1ChargeSpec.pierceShield,
      backlashDamageBp: p1ChargeSpec.backlashDamageBp,
      backlashWeakness: p1ChargeSpec.backlashWeakness,
      backlashVulnerable: p1ChargeSpec.backlashVulnerable,
    };
    const p1Boss = mkUnit('boss_f5_p1', 'corrode_fume', 'front', {
      element: 'fire',
      level: 5,
      maxHp: 220,
      hp: 200,
      atk: 24,
      def: 16,
      spd: 14,
      shield: 48,
      weakness: 0,
    });
    const p1Add = mkUnit('add_f5_p1', 'corrode_abyss', 'back', {
      level: 5,
      maxHp: 110,
      hp: 65,
      atk: 16,
      def: 12,
      spd: 12,
      shield: 0,
      weakness: 4,
    });
    const p1Active = mkUnit('a0', 'ember_candle', 'front', {
      level: 5,
      maxHp: 140,
      hp: 130,
      atk: 20,
      def: 14,
      spd: 12,
      charge: 1,
    });
    const p1WaterBench = mkUnit('a1', 'seal_ink', 'back', {
      level: 5,
      maxHp: 150,
      hp: 150,
      atk: 24,
      def: 18,
      spd: 14,
      charge: 2,
    });
    const p1State: RunState = {
      ...p3State,
      party: { activeIndex: 0, maxSize: 3, members: [p1Active, p1WaterBench] },
      battle: {
        ...p3State.battle!,
        turn: 2,
        enemies: [p1Boss, p1Add],
        pactTargetUid: p1Boss.uid,
        bossState: {
          archetypeId: 'f5_abyss_fume',
          bossUid: p1Boss.uid,
          phase: 1,
          maxPhases: 3,
          phaseThresholdsBp: [6500, 3500],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: p1Charge,
        },
      },
    };
    const p1Mirror = new BattleUiMirror();
    const p1Plan = decideBattleAction(p1State, p1Mirror);
    expect(p1Plan.simInput).toEqual({ type: 'switch_active', memberIndex: 1 });
    // MUST emit clean `['Digit2']` (ZERO bogus `'Tab'` prefix!) and leave mirror unpolluted!
    expect(p1Plan.keys).toEqual(['Digit2']);
    expect(p1Mirror.selectedTargetIndex).toBe(0);
    expect(p1Mirror.hasManualTargetSelection).toBe(false);
  });

  it('Core [R67-4a][P1] + [R68-6][P2] + [R69-7][P2]: back-to-back pausePerfRecording before onRaf preserves unpaused 55ms gameplay LongTask & strategy guards undefined/null/sparse battle/party', async () => {
    // (1) [R67-4a]: pause #1 -> resume (before onRaf!) -> 55ms unpaused gameplay LongTask -> pause #2 -> resume + onRaf
    vi.useFakeTimers();
    probeEnv = installControlledProbeEnv();
    await markGameplayReady(probeEnv.page);
    probeEnv.tickRaf(16.7); // prevRafTs = 1016.7

    await pausePerfRecording(probeEnv.page); // pause #1 starts at 1016.7
    probeEnv.advanceNow(10); // 1026.7
    // Call raw resumePerfRecording() directly (no onRaf fired yet -> skipGameplayRafRemaining=1, activePerfResumeTs=1026.7)
    await probeEnv.page.evaluate('window.__ncPlaytestProbe.resumePerfRecording()');

    // Unpaused live gameplay gap [1026.7, 1110]: genuine 55ms LongTask at [1040, 1095]!
    probeEnv.emitLongTask(1040, 55);
    probeEnv.advanceNow(83.3); // now = 1110

    // Pause #2 arrives BEFORE any onRaf drained pause #1's skip!
    await pausePerfRecording(probeEnv.page); // MUST flush pause #1 [1016.7, 1026.7] and open pause #2 at 1110!
    probeEnv.advanceNow(15); // 1125
    const resume2 = resumePerfRecordingWithStatus(probeEnv.page, 600);
    probeEnv.tickRaf(16.7); // closes pause #2 at 1141.7
    await expect(resume2).resolves.toBe(true);

    const lt = probeEnv.getTelemetry().longTasks;
    expect(lt.gameplayCount).toBe(1);
    expect(lt.gameplayMaxMs).toBe(55);
    const pauseState = await probeEnv.page.evaluate<{
      readonly pauseWindowCount: number;
      readonly resumeTimeoutCount: number;
    }>('window.__ncPlaytestProbe.getPerfPauseState()');
    expect(pauseState.pauseWindowCount).toBe(2);
    expect(pauseState.resumeTimeoutCount).toBe(0);

    // Also guard stale waitResumeSettled timer from pause #A expiring after pause #B starts (pauseEpoch):
    const beforeStaleCount = (
      await probeEnv.page.evaluate<{ readonly pauseWindowCount: number }>(
        'window.__ncPlaytestProbe.getPerfPauseState()',
      )
    ).pauseWindowCount;
    await pausePerfRecording(probeEnv.page);
    const staleResumeA = resumePerfRecordingWithStatus(probeEnv.page, 50);
    await pausePerfRecording(probeEnv.page); // increments pauseEpoch and flushes pause #A!
    await probeEnv.page.evaluate('window.__ncPlaytestProbe.resumePerfRecording()');
    await vi.advanceTimersByTimeAsync(60); // pause #A timer fires during pause #B's drain wait
    await expect(staleResumeA).resolves.toBe(true);
    const afterStaleState = await probeEnv.page.evaluate<{
      readonly resumeTimeoutCount: number;
      readonly skipGameplayRafRemaining: number;
      readonly pauseActive: boolean;
      readonly pauseWindowCount: number;
    }>('window.__ncPlaytestProbe.getPerfPauseState()');
    expect(afterStaleState.resumeTimeoutCount).toBe(0);
    expect(afterStaleState.skipGameplayRafRemaining).toBe(1);
    expect(afterStaleState.pauseActive).toBe(true);
    expect(afterStaleState.pauseWindowCount).toBe(beforeStaleCount + 1);
    probeEnv.tickRaf(16.7);
    const afterDrainB = await probeEnv.page.evaluate<{
      readonly skipGameplayRafRemaining: number;
      readonly pauseActive: boolean;
      readonly pauseWindowCount: number;
    }>('window.__ncPlaytestProbe.getPerfPauseState()');
    expect(afterDrainB.skipGameplayRafRemaining).toBe(0);
    expect(afterDrainB.pauseActive).toBe(false);
    expect(afterDrainB.pauseWindowCount).toBe(beforeStaleCount + 2);

    // (2) [R68-6]: BattleUiMirror.resolveSelectedTargetIndex accepts undefined (matches ExploreScene battle == null)
    const mirror = new BattleUiMirror();
    mirror.selectedTargetIndex = 2;
    mirror.hasManualTargetSelection = true;
    expect(mirror.resolveSelectedTargetIndex(undefined)).toBe(0);
    expect(mirror.selectedTargetIndex).toBe(0);
    expect(mirror.hasManualTargetSelection).toBe(false);

    // (3) [R69-7]: decideBattleAction survives battle.enemies=null & sparse [null, null, unit] party (chooseBestBenchMember),
    //     and shouldAcceptBloodPactAltar/getPartyHealthSummary return false without throwing on null/sparse party
    const base = createShadowRun(42, 5);
    expect(base.altarMode).toBe(true);
    const nullEnemiesState = {
      ...base,
      phase: 'battle' as const,
      battle: {
        encounterId: 'enc_null_foes',
        isBoss: false,
        turn: 1,
        enemies: null as unknown as CreatureInstance[],
        enemyIntents: [],
        pactTargetUid: '',
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 0,
          chanceBp: 0,
          breakdown: { baseBp: 0, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
          bondCondition: null,
          conditionMet: false,
        },
        pactAttempts: 0,
        maxPactAttempts: 3,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        awaitingAction: 'player' as const,
        skillCooldowns: {},
      },
    };
    const fallbackPlan = decideBattleAction(nullEnemiesState, new BattleUiMirror());
    expect(fallbackPlan.reason).toBe('fallback_no_living_enemies');

    const sparseFaintedPartyBattle: RunState = {
      ...nullEnemiesState,
      party: {
        activeIndex: 0,
        maxSize: 3,
        members: [null, null, mkUnit('s2', 'echo_eave', 'back', { hp: 70, maxHp: 78 })] as unknown as CreatureInstance[],
      },
      battle: {
        ...nullEnemiesState.battle,
        enemies: [null, mkUnit('e1', 'corrode_moss', 'front', { hp: 60, maxHp: 60 })] as unknown as CreatureInstance[],
      },
    };
    const sparseSwitchPlan = decideBattleAction(sparseFaintedPartyBattle, new BattleUiMirror());
    expect(sparseSwitchPlan.simInput).toEqual({ type: 'switch_active', memberIndex: 2 });

    const nullPartyState = { ...base, party: null as unknown as RunState['party'] };
    const altarArg = {
      kind: 'vitality_pact',
      hpCostPct: 20,
      offerId: 'alt_null',
      title: 'test',
      summary: 'test',
    } as unknown as Parameters<typeof shouldAcceptBloodPactAltar>[1];
    expect(shouldAcceptBloodPactAltar(nullPartyState, altarArg)).toBe(false);
    expect(
      shouldAcceptBloodPactAltar(
        { ...base, party: { activeIndex: 0, maxSize: 3, members: null as unknown as CreatureInstance[] } },
        altarArg,
      ),
    ).toBe(false);

    const sparsePartyState: RunState = {
      ...base,
      party: {
        activeIndex: 0,
        maxSize: 3,
        members: [null, undefined, mkUnit('s2', 'echo_eave', 'back', { hp: 70, maxHp: 78 })] as unknown as CreatureInstance[],
      },
    };
    expect(shouldAcceptBloodPactAltar(sparsePartyState, altarArg)).toBe(false);
  });

  it('Audit R13 [#1][P1] + [#2][P1] + [#4][P2] + [#5][P2] + [#6][P2]: post-resume LongTask preservation without pause #2, resumeTimeoutCount telemetry & budget failure, merged pause overlap, living-active sparse party guards, validPartyCount/isBossTargetEnemy parity & --campaign CLI rejections', async () => {
    // (1) [#1][P1]: pause -> resume (NO pause #2!) -> genuine 55ms post-resume gameplay LongTask
    //     MUST be preserved before onRaf AND after waitResumeSettled timeout (keeping normal 1-rAF compositor drain contract)!
    vi.useFakeTimers();
    probeEnv = installControlledProbeEnv();
    await markGameplayReady(probeEnv.page);
    probeEnv.tickRaf(16.7); // now = 1016.7

    await pausePerfRecording(probeEnv.page); // pause [1016.7, 1026.7]
    probeEnv.advanceNow(10); // 1026.7
    await probeEnv.page.evaluate('window.__ncPlaytestProbe.resumePerfRecording()');
    probeEnv.emitLongTask(1040, 55); // strictly AFTER resumeTs = 1026.7!
    probeEnv.advanceNow(73.3); // now = 1100

    // Before onRaf: getTelemetry() MUST NOT swallow [1040, 1095] (activeEnd clamped to activePerfResumeTs=1026.7)!
    expect(probeEnv.getTelemetry().longTasks.gameplayCount).toBe(1);
    expect(probeEnv.getTelemetry().longTasks.gameplayMaxMs).toBe(55);

    // Wait-resume timeout (600ms stalled rAF): close window at resumeFloor (NOT +600ms now),
    // preserving genuine post-resume 70ms freeze LongTask AND exporting resumeTimeoutCount=1!
    await resetPerfBuffers(probeEnv.page);
    await markGameplayReady(probeEnv.page);
    probeEnv.tickRaf(16.7); // 1116.7
    await pausePerfRecording(probeEnv.page); // 1116.7
    probeEnv.advanceNow(10); // 1126.7
    const primaryWait = resumePerfRecordingWithStatus(probeEnv.page, 600);
    // Nit B: redundant shorter waiter while already waiting on the same epoch MUST share primaryWait (never fire at 50ms!)
    const redundantWait = resumePerfRecordingWithStatus(probeEnv.page, 50);
    await vi.advanceTimersByTimeAsync(60);
    expect(probeEnv.getTelemetry().resumeTimeoutCount).toBe(0);

    probeEnv.emitLongTask(1200, 70); // genuine freeze inside [1126.7, 1726.7]
    probeEnv.advanceNow(600); // 1726.7
    await vi.advanceTimersByTimeAsync(550);
    await expect(primaryWait).resolves.toBe(false);
    await expect(redundantWait).resolves.toBe(false);
    const afterTimeoutTel = probeEnv.getTelemetry();
    expect(afterTimeoutTel.resumeTimeoutCount).toBe(1);
    expect(afterTimeoutTel.longTasks.gameplayCount).toBe(1);
    expect(afterTimeoutTel.longTasks.gameplayMaxMs).toBe(70);

    // aggregateProbeTelemetry sums resumeTimeoutCount across segments & validateRunPerfBudget rejects > 0!
    const mkSeg = (rtc: number): ProbeTelemetrySegment => ({
      errors: [],
      warnings: [],
      framePacing: {
        totalFrames: 10,
        medianMs: 16.7,
        effectiveHz: 60,
        maxFrameMs: 16.8,
        p95Ms: 16.8,
        p99Ms: 16.8,
        over20ms: 0,
        over33ms: 0,
        over50ms: 0,
        droppedFramesVsMedian: 0,
        maxExcessOverMedianMs: 0.1,
        bootFrames: 0,
        bootMaxFrameMs: 0,
      },
      longTasks: {
        supported: true,
        bootCount: 0,
        bootMaxMs: 0,
        gameplayCount: 0,
        gameplayMaxMs: 0,
        gameplayTotalMs: 0,
        totalCount: 0,
        maxDurationMs: 0,
      },
      battleEntries: [],
      resumeTimeoutCount: rtc,
      rawFrames: { gameplayFrameDeltas: [16.7, 16.7, 16.7], bootFrameDeltas: [] },
    });
    const agg = aggregateProbeTelemetry([mkSeg(1), mkSeg(2)]);
    expect(agg.resumeTimeoutCount).toBe(3);
    const budgetErrs = validateRunPerfBudget({
      runLabel: 'r13-timeout-check',
      framePacing: agg.framePacing,
      longTasks: agg.longTasks,
      resumeTimeoutCount: agg.resumeTimeoutCount,
    });
    expect(budgetErrs.some((e) => e.includes('timed out 3 time(s)'))).toBe(true);

    // (2) [#5][P2]: Adjacent pauses summed (60/80 = 75% > 50% -> filtered), overlapping pauses merged (no double-subtraction),
    //     and non-finite NaN duration NOT falsely matched!
    await resetPerfBuffers(probeEnv.page);
    await markGameplayReady(probeEnv.page);
    probeEnv.tickRaf(16.7);
    const tBase = probeEnv.getNow();
    // Two adjacent pauses [tBase, tBase+30] (closed via back-to-back flush at resumeTs) + [tBase+35, tBase+65]
    await pausePerfRecording(probeEnv.page); // [tBase, tBase+30]
    probeEnv.advanceNow(30);
    await probeEnv.page.evaluate('window.__ncPlaytestProbe.resumePerfRecording()');
    probeEnv.advanceNow(5); // tBase+35 (gap = 5ms)
    await pausePerfRecording(probeEnv.page); // flushes [tBase, tBase+30], opens [tBase+35, tBase+65]
    probeEnv.advanceNow(30); // tBase+65
    await probeEnv.page.evaluate('window.__ncPlaytestProbe.resumePerfRecording()');
    probeEnv.advanceNow(15); // tBase+80 (before onRaf -> activeEnd clamped to tBase+65)
    probeEnv.emitLongTask(tBase, 80); // 30ms + 30ms = 60ms paused / 80ms = 75% (each alone 37.5% <= 50%!) -> MUST be filtered!
    expect(probeEnv.getTelemetry().longTasks.gameplayCount).toBe(0);

    // NaN duration must NOT be classified as a 0ms paused point inside [tBase, tBase+30]!
    probeEnv.emitLongTask(tBase + 5, Number.NaN);
    expect(probeEnv.getTelemetry().longTasks.totalCount).toBe(1);

    // Positive Chromium vsync skew overlapping pauses inside a 100ms battle entry:
    // Pause #1 [b0+20, b0+40] drains via onRaf with positive-skew ts = b0+50 -> window [b0+20, b0+50] (30ms)
    // Pause #2 opens at now = b0+42, resumes at b0+60 -> window [b0+42, b0+60] (18ms)
    // Merged union = [b0+20, b0+60] = 40ms -> unpaused = 60ms (NOT 100 - 30 - 18 = 52ms!)
    probeEnv.tickRaf(1); // drain pause #2 above cleanly
    const b0 = probeEnv.getNow();
    await probeEnv.page.evaluate('window.__ncPlaytestProbe.beginBattleEntry()');
    probeEnv.advanceNow(20); // b0+20
    await pausePerfRecording(probeEnv.page);
    probeEnv.advanceNow(20); // b0+40
    await probeEnv.page.evaluate('window.__ncPlaytestProbe.resumePerfRecording()');
    probeEnv.tickRaf(2, b0 + 50); // now = b0+42, positive-skew rAF ts = b0+50 -> closes [b0+20, b0+50]
    await pausePerfRecording(probeEnv.page); // opens at b0+42
    probeEnv.advanceNow(18); // b0+60
    await probeEnv.page.evaluate('window.__ncPlaytestProbe.resumePerfRecording()');
    probeEnv.advanceNow(40); // b0+100 (also verifies post-resume unpaused gap [b0+60, b0+100] is NOT swallowed before onRaf!)
    const entryMetric = await probeEnv.page.evaluate<{ readonly entranceDurationMs: number }>(
      'window.__ncPlaytestProbe.endBattleEntry()',
    );
    expect(entryMetric.entranceDurationMs).toBe(60);

    // Nit C: awaitGameplayRafAnchor MUST NOT return true via `prevRafTs >= null` after resetPerfBuffers()
    await resetPerfBuffers(probeEnv.page);
    probeEnv.tickRaf(16.7);
    probeEnv.advanceNow(5); // gameplayReadyTs = prevRafTs + 5 -> anchorPromise is genuinely pending
    const anchorPromise = markGameplayReadyAndAnchor(probeEnv.page, 50);
    await resetPerfBuffers(probeEnv.page); // resets gameplayReadyTs = null
    probeEnv.tickRaf(16.7); // prevRafTs is now non-null while gameplayReadyTs === null!
    await vi.advanceTimersByTimeAsync(60);
    await expect(anchorPromise).resolves.toBe(false);

    // (3) [#2][P1] + [#4][P2] + Nit D: Living-active sparse party & enemy guards across all deep branches!
    const base = createShadowRun(42, 5);
    const livingActive = mkUnit('a0', 'echo_eave', 'front', { hp: 70, maxHp: 78, charge: 1 });
    const livingBench = mkUnit('a2', 'corrode_moss', 'back', { hp: 80, maxHp: 84, charge: 2 });
    const sparseE1 = mkUnit('e1', 'ember_candle', 'front', { hp: 80, maxHp: 84, weakness: 0, hostility: 20 });
    const sparseE2 = mkUnit('e2', 'seal_ink', 'back', { hp: 70, maxHp: 80, weakness: 1, hostility: 10 });
    const mkSparseBattle = (overrides: Partial<NonNullable<RunState['battle']>> = {}, partyOverrides?: Partial<RunState['party']>): RunState => ({
      ...base,
      phase: 'battle',
      party: {
        activeIndex: 0,
        maxSize: 3,
        members: [livingActive, null, livingBench] as unknown as CreatureInstance[],
        ...partyOverrides,
      },
      battle: {
        encounterId: 'enc_r13_sparse',
        isBoss: false,
        turn: 1,
        enemies: [null, sparseE1, sparseE2] as unknown as CreatureInstance[],
        enemyIntents: [],
        pactTargetUid: sparseE2.uid, // forces computeEffectivePactFactorsForTarget recomputation on sparseE1!
        pactFactors: {
          weakness: 1,
          sameClanCount: 0,
          hostility: 10,
          chanceBp: 2800,
          breakdown: { baseBp: 2500, weaknessBp: 800, sameClanBp: 0, hostilityPenaltyBp: 500 },
          bondCondition: null,
          conditionMet: true,
        },
        pactAttempts: 0,
        maxPactAttempts: 3,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        awaitingAction: 'player',
        skillCooldowns: {},
        ...overrides,
      },
    });

    // (a) Turn 1 findBenchPactSetupMember + computeEffectivePactFactorsForTarget
    expect(() => decideBattleAction(mkSparseBattle(), new BattleUiMirror())).not.toThrow();
    // (b) Low-HP switch loop (active hpRatio = 0.25)
    expect(() =>
      decideBattleAction(
        mkSparseBattle({}, { members: [{ ...livingActive, hp: 18 }, null, livingBench] as unknown as CreatureInstance[] }),
        new BattleUiMirror(),
      ),
    ).not.toThrow();
    // (c) Turn-12 stalemate breaker loop
    expect(() => decideBattleAction(mkSparseBattle({ turn: 12 }), new BattleUiMirror())).not.toThrow();
    // (d) Charging boss (plannedBossSwitchIdx remainingTurns=2 & urgentBossOnEnterSwitchIdx remainingTurns=1)
    const kilnSpec = getBossArchetypeSpec('f3_kiln')!;
    const kilnChargeSpec = kilnSpec.phaseCharges[2]!;
    const sparseBossCharge: BossChargeState = {
      ultimateId: kilnChargeSpec.ultimateId,
      element: kilnChargeSpec.element,
      remainingTurns: 2,
      totalTurns: kilnChargeSpec.chargeTurns,
      interruptKinds: [...kilnChargeSpec.interruptKinds],
      targetRow: kilnChargeSpec.targetRow,
      basePower: kilnChargeSpec.basePower,
      pierceShield: kilnChargeSpec.pierceShield,
      backlashDamageBp: kilnChargeSpec.backlashDamageBp,
      backlashWeakness: kilnChargeSpec.backlashWeakness,
      backlashVulnerable: kilnChargeSpec.backlashVulnerable,
    };
    const mkBossState = (remainingTurns: number) =>
      mkSparseBattle({
        isBoss: true,
        bossState: {
          archetypeId: 'f3_kiln',
          bossUid: sparseE1.uid,
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: { ...sparseBossCharge, remainingTurns },
        },
      });
    expect(() => decideBattleAction(mkBossState(2), new BattleUiMirror())).not.toThrow();
    expect(() => decideBattleAction(mkBossState(1), new BattleUiMirror())).not.toThrow();

    // (e) chooseBestShrineOptionIndex with filtered relic + sparse party, shouldAcceptEliteTrial(null), decideExploreAction sparse
    const filteredRelic = CONTENT_PACK.relics.find((r) =>
      r.effects.some((ef) => ef.clanFilter !== undefined || ef.elementFilter !== undefined),
    )!;
    const sparseMembers = [livingActive, null, livingBench] as unknown as CreatureInstance[];
    expect(() => chooseBestShrineOptionIndex([filteredRelic.id], sparseMembers)).not.toThrow();
    expect(
      shouldAcceptEliteTrial(
        null as unknown as RunState,
        { kind: 'blood_duel', rewardKind: 'relic', resolved: false } as unknown as Parameters<typeof shouldAcceptEliteTrial>[1],
      ),
    ).toBe(false);
    expect(
      shouldAcceptEliteTrial(
        base,
        null as unknown as Parameters<typeof shouldAcceptEliteTrial>[1],
      ),
    ).toBe(false);
    expect(() =>
      decideExploreAction(
        {
          ...base,
          party: {
            activeIndex: 0,
            maxSize: 3,
            members: [{ ...livingActive, hp: 10 }, null, livingBench] as unknown as CreatureInstance[],
          },
        },
        { stepsOnFloor: 1, battlesOnFloor: 0, avoidEncounters: false },
      ),
    ).not.toThrow();

    // Nit D: getActiveSkillSlots tolerates non-array / empty / non-string skillIds
    expect(
      getActiveSkillSlots({ ...livingActive, skillIds: null as unknown as string[] }).map((s) => s.skillId),
    ).toEqual(['basic_strike', 'probe_weakness']);
    expect(
      getActiveSkillSlots({ ...livingActive, skillIds: ['', null as unknown as string, 'basic_strike'] }).map(
        (s) => s.skillId,
      ),
    ).toEqual(['basic_strike']);

    // (4) [#4][P2]: validPartyCount === 2 (< maxSize 3) on sparse [active, null, bench] -> direct KeyP, NO replace modal!
    const highPactSparse = mkSparseBattle({
      enemies: [null, sparseE2] as unknown as CreatureInstance[],
      pactTargetUid: sparseE2.uid,
      pactFactors: {
        weakness: 4,
        sameClanCount: 1,
        hostility: 0,
        chanceBp: 8500,
        breakdown: { baseBp: 4500, weaknessBp: 3200, sameClanBp: 800, hostilityPenaltyBp: 0 },
        bondCondition: null,
        conditionMet: true,
      },
    });
    const highPactPlan = decideBattleAction(highPactSparse, new BattleUiMirror());
    expect(highPactPlan.expectsPactReplaceModal).toBe(false);
    expect(highPactPlan.keys).toEqual(['KeyP']);
    expect(highPactPlan.simInput).toEqual({ type: 'attempt_pact', targetIndex: 1 });

    // [#4][P2]: isBossTargetEnemy parity on sparse boss `[null, bossWithoutBondCond]` -> requires `shield_broken` (`unmet`)!
    const noCondSpecies = CONTENT_PACK.species.find((s) => s.bondCondition === undefined)!;
    const sparseBossUnit = mkUnit('boss_at_1', noCondSpecies.id, 'front', { hp: 90, maxHp: 120, weakness: 4 });
    const sparseBossState = mkSparseBattle({
      isBoss: true,
      enemies: [null, sparseBossUnit] as unknown as CreatureInstance[],
      pactTargetUid: 'other_uid', // force recomputation via computeEffectivePactFactorsForTarget
      enemyShieldBroken: false,
      brokenEnemyUids: [],
    });
    const dummyDom: DomSnapshot = {
      ready: true,
      floorBadgeText: '第 1/5 层',
      floor: 1,
      maxFloors: 5,
      stepCount: 0,
      relicCount: 0,
      relicIds: [],
      codexPactedCount: 3,
      minimapHidden: true,
      floorTelemetryVisible: false,
      playerX: null,
      playerY: null,
      motionBtnText: '动画：完整',
      motionBtnTitle: '',
      motionAttr: 'full',
      osReducedMedia: false,
      bindingBarVisible: true,
      bindingTargetName: noCondSpecies.name,
      bindingChancePct: 57,
      conditionPillState: 'unmet',
      battleChasePillVisible: false,
      baseCampOpen: false,
      shrineOpen: false,
      sanctuaryOpen: false,
      pactReplaceOpen: false,
      settlementOpen: false,
      settlementOutcome: null,
      partySlots: [],
    };
    const bossCondErrors = verifyDomMatchesShadow(dummyDom, sparseBossState, {
      selectedTargetIndex: 1,
      checkBindingChance: false,
    });
    expect(bossCondErrors.filter((e) => e.includes('condition pill state'))).toEqual([]);
    // Negative control: reverting isBossTargetEnemy or passing 'hidden' MUST trigger 'condition pill state mismatch'!
    expect(
      verifyDomMatchesShadow({ ...dummyDom, conditionPillState: 'hidden' }, sparseBossState, {
        selectedTargetIndex: 1,
        checkBindingChance: false,
      }).some((e) => e.includes('condition pill state mismatch')),
    ).toBe(true);
    // [R2-#2]: verifyDomMatchesShadow survives party=null / members=null across BOTH party-slot loops
    expect(() =>
      verifyDomMatchesShadow(
        dummyDom,
        { ...sparseBossState, party: { activeIndex: 0, maxSize: 3, members: null as unknown as CreatureInstance[] } },
        { selectedTargetIndex: 1, checkBindingChance: false },
      ),
    ).not.toThrow();

    // (5) [#6][P2] + Nit F: --campaign rejects ignored CLI flags & formatReloadSegmentsLine stamps SHOTS_ON tag!
    expect(() => parseCliArgs(['--campaign', '--verify-determinism'])).toThrow(/--campaign/i);
    expect(() => parseCliArgs(['--campaign', '--stop-after-floor=2'])).toThrow(/--campaign/i);
    expect(() => parseCliArgs(['--campaign', '--stop-after-floors=2'])).toThrow(/--campaign/i);
    expect(() => parseCliArgs(['--campaign', '--target-floor=2'])).toThrow(/--campaign/i);

    const sampleSeg = {
      frames: 100,
      medianMs: 16.7,
      effectiveHz: 60,
      maxFrameMs: 16.8,
      p95Ms: 16.8,
      p99Ms: 16.8,
      over50ms: 0,
      droppedFramesVsMedian: 0,
      bootMaxFrameMs: 50,
      gameplayLongTasks: 0,
      bootLongTasks: 0,
      longTasksSupported: true,
    };
    const shotReloadLine = formatReloadSegmentsLine(
      { preReload: sampleSeg, postReload: sampleSeg },
      { screenshotsEnabled: true },
    );
    expect(shotReloadLine).toContain(SHOTS_ON_NON_COMPARABLE_TAG);
    const cleanReloadLine = formatReloadSegmentsLine(
      { preReload: sampleSeg, postReload: sampleSeg },
      { screenshotsEnabled: false },
    );
    expect(cleanReloadLine).not.toContain(SHOTS_ON_NON_COMPARABLE_TAG);
  });

  it('Core [R72-1][P1] + [R72-6][P2]: bossState.charge.interruptKinds=null does not throw, and switch_pact_setup restores pre-boss focus without bogus Tab prefix', () => {
    const base = createShadowRun(42, 5);
    const kilnSpec = getBossArchetypeSpec('f3_kiln')!;
    const kilnCharge = kilnSpec.phaseCharges[2]!;
    const active = mkUnit('a0', 'echo_eave', 'front', { hp: 78, maxHp: 78, charge: 0 });
    const setupBench = mkUnit('a1', 'corrode_moss', 'back', { hp: 84, maxHp: 84, charge: 0 });
    const boss = mkUnit('b0', 'ember_kiln', 'front', { hp: 160, maxHp: 180, shield: 20 });

    // (1) [R72-1][P1]: malformed `interruptKinds: null` (matches sibling @mon-boss [R71-5] hardening)
    const nullKindsState: RunState = {
      ...base,
      floor: 3,
      phase: 'battle',
      party: { activeIndex: 0, maxSize: 3, members: [active, setupBench] },
      battle: {
        encounterId: 'enc_r72_null_kinds',
        isBoss: true,
        turn: 2,
        enemies: [boss],
        enemyIntents: [],
        pactTargetUid: boss.uid,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 10,
          chanceBp: 1500,
          breakdown: { baseBp: 2000, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 500 },
          bondCondition: null,
          conditionMet: false,
        },
        pactAttempts: 0,
        maxPactAttempts: 3,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        awaitingAction: 'player',
        skillCooldowns: {},
        bossState: {
          archetypeId: 'f3_kiln',
          bossUid: boss.uid,
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: {
            ultimateId: kilnCharge.ultimateId,
            element: kilnCharge.element,
            remainingTurns: 2,
            totalTurns: kilnCharge.chargeTurns,
            interruptKinds: null as unknown as BossChargeState['interruptKinds'],
            targetRow: kilnCharge.targetRow,
            basePower: kilnCharge.basePower,
            pierceShield: kilnCharge.pierceShield,
            backlashDamageBp: kilnCharge.backlashDamageBp,
            backlashWeakness: kilnCharge.backlashWeakness,
            backlashVulnerable: kilnCharge.backlashVulnerable,
          },
        },
      },
    };
    expect(() => decideBattleAction(nullKindsState, new BattleUiMirror())).not.toThrow();

    // (2) [R72-6][P2]: front enemy is already bound in Codex -> Section 2 tabs to unbound back enemy;
    //     when Section 5 (`switch_pact_setup`) switches in `corrode_moss`, MUST restore pre-focus -> clean ['Digit2']!
    const boundFront = mkUnit('f0', 'echo_eave', 'front', { element: 'earth', hp: 70, maxHp: 78, weakness: 0 });
    const unboundBack = mkUnit('f1', 'seal_ink', 'back', { element: 'water', hp: 80, maxHp: 80, weakness: 0, hostility: 45 });
    const activeNoSetup = mkUnit('a0_ns', 'ember_candle', 'front', {
      element: 'earth',
      hp: 120,
      maxHp: 120,
      charge: 0,
      skillIds: ['basic_strike'],
    });
    const mossSetup = mkUnit('a1_ms', 'corrode_moss', 'back', { element: 'wood', hp: 200, maxHp: 200, charge: 0 });
    const setupTabState: RunState = {
      ...base,
      floor: 1,
      phase: 'battle',
      party: { activeIndex: 0, maxSize: 3, members: [activeNoSetup, mossSetup] },
      battle: {
        encounterId: 'enc_r72_setup_tab',
        isBoss: false,
        turn: 1,
        enemies: [boundFront, unboundBack],
        enemyIntents: [],
        pactTargetUid: boundFront.uid,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 0,
          chanceBp: 2500,
          breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
          bondCondition: null,
          conditionMet: true,
        },
        pactAttempts: 0,
        maxPactAttempts: 3,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        awaitingAction: 'player',
        skillCooldowns: {},
      },
    };
    const setupMirror = new BattleUiMirror();
    const setupPlan = decideBattleAction(setupTabState, setupMirror);
    expect(setupPlan.reason).toBe('switch_pact_setup_to_slot_2');
    expect(setupPlan.simInput).toEqual({ type: 'switch_active', memberIndex: 1 });
    expect(setupPlan.keys).toEqual(['Digit2']);
    expect(setupMirror.selectedTargetIndex).toBe(0);
    expect(setupMirror.hasManualTargetSelection).toBe(false);
  });

  it('Core [R74-3][P1] + [R74-4][P1]: waitResumeSettled & awaitGameplayRafAnchor cancel pending pollRafId on timeout, and strategy guards dungeon=null, relics=null/[null] & sanctuaries=[null]', async () => {
    // (1) [R74-3][P1]: verify cancelAnimationFrame is called for both waitResumeSettled and awaitGameplayRafAnchor timeouts
    vi.useFakeTimers();
    probeEnv = installControlledProbeEnv();
    const cancelledIds: number[] = [];
    const g = globalThis as Record<string, unknown>;
    const win = g.window as Record<string, unknown>;
    const hadGlobalCancelRaf = Object.prototype.hasOwnProperty.call(g, 'cancelAnimationFrame');
    const prevCancelRaf = g.cancelAnimationFrame;
    const hadWinCancelRaf = Object.prototype.hasOwnProperty.call(win, 'cancelAnimationFrame');
    const prevWinCancelRaf = win.cancelAnimationFrame;
    const cancelSpy = (id: number) => {
      cancelledIds.push(id);
    };
    g.cancelAnimationFrame = cancelSpy;
    win.cancelAnimationFrame = cancelSpy;
    try {
      await markGameplayReady(probeEnv.page);
      probeEnv.tickRaf(16.7);
      await pausePerfRecording(probeEnv.page);
      probeEnv.advanceNow(10);
      const resumeWait = resumePerfRecordingWithStatus(probeEnv.page, 50);
      await vi.advanceTimersByTimeAsync(60);
      await expect(resumeWait).resolves.toBe(false);
      expect(cancelledIds.length).toBeGreaterThanOrEqual(1);

      const countBeforeAnchor = cancelledIds.length;
      await resetPerfBuffers(probeEnv.page);
      probeEnv.tickRaf(16.7);
      probeEnv.advanceNow(5);
      const anchorWait = markGameplayReadyAndAnchor(probeEnv.page, 50);
      await vi.advanceTimersByTimeAsync(60);
      await expect(anchorWait).resolves.toBe(false);
      expect(cancelledIds.length).toBeGreaterThan(countBeforeAnchor);
    } finally {
      if (hadGlobalCancelRaf) {
        g.cancelAnimationFrame = prevCancelRaf;
      } else {
        delete g.cancelAnimationFrame;
      }
      if (hadWinCancelRaf) {
        win.cancelAnimationFrame = prevWinCancelRaf;
      } else {
        delete win.cancelAnimationFrame;
      }
    }

    // (2) [R74-4][P1]: null/sparse dungeon, relics, sanctuaries, altar/trial/party across strategy entrypoints
    const base = createShadowRun(42, 5);
    const altarArg = { kind: 'vitality_pact', hpCostPct: 20 } as Parameters<typeof shouldAcceptBloodPactAltar>[1];
    const trialArg = { kind: 'iron_gauntlet', rewardKind: 'rare_relic', resolved: false } as const;

    expect(shouldAcceptBloodPactAltar(base, null as unknown as typeof altarArg)).toBe(false);
    expect(
      shouldAcceptBloodPactAltar({ ...base, dungeon: null as unknown as RunState['dungeon'] }, altarArg),
    ).toBe(false);
    expect(
      shouldAcceptBloodPactAltar(
        {
          ...base,
          relics: null as unknown as RunState['relics'],
          dungeon: { ...base.dungeon, sanctuaries: [null] as unknown as RunState['dungeon']['sanctuaries'] },
        },
        altarArg,
      ),
    ).toBe(true);
    expect(
      shouldAcceptBloodPactAltar(
        {
          ...base,
          relics: [null] as unknown as RunState['relics'],
        },
        altarArg,
      ),
    ).toBe(true);
    expect(
      shouldAcceptEliteTrial({ ...base, dungeon: null as unknown as RunState['dungeon'] }, trialArg),
    ).toBe(false);
    expect(
      shouldAcceptEliteTrial({ ...base, relics: null as unknown as RunState['relics'] }, trialArg),
    ).toBe(false);
    expect(
      shouldAcceptEliteTrial({ ...base, relics: [null] as unknown as RunState['relics'] }, trialArg),
    ).toBe(false);
    expect(() =>
      decideExploreAction(
        { ...base, dungeon: null as unknown as RunState['dungeon'], party: null as unknown as RunState['party'] },
        { stepsOnFloor: 0, battlesOnFloor: 0 },
      ),
    ).not.toThrow();

    // [R14 P1-1]: decideExploreAction with non-null dungeon, F1 elite, relics=null/[null] & sparse [null] node arrays
    const f1ExploreElite = {
      id: 'enc_f1_elite_explore',
      tier: 'elite' as const,
      pos: { x: base.dungeon.stairsPos.x, y: base.dungeon.stairsPos.y },
      speciesIds: ['ember_candle', 'corrode_moss'],
      resolved: false,
      alerted: false,
    };
    const sparseExploreDungeon: RunState['dungeon'] = {
      ...base.dungeon,
      encounters: [null, f1ExploreElite] as unknown as RunState['dungeon']['encounters'],
      shrines: [null, ...base.dungeon.shrines] as unknown as RunState['dungeon']['shrines'],
      sanctuaries: [null, ...(base.dungeon.sanctuaries ?? [])] as unknown as RunState['dungeon']['sanctuaries'],
      vaults: [null, ...(base.dungeon.vaults ?? [])] as unknown as RunState['dungeon']['vaults'],
      secretRooms: [null, ...(base.dungeon.secretRooms ?? [])] as unknown as RunState['dungeon']['secretRooms'],
      altars: [null, ...(base.dungeon.altars ?? [])] as unknown as RunState['dungeon']['altars'],
      eliteTrials: [null, ...(base.dungeon.eliteTrials ?? [])] as unknown as RunState['dungeon']['eliteTrials'],
      traps: [null, ...(base.dungeon.traps ?? [])] as unknown as RunState['dungeon']['traps'],
    };
    expect(() =>
      decideExploreAction(
        { ...base, floor: 1, relics: null as unknown as RunState['relics'], dungeon: sparseExploreDungeon },
        { stepsOnFloor: 2, battlesOnFloor: 0, avoidEncounters: true },
      ),
    ).not.toThrow();
    expect(() =>
      decideExploreAction(
        { ...base, floor: 1, relics: [null] as unknown as RunState['relics'], dungeon: sparseExploreDungeon },
        { stepsOnFloor: 2, battlesOnFloor: 0, avoidEncounters: true },
      ),
    ).not.toThrow();

    // [R14 P1-3]: chooseBestShrineOptionIndex survives partyMembers=null, relicIds=null & ownedRelics=null/[null]
    const anyRelicId = CONTENT_PACK.relics[0]!.id;
    expect(chooseBestShrineOptionIndex(null as unknown as readonly string[], base.party.members)).toBe(-1);
    expect(() =>
      chooseBestShrineOptionIndex(
        [anyRelicId],
        null as unknown as readonly CreatureInstance[],
        undefined,
        { ownedRelics: null as unknown as RunState['relics'], relicSynergyMode: true },
      ),
    ).not.toThrow();
    expect(() =>
      chooseBestShrineOptionIndex(
        [anyRelicId],
        null as unknown as readonly CreatureInstance[],
        undefined,
        { ownedRelics: [null] as unknown as RunState['relics'], relicSynergyMode: true },
      ),
    ).not.toThrow();

    // decideBattleAction F1 elite flee + [R14 P1-2] computeRelicAndAffixPactBonusBp with relics=null/[null] & pactTargetUid !== foe.uid
    const f1Elite = {
      id: 'enc_f1_elite_null_relics',
      tier: 'elite' as const,
      pos: { x: 1, y: 1 },
      speciesIds: ['ember_candle', 'corrode_moss'],
      resolved: false,
      alerted: false,
    };
    const active = mkUnit('a0', 'echo_eave', 'front', { hp: 30, maxHp: 78 });
    const fainted = mkUnit('a1', 'corrode_moss', 'back', { hp: 0, maxHp: 84 });
    const foe = mkUnit('e0', 'ember_candle', 'front', { hp: 60, maxHp: 84 });
    const f1NullRelicBattle: RunState = {
      ...base,
      floor: 1,
      floorHostility: 0,
      phase: 'battle',
      relics: null as unknown as RunState['relics'],
      dungeon: {
        ...base.dungeon,
        encounters: [null, f1Elite] as unknown as RunState['dungeon']['encounters'],
      },
      party: { activeIndex: 0, maxSize: 3, members: [active, fainted] },
      battle: {
        encounterId: f1Elite.id,
        isBoss: false,
        turn: 1,
        enemies: [foe],
        enemyIntents: [],
        pactTargetUid: 'other_target_uid', // forces computeEffectivePactFactorsForTarget -> computeRelicAndAffixPactBonusBp!
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 0,
          chanceBp: 2500,
          breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
          bondCondition: null,
          conditionMet: true,
        },
        pactAttempts: 0,
        maxPactAttempts: 3,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        awaitingAction: 'player',
        skillCooldowns: {},
      },
    };
    expect(() => decideBattleAction(f1NullRelicBattle, new BattleUiMirror())).not.toThrow();
    expect(() =>
      decideBattleAction(
        { ...f1NullRelicBattle, relics: [null] as unknown as RunState['relics'] },
        new BattleUiMirror(),
      ),
    ).not.toThrow();
  });

  it('Live 5f10966 M1A Flake Fix + R15 [P1-1]/[P2-1]: waitForBaseCampOpen scales revealTimeoutMs & outer deadline dynamically for 26-card / 17-pill 5F harvest stagger (timeoutMs<revealMs & NaN revealTimeoutMs)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);

    // Pure formula checks (edge cases & 26-card Ship #6 5F first-night run)
    expect(computeBaseCampRevealTimeoutMs(4500, 0)).toBe(4500);
    expect(computeBaseCampRevealTimeoutMs(4500, 5)).toBe(4500);
    expect(computeBaseCampRevealTimeoutMs(4500, 26)).toBe(26 * 320 + 2000);
    expect(computeBaseCampRevealTimeoutMs(Number.NaN, -3)).toBe(4500);

    // Simulate exact live BaseCampOverlay timing (HARVEST_CARD_STAGGER_MS=260, UNLOCK_DING_POST_FLIP_MS=220):
    // 26 newly bound cards -> card #26 flips at 6760ms, 17 unlock pills --ding at 6980ms (> hardcoded 4500ms
    // AND strictly > caller timeoutMs=6000ms so deleting outer `deadline = revealDeadline + 1000` fails!).
    const make26CardPage = (t0: number): CdpPage =>
      ({
        evaluate: async (expr: string) => {
          if (expr.includes('readDom')) {
            return { baseCampOpen: true };
          }
          const elapsed = Date.now() - t0;
          const revealed = Math.min(26, Math.floor(elapsed / 260));
          const sealed = 26 - revealed;
          const dinged = elapsed >= 26 * 260 + 220;
          const snap: BaseCampSnapshot = {
            open: true,
            careerPillText: '已出征 1 夜',
            resonanceText: '总鸣响 29 / 84',
            harvestSummaryText: '上局归来',
            sealedHarvestCount: sealed,
            revealedHarvestCount: revealed,
            unlockPills: Array.from({ length: 17 }, (_, idx) => ({
              id: `u_${idx}`,
              title: `unlock_${idx}`,
              ding: dinged,
            })),
            squadSlots: [
              { slotNumber: 1, speciesId: 'echo_eave', canPromote: false, canRemove: true },
              { slotNumber: 2, speciesId: 'corrode_moss', canPromote: true, canRemove: true },
              { slotNumber: 3, speciesId: 'ember_candle', canPromote: true, canRemove: true },
            ],
            squadSpeciesIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
            difficultyChips: [],
            selectedDifficultyId: 'standard',
            relicChips: [],
            selectedRelicId: null,
            loadoutDetailText: '首发阵容已就绪',
            unlockedNonSelectedStarterIds: [],
            rosterUnlockedCards: [],
            lockedStarterIds: [],
            lockedStarterCount: 0,
            startBtnText: '入夜出征',
            startBtnDisabled: false,
            hasEmojiLock: false,
          };
          return snap;
        },
      }) as unknown as CdpPage;

    // 1. Caller timeoutMs=6000 (< 6980ms full reveal) MUST extend outer deadline and finish all 26 cards + 17 dings.
    const waitPromise = waitForBaseCampOpen(make26CardPage(Date.now()), {
      waitHarvestReveal: true,
      timeoutMs: 6000,
      revealTimeoutMs: 4500,
    });
    await vi.advanceTimersByTimeAsync(7500);
    const snap = await waitPromise;
    expect(snap.sealedHarvestCount).toBe(0);
    expect(snap.revealedHarvestCount).toBe(26);
    expect(snap.unlockPills.length).toBe(17);
    expect(snap.unlockPills.every((p) => p.ding)).toBe(true);

    // 2. [R15 P2-1] Non-finite revealTimeoutMs (NaN) MUST initialize effectiveRevealTimeoutMs via
    // computeBaseCampRevealTimeoutMs(base, 0) instead of NaN (where `scaledRevealMs > NaN` is false!).
    const nanWaitPromise = waitForBaseCampOpen(make26CardPage(Date.now()), {
      waitHarvestReveal: true,
      timeoutMs: 6000,
      revealTimeoutMs: Number.NaN,
    });
    await vi.advanceTimersByTimeAsync(7500);
    const nanSnap = await nanWaitPromise;
    expect(nanSnap.sealedHarvestCount).toBe(0);
    expect(nanSnap.revealedHarvestCount).toBe(26);
    expect(nanSnap.unlockPills.every((p) => p.ding)).toBe(true);

    // 3. [R15 P2-1] Timeout error reports real elapsed ms + baseTimeoutMs + effectiveRevealTimeoutMs.
    const neverOpenPage = {
      evaluate: async () => ({ baseCampOpen: false }),
    } as unknown as CdpPage;
    const errPromise = waitForBaseCampOpen(neverOpenPage, {
      waitHarvestReveal: true,
      timeoutMs: 1200,
      revealTimeoutMs: Number.NaN,
    }).catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(1500);
    const timeoutErr = await errPromise;
    expect(timeoutErr).toBeInstanceOf(Error);
    expect((timeoutErr as Error).message).toContain('baseTimeoutMs=1200');
    expect((timeoutErr as Error).message).toContain('effectiveRevealTimeoutMs=4500');
  });

  it('R15 [P1-2]/[P2-2]: chooseBestShrineOptionIndex gates Ship #6 unfiltered echo/hp_pct relics on real party skills & evaluateBondConditionForEnemy survives null/malformed brokenEnemyUids/enemyAdvantageHitsByUid', () => {
    const base = createShadowRun(42, 5);
    const makePartyUnit = (speciesId: string): CreatureInstance => {
      const sp = CONTENT_PACK.species.find((s) => s.id === speciesId)!;
      return {
        ...base.party.members[0]!,
        uid: `u_${speciesId}`,
        speciesId: sp.id,
        clan: sp.clan,
        element: sp.element,
        skillIds: [...sp.skillIds],
      };
    };

    // Non-Echo, non-hp_pct party: corrode_moss (corrode/wood) + seal_stele (seal/earth)
    const nonEchoNonHpCostParty: CreatureInstance[] = [
      makePartyUnit('corrode_moss'),
      makePartyUnit('seal_stele'),
    ];
    // Echo party (echo_eave has echo_bell with echoRatioBp > 0)
    const echoParty: CreatureInstance[] = [makePartyUnit('echo_eave')];
    // HP-cost party (ember_candle has ember_sear with cost.type === 'hp_pct')
    const hpCostParty: CreatureInstance[] = [makePartyUnit('ember_candle')];

    // 1. Ship #6 unfiltered echo relics (`relic_mist_lantern`, `relic_threshold_buckler`):
    //    0-Echo party MUST skip (-1) both standalone and under relicSynergyMode=true, while Echo party picks (0)!
    for (const echoRelicId of ['relic_mist_lantern', 'relic_threshold_buckler'] as const) {
      expect(chooseBestShrineOptionIndex([echoRelicId], nonEchoNonHpCostParty)).toBe(-1);
      expect(
        chooseBestShrineOptionIndex([echoRelicId], nonEchoNonHpCostParty, undefined, {
          ownedRelics: [],
          relicSynergyMode: true,
        }),
      ).toBe(-1);
      expect(chooseBestShrineOptionIndex([echoRelicId], echoParty)).toBe(0);
    }
    // Against a real universal relic (`relic_stone_mirror`), 0-Echo party MUST prefer `relic_stone_mirror` (index 1)!
    expect(
      chooseBestShrineOptionIndex(['relic_mist_lantern', 'relic_stone_mirror'], nonEchoNonHpCostParty),
    ).toBe(1);

    // 2. Unfiltered `modify_self_hp_cost_bp` relics (`relic_blood_wick_bowl`, `relic_crimson_chalice`, `relic_ash_ladle`):
    //    0-hp_pct party MUST skip (-1) both standalone and under relicSynergyMode=true, while HP-cost party picks (0)!
    for (const hpRelicId of [
      'relic_blood_wick_bowl',
      'relic_crimson_chalice',
      'relic_ash_ladle',
    ] as const) {
      expect(chooseBestShrineOptionIndex([hpRelicId], nonEchoNonHpCostParty)).toBe(-1);
      expect(
        chooseBestShrineOptionIndex([hpRelicId], nonEchoNonHpCostParty, undefined, {
          ownedRelics: [],
          relicSynergyMode: true,
        }),
      ).toBe(-1);
      expect(chooseBestShrineOptionIndex([hpRelicId], hpCostParty)).toBe(0);
    }
    expect(
      chooseBestShrineOptionIndex(['relic_blood_wick_bowl', 'relic_stone_mirror'], nonEchoNonHpCostParty),
    ).toBe(1);

    // 3. [R15 P2-2]: Core R71 parity — brokenEnemyUids=null & enemyAdvantageHitsByUid=null/array MUST NOT throw
    //    when evaluating `shield_broken` & `advantage_hits` pact conditions in decideBattleAction!
    //    Force `pactTargetUid !== enemy.uid` so `computeEffectivePactFactorsForTarget` -> `evaluateBondConditionForEnemy` executes.
    const shieldCondSpecies = CONTENT_PACK.species.find(
      (s) => s.bondCondition?.kind === 'shield_broken',
    )!;
    const advCondSpecies = CONTENT_PACK.species.find(
      (s) => s.bondCondition?.kind === 'advantage_hits',
    )!;
    expect(shieldCondSpecies).toBeDefined();
    expect(advCondSpecies).toBeDefined();
    const mkBattleWithEnemy = (speciesId: string): RunState => {
      const sp = CONTENT_PACK.species.find((s) => s.id === speciesId)!;
      const enemy: CreatureInstance = {
        ...base.party.members[0]!,
        uid: `e_${speciesId}`,
        speciesId: sp.id,
        clan: sp.clan,
        element: sp.element,
        skillIds: [...sp.skillIds],
        hp: Math.max(1, Math.floor(base.party.members[0]!.maxHp * 0.4)),
        shield: 0,
      };
      return {
        ...base,
        phase: 'battle',
        battle: {
          encounterId: `enc_r15_${speciesId}`,
          isBoss: false,
          turn: 2,
          enemies: [enemy],
          enemyIntents: [],
          pactTargetUid: 'stale_uid_force_recompute',
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: 0,
            chanceBp: 2500,
            breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
            bondCondition: null,
            conditionMet: true,
          },
          pactAttempts: 0,
          maxPactAttempts: 3,
          enemyShieldBroken: true,
          brokenEnemyUids: null as unknown as readonly string[],
          enemyAdvantageHits: 2,
          enemyAdvantageHitsByUid: null as unknown as Record<string, number>,
          enemyEnrageStacks: 0,
          awaitingAction: 'player',
          skillCooldowns: {},
        },
      };
    };

    expect(() =>
      decideBattleAction(mkBattleWithEnemy(shieldCondSpecies.id), new BattleUiMirror()),
    ).not.toThrow();
    const advNullBattle = mkBattleWithEnemy(advCondSpecies.id);
    expect(() => decideBattleAction(advNullBattle, new BattleUiMirror())).not.toThrow();
    const advArrayBattle: RunState = {
      ...advNullBattle,
      battle: {
        ...advNullBattle.battle!,
        enemyAdvantageHitsByUid: [1, 2] as unknown as Record<string, number>,
      },
    };
    expect(() => decideBattleAction(advArrayBattle, new BattleUiMirror())).not.toThrow();
  });

  it('R16: Core [R76-1/2/3/4] + [R77-4] probe post-resume rAF drain clamp, single-segment timeout sanitization, battle bossState/codex/DOM guards, and explore/BFS/corridor null-safety', async () => {
    // 1. [R76-1][P1]: Delayed post-resume onRaf MUST NOT retroactively swallow real gameplay LongTasks,
    //    while normal 16.7ms drain still filters pause-contained LongTasks and NaN rAF ts never poisons state.
    vi.useFakeTimers();
    probeEnv = installControlledProbeEnv();
    await markGameplayReady(probeEnv.page);
    probeEnv.tickRaf(16.7);

    await pausePerfRecording(probeEnv.page);
    probeEnv.advanceNow(30);
    await probeEnv.page.evaluate('window.__ncPlaytestProbe.resumePerfRecording()');
    const resumeFloor = probeEnv.getNow();
    probeEnv.emitLongTask(resumeFloor, 55); // [resumeFloor, resumeFloor+55]: max overlap 24/55 = 43.6% <= 50% -> KEPT
    probeEnv.emitLongTask(resumeFloor + 10, 100); // [resumeFloor+10, resumeFloor+110]: max overlap 14/100 = 14% <= 50% -> KEPT
    probeEnv.tickRaf(150); // Delayed rAF +150ms after resumeFloor -> clamped at resumeFloor + 24!
    const afterDelayedRaf = probeEnv.getTelemetry();
    expect(afterDelayedRaf.longTasks.gameplayCount).toBe(2);
    expect(afterDelayedRaf.longTasks.gameplayMaxMs).toBe(100);

    // Normal 16.7ms post-resume drain still filters a pause-contained LongTask.
    const p0 = probeEnv.getNow();
    await pausePerfRecording(probeEnv.page);
    probeEnv.advanceNow(80);
    await probeEnv.page.evaluate('window.__ncPlaytestProbe.resumePerfRecording()');
    probeEnv.emitLongTask(p0 + 10, 60); // 100% inside pause [p0, p0+80] -> FILTERED
    probeEnv.tickRaf(16.7);
    expect(probeEnv.getTelemetry().longTasks.gameplayCount).toBe(2);

    // Non-finite NaN rAF timestamp on post-resume drain closes window at resumeFloor without poisoning perfPauseWindows or frame deltas.
    const p1 = probeEnv.getNow();
    await pausePerfRecording(probeEnv.page);
    probeEnv.advanceNow(40);
    await probeEnv.page.evaluate('window.__ncPlaytestProbe.resumePerfRecording()');
    probeEnv.emitLongTask(p1, 50); // [p1, p1+40] overlap = 40/50 = 80% > 50% -> FILTERED
    probeEnv.tickRaf(16.7, Number.NaN);
    expect(probeEnv.getTelemetry().longTasks.gameplayCount).toBe(2);
    probeEnv.tickRaf(16.7); // re-anchors prevRafTs cleanly
    probeEnv.tickRaf(16.7); // records finite gameplay delta
    const rawAfterNan = probeEnv.getRawFrames();
    expect(rawAfterNan.gameplayFrameDeltas.every((d) => Number.isFinite(d))).toBe(true);
    expect(rawAfterNan.gameplayFrameDeltas.length).toBeGreaterThanOrEqual(1);

    // Exact [R76-1] boundary checks: ts = resumeFloor + 24, +25, -5 (negative skew), +Infinity
    // with W3C-minimum 50ms LongTask starting at [resumeFloor, resumeFloor + 50] MUST ALL be kept!
    let expectedGameplayCount = 2;
    for (const tsOffset of [24, 25, -5, Number.POSITIVE_INFINITY]) {
      await pausePerfRecording(probeEnv.page);
      probeEnv.advanceNow(40);
      await probeEnv.page.evaluate('window.__ncPlaytestProbe.resumePerfRecording()');
      const rf = probeEnv.getNow();
      probeEnv.emitLongTask(rf, 50);
      const ts = Number.isFinite(tsOffset) ? rf + tsOffset : tsOffset;
      probeEnv.tickRaf(Number.isFinite(tsOffset) ? Math.max(1, tsOffset) : 16.7, ts);
      expectedGameplayCount += 1;
      expect(probeEnv.getTelemetry().longTasks.gameplayCount).toBe(expectedGameplayCount);
      if (!Number.isFinite(tsOffset)) {
        probeEnv.tickRaf(16.7); // re-anchor prevRafTs after non-finite ts
      }
      probeEnv.advanceNow(60); // advance past [rf, rf+50] before opening the next pause window
    }

    // awaitFinalHudFrame MUST clear even when skipped post-pause onRaf receives NaN ts
    // (never leaking an 80ms post-pause frame onto a finished battle entry).
    probeEnv.restore();
    let hudVisible = false;
    const fakeBar = {
      get hidden() {
        return !hudVisible;
      },
      style: {
        get opacity() {
          return hudVisible ? '' : '0';
        },
        pointerEvents: '',
      },
    };
    const fakeMinimap = {
      get hidden() {
        return hudVisible;
      },
    };
    probeEnv = installControlledProbeEnv({
      querySelector: (sel) =>
        sel === '.nc-binding-bar' ? fakeBar : sel === '.nc-minimap-panel' ? fakeMinimap : null,
    });
    await markGameplayReady(probeEnv.page);
    probeEnv.tickRaf(16.7);
    await probeEnv.page.evaluate(
      'window.__ncPlaytestProbe.beginBattleEntry(100, 100, { floor: 1, isBoss: false })',
    );
    hudVisible = true;
    probeEnv.tickRaf(16.7); // triggers recordHudVisibleIfReady -> awaitFinalHudFrame = true
    await pausePerfRecording(probeEnv.page);
    probeEnv.advanceNow(500);
    await probeEnv.page.evaluate('window.__ncPlaytestProbe.resumePerfRecording()');
    probeEnv.tickRaf(16.7, Number.NaN); // skipped post-pause rAF with NaN ts MUST clear awaitFinalHudFrame!
    probeEnv.tickRaf(16.7); // re-anchors prevRafTs
    probeEnv.tickRaf(80); // 80ms post-pause frame MUST NOT smear onto battle entry!
    const finishedEntry = await probeEnv.page.evaluate<{
      readonly frameCount: number;
      readonly maxFrameMs: number;
    }>('window.__ncPlaytestProbe.endBattleEntry()');
    expect(finishedEntry.frameCount).toBe(0);
    expect(finishedEntry.maxFrameMs).toBe(0);

    // 2. [R76-4][P2] + [QA-R44-1][P1]: aggregateProbeTelemetry single-segment preserves non-finite & negative
    //    resumeTimeoutCount as NaN fail-closed (never silently coercing corrupted telemetry to 0).
    const mkSeg = (rtc: number): ProbeTelemetrySegment => ({
      errors: [],
      warnings: [],
      framePacing: {
        totalFrames: 3,
        medianMs: 16.7,
        effectiveHz: 60,
        maxFrameMs: 16.7,
        p95Ms: 16.7,
        p99Ms: 16.7,
        over20ms: 0,
        over33ms: 0,
        over50ms: 0,
        droppedFramesVsMedian: 0,
        maxExcessOverMedianMs: 0,
        bootFrames: 0,
        bootMaxFrameMs: 0,
      },
      longTasks: {
        supported: true,
        bootCount: 0,
        bootMaxMs: 0,
        gameplayCount: 0,
        gameplayMaxMs: 0,
        gameplayTotalMs: 0,
        totalCount: 0,
        maxDurationMs: 0,
      },
      battleEntries: [],
      resumeTimeoutCount: rtc,
      rawFrames: { gameplayFrameDeltas: [16.7, 16.7, 16.7], bootFrameDeltas: [] },
    });
    for (const badRtc of [Number.NaN, -3, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const aggBad = aggregateProbeTelemetry([mkSeg(badRtc)]);
      expect(Number.isNaN(aggBad.resumeTimeoutCount)).toBe(true);
      expect(
        validateRunPerfBudget({
          runLabel: 'r76-4-bad-rtc',
          framePacing: aggBad.framePacing,
          longTasks: aggBad.longTasks,
          resumeTimeoutCount: aggBad.resumeTimeoutCount,
        }).length,
      ).toBeGreaterThan(0);
    }
    expect(aggregateProbeTelemetry([mkSeg(2)]).resumeTimeoutCount).toBe(2);

    // 3. [R76-2][P1] & [R76-3][P2]: battle.bossState=null, state.codex=null / entries=null / entries=[], sparse enemies,
    //    and verifyDomMatchesShadow with relics=null/[null], codex=null, stats=null, party=null.
    const base = createShadowRun(42, 5);
    const activeAlly = mkUnit('r16_a0', 'echo_eave', 'front', { hp: 78, maxHp: 78, charge: 1 });
    const sparseBoss = mkUnit('r16_b1', 'ember_kiln', 'front', { hp: 20, maxHp: 180, weakness: 0 });
    const sparseAdd = mkUnit('r16_e2', 'seal_ink', 'back', { hp: 60, maxHp: 80, weakness: 0 });
    const mkMalformedBattle = (
      codexOverride: unknown,
      bossStateOverride: unknown = null,
    ): RunState => ({
      ...base,
      phase: 'battle',
      codex: codexOverride as RunState['codex'],
      party: { activeIndex: 0, maxSize: 3, members: [activeAlly] },
      battle: {
        encounterId: 'enc_r16_malformed',
        isBoss: true,
        turn: 2,
        enemies: [null, sparseBoss, sparseAdd] as unknown as CreatureInstance[],
        enemyIntents: [],
        pactTargetUid: sparseBoss.uid,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 15,
          chanceBp: 2200,
          breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 300 },
          bondCondition: null,
          conditionMet: true,
        },
        pactAttempts: 0,
        maxPactAttempts: 3,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        awaitingAction: 'player',
        skillCooldowns: {},
        bossState: bossStateOverride as NonNullable<RunState['battle']>['bossState'],
      },
    });

    for (const badCodex of [
      null,
      { entries: null, totalSpeciesCount: 0, seenSpeciesCount: 0, pactedSpeciesCount: 0 },
      { entries: [], totalSpeciesCount: 0, seenSpeciesCount: 0, pactedSpeciesCount: 0 },
    ]) {
      const plan = decideBattleAction(mkMalformedBattle(badCodex, null), new BattleUiMirror());
      expect(plan.keys.length).toBeGreaterThan(0);
      expect(plan.simInput).toBeDefined();
    }

    // [R76-2] + [r100-4] strict bossUid parity (combat.ts:5321-5334 & liveAdapter.ts:13981-13984):
    // - bossState=null falls back to firstValidEnemy (`oneHpBoss`) -> +400 boss kill (`cast_echo_wave_via_KeyK`).
    // - bossState={ bossUid: oneHpBoss.uid } explicitly matches `oneHpBoss` -> identical +400 boss kill.
    // - bossState={ bossUid: null } fails closed (NO firstValidEnemy fallback) -> does NOT misclassify as Boss!
    const killBossAlly = mkUnit('r16_ka0', 'echo_eave', 'front', {
      hp: 78,
      maxHp: 78,
      charge: 1,
      skillIds: ['echo_bell', 'echo_wave'],
    });
    const oneHpBoss = mkUnit('r16_kb1', 'ember_kiln', 'front', {
      hp: 1,
      maxHp: 180,
      shield: 0,
      weakness: 0,
      hostility: 30,
    });
    const mkBossKillCheck = (bossStateOverride: unknown): RunState => ({
      ...mkMalformedBattle(base.codex, bossStateOverride),
      party: { activeIndex: 0, maxSize: 3, members: [killBossAlly] },
      battle: {
        ...mkMalformedBattle(base.codex, bossStateOverride).battle!,
        enemies: [null, oneHpBoss, sparseAdd] as unknown as CreatureInstance[],
        pactTargetUid: oneHpBoss.uid,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 30,
          chanceBp: 2000,
          breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 500 },
          bondCondition: { kind: 'hp_below_pct', value: 50 },
          conditionMet: false,
        },
      },
    });
    const planNullBossState = decideBattleAction(mkBossKillCheck(null), new BattleUiMirror());
    expect(planNullBossState.reason).toBe('cast_echo_wave_via_KeyK');
    const planExplicitBossUid = decideBattleAction(
      mkBossKillCheck({
        archetypeId: 'f3_kiln',
        bossUid: oneHpBoss.uid,
        phase: 2,
        maxPhases: 2,
        charge: null,
      }),
      new BattleUiMirror(),
    );
    expect(planExplicitBossUid.simInput).toEqual(planNullBossState.simInput);
    expect(planExplicitBossUid.reason).toBe('cast_echo_wave_via_KeyK');
    const planNullBossUid = decideBattleAction(
      mkBossKillCheck({ archetypeId: 'f3_kiln', bossUid: null, phase: 2, maxPhases: 2, charge: null }),
      new BattleUiMirror(),
    );
    expect(planNullBossUid.reason).not.toBe('cast_echo_wave_via_KeyK');
    expect(planNullBossUid.simInput.type).toBe('use_skill');

    // [R76-3] pactFactors=null and pactFactors.bondCondition=undefined (unbound add path in isEnemyPactConditionAchievable)
    const pactedFront = mkUnit('r16_pf0', 'echo_eave', 'front', { hp: 100, maxHp: 180 });
    expect(() =>
      decideBattleAction(
        {
          ...mkMalformedBattle(base.codex, null),
          battle: {
            ...mkMalformedBattle(base.codex, null).battle!,
            isBoss: false,
            enemies: [pactedFront, sparseAdd],
            pactTargetUid: sparseAdd.uid,
            pactFactors: null as unknown as NonNullable<RunState['battle']>['pactFactors'],
          },
        },
        new BattleUiMirror(),
      ),
    ).not.toThrow();
    expect(() =>
      decideBattleAction(
        {
          ...mkMalformedBattle(base.codex, null),
          battle: {
            ...mkMalformedBattle(base.codex, null).battle!,
            isBoss: false,
            enemies: [pactedFront, sparseAdd],
            pactTargetUid: sparseAdd.uid,
            pactFactors: {
              weakness: 0,
              sameClanCount: 0,
              hostility: 0,
              chanceBp: 2500,
              breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
              bondCondition: undefined as unknown as null,
              conditionMet: false,
            },
          },
        },
        new BattleUiMirror(),
      ),
    ).not.toThrow();

    const r16Dom: DomSnapshot = {
      ready: true,
      floorBadgeText: '第 1/5 层',
      floor: 1,
      maxFloors: 5,
      stepCount: 5,
      relicCount: 1,
      relicIds: ['relic_stone_mirror'],
      relicSynergyActiveCount: 1,
      codexPactedCount: 3,
      minimapHidden: true,
      floorTelemetryVisible: false,
      playerX: null,
      playerY: null,
      motionBtnText: '动画：完整',
      motionBtnTitle: '',
      motionAttr: 'full',
      osReducedMedia: false,
      bindingBarVisible: true,
      bindingTargetName: CONTENT_PACK.species.find((s) => s.id === 'ember_kiln')!.name,
      bindingChancePct: 22,
      conditionPillState: 'hidden',
      battleChasePillVisible: false,
      baseCampOpen: false,
      shrineOpen: false,
      sanctuaryOpen: false,
      pactReplaceOpen: false,
      settlementOpen: false,
      settlementOutcome: null,
      partySlots: [],
    };
    const domNullErrors = verifyDomMatchesShadow(
      r16Dom,
      {
        ...mkMalformedBattle(null, null),
        relicSynergyMode: true,
        relics: null as unknown as RunState['relics'],
        stats: null as unknown as RunState['stats'],
        party: null as unknown as RunState['party'],
      },
      { selectedTargetIndex: 1, checkBindingChance: false },
    );
    expect(domNullErrors.some((e) => e.includes('step count mismatch'))).toBe(true);
    expect(domNullErrors.some((e) => e.includes('relic count mismatch'))).toBe(true);
    expect(domNullErrors.some((e) => e.includes('codex pacted count mismatch'))).toBe(true);
    expect(domNullErrors.some((e) => e.includes('relic synergy HUD count mismatch'))).toBe(true);

    const domSparseRelicErrors = verifyDomMatchesShadow(
      r16Dom,
      {
        ...mkMalformedBattle(null, null),
        relicSynergyMode: true,
        relics: [null] as unknown as RunState['relics'],
        stats: null as unknown as RunState['stats'],
      },
      { selectedTargetIndex: 1, checkBindingChance: false },
    );
    expect(domSparseRelicErrors.some((e) => e.includes('relic count mismatch'))).toBe(true);
    expect(domSparseRelicErrors.some((e) => e.includes('relic synergy HUD count mismatch'))).toBe(true);

    // Battle-phase verifyDomMatchesShadow with pactFactors.bondCondition=undefined, breakdown=null,
    // eliteTrialId=null (flee stays enabled!), and dom.partySlots=null MUST NOT throw or false-mismatch flee.
    const domMalformedBattleErrors = verifyDomMatchesShadow(
      {
        ...r16Dom,
        bindingChancePct: 25,
        bindingBonusPct: null,
        battleFleeDisabled: false,
        partySlots: null as unknown as DomSnapshot['partySlots'],
      },
      {
        ...mkMalformedBattle(null, null),
        battle: {
          ...mkMalformedBattle(null, null).battle!,
          isBoss: false,
          eliteTrialId: null as unknown as string,
          allowEvade: true,
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: 0,
            chanceBp: 2500,
            breakdown: null as unknown as NonNullable<RunState['battle']>['pactFactors']['breakdown'],
            bondCondition: undefined as unknown as null,
            conditionMet: false,
          },
        },
      },
      { selectedTargetIndex: 1, checkBindingChance: true },
    );
    expect(domMalformedBattleErrors.some((e) => e.includes('battle flee button mismatch'))).toBe(false);
    expect(domMalformedBattleErrors.some((e) => e.includes('party slot 0 missing/empty'))).toBe(true);

    // Explore-phase verifyDomMatchesShadow with floorThemeMode=true, floorTheme=null, dungeon=null
    const domExploreNullThemeErrors = verifyDomMatchesShadow(
      {
        ...r16Dom,
        minimapHidden: false,
        bindingBarVisible: false,
        floorTelemetryVisible: true,
        floorTelemetryVaultCount: 0,
        floorTelemetryTrapCount: 0,
        floorTelemetryAltarCount: 0,
        floorTelemetryEliteTrialCount: 0,
        floorTelemetrySecretRoomCount: 0,
        floorThemeRuleId: null,
        playerX: 1,
        playerY: 1,
      },
      {
        ...base,
        phase: 'explore',
        floorThemeMode: true,
        floorTheme: null as unknown as RunState['floorTheme'],
        dungeon: null as unknown as RunState['dungeon'],
      },
    );
    expect(domExploreNullThemeErrors.some((e) => e.includes('player coord mismatch'))).toBe(true);
    expect(domExploreNullThemeErrors.some((e) => e.includes('theme ruleId mismatch'))).toBe(false);

    // 4. [R77-4][P1]: decideExploreAction, bfsPath & findFloor1WalkCorridor survive null options,
    //    stairsPos=null, tiles=null, floodedMask=null, and malformed pos/crackedWallPos across all 7 explore node arrays.
    const hurtParty: RunState['party'] = {
      activeIndex: 0,
      maxSize: 3,
      members: [
        mkUnit('r16_h0', 'echo_eave', 'front', { hp: 35, maxHp: 78 }),
        mkUnit('r16_h1', 'corrode_moss', 'back', { hp: 40, maxHp: 84 }),
        mkUnit('r16_h2', 'ember_candle', 'back', { hp: 40, maxHp: 84 }),
      ],
    };
    const corruptedExploreDungeon = {
      ...base.dungeon,
      stairsPos: null,
      stairsUnlocked: true,
      encounters: [
        { id: 'e_bad_pos', tier: 'common', pos: null, speciesIds: ['ember_candle'], resolved: false, alerted: false },
        { id: 'e_nan_pos', tier: 'boss', pos: { x: Number.NaN, y: 1 }, speciesIds: ['ember_kiln'], resolved: false, alerted: false },
      ],
      sanctuaries: [{ id: 's_bad', pos: null, used: false }],
      shrines: [{ id: 'sh_bad', pos: null, claimed: false, relicIds: ['relic_stone_mirror'] }],
      vaults: [{ id: 'v_bad', pos: null, opened: false }],
      secretRooms: [
        { id: 'sr_rev_bad', pos: null, crackedWallPos: null, revealed: true, claimed: false, kind: 'relic', chamberTiles: [] },
        { id: 'sr_unrev_bad', pos: null, crackedWallPos: null, revealed: false, claimed: false, kind: 'relic', chamberTiles: [] },
      ],
      altars: [{ id: 'a_bad', pos: null, used: false, kind: 'vitality_pact', hpCostPct: 15 }],
      eliteTrials: [{ id: 't_bad', pos: null, resolved: false, kind: 'iron_gauntlet', rewardKind: 'rare_relic' }],
      traps: [{ id: 'tr_bad', pos: null, triggered: false, disarmed: false, visible: true }],
    } as unknown as RunState['dungeon'];

    const corruptedExploreState: RunState = {
      ...base,
      floor: 4,
      sanctuaryMode: true,
      vaultMode: true,
      secretRoomMode: true,
      altarMode: true,
      eliteTrialMode: true,
      trapMode: true,
      floorThemeMode: true,
      floorTheme: {
        ruleId: 'corrode_tide',
        corrodeTide: {
          phase: 'warning',
          turnsUntilNext: 1,
          floodedMask: null as unknown as readonly boolean[],
        },
      } as unknown as RunState['floorTheme'],
      party: hurtParty,
      dungeon: corruptedExploreDungeon,
    };

    // Null options + null stairsPos + null floodedMask + all 7 node arrays with pos=null (hurt party exercises sanctuaries)
    const planNullOpts = decideExploreAction(
      corruptedExploreState,
      null as unknown as Parameters<typeof decideExploreAction>[1],
    );
    expect(planNullOpts.keys.length).toBeGreaterThan(0);
    expect(['move', 'wait', 'interact', 'switch_active']).toContain(planNullOpts.simInput.type);

    // Healthy 3-member party with 1 relic ensures shouldAcceptBloodPactAltar & shouldAcceptEliteTrial
    // both return TRUE, non-tautologically exercising altar/trial `.pos != null` guards + stairsUnlocked=false boss path!
    const healthyParty: RunState['party'] = {
      activeIndex: 0,
      maxSize: 3,
      members: [
        mkUnit('r16_hp0', 'echo_eave', 'front', { hp: 78, maxHp: 78 }),
        mkUnit('r16_hp1', 'corrode_moss', 'back', { hp: 84, maxHp: 84 }),
        mkUnit('r16_hp2', 'ember_candle', 'back', { hp: 84, maxHp: 84 }),
      ],
    };
    const healthyCorruptedState: RunState = {
      ...corruptedExploreState,
      floor: 2,
      party: healthyParty,
      relics: [{ id: 'relic_stone_mirror', active: true, charges: 0, maxCharges: 0, triggeredCount: 0 }],
      dungeon: {
        ...corruptedExploreDungeon,
        stairsUnlocked: false,
      },
    };
    expect(
      shouldAcceptBloodPactAltar(healthyCorruptedState, { kind: 'vitality_pact', hpCostPct: 15 }),
    ).toBe(true);
    expect(
      shouldAcceptEliteTrial(healthyCorruptedState, {
        kind: 'iron_gauntlet',
        rewardKind: 'rare_relic',
        resolved: false,
      }),
    ).toBe(true);
    const planHealthyCorrupted = decideExploreAction(healthyCorruptedState, {
      stepsOnFloor: 0,
      battlesOnFloor: 0,
    });
    expect(planHealthyCorrupted.keys.length).toBeGreaterThan(0);
    expect(['move', 'wait', 'interact']).toContain(planHealthyCorrupted.simInput.type);

    // stepsOnFloor >= 120 fallback branch with stairsPos=null & tiles=null
    const planNullTiles = decideExploreAction(
      {
        ...corruptedExploreState,
        dungeon: {
          ...corruptedExploreDungeon,
          tiles: null as unknown as RunState['dungeon']['tiles'],
          secretRooms: [
            {
              id: 'sr_unrev_valid_pos',
              pos: { x: 2, y: 2 },
              crackedWallPos: { x: base.dungeon.playerPos.x + 1, y: base.dungeon.playerPos.y },
              revealed: false,
              claimed: false,
              kind: 'relic',
              chamberTiles: [],
            },
          ] as unknown as RunState['dungeon']['secretRooms'],
        },
      },
      { stepsOnFloor: 130, battlesOnFloor: 0 },
    );
    expect(planNullTiles.simInput).toEqual({ type: 'wait' });
    expect(planNullTiles.reason).toBe('fallback_wait');

    // Adjacent unrevealed secret room with valid tiles + corrodeTide.floodedMask=null (exercises secret-room tideMask guard)
    const adjWallX = Math.max(1, Math.min(base.dungeon.width - 2, base.dungeon.playerPos.x + 1));
    const adjWallY = Math.max(1, Math.min(base.dungeon.height - 2, base.dungeon.playerPos.y));
    const wallTiles = [...base.dungeon.tiles];
    wallTiles[adjWallY * base.dungeon.width + adjWallX] = 'wall';
    const planSecretNullTide = decideExploreAction(
      {
        ...corruptedExploreState,
        dungeon: {
          ...corruptedExploreDungeon,
          tiles: wallTiles,
          playerPos: { x: adjWallX - 1, y: adjWallY },
          secretRooms: [
            {
              id: 'sr_adj_null_tide',
              pos: { x: adjWallX, y: adjWallY },
              crackedWallPos: { x: adjWallX, y: adjWallY },
              revealed: false,
              claimed: false,
              kind: 'relic',
              chamberTiles: [],
            },
          ] as unknown as RunState['dungeon']['secretRooms'],
        },
      },
      { stepsOnFloor: 1, battlesOnFloor: 0 },
    );
    expect(planSecretNullTide.reason).toBe('reveal_secret_room');

    // Non-finite and fractional playerPos fall back safely (never claiming onStairs on fractional tiles)
    const planNanPlayer = decideExploreAction(
      {
        ...corruptedExploreState,
        dungeon: { ...base.dungeon, playerPos: { x: Number.NaN, y: 1 } },
      },
      { stepsOnFloor: 0, battlesOnFloor: 0 },
    );
    expect(planNanPlayer.reason).toBe('explore_fallback_null_dungeon');
    const planFracPlayer = decideExploreAction(
      {
        ...corruptedExploreState,
        dungeon: {
          ...base.dungeon,
          playerPos: { x: 1.5, y: 1.5 },
          stairsPos: { x: 1.5, y: 1.5 },
          stairsUnlocked: true,
        },
      },
      { stepsOnFloor: 0, battlesOnFloor: 1 },
    );
    expect(planFracPlayer.reason).toBe('explore_fallback_null_dungeon');

    // bfsPath null/malformed guards
    const validTargets = new Set(['1,1']);
    expect(bfsPath(null as unknown as RunState['dungeon'], { x: 1, y: 1 }, validTargets, false)).toBeNull();
    expect(bfsPath(base.dungeon, null as unknown as { x: number; y: number }, validTargets, false)).toBeNull();
    expect(bfsPath(base.dungeon, { x: Number.NaN, y: 1 }, validTargets, false)).toBeNull();
    expect(
      bfsPath(
        { ...base.dungeon, tiles: null as unknown as RunState['dungeon']['tiles'] },
        base.dungeon.playerPos,
        validTargets,
        false,
      ),
    ).toBeNull();
    expect(
      bfsPath(base.dungeon, base.dungeon.playerPos, null as unknown as ReadonlySet<string>, false),
    ).toBeNull();
    expect(
      bfsPath({ ...base.dungeon, tiles: [] }, { x: 1, y: 1 }, new Set(['2,1']), false),
    ).toBeNull();
    expect(
      bfsPath(base.dungeon, { x: 1.5, y: 1.5 }, new Set(['2.5,1.5']), false),
    ).toBeNull();
    expect(
      bfsPath(base.dungeon, { x: 1.5, y: 1.5 }, new Set(['1.5,1.5']), false),
    ).toBeNull();
    expect(
      bfsPath({ ...base.dungeon, width: 0, height: 0 }, { x: 1, y: 1 }, new Set(['1,1']), false),
    ).toBeNull();

    // findFloor1WalkCorridor null/malformed guards
    expect(findFloor1WalkCorridor(null as unknown as RunState)).toBeNull();
    expect(
      findFloor1WalkCorridor({ ...base, dungeon: null as unknown as RunState['dungeon'] }),
    ).toBeNull();
    expect(
      findFloor1WalkCorridor({
        ...base,
        dungeon: { ...base.dungeon, tiles: null as unknown as RunState['dungeon']['tiles'] },
      }),
    ).toBeNull();
    expect(
      findFloor1WalkCorridor({
        ...base,
        dungeon: { ...base.dungeon, tiles: [] },
      }),
    ).toBeNull();
    expect(
      findFloor1WalkCorridor({
        ...base,
        dungeon: { ...base.dungeon, width: 0, height: 0 },
      }),
    ).toBeNull();
    expect(
      findFloor1WalkCorridor({
        ...base,
        dungeon: { ...base.dungeon, playerPos: null as unknown as RunState['dungeon']['playerPos'] },
      }),
    ).toBeNull();
    expect(
      findFloor1WalkCorridor({
        ...base,
        dungeon: { ...base.dungeon, playerPos: { x: 1.5, y: 1.5 } },
      }),
    ).toBeNull();
  });

  it('15. R16-B: 4-category audit closures (detached canvas filter, .nc-topbar overflow, maybeShot/reloadPausedMs accounting, unified MIN_BATTLE_ENTRY_FRAMES_FOR_OWN_HZ cross-gate parity, Ship #6 echo/passive relic scoring, P3 lethal boss bench switch incl. urgent on_enter, bilateral whitespace eliteTrialId)', async () => {
    // (A) PASSIVE_PROBE_SCRIPT detached 1280x720 offscreen backdrop bake filter
    let drawImageCalls = 0;
    const origDrawImage = function (this: { canvas?: unknown }) {
      drawImageCalls += 1;
      return arguments.length;
    };
    class MockCanvas2D {}
    (MockCanvas2D.prototype as unknown as Record<string, unknown>).drawImage = origDrawImage;
    (MockCanvas2D.prototype as unknown as Record<string, unknown>).clearRect = () => {};
    (MockCanvas2D.prototype as unknown as Record<string, unknown>).fillRect = () => {};

    let nowMs = 1000;
    const rafQueue: Array<(ts: number) => void> = [];
    const probeWinA: Record<string, unknown> = {
      requestAnimationFrame: (cb: (ts: number) => void) => {
        rafQueue.push(cb);
        return rafQueue.length;
      },
      performance: { now: () => nowMs },
      addEventListener: () => {},
      matchMedia: () => ({ matches: false }),
      CanvasRenderingContext2D: MockCanvas2D,
    };
    const probeDocA = {
      querySelector: () => null,
      querySelectorAll: () => [],
      documentElement: { getAttribute: () => 'full' },
    };
    const initProbeA = new Function(
      'window',
      'document',
      'performance',
      'requestAnimationFrame',
      'CanvasRenderingContext2D',
      PASSIVE_PROBE_SCRIPT,
    );
    initProbeA(
      probeWinA,
      probeDocA,
      probeWinA.performance,
      probeWinA.requestAnimationFrame,
      MockCanvas2D,
    );
    const probeA = probeWinA.__ncPlaytestProbe as {
      readonly markGameplayReady: () => number;
      readonly pausePerfRecording: () => number;
      readonly getBlitStatus: () => {
        readonly hasBlit: boolean;
        readonly worldX: number | null;
        readonly worldY: number | null;
      };
      readonly getTelemetrySegment: () => {
        readonly framePacing: FramePacingSummary;
        readonly rawFrames: { readonly gameplayFrameDeltas: readonly number[] };
      };
    };

    const patchedDraw = (MockCanvas2D.prototype as unknown as {
      drawImage: (img: unknown, dx: number, dy: number) => unknown;
    }).drawImage;
    const staticCacheA = { width: 2048, height: 1024 };
    const detachedOffscreen = { width: 1280, height: 720, isConnected: false };
    const mountedStage = { width: 1280, height: 720, isConnected: true };
    const legacyMockCanvas = { width: 1280, height: 720 }; // isConnected === undefined

    // Before any connected canvas blits, detached canvas STILL tracks (legacy Phaser CanvasTexture fallback)
    patchedDraw.call({ canvas: detachedOffscreen }, staticCacheA, 120, 240);
    expect(probeA.getBlitStatus().worldX).toBe(120);
    expect(probeA.getBlitStatus().worldY).toBe(240);

    // Mounted stage canvas blit latches `sawConnectedViewportCanvas = true`
    patchedDraw.call({ canvas: mountedStage }, staticCacheA, -30, -40);
    expect(probeA.getBlitStatus().worldX).toBe(-30);
    expect(probeA.getBlitStatus().worldY).toBe(-40);

    // Subsequent detached 1280x720 offscreen backdrop bake MUST be ignored (origDrawImage still runs)
    const callsBeforeDetached = drawImageCalls;
    patchedDraw.call({ canvas: detachedOffscreen }, { width: 2048, height: 1024 }, 999, 888);
    expect(drawImageCalls).toBe(callsBeforeDetached + 1);
    expect(probeA.getBlitStatus().worldX).toBe(-30);
    expect(probeA.getBlitStatus().worldY).toBe(-40);

    // Mock canvas without `isConnected` (`undefined`) remains compatible with unit-test harnesses
    patchedDraw.call({ canvas: legacyMockCanvas }, staticCacheA, -50, -60);
    expect(probeA.getBlitStatus().worldX).toBe(-50);
    expect(probeA.getBlitStatus().worldY).toBe(-60);

    // Also verify active perf pause (`pauseDepth === 1` -> `getTelemetrySegment()`) excludes paused idle frames
    probeA.markGameplayReady();
    const tickA = (dtMs: number): void => {
      nowMs += dtMs;
      const cb = rafQueue.shift();
      if (cb) cb(nowMs);
    };
    tickA(16.67);
    tickA(16.67);
    tickA(16.67);
    probeA.pausePerfRecording();
    tickA(120);
    tickA(120);
    const pausedSeg = probeA.getTelemetrySegment();
    expect(pausedSeg.rawFrames.gameplayFrameDeltas.length).toBe(2);
    expect(pausedSeg.framePacing.maxFrameMs).toBeLessThan(20);

    // (B) PASSIVE_PROBE_SCRIPT `.nc-topbar` x-overflow check
    let topbarHidden = false;
    let topbarScrollWidth = 1340;
    const fakeTopbar = {
      get hidden() {
        return topbarHidden;
      },
      closest: () => null,
      clientWidth: 1280,
      get scrollWidth() {
        return topbarScrollWidth;
      },
      textContent: '第 5/5 层 步数 42 遗物 7',
    };
    const probeWinB: Record<string, unknown> = {
      requestAnimationFrame: () => 1,
      performance: { now: () => 100 },
      addEventListener: () => {},
      matchMedia: () => ({ matches: false }),
      getComputedStyle: () => ({ overflowX: 'hidden', overflowY: 'visible' }),
    };
    const probeDocB = {
      querySelector: (sel: string) => (sel === '.nc-topbar' ? fakeTopbar : null),
      querySelectorAll: () => [],
      documentElement: { getAttribute: () => 'full' },
    };
    new Function(
      'window',
      'document',
      'performance',
      'requestAnimationFrame',
      PASSIVE_PROBE_SCRIPT,
    )(probeWinB, probeDocB, probeWinB.performance, probeWinB.requestAnimationFrame);
    const probeB = probeWinB.__ncPlaytestProbe as {
      readonly readUiLayoutOverflows: () => readonly UiLayoutOverflowSample[];
    };
    const topbarOverflows = probeB.readUiLayoutOverflows();
    expect(topbarOverflows).toHaveLength(1);
    expect(topbarOverflows[0]).toMatchObject({
      kind: 'topbar_overflow',
      selector: '.nc-topbar',
      axis: 'x',
      scrollPx: 1340,
      clientPx: 1280,
    });
    topbarHidden = true;
    expect(probeB.readUiLayoutOverflows()).toEqual([]);
    topbarHidden = false;
    topbarScrollWidth = 1280;
    expect(probeB.readUiLayoutOverflows()).toEqual([]);

    // (C) & (E) `maybeShot(tag, settleBeforeMs)` wall-clock accounting + `midRunReloadOnce` exact `reloadPausedMs`
    expect(resolveReloadPausedMs(125, 999)).toBe(125);
    expect(resolveReloadPausedMs(0, 999)).toBe(0);
    expect(resolveReloadPausedMs(undefined, 420)).toBe(420);
    expect(resolveReloadPausedMs(-10, 420)).toBe(420);
    expect(resolveReloadPausedMs(Number.NaN, 420)).toBe(420);

    const baseF1 = createShadowRun(42, 5);
    let liveShadow: RunState = {
      ...baseF1,
      stats: { ...baseF1.stats, stepsTaken: 6 },
      dungeon: {
        ...baseF1.dungeon,
        playerPos: baseF1.dungeon.stairsPos,
        stairsUnlocked: true,
        encounters: [],
        shrines: [],
        sanctuaries: [],
        vaults: [],
        altars: [],
        eliteTrials: [],
        secretRooms: [],
      },
    };
    const makeDomForState = (st: RunState): DomSnapshot => ({
      ready: true,
      floorBadgeText: `第 ${st.floor}/${st.maxFloors} 层`,
      floor: st.floor,
      maxFloors: st.maxFloors,
      stepCount: st.stats.stepsTaken,
      relicCount: st.relics.length,
      relicIds: st.relics.map((r) => r.id),
      codexPactedCount: st.codex.pactedSpeciesCount,
      minimapHidden: st.phase !== 'explore',
      playerX: st.dungeon.playerPos.x,
      playerY: st.dungeon.playerPos.y,
      motionBtnText: '动画：完整',
      motionBtnTitle: '',
      motionAttr: 'full',
      osReducedMedia: false,
      bindingBarVisible: false,
      bindingTargetName: '',
      bindingChancePct: null,
      conditionPillState: 'hidden',
      battleChasePillVisible: false,
      baseCampOpen: false,
      shrineOpen: false,
      sanctuaryOpen: false,
      vaultOpen: false,
      altarOpen: false,
      eliteTrialOpen: false,
      pactReplaceOpen: false,
      settlementOpen: false,
      settlementOutcome: null,
      partySlots: st.party.members.map((m, idx) => ({
        index: idx,
        empty: false,
        active: idx === st.party.activeIndex,
        name: CONTENT_PACK.species.find((sp) => sp.id === m.speciesId)?.name ?? m.speciesId,
        hpText: `${m.hp}/${m.maxHp}`,
        hp: m.hp,
        maxHp: m.maxHp,
      })),
    });
    const fp60: FramePacingSummary = {
      totalFrames: 60,
      medianMs: 16.67,
      effectiveHz: 60,
      maxFrameMs: 16.7,
      p95Ms: 16.7,
      p99Ms: 16.7,
      over20ms: 0,
      over33ms: 0,
      over50ms: 0,
      droppedFramesVsMedian: 0,
      maxExcessOverMedianMs: 0.03,
      bootFrames: 10,
      bootMaxFrameMs: 16.7,
    };
    const emptyLongTasks: LongTaskSummary = {
      supported: true,
      bootCount: 0,
      bootMaxMs: 0,
      gameplayCount: 0,
      gameplayMaxMs: 0,
      gameplayTotalMs: 0,
      totalCount: 0,
      maxDurationMs: 0,
    };
    const mockPage = {
      evaluate: async <T,>(expr: string): Promise<T> => {
        if (expr.includes('readDom')) return makeDomForState(liveShadow) as unknown as T;
        if (expr.includes('readUiLayoutOverflows')) return [] as unknown as T;
        if (expr.includes('getTelemetrySegment')) {
          return {
            errors: [],
            framePacing: fp60,
            longTasks: emptyLongTasks,
            battleEntries: [],
            resumeTimeoutCount: 0,
            rawFrames: {
              gameplayFrameDeltas: Array.from({ length: 60 }, () => 16.67),
              bootFrameDeltas: [],
            },
          } as unknown as T;
        }
        if (expr.includes('verifyCanvasNonBlank') || expr.includes('getImageData')) {
          return true as unknown as T;
        }
        return true as unknown as T;
      },
      pressKey: async (key: string): Promise<void> => {
        if (key === 'KeyE' || key === 'Enter' || key === 'Space') {
          liveShadow = stepShadow(liveShadow, { type: 'interact' });
        } else if (key === 'KeyW' || key === 'ArrowUp') {
          liveShadow = stepShadow(liveShadow, { type: 'move', dir: 'up' });
        } else if (key === 'KeyS' || key === 'ArrowDown') {
          liveShadow = stepShadow(liveShadow, { type: 'move', dir: 'down' });
        } else if (key === 'KeyA' || key === 'ArrowLeft') {
          liveShadow = stepShadow(liveShadow, { type: 'move', dir: 'left' });
        } else if (key === 'KeyD' || key === 'ArrowRight') {
          liveShadow = stepShadow(liveShadow, { type: 'move', dir: 'right' });
        } else if (key === 'Period') {
          liveShadow = stepShadow(liveShadow, { type: 'wait' });
        }
      },
      waitAnimationFrame: async (): Promise<void> => {},
      captureScreenshot: async (): Promise<void> => {},
      getCdpErrors: () => [],
      getCdpWarnings: () => [],
    } as unknown as CdpPage;

    vi.useFakeTimers();
    let runSummary: Awaited<ReturnType<typeof playRunOnPage>>;
    try {
      const runPromise = playRunOnPage({
        page: mockPage,
        initialShadow: liveShadow,
        seed: 42,
        floors: 5,
        preset: 'normal',
        runLabel: 'r16b-accounting',
        motionVerification: {
          preset: 'normal',
          passed: true,
          motionBtnText: '动画：完整',
          motionBtnTitle: '',
          motionAttr: 'full',
          osReducedMedia: false,
          notes: [],
        },
        stopAfterFloor: null,
        targetFloor: 2,
        maxSteps: 10,
        screenshotsDir: path.join('virtual-shots', 'r16b-mock'),
        midRunReloadOnce: async ({ shadow, capturePreReloadSegment }) => {
          await new Promise((r) => setTimeout(r, 45));
          await capturePreReloadSegment();
          return {
            passed: true,
            errors: [],
            resumedDom: makeDomForState(shadow),
            reloadPausedMs: 12,
          };
        },
      });
      await vi.advanceTimersByTimeAsync(500);
      runSummary = await runPromise;
    } finally {
      vi.useRealTimers();
    }
    expect(runSummary.outcome).toBe('stopped_at_floor');
    expect(runSummary.desyncErrors).toEqual([]);
    expect(runSummary.screenshots.some((p) => p.includes('floor-2'))).toBe(true);
    // `maybeShot('floor-2', 80)` must include the exact 80ms `settleBeforeMs` inside `screenshotPausedMs`.
    expect(runSummary.screenshotPausedMs).toBeGreaterThanOrEqual(80);
    // Exact `hookResult.reloadPausedMs` (12ms) must take precedence over wall elapsed (>=45ms).
    expect(runSummary.reloadPausedMs).toBe(12);

    // (F) Unified `MIN_BATTLE_ENTRY_FRAMES_FOR_OWN_HZ` cross-gate parity between `validateBattleEntries`,
    // `collectSuiteHzSamples`, `collectCampaignHzSamples`, `resolveCampaignMeasuredHz`, and `hasConstituentLowHz`.
    expect(MIN_BATTLE_ENTRY_FRAMES_FOR_OWN_HZ).toBe(1);
    const mkBattleEntry = (frameCount: number, medianMs: number) => ({
      battleIndex: 1,
      floor: 1,
      isBoss: false,
      speciesId: 'corrode_moss',
      expectedTotalMs: 1020,
      expectedInputUnlockMs: 820,
      hudVisibleMs: 820,
      entranceDurationMs: 830,
      frameCount,
      medianMs,
      maxFrameMs: medianMs,
      p95FrameMs: medianMs,
      droppedFramesVsMedian: 0,
      maxExcessOverMedianMs: 0,
      framesOver20ms: 0,
      framesOver33ms: 0,
      framesOver50ms: 0,
      longTasksCount: 0,
      longTasksMaxMs: 0,
      segmentMedianMs: 16.67,
      segmentEffectiveHz: 60,
    });
    const run0Frames = {
      runLabel: 'r16b-0f',
      motion: 'normal' as const,
      framePacing: fp60,
      battleEntries: [mkBattleEntry(0, 41.7)],
    };
    const run2Frames = {
      runLabel: 'r16b-2f',
      motion: 'normal' as const,
      framePacing: fp60,
      battleEntries: [mkBattleEntry(2, 41.7)],
    };
    // `frameCount: 0` with stale `medianMs: 41.7` MUST NOT leak 24Hz into reporters/taggers
    expect(collectSuiteHzSamples([run0Frames], []).some((s) => s.effectiveHz === 24)).toBe(false);
    expect(
      collectCampaignHzSamples([{ run1: run0Frames, run2: null }]).some((s) => s.effectiveHz === 24),
    ).toBe(false);
    expect(resolveCampaignMeasuredHz(run0Frames)).toBe(60);
    expect(hasConstituentLowHz(run0Frames)).toBe(false);

    // `frameCount: 2` with `medianMs: 41.7` (24Hz) MUST be flagged identically across validator AND all reporters/taggers
    expect(
      validateBattleEntries([run2Frames], 'normal').some((e) => e.includes('drifted')),
    ).toBe(true);
    expect(collectSuiteHzSamples([run2Frames], []).some((s) => s.effectiveHz === 24)).toBe(true);
    expect(
      collectCampaignHzSamples([{ run1: run2Frames, run2: null }]).some((s) => s.effectiveHz === 24),
    ).toBe(true);
    expect(resolveCampaignMeasuredHz(run2Frames)).toBe(24);
    expect(hasConstituentLowHz(run2Frames)).toBe(true);

    // (G) Ship #6 `isEchoOnly` `add_damage_bp` scaling + passive element match (`on_turn_end` / `on_enter`)
    const echoMember = baseF1.party.members.find((m) => m.speciesId === 'echo_eave')!;
    expect(
      chooseBestShrineOptionIndex(['relic_threshold_buckler', 'relic_mist_lantern'], [echoMember]),
    ).toBe(1);
    expect(
      chooseBestShrineOptionIndex(['relic_mist_lantern', 'relic_threshold_buckler'], [echoMember]),
    ).toBe(0);

    const mkElemRelic = (id: string, element: 'water' | 'earth' | 'metal'): RelicDef => ({
      id,
      name: id,
      description: id,
      category: 'combat',
      rarity: 'rare',
      synergyTags: [],
      upsideSummary: id,
      downsideSummary: '',
      effects: [
        {
          hook: 'on_hit',
          elementFilter: element,
          op: { op: 'add_damage_bp', value: 4000 },
        },
      ],
    });
    const waterRelic = mkElemRelic('test_water_dmg', 'water');
    const earthRelic = mkElemRelic('test_earth_dmg', 'earth');
    const metalRelic = mkElemRelic('test_metal_dmg', 'metal');
    const neutralBenchRelic: RelicDef = {
      id: 'test_neutral_bench',
      name: 'test_neutral_bench',
      description: 'neutral',
      category: 'combat',
      rarity: 'rare',
      synergyTags: [],
      upsideSummary: 'neutral',
      downsideSummary: '',
      effects: [{ hook: 'on_hit', op: { op: 'add_damage_bp', value: 3000 } }],
    };
    const customRelicMap = new Map<string, RelicDef>([
      [waterRelic.id, waterRelic],
      [earthRelic.id, earthRelic],
      [metalRelic.id, metalRelic],
      [neutralBenchRelic.id, neutralBenchRelic],
    ]);
    // Member whose ONLY water skill is passive `corrode_seep` (`on_turn_end`, `enemy_all`)
    const passiveWaterMember: CreatureInstance = {
      ...echoMember,
      element: 'fire',
      skillIds: ['basic_strike', 'corrode_seep'],
    };
    // Passive `on_turn_end` match returns `'secondary'` (strictly beats `'none'` metal dead-match)
    expect(
      chooseBestShrineOptionIndex([metalRelic.id, waterRelic.id], [passiveWaterMember], customRelicMap),
    ).toBe(1);
    // Passive `on_turn_end` match is `'secondary'` (NOT `'primary'`, so neutral +30% beats secondary +40%->half-bonus -4)
    expect(
      chooseBestShrineOptionIndex(
        [waterRelic.id, neutralBenchRelic.id],
        [passiveWaterMember],
        customRelicMap,
      ),
    ).toBe(1);
    // Active 0-cost water match IS `'primary'` and strictly beats the same neutral +30% benchmark
    const activeWaterSkill = CONTENT_PACK.skills.find(
      (s) =>
        s.trigger === 'active' &&
        s.element === 'water' &&
        s.cost.type === 'none' &&
        (s.target === 'enemy_active' || s.target === 'enemy_all'),
    )!;
    const primaryWaterMember: CreatureInstance = {
      ...echoMember,
      element: 'water',
      skillIds: [activeWaterSkill.id],
    };
    expect(
      chooseBestShrineOptionIndex(
        [neutralBenchRelic.id, waterRelic.id],
        [primaryWaterMember],
        customRelicMap,
      ),
    ).toBe(1);
    // Member whose ONLY earth skill is passive `echo_toll` (`on_enter`, `enemy_all`) beats metal dead-match
    const passiveEarthMember: CreatureInstance = {
      ...echoMember,
      element: 'fire',
      skillIds: ['basic_strike', 'echo_toll'],
    };
    expect(
      chooseBestShrineOptionIndex([metalRelic.id, earthRelic.id], [passiveEarthMember], customRelicMap),
    ).toBe(1);
    // Member whose ONLY metal skill is damaging passive `echo_knell_ring` (`on_break`, `enemy_all`) beats water dead-match
    const passiveBreakMetalMember: CreatureInstance = {
      ...echoMember,
      element: 'fire',
      skillIds: ['basic_strike', 'echo_knell_ring'],
    };
    expect(
      chooseBestShrineOptionIndex(
        [waterRelic.id, metalRelic.id],
        [passiveBreakMetalMember],
        customRelicMap,
      ),
    ).toBe(1);
    // Negative control: status-only `on_break` (`uni_iron_break`, no damage effect) must NOT match damage relic
    const passiveBreakNoDmgMember: CreatureInstance = {
      ...echoMember,
      element: 'fire',
      skillIds: ['basic_strike', 'uni_iron_break'],
    };
    expect(
      chooseBestShrineOptionIndex(
        [waterRelic.id, metalRelic.id],
        [passiveBreakNoDmgMember],
        customRelicMap,
      ),
    ).toBe(-1);

    // (H) `f5_abyss_fume` P3 `pierceShield` / `targetRow === 'all'` bench interrupter HP threshold
    const fumeSpec = getBossArchetypeSpec('f5_abyss_fume')!;
    const fumeP3Charge = fumeSpec.phaseCharges[3]!;
    const metalSpecies = CONTENT_PACK.species.find(
      (sp) =>
        sp.element === 'metal' &&
        sp.skillIds.some((sid) => {
          const sk = CONTENT_PACK.skills.find((k) => k.id === sid);
          return sk !== undefined && sk.trigger === 'active' && sk.element === 'metal' && sk.cost.type === 'none';
        }),
    )!;
    const waterActiveSpecies = CONTENT_PACK.species.find(
      (sp) =>
        sp.element === 'water' &&
        !sp.skillIds.some((sid) => {
          const sk = CONTENT_PACK.skills.find((k) => k.id === sid);
          return sk !== undefined && sk.element === 'metal';
        }),
    )!;
    const bossWoodSpecies = CONTENT_PACK.species.find((sp) => sp.id === 'corrode_fume')!;
    const activeWaterUnit = mkUnit('p_active_water', waterActiveSpecies.id, 'front', {
      hp: 160,
      maxHp: 160,
      atk: 26,
      def: 20,
      spd: 14,
      shield: 0,
      charge: 0,
      maxCharge: 5,
    });
    const mkBenchMetal = (hp: number): CreatureInstance =>
      mkUnit('p_bench_metal', metalSpecies.id, 'front', {
        hp,
        maxHp: 200,
        atk: 45,
        def: 45,
        spd: 18,
        shield: 40,
        charge: 2,
        maxCharge: 5,
      });
    const bossFumeUnit = mkUnit('e_boss_fume_p3', bossWoodSpecies.id, 'front', {
      element: 'wood',
      hp: 300,
      maxHp: 500,
      atk: 18,
      def: 18,
      spd: 10,
      shield: 68,
      charge: 0,
      maxCharge: 5,
      skillIds: ['corrode_briar', 'corrode_gall', 'corrode_bloom'],
      weakness: 0,
      hostility: 50,
    });
    const mkFumeP3State = (benchHp: number, chargeOverrides?: Partial<BossChargeState>): RunState => ({
      ...baseF1,
      floor: 5,
      phase: 'battle',
      party: {
        activeIndex: 0,
        maxSize: 3,
        members: [activeWaterUnit, mkBenchMetal(benchHp)],
      },
      battle: {
        encounterId: 'enc_f5_boss_abyss_fume',
        isBoss: true,
        turn: 5,
        enemies: [bossFumeUnit],
        pactTargetUid: bossFumeUnit.uid,
        pactAttempts: 0,
        maxPactAttempts: 3,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 50,
          chanceBp: 0,
          breakdown: { baseBp: 0, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
          bondCondition: null,
          conditionMet: false,
        },
        enemyShieldBroken: false,
        brokenEnemyUids: [],
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        awaitingAction: 'player',
        skillCooldowns: {},
        enemyIntents: [],
        bossState: {
          archetypeId: 'f5_abyss_fume',
          bossUid: bossFumeUnit.uid,
          phase: 3,
          maxPhases: 3,
          phaseThresholdsBp: [7000, 4500],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: {
            ultimateId: fumeP3Charge.ultimateId,
            element: fumeP3Charge.element,
            remainingTurns: 2,
            totalTurns: fumeP3Charge.chargeTurns,
            interruptKinds: [...fumeP3Charge.interruptKinds],
            targetRow: fumeP3Charge.targetRow,
            basePower: fumeP3Charge.basePower,
            pierceShield: fumeP3Charge.pierceShield,
            backlashDamageBp: fumeP3Charge.backlashDamageBp,
            backlashWeakness: fumeP3Charge.backlashWeakness,
            backlashVulnerable: fumeP3Charge.backlashVulnerable,
            ...chargeOverrides,
          },
        },
      },
    });

    // 40% HP Metal bench interrupter (80/200) MUST switch in against P3 lethal pierceShield/all charge
    const lethal40Plan = decideBattleAction(mkFumeP3State(80), new BattleUiMirror());
    expect(lethal40Plan.simInput).toEqual({ type: 'switch_active', memberIndex: 1 });
    // Negative control 1: non-lethal charge (pierceShield=false, targetRow='front') keeps 0.55 threshold
    const nonLethal40Plan = decideBattleAction(
      mkFumeP3State(80, { pierceShield: false, targetRow: 'front' }),
      new BattleUiMirror(),
    );
    expect(nonLethal40Plan.simInput.type).not.toBe('switch_active');
    // Negative control 2: 30% HP (60/200 < 0.35 floor) MUST NOT switch even on lethal charge
    const lethal30Plan = decideBattleAction(mkFumeP3State(60), new BattleUiMirror());
    expect(lethal30Plan.simInput.type).not.toBe('switch_active');

    // Urgent `remainingTurns === 1` `on_enter` metal interrupter (`ember_quench`) at 40% HP (80/200):
    // MUST switch in against lethal P3 charge (`0.35/0.25`), but MUST NOT switch against non-lethal (`0.45/0.40`).
    const mkUrgentOnEnterBench = (hp: number): CreatureInstance =>
      mkUnit('p_bench_quench', metalSpecies.id, 'front', {
        hp,
        maxHp: 200,
        atk: 45,
        def: 45,
        spd: 18,
        shield: 40,
        charge: 0,
        maxCharge: 5,
        skillIds: ['basic_strike', 'ember_quench'],
      });
    const mkFumeUrgentP3State = (benchHp: number, chargeOverrides?: Partial<BossChargeState>): RunState => {
      const s = mkFumeP3State(benchHp, { remainingTurns: 1, ...chargeOverrides });
      const lowAtkActive = { ...activeWaterUnit, atk: 4, skillIds: ['basic_strike'] };
      const chippedBoss = { ...bossFumeUnit, shield: 9 };
      return {
        ...s,
        party: { ...s.party, members: [lowAtkActive, mkUrgentOnEnterBench(benchHp)] },
        battle: { ...s.battle!, enemies: [chippedBoss] },
      };
    };
    const urgentLethal40Plan = decideBattleAction(mkFumeUrgentP3State(80), new BattleUiMirror());
    expect(urgentLethal40Plan.simInput).toEqual({ type: 'switch_active', memberIndex: 1 });
    const urgentNonLethal40Plan = decideBattleAction(
      mkFumeUrgentP3State(80, { pierceShield: false, targetRow: 'front' }),
      new BattleUiMirror(),
    );
    expect(urgentNonLethal40Plan.simInput.type).not.toBe('switch_active');

    // (I) Bilateral parity with live `projectRunStateToViewModel` for whitespace-only `eliteTrialId: '   '`:
    // `liveAdapter.ts:12540` trims `eliteTrialId` for `canFlee` (`battleFleeDisabled === false`), while
    // `liveAdapter.ts:10983` & `combat.ts:5285` check `.length > 0` for `high_bond_sigil` (+15% bonus).
    // Two living enemies with `selectedTargetIndex: 1` exercises both `liveAdapter.ts:12294` and `strategy.ts:638`.
    // Pin empty relics & party affixes so `high_bond_sigil (+15%)` is immune to PRNG affix shifts
    // when `@mon-content` expands `CODEX_DATASET.affixes` (e.g. Ship #8 96 -> 144 affixes).
    const wsTrialBattleState: RunState = {
      ...baseF1,
      relics: [],
      party: {
        ...baseF1.party,
        members: baseF1.party.members.map((m) => ({ ...m, affixes: [] })),
      },
      phase: 'battle',
      battle: {
        encounterId: 'enc_ws_trial',
        isBoss: false,
        allowEvade: true,
        eliteTrialId: '   ',
        eliteTrialRewardKind: 'high_bond_sigil',
        turn: 1,
        enemies: [
          mkUnit('e_ws_front', 'ember_candle', 'front', {
            hp: 50,
            maxHp: 50,
            shield: 0,
            weakness: 0,
            hostility: 0,
          }),
          mkUnit('e_ws_back', 'corrode_moss', 'back', {
            hp: 50,
            maxHp: 50,
            shield: 0,
            weakness: 0,
            hostility: 0,
          }),
        ],
        pactTargetUid: 'e_ws_front',
        pactAttempts: 0,
        maxPactAttempts: 3,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 0,
          chanceBp: 4000,
          breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0, bonusBp: 1500 },
          bondCondition: null,
          conditionMet: true,
        },
        enemyShieldBroken: false,
        brokenEnemyUids: [],
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        awaitingAction: 'player',
        skillCooldowns: {},
        enemyIntents: [],
      },
    };
    const liveWsVm = projectRunStateToViewModel(wsTrialBattleState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(liveWsVm.battle?.canFlee).toBe(true);
    expect(liveWsVm.battle?.binding?.breakdown.relicAffixBonusPct).toBe(15);
    const wsTrialDom: DomSnapshot = {
      ...makeDomForState(wsTrialBattleState),
      minimapHidden: true,
      floorTelemetryVisible: false,
      bindingBarVisible: true,
      bindingTargetName: CONTENT_PACK.species.find((s) => s.id === 'corrode_moss')!.name,
      bindingChancePct: liveWsVm.battle!.binding!.chancePct,
      bindingBonusPct: liveWsVm.battle!.binding!.breakdown.relicAffixBonusPct ?? null,
      conditionPillState: 'hidden',
      battleFleeDisabled: !liveWsVm.battle!.canFlee,
      battleTurn: 1,
    };
    const wsOkErrors = verifyDomMatchesShadow(wsTrialDom, wsTrialBattleState, {
      selectedTargetIndex: 1,
      checkBindingChance: true,
    });
    expect(wsOkErrors.filter((e) => e.includes('flee') || e.includes('bonusBp'))).toEqual([]);
    const wsBadFleeErrors = verifyDomMatchesShadow(
      { ...wsTrialDom, battleFleeDisabled: true },
      wsTrialBattleState,
      { selectedTargetIndex: 1, checkBindingChance: true },
    );
    expect(wsBadFleeErrors.some((e) => e.includes('battle flee button mismatch'))).toBe(true);
    const wsBadBonusErrors = verifyDomMatchesShadow(
      { ...wsTrialDom, bindingBonusPct: null },
      wsTrialBattleState,
      { selectedTargetIndex: 1, checkBindingChance: true },
    );
    expect(wsBadBonusErrors.some((e) => e.includes('binding bonusBp chip mismatch'))).toBe(true);
  });

  it('16. R17-A: 4-category audit a5e858d6 closures (hasConstituentLowHz non-positive segmentEffectiveHz fallback, reload-segment medianMs low-Hz gate, unmeasured-entry decoupling, post-save-pill blur)', async () => {
    const fp60: FramePacingSummary = {
      totalFrames: 60,
      medianMs: 16.67,
      effectiveHz: 60,
      maxFrameMs: 16.8,
      p95Ms: 16.8,
      p99Ms: 16.8,
      over20ms: 0,
      over33ms: 0,
      over50ms: 0,
      droppedFramesVsMedian: 0,
      maxExcessOverMedianMs: 0.13,
      bootFrames: 10,
      bootMaxFrameMs: 16.8,
    };
    const emptyLongTasks: LongTaskSummary = {
      supported: true,
      bootCount: 0,
      bootMaxMs: 0,
      gameplayCount: 0,
      gameplayMaxMs: 0,
      gameplayTotalMs: 0,
      totalCount: 0,
      maxDurationMs: 0,
    };
    const baseEntry = {
      battleIndex: 1,
      floor: 1,
      isBoss: false,
      speciesId: 'corrode_moss',
      expectedTotalMs: 1020,
      expectedInputUnlockMs: 820,
      hudVisibleMs: 820,
      entranceDurationMs: 830,
      frameCount: 20,
      medianMs: 16.7,
      maxFrameMs: 16.8,
      p95FrameMs: 16.8,
      droppedFramesVsMedian: 0,
      maxExcessOverMedianMs: 0.1,
      framesOver20ms: 0,
      framesOver33ms: 0,
      framesOver50ms: 0,
      longTasksCount: 0,
      longTasksMaxMs: 0,
    };

    // (1) `hasConstituentLowHz` MUST mirror `collectSuiteHzSamples`: non-positive or NaN
    // `segmentEffectiveHz` falls back to `effectiveHzFromMedianMs(entry.segmentMedianMs)`.
    const segZeroRun = {
      runLabel: 'r17a-seg-zero',
      framePacing: fp60,
      battleEntries: [{ ...baseEntry, segmentEffectiveHz: 0, segmentMedianMs: 41.7 }],
    };
    const segNanRun = {
      runLabel: 'r17a-seg-nan',
      framePacing: fp60,
      battleEntries: [{ ...baseEntry, segmentEffectiveHz: Number.NaN, segmentMedianMs: 41.7 }],
    };
    const segCleanRun = {
      runLabel: 'r17a-seg-clean',
      framePacing: fp60,
      battleEntries: [{ ...baseEntry, segmentEffectiveHz: 60, segmentMedianMs: 16.7 }],
    };
    expect(hasConstituentLowHz(segZeroRun)).toBe(true);
    expect(hasConstituentLowHz(segNanRun)).toBe(true);
    expect(collectSuiteHzSamples([segZeroRun], []).some((s) => s.effectiveHz === 24)).toBe(true);
    expect(collectSuiteHzSamples([segNanRun], []).some((s) => s.effectiveHz === 24)).toBe(true);
    expect(hasConstituentLowHz(segCleanRun)).toBe(false);

    // (2) Reload-segment canonical 60Hz gate MUST catch `medianMs: 20.5` (< 50Hz -> 49Hz)
    // even when rounded/stale `effectiveHz` reports `50`.
    const degradedReloadSeg = {
      frames: 40,
      medianMs: 20.5,
      effectiveHz: 50,
      maxFrameMs: 22,
      p95Ms: 21,
      p99Ms: 22,
      over50ms: 0,
      droppedFramesVsMedian: 0,
      bootMaxFrameMs: 0,
      gameplayLongTasks: 0,
      bootLongTasks: 0,
      longTasksSupported: true,
    };
    const cleanReloadSeg = {
      ...degradedReloadSeg,
      medianMs: 16.7,
      effectiveHz: 60,
      maxFrameMs: 16.8,
      p95Ms: 16.8,
      p99Ms: 16.8,
      bootMaxFrameMs: 16.8,
    };
    const segBudgetErrors = validateRunPerfBudget(
      {
        runLabel: 'r17a-reload-seg',
        framePacing: fp60,
        longTasks: emptyLongTasks,
        reloadSegments: { preReload: cleanReloadSeg, postReload: degradedReloadSeg },
      },
      undefined,
      { requireCanonical60Hz: true },
    );
    expect(
      segBudgetErrors.some(
        (e) => e.includes('postReload') && e.includes('canonical 60Hz reload segment degraded'),
      ),
    ).toBe(true);
    const cleanSegBudgetErrors = validateRunPerfBudget(
      {
        runLabel: 'r17a-reload-clean',
        framePacing: { ...fp60, totalFrames: 80 },
        longTasks: emptyLongTasks,
        reloadSegments: { preReload: cleanReloadSeg, postReload: cleanReloadSeg },
      },
      undefined,
      { requireCanonical60Hz: true },
    );
    expect(cleanSegBudgetErrors).toEqual([]);

    // (3) Unmeasured battle entry (`frameCount: 1`, `medianMs: 0`) fails unmeasured pacing check cleanly.
    const unmeasuredErrs = validateBattleEntries(
      [
        {
          runLabel: 'r17a-unmeasured',
          motion: 'normal',
          framePacing: fp60,
          battleEntries: [{ ...baseEntry, frameCount: 1, medianMs: 0 }],
        },
      ],
      'normal',
    );
    expect(unmeasuredErrs.some((e) => e.includes('unmeasured 0Hz frame pacing'))).toBe(true);

    // (4) Behavioral verification of zero-FSL `dispatchDirectDomClick` (replaces removed `clickSavePillAndBlur`):
    // verifies hidden/disabled guards, `.click()`, activeElement `.blur()`, and ZERO layout reads.
    const evalExprs: string[] = [];
    const clickedRes = await dispatchDirectDomClick(
      {
        evaluate: async <T>(expr: string): Promise<T> => {
          evalExprs.push(expr);
          return true as T;
        },
      },
      '.nc-save-pill',
    );
    expect(clickedRes).toBe(true);
    expect(evalExprs.length).toBe(1);
    const expr = evalExprs[0]!;
    expect(expr).toContain('el.click()');
    expect(expr).toContain('document.activeElement.blur()');
    expect(expr).not.toContain('scrollIntoView');
    expect(expr).not.toContain('getBoundingClientRect');

    let clickCount = 0;
    let blurCount = 0;
    class MockHtmlElement {
      public hidden = false;
      public disabled = false;
      private readonly insideHidden: boolean;
      constructor(opts?: { hidden?: boolean; disabled?: boolean; insideHidden?: boolean }) {
        this.hidden = opts?.hidden ?? false;
        this.disabled = opts?.disabled ?? false;
        this.insideHidden = opts?.insideHidden ?? false;
      }
      closest(sel: string): MockHtmlElement | null {
        return sel === '[hidden]' && this.insideHidden ? this : null;
      }
      click(): void {
        clickCount += 1;
      }
      blur(): void {
        blurCount += 1;
      }
    }
    const runDirectClickExpr = new Function('document', 'HTMLElement', `return ${expr};`) as (
      doc: { querySelector: (s: string) => unknown; activeElement: unknown },
      ctor: typeof MockHtmlElement,
    ) => boolean;
    const enabledEl = new MockHtmlElement();
    expect(
      runDirectClickExpr(
        { querySelector: () => enabledEl, activeElement: enabledEl },
        MockHtmlElement,
      ),
    ).toBe(true);
    expect(clickCount).toBe(1);
    expect(blurCount).toBe(1);
    expect(
      runDirectClickExpr(
        { querySelector: () => new MockHtmlElement({ hidden: true }), activeElement: null },
        MockHtmlElement,
      ),
    ).toBe(false);
    expect(
      runDirectClickExpr(
        { querySelector: () => new MockHtmlElement({ insideHidden: true }), activeElement: null },
        MockHtmlElement,
      ),
    ).toBe(false);
    expect(
      runDirectClickExpr(
        { querySelector: () => new MockHtmlElement({ disabled: true }), activeElement: null },
        MockHtmlElement,
      ),
    ).toBe(false);
    expect(
      runDirectClickExpr({ querySelector: () => null, activeElement: null }, MockHtmlElement),
    ).toBe(false);
    expect(clickCount).toBe(1);
    expect(blurCount).toBe(1);
  });

  it('17. R17-B: docs/PLAYTEST.md CLI commands all parse via parseCliArgs (with portable paths) and screenshots match disk 1:1 with valid PNG headers', () => {
    const docText = fs.readFileSync(path.resolve(REPO_ROOT, 'docs/PLAYTEST.md'), 'utf8');
    const screensDir = path.resolve(REPO_ROOT, 'tools/playtest/screens');
    const diskPngs = fs
      .readdirSync(screensDir)
      .filter((f) => f.toLowerCase().endsWith('.png'))
      .sort();

    // (1) Full syntax, path-portability, line-continuation, quote-aware CLI parsing, & case-consistent 1:1 PNG bijection.
    const normalizedDoc = docText.replace(/\\[ \t]*\r?\n[ \t]*/g, ' ');
    const cmdMatches = Array.from(normalizedDoc.matchAll(/tools\/playtest\/run\.ts([^\n`]*)/g));
    expect(cmdMatches.length).toBeGreaterThanOrEqual(8);
    expect(diskPngs.length).toBeGreaterThanOrEqual(20);
    expect(auditPlaytestDocSyntax(docText, diskPngs, { repoRoot: REPO_ROOT })).toEqual([]);

    // (2) Every disk screenshot has non-trivial size (>2KB) and a valid 8-byte PNG signature.
    const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    for (const pngName of diskPngs) {
      const fullPath = path.resolve(screensDir, pngName);
      expect(fs.existsSync(fullPath), `docs/PLAYTEST.md referenced screenshot missing: ${pngName}`).toBe(true);
      const stat = fs.statSync(fullPath);
      expect(stat.size, `screenshot too small: ${pngName}`).toBeGreaterThan(2048);
      const header = Buffer.alloc(8);
      const fd = fs.openSync(fullPath, 'r');
      try {
        fs.readSync(fd, header, 0, 8, 0);
      } finally {
        fs.closeSync(fd);
      }
      expect(header.equals(pngSignature), `invalid PNG header: ${pngName}`).toBe(true);
    }
  });

  it('18. R18-AuditFix: unified medianMs/effectiveHz pipeline, uiLayoutCheckpointsSampled reporting, strict doc hygiene, 4F corrode_tide dry escape, and motion=both pool symmetry', () => {
    const makeFp = (overrides?: Partial<FramePacingSummary>): FramePacingSummary => ({
      totalFrames: 60,
      medianMs: 16.7,
      effectiveHz: 60,
      maxFrameMs: 16.8,
      p95Ms: 16.8,
      p99Ms: 16.8,
      over20ms: 0,
      over33ms: 0,
      over50ms: 0,
      droppedFramesVsMedian: 0,
      maxExcessOverMedianMs: 0.1,
      bootFrames: 10,
      bootMaxFrameMs: 16.8,
      ...overrides,
    });
    const emptyLongTasks: LongTaskSummary = {
      supported: true,
      bootCount: 0,
      bootMaxMs: 0,
      gameplayCount: 0,
      gameplayMaxMs: 0,
      gameplayTotalMs: 0,
      totalCount: 0,
      maxDurationMs: 0,
    };
    const baseEntry = {
      battleIndex: 1,
      floor: 1,
      isBoss: false,
      speciesId: 'corrode_moss',
      expectedTotalMs: 1020,
      expectedInputUnlockMs: 820,
      hudVisibleMs: 820,
      entranceDurationMs: 830,
      frameCount: 20,
      medianMs: 16.7,
      maxFrameMs: 16.8,
      p95FrameMs: 16.8,
      droppedFramesVsMedian: 0,
      maxExcessOverMedianMs: 0.1,
      framesOver20ms: 0,
      framesOver33ms: 0,
      framesOver50ms: 0,
      longTasksCount: 0,
      longTasksMaxMs: 0,
    };

    // === (1) Finding #1: Unified medianMs / effectiveHz pipeline ===
    expect(resolveEffectiveMeasuredHz({ medianMs: 20.5, effectiveHz: 50 })).toBe(49);
    expect(resolveEffectiveMeasuredHz({ medianMs: 20.0, effectiveHz: 49 })).toBe(49);
    expect(resolveEffectiveMeasuredHz({ medianMs: 16.7, effectiveHz: 60 })).toBe(60);
    expect(resolveEffectiveMeasuredHz({ medianMs: 0, effectiveHz: 0 })).toBe(0);
    expect(isLowHzFramePacing({ medianMs: 20.5, effectiveHz: 50 })).toBe(true);
    expect(isLowHzFramePacing({ medianMs: 20.0, effectiveHz: 49 })).toBe(true);
    expect(isLowHzFramePacing({ medianMs: 16.7, effectiveHz: 60 })).toBe(false);

    const fp20_5ms_50hz = makeFp({ medianMs: 20.5, effectiveHz: 50, maxFrameMs: 21, p95Ms: 21, p99Ms: 21 });
    const fp60 = makeFp();
    const seg60 = {
      frames: 60,
      medianMs: 16.7,
      effectiveHz: 60,
      maxFrameMs: 16.8,
      p95Ms: 16.8,
      p99Ms: 16.8,
      over50ms: 0,
      droppedFramesVsMedian: 0,
      bootMaxFrameMs: 16.8,
      gameplayLongTasks: 0,
      bootLongTasks: 0,
      longTasksSupported: true,
    };
    const seg20_5ms_50hz = {
      ...seg60,
      medianMs: 20.5,
      effectiveHz: 50,
      maxFrameMs: 21,
      p95Ms: 21,
      p99Ms: 21,
    };

    expect(
      hasConstituentLowHz({ framePacing: fp20_5ms_50hz, battleEntries: [] }),
    ).toBe(true);
    expect(
      hasConstituentLowHz({
        framePacing: fp60,
        reloadSegments: { preReload: seg60, postReload: seg20_5ms_50hz },
        battleEntries: [],
      }),
    ).toBe(true);
    expect(
      hasConstituentLowHz({
        framePacing: fp60,
        battleEntries: [{ ...baseEntry, segmentMedianMs: 20.5, segmentEffectiveHz: 50 }],
      }),
    ).toBe(true);

    expect(formatFramePacingLine(fp20_5ms_50hz)).toContain(LOW_HZ_NON_COMPARABLE_TAG);
    expect(
      formatReloadSegmentsLine({ preReload: seg60, postReload: seg20_5ms_50hz }),
    ).toContain(LOW_HZ_NON_COMPARABLE_TAG);
    expect(
      formatWalkBurstHeaderLine({
        seed: 42,
        motion: 'normal',
        passed: true,
        corridorDir: 'right',
        corridorMaxTiles: 5,
        framePacing: fp20_5ms_50hz,
        longTasks: emptyLongTasks,
        errors: [],
        desyncErrors: [],
      }),
    ).toContain(LOW_HZ_NON_COMPARABLE_TAG);

    const suiteSamples = collectSuiteHzSamples(
      [{ runLabel: 'r18-20_5ms-run', framePacing: fp20_5ms_50hz, battleEntries: [] }],
      [{ seed: 42, motion: 'normal', framePacing: fp20_5ms_50hz }],
    );
    expect(suiteSamples.every((s) => s.effectiveHz === 49)).toBe(true);
    const suiteHzErrs = validateCrossRunHzComparability(suiteSamples, 'r18-suite', {
      requireCanonical60Hz: true,
    });
    expect(suiteHzErrs.some((e) => e.includes('canonical 60Hz') && e.includes('49Hz'))).toBe(true);

    expect(
      resolveCampaignMeasuredHz({ framePacing: fp20_5ms_50hz, battleEntries: [] }),
    ).toBe(49);
    expect(
      resolveCampaignMeasuredHz({
        framePacing: fp60,
        reloadSegments: { preReload: seg60, postReload: seg20_5ms_50hz },
      }),
    ).toBe(49);

    const makeProbeSeg = (fp: FramePacingSummary): ProbeTelemetrySegment => ({
      errors: [],
      warnings: [],
      framePacing: fp,
      longTasks: emptyLongTasks,
      battleEntries: [],
      rawFrames: {
        gameplayFrameDeltas: Array.from({ length: Math.max(0, fp.totalFrames) }, () => fp.medianMs),
        bootFrameDeltas: [],
      },
      resumeTimeoutCount: 0,
    });
    const driftAgg = aggregateProbeTelemetry([makeProbeSeg(fp20_5ms_50hz), makeProbeSeg(fp60)]);
    expect(driftAgg.segmentHzDriftWarning).toBeDefined();
    expect(driftAgg.segmentHzDriftWarning).toContain('49Hz vs 60Hz');

    const incompleteAgg = aggregateProbeTelemetry([
      makeProbeSeg(makeFp({ medianMs: 0, effectiveHz: 60 })),
      makeProbeSeg(fp60),
    ]);
    expect(incompleteAgg.segmentHzDriftWarning).toBeDefined();
    expect(incompleteAgg.segmentHzDriftWarning).toContain('telemetry incomplete');

    // validateRunPerfBudget symmetry for `{ medianMs: 20.0, effectiveHz: 49 }` on top-level vs reload segment:
    const fp20_0ms_49hz = makeFp({
      medianMs: 20.0,
      effectiveHz: 49,
      p95Ms: 21.0,
      p99Ms: 22.0,
      over20ms: 1,
      over33ms: 1,
      maxFrameMs: 50.5,
      over50ms: 1,
      droppedFramesVsMedian: 1,
      maxExcessOverMedianMs: 30.5,
    });
    const seg20_0ms_49hz = {
      ...seg60,
      medianMs: 20.0,
      effectiveHz: 49,
      p95Ms: 21.0,
      p99Ms: 22.0,
      maxFrameMs: 50.5,
      over50ms: 1,
      droppedFramesVsMedian: 1,
    };
    const topCanonicalErrs = validateRunPerfBudget(
      { runLabel: 'r18-top-49hz', framePacing: fp20_0ms_49hz, longTasks: emptyLongTasks },
      undefined,
      { requireCanonical60Hz: true },
    );
    const segCanonicalErrs = validateRunPerfBudget(
      {
        runLabel: 'r18-seg-49hz',
        framePacing: fp60,
        longTasks: emptyLongTasks,
        reloadSegments: { preReload: seg60, postReload: seg20_0ms_49hz },
      },
      undefined,
      { requireCanonical60Hz: true },
    );
    expect(topCanonicalErrs.some((e) => e.includes('canonical 60Hz') && e.includes('49Hz'))).toBe(true);
    expect(topCanonicalErrs.some((e) => e.includes('> 50ms at 49Hz'))).toBe(true);
    expect(segCanonicalErrs.some((e) => e.includes('canonical 60Hz') && e.includes('49Hz'))).toBe(true);
    expect(segCanonicalErrs.some((e) => e.includes('> 50ms at 49Hz'))).toBe(true);

    const topRelaxedErrs = validateRunPerfBudget(
      { runLabel: 'r18-top-49hz-relax', framePacing: fp20_0ms_49hz, longTasks: emptyLongTasks },
      undefined,
      { requireCanonical60Hz: false },
    );
    const segRelaxedErrs = validateRunPerfBudget(
      {
        runLabel: 'r18-seg-49hz-relax',
        framePacing: fp60,
        longTasks: emptyLongTasks,
        reloadSegments: { preReload: seg60, postReload: seg20_0ms_49hz },
      },
      undefined,
      { requireCanonical60Hz: false },
    );
    expect(topRelaxedErrs.some((e) => e.includes('exceeded low-Hz stall threshold 50ms'))).toBe(true);
    expect(segRelaxedErrs.some((e) => e.includes('exceeded low-Hz stall threshold 50ms'))).toBe(true);

    // At the exact 50.0ms low-Hz stall boundary (`medianMs: 20.0, effectiveHz: 49, maxFrameMs: 50.0, over50ms: 1`),
    // top-level and reload segment MUST behave identically (both relax cleanly when requireCanonical60Hz=false).
    const topEdgeRelaxed = validateRunPerfBudget(
      {
        runLabel: 'r18-top-49hz-edge',
        framePacing: { ...fp20_0ms_49hz, maxFrameMs: 50.0, maxExcessOverMedianMs: 30.0 },
        longTasks: emptyLongTasks,
      },
      undefined,
      { requireCanonical60Hz: false },
    );
    const segEdgeRelaxed = validateRunPerfBudget(
      {
        runLabel: 'r18-seg-49hz-edge',
        framePacing: { ...fp20_0ms_49hz, totalFrames: 120, maxFrameMs: 50.0, maxExcessOverMedianMs: 30.0 },
        longTasks: emptyLongTasks,
        reloadSegments: { preReload: seg60, postReload: { ...seg20_0ms_49hz, maxFrameMs: 50.0 } },
      },
      undefined,
      { requireCanonical60Hz: false },
    );
    expect(topEdgeRelaxed).toEqual([]);
    expect(segEdgeRelaxed).toEqual([]);

    // === (2) Finding #2: Explicit uiLayoutCheckpointsSampled reporting ===
    const baseIntegrity = {
      errors: [],
      warnings: [],
      desyncErrors: [],
      battleChasePillLeaks: 0,
      battleCheckpointsChecked: 3,
      screenshotsEnabled: false,
      screenshots: [],
    };
    const finalOnlyLine = formatPlaythroughIntegrityLine({
      ...baseIntegrity,
      uiLayoutCheckpointsSampled: ['final-dom'],
    });
    expect(finalOnlyLine).toContain('layoutCheckpoints=1(final-dom only)');
    const multiCheckpointLine = formatPlaythroughIntegrityLine({
      ...baseIntegrity,
      screenshotsEnabled: true,
      uiLayoutCheckpointsSampled: ['initial-explore', 'battle-enter#1', 'final-dom'],
    });
    expect(multiCheckpointLine).toContain('layoutCheckpoints=3');
    expect(multiCheckpointLine).not.toContain('(final-dom only)');

    // === (3) Finding #4: Strict auditPlaytestDocSyntax ===
    expect(
      auditPlaytestDocSyntax(
        'node tools/playtest/run.ts --seed=42 --screenshots=D:/learn-data/.tmp/x',
        [],
      ).some((e) => e.includes('Windows drive path')),
    ).toBe(true);
    expect(
      auditPlaytestDocSyntax(
        'node tools/playtest/run.ts --seed=42 --screenshots=/tmp/x',
        [],
      ).some((e) => e.includes('POSIX workstation path')),
    ).toBe(true);
    expect(
      auditPlaytestDocSyntax(
        'node tools/playtest/run.ts \\\n  --seed=42 \\\n  --bogus-flag',
        [],
      ).some((e) => e.includes('--bogus-flag')),
    ).toBe(true);
    expect(
      auditPlaytestDocSyntax('See `Foo.png`', ['foo.png']).some((e) =>
        e.includes('casing mismatch'),
      ),
    ).toBe(true);
    expect(
      auditPlaytestDocSyntax(
        'node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --seed=42 --screenshots="../.tmp/my shots" --json\nSee `sample-shot.png`',
        ['sample-shot.png'],
      ),
    ).toEqual([]);
    // e996caef Finding #6 [P2]: dotted PNG filenames, directory prefix validation, and inline bash `#` comments
    expect(
      auditPlaytestDocSyntax(
        'node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --seed=42 --port=16788 # quick repro\nSee `v1.2-boss.png` and `tools/playtest/screens/seed42.final.png`',
        ['v1.2-boss.png', 'seed42.final.png'],
      ),
    ).toEqual([]);
    expect(
      auditPlaytestDocSyntax(
        'node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --seed=42 --screenshots="../.tmp/shot#1" --json # trailing comment',
        [],
      ),
    ).toEqual([]);
    expect(
      auditPlaytestDocSyntax(
        'See `docs/wrong-dir/seed42-normal-run1-final.png`',
        ['seed42-normal-run1-final.png'],
      ).some((e) => e.includes('invalid screenshot directory prefix')),
    ).toBe(true);
    // 58e3084e P1: absolute POSIX/Windows paths, double-slash paths, leading _/- PNGs must be caught; .bak/digit suffixes ignored
    for (const badDoc of [
      'See `/tmp/missing.png`',
      'See `D:/learn-data/missing.png`',
      'See `C:\\Users\\dev\\missing.png`',
      'See `tools/playtest/screens//missing.png`',
      'See `_missing.png` and `-missing.png`',
    ]) {
      expect(auditPlaytestDocSyntax(badDoc, []).length, `should flag ${badDoc}`).toBeGreaterThan(0);
    }
    expect(
      auditPlaytestDocSyntax(
        'See `/wrong/dir/seed42-normal-run1-final.png` and `seed42-normal-run1-final.png`',
        ['seed42-normal-run1-final.png'],
      ).some((e) => e.includes('invalid screenshot directory prefix')),
    ).toBe(true);
    expect(
      auditPlaytestDocSyntax('Ignore `foo.png.bak` and `foo.png2`; keep `v1.2-boss.png`.', ['v1.2-boss.png']),
    ).toEqual([]);

    // === (4) Finding #5: 4F corrode_tide warning dry-tile 1-step escape ===
    const baseState = createShadowRun(42, 5);
    const width = 5;
    const height = 5;
    // Grid:
    // y=0: # # # # #
    // y=1: # D # # #   (1,1) dry dead-end alcove (encounter-free)
    // y=2: # P F S #   P=(1,2) flooded, (2,2) flooded, S=(3,2) unlocked stairs
    // y=3: # E # # #   (1,3) dry dead-end with unresolved encounter
    // y=4: # # # # #
    const tiles = Array.from({ length: width * height }, () => 'wall' as const) as RunState['dungeon']['tiles'][number][];
    const setFloor = (x: number, y: number): void => {
      tiles[y * width + x] = 'floor';
    };
    setFloor(1, 1);
    setFloor(1, 2);
    setFloor(2, 2);
    setFloor(3, 2);
    setFloor(1, 3);
    const floodedMask = Array.from({ length: width * height }, () => false);
    floodedMask[2 * width + 1] = true; // P=(1,2) standing on flooding tile
    floodedMask[2 * width + 2] = true; // (2,2) shortest path step floods next turn

    const tideEscapeState: RunState = {
      ...baseState,
      floor: 4,
      phase: 'explore',
      trapMode: true,
      floorThemeMode: true,
      floorTheme: {
        ruleId: 'corrode_tide',
        corrodeTide: {
          phase: 'warning',
          turnsUntilNext: 1,
          floodedMask,
        },
      } as unknown as RunState['floorTheme'],
      dungeon: {
        ...baseState.dungeon,
        width,
        height,
        tiles,
        playerPos: { x: 1, y: 2 },
        stairsPos: { x: 3, y: 2 },
        stairsUnlocked: true,
        shrines: [],
        sanctuaries: [],
        vaults: [],
        altars: [],
        eliteTrials: [],
        secretRooms: [],
        traps: [],
        encounters: [
          {
            id: 'enc_dry_south',
            pos: { x: 1, y: 3 },
            tier: 'common',
            resolved: false,
            speciesIds: ['corrode_moss'],
          } as unknown as RunState['dungeon']['encounters'][number],
        ],
      },
    };
    const escapePlan = decideExploreAction(tideEscapeState, { stepsOnFloor: 10, battlesOnFloor: 2 });
    expect(escapePlan.reason).toBe('escape_4f_tide_surge_to_dry');
    expect(escapePlan.simInput).toEqual({ type: 'move', dir: 'up' });
    expect(escapePlan.keys).toEqual(['ArrowUp']);

    // If (1,1) has an active armed trap and (1,3) is encounter-free, escape MUST avoid the armed trap and go down to (1,3).
    const trapAwareState: RunState = {
      ...tideEscapeState,
      dungeon: {
        ...tideEscapeState.dungeon,
        encounters: [],
        traps: [
          {
            id: 'trap_north',
            pos: { x: 1, y: 1 },
            triggered: false,
            disarmed: false,
            visible: true,
          } as unknown as NonNullable<RunState['dungeon']['traps']>[number],
        ],
      },
    };
    const trapAwarePlan = decideExploreAction(trapAwareState, { stepsOnFloor: 10, battlesOnFloor: 2 });
    expect(trapAwarePlan.reason).toBe('escape_4f_tide_surge_to_dry');
    expect(trapAwarePlan.simInput).toEqual({ type: 'move', dir: 'down' });
    expect(trapAwarePlan.keys).toEqual(['ArrowDown']);

    // When the ONLY trap-free dry neighbor holds an unresolved encounter, escape MUST NOT bump the enemy
    // (entering combat leaves the player on the flooded tile without advancing corrode_tide or stepsOnFloor);
    // it must fall back cleanly to the planned stairs route (`right`).
    const encounterOnlyDryState: RunState = {
      ...trapAwareState,
      dungeon: {
        ...trapAwareState.dungeon,
        encounters: [
          {
            id: 'enc_sole_dry_south',
            pos: { x: 1, y: 3 },
            tier: 'common',
            resolved: false,
            speciesIds: ['corrode_moss'],
          } as unknown as RunState['dungeon']['encounters'][number],
        ],
      },
    };
    const encFallbackPlan = decideExploreAction(encounterOnlyDryState, { stepsOnFloor: 10, battlesOnFloor: 2 });
    expect(encFallbackPlan.reason).toBe('seek_stairs');
    expect(encFallbackPlan.simInput).toEqual({ type: 'move', dir: 'right' });

    // When NO trap-free dry neighbor exists, fall back cleanly to the planned stairs direction (`right`).
    const noSafeDryTiles = [...tiles];
    noSafeDryTiles[3 * width + 1] = 'wall';
    const noSafeDryState: RunState = {
      ...trapAwareState,
      dungeon: {
        ...trapAwareState.dungeon,
        tiles: noSafeDryTiles,
      },
    };
    const fallbackPlan = decideExploreAction(noSafeDryState, { stepsOnFloor: 10, battlesOnFloor: 2 });
    expect(fallbackPlan.reason).toBe('seek_stairs');
    expect(fallbackPlan.simInput).toEqual({ type: 'move', dir: 'right' });

    // === (5) Bonus: validateBattleEntries --motion=both pool symmetry ===
    const normalNonBossOnly = {
      runLabel: 'r18-normal',
      motion: 'normal' as const,
      framePacing: fp60,
      battleEntries: [{ ...baseEntry, battleIndex: 1, isBoss: false, entranceDurationMs: 830 }],
    };
    const uiWithBoss = {
      runLabel: 'r18-ui-reduced',
      motion: 'ui-reduced' as const,
      framePacing: fp60,
      battleEntries: [
        { ...baseEntry, battleIndex: 1, isBoss: false, expectedTotalMs: 360, expectedInputUnlockMs: 340, hudVisibleMs: 340, entranceDurationMs: 350 },
        { ...baseEntry, battleIndex: 2, isBoss: true, expectedTotalMs: 360, expectedInputUnlockMs: 340, hudVisibleMs: 340, entranceDurationMs: 355 },
      ],
    };
    const symErrs = validateBattleEntries([normalNonBossOnly, uiWithBoss], 'both');
    expect(
      symErrs.some(
        (e) =>
          e.includes('motion=both: normal had 0 comparable boss battle entries') &&
          e.includes('ui-reduced=1'),
      ),
    ).toBe(true);

    const osWithBoss = {
      runLabel: 'r18-os-reduced',
      motion: 'os-reduced' as const,
      framePacing: fp60,
      battleEntries: [
        { ...baseEntry, battleIndex: 1, isBoss: false, entranceDurationMs: 840 },
        { ...baseEntry, battleIndex: 2, isBoss: true, expectedTotalMs: 1320, expectedInputUnlockMs: 1080, entranceDurationMs: 1100 },
      ],
    };
    const osSymErrs = validateBattleEntries([normalNonBossOnly, osWithBoss], 'both');
    expect(
      osSymErrs.some(
        (e) =>
          e.includes('motion=both: normal had 0 comparable boss battle entries') &&
          e.includes('os-reduced=1'),
      ),
    ).toBe(true);

    const uiNonBossOnly = {
      ...uiWithBoss,
      battleEntries: [uiWithBoss.battleEntries[0]!],
    };
    expect(validateBattleEntries([normalNonBossOnly, uiNonBossOnly], 'both')).toEqual([]);

    // P2-1 from R1 reviewer 9030d95b + R2 3997674c: validateBattleEntries honors effectiveHz=49 when rounded medianMs=20.2,
    // emits BOTH canonical degradation and segment drift when entry is 60Hz vs 49Hz segment,
    // AND passes steady { medianMs: 20.2, effectiveHz: 49 } cleanly under non-canonical (--gpu) without false 50Hz vs 49Hz drift!
    const roundedBorderlineRun = {
      runLabel: 'r18-rounded-20_2-49hz',
      motion: 'normal' as const,
      framePacing: { ...fp60, medianMs: 20.2, effectiveHz: 49 },
      battleEntries: [{ ...baseEntry, battleIndex: 1, medianMs: 16.7, segmentMedianMs: 20.2, segmentEffectiveHz: 49 }],
    };
    const roundedBorderlineErrs = validateBattleEntries([roundedBorderlineRun], 'normal', {
      requireCanonical60Hz: true,
    });
    expect(roundedBorderlineErrs.some((e) => e.includes('canonical 60Hz degraded to 49Hz'))).toBe(true);
    expect(roundedBorderlineErrs.some((e) => e.includes('effectiveHz drifted vs segment'))).toBe(true);

    const steady49Normal = {
      runLabel: 'r18-steady-49-normal',
      motion: 'normal' as const,
      framePacing: { ...fp60, medianMs: 20.2, effectiveHz: 49, p95Ms: 20.4, p99Ms: 20.6, maxFrameMs: 20.6, maxExcessOverMedianMs: 0.4, over20ms: 60 },
      battleEntries: [
        {
          ...baseEntry,
          battleIndex: 2,
          medianMs: 20.2,
          p95FrameMs: 20.4,
          maxFrameMs: 20.6,
          maxExcessOverMedianMs: 0.4,
          framesOver20ms: 20,
          segmentMedianMs: 20.2,
          segmentEffectiveHz: 49,
          entranceDurationMs: 850,
        },
      ],
    };
    const steady49CanonErrs = validateBattleEntries([steady49Normal], 'normal', {
      requireCanonical60Hz: true,
    });
    expect(steady49CanonErrs.some((e) => e.includes('canonical 60Hz degraded to 49Hz'))).toBe(true);
    expect(steady49CanonErrs.some((e) => e.includes('effectiveHz drifted vs segment'))).toBe(false);
    expect(validateBattleEntries([steady49Normal], 'normal', { requireCanonical60Hz: false })).toEqual([]);

    const steady49Ui = {
      runLabel: 'r18-steady-49-ui',
      motion: 'ui-reduced' as const,
      framePacing: { ...fp60, medianMs: 20.2, effectiveHz: 49, p95Ms: 20.4, p99Ms: 20.6, maxFrameMs: 20.6, maxExcessOverMedianMs: 0.4, over20ms: 60 },
      battleEntries: [
        {
          ...baseEntry,
          battleIndex: 2,
          medianMs: 20.2,
          p95FrameMs: 20.4,
          maxFrameMs: 20.6,
          maxExcessOverMedianMs: 0.4,
          framesOver20ms: 20,
          segmentMedianMs: 20.2,
          segmentEffectiveHz: 49,
          expectedTotalMs: 360,
          expectedInputUnlockMs: 340,
          hudVisibleMs: 340,
          entranceDurationMs: 350,
        },
      ],
    };
    expect(validateBattleEntries([steady49Normal, steady49Ui], 'both', { requireCanonical60Hz: false })).toEqual([]);

    // R3 reviewer 498720ef [P1]/[P2-1]/[P2-2]:
    // (a) Explicit entry.effectiveHz=49 with differing medianMs (20.2 vs segmentMedianMs 20.3) and with framePacing=undefined
    //     passes non-canonical without false 49Hz..50Hz spread, and propagates through hasConstituentLowHz/collectSuiteHzSamples/resolveCampaignMeasuredHz.
    const explicitEntryHzNormal = {
      runLabel: 'r18-explicit-entry-49-normal',
      motion: 'normal' as const,
      framePacing: { ...fp60, medianMs: 20.3, effectiveHz: 49, p95Ms: 20.5, p99Ms: 20.7, maxFrameMs: 20.7, maxExcessOverMedianMs: 0.4, over20ms: 60 },
      battleEntries: [
        {
          ...baseEntry,
          battleIndex: 2,
          medianMs: 20.2,
          p95FrameMs: 20.4,
          maxFrameMs: 20.6,
          maxExcessOverMedianMs: 0.4,
          framesOver20ms: 20,
          effectiveHz: 49,
          segmentMedianMs: 20.3,
          segmentEffectiveHz: 49,
          entranceDurationMs: 850,
        },
      ],
    };
    const explicitEntryHzNoFpNormal = {
      runLabel: 'r18-explicit-entry-49-nofp-normal',
      motion: 'normal' as const,
      battleEntries: [
        {
          ...baseEntry,
          battleIndex: 2,
          medianMs: 20.2,
          p95FrameMs: 20.4,
          maxFrameMs: 20.6,
          maxExcessOverMedianMs: 0.4,
          framesOver20ms: 20,
          effectiveHz: 49,
          entranceDurationMs: 850,
        },
      ],
    };
    const explicitEntryHzNoFpUi = {
      runLabel: 'r18-explicit-entry-49-nofp-ui',
      motion: 'ui-reduced' as const,
      battleEntries: [
        {
          ...baseEntry,
          battleIndex: 2,
          medianMs: 20.2,
          p95FrameMs: 20.4,
          maxFrameMs: 20.6,
          maxExcessOverMedianMs: 0.4,
          framesOver20ms: 20,
          effectiveHz: 49,
          expectedTotalMs: 360,
          expectedInputUnlockMs: 340,
          hudVisibleMs: 340,
          entranceDurationMs: 350,
        },
      ],
    };
    expect(validateBattleEntries([explicitEntryHzNormal], 'normal', { requireCanonical60Hz: false })).toEqual([]);
    expect(
      validateBattleEntries([explicitEntryHzNoFpNormal, explicitEntryHzNoFpUi], 'both', {
        requireCanonical60Hz: false,
      }),
    ).toEqual([]);
    const entryOnlyLowHzRun = {
      runLabel: 'r18-entry-only-49',
      framePacing: fp60,
      battleEntries: [{ ...baseEntry, battleIndex: 1, medianMs: 20.2, effectiveHz: 49 }],
    };
    expect(hasConstituentLowHz(entryOnlyLowHzRun)).toBe(true);
    expect(
      collectSuiteHzSamples([entryOnlyLowHzRun], []).some(
        (s) => s.label === 'r18-entry-only-49/battle#1' && s.effectiveHz === 49,
      ),
    ).toBe(true);
    expect(resolveCampaignMeasuredHz(entryOnlyLowHzRun)).toBe(49);

    // (b) Corrupt { medianMs: 0, effectiveHz: 60 | 24 } must NOT fabricate phantom Hz in resolveEffectiveMeasuredHz,
    //     validateBattleEntries, collectSuiteHzSamples, hasConstituentLowHz, or resolveCampaignMeasuredHz,
    //     while omitted medianMs (`undefined`) still falls back to positive finite effectiveHz.
    expect(resolveEffectiveMeasuredHz({ medianMs: 0, effectiveHz: 60 })).toBe(0);
    expect(resolveEffectiveMeasuredHz({ medianMs: Number.NaN, effectiveHz: 60 })).toBe(0);
    expect(resolveEffectiveMeasuredHz({ medianMs: undefined, effectiveHz: 49 })).toBe(49);

    const corruptFpRun = {
      runLabel: 'r18-corrupt-fp',
      motion: 'normal' as const,
      framePacing: { ...fp60, medianMs: 0, effectiveHz: 60 },
      battleEntries: [{ ...baseEntry, battleIndex: 1, medianMs: 0, effectiveHz: 60 }],
    };
    const corruptFpErrs = validateBattleEntries([corruptFpRun], 'both');
    expect(
      corruptFpErrs.some((e) =>
        e.includes('motion=both: normal had 1 battle entry(ies) with unmeasured 0Hz frame pacing'),
      ),
    ).toBe(true);
    const corruptSamples = collectSuiteHzSamples([corruptFpRun], []);
    expect(corruptSamples.length).toBe(2);
    expect(corruptSamples.every((s) => s.effectiveHz === 0)).toBe(true);
    expect(resolveCampaignMeasuredHz(corruptFpRun)).toBeNull();
    expect(
      hasConstituentLowHz({
        framePacing: { ...fp60, medianMs: 0, effectiveHz: 24 },
        battleEntries: [
          {
            ...baseEntry,
            battleIndex: 1,
            medianMs: 0,
            effectiveHz: 24,
            segmentMedianMs: 0,
            segmentEffectiveHz: 24,
          },
        ],
      }),
    ).toBe(false);
  });

  it('R19-A (#19): cdp medianMs>2000 1Hz stall clamp + zero-reflow LongTask/slow-frame per-floor/screen/key/whisper attribution + battle wipe + queued-observer key ring + 16-event cap + multi-segment merge + human formatter', async () => {
    vi.useFakeTimers();

    // (1) e996caef Finding #4 + f8dcbd44 P2: catastrophic medianMs > 2000 stalls MUST clamp to 1Hz (NOT 0Hz, and NEVER fall back to reported 60Hz)
    expect(effectiveHzFromMedianMs(2500)).toBe(1);
    expect(effectiveHzFromMedianMs(2001)).toBe(1);
    expect(effectiveHzFromMedianMs(0)).toBe(0);
    expect(effectiveHzFromMedianMs(-5)).toBe(0);
    expect(effectiveHzFromMedianMs(Number.NaN)).toBe(0);
    expect(isLowHzMedianMs(2500)).toBe(true);
    expect(resolveEffectiveMeasuredHz({ medianMs: 2500, effectiveHz: 60 })).toBe(1);
    expect(resolveEffectiveMeasuredHz({ medianMs: 2001, effectiveHz: 60 })).toBe(1);
    expect(resolveEffectiveMeasuredHz({ medianMs: 2000, effectiveHz: 60 })).toBe(1);
    expect(resolveEffectiveMeasuredHz({ medianMs: 1000, effectiveHz: 60 })).toBe(1);
    expect(resolveEffectiveMeasuredHz({ medianMs: 0, effectiveHz: 60 })).toBe(0);
    expect(resolveEffectiveMeasuredHz({ medianMs: undefined, effectiveHz: 60 })).toBe(60);
    expect(isLowHzFramePacing({ medianMs: 2500, effectiveHz: 60 })).toBe(true);
    expect(isLowHzFramePacing({ medianMs: 2500, effectiveHz: 30 })).toBe(true);
    // Downstream canonical 60Hz battle-entry gate MUST catch a 2500ms/frame stall even when segmentEffectiveHz is 60
    const stalledBattleErrs = validateBattleEntries(
      [
        {
          runLabel: 'seed42-normal-run1',
          motion: 'normal',
          framePacing: { medianMs: 16.7, effectiveHz: 60 },
          battleEntries: [
            {
              battleIndex: 1,
              floor: 1,
              isBoss: false,
              speciesId: 'seal_ink',
              expectedTotalMs: 900,
              expectedInputUnlockMs: 500,
              hudVisibleMs: 420,
              entranceDurationMs: 850,
              frameCount: 20,
              medianMs: 2500,
              maxFrameMs: 2500,
              p95FrameMs: 2500,
              droppedFramesVsMedian: 0,
              maxExcessOverMedianMs: 0,
              framesOver20ms: 20,
              framesOver33ms: 20,
              framesOver50ms: 20,
              longTasksCount: 0,
              longTasksMaxMs: 0,
              segmentMedianMs: 16.7,
              segmentEffectiveHz: 60,
            },
          ],
        },
      ],
      'normal',
      { requireCanonical60Hz: true },
    );
    expect(stalledBattleErrs.some((e) => e.includes('canonical 60Hz degraded to 1Hz'))).toBe(true);

    // (2) Mock DOM with layout-reflow traps on EVERY geometry getter + getComputedStyle
    let reflowReads = 0;
    let domQueryCalls = 0;
    const trapReflow = (el: Record<string, unknown>): Record<string, unknown> => {
      for (const prop of [
        'offsetWidth',
        'offsetHeight',
        'clientWidth',
        'clientHeight',
        'scrollWidth',
        'scrollHeight',
      ] as const) {
        Object.defineProperty(el, prop, {
          get() {
            reflowReads += 1;
            return 100;
          },
        });
      }
      el.getBoundingClientRect = () => {
        reflowReads += 1;
        return { width: 100, height: 24, top: 0, left: 0, right: 100, bottom: 24 };
      };
      return el;
    };

    let activeScreen:
      | 'explore'
      | 'battle'
      | 'battle-wipe'
      | 'codex'
      | 'chronicle'
      | 'shrine'
      | 'shrine-hidden-ancestor' = 'explore';
    const floorEl = trapReflow({
      hidden: false,
      textContent: '第 4/5 层',
      closest: () => null,
    });
    const stepPill = trapReflow({
      hidden: false,
      closest: () => null,
      querySelector: (sel: string) => {
        if (sel === 'span') return trapReflow({ textContent: '步数' });
        if (sel === 'strong') return trapReflow({ textContent: '217' });
        return null;
      },
    });
    const whisperEl = trapReflow({
      hidden: false,
      textContent: '  #217   已下探至   4F  ',
      closest: () => null,
    });
    const bindingBarEl = trapReflow({
      hidden: false,
      closest: () => null,
    });
    const hiddenBindingBarEl = trapReflow({
      hidden: true,
      closest: () => null,
    });
    const minimapVisibleEl = trapReflow({
      hidden: false,
      closest: () => null,
    });
    const minimapHiddenEl = trapReflow({
      hidden: true,
      closest: () => null,
    });
    const battleTurnEl = trapReflow({
      hidden: false,
      textContent: '第 3 回合',
      closest: () => null,
    });
    const shrineBackdropEl = trapReflow({
      hidden: false,
      closest: (sel: string) =>
        activeScreen === 'shrine-hidden-ancestor' && sel === '[hidden]' ? {} : null,
    });
    const codexBackdropEl = trapReflow({
      hidden: false,
      closest: () => null,
    });
    const chronicleBackdropEl = trapReflow({
      hidden: false,
      closest: () => null,
    });

    probeEnv = installControlledProbeEnv({
      querySelector: (sel: string) => {
        domQueryCalls += 1;
        if (sel === '.nc-floor-badge') return floorEl;
        if (sel === '.nc-whisper-bar') return whisperEl;
        if (sel === '.nc-minimap-panel') {
          return activeScreen === 'battle' || activeScreen === 'battle-wipe'
            ? minimapHiddenEl
            : minimapVisibleEl;
        }
        if (sel === '.nc-binding-bar') {
          if (activeScreen === 'battle') return bindingBarEl;
          if (activeScreen === 'battle-wipe') return hiddenBindingBarEl;
          return null;
        }
        if (sel === '.nc-binding-bar .nc-meta-pill') {
          return activeScreen === 'battle' ? battleTurnEl : null;
        }
        if (sel === '.nc-codex-backdrop') {
          return activeScreen === 'codex' ? codexBackdropEl : null;
        }
        if (sel === '.nc-chronicle-backdrop') {
          return activeScreen === 'chronicle' ? chronicleBackdropEl : null;
        }
        if (sel === '.nc-shrine-backdrop') {
          return activeScreen === 'shrine' || activeScreen === 'shrine-hidden-ancestor'
            ? shrineBackdropEl
            : null;
        }
        return null;
      },
      querySelectorAll: (sel: string) => {
        domQueryCalls += 1;
        if (sel === '.nc-topbar-left .nc-meta-pill') return [stepPill];
        return [];
      },
      getComputedStyle: () => {
        reflowReads += 1;
        return { overflowX: 'hidden', overflowY: 'hidden' };
      },
    });

    // Passive keydown listener MUST be registered with { capture: true, passive: true }
    const passiveKeydownReg = probeEnv
      .getListenerRegistrations()
      .find(
        (r) =>
          r.type === 'keydown' &&
          typeof r.options === 'object' &&
          r.options !== null &&
          (r.options as { capture?: boolean; passive?: boolean }).capture === true &&
          (r.options as { capture?: boolean; passive?: boolean }).passive === true,
      );
    expect(passiveKeydownReg).toBeDefined();

    // Boot LongTasks and boot >50ms frames BEFORE markGameplayReady MUST perform 0 attribution DOM queries and be excluded!
    domQueryCalls = 0;
    reflowReads = 0;
    probeEnv.tickRaf(16.7);
    probeEnv.tickRaf(120.0);
    probeEnv.emitLongTask(probeEnv.getNow() - 80, 75, 'self');
    expect(domQueryCalls).toBe(0);
    expect(reflowReads).toBe(0);

    await markGameplayReady(probeEnv.page);
    // Anchor prevRafTs >= gameplayReadyTs and run 5 normal 16.7ms gameplay frames
    probeEnv.tickRaf(16.7);
    domQueryCalls = 0;
    reflowReads = 0;
    for (let i = 0; i < 5; i += 1) {
      probeEnv.tickRaf(16.7);
    }
    // Zero hot-path overhead: normal frames perform ZERO DOM queries and ZERO reflow reads
    expect(domQueryCalls).toBe(0);
    expect(reflowReads).toBe(0);
    expect(probeEnv.getTelemetry().framePacing.bootFrames).toBe(1);
    expect(probeEnv.getTelemetry().framePacing.bootMaxFrameMs).toBe(120);
    expect(probeEnv.getTelemetry().framePacing.slowFramesOver50ms).toBeUndefined();
    expect(probeEnv.getTelemetry().longTasks.bootCount).toBe(1);
    expect(probeEnv.getTelemetry().longTasks.gameplayEvents).toBeUndefined();

    // Dispatch passive keydown ArrowRight, advance past LongTask end, then dispatch a LATER keydown KeyJ
    // BEFORE the queued PerformanceObserver callback delivers the [keyTs+4, keyTs+62] LongTask!
    // Must attribute to ArrowRight+4ms (NOT FutureKey+0ms, NOT ArrowRight+62ms) AND slow frame startTimeMs = prevRafTs!
    const slowFrameStartTs = probeEnv.getNow();
    probeEnv.dispatchKeydown({ code: 'ArrowRight', key: 'ArrowRight' });
    const keyTs = probeEnv.getNow();
    probeEnv.advanceNow(66); // now = keyTs + 66 (strictly after LongTask ended at keyTs + 62)
    probeEnv.dispatchKeydown({ code: 'KeyJ', key: 'j' }); // future key must NOT clobber earlier LongTask!
    probeEnv.emitLongTask(keyTs + 4, 58, 'self');
    probeEnv.tickRaf(0.7); // total frame delta = 66 + 0.7 = 66.7ms from slowFrameStartTs

    // Pause perf recording -> paused LongTask (zero DOM queries!) and paused slow frame MUST be excluded!
    await pausePerfRecording(probeEnv.page);
    const pauseStart = probeEnv.getNow();
    const queriesBeforePausedLt = domQueryCalls;
    probeEnv.advanceNow(77); // PerformanceObserver fires after the [pauseStart+5, pauseStart+77] paused LongTask completes
    probeEnv.emitLongTask(pauseStart + 5, 72, 'self');
    expect(domQueryCalls).toBe(queriesBeforePausedLt);
    probeEnv.tickRaf(18.0); // total paused rAF delta = 77 + 18 = 95.0ms
    const resumePromise = resumePerfRecordingWithStatus(probeEnv.page, 600);
    probeEnv.tickRaf(16.7);
    await expect(resumePromise).resolves.toBe(true);

    // Battle entrance wipe (minimap.hidden === true && bindingBar.hidden === true) -> MUST attribute screen='battle' (battleTurn=null)
    activeScreen = 'battle-wipe';
    probeEnv.dispatchKeydown({ code: 'Enter', key: 'Enter' });
    const wipeKeyTs = probeEnv.getNow();
    probeEnv.emitLongTask(wipeKeyTs + 1, 53, 'self');
    probeEnv.tickRaf(54.0);

    // Full battle screen (bindingBar visible + turn pill)
    activeScreen = 'battle';
    probeEnv.dispatchKeydown({ code: 'Digit1', key: '1' });
    const battleKeyTs = probeEnv.getNow();
    probeEnv.emitLongTask(battleKeyTs + 2, 54, 'self');
    probeEnv.tickRaf(55.5);

    // Modal backdrop precedence: codex, chronicle, shrine, and ancestor [hidden] guard
    activeScreen = 'codex';
    probeEnv.tickRaf(51.5);
    activeScreen = 'chronicle';
    probeEnv.tickRaf(51.8);
    activeScreen = 'shrine';
    probeEnv.tickRaf(52.0);
    activeScreen = 'shrine-hidden-ancestor';
    probeEnv.tickRaf(53.0);

    // ZERO reflow reads even after attributing LongTasks & slow frames!
    expect(reflowReads).toBe(0);

    const tel = probeEnv.getTelemetry();
    expect(tel.longTasks.gameplayCount).toBe(3);
    expect(tel.longTasks.gameplayEvents).toHaveLength(3);
    expect(tel.longTasks.gameplayEvents![0]).toMatchObject({
      startTimeMs: Math.round((keyTs + 4) * 100) / 100,
      durationMs: 58,
      name: 'self',
      floor: 4,
      step: 217,
      screen: 'explore',
      lastKey: 'ArrowRight',
      msSinceLastKey: 4,
      whisper: '#217 已下探至 4F',
    });
    expect(tel.longTasks.gameplayEvents![0]).not.toHaveProperty('battleTurn');
    expect(tel.longTasks.gameplayEvents![1]).toMatchObject({
      durationMs: 53,
      screen: 'battle',
      battleTurn: null,
      lastKey: 'Enter',
      msSinceLastKey: 1,
    });
    expect(tel.longTasks.gameplayEvents![2]).toMatchObject({
      durationMs: 54,
      screen: 'battle',
      battleTurn: 3,
      lastKey: 'Digit1',
      msSinceLastKey: 2,
    });

    expect(tel.framePacing.over50ms).toBe(7);
    expect(tel.framePacing.slowFramesOver50ms).toHaveLength(7);
    expect(tel.framePacing.slowFramesOver50ms![0]).toMatchObject({
      startTimeMs: Math.round(slowFrameStartTs * 100) / 100,
      deltaMs: 66.7,
      floor: 4,
      step: 217,
      screen: 'explore',
      lastKey: 'ArrowRight',
      msSinceLastKey: 0,
      whisper: '#217 已下探至 4F',
    });
    expect(tel.framePacing.slowFramesOver50ms![1]).toMatchObject({
      deltaMs: 54,
      screen: 'battle',
      battleTurn: null,
      lastKey: 'Enter',
    });
    expect(tel.framePacing.slowFramesOver50ms![2]).toMatchObject({
      deltaMs: 55.5,
      screen: 'battle',
      battleTurn: 3,
      lastKey: 'Digit1',
    });
    expect(tel.framePacing.slowFramesOver50ms![3]!.screen).toBe('codex');
    expect(tel.framePacing.slowFramesOver50ms![4]!.screen).toBe('chronicle');
    expect(tel.framePacing.slowFramesOver50ms![5]!.screen).toBe('shrine');
    expect(tel.framePacing.slowFramesOver50ms![6]!.screen).toBe('explore');

    // (3) Cap at 16 events for both gameplayEvents and slowFramesOver50ms
    activeScreen = 'explore';
    for (let i = 0; i < 20; i += 1) {
      const tNow = probeEnv.getNow();
      probeEnv.emitLongTask(tNow + 1, 51 + i, 'self');
      probeEnv.tickRaf(51 + i);
    }
    const cappedTel = probeEnv.getTelemetry();
    expect(cappedTel.longTasks.gameplayCount).toBe(23);
    expect(cappedTel.longTasks.gameplayEvents).toHaveLength(16);
    expect(cappedTel.framePacing.over50ms).toBe(27);
    expect(cappedTel.framePacing.slowFramesOver50ms).toHaveLength(16);
    expect(reflowReads).toBe(0);

    // (4) resetPerfBuffers() clears slowFramesOver50ms, longTasks & stale lastKey
    await resetPerfBuffers(probeEnv.page);
    const resetTel = probeEnv.getTelemetry();
    expect(resetTel.framePacing.slowFramesOver50ms).toBeUndefined();
    expect(resetTel.framePacing.over50ms).toBe(0);
    expect(resetTel.longTasks.gameplayEvents).toBeUndefined();
    expect(resetTel.longTasks.gameplayCount).toBe(0);
    await markGameplayReady(probeEnv.page);
    probeEnv.tickRaf(16.7);
    probeEnv.tickRaf(60.0);
    const postResetSlow = probeEnv.getTelemetry().framePacing.slowFramesOver50ms;
    expect(postResetSlow).toHaveLength(1);
    expect(postResetSlow![0]!.lastKey).toBeNull();
    expect(postResetSlow![0]!.msSinceLastKey).toBeNull();

    // (5) aggregateProbeTelemetry preserves attribution on single-segment AND merges across 2 reload segments (ordered, capped at 16)
    const mkLtEvent = (idx: number): AttributedLongTaskEvent => ({
      startTimeMs: 1000 + idx * 100,
      durationMs: 50 + idx,
      name: 'self',
      floor: 4,
      step: 200 + idx,
      screen: 'explore',
      lastKey: 'ArrowRight',
      msSinceLastKey: 4,
      whisper: `#${200 + idx} 已下探至 4F`,
    });
    const mkSlowFrame = (idx: number): AttributedSlowFrameEvent => ({
      startTimeMs: 2000 + idx * 100,
      deltaMs: 60 + idx,
      floor: 4,
      step: 200 + idx,
      screen: 'explore',
      lastKey: 'ArrowRight',
      msSinceLastKey: 12,
      whisper: `#${200 + idx} 已下探至 4F`,
    });
    const baseSegFp: FramePacingSummary = {
      totalFrames: 100,
      medianMs: 16.7,
      effectiveHz: 60,
      maxFrameMs: 70,
      p95Ms: 17.0,
      p99Ms: 19.0,
      over20ms: 10,
      over33ms: 10,
      over50ms: 10,
      droppedFramesVsMedian: 10,
      maxExcessOverMedianMs: 53.3,
      bootFrames: 2,
      bootMaxFrameMs: 16.7,
    };
    const baseSegLt: LongTaskSummary = {
      supported: true,
      bootCount: 0,
      bootMaxMs: 0,
      gameplayCount: 10,
      gameplayMaxMs: 65,
      gameplayTotalMs: 550,
      totalCount: 10,
      maxDurationMs: 65,
    };
    const seg1EventsLt = Array.from({ length: 10 }, (_, i) => mkLtEvent(i + 1));
    const seg2EventsLt = Array.from({ length: 10 }, (_, i) => mkLtEvent(i + 11));
    const seg1SlowFrames = Array.from({ length: 10 }, (_, i) => mkSlowFrame(i + 1));
    const seg2SlowFrames = Array.from({ length: 10 }, (_, i) => mkSlowFrame(i + 11));
    const seg1: ProbeTelemetrySegment = {
      errors: [],
      warnings: [],
      framePacing: { ...baseSegFp, slowFramesOver50ms: seg1SlowFrames },
      longTasks: { ...baseSegLt, gameplayEvents: seg1EventsLt },
      battleEntries: [],
      rawFrames: { gameplayFrameDeltas: [16.7, 61], bootFrameDeltas: [16.7] },
    };
    const seg2: ProbeTelemetrySegment = {
      errors: [],
      warnings: [],
      framePacing: { ...baseSegFp, slowFramesOver50ms: seg2SlowFrames },
      longTasks: { ...baseSegLt, gameplayEvents: seg2EventsLt },
      battleEntries: [],
      rawFrames: { gameplayFrameDeltas: [16.7, 71], bootFrameDeltas: [16.7] },
    };

    const singleAgg = aggregateProbeTelemetry([seg1]);
    expect(singleAgg.longTasks.gameplayEvents).toEqual(seg1EventsLt);
    expect(singleAgg.framePacing.slowFramesOver50ms).toEqual(seg1SlowFrames);

    const multiAgg = aggregateProbeTelemetry([seg1, seg2]);
    expect(multiAgg.longTasks.gameplayEvents).toHaveLength(16);
    expect(multiAgg.longTasks.gameplayEvents!.map((e) => e.step)).toEqual(
      Array.from({ length: 16 }, (_, i) => 205 + i),
    );
    expect(multiAgg.longTasks.gameplayEvents!.map((e) => e.segmentIndex)).toEqual([
      ...Array.from({ length: 6 }, () => 1),
      ...Array.from({ length: 10 }, () => 2),
    ]);
    expect(multiAgg.framePacing.slowFramesOver50ms).toHaveLength(16);
    expect(multiAgg.framePacing.slowFramesOver50ms!.map((e) => e.step)).toEqual(
      Array.from({ length: 16 }, (_, i) => 205 + i),
    );
    expect(multiAgg.framePacing.slowFramesOver50ms!.map((e) => e.segmentIndex)).toEqual([
      ...Array.from({ length: 6 }, () => 1),
      ...Array.from({ length: 10 }, () => 2),
    ]);

    // (5b) 4a1b35cd P1: summarizeRawFrames (multi-segment merge) + in-probe summarizeFrames MUST clamp medianMs > 2000 to 1Hz (NOT 0Hz)
    const stallSegFp: FramePacingSummary = {
      ...baseSegFp,
      totalFrames: 2,
      medianMs: 2500,
      effectiveHz: 1,
      maxFrameMs: 2500,
      p95Ms: 2500,
      p99Ms: 2500,
      over20ms: 2,
      over33ms: 2,
      over50ms: 2,
      droppedFramesVsMedian: 0,
      maxExcessOverMedianMs: 0,
    };
    const stallSegA: ProbeTelemetrySegment = {
      errors: [],
      warnings: [],
      framePacing: stallSegFp,
      longTasks: { ...baseSegLt, gameplayCount: 0, gameplayMaxMs: 0, gameplayTotalMs: 0, totalCount: 0, maxDurationMs: 0 },
      battleEntries: [],
      rawFrames: { gameplayFrameDeltas: [2500, 2500], bootFrameDeltas: [] },
    };
    const stallSegB: ProbeTelemetrySegment = {
      ...stallSegA,
      rawFrames: { gameplayFrameDeltas: [2500, 2500], bootFrameDeltas: [] },
    };
    const mergedStall = aggregateProbeTelemetry([stallSegA, stallSegB]);
    expect(mergedStall.framePacing.medianMs).toBe(2500);
    expect(mergedStall.framePacing.effectiveHz).toBe(1);
    const mergedStallBudgetErrs = validateRunPerfBudget(
      {
        runLabel: 'r19a-merged-2500ms-stall',
        framePacing: mergedStall.framePacing,
        longTasks: mergedStall.longTasks,
      },
      undefined,
      { requireCanonical60Hz: true },
    );
    expect(mergedStallBudgetErrs.some((e) => e.includes('canonical 60Hz run degraded to 1Hz'))).toBe(true);
    expect(mergedStallBudgetErrs.some((e) => e.includes('unmeasured frame pacing'))).toBe(false);

    // In-probe summarizeFrames() at 2500ms/frame also clamps to 1Hz
    await resetPerfBuffers(probeEnv.page);
    await markGameplayReady(probeEnv.page);
    probeEnv.tickRaf(2500);
    probeEnv.tickRaf(2500);
    const inProbeStallFp = probeEnv.getTelemetry().framePacing;
    expect(inProbeStallFp.medianMs).toBe(2500);
    expect(inProbeStallFp.effectiveHz).toBe(1);

    // (6) formatPerfAttributionLines formats concise attribution lines and returns [] when clean
    expect(formatPerfAttributionLines({}, {})).toEqual([]);
    expect(formatPerfAttributionLines({ slowFramesOver50ms: [] }, { gameplayEvents: [] })).toEqual([]);
    const formatted = formatPerfAttributionLines(
      {
        slowFramesOver50ms: [
          {
            startTimeMs: 1083.4,
            deltaMs: 66.7,
            floor: 4,
            step: 217,
            screen: 'explore',
            lastKey: 'ArrowRight',
            msSinceLastKey: 12,
            whisper: '#217 已下探至 4F',
          },
        ],
      },
      {
        gameplayEvents: [
          {
            startTimeMs: 1054,
            durationMs: 54,
            name: 'self',
            floor: 4,
            step: 217,
            screen: 'explore',
            lastKey: 'ArrowRight',
            msSinceLastKey: 4,
            whisper: '#217 已下探至 4F',
          },
          {
            startTimeMs: 2054,
            durationMs: 58,
            name: 'self',
            floor: 5,
            step: 250,
            screen: 'battle',
            battleTurn: 3,
            lastKey: 'Digit1',
            msSinceLastKey: 6,
            whisper: null,
          },
        ],
      },
    );
    expect(formatted).toEqual([
      '  longTaskAttribution: [54ms @ F4 step=217 screen=explore key=ArrowRight+4ms whisper="#217 已下探至 4F"; 58ms @ F5 step=250 screen=battle(T3) key=Digit1+6ms]',
      '  slowFrameAttribution: [66.7ms @ F4 step=217 screen=explore key=ArrowRight+12ms whisper="#217 已下探至 4F"]',
    ]);
  });

  it('R20-AuditFix Part A (d8f6bab9 #1 & #2): multi-segment severity-preserving merge with segmentIndex & mode-aware causal key attribution without in-window clamping', async () => {
    // ── Finding #1: Multi-segment reload telemetry retains severe post-reload spikes, tags 1-based segmentIndex, and sorts chronologically by (segmentIndex, startTimeMs) ──
    const baseFp: FramePacingSummary = {
      totalFrames: 100,
      medianMs: 16.7,
      effectiveHz: 60,
      maxFrameMs: 180,
      p95Ms: 18.0,
      p99Ms: 55.0,
      over20ms: 16,
      over33ms: 16,
      over50ms: 16,
      droppedFramesVsMedian: 16,
      maxExcessOverMedianMs: 163.3,
      bootFrames: 1,
      bootMaxFrameMs: 16.7,
    };
    const baseLt: LongTaskSummary = {
      supported: true,
      bootCount: 0,
      bootMaxMs: 0,
      gameplayCount: 16,
      gameplayMaxMs: 55,
      gameplayTotalMs: 880,
      totalCount: 16,
      maxDurationMs: 55,
    };
    const seg1Slow: AttributedSlowFrameEvent[] = Array.from({ length: 16 }, (_, i) => ({
      startTimeMs: 1000 + i * 100,
      deltaMs: 55,
      floor: 4,
      step: 100 + i,
      screen: 'explore',
      lastKey: 'ArrowRight',
      msSinceLastKey: 2,
      whisper: null,
    }));
    const seg1Lt: AttributedLongTaskEvent[] = Array.from({ length: 16 }, (_, i) => ({
      startTimeMs: 1000 + i * 100,
      durationMs: 55,
      name: 'self',
      floor: 4,
      step: 100 + i,
      screen: 'explore',
      lastKey: 'ArrowRight',
      msSinceLastKey: 2,
      whisper: null,
    }));
    // Post-reload segment #2: performance.now() resets near 0 (startTimeMs=250 < seg1's 1000), severe 180ms spike on F5
    const seg2Slow: AttributedSlowFrameEvent[] = [
      {
        startTimeMs: 250,
        deltaMs: 180,
        floor: 5,
        step: 250,
        screen: 'explore',
        lastKey: 'Enter',
        msSinceLastKey: -2,
        whisper: null,
      },
    ];
    const seg2Lt: AttributedLongTaskEvent[] = [
      {
        startTimeMs: 240,
        durationMs: 180,
        name: 'self',
        floor: 5,
        step: 250,
        screen: 'explore',
        lastKey: 'Enter',
        msSinceLastKey: 1,
        whisper: null,
      },
    ];
    const seg1Full: ProbeTelemetrySegment = {
      errors: [],
      warnings: [],
      framePacing: { ...baseFp, maxFrameMs: 55, slowFramesOver50ms: seg1Slow },
      longTasks: { ...baseLt, gameplayEvents: seg1Lt },
      battleEntries: [],
      rawFrames: { gameplayFrameDeltas: [16.7, 55], bootFrameDeltas: [16.7] },
    };
    const seg2Severe: ProbeTelemetrySegment = {
      errors: [],
      warnings: [],
      framePacing: { ...baseFp, over50ms: 1, maxFrameMs: 180, slowFramesOver50ms: seg2Slow },
      longTasks: {
        ...baseLt,
        gameplayCount: 1,
        gameplayMaxMs: 180,
        gameplayTotalMs: 180,
        totalCount: 1,
        maxDurationMs: 180,
        gameplayEvents: seg2Lt,
      },
      battleEntries: [],
      rawFrames: { gameplayFrameDeltas: [16.7, 180], bootFrameDeltas: [16.7] },
    };

    // Single-segment fast path MUST NOT add segmentIndex
    const singleSegOnly = aggregateProbeTelemetry([seg1Full]);
    expect(singleSegOnly.framePacing.slowFramesOver50ms).toHaveLength(16);
    expect(singleSegOnly.framePacing.slowFramesOver50ms!.every((e) => e.segmentIndex === undefined)).toBe(true);
    expect(singleSegOnly.longTasks.gameplayEvents).toHaveLength(16);
    expect(singleSegOnly.longTasks.gameplayEvents!.every((e) => e.segmentIndex === undefined)).toBe(true);

    // Multi-segment merge: seg1 (16 x 55ms) + seg2 (1 x 180ms F5) retains the 180ms seg2 spike in BOTH arrays and sorts chronologically
    const mergedSevere = aggregateProbeTelemetry([seg1Full, seg2Severe]);
    expect(mergedSevere.framePacing.slowFramesOver50ms).toHaveLength(16);
    expect(mergedSevere.longTasks.gameplayEvents).toHaveLength(16);

    const lastSlow = mergedSevere.framePacing.slowFramesOver50ms![15]!;
    expect(lastSlow).toMatchObject({
      segmentIndex: 2,
      startTimeMs: 250,
      deltaMs: 180,
      floor: 5,
      step: 250,
      lastKey: 'Enter',
      msSinceLastKey: -2,
    });
    expect(
      mergedSevere.framePacing.slowFramesOver50ms!.slice(0, 15).map((e) => e.segmentIndex),
    ).toEqual(Array.from({ length: 15 }, () => 1));
    expect(
      mergedSevere.framePacing.slowFramesOver50ms!.slice(0, 15).map((e) => e.startTimeMs),
    ).toEqual(Array.from({ length: 15 }, (_, i) => 1000 + i * 100));

    const lastLt = mergedSevere.longTasks.gameplayEvents![15]!;
    expect(lastLt).toMatchObject({
      segmentIndex: 2,
      startTimeMs: 240,
      durationMs: 180,
      floor: 5,
      step: 250,
      lastKey: 'Enter',
      msSinceLastKey: 1,
    });
    expect(
      mergedSevere.longTasks.gameplayEvents!.slice(0, 15).map((e) => e.segmentIndex),
    ).toEqual(Array.from({ length: 15 }, () => 1));
    expect(
      mergedSevere.longTasks.gameplayEvents!.slice(0, 15).map((e) => e.startTimeMs),
    ).toEqual(Array.from({ length: 15 }, (_, i) => 1000 + i * 100));

    // Per-segment peak guarantee: even if seg1 has 16 x 90ms and seg2 has only 1 x 55ms, seg2's peak is still retained
    const seg1Heavy: ProbeTelemetrySegment = {
      ...seg1Full,
      framePacing: {
        ...baseFp,
        slowFramesOver50ms: seg1Slow.map((e) => ({ ...e, deltaMs: 90 })),
      },
      longTasks: {
        ...baseLt,
        gameplayEvents: seg1Lt.map((e) => ({ ...e, durationMs: 90 })),
      },
    };
    const seg2Mild: ProbeTelemetrySegment = {
      ...seg2Severe,
      framePacing: {
        ...baseFp,
        over50ms: 1,
        slowFramesOver50ms: [{ ...seg2Slow[0]!, deltaMs: 55 }],
      },
      longTasks: {
        ...baseLt,
        gameplayCount: 1,
        gameplayEvents: [{ ...seg2Lt[0]!, durationMs: 55 }],
      },
    };
    const mergedGuaranteed = aggregateProbeTelemetry([seg1Heavy, seg2Mild]);
    expect(mergedGuaranteed.framePacing.slowFramesOver50ms).toHaveLength(16);
    expect(mergedGuaranteed.framePacing.slowFramesOver50ms![15]).toMatchObject({
      segmentIndex: 2,
      deltaMs: 55,
      floor: 5,
    });
    expect(mergedGuaranteed.longTasks.gameplayEvents).toHaveLength(16);
    expect(mergedGuaranteed.longTasks.gameplayEvents![15]).toMatchObject({
      segmentIndex: 2,
      durationMs: 55,
      floor: 5,
    });

    // Total <= cap across segments keeps all tagged with 1-based segmentIndex in chronological order
    const seg1Small: ProbeTelemetrySegment = {
      ...seg1Full,
      framePacing: { ...baseFp, slowFramesOver50ms: seg1Slow.slice(0, 2) },
      longTasks: { ...baseLt, gameplayEvents: seg1Lt.slice(0, 2) },
    };
    const mergedSmall = aggregateProbeTelemetry([seg1Small, seg2Severe]);
    expect(mergedSmall.framePacing.slowFramesOver50ms!.map((e) => [e.segmentIndex, e.startTimeMs])).toEqual([
      [1, 1000],
      [1, 1100],
      [2, 250],
    ]);
    expect(mergedSmall.longTasks.gameplayEvents!.map((e) => [e.segmentIndex, e.startTimeMs])).toEqual([
      [1, 1000],
      [1, 1100],
      [2, 240],
    ]);

    // >16 non-empty segments (18 segments) retains top-16 most severe segment peaks sorted by (segmentIndex, startTimeMs)
    const eighteenSegs: ProbeTelemetrySegment[] = Array.from({ length: 18 }, (_, idx) => {
      // Segments 3 and 12 (1-based) have mildest spikes (51ms, 52ms) and must be dropped when keeping top-16
      const severity = idx === 2 ? 51 : idx === 11 ? 52 : 60 + idx;
      return {
        errors: [],
        warnings: [],
        framePacing: {
          ...baseFp,
          over50ms: 1,
          slowFramesOver50ms: [
            {
              startTimeMs: 500 - idx * 10,
              deltaMs: severity,
              floor: 1 + (idx % 5),
              step: 10 + idx,
              screen: 'explore',
              lastKey: 'Enter',
              msSinceLastKey: 0,
              whisper: null,
              battleTurn: null,
            },
          ],
        },
        longTasks: {
          ...baseLt,
          gameplayCount: 1,
          gameplayEvents: [
            {
              startTimeMs: 400 - idx * 10,
              durationMs: severity,
              name: 'self',
              floor: 1 + (idx % 5),
              step: 10 + idx,
              screen: 'explore',
              lastKey: 'Enter',
              msSinceLastKey: 0,
              whisper: null,
              battleTurn: null,
            },
          ],
        },
        battleEntries: [],
        rawFrames: { gameplayFrameDeltas: [16.7], bootFrameDeltas: [] },
      };
    });
    const merged18 = aggregateProbeTelemetry(eighteenSegs);
    const expectedSegIndices18 = Array.from({ length: 18 }, (_, i) => i + 1).filter(
      (s) => s !== 3 && s !== 12,
    );
    expect(merged18.framePacing.slowFramesOver50ms).toHaveLength(16);
    expect(merged18.framePacing.slowFramesOver50ms!.map((e) => e.segmentIndex)).toEqual(
      expectedSegIndices18,
    );
    expect(merged18.longTasks.gameplayEvents).toHaveLength(16);
    expect(merged18.longTasks.gameplayEvents!.map((e) => e.segmentIndex)).toEqual(
      expectedSegIndices18,
    );

    // formatPerfAttributionLines: S{n}/ prefix when segmentIndex is set, unchanged single-segment format, and @+Xms for negative msSinceLastKey
    expect(
      formatPerfAttributionLines(
        { slowFramesOver50ms: [lastSlow] },
        { gameplayEvents: [lastLt] },
      ),
    ).toEqual([
      '  longTaskAttribution: [180ms @ S2/F5 step=250 screen=explore key=Enter+1ms]',
      '  slowFrameAttribution: [180ms @ S2/F5 step=250 screen=explore key=Enter@+2ms]',
    ]);

    // ── Finding #2: Mode-aware readZeroReflowAttribution prevents buffered in-window keys from clobbering causal keys ──
    const floorEl = { hidden: false, textContent: '第 4/5 层', closest: () => null };
    const stepPill = {
      hidden: false,
      closest: () => null,
      querySelector: (sel: string) => {
        if (sel === 'span') return { textContent: '步数' };
        if (sel === 'strong') return { textContent: '217' };
        return null;
      },
    };
    probeEnv = installControlledProbeEnv({
      querySelector: (sel: string) => (sel === '.nc-floor-badge' ? floorEl : null),
      querySelectorAll: (sel: string) => (sel === '.nc-topbar-left .nc-meta-pill' ? [stepPill] : []),
    });

    await markGameplayReady(probeEnv.page);
    probeEnv.tickRaf(0); // anchor prevRafTs = 1000
    expect(probeEnv.getNow()).toBe(1000);

    // Causal Enter @ 1002, buffered ArrowRight @ 1065, LongTask [1003, 1073], slow frame [1000, 1075]
    probeEnv.advanceNow(2); // now = 1002
    probeEnv.dispatchKeydown({ code: 'Enter', key: 'Enter' });
    probeEnv.advanceNow(63); // now = 1065
    probeEnv.dispatchKeydown({ code: 'ArrowRight', key: 'ArrowRight' });
    probeEnv.advanceNow(8); // now = 1073
    probeEnv.emitLongTask(1003, 70, 'self');
    probeEnv.tickRaf(2); // now = 1075 -> slow frame [1000, 1075] (deltaMs = 75)

    const causalTel = probeEnv.getTelemetry();
    expect(causalTel.longTasks.gameplayEvents).toHaveLength(1);
    expect(causalTel.longTasks.gameplayEvents![0]).toMatchObject({
      startTimeMs: 1003,
      durationMs: 70,
      lastKey: 'Enter',
      msSinceLastKey: 1,
    });
    expect(causalTel.framePacing.slowFramesOver50ms).toHaveLength(1);
    expect(causalTel.framePacing.slowFramesOver50ms![0]).toMatchObject({
      startTimeMs: 1000,
      deltaMs: 75,
      lastKey: 'Enter',
      msSinceLastKey: -2,
    });
    expect(formatPerfAttributionLines(causalTel.framePacing, causalTel.longTasks)).toEqual([
      '  longTaskAttribution: [70ms @ F4 step=217 screen=explore key=Enter+1ms]',
      '  slowFrameAttribution: [75ms @ F4 step=217 screen=explore key=Enter@+2ms]',
    ]);

    // Edge cases:
    // (a) LongTask with stale pre-start key (>500ms) + two in-window keys picks earliest in-window key with negative offset
    await resetPerfBuffers(probeEnv.page);
    await markGameplayReady(probeEnv.page);
    probeEnv.tickRaf(0); // anchor at 1075
    probeEnv.dispatchKeydown({ code: 'KeyW', key: 'w' }); // stale key @ 1075
    probeEnv.advanceNow(600); // now = 1675 (600ms > 500ms after KeyW)
    probeEnv.dispatchKeydown({ code: 'KeyE', key: 'e' }); // earliest in-window key @ 1675
    probeEnv.advanceNow(30); // now = 1705
    probeEnv.dispatchKeydown({ code: 'KeyQ', key: 'q' }); // later buffered key @ 1705
    probeEnv.emitLongTask(1670, 70, 'self'); // [1670, 1740]: preKey KeyW is 595ms old (>500ms), earliest in-window is KeyE@1675 -> -5ms

    // (b) LongTask with stale pre-start key (>500ms) and NO in-window key falls back to pre-start key
    probeEnv.advanceNow(700); // now = 2405
    probeEnv.emitLongTask(2340, 60, 'self'); // [2340, 2400]: KeyQ@1705 is 635ms old (>500ms), no in-window key -> KeyQ+635ms

    const ltEdgeTel = probeEnv.getTelemetry();
    expect(ltEdgeTel.longTasks.gameplayEvents).toHaveLength(2);
    expect(ltEdgeTel.longTasks.gameplayEvents![0]).toMatchObject({
      startTimeMs: 1670,
      durationMs: 70,
      lastKey: 'KeyE',
      msSinceLastKey: -5,
    });
    expect(ltEdgeTel.longTasks.gameplayEvents![1]).toMatchObject({
      startTimeMs: 2340,
      durationMs: 60,
      lastKey: 'KeyQ',
      msSinceLastKey: 635,
    });

    // (c) Slow frame with NO in-window key falls back to latest key strictly before prevRafTs (> 0ms)
    await resetPerfBuffers(probeEnv.page);
    await markGameplayReady(probeEnv.page);
    probeEnv.dispatchKeydown({ code: 'Space', key: ' ' }); // key @ 2405
    probeEnv.advanceNow(15); // now = 2420
    probeEnv.tickRaf(0); // anchor prevRafTs = 2420
    probeEnv.tickRaf(60); // slow frame [2420, 2480], no in-window key -> Space+15ms
    const sfFallbackTel = probeEnv.getTelemetry();
    expect(sfFallbackTel.framePacing.slowFramesOver50ms).toHaveLength(1);
    expect(sfFallbackTel.framePacing.slowFramesOver50ms![0]).toMatchObject({
      startTimeMs: 2420,
      deltaMs: 60,
      lastKey: 'Space',
      msSinceLastKey: 15,
    });

    // (c2) Real Chromium sync keydown LongTask (Red-Team 731eac19 P1):
    // Previous step ArrowRight @ 3000ms (<= 500ms prior), causal Enter dispatched at WillProcessTask + 0.2ms (3100.2ms)
    // for LongTask [3100.0, 3155.0], plus sub-0.005ms negative offset normalizing `-0` to `+0`.
    await resetPerfBuffers(probeEnv.page);
    await markGameplayReady(probeEnv.page);
    probeEnv.advanceNow(3000 - probeEnv.getNow());
    probeEnv.dispatchKeydown({ code: 'ArrowRight', key: 'ArrowRight' }); // prior step @ 3000.0
    probeEnv.advanceNow(100.2); // now = 3100.2 (0.2ms after LongTask WillProcessTask start 3100.0)
    probeEnv.dispatchKeydown({ code: 'Enter', key: 'Enter' });
    probeEnv.emitLongTask(3100, 55, 'self');
    // Sub-0.005ms negative delta (-0.001ms) must normalize `-0` to `+0`
    probeEnv.advanceNow(299.801); // now = 3400.001 (0.001ms after LongTask start 3400.0)
    probeEnv.dispatchKeydown({ code: 'KeyJ', key: 'j' });
    probeEnv.emitLongTask(3400, 52, 'self');
    const syncKeydownTel = probeEnv.getTelemetry();
    expect(syncKeydownTel.longTasks.gameplayEvents).toHaveLength(2);
    expect(syncKeydownTel.longTasks.gameplayEvents![0]).toMatchObject({
      startTimeMs: 3100,
      durationMs: 55,
      lastKey: 'Enter',
      msSinceLastKey: -0.2,
    });
    expect(syncKeydownTel.longTasks.gameplayEvents![1]).toMatchObject({
      startTimeMs: 3400,
      durationMs: 52,
      lastKey: 'KeyJ',
      msSinceLastKey: 0,
    });
    expect(Object.is(syncKeydownTel.longTasks.gameplayEvents![1]!.msSinceLastKey, 0)).toBe(true);
    expect(
      formatPerfAttributionLines({}, { gameplayEvents: [syncKeydownTel.longTasks.gameplayEvents![0]!] }),
    ).toEqual(['  longTaskAttribution: [55ms @ F4 step=217 screen=explore key=Enter@+0.2ms]']);

    // (d) Core [R95-1][P2] + [R95-2][P2] + Red-Team 731eac19 P2:
    // sub-0.5Hz effectiveHz / measuredHz clamps to 1Hz (not 0Hz) & medianMs=Infinity returns 0Hz (not 1Hz)
    expect(resolveEffectiveMeasuredHz({ medianMs: undefined, effectiveHz: 0.4 })).toBe(1);
    expect(resolveEffectiveMeasuredHz({ medianMs: 16.7, effectiveHz: 0.4 })).toBe(1);
    expect(isLowHzFramePacing({ medianMs: undefined, effectiveHz: 0.4 })).toBe(true);
    const lowHzEnv = attachMeasuredHzToEnvironment(
      {
        gitSha: 'deadbeef',
        chromeVersion: '130.0',
        gpuDisabled: true,
        rendererMode: 'software-60hz',
        viewport: '1280x720',
        devicePixelRatio: 1,
      },
      0.4,
    );
    expect(lowHzEnv.measuredHz).toBe(1);
    expect(lowHzEnv.lowHzWarning).toContain('measured 1Hz < 50Hz');
    const infSegA: ProbeTelemetrySegment = {
      errors: [],
      warnings: [],
      framePacing: {
        totalFrames: 2,
        medianMs: Number.POSITIVE_INFINITY,
        effectiveHz: 0,
        maxFrameMs: Number.POSITIVE_INFINITY,
        p95Ms: Number.POSITIVE_INFINITY,
        p99Ms: Number.POSITIVE_INFINITY,
        over20ms: 2,
        over33ms: 2,
        over50ms: 2,
        droppedFramesVsMedian: 0,
        maxExcessOverMedianMs: 0,
        bootFrames: 0,
        bootMaxFrameMs: 0,
      },
      longTasks: {
        supported: true,
        bootCount: 0,
        bootMaxMs: 0,
        gameplayCount: 0,
        gameplayMaxMs: 0,
        gameplayTotalMs: 0,
        totalCount: 0,
        maxDurationMs: 0,
      },
      battleEntries: [],
      rawFrames: {
        gameplayFrameDeltas: [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY],
        bootFrameDeltas: [],
      },
    };
    const mergedInf = aggregateProbeTelemetry([infSegA, infSegA]);
    expect(mergedInf.framePacing.effectiveHz).toBe(0);
  });

  it('R21-AuditFix (#21): single-segment top-16 spike retention, Run 2 post-embark perf pause + wall alignment, multi-seed & macro-mean validateBattleEntries, and sparse battle.enemies guard', async () => {
    // ── (1) Finding #2 [P1]: Single-segment 16-event cap preserves late severe spikes without hot-path DOM overhead ──
    let domQueryCount = 0;
    const floorEl = { hidden: false, textContent: '第 4/5 层', closest: () => null };
    const stepPill = {
      hidden: false,
      closest: () => null,
      querySelector: (sel: string) => {
        if (sel === 'span') return { textContent: '步数' };
        if (sel === 'strong') return { textContent: '300' };
        return null;
      },
    };
    probeEnv = installControlledProbeEnv({
      querySelector: (sel: string) => {
        domQueryCount += 1;
        return sel === '.nc-floor-badge' ? floorEl : null;
      },
      querySelectorAll: (sel: string) => {
        domQueryCount += 1;
        return sel === '.nc-topbar-left .nc-meta-pill' ? [stepPill] : [];
      },
    });

    await markGameplayReady(probeEnv.page);
    probeEnv.tickRaf(0); // anchor prevRafTs = 1000
    const expectedSlowStarts16: number[] = [];
    for (let i = 0; i < 16; i += 1) {
      expectedSlowStarts16.push(probeEnv.getNow());
      probeEnv.tickRaf(51);
    }
    const queriesAfter16 = domQueryCount;
    expect(queriesAfter16).toBeGreaterThan(0);

    // 17th (51ms == min 51ms) & 18th (50.5ms < min 51ms): MUST skip with ZERO extra DOM queries!
    probeEnv.tickRaf(51);
    probeEnv.tickRaf(50.5);
    expect(domQueryCount).toBe(queriesAfter16);
    const afterLightFrames = probeEnv.getTelemetry();
    expect(afterLightFrames.framePacing.over50ms).toBe(18);
    expect(afterLightFrames.framePacing.slowFramesOver50ms).toHaveLength(16);
    expect(afterLightFrames.framePacing.slowFramesOver50ms!.every((e) => e.deltaMs === 51)).toBe(true);

    // 19th (250ms) & 20th (120ms): MUST read zero-reflow attribution, evict 2 lightest 51ms frames, and stay chronological!
    const severe250Start = probeEnv.getNow();
    probeEnv.dispatchKeydown({ code: 'Enter', key: 'Enter' });
    probeEnv.tickRaf(250);
    const severe120Start = probeEnv.getNow();
    probeEnv.dispatchKeydown({ code: 'KeyJ', key: 'j' });
    probeEnv.tickRaf(120);
    expect(domQueryCount).toBeGreaterThan(queriesAfter16);

    const severeSlowTel = probeEnv.getTelemetry();
    expect(severeSlowTel.framePacing.over50ms).toBe(20);
    expect(severeSlowTel.framePacing.slowFramesOver50ms).toHaveLength(16);
    expect(
      severeSlowTel.framePacing.slowFramesOver50ms!.slice(0, 14).map((e) => e.startTimeMs),
    ).toEqual(expectedSlowStarts16.slice(0, 14));
    expect(severeSlowTel.framePacing.slowFramesOver50ms![14]).toMatchObject({
      startTimeMs: severe250Start,
      deltaMs: 250,
      lastKey: 'Enter',
    });
    expect(severeSlowTel.framePacing.slowFramesOver50ms![15]).toMatchObject({
      startTimeMs: severe120Start,
      deltaMs: 120,
      lastKey: 'KeyJ',
    });
    for (let i = 1; i < severeSlowTel.framePacing.slowFramesOver50ms!.length; i += 1) {
      expect(severeSlowTel.framePacing.slowFramesOver50ms![i]!.startTimeMs).toBeGreaterThanOrEqual(
        severeSlowTel.framePacing.slowFramesOver50ms![i - 1]!.startTimeMs,
      );
    }

    // In-probe summarizeLongTasks: 16 x 51ms + 17th 250ms + 18th 130ms + paused 400ms (must be filtered)
    await resetPerfBuffers(probeEnv.page);
    await markGameplayReady(probeEnv.page);
    probeEnv.tickRaf(0);
    const ltBase = probeEnv.getNow() + 100;
    for (let i = 0; i < 16; i += 1) {
      probeEnv.advanceNow(100);
      probeEnv.emitLongTask(ltBase + i * 100, 51, 'self');
    }
    const lt250Start = ltBase + 16 * 100;
    probeEnv.advanceNow(lt250Start - probeEnv.getNow() - 2);
    probeEnv.dispatchKeydown({ code: 'KeyK', key: 'k' });
    probeEnv.emitLongTask(lt250Start, 250, 'self');
    const lt130Start = lt250Start + 400;
    probeEnv.advanceNow(lt130Start - probeEnv.getNow() - 1);
    probeEnv.dispatchKeydown({ code: 'KeyL', key: 'l' });
    probeEnv.emitLongTask(lt130Start, 130, 'self');

    // Paused 400ms LongTask MUST remain excluded even though 400ms > 250ms!
    probeEnv.advanceNow(200);
    await pausePerfRecording(probeEnv.page);
    const pausedLtStart = probeEnv.getNow() + 5;
    probeEnv.advanceNow(410);
    probeEnv.emitLongTask(pausedLtStart, 400, 'self');
    const resumePausedLt = resumePerfRecordingWithStatus(probeEnv.page, 600);
    probeEnv.tickRaf(16.7);
    probeEnv.tickRaf(16.7);
    await expect(resumePausedLt).resolves.toBe(true);

    const ltTel = probeEnv.getTelemetry();
    expect(ltTel.longTasks.gameplayCount).toBe(18);
    expect(ltTel.longTasks.gameplayMaxMs).toBe(250);
    expect(ltTel.longTasks.gameplayEvents).toHaveLength(16);
    expect(ltTel.longTasks.gameplayEvents!.slice(0, 14).map((e) => e.startTimeMs)).toEqual(
      Array.from({ length: 14 }, (_, i) => ltBase + i * 100),
    );
    expect(ltTel.longTasks.gameplayEvents![14]).toMatchObject({
      startTimeMs: lt250Start,
      durationMs: 250,
      lastKey: 'KeyK',
    });
    expect(ltTel.longTasks.gameplayEvents![15]).toMatchObject({
      startTimeMs: lt130Start,
      durationMs: 130,
      lastKey: 'KeyL',
    });
    expect(ltTel.longTasks.gameplayEvents!.some((e) => e.durationMs === 400)).toBe(false);

    // Single-segment aggregateProbeTelemetry([seg17]): retains top-16 by severity, restores (startTimeMs, originalOrder), NO segmentIndex!
    const seg17Slow: AttributedSlowFrameEvent[] = [
      ...Array.from({ length: 16 }, (_, i): AttributedSlowFrameEvent => ({
        startTimeMs: 1000 + i * 100,
        deltaMs: 51,
        floor: 4,
        step: 10 + i,
        screen: 'explore',
        lastKey: 'ArrowRight',
        msSinceLastKey: 2,
        whisper: null,
      })),
      {
        startTimeMs: 2600,
        deltaMs: 250,
        floor: 5,
        step: 99,
        screen: 'battle',
        lastKey: 'Enter',
        msSinceLastKey: -1,
        whisper: null,
        battleTurn: 1,
      },
    ];
    const seg17Lt: AttributedLongTaskEvent[] = [
      ...Array.from({ length: 16 }, (_, i): AttributedLongTaskEvent => ({
        startTimeMs: 1000 + i * 100,
        durationMs: 51,
        name: 'self',
        floor: 4,
        step: 10 + i,
        screen: 'explore',
        lastKey: 'ArrowRight',
        msSinceLastKey: 2,
        whisper: null,
      })),
      {
        startTimeMs: 2600,
        durationMs: 250,
        name: 'self',
        floor: 5,
        step: 99,
        screen: 'battle',
        lastKey: 'Enter',
        msSinceLastKey: 1,
        whisper: null,
        battleTurn: 1,
      },
    ];
    const seg17: ProbeTelemetrySegment = {
      errors: [],
      warnings: [],
      framePacing: {
        totalFrames: 120,
        medianMs: 16.7,
        effectiveHz: 60,
        maxFrameMs: 250,
        p95Ms: 51,
        p99Ms: 250,
        over20ms: 17,
        over33ms: 17,
        over50ms: 17,
        droppedFramesVsMedian: 17,
        maxExcessOverMedianMs: 233.3,
        bootFrames: 1,
        bootMaxFrameMs: 16.7,
        slowFramesOver50ms: seg17Slow,
      },
      longTasks: {
        supported: true,
        bootCount: 0,
        bootMaxMs: 0,
        gameplayCount: 17,
        gameplayMaxMs: 250,
        gameplayTotalMs: 16 * 51 + 250,
        totalCount: 17,
        maxDurationMs: 250,
        gameplayEvents: seg17Lt,
      },
      battleEntries: [],
      rawFrames: { gameplayFrameDeltas: [16.7, 250], bootFrameDeltas: [16.7] },
    };
    const single17Agg = aggregateProbeTelemetry([seg17]);
    expect(single17Agg.framePacing.slowFramesOver50ms).toHaveLength(16);
    expect(single17Agg.framePacing.slowFramesOver50ms!.every((e) => e.segmentIndex === undefined)).toBe(
      true,
    );
    expect(single17Agg.framePacing.slowFramesOver50ms!.slice(0, 15).map((e) => e.startTimeMs)).toEqual(
      Array.from({ length: 15 }, (_, i) => 1000 + i * 100),
    );
    expect(single17Agg.framePacing.slowFramesOver50ms![15]).toMatchObject({
      startTimeMs: 2600,
      deltaMs: 250,
      floor: 5,
    });
    expect(single17Agg.longTasks.gameplayEvents).toHaveLength(16);
    expect(single17Agg.longTasks.gameplayEvents!.every((e) => e.segmentIndex === undefined)).toBe(true);
    expect(single17Agg.longTasks.gameplayEvents!.slice(0, 15).map((e) => e.startTimeMs)).toEqual(
      Array.from({ length: 15 }, (_, i) => 1000 + i * 100),
    );
    expect(single17Agg.longTasks.gameplayEvents![15]).toMatchObject({
      startTimeMs: 2600,
      durationMs: 250,
      floor: 5,
    });

    probeEnv.restore();
    probeEnv = null;

    // ── (2) Finding #3 [P1]: playRunOnPage initialWallStartMs + initialHarnessPausedMs alignment ──
    const shadow = createShadowRun(42, 5);
    const makeExploreDom = (st: RunState): DomSnapshot => ({
      ready: true,
      floorBadgeText: `第 ${st.floor}/${st.maxFloors} 层`,
      floor: st.floor,
      maxFloors: st.maxFloors,
      stepCount: st.stats.stepsTaken,
      relicCount: st.relics.length,
      relicIds: st.relics.map((r) => r.id),
      codexPactedCount: st.codex.pactedSpeciesCount,
      minimapHidden: st.phase !== 'explore',
      playerX: st.dungeon.playerPos.x,
      playerY: st.dungeon.playerPos.y,
      motionBtnText: '动画：完整',
      motionBtnTitle: '',
      motionAttr: 'full',
      osReducedMedia: false,
      bindingBarVisible: false,
      bindingTargetName: '',
      bindingChancePct: null,
      conditionPillState: 'hidden',
      battleChasePillVisible: false,
      baseCampOpen: false,
      shrineOpen: false,
      sanctuaryOpen: false,
      vaultOpen: false,
      altarOpen: false,
      eliteTrialOpen: false,
      pactReplaceOpen: false,
      settlementOpen: false,
      settlementOutcome: null,
      partySlots: st.party.members.map((m, idx) => ({
        index: idx,
        empty: false,
        active: idx === st.party.activeIndex,
        name: CONTENT_PACK.species.find((sp) => sp.id === m.speciesId)?.name ?? m.speciesId,
        hpText: `${m.hp}/${m.maxHp}`,
        hp: m.hp,
        maxHp: m.maxHp,
      })),
    });
    const fp60Clean: FramePacingSummary = {
      totalFrames: 60,
      medianMs: 16.67,
      effectiveHz: 60,
      maxFrameMs: 16.7,
      p95Ms: 16.7,
      p99Ms: 16.7,
      over20ms: 0,
      over33ms: 0,
      over50ms: 0,
      droppedFramesVsMedian: 0,
      maxExcessOverMedianMs: 0.03,
      bootFrames: 5,
      bootMaxFrameMs: 16.7,
    };
    const ltClean: LongTaskSummary = {
      supported: true,
      bootCount: 0,
      bootMaxMs: 0,
      gameplayCount: 0,
      gameplayMaxMs: 0,
      gameplayTotalMs: 0,
      totalCount: 0,
      maxDurationMs: 0,
    };
    const wallMockPage = {
      evaluate: async <T,>(expr: string): Promise<T> => {
        if (expr.includes('readDom')) return makeExploreDom(shadow) as unknown as T;
        if (expr.includes('readUiLayoutOverflows')) return [] as unknown as T;
        if (expr.includes('getTelemetrySegment')) {
          return {
            errors: [],
            framePacing: fp60Clean,
            longTasks: ltClean,
            battleEntries: [],
            resumeTimeoutCount: 0,
            rawFrames: {
              gameplayFrameDeltas: Array.from({ length: 60 }, () => 16.67),
              bootFrameDeltas: [],
            },
          } as unknown as T;
        }
        return true as unknown as T;
      },
      pressKey: async (): Promise<void> => {},
      waitAnimationFrame: async (): Promise<void> => {},
      captureScreenshot: async (): Promise<void> => {},
      getCdpErrors: () => [],
      getCdpWarnings: () => [],
    } as unknown as CdpPage;

    vi.useFakeTimers();
    let alignedRunSummary: Awaited<ReturnType<typeof playRunOnPage>>;
    try {
      vi.setSystemTime(100_000);
      const run2GameplayStartMs = Date.now();
      // Simulate 120ms live embark + 90ms paused post-embark verification before playRunOnPage starts
      vi.advanceTimersByTime(210);
      const runPromise = playRunOnPage({
        page: wallMockPage,
        initialShadow: shadow,
        seed: 42,
        floors: 5,
        preset: 'normal',
        runLabel: 'r21-run2-aligned',
        motionVerification: {
          preset: 'normal',
          passed: true,
          motionBtnText: '动画：完整',
          motionBtnTitle: '',
          motionAttr: 'full',
          osReducedMedia: false,
          notes: [],
        },
        stopAfterFloor: null,
        targetFloor: 1,
        maxSteps: 5,
        screenshotsDir: null,
        initialWallStartMs: run2GameplayStartMs,
        initialHarnessPausedMs: 90,
      });
      await vi.advanceTimersByTimeAsync(100);
      alignedRunSummary = await runPromise;
    } finally {
      vi.useRealTimers();
    }
    expect(alignedRunSummary.wallDurationMs).toBeGreaterThanOrEqual(210);
    expect(alignedRunSummary.gameplayWallDurationMs).toBe(
      Math.max(
        0,
        alignedRunSummary.wallDurationMs -
          alignedRunSummary.screenshotPausedMs -
          (alignedRunSummary.canvasCheckPausedMs ?? 0) -
          (alignedRunSummary.layoutCheckPausedMs ?? 0) -
          alignedRunSummary.reloadPausedMs -
          90,
      ),
    );
    expect(alignedRunSummary.gameplayWallDurationMs).toBeLessThan(alignedRunSummary.wallDurationMs);

    // ── (3) Finding #4 [P1]: Multi-seed grouping prevents regression masking & per-run macro mean fixes 2:1 weighting ──
    const mkEntry60 = (
      entranceDurationMs: number,
      opts?: { readonly isBoss?: boolean; readonly battleIndex?: number; readonly expectedTotalMs?: number },
    ) => ({
      battleIndex: opts?.battleIndex ?? 1,
      segmentBattleIndex: opts?.battleIndex ?? 1,
      floor: opts?.isBoss ? 5 : 1,
      isBoss: opts?.isBoss ?? false,
      speciesId: opts?.isBoss ? 'boss_alpha' : 'corrode_moss',
      expectedTotalMs: opts?.expectedTotalMs ?? (opts?.isBoss ? 1560 : 1020),
      expectedInputUnlockMs: opts?.expectedTotalMs ?? (opts?.isBoss ? 1560 : 1020),
      hudVisibleMs: entranceDurationMs - 10,
      entranceDurationMs,
      frameCount: 30,
      medianMs: 16.7,
      effectiveHz: 60,
      maxFrameMs: 17.2,
      p95FrameMs: 17.0,
      droppedFramesVsMedian: 0,
      maxExcessOverMedianMs: 0.5,
      framesOver20ms: 0,
      framesOver33ms: 0,
      framesOver50ms: 0,
      longTasksCount: 0,
      longTasksMaxMs: 0,
    });

    // (3a) Multi-seed masking: seed=42 ui-reduced is 300ms faster, seed=101 ui-reduced is 60ms SLOWER!
    const multiSeedMaskErrs = validateBattleEntries(
      [
        {
          seed: 42,
          runLabel: 'seed42-normal-run1',
          motion: 'normal',
          framePacing: { medianMs: 16.7, effectiveHz: 60 },
          battleEntries: [mkEntry60(1020)],
        },
        {
          seed: 42,
          runLabel: 'seed42-ui-reduced-run1',
          motion: 'ui-reduced',
          framePacing: { medianMs: 16.7, effectiveHz: 60 },
          battleEntries: [mkEntry60(720, { expectedTotalMs: 840 })],
        },
        {
          seed: 101,
          runLabel: 'seed101-normal-run1',
          motion: 'normal',
          framePacing: { medianMs: 16.7, effectiveHz: 60 },
          battleEntries: [mkEntry60(1020)],
        },
        {
          seed: 101,
          runLabel: 'seed101-ui-reduced-run1',
          motion: 'ui-reduced',
          framePacing: { medianMs: 16.7, effectiveHz: 60 },
          battleEntries: [mkEntry60(1080, { expectedTotalMs: 840 })],
        },
      ],
      'both',
    );
    expect(
      multiSeedMaskErrs.some(
        (e) => e.startsWith('motion=both (seed=101):') && e.includes('ui-reduced'),
      ),
    ).toBe(true);
    expect(multiSeedMaskErrs.some((e) => e.includes('seed=42'))).toBe(false);

    // (3b) Multi-seed os-reduced drift masking + falsy finite seed=0 support
    const multiSeedOsMaskErrs = validateBattleEntries(
      [
        {
          seed: 0,
          runLabel: 'seed0-normal-run1',
          motion: 'normal',
          framePacing: { medianMs: 16.7, effectiveHz: 60 },
          battleEntries: [mkEntry60(1020)],
        },
        {
          seed: 0,
          runLabel: 'seed0-os-reduced-run1',
          motion: 'os-reduced',
          framePacing: { medianMs: 16.7, effectiveHz: 60 },
          battleEntries: [mkEntry60(820)],
        },
        {
          seed: 1,
          runLabel: 'seed1-normal-run1',
          motion: 'normal',
          framePacing: { medianMs: 16.7, effectiveHz: 60 },
          battleEntries: [mkEntry60(1020)],
        },
        {
          seed: 1,
          runLabel: 'seed1-os-reduced-run1',
          motion: 'os-reduced',
          framePacing: { medianMs: 16.7, effectiveHz: 60 },
          battleEntries: [mkEntry60(1140)],
        },
      ],
      'both',
    );
    expect(
      multiSeedOsMaskErrs.some(
        (e) => e.startsWith('motion=both (seed=0):') && e.includes('os-reduced'),
      ),
    ).toBe(true);
    expect(multiSeedOsMaskErrs.some((e) => e.includes('seed=1'))).toBe(false);

    // (3c) Single seed keeps backward-compatible 'motion=both:' prefix (without '(seed=...)')
    const singleSeedBackwardCompatErrs = validateBattleEntries(
      [
        {
          seed: 42,
          runLabel: 'seed42-normal-run1',
          motion: 'normal',
          framePacing: { medianMs: 16.7, effectiveHz: 60 },
          battleEntries: [mkEntry60(1020)],
        },
        {
          seed: 42,
          runLabel: 'seed42-ui-reduced-run1',
          motion: 'ui-reduced',
          framePacing: { medianMs: 16.7, effectiveHz: 60 },
          battleEntries: [mkEntry60(1050, { expectedTotalMs: 840 })],
        },
      ],
      'both',
    );
    expect(
      singleSeedBackwardCompatErrs.some(
        (e) => e.startsWith('motion=both:') && !e.includes('seed=42'),
      ),
    ).toBe(true);

    // (3d) --verify-determinism 2:1 weighting repro: per-run macro mean vs pooled micro mean
    // normal-run1 = [1000] (mean 1000), normal-run2 = [1300, 1300, 1300, 1300] (mean 1300)
    // Micro mean = (1000 + 5200)/5 = 1240ms; Macro mean = (1000 + 1300)/2 = 1150ms!
    // ui-reduced = [1200]: fails against macro 1150ms (micro 1240ms would falsely PASS!)
    // os-reduced = [1040]: passes against macro 1150ms (|1040-1150|=110 <= 150; micro 1240ms would falsely FAIL!)
    const determinismWeightErrs = validateBattleEntries(
      [
        {
          seed: 42,
          runLabel: 'seed42-normal-run1',
          motion: 'normal',
          framePacing: { medianMs: 16.7, effectiveHz: 60 },
          battleEntries: [mkEntry60(1000, { battleIndex: 1 })],
        },
        {
          seed: 42,
          runLabel: 'seed42-normal-run2',
          motion: 'normal',
          framePacing: { medianMs: 16.7, effectiveHz: 60 },
          battleEntries: [
            mkEntry60(1300, { battleIndex: 1 }),
            mkEntry60(1300, { battleIndex: 2 }),
            mkEntry60(1300, { battleIndex: 3 }),
            mkEntry60(1300, { battleIndex: 4 }),
          ],
        },
        {
          seed: 42,
          runLabel: 'seed42-ui-reduced-run1',
          motion: 'ui-reduced',
          framePacing: { medianMs: 16.7, effectiveHz: 60 },
          battleEntries: [mkEntry60(1200, { expectedTotalMs: 840 })],
        },
        {
          seed: 42,
          runLabel: 'seed42-os-reduced-run1',
          motion: 'os-reduced',
          framePacing: { medianMs: 16.7, effectiveHz: 60 },
          battleEntries: [mkEntry60(1040)],
        },
      ],
      'both',
    );
    expect(
      determinismWeightErrs.some(
        (e) => e.includes('ui-reduced') && e.includes('(1200ms)') && e.includes('(1150ms)'),
      ),
    ).toBe(true);
    expect(determinismWeightErrs.some((e) => e.includes('os-reduced'))).toBe(false);

    // (3e) Runs with 0 comparable entries in a pool are NOT counted in that pool's macro mean
    const partialPoolErrs = validateBattleEntries(
      [
        {
          seed: 42,
          runLabel: 'seed42-normal-run1',
          motion: 'normal',
          framePacing: { medianMs: 16.7, effectiveHz: 60 },
          battleEntries: [
            mkEntry60(1000, { battleIndex: 1 }),
            mkEntry60(1000, { battleIndex: 2 }),
            mkEntry60(1500, { battleIndex: 3, isBoss: true }),
          ],
        },
        {
          seed: 42,
          runLabel: 'seed42-normal-run2',
          motion: 'normal',
          framePacing: { medianMs: 16.7, effectiveHz: 60 },
          battleEntries: [mkEntry60(1600, { battleIndex: 1, isBoss: true })],
        },
        {
          seed: 42,
          runLabel: 'seed42-ui-reduced-run1',
          motion: 'ui-reduced',
          framePacing: { medianMs: 16.7, effectiveHz: 60 },
          battleEntries: [
            mkEntry60(950, { battleIndex: 1, expectedTotalMs: 840 }),
            mkEntry60(1560, { battleIndex: 2, isBoss: true, expectedTotalMs: 1560 }),
          ],
        },
      ],
      'both',
    );
    // Non-boss normal macro mean = 1000 (run2 has 0 non-boss entries -> excluded), ui=950 < 1000 PASS
    // Boss normal macro mean = (1500+1600)/2 = 1550, ui=1560 >= 1550 FAIL
    expect(partialPoolErrs.some((e) => e.includes('mean normal battle entrance'))).toBe(false);
    expect(
      partialPoolErrs.some(
        (e) => e.includes('mean boss battle entrance') && e.includes('(1560ms)') && e.includes('(1550ms)'),
      ),
    ).toBe(true);

    // ── (2b) Finding #3 [P1]: runWithPerfPaused pauses before harness work, resumes in finally even on throw, and reports pausedMs ──
    const pauseEvents: string[] = [];
    const pauseMockPage = {
      evaluate: async (expr: string): Promise<unknown> => {
        if (expr.includes('pausePerfRecording')) {
          pauseEvents.push('pause');
          return 1;
        }
        if (expr.includes('resumePerfRecording')) {
          pauseEvents.push('resume');
          return true;
        }
        return undefined;
      },
    } as unknown as CdpPage;
    vi.useFakeTimers();
    try {
      vi.setSystemTime(200_000);
      const okPaused = await runWithPerfPaused(pauseMockPage, async () => {
        pauseEvents.push('work');
        vi.advanceTimersByTime(75);
        return 'verified';
      });
      expect(okPaused).toEqual({ result: 'verified', pausedMs: 75 });
      expect(pauseEvents).toEqual(['pause', 'work', 'resume']);

      pauseEvents.length = 0;
      await expect(
        runWithPerfPaused(pauseMockPage, async () => {
          pauseEvents.push('work_throw');
          throw new Error('harness_verify_boom');
        }),
      ).rejects.toThrow('harness_verify_boom');
      expect(pauseEvents).toEqual(['pause', 'work_throw', 'resume']);
    } finally {
      vi.useRealTimers();
    }

    // ── (4) Finding #5b [P1]: sparse battle.enemies null/undefined slots never throw or drop non-lead speciesId ──
    const sparseEnemies = [
      undefined,
      { speciesId: 'corrode_moss' },
      null,
      { speciesId: 'echo_eave' },
    ];
    expect(resolveLeadEnemySpeciesId(sparseEnemies)).toBe('corrode_moss');
    expect(resolveLeadEnemySpeciesId([undefined, null])).toBe('');
    expect(resolveLeadEnemySpeciesId(undefined)).toBe('');
    expect(extractEnemySpeciesIds(sparseEnemies)).toEqual(['corrode_moss', 'echo_eave']);
    expect(extractEnemySpeciesIds(null)).toEqual([]);
  });

  it('R22-AuditFix (#22): validateCampaignCrossMotionBattleEntries multi-seed prefix preservation, boot-dominated LongTask symmetry, and post-resume drain PerformanceObserver race', async () => {
    // (1) Finding #3 [P1] + 66b5a66a P2 #4: validateCampaignCrossMotionBattleEntries MUST NOT drop
    // `motion=both (seed=N):` or `motion=both (unseeded):` errors when >=2 seeds appear in a campaign group!
    const mkEntry = (entranceDurationMs: number, expectedTotalMs = 1020) => ({
      battleIndex: 1,
      segmentBattleIndex: 1,
      floor: 1,
      isBoss: false,
      speciesId: 'corrode_moss',
      expectedTotalMs,
      expectedInputUnlockMs: expectedTotalMs,
      hudVisibleMs: entranceDurationMs - 10,
      entranceDurationMs,
      frameCount: 30,
      medianMs: 16.7,
      effectiveHz: 60,
      maxFrameMs: 17.2,
      p95FrameMs: 17.0,
      droppedFramesVsMedian: 0,
      maxExcessOverMedianMs: 0.5,
      framesOver20ms: 0,
      framesOver33ms: 0,
      framesOver50ms: 0,
      longTasksCount: 0,
      longTasksMaxMs: 0,
    });
    const multiSeedCampaignErrs = validateCampaignCrossMotionBattleEntries(
      [
        {
          run1: {
            seed: 42,
            runLabel: 'c1-run1-normal',
            motion: 'normal',
            framePacing: { medianMs: 16.7, effectiveHz: 60 },
            battleEntries: [mkEntry(1020)],
          },
          run2: null,
        },
        {
          run1: {
            seed: 42,
            runLabel: 'c1-run1-ui',
            motion: 'ui-reduced',
            framePacing: { medianMs: 16.7, effectiveHz: 60 },
            battleEntries: [mkEntry(720, 840)],
          },
          run2: null,
        },
        {
          run1: {
            seed: 101,
            runLabel: 'c2-run1-normal',
            motion: 'normal',
            framePacing: { medianMs: 16.7, effectiveHz: 60 },
            battleEntries: [mkEntry(1020)],
          },
          run2: null,
        },
        {
          run1: {
            seed: 101,
            runLabel: 'c2-run1-ui',
            motion: 'ui-reduced',
            framePacing: { medianMs: 16.7, effectiveHz: 60 },
            battleEntries: [mkEntry(1080, 840)],
          },
          run2: null,
        },
      ],
      'both',
    );
    expect(
      multiSeedCampaignErrs.some(
        (e) => e.startsWith('motion=both (run1, seed=101):') && e.includes('ui-reduced'),
      ),
    ).toBe(true);

    // (2) Finding #4a + Audit a7ef3e7f #4: unified isGameplayLongTask contract between
    // PerformanceObserver and summarizeLongTasks — strictly pre-ready boot LongTask [1940, 1995]
    // stays in boot with 0 attribution DOM reads, while boundary-spanning [1990, 2045] (extending
    // past gameplayReadyTs=2000) classifies consistently as gameplay in both observer & summary!
    let attrDomReads = 0;
    probeEnv = installControlledProbeEnv({
      querySelector: (sel: string) => {
        if (sel === '.nc-floor-badge') {
          attrDomReads += 1;
          return { hidden: false, textContent: '第 1/5 层', closest: () => null };
        }
        return null;
      },
    });
    probeEnv.advanceNow(1000); // now = 2000
    await markGameplayReady(probeEnv.page); // gameplayReadyTs = 2000
    probeEnv.tickRaf(0); // prevRafTs = 2000
    attrDomReads = 0;
    // Strictly pre-ready boot LongTask [1940, 1995] (ends before gameplayReadyTs=2000): boot & 0 DOM reads
    probeEnv.emitLongTask(1940, 55, 'self');
    expect(attrDomReads).toBe(0);
    // Boundary-spanning LongTask [1990, 2045] (extends past gameplayReadyTs=2000): gameplay & attributed
    probeEnv.emitLongTask(1990, 55, 'self');
    expect(attrDomReads).toBeGreaterThan(0);
    const bootSymTel = probeEnv.getTelemetry();
    expect(bootSymTel.longTasks.bootCount).toBe(1);
    expect(bootSymTel.longTasks.gameplayCount).toBe(1);
    expect(bootSymTel.longTasks.gameplayEvents).toHaveLength(1);
    expect(bootSymTel.longTasks.gameplayEvents![0]!.startTimeMs).toBe(1990);

    // (3) Finding #4b [P1]: PerformanceObserver firing inside post-resume drain gap [resumeTs, ts1]
    // MUST see live drain cap and NOT waste attributedGameplayLongTasks DOM reads on pause-dominated LongTask!
    // Use raw resumePerfRecording() to stay strictly inside the pre-onRaf drain gap without triggering timeout recovery.
    await resetPerfBuffers(probeEnv.page);
    await markGameplayReady(probeEnv.page);
    probeEnv.tickRaf(0); // prevRafTs = 2000
    await pausePerfRecording(probeEnv.page); // pauseStart = 2000
    probeEnv.advanceNow(20); // now = 2020
    await probeEnv.page.evaluate('window.__ncPlaytestProbe.resumePerfRecording()'); // resumeTs = 2020, skipGameplayRafRemaining = 1 (before onRaf!)
    probeEnv.advanceNow(16); // now = 2036 (within 24ms drain cap, before onRaf)
    attrDomReads = 0;
    // LongTask [2000, 2050] (50ms): paused [2000, 2020] is only 20ms (40% <= 50%),
    // WITH live drain [2000, 2036] overlap is 36ms (72% > 50%) -> MUST be recognized as paused immediately (0 DOM reads)!
    probeEnv.emitLongTask(2000, 50, 'self');
    expect(attrDomReads).toBe(0);
    // Even if getTelemetry() is called inside the pre-onRaf drain gap, summarizeLongTasks agrees (0 gameplayCount)
    expect(probeEnv.getTelemetry().longTasks.gameplayCount).toBe(0);
    // Now tick onRaf at 2036 to finalize pause window [2000, 2036]
    probeEnv.tickRaf(0);
    const drainTel = probeEnv.getTelemetry();
    expect(drainTel.longTasks.gameplayCount).toBe(0);
    probeEnv.restore();
    probeEnv = null;

    // (4) Finding #1 [P1]: evaluatePlaythroughOutcomeFailures MUST fail on battleChasePillLeaks > 0!
    const cleanFp60: FramePacingSummary = {
      totalFrames: 60,
      medianMs: 16.67,
      effectiveHz: 60,
      maxFrameMs: 16.7,
      p95Ms: 16.7,
      p99Ms: 16.7,
      over20ms: 0,
      over33ms: 0,
      over50ms: 0,
      droppedFramesVsMedian: 0,
      maxExcessOverMedianMs: 0.03,
      bootFrames: 5,
      bootMaxFrameMs: 16.7,
    };
    const cleanLt: LongTaskSummary = {
      supported: true,
      bootCount: 0,
      bootMaxMs: 0,
      gameplayCount: 0,
      gameplayMaxMs: 0,
      gameplayTotalMs: 0,
      totalCount: 0,
      maxDurationMs: 0,
    };
    const cleanOutcomeRun = {
      runLabel: 'seed42-normal-run1',
      errors: [],
      desyncErrors: [],
      battleChasePillLeaks: 0,
      motionVerification: {
        preset: 'normal' as const,
        passed: true,
        motionBtnText: '动画：完整',
        motionBtnTitle: '',
        motionAttr: 'full',
        osReducedMedia: false,
        notes: [],
      },
      outcome: 'victory' as const,
      framePacing: cleanFp60,
      longTasks: cleanLt,
      resumeTimeoutCount: 0,
    };
    expect(
      evaluatePlaythroughOutcomeFailures(cleanOutcomeRun, {
        maxSteps: 1200,
        requireCanonical60Hz: true,
      }),
    ).toEqual([]);
    const leakyFailures = evaluatePlaythroughOutcomeFailures(
      { ...cleanOutcomeRun, battleChasePillLeaks: 3 },
      { maxSteps: 1200, requireCanonical60Hz: true },
    );
    expect(leakyFailures).toEqual(['seed42-normal-run1: 3 battle chase-pill leak(s)']);

    // (5) Finding #2 [P1]: settleRun2EmbarkAndVerify runs 2 rAFs + settleMs STRICTLY BEFORE pausePerfRecording
    // (preserving QA-R9-07 anti-blackout invariant) and pauses ONLY around pure harness readback!
    vi.useFakeTimers();
    try {
      vi.setSystemTime(300_000);
      const order: string[] = [];
      const embarkMockPage = {
        waitAnimationFrame: async (): Promise<void> => {
          order.push('raf');
          vi.advanceTimersByTime(17);
        },
        evaluate: async (expr: string): Promise<unknown> => {
          if (expr.includes('pausePerfRecording')) {
            order.push('pause');
            return 1;
          }
          if (expr.includes('resumePerfRecording')) {
            order.push('resume');
            return true;
          }
          return undefined;
        },
      } as unknown as CdpPage;

      const settledPromise = settleRun2EmbarkAndVerify(
        embarkMockPage,
        true,
        async () => {
          order.push('verify');
          vi.advanceTimersByTime(12);
          return 'ok';
        },
        60,
      );
      await vi.advanceTimersByTimeAsync(59);
      // 2 rAFs ran, 59ms of 60ms settle elapsed -> pausePerfRecording MUST NOT have fired yet!
      expect(order).toEqual(['raf', 'raf']);
      await vi.advanceTimersByTimeAsync(1);
      const settledRes = await settledPromise;
      expect(settledRes).toEqual({ result: 'ok', pausedMs: 12 });
      expect(order).toEqual(['raf', 'raf', 'pause', 'verify', 'resume']);

      // When embarkReady === false, skip unpaused rAF/settle and still pause+resume around verifyFn
      order.length = 0;
      const notReadyRes = await settleRun2EmbarkAndVerify(
        embarkMockPage,
        false,
        async () => {
          order.push('verify_not_ready');
          vi.advanceTimersByTime(5);
          return 'failed_embark';
        },
        60,
      );
      expect(notReadyRes).toEqual({ result: 'failed_embark', pausedMs: 5 });
      expect(order).toEqual(['pause', 'verify_not_ready', 'resume']);
    } finally {
      vi.useRealTimers();
    }

    // (6) Finding #3 [P1] extra: single-seed keeps `motion=both (run2):` & mixed screenshotsEnabled fails!
    const singleSeedRun2Errs = validateCampaignCrossMotionBattleEntries(
      [
        {
          run1: null,
          run2: {
            seed: 42,
            runLabel: 'c1-run2-normal',
            motion: 'normal',
            screenshotsEnabled: false,
            framePacing: { medianMs: 16.7, effectiveHz: 60 },
            battleEntries: [mkEntry(1020)],
          },
        },
        {
          run1: null,
          run2: {
            seed: 42,
            runLabel: 'c1-run2-ui',
            motion: 'ui-reduced',
            screenshotsEnabled: true,
            framePacing: { medianMs: 16.7, effectiveHz: 60 },
            battleEntries: [mkEntry(1080, 840)],
          },
        },
      ],
      'both',
    );
    expect(
      singleSeedRun2Errs.some(
        (e) => e.startsWith('motion=both (run2):') && e.includes('mixed screenshotsEnabled'),
      ),
    ).toBe(true);
    expect(
      singleSeedRun2Errs.some(
        (e) => e.startsWith('motion=both (run2):') && e.includes('ui-reduced'),
      ),
    ).toBe(true);
  });

  it('R23-AuditFix + R26-AuditFix (#23): retired concurrent-shrine click workaround after eaf0eb8c z-index/keyboard fix, zero-FSL dispatchDirectDomClick, endBattleEntry & pausePerfRecording live-drain parity, and symmetrical settlePreGameplayReady/configureMotionPreset', async () => {
    // (1) R27 DeepAudit #2 [P2]: Now that @mon-core a05ef0bb + eaf0eb8c fixed all layers of
    // [QA-Scene-ExploreModalKeyOrder] (choose_reward drains first in sim, ExploreScene suppresses lower
    // modals & routes shrine keys first, .nc-shrine-backdrop z-index: 57 > 56), verify styles.css keeps
    // `.nc-shrine-backdrop` strictly above all 4 lower explore modals AND playthrough.ts exercises real
    // keyboard dispatch without the retired concurrent-shrine direct-click bypass!
    const stylesSrc = fs.readFileSync(path.resolve(REPO_ROOT, 'src/ui/styles.css'), 'utf8');
    const extractAllZIndices = (selector: string): readonly number[] => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`${escaped}\\s*\\{[^}]*?z-index:\\s*(\\d+)`, 'gs');
      const values: number[] = [];
      for (const m of stylesSrc.matchAll(re)) {
        values.push(Number(m[1]));
      }
      expect(values.length, `Expected at least one z-index rule for ${selector}`).toBeGreaterThan(0);
      return values;
    };
    const shrineMinZ = Math.min(...extractAllZIndices('.nc-shrine-backdrop'));
    expect(shrineMinZ).toBeGreaterThan(56);
    for (const lowerSel of [
      '.nc-vault-backdrop',
      '.nc-sanctuary-backdrop',
      '.nc-altar-backdrop',
      '.nc-elite-trial-backdrop',
    ]) {
      const lowerMaxZ = Math.max(...extractAllZIndices(lowerSel));
      expect(shrineMinZ).toBeGreaterThan(lowerMaxZ);
    }
    const playthroughSrc = fs.readFileSync(
      path.resolve(REPO_ROOT, 'tools/playtest/playthrough.ts'),
      'utf8',
    );
    expect(playthroughSrc).not.toContain('resolveConcurrentShrineClickSelector');
    expect(playthroughSrc).not.toContain('hasConcurrentNonRewardExploreOffer');

    // Direct DOM click (still used by campaign.ts for zero-FSL `.nc-save-pill` clicks) executes
    // el.click() + blurs activeElement WITHOUT calling getBoundingClientRect/scrollIntoView,
    // and rejects disabled or [hidden]-ancestor buttons!
    {
      class StubHtmlEl {
        public hidden = false;
        public disabled = false;
        public hiddenAncestor = false;
        public clickedCount = 0;
        public blurredCount = 0;
        public layoutReads = 0;
        public closest(sel: string): StubHtmlEl | null {
          return sel === '[hidden]' && this.hiddenAncestor ? this : null;
        }
        public click(): void {
          this.clickedCount += 1;
        }
        public blur(): void {
          this.blurredCount += 1;
        }
        public getBoundingClientRect(): never {
          this.layoutReads += 1;
          throw new Error('getBoundingClientRect must NOT be called by dispatchDirectDomClick');
        }
        public scrollIntoView(): never {
          this.layoutReads += 1;
          throw new Error('scrollIntoView must NOT be called by dispatchDirectDomClick');
        }
      }
      const visibleBtn = new StubHtmlEl();
      const disabledBtn = new StubHtmlEl();
      disabledBtn.disabled = true;
      const hiddenBtn = new StubHtmlEl();
      hiddenBtn.hiddenAncestor = true;
      const g = globalThis as Record<string, unknown>;
      const prevDoc = g.document;
      const prevHtmlEl = g.HTMLElement;
      g.HTMLElement = StubHtmlEl;
      g.document = {
        activeElement: visibleBtn,
        querySelector: (sel: string) => {
          if (sel === '.nc-shrine-backdrop .nc-shrine-card[data-option-index="0"]') return visibleBtn;
          if (sel === '.disabled-btn') return disabledBtn;
          if (sel === '.hidden-btn') return hiddenBtn;
          return null;
        },
      };
      try {
        const evalPage: Pick<CdpPage, 'evaluate'> = {
          evaluate: async <T>(expr: string): Promise<T> => new Function(`return (${expr});`)() as T,
        };
        await expect(
          dispatchDirectDomClick(
            evalPage,
            '.nc-shrine-backdrop .nc-shrine-card[data-option-index="0"]',
          ),
        ).resolves.toBe(true);
        expect(visibleBtn.clickedCount).toBe(1);
        expect(visibleBtn.blurredCount).toBe(1);
        expect(visibleBtn.layoutReads).toBe(0);
        await expect(dispatchDirectDomClick(evalPage, '.disabled-btn')).resolves.toBe(false);
        expect(disabledBtn.clickedCount).toBe(0);
        await expect(dispatchDirectDomClick(evalPage, '.hidden-btn')).resolves.toBe(false);
        expect(hiddenBtn.clickedCount).toBe(0);
        await expect(dispatchDirectDomClick(evalPage, '.missing-btn')).resolves.toBe(false);
      } finally {
        if (prevDoc === undefined) delete g.document;
        else g.document = prevDoc;
        if (prevHtmlEl === undefined) delete g.HTMLElement;
        else g.HTMLElement = prevHtmlEl;
      }
    }

    // (2) R23 #2 [P1] + R22 RedTeam P2 #1: endBattleEntry() MUST agree with summarizeLongTasks()
    // inside active pre-onRaf live drain gap AND exclude strictly pre-ready boot LongTasks touching windowStartTs!
    probeEnv = installControlledProbeEnv();
    probeEnv.advanceNow(1000); // now = 2000
    await markGameplayReady(probeEnv.page); // gameplayReadyTs = 2000
    probeEnv.tickRaf(0); // prevRafTs = 2000
    // Strictly pre-ready boot LongTask [1950, 2000] touching gameplayReadyTs === windowStartTs === 2000
    probeEnv.emitLongTask(1950, 50, 'self');
    await probeEnv.page.evaluate('window.__ncPlaytestProbe.beginBattleEntry()'); // startTs = 2000
    await pausePerfRecording(probeEnv.page); // pauseStart = 2000
    probeEnv.advanceNow(20); // now = 2020
    await probeEnv.page.evaluate('window.__ncPlaytestProbe.resumePerfRecording()'); // resumeTs = 2020 (before onRaf!)
    probeEnv.advanceNow(16); // now = 2036 (within 24ms live drain cap)
    // Pause-dominated LongTask [2000, 2050]: 20ms pause + 16ms live drain = 36ms/50ms (72% > 50%) -> excluded!
    probeEnv.emitLongTask(2000, 50, 'self');
    const preDrainEntry = await probeEnv.page.evaluate<{
      readonly longTasksCount: number;
      readonly longTasksMaxMs: number;
    }>('window.__ncPlaytestProbe.endBattleEntry()');
    const preDrainTel = probeEnv.getTelemetry();
    expect(preDrainTel.longTasks.bootCount).toBe(1);
    expect(preDrainTel.longTasks.gameplayCount).toBe(0);
    expect(preDrainEntry.longTasksCount).toBe(0);
    expect(preDrainEntry.longTasksMaxMs).toBe(0);

    // (4) R24 #7 [P2]: back-to-back pausePerfRecording() inside pre-onRaf drain gap closes prior window
    // using live drain cap [2000, 2036] so PerformanceObserver & summarizeLongTasks stay 100% consistent
    // (0 unattributed gameplay LongTasks!), while genuine unpaused live battle-entry LongTasks still record!
    await pausePerfRecording(probeEnv.page); // flushes [2000, 2036] and opens pause #2 at 2036
    probeEnv.advanceNow(10); // now = 2046
    await probeEnv.page.evaluate('window.__ncPlaytestProbe.resumePerfRecording()');
    probeEnv.tickRaf(0); // finalizes pause #2 at 2046
    expect(probeEnv.getTelemetry().longTasks.gameplayCount).toBe(0);

    await probeEnv.page.evaluate('window.__ncPlaytestProbe.beginBattleEntry()'); // startTs = 2046
    probeEnv.advanceNow(4); // now = 2050
    probeEnv.emitLongTask(2050, 55, 'self'); // [2050, 2105] inside [2046, 2110]
    probeEnv.advanceNow(60); // now = 2110
    const liveEntry = await probeEnv.page.evaluate<{
      readonly longTasksCount: number;
      readonly longTasksMaxMs: number;
    }>('window.__ncPlaytestProbe.endBattleEntry()');
    expect(liveEntry.longTasksCount).toBe(1);
    expect(liveEntry.longTasksMaxMs).toBe(55);
    probeEnv.restore();
    probeEnv = null;

    // (3) R23 #3 [P1] + R23 RedTeam P2-2: settlePreGameplayReady runs 1 rAF + settleMs symmetrically,
    // and configureMotionPreset runs 1 symmetrical rAF even when ui-reduced is already active!
    vi.useFakeTimers();
    try {
      const seq: string[] = [];
      const mockPage = {
        waitAnimationFrame: async (): Promise<void> => {
          seq.push('raf');
        },
      };
      const p = settlePreGameplayReady(mockPage, 60);
      await vi.advanceTimersByTimeAsync(59);
      expect(seq).toEqual(['raf']);
      let resolved = false;
      void p.then(() => {
        resolved = true;
      });
      await Promise.resolve();
      expect(resolved).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await p;
      expect(resolved).toBe(true);

      seq.length = 0;
      await settlePreGameplayReady(mockPage, 0);
      expect(seq).toEqual(['raf']);

      // configureMotionPreset symmetry when ui-reduced is already persisted in localStorage
      let alreadyReducedRafs = 0;
      const alreadyReducedPage = {
        waitAnimationFrame: async (): Promise<void> => {
          alreadyReducedRafs += 1;
        },
        clickSelector: async (): Promise<boolean> => {
          throw new Error('clickSelector must not run when ui-reduced is already active');
        },
        evaluate: async <T>(): Promise<T> =>
          ({
            motionBtnText: '动画：精简',
            motionBtnTitle: '减少动画已开启',
            motionAttr: 'reduced',
            osReducedMedia: false,
          }) as T,
      } as unknown as CdpPage;
      const alreadyReducedVer = await configureMotionPreset(alreadyReducedPage, 'ui-reduced');
      expect(alreadyReducedVer.passed).toBe(true);
      expect(alreadyReducedRafs).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('24. R26 Audit #1/#2/#3/#6: symmetrical postReload save check, fail-closed LongTask observability & repo-relative src citation audit', async () => {
    // (1) PASSIVE_PROBE_SCRIPT MUST record an explicit probe-error when PerformanceObserver throws or is missing.
    probeEnv = installControlledProbeEnv({ performanceObserverMode: 'throws' });
    const throwingTel = probeEnv.getTelemetry();
    expect(throwingTel.longTasks.supported).toBe(false);
    expect(
      throwingTel.errors.some(
        (e) => e.source === 'probe-error' && e.message.includes('longtask'),
      ),
    ).toBe(true);
    probeEnv.restore();
    probeEnv = null;

    probeEnv = installControlledProbeEnv({ performanceObserverMode: 'missing' });
    const missingTel = probeEnv.getTelemetry();
    expect(missingTel.longTasks.supported).toBe(false);
    expect(
      missingTel.errors.some(
        (e) => e.source === 'probe-error' && e.message.includes('PerformanceObserver'),
      ),
    ).toBe(true);
    probeEnv.restore();
    probeEnv = null;

    // (2) aggregateProbeTelemetry MUST combine longTasks.supported via logical AND (not OR) across reload segments.
    const makeSeg = (supported: boolean): ProbeTelemetrySegment => ({
      errors: [],
      warnings: [],
      framePacing: {
        totalFrames: 60,
        medianMs: 16.7,
        effectiveHz: 60,
        maxFrameMs: 16.8,
        p95Ms: 16.8,
        p99Ms: 16.8,
        over20ms: 0,
        over33ms: 0,
        over50ms: 0,
        droppedFramesVsMedian: 0,
        maxExcessOverMedianMs: 0.1,
        bootFrames: 5,
        bootMaxFrameMs: 16.8,
      },
      longTasks: {
        supported,
        bootCount: 0,
        bootMaxMs: 0,
        gameplayCount: 0,
        gameplayMaxMs: 0,
        gameplayTotalMs: 0,
        totalCount: 0,
        maxDurationMs: 0,
      },
      battleEntries: [],
      rawFrames: {
        gameplayFrameDeltas: Array.from({ length: 60 }, () => 16.7),
        bootFrameDeltas: [16.7],
      },
    });
    const segSupported = makeSeg(true);
    const segUnsupported = makeSeg(false);
    const mixedAgg = aggregateProbeTelemetry([segSupported, segUnsupported]);
    expect(mixedAgg.longTasks.supported).toBe(false);
    expect(aggregateProbeTelemetry([segSupported, segSupported]).longTasks.supported).toBe(true);
    // 0-segment and 1-segment unsupported fail closed (R25 RedTeam P2-2)
    expect(aggregateProbeTelemetry([]).longTasks.supported).toBe(false);
    expect(aggregateProbeTelemetry([segUnsupported]).longTasks.supported).toBe(false);
    expect(aggregateProbeTelemetry([segSupported]).longTasks.supported).toBe(true);

    // (3) toReloadSegmentMetrics + validateRunPerfBudget + validateWalkBurstPerf MUST fail closed when unsupported/omitted.
    const preSegMetrics = toReloadSegmentMetrics(segSupported);
    const postSegMetrics = toReloadSegmentMetrics(segUnsupported);
    expect(preSegMetrics.longTasksSupported).toBe(true);
    expect(postSegMetrics.longTasksSupported).toBe(false);

    const runUnsupportedErrs = validateRunPerfBudget(
      {
        runLabel: 'r26-unmonitored-run',
        framePacing: segSupported.framePacing,
        longTasks: segUnsupported.longTasks,
      },
      { preReload: preSegMetrics, postReload: postSegMetrics },
    );
    expect(
      runUnsupportedErrs.some((e) => e.includes('LongTask observer unsupported')),
    ).toBe(true);
    expect(
      runUnsupportedErrs.some((e) => e.includes('postReload') && e.includes('LongTask observer unsupported')),
    ).toBe(true);

    const wbOmittedErrs = validateWalkBurstPerf({
      label: 'walk-omitted-lt',
      framePacing: segSupported.framePacing,
    });
    expect(wbOmittedErrs.some((e) => e.includes('LongTask observer unsupported'))).toBe(true);

    const wbUnsupportedErrs = validateWalkBurstPerf({
      label: 'walk-unsupported-lt',
      framePacing: segSupported.framePacing,
      longTasks: segUnsupported.longTasks,
    });
    expect(wbUnsupportedErrs.some((e) => e.includes('LongTask observer unsupported'))).toBe(true);

    const wbCleanErrs = validateWalkBurstPerf({
      label: 'walk-supported-lt',
      framePacing: segSupported.framePacing,
      longTasks: segSupported.longTasks,
    });
    expect(wbCleanErrs).toEqual([]);

    // (4) R26 #1 + R27 DeepAudit #5 + R28 StrictAudit #2 [P1]: runPostReloadManualSaveCheck MUST
    // execute 1 symmetrical pre-settle rAF + motion preset verification BEFORE settlePreGameplay ->
    // markGameplayReadyAndAnchor, then run waitForDomSync + `.nc-save-pill` direct click + 1 paint rAF
    // inside budgeted gameplay, pause perf strictly around localStorage readback, AND preserve
    // `reloadReadyPausedMs` via `onPostAnchorPausedMs` even if a post-anchor step throws!
    const order: string[] = [];
    let fakeClock = 1000;
    let postAnchorCallbackMs: number | null = null;
    const postReloadRes = await runPostReloadManualSaveCheck({
      page: {
        evaluate: async <T>(): Promise<T> => {
          throw new Error('unexpected raw evaluate');
        },
        waitAnimationFrame: async (): Promise<void> => {
          order.push(
            order.includes('markGameplayReadyAndAnchor')
              ? 'postClickPaintRaf(unpaused)'
              : 'preSettleSymmetricalRaf',
          );
          fakeClock += 17;
        },
      },
      reloadWallStart: 1000,
      preReloadSavedAt: 500,
      now: () => fakeClock,
      verifyPostReloadMotion: async () => {
        order.push('verifyMotionPreset');
        fakeClock += 3;
        return {
          preset: 'ui-reduced',
          motionBtnText: '动画：精简',
          motionBtnTitle: '减少动画已开启',
          motionAttr: 'reduced',
          osReducedMedia: false,
          passed: true,
          notes: [],
        };
      },
      onPostAnchorPausedMs: (ms) => {
        postAnchorCallbackMs = ms;
      },
      settlePreGameplay: async () => {
        order.push('settlePreGameplay');
        fakeClock += 77;
      },
      anchorGameplay: async () => {
        order.push('markGameplayReadyAndAnchor');
        fakeClock += 3;
        return true;
      },
      verifyDomSynced: async () => {
        order.push('waitForDomSync(unpaused)');
        fakeClock += 19;
        return { dom: { ready: true } as unknown as DomSnapshot, errors: [] };
      },
      waitTickGap: async () => {
        order.push('sleep(unpaused)');
        fakeClock += 10;
      },
      clickSavePillDirect: async () => {
        order.push('dispatchDirectDomClick(.nc-save-pill,unpaused)');
        fakeClock += 5;
        return true;
      },
      runStoragePollPaused: async (fn) => {
        order.push('pausePerfRecording(storagePoll)');
        const result = await fn();
        fakeClock += 22;
        order.push('resumePerfRecording(storagePoll)');
        return { result, pausedMs: 22 };
      },
      pollStorageAfterClick: async () => {
        order.push('pollLocalStorage');
        return { status: 'empty' };
      },
    });
    expect(order).toEqual([
      'preSettleSymmetricalRaf',
      'verifyMotionPreset',
      'settlePreGameplay',
      'markGameplayReadyAndAnchor',
      'waitForDomSync(unpaused)',
      'sleep(unpaused)',
      'dispatchDirectDomClick(.nc-save-pill,unpaused)',
      'postClickPaintRaf(unpaused)',
      'pausePerfRecording(storagePoll)',
      'pollLocalStorage',
      'resumePerfRecording(storagePoll)',
    ]);
    expect(postReloadRes.anchoredPostF5).toBe(true);
    expect(postReloadRes.motionVerification?.passed).toBe(true);
    expect(postReloadRes.domSync?.errors).toEqual([]);
    expect(postReloadRes.clickedSavePill).toBe(true);
    // 100ms reloadReadyPausedMs (17+3+77+3) + 22ms storagePollPausedMs = 122ms (excludes 19+10+5+17=51ms unpaused gameplay!)
    expect(postAnchorCallbackMs).toBe(100);
    expect(postReloadRes.reloadPausedMs).toBe(122);

    // Post-anchor throw MUST still report reloadReadyPausedMs via onPostAnchorPausedMs so caller
    // never falls back to Date.now() - reloadWallStart and subtracts unpaused gameplay time!
    let throwClock = 5000;
    let preservedPausedMs: number | null = null;
    await expect(
      runPostReloadManualSaveCheck({
        page: {
          evaluate: async <T>(): Promise<T> => {
            throw new Error('unexpected raw evaluate');
          },
          waitAnimationFrame: async (): Promise<void> => {
            throwClock += 16;
          },
        },
        reloadWallStart: 5000,
        preReloadSavedAt: 500,
        now: () => throwClock,
        settlePreGameplay: async () => {
          throwClock += 60;
        },
        anchorGameplay: async () => {
          throwClock += 4;
          return true;
        },
        onPostAnchorPausedMs: (ms) => {
          preservedPausedMs = ms;
        },
        verifyDomSynced: async () => {
          throwClock += 900; // unpaused gameplay wall time that must NOT leak into pausedMs!
          throw new Error('simulated post-anchor verifyDomSynced failure');
        },
      }),
    ).rejects.toThrow('simulated post-anchor verifyDomSynced failure');
    expect(preservedPausedMs).toBe(80);

    // (4a) R27 DeepAudit #5b [P1]: readPreReloadSaveForMidRunF5 keeps ExploreScene's 350ms debounced
    // save unpaused on `explore_checkpoint` while pausing perf strictly around harness localStorage
    // readback (and never polling unpaused via CDP every 25ms), plus accounts pausedMs on sync triggers!
    const preExploreOrder: string[] = [];
    let preExploreReads = 0;
    const preExploreRes = await readPreReloadSaveForMidRunF5({
      page: {
        waitAnimationFrame: async (): Promise<void> => {
          preExploreOrder.push('debouncePaintRaf(unpaused)');
        },
      } as unknown as CdpPage,
      trigger: 'explore_checkpoint',
      expectedHash: 'expected_hash_match',
      waitDebounceSettle: async (ms: number) => {
        preExploreOrder.push(`waitDebounce(${ms},unpaused)`);
      },
      waitRetryUnpaused: async (ms: number) => {
        preExploreOrder.push(`waitRetry(${ms},unpaused)`);
      },
      runStorageReadPaused: async (fn) => {
        preExploreOrder.push('pausePerf(preRead)');
        const result = await fn();
        preExploreOrder.push('resumePerf(preRead)');
        return { result, pausedMs: 7 };
      },
      readStorageOnce: async () => {
        preExploreReads += 1;
        preExploreOrder.push(`readStorage#${preExploreReads}`);
        return preExploreReads === 1
          ? ({ status: 'empty' } as const)
          : ({
              status: 'ok',
              data: {
                schemaVersion: 1,
                savedAt: 1000,
                stateHash: 'expected_hash_match',
                state: {} as never,
              },
            } as const);
      },
      hashState: () => 'expected_hash_match',
    });
    expect(preExploreOrder).toEqual([
      'waitDebounce(450,unpaused)',
      'debouncePaintRaf(unpaused)',
      'pausePerf(preRead)',
      'readStorage#1',
      'resumePerf(preRead)',
      'waitRetry(50,unpaused)',
      'pausePerf(preRead)',
      'readStorage#2',
      'resumePerf(preRead)',
    ]);
    expect(preExploreRes.save.status).toBe('ok');
    expect(preExploreRes.pausedMs).toBe(14);

    // Sync trigger (`battle_exit` / `floor_descend`) skips debounce wait and runs 1 paused readback!
    const preSyncOrder: string[] = [];
    const preSyncRes = await readPreReloadSaveForMidRunF5({
      page: {
        waitAnimationFrame: async (): Promise<void> => {
          preSyncOrder.push('unexpected_raf');
        },
      } as unknown as CdpPage,
      trigger: 'battle_exit',
      expectedHash: 'expected_hash_match',
      waitDebounceSettle: async () => {
        preSyncOrder.push('unexpected_debounce');
      },
      runStorageReadPaused: async (fn) => {
        preSyncOrder.push('pausePerf(syncRead)');
        const result = await fn();
        preSyncOrder.push('resumePerf(syncRead)');
        return { result, pausedMs: 4 };
      },
      readStorageOnce: async () => {
        preSyncOrder.push('readStorageOnce');
        return { status: 'empty' };
      },
    });
    expect(preSyncOrder).toEqual(['pausePerf(syncRead)', 'readStorageOnce', 'resumePerf(syncRead)']);
    expect(preSyncRes.pausedMs).toBe(4);

    // Verify campaign.ts mid-run F5 resumes via waitForAppReady -> runPostReloadManualSaveCheck
    // (never running waitForDomSync before anchoring post-F5 gameplay!) AND Base Camp F5 verifies motion preset.
    const campaignSrc = fs.readFileSync(path.resolve(REPO_ROOT, 'tools/playtest/campaign.ts'), 'utf8');
    const midRunStartIdx = campaignSrc.indexOf('midRunReloadOnce: async');
    const midRunEndIdx = campaignSrc.indexOf('validatePostReloadRunSave({', midRunStartIdx);
    expect(midRunStartIdx).toBeGreaterThan(-1);
    expect(midRunEndIdx).toBeGreaterThan(midRunStartIdx);
    const midRunSection = campaignSrc.slice(midRunStartIdx, midRunEndIdx);
    expect(midRunSection).toContain('readPreReloadSaveForMidRunF5');
    expect(midRunSection).toContain('verifyDomSynced:');
    expect(midRunSection).toContain('onPostAnchorPausedMs:');
    const readyIdx = midRunSection.indexOf('waitForAppReady(');
    const postCheckIdx = midRunSection.indexOf('runPostReloadManualSaveCheck(');
    expect(readyIdx).toBeGreaterThan(-1);
    expect(postCheckIdx).toBeGreaterThan(readyIdx);
    const domSyncMatches = Array.from(midRunSection.matchAll(/waitForDomSync\s*\(/g));
    expect(domSyncMatches.length).toBeGreaterThan(0);
    for (const m of domSyncMatches) {
      expect(m.index!).toBeGreaterThan(postCheckIdx);
    }
    const baseCampF5StartIdx = campaignSrc.indexOf('// F5 Reload in Base Camp!');
    const baseCampF5EndIdx = campaignSrc.indexOf('captureShot(\'basecamp-after-f5\')', baseCampF5StartIdx);
    expect(baseCampF5StartIdx).toBeGreaterThan(-1);
    expect(baseCampF5EndIdx).toBeGreaterThan(baseCampF5StartIdx);
    expect(campaignSrc.slice(baseCampF5StartIdx, baseCampF5EndIdx)).toContain('verifyMotionPreset(');

    // R25 RedTeam P2-2 + R28 StrictAudit #2 edge cases:
    // (4b) clickedSavePill === false runs ONLY the 1 pre-settle symmetrical rAF, skips post-click
    // paint rAF, and calls readStorageOnce (never pollStorageAfterClick)
    const missOrder: string[] = [];
    const missRes = await runPostReloadManualSaveCheck({
      page: {
        evaluate: async <T>(): Promise<T> => {
          throw new Error('unexpected raw evaluate');
        },
        waitAnimationFrame: async (): Promise<void> => {
          missOrder.push(
            missOrder.includes('click_miss') ? 'unexpected_post_click_raf' : 'pre_settle_raf',
          );
        },
      },
      reloadWallStart: 2000,
      preReloadSavedAt: 500,
      now: () => 2040,
      settlePreGameplay: async () => {
        missOrder.push('settle');
      },
      anchorGameplay: async () => {
        missOrder.push('anchor_false');
        return false;
      },
      waitTickGap: async () => {
        missOrder.push('sleep');
      },
      clickSavePillDirect: async () => {
        missOrder.push('click_miss');
        return false;
      },
      runStoragePollPaused: async (fn) => {
        missOrder.push('paused_start');
        const result = await fn();
        missOrder.push('paused_end');
        return { result, pausedMs: 11 };
      },
      pollStorageAfterClick: async () => {
        missOrder.push('unexpected_poll');
        return { status: 'empty' };
      },
      readStorageOnce: async () => {
        missOrder.push('read_once');
        return { status: 'empty' };
      },
    });
    expect(missOrder).toEqual([
      'pre_settle_raf',
      'settle',
      'anchor_false',
      'sleep',
      'click_miss',
      'paused_start',
      'read_once',
      'paused_end',
    ]);
    expect(missRes.anchoredPostF5).toBe(false);
    expect(missRes.clickedSavePill).toBe(false);
    expect(missRes.reloadPausedMs).toBe(51);

    // (4c) clickedSavePill === true with preReloadSavedAt === null skips impossible 1500ms poll and calls readStorageOnce
    const nullSavedAtOrder: string[] = [];
    await runPostReloadManualSaveCheck({
      page: {
        evaluate: async <T>(): Promise<T> => {
          throw new Error('unexpected raw evaluate');
        },
        waitAnimationFrame: async (): Promise<void> => {
          nullSavedAtOrder.push('raf');
        },
      },
      reloadWallStart: 3000,
      preReloadSavedAt: null,
      now: () => 3010,
      settlePreGameplay: async () => {},
      anchorGameplay: async () => true,
      waitTickGap: async () => {},
      clickSavePillDirect: async () => true,
      runStoragePollPaused: async (fn) => ({ result: await fn(), pausedMs: 5 }),
      pollStorageAfterClick: async () => {
        nullSavedAtOrder.push('unexpected_poll');
        return { status: 'empty' };
      },
      readStorageOnce: async () => {
        nullSavedAtOrder.push('read_once');
        return { status: 'empty' };
      },
    });
    expect(nullSavedAtOrder).toEqual(['raf', 'raf', 'read_once']);

    // (4e) R28 StrictAudit #3 [P1]: validateCrossRunHzComparability MUST NOT early-return on 0Hz
    //      and hide <50Hz canonical violations or cross-run drift on remaining positive-Hz runs!
    const mixedZeroAndLowErrs = validateCrossRunHzComparability(
      [
        { label: 'wb', effectiveHz: 0 },
        { label: 'runA', effectiveHz: 60 },
        { label: 'runB', effectiveHz: 24 },
      ],
      'suite',
      { requireCanonical60Hz: true },
    );
    expect(mixedZeroAndLowErrs.some((e) => e.includes('invalid/unmeasured 0Hz'))).toBe(true);
    expect(mixedZeroAndLowErrs.some((e) => e.includes('canonical 60Hz requirement violated') && e.includes('runB=24Hz'))).toBe(true);
    expect(mixedZeroAndLowErrs.some((e) => e.includes('24Hz..60Hz'))).toBe(true);

    // (4f) @mon-core [R107-Play-1][P1] + R28 StrictAudit #4 + R29 (`R69-B7W` 113ac1e9 cue contract):
    //      readUiLayoutOverflows MUST catch right-edge clipped `.nc-synergy-pill` inside `overflow-x: auto`
    //      `.nc-synergy-strip`, catch `.nc-coach-strip` overflow, AND verify `.nc-synergy-strip--overflow` +
    //      visible unclipped `.nc-relic-header .nc-synergy-overflow-cue` (emitting `synergy_overflow_cue_missing`
    //      whenever pills are clipped without a valid visible unclipped cue!).
    {
      const runSynergyCueCase = (opts: {
        readonly hasOverflowClass: boolean;
        readonly staleClassName?: string;
        readonly cueEl: Record<string, unknown> | null;
        readonly innerWidth?: number;
        readonly stripDims?: { readonly clientWidth: number; readonly scrollWidth: number };
        readonly stripRect?: { readonly left: number; readonly right: number; readonly width: number; readonly height: number };
        readonly fittedPillRect?: { readonly left: number; readonly right: number; readonly width: number; readonly height: number };
        readonly clippedPillRect?: { readonly left: number; readonly right: number; readonly width: number; readonly height: number };
        readonly headerRect?: { readonly left: number; readonly right: number; readonly width: number; readonly height: number };
      }): readonly UiLayoutOverflowSample[] => {
        const clippedPill = {
          hidden: false,
          textContent: '❖ 破盾 3件 · 极鸣',
          closest: () => null,
          getBoundingClientRect: () =>
            opts.clippedPillRect ?? { left: 1166, right: 1295, width: 129, height: 22 },
        };
        const fittedPill = {
          hidden: false,
          textContent: '❖ 灵契 5件 · 极鸣',
          closest: () => null,
          getBoundingClientRect: () =>
            opts.fittedPillRect ?? { left: 730, right: 860, width: 130, height: 22 },
        };
        const stripEl = {
          hidden: false,
          clientWidth: opts.stripDims?.clientWidth ?? 526,
          scrollWidth: opts.stripDims?.scrollWidth ?? 620,
          clientHeight: 24,
          scrollHeight: 24,
          className:
            opts.staleClassName ??
            (opts.hasOverflowClass
              ? 'nc-synergy-strip nc-synergy-strip--overflow'
              : 'nc-synergy-strip'),
          classList: { contains: (cls: string) => opts.hasOverflowClass && cls === 'nc-synergy-strip--overflow' },
          closest: () => null,
          getBoundingClientRect: () =>
            opts.stripRect ?? { left: 728, right: 1254, width: 526, height: 24 },
          querySelectorAll: (sel: string) => (sel === '.nc-synergy-pill' ? [fittedPill, clippedPill] : []),
        };
        const headerEl = {
          hidden: false,
          closest: () => null,
          getBoundingClientRect: () =>
            opts.headerRect ?? { left: 728, right: 1254, width: 526, height: 20 },
          querySelector: (sel: string) => (sel === '.nc-synergy-overflow-cue' ? opts.cueEl : null),
        };
        const coachEl = {
          hidden: false,
          clientWidth: 440,
          scrollWidth: 492,
          clientHeight: 60,
          scrollHeight: 60,
          textContent: '镇守破盾 · 请切排破盾',
          closest: () => null,
        };
        const layoutWin: Record<string, unknown> = {
          innerWidth: opts.innerWidth ?? 1280,
          performance: { now: () => 0 },
          requestAnimationFrame: () => 0,
          addEventListener: () => {},
          getComputedStyle: (el: unknown) =>
            el === stripEl
              ? { overflowX: 'auto', overflowY: 'hidden' }
              : { overflowX: 'hidden', overflowY: 'hidden' },
        };
        const layoutDoc = {
          querySelector: (sel: string) => {
            if (sel === '.nc-synergy-strip') return stripEl;
            if (sel === '.nc-relic-header') return headerEl;
            if (sel === '.nc-relic-header .nc-synergy-overflow-cue') return opts.cueEl;
            if (sel === '.nc-coach-strip') return coachEl;
            return null;
          },
          querySelectorAll: () => [],
        };
        new Function(
          'window',
          'document',
          'performance',
          'MutationObserver',
          'PerformanceObserver',
          'CanvasRenderingContext2D',
          PASSIVE_PROBE_SCRIPT,
        )(layoutWin, layoutDoc, layoutWin.performance, undefined, undefined, undefined);
        const probeApi = layoutWin.__ncPlaytestProbe as {
          readonly readUiLayoutOverflows: () => readonly UiLayoutOverflowSample[];
        };
        return probeApi.readUiLayoutOverflows();
      };

      // Sub-case 1: missing cue & missing --overflow class -> flags BOTH `synergy_pill_clipped` & `synergy_overflow_cue_missing`
      const missingCueSamples = runSynergyCueCase({ hasOverflowClass: false, cueEl: null });
      expect(missingCueSamples.some((s) => s.kind === 'synergy_strip_overflow')).toBe(false);
      expect(
        missingCueSamples.some(
          (s) =>
            s.kind === 'synergy_pill_clipped' &&
            s.scrollPx === 1295 &&
            s.clientPx === 1254 &&
            s.sampleText.includes('破盾'),
        ),
      ).toBe(true);
      expect(
        missingCueSamples.some((s) => s.kind === 'synergy_overflow_cue_missing'),
      ).toBe(true);
      expect(missingCueSamples.some((s) => s.kind === 'coach_strip_overflow' && s.axis === 'x')).toBe(
        true,
      );

      // Sub-case 2: R69-B7W healthy cue (`--overflow` class + visible unclipped `▸ +2 共鸣`) -> 0 `synergy_overflow_cue_missing`
      const healthyCueSamples = runSynergyCueCase({
        hasOverflowClass: true,
        cueEl: {
          hidden: false,
          textContent: '▸ +2 共鸣',
          closest: () => null,
          getBoundingClientRect: () => ({ left: 1105, right: 1178, width: 73, height: 17 }),
        },
      });
      expect(healthyCueSamples.some((s) => s.kind === 'synergy_pill_clipped')).toBe(true);
      expect(healthyCueSamples.some((s) => s.kind === 'synergy_overflow_cue_missing')).toBe(false);

      // Sub-case 3: cue is visible & `--overflow` set, BUT cue itself is clipped past `.nc-relic-header` right edge -> flags `synergy_overflow_cue_missing`
      const clippedCueSamples = runSynergyCueCase({
        hasOverflowClass: true,
        cueEl: {
          hidden: false,
          textContent: '▸ +2 共鸣',
          closest: () => null,
          getBoundingClientRect: () => ({ left: 1210, right: 1290, width: 80, height: 17 }),
        },
      });
      expect(
        clippedCueSamples.some(
          (s) =>
            s.kind === 'synergy_overflow_cue_missing' &&
            s.scrollPx === 1290 &&
            s.clientPx === 1254 &&
            s.sampleText.includes('clipped'),
        ),
      ).toBe(true);

      // Sub-case 4: `--overflow` set, BUT cue is hidden, ancestor-hidden, blank text, or zero-width -> flags `synergy_overflow_cue_missing`
      const hiddenCueSamples = runSynergyCueCase({
        hasOverflowClass: true,
        cueEl: {
          hidden: true,
          textContent: '▸ +2 共鸣',
          closest: () => null,
          getBoundingClientRect: () => ({ left: 1105, right: 1178, width: 73, height: 17 }),
        },
      });
      expect(
        hiddenCueSamples.some(
          (s) => s.kind === 'synergy_overflow_cue_missing' && s.sampleText.includes('hidden'),
        ),
      ).toBe(true);

      const ancestorHiddenCueSamples = runSynergyCueCase({
        hasOverflowClass: true,
        cueEl: {
          hidden: false,
          textContent: '▸ +2 共鸣',
          closest: (sel: string) => (sel === '[hidden]' ? { hidden: true } : null),
          getBoundingClientRect: () => ({ left: 1105, right: 1178, width: 73, height: 17 }),
        },
      });
      expect(
        ancestorHiddenCueSamples.some(
          (s) => s.kind === 'synergy_overflow_cue_missing' && s.sampleText.includes('hidden'),
        ),
      ).toBe(true);

      const blankCueSamples = runSynergyCueCase({
        hasOverflowClass: true,
        cueEl: {
          hidden: false,
          textContent: '   ',
          closest: () => null,
          getBoundingClientRect: () => ({ left: 1105, right: 1178, width: 73, height: 17 }),
        },
      });
      expect(
        blankCueSamples.some(
          (s) => s.kind === 'synergy_overflow_cue_missing' && s.sampleText.includes('blank'),
        ),
      ).toBe(true);

      const zeroWidthCueSamples = runSynergyCueCase({
        hasOverflowClass: true,
        cueEl: {
          hidden: false,
          textContent: '▸ +2 共鸣',
          closest: () => null,
          getBoundingClientRect: () => ({ left: 1105, right: 1105, width: 0, height: 17 }),
        },
      });
      expect(
        zeroWidthCueSamples.some(
          (s) => s.kind === 'synergy_overflow_cue_missing' && s.sampleText.includes('zero-width'),
        ),
      ).toBe(true);

      // Sub-case 5: cue visible & unclipped, BUT strip lacks `.nc-synergy-strip--overflow` class -> flags `synergy_overflow_cue_missing`
      const missingClassSamples = runSynergyCueCase({
        hasOverflowClass: false,
        cueEl: {
          hidden: false,
          textContent: '▸ +2 共鸣',
          closest: () => null,
          getBoundingClientRect: () => ({ left: 1105, right: 1178, width: 73, height: 17 }),
        },
      });
      expect(
        missingClassSamples.some(
          (s) =>
            s.kind === 'synergy_overflow_cue_missing' &&
            s.sampleText.includes('nc-synergy-strip--overflow'),
        ),
      ).toBe(true);

      // Sub-case 6 (R29 StrictAudit #4 [P2]): when `classList.contains` exists and returns false,
      // a stale `className` string MUST NOT override `classList`!
      const staleClassNameSamples = runSynergyCueCase({
        hasOverflowClass: false,
        staleClassName: 'nc-synergy-strip nc-synergy-strip--overflow',
        cueEl: {
          hidden: false,
          textContent: '▸ +2 共鸣',
          closest: () => null,
          getBoundingClientRect: () => ({ left: 1105, right: 1178, width: 73, height: 17 }),
        },
      });
      expect(
        staleClassNameSamples.some(
          (s) =>
            s.kind === 'synergy_overflow_cue_missing' &&
            s.sampleText.includes('nc-synergy-strip--overflow'),
        ),
      ).toBe(true);

      // Sub-case 7 (@mon-core [R115-6][P2]): split viewport clipping (`visibleRight`) from strip-internal
      // overflow (`stripRect.right`, matching `src/ui/hud.ts:5491-5506` `pillRect.right - stripRect.right > 2`):
      // (7a) Pill fits inside `stripRect.right` (1310 <= 1350, and boundary 1352 <= 1350+2) while protruding
      //      past narrow `viewportRight` (1280) -> MUST flag `synergy_pill_clipped` (clientPx=1280) WITHOUT
      //      false-positive `synergy_overflow_cue_missing`!
      for (const pillRight of [1310, 1352]) {
        const viewportOnlyClipSamples = runSynergyCueCase({
          hasOverflowClass: false,
          cueEl: null,
          innerWidth: 1280,
          stripRect: { left: 824, right: 1350, width: 526, height: 24 },
          clippedPillRect: { left: pillRight - 130, right: pillRight, width: 130, height: 22 },
        });
        expect(
          viewportOnlyClipSamples.some(
            (s) =>
              s.kind === 'synergy_pill_clipped' &&
              s.scrollPx === pillRight &&
              s.clientPx === 1280,
          ),
        ).toBe(true);
        expect(
          viewportOnlyClipSamples.some((s) => s.kind === 'synergy_overflow_cue_missing'),
        ).toBe(false);
      }

      // (7b) Pill overflows BOTH `stripRect.right` (1350) AND `viewportRight` (1280) without `--overflow` ->
      //      MUST flag `synergy_pill_clipped` against `visibleRight` (1280) AND `synergy_overflow_cue_missing`
      //      against `stripRect.right` (1350)!
      const bothClipSamples = runSynergyCueCase({
        hasOverflowClass: false,
        cueEl: null,
        innerWidth: 1280,
        stripRect: { left: 824, right: 1350, width: 526, height: 24 },
        clippedPillRect: { left: 1240, right: 1370, width: 130, height: 22 },
      });
      expect(
        bothClipSamples.some(
          (s) =>
            s.kind === 'synergy_pill_clipped' &&
            s.scrollPx === 1370 &&
            s.clientPx === 1280,
        ),
      ).toBe(true);
      expect(
        bothClipSamples.some(
          (s) =>
            s.kind === 'synergy_overflow_cue_missing' &&
            s.scrollPx === 1370 &&
            s.clientPx === 1350 &&
            s.sampleText.includes('nc-synergy-strip--overflow'),
        ),
      ).toBe(true);

      // (7c) Truly unmeasured `stripRect` (`width: 0, right: 0`, `clientWidth: 0, scrollWidth: 0`,
      //      matching `src/ui/hud.ts:5548` `isHeadlessUnmeasured`) while pill protrudes past
      //      `viewportRight` (1280) -> preserves `synergy_pill_clipped` (clientPx=1280) WITHOUT bogus
      //      `synergy_overflow_cue_missing`!
      const unmeasuredStripSamples = runSynergyCueCase({
        hasOverflowClass: false,
        cueEl: null,
        innerWidth: 1280,
        stripDims: { clientWidth: 0, scrollWidth: 0 },
        stripRect: { left: 0, right: 0, width: 0, height: 0 },
        clippedPillRect: { left: 1180, right: 1310, width: 130, height: 22 },
      });
      expect(
        unmeasuredStripSamples.some(
          (s) =>
            s.kind === 'synergy_pill_clipped' &&
            s.scrollPx === 1310 &&
            s.clientPx === 1280,
        ),
      ).toBe(true);
      expect(
        unmeasuredStripSamples.some((s) => s.kind === 'synergy_overflow_cue_missing'),
      ).toBe(false);

      // (7d) R32 StrictAudit edge guards:
      //  - `innerWidth: 0` with wider `.nc-relic-header` (`1254 > stripRect.right 1180`) & healthy cue
      //    at `right: 1250` MUST NOT falsely clamp `headerVisibleRight` to `stripRect.right`!
      const widerHeaderNoViewportSamples = runSynergyCueCase({
        hasOverflowClass: true,
        innerWidth: 0,
        stripRect: { left: 654, right: 1180, width: 526, height: 24 },
        clippedPillRect: { left: 1090, right: 1220, width: 130, height: 22 },
        headerRect: { left: 654, right: 1254, width: 600, height: 20 },
        cueEl: {
          hidden: false,
          textContent: '▸ +2 共鸣',
          closest: () => null,
          getBoundingClientRect: () => ({ left: 1175, right: 1250, width: 75, height: 17 }),
        },
      });
      expect(
        widerHeaderNoViewportSamples.some((s) => s.kind === 'synergy_overflow_cue_missing'),
      ).toBe(false);

      //  - Negative-coordinate off-screen-left strip (`stripRect.right = -74`) with overflowing pill
      //    (`pr.right = -10`) MUST report exact `scrollPx: -10, clientPx: -74` (NOT `scrollPx: 0`)!
      const negativeStripSamples = runSynergyCueCase({
        hasOverflowClass: false,
        cueEl: null,
        innerWidth: 1280,
        stripRect: { left: -600, right: -74, width: 526, height: 24 },
        fittedPillRect: { left: -590, right: -460, width: 130, height: 22 },
        clippedPillRect: { left: -120, right: -10, width: 110, height: 22 },
      });
      expect(
        negativeStripSamples.some(
          (s) =>
            s.kind === 'synergy_overflow_cue_missing' &&
            s.scrollPx === -10 &&
            s.clientPx === -74,
        ),
      ).toBe(true);

      //  - `cueEl.getBoundingClientRect()` returning `null` MUST emit `zero-width cue` cleanly without throwing!
      const nullCueRectSamples = runSynergyCueCase({
        hasOverflowClass: true,
        cueEl: {
          hidden: false,
          textContent: '▸ +2 共鸣',
          closest: () => null,
          getBoundingClientRect: () => null,
        },
      });
      expect(
        nullCueRectSamples.some(
          (s) => s.kind === 'synergy_overflow_cue_missing' && s.sampleText.includes('zero-width'),
        ),
      ).toBe(true);
    }

    // (4g) Commit R32: `.nc-relic-list` vertical overflow cue contract (`relic_overflow_cue_missing`),
    //      1:1 aligned with `src/ui/hud.ts` (`measureRelicListOverflow` / `commitRelicListOverflowDom`):
    //      whenever visible `.nc-relic-list` has >=1 `.nc-relic-slot` and `scrollH - clientH - scrollT > 2`,
    //      `.nc-relic-list--overflow` AND a visible, non-empty, non-zero-width, unclipped
    //      `.nc-relic-header .nc-relic-overflow-cue` MUST be active!
    {
      // Live source coupling (R36 #6): assert real `src/ui/hud.ts` & `src/ui/styles.css` still define
      // every probed selector and vertical scroll rule so mocks cannot drift silently.
      const liveHudSrc = fs.readFileSync(path.resolve(REPO_ROOT, 'src/ui/hud.ts'), 'utf8');
      const liveStylesSrc = fs.readFileSync(path.resolve(REPO_ROOT, 'src/ui/styles.css'), 'utf8');
      for (const token of [
        'nc-relic-list',
        'nc-relic-list--overflow',
        'nc-relic-header',
        'nc-relic-overflow-cue',
        'nc-relic-slot',
      ]) {
        expect(liveHudSrc).toContain(token);
      }
      expect(liveStylesSrc).toMatch(/\.nc-relic-list\s*\{[^}]*overflow-y:\s*auto/);
      const runRelicCueCase = (opts: {
        readonly hasOverflowClass: boolean;
        readonly omitClassList?: boolean;
        readonly rawClassName?: string;
        readonly cueEl: Record<string, unknown> | null;
        readonly innerWidth?: number;
        readonly clientHeight?: number;
        readonly scrollHeight?: number;
        readonly scrollTop?: number;
        readonly slotCount?: number;
        readonly listHidden?: boolean;
        readonly listAncestorHidden?: boolean;
        readonly headerRect?: { readonly left: number; readonly right: number; readonly width: number; readonly height: number };
      }): readonly UiLayoutOverflowSample[] => {
        const slotEls = Array.from({ length: opts.slotCount ?? 14 }, (_, idx) => ({
          hidden: false,
          dataset: { relicId: `relic_${idx}` },
        }));
        const relicListEl: Record<string, unknown> = {
          hidden: opts.listHidden ?? false,
          clientHeight: opts.clientHeight ?? 56,
          scrollHeight: opts.scrollHeight ?? 120,
          scrollTop: opts.scrollTop ?? 0,
          className:
            opts.rawClassName ??
            (opts.hasOverflowClass ? 'nc-relic-list nc-relic-list--overflow' : 'nc-relic-list'),
          closest: (sel: string) =>
            opts.listAncestorHidden && sel === '[hidden]' ? { hidden: true } : null,
          querySelectorAll: (sel: string) => (sel === '.nc-relic-slot' ? slotEls : []),
        };
        if (!opts.omitClassList) {
          relicListEl.classList = {
            contains: (cls: string) => opts.hasOverflowClass && cls === 'nc-relic-list--overflow',
          };
        }
        const headerEl = {
          hidden: false,
          closest: () => null,
          getBoundingClientRect: () =>
            opts.headerRect ?? { left: 728, right: 1254, width: 526, height: 20 },
          querySelector: (sel: string) => (sel === '.nc-relic-overflow-cue' ? opts.cueEl : null),
        };
        const layoutWin: Record<string, unknown> = {
          innerWidth: opts.innerWidth ?? 1280,
          performance: { now: () => 0 },
          requestAnimationFrame: () => 0,
          addEventListener: () => {},
          getComputedStyle: () => ({ overflowX: 'hidden', overflowY: 'auto' }),
        };
        const layoutDoc = {
          querySelector: (sel: string) => {
            if (sel === '.nc-relic-list') return relicListEl;
            if (sel === '.nc-relic-header') return headerEl;
            if (sel === '.nc-relic-header .nc-relic-overflow-cue') return opts.cueEl;
            return null;
          },
          querySelectorAll: () => [],
        };
        new Function(
          'window',
          'document',
          'performance',
          'MutationObserver',
          'PerformanceObserver',
          'CanvasRenderingContext2D',
          PASSIVE_PROBE_SCRIPT,
        )(layoutWin, layoutDoc, layoutWin.performance, undefined, undefined, undefined);
        const probeApi = layoutWin.__ncPlaytestProbe as {
          readonly readUiLayoutOverflows: () => readonly UiLayoutOverflowSample[];
        };
        return probeApi.readUiLayoutOverflows();
      };

      const healthyRelicCue = {
        hidden: false,
        textContent: '▾ +4 可滚',
        closest: () => null,
        getBoundingClientRect: () => ({ left: 1182, right: 1248, width: 66, height: 17 }),
      };

      // (a) Missing class & cue on vertically overflowing `.nc-relic-list` -> flags `relic_overflow_cue_missing`
      const missingRelicClass = runRelicCueCase({ hasOverflowClass: false, cueEl: null });
      expect(
        missingRelicClass.some(
          (s) =>
            s.kind === 'relic_overflow_cue_missing' &&
            s.axis === 'y' &&
            s.scrollPx === 120 &&
            s.clientPx === 56 &&
            s.sampleText.includes('nc-relic-list--overflow'),
        ),
      ).toBe(true);

      // (b) Healthy `.nc-relic-list--overflow` + visible unclipped `▾ +4 可滚` -> 0 issues
      expect(
        runRelicCueCase({ hasOverflowClass: true, cueEl: healthyRelicCue }).some(
          (s) => s.kind === 'relic_overflow_cue_missing',
        ),
      ).toBe(false);

      // (c) Clipped cue past `.nc-relic-header` right edge (1290 > 1254+2) -> flags `axis: 'x'`
      const clippedRelicCue = runRelicCueCase({
        hasOverflowClass: true,
        cueEl: {
          hidden: false,
          textContent: '▾ +4 可滚',
          closest: () => null,
          getBoundingClientRect: () => ({ left: 1220, right: 1290, width: 70, height: 17 }),
        },
      });
      expect(
        clippedRelicCue.some(
          (s) =>
            s.kind === 'relic_overflow_cue_missing' &&
            s.axis === 'x' &&
            s.scrollPx === 1290 &&
            s.clientPx === 1254 &&
            s.sampleText.includes('clipped'),
        ),
      ).toBe(true);

      // (d) Hidden / ancestor-hidden / blank / zero-width / null-rect cue -> all caught
      for (const [label, cueEl] of [
        ['hidden', { ...healthyRelicCue, hidden: true }],
        ['hidden', { ...healthyRelicCue, closest: (sel: string) => (sel === '[hidden]' ? { hidden: true } : null) }],
        ['blank', { ...healthyRelicCue, textContent: '   ' }],
        ['zero-width', { ...healthyRelicCue, getBoundingClientRect: () => ({ left: 1182, right: 1182, width: 0, height: 17 }) }],
        ['zero-width', { ...healthyRelicCue, getBoundingClientRect: () => null }],
      ] as const) {
        const res = runRelicCueCase({ hasOverflowClass: true, cueEl });
        expect(
          res.some((s) => s.kind === 'relic_overflow_cue_missing' && s.sampleText.includes(label)),
        ).toBe(true);
      }

      // (e) `classList.contains` precedence over stale `className` + fallback exact-token boundary check
      expect(
        runRelicCueCase({
          hasOverflowClass: false,
          rawClassName: 'nc-relic-list nc-relic-list--overflow',
          cueEl: healthyRelicCue,
        }).some(
          (s) =>
            s.kind === 'relic_overflow_cue_missing' &&
            s.sampleText.includes('nc-relic-list--overflow'),
        ),
      ).toBe(true);
      expect(
        runRelicCueCase({
          hasOverflowClass: false,
          omitClassList: true,
          rawClassName: 'nc-relic-list nc-relic-list--overflow-fake',
          cueEl: healthyRelicCue,
        }).some((s) => s.kind === 'relic_overflow_cue_missing'),
      ).toBe(true);
      expect(
        runRelicCueCase({
          hasOverflowClass: false,
          omitClassList: true,
          rawClassName: 'nc-relic-list\tnc-relic-list--overflow\n',
          cueEl: healthyRelicCue,
        }).some((s) => s.kind === 'relic_overflow_cue_missing'),
      ).toBe(false);

      // (f) Scrolled to bottom (64) or exact 2px boundary (62), unmeasured (0/0), empty slots (0), or hidden -> 0 issues
      for (const noOverflowOpts of [
        { scrollTop: 64 },
        { scrollTop: 62 },
        { clientHeight: 0, scrollHeight: 0 },
        { slotCount: 0 },
        { listHidden: true },
        { listAncestorHidden: true },
      ]) {
        expect(
          runRelicCueCase({ hasOverflowClass: false, cueEl: null, ...noOverflowOpts }).some(
            (s) => s.kind === 'relic_overflow_cue_missing',
          ),
        ).toBe(false);
      }

      // (g) Partial scroll still overflowing (`120 - 56 - 30 = 34 > 2`) without cue -> reports `scrollPx: 90, clientPx: 56`
      expect(
        runRelicCueCase({ hasOverflowClass: true, cueEl: null, scrollTop: 30 }).some(
          (s) =>
            s.kind === 'relic_overflow_cue_missing' &&
            s.axis === 'y' &&
            s.scrollPx === 90 &&
            s.clientPx === 56 &&
            s.sampleText.includes('missing .nc-relic-overflow-cue'),
        ),
      ).toBe(true);

      // (h) `innerWidth: 0` with healthy cue inside `.nc-relic-header` -> 0 false-positive clipping
      expect(
        runRelicCueCase({ hasOverflowClass: true, innerWidth: 0, cueEl: healthyRelicCue }).some(
          (s) => s.kind === 'relic_overflow_cue_missing',
        ),
      ).toBe(false);
    }

    // (4h) Commit R34: Mega-Batch 8J `dev-combat` interactive overlay probes —
    //      `pact_replace_diff_overflow` (.nc-pact-replace-diff / .nc-pact-replace-diff-chip) &
    //      `battle_popover_overflow` (.nc-battle-log-drawer / .nc-target-popover / .nc-pact-popover /
    //      .nc-skill-popover / .nc-party-affix-popover) horizontal/vertical/viewport-clip parity.
    {
      // Live source coupling (R36 #6): verify every probed selector & overflow rule exists verbatim in live src/ui/**
      const liveHudSrc = fs.readFileSync(path.resolve(REPO_ROOT, 'src/ui/hud.ts'), 'utf8');
      const livePactReplaceSrc = fs.readFileSync(
        path.resolve(REPO_ROOT, 'src/ui/pactReplaceModal.ts'),
        'utf8',
      );
      const liveStylesSrc = fs.readFileSync(path.resolve(REPO_ROOT, 'src/ui/styles.css'), 'utf8');
      for (const token of ['nc-pact-replace-backdrop', 'nc-pact-replace-diff', 'nc-pact-replace-diff-chip']) {
        expect(livePactReplaceSrc).toContain(token);
      }
      for (const token of [
        'nc-battle-log-drawer',
        'nc-target-popover',
        'nc-pact-popover',
        'nc-skill-popover',
        'nc-party-affix-popover',
      ]) {
        expect(liveHudSrc).toContain(token);
        expect(liveStylesSrc).toContain(`.${token}`);
      }
      expect(liveStylesSrc).toMatch(/\.nc-skill-popover\s*\{[^}]*overflow:\s*hidden/);
      expect(liveStylesSrc).toMatch(/\.nc-battle-log-drawer\s*\{[^}]*overflow-y:\s*auto/);
      const runCombatOverlayCase = (opts: {
        readonly pactOpen?: boolean;
        readonly diffRowDims?: { readonly clientWidth: number; readonly scrollWidth: number; readonly clientHeight: number; readonly scrollHeight: number };
        readonly diffChipRect?: { readonly left: number; readonly right: number; readonly width: number; readonly height: number };
        readonly diffChipDims?: { readonly clientWidth: number; readonly scrollWidth: number };
        readonly popovers?: Readonly<Record<string, Record<string, unknown>>>;
        readonly innerWidth?: number;
        readonly innerHeight?: number;
      }): readonly UiLayoutOverflowSample[] => {
        const diffChipEl = {
          hidden: false,
          clientWidth: opts.diffChipDims?.clientWidth ?? 110,
          scrollWidth: opts.diffChipDims?.scrollWidth ?? 110,
          textContent: '▲ 补火行克制',
          closest: () => null,
          getBoundingClientRect: () =>
            opts.diffChipRect ?? { left: 420, right: 530, width: 110, height: 20 },
        };
        const diffRowEl = {
          hidden: false,
          clientWidth: opts.diffRowDims?.clientWidth ?? 240,
          scrollWidth: opts.diffRowDims?.scrollWidth ?? 240,
          clientHeight: opts.diffRowDims?.clientHeight ?? 28,
          scrollHeight: opts.diffRowDims?.scrollHeight ?? 28,
          textContent: '▲ 补火行克制',
          closest: () => null,
          getBoundingClientRect: () => ({ left: 410, right: 650, width: 240, height: 28 }),
          querySelectorAll: (sel: string) => (sel === '.nc-pact-replace-diff-chip' ? [diffChipEl] : []),
        };
        const pactBackdropEl = {
          hidden: opts.pactOpen === false,
          closest: () => null,
        };
        const popovers = opts.popovers ?? {};
        const layoutWin: Record<string, unknown> = {
          innerWidth: opts.innerWidth ?? 1280,
          innerHeight: opts.innerHeight ?? 720,
          performance: { now: () => 0 },
          requestAnimationFrame: () => 0,
          addEventListener: () => {},
          getComputedStyle: (el: Record<string, unknown>) =>
            (el && (el._computedStyle as Record<string, string>)) || {
              overflowX: 'hidden',
              overflowY: 'hidden',
            },
        };
        const layoutDoc = {
          querySelector: (sel: string) => {
            if (sel === '.nc-pact-replace-backdrop') return pactBackdropEl;
            if (sel in popovers) return popovers[sel] ?? null;
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel === '.nc-pact-replace-backdrop .nc-pact-replace-diff') return [diffRowEl];
            return [];
          },
        };
        new Function(
          'window',
          'document',
          'performance',
          'MutationObserver',
          'PerformanceObserver',
          'CanvasRenderingContext2D',
          PASSIVE_PROBE_SCRIPT,
        )(layoutWin, layoutDoc, layoutWin.performance, undefined, undefined, undefined);
        const probeApi = layoutWin.__ncPlaytestProbe as {
          readonly readUiLayoutOverflows: () => readonly UiLayoutOverflowSample[];
        };
        return probeApi.readUiLayoutOverflows();
      };

      // (a) Healthy PactReplace diff chips & hidden popovers -> 0 overflows
      expect(runCombatOverlayCase({ pactOpen: true })).toEqual([]);

      // (b) Right-clipped `.nc-pact-replace-diff-chip` past row right edge (680 > 650+2), PLUS
      //     container x/y overflow (`diffRowDims`) and chip internal x overflow (`diffChipDims`) -> all flagged
      const clippedDiffChip = runCombatOverlayCase({
        pactOpen: true,
        diffRowDims: { clientWidth: 240, scrollWidth: 290, clientHeight: 28, scrollHeight: 44 },
        diffChipDims: { clientWidth: 110, scrollWidth: 145 },
        diffChipRect: { left: 560, right: 680, width: 120, height: 20 },
      });
      expect(
        clippedDiffChip.some(
          (s) =>
            s.kind === 'pact_replace_diff_overflow' &&
            s.selector === '.nc-pact-replace-diff' &&
            s.axis === 'x' &&
            s.scrollPx === 290 &&
            s.clientPx === 240,
        ),
      ).toBe(true);
      expect(
        clippedDiffChip.some(
          (s) =>
            s.kind === 'pact_replace_diff_overflow' &&
            s.selector === '.nc-pact-replace-diff' &&
            s.axis === 'y' &&
            s.scrollPx === 44 &&
            s.clientPx === 28,
        ),
      ).toBe(true);
      expect(
        clippedDiffChip.some(
          (s) =>
            s.kind === 'pact_replace_diff_overflow' &&
            s.selector === '.nc-pact-replace-diff-chip' &&
            s.scrollPx === 145 &&
            s.clientPx === 110,
        ),
      ).toBe(true);
      expect(
        clippedDiffChip.some(
          (s) =>
            s.kind === 'pact_replace_diff_overflow' &&
            s.selector === '.nc-pact-replace-diff-chip' &&
            s.scrollPx === 680 &&
            s.clientPx === 650,
        ),
      ).toBe(true);

      // (c) Hidden backdrop skips diff checks
      expect(
        runCombatOverlayCase({
          pactOpen: false,
          diffChipRect: { left: 560, right: 680, width: 120, height: 20 },
        }),
      ).toEqual([]);

      // (d) Open `.nc-battle-log-drawer` with realistic Chromium CSS Overflow L3 `{ overflowX: 'auto', overflowY: 'auto' }`:
      //     vertical scroll (`320 > 164`) stays allowed, while internal horizontal overflow (`510 > 458`) AND viewport-right
      //     clipping (`1310 > 1280+2`) are BOTH caught!
      const logDrawerSamples = runCombatOverlayCase({
        pactOpen: false,
        popovers: {
          '.nc-battle-log-drawer': {
            hidden: false,
            clientWidth: 458,
            scrollWidth: 510,
            clientHeight: 164,
            scrollHeight: 320,
            textContent: '第 1 回合 战报',
            closest: () => null,
            _computedStyle: { overflowX: 'auto', overflowY: 'auto' },
            getBoundingClientRect: () => ({ left: 852, right: 1310, top: 410, bottom: 574, width: 458, height: 164 }),
          },
        },
      });
      expect(
        logDrawerSamples.some(
          (s) =>
            s.kind === 'battle_popover_overflow' &&
            s.selector === '.nc-battle-log-drawer' &&
            s.axis === 'x' &&
            s.scrollPx === 510 &&
            s.clientPx === 458,
        ),
      ).toBe(true);
      expect(
        logDrawerSamples.some(
          (s) =>
            s.kind === 'battle_popover_overflow' &&
            s.selector === '.nc-battle-log-drawer' &&
            s.axis === 'x' &&
            s.scrollPx === 1310 &&
            s.clientPx === 1280,
        ),
      ).toBe(true);
      expect(logDrawerSamples.some((s) => s.axis === 'y')).toBe(false);

      // (e) Open `.nc-skill-popover` (`overflow: hidden`) vertically clipped (scrollHeight 180 > clientHeight 126) -> flags `axis: 'y'`
      const skillPopSamples = runCombatOverlayCase({
        pactOpen: false,
        popovers: {
          '.nc-skill-popover': {
            hidden: false,
            clientWidth: 458,
            scrollWidth: 458,
            clientHeight: 126,
            scrollHeight: 180,
            textContent: '薪尽爆燃 预计伤害 64',
            closest: () => null,
            _computedStyle: { overflowX: 'hidden', overflowY: 'hidden' },
            getBoundingClientRect: () => ({ left: 790, right: 1248, top: 440, bottom: 566, width: 458, height: 126 }),
          },
        },
      });
      expect(
        skillPopSamples.some(
          (s) =>
            s.kind === 'battle_popover_overflow' &&
            s.selector === '.nc-skill-popover' &&
            s.axis === 'y' &&
            s.scrollPx === 180 &&
            s.clientPx === 126,
        ),
      ).toBe(true);

      // (f) Open `.nc-party-affix-popover` / `.nc-target-popover` / `.nc-pact-popover` (realistic `{ overflowX: 'auto', overflowY: 'auto' }`):
      //     catches top/left/bottom viewport clipping, ignores hidden/ancestor-hidden popovers, and skips viewport checks when innerWidth/innerHeight === 0
      const multiClipSamples = runCombatOverlayCase({
        pactOpen: false,
        popovers: {
          '.nc-target-popover': {
            hidden: false,
            clientWidth: 380,
            scrollWidth: 380,
            clientHeight: 164,
            scrollHeight: 164,
            textContent: '敌情详情',
            closest: () => null,
            _computedStyle: { overflowX: 'auto', overflowY: 'auto' },
            getBoundingClientRect: () => ({ left: -12, right: 368, top: -8, bottom: 156, width: 380, height: 164 }),
          },
          '.nc-pact-popover': {
            hidden: false,
            clientWidth: 380,
            scrollWidth: 380,
            clientHeight: 164,
            scrollHeight: 164,
            textContent: '灵契拆解',
            closest: () => null,
            _computedStyle: { overflowX: 'auto', overflowY: 'auto' },
            getBoundingClientRect: () => ({ left: 790, right: 1170, top: 580, bottom: 744, width: 380, height: 164 }),
          },
          '.nc-party-affix-popover': {
            hidden: false,
            clientWidth: 368,
            scrollWidth: 420,
            clientHeight: 120,
            scrollHeight: 120,
            textContent: '隐藏态不报',
            closest: (sel: string) => (sel === '[hidden]' ? { hidden: true } : null),
            _computedStyle: { overflowX: 'auto', overflowY: 'auto' },
            getBoundingClientRect: () => ({ left: 950, right: 1318, top: 450, bottom: 570, width: 368, height: 120 }),
          },
        },
      });
      expect(
        multiClipSamples.some(
          (s) => s.selector === '.nc-target-popover' && s.sampleText.includes('viewport-left'),
        ),
      ).toBe(true);
      expect(
        multiClipSamples.some(
          (s) => s.selector === '.nc-target-popover' && s.sampleText.includes('viewport-top'),
        ),
      ).toBe(true);
      expect(
        multiClipSamples.some(
          (s) => s.selector === '.nc-pact-popover' && s.sampleText.includes('viewport-bottom'),
        ),
      ).toBe(true);
      expect(multiClipSamples.some((s) => s.selector === '.nc-party-affix-popover')).toBe(false);

      // Unmeasured viewport (`innerWidth: 0, innerHeight: 0`) must not fabricate viewport-clip errors
      expect(
        runCombatOverlayCase({
          pactOpen: false,
          innerWidth: 0,
          innerHeight: 0,
          popovers: {
            '.nc-target-popover': {
              hidden: false,
              clientWidth: 380,
              scrollWidth: 380,
              clientHeight: 164,
              scrollHeight: 164,
              textContent: '敌情详情',
              closest: () => null,
              _computedStyle: { overflowX: 'auto', overflowY: 'auto' },
              getBoundingClientRect: () => ({ left: -12, right: 368, top: -8, bottom: 156, width: 380, height: 164 }),
            },
          },
        }),
      ).toEqual([]);
    }

    // (4i) Commit R35: Full 10 top-level modal containers + `.nc-audio-mixer-popover` zero-reflow
    //      overflow & 4-edge viewport-clip probe (`modal_card_overflow`) coupled directly to `src/ui/styles.css`.
    {
      const liveStylesSrc = fs.readFileSync(path.resolve(REPO_ROOT, 'src/ui/styles.css'), 'utf8');
      const modalSelectors = [
        '.nc-basecamp-shell',
        '.nc-codex-modal',
        '.nc-chronicle-card',
        '.nc-shrine-modal',
        '.nc-sanctuary-modal',
        '.nc-vault-card',
        '.nc-altar-card',
        '.nc-elite-trial-card',
        '.nc-settlement-card',
        '.nc-pact-replace-card',
        '.nc-audio-mixer-popover',
      ] as const;
      for (const sel of modalSelectors) {
        expect(liveStylesSrc).toContain(sel);
      }
      expect(liveStylesSrc).toMatch(/\.nc-basecamp-shell\s*\{[^}]*overflow:\s*hidden/);
      expect(liveStylesSrc).toMatch(/\.nc-codex-modal\s*\{[^}]*overflow:\s*hidden/);
      expect(liveStylesSrc).toMatch(/\.nc-settlement-card\s*\{[^}]*overflow-y:\s*auto/);

      const runModalSurfaceCase = (opts: {
        readonly surfaces: Readonly<Record<string, Record<string, unknown>>>;
        readonly innerWidth?: number;
        readonly innerHeight?: number;
      }): readonly UiLayoutOverflowSample[] => {
        const layoutWin: Record<string, unknown> = {
          innerWidth: opts.innerWidth ?? 1280,
          innerHeight: opts.innerHeight ?? 720,
          performance: { now: () => 0 },
          requestAnimationFrame: () => 0,
          addEventListener: () => {},
          getComputedStyle: (el: Record<string, unknown>) =>
            (el && (el._computedStyle as Record<string, string>)) || {
              overflowX: 'hidden',
              overflowY: 'hidden',
            },
        };
        const layoutDoc = {
          querySelector: (sel: string) => opts.surfaces[sel] ?? null,
          querySelectorAll: () => [],
        };
        new Function(
          'window',
          'document',
          'performance',
          'MutationObserver',
          'PerformanceObserver',
          'CanvasRenderingContext2D',
          PASSIVE_PROBE_SCRIPT,
        )(layoutWin, layoutDoc, layoutWin.performance, undefined, undefined, undefined);
        const probeApi = layoutWin.__ncPlaytestProbe as {
          readonly readUiLayoutOverflows: () => readonly UiLayoutOverflowSample[];
        };
        return probeApi.readUiLayoutOverflows();
      };

      // (a) Healthy modals inside viewport -> 0 overflows
      expect(
        runModalSurfaceCase({
          surfaces: {
            '.nc-shrine-modal': {
              hidden: false,
              clientWidth: 1040,
              scrollWidth: 1040,
              clientHeight: 540,
              scrollHeight: 620,
              textContent: '神龛择遗',
              closest: () => null,
              _computedStyle: { overflowX: 'auto', overflowY: 'auto' },
              getBoundingClientRect: () => ({ left: 120, right: 1160, top: 90, bottom: 630, width: 1040, height: 540 }),
            },
          },
        }),
      ).toEqual([]);

      // (b) CSS Overflow L3 `{ overflowX: 'auto', overflowY: 'auto' }` on `.nc-settlement-card`:
      //     vertical scroll stays allowed, while internal horizontal overflow AND viewport-right clip are BOTH caught!
      const settlementSamples = runModalSurfaceCase({
        surfaces: {
          '.nc-settlement-card': {
            hidden: false,
            clientWidth: 748,
            scrollWidth: 810,
            clientHeight: 620,
            scrollHeight: 820,
            textContent: '凯旋归夜',
            closest: () => null,
            _computedStyle: { overflowX: 'auto', overflowY: 'auto' },
            getBoundingClientRect: () => ({ left: 560, right: 1308, top: 50, bottom: 670, width: 748, height: 620 }),
          },
        },
      });
      expect(
        settlementSamples.some(
          (s) =>
            s.kind === 'modal_card_overflow' &&
            s.selector === '.nc-settlement-card' &&
            s.axis === 'x' &&
            s.scrollPx === 810 &&
            s.clientPx === 748,
        ),
      ).toBe(true);
      expect(
        settlementSamples.some(
          (s) =>
            s.kind === 'modal_card_overflow' &&
            s.selector === '.nc-settlement-card' &&
            s.axis === 'x' &&
            s.scrollPx === 1308 &&
            s.clientPx === 1280,
        ),
      ).toBe(true);
      expect(settlementSamples.some((s) => s.axis === 'y')).toBe(false);

      // (c) `.nc-basecamp-shell` (`overflow: hidden`) vertical clipping caught as `modal_card_overflow` `axis: 'y'`
      const baseCampSamples = runModalSurfaceCase({
        surfaces: {
          '.nc-basecamp-shell': {
            hidden: false,
            clientWidth: 1240,
            scrollWidth: 1240,
            clientHeight: 692,
            scrollHeight: 744,
            textContent: '归灯据点',
            closest: () => null,
            _computedStyle: { overflowX: 'hidden', overflowY: 'hidden' },
            getBoundingClientRect: () => ({ left: 20, right: 1260, top: 14, bottom: 706, width: 1240, height: 692 }),
          },
        },
      });
      expect(
        baseCampSamples.some(
          (s) =>
            s.kind === 'modal_card_overflow' &&
            s.selector === '.nc-basecamp-shell' &&
            s.axis === 'y' &&
            s.scrollPx === 744 &&
            s.clientPx === 692,
        ),
      ).toBe(true);

      // (d) `.nc-audio-mixer-popover` viewport-left/top/bottom clip caught, ancestor-hidden `.nc-vault-card` skipped,
      //     and `innerWidth: 0, innerHeight: 0` emits zero false viewport clips.
      const mixerSamples = runModalSurfaceCase({
        surfaces: {
          '.nc-audio-mixer-popover': {
            hidden: false,
            clientWidth: 252,
            scrollWidth: 252,
            clientHeight: 160,
            scrollHeight: 160,
            textContent: '音量调节',
            closest: () => null,
            _computedStyle: { overflowX: 'visible', overflowY: 'visible' },
            getBoundingClientRect: () => ({ left: -10, right: 242, top: -6, bottom: 735, width: 252, height: 160 }),
          },
          '.nc-vault-card': {
            hidden: false,
            clientWidth: 800,
            scrollWidth: 920,
            clientHeight: 500,
            scrollHeight: 500,
            textContent: '隐藏宝库',
            closest: (sel: string) => (sel === '[hidden]' ? { hidden: true } : null),
            _computedStyle: { overflowX: 'auto', overflowY: 'auto' },
            getBoundingClientRect: () => ({ left: 200, right: 1350, top: 80, bottom: 580, width: 800, height: 500 }),
          },
        },
      });
      expect(
        mixerSamples.some(
          (s) => s.kind === 'modal_card_overflow' && s.selector === '.nc-audio-mixer-popover' && s.sampleText.includes('viewport-left'),
        ),
      ).toBe(true);
      expect(
        mixerSamples.some(
          (s) => s.kind === 'modal_card_overflow' && s.selector === '.nc-audio-mixer-popover' && s.sampleText.includes('viewport-top'),
        ),
      ).toBe(true);
      expect(
        mixerSamples.some(
          (s) => s.kind === 'modal_card_overflow' && s.selector === '.nc-audio-mixer-popover' && s.sampleText.includes('viewport-bottom'),
        ),
      ).toBe(true);
      expect(mixerSamples.some((s) => s.selector === '.nc-vault-card')).toBe(false);
      expect(
        runModalSurfaceCase({
          innerWidth: 0,
          innerHeight: 0,
          surfaces: {
            '.nc-audio-mixer-popover': {
              hidden: false,
              clientWidth: 252,
              scrollWidth: 252,
              clientHeight: 160,
              scrollHeight: 160,
              textContent: '音量调节',
              closest: () => null,
              _computedStyle: { overflowX: 'visible', overflowY: 'visible' },
              getBoundingClientRect: () => ({ left: -10, right: 242, top: -6, bottom: 735, width: 252, height: 160 }),
            },
          },
        }),
      ).toEqual([]);
    }

    // (4d) R25 RedTeam P2-4: formatWalkBurstHeaderLine surfaces (UNSUPPORTED) when longTasks.supported !== true
    expect(
      formatWalkBurstHeaderLine({
        seed: 42,
        motion: 'normal',
        passed: false,
        corridorDir: 'right',
        corridorMaxTiles: 5,
        framePacing: segSupported.framePacing,
        longTasks: segUnsupported.longTasks,
        errors: [],
        desyncErrors: [],
      }),
    ).toContain('lt=0 (UNSUPPORTED)');

    // (5) R26 #3/#6 + R25 RedTeam P1-1: auditPlaytestDocSyntax catches bare-filename citations, missing files,
    // out-of-bounds/inverted line ranges, drifted line symbol/CSS-selector citations, `file.ts:symbol` mismatches,
    // slash-chained second-symbol mismatches, and bogus file-only symbol citations.
    const stylesLines = fs.readFileSync(path.resolve(REPO_ROOT, 'src/ui/styles.css'), 'utf8').split(/\r?\n/);
    const shrineCssLine = stylesLines.findIndex((l) => l.includes('.nc-shrine-backdrop {')) + 1;
    expect(shrineCssLine).toBeGreaterThan(1);
    const shrineModalLines = fs
      .readFileSync(path.resolve(REPO_ROOT, 'src/ui/shrineOfferModal.ts'), 'utf8')
      .split(/\r?\n/);
    const hasHigherLine =
      shrineModalLines.findIndex((l) => l.includes('function hasHigherOpenDialog(')) + 1;
    expect(hasHigherLine).toBeGreaterThan(1);

    const badDoc = [
      'Drifted bare: `ExploreScene.ts:13574-13743`',
      'Bare filename cite: `hud.ts`',
      'Bare symbol cite: `combat.ts:isBossTargetEnemy`',
      'Missing file: `src/does/not-exist.ts:1-5`',
      'Missing :symbol file: `src/does/not-exist.ts:bogusFn`',
      'Bogus :symbol: `src/sim/battle/combat.ts:bogusNonExistentFn`',
      'Missing file-only: `src/does/not-exist.ts` `someFn`',
      'Out of bounds: `src/ui/styles.css:99999`',
      'Inverted range: `src/sim/index.ts:20-10`',
      'Drifted CSS line: `src/ui/styles.css:1-5` `.nc-shrine-backdrop`',
      'Drifted symbol line: `src/ui/shrineOfferModal.ts:1-5` `hasHigherOpenDialog()`',
      'Bogus file symbol: `src/scenes/ExploreScene.ts` `definitelyNonExistentHandler()`',
      'Bogus chained 2nd symbol: `src/sim/index.ts` `hasPendingAltar` / `bogusSecondSym`',
    ].join('\n');
    const badDocErrs = auditPlaytestDocSyntax(badDoc, [], { repoRoot: REPO_ROOT });
    expect(badDocErrs.some((e) => e.includes('repo-relative path') && e.includes('ExploreScene.ts:13574-13743'))).toBe(true);
    expect(badDocErrs.some((e) => e.includes('repo-relative path') && e.includes('hud.ts'))).toBe(true);
    expect(badDocErrs.some((e) => e.includes('repo-relative path') && e.includes('combat.ts:isBossTargetEnemy'))).toBe(true);
    expect(badDocErrs.some((e) => e.includes('file missing') && e.includes('src/does/not-exist.ts:1-5'))).toBe(true);
    expect(badDocErrs.some((e) => e.includes('file missing') && e.includes('src/does/not-exist.ts:bogusFn'))).toBe(true);
    expect(badDocErrs.some((e) => e.includes('symbol mismatch') && e.includes('src/sim/battle/combat.ts:bogusNonExistentFn'))).toBe(true);
    expect(badDocErrs.some((e) => e.includes('file citation missing') && e.includes('src/does/not-exist.ts'))).toBe(true);
    expect(badDocErrs.some((e) => e.includes('out of bounds') && e.includes('src/ui/styles.css:99999'))).toBe(true);
    expect(badDocErrs.some((e) => e.includes('invalid line range') && e.includes('src/sim/index.ts:20-10'))).toBe(true);
    expect(badDocErrs.some((e) => e.includes('symbol mismatch') && e.includes('.nc-shrine-backdrop'))).toBe(true);
    expect(badDocErrs.some((e) => e.includes('symbol mismatch') && e.includes('hasHigherOpenDialog()'))).toBe(true);
    expect(badDocErrs.some((e) => e.includes('file symbol mismatch') && e.includes('definitelyNonExistentHandler()'))).toBe(true);
    expect(badDocErrs.some((e) => e.includes('file symbol mismatch') && e.includes('bogusSecondSym'))).toBe(true);

    const goodDoc = [
      `Valid CSS line: \`src/ui/styles.css:${shrineCssLine}-${shrineCssLine + 4}\` \`.nc-shrine-backdrop\``,
      `Valid symbol line: \`src/ui/shrineOfferModal.ts:${hasHigherLine}-${hasHigherLine + 2}\` \`hasHigherOpenDialog()\``,
      'Valid :symbol cite: `src/sim/battle/combat.ts:isBossTargetEnemy`',
      'Valid file+chained symbols: `src/sim/index.ts` `hasPendingAltar` / `hasPendingEliteTrial`',
    ].join('\n');
    expect(auditPlaytestDocSyntax(goodDoc, [], { repoRoot: REPO_ROOT })).toEqual([]);
  });

  it('Red-Team [P1] playthrough.ts: F5 first boss battle captures boss-battle-f5 immediately on entry without skipping or mislabeling', () => {
    expect(
      resolveBattleAutoScreenshotName({
        isBossBattle: true,
        floor: 5,
        flags: { capturedBattleShot: true, capturedBossShot: false, capturedFinalBossShot: false },
      }),
    ).toBe('boss-battle-f5');
    expect(
      resolveBattleAutoScreenshotName({
        isBossBattle: true,
        floor: 5,
        flags: { capturedBattleShot: true, capturedBossShot: false, capturedFinalBossShot: true },
      }),
    ).toBeNull();
    expect(
      resolveBattleAutoScreenshotName({
        isBossBattle: false,
        floor: 1,
        flags: { capturedBattleShot: false, capturedBossShot: false, capturedFinalBossShot: false },
      }),
    ).toBe('battle-ready');
    expect(
      resolveBattleAutoScreenshotName({
        isBossBattle: true,
        floor: 3,
        flags: { capturedBattleShot: true, capturedBossShot: false, capturedFinalBossShot: false },
      }),
    ).toBe('boss-battle');
    expect(
      resolveBattleAutoScreenshotName({
        isBossBattle: true,
        floor: 5,
        flags: { capturedBattleShot: true, capturedBossShot: true, capturedFinalBossShot: false },
      }),
    ).toBe('boss-battle-f5');
  });

  it('25. R33 QualityRetro Audit (#1/#3): fail-closed NaN/negative perf & battle-entry budgets + 0448cb26 cancelActiveResumeWait / formatCampaignSuiteHeaderLines / aggregateProbeTelemetry guards', async () => {
    const cleanFp: FramePacingSummary = {
      totalFrames: 600,
      medianMs: 16.7,
      effectiveHz: 60,
      maxFrameMs: 33.3,
      p95Ms: 16.8,
      p99Ms: 16.8,
      over20ms: 1,
      over33ms: 0,
      over50ms: 0,
      droppedFramesVsMedian: 1,
      maxExcessOverMedianMs: 16.6,
      bootFrames: 10,
      bootMaxFrameMs: 50,
    };
    const cleanLt: LongTaskSummary = {
      supported: true,
      bootCount: 0,
      bootMaxMs: 0,
      gameplayCount: 0,
      gameplayMaxMs: 0,
      gameplayTotalMs: 0,
      totalCount: 0,
      maxDurationMs: 0,
    };
    const cleanSeg = {
      frames: 300,
      medianMs: 16.7,
      effectiveHz: 60,
      p95Ms: 16.8,
      p99Ms: 16.8,
      maxFrameMs: 33.3,
      over33ms: 0,
      over50ms: 0,
      droppedFramesVsMedian: 1,
      bootMaxFrameMs: 50,
      bootLongTasks: 0,
      gameplayLongTasks: 0,
      longTasksSupported: true,
    };

    // (1a) validateRunPerfBudget MUST fail closed on NaN / Infinity / negative metrics (60Hz & low-Hz)
    expect(
      validateRunPerfBudget({ runLabel: 'clean', framePacing: cleanFp, longTasks: cleanLt }),
    ).toEqual([]);
    expect(
      validateRunPerfBudget({
        runLabel: 'nan-frames',
        framePacing: { ...cleanFp, totalFrames: Number.NaN },
        longTasks: cleanLt,
      }).some((e) => e.includes('unmeasured frame pacing')),
    ).toBe(true);
    expect(
      validateRunPerfBudget({
        runLabel: 'nan-lt',
        framePacing: cleanFp,
        longTasks: { ...cleanLt, gameplayCount: Number.NaN },
      }).length,
    ).toBeGreaterThan(0);
    expect(
      validateRunPerfBudget({
        runLabel: 'neg-lt',
        framePacing: cleanFp,
        longTasks: { ...cleanLt, gameplayCount: -1 },
      }).length,
    ).toBeGreaterThan(0);
    expect(
      validateRunPerfBudget({
        runLabel: 'nan-resume-timeout',
        framePacing: cleanFp,
        longTasks: cleanLt,
        resumeTimeoutCount: Number.NaN,
      }).length,
    ).toBeGreaterThan(0);
    expect(
      validateRunPerfBudget({
        runLabel: 'nan-over50',
        framePacing: { ...cleanFp, over50ms: Number.NaN },
        longTasks: cleanLt,
      }).length,
    ).toBeGreaterThan(0);
    expect(
      validateRunPerfBudget({
        runLabel: 'nan-max-60hz',
        framePacing: { ...cleanFp, maxFrameMs: Number.NaN },
        longTasks: cleanLt,
      }).length,
    ).toBeGreaterThan(0);
    expect(
      validateRunPerfBudget({
        runLabel: 'nan-max-lowhz',
        framePacing: { ...cleanFp, medianMs: 41.7, effectiveHz: 24, maxFrameMs: Number.NaN },
        longTasks: cleanLt,
      }).length,
    ).toBeGreaterThan(0);
    expect(
      validateRunPerfBudget({
        runLabel: 'neg-max-60hz',
        framePacing: { ...cleanFp, maxFrameMs: -5 },
        longTasks: cleanLt,
      }).length,
    ).toBeGreaterThan(0);
    expect(
      validateRunPerfBudget({
        runLabel: 'neg-max-lowhz',
        framePacing: { ...cleanFp, medianMs: 41.7, effectiveHz: 24, maxFrameMs: -5 },
        longTasks: cleanLt,
      }).length,
    ).toBeGreaterThan(0);
    expect(
      validateRunPerfBudget(
        { runLabel: 'seg-nan-frames', framePacing: cleanFp, longTasks: cleanLt },
        { preReload: cleanSeg, postReload: { ...cleanSeg, frames: Number.NaN } },
      ).some((e) => e.includes('unmeasured reload segment')),
    ).toBe(true);
    expect(
      validateRunPerfBudget(
        { runLabel: 'seg-nan-lt', framePacing: cleanFp, longTasks: cleanLt },
        { preReload: cleanSeg, postReload: { ...cleanSeg, gameplayLongTasks: Number.NaN } },
      ).length,
    ).toBeGreaterThan(0);
    expect(
      validateRunPerfBudget(
        { runLabel: 'seg-nan-over50', framePacing: cleanFp, longTasks: cleanLt },
        { preReload: cleanSeg, postReload: { ...cleanSeg, over50ms: Number.NaN } },
      ).length,
    ).toBeGreaterThan(0);
    expect(
      validateRunPerfBudget(
        { runLabel: 'seg-nan-lowhz', framePacing: cleanFp, longTasks: cleanLt },
        {
          preReload: cleanSeg,
          postReload: { ...cleanSeg, medianMs: 41.7, effectiveHz: 24, maxFrameMs: Number.NaN },
        },
      ).length,
    ).toBeGreaterThan(0);
    expect(
      validateRunPerfBudget(
        { runLabel: 'seg-neg-max-60hz', framePacing: cleanFp, longTasks: cleanLt },
        { preReload: cleanSeg, postReload: { ...cleanSeg, maxFrameMs: -1 } },
      ).length,
    ).toBeGreaterThan(0);
    expect(
      validateRunPerfBudget(
        { runLabel: 'seg-neg-max-lowhz', framePacing: cleanFp, longTasks: cleanLt },
        {
          preReload: cleanSeg,
          postReload: { ...cleanSeg, medianMs: 41.7, effectiveHz: 24, maxFrameMs: -1 },
        },
      ).length,
    ).toBeGreaterThan(0);

    // (1b) validateBattleEntries MUST fail closed on NaN / <=0 frameCount and non-finite stall/duration metrics
    const cleanEntry = {
      battleIndex: 2,
      floor: 1,
      isBoss: false,
      speciesId: 'seal_ink',
      expectedTotalMs: 420,
      expectedInputUnlockMs: 280,
      hudVisibleMs: 274,
      entranceDurationMs: 288,
      frameCount: 17,
      medianMs: 16.7,
      effectiveHz: 60,
      maxFrameMs: 16.8,
      p95FrameMs: 16.8,
      droppedFramesVsMedian: 0,
      maxExcessOverMedianMs: 0.1,
      framesOver20ms: 0,
      framesOver33ms: 0,
      framesOver50ms: 0,
      longTasksCount: 0,
      longTasksMaxMs: 0,
    };
    const mkBattleTarget = (entryOverride: Partial<typeof cleanEntry>, fpOverride?: Partial<FramePacingSummary>) => [
      {
        runLabel: 'be-check',
        motion: 'normal' as const,
        framePacing: { ...cleanFp, ...fpOverride },
        battleEntries: [{ ...cleanEntry, ...entryOverride }],
      },
    ];
    expect(validateBattleEntries(mkBattleTarget({}), 'normal')).toEqual([]);
    expect(validateBattleEntries(mkBattleTarget({ frameCount: Number.NaN }), 'normal').length).toBeGreaterThan(0);
    expect(validateBattleEntries(mkBattleTarget({ frameCount: -3 }), 'normal').length).toBeGreaterThan(0);
    expect(validateBattleEntries(mkBattleTarget({ framesOver50ms: Number.NaN }), 'normal').length).toBeGreaterThan(0);
    expect(validateBattleEntries(mkBattleTarget({ maxFrameMs: Number.NaN }), 'normal').length).toBeGreaterThan(0);
    expect(
      validateBattleEntries(
        mkBattleTarget(
          { medianMs: 41.7, effectiveHz: 24, maxFrameMs: Number.NaN },
          { medianMs: 41.7, effectiveHz: 24 },
        ),
        'normal',
      ).length,
    ).toBeGreaterThan(0);
    expect(validateBattleEntries(mkBattleTarget({ longTasksCount: Number.NaN }), 'normal').length).toBeGreaterThan(0);
    expect(validateBattleEntries(mkBattleTarget({ entranceDurationMs: Number.NaN }), 'normal').length).toBeGreaterThan(0);
    expect(validateBattleEntries(mkBattleTarget({ maxFrameMs: -2 }), 'normal').length).toBeGreaterThan(0);
    expect(
      validateBattleEntries(
        mkBattleTarget(
          { medianMs: 41.7, effectiveHz: 24, maxFrameMs: -2 },
          { medianMs: 41.7, effectiveHz: 24 },
        ),
        'normal',
      ).length,
    ).toBeGreaterThan(0);
    // Single-mutation checks (R36 #6): each invalid field fails independently with exact diagnostic
    expect(
      validateBattleEntries(mkBattleTarget({ entranceDurationMs: -10 }), 'normal').some((e) =>
        e.includes('invalid entranceDurationMs=-10'),
      ),
    ).toBe(true);
    expect(
      validateBattleEntries(
        mkBattleTarget({ expectedInputUnlockMs: 0, entranceDurationMs: 288 }),
        'normal',
      ).some((e) => e.includes('expected=0ms')),
    ).toBe(true);
    // Non-finite / negative entranceDurationMs MUST NOT poison cross-motion `mean()` under `motionOption === 'both'`
    const crossMotionBadErrors = validateBattleEntries(
      [
        {
          runLabel: 'cm-normal',
          seed: 42,
          motion: 'normal',
          framePacing: cleanFp,
          battleEntries: [
            { ...cleanEntry, battleIndex: 2, entranceDurationMs: 288 },
            { ...cleanEntry, battleIndex: 3, entranceDurationMs: Number.NaN },
            { ...cleanEntry, battleIndex: 4, entranceDurationMs: -10 },
          ],
        },
        {
          runLabel: 'cm-reduced',
          seed: 42,
          motion: 'os-reduced',
          framePacing: cleanFp,
          battleEntries: [{ ...cleanEntry, battleIndex: 2, expectedInputUnlockMs: 200, entranceDurationMs: 205 }],
        },
      ],
      'both',
    );
    expect(crossMotionBadErrors.some((e) => e.includes('invalid entranceDurationMs=NaN'))).toBe(true);
    expect(crossMotionBadErrors.some((e) => e.includes('invalid entranceDurationMs=-10'))).toBe(true);
    expect(
      crossMotionBadErrors.some((e) => !e.includes('invalid entranceDurationMs') && e.includes('NaN')),
    ).toBe(false);

    // (2a) formatCampaignSuiteHeaderLines (`0448cb26`) emits LOW_HZ tag + ordered PerfNote lines
    const lowHzEnv = {
      gitSha: 'e83ef2bd',
      chromeVersion: 'Chrome/158',
      rendererMode: 'hardware-gpu' as const,
      gpuDisabled: false,
      measuredHz: 24,
      viewport: '1280x720',
      devicePixelRatio: 1,
    };
    const headerLines = formatCampaignSuiteHeaderLines(lowHzEnv, ['note-alpha', 'note-beta']);
    expect(headerLines).toHaveLength(3);
    expect(headerLines[0]).toContain(LOW_HZ_NON_COMPARABLE_TAG);
    expect(headerLines[0]).toContain('measuredHz=24Hz');
    expect(headerLines[1]).toBe('PerfNote: note-alpha');
    expect(headerLines[2]).toBe('PerfNote: note-beta');
    expect(formatCampaignSuiteHeaderLines({ ...lowHzEnv, measuredHz: 60 }, [])).toHaveLength(1);
    expect(formatCampaignSuiteHeaderLines({ ...lowHzEnv, measuredHz: 60 })[0]).not.toContain(
      LOW_HZ_NON_COMPARABLE_TAG,
    );

    // (2b) cancelActiveResumeWait (`0448cb26`): both pausePerfRecording() and resetPerfBuffers()
    //      immediately cancel pending waitResumeSettled timer & pollRafId, resolve to true, and keep resumeTimeoutCount === 0
    for (const cancelMode of ['pause', 'reset'] as const) {
      let nowMs = 100;
      let nextRafId = 1;
      const rafCallbacks = new Map<number, (ts: number) => void>();
      const cancelledRafIds: number[] = [];
      let nextTimerId = 1;
      const timers = new Map<number, () => void>();
      const clearedTimerIds: number[] = [];
      const probeWin: Record<string, unknown> = {
        performance: { now: () => nowMs },
        requestAnimationFrame: (cb: (ts: number) => void) => {
          const id = nextRafId++;
          rafCallbacks.set(id, cb);
          return id;
        },
        cancelAnimationFrame: (id: number) => {
          cancelledRafIds.push(id);
          rafCallbacks.delete(id);
        },
        setTimeout: (cb: () => void) => {
          const id = nextTimerId++;
          timers.set(id, cb);
          return id;
        },
        clearTimeout: (id: number) => {
          clearedTimerIds.push(id);
          timers.delete(id);
        },
        addEventListener: () => {},
      };
      const probeDoc = {
        querySelector: () => null,
        querySelectorAll: () => [],
      };
      new Function(
        'window',
        'document',
        'performance',
        'MutationObserver',
        'PerformanceObserver',
        'CanvasRenderingContext2D',
        'setTimeout',
        'clearTimeout',
        'requestAnimationFrame',
        'cancelAnimationFrame',
        PASSIVE_PROBE_SCRIPT,
      )(
        probeWin,
        probeDoc,
        probeWin.performance,
        undefined,
        undefined,
        undefined,
        probeWin.setTimeout,
        probeWin.clearTimeout,
        probeWin.requestAnimationFrame,
        probeWin.cancelAnimationFrame,
      );
      const api = probeWin.__ncPlaytestProbe as {
        readonly pausePerfRecording: () => number | null;
        readonly resumePerfRecording: () => number;
        readonly resetPerfBuffers: () => void;
        readonly waitResumeSettled: (maxWaitMs?: number) => Promise<boolean>;
        readonly getPerfPauseState: () => { readonly resumeTimeoutCount: number };
      };
      // Fire 1 initial rAF so prevRafTs is populated (causing resumePerfRecording to enter drain wait)
      const firstRafEntry = [...rafCallbacks.entries()][0];
      expect(firstRafEntry).toBeDefined();
      rafCallbacks.delete(firstRafEntry![0]);
      firstRafEntry![1](nowMs);

      nowMs += 16.7;
      api.pausePerfRecording();
      nowMs += 10;
      api.resumePerfRecording();

      const waitPromise = api.waitResumeSettled(600);
      expect(timers.size).toBe(1);
      const pendingTimerId = [...timers.keys()][0]!;
      const pendingPollRafId = [...rafCallbacks.keys()].at(-1)!;

      if (cancelMode === 'pause') {
        api.pausePerfRecording();
      } else {
        api.resetPerfBuffers();
      }

      const settled = await waitPromise;
      expect(settled).toBe(true);
      expect(clearedTimerIds).toContain(pendingTimerId);
      expect(cancelledRafIds).toContain(pendingPollRafId);
      expect(api.getPerfPauseState().resumeTimeoutCount).toBe(0);
    }

    // (2c) aggregateProbeTelemetry (`0448cb26` + `[R65-2]`): forged finite 60Hz on 0/NaN-frame segments
    //      emits segmentHzDriftWarning AND strictly poisons medianMs/effectiveHz to NaN (while genuine
    //      empty 0-frame/0ms/0Hz segments still report totalFrames=0, medianMs=0, effectiveHz=0),
    //      failing closed in validateRunPerfBudget!
    for (const badFrames of [0, Number.NaN]) {
      const badSeg: ProbeTelemetrySegment = {
        errors: [],
        warnings: [],
        framePacing: { ...cleanFp, totalFrames: badFrames, medianMs: 16.7, effectiveHz: 60 },
        longTasks: cleanLt,
        battleEntries: [],
        rawFrames: { gameplayFrameDeltas: [], bootFrameDeltas: [] },
      };
      const singleAgg = aggregateProbeTelemetry([badSeg]);
      expect(singleAgg.segmentHzDriftWarning).toContain('Segment telemetry incomplete: 1/1 segment recorded');
      expect(
        validateRunPerfBudget({
          runLabel: `agg-single-${String(badFrames)}`,
          framePacing: singleAgg.framePacing,
          longTasks: singleAgg.longTasks,
          segmentHzDriftWarning: singleAgg.segmentHzDriftWarning,
        }).length,
      ).toBeGreaterThanOrEqual(2);

      const multiAgg = aggregateProbeTelemetry([badSeg, badSeg]);
      expect(multiAgg.segmentHzDriftWarning).toContain('seg#1');
      expect(multiAgg.segmentHzDriftWarning).toContain('seg#2');
      expect(multiAgg.framePacing.totalFrames).toBe(0);
      expect(Number.isNaN(multiAgg.framePacing.medianMs)).toBe(true);
      expect(Number.isNaN(multiAgg.framePacing.effectiveHz)).toBe(true);
    }
    const cleanEmptySeg: ProbeTelemetrySegment = {
      errors: [],
      warnings: [],
      framePacing: {
        totalFrames: 0,
        medianMs: 0,
        effectiveHz: 0,
        maxFrameMs: 0,
        p95Ms: 0,
        p99Ms: 0,
        over20ms: 0,
        over33ms: 0,
        over50ms: 0,
        droppedFramesVsMedian: 0,
        maxExcessOverMedianMs: 0,
        bootFrames: 0,
        bootMaxFrameMs: 0,
      },
      longTasks: cleanLt,
      battleEntries: [],
      rawFrames: { gameplayFrameDeltas: [], bootFrameDeltas: [] },
    };
    const multiEmptyAgg = aggregateProbeTelemetry([cleanEmptySeg, cleanEmptySeg]);
    expect(multiEmptyAgg.segmentHzDriftWarning).toContain('seg#1');
    expect(multiEmptyAgg.framePacing.totalFrames).toBe(0);
    expect(multiEmptyAgg.framePacing.medianMs).toBe(0);
    expect(multiEmptyAgg.framePacing.effectiveHz).toBe(0);
  });

  it('26. R36 4-Axis Quality Spot-Audit (#1–#4): KeyH + live popover inspection, fatal hard UI layout violations, contradictory 60Hz/LongTask budgets & cross-motion caliber guards', async () => {
    const cleanFp: FramePacingSummary = {
      totalFrames: 600,
      medianMs: 16.7,
      effectiveHz: 60,
      maxFrameMs: 33.3,
      p95Ms: 16.8,
      p99Ms: 16.8,
      over20ms: 1,
      over33ms: 0,
      over50ms: 0,
      droppedFramesVsMedian: 1,
      maxExcessOverMedianMs: 16.6,
      bootFrames: 10,
      bootMaxFrameMs: 50,
    };
    const cleanLt: LongTaskSummary = {
      supported: true,
      bootCount: 0,
      bootMaxMs: 0,
      gameplayCount: 0,
      gameplayMaxMs: 0,
      gameplayTotalMs: 0,
      totalCount: 0,
      maxDurationMs: 0,
    };
    const cleanSeg = {
      frames: 300,
      medianMs: 16.7,
      effectiveHz: 60,
      p95Ms: 16.8,
      p99Ms: 16.8,
      maxFrameMs: 33.3,
      over33ms: 0,
      over50ms: 0,
      droppedFramesVsMedian: 1,
      bootMaxFrameMs: 50,
      bootLongTasks: 0,
      gameplayLongTasks: 0,
      longTasksSupported: true,
    };
    const cleanEntry = {
      battleIndex: 2,
      floor: 1,
      isBoss: false,
      speciesId: 'seal_ink',
      expectedTotalMs: 420,
      expectedInputUnlockMs: 280,
      hudVisibleMs: 274,
      entranceDurationMs: 288,
      frameCount: 17,
      medianMs: 16.7,
      effectiveHz: 60,
      maxFrameMs: 16.8,
      p95FrameMs: 16.8,
      droppedFramesVsMedian: 0,
      maxExcessOverMedianMs: 0.1,
      framesOver20ms: 0,
      framesOver33ms: 0,
      framesOver50ms: 0,
      longTasksCount: 0,
      longTasksMaxMs: 0,
    };

    // (#3a) Contradictory 60Hz `over50ms === 0 && maxFrameMs > 50` MUST fail closed across run, reloadSegments & battleEntries
    expect(
      validateRunPerfBudget({
        runLabel: 'contra-run',
        framePacing: { ...cleanFp, over50ms: 0, maxFrameMs: 85.4 },
        longTasks: cleanLt,
      }).some((e) => e.includes('85.4ms')),
    ).toBe(true);
    expect(
      validateRunPerfBudget(
        { runLabel: 'contra-seg', framePacing: cleanFp, longTasks: cleanLt },
        { preReload: cleanSeg, postReload: { ...cleanSeg, over50ms: 0, maxFrameMs: 72.1 } },
      ).some((e) => e.includes('72.1ms')),
    ).toBe(true);
    expect(
      validateBattleEntries(
        [
          {
            runLabel: 'contra-be',
            motion: 'normal',
            framePacing: cleanFp,
            battleEntries: [{ ...cleanEntry, framesOver50ms: 0, maxFrameMs: 66.7 }],
          },
        ],
        'normal',
      ).some((e) => e.includes('66.7ms')),
    ).toBe(true);

    // (#3b) Unvalidated `gameplayMaxMs`/`gameplayTotalMs`/`longTasksMaxMs` MUST fail closed on NaN, negative, or count===0 && max/total > 0
    for (const badLt of [
      { ...cleanLt, gameplayMaxMs: Number.NaN },
      { ...cleanLt, gameplayMaxMs: -1 },
      { ...cleanLt, gameplayMaxMs: 74 },
      { ...cleanLt, gameplayTotalMs: Number.NaN },
      { ...cleanLt, gameplayTotalMs: -2 },
      { ...cleanLt, gameplayTotalMs: 52 },
    ]) {
      expect(
        validateRunPerfBudget({ runLabel: 'bad-lt', framePacing: cleanFp, longTasks: badLt }).some((e) =>
          e.includes('invalid gameplay LongTask metrics'),
        ),
      ).toBe(true);
    }
    for (const badMax of [Number.NaN, -1, 74]) {
      expect(
        validateBattleEntries(
          [
            {
              runLabel: 'bad-be-lt',
              motion: 'normal',
              framePacing: cleanFp,
              battleEntries: [{ ...cleanEntry, longTasksCount: 0, longTasksMaxMs: badMax }],
            },
          ],
          'normal',
        ).some((e) => e.includes('invalid LongTask metrics')),
      ).toBe(true);
    }

    // (#1) KeyH descriptor in cdp.ts + `inspectLiveBattlePopovers` opens all 6 live popovers, samples overflows, and cleans up via Escape + blur
    const keyH = resolveKeyDescriptor('KeyH');
    expect(keyH).toEqual({ key: 'h', code: 'KeyH', windowsVirtualKeyCode: 72, text: 'h' });
    expect(resolveKeyDescriptor('NonExistentKey')).toBeNull();

    const keysPressed: string[] = [];
    const evalScripts: string[] = [];
    const openState = new Set<string>();
    let disabledSlotFocused = false;
    let enabledSecondSlotFocused = false;
    let pactBtnFocused = false;
    const mockFocusDom = {
      querySelectorAll: (sel: string) => {
        if (sel === '.nc-battle-action-btn--pact') {
          return [
            {
              hidden: false,
              disabled: false,
              closest: () => null,
              focus: () => {
                pactBtnFocused = true;
                openState.add('.nc-pact-popover');
              },
            },
          ];
        }
        if (sel === '.nc-party-slot:not(.nc-party-slot--empty):not(.nc-party-slot--active)') {
          return [
            {
              hidden: false,
              disabled: true, // fainted slot #2 MUST be skipped!
              closest: () => null,
              focus: () => {
                disabledSlotFocused = true;
              },
            },
            {
              hidden: false,
              disabled: false, // living bench slot #3 MUST receive focus!
              closest: () => null,
              focus: () => {
                enabledSecondSlotFocused = true;
                openState.add('.nc-party-affix-popover');
              },
            },
          ];
        }
        return [];
      },
    };
    const mockPopoverPage = {
      pressKey: async (k: string) => {
        keysPressed.push(k);
        if (k === 'KeyH') openState.add('.nc-battle-log-drawer');
        if (k === 'KeyT') openState.add('.nc-target-popover');
        if (k === 'Escape') openState.clear();
      },
      waitAnimationFrame: async () => {},
      evaluate: async <T,>(expr: string): Promise<T> => {
        evalScripts.push(expr);
        if (expr.includes('querySelectorAll') && expr.includes('.focus(')) {
          // Execute the real `focusFirstMatching` inline script against mock DOM (R37B #2)
          return (new Function('document', `return ${expr}`)(mockFocusDom) as T);
        }
        if (expr.includes('.nc-skill-inspect-btn')) {
          openState.add('.nc-skill-popover');
          return true as unknown as T;
        }
        if (expr.includes('.nc-audio-mixer-toggle')) {
          openState.add('.nc-audio-mixer-popover');
          return true as unknown as T;
        }
        if (expr.includes('.nc-relic-slot')) {
          openState.add('.nc-relic-popover');
          return true as unknown as T;
        }
        if (expr.includes('readUiLayoutOverflows')) {
          if (openState.has('.nc-skill-popover')) {
            return [
              {
                kind: 'battle_popover_overflow',
                selector: '.nc-skill-popover',
                axis: 'y',
                scrollPx: 180,
                clientPx: 126,
                sampleText: 'skill overflow',
              },
            ] as unknown as T;
          }
          return [] as unknown as T;
        }
        for (const sel of LIVE_BATTLE_POPOVER_SELECTORS) {
          if (expr.includes(JSON.stringify(sel))) {
            return openState.has(sel) as unknown as T;
          }
        }
        return undefined as unknown as T;
      },
    } as unknown as CdpPage;

    const inspectRes = await inspectLiveBattlePopovers(
      mockPopoverPage,
      new Set(LIVE_BATTLE_POPOVER_SELECTORS),
    );
    expect(inspectRes.openedSelectors).toEqual([...LIVE_BATTLE_POPOVER_SELECTORS]);
    expect(pactBtnFocused).toBe(true);
    expect(disabledSlotFocused).toBe(false);
    expect(enabledSecondSlotFocused).toBe(true);
    expect(keysPressed).toContain('KeyH');
    expect(keysPressed.filter((k) => k === 'Escape').length).toBeGreaterThanOrEqual(
      LIVE_BATTLE_POPOVER_SELECTORS.length,
    );
    expect(evalScripts.some((s) => s.includes('active.blur'))).toBe(true);
    expect(openState.size).toBe(0);
    expect(
      inspectRes.samplesByCheckpoint.some(
        (c) =>
          c.checkpoint === 'battle-popover:.nc-skill-popover' &&
          c.samples.some((s) => s.kind === 'battle_popover_overflow'),
      ),
    ).toBe(true);

    // R37B #3: even when `readUiLayoutOverflows` throws while `.nc-audio-mixer-popover` is open,
    // `finally` MUST call `blurActive()` AFTER `Escape` (clearing focus restored to `.nc-audio-mixer-toggle`).
    const throwTrace: string[] = [];
    const throwingMixerPage = {
      pressKey: async (k: string) => {
        throwTrace.push(`key:${k}`);
      },
      waitAnimationFrame: async () => {},
      evaluate: async <T,>(expr: string): Promise<T> => {
        if (expr.includes('.nc-audio-mixer-toggle')) return true as unknown as T;
        if (expr.includes('".nc-audio-mixer-popover"')) return true as unknown as T;
        if (expr.includes('readUiLayoutOverflows')) throw new Error('simulated-cdp-err');
        if (expr.includes('active.blur')) throwTrace.push('blur');
        return undefined as unknown as T;
      },
    } as unknown as CdpPage;
    await expect(
      inspectLiveBattlePopovers(throwingMixerPage, new Set(['.nc-audio-mixer-popover'])),
    ).rejects.toThrow('simulated-cdp-err');
    const lastEscIdx = throwTrace.lastIndexOf('key:Escape');
    const lastBlurIdx = throwTrace.lastIndexOf('blur');
    expect(lastEscIdx).toBeGreaterThanOrEqual(0);
    expect(lastBlurIdx).toBeGreaterThan(lastEscIdx);

    // (#4) Cross-run & cross-motion comparability: non-finite seed, mixed seeded/unseeded, mixed `floors` (incl. defined vs omitted),
    //      and mixed `rendererMode` (incl. defined vs omitted) MUST fail closed under both `normal` and `both`!
    expect(
      validateBattleEntries(
        [{ runLabel: 'nan-seed', seed: Number.NaN, motion: 'normal', framePacing: cleanFp, battleEntries: [cleanEntry] }],
        'normal',
      ).some((e) => e.includes('non-finite seed=NaN')),
    ).toBe(true);
    expect(
      validateBattleEntries(
        [
          { runLabel: 'f5-a', seed: 42, floors: 5, motion: 'normal', framePacing: cleanFp, battleEntries: [cleanEntry] },
          { runLabel: 'f-missing', seed: 42, motion: 'normal', framePacing: cleanFp, battleEntries: [cleanEntry] },
        ],
        'normal',
      ).some((e) => e.includes('mixed floor targets') && e.includes('f-missing')),
    ).toBe(true);
    expect(
      validateBattleEntries(
        [
          { runLabel: 'sw-a', seed: 42, rendererMode: 'software-60hz', motion: 'normal', framePacing: cleanFp, battleEntries: [cleanEntry] },
          { runLabel: 'rm-missing', seed: 42, motion: 'normal', framePacing: cleanFp, battleEntries: [cleanEntry] },
        ],
        'normal',
      ).some((e) => e.includes('mixed renderer modes') && e.includes('rm-missing')),
    ).toBe(true);
    const mixedSeedErrors = validateBattleEntries(
      [
        {
          runLabel: 'seeded-normal',
          seed: 42,
          motion: 'normal',
          framePacing: cleanFp,
          battleEntries: [cleanEntry],
        },
        {
          runLabel: 'unseeded-reduced',
          motion: 'os-reduced',
          framePacing: cleanFp,
          battleEntries: [{ ...cleanEntry, expectedInputUnlockMs: 200, entranceDurationMs: 205 }],
        },
      ],
      'both',
    );
    expect(mixedSeedErrors.some((e) => e.includes('seeded') && e.includes('unseeded'))).toBe(true);

    // R37B #1: duplicate `runLabel` mixing seeded & unseeded runs MUST still fail closed (no runLabel-join bypass),
    // and `seed: NaN` MUST NOT be silently merged into a valid single-seed group!
    const dupLabelMixedSeedErrors = validateBattleEntries(
      [
        { runLabel: 'dup', seed: 42, motion: 'normal', framePacing: cleanFp, battleEntries: [cleanEntry] },
        {
          runLabel: 'dup',
          motion: 'os-reduced',
          framePacing: cleanFp,
          battleEntries: [{ ...cleanEntry, expectedInputUnlockMs: 200, entranceDurationMs: 205 }],
        },
      ],
      'both',
    );
    expect(dupLabelMixedSeedErrors.some((e) => e.includes('mixed seeded') && e.includes('unseeded'))).toBe(true);

    const nanWithSeedErrors = validateBattleEntries(
      [
        { runLabel: 'valid-42', seed: 42, motion: 'normal', framePacing: cleanFp, battleEntries: [cleanEntry] },
        {
          runLabel: 'nan-reduced',
          seed: Number.NaN,
          motion: 'ui-reduced',
          framePacing: cleanFp,
          battleEntries: [{ ...cleanEntry, expectedInputUnlockMs: 200, entranceDurationMs: 205 }],
        },
      ],
      'both',
    );
    expect(nanWithSeedErrors.some((e) => e.includes('non-finite seed=NaN'))).toBe(true);
    expect(nanWithSeedErrors.some((e) => e.includes('mixed seeded'))).toBe(false);

    // R37B #2: `validateCampaignCrossMotionBattleEntries` propagates `environment.rendererMode` and rewrites error prefix
    const campRendererErrors = validateCampaignCrossMotionBattleEntries(
      [
        {
          environment: { rendererMode: 'software-60hz' },
          run1: { runLabel: 'camp-sw-r1', motion: 'normal', framePacing: cleanFp, battleEntries: [cleanEntry] },
          run2: null,
        },
        {
          environment: { rendererMode: 'hardware-gpu' },
          run1: {
            runLabel: 'camp-gpu-r1',
            motion: 'os-reduced',
            framePacing: cleanFp,
            battleEntries: [{ ...cleanEntry, expectedInputUnlockMs: 200, entranceDurationMs: 205 }],
          },
          run2: null,
        },
      ],
      'both',
    );
    expect(campRendererErrors.some((e) => e.includes('motion=both (run1): mixed renderer modes'))).toBe(true);

    const mixedFloorErrors = validateBattleEntries(
      [
        {
          runLabel: 'f3-normal',
          seed: 42,
          floors: 3,
          motion: 'normal',
          framePacing: cleanFp,
          battleEntries: [cleanEntry],
        },
        {
          runLabel: 'f5-reduced',
          seed: 42,
          floors: 5,
          motion: 'os-reduced',
          framePacing: cleanFp,
          battleEntries: [{ ...cleanEntry, expectedInputUnlockMs: 200, entranceDurationMs: 205 }],
        },
      ],
      'both',
    );
    expect(mixedFloorErrors.some((e) => e.includes('mixed floor targets'))).toBe(true);

    const mixedRendererErrors = validateBattleEntries(
      [
        {
          runLabel: 'sw-normal',
          seed: 42,
          rendererMode: 'software-60hz',
          motion: 'normal',
          framePacing: cleanFp,
          battleEntries: [cleanEntry],
        },
        {
          runLabel: 'gpu-reduced',
          seed: 42,
          rendererMode: 'hardware-gpu',
          motion: 'os-reduced',
          framePacing: cleanFp,
          battleEntries: [{ ...cleanEntry, expectedInputUnlockMs: 200, entranceDurationMs: 205 }],
        },
      ],
      'both',
    );
    expect(mixedRendererErrors.some((e) => e.includes('mixed renderer modes'))).toBe(true);

    // (#2) Hard UI layout violations MUST fail `evaluatePlaythroughOutcomeFailures` & `collectHardUiLayoutFailures`, while `synergy_pill_clipped` stays informational
    expect(isHardUiLayoutViolationKind('synergy_pill_clipped')).toBe(false);
    expect(isHardUiLayoutViolationKind('modal_card_overflow')).toBe(true);
    expect(
      collectHardUiLayoutFailures('clean-info', [
        {
          kind: 'synergy_pill_clipped',
          selector: '.nc-synergy-strip .nc-synergy-pill',
          axis: 'x',
          maxScrollPx: 1320,
          minClientPx: 1254,
          count: 1,
          firstCheckpoint: 'final-dom',
          sampleText: '❖ 破盾 3件·极鸣',
        },
      ]),
    ).toEqual([]);
    const baseRun = {
      runLabel: 'layout-gate',
      errors: [] as readonly BrowserErrorEvent[],
      desyncErrors: [] as readonly string[],
      battleChasePillLeaks: 0,
      motionVerification: {
        preset: 'normal' as const,
        osReducedMedia: false,
        motionBtnText: '动效: 完整',
        motionBtnTitle: '',
        motionAttr: 'full',
        passed: true,
        notes: [] as readonly string[],
      },
      outcome: 'victory' as const,
      framePacing: cleanFp,
      longTasks: cleanLt,
    };
    expect(
      evaluatePlaythroughOutcomeFailures(
        {
          ...baseRun,
          uiLayoutWarnings: [
            {
              kind: 'synergy_pill_clipped',
              selector: '.nc-synergy-strip .nc-synergy-pill',
              axis: 'x',
              maxScrollPx: 1320,
              minClientPx: 1254,
              count: 1,
              firstCheckpoint: 'final-dom',
              sampleText: '❖ 破盾 3件·极鸣',
            },
          ],
        },
        { maxSteps: 1200, requireCanonical60Hz: true },
      ),
    ).toEqual([]);
    for (const hardKind of [
      'relic_overflow_cue_missing',
      'synergy_overflow_cue_missing',
      'pact_replace_diff_overflow',
      'battle_popover_overflow',
      'modal_card_overflow',
      'topbar_overflow',
      'whisper_overflow',
      'coach_strip_overflow',
      'pact_replace_affix_clipped',
      'floor_chip_overflow',
      'synergy_strip_overflow',
    ] as const) {
      const hardFailures = evaluatePlaythroughOutcomeFailures(
        {
          ...baseRun,
          uiLayoutWarnings: [
            {
              kind: hardKind,
              selector: '.nc-test',
              axis: 'x',
              maxScrollPx: 300,
              minClientPx: 200,
              count: 1,
              firstCheckpoint: 'battle-enter#1',
              sampleText: 'overflow',
            },
          ],
        },
        { maxSteps: 1200, requireCanonical60Hz: true },
      );
      expect(hardFailures.some((f) => f.includes(hardKind))).toBe(true);
    }
  });

  it('27. Commit R36: KeyT [T] target-inspector shortcut parity & live Base Camp [C] Codex / [H] Chronicle 11/11 modal coverage', async () => {
    // Live source coupling: verify `KeyT` (`06be5efa`) in `src/ui/hud.ts` and `KeyC`/`KeyH` in `src/ui/baseCampOverlay.ts`
    const liveHudSrc = fs.readFileSync(path.resolve(REPO_ROOT, 'src/ui/hud.ts'), 'utf8');
    const liveBaseCampSrc = fs.readFileSync(path.resolve(REPO_ROOT, 'src/ui/baseCampOverlay.ts'), 'utf8');
    expect(liveHudSrc).toContain('[T] 敌情');
    expect(liveHudSrc).toContain("event.code === 'KeyT'");
    expect(liveHudSrc).toContain("keyLower === 't'");
    expect(liveBaseCampSrc).toContain("code === 'KeyC'");
    expect(liveBaseCampSrc).toContain("code === 'KeyH'");

    // (1) `KeyT` descriptor in `cdp.ts` + `inspectLiveBattlePopovers` uses real `KeyT` shortcut for `.nc-target-popover`
    expect(resolveKeyDescriptor('KeyT')).toEqual({
      key: 't',
      code: 'KeyT',
      windowsVirtualKeyCode: 84,
      text: 't',
    });

    const targetKeys: string[] = [];
    let targetOpen = false;
    const targetOnlyPage = {
      pressKey: async (k: string) => {
        targetKeys.push(k);
        if (k === 'KeyT') targetOpen = true;
        if (k === 'Escape') targetOpen = false;
      },
      waitAnimationFrame: async () => {},
      evaluate: async <T,>(expr: string): Promise<T> => {
        if (expr.includes('readUiLayoutOverflows')) return [] as unknown as T;
        if (expr.includes('".nc-target-popover"')) return targetOpen as unknown as T;
        return undefined as unknown as T;
      },
    } as unknown as CdpPage;
    const targetRes = await inspectLiveBattlePopovers(
      targetOnlyPage,
      new Set(['.nc-target-popover']),
    );
    expect(targetRes.openedSelectors).toEqual(['.nc-target-popover']);
    expect(targetKeys).toContain('KeyT');
    expect(targetKeys).toContain('Escape');
    expect(targetOpen).toBe(false);

    // (2) `inspectBaseCampSubModals` opens `[C]` `.nc-codex-modal` & `[H]` `.nc-chronicle-card`, captures overflows,
    //     closes both cleanly via `Escape` + blur, and closes lingering modal on error in `finally`!
    const subKeys: string[] = [];
    const subOpen = new Set<string>();
    let subBlurCount = 0;
    const mockSubModalPage = {
      pressKey: async (k: string) => {
        subKeys.push(k);
        if (k === 'KeyC') subOpen.add('.nc-codex-modal');
        if (k === 'KeyH') subOpen.add('.nc-chronicle-card');
        if (k === 'Escape') subOpen.clear();
      },
      waitAnimationFrame: async () => {},
      evaluate: async <T,>(expr: string): Promise<T> => {
        if (expr.includes('active.blur')) {
          subBlurCount += 1;
          return undefined as unknown as T;
        }
        if (expr.includes('readUiLayoutOverflows')) {
          if (subOpen.has('.nc-codex-modal')) {
            return [
              {
                kind: 'modal_card_overflow',
                selector: '.nc-codex-modal',
                axis: 'y',
                scrollPx: 710,
                clientPx: 684,
                sampleText: 'codex clip',
              },
            ] as unknown as T;
          }
          return [] as unknown as T;
        }
        if (expr.includes('__ncSubModalPerf') && expr.includes('openWallMs')) {
          return {
            openWallMs: 18.5,
            firstRafMs: 22.4,
            keyAnchored: true,
            rafMeasured: true,
            longTasksSupported: true,
            longTasksCount: 0,
            longTasksMaxMs: 0,
          } as unknown as T;
        }
        for (const spec of BASECAMP_SUBMODAL_SPECS) {
          if (expr.includes(JSON.stringify(spec.selector))) {
            return subOpen.has(spec.selector) as unknown as T;
          }
        }
        return undefined as unknown as T;
      },
    } as unknown as CdpPage;

    const subRes = await inspectBaseCampSubModals(mockSubModalPage, 'bc-test', { timeoutMs: 200 });
    expect(subRes.errors).toEqual([]);
    expect(subRes.openedSelectors).toEqual(['.nc-codex-modal', '.nc-chronicle-card']);
    expect(subKeys).toEqual(['KeyC', 'Escape', 'KeyH', 'Escape']);
    expect(subBlurCount).toBeGreaterThanOrEqual(4);
    expect(subOpen.size).toBe(0);
    expect(
      subRes.samplesByCheckpoint.some(
        (e) =>
          e.checkpoint === 'basecamp-codex' &&
          e.samples.some((s) => s.kind === 'modal_card_overflow' && s.selector === '.nc-codex-modal'),
      ),
    ).toBe(true);

    // Error teardown: if `readUiLayoutOverflows` throws while `.nc-codex-modal` is open, `finally` MUST press `Escape` & blur
    const errOpen = new Set<string>();
    const errTrace: string[] = [];
    const throwingSubModalPage = {
      pressKey: async (k: string) => {
        errTrace.push(`key:${k}`);
        if (k === 'KeyC') errOpen.add('.nc-codex-modal');
        if (k === 'Escape') errOpen.clear();
      },
      waitAnimationFrame: async () => {},
      evaluate: async <T,>(expr: string): Promise<T> => {
        if (expr.includes('active.blur')) {
          errTrace.push('blur');
          return undefined as unknown as T;
        }
        if (expr.includes('readUiLayoutOverflows')) throw new Error('codex-overflow-cdp-err');
        for (const spec of BASECAMP_SUBMODAL_SPECS) {
          if (expr.includes(JSON.stringify(spec.selector))) {
            return errOpen.has(spec.selector) as unknown as T;
          }
        }
        return undefined as unknown as T;
      },
    } as unknown as CdpPage;
    await expect(
      inspectBaseCampSubModals(throwingSubModalPage, 'bc-err', { timeoutMs: 200 }),
    ).rejects.toThrow('codex-overflow-cdp-err');
    expect(errOpen.size).toBe(0);
    expect(errTrace.lastIndexOf('blur')).toBeGreaterThan(errTrace.lastIndexOf('key:Escape'));

    // (3) [PerfCaliber][P1] `aggregateProbeTelemetry` MUST preserve NaN/negative LongTask metrics across segments
    //     (never erasing corruption to `0` via `> max` or `round2`) so `validateRunPerfBudget` fails closed!
    const healthyFp: FramePacingSummary = {
      totalFrames: 300,
      medianMs: 16.7,
      effectiveHz: 60,
      maxFrameMs: 33.3,
      p95Ms: 16.8,
      p99Ms: 16.8,
      over20ms: 0,
      over33ms: 0,
      over50ms: 0,
      droppedFramesVsMedian: 0,
      maxExcessOverMedianMs: 16.6,
      bootFrames: 5,
      bootMaxFrameMs: 33.3,
    };
    const healthyLt: LongTaskSummary = {
      supported: true,
      bootCount: 0,
      bootMaxMs: 0,
      gameplayCount: 0,
      gameplayMaxMs: 0,
      gameplayTotalMs: 0,
      totalCount: 0,
      maxDurationMs: 0,
    };
    const mkSeg = (overrides?: Partial<ProbeTelemetrySegment>): ProbeTelemetrySegment => ({
      errors: [],
      warnings: [],
      framePacing: healthyFp,
      longTasks: healthyLt,
      battleEntries: [],
      rawFrames: { gameplayFrameDeltas: [16.7, 16.7, 16.7], bootFrameDeltas: [16.7] },
      resumeTimeoutCount: 0,
      ...overrides,
    });
    for (const badLtOverride of [
      { gameplayMaxMs: Number.NaN },
      { gameplayTotalMs: Number.NaN },
      { gameplayMaxMs: -5 },
      { gameplayTotalMs: -3 },
      { gameplayCount: -1 },
    ]) {
      const multiBadLt = aggregateProbeTelemetry([
        mkSeg(),
        mkSeg({ longTasks: { ...healthyLt, ...badLtOverride } }),
      ]);
      const multiBadErrors = validateRunPerfBudget({
        runLabel: 'agg-multi-bad',
        framePacing: multiBadLt.framePacing,
        longTasks: multiBadLt.longTasks,
        resumeTimeoutCount: multiBadLt.resumeTimeoutCount,
      });
      expect(multiBadErrors.some((e) => e.includes('invalid gameplay LongTask metrics'))).toBe(true);
    }

    // (4) [BotDrift][P1] `inspectLiveBattlePopovers` MUST detect stuck-open popovers after `Escape` and stop cleanly
    const stuckKeys: string[] = [];
    let skillInspectAttempted = false;
    const stuckPopoverPage = {
      pressKey: async (k: string) => {
        stuckKeys.push(k);
      },
      waitAnimationFrame: async () => {},
      evaluate: async <T,>(expr: string): Promise<T> => {
        if (expr.includes('readUiLayoutOverflows')) return [] as unknown as T;
        if (expr.includes('".nc-target-popover"')) return true as unknown as T; // stays visible after Escape!
        if (expr.includes('.nc-skill-inspect-btn')) {
          skillInspectAttempted = true;
          return true as unknown as T;
        }
        if (expr.includes('".nc-skill-popover"')) return true as unknown as T;
        return undefined as unknown as T;
      },
    } as unknown as CdpPage;
    const stuckRes = await inspectLiveBattlePopovers(
      stuckPopoverPage,
      new Set(['.nc-target-popover', '.nc-skill-popover']),
    );
    expect(stuckRes.errors.some((e) => e.includes('Escape failed to close'))).toBe(true);
    expect(stuckRes.openedSelectors).toEqual(['.nc-target-popover']);
    expect(skillInspectAttempted).toBe(false);
    expect(stuckKeys).toEqual(['KeyT', 'Escape', 'Escape']);

    // (5) [PerfCaliber][P1] `validateCrossRunPerfComparability` MUST fail closed on mixed `floors` & `rendererMode` (incl. defined vs omitted)
    expect(
      validateCrossRunPerfComparability(
        [
          { runLabel: 'r1', screenshotsEnabled: false, floors: 3 },
          { runLabel: 'r2', screenshotsEnabled: false, floors: 5 },
        ],
        'suite',
      ).some((e) => e.includes('mixed floor targets')),
    ).toBe(true);
    expect(
      validateCrossRunPerfComparability(
        [
          { runLabel: 'r1', screenshotsEnabled: false, floors: 5 },
          { runLabel: 'r2', screenshotsEnabled: false },
        ],
        'suite',
      ).some((e) => e.includes('mixed floor targets') && e.includes('r2')),
    ).toBe(true);
    expect(
      validateCrossRunPerfComparability(
        [
          { runLabel: 'r1', screenshotsEnabled: false, rendererMode: 'software-60hz' },
          { runLabel: 'r2', screenshotsEnabled: false, rendererMode: 'hardware-gpu' },
        ],
        'suite',
      ).some((e) => e.includes('mixed renderer modes')),
    ).toBe(true);
    expect(
      validateCrossRunPerfComparability(
        [
          { runLabel: 'r1', screenshotsEnabled: false, rendererMode: 'software-60hz' },
          { runLabel: 'r2', screenshotsEnabled: false },
        ],
        'suite',
      ).some((e) => e.includes('mixed renderer modes') && e.includes('r2')),
    ).toBe(true);

    // (6) [BotDrift][P2] `inspectBaseCampSubModals` MUST stop cleanly (no cascading `KeyH` Chronicle false failure)
    //     when `[C]` Codex fails to close on `Escape`!
    const stuckCodexKeys: string[] = [];
    const stuckCodexPage = {
      pressKey: async (k: string) => {
        stuckCodexKeys.push(k);
      },
      waitAnimationFrame: async () => {},
      evaluate: async <T,>(expr: string): Promise<T> => {
        if (expr.includes('readUiLayoutOverflows')) return [] as unknown as T;
        if (expr.includes('".nc-codex-modal"')) return true as unknown as T; // never closes on Escape!
        return false as unknown as T;
      },
    } as unknown as CdpPage;
    vi.useFakeTimers();
    try {
      const stuckCodexPromise = inspectBaseCampSubModals(stuckCodexPage, 'bc-stuck', { timeoutMs: 40 });
      await vi.advanceTimersByTimeAsync(100);
      const stuckCodexRes = await stuckCodexPromise;
      expect(stuckCodexRes.errors.some((e) => e.includes('Escape failed to close .nc-codex-modal'))).toBe(true);
      expect(stuckCodexKeys).not.toContain('KeyH');
    } finally {
      vi.useRealTimers();
    }
  });

  it('28. Commit R37 (R39 Audit Closure): rawFrames NaN/Infinity fail-closed, complete perf/battle-entry numeric checks, .nc-relic-popover probe, single-run/non-integer floors', async () => {
    const healthyFp: FramePacingSummary = {
      totalFrames: 300,
      medianMs: 16.7,
      effectiveHz: 60,
      maxFrameMs: 33.3,
      p95Ms: 16.8,
      p99Ms: 16.8,
      over20ms: 0,
      over33ms: 0,
      over50ms: 0,
      droppedFramesVsMedian: 0,
      maxExcessOverMedianMs: 16.6,
      bootFrames: 5,
      bootMaxFrameMs: 33.3,
    };
    const healthyLowHzFp: FramePacingSummary = {
      ...healthyFp,
      medianMs: 41.7,
      effectiveHz: 24,
      maxFrameMs: 83.4,
      p95Ms: 41.8,
      p99Ms: 41.8,
      over20ms: 300,
      over33ms: 300,
      over50ms: 1,
    };
    const healthyLt: LongTaskSummary = {
      supported: true,
      bootCount: 0,
      bootMaxMs: 0,
      gameplayCount: 0,
      gameplayMaxMs: 0,
      gameplayTotalMs: 0,
      totalCount: 0,
      maxDurationMs: 0,
    };
    const mkSeg = (overrides?: Partial<ProbeTelemetrySegment>): ProbeTelemetrySegment => ({
      errors: [],
      warnings: [],
      framePacing: healthyFp,
      longTasks: healthyLt,
      battleEntries: [],
      rawFrames: { gameplayFrameDeltas: [16.7, 16.7, 16.7], bootFrameDeltas: [16.7] },
      resumeTimeoutCount: 0,
      ...overrides,
    });

    // (1) R39 #2 [PerfCaliber][P1]: multi-segment rawFrames MUST fail closed on NaN, negative, and Infinity deltas (both 60Hz & 24Hz)
    const aggNan60 = aggregateProbeTelemetry([
      mkSeg({ rawFrames: { gameplayFrameDeltas: [16.7, 16.7, 16.7, Number.NaN, -50], bootFrameDeltas: [16.7] } }),
      mkSeg({ rawFrames: { gameplayFrameDeltas: [16.7, 16.7], bootFrameDeltas: [16.7] } }),
    ]);
    expect(Number.isNaN(aggNan60.framePacing.maxFrameMs)).toBe(true);
    expect(
      validateRunPerfBudget(
        { runLabel: 'r39-nan-60', framePacing: aggNan60.framePacing, longTasks: aggNan60.longTasks },
        undefined,
        { requireCanonical60Hz: true },
      ).length,
    ).toBeGreaterThan(0);

    const aggInf24 = aggregateProbeTelemetry([
      mkSeg({
        framePacing: healthyLowHzFp,
        rawFrames: { gameplayFrameDeltas: [41.7, 41.7, Number.POSITIVE_INFINITY], bootFrameDeltas: [41.7] },
      }),
      mkSeg({
        framePacing: healthyLowHzFp,
        rawFrames: { gameplayFrameDeltas: [41.7, 41.7], bootFrameDeltas: [41.7] },
      }),
    ]);
    expect(Number.isNaN(aggInf24.framePacing.maxFrameMs)).toBe(true);
    expect(
      validateRunPerfBudget(
        { runLabel: 'r39-inf-24', framePacing: aggInf24.framePacing, longTasks: aggInf24.longTasks },
        undefined,
        { requireCanonical60Hz: false },
      ).length,
    ).toBeGreaterThan(0);

    const aggBadBoot = aggregateProbeTelemetry([
      mkSeg({ rawFrames: { gameplayFrameDeltas: [16.7, 16.7], bootFrameDeltas: [16.7, Number.NaN] } }),
      mkSeg({ rawFrames: { gameplayFrameDeltas: [16.7, 16.7], bootFrameDeltas: [16.7] } }),
    ]);
    expect(Number.isNaN(aggBadBoot.framePacing.bootMaxFrameMs)).toBe(true);
    expect(
      validateRunPerfBudget(
        { runLabel: 'r39-bad-boot', framePacing: aggBadBoot.framePacing, longTasks: aggBadBoot.longTasks },
        undefined,
        { requireCanonical60Hz: true },
      ).length,
    ).toBeGreaterThan(0);

    // Single-segment `aggregateProbeTelemetry([seg])` MUST also catch corrupted `rawFrames` deltas symmetrically!
    const singleBadRaw = aggregateProbeTelemetry([
      mkSeg({ rawFrames: { gameplayFrameDeltas: [16.7, Number.NaN, -10], bootFrameDeltas: [16.7] } }),
    ]);
    expect(Number.isNaN(singleBadRaw.framePacing.maxFrameMs)).toBe(true);
    expect(
      validateRunPerfBudget(
        { runLabel: 'r39-single-bad-raw', framePacing: singleBadRaw.framePacing, longTasks: singleBadRaw.longTasks },
        undefined,
        { requireCanonical60Hz: true },
      ).length,
    ).toBeGreaterThan(0);

    // (2) R39 #3 [PerfCaliber][P1]: validateRunPerfBudget MUST fail closed on corrupted boot/total LT, secondary framePacing, low-Hz over50ms, and reloadSegment fields
    for (const badLt of [
      { ...healthyLt, bootCount: Number.NaN },
      { ...healthyLt, bootMaxMs: Number.NaN },
      { ...healthyLt, bootCount: 0, bootMaxMs: 60 },
      { ...healthyLt, totalCount: Number.NaN },
      { ...healthyLt, maxDurationMs: -1 },
      { ...healthyLt, totalCount: 3, maxDurationMs: 120 },
      { ...healthyLt, bootCount: 2, totalCount: 1, maxDurationMs: 60 },
      { ...healthyLt, bootCount: 1, bootMaxMs: 80, totalCount: 1, maxDurationMs: 50 },
    ]) {
      expect(
        validateRunPerfBudget({ runLabel: 'r39-lt', framePacing: healthyFp, longTasks: badLt }).length,
      ).toBeGreaterThan(0);
    }

    for (const badFp of [
      { ...healthyFp, p95Ms: Number.NaN },
      { ...healthyFp, p99Ms: -1 },
      { ...healthyFp, over20ms: Number.NaN },
      { ...healthyFp, over33ms: -2 },
      { ...healthyFp, droppedFramesVsMedian: Number.NaN },
      { ...healthyFp, maxExcessOverMedianMs: Number.NaN },
      { ...healthyFp, bootFrames: -1 },
      { ...healthyFp, bootMaxFrameMs: Number.NaN },
    ]) {
      expect(
        validateRunPerfBudget({ runLabel: 'r39-fp', framePacing: badFp, longTasks: healthyLt }).length,
      ).toBeGreaterThan(0);
    }
    expect(
      validateRunPerfBudget(
        { runLabel: 'r39-lowhz-over50', framePacing: { ...healthyLowHzFp, over50ms: Number.NaN }, longTasks: healthyLt },
        undefined,
        { requireCanonical60Hz: false },
      ).length,
    ).toBeGreaterThan(0);

    const healthyReloadSeg = toReloadSegmentMetrics(mkSeg());
    const healthyLowHzReloadSeg = toReloadSegmentMetrics(mkSeg({ framePacing: healthyLowHzFp }));
    for (const badSeg of [
      { ...healthyReloadSeg, p95Ms: Number.NaN },
      { ...healthyReloadSeg, p99Ms: -5 },
      { ...healthyReloadSeg, droppedFramesVsMedian: -1 },
      { ...healthyReloadSeg, bootMaxFrameMs: Number.NaN },
      { ...healthyReloadSeg, bootLongTasks: Number.NaN },
      { ...healthyReloadSeg, bootLongTasks: -2 },
    ]) {
      expect(
        validateRunPerfBudget(
          { runLabel: 'r39-seg', framePacing: healthyFp, longTasks: healthyLt },
          { preReload: healthyReloadSeg, postReload: badSeg },
        ).length,
      ).toBeGreaterThan(0);
    }
    expect(
      validateRunPerfBudget(
        { runLabel: 'r39-seg-lowhz', framePacing: healthyLowHzFp, longTasks: healthyLt },
        { preReload: healthyLowHzReloadSeg, postReload: { ...healthyLowHzReloadSeg, over50ms: Number.NaN } },
        { requireCanonical60Hz: false },
      ).length,
    ).toBeGreaterThan(0);

    // (3) R39 #3 [PerfCaliber][P1]: validateBattleEntries MUST fail closed on NaN/negative pacing overrides & secondary battle-entry fields
    const baseEntry = {
      battleIndex: 1,
      floor: 1,
      isBoss: false,
      speciesId: 'seal_ink',
      expectedTotalMs: 850,
      expectedInputUnlockMs: 850,
      hudVisibleMs: 560,
      entranceDurationMs: 860,
      frameCount: 52,
      medianMs: 16.7,
      effectiveHz: 60,
      maxFrameMs: 33.4,
      p95FrameMs: 16.8,
      droppedFramesVsMedian: 0,
      maxExcessOverMedianMs: 16.7,
      framesOver20ms: 0,
      framesOver33ms: 1,
      framesOver50ms: 0,
      longTasksCount: 0,
      longTasksMaxMs: 0,
    };
    for (const badEntryOverride of [
      { effectiveHz: Number.NaN },
      { effectiveHz: -1 },
      { segmentMedianMs: Number.NaN },
      { segmentEffectiveHz: -1 },
      { hudVisibleMs: Number.NaN },
      { p95FrameMs: Number.NaN },
      { framesOver20ms: Number.NaN },
      { framesOver33ms: -1 },
      { droppedFramesVsMedian: Number.NaN },
      { maxExcessOverMedianMs: Number.NaN },
    ]) {
      const errs = validateBattleEntries(
        [
          {
            runLabel: 'r39-be',
            motion: 'normal',
            framePacing: healthyFp,
            battleEntries: [{ ...baseEntry, ...badEntryOverride }],
          },
        ],
        'normal',
      );
      expect(errs.length).toBeGreaterThan(0);
    }
    expect(
      validateBattleEntries(
        [
          {
            runLabel: 'r39-be-lowhz-over50',
            motion: 'normal',
            framePacing: healthyLowHzFp,
            battleEntries: [
              {
                ...baseEntry,
                medianMs: 41.7,
                effectiveHz: 24,
                maxFrameMs: 83.4,
                framesOver50ms: Number.NaN,
              },
            ],
          },
        ],
        'normal',
        { requireCanonical60Hz: false },
      ).length,
    ).toBeGreaterThan(0);

    // (4) R39 #7 [BotDrift][P2]: `.nc-relic-popover` MUST be covered in live probe overflow detection & LIVE_BATTLE_POPOVER_SELECTORS
    const liveHudSrc = fs.readFileSync(path.resolve(REPO_ROOT, 'src/ui/hud.ts'), 'utf8');
    const liveCssSrc = fs.readFileSync(path.resolve(REPO_ROOT, 'src/ui/styles.css'), 'utf8');
    expect(liveHudSrc).toContain('nc-relic-popover');
    expect(liveCssSrc).toContain('.nc-relic-popover');
    expect(LIVE_BATTLE_POPOVER_SELECTORS).toContain('.nc-relic-popover');

    const relicWin: Record<string, unknown> = {
      innerWidth: 1280,
      innerHeight: 720,
      addEventListener: () => {},
      requestAnimationFrame: () => 1,
      performance: { now: () => 100 },
      getComputedStyle: () => ({ overflowX: 'auto', overflowY: 'auto' }),
    };
    const relicPopoverEl = {
      hidden: false,
      clientWidth: 660,
      scrollWidth: 720,
      clientHeight: 340,
      scrollHeight: 340,
      textContent: '▼ 遗物代价总览',
      closest: () => null,
      getBoundingClientRect: () => ({ left: 640, right: 1300, top: 260, bottom: 600, width: 660, height: 340 }),
    };
    const relicDoc = {
      documentElement: { clientWidth: 1280, clientHeight: 720 },
      querySelector: (sel: string) => (sel === '.nc-relic-popover' ? relicPopoverEl : null),
      querySelectorAll: () => [],
      addEventListener: () => {},
    };
    new Function('window', 'document', 'performance', PASSIVE_PROBE_SCRIPT)(
      relicWin,
      relicDoc,
      relicWin.performance,
    );
    const relicProbeApi = relicWin.__ncPlaytestProbe as {
      readUiLayoutOverflows: () => UiLayoutOverflowSample[];
    };
    const relicSamples = relicProbeApi.readUiLayoutOverflows();
    expect(
      relicSamples.some(
        (s) => s.kind === 'battle_popover_overflow' && s.selector === '.nc-relic-popover' && s.axis === 'x',
      ),
    ).toBe(true);

    // (5) R39 #8 [PerfCaliber][P2]: validateCrossRunPerfComparability MUST reject invalid/non-integer floors even for single-run arrays
    expect(
      validateCrossRunPerfComparability(
        [{ runLabel: 'single-nan', screenshotsEnabled: false, floors: Number.NaN }],
        'suite',
      ).some((e) => e.includes('invalid floors')),
    ).toBe(true);
    expect(
      validateCrossRunPerfComparability(
        [
          { runLabel: 'r1', screenshotsEnabled: false, floors: 3.5 },
          { runLabel: 'r2', screenshotsEnabled: false, floors: 3.5 },
        ],
        'suite',
      ).some((e) => e.includes('invalid floors')),
    ).toBe(true);
    expect(
      validateBattleEntries(
        [{ runLabel: 'be-frac-floor', motion: 'normal', floors: 3.5, battleEntries: [] }],
        'normal',
      ).some((e) => e.includes('invalid floors')),
    ).toBe(true);

    // (6) R39 #1 [BotDrift][P1]: unopened required live battle popovers MUST fail closed on shots=ON runs
    expect(REQUIRED_LIVE_BATTLE_POPOVER_SELECTORS).toEqual([
      '.nc-battle-log-drawer',
      '.nc-target-popover',
      '.nc-skill-popover',
      '.nc-audio-mixer-popover',
    ]);
    for (const missingReq of REQUIRED_LIVE_BATTLE_POPOVER_SELECTORS) {
      const errs = collectUnopenedRequiredBattlePopoverErrors('r39-pop', new Set([missingReq]), {
        screenshotsEnabled: true,
        battlesEntered: 3,
        outcome: 'victory',
      });
      expect(errs).toHaveLength(1);
      expect(errs[0]).toContain(missingReq);
    }
    // Optional conditional popovers (.nc-pact-popover / .nc-party-affix-popover / .nc-relic-popover) MUST NOT fail a 0-relic / pact-disabled run!
    expect(
      collectUnopenedRequiredBattlePopoverErrors(
        'r39-pop-opt',
        new Set(['.nc-pact-popover', '.nc-party-affix-popover', '.nc-relic-popover']),
        { screenshotsEnabled: true, battlesEntered: 3, outcome: 'gameover' },
      ),
    ).toEqual([]);
    // Clean shots=OFF, 0-battle runs, and already-desync-aborted runs MUST NOT emit spurious popover errors
    expect(
      collectUnopenedRequiredBattlePopoverErrors(
        'r39-pop-off',
        new Set(LIVE_BATTLE_POPOVER_SELECTORS),
        { screenshotsEnabled: false, battlesEntered: 5, outcome: 'victory' },
      ),
    ).toEqual([]);
    expect(
      collectUnopenedRequiredBattlePopoverErrors(
        'r39-pop-0b',
        new Set(LIVE_BATTLE_POPOVER_SELECTORS),
        { screenshotsEnabled: true, battlesEntered: 0, outcome: 'gameover' },
      ),
    ).toEqual([]);
    expect(
      collectUnopenedRequiredBattlePopoverErrors(
        'r39-pop-abort',
        new Set(LIVE_BATTLE_POPOVER_SELECTORS),
        { screenshotsEnabled: true, battlesEntered: 2, outcome: 'desync_aborted' },
      ),
    ).toEqual([]);
    // Also verify `.nc-relic-popover` skips cleanly when no `.nc-relic-slot` is rendered (e.g. 0-relic Run 1)
    const noRelicPage = {
      pressKey: async () => {},
      waitAnimationFrame: async () => {},
      evaluate: async <T,>(expr: string): Promise<T> => {
        if (expr.includes('.nc-relic-slot')) return false as unknown as T;
        return false as unknown as T;
      },
    } as unknown as CdpPage;
    const noRelicRes = await inspectLiveBattlePopovers(noRelicPage, new Set(['.nc-relic-popover']));
    expect(noRelicRes.openedSelectors).toEqual([]);
    expect(noRelicRes.errors).toEqual([]);
  });

  it('29. Commit R38: Base Camp [C] Codex / [H] Chronicle cold-open perf telemetry & e45171ef battle cadence parity', async () => {
    // (1) Live coupling with `@mon-core e45171ef` ([R123-Play-1] 45ms/40ms same-key skill bounce guard + 1-slot buffer):
    //     Import live ExploreScene constants directly & verify `resolveBattleSameActionCadenceWaitMs` stays strictly
    //     above BOTH bounce guard (45ms/40ms) AND full cadence tail (180ms/80ms) across normal / os-reduced / ui-reduced!
    expect(BATTLE_TURN_CADENCE_SEC).toBe(0.18);
    expect(BATTLE_TURN_CADENCE_REDUCED_SEC).toBe(0.08);
    expect(BATTLE_TURN_SAME_SKILL_BOUNCE_GUARD_SEC).toBe(0.045);
    expect(BATTLE_TURN_SAME_SKILL_BOUNCE_GUARD_REDUCED_SEC).toBe(0.04);
    const sameSkill = serializeBattleTurnActionSignature({
      simInput: { type: 'use_skill', skillIndex: 0 },
      keys: ['KeyJ'],
    });
    expect(sameSkill).toEqual({ actionSig: 'skill:0', primaryKey: 'KeyJ' });
    const normalWait = resolveBattleSameActionCadenceWaitMs({
      preset: 'normal',
      prevAction: sameSkill,
      nextAction: sameSkill,
      elapsedSinceLastDispatchMs: 0,
    });
    const osReducedWait = resolveBattleSameActionCadenceWaitMs({
      preset: 'os-reduced',
      prevAction: sameSkill,
      nextAction: sameSkill,
      elapsedSinceLastDispatchMs: 0,
    });
    const reducedWait = resolveBattleSameActionCadenceWaitMs({
      preset: 'ui-reduced',
      prevAction: sameSkill,
      nextAction: sameSkill,
      elapsedSinceLastDispatchMs: 0,
    });
    expect(normalWait).toBeGreaterThan(BATTLE_TURN_CADENCE_SEC * 1000);
    expect(osReducedWait).toBe(normalWait);
    expect(reducedWait).toBeGreaterThan(BATTLE_TURN_CADENCE_REDUCED_SEC * 1000);
    expect(normalWait).toBeGreaterThan(reducedWait);

    // (2) `inspectBaseCampSubModals` captures per-submodal cold-open latency & LongTasks (targeting [R124-Play-2] Codex 84-card open)
    //     using real inline browser observer/rAF scripts, and ALWAYS disconnects observers + cancels pending rAF in cleanup!
    let fakeNowMs = 1000;
    let observerObserveCount = 0;
    let observerDisconnectCount = 0;
    let cancelledRafCount = 0;
    let nextRafId = 1;
    const pendingRafs = new Map<number, (ts: number) => void>();
    const pendingLtEntries: Array<{ startTime: number; duration: number }> = [];
    const mockKeydowns: Array<(e: { code?: string }) => void> = [];
    const mockMutObservers: Array<{ cb: () => void; disconnected: boolean }> = [];
    const subOpen = new Set<string>();
    const mockDoc = {
      documentElement: {},
      body: {},
      querySelector: (sel: string) =>
        subOpen.has(sel) ? { hidden: false, closest: () => null } : null,
      querySelectorAll: () => [],
    };
    const mockWin: Record<string, unknown> = {
      addEventListener: (ev: string, fn: (e: { code?: string }) => void) => {
        if (ev === 'keydown') mockKeydowns.push(fn);
      },
      performance: { now: () => fakeNowMs },
      console: { error: () => {}, warn: () => {} },
      document: mockDoc,
      requestAnimationFrame: (cb: (ts: number) => void) => {
        const id = nextRafId++;
        pendingRafs.set(id, cb);
        return id;
      },
      cancelAnimationFrame: (id: number) => {
        if (pendingRafs.delete(id)) {
          cancelledRafCount += 1;
        }
      },
      PerformanceObserver: class MockPerfObserver {
        private readonly cb: (list: { getEntries: () => Array<{ startTime: number; duration: number }> }) => void;
        public constructor(cb: (list: { getEntries: () => Array<{ startTime: number; duration: number }> }) => void) {
          this.cb = cb;
        }
        public observe(): void {
          observerObserveCount += 1;
        }
        public takeRecords(): Array<{ startTime: number; duration: number }> {
          return pendingLtEntries.splice(0, pendingLtEntries.length);
        }
        public disconnect(): void {
          observerDisconnectCount += 1;
        }
        public flush(): void {
          const batch = this.takeRecords();
          if (batch.length > 0) this.cb({ getEntries: () => batch });
        }
      },
      MutationObserver: class MockMutObserver {
        private readonly rec: { cb: () => void; disconnected: boolean };
        public constructor(cb: () => void) {
          this.rec = { cb, disconnected: false };
          mockMutObservers.push(this.rec);
        }
        public observe(): void {}
        public disconnect(): void {
          this.rec.disconnected = true;
        }
      },
    };
    mockWin.window = mockWin;
    // Install REAL PASSIVE_PROBE_SCRIPT so capture keydown listener stamps __ncSubModalPerf.keyAnchorTs
    new Function('window', 'document', 'performance', 'console', PASSIVE_PROBE_SCRIPT)(
      mockWin,
      mockDoc,
      mockWin.performance,
      mockWin.console,
    );
    const observeBaseline = observerObserveCount;
    const perfPage = {
      pressKey: async (k: string) => {
        // Simulate a pre-keypress 60Hz VSync tick firing during CDP round-trip BEFORE modal mounts!
        fakeNowMs += 8.5;
        const preKeyCbs = Array.from(pendingRafs.values());
        pendingRafs.clear();
        for (const cb of preKeyCbs) cb(fakeNowMs);
        for (const fn of mockKeydowns) fn({ code: k });

        if (k === 'KeyC') {
          // Simulate [R124-Play-2] 63.4ms cold Codex LongTask + 0ms bogus entry on KeyC
          pendingLtEntries.push({ startTime: fakeNowMs + 1, duration: 63.4 });
          pendingLtEntries.push({ startTime: fakeNowMs + 2, duration: 0 });
          fakeNowMs += 66.2;
          subOpen.add('.nc-codex-modal');
          for (const m of mockMutObservers) if (!m.disconnected) m.cb();
        } else if (k === 'KeyH') {
          fakeNowMs += 14.5;
          subOpen.add('.nc-chronicle-card');
          for (const m of mockMutObservers) if (!m.disconnected) m.cb();
        } else if (k === 'Escape') {
          subOpen.clear();
        }
      },
      waitAnimationFrame: async () => {
        const staleBeginMainFrameTs = fakeNowMs - 64; // stale compositor VSync ts predating main-thread unblock!
        fakeNowMs += 16.7;
        const cbs = Array.from(pendingRafs.values());
        pendingRafs.clear();
        for (const cb of cbs) cb(staleBeginMainFrameTs);
      },
      evaluate: async <T,>(expr: string): Promise<T> => {
        if (expr.includes('__ncSubModalPerf')) {
          if (expr.includes('openWallMs')) {
            // Advance fake clock +20ms before endSubModalPerfProbe so any regression falling back to endWallMs fails!
            fakeNowMs += 20;
          }
          return new Function('window', 'document', 'performance', 'PerformanceObserver', 'MutationObserver', 'requestAnimationFrame', 'cancelAnimationFrame', `return ${expr}`)(
            mockWin,
            mockDoc,
            mockWin.performance,
            mockWin.PerformanceObserver,
            mockWin.MutationObserver,
            mockWin.requestAnimationFrame,
            mockWin.cancelAnimationFrame,
          ) as T;
        }
        if (expr.includes('readUiLayoutOverflows')) return [] as unknown as T;
        for (const spec of BASECAMP_SUBMODAL_SPECS) {
          if (expr.includes(JSON.stringify(spec.selector))) {
            return subOpen.has(spec.selector) as unknown as T;
          }
        }
        return undefined as unknown as T;
      },
    } as unknown as CdpPage;

    const perfRes = await inspectBaseCampSubModals(perfPage, 'bc-perf', { timeoutMs: 200 });
    // [QA-R56-2] Cold-open LongTask (63.4ms on basecamp-codex) MUST fail closed instead of exiting PASS!
    expect(perfRes.errors.length).toBe(1);
    expect(perfRes.errors[0]).toContain('basecamp-codex');
    expect(perfRes.errors[0]).toContain('LongTask');
    expect(perfRes.perfMetrics).toHaveLength(2);
    const codexPerf = perfRes.perfMetrics?.find((m) => m.checkpoint === 'basecamp-codex');
    const chronPerf = perfRes.perfMetrics?.find((m) => m.checkpoint === 'basecamp-chronicle');
    expect(codexPerf).toBeDefined();
    expect(codexPerf?.keyAnchored).toBe(true);
    expect(codexPerf?.longTasksSupported).toBe(true);
    expect(codexPerf?.longTasksCount).toBe(1);
    expect(codexPerf?.longTasksMaxMs).toBe(63.4);
    expect(codexPerf?.openWallMs).toBeCloseTo(66.2, 1);
    expect(codexPerf?.firstRafMs).toBeCloseTo(82.9, 1);
    expect(codexPerf!.firstRafMs).toBeLessThan(95);
    expect(chronPerf).toBeDefined();
    expect(chronPerf?.keyAnchored).toBe(true);
    expect(chronPerf?.longTasksCount).toBe(0);
    expect(chronPerf?.longTasksMaxMs).toBe(0);
    expect(observerObserveCount - observeBaseline).toBe(2);
    expect(observerDisconnectCount).toBe(2);
    expect(mockWin.__ncSubModalPerf).toBeUndefined();
    expect(cancelledRafCount).toBe(0);

    // (3) Teardown safety: timeout on open MUST still cancel pending rAF & disconnect PerformanceObserver!
    const leakBeforeObserve = observerObserveCount;
    const leakBeforeDisconnect = observerDisconnectCount;
    const leakBeforeCancel = cancelledRafCount;
    const neverOpenPage = {
      pressKey: async () => {},
      waitAnimationFrame: async () => {},
      evaluate: async <T,>(expr: string): Promise<T> => {
        if (expr.includes('__ncSubModalPerf')) {
          return new Function(
            'window',
            'performance',
            'PerformanceObserver',
            'requestAnimationFrame',
            'cancelAnimationFrame',
            `return ${expr}`,
          )(
            mockWin,
            mockWin.performance,
            mockWin.PerformanceObserver,
            mockWin.requestAnimationFrame,
            mockWin.cancelAnimationFrame,
          ) as T;
        }
        return false as unknown as T;
      },
    } as unknown as CdpPage;
    vi.useFakeTimers();
    try {
      const timeoutPromise = inspectBaseCampSubModals(neverOpenPage, 'bc-timeout', { timeoutMs: 40 });
      await vi.advanceTimersByTimeAsync(120);
      const timeoutRes = await timeoutPromise;
      expect(timeoutRes.errors).toHaveLength(2);
      expect(timeoutRes.perfMetrics).toBeUndefined();
      expect(observerObserveCount - leakBeforeObserve).toBe(2);
      expect(observerDisconnectCount - leakBeforeDisconnect).toBe(2);
      expect(cancelledRafCount - leakBeforeCancel).toBe(2);
      expect(mockWin.__ncSubModalPerf).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }

    // (4) `parseBaseCampSubModalPerfSample` fail-closed validation & `formatBaseCampSubModalPerfLine`
    expect(
      parseBaseCampSubModalPerfSample('basecamp-codex', '.nc-codex-modal', {
        openWallMs: 82.456,
        firstRafMs: 66.123,
        keyAnchored: true,
        rafMeasured: true,
        longTasksSupported: true,
        longTasksCount: 1,
        longTasksMaxMs: 63.449,
      }),
    ).toEqual({
      checkpoint: 'basecamp-codex',
      selector: '.nc-codex-modal',
      openWallMs: 82.46,
      firstRafMs: 66.12,
      keyAnchored: true,
      rafMeasured: true,
      longTasksSupported: true,
      longTasksCount: 1,
      longTasksMaxMs: 63.45,
    });
    for (const badSample of [
      null,
      undefined,
      { openWallMs: 10, firstRafMs: 10, rafMeasured: true, longTasksSupported: true, longTasksCount: 0, longTasksMaxMs: 0 },
      { openWallMs: 10, firstRafMs: 10, keyAnchored: 'yes', rafMeasured: true, longTasksSupported: true, longTasksCount: 0, longTasksMaxMs: 0 },
      { openWallMs: 10, firstRafMs: 10, keyAnchored: true, longTasksSupported: true, longTasksCount: 0, longTasksMaxMs: 0 },
      { openWallMs: 10, firstRafMs: 10, keyAnchored: true, rafMeasured: 'yes', longTasksSupported: true, longTasksCount: 0, longTasksMaxMs: 0 },
      { openWallMs: Number.NaN, firstRafMs: 10, keyAnchored: true, rafMeasured: true, longTasksSupported: true, longTasksCount: 0, longTasksMaxMs: 0 },
      { openWallMs: -1, firstRafMs: 10, keyAnchored: true, rafMeasured: true, longTasksSupported: true, longTasksCount: 0, longTasksMaxMs: 0 },
      { openWallMs: 10, firstRafMs: Number.POSITIVE_INFINITY, keyAnchored: true, rafMeasured: true, longTasksSupported: true, longTasksCount: 0, longTasksMaxMs: 0 },
      { openWallMs: 10, firstRafMs: 10, keyAnchored: true, rafMeasured: true, longTasksSupported: 'yes', longTasksCount: 0, longTasksMaxMs: 0 },
      { openWallMs: 10, firstRafMs: 10, keyAnchored: true, rafMeasured: true, longTasksSupported: true, longTasksCount: 1.5, longTasksMaxMs: 55 },
      { openWallMs: 10, firstRafMs: 10, keyAnchored: true, rafMeasured: true, longTasksSupported: true, longTasksCount: 0, longTasksMaxMs: 55 },
      { openWallMs: 10, firstRafMs: 10, keyAnchored: true, rafMeasured: true, longTasksSupported: true, longTasksCount: -1, longTasksMaxMs: 0 },
      { openWallMs: 10, firstRafMs: 10, keyAnchored: true, rafMeasured: true, longTasksSupported: false, longTasksCount: 1, longTasksMaxMs: 63.4 },
      { openWallMs: 10, firstRafMs: 10, keyAnchored: true, rafMeasured: true, longTasksSupported: false, longTasksCount: 0, longTasksMaxMs: 50 },
      { openWallMs: 10, firstRafMs: 10, keyAnchored: true, rafMeasured: true, longTasksSupported: true, longTasksCount: 1, longTasksMaxMs: 0 },
    ]) {
      expect(parseBaseCampSubModalPerfSample('basecamp-codex', '.nc-codex-modal', badSample)).toBeNull();
    }
    expect(formatBaseCampSubModalPerfLine(undefined)).toBeNull();
    expect(formatBaseCampSubModalPerfLine([])).toBeNull();
    const formattedLine = formatBaseCampSubModalPerfLine(perfRes.perfMetrics);
    expect(formattedLine).toContain(SHOTS_ON_NON_COMPARABLE_TAG);
    expect(formattedLine).toContain('basecamp-codex:');
    expect(formattedLine).toContain('LT=1(max=63.4ms)');
    expect(formattedLine).toContain('basecamp-chronicle:');
  });

  it('30. Commit R39 (R42 4-Axis Audit Closure: QA-AUD-1 through QA-AUD-6)', async () => {
    // [QA-AUD-1] (a) inspectBaseCampSubModals MUST fail closed when modal opens but endSubModalPerfProbe returns null or malformed metrics
    const openOnlySet = new Set<string>();
    const badPerfPage = {
      pressKey: async (k: string) => {
        if (k === 'KeyC') openOnlySet.add('.nc-codex-modal');
        else if (k === 'KeyH') openOnlySet.add('.nc-chronicle-card');
        else if (k === 'Escape') openOnlySet.clear();
      },
      waitAnimationFrame: async () => {},
      evaluate: async <T,>(expr: string): Promise<T> => {
        if (expr.includes('__ncSubModalPerf')) {
          if (expr.includes('openWallMs')) {
            return { openWallMs: Number.NaN, firstRafMs: 10, longTasksSupported: true, longTasksCount: 0, longTasksMaxMs: 0 } as unknown as T;
          }
          return null as unknown as T;
        }
        if (expr.includes('readUiLayoutOverflows')) return [] as unknown as T;
        for (const spec of BASECAMP_SUBMODAL_SPECS) {
          if (expr.includes(JSON.stringify(spec.selector))) {
            return openOnlySet.has(spec.selector) as unknown as T;
          }
        }
        return undefined as unknown as T;
      },
    } as unknown as CdpPage;
    const badPerfRes = await inspectBaseCampSubModals(badPerfPage, 'qa-aud-1-failclosed', { timeoutMs: 200 });
    expect(badPerfRes.errors.length).toBeGreaterThanOrEqual(2);
    expect(badPerfRes.errors.some((e) => e.includes('basecamp-codex') && e.includes('subModalPerf'))).toBe(true);
    expect(badPerfRes.errors.some((e) => e.includes('basecamp-chronicle') && e.includes('subModalPerf'))).toBe(true);

    // [QA-AUD-1] (b) + [QA-R44-4] Execute REAL PASSIVE_PROBE_SCRIPT on shared winStub:
    //   Pre-window LongTask starting before keydown MUST NOT bleed into modal open LT,
    //   and PASSIVE_PROBE_SCRIPT's capture keydown hook + MutationObserver visibleAtMs + onRaf firstRafMs
    //   MUST NOT be inflated by CDP delay!
    let clockMs = 2000;
    let nextRaf = 1;
    const rafs = new Map<number, (ts: number) => void>();
    const preciseKeydowns: Array<(e: { code?: string }) => void> = [];
    const ltQueue: Array<{ startTime: number; duration: number }> = [];
    const mutObservers: Array<{ cb: () => void; disconnected: boolean }> = [];
    const openModals = new Set<string>();
    const docStub = {
      documentElement: {},
      body: {},
      querySelector: (sel: string) => (openModals.has(sel) ? { hidden: false, closest: () => null } : null),
      querySelectorAll: () => [],
    };
    const winStub: Record<string, unknown> = {
      addEventListener: (ev: string, fn: (e: { code?: string }) => void) => {
        if (ev === 'keydown') preciseKeydowns.push(fn);
      },
      performance: { now: () => clockMs },
      console: { error: () => {}, warn: () => {} },
      document: docStub,
      requestAnimationFrame: (cb: (ts: number) => void) => {
        const id = nextRaf++;
        rafs.set(id, cb);
        return id;
      },
      cancelAnimationFrame: (id: number) => {
        rafs.delete(id);
      },
      PerformanceObserver: class MockObs {
        public observe(): void {}
        public takeRecords(): Array<{ startTime: number; duration: number }> {
          return ltQueue.splice(0, ltQueue.length);
        }
        public disconnect(): void {}
      },
      MutationObserver: class MockMutObs {
        private readonly rec: { cb: () => void; disconnected: boolean };
        public constructor(cb: () => void) {
          this.rec = { cb, disconnected: false };
          mutObservers.push(this.rec);
        }
        public observe(): void {}
        public disconnect(): void {
          this.rec.disconnected = true;
        }
      },
    };
    winStub.window = winStub;
    new Function('window', 'document', 'performance', 'console', PASSIVE_PROBE_SCRIPT)(
      winStub,
      docStub,
      winStub.performance,
      winStub.console,
    );
    const flushMutObservers = () => {
      for (const m of mutObservers) {
        if (!m.disconnected) m.cb();
      }
    };
    const precisePage = {
      pressKey: async (k: string) => {
        // Pre-keydown CDP travel + pre-window LongTask from captureShot readback starting 40ms before keydown!
        clockMs += 10;
        const keyTs = clockMs;
        // Fire REAL PASSIVE_PROBE_SCRIPT capture keydown listener (stamps __ncSubModalPerf.keyAnchorTs)
        for (const fn of preciseKeydowns) fn({ code: k });
        if (k === 'KeyC') {
          ltQueue.push({ startTime: keyTs - 40, duration: 55 }); // pre-window readback LT (>16ms lead) -> MUST be excluded!
          ltQueue.push({ startTime: keyTs - 1, duration: 63.4 }); // real modal open LT -> MUST count!
          clockMs += 66.2;
          openModals.add('.nc-codex-modal');
          flushMutObservers(); // DOM visible at +66.2ms
        } else if (k === 'KeyH') {
          ltQueue.push({ startTime: keyTs - 35, duration: 52 }); // pre-window Escape teardown LT (>16ms lead) -> MUST be excluded!
          clockMs += 14.5;
          openModals.add('.nc-chronicle-card');
          flushMutObservers(); // DOM visible at +14.5ms
        } else if (k === 'Escape') {
          openModals.clear();
        }
      },
      waitAnimationFrame: async () => {
        clockMs += 16.7;
        const cbs = Array.from(rafs.values());
        rafs.clear();
        for (const cb of cbs) cb(clockMs - 60); // stale BeginMainFrame ts
      },
      evaluate: async <T,>(expr: string): Promise<T> => {
        if (expr.includes('__ncSubModalPerf')) {
          if (expr.includes('openWallMs')) {
            // Simulate +25ms Node<->Chrome CDP IPC + waitForVisibility overhead BEFORE endSubModalPerfProbe executes!
            clockMs += 25;
          }
          return new Function(
            'window',
            'document',
            'performance',
            'PerformanceObserver',
            'MutationObserver',
            'requestAnimationFrame',
            'cancelAnimationFrame',
            `return ${expr}`,
          )(
            winStub,
            docStub,
            winStub.performance,
            winStub.PerformanceObserver,
            winStub.MutationObserver,
            winStub.requestAnimationFrame,
            winStub.cancelAnimationFrame,
          ) as T;
        }
        if (expr.includes('readUiLayoutOverflows')) return [] as unknown as T;
        for (const spec of BASECAMP_SUBMODAL_SPECS) {
          if (expr.includes(JSON.stringify(spec.selector))) {
            return openModals.has(spec.selector) as unknown as T;
          }
        }
        return undefined as unknown as T;
      },
    } as unknown as CdpPage;
    const preciseRes = await inspectBaseCampSubModals(precisePage, 'qa-aud-1-precise', { timeoutMs: 200 });
    // [QA-R56-2] Cold-open 63.4ms Codex LongTask MUST fail closed while preserving exact metrics!
    expect(preciseRes.errors.length).toBe(1);
    expect(preciseRes.errors[0]).toContain('basecamp-codex');
    expect(preciseRes.errors[0]).toContain('LongTask');
    const codexM = preciseRes.perfMetrics?.find((m) => m.checkpoint === 'basecamp-codex');
    const chronM = preciseRes.perfMetrics?.find((m) => m.checkpoint === 'basecamp-chronicle');
    expect(codexM).toBeDefined();
    expect(codexM?.longTasksCount).toBe(1);
    expect(codexM?.longTasksMaxMs).toBe(63.4);
    expect(codexM?.openWallMs).toBeCloseTo(66.2, 1);
    expect(codexM?.firstRafMs).toBeCloseTo(82.9, 1);
    expect(codexM!.openWallMs).toBeLessThan(codexM!.firstRafMs);
    expect(chronM).toBeDefined();
    expect(chronM?.longTasksCount).toBe(0);
    expect(chronM?.openWallMs).toBeCloseTo(14.5, 1);
    expect(chronM?.firstRafMs).toBeCloseTo(31.2, 1);
    expect(mutObservers.every((m) => m.disconnected)).toBe(true);

    // [QA-AUD-2] Multi-segment aggregateProbeTelemetry MUST NOT cancel per-segment longTasks corruption
    //            or overwrite corrupted seg.framePacing / truncated rawFrames
    const mkCleanSeg = (overrides?: {
      framePacing?: Partial<FramePacingSummary>;
      longTasks?: Partial<LongTaskSummary>;
      gameplayFrameDeltas?: number[];
      bootFrameDeltas?: number[];
    }): ProbeTelemetrySegment => {
      const gp = overrides?.gameplayFrameDeltas ?? [16.7, 16.7, 16.7];
      const bf = overrides?.bootFrameDeltas ?? [];
      return {
        errors: [],
        warnings: [],
        framePacing: {
          totalFrames: gp.length,
          medianMs: 16.7,
          effectiveHz: 60,
          maxFrameMs: 16.7,
          p95Ms: 16.7,
          p99Ms: 16.7,
          over20ms: 0,
          over33ms: 0,
          over50ms: 0,
          droppedFramesVsMedian: 0,
          maxExcessOverMedianMs: 0,
          bootFrames: bf.length,
          bootMaxFrameMs: bf.length > 0 ? Math.max(...bf) : 0,
          ...overrides?.framePacing,
        },
        longTasks: {
          supported: true,
          bootCount: 0,
          bootMaxMs: 0,
          gameplayCount: 0,
          gameplayMaxMs: 0,
          gameplayTotalMs: 0,
          totalCount: 0,
          maxDurationMs: 0,
          ...overrides?.longTasks,
        },
        battleEntries: [],
        rawFrames: { gameplayFrameDeltas: gp, bootFrameDeltas: bf },
      };
    };
    const cancelSeg1 = mkCleanSeg({
      longTasks: { bootCount: 2, bootMaxMs: 60, totalCount: 1, maxDurationMs: 60 },
    });
    const cancelSeg2 = mkCleanSeg({
      longTasks: { bootCount: 0, bootMaxMs: 0, totalCount: 1, maxDurationMs: 60 },
    });
    const cancelAgg = aggregateProbeTelemetry([cancelSeg1, cancelSeg2]);
    expect(
      validateRunPerfBudget(
        { runLabel: 'qa-aud-2-lt-cancel', framePacing: cancelAgg.framePacing, longTasks: cancelAgg.longTasks },
        { preReload: toReloadSegmentMetrics(cancelSeg1), postReload: toReloadSegmentMetrics(cancelSeg2) },
        { requireCanonical60Hz: true },
      ).length,
    ).toBeGreaterThan(0);

    const ghostBootSeg1 = mkCleanSeg({
      longTasks: { bootCount: 0, bootMaxMs: 80, totalCount: 0, maxDurationMs: 80 },
    });
    const ghostBootSeg2 = mkCleanSeg({
      longTasks: { bootCount: 1, bootMaxMs: 90, totalCount: 1, maxDurationMs: 90 },
    });
    const ghostBootAgg = aggregateProbeTelemetry([ghostBootSeg1, ghostBootSeg2]);
    expect(
      validateRunPerfBudget(
        { runLabel: 'qa-aud-2-ghost-boot', framePacing: ghostBootAgg.framePacing, longTasks: ghostBootAgg.longTasks },
        { preReload: toReloadSegmentMetrics(ghostBootSeg1), postReload: toReloadSegmentMetrics(ghostBootSeg2) },
        { requireCanonical60Hz: true },
      ).length,
    ).toBeGreaterThan(0);

    const corruptFpSeg1 = mkCleanSeg({
      framePacing: { over20ms: Number.NaN },
    });
    const corruptFpSeg2 = mkCleanSeg();
    const corruptFpAgg = aggregateProbeTelemetry([corruptFpSeg1, corruptFpSeg2]);
    expect(
      validateRunPerfBudget(
        { runLabel: 'qa-aud-2-corrupt-fp', framePacing: corruptFpAgg.framePacing, longTasks: corruptFpAgg.longTasks },
        undefined,
        { requireCanonical60Hz: true },
      ).length,
    ).toBeGreaterThan(0);

    const truncRawSeg1 = mkCleanSeg({
      framePacing: { totalFrames: 300, maxFrameMs: 120, over50ms: 2 },
      gameplayFrameDeltas: [16.7, 16.7],
    });
    const truncRawAgg = aggregateProbeTelemetry([truncRawSeg1, mkCleanSeg()]);
    expect(
      validateRunPerfBudget(
        { runLabel: 'qa-aud-2-trunc-raw', framePacing: truncRawAgg.framePacing, longTasks: truncRawAgg.longTasks },
        undefined,
        { requireCanonical60Hz: true },
      ).length,
    ).toBeGreaterThan(0);

    // Null/non-array rawFrames MUST NOT throw and MUST poison aggregated framePacing fail-closed;
    // mismatched over20ms / over33ms / bootMaxFrameMs MUST also poison fail-closed.
    const nullRawSeg = {
      ...mkCleanSeg(),
      rawFrames: null as unknown as ProbeTelemetrySegment['rawFrames'],
    };
    const nullRawAgg = aggregateProbeTelemetry([nullRawSeg, mkCleanSeg()]);
    expect(
      validateRunPerfBudget(
        { runLabel: 'qa-aud-2-null-raw', framePacing: nullRawAgg.framePacing, longTasks: nullRawAgg.longTasks },
        undefined,
        { requireCanonical60Hz: true },
      ).length,
    ).toBeGreaterThan(0);
    for (const [tag, fpMismatch, gpOverride, bfOverride] of [
      ['over20-mismatch', { over20ms: 1 }, [16.7, 16.7, 16.7], []],
      ['over33-mismatch', { over20ms: 1, over33ms: 0, maxFrameMs: 35.0 }, [16.7, 16.7, 35.0], []],
      ['bootMax-mismatch', { bootFrames: 1, bootMaxFrameMs: 25.0 }, [16.7, 16.7, 16.7], [120.0]],
    ] as const) {
      const misAgg = aggregateProbeTelemetry([
        mkCleanSeg({
          framePacing: fpMismatch,
          gameplayFrameDeltas: [...gpOverride],
          bootFrameDeltas: [...bfOverride],
        }),
        mkCleanSeg(),
      ]);
      expect(
        validateRunPerfBudget(
          { runLabel: `qa-aud-2-${tag}`, framePacing: misAgg.framePacing, longTasks: misAgg.longTasks },
          undefined,
          { requireCanonical60Hz: true },
        ).length,
        `expected aggregateProbeTelemetry to reject ${tag}`,
      ).toBeGreaterThan(0);
    }

    // [QA-AUD-3] inspectLiveBattlePopovers MUST press Escape BEFORE blurActive() so a broken Escape handler
    //            on focus-opened popovers (.nc-pact-popover / .nc-party-affix-popover) cannot be masked by blur!
    let pactFocused = false;
    let pactOpen = false;
    const pactEscapeTrace: string[] = [];
    const brokenEscPage = {
      pressKey: async (k: string) => {
        pactEscapeTrace.push(`key:${k}`);
        // Deliberately DO NOT close pactOpen on Escape to simulate regression in src/ui/hud.ts:11858!
      },
      waitAnimationFrame: async () => {},
      evaluate: async <T,>(expr: string): Promise<T> => {
        if (expr.includes('el.focus(')) {
          pactEscapeTrace.push('focus');
          pactFocused = true;
          pactOpen = true;
          return true as unknown as T;
        }
        if (expr.includes('active.blur')) {
          pactEscapeTrace.push('blur');
          if (pactFocused) {
            pactFocused = false;
            pactOpen = false; // focusout closes popover!
          }
          return undefined as unknown as T;
        }
        if (expr.includes('readUiLayoutOverflows')) return [] as unknown as T;
        if (expr.includes(JSON.stringify('.nc-pact-popover'))) {
          return pactOpen as unknown as T;
        }
        return false as unknown as T;
      },
    } as unknown as CdpPage;
    const brokenEscRes = await inspectLiveBattlePopovers(
      brokenEscPage,
      new Set(['.nc-pact-popover']),
    );
    expect(brokenEscRes.errors.some((e) => e.includes('Escape failed to close'))).toBe(true);
    expect(pactEscapeTrace.indexOf('key:Escape')).toBeLessThan(pactEscapeTrace.indexOf('blur'));

    // [QA-AUD-3] (b)/(c) + [QA-R44-4] Execute REAL inline JS expressions via `new Function` against a real DOM stub
    //            (ZERO substring-matching `expr.includes` shortcuts!) AND assert live `src/ui/hud.ts` selector coupling.
    const hudSrcForDeep = fs.readFileSync(path.resolve(REPO_ROOT, 'src/ui/hud.ts'), 'utf8');
    for (const requiredHudToken of [
      'nc-battle-log-filter',
      'nc-battle-log-filter--active',
      'nc-target-pop-tabs',
      'nc-target-pop-tab',
      'nc-target-pop-tab--active',
      'nc-relic-downside-badge',
      'nc-relic-popover--downside-ledger',
      'nc-target-popover--overflow',
      'nc-target-pop-scroll-cue',
    ]) {
      expect(hudSrcForDeep, `src/ui/hud.ts must contain ${requiredHudToken}`).toContain(requiredHudToken);
    }

    const createDeepBattlePopoverDomPage = (opts?: {
      readonly keyBtnDisabled?: boolean;
      readonly hideTargetTabs?: boolean;
      readonly ledgerFailsToOpen?: boolean;
      readonly allRestoreFails?: boolean;
      readonly arrowRightStuck?: boolean;
      readonly hideDownsideBadge?: boolean;
      readonly stuckLogEscape?: boolean;
      readonly stuckTargetEscape?: boolean;
      readonly logAriaDrift?: boolean;
      readonly targetAriaDrift?: boolean;
    }) => {
      const pressedKeys: string[] = [];
      let tabFocusCalls = 0;
      let logFilterMode: 'all' | 'key' = 'all';
      let activeTargetTab = 0;
      const bodyEl = { tag: 'BODY', blur: () => {} };
      let activeEl: unknown = bodyEl;

      class MiniEl {
        public hidden = false;
        public disabled = false;
        public parent: MiniEl | null = null;
        public readonly children: MiniEl[] = [];
        public readonly classes = new Set<string>();
        public readonly attrs = new Map<string, string>();
        public onClick?: () => void;
        public onFocus?: () => void;
        public readonly classList = {
          contains: (cls: string) => this.classes.has(cls),
          add: (cls: string) => this.classes.add(cls),
          remove: (cls: string) => this.classes.delete(cls),
        };
        public constructor(initClasses: readonly string[], initAttrs?: Readonly<Record<string, string>>) {
          for (const c of initClasses) this.classes.add(c);
          if (initAttrs) {
            for (const [k, v] of Object.entries(initAttrs)) this.attrs.set(k, v);
          }
        }
        public append(child: MiniEl): MiniEl {
          child.parent = this;
          this.children.push(child);
          return child;
        }
        public getAttribute(name: string): string | null {
          return this.attrs.get(name) ?? null;
        }
        public setAttribute(name: string, val: string): void {
          this.attrs.set(name, val);
        }
        public closest(sel: string): MiniEl | null {
          if (sel !== '[hidden]') return null;
          let cur: MiniEl | null = this;
          while (cur) {
            if (cur.hidden) return cur;
            cur = cur.parent;
          }
          return null;
        }
        public click(): void {
          if (!this.disabled) {
            activeEl = this;
            this.onClick?.();
          }
        }
        public focus(): void {
          activeEl = this;
          this.onFocus?.();
        }
        public blur(): void {
          if (activeEl === this) activeEl = bodyEl;
        }
        public matchesSingle(part: string): boolean {
          const attrMatches = [...part.matchAll(/\[([^=\]]+)="([^"]*)"\]/g)];
          for (const m of attrMatches) {
            if (this.attrs.get(m[1]!) !== m[2]!) return false;
          }
          const stripped = part.replace(/\[[^\]]*\]/g, '');
          const reqClasses = stripped.split('.').filter(Boolean);
          for (const cls of reqClasses) {
            if (!this.classes.has(cls)) return false;
          }
          return reqClasses.length > 0 || attrMatches.length > 0;
        }
        public querySelectorAll(sel: string): MiniEl[] {
          const parts = sel.trim().split(/\s+/);
          const collect = (node: MiniEl, depth: number, out: MiniEl[]): void => {
            for (const ch of node.children) {
              const matched = ch.matchesSingle(parts[depth]!);
              if (matched) {
                if (depth === parts.length - 1) out.push(ch);
                else collect(ch, depth + 1, out);
              }
              collect(ch, depth, out);
            }
          };
          const out: MiniEl[] = [];
          collect(this, 0, out);
          return out;
        }
        public querySelector(sel: string): MiniEl | null {
          return this.querySelectorAll(sel)[0] ?? null;
        }
      }

      const root = new MiniEl(['nc-root']);
      const logDrawer = root.append(new MiniEl(['nc-battle-log-drawer']));
      logDrawer.hidden = true;
      const keyBtn = logDrawer.append(
        new MiniEl(['nc-battle-log-filter'], { 'data-log-filter': 'key', 'aria-pressed': 'false' }),
      );
      keyBtn.disabled = opts?.keyBtnDisabled === true;
      const allBtn = logDrawer.append(
        new MiniEl(['nc-battle-log-filter', 'nc-battle-log-filter--active'], {
          'data-log-filter': 'all',
          'aria-pressed': 'true',
        }),
      );
      const syncLogBtns = () => {
        const isAll = logFilterMode === 'all';
        allBtn.classList[isAll ? 'add' : 'remove']('nc-battle-log-filter--active');
        keyBtn.classList[!isAll ? 'add' : 'remove']('nc-battle-log-filter--active');
        allBtn.setAttribute('aria-pressed', isAll ? 'true' : 'false');
        keyBtn.setAttribute('aria-pressed', !isAll && !opts?.logAriaDrift ? 'true' : 'false');
      };
      keyBtn.onClick = () => {
        logFilterMode = 'key';
        syncLogBtns();
      };
      allBtn.onClick = () => {
        if (!opts?.allRestoreFails) {
          logFilterMode = 'all';
          syncLogBtns();
        }
      };

      const targetPop = root.append(new MiniEl(['nc-target-popover']));
      targetPop.hidden = true;
      const targetTabsWrap = targetPop.append(new MiniEl(['nc-target-pop-tabs']));
      targetTabsWrap.hidden = opts?.hideTargetTabs === true;
      const tab0 = targetTabsWrap.append(
        new MiniEl(['nc-target-pop-tab', 'nc-target-pop-tab--active'], {
          'aria-selected': opts?.targetAriaDrift ? 'false' : 'true',
        }),
      );
      const tab1 = targetTabsWrap.append(
        new MiniEl(['nc-target-pop-tab'], { 'aria-selected': 'false' }),
      );
      tab0.onFocus = () => {
        tabFocusCalls += 1;
      };
      tab1.onFocus = () => {
        tabFocusCalls += 1;
      };
      const syncTabs = () => {
        for (const [idx, t] of [tab0, tab1].entries()) {
          const isAct = idx === activeTargetTab;
          t.classList[isAct ? 'add' : 'remove']('nc-target-pop-tab--active');
          t.setAttribute('aria-selected', isAct && !opts?.targetAriaDrift ? 'true' : 'false');
        }
      };

      const downsideBadge = root.append(new MiniEl(['nc-relic-downside-badge']));
      downsideBadge.hidden = opts?.hideDownsideBadge === true;
      const relicPop = root.append(new MiniEl(['nc-relic-popover']));
      relicPop.hidden = true;
      downsideBadge.onClick = () => {
        if (!opts?.ledgerFailsToOpen) {
          relicPop.hidden = false;
          relicPop.classList.add('nc-relic-popover--downside-ledger');
        }
      };

      const doc = {
        body: bodyEl,
        get activeElement() {
          return activeEl;
        },
        querySelector: (sel: string) => root.querySelector(sel),
        querySelectorAll: (sel: string) => root.querySelectorAll(sel),
      };
      const win = {
        __ncPlaytestProbe: { readUiLayoutOverflows: () => [] },
      };

      const page = {
        pressKey: async (k: string) => {
          pressedKeys.push(k);
          if (k === 'KeyH') {
            logDrawer.hidden = false;
          } else if (k === 'KeyT') {
            targetPop.hidden = false;
            syncTabs();
          } else if (k === 'ArrowRight' && !targetPop.hidden && !opts?.arrowRightStuck) {
            // Mirrors ExploreScene e1987aa6: works directly when body is focused (no tab.focus() needed)
            activeTargetTab = (activeTargetTab + 1) % 2;
            syncTabs();
          } else if (k === 'Escape') {
            if (!opts?.stuckLogEscape) logDrawer.hidden = true;
            if (!opts?.stuckTargetEscape) targetPop.hidden = true;
            relicPop.hidden = true;
            relicPop.classList.remove('nc-relic-popover--downside-ledger');
          }
        },
        waitAnimationFrame: async () => {},
        evaluate: async <T,>(expr: string): Promise<T> =>
          new Function('window', 'document', 'HTMLElement', `return ${expr}`)(win, doc, MiniEl) as T,
      } as unknown as CdpPage;

      return {
        page,
        pressedKeys,
        getLogFilterMode: () => logFilterMode,
        getActiveTargetTab: () => activeTargetTab,
        getTabFocusCalls: () => tabFocusCalls,
        getActiveElement: () => activeEl,
        bodyEl,
      };
    };

    const deepHarness = createDeepBattlePopoverDomPage();
    const deepRes = await inspectDeepLiveBattlePopovers(
      deepHarness.page,
      new Set(LIVE_BATTLE_POPOVER_DEEP_CHECKPOINTS),
      { battleTurn: 2, livingEnemies: 2, hasActiveDownsideRelic: true },
    );
    expect(deepRes.errors).toEqual([]);
    expect(deepRes.failedCheckpoints).toEqual([]);
    expect(deepRes.completedCheckpoints).toEqual([
      'battle-log-filter',
      'target-multi-enemy-tabs',
      'relic-downside-ledger',
    ]);
    expect(deepHarness.getLogFilterMode()).toBe('all');
    expect(deepHarness.getActiveTargetTab()).toBe(1);
    expect(deepHarness.getTabFocusCalls()).toBe(0);
    expect(deepHarness.getActiveElement()).toBe(deepHarness.bodyEl);
    expect(deepRes.samplesByCheckpoint.map((s) => s.checkpoint)).toEqual([
      'battle-popover:.nc-battle-log-drawer:filtered',
      'battle-popover:.nc-target-popover:multi-enemy',
      'battle-popover:.nc-target-popover:multi-enemy-nav',
      'battle-popover:.nc-relic-popover:downside-ledger',
    ]);

    // [QA-AUD-3] (c) inspectDeepLiveBattlePopovers MUST fail closed on all 3 prerequisite-met regression modes
    //            when executing real inline DOM expressions!
    const brokenDeepHarness = createDeepBattlePopoverDomPage({
      keyBtnDisabled: true,
      hideTargetTabs: true,
      ledgerFailsToOpen: true,
    });
    const brokenDeepRes = await inspectDeepLiveBattlePopovers(
      brokenDeepHarness.page,
      new Set(LIVE_BATTLE_POPOVER_DEEP_CHECKPOINTS),
      { battleTurn: 2, livingEnemies: 2, hasActiveDownsideRelic: true },
    );
    expect(brokenDeepRes.completedCheckpoints).toEqual([]);
    expect(brokenDeepRes.failedCheckpoints).toEqual([
      'battle-log-filter',
      'target-multi-enemy-tabs',
      'relic-downside-ledger',
    ]);
    expect(brokenDeepRes.errors.some((e) => e.includes('failed to click key filter pill'))).toBe(true);
    expect(brokenDeepRes.errors.some((e) => e.includes('expected >=2 visible target tabs'))).toBe(true);
    expect(brokenDeepRes.errors.some((e) => e.includes('did not open downside ledger'))).toBe(true);

    // Also verify failed 'all' restore & stuck ArrowRight fail closed on real DOM execution
    const restoreStuckHarness = createDeepBattlePopoverDomPage({
      allRestoreFails: true,
      arrowRightStuck: true,
    });
    const restoreStuckRes = await inspectDeepLiveBattlePopovers(
      restoreStuckHarness.page,
      new Set(['battle-log-filter', 'target-multi-enemy-tabs']),
      { battleTurn: 2, livingEnemies: 2 },
    );
    expect(restoreStuckRes.completedCheckpoints).toEqual([]);
    expect(restoreStuckRes.failedCheckpoints).toEqual(['battle-log-filter', 'target-multi-enemy-tabs']);
    expect(restoreStuckRes.errors.some((e) => e.includes('all filter pill did not restore'))).toBe(true);
    expect(restoreStuckRes.errors.some((e) => e.includes('ArrowRight did not advance'))).toBe(true);

    // [QA-AUD-4] Live exported ExploreScene cadence constants + canonical serializeBattleTurnActionSignature + os-reduced parity
    expect(BATTLE_TURN_CADENCE_SEC).toBe(0.18);
    expect(BATTLE_TURN_CADENCE_REDUCED_SEC).toBe(0.08);
    expect(BATTLE_TURN_SAME_SKILL_BOUNCE_GUARD_SEC).toBe(0.045);
    expect(BATTLE_TURN_SAME_SKILL_BOUNCE_GUARD_REDUCED_SEC).toBe(0.04);
    const canonicalSkillAction = serializeBattleTurnActionSignature({
      simInput: { type: 'use_skill', skillIndex: 0 },
      keys: ['KeyJ'],
    });
    expect(canonicalSkillAction).toEqual({ actionSig: 'skill:0', primaryKey: 'KeyJ' });
    const normalCadenceWait = resolveBattleSameActionCadenceWaitMs({
      preset: 'normal',
      prevAction: canonicalSkillAction,
      nextAction: canonicalSkillAction,
      elapsedSinceLastDispatchMs: 0,
    });
    const osReducedCadenceWait = resolveBattleSameActionCadenceWaitMs({
      preset: 'os-reduced',
      prevAction: canonicalSkillAction,
      nextAction: canonicalSkillAction,
      elapsedSinceLastDispatchMs: 0,
    });
    const uiReducedCadenceWait = resolveBattleSameActionCadenceWaitMs({
      preset: 'ui-reduced',
      prevAction: canonicalSkillAction,
      nextAction: canonicalSkillAction,
      elapsedSinceLastDispatchMs: 0,
    });
    expect(normalCadenceWait).toBeGreaterThan(BATTLE_TURN_CADENCE_SEC * 1000);
    expect(osReducedCadenceWait).toBe(normalCadenceWait);
    expect(uiReducedCadenceWait).toBeGreaterThan(BATTLE_TURN_CADENCE_REDUCED_SEC * 1000);

    // [QA-AUD-5] docs/PLAYTEST.md factual accuracy, caliber isolation & closed-ticket evidence
    const playtestMd = fs.readFileSync(path.resolve(REPO_ROOT, 'docs/PLAYTEST.md'), 'utf8');
    expect(playtestMd).not.toContain('@mon-core 91ce704b');
    expect(playtestMd).not.toContain('fdb5b881` 战中存盘防抖');
    expect(playtestMd).not.toContain('@mon-core 7e029b99');
    expect(playtestMd).not.toContain('34,343 帧');
    expect(playtestMd).toContain('3bf734c9');
    expect(playtestMd).toContain('742414ae');
    expect(playtestMd).toContain('9de554d9');
    expect(playtestMd).toContain('basecamp-codex');
    expect(playtestMd).toContain('✅ **`[QA-Vis-3FSealAmbientTooDim][P2]`**');

    // [QA-AUD-6] Integer counter enforcement, bootCount/bootFrames contradiction checks,
    //            PASSIVE_PROBE_SCRIPT summarizeFrames NaN/Infinity propagation & canonical caliber tags
    const baseCleanFp: FramePacingSummary = {
      totalFrames: 300,
      medianMs: 16.7,
      effectiveHz: 60,
      maxFrameMs: 33.4,
      p95Ms: 16.8,
      p99Ms: 16.8,
      over20ms: 2,
      over33ms: 1,
      over50ms: 0,
      droppedFramesVsMedian: 2,
      maxExcessOverMedianMs: 16.7,
      bootFrames: 10,
      bootMaxFrameMs: 120,
    };
    const baseCleanLt: LongTaskSummary = {
      supported: true,
      bootCount: 1,
      bootMaxMs: 90,
      gameplayCount: 0,
      gameplayMaxMs: 0,
      gameplayTotalMs: 0,
      totalCount: 1,
      maxDurationMs: 90,
    };
    for (const [tag, fpMod, ltMod] of [
      ['frac-bootCount', {}, { bootCount: 0.5, totalCount: 0.5 }],
      ['bootCount-pos-zeroMax', {}, { bootCount: 1, bootMaxMs: 0, totalCount: 1, maxDurationMs: 0 }],
      ['frac-totalFrames', { totalFrames: 300.5 }, {}],
      ['frac-over20', { over20ms: 1.5 }, {}],
      ['frac-dropped', { droppedFramesVsMedian: 0.5 }, {}],
      ['zero-bootFrames-posMax', { bootFrames: 0, bootMaxFrameMs: 500 }, {}],
      ['pos-bootFrames-zeroMax', { bootFrames: 5, bootMaxFrameMs: 0 }, {}],
    ] as const) {
      expect(
        validateRunPerfBudget(
          { runLabel: `qa-aud-6-${tag}`, framePacing: { ...baseCleanFp, ...fpMod }, longTasks: { ...baseCleanLt, ...ltMod } },
          undefined,
          { requireCanonical60Hz: true },
        ).length,
        `expected validateRunPerfBudget to reject ${tag}`,
      ).toBeGreaterThan(0);
    }
    const baseEntry = {
      battleIndex: 1,
      floor: 1,
      isBoss: false,
      speciesId: 'seal_ink',
      expectedTotalMs: 1020,
      expectedInputUnlockMs: 560,
      hudVisibleMs: 560,
      entranceDurationMs: 1020,
      frameCount: 60,
      medianMs: 16.7,
      effectiveHz: 60,
      maxFrameMs: 33.4,
      p95FrameMs: 16.8,
      droppedFramesVsMedian: 0,
      maxExcessOverMedianMs: 16.7,
      framesOver20ms: 1,
      framesOver33ms: 1,
      framesOver50ms: 0,
      longTasksCount: 0,
      longTasksMaxMs: 0,
    };
    expect(
      validateBattleEntries(
        [{ runLabel: 'qa-aud-6-be-frac', motion: 'normal', framePacing: baseCleanFp, battleEntries: [{ ...baseEntry, frameCount: 10.5 }] }],
        'normal',
      ).length,
    ).toBeGreaterThan(0);
    expect(
      validateBattleEntries(
        [{ runLabel: 'qa-aud-6-be-over33', motion: 'normal', framePacing: baseCleanFp, battleEntries: [{ ...baseEntry, framesOver33ms: 0.5 }] }],
        'normal',
      ).length,
    ).toBeGreaterThan(0);
    expect(
      validateBattleEntries(
        [{ runLabel: 'qa-aud-6-be-lt-zeromax', motion: 'normal', framePacing: baseCleanFp, battleEntries: [{ ...baseEntry, longTasksCount: 1, longTasksMaxMs: 0 }] }],
        'normal',
      ).some((e) => e.includes('invalid LongTask metrics')),
    ).toBe(true);

    // Browser PASSIVE_PROBE_SCRIPT.summarizeFrames() must preserve NaN on corrupted deltas (Walk Burst path)
    // AND PASSIVE_PROBE_SCRIPT early capture keydown listener must stamp window.__ncSubModalPerf.keyAnchorTs!
    const probeRafQueue: Array<(ts: number) => void> = [];
    const probeKeydowns: Array<(e: { code?: string }) => void> = [];
    let probeClockMs = 500;
    const probeWin: Record<string, unknown> = {
      addEventListener: (ev: string, fn: (e: { code?: string }) => void) => {
        if (ev === 'keydown') probeKeydowns.push(fn);
      },
      requestAnimationFrame: (cb: (ts: number) => void) => {
        probeRafQueue.push(cb);
        return probeRafQueue.length;
      },
      performance: { now: () => probeClockMs },
      console: { error: () => {}, warn: () => {} },
      document: { querySelector: () => null, querySelectorAll: () => [] },
    };
    probeWin.window = probeWin;
    new Function('window', 'document', 'performance', 'console', PASSIVE_PROBE_SCRIPT)(
      probeWin,
      probeWin.document,
      probeWin.performance,
      probeWin.console,
    );
    const probeApi = probeWin.__ncPlaytestProbe as {
      markGameplayReady: () => void;
      getTelemetry: () => { framePacing: FramePacingSummary };
    };
    // Verify early capture keydown hook stamps matching expectedKey and ignores mismatched/disposed
    const disposedSubPerf = { disposed: true, keyAnchorTs: null as number | null, expectedKey: 'KeyC' };
    probeWin.__ncSubModalPerf = disposedSubPerf;
    probeClockMs = 605.0;
    for (const fn of probeKeydowns) fn({ code: 'KeyC' });
    expect(disposedSubPerf.keyAnchorTs).toBeNull();

    const subPerfState = { disposed: false, keyAnchorTs: null as number | null, expectedKey: 'KeyC' };
    probeWin.__ncSubModalPerf = subPerfState;
    probeClockMs = 612.5;
    for (const fn of probeKeydowns) fn({ code: 'KeyH' });
    expect(subPerfState.keyAnchorTs).toBeNull();
    probeClockMs = 620.25;
    for (const fn of probeKeydowns) fn({ code: 'KeyC' });
    expect(subPerfState.keyAnchorTs).toBe(620.25);

    // Corrupted bootFrameDeltas (Infinity) before markGameplayReady MUST propagate bootMaxFrameMs: NaN
    probeRafQueue.shift()?.(-1e308);
    probeRafQueue.shift()?.(1e308); // boot phase -> Infinity pushed into bootFrameDeltas
    const bootCorruptTel = probeApi.getTelemetry();
    expect(Number.isNaN(bootCorruptTel.framePacing.bootMaxFrameMs)).toBe(true);

    probeClockMs = -1e308;
    probeApi.markGameplayReady();
    probeRafQueue.shift()?.(-1e308);
    probeRafQueue.shift()?.(1e308); // finite overflow -> dt = Infinity pushed into gameplayFrameDeltas
    const corruptedTel = probeApi.getTelemetry();
    expect(Number.isNaN(corruptedTel.framePacing.maxFrameMs)).toBe(true);
    expect(Number.isNaN(corruptedTel.framePacing.over50ms)).toBe(true);
    expect(Number.isNaN(corruptedTel.framePacing.medianMs)).toBe(true);
    expect(Number.isNaN(corruptedTel.framePacing.bootMaxFrameMs)).toBe(true);

    const lineStd = formatBaseCampSubModalPerfLine(preciseRes.perfMetrics);
    expect(lineStd).toContain(SHOTS_ON_NON_COMPARABLE_TAG);
    expect(lineStd).not.toContain(LOW_HZ_NON_COMPARABLE_TAG);
    const lineLowHz = formatBaseCampSubModalPerfLine(preciseRes.perfMetrics, { lowHz: true });
    expect(lineLowHz).toContain(SHOTS_ON_NON_COMPARABLE_TAG);
    expect(lineLowHz).toContain(LOW_HZ_NON_COMPARABLE_TAG);
  });

  it('31. Commit R40 (R44 4-Axis Audit Closure: QA-R44-1 through QA-R44-6 & 720p HUD contact probe)', async () => {
    // [QA-R44-1] (a) aggregateProbeTelemetry MUST NOT wipe NaN/negative/Infinity resumeTimeoutCount to 0
    //                in either single-segment OR multi-segment branches!
    const mkSegR40 = (overrides?: {
      framePacing?: Partial<FramePacingSummary>;
      longTasks?: Partial<LongTaskSummary>;
      gameplayFrameDeltas?: number[];
      bootFrameDeltas?: number[];
      resumeTimeoutCount?: number;
    }): ProbeTelemetrySegment => {
      const gp = overrides?.gameplayFrameDeltas ?? [16.7, 16.7, 16.7];
      const bf = overrides?.bootFrameDeltas ?? [];
      return {
        errors: [],
        warnings: [],
        framePacing: {
          totalFrames: gp.length,
          medianMs: 16.7,
          effectiveHz: 60,
          maxFrameMs: 16.7,
          p95Ms: 16.7,
          p99Ms: 16.7,
          over20ms: 0,
          over33ms: 0,
          over50ms: 0,
          droppedFramesVsMedian: 0,
          maxExcessOverMedianMs: 0,
          bootFrames: bf.length,
          bootMaxFrameMs: bf.length > 0 ? Math.max(...bf) : 0,
          ...overrides?.framePacing,
        },
        longTasks: {
          supported: true,
          bootCount: 0,
          bootMaxMs: 0,
          gameplayCount: 0,
          gameplayMaxMs: 0,
          gameplayTotalMs: 0,
          totalCount: 0,
          maxDurationMs: 0,
          ...overrides?.longTasks,
        },
        battleEntries: [],
        ...(overrides?.resumeTimeoutCount !== undefined
          ? { resumeTimeoutCount: overrides.resumeTimeoutCount }
          : {}),
        rawFrames: { gameplayFrameDeltas: gp, bootFrameDeltas: bf },
      };
    };
    const nanRtcSingle = aggregateProbeTelemetry([mkSegR40({ resumeTimeoutCount: Number.NaN })]);
    expect(Number.isNaN(nanRtcSingle.resumeTimeoutCount)).toBe(true);
    expect(
      validateRunPerfBudget({
        runLabel: 'r44-1-nan-rtc-single',
        framePacing: nanRtcSingle.framePacing,
        longTasks: nanRtcSingle.longTasks,
        resumeTimeoutCount: nanRtcSingle.resumeTimeoutCount,
      }).length,
    ).toBeGreaterThan(0);
    const negRtcMulti = aggregateProbeTelemetry([mkSegR40({ resumeTimeoutCount: -2 }), mkSegR40()]);
    expect(Number.isNaN(negRtcMulti.resumeTimeoutCount)).toBe(true);
    expect(
      validateRunPerfBudget({
        runLabel: 'r44-1-neg-rtc-multi',
        framePacing: negRtcMulti.framePacing,
        longTasks: negRtcMulti.longTasks,
        resumeTimeoutCount: negRtcMulti.resumeTimeoutCount,
      }).length,
    ).toBeGreaterThan(0);

    // [QA-R44-1] (b) Single-segment branch MUST enforce rawFrames <-> framePacing & longTasks integrity
    const hiddenStallSingle = aggregateProbeTelemetry([
      mkSegR40({
        framePacing: { totalFrames: 3, maxFrameMs: 16.7, over20ms: 0, over33ms: 0, over50ms: 0 },
        gameplayFrameDeltas: [16.7, 120.5, 16.7],
      }),
    ]);
    expect(
      validateRunPerfBudget(
        { runLabel: 'r44-1-single-hidden-stall', framePacing: hiddenStallSingle.framePacing, longTasks: hiddenStallSingle.longTasks },
        undefined,
        { requireCanonical60Hz: true },
      ).length,
    ).toBeGreaterThan(0);
    const nullRawSingle = aggregateProbeTelemetry([
      { ...mkSegR40(), rawFrames: null as unknown as ProbeTelemetrySegment['rawFrames'] },
    ]);
    expect(
      validateRunPerfBudget(
        { runLabel: 'r44-1-single-null-raw', framePacing: nullRawSingle.framePacing, longTasks: nullRawSingle.longTasks },
        undefined,
        { requireCanonical60Hz: true },
      ).length,
    ).toBeGreaterThan(0);

    // [QA-R44-1] (c) Multi-segment MUST reject spoofed 60Hz framePacing masking true 24Hz rawFrames!
    const spoofed24HzSeg = mkSegR40({
      gameplayFrameDeltas: Array.from({ length: 50 }, () => 41.7),
      framePacing: {
        totalFrames: 50,
        medianMs: 16.7,
        effectiveHz: 60,
        maxFrameMs: 41.7,
        p95Ms: 41.7,
        p99Ms: 41.7,
        over20ms: 50,
        over33ms: 50,
        over50ms: 0,
        droppedFramesVsMedian: 50,
        maxExcessOverMedianMs: 25,
      },
    });
    const clean60HzLongSeg = mkSegR40({
      gameplayFrameDeltas: Array.from({ length: 200 }, () => 16.7),
      framePacing: { totalFrames: 200 },
    });
    const spoofedAgg = aggregateProbeTelemetry([spoofed24HzSeg, clean60HzLongSeg]);
    expect(
      validateRunPerfBudget(
        { runLabel: 'r44-1-spoofed-24hz', framePacing: spoofedAgg.framePacing, longTasks: spoofedAgg.longTasks },
        undefined,
        { requireCanonical60Hz: true },
      ).length,
    ).toBeGreaterThan(0);

    // [QA-R44-2] & [QA-R44-4] Execute REAL PASSIVE_PROBE_SCRIPT on shared winStub:
    //   - Finished pre-window captureShot LT (end <= keyTs) MUST be excluded
    //   - Real Blink WillProcessTask 5ms-lead LT (start = keyTs - 5, duration = 63.4) MUST be captured!
    //   - Unanchored keyAnchorTs === null MUST fail closed!
    let r40Clock = 3000;
    let r40RafId = 1;
    const r40Rafs = new Map<number, (ts: number) => void>();
    const r40Keydowns: Array<(e: { code?: string }) => void> = [];
    const r40LtQueue: Array<{ startTime: number; duration: number }> = [];
    const r40MutObs: Array<{ cb: () => void; disconnected: boolean }> = [];
    const r40Open = new Set<string>();
    const r40Doc = {
      documentElement: {},
      body: {},
      querySelector: (sel: string) => (r40Open.has(sel) ? { hidden: false, closest: () => null } : null),
      querySelectorAll: () => [],
    };
    const r40Win: Record<string, unknown> = {
      addEventListener: (ev: string, fn: (e: { code?: string }) => void) => {
        if (ev === 'keydown') r40Keydowns.push(fn);
      },
      performance: { now: () => r40Clock },
      console: { error: () => {}, warn: () => {} },
      document: r40Doc,
      requestAnimationFrame: (cb: (ts: number) => void) => {
        const id = r40RafId++;
        r40Rafs.set(id, cb);
        return id;
      },
      cancelAnimationFrame: (id: number) => {
        r40Rafs.delete(id);
      },
      PerformanceObserver: class R40MockPerfObs {
        public observe(): void {}
        public takeRecords(): Array<{ startTime: number; duration: number }> {
          return r40LtQueue.splice(0, r40LtQueue.length);
        }
        public disconnect(): void {}
      },
      MutationObserver: class R40MockMutObs {
        private readonly rec: { cb: () => void; disconnected: boolean };
        public constructor(cb: () => void) {
          this.rec = { cb, disconnected: false };
          r40MutObs.push(this.rec);
        }
        public observe(): void {}
        public disconnect(): void {
          this.rec.disconnected = true;
        }
      },
    };
    r40Win.window = r40Win;
    // Install REAL PASSIVE_PROBE_SCRIPT so its capture keydown listener stamps __ncSubModalPerf.keyAnchorTs!
    new Function('window', 'document', 'performance', 'console', PASSIVE_PROBE_SCRIPT)(
      r40Win,
      r40Doc,
      r40Win.performance,
      r40Win.console,
    );
    const r40Page = {
      pressKey: async (k: string) => {
        r40Clock += 10;
        const keyTs = r40Clock;
        for (const fn of r40Keydowns) fn({ code: k });
        if (k === 'KeyC') {
          r40LtQueue.push({ startTime: keyTs - 60, duration: 55 }); // finished before keydown -> MUST exclude!
          r40LtQueue.push({ startTime: keyTs - 5, duration: 63.4 }); // Blink 5ms WillProcessTask lead -> MUST capture!
          r40Clock += 66.2;
          r40Open.add('.nc-codex-modal');
          for (const m of r40MutObs) if (!m.disconnected) m.cb();
        } else if (k === 'KeyH') {
          r40Clock += 12.0;
          r40Open.add('.nc-chronicle-card');
          for (const m of r40MutObs) if (!m.disconnected) m.cb();
        } else if (k === 'Escape') {
          r40Open.clear();
        }
      },
      waitAnimationFrame: async () => {
        r40Clock += 16.7;
        const cbs = Array.from(r40Rafs.values());
        r40Rafs.clear();
        for (const cb of cbs) cb(r40Clock);
      },
      evaluate: async <T,>(expr: string): Promise<T> => {
        if (expr.includes('__ncSubModalPerf')) {
          if (expr.includes('openWallMs')) r40Clock += 20;
          return new Function(
            'window',
            'document',
            'performance',
            'PerformanceObserver',
            'MutationObserver',
            'requestAnimationFrame',
            'cancelAnimationFrame',
            `return ${expr}`,
          )(
            r40Win,
            r40Doc,
            r40Win.performance,
            r40Win.PerformanceObserver,
            r40Win.MutationObserver,
            r40Win.requestAnimationFrame,
            r40Win.cancelAnimationFrame,
          ) as T;
        }
        if (expr.includes('readUiLayoutOverflows')) return [] as unknown as T;
        for (const spec of BASECAMP_SUBMODAL_SPECS) {
          if (expr.includes(JSON.stringify(spec.selector))) {
            return r40Open.has(spec.selector) as unknown as T;
          }
        }
        return undefined as unknown as T;
      },
    } as unknown as CdpPage;
    const r40SubRes = await inspectBaseCampSubModals(r40Page, 'r44-2-blink-lead', { timeoutMs: 200 });
    // [QA-R56-2] Blink lead-time LongTask (63.4ms) MUST still surface a fail-closed error!
    expect(r40SubRes.errors.length).toBe(1);
    expect(r40SubRes.errors[0]).toContain('basecamp-codex');
    expect(r40SubRes.errors[0]).toContain('LongTask');
    const r40Codex = r40SubRes.perfMetrics?.find((m) => m.checkpoint === 'basecamp-codex');
    expect(r40Codex?.keyAnchored).toBe(true);
    expect(r40Codex?.longTasksCount).toBe(1);
    expect(r40Codex?.longTasksMaxMs).toBe(63.4);
    expect(r40Codex?.openWallMs).toBeCloseTo(66.2, 1);

    // [QA-R44-2] (b) Unanchored subModalPerf (keyAnchorTs === null, e.g. PASSIVE_PROBE_SCRIPT hook missing)
    //                MUST fail closed instead of silently falling back to CDP-skewed startWallMs!
    const unanchoredOpen = new Set<string>();
    let unanchoredClock = 4000;
    let unanchoredRafSeq = 1;
    const unanchoredRafs = new Map<number, (ts: number) => void>();
    const unanchoredWin: Record<string, unknown> = {
      performance: { now: () => unanchoredClock },
      requestAnimationFrame: (cb: (ts: number) => void) => {
        const id = unanchoredRafSeq++;
        unanchoredRafs.set(id, cb);
        return id;
      },
      cancelAnimationFrame: (id: number) => {
        unanchoredRafs.delete(id);
      },
      PerformanceObserver: class {
        public observe(): void {}
        public takeRecords(): Array<{ startTime: number; duration: number }> {
          return [];
        }
        public disconnect(): void {}
      },
    };
    const unanchoredDoc = {
      querySelector: (sel: string) =>
        unanchoredOpen.has(sel) ? { hidden: false, closest: () => null } : null,
    };
    const unanchoredPage = {
      pressKey: async (k: string) => {
        unanchoredClock += 12;
        if (k === 'KeyC') unanchoredOpen.add('.nc-codex-modal');
        else if (k === 'KeyH') unanchoredOpen.add('.nc-chronicle-card');
        else if (k === 'Escape') unanchoredOpen.clear();
      },
      waitAnimationFrame: async () => {
        unanchoredClock += 16.7;
        const cbs = Array.from(unanchoredRafs.values());
        unanchoredRafs.clear();
        for (const cb of cbs) cb(unanchoredClock);
      },
      evaluate: async <T,>(expr: string): Promise<T> => {
        if (expr.includes('__ncSubModalPerf')) {
          return new Function(
            'window',
            'document',
            'performance',
            'PerformanceObserver',
            'requestAnimationFrame',
            'cancelAnimationFrame',
            `return ${expr}`,
          )(
            unanchoredWin,
            unanchoredDoc,
            unanchoredWin.performance,
            unanchoredWin.PerformanceObserver,
            unanchoredWin.requestAnimationFrame,
            unanchoredWin.cancelAnimationFrame,
          ) as T;
        }
        if (expr.includes('readUiLayoutOverflows')) return [] as unknown as T;
        for (const spec of BASECAMP_SUBMODAL_SPECS) {
          if (expr.includes(JSON.stringify(spec.selector))) {
            return unanchoredOpen.has(spec.selector) as unknown as T;
          }
        }
        return undefined as unknown as T;
      },
    } as unknown as CdpPage;
    const unanchoredRes = await inspectBaseCampSubModals(unanchoredPage, 'r44-2-unanchored', { timeoutMs: 200 });
    expect(unanchoredRes.errors.some((e) => e.includes('basecamp-codex') && e.includes('not keydown-anchored'))).toBe(true);
    expect(unanchoredRes.errors.some((e) => e.includes('basecamp-chronicle') && e.includes('not keydown-anchored'))).toBe(true);

    // [QA-R44-3] inspectDeepLiveBattlePopovers real-DOM failure & parity checks:
    //   1) Stuck Escape on battle-log-drawer returns early without cascading KeyT
    //   2) Stuck Escape on target-popover returns early without cascading downside badge click
    //   3) WAI-ARIA drift (CSS --active present but aria-pressed/aria-selected="false") fails closed (&&)
    //   4) hasActiveDownsideRelic: true with hidden .nc-relic-downside-badge fails closed
    //   5) hasActiveDownsideRelicInShadow 1:1 matches CONTENT_PACK.relics + charge exhaustion
    const mkR40DomPage = (opts: {
      readonly stuckLogEscape?: boolean;
      readonly stuckTargetEscape?: boolean;
      readonly logAriaDrift?: boolean;
      readonly targetAriaDrift?: boolean;
      readonly hideDownsideBadge?: boolean;
    }) => {
      const keys: string[] = [];
      let badgeClicked = false;
      class El {
        public hidden = false;
        public disabled = false;
        public parent: El | null = null;
        public readonly children: El[] = [];
        public readonly classes = new Set<string>();
        public readonly attrs = new Map<string, string>();
        public onClick?: () => void;
        public readonly classList = {
          contains: (c: string) => this.classes.has(c),
          add: (c: string) => this.classes.add(c),
          remove: (c: string) => this.classes.delete(c),
        };
        public constructor(cls: readonly string[], attrs?: Readonly<Record<string, string>>) {
          for (const c of cls) this.classes.add(c);
          if (attrs) for (const [k, v] of Object.entries(attrs)) this.attrs.set(k, v);
        }
        public append(ch: El): El {
          ch.parent = this;
          this.children.push(ch);
          return ch;
        }
        public getAttribute(k: string): string | null {
          return this.attrs.get(k) ?? null;
        }
        public setAttribute(k: string, v: string): void {
          this.attrs.set(k, v);
        }
        public closest(s: string): El | null {
          if (s !== '[hidden]') return null;
          let cur: El | null = this;
          while (cur) {
            if (cur.hidden) return cur;
            cur = cur.parent;
          }
          return null;
        }
        public click(): void {
          this.onClick?.();
        }
        public blur(): void {}
        public matches(p: string): boolean {
          for (const m of p.matchAll(/\[([^=\]]+)="([^"]*)"\]/g)) {
            if (this.attrs.get(m[1]!) !== m[2]!) return false;
          }
          const req = p.replace(/\[[^\]]*\]/g, '').split('.').filter(Boolean);
          return req.every((c) => this.classes.has(c));
        }
        public querySelectorAll(sel: string): El[] {
          const parts = sel.trim().split(/\s+/);
          const out: El[] = [];
          const walk = (n: El, d: number): void => {
            for (const ch of n.children) {
              if (ch.matches(parts[d]!)) {
                if (d === parts.length - 1) out.push(ch);
                else walk(ch, d + 1);
              }
              walk(ch, d);
            }
          };
          walk(this, 0);
          return out;
        }
        public querySelector(sel: string): El | null {
          return this.querySelectorAll(sel)[0] ?? null;
        }
      }
      const root = new El(['root']);
      const drawer = root.append(new El(['nc-battle-log-drawer']));
      drawer.hidden = true;
      const kBtn = drawer.append(new El(['nc-battle-log-filter'], { 'data-log-filter': 'key', 'aria-pressed': 'false' }));
      const aBtn = drawer.append(new El(['nc-battle-log-filter', 'nc-battle-log-filter--active'], { 'data-log-filter': 'all', 'aria-pressed': 'true' }));
      kBtn.onClick = () => {
        kBtn.classList.add('nc-battle-log-filter--active');
        aBtn.classList.remove('nc-battle-log-filter--active');
        kBtn.setAttribute('aria-pressed', opts.logAriaDrift ? 'false' : 'true');
        aBtn.setAttribute('aria-pressed', 'false');
      };
      aBtn.onClick = () => {
        aBtn.classList.add('nc-battle-log-filter--active');
        kBtn.classList.remove('nc-battle-log-filter--active');
        aBtn.setAttribute('aria-pressed', 'true');
        kBtn.setAttribute('aria-pressed', 'false');
      };
      const tPop = root.append(new El(['nc-target-popover']));
      tPop.hidden = true;
      const tabs = tPop.append(new El(['nc-target-pop-tabs']));
      const t0 = tabs.append(new El(['nc-target-pop-tab', 'nc-target-pop-tab--active'], { 'aria-selected': opts.targetAriaDrift ? 'false' : 'true' }));
      const t1 = tabs.append(new El(['nc-target-pop-tab'], { 'aria-selected': 'false' }));
      let tabIdx = 0;
      const badge = root.append(new El(['nc-relic-downside-badge']));
      badge.hidden = opts.hideDownsideBadge === true;
      const rPop = root.append(new El(['nc-relic-popover']));
      rPop.hidden = true;
      badge.onClick = () => {
        badgeClicked = true;
        rPop.hidden = false;
        rPop.classList.add('nc-relic-popover--downside-ledger');
      };
      const doc = {
        activeElement: null,
        querySelector: (sel: string) => root.querySelector(sel),
        querySelectorAll: (sel: string) => root.querySelectorAll(sel),
      };
      const win = { __ncPlaytestProbe: { readUiLayoutOverflows: () => [] } };
      const page = {
        pressKey: async (k: string) => {
          keys.push(k);
          if (k === 'KeyH') drawer.hidden = false;
          else if (k === 'KeyT') tPop.hidden = false;
          else if (k === 'ArrowRight' && !tPop.hidden) {
            tabIdx = (tabIdx + 1) % 2;
            t0.classList[tabIdx === 0 ? 'add' : 'remove']('nc-target-pop-tab--active');
            t1.classList[tabIdx === 1 ? 'add' : 'remove']('nc-target-pop-tab--active');
            t0.setAttribute('aria-selected', tabIdx === 0 && !opts.targetAriaDrift ? 'true' : 'false');
            t1.setAttribute('aria-selected', tabIdx === 1 && !opts.targetAriaDrift ? 'true' : 'false');
          } else if (k === 'Escape') {
            if (!opts.stuckLogEscape) drawer.hidden = true;
            if (!opts.stuckTargetEscape) tPop.hidden = true;
            rPop.hidden = true;
            rPop.classList.remove('nc-relic-popover--downside-ledger');
          }
        },
        waitAnimationFrame: async () => {},
        evaluate: async <T,>(expr: string): Promise<T> =>
          new Function('window', 'document', 'HTMLElement', `return ${expr}`)(win, doc, El) as T,
      } as unknown as CdpPage;
      return { page, keys, wasBadgeClicked: () => badgeClicked };
    };

    const stuckLog = mkR40DomPage({ stuckLogEscape: true });
    const stuckLogRes = await inspectDeepLiveBattlePopovers(
      stuckLog.page,
      new Set(['battle-log-filter', 'target-multi-enemy-tabs']),
      { battleTurn: 2, livingEnemies: 2 },
    );
    expect(stuckLogRes.errors.some((e) => e.includes('Escape failed to close drawer'))).toBe(true);
    expect(stuckLog.keys).not.toContain('KeyT');

    const stuckTarget = mkR40DomPage({ stuckTargetEscape: true });
    const stuckTargetRes = await inspectDeepLiveBattlePopovers(
      stuckTarget.page,
      new Set(['target-multi-enemy-tabs', 'relic-downside-ledger']),
      { battleTurn: 2, livingEnemies: 2, hasActiveDownsideRelic: true },
    );
    expect(stuckTargetRes.errors.some((e) => e.includes('Escape failed to close popover'))).toBe(true);
    expect(stuckTarget.wasBadgeClicked()).toBe(false);

    const ariaDrift = mkR40DomPage({ logAriaDrift: true, targetAriaDrift: true, hideDownsideBadge: true });
    const ariaDriftRes = await inspectDeepLiveBattlePopovers(
      ariaDrift.page,
      new Set(LIVE_BATTLE_POPOVER_DEEP_CHECKPOINTS),
      { battleTurn: 2, livingEnemies: 2, hasActiveDownsideRelic: true },
    );
    expect(ariaDriftRes.failedCheckpoints).toEqual([
      'battle-log-filter',
      'target-multi-enemy-tabs',
      'relic-downside-ledger',
    ]);
    expect(ariaDriftRes.errors.some((e) => e.includes('key filter pill did not activate'))).toBe(true);
    expect(ariaDriftRes.errors.some((e) => e.includes('expected >=2 visible target tabs'))).toBe(true);
    expect(ariaDriftRes.errors.some((e) => e.includes('expected visible .nc-relic-downside-badge'))).toBe(true);

    const downsideRelicDef = CONTENT_PACK.relics.find(
      (r) => typeof r.downsideSummary === 'string' && r.downsideSummary.trim().length > 0 && r.downsideSummary.trim() !== '无额外代价',
    );
    expect(downsideRelicDef).toBeDefined();
    const baseRelicShadow = createShadowRun(401, 5);
    expect(
      hasActiveDownsideRelicInShadow({
        ...baseRelicShadow,
        relics: [{ id: downsideRelicDef!.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 }],
      }),
    ).toBe(true);
    expect(
      hasActiveDownsideRelicInShadow({
        ...baseRelicShadow,
        relics: [{ id: downsideRelicDef!.id, active: true, charges: 0, maxCharges: 1, triggeredCount: 1 }],
      }),
    ).toBe(false);
    expect(
      hasActiveDownsideRelicInShadow({
        ...baseRelicShadow,
        relics: [{ id: downsideRelicDef!.id, active: false, charges: 0, maxCharges: null, triggeredCount: 0 }],
      }),
    ).toBe(false);
    expect(
      hasActiveDownsideRelicInShadow({
        ...baseRelicShadow,
        relics: [],
      }),
    ).toBe(false);
    expect(
      hasActiveDownsideRelicInShadow({
        ...baseRelicShadow,
        relics: [{ id: 'unknown_non_pack_relic', active: true, charges: 0, maxCharges: null, triggeredCount: 0 }],
      }),
    ).toBe(false);

    // [QA-R44-6] & 720p HUD contact probe: real PASSIVE_PROBE_SCRIPT.readUiLayoutOverflows() checks
    //   - target_popover_overflow_cue_missing (hard violation, >6px threshold matching src/ui/hud.ts:6178-6181)
    //   - coach_relic_overlap (hard violation when gap < -1px)
    //   - coach_relic_flush_contact (informational warning when -1px <= gap < 2px, silent when >= 2px)
    expect(isHardUiLayoutViolationKind('target_popover_overflow_cue_missing')).toBe(true);
    expect(isHardUiLayoutViolationKind('coach_relic_overlap')).toBe(true);
    expect(isHardUiLayoutViolationKind('coach_relic_flush_contact')).toBe(false);

    const runLayoutProbeWithDom = (cfg: {
      readonly targetScrollH: number;
      readonly targetClientH: number;
      readonly targetScrollT?: number;
      readonly hasOverflowClass: boolean;
      readonly cueVisible: boolean;
      readonly coachBottom: number;
      readonly relicTop: number;
      readonly cueDisplay?: string;
      readonly cueVisibility?: string;
      readonly cueOpacity?: string;
      readonly cueTop?: number;
      readonly popDisplay?: string;
      readonly popVisibility?: string;
      readonly popOpacity?: string;
    }): readonly UiLayoutOverflowSample[] => {
      const cueTop = cfg.cueTop ?? 120;
      const cueEl = {
        hidden: !cfg.cueVisible,
        textContent: '↓ 下滑',
        closest: () => null,
        getBoundingClientRect: () => ({
          left: 860,
          right: 920,
          top: cueTop,
          bottom: cueTop + 16,
          width: 60,
          height: 16,
        }),
      };
      const targetPopEl = {
        hidden: false,
        scrollHeight: cfg.targetScrollH,
        clientHeight: cfg.targetClientH,
        scrollTop: cfg.targetScrollT ?? 0,
        scrollWidth: 320,
        clientWidth: 320,
        textContent: '5F Boss Inspector',
        classList: { contains: (c: string) => c === 'nc-target-popover--overflow' && cfg.hasOverflowClass },
        closest: () => null,
        querySelector: (s: string) => (s === '.nc-target-pop-scroll-cue' ? cueEl : null),
        getBoundingClientRect: () => ({ left: 620, right: 940, top: 100, bottom: 420, width: 320, height: 320 }),
      };
      const coachEl = {
        hidden: false,
        scrollWidth: 480,
        clientWidth: 480,
        scrollHeight: 28,
        clientHeight: 28,
        textContent: 'Coach Tip',
        classList: { contains: (c: string) => c === 'nc-coach-strip--battle' },
        closest: () => null,
        getBoundingClientRect: () => ({
          left: 340,
          right: 840,
          top: cfg.coachBottom - 28,
          bottom: cfg.coachBottom,
          width: 500,
          height: 28,
        }),
      };
      const relicPanelEl = {
        hidden: false,
        closest: () => null,
        getBoundingClientRect: () => ({
          left: 340,
          right: 840,
          top: cfg.relicTop,
          bottom: cfg.relicTop + 114,
          width: 500,
          height: 114,
        }),
      };
      const lpDoc = {
        documentElement: { clientWidth: 1280, clientHeight: 720 },
        querySelector: (sel: string) => {
          if (sel === '.nc-target-popover') return targetPopEl;
          if (sel === '.nc-coach-strip') return coachEl;
          if (sel === '.nc-relic-panel') return relicPanelEl;
          return null;
        },
        querySelectorAll: () => [],
      };
      const lpWin: Record<string, unknown> = {
        innerWidth: 1280,
        innerHeight: 720,
        addEventListener: () => {},
        requestAnimationFrame: () => 1,
        performance: { now: () => 1000 },
        console: { error: () => {}, warn: () => {} },
        document: lpDoc,
        getComputedStyle: (el: unknown) => {
          if (el === cueEl) {
            return {
              display: cfg.cueDisplay ?? 'inline-flex',
              visibility: cfg.cueVisibility ?? 'visible',
              opacity: cfg.cueOpacity ?? '1',
              overflowX: 'visible',
              overflowY: 'visible',
            };
          }
          if (el === targetPopEl) {
            return {
              display: cfg.popDisplay ?? 'block',
              visibility: cfg.popVisibility ?? 'visible',
              opacity: cfg.popOpacity ?? '1',
              overflowX: 'visible',
              overflowY: 'auto',
            };
          }
          return { display: 'block', visibility: 'visible', opacity: '1', overflowX: 'visible', overflowY: 'auto' };
        },
      };
      lpWin.window = lpWin;
      new Function('window', 'document', 'performance', 'console', PASSIVE_PROBE_SCRIPT)(
        lpWin,
        lpDoc,
        lpWin.performance,
        lpWin.console,
      );
      return (lpWin.__ncPlaytestProbe as { readUiLayoutOverflows: () => UiLayoutOverflowSample[] }).readUiLayoutOverflows();
    };

    const toWarnings = (samples: readonly UiLayoutOverflowSample[]) =>
      samples.map((s) => ({
        kind: s.kind,
        selector: s.selector,
        axis: s.axis,
        maxScrollPx: s.scrollPx,
        minClientPx: s.clientPx,
        count: 1,
        firstCheckpoint: 'r44-6',
        sampleText: s.sampleText,
      }));
    const brokenLayoutSamples = runLayoutProbeWithDom({
      targetScrollH: 360,
      targetClientH: 300,
      hasOverflowClass: false,
      cueVisible: false,
      coachBottom: 586,
      relicTop: 583, // -3px overlap!
    });
    expect(brokenLayoutSamples.some((s) => s.kind === 'target_popover_overflow_cue_missing')).toBe(true);
    expect(brokenLayoutSamples.some((s) => s.kind === 'coach_relic_overlap')).toBe(true);
    expect(collectHardUiLayoutFailures('r44-6-broken', toWarnings(brokenLayoutSamples)).length).toBeGreaterThanOrEqual(2);

    const flushContactSamples = runLayoutProbeWithDom({
      targetScrollH: 360,
      targetClientH: 300,
      hasOverflowClass: true,
      cueVisible: true,
      coachBottom: 583,
      relicTop: 584, // +1px flush contact (<2px)
    });
    expect(flushContactSamples.some((s) => s.kind === 'target_popover_overflow_cue_missing')).toBe(false);
    expect(flushContactSamples.some((s) => s.kind === 'coach_relic_overlap')).toBe(false);
    expect(flushContactSamples.some((s) => s.kind === 'coach_relic_flush_contact')).toBe(true);
    expect(collectHardUiLayoutFailures('r44-6-flush', toWarnings(flushContactSamples))).toEqual([]);

    const cleanLayoutSamples = runLayoutProbeWithDom({
      targetScrollH: 302, // delta === 2 (<= 2 R69-B8R [R139-Play-2] threshold -> NOT overflow)
      targetClientH: 300,
      hasOverflowClass: false,
      cueVisible: false,
      coachBottom: 583,
      relicTop: 594, // +11px breathing room (R69-B8J)
    });
    expect(cleanLayoutSamples).toEqual([]);

    // [QA-R56-3] CSS-hidden or below-fold .nc-target-pop-scroll-cue MUST emit target_popover_overflow_cue_missing,
    // while CSS-hidden .nc-target-popover itself MUST NOT emit a false positive!
    for (const negCfg of [
      { cueDisplay: 'none' },
      { cueVisibility: 'hidden' },
      { cueOpacity: '0' },
      { cueTop: 422 }, // below targetPopEl.bottom (420)
    ]) {
      const negSamples = runLayoutProbeWithDom({
        targetScrollH: 360,
        targetClientH: 300,
        hasOverflowClass: true,
        cueVisible: true,
        coachBottom: 583,
        relicTop: 594,
        ...negCfg,
      });
      expect(
        negSamples.some((s) => s.kind === 'target_popover_overflow_cue_missing'),
        `expected target_popover_overflow_cue_missing for ${JSON.stringify(negCfg)}`,
      ).toBe(true);
    }
    expect(
      runLayoutProbeWithDom({
        targetScrollH: 360,
        targetClientH: 300,
        hasOverflowClass: false,
        cueVisible: false,
        coachBottom: 583,
        relicTop: 594,
        popOpacity: '0',
      }),
    ).toEqual([]);

    // [QA-R44-5] docs/PLAYTEST.md report-evidence hygiene:
    //   - Disclaims pre-R39 CDP-skewed subModalPerf (openWallMs > firstRafMs)
    //   - Removes unverified "GC LT" attribution
    //   - Tracks active [QA-Perf-F5BossGameover-60ms] & latest main verification
    const latestPlaytestMd = fs.readFileSync(path.resolve(REPO_ROOT, 'docs/PLAYTEST.md'), 'utf8');
    expect(latestPlaytestMd).toContain('[PRE-R39 CDP-SKEWED / NON-COMPARABLE WITH R39+]');
    expect(latestPlaytestMd).not.toContain('55ms GC LT');
    expect(latestPlaytestMd).toContain('[QA-Perf-F5BossGameover-60ms]');
    expect(latestPlaytestMd).toContain('1c833b38');
  });

  it('32. Commit R41 ([R128-Play-1] live [T] keyboard vertical scroll deep checkpoint, cdp PageUp/PageDown/Home/End keys & PLAYTEST.md R66/5a5d38d5 closure)', async () => {
    // (1) cdp.ts resolves PageUp / PageDown / Home / End descriptors for [R128-Play-1] keyboard nav
    expect(resolveKeyDescriptor('PageUp')).toEqual({ key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 });
    expect(resolveKeyDescriptor('PageDown')).toEqual({ key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 });
    expect(resolveKeyDescriptor('End')).toEqual({ key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
    expect(resolveKeyDescriptor('Home')).toEqual({ key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 });

    // (2) LIVE_BATTLE_POPOVER_DEEP_CHECKPOINTS includes 'target-overflow-keyboard-scroll'
    expect(LIVE_BATTLE_POPOVER_DEEP_CHECKPOINTS).toContain('target-overflow-keyboard-scroll');

    // (3) Real DOM-executing test for inspectDeepLiveBattlePopovers('target-overflow-keyboard-scroll'):
    //     exercises BODY-focused KeyT -> ArrowDown -> PageDown (to bottom, verifying --reached & !--overflow)
    //     -> PageUp (scroll back up) -> Escape close, plus fail-closed regression modes!
    const mkScrollTargetPage = (opts?: {
      readonly scrollHeight?: number;
      readonly clientHeight?: number;
      readonly brokenArrowDown?: boolean;
      readonly brokenReachedCue?: boolean;
      readonly hideCueAtBottom?: boolean;
      readonly vanishAfterOpen?: boolean;
      readonly brokenPageUp?: boolean;
      readonly stuckEscape?: boolean;
    }) => {
      const sh = opts?.scrollHeight ?? 420;
      const ch = opts?.clientHeight ?? 240;
      const maxScroll = Math.max(0, sh - ch);
      const keys: string[] = [];
      let badgeClicked = false;
      const bodyEl = { tag: 'BODY', blur: () => {} };
      const activeEl: unknown = bodyEl;

      class ScrollEl {
        public hidden = false;
        public disabled = false;
        public scrollHeight = 0;
        public clientHeight = 0;
        public scrollTop = 0;
        public parent: ScrollEl | null = null;
        public readonly children: ScrollEl[] = [];
        public readonly classes = new Set<string>();
        public onClick?: () => void;
        public readonly classList = {
          contains: (c: string) => this.classes.has(c),
          add: (c: string) => this.classes.add(c),
          remove: (c: string) => this.classes.delete(c),
        };
        public constructor(cls: readonly string[]) {
          for (const c of cls) this.classes.add(c);
        }
        public append(child: ScrollEl): ScrollEl {
          child.parent = this;
          this.children.push(child);
          return child;
        }
        public closest(s: string): ScrollEl | null {
          if (s !== '[hidden]') return null;
          let cur: ScrollEl | null = this;
          while (cur) {
            if (cur.hidden) return cur;
            cur = cur.parent;
          }
          return null;
        }
        public click(): void {
          this.onClick?.();
        }
        public blur(): void {}
        public matches(p: string): boolean {
          const req = p.replace(/\[[^\]]*\]/g, '').split('.').filter(Boolean);
          return req.length > 0 && req.every((c) => this.classes.has(c));
        }
        public querySelectorAll(sel: string): ScrollEl[] {
          const parts = sel.trim().split(/\s+/);
          const out: ScrollEl[] = [];
          const walk = (n: ScrollEl, d: number): void => {
            for (const chNode of n.children) {
              if (chNode.matches(parts[d]!)) {
                if (d === parts.length - 1) out.push(chNode);
                else walk(chNode, d + 1);
              }
              walk(chNode, d);
            }
          };
          walk(this, 0);
          return out;
        }
        public querySelector(sel: string): ScrollEl | null {
          return this.querySelectorAll(sel)[0] ?? null;
        }
      }

      const root = new ScrollEl(['root']);
      const targetPop = root.append(new ScrollEl(['nc-target-popover']));
      targetPop.hidden = true;
      targetPop.scrollHeight = sh;
      targetPop.clientHeight = ch;
      targetPop.scrollTop = 0;
      const cue = targetPop.append(new ScrollEl(['nc-target-pop-scroll-cue']));
      cue.hidden = true;
      const badge = root.append(new ScrollEl(['nc-relic-downside-badge']));
      badge.hidden = false;
      badge.onClick = () => {
        badgeClicked = true;
      };

      const syncCue = () => {
        const isScrollable = targetPop.scrollHeight - targetPop.clientHeight > 6;
        const hasMoreBelow = isScrollable && targetPop.scrollHeight - targetPop.scrollTop - targetPop.clientHeight > 6;
        cue.hidden = !isScrollable || (opts?.hideCueAtBottom === true && !hasMoreBelow);
        if (!opts?.brokenReachedCue) {
          cue.classList[isScrollable && !hasMoreBelow ? 'add' : 'remove']('nc-target-pop-scroll-cue--reached');
          targetPop.classList[hasMoreBelow ? 'add' : 'remove']('nc-target-popover--overflow');
        } else {
          cue.classList.remove('nc-target-pop-scroll-cue--reached');
          targetPop.classList[isScrollable ? 'add' : 'remove']('nc-target-popover--overflow');
        }
      };

      let targetPopQueryCount = 0;
      const doc = {
        body: bodyEl,
        get activeElement() {
          return activeEl;
        },
        querySelector: (sel: string) => {
          if (opts?.vanishAfterOpen && sel === '.nc-target-popover') {
            targetPopQueryCount += 1;
            if (targetPopQueryCount >= 2) return null;
          }
          return root.querySelector(sel);
        },
        querySelectorAll: (sel: string) => root.querySelectorAll(sel),
      };
      const win = { __ncPlaytestProbe: { readUiLayoutOverflows: () => [] } };
      const lineStep = Math.max(36, Math.round(ch * 0.45));
      const pageStep = Math.max(56, Math.round(ch * 0.85));
      // [QA-R47-4] Mirror src/ui/hud.ts:6198-6216: schedule scroll-cue updates onto an async rAF queue
      // that ONLY drains inside waitAnimationFrame(), proving playthrough.ts genuinely awaits a frame!
      const pendingCueRafs: Array<() => void> = [];
      const scheduleCueRaf = () => {
        pendingCueRafs.push(syncCue);
      };
      const page = {
        pressKey: async (k: string) => {
          keys.push(k);
          if (k === 'KeyT') {
            targetPop.hidden = false;
            targetPop.scrollTop = 0;
            scheduleCueRaf();
          } else if (k === 'ArrowDown' && !targetPop.hidden && !opts?.brokenArrowDown) {
            targetPop.scrollTop = Math.min(maxScroll, targetPop.scrollTop + lineStep);
            scheduleCueRaf();
          } else if (k === 'PageDown' && !targetPop.hidden) {
            targetPop.scrollTop = Math.min(maxScroll, targetPop.scrollTop + pageStep);
            scheduleCueRaf();
          } else if (k === 'PageUp' && !targetPop.hidden && !opts?.brokenPageUp) {
            targetPop.scrollTop = Math.max(0, targetPop.scrollTop - pageStep);
            scheduleCueRaf();
          } else if (k === 'Escape') {
            if (!opts?.stuckEscape) targetPop.hidden = true;
          }
        },
        waitAnimationFrame: async () => {
          const jobs = pendingCueRafs.splice(0, pendingCueRafs.length);
          for (const fn of jobs) fn();
        },
        evaluate: async <T,>(expr: string): Promise<T> =>
          new Function('window', 'document', 'HTMLElement', `return ${expr}`)(win, doc, ScrollEl) as T,
      } as unknown as CdpPage;

      return { page, keys, getScrollTop: () => targetPop.scrollTop, wasBadgeClicked: () => badgeClicked };
    };

    const scrollPass = mkScrollTargetPage();
    const scrollPassRes = await inspectDeepLiveBattlePopovers(
      scrollPass.page,
      new Set(['target-overflow-keyboard-scroll']),
      { battleTurn: 1, livingEnemies: 1, isBoss: true },
    );
    expect(scrollPassRes.errors).toEqual([]);
    expect(scrollPassRes.failedCheckpoints).toEqual([]);
    expect(scrollPassRes.completedCheckpoints).toEqual(['target-overflow-keyboard-scroll']);
    expect(scrollPassRes.samplesByCheckpoint.map((s) => s.checkpoint)).toEqual([
      'battle-popover:.nc-target-popover:overflow',
      'battle-popover:.nc-target-popover:scrolled',
    ]);
    expect(scrollPass.keys).toContain('ArrowDown');
    expect(scrollPass.keys).toContain('PageDown');
    expect(scrollPass.keys).toContain('PageUp');

    // Non-overflowing short Boss popover leaves checkpoint pending (neither completed nor failed)
    const shortBoss = mkScrollTargetPage({ scrollHeight: 240, clientHeight: 240 });
    const shortBossRes = await inspectDeepLiveBattlePopovers(
      shortBoss.page,
      new Set(['target-overflow-keyboard-scroll']),
      { battleTurn: 1, livingEnemies: 1, isBoss: true },
    );
    expect(shortBossRes.errors).toEqual([]);
    expect(shortBossRes.completedCheckpoints).toEqual([]);
    expect(shortBossRes.failedCheckpoints).toEqual([]);

    // Fail-closed: broken ArrowDown, broken --reached cue sync, broken PageUp, and stuck Escape no-cascade
    const brokenDown = mkScrollTargetPage({ brokenArrowDown: true });
    const brokenDownRes = await inspectDeepLiveBattlePopovers(
      brokenDown.page,
      new Set(['target-overflow-keyboard-scroll']),
      { battleTurn: 1, livingEnemies: 1, isBoss: true },
    );
    expect(brokenDownRes.failedCheckpoints).toEqual(['target-overflow-keyboard-scroll']);
    expect(brokenDownRes.errors.some((e) => e.includes('ArrowDown did not scroll'))).toBe(true);

    const brokenCue = mkScrollTargetPage({ brokenReachedCue: true });
    const brokenCueRes = await inspectDeepLiveBattlePopovers(
      brokenCue.page,
      new Set(['target-overflow-keyboard-scroll']),
      { battleTurn: 1, livingEnemies: 1, isBoss: true },
    );
    expect(brokenCueRes.failedCheckpoints).toEqual(['target-overflow-keyboard-scroll']);
    expect(brokenCueRes.errors.some((e) => e.includes('--reached'))).toBe(true);

    const brokenUp = mkScrollTargetPage({ brokenPageUp: true });
    const brokenUpRes = await inspectDeepLiveBattlePopovers(
      brokenUp.page,
      new Set(['target-overflow-keyboard-scroll']),
      { battleTurn: 1, livingEnemies: 1, isBoss: true },
    );
    expect(brokenUpRes.failedCheckpoints).toEqual(['target-overflow-keyboard-scroll']);
    expect(brokenUpRes.errors.some((e) => e.includes('PageUp did not scroll up'))).toBe(true);

    const stuckScrollEsc = mkScrollTargetPage({ stuckEscape: true });
    const stuckScrollRes = await inspectDeepLiveBattlePopovers(
      stuckScrollEsc.page,
      new Set(['target-overflow-keyboard-scroll', 'relic-downside-ledger']),
      { battleTurn: 1, livingEnemies: 1, isBoss: true, hasActiveDownsideRelic: true },
    );
    expect(stuckScrollRes.errors.some((e) => e.includes('Escape failed to close popover'))).toBe(true);
    expect(stuckScrollEsc.wasBadgeClicked()).toBe(false);

    // Tiny 8px overflow: ArrowDown hits bottom in 1 step (0 PageDown iterations) and PageUp scrolls back up
    const tinyOverflow = mkScrollTargetPage({ scrollHeight: 248, clientHeight: 240 });
    const tinyOverflowRes = await inspectDeepLiveBattlePopovers(
      tinyOverflow.page,
      new Set(['target-overflow-keyboard-scroll']),
      { battleTurn: 1, livingEnemies: 1, isBoss: true },
    );
    expect(tinyOverflowRes.errors).toEqual([]);
    expect(tinyOverflowRes.completedCheckpoints).toEqual(['target-overflow-keyboard-scroll']);
    expect(tinyOverflow.keys).not.toContain('PageDown');

    // [R46-3] Hidden scroll cue at bottom while --reached remains attached MUST fail closed!
    const hiddenBottomCue = mkScrollTargetPage({ hideCueAtBottom: true });
    const hiddenBottomCueRes = await inspectDeepLiveBattlePopovers(
      hiddenBottomCue.page,
      new Set(['target-overflow-keyboard-scroll']),
      { battleTurn: 1, livingEnemies: 1, isBoss: true },
    );
    expect(hiddenBottomCueRes.failedCheckpoints).toEqual(['target-overflow-keyboard-scroll']);
    expect(hiddenBottomCueRes.errors.some((e) => e.includes('cueVisible=false'))).toBe(true);

    // Popover disappearing between isVisible and readScrollState (initState === null) MUST fail closed!
    const vanishedPop = mkScrollTargetPage({ vanishAfterOpen: true });
    const vanishedPopRes = await inspectDeepLiveBattlePopovers(
      vanishedPop.page,
      new Set(['target-overflow-keyboard-scroll']),
      { battleTurn: 1, livingEnemies: 1, isBoss: true },
    );
    expect(vanishedPopRes.failedCheckpoints).toEqual(['target-overflow-keyboard-scroll']);
    expect(vanishedPopRes.errors.some((e) => e.includes('unavailable before scroll inspection'))).toBe(true);

    // (4) [R46-1/2] docs/PLAYTEST.md records R66 closure of [QA-Vis-720pCoachRelicZeroGap], symmetric EXIT=1
    //     disclosure & updated 7/8 [QA-Perf-F5BossGameover-60ms] tracking without unsupported causal overclaim
    const r41PlaytestMd = fs.readFileSync(path.resolve(REPO_ROOT, 'docs/PLAYTEST.md'), 'utf8');
    expect(r41PlaytestMd).toContain('✅ **`[QA-Vis-720pCoachRelicZeroGap][P2]`**');
    expect(r41PlaytestMd).toContain('5a5d38d5');
    expect(r41PlaytestMd).toContain('tests/audit-playtest-save-fixes.test.ts');
    expect(r41PlaytestMd).not.toContain('证实 `R69-B8K` 已将峰压从 `59–62ms` 降至 `51–57ms`');
    expect(r41PlaytestMd).toContain('7/8');
  });

  it('33. Commit R42 (R47 4-Axis Deep Audit Closure: QA-R47-1 through QA-R47-5)', async () => {
    // [QA-R47-1] PASSIVE_PROBE_SCRIPT.endBattleEntry() & summarizeLongTasks() MUST propagate NaN fail-closed
    //            on Infinity/NaN/negative deltas & task durations (never silently clamping to 0 via round2)!
    let r42Clock = 1000;
    const r42Rafs: Array<(ts: number) => void> = [];
    const r42LtCbHolder: {
      cb: ((list: { getEntries: () => Array<{ startTime: number; duration: number; name: string }> }) => void) | null;
    } = { cb: null };
    let r42BattleEntered = false;
    const r42Win: Record<string, unknown> = {
      addEventListener: () => {},
      requestAnimationFrame: (cb: (ts: number) => void) => {
        r42Rafs.push(cb);
        return r42Rafs.length;
      },
      performance: { now: () => r42Clock },
      console: { error: () => {}, warn: () => {} },
      PerformanceObserver: class {
        public constructor(cb: (list: { getEntries: () => Array<{ startTime: number; duration: number; name: string }> }) => void) {
          r42LtCbHolder.cb = cb;
        }
        public observe(): void {}
        public takeRecords(): Array<{ startTime: number; duration: number; name: string }> {
          return [];
        }
      },
      document: {
        querySelector: (sel: string) =>
          sel === '.nc-binding-bar' && r42BattleEntered
            ? { hidden: false, style: { opacity: '1' }, closest: () => null }
            : null,
        querySelectorAll: () => [],
      },
    };
    r42Win.window = r42Win;
    new Function('window', 'document', 'performance', 'console', 'PerformanceObserver', PASSIVE_PROBE_SCRIPT)(
      r42Win,
      r42Win.document,
      r42Win.performance,
      r42Win.console,
      r42Win.PerformanceObserver,
    );
    const r42Api = r42Win.__ncPlaytestProbe as {
      markGameplayReady: () => void;
      beginBattleEntry: (meta: Record<string, unknown>) => void;
      endBattleEntry: () => {
        readonly medianMs: number;
        readonly effectiveHz: number;
        readonly maxFrameMs: number;
        readonly p95FrameMs: number;
        readonly framesOver50ms: number;
        readonly longTasksCount: number;
        readonly longTasksMaxMs: number;
      } | null;
      getTelemetry: () => { longTasks: LongTaskSummary };
    };
    r42Api.markGameplayReady();
    // (a) Low-Hz Infinity battle-entry delta (ts overflow) MUST propagate maxFrameMs=NaN (NOT 0!)
    r42BattleEntered = true;
    r42Clock = -1e308;
    r42Api.beginBattleEntry({
      battleIndex: 1,
      floor: 1,
      isBoss: false,
      speciesId: 'seal_ink',
      expectedTotalMs: 1020,
      expectedInputUnlockMs: 560,
    });
    r42Rafs.shift()?.(-1e308);
    r42Rafs.shift()?.(-1e308 + 41.7);
    r42Rafs.shift()?.(1e308); // dt = Infinity pushed into entry.frameDeltas!
    const infEntry = r42Api.endBattleEntry();
    expect(infEntry).not.toBeNull();
    expect(Number.isNaN(infEntry!.maxFrameMs)).toBe(true);
    expect(Number.isNaN(infEntry!.p95FrameMs)).toBe(true);
    expect(Number.isNaN(infEntry!.framesOver50ms)).toBe(true);
    expect(infEntry!.effectiveHz).toBe(0);

    // (b) Corrupted LongTask durations (Infinity / negative) in BOTH summarizeLongTasks & endBattleEntry
    //     MUST propagate NaN fail-closed (and fail validateRunPerfBudget), never clamping to 0!
    r42Clock = 2000;
    r42Api.beginBattleEntry({
      battleIndex: 2,
      floor: 1,
      isBoss: false,
      speciesId: 'seal_ink',
      expectedTotalMs: 280,
      expectedInputUnlockMs: 200,
    });
    r42Rafs.shift()?.(2000);
    r42Rafs.shift()?.(2016.7);
    r42Clock = 2040;
    r42LtCbHolder.cb?.({
      getEntries: () => [
        { startTime: 2010, duration: Number.POSITIVE_INFINITY, name: 'self' },
      ],
    });
    const infLtBattle = r42Api.endBattleEntry();
    expect(infLtBattle).not.toBeNull();
    expect(infLtBattle!.longTasksCount).toBe(1);
    expect(Number.isNaN(infLtBattle!.longTasksMaxMs)).toBe(true);
    const badLtTel = r42Api.getTelemetry();
    expect(Number.isNaN(badLtTel.longTasks.gameplayMaxMs)).toBe(true);
    expect(Number.isNaN(badLtTel.longTasks.gameplayTotalMs)).toBe(true);
    expect(Number.isNaN(badLtTel.longTasks.maxDurationMs)).toBe(true);
    expect(
      validateRunPerfBudget(
        {
          runLabel: 'qa-r47-1-corrupt-lt',
          framePacing: {
            totalFrames: 60,
            medianMs: 16.7,
            effectiveHz: 60,
            maxFrameMs: 16.8,
            p95Ms: 16.8,
            p99Ms: 16.8,
            over20ms: 0,
            over33ms: 0,
            over50ms: 0,
            droppedFramesVsMedian: 0,
            maxExcessOverMedianMs: 0.1,
            bootFrames: 0,
            bootMaxFrameMs: 0,
          },
          longTasks: badLtTel.longTasks,
        },
        undefined,
        { requireCanonical60Hz: true },
      ).length,
    ).toBeGreaterThan(0);

    // (c) Negative boot LongTask duration (before markGameplayReady) MUST poison bootMaxMs & maxDurationMs to NaN
    const negLtCbHolder: {
      cb: ((list: { getEntries: () => Array<{ startTime: number; duration: number; name: string }> }) => void) | null;
    } = { cb: null };
    const negWin: Record<string, unknown> = {
      addEventListener: () => {},
      requestAnimationFrame: () => 1,
      performance: { now: () => 500 },
      console: { error: () => {}, warn: () => {} },
      PerformanceObserver: class {
        public constructor(cb: (list: { getEntries: () => Array<{ startTime: number; duration: number; name: string }> }) => void) {
          negLtCbHolder.cb = cb;
        }
        public observe(): void {}
        public takeRecords(): Array<{ startTime: number; duration: number; name: string }> {
          return [];
        }
      },
      document: { querySelector: () => null, querySelectorAll: () => [] },
    };
    negWin.window = negWin;
    new Function('window', 'document', 'performance', 'console', 'PerformanceObserver', PASSIVE_PROBE_SCRIPT)(
      negWin,
      negWin.document,
      negWin.performance,
      negWin.console,
      negWin.PerformanceObserver,
    );
    negLtCbHolder.cb?.({ getEntries: () => [{ startTime: 100, duration: -55, name: 'self' }] });
    const negBootTel = (negWin.__ncPlaytestProbe as { getTelemetry: () => { longTasks: LongTaskSummary } }).getTelemetry();
    expect(negBootTel.longTasks.bootCount).toBe(1);
    expect(Number.isNaN(negBootTel.longTasks.bootMaxMs)).toBe(true);
    expect(Number.isNaN(negBootTel.longTasks.maxDurationMs)).toBe(true);

    // (d) [QA-R48-1] Corrupted LongTask with startTime=NaN & finite duration=60 after markGameplayReady()
    //     MUST fail closed in BOTH summarizeLongTasks + validateRunPerfBudget AND endBattleEntry + validateBattleEntries!
    const nanStartLtHolder: {
      cb: ((list: { getEntries: () => Array<{ startTime: number; duration: number; name: string }> }) => void) | null;
    } = { cb: null };
    const nanStartRafs: Array<(ts: number) => void> = [];
    let nanStartClock = 3000;
    const nanStartWin: Record<string, unknown> = {
      addEventListener: () => {},
      requestAnimationFrame: (cb: (ts: number) => void) => {
        nanStartRafs.push(cb);
        return nanStartRafs.length;
      },
      performance: { now: () => nanStartClock },
      console: { error: () => {}, warn: () => {} },
      PerformanceObserver: class {
        public constructor(cb: (list: { getEntries: () => Array<{ startTime: number; duration: number; name: string }> }) => void) {
          nanStartLtHolder.cb = cb;
        }
        public observe(): void {}
        public takeRecords(): Array<{ startTime: number; duration: number; name: string }> {
          return [];
        }
      },
      document: {
        querySelector: (sel: string) =>
          sel === '.nc-binding-bar' ? { hidden: false, style: { opacity: '1' }, closest: () => null } : null,
        querySelectorAll: () => [],
      },
    };
    nanStartWin.window = nanStartWin;
    new Function('window', 'document', 'performance', 'console', 'PerformanceObserver', PASSIVE_PROBE_SCRIPT)(
      nanStartWin,
      nanStartWin.document,
      nanStartWin.performance,
      nanStartWin.console,
      nanStartWin.PerformanceObserver,
    );
    const nanStartApi = nanStartWin.__ncPlaytestProbe as {
      markGameplayReady: () => void;
      beginBattleEntry: (meta: Record<string, unknown>) => void;
      endBattleEntry: () => {
        readonly battleIndex: number;
        readonly floor: number;
        readonly isBoss: boolean;
        readonly speciesId: string;
        readonly expectedTotalMs: number;
        readonly expectedInputUnlockMs: number;
        readonly hudVisibleMs: number;
        readonly entranceDurationMs: number;
        readonly frameCount: number;
        readonly medianMs: number;
        readonly effectiveHz: number;
        readonly maxFrameMs: number;
        readonly p95FrameMs: number;
        readonly droppedFramesVsMedian: number;
        readonly maxExcessOverMedianMs: number;
        readonly framesOver20ms: number;
        readonly framesOver33ms: number;
        readonly framesOver50ms: number;
        readonly longTasksCount: number;
        readonly longTasksMaxMs: number;
      } | null;
      getTelemetry: () => { longTasks: LongTaskSummary };
    };
    nanStartApi.markGameplayReady();
    nanStartApi.beginBattleEntry({
      battleIndex: 1,
      floor: 1,
      isBoss: false,
      speciesId: 'seal_ink',
      expectedTotalMs: 280,
      expectedInputUnlockMs: 200,
    });
    nanStartRafs.shift()?.(3000);
    nanStartRafs.shift()?.(3016.7);
    nanStartClock = 3040;
    nanStartLtHolder.cb?.({
      getEntries: () => [{ startTime: Number.NaN, duration: 60, name: 'self' }],
    });
    const nanStartEntry = nanStartApi.endBattleEntry();
    expect(nanStartEntry).not.toBeNull();
    expect(nanStartEntry!.longTasksCount).toBe(1);
    expect(Number.isNaN(nanStartEntry!.longTasksMaxMs)).toBe(true);
    expect(
      validateBattleEntries(
        [{ runLabel: 'qa-r48-1-nan-start-entry', motion: 'normal', battleEntries: [nanStartEntry!] }],
        'normal',
        { requireCanonical60Hz: true },
      ).length,
    ).toBeGreaterThan(0);
    const nanStartTel = nanStartApi.getTelemetry();
    expect(nanStartTel.longTasks.gameplayCount).toBe(1);
    expect(Number.isNaN(nanStartTel.longTasks.gameplayMaxMs)).toBe(true);
    expect(Number.isNaN(nanStartTel.longTasks.maxDurationMs)).toBe(true);
    expect(
      validateRunPerfBudget(
        {
          runLabel: 'qa-r48-1-nan-start-run',
          framePacing: {
            totalFrames: 60,
            medianMs: 16.7,
            effectiveHz: 60,
            maxFrameMs: 16.8,
            p95Ms: 16.8,
            p99Ms: 16.8,
            over20ms: 0,
            over33ms: 0,
            over50ms: 0,
            droppedFramesVsMedian: 0,
            maxExcessOverMedianMs: 0.1,
            bootFrames: 0,
            bootMaxFrameMs: 0,
          },
          longTasks: nanStartTel.longTasks,
        },
        undefined,
        { requireCanonical60Hz: true },
      ).length,
    ).toBeGreaterThan(0);

    // (e) [QA-R48-2] summarizeBattleEntryMetrics MUST propagate NaN fail-closed across overall/cold/steady
    //     maxFrameMs & frame counts instead of masking behind 0 or a healthy sibling's maxFrameMs!
    const healthyBattleEntry = {
      battleIndex: 1,
      floor: 1,
      isBoss: false,
      speciesId: 'seal_ink',
      expectedTotalMs: 1020,
      expectedInputUnlockMs: 560,
      hudVisibleMs: 560,
      entranceDurationMs: 1020,
      frameCount: 40,
      medianMs: 16.7,
      effectiveHz: 60,
      maxFrameMs: 16.8,
      p95FrameMs: 16.8,
      droppedFramesVsMedian: 0,
      maxExcessOverMedianMs: 0.1,
      framesOver20ms: 0,
      framesOver33ms: 0,
      framesOver50ms: 0,
      longTasksCount: 0,
      longTasksMaxMs: 0,
    };
    const corruptSteadyEntry = {
      ...healthyBattleEntry,
      battleIndex: 2,
      maxFrameMs: Number.NaN,
      framesOver50ms: Number.NaN,
    };
    const rollupWithCorruptSteady = summarizeBattleEntryMetrics([healthyBattleEntry, corruptSteadyEntry]);
    expect(Number.isNaN(rollupWithCorruptSteady.battleEntryMaxFrameMs)).toBe(true);
    expect(rollupWithCorruptSteady.battleEntryColdMaxFrameMs).toBe(16.8);
    expect(Number.isNaN(rollupWithCorruptSteady.battleEntrySteadyMaxFrameMs)).toBe(true);
    expect(rollupWithCorruptSteady.battleEntryFramesOver33ms).toBe(0);
    expect(Number.isNaN(rollupWithCorruptSteady.battleEntryFramesOver50ms)).toBe(true);
    const rollupWithCorruptCold = summarizeBattleEntryMetrics([
      { ...healthyBattleEntry, battleIndex: 1, maxFrameMs: -5 },
    ]);
    expect(Number.isNaN(rollupWithCorruptCold.battleEntryMaxFrameMs)).toBe(true);
    expect(Number.isNaN(rollupWithCorruptCold.battleEntryColdMaxFrameMs)).toBe(true);

    // [QA-R47-2] inspectBaseCampSubModals MUST fail closed when:
    //            (a) longTasksSupported === false, AND
    //            (b) onRaf never fires (rafMeasured === false — never fabricate firstRafMs = visibleAtMs!),
    //            while (c) waiting 1 extra rAF when modal opens lazily succeeds cleanly with rafMeasured === true!
    const noLtOpen = new Set<string>();
    const noLtKeydowns: Array<(e: { code?: string }) => void> = [];
    let noLtClock = 5000;
    let noLtRafId = 1;
    const noLtRafs = new Map<number, (ts: number) => void>();
    const noLtDoc = {
      documentElement: {},
      body: {},
      querySelector: (sel: string) =>
        noLtOpen.has(sel) ? { hidden: false, closest: () => null } : null,
      querySelectorAll: () => [],
    };
    const noLtWin: Record<string, unknown> = {
      addEventListener: (ev: string, fn: (e: { code?: string }) => void) => {
        if (ev === 'keydown') noLtKeydowns.push(fn);
      },
      performance: { now: () => noLtClock },
      console: { error: () => {}, warn: () => {} },
      document: noLtDoc,
      requestAnimationFrame: (cb: (ts: number) => void) => {
        const id = noLtRafId++;
        noLtRafs.set(id, cb);
        return id;
      },
      cancelAnimationFrame: (id: number) => {
        noLtRafs.delete(id);
      },
      PerformanceObserver: class {
        public observe(): void {
          throw new Error('longtask unsupported');
        }
        public disconnect(): void {}
      },
    };
    noLtWin.window = noLtWin;
    new Function('window', 'document', 'performance', 'console', PASSIVE_PROBE_SCRIPT)(
      noLtWin,
      noLtDoc,
      noLtWin.performance,
      noLtWin.console,
    );
    const noLtPage = {
      pressKey: async (k: string) => {
        noLtClock += 5;
        for (const fn of noLtKeydowns) fn({ code: k });
        if (k === 'KeyC') noLtOpen.add('.nc-codex-modal');
        else if (k === 'KeyH') noLtOpen.add('.nc-chronicle-card');
        else if (k === 'Escape') noLtOpen.clear();
      },
      waitAnimationFrame: async () => {
        noLtClock += 16.7;
        const cbs = Array.from(noLtRafs.values());
        noLtRafs.clear();
        for (const cb of cbs) cb(noLtClock);
      },
      evaluate: async <T,>(expr: string): Promise<T> => {
        if (expr.includes('__ncSubModalPerf')) {
          return new Function(
            'window',
            'document',
            'performance',
            'PerformanceObserver',
            'requestAnimationFrame',
            'cancelAnimationFrame',
            `return ${expr}`,
          )(
            noLtWin,
            noLtDoc,
            noLtWin.performance,
            noLtWin.PerformanceObserver,
            noLtWin.requestAnimationFrame,
            noLtWin.cancelAnimationFrame,
          ) as T;
        }
        if (expr.includes('readUiLayoutOverflows')) return [] as unknown as T;
        for (const spec of BASECAMP_SUBMODAL_SPECS) {
          if (expr.includes(JSON.stringify(spec.selector))) {
            return noLtOpen.has(spec.selector) as unknown as T;
          }
        }
        return undefined as unknown as T;
      },
    } as unknown as CdpPage;
    const noLtRes = await inspectBaseCampSubModals(noLtPage, 'r47-2-no-lt', { timeoutMs: 200 });
    expect(noLtRes.errors.some((e) => e.includes('basecamp-codex') && e.includes('LongTask'))).toBe(true);
    expect(noLtRes.errors.some((e) => e.includes('basecamp-chronicle') && e.includes('LongTask'))).toBe(true);

    // (b) Stalled rAF (onRaf never fires even after post-open wait) MUST report rafMeasured=false & fail closed!
    const noRafOpen = new Set<string>();
    const noRafKeydowns: Array<(e: { code?: string }) => void> = [];
    const noRafMutObs: Array<{ cb: () => void; disconnected: boolean }> = [];
    let noRafClock = 6000;
    const noRafDoc = {
      documentElement: {},
      body: {},
      querySelector: (sel: string) =>
        noRafOpen.has(sel) ? { hidden: false, closest: () => null } : null,
      querySelectorAll: () => [],
    };
    const noRafWin: Record<string, unknown> = {
      addEventListener: (ev: string, fn: (e: { code?: string }) => void) => {
        if (ev === 'keydown') noRafKeydowns.push(fn);
      },
      performance: { now: () => noRafClock },
      console: { error: () => {}, warn: () => {} },
      document: noRafDoc,
      requestAnimationFrame: () => 1, // deliberately never invokes callback!
      cancelAnimationFrame: () => {},
      PerformanceObserver: class {
        public observe(): void {}
        public takeRecords(): Array<{ startTime: number; duration: number }> {
          return [];
        }
        public disconnect(): void {}
      },
      MutationObserver: class {
        private readonly rec: { cb: () => void; disconnected: boolean };
        public constructor(cb: () => void) {
          this.rec = { cb, disconnected: false };
          noRafMutObs.push(this.rec);
        }
        public observe(): void {}
        public disconnect(): void {
          this.rec.disconnected = true;
        }
      },
    };
    noRafWin.window = noRafWin;
    new Function('window', 'document', 'performance', 'console', PASSIVE_PROBE_SCRIPT)(
      noRafWin,
      noRafDoc,
      noRafWin.performance,
      noRafWin.console,
    );
    const noRafPage = {
      pressKey: async (k: string) => {
        noRafClock += 5;
        for (const fn of noRafKeydowns) fn({ code: k });
        if (k === 'KeyC') {
          noRafClock += 8;
          noRafOpen.add('.nc-codex-modal');
          for (const m of noRafMutObs) if (!m.disconnected) m.cb();
        } else if (k === 'KeyH') {
          noRafClock += 6;
          noRafOpen.add('.nc-chronicle-card');
          for (const m of noRafMutObs) if (!m.disconnected) m.cb();
        } else if (k === 'Escape') {
          noRafOpen.clear();
        }
      },
      waitAnimationFrame: async () => {
        noRafClock += 16.7;
      },
      evaluate: async <T,>(expr: string): Promise<T> => {
        if (expr.includes('__ncSubModalPerf')) {
          return new Function(
            'window',
            'document',
            'performance',
            'PerformanceObserver',
            'MutationObserver',
            'requestAnimationFrame',
            'cancelAnimationFrame',
            `return ${expr}`,
          )(
            noRafWin,
            noRafDoc,
            noRafWin.performance,
            noRafWin.PerformanceObserver,
            noRafWin.MutationObserver,
            noRafWin.requestAnimationFrame,
            noRafWin.cancelAnimationFrame,
          ) as T;
        }
        if (expr.includes('readUiLayoutOverflows')) return [] as unknown as T;
        for (const spec of BASECAMP_SUBMODAL_SPECS) {
          if (expr.includes(JSON.stringify(spec.selector))) {
            return noRafOpen.has(spec.selector) as unknown as T;
          }
        }
        return undefined as unknown as T;
      },
    } as unknown as CdpPage;
    const noRafRes = await inspectBaseCampSubModals(noRafPage, 'r47-2-no-raf', { timeoutMs: 200 });
    expect(noRafRes.perfMetrics?.every((m) => m.rafMeasured === false)).toBe(true);
    expect(noRafRes.errors.some((e) => e.includes('basecamp-codex') && e.includes('rafMeasured=false'))).toBe(true);
    expect(noRafRes.errors.some((e) => e.includes('basecamp-chronicle') && e.includes('rafMeasured=false'))).toBe(true);

    // (c) [QA-R48-3] Lazy modal open (becomes visible AFTER the initial waitAnimationFrame() returns,
    //     so needsPostOpenRaf === true MUST trigger an extra post-open waitAnimationFrame() that drains onRaf
    //     and succeeds cleanly with rafMeasured === true & errors === [])!
    const lazyOpen = new Set<string>();
    const lazyPending = new Set<string>();
    const lazyPolls = new Map<string, number>();
    const lazyKeydowns: Array<(e: { code?: string }) => void> = [];
    const lazyMutObs: Array<{ cb: () => void; disconnected: boolean }> = [];
    let lazyClock = 7000;
    let lazyRafSeq = 1;
    let lazyWaitRafCount = 0;
    const lazyRafs = new Map<number, (ts: number) => void>();
    const lazyDoc = {
      documentElement: {},
      body: {},
      querySelector: (sel: string) =>
        lazyOpen.has(sel) ? { hidden: false, closest: () => null } : null,
      querySelectorAll: () => [],
    };
    const lazyWin: Record<string, unknown> = {
      addEventListener: (ev: string, fn: (e: { code?: string }) => void) => {
        if (ev === 'keydown') lazyKeydowns.push(fn);
      },
      performance: { now: () => lazyClock },
      console: { error: () => {}, warn: () => {} },
      document: lazyDoc,
      requestAnimationFrame: (cb: (ts: number) => void) => {
        const id = lazyRafSeq++;
        lazyRafs.set(id, cb);
        return id;
      },
      cancelAnimationFrame: (id: number) => {
        lazyRafs.delete(id);
      },
      PerformanceObserver: class {
        public observe(): void {}
        public takeRecords(): Array<{ startTime: number; duration: number }> {
          return [];
        }
        public disconnect(): void {}
      },
      MutationObserver: class {
        private readonly rec: { cb: () => void; disconnected: boolean };
        public constructor(cb: () => void) {
          this.rec = { cb, disconnected: false };
          lazyMutObs.push(this.rec);
        }
        public observe(): void {}
        public disconnect(): void {
          this.rec.disconnected = true;
        }
      },
    };
    lazyWin.window = lazyWin;
    new Function('window', 'document', 'performance', 'console', PASSIVE_PROBE_SCRIPT)(
      lazyWin,
      lazyDoc,
      lazyWin.performance,
      lazyWin.console,
    );
    const lazyPage = {
      pressKey: async (k: string) => {
        lazyClock += 5;
        for (const fn of lazyKeydowns) fn({ code: k });
        if (k === 'KeyC') {
          lazyPending.add('.nc-codex-modal');
          lazyPolls.set('.nc-codex-modal', 0);
        } else if (k === 'KeyH') {
          lazyPending.add('.nc-chronicle-card');
          lazyPolls.set('.nc-chronicle-card', 0);
        } else if (k === 'Escape') {
          lazyOpen.clear();
          lazyPending.clear();
        }
      },
      waitAnimationFrame: async () => {
        lazyWaitRafCount += 1;
        lazyClock += 16.7;
        const cbs = Array.from(lazyRafs.values());
        lazyRafs.clear();
        for (const cb of cbs) cb(lazyClock);
      },
      evaluate: async <T,>(expr: string): Promise<T> => {
        if (expr.includes('__ncSubModalPerf')) {
          return new Function(
            'window',
            'document',
            'performance',
            'PerformanceObserver',
            'MutationObserver',
            'requestAnimationFrame',
            'cancelAnimationFrame',
            `return ${expr}`,
          )(
            lazyWin,
            lazyDoc,
            lazyWin.performance,
            lazyWin.PerformanceObserver,
            lazyWin.MutationObserver,
            lazyWin.requestAnimationFrame,
            lazyWin.cancelAnimationFrame,
          ) as T;
        }
        if (expr.includes('readUiLayoutOverflows')) return [] as unknown as T;
        for (const spec of BASECAMP_SUBMODAL_SPECS) {
          if (expr.includes(JSON.stringify(spec.selector))) {
            if (lazyPending.has(spec.selector) && !lazyOpen.has(spec.selector)) {
              const count = (lazyPolls.get(spec.selector) ?? 0) + 1;
              lazyPolls.set(spec.selector, count);
              if (count >= 2) {
                // Becomes visible lazily AFTER the initial waitAnimationFrame(), while onRaf is still queued!
                lazyClock += 4;
                lazyOpen.add(spec.selector);
                for (const m of lazyMutObs) if (!m.disconnected) m.cb();
              }
            }
            return lazyOpen.has(spec.selector) as unknown as T;
          }
        }
        return undefined as unknown as T;
      },
    } as unknown as CdpPage;
    // [QA-R49-3] Use deterministic fake timers so real wall-clock scheduling stalls never flake poll #2!
    vi.useFakeTimers();
    let lazyRes: Awaited<ReturnType<typeof inspectBaseCampSubModals>>;
    try {
      const lazyPromise = inspectBaseCampSubModals(lazyPage, 'r48-3-lazy-open', { timeoutMs: 250 });
      await vi.advanceTimersByTimeAsync(100);
      lazyRes = await lazyPromise;
    } finally {
      vi.useRealTimers();
    }
    expect(lazyRes.errors).toEqual([]);
    expect(lazyRes.perfMetrics).toHaveLength(2);
    expect(lazyRes.perfMetrics?.every((m) => m.keyAnchored && m.rafMeasured && m.longTasksSupported)).toBe(true);
    expect(lazyRes.perfMetrics?.every((m) => m.firstRafMs > m.openWallMs)).toBe(true);
    // 2 modals × (1 pre-settle + 1 post-key + 1 extra post-open rAF + 1 Escape close) = 8 waitAnimationFrame calls!
    expect(lazyWaitRafCount).toBeGreaterThanOrEqual(8);

    // formatBaseCampSubModalPerfLine MUST disclose [unanchored], [raf-unmeasured], and [LT-unsupported] tags!
    const degradedLine = formatBaseCampSubModalPerfLine([
      {
        checkpoint: 'basecamp-codex',
        selector: '.nc-codex-modal',
        openWallMs: 22.1,
        firstRafMs: 22.5,
        keyAnchored: false,
        rafMeasured: false,
        longTasksSupported: false,
        longTasksCount: 0,
        longTasksMaxMs: 0,
      },
    ]);
    expect(degradedLine).toContain('[unanchored]');
    expect(degradedLine).toContain('[raf-unmeasured]');
    expect(degradedLine).toContain('[LT-unsupported]');

    // [QA-R47-4] Multi-foe Boss fight starting on short add tab cycles via ArrowRight to find overflowing Boss tab,
    //            AND broken post-PageUp cue restoration (stuck --reached / missing --overflow above bottom) fails closed!
    const mkMultiBossScrollPage = (opts?: { readonly brokenPageUpCueRestore?: boolean }) => {
      const keys: string[] = [];
      const tabHeights = [240, 420]; // tab 0 = short add (240px), tab 1 = overflowing Boss (420px)
      const ch = 240;
      let activeTab = 0;
      const pendingRafs: Array<() => void> = [];
      const bodyEl = { tag: 'BODY', blur: () => {} };

      class TabScrollEl {
        public hidden = false;
        public scrollHeight = 240;
        public clientHeight = 240;
        public scrollTop = 0;
        public parent: TabScrollEl | null = null;
        public readonly children: TabScrollEl[] = [];
        public readonly classes = new Set<string>();
        public readonly classList = {
          contains: (c: string) => this.classes.has(c),
          add: (c: string) => this.classes.add(c),
          remove: (c: string) => this.classes.delete(c),
        };
        public constructor(cls: readonly string[]) {
          for (const c of cls) this.classes.add(c);
        }
        public append(child: TabScrollEl): TabScrollEl {
          child.parent = this;
          this.children.push(child);
          return child;
        }
        public closest(s: string): TabScrollEl | null {
          if (s !== '[hidden]') return null;
          let cur: TabScrollEl | null = this;
          while (cur) {
            if (cur.hidden) return cur;
            cur = cur.parent;
          }
          return null;
        }
        public blur(): void {}
        public matches(p: string): boolean {
          const req = p.replace(/\[[^\]]*\]/g, '').split('.').filter(Boolean);
          return req.length > 0 && req.every((c) => this.classes.has(c));
        }
        public querySelectorAll(sel: string): TabScrollEl[] {
          const parts = sel.trim().split(/\s+/);
          const out: TabScrollEl[] = [];
          const walk = (n: TabScrollEl, d: number): void => {
            for (const chNode of n.children) {
              if (chNode.matches(parts[d]!)) {
                if (d === parts.length - 1) out.push(chNode);
                else walk(chNode, d + 1);
              }
              walk(chNode, d);
            }
          };
          walk(this, 0);
          return out;
        }
        public querySelector(sel: string): TabScrollEl | null {
          return this.querySelectorAll(sel)[0] ?? null;
        }
      }

      const root = new TabScrollEl(['root']);
      const targetPop = root.append(new TabScrollEl(['nc-target-popover']));
      targetPop.hidden = true;
      const tabsWrap = targetPop.append(new TabScrollEl(['nc-target-pop-tabs']));
      tabsWrap.append(new TabScrollEl(['nc-target-pop-tab', 'nc-target-pop-tab--active']));
      tabsWrap.append(new TabScrollEl(['nc-target-pop-tab']));
      const cue = targetPop.append(new TabScrollEl(['nc-target-pop-scroll-cue']));
      cue.hidden = true;

      const syncCue = (fromPageUp = false) => {
        targetPop.scrollHeight = tabHeights[activeTab]!;
        targetPop.clientHeight = ch;
        const isScrollable = targetPop.scrollHeight - targetPop.clientHeight > 6;
        const hasMoreBelow = isScrollable && targetPop.scrollHeight - targetPop.scrollTop - targetPop.clientHeight > 6;
        cue.hidden = !isScrollable;
        if (fromPageUp && opts?.brokenPageUpCueRestore) {
          // Regression: scrollTop moved back above bottom, but --reached stays stuck & --overflow never restored!
          cue.classList.add('nc-target-pop-scroll-cue--reached');
          targetPop.classList.remove('nc-target-popover--overflow');
        } else {
          cue.classList[isScrollable && !hasMoreBelow ? 'add' : 'remove']('nc-target-pop-scroll-cue--reached');
          targetPop.classList[hasMoreBelow ? 'add' : 'remove']('nc-target-popover--overflow');
        }
      };

      const doc = {
        body: bodyEl,
        activeElement: bodyEl,
        querySelector: (sel: string) => root.querySelector(sel),
        querySelectorAll: (sel: string) => root.querySelectorAll(sel),
      };
      const win = { __ncPlaytestProbe: { readUiLayoutOverflows: () => [] } };
      const lineStep = Math.max(36, Math.round(ch * 0.45));
      const pageStep = Math.max(56, Math.round(ch * 0.85));
      const page = {
        pressKey: async (k: string) => {
          keys.push(k);
          if (k === 'KeyT') {
            targetPop.hidden = false;
            activeTab = 0;
            targetPop.scrollTop = 0;
            pendingRafs.push(() => syncCue(false));
          } else if (k === 'ArrowRight' && !targetPop.hidden) {
            activeTab = (activeTab + 1) % tabHeights.length;
            targetPop.scrollTop = 0;
            pendingRafs.push(() => syncCue(false));
          } else if (k === 'ArrowDown' && !targetPop.hidden) {
            const maxS = Math.max(0, tabHeights[activeTab]! - ch);
            targetPop.scrollTop = Math.min(maxS, targetPop.scrollTop + lineStep);
            pendingRafs.push(() => syncCue(false));
          } else if (k === 'PageDown' && !targetPop.hidden) {
            const maxS = Math.max(0, tabHeights[activeTab]! - ch);
            targetPop.scrollTop = Math.min(maxS, targetPop.scrollTop + pageStep);
            pendingRafs.push(() => syncCue(false));
          } else if (k === 'PageUp' && !targetPop.hidden) {
            targetPop.scrollTop = Math.max(0, targetPop.scrollTop - pageStep);
            pendingRafs.push(() => syncCue(true));
          } else if (k === 'Escape') {
            targetPop.hidden = true;
          }
        },
        waitAnimationFrame: async () => {
          const jobs = pendingRafs.splice(0, pendingRafs.length);
          for (const fn of jobs) fn();
        },
        evaluate: async <T,>(expr: string): Promise<T> =>
          new Function('window', 'document', 'HTMLElement', `return ${expr}`)(win, doc, TabScrollEl) as T,
      } as unknown as CdpPage;
      return { page, keys };
    };

    const addLockedBoss = mkMultiBossScrollPage();
    const addLockedRes = await inspectDeepLiveBattlePopovers(
      addLockedBoss.page,
      new Set(['target-overflow-keyboard-scroll']),
      { battleTurn: 1, livingEnemies: 2, isBoss: true },
    );
    expect(addLockedRes.errors).toEqual([]);
    expect(addLockedRes.failedCheckpoints).toEqual([]);
    expect(addLockedRes.completedCheckpoints).toEqual(['target-overflow-keyboard-scroll']);
    expect(addLockedBoss.keys).toContain('ArrowRight');
    expect(addLockedBoss.keys).toContain('PageDown');
    expect(addLockedBoss.keys).toContain('PageUp');

    const brokenRestore = mkMultiBossScrollPage({ brokenPageUpCueRestore: true });
    const brokenRestoreRes = await inspectDeepLiveBattlePopovers(
      brokenRestore.page,
      new Set(['target-overflow-keyboard-scroll']),
      { battleTurn: 1, livingEnemies: 2, isBoss: true },
    );
    expect(brokenRestoreRes.failedCheckpoints).toEqual(['target-overflow-keyboard-scroll']);
    expect(brokenRestoreRes.errors.some((e) => e.includes('PageUp above bottom did not restore overflow cue state'))).toBe(true);

    // [QA-R47-5] docs/PLAYTEST.md accurate attribution, -dirty SHA disclosure, 4F slow-frame history,
    //            and clean 08015505 (14d11b3d) closure of [QA-Perf-F5BossGameover-60ms] + R69 visual signoff!
    const r42PlaytestMd = fs.readFileSync(path.resolve(REPO_ROOT, 'docs/PLAYTEST.md'), 'utf8');
    expect(r42PlaytestMd).toContain('08015505');
    expect(r42PlaytestMd).toContain('14d11b3d');
    expect(r42PlaytestMd).toContain('1c833b38-dirty');
    expect(r42PlaytestMd).toContain('001d8b91-dirty');
    expect(r42PlaytestMd).toContain('7b55b556-dirty');
    expect(r42PlaytestMd).toContain('step=409');
    expect(r42PlaytestMd).toContain('✅ **`[QA-Perf-F5BossGameover-60ms][P2]`**');
    expect(r42PlaytestMd).not.toContain('已另立现行跟踪单 **`[QA-Perf-F5BossGameover-60ms][P2]`** 推进根治（见上表）');
    expect(r42PlaytestMd).not.toContain('`@mon-core b406612e` 结算拆帧');
    expect(r42PlaytestMd).not.toContain('已由 `@mon-ui 4c43ab8c`（`R69-B8J R3` 7–8 共鸣超紧单行压缩）与 `6bd15567`（`R69-B8K` 教练条上抬保护）联合闭环；`1c833b38`');
  });

  it('34. Commit R43 (R49 4-Axis Audit Closure QA-R49-1..4 + [R134-1] R69-B8M [B] Pact Keyboard Toggle 13/13)', async () => {
    // [QA-R49-1] collectProbeTelemetrySegment MUST NOT launder CDP JSON-serialized NaN (`null`) resumeTimeoutCount -> 0!
    const cdpJsonPayload = JSON.parse(
      JSON.stringify({
        errors: [],
        framePacing: {
          totalFrames: 3,
          medianMs: 16.7,
          effectiveHz: 60,
          maxFrameMs: 16.7,
          p95Ms: 16.7,
          p99Ms: 16.7,
          over20ms: 0,
          over33ms: 0,
          over50ms: 0,
          droppedFramesVsMedian: 0,
          maxExcessOverMedianMs: 0,
          bootFrames: 0,
          bootMaxFrameMs: 0,
        },
        longTasks: {
          supported: true,
          bootCount: 0,
          bootMaxMs: 0,
          gameplayCount: 0,
          gameplayMaxMs: 0,
          gameplayTotalMs: 0,
          totalCount: 0,
          maxDurationMs: 0,
        },
        battleEntries: [],
        resumeTimeoutCount: Number.NaN, // JSON.stringify -> null!
        rawFrames: { gameplayFrameDeltas: [16.7, 16.7, 16.7], bootFrameDeltas: [] },
      }),
    ) as unknown;
    expect((cdpJsonPayload as { resumeTimeoutCount: unknown }).resumeTimeoutCount).toBeNull();
    const fakeCdpPage = {
      evaluate: async <T,>() => cdpJsonPayload as T,
      getCdpErrors: () => [],
      getCdpWarnings: () => [],
    } as unknown as CdpPage;
    const collectedSeg = await collectProbeTelemetrySegment(fakeCdpPage);
    expect(Number.isNaN(collectedSeg.resumeTimeoutCount)).toBe(true);
    const aggFromCdpNull = aggregateProbeTelemetry([collectedSeg]);
    expect(Number.isNaN(aggFromCdpNull.resumeTimeoutCount)).toBe(true);
    expect(
      validateRunPerfBudget(
        {
          runLabel: 'qa-r49-1-cdp-null-rtc',
          framePacing: aggFromCdpNull.framePacing,
          longTasks: aggFromCdpNull.longTasks,
          resumeTimeoutCount: aggFromCdpNull.resumeTimeoutCount,
        },
        undefined,
        { requireCanonical60Hz: true },
      ).length,
    ).toBeGreaterThan(0);

    // Legacy undefined resumeTimeoutCount still defaults cleanly to 0
    const legacyPayload = {
      ...(cdpJsonPayload as Record<string, unknown>),
    };
    delete legacyPayload.resumeTimeoutCount;
    const legacySeg = await collectProbeTelemetrySegment({
      evaluate: async <T,>() => legacyPayload as T,
      getCdpErrors: () => [],
      getCdpWarnings: () => [],
    } as unknown as CdpPage);
    expect(legacySeg.resumeTimeoutCount).toBe(0);

    // [QA-R49-2] inspectBaseCampSubModals MUST fail closed when PerformanceObserver emits corrupted LongTasks
    //            (NaN startTime, Infinity duration, or negative duration) — even after CDP JSON serialization!
    for (const [tag, badEntry] of [
      ['nan-start', { startTime: Number.NaN, duration: 60 }],
      ['inf-dur', { startTime: 8010, duration: Number.POSITIVE_INFINITY }],
      ['neg-dur', { startTime: 8010, duration: -12 }],
    ] as const) {
      const cOpen = new Set<string>();
      const cKeydowns: Array<(e: { code?: string }) => void> = [];
      const cRafs = new Map<number, (ts: number) => void>();
      let cClock = 8000;
      let cRafSeq = 1;
      const cDoc = {
        documentElement: {},
        body: {},
        querySelector: (sel: string) => (cOpen.has(sel) ? { hidden: false, closest: () => null } : null),
        querySelectorAll: () => [],
      };
      const cWin: Record<string, unknown> = {
        addEventListener: (ev: string, fn: (e: { code?: string }) => void) => {
          if (ev === 'keydown') cKeydowns.push(fn);
        },
        performance: { now: () => cClock },
        console: { error: () => {}, warn: () => {} },
        document: cDoc,
        requestAnimationFrame: (cb: (ts: number) => void) => {
          const id = cRafSeq++;
          cRafs.set(id, cb);
          return id;
        },
        cancelAnimationFrame: (id: number) => {
          cRafs.delete(id);
        },
        PerformanceObserver: class {
          public observe(): void {}
          public takeRecords(): Array<{ startTime: number; duration: number }> {
            return [badEntry];
          }
          public disconnect(): void {}
        },
      };
      cWin.window = cWin;
      new Function('window', 'document', 'performance', 'console', PASSIVE_PROBE_SCRIPT)(
        cWin,
        cDoc,
        cWin.performance,
        cWin.console,
      );
      const cPage = {
        pressKey: async (k: string) => {
          cClock += 5;
          for (const fn of cKeydowns) fn({ code: k });
          if (k === 'KeyC') cOpen.add('.nc-codex-modal');
          else if (k === 'KeyH') cOpen.add('.nc-chronicle-card');
          else if (k === 'Escape') cOpen.clear();
        },
        waitAnimationFrame: async () => {
          cClock += 16.7;
          const cbs = Array.from(cRafs.values());
          cRafs.clear();
          for (const cb of cbs) cb(cClock);
        },
        evaluate: async <T,>(expr: string): Promise<T> => {
          if (expr.includes('__ncSubModalPerf')) {
            const rawVal = new Function(
              'window',
              'document',
              'performance',
              'PerformanceObserver',
              'requestAnimationFrame',
              'cancelAnimationFrame',
              `return ${expr}`,
            )(
              cWin,
              cDoc,
              cWin.performance,
              cWin.PerformanceObserver,
              cWin.requestAnimationFrame,
              cWin.cancelAnimationFrame,
            );
            // Simulate CDP Runtime.evaluate returnByValue JSON serialization (NaN -> null)!
            return (rawVal === undefined ? undefined : JSON.parse(JSON.stringify(rawVal))) as T;
          }
          if (expr.includes('readUiLayoutOverflows')) return [] as unknown as T;
          for (const spec of BASECAMP_SUBMODAL_SPECS) {
            if (expr.includes(JSON.stringify(spec.selector))) {
              return cOpen.has(spec.selector) as unknown as T;
            }
          }
          return undefined as unknown as T;
        },
      } as unknown as CdpPage;
      const cRes = await inspectBaseCampSubModals(cPage, `r49-2-${tag}`, { timeoutMs: 200 });
      expect(
        cRes.errors.some((e) => e.includes('basecamp-codex') && e.includes('invalid or missing subModalPerf')),
        `expected corrupt LongTask (${tag}) to fail closed on codex`,
      ).toBe(true);
      expect(
        cRes.errors.some((e) => e.includes('basecamp-chronicle') && e.includes('invalid or missing subModalPerf')),
        `expected corrupt LongTask (${tag}) to fail closed on chronicle`,
      ).toBe(true);
    }

    // [R134-1] R69-B8M [B] pact popover pure-keyboard toggle deep checkpoint (13/13 live battle popovers)
    expect(LIVE_BATTLE_POPOVER_DEEP_CHECKPOINTS).toContain('pact-keyboard-toggle');
    const mkPactKeyBPage = (opts?: {
      readonly hideBindingBar?: boolean;
      readonly hideBonusChip?: boolean;
      readonly brokenKeyBOpen?: boolean;
      readonly brokenAriaExpanded?: boolean;
      readonly brokenKeyBClose?: boolean;
      readonly stuckEscape?: boolean;
    }) => {
      const keys: string[] = [];
      let badgeClicked = false;
      const bodyEl = { tag: 'BODY', blur: () => {} };
      class PactEl {
        public hidden = false;
        public parent: PactEl | null = null;
        public readonly children: PactEl[] = [];
        public readonly classes = new Set<string>();
        public readonly attrs = new Map<string, string>();
        public onClick?: () => void;
        public constructor(cls: readonly string[], attrs?: Readonly<Record<string, string>>) {
          for (const c of cls) this.classes.add(c);
          if (attrs) for (const [k, v] of Object.entries(attrs)) this.attrs.set(k, v);
        }
        public append(ch: PactEl): PactEl {
          ch.parent = this;
          this.children.push(ch);
          return ch;
        }
        public getAttribute(k: string): string | null {
          return this.attrs.get(k) ?? null;
        }
        public setAttribute(k: string, v: string): void {
          this.attrs.set(k, v);
        }
        public closest(s: string): PactEl | null {
          if (s !== '[hidden]') return null;
          let cur: PactEl | null = this;
          while (cur) {
            if (cur.hidden) return cur;
            cur = cur.parent;
          }
          return null;
        }
        public click(): void {
          this.onClick?.();
        }
        public blur(): void {}
        public matches(p: string): boolean {
          for (const m of p.matchAll(/\[([^=\]]+)="([^"]*)"\]/g)) {
            if (this.attrs.get(m[1]!) !== m[2]!) return false;
          }
          const req = p.replace(/\[[^\]]*\]/g, '').split('.').filter(Boolean);
          return req.length > 0 && req.every((c) => this.classes.has(c));
        }
        public querySelectorAll(sel: string): PactEl[] {
          const parts = sel.trim().split(/\s+/);
          const out: PactEl[] = [];
          const walk = (n: PactEl, d: number): void => {
            for (const ch of n.children) {
              if (ch.matches(parts[d]!)) {
                if (d === parts.length - 1) out.push(ch);
                else walk(ch, d + 1);
              }
              walk(ch, d);
            }
          };
          walk(this, 0);
          return out;
        }
        public querySelector(sel: string): PactEl | null {
          return this.querySelectorAll(sel)[0] ?? null;
        }
      }
      const root = new PactEl(['root']);
      const bindingBar = root.append(new PactEl(['nc-binding-bar']));
      bindingBar.hidden = opts?.hideBindingBar === true;
      const bindingFactors = bindingBar.append(new PactEl(['nc-binding-factors']));
      // [QA-R50-2/3] Mirror src/ui/hud.ts:5689-5740: visible non-interactive factorBaseChip/factorWeakChip
      // precede factorBonusChip in DOM order without aria-expanded!
      bindingFactors.append(new PactEl(['nc-factor-chip', 'nc-num']));
      bindingFactors.append(new PactEl(['nc-factor-chip', 'nc-factor-chip--pos', 'nc-num']));
      const bonusChip = bindingFactors.append(
        new PactEl(['nc-factor-chip', 'nc-num'], {
          role: 'button',
          'aria-controls': 'nc-pact-popover',
          'aria-expanded': 'false',
        }),
      );
      bonusChip.hidden = opts?.hideBonusChip === true;
      const pactPop = root.append(new PactEl(['nc-pact-popover']));
      pactPop.hidden = true;
      const badge = root.append(new PactEl(['nc-relic-downside-badge']));
      badge.onClick = () => {
        badgeClicked = true;
      };
      const syncExpanded = () => {
        if (!bonusChip.hidden) {
          bonusChip.setAttribute('aria-expanded', !pactPop.hidden && !opts?.brokenAriaExpanded ? 'true' : 'false');
        }
      };
      const doc = {
        body: bodyEl,
        activeElement: bodyEl,
        querySelector: (sel: string) => root.querySelector(sel),
        querySelectorAll: (sel: string) => root.querySelectorAll(sel),
      };
      const win = { __ncPlaytestProbe: { readUiLayoutOverflows: () => [] } };
      const page = {
        pressKey: async (k: string) => {
          keys.push(k);
          if (k === 'KeyB' && !bindingBar.hidden) {
            if (pactPop.hidden) {
              if (!opts?.brokenKeyBOpen) pactPop.hidden = false;
            } else if (!opts?.brokenKeyBClose) {
              pactPop.hidden = true;
            }
            syncExpanded();
          } else if (k === 'Escape') {
            if (!opts?.stuckEscape) pactPop.hidden = true;
            syncExpanded();
          }
        },
        waitAnimationFrame: async () => {},
        evaluate: async <T,>(expr: string): Promise<T> =>
          new Function('window', 'document', 'HTMLElement', `return ${expr}`)(win, doc, PactEl) as T,
      } as unknown as CdpPage;
      return { page, keys, wasBadgeClicked: () => badgeClicked };
    };

    const pactOk = mkPactKeyBPage();
    const pactOkRes = await inspectDeepLiveBattlePopovers(
      pactOk.page,
      new Set(['pact-keyboard-toggle']),
      { battleTurn: 1, livingEnemies: 1 },
    );
    expect(pactOkRes.errors).toEqual([]);
    expect(pactOkRes.failedCheckpoints).toEqual([]);
    expect(pactOkRes.completedCheckpoints).toEqual(['pact-keyboard-toggle']);
    expect(pactOkRes.samplesByCheckpoint.map((s) => s.checkpoint)).toEqual(['battle-popover:.nc-pact-popover:keyb']);
    expect(pactOk.keys).toEqual(['KeyB', 'KeyB', 'KeyB', 'Escape', 'Escape']);

    // [QA-R50-1/3] Eligibility scheduling MUST include 'pact-keyboard-toggle' on Turn 1 (1 enemy, non-boss, 0 relics)
    const eligibleT1 = resolveEligibleDeepBattlePopoverCheckpoints(
      new Set(LIVE_BATTLE_POPOVER_DEEP_CHECKPOINTS),
      { battleTurn: 1, livingEnemies: 1, allowRelicLedgerCheck: false, isBoss: false },
    );
    expect([...eligibleT1]).toEqual(['pact-keyboard-toggle']);

    // [QA-R50-2/3] 0-modifier battle (visible factorBaseChip + hidden factorBonusChip) MUST pass cleanly!
    const pactZeroMod = mkPactKeyBPage({ hideBonusChip: true });
    const pactZeroModRes = await inspectDeepLiveBattlePopovers(
      pactZeroMod.page,
      new Set(['pact-keyboard-toggle']),
      { battleTurn: 1, livingEnemies: 1 },
    );
    expect(pactZeroModRes.errors).toEqual([]);
    expect(pactZeroModRes.failedCheckpoints).toEqual([]);
    expect(pactZeroModRes.completedCheckpoints).toEqual(['pact-keyboard-toggle']);

    // Fail-closed modes: broken KeyB open, aria-expanded drift, broken KeyB toggle-close, stuck Escape no-cascade
    const pactNoOpen = await inspectDeepLiveBattlePopovers(
      mkPactKeyBPage({ brokenKeyBOpen: true }).page,
      new Set(['pact-keyboard-toggle']),
      { battleTurn: 1, livingEnemies: 1 },
    );
    expect(pactNoOpen.failedCheckpoints).toEqual(['pact-keyboard-toggle']);
    expect(pactNoOpen.errors.some((e) => e.includes('KeyB failed to open'))).toBe(true);

    const pactAriaDrift = await inspectDeepLiveBattlePopovers(
      mkPactKeyBPage({ brokenAriaExpanded: true }).page,
      new Set(['pact-keyboard-toggle']),
      { battleTurn: 1, livingEnemies: 1 },
    );
    expect(pactAriaDrift.failedCheckpoints).toEqual(['pact-keyboard-toggle']);
    expect(pactAriaDrift.errors.some((e) => e.includes('aria-expanded'))).toBe(true);

    const pactNoClose = await inspectDeepLiveBattlePopovers(
      mkPactKeyBPage({ brokenKeyBClose: true }).page,
      new Set(['pact-keyboard-toggle']),
      { battleTurn: 1, livingEnemies: 1 },
    );
    expect(pactNoClose.failedCheckpoints).toEqual(['pact-keyboard-toggle']);
    expect(pactNoClose.errors.some((e) => e.includes('second KeyB did not toggle'))).toBe(true);

    const pactStuckEsc = mkPactKeyBPage({ stuckEscape: true });
    const pactStuckRes = await inspectDeepLiveBattlePopovers(
      pactStuckEsc.page,
      new Set(['pact-keyboard-toggle', 'relic-downside-ledger']),
      { battleTurn: 1, livingEnemies: 1, hasActiveDownsideRelic: true },
    );
    expect(pactStuckRes.errors.some((e) => e.includes('Escape failed to close pact popover'))).toBe(true);
    expect(pactStuckEsc.wasBadgeClicked()).toBe(false);

    // [QA-R49-4] docs/PLAYTEST.md accuracy & full Batch 10E/10F/10G/10H/10I (r70-r72) disclosure
    const r43PlaytestMd = fs.readFileSync(path.resolve(REPO_ROOT, 'docs/PLAYTEST.md'), 'utf8');
    expect(r43PlaytestMd).not.toContain('subModalPerf 双窗刷新全项目纪录');
    expect(r43PlaytestMd).toContain('41e77927');
    expect(r43PlaytestMd).toContain('001d8b91');
    expect(r43PlaytestMd).toContain('adbdf0cc');
    expect(r43PlaytestMd).toContain('43039704');
    expect(r43PlaytestMd).toContain('332e1580');
  });

  it('35. Commit R44 ([R135-Play-1] pact_popover_overflow_uncued informational probe & [WORLD-LIVE-27.1] pre-modal vault-approach capture)', () => {
    // (1) [R135-Play-1] Real PASSIVE_PROBE_SCRIPT.readUiLayoutOverflows() detects uncued .nc-pact-popover vertical overflow (>6px)
    const runPactOverflowProbe = (cfg: {
      readonly scrollH: number;
      readonly clientH: number;
      readonly scrollT?: number;
      readonly hasOverflowClass?: boolean;
      readonly cueVisible?: boolean;
      readonly cueDisplay?: string;
      readonly cueVisibility?: string;
      readonly cueOpacity?: string;
      readonly cueTop?: number;
      readonly cueBottom?: number;
      readonly popDisplay?: string;
      readonly popVisibility?: string;
      readonly popOpacity?: string;
    }): readonly UiLayoutOverflowSample[] => {
      const cueTop = cfg.cueTop ?? 610;
      const cueBottom = cfg.cueBottom ?? cueTop + 16;
      const cueEl = cfg.cueVisible
        ? {
            hidden: false,
            textContent: '↓ 下滑',
            closest: () => null,
            getBoundingClientRect: () => ({
              left: 860,
              right: 920,
              top: cueTop,
              bottom: cueBottom,
              width: 60,
              height: Math.max(0, cueBottom - cueTop),
            }),
          }
        : null;
      const pactPopEl = {
        hidden: false,
        scrollHeight: cfg.scrollH,
        clientHeight: cfg.clientH,
        scrollTop: cfg.scrollT ?? 0,
        scrollWidth: 420,
        clientWidth: 420,
        textContent: '结契明细 ◇ 满编按 [Shift+P]',
        classList: {
          contains: (c: string) => c === 'nc-pact-popover--overflow' && cfg.hasOverflowClass === true,
        },
        closest: () => null,
        querySelector: (s: string) =>
          s === '.nc-pact-pop-scroll-cue' || s === '[class*="scroll-cue"]' ? cueEl : null,
        getBoundingClientRect: () => ({ left: 500, right: 920, top: 500, bottom: 630, width: 420, height: 130 }),
      };
      const doc = {
        documentElement: { clientWidth: 1280, clientHeight: 720 },
        querySelector: (sel: string) => (sel === '.nc-pact-popover' ? pactPopEl : null),
        querySelectorAll: () => [],
      };
      const win: Record<string, unknown> = {
        innerWidth: 1280,
        innerHeight: 720,
        addEventListener: () => {},
        requestAnimationFrame: () => 1,
        performance: { now: () => 1000 },
        console: { error: () => {}, warn: () => {} },
        document: doc,
        getComputedStyle: (el: unknown) => {
          if (el === cueEl) {
            return {
              display: cfg.cueDisplay ?? 'flex',
              visibility: cfg.cueVisibility ?? 'visible',
              opacity: cfg.cueOpacity ?? '1',
            };
          }
          if (el === pactPopEl) {
            return {
              display: cfg.popDisplay ?? 'block',
              visibility: cfg.popVisibility ?? 'visible',
              opacity: cfg.popOpacity ?? '1',
              overflowX: 'visible',
              overflowY: 'auto',
            };
          }
          return { display: 'block', visibility: 'visible', opacity: '1', overflowX: 'visible', overflowY: 'auto' };
        },
      };
      win.window = win;
      new Function('window', 'document', 'performance', 'console', PASSIVE_PROBE_SCRIPT)(
        win,
        doc,
        win.performance,
        win.console,
      );
      return (win.__ncPlaytestProbe as { readUiLayoutOverflows: () => UiLayoutOverflowSample[] }).readUiLayoutOverflows();
    };

    const uncuedOverflow = runPactOverflowProbe({ scrollH: 147, clientH: 130 });
    expect(uncuedOverflow.some((s) => s.kind === 'pact_popover_overflow_uncued')).toBe(true);
    // Promoted to hard violation in Commit R46 after R69-B8O (ac07d0f6) closed [R135-Play-1]
    expect(
      collectHardUiLayoutFailures(
        'r44-pact-uncued',
        uncuedOverflow.map((s) => ({
          kind: s.kind,
          selector: s.selector,
          axis: s.axis,
          maxScrollPx: s.scrollPx,
          minClientPx: s.clientPx,
          count: 1,
          firstCheckpoint: 'battle-popover:.nc-pact-popover:keyb',
          sampleText: s.sampleText,
        })),
      ).length,
    ).toBeGreaterThan(0);
    // Visible in-bounds cue clears overflow even without speculative container class (QA-R51-1b)
    expect(runPactOverflowProbe({ scrollH: 147, clientH: 130, hasOverflowClass: true, cueVisible: true })).toEqual([]);
    expect(runPactOverflowProbe({ scrollH: 147, clientH: 130, hasOverflowClass: false, cueVisible: true })).toEqual([]);
    // CSS-hidden or below-fold cues must NOT silence uncued overflow (QA-R51-1a)
    expect(
      runPactOverflowProbe({ scrollH: 147, clientH: 130, cueVisible: true, cueVisibility: 'hidden' }).some(
        (s) => s.kind === 'pact_popover_overflow_uncued',
      ),
    ).toBe(true);
    expect(
      runPactOverflowProbe({ scrollH: 147, clientH: 130, cueVisible: true, cueOpacity: '0' }).some(
        (s) => s.kind === 'pact_popover_overflow_uncued',
      ),
    ).toBe(true);
    expect(
      runPactOverflowProbe({ scrollH: 147, clientH: 130, cueVisible: true, cueDisplay: 'none' }).some(
        (s) => s.kind === 'pact_popover_overflow_uncued',
      ),
    ).toBe(true);
    expect(
      runPactOverflowProbe({ scrollH: 147, clientH: 130, cueVisible: true, cueTop: 632, cueBottom: 648 }).some(
        (s) => s.kind === 'pact_popover_overflow_uncued',
      ),
    ).toBe(true);
    // CSS-hidden popover itself must not emit spurious overflow warnings (QA-R51-1a)
    expect(runPactOverflowProbe({ scrollH: 147, clientH: 130, popDisplay: 'none' })).toEqual([]);
    expect(runPactOverflowProbe({ scrollH: 147, clientH: 130, popVisibility: 'hidden' })).toEqual([]);
    expect(runPactOverflowProbe({ scrollH: 147, clientH: 130, popOpacity: '0' })).toEqual([]);
    // Tolerance <=2px (R69-B8R [R139-Play-2] / [QA-R57-2]) and scrolled-to-bottom stay clean
    expect(runPactOverflowProbe({ scrollH: 132, clientH: 130 })).toEqual([]);
    expect(runPactOverflowProbe({ scrollH: 147, clientH: 130, scrollT: 17 })).toEqual([]);
    expect(isHardUiLayoutViolationKind('pact_popover_overflow_uncued')).toBe(true);

    // (2) [WORLD-LIVE-27.1] shouldCaptureVaultApproachShot pure predicate: captures strictly when
    //     non-modalized, vaultMode=true, and approaching (Chebyshev dist 1..2) an unopened visible vault.
    const baseVaultRun = createShadowRun(77, 5);
    const vw = baseVaultRun.dungeon.width;
    const vh = baseVaultRun.dungeon.height;
    const clearDom = {
      shrineOpen: false,
      sanctuaryOpen: false,
      vaultOpen: false,
      altarOpen: false,
      eliteTrialOpen: false,
      pactReplaceOpen: false,
      baseCampOpen: false,
      settlementOpen: false,
    };
    const px = Math.min(vw - 2, Math.max(1, baseVaultRun.dungeon.playerPos.x));
    const py = Math.min(vh - 2, Math.max(1, baseVaultRun.dungeon.playerPos.y));
    const adjVaultPos = { x: px + 1, y: py };
    const visWithVault = new Array<boolean>(vw * vh).fill(false);
    visWithVault[adjVaultPos.y * vw + adjVaultPos.x] = true;
    const mkVaultApproachState = (overrides?: Partial<RunState> & {
      readonly vaultPos?: { readonly x: number; readonly y: number };
      readonly vaultOpened?: boolean;
      readonly vaultVisible?: boolean;
      readonly truncatedVisible?: boolean;
    }): RunState => {
      const vp = overrides?.vaultPos ?? adjVaultPos;
      const vis = overrides?.truncatedVisible ? [] : [...visWithVault];
      if (!overrides?.truncatedVisible) {
        if (overrides?.vaultVisible === false) {
          vis[vp.y * vw + vp.x] = false;
        } else if (vp.y >= 0 && vp.y < vh && vp.x >= 0 && vp.x < vw) {
          vis[vp.y * vw + vp.x] = true;
        }
      }
      return {
        ...baseVaultRun,
        phase: 'explore',
        vaultMode: true,
        pendingVaultId: undefined,
        pendingAltarId: undefined,
        pendingShrineOffer: undefined,
        pendingSanctuaryId: undefined,
        pendingEliteTrialId: undefined,
        pendingBattleReward: undefined,
        ...overrides,
        dungeon: {
          ...baseVaultRun.dungeon,
          playerPos: { x: px, y: py },
          visible: vis,
          vaults: [
            {
              id: 'r44_vault_1',
              pos: vp,
              opened: overrides?.vaultOpened === true,
              alertRadius: 4,
            },
          ],
        },
      };
    };
    // Positive: Chebyshev distance 1 & true Chebyshev distance 2 (QA-R51-2), visible, unopened, no open modal
    const vx2 = px + 2 < vw ? px + 2 : px - 2;
    expect(Math.max(Math.abs(vx2 - px), 0)).toBe(2);
    expect(shouldCaptureVaultApproachShot(mkVaultApproachState(), clearDom)).toBe(true);
    expect(shouldCaptureVaultApproachShot(mkVaultApproachState({ vaultPos: { x: vx2, y: py } }), clearDom)).toBe(true);
    expect(shouldCaptureVaultApproachShot(mkVaultApproachState({ vaultPos: { x: vx2, y: py + 1 } }), clearDom)).toBe(
      true,
    );
    // Negatives: all 8 DomSnapshot modal/backdrop flags (QA-R51-4), pendingVaultId, vaultMode off, opened, dist=0, dist>=3, hidden/truncated visible, battle phase
    const domBaseCamp = { ...clearDom, baseCampOpen: true };
    const domSettlement = { ...clearDom, settlementOpen: true };
    expect(shouldCaptureVaultApproachShot(mkVaultApproachState(), { ...clearDom, vaultOpen: true })).toBe(false);
    expect(shouldCaptureVaultApproachShot(mkVaultApproachState(), { ...clearDom, shrineOpen: true })).toBe(false);
    expect(shouldCaptureVaultApproachShot(mkVaultApproachState(), domBaseCamp)).toBe(false);
    expect(shouldCaptureVaultApproachShot(mkVaultApproachState(), domSettlement)).toBe(false);
    expect(shouldCaptureVaultApproachShot(mkVaultApproachState(), null)).toBe(false);
    expect(shouldCaptureVaultApproachShot(mkVaultApproachState(), undefined)).toBe(false);
    expect(shouldCaptureVaultApproachShot(mkVaultApproachState({ pendingVaultId: 'r44_vault_1' }), clearDom)).toBe(false);
    expect(shouldCaptureVaultApproachShot(mkVaultApproachState({ vaultMode: false }), clearDom)).toBe(false);
    expect(shouldCaptureVaultApproachShot(mkVaultApproachState({ vaultOpened: true }), clearDom)).toBe(false);
    expect(shouldCaptureVaultApproachShot(mkVaultApproachState({ vaultPos: { x: px, y: py } }), clearDom)).toBe(false);
    expect(
      shouldCaptureVaultApproachShot(
        mkVaultApproachState({ vaultPos: { x: px + 3 < vw ? px + 3 : 0, y: py } }),
        clearDom,
      ),
    ).toBe(false);
    expect(shouldCaptureVaultApproachShot(mkVaultApproachState({ vaultVisible: false }), clearDom)).toBe(false);
    expect(shouldCaptureVaultApproachShot(mkVaultApproachState({ truncatedVisible: true }), clearDom)).toBe(false);
    expect(shouldCaptureVaultApproachShot(mkVaultApproachState({ phase: 'battle' }), clearDom)).toBe(false);

    // (3) docs/PLAYTEST.md includes durable Batch 10J/10K (9769d193 / 80fd655d), pact_popover_overflow_uncued, and R72+R74 visual signoffs
    const r44PlaytestMd = fs.readFileSync(path.resolve(REPO_ROOT, 'docs/PLAYTEST.md'), 'utf8');
    expect(r44PlaytestMd).toContain('pact_popover_overflow_uncued');
    expect(r44PlaytestMd).toContain('9769d193');
    expect(r44PlaytestMd).toContain('80fd655d');
    expect(r44PlaytestMd).toContain('R72');
    expect(r44PlaytestMd).toContain('R74');
  });

  it('36. Commit R45 ([R134-Play-1] whisper_bar_modal_bleed hard guard across all 10 blocking modals & Batch 10L/10M sync)', () => {
    const runWhisperModalBleedProbe = (cfg: {
      readonly openModalSel?: string;
      readonly modalHidden?: boolean;
      readonly modalDisplay?: string;
      readonly modalVisibility?: string;
      readonly modalOpacity?: string;
      readonly modalRect?: { readonly width: number; readonly height: number };
      readonly whisperHidden?: boolean;
      readonly whisperAncestorHidden?: boolean;
      readonly whisperDisplay?: string;
      readonly whisperVisibility?: string;
      readonly whisperOpacity?: string;
      readonly whisperText?: string;
      readonly whisperRect?: { readonly width: number; readonly height: number };
    }): readonly UiLayoutOverflowSample[] => {
      const mRect = cfg.modalRect ?? { width: 640, height: 420 };
      const modalEl = cfg.openModalSel
        ? {
            hidden: cfg.modalHidden === true,
            scrollWidth: mRect.width,
            clientWidth: mRect.width,
            scrollHeight: mRect.height,
            clientHeight: mRect.height,
            textContent: '模态弹窗内容',
            closest: () => null,
            getBoundingClientRect: () => ({
              left: 320,
              right: 320 + mRect.width,
              top: 150,
              bottom: 150 + mRect.height,
              width: mRect.width,
              height: mRect.height,
            }),
          }
        : null;
      const wRect = cfg.whisperRect ?? { width: 240, height: 28 };
      const whisperEl = {
        hidden: cfg.whisperHidden === true,
        scrollWidth: wRect.width,
        clientWidth: wRect.width,
        scrollHeight: wRect.height,
        clientHeight: wRect.height,
        textContent: cfg.whisperText ?? '#65 向东行至 (28, 22)',
        closest: (sel: string) => (sel === '[hidden]' && cfg.whisperAncestorHidden ? {} : null),
        getBoundingClientRect: () => ({
          left: 520,
          right: 520 + wRect.width,
          top: 51,
          bottom: 51 + wRect.height,
          width: wRect.width,
          height: wRect.height,
        }),
      };
      const doc = {
        documentElement: { clientWidth: 1280, clientHeight: 720 },
        querySelector: (sel: string) => {
          if (sel === '.nc-whisper-bar') return whisperEl;
          if (cfg.openModalSel && sel === cfg.openModalSel) return modalEl;
          return null;
        },
        querySelectorAll: () => [],
      };
      const win: Record<string, unknown> = {
        innerWidth: 1280,
        innerHeight: 720,
        addEventListener: () => {},
        requestAnimationFrame: () => 1,
        performance: { now: () => 1000 },
        console: { error: () => {}, warn: () => {} },
        document: doc,
        getComputedStyle: (el: unknown) => {
          if (el === modalEl) {
            return {
              display: cfg.modalDisplay ?? 'flex',
              visibility: cfg.modalVisibility ?? 'visible',
              opacity: cfg.modalOpacity ?? '1',
              overflowX: 'visible',
              overflowY: 'auto',
            };
          }
          if (el === whisperEl) {
            return {
              display: cfg.whisperDisplay ?? 'flex',
              visibility: cfg.whisperVisibility ?? 'visible',
              opacity: cfg.whisperOpacity ?? '1',
              overflowX: 'visible',
              overflowY: 'visible',
            };
          }
          return { display: 'block', visibility: 'visible', opacity: '1', overflowX: 'visible', overflowY: 'visible' };
        },
      };
      win.window = win;
      new Function('window', 'document', 'performance', 'console', PASSIVE_PROBE_SCRIPT)(
        win,
        doc,
        win.performance,
        win.console,
      );
      return (win.__ncPlaytestProbe as { readUiLayoutOverflows: () => UiLayoutOverflowSample[] }).readUiLayoutOverflows();
    };

    // Positive: visible .nc-whisper-bar behind any of the 10 blocking modals MUST trigger hard violation
    for (const modalSel of [
      '.nc-basecamp-shell',
      '.nc-codex-modal',
      '.nc-chronicle-card',
      '.nc-shrine-modal',
      '.nc-sanctuary-modal',
      '.nc-vault-card',
      '.nc-altar-card',
      '.nc-elite-trial-card',
      '.nc-settlement-card',
      '.nc-pact-replace-card',
    ]) {
      const bleed = runWhisperModalBleedProbe({ openModalSel: modalSel });
      expect(bleed.some((s) => s.kind === 'whisper_bar_modal_bleed')).toBe(true);
    }
    const codexBleed = runWhisperModalBleedProbe({ openModalSel: '.nc-codex-modal' });
    expect(isHardUiLayoutViolationKind('whisper_bar_modal_bleed')).toBe(true);
    expect(
      collectHardUiLayoutFailures(
        'r45-whisper-bleed',
        codexBleed.map((s) => ({
          kind: s.kind,
          selector: s.selector,
          axis: s.axis,
          maxScrollPx: s.scrollPx,
          minClientPx: s.clientPx,
          count: 1,
          firstCheckpoint: 'basecamp-codex',
          sampleText: s.sampleText,
        })),
      ).length,
    ).toBeGreaterThan(0);

    // Negative controls: properly hidden whisper, ancestor [hidden], CSS-hidden whisper, empty/0x0 whisper,
    // non-blocking audio mixer popover, hidden/CSS-hidden/0x0 modal, and normal gameplay with no modal open.
    expect(runWhisperModalBleedProbe({ openModalSel: '.nc-codex-modal', whisperHidden: true })).toEqual([]);
    expect(runWhisperModalBleedProbe({ openModalSel: '.nc-basecamp-shell', whisperAncestorHidden: true })).toEqual([]);
    expect(runWhisperModalBleedProbe({ openModalSel: '.nc-vault-card', whisperDisplay: 'none' })).toEqual([]);
    expect(runWhisperModalBleedProbe({ openModalSel: '.nc-vault-card', whisperVisibility: 'hidden' })).toEqual([]);
    expect(runWhisperModalBleedProbe({ openModalSel: '.nc-vault-card', whisperOpacity: '0' })).toEqual([]);
    expect(
      runWhisperModalBleedProbe({
        openModalSel: '.nc-vault-card',
        whisperText: '   ',
        whisperRect: { width: 0, height: 0 },
      }),
    ).toEqual([]);
    expect(runWhisperModalBleedProbe({ openModalSel: '.nc-audio-mixer-popover' })).toEqual([]);
    expect(runWhisperModalBleedProbe({ openModalSel: '.nc-codex-modal', modalHidden: true })).toEqual([]);
    expect(runWhisperModalBleedProbe({ openModalSel: '.nc-codex-modal', modalDisplay: 'none' })).toEqual([]);
    expect(runWhisperModalBleedProbe({ openModalSel: '.nc-codex-modal', modalVisibility: 'hidden' })).toEqual([]);
    // [QA-R55-1] 8/10 blocking modals animate in via nc-panel-enter starting at opacity: 0 while backdrop is opaque;
    // modal opacity: 0 on frame 0 MUST still detect visible .nc-whisper-bar bleed (no fail-open!).
    expect(
      runWhisperModalBleedProbe({ openModalSel: '.nc-codex-modal', modalOpacity: '0' }).some(
        (s) => s.kind === 'whisper_bar_modal_bleed',
      ),
    ).toBe(true);
    expect(
      runWhisperModalBleedProbe({ openModalSel: '.nc-codex-modal', modalRect: { width: 0, height: 0 } }),
    ).toEqual([]);
    expect(runWhisperModalBleedProbe({})).toEqual([]);

    // docs/PLAYTEST.md includes Batch 10L/10M (a17680b0 / 134461fa), build chunk format, and R75/R76 signoffs
    const r45PlaytestMd = fs.readFileSync(path.resolve(REPO_ROOT, 'docs/PLAYTEST.md'), 'utf8');
    expect(r45PlaytestMd).toMatch(/index \d+\.\d+ kB/);
    expect(r45PlaytestMd).toContain('a17680b0');
    expect(r45PlaytestMd).toContain('134461fa');
    expect(r45PlaytestMd).toContain('R75');
    expect(r45PlaytestMd).toContain('whisper_bar_modal_bleed');
  });

  it('37. Commit R46 ([R135-Play-1] hard-violation promotion + live 14/14 pact-overflow-keyboard-scroll deep checkpoint & Batch 10P/10Q sync)', async () => {
    // (1) pact_popover_overflow_uncued is promoted to a hard UI layout violation after ac07d0f6 closed [R135-Play-1]
    expect(isHardUiLayoutViolationKind('pact_popover_overflow_uncued')).toBe(true);
    expect(LIVE_BATTLE_POPOVER_DEEP_CHECKPOINTS).toContain('pact-overflow-keyboard-scroll');

    // (2) Scheduling parity ([QA-R53-1] + [QA-R55-2]): phase-driven bossPactUnlocked + <=1 probe per Boss fight
    //     (zero non-boss polling, zero wasted Phase-1 locked pause, works even if Phase 2/3 unlocks on T3..T5!)
    const eligibleNoRelicT1 = resolveEligibleDeepBattlePopoverCheckpoints(
      new Set(LIVE_BATTLE_POPOVER_DEEP_CHECKPOINTS),
      { battleTurn: 1, livingEnemies: 1, allowRelicLedgerCheck: false, isBoss: false, bossPactUnlocked: true },
    );
    expect(eligibleNoRelicT1.has('pact-overflow-keyboard-scroll')).toBe(false);
    const eligibleNonBossRelic = resolveEligibleDeepBattlePopoverCheckpoints(
      new Set(LIVE_BATTLE_POPOVER_DEEP_CHECKPOINTS),
      { battleTurn: 1, livingEnemies: 1, allowRelicLedgerCheck: true, isBoss: false, bossPactUnlocked: true },
    );
    expect(eligibleNonBossRelic.has('pact-overflow-keyboard-scroll')).toBe(false);
    const eligibleBossPhase1Locked = resolveEligibleDeepBattlePopoverCheckpoints(
      new Set(LIVE_BATTLE_POPOVER_DEEP_CHECKPOINTS),
      { battleTurn: 1, livingEnemies: 1, allowRelicLedgerCheck: true, isBoss: true, bossPactUnlocked: false },
    );
    expect(eligibleBossPhase1Locked.has('pact-overflow-keyboard-scroll')).toBe(false);
    const eligibleBossT1Unlocked = resolveEligibleDeepBattlePopoverCheckpoints(
      new Set(LIVE_BATTLE_POPOVER_DEEP_CHECKPOINTS),
      { battleTurn: 1, livingEnemies: 1, allowRelicLedgerCheck: false, isBoss: true, bossPactUnlocked: true },
    );
    expect(eligibleBossT1Unlocked.has('pact-overflow-keyboard-scroll')).toBe(true);
    const eligibleBossT4Unlocked = resolveEligibleDeepBattlePopoverCheckpoints(
      new Set(LIVE_BATTLE_POPOVER_DEEP_CHECKPOINTS),
      { battleTurn: 4, livingEnemies: 1, allowRelicLedgerCheck: true, isBoss: true, bossPactUnlocked: true },
    );
    expect(eligibleBossT4Unlocked.has('pact-overflow-keyboard-scroll')).toBe(true);
    const eligibleBossAlreadyProbed = resolveEligibleDeepBattlePopoverCheckpoints(
      new Set(LIVE_BATTLE_POPOVER_DEEP_CHECKPOINTS),
      {
        battleTurn: 5,
        livingEnemies: 1,
        allowRelicLedgerCheck: true,
        isBoss: true,
        bossPactUnlocked: true,
        pactOverflowAlreadyProbedThisBoss: true,
      },
    );
    expect(eligibleBossAlreadyProbed.has('pact-overflow-keyboard-scroll')).toBe(false);

    // [QA-R55-2] Bilateral engine-parity check: resolveBattleTargetPactUnlockState === !isBossPhaseLockedForPact
    const mkBossBattle = (phase: number, maxPhases: number, escortHp = 30) =>
      ({
        enemies: [
          { uid: 'boss-1', hp: 100, row: 'front' },
          { uid: 'escort-1', hp: escortHp, row: 'back' },
        ],
        bossState: { bossUid: 'boss-1', phase, maxPhases },
      }) as unknown as NonNullable<RunState['battle']>;
    expect(resolveBattleTargetPactUnlockState(null)).toEqual({ unlocked: false, targetUid: null });
    const parityCases: ReadonlyArray<{
      readonly battle: NonNullable<RunState['battle']>;
      readonly selectedIdx?: number;
      readonly expectedTargetIdx: number;
      readonly expectedUnlocked: boolean;
    }> = [
      { battle: mkBossBattle(1, 2), expectedTargetIdx: 0, expectedUnlocked: false },
      { battle: mkBossBattle(1, 2), selectedIdx: 1, expectedTargetIdx: 1, expectedUnlocked: true },
      { battle: mkBossBattle(1, 2, 0), selectedIdx: 1, expectedTargetIdx: 0, expectedUnlocked: false },
      { battle: mkBossBattle(2, 2), expectedTargetIdx: 0, expectedUnlocked: true },
      { battle: mkBossBattle(2, 3), expectedTargetIdx: 0, expectedUnlocked: false },
      { battle: mkBossBattle(3, 3), expectedTargetIdx: 0, expectedUnlocked: true },
    ];
    for (const c of parityCases) {
      const target = c.battle.enemies[c.expectedTargetIdx]!;
      const got = resolveBattleTargetPactUnlockState(c.battle, c.selectedIdx);
      const engineUnlocked = !isBossPhaseLockedForPact(c.battle.bossState, target);
      expect(got).toEqual({ unlocked: c.expectedUnlocked, targetUid: target.uid });
      expect(got.unlocked).toBe(engineUnlocked);
    }

    // (3) Live pact-overflow-keyboard-scroll state machine (real-DOM parity with src/ui/hud.ts:6186, 6486-6498, 7863-7935, 12479-12602)
    const mkPactScrollPage = (opts?: {
      readonly scrollHeight?: number;
      readonly clientHeight?: number;
      readonly missingInitialCue?: boolean;
      readonly stallArrowDown?: boolean;
      readonly stallPageDown?: boolean;
      readonly brokenReachedToggle?: boolean;
      readonly stallPageUp?: boolean;
      readonly brokenRestoreCue?: boolean;
      readonly stuckEscape?: boolean;
      readonly closeOnArrowDown?: boolean;
    }) => {
      const keys: string[] = [];
      let badgeClicked = false;
      const scrollH = opts?.scrollHeight ?? 280;
      const clientH = opts?.clientHeight ?? 130;
      const maxTop = Math.max(0, scrollH - clientH);
      // Mirror src/ui/hud.ts:12573-12574 exact lineStep & pageStep formulas ([QA-R53-3])
      const lineStep = Math.max(36, Math.round(clientH * 0.45));
      const pageStep = Math.max(56, Math.round(clientH * 0.85));
      const bodyEl = { blur: () => {} };
      class ScrollEl {
        public hidden = false;
        public parent: ScrollEl | null = null;
        public readonly children: ScrollEl[] = [];
        public readonly classes: Set<string>;
        public scrollHeight = 0;
        public clientHeight = 0;
        public scrollTop = 0;
        public onClick?: () => void;
        public readonly classList: {
          readonly contains: (c: string) => boolean;
          readonly add: (c: string) => void;
          readonly remove: (c: string) => void;
        };
        constructor(classes: readonly string[]) {
          this.classes = new Set(classes);
          this.classList = {
            contains: (c: string) => this.classes.has(c),
            add: (c: string) => {
              this.classes.add(c);
            },
            remove: (c: string) => {
              this.classes.delete(c);
            },
          };
        }
        public append(ch: ScrollEl): ScrollEl {
          ch.parent = this;
          this.children.push(ch);
          return ch;
        }
        public closest(s: string): ScrollEl | null {
          if (s !== '[hidden]') return null;
          let cur: ScrollEl | null = this;
          while (cur) {
            if (cur.hidden) return cur;
            cur = cur.parent;
          }
          return null;
        }
        public click(): void {
          this.onClick?.();
        }
        public blur(): void {}
        public matches(p: string): boolean {
          const req = p.split('.').filter(Boolean);
          return req.length > 0 && req.every((c) => this.classes.has(c));
        }
        public querySelectorAll(sel: string): ScrollEl[] {
          const parts = sel.trim().split(/\s+/);
          const out: ScrollEl[] = [];
          const walk = (n: ScrollEl, d: number): void => {
            for (const ch of n.children) {
              if (ch.matches(parts[d]!)) {
                if (d === parts.length - 1) out.push(ch);
                else walk(ch, d + 1);
              }
              walk(ch, d);
            }
          };
          walk(this, 0);
          return out;
        }
        public querySelector(sel: string): ScrollEl | null {
          return this.querySelectorAll(sel)[0] ?? null;
        }
      }
      const root = new ScrollEl(['root']);
      root.append(new ScrollEl(['nc-binding-bar']));
      const pactPop = root.append(new ScrollEl(['nc-pact-popover']));
      pactPop.hidden = true;
      pactPop.scrollHeight = scrollH;
      pactPop.clientHeight = clientH;
      const cueEl = pactPop.append(new ScrollEl(['nc-pact-pop-scroll-cue', 'nc-num']));
      cueEl.hidden = true;
      const badge = root.append(new ScrollEl(['nc-relic-downside-badge']));
      badge.onClick = () => {
        badgeClicked = true;
      };
      // Mirror 78bffd29 src/ui/hud.ts:6509-6522 computeTargetPopoverOverflowState (> 2 + bottomTol) ([QA-R57-2])
      const syncCue = (fromPageUp = false) => {
        const overflowDelta = pactPop.scrollHeight - pactPop.clientHeight;
        const overflow = overflowDelta > 2;
        if (!overflow || opts?.missingInitialCue) {
          cueEl.hidden = true;
          cueEl.classList.remove('nc-pact-pop-scroll-cue--reached');
          return;
        }
        cueEl.hidden = false;
        const bottomTol = Math.min(6, Math.max(2, Math.floor(overflowDelta * 0.5)));
        const atBottom = pactPop.scrollHeight - pactPop.scrollTop - pactPop.clientHeight <= bottomTol;
        if (atBottom && !opts?.brokenReachedToggle) {
          cueEl.classList.add('nc-pact-pop-scroll-cue--reached');
        } else if (fromPageUp && opts?.brokenRestoreCue) {
          cueEl.classList.add('nc-pact-pop-scroll-cue--reached');
        } else {
          cueEl.classList.remove('nc-pact-pop-scroll-cue--reached');
        }
      };
      const pendingRafs: Array<() => void> = [];
      const doc = {
        body: bodyEl,
        activeElement: bodyEl,
        querySelector: (sel: string) => root.querySelector(sel),
        querySelectorAll: (sel: string) => root.querySelectorAll(sel),
      };
      const probeReadScrollTops: number[] = [];
      const win = {
        __ncPlaytestProbe: {
          readUiLayoutOverflows: () => {
            probeReadScrollTops.push(pactPop.scrollTop);
            return [];
          },
        },
      };
      const page = {
        pressKey: async (k: string) => {
          keys.push(k);
          if (k === 'KeyB') {
            pactPop.hidden = !pactPop.hidden;
            pactPop.scrollTop = 0;
            // Mirror src/ui/hud.ts:7913 async rAF scroll-cue sync on open!
            if (!pactPop.hidden) {
              pendingRafs.push(() => syncCue(false));
            }
          } else if (k === 'ArrowDown' && !pactPop.hidden) {
            if (opts?.closeOnArrowDown) {
              pactPop.hidden = true;
            } else if (maxTop > 2 && !opts?.stallArrowDown) {
              pactPop.scrollTop = Math.min(maxTop, pactPop.scrollTop + lineStep);
              syncCue(false);
            }
          } else if (k === 'PageDown' && !pactPop.hidden) {
            if (maxTop > 2 && !opts?.stallPageDown) {
              pactPop.scrollTop = Math.min(maxTop, pactPop.scrollTop + pageStep);
              syncCue(false);
            }
          } else if (k === 'PageUp' && !pactPop.hidden) {
            if (maxTop > 2 && !opts?.stallPageUp) {
              pactPop.scrollTop = Math.max(0, pactPop.scrollTop - pageStep);
              syncCue(true);
            }
          } else if (k === 'Escape') {
            if (!opts?.stuckEscape) pactPop.hidden = true;
          }
        },
        waitAnimationFrame: async () => {
          const jobs = pendingRafs.splice(0, pendingRafs.length);
          for (const fn of jobs) fn();
        },
        evaluate: async <T,>(expr: string): Promise<T> =>
          new Function('window', 'document', 'HTMLElement', `return ${expr}`)(win, doc, ScrollEl) as T,
      } as unknown as CdpPage;
      return { page, keys, probeReadScrollTops, wasBadgeClicked: () => badgeClicked };
    };

    // Happy multi-step overflowing path (280x130): KeyB -> pre-scroll overflow layout sample ([QA-R53-2]) ->
    // ArrowDown -> PageDown (to bottom + --reached) -> bottom layout sample -> PageUp (restores cue) -> Escape
    const okOver = mkPactScrollPage({ scrollHeight: 280, clientHeight: 130 });
    const okOverRes = await inspectDeepLiveBattlePopovers(
      okOver.page,
      new Set(['pact-overflow-keyboard-scroll']),
      { battleTurn: 1, livingEnemies: 1, isBoss: true },
    );
    expect(okOverRes.errors).toEqual([]);
    expect(okOverRes.failedCheckpoints).toEqual([]);
    expect(okOverRes.completedCheckpoints).toEqual(['pact-overflow-keyboard-scroll']);
    expect(okOverRes.samplesByCheckpoint.map((s) => s.checkpoint)).toEqual([
      'battle-popover:.nc-pact-popover:overflow',
      'battle-popover:.nc-pact-popover:scrolled',
    ]);
    // [QA-R53-2] First layout sample MUST run BEFORE scrolling (scrollTop === 0, while overflowing above bottom!)
    expect(okOver.probeReadScrollTops[0]).toBe(0);
    expect(okOver.probeReadScrollTops[1]).toBeGreaterThan(0);
    expect(okOver.keys).toContain('ArrowDown');
    expect(okOver.keys).toContain('PageDown');
    expect(okOver.keys).toContain('PageUp');

    // [QA-R53-3] Single-ArrowDown-to-bottom path (155x130, diff=25 <= lineStep=59 -> 0 PageDown iterations)
    const okSingleStep = mkPactScrollPage({ scrollHeight: 155, clientHeight: 130 });
    const okSingleStepRes = await inspectDeepLiveBattlePopovers(
      okSingleStep.page,
      new Set(['pact-overflow-keyboard-scroll']),
      { battleTurn: 1, livingEnemies: 1, isBoss: true },
    );
    expect(okSingleStepRes.errors).toEqual([]);
    expect(okSingleStepRes.failedCheckpoints).toEqual([]);
    expect(okSingleStepRes.completedCheckpoints).toEqual(['pact-overflow-keyboard-scroll']);
    expect(okSingleStep.keys).toContain('ArrowDown');
    expect(okSingleStep.keys).not.toContain('PageDown');
    expect(okSingleStep.keys).toContain('PageUp');

    // [QA-R57-2] R69-B8R [R139-Play-2] threshold parity: diff=5 (135x130, > 2) IS overflowing & completes scroll;
    // diff=2 (132x130, <= 2) is non-overflowing clean fit!
    const okBoundary5 = mkPactScrollPage({ scrollHeight: 135, clientHeight: 130 });
    const okBoundary5Res = await inspectDeepLiveBattlePopovers(
      okBoundary5.page,
      new Set(['pact-overflow-keyboard-scroll']),
      { battleTurn: 1, livingEnemies: 1, isBoss: true },
    );
    expect(okBoundary5Res.errors).toEqual([]);
    expect(okBoundary5Res.failedCheckpoints).toEqual([]);
    expect(okBoundary5Res.completedCheckpoints).toEqual(['pact-overflow-keyboard-scroll']);
    expect(okBoundary5.keys).toContain('ArrowDown');

    const okBoundary2 = mkPactScrollPage({ scrollHeight: 132, clientHeight: 130 });
    const okBoundary2Res = await inspectDeepLiveBattlePopovers(
      okBoundary2.page,
      new Set(['pact-overflow-keyboard-scroll']),
      { battleTurn: 1, livingEnemies: 1, isBoss: true },
    );
    expect(okBoundary2Res.errors).toEqual([]);
    expect(okBoundary2Res.failedCheckpoints).toEqual([]);
    expect(okBoundary2Res.completedCheckpoints).toEqual([]);
    expect(okBoundary2.keys).toContain('ArrowDown');

    // Non-overflowing path (720p clean fit 121x121): exercises ArrowDown safe no-op & defers checkpoint cleanly
    const okFit = mkPactScrollPage({ scrollHeight: 121, clientHeight: 121 });
    const okFitRes = await inspectDeepLiveBattlePopovers(
      okFit.page,
      new Set(['pact-overflow-keyboard-scroll']),
      { battleTurn: 1, livingEnemies: 1, isBoss: true },
    );
    expect(okFitRes.errors).toEqual([]);
    expect(okFitRes.failedCheckpoints).toEqual([]);
    expect(okFitRes.completedCheckpoints).toEqual([]);
    expect(okFit.keys).toContain('ArrowDown');

    // Fail-closed modes
    const badCue = await inspectDeepLiveBattlePopovers(
      mkPactScrollPage({ missingInitialCue: true }).page,
      new Set(['pact-overflow-keyboard-scroll']),
      { battleTurn: 1, livingEnemies: 1, hasActiveDownsideRelic: true },
    );
    expect(badCue.failedCheckpoints).toEqual(['pact-overflow-keyboard-scroll']);
    expect(badCue.errors.some((e) => e.includes('initial overflowing pact popover missing expected scroll cue'))).toBe(
      true,
    );

    const badDown = await inspectDeepLiveBattlePopovers(
      mkPactScrollPage({ stallArrowDown: true }).page,
      new Set(['pact-overflow-keyboard-scroll']),
      { battleTurn: 1, livingEnemies: 1, hasActiveDownsideRelic: true },
    );
    expect(badDown.failedCheckpoints).toEqual(['pact-overflow-keyboard-scroll']);
    expect(badDown.errors.some((e) => e.includes('ArrowDown did not scroll pact popover'))).toBe(true);

    const badPageDown = await inspectDeepLiveBattlePopovers(
      mkPactScrollPage({ stallPageDown: true }).page,
      new Set(['pact-overflow-keyboard-scroll']),
      { battleTurn: 1, livingEnemies: 1, hasActiveDownsideRelic: true },
    );
    expect(badPageDown.failedCheckpoints).toEqual(['pact-overflow-keyboard-scroll']);
    expect(badPageDown.errors.some((e) => e.includes('PageDown stalled before bottom'))).toBe(true);

    const badReached = await inspectDeepLiveBattlePopovers(
      mkPactScrollPage({ brokenReachedToggle: true }).page,
      new Set(['pact-overflow-keyboard-scroll']),
      { battleTurn: 1, livingEnemies: 1, hasActiveDownsideRelic: true },
    );
    expect(badReached.failedCheckpoints).toEqual(['pact-overflow-keyboard-scroll']);
    expect(badReached.errors.some((e) => e.includes('--reached'))).toBe(true);

    const badPageUp = await inspectDeepLiveBattlePopovers(
      mkPactScrollPage({ stallPageUp: true }).page,
      new Set(['pact-overflow-keyboard-scroll']),
      { battleTurn: 1, livingEnemies: 1, hasActiveDownsideRelic: true },
    );
    expect(badPageUp.failedCheckpoints).toEqual(['pact-overflow-keyboard-scroll']);
    expect(badPageUp.errors.some((e) => e.includes('PageUp did not scroll up'))).toBe(true);

    const badRestore = await inspectDeepLiveBattlePopovers(
      mkPactScrollPage({ brokenRestoreCue: true }).page,
      new Set(['pact-overflow-keyboard-scroll']),
      { battleTurn: 1, livingEnemies: 1, hasActiveDownsideRelic: true },
    );
    expect(badRestore.failedCheckpoints).toEqual(['pact-overflow-keyboard-scroll']);
    expect(badRestore.errors.some((e) => e.includes('restore scroll cue'))).toBe(true);

    const badFitClose = await inspectDeepLiveBattlePopovers(
      mkPactScrollPage({ scrollHeight: 121, clientHeight: 121, closeOnArrowDown: true }).page,
      new Set(['pact-overflow-keyboard-scroll']),
      { battleTurn: 1, livingEnemies: 1, hasActiveDownsideRelic: true },
    );
    expect(badFitClose.failedCheckpoints).toEqual(['pact-overflow-keyboard-scroll']);
    expect(badFitClose.errors.some((e) => e.includes('unexpectedly closed'))).toBe(true);

    const badEsc = mkPactScrollPage({ stuckEscape: true });
    const badEscRes = await inspectDeepLiveBattlePopovers(
      badEsc.page,
      new Set(['pact-overflow-keyboard-scroll', 'relic-downside-ledger']),
      { battleTurn: 1, livingEnemies: 1, hasActiveDownsideRelic: true },
    );
    expect(badEscRes.errors.some((e) => e.includes('Escape failed to close pact popover'))).toBe(true);
    expect(badEsc.wasBadgeClicked()).toBe(false);

    // (4) docs/PLAYTEST.md includes Batch 10P/10Q (210e205d / ac07d0f6), R77/R78 signoffs, and [R135-Play-1] closure
    const r46PlaytestMd = fs.readFileSync(path.resolve(REPO_ROOT, 'docs/PLAYTEST.md'), 'utf8');
    expect(r46PlaytestMd).toContain('210e205d');
    expect(r46PlaytestMd).toContain('ac07d0f6');
    expect(r46PlaytestMd).toContain('R77');
    expect(r46PlaytestMd).toContain('r78-vis');
    expect(r46PlaytestMd).toContain('pact-overflow-keyboard-scroll');
    // [QA-R55-3] docs/PLAYTEST.md synced through Batch 10T-10X (d910250c / 8ca66465 / 13ce54f5 / 1664dcc8 / eee95209) + r78b-vis attribution
    expect(r46PlaytestMd).toContain('d910250c');
    expect(r46PlaytestMd).toContain('8ca66465');
    expect(r46PlaytestMd).toContain('13ce54f5');
    expect(r46PlaytestMd).toContain('1664dcc8');
    expect(r46PlaytestMd).toContain('eee95209');
    expect(r46PlaytestMd).toContain('r78b-vis');
    expect(r46PlaytestMd).toContain('R81');
  });

  it('38. Commit R49 (R56 4-Axis Retro-Audit Closure: QA-R56-1 through QA-R56-6)', async () => {
    // ── [QA-R56-1] Bilateral parity: resolveBattleTargetPactUnlockState === liveAdapter projectRunStateToViewModel ──
    const baseRun = createShadowRun(42, 5);
    const bossSpeciesId = 'corrode_fume';
    const escortSpeciesId = 'corrode_moss';
    const mkLiveBattleState = (
      enemies: readonly CreatureInstance[],
      pactTargetUid: string | null,
      phase: 1 | 2 | 3,
      maxPhases: 2 | 3,
      bossUid: string,
      floorHostility = 0,
    ): RunState =>
      ({
        ...baseRun,
        phase: 'battle',
        floor: 5,
        floorHostility,
        battle: {
          turn: 1,
          encounterId: 'enc_f5_elite_abyss_fume',
          enemies,
          enemyIntents: [],
          enemyEnrageStacks: 0,
          enemyShieldBroken: false,
          enemyAdvantageHits: 0,
          skillCooldowns: {},
          pactAttempts: 0,
          maxPactAttempts: 3,
          pactTargetUid,
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: Math.max(0, floorHostility),
            chanceBp: 2500,
            breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
            bondCondition: null,
            conditionMet: true,
          },
          awaitingAction: 'player',
          isBoss: true,
          bossState: {
            archetypeId: 'f5_abyss_fume',
            bossUid,
            phase,
            maxPhases,
            charge: null,
            turnsSinceLastCharge: 0,
            summonCount: 0,
            shieldBreakCount: 0,
          },
        },
      }) as unknown as RunState;

    const escortFront = mkUnit('escort-front', escortSpeciesId, 'front', { hp: 30, maxHp: 40, hostility: 4 });
    const bossBack = mkUnit('boss-back', bossSpeciesId, 'back', { hp: 100, maxHp: 120, hostility: 8 });
    const bossFront = mkUnit('boss-front', bossSpeciesId, 'front', { hp: 100, maxHp: 120, hostility: 8 });
    const escortBack = mkUnit('escort-back', escortSpeciesId, 'back', { hp: 30, maxHp: 40, hostility: 4 });
    const infHpUnit = mkUnit('inf-foe', escortSpeciesId, 'front', { hp: Number.POSITIVE_INFINITY, maxHp: 40 });

    const r56BilateralCases: ReadonlyArray<{
      readonly label: string;
      readonly state: RunState;
      readonly selectedIdx?: number;
      readonly expectedUid: string;
      readonly expectedUnlocked: boolean;
    }> = [
      {
        label: '[escort(front), boss(back)] + pactTargetUid=boss -> MUST pick locked boss, NOT front escort',
        state: mkLiveBattleState([escortFront, bossBack], 'boss-back', 1, 3, 'boss-back'),
        expectedUid: 'boss-back',
        expectedUnlocked: false,
      },
      {
        label: '[boss(front), escort(back)] + pactTargetUid=escort -> MUST pick unlocked escort, NOT front boss',
        state: mkLiveBattleState([bossFront, escortBack], 'escort-back', 1, 3, 'boss-front'),
        expectedUid: 'escort-back',
        expectedUnlocked: true,
      },
      {
        label: '[boss(back), escort(front)] + pactTargetUid=null -> MUST pick first living (boss), NOT front escort',
        state: mkLiveBattleState([bossBack, escortFront], null, 1, 3, 'boss-back'),
        expectedUid: 'boss-back',
        expectedUnlocked: false,
      },
      {
        label: 'selectedIdx pointing to hp:Infinity enemy -> MUST reject non-finite hp and fall back to default pactTargetUid',
        state: mkLiveBattleState([infHpUnit, bossBack], 'boss-back', 1, 3, 'boss-back'),
        selectedIdx: 0,
        expectedUid: 'boss-back',
        expectedUnlocked: false,
      },
    ];
    for (const bc of r56BilateralCases) {
      const got = resolveBattleTargetPactUnlockState(bc.state.battle, bc.selectedIdx);
      const vm = projectRunStateToViewModel(bc.state, {
        content: CONTENT_PACK,
        ...(bc.selectedIdx !== undefined ? { selectedTargetIndex: bc.selectedIdx } : {}),
      });
      const vmTarget = vm.battle?.foes.find((f) => f.instanceId === bc.expectedUid);
      const vmBinding = vm.battle?.binding;
      expect(got, bc.label).toEqual({ unlocked: bc.expectedUnlocked, targetUid: bc.expectedUid });
      expect(vmTarget, bc.label).toBeDefined();
      expect(vmBinding?.targetInstanceId, bc.label).toBe(bc.expectedUid);
      expect(vmBinding?.targetName, bc.label).toBe(vmTarget?.name);
      if (!bc.expectedUnlocked) {
        expect(vmBinding?.conditionMet, bc.label).toBe(false);
        expect(vmBinding?.bondConditionLabel ?? '', bc.label).toContain('终阶');
      } else {
        expect(vmBinding?.bondConditionLabel ?? '', bc.label).not.toContain('终阶');
      }
    }

    // ── [QA-R56-2] inspectBaseCampSubModals clean 0 LT happy path passes with errors: [] ──
    let okClock = 5000;
    const okOpen = new Set<string>();
    const okKeydowns: Array<(e: { code: string }) => void> = [];
    const okMutObs: Array<{ cb: () => void; disconnected: boolean }> = [];
    const okRafs = new Map<number, (ts: number) => void>();
    let okRafSeq = 1;
    const okWin: Record<string, unknown> = {
      performance: { now: () => okClock },
      console: { error: () => {}, warn: () => {} },
      addEventListener: (ev: string, fn: (e: { code: string }) => void) => {
        if (ev === 'keydown') okKeydowns.push(fn);
      },
      removeEventListener: (ev: string, fn: (e: { code: string }) => void) => {
        if (ev === 'keydown') {
          const i = okKeydowns.indexOf(fn);
          if (i >= 0) okKeydowns.splice(i, 1);
        }
      },
      requestAnimationFrame: (cb: (ts: number) => void) => {
        const id = okRafSeq++;
        okRafs.set(id, cb);
        return id;
      },
      cancelAnimationFrame: (id: number) => {
        okRafs.delete(id);
      },
      PerformanceObserver: class {
        public observe(): void {}
        public takeRecords(): Array<{ startTime: number; duration: number }> {
          return [];
        }
        public disconnect(): void {}
      },
      MutationObserver: class {
        private readonly rec: { cb: () => void; disconnected: boolean };
        constructor(cb: () => void) {
          this.rec = { cb, disconnected: false };
          okMutObs.push(this.rec);
        }
        public observe(): void {}
        public disconnect(): void {
          this.rec.disconnected = true;
        }
      },
    };
    const okDoc = {
      documentElement: {},
      querySelector: (sel: string) =>
        okOpen.has(sel)
          ? {
              hidden: false,
              closest: () => null,
              getBoundingClientRect: () => ({ width: 420, height: 320 }),
            }
          : null,
      querySelectorAll: () => [],
    };
    okWin.document = okDoc;
    okWin.window = okWin;
    new Function('window', 'document', 'performance', 'console', PASSIVE_PROBE_SCRIPT)(
      okWin,
      okDoc,
      okWin.performance,
      okWin.console,
    );
    const okSubModalPage = {
      pressKey: async (k: string) => {
        for (const fn of okKeydowns) fn({ code: k });
        if (k === 'KeyC') {
          okClock += 13.2;
          okOpen.add('.nc-codex-modal');
          for (const m of okMutObs) if (!m.disconnected) m.cb();
        } else if (k === 'KeyH') {
          okClock += 12.1;
          okOpen.add('.nc-chronicle-card');
          for (const m of okMutObs) if (!m.disconnected) m.cb();
        } else if (k === 'Escape') {
          okOpen.clear();
        }
      },
      waitAnimationFrame: async () => {
        okClock += 16.7;
        const cbs = Array.from(okRafs.values());
        okRafs.clear();
        for (const cb of cbs) cb(okClock);
      },
      evaluate: async <T,>(expr: string): Promise<T> => {
        if (expr.includes('__ncSubModalPerf')) {
          return new Function(
            'window',
            'document',
            'performance',
            'PerformanceObserver',
            'MutationObserver',
            'requestAnimationFrame',
            'cancelAnimationFrame',
            `return ${expr}`,
          )(
            okWin,
            okDoc,
            okWin.performance,
            okWin.PerformanceObserver,
            okWin.MutationObserver,
            okWin.requestAnimationFrame,
            okWin.cancelAnimationFrame,
          ) as T;
        }
        if (expr.includes('readUiLayoutOverflows')) return [] as unknown as T;
        for (const spec of BASECAMP_SUBMODAL_SPECS) {
          if (expr.includes(JSON.stringify(spec.selector))) {
            return okOpen.has(spec.selector) as unknown as T;
          }
        }
        return undefined as unknown as T;
      },
    } as unknown as CdpPage;
    const cleanSubModalRes = await inspectBaseCampSubModals(okSubModalPage, 'r56-2-clean', { timeoutMs: 200 });
    expect(cleanSubModalRes.errors).toEqual([]);
    expect(cleanSubModalRes.perfMetrics?.every((m) => m.longTasksCount === 0)).toBe(true);

    // ── [QA-R56-3] Real mounted mountHud + real PASSIVE_PROBE_SCRIPT + [R138-Play-1] + CSS-hidden scroll cue fail-closed ──
    const prevG = globalThis as Record<string, unknown>;
    const savedGlobals = {
      document: prevG.document,
      window: prevG.window,
      HTMLElement: prevG.HTMLElement,
      HTMLButtonElement: prevG.HTMLButtonElement,
      HTMLCanvasElement: prevG.HTMLCanvasElement,
      requestAnimationFrame: prevG.requestAnimationFrame,
      cancelAnimationFrame: prevG.cancelAnimationFrame,
    };
    try {
      const hudKeyListeners: Array<(ev: Record<string, unknown>) => void> = [];
      const hudRafs = new Map<number, (ts: number) => void>();
      let hudRafId = 1;
      class RealHudEl {
        public readonly tagName: string;
        public id = '';
        public hidden = false;
        public disabled = false;
        public tabIndex = -1;
        public title = '';
        private _ownText = '';
        public parentNode: RealHudEl | null = null;
        public readonly children: RealHudEl[] = [];
        public readonly style: Record<string, string> = {};
        public readonly dataset: Record<string, string> = {};
        public scrollHeight = 120;
        public clientHeight = 120;
        public scrollTop = 0;
        public scrollWidth = 280;
        public clientWidth = 280;
        public rectOverride: { left: number; right: number; top: number; bottom: number; width: number; height: number } | null = null;
        private readonly _classes = new Set<string>();
        private readonly _attrs = new Map<string, string>();
        private readonly _listeners = new Map<string, Array<(ev: Record<string, unknown>) => void>>();
        public readonly classList = {
          add: (...cs: string[]) => cs.forEach((c) => c && this._classes.add(c)),
          remove: (...cs: string[]) => cs.forEach((c) => this._classes.delete(c)),
          toggle: (c: string, force?: boolean) => {
            const on = force !== undefined ? force : !this._classes.has(c);
            if (on) this._classes.add(c);
            else this._classes.delete(c);
            return on;
          },
          contains: (c: string) => this._classes.has(c),
        };
        constructor(tag: string) {
          this.tagName = tag.toUpperCase();
        }
        public get textContent(): string {
          if (this.children.length === 0) return this._ownText;
          return this._ownText + this.children.map((c) => c.textContent).join('');
        }
        public set textContent(v: string) {
          this._ownText = v == null ? '' : String(v);
          this.children.length = 0;
        }
        public get className(): string {
          return Array.from(this._classes).join(' ');
        }
        public set className(v: string) {
          this._classes.clear();
          for (const tok of String(v).split(/\s+/)) if (tok) this._classes.add(tok);
        }
        public appendChild(ch: RealHudEl): RealHudEl {
          ch.parentNode = this;
          this.children.push(ch);
          return ch;
        }
        public replaceChildren(...nodes: RealHudEl[]): void {
          this.children.length = 0;
          for (const n of nodes) this.appendChild(n);
        }
        public remove(): void {
          if (!this.parentNode) return;
          const idx = this.parentNode.children.indexOf(this);
          if (idx >= 0) this.parentNode.children.splice(idx, 1);
          this.parentNode = null;
        }
        public setAttribute(k: string, v: string): void {
          this._attrs.set(k, String(v));
          if (k === 'id') this.id = String(v);
          if (k === 'hidden') this.hidden = true;
        }
        public getAttribute(k: string): string | null {
          if (k === 'hidden') return this.hidden ? '' : null;
          return this._attrs.get(k) ?? null;
        }
        public removeAttribute(k: string): void {
          this._attrs.delete(k);
          if (k === 'hidden') this.hidden = false;
        }
        public addEventListener(ev: string, fn: (e: Record<string, unknown>) => void): void {
          const arr = this._listeners.get(ev) ?? [];
          arr.push(fn);
          this._listeners.set(ev, arr);
        }
        public removeEventListener(ev: string, fn: (e: Record<string, unknown>) => void): void {
          const arr = this._listeners.get(ev);
          if (!arr) return;
          const idx = arr.indexOf(fn);
          if (idx >= 0) arr.splice(idx, 1);
        }
        public dispatchEvent(ev: Record<string, unknown>): boolean {
          const arr = this._listeners.get(String(ev.type ?? '')) ?? [];
          for (const fn of [...arr]) fn({ target: this, currentTarget: this, preventDefault: () => {}, stopPropagation: () => {}, ...ev });
          return true;
        }
        public focus(): void {
          hudDoc.activeElement = this;
        }
        public blur(): void {
          if (hudDoc.activeElement === this) hudDoc.activeElement = hudBody;
        }
        public click(): void {
          this.dispatchEvent({ type: 'click' });
        }
        public getContext(): null {
          return null;
        }
        public getBoundingClientRect() {
          if (this.rectOverride) return this.rectOverride;
          return { left: 600, right: 920, top: 100, bottom: 230, width: 320, height: 130 };
        }
        public contains(other: unknown): boolean {
          if (other === this) return true;
          return this.children.some((c) => c.contains(other));
        }
        public matchesSimple(part: string): boolean {
          let rest = part.trim();
          if (!rest) return false;
          rest = rest.replace(/:not\(([^)]+)\)/g, (_, inner: string) => (this.matches(inner) ? '__FAIL__' : ''));
          if (rest.includes('__FAIL__')) return false;
          const attrRe = /\[([^\]=*~^$|]+)(\*?=)?(?:["']?([^\]"']*)["']?)?\]/g;
          let m: RegExpExecArray | null;
          while ((m = attrRe.exec(rest)) !== null) {
            const val = m[1] === 'class' ? this.className : this.getAttribute(m[1]!);
            if (val === null) return false;
            if (m[2] === '=' && val !== m[3]) return false;
            if (m[2] === '*=' && !val.includes(m[3] ?? '')) return false;
          }
          rest = rest.replace(attrRe, '');
          const classes: string[] = [];
          rest = rest.replace(/\.([a-zA-Z0-9_-]+)/g, (_, c: string) => {
            classes.push(c);
            return '';
          });
          if (!classes.every((c) => this._classes.has(c))) return false;
          if (rest && rest !== '*' && this.tagName !== rest.toUpperCase()) return false;
          return true;
        }
        public matches(sel: string): boolean {
          return sel.split(',').some((branch) => {
            const parts = branch.trim().split(/\s+/).filter(Boolean);
            if (parts.length === 0) return false;
            if (!this.matchesSimple(parts[parts.length - 1]!)) return false;
            let cur = this.parentNode;
            for (let i = parts.length - 2; i >= 0; i -= 1) {
              let ok = false;
              while (cur) {
                if (cur.matchesSimple(parts[i]!)) {
                  ok = true;
                  cur = cur.parentNode;
                  break;
                }
                cur = cur.parentNode;
              }
              if (!ok) return false;
            }
            return true;
          });
        }
        public closest(sel: string): RealHudEl | null {
          let cur: RealHudEl | null = this;
          while (cur) {
            if (cur.matches(sel)) return cur;
            cur = cur.parentNode;
          }
          return null;
        }
        public querySelectorAll(sel: string): RealHudEl[] {
          const out: RealHudEl[] = [];
          const walk = (n: RealHudEl): void => {
            for (const ch of n.children) {
              if (ch.matches(sel)) out.push(ch);
              walk(ch);
            }
          };
          walk(this);
          return out;
        }
        public querySelector(sel: string): RealHudEl | null {
          return this.querySelectorAll(sel)[0] ?? null;
        }
      }
      const hudDocEl = new RealHudEl('html');
      hudDocEl.clientWidth = 1280;
      hudDocEl.clientHeight = 720;
      const hudBody = new RealHudEl('body');
      const hudRoot = new RealHudEl('div');
      hudDocEl.appendChild(hudBody);
      hudBody.appendChild(hudRoot);
      const hudDoc = {
        body: hudBody,
        documentElement: hudDocEl,
        activeElement: hudBody as RealHudEl | null,
        createElement: (tag: string) => new RealHudEl(tag),
        querySelector: (sel: string) => hudRoot.querySelector(sel),
        querySelectorAll: (sel: string) => hudRoot.querySelectorAll(sel),
        addEventListener: () => {},
        removeEventListener: () => {},
      };
      const hudWin: Record<string, unknown> = {
        innerWidth: 1280,
        innerHeight: 720,
        document: hudDoc,
        performance: { now: () => 1000 },
        console: { error: () => {}, warn: () => {} },
        addEventListener: (ev: string, fn: (e: Record<string, unknown>) => void) => {
          if (ev === 'keydown') hudKeyListeners.push(fn);
        },
        removeEventListener: (ev: string, fn: (e: Record<string, unknown>) => void) => {
          if (ev === 'keydown') {
            const idx = hudKeyListeners.indexOf(fn);
            if (idx >= 0) hudKeyListeners.splice(idx, 1);
          }
        },
        matchMedia: () => ({ matches: false }),
        requestAnimationFrame: (cb: (ts: number) => void) => {
          const id = hudRafId++;
          hudRafs.set(id, cb);
          return id;
        },
        cancelAnimationFrame: (id: number) => {
          hudRafs.delete(id);
        },
        getComputedStyle: (el: RealHudEl) => {
          // Mirror real src/ui/styles.css:1886-1889 & 2340-2343 where --reached sets visibility: hidden; opacity: 0
          // while keeping the cue mounted in DOM to avoid header reflow!
          const isReachedCue =
            el?.classList?.contains('nc-target-pop-scroll-cue--reached') ||
            el?.classList?.contains('nc-pact-pop-scroll-cue--reached');
          return {
            display: el?.style?.display || 'block',
            visibility: el?.style?.visibility || (isReachedCue ? 'hidden' : 'visible'),
            opacity: el?.style?.opacity || (isReachedCue ? '0' : '1'),
            overflowX: el?.style?.overflowX || 'visible',
            overflowY: el?.style?.overflowY || 'auto',
          };
        },
        HTMLElement: RealHudEl,
        HTMLButtonElement: RealHudEl,
        HTMLCanvasElement: RealHudEl,
      };
      hudWin.window = hudWin;
      prevG.document = hudDoc;
      prevG.window = hudWin;
      prevG.HTMLElement = RealHudEl;
      prevG.HTMLButtonElement = RealHudEl;
      prevG.HTMLCanvasElement = RealHudEl;
      prevG.requestAnimationFrame = hudWin.requestAnimationFrame;
      prevG.cancelAnimationFrame = hudWin.cancelAnimationFrame;

      // Install REAL PASSIVE_PROBE_SCRIPT alongside REAL mountHud!
      new Function('window', 'document', 'performance', 'console', PASSIVE_PROBE_SCRIPT)(
        hudWin,
        hudDoc,
        hudWin.performance,
        hudWin.console,
      );
      const realHud = mountHud(hudRoot as unknown as HTMLElement);
      try {
        const unlockedBossBattle = mkLiveBattleState([bossFront, escortBack], 'boss-front', 3, 3, 'boss-front', 6);
        const liveVm = projectRunStateToViewModel(unlockedBossBattle, { content: CONTENT_PACK });
        realHud.update(liveVm);

        // (a) [R138-Play-1] hud_fade (alpha=0.35): canToggleBattlePopoverAfterEntranceSkip('pact'|'target') === true,
        //     while direct togglePactPopover/toggleTargetPopover stays false until alpha reaches 1.
        realHud.setBattleHudAlpha?.(0.35);
        expect(realHud.canToggleBattlePopoverAfterEntranceSkip?.('pact')).toBe(true);
        expect(realHud.canToggleBattlePopoverAfterEntranceSkip?.('target')).toBe(true);
        expect(realHud.togglePactPopover?.()).toBe(false);
        expect(realHud.toggleTargetPopover?.()).toBe(false);
        realHud.setBattleHudAlpha?.(1);
        expect(realHud.togglePactPopover?.()).toBe(true);
        expect(realHud.togglePactPopover?.()).toBe(true); // closes cleanly
        expect(realHud.toggleTargetPopover?.()).toBe(true);
        expect(realHud.toggleTargetPopover?.()).toBe(true); // closes cleanly

        const realPactPop = hudRoot.querySelector('.nc-pact-popover')!;
        const realPactCue = hudRoot.querySelector('.nc-pact-pop-scroll-cue')!;
        const realTargetPop = hudRoot.querySelector('.nc-target-popover')!;
        const realTargetCue = hudRoot.querySelector('.nc-target-pop-scroll-cue')!;
        const realCoachStrip = hudRoot.querySelector('.nc-coach-strip');
        const realRelicPanel = hudRoot.querySelector('.nc-relic-panel');
        realPactPop.rectOverride = { left: 620, right: 940, top: 200, bottom: 330, width: 320, height: 130 };
        realPactCue.rectOverride = { left: 860, right: 920, top: 210, bottom: 226, width: 60, height: 16 };
        realTargetPop.rectOverride = { left: 620, right: 940, top: 100, bottom: 400, width: 320, height: 300 };
        realTargetCue.rectOverride = { left: 860, right: 920, top: 112, bottom: 128, width: 60, height: 16 };
        if (realCoachStrip) {
          realCoachStrip.rectOverride = { left: 804, right: 1262, top: 490, bottom: 580, width: 458, height: 90 };
        }
        if (realRelicPanel) {
          realRelicPanel.rectOverride = { left: 720, right: 1263, top: 594, bottom: 707, width: 543, height: 113 };
        }

        const flushHudRafs = () => {
          const jobs = Array.from(hudRafs.values());
          hudRafs.clear();
          for (const fn of jobs) fn(1016);
        };
        const keyMap: Record<string, string> = {
          KeyB: 'b',
          KeyT: 't',
          ArrowDown: 'ArrowDown',
          ArrowUp: 'ArrowUp',
          PageDown: 'PageDown',
          PageUp: 'PageUp',
          Escape: 'Escape',
        };
        const realHudPage = {
          pressKey: async (code: string) => {
            const ev = {
              code,
              key: keyMap[code] ?? code,
              target: hudDoc.activeElement ?? hudBody,
              preventDefault: () => {},
              stopPropagation: () => {},
            };
            for (const fn of [...hudKeyListeners]) fn(ev);
          },
          waitAnimationFrame: async () => {
            flushHudRafs();
          },
          evaluate: async <T,>(expr: string): Promise<T> =>
            new Function('window', 'document', 'HTMLElement', `return ${expr}`)(
              hudWin,
              hudDoc,
              RealHudEl,
            ) as T,
        } as unknown as CdpPage;

        // (b) Real mountHud + real PASSIVE_PROBE_SCRIPT: pact-keyboard-toggle + pact-overflow-keyboard-scroll (>6px) + target-overflow-keyboard-scroll
        realPactPop.scrollHeight = 280;
        realPactPop.clientHeight = 130;
        realTargetPop.scrollHeight = 460;
        realTargetPop.clientHeight = 300;
        const realRes = await inspectDeepLiveBattlePopovers(
          realHudPage,
          new Set(['pact-keyboard-toggle', 'pact-overflow-keyboard-scroll', 'target-overflow-keyboard-scroll']),
          { battleTurn: 1, livingEnemies: 2, isBoss: true },
        );
        expect(realRes.errors).toEqual([]);
        expect(realRes.failedCheckpoints).toEqual([]);
        expect(realRes.completedCheckpoints).toEqual([
          'target-overflow-keyboard-scroll',
          'pact-keyboard-toggle',
          'pact-overflow-keyboard-scroll',
        ]);
        expect(realRes.samplesByCheckpoint.some((s) => s.checkpoint === 'battle-popover:.nc-target-popover:overflow')).toBe(true);
        expect(realRes.samplesByCheckpoint.some((s) => s.checkpoint === 'battle-popover:.nc-target-popover:scrolled')).toBe(true);
        expect(realRes.samplesByCheckpoint.some((s) => s.checkpoint === 'battle-popover:.nc-pact-popover:overflow')).toBe(true);
        expect(realRes.samplesByCheckpoint.some((s) => s.checkpoint === 'battle-popover:.nc-pact-popover:scrolled')).toBe(true);
        expect(realRes.samplesByCheckpoint.every((s) => s.samples.length === 0)).toBe(true);

        // (c) [QA-R57-2] Real mountHud (78bffd29 R69-B8R [R139-Play-2]): diff=5 (135x130, > 2) activates cue & completes scroll;
        //     diff=2 (132x130, <= 2) stays non-overflowing clean fit with zero false error.
        realPactPop.scrollHeight = 135;
        realPactPop.clientHeight = 130;
        const realBoundary5 = await inspectDeepLiveBattlePopovers(
          realHudPage,
          new Set(['pact-overflow-keyboard-scroll']),
          { battleTurn: 1, livingEnemies: 2, isBoss: true },
        );
        expect(realBoundary5.errors).toEqual([]);
        expect(realBoundary5.failedCheckpoints).toEqual([]);
        expect(realBoundary5.completedCheckpoints).toEqual(['pact-overflow-keyboard-scroll']);

        realPactPop.scrollHeight = 132;
        realPactPop.clientHeight = 130;
        const realBoundary2 = await inspectDeepLiveBattlePopovers(
          realHudPage,
          new Set(['pact-overflow-keyboard-scroll']),
          { battleTurn: 1, livingEnemies: 2, isBoss: true },
        );
        expect(realBoundary2.errors).toEqual([]);
        expect(realBoundary2.failedCheckpoints).toEqual([]);
        expect(realBoundary2.completedCheckpoints).toEqual([]);

        // (d) [QA-R56-3] + [QA-R57-3] CSS-hidden scroll cue (opacity: 0) on REAL mountHud MUST fail closed in BOTH
        //     inspectDeepLiveBattlePopovers AND real PASSIVE_PROBE_SCRIPT samplesByCheckpoint!
        realPactPop.scrollHeight = 280;
        realPactPop.clientHeight = 130;
        realPactCue.style.opacity = '0';
        const hiddenPactCueRes = await inspectDeepLiveBattlePopovers(
          realHudPage,
          new Set(['pact-overflow-keyboard-scroll']),
          { battleTurn: 1, livingEnemies: 2, isBoss: true },
        );
        expect(hiddenPactCueRes.failedCheckpoints).toEqual(['pact-overflow-keyboard-scroll']);
        expect(
          hiddenPactCueRes.errors.some((e) => e.includes('initial overflowing pact popover missing expected scroll cue')),
        ).toBe(true);
        expect(
          hiddenPactCueRes.samplesByCheckpoint
            .flatMap((s) => s.samples)
            .some((s) => s.kind === 'pact_popover_overflow_uncued'),
        ).toBe(true);
        realPactCue.style.opacity = '1';

        realTargetCue.style.opacity = '0';
        const hiddenTargetCueRes = await inspectDeepLiveBattlePopovers(
          realHudPage,
          new Set(['target-overflow-keyboard-scroll']),
          { battleTurn: 1, livingEnemies: 2, isBoss: true },
        );
        expect(hiddenTargetCueRes.failedCheckpoints).toEqual(['target-overflow-keyboard-scroll']);
        expect(
          hiddenTargetCueRes.errors.some(
            (e) => e.includes('initial overflowing popover missing expected overflow cue state') && e.includes('cueVisible=false'),
          ),
        ).toBe(true);
        expect(
          hiddenTargetCueRes.samplesByCheckpoint
            .flatMap((s) => s.samples)
            .some((s) => s.kind === 'target_popover_overflow_cue_missing'),
        ).toBe(true);
        realTargetCue.style.opacity = '1';
      } finally {
        realHud.destroy();
      }
    } finally {
      prevG.document = savedGlobals.document;
      prevG.window = savedGlobals.window;
      prevG.HTMLElement = savedGlobals.HTMLElement;
      prevG.HTMLButtonElement = savedGlobals.HTMLButtonElement;
      prevG.HTMLCanvasElement = savedGlobals.HTMLCanvasElement;
      prevG.requestAnimationFrame = savedGlobals.requestAnimationFrame;
      prevG.cancelAnimationFrame = savedGlobals.cancelAnimationFrame;
    }

    // ── [QA-R56-4] Pure shouldCaptureFloor3SpecialRoomApproachShot predicate for Commit 208 3F 3x3 inlays ──
    const floor3ApproachFn = shouldCaptureFloor3SpecialRoomApproachShot;
    const mkF3Explore = (overrides: {
      readonly floor?: number;
      readonly phase?: RunState['phase'];
      readonly px?: number;
      readonly py?: number;
      readonly visibleTile?: { x: number; y: number } | null;
      readonly shrines?: readonly { id: string; pos: { x: number; y: number }; claimed: boolean }[];
      readonly sanctuaries?: readonly { id: string; pos: { x: number; y: number }; used: boolean }[];
      readonly vaults?: readonly { id: string; pos: { x: number; y: number }; opened: boolean }[];
      readonly altars?: readonly { id: string; pos: { x: number; y: number }; used: boolean }[];
      readonly eliteTrials?: readonly { id: string; pos: { x: number; y: number }; resolved: boolean }[];
      readonly encounters?: readonly { id: string; pos: { x: number; y: number }; resolved: boolean; tier: string }[];
      readonly pendingVaultId?: string | null;
    }): RunState => {
      const width = 12;
      const height = 12;
      const visible = Array.from({ length: width * height }, () => false);
      if (overrides.visibleTile) {
        visible[overrides.visibleTile.y * width + overrides.visibleTile.x] = true;
      }
      return {
        ...baseRun,
        floor: overrides.floor ?? 3,
        phase: overrides.phase ?? 'explore',
        vaultMode: true,
        altarMode: true,
        eliteTrialMode: true,
        sanctuaryMode: true,
        pendingVaultId: overrides.pendingVaultId ?? null,
        dungeon: {
          ...baseRun.dungeon,
          width,
          height,
          playerPos: { x: overrides.px ?? 4, y: overrides.py ?? 4 },
          visible,
          shrines: overrides.shrines ?? [],
          sanctuaries: overrides.sanctuaries ?? [],
          vaults: overrides.vaults ?? [],
          altars: overrides.altars ?? [],
          eliteTrials: overrides.eliteTrials ?? [],
          encounters: overrides.encounters ?? [],
        },
      } as unknown as RunState;
    };
    const clearDom: Partial<DomSnapshot> = {
      shrineOpen: false,
      sanctuaryOpen: false,
      vaultOpen: false,
      altarOpen: false,
      eliteTrialOpen: false,
      pactReplaceOpen: false,
      baseCampOpen: false,
      settlementOpen: false,
    };
    // All 6 framed 3F special-room markers trigger at Chebyshev distance 1..2 when visible & unresolved
    expect(floor3ApproachFn!(mkF3Explore({ visibleTile: { x: 6, y: 5 }, shrines: [{ id: 's1', pos: { x: 6, y: 5 }, claimed: false }] }), clearDom)).toBe(true);
    expect(floor3ApproachFn!(mkF3Explore({ visibleTile: { x: 5, y: 4 }, sanctuaries: [{ id: 'sc1', pos: { x: 5, y: 4 }, used: false }] }), clearDom)).toBe(true);
    expect(floor3ApproachFn!(mkF3Explore({ visibleTile: { x: 6, y: 6 }, vaults: [{ id: 'v1', pos: { x: 6, y: 6 }, opened: false }] }), clearDom)).toBe(true);
    expect(floor3ApproachFn!(mkF3Explore({ visibleTile: { x: 3, y: 4 }, altars: [{ id: 'a1', pos: { x: 3, y: 4 }, used: false }] }), clearDom)).toBe(true);
    expect(floor3ApproachFn!(mkF3Explore({ visibleTile: { x: 4, y: 2 }, eliteTrials: [{ id: 'e1', pos: { x: 4, y: 2 }, resolved: false }] }), clearDom)).toBe(true);
    expect(floor3ApproachFn!(mkF3Explore({ visibleTile: { x: 5, y: 6 }, encounters: [{ id: 'b1', pos: { x: 5, y: 6 }, resolved: false, tier: 'boss' }] }), clearDom)).toBe(true);
    // Negative controls: non-F3, battle, dom=null, modal open, pending offer, resolved/consumed, non-boss encounter, dist 0 / dist 3, hidden FoW
    expect(floor3ApproachFn!(mkF3Explore({ floor: 2, visibleTile: { x: 5, y: 4 }, shrines: [{ id: 's1', pos: { x: 5, y: 4 }, claimed: false }] }), clearDom)).toBe(false);
    expect(floor3ApproachFn!(mkF3Explore({ phase: 'battle', visibleTile: { x: 5, y: 4 }, shrines: [{ id: 's1', pos: { x: 5, y: 4 }, claimed: false }] }), clearDom)).toBe(false);
    expect(floor3ApproachFn!(mkF3Explore({ visibleTile: { x: 5, y: 4 }, shrines: [{ id: 's1', pos: { x: 5, y: 4 }, claimed: false }] }), null)).toBe(false);
    expect(floor3ApproachFn!(mkF3Explore({ visibleTile: { x: 5, y: 4 }, shrines: [{ id: 's1', pos: { x: 5, y: 4 }, claimed: false }] }), { ...clearDom, shrineOpen: true })).toBe(false);
    expect(
      floor3ApproachFn(
        mkF3Explore({
          visibleTile: { x: 5, y: 4 },
          vaults: [{ id: 'v1', pos: { x: 5, y: 4 }, opened: false }],
          pendingVaultId: 'v1',
        }),
        clearDom,
      ),
    ).toBe(false);
    expect(floor3ApproachFn!(mkF3Explore({ visibleTile: { x: 5, y: 4 }, shrines: [{ id: 's1', pos: { x: 5, y: 4 }, claimed: true }] }), clearDom)).toBe(false);
    expect(floor3ApproachFn!(mkF3Explore({ visibleTile: { x: 5, y: 4 }, encounters: [{ id: 'c1', pos: { x: 5, y: 4 }, resolved: false, tier: 'common' }] }), clearDom)).toBe(false);
    expect(floor3ApproachFn!(mkF3Explore({ visibleTile: { x: 4, y: 4 }, shrines: [{ id: 's1', pos: { x: 4, y: 4 }, claimed: false }] }), clearDom)).toBe(false);
    expect(floor3ApproachFn!(mkF3Explore({ visibleTile: { x: 7, y: 4 }, shrines: [{ id: 's1', pos: { x: 7, y: 4 }, claimed: false }] }), clearDom)).toBe(false);
    expect(floor3ApproachFn(mkF3Explore({ visibleTile: null, shrines: [{ id: 's1', pos: { x: 5, y: 4 }, claimed: false }] }), clearDom)).toBe(false);
    // [QA-R56-R2-2] Opt-in mode flags MUST require strict === true (undefined/--legacy MUST NOT fire!)
    const mkUndefinedModeF3 = (extraDungeon: Record<string, unknown>): RunState =>
      ({
        ...mkF3Explore({ visibleTile: { x: 5, y: 4 } }),
        vaultMode: undefined,
        altarMode: undefined,
        eliteTrialMode: undefined,
        sanctuaryMode: undefined,
        dungeon: {
          ...mkF3Explore({ visibleTile: { x: 5, y: 4 } }).dungeon,
          ...extraDungeon,
        },
      }) as unknown as RunState;
    expect(floor3ApproachFn(mkUndefinedModeF3({ vaults: [{ id: 'v1', pos: { x: 5, y: 4 }, opened: false }] }), clearDom)).toBe(false);
    expect(floor3ApproachFn(mkUndefinedModeF3({ altars: [{ id: 'a1', pos: { x: 5, y: 4 }, used: false }] }), clearDom)).toBe(false);
    expect(floor3ApproachFn(mkUndefinedModeF3({ eliteTrials: [{ id: 'e1', pos: { x: 5, y: 4 }, resolved: false }] }), clearDom)).toBe(false);
    expect(floor3ApproachFn(mkUndefinedModeF3({ sanctuaries: [{ id: 'sc1', pos: { x: 5, y: 4 }, used: false }] }), clearDom)).toBe(false);
    // Unconditional markers (boss & shrines) still fire when opt-in mode flags are undefined
    expect(floor3ApproachFn(mkUndefinedModeF3({ shrines: [{ id: 's1', pos: { x: 5, y: 4 }, claimed: false }] }), clearDom)).toBe(true);
    expect(floor3ApproachFn(mkUndefinedModeF3({ encounters: [{ id: 'b1', pos: { x: 5, y: 4 }, resolved: false, tier: 'boss' }] }), clearDom)).toBe(true);

    // ── [QA-R56-5] docs/PLAYTEST.md synced to Batch 10Y/10Z/11A with honest EXIT=1 disclosures & R86 caveat ──
    const r49PlaytestMd = fs.readFileSync(path.resolve(REPO_ROOT, 'docs/PLAYTEST.md'), 'utf8');
    expect(r49PlaytestMd).toContain('7517dd03');
    expect(r49PlaytestMd).toContain('50c2d635');
    expect(r49PlaytestMd).toContain('83eb1299');
    expect(r49PlaytestMd).toContain('305488e8-dirty');
    expect(r49PlaytestMd).toContain('r85-eee95209-m4-5seeds');
    expect(r49PlaytestMd).toContain('seed303');
    expect(r49PlaytestMd).toContain('seed505');
    expect(r49PlaytestMd).toContain('step=383');
    expect(r49PlaytestMd).toContain('r86b');
    expect(r49PlaytestMd).toContain('SUBPASS2_3X3_INLAY_VISIBLE_IN_FRAME: NO');
    expect(r49PlaytestMd).toContain('r87');

    // ── [QA-R56-6] (a) Throwing readUiLayoutOverflows MUST surface in desyncErrors (no silent catch {}) ──
    const throwShadow = createShadowRun(42, 5);
    const throwDom: DomSnapshot = {
      ready: true,
      floorBadgeText: `第 ${throwShadow.floor}/${throwShadow.maxFloors} 层`,
      floor: throwShadow.floor,
      maxFloors: throwShadow.maxFloors,
      stepCount: throwShadow.stats.stepsTaken,
      relicCount: throwShadow.relics.length,
      relicIds: throwShadow.relics.map((r) => r.id),
      codexPactedCount: throwShadow.codex.pactedSpeciesCount,
      minimapHidden: false,
      playerX: throwShadow.dungeon.playerPos.x,
      playerY: throwShadow.dungeon.playerPos.y,
      motionBtnText: '动画：完整',
      motionBtnTitle: '',
      motionAttr: 'full',
      osReducedMedia: false,
      bindingBarVisible: false,
      bindingTargetName: '',
      bindingChancePct: null,
      conditionPillState: 'hidden',
      battleChasePillVisible: false,
      baseCampOpen: false,
      shrineOpen: false,
      sanctuaryOpen: false,
      vaultOpen: false,
      altarOpen: false,
      eliteTrialOpen: false,
      pactReplaceOpen: false,
      settlementOpen: false,
      settlementOutcome: null,
      partySlots: throwShadow.party.members.map((m, idx) => ({
        index: idx,
        empty: false,
        active: idx === throwShadow.party.activeIndex,
        name: CONTENT_PACK.species.find((s) => s.id === m.speciesId)?.name ?? m.speciesId,
        hpText: `${m.hp}/${m.maxHp}`,
        hp: m.hp,
        maxHp: m.maxHp,
      })),
    };
    const throwingLayoutPage = {
      evaluate: async <T,>(expr: string): Promise<T> => {
        if (expr.includes('readUiLayoutOverflows')) {
          throw new Error('synthetic probe selector failure');
        }
        if (expr.includes('readDom')) return throwDom as unknown as T;
        if (expr.includes('getTelemetrySegment')) {
          return {
            errors: [],
            framePacing: {
              totalFrames: 60,
              medianMs: 16.67,
              effectiveHz: 60,
              maxFrameMs: 16.7,
              p95Ms: 16.7,
              p99Ms: 16.7,
              over20ms: 0,
              over33ms: 0,
              over50ms: 0,
              droppedFramesVsMedian: 0,
              maxExcessOverMedianMs: 0.03,
              bootFrames: 5,
              bootMaxFrameMs: 16.7,
            },
            longTasks: {
              supported: true,
              bootCount: 0,
              bootMaxMs: 0,
              gameplayCount: 0,
              gameplayMaxMs: 0,
              gameplayTotalMs: 0,
              totalCount: 0,
              maxDurationMs: 0,
            },
            battleEntries: [],
            resumeTimeoutCount: 0,
            rawFrames: {
              gameplayFrameDeltas: Array.from({ length: 60 }, () => 16.67),
              bootFrameDeltas: [],
            },
          } as unknown as T;
        }
        return true as unknown as T;
      },
      pressKey: async () => {},
      waitAnimationFrame: async () => {},
      captureScreenshot: async () => {},
      getCdpErrors: () => [],
      getCdpWarnings: () => [],
    } as unknown as CdpPage;
    vi.useFakeTimers();
    let throwRunSummary: Awaited<ReturnType<typeof playRunOnPage>>;
    try {
      const p = playRunOnPage({
        page: throwingLayoutPage,
        initialShadow: throwShadow,
        seed: 42,
        floors: 5,
        preset: 'normal',
        runLabel: 'r56-6-throw-layout',
        motionVerification: {
          preset: 'normal',
          passed: true,
          motionBtnText: '动画：完整',
          motionBtnTitle: '',
          motionAttr: 'full',
          osReducedMedia: false,
          notes: [],
        },
        stopAfterFloor: null,
        targetFloor: 1,
        maxSteps: 1,
        screenshotsDir: 'D:\\learn-data\\.tmp\\r56-6-unused',
      });
      await vi.advanceTimersByTimeAsync(150);
      throwRunSummary = await p;
    } finally {
      vi.useRealTimers();
    }
    expect(
      throwRunSummary.desyncErrors.some(
        (e) => e.includes('initial-explore') && e.includes('synthetic probe selector failure'),
      ),
    ).toBe(true);
    expect(
      throwRunSummary.desyncErrors.some(
        (e) => e.includes('final-dom') && e.includes('synthetic probe selector failure'),
      ),
    ).toBe(true);

    // ── [QA-R56-6] (b) strategy.ts finite floorHostility/enemy.hostility parity with liveAdapter.ts [AUD-10R-1 R3] ──
    for (const hostCase of [
      { label: 'NaN floorHostility', floorH: Number.NaN, enemyH: 10 },
      { label: 'NaN enemy.hostility', floorH: 8, enemyH: Number.NaN },
      { label: 'signed negative floorHostility + positive enemy.hostility', floorH: -10, enemyH: 24 },
    ]) {
      const altFoe = mkUnit('alt-host-foe', escortSpeciesId, 'back', {
        hp: 30,
        maxHp: 40,
        hostility: hostCase.enemyH,
      });
      const hostState = mkLiveBattleState([bossFront, altFoe], 'boss-front', 3, 3, 'boss-front', hostCase.floorH);
      const vmAlt = projectRunStateToViewModel(hostState, { content: CONTENT_PACK, selectedTargetIndex: 1 });
      const expectedPct = vmAlt.battle?.binding?.chancePct ?? null;
      expect(expectedPct, hostCase.label).not.toBeNull();
      const domAlt: DomSnapshot = {
        ...throwDom,
        floor: hostState.floor,
        floorBadgeText: `第 ${hostState.floor}/${hostState.maxFloors} 层`,
        minimapHidden: true,
        bindingBarVisible: true,
        bindingChancePct: expectedPct,
        bindingTargetName: vmAlt.battle?.binding?.targetName ?? '',
        partySlots: hostState.party.members.map((m, idx) => ({
          index: idx,
          empty: false,
          active: idx === hostState.party.activeIndex,
          name: CONTENT_PACK.species.find((s) => s.id === m.speciesId)?.name ?? m.speciesId,
          hpText: `${m.hp}/${m.maxHp}`,
          hp: m.hp,
          maxHp: m.maxHp,
        })),
      };
      expect(
        verifyDomMatchesShadow(domAlt, hostState, {
          checkCoords: false,
          checkBindingChance: true,
          selectedTargetIndex: 1,
        }),
        hostCase.label,
      ).toEqual([]);
    }
  });

  it('Case #39 (R50): multi-floor (2F-5F) Commit 208/209 3x3 inlay + revealed walkable secret room approach capture predicates & shots=ON-only wiring', async () => {
    const clearDom = {
      shrineOpen: false,
      sanctuaryOpen: false,
      vaultOpen: false,
      altarOpen: false,
      eliteTrialOpen: false,
      pactReplaceOpen: false,
      baseCampOpen: false,
      settlementOpen: false,
    };

    const mkExplore = (overrides: {
      readonly floor?: number;
      readonly phase?: RunState['phase'];
      readonly px?: number;
      readonly py?: number;
      readonly visibleTile?: { x: number; y: number } | null;
      readonly tileKindAtAnchor?: 'floor' | 'corridor' | 'stairs_down' | 'wall' | 'omit_tiles';
      readonly secretRoomMode?: unknown;
      readonly vaultMode?: unknown;
      readonly altarMode?: unknown;
      readonly sanctuaryMode?: unknown;
      readonly eliteTrialMode?: unknown;
      readonly shrines?: readonly { id: string; pos: { x: number; y: number }; claimed: boolean }[];
      readonly sanctuaries?: readonly { id: string; pos: { x: number; y: number }; used: boolean }[];
      readonly vaults?: readonly { id: string; pos: { x: number; y: number }; opened: boolean }[];
      readonly altars?: readonly { id: string; pos: { x: number; y: number }; used: boolean }[];
      readonly eliteTrials?: readonly { id: string; pos: { x: number; y: number }; resolved: boolean }[];
      readonly encounters?: readonly { id: string; pos: { x: number; y: number }; resolved: boolean; tier: string }[];
      readonly secretRooms?: readonly {
        id: string;
        crackedWallPos: { x: number; y: number };
        pos: { x: number; y: number };
        chamberTiles: readonly { x: number; y: number }[];
        kind: 'relic_cache';
        revealed: boolean;
        claimed: boolean;
      }[];
      readonly pendingVaultId?: string | null;
    }): RunState => {
      const width = 12;
      const height = 12;
      const visible = Array.from({ length: width * height }, () => false);
      if (overrides.visibleTile) {
        visible[overrides.visibleTile.y * width + overrides.visibleTile.x] = true;
      }
      const tiles =
        overrides.tileKindAtAnchor === 'omit_tiles'
          ? undefined
          : Array.from({ length: width * height }, () => 'floor' as 'floor' | 'corridor' | 'stairs_down' | 'wall');
      if (tiles && overrides.visibleTile && overrides.tileKindAtAnchor && overrides.tileKindAtAnchor !== 'omit_tiles') {
        tiles[overrides.visibleTile.y * width + overrides.visibleTile.x] = overrides.tileKindAtAnchor;
      }
      return {
        phase: overrides.phase ?? 'explore',
        floor: overrides.floor ?? 2,
        maxFloors: 5,
        vaultMode: overrides.vaultMode ?? true,
        altarMode: overrides.altarMode ?? true,
        sanctuaryMode: overrides.sanctuaryMode ?? true,
        eliteTrialMode: overrides.eliteTrialMode ?? true,
        secretRoomMode: overrides.secretRoomMode ?? true,
        pendingVaultId: overrides.pendingVaultId ?? null,
        dungeon: {
          width,
          height,
          playerPos: { x: overrides.px ?? 4, y: overrides.py ?? 4 },
          visible,
          tiles,
          shrines: overrides.shrines ?? [],
          sanctuaries: overrides.sanctuaries ?? [],
          vaults: overrides.vaults ?? [],
          altars: overrides.altars ?? [],
          eliteTrials: overrides.eliteTrials ?? [],
          encounters: overrides.encounters ?? [],
          secretRooms: overrides.secretRooms ?? [],
        },
      } as unknown as RunState;
    };

    const anchor = { x: 6, y: 4 }; // Chebyshev distance 2 from (4, 4)

    // 1. All 4 inlaid floors (2F, 3F, 4F, 5F) fire for Commit 208 (3F: 6 non-secret markers) &
    //    Commit 209 (2F/4F/5F: all 7 markers incl. revealed walkable secret room). ([QA-R57-1])
    for (const floor of [2, 3, 4, 5] as const) {
      const markers: { name: string; state: RunState }[] = [
        {
          name: 'boss',
          state: mkExplore({
            floor,
            visibleTile: anchor,
            encounters: [{ id: 'b1', pos: anchor, resolved: false, tier: 'boss' }],
          }),
        },
        {
          name: 'elite',
          state: mkExplore({
            floor,
            visibleTile: anchor,
            eliteTrials: [{ id: 'e1', pos: anchor, resolved: false }],
          }),
        },
        {
          name: 'vault',
          state: mkExplore({
            floor,
            visibleTile: anchor,
            vaults: [{ id: 'v1', pos: anchor, opened: false }],
          }),
        },
        {
          name: 'altar',
          state: mkExplore({
            floor,
            visibleTile: anchor,
            altars: [{ id: 'a1', pos: anchor, used: false }],
          }),
        },
        {
          name: 'sanctuary',
          state: mkExplore({
            floor,
            visibleTile: anchor,
            sanctuaries: [{ id: 's1', pos: anchor, used: false }],
          }),
        },
        {
          name: 'shrine',
          state: mkExplore({
            floor,
            visibleTile: anchor,
            shrines: [{ id: 'sh1', pos: anchor, claimed: false }],
          }),
        },
      ];
      if (floor !== 3) {
        markers.push({
          name: 'revealed_secret',
          state: mkExplore({
            floor,
            visibleTile: anchor,
            tileKindAtAnchor: 'floor',
            secretRooms: [
              {
                id: 'sec1',
                crackedWallPos: { x: 5, y: 4 },
                pos: anchor,
                chamberTiles: [anchor],
                kind: 'relic_cache',
                revealed: true,
                claimed: false,
              },
            ],
          }),
        });
      }
      for (const m of markers) {
        expect(
          shouldCaptureSpecialRoomInlayApproachShot(m.state, clearDom, floor),
          `floor=${floor} marker=${m.name}`,
        ).toBe(true);
        const otherFloor = floor === 5 ? 4 : floor + 1;
        expect(
          shouldCaptureSpecialRoomInlayApproachShot(m.state, clearDom, otherFloor),
          `mismatch floor=${floor} vs target=${otherFloor}`,
        ).toBe(false);
      }
    }

    // 2. [QA-R57-1] Floor 3 Commit 208 does NOT frame 'secret' rooms (only 2F/4F/5F Commit 209 does!),
    //    so f3Secret MUST return false across all 3 predicates, while F3 vault returns true.
    const f3Secret = mkExplore({
      floor: 3,
      visibleTile: anchor,
      tileKindAtAnchor: 'corridor',
      secretRooms: [
        {
          id: 'sec3',
          crackedWallPos: { x: 5, y: 4 },
          pos: anchor,
          chamberTiles: [anchor],
          kind: 'relic_cache',
          revealed: true,
          claimed: false,
        },
      ],
    });
    expect(shouldCaptureFloor3SpecialRoomApproachShot(f3Secret, clearDom)).toBe(false);
    expect(shouldCaptureSpecialRoomInlayApproachShot(f3Secret, clearDom, 3)).toBe(false);
    expect(shouldCaptureRevealedSecretRoomInlayApproachShot(f3Secret, clearDom)).toBe(false);
    expect(
      shouldCaptureFloor3SpecialRoomApproachShot(
        mkExplore({ floor: 3, visibleTile: anchor, vaults: [{ id: 'v3', pos: anchor, opened: false }] }),
        clearDom,
      ),
    ).toBe(true);
    expect(
      shouldCaptureFloor3SpecialRoomApproachShot(
        mkExplore({ floor: 2, visibleTile: anchor, vaults: [{ id: 'v2', pos: anchor, opened: false }] }),
        clearDom,
      ),
    ).toBe(false);

    // 3. Invalid targetFloor / 1F / 6F / non-integer rejected.
    const f1Vault = mkExplore({ floor: 1, visibleTile: anchor, vaults: [{ id: 'v1', pos: anchor, opened: false }] });
    expect(shouldCaptureSpecialRoomInlayApproachShot(f1Vault, clearDom, 1)).toBe(false);
    expect(shouldCaptureSpecialRoomInlayApproachShot(f1Vault, clearDom, 6)).toBe(false);
    expect(shouldCaptureSpecialRoomInlayApproachShot(f1Vault, clearDom, 2.5)).toBe(false);
    expect(shouldCaptureSpecialRoomInlayApproachShot(f1Vault, clearDom, Number.NaN)).toBe(false);

    // 4. Secret room zero-leak & walkable tile guards (both multi-floor and dedicated revealed-secret predicate).
    const mkSecretState = (opts: Parameters<typeof mkExplore>[0]) =>
      mkExplore({
        floor: 4,
        visibleTile: anchor,
        tileKindAtAnchor: 'floor',
        secretRooms: [
          {
            id: 'sec4',
            crackedWallPos: { x: 5, y: 4 },
            pos: anchor,
            chamberTiles: [anchor],
            kind: 'relic_cache',
            revealed: true,
            claimed: false,
          },
        ],
        ...opts,
      });

    expect(shouldCaptureRevealedSecretRoomInlayApproachShot(mkSecretState({ floor: 2 }), clearDom)).toBe(true);
    expect(shouldCaptureRevealedSecretRoomInlayApproachShot(mkSecretState({ floor: 5, tileKindAtAnchor: 'corridor' }), clearDom)).toBe(true);
    // [QA-R57-1] 'stairs_down' emits marker 'exit' (liveAdapter.ts:10966) and NEVER gets Commit 209 'secret' framing -> false!
    expect(shouldCaptureRevealedSecretRoomInlayApproachShot(mkSecretState({ floor: 5, tileKindAtAnchor: 'stairs_down' }), clearDom)).toBe(false);
    expect(shouldCaptureSpecialRoomInlayApproachShot(mkSecretState({ floor: 5, tileKindAtAnchor: 'stairs_down' }), clearDom, 5)).toBe(false);
    // 1F / 3F / 6F have no Commit 209 secret 3x3 inlay -> false
    expect(shouldCaptureRevealedSecretRoomInlayApproachShot(mkSecretState({ floor: 1 }), clearDom)).toBe(false);
    expect(shouldCaptureRevealedSecretRoomInlayApproachShot(mkSecretState({ floor: 3 }), clearDom)).toBe(false);
    expect(shouldCaptureRevealedSecretRoomInlayApproachShot(mkSecretState({ floor: 6 }), clearDom)).toBe(false);
    // Unrevealed secret room -> MUST stay false (zero leak!)
    const unrevealedSecret = mkSecretState({
      secretRooms: [
        {
          id: 'sec-hidden',
          crackedWallPos: { x: 5, y: 4 },
          pos: anchor,
          chamberTiles: [anchor],
          kind: 'relic_cache',
          revealed: false,
          claimed: false,
        },
      ],
    });
    expect(shouldCaptureSpecialRoomInlayApproachShot(unrevealedSecret, clearDom, 4)).toBe(false);
    expect(shouldCaptureRevealedSecretRoomInlayApproachShot(unrevealedSecret, clearDom)).toBe(false);
    // Claimed secret room -> false
    const claimedSecret = mkSecretState({
      secretRooms: [
        {
          id: 'sec-claimed',
          crackedWallPos: { x: 5, y: 4 },
          pos: anchor,
          chamberTiles: [anchor],
          kind: 'relic_cache',
          revealed: true,
          claimed: true,
        },
      ],
    });
    expect(shouldCaptureSpecialRoomInlayApproachShot(claimedSecret, clearDom, 4)).toBe(false);
    expect(shouldCaptureRevealedSecretRoomInlayApproachShot(claimedSecret, clearDom)).toBe(false);
    // Non-walkable 'wall' tile or missing tiles array -> false (matches Commit 209 walkable===true gate)
    expect(shouldCaptureSpecialRoomInlayApproachShot(mkSecretState({ tileKindAtAnchor: 'wall' }), clearDom, 4)).toBe(false);
    expect(shouldCaptureRevealedSecretRoomInlayApproachShot(mkSecretState({ tileKindAtAnchor: 'wall' }), clearDom)).toBe(false);
    expect(shouldCaptureSpecialRoomInlayApproachShot(mkSecretState({ tileKindAtAnchor: 'omit_tiles' }), clearDom, 4)).toBe(false);
    expect(shouldCaptureRevealedSecretRoomInlayApproachShot(mkSecretState({ tileKindAtAnchor: 'omit_tiles' }), clearDom)).toBe(false);
    // Strict secretRoomMode === true (rejects false, undefined, and truthy non-boolean 1)
    expect(shouldCaptureSpecialRoomInlayApproachShot(mkSecretState({ secretRoomMode: false }), clearDom, 4)).toBe(false);
    expect(shouldCaptureRevealedSecretRoomInlayApproachShot(mkSecretState({ secretRoomMode: 1 }), clearDom)).toBe(false);
    // Distance 0 or 3, non-visible, pending offer, or open modal -> false
    expect(shouldCaptureRevealedSecretRoomInlayApproachShot(mkSecretState({ px: 6, py: 4 }), clearDom)).toBe(false);
    expect(shouldCaptureRevealedSecretRoomInlayApproachShot(mkSecretState({ px: 3, py: 4 }), clearDom)).toBe(false);
    expect(shouldCaptureRevealedSecretRoomInlayApproachShot(mkSecretState({ visibleTile: null }), clearDom)).toBe(false);
    expect(
      shouldCaptureRevealedSecretRoomInlayApproachShot(
        mkSecretState({
          pendingVaultId: 'v-pending',
          vaults: [{ id: 'v-pending', pos: { x: 1, y: 1 }, opened: false }],
        }),
        clearDom,
      ),
    ).toBe(false);
    expect(shouldCaptureRevealedSecretRoomInlayApproachShot(mkSecretState({}), { ...clearDom, vaultOpen: true })).toBe(false);
    expect(shouldCaptureRevealedSecretRoomInlayApproachShot(mkSecretState({}), { ...clearDom, altarOpen: true })).toBe(false);
    expect(shouldCaptureRevealedSecretRoomInlayApproachShot(mkSecretState({}), { ...clearDom, settlementOpen: true })).toBe(false);

    // 5. End-to-end playRunOnPage shots=ON captures floor-2-inlay-approach & secret-room-inlay-approach once; shots=OFF captures 0.
    const liveRunState = createShadowRun(42, 5);
    const makeF2SecretRunState = (revealed: boolean): RunState => {
      const w = liveRunState.dungeon.width;
      const h = liveRunState.dungeon.height;
      const tiles = Array.from({ length: w * h }, () => 'floor' as 'floor' | 'corridor' | 'stairs_down' | 'wall');
      if (!revealed) {
        tiles[4 * w + 5] = 'wall';
      }
      return {
        ...liveRunState,
        phase: 'explore',
        floor: 2,
        secretRoomMode: true,
        vaultMode: true,
        dungeon: {
          ...liveRunState.dungeon,
          playerPos: { x: 4, y: 4 },
          stairsPos: { x: Math.min(w - 2, 10), y: Math.min(h - 2, 10) },
          tiles,
          visible: Array.from({ length: w * h }, () => true),
          explored: Array.from({ length: w * h }, () => true),
          secretRooms: [
            {
              id: 'r50-sec-f2',
              crackedWallPos: { x: 5, y: 4 },
              pos: { x: 6, y: 4 },
              chamberTiles: [{ x: 6, y: 4 }],
              kind: 'relic_cache',
              revealed,
              claimed: false,
            },
          ],
          encounters: [],
          shrines: [],
          sanctuaries: [],
          vaults: [],
          altars: [],
          eliteTrials: [],
        },
      };
    };

    const runWithShotDir = async (
      initialState: RunState,
      screenshotsDir: string | null,
      runLabel: string,
    ): Promise<string[]> => {
      const capturedPaths: string[] = [];
      let liveShadow: RunState = initialState;
      const mkDom = (): DomSnapshot => ({
        ready: true,
        floorBadgeText: `第 ${liveShadow.floor}/${liveShadow.maxFloors} 层`,
        floor: liveShadow.floor,
        maxFloors: liveShadow.maxFloors,
        stepCount: liveShadow.stats.stepsTaken,
        relicCount: liveShadow.relics.length,
        relicIds: liveShadow.relics.map((r) => r.id),
        codexPactedCount: liveShadow.codex.pactedSpeciesCount,
        minimapHidden: false,
        playerX: liveShadow.dungeon.playerPos.x,
        playerY: liveShadow.dungeon.playerPos.y,
        motionBtnText: '动画：完整',
        motionBtnTitle: '',
        motionAttr: 'full',
        osReducedMedia: false,
        bindingBarVisible: false,
        bindingTargetName: '',
        bindingChancePct: null,
        conditionPillState: 'hidden',
        battleChasePillVisible: false,
        baseCampOpen: false,
        shrineOpen: false,
        sanctuaryOpen: false,
        vaultOpen: false,
        altarOpen: false,
        eliteTrialOpen: false,
        pactReplaceOpen: false,
        settlementOpen: false,
        settlementOutcome: null,
        partySlots: liveShadow.party.members.map((m, idx) => ({
          index: idx,
          empty: false,
          active: idx === liveShadow.party.activeIndex,
          name: CONTENT_PACK.species.find((s) => s.id === m.speciesId)?.name ?? m.speciesId,
          hpText: `${m.hp}/${m.maxHp}`,
          hp: m.hp,
          maxHp: m.maxHp,
        })),
      });
      const fakePage = {
        evaluate: async <T,>(expr: string): Promise<T> => {
          if (expr.includes('readUiLayoutOverflows')) {
            return [] as unknown as T;
          }
          if (expr.includes('readDom')) return mkDom() as unknown as T;
          if (expr.includes('getTelemetrySegment')) {
            return {
              errors: [],
              framePacing: {
                totalFrames: 60,
                medianMs: 16.67,
                effectiveHz: 60,
                maxFrameMs: 16.7,
                p95Ms: 16.7,
                p99Ms: 16.7,
                over20ms: 0,
                over33ms: 0,
                over50ms: 0,
                droppedFramesVsMedian: 0,
                maxExcessOverMedianMs: 0.03,
                bootFrames: 5,
                bootMaxFrameMs: 16.7,
              },
              longTasks: {
                supported: true,
                bootCount: 0,
                bootMaxMs: 0,
                gameplayCount: 0,
                gameplayMaxMs: 0,
                gameplayTotalMs: 0,
                totalCount: 0,
                maxDurationMs: 0,
              },
              battleEntries: [],
              resumeTimeoutCount: 0,
              rawFrames: {
                gameplayFrameDeltas: Array.from({ length: 60 }, () => 16.67),
                bootFrameDeltas: [],
              },
            } as unknown as T;
          }
          return true as unknown as T;
        },
        pressKey: async (key: string) => {
          if (key === 'ArrowRight') liveShadow = stepShadow(liveShadow, { type: 'move', dir: 'right' });
          else if (key === 'ArrowLeft') liveShadow = stepShadow(liveShadow, { type: 'move', dir: 'left' });
          else if (key === 'ArrowDown') liveShadow = stepShadow(liveShadow, { type: 'move', dir: 'down' });
          else if (key === 'ArrowUp') liveShadow = stepShadow(liveShadow, { type: 'move', dir: 'up' });
        },
        waitAnimationFrame: async () => {},
        captureScreenshot: async (outPath: string) => {
          capturedPaths.push(outPath);
        },
        getCdpErrors: () => [],
        getCdpWarnings: () => [],
      } as unknown as CdpPage;
      vi.useFakeTimers();
      try {
        const p = playRunOnPage({
          page: fakePage,
          initialShadow: initialState,
          seed: 42,
          floors: 5,
          preset: 'normal',
          runLabel,
          motionVerification: {
            preset: 'normal',
            passed: true,
            motionBtnText: '动画：完整',
            motionBtnTitle: '',
            motionAttr: 'full',
            osReducedMedia: false,
            notes: [],
          },
          stopAfterFloor: null,
          targetFloor: 3,
          maxSteps: 1,
          screenshotsDir,
        });
        await vi.advanceTimersByTimeAsync(1000);
        await p;
      } finally {
        vi.useRealTimers();
      }
      return capturedPaths;
    };

    const alreadyRevealedF2 = makeF2SecretRunState(true);
    const shotsOffPaths = await runWithShotDir(alreadyRevealedF2, null, 'r50-shots-off');
    expect(shotsOffPaths).toEqual([]);
    const shotsOnPaths = await runWithShotDir(alreadyRevealedF2, 'D:\\learn-data\\.tmp\\r50-unused', 'r50-shots-on');
    expect(shotsOnPaths.some((p) => p.endsWith('r50-shots-on-floor-2-inlay-approach.png'))).toBe(true);
    expect(shotsOnPaths.some((p) => p.endsWith('r50-shots-on-secret-room-inlay-approach.png'))).toBe(true);

    // [QA-R57-1] Same-step dedup: when a cracked wall breaks on 2F, secret-room-revealed fires and MUST NOT
    // duplicate secret-room-inlay-approach OR floor-2-inlay-approach on that same frame (unless a non-secret special room is present).
    const unrevealedF2 = makeF2SecretRunState(false);
    const revealStepPaths = await runWithShotDir(unrevealedF2, 'D:\\learn-data\\.tmp\\r50-unused', 'r50-reveal-dedup');
    expect(revealStepPaths.some((p) => p.endsWith('r50-reveal-dedup-secret-room-revealed.png'))).toBe(true);
    expect(revealStepPaths.some((p) => p.endsWith('r50-reveal-dedup-secret-room-inlay-approach.png'))).toBe(false);
    expect(revealStepPaths.some((p) => p.endsWith('r50-reveal-dedup-floor-2-inlay-approach.png'))).toBe(false);

    // Non-secret special room (boss encounter at Chebyshev 2, lower explore priority than adjacent cracked wall)
    // on the same reveal step STILL captures floor-2-inlay-approach cleanly.
    const unrevealedF2WithBoss: RunState = {
      ...unrevealedF2,
      dungeon: {
        ...unrevealedF2.dungeon,
        encounters: [
          {
            id: 'r50-b2',
            pos: { x: 4, y: 2 },
            resolved: false,
            tier: 'boss',
            encounterId: 'boss_placeholder',
          } as unknown as RunState['dungeon']['encounters'][number],
        ],
      },
    };
    const revealWithBossPaths = await runWithShotDir(
      unrevealedF2WithBoss,
      'D:\\learn-data\\.tmp\\r50-unused',
      'r50-reveal-plus-boss',
    );
    expect(revealWithBossPaths.some((p) => p.endsWith('r50-reveal-plus-boss-secret-room-revealed.png'))).toBe(true);
    expect(revealWithBossPaths.some((p) => p.endsWith('r50-reveal-plus-boss-secret-room-inlay-approach.png'))).toBe(false);
    expect(revealWithBossPaths.some((p) => p.endsWith('r50-reveal-plus-boss-floor-2-inlay-approach.png'))).toBe(true);

    // 6. [QA-R57-2] probe.ts & playthrough.ts R69-B8R [R139-Play-2] threshold parity:
    //    (a) PASSIVE_PROBE_SCRIPT catches 3..6px overflow (sh=135, ch=130, st=0) on BOTH target & pact popovers,
    //        and ignores <=2px (sh=132, ch=130).
    const evalProbeForPopovers = (sh: number, ch: number, st: number) => {
      const mkPop = (cls: string, cueCls: string) => ({
        hidden: false,
        clientHeight: ch,
        scrollHeight: sh,
        scrollTop: st,
        classList: { contains: () => false },
        closest: () => null,
        getBoundingClientRect: () => ({ left: 100, top: 100, right: 420, bottom: 230, width: 320, height: ch }),
        querySelector: (sel: string) =>
          sel.includes(cueCls) || sel.includes('scroll-cue')
            ? {
                hidden: true,
                textContent: '',
                closest: () => null,
                getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
              }
            : null,
      });
      const targetPop = mkPop('nc-target-popover', 'nc-target-pop-scroll-cue');
      const pactPop = mkPop('nc-pact-popover', 'nc-pact-pop-scroll-cue');
      const doc = {
        documentElement: { clientWidth: 1280, clientHeight: 720 },
        querySelector: (sel: string) => {
          if (sel === '.nc-target-popover') return targetPop;
          if (sel === '.nc-pact-popover') return pactPop;
          return null;
        },
        querySelectorAll: () => [],
      };
      const win: Record<string, unknown> = {
        innerWidth: 1280,
        innerHeight: 720,
        document: doc,
        performance: { now: () => 1000 },
        console: { error: () => {}, warn: () => {} },
        addEventListener: () => {},
        requestAnimationFrame: () => 1,
        cancelAnimationFrame: () => {},
        getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1', overflowX: 'visible' }),
      };
      new Function('window', 'document', 'performance', 'console', PASSIVE_PROBE_SCRIPT)(
        win,
        doc,
        win.performance,
        win.console,
      );
      const probeObj = win.__ncPlaytestProbe as { readUiLayoutOverflows: () => readonly { kind: string }[] };
      return probeObj.readUiLayoutOverflows();
    };
    const diff5Probe = evalProbeForPopovers(135, 130, 0);
    expect(diff5Probe.some((s) => s.kind === 'target_popover_overflow_cue_missing')).toBe(true);
    expect(diff5Probe.some((s) => s.kind === 'pact_popover_overflow_uncued')).toBe(true);
    const diff2Probe = evalProbeForPopovers(132, 130, 0);
    expect(diff2Probe.some((s) => s.kind === 'target_popover_overflow_cue_missing')).toBe(false);
    expect(diff2Probe.some((s) => s.kind === 'pact_popover_overflow_uncued')).toBe(false);
    //    (b) bottomTol = Math.min(6, Math.max(2, Math.floor((sh - ch) * 0.5))):
    //        At sh=138, ch=130 -> bottomTol=4. At st=3, remaining=5 > 4 -> STILL overflowing above bottom -> MUST continue PageDown!
    const rem5AtDiff8 = evalProbeForPopovers(138, 130, 3);
    expect(rem5AtDiff8.some((s) => s.kind === 'target_popover_overflow_cue_missing')).toBe(true);
    expect(rem5AtDiff8.some((s) => s.kind === 'pact_popover_overflow_uncued')).toBe(true);
    const rem4AtDiff8 = evalProbeForPopovers(138, 130, 4);
    expect(rem4AtDiff8.some((s) => s.kind === 'target_popover_overflow_cue_missing')).toBe(false);
    expect(rem4AtDiff8.some((s) => s.kind === 'pact_popover_overflow_uncued')).toBe(false);

    //    (c) inspectDeepLiveBattlePopovers with sh=138, ch=130 (bottomTol=4), lineStep=3 (ArrowDown -> st=3, rem=5 > 4!):
    //        OLD hardcoded > 6 stopped early & falsely failed `--reached`; NEW bottomTol=4 presses PageDown & passes!
    const mkBottomTolPage = (mode: 'target' | 'pact') => {
      const popCls = mode === 'target' ? 'nc-target-popover' : 'nc-pact-popover';
      const cueCls = mode === 'target' ? 'nc-target-pop-scroll-cue' : 'nc-pact-pop-scroll-cue';
      const openKey = mode === 'target' ? 'KeyT' : 'KeyB';
      const keys: string[] = [];
      let hidden = true;
      let scrollTop = 0;
      const sh = 138;
      const ch = 130;
      const maxTop = sh - ch; // 8
      const bottomTol = Math.min(6, Math.max(2, Math.floor((sh - ch) * 0.5))); // 4
      const cueClasses = new Set<string>([cueCls]);
      const popClasses = new Set<string>([popCls]);
      let cueHidden = true;
      const sync = () => {
        if (sh - ch <= 2) {
          cueHidden = true;
          cueClasses.delete(`${cueCls}--reached`);
          popClasses.delete(`${popCls}--overflow`);
          return;
        }
        cueHidden = false;
        const atBottom = sh - scrollTop - ch <= bottomTol;
        if (atBottom) {
          cueClasses.add(`${cueCls}--reached`);
          popClasses.delete(`${popCls}--overflow`);
        } else {
          cueClasses.delete(`${cueCls}--reached`);
          popClasses.add(`${popCls}--overflow`);
        }
      };
      const cueEl = {
        get hidden() { return cueHidden; },
        get textContent() { return '↓ 滚'; },
        classList: { contains: (c: string) => cueClasses.has(c) },
        closest: () => null,
        getBoundingClientRect: () => ({ left: 100, top: 200, right: 200, bottom: 215, width: 100, height: 15 }),
      };
      const popEl = {
        get hidden() { return hidden; },
        get scrollHeight() { return sh; },
        get clientHeight() { return ch; },
        get scrollTop() { return scrollTop; },
        classList: { contains: (c: string) => popClasses.has(c) },
        closest: () => null,
        querySelector: (s: string) => (s.includes(cueCls) || s.includes('scroll-cue') ? cueEl : null),
        querySelectorAll: () => [],
        getBoundingClientRect: () => ({ left: 100, top: 100, right: 420, bottom: 230, width: 320, height: ch }),
      };
      const bodyEl = { blur: () => {} };
      const bindingBarEl = {
        hidden: false,
        closest: () => null,
        getBoundingClientRect: () => ({ left: 20, top: 600, right: 320, bottom: 660, width: 300, height: 60 }),
      };
      const doc = {
        body: bodyEl,
        activeElement: bodyEl,
        querySelector: (sel: string) => {
          if (sel === '.nc-binding-bar') return bindingBarEl;
          if (sel === `.${popCls}`) return popEl;
          if (sel === `.${popCls} .${cueCls}`) return cueEl;
          return null;
        },
        querySelectorAll: () => [],
      };
      const win = {
        innerWidth: 1280,
        innerHeight: 720,
        getComputedStyle: (el: unknown) =>
          el === cueEl && cueClasses.has(`${cueCls}--reached`)
            ? { display: 'block', visibility: 'hidden', opacity: '0' }
            : { display: 'block', visibility: 'visible', opacity: '1' },
        __ncPlaytestProbe: { readUiLayoutOverflows: () => [] },
      };
      const page = {
        pressKey: async (k: string) => {
          keys.push(k);
          if (k === openKey) {
            hidden = !hidden;
            scrollTop = 0;
            if (!hidden) sync();
          } else if (k === 'ArrowDown' && !hidden) {
            scrollTop = Math.min(maxTop, scrollTop + 3); // rem = 5 > bottomTol(4), <= 6!
            sync();
          } else if (k === 'PageDown' && !hidden) {
            scrollTop = Math.min(maxTop, scrollTop + 5); // rem = 0 <= 4
            sync();
          } else if (k === 'PageUp' && !hidden) {
            scrollTop = Math.max(0, scrollTop - 5); // rem = 5 > 4
            sync();
          } else if (k === 'Escape') {
            hidden = true;
          }
        },
        waitAnimationFrame: async () => {},
        evaluate: async <T,>(expr: string): Promise<T> =>
          new Function('window', 'document', 'HTMLElement', `return ${expr}`)(win, doc, Object) as T,
      } as unknown as CdpPage;
      return { page, keys };
    };
    const btTarget = mkBottomTolPage('target');
    const btTargetRes = await inspectDeepLiveBattlePopovers(
      btTarget.page,
      new Set(['target-overflow-keyboard-scroll']),
      { battleTurn: 1, livingEnemies: 1, isBoss: true },
    );
    expect(btTargetRes.errors).toEqual([]);
    expect(btTargetRes.completedCheckpoints).toEqual(['target-overflow-keyboard-scroll']);
    expect(btTarget.keys).toContain('PageDown');

    const btPact = mkBottomTolPage('pact');
    const btPactRes = await inspectDeepLiveBattlePopovers(
      btPact.page,
      new Set(['pact-overflow-keyboard-scroll']),
      { battleTurn: 1, livingEnemies: 1, isBoss: true },
    );
    expect(btPactRes.errors).toEqual([]);
    expect(btPactRes.completedCheckpoints).toEqual(['pact-overflow-keyboard-scroll']);
    expect(btPact.keys).toContain('PageDown');

    // 7. [QA-R57-4] strategy.ts pact weakness/hostility clamping & float64 overflow parity with 78bffd29 liveAdapter.ts [AUD-10Z-3]
    const baseBattleSeed = createShadowRun(42, 5);
    const foeSpeciesA = CONTENT_PACK.species[0]!;
    const foeSpeciesB = CONTENT_PACK.species[1]!;
    const mkEdgeUnit = (uid: string, speciesId: string, weakness: number, hostility: number) => ({
      uid,
      speciesId,
      name: speciesId,
      clan: CONTENT_PACK.species.find((s) => s.id === speciesId)?.clan ?? 'echo',
      element: CONTENT_PACK.species.find((s) => s.id === speciesId)?.element ?? 'fire',
      row: 'back' as const,
      hp: 30,
      maxHp: 40,
      shield: 0,
      maxShield: 0,
      atk: 10,
      def: 5,
      spd: 10,
      weakness,
      hostility,
      statuses: [],
      skills: [],
      aiIndex: 0,
      isElite: false,
      isBoss: false,
      broken: false,
    });
    for (const edge of [
      { label: 'weakness=6 clamped to 5', floorH: 0, enemyH: 0, weakness: 6 },
      { label: 'fractional floorH=0.8 + enemyH=0.8 individually floored', floorH: 0.8, enemyH: 0.8, weakness: 1 },
      { label: 'extreme float64 1e308 floorH & weakness no NaN', floorH: 1e308, enemyH: 0, weakness: 1e308 },
    ]) {
      const f0 = mkEdgeUnit('edge-f0', foeSpeciesA.id, 0, 0);
      const f1 = mkEdgeUnit('edge-f1', foeSpeciesB.id, edge.weakness, edge.enemyH);
      const edgeBattleState = {
        ...baseBattleSeed,
        phase: 'battle',
        floor: 2,
        floorHostility: edge.floorH,
        battle: {
          encounterId: 'edge-enc',
          turn: 1,
          isBoss: false,
          enemies: [f0, f1],
          pactTargetUid: 'edge-f0',
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: 0,
            chanceBp: 2500,
            breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
            bondCondition: null,
            conditionMet: true,
          },
          log: [],
        },
      } as unknown as RunState;
      const vmEdge = projectRunStateToViewModel(edgeBattleState, { content: CONTENT_PACK, selectedTargetIndex: 1 });
      const expectedPct = vmEdge.battle?.binding?.chancePct ?? null;
      expect(typeof expectedPct === 'number' && Number.isFinite(expectedPct), edge.label).toBe(true);
      const edgeDom: DomSnapshot = {
        ready: true,
        floorBadgeText: `第 ${edgeBattleState.floor}/${edgeBattleState.maxFloors} 层`,
        floor: edgeBattleState.floor,
        maxFloors: edgeBattleState.maxFloors,
        stepCount: edgeBattleState.stats.stepsTaken,
        relicCount: edgeBattleState.relics.length,
        relicIds: edgeBattleState.relics.map((r) => r.id),
        codexPactedCount: edgeBattleState.codex.pactedSpeciesCount,
        minimapHidden: true,
        playerX: edgeBattleState.dungeon.playerPos.x,
        playerY: edgeBattleState.dungeon.playerPos.y,
        motionBtnText: '动画：完整',
        motionBtnTitle: '',
        motionAttr: 'full',
        osReducedMedia: false,
        bindingBarVisible: true,
        bindingTargetName: vmEdge.battle?.binding?.targetName ?? '',
        bindingChancePct: expectedPct,
        conditionPillState: 'hidden',
        battleChasePillVisible: false,
        baseCampOpen: false,
        shrineOpen: false,
        sanctuaryOpen: false,
        vaultOpen: false,
        altarOpen: false,
        eliteTrialOpen: false,
        pactReplaceOpen: false,
        settlementOpen: false,
        settlementOutcome: null,
        partySlots: edgeBattleState.party.members.map((m, idx) => ({
          index: idx,
          empty: false,
          active: idx === edgeBattleState.party.activeIndex,
          name: CONTENT_PACK.species.find((s) => s.id === m.speciesId)?.name ?? m.speciesId,
          hpText: `${m.hp}/${m.maxHp}`,
          hp: m.hp,
          maxHp: m.maxHp,
        })),
      };
      expect(
        verifyDomMatchesShadow(edgeDom, edgeBattleState, {
          checkCoords: false,
          checkBindingChance: true,
          selectedTargetIndex: 1,
        }),
        edge.label,
      ).toEqual([]);
    }

    // 8. [QA-R57-5] Clean 60Hz subModalPerf (includeLayoutCheck: false), non-silent runInterPhaseLayoutCheck,
    //    and clean vs shots=ON caliber tag in formatBaseCampSubModalPerfLine.
    let layoutReadCalls = 0;
    const subModalOpen = new Set<string>();
    const cleanSubModalPage = {
      evaluate: async <T,>(expr: string): Promise<T> => {
        if (expr.includes('readUiLayoutOverflows')) {
          layoutReadCalls += 1;
          return [] as unknown as T;
        }
        if (expr.includes('__ncSubModalPerf')) {
          if (expr.includes('firstRafMs === null')) return false as unknown as T;
          if (expr.includes('state.cleanup')) {
            return {
              openWallMs: 14.2,
              firstRafMs: 15.1,
              keyAnchored: true,
              rafMeasured: true,
              longTasksSupported: true,
              longTasksCount: 1,
              longTasksMaxMs: 56.4,
            } as unknown as T;
          }
          return true as unknown as T;
        }
        for (const spec of BASECAMP_SUBMODAL_SPECS) {
          if (expr.includes(spec.selector)) {
            return subModalOpen.has(spec.selector) as unknown as T;
          }
        }
        return true as unknown as T;
      },
      pressKey: async (key: string) => {
        if (key === 'Escape') {
          subModalOpen.clear();
          return;
        }
        const spec = BASECAMP_SUBMODAL_SPECS.find((s) => s.key === key);
        if (spec) subModalOpen.add(spec.selector);
      },
      waitAnimationFrame: async () => {},
    } as unknown as CdpPage;
    const cleanSubModalRes = await inspectBaseCampSubModals(cleanSubModalPage, 'r57-5-clean', {
      includeLayoutCheck: false,
    });
    expect(layoutReadCalls).toBe(0);
    expect(cleanSubModalRes.samplesByCheckpoint).toEqual([]);
    expect(cleanSubModalRes.errors.some((e) => e.includes('cold-open had 1 LongTask(s)'))).toBe(true);

    const throwingInterPhasePage = {
      evaluate: async () => {
        throw new Error('inter-phase selector boom');
      },
    } as unknown as CdpPage;
    const interPhaseFailures = await runInterPhaseLayoutCheck(
      throwingInterPhasePage,
      'r57-5-camp',
      'basecamp-initial',
      true,
    );
    expect(
      interPhaseFailures.some(
        (msg) => msg.includes('r57-5-camp/basecamp-initial') && msg.includes('inter-phase selector boom'),
      ),
    ).toBe(true);
    expect(await runInterPhaseLayoutCheck(throwingInterPhasePage, 'r57-5-camp', 'basecamp-initial', false)).toEqual([]);

    const sampleSubMetrics = [
      {
        checkpoint: 'basecamp-codex' as const,
        selector: '.nc-codex-modal',
        openWallMs: 14.2,
        firstRafMs: 15.1,
        keyAnchored: true,
        rafMeasured: true,
        longTasksSupported: true,
        longTasksCount: 0,
        longTasksMaxMs: 0,
      },
    ];
    const cleanPerfLine = formatBaseCampSubModalPerfLine(sampleSubMetrics, { screenshotsEnabled: false });
    expect(cleanPerfLine).not.toBeNull();
    expect(cleanPerfLine!).not.toContain(SHOTS_ON_NON_COMPARABLE_TAG);
    const shotsPerfLine = formatBaseCampSubModalPerfLine(sampleSubMetrics, { screenshotsEnabled: true });
    expect(shotsPerfLine!).toContain(SHOTS_ON_NON_COMPARABLE_TAG);

    // 9. [QA-R57-6] docs/PLAYTEST.md synced to 78bffd29 (Batch 11F) + unambiguous file/test counts + R50/Case #39 + closure of [QA-Vis-EliteTrialLeaveNoteDividerSubpixel].
    const r50PlaytestMd = fs.readFileSync(path.resolve(REPO_ROOT, 'docs/PLAYTEST.md'), 'utf8');
    expect(r50PlaytestMd).toContain('78bffd29');
    expect(r50PlaytestMd).toContain('bde07854');
    expect(r50PlaytestMd).toContain('62481183');
    expect(r50PlaytestMd).toContain('#39');
    expect(r50PlaytestMd).toContain('tests/regression/ 16 文件');
    expect(r50PlaytestMd).toContain('QA-Vis-EliteTrialLeaveNoteDividerSubpixel');
  });

  it('Case #40 (R51): Core R144 [AUD-11G-7] resolveBattleTargetPactUnlockState & [AUD-11G-5] strategy.ts single-read TOCTOU & hostile getter fail-closed guards', () => {
    // 1. [AUD-11G-7] resolveBattleTargetPactUnlockState MUST read battle.enemies, battle.pactTargetUid,
    //    each enemy.hp / enemy.uid, and battle.bossState.{bossUid,phase,maxPhases} AT MOST ONCE
    //    and never throw on hostile flipping/throwing getters!
    const counts = {
      enemies: 0,
      pactTargetUid: 0,
      bossState: 0,
      bossUid: 0,
      phase: 0,
      maxPhases: 0,
      escortHp: 0,
      escortUid: 0,
      bossHp: 0,
      bossUidOnEnemy: 0,
    };
    const escortHostile = {};
    Object.defineProperties(escortHostile, {
      hp: {
        enumerable: true,
        get() {
          counts.escortHp += 1;
          if (counts.escortHp > 1) throw new TypeError('TOCTOU escort.hp re-read');
          return 40;
        },
      },
      uid: {
        enumerable: true,
        get() {
          counts.escortUid += 1;
          if (counts.escortUid > 1) throw new TypeError('TOCTOU escort.uid re-read');
          return 'escort-1';
        },
      },
    });
    const bossHostile = {};
    Object.defineProperties(bossHostile, {
      hp: {
        enumerable: true,
        get() {
          counts.bossHp += 1;
          if (counts.bossHp > 1) throw new TypeError('TOCTOU boss.hp re-read');
          return 120;
        },
      },
      uid: {
        enumerable: true,
        get() {
          counts.bossUidOnEnemy += 1;
          if (counts.bossUidOnEnemy > 1) throw new TypeError('TOCTOU boss.uid re-read');
          return 'boss-locked';
        },
      },
    });
    const bossStateHostile = {};
    Object.defineProperties(bossStateHostile, {
      bossUid: {
        enumerable: true,
        get() {
          counts.bossUid += 1;
          if (counts.bossUid > 1) throw new TypeError('TOCTOU bossState.bossUid re-read');
          return 'boss-locked';
        },
      },
      phase: {
        enumerable: true,
        get() {
          counts.phase += 1;
          if (counts.phase > 1) throw new TypeError('TOCTOU bossState.phase re-read');
          return 1;
        },
      },
      maxPhases: {
        enumerable: true,
        get() {
          counts.maxPhases += 1;
          if (counts.maxPhases > 1) throw new TypeError('TOCTOU bossState.maxPhases re-read');
          return 3;
        },
      },
    });
    const hostileBattle = {};
    Object.defineProperties(hostileBattle, {
      enemies: {
        enumerable: true,
        get() {
          counts.enemies += 1;
          if (counts.enemies > 1) throw new TypeError('TOCTOU battle.enemies re-read');
          return [escortHostile, bossHostile];
        },
      },
      pactTargetUid: {
        enumerable: true,
        get() {
          counts.pactTargetUid += 1;
          if (counts.pactTargetUid > 1) throw new TypeError('TOCTOU battle.pactTargetUid re-read');
          return 'boss-locked';
        },
      },
      bossState: {
        enumerable: true,
        get() {
          counts.bossState += 1;
          if (counts.bossState > 1) throw new TypeError('TOCTOU battle.bossState re-read');
          return bossStateHostile;
        },
      },
    });

    const lockedRes = resolveBattleTargetPactUnlockState(hostileBattle as unknown as RunState['battle']);
    expect(lockedRes).toEqual({ unlocked: false, targetUid: 'boss-locked' });
    expect(counts.enemies).toBe(1);
    expect(counts.pactTargetUid).toBe(1);
    expect(counts.bossState).toBe(1);
    expect(counts.bossUid).toBe(1);
    expect(counts.phase).toBe(1);
    expect(counts.maxPhases).toBe(1);
    expect(counts.escortHp).toBeLessThanOrEqual(1);
    expect(counts.escortUid).toBeLessThanOrEqual(1);
    expect(counts.bossHp).toBe(1);
    expect(counts.bossUidOnEnemy).toBe(1);

    // Throwing getters fail closed without uncaught TypeError
    const throwingBattle = {};
    Object.defineProperty(throwingBattle, 'enemies', {
      get() {
        throw new TypeError('exploding battle.enemies');
      },
    });
    expect(resolveBattleTargetPactUnlockState(throwingBattle as unknown as RunState['battle'])).toEqual({
      unlocked: false,
      targetUid: null,
    });

    const throwingBossStateBattle = {
      enemies: [{ hp: 50, uid: 'foe-a' }],
      pactTargetUid: 'foe-a',
      get bossState() {
        throw new TypeError('exploding bossState');
      },
    };
    expect(
      resolveBattleTargetPactUnlockState(throwingBossStateBattle as unknown as RunState['battle']),
    ).toEqual({ unlocked: true, targetUid: 'foe-a' });

    // 2. [AUD-11G-5] strategy.ts pact factor computation single-read TOCTOU guard on floorHostility,
    //    enemy.hostility, enemy.weakness, battle.pactTargetUid, and battle.pactFactors!
    const seedRun = createShadowRun(42, 5);
    const spA = CONTENT_PACK.species[0]!;
    const spB = CONTENT_PACK.species[1]!;
    const sCounts = { floorH: 0, enemyH: 0, weakness: 0, pactUid: 0, pactFactors: 0 };
    const foe0 = {
      uid: 's-foe-0',
      speciesId: spA.id,
      name: spA.name,
      clan: spA.clan,
      element: spA.element,
      row: 'front' as const,
      hp: 30,
      maxHp: 40,
      shield: 0,
      maxShield: 0,
      atk: 10,
      def: 5,
      spd: 10,
      weakness: 0,
      hostility: 0,
      statuses: [],
      skills: [],
      aiIndex: 0,
      isElite: false,
      isBoss: false,
      broken: false,
    };
    const foe1: Record<string, unknown> = {
      ...foe0,
      uid: 's-foe-1',
      speciesId: spB.id,
      name: spB.name,
      clan: spB.clan,
      element: spB.element,
      row: 'back',
    };
    Object.defineProperties(foe1, {
      hostility: {
        enumerable: true,
        get() {
          sCounts.enemyH += 1;
          if (sCounts.enemyH > 1) throw new TypeError('TOCTOU enemy.hostility re-read');
          return 12;
        },
      },
      weakness: {
        enumerable: true,
        get() {
          sCounts.weakness += 1;
          if (sCounts.weakness > 1) throw new TypeError('TOCTOU enemy.weakness re-read');
          return 2;
        },
      },
    });
    const toctouBattle: Record<string, unknown> = {
      encounterId: 'toctou-enc',
      turn: 1,
      isBoss: false,
      enemies: [foe0, foe1],
      log: [],
    };
    Object.defineProperties(toctouBattle, {
      pactTargetUid: {
        enumerable: true,
        get() {
          sCounts.pactUid += 1;
          if (sCounts.pactUid > 1) throw new TypeError('TOCTOU battle.pactTargetUid re-read');
          return 's-foe-0';
        },
      },
      pactFactors: {
        enumerable: true,
        get() {
          sCounts.pactFactors += 1;
          if (sCounts.pactFactors > 1) throw new TypeError('TOCTOU battle.pactFactors re-read');
          return {
            weakness: 0,
            sameClanCount: 0,
            hostility: 0,
            chanceBp: 2500,
            breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
            bondCondition: null,
            conditionMet: true,
          };
        },
      },
    });
    const toctouState: Record<string, unknown> = {
      ...seedRun,
      phase: 'battle',
      floor: 2,
      battle: toctouBattle,
    };
    Object.defineProperty(toctouState, 'floorHostility', {
      enumerable: true,
      get() {
        sCounts.floorH += 1;
        if (sCounts.floorH > 1) throw new TypeError('TOCTOU state.floorHostility re-read');
        return 6;
      },
    });
    const vmRefState = {
      ...seedRun,
      phase: 'battle' as const,
      floor: 2,
      floorHostility: 6,
      battle: {
        encounterId: 'toctou-enc',
        turn: 1,
        isBoss: false,
        enemies: [foe0, { ...foe0, uid: 's-foe-1', speciesId: spB.id, name: spB.name, clan: spB.clan, element: spB.element, row: 'back' as const, hostility: 12, weakness: 2 }],
        pactTargetUid: 's-foe-0',
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 0,
          chanceBp: 2500,
          breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
          bondCondition: null,
          conditionMet: true,
        },
        log: [],
      },
    } as unknown as RunState;
    const expectedVm = projectRunStateToViewModel(vmRefState, { content: CONTENT_PACK, selectedTargetIndex: 1 });
    const toctouDom: DomSnapshot = {
      ready: true,
      floorBadgeText: `第 ${seedRun.floor}/${seedRun.maxFloors} 层`,
      floor: 2,
      maxFloors: seedRun.maxFloors,
      stepCount: seedRun.stats.stepsTaken,
      relicCount: seedRun.relics.length,
      relicIds: seedRun.relics.map((r) => r.id),
      codexPactedCount: seedRun.codex.pactedSpeciesCount,
      minimapHidden: true,
      playerX: seedRun.dungeon.playerPos.x,
      playerY: seedRun.dungeon.playerPos.y,
      motionBtnText: '动画：完整',
      motionBtnTitle: '',
      motionAttr: 'full',
      osReducedMedia: false,
      bindingBarVisible: true,
      bindingTargetName: expectedVm.battle?.binding?.targetName ?? '',
      bindingChancePct: expectedVm.battle?.binding?.chancePct ?? null,
      conditionPillState: 'hidden',
      battleChasePillVisible: false,
      baseCampOpen: false,
      shrineOpen: false,
      sanctuaryOpen: false,
      vaultOpen: false,
      altarOpen: false,
      eliteTrialOpen: false,
      pactReplaceOpen: false,
      settlementOpen: false,
      settlementOutcome: null,
      partySlots: seedRun.party.members.map((m, idx) => ({
        index: idx,
        empty: false,
        active: idx === seedRun.party.activeIndex,
        name: CONTENT_PACK.species.find((s) => s.id === m.speciesId)?.name ?? m.speciesId,
        hpText: `${m.hp}/${m.maxHp}`,
        hp: m.hp,
        maxHp: m.maxHp,
      })),
    };
    // Match floorBadgeText to floor 2
    const toctouDomF2: DomSnapshot = { ...toctouDom, floorBadgeText: `第 2/${seedRun.maxFloors} 层` };
    expect(
      verifyDomMatchesShadow(toctouDomF2, toctouState as unknown as RunState, {
        checkCoords: false,
        checkBindingChance: true,
        selectedTargetIndex: 1,
      }),
    ).toEqual([]);
    expect(sCounts.floorH).toBe(1);
    expect(sCounts.enemyH).toBe(1);
    expect(sCounts.weakness).toBe(1);
    expect(sCounts.pactUid).toBe(1);
    expect(sCounts.pactFactors).toBeLessThanOrEqual(1);

    // 2b. [R58 R2 P1-1 | Core R144 AUD-11G-5] Boss-battle single-read TOCTOU across
    // verifyDomMatchesShadow -> resolveDefaultPactTarget / computeEffectivePactFactorsForTarget /
    // isBossTargetEnemy / isBossPhaseLockedForTarget / isSameEnemy (cached, [Tab]-uncached, & blank pactTargetUid)
    for (const mode of ['cached-boss', 'tab-uncached-boss', 'blank-pact-uncached-boss'] as const) {
      const bCounts = {
        enemies: 0,
        bossState: 0,
        bossUid: 0,
        phase: 0,
        maxPhases: 0,
        pactUid: 0,
        pactFactors: 0,
        bossEnemyUid: 0,
        escortEnemyUid: 0,
        floorH: 0,
        enemyH: 0,
        weakness: 0,
      };
      const escortRec: Record<string, unknown> = {
        ...foe0,
        speciesId: spA.id,
        name: spA.name,
        clan: spA.clan,
        element: spA.element,
        row: 'front',
        hp: 40,
        maxHp: 40,
      };
      Object.defineProperty(escortRec, 'uid', {
        enumerable: true,
        get() {
          bCounts.escortEnemyUid += 1;
          if (bCounts.escortEnemyUid > 1) throw new TypeError(`TOCTOU [${mode}] escort.uid re-read (${bCounts.escortEnemyUid})`);
          return 'escort-1';
        },
      });
      const bossRec: Record<string, unknown> = {
        ...foe0,
        speciesId: spB.id,
        name: spB.name,
        clan: spB.clan,
        element: spB.element,
        row: 'back',
        hp: 120,
        maxHp: 120,
      };
      Object.defineProperty(bossRec, 'uid', {
        enumerable: true,
        get() {
          bCounts.bossEnemyUid += 1;
          if (bCounts.bossEnemyUid > 1) throw new TypeError(`TOCTOU [${mode}] boss.uid re-read (${bCounts.bossEnemyUid})`);
          return 'boss-1';
        },
      });
      Object.defineProperty(bossRec, 'hostility', {
        enumerable: true,
        get() {
          bCounts.enemyH += 1;
          if (bCounts.enemyH > 1) throw new TypeError(`TOCTOU [${mode}] boss.hostility re-read`);
          return 10;
        },
      });
      Object.defineProperty(bossRec, 'weakness', {
        enumerable: true,
        get() {
          bCounts.weakness += 1;
          if (bCounts.weakness > 1) throw new TypeError(`TOCTOU [${mode}] boss.weakness re-read`);
          return 2;
        },
      });
      const bossStateObj: Record<string, unknown> = {};
      Object.defineProperties(bossStateObj, {
        bossUid: {
          enumerable: true,
          get() {
            bCounts.bossUid += 1;
            if (bCounts.bossUid > 1) throw new TypeError(`TOCTOU [${mode}] bossState.bossUid re-read (${bCounts.bossUid})`);
            return 'boss-1';
          },
        },
        phase: {
          enumerable: true,
          get() {
            bCounts.phase += 1;
            if (bCounts.phase > 1) throw new TypeError(`TOCTOU [${mode}] bossState.phase re-read (${bCounts.phase})`);
            return 1;
          },
        },
        maxPhases: {
          enumerable: true,
          get() {
            bCounts.maxPhases += 1;
            if (bCounts.maxPhases > 1) throw new TypeError(`TOCTOU [${mode}] bossState.maxPhases re-read (${bCounts.maxPhases})`);
            return 2;
          },
        },
      });
      const enemyList = mode === 'blank-pact-uncached-boss' ? [bossRec, escortRec] : [escortRec, bossRec];
      const bossBattle: Record<string, unknown> = {
        encounterId: `toctou-${mode}`,
        turn: 1,
        isBoss: true,
        enemyShieldBroken: false,
        brokenEnemyUids: [],
        enemyAdvantageHits: 0,
        enemyAdvantageHitsByUid: {},
        log: [],
      };
      Object.defineProperties(bossBattle, {
        enemies: {
          enumerable: true,
          get() {
            bCounts.enemies += 1;
            if (bCounts.enemies > 1) throw new TypeError(`TOCTOU [${mode}] battle.enemies re-read (${bCounts.enemies})`);
            return enemyList;
          },
        },
        bossState: {
          enumerable: true,
          get() {
            bCounts.bossState += 1;
            if (bCounts.bossState > 1) throw new TypeError(`TOCTOU [${mode}] battle.bossState re-read (${bCounts.bossState})`);
            return bossStateObj;
          },
        },
        pactTargetUid: {
          enumerable: true,
          get() {
            bCounts.pactUid += 1;
            if (bCounts.pactUid > 1) throw new TypeError(`TOCTOU [${mode}] battle.pactTargetUid re-read (${bCounts.pactUid})`);
            return mode === 'cached-boss' ? 'boss-1' : mode === 'tab-uncached-boss' ? 'escort-1' : '';
          },
        },
        pactFactors: {
          enumerable: true,
          get() {
            bCounts.pactFactors += 1;
            if (bCounts.pactFactors > 1) throw new TypeError(`TOCTOU [${mode}] battle.pactFactors re-read (${bCounts.pactFactors})`);
            if (mode === 'blank-pact-uncached-boss') return null;
            return {
              weakness: 2,
              sameClanCount: 0,
              hostility: 16,
              chanceBp: 3300,
              breakdown: { baseBp: 2500, weaknessBp: 1600, sameClanBp: 0, hostilityPenaltyBp: 800 },
              bondCondition: { kind: 'shield_broken' as const },
              conditionMet: true,
            };
          },
        },
      });
      const bossStateRun: Record<string, unknown> = {
        ...seedRun,
        phase: 'battle',
        floor: 3,
        battle: bossBattle,
      };
      Object.defineProperty(bossStateRun, 'floorHostility', {
        enumerable: true,
        get() {
          bCounts.floorH += 1;
          if (bCounts.floorH > 1) throw new TypeError(`TOCTOU [${mode}] state.floorHostility re-read`);
          return 6;
        },
      });
      const plainEscort = { ...foe0, uid: 'escort-1', speciesId: spA.id, name: spA.name, clan: spA.clan, element: spA.element, row: 'front' as const, hp: 40, maxHp: 40 };
      const plainBoss = { ...foe0, uid: 'boss-1', speciesId: spB.id, name: spB.name, clan: spB.clan, element: spB.element, row: 'back' as const, hp: 120, maxHp: 120, hostility: 10, weakness: 2 };
      const refBossState = {
        ...seedRun,
        phase: 'battle' as const,
        floor: 3,
        floorHostility: 6,
        battle: {
          encounterId: `toctou-${mode}`,
          turn: 1,
          isBoss: true,
          enemies: mode === 'blank-pact-uncached-boss' ? [plainBoss, plainEscort] : [plainEscort, plainBoss],
          bossState: { bossUid: 'boss-1', phase: 1, maxPhases: 2 },
          pactTargetUid: mode === 'cached-boss' ? 'boss-1' : 'escort-1',
          pactFactors: {
            weakness: 2,
            sameClanCount: 0,
            hostility: 16,
            chanceBp: 3300,
            breakdown: { baseBp: 2500, weaknessBp: 1600, sameClanBp: 0, hostilityPenaltyBp: 800 },
            bondCondition: { kind: 'shield_broken' as const },
            conditionMet: true,
          },
          enemyShieldBroken: false,
          brokenEnemyUids: [],
          enemyAdvantageHits: 0,
          enemyAdvantageHitsByUid: {},
          log: [],
        },
      } as unknown as RunState;
      const selIdx = mode === 'tab-uncached-boss' ? 1 : undefined;
      const vmSelIdx = mode === 'tab-uncached-boss' ? 1 : mode === 'blank-pact-uncached-boss' ? 0 : undefined;
      const refVm = projectRunStateToViewModel(refBossState, {
        content: CONTENT_PACK,
        ...(vmSelIdx !== undefined ? { selectedTargetIndex: vmSelIdx } : {}),
      });
      const bossDom: DomSnapshot = {
        ...toctouDom,
        floor: 3,
        floorBadgeText: `第 3/${seedRun.maxFloors} 层`,
        bindingTargetName: refVm.battle?.binding?.targetName ?? spB.name,
        bindingChancePct: mode === 'cached-boss' ? 33 : (refVm.battle?.binding?.chancePct ?? null),
        conditionPillState: 'unmet', // Phase 1/2 boss is phase-locked -> always 'unmet'
      };
      expect(
        verifyDomMatchesShadow(bossDom, bossStateRun as unknown as RunState, {
          checkCoords: false,
          checkBindingChance: true,
          ...(selIdx !== undefined ? { selectedTargetIndex: selIdx } : {}),
        }),
        `expected zero DOM mismatch in [${mode}]`,
      ).toEqual([]);
      expect(bCounts.enemies, `[${mode}] battle.enemies`).toBe(1);
      expect(bCounts.bossState, `[${mode}] battle.bossState`).toBe(1);
      expect(bCounts.bossUid, `[${mode}] bossState.bossUid`).toBe(1);
      expect(bCounts.phase, `[${mode}] bossState.phase`).toBe(1);
      expect(bCounts.maxPhases, `[${mode}] bossState.maxPhases`).toBe(1);
      expect(bCounts.pactUid, `[${mode}] battle.pactTargetUid`).toBe(1);
      expect(bCounts.bossEnemyUid, `[${mode}] boss.uid`).toBeLessThanOrEqual(1);
      expect(bCounts.escortEnemyUid, `[${mode}] escort.uid`).toBeLessThanOrEqual(1);
      expect(bCounts.pactFactors, `[${mode}] battle.pactFactors`).toBeLessThanOrEqual(1);
    }

    // 3. [QA-R58-1][P1] Sub-0.5ms / subnormal medianMs Hz fabrication & corrupt battle#N/seg Hz fail-closed
    expect(effectiveHzFromMedianMs(0.5)).toBe(0);
    expect(effectiveHzFromMedianMs(0.2)).toBe(0);
    expect(effectiveHzFromMedianMs(1e-310)).toBe(0);
    expect(resolveEffectiveMeasuredHz({ medianMs: 0.2, effectiveHz: 0 })).toBe(0);
    expect(resolveEffectiveMeasuredHz({ medianMs: 1e-310, effectiveHz: 60 })).toBe(0);
    expect(resolveEffectiveMeasuredHz({ medianMs: 16.67, effectiveHz: 60 })).toBe(60);

    const corruptSegRun = {
      runLabel: 'r58-corrupt-seg',
      framePacing: { medianMs: 16.67, effectiveHz: 60 },
      battleEntries: [
        {
          battleIndex: 1,
          frameCount: 12,
          medianMs: 16.67,
          effectiveHz: 60,
          segmentMedianMs: 0,
          segmentEffectiveHz: 60,
        },
        {
          battleIndex: 2,
          frameCount: 12,
          medianMs: 16.67,
          effectiveHz: 60,
          segmentMedianMs: Number.NaN,
          segmentEffectiveHz: 60,
        },
        {
          battleIndex: 3,
          frameCount: 12,
          medianMs: 16.67,
          effectiveHz: 60,
          // legacy omission: both undefined -> still omitted cleanly
        },
      ],
    } as unknown as Parameters<typeof collectSuiteHzSamples>[0][number];
    const corruptSuiteSamples = collectSuiteHzSamples([corruptSegRun], []);
    expect(corruptSuiteSamples).toContainEqual({ label: 'r58-corrupt-seg/battle#1/seg', effectiveHz: 0 });
    expect(corruptSuiteSamples).toContainEqual({ label: 'r58-corrupt-seg/battle#2/seg', effectiveHz: 0 });
    expect(corruptSuiteSamples.some((s) => s.label === 'r58-corrupt-seg/battle#3/seg')).toBe(false);
    expect(
      validateCrossRunHzComparability(corruptSuiteSamples, 'r58-corrupt-suite', { requireCanonical60Hz: true }).length,
    ).toBeGreaterThan(0);
    // Runtime check via exported collectCampaignRunHzSamples (no brittle source-string grep)
    const corruptCampaignSamples = collectCampaignRunHzSamples(
      corruptSegRun as unknown as Parameters<typeof collectCampaignRunHzSamples>[0],
    );
    expect(corruptCampaignSamples).toContainEqual({ label: 'r58-corrupt-seg/battle#1/seg', effectiveHz: 0 });
    expect(corruptCampaignSamples).toContainEqual({ label: 'r58-corrupt-seg/battle#2/seg', effectiveHz: 0 });
    expect(corruptCampaignSamples.some((s) => s.label === 'r58-corrupt-seg/battle#3/seg')).toBe(false);

    // 4. [QA-R58-2][P1] launchManagedChrome MUST NOT leave child.stdout piped & unconsumed (Windows 4KB pipe deadlock)
    const chromeSpawnOpts = buildManagedChromeSpawnOptions();
    expect(chromeSpawnOpts.stdio).toEqual(['ignore', 'ignore', 'pipe']);
    expect(chromeSpawnOpts.windowsHide).toBe(true);

    // 5. [QA-R58-3][P2] Strict parseIntArg (reject non-integer suffixes) & reject --seed + --seeds conflict
    for (const badArgv of [
      ['--seed=42,77'],
      ['--floors=5.9'],
      ['--port=16788abc'],
      ['--seeds=1,42abc'],
      ['--seed=99', '--seeds=1,2'],
      ['--seeds=1,2', '--seed=99'],
    ]) {
      expect(() => parseCliArgs(badArgv), `expected parseCliArgs to reject ${badArgv.join(' ')}`).toThrow();
    }

    // 6. [QA-R58-4][P2] Probe CSS-hidden relic/synergy cues & off-top popover scroll cues MUST fail closed
    const runR58Probe = (opts: {
      readonly synergyCueVisibility?: string;
      readonly relicCueOpacity?: string;
      readonly targetCueTop?: number;
      readonly targetCueBottom?: number;
      readonly pactCueTop?: number;
      readonly pactCueBottom?: number;
    }) => {
      const synPill = {
        hidden: false,
        textContent: '灵契 3件·极鸣',
        closest: () => null,
        getBoundingClientRect: () => ({ left: 1180, top: 610, right: 1290, bottom: 632, width: 110, height: 22 }),
      };
      const synCue = {
        hidden: false,
        textContent: '▸ +1 共鸣',
        closest: () => null,
        getBoundingClientRect: () => ({ left: 1140, top: 586, right: 1220, bottom: 604, width: 80, height: 18 }),
      };
      const synStrip = {
        hidden: false,
        scrollWidth: 320,
        clientWidth: 260,
        classList: { contains: (c: string) => c === 'nc-synergy-strip--overflow' },
        closest: () => null,
        getBoundingClientRect: () => ({ left: 960, top: 608, right: 1260, bottom: 636, width: 300, height: 28 }),
        querySelectorAll: (s: string) => (s.includes('nc-synergy-pill') ? [synPill] : []),
      };
      const relCue = {
        hidden: false,
        textContent: '+2 可滚',
        closest: () => null,
        getBoundingClientRect: () => ({ left: 1190, top: 586, right: 1250, bottom: 604, width: 60, height: 18 }),
      };
      const relList = {
        hidden: false,
        scrollHeight: 160,
        clientHeight: 90,
        scrollTop: 0,
        classList: { contains: (c: string) => c === 'nc-relic-list--overflow' },
        closest: () => null,
        getBoundingClientRect: () => ({ left: 720, top: 640, right: 1260, bottom: 710, width: 540, height: 70 }),
        querySelectorAll: (s: string) => (s.includes('nc-relic-slot') ? [{}] : []),
      };
      const relHeader = {
        hidden: false,
        closest: () => null,
        getBoundingClientRect: () => ({ left: 720, top: 582, right: 1260, bottom: 608, width: 540, height: 26 }),
        querySelector: (s: string) => {
          if (s.includes('nc-synergy-overflow-cue')) return synCue;
          if (s.includes('nc-relic-overflow-cue')) return relCue;
          return null;
        },
      };
      const targetCue = {
        hidden: false,
        textContent: '↓ 滚',
        closest: () => null,
        getBoundingClientRect: () => ({
          left: 120,
          top: opts.targetCueTop ?? 250,
          right: 220,
          bottom: opts.targetCueBottom ?? 268,
          width: 100,
          height: 18,
        }),
      };
      const targetPop = {
        hidden: false,
        clientHeight: 130,
        scrollHeight: 260,
        scrollTop: 0,
        classList: { contains: (c: string) => c === 'nc-target-popover--overflow' },
        closest: () => null,
        getBoundingClientRect: () => ({ left: 100, top: 200, right: 420, bottom: 330, width: 320, height: 130 }),
        querySelector: (s: string) => (s.includes('nc-target-pop-scroll-cue') ? targetCue : null),
      };
      const pactCue = {
        hidden: false,
        textContent: '↓ 滚',
        closest: () => null,
        getBoundingClientRect: () => ({
          left: 120,
          top: opts.pactCueTop ?? 250,
          right: 220,
          bottom: opts.pactCueBottom ?? 268,
          width: 100,
          height: 18,
        }),
      };
      const pactPop = {
        hidden: false,
        clientHeight: 130,
        scrollHeight: 260,
        scrollTop: 0,
        classList: { contains: () => false },
        closest: () => null,
        getBoundingClientRect: () => ({ left: 100, top: 200, right: 420, bottom: 330, width: 320, height: 130 }),
        querySelector: (s: string) => (s.includes('nc-pact-pop-scroll-cue') || s.includes('scroll-cue') ? pactCue : null),
      };
      const doc = {
        documentElement: { clientWidth: 1280, clientHeight: 720 },
        querySelector: (sel: string) => {
          if (sel === '.nc-relic-header') return relHeader;
          if (sel === '.nc-synergy-strip') return synStrip;
          if (sel === '.nc-relic-list') return relList;
          if (sel === '.nc-synergy-overflow-cue') return synCue;
          if (sel === '.nc-relic-overflow-cue') return relCue;
          if (sel === '.nc-target-popover') return targetPop;
          if (sel === '.nc-pact-popover') return pactPop;
          return null;
        },
        querySelectorAll: () => [],
      };
      const win: Record<string, unknown> = {
        innerWidth: 1280,
        innerHeight: 720,
        document: doc,
        performance: { now: () => 1000 },
        console: { error: () => {}, warn: () => {} },
        addEventListener: () => {},
        requestAnimationFrame: () => 1,
        cancelAnimationFrame: () => {},
        getComputedStyle: (el: unknown) => {
          if (el === synCue && opts.synergyCueVisibility) {
            return { display: 'inline-flex', visibility: opts.synergyCueVisibility, opacity: '1', overflowX: 'visible' };
          }
          if (el === relCue && opts.relicCueOpacity) {
            return { display: 'inline-flex', visibility: 'visible', opacity: opts.relicCueOpacity, overflowX: 'visible' };
          }
          return { display: 'block', visibility: 'visible', opacity: '1', overflowX: 'visible' };
        },
      };
      new Function('window', 'document', 'performance', 'console', PASSIVE_PROBE_SCRIPT)(
        win,
        doc,
        win.performance,
        win.console,
      );
      return (win.__ncPlaytestProbe as { readUiLayoutOverflows: () => readonly { kind: string }[] }).readUiLayoutOverflows();
    };
    const healthyCueRes = runR58Probe({});
    expect(healthyCueRes.some((s) => s.kind === 'synergy_overflow_cue_missing')).toBe(false);
    expect(healthyCueRes.some((s) => s.kind === 'relic_overflow_cue_missing')).toBe(false);
    expect(healthyCueRes.some((s) => s.kind === 'target_popover_overflow_cue_missing')).toBe(false);
    expect(healthyCueRes.some((s) => s.kind === 'pact_popover_overflow_uncued')).toBe(false);
    const hiddenSynRelRes = runR58Probe({ synergyCueVisibility: 'hidden', relicCueOpacity: '0' });
    expect(hiddenSynRelRes.some((s) => s.kind === 'synergy_overflow_cue_missing')).toBe(true);
    expect(hiddenSynRelRes.some((s) => s.kind === 'relic_overflow_cue_missing')).toBe(true);
    const offTopCueRes = runR58Probe({
      targetCueTop: 50,
      targetCueBottom: 70, // completely above popover top=200!
      pactCueTop: 50,
      pactCueBottom: 70,
    });
    expect(offTopCueRes.some((s) => s.kind === 'target_popover_overflow_cue_missing')).toBe(true);
    expect(offTopCueRes.some((s) => s.kind === 'pact_popover_overflow_uncued')).toBe(true);

    // 7. [QA-R58-5][P2] docs/PLAYTEST.md explicit caliber & EXIT=1 disclosure on r91-vis + Batch 11J/11K sync
    const r51PlaytestMd = fs.readFileSync(path.resolve(REPO_ROOT, 'docs/PLAYTEST.md'), 'utf8');
    expect(r51PlaytestMd).toMatch(/\[SHOTS=ON \/ NON-COMPARABLE WITH CLEAN PERF\][^。]*r91-vis[^。]*EXIT=1/);
    expect(r51PlaytestMd).toContain('0c239554');
    expect(r51PlaytestMd).toContain('0fd4edf5');
    expect(r51PlaytestMd).toContain('R77-F5-P2-1');
    expect(r51PlaytestMd).toContain('#40');
  });

  it('Case #41 (R52): Red-Team R59 4-axis audit closures ([R59-1] hp TOCTOU/Infinity & untrimmed bossUid/sparse cap, [R59-2] sub-0.5ms battle-entry/probe fail-closed, [R59-4] 1F courtyard hearth interact/capture, [R59-5] runtime checks, [R59-6] PLAYTEST.md live CONTENT_PACK count guard)', () => {
    const seedRun = createShadowRun(42, 5);
    const spA = CONTENT_PACK.species[0]!;
    const spB = CONTENT_PACK.species[1]!;
    const baseEnemy: CreatureInstance = {
      ...seedRun.party.members[0]!,
      uid: 'r59-foe-0',
      speciesId: spA.id,
      clan: spA.clan,
      element: spA.element,
      row: 'front',
      hp: 50,
      maxHp: 50,
      atk: 10,
      def: 5,
      spd: 10,
      shield: 0,
      charge: 0,
      maxCharge: 4,
      statuses: [],
      hostility: 4,
      weakness: 1,
    };
    const makeBaseDom = (
      floor: number,
      targetName: string,
      chancePct: number | null,
      conditionPillState: 'hidden' | 'met' | 'unmet' = 'hidden',
    ): DomSnapshot => ({
      ready: true,
      floorBadgeText: `第 ${floor}/${seedRun.maxFloors} 层`,
      floor,
      maxFloors: seedRun.maxFloors,
      stepCount: seedRun.stats.stepsTaken,
      relicCount: seedRun.relics.length,
      relicIds: seedRun.relics.map((r) => r.id),
      codexPactedCount: seedRun.codex.pactedSpeciesCount,
      minimapHidden: true,
      playerX: seedRun.dungeon.playerPos.x,
      playerY: seedRun.dungeon.playerPos.y,
      motionBtnText: '动画：完整',
      motionBtnTitle: '',
      motionAttr: 'full',
      osReducedMedia: false,
      bindingBarVisible: true,
      bindingTargetName: targetName,
      bindingChancePct: chancePct,
      conditionPillState,
      battleChasePillVisible: false,
      baseCampOpen: false,
      shrineOpen: false,
      sanctuaryOpen: false,
      vaultOpen: false,
      altarOpen: false,
      eliteTrialOpen: false,
      pactReplaceOpen: false,
      settlementOpen: false,
      settlementOutcome: null,
      partySlots: seedRun.party.members.map((m, idx) => ({
        index: idx,
        empty: false,
        active: idx === seedRun.party.activeIndex,
        name: CONTENT_PACK.species.find((s) => s.id === m.speciesId)?.name ?? m.speciesId,
        hpText: `${m.hp}/${m.maxHp}`,
        hp: m.hp,
        maxHp: m.maxHp,
      })),
    });

    // 1a. [R59-1][P1] verifyDomMatchesShadow MUST read enemy.hp at most once across default,
    //     selectedTargetIndex, and clear_adds paths, AND match liveAdapter on Infinity enemy/party HP
    //     + R58 R3 stale pactTargetUid fallback single-read on firstLiving.uid!
    for (const pathMode of ['default', 'selected', 'stale-uid-fallback'] as const) {
      const hpReads = { e0: 0, e1: 0, e0Uid: 0 };
      const e0: Record<string, unknown> = { ...baseEnemy, uid: undefined };
      Object.defineProperty(e0, 'hp', {
        enumerable: true,
        get() {
          hpReads.e0 += 1;
          if (hpReads.e0 > 1) throw new TypeError(`TOCTOU [${pathMode}] e0.hp re-read #${hpReads.e0}`);
          return 50;
        },
      });
      Object.defineProperty(e0, 'uid', {
        enumerable: true,
        get() {
          hpReads.e0Uid += 1;
          if (hpReads.e0Uid > 1) throw new TypeError(`TOCTOU [${pathMode}] e0.uid re-read #${hpReads.e0Uid}`);
          return 'r59-e0';
        },
      });
      const e1: Record<string, unknown> = {
        ...baseEnemy,
        uid: 'r59-e1',
        speciesId: spB.id,
        name: spB.name,
        clan: spB.clan,
        element: spB.element,
        row: 'back',
      };
      Object.defineProperty(e1, 'hp', {
        enumerable: true,
        get() {
          hpReads.e1 += 1;
          if (hpReads.e1 > 1) throw new TypeError(`TOCTOU [${pathMode}] e1.hp re-read #${hpReads.e1}`);
          return 45;
        },
      });
      const refPlain = {
        ...seedRun,
        phase: 'battle' as const,
        floor: 2,
        battle: {
          encounterId: `r59-${pathMode}`,
          turn: 1,
          isBoss: false,
          enemies: [
            { ...baseEnemy, uid: 'r59-e0', hp: 50 },
            { ...baseEnemy, uid: 'r59-e1', speciesId: spB.id, name: spB.name, clan: spB.clan, element: spB.element, row: 'back' as const, hp: 45 },
          ],
          pactTargetUid: pathMode === 'stale-uid-fallback' ? 'stale-missing-uid' : 'r59-e0',
          pactFactors: {
            weakness: 1,
            sameClanCount: 0,
            hostility: 4,
            chanceBp: 3100,
            breakdown: { baseBp: 2500, weaknessBp: 800, sameClanBp: 0, hostilityPenaltyBp: 200 },
            bondCondition: { kind: 'clear_adds' as const },
            conditionMet: false,
          },
          log: [],
        },
      } as unknown as RunState;
      const selIdx = pathMode === 'selected' ? 1 : undefined;
      const vmRefPlain =
        pathMode === 'stale-uid-fallback'
          ? ({
              ...refPlain,
              battle: { ...refPlain.battle, pactTargetUid: 'r59-e1' },
            } as unknown as RunState)
          : refPlain;
      const vmSelIdx = pathMode === 'selected' ? 1 : pathMode === 'stale-uid-fallback' ? 0 : undefined;
      const refVm = projectRunStateToViewModel(vmRefPlain, {
        content: CONTENT_PACK,
        ...(vmSelIdx !== undefined ? { selectedTargetIndex: vmSelIdx } : {}),
      });
      const toctouRun = {
        ...refPlain,
        battle: {
          ...refPlain.battle,
          enemies: [e0, e1],
        },
      } as unknown as RunState;
      const expectedCondState: 'hidden' | 'met' | 'unmet' =
        refVm.battle?.binding?.bondConditionLabel == null
          ? 'hidden'
          : refVm.battle?.binding?.conditionMet
            ? 'met'
            : 'unmet';
      const dom = makeBaseDom(
        2,
        refVm.battle?.binding?.targetName ?? spA.name,
        refVm.battle?.binding?.chancePct ?? null,
        expectedCondState,
      );
      expect(
        verifyDomMatchesShadow(dom, toctouRun, {
          checkCoords: false,
          checkBindingChance: true,
          ...(selIdx !== undefined ? { selectedTargetIndex: selIdx } : {}),
        }),
        `[${pathMode}] expected 0 DOM mismatches`,
      ).toEqual([]);
      expect(hpReads.e0, `[${pathMode}] e0.hp`).toBeLessThanOrEqual(1);
      expect(hpReads.e1, `[${pathMode}] e1.hp`).toBeLessThanOrEqual(1);
      expect(hpReads.e0Uid, `[${pathMode}] e0.uid`).toBeLessThanOrEqual(1);
    }

    // Infinity enemy & party HP parity vs projectRunStateToViewModel (including live pactBonusBp affix on Infinity active ally!)
    const pactBonusAffix = CONTENT_PACK.affixes.find((a) => (a.statMod?.pactBonusBp ?? 0) > 0);
    expect(pactBonusAffix).toBeDefined();
    const infEnemyState = {
      ...seedRun,
      phase: 'battle' as const,
      floor: 2,
      party: {
        ...seedRun.party,
        members: seedRun.party.members.map((m, idx) =>
          idx === 0
            ? { ...m, clan: spB.clan, hp: Number.POSITIVE_INFINITY, affixes: [pactBonusAffix!.id] }
            : m,
        ),
      },
      battle: {
        encounterId: 'r59-inf-hp',
        turn: 1,
        isBoss: false,
        enemies: [
          { ...baseEnemy, uid: 'foe-inf', speciesId: spA.id, name: spA.name, hp: Number.POSITIVE_INFINITY },
          { ...baseEnemy, uid: 'foe-front', speciesId: spA.id, name: spA.name, row: 'front' as const, hp: 50 },
          { ...baseEnemy, uid: 'foe-ok', speciesId: spB.id, name: spB.name, clan: spB.clan, element: spB.element, row: 'back' as const, hp: 50 },
        ],
        pactTargetUid: 'foe-front',
        pactFactors: {
          weakness: 1,
          sameClanCount: 0,
          hostility: 4,
          chanceBp: 2500,
          breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
          bondCondition: null,
          conditionMet: true,
        },
        log: [],
      },
    } as unknown as RunState;
    const infVm = projectRunStateToViewModel(infEnemyState, { content: CONTENT_PACK, selectedTargetIndex: 2 });
    const infVmBonusPct = infVm.battle?.binding?.breakdown.relicAffixBonusPct ?? 0;
    expect(infVmBonusPct).toBe(0);
    expect(infVm.battle?.binding?.chancePct).not.toBeNull();
    const infDom: DomSnapshot = {
      ...makeBaseDom(2, infVm.battle?.binding?.targetName ?? spB.name, infVm.battle?.binding?.chancePct ?? null, 'hidden'),
      bindingBonusPct: infVmBonusPct !== 0 ? infVmBonusPct : null,
      partySlots: infEnemyState.party.members.map((m, idx) => ({
        index: idx,
        empty: false,
        active: idx === infEnemyState.party.activeIndex,
        name: CONTENT_PACK.species.find((s) => s.id === m.speciesId)?.name ?? m.speciesId,
        hpText: `${m.hp}/${m.maxHp}`,
        hp: Number.isFinite(m.hp) ? m.hp : 0,
        maxHp: m.maxHp,
      })),
    };
    expect(
      verifyDomMatchesShadow(infDom, infEnemyState, { checkCoords: false, checkBindingChance: true, selectedTargetIndex: 2 }),
    ).toEqual([]);

    // 1b. [R59-1][P1] resolveBattleTargetPactUnlockState bilateral parity on untrimmed bossUid + sparse array cap
    const paddedBossTarget: CreatureInstance = { ...baseEnemy, uid: 'boss-locked', hp: 100 };
    const paddedBattle = {
      encounterId: 'r59-padded-boss',
      turn: 1,
      isBoss: true,
      enemies: [paddedBossTarget],
      pactTargetUid: 'boss-locked',
      bossState: { bossUid: ' boss-locked ', phase: 1, maxPhases: 3 },
      log: [],
    } as unknown as NonNullable<RunState['battle']>;
    const enginePaddedLocked = isBossPhaseLockedForPact(paddedBattle.bossState, paddedBossTarget);
    expect(enginePaddedLocked).toBe(false);
    expect(resolveBattleTargetPactUnlockState(paddedBattle)).toEqual({
      unlocked: !enginePaddedLocked,
      targetUid: 'boss-locked',
    });
    // Also verify exact untrimmed match locks bilaterally in BOTH engine and helper
    const exactLockedBossState = { bossUid: 'boss-locked', phase: 1, maxPhases: 3 } as unknown as NonNullable<RunState['battle']>['bossState'];
    expect(isBossPhaseLockedForPact(exactLockedBossState, paddedBossTarget)).toBe(true);
    expect(
      resolveBattleTargetPactUnlockState({
        ...paddedBattle,
        bossState: exactLockedBossState,
      } as unknown as RunState['battle']),
    ).toEqual({ unlocked: false, targetUid: 'boss-locked' });
    // Sparse huge array MUST be capped deterministically via Proxy trap counter (zero wall-clock flake)
    const sparseHugeEnemies: Array<CreatureInstance | undefined> = [];
    sparseHugeEnemies.length = 1_000_000;
    sparseHugeEnemies[0] = paddedBossTarget;
    let sparseProbeCount = 0;
    const sparseProxy = new Proxy(sparseHugeEnemies, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          const idx = Number(prop);
          sparseProbeCount += 1;
          if (idx >= 64) {
            throw new TypeError(`Unbounded sparse array read at index ${idx}`);
          }
        }
        return Reflect.get(target, prop, receiver);
      },
      getOwnPropertyDescriptor(target, prop) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          const idx = Number(prop);
          sparseProbeCount += 1;
          if (idx >= 64) {
            throw new TypeError(`Unbounded sparse array hasOwnProperty at index ${idx}`);
          }
        }
        return Reflect.getOwnPropertyDescriptor(target, prop);
      },
    });
    const sparseRes = resolveBattleTargetPactUnlockState({
      enemies: sparseProxy,
      pactTargetUid: 'boss-locked',
      bossState: { bossUid: 'boss-locked', phase: 1, maxPhases: 3 },
    } as unknown as RunState['battle']);
    expect(sparseRes).toEqual({ unlocked: false, targetUid: 'boss-locked' });
    expect(sparseProbeCount).toBeLessThanOrEqual(128);

    // 2. [R59-2][P1] validateBattleEntries & aggregateProbeTelemetry MUST fail closed on sub-0.5ms medians
    const makeSubMsEntry = (overrides: Record<string, unknown>) => ({
      battleIndex: 1,
      floor: 1,
      isBoss: false,
      speciesId: spA.id,
      expectedTotalMs: 900,
      expectedInputUnlockMs: 650,
      hudVisibleMs: 655,
      entranceDurationMs: 660,
      frameCount: 40,
      medianMs: 0.25,
      maxFrameMs: 16.8,
      p95FrameMs: 16.8,
      droppedFramesVsMedian: 0,
      maxExcessOverMedianMs: 0,
      framesOver20ms: 0,
      framesOver33ms: 0,
      framesOver50ms: 0,
      longTasksCount: 0,
      longTasksMaxMs: 0,
      ...overrides,
    });
    const subMsBothErrs = validateBattleEntries(
      [
        {
          runLabel: 'r59-subms-both',
          motion: 'normal',
          framePacing: { medianMs: 16.67, effectiveHz: 60 },
          battleEntries: [makeSubMsEntry({ segmentMedianMs: 0.25 }) as never],
        },
      ],
      'normal',
      { requireCanonical60Hz: true },
    );
    expect(subMsBothErrs.some((e) => /invalid segmentMedianMs=0\.25/.test(e))).toBe(true);
    const subMsOwnErrs = validateBattleEntries(
      [
        {
          runLabel: 'r59-subms-own',
          motion: 'normal',
          framePacing: { medianMs: 16.67, effectiveHz: 60 },
          battleEntries: [makeSubMsEntry({ segmentMedianMs: 16.67, segmentEffectiveHz: 60 }) as never],
        },
      ],
      'normal',
      { requireCanonical60Hz: true },
    );
    expect(subMsOwnErrs.some((e) => /unmeasured 0Hz frame pacing/.test(e))).toBe(true);
    const aggSubMs = aggregateProbeTelemetry([
      {
        errors: [],
        warnings: [],
        rawFrames: {
          gameplayFrameDeltas: Array.from({ length: 40 }, () => 0.25),
          bootFrameDeltas: [],
        },
        framePacing: {
          totalFrames: 40,
          medianMs: 0.25,
          effectiveHz: 0,
          maxFrameMs: 16.8,
          p95Ms: 16.8,
          p99Ms: 16.8,
          over20ms: 0,
          over33ms: 0,
          over50ms: 0,
          droppedFramesVsMedian: 0,
          maxExcessOverMedianMs: 0,
          bootFrames: 0,
          bootMaxFrameMs: 0,
        },
        longTasks: {
          supported: true,
          bootCount: 0,
          bootMaxMs: 0,
          gameplayCount: 0,
          gameplayMaxMs: 0,
          gameplayTotalMs: 0,
          totalCount: 0,
          maxDurationMs: 0,
        },
        battleEntries: [makeSubMsEntry({}) as never],
      },
    ]);
    const aggSubMsErrs = validateBattleEntries(
      [
        {
          runLabel: 'r59-agg-subms',
          motion: 'normal',
          framePacing: aggSubMs.framePacing,
          battleEntries: aggSubMs.battleEntries,
        },
      ],
      'normal',
      { requireCanonical60Hz: true },
    );
    expect(
      aggSubMsErrs.some((e) => /invalid\/unmeasured run framePacing medianMs|invalid segmentMedianMs/.test(e)),
    ).toBe(true);

    // 3. [R59-4][P2] 1F Courtyard Hearths: standing on a 'dim' 1F hearth MUST emit interact
    const f1Run = createShadowRun(42, 5);
    const firstDimHearth = f1Run.floorTheme?.courtyardHearths?.find((h) => h.state === 'dim');
    expect(firstDimHearth).toBeDefined();
    const standingOnHearth: RunState = {
      ...f1Run,
      dungeon: {
        ...f1Run.dungeon,
        playerPos: { x: firstDimHearth!.pos.x, y: firstDimHearth!.pos.y },
      },
    };
    const hearthPlan = decideExploreAction(standingOnHearth, { stepsOnFloor: 1, battlesOnFloor: 0 });
    expect(hearthPlan.simInput).toEqual({ type: 'interact' });
    expect(hearthPlan.keys).toEqual(['Enter']);
    expect(hearthPlan.reason).toBe('kindle_1f_courtyard_hearth');
    const kindledStepState = stepShadow(standingOnHearth, hearthPlan.simInput);
    expect(kindledStepState.lastEvents.some((e) => e.type === 'courtyard_hearth_kindled')).toBe(true);
    const exploreDomClean = makeBaseDom(1, '', null);
    expect(shouldCaptureCourtyardHearthKindledShot(standingOnHearth, exploreDomClean, false)).toBe(false);
    expect(shouldCaptureCourtyardHearthKindledShot(kindledStepState, exploreDomClean, true)).toBe(true);
    expect(shouldCaptureCourtyardHearthKindledShot(kindledStepState, exploreDomClean, false)).toBe(true);
    expect(
      shouldCaptureCourtyardHearthKindledShot(kindledStepState, { ...exploreDomClean, vaultOpen: true }, true),
    ).toBe(false);
    expect(
      shouldCaptureCourtyardHearthKindledShot({ ...kindledStepState, floor: 2 }, exploreDomClean, true),
    ).toBe(false);
    expect(
      shouldCaptureCourtyardHearthKindledShot({ ...kindledStepState, floorThemeMode: false }, exploreDomClean, true),
    ).toBe(false);

    // 4. [R59-6][R60] auditPlaytestDocSyntax MUST reject overclaimed/fabricated CODEX_DATASET counts
    //    (docCount > liveCount) while tolerating forward expansions (docCount <= liveCount) so
    //    `@mon-content` Ship #8/#9/Batch 9A are never blocked by historical docs.
    const overclaimedPackDoc = `> **测试环境**：内容包 **\`${CODEX_DATASET.species.length}\` 兽 / \`${CODEX_DATASET.skills.length}\` 技 / \`${CODEX_DATASET.relics.length}\` 遗物 / \`${CODEX_DATASET.affixes.length}\` 词条 / \`${CODEX_DATASET.encounters.length + 10}\` 遭遇**\n`;
    const overclaimedPackErrors = auditPlaytestDocSyntax(overclaimedPackDoc, [], { repoRoot: REPO_ROOT });
    expect(overclaimedPackErrors.some((e) => e.includes('encounters') || e.includes('遭遇'))).toBe(true);
    const livePlaytestMd = fs.readFileSync(path.resolve(REPO_ROOT, 'docs/PLAYTEST.md'), 'utf8');
    expect(livePlaytestMd).toContain('67fa5650');
    const docEncounters = Number.parseInt(/`(\d+)`\s*遭遇/.exec(livePlaytestMd)?.[1] ?? '0', 10);
    expect(docEncounters).toBeGreaterThanOrEqual(168);
    expect(docEncounters).toBeLessThanOrEqual(CODEX_DATASET.encounters.length);
    expect(livePlaytestMd).toMatch(/526\/526 PASS [0-9a-f]{16}/);
    expect(livePlaytestMd).toContain('#41');
  });

  it('Case #42 (R53): Red-Team R60 4-axis closures ([R60-1] 1F hearth locked-stairs/unkindlable/turnsRemaining/TOCTOU, [R60-2/3] verifyDomMatchesShadow sparse-64/multi-read/party Infinity HP, [R60-4] Codex grid cue & 1F chip parity, [R60-5] fail-closed Hz/corrupt-seg/runMedian, [R60-6] PLAYTEST.md 11O-11V sync)', () => {
    const seedRun = createShadowRun(42, 5);
    const spA = CONTENT_PACK.species[0]!;
    const spB = CONTENT_PACK.species[1]!;

    // 1. [R60-1][P1] 1F Courtyard Hearths: locked stairs, unkindlable hearths, single-read floorTheme,
    //    and turnsRemaining <= 0 in shouldCaptureCourtyardHearthKindledShot
    const stairsTileIdx = seedRun.dungeon.tiles.indexOf('stairs_down');
    expect(stairsTileIdx).toBeGreaterThanOrEqual(0);
    const stairsPos = {
      x: stairsTileIdx % seedRun.dungeon.width,
      y: Math.floor(stairsTileIdx / seedRun.dungeon.width),
    };
    const validHearthTemplate = seedRun.floorTheme?.courtyardHearths?.[0]!;
    expect(validHearthTemplate).toBeDefined();

    // (1a) Standing on LOCKED stairs with a dim hearth MUST NOT loop interact
    const lockedStairsHearthRun: RunState = {
      ...seedRun,
      dungeon: {
        ...seedRun.dungeon,
        stairsUnlocked: false,
        playerPos: { ...stairsPos },
      },
      floorTheme: {
        ruleId: 'standard_lantern',
        turn: 1,
        courtyardHearths: [
          { ...validHearthTemplate, pos: { ...stairsPos }, state: 'dim' },
        ],
      },
    };
    expect(
      decideExploreAction(lockedStairsHearthRun, { stepsOnFloor: 1, battlesOnFloor: 0 }).reason,
    ).not.toBe('kindle_1f_courtyard_hearth');

    // (1b) Standing on unkindlable dim hearths (empty id, kindledRadius<=emberRadius, index>=3)
    //      cross-checked bilaterally against live `step(badRun, { type: 'interact' })`!
    const walkPos = { ...validHearthTemplate.pos };
    for (const badHearths of [
      [{ ...validHearthTemplate, id: '', pos: walkPos, state: 'dim' as const }],
      [{ ...validHearthTemplate, emberRadius: 5, kindledRadius: 2, pos: walkPos, state: 'dim' as const }],
      [{ ...validHearthTemplate, emberRadius: 3, kindledRadius: 3, pos: walkPos, state: 'dim' as const }],
      [
        { ...validHearthTemplate, id: 'h0', pos: { x: 1, y: 1 }, state: 'embers' as const },
        { ...validHearthTemplate, id: 'h1', pos: { x: 2, y: 1 }, state: 'embers' as const },
        { ...validHearthTemplate, id: 'h2', pos: { x: 3, y: 1 }, state: 'embers' as const },
        { ...validHearthTemplate, id: 'h3_over_cap', pos: walkPos, state: 'dim' as const },
      ],
    ]) {
      const badRun: RunState = {
        ...seedRun,
        dungeon: { ...seedRun.dungeon, playerPos: { ...walkPos } },
        floorTheme: { ruleId: 'standard_lantern', turn: 1, courtyardHearths: badHearths },
      };
      const engineAfterBad = stepShadow(badRun, { type: 'interact' });
      expect(engineAfterBad.lastEvents.some((ev) => ev.type === 'courtyard_hearth_kindled')).toBe(false);
      expect(
        decideExploreAction(badRun, { stepsOnFloor: 1, battlesOnFloor: 0 }).reason,
      ).not.toBe('kindle_1f_courtyard_hearth');
    }
    // Bilateral check with Batch 11Z 7602b54b `snapshotSafeCourtyardHearths`: `emberRadius: 0` defaults
    // to 2 (< kindledRadius 5) so live `step()` DOES kindle it, and `decideExploreAction` agrees!
    const defaultEmberRun: RunState = {
      ...seedRun,
      dungeon: { ...seedRun.dungeon, playerPos: { ...walkPos } },
      floorTheme: {
        ruleId: 'standard_lantern',
        turn: 1,
        courtyardHearths: [{ ...validHearthTemplate, emberRadius: 0, kindledRadius: 5, pos: walkPos, state: 'dim' }],
      },
    };
    expect(
      stepShadow(defaultEmberRun, { type: 'interact' }).lastEvents.some(
        (ev) => ev.type === 'courtyard_hearth_kindled',
      ),
    ).toBe(true);
    expect(
      decideExploreAction(defaultEmberRun, { stepsOnFloor: 1, battlesOnFloor: 0 }).reason,
    ).toBe('kindle_1f_courtyard_hearth');

    // (1c) Single-read floorTheme getter & zero-turns kindled rejection in shouldCaptureCourtyardHearthKindledShot
    let ftReads = 0;
    const zeroTurnKindledRun = {
      ...seedRun,
      phase: 'explore' as const,
      floor: 1,
      floorThemeMode: true,
    } as Record<string, unknown>;
    Object.defineProperty(zeroTurnKindledRun, 'floorTheme', {
      enumerable: true,
      get() {
        ftReads += 1;
        if (ftReads > 1) throw new TypeError(`TOCTOU floorTheme re-read #${ftReads}`);
        return {
          ruleId: 'standard_lantern',
          turn: 5,
          courtyardHearths: [
            { ...validHearthTemplate, state: 'kindled', turnsRemaining: 0 },
          ],
        };
      },
    });
    expect(
      shouldCaptureCourtyardHearthKindledShot(zeroTurnKindledRun as unknown as RunState, null, false),
    ).toBe(false);
    expect(ftReads).toBe(1);

    // (1d) [R60-R2-1][P2] decideExploreAction MUST single-read state.floorTheme and courtyardHearths
    let exploreFtReads = 0;
    let exploreHearthsReads = 0;
    const exploreSingleReadTheme: Record<string, unknown> = {
      ruleId: 'standard_lantern',
      turn: 1,
    };
    Object.defineProperty(exploreSingleReadTheme, 'courtyardHearths', {
      enumerable: true,
      get() {
        exploreHearthsReads += 1;
        if (exploreHearthsReads > 1) {
          throw new TypeError(`TOCTOU courtyardHearths re-read #${exploreHearthsReads}`);
        }
        return [{ ...validHearthTemplate, pos: { ...walkPos }, state: 'dim' }];
      },
    });
    const exploreSingleReadRun = {
      ...seedRun,
      phase: 'explore' as const,
      floor: 1,
      floorThemeMode: true,
      dungeon: { ...seedRun.dungeon, playerPos: { ...walkPos } },
    } as Record<string, unknown>;
    Object.defineProperty(exploreSingleReadRun, 'floorTheme', {
      enumerable: true,
      get() {
        exploreFtReads += 1;
        if (exploreFtReads > 1) {
          throw new TypeError(`TOCTOU decideExploreAction floorTheme re-read #${exploreFtReads}`);
        }
        return exploreSingleReadTheme;
      },
    });
    expect(
      decideExploreAction(exploreSingleReadRun as unknown as RunState, {
        stepsOnFloor: 1,
        battlesOnFloor: 0,
      }).reason,
    ).toBe('kindle_1f_courtyard_hearth');
    expect(exploreFtReads).toBe(1);
    expect(exploreHearthsReads).toBe(1);

    // 2. [R60-2][P1] verifyDomMatchesShadow single-read on enemy.maxHp/clan/speciesId/e0.uid,
    //    battle.isBoss/eliteTrialId, AND 64-slot Proxy sparse cap on battle.enemies
    const r60Counts = {
      maxHp: 0,
      clan: 0,
      speciesId: 0,
      isBoss: 0,
      eliteTrialId: 0,
      e0Uid: 0,
      sparseAccess: 0,
    };
    const e0Obj: Record<string, unknown> = {
      ...seedRun.party.members[0]!,
      speciesId: spA.id,
      clan: spA.clan,
      element: spA.element,
      row: 'front',
      hp: 40,
      maxHp: 80,
      hostility: 2,
      weakness: 1,
    };
    Object.defineProperty(e0Obj, 'uid', {
      enumerable: true,
      get() {
        r60Counts.e0Uid += 1;
        if (r60Counts.e0Uid > 1) throw new TypeError(`TOCTOU e0.uid re-read #${r60Counts.e0Uid}`);
        return 'r60-e0';
      },
    });
    const hpBelowSp = CONTENT_PACK.species.find((s) => s.bondCondition?.kind === 'hp_below_pct') ?? spB;
    const e1Obj: Record<string, unknown> = {
      ...seedRun.party.members[0]!,
      uid: 'r60-e1',
      element: hpBelowSp.element,
      row: 'back',
      hp: 20,
      hostility: 4,
      weakness: 1,
    };
    Object.defineProperties(e1Obj, {
      maxHp: {
        enumerable: true,
        get() {
          r60Counts.maxHp += 1;
          if (r60Counts.maxHp > 1) throw new TypeError(`TOCTOU e1.maxHp re-read #${r60Counts.maxHp}`);
          return 100;
        },
      },
      clan: {
        enumerable: true,
        get() {
          r60Counts.clan += 1;
          if (r60Counts.clan > 1) throw new TypeError(`TOCTOU e1.clan re-read #${r60Counts.clan}`);
          return hpBelowSp.clan;
        },
      },
      speciesId: {
        enumerable: true,
        get() {
          r60Counts.speciesId += 1;
          if (r60Counts.speciesId > 1) throw new TypeError(`TOCTOU e1.speciesId re-read #${r60Counts.speciesId}`);
          return hpBelowSp.id;
        },
      },
    });
    const sparseBattleEnemies: Array<unknown> = [];
    sparseBattleEnemies.length = 1_000_000;
    sparseBattleEnemies[0] = e0Obj;
    sparseBattleEnemies[1] = e1Obj;
    const sparseEnemiesProxy = new Proxy(sparseBattleEnemies, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          const idx = Number(prop);
          r60Counts.sparseAccess += 1;
          if (idx >= 64) throw new TypeError(`verifyDomMatchesShadow unbounded sparse get @ ${idx}`);
        }
        return Reflect.get(target, prop, receiver);
      },
      getOwnPropertyDescriptor(target, prop) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          const idx = Number(prop);
          r60Counts.sparseAccess += 1;
          if (idx >= 64) throw new TypeError(`verifyDomMatchesShadow unbounded sparse hasOwn @ ${idx}`);
        }
        return Reflect.getOwnPropertyDescriptor(target, prop);
      },
    });
    const r60Battle: Record<string, unknown> = {
      encounterId: 'r60-boss-sparse',
      turn: 1,
      enemies: sparseEnemiesProxy,
      bossState: null,
      pactTargetUid: '',
      pactFactors: null,
      enemyShieldBroken: false,
      brokenEnemyUids: [],
      enemyAdvantageHits: 0,
      enemyAdvantageHitsByUid: {},
      allowEvade: false,
      log: [],
    };
    Object.defineProperties(r60Battle, {
      isBoss: {
        enumerable: true,
        get() {
          r60Counts.isBoss += 1;
          if (r60Counts.isBoss > 1) throw new TypeError(`TOCTOU battle.isBoss re-read #${r60Counts.isBoss}`);
          return true;
        },
      },
      eliteTrialId: {
        enumerable: true,
        get() {
          r60Counts.eliteTrialId += 1;
          if (r60Counts.eliteTrialId > 1) throw new TypeError(`TOCTOU battle.eliteTrialId re-read #${r60Counts.eliteTrialId}`);
          return 'trial-1';
        },
      },
    });
    const plainE0 = { ...seedRun.party.members[0]!, uid: 'r60-e0', speciesId: spA.id, clan: spA.clan, element: spA.element, row: 'front' as const, hp: 40, maxHp: 80, hostility: 2, weakness: 1 };
    const plainE1 = { ...seedRun.party.members[0]!, uid: 'r60-e1', speciesId: hpBelowSp.id, clan: hpBelowSp.clan, element: hpBelowSp.element, row: 'back' as const, hp: 20, maxHp: 100, hostility: 4, weakness: 1 };
    const refR60State = {
      ...seedRun,
      phase: 'battle' as const,
      floor: 3,
      battle: {
        encounterId: 'r60-boss-sparse',
        turn: 1,
        isBoss: true,
        bossState: null,
        enemies: [plainE0, plainE1],
        pactTargetUid: 'r60-e0',
        pactFactors: {
          weakness: 1,
          sameClanCount: 0,
          hostility: 2,
          chanceBp: 2500,
          breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
          bondCondition: null,
          conditionMet: true,
        },
        enemyShieldBroken: false,
        brokenEnemyUids: [],
        enemyAdvantageHits: 0,
        enemyAdvantageHitsByUid: {},
        allowEvade: false,
        log: [],
      },
    } as unknown as RunState;
    const refR60Vm = projectRunStateToViewModel(refR60State, { content: CONTENT_PACK, selectedTargetIndex: 1 });
    const r60Dom: DomSnapshot = {
      ready: true,
      floorBadgeText: `第 3/${seedRun.maxFloors} 层`,
      floor: 3,
      maxFloors: seedRun.maxFloors,
      stepCount: seedRun.stats.stepsTaken,
      relicCount: seedRun.relics.length,
      relicIds: seedRun.relics.map((r) => r.id),
      codexPactedCount: seedRun.codex.pactedSpeciesCount,
      minimapHidden: true,
      playerX: seedRun.dungeon.playerPos.x,
      playerY: seedRun.dungeon.playerPos.y,
      motionBtnText: '动画：完整',
      motionBtnTitle: '',
      motionAttr: 'full',
      osReducedMedia: false,
      bindingBarVisible: true,
      bindingTargetName: refR60Vm.battle?.binding?.targetName ?? hpBelowSp.name,
      bindingChancePct: refR60Vm.battle?.binding?.chancePct ?? null,
      conditionPillState:
        refR60Vm.battle?.binding?.bondConditionLabel == null
          ? 'hidden'
          : refR60Vm.battle?.binding?.conditionMet
            ? 'met'
            : 'unmet',
      battleFleeDisabled: true,
      battleChasePillVisible: false,
      baseCampOpen: false,
      shrineOpen: false,
      sanctuaryOpen: false,
      vaultOpen: false,
      altarOpen: false,
      eliteTrialOpen: false,
      pactReplaceOpen: false,
      settlementOpen: false,
      settlementOutcome: null,
      partySlots: seedRun.party.members.map((m, idx) => ({
        index: idx,
        empty: false,
        active: idx === seedRun.party.activeIndex,
        name: CONTENT_PACK.species.find((s) => s.id === m.speciesId)?.name ?? m.speciesId,
        hpText: `${m.hp}/${m.maxHp}`,
        hp: m.hp,
        maxHp: m.maxHp,
      })),
    };
    const r60State = { ...seedRun, phase: 'battle', floor: 3, battle: r60Battle } as unknown as RunState;
    expect(
      verifyDomMatchesShadow(r60Dom, r60State, {
        checkCoords: false,
        checkBindingChance: true,
        selectedTargetIndex: 1,
      }),
    ).toEqual([]);
    expect(r60Counts.maxHp).toBeLessThanOrEqual(1);
    expect(r60Counts.clan).toBe(1);
    expect(r60Counts.speciesId).toBe(1);
    expect(r60Counts.isBoss).toBe(1);
    expect(r60Counts.eliteTrialId).toBe(1);
    expect(r60Counts.e0Uid).toBeLessThanOrEqual(1);

    // 3. [R60-4][P2] 1F standard_lantern exact floorThemeChipText parity (夜灯 / 夜灯·炉燃N步 / 夜灯·余温N)
    //    AND Codex grid scroll cue probe (`codex_grid_overflow_cue_missing`)
    const exploreDomBase: DomSnapshot = {
      ...r60Dom,
      floor: 1,
      floorBadgeText: `第 1/${seedRun.maxFloors} 层`,
      minimapHidden: false,
      bindingBarVisible: false,
      bindingTargetName: '',
      bindingChancePct: null,
      conditionPillState: 'hidden',
      battleFleeDisabled: undefined,
      floorTelemetryVisible: true,
      floorThemeRuleId: 'standard_lantern',
      floorThemeTidePhase: null,
    };
    const kindledChipRun: RunState = {
      ...seedRun,
      floor: 1,
      floorThemeMode: true,
      floorTheme: {
        ruleId: 'standard_lantern',
        turn: 2,
        courtyardHearths: [{ ...validHearthTemplate, state: 'kindled', turnsRemaining: 8 }],
      },
    };
    const embersChipRun: RunState = {
      ...seedRun,
      floor: 1,
      floorThemeMode: true,
      floorTheme: {
        ruleId: 'standard_lantern',
        turn: 12,
        courtyardHearths: [
          { ...validHearthTemplate, id: 'h0', state: 'embers', turnsRemaining: 0 },
          { ...validHearthTemplate, id: 'h1', state: 'embers', turnsRemaining: 0 },
        ],
      },
    };
    expect(
      verifyDomMatchesShadow({ ...exploreDomBase, floorThemeChipText: '夜灯·炉燃8步' }, kindledChipRun, { checkCoords: false }),
    ).toEqual([]);
    expect(
      verifyDomMatchesShadow({ ...exploreDomBase, floorThemeChipText: '夜灯' }, kindledChipRun, { checkCoords: false }).length,
    ).toBeGreaterThan(0);
    expect(
      verifyDomMatchesShadow({ ...exploreDomBase, floorThemeChipText: '夜灯·余温2' }, embersChipRun, { checkCoords: false }),
    ).toEqual([]);
    expect(
      verifyDomMatchesShadow({ ...exploreDomBase, floorThemeChipText: '夜灯' }, embersChipRun, { checkCoords: false }).length,
    ).toBeGreaterThan(0);

    // (3a-R2) [R60-R2-2][P2] On floor !== 1 (e.g. floor 2), liveAdapter.ts:13384 gates hearth
    //         projection on `safeFloor === 1` so `standard_lantern` chip stays `'夜灯'`, matching DOM!
    const f2LanternWithKindledHearth: RunState = {
      ...kindledChipRun,
      floor: 2,
    };
    const f2LanternVm = projectRunStateToViewModel(f2LanternWithKindledHearth, { content: CONTENT_PACK });
    expect(f2LanternVm.dungeon?.floorTheme?.chipLabel).toBe('夜灯');
    const f2ExploreDomBase: DomSnapshot = {
      ...exploreDomBase,
      floor: 2,
      floorBadgeText: `第 2/${seedRun.maxFloors} 层`,
    };
    expect(
      verifyDomMatchesShadow(
        { ...f2ExploreDomBase, floorThemeChipText: f2LanternVm.dungeon?.floorTheme?.chipLabel ?? null },
        f2LanternWithKindledHearth,
        { checkCoords: false },
      ),
    ).toEqual([]);
    expect(
      verifyDomMatchesShadow(
        { ...f2ExploreDomBase, floorThemeChipText: '夜灯·炉燃8步' },
        f2LanternWithKindledHearth,
        { checkCoords: false },
      ).length,
    ).toBeGreaterThan(0);

    // 3b. [R60-4][P2] Hard probe `codex_grid_overflow_cue_missing` (Batch 11P R69-B8U)
    expect(isHardUiLayoutViolationKind('codex_grid_overflow_cue_missing')).toBe(true);
    const runCodexGridCueProbe = (opts: {
      readonly hasMoreClass?: boolean;
      readonly cueHidden?: boolean;
      readonly cueOpacity?: string;
      readonly cueTop?: number;
      readonly cueBottom?: number;
      readonly scrollTop?: number;
    }) => {
      const cueEl = {
        hidden: opts.cueHidden ?? false,
        textContent: '↓ 下滑浏览更多夜兽',
        closest: () => null,
        getBoundingClientRect: () => ({
          left: 120,
          right: 460,
          top: opts.cueTop ?? 540,
          bottom: opts.cueBottom ?? 566,
          width: 340,
          height: 26,
        }),
      };
      const paneEl = {
        hidden: false,
        clientHeight: 400,
        scrollHeight: 920,
        scrollTop: opts.scrollTop ?? 0,
        closest: () => null,
      };
      const wrapEl = {
        hidden: false,
        classList: {
          contains: (cls: string) =>
            cls === 'nc-codex-grid-wrap--has-more-below' ? (opts.hasMoreClass ?? true) : false,
        },
        closest: () => null,
        querySelector: (sel: string) => {
          if (sel === '.nc-codex-grid-pane') return paneEl;
          if (sel === '.nc-codex-grid-scroll-cue') return cueEl;
          return null;
        },
        getBoundingClientRect: () => ({
          left: 100,
          right: 520,
          top: 170,
          bottom: 570,
          width: 420,
          height: 400,
        }),
      };
      const doc = {
        documentElement: { clientWidth: 1280, clientHeight: 720, scrollWidth: 1280, scrollHeight: 720 },
        body: { clientWidth: 1280, clientHeight: 720, scrollWidth: 1280, scrollHeight: 720 },
        querySelector: (sel: string) => {
          if (sel === '.nc-codex-grid-wrap') return wrapEl;
          if (sel === '.nc-codex-grid-pane') return paneEl;
          if (sel === '.nc-codex-grid-scroll-cue') return cueEl;
          return null;
        },
        querySelectorAll: () => [],
      };
      const win: Record<string, unknown> = {
        innerWidth: 1280,
        innerHeight: 720,
        document: doc,
        performance: { now: () => 1000 },
        console: { error: () => {}, warn: () => {} },
        addEventListener: () => {},
        requestAnimationFrame: () => 1,
        cancelAnimationFrame: () => {},
        getComputedStyle: (el: unknown) => {
          if (el === cueEl && opts.cueOpacity !== undefined) {
            return { display: 'block', visibility: 'visible', opacity: opts.cueOpacity, overflowX: 'visible' };
          }
          return { display: 'block', visibility: 'visible', opacity: '1', overflowX: 'visible' };
        },
      };
      new Function('window', 'document', 'performance', 'console', PASSIVE_PROBE_SCRIPT)(
        win,
        doc,
        win.performance,
        win.console,
      );
      return (win.__ncPlaytestProbe as { readUiLayoutOverflows: () => readonly { kind: string }[] }).readUiLayoutOverflows();
    };
    expect(runCodexGridCueProbe({}).some((s) => s.kind === 'codex_grid_overflow_cue_missing')).toBe(false);
    expect(runCodexGridCueProbe({ scrollTop: 518 }).some((s) => s.kind === 'codex_grid_overflow_cue_missing')).toBe(false);
    expect(runCodexGridCueProbe({ hasMoreClass: false }).some((s) => s.kind === 'codex_grid_overflow_cue_missing')).toBe(true);
    expect(runCodexGridCueProbe({ cueHidden: true }).some((s) => s.kind === 'codex_grid_overflow_cue_missing')).toBe(true);
    expect(runCodexGridCueProbe({ cueOpacity: '0' }).some((s) => s.kind === 'codex_grid_overflow_cue_missing')).toBe(true);
    expect(runCodexGridCueProbe({ cueTop: 610, cueBottom: 636 }).some((s) => s.kind === 'codex_grid_overflow_cue_missing')).toBe(true);

    // 4. [R60-5][P1] Fail-closed resolveEffectiveMeasuredHz, aggregateProbeTelemetry corrupt 0/NaN segment,
    //    and validateBattleEntries corrupt sub-0.5ms run.framePacing.medianMs
    expect(resolveEffectiveMeasuredHz({ medianMs: 16.67, effectiveHz: 0 })).toBe(0);
    expect(resolveEffectiveMeasuredHz({ medianMs: 16.67, effectiveHz: Number.NaN })).toBe(0);
    expect(resolveEffectiveMeasuredHz({ medianMs: 16.67, effectiveHz: -30 })).toBe(0);
    expect(resolveEffectiveMeasuredHz({ medianMs: 16.67, effectiveHz: undefined })).toBe(60);
    expect(resolveEffectiveMeasuredHz({ medianMs: 41.7, effectiveHz: 0 })).toBe(24);
    expect(resolveEffectiveMeasuredHz({ medianMs: 41.7, effectiveHz: Number.NaN })).toBe(24);

    const healthySeg: ProbeTelemetrySegment = {
      errors: [],
      warnings: [],
      rawFrames: { gameplayFrameDeltas: Array.from({ length: 40 }, () => 16.67), bootFrameDeltas: [] },
      framePacing: {
        totalFrames: 40, medianMs: 16.67, effectiveHz: 60, maxFrameMs: 16.8, p95Ms: 16.8, p99Ms: 16.8,
        over20ms: 0, over33ms: 0, over50ms: 0, droppedFramesVsMedian: 0, maxExcessOverMedianMs: 0.1,
        bootFrames: 0, bootMaxFrameMs: 0,
      },
      longTasks: { supported: true, bootCount: 0, bootMaxMs: 0, gameplayCount: 0, gameplayMaxMs: 0, gameplayTotalMs: 0, totalCount: 0, maxDurationMs: 0 },
      battleEntries: [],
    };
    const corruptZeroSegWithBattle: ProbeTelemetrySegment = {
      ...healthySeg,
      rawFrames: { gameplayFrameDeltas: [], bootFrameDeltas: [] },
      framePacing: {
        ...healthySeg.framePacing,
        totalFrames: 0,
        medianMs: 0,
        effectiveHz: 0,
        maxFrameMs: 0,
        p95Ms: 0,
        p99Ms: 0,
        maxExcessOverMedianMs: 0,
      },
      battleEntries: [
        {
          battleIndex: 1, floor: 1, isBoss: false, speciesId: spA.id,
          expectedTotalMs: 900, expectedInputUnlockMs: 650, hudVisibleMs: 655, entranceDurationMs: 660,
          frameCount: 40, medianMs: 16.67, effectiveHz: 60, maxFrameMs: 16.8, p95FrameMs: 16.8,
          droppedFramesVsMedian: 0, maxExcessOverMedianMs: 0, framesOver20ms: 0, framesOver33ms: 0, framesOver50ms: 0,
          longTasksCount: 0, longTasksMaxMs: 0,
        },
      ],
    };
    const mergedZeroSeg = aggregateProbeTelemetry([healthySeg, corruptZeroSegWithBattle]);
    expect(mergedZeroSeg.battleEntries[0]?.segmentEffectiveHz).toBe(0);
    const zeroSegErrs = validateBattleEntries(
      [{ runLabel: 'r60-zero-seg', motion: 'normal', framePacing: mergedZeroSeg.framePacing, battleEntries: mergedZeroSeg.battleEntries }],
      'normal',
      { requireCanonical60Hz: true },
    );
    expect(zeroSegErrs.some((e) => /invalid segmentEffectiveHz=0/.test(e))).toBe(true);
    const subMsRunFpErrs = validateBattleEntries(
      [
        {
          runLabel: 'r60-subms-run-fp',
          motion: 'normal',
          framePacing: { medianMs: 0.25, effectiveHz: 60 },
          battleEntries: [
            {
              ...corruptZeroSegWithBattle.battleEntries[0]!,
              segmentMedianMs: 16.67,
              segmentEffectiveHz: 60,
            },
          ],
        },
      ],
      'normal',
      { requireCanonical60Hz: true },
    );
    expect(subMsRunFpErrs.some((e) => /invalid\/unmeasured run framePacing medianMs=0\.25/.test(e))).toBe(true);
    // [R60-R2-3][P2] Explicit corrupt run.framePacing.effectiveHz <= 0 / NaN MUST fail closed
    const zeroRunHzErrs = validateBattleEntries(
      [
        {
          runLabel: 'r60-zero-run-hz',
          motion: 'normal',
          framePacing: { medianMs: 16.67, effectiveHz: 0 },
          battleEntries: [
            {
              ...corruptZeroSegWithBattle.battleEntries[0]!,
              segmentMedianMs: 16.67,
              segmentEffectiveHz: 60,
            },
          ],
        },
      ],
      'normal',
      { requireCanonical60Hz: true },
    );
    expect(zeroRunHzErrs.some((e) => /invalid run framePacing effectiveHz=0/.test(e))).toBe(true);
    const zeroRunHzNonCanonErrs = validateBattleEntries(
      [
        {
          runLabel: 'r60-zero-run-hz-noncanon',
          motion: 'normal',
          framePacing: { medianMs: 41.7, effectiveHz: 0 },
          battleEntries: [],
        },
      ],
      'normal',
      { requireCanonical60Hz: false },
    );
    expect(zeroRunHzNonCanonErrs.some((e) => /invalid run framePacing effectiveHz=0/.test(e))).toBe(true);

    // 5. [R60-6][P1] docs/PLAYTEST.md synced through Batch 11O-11V with live 1F hearth verification
    const r53PlaytestMd = fs.readFileSync(path.resolve(REPO_ROOT, 'docs/PLAYTEST.md'), 'utf8');
    expect(r53PlaytestMd).toContain('4dc14a87');
    expect(r53PlaytestMd).toContain('18459372');
    expect(r53PlaytestMd).toContain('b9c3b8b5');
    expect(r53PlaytestMd).toContain('cc44ddf4');
    expect(r53PlaytestMd).toContain('courtyard-hearth-kindled');
    expect(r53PlaytestMd).toContain('#42');
  });

  it('Case #43 (R54): Red-Team R61 4-class closures ([R61-1] R69-B8V <=46px codex grid padding reserve, [R61-2] activeMember Infinity/missing activeIndex & sparse party cap, [R61-3] low-Hz segmentEffectiveHz without segmentMedianMs, [R61-4] forged 1-seg/multi-seg framePacing & boot-mask bypass, [R61-6] PLAYTEST.md Batch 11W-12A sync & shots=ON caliber guard)', () => {
    const seedRun = createShadowRun(42, 5);
    const spA = CONTENT_PACK.species[0]!;
    const spB = CONTENT_PACK.species[1]!;

    // 1. [R61-1][P1] codex_grid_overflow_cue_missing MUST match R69-B8V R2 (`codexModal.ts:1762-1791`)
    //    <=46px permanent padding-bottom reserve gate using `firstElementChild` (both flat & sectioned)
    const runCodexReserveProbe = (opts: {
      readonly scrollHeight: number;
      readonly clientHeight: number;
      readonly scrollTop?: number;
      readonly paneBottom: number;
      readonly gridBottom: number;
      readonly gridClassName?: string;
      readonly hasMoreClass: boolean;
      readonly cueHidden: boolean;
    }) => {
      const cueEl = {
        hidden: opts.cueHidden,
        textContent: '↓ 下滑浏览更多夜兽',
        closest: () => null,
        getBoundingClientRect: () => ({ left: 120, right: 460, top: 470, bottom: 496, width: 340, height: 26 }),
      };
      const gridChild = {
        className: opts.gridClassName ?? 'nc-codex-grid',
        getBoundingClientRect: () => ({
          left: 100,
          right: 520,
          top: 100,
          bottom: opts.gridBottom,
          width: 420,
          height: Math.max(0, opts.gridBottom - 100),
        }),
      };
      const paneEl = {
        hidden: false,
        clientHeight: opts.clientHeight,
        scrollHeight: opts.scrollHeight,
        scrollTop: opts.scrollTop ?? 0,
        firstElementChild: gridChild,
        closest: () => null,
        querySelector: () => gridChild,
        getBoundingClientRect: () => ({
          left: 100,
          right: 520,
          top: 100,
          bottom: opts.paneBottom,
          width: 420,
          height: opts.paneBottom - 100,
        }),
      };
      const wrapEl = {
        hidden: false,
        classList: {
          contains: (cls: string) =>
            cls === 'nc-codex-grid-wrap--has-more-below' ? opts.hasMoreClass : false,
        },
        closest: () => null,
        querySelector: (sel: string) => {
          if (sel === '.nc-codex-grid-pane') return paneEl;
          if (sel === '.nc-codex-grid-scroll-cue') return cueEl;
          return null;
        },
        getBoundingClientRect: () => ({
          left: 100,
          right: 520,
          top: 100,
          bottom: opts.paneBottom,
          width: 420,
          height: opts.paneBottom - 100,
        }),
      };
      const doc = {
        documentElement: { clientWidth: 1280, clientHeight: 720, scrollWidth: 1280, scrollHeight: 720 },
        body: { clientWidth: 1280, clientHeight: 720, scrollWidth: 1280, scrollHeight: 720 },
        querySelector: (sel: string) => {
          if (sel === '.nc-codex-grid-wrap') return wrapEl;
          if (sel === '.nc-codex-grid-pane') return paneEl;
          if (sel === '.nc-codex-grid-scroll-cue') return cueEl;
          return null;
        },
        querySelectorAll: () => [],
      };
      const win: Record<string, unknown> = {
        innerWidth: 1280,
        innerHeight: 720,
        document: doc,
        performance: { now: () => 1000 },
        console: { error: () => {}, warn: () => {} },
        addEventListener: () => {},
        requestAnimationFrame: () => 1,
        cancelAnimationFrame: () => {},
        getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1', overflowX: 'visible' }),
      };
      new Function('window', 'document', 'performance', 'console', PASSIVE_PROBE_SCRIPT)(
        win,
        doc,
        win.performance,
        win.console,
      );
      return (win.__ncPlaytestProbe as { readUiLayoutOverflows: () => readonly { kind: string }[] }).readUiLayoutOverflows();
    };
    // Padding-only band (maxScroll = 30 <= 46, gridBottom=484 <= paneBottom+4=504): cue intentionally hidden -> 0 violations!
    expect(
      runCodexReserveProbe({
        clientHeight: 400,
        scrollHeight: 430,
        paneBottom: 500,
        gridBottom: 484,
        hasMoreClass: false,
        cueHidden: true,
      }).some((s) => s.kind === 'codex_grid_overflow_cue_missing'),
    ).toBe(false);
    // Real content overflow inside <=46px band (sectioned mode `.nc-codex-sections`, gridBottom=520 > 504): missing cue -> MUST flag!
    expect(
      runCodexReserveProbe({
        clientHeight: 400,
        scrollHeight: 430,
        paneBottom: 500,
        gridBottom: 520,
        gridClassName: 'nc-codex-sections',
        hasMoreClass: false,
        cueHidden: true,
      }).some((s) => s.kind === 'codex_grid_overflow_cue_missing'),
    ).toBe(true);

    // 2. [R61-2][P1] verifyDomMatchesShadow sparse party.members cap (<=64), single-read member.hp,
    //    and strict missing activeIndex (no `?? 0` fallback when member[0] holds pactBonusBp affix)
    const pactAffix = CONTENT_PACK.affixes.find((a) => (a.statMod?.pactBonusBp ?? 0) > 0)!;
    expect(pactAffix).toBeDefined();
    let partyHpReads = 0;
    const member0Rec: Record<string, unknown> = {
      ...seedRun.party.members[0]!,
      affixes: [pactAffix.id],
    };
    Object.defineProperty(member0Rec, 'hp', {
      enumerable: true,
      get() {
        partyHpReads += 1;
        if (partyHpReads > 1) throw new TypeError(`TOCTOU party member0.hp re-read #${partyHpReads}`);
        return 60;
      },
    });
    const sparsePartyArr: Array<unknown> = [];
    sparsePartyArr.length = 1_000_000;
    sparsePartyArr[0] = member0Rec;
    const sparsePartyProxy = new Proxy(sparsePartyArr, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop) && Number(prop) >= 64) {
          throw new TypeError(`Unbounded sparse party.members get @ ${prop}`);
        }
        return Reflect.get(target, prop, receiver);
      },
      getOwnPropertyDescriptor(target, prop) {
        if (typeof prop === 'string' && /^\d+$/.test(prop) && Number(prop) >= 64) {
          throw new TypeError(`Unbounded sparse party.members hasOwn @ ${prop}`);
        }
        return Reflect.getOwnPropertyDescriptor(target, prop);
      },
    });
    const foeFront = {
      ...seedRun.party.members[0]!,
      uid: 'r61-foe-0',
      speciesId: spA.id,
      clan: spA.clan,
      element: spA.element,
      row: 'front' as const,
      hp: 50,
      maxHp: 50,
      hostility: 4,
      weakness: 1,
    };
    const foeBack = {
      ...seedRun.party.members[0]!,
      uid: 'r61-foe-1',
      speciesId: spB.id,
      clan: spB.clan,
      element: spB.element,
      row: 'back' as const,
      hp: 50,
      maxHp: 50,
      hostility: 4,
      weakness: 1,
    };
    const missingActiveIdxRefState = {
      ...seedRun,
      phase: 'battle' as const,
      floor: 2,
      party: {
        activeIndex: undefined,
        members: [{ ...seedRun.party.members[0]!, hp: 60, affixes: [pactAffix.id] }],
      },
      battle: {
        encounterId: 'r61-missing-active',
        turn: 1,
        isBoss: false,
        enemies: [foeFront, foeBack],
        pactTargetUid: 'r61-foe-0',
        pactFactors: {
          weakness: 1,
          sameClanCount: 0,
          hostility: 4,
          chanceBp: 2500,
          breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
          bondCondition: null,
          conditionMet: true,
        },
        log: [],
      },
    } as unknown as RunState;
    const missingActiveVm = projectRunStateToViewModel(missingActiveIdxRefState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(missingActiveVm.battle?.binding?.breakdown.relicAffixBonusPct ?? 0).toBe(0);
    expect(missingActiveVm.battle?.binding?.chancePct).not.toBeNull();
    const missingActiveDom: DomSnapshot = {
      ready: true,
      floorBadgeText: `第 2/${seedRun.maxFloors} 层`,
      floor: 2,
      maxFloors: seedRun.maxFloors,
      stepCount: seedRun.stats.stepsTaken,
      relicCount: seedRun.relics.length,
      relicIds: seedRun.relics.map((r) => r.id),
      codexPactedCount: seedRun.codex.pactedSpeciesCount,
      minimapHidden: true,
      playerX: seedRun.dungeon.playerPos.x,
      playerY: seedRun.dungeon.playerPos.y,
      motionBtnText: '动画：完整',
      motionBtnTitle: '',
      motionAttr: 'full',
      osReducedMedia: false,
      bindingBarVisible: true,
      bindingTargetName: missingActiveVm.battle?.binding?.targetName ?? spB.name,
      bindingChancePct: missingActiveVm.battle?.binding?.chancePct ?? null,
      bindingBonusPct: null,
      conditionPillState:
        missingActiveVm.battle?.binding?.bondConditionLabel == null
          ? 'hidden'
          : missingActiveVm.battle?.binding?.conditionMet
            ? 'met'
            : 'unmet',
      battleChasePillVisible: false,
      baseCampOpen: false,
      shrineOpen: false,
      sanctuaryOpen: false,
      vaultOpen: false,
      altarOpen: false,
      eliteTrialOpen: false,
      pactReplaceOpen: false,
      settlementOpen: false,
      settlementOutcome: null,
      partySlots: [
        {
          index: 0,
          empty: false,
          active: false,
          name: CONTENT_PACK.species.find((s) => s.id === seedRun.party.members[0]!.speciesId)?.name ?? '',
          hpText: `60/${seedRun.party.members[0]!.maxHp}`,
          hp: 60,
          maxHp: seedRun.party.members[0]!.maxHp,
        },
      ],
    };
    const sparsePartyState = {
      ...missingActiveIdxRefState,
      party: { activeIndex: undefined, members: sparsePartyProxy },
    } as unknown as RunState;
    expect(
      verifyDomMatchesShadow(missingActiveDom, sparsePartyState, {
        checkCoords: false,
        checkBindingChance: true,
        selectedTargetIndex: 1,
      }),
    ).toEqual([]);
    expect(partyHpReads).toBe(1);

    // 3. [R61-3][P1] validateBattleEntries MUST enforce explicit low-Hz segmentEffectiveHz even when segmentMedianMs is undefined
    const healthyEntry60 = {
      battleIndex: 1,
      floor: 1,
      isBoss: false,
      speciesId: spA.id,
      expectedTotalMs: 900,
      expectedInputUnlockMs: 650,
      hudVisibleMs: 655,
      entranceDurationMs: 660,
      frameCount: 40,
      medianMs: 16.67,
      effectiveHz: 60,
      maxFrameMs: 16.8,
      p95FrameMs: 16.8,
      droppedFramesVsMedian: 0,
      maxExcessOverMedianMs: 0,
      framesOver20ms: 0,
      framesOver33ms: 0,
      framesOver50ms: 0,
      longTasksCount: 0,
      longTasksMaxMs: 0,
    };
    const segHzOnlyCanonErrs = validateBattleEntries(
      [
        {
          runLabel: 'r61-seg-hz-24-no-median',
          motion: 'normal',
          framePacing: { medianMs: 16.67, effectiveHz: 60 },
          battleEntries: [{ ...healthyEntry60, segmentMedianMs: undefined, segmentEffectiveHz: 24 }],
        },
      ],
      'normal',
      { requireCanonical60Hz: true },
    );
    expect(segHzOnlyCanonErrs.some((e) => /canonical 60Hz degraded to 24Hz/.test(e))).toBe(true);
    expect(segHzOnlyCanonErrs.some((e) => /effectiveHz drifted vs segment \(60Hz vs segment 24Hz/.test(e))).toBe(true);
    const segHzOnlyCrossRunErrs = validateBattleEntries(
      [
        {
          runLabel: 'r61-60hz-run',
          motion: 'normal',
          framePacing: { medianMs: 16.67, effectiveHz: 60 },
          battleEntries: [{ ...healthyEntry60 }],
        },
        {
          runLabel: 'r61-24hz-seg-only',
          motion: 'os-reduced',
          framePacing: { medianMs: 16.67, effectiveHz: 60 },
          battleEntries: [
            {
              ...healthyEntry60,
              frameCount: 2,
              segmentMedianMs: undefined,
              segmentEffectiveHz: 24,
            },
          ],
        },
      ],
      'both',
      { requireCanonical60Hz: false },
    );
    expect(
      segHzOnlyCrossRunErrs.some((e) =>
        /motion=both: cross-preset effectiveHz mismatch.*24\.\.60Hz/.test(e),
      ),
    ).toBe(true);
    expect(
      segHzOnlyCrossRunErrs.some((e) =>
        /motion=both: intra-preset effectiveHz spread in os-reduced \(24Hz\.\.60Hz/.test(e),
      ),
    ).toBe(true);

    // 4. [R61-4][P1] aggregateProbeTelemetry MUST poison forged/mismatched medianMs & effectiveHz on
    //    !isValidSegmentFramePacingAndRawFrames (1-seg, 1-seg+invalidBoot, and multi-seg!)
    const forgedSegBase: ProbeTelemetrySegment = {
      errors: [],
      warnings: [],
      rawFrames: {
        gameplayFrameDeltas: Array.from({ length: 40 }, () => 41.7),
        bootFrameDeltas: [],
      },
      framePacing: {
        totalFrames: 40,
        medianMs: 16.67,
        effectiveHz: 60,
        maxFrameMs: 16.8,
        p95Ms: 16.8,
        p99Ms: 16.8,
        over20ms: 0,
        over33ms: 0,
        over50ms: 0,
        droppedFramesVsMedian: 0,
        maxExcessOverMedianMs: 0.1,
        bootFrames: 0,
        bootMaxFrameMs: 0,
      },
      longTasks: {
        supported: true,
        bootCount: 0,
        bootMaxMs: 0,
        gameplayCount: 0,
        gameplayMaxMs: 0,
        gameplayTotalMs: 0,
        totalCount: 0,
        maxDurationMs: 0,
      },
      battleEntries: [{ ...healthyEntry60 }],
    };
    const aggForged1Seg = aggregateProbeTelemetry([forgedSegBase]);
    expect(Number.isNaN(aggForged1Seg.framePacing.medianMs)).toBe(true);
    expect(Number.isNaN(aggForged1Seg.framePacing.effectiveHz)).toBe(true);
    expect(Number.isNaN(aggForged1Seg.framePacing.maxFrameMs)).toBe(true);
    expect(aggForged1Seg.segmentHzDriftWarning).toBeDefined();
    expect(aggForged1Seg.battleEntries[0]?.segmentEffectiveHz).toBe(0);
    expect(
      validateBattleEntries(
        [{ runLabel: 'r61-forged-1seg', motion: 'normal', framePacing: aggForged1Seg.framePacing, battleEntries: aggForged1Seg.battleEntries }],
        'normal',
        { requireCanonical60Hz: true },
      ).some((e) => /invalid\/unmeasured run framePacing medianMs|invalid run framePacing effectiveHz|invalid segmentEffectiveHz/.test(e)),
    ).toBe(true);

    // Invalid bootFrameDeltas MUST NOT bypass !soleFpRawValid gameplay poisoning!
    const aggForgedWithBadBoot = aggregateProbeTelemetry([
      {
        ...forgedSegBase,
        rawFrames: {
          gameplayFrameDeltas: forgedSegBase.rawFrames!.gameplayFrameDeltas,
          bootFrameDeltas: [-1],
        },
      },
    ]);
    expect(Number.isNaN(aggForgedWithBadBoot.framePacing.maxFrameMs)).toBe(true);
    expect(Number.isNaN(aggForgedWithBadBoot.framePacing.effectiveHz)).toBe(true);
    expect(Number.isNaN(aggForgedWithBadBoot.framePacing.bootMaxFrameMs)).toBe(true);

    // Multi-segment [healthy60, forgedSegBase] MUST poison merged medianMs/effectiveHz, warn, and stamp 0Hz!
    const healthySegClean: ProbeTelemetrySegment = {
      ...forgedSegBase,
      rawFrames: { gameplayFrameDeltas: Array.from({ length: 40 }, () => 16.67), bootFrameDeltas: [] },
      battleEntries: [],
    };
    const aggForgedMulti = aggregateProbeTelemetry([healthySegClean, forgedSegBase]);
    expect(Number.isNaN(aggForgedMulti.framePacing.medianMs)).toBe(true);
    expect(Number.isNaN(aggForgedMulti.framePacing.effectiveHz)).toBe(true);
    expect(aggForgedMulti.segmentHzDriftWarning).toBeDefined();
    expect(aggForgedMulti.battleEntries[0]?.segmentEffectiveHz).toBe(0);

    // [R61-R2-1][P1] Multi-segment [healthy60, corruptRawSeg] with negative/NaN raw gameplay frames
    // MUST still emit segmentHzDriftWarning and stamp NaN/0Hz onto battleEntries (not forged 60Hz)!
    const corruptRawSeg: ProbeTelemetrySegment = {
      ...healthySegClean,
      rawFrames: { gameplayFrameDeltas: [16.67, -1], bootFrameDeltas: [] },
      framePacing: { ...healthySegClean.framePacing, totalFrames: 2 },
      battleEntries: [{ ...healthyEntry60 }],
    };
    const aggCorruptRawMulti = aggregateProbeTelemetry([healthySegClean, corruptRawSeg]);
    expect(aggCorruptRawMulti.segmentHzDriftWarning).toBeDefined();
    expect(aggCorruptRawMulti.segmentHzDriftWarning).toContain('seg#2');
    expect(aggCorruptRawMulti.battleEntries[0]?.segmentEffectiveHz).toBe(0);
    expect(Number.isNaN(aggCorruptRawMulti.battleEntries[0]?.segmentMedianMs ?? 0)).toBe(true);

    // 5. [R61-6][P2] auditPlaytestDocSyntax MUST reject shots=ON perf entries lacking canonical caliber tag,
    //    and docs/PLAYTEST.md MUST pass cleanly synced through Batch 11W-12A (802 test files, render-tiles)!
    const untaggedShotsDoc = '- 独立口径 `shots=ON` `r99-vis` **`EXIT=0 (PASS)`**（`80.0s`, `max=33.4ms / 0 LT`）\n';
    const untaggedShotsErrs = auditPlaytestDocSyntax(untaggedShotsDoc, []);
    expect(untaggedShotsErrs.some((e) => /SHOTS=ON \/ NON-COMPARABLE WITH CLEAN PERF/.test(e))).toBe(true);
    const taggedShotsDoc = '- 独立口径 `[SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF]` `shots=ON` `r99-vis` **`EXIT=0 (PASS)`**（`80.0s`, `max=33.4ms / 0 LT`）\n';
    expect(auditPlaytestDocSyntax(taggedShotsDoc, [])).toEqual([]);

    const r54PlaytestMd = fs.readFileSync(path.resolve(REPO_ROOT, 'docs/PLAYTEST.md'), 'utf8');
    expect(r54PlaytestMd).toContain('8bd7afa9');
    expect(r54PlaytestMd).toContain('f1fb0d87');
    expect(r54PlaytestMd).not.toContain('d6c132d6');
    expect(r54PlaytestMd).toContain('ad9c7d81');
    expect(r54PlaytestMd).toContain('8ecb8c0f');
    expect(r54PlaytestMd).toContain('bac79140');
    expect(r54PlaytestMd).toContain('render-tiles');
    expect(r54PlaytestMd).toContain('802');
    expect(r54PlaytestMd).toContain('#43');
  });

  it('Case #44 (R55): R69-B8W 1F hearth minimap legend bilateral parity, Core [R148-Play-2] [R] quick-restart ?seed= URL sync guard, Wave R143/R144 live parity & PLAYTEST.md Batch 12B-12D sync', async () => {
    const seedRun = createShadowRun(42, 5);
    const validHearth = seedRun.floorTheme?.courtyardHearths?.[0]!;
    expect(validHearth).toBeDefined();
    const width = seedRun.dungeon.width;
    const height = seedRun.dungeon.height;

    // 1a. PASSIVE_PROBE_SCRIPT.readDom() MUST report minimapHearthLegendVisible accurately (zero reflow, fail-closed)
    const runMinimapLegendProbe = (opts: {
      readonly panelHidden: boolean;
      readonly itemPresent: boolean;
      readonly itemHidden: boolean;
      readonly ancestorHidden?: boolean;
    }) => {
      const legendItem = opts.itemPresent
        ? {
            hidden: opts.itemHidden,
            closest: (sel: string) => (sel === '[hidden]' && opts.ancestorHidden ? {} : null),
          }
        : null;
      const minimapPanel = {
        hidden: opts.panelHidden,
        querySelector: (sel: string) =>
          sel === '.nc-minimap-legend .nc-legend-item[data-legend-marker="hearth"]'
            ? legendItem
            : null,
      };
      const doc = {
        documentElement: { clientWidth: 1280, clientHeight: 720, scrollWidth: 1280, scrollHeight: 720 },
        body: { clientWidth: 1280, clientHeight: 720, scrollWidth: 1280, scrollHeight: 720 },
        querySelector: (sel: string) => {
          if (sel === '.nc-minimap-panel') return minimapPanel;
          if (sel === '.nc-minimap-legend .nc-legend-item[data-legend-marker="hearth"]') return legendItem;
          return null;
        },
        querySelectorAll: () => [],
      };
      const win: Record<string, unknown> = {
        innerWidth: 1280,
        innerHeight: 720,
        document: doc,
        performance: { now: () => 1000 },
        console: { error: () => {}, warn: () => {} },
        addEventListener: () => {},
        requestAnimationFrame: () => 1,
        cancelAnimationFrame: () => {},
      };
      new Function('window', 'document', 'performance', 'console', PASSIVE_PROBE_SCRIPT)(
        win,
        doc,
        win.performance,
        win.console,
      );
      return (win.__ncPlaytestProbe as { readDom: () => DomSnapshot }).readDom();
    };
    expect(
      runMinimapLegendProbe({ panelHidden: false, itemPresent: true, itemHidden: false })
        .minimapHearthLegendVisible,
    ).toBe(true);
    expect(
      runMinimapLegendProbe({ panelHidden: false, itemPresent: true, itemHidden: true })
        .minimapHearthLegendVisible,
    ).toBe(false);
    expect(
      runMinimapLegendProbe({
        panelHidden: false,
        itemPresent: true,
        itemHidden: false,
        ancestorHidden: true,
      }).minimapHearthLegendVisible,
    ).toBe(false);
    expect(
      runMinimapLegendProbe({ panelHidden: true, itemPresent: true, itemHidden: false })
        .minimapHearthLegendVisible,
    ).toBe(false);
    expect(
      runMinimapLegendProbe({ panelHidden: false, itemPresent: false, itemHidden: false })
        .minimapHearthLegendVisible,
    ).toBe(false);

    // 1b. inspectCourtyardHearthsForView & verifyDomMatchesShadow 1:1 bilateral parity with liveAdapter + hud R69-B8W R2
    const floorIdx = seedRun.dungeon.tiles.findIndex((t, idx) => t !== 'wall' && seedRun.dungeon.explored[idx] === true);
    const wallIdx = seedRun.dungeon.tiles.findIndex((t) => t === 'wall');
    expect(floorIdx).toBeGreaterThanOrEqual(0);
    expect(wallIdx).toBeGreaterThanOrEqual(0);
    const revealedFloorPos = { x: floorIdx % width, y: Math.floor(floorIdx / width) };
    const wallPos = { x: wallIdx % width, y: Math.floor(wallIdx / width) };
    const allFalseFog = Array.from({ length: width * height }, () => false);
    const oneRevealedFog = allFalseFog.slice();
    oneRevealedFog[floorIdx] = true;
    oneRevealedFog[wallIdx] = true;

    const makeBaseExploreDom = (floor: number, hearthLegendVisible: boolean, chipText: string | null): DomSnapshot => ({
      ready: true,
      floorBadgeText: `第 ${floor}/${seedRun.maxFloors} 层`,
      floor,
      maxFloors: seedRun.maxFloors,
      stepCount: seedRun.stats.stepsTaken,
      relicCount: seedRun.relics.length,
      relicIds: seedRun.relics.map((r) => r.id),
      codexPactedCount: seedRun.codex.pactedSpeciesCount,
      minimapHidden: false,
      minimapHearthLegendVisible: hearthLegendVisible,
      floorTelemetryVisible: true,
      floorThemeRuleId: 'standard_lantern',
      floorThemeTidePhase: null,
      floorThemeChipText: chipText,
      playerX: seedRun.dungeon.playerPos.x,
      playerY: seedRun.dungeon.playerPos.y,
      motionBtnText: '动画：完整',
      motionBtnTitle: '',
      motionAttr: 'full',
      osReducedMedia: false,
      bindingBarVisible: false,
      bindingTargetName: '',
      bindingChancePct: null,
      conditionPillState: 'hidden',
      battleChasePillVisible: false,
      baseCampOpen: false,
      shrineOpen: false,
      sanctuaryOpen: false,
      vaultOpen: false,
      altarOpen: false,
      eliteTrialOpen: false,
      pactReplaceOpen: false,
      settlementOpen: false,
      settlementOutcome: null,
      partySlots: seedRun.party.members.map((m, idx) => ({
        index: idx,
        empty: false,
        active: idx === seedRun.party.activeIndex,
        name: CONTENT_PACK.species.find((s) => s.id === m.speciesId)?.name ?? m.speciesId,
        hpText: `${m.hp}/${m.maxHp}`,
        hp: m.hp,
        maxHp: m.maxHp,
      })),
    });

    // (i) Revealed walkable 1F hearth -> true, hidden FoW -> false, wall tile -> false, blank id -> false
    const revealedHearthRun: RunState = {
      ...seedRun,
      floor: 1,
      floorThemeMode: true,
      dungeon: { ...seedRun.dungeon, explored: oneRevealedFog, visible: oneRevealedFog },
      floorTheme: {
        ruleId: 'standard_lantern',
        turn: 1,
        courtyardHearths: [{ ...validHearth, pos: revealedFloorPos, state: 'kindled', turnsRemaining: 7 }],
      },
    };
    const revealedVm = projectRunStateToViewModel(revealedHearthRun, { content: CONTENT_PACK });
    expect(revealedVm.dungeon?.courtyardHearths?.length).toBe(1);
    expect(verifyDomMatchesShadow(makeBaseExploreDom(1, true, '夜灯·炉燃7步'), revealedHearthRun, { checkCoords: false })).toEqual([]);
    expect(
      verifyDomMatchesShadow(makeBaseExploreDom(1, false, '夜灯·炉燃7步'), revealedHearthRun, { checkCoords: false }).some((e) =>
        /minimap 1F hearth legend \(残炉\) mismatch: DOM=false vs shadow=true/.test(e),
      ),
    ).toBe(true);

    // Hidden FoW hearth -> MUST expect legend hidden (0 FoW leak!)
    const hiddenHearthRun: RunState = {
      ...revealedHearthRun,
      dungeon: { ...seedRun.dungeon, explored: allFalseFog, visible: allFalseFog },
    };
    expect(inspectCourtyardHearthsForView(1, true, hiddenHearthRun.floorTheme, hiddenHearthRun.dungeon).hasRevealedMinimapHearth).toBe(false);
    expect(
      verifyDomMatchesShadow(makeBaseExploreDom(1, true, '夜灯·炉燃7步'), hiddenHearthRun, { checkCoords: false }).some((e) =>
        /minimap 1F hearth legend \(残炉\) mismatch: DOM=true vs shadow=false/.test(e),
      ),
    ).toBe(true);

    // Wall tile hearth & blank-id hearth -> false
    expect(
      inspectCourtyardHearthsForView(
        1,
        true,
        { ruleId: 'standard_lantern', turn: 1, courtyardHearths: [{ ...validHearth, pos: wallPos, state: 'dim' }] },
        revealedHearthRun.dungeon,
      ).hasRevealedMinimapHearth,
    ).toBe(false);
    expect(
      inspectCourtyardHearthsForView(
        1,
        true,
        { ruleId: 'standard_lantern', turn: 1, courtyardHearths: [{ ...validHearth, id: '   ', pos: revealedFloorPos, state: 'dim' }] },
        revealedHearthRun.dungeon,
      ).hasRevealedMinimapHearth,
    ).toBe(false);

    // Index 15 vs Index 16 (COURTYARD_HEARTH_VIEW_SCAN_LIMIT = 16 parity with liveAdapter.ts:13164)
    const padInvalid = Array.from({ length: 15 }, (_, i) => ({ ...validHearth, id: '', pos: wallPos, state: 'dim' as const, roomId: i }));
    expect(
      inspectCourtyardHearthsForView(
        1,
        true,
        { ruleId: 'standard_lantern', turn: 1, courtyardHearths: [...padInvalid, { ...validHearth, id: 'h15', pos: revealedFloorPos, state: 'dim' }] },
        revealedHearthRun.dungeon,
      ).hasRevealedMinimapHearth,
    ).toBe(true);
    expect(
      inspectCourtyardHearthsForView(
        1,
        true,
        { ruleId: 'standard_lantern', turn: 1, courtyardHearths: [...padInvalid, { ...validHearth, id: '', pos: wallPos, state: 'dim' }, { ...validHearth, id: 'h16', pos: revealedFloorPos, state: 'dim' }] },
        revealedHearthRun.dungeon,
      ).hasRevealedMinimapHearth,
    ).toBe(false);

    // Throwing turnsRemaining getter skipped fail-closed (mirrors liveAdapter.ts:13270-13283)
    const throwingHearth: Record<string, unknown> = { id: 'h-throw', pos: revealedFloorPos, state: 'dim' };
    Object.defineProperty(throwingHearth, 'turnsRemaining', {
      enumerable: true,
      get() {
        throw new Error('boom-turns');
      },
    });
    expect(
      inspectCourtyardHearthsForView(
        1,
        true,
        { ruleId: 'standard_lantern', turn: 1, courtyardHearths: [throwingHearth as never] },
        revealedHearthRun.dungeon,
      ).hasRevealedMinimapHearth,
    ).toBe(false);

    // 2F strict 1F-only gate: 0 reads of courtyardHearths & legend hidden!
    let f2HearthsReads = 0;
    const f2Theme: Record<string, unknown> = { ruleId: 'standard_lantern', turn: 1 };
    Object.defineProperty(f2Theme, 'courtyardHearths', {
      enumerable: true,
      get() {
        f2HearthsReads += 1;
        throw new Error('Must not read courtyardHearths on 2F');
      },
    });
    expect(inspectCourtyardHearthsForView(2, true, f2Theme as never, revealedHearthRun.dungeon).hasRevealedMinimapHearth).toBe(false);
    expect(f2HearthsReads).toBe(0);

    // [R62-3][P1] MAX_DUNGEON_DIM=128 & MAX_DUNGEON_CELLS=16384 parity with liveAdapter.ts:13753-13795,14127-14130
    for (const [overW, overH] of [
      [129, 10],
      [10, 129],
      [200, 200],
    ] as const) {
      let overReads = 0;
      const overTheme: Record<string, unknown> = { ruleId: 'standard_lantern', turn: 1 };
      Object.defineProperty(overTheme, 'courtyardHearths', {
        enumerable: true,
        get() {
          overReads += 1;
          return [{ ...validHearth, pos: { x: 0, y: 0 }, state: 'kindled', turnsRemaining: 7 }];
        },
      });
      const overDungeon = {
        ...revealedHearthRun.dungeon,
        width: overW,
        height: overH,
        tiles: ['floor' as const],
        explored: [true],
        visible: [true],
      };
      const overSummary = inspectCourtyardHearthsForView(1, true, overTheme as never, overDungeon);
      expect(overSummary, `${overW}x${overH}`).toEqual({
        kindledCount: 0,
        embersCount: 0,
        maxKindledTurns: 0,
        hasRevealedMinimapHearth: false,
      });
      expect(overReads, `${overW}x${overH} must not read courtyardHearths`).toBe(0);
      expect(
        verifyDomMatchesShadow(
          makeBaseExploreDom(1, false, '夜灯'),
          { ...revealedHearthRun, dungeon: overDungeon, floorTheme: overTheme as never },
          { checkCoords: false },
        ),
        `${overW}x${overH} verifyDomMatchesShadow`,
      ).toEqual([]);
    }
    // Exact valid upper boundary 128x128 (16,384 cells) MUST still project revealed 1F hearth
    const maxValidTiles = new Array<string>(128 * 128).fill('wall');
    const maxValidFog = new Array<boolean>(128 * 128).fill(false);
    maxValidTiles[0] = 'floor';
    maxValidFog[0] = true;
    expect(
      inspectCourtyardHearthsForView(
        1,
        true,
        {
          ruleId: 'standard_lantern',
          turn: 1,
          courtyardHearths: [{ ...validHearth, pos: { x: 0, y: 0 }, state: 'kindled', turnsRemaining: 5 }],
        },
        { ...revealedHearthRun.dungeon, width: 128, height: 128, tiles: maxValidTiles as never, explored: maxValidFog, visible: maxValidFog },
      ),
    ).toEqual({
      kindledCount: 1,
      embersCount: 0,
      maxKindledTurns: 5,
      hasRevealedMinimapHearth: true,
    });

    // [R62-4][P2] Revoked proxies passed as floorTheme or dungeon MUST fail closed inside try/catch (no Array.isArray throw)
    const revTheme = Proxy.revocable({}, {});
    revTheme.revoke();
    const revDungeon = Proxy.revocable({}, {});
    revDungeon.revoke();
    expect(inspectCourtyardHearthsForView(1, true, revTheme.proxy as never, revealedHearthRun.dungeon)).toEqual({
      kindledCount: 0,
      embersCount: 0,
      maxKindledTurns: 0,
      hasRevealedMinimapHearth: false,
    });
    expect(inspectCourtyardHearthsForView(1, true, revealedHearthRun.floorTheme, revDungeon.proxy as never)).toEqual({
      kindledCount: 0,
      embersCount: 0,
      maxKindledTurns: 0,
      hasRevealedMinimapHearth: false,
    });

    // [R62-4][P2] Strict single-read TOCTOU across floorThemeMode, floorTheme, ruleId, courtyardHearths & dungeon!
    let toctouFtmReads = 0;
    let toctouFtReads = 0;
    let toctouRuleIdReads = 0;
    let toctouHearthsReads = 0;
    let toctouDungeonReads = 0;
    const singleReadTheme: Record<string, unknown> = { turn: 1 };
    Object.defineProperty(singleReadTheme, 'ruleId', {
      enumerable: true,
      get() {
        toctouRuleIdReads += 1;
        if (toctouRuleIdReads > 1) throw new TypeError(`TOCTOU ruleId re-read #${toctouRuleIdReads}`);
        return 'standard_lantern';
      },
    });
    Object.defineProperty(singleReadTheme, 'courtyardHearths', {
      enumerable: true,
      get() {
        toctouHearthsReads += 1;
        if (toctouHearthsReads > 1) throw new TypeError(`TOCTOU courtyardHearths re-read #${toctouHearthsReads}`);
        return [{ ...validHearth, pos: revealedFloorPos, state: 'kindled', turnsRemaining: 7 }];
      },
    });
    const singleReadState: Record<string, unknown> = {
      ...revealedHearthRun,
      vaultMode: true,
      trapMode: true,
      altarMode: true,
      eliteTrialMode: true,
      secretRoomMode: true,
    };
    Object.defineProperty(singleReadState, 'floorThemeMode', {
      enumerable: true,
      get() {
        toctouFtmReads += 1;
        if (toctouFtmReads > 1) throw new TypeError(`TOCTOU floorThemeMode re-read #${toctouFtmReads}`);
        return true;
      },
    });
    Object.defineProperty(singleReadState, 'floorTheme', {
      enumerable: true,
      get() {
        toctouFtReads += 1;
        if (toctouFtReads > 1) throw new TypeError(`TOCTOU floorTheme re-read #${toctouFtReads}`);
        return singleReadTheme;
      },
    });
    Object.defineProperty(singleReadState, 'dungeon', {
      enumerable: true,
      get() {
        toctouDungeonReads += 1;
        if (toctouDungeonReads > 1) throw new TypeError(`TOCTOU dungeon re-read #${toctouDungeonReads}`);
        return {
          ...revealedHearthRun.dungeon,
          vaults: [],
          traps: [],
          altars: [],
          eliteTrials: [],
          secretRooms: [],
        };
      },
    });
    expect(
      verifyDomMatchesShadow(
        {
          ...makeBaseExploreDom(1, true, '夜灯·炉燃7步'),
          floorTelemetryVaultCount: 0,
          floorTelemetryTrapCount: 0,
          floorTelemetryAltarCount: 0,
          floorTelemetryEliteTrialCount: 0,
          floorTelemetrySecretRoomCount: 0,
        },
        singleReadState as unknown as RunState,
        { checkCoords: false },
      ),
    ).toEqual([]);
    expect(toctouFtmReads).toBe(1);
    expect(toctouFtReads).toBe(1);
    expect(toctouRuleIdReads).toBe(1);
    expect(toctouHearthsReads).toBe(1);
    expect(toctouDungeonReads).toBe(1);

    // [R62-4][P2] When floorThemeMode === false, shadow.floorTheme MUST NOT be read at all (0 reads)
    let disabledFtReads = 0;
    const disabledFtState: Record<string, unknown> = {
      ...revealedHearthRun,
      floorThemeMode: false,
    };
    Object.defineProperty(disabledFtState, 'floorTheme', {
      enumerable: true,
      get() {
        disabledFtReads += 1;
        throw new Error('Must not read floorTheme when floorThemeMode=false');
      },
    });
    expect(
      verifyDomMatchesShadow(
        {
          ...makeBaseExploreDom(1, false, null),
          floorThemeRuleId: null,
        },
        disabledFtState as unknown as RunState,
        { checkCoords: false },
      ),
    ).toEqual([]);
    expect(disabledFtReads).toBe(0);

    // Outside explore (victory & battle): hearth legend MUST NOT be visible!
    expect(
      verifyDomMatchesShadow(
        { ...makeBaseExploreDom(1, true, '夜灯'), settlementOpen: true, settlementOutcome: 'victory', minimapHidden: true },
        { ...revealedHearthRun, phase: 'victory' },
        { checkCoords: false },
      ).some((e) => /unexpected \.nc-legend-item\[data-legend-marker="hearth"\] visible during victory/.test(e)),
    ).toBe(true);
    expect(
      verifyDomMatchesShadow(
        {
          ...makeBaseExploreDom(1, true, '夜灯'),
          minimapHidden: true,
          bindingBarVisible: true,
          floorTelemetryVisible: false,
        },
        { ...revealedHearthRun, phase: 'battle', battle: null },
        { checkCoords: false },
      ).some((e) => /unexpected \.nc-legend-item\[data-legend-marker="hearth"\] visible during battle/.test(e)),
    ).toBe(true);

    // 2. Core [R148-Play-2] verifySeededQuickRestartUrlSync (same-document replaceState, wraparound, reload & stale catches)
    const makeMockRestartPage = (behavior: 'sync' | 'reload' | 'stale', startUrl: string, targetUrl: string) => {
      let currentUrl = startUrl;
      let sentinel: unknown = null;
      let settlementOpen = true;
      let keyPresses = 0;
      const mockPage = {
        evaluate: async <T>(expr: string): Promise<T> => {
          if (expr.includes('__ncR55SeedSyncSentinel =')) {
            const m = /__ncR55SeedSyncSentinel = ("[^"]+")/.exec(expr);
            sentinel = m ? JSON.parse(m[1]!) : null;
            return true as T;
          }
          if (expr.includes('window.location.href')) {
            const qIdx = currentUrl.indexOf('?');
            const hIdx = currentUrl.indexOf('#');
            const search =
              qIdx < 0 ? '' : hIdx >= 0 && hIdx > qIdx ? currentUrl.slice(qIdx, hIdx) : currentUrl.slice(qIdx);
            return { href: currentUrl, search, sentinel } as T;
          }
          // readDomSnapshot call
          return {
            ...makeBaseExploreDom(1, false, '夜灯'),
            settlementOpen,
            settlementOutcome: settlementOpen ? 'gameover' : null,
          } as T;
        },
        pressKey: async () => {
          keyPresses += 1;
          if (behavior === 'sync') {
            currentUrl = targetUrl;
            settlementOpen = false;
          } else if (behavior === 'reload') {
            currentUrl = targetUrl;
            sentinel = null;
            settlementOpen = false;
          }
        },
      };
      return { page: mockPage as unknown as CdpPage, getKeyPresses: () => keyPresses };
    };

    // (2a)-(2e) Run under deterministic fake timers ([R65-3][P1]: zero Windows 15.6ms wall-clock flake!)
    vi.useFakeTimers();
    try {
      const runWithFakeTimers = async <T>(p: Promise<T>, maxAdvanceMs = 200): Promise<T> => {
        let settled = false;
        let result!: T;
        let thrown: unknown;
        let hasThrown = false;
        const tracked = p.then(
          (val) => {
            settled = true;
            result = val;
          },
          (err) => {
            settled = true;
            hasThrown = true;
            thrown = err;
          },
        );
        for (let elapsed = 0; !settled && elapsed <= maxAdvanceMs; elapsed += 5) {
          await vi.advanceTimersByTimeAsync(5);
        }
        await tracked;
        if (hasThrown) throw thrown;
        return result;
      };

      // (2a) Query-free URL -> strict no-op (0 key presses)
      const cleanMock = makeMockRestartPage('sync', 'http://127.0.0.1:16788/', 'http://127.0.0.1:16788/');
      const cleanRes = await runWithFakeTimers(
        verifySeededQuickRestartUrlSync(cleanMock.page, 'http://127.0.0.1:16788/', 42, {
          timeoutMs: 20,
          pollIntervalMs: 1,
        }),
      );
      expect(cleanRes).toEqual({
        checked: false,
        passed: true,
        expectedNextSeed: null,
        observedUrl: null,
        sameDocumentNoReload: true,
        errors: [],
      });
      expect(cleanMock.getKeyPresses()).toBe(0);

      // (2b) Seeded ?seed=42&floors=5#frag -> ?seed=43&floors=5#frag via same-document replaceState
      const syncMock = makeMockRestartPage(
        'sync',
        'http://127.0.0.1:16788/?seed=42&floors=5#frag',
        'http://127.0.0.1:16788/?seed=43&floors=5#frag',
      );
      const syncRes = await runWithFakeTimers(
        verifySeededQuickRestartUrlSync(
          syncMock.page,
          'http://127.0.0.1:16788/?seed=42&floors=5#frag',
          42,
          { timeoutMs: 20, pollIntervalMs: 1, label: 'r55-sync' },
        ),
      );
      expect(syncRes.checked).toBe(true);
      expect(syncRes.passed).toBe(true);
      expect(syncRes.expectedNextSeed).toBe(43);
      expect(syncRes.sameDocumentNoReload).toBe(true);
      expect(syncRes.errors).toEqual([]);

      // (2c) Uint32 wraparound 0xffffffff -> 1 AND [R62-1][P1] prevSeed=0 -> 1 (matches normalizeSeed(0)===0)
      const wrapMock = makeMockRestartPage(
        'sync',
        'http://127.0.0.1:16788/?seed=4294967295&floors=5',
        'http://127.0.0.1:16788/?seed=1&floors=5',
      );
      const wrapRes = await runWithFakeTimers(
        verifySeededQuickRestartUrlSync(
          wrapMock.page,
          'http://127.0.0.1:16788/?seed=4294967295&floors=5',
          0xffffffff,
          { timeoutMs: 20, pollIntervalMs: 1 },
        ),
      );
      expect(wrapRes.passed).toBe(true);
      expect(wrapRes.expectedNextSeed).toBe(1);

      const zeroSeedMock = makeMockRestartPage(
        'sync',
        'http://127.0.0.1:16788/?seed=0&floors=5',
        'http://127.0.0.1:16788/?seed=1&floors=5',
      );
      const zeroSeedRes = await runWithFakeTimers(
        verifySeededQuickRestartUrlSync(
          zeroSeedMock.page,
          'http://127.0.0.1:16788/?seed=0&floors=5',
          0,
          { timeoutMs: 20, pollIntervalMs: 1 },
        ),
      );
      expect(zeroSeedRes.checked).toBe(true);
      expect(zeroSeedRes.passed).toBe(true);
      expect(zeroSeedRes.expectedNextSeed).toBe(1);
      expect(zeroSeedRes.observedUrl).toBe('http://127.0.0.1:16788/?seed=1&floors=5');
      expect(zeroSeedRes.errors).toEqual([]);

      // (2d) Full page reload regression caught (both clean sentinel loss & CDP Execution context destroyed throws!)
      const reloadMock = makeMockRestartPage(
        'reload',
        'http://127.0.0.1:16788/?seed=42&floors=5',
        'http://127.0.0.1:16788/?seed=43&floors=5',
      );
      const reloadRes = await runWithFakeTimers(
        verifySeededQuickRestartUrlSync(
          reloadMock.page,
          'http://127.0.0.1:16788/?seed=42&floors=5',
          42,
          { timeoutMs: 20, pollIntervalMs: 1 },
        ),
      );
      expect(reloadRes.passed).toBe(false);
      expect(reloadRes.sameDocumentNoReload).toBe(false);
      expect(reloadRes.errors.some((e) => /reloaded page instead of history\.replaceState/.test(e))).toBe(true);

      // [R62-2][P1] Transient CDP execution-context destruction during real Chromium reload -> retries & reports reload cleanly (never throws!)
      let transientPollCalls = 0;
      const transientReloadPage = {
        evaluate: async <T>(expr: string): Promise<T> => {
          if (expr.includes('__ncR55SeedSyncSentinel =')) return true as T;
          if (expr.includes('window.location.href')) {
            transientPollCalls += 1;
            if (transientPollCalls === 1) {
              throw new Error('Execution context was destroyed');
            }
            return {
              href: 'http://127.0.0.1:16788/?seed=43&floors=5',
              search: '?seed=43&floors=5',
              sentinel: null,
            } as T;
          }
          return makeBaseExploreDom(1, false, '夜灯') as unknown as T;
        },
        pressKey: async () => {},
      } as unknown as CdpPage;
      const transientReloadRes = await runWithFakeTimers(
        verifySeededQuickRestartUrlSync(
          transientReloadPage,
          'http://127.0.0.1:16788/?seed=42&floors=5',
          42,
          { timeoutMs: 30, pollIntervalMs: 1 },
        ),
      );
      expect(transientReloadRes.checked).toBe(true);
      expect(transientReloadRes.passed).toBe(false);
      expect(transientReloadRes.sameDocumentNoReload).toBe(false);
      expect(transientReloadRes.observedUrl).toBe('http://127.0.0.1:16788/?seed=43&floors=5');
      expect(
        transientReloadRes.errors.some((e) => /reloaded page instead of history\.replaceState/.test(e)),
      ).toBe(true);

      // [R62-2][P1] Persistent CDP evaluate throw until deadline -> fails closed without uncaught throw
      const persistentThrowPage = {
        evaluate: async <T>(expr: string): Promise<T> => {
          if (expr.includes('__ncR55SeedSyncSentinel =')) return true as T;
          throw new Error('Execution context was destroyed');
        },
        pressKey: async () => {},
      } as unknown as CdpPage;
      const persistentThrowRes = await runWithFakeTimers(
        verifySeededQuickRestartUrlSync(
          persistentThrowPage,
          'http://127.0.0.1:16788/?seed=42&floors=5',
          42,
          { timeoutMs: 15, pollIntervalMs: 1 },
        ),
      );
      expect(persistentThrowRes.checked).toBe(true);
      expect(persistentThrowRes.passed).toBe(false);
      expect(persistentThrowRes.sameDocumentNoReload).toBe(false);
      expect(persistentThrowRes.errors.some((e) => /Execution context was destroyed/.test(e))).toBe(true);

      // [R62-2][P1] Setup evaluate/pressKey throw -> fails closed without uncaught throw
      const setupThrowPage = {
        evaluate: async () => {
          throw new Error('CDP session closed during sentinel setup');
        },
        pressKey: async () => {},
      } as unknown as CdpPage;
      const setupThrowRes = await runWithFakeTimers(
        verifySeededQuickRestartUrlSync(
          setupThrowPage,
          'http://127.0.0.1:16788/?seed=42&floors=5',
          42,
          { timeoutMs: 15, pollIntervalMs: 1 },
        ),
      );
      expect(setupThrowRes.checked).toBe(true);
      expect(setupThrowRes.passed).toBe(false);
      expect(setupThrowRes.sameDocumentNoReload).toBe(false);
      expect(setupThrowRes.errors.some((e) => /CDP session closed during sentinel setup/.test(e))).toBe(true);

      // (2e) Stale ?seed=42 URL caught
      const staleMock = makeMockRestartPage(
        'stale',
        'http://127.0.0.1:16788/?seed=42&floors=5',
        'http://127.0.0.1:16788/?seed=43&floors=5',
      );
      const staleRes = await runWithFakeTimers(
        verifySeededQuickRestartUrlSync(
          staleMock.page,
          'http://127.0.0.1:16788/?seed=42&floors=5',
          42,
          { timeoutMs: 20, pollIntervalMs: 1 },
        ),
      );
      expect(staleRes.passed).toBe(false);
      expect(staleRes.errors.some((e) => /expected URL ".*seed=43.*" after \[R\] restart/.test(e))).toBe(true);
    } finally {
      vi.useRealTimers();
    }

    // 3. Wave R143 (impactPreview enemy on_hit retaliation) & Wave R144 / [R149-Play-2] (Boss phase banner 净异留虚弱)
    const mirrorSp = CONTENT_PACK.species.find((s) => s.id === 'seal_mirror')!;
    const saltSp = CONTENT_PACK.species.find((s) => s.id === 'corrode_salt')!;
    expect(mirrorSp).toBeDefined();
    expect(saltSp).toBeDefined();
    const attacker = seedRun.party.members[seedRun.party.activeIndex]!;
    const r143BattleRun = {
      ...seedRun,
      phase: 'battle' as const,
      floor: 2,
      party: {
        ...seedRun.party,
        members: seedRun.party.members.map((m, idx) =>
          idx === seedRun.party.activeIndex ? { ...m, hp: m.maxHp, atk: 12, charge: 4, maxCharge: 4 } : m,
        ),
      },
      battle: {
        encounterId: 'r55-r143-on-hit',
        turn: 1,
        isBoss: false,
        enemies: [
          {
            ...attacker,
            uid: 'foe-mirror',
            speciesId: mirrorSp.id,
            name: mirrorSp.name,
            clan: mirrorSp.clan,
            element: mirrorSp.element,
            row: 'front' as const,
            hp: 120,
            maxHp: 120,
            def: 1,
            shield: 0,
            skillIds: mirrorSp.skillIds,
            hostility: 2,
            weakness: 0,
            statuses: [],
          },
          {
            ...attacker,
            uid: 'foe-salt',
            speciesId: saltSp.id,
            name: saltSp.name,
            clan: saltSp.clan,
            element: saltSp.element,
            row: 'back' as const,
            hp: 120,
            maxHp: 120,
            def: 1,
            shield: 0,
            skillIds: saltSp.skillIds,
            hostility: 2,
            weakness: 0,
            statuses: [],
          },
        ],
        pactTargetUid: 'foe-mirror',
        pactFactors: null,
        log: [],
      },
    } as unknown as RunState;
    const r143VmFront = projectRunStateToViewModel(r143BattleRun, { content: CONTENT_PACK, selectedTargetIndex: 0 });
    expect(
      r143VmFront.battle?.activeSkills?.some((sk) => (sk.impactPreview?.effectSummary ?? '').includes('敌反「鉴影反印」')),
    ).toBe(true);
    const r143VmBack = projectRunStateToViewModel(r143BattleRun, { content: CONTENT_PACK, selectedTargetIndex: 1 });
    expect(
      r143VmBack.battle?.activeSkills?.some((sk) => (sk.impactPreview?.effectSummary ?? '').includes('敌反「颓垣返盾」')),
    ).toBe(true);

    // Wave R144: all 7 canonical boss phase transitions across 5 archetypes + coalesced BossStageDirector canvas text
    for (const [arch, toPhase] of [
      ['f3_abyss', 2],
      ['f3_kiln', 2],
      ['f3_fume', 2],
      ['f5_warden_brazier', 2],
      ['f5_warden_brazier', 3],
      ['f5_abyss_fume', 2],
      ['f5_abyss_fume', 3],
    ] as const) {
      expect(doesBossPhaseTransitionCleanseMinor(arch, toPhase), `${arch}->P${toPhase}`).toBe(true);
    }
    expect(doesBossPhaseTransitionCleanseMinor('__proto__', 2)).toBe(false);
    expect(doesBossPhaseTransitionCleanseMinor('f3_abyss', 1)).toBe(false);

    const director = new BossStageDirector({ reducedMotion: true });
    director.triggerPhaseChange({
      fromPhase: 1,
      toPhase: 2,
      phaseTitle: '焦瘴合围',
      detailTag: '护盾 +30 · 速度 +1 · 净异留虚弱',
    });
    director.triggerPhaseChange({
      fromPhase: 2,
      toPhase: 3,
      phaseTitle: '瘴渊覆潮',
      detailTag: '护盾 +40 · 速度 +1 · 净异留虚弱',
    });
    director.update(180);
    const drawnTexts: string[] = [];
    const mockCtx = {
      save: () => {},
      restore: () => {},
      beginPath: () => {},
      closePath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      quadraticCurveTo: () => {},
      arc: () => {},
      fill: () => {},
      stroke: () => {},
      fillRect: () => {},
      strokeRect: () => {},
      clearRect: () => {},
      clip: () => {},
      translate: () => {},
      scale: () => {},
      rotate: () => {},
      setLineDash: () => {},
      createLinearGradient: () => ({ addColorStop: () => {} }),
      createRadialGradient: () => ({ addColorStop: () => {} }),
      measureText: (txt: string) => ({ width: txt.length * 8 }),
      fillText: (txt: string) => {
        drawnTexts.push(txt);
      },
      strokeText: () => {},
      globalAlpha: 1,
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      shadowColor: '',
      shadowBlur: 0,
    } as unknown as CanvasRenderingContext2D;
    director.drawOverlay(mockCtx, 1280, 720);
    const cleanseLines = drawnTexts.filter((t) => t.includes('净异留虚弱'));
    expect(cleanseLines.length).toBeGreaterThanOrEqual(1);
    expect(cleanseLines.every((t) => t.split('净异留虚弱').length - 1 === 1)).toBe(true);
    expect(drawnTexts.every((t) => !t.includes('净异留弱'))).toBe(true);

    // 4. docs/PLAYTEST.md synced through Batch 12B-12D (b177e517 / d10b76a7 / fa8668d6, 811 test files, R102-R105)
    const r55PlaytestMd = fs.readFileSync(path.resolve(REPO_ROOT, 'docs/PLAYTEST.md'), 'utf8');
    expect(r55PlaytestMd).toContain('b177e517');
    expect(r55PlaytestMd).toContain('d10b76a7');
    expect(r55PlaytestMd).toContain('fa8668d6');
    expect(r55PlaytestMd).toContain('cf55dba7');
    const r55TestFileCount = Number.parseInt(
      /全仓单测文件扩展至\s*\*\*`(\d+)`\*\*/.exec(r55PlaytestMd)?.[1] ?? '0',
      10,
    );
    expect(r55TestFileCount).toBeGreaterThanOrEqual(811);
    expect(r55PlaytestMd).toContain('#44');
  });

  it('Case #45 (R56): R69-B8Y 2F stele brazier minimap legend (古炉) bilateral parity, .nc-whisper-bar line-clamp sliver diagnostic, Wave R146 Boss EoT lethal coach & PLAYTEST.md Batch 12E-12F sync', () => {
    const seedRun = createShadowRun(42, 5);
    const width = seedRun.dungeon.width;
    const height = seedRun.dungeon.height;
    const floorIdx = seedRun.dungeon.tiles.findIndex((t, idx) => t !== 'wall' && seedRun.dungeon.explored[idx] === true);
    const wallIdx = seedRun.dungeon.tiles.findIndex((t) => t === 'wall');
    expect(floorIdx).toBeGreaterThanOrEqual(0);
    expect(wallIdx).toBeGreaterThanOrEqual(0);
    const revealedFloorPos = { x: floorIdx % width, y: Math.floor(floorIdx / width) };
    const wallPos = { x: wallIdx % width, y: Math.floor(wallIdx / width) };
    const allFalseFog = Array.from({ length: width * height }, () => false);
    const oneRevealedFog = allFalseFog.slice();
    oneRevealedFog[floorIdx] = true;
    oneRevealedFog[wallIdx] = true;

    // 1a. PASSIVE_PROBE_SCRIPT.readDom() MUST report minimapBrazierLegendVisible accurately (zero reflow, fail-closed)
    const runBrazierLegendProbe = (opts: {
      readonly panelHidden: boolean;
      readonly itemPresent: boolean;
      readonly itemHidden: boolean;
      readonly ancestorHidden?: boolean;
    }) => {
      let layoutReads = 0;
      const legendItem = opts.itemPresent
        ? {
            hidden: opts.itemHidden,
            closest: (sel: string) => (sel === '[hidden]' && opts.ancestorHidden ? {} : null),
            get clientHeight() {
              layoutReads += 1;
              return 14;
            },
            get scrollHeight() {
              layoutReads += 1;
              return 14;
            },
          }
        : null;
      const minimapPanel = {
        hidden: opts.panelHidden,
        querySelector: (sel: string) =>
          sel === '.nc-minimap-legend .nc-legend-item[data-legend-marker="brazier"]'
            ? legendItem
            : null,
      };
      const doc = {
        documentElement: { clientWidth: 1280, clientHeight: 720, scrollWidth: 1280, scrollHeight: 720 },
        body: { clientWidth: 1280, clientHeight: 720, scrollWidth: 1280, scrollHeight: 720 },
        querySelector: (sel: string) => {
          if (sel === '.nc-minimap-panel') return minimapPanel;
          if (sel === '.nc-minimap-legend .nc-legend-item[data-legend-marker="brazier"]') return legendItem;
          return null;
        },
        querySelectorAll: () => [],
      };
      const win: Record<string, unknown> = {
        innerWidth: 1280,
        innerHeight: 720,
        document: doc,
        performance: { now: () => 1000 },
        console: { error: () => {}, warn: () => {} },
        addEventListener: () => {},
        requestAnimationFrame: () => 1,
        cancelAnimationFrame: () => {},
      };
      new Function('window', 'document', 'performance', 'console', PASSIVE_PROBE_SCRIPT)(
        win,
        doc,
        win.performance,
        win.console,
      );
      const dom = (win.__ncPlaytestProbe as { readDom: () => Record<string, unknown> }).readDom();
      return { visible: dom.minimapBrazierLegendVisible, layoutReads };
    };
    expect(runBrazierLegendProbe({ panelHidden: false, itemPresent: true, itemHidden: false })).toEqual({
      visible: true,
      layoutReads: 0,
    });
    expect(runBrazierLegendProbe({ panelHidden: false, itemPresent: true, itemHidden: true })).toEqual({
      visible: false,
      layoutReads: 0,
    });
    expect(
      runBrazierLegendProbe({ panelHidden: false, itemPresent: true, itemHidden: false, ancestorHidden: true }),
    ).toEqual({ visible: false, layoutReads: 0 });
    expect(runBrazierLegendProbe({ panelHidden: true, itemPresent: true, itemHidden: false })).toEqual({
      visible: false,
      layoutReads: 0,
    });
    expect(runBrazierLegendProbe({ panelHidden: false, itemPresent: false, itemHidden: false })).toEqual({
      visible: false,
      layoutReads: 0,
    });

    // 1b. verifyDomMatchesShadow 2F stele brazier minimap legend (古炉) bilateral parity
    const makeBaseExploreDom = (floor: number, brazierLegendVisible: boolean): DomSnapshot =>
      ({
        ready: true,
        floorBadgeText: `第 ${floor}/${seedRun.maxFloors} 层`,
        floor,
        maxFloors: seedRun.maxFloors,
        stepCount: seedRun.stats.stepsTaken,
        relicCount: seedRun.relics.length,
        relicIds: seedRun.relics.map((r) => r.id),
        codexPactedCount: seedRun.codex.pactedSpeciesCount,
        minimapHidden: false,
        minimapHearthLegendVisible: false,
        minimapBrazierLegendVisible: brazierLegendVisible,
        floorTelemetryVisible: true,
        floorThemeRuleId: 'stele_mist',
        floorThemeTidePhase: null,
        floorThemeChipText: '碑雾·视野5·灯1',
        playerX: seedRun.dungeon.playerPos.x,
        playerY: seedRun.dungeon.playerPos.y,
        motionBtnText: '动画：完整',
        motionBtnTitle: '',
        motionAttr: 'full',
        osReducedMedia: false,
        bindingBarVisible: false,
        bindingTargetName: '',
        bindingChancePct: null,
        conditionPillState: 'hidden',
        battleChasePillVisible: false,
        baseCampOpen: false,
        shrineOpen: false,
        sanctuaryOpen: false,
        vaultOpen: false,
        altarOpen: false,
        eliteTrialOpen: false,
        pactReplaceOpen: false,
        settlementOpen: false,
        settlementOutcome: null,
        partySlots: seedRun.party.members.map((m, idx) => ({
          index: idx,
          empty: false,
          active: idx === seedRun.party.activeIndex,
          name: CONTENT_PACK.species.find((s) => s.id === m.speciesId)?.name ?? m.speciesId,
          hpText: `${m.hp}/${m.maxHp}`,
          hp: m.hp,
          maxHp: m.maxHp,
        })),
      }) as DomSnapshot;

    const revealedBrazierRun: RunState = {
      ...seedRun,
      floor: 2,
      floorThemeMode: true,
      dungeon: { ...seedRun.dungeon, explored: oneRevealedFog, visible: oneRevealedFog },
      floorTheme: {
        ruleId: 'stele_mist',
        turn: 1,
        steleBraziers: [
          { id: 'b0', roomId: 0, pos: revealedFloorPos, state: 'unlit', turnsRemaining: 0, lightRadius: 6, alertRadius: 4 },
        ],
      },
    };
    const revealedVm = projectRunStateToViewModel(revealedBrazierRun, { content: CONTENT_PACK });
    expect(revealedVm.dungeon?.steleBraziers?.length).toBe(1);
    expect(verifyDomMatchesShadow(makeBaseExploreDom(2, true), revealedBrazierRun, { checkCoords: false })).toEqual([]);
    expect(
      verifyDomMatchesShadow(makeBaseExploreDom(2, false), revealedBrazierRun, { checkCoords: false }).some((e) =>
        /minimap 2F brazier legend \(古炉\) mismatch: DOM=false vs shadow=true/.test(e),
      ),
    ).toBe(true);

    // Hidden FoW brazier -> MUST expect 古炉 legend hidden (0 FoW leak!)
    const hiddenBrazierRun: RunState = {
      ...revealedBrazierRun,
      dungeon: { ...seedRun.dungeon, explored: allFalseFog, visible: allFalseFog },
    };
    expect(
      verifyDomMatchesShadow(makeBaseExploreDom(2, true), hiddenBrazierRun, { checkCoords: false }).some((e) =>
        /minimap 2F brazier legend \(古炉\) mismatch: DOM=true vs shadow=false/.test(e),
      ),
    ).toBe(true);

    // Non-2F strict gate (1F/3F): 0 reads of steleBraziers & 古炉 legend hidden!
    let f3BrazierReads = 0;
    const f3Theme: Record<string, unknown> = { ruleId: 'stele_mist', turn: 1 };
    Object.defineProperty(f3Theme, 'steleBraziers', {
      enumerable: true,
      get() {
        f3BrazierReads += 1;
        throw new Error('Must not read steleBraziers on non-2F');
      },
    });
    expect(
      verifyDomMatchesShadow(
        makeBaseExploreDom(3, false),
        { ...revealedBrazierRun, floor: 3, floorTheme: f3Theme as never },
        { checkCoords: false },
      ),
    ).toEqual([]);
    expect(f3BrazierReads).toBe(0);

    // Wall tile, invalid state, throwing turnsRemaining getter -> skipped fail-closed
    expect(
      inspectSteleBraziersForView(
        2,
        true,
        { ruleId: 'stele_mist', turn: 1, steleBraziers: [{ pos: wallPos, state: 'unlit' }] } as never,
        revealedBrazierRun.dungeon,
      ).hasRevealedMinimapBrazier,
    ).toBe(false);
    expect(
      inspectSteleBraziersForView(
        2,
        true,
        { ruleId: 'stele_mist', turn: 1, steleBraziers: [{ pos: revealedFloorPos, state: 'bogus' }] } as never,
        revealedBrazierRun.dungeon,
      ).hasRevealedMinimapBrazier,
    ).toBe(false);
    const throwingBrazier: Record<string, unknown> = { pos: revealedFloorPos, state: 'lit' };
    Object.defineProperty(throwingBrazier, 'turnsRemaining', {
      enumerable: true,
      get() {
        throw new Error('boom-brazier-turns');
      },
    });
    expect(
      inspectSteleBraziersForView(
        2,
        true,
        { ruleId: 'stele_mist', turn: 1, steleBraziers: [throwingBrazier] } as never,
        revealedBrazierRun.dungeon,
      ),
    ).toEqual({ hasRevealedMinimapBrazier: false, projectedCount: 0 });

    // [R63-3][P2] Non-'lit' ('unlit'/'spent') braziers MUST NOT read turnsRemaining (matches liveAdapter.ts:14161 & hud.ts:2043-2048)
    for (const nonLitState of ['unlit', 'spent'] as const) {
      let nonLitTurnsReads = 0;
      const nonLitBrazier: Record<string, unknown> = { pos: revealedFloorPos, state: nonLitState };
      Object.defineProperty(nonLitBrazier, 'turnsRemaining', {
        enumerable: true,
        get() {
          nonLitTurnsReads += 1;
          throw new Error(`Must not read turnsRemaining for ${nonLitState}`);
        },
      });
      expect(
        inspectSteleBraziersForView(
          2,
          true,
          { ruleId: 'stele_mist', turn: 1, steleBraziers: [nonLitBrazier] } as never,
          revealedBrazierRun.dungeon,
        ),
        `nonLitState=${nonLitState}`,
      ).toEqual({ hasRevealedMinimapBrazier: true, projectedCount: 1 });
      expect(nonLitTurnsReads, `nonLitState=${nonLitState} 0 turnsRemaining reads`).toBe(0);
    }

    // MAX_DUNGEON_DIM=128 & MAX_DUNGEON_CELLS=16384 parity (0 reads on oversized; 128x128 valid)
    for (const [overW, overH] of [
      [129, 10],
      [10, 129],
      [200, 200],
    ] as const) {
      let overBrazierReads = 0;
      const overTheme: Record<string, unknown> = { ruleId: 'stele_mist', turn: 1 };
      Object.defineProperty(overTheme, 'steleBraziers', {
        enumerable: true,
        get() {
          overBrazierReads += 1;
          return [{ pos: { x: 0, y: 0 }, state: 'lit', turnsRemaining: 4 }];
        },
      });
      expect(
        inspectSteleBraziersForView(
          2,
          true,
          overTheme as never,
          { ...revealedBrazierRun.dungeon, width: overW, height: overH, tiles: ['floor' as const], explored: [true], visible: [true] },
        ),
        `${overW}x${overH}`,
      ).toEqual({ hasRevealedMinimapBrazier: false, projectedCount: 0 });
      expect(overBrazierReads, `${overW}x${overH} 0 reads`).toBe(0);
    }
    const maxBrazierTiles = new Array<string>(128 * 128).fill('wall');
    const maxBrazierFog = new Array<boolean>(128 * 128).fill(false);
    maxBrazierTiles[0] = 'floor';
    maxBrazierFog[0] = true;
    expect(
      inspectSteleBraziersForView(
        2,
        true,
        { ruleId: 'stele_mist', turn: 1, steleBraziers: [{ pos: { x: 0, y: 0 }, state: 'spent', turnsRemaining: 0 }] } as never,
        { ...revealedBrazierRun.dungeon, width: 128, height: 128, tiles: maxBrazierTiles as never, explored: maxBrazierFog, visible: maxBrazierFog },
      ),
    ).toEqual({ hasRevealedMinimapBrazier: true, projectedCount: 1 });

    // MAX_MINIMAP_STELE_BRAZIERS=64 cap parity (matching hud.ts:2015) + 1e8 sparse DoS guard
    const hiddenPos = { x: wallPos.x, y: wallPos.y };
    const unrevealedWalkableIdx = seedRun.dungeon.tiles.findIndex((t, idx) => t !== 'wall' && idx !== floorIdx);
    const unrevealedWalkablePos =
      unrevealedWalkableIdx >= 0
        ? { x: unrevealedWalkableIdx % width, y: Math.floor(unrevealedWalkableIdx / width) }
        : hiddenPos;
    const sixtyFourHidden = Array.from({ length: 64 }, () => ({ pos: unrevealedWalkablePos, state: 'unlit' }));
    expect(
      inspectSteleBraziersForView(
        2,
        true,
        {
          ruleId: 'stele_mist',
          turn: 1,
          steleBraziers: [...sixtyFourHidden, { pos: revealedFloorPos, state: 'lit', turnsRemaining: 5 }],
        } as never,
        revealedBrazierRun.dungeon,
      ),
    ).toEqual({ hasRevealedMinimapBrazier: false, projectedCount: 64 });
    const sparseBraziers = new Array(100_000_000);
    sparseBraziers[0] = { pos: revealedFloorPos, state: 'unlit' };
    expect(
      inspectSteleBraziersForView(
        2,
        true,
        { ruleId: 'stele_mist', turn: 1, steleBraziers: sparseBraziers } as never,
        revealedBrazierRun.dungeon,
      ),
    ).toEqual({ hasRevealedMinimapBrazier: true, projectedCount: 1 });

    // Revoked proxy safety (including dungeon.tiles/explored/visible [R63-2][P2]!) + strict single-read TOCTOU
    const revBrazierTheme = Proxy.revocable({}, {});
    revBrazierTheme.revoke();
    expect(inspectSteleBraziersForView(2, true, revBrazierTheme.proxy as never, revealedBrazierRun.dungeon)).toEqual({
      hasRevealedMinimapBrazier: false,
      projectedCount: 0,
    });
    const revArr = Proxy.revocable([], {});
    revArr.revoke();
    for (const field of ['tiles', 'explored', 'visible'] as const) {
      const revGridDungeon = { ...revealedBrazierRun.dungeon, [field]: revArr.proxy };
      expect(
        inspectSteleBraziersForView(2, true, revealedBrazierRun.floorTheme, revGridDungeon as never),
        `steleBraziers revoked dungeon.${field}`,
      ).toEqual({ hasRevealedMinimapBrazier: false, projectedCount: 0 });
      expect(
        inspectCourtyardHearthsForView(
          1,
          true,
          { ruleId: 'standard_lantern', turn: 1, courtyardHearths: [{ id: 'h0', roomId: 0, pos: revealedFloorPos, state: 'dim', turnsRemaining: 0, emberRadius: 2, kindledRadius: 5 }] },
          revGridDungeon as never,
        ),
        `courtyardHearths revoked dungeon.${field}`,
      ).toEqual({ kindledCount: 0, embersCount: 0, maxKindledTurns: 0, hasRevealedMinimapHearth: false });
    }
    let bFtmReads = 0;
    let bFtReads = 0;
    let bRuleReads = 0;
    let bListReads = 0;
    let bDungeonReads = 0;
    const singleBrazierTheme: Record<string, unknown> = { turn: 1 };
    Object.defineProperty(singleBrazierTheme, 'ruleId', {
      enumerable: true,
      get() {
        bRuleReads += 1;
        if (bRuleReads > 1) throw new TypeError(`TOCTOU ruleId re-read #${bRuleReads}`);
        return 'stele_mist';
      },
    });
    Object.defineProperty(singleBrazierTheme, 'steleBraziers', {
      enumerable: true,
      get() {
        bListReads += 1;
        if (bListReads > 1) throw new TypeError(`TOCTOU steleBraziers re-read #${bListReads}`);
        return [{ pos: revealedFloorPos, state: 'lit', turnsRemaining: 5 }];
      },
    });
    const singleBrazierState: Record<string, unknown> = { ...revealedBrazierRun };
    Object.defineProperty(singleBrazierState, 'floorThemeMode', {
      enumerable: true,
      get() {
        bFtmReads += 1;
        if (bFtmReads > 1) throw new TypeError(`TOCTOU floorThemeMode re-read #${bFtmReads}`);
        return true;
      },
    });
    Object.defineProperty(singleBrazierState, 'floorTheme', {
      enumerable: true,
      get() {
        bFtReads += 1;
        if (bFtReads > 1) throw new TypeError(`TOCTOU floorTheme re-read #${bFtReads}`);
        return singleBrazierTheme;
      },
    });
    Object.defineProperty(singleBrazierState, 'dungeon', {
      enumerable: true,
      get() {
        bDungeonReads += 1;
        if (bDungeonReads > 1) throw new TypeError(`TOCTOU dungeon re-read #${bDungeonReads}`);
        return revealedBrazierRun.dungeon;
      },
    });
    expect(verifyDomMatchesShadow(makeBaseExploreDom(2, true), singleBrazierState as unknown as RunState, { checkCoords: false })).toEqual([]);
    expect([bFtmReads, bFtReads, bRuleReads, bListReads, bDungeonReads]).toEqual([1, 1, 1, 1, 1]);

    // floorThemeMode=false -> 0 reads of floorTheme
    let bDisabledFtReads = 0;
    const bDisabledState: Record<string, unknown> = { ...revealedBrazierRun, floorThemeMode: false };
    Object.defineProperty(bDisabledState, 'floorTheme', {
      enumerable: true,
      get() {
        bDisabledFtReads += 1;
        throw new Error('Must not read floorTheme when floorThemeMode=false');
      },
    });
    expect(
      verifyDomMatchesShadow(
        { ...makeBaseExploreDom(2, false), floorThemeRuleId: null, floorThemeChipText: null },
        bDisabledState as unknown as RunState,
        { checkCoords: false },
      ),
    ).toEqual([]);
    expect(bDisabledFtReads).toBe(0);

    // Non-explore (victory & battle) rejects minimapBrazierLegendVisible=true
    expect(
      verifyDomMatchesShadow(
        { ...makeBaseExploreDom(2, true), settlementOpen: true, settlementOutcome: 'victory', minimapHidden: true },
        { ...revealedBrazierRun, phase: 'victory' },
        { checkCoords: false },
      ).some((e) => /unexpected \.nc-legend-item\[data-legend-marker="brazier"\] visible during victory/.test(e)),
    ).toBe(true);
    expect(
      verifyDomMatchesShadow(
        { ...makeBaseExploreDom(2, true), minimapHidden: true, bindingBarVisible: true, floorTelemetryVisible: false },
        { ...revealedBrazierRun, phase: 'battle', battle: null },
        { checkCoords: false },
      ).some((e) => /unexpected \.nc-legend-item\[data-legend-marker="brazier"\] visible during battle/.test(e)),
    ).toBe(true);

    // 2. .nc-whisper-bar 2-line clamp sliver informational diagnostic (`whisper_bar_line_clamp_sliver`)
    const runWhisperSliverProbe = (opts: {
      readonly scrollHeight: number;
      readonly clientHeight: number;
      readonly paddingBottom: string;
      readonly webkitLineClamp: string;
      readonly lineClamp?: string;
      readonly rangeLineTops?: readonly number[];
      readonly elBottom?: number;
      readonly childClamp?: {
        readonly scrollHeight: number;
        readonly clientHeight: number;
        readonly paddingBottom: string;
        readonly webkitLineClamp: string;
        readonly lineClamp?: string;
        readonly rangeLineTops: readonly number[];
        readonly elBottom: number;
      };
    }): readonly UiLayoutOverflowSample[] => {
      const childEl = opts.childClamp
        ? {
            hidden: false,
            textContent: '#702 首领蓄力长文测试超两行文本溢出测试内容',
            clientWidth: 320,
            scrollWidth: 320,
            clientHeight: opts.childClamp.clientHeight,
            scrollHeight: opts.childClamp.scrollHeight,
            getBoundingClientRect: () => ({
              top: 52,
              bottom: opts.childClamp!.elBottom,
              left: 20,
              right: 340,
              width: 320,
              height: opts.childClamp!.elBottom - 52,
            }),
            _style: {
              overflowX: 'hidden',
              overflowY: 'hidden',
              webkitLineClamp: opts.childClamp.webkitLineClamp,
              lineClamp: opts.childClamp.lineClamp ?? opts.childClamp.webkitLineClamp,
              paddingBottom: opts.childClamp.paddingBottom,
              borderBottomWidth: '0px',
              lineHeight: '15px',
            },
            _lineTops: opts.childClamp.rangeLineTops,
          }
        : null;
      const whisperEl = {
        hidden: false,
        textContent: '#702 首领蓄力长文测试超两行文本溢出测试内容',
        clientWidth: 320,
        scrollWidth: 320,
        clientHeight: opts.clientHeight,
        scrollHeight: opts.scrollHeight,
        firstElementChild: childEl,
        closest: () => null,
        getBoundingClientRect: () => ({
          top: 50,
          bottom: opts.elBottom ?? 84,
          left: 20,
          right: 340,
          width: 320,
          height: (opts.elBottom ?? 84) - 50,
        }),
        _style: {
          overflowX: 'hidden',
          overflowY: 'hidden',
          webkitLineClamp: opts.webkitLineClamp,
          lineClamp: opts.lineClamp ?? opts.webkitLineClamp,
          paddingBottom: opts.paddingBottom,
          borderBottomWidth: '0px',
          lineHeight: '15px',
        },
        _lineTops: opts.rangeLineTops,
      };
      let selectedNode: { _lineTops?: readonly number[] } | null = null;
      const doc = {
        documentElement: { clientWidth: 1280, clientHeight: 720, scrollWidth: 1280, scrollHeight: 720 },
        body: { clientWidth: 1280, clientHeight: 720, scrollWidth: 1280, scrollHeight: 720 },
        querySelector: (sel: string) => (sel === '.nc-whisper-bar' ? whisperEl : null),
        querySelectorAll: () => [],
        createRange: () => ({
          selectNodeContents: (node: { _lineTops?: readonly number[] }) => {
            selectedNode = node;
          },
          getClientRects: () =>
            (selectedNode?._lineTops ?? []).map((top) => ({
              top,
              bottom: top + 15,
              left: 20,
              right: 320,
              width: 300,
              height: 15,
            })),
        }),
      };
      const win: Record<string, unknown> = {
        innerWidth: 1280,
        innerHeight: 720,
        document: doc,
        performance: { now: () => 1000 },
        console: { error: () => {}, warn: () => {} },
        addEventListener: () => {},
        requestAnimationFrame: () => 1,
        cancelAnimationFrame: () => {},
        getComputedStyle: (el: { _style?: Record<string, string> }) => el._style ?? {},
      };
      new Function('window', 'document', 'performance', 'console', PASSIVE_PROBE_SCRIPT)(
        win,
        doc,
        win.performance,
        win.console,
      );
      return (win.__ncPlaytestProbe as { readUiLayoutOverflows: () => readonly UiLayoutOverflowSample[] })
        .readUiLayoutOverflows();
    };
    // Range-measured 2px sliver on 3rd line -> detected (promoted to hard violation in R58 after R69-B9B closed [QA-Vis-WhisperLineClampSliver])
    expect(isHardUiLayoutViolationKind('whisper_bar_line_clamp_sliver')).toBe(true);
    const sliverSamples = runWhisperSliverProbe({
      scrollHeight: 49,
      clientHeight: 34,
      paddingBottom: '2px',
      webkitLineClamp: '2',
      rangeLineTops: [52, 67, 82],
      elBottom: 84,
    });
    expect(sliverSamples.some((s) => s.kind === 'whisper_bar_line_clamp_sliver')).toBe(true);
    expect(sliverSamples.find((s) => s.kind === 'whisper_bar_line_clamp_sliver')?.sampleText).toContain('sliver=2px');
    // [R63-1][P2] Real browser returns truthy 'none' for unset webkitLineClamp -> MUST fall back to standard lineClamp!
    const stdLineClampSamples = runWhisperSliverProbe({
      scrollHeight: 49,
      clientHeight: 34,
      paddingBottom: '2px',
      webkitLineClamp: 'none',
      lineClamp: '2',
      rangeLineTops: [52, 67, 82],
      elBottom: 84,
    });
    expect(stdLineClampSamples.some((s) => s.kind === 'whisper_bar_line_clamp_sliver')).toBe(true);
    expect(stdLineClampSamples.find((s) => s.kind === 'whisper_bar_line_clamp_sliver')?.sampleText).toContain('sliver=2px');
    // Fallback when Range returns empty rects -> paddingBottom=2px still caught
    const fallbackSamples = runWhisperSliverProbe({
      scrollHeight: 49,
      clientHeight: 34,
      paddingBottom: '2px',
      webkitLineClamp: '2',
      rangeLineTops: [],
      elBottom: 84,
    });
    expect(fallbackSamples.some((s) => s.kind === 'whisper_bar_line_clamp_sliver')).toBe(true);
    // Zero false positives: unclamped 2-line text, paddingBottom=0 fixed box, OR inner clamped child span
    expect(
      runWhisperSliverProbe({
        scrollHeight: 34,
        clientHeight: 34,
        paddingBottom: '2px',
        webkitLineClamp: '2',
        rangeLineTops: [52, 67],
        elBottom: 84,
      }).some((s) => s.kind === 'whisper_bar_line_clamp_sliver'),
    ).toBe(false);
    expect(
      runWhisperSliverProbe({
        scrollHeight: 47,
        clientHeight: 32,
        paddingBottom: '0px',
        webkitLineClamp: '2',
        rangeLineTops: [52, 67, 82],
        elBottom: 82,
      }).some((s) => s.kind === 'whisper_bar_line_clamp_sliver'),
    ).toBe(false);
    expect(
      runWhisperSliverProbe({
        scrollHeight: 34,
        clientHeight: 34,
        paddingBottom: '2px',
        webkitLineClamp: 'none',
        childClamp: {
          scrollHeight: 45,
          clientHeight: 30,
          paddingBottom: '0px',
          webkitLineClamp: '2',
          rangeLineTops: [52, 67, 82],
          elBottom: 82,
        },
      }).some((s) => s.kind === 'whisper_bar_line_clamp_sliver'),
    ).toBe(false);

    // 3. @mon-combat Wave R146 (6ab58e7c / 4a83ae30) Priority 6 Boss EoT lethal survival coach guard
    const makeWaveR146Unit = (speciesId: string, uid: string, overrides?: Partial<CreatureInstance>): CreatureInstance => {
      const sp = CONTENT_PACK.species.find((s) => s.id === speciesId)!;
      return {
        uid,
        speciesId: sp.id,
        element: sp.element,
        clan: sp.clan,
        row: 'front',
        level: 5,
        hp: sp.baseStats.maxHp,
        maxHp: sp.baseStats.maxHp,
        shield: 0,
        atk: sp.baseStats.atk,
        def: sp.baseStats.def,
        spd: sp.baseStats.spd,
        charge: 4,
        maxCharge: 4,
        weakness: 0,
        hostility: sp.baseHostility,
        skillIds: [...sp.skillIds],
        affixes: [],
        statuses: [],
        powerScaleBp: 10000,
        ...overrides,
      };
    };
    const buildR146State = (
      party: readonly CreatureInstance[],
      bossStatuses: CreatureInstance['statuses'] = [],
    ): RunState => {
      const bossSp = CONTENT_PACK.species.find((s) => s.id === 'ember_kiln')!;
      const bossUnit = makeWaveR146Unit(bossSp.id, 'boss_r146_qa', {
        hp: 100,
        maxHp: 200,
        shield: 0,
        atk: 20,
        def: 12,
        statuses: [...bossStatuses],
      });
      return {
        ...seedRun,
        floor: 3,
        phase: 'battle',
        party: { ...seedRun.party, activeIndex: 0, members: [...party] },
        battle: {
          encounterId: 'enc_f3_kiln',
          isBoss: true,
          turn: 4,
          awaitingAction: 'player',
          enemies: [bossUnit],
          enemyIntents: [
            { actorUid: 'boss_r146_qa', skillId: bossUnit.skillIds[0]!, targetSide: 'player', targetRow: 'front', estimatedDamage: 16 },
          ],
          enemyShieldBroken: true,
          brokenEnemyUids: ['boss_r146_qa'],
          enemyAdvantageHits: 0,
          enemyEnrageStacks: 0,
          skillCooldowns: {},
          pactAttempts: 2,
          maxPactAttempts: 2,
          pactTargetUid: 'boss_r146_qa',
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: 44,
            chanceBp: 2200,
            breakdown: { baseBp: 2200, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
            bondCondition: bossSp.bondCondition ?? null,
            conditionMet: false,
          },
          bossState: {
            archetypeId: 'f3_kiln',
            bossUid: 'boss_r146_qa',
            phase: 1,
            maxPhases: 2,
            phaseThresholdsBp: [5000],
            turnsSinceCharge: 0,
            summonCount: 0,
            charge: null,
          },
        },
      };
    };
    // (3a) Survival skill branch: Boss pending_echo=24 lethal EoT on echo_well (has real heal/shield skills -> highlights survival skill!)
    const r146HealState = buildR146State(
      [
        makeWaveR146Unit('echo_well', 'p0', { hp: 16, maxHp: 90, shield: 0 }),
        makeWaveR146Unit('corrode_moss', 'p1', { hp: 120, maxHp: 120 }),
      ],
      [{ id: 'pending_echo', stacks: 24, duration: 1 }],
    );
    const r146HealVm = projectRunStateToViewModel(r146HealState, { content: CONTENT_PACK });
    expect(r146HealVm.battle?.allies[0]?.eotWarning?.lethalRisk).toBe(true);
    const r146HealHint = resolveBossBattleTacticalHint(r146HealState, r146HealVm, CONTENT_PACK);
    expect(r146HealHint?.stepTag).toBe('回末危急');
    expect(r146HealHint?.mode).toBe('battle_attack');
    expect(r146HealHint?.text).toContain('余响');
    expect(r146HealHint?.highlightAction).not.toBeNull();

    // (3b) Safe bench switch branch (1-corrode low-HP lethal -> bypasses Priority 2, recommends [2] bench switch)
    const r146BenchState = buildR146State([
      makeWaveR146Unit('echo_eave', 'p0', {
        hp: 2,
        maxHp: 100,
        skillIds: ['echo_bell'],
        statuses: [{ id: 'corrode', stacks: 1, duration: 2 }],
      }),
      makeWaveR146Unit('corrode_moss', 'p1', { hp: 140, maxHp: 140 }),
    ]);
    const r146BenchVm = projectRunStateToViewModel(r146BenchState, { content: CONTENT_PACK });
    const r146BenchHint = resolveBossBattleTacticalHint(r146BenchState, r146BenchVm, CONTENT_PACK);
    expect(r146BenchHint?.stepTag).toBe('回末危急');
    expect(r146BenchHint?.text).toContain('腐蚀');
    expect(r146BenchHint?.text).toContain('[2]');

    // (3c) Sole-survivor fallback (no heal/shield skill, no living bench) -> strictly omits 换阵
    const r146SoleState = buildR146State([
      makeWaveR146Unit('echo_eave', 'p0', {
        hp: 2,
        maxHp: 100,
        charge: 0,
        skillIds: ['echo_bell'],
        statuses: [{ id: 'corrode', stacks: 1, duration: 2 }],
      }),
    ]);
    const r146SoleVm = projectRunStateToViewModel(r146SoleState, { content: CONTENT_PACK });
    const r146SoleHint = resolveBossBattleTacticalHint(r146SoleState, r146SoleVm, CONTENT_PACK);
    expect(r146SoleHint?.stepTag).toBe('回末危急');
    expect(r146SoleHint?.text).not.toContain('换阵');

    // (3d) R2 F1 fail-closed: Infinity eotWarning damage MUST degrade to 致死风险 & refuse false skill survival
    const r146InfVm = {
      ...r146HealVm,
      battle: r146HealVm.battle
        ? {
            ...r146HealVm.battle,
            allies: r146HealVm.battle.allies.map((a, idx) =>
              idx === 0
                ? {
                    ...a,
                    eotWarning: {
                      lethalRisk: true,
                      corrodeDamage: 0,
                      echoDamage: Number.POSITIVE_INFINITY,
                      totalDamage: Number.POSITIVE_INFINITY,
                      netHpDamage: Number.POSITIVE_INFINITY,
                      turns: 1,
                      badgeLabel: '回末致死',
                      tooltip: '回末致死',
                    },
                  }
                : a,
            ),
          }
        : null,
    };
    const r146InfHint = resolveBossBattleTacticalHint(r146HealState, r146InfVm, CONTENT_PACK);
    expect(r146InfHint?.stepTag).toBe('回末危急');
    expect(r146InfHint?.text).toContain('致死风险');
    expect(r146InfHint?.highlightAction).toBeNull();

    // 4. docs/PLAYTEST.md synced through Batch 12E-12F (00a13094 / 279bfb8e / 0a023656, >=814 test files, R106-R107 & M2)
    const r56PlaytestMd = fs.readFileSync(path.resolve(REPO_ROOT, 'docs/PLAYTEST.md'), 'utf8');
    expect(r56PlaytestMd).toContain('00a13094');
    expect(r56PlaytestMd).toContain('279bfb8e');
    expect(r56PlaytestMd).toContain('0a023656');
    const r56TestFileCount = Number.parseInt(/全仓单测文件扩展至\s*\*\*`(\d+)`\*\*/.exec(r56PlaytestMd)?.[1] ?? '0', 10);
    expect(r56TestFileCount).toBeGreaterThanOrEqual(814);
    expect(r56PlaytestMd).toContain('#45');
    expect(r56PlaytestMd).toContain('Visual QA Inspector R107');
    const diskShots = fs
      .readdirSync(path.resolve(REPO_ROOT, 'tools/playtest/screens'))
      .filter((f) => f.toLowerCase().endsWith('.png'));
    expect(auditPlaytestDocSyntax(r56PlaytestMd, diskShots, { repoRoot: REPO_ROOT })).toEqual([]);
  });

  it('Case #46 (R57): CSS overflow-clip-margin: content-box sliver parity (R69-B9B ready), Core [R149-Play-1] live 8-direction explore whisper zero-coord-leak guard, @mon-combat [AUD-12A-1]/[R149-Play-2] parity & PLAYTEST.md Batch 12G-12I sync', () => {
    // 1. probe.ts whisper_bar_line_clamp_sliver MUST honor CSS Overflow L3 `overflow: clip; overflow-clip-margin: content-box`
    const runClipMarginSliverProbe = (opts: {
      readonly overflowY: 'hidden' | 'clip';
      readonly overflowClipMargin?: string;
      readonly useGetPropertyValue?: boolean;
      readonly paddingBottom?: string;
      readonly borderBottomWidth?: string;
      readonly rangeLineTops: readonly number[];
      readonly elBottom?: number;
    }): readonly UiLayoutOverflowSample[] => {
      const styleObj: Record<string, unknown> = {
        overflowX: 'hidden',
        overflowY: opts.overflowY,
        webkitLineClamp: '2',
        lineClamp: '2',
        paddingBottom: opts.paddingBottom ?? '2px',
        borderBottomWidth: opts.borderBottomWidth ?? '0px',
        lineHeight: '15px',
      };
      if (opts.useGetPropertyValue) {
        styleObj.overflowClipMargin = '';
        styleObj.getPropertyValue = (prop: string) =>
          prop === 'overflow-clip-margin' ? (opts.overflowClipMargin ?? '') : '';
      } else if (opts.overflowClipMargin !== undefined) {
        styleObj.overflowClipMargin = opts.overflowClipMargin;
      }
      const whisperEl = {
        hidden: false,
        textContent: '#702 双瘴渊主 · 瘴蚀兽转入三阶段「终夜归瘴」（护盾 +20 · 速度 +1 · 净异留虚弱）',
        clientWidth: 320,
        scrollWidth: 320,
        clientHeight: 34,
        scrollHeight: 49,
        firstElementChild: null,
        closest: () => null,
        getBoundingClientRect: () => ({
          top: 50,
          bottom: opts.elBottom ?? 84,
          left: 20,
          right: 340,
          width: 320,
          height: (opts.elBottom ?? 84) - 50,
        }),
      };
      const doc = {
        documentElement: { clientWidth: 1280, clientHeight: 720, scrollWidth: 1280, scrollHeight: 720 },
        body: { clientWidth: 1280, clientHeight: 720, scrollWidth: 1280, scrollHeight: 720 },
        querySelector: (sel: string) => (sel === '.nc-whisper-bar' ? whisperEl : null),
        querySelectorAll: () => [],
        createRange: () => ({
          selectNodeContents: () => {},
          getClientRects: () =>
            opts.rangeLineTops.map((top) => ({
              top,
              bottom: top + 15,
              left: 20,
              right: 320,
              width: 300,
              height: 15,
            })),
        }),
      };
      const win: Record<string, unknown> = {
        innerWidth: 1280,
        innerHeight: 720,
        document: doc,
        performance: { now: () => 1000 },
        console: { error: () => {}, warn: () => {} },
        addEventListener: () => {},
        requestAnimationFrame: () => 1,
        cancelAnimationFrame: () => {},
        getComputedStyle: () => styleObj,
      };
      new Function('window', 'document', 'performance', 'console', PASSIVE_PROBE_SCRIPT)(
        win,
        doc,
        win.performance,
        win.console,
      );
      return (win.__ncPlaytestProbe as { readUiLayoutOverflows: () => readonly UiLayoutOverflowSample[] })
        .readUiLayoutOverflows();
    };

    // Range path: overflow: clip + content-box (all CSSOM serializations) -> 0 false positive!
    for (const serialized of ['content-box', 'content-box 0px', '0px content-box', '0 content-box'] as const) {
      expect(
        runClipMarginSliverProbe({
          overflowY: 'clip',
          overflowClipMargin: serialized,
          rangeLineTops: [52, 67, 82],
        }).some((s) => s.kind === 'whisper_bar_line_clamp_sliver'),
        `Range clip + ${serialized}`,
      ).toBe(false);
    }
    expect(
      runClipMarginSliverProbe({
        overflowY: 'clip',
        overflowClipMargin: 'content-box',
        useGetPropertyValue: true,
        rangeLineTops: [52, 67, 82],
      }).some((s) => s.kind === 'whisper_bar_line_clamp_sliver'),
      'Range clip + getPropertyValue(overflow-clip-margin)',
    ).toBe(false);

    // Range path: content-box + 2px margin, padding-box, border-box, OR overflow:hidden + content-box -> MUST still catch!
    const contentBoxPlus2 = runClipMarginSliverProbe({
      overflowY: 'clip',
      overflowClipMargin: 'content-box 2px',
      rangeLineTops: [52, 67, 82],
    });
    expect(contentBoxPlus2.find((s) => s.kind === 'whisper_bar_line_clamp_sliver')?.sampleText).toContain('sliver=2px');

    const paddingBoxClip = runClipMarginSliverProbe({
      overflowY: 'clip',
      overflowClipMargin: 'padding-box',
      rangeLineTops: [52, 67, 82],
    });
    expect(paddingBoxClip.find((s) => s.kind === 'whisper_bar_line_clamp_sliver')?.sampleText).toContain('sliver=2px');

    const borderBoxClip = runClipMarginSliverProbe({
      overflowY: 'clip',
      overflowClipMargin: 'border-box',
      borderBottomWidth: '1px',
      elBottom: 85,
      rangeLineTops: [52, 67, 82],
    });
    expect(borderBoxClip.find((s) => s.kind === 'whisper_bar_line_clamp_sliver')?.sampleText).toContain('sliver=3px');

    const hiddenIgnoresClipMargin = runClipMarginSliverProbe({
      overflowY: 'hidden',
      overflowClipMargin: 'content-box',
      rangeLineTops: [52, 67, 82],
    });
    expect(
      hiddenIgnoresClipMargin.find((s) => s.kind === 'whisper_bar_line_clamp_sliver')?.sampleText,
      'overflow:hidden MUST ignore overflow-clip-margin per CSS Overflow L3',
    ).toContain('sliver=2px');

    // Non-Range fallback path (rangeLineTops: []): exact parity with CSS Overflow L3
    expect(
      runClipMarginSliverProbe({
        overflowY: 'clip',
        overflowClipMargin: 'content-box',
        rangeLineTops: [],
      }).some((s) => s.kind === 'whisper_bar_line_clamp_sliver'),
      'Fallback clip + content-box -> 0 FP',
    ).toBe(false);
    expect(
      runClipMarginSliverProbe({
        overflowY: 'clip',
        overflowClipMargin: 'content-box 2px',
        rangeLineTops: [],
      }).find((s) => s.kind === 'whisper_bar_line_clamp_sliver')?.sampleText,
    ).toContain('sliver=2px');
    expect(
      runClipMarginSliverProbe({
        overflowY: 'clip',
        overflowClipMargin: 'padding-box',
        rangeLineTops: [],
      }).find((s) => s.kind === 'whisper_bar_line_clamp_sliver')?.sampleText,
    ).toContain('sliver=2px');
    expect(
      runClipMarginSliverProbe({
        overflowY: 'hidden',
        overflowClipMargin: 'content-box',
        rangeLineTops: [],
      }).find((s) => s.kind === 'whisper_bar_line_clamp_sliver')?.sampleText,
    ).toContain('sliver=2px');

    // 2. Core [R149-Play-1] zero-reflow readDom().whisperText + live explore encounter-move coord-leak guard
    let whisperLayoutReads = 0;
    const makeWhisperReadDom = (opts: { readonly hidden: boolean; readonly text: string; readonly ancestorHidden?: boolean }) => {
      const whisperBarEl = {
        hidden: opts.hidden,
        textContent: opts.text,
        classList: { contains: () => false },
        closest: (sel: string) => (sel === '[hidden]' && opts.ancestorHidden ? {} : null),
        get clientHeight() {
          whisperLayoutReads += 1;
          return 22;
        },
        get scrollHeight() {
          whisperLayoutReads += 1;
          return 22;
        },
      };
      const doc = {
        documentElement: { clientWidth: 1280, clientHeight: 720, scrollWidth: 1280, scrollHeight: 720 },
        body: { clientWidth: 1280, clientHeight: 720, scrollWidth: 1280, scrollHeight: 720 },
        querySelector: (sel: string) => (sel === '.nc-whisper-bar' ? whisperBarEl : null),
        querySelectorAll: () => [],
      };
      const win: Record<string, unknown> = {
        innerWidth: 1280,
        innerHeight: 720,
        document: doc,
        performance: { now: () => 1000 },
        console: { error: () => {}, warn: () => {} },
        addEventListener: () => {},
        requestAnimationFrame: () => 1,
        cancelAnimationFrame: () => {},
      };
      new Function('window', 'document', 'performance', 'console', PASSIVE_PROBE_SCRIPT)(
        win,
        doc,
        win.performance,
        win.console,
      );
      return (win.__ncPlaytestProbe as { readDom: () => Record<string, unknown> }).readDom();
    };
    const visWhisperDom = makeWhisperReadDom({ hidden: false, text: '  #8 未知精锐 自西南逼近 · 距 5 格  ' });
    expect(visWhisperDom.whisperText).toBe('#8 未知精锐 自西南逼近 · 距 5 格');
    expect(visWhisperDom.whisperTick).toBe(8);
    expect(makeWhisperReadDom({ hidden: true, text: '#8 未知夜兽 追击至 (27, 23)' }).whisperText).toBe('');
    expect(makeWhisperReadDom({ hidden: false, ancestorHidden: true, text: '#8 未知夜兽 追击至 (27, 23)' }).whisperText).toBe('');
    expect(whisperLayoutReads).toBe(0);

    // Real projectRunStateToViewModel on encounter_moved -> 8-direction relative bearing, zero coord leak!
    const seedRun = createShadowRun(42, 5);
    const enc = seedRun.dungeon.encounters[0]!;
    expect(enc).toBeDefined();
    const pPos = seedRun.dungeon.playerPos;
    const width = seedRun.dungeon.width;
    const height = seedRun.dungeon.height;
    const swIdx = seedRun.dungeon.tiles.findIndex(
      (t, idx) => t !== 'wall' && idx % width < pPos.x && Math.floor(idx / width) > pPos.y,
    );
    const targetPos =
      swIdx >= 0
        ? { x: swIdx % width, y: Math.floor(swIdx / width) }
        : { x: Math.max(0, pPos.x - 1), y: Math.min(height - 1, pPos.y + 1) };
    const visGrid = seedRun.dungeon.visible.slice();
    visGrid[targetPos.y * width + targetPos.x] = true;
    const encMoveState: RunState = {
      ...seedRun,
      tick: 12,
      dungeon: {
        ...seedRun.dungeon,
        visible: visGrid,
        encounters: seedRun.dungeon.encounters.map((e, idx) =>
          idx === 0 ? { ...e, pos: targetPos, aiState: 'chasing' } : e,
        ),
      },
      lastEvents: [
        {
          type: 'encounter_moved',
          encounterId: enc.id,
          from: pPos,
          to: targetPos,
          aiState: 'chasing',
        },
      ],
    };
    const encMoveVm = projectRunStateToViewModel(encMoveState, { content: CONTENT_PACK });
    expect(encMoveVm.latestEventLine).toMatch(/自(?:北侧|南侧|东侧|西侧|东北|西北|东南|西南)逼近|近身逼近/);
    expect(encMoveVm.latestEventLine).not.toMatch(/\(\s*-?\d+\s*,\s*-?\d+\s*\)/);
    expect(hasEncounterMoveCoordLeak(encMoveVm.latestEventLine)).toBe(false);
    expect(hasEncounterMoveCoordLeak('#1 向东行至 (11, 20)')).toBe(false);
    expect(hasEncounterMoveCoordLeak('#5 步入宝库(12,8) · 夺珍或慎启偏匣')).toBe(false);
    expect(hasEncounterMoveCoordLeak('#9 破印夺珍·「破阵皮鼓」·惊1兽·敌意+8·追兵贴身')).toBe(false);
    expect(hasEncounterMoveCoordLeak('#255 未知夜兽 追击至 (27, 23) · 距 5 格')).toBe(true);
    expect(hasEncounterMoveCoordLeak('#14 未知夜兽 游荡至 (12, 8)')).toBe(true);
    expect(hasEncounterMoveCoordLeak('#8 未知精锐 自西南逼近 (12, 8) · 距 5 格')).toBe(true);
    expect(hasEncounterMoveCoordLeak('#10 未知夜兽 等 2 股追兵 (12, 8)')).toBe(true);
    expect(hasEncounterMoveCoordLeak(null)).toBe(false);
    expect(hasEncounterMoveCoordLeak('')).toBe(false);

    // verifyDomMatchesShadow in explore MUST catch coord-leaking enemy movement whispers & allow player/POI coords
    const exploreDomBase: DomSnapshot = {
      ready: true,
      floorBadgeText: `第 1/${seedRun.maxFloors} 层`,
      floor: 1,
      maxFloors: seedRun.maxFloors,
      stepCount: seedRun.stats.stepsTaken,
      relicCount: seedRun.relics.length,
      relicIds: seedRun.relics.map((r) => r.id),
      codexPactedCount: seedRun.codex.pactedSpeciesCount,
      minimapHidden: false,
      whisperBarVisible: true,
      whisperText: encMoveVm.latestEventLine,
      playerX: pPos.x,
      playerY: pPos.y,
      motionBtnText: '动画：完整',
      motionBtnTitle: '',
      motionAttr: 'full',
      osReducedMedia: false,
      bindingBarVisible: false,
      bindingTargetName: '',
      bindingChancePct: null,
      conditionPillState: 'hidden',
      battleChasePillVisible: false,
      baseCampOpen: false,
      shrineOpen: false,
      sanctuaryOpen: false,
      pactReplaceOpen: false,
      settlementOpen: false,
      settlementOutcome: null,
      partySlots: seedRun.party.members.map((m, idx) => ({
        index: idx,
        empty: false,
        active: idx === seedRun.party.activeIndex,
        name: CONTENT_PACK.species.find((s) => s.id === m.speciesId)?.name ?? m.speciesId,
        hpText: `${m.hp}/${m.maxHp}`,
        hp: m.hp,
        maxHp: m.maxHp,
      })),
    } as DomSnapshot;
    expect(verifyDomMatchesShadow(exploreDomBase, seedRun, { checkCoords: false })).toEqual([]);
    expect(
      verifyDomMatchesShadow(
        { ...exploreDomBase, whisperText: '#1 向东行至 (11, 20)' } as DomSnapshot,
        seedRun,
        { checkCoords: false },
      ),
    ).toEqual([]);
    expect(
      verifyDomMatchesShadow(
        { ...exploreDomBase, whisperText: '#5 步入宝库(12,8) · 夺珍或慎启偏匣' } as DomSnapshot,
        seedRun,
        { checkCoords: false },
      ),
    ).toEqual([]);
    expect(
      verifyDomMatchesShadow(
        { ...exploreDomBase, whisperText: '#255 未知夜兽 追击至 (27, 23) · 距 5 格' } as DomSnapshot,
        seedRun,
        { checkCoords: false },
      ).some((e) => /\[R149-Play-1\]/.test(e)),
    ).toBe(true);
    expect(
      verifyDomMatchesShadow(
        { ...exploreDomBase, whisperText: '#8 未知精锐 自西南逼近 (12, 8) · 距 5 格' } as DomSnapshot,
        seedRun,
        { checkCoords: false },
      ).some((e) => /\[R149-Play-1\]/.test(e)),
    ).toBe(true);

    // 3. @mon-combat [AUD-12A-1] multi-hit on_hit immediate cascade parity & [R149-Play-2] 3-channel 净异留虚弱
    const briarAttacker: CreatureInstance = {
      uid: 'qa_r57_briar',
      speciesId: 'corrode_thorn',
      element: 'wood',
      clan: 'corrode',
      row: 'front',
      level: 5,
      hp: 150,
      maxHp: 150,
      shield: 0,
      atk: 20,
      def: 10,
      spd: 30,
      charge: 4,
      maxCharge: 4,
      weakness: 0,
      hostility: 40,
      skillIds: ['corrode_briar'],
      affixes: [],
      statuses: [],
      powerScaleBp: 10000,
    };
    const saltFoe: CreatureInstance = {
      uid: 'qa_r57_salt',
      speciesId: 'corrode_salt',
      element: 'earth',
      clan: 'corrode',
      row: 'front',
      level: 5,
      hp: 19,
      maxHp: 100,
      shield: 0,
      atk: 13,
      def: 10,
      spd: 5,
      charge: 0,
      maxCharge: 4,
      weakness: 0,
      hostility: 45,
      skillIds: ['basic_strike', 'uni_rubble_ward'],
      affixes: [],
      statuses: [],
      powerScaleBp: 10000,
    };
    const r149BattleRun: RunState = {
      ...seedRun,
      floor: 2,
      phase: 'battle',
      party: { ...seedRun.party, activeIndex: 0, members: [briarAttacker] },
      battle: {
        encounterId: 'qa_r57_12a1',
        isBoss: false,
        turn: 1,
        awaitingAction: 'player',
        enemies: [saltFoe],
        enemyIntents: [
          { actorUid: saltFoe.uid, skillId: 'basic_strike', targetSide: 'player', targetRow: 'front', estimatedDamage: 10 },
        ],
        enemyShieldBroken: false,
        brokenEnemyUids: [],
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        skillCooldowns: {},
        pactAttempts: 2,
        maxPactAttempts: 2,
        pactTargetUid: saltFoe.uid,
        pactFactors: {
          weakness: 0,
          sameClanCount: 1,
          hostility: 45,
          chanceBp: 2500,
          breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
          bondCondition: null,
          conditionMet: false,
        },
      },
    };
    const r149Vm = projectRunStateToViewModel(r149BattleRun, { content: CONTENT_PACK });
    const briarSummary = r149Vm.battle?.activeSkills?.[0]?.impactPreview?.effectSummary ?? '';
    const afterBriar = step(r149BattleRun, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    const liveHpDmg = afterBriar.lastEvents
      .filter(
        (ev) =>
          ev.type === 'attack_resolved' &&
          ev.actorUid === briarAttacker.uid &&
          ev.targetUid === saltFoe.uid &&
          ev.skillId === 'corrode_briar',
      )
      .reduce((acc, ev) => acc + (ev.type === 'attack_resolved' ? ev.damage : 0), 0);
    expect(liveHpDmg).toBe(12);
    expect(briarSummary).toContain('12');
    expect(briarSummary).toContain('×2段');
    expect(briarSummary).toContain('+2 蚀');
    expect(briarSummary).toContain('敌反「颓垣返盾」');

    // [R149-Play-2] Boss phase cleanse 3-channel 净异留虚弱 parity (liveAdapter whisper + combatLogEvents + ExploreScene source)
    const phaseRun: RunState = {
      ...r149BattleRun,
      floor: 5,
      tick: 702,
      battle: {
        ...r149BattleRun.battle!,
        isBoss: true,
        bossState: {
          archetypeId: 'f5_abyss_fume',
          bossUid: saltFoe.uid,
          phase: 2,
          maxPhases: 3,
          phaseThresholdsBp: [6500, 3000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: null,
        },
      },
      lastEvents: [
        {
          type: 'boss_phase_changed',
          bossUid: saltFoe.uid,
          archetypeId: 'f5_abyss_fume',
          fromPhase: 1,
          toPhase: 2,
          shieldGained: 30,
          spdDelta: 1,
        },
      ],
    };
    const phaseVm = projectRunStateToViewModel(phaseRun, { content: CONTENT_PACK });
    expect(phaseVm.latestEventLine).toContain('净异留虚弱');
    expect(phaseVm.latestEventLine).not.toContain('净异留弱');
    expect(phaseVm.battle?.combatLogEvents?.some((ev) => ev.label.includes('净异留虚弱'))).toBe(true);
    const exploreSceneSrc = fs.readFileSync(path.resolve(REPO_ROOT, 'src/scenes/ExploreScene.ts'), 'utf8');
    expect(exploreSceneSrc).toContain("details.push('净异留虚弱')");
    expect(exploreSceneSrc).not.toContain('净异留弱');

    // 4. docs/PLAYTEST.md synced through Batch 12G-12I (6b8ac62b / 69edf31a / 89dde23f / 626eed24, 823 test files, scene-helpers, R108-R109)
    const r57PlaytestMd = fs.readFileSync(path.resolve(REPO_ROOT, 'docs/PLAYTEST.md'), 'utf8');
    expect(r57PlaytestMd).toContain('6b8ac62b');
    expect(r57PlaytestMd).toContain('69edf31a');
    expect(r57PlaytestMd).toContain('89dde23f');
    expect(r57PlaytestMd).toContain('626eed24');
    expect(r57PlaytestMd).toContain('scene-helpers');
    const r57TestFileCount = Number.parseInt(/全仓单测文件扩展至\s*\*\*`(\d+)`\*\*/.exec(r57PlaytestMd)?.[1] ?? '0', 10);
    expect(r57TestFileCount).toBeGreaterThanOrEqual(823);
    expect(r57PlaytestMd).toContain('#46');
    expect(r57PlaytestMd).toContain('Visual QA Inspector R109');
    const diskShotsR57 = fs
      .readdirSync(path.resolve(REPO_ROOT, 'tools/playtest/screens'))
      .filter((f) => f.toLowerCase().endsWith('.png'));
    expect(auditPlaytestDocSyntax(r57PlaytestMd, diskShotsR57, { repoRoot: REPO_ROOT })).toEqual([]);
  });

  it('Case #47 (R58): Red-Team Retro-Audit R65 4-class closures ([R65-1..6]), whisper_bar_line_clamp_sliver hard-violation promotion & PLAYTEST.md Batch 12J-12L sync', () => {
    // 1. [R65-1][P1] validateBattleEntries MUST derive effectiveEntryMedianMs from segHzOnly (no inverted upperBudgetMs < lowerBudgetMs or 50ms cap on 24Hz!)
    const lowHzSegOnlyEntry = {
      battleIndex: 1,
      speciesId: 'echo_eave',
      isBoss: false,
      floor: 1,
      motion: 'normal' as const,
      expectedTotalMs: 900,
      expectedInputUnlockMs: 900,
      entranceDurationMs: 1200,
      hudVisibleMs: 120,
      frameCount: 3, // >= MIN_BATTLE_ENTRY_FRAMES_FOR_OWN_HZ (1)
      medianMs: 41.7,
      effectiveHz: 24,
      segmentEffectiveHz: 24,
      p95FrameMs: 83.4,
      maxFrameMs: 83.4,
      framesOver20ms: 3,
      framesOver33ms: 3,
      framesOver50ms: 1,
      droppedFramesVsMedian: 1,
      maxExcessOverMedianMs: 41.7,
      longTasksCount: 0,
      longTasksMaxMs: 0,
    };
    const r65LowHzErrs = validateBattleEntries(
      [{ runLabel: 'r65-24hz-segonly', motion: 'normal', battleEntries: [lowHzSegOnlyEntry] }],
      'normal',
      { requireCanonical60Hz: false },
    );
    expect(r65LowHzErrs, '24Hz segHzOnly entry with 83.4ms single-vsync jitter & 1200ms wall must pass').toEqual([]);
    // Genuine 3-vsync 24Hz stall (125ms > 104.17ms) MUST still fail with segmentMedian label!
    const r65LowHzStallErrs = validateBattleEntries(
      [
        {
          runLabel: 'r65-24hz-stall',
          motion: 'normal',
          battleEntries: [{ ...lowHzSegOnlyEntry, maxFrameMs: 125.1, maxExcessOverMedianMs: 83.4 }],
        },
      ],
      'normal',
      { requireCanonical60Hz: false },
    );
    expect(
      r65LowHzStallErrs.some((e) => /exceeded low-Hz stall threshold.*segmentMedian=41\.67ms/.test(e)),
    ).toBe(true);
    // [R69-5] Genuine segHzOnly precedence proof:
    // (a) When run.framePacing is 60Hz but battle entry & segmentEffectiveHz are 24Hz (no segmentMedianMs),
    //     segHzOnly=24 MUST take precedence over run 60Hz so 24Hz wall/stall budgets (1600ms / 83.4ms) pass;
    const r65MixedRunSegErrs = validateBattleEntries(
      [
        {
          runLabel: 'r65-60run-24seg',
          motion: 'normal',
          framePacing: {
            medianMs: 16.67,
            effectiveHz: 60,
          },
          battleEntries: [{ ...lowHzSegOnlyEntry, entranceDurationMs: 1600 }],
        },
      ],
      'normal',
      { requireCanonical60Hz: false },
    );
    expect(r65MixedRunSegErrs).toEqual([]);
    // (b) Conversely, a 60Hz battle entry (own medianMs=16.7ms, frameCount=3 >= MIN_BATTLE_ENTRY_FRAMES_FOR_OWN_HZ)
    //     MUST NOT hide an 83.4ms > 50ms stall behind a degraded segmentEffectiveHz=24!
    const r65Own60VsSeg24Errs = validateBattleEntries(
      [
        {
          runLabel: 'r65-60own-24seg',
          motion: 'normal',
          framePacing: {
            medianMs: 16.67,
            effectiveHz: 60,
          },
          battleEntries: [
            {
              ...lowHzSegOnlyEntry,
              medianMs: 16.7,
              effectiveHz: 60,
              segmentEffectiveHz: 24,
              p95FrameMs: 83.4,
              maxFrameMs: 83.4,
              maxExcessOverMedianMs: 66.7,
              entranceDurationMs: 1600,
            },
          ],
        },
      ],
      'normal',
      { requireCanonical60Hz: false },
    );
    expect(r65Own60VsSeg24Errs.some((e) => /effectiveHz drifted vs segment/.test(e))).toBe(true);
    expect(r65Own60VsSeg24Errs.some((e) => /> 50ms/.test(e))).toBe(true);

    // 2. [R65-2][P1] aggregateProbeTelemetry MUST reject forged 60Hz on 0-frame & totalFrames-mismatched segments
    const baseBattleEntry = {
      battleIndex: 1,
      speciesId: 'echo_eave',
      isBoss: false,
      floor: 1,
      motion: 'normal' as const,
      expectedTotalMs: 280,
      expectedInputUnlockMs: 280,
      entranceDurationMs: 285,
      hudVisibleMs: 50,
      frameCount: 16,
      medianMs: 16.7,
      effectiveHz: 60,
      p95FrameMs: 16.8,
      maxFrameMs: 33.4,
      framesOver20ms: 1,
      framesOver33ms: 1,
      framesOver50ms: 0,
      droppedFramesVsMedian: 1,
      maxExcessOverMedianMs: 16.7,
      longTasksCount: 0,
      longTasksMaxMs: 0,
    };
    const forgedZeroFrameSeg: ProbeTelemetrySegment = {
      errors: [],
      warnings: [],
      framePacing: {
        totalFrames: 0,
        medianMs: 16.67,
        effectiveHz: 60,
        maxFrameMs: 16.67,
        p95Ms: 16.67,
        p99Ms: 16.67,
        over20ms: 0,
        over33ms: 0,
        over50ms: 0,
        droppedFramesVsMedian: 0,
        maxExcessOverMedianMs: 0,
        bootFrames: 0,
        bootMaxFrameMs: 0,
      },
      longTasks: {
        supported: true,
        bootCount: 0,
        bootMaxMs: 0,
        gameplayCount: 0,
        gameplayMaxMs: 0,
        gameplayTotalMs: 0,
        totalCount: 0,
        maxDurationMs: 0,
      },
      battleEntries: [baseBattleEntry],
      rawFrames: { gameplayFrameDeltas: [], bootFrameDeltas: [] },
    };
    const aggForgedZeroSingle = aggregateProbeTelemetry([forgedZeroFrameSeg]);
    expect(Number.isNaN(aggForgedZeroSingle.framePacing.medianMs)).toBe(true);
    expect(Number.isNaN(aggForgedZeroSingle.framePacing.effectiveHz)).toBe(true);
    expect(resolveEffectiveMeasuredHz(aggForgedZeroSingle.framePacing)).toBe(0);
    expect(aggForgedZeroSingle.battleEntries[0]?.segmentEffectiveHz).toBe(0);

    const healthy60Seg: ProbeTelemetrySegment = {
      ...forgedZeroFrameSeg,
      framePacing: { ...forgedZeroFrameSeg.framePacing, totalFrames: 20 },
      battleEntries: [],
      rawFrames: { gameplayFrameDeltas: Array.from({ length: 20 }, () => 16.67), bootFrameDeltas: [] },
    };
    const aggForgedZeroMulti = aggregateProbeTelemetry([forgedZeroFrameSeg, healthy60Seg]);
    expect(Number.isNaN(aggForgedZeroMulti.framePacing.medianMs)).toBe(true);
    expect(Number.isNaN(aggForgedZeroMulti.framePacing.effectiveHz)).toBe(true);
    expect(aggForgedZeroMulti.battleEntries[0]?.segmentEffectiveHz).toBe(0);
    expect(Number.isNaN(aggForgedZeroMulti.battleEntries[0]?.segmentMedianMs ?? 0)).toBe(true);

    // Repro B: forged totalFrames (999 vs 2 raw gameplay frames) MUST poison & stamp 0Hz
    const forgedCountSeg: ProbeTelemetrySegment = {
      ...forgedZeroFrameSeg,
      framePacing: { ...forgedZeroFrameSeg.framePacing, totalFrames: 999 },
      rawFrames: { gameplayFrameDeltas: [16.67, 16.67], bootFrameDeltas: [] },
    };
    const aggForgedCountMulti = aggregateProbeTelemetry([forgedCountSeg, healthy60Seg]);
    expect(Number.isNaN(aggForgedCountMulti.framePacing.medianMs)).toBe(true);
    expect(Number.isNaN(aggForgedCountMulti.framePacing.effectiveHz)).toBe(true);
    expect(aggForgedCountMulti.battleEntries[0]?.segmentEffectiveHz).toBe(0);

    // 3. [R65-4][P1] shouldCaptureCourtyardHearthKindledShot & shouldCaptureLanternLitShot exact liveAdapter/hud parity
    const seedRun = createShadowRun(42, 5);
    const validHearth = seedRun.floorTheme?.courtyardHearths?.[0]!;
    const hearthPos = validHearth.pos;
    // Fractional turnsRemaining=0.5, unsafe MAX_SAFE_INTEGER+2, OOB pos, blank id MUST NOT capture kindled frame
    expect(
      shouldCaptureCourtyardHearthKindledShot(
        {
          ...seedRun,
          floor: 1,
          floorThemeMode: true,
          floorTheme: {
            ruleId: 'standard_lantern',
            turn: 1,
            courtyardHearths: [{ ...validHearth, state: 'kindled', turnsRemaining: 0.5 }],
          },
        },
        null,
        false,
      ),
    ).toBe(false);
    expect(
      shouldCaptureCourtyardHearthKindledShot(
        {
          ...seedRun,
          floor: 1,
          floorThemeMode: true,
          floorTheme: {
            ruleId: 'standard_lantern',
            turn: 1,
            courtyardHearths: [{ ...validHearth, state: 'kindled', turnsRemaining: Number.MAX_SAFE_INTEGER + 2 }],
          },
        },
        null,
        false,
      ),
    ).toBe(false);
    expect(
      shouldCaptureCourtyardHearthKindledShot(
        {
          ...seedRun,
          floor: 1,
          floorThemeMode: true,
          floorTheme: {
            ruleId: 'standard_lantern',
            turn: 1,
            courtyardHearths: [{ ...validHearth, id: '   ', state: 'kindled', turnsRemaining: 5 }],
          },
        },
        null,
        false,
      ),
    ).toBe(false);
    expect(
      shouldCaptureCourtyardHearthKindledShot(
        {
          ...seedRun,
          floor: 1,
          floorThemeMode: true,
          floorTheme: {
            ruleId: 'standard_lantern',
            turn: 1,
            courtyardHearths: [{ ...validHearth, pos: { x: 999, y: 999 }, state: 'kindled', turnsRemaining: 5 }],
          },
        },
        null,
        false,
      ),
    ).toBe(false);

    // shouldCaptureLanternLitShot: strict 2F gate, floor(turnsRemaining)>0 safe int, dom modal-free, sparse/throwing safe
    const f2LitRun: RunState = {
      ...seedRun,
      floor: 2,
      floorThemeMode: true,
      floorTheme: {
        ruleId: 'stele_mist',
        turn: 1,
        steleBraziers: [
          { id: 'b1', roomId: 0, pos: hearthPos, state: 'lit', turnsRemaining: 4, lightRadius: 6, alertRadius: 4 },
        ],
      },
    };
    expect(shouldCaptureLanternLitShot(f2LitRun, false)).toBe(true);
    expect(shouldCaptureLanternLitShot({ ...f2LitRun, floor: 1 }, false)).toBe(false);
    expect(shouldCaptureLanternLitShot({ ...f2LitRun, floor: 3 }, true)).toBe(false);
    expect(
      shouldCaptureLanternLitShot(
        {
          ...f2LitRun,
          floorTheme: {
            ruleId: 'stele_mist',
            turn: 1,
            steleBraziers: [
              { id: 'b0', roomId: 0, pos: hearthPos, state: 'lit', turnsRemaining: 0, lightRadius: 6, alertRadius: 4 },
            ],
          },
        },
        false,
      ),
    ).toBe(false);
    expect(
      shouldCaptureLanternLitShot(
        {
          ...f2LitRun,
          floorTheme: {
            ruleId: 'stele_mist',
            turn: 1,
            steleBraziers: [
              { id: 'b05', roomId: 0, pos: hearthPos, state: 'lit', turnsRemaining: 0.5, lightRadius: 6, alertRadius: 4 },
            ],
          },
        },
        false,
      ),
    ).toBe(false);
    expect(
      shouldCaptureLanternLitShot(f2LitRun, true, { vaultOpen: true } as unknown as DomSnapshot),
    ).toBe(false);

    // 4. [R65-5][P2] Outer-clipped / inner-clamped wrapper sliver detection + full-width coords & 追近 leak detection
    expect(isHardUiLayoutViolationKind('whisper_bar_line_clamp_sliver')).toBe(true);
    expect(hasEncounterMoveCoordLeak('#8 未知夜兽 追近 (12, 8)')).toBe(true);
    expect(hasEncounterMoveCoordLeak('#8 未知精锐 自西南逼近（12, 8）')).toBe(true);
    expect(hasEncounterMoveCoordLeak('#8 未知精锐 于东侧游荡（12，8）')).toBe(true);
    expect(hasEncounterMoveCoordLeak('#1 向东行至（11，20）')).toBe(false);

    // Outer .nc-whisper-bar clips (overflow: hidden, padding-bottom: 2px), inner child clamps (overflow: visible)
    const innerClampEl = {
      hidden: false,
      textContent: '#702 双瘴渊主 · 瘴蚀兽转入三阶段「终夜归瘴」（护盾 +24 · 速度 +2 · 净异留虚弱）',
      clientWidth: 320,
      scrollWidth: 320,
      clientHeight: 30,
      scrollHeight: 45,
      getBoundingClientRect: () => ({ top: 52, bottom: 82, left: 20, right: 340, width: 320, height: 30 }),
      _style: {
        overflowX: 'visible',
        overflowY: 'visible',
        webkitLineClamp: '2',
        lineClamp: '2',
        paddingBottom: '0px',
        borderBottomWidth: '0px',
        lineHeight: '15px',
      },
    };
    const outerClipEl = {
      hidden: false,
      textContent: innerClampEl.textContent,
      clientWidth: 320,
      scrollWidth: 320,
      clientHeight: 34,
      scrollHeight: 49,
      firstElementChild: innerClampEl,
      closest: () => null,
      getBoundingClientRect: () => ({ top: 50, bottom: 84, left: 20, right: 340, width: 320, height: 34 }),
      _style: {
        overflowX: 'hidden',
        overflowY: 'hidden',
        webkitLineClamp: 'none',
        lineClamp: 'none',
        paddingBottom: '2px',
        borderBottomWidth: '0px',
        lineHeight: '15px',
      },
    };
    const outerWrapDoc = {
      documentElement: { clientWidth: 1280, clientHeight: 720, scrollWidth: 1280, scrollHeight: 720 },
      body: { clientWidth: 1280, clientHeight: 720, scrollWidth: 1280, scrollHeight: 720 },
      querySelector: (sel: string) => (sel === '.nc-whisper-bar' ? outerClipEl : null),
      querySelectorAll: () => [],
      createRange: () => ({
        selectNodeContents: () => {},
        getClientRects: () =>
          [52, 67, 82].map((top) => ({ top, bottom: top + 15, left: 20, right: 320, width: 300, height: 15 })),
      }),
    };
    const outerWrapWin: Record<string, unknown> = {
      innerWidth: 1280,
      innerHeight: 720,
      document: outerWrapDoc,
      performance: { now: () => 1000 },
      console: { error: () => {}, warn: () => {} },
      addEventListener: () => {},
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: () => {},
      getComputedStyle: (el: { _style?: Record<string, string> }) => el._style ?? {},
    };
    new Function('window', 'document', 'performance', 'console', PASSIVE_PROBE_SCRIPT)(
      outerWrapWin,
      outerWrapDoc,
      outerWrapWin.performance,
      outerWrapWin.console,
    );
    const outerWrapOverflows = (
      outerWrapWin.__ncPlaytestProbe as { readUiLayoutOverflows: () => readonly UiLayoutOverflowSample[] }
    ).readUiLayoutOverflows();
    expect(outerWrapOverflows.find((s) => s.kind === 'whisper_bar_line_clamp_sliver')?.sampleText).toContain(
      'sliver=2px',
    );

    // 5. [R65-6][P2] auditPlaytestDocSyntax Rule 6 MUST catch VIS_CAPTURE_EXIT / 截屏采拍 / metrics-before-shots=ON
    expect(
      auditPlaytestDocSyntax('- ③ 25 张截屏通宵 `VIS_CAPTURE_EXIT=0`\n', []).some((e) =>
        /SHOTS=ON \/ NON-COMPARABLE WITH CLEAN PERF/.test(e),
      ),
    ).toBe(true);
    expect(
      auditPlaytestDocSyntax('- ③ 25 图截屏采拍 **`EXIT=0`**\n', []).some((e) =>
        /SHOTS=ON \/ NON-COMPARABLE WITH CLEAN PERF/.test(e),
      ),
    ).toBe(true);
    expect(
      auditPlaytestDocSyntax('- `max=33.4ms / 0 LT` under shots=ON\n', []).some((e) =>
        /SHOTS=ON \/ NON-COMPARABLE WITH CLEAN PERF/.test(e),
      ),
    ).toBe(true);
    expect(
      auditPlaytestDocSyntax(
        '- ③ 25 图截屏采拍（`shots=ON`, `[SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF]`）**`EXIT=0`**\n',
        [],
      ),
    ).toEqual([]);

    // 6. docs/PLAYTEST.md synced through Batch 12J-12L (5d1071ba / 5ae1d429 / 99bbe795 / bba82b3e, 828 test files, R110 & Visual QA R110)
    const r58PlaytestMd = fs.readFileSync(path.resolve(REPO_ROOT, 'docs/PLAYTEST.md'), 'utf8');
    expect(r58PlaytestMd).toContain('5d1071ba');
    expect(r58PlaytestMd).toContain('5ae1d429');
    expect(r58PlaytestMd).toContain('99bbe795');
    expect(r58PlaytestMd).toContain('bba82b3e');
    const r58TestFileCount = Number.parseInt(/全仓单测文件扩展至\s*\*\*`(\d+)`\*\*/.exec(r58PlaytestMd)?.[1] ?? '0', 10);
    expect(r58TestFileCount).toBeGreaterThanOrEqual(828);
    expect(r58PlaytestMd).toContain('#47');
    expect(r58PlaytestMd).toContain('Visual QA Inspector R110');
    const diskShotsR58 = fs
      .readdirSync(path.resolve(REPO_ROOT, 'tools/playtest/screens'))
      .filter((f) => f.toLowerCase().endsWith('.png'));
    expect(auditPlaytestDocSyntax(r58PlaytestMd, diskShotsR58, { repoRoot: REPO_ROOT })).toEqual([]);
  });

  it('Case #48 (R59): shots=ON-only captureBaseCampCodexVisualShot (R69-B9C), Core [R150-Play-1] battle-outro immediate move parity, R69-B9C codex overflow probe parity & PLAYTEST.md Batch 12M-12N sync', async () => {
    // 1. shots=ON-only `captureBaseCampCodexVisualShot`: fake-timer deterministic lifecycle,
    //    post-hydration layout overflow surfacing, fail-closed open/close timeouts & throwing finally restore
    vi.useFakeTimers();
    try {
      const runFake = async <T>(p: Promise<T>): Promise<T> => {
        let done = false;
        let out!: T;
        let err: unknown;
        let failed = false;
        p.then(
          (v) => {
            done = true;
            out = v;
          },
          (e) => {
            done = true;
            failed = true;
            err = e;
          },
        );
        for (let i = 0; i < 60 && !done; i += 1) {
          await vi.advanceTimersByTimeAsync(25);
        }
        if (failed) throw err;
        expect(done).toBe(true);
        return out;
      };

      const makeMockCodexShotPage = (cfg: {
        readonly opensOnKeyC: boolean;
        readonly closesOnEscape: boolean;
        readonly overflows?: readonly UiLayoutOverflowSample[];
        readonly cardCountByHydrateRaf?: readonly number[];
        readonly throwOnRafIndex?: number;
      }) => {
        let modalVisible = false;
        let rafCount = 0;
        let postOpenRafCount = 0;
        const keys: string[] = [];
        let blurCount = 0;
        let cardCountAtLayoutRead = -1;
        const currentCardCount = (): number => {
          if (!cfg.cardCountByHydrateRaf || cfg.cardCountByHydrateRaf.length === 0) {
            return -1;
          }
          const idx = Math.min(postOpenRafCount, cfg.cardCountByHydrateRaf.length - 1);
          return cfg.cardCountByHydrateRaf[idx]!;
        };
        const page = {
          pressKey: async (key: string) => {
            keys.push(key);
            if (key === 'KeyC' && cfg.opensOnKeyC) modalVisible = true;
            if (key === 'Escape' && cfg.closesOnEscape) modalVisible = false;
          },
          waitAnimationFrame: async () => {
            rafCount += 1;
            if (modalVisible) {
              postOpenRafCount += 1;
            }
            if (cfg.throwOnRafIndex !== undefined && rafCount === cfg.throwOnRafIndex) {
              throw new Error('synthetic mid-hydration raf boom');
            }
          },
          evaluate: async <T>(expr: string): Promise<T> => {
            if (expr.includes('activeElement')) {
              blurCount += 1;
              return undefined as T;
            }
            if (expr.includes('.nc-codex-card')) {
              return currentCardCount() as T;
            }
            if (expr.includes('readUiLayoutOverflows')) {
              cardCountAtLayoutRead = currentCardCount();
              return (cfg.overflows ?? []) as T;
            }
            if (expr.includes('.nc-codex-modal')) {
              return modalVisible as T;
            }
            return undefined as T;
          },
        } as unknown as CdpPage;
        return {
          page,
          getKeys: () => keys,
          getRafCount: () => rafCount,
          getBlurCount: () => blurCount,
          getCardCountAtLayoutRead: () => cardCountAtLayoutRead,
          isModalVisible: () => modalVisible,
        };
      };

      // (1a) Happy path: opens with KeyC, settles full R69-B9C progressive 24 -> 96 card hydration
      //      until mounted card count stabilizes across 2 consecutive rAFs (closing [R66-2]),
      //      reads post-hydration layout, captures 'basecamp-codex', closes with Escape and blurs cleanly.
      const progressive96 = makeMockCodexShotPage({
        opensOnKeyC: true,
        closesOnEscape: true,
        // Simulates live R69-B9C 96-species cold open: 24 immediate + 10/rAF up to 96 + veil flush
        cardCountByHydrateRaf: [24, 24, 30, 40, 50, 60, 70, 80, 90, 96, 96, 96],
      });
      const capturedTags: string[] = [];
      const happyRes = await runFake(
        captureBaseCampCodexVisualShot(
          progressive96.page,
          'r59-happy',
          async (tag) => {
            capturedTags.push(tag);
          },
          { timeoutMs: 200 },
        ),
      );
      expect(happyRes).toEqual({ captured: true, samples: [], errors: [] });
      expect(capturedTags).toEqual(['basecamp-codex']);
      expect(progressive96.getCardCountAtLayoutRead()).toBe(96);
      expect(progressive96.getKeys()).toEqual(['KeyC', 'Escape']);
      expect(progressive96.getRafCount()).toBeGreaterThanOrEqual(12);
      expect(progressive96.isModalVisible()).toBe(false);
      expect(progressive96.getBlurCount()).toBeGreaterThanOrEqual(2);

      // (1b) Post-hydration hard layout violation surfacing (e.g. codex_grid_overflow_cue_missing)
      //      + hydrateFrames: 0 still waits >= 1 post-open veil rAF (never races queueGridScrollVeil)
      const hardOverflowSample: UiLayoutOverflowSample = {
        kind: 'codex_grid_overflow_cue_missing',
        selector: '.nc-codex-grid-wrap .nc-codex-grid-scroll-cue',
        axis: 'y',
        scrollPx: 920,
        clientPx: 420,
        sampleText: 'class=false cue=false rect=false',
      };
      const ovMock = makeMockCodexShotPage({
        opensOnKeyC: true,
        closesOnEscape: true,
        overflows: [hardOverflowSample],
      });
      const ovRes = await runFake(
        captureBaseCampCodexVisualShot(ovMock.page, 'r59-ov', async () => {}, {
          timeoutMs: 200,
          hydrateFrames: 0,
        }),
      );
      expect(ovRes.captured).toBe(true);
      expect(ovRes.errors).toEqual([]);
      expect(ovRes.samples).toEqual([hardOverflowSample]);
      expect(isHardUiLayoutViolationKind(ovRes.samples[0]!.kind)).toBe(true);
      expect(ovMock.getRafCount()).toBeGreaterThanOrEqual(4); // pre + post-KeyC + >=1 veil + close

      // (1c) Open timeout fails closed without invoking captureShot
      const stuckOpen = makeMockCodexShotPage({ opensOnKeyC: false, closesOnEscape: true });
      let shotCalled = false;
      const openTimeoutRes = await runFake(
        captureBaseCampCodexVisualShot(
          stuckOpen.page,
          'r59-open-timeout',
          async () => {
            shotCalled = true;
          },
          { timeoutMs: 60 },
        ),
      );
      expect(openTimeoutRes.captured).toBe(false);
      expect(shotCalled).toBe(false);
      expect(openTimeoutRes.errors.some((e) => e.includes('KeyC failed to open .nc-codex-modal'))).toBe(
        true,
      );

      // (1d) Close timeout fails closed with explicit error
      const stuckClose = makeMockCodexShotPage({ opensOnKeyC: true, closesOnEscape: false });
      const closeTimeoutRes = await runFake(
        captureBaseCampCodexVisualShot(stuckClose.page, 'r59-close-timeout', async () => {}, {
          timeoutMs: 60,
          hydrateFrames: 1,
        }),
      );
      expect(closeTimeoutRes.captured).toBe(true);
      expect(
        closeTimeoutRes.errors.some((e) => e.includes('Escape failed to close .nc-codex-modal')),
      ).toBe(true);

      // (1e) Throwing captureShot (with invalid hydrateFrames: -5 falling back to safe >=10 default)
      //      AND mid-hydration throw bypassing normal Escape path MUST both close modal & blur in finally ([R66-3])
      const throwMock = makeMockCodexShotPage({ opensOnKeyC: true, closesOnEscape: true });
      const throwRes = await runFake(
        captureBaseCampCodexVisualShot(
          throwMock.page,
          'r59-throw',
          async () => {
            throw new Error('synthetic png write failed');
          },
          { timeoutMs: 200, hydrateFrames: -5 },
        ),
      );
      expect(throwRes.captured).toBe(false);
      expect(throwRes.errors.some((e) => e.includes('synthetic png write failed'))).toBe(true);
      expect(throwMock.getRafCount()).toBeGreaterThanOrEqual(13); // 1 pre + 1 post-KeyC + 10 fallback + 1 close
      expect(throwMock.isModalVisible()).toBe(false);
      expect(throwMock.getKeys()).toContain('Escape');

      // Mid-hydration throw on rAF #3 bypasses normal Escape path -> exercises `finally` recovery!
      const midThrowMock = makeMockCodexShotPage({
        opensOnKeyC: true,
        closesOnEscape: true,
        throwOnRafIndex: 3,
      });
      let midShotCalled = false;
      const midThrowRes = await runFake(
        captureBaseCampCodexVisualShot(
          midThrowMock.page,
          'r59-mid-throw',
          async () => {
            midShotCalled = true;
          },
          { timeoutMs: 200, hydrateFrames: 4 },
        ),
      );
      expect(midThrowRes.captured).toBe(false);
      expect(midShotCalled).toBe(false);
      expect(midThrowRes.errors.some((e) => e.includes('synthetic mid-hydration raf boom'))).toBe(true);
      expect(midThrowMock.isModalVisible()).toBe(false);
      expect(midThrowMock.getKeys()).toEqual(['KeyC', 'Escape']);
      expect(midThrowMock.getBlurCount()).toBeGreaterThanOrEqual(2);
    } finally {
      vi.useRealTimers();
    }

    // 2. Core [R150-Play-1] (a1dde1e4) post-battle/flee immediate WASD/Arrow move feel parity
    expect(
      canFastFinishBattleOutroForExploreMove({
        isPreview: false,
        phase: 'explore',
        isRepeat: false,
        isBattleEntranceLocked: false,
        isAnyModalOrPendingChoiceOpen: false,
      }),
    ).toBe(true);
    expect(
      canFastFinishBattleOutroForExploreMove({
        isPreview: false,
        phase: 'explore',
        isRepeat: true,
        isBattleEntranceLocked: false,
        isAnyModalOrPendingChoiceOpen: false,
      }),
    ).toBe(false);
    expect(
      canFastFinishBattleOutroForExploreMove({
        isPreview: false,
        phase: 'explore',
        isRepeat: false,
        isBattleEntranceLocked: false,
        isAnyModalOrPendingChoiceOpen: true,
      }),
    ).toBe(false);
    expect(
      canFastFinishBattleOutroForExploreMove({
        isPreview: false,
        phase: 'battle',
        isRepeat: false,
        isBattleEntranceLocked: false,
        isAnyModalOrPendingChoiceOpen: false,
      }),
    ).toBe(false);
    expect(
      canBufferPostBattleExitMove({
        isPreview: false,
        phase: 'battle',
        hasActiveBattle: true,
        isRepeat: false,
        isBattleEntranceLocked: false,
        isAnyModalOrPendingChoiceOpen: false,
        hasQueuedBattleExitAction: true,
      }),
    ).toBe(true);
    expect(
      canBufferPostBattleExitMove({
        isPreview: false,
        phase: 'battle',
        hasActiveBattle: true,
        isRepeat: false,
        isBattleEntranceLocked: true,
        isAnyModalOrPendingChoiceOpen: false,
        hasQueuedBattleExitAction: true,
      }),
    ).toBe(false);
    expect(hasActiveBattleOutroState(0.45, false)).toBe(true);
    expect(hasActiveBattleOutroState(0, true)).toBe(true);
    expect(hasActiveBattleOutroState(0, false)).toBe(false);
    expect(hasActiveBattleOutroState(Number.NaN, false)).toBe(false);
    for (const blocked of ['Space', 'Enter', 'KeyJ', 'KeyK', 'KeyP', 'KeyF', 'Tab', 'Digit1']) {
      expect(isBattleOutroBlockedKey(blocked)).toBe(true);
    }
    for (const moveCode of ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']) {
      expect(isBattleOutroBlockedKey(moveCode)).toBe(false);
    }

    // 3. @mon-ui R69-B9C (b0469872) Codex progressive 24-card open hydration & scroll-cue probe parity
    const runCodexProbe = (cfg: {
      readonly scrollHeight: number;
      readonly clientHeight: number;
      readonly hasMoreClass: boolean;
      readonly cueHidden: boolean;
    }): readonly UiLayoutOverflowSample[] => {
      const cueEl = {
        hidden: cfg.cueHidden,
        textContent: '向下滚动查看更多夜兽',
        closest: () => null,
        getBoundingClientRect: () => ({ top: 616, bottom: 640, left: 100, right: 680, width: 580, height: 24 }),
        _style: { display: cfg.cueHidden ? 'none' : 'flex', visibility: 'visible', opacity: '1' },
      };
      const gridEl = {
        getBoundingClientRect: () => ({
          top: 220,
          bottom: 220 + cfg.scrollHeight,
          left: 100,
          right: 680,
          width: 580,
          height: cfg.scrollHeight,
        }),
      };
      const paneEl = {
        hidden: false,
        clientHeight: cfg.clientHeight,
        scrollHeight: cfg.scrollHeight,
        scrollTop: 0,
        firstElementChild: gridEl,
        closest: () => null,
        getBoundingClientRect: () => ({
          top: 220,
          bottom: 220 + cfg.clientHeight,
          left: 100,
          right: 680,
          width: 580,
          height: cfg.clientHeight,
        }),
      };
      const wrapEl = {
        hidden: false,
        classList: { contains: (c: string) => c === 'nc-codex-grid-wrap--has-more-below' && cfg.hasMoreClass },
        closest: () => null,
        querySelector: (sel: string) =>
          sel === '.nc-codex-grid-pane' ? paneEl : sel === '.nc-codex-grid-scroll-cue' ? cueEl : null,
        getBoundingClientRect: () => ({
          top: 220,
          bottom: 220 + cfg.clientHeight,
          left: 100,
          right: 680,
          width: 580,
          height: cfg.clientHeight,
        }),
        _style: { display: 'block', visibility: 'visible', opacity: '1' },
      };
      const doc = {
        documentElement: { clientWidth: 1280, clientHeight: 720, scrollWidth: 1280, scrollHeight: 720 },
        body: { clientWidth: 1280, clientHeight: 720, scrollWidth: 1280, scrollHeight: 720 },
        querySelector: (sel: string) => (sel === '.nc-codex-grid-wrap' ? wrapEl : null),
        querySelectorAll: () => [],
      };
      const win: Record<string, unknown> = {
        innerWidth: 1280,
        innerHeight: 720,
        document: doc,
        performance: { now: () => 1000 },
        console: { error: () => {}, warn: () => {} },
        addEventListener: () => {},
        requestAnimationFrame: () => 1,
        cancelAnimationFrame: () => {},
        getComputedStyle: (el: { _style?: Record<string, string> }) => el._style ?? {},
      };
      new Function('window', 'document', 'performance', 'console', PASSIVE_PROBE_SCRIPT)(
        win,
        doc,
        win.performance,
        win.console,
      );
      return (
        win.__ncPlaytestProbe as { readUiLayoutOverflows: () => readonly UiLayoutOverflowSample[] }
      ).readUiLayoutOverflows();
    };
    // 24 immediate cards (~915px) inside 420px pane with active R69-B9C --has-more-below & cue -> 0 violations
    expect(
      runCodexProbe({ scrollHeight: 915, clientHeight: 420, hasMoreClass: true, cueHidden: false }),
    ).toEqual([]);
    // Short 4-card list (no scroll) -> 0 false positives even with --has-more-below off & cue hidden
    expect(
      runCodexProbe({ scrollHeight: 420, clientHeight: 420, hasMoreClass: false, cueHidden: true }),
    ).toEqual([]);
    // Overflowing hydrated grid with missing --has-more-below / hidden cue -> MUST fail hard!
    expect(
      runCodexProbe({ scrollHeight: 915, clientHeight: 420, hasMoreClass: false, cueHidden: true }).some(
        (s) => s.kind === 'codex_grid_overflow_cue_missing',
      ),
    ).toBe(true);

    // 4. [R66-4][P2] auditPlaytestDocSyntax Rule 6 MUST catch mixed-trigger untagged runs & `ms LT` / `LT=0`
    expect(
      auditPlaytestDocSyntax(
        '- [SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF] shots=ON max=33.4ms, 截屏采拍 VIS_EXIT=0\n',
        [],
      ).some((e) => /SHOTS=ON \/ NON-COMPARABLE WITH CLEAN PERF/.test(e)),
    ).toBe(true);
    expect(
      auditPlaytestDocSyntax('- 捕获 `51–83ms` LT，`shots=ON` 独立录得 `6/9` 轮\n', []).some((e) =>
        /SHOTS=ON \/ NON-COMPARABLE WITH CLEAN PERF/.test(e),
      ),
    ).toBe(true);
    expect(
      auditPlaytestDocSyntax('- `shots=ON` `LT=0`\n', []).some((e) =>
        /SHOTS=ON \/ NON-COMPARABLE WITH CLEAN PERF/.test(e),
      ),
    ).toBe(true);
    expect(
      auditPlaytestDocSyntax(
        '- 捕获 `51–83ms` LT，独立口径 `[SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF]` `shots=ON` 独立录得 `6/9` 轮\n',
        [],
      ),
    ).toEqual([]);

    // 5. [R66-1] docs/PLAYTEST.md synced through Batch 12M (e0055645), Batch 12N (42d53061) & Batch 12O (01611a43)
    const r59PlaytestMd = fs.readFileSync(path.resolve(REPO_ROOT, 'docs/PLAYTEST.md'), 'utf8');
    expect(r59PlaytestMd).toContain('e0055645');
    expect(r59PlaytestMd).toContain('42d53061');
    expect(r59PlaytestMd).toContain('01611a43');
    expect(r59PlaytestMd).toContain('c592df91');
    const r59TestFileCount = Number.parseInt(
      /全仓单测文件扩展至\s*\*\*`(\d+)`\*\*/.exec(r59PlaytestMd)?.[1] ?? '0',
      10,
    );
    expect(r59TestFileCount).toBeGreaterThanOrEqual(834);
    expect(r59PlaytestMd).toContain('#48');
    expect(r59PlaytestMd).toContain('Visual QA Inspector R112');
    const diskShotsR59 = fs
      .readdirSync(path.resolve(REPO_ROOT, 'tools/playtest/screens'))
      .filter((f) => f.toLowerCase().endsWith('.png'));
    expect(auditPlaytestDocSyntax(r59PlaytestMd, diskShotsR59, { repoRoot: REPO_ROOT })).toEqual([]);
  });

  it('Case #49 (R60): Red-Team R67 all 5 closures ([R67-1..5]) + @mon-content Ship #8/#9/Batch 9A expansion unblock & PLAYTEST.md Batch 12P-12R sync', async () => {
    // 1. [R67-1][P1] & [R67-5][P2]: captureBaseCampCodexVisualShot MUST fail closed on:
    //    (a) 0-card empty Codex grid, (b) non-stabilizing maxHydrateFrames exhaustion,
    //    (c) mid-hydration DOM loss (-1), while (d) hydrateFrames: 0 on real card-count path
    //    still settles >= 2 stable rAFs (with >=1 veil rAF) and supports 144-species hydration!
    vi.useFakeTimers();
    try {
      const runFake = async <T>(p: Promise<T>): Promise<T> => {
        let done = false;
        let out!: T;
        let err: unknown;
        let failed = false;
        p.then(
          (v) => {
            done = true;
            out = v;
          },
          (e) => {
            done = true;
            failed = true;
            err = e;
          },
        );
        for (let i = 0; i < 80 && !done; i += 1) {
          await vi.advanceTimersByTimeAsync(25);
        }
        if (failed) throw err;
        expect(done).toBe(true);
        return out;
      };

      const makeCardSeqPage = (cardCounts: readonly number[]) => {
        let modalVisible = false;
        let postOpenRaf = 0;
        let shotCalled = false;
        let cardAtLayout = -99;
        const page = {
          pressKey: async (key: string) => {
            if (key === 'KeyC') modalVisible = true;
            if (key === 'Escape') modalVisible = false;
          },
          waitAnimationFrame: async () => {
            if (modalVisible) postOpenRaf += 1;
          },
          evaluate: async <T>(expr: string): Promise<T> => {
            if (expr.includes('activeElement')) return undefined as T;
            if (expr.includes('.nc-codex-card')) {
              const idx = Math.min(postOpenRaf, cardCounts.length - 1);
              return cardCounts[idx]! as T;
            }
            if (expr.includes('readUiLayoutOverflows')) {
              const idx = Math.min(postOpenRaf, cardCounts.length - 1);
              cardAtLayout = cardCounts[idx]!;
              return [] as T;
            }
            if (expr.includes('.nc-codex-modal')) return modalVisible as T;
            return undefined as T;
          },
        } as unknown as CdpPage;
        return {
          page,
          markShot: async () => {
            shotCalled = true;
          },
          wasShotCalled: () => shotCalled,
          getCardAtLayout: () => cardAtLayout,
          getPostOpenRaf: () => postOpenRaf,
          isModalVisible: () => modalVisible,
        };
      };

      // (1a) Broken 0-card empty Codex grid MUST fail closed without capturing screenshot
      const emptyZero = makeCardSeqPage([0, 0, 0, 0]);
      const emptyRes = await runFake(
        captureBaseCampCodexVisualShot(emptyZero.page, 'r67-empty', emptyZero.markShot, {
          timeoutMs: 200,
        }),
      );
      expect(emptyRes.captured).toBe(false);
      expect(emptyZero.wasShotCalled()).toBe(false);
      expect(emptyRes.errors.some((e) => /0 \.nc-codex-card/.test(e))).toBe(true);
      expect(emptyZero.isModalVisible()).toBe(false);

      // (1b) Non-stabilizing hydration hitting maxHydrateFrames cap MUST fail closed
      const endlessGrowth = makeCardSeqPage(Array.from({ length: 40 }, (_, i) => 24 + i * 6));
      const growthRes = await runFake(
        captureBaseCampCodexVisualShot(endlessGrowth.page, 'r67-cap', endlessGrowth.markShot, {
          timeoutMs: 200,
          maxHydrateFrames: 8,
        }),
      );
      expect(growthRes.captured).toBe(false);
      expect(endlessGrowth.wasShotCalled()).toBe(false);
      expect(growthRes.errors.some((e) => /did not stabilize within 8 rAF/.test(e))).toBe(true);
      expect(endlessGrowth.isModalVisible()).toBe(false);

      // (1c) Mid-hydration DOM loss (-1) MUST fail closed immediately without capturing
      const vanishedDom = makeCardSeqPage([24, 24, 34, -1, -1, -1]);
      const vanishedRes = await runFake(
        captureBaseCampCodexVisualShot(vanishedDom.page, 'r67-vanish', vanishedDom.markShot, {
          timeoutMs: 200,
        }),
      );
      expect(vanishedRes.captured).toBe(false);
      expect(vanishedDom.wasShotCalled()).toBe(false);
      expect(vanishedRes.errors.some((e) => /vanished during hydration/.test(e))).toBe(true);
      expect(vanishedDom.isModalVisible()).toBe(false);

      // (1d) Real card-count path with hydrateFrames: 0 AND 144-species expansion (15 rAFs < new 24 cap)
      const realZeroOpt = makeCardSeqPage([84, 84, 84, 84]);
      const realZeroRes = await runFake(
        captureBaseCampCodexVisualShot(realZeroOpt.page, 'r67-real-zero', realZeroOpt.markShot, {
          timeoutMs: 200,
          hydrateFrames: 0,
        }),
      );
      expect(realZeroRes).toEqual({ captured: true, samples: [], errors: [] });
      expect(realZeroOpt.getCardAtLayout()).toBe(84);
      expect(realZeroOpt.getPostOpenRaf()).toBeGreaterThanOrEqual(3); // 1 post-KeyC + 2 stable rAFs

      const roster144 = makeCardSeqPage([
        24, 24, 34, 44, 54, 64, 74, 84, 94, 104, 114, 124, 134, 144, 144, 144,
      ]);
      const roster144Res = await runFake(
        captureBaseCampCodexVisualShot(roster144.page, 'r67-144', roster144.markShot, {
          timeoutMs: 200,
        }),
      );
      expect(roster144Res).toEqual({ captured: true, samples: [], errors: [] });
      expect(roster144.getCardAtLayout()).toBe(144);
    } finally {
      vi.useRealTimers();
    }

    // 2. [R67-2][P1] Quantile & bucket counter invariants in validateRunPerfBudget, reloadSegments & validateBattleEntries
    const validFp60: FramePacingSummary = {
      totalFrames: 100,
      medianMs: 16.7,
      effectiveHz: 60,
      maxFrameMs: 33.4,
      p95Ms: 16.8,
      p99Ms: 33.3,
      over20ms: 3,
      over33ms: 2,
      over50ms: 0,
      droppedFramesVsMedian: 3,
      maxExcessOverMedianMs: 16.7,
      bootFrames: 10,
      bootMaxFrameMs: 20,
    };
    const validLt: LongTaskSummary = {
      supported: true,
      bootCount: 0,
      bootMaxMs: 0,
      gameplayCount: 0,
      gameplayMaxMs: 0,
      gameplayTotalMs: 0,
      totalCount: 0,
      maxDurationMs: 0,
    };
    expect(
      validateRunPerfBudget(
        { runLabel: 'r67-clean', framePacing: validFp60, longTasks: validLt },
        undefined,
        { requireCanonical60Hz: true },
      ),
    ).toEqual([]);
    // Inverted quantiles (p95=85 / p99=120 > max=33.4) MUST fail closed!
    expect(
      validateRunPerfBudget(
        {
          runLabel: 'r67-bad-quantile',
          framePacing: { ...validFp60, p95Ms: 85, p99Ms: 120 },
          longTasks: validLt,
        },
        undefined,
        { requireCanonical60Hz: true },
      ).some((e) => /inconsistent framePacing quantiles\/buckets/.test(e)),
    ).toBe(true);
    // Inverted bucket counts (over33ms=5 > over20ms=0) MUST fail closed!
    expect(
      validateRunPerfBudget(
        {
          runLabel: 'r67-bad-buckets',
          framePacing: { ...validFp60, over20ms: 0, over33ms: 5 },
          longTasks: validLt,
        },
        undefined,
        { requireCanonical60Hz: true },
      ).some((e) => /inconsistent framePacing quantiles\/buckets/.test(e)),
    ).toBe(true);
    // Inverted quantiles inside reloadSegments.preReload MUST fail closed!
    expect(
      validateRunPerfBudget(
        {
          runLabel: 'r67-bad-reload-seg',
          framePacing: validFp60,
          longTasks: validLt,
          reloadSegments: {
            preReload: {
              frames: 40,
              medianMs: 16.7,
              effectiveHz: 60,
              p95Ms: 85,
              p99Ms: 120,
              over50ms: 0,
              droppedFramesVsMedian: 0,
              maxFrameMs: 33.4,
              bootMaxFrameMs: 0,
              gameplayLongTasks: 0,
              bootLongTasks: 0,
              longTasksSupported: true,
            },
            postReload: {
              frames: 60,
              medianMs: 16.7,
              effectiveHz: 60,
              p95Ms: 16.8,
              p99Ms: 33.3,
              over50ms: 0,
              droppedFramesVsMedian: 1,
              maxFrameMs: 33.4,
              bootMaxFrameMs: 20,
              gameplayLongTasks: 0,
              bootLongTasks: 0,
              longTasksSupported: true,
            },
          },
        },
        undefined,
        { requireCanonical60Hz: true },
      ).some((e) => /preReload.*inconsistent reload segment quantiles\/buckets/.test(e)),
    ).toBe(true);
    // Battle entry inverted p95FrameMs > maxFrameMs & framesOver33ms > framesOver20ms MUST fail closed!
    expect(
      validateBattleEntries(
        [
          {
            runLabel: 'r67-bad-battle-entry',
            motion: 'normal',
            framePacing: { medianMs: 16.7, effectiveHz: 60 },
            battleEntries: [
              {
                battleIndex: 1,
                speciesId: 'echo_eave',
                isBoss: false,
                floor: 1,
                expectedTotalMs: 280,
                expectedInputUnlockMs: 280,
                entranceDurationMs: 285,
                hudVisibleMs: 50,
                frameCount: 10,
                medianMs: 16.7,
                effectiveHz: 60,
                p95FrameMs: 95,
                maxFrameMs: 33.4,
                framesOver20ms: 0,
                framesOver33ms: 5,
                framesOver50ms: 0,
                droppedFramesVsMedian: 0,
                maxExcessOverMedianMs: 16.7,
                longTasksCount: 0,
                longTasksMaxMs: 0,
              },
            ],
          },
        ],
        'normal',
        { requireCanonical60Hz: true },
      ).some((e) => /inconsistent battle-entry quantiles\/buckets/.test(e)),
    ).toBe(true);

    // 3. [R67-3][P1] inspectBaseCampSubModals MUST enforce fail-closed first-paint latency budget when LT=0
    const makeStallSubModalPage = (
      openWallMs: number,
      firstRafMs: number,
      longTasksCount = 0,
      longTasksMaxMs = 0,
    ): CdpPage => {
      const openSet = new Set<string>();
      return {
        pressKey: async (key: string) => {
          if (key === 'KeyC') openSet.add('.nc-codex-modal');
          if (key === 'KeyH') openSet.add('.nc-chronicle-card');
          if (key === 'Escape') openSet.clear();
        },
        waitAnimationFrame: async () => {},
        evaluate: async <T>(expr: string): Promise<T> => {
          if (expr.includes('__ncSubModalPerf') && expr.includes('openWallMs')) {
            return {
              openWallMs,
              firstRafMs,
              keyAnchored: true,
              rafMeasured: true,
              longTasksSupported: true,
              longTasksCount,
              longTasksMaxMs,
            } as unknown as T;
          }
          if (expr.includes('firstRafMs === null')) return false as unknown as T;
          if (expr.includes('readUiLayoutOverflows')) return [] as unknown as T;
          for (const spec of BASECAMP_SUBMODAL_SPECS) {
            if (expr.includes(JSON.stringify(spec.selector))) {
              return openSet.has(spec.selector) as unknown as T;
            }
          }
          return undefined as T;
        },
      } as unknown as CdpPage;
    };
    // [R69-5] Deterministic fake-timer coverage for both single-axis breaches & LT precedence
    vi.useFakeTimers();
    try {
      const stallSubRes = await inspectBaseCampSubModals(makeStallSubModalPage(240, 260), 'r67-stall', {
        timeoutMs: 200,
      });
      expect(stallSubRes.errors.length).toBe(2);
      expect(stallSubRes.errors.every((e) => /exceeded 50ms first-paint budget/.test(e))).toBe(true);
      const openWallOnlyRes = await inspectBaseCampSubModals(
        makeStallSubModalPage(60, 40),
        'r69-openwall-only',
        { timeoutMs: 200 },
      );
      expect(openWallOnlyRes.errors.length).toBe(2);
      expect(openWallOnlyRes.errors.every((e) => /exceeded 50ms first-paint budget/.test(e))).toBe(true);
      const firstRafOnlyRes = await inspectBaseCampSubModals(
        makeStallSubModalPage(20, 60),
        'r69-firstraf-only',
        { timeoutMs: 200 },
      );
      expect(firstRafOnlyRes.errors.length).toBe(2);
      expect(firstRafOnlyRes.errors.every((e) => /exceeded 50ms first-paint budget/.test(e))).toBe(true);
      const ltPrecedenceRes = await inspectBaseCampSubModals(
        makeStallSubModalPage(20, 80, 1, 55),
        'r69-lt-precedence',
        { timeoutMs: 200 },
      );
      expect(ltPrecedenceRes.errors.length).toBe(2);
      expect(ltPrecedenceRes.errors.every((e) => /LongTask/.test(e))).toBe(true);
      // Low-Hz scaled ceiling (e.g. 24Hz -> 104.25ms) allows legitimate 83.4ms 2-vsync first paint
      const lowHzSubRes = await inspectBaseCampSubModals(makeStallSubModalPage(41.7, 83.4), 'r67-24hz', {
        timeoutMs: 200,
        maxFirstRafMs: 104.25,
      });
      expect(lowHzSubRes.errors).toEqual([]);
    } finally {
      vi.useRealTimers();
    }

    // 4. [R67-4][P1] auditPlaytestDocSyntax Rule 6 MUST catch VIS_EXIT group merge, --screenshots perf bullets & >260-char clauses
    expect(
      auditPlaytestDocSyntax(
        '- [SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF] shots=ON VIS_EXIT=0，次轮 shots=ON max=49.9ms / 0 LT\n',
        [],
      ).some((e) => /SHOTS=ON \/ NON-COMPARABLE WITH CLEAN PERF/.test(e)),
    ).toBe(true);
    expect(
      auditPlaytestDocSyntax(
        '- [SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF] VIS_EXIT=0，次轮 VIS_EXIT=0\n',
        [],
      ).some((e) => /SHOTS=ON \/ NON-COMPARABLE WITH CLEAN PERF/.test(e)),
    ).toBe(true);
    expect(
      auditPlaytestDocSyntax(
        `- shots=ON ${'说明文字'.repeat(70)} max=55.1ms / LT=1\n`,
        [],
      ).some((e) => /SHOTS=ON \/ NON-COMPARABLE WITH CLEAN PERF/.test(e)),
    ).toBe(true);
    expect(
      auditPlaytestDocSyntax(
        '- **`V1`（`--campaign --floors=5 --screenshots=...`）**：**`PASS`**（Run 1 `max=33.4ms` / `LT=0`）。\n',
        [],
      ).some((e) => /SHOTS=ON \/ NON-COMPARABLE WITH CLEAN PERF/.test(e)),
    ).toBe(true);
    // CLI table cell `--screenshots=...` in a separate markdown column MUST NOT false-positive
    expect(
      auditPlaytestDocSyntax(
        '| `id` | P2 | `@mon-ui` | `--gpu max=166.9ms` | `node tools/playtest/run.ts --screenshots=../.tmp/x` |\n',
        [],
      ),
    ).toEqual([]);

    // 5. @mon-content expansion unblock: Rule 5 rejects overclaimed counts (doc > live) & allows forward expansion (doc < live)
    const overclaimDoc = `> **测试环境**：内容包 **\`${CODEX_DATASET.species.length}\` 兽 / \`${CODEX_DATASET.skills.length}\` 技 / \`${CODEX_DATASET.relics.length}\` 遗物 / \`${CODEX_DATASET.affixes.length + 12}\` 词条 / \`${CODEX_DATASET.encounters.length}\` 遭遇**\n`;
    expect(
      auditPlaytestDocSyntax(overclaimDoc, [], { repoRoot: REPO_ROOT }).some((e) =>
        e.includes('affixes') || e.includes('词条'),
      ),
    ).toBe(true);
    const expandedForwardDoc = `> **测试环境**：内容包 **\`${CODEX_DATASET.species.length}\` 兽 / \`${CODEX_DATASET.skills.length}\` 技 / \`${CODEX_DATASET.relics.length}\` 遗物 / \`${CODEX_DATASET.affixes.length - 1}\` 词条 / \`${CODEX_DATASET.encounters.length}\` 遭遇**\n`;
    expect(auditPlaytestDocSyntax(expandedForwardDoc, [], { repoRoot: REPO_ROOT })).toEqual([]);

    // 6. docs/PLAYTEST.md synced through Batch 12P (ebf2e5cf) & Batch 12R (056273e1, 841 test files, R114-R115)
    const r60PlaytestMd = fs.readFileSync(path.resolve(REPO_ROOT, 'docs/PLAYTEST.md'), 'utf8');
    expect(r60PlaytestMd).toContain('ebf2e5cf');
    expect(r60PlaytestMd).toContain('056273e1');
    expect(r60PlaytestMd).toContain('a265deac');
    const r60TestFileCount = Number.parseInt(
      /全仓单测文件扩展至\s*\*\*`(\d+)`\*\*/.exec(r60PlaytestMd)?.[1] ?? '0',
      10,
    );
    expect(r60TestFileCount).toBeGreaterThanOrEqual(841);
    expect(r60PlaytestMd).toContain('#49');
    expect(r60PlaytestMd).toContain('Visual QA Inspector R114');
    const diskShotsR60 = fs
      .readdirSync(path.resolve(REPO_ROOT, 'tools/playtest/screens'))
      .filter((f) => f.toLowerCase().endsWith('.png'));
    expect(auditPlaytestDocSyntax(r60PlaytestMd, diskShotsR60, { repoRoot: REPO_ROOT })).toEqual([]);
  });

  it('Case #50 (R61): [R156-Play-1]/[R154-Play-1] condition_pill_overflow & codex_sections_overflow zero-reflow diagnostic probes, [R68-1] Base Camp/inter-phase warning retention & formatting, Rule 6 alternating-class seenClasses closure & Batch 12S/12T PLAYTEST.md sync', async () => {
    // 1. Both probes were promoted to HARD violations in R63 after @mon-ui R69-B9G (a7e4dc0f, Batch 12W
    //    05b262b7) closed both to 0 across all 184+8 live checkpoints (R122-vis + Visual QA R122);
    //    see Case #52 (R63) for the full hard-gate promotion contract.
    expect(isHardUiLayoutViolationKind('condition_pill_overflow')).toBe(true);
    expect(isHardUiLayoutViolationKind('codex_sections_overflow')).toBe(true);

    // 2. Execute REAL PASSIVE_PROBE_SCRIPT to verify ([R68-2] strict coverage):
    //    (a) readDom(false) matches live selectors (`.nc-binding-bar`, `.nc-condition-pill`) and
    //        performs ZERO layout reads (scrollWidth/clientWidth/scrollHeight/clientHeight/getBoundingClientRect);
    //    (b) readUiLayoutOverflows() catches .nc-condition-pill (469 > 391, [R156-Play-1]) and
    //        .nc-codex-sections (812 > 808, [R154-Play-1]/[R156-Play-1]) EVEN under overflowX: 'auto'
    //        (proving skipScrollable = false is genuinely enforced!);
    //    (c) fitting elements (<= +2px tolerance), self-hidden elements, AND ancestor-[hidden] elements
    //        (matching live codexModal.ts / hud.ts backdrop/bar hiding) emit 0 samples.
    let layoutReads = 0;
    const makeTrackableBox = (cfg: {
      hidden: boolean;
      ancestorHidden?: boolean;
      classNames?: readonly string[];
      scrollWidth: number;
      clientWidth: number;
      textContent: string;
    }) => {
      const clsSet = new Set(cfg.classNames ?? []);
      const el: Record<string, unknown> = {
        hidden: cfg.hidden,
        textContent: cfg.textContent,
        className: Array.from(clsSet).join(' '),
        classList: { contains: (c: string) => clsSet.has(c) },
        closest: (sel: string) => (sel === '[hidden]' && cfg.ancestorHidden ? { hidden: true } : null),
        querySelector: () => null,
        querySelectorAll: () => [],
        getBoundingClientRect: () => {
          layoutReads += 1;
          return { left: 0, top: 0, right: cfg.clientWidth, bottom: 24, width: cfg.clientWidth, height: 24 };
        },
      };
      Object.defineProperty(el, 'scrollWidth', {
        get: () => {
          layoutReads += 1;
          return cfg.scrollWidth;
        },
      });
      Object.defineProperty(el, 'clientWidth', {
        get: () => {
          layoutReads += 1;
          return cfg.clientWidth;
        },
      });
      Object.defineProperty(el, 'scrollHeight', {
        get: () => {
          layoutReads += 1;
          return 24;
        },
      });
      Object.defineProperty(el, 'clientHeight', {
        get: () => {
          layoutReads += 1;
          return 24;
        },
      });
      return el;
    };

    const runProbeLayoutTest = (
      condEl: Record<string, unknown> | null,
      codexSecEl: Record<string, unknown> | null,
      overflowXStyle: 'auto' | 'hidden' = 'auto',
    ) => {
      layoutReads = 0;
      const bindingBarEl = {
        hidden: false,
        closest: () => null,
        querySelector: (sel: string) => (sel === '.nc-condition-pill' ? condEl : null),
        querySelectorAll: () => [],
      };
      const mockDoc: Record<string, unknown> = {
        documentElement: {},
        body: {},
        querySelector: (sel: string) => {
          if (sel === '.nc-binding-bar') return bindingBarEl;
          if (sel === '.nc-condition-pill' || sel === '.nc-binding-bar .nc-condition-pill') return condEl;
          if (sel === '.nc-codex-modal .nc-codex-sections') return codexSecEl;
          return null;
        },
        querySelectorAll: () => [],
      };
      const mockWin: Record<string, unknown> = {
        innerWidth: 1280,
        innerHeight: 720,
        addEventListener: () => {},
        removeEventListener: () => {},
        requestAnimationFrame: () => 1,
        cancelAnimationFrame: () => {},
        getComputedStyle: () => ({
          display: 'block',
          visibility: 'visible',
          opacity: '1',
          overflowX: overflowXStyle,
          overflowY: 'auto',
        }),
        performance: { now: () => 1000 },
        console: { error: () => {}, warn: () => {} },
        document: mockDoc,
      };
      new Function('window', 'document', 'performance', 'console', PASSIVE_PROBE_SCRIPT)(
        mockWin,
        mockDoc,
        mockWin.performance,
        mockWin.console,
      );
      const probe = mockWin.__ncPlaytestProbe as {
        readDom: (includeLayout?: boolean) => {
          conditionPillState?: string;
          uiLayoutOverflows?: readonly UiLayoutOverflowSample[];
        };
        readUiLayoutOverflows: () => readonly UiLayoutOverflowSample[];
      };
      const domSnap = probe.readDom(false);
      const readsDuringReadDom = layoutReads;
      const overflows = probe.readUiLayoutOverflows();
      return { domSnap, readsDuringReadDom, overflows };
    };

    // (2a) Visible overflowing .nc-condition-pill (469 > 391) + .nc-codex-sections (812 > 808)
    //      under overflowX: 'auto' (proving skipScrollable=false is enforced while readDom(false) hits condEl with 0 layout reads!)
    const overflowProbe = runProbeLayoutTest(
      makeTrackableBox({
        hidden: false,
        classNames: ['nc-condition-pill', 'nc-condition-pill--unmet'],
        scrollWidth: 469,
        clientWidth: 391,
        textContent: '✕ 未满足：需以五行克制命中 1 次（木惧金 · 全队无金行技，本战无法解锁）（0/1）',
      }),
      makeTrackableBox({
        hidden: false,
        scrollWidth: 812,
        clientWidth: 808,
        textContent: '1F 夜兽图鉴',
      }),
      'auto',
    );
    expect(overflowProbe.domSnap.conditionPillState).toBe('unmet');
    expect(overflowProbe.readsDuringReadDom).toBe(0);
    expect(
      overflowProbe.overflows.some(
        (s) =>
          s.kind === 'condition_pill_overflow' &&
          s.selector === '.nc-condition-pill' &&
          s.axis === 'x' &&
          s.scrollPx === 469 &&
          s.clientPx === 391,
      ),
    ).toBe(true);
    expect(
      overflowProbe.overflows.some(
        (s) =>
          s.kind === 'codex_sections_overflow' &&
          s.selector === '.nc-codex-sections' &&
          s.axis === 'x' &&
          s.scrollPx === 812 &&
          s.clientPx === 808,
      ),
    ).toBe(true);

    // (2b) Fitting (<= +2px tolerance) & ancestor-[hidden] (live codexModal.ts / hud.ts pattern) emit ZERO samples
    const cleanProbe = runProbeLayoutTest(
      makeTrackableBox({
        hidden: false,
        classNames: ['nc-condition-pill', 'nc-condition-pill--met'],
        scrollWidth: 393,
        clientWidth: 391,
        textContent: '✓ 已满足',
      }),
      makeTrackableBox({
        hidden: false,
        ancestorHidden: true,
        scrollWidth: 900,
        clientWidth: 800,
        textContent: '祖先隐藏兽谱',
      }),
      'auto',
    );
    expect(cleanProbe.readsDuringReadDom).toBe(0);
    expect(cleanProbe.overflows).toEqual([]);

    // 2c. [R68-1][P1] Base Camp / inter-phase layout warning retention & formatting:
    //     Informational diagnostics (e.g. `synergy_pill_clipped`) MUST be preserved (never silently
    //     dropped!) and formatted by `formatCampaignUiLayoutWarningsLine`, while NOT failing hard gates;
    //     hard violations like `codex_grid_overflow_cue_missing` MUST both be recorded AND fail hard gates.
    const bcWarnMap = new Map<
      string,
      {
        kind: UiLayoutOverflowSample['kind'];
        selector: string;
        axis: 'x' | 'y';
        maxScrollPx: number;
        minClientPx: number;
        count: number;
        firstCheckpoint: string;
        sampleText: string;
      }
    >();
    const infoWarnSample: UiLayoutOverflowSample = {
      kind: 'synergy_pill_clipped',
      selector: '.nc-synergy-strip',
      axis: 'x',
      scrollPx: 812,
      clientPx: 808,
      sampleText: '❖ 破盾 3件·极鸣',
    };
    const infoPage = {
      evaluate: async <T,>() => [infoWarnSample] as unknown as T,
    } as unknown as CdpPage;
    const infoFailures = await runInterPhaseLayoutCheck(
      infoPage,
      'r68-1',
      'basecamp-codex-hydrated',
      true,
      (samples) => recordCampaignUiLayoutSamples(bcWarnMap, 'basecamp-codex-hydrated', samples),
    );
    expect(infoFailures).toEqual([]);
    const hardCodexSample: UiLayoutOverflowSample = {
      kind: 'codex_grid_overflow_cue_missing',
      selector: '.nc-codex-grid-wrap .nc-codex-grid-scroll-cue',
      axis: 'y',
      scrollPx: 920,
      clientPx: 420,
      sampleText: 'class=false cue=false rect=false',
    };
    const hardPage = {
      evaluate: async <T,>() => [infoWarnSample, hardCodexSample] as unknown as T,
    } as unknown as CdpPage;
    const hardFailures = await runInterPhaseLayoutCheck(
      hardPage,
      'r68-1',
      'basecamp-codex',
      true,
      (samples) => recordCampaignUiLayoutSamples(bcWarnMap, 'basecamp-codex', samples),
    );
    expect(hardFailures.length).toBe(1);
    expect(hardFailures[0]).toContain('codex_grid_overflow_cue_missing');
    const recordedWarnings = Array.from(bcWarnMap.values());
    expect(recordedWarnings).toHaveLength(2);
    const infoSecWarn = recordedWarnings.find((w) => w.kind === 'synergy_pill_clipped');
    expect(infoSecWarn).toMatchObject({
      selector: '.nc-synergy-strip',
      axis: 'x',
      maxScrollPx: 812,
      minClientPx: 808,
      count: 2,
      firstCheckpoint: 'basecamp-codex-hydrated',
    });
    const formattedBcLine = formatCampaignUiLayoutWarningsLine(recordedWarnings);
    expect(formattedBcLine).toContain('uiLayoutWarnings:');
    expect(formattedBcLine).toContain('synergy_pill_clipped(x:812>808px x2 @basecamp-codex-hydrated)');
    expect(formatCampaignUiLayoutWarningsLine(undefined)).toBeNull();
    expect(formatCampaignUiLayoutWarningsLine([])).toBeNull();

    // 3. Rule 6 alternating-class seenClasses closure:
    //    `shots=ON` + `截屏采拍` + second `shots=ON` MUST NOT merge into group #1 to share a single tag!
    expect(
      auditPlaytestDocSyntax(
        '- [SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF] shots=ON 截屏采拍 shots=ON max=49.9ms / 0 LT\n',
        [],
      ).some((e) => /SHOTS=ON \/ NON-COMPARABLE WITH CLEAN PERF/.test(e)),
    ).toBe(true);
    expect(
      auditPlaytestDocSyntax(
        '- [SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF] shots=ON 截屏采拍，次轮 [SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF] shots=ON max=49.9ms / 0 LT\n',
        [],
      ),
    ).toEqual([]);

    // 4. Live Batch 12S/12T (21121d1e) 1F courtyard hearth & 2F stele brazier capture predicates remain intact
    const f1State = createShadowRun(42, 5);
    const f1DimHearth = f1State.floorTheme?.courtyardHearths?.find((h) => h.state === 'dim');
    expect(f1DimHearth).toBeDefined();
    const f1Kindled = stepShadow(
      {
        ...f1State,
        dungeon: { ...f1State.dungeon, playerPos: { x: f1DimHearth!.pos.x, y: f1DimHearth!.pos.y } },
      },
      { type: 'interact' },
    );
    expect(f1Kindled.lastEvents.some((e) => e.type === 'courtyard_hearth_kindled')).toBe(true);
    const r61ExploreDom: DomSnapshot = {
      ready: true,
      floorBadgeText: `第 1/${f1Kindled.maxFloors} 层`,
      floor: 1,
      maxFloors: f1Kindled.maxFloors,
      stepCount: f1Kindled.stats.stepsTaken,
      relicCount: f1Kindled.relics.length,
      relicIds: f1Kindled.relics.map((r) => r.id),
      codexPactedCount: f1Kindled.codex.pactedSpeciesCount,
      minimapHidden: false,
      playerX: f1Kindled.dungeon.playerPos.x,
      playerY: f1Kindled.dungeon.playerPos.y,
      motionBtnText: '动画：完整',
      motionBtnTitle: '',
      motionAttr: 'full',
      osReducedMedia: false,
      bindingBarVisible: false,
      bindingTargetName: '',
      bindingChancePct: null,
      conditionPillState: 'hidden',
      battleChasePillVisible: false,
      baseCampOpen: false,
      shrineOpen: false,
      sanctuaryOpen: false,
      vaultOpen: false,
      altarOpen: false,
      eliteTrialOpen: false,
      pactReplaceOpen: false,
      settlementOpen: false,
      settlementOutcome: null,
      partySlots: f1Kindled.party.members.map((m, idx) => ({
        index: idx,
        empty: false,
        active: idx === f1Kindled.party.activeIndex,
        name: CONTENT_PACK.species.find((s) => s.id === m.speciesId)?.name ?? m.speciesId,
        hpText: `${m.hp}/${m.maxHp}`,
        hp: m.hp,
        maxHp: m.maxHp,
      })),
    };
    expect(shouldCaptureCourtyardHearthKindledShot(f1Kindled, r61ExploreDom, false)).toBe(true);
    expect(
      shouldCaptureCourtyardHearthKindledShot(f1Kindled, { ...r61ExploreDom, vaultOpen: true }, false),
    ).toBe(false);

    // 5. docs/PLAYTEST.md synced through Batch 12S (c862027c) & Batch 12T (21121d1e, 843 test files, R116-R118 & Visual QA R117)
    const r61PlaytestMd = fs.readFileSync(path.resolve(REPO_ROOT, 'docs/PLAYTEST.md'), 'utf8');
    expect(r61PlaytestMd).toContain('c862027c');
    expect(r61PlaytestMd).toContain('21121d1e');
    expect(r61PlaytestMd).toContain('2d7a44cd');
    const r61TestFileCount = Number.parseInt(
      /全仓单测文件扩展至\s*\*\*`(\d+)`\*\*/.exec(r61PlaytestMd)?.[1] ?? '0',
      10,
    );
    expect(r61TestFileCount).toBeGreaterThanOrEqual(843);
    expect(r61PlaytestMd).toContain('#50');
    expect(r61PlaytestMd).toContain('Visual QA Inspector R117');
    expect(r61PlaytestMd).toContain('03cce841b75b0482');
    const diskShotsR61 = fs
      .readdirSync(path.resolve(REPO_ROOT, 'tools/playtest/screens'))
      .filter((f) => f.toLowerCase().endsWith('.png'));
    expect(auditPlaytestDocSyntax(r61PlaytestMd, diskShotsR61, { repoRoot: REPO_ROOT })).toEqual([]);
  });

  it('Case #51 (R62): Red-Team Retro-Audit R69 4-class closures ([R69-1..5]) — Rule 6 fence & metric-before-trigger, symmetric perf bucket/excess/reload-rollup/hudVisibleMs checks, Base Camp/settlement warning isolation & passed=false propagation, Codex deferred-portrait hydration & Batch 12U-12V PLAYTEST.md sync', async () => {
    // 1. [R69-1][P1] auditPlaytestDocSyntax Rule 6 MUST block metric-before-trigger merging, comma new-run
    //    boundaries, and inline triple-backtick spans permanently disabling Rule 6!
    expect(
      auditPlaytestDocSyntax(
        '- [SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF] Run 1 max=33.4ms 截屏采拍，Run 2 shots=ON max=66.7ms / 2 LT\n',
        [],
      ).some((e) => /SHOTS=ON \/ NON-COMPARABLE WITH CLEAN PERF/.test(e)),
      'metric-before-trigger Run 1 + untagged Run 2 MUST fail Rule 6',
    ).toBe(true);
    expect(
      auditPlaytestDocSyntax(
        '- [SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF] Run 1 截屏采拍，Run 2 shots=ON max=66.7ms / 2 LT\n',
        [],
      ).some((e) => /SHOTS=ON \/ NON-COMPARABLE WITH CLEAN PERF/.test(e)),
      'comma new-run boundary between Run 1 and untagged Run 2 MUST fail Rule 6',
    ).toBe(true);
    expect(
      auditPlaytestDocSyntax(
        '- ```code``` inline fence-like span\n- shots=ON max=66.7ms / 2 LT\n',
        [],
      ).some((e) => /line 2:/.test(e) && /SHOTS=ON \/ NON-COMPARABLE WITH CLEAN PERF/.test(e)),
      'inline triple-backtick span MUST NOT disable Rule 6 for subsequent lines',
    ).toBe(true);
    // Properly closed fenced blocks (``` and ```` containing ```) MUST still be skipped, and dual-tagged runs pass
    expect(
      auditPlaytestDocSyntax(
        '```bash\nshots=ON max=66.7ms / 2 LT\n```\n````md\n```\nshots=ON max=66.7ms / 2 LT\n````\n- [SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF] Run 1 max=33.4ms 截屏采拍，Run 2 [SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF] shots=ON max=66.7ms / 2 LT\n',
        [],
      ),
    ).toEqual([]);

    // 2. [R69-2][P1] Symmetric upper-bound bucket, droppedFramesVsMedian, maxExcessOverMedianMs,
    //    attributed-event count, reloadSegments rollup & hudVisibleMs > entranceDurationMs checks!
    const validFp60: FramePacingSummary = {
      totalFrames: 120,
      medianMs: 16.7,
      effectiveHz: 60,
      maxFrameMs: 33.4,
      p95Ms: 16.8,
      p99Ms: 16.8,
      over20ms: 1,
      over33ms: 1,
      over50ms: 0,
      droppedFramesVsMedian: 1,
      maxExcessOverMedianMs: 16.7,
      bootFrames: 10,
      bootMaxFrameMs: 16.8,
    };
    const validLt: LongTaskSummary = {
      supported: true,
      bootCount: 0,
      bootMaxMs: 0,
      gameplayCount: 0,
      gameplayMaxMs: 0,
      gameplayTotalMs: 0,
      totalCount: 0,
      maxDurationMs: 0,
    };
    expect(
      validateRunPerfBudget({ runLabel: 'r69-fp-clean', framePacing: validFp60, longTasks: validLt }),
    ).toEqual([]);
    // (2a) framePacing upper-bound contradictions: max=42 with over33=0; max=28 with over20=0;
    //      max=42 with dropped=0; max=42 with excess=0; slowFramesOver50ms.length > over50ms
    expect(
      validateRunPerfBudget({
        runLabel: 'r69-over33-zero',
        framePacing: { ...validFp60, maxFrameMs: 42, over20ms: 1, over33ms: 0, maxExcessOverMedianMs: 25.3 },
        longTasks: validLt,
      }).some((e) => /inconsistent framePacing/.test(e)),
    ).toBe(true);
    expect(
      validateRunPerfBudget({
        runLabel: 'r69-over20-zero',
        framePacing: { ...validFp60, maxFrameMs: 28, over20ms: 0, over33ms: 0, maxExcessOverMedianMs: 11.3 },
        longTasks: validLt,
      }).some((e) => /inconsistent framePacing/.test(e)),
    ).toBe(true);
    expect(
      validateRunPerfBudget({
        runLabel: 'r69-dropped-zero',
        framePacing: { ...validFp60, maxFrameMs: 42, over20ms: 1, over33ms: 1, droppedFramesVsMedian: 0, maxExcessOverMedianMs: 25.3 },
        longTasks: validLt,
      }).some((e) => /inconsistent framePacing/.test(e)),
    ).toBe(true);
    expect(
      validateRunPerfBudget({
        runLabel: 'r69-excess-mismatch',
        framePacing: { ...validFp60, maxFrameMs: 42, over20ms: 1, over33ms: 1, droppedFramesVsMedian: 1, maxExcessOverMedianMs: 0 },
        longTasks: validLt,
      }).some((e) => /inconsistent framePacing/.test(e)),
    ).toBe(true);
    expect(
      validateRunPerfBudget({
        runLabel: 'r69-slow-events-gt-over50',
        framePacing: {
          ...validFp60,
          slowFramesOver50ms: [
            {
              startTimeMs: 100,
              deltaMs: 55,
              floor: 1,
              step: 1,
              screen: 'explore',
              lastKey: null,
              msSinceLastKey: null,
              whisper: null,
            },
          ],
        },
        longTasks: validLt,
      }).some((e) => /inconsistent framePacing/.test(e)),
    ).toBe(true);
    expect(
      validateRunPerfBudget({
        runLabel: 'r69-lt-events-gt-count',
        framePacing: validFp60,
        longTasks: {
          ...validLt,
          gameplayEvents: [
            {
              startTimeMs: 100,
              durationMs: 55,
              name: 'self',
              floor: 1,
              step: 1,
              screen: 'explore',
              lastKey: null,
              msSinceLastKey: null,
              whisper: null,
            },
          ],
        },
      }).some((e) => /invalid gameplay LongTask metrics/.test(e)),
    ).toBe(true);

    // (2b) reloadSegments droppedFramesVsMedian contradiction + rollup mismatch vs framePacing
    const preSeg = {
      frames: 40,
      medianMs: 16.7,
      effectiveHz: 60,
      p95Ms: 16.8,
      p99Ms: 16.8,
      maxFrameMs: 16.8,
      over50ms: 0,
      droppedFramesVsMedian: 0,
      longTasksSupported: true,
      gameplayLongTasks: 0,
      bootMaxFrameMs: 16.8,
      bootLongTasks: 0,
    };
    const postSeg = {
      frames: 80,
      medianMs: 16.7,
      effectiveHz: 60,
      p95Ms: 16.8,
      p99Ms: 16.8,
      maxFrameMs: 33.4,
      over50ms: 0,
      droppedFramesVsMedian: 1,
      longTasksSupported: true,
      gameplayLongTasks: 0,
      bootMaxFrameMs: 16.8,
      bootLongTasks: 0,
    };
    expect(
      validateRunPerfBudget(
        { runLabel: 'r69-reload-clean', framePacing: validFp60, longTasks: validLt },
        { preReload: preSeg, postReload: postSeg },
      ),
    ).toEqual([]);
    expect(
      validateRunPerfBudget(
        { runLabel: 'r69-reload-dropped-zero', framePacing: validFp60, longTasks: validLt },
        { preReload: preSeg, postReload: { ...postSeg, droppedFramesVsMedian: 0 } },
      ).some((e) => /inconsistent reload segment/.test(e)),
    ).toBe(true);
    expect(
      validateRunPerfBudget(
        { runLabel: 'r69-reload-frames-mismatch', framePacing: validFp60, longTasks: validLt },
        { preReload: { ...preSeg, frames: 30 }, postReload: postSeg },
      ).some((e) => /inconsistent reloadSegments rollup/.test(e)),
    ).toBe(true);
    expect(
      validateRunPerfBudget(
        { runLabel: 'r69-reload-max-mismatch', framePacing: validFp60, longTasks: validLt },
        {
          preReload: preSeg,
          postReload: { ...postSeg, maxFrameMs: 49.9 },
        },
      ).some((e) => /inconsistent reloadSegments rollup/.test(e)),
    ).toBe(true);

    // (2c) validateBattleEntries symmetric upper-bound, dropped, excess & hudVisibleMs > entranceDurationMs
    const cleanBe = {
      battleIndex: 1,
      speciesId: 'echo_eave',
      isBoss: false,
      floor: 1,
      motion: 'normal' as const,
      expectedTotalMs: 280,
      expectedInputUnlockMs: 280,
      entranceDurationMs: 285,
      hudVisibleMs: 50,
      frameCount: 16,
      medianMs: 16.7,
      effectiveHz: 60,
      p95FrameMs: 16.8,
      maxFrameMs: 33.4,
      framesOver20ms: 1,
      framesOver33ms: 1,
      framesOver50ms: 0,
      droppedFramesVsMedian: 1,
      maxExcessOverMedianMs: 16.7,
      longTasksCount: 0,
      longTasksMaxMs: 0,
    };
    expect(
      validateBattleEntries([{ runLabel: 'r69-be-clean', motion: 'normal', battleEntries: [cleanBe] }], 'normal'),
    ).toEqual([]);
    expect(
      validateBattleEntries(
        [
          {
            runLabel: 'r69-be-over33-zero',
            motion: 'normal',
            battleEntries: [{ ...cleanBe, maxFrameMs: 42, framesOver33ms: 0, maxExcessOverMedianMs: 25.3 }],
          },
        ],
        'normal',
      ).some((e) => /inconsistent battle-entry/.test(e)),
    ).toBe(true);
    expect(
      validateBattleEntries(
        [
          {
            runLabel: 'r69-be-over20-zero',
            motion: 'normal',
            battleEntries: [{ ...cleanBe, maxFrameMs: 28, framesOver20ms: 0, framesOver33ms: 0, maxExcessOverMedianMs: 11.3 }],
          },
        ],
        'normal',
      ).some((e) => /inconsistent battle-entry/.test(e)),
    ).toBe(true);
    expect(
      validateBattleEntries(
        [
          {
            runLabel: 'r69-be-dropped-zero',
            motion: 'normal',
            battleEntries: [{ ...cleanBe, droppedFramesVsMedian: 0 }],
          },
        ],
        'normal',
      ).some((e) => /inconsistent battle-entry/.test(e)),
    ).toBe(true);
    expect(
      validateBattleEntries(
        [
          {
            runLabel: 'r69-be-excess-mismatch',
            motion: 'normal',
            battleEntries: [{ ...cleanBe, maxExcessOverMedianMs: 0 }],
          },
        ],
        'normal',
      ).some((e) => /inconsistent battle-entry/.test(e)),
    ).toBe(true);
    expect(
      validateBattleEntries(
        [
          {
            runLabel: 'r69-be-hud-after-entrance',
            motion: 'normal',
            battleEntries: [{ ...cleanBe, hudVisibleMs: 350, entranceDurationMs: 285 }],
          },
        ],
        'normal',
      ).some((e) => /hudVisibleMs/.test(e) && /entranceDurationMs/.test(e)),
    ).toBe(true);

    // 3. [R69-4][P2] captureBaseCampCodexVisualShot MUST wait until BOTH .nc-codex-card AND
    //    painted .nc-emblem-tag .nc-canvas-icon (>= cards * 2) finish draining deferred portraits!
    //    ([R71-5] Wrapped in vi.useFakeTimers() so 200ms timeout never depends on wall-clock jitter.)
    vi.useFakeTimers();
    try {
      const makeCodexHydrationPage = (
        timeline: ReadonlyArray<{ readonly cards: number; readonly paintedEmblems: number }>,
      ) => {
        let open = false;
        let frameIdx = 0;
        let capturedAt: { readonly cards: number; readonly paintedEmblems: number } | null = null;
        const curState = () => timeline[Math.min(frameIdx, timeline.length - 1)]!;
        const fakeDoc = {
          activeElement: null,
          querySelector: (sel: string) => {
            if (sel !== '.nc-codex-modal') return null;
            if (!open) return { hidden: true, closest: () => null };
            const st = curState();
            return {
              hidden: false,
              closest: () => null,
              querySelectorAll: (q: string) => {
                if (q === '.nc-codex-card') return { length: st.cards };
                if (q.includes('.nc-emblem-tag') && q.includes('.nc-canvas-icon')) {
                  return { length: st.paintedEmblems };
                }
                return { length: 0 };
              },
            };
          },
        };
        const page = {
          pressKey: async (key: string) => {
            if (key === 'KeyC') open = true;
            if (key === 'Escape') open = false;
          },
          waitAnimationFrame: async () => {
            if (open && frameIdx < timeline.length - 1) {
              frameIdx += 1;
            }
          },
          evaluate: async <T>(expr: string): Promise<T> => {
            if (expr.includes('readUiLayoutOverflows')) return [] as unknown as T;
            const fn = new Function('document', `return (${expr});`) as (d: typeof fakeDoc) => T;
            return fn(fakeDoc);
          },
        } as unknown as CdpPage;
        const captureShot = async () => {
          capturedAt = curState();
        };
        return { page, captureShot, getCapturedAt: () => capturedAt };
      };
      // Simulate live codexModal.ts flushNextPortraitBatch(): cards flat at 51 across 4 rAFs while
      // deferred portraits drain (10 -> 30 -> 50 -> 70 -> 102), then cards grow 60 -> 84 (168 emblems).
      const deferredDrainMock = makeCodexHydrationPage([
        { cards: 51, paintedEmblems: 10 },
        { cards: 51, paintedEmblems: 30 },
        { cards: 51, paintedEmblems: 50 },
        { cards: 51, paintedEmblems: 70 },
        { cards: 51, paintedEmblems: 102 },
        { cards: 60, paintedEmblems: 120 },
        { cards: 72, paintedEmblems: 144 },
        { cards: 84, paintedEmblems: 168 },
        { cards: 84, paintedEmblems: 168 },
        { cards: 84, paintedEmblems: 168 },
      ]);
      const deferredDrainRes = await captureBaseCampCodexVisualShot(
        deferredDrainMock.page,
        'r69-deferred-drain',
        deferredDrainMock.captureShot,
        { timeoutMs: 200, maxHydrateFrames: 24 },
      );
      expect(deferredDrainRes.errors).toEqual([]);
      expect(deferredDrainRes.captured).toBe(true);
      expect(deferredDrainMock.getCapturedAt()).toEqual({ cards: 84, paintedEmblems: 168 });

      // Stalled unpainted emblems (cards=51, paintedEmblems=60 < 102 forever) MUST fail closed!
      const stuckUnpaintedMock = makeCodexHydrationPage([
        { cards: 51, paintedEmblems: 60 },
        { cards: 51, paintedEmblems: 60 },
        { cards: 51, paintedEmblems: 60 },
        { cards: 51, paintedEmblems: 60 },
        { cards: 51, paintedEmblems: 60 },
      ]);
      const stuckUnpaintedRes = await captureBaseCampCodexVisualShot(
        stuckUnpaintedMock.page,
        'r69-unpainted-stall',
        stuckUnpaintedMock.captureShot,
        { timeoutMs: 200, maxHydrateFrames: 4 },
      );
      expect(stuckUnpaintedRes.captured).toBe(false);
      expect(stuckUnpaintedMock.getCapturedAt()).toBeNull();
      expect(stuckUnpaintedRes.errors.some((e) => /paintedEmblems|unpainted|stabilize/i.test(e))).toBe(true);
    } finally {
      vi.useRealTimers();
    }

    // 4. [R69-3][P1] Strict Base Camp vs Settlement warning partitioning & Base Camp passed=false propagation
    const settlementWarnMap = new Map<string, MutableUiLayoutWarning>();
    const bcWarnMapR69 = new Map<string, MutableUiLayoutWarning>();
    const bcErrorsR69: string[] = [];
    const failureReasonsR69: string[] = [];
    const sharedInfoSample: UiLayoutOverflowSample = {
      kind: 'synergy_pill_clipped',
      selector: '.nc-synergy-strip',
      axis: 'x',
      scrollPx: 420,
      clientPx: 380,
      sampleText: 'test pill',
    };
    const bcHardSample: UiLayoutOverflowSample = {
      kind: 'codex_grid_overflow_cue_missing',
      selector: '.nc-codex-grid-wrap .nc-codex-grid-scroll-cue',
      axis: 'y',
      scrollPx: 900,
      clientPx: 400,
      sampleText: 'class=false',
    };
    const settlementHardSample: UiLayoutOverflowSample = {
      kind: 'modal_card_overflow',
      selector: '.nc-settlement-card',
      axis: 'x',
      scrollPx: 820,
      clientPx: 760,
      sampleText: 'settlement overflow',
    };
    const routingTarget = {
      settlementWarningMap: settlementWarnMap,
      baseCampWarningMap: bcWarnMapR69,
      baseCampErrors: bcErrorsR69,
      failureReasons: failureReasonsR69,
    };
    // Same (kind, selector, axis) occurring in BOTH basecamp-initial AND run2-settlement MUST stay
    // isolated (neither dropped nor double-counted!), and Base Camp hard violations MUST enter bcErrors!
    routeCampaignPhaseLayoutSamples(routingTarget, 'r69-3', 'basecamp-initial', [
      sharedInfoSample,
      bcHardSample,
    ]);
    routeCampaignPhaseLayoutSamples(routingTarget, 'r69-3', 'run2-settlement', [
      sharedInfoSample,
      settlementHardSample,
    ]);
    expect(Array.from(bcWarnMapR69.values()).map((w) => [w.kind, w.count, w.firstCheckpoint])).toEqual([
      ['synergy_pill_clipped', 1, 'basecamp-initial'],
      ['codex_grid_overflow_cue_missing', 1, 'basecamp-initial'],
    ]);
    expect(Array.from(settlementWarnMap.values()).map((w) => [w.kind, w.count, w.firstCheckpoint])).toEqual([
      ['synergy_pill_clipped', 1, 'run2-settlement'],
      ['modal_card_overflow', 1, 'run2-settlement'],
    ]);
    expect(bcErrorsR69).toHaveLength(1);
    expect(bcErrorsR69[0]).toContain('basecamp-initial');
    expect(bcErrorsR69[0]).toContain('codex_grid_overflow_cue_missing');
    expect(failureReasonsR69).toHaveLength(1);
    expect(failureReasonsR69[0]).toContain('run2-settlement');
    expect(failureReasonsR69[0]).toContain('modal_card_overflow');
    // printCampaignHumanReport MUST print BOTH Base Camp uiLayoutWarnings AND run2-settlement
    // interPhaseUiLayoutWarnings without dropping run2-settlement or double-counting Base Camp!
    const loggedLines: string[] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      loggedLines.push(args.map((a) => String(a)).join(' '));
    });
    try {
      const syntheticCampaignReport: CampaignReport = {
        ok: false,
        environment: {
          gitSha: 'testsha',
          chromeVersion: 'Chrome/159.0',
          viewport: '1280x720',
          devicePixelRatio: 1,
          gpuDisabled: true,
          rendererMode: 'software-60hz',
          measuredHz: 60,
        },
        label: 'r69-3-print',
        bootUrl: 'http://127.0.0.1:16788/',
        floors: 5,
        motion: 'normal',
        wallDurationMs: 1000,
        run1: null,
        run1Settlement: null,
        baseCamp: {
          passed: bcErrorsR69.length === 0,
          enteredViaKeyB: true,
          initialSealedHarvestCount: 0,
          initialRevealedHarvestCount: 0,
          harvestSummaryInitial: '',
          harvestSummaryAfterF5: '',
          harvestSummaryPreservedAcrossF5: true,
          unlockPillCount: 0,
          hasEmojiLockInitial: false,
          hasEmojiLockAfterF5: false,
          lockedChipTested: false,
          lockedChipSelector: null,
          lockedChipDetailText: null,
          lockedChipPassed: true,
          squadBefore: ['a'],
          squadCustomized: ['b'],
          squadAfterF5: ['b'],
          squadAction: 'test',
          relicBefore: null,
          relicCustomized: null,
          relicAfterF5: null,
          relicAction: 'none',
          metaPersistedBeforeF5: true,
          f5ReopenedBaseCamp: true,
          f5RunSlotRemainedNull: true,
          f5PreservedLoadout: true,
          uiLayoutWarnings: Array.from(bcWarnMapR69.values()),
          errors: bcErrorsR69,
        },
        run2Embark: null,
        run2MidRunReload: null,
        run2: null,
        run2Settlement: null,
        totalBrowserErrors: 0,
        totalBrowserWarnings: 0,
        totalDesyncErrors: 0,
        extraErrors: [],
        interPhaseUiLayoutWarnings: Array.from(settlementWarnMap.values()),
        screenshots: [],
        failureReasons: [...bcErrorsR69, ...failureReasonsR69],
      };
      printCampaignHumanReport(syntheticCampaignReport);
    } finally {
      logSpy.mockRestore();
    }
    const joinedReport = loggedLines.join('\n');
    expect(joinedReport).toContain('  FAIL | enteredViaKeyB=true');
    expect(joinedReport).toContain('uiLayoutWarnings: synergy_pill_clipped(x:420>380px x1 @basecamp-initial)');
    expect(joinedReport).toContain('interPhaseUiLayoutWarnings: synergy_pill_clipped(x:420>380px x1 @run2-settlement)');

    // 5. docs/PLAYTEST.md synced through Batch 12U (7bf970e9) & Batch 12V (4448e8cc, 848 test files, R119-R121b & Visual QA R120)
    const r62PlaytestMd = fs.readFileSync(path.resolve(REPO_ROOT, 'docs/PLAYTEST.md'), 'utf8');
    expect(r62PlaytestMd).toContain('7bf970e9');
    expect(r62PlaytestMd).toContain('4448e8cc');
    expect(r62PlaytestMd).toContain('098eff38');
    const r62TestFileCount = Number.parseInt(
      /全仓单测文件扩展至\s*\*\*`(\d+)`\*\*/.exec(r62PlaytestMd)?.[1] ?? '0',
      10,
    );
    expect(r62TestFileCount).toBeGreaterThanOrEqual(848);
    expect(r62PlaytestMd).toContain('#51');
    expect(r62PlaytestMd).toContain('Visual QA Inspector R120');
    expect(r62PlaytestMd).toContain('r121b-clean');
    const diskShotsR62 = fs
      .readdirSync(path.resolve(REPO_ROOT, 'tools/playtest/screens'))
      .filter((f) => f.toLowerCase().endsWith('.png'));
    expect(auditPlaytestDocSyntax(r62PlaytestMd, diskShotsR62, { repoRoot: REPO_ROOT })).toEqual([]);
  });

  it('Case #52 (R63): promote condition_pill_overflow ([R156-Play-1]) & codex_sections_overflow ([R154-Play-1]) to HARD UI layout gates after Batch 12W R69-B9G 0-overflow signoff & sync PLAYTEST.md through Batch 12W (05b262b7, R122-clean/R122-vis/Visual QA R122)', async () => {
    // 1. Both closed UI overflow probes MUST now be HARD violations, while informational kinds remain false
    expect(isHardUiLayoutViolationKind('condition_pill_overflow')).toBe(true);
    expect(isHardUiLayoutViolationKind('codex_sections_overflow')).toBe(true);
    expect(isHardUiLayoutViolationKind('synergy_pill_clipped')).toBe(false);
    expect(isHardUiLayoutViolationKind('coach_relic_flush_contact')).toBe(false);

    // 2. collectHardUiLayoutFailures MUST reject both in-run condition_pill_overflow and codex_sections_overflow
    const hardFailures = collectHardUiLayoutFailures('r63-hard-check', [
      {
        kind: 'condition_pill_overflow',
        selector: '.nc-condition-pill',
        axis: 'x',
        maxScrollPx: 469,
        minClientPx: 385,
        count: 1,
        firstCheckpoint: 'battle-enter#20',
        sampleText: '✕ 未满足：需以五行克制命中 1 次',
      },
      {
        kind: 'codex_sections_overflow',
        selector: '.nc-codex-sections',
        axis: 'x',
        maxScrollPx: 812,
        minClientPx: 808,
        count: 2,
        firstCheckpoint: 'basecamp-codex',
        sampleText: '1F 夜兽图鉴',
      },
      {
        kind: 'synergy_pill_clipped',
        selector: '.nc-synergy-strip',
        axis: 'x',
        maxScrollPx: 620,
        minClientPx: 540,
        count: 1,
        firstCheckpoint: 'battle-enter#15',
        sampleText: '❖ 破盾',
      },
    ]);
    expect(hardFailures).toHaveLength(2);
    expect(hardFailures.some((e) => e.includes('condition_pill_overflow'))).toBe(true);
    expect(hardFailures.some((e) => e.includes('codex_sections_overflow'))).toBe(true);

    // 3. routeCampaignPhaseLayoutSamples + runInterPhaseLayoutCheck MUST fail Base Camp on codex_sections_overflow
    const bcWarnMap = new Map<string, MutableUiLayoutWarning>();
    const settlementWarnMap = new Map<string, MutableUiLayoutWarning>();
    const bcErrors: string[] = [];
    const failureReasons: string[] = [];
    const codexOverflowSample: UiLayoutOverflowSample = {
      kind: 'codex_sections_overflow',
      selector: '.nc-codex-sections',
      axis: 'x',
      scrollPx: 812,
      clientPx: 808,
      sampleText: '1F 夜兽图鉴',
    };
    const routed = routeCampaignPhaseLayoutSamples(
      {
        settlementWarningMap: settlementWarnMap,
        baseCampWarningMap: bcWarnMap,
        baseCampErrors: bcErrors,
        failureReasons,
      },
      'r63-bc',
      'basecamp-codex-hydrated',
      [codexOverflowSample],
    );
    expect(routed).toHaveLength(1);
    expect(bcErrors).toHaveLength(1);
    expect(bcErrors[0]).toContain('codex_sections_overflow');
    expect(failureReasons).toEqual([]);
    expect(settlementWarnMap.size).toBe(0);
    expect(bcWarnMap.size).toBe(1);

    const mockCodexPage = {
      evaluate: async <T,>() => [codexOverflowSample] as unknown as T,
    } as unknown as CdpPage;
    const interPhaseErrs = await runInterPhaseLayoutCheck(
      mockCodexPage,
      'r63-interphase',
      'basecamp-codex',
      true,
    );
    expect(interPhaseErrs).toHaveLength(1);
    expect(interPhaseErrs[0]).toContain('codex_sections_overflow');

    // 4. [R70-1][P1] auditPlaytestDocSyntax Rule 6 MUST catch untagged rNNN-vis/RNNN-vis + LongTask perf clauses
    expect(
      auditPlaytestDocSyntax(
        '| `[QA-Perf-Test]` | P2 | `@mon-core` | Batch 12W `R122-clean`/`R122-vis` 录得 `52–61ms` LongTask | cmd |\n',
        [],
      ).some((e) => /SHOTS=ON \/ NON-COMPARABLE WITH CLEAN PERF/.test(e)),
      'untagged R122-vis + LongTask clause MUST fail Rule 6',
    ).toBe(true);
    expect(
      auditPlaytestDocSyntax(
        '- [SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF] `r122-vis` 录得 `61ms` LongTask\n',
        [],
      ),
    ).toEqual([]);

    // 5. docs/PLAYTEST.md synced through Batch 12W (05b262b7, 852 test files, R122-clean/R122-vis/Visual QA R122, §5 separated calibers)
    const r63PlaytestMd = fs.readFileSync(path.resolve(REPO_ROOT, 'docs/PLAYTEST.md'), 'utf8');
    expect(r63PlaytestMd).toContain('05b262b7');
    expect(r63PlaytestMd).toContain('3bdb50a7');
    expect(r63PlaytestMd).toContain('a7e4dc0f');
    expect(r63PlaytestMd).toContain('95fe051a');
    const r63TestFileCount = Number.parseInt(
      /全仓单测文件扩展至\s*\*\*`(\d+)`\*\*/.exec(r63PlaytestMd)?.[1] ?? '0',
      10,
    );
    expect(r63TestFileCount).toBeGreaterThanOrEqual(852);
    expect(r63PlaytestMd).toContain('#52');
    expect(r63PlaytestMd).toContain('Visual QA Inspector R122');
    expect(r63PlaytestMd).toContain('r122-clean');
    expect(r63PlaytestMd).toContain('r122-vis');
    expect(r63PlaytestMd).toContain('[QA-Perf-F5WardenBrazierP2-54ms]');
    expect(r63PlaytestMd).toContain('[QA-Vis-BaseCampRelicDescBottomSliver]');
    const diskShotsR63 = fs
      .readdirSync(path.resolve(REPO_ROOT, 'tools/playtest/screens'))
      .filter((f) => f.toLowerCase().endsWith('.png'));
    expect(auditPlaytestDocSyntax(r63PlaytestMd, diskShotsR63, { repoRoot: REPO_ROOT })).toEqual([]);
  });

  it('Case #53 (R64): Red-Team Retro-Audit R71 all 5 closures ([R71-1..5]) — Rule 6 comma vis_run/preceding-metric/full-metric-token guard, .nc-codex-grid-pane & flat .nc-codex-grid overflow probe, forged Hz/converse dropped/full reloadSegments rollup/expectedInputUnlockMs<=expectedTotalMs, initial modal-null fail-closed & settlement layout propagation + Batch 12X PLAYTEST.md sync', async () => {
    // 1. [R71-1][P1] All 7 verified Rule 6 bypass repros MUST fail closed!
    const r71Rule6Bypasses = [
      '- [SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF] shots=ON，r122-vis max=66.7ms / 2 LT\n',
      '- [SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF] 截屏采拍，R122-vis 61ms LongTask\n',
      '- [SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF] --screenshots=../.tmp/a, r122-vis EXIT=1\n',
      '- max=33.4ms [SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF] 截屏采拍，复跑 shots=ON max=66.7ms / 2 LT\n',
      '- `r122-vis` Run 1 `maxFrameMs=66.7ms`, `basecamp-codex 36.0/37.7ms`\n',
      '- `shots=ON` `medianMs=41.7ms` `p95Ms=66.7ms` `p99Ms=83.4ms` `>33=12` `54ms` 慢帧\n',
      '- `r122-vis` `bCold=16.8ms` `preMax=16.8ms` `postMax=50.1ms`\n',
    ];
    for (const bypassLine of r71Rule6Bypasses) {
      expect(
        auditPlaytestDocSyntax(bypassLine, []).some((e) =>
          /SHOTS=ON \/ NON-COMPARABLE WITH CLEAN PERF/.test(e),
        ),
        `Rule 6 bypass MUST fail: ${bypassLine.trim()}`,
      ).toBe(true);
    }
    // [R160-8][P2] CommonMark §4.5: 4-space indented ``` MUST NOT open a fence outside fences (no false negative)
    // and MUST NOT close an open fence inside fences (no false positive)!
    expect(
      auditPlaytestDocSyntax(
        '    ```\n- `shots=ON` `max=66.7ms / 2 LT`\n',
        [],
      ).some((e) => /line 2:/.test(e) && /SHOTS=ON \/ NON-COMPARABLE WITH CLEAN PERF/.test(e)),
      '4-space indented ``` outside fence MUST NOT suppress Rule 6 on line 2',
    ).toBe(true);
    expect(
      auditPlaytestDocSyntax(
        '```bash\n    ```\n- `shots=ON` `max=66.7ms / 2 LT`\n```\n',
        [],
      ),
      '4-space indented ``` inside fence MUST NOT prematurely close fence',
    ).toEqual([]);

    // 2. [R71-2][P1] Real PASSIVE_PROBE_SCRIPT MUST detect horizontal overflow on BOTH
    //    .nc-codex-grid-pane (trapped overflow when .nc-codex-sections expands) AND flat .nc-codex-grid!
    const runCodexContainerProbe = (boxes: Readonly<Record<string, { sw: number; cw: number }>>) => {
      const makeEl = (sw: number, cw: number, text: string) => ({
        hidden: false,
        closest: () => null,
        getBoundingClientRect: () => ({ width: cw, height: 400, top: 0, bottom: 400, left: 0, right: cw }),
        scrollWidth: sw,
        clientWidth: cw,
        scrollHeight: 400,
        clientHeight: 400,
        textContent: text,
        classList: { contains: () => false },
        querySelector: () => null,
        querySelectorAll: () => [],
      });
      const mockDoc = {
        documentElement: { getAttribute: () => null },
        querySelector: (sel: string) => {
          const hit = boxes[sel];
          return hit ? makeEl(hit.sw, hit.cw, sel) : null;
        },
        querySelectorAll: () => [],
      };
      const mockWin: Record<string, unknown> = {
        matchMedia: () => ({ matches: false }),
        requestAnimationFrame: () => 1,
        cancelAnimationFrame: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        getComputedStyle: () => ({
          display: 'block',
          visibility: 'visible',
          opacity: '1',
          overflowX: 'auto',
          overflowY: 'auto',
        }),
        performance: { now: () => 1000 },
        console: { error: () => {}, warn: () => {} },
        document: mockDoc,
      };
      new Function('window', 'document', 'performance', 'console', PASSIVE_PROBE_SCRIPT)(
        mockWin,
        mockDoc,
        mockWin.performance,
        mockWin.console,
      );
      const probe = mockWin.__ncPlaytestProbe as {
        readUiLayoutOverflows: () => readonly UiLayoutOverflowSample[];
      };
      return probe.readUiLayoutOverflows();
    };
    // (2a) Sectioned mode where .nc-codex-sections expands to 860/860 inside 800px .nc-codex-grid-pane
    const paneOverflow = runCodexContainerProbe({
      '.nc-codex-modal .nc-codex-grid-pane': { sw: 860, cw: 800 },
      '.nc-codex-modal .nc-codex-sections': { sw: 860, cw: 860 },
    });
    expect(
      paneOverflow.some(
        (s) => s.kind === 'codex_sections_overflow' && s.selector === '.nc-codex-grid-pane' && s.scrollPx === 860,
      ),
    ).toBe(true);
    // (2b) Flat .nc-codex-grid mode (filtered/all-bound) where .nc-codex-sections is null
    const flatGridOverflow = runCodexContainerProbe({
      '.nc-codex-modal .nc-codex-grid-pane': { sw: 800, cw: 800 },
      '.nc-codex-modal .nc-codex-grid': { sw: 860, cw: 800 },
    });
    expect(
      flatGridOverflow.some(
        (s) => s.kind === 'codex_sections_overflow' && s.selector === '.nc-codex-grid' && s.scrollPx === 860,
      ),
    ).toBe(true);
    // (2c) Clean 0px overflow emits []
    expect(
      runCodexContainerProbe({
        '.nc-codex-modal .nc-codex-grid-pane': { sw: 800, cw: 800 },
        '.nc-codex-modal .nc-codex-sections': { sw: 800, cw: 800 },
      }),
    ).toEqual([]);

    // 3. [R71-3][P1] All 4 perf validator loopholes MUST fail closed!
    const baseFp: FramePacingSummary = {
      totalFrames: 120,
      medianMs: 16.7,
      effectiveHz: 60,
      maxFrameMs: 33.4,
      p95Ms: 16.8,
      p99Ms: 16.8,
      over20ms: 1,
      over33ms: 1,
      over50ms: 0,
      droppedFramesVsMedian: 1,
      maxExcessOverMedianMs: 16.7,
      bootFrames: 10,
      bootMaxFrameMs: 83.4,
    };
    const baseLt: LongTaskSummary = {
      supported: true,
      bootCount: 2,
      bootMaxMs: 65,
      gameplayCount: 0,
      gameplayMaxMs: 0,
      gameplayTotalMs: 0,
      totalCount: 2,
      maxDurationMs: 65,
    };
    const baseBe = {
      battleIndex: 1,
      speciesId: 'echo_eave',
      isBoss: false,
      floor: 1,
      motion: 'normal' as const,
      expectedTotalMs: 280,
      expectedInputUnlockMs: 280,
      entranceDurationMs: 285,
      hudVisibleMs: 50,
      frameCount: 16,
      medianMs: 16.7,
      effectiveHz: 60,
      p95FrameMs: 16.8,
      maxFrameMs: 16.8,
      framesOver20ms: 0,
      framesOver33ms: 0,
      framesOver50ms: 0,
      droppedFramesVsMedian: 0,
      maxExcessOverMedianMs: 0.1,
      longTasksCount: 0,
      longTasksMaxMs: 0,
    };
    // (3a) Forged effectiveHz contradicting medianMs (framePacing, reloadSegments, battleEntries)
    expect(
      validateRunPerfBudget({
        runLabel: 'r71-forged-hz-240',
        framePacing: { ...baseFp, effectiveHz: 240 },
        longTasks: baseLt,
      }).some((e) => /effectiveHz.*medianMs|inconsistent/i.test(e)),
    ).toBe(true);
    expect(
      validateRunPerfBudget(
        {
          runLabel: 'r71-forged-hz-gpu',
          framePacing: {
            ...baseFp,
            medianMs: 41.7,
            effectiveHz: 60,
            p95Ms: 41.8,
            p99Ms: 41.8,
            maxFrameMs: 41.8,
            over20ms: 120,
            over33ms: 120,
            over50ms: 0,
            droppedFramesVsMedian: 0,
            maxExcessOverMedianMs: 0.1,
          },
          longTasks: baseLt,
        },
        undefined,
        { requireCanonical60Hz: false },
      ).some((e) => /effectiveHz.*medianMs|inconsistent/i.test(e)),
    ).toBe(true);
    expect(
      validateBattleEntries(
        [
          {
            runLabel: 'r71-be-forged-seghz',
            motion: 'normal',
            battleEntries: [{ ...baseBe, segmentMedianMs: 16.7, segmentEffectiveHz: 999 }],
          },
        ],
        'normal',
      ).some((e) => /segmentEffectiveHz|effectiveHz|inconsistent/i.test(e)),
    ).toBe(true);
    // (3b) Converse droppedFramesVsMedian > 0 when maxFrameMs < medianMs * 1.5 - 0.05
    expect(
      validateRunPerfBudget({
        runLabel: 'r71-fp-dropped-converse',
        framePacing: {
          ...baseFp,
          maxFrameMs: 16.8,
          over20ms: 0,
          over33ms: 0,
          droppedFramesVsMedian: 50,
          maxExcessOverMedianMs: 0.1,
        },
        longTasks: baseLt,
      }).some((e) => /inconsistent framePacing/.test(e)),
    ).toBe(true);
    expect(
      validateBattleEntries(
        [
          {
            runLabel: 'r71-be-dropped-converse',
            motion: 'normal',
            battleEntries: [{ ...baseBe, droppedFramesVsMedian: 15 }],
          },
        ],
        'normal',
      ).some((e) => /inconsistent battle-entry/.test(e)),
    ).toBe(true);
    // (3c) reloadSegments bootLongTasks, bootMaxFrameMs & quantile envelope rollup mismatches
    const r71Pre = {
      frames: 40,
      medianMs: 16.7,
      effectiveHz: 60,
      p95Ms: 33.3,
      p99Ms: 33.4,
      maxFrameMs: 33.4,
      over50ms: 0,
      droppedFramesVsMedian: 1,
      longTasksSupported: true,
      gameplayLongTasks: 0,
      bootMaxFrameMs: 120,
      bootLongTasks: 4,
    };
    const r71Post = {
      frames: 80,
      medianMs: 16.7,
      effectiveHz: 60,
      p95Ms: 33.3,
      p99Ms: 33.4,
      maxFrameMs: 33.4,
      over50ms: 0,
      droppedFramesVsMedian: 1,
      longTasksSupported: true,
      gameplayLongTasks: 0,
      bootMaxFrameMs: 90,
      bootLongTasks: 3,
    };
    expect(
      validateRunPerfBudget(
        { runLabel: 'r71-reload-rollup', framePacing: baseFp, longTasks: baseLt },
        { preReload: r71Pre, postReload: r71Post },
      ).some((e) => /inconsistent reloadSegments rollup/.test(e)),
    ).toBe(true);
    // (3d) expectedTotalMs=NaN even when expectedInputUnlockMs set, and expectedInputUnlockMs > expectedTotalMs
    expect(
      validateBattleEntries(
        [
          {
            runLabel: 'r71-be-nan-total',
            motion: 'normal',
            battleEntries: [{ ...baseBe, expectedTotalMs: Number.NaN, expectedInputUnlockMs: 280 }],
          },
        ],
        'normal',
      ).some((e) => /expectedTotalMs|invalid entranceDurationMs/i.test(e)),
    ).toBe(true);
    expect(
      validateBattleEntries(
        [
          {
            runLabel: 'r71-be-inflated-unlock',
            motion: 'normal',
            battleEntries: [
              { ...baseBe, expectedTotalMs: 280, expectedInputUnlockMs: 50000, entranceDurationMs: 50000 },
            ],
          },
        ],
        'normal',
      ).some((e) => /expectedInputUnlockMs|expectedTotalMs/i.test(e)),
    ).toBe(true);

    // 4. [R71-4][P2] captureBaseCampCodexVisualShot MUST fail closed on initial modal===null vanish
    //    (never fall into stub fallback!) & settlement layout failures MUST flip passed=false
    vi.useFakeTimers();
    try {
      let queryCalls = 0;
      let shotCalledOnNull = false;
      const vanishingModalDoc = {
        activeElement: null,
        querySelector: (sel: string) => {
          if (sel !== '.nc-codex-modal') return null;
          queryCalls += 1;
          // 1st query (waitForCodexVisibility) sees open modal; 2nd query (readCodexHydrationState) sees null!
          if (queryCalls === 1) return { hidden: false, closest: () => null };
          return null;
        },
      };
      const vanishingPage = {
        pressKey: async () => {},
        waitAnimationFrame: async () => {},
        evaluate: async <T>(expr: string): Promise<T> => {
          if (expr.includes('readUiLayoutOverflows')) return [] as unknown as T;
          const fn = new Function('document', `return (${expr});`) as (d: typeof vanishingModalDoc) => T;
          return fn(vanishingModalDoc);
        },
      } as unknown as CdpPage;
      const vanishRes = await captureBaseCampCodexVisualShot(
        vanishingPage,
        'r71-initial-vanish',
        async () => {
          shotCalledOnNull = true;
        },
        { timeoutMs: 200 },
      );
      expect(vanishRes.captured).toBe(false);
      expect(shotCalledOnNull).toBe(false);
      expect(vanishRes.errors.some((e) => /vanished|missing/i.test(e))).toBe(true);
    } finally {
      vi.useRealTimers();
    }
    // Settlement hard layout propagation via applySettlementLayoutFailures
    const passingSettlement = {
      passed: true,
      settlementOpen: true,
      settlementOutcome: 'victory' as const,
      settlementTitle: '凯旋归夜',
      unrevealedCardCount: 0,
      revealedCardCount: 4,
      unlockBannerVisible: true,
      unlockBannerDing: true,
      lastRunUnlockIds: ['u1'],
      runSlotCleared: true,
      metaStatus: 'ok',
      runsAttempted: 1,
      runsCompleted: 1,
      codexPactedCount: 10,
      lastRunSummaryPresent: true,
      errors: [],
    };
    expect(applySettlementLayoutFailures(passingSettlement, [])).toBe(passingSettlement);
    const failedSettlement = applySettlementLayoutFailures(passingSettlement, [
      'r71/run1-settlement: hard UI layout violation [modal_card_overflow] .nc-settlement-card (x: 820px > 760px)',
    ]);
    expect(failedSettlement.passed).toBe(false);
    expect(failedSettlement.errors).toHaveLength(1);
    expect(failedSettlement.errors[0]).toContain('modal_card_overflow');

    // 5. docs/PLAYTEST.md synced through Batch 12X (57ba7ca0, 854 test files, R123-clean & R123-M2)
    const r64PlaytestMd = fs.readFileSync(path.resolve(REPO_ROOT, 'docs/PLAYTEST.md'), 'utf8');
    expect(r64PlaytestMd).toContain('57ba7ca0');
    expect(r64PlaytestMd).toContain('6159d624');
    const r64TestFileCount = Number.parseInt(
      /全仓单测文件扩展至\s*\*\*`(\d+)`\*\*/.exec(r64PlaytestMd)?.[1] ?? '0',
      10,
    );
    expect(r64TestFileCount).toBeGreaterThanOrEqual(854);
    expect(r64PlaytestMd).toContain('#53');
    expect(r64PlaytestMd).toContain('r123-clean');
    expect(r64PlaytestMd).toContain('r123-m2');
    const diskShotsR64 = fs
      .readdirSync(path.resolve(REPO_ROOT, 'tools/playtest/screens'))
      .filter((f) => f.toLowerCase().endsWith('.png'));
    expect(auditPlaytestDocSyntax(r64PlaytestMd, diskShotsR64, { repoRoot: REPO_ROOT })).toEqual([]);
  });

  it('Case #54 (R65): zero-reflow battle-outro/non-battle/single-foe [Tab] hard guards ([R155-Play-4]/[R158-Play-2]/[R163-6]/[R163-R2-2]), [R161-Play-2] hidden [H] battle-log-drawer stale-count INFO probe & 07-shrine 720p card/inline-pill HARD overflow guard', async () => {
    // 1. Classification contract: shrine_card_overflow is HARD, battle_log_drawer_stale_count is INFO
    expect(isHardUiLayoutViolationKind('shrine_card_overflow')).toBe(true);
    expect(isHardUiLayoutViolationKind('battle_log_drawer_stale_count')).toBe(false);
    const shrineHardFail = collectHardUiLayoutFailures('r65-hard', [
      {
        kind: 'shrine_card_overflow',
        selector: '.nc-shrine-num',
        axis: 'x',
        maxScrollPx: 476,
        minClientPx: 465,
        count: 1,
        firstCheckpoint: 'shrine#1',
        sampleText: '+200%',
      },
      {
        kind: 'battle_log_drawer_stale_count',
        selector: '.nc-battle-log-drawer .nc-battle-log-count',
        axis: 'y',
        maxScrollPx: 20,
        minClientPx: 0,
        count: 1,
        firstCheckpoint: 'battle-enter#2',
        sampleText: '最近 20/36 条 · [Esc] 关闭',
      },
    ]);
    expect(shrineHardFail).toHaveLength(1);
    expect(shrineHardFail[0]).toContain('shrine_card_overflow');

    // 2. Execute REAL PASSIVE_PROBE_SCRIPT for:
    //    (a) readDom(false) zero-reflow geometry spy + battle outro/action DOM fields
    //    (b) readUiLayoutOverflows() battle_log_drawer_stale_count (repro + zero-FP cases)
    //    (c) readUiLayoutOverflows() shrine_card_overflow (inline display:inline clientWidth===0 rect overflow + card overflow + clean)
    const runR65Probe = (opts: {
      hudClasses?: string[];
      hudBattleOutroAttr?: string | null;
      battleActionsHidden?: boolean;
      battleTargetBtnHidden?: boolean;
      battleHintHidden?: boolean;
      actionButtons?: Array<{ hidden: boolean; disabled: boolean }>;
      bindingBarHidden?: boolean;
      drawerHidden?: boolean;
      drawerCountText?: string;
      drawerBodyChildren?: number;
      drawerBodyText?: string;
      shrineVisible?: boolean;
      shrineModalRect?: { left: number; right: number; top: number; bottom: number };
      shrineCardsBox?: { sw: number; cw: number; sh: number; ch: number };
      shrineCardRect?: { left: number; right: number; top: number; bottom: number };
      shrineCardBox?: { sw: number; cw: number; sh: number; ch: number };
      shrineEffectRect?: { left: number; right: number; top: number; bottom: number };
      shrineEffectBox?: { sw: number; cw: number; sh: number; ch: number };
      shrineInlinePills?: Array<{
        cls: 'nc-shrine-num' | 'nc-shrine-effect-note';
        text: string;
        rects: Array<{ left: number; right: number; top: number; bottom: number }>;
      }>;
    }) => {
      let geometryReads = 0;
      const trackGeom = <T,>(v: T): T => {
        geometryReads += 1;
        return v;
      };
      const makeTrackedEl = (cfg: {
        hidden?: boolean;
        disabled?: boolean;
        classes?: string[];
        attrs?: Record<string, string | null>;
        text?: string;
        childrenCount?: number;
        rect?: { left: number; right: number; top: number; bottom: number };
        clientRects?: Array<{ left: number; right: number; top: number; bottom: number }>;
        box?: { sw: number; cw: number; sh: number; ch: number };
        querySelector?: (sel: string) => unknown;
        querySelectorAll?: (sel: string) => unknown[];
      }) => {
        const rect = cfg.rect ?? { left: 100, right: 400, top: 100, bottom: 300 };
        const box = cfg.box ?? {
          sw: Math.max(0, rect.right - rect.left),
          cw: Math.max(0, rect.right - rect.left),
          sh: Math.max(0, rect.bottom - rect.top),
          ch: Math.max(0, rect.bottom - rect.top),
        };
        const clsSet = new Set(cfg.classes ?? []);
        const obj: Record<string, unknown> = {
          hidden: cfg.hidden ?? false,
          disabled: cfg.disabled ?? false,
          textContent: cfg.text ?? '',
          children: { length: cfg.childrenCount ?? 0 },
          closest: () => null,
          classList: { contains: (c: string) => clsSet.has(c) },
          getAttribute: (k: string) => (cfg.attrs && k in cfg.attrs ? cfg.attrs[k] : null),
          querySelector: cfg.querySelector ?? (() => null),
          querySelectorAll: cfg.querySelectorAll ?? (() => []),
          getBoundingClientRect: () =>
            trackGeom({
              left: rect.left,
              right: rect.right,
              top: rect.top,
              bottom: rect.bottom,
              width: Math.max(0, rect.right - rect.left),
              height: Math.max(0, rect.bottom - rect.top),
            }),
          getClientRects: () =>
            trackGeom(
              (cfg.clientRects ?? [rect]).map((r) => ({
                left: r.left,
                right: r.right,
                top: r.top,
                bottom: r.bottom,
                width: Math.max(0, r.right - r.left),
                height: Math.max(0, r.bottom - r.top),
              })),
            ),
        };
        Object.defineProperties(obj, {
          scrollWidth: { get: () => trackGeom(box.sw) },
          clientWidth: { get: () => trackGeom(box.cw) },
          scrollHeight: { get: () => trackGeom(box.sh) },
          clientHeight: { get: () => trackGeom(box.ch) },
        });
        return obj;
      };

      const hudEl = makeTrackedEl({
        classes: opts.hudClasses ?? [],
        attrs: { 'data-battle-outro': opts.hudBattleOutroAttr ?? null },
      });
      const actionsEl = makeTrackedEl({ hidden: opts.battleActionsHidden ?? true });
      const targetBtnEl = makeTrackedEl({ hidden: opts.battleTargetBtnHidden ?? true });
      const hintBtnEl = makeTrackedEl({ hidden: opts.battleHintHidden ?? true });
      const actionBtnEls = (opts.actionButtons ?? []).map((b) =>
        makeTrackedEl({ hidden: b.hidden, disabled: b.disabled }),
      );
      const bindingBarEl = makeTrackedEl({ hidden: opts.bindingBarHidden ?? true });
      const drawerCountEl = makeTrackedEl({ text: opts.drawerCountText ?? '0/36 条 · [Esc] 关闭' });
      const drawerBodyEl = makeTrackedEl({
        childrenCount: opts.drawerBodyChildren ?? 0,
        text: opts.drawerBodyText ?? '',
      });
      const drawerEl = makeTrackedEl({
        hidden: opts.drawerHidden ?? true,
        querySelector: (sel: string) =>
          sel === '.nc-battle-log-count'
            ? drawerCountEl
            : sel === '.nc-battle-log-body'
              ? drawerBodyEl
              : null,
      });

      const inlinePillEls = (opts.shrineInlinePills ?? []).map((p) =>
        makeTrackedEl({
          classes: [p.cls],
          text: p.text,
          box: { sw: 0, cw: 0, sh: 0, ch: 0 }, // Blink display:inline returns 0 for clientWidth/scrollWidth!
          rect: p.rects[0] ?? { left: 150, right: 200, top: 350, bottom: 368 },
          clientRects: p.rects,
        }),
      );
      const shrineEffectTextEl = makeTrackedEl({
        rect: opts.shrineEffectRect ?? { left: 150, right: 455, top: 345, bottom: 425 },
        box: opts.shrineEffectBox ?? { sw: 305, cw: 305, sh: 80, ch: 80 },
      });
      const shrineEffectEl = makeTrackedEl({
        rect: opts.shrineEffectRect ?? { left: 150, right: 455, top: 345, bottom: 425 },
        box: opts.shrineEffectBox ?? { sw: 305, cw: 305, sh: 80, ch: 80 },
        querySelectorAll: (sel: string) => {
          if (sel.includes('.nc-shrine-effect-note') || sel.includes('.nc-shrine-num')) {
            return inlinePillEls;
          }
          if (sel.includes('.nc-shrine-effect-text')) {
            return [shrineEffectTextEl];
          }
          return [];
        },
      });
      const shrineCardEl = makeTrackedEl({
        rect: opts.shrineCardRect ?? { left: 139, right: 465, top: 218, bottom: 555 },
        box: opts.shrineCardBox ?? { sw: 326, cw: 326, sh: 337, ch: 337 },
        querySelectorAll: (sel: string) => {
          if (sel.includes('.nc-shrine-effect-text')) return [shrineEffectTextEl];
          if (sel.includes('.nc-shrine-effect')) return [shrineEffectEl];
          return [];
        },
      });
      const shrineCardsEl = makeTrackedEl({
        rect: { left: 139, right: 1140, top: 218, bottom: 555 },
        box: opts.shrineCardsBox ?? { sw: 1001, cw: 1001, sh: 337, ch: 337 },
      });
      const shrineModalEl = opts.shrineVisible
        ? makeTrackedEl({
            hidden: false,
            rect: opts.shrineModalRect ?? { left: 120, right: 1159, top: 108, bottom: 611 },
            box: { sw: 1039, cw: 1039, sh: 503, ch: 503 },
            querySelector: (sel: string) => (sel.includes('.nc-shrine-cards') ? shrineCardsEl : null),
            querySelectorAll: (sel: string) => (sel.includes('.nc-shrine-card') ? [shrineCardEl] : []),
          })
        : null;

      const mockDoc = {
        documentElement: { getAttribute: () => null },
        querySelector: (sel: string) => {
          if (sel === '.nc-hud') return hudEl;
          if (sel === '.nc-battle-actions') return actionsEl;
          if (sel === '.nc-battle-action-btn--target') return targetBtnEl;
          if (sel === '.nc-battle-hint-pill') return hintBtnEl;
          if (sel === '.nc-binding-bar') return bindingBarEl;
          if (sel === '.nc-battle-log-drawer') return drawerEl;
          if (sel === '.nc-battle-log-drawer .nc-battle-log-count') return drawerCountEl;
          if (sel === '.nc-battle-log-drawer .nc-battle-log-body') return drawerBodyEl;
          if (sel === '.nc-shrine-modal') return shrineModalEl;
          if (sel === '.nc-shrine-modal .nc-shrine-cards') return shrineModalEl ? shrineCardsEl : null;
          return null;
        },
        querySelectorAll: (sel: string) => {
          if (sel === '.nc-battle-actions .nc-battle-action-btn') return actionBtnEls;
          if (sel === '.nc-shrine-modal .nc-shrine-card') return shrineModalEl ? [shrineCardEl] : [];
          return [];
        },
      };
      const mockWin: Record<string, unknown> = {
        innerWidth: 1280,
        innerHeight: 720,
        matchMedia: () => ({ matches: false }),
        requestAnimationFrame: () => 1,
        cancelAnimationFrame: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        getComputedStyle: () => ({
          display: 'block',
          visibility: 'visible',
          opacity: '1',
          overflowX: 'visible',
          overflowY: 'visible',
        }),
        performance: { now: () => 1000 },
        console: { error: () => {}, warn: () => {} },
        document: mockDoc,
      };
      new Function('window', 'document', 'performance', 'console', PASSIVE_PROBE_SCRIPT)(
        mockWin,
        mockDoc,
        mockWin.performance,
        mockWin.console,
      );
      const probe = mockWin.__ncPlaytestProbe as {
        readDom: (includeLayoutCheck?: boolean) => DomSnapshot;
        readUiLayoutOverflows: () => UiLayoutOverflowSample[];
      };
      const dom = probe.readDom(false);
      const defaultGeomReads = geometryReads;
      const overflows = probe.readUiLayoutOverflows();
      return { dom, defaultGeomReads, overflows };
    };

    // 2a. Zero-reflow check on readDom(false) + battle-outro/actions field extraction
    const outroProbe = runR65Probe({
      hudClasses: ['nc-hud', 'nc-hud--battle-outro'],
      hudBattleOutroAttr: 'true',
      battleActionsHidden: false,
      battleTargetBtnHidden: false,
      battleHintHidden: false,
      actionButtons: [
        { hidden: false, disabled: false },
        { hidden: false, disabled: true },
        { hidden: true, disabled: false },
      ],
    });
    expect(outroProbe.defaultGeomReads).toBe(0);
    expect(outroProbe.dom.battleOutroActive).toBe(true);
    expect(outroProbe.dom.battleActionsVisible).toBe(true);
    expect(outroProbe.dom.battleTargetBtnVisible).toBe(true);
    expect(outroProbe.dom.battleActionHintVisible).toBe(true);
    expect(outroProbe.dom.battleVisibleEnabledActionBtnCount).toBe(1);

    // 2b. collectBattleOutroDomViolations: zero FP before outroActive, catches all 4 leaks during outroActive
    expect(
      collectBattleOutroDomViolations(
        { ...outroProbe.dom, battleOutroActive: false },
        'r65/pre-outro: ',
      ),
    ).toEqual([]);
    expect(
      collectBattleOutroDomViolations(
        {
          ...outroProbe.dom,
          battleOutroActive: true,
          battleActionsVisible: false,
          battleTargetBtnVisible: false,
          battleActionHintVisible: false,
          battleVisibleEnabledActionBtnCount: 0,
        },
        'r65/clean-outro: ',
      ),
    ).toEqual([]);
    const outroErrs = collectBattleOutroDomViolations(outroProbe.dom, 'r65/dirty-outro: ');
    expect(outroErrs.length).toBeGreaterThanOrEqual(4);
    expect(outroErrs.some((e) => e.includes('.nc-battle-actions'))).toBe(true);
    expect(outroErrs.some((e) => e.includes('.nc-battle-action-btn--target'))).toBe(true);
    expect(outroErrs.some((e) => e.includes('.nc-battle-hint-pill'))).toBe(true);
    expect(outroErrs.some((e) => e.includes('enabled'))).toBe(true);

    // 2c. verifyDomMatchesShadow: non-battle empty-shell guard + single-foe [Tab] guard ([R163-R2-2])
    const exploreShadow = createShadowRun(42, 5);
    const baseCleanDom: DomSnapshot = {
      ready: true,
      floorBadgeText: '第 1 / 5 层',
      floor: 1,
      maxFloors: 5,
      stepCount: exploreShadow.stats.stepsTaken,
      relicCount: exploreShadow.relics.length,
      relicIds: exploreShadow.relics.map((r) => r.id),
      codexPactedCount: exploreShadow.codex.pactedSpeciesCount,
      minimapHidden: false,
      playerX: exploreShadow.dungeon?.playerPos.x ?? 0,
      playerY: exploreShadow.dungeon?.playerPos.y ?? 0,
      motionBtnText: '动效',
      motionBtnTitle: '动效',
      motionAttr: null,
      osReducedMedia: false,
      bindingBarVisible: false,
      bindingTargetName: '',
      bindingChancePct: null,
      conditionPillState: 'hidden',
      battleChasePillVisible: false,
      baseCampOpen: false,
      shrineOpen: false,
      sanctuaryOpen: false,
      pactReplaceOpen: false,
      settlementOpen: false,
      settlementOutcome: null,
      battleOutroActive: false,
      battleActionsVisible: false,
      battleTargetBtnVisible: false,
      battleActionHintVisible: false,
      battleVisibleEnabledActionBtnCount: 0,
      partySlots: exploreShadow.party.members.map((m, idx) => ({
        index: idx,
        empty: false,
        active: idx === exploreShadow.party.activeIndex,
        name: CONTENT_PACK.species.find((s) => s.id === m.speciesId)?.name ?? m.speciesId,
        hpText: `${m.hp}/${m.maxHp}`,
        hp: m.hp,
        maxHp: m.maxHp,
      })),
    };
    expect(verifyDomMatchesShadow(baseCleanDom, exploreShadow)).toEqual([]);
    const exploreLeakErrs = verifyDomMatchesShadow(
      {
        ...baseCleanDom,
        battleActionsVisible: true,
        battleTargetBtnVisible: true,
        battleActionHintVisible: true,
        battleVisibleEnabledActionBtnCount: 2,
      },
      exploreShadow,
    );
    expect(exploreLeakErrs.some((e) => e.includes('.nc-battle-actions'))).toBe(true);
    expect(exploreLeakErrs.some((e) => e.includes('.nc-battle-action-btn--target'))).toBe(true);
    expect(exploreLeakErrs.some((e) => e.includes('.nc-battle-hint-pill'))).toBe(true);

    const victoryShadow: RunState = { ...exploreShadow, phase: 'victory' };
    const victoryLeakErrs = verifyDomMatchesShadow(
      {
        ...baseCleanDom,
        minimapHidden: true,
        settlementOpen: true,
        settlementOutcome: 'victory',
        battleActionsVisible: true,
      },
      victoryShadow,
    );
    expect(victoryLeakErrs.some((e) => e.includes('.nc-battle-actions'))).toBe(true);

    const singleFoeSpecies = CONTENT_PACK.species[0]!;
    const singleFoeBattleShadow: RunState = {
      ...exploreShadow,
      phase: 'battle',
      battle: {
        turn: 1,
        isBoss: false,
        allowEvade: true,
        enemies: [
          {
            uid: 'e1',
            speciesId: singleFoeSpecies.id,
            hp: 50,
            maxHp: 50,
            row: 'front',
            statuses: [],
            skills: [],
          },
        ],
      } as unknown as RunState['battle'],
    };
    const singleFoeTabErrs = verifyDomMatchesShadow(
      {
        ...baseCleanDom,
        minimapHidden: true,
        bindingBarVisible: true,
        bindingTargetName: singleFoeSpecies.name,
        bindingChancePct: 40,
        battleTargetBtnVisible: true,
      },
      singleFoeBattleShadow,
    );
    expect(singleFoeTabErrs.some((e) => e.includes('.nc-battle-action-btn--target'))).toBe(true);

    // 3. [R161-Play-2] Hidden [H] battle log drawer stale cross-battle count INFO probe
    const staleInBattleT1 = runR65Probe({
      bindingBarHidden: false,
      drawerHidden: true,
      drawerCountText: '最近 20/36 条 · [Esc] 关闭',
      drawerBodyChildren: 0,
      drawerBodyText: '',
    });
    expect(staleInBattleT1.overflows.some((o) => o.kind === 'battle_log_drawer_stale_count' && o.scrollPx === 20)).toBe(
      true,
    );
    const staleOutOfBattle = runR65Probe({
      bindingBarHidden: true,
      drawerHidden: true,
      drawerCountText: '最近 8/36 条 · [Esc] 关闭',
      drawerBodyChildren: 2,
      drawerBodyText: '回合 1',
    });
    expect(staleOutOfBattle.overflows.some((o) => o.kind === 'battle_log_drawer_stale_count' && o.scrollPx === 8)).toBe(
      true,
    );
    // Same-battle closed drawer with live body children MUST NOT false-positive!
    const validMidBattleClosed = runR65Probe({
      bindingBarHidden: false,
      drawerHidden: true,
      drawerCountText: '最近 6/36 条 · [Esc] 关闭',
      drawerBodyChildren: 2,
      drawerBodyText: '回合 1 攻击命中',
    });
    expect(validMidBattleClosed.overflows.filter((o) => o.kind === 'battle_log_drawer_stale_count')).toEqual([]);
    // Open drawer OR reset 0/36 drawer MUST NOT false-positive!
    const validResetDrawer = runR65Probe({
      bindingBarHidden: true,
      drawerHidden: true,
      drawerCountText: '0/36 条 · [Esc] 关闭',
      drawerBodyChildren: 0,
    });
    expect(validResetDrawer.overflows.filter((o) => o.kind === 'battle_log_drawer_stale_count')).toEqual([]);

    // 4. 07-shrine 720p HARD overflow guard (inline display:inline clientWidth===0 rect overflow + card overflow + clean)
    const shrineClean = runR65Probe({
      shrineVisible: true,
      shrineInlinePills: [
        { cls: 'nc-shrine-num', text: '+200%', rects: [{ left: 210, right: 258, top: 360, bottom: 378 }] },
        { cls: 'nc-shrine-effect-note', text: '（至多叠加 3 层）', rects: [{ left: 260, right: 440, top: 360, bottom: 378 }] },
      ],
    });
    expect(shrineClean.overflows.filter((o) => o.kind === 'shrine_card_overflow')).toEqual([]);

    const shrineInlineNumClip = runR65Probe({
      shrineVisible: true,
      shrineInlinePills: [
        {
          cls: 'nc-shrine-num',
          text: '+200%',
          rects: [{ left: 420, right: 472, top: 360, bottom: 378 }], // overflows effect right=455 by 17px!
        },
      ],
    });
    expect(
      shrineInlineNumClip.overflows.some(
        (o) => o.kind === 'shrine_card_overflow' && o.selector.includes('.nc-shrine-num'),
      ),
    ).toBe(true);

    const shrineNoteClip = runR65Probe({
      shrineVisible: true,
      shrineInlinePills: [
        {
          cls: 'nc-shrine-effect-note',
          text: '（长尾说明越界测试）',
          rects: [{ left: 160, right: 450, top: 410, bottom: 438 }], // overflows effect bottom=425 by 13px!
        },
      ],
    });
    expect(
      shrineNoteClip.overflows.some(
        (o) => o.kind === 'shrine_card_overflow' && o.selector.includes('.nc-shrine-effect-note'),
      ),
    ).toBe(true);

    const shrineCardsXOverflow = runR65Probe({
      shrineVisible: true,
      shrineCardsBox: { sw: 1050, cw: 1001, sh: 337, ch: 337 },
    });
    expect(
      shrineCardsXOverflow.overflows.some(
        (o) => o.kind === 'shrine_card_overflow' && o.selector === '.nc-shrine-cards',
      ),
    ).toBe(true);

    // 4b. [R73-1][P1] Shrine card vertical clipping (even with scrollable modal + height:auto card)
    //     AND horizontal modal-bound overrun with non-inverted scrollPx > clientPx metrics!
    const shrineCardYClip = runR65Probe({
      shrineVisible: true,
      shrineModalRect: { left: 120, right: 1159, top: 10, bottom: 710 },
      shrineCardRect: { left: 139, right: 465, top: 200, bottom: 740 },
      shrineCardBox: { sw: 326, cw: 326, sh: 540, ch: 540 },
    });
    const cardYHit = shrineCardYClip.overflows.find(
      (o) => o.kind === 'shrine_card_overflow' && o.selector === '.nc-shrine-card' && o.axis === 'y',
    );
    expect(cardYHit).toBeDefined();
    expect(cardYHit!.scrollPx).toBeGreaterThan(cardYHit!.clientPx);

    const shrineCardXClip = runR65Probe({
      shrineVisible: true,
      shrineModalRect: { left: 120, right: 1159, top: 108, bottom: 611 },
      shrineCardRect: { left: 850, right: 1180, top: 218, bottom: 555 },
      shrineCardBox: { sw: 330, cw: 330, sh: 337, ch: 337 },
    });
    const cardXHit = shrineCardXClip.overflows.find(
      (o) => o.kind === 'shrine_card_overflow' && o.selector === '.nc-shrine-card' && o.axis === 'x',
    );
    expect(cardXHit).toBeDefined();
    expect(cardXHit!.scrollPx).toBeGreaterThan(cardXHit!.clientPx);

    // 4c. [R73-2][P2] battle_log_drawer_stale_count MUST catch '关键 0/14 条' (and stale '关键 0/0 条')!
    const staleKeyFilterZero = runR65Probe({
      bindingBarHidden: true,
      drawerHidden: true,
      drawerCountText: '关键 0/14 条 · [Esc] 关闭',
      drawerBodyChildren: 0,
      drawerBodyText: '',
    });
    expect(
      staleKeyFilterZero.overflows.some(
        (o) => o.kind === 'battle_log_drawer_stale_count' && o.scrollPx === 14,
      ),
    ).toBe(true);
    const staleKeyFilterPrefixOnly = runR65Probe({
      bindingBarHidden: true,
      drawerHidden: true,
      drawerCountText: '关键 0/0 条 · [Esc] 关闭',
      drawerBodyChildren: 0,
      drawerBodyText: '',
    });
    expect(
      staleKeyFilterPrefixOnly.overflows.some((o) => o.kind === 'battle_log_drawer_stale_count'),
    ).toBe(true);

    // 4d. [R73-3][P2] Rule 6 shotsPerfMetricRe MUST catch backtick/Chinese-modified LongTask & N 帧 50.1ms / >50ms!
    const r73Rule6Bypasses = [
      '- `shots=ON` `r126-vis`（`51fa5cb5-dirty`, `7,419f`）亦录得 **`0` 局内 LongTask**，正式结单。\n',
      '- `shots=ON` `r126-vis` Run 1 `3,801f` 仅 2 帧 `50.1ms`、Run 2 `3,618f` 仅 1 帧 `50.1ms`。\n',
      '- `r126-vis`（`shots=ON`）：Run 1 录得 `2` 帧 `>50ms`。\n',
    ];
    for (const bypassLine of r73Rule6Bypasses) {
      expect(
        auditPlaytestDocSyntax(bypassLine, []).some((e) =>
          /SHOTS=ON \/ NON-COMPARABLE WITH CLEAN PERF/.test(e),
        ),
        `R73 Rule 6 bypass MUST fail: ${bypassLine.trim()}`,
      ).toBe(true);
    }

    // 5. docs/PLAYTEST.md synced through Batch 13C (51fa5cb5, 880 test files, R124/R125/R126, [R73-4] 160 count & [R73-5] hud.ts:8911-8938)
    const r65PlaytestMd = fs.readFileSync(path.resolve(REPO_ROOT, 'docs/PLAYTEST.md'), 'utf8');
    expect(r65PlaytestMd).toContain('51fa5cb5');
    expect(r65PlaytestMd).toContain('84cf2bf8');
    expect(r65PlaytestMd).toContain('3fa8271e');
    expect(r65PlaytestMd).toContain('1a6d4a62');
    expect(r65PlaytestMd).toContain('8b16ef4c');
    expect(r65PlaytestMd).toContain('160');
    expect(r65PlaytestMd).toContain('src/ui/hud.ts:8911-8938');
    const r65TestFileCount = Number.parseInt(
      /全仓单测文件扩展至\s*\*\*`(\d+)`\*\*/.exec(r65PlaytestMd)?.[1] ?? '0',
      10,
    );
    expect(r65TestFileCount).toBeGreaterThanOrEqual(880);
    expect(r65PlaytestMd).toContain('#54');
    expect(r65PlaytestMd).toContain('r124-clean');
    expect(r65PlaytestMd).toContain('r125-clean');
    expect(r65PlaytestMd).toContain('r126-clean');
    expect(r65PlaytestMd).toContain('r126b-clean');
    expect(r65PlaytestMd).toContain('battle_log_drawer_stale_count');
    const diskShotsR65 = fs
      .readdirSync(path.resolve(REPO_ROOT, 'tools/playtest/screens'))
      .filter((f) => f.toLowerCase().endsWith('.png'));
    expect(auditPlaytestDocSyntax(r65PlaytestMd, diskShotsR65, { repoRoot: REPO_ROOT })).toEqual([]);
  });
});
