import path from 'node:path';
import { CONTENT_PACK } from '../../src/data/content-pack';
import {
  BATTLE_ENTRANCE_FAST_NON_BOSS_MS,
  BATTLE_ENTRANCE_FAST_REDUCED_NON_BOSS_MS,
  BATTLE_ENTRANCE_MS,
  BattleEntranceDirector,
} from '../../src/render/battleEntrance';
import {
  computeBaseBattleOutroDurationSec,
  hasUsableExploreInteractTargetAtPlayer,
} from '../../src/scenes/exploreSceneHelpers';
import type { Input as SimInput, RunState } from '../../src/sim/index';
import {
  CANONICAL_MIN_60HZ,
  effectiveHzFromMedianMs,
  isLowHzFramePacing,
  isLowHzMedianMs,
  resolveEffectiveMeasuredHz,
  sleep,
  type BrowserErrorEvent,
  type CdpPage,
} from './cdp';
import {
  MIN_BATTLE_ENTRY_FRAMES_FOR_OWN_HZ,
  aggregateProbeTelemetry,
  beginBattleEntry,
  collectProbeTelemetrySegment,
  endBattleEntry,
  getBattleEntryStatus,
  isHardUiLayoutViolationKind,
  pausePerfRecording,
  readBaseCampSnapshot,
  readDomSnapshot,
  readSettlementSnapshot,
  readUiLayoutOverflows,
  resumePerfRecording,
  verifyCanvasNonBlank,
  type BaseCampSnapshot,
  type BattleEntryMetric,
  type BattleEntryStatus,
  type DomSnapshot,
  type FramePacingSummary,
  type LongTaskSummary,
  type ProbeTelemetrySegment,
  type SettlementSnapshot,
  type UiLayoutOverflowSample,
} from './probe';
import {
  BattleUiMirror,
  countActiveLitSteleBraziersForView,
  decideBattleAction,
  decideExploreAction,
  hasActivePendingExploreOffer,
  hashShadow,
  inspectCourtyardHearthsForView,
  resolveEngineExpectedPactReplaceSlot,
  stepShadowWithSceneMirrors,
  verifyDomMatchesShadow,
  type BotActionPlan,
  type PendingExploreOfferState,
} from './strategy';

export type MotionPreset = 'normal' | 'os-reduced' | 'ui-reduced';
export type MotionCliOption = MotionPreset | 'both';

export interface MotionVerification {
  readonly preset: MotionPreset;
  readonly passed: boolean;
  readonly motionBtnText: string;
  readonly motionBtnTitle: string;
  readonly motionAttr: string | null;
  readonly osReducedMedia: boolean;
  readonly notes: readonly string[];
}

export interface BattleLogEntry {
  readonly index: number;
  readonly floor: number;
  readonly encounterId: string;
  readonly tier: 'common' | 'elite' | 'boss';
  readonly enemySpeciesIds: readonly string[];
  readonly hasBossState?: boolean;
  readonly bossArchetypeId?: string | null;
  readonly turns: number;
  readonly partyHpBefore: readonly number[];
  readonly partyHpAfter: readonly number[];
  readonly outcome: 'won' | 'pacted' | 'fled' | 'lost' | 'aborted';
  readonly pactedSpeciesId: string | null;
}

export interface UiLayoutWarning {
  readonly kind: UiLayoutOverflowSample['kind'];
  readonly selector: string;
  readonly axis: 'x' | 'y';
  readonly maxScrollPx: number;
  readonly minClientPx: number;
  readonly count: number;
  readonly firstCheckpoint: string;
  readonly sampleText: string;
}

/**
 * Returns the DOM sync timeout for a post-action step. Terminal battle outcomes
 * (`victory` / `gameover`) use a generous `5000ms` window (matching `leavingBattle`
 * outro polling) so extended boss-defeat / pact outros never trip the `1500ms` default.
 */
export function resolveStepSyncTimeoutMs(endedBattleToTerminal: boolean): number {
  return endedBattleToTerminal ? 5000 : 1500;
}

/**
 * Verifies that an open `pactReplaceModal`'s `[aria-current="true"][data-slot-index]`
 * matches the engine-expected default replacement slot. Unlike `undefined` (legacy mock
 * snapshots without the field), an explicit `null` on an open modal indicates the
 * expected recommendation marker is missing from DOM and MUST be reported as a mismatch.
 */
export function verifyPactReplaceRecommendedSlot(
  domRecommendedSlot: number | null | undefined,
  expectedEngineSlot: number,
  context: string,
  targetSpeciesId?: string,
): string | null {
  if (domRecommendedSlot === undefined) {
    return null;
  }
  if (domRecommendedSlot !== expectedEngineSlot) {
    return `[${context}] pactReplaceModal recommendedSlotIndex mismatch: DOM=${String(domRecommendedSlot)} vs engine=${expectedEngineSlot} (target=${String(targetSpeciesId)})`;
  }
  return null;
}

export interface ReloadSegmentMetrics {
  readonly frames: number;
  readonly medianMs: number;
  readonly effectiveHz: number;
  readonly maxFrameMs: number;
  readonly p95Ms: number;
  readonly p99Ms: number;
  readonly over50ms: number;
  readonly droppedFramesVsMedian: number;
  readonly bootMaxFrameMs: number;
  readonly gameplayLongTasks: number;
  readonly bootLongTasks: number;
  readonly longTasksSupported: boolean;
}

export function toReloadSegmentMetrics(
  seg: Pick<ProbeTelemetrySegment, 'framePacing' | 'longTasks'>,
): ReloadSegmentMetrics {
  return {
    frames: seg.framePacing.totalFrames,
    medianMs: seg.framePacing.medianMs,
    effectiveHz: seg.framePacing.effectiveHz,
    maxFrameMs: seg.framePacing.maxFrameMs,
    p95Ms: seg.framePacing.p95Ms,
    p99Ms: seg.framePacing.p99Ms,
    over50ms: seg.framePacing.over50ms,
    droppedFramesVsMedian: seg.framePacing.droppedFramesVsMedian,
    bootMaxFrameMs: seg.framePacing.bootMaxFrameMs,
    gameplayLongTasks: seg.longTasks.gameplayCount,
    bootLongTasks: seg.longTasks.bootCount,
    longTasksSupported: seg.longTasks.supported,
  };
}

export interface BattleEntranceExpectedTimings {
  readonly expectedTotalMs: number;
  readonly expectedInputUnlockMs: number;
  readonly exactHudThresholdMs: number;
}

const BATTLE_ENTRANCE_TIMINGS_CACHE = new Map<string, BattleEntranceExpectedTimings>();

/**
 * Derives `expectedTotalMs`, `expectedInputUnlockMs` (`!inputLocked`), and exact
 * `hudAlpha >= 1` threshold (`src/ui/hud.ts:applyBattleHudAlpha`) directly from
 * `src/render/battleEntrance.ts` (`BATTLE_ENTRANCE_MS` + `BattleEntranceDirector`)
 * so playtest timing budgets never drift from the live renderer.
 */
export function resolveBattleEntranceTimings(
  preset: MotionPreset,
  isBoss: boolean,
  fastNonBoss = false,
): BattleEntranceExpectedTimings {
  const reducedMotion = preset === 'ui-reduced';
  const effectiveFastNonBoss = fastNonBoss === true && !isBoss;
  const cacheKey = reducedMotion
    ? effectiveFastNonBoss
      ? 'reduced-fast'
      : 'reduced'
    : isBoss
      ? 'boss'
      : effectiveFastNonBoss
        ? 'normal-fast'
        : 'normal';
  const cached = BATTLE_ENTRANCE_TIMINGS_CACHE.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }

  const expectedTotalMs: number = reducedMotion
    ? effectiveFastNonBoss
      ? BATTLE_ENTRANCE_FAST_REDUCED_NON_BOSS_MS.totalMs
      : BATTLE_ENTRANCE_MS.reducedTotal
    : isBoss
      ? BATTLE_ENTRANCE_MS.bossTotal
      : effectiveFastNonBoss
        ? BATTLE_ENTRANCE_FAST_NON_BOSS_MS.totalMs
        : BATTLE_ENTRANCE_MS.normalTotal;

  const director = new BattleEntranceDirector();
  const sampleAt = (ms: number): { readonly hudAlpha: number; readonly inputLocked: boolean } => {
    director.start({
      isBoss,
      reducedMotion,
      ...(effectiveFastNonBoss ? { fastNonBoss: true } : {}),
      enemyWorldPos: { x: 1, y: 0 },
      playerWorldPos: { x: 0, y: 0 },
      seed: 1,
    });
    if (ms > 0) {
      director.update(ms / 1000);
    }
    const snap = director.getSnapshot();
    return {
      hudAlpha: snap.active ? snap.hudAlpha : 1,
      inputLocked: snap.active ? snap.inputLocked : false,
    };
  };

  let hudLo = 0;
  let hudHi = expectedTotalMs;
  while (hudLo < hudHi) {
    const mid = (hudLo + hudHi) >>> 1;
    if (sampleAt(mid).hudAlpha >= 1) {
      hudHi = mid;
    } else {
      hudLo = mid + 1;
    }
  }

  let unlockLo = 0;
  let unlockHi = expectedTotalMs;
  while (unlockLo < unlockHi) {
    const mid = (unlockLo + unlockHi) >>> 1;
    if (!sampleAt(mid).inputLocked) {
      unlockHi = mid;
    } else {
      unlockLo = mid + 1;
    }
  }

  const resolved: BattleEntranceExpectedTimings = {
    expectedTotalMs,
    expectedInputUnlockMs: unlockLo,
    exactHudThresholdMs: hudLo,
  };
  BATTLE_ENTRANCE_TIMINGS_CACHE.set(cacheKey, resolved);
  return resolved;
}

export interface BattleEntryValidationTarget {
  readonly seed?: number;
  readonly floors?: number;
  readonly rendererMode?: 'hardware-gpu' | 'software-60hz';
  readonly runLabel: string;
  readonly motion: MotionPreset;
  readonly battleEntries: readonly BattleEntryMetric[];
  readonly framePacing?: Pick<FramePacingSummary, 'medianMs'> &
    Partial<Pick<FramePacingSummary, 'effectiveHz'>>;
  readonly screenshotsEnabled?: boolean;
}

export interface PlaythroughSummary {
  readonly seed: number;
  readonly runLabel: string;
  readonly motion: MotionPreset;
  readonly floors: number;
  readonly outcome: 'victory' | 'gameover' | 'stopped_at_floor' | 'max_steps' | 'desync_aborted';
  readonly finalPhase: string;
  readonly finalStateHash: string;
  readonly browserDomDigest: string;
  readonly floorReached: number;
  readonly finalFloor: number;
  readonly deathCause: string | null;
  readonly deathFloor: number | null;
  readonly battlesEntered: number;
  readonly battlesWon: number;
  readonly battleCheckpointsChecked: number;
  readonly battleChasePillLeaks: number;
  readonly stepsTaken: number;
  readonly ticksTaken: number;
  readonly pactsAttempted: number;
  readonly pactsSucceeded: number;
  readonly pactedSpeciesIds: readonly string[];
  readonly relicsCollected: number;
  readonly relicIds: readonly string[];
  readonly battleLog: readonly BattleLogEntry[];
  readonly wallDurationMs: number;
  readonly gameplayWallDurationMs: number;
  readonly screenshotPausedMs: number;
  readonly canvasCheckPausedMs?: number;
  readonly layoutCheckPausedMs?: number;
  readonly reloadPausedMs: number;
  readonly resumeTimeoutCount?: number;
  readonly motionVerification: MotionVerification;
  readonly framePacing: FramePacingSummary;
  readonly longTasks: LongTaskSummary;
  readonly battleEntries: readonly BattleEntryMetric[];
  readonly battleEntryMaxFrameMs: number;
  readonly battleEntryColdMaxFrameMs: number;
  readonly battleEntrySteadyMaxFrameMs: number;
  readonly battleEntryFramesOver33ms: number;
  readonly battleEntryFramesOver50ms: number;
  readonly vaultsResolved: number;
  readonly altarsResolved?: number;
  readonly eliteTrialsResolved?: number;
  readonly secretRoomsRevealed?: number;
  readonly secretRoomsClaimed?: number;
  readonly maxRelicSynergiesActive?: number;
  readonly trapsTriggered: number;
  readonly courtyardHearthsKindled?: number;
  readonly floorThemeRulesSeen: readonly string[];
  readonly corrodeTideSurges: number;
  readonly corrodeTideDamage: number;
  readonly pactHintSeenCount: number;
  readonly segmentHzDriftPct?: number;
  readonly segmentHzDriftWarning?: string;
  readonly reloadSegments?: {
    readonly preReload: ReloadSegmentMetrics;
    readonly postReload: ReloadSegmentMetrics;
  };
  readonly errors: readonly BrowserErrorEvent[];
  readonly warnings: readonly BrowserErrorEvent[];
  readonly desyncErrors: readonly string[];
  readonly uiLayoutWarnings?: readonly UiLayoutWarning[];
  readonly uiLayoutCheckpointsSampled?: readonly string[];
  readonly battleOutroFastDismissKeysVerified?: readonly ('Space' | 'Enter')[];
  readonly screenshotsEnabled: boolean;
  readonly screenshots: readonly string[];
}

export interface MidRunReloadContext {
  readonly page: CdpPage;
  readonly shadow: RunState;
  readonly trigger: 'battle_exit' | 'floor_descend' | 'explore_checkpoint';
  readonly actionsTaken: number;
  readonly capturePreReloadSegment: () => Promise<void>;
}

export interface MidRunReloadHookResult {
  readonly passed: boolean;
  readonly errors: readonly string[];
  readonly resumedDom: DomSnapshot | null;
  readonly reloadPausedMs?: number;
}

export function resolveReloadPausedMs(
  hookReloadPausedMs: number | undefined,
  fallbackElapsedMs: number,
): number {
  if (
    typeof hookReloadPausedMs === 'number' &&
    Number.isFinite(hookReloadPausedMs) &&
    hookReloadPausedMs >= 0
  ) {
    return hookReloadPausedMs;
  }
  return Number.isFinite(fallbackElapsedMs) ? Math.max(0, fallbackElapsedMs) : 0;
}

export interface PlayRunOnPageOptions {
  readonly page: CdpPage;
  readonly initialShadow: RunState;
  readonly seed: number;
  readonly floors: number;
  readonly preset: MotionPreset;
  readonly runLabel: string;
  readonly motionVerification: MotionVerification;
  readonly stopAfterFloor: number | null;
  readonly targetFloor: number | null;
  readonly maxSteps: number;
  readonly screenshotsDir: string | null;
  readonly initialWallStartMs?: number;
  readonly initialHarnessPausedMs?: number;
  readonly initialCdpErrorOffset?: number;
  readonly initialCdpWarningOffset?: number;
  readonly initialProbeErrorOffset?: number;
  readonly midRunReloadOnce?: (ctx: MidRunReloadContext) => Promise<MidRunReloadHookResult>;
}

/**
 * Safely resolves the first non-null enemy's `speciesId` from a possibly sparse `battle.enemies`
 * array (e.g. `[undefined, enemyB]` after lead-slot compaction/holes).
 */
export function resolveLeadEnemySpeciesId(
  enemies: readonly ({ readonly speciesId: string } | null | undefined)[] | null | undefined,
): string {
  if (!Array.isArray(enemies)) {
    return '';
  }
  for (let i = 0; i < enemies.length; i += 1) {
    const enemy = enemies[i];
    if (enemy != null && typeof enemy.speciesId === 'string') {
      return enemy.speciesId;
    }
  }
  return '';
}

/**
 * Safely extracts all non-null enemy `speciesId` values from a possibly sparse `battle.enemies` array.
 */
export function extractEnemySpeciesIds(
  enemies: readonly ({ readonly speciesId: string } | null | undefined)[] | null | undefined,
): string[] {
  if (!Array.isArray(enemies)) {
    return [];
  }
  const out: string[] = [];
  for (let i = 0; i < enemies.length; i += 1) {
    const enemy = enemies[i];
    if (enemy != null && typeof enemy.speciesId === 'string') {
      out.push(enemy.speciesId);
    }
  }
  return out;
}

export async function waitForAppReady(page: CdpPage, timeoutMs = 15000): Promise<DomSnapshot> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const dom = await readDomSnapshot(page);
      if (dom.ready) {
        return dom;
      }
    } catch {
      // Probe or DOM may still be initializing.
    }
    await sleep(60);
  }
  throw new Error(`Timed out waiting for Nightcodex HUD/stage ready after ${timeoutMs}ms`);
}

export function computeBaseCampRevealTimeoutMs(
  baseRevealTimeoutMs: number,
  totalHarvestCards: number,
): number {
  const safeBase = Number.isFinite(baseRevealTimeoutMs) && baseRevealTimeoutMs > 0
    ? Math.floor(baseRevealTimeoutMs)
    : 4500;
  const safeCards = Number.isFinite(totalHarvestCards) && totalHarvestCards > 0
    ? Math.floor(totalHarvestCards)
    : 0;
  // `baseCampOverlay.ts` now compresses >6 harvest cards into a fixed 1600ms/1820ms reveal window,
  // while keeping the generous linear fallback margin (320ms/card + 2000ms headroom) so slow
  // machines and legacy mock tests that stagger cards linearly never prematurely time out mid-reveal.
  return Math.max(safeBase, safeCards * 320 + 2000);
}

export async function waitForBaseCampOpen(
  page: CdpPage,
  options?: {
    readonly waitHarvestReveal?: boolean;
    readonly timeoutMs?: number;
    readonly revealTimeoutMs?: number;
  },
): Promise<BaseCampSnapshot> {
  const rawTimeoutMs = options?.timeoutMs;
  const safeTimeoutMs =
    typeof rawTimeoutMs === 'number' && Number.isFinite(rawTimeoutMs) && rawTimeoutMs > 0
      ? Math.floor(rawTimeoutMs)
      : 15000;
  const waitHarvestReveal = options?.waitHarvestReveal ?? false;
  const baseRevealTimeoutMs = options?.revealTimeoutMs ?? 4500;
  const startedAt = Date.now();
  let deadline = startedAt + safeTimeoutMs;
  let openedAt: number | null = null;
  let effectiveRevealTimeoutMs = computeBaseCampRevealTimeoutMs(baseRevealTimeoutMs, 0);
  let lastSnap: BaseCampSnapshot | null = null;

  while (Date.now() < deadline) {
    try {
      const dom = await readDomSnapshot(page);
      if (dom.baseCampOpen) {
        const snap = await readBaseCampSnapshot(page);
        lastSnap = snap;
        if (snap.open && snap.squadSpeciesIds.length > 0) {
          if (!waitHarvestReveal) {
            return snap;
          }
          const totalHarvestCards = snap.sealedHarvestCount + snap.revealedHarvestCount;
          const scaledRevealMs = computeBaseCampRevealTimeoutMs(
            baseRevealTimeoutMs,
            totalHarvestCards,
          );
          if (scaledRevealMs > effectiveRevealTimeoutMs) {
            effectiveRevealTimeoutMs = scaledRevealMs;
          }
          if (openedAt === null) {
            openedAt = Date.now();
          }
          const revealDeadline = openedAt + effectiveRevealTimeoutMs;
          if (revealDeadline + 1000 > deadline) {
            deadline = revealDeadline + 1000;
          }
          const harvestDone =
            snap.sealedHarvestCount === 0 &&
            (snap.unlockPills.length === 0 || snap.unlockPills.every((p) => p.ding));
          if (harvestDone) {
            return snap;
          }
          if (Date.now() >= revealDeadline) {
            return snap;
          }
        }
      }
    } catch {
      // Probe or DOM may still be initializing across reload.
    }
    await sleep(50);
  }

  throw new Error(
    `Timed out waiting for Base Camp overlay open after ${Date.now() - startedAt}ms (baseTimeoutMs=${safeTimeoutMs}, effectiveRevealTimeoutMs=${effectiveRevealTimeoutMs}, lastOpen=${String(lastSnap?.open)}, sealedHarvest=${String(lastSnap?.sealedHarvestCount)})`,
  );
}

export async function waitForSettlementSettled(
  page: CdpPage,
  timeoutMs = 4000,
): Promise<SettlementSnapshot> {
  const deadline = Date.now() + timeoutMs;
  let lastSnap: SettlementSnapshot | null = null;

  while (Date.now() < deadline) {
    try {
      const snap = await readSettlementSnapshot(page);
      lastSnap = snap;
      if (
        snap.open &&
        snap.unrevealedCardCount === 0 &&
        (!snap.unlockBannerVisible || snap.unlockBannerDing)
      ) {
        return snap;
      }
    } catch {
      // DOM may still be updating.
    }
    await sleep(40);
  }

  if (lastSnap !== null) {
    return lastSnap;
  }
  throw new Error(`Timed out waiting for settlement overlay after ${timeoutMs}ms`);
}

export function evaluateMotionPresetVerification(
  preset: MotionPreset,
  dom: Pick<DomSnapshot, 'motionBtnText' | 'motionBtnTitle' | 'motionAttr' | 'osReducedMedia'>,
): MotionVerification {
  const notes: string[] = [];
  let passed = true;

  if (preset === 'normal') {
    if (dom.motionBtnText !== '动画：完整') {
      passed = false;
      notes.push(`Expected HUD motion button "动画：完整", got "${dom.motionBtnText}"`);
    }
    if (dom.osReducedMedia) {
      passed = false;
      notes.push('Expected prefers-reduced-motion=no-preference, got reduce');
    }
    if (dom.motionAttr !== 'full') {
      passed = false;
      notes.push(`Expected data-nc-motion="full" in normal mode, got "${String(dom.motionAttr)}"`);
    }
    if (dom.motionBtnTitle.includes('减少动画')) {
      passed = false;
      notes.push(
        `Normal mode motion button title unexpectedly mentions "减少动画": "${dom.motionBtnTitle}"`,
      );
    }
  } else if (preset === 'os-reduced') {
    if (!dom.osReducedMedia) {
      passed = false;
      notes.push('Expected matchMedia(prefers-reduced-motion: reduce) === true');
    }
    if (dom.motionBtnText !== '动画：完整') {
      passed = false;
      notes.push(
        `OS reduced motion must keep HUD "动画：完整" (reducedStimulus only), got "${dom.motionBtnText}"`,
      );
    }
    if (dom.motionAttr !== 'full') {
      passed = false;
      notes.push(`Expected data-nc-motion="full" in os-reduced mode, got "${String(dom.motionAttr)}"`);
    }
    if (!dom.motionBtnTitle.includes('减少动画')) {
      passed = false;
      notes.push(
        `Expected os-reduced HUD motion button title to confirm reducedStimulus ("减少动画"), got "${dom.motionBtnTitle}"`,
      );
    }
  } else {
    if (dom.motionBtnText !== '动画：精简') {
      passed = false;
      notes.push(`Expected HUD motion button "动画：精简", got "${dom.motionBtnText}"`);
    }
    if (dom.motionAttr !== 'reduced') {
      passed = false;
      notes.push(`Expected data-nc-motion="reduced", got "${String(dom.motionAttr)}"`);
    }
  }

  return {
    preset,
    passed,
    motionBtnText: dom.motionBtnText,
    motionBtnTitle: dom.motionBtnTitle,
    motionAttr: dom.motionAttr,
    osReducedMedia: dom.osReducedMedia,
    notes,
  };
}

export interface MeasuredHzSample {
  readonly label: string;
  readonly effectiveHz: number;
}

export interface PerfValidationOptions {
  /**
   * When true (canonical `software-60hz` / `gpuDisabled === true` without `--gpu`),
   * any refresh rate degradation below `CANONICAL_MIN_60HZ` (50Hz) fails hard and MUST NOT
   * auto-relax the strict `>50ms` stall threshold or low-Hz battle-entry scale.
   */
  readonly requireCanonical60Hz?: boolean;
}

/**
 * Validates that a set of measured Hz samples (runs, reload segments, walk bursts) are
 * mutually comparable (no 0Hz/unmeasured sample, no >=20% effectiveHz drift, never
 * mixing <50Hz low-Hz with >=50Hz canonical 60Hz, and when `requireCanonical60Hz` is true,
 * no sample below `CANONICAL_MIN_60HZ`).
 */
export function validateCrossRunHzComparability(
  samples: readonly MeasuredHzSample[],
  scopeLabel: string,
  options?: PerfValidationOptions,
): readonly string[] {
  const errors: string[] = [];
  const invalid = samples.filter((s) => !Number.isFinite(s.effectiveHz) || s.effectiveHz <= 0);
  if (invalid.length > 0) {
    const detail = invalid.map((s) => `${s.label}=${String(s.effectiveHz)}Hz`).join(', ');
    errors.push(
      `${scopeLabel}: non-comparable effectiveHz — invalid/unmeasured 0Hz sample(s) [${detail}]`,
    );
  }
  const valid = samples.filter((s) => Number.isFinite(s.effectiveHz) && s.effectiveHz > 0);
  if (options?.requireCanonical60Hz === true) {
    const belowCanonical = valid.filter((s) => Math.round(s.effectiveHz) < CANONICAL_MIN_60HZ);
    if (belowCanonical.length > 0) {
      const detail = belowCanonical
        .map((s) => `${s.label}=${Math.round(s.effectiveHz)}Hz`)
        .join(', ');
      errors.push(
        `${scopeLabel}: canonical 60Hz requirement violated (< ${CANONICAL_MIN_60HZ}Hz) [${detail}]`,
      );
    }
  }
  if (valid.length < 2) {
    return errors;
  }
  const hzVals = valid.map((s) => Math.round(s.effectiveHz));
  const minHz = Math.min(...hzVals);
  const maxHz = Math.max(...hzVals);
  if (maxHz <= 0) {
    return errors;
  }
  const driftPct = Math.round(((maxHz - minHz) / maxHz) * 10000) / 100;
  const crossesCanonical50Hz = minHz < CANONICAL_MIN_60HZ && maxHz >= CANONICAL_MIN_60HZ;
  if (driftPct >= 20 || crossesCanonical50Hz) {
    const detail = valid.map((s) => `${s.label}=${Math.round(s.effectiveHz)}Hz`).join(', ');
    errors.push(
      `${scopeLabel}: non-comparable effectiveHz across runs/segments (${minHz}Hz..${maxHz}Hz, drift=${driftPct}% [${detail}])`,
    );
  }
  return errors;
}

export interface MidRunModalOpenFlags {
  readonly shrineOpen: boolean;
  readonly sanctuaryOpen: boolean;
  readonly vaultOpen: boolean;
  readonly altarOpen: boolean;
  readonly eliteTrialOpen: boolean;
  readonly pactReplaceOpen: boolean;
}

export function extractMidRunModalOpenFlags(dom: DomSnapshot): MidRunModalOpenFlags {
  return {
    shrineOpen: dom.shrineOpen === true,
    sanctuaryOpen: dom.sanctuaryOpen === true,
    vaultOpen: dom.vaultOpen === true,
    altarOpen: dom.altarOpen === true,
    eliteTrialOpen: dom.eliteTrialOpen === true,
    pactReplaceOpen: dom.pactReplaceOpen === true,
  };
}

/**
 * Fires layout checkpoint sampling strictly on modal-open (`false -> true`) transitions rather
 * than every steady intra-battle turn so `shots=ON` runs never black out post-turn battle rAFs
 * & 24ms LongTask windows (`R28 StrictAudit #4 [P1]`).
 */
export function shouldSampleMidRunLayoutCheckpoint(
  prev: MidRunModalOpenFlags,
  cur: MidRunModalOpenFlags,
): boolean {
  return (
    (!prev.shrineOpen && cur.shrineOpen) ||
    (!prev.sanctuaryOpen && cur.sanctuaryOpen) ||
    (!prev.vaultOpen && cur.vaultOpen) ||
    (!prev.altarOpen && cur.altarOpen) ||
    (!prev.eliteTrialOpen && cur.eliteTrialOpen) ||
    (!prev.pactReplaceOpen && cur.pactReplaceOpen)
  );
}

/**
 * Pure `shots=ON`-only predicate for capturing a 1F `standard_lantern` kindled courtyard hearth
 * frame (`courtyard-hearth-kindled`) once kindled (`[R59-4]`).
 */
export function shouldCaptureCourtyardHearthKindledShot(
  state: RunState,
  dom: DomSnapshot | null | undefined,
  kindledHearthThisStep: boolean,
): boolean {
  if (state.phase !== 'explore' || hasActivePendingExploreOffer(state)) {
    return false;
  }
  if (
    dom != null &&
    (dom.baseCampOpen ||
      dom.shrineOpen ||
      dom.sanctuaryOpen ||
      dom.vaultOpen ||
      dom.altarOpen === true ||
      dom.eliteTrialOpen === true ||
      dom.pactReplaceOpen ||
      dom.settlementOpen)
  ) {
    return false;
  }
  if (state.floor !== 1 || state.floorThemeMode !== true) {
    return false;
  }
  // [R60-1][R65-4] Single-read snapshot of `state.floorTheme` + delegation to
  // `inspectCourtyardHearthsForView` for exact `liveAdapter.ts:projectCourtyardHearths` parity
  // (safe integer `Math.floor(turnsRemaining) > 0`, non-blank id, in-bounds integer pos, try/catch).
  let floorTheme: RunState['floorTheme'] | undefined;
  let ruleId: unknown;
  try {
    floorTheme = state.floorTheme;
    ruleId = floorTheme?.ruleId;
  } catch {
    return false;
  }
  if (floorTheme == null || ruleId !== 'standard_lantern') {
    return false;
  }
  if (kindledHearthThisStep) {
    return true;
  }
  return (
    inspectCourtyardHearthsForView(state.floor, state.floorThemeMode, floorTheme, state.dungeon, {
      provided: true,
      value: ruleId,
    }).kindledCount > 0
  );
}

/**
 * Pure `shots=ON`-only predicate for capturing a 2F `stele_mist` lit-brazier frame (`lantern-lit`).
 * Mirrors `liveAdapter.ts` / `hud.ts` (`[R65-4]`): strict 2F-only, modal-free DOM check,
 * single-read `floorTheme`, and delegation to `inspectSteleBraziersForView` (`litCount > 0`).
 */
export function shouldCaptureLanternLitShot(
  state: RunState,
  ignitedSteleBrazierThisStep: boolean,
  dom?: DomSnapshot | null,
): boolean {
  if (state.phase !== 'explore' || hasActivePendingExploreOffer(state)) {
    return false;
  }
  if (
    dom != null &&
    (dom.baseCampOpen ||
      dom.shrineOpen ||
      dom.sanctuaryOpen ||
      dom.vaultOpen ||
      dom.altarOpen === true ||
      dom.eliteTrialOpen === true ||
      dom.pactReplaceOpen ||
      dom.settlementOpen)
  ) {
    return false;
  }
  if (state.floor !== 2 || state.floorThemeMode !== true) {
    return false;
  }
  let floorTheme: RunState['floorTheme'] | undefined;
  let ruleId: unknown;
  try {
    floorTheme = state.floorTheme;
    ruleId = floorTheme?.ruleId;
  } catch {
    return false;
  }
  if (floorTheme == null || ruleId !== 'stele_mist') {
    return false;
  }
  if (ignitedSteleBrazierThisStep) {
    return true;
  }
  return (
    countActiveLitSteleBraziersForView(state.floor, state.floorThemeMode, floorTheme, state.dungeon, {
      provided: true,
      value: ruleId,
    }) > 0
  );
}

/**
 * Pure `shots=ON`-only predicate for capturing a 4F `corrode_tide` active surge frame (`tide-surge`)
 * even when the bot dry-dodges damage, provided at least one flooded tile is visible on screen.
 */
export function shouldCaptureTideSurgeShot(
  state: RunState,
  triggeredTideSurgeDamageThisStep: boolean,
): boolean {
  if (state.phase !== 'explore' || hasActivePendingExploreOffer(state)) {
    return false;
  }
  if (triggeredTideSurgeDamageThisStep) {
    return true;
  }
  if (
    state.floorThemeMode !== true ||
    state.floorTheme?.ruleId !== 'corrode_tide' ||
    state.floorTheme.corrodeTide?.phase !== 'surge'
  ) {
    return false;
  }
  const mask = state.floorTheme.corrodeTide.floodedMask;
  const vis = state.dungeon?.visible;
  if (!Array.isArray(mask) || !Array.isArray(vis)) {
    return false;
  }
  const len = Math.min(mask.length, vis.length);
  for (let i = 0; i < len; i += 1) {
    if (mask[i] === true && vis[i] === true) {
      return true;
    }
  }
  return false;
}

/**
 * Pure `shots=ON`-only predicate for capturing a live boss charging/telegraph turn (`boss-charge`)
 * so VisualQA can inspect boss charge banners and compact interrupt pills in-situ.
 */
export function shouldCaptureBossChargeShot(
  state: RunState,
  dom: Pick<DomSnapshot, 'pactReplaceOpen'>,
): boolean {
  return (
    state.phase === 'battle' &&
    state.battle?.isBoss === true &&
    state.battle.bossState?.charge != null &&
    dom.pactReplaceOpen !== true
  );
}

/**
 * Pure `shots=ON`-only predicate for capturing a non-modalized frame approaching an unopened vault
 * (`vault-approach`, Chebyshev distance 1..2 while visible in FoW) so VisualQA can inspect live
 * `[WORLD-LIVE-27.1]` (`50aec011` + `52c8b841`) 3×3 architectural floor inlays before the opaque
 * vault modal covers the center tiles.
 */
export function shouldCaptureVaultApproachShot(
  state: RunState,
  dom:
    | Partial<
        Pick<
          DomSnapshot,
          | 'shrineOpen'
          | 'sanctuaryOpen'
          | 'vaultOpen'
          | 'altarOpen'
          | 'eliteTrialOpen'
          | 'pactReplaceOpen'
          | 'baseCampOpen'
          | 'settlementOpen'
        >
      >
    | null
    | undefined,
): boolean {
  if (
    state == null ||
    dom == null ||
    state.phase !== 'explore' ||
    state.vaultMode !== true ||
    hasActivePendingExploreOffer(state) ||
    dom.shrineOpen === true ||
    dom.sanctuaryOpen === true ||
    dom.vaultOpen === true ||
    dom.altarOpen === true ||
    dom.eliteTrialOpen === true ||
    dom.pactReplaceOpen === true ||
    dom.baseCampOpen === true ||
    dom.settlementOpen === true
  ) {
    return false;
  }
  const dungeon = state.dungeon;
  if (dungeon == null || !Array.isArray(dungeon.vaults) || dungeon.vaults.length === 0) {
    return false;
  }
  const width =
    typeof dungeon.width === 'number' && Number.isInteger(dungeon.width) && dungeon.width > 0
      ? dungeon.width
      : 0;
  const height =
    typeof dungeon.height === 'number' && Number.isInteger(dungeon.height) && dungeon.height > 0
      ? dungeon.height
      : 0;
  const px = dungeon.playerPos?.x;
  const py = dungeon.playerPos?.y;
  if (
    width <= 0 ||
    height <= 0 ||
    typeof px !== 'number' ||
    typeof py !== 'number' ||
    !Number.isInteger(px) ||
    !Number.isInteger(py) ||
    !Array.isArray(dungeon.visible)
  ) {
    return false;
  }
  for (const vault of dungeon.vaults) {
    if (vault == null || vault.opened === true || vault.pos == null) {
      continue;
    }
    const vx = vault.pos.x;
    const vy = vault.pos.y;
    if (
      typeof vx !== 'number' ||
      typeof vy !== 'number' ||
      !Number.isInteger(vx) ||
      !Number.isInteger(vy) ||
      vx < 0 ||
      vx >= width ||
      vy < 0 ||
      vy >= height
    ) {
      continue;
    }
    const cheb = Math.max(Math.abs(vx - px), Math.abs(vy - py));
    if (cheb >= 1 && cheb <= 2 && dungeon.visible[vy * width + vx] === true) {
      return true;
    }
  }
  return false;
}

type SpecialRoomApproachDomSnapshot =
  | Partial<
      Pick<
        DomSnapshot,
        | 'shrineOpen'
        | 'sanctuaryOpen'
        | 'vaultOpen'
        | 'altarOpen'
        | 'eliteTrialOpen'
        | 'pactReplaceOpen'
        | 'baseCampOpen'
        | 'settlementOpen'
      >
    >
  | null
  | undefined;

function isWalkableSecretAnchorTile(
  tiles: readonly unknown[] | null | undefined,
  idx: number,
): boolean {
  if (!Array.isArray(tiles)) {
    return false;
  }
  const tile = tiles[idx];
  // Mirrors src/ui/liveAdapter.ts:10966: 'stairs_down' emits marker 'exit' and never gets Commit 209 'secret' framing.
  return tile === 'floor' || tile === 'corridor';
}

function isPopoverOverflowing(scrollHeight: number, clientHeight: number): boolean {
  return (
    Number.isFinite(scrollHeight) &&
    Number.isFinite(clientHeight) &&
    clientHeight > 0 &&
    scrollHeight - clientHeight > 2
  );
}

function popoverBottomTolerance(scrollHeight: number, clientHeight: number): number {
  return Math.min(6, Math.max(2, Math.floor((scrollHeight - clientHeight) * 0.5)));
}

function hasPopoverMoreBelow(
  scrollHeight: number,
  clientHeight: number,
  scrollTop: number,
): boolean {
  if (!isPopoverOverflowing(scrollHeight, clientHeight) || !Number.isFinite(scrollTop)) {
    return false;
  }
  return scrollHeight - scrollTop - clientHeight > popoverBottomTolerance(scrollHeight, clientHeight);
}

function resolveUnobstructedInlayExploreContext(
  state: RunState,
  dom: SpecialRoomApproachDomSnapshot,
): {
  readonly dungeon: RunState['dungeon'];
  readonly width: number;
  readonly height: number;
  readonly px: number;
  readonly py: number;
  readonly isVisibleApproachPos: (
    pos: { readonly x?: unknown; readonly y?: unknown } | null | undefined,
  ) => number | null;
} | null {
  if (
    state == null ||
    dom == null ||
    state.phase !== 'explore' ||
    hasActivePendingExploreOffer(state) ||
    dom.shrineOpen === true ||
    dom.sanctuaryOpen === true ||
    dom.vaultOpen === true ||
    dom.altarOpen === true ||
    dom.eliteTrialOpen === true ||
    dom.pactReplaceOpen === true ||
    dom.baseCampOpen === true ||
    dom.settlementOpen === true
  ) {
    return null;
  }
  const dungeon = state.dungeon;
  if (dungeon == null) {
    return null;
  }
  const width =
    typeof dungeon.width === 'number' && Number.isInteger(dungeon.width) && dungeon.width > 0
      ? dungeon.width
      : 0;
  const height =
    typeof dungeon.height === 'number' && Number.isInteger(dungeon.height) && dungeon.height > 0
      ? dungeon.height
      : 0;
  const px = dungeon.playerPos?.x;
  const py = dungeon.playerPos?.y;
  if (
    width <= 0 ||
    height <= 0 ||
    typeof px !== 'number' ||
    typeof py !== 'number' ||
    !Number.isInteger(px) ||
    !Number.isInteger(py) ||
    !Array.isArray(dungeon.visible)
  ) {
    return null;
  }
  const isVisibleApproachPos = (
    pos: { readonly x?: unknown; readonly y?: unknown } | null | undefined,
  ): number | null => {
    if (pos == null) return null;
    const nx = pos.x;
    const ny = pos.y;
    if (
      typeof nx !== 'number' ||
      typeof ny !== 'number' ||
      !Number.isInteger(nx) ||
      !Number.isInteger(ny) ||
      nx < 0 ||
      nx >= width ||
      ny < 0 ||
      ny >= height
    ) {
      return null;
    }
    const cheb = Math.max(Math.abs(nx - px), Math.abs(ny - py));
    if (cheb < 1 || cheb > 2) {
      return null;
    }
    const idx = ny * width + nx;
    return dungeon.visible[idx] === true ? idx : null;
  };
  return { dungeon, width, height, px, py, isVisibleApproachPos };
}

/**
 * Shots=ON-only pre-modal capture predicate for floors 2..5 (`@mon-world 0e914dca` Commit 208 3F
 * + `bde07854` Commit 209 2F/4F/5F 3x3 architectural special-room inlays across all 7 framed
 * markers: boss, elite, vault, altar, sanctuary, relic/shrine, and revealed walkable secret).
 * Triggers once per inlaid floor while non-modalized at Chebyshev distance 1..2 from any visible
 * unresolved landmark so VisualQA can inspect 3x3 inlays unobstructed.
 */
export function shouldCaptureSpecialRoomInlayApproachShot(
  state: RunState,
  dom: SpecialRoomApproachDomSnapshot,
  targetFloor: number,
  options?: { readonly includeSecret?: boolean },
): boolean {
  if (
    typeof targetFloor !== 'number' ||
    !Number.isInteger(targetFloor) ||
    targetFloor < 2 ||
    targetFloor > 5 ||
    state == null ||
    state.floor !== targetFloor
  ) {
    return false;
  }
  const ctx = resolveUnobstructedInlayExploreContext(state, dom);
  if (ctx === null) {
    return false;
  }
  const { dungeon, isVisibleApproachPos } = ctx;
  if (Array.isArray(dungeon.encounters)) {
    for (const enc of dungeon.encounters) {
      if (enc != null && enc.resolved !== true && enc.tier === 'boss' && isVisibleApproachPos(enc.pos) !== null) {
        return true;
      }
    }
  }
  if (state.eliteTrialMode === true && Array.isArray(dungeon.eliteTrials)) {
    for (const trial of dungeon.eliteTrials) {
      if (trial != null && trial.resolved !== true && isVisibleApproachPos(trial.pos) !== null) {
        return true;
      }
    }
  }
  if (state.vaultMode === true && Array.isArray(dungeon.vaults)) {
    for (const vault of dungeon.vaults) {
      if (vault != null && vault.opened !== true && isVisibleApproachPos(vault.pos) !== null) {
        return true;
      }
    }
  }
  if (state.altarMode === true && Array.isArray(dungeon.altars)) {
    for (const altar of dungeon.altars) {
      if (altar != null && altar.used !== true && isVisibleApproachPos(altar.pos) !== null) {
        return true;
      }
    }
  }
  if (state.sanctuaryMode === true && Array.isArray(dungeon.sanctuaries)) {
    for (const sanctuary of dungeon.sanctuaries) {
      if (sanctuary != null && sanctuary.used !== true && isVisibleApproachPos(sanctuary.pos) !== null) {
        return true;
      }
    }
  }
  if (Array.isArray(dungeon.shrines)) {
    for (const shrine of dungeon.shrines) {
      if (shrine != null && shrine.claimed !== true && isVisibleApproachPos(shrine.pos) !== null) {
        return true;
      }
    }
  }
  // Commit 209 (src/render/tiles.ts ChamberFramingFloor = 2 | 4 | 5) frames revealed 'secret' chambers
  // ONLY on 2F/4F/5F; 3F Commit 208 frames the 6 non-secret markers only.
  const isCommit209SecretFloor = targetFloor === 2 || targetFloor === 4 || targetFloor === 5;
  if (
    isCommit209SecretFloor &&
    options?.includeSecret !== false &&
    state.secretRoomMode === true &&
    Array.isArray(dungeon.secretRooms)
  ) {
    for (const room of dungeon.secretRooms) {
      if (room != null && room.revealed === true && room.claimed !== true) {
        const idx = isVisibleApproachPos(room.pos);
        if (idx !== null && isWalkableSecretAnchorTile(dungeon.tiles, idx)) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * Backward-compatible wrapper for Floor 3 Commit 208 3x3 inlay pre-modal approach capture.
 */
export function shouldCaptureFloor3SpecialRoomApproachShot(
  state: RunState,
  dom: SpecialRoomApproachDomSnapshot,
): boolean {
  return shouldCaptureSpecialRoomInlayApproachShot(state, dom, 3);
}

/**
 * Shots=ON-only dedicated pre-modal capture predicate for Commit 209's 7th framed marker:
 * revealed walkable secret-room 3x3 inlays strictly on Commit 209 floors (2F, 4F, 5F).
 * Strictly rejects 1F, 3F, 6F, unrevealed chambers (zero leak), claimed chambers,
 * non-walkable / stairs_down tiles, and modalized frames.
 */
export function shouldCaptureRevealedSecretRoomInlayApproachShot(
  state: RunState,
  dom: SpecialRoomApproachDomSnapshot,
): boolean {
  if (
    state == null ||
    (state.floor !== 2 && state.floor !== 4 && state.floor !== 5) ||
    state.secretRoomMode !== true
  ) {
    return false;
  }
  const ctx = resolveUnobstructedInlayExploreContext(state, dom);
  if (ctx === null) {
    return false;
  }
  const { dungeon, isVisibleApproachPos } = ctx;
  if (!Array.isArray(dungeon.secretRooms)) {
    return false;
  }
  for (const room of dungeon.secretRooms) {
    if (room != null && room.revealed === true && room.claimed !== true) {
      const idx = isVisibleApproachPos(room.pos);
      if (idx !== null && isWalkableSecretAnchorTile(dungeon.tiles, idx)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Flags mixed `screenshotsEnabled=true` vs `false` across a set of runs compared side-by-side
 * for performance metrics (Chromium PNG capture readback adds compositor/GC overhead).
 */
export function validateCrossRunPerfComparability(
  runs: ReadonlyArray<{
    readonly runLabel: string;
    readonly screenshotsEnabled: boolean;
    readonly floors?: number;
    readonly rendererMode?: 'hardware-gpu' | 'software-60hz';
  }>,
  scopeLabel: string,
): readonly string[] {
  const errors: string[] = [];
  const invalidFloorRuns = runs.filter(
    (r) =>
      r.floors !== undefined &&
      (!Number.isInteger(r.floors) || r.floors <= 0),
  );
  for (const r of invalidFloorRuns) {
    errors.push(`${scopeLabel}: ${r.runLabel} has invalid floors=${String(r.floors)}`);
  }
  if (runs.length < 2) {
    return errors;
  }
  const withShots = runs.filter((r) => r.screenshotsEnabled);
  const withoutShots = runs.filter((r) => !r.screenshotsEnabled);
  if (withShots.length > 0 && withoutShots.length > 0) {
    errors.push(
      `${scopeLabel}: mixed screenshotsEnabled runs ([ON: ${withShots.map((r) => r.runLabel).join(', ')}] vs [OFF: ${withoutShots.map((r) => r.runLabel).join(', ')}]) — separate clean perf benchmarks from screenshot capture runs`,
    );
  }
  const validFloorRuns = runs.filter(
    (r) => typeof r.floors === 'number' && Number.isInteger(r.floors) && r.floors > 0,
  );
  const missingFloorRuns = runs.filter((r) => r.floors === undefined);
  const distinctFloors = new Set(validFloorRuns.map((r) => r.floors as number));
  if (distinctFloors.size >= 2 || (validFloorRuns.length > 0 && missingFloorRuns.length > 0)) {
    errors.push(
      `${scopeLabel}: mixed floor targets ([${[...distinctFloors].sort((a, b) => a - b).join(', ')}]${missingFloorRuns.length > 0 ? `, missing: ${missingFloorRuns.map((r) => r.runLabel).join(', ')}` : ''}) — cannot compare runs with different floor counts`,
    );
  }
  const definedRendererRuns = runs.filter((r) => r.rendererMode !== undefined);
  const missingRendererRuns = runs.filter((r) => r.rendererMode === undefined);
  const distinctRenderers = new Set(definedRendererRuns.map((r) => r.rendererMode as string));
  if (
    distinctRenderers.size >= 2 ||
    (definedRendererRuns.length > 0 && missingRendererRuns.length > 0)
  ) {
    errors.push(
      `${scopeLabel}: mixed renderer modes ([${[...distinctRenderers].sort().join(', ')}]${missingRendererRuns.length > 0 ? `, missing: ${missingRendererRuns.map((r) => r.runLabel).join(', ')}` : ''}) — cannot compare runs across different renderer modes`,
    );
  }
  return errors;
}

/**
 * Returns true iff the shadow run is in clean explore phase with no active blocking modal
 * (shrine offer, elite/boss battle reward offer, sanctuary, vault, altar, or elite trial) open over `.nc-save-pill`.
 */
export function canTriggerMidRunReload(state: PendingExploreOfferState): boolean {
  return state.phase === 'explore' && !hasActivePendingExploreOffer(state);
}

/**
 * Validates non-battle frame pacing & main-thread LongTask budgets for a completed run.
 * - Any main-thread gameplay LongTask (>50ms) fails at ALL refresh rates.
 * - At canonical >=50Hz, any gameplay frame >50ms fails.
 * - At low-Hz (<50Hz), any gameplay frame > max(50, medianMs * 2.5) fails.
 * - Propagates any cross-reload `segmentHzDriftWarning`.
 * - When `reloadSegments` is provided, inspects `preReload` and `postReload` independently
 *   (catching 0-frame/0Hz segments, per-segment LongTasks, and canonical stalls hidden behind
 *   a low-Hz sibling segment).
 */
/**
 * [R65] Hard post-battle outro DOM hygiene guard (`[R155-Play-4]`/`[R158-Play-2]`/`[R163-6]`):
 * ONLY fires when `dom.battleOutroActive === true` (zero first-frame race false positive) and
 * rejects any lingering visible `.nc-battle-actions`, `[Tab]` target button, battle action hint,
 * or visible enabled `.nc-battle-action-btn` during post-battle outro.
 */
export function collectBattleOutroDomViolations(dom: DomSnapshot, prefix: string): string[] {
  if (dom.battleOutroActive !== true) {
    return [];
  }
  const errs: string[] = [];
  if (dom.battleActionsVisible === true) {
    errs.push(`${prefix}unexpected visible .nc-battle-actions during battle outro ([R155-Play-4]/[R158-Play-2])`);
  }
  if (dom.battleTargetBtnVisible === true) {
    errs.push(`${prefix}unexpected visible .nc-battle-action-btn--target ([Tab]) during battle outro ([R163-6])`);
  }
  if (dom.battleActionHintVisible === true) {
    errs.push(`${prefix}unexpected visible .nc-battle-hint-pill during battle outro ([R163-6])`);
  }
  if ((dom.battleVisibleEnabledActionBtnCount ?? 0) > 0) {
    errs.push(
      `${prefix}unexpected ${String(dom.battleVisibleEnabledActionBtnCount)} visible enabled .nc-battle-action-btn during battle outro ([R155-Play-4])`,
    );
  }
  return errs;
}

export interface BattleOutroFastDismissWindow {
  readonly minElapsedMs: number;
  readonly maxElapsedMs: number;
  readonly maxDismissWaitMs: number;
  readonly baseOutroMs: number;
}

/**
 * [R74 / Core [R169-Play-Core-1]] Returns a race-free elapsed-time window during an active
 * battle outro where pressing `Space` or non-landmark `Enter` is guaranteed to clear the
 * confirm-guard beat (`220ms` normal / `os-reduced`, `140ms` `ui-reduced`) while ensuring
 * `maxElapsedMs + maxDismissWaitMs <= baseOutroMs - 80` so a broken/blocked dismiss can NEVER
 * fail-open via natural outro expiry (`740ms` / `560ms` / `420ms`).
 */
export function resolveBattleOutroFastDismissWindowMs(
  preset: MotionPreset,
): BattleOutroFastDismissWindow {
  const baseOutroMs = Math.round(
    computeBaseBattleOutroDurationSec(
      false,
      false,
      preset === 'ui-reduced',
      preset === 'os-reduced',
    ) * 1000,
  );
  if (preset === 'ui-reduced') {
    return { minElapsedMs: 170, maxElapsedMs: 230, maxDismissWaitMs: 110, baseOutroMs };
  }
  if (preset === 'os-reduced') {
    return { minElapsedMs: 250, maxElapsedMs: 340, maxDismissWaitMs: 130, baseOutroMs };
  }
  return { minElapsedMs: 250, maxElapsedMs: 430, maxDismissWaitMs: 150, baseOutroMs };
}

const MAX_OUTRO_ELIGIBLE_PARTY_SCAN = 64;
const MAX_OUTRO_ELIGIBLE_EVENTS_SCAN = 4096;
const MAX_OUTRO_ELIGIBLE_POI_SCAN = 512;
const MAX_OUTRO_ELIGIBLE_THEME_NODES = 64;
const MAX_OUTRO_ELIGIBLE_GRID_DIM = 128;

function isSafeRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readSafeIntPoint(raw: unknown): { readonly x: number; readonly y: number } | null {
  if (!isSafeRecordObject(raw)) {
    return null;
  }
  const x = raw.x;
  const y = raw.y;
  if (
    typeof x !== 'number' ||
    !Number.isSafeInteger(x) ||
    typeof y !== 'number' ||
    !Number.isSafeInteger(y)
  ) {
    return null;
  }
  return { x, y };
}

function readBoundedDenseArraySnapshot(raw: unknown, maxLen: number): unknown[] | null {
  if (!Array.isArray(raw)) {
    return null;
  }
  const len = raw.length;
  if (typeof len !== 'number' || !Number.isSafeInteger(len) || len < 0 || len > maxLen) {
    return null;
  }
  const out: unknown[] = [];
  for (let i = 0; i < len; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(raw, i)) {
      return null;
    }
    out.push(raw[i]);
  }
  return out;
}

function materializeInteractPoiList(
  raw: unknown,
  flagKey: 'claimed' | 'used' | 'opened' | 'resolved',
): Array<Record<string, unknown>> | null {
  const items = readBoundedDenseArraySnapshot(raw, MAX_OUTRO_ELIGIBLE_POI_SCAN);
  if (items === null) {
    return null;
  }
  const out: Array<Record<string, unknown>> = [];
  for (const item of items) {
    if (!isSafeRecordObject(item)) {
      return null;
    }
    const flag = item[flagKey];
    if (typeof flag !== 'boolean') {
      return null;
    }
    const pos = readSafeIntPoint(item.pos);
    if (pos === null) {
      return null;
    }
    out.push({ pos, [flagKey]: flag });
  }
  return out;
}

function materializeFloorThemeNodeList(
  raw: unknown,
): Array<{ readonly id: string; readonly state: string; readonly pos: { readonly x: number; readonly y: number } }> | null {
  const items = readBoundedDenseArraySnapshot(raw, MAX_OUTRO_ELIGIBLE_THEME_NODES);
  if (items === null) {
    return null;
  }
  const out: Array<{
    readonly id: string;
    readonly state: string;
    readonly pos: { readonly x: number; readonly y: number };
  }> = [];
  for (const item of items) {
    if (!isSafeRecordObject(item)) {
      return null;
    }
    const id = item.id;
    const state = item.state;
    const pos = readSafeIntPoint(item.pos);
    if (typeof id !== 'string' || id.length === 0 || typeof state !== 'string' || pos === null) {
      return null;
    }
    out.push({ id, state, pos });
  }
  return out;
}

/**
 * [R74 / Core [R169-Play-Core-1]] Fail-closed check determining whether a post-battle explore
 * shadow state is eligible to exercise in-place `Space` / non-landmark `Enter` battle-outro
 * dismiss without triggering a boss ceremony flush, modal interaction, or landmark interact.
 * Single-reads and validates every field inspected by `hasUsableExploreInteractTargetAtPlayer`
 * (preventing revoked sub-Proxies, dead parties, `fled`/`boss_defeated` exits, missing `dungeon`,
 * or sparse-array DoS from ever flipping `!hasUsableExploreInteractTargetAtPlayer` to `true`).
 */
export function isEligibleForBattleOutroFastDismiss(
  shadow: RunState | null | undefined,
  wasBossBattle = false,
): boolean {
  if (typeof wasBossBattle !== 'boolean' || wasBossBattle) {
    return false;
  }
  try {
    if (!isSafeRecordObject(shadow)) {
      return false;
    }
    if (shadow.phase !== 'explore') {
      return false;
    }
    const battle = shadow.battle;
    if (battle !== null && battle !== undefined) {
      return false;
    }
    if (
      shadow.pendingBattleReward != null ||
      shadow.pendingShrineOffer != null ||
      shadow.pendingSanctuaryId != null ||
      shadow.pendingVaultId != null ||
      shadow.pendingAltarId != null ||
      shadow.pendingEliteTrialId != null
    ) {
      return false;
    }
    const battleRewardMode = shadow.battleRewardMode;
    const sanctuaryMode = shadow.sanctuaryMode;
    const vaultMode = shadow.vaultMode;
    const altarMode = shadow.altarMode;
    const eliteTrialMode = shadow.eliteTrialMode;
    const secretRoomMode = shadow.secretRoomMode;
    const floorThemeMode = shadow.floorThemeMode;
    for (const flag of [
      battleRewardMode,
      sanctuaryMode,
      vaultMode,
      altarMode,
      eliteTrialMode,
      secretRoomMode,
      floorThemeMode,
    ]) {
      if (flag !== undefined && typeof flag !== 'boolean') {
        return false;
      }
    }

    // Validate living party member (never let dead/corrupted party fail-open through `!hasUsable...`)
    const rawParty = shadow.party;
    if (!isSafeRecordObject(rawParty)) {
      return false;
    }
    const rawMembers = readBoundedDenseArraySnapshot(rawParty.members, MAX_OUTRO_ELIGIBLE_PARTY_SCAN);
    if (rawMembers === null || rawMembers.length === 0) {
      return false;
    }
    const cleanMembers: Array<{ readonly hp: number }> = [];
    let hasLivingMember = false;
    for (const member of rawMembers) {
      if (!isSafeRecordObject(member)) {
        return false;
      }
      const hp = member.hp;
      if (typeof hp !== 'number' || !Number.isFinite(hp)) {
        return false;
      }
      if (hp > 0) {
        hasLivingMember = true;
      }
      cleanMembers.push({ hp });
    }
    if (!hasLivingMember) {
      return false;
    }

    // Exclude fled exits (ExploreScene sets keepOutro=false) and boss_defeated exits
    const rawLastEvents = shadow.lastEvents;
    if (rawLastEvents !== undefined) {
      const eventItems = readBoundedDenseArraySnapshot(rawLastEvents, MAX_OUTRO_ELIGIBLE_EVENTS_SCAN);
      if (eventItems === null) {
        return false;
      }
      for (const ev of eventItems) {
        if (!isSafeRecordObject(ev)) {
          return false;
        }
        const evType = ev.type;
        if (typeof evType !== 'string' || evType === 'fled' || evType === 'boss_defeated') {
          return false;
        }
      }
    }

    // Validate & single-read dungeon + every landmark collection touched by hasUsableExploreInteractTargetAtPlayer
    const rawDungeon = shadow.dungeon;
    if (!isSafeRecordObject(rawDungeon)) {
      return false;
    }
    const playerPos = readSafeIntPoint(rawDungeon.playerPos);
    if (playerPos === null) {
      return false;
    }
    const rawStairsPos = rawDungeon.stairsPos;
    let stairsPos: { readonly x: number; readonly y: number } | undefined;
    let stairsUnlocked: boolean | undefined;
    if (rawStairsPos != null) {
      const parsedStairs = readSafeIntPoint(rawStairsPos);
      if (parsedStairs === null) {
        return false;
      }
      const rawUnlocked = rawDungeon.stairsUnlocked;
      if (typeof rawUnlocked !== 'boolean') {
        return false;
      }
      stairsPos = parsedStairs;
      stairsUnlocked = rawUnlocked;
    }
    const shrines = materializeInteractPoiList(rawDungeon.shrines, 'claimed');
    if (shrines === null) {
      return false;
    }
    const sanctuaries =
      sanctuaryMode === true ? materializeInteractPoiList(rawDungeon.sanctuaries, 'used') : [];
    if (sanctuaries === null) {
      return false;
    }
    const vaults =
      vaultMode === true ? materializeInteractPoiList(rawDungeon.vaults, 'opened') : [];
    if (vaults === null) {
      return false;
    }
    const altars =
      altarMode === true ? materializeInteractPoiList(rawDungeon.altars, 'used') : [];
    if (altars === null) {
      return false;
    }
    const eliteTrials =
      eliteTrialMode === true
        ? materializeInteractPoiList(rawDungeon.eliteTrials, 'resolved')
        : [];
    if (eliteTrials === null) {
      return false;
    }

    let secretRooms: Array<Record<string, unknown>> = [];
    let gridWidth = 0;
    let gridHeight = 0;
    let tiles: string[] = [];
    if (secretRoomMode === true) {
      const rawSecretRooms = readBoundedDenseArraySnapshot(
        rawDungeon.secretRooms,
        MAX_OUTRO_ELIGIBLE_POI_SCAN,
      );
      if (rawSecretRooms === null) {
        return false;
      }
      for (const room of rawSecretRooms) {
        if (!isSafeRecordObject(room)) {
          return false;
        }
        const id = room.id;
        const kind = room.kind;
        const revealed = room.revealed;
        const claimed = room.claimed;
        const pos = readSafeIntPoint(room.pos);
        const crackedWallPos = readSafeIntPoint(room.crackedWallPos);
        if (
          typeof id !== 'string' ||
          id.trim().length === 0 ||
          (kind !== 'relic_cache' && kind !== 'shrine_alcove' && kind !== 'lore_vault') ||
          typeof revealed !== 'boolean' ||
          typeof claimed !== 'boolean' ||
          pos === null ||
          crackedWallPos === null
        ) {
          return false;
        }
        secretRooms.push({ id, kind, revealed, claimed, pos, crackedWallPos });
      }
      const rawW = rawDungeon.width;
      const rawH = rawDungeon.height;
      if (
        typeof rawW !== 'number' ||
        !Number.isSafeInteger(rawW) ||
        rawW < 3 ||
        rawW > MAX_OUTRO_ELIGIBLE_GRID_DIM ||
        typeof rawH !== 'number' ||
        !Number.isSafeInteger(rawH) ||
        rawH < 3 ||
        rawH > MAX_OUTRO_ELIGIBLE_GRID_DIM
      ) {
        return false;
      }
      const expectedCells = rawW * rawH;
      const rawTiles = readBoundedDenseArraySnapshot(rawDungeon.tiles, expectedCells);
      if (rawTiles === null || rawTiles.length !== expectedCells) {
        return false;
      }
      for (const cell of rawTiles) {
        if (typeof cell !== 'string') {
          return false;
        }
        tiles.push(cell);
      }
      gridWidth = rawW;
      gridHeight = rawH;
    }

    let cleanFloorTheme: Record<string, unknown> | undefined;
    if (floorThemeMode === true) {
      const rawTheme = shadow.floorTheme;
      if (!isSafeRecordObject(rawTheme)) {
        return false;
      }
      const ruleId = rawTheme.ruleId;
      if (typeof ruleId !== 'string' || ruleId.length === 0) {
        return false;
      }
      if (ruleId === 'standard_lantern') {
        const hearths =
          rawTheme.courtyardHearths === undefined
            ? []
            : materializeFloorThemeNodeList(rawTheme.courtyardHearths);
        if (hearths === null) {
          return false;
        }
        cleanFloorTheme = { ruleId, courtyardHearths: hearths };
      } else if (ruleId === 'stele_mist') {
        const braziers =
          rawTheme.steleBraziers === undefined
            ? []
            : materializeFloorThemeNodeList(rawTheme.steleBraziers);
        if (braziers === null) {
          return false;
        }
        cleanFloorTheme = { ruleId, steleBraziers: braziers };
      } else {
        cleanFloorTheme = { ruleId };
      }
    }

    const cleanSnapshot = {
      phase: 'explore' as const,
      battle: null,
      party: { members: cleanMembers },
      pendingShrineOffer: null,
      pendingBattleReward: null,
      pendingSanctuaryId: null,
      pendingVaultId: null,
      pendingAltarId: null,
      pendingEliteTrialId: null,
      battleRewardMode: battleRewardMode === true,
      sanctuaryMode: sanctuaryMode === true,
      vaultMode: vaultMode === true,
      altarMode: altarMode === true,
      eliteTrialMode: eliteTrialMode === true,
      secretRoomMode: secretRoomMode === true,
      floorThemeMode: floorThemeMode === true,
      ...(cleanFloorTheme !== undefined ? { floorTheme: cleanFloorTheme } : {}),
      dungeon: {
        playerPos,
        ...(stairsPos !== undefined ? { stairsPos, stairsUnlocked } : {}),
        shrines,
        sanctuaries,
        vaults,
        altars,
        eliteTrials,
        secretRooms,
        width: gridWidth,
        height: gridHeight,
        tiles,
      },
    };
    if (hasActivePendingExploreOffer(cleanSnapshot as unknown as PendingExploreOfferState)) {
      return false;
    }
    return !hasUsableExploreInteractTargetAtPlayer(cleanSnapshot as unknown as RunState);
  } catch {
    return false;
  }
}

const REQUIRED_BLOCKING_DOM_MODAL_FIELDS = [
  'baseCampOpen',
  'shrineOpen',
  'sanctuaryOpen',
  'pactReplaceOpen',
  'settlementOpen',
] as const;

const OPTIONAL_BLOCKING_DOM_MODAL_FIELDS = [
  'vaultOpen',
  'altarOpen',
  'eliteTrialOpen',
] as const;

function hasOpenBlockingDomModal(dom: DomSnapshot): boolean {
  try {
    if (!isSafeRecordObject(dom)) {
      return true;
    }
    for (const field of REQUIRED_BLOCKING_DOM_MODAL_FIELDS) {
      if (dom[field] !== false) {
        return true;
      }
    }
    for (const field of OPTIONAL_BLOCKING_DOM_MODAL_FIELDS) {
      const val = dom[field];
      if (val !== undefined && val !== false) {
        return true;
      }
    }
    return false;
  } catch {
    return true;
  }
}

/**
 * [R74 / Core [R169-Play-Core-1]] Validates that pressing `Space` or non-landmark `Enter` during
 * an active battle outro dismissed the outro in place with 0 explore ticks consumed, unchanged
 * floor/steps/coords, zero blocking DOM modals opened, and preserved the victory/pact whisper
 * verbatim (never overwritten by wait / empty-interact whispers).
 */
export function evaluateBattleOutroFastDismissProbe(input: {
  readonly key: 'Space' | 'Enter';
  readonly beforeDom: DomSnapshot;
  readonly afterDom: DomSnapshot;
  readonly prefix: string;
  readonly expectedCoords?: { readonly x: number; readonly y: number };
}): string[] {
  let prefix = '';
  try {
    if (!isSafeRecordObject(input)) {
      return ['[R169-Play-Core-1] unreadable battle-outro dismiss probe input'];
    }
    prefix = safeString(input.prefix);
  } catch {
    return ['[R169-Play-Core-1] unreadable battle-outro dismiss probe input'];
  }

  const errs: string[] = [];
  try {
    const rawKey: unknown = input.key;
    const keyLabel = safeString(rawKey);
    if (rawKey !== 'Space' && rawKey !== 'Enter') {
      errs.push(`${prefix}[R169-Play-Core-1] invalid battle-outro dismiss key (${keyLabel})`);
    }
    const beforeDom = input.beforeDom;
    const afterDom = input.afterDom;
    if (!isSafeRecordObject(beforeDom) || !isSafeRecordObject(afterDom)) {
      errs.push(`${prefix}[R169-Play-Core-1] unreadable battle-outro dismiss DOM snapshot`);
      return errs;
    }

    const beforeOutroActive = beforeDom.battleOutroActive;
    const beforeMinimapHidden = beforeDom.minimapHidden;
    if (beforeOutroActive !== true || beforeMinimapHidden !== true) {
      errs.push(
        `${prefix}[R169-Play-Core-1] ${keyLabel} probe invoked outside active battle outro (before battleOutroActive=${safeString(beforeOutroActive)}, minimapHidden=${safeString(beforeMinimapHidden)})`,
      );
    }

    const afterMinimapHidden = afterDom.minimapHidden;
    const afterBindingBarVisible = afterDom.bindingBarVisible;
    const afterOutroActive = afterDom.battleOutroActive;
    if (
      afterMinimapHidden !== false ||
      afterBindingBarVisible !== false ||
      afterOutroActive !== false
    ) {
      errs.push(
        `${prefix}[R169-Play-Core-1] ${keyLabel} failed to dismiss battle outro in place (minimapHidden=${safeString(afterMinimapHidden)}, bindingBarVisible=${safeString(afterBindingBarVisible)}, battleOutroActive=${safeString(afterOutroActive)})`,
      );
    }

    const rawBeforeWhisper = beforeDom.whisperText;
    const rawAfterWhisper = afterDom.whisperText;
    if (typeof rawBeforeWhisper !== 'string' || typeof rawAfterWhisper !== 'string') {
      errs.push(
        `${prefix}[R169-Play-Core-1] ${keyLabel} missing whisperText snapshot (${safeString(rawBeforeWhisper)} -> ${safeString(rawAfterWhisper)})`,
      );
    } else {
      const beforeWhisper = rawBeforeWhisper.trim();
      const afterWhisper = rawAfterWhisper.trim();
      if (afterWhisper !== beforeWhisper) {
        errs.push(
          `${prefix}[R169-Play-Core-1] ${keyLabel} during battle outro overwrote victory/pact whisper (${JSON.stringify(beforeWhisper)} -> ${JSON.stringify(afterWhisper)})`,
        );
      }
    }

    const beforeTick = beforeDom.whisperTick;
    const afterTick = afterDom.whisperTick;
    const beforeTickValid =
      beforeTick === null ||
      beforeTick === undefined ||
      (typeof beforeTick === 'number' && Number.isFinite(beforeTick));
    const afterTickValid =
      afterTick === null ||
      afterTick === undefined ||
      (typeof afterTick === 'number' && Number.isFinite(afterTick));
    if (!beforeTickValid || !afterTickValid) {
      errs.push(
        `${prefix}[R169-Play-Core-1] ${keyLabel} unreadable whisperTick (${safeString(beforeTick)} -> ${safeString(afterTick)})`,
      );
    } else if (
      (typeof beforeTick === 'number' || typeof afterTick === 'number') &&
      afterTick !== beforeTick
    ) {
      errs.push(
        `${prefix}[R169-Play-Core-1] ${keyLabel} during battle outro advanced whisperTick (${safeString(beforeTick)} -> ${safeString(afterTick)})`,
      );
    }

    for (const field of ['floor', 'stepCount'] as const) {
      const beforeVal = beforeDom[field];
      const afterVal = afterDom[field];
      if (
        typeof beforeVal !== 'number' ||
        !Number.isSafeInteger(beforeVal) ||
        typeof afterVal !== 'number' ||
        !Number.isSafeInteger(afterVal)
      ) {
        errs.push(
          `${prefix}[R169-Play-Core-1] ${keyLabel} unreadable ${field} (${safeString(beforeVal)} -> ${safeString(afterVal)})`,
        );
      } else if (afterVal !== beforeVal) {
        errs.push(
          `${prefix}[R169-Play-Core-1] ${keyLabel} during battle outro mutated ${field} (${String(beforeVal)} -> ${String(afterVal)})`,
        );
      }
    }

    // `.nc-minimap-coord` is skipped by `src/ui/hud.ts` while `hideMinimapPanel === true`, so when
    // a player walks 1 tile directly into an encounter, `beforeDom.playerX/Y` holds the stale
    // pre-battle coord until outro dismiss unhides the minimap. When `expectedCoords` is supplied
    // (live shadow `dungeon.playerPos`), verify `afterDom` matches the exact expected tile;
    // otherwise fall back to strict `beforeDom === afterDom` equality.
    const rawExpectedCoords = input.expectedCoords;
    if (rawExpectedCoords !== undefined) {
      const parsedCoords = readSafeIntPoint(rawExpectedCoords);
      if (parsedCoords === null) {
        errs.push(`${prefix}[R169-Play-Core-1] ${keyLabel} unreadable expectedCoords`);
      } else {
        const afterX = afterDom.playerX;
        const afterY = afterDom.playerY;
        if (
          typeof afterX !== 'number' ||
          !Number.isSafeInteger(afterX) ||
          typeof afterY !== 'number' ||
          !Number.isSafeInteger(afterY)
        ) {
          errs.push(
            `${prefix}[R169-Play-Core-1] ${keyLabel} unreadable after playerCoords (${safeString(afterX)}, ${safeString(afterY)})`,
          );
        } else if (afterX !== parsedCoords.x || afterY !== parsedCoords.y) {
          errs.push(
            `${prefix}[R169-Play-Core-1] ${keyLabel} during battle outro shifted playerCoords (${String(afterX)}, ${String(afterY)} != expected ${String(parsedCoords.x)}, ${String(parsedCoords.y)})`,
          );
        }
      }
    } else {
      for (const field of ['playerX', 'playerY'] as const) {
        const beforeVal = beforeDom[field];
        const afterVal = afterDom[field];
        if (
          typeof beforeVal !== 'number' ||
          !Number.isSafeInteger(beforeVal) ||
          typeof afterVal !== 'number' ||
          !Number.isSafeInteger(afterVal)
        ) {
          errs.push(
            `${prefix}[R169-Play-Core-1] ${keyLabel} unreadable ${field} (${safeString(beforeVal)} -> ${safeString(afterVal)})`,
          );
        } else if (afterVal !== beforeVal) {
          errs.push(
            `${prefix}[R169-Play-Core-1] ${keyLabel} during battle outro mutated ${field} (${String(beforeVal)} -> ${String(afterVal)})`,
          );
        }
      }
    }

    for (const [stage, dom] of [
      ['before', beforeDom],
      ['after', afterDom],
    ] as const) {
      for (const field of REQUIRED_BLOCKING_DOM_MODAL_FIELDS) {
        const val = dom[field];
        if (val !== false) {
          errs.push(
            `${prefix}[R169-Play-Core-1] ${keyLabel} unexpected blocking modal ${field}=${safeString(val)} (${stage})`,
          );
        }
      }
      for (const field of OPTIONAL_BLOCKING_DOM_MODAL_FIELDS) {
        const val = dom[field];
        if (val !== undefined && val !== false) {
          errs.push(
            `${prefix}[R169-Play-Core-1] ${keyLabel} unexpected blocking modal ${field}=${safeString(val)} (${stage})`,
          );
        }
      }
    }

    return errs;
  } catch {
    return [`${prefix}[R169-Play-Core-1] unreadable battle-outro dismiss probe input`];
  }
}

/**
 * [R74 / Core [R169-Play-Core-1]] Fail-closed completeness gate preventing silent skip on `shots=ON`
 * runs: whenever at least one eligible post-battle outro occurred (at canonical >=40Hz, non-fled,
 * non-boss, non-modal, non-landmark), `verifiedKeys` MUST cover `Math.min(2, eligibleCount)`
 * distinct keys from `['Space', 'Enter']`.
 */
export function collectUnverifiedBattleOutroFastDismissErrors(
  runLabel: string,
  verifiedKeys: readonly ('Space' | 'Enter')[] | null | undefined,
  opts: {
    readonly screenshotsEnabled: boolean;
    readonly eligibleCount: number;
    readonly outcome: PlaythroughSummary['outcome'];
  },
): readonly string[] {
  const safeRunLabel = safeString(runLabel);
  try {
    if (!isSafeRecordObject(opts)) {
      return [`[${safeRunLabel}/battle-outro-dismiss] [R169-Play-Core-1] unreadable verification options`];
    }
    const screenshotsEnabled = opts.screenshotsEnabled;
    if (typeof screenshotsEnabled !== 'boolean') {
      return [
        `[${safeRunLabel}/battle-outro-dismiss] [R169-Play-Core-1] invalid screenshotsEnabled=${safeString(screenshotsEnabled)}`,
      ];
    }
    if (!screenshotsEnabled) {
      return [];
    }
    const outcome = opts.outcome;
    if (outcome === 'desync_aborted') {
      return [];
    }
    const eligibleCount = opts.eligibleCount;
    if (typeof eligibleCount !== 'number' || !Number.isSafeInteger(eligibleCount) || eligibleCount < 0) {
      return [
        `[${safeRunLabel}/battle-outro-dismiss] [R169-Play-Core-1] invalid eligibleCount=${safeString(eligibleCount)}`,
      ];
    }
    if (eligibleCount === 0) {
      return [];
    }
    const rawVerified = readBoundedDenseArraySnapshot(verifiedKeys, 16);
    if (rawVerified === null) {
      return [
        `[${safeRunLabel}/battle-outro-dismiss] [R169-Play-Core-1] unreadable verifiedKeys across ${eligibleCount} eligible battle exit(s)`,
      ];
    }
    const distinctVerified = new Set<'Space' | 'Enter'>();
    for (const item of rawVerified) {
      if (item !== 'Space' && item !== 'Enter') {
        return [
          `[${safeRunLabel}/battle-outro-dismiss] [R169-Play-Core-1] invalid verified key entry (${safeString(item)})`,
        ];
      }
      distinctVerified.add(item);
    }
    const requiredCount = Math.min(2, eligibleCount);
    if (distinctVerified.size < requiredCount) {
      const missing = (['Space', 'Enter'] as const).filter((k) => !distinctVerified.has(k));
      return [
        `[${safeRunLabel}/battle-outro-dismiss] [R169-Play-Core-1] verified ${distinctVerified.size}/${requiredCount} battle-outro fast-dismiss key(s) across ${eligibleCount} eligible battle exit(s) (verified=[${[...distinctVerified].join(', ')}], missing=[${missing.join(', ')}])`,
      ];
    }
    return [];
  } catch {
    return [`[${safeRunLabel}/battle-outro-dismiss] [R169-Play-Core-1] unreadable verification input`];
  }
}

export function collectHardUiLayoutFailures(
  runLabel: string,
  warnings: readonly UiLayoutWarning[] | undefined,
): readonly string[] {
  if (!warnings || warnings.length === 0) {
    return [];
  }
  const failures: string[] = [];
  for (const w of warnings) {
    if (!isHardUiLayoutViolationKind(w.kind)) {
      continue;
    }
    failures.push(
      `${runLabel}: hard UI layout violation [${w.kind}] ${w.selector} (${w.axis}: ${w.maxScrollPx}px > ${w.minClientPx}px, ${w.count}x, first@${w.firstCheckpoint}${w.sampleText ? `, "${w.sampleText}"` : ''})`,
    );
  }
  return failures;
}

export const LIVE_BATTLE_POPOVER_SELECTORS = [
  '.nc-battle-log-drawer',
  '.nc-target-popover',
  '.nc-skill-popover',
  '.nc-pact-popover',
  '.nc-party-affix-popover',
  '.nc-relic-popover',
  '.nc-audio-mixer-popover',
] as const;

export type LiveBattlePopoverSelector = (typeof LIVE_BATTLE_POPOVER_SELECTORS)[number];

/**
 * Subset of `LIVE_BATTLE_POPOVER_SELECTORS` that MUST open unconditionally during any real battle
 * (`.nc-pact-popover`, `.nc-party-affix-popover`, and `.nc-relic-popover` are conditional on battle/party/relic state).
 */
export const REQUIRED_LIVE_BATTLE_POPOVER_SELECTORS = [
  '.nc-battle-log-drawer',
  '.nc-target-popover',
  '.nc-skill-popover',
  '.nc-audio-mixer-popover',
] as const satisfies readonly LiveBattlePopoverSelector[];

export function collectUnopenedRequiredBattlePopoverErrors(
  runLabel: string,
  pendingSelectors: ReadonlySet<LiveBattlePopoverSelector>,
  opts: {
    readonly screenshotsEnabled: boolean;
    readonly battlesEntered: number;
    readonly outcome: PlaythroughSummary['outcome'];
  },
): readonly string[] {
  if (!opts.screenshotsEnabled || opts.battlesEntered <= 0 || opts.outcome === 'desync_aborted') {
    return [];
  }
  const errors: string[] = [];
  for (const sel of REQUIRED_LIVE_BATTLE_POPOVER_SELECTORS) {
    if (pendingSelectors.has(sel)) {
      errors.push(
        `[${runLabel}/battle-popovers] Required live battle popover ${sel} never opened across ${opts.battlesEntered} battle(s)`,
      );
    }
  }
  return errors;
}

export interface LiveBattlePopoverInspectionResult {
  readonly openedSelectors: readonly LiveBattlePopoverSelector[];
  readonly samplesByCheckpoint: ReadonlyArray<{
    readonly checkpoint: string;
    readonly samples: readonly UiLayoutOverflowSample[];
  }>;
  readonly errors: readonly string[];
}

/**
 * Pure-presentation `shots=ON`-only live popover inspection pass (caller MUST wrap inside
 * `pausePerfRecording` / `resumePerfRecording`). Opens each pending battle/HUD popover using
 * zero-sim-mutation triggers (`KeyH`, `KeyT`, `.nc-skill-inspect-btn`, focus on
 * `.nc-battle-action-btn--pact` / `.nc-party-slot`, `.nc-audio-mixer-toggle`), runs
 * `readUiLayoutOverflows()`, and restores clean closed state via `Escape` + blur before returning.
 */
export async function inspectLiveBattlePopovers(
  page: CdpPage,
  pendingSelectors: ReadonlySet<LiveBattlePopoverSelector>,
): Promise<LiveBattlePopoverInspectionResult> {
  const openedSelectors: LiveBattlePopoverSelector[] = [];
  const samplesByCheckpoint: Array<{
    readonly checkpoint: string;
    readonly samples: readonly UiLayoutOverflowSample[];
  }> = [];
  const errors: string[] = [];
  if (pendingSelectors.size === 0) {
    return { openedSelectors, samplesByCheckpoint, errors };
  }

  const isVisible = async (selector: string): Promise<boolean> =>
    page.evaluate<boolean>(
      `(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        return Boolean(el && !el.hidden && !(typeof el.closest === 'function' && el.closest('[hidden]')));
      })()`,
    );

  const blurActive = async (): Promise<void> => {
    await page.evaluate<void>(
      `(() => {
        const active = document.activeElement;
        if (active && typeof active.blur === 'function') active.blur();
      })()`,
    );
  };

  const focusFirstMatching = async (selectors: readonly string[]): Promise<boolean> =>
    page.evaluate<boolean>(
      `(() => {
        const list = ${JSON.stringify(selectors)};
        for (let i = 0; i < list.length; i += 1) {
          const els = document.querySelectorAll(list[i]);
          for (let j = 0; j < els.length; j += 1) {
            const el = els[j];
            if (
              el &&
              !el.hidden &&
              !el.disabled &&
              !(typeof el.closest === 'function' && el.closest('[hidden]')) &&
              typeof el.focus === 'function'
            ) {
              el.focus({ preventScroll: true });
              return true;
            }
          }
        }
        return false;
      })()`,
    );

  const steps: ReadonlyArray<{
    readonly selector: LiveBattlePopoverSelector;
    readonly open: () => Promise<boolean>;
    readonly needsBlur: boolean;
  }> = [
    {
      selector: '.nc-battle-log-drawer',
      open: async () => {
        await page.pressKey('KeyH');
        return true;
      },
      needsBlur: false,
    },
    {
      selector: '.nc-target-popover',
      open: async () => {
        await page.pressKey('KeyT');
        return true;
      },
      needsBlur: false,
    },
    {
      selector: '.nc-skill-popover',
      open: async () => dispatchDirectDomClick(page, '.nc-skill-inspect-btn'),
      needsBlur: false,
    },
    {
      selector: '.nc-pact-popover',
      open: async () => focusFirstMatching(['.nc-battle-action-btn--pact']),
      needsBlur: true,
    },
    {
      selector: '.nc-party-affix-popover',
      open: async () =>
        focusFirstMatching([
          '.nc-party-slot:not(.nc-party-slot--empty):not(.nc-party-slot--active)',
          '.nc-party-slot:not(.nc-party-slot--empty)',
        ]),
      needsBlur: true,
    },
    {
      selector: '.nc-relic-popover',
      open: async () => dispatchDirectDomClick(page, '.nc-relic-slot'),
      needsBlur: true,
    },
    {
      selector: '.nc-audio-mixer-popover',
      open: async () => dispatchDirectDomClick(page, '.nc-audio-mixer-toggle'),
      needsBlur: true,
    },
  ];

  try {
    for (const step of steps) {
      if (!pendingSelectors.has(step.selector)) {
        continue;
      }
      const triggered = await step.open();
      if (!triggered) {
        continue;
      }
      await page.waitAnimationFrame();
      const visible = await isVisible(step.selector);
      if (visible) {
        openedSelectors.push(step.selector);
        const samples = await readUiLayoutOverflows(page);
        samplesByCheckpoint.push({
          checkpoint: `battle-popover:${step.selector}`,
          samples,
        });
      }
      await page.pressKey('Escape');
      await page.waitAnimationFrame();
      if (visible && (await isVisible(step.selector))) {
        errors.push(
          `battle-popover:${step.selector}: Escape failed to close popover cleanly`,
        );
        if (step.needsBlur) {
          await blurActive();
        }
        break;
      }
      if (step.needsBlur) {
        await blurActive();
      }
    }
  } finally {
    try {
      await page.pressKey('Escape');
      await blurActive();
      await page.waitAnimationFrame();
    } catch {
      // Ignore cleanup errors on closed/navigating page
    }
  }

  return { openedSelectors, samplesByCheckpoint, errors };
}

export const LIVE_BATTLE_POPOVER_DEEP_CHECKPOINTS = [
  'battle-log-filter',
  'target-multi-enemy-tabs',
  'target-overflow-keyboard-scroll',
  'pact-keyboard-toggle',
  'pact-overflow-keyboard-scroll',
  'relic-downside-ledger',
] as const;

export type LiveBattlePopoverDeepCheckpoint =
  (typeof LIVE_BATTLE_POPOVER_DEEP_CHECKPOINTS)[number];

export interface DeepLiveBattlePopoverInspectionResult {
  readonly completedCheckpoints: readonly LiveBattlePopoverDeepCheckpoint[];
  readonly failedCheckpoints: readonly LiveBattlePopoverDeepCheckpoint[];
  readonly samplesByCheckpoint: ReadonlyArray<{
    readonly checkpoint: string;
    readonly samples: readonly UiLayoutOverflowSample[];
  }>;
  readonly errors: readonly string[];
}

const RELIC_DEF_BY_ID = new Map(CONTENT_PACK.relics.map((r) => [r.id, r] as const));
const NO_DOWNSIDE_RELIC_MARKERS: ReadonlySet<string> = new Set([
  '无',
  '无代价',
  '无额外代价',
  '暂无',
  '暂无代价',
  '无负效',
  '无负面效果',
  '无副作用',
  '—',
  '-',
  'none',
  'n/a',
]);

export function hasActiveDownsideRelicInShadow(shadow: RunState): boolean {
  const relics = Array.isArray(shadow?.relics) ? shadow.relics : [];
  for (const inst of relics) {
    if (!inst || !inst.active) continue;
    const def = RELIC_DEF_BY_ID.get(inst.id);
    if (!def) continue;
    const chargesNum =
      typeof inst.charges === 'number' && Number.isFinite(inst.charges)
        ? Math.max(0, Math.floor(inst.charges))
        : 0;
    const hasMaxCharges = typeof inst.maxCharges === 'number' && Number.isFinite(inst.maxCharges);
    const effectiveCharges = hasMaxCharges ? chargesNum : chargesNum > 0 ? chargesNum : null;
    if (effectiveCharges !== null && effectiveCharges <= 0) continue;
    const raw = typeof def.downsideSummary === 'string' ? def.downsideSummary.trim() : '';
    if (raw.length > 0 && !NO_DOWNSIDE_RELIC_MARKERS.has(raw.toLowerCase())) {
      return true;
    }
  }
  return false;
}

export function resolveBattleTargetPactUnlockState(
  battle: RunState['battle'] | null | undefined,
  selectedTargetIndex?: number,
): { readonly unlocked: boolean; readonly targetUid: string | null } {
  // [AUD-11G-7] Single-read snapshot with fail-closed try/catch so hostile/flipping getters
  // on battle.enemies, battle.pactTargetUid, enemy.{hp,uid}, or bossState cannot throw or drift.
  if (battle == null || typeof battle !== 'object') {
    return { unlocked: false, targetUid: null };
  }
  let rawEnemies: unknown;
  try {
    rawEnemies = battle.enemies;
  } catch {
    return { unlocked: false, targetUid: null };
  }
  if (!Array.isArray(rawEnemies) || rawEnemies.length === 0) {
    return { unlocked: false, targetUid: null };
  }
  interface EnemyPactSnapshot {
    readonly living: boolean;
    readonly uid: string;
    readonly trimmedUid: string;
  }
  const MAX_BATTLE_ENEMIES_SNAPSHOT = 64;
  const enemyLen = Math.min(rawEnemies.length, MAX_BATTLE_ENEMIES_SNAPSHOT);
  const snapshots: Array<EnemyPactSnapshot | null> = new Array(enemyLen);
  for (let i = 0; i < enemyLen; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(rawEnemies, i)) {
      snapshots[i] = null;
      continue;
    }
    let rawEnemy: unknown;
    try {
      rawEnemy = rawEnemies[i];
    } catch {
      snapshots[i] = null;
      continue;
    }
    if (rawEnemy == null || typeof rawEnemy !== 'object') {
      snapshots[i] = null;
      continue;
    }
    let rawHp: unknown;
    let rawUid: unknown;
    try {
      rawHp = (rawEnemy as { readonly hp?: unknown }).hp;
    } catch {
      rawHp = Number.NaN;
    }
    const living = typeof rawHp === 'number' && Number.isFinite(rawHp) && rawHp > 0;
    if (!living) {
      snapshots[i] = { living: false, uid: '', trimmedUid: '' };
      continue;
    }
    try {
      rawUid = (rawEnemy as { readonly uid?: unknown }).uid;
    } catch {
      rawUid = '';
    }
    const uid = typeof rawUid === 'string' ? rawUid : '';
    snapshots[i] = { living: true, uid, trimmedUid: uid.trim() };
  }
  let rawPactUid: unknown;
  try {
    rawPactUid = battle.pactTargetUid;
  } catch {
    rawPactUid = null;
  }
  const explicitPactUid =
    typeof rawPactUid === 'string' && rawPactUid.trim().length > 0 ? rawPactUid : null;
  // Mirrors src/ui/liveAdapter.ts:21405-21428 & ExploreScene.ts:11236-11240:
  // selectedTargetIndex (living finite hp) -> battle.pactTargetUid (non-blank living) -> first living enemy.
  const indexedSnap =
    selectedTargetIndex !== undefined &&
    Number.isInteger(selectedTargetIndex) &&
    selectedTargetIndex >= 0 &&
    selectedTargetIndex < snapshots.length
      ? (snapshots[selectedTargetIndex] ?? null)
      : null;
  let target: EnemyPactSnapshot | null = indexedSnap !== null && indexedSnap.living ? indexedSnap : null;
  if (target === null && explicitPactUid !== null) {
    for (let i = 0; i < snapshots.length; i += 1) {
      const snap = snapshots[i] ?? null;
      if (snap !== null && snap.living && snap.uid === explicitPactUid) {
        target = snap;
        break;
      }
    }
  }
  if (target === null) {
    for (let i = 0; i < snapshots.length; i += 1) {
      const snap = snapshots[i] ?? null;
      if (snap !== null && snap.living) {
        target = snap;
        break;
      }
    }
  }
  if (target === null) {
    return { unlocked: false, targetUid: null };
  }
  let rawBossState: unknown;
  try {
    rawBossState = battle.bossState;
  } catch {
    rawBossState = null;
  }
  let bossPhaseLocked = false;
  if (
    rawBossState != null &&
    typeof rawBossState === 'object' &&
    !Array.isArray(rawBossState) &&
    target.trimmedUid.length > 0
  ) {
    let rawBossUid: unknown;
    let rawPhase: unknown;
    let rawMaxPhases: unknown;
    try {
      rawBossUid = (rawBossState as { readonly bossUid?: unknown }).bossUid;
      rawPhase = (rawBossState as { readonly phase?: unknown }).phase;
      rawMaxPhases = (rawBossState as { readonly maxPhases?: unknown }).maxPhases;
    } catch {
      rawBossUid = '';
      rawPhase = Number.NaN;
      rawMaxPhases = Number.NaN;
    }
    const bossUid = typeof rawBossUid === 'string' ? rawBossUid : '';
    // Mirrors src/sim/boss/mechanics.ts isBossPhaseLockedForPact & src/ui/liveAdapter.ts:
    // requires non-blank bossUid + exact untrimmed equality (`bossUid === target.uid`)
    // without violating tests/sim-core.test.ts's no-deep-sim-import architecture boundary.
    bossPhaseLocked =
      bossUid.trim().length > 0 &&
      bossUid === target.uid &&
      typeof rawPhase === 'number' &&
      Number.isFinite(rawPhase) &&
      typeof rawMaxPhases === 'number' &&
      Number.isFinite(rawMaxPhases) &&
      rawPhase < rawMaxPhases;
  }
  return {
    unlocked: !bossPhaseLocked,
    targetUid: target.trimmedUid.length > 0 ? target.uid : null,
  };
}

export function resolveEligibleDeepBattlePopoverCheckpoints(
  pendingCheckpoints: ReadonlySet<LiveBattlePopoverDeepCheckpoint>,
  context: {
    readonly battleTurn: number;
    readonly livingEnemies: number;
    readonly allowRelicLedgerCheck: boolean;
    readonly isBoss: boolean;
    readonly bossPactUnlocked?: boolean;
    readonly pactOverflowAlreadyProbedThisBoss?: boolean;
  },
): Set<LiveBattlePopoverDeepCheckpoint> {
  const eligible = new Set<LiveBattlePopoverDeepCheckpoint>();
  if (pendingCheckpoints.has('battle-log-filter') && context.battleTurn >= 2) {
    eligible.add('battle-log-filter');
  }
  if (pendingCheckpoints.has('target-multi-enemy-tabs') && context.livingEnemies >= 2) {
    eligible.add('target-multi-enemy-tabs');
  }
  if (context.isBoss && pendingCheckpoints.has('target-overflow-keyboard-scroll')) {
    eligible.add('target-overflow-keyboard-scroll');
  }
  if (pendingCheckpoints.has('pact-keyboard-toggle')) {
    eligible.add('pact-keyboard-toggle');
  }
  if (
    context.isBoss &&
    context.bossPactUnlocked !== false &&
    context.pactOverflowAlreadyProbedThisBoss !== true &&
    pendingCheckpoints.has('pact-overflow-keyboard-scroll')
  ) {
    eligible.add('pact-overflow-keyboard-scroll');
  }
  if (context.allowRelicLedgerCheck && pendingCheckpoints.has('relic-downside-ledger')) {
    eligible.add('relic-downside-ledger');
  }
  return eligible;
}

export async function inspectDeepLiveBattlePopovers(
  page: CdpPage,
  pendingCheckpoints: ReadonlySet<LiveBattlePopoverDeepCheckpoint>,
  context: {
    readonly battleTurn: number;
    readonly livingEnemies: number;
    readonly isBoss?: boolean;
    readonly hasActiveDownsideRelic?: boolean;
  },
): Promise<DeepLiveBattlePopoverInspectionResult> {
  const completedCheckpoints: LiveBattlePopoverDeepCheckpoint[] = [];
  const failedCheckpoints: LiveBattlePopoverDeepCheckpoint[] = [];
  const samplesByCheckpoint: Array<{
    readonly checkpoint: string;
    readonly samples: readonly UiLayoutOverflowSample[];
  }> = [];
  const errors: string[] = [];
  if (pendingCheckpoints.size === 0) {
    return { completedCheckpoints, failedCheckpoints, samplesByCheckpoint, errors };
  }

  const isVisible = async (selector: string): Promise<boolean> =>
    page.evaluate<boolean>(
      `(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el || el.hidden) return false;
        if (typeof el.closest === 'function' && el.closest('[hidden]')) return false;
        return true;
      })()`,
    );

  const blurActive = async (): Promise<void> => {
    await page.evaluate<void>(
      `(() => {
        const active = document.activeElement;
        if (active && typeof active.blur === 'function') {
          active.blur();
        }
      })()`,
    );
  };

  try {
    // 1. Populated [H] battle log drawer + `全部`/`关键` filter pill toggle (`974ec363`)
    if (pendingCheckpoints.has('battle-log-filter') && context.battleTurn >= 2) {
      let failed = false;
      let stuckOpen = false;
      await page.pressKey('KeyH');
      await page.waitAnimationFrame();
      if (!(await isVisible('.nc-battle-log-drawer'))) {
        failed = true;
        errors.push('battle-popover:.nc-battle-log-drawer:filtered: KeyH failed to open battle log drawer');
      } else {
        const clickedKey = await dispatchDirectDomClick(
          page,
          '.nc-battle-log-filter[data-log-filter="key"]',
        );
        if (!clickedKey) {
          failed = true;
          errors.push('battle-popover:.nc-battle-log-drawer:filtered: failed to click key filter pill');
        } else {
          await page.waitAnimationFrame();
          const keyActive = await page.evaluate<boolean>(
            `(() => {
              const btn = document.querySelector('.nc-battle-log-filter[data-log-filter="key"]');
              if (!btn) return false;
              return btn.getAttribute('aria-pressed') === 'true' && btn.classList.contains('nc-battle-log-filter--active');
            })()`,
          );
          if (!keyActive) {
            failed = true;
            errors.push('battle-popover:.nc-battle-log-drawer:filtered: key filter pill did not activate');
          } else {
            const samples = await readUiLayoutOverflows(page);
            samplesByCheckpoint.push({
              checkpoint: 'battle-popover:.nc-battle-log-drawer:filtered',
              samples,
            });
          }
          const clickedAll = await dispatchDirectDomClick(
            page,
            '.nc-battle-log-filter[data-log-filter="all"]',
          );
          if (!clickedAll) {
            failed = true;
            errors.push('battle-popover:.nc-battle-log-drawer:filtered: failed to click all filter pill to restore');
          } else {
            await page.waitAnimationFrame();
            const allActive = await page.evaluate<boolean>(
              `(() => {
                const btn = document.querySelector('.nc-battle-log-filter[data-log-filter="all"]');
                if (!btn) return false;
                return btn.getAttribute('aria-pressed') === 'true' && btn.classList.contains('nc-battle-log-filter--active');
              })()`,
            );
            if (!allActive) {
              failed = true;
              errors.push('battle-popover:.nc-battle-log-drawer:filtered: all filter pill did not restore active state');
            }
          }
        }
        await page.pressKey('Escape');
        await page.waitAnimationFrame();
        if (await isVisible('.nc-battle-log-drawer')) {
          failed = true;
          stuckOpen = true;
          errors.push('battle-popover:.nc-battle-log-drawer:filtered: Escape failed to close drawer');
        }
      }
      if (failed) {
        failedCheckpoints.push('battle-log-filter');
      } else {
        completedCheckpoints.push('battle-log-filter');
      }
      if (stuckOpen) {
        return { completedCheckpoints, failedCheckpoints, samplesByCheckpoint, errors };
      }
    }

    // 2. Multi-enemy [T] target inspector tabs (`>= 2` tabs) + body-focused ArrowRight nav (`e1987aa6` [R126-Play-1])
    if (pendingCheckpoints.has('target-multi-enemy-tabs') && context.livingEnemies >= 2) {
      let failed = false;
      let stuckOpen = false;
      await blurActive();
      await page.pressKey('KeyT');
      await page.waitAnimationFrame();
      if (!(await isVisible('.nc-target-popover'))) {
        failed = true;
        errors.push('battle-popover:.nc-target-popover:multi-enemy: KeyT failed to open target popover');
      } else {
        const tabInfo = await page.evaluate<{ readonly visible: boolean; readonly count: number; readonly activeIndex: number }>(
          `(() => {
            const tabsWrap = document.querySelector('.nc-target-pop-tabs');
            if (!tabsWrap || tabsWrap.hidden || (typeof tabsWrap.closest === 'function' && tabsWrap.closest('[hidden]'))) {
              return { visible: false, count: 0, activeIndex: -1 };
            }
            const tabs = Array.from(tabsWrap.querySelectorAll('.nc-target-pop-tab'));
            const activeIndex = tabs.findIndex(
              (t) => t.getAttribute('aria-selected') === 'true' && t.classList.contains('nc-target-pop-tab--active'),
            );
            return { visible: tabs.length >= 2, count: tabs.length, activeIndex };
          })()`,
        );
        if (!tabInfo || !tabInfo.visible || tabInfo.count < 2 || tabInfo.activeIndex < 0) {
          failed = true;
          errors.push(
            `battle-popover:.nc-target-popover:multi-enemy: expected >=2 visible target tabs with active aria-selected for ${context.livingEnemies} living enemies (got visible=${String(tabInfo?.visible)}, count=${String(tabInfo?.count)}, activeIndex=${String(tabInfo?.activeIndex)})`,
          );
        } else {
          const initialSamples = await readUiLayoutOverflows(page);
          samplesByCheckpoint.push({
            checkpoint: 'battle-popover:.nc-target-popover:multi-enemy',
            samples: initialSamples,
          });
          // Exercise body-focused [T] -> ArrowRight without artificially calling active.focus() (e1987aa6 [R126-Play-1])
          await page.pressKey('ArrowRight');
          await page.waitAnimationFrame();
          const nextActiveIndex = await page.evaluate<number>(
            `(() => {
              const tabs = Array.from(document.querySelectorAll('.nc-target-pop-tabs .nc-target-pop-tab'));
              return tabs.findIndex(
                (t) => t.getAttribute('aria-selected') === 'true' && t.classList.contains('nc-target-pop-tab--active'),
              );
            })()`,
          );
          if (nextActiveIndex < 0 || nextActiveIndex === tabInfo.activeIndex) {
            failed = true;
            errors.push(
              `battle-popover:.nc-target-popover:multi-enemy: ArrowRight did not advance active tab (before=${tabInfo.activeIndex}, after=${nextActiveIndex})`,
            );
          } else {
            const navSamples = await readUiLayoutOverflows(page);
            samplesByCheckpoint.push({
              checkpoint: 'battle-popover:.nc-target-popover:multi-enemy-nav',
              samples: navSamples,
            });
          }
        }
        await page.pressKey('Escape');
        await page.waitAnimationFrame();
        if (await isVisible('.nc-target-popover')) {
          failed = true;
          stuckOpen = true;
          errors.push('battle-popover:.nc-target-popover:multi-enemy: Escape failed to close popover');
        }
        await blurActive();
      }
      if (failed) {
        failedCheckpoints.push('target-multi-enemy-tabs');
      } else {
        completedCheckpoints.push('target-multi-enemy-tabs');
      }
      if (stuckOpen) {
        return { completedCheckpoints, failedCheckpoints, samplesByCheckpoint, errors };
      }
    }

    // 2b. Overflowing Boss [T] target inspector pure-keyboard vertical scroll (`d6a4e5f8` [R128-Play-1])
    if (pendingCheckpoints.has('target-overflow-keyboard-scroll') && context.isBoss === true) {
      let failed = false;
      let stuckOpen = false;
      let overflowed = false;
      await blurActive();
      await page.pressKey('KeyT');
      await page.waitAnimationFrame();
      if (!(await isVisible('.nc-target-popover'))) {
        failed = true;
        errors.push('battle-popover:.nc-target-popover:scrolled: KeyT failed to open target popover');
      } else {
        const readScrollState = async () =>
          page.evaluate<{
            readonly scrollHeight: number;
            readonly clientHeight: number;
            readonly scrollTop: number;
            readonly hasOverflowClass: boolean;
            readonly cueMounted: boolean;
            readonly cueVisible: boolean;
            readonly hasReachedClass: boolean;
          } | null>(
            `(() => {
              const el = document.querySelector('.nc-target-popover');
              if (!el || el.hidden || (typeof el.closest === 'function' && el.closest('[hidden]'))) return null;
              const cue = el.querySelector('.nc-target-pop-scroll-cue');
              const cueMounted = Boolean(
                cue && !cue.hidden && !(typeof cue.closest === 'function' && cue.closest('[hidden]')),
              );
              let cueVisible = cueMounted;
              if (cueVisible && cue && typeof window.getComputedStyle === 'function') {
                try {
                  const cs = window.getComputedStyle(cue);
                  const op = Number.parseFloat(String(cs?.opacity ?? '1'));
                  if (cs?.display === 'none' || cs?.visibility === 'hidden' || (Number.isFinite(op) && op <= 0)) {
                    cueVisible = false;
                  }
                } catch {
                  cueVisible = false;
                }
              }
              if (cueVisible && cue && typeof cue.getBoundingClientRect === 'function') {
                try {
                  const cr = cue.getBoundingClientRect();
                  const pr = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
                  const vpBottom = typeof window.innerHeight === 'number' && Number.isFinite(window.innerHeight) && window.innerHeight > 0 ? window.innerHeight : 0;
                  const topBound = pr && Number.isFinite(pr.top) ? Math.max(0, pr.top) : 0;
                  const bottomBound =
                    pr && Number.isFinite(pr.bottom) && pr.bottom > 0
                      ? vpBottom > 0
                        ? Math.min(pr.bottom, vpBottom)
                        : pr.bottom
                      : vpBottom;
                  if (
                    !cr ||
                    !Number.isFinite(cr.width) ||
                    cr.width <= 0 ||
                    !Number.isFinite(cr.height) ||
                    cr.height <= 0 ||
                    (bottomBound > 0 &&
                      (!Number.isFinite(cr.top) ||
                        cr.top >= bottomBound ||
                        !Number.isFinite(cr.bottom) ||
                        cr.bottom <= topBound))
                  ) {
                    cueVisible = false;
                  }
                } catch {
                  cueVisible = false;
                }
              }
              return {
                scrollHeight: Number(el.scrollHeight) || 0,
                clientHeight: Number(el.clientHeight) || 0,
                scrollTop: Number(el.scrollTop) || 0,
                hasOverflowClass: el.classList.contains('nc-target-popover--overflow'),
                cueMounted,
                cueVisible,
                hasReachedClass: Boolean(cue && cue.classList.contains('nc-target-pop-scroll-cue--reached')),
              };
            })()`,
          );
        let initState = await readScrollState();
        if (!initState) {
          failed = true;
          errors.push(
            'battle-popover:.nc-target-popover:scrolled: target popover became unavailable before scroll inspection',
          );
        } else {
          // Multi-foe Boss fight: if an add tab is initially locked and does not overflow,
          // cycle visible target tabs via BODY-focused ArrowRight to locate the overflowing Boss tab.
          if (!isPopoverOverflowing(initState.scrollHeight, initState.clientHeight)) {
            const visibleTabCount = await page.evaluate<number>(
              `(() => {
                const wrap = document.querySelector('.nc-target-popover .nc-target-pop-tabs');
                if (!wrap || wrap.hidden || (typeof wrap.closest === 'function' && wrap.closest('[hidden]'))) return 0;
                const tabs = Array.from(wrap.querySelectorAll('.nc-target-pop-tab'));
                return tabs.filter((t) => !t.hidden && !(typeof t.closest === 'function' && t.closest('[hidden]'))).length;
              })()`,
            );
            for (let scanIdx = 1; scanIdx < visibleTabCount; scanIdx += 1) {
              await page.pressKey('ArrowRight');
              await page.waitAnimationFrame();
              const candidate = await readScrollState();
              if (!candidate) {
                failed = true;
                errors.push(
                  'battle-popover:.nc-target-popover:scrolled: target popover became unavailable while cycling Boss tabs',
                );
                initState = null;
                break;
              }
              initState = candidate;
              if (isPopoverOverflowing(candidate.scrollHeight, candidate.clientHeight)) {
                break;
              }
            }
          }
          if (!failed && initState && isPopoverOverflowing(initState.scrollHeight, initState.clientHeight)) {
            overflowed = true;
            // [QA-R57-3] Sample layout BEFORE scrolling (scrollTop === 0, overflowing above bottom) so
            // probe.ts's hard `target_popover_overflow_cue_missing` CSS/rect guard runs live on overflowing popovers.
            const preScrollSamples = await readUiLayoutOverflows(page);
            samplesByCheckpoint.push({
              checkpoint: 'battle-popover:.nc-target-popover:overflow',
              samples: preScrollSamples,
            });
            if (
              initState.scrollTop > 2 ||
              !initState.hasOverflowClass ||
              !initState.cueVisible ||
              initState.hasReachedClass
            ) {
              failed = true;
              errors.push(
                `battle-popover:.nc-target-popover:scrolled: initial overflowing popover missing expected overflow cue state (overflow=${String(initState.hasOverflowClass)}, cueVisible=${String(initState.cueVisible)}, reached=${String(initState.hasReachedClass)}, scrollTop=${initState.scrollTop}, sh=${initState.scrollHeight}, ch=${initState.clientHeight})`,
              );
            } else {
              await page.pressKey('ArrowDown');
              await page.waitAnimationFrame();
              const afterDown = await readScrollState();
              if (!afterDown || afterDown.scrollTop <= initState.scrollTop) {
                failed = true;
                errors.push(
                  `battle-popover:.nc-target-popover:scrolled: BODY-focused ArrowDown did not scroll target popover (before=${initState.scrollTop}, after=${String(afterDown?.scrollTop)})`,
                );
              } else {
                let cur = afterDown;
                for (let stepIdx = 0; stepIdx < 6 && hasPopoverMoreBelow(cur.scrollHeight, cur.clientHeight, cur.scrollTop); stepIdx += 1) {
                  const prevTop = cur.scrollTop;
                  await page.pressKey('PageDown');
                  await page.waitAnimationFrame();
                  const next = await readScrollState();
                  if (!next || next.scrollTop <= prevTop) {
                    failed = true;
                    errors.push(
                      `battle-popover:.nc-target-popover:scrolled: PageDown stalled before bottom (prevTop=${prevTop}, nextTop=${String(next?.scrollTop)})`,
                    );
                    break;
                  }
                  cur = next;
                }
                if (!failed) {
                  if (hasPopoverMoreBelow(cur.scrollHeight, cur.clientHeight, cur.scrollTop)) {
                    failed = true;
                    errors.push(
                      `battle-popover:.nc-target-popover:scrolled: PageDown did not reach bottom (scrollTop=${cur.scrollTop}, clientH=${cur.clientHeight}, scrollH=${cur.scrollHeight})`,
                    );
                  } else if (!cur.cueMounted || !cur.hasReachedClass || cur.hasOverflowClass) {
                    failed = true;
                    errors.push(
                      `battle-popover:.nc-target-popover:scrolled: reaching bottom did not keep cue mounted / toggle --reached / clear --overflow (cueMounted=${String(cur.cueMounted)}, cueVisible=${String(cur.cueVisible)}, reached=${String(cur.hasReachedClass)}, overflow=${String(cur.hasOverflowClass)})`,
                    );
                  } else {
                    const scrolledSamples = await readUiLayoutOverflows(page);
                    samplesByCheckpoint.push({
                      checkpoint: 'battle-popover:.nc-target-popover:scrolled',
                      samples: scrolledSamples,
                    });
                    const bottomTop = cur.scrollTop;
                    await page.pressKey('PageUp');
                    await page.waitAnimationFrame();
                    const afterUp = await readScrollState();
                    if (!afterUp || afterUp.scrollTop >= bottomTop) {
                      failed = true;
                      errors.push(
                        `battle-popover:.nc-target-popover:scrolled: PageUp did not scroll up from bottom (bottom=${bottomTop}, after=${String(afterUp?.scrollTop)})`,
                      );
                    } else if (
                      hasPopoverMoreBelow(afterUp.scrollHeight, afterUp.clientHeight, afterUp.scrollTop) &&
                      (!afterUp.cueVisible || afterUp.hasReachedClass || !afterUp.hasOverflowClass)
                    ) {
                      failed = true;
                      errors.push(
                        `battle-popover:.nc-target-popover:scrolled: PageUp above bottom did not restore overflow cue state (scrollTop=${afterUp.scrollTop}, cueVisible=${String(afterUp.cueVisible)}, reached=${String(afterUp.hasReachedClass)}, overflow=${String(afterUp.hasOverflowClass)})`,
                      );
                    }
                  }
                }
              }
            }
          }
        }
        await page.pressKey('Escape');
        await page.waitAnimationFrame();
        if (await isVisible('.nc-target-popover')) {
          failed = true;
          stuckOpen = true;
          errors.push('battle-popover:.nc-target-popover:scrolled: Escape failed to close popover');
        }
        await blurActive();
      }
      if (failed) {
        failedCheckpoints.push('target-overflow-keyboard-scroll');
      } else if (overflowed) {
        completedCheckpoints.push('target-overflow-keyboard-scroll');
      }
      if (stuckOpen) {
        return { completedCheckpoints, failedCheckpoints, samplesByCheckpoint, errors };
      }
    }

    // 2c. Pure-keyboard [B] pact popover toggle & Escape dismiss (`R69-B8M` [R134-1])
    if (pendingCheckpoints.has('pact-keyboard-toggle') && (await isVisible('.nc-binding-bar'))) {
      let failed = false;
      let stuckOpen = false;
      const readPactAriaState = async () =>
        page.evaluate<{
          readonly popoverVisible: boolean;
          readonly chipVisible: boolean;
          readonly chipExpanded: string | null;
        }>(
          `(() => {
            const vis = (el) => Boolean(el && !el.hidden && !(typeof el.closest === 'function' && el.closest('[hidden]')));
            const pop = document.querySelector('.nc-pact-popover');
            const chip = document.querySelector('.nc-factor-chip[role="button"][aria-controls="nc-pact-popover"]');
            return {
              popoverVisible: vis(pop),
              chipVisible: vis(chip),
              chipExpanded: chip && typeof chip.getAttribute === 'function' ? chip.getAttribute('aria-expanded') : null,
            };
          })()`,
        );
      await blurActive();
      await page.pressKey('KeyB');
      await page.waitAnimationFrame();
      const afterOpen = await readPactAriaState();
      if (!afterOpen.popoverVisible) {
        failed = true;
        errors.push('battle-popover:.nc-pact-popover:keyb: BODY-focused KeyB failed to open pact popover');
      } else {
        if (afterOpen.chipVisible && afterOpen.chipExpanded !== 'true') {
          failed = true;
          errors.push(
            `battle-popover:.nc-pact-popover:keyb: KeyB opened pact popover but .nc-factor-chip aria-expanded=${String(afterOpen.chipExpanded)} (expected "true")`,
          );
        } else {
          const pactSamples = await readUiLayoutOverflows(page);
          samplesByCheckpoint.push({
            checkpoint: 'battle-popover:.nc-pact-popover:keyb',
            samples: pactSamples,
          });
          await page.pressKey('KeyB');
          await page.waitAnimationFrame();
          const afterToggleClose = await readPactAriaState();
          if (afterToggleClose.popoverVisible) {
            failed = true;
            errors.push('battle-popover:.nc-pact-popover:keyb: second KeyB did not toggle pact popover closed');
          } else if (afterToggleClose.chipVisible && afterToggleClose.chipExpanded !== 'false') {
            failed = true;
            errors.push(
              `battle-popover:.nc-pact-popover:keyb: second KeyB closed pact popover but .nc-factor-chip aria-expanded=${String(afterToggleClose.chipExpanded)} (expected "false")`,
            );
          } else {
            await page.pressKey('KeyB');
            await page.waitAnimationFrame();
            const afterReopen = await readPactAriaState();
            if (!afterReopen.popoverVisible) {
              failed = true;
              errors.push('battle-popover:.nc-pact-popover:keyb: third KeyB failed to reopen pact popover before Escape check');
            } else if (afterReopen.chipVisible && afterReopen.chipExpanded !== 'true') {
              failed = true;
              errors.push(
                `battle-popover:.nc-pact-popover:keyb: third KeyB reopened pact popover but .nc-factor-chip aria-expanded=${String(afterReopen.chipExpanded)} (expected "true")`,
              );
            }
          }
        }
        await page.pressKey('Escape');
        await page.waitAnimationFrame();
        const afterEsc = await readPactAriaState();
        if (afterEsc.popoverVisible) {
          failed = true;
          stuckOpen = true;
          errors.push('battle-popover:.nc-pact-popover:keyb: Escape failed to close pact popover');
        } else if (afterEsc.chipVisible && afterEsc.chipExpanded !== 'false') {
          failed = true;
          errors.push(
            `battle-popover:.nc-pact-popover:keyb: Escape closed pact popover but .nc-factor-chip aria-expanded=${String(afterEsc.chipExpanded)} (expected "false")`,
          );
        }
        await blurActive();
      }
      if (failed) {
        failedCheckpoints.push('pact-keyboard-toggle');
      } else {
        completedCheckpoints.push('pact-keyboard-toggle');
      }
      if (stuckOpen) {
        return { completedCheckpoints, failedCheckpoints, samplesByCheckpoint, errors };
      }
    }

    // 2d. Live [B] pact popover keyboard vertical scroll & scroll-cue verification (`R69-B8O` [R135-Play-1] & [AUD-10I-5])
    if (pendingCheckpoints.has('pact-overflow-keyboard-scroll') && (await isVisible('.nc-binding-bar'))) {
      let failed = false;
      let overflowed = false;
      let stuckOpen = false;
      const readPactScrollState = async () =>
        page.evaluate<{
          readonly scrollHeight: number;
          readonly clientHeight: number;
          readonly scrollTop: number;
          readonly cueMounted: boolean;
          readonly cueVisible: boolean;
          readonly hasReachedClass: boolean;
        } | null>(
          `(() => {
            const pop = document.querySelector('.nc-pact-popover');
            if (!pop || pop.hidden || (typeof pop.closest === 'function' && pop.closest('[hidden]'))) return null;
            const cue = typeof pop.querySelector === 'function'
              ? pop.querySelector('.nc-pact-pop-scroll-cue')
              : null;
            const cueMounted = Boolean(
              cue && !cue.hidden && !(typeof cue.closest === 'function' && cue.closest('[hidden]')),
            );
            let cueVisible = cueMounted;
            if (cueVisible && cue && typeof window.getComputedStyle === 'function') {
              try {
                const cs = window.getComputedStyle(cue);
                const op = Number.parseFloat(String(cs?.opacity ?? '1'));
                if (cs?.display === 'none' || cs?.visibility === 'hidden' || (Number.isFinite(op) && op <= 0)) {
                  cueVisible = false;
                }
              } catch {
                cueVisible = false;
              }
            }
            if (cueVisible && cue && typeof cue.getBoundingClientRect === 'function') {
              try {
                const cr = cue.getBoundingClientRect();
                const pr = typeof pop.getBoundingClientRect === 'function' ? pop.getBoundingClientRect() : null;
                const vpBottom = typeof window.innerHeight === 'number' && Number.isFinite(window.innerHeight) && window.innerHeight > 0 ? window.innerHeight : 0;
                const topBound = pr && Number.isFinite(pr.top) ? Math.max(0, pr.top) : 0;
                const bottomBound =
                  pr && Number.isFinite(pr.bottom) && pr.bottom > 0
                    ? vpBottom > 0
                      ? Math.min(pr.bottom, vpBottom)
                      : pr.bottom
                    : vpBottom;
                if (
                  !cr ||
                  !Number.isFinite(cr.width) ||
                  cr.width <= 0 ||
                  !Number.isFinite(cr.height) ||
                  cr.height <= 0 ||
                  (bottomBound > 0 &&
                    (!Number.isFinite(cr.top) ||
                      cr.top >= bottomBound ||
                      !Number.isFinite(cr.bottom) ||
                      cr.bottom <= topBound))
                ) {
                  cueVisible = false;
                }
              } catch {
                cueVisible = false;
              }
            }
            return {
              scrollHeight: Number.isFinite(Number(pop.scrollHeight)) ? Number(pop.scrollHeight) : 0,
              clientHeight: Number.isFinite(Number(pop.clientHeight)) ? Number(pop.clientHeight) : 0,
              scrollTop: Number.isFinite(Number(pop.scrollTop)) ? Number(pop.scrollTop) : 0,
              cueMounted,
              cueVisible,
              hasReachedClass: Boolean(
                cue && cue.classList && typeof cue.classList.contains === 'function' && cue.classList.contains('nc-pact-pop-scroll-cue--reached'),
              ),
            };
          })()`,
        );
      await blurActive();
      await page.pressKey('KeyB');
      await page.waitAnimationFrame();
      // Allow async pactPopScrollCueRaf (`src/ui/hud.ts:7913`) to flush before measuring scroll cue state
      await page.waitAnimationFrame();
      if (!(await isVisible('.nc-pact-popover'))) {
        failed = true;
        errors.push('battle-popover:.nc-pact-popover:scrolled: BODY-focused KeyB failed to open pact popover');
      } else {
        const initState = await readPactScrollState();
        if (!initState) {
          failed = true;
          errors.push('battle-popover:.nc-pact-popover:scrolled: pact popover disappeared before scroll check');
        } else if (isPopoverOverflowing(initState.scrollHeight, initState.clientHeight)) {
          overflowed = true;
          // [QA-R53-2] Sample layout BEFORE scrolling (scrollTop === 0, overflowing above bottom) so
          // probe.ts's promoted hard `pact_popover_overflow_uncued` computed-style & rect guard runs live.
          const preScrollSamples = await readUiLayoutOverflows(page);
          samplesByCheckpoint.push({
            checkpoint: 'battle-popover:.nc-pact-popover:overflow',
            samples: preScrollSamples,
          });
          if (!initState.cueVisible || initState.hasReachedClass) {
            failed = true;
            errors.push(
              `battle-popover:.nc-pact-popover:scrolled: initial overflowing pact popover missing expected scroll cue state (cueVisible=${String(initState.cueVisible)}, reached=${String(initState.hasReachedClass)})`,
            );
          } else {
            await page.pressKey('ArrowDown');
            await page.waitAnimationFrame();
            const afterDown = await readPactScrollState();
            if (!afterDown || afterDown.scrollTop <= initState.scrollTop) {
              failed = true;
              errors.push(
                `battle-popover:.nc-pact-popover:scrolled: BODY-focused ArrowDown did not scroll pact popover (before=${initState.scrollTop}, after=${String(afterDown?.scrollTop)})`,
              );
            } else {
              let cur = afterDown;
              for (let stepIdx = 0; stepIdx < 6 && hasPopoverMoreBelow(cur.scrollHeight, cur.clientHeight, cur.scrollTop); stepIdx += 1) {
                const prevTop = cur.scrollTop;
                await page.pressKey('PageDown');
                await page.waitAnimationFrame();
                const next = await readPactScrollState();
                if (!next || next.scrollTop <= prevTop) {
                  failed = true;
                  errors.push(
                    `battle-popover:.nc-pact-popover:scrolled: PageDown stalled before bottom (prevTop=${prevTop}, nextTop=${String(next?.scrollTop)})`,
                  );
                  break;
                }
                cur = next;
              }
              if (!failed) {
                if (hasPopoverMoreBelow(cur.scrollHeight, cur.clientHeight, cur.scrollTop)) {
                  failed = true;
                  errors.push(
                    `battle-popover:.nc-pact-popover:scrolled: PageDown did not reach bottom (scrollTop=${cur.scrollTop}, clientH=${cur.clientHeight}, scrollH=${cur.scrollHeight})`,
                  );
                } else if (!cur.cueMounted || !cur.hasReachedClass) {
                  failed = true;
                  errors.push(
                    `battle-popover:.nc-pact-popover:scrolled: reaching bottom did not keep cue mounted & toggle --reached (cueMounted=${String(cur.cueMounted)}, cueVisible=${String(cur.cueVisible)}, reached=${String(cur.hasReachedClass)})`,
                  );
                } else {
                  const scrolledSamples = await readUiLayoutOverflows(page);
                  samplesByCheckpoint.push({
                    checkpoint: 'battle-popover:.nc-pact-popover:scrolled',
                    samples: scrolledSamples,
                  });
                  const bottomTop = cur.scrollTop;
                  await page.pressKey('PageUp');
                  await page.waitAnimationFrame();
                  const afterUp = await readPactScrollState();
                  if (!afterUp || afterUp.scrollTop >= bottomTop) {
                    failed = true;
                    errors.push(
                      `battle-popover:.nc-pact-popover:scrolled: PageUp did not scroll up from bottom (bottom=${bottomTop}, after=${String(afterUp?.scrollTop)})`,
                    );
                  } else if (
                    hasPopoverMoreBelow(afterUp.scrollHeight, afterUp.clientHeight, afterUp.scrollTop) &&
                    (!afterUp.cueVisible || afterUp.hasReachedClass)
                  ) {
                    failed = true;
                    errors.push(
                      `battle-popover:.nc-pact-popover:scrolled: PageUp above bottom did not restore scroll cue (scrollTop=${afterUp.scrollTop}, cueVisible=${String(afterUp.cueVisible)}, reached=${String(afterUp.hasReachedClass)})`,
                    );
                  }
                }
              }
            }
          }
        } else {
          // Non-overflowing clean-fit pact popover: exercise ArrowDown repeat-geom-cache fast path (`[AUD-10I-5]`)
          // without completing the overflow checkpoint so later high-relic battles can still exercise real scrolling.
          await page.pressKey('ArrowDown');
          await page.waitAnimationFrame();
          const afterNoop = await readPactScrollState();
          if (!afterNoop) {
            failed = true;
            errors.push(
              'battle-popover:.nc-pact-popover:scrolled: ArrowDown on non-overflowing pact popover unexpectedly closed it',
            );
          }
        }
        await page.pressKey('Escape');
        await page.waitAnimationFrame();
        if (await isVisible('.nc-pact-popover')) {
          failed = true;
          stuckOpen = true;
          errors.push('battle-popover:.nc-pact-popover:scrolled: Escape failed to close pact popover');
        }
        await blurActive();
      }
      if (failed) {
        failedCheckpoints.push('pact-overflow-keyboard-scroll');
      } else if (overflowed) {
        completedCheckpoints.push('pact-overflow-keyboard-scroll');
      }
      if (stuckOpen) {
        return { completedCheckpoints, failedCheckpoints, samplesByCheckpoint, errors };
      }
    }

    // 3. Downside relic ledger popover via `.nc-relic-downside-badge`
    if (pendingCheckpoints.has('relic-downside-ledger')) {
      const badgeVisible = await isVisible('.nc-relic-downside-badge');
      if (!badgeVisible) {
        if (context.hasActiveDownsideRelic === true) {
          errors.push(
            'battle-popover:.nc-relic-popover:downside-ledger: expected visible .nc-relic-downside-badge for active downside relic',
          );
          failedCheckpoints.push('relic-downside-ledger');
        }
      } else {
        let failed = false;
        const clickedBadge = await dispatchDirectDomClick(page, '.nc-relic-downside-badge');
        if (!clickedBadge) {
          failed = true;
          errors.push('battle-popover:.nc-relic-popover:downside-ledger: failed to click visible downside badge');
        } else {
          await page.waitAnimationFrame();
          const ledgerVisible = await isVisible('.nc-relic-popover.nc-relic-popover--downside-ledger');
          if (!ledgerVisible) {
            failed = true;
            errors.push('battle-popover:.nc-relic-popover:downside-ledger: downside badge click did not open downside ledger popover');
          } else {
            const ledgerSamples = await readUiLayoutOverflows(page);
            samplesByCheckpoint.push({
              checkpoint: 'battle-popover:.nc-relic-popover:downside-ledger',
              samples: ledgerSamples,
            });
          }
          await page.pressKey('Escape');
          await page.waitAnimationFrame();
          if (ledgerVisible && (await isVisible('.nc-relic-popover'))) {
            failed = true;
            errors.push('battle-popover:.nc-relic-popover:downside-ledger: Escape failed to close ledger');
          }
          await blurActive();
        }
        if (failed) {
          failedCheckpoints.push('relic-downside-ledger');
        } else {
          completedCheckpoints.push('relic-downside-ledger');
        }
      }
    }
  } finally {
    try {
      await page.pressKey('Escape');
      await blurActive();
      await page.waitAnimationFrame();
    } catch {
      // Ignore cleanup errors on closed/navigating page
    }
  }

  return { completedCheckpoints, failedCheckpoints, samplesByCheckpoint, errors };
}

function isFiniteNonNeg(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

function isNonNegInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}

function minTailCountAtQuantile(n: number, q: number): number {
  const idx = Math.min(n - 1, Math.max(0, Math.ceil(n * q) - 1));
  return n - idx;
}

function hasInconsistentQuantileBuckets(params: {
  readonly totalFrames: number;
  readonly medianMs: number;
  readonly quantiles: ReadonlyArray<readonly [number, number]>;
  readonly over20ms?: number;
  readonly over33ms?: number;
  readonly over50ms: number;
  readonly droppedFramesVsMedian: number;
}): boolean {
  const { totalFrames, medianMs, quantiles, over20ms, over33ms, over50ms, droppedFramesVsMedian } =
    params;
  const drop = medianMs * 1.5;
  // Cross-bucket set inclusion between `droppedFramesVsMedian` (> 1.5 * medianMs) and fixed buckets
  if (over20ms !== undefined) {
    if (drop > 20.05 && droppedFramesVsMedian > over20ms) return true;
    if (drop < 19.95 && over20ms > droppedFramesVsMedian) return true;
  }
  if (over33ms !== undefined) {
    if (drop > 33.35 && droppedFramesVsMedian > over33ms) return true;
    if (drop < 33.25 && over33ms > droppedFramesVsMedian) return true;
  }
  if (drop > 50.05 && droppedFramesVsMedian > over50ms) return true;
  if (drop < 49.95 && over50ms > droppedFramesVsMedian) return true;
  const dropBound = drop + 0.15;
  const dropFloor = drop - 0.15;
  for (let i = 0; i < quantiles.length; i += 1) {
    const [q, qVal] = quantiles[i]!;
    const minTail = minTailCountAtQuantile(totalFrames, q);
    // Lower bounds: qVal > T implies sorted[idx..n-1] are all > T (count >= minTail)
    if (qVal > 50.06 && over50ms < minTail) return true;
    if (over33ms !== undefined && qVal > 33.36 && over33ms < minTail) return true;
    if (over20ms !== undefined && qVal > 20.06 && over20ms < minTail) return true;
    if (qVal > dropBound && droppedFramesVsMedian < minTail) return true;
    // Upper bounds (converse): count(>T) >= minTail implies sorted[idx] > T (qVal >= T - roundingTol)
    if (over50ms >= minTail && qVal < 49.94) return true;
    if (over33ms !== undefined && over33ms >= minTail && qVal < 33.24) return true;
    if (over20ms !== undefined && over20ms >= minTail && qVal < 19.94) return true;
    if (droppedFramesVsMedian >= minTail && qVal < dropFloor) return true;
  }
  return false;
}

const MAX_VALIDATION_RUNS = 256;
const MAX_VALIDATION_BATTLE_ENTRIES = 1024;
const MAX_VALIDATION_ATTRIBUTED_EVENTS = 1024;

function safeString(v: unknown): string {
  try {
    return String(v);
  } catch {
    return '<unreadable>';
  }
}

function safeArrayLenLabel(v: unknown): string {
  try {
    if (v === undefined || v === null) return '0';
    if (!Array.isArray(v)) return '<non-array>';
    return String(v.length);
  } catch {
    return '<unreadable>';
  }
}

function isValidMotionPresetValue(v: unknown): v is MotionPreset {
  return v === 'normal' || v === 'os-reduced' || v === 'ui-reduced';
}

function hasInvalidSlowFrameEvents(
  slowFrames: unknown,
  over50ms: number,
  maxFrameMs: number,
): boolean {
  if (slowFrames === undefined) {
    return false;
  }
  try {
    if (!Array.isArray(slowFrames)) {
      return true;
    }
    const len: unknown = slowFrames.length;
    if (
      typeof len !== 'number' ||
      !Number.isInteger(len) ||
      len < 0 ||
      len > MAX_VALIDATION_ATTRIBUTED_EVENTS ||
      len > over50ms ||
      (over50ms > 0 && len === 0)
    ) {
      return true;
    }
    let sfMax = 0;
    for (let i = 0; i < len; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(slowFrames, i)) {
        return true;
      }
      const ev: unknown = slowFrames[i];
      if (typeof ev !== 'object' || ev === null || Array.isArray(ev)) {
        return true;
      }
      const rec = ev as { readonly deltaMs?: unknown; readonly startTimeMs?: unknown };
      const deltaMs = rec.deltaMs;
      const startTimeMs = rec.startTimeMs;
      if (
        typeof startTimeMs !== 'number' ||
        !Number.isFinite(startTimeMs) ||
        startTimeMs < 0 ||
        typeof deltaMs !== 'number' ||
        !Number.isFinite(deltaMs) ||
        deltaMs <= 49.95 ||
        deltaMs > maxFrameMs + 0.05
      ) {
        return true;
      }
      if (deltaMs > sfMax) sfMax = deltaMs;
    }
    if (over50ms > 0 && len > 0) {
      if (Math.abs(sfMax - maxFrameMs) > 0.05) {
        return true;
      }
    }
    return false;
  } catch {
    return true;
  }
}

function hasInvalidGameplayLongTaskEvents(
  gameplayEvents: unknown,
  gameplayCount: number,
  gameplayMaxMs: number,
  gameplayTotalMs: number,
): boolean {
  if (gameplayEvents === undefined) {
    return false;
  }
  try {
    if (!Array.isArray(gameplayEvents)) {
      return true;
    }
    const len: unknown = gameplayEvents.length;
    if (
      typeof len !== 'number' ||
      !Number.isInteger(len) ||
      len < 0 ||
      len > MAX_VALIDATION_ATTRIBUTED_EVENTS ||
      len > gameplayCount ||
      (gameplayCount > 0 && len === 0)
    ) {
      return true;
    }
    let evSum = 0;
    let evMax = 0;
    for (let i = 0; i < len; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(gameplayEvents, i)) {
        return true;
      }
      const ev: unknown = gameplayEvents[i];
      if (typeof ev !== 'object' || ev === null || Array.isArray(ev)) {
        return true;
      }
      const rec = ev as { readonly durationMs?: unknown; readonly startTimeMs?: unknown };
      const durationMs = rec.durationMs;
      const startTimeMs = rec.startTimeMs;
      if (
        typeof startTimeMs !== 'number' ||
        !Number.isFinite(startTimeMs) ||
        startTimeMs < 0 ||
        typeof durationMs !== 'number' ||
        !Number.isFinite(durationMs) ||
        durationMs < 49.95 ||
        durationMs > gameplayMaxMs + 0.05
      ) {
        return true;
      }
      evSum += durationMs;
      if (durationMs > evMax) evMax = durationMs;
    }
    if (len > 0 && evSum > gameplayTotalMs + 0.05 * len) {
      return true;
    }
    if (len === gameplayCount && gameplayCount > 0) {
      if (
        Math.abs(evMax - gameplayMaxMs) > 0.05 ||
        Math.abs(evSum - gameplayTotalMs) > 0.05 * gameplayCount
      ) {
        return true;
      }
    } else if (len > 0 && len < gameplayCount) {
      const remainingCount = gameplayCount - len;
      const minRemainingSum =
        evMax < gameplayMaxMs - 0.05
          ? gameplayMaxMs + (remainingCount - 1) * 49.95
          : remainingCount * 49.95;
      if (
        evSum + remainingCount * gameplayMaxMs < gameplayTotalMs - 0.05 * gameplayCount ||
        evSum + minRemainingSum > gameplayTotalMs + 0.05 * gameplayCount
      ) {
        return true;
      }
    }
    return false;
  } catch {
    return true;
  }
}

function safeSumLabel(a: unknown, b: unknown): string {
  return typeof a === 'number' && Number.isFinite(a) && typeof b === 'number' && Number.isFinite(b)
    ? String(a + b)
    : 'NaN';
}

function safeMinMaxRangeLabel(a: unknown, b: unknown): string {
  return typeof a === 'number' && Number.isFinite(a) && typeof b === 'number' && Number.isFinite(b)
    ? `[${Math.min(a, b)}..${Math.max(a, b)}]`
    : '[NaN..NaN]';
}

export function validateRunPerfBudget(
  run: Pick<
    PlaythroughSummary,
    'runLabel' | 'framePacing' | 'longTasks' | 'segmentHzDriftWarning' | 'reloadSegments'
  > &
    Partial<Pick<PlaythroughSummary, 'resumeTimeoutCount'>>,
  reloadSegmentsOverride?: {
    readonly preReload: ReloadSegmentMetrics;
    readonly postReload: ReloadSegmentMetrics;
  },
  options?: PerfValidationOptions,
): readonly string[] {
  const requireCanonical60Hz = options?.requireCanonical60Hz === true;
  const errors: string[] = [];
  let runLabel = '<unreadable-run>';
  let hasSegmentHzDriftWarning = false;
  try {
    if (typeof run !== 'object' || run === null || Array.isArray(run)) {
      return ['<unreadable-run>: invalid run perf object'];
    }
    runLabel = safeString(run.runLabel);
    const rawSegmentHzDriftWarning = run.segmentHzDriftWarning;
    hasSegmentHzDriftWarning = rawSegmentHzDriftWarning !== undefined;
    if (hasSegmentHzDriftWarning) {
      errors.push(`${runLabel}: ${safeString(rawSegmentHzDriftWarning)}`);
    }
    const resumeTimeoutCount = run.resumeTimeoutCount;
    if (
      resumeTimeoutCount !== undefined &&
      !isNonNegInt(resumeTimeoutCount)
    ) {
      errors.push(
        `${runLabel}: invalid resumeTimeoutCount=${safeString(resumeTimeoutCount)}`,
      );
    } else if (
      typeof resumeTimeoutCount === 'number' &&
      resumeTimeoutCount > 0
    ) {
      errors.push(
        `${runLabel}: probe pause-resume rAF drain timed out ${resumeTimeoutCount} time(s) (possible >=600ms post-resume stall)`,
      );
    }
  } catch {
    return [`${runLabel}: unreadable run perf telemetry object`];
  }
  let lt: LongTaskSummary | null = null;
  try {
    const rawLt: unknown = run.longTasks;
    if (typeof rawLt === 'object' && rawLt !== null && !Array.isArray(rawLt)) {
      const rec = rawLt as LongTaskSummary;
      lt = {
        supported: rec.supported,
        bootCount: rec.bootCount,
        bootMaxMs: rec.bootMaxMs,
        gameplayCount: rec.gameplayCount,
        gameplayMaxMs: rec.gameplayMaxMs,
        gameplayTotalMs: rec.gameplayTotalMs,
        totalCount: rec.totalCount,
        maxDurationMs: rec.maxDurationMs,
        gameplayEvents: rec.gameplayEvents,
      };
    }
  } catch {
    lt = null;
  }
  if (lt === null) {
    errors.push(`${runLabel}: invalid LongTask summary metrics (unreadable longTasks object)`);
  } else {
    if (lt.supported !== true) {
      errors.push(
        `${runLabel}: LongTask observer unsupported or failed (supported=${safeString(lt.supported)}) — cannot verify 0 gameplay LongTasks`,
      );
    }
    if (
      !isNonNegInt(lt.gameplayCount) ||
      !isFiniteNonNeg(lt.gameplayMaxMs) ||
      !isFiniteNonNeg(lt.gameplayTotalMs) ||
      (lt.gameplayCount === 0 && (lt.gameplayMaxMs > 0 || lt.gameplayTotalMs > 0)) ||
      (lt.gameplayCount > 0 &&
        (lt.gameplayMaxMs < 49.95 ||
          lt.gameplayTotalMs <
            lt.gameplayMaxMs + (lt.gameplayCount - 1) * 49.95 - 0.05 * lt.gameplayCount ||
          lt.gameplayTotalMs > lt.gameplayMaxMs * lt.gameplayCount + 0.05 * lt.gameplayCount)) ||
      hasInvalidGameplayLongTaskEvents(
        lt.gameplayEvents,
        lt.gameplayCount,
        lt.gameplayMaxMs,
        lt.gameplayTotalMs,
      )
    ) {
      errors.push(
        `${runLabel}: invalid gameplay LongTask metrics (gameplayCount=${safeString(lt.gameplayCount)}, max=${safeString(lt.gameplayMaxMs)}ms, total=${safeString(lt.gameplayTotalMs)}ms, events=${safeArrayLenLabel(lt.gameplayEvents)})`,
      );
    } else if (lt.gameplayCount > 0) {
      errors.push(
        `${runLabel}: had ${lt.gameplayCount} gameplay LongTask(s) (max=${lt.gameplayMaxMs}ms, total=${lt.gameplayTotalMs}ms)`,
      );
    }
    if (
      !isNonNegInt(lt.bootCount) ||
      !isFiniteNonNeg(lt.bootMaxMs) ||
      !isNonNegInt(lt.totalCount) ||
      !isFiniteNonNeg(lt.maxDurationMs) ||
      (lt.bootCount === 0 && lt.bootMaxMs > 0) ||
      (lt.bootCount > 0 && lt.bootMaxMs < 49.95) ||
      (lt.totalCount === 0 && lt.maxDurationMs > 0) ||
      (lt.totalCount > 0 && lt.maxDurationMs < 49.95) ||
      (isNonNegInt(lt.gameplayCount) && lt.totalCount !== lt.bootCount + lt.gameplayCount) ||
      (isFiniteNonNeg(lt.gameplayMaxMs) &&
        Math.abs(lt.maxDurationMs - Math.max(lt.bootMaxMs, lt.gameplayMaxMs)) > 0.05)
    ) {
      errors.push(
        `${runLabel}: invalid LongTask summary metrics (bootCount=${safeString(lt.bootCount)}, bootMax=${safeString(lt.bootMaxMs)}ms, totalCount=${safeString(lt.totalCount)}, maxDuration=${safeString(lt.maxDurationMs)}ms, gameplayCount=${safeString(lt.gameplayCount)})`,
      );
    }
  }
  let fp: FramePacingSummary | null = null;
  try {
    const rawFp: unknown = run.framePacing;
    if (typeof rawFp === 'object' && rawFp !== null && !Array.isArray(rawFp)) {
      const rec = rawFp as FramePacingSummary;
      fp = {
        totalFrames: rec.totalFrames,
        medianMs: rec.medianMs,
        effectiveHz: rec.effectiveHz,
        maxFrameMs: rec.maxFrameMs,
        p95Ms: rec.p95Ms,
        p99Ms: rec.p99Ms,
        over20ms: rec.over20ms,
        over33ms: rec.over33ms,
        over50ms: rec.over50ms,
        droppedFramesVsMedian: rec.droppedFramesVsMedian,
        maxExcessOverMedianMs: rec.maxExcessOverMedianMs,
        bootFrames: rec.bootFrames,
        bootMaxFrameMs: rec.bootMaxFrameMs,
        slowFramesOver50ms: rec.slowFramesOver50ms,
      };
    }
  } catch {
    fp = null;
  }
  const fpResolvedHz = fp !== null ? resolveEffectiveMeasuredHz(fp) : 0;
  const fpUnmeasured =
    fp === null ||
    !isNonNegInt(fp.totalFrames) ||
    fp.totalFrames <= 0 ||
    !Number.isFinite(fp.medianMs) ||
    fp.medianMs <= 0 ||
    !Number.isFinite(fp.effectiveHz) ||
    fp.effectiveHz <= 0 ||
    fpResolvedHz <= 0;
  if (fp === null) {
    errors.push(`${runLabel}: invalid framePacing metrics (unreadable framePacing object)`);
  } else if (fpUnmeasured) {
    errors.push(
      `${runLabel}: unmeasured frame pacing (frames=${safeString(fp.totalFrames)}, medianMs=${safeString(fp.medianMs)}ms, effectiveHz=${safeString(fp.effectiveHz)}Hz)`,
    );
  } else {
    const fpMedianDerivedHz = effectiveHzFromMedianMs(fp.medianMs);
    if (
      fpMedianDerivedHz > 0 &&
      Math.abs(fpMedianDerivedHz - Math.round(fp.effectiveHz)) > 1
    ) {
      errors.push(
        `${runLabel}: inconsistent framePacing effectiveHz=${fp.effectiveHz}Hz vs medianMs=${fp.medianMs}ms (expected ~${fpMedianDerivedHz}Hz)`,
      );
    }
    if (
      !isFiniteNonNeg(fp.p95Ms) ||
      !isFiniteNonNeg(fp.p99Ms) ||
      !isNonNegInt(fp.over20ms) ||
      !isNonNegInt(fp.over33ms) ||
      !isNonNegInt(fp.over50ms) ||
      !isNonNegInt(fp.droppedFramesVsMedian) ||
      !isFiniteNonNeg(fp.maxExcessOverMedianMs) ||
      !isNonNegInt(fp.bootFrames) ||
      !isFiniteNonNeg(fp.bootMaxFrameMs) ||
      (fp.bootFrames === 0 && fp.bootMaxFrameMs > 0) ||
      (fp.bootFrames > 0 && fp.bootMaxFrameMs <= 0)
    ) {
      errors.push(
        `${runLabel}: invalid framePacing metrics (p95=${safeString(fp.p95Ms)}ms, p99=${safeString(fp.p99Ms)}ms, over20=${safeString(fp.over20ms)}, over33=${safeString(fp.over33ms)}, over50=${safeString(fp.over50ms)}, dropped=${safeString(fp.droppedFramesVsMedian)}, excess=${safeString(fp.maxExcessOverMedianMs)}ms, bootFrames=${safeString(fp.bootFrames)}, bootMax=${safeString(fp.bootMaxFrameMs)}ms)`,
      );
    } else if (
      Number.isFinite(fp.maxFrameMs) &&
      fp.maxFrameMs >= 0 &&
      (fp.medianMs > fp.p95Ms + 0.05 ||
        fp.p95Ms > fp.p99Ms + 0.05 ||
        fp.p99Ms > fp.maxFrameMs + 0.05 ||
        fp.over50ms > fp.over33ms ||
        fp.over33ms > fp.over20ms ||
        fp.over20ms > fp.totalFrames ||
        fp.droppedFramesVsMedian > fp.totalFrames ||
        (fp.over50ms > 0 && fp.maxFrameMs < 49.99) ||
        (fp.maxFrameMs > 50.01 && fp.over50ms === 0) ||
        (fp.over33ms > 0 && fp.maxFrameMs < 33.29) ||
        (fp.maxFrameMs > 33.31 && fp.over33ms === 0) ||
        (fp.over20ms > 0 && fp.maxFrameMs < 19.99) ||
        (fp.maxFrameMs > 20.01 && fp.over20ms === 0) ||
        (fp.maxFrameMs > fp.medianMs * 1.5 + 0.05 && fp.droppedFramesVsMedian === 0) ||
        (fp.droppedFramesVsMedian > 0 && fp.maxFrameMs < fp.medianMs * 1.5 - 0.05) ||
        hasInconsistentQuantileBuckets({
          totalFrames: fp.totalFrames,
          medianMs: fp.medianMs,
          quantiles: [
            [0.5, fp.medianMs],
            [0.95, fp.p95Ms],
            [0.99, fp.p99Ms],
          ],
          over20ms: fp.over20ms,
          over33ms: fp.over33ms,
          over50ms: fp.over50ms,
          droppedFramesVsMedian: fp.droppedFramesVsMedian,
        }) ||
        Math.abs(fp.maxExcessOverMedianMs - Math.max(0, fp.maxFrameMs - fp.medianMs)) > 0.1 ||
        hasInvalidSlowFrameEvents(fp.slowFramesOver50ms, fp.over50ms, fp.maxFrameMs))
    ) {
      errors.push(
        `${runLabel}: inconsistent framePacing quantiles/buckets (median=${fp.medianMs}ms, p95=${fp.p95Ms}ms, p99=${fp.p99Ms}ms, max=${fp.maxFrameMs}ms, excess=${fp.maxExcessOverMedianMs}ms, over20=${fp.over20ms}, over33=${fp.over33ms}, over50=${fp.over50ms}, slowEvents=${safeArrayLenLabel(fp.slowFramesOver50ms)}, dropped=${fp.droppedFramesVsMedian}, total=${fp.totalFrames})`,
      );
    }
    const measuredLowHz = isLowHzFramePacing(fp);
    if (requireCanonical60Hz && measuredLowHz) {
      errors.push(
        `${runLabel}: canonical 60Hz run degraded to ${fpResolvedHz}Hz (< ${CANONICAL_MIN_60HZ}Hz, median=${fp.medianMs}ms)`,
      );
    }
    const allowLowHzRelaxation = !requireCanonical60Hz && measuredLowHz;
    if (allowLowHzRelaxation) {
      const rawThresholdMs = Math.max(50, fp.medianMs * 2.5);
      if (!Number.isFinite(fp.maxFrameMs) || fp.maxFrameMs < 0 || fp.maxFrameMs > rawThresholdMs) {
        const stallThresholdMs = Math.round(rawThresholdMs * 100) / 100;
        errors.push(
          `${runLabel}: gameplay maxFrameMs=${safeString(fp.maxFrameMs)}ms exceeded low-Hz stall threshold ${stallThresholdMs}ms (median=${fp.medianMs}ms, ${fpResolvedHz}Hz)`,
        );
      }
    } else if (
      !isNonNegInt(fp.over50ms) ||
      !Number.isFinite(fp.maxFrameMs) ||
      fp.maxFrameMs < 0
    ) {
      errors.push(
        `${runLabel}: invalid gameplay frame stall metrics at ${fpResolvedHz}Hz (over50ms=${safeString(fp.over50ms)}, max=${safeString(fp.maxFrameMs)}ms)`,
      );
    } else if (fp.over50ms > 0 || fp.maxFrameMs > 50) {
      errors.push(
        `${runLabel}: had ${fp.over50ms} gameplay frame(s) > 50ms at ${fpResolvedHz}Hz (max=${fp.maxFrameMs}ms)`,
      );
    }
  }
  let reloadSegments:
    | { readonly preReload: ReloadSegmentMetrics; readonly postReload: ReloadSegmentMetrics }
    | undefined;
  try {
    reloadSegments = reloadSegmentsOverride ?? run.reloadSegments;
  } catch {
    errors.push(`${runLabel}: unreadable reloadSegments object`);
    reloadSegments = undefined;
  }
  if (reloadSegments !== undefined) {
    let preReloadSnap: ReloadSegmentMetrics | null = null;
    let postReloadSnap: ReloadSegmentMetrics | null = null;
    try {
      const readSeg = (rawSeg: unknown): ReloadSegmentMetrics | null => {
        if (typeof rawSeg !== 'object' || rawSeg === null || Array.isArray(rawSeg)) {
          return null;
        }
        const s = rawSeg as ReloadSegmentMetrics;
        return {
          frames: s.frames,
          medianMs: s.medianMs,
          effectiveHz: s.effectiveHz,
          maxFrameMs: s.maxFrameMs,
          p95Ms: s.p95Ms,
          p99Ms: s.p99Ms,
          over50ms: s.over50ms,
          droppedFramesVsMedian: s.droppedFramesVsMedian,
          bootMaxFrameMs: s.bootMaxFrameMs,
          gameplayLongTasks: s.gameplayLongTasks,
          bootLongTasks: s.bootLongTasks,
          longTasksSupported: s.longTasksSupported,
        };
      };
      if (typeof reloadSegments === 'object' && reloadSegments !== null && !Array.isArray(reloadSegments)) {
        preReloadSnap = readSeg(reloadSegments.preReload);
        postReloadSnap = readSeg(reloadSegments.postReload);
      }
    } catch {
      preReloadSnap = null;
      postReloadSnap = null;
    }
    if (preReloadSnap === null || postReloadSnap === null) {
      errors.push(`${runLabel}: invalid/unreadable reloadSegments (preReload/postReload)`);
    } else {
    const segments: ReadonlyArray<readonly ['preReload' | 'postReload', ReloadSegmentMetrics]> = [
      ['preReload', preReloadSnap],
      ['postReload', postReloadSnap],
    ];
    let bothSegmentsMeasured = true;
    for (const [segName, seg] of segments) {
      const segLabel = `${runLabel}/${segName}`;
      const segResolvedHz = resolveEffectiveMeasuredHz(seg);
      const unmeasured =
        !isNonNegInt(seg.frames) ||
        seg.frames <= 0 ||
        !Number.isFinite(seg.medianMs) ||
        seg.medianMs <= 0 ||
        !Number.isFinite(seg.effectiveHz) ||
        seg.effectiveHz <= 0 ||
        segResolvedHz <= 0;
      if (unmeasured) {
        bothSegmentsMeasured = false;
        errors.push(
          `${segLabel}: unmeasured reload segment (frames=${safeString(seg.frames)}, medianMs=${safeString(seg.medianMs)}ms, effectiveHz=${safeString(seg.effectiveHz)}Hz)`,
        );
      }
      if (seg.longTasksSupported !== true) {
        errors.push(
          `${segLabel}: LongTask observer unsupported or failed on reload segment (longTasksSupported=${safeString(seg.longTasksSupported)})`,
        );
      }
      if (!isNonNegInt(seg.gameplayLongTasks)) {
        errors.push(
          `${segLabel}: invalid gameplayLongTasks=${safeString(seg.gameplayLongTasks)}`,
        );
      } else if (seg.gameplayLongTasks > 0) {
        errors.push(`${segLabel}: had ${seg.gameplayLongTasks} gameplay LongTask(s)`);
      }
      if (!unmeasured) {
        const segMedianDerivedHz = effectiveHzFromMedianMs(seg.medianMs);
        if (
          segMedianDerivedHz > 0 &&
          Math.abs(segMedianDerivedHz - Math.round(seg.effectiveHz)) > 1
        ) {
          errors.push(
            `${segLabel}: inconsistent reload segment effectiveHz=${seg.effectiveHz}Hz vs medianMs=${seg.medianMs}ms (expected ~${segMedianDerivedHz}Hz)`,
          );
        }
        if (
          !isFiniteNonNeg(seg.p95Ms) ||
          !isFiniteNonNeg(seg.p99Ms) ||
          !isNonNegInt(seg.over50ms) ||
          !isNonNegInt(seg.droppedFramesVsMedian) ||
          !isFiniteNonNeg(seg.bootMaxFrameMs) ||
          !isNonNegInt(seg.bootLongTasks)
        ) {
          errors.push(
            `${segLabel}: invalid reload segment metrics (p95=${safeString(seg.p95Ms)}ms, p99=${safeString(seg.p99Ms)}ms, over50ms=${safeString(seg.over50ms)}, dropped=${safeString(seg.droppedFramesVsMedian)}, bootMax=${safeString(seg.bootMaxFrameMs)}ms, bootLT=${safeString(seg.bootLongTasks)})`,
          );
        } else if (
          Number.isFinite(seg.maxFrameMs) &&
          seg.maxFrameMs >= 0 &&
          (seg.medianMs > seg.p95Ms + 0.05 ||
            seg.p95Ms > seg.p99Ms + 0.05 ||
            seg.p99Ms > seg.maxFrameMs + 0.05 ||
            seg.over50ms > seg.frames ||
            seg.droppedFramesVsMedian > seg.frames ||
            (seg.over50ms > 0 && seg.maxFrameMs < 49.99) ||
            (seg.maxFrameMs > 50.01 && seg.over50ms === 0) ||
            (seg.maxFrameMs > seg.medianMs * 1.5 + 0.05 && seg.droppedFramesVsMedian === 0) ||
            (seg.droppedFramesVsMedian > 0 && seg.maxFrameMs < seg.medianMs * 1.5 - 0.05) ||
            hasInconsistentQuantileBuckets({
              totalFrames: seg.frames,
              medianMs: seg.medianMs,
              quantiles: [
                [0.5, seg.medianMs],
                [0.95, seg.p95Ms],
                [0.99, seg.p99Ms],
              ],
              over50ms: seg.over50ms,
              droppedFramesVsMedian: seg.droppedFramesVsMedian,
            }))
        ) {
          errors.push(
            `${segLabel}: inconsistent reload segment quantiles/buckets (median=${seg.medianMs}ms, p95=${seg.p95Ms}ms, p99=${seg.p99Ms}ms, max=${seg.maxFrameMs}ms, over50=${seg.over50ms}, dropped=${seg.droppedFramesVsMedian}, frames=${seg.frames})`,
          );
        }
        const segBelowCanonical = isLowHzFramePacing(seg);
        if (requireCanonical60Hz && segBelowCanonical) {
          errors.push(
            `${segLabel}: canonical 60Hz reload segment degraded to ${segResolvedHz}Hz (< ${CANONICAL_MIN_60HZ}Hz, median=${seg.medianMs}ms)`,
          );
        }
        const allowLowHzRelaxation = !requireCanonical60Hz && segBelowCanonical;
        if (allowLowHzRelaxation) {
          const rawThresholdMs = Math.max(50, seg.medianMs * 2.5);
          if (!Number.isFinite(seg.maxFrameMs) || seg.maxFrameMs < 0 || seg.maxFrameMs > rawThresholdMs) {
            const stallThresholdMs = Math.round(rawThresholdMs * 100) / 100;
            errors.push(
              `${segLabel}: gameplay maxFrameMs=${safeString(seg.maxFrameMs)}ms exceeded low-Hz stall threshold ${stallThresholdMs}ms (median=${seg.medianMs}ms, ${segResolvedHz}Hz)`,
            );
          }
        } else if (
          !Number.isFinite(seg.over50ms) ||
          seg.over50ms < 0 ||
          !Number.isFinite(seg.maxFrameMs) ||
          seg.maxFrameMs < 0
        ) {
          errors.push(
            `${segLabel}: invalid reload segment stall metrics at ${segResolvedHz}Hz (over50ms=${safeString(seg.over50ms)}, max=${safeString(seg.maxFrameMs)}ms)`,
          );
        } else if (seg.over50ms > 0 || seg.maxFrameMs > 50) {
          errors.push(
            `${segLabel}: had ${seg.over50ms} gameplay frame(s) > 50ms at ${segResolvedHz}Hz (max=${seg.maxFrameMs}ms)`,
          );
        }
      }
    }
    if (bothSegmentsMeasured) {
      const preHz = resolveEffectiveMeasuredHz(preReloadSnap);
      const postHz = resolveEffectiveMeasuredHz(postReloadSnap);
      if (preHz > 0 && postHz > 0 && !hasSegmentHzDriftWarning) {
        const maxSegHz = Math.max(preHz, postHz);
        const minSegHz = Math.min(preHz, postHz);
        const segDriftPct = Math.round(((maxSegHz - minSegHz) / maxSegHz) * 10000) / 100;
        const crossesCanonical50Hz =
          minSegHz < CANONICAL_MIN_60HZ && maxSegHz >= CANONICAL_MIN_60HZ;
        if (segDriftPct >= 20 || crossesCanonical50Hz) {
          errors.push(
            `${runLabel}: Cross-reload effectiveHz drifted ${segDriftPct}% across reloadSegments (${preHz}Hz vs ${postHz}Hz)`,
          );
        }
      }
    }
    if (!fpUnmeasured && fp !== null && lt !== null && bothSegmentsMeasured) {
      const pre = preReloadSnap;
      const post = postReloadSnap;
      const segFramesSum = pre.frames + post.frames;
      const segMax =
        Number.isFinite(pre.maxFrameMs) && Number.isFinite(post.maxFrameMs)
          ? Math.max(pre.maxFrameMs, post.maxFrameMs)
          : Number.NaN;
      const framesMismatch = segFramesSum !== fp.totalFrames;
      const maxMismatch =
        Number.isFinite(fp.maxFrameMs) &&
        Number.isFinite(segMax) &&
        Math.abs(segMax - fp.maxFrameMs) > 0.05;
      const over50Mismatch =
        isNonNegInt(fp.over50ms) &&
        isNonNegInt(pre.over50ms) &&
        isNonNegInt(post.over50ms) &&
        pre.over50ms + post.over50ms !== fp.over50ms;
      const ltMismatch =
        isNonNegInt(lt.gameplayCount) &&
        isNonNegInt(pre.gameplayLongTasks) &&
        isNonNegInt(post.gameplayLongTasks) &&
        pre.gameplayLongTasks + post.gameplayLongTasks !== lt.gameplayCount;
      const bootLtMismatch =
        isNonNegInt(lt.bootCount) &&
        isNonNegInt(pre.bootLongTasks) &&
        isNonNegInt(post.bootLongTasks) &&
        pre.bootLongTasks + post.bootLongTasks !== lt.bootCount;
      const segBootMax =
        isFiniteNonNeg(pre.bootMaxFrameMs) && isFiniteNonNeg(post.bootMaxFrameMs)
          ? Math.max(pre.bootMaxFrameMs, post.bootMaxFrameMs)
          : Number.NaN;
      const bootMaxMismatch =
        isFiniteNonNeg(fp.bootMaxFrameMs) &&
        Number.isFinite(segBootMax) &&
        Math.abs(segBootMax - fp.bootMaxFrameMs) > 0.05;
      // [R80-4] Ceiling-quantile envelope `min(pq(A), pq(B)) <= pq(A ∪ B) <= max(pq(A), pq(B))`
      // holds exact to 0.00ms even after round2, so enforce exact ±1e-6 envelope bounds.
      const medianEnvMismatch =
        fp.medianMs < Math.min(pre.medianMs, post.medianMs) - 1e-6 ||
        fp.medianMs > Math.max(pre.medianMs, post.medianMs) + 1e-6;
      const p95EnvMismatch =
        isFiniteNonNeg(fp.p95Ms) &&
        isFiniteNonNeg(pre.p95Ms) &&
        isFiniteNonNeg(post.p95Ms) &&
        (fp.p95Ms < Math.min(pre.p95Ms, post.p95Ms) - 1e-6 ||
          fp.p95Ms > Math.max(pre.p95Ms, post.p95Ms) + 1e-6);
      const p99EnvMismatch =
        isFiniteNonNeg(fp.p99Ms) &&
        isFiniteNonNeg(pre.p99Ms) &&
        isFiniteNonNeg(post.p99Ms) &&
        (fp.p99Ms < Math.min(pre.p99Ms, post.p99Ms) - 1e-6 ||
          fp.p99Ms > Math.max(pre.p99Ms, post.p99Ms) + 1e-6);
      // [R79-1][R80-4] Avoid false positives when genuine frames sit in `(1.5*minMedian, 1.5*maxMedian]`
      // (even under identical 2dp rounded medians), while enforcing exact 0-FP cross-bucket bounds
      // on `pre.droppedFramesVsMedian + post.droppedFramesVsMedian`.
      const segDropValid =
        isNonNegInt(fp.droppedFramesVsMedian) &&
        isNonNegInt(pre.droppedFramesVsMedian) &&
        isNonNegInt(post.droppedFramesVsMedian);
      const segDropSum = segDropValid
        ? pre.droppedFramesVsMedian + post.droppedFramesVsMedian
        : Number.NaN;
      const minSegDropBound = Math.min(pre.medianMs, post.medianMs) * 1.5;
      const maxSegDropBound = Math.max(pre.medianMs, post.medianMs) * 1.5;
      const droppedMismatch =
        segDropValid &&
        (segDropSum > fp.totalFrames ||
          (isNonNegInt(fp.over20ms) && minSegDropBound > 20.05 && segDropSum > fp.over20ms) ||
          (isNonNegInt(fp.over33ms) && minSegDropBound > 33.35 && segDropSum > fp.over33ms) ||
          (isNonNegInt(fp.over50ms) && minSegDropBound > 50.05 && segDropSum > fp.over50ms) ||
          (isNonNegInt(fp.over20ms) && maxSegDropBound < 19.95 && segDropSum < fp.over20ms) ||
          (isNonNegInt(fp.over33ms) && maxSegDropBound < 33.25 && segDropSum < fp.over33ms) ||
          (isNonNegInt(fp.over50ms) && maxSegDropBound < 49.95 && segDropSum < fp.over50ms));
      if (
        framesMismatch ||
        maxMismatch ||
        over50Mismatch ||
        ltMismatch ||
        bootLtMismatch ||
        bootMaxMismatch ||
        medianEnvMismatch ||
        p95EnvMismatch ||
        p99EnvMismatch ||
        droppedMismatch
      ) {
        errors.push(
          `${runLabel}: inconsistent reloadSegments rollup vs framePacing/longTasks (pre+post frames=${segFramesSum} vs totalFrames=${fp.totalFrames}, segMax=${safeString(segMax)}ms vs fpMax=${safeString(fp.maxFrameMs)}ms, segOver50=${safeSumLabel(pre.over50ms, post.over50ms)} vs fpOver50=${safeString(fp.over50ms)}, segDropped=${safeSumLabel(pre.droppedFramesVsMedian, post.droppedFramesVsMedian)} vs fpDropped=${safeString(fp.droppedFramesVsMedian)}, segLT=${safeSumLabel(pre.gameplayLongTasks, post.gameplayLongTasks)} vs ltCount=${safeString(lt.gameplayCount)}, segBootLT=${safeSumLabel(pre.bootLongTasks, post.bootLongTasks)} vs bootCount=${safeString(lt.bootCount)}, segBootMax=${safeString(segBootMax)}ms vs fpBootMax=${safeString(fp.bootMaxFrameMs)}ms, fpMed/p95/p99=${safeString(fp.medianMs)}/${safeString(fp.p95Ms)}/${safeString(fp.p99Ms)}ms vs seg=${safeMinMaxRangeLabel(pre.medianMs, post.medianMs)}/${safeMinMaxRangeLabel(pre.p95Ms, post.p95Ms)}/${safeMinMaxRangeLabel(pre.p99Ms, post.p99Ms)})`,
        );
      }
    }
    }
  }
  return errors;
}

export function validateBattleEntries(
  runs: readonly BattleEntryValidationTarget[],
  motionOption: MotionCliOption,
  options?: PerfValidationOptions,
): readonly string[] {
  const requireCanonical60Hz = options?.requireCanonical60Hz === true;
  const errors: string[] = [];
  const prefix = motionOption === 'both' ? 'motion=both' : 'battleEntries';
  const safeRuns: BattleEntryValidationTarget[] = [];
  try {
    if (!Array.isArray(runs)) {
      return [`${prefix}: invalid runs input (expected array)`];
    }
    const runsLen: unknown = runs.length;
    if (typeof runsLen !== 'number' || !Number.isInteger(runsLen) || runsLen < 0) {
      return [`${prefix}: invalid runs length ${safeString(runsLen)}`];
    }
    if (runsLen > MAX_VALIDATION_RUNS) {
      return [`${prefix}: runs length ${runsLen} exceeds max ${MAX_VALIDATION_RUNS}`];
    }
    for (let ri = 0; ri < runsLen; ri += 1) {
      if (!Object.prototype.hasOwnProperty.call(runs, ri)) {
        errors.push(`${prefix}: sparse runs hole at index ${ri}`);
        break;
      }
      const rawRun: unknown = runs[ri];
      if (typeof rawRun !== 'object' || rawRun === null || Array.isArray(rawRun)) {
        errors.push(`${prefix}: invalid runs[${ri}] (expected object)`);
        continue;
      }
      const r = rawRun as BattleEntryValidationTarget;
      const rLabel = safeString(r.runLabel);
      const rMotion: unknown = r.motion;
      if (!isValidMotionPresetValue(rMotion)) {
        errors.push(`${prefix}: ${rLabel} has invalid motion=${safeString(rMotion)}`);
        continue;
      }
      const rawSeed = r.seed;
      const rawFloors = r.floors;
      const rawShots = r.screenshotsEnabled;
      const rawRenderer: unknown = r.rendererMode;
      const rawFp = r.framePacing;
      let normalizedRenderer: 'hardware-gpu' | 'software-60hz' | undefined;
      if (rawRenderer !== undefined) {
        if (rawRenderer === 'hardware-gpu' || rawRenderer === 'software-60hz') {
          normalizedRenderer = rawRenderer;
        } else {
          errors.push(`${prefix}: ${rLabel} has invalid rendererMode=${safeString(rawRenderer)}`);
        }
      }
      safeRuns.push({
        ...(rawSeed !== undefined ? { seed: rawSeed } : {}),
        ...(rawFloors !== undefined ? { floors: rawFloors } : {}),
        ...(rawShots !== undefined ? { screenshotsEnabled: rawShots } : {}),
        ...(normalizedRenderer !== undefined ? { rendererMode: normalizedRenderer } : {}),
        runLabel: rLabel,
        motion: rMotion,
        ...(rawFp !== undefined ? { framePacing: rawFp } : {}),
        battleEntries: r.battleEntries,
      });
    }
  } catch {
    return [`${prefix}: unreadable runs input`];
  }
  for (const run of safeRuns) {
    if (run.seed !== undefined && !Number.isFinite(run.seed)) {
      errors.push(`${prefix}: ${run.runLabel} has non-finite seed=${safeString(run.seed)}`);
    }
    if (run.floors !== undefined && (!Number.isInteger(run.floors) || run.floors <= 0)) {
      errors.push(`${prefix}: ${run.runLabel} has invalid floors=${safeString(run.floors)}`);
    }
  }
  if (safeRuns.length >= 2) {
    const withShots = safeRuns.filter((r) => r.screenshotsEnabled === true);
    const withoutShots = safeRuns.filter((r) => r.screenshotsEnabled !== true);
    if (withShots.length > 0 && withoutShots.length > 0) {
      errors.push(
        `${prefix}: mixed screenshotsEnabled runs ([ON: ${withShots.map((r) => r.runLabel).join(', ')}] vs [OFF: ${withoutShots.map((r) => r.runLabel).join(', ')}]) — cannot mix screenshot-enabled and screenshot-disabled runs in cross-run comparison`,
      );
    }
    const validFloorRuns = safeRuns.filter(
      (r) => typeof r.floors === 'number' && Number.isInteger(r.floors) && r.floors > 0,
    );
    const missingFloorRuns = safeRuns.filter((r) => r.floors === undefined);
    const distinctFloors = new Set(validFloorRuns.map((r) => r.floors as number));
    if (distinctFloors.size >= 2 || (validFloorRuns.length > 0 && missingFloorRuns.length > 0)) {
      errors.push(
        `${prefix}: mixed floor targets ([${[...distinctFloors].sort((a, b) => a - b).join(', ')}]${missingFloorRuns.length > 0 ? `, missing: ${missingFloorRuns.map((r) => r.runLabel).join(', ')}` : ''}) — cannot compare runs with different floor counts`,
      );
    }
    const definedRendererRuns = safeRuns.filter((r) => r.rendererMode !== undefined);
    const missingRendererRuns = safeRuns.filter((r) => r.rendererMode === undefined);
    const distinctRenderers = new Set(definedRendererRuns.map((r) => r.rendererMode as string));
    if (
      distinctRenderers.size >= 2 ||
      (definedRendererRuns.length > 0 && missingRendererRuns.length > 0)
    ) {
      errors.push(
        `${prefix}: mixed renderer modes ([${[...distinctRenderers].sort().join(', ')}]${missingRendererRuns.length > 0 ? `, missing: ${missingRendererRuns.map((r) => r.runLabel).join(', ')}` : ''}) — cannot compare runs across different renderer modes`,
      );
    }
  }
  const round2 = (v: number): number => Math.round(v * 100) / 100;
  const mean = (vals: readonly number[]): number =>
    vals.reduce((acc, v) => acc + v, 0) / vals.length;

  interface ProcessedBattleRun {
    readonly seed?: number;
    readonly hasExplicitSeed: boolean;
    readonly floors?: number;
    readonly rendererMode?: 'hardware-gpu' | 'software-60hz';
    readonly runLabel: string;
    readonly motion: MotionPreset;
    readonly rawEntryCount: number;
    readonly lowHzFilteredCount: number;
    readonly hzSamples: readonly number[];
    readonly nonBossDurations: readonly number[];
    readonly bossDurations: readonly number[];
  }
  const processedRuns: ProcessedBattleRun[] = [];

  for (const run of safeRuns) {
    const runHzSamples: number[] = [];
    const runNonBossDurations: number[] = [];
    const runBossDurations: number[] = [];
    let runRawEntries = 0;
    let runLowHzFiltered = 0;

    let rawRunMedianMs: unknown;
    let rawRunEffectiveHz: unknown;
    let hasRunFramePacing = false;
    try {
      const rf = run.framePacing;
      if (rf !== undefined) {
        if (typeof rf !== 'object' || rf === null || Array.isArray(rf)) {
          errors.push(`${run.runLabel}: invalid run framePacing (expected object)`);
        } else {
          hasRunFramePacing = true;
          rawRunMedianMs = rf.medianMs;
          rawRunEffectiveHz = rf.effectiveHz;
        }
      }
    } catch {
      errors.push(`${run.runLabel}: unreadable run framePacing`);
    }
    const hasRunMedian =
      typeof rawRunMedianMs === 'number' && effectiveHzFromMedianMs(rawRunMedianMs) > 0;
    if (rawRunMedianMs !== undefined && !hasRunMedian) {
      errors.push(
        `${run.runLabel}: invalid/unmeasured run framePacing medianMs=${safeString(rawRunMedianMs)}ms`,
      );
    }
    if (
      rawRunEffectiveHz !== undefined &&
      (typeof rawRunEffectiveHz !== 'number' || !Number.isFinite(rawRunEffectiveHz) || rawRunEffectiveHz <= 0)
    ) {
      errors.push(
        `${run.runLabel}: invalid run framePacing effectiveHz=${safeString(rawRunEffectiveHz)}`,
      );
    }
    const runMedianMs = hasRunMedian ? (rawRunMedianMs as number) : 0;
    const runEffectiveHz =
      hasRunMedian && hasRunFramePacing
        ? resolveEffectiveMeasuredHz({
            medianMs: rawRunMedianMs as number,
            ...(typeof rawRunEffectiveHz === 'number' ? { effectiveHz: rawRunEffectiveHz } : {}),
          })
        : 0;
    if (runEffectiveHz > 0) {
      runHzSamples.push(runEffectiveHz);
    }

    let entriesIsArray = false;
    let entriesLenValid = false;
    let entriesLen = 0;
    try {
      entriesIsArray = Array.isArray(run.battleEntries);
      if (entriesIsArray) {
        const rawEntriesLen: unknown = run.battleEntries.length;
        if (typeof rawEntriesLen === 'number' && Number.isInteger(rawEntriesLen) && rawEntriesLen >= 0) {
          entriesLenValid = true;
          entriesLen = rawEntriesLen;
        }
      }
    } catch {
      entriesIsArray = false;
    }
    if (!entriesIsArray || !entriesLenValid) {
      errors.push(`${prefix}: ${run.runLabel}: invalid battleEntries (expected array)`);
      processedRuns.push({
        ...(typeof run.seed === 'number' && Number.isFinite(run.seed) ? { seed: run.seed } : {}),
        hasExplicitSeed: run.seed !== undefined,
        ...(typeof run.floors === 'number' && Number.isFinite(run.floors) ? { floors: run.floors } : {}),
        ...(run.rendererMode !== undefined ? { rendererMode: run.rendererMode } : {}),
        runLabel: run.runLabel,
        motion: run.motion,
        rawEntryCount: 0,
        lowHzFilteredCount: 0,
        hzSamples: runHzSamples,
        nonBossDurations: [],
        bossDurations: [],
      });
      continue;
    }
    if (entriesLen > MAX_VALIDATION_BATTLE_ENTRIES) {
      errors.push(
        `${prefix}: ${run.runLabel}: battleEntries length ${entriesLen} exceeds max ${MAX_VALIDATION_BATTLE_ENTRIES}`,
      );
      processedRuns.push({
        ...(typeof run.seed === 'number' && Number.isFinite(run.seed) ? { seed: run.seed } : {}),
        hasExplicitSeed: run.seed !== undefined,
        ...(typeof run.floors === 'number' && Number.isFinite(run.floors) ? { floors: run.floors } : {}),
        ...(run.rendererMode !== undefined ? { rendererMode: run.rendererMode } : {}),
        runLabel: run.runLabel,
        motion: run.motion,
        rawEntryCount: 0,
        lowHzFilteredCount: 0,
        hzSamples: runHzSamples,
        nonBossDurations: [],
        bossDurations: [],
      });
      continue;
    }
    const cachedRunEffectiveHz =
      typeof rawRunEffectiveHz === 'number' ? rawRunEffectiveHz : undefined;
    let invalidEntryCount = 0;
    for (let entryIdx = 0; entryIdx < entriesLen; entryIdx += 1) {
      let hasOwn = false;
      let rawEntry: unknown;
      try {
        hasOwn = Object.prototype.hasOwnProperty.call(run.battleEntries, entryIdx);
        if (hasOwn) {
          rawEntry = run.battleEntries[entryIdx];
        }
      } catch {
        errors.push(`${prefix}: ${run.runLabel}: unreadable battleEntries[${entryIdx}]`);
        break;
      }
      if (!hasOwn) {
        errors.push(`${prefix}: ${run.runLabel}: sparse battleEntries hole at index ${entryIdx}`);
        break;
      }
      let entry: BattleEntryMetric | null = null;
      try {
        if (typeof rawEntry === 'object' && rawEntry !== null && !Array.isArray(rawEntry)) {
          const rec = rawEntry as BattleEntryMetric;
          const segmentBattleIndex = rec.segmentBattleIndex;
          const segmentMedianMs = rec.segmentMedianMs;
          const segmentEffectiveHz = rec.segmentEffectiveHz;
          const expectedInputUnlockMs = rec.expectedInputUnlockMs;
          const effectiveHz = rec.effectiveHz;
          entry = {
            battleIndex: rec.battleIndex,
            ...(segmentBattleIndex !== undefined ? { segmentBattleIndex } : {}),
            ...(segmentMedianMs !== undefined ? { segmentMedianMs } : {}),
            ...(segmentEffectiveHz !== undefined ? { segmentEffectiveHz } : {}),
            floor: rec.floor,
            isBoss: rec.isBoss,
            speciesId: safeString(rec.speciesId),
            expectedTotalMs: rec.expectedTotalMs,
            ...(expectedInputUnlockMs !== undefined ? { expectedInputUnlockMs } : {}),
            hudVisibleMs: rec.hudVisibleMs,
            entranceDurationMs: rec.entranceDurationMs,
            frameCount: rec.frameCount,
            medianMs: rec.medianMs,
            ...(effectiveHz !== undefined ? { effectiveHz } : {}),
            maxFrameMs: rec.maxFrameMs,
            p95FrameMs: rec.p95FrameMs,
            droppedFramesVsMedian: rec.droppedFramesVsMedian,
            maxExcessOverMedianMs: rec.maxExcessOverMedianMs,
            framesOver20ms: rec.framesOver20ms,
            framesOver33ms: rec.framesOver33ms,
            framesOver50ms: rec.framesOver50ms,
            longTasksCount: rec.longTasksCount,
            longTasksMaxMs: rec.longTasksMaxMs,
          };
        }
      } catch {
        entry = null;
      }
      if (entry === null) {
        errors.push(`${prefix}: ${run.runLabel}: invalid battleEntries[${entryIdx}] (expected object)`);
        invalidEntryCount += 1;
        if (invalidEntryCount >= 8) break;
        continue;
      }
      runRawEntries += 1;
      const battleIdxLabel = safeString(entry.battleIndex);
      if (
        entry.effectiveHz !== undefined &&
        (!Number.isFinite(entry.effectiveHz) || entry.effectiveHz <= 0)
      ) {
        errors.push(
          `${run.runLabel}: battle #${battleIdxLabel} (${entry.speciesId}) had invalid effectiveHz=${safeString(entry.effectiveHz)}`,
        );
      }
      if (
        entry.segmentMedianMs !== undefined &&
        effectiveHzFromMedianMs(entry.segmentMedianMs) <= 0
      ) {
        errors.push(
          `${run.runLabel}: battle #${battleIdxLabel} (${entry.speciesId}) had invalid segmentMedianMs=${safeString(entry.segmentMedianMs)}`,
        );
      }
      if (
        entry.segmentEffectiveHz !== undefined &&
        (!Number.isFinite(entry.segmentEffectiveHz) || entry.segmentEffectiveHz <= 0)
      ) {
        errors.push(
          `${run.runLabel}: battle #${battleIdxLabel} (${entry.speciesId}) had invalid segmentEffectiveHz=${safeString(entry.segmentEffectiveHz)}`,
        );
      }
      if (
        entry.effectiveHz !== undefined &&
        Number.isFinite(entry.effectiveHz) &&
        entry.effectiveHz > 0 &&
        isNonNegInt(entry.frameCount) &&
        entry.frameCount > 0 &&
        effectiveHzFromMedianMs(entry.medianMs) > 0 &&
        Math.abs(effectiveHzFromMedianMs(entry.medianMs) - Math.round(entry.effectiveHz)) > 1
      ) {
        errors.push(
          `${run.runLabel}: battle #${battleIdxLabel} (${entry.speciesId}) had inconsistent effectiveHz=${entry.effectiveHz}Hz vs medianMs=${entry.medianMs}ms (expected ~${effectiveHzFromMedianMs(entry.medianMs)}Hz)`,
        );
      }
      if (
        entry.segmentMedianMs !== undefined &&
        effectiveHzFromMedianMs(entry.segmentMedianMs) > 0 &&
        entry.segmentEffectiveHz !== undefined &&
        Number.isFinite(entry.segmentEffectiveHz) &&
        entry.segmentEffectiveHz > 0 &&
        Math.abs(
          effectiveHzFromMedianMs(entry.segmentMedianMs) - Math.round(entry.segmentEffectiveHz),
        ) > 1
      ) {
        errors.push(
          `${run.runLabel}: battle #${battleIdxLabel} (${entry.speciesId}) had inconsistent segmentEffectiveHz=${entry.segmentEffectiveHz}Hz vs segmentMedianMs=${entry.segmentMedianMs}ms (expected ~${effectiveHzFromMedianMs(entry.segmentMedianMs)}Hz)`,
        );
      }
      if (
        !isFiniteNonNeg(entry.hudVisibleMs) ||
        !isFiniteNonNeg(entry.p95FrameMs) ||
        !isNonNegInt(entry.framesOver20ms) ||
        !isNonNegInt(entry.framesOver33ms) ||
        !isNonNegInt(entry.framesOver50ms) ||
        !isNonNegInt(entry.droppedFramesVsMedian) ||
        !isFiniteNonNeg(entry.maxExcessOverMedianMs)
      ) {
        errors.push(
          `${run.runLabel}: battle #${battleIdxLabel} (${entry.speciesId}) had invalid battle-entry metrics (hudVisibleMs=${safeString(entry.hudVisibleMs)}, p95=${safeString(entry.p95FrameMs)}, over20=${safeString(entry.framesOver20ms)}, over33=${safeString(entry.framesOver33ms)}, over50=${safeString(entry.framesOver50ms)}, dropped=${safeString(entry.droppedFramesVsMedian)}, excess=${safeString(entry.maxExcessOverMedianMs)}ms)`,
        );
      } else if (
        isNonNegInt(entry.frameCount) &&
        entry.frameCount > 0 &&
        Number.isFinite(entry.medianMs) &&
        entry.medianMs > 0 &&
        Number.isFinite(entry.maxFrameMs) &&
        entry.maxFrameMs >= 0 &&
        (entry.medianMs > entry.p95FrameMs + 0.05 ||
          entry.p95FrameMs > entry.maxFrameMs + 0.05 ||
          entry.framesOver50ms > entry.framesOver33ms ||
          entry.framesOver33ms > entry.framesOver20ms ||
          entry.framesOver20ms > entry.frameCount ||
          entry.droppedFramesVsMedian > entry.frameCount ||
          (entry.framesOver50ms > 0 && entry.maxFrameMs < 49.99) ||
          (entry.maxFrameMs > 50.01 && entry.framesOver50ms === 0) ||
          (entry.framesOver33ms > 0 && entry.maxFrameMs < 33.29) ||
          (entry.maxFrameMs > 33.31 && entry.framesOver33ms === 0) ||
          (entry.framesOver20ms > 0 && entry.maxFrameMs < 19.99) ||
          (entry.maxFrameMs > 20.01 && entry.framesOver20ms === 0) ||
          (entry.maxFrameMs > entry.medianMs * 1.5 + 0.05 && entry.droppedFramesVsMedian === 0) ||
          (entry.droppedFramesVsMedian > 0 && entry.maxFrameMs < entry.medianMs * 1.5 - 0.05) ||
          hasInconsistentQuantileBuckets({
            totalFrames: entry.frameCount,
            medianMs: entry.medianMs,
            quantiles: [
              [0.5, entry.medianMs],
              [0.95, entry.p95FrameMs],
            ],
            over20ms: entry.framesOver20ms,
            over33ms: entry.framesOver33ms,
            over50ms: entry.framesOver50ms,
            droppedFramesVsMedian: entry.droppedFramesVsMedian,
          }) ||
          Math.abs(entry.maxExcessOverMedianMs - Math.max(0, entry.maxFrameMs - entry.medianMs)) > 0.1)
      ) {
        errors.push(
          `${run.runLabel}: battle #${battleIdxLabel} (${entry.speciesId}) had inconsistent battle-entry quantiles/buckets (median=${entry.medianMs}ms, p95=${entry.p95FrameMs}ms, max=${entry.maxFrameMs}ms, excess=${entry.maxExcessOverMedianMs}ms, over20=${entry.framesOver20ms}, over33=${entry.framesOver33ms}, over50=${entry.framesOver50ms}, dropped=${entry.droppedFramesVsMedian}, frames=${entry.frameCount})`,
        );
      }
      if (
        isFiniteNonNeg(entry.hudVisibleMs) &&
        isFiniteNonNeg(entry.entranceDurationMs) &&
        entry.hudVisibleMs > entry.entranceDurationMs + 0.05
      ) {
        errors.push(
          `${run.runLabel}: battle #${battleIdxLabel} (${entry.speciesId}) had hudVisibleMs=${entry.hudVisibleMs}ms > entranceDurationMs=${entry.entranceDurationMs}ms`,
        );
      }
      const hasSegmentMedian =
        entry.segmentMedianMs !== undefined &&
        effectiveHzFromMedianMs(entry.segmentMedianMs) > 0;
      const segHzOnly =
        !hasSegmentMedian &&
        typeof entry.segmentEffectiveHz === 'number' &&
        Number.isFinite(entry.segmentEffectiveHz) &&
        entry.segmentEffectiveHz > 0
          ? resolveEffectiveMeasuredHz({ effectiveHz: entry.segmentEffectiveHz })
          : 0;
      const segHzDerivedMedianMs = segHzOnly > 0 ? 1000 / segHzOnly : 0;
      const hasPositiveEntryMedian = effectiveHzFromMedianMs(entry.medianMs) > 0;
      const hasOwnEntryMedian =
        hasPositiveEntryMedian &&
        isNonNegInt(entry.frameCount) &&
        entry.frameCount >= MIN_BATTLE_ENTRY_FRAMES_FOR_OWN_HZ;
      // [R65-1] Place `segHzOnly` in segment-level precedence right after `hasSegmentMedian`
      // so low-Hz `segHzOnly` entries scale both stall threshold and entrance wall budgets
      // against segment pacing rather than falling back to 0ms or a 60Hz run median.
      const entryMedianMs = hasSegmentMedian
        ? entry.segmentMedianMs!
        : segHzOnly > 0
          ? segHzDerivedMedianMs
          : hasRunMedian
            ? runMedianMs
            : hasOwnEntryMedian
              ? entry.medianMs
              : 0;
      const baselineMedianMs = hasSegmentMedian
        ? entry.segmentMedianMs!
        : segHzOnly > 0
          ? segHzDerivedMedianMs
          : runMedianMs;
      const baselineReportedHz = hasSegmentMedian
        ? entry.segmentEffectiveHz
        : segHzOnly > 0
          ? entry.segmentEffectiveHz
          : hasRunMedian
            ? cachedRunEffectiveHz
            : undefined;
      const entryReportedHz = hasSegmentMedian
        ? entry.segmentEffectiveHz
        : segHzOnly > 0
          ? entry.segmentEffectiveHz
          : hasRunMedian
            ? cachedRunEffectiveHz
            : hasOwnEntryMedian
              ? entry.effectiveHz
              : undefined;
      const rawEntryResolvedHz = resolveEffectiveMeasuredHz({
        medianMs: entryMedianMs,
        effectiveHz: entryReportedHz,
      });
      const entryResolvedHz =
        segHzOnly > 0 && rawEntryResolvedHz > 0
          ? Math.min(rawEntryResolvedHz, segHzOnly)
          : segHzOnly > 0
            ? segHzOnly
            : rawEntryResolvedHz;
      const resolvedHzDerivedMedianMs = entryResolvedHz > 0 ? 1000 / entryResolvedHz : 0;
      const effectiveEntryMedianMs =
        entryMedianMs > 0 ? entryMedianMs : resolvedHzDerivedMedianMs;
      const ownReportedHz =
        entry.effectiveHz !== undefined
          ? entry.effectiveHz
          : hasOwnEntryMedian &&
              Number.isFinite(baselineMedianMs) &&
              baselineMedianMs > 0 &&
              entry.medianMs === baselineMedianMs
            ? baselineReportedHz
            : undefined;
      const ownResolvedHz = hasOwnEntryMedian
        ? resolveEffectiveMeasuredHz({ medianMs: entry.medianMs, effectiveHz: ownReportedHz })
        : 0;
      if (
        isNonNegInt(entry.frameCount) &&
        entry.frameCount > 0 &&
        (!hasPositiveEntryMedian || entryResolvedHz <= 0 || (hasOwnEntryMedian && ownResolvedHz <= 0))
      ) {
        errors.push(
          `${run.runLabel}: battle #${battleIdxLabel} (${entry.speciesId}) had unmeasured 0Hz frame pacing (medianMs=${safeString(entry.medianMs)}ms, baseline=${round2(effectiveEntryMedianMs)}ms)`,
        );
      }
      // For stall thresholding, use the faster (stricter) of battle-entry vs segment/run pacing
      // so a 60Hz battle stall (>50ms) can NEVER hide behind a later 24Hz segment degradation!
      const stallMedianMs =
        hasOwnEntryMedian && effectiveEntryMedianMs > 0
          ? Math.min(entry.medianMs, effectiveEntryMedianMs)
          : effectiveEntryMedianMs;
      const measuredLowHz =
        (entryResolvedHz > 0 && entryResolvedHz < CANONICAL_MIN_60HZ) ||
        isLowHzFramePacing({
          medianMs: entryMedianMs,
          effectiveHz: entryReportedHz,
        });
      const fastestStallHz = Math.max(ownResolvedHz, entryResolvedHz);
      const measuredLowHzForStall = fastestStallHz > 0 && fastestStallHz < CANONICAL_MIN_60HZ;
      if (requireCanonical60Hz) {
        const canonicalWorstHz =
          ownResolvedHz > 0 && entryResolvedHz > 0
            ? Math.min(ownResolvedHz, entryResolvedHz)
            : ownResolvedHz > 0
              ? ownResolvedHz
              : entryResolvedHz;
        if (canonicalWorstHz > 0 && canonicalWorstHz < CANONICAL_MIN_60HZ) {
          const worstMedian = Math.max(
            hasOwnEntryMedian ? entry.medianMs : 0,
            entryMedianMs,
            segHzOnly > 0 ? 1000 / segHzOnly : 0,
          );
          errors.push(
            `${run.runLabel}: battle #${battleIdxLabel} (${entry.speciesId}) canonical 60Hz degraded to ${canonicalWorstHz}Hz (< ${CANONICAL_MIN_60HZ}Hz, median=${round2(worstMedian)}ms)`,
          );
        }
      }
      const isLowHz = !requireCanonical60Hz && measuredLowHz;
      const isLowHzForStall = !requireCanonical60Hz && measuredLowHzForStall;
      if (entryResolvedHz > 0) {
        runHzSamples.push(entryResolvedHz);
      }
      if (ownResolvedHz > 0) {
        runHzSamples.push(ownResolvedHz);
      }
      const hasBaselineHzContext =
        (Number.isFinite(baselineMedianMs) && baselineMedianMs > 0) || segHzOnly > 0;
      if (hasOwnEntryMedian && hasBaselineHzContext) {
        const ownHz = ownResolvedHz;
        const baselineHz =
          segHzOnly > 0
            ? segHzOnly
            : resolveEffectiveMeasuredHz({
                medianMs: baselineMedianMs,
                effectiveHz: baselineReportedHz,
              });
        if (ownHz > 0 && baselineHz > 0) {
          const maxPair = Math.max(ownHz, baselineHz);
          const minPair = Math.min(ownHz, baselineHz);
          const intraEntryDrift = round2(((maxPair - minPair) / maxPair) * 100);
          const crosses50 = minPair < CANONICAL_MIN_60HZ && maxPair >= CANONICAL_MIN_60HZ;
          if (intraEntryDrift >= 20 || crosses50) {
            const baselineKind = hasSegmentMedian || segHzOnly > 0 ? 'segment' : 'run';
            errors.push(
              `${run.runLabel}: battle #${battleIdxLabel} (${entry.speciesId}) effectiveHz drifted vs ${baselineKind} (${ownHz}Hz vs ${baselineKind} ${baselineHz}Hz, drift=${intraEntryDrift}%)`,
            );
          }
        }
      }
      // Phaser TimeStep clamps delta to 16.67ms during its initial 120-frame startup cooldown,
      // then passes real delta clamped to ExploreScene.MAX_DELTA_SEC (50ms). Therefore:
      // - Upper bound scales by medianMs/16.67 at low Hz to allow legitimate startup-cooldown battles.
      // - Lower bound scales only below 20Hz (>50ms/frame), catching skipped entrances even after
      //   cooldown converges to real-time 1x speed (~1080ms at 24Hz --gpu).
      // - Symmetrical 2+-missed-vsync stall threshold:
      //   * At canonical >=50Hz (<=20ms), >50ms allows a single 1-vsync jitter (33.4ms) with 0 LongTasks.
      //   * At low-Hz (<50Hz, e.g. 24Hz --gpu 41.7ms), max(50, 2.5*median) (104.25ms) allows a single
      //     1-vsync compositor tick (83.4ms) with 0 LongTasks while still catching 3-vsync (125ms+) stalls;
      //     any main-thread LongTask >50ms still fails independently below.
      const minWallScale =
        isLowHz && effectiveEntryMedianMs > 50 ? effectiveEntryMedianMs / 50 : 1;
      const maxWallScale = isLowHz ? effectiveEntryMedianMs / 16.67 : 1;
      const stallThresholdMs = isLowHzForStall ? Math.max(50, stallMedianMs * 2.5) : 50;

      if (!isNonNegInt(entry.frameCount) || entry.frameCount <= 0) {
        errors.push(
          `${run.runLabel}: battle #${battleIdxLabel} (${entry.speciesId}) captured ${safeString(entry.frameCount)} frames during battle entrance`,
        );
      }
      if (isLowHzForStall) {
        if (!Number.isFinite(entry.maxFrameMs) || entry.maxFrameMs < 0 || entry.maxFrameMs > stallThresholdMs) {
          const medianLabel = hasSegmentMedian || segHzOnly > 0 ? 'segmentMedian' : 'runMedian';
          errors.push(
            `${run.runLabel}: battle #${battleIdxLabel} (${entry.speciesId}) exceeded low-Hz stall threshold ${round2(stallThresholdMs)}ms (max=${safeString(entry.maxFrameMs)}ms, ${medianLabel}=${round2(stallMedianMs)}ms)`,
          );
        }
      } else if (
        !isNonNegInt(entry.framesOver50ms) ||
        !Number.isFinite(entry.maxFrameMs) ||
        entry.maxFrameMs < 0
      ) {
        errors.push(
          `${run.runLabel}: battle #${battleIdxLabel} (${entry.speciesId}) had invalid battle-entry stall metrics (framesOver50ms=${safeString(entry.framesOver50ms)}, max=${safeString(entry.maxFrameMs)}ms)`,
        );
      } else if (entry.framesOver50ms > 0 || entry.maxFrameMs > 50) {
        errors.push(
          `${run.runLabel}: battle #${battleIdxLabel} (${entry.speciesId}) had ${entry.framesOver50ms} battle-entry frame(s) > 50ms (max=${entry.maxFrameMs}ms)`,
        );
      }
      if (
        !isNonNegInt(entry.longTasksCount) ||
        !Number.isFinite(entry.longTasksMaxMs) ||
        entry.longTasksMaxMs < 0 ||
        (entry.longTasksCount === 0 && entry.longTasksMaxMs > 0) ||
        (entry.longTasksCount > 0 && entry.longTasksMaxMs <= 0)
      ) {
        errors.push(
          `${run.runLabel}: battle #${battleIdxLabel} (${entry.speciesId}) had invalid LongTask metrics (count=${safeString(entry.longTasksCount)}, max=${safeString(entry.longTasksMaxMs)}ms) during battle entrance`,
        );
      } else if (entry.longTasksCount > 0) {
        errors.push(
          `${run.runLabel}: battle #${battleIdxLabel} (${entry.speciesId}) had ${entry.longTasksCount} LongTask(s) during battle entrance (max=${entry.longTasksMaxMs}ms)`,
        );
      }
      const expectedTotalValid =
        Number.isFinite(entry.expectedTotalMs) && entry.expectedTotalMs > 0;
      const expectedUnlockValid =
        entry.expectedInputUnlockMs === undefined ||
        (Number.isFinite(entry.expectedInputUnlockMs) &&
          entry.expectedInputUnlockMs > 0 &&
          (!expectedTotalValid || entry.expectedInputUnlockMs <= entry.expectedTotalMs + 0.05));
      if (!expectedTotalValid || !expectedUnlockValid) {
        errors.push(
          `${run.runLabel}: battle #${battleIdxLabel} (${entry.speciesId}) had invalid expectedTotalMs=${safeString(entry.expectedTotalMs)}ms / expectedInputUnlockMs=${safeString(entry.expectedInputUnlockMs)}ms`,
        );
      }
      const targetUnlockMs = entry.expectedInputUnlockMs ?? entry.expectedTotalMs;
      const targetUnlockFinite = typeof targetUnlockMs === 'number' && Number.isFinite(targetUnlockMs);
      const upperBudgetMs = targetUnlockFinite ? targetUnlockMs * maxWallScale + 600 : Number.NaN;
      const lowerBudgetMs = targetUnlockFinite ? targetUnlockMs * minWallScale * 0.7 : Number.NaN;
      if (
        !Number.isFinite(entry.entranceDurationMs) ||
        entry.entranceDurationMs < 0 ||
        !targetUnlockFinite ||
        targetUnlockMs <= 0 ||
        !Number.isFinite(upperBudgetMs) ||
        !Number.isFinite(lowerBudgetMs)
      ) {
        errors.push(
          `${run.runLabel}: battle #${battleIdxLabel} (${entry.speciesId}) had invalid entranceDurationMs=${safeString(entry.entranceDurationMs)}ms or budget (expected=${safeString(targetUnlockMs)}ms)`,
        );
      } else if (expectedTotalValid && expectedUnlockValid) {
        if (entry.entranceDurationMs > upperBudgetMs) {
          errors.push(
            `${run.runLabel}: battle #${battleIdxLabel} (${entry.speciesId}) entranceDurationMs=${entry.entranceDurationMs}ms exceeded budget ${round2(upperBudgetMs)}ms (expected=${targetUnlockMs}ms, maxWallScale=${round2(maxWallScale)})`,
          );
        }
        if (entry.entranceDurationMs < lowerBudgetMs) {
          errors.push(
            `${run.runLabel}: battle #${battleIdxLabel} (${entry.speciesId}) entranceDurationMs=${entry.entranceDurationMs}ms fell below lower bound ${round2(lowerBudgetMs)}ms (expected=${targetUnlockMs}ms, minWallScale=${round2(minWallScale)})`,
          );
        }
      }
      // At low-Hz (e.g. --gpu 24Hz), Battle #1 of each browser load segment overlaps Phaser's
      // 120-frame startup cooldown; ALWAYS exclude `(segmentBattleIndex ?? battleIndex) === 1`
      // from cross-mode averages (never fall back to comparing single-battle cooldown runs).
      if (isLowHz && (entry.segmentBattleIndex ?? entry.battleIndex) === 1) {
        runLowHzFiltered += 1;
        continue;
      }
      if (Number.isFinite(entry.entranceDurationMs) && entry.entranceDurationMs >= 0) {
        if (entry.isBoss) {
          runBossDurations.push(entry.entranceDurationMs);
        } else {
          runNonBossDurations.push(entry.entranceDurationMs);
        }
      }
    }

    processedRuns.push({
      ...(typeof run.seed === 'number' && Number.isFinite(run.seed) ? { seed: run.seed } : {}),
      hasExplicitSeed: run.seed !== undefined,
      ...(typeof run.floors === 'number' && Number.isFinite(run.floors) ? { floors: run.floors } : {}),
      ...(run.rendererMode !== undefined ? { rendererMode: run.rendererMode } : {}),
      runLabel: run.runLabel,
      motion: run.motion,
      rawEntryCount: runRawEntries,
      lowHzFilteredCount: runLowHzFiltered,
      hzSamples: runHzSamples,
      nonBossDurations: runNonBossDurations,
      bossDurations: runBossDurations,
    });
  }

  if (motionOption === 'both') {
    const validateCrossMotionGroup = (
      groupRuns: readonly ProcessedBattleRun[],
      scopePrefix: string,
    ): void => {
      const presentModes = new Set<MotionPreset>();
      const rawEntryCounts: Record<MotionPreset, number> = {
        normal: 0,
        'os-reduced': 0,
        'ui-reduced': 0,
      };
      const lowHzFilteredCounts: Record<MotionPreset, number> = {
        normal: 0,
        'os-reduced': 0,
        'ui-reduced': 0,
      };
      const presetHzSamples: Record<MotionPreset, number[]> = {
        normal: [],
        'os-reduced': [],
        'ui-reduced': [],
      };
      // Per-run macro means prevent `--verify-determinism` (2 normal runs vs 1 reduced run)
      // or uneven battle counts across runs from skewing cross-motion comparisons.
      const nonBossRunMeans: Record<MotionPreset, number[]> = {
        normal: [],
        'os-reduced': [],
        'ui-reduced': [],
      };
      const bossRunMeans: Record<MotionPreset, number[]> = {
        normal: [],
        'os-reduced': [],
        'ui-reduced': [],
      };

      for (const proc of groupRuns) {
        presentModes.add(proc.motion);
        rawEntryCounts[proc.motion] += proc.rawEntryCount;
        lowHzFilteredCounts[proc.motion] += proc.lowHzFilteredCount;
        for (let hi = 0; hi < proc.hzSamples.length; hi += 1) {
          presetHzSamples[proc.motion].push(proc.hzSamples[hi]!);
        }
        if (proc.nonBossDurations.length > 0) {
          nonBossRunMeans[proc.motion].push(mean(proc.nonBossDurations));
        }
        if (proc.bossDurations.length > 0) {
          bossRunMeans[proc.motion].push(mean(proc.bossDurations));
        }
      }

      const resolvePresetHzBounds = (
        preset: MotionPreset,
      ): {
        readonly minHz: number;
        readonly maxHz: number;
        readonly hasLowHz: boolean;
        readonly hasHighHz: boolean;
      } | null => {
        const hzVals = presetHzSamples[preset].filter((hz) => Number.isFinite(hz) && hz > 0);
        if (hzVals.length === 0) return null;
        let minHz = hzVals[0]!;
        let maxHz = hzVals[0]!;
        for (let hi = 1; hi < hzVals.length; hi += 1) {
          const h = hzVals[hi]!;
          if (h < minHz) minHz = h;
          if (h > maxHz) maxHz = h;
        }
        return {
          minHz,
          maxHz,
          hasLowHz: minHz < CANONICAL_MIN_60HZ,
          hasHighHz: maxHz >= CANONICAL_MIN_60HZ,
        };
      };
      const presetsPresent: readonly MotionPreset[] = ['normal', 'os-reduced', 'ui-reduced'];
      const boundsByPreset = new Map<
        MotionPreset,
        NonNullable<ReturnType<typeof resolvePresetHzBounds>>
      >();
      for (const preset of presetsPresent) {
        const b = resolvePresetHzBounds(preset);
        if (b === null) {
          if (rawEntryCounts[preset] > 0) {
            errors.push(
              `${scopePrefix}: ${preset} had ${rawEntryCounts[preset]} battle entry(ies) with unmeasured 0Hz frame pacing — non-comparable across refresh rates`,
            );
          }
          continue;
        }
        boundsByPreset.set(preset, b);
        const intraDriftPct = b.maxHz > 0 ? round2(((b.maxHz - b.minHz) / b.maxHz) * 100) : 0;
        if (intraDriftPct >= 20 || (b.hasLowHz && b.hasHighHz)) {
          errors.push(
            `${scopePrefix}: intra-preset effectiveHz spread in ${preset} (${b.minHz}Hz..${b.maxHz}Hz, drift=${intraDriftPct}% — non-comparable across refresh rates)`,
          );
        }
      }
      const presetPairs: ReadonlyArray<readonly [MotionPreset, MotionPreset]> = [
        ['normal', 'os-reduced'],
        ['normal', 'ui-reduced'],
        ['os-reduced', 'ui-reduced'],
      ];
      for (const [presetA, presetB] of presetPairs) {
        const boundsA = boundsByPreset.get(presetA);
        const boundsB = boundsByPreset.get(presetB);
        if (boundsA === undefined || boundsB === undefined) continue;
        const maxHz = Math.max(boundsA.maxHz, boundsB.maxHz);
        const minHz = Math.min(boundsA.minHz, boundsB.minHz);
        const driftPct = maxHz > 0 ? round2(((maxHz - minHz) / maxHz) * 100) : 0;
        const crossesLowHz =
          boundsA.hasLowHz !== boundsB.hasLowHz || boundsA.hasHighHz !== boundsB.hasHighHz;
        if (driftPct >= 20 || crossesLowHz) {
          errors.push(
            `${scopePrefix}: cross-preset effectiveHz mismatch (${presetA} ${boundsA.minHz}..${boundsA.maxHz}Hz vs ${presetB} ${boundsB.minHz}..${boundsB.maxHz}Hz, drift=${driftPct}% — non-comparable across refresh rates)`,
          );
        }
      }
      const isCooldownOnlyMode = (preset: MotionPreset): boolean =>
        rawEntryCounts[preset] > 0 &&
        lowHzFilteredCounts[preset] === rawEntryCounts[preset] &&
        nonBossRunMeans[preset].length === 0 &&
        bossRunMeans[preset].length === 0;

      const validatePool = (
        pool: Record<MotionPreset, number[]>,
        poolLabel: 'normal' | 'boss',
      ): void => {
        if (pool.normal.length === 0) {
          if (presentModes.has('normal') && !isCooldownOnlyMode('normal')) {
            const otherPoolCounts: string[] = [];
            if (pool['ui-reduced'].length > 0) {
              otherPoolCounts.push(`ui-reduced=${pool['ui-reduced'].length}`);
            }
            if (pool['os-reduced'].length > 0) {
              otherPoolCounts.push(`os-reduced=${pool['os-reduced'].length}`);
            }
            if (otherPoolCounts.length > 0) {
              errors.push(
                `${scopePrefix}: normal had 0 comparable ${poolLabel} battle entries to compare against other motion presets (${otherPoolCounts.join(', ')})`,
              );
            }
          }
          return;
        }
        const normalMean = mean(pool.normal);

        if (presentModes.has('ui-reduced') && !isCooldownOnlyMode('ui-reduced')) {
          if (pool['ui-reduced'].length === 0) {
            errors.push(
              `${scopePrefix}: ui-reduced had 0 comparable ${poolLabel} battle entries to compare against normal (${pool.normal.length} run(s))`,
            );
          } else {
            const uiMean = mean(pool['ui-reduced']);
            if (!(uiMean < normalMean)) {
              errors.push(
                `${scopePrefix}: ui-reduced mean ${poolLabel} battle entrance (${round2(uiMean)}ms) is not strictly shorter than normal (${round2(normalMean)}ms)`,
              );
            }
          }
        }

        if (presentModes.has('os-reduced') && !isCooldownOnlyMode('os-reduced')) {
          if (pool['os-reduced'].length === 0) {
            errors.push(
              `${scopePrefix}: os-reduced had 0 comparable ${poolLabel} battle entries to compare against normal (${pool.normal.length} run(s))`,
            );
          } else {
            const osMean = mean(pool['os-reduced']);
            if (Math.abs(osMean - normalMean) > 150) {
              errors.push(
                `${scopePrefix}: os-reduced mean ${poolLabel} battle entrance (${round2(osMean)}ms) drifted >150ms from normal (${round2(normalMean)}ms)`,
              );
            }
          }
        }
      };

      const hasNormalEntries = nonBossRunMeans.normal.length > 0 || bossRunMeans.normal.length > 0;
      if (hasNormalEntries) {
        // Validate BOTH non-boss and boss pools independently whenever present so a regressed
        // ui-reduced boss entrance can never hide behind passing non-boss battles!
        validatePool(nonBossRunMeans, 'normal');
        validatePool(bossRunMeans, 'boss');
      } else if (
        presentModes.has('normal') &&
        !isCooldownOnlyMode('normal') &&
        (nonBossRunMeans['ui-reduced'].length > 0 ||
          bossRunMeans['ui-reduced'].length > 0 ||
          nonBossRunMeans['os-reduced'].length > 0 ||
          bossRunMeans['os-reduced'].length > 0)
      ) {
        errors.push(`${scopePrefix}: normal had 0 battle entries to compare against other motion presets`);
      }
    };

    const allPresetsPresentGlobal = new Set<MotionPreset>(processedRuns.map((p) => p.motion));
    if (processedRuns.length === 0) {
      errors.push('motion=both: no runs provided — cannot perform cross-motion comparison');
    } else if (!allPresetsPresentGlobal.has('normal')) {
      errors.push(
        `motion=both: missing baseline 'normal' motion preset (present: [${[...allPresetsPresentGlobal].join(', ')}]) — cannot perform cross-motion comparison`,
      );
    } else if (allPresetsPresentGlobal.size < 2) {
      errors.push(
        `motion=both: missing paired motion preset(s) (only [${[...allPresetsPresentGlobal].join(', ')}] present across ${processedRuns.length} run(s)) — cannot perform cross-motion comparison`,
      );
    }
    const distinctSeeds: number[] = [];
    const seenSeeds = new Set<number>();
    for (const proc of processedRuns) {
      if (proc.seed !== undefined && !seenSeeds.has(proc.seed)) {
        seenSeeds.add(proc.seed);
        distinctSeeds.push(proc.seed);
      }
    }
    const unseededRuns = processedRuns.filter((proc) => !proc.hasExplicitSeed);
    if (distinctSeeds.length >= 1 && unseededRuns.length > 0) {
      errors.push(
        `motion=both: mixed seeded (${distinctSeeds.map((s) => `seed=${s}`).join(', ')}) and unseeded (${unseededRuns.map((r) => r.runLabel).join(', ')}) runs — cannot mix seeded and unseeded runs in cross-motion comparison`,
      );
    }
    if (distinctSeeds.length >= 2) {
      const allPresetsPresent = new Set<MotionPreset>(processedRuns.map((p) => p.motion));
      for (const seed of distinctSeeds) {
        const seedRuns = processedRuns.filter((proc) => proc.seed === seed);
        if (allPresetsPresent.size >= 2) {
          const seedPresets = new Set<MotionPreset>(seedRuns.map((p) => p.motion));
          if (seedPresets.size < allPresetsPresent.size) {
            const missingPresets = [...allPresetsPresent].filter((m) => !seedPresets.has(m));
            errors.push(
              `motion=both (seed=${seed}): missing paired motion preset(s) [${missingPresets.join(', ')}] (present: [${[...seedPresets].join(', ')}]) — cannot skip cross-motion comparison across mismatched seeds`,
            );
          }
        }
        validateCrossMotionGroup(seedRuns, `motion=both (seed=${seed})`);
      }
      if (unseededRuns.length > 0) {
        validateCrossMotionGroup(unseededRuns, 'motion=both (unseeded)');
      }
    } else if (distinctSeeds.length === 1) {
      validateCrossMotionGroup(
        processedRuns.filter((proc) => proc.seed === distinctSeeds[0]),
        unseededRuns.length > 0 ? `motion=both (seed=${distinctSeeds[0]})` : 'motion=both',
      );
      if (unseededRuns.length > 0) {
        validateCrossMotionGroup(unseededRuns, 'motion=both (unseeded)');
      }
    } else {
      validateCrossMotionGroup(unseededRuns, 'motion=both');
    }
  }

  return errors;
}

export async function verifyMotionPreset(
  page: CdpPage,
  preset: MotionPreset,
): Promise<MotionVerification> {
  const dom = await readDomSnapshot(page);
  return evaluateMotionPresetVerification(preset, dom);
}

/**
 * Runs a symmetrical post-ready settle (1 rAF + `settleMs`) before `markGameplayReadyAndAnchor`
 * across `normal`, `ui-reduced`, `os-reduced`, and mid-run F5 reloads so deferred boot prewarm
 * slices land symmetrically between `boot` and `gameplay` (R23 Audit #3).
 */
export async function settlePreGameplayReady(
  page: Pick<CdpPage, 'waitAnimationFrame'>,
  settleMs = 60,
): Promise<void> {
  await page.waitAnimationFrame();
  if (settleMs > 0) {
    await sleep(settleMs);
  }
}

/**
 * Invokes `.click()` directly on a visible, enabled button matching `selector` without calling
 * `scrollIntoView` or `getBoundingClientRect` (zero forced synchronous layout — used by
 * `campaign.ts` to click `.nc-save-pill` inside budgeted gameplay without polluting frame pacing).
 * Blurs active element afterward so subsequent keys stay routed to the stage.
 */
export async function dispatchDirectDomClick(
  page: Pick<CdpPage, 'evaluate'>,
  selector: string,
): Promise<boolean> {
  const clicked = await page.evaluate<boolean>(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!(el instanceof HTMLElement)) return false;
    if (el.hidden || el.closest('[hidden]') !== null) return false;
    if ('disabled' in el && Boolean(el.disabled)) return false;
    el.click();
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    return true;
  })()`);
  return clicked === true;
}

export async function configureMotionPreset(
  page: CdpPage,
  preset: MotionPreset,
): Promise<MotionVerification> {
  const preNotes: string[] = [];
  let toggledMotionButton = false;

  if (preset === 'ui-reduced') {
    const before = await readDomSnapshot(page);
    if (before.motionAttr !== 'reduced' || before.motionBtnText !== '动画：精简') {
      const clicked = await page.clickSelector('.nc-motion-btn');
      if (!clicked) {
        preNotes.push('Failed to click .nc-motion-btn');
      } else {
        toggledMotionButton = true;
        const deadline = Date.now() + 1000;
        while (Date.now() < deadline) {
          const cur = await readDomSnapshot(page);
          if (cur.motionBtnText === '动画：精简' && cur.motionAttr === 'reduced') {
            break;
          }
          await sleep(25);
        }
        // Blur button focus back to stage so Enter/Space never re-triggers the motion toggle.
        await page.evaluate<void>(
          '(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); })()',
        );
        await page.waitAnimationFrame();
      }
    }
  }
  if (!toggledMotionButton) {
    // Keep pre-verify rAF tick count symmetrical across normal, os-reduced, and already-reduced ui-reduced.
    await page.waitAnimationFrame();
  }

  const verified = await verifyMotionPreset(page, preset);
  if (preNotes.length === 0) {
    return verified;
  }
  return {
    ...verified,
    passed: false,
    notes: [...preNotes, ...verified.notes],
  };
}

/**
 * Returns true ONLY for R48 pact-setup coaching hints (`提契：...`) on `.nc-pact-hint-strip`,
 * excluding R61 (`037e2ee`) full-party `[Shift+P]` fallbacks and Batch 13N (`4d564ffd`)
 * standalone negative-net Elite Trial `契修` breakdown notes.
 */
export function isR48PactSetupHint(
  dom: Pick<DomSnapshot, 'pactHintVisible' | 'pactHintText'>,
): boolean {
  if (dom.pactHintVisible !== true) {
    return false;
  }
  const text = (dom.pactHintText ?? '').trim();
  if (text.length === 0) {
    return false;
  }
  return text.includes('提契：') && !text.includes('满编直投') && !text.includes('[Shift+P]');
}

/**
 * Minimum inter-dispatch spacing for consecutive identical turn-advancing battle
 * actions so `ExploreScene.ts` same-key double-tap discard (`0.18s` normal /
 * `0.08s` reduced, `@mon-core` `tmp-r56-battle-feel-polish`) never drops an
 * intentional sequential bot turn on either 60Hz (`16.7ms/f`) or 24Hz `--gpu` (`42.3ms/f`).
 */
export const BATTLE_SAME_ACTION_MIN_GAP_NORMAL_MS = 230;
export const BATTLE_SAME_ACTION_MIN_GAP_REDUCED_MS = 130;

export interface BattleTurnActionKey {
  readonly actionSig: string;
  readonly primaryKey: string;
}

/**
 * Resets transient scene-mirror state on mid-run F5 reload to mirror `ExploreScene.create`
 * (`src/scenes/ExploreScene.ts:6107`): clears same-action battle cadence tracking AND
 * `declinedEliteTrialKeys` so stepping onto a previously declined Elite Trial tile after reload
 * re-opens the trial modal identically to live `ExploreScene`.
 */
export function resetSceneMirrorsOnReload(
  battleCadence: Pick<BattleSameActionCadenceTracker, 'reset'>,
  declinedEliteTrialKeys: Set<string>,
): void {
  battleCadence.reset();
  declinedEliteTrialKeys.clear();
}

export class BattleSameActionCadenceTracker {
  private readonly preset: MotionPreset;
  private lastCommittedAction: BattleTurnActionKey | null = null;
  private lastCommittedAtMs = 0;
  private lastCommittedRafSeq: number | null = null;

  public constructor(preset: MotionPreset) {
    this.preset = preset;
  }

  public reset(): void {
    this.lastCommittedAction = null;
    this.lastCommittedAtMs = 0;
    this.lastCommittedRafSeq = null;
  }

  public isSameAction(nextAction: BattleTurnActionKey | null): boolean {
    if (this.lastCommittedAction === null || nextAction === null) {
      return false;
    }
    return (
      this.lastCommittedAction.actionSig === nextAction.actionSig ||
      this.lastCommittedAction.primaryKey === nextAction.primaryKey
    );
  }

  public getElapsedSinceCommitMs(nowMs: number): number {
    if (this.lastCommittedAction === null) {
      return Number.POSITIVE_INFINITY;
    }
    const delta = nowMs - this.lastCommittedAtMs;
    return Number.isFinite(delta) ? Math.max(0, delta) : 0;
  }

  public getLastCommittedRafSeq(): number | null {
    return this.lastCommittedRafSeq;
  }

  public computePreDispatchWaitMs(
    nextAction: BattleTurnActionKey | null,
    nowMs: number,
  ): number {
    return resolveBattleSameActionCadenceWaitMs({
      preset: this.preset,
      prevAction: this.lastCommittedAction,
      nextAction,
      elapsedSinceLastDispatchMs: nowMs - this.lastCommittedAtMs,
    });
  }

  public recordCommitted(
    committedAction: BattleTurnActionKey | null,
    committedAtMs: number,
    committedRafSeq: number | null = null,
  ): void {
    if (committedAction === null) {
      this.reset();
      return;
    }
    this.lastCommittedAction = committedAction;
    this.lastCommittedAtMs = committedAtMs;
    this.lastCommittedRafSeq =
      committedRafSeq !== null && Number.isFinite(committedRafSeq) ? committedRafSeq : null;
  }
}

/**
 * Covers Phaser's initial ~120-frame startup `dt=16.67ms` clamp with a 40-frame safety margin.
 * Because `probe.ts` resets `rafSeq` to `0` on every initial boot AND every `page.reload()`,
 * gating on `rafSeq < PHASER_STARTUP_COOLDOWN_RAF_LIMIT` protects initial Battle #1, early
 * Battle #2+, AND post-F5 reload battles uniformly.
 */
export const PHASER_STARTUP_COOLDOWN_RAF_LIMIT = 160;

/**
 * Computes the median positive rAF interval from >=3 samples so a single compressed
 * vsync tick (<30ms after a late frame) cannot defeat low-Hz startup detection.
 */
export function computeMedianRafPeriodMs(deltas: readonly number[]): number {
  const valid = deltas
    .filter((d) => Number.isFinite(d) && d > 0)
    .sort((a, b) => a - b);
  if (valid.length === 0) {
    return 0;
  }
  const mid = Math.floor(valid.length / 2);
  if (valid.length % 2 === 1) {
    return valid[mid]!;
  }
  return (valid[mid - 1]! + valid[mid]!) / 2;
}

/**
 * During Phaser's initial ~120-frame startup cooldown, `dt` is clamped to `16.67ms`
 * even when `--gpu` runs at `24Hz` (`~42.3ms/frame`), so `0.18s` takes `11` frames
 * (`~465ms` wall time) and `0.08s` takes `5` frames (`~212ms`). Returns `0` at 60Hz
 * (`measuredRafMs < 30`) or past `PHASER_STARTUP_COOLDOWN_RAF_LIMIT`, and the exact
 * remaining safety frames at low-Hz.
 */
export function resolveLowHzStartupExtraCadenceFrames(params: {
  readonly preset: MotionPreset;
  readonly measuredRafMs: number;
  readonly totalElapsedSinceCommitMs: number;
  readonly currentRafSeq?: number | null;
  readonly lastCommittedRafSeq?: number | null;
}): number {
  if (
    params.currentRafSeq !== undefined &&
    params.currentRafSeq !== null &&
    Number.isFinite(params.currentRafSeq) &&
    params.currentRafSeq >= PHASER_STARTUP_COOLDOWN_RAF_LIMIT
  ) {
    return 0;
  }
  if (!Number.isFinite(params.measuredRafMs) || params.measuredRafMs < 30) {
    return 0;
  }
  const minStartupFrames = params.preset === 'ui-reduced' ? 6 : 12;
  if (
    params.currentRafSeq !== undefined &&
    params.currentRafSeq !== null &&
    params.lastCommittedRafSeq !== undefined &&
    params.lastCommittedRafSeq !== null &&
    Number.isFinite(params.currentRafSeq) &&
    Number.isFinite(params.lastCommittedRafSeq) &&
    params.currentRafSeq >= params.lastCommittedRafSeq
  ) {
    const exactFramesElapsed = Math.floor(params.currentRafSeq - params.lastCommittedRafSeq);
    return Math.max(0, minStartupFrames - exactFramesElapsed);
  }
  const safeElapsed = Number.isFinite(params.totalElapsedSinceCommitMs)
    ? Math.max(0, params.totalElapsedSinceCommitMs)
    : 0;
  const approxFramesElapsed = Math.floor(safeElapsed / params.measuredRafMs);
  return Math.max(0, minStartupFrames - approxFramesElapsed);
}

export interface BattleSameActionCadenceWaitAdapter {
  readonly preset: MotionPreset;
  readonly cadence: BattleSameActionCadenceTracker;
  readonly nextAction: BattleTurnActionKey | null;
  readonly readRafSeq: () => Promise<number | null>;
  readonly sampleThreeRafDeltas: () => Promise<readonly number[]>;
  readonly waitAnimationFrame: () => Promise<void>;
  readonly sleepMs: (ms: number) => Promise<void>;
  readonly nowMs: () => number;
  readonly getCachedStartupRafPeriodMs: () => number | null;
  readonly setCachedStartupRafPeriodMs: (ms: number) => void;
}

export async function waitForBattleSameActionCadence(
  adapter: BattleSameActionCadenceWaitAdapter,
): Promise<{ readonly sleptMs: number; readonly extraFramesWaited: number; readonly measuredRafMs: number }> {
  if (adapter.nextAction === null || !adapter.cadence.isSameAction(adapter.nextAction)) {
    return { sleptMs: 0, extraFramesWaited: 0, measuredRafMs: 0 };
  }
  const cadenceWaitMs = adapter.cadence.computePreDispatchWaitMs(
    adapter.nextAction,
    adapter.nowMs(),
  );
  if (cadenceWaitMs > 0) {
    await adapter.sleepMs(cadenceWaitMs);
  }
  const preRafSeq = await adapter.readRafSeq();
  const inPhaserStartupWindow =
    preRafSeq !== null && preRafSeq < PHASER_STARTUP_COOLDOWN_RAF_LIMIT;
  if (inPhaserStartupWindow) {
    let measuredRafMs = adapter.getCachedStartupRafPeriodMs();
    if (measuredRafMs === null) {
      const deltas = await adapter.sampleThreeRafDeltas();
      measuredRafMs = computeMedianRafPeriodMs(deltas);
      if (measuredRafMs > 0) {
        adapter.setCachedStartupRafPeriodMs(measuredRafMs);
      }
    }
    const afterSampleRafSeq = await adapter.readRafSeq();
    const extraFrames = resolveLowHzStartupExtraCadenceFrames({
      preset: adapter.preset,
      measuredRafMs,
      totalElapsedSinceCommitMs: adapter.cadence.getElapsedSinceCommitMs(adapter.nowMs()),
      currentRafSeq: afterSampleRafSeq,
      lastCommittedRafSeq: adapter.cadence.getLastCommittedRafSeq(),
    });
    let framesWaited = 0;
    for (let f = 0; f < extraFrames; f += 1) {
      await adapter.waitAnimationFrame();
      framesWaited += 1;
    }
    if (cadenceWaitMs > 0 && framesWaited === 0) {
      await adapter.waitAnimationFrame();
      framesWaited += 1;
    }
    return { sleptMs: cadenceWaitMs, extraFramesWaited: framesWaited, measuredRafMs };
  }
  if (cadenceWaitMs > 0) {
    await adapter.waitAnimationFrame();
    return { sleptMs: cadenceWaitMs, extraFramesWaited: 1, measuredRafMs: 0 };
  }
  return { sleptMs: 0, extraFramesWaited: 0, measuredRafMs: 0 };
}

export function serializeBattleTurnActionSignature(
  plan: Pick<BotActionPlan, 'simInput' | 'keys'>,
): BattleTurnActionKey | null {
  switch (plan.simInput.type) {
    case 'use_skill': {
      const nonTabKey = [...plan.keys].reverse().find((k) => k !== 'Tab') ?? `skill:${plan.simInput.skillIndex}`;
      return { actionSig: `skill:${plan.simInput.skillIndex}`, primaryKey: nonTabKey };
    }
    case 'switch_active':
      return {
        actionSig: `switch:${plan.simInput.memberIndex}`,
        primaryKey: `Digit${plan.simInput.memberIndex + 1}`,
      };
    case 'attempt_pact':
      return { actionSig: 'pact', primaryKey: 'KeyP' };
    default:
      return null;
  }
}

export function resolveBattleSameActionCadenceWaitMs(params: {
  readonly preset: MotionPreset;
  readonly prevAction: BattleTurnActionKey | null;
  readonly nextAction: BattleTurnActionKey | null;
  readonly elapsedSinceLastDispatchMs: number;
}): number {
  if (params.prevAction === null || params.nextAction === null) {
    return 0;
  }
  const sameAction =
    params.prevAction.actionSig === params.nextAction.actionSig ||
    params.prevAction.primaryKey === params.nextAction.primaryKey;
  if (!sameAction) {
    return 0;
  }
  // Mirror `sceneHelpers.ts:resolveEffectiveMotionMode` + `ExploreScene.ts:getBattleTurnCadenceSec`:
  // `os-reduced` keeps `reducedMotion === false` (`data-nc-motion="full"`, 0.18s cadence);
  // ONLY `ui-reduced` sets `reducedMotion === true` (0.08s cadence).
  const minGapMs =
    params.preset === 'ui-reduced'
      ? BATTLE_SAME_ACTION_MIN_GAP_REDUCED_MS
      : BATTLE_SAME_ACTION_MIN_GAP_NORMAL_MS;
  const safeElapsed = Number.isFinite(params.elapsedSinceLastDispatchMs)
    ? Math.max(0, params.elapsedSinceLastDispatchMs)
    : 0;
  return Math.max(0, Math.ceil(minGapMs - safeElapsed));
}

export async function waitForDomSync(
  page: CdpPage,
  shadow: RunState,
  options: {
    readonly checkCoords?: boolean;
    readonly checkBindingChance?: boolean;
    readonly selectedTargetIndex?: number;
    readonly context: string;
  },
  timeoutMs = 1500,
): Promise<{ readonly dom: DomSnapshot; readonly errors: readonly string[] }> {
  const deadline = Date.now() + timeoutMs;
  let lastDom = await readDomSnapshot(page);
  let lastErrors = verifyDomMatchesShadow(lastDom, shadow, options);
  while (lastErrors.length > 0 && Date.now() < deadline) {
    await sleep(25);
    lastDom = await readDomSnapshot(page);
    lastErrors = verifyDomMatchesShadow(lastDom, shadow, options);
  }
  return { dom: lastDom, errors: lastErrors };
}

export type BattleAutoScreenshotTag = 'boss-battle-f5' | 'boss-battle' | 'battle-ready';

export interface BattleAutoScreenshotFlags {
  readonly capturedBattleShot: boolean;
  readonly capturedBossShot: boolean;
  readonly capturedFinalBossShot: boolean;
}

export function resolveBattleAutoScreenshotName(params: {
  readonly isBossBattle: boolean;
  readonly floor: number;
  readonly flags: BattleAutoScreenshotFlags;
}): BattleAutoScreenshotTag | null {
  if (params.isBossBattle) {
    if (params.floor >= 5 && !params.flags.capturedFinalBossShot) {
      return 'boss-battle-f5';
    }
    if (params.floor < 5 && !params.flags.capturedBossShot) {
      return 'boss-battle';
    }
    return null;
  }
  if (!params.flags.capturedBattleShot) {
    return 'battle-ready';
  }
  return null;
}

export function serializeDomCheckpoint(tag: string, dom: DomSnapshot): string {
  const slots = dom.partySlots
    .map(
      (s) =>
        `${s.index}:${s.empty ? 'E' : `${s.active ? '*' : ''}${s.name}:${String(s.hp)}/${String(s.maxHp)}`}`,
    )
    .join(',');
  const themePart = dom.floorThemeRuleId
    ? `:${dom.floorThemeRuleId}${dom.floorThemeTidePhase ? `/${dom.floorThemeTidePhase}` : ''}`
    : '';
  const altarTelemetryPart =
    dom.floorTelemetryAltarCount !== undefined && dom.floorTelemetryAltarCount > 0
      ? `:a=${String(dom.floorTelemetryAltarCount)}`
      : '';
  const eliteTrialTelemetryPart =
    dom.floorTelemetryEliteTrialCount !== undefined && dom.floorTelemetryEliteTrialCount > 0
      ? `:et=${String(dom.floorTelemetryEliteTrialCount)}`
      : '';
  const secretRoomTelemetryPart =
    dom.floorTelemetrySecretRoomCount !== undefined && dom.floorTelemetrySecretRoomCount > 0
      ? `:sr=${String(dom.floorTelemetrySecretRoomCount)}`
      : '';
  return [
    tag,
    `f=${String(dom.floor)}/${String(dom.maxFloors)}`,
    `st=${String(dom.stepCount)}`,
    `rel=${String(dom.relicCount)}[${dom.relicIds.join(',')}]`,
    ...(dom.relicSynergyActiveCount !== undefined && dom.relicSynergyActiveCount > 0
      ? [`syn=${String(dom.relicSynergyActiveCount)}`]
      : []),
    `cdx=${String(dom.codexPactedCount)}`,
    `mm=${dom.minimapHidden ? 'H' : `${String(dom.playerX)},${String(dom.playerY)}`}`,
    `ft=${dom.floorTelemetryVisible === true ? `${String(dom.floorTelemetryVaultCount ?? 0)}:${String(dom.floorTelemetryTrapCount ?? 0)}${altarTelemetryPart}${eliteTrialTelemetryPart}${secretRoomTelemetryPart}${themePart}` : 'H'}`,
    `bb=${dom.bindingBarVisible ? `${dom.bindingTargetName}:${String(dom.bindingChancePct)}:${dom.conditionPillState}` : 'H'}`,
    `cp=${dom.battleChasePillVisible ? 1 : 0}`,
    `bc=${dom.baseCampOpen ? 1 : 0}`,
    `sh=${dom.shrineOpen ? 1 : 0}`,
    `sa=${dom.sanctuaryOpen ? 1 : 0}`,
    `va=${dom.vaultOpen ? 1 : 0}`,
    ...(dom.altarOpen === true ? ['al=1'] : []),
    ...(dom.eliteTrialOpen === true ? ['et=1'] : []),
    `pr=${dom.pactReplaceOpen ? 1 : 0}`,
    `set=${dom.settlementOpen ? String(dom.settlementOutcome) : '0'}`,
    `p=[${slots}]`,
  ].join('|');
}

export function computeBrowserDomDigest(checkpoints: readonly string[]): string {
  let hash = 0x811c9dc5;
  const payload = checkpoints.join('\n');
  for (let i = 0; i < payload.length; i += 1) {
    hash ^= payload.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Captures a tagged PNG screenshot when `screenshotsDir !== null`.
 *
 * Two-layer telemetry design (intentional):
 * 1. `QA-R9-07` (anti-blackout): `settleBeforeMs` runs BEFORE `pausePerfRecording(page)` so live
 *    post-floor-transition / post-VFX frames and LongTasks during visual settling are NEVER blacked out
 *    (shots=ON runs are already isolated via `[SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF]`).
 * 2. `R16-B` (wall accounting in `maybeShot`): `screenshotPausedMs` intentionally spans both the
 *    screenshot-only `settleBeforeMs` wait and `[pausePerfRecording .. resumePerfRecording]` readback
 *    so `gameplayWallDurationMs` excludes screenshot-only wall overhead absent from `shots=OFF` runs.
 */
export async function captureTaggedScreenshot(
  page: CdpPage,
  screenshotsDir: string | null,
  label: string,
  tag: string,
  settleBeforeMs = 0,
): Promise<string | null> {
  if (screenshotsDir === null) {
    return null;
  }
  const safeLabel = label.replace(/[^a-zA-Z0-9_-]/g, '_');
  const outPath = path.join(screenshotsDir, `${safeLabel}-${tag}.png`);
  if (settleBeforeMs > 0) {
    await sleep(settleBeforeMs);
  }
  await pausePerfRecording(page);
  try {
    await page.captureScreenshot(outPath);
  } finally {
    try {
      await resumePerfRecording(page);
    } catch {
      // Ignore closed target so an original screenshot error is never masked.
    }
  }
  return outPath;
}

/**
 * Plays a full deterministic run on an already-initialized `CdpPage` with real keyboard inputs,
 * lockstep shadow `RunState` verification, all-floor/boss/shrine screenshot capture, optional
 * mid-run F5 reload verification, and exact cross-reload telemetry aggregation.
 *
 * Caller retains ownership of `page.close()`.
 */
export interface BattleEntryRollupSummary {
  readonly battleEntryMaxFrameMs: number;
  readonly battleEntryColdMaxFrameMs: number;
  readonly battleEntrySteadyMaxFrameMs: number;
  readonly battleEntryFramesOver33ms: number;
  readonly battleEntryFramesOver50ms: number;
}

/**
 * NaN-preserving summary rollup for `BattleEntryMetric[]`: any corrupted (`NaN`/`Infinity`/`< 0`)
 * `maxFrameMs` or non-integer/negative frame count propagates `Number.NaN` instead of silently
 * collapsing to `0` or a healthy sibling entry's value.
 */
export function summarizeBattleEntryMetrics(
  entries: readonly BattleEntryMetric[],
): BattleEntryRollupSummary {
  const maxNonNegFiniteOrNaN = (acc: number, v: number): number =>
    !Number.isFinite(acc) || acc < 0 || typeof v !== 'number' || !Number.isFinite(v) || v < 0
      ? Number.NaN
      : v > acc
        ? v
        : acc;
  const sumNonNegIntOrNaN = (acc: number, v: number): number =>
    !Number.isFinite(acc) || acc < 0 || typeof v !== 'number' || !Number.isInteger(v) || v < 0
      ? Number.NaN
      : acc + v;
  const round2OrNaN = (v: number): number =>
    Number.isFinite(v) ? Math.round(v * 100) / 100 : Number.NaN;

  let battleEntryMaxFrameMs = 0;
  let battleEntryColdMaxFrameMs = 0;
  let battleEntrySteadyMaxFrameMs = 0;
  let battleEntryFramesOver33ms = 0;
  let battleEntryFramesOver50ms = 0;
  for (const entry of entries) {
    battleEntryMaxFrameMs = maxNonNegFiniteOrNaN(battleEntryMaxFrameMs, entry.maxFrameMs);
    const segIdx = entry.segmentBattleIndex ?? entry.battleIndex;
    if (segIdx === 1) {
      battleEntryColdMaxFrameMs = maxNonNegFiniteOrNaN(battleEntryColdMaxFrameMs, entry.maxFrameMs);
    } else {
      battleEntrySteadyMaxFrameMs = maxNonNegFiniteOrNaN(battleEntrySteadyMaxFrameMs, entry.maxFrameMs);
    }
    battleEntryFramesOver33ms = sumNonNegIntOrNaN(battleEntryFramesOver33ms, entry.framesOver33ms);
    battleEntryFramesOver50ms = sumNonNegIntOrNaN(battleEntryFramesOver50ms, entry.framesOver50ms);
  }
  return {
    battleEntryMaxFrameMs: round2OrNaN(battleEntryMaxFrameMs),
    battleEntryColdMaxFrameMs: round2OrNaN(battleEntryColdMaxFrameMs),
    battleEntrySteadyMaxFrameMs: round2OrNaN(battleEntrySteadyMaxFrameMs),
    battleEntryFramesOver33ms,
    battleEntryFramesOver50ms,
  };
}

export async function playRunOnPage(options: PlayRunOnPageOptions): Promise<PlaythroughSummary> {
  const { page } = options;
  const wallStart =
    typeof options.initialWallStartMs === 'number' && Number.isFinite(options.initialWallStartMs)
      ? options.initialWallStartMs
      : Date.now();
  const initialHarnessPausedMs =
    typeof options.initialHarnessPausedMs === 'number' &&
    Number.isFinite(options.initialHarnessPausedMs)
      ? Math.max(0, options.initialHarnessPausedMs)
      : 0;
  let screenshotPausedMs = 0;
  let canvasCheckPausedMs = 0;
  let layoutCheckPausedMs = 0;
  let reloadPausedMs = 0;
  const desyncErrors: string[] = [];
  const screenshots: string[] = [];
  const telemetrySegments: ProbeTelemetrySegment[] = [];
  let preReloadSegment: ProbeTelemetrySegment | null = null;
  let cdpErrorOffset = options.initialCdpErrorOffset ?? 0;
  let cdpWarningOffset = options.initialCdpWarningOffset ?? 0;
  let probeErrorOffset = options.initialProbeErrorOffset ?? 0;

  if (!options.motionVerification.passed) {
    desyncErrors.push(...options.motionVerification.notes.map((n) => `[${options.runLabel}] ${n}`));
  }

  const maybeShot = async (tag: string, settleBeforeMs = 0): Promise<void> => {
    if (options.screenshotsDir === null) {
      return;
    }
    // Includes screenshot-only `settleBeforeMs` wall overhead in `screenshotPausedMs` (`R16-B`),
    // while `captureTaggedScreenshot` intentionally leaves the browser probe unpaused during
    // `settleBeforeMs` (`QA-R9-07`) so live floor-transition / VFX spikes are never blacked out.
    const shotStart = Date.now();
    try {
      const outPath = await captureTaggedScreenshot(
        page,
        options.screenshotsDir,
        options.runLabel,
        tag,
        settleBeforeMs,
      );
      if (outPath !== null) {
        screenshots.push(outPath);
      }
    } finally {
      screenshotPausedMs += Math.max(0, Date.now() - shotStart);
    }
  };

  const verifyCanvasPaused = async (): Promise<boolean> => {
    const start = Date.now();
    await pausePerfRecording(page);
    try {
      return await verifyCanvasNonBlank(page);
    } finally {
      try {
        await resumePerfRecording(page);
      } catch {
        // Ignore closed target.
      }
      canvasCheckPausedMs += Math.max(0, Date.now() - start);
    }
  };

  let shadow = options.initialShadow;
  const mirror = new BattleUiMirror();

  const bootSync = await waitForDomSync(page, shadow, {
    checkCoords: true,
    context: `${options.runLabel}/boot`,
  });
  desyncErrors.push(...bootSync.errors);
  const bootCanvasOk = await verifyCanvasPaused();
  if (!bootCanvasOk) {
    desyncErrors.push(`[${options.runLabel}/boot] Main game canvas appears blank at explore-start`);
  }
  const domCheckpoints: string[] = [serializeDomCheckpoint('initial-explore', bootSync.dom)];
  const uiLayoutWarningMap = new Map<
    string,
    {
      readonly kind: UiLayoutOverflowSample['kind'];
      readonly selector: string;
      readonly axis: 'x' | 'y';
      maxScrollPx: number;
      minClientPx: number;
      count: number;
      readonly firstCheckpoint: string;
      readonly sampleText: string;
    }
  >();
  const uiLayoutCheckpointsSampled: string[] = [];
  const pendingBattleOutroFastDismissKeys: Array<'Space' | 'Enter'> =
    options.screenshotsDir !== null ? ['Space', 'Enter'] : [];
  const battleOutroFastDismissKeysVerified: Array<'Space' | 'Enter'> = [];
  let eligibleBattleOutroFastDismissCount = 0;
  let lastBattleEntryMedianMs: number | null = null;
  const recordUiLayoutOverflows = (
    checkpoint: string,
    samples: readonly UiLayoutOverflowSample[] | undefined,
  ): void => {
    uiLayoutCheckpointsSampled.push(checkpoint);
    if (!samples || samples.length === 0) {
      return;
    }
    for (const s of samples) {
      const key = `${s.kind}|${s.selector}|${s.axis}`;
      const existing = uiLayoutWarningMap.get(key);
      if (existing === undefined) {
        uiLayoutWarningMap.set(key, {
          kind: s.kind,
          selector: s.selector,
          axis: s.axis,
          maxScrollPx: s.scrollPx,
          minClientPx: s.clientPx,
          count: 1,
          firstCheckpoint: checkpoint,
          sampleText: s.sampleText,
        });
      } else {
        existing.count += 1;
        if (s.scrollPx > existing.maxScrollPx) existing.maxScrollPx = s.scrollPx;
        if (s.clientPx < existing.minClientPx) existing.minClientPx = s.clientPx;
      }
    }
  };
  // Only run mid-run layout checks during [SHOTS=ON] visual audit runs, AND wrap inside
  // pausePerfRecording/resumePerfRecording so Blink forced synchronous layout reads NEVER
  // contaminate gameplayFrameDeltas/LongTasks even under SHOTS=ON runs.
  const sampleVisualCheckpointLayout = async (checkpoint: string): Promise<void> => {
    if (options.screenshotsDir === null) {
      return;
    }
    const start = Date.now();
    let paused = false;
    try {
      await pausePerfRecording(page);
      paused = true;
      const samples = await readUiLayoutOverflows(page);
      recordUiLayoutOverflows(checkpoint, samples);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      desyncErrors.push(`[${options.runLabel}/${checkpoint}] readUiLayoutOverflows failed: ${msg}`);
    } finally {
      if (paused) {
        try {
          await resumePerfRecording(page);
        } catch {
          // Ignore resume errors on closed/navigating page
        }
      }
      layoutCheckPausedMs += Math.max(0, Date.now() - start);
    }
  };
  await sampleVisualCheckpointLayout('initial-explore');
  await maybeShot('explore-start');

  let actionsTaken = 0;
  let stepsOnFloor = 0;
  let battlesOnFloor = 0;
  let battlesEntered = 0;
  let battleCheckpointsChecked = 0;
  let battleChasePillLeaks = 0;
  let capturedBattleShot = false;
  let capturedBossShot = false;
  let capturedFinalBossShot = false;
  let capturedBossChargeShot = false;
  let capturedShrineShot = false;
  let capturedBattleRewardShot = false;
  let capturedVaultShot = false;
  let capturedVaultApproachShot = false;
  const capturedFloorInlayApproachShots = new Set<number>();
  let capturedSecretRoomInlayApproachShot = false;
  let capturedAltarShot = false;
  let capturedEliteTrialShot = false;
  let capturedSecretRoomRevealShot = false;
  let capturedSecretRoomClaimShot = false;
  let capturedTrapShot = false;
  let capturedLanternLitShot = false;
  let capturedCourtyardHearthKindledShot = false;
  let capturedTideSurgeShot = false;
  const pendingBattlePopoverSelectors = new Set<LiveBattlePopoverSelector>(
    LIVE_BATTLE_POPOVER_SELECTORS,
  );
  const pendingDeepBattlePopoverCheckpoints = new Set<LiveBattlePopoverDeepCheckpoint>(
    LIVE_BATTLE_POPOVER_DEEP_CHECKPOINTS,
  );
  const pactOverflowProbedBossTargetKeys = new Set<string>();
  const sampleBattlePopoversOnce = async (): Promise<void> => {
    if (options.screenshotsDir === null || pendingBattlePopoverSelectors.size === 0) {
      return;
    }
    const start = Date.now();
    let paused = false;
    try {
      await pausePerfRecording(page);
      paused = true;
      const result = await inspectLiveBattlePopovers(page, pendingBattlePopoverSelectors);
      for (const opened of result.openedSelectors) {
        pendingBattlePopoverSelectors.delete(opened);
      }
      for (const entry of result.samplesByCheckpoint) {
        recordUiLayoutOverflows(entry.checkpoint, entry.samples);
      }
      if (result.errors.length > 0) {
        for (const err of result.errors) {
          desyncErrors.push(`[${options.runLabel}/battle-enter#${battlesEntered}] ${err}`);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      desyncErrors.push(
        `[${options.runLabel}/battle-enter#${battlesEntered}] inspectLiveBattlePopovers failed: ${msg}`,
      );
    } finally {
      if (paused) {
        try {
          await resumePerfRecording(page);
        } catch {
          // Ignore resume errors on closed/navigating page
        }
      }
      layoutCheckPausedMs += Math.max(0, Date.now() - start);
    }
  };
  const sampleDeepBattlePopoversOnce = async (
    contextTag: string,
    battleTurn: number,
    livingEnemies: number,
    allowRelicLedgerCheck: boolean,
    isBoss = false,
    bossPactUnlocked = true,
    pactTargetUid: string | null = null,
  ): Promise<void> => {
    if (options.screenshotsDir === null || pendingDeepBattlePopoverCheckpoints.size === 0) {
      return;
    }
    const pactTargetProbeKey = `${battlesEntered}:${pactTargetUid ?? 'primary'}`;
    const eligible = resolveEligibleDeepBattlePopoverCheckpoints(pendingDeepBattlePopoverCheckpoints, {
      battleTurn,
      livingEnemies,
      allowRelicLedgerCheck,
      isBoss,
      bossPactUnlocked,
      pactOverflowAlreadyProbedThisBoss: pactOverflowProbedBossTargetKeys.has(pactTargetProbeKey),
    });
    if (eligible.size === 0) {
      return;
    }
    if (eligible.has('pact-overflow-keyboard-scroll')) {
      pactOverflowProbedBossTargetKeys.add(pactTargetProbeKey);
    }
    const start = Date.now();
    let paused = false;
    try {
      await pausePerfRecording(page);
      paused = true;
      const result = await inspectDeepLiveBattlePopovers(page, eligible, {
        battleTurn,
        livingEnemies,
        isBoss,
        hasActiveDownsideRelic: allowRelicLedgerCheck,
      });
      for (const doneCp of result.completedCheckpoints) {
        pendingDeepBattlePopoverCheckpoints.delete(doneCp);
      }
      for (const failedCp of result.failedCheckpoints) {
        pendingDeepBattlePopoverCheckpoints.delete(failedCp);
      }
      for (const entry of result.samplesByCheckpoint) {
        recordUiLayoutOverflows(entry.checkpoint, entry.samples);
      }
      if (result.errors.length > 0) {
        for (const err of result.errors) {
          desyncErrors.push(`[${options.runLabel}/${contextTag}] ${err}`);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      desyncErrors.push(
        `[${options.runLabel}/${contextTag}] inspectDeepLiveBattlePopovers failed: ${msg}`,
      );
    } finally {
      if (paused) {
        try {
          await resumePerfRecording(page);
        } catch {
          // Ignore resume errors on closed/navigating page
        }
      }
      layoutCheckPausedMs += Math.max(0, Date.now() - start);
    }
  };
  let prevModalFlags: MidRunModalOpenFlags = extractMidRunModalOpenFlags(bootSync.dom);
  let vaultsResolved = 0;
  let altarsResolved = 0;
  let eliteTrialsResolved = 0;
  let secretRoomsRevealed = 0;
  let secretRoomsClaimed = 0;
  let maxRelicSynergiesActive = bootSync.dom.relicSynergyActiveCount ?? 0;
  let trapsTriggered = 0;
  let courtyardHearthsKindled = 0;
  let corrodeTideSurges = 0;
  let corrodeTideDamage = 0;
  let pactHintSeenCount = 0;
  const floorThemeRulesSeen: string[] = [];
  const recordFloorThemeRule = (state: RunState): void => {
    if (state.floorThemeMode === true && state.floorTheme !== undefined) {
      const ruleId = state.floorTheme.ruleId;
      if (!floorThemeRulesSeen.includes(ruleId)) {
        floorThemeRulesSeen.push(ruleId);
      }
    }
  };
  recordFloorThemeRule(shadow);
  let verifiedBattleCanvas = false;
  const capturedFloors = new Set<number>([shadow.floor]);
  let midRunReloadTriggered = false;
  const battleCadence = new BattleSameActionCadenceTracker(options.preset);
  let cachedStartupRafPeriodMs: number | null = null;
  const readProbeRafSeq = async (): Promise<number | null> => {
    const seq = await page.evaluate<number | null>(
      'window.__ncPlaytestProbe && typeof window.__ncPlaytestProbe.getBlitStatus === "function" ? window.__ncPlaytestProbe.getBlitStatus().rafSeq : null',
    );
    return typeof seq === 'number' && Number.isFinite(seq) ? seq : null;
  };
  const sampleThreeRafDeltas = async (): Promise<readonly number[]> =>
    page.evaluate<number[]>(
      'new Promise((r) => window.requestAnimationFrame((t1) => window.requestAnimationFrame((t2) => window.requestAnimationFrame((t3) => window.requestAnimationFrame((t4) => r([Math.max(0, t2 - t1), Math.max(0, t3 - t2), Math.max(0, t4 - t3)]))))))',
      true,
    );
  let outcome: PlaythroughSummary['outcome'] = 'max_steps';
  const recentExplorePos: string[] = [];
  const declinedEliteTrialKeys = new Set<string>();
  const battleLog: BattleLogEntry[] = [];
  let activeBattleTracker: {
    readonly index: number;
    readonly floor: number;
    readonly encounterId: string;
    readonly tier: 'common' | 'elite' | 'boss';
    readonly enemySpeciesIds: readonly string[];
    readonly hasBossState: boolean;
    readonly bossArchetypeId: string | null;
    readonly partyHpBefore: readonly number[];
    turns: number;
    pactedSpeciesId: string | null;
  } | null = null;

  const runMidRunReloadHookIfDue = async (
    trigger: 'battle_exit' | 'floor_descend' | 'explore_checkpoint',
  ): Promise<void> => {
    if (
      options.midRunReloadOnce === undefined ||
      midRunReloadTriggered ||
      desyncErrors.length > 0 ||
      !canTriggerMidRunReload(shadow)
    ) {
      return;
    }
    midRunReloadTriggered = true;
    let capturedPreReload = false;
    const capturePreReloadSegment = async (): Promise<void> => {
      if (capturedPreReload) {
        return;
      }
      capturedPreReload = true;
      const preSeg = await collectProbeTelemetrySegment(page, {
        cdpErrorStartIndex: cdpErrorOffset,
        cdpWarningStartIndex: cdpWarningOffset,
        probeErrorStartIndex: probeErrorOffset,
      });
      cdpErrorOffset = page.getCdpErrors().length;
      cdpWarningOffset = page.getCdpWarnings().length;
      probeErrorOffset = 0;
      preReloadSegment = preSeg;
      telemetrySegments.push(preSeg);
    };

    const reloadStart = Date.now();
    const hookResult = await options.midRunReloadOnce({
      page,
      shadow,
      trigger,
      actionsTaken,
      capturePreReloadSegment,
    });
    reloadPausedMs += resolveReloadPausedMs(hookResult.reloadPausedMs, Date.now() - reloadStart);
    resetSceneMirrorsOnReload(battleCadence, declinedEliteTrialKeys);
    cachedStartupRafPeriodMs = null;
    lastBattleEntryMedianMs = null;
    if (!capturedPreReload) {
      desyncErrors.push(
        `[${options.runLabel}/mid-run-f5-${trigger}] midRunReloadOnce returned without invoking capturePreReloadSegment() before reload (refusing to capture post-reload telemetry as a duplicate preReloadSegment)`,
      );
    }
    desyncErrors.push(...hookResult.errors);
    if (hookResult.resumedDom !== null) {
      domCheckpoints.push(serializeDomCheckpoint(`mid-run-f5-resume-${trigger}`, hookResult.resumedDom));
    }
  };

  while (actionsTaken < options.maxSteps && desyncErrors.length === 0) {
    if (shadow.phase === 'victory') {
      outcome = 'victory';
      break;
    }
    if (shadow.phase === 'gameover') {
      outcome = 'gameover';
      break;
    }
    if (options.stopAfterFloor !== null && shadow.floor > options.stopAfterFloor) {
      outcome = 'stopped_at_floor';
      break;
    }
    if (options.targetFloor !== null && shadow.floor >= options.targetFloor) {
      outcome = 'stopped_at_floor';
      break;
    }

    const curPosKey = `${shadow.floor}:${shadow.dungeon.playerPos.x},${shadow.dungeon.playerPos.y}`;
    const isOscillating = recentExplorePos.filter((k) => k === curPosKey).length >= 2;
    const plan =
      shadow.phase === 'battle'
        ? decideBattleAction(shadow, mirror)
        : decideExploreAction(shadow, {
            stepsOnFloor,
            battlesOnFloor,
            avoidEncounters: !isOscillating,
          });

    const prevShadow = shadow;
    const { nextState: nextShadow, stepEvents } = stepShadowWithSceneMirrors(
      shadow,
      plan.simInput,
      declinedEliteTrialKeys,
    );
    const enteringBattle = shadow.phase !== 'battle' && nextShadow.phase === 'battle';
    const leavingBattle = shadow.phase === 'battle' && nextShadow.phase === 'explore';
    const endedBattleToTerminal =
      shadow.phase === 'battle' &&
      (nextShadow.phase === 'gameover' || nextShadow.phase === 'victory');
    const descendingFloor = nextShadow.floor > shadow.floor;

    if (enteringBattle) {
      const isBoss = nextShadow.battle?.isBoss === true;
      const fastNonBoss =
        !isBoss && (nextShadow.stats?.battlesWon ?? prevShadow.stats?.battlesWon ?? 0) >= 1;
      const { expectedTotalMs, expectedInputUnlockMs, exactHudThresholdMs } =
        resolveBattleEntranceTimings(options.preset, isBoss, fastNonBoss);
      await beginBattleEntry(page, expectedTotalMs, exactHudThresholdMs, {
        floor: nextShadow.floor,
        isBoss,
        speciesId: resolveLeadEnemySpeciesId(nextShadow.battle?.enemies),
        expectedInputUnlockMs,
      });
    }

    const nextBattleAction =
      shadow.phase === 'battle' ? serializeBattleTurnActionSignature(plan) : null;
    await waitForBattleSameActionCadence({
      preset: options.preset,
      cadence: battleCadence,
      nextAction: nextBattleAction,
      readRafSeq: readProbeRafSeq,
      sampleThreeRafDeltas,
      waitAnimationFrame: () => page.waitAnimationFrame(),
      sleepMs: sleep,
      nowMs: () => performance.now(),
      getCachedStartupRafPeriodMs: () => cachedStartupRafPeriodMs,
      setCachedStartupRafPeriodMs: (ms: number) => {
        cachedStartupRafPeriodMs = ms;
      },
    });

    let battleExitInputSentMs: number | null = null;
    let pactModalOutroActiveAtMs: number | null = null;
    let pactModalNotYetOutroAtMs: number | null = null;
    if (plan.expectsPactReplaceModal === true) {
      for (const key of plan.keys) {
        if (key === 'Tab') {
          await page.pressKey('Tab');
          await page.waitAnimationFrame();
        }
      }
      await page.pressKey('KeyP');
      await page.waitAnimationFrame();
      const modalDeadline = Date.now() + 1500;
      let modalOpened = false;
      let openedModalDom: DomSnapshot | null = null;
      while (Date.now() < modalDeadline) {
        const domMid = await readDomSnapshot(page);
        if (domMid.pactReplaceOpen) {
          modalOpened = true;
          openedModalDom = domMid;
          break;
        }
        await sleep(20);
      }
      if (!modalOpened) {
        desyncErrors.push(
          `[${options.runLabel}/act#${actionsTaken}] Expected pactReplaceModal after KeyP within 1500ms (${plan.reason})`,
        );
        outcome = 'desync_aborted';
        break;
      }
      if (openedModalDom !== null) {
        await sampleVisualCheckpointLayout(`pact-replace#act${actionsTaken}`);
        if (prevShadow.battle !== null) {
          const targetIdx =
            plan.simInput.type === 'attempt_pact' ? (plan.simInput.targetIndex ?? 0) : 0;
          const targetSpeciesId = prevShadow.battle.enemies[targetIdx]?.speciesId;
          const expectedEngineRecSlot = resolveEngineExpectedPactReplaceSlot(
            prevShadow.party.members,
            prevShadow.party.activeIndex,
            targetSpeciesId,
          );
          const mismatch = verifyPactReplaceRecommendedSlot(
            openedModalDom.pactReplaceRecommendedSlot,
            expectedEngineRecSlot,
            `${options.runLabel}/act#${actionsTaken}`,
            targetSpeciesId,
          );
          if (mismatch !== null) {
            desyncErrors.push(mismatch);
          }
        }
      }
      const confirmKey = plan.keys[plan.keys.length - 1] ?? 'Enter';
      if (leavingBattle) {
        battleExitInputSentMs = Date.now();
      }
      await page.pressKey(confirmKey);
      await page.waitAnimationFrame();
      const closeDeadline = Date.now() + 1500;
      let modalClosed = false;
      while (Date.now() < closeDeadline) {
        const beforeCloseReadMs = leavingBattle ? Date.now() : 0;
        const domClosed = await readDomSnapshot(page);
        if (!domClosed.pactReplaceOpen) {
          modalClosed = true;
          if (leavingBattle) {
            if (domClosed.battleOutroActive === true) {
              pactModalOutroActiveAtMs = Date.now();
            } else {
              pactModalNotYetOutroAtMs = beforeCloseReadMs;
            }
          }
          break;
        }
        await sleep(20);
      }
      if (!modalClosed) {
        desyncErrors.push(
          `[${options.runLabel}/act#${actionsTaken}] pactReplaceModal failed to close within 1500ms after ${confirmKey} (${plan.reason})`,
        );
        outcome = 'desync_aborted';
        break;
      }
    } else {
      for (let ki = 0; ki < plan.keys.length; ki += 1) {
        if (leavingBattle && ki === plan.keys.length - 1) {
          battleExitInputSentMs = Date.now();
        }
        await page.pressKey(plan.keys[ki]!);
        if (!enteringBattle) {
          await page.waitAnimationFrame();
        }
      }
    }

    actionsTaken += 1;
    shadow = nextShadow;
    recordFloorThemeRule(shadow);

    let triggeredTrapThisStep = false;
    let triggeredTideSurgeThisStep = false;
    let ignitedSteleBrazierThisStep = false;
    let kindledCourtyardHearthThisStep = false;
    let revealedSecretRoomThisStep = false;
    let claimedSecretRoomThisStep = false;
    for (const ev of stepEvents) {
      if (ev.type === 'trap_triggered') {
        trapsTriggered += 1;
        triggeredTrapThisStep = true;
      } else if (ev.type === 'corrode_tide_surge') {
        corrodeTideSurges += 1;
        corrodeTideDamage += ev.damage;
        triggeredTideSurgeThisStep = true;
      } else if (ev.type === 'stele_brazier_ignited') {
        ignitedSteleBrazierThisStep = true;
      } else if (ev.type === 'courtyard_hearth_kindled') {
        courtyardHearthsKindled += 1;
        kindledCourtyardHearthThisStep = true;
      } else if (ev.type === 'secret_room_revealed') {
        secretRoomsRevealed += 1;
        revealedSecretRoomThisStep = true;
      } else if (ev.type === 'secret_room_claimed') {
        secretRoomsClaimed += 1;
        claimedSecretRoomThisStep = true;
      }
    }

    if (enteringBattle) {
      battlesEntered += 1;
      battlesOnFloor += 1;
      mirror.reset();
      battleCadence.reset();
      const encounterId = nextShadow.battle?.encounterId ?? '';
      const encNode = prevShadow.dungeon.encounters.find((e) => e.id === encounterId);
      const tier: 'common' | 'elite' | 'boss' =
        encNode?.tier ??
        (nextShadow.battle?.isBoss
          ? 'boss'
          : nextShadow.battle?.eliteTrialId != null
            ? 'elite'
            : 'common');
      activeBattleTracker = {
        index: battlesEntered,
        floor: nextShadow.floor,
        encounterId,
        tier,
        enemySpeciesIds: extractEnemySpeciesIds(nextShadow.battle?.enemies),
        hasBossState: nextShadow.battle?.bossState != null,
        bossArchetypeId: nextShadow.battle?.bossState?.archetypeId ?? null,
        partyHpBefore: prevShadow.party.members.map((m) => m.hp),
        turns: nextShadow.battle?.turn ?? 1,
        pactedSpeciesId: null,
      };

      // Wait out the full real battle entrance animation without pressing any key!
      lastBattleEntryMedianMs = null;
      const entryDeadline = Date.now() + 6500;
      let entryReady = false;
      let lastEntryStatus: BattleEntryStatus | null = null;
      while (Date.now() < entryDeadline) {
        lastEntryStatus = await getBattleEntryStatus(page);
        if (lastEntryStatus.readyForInput) {
          entryReady = true;
          break;
        }
        await sleep(25);
      }
      const entryMetric = await endBattleEntry(page);
      lastBattleEntryMedianMs =
        entryMetric !== null &&
        typeof entryMetric.medianMs === 'number' &&
        Number.isFinite(entryMetric.medianMs) &&
        entryMetric.medianMs > 0
          ? entryMetric.medianMs
          : null;

      if (!entryReady) {
        const statusSummary =
          lastEntryStatus !== null
            ? `hudVisible=${String(lastEntryStatus.hudVisible)}, clampedElapsedSinceHudMs=${lastEntryStatus.clampedElapsedSinceHudMs}, wallElapsedMs=${lastEntryStatus.wallElapsedMs}`
            : 'no status captured';
        desyncErrors.push(
          `[${options.runLabel}/act#${actionsTaken}] Timed out waiting for battle entrance to complete (${statusSummary})`,
        );
        outcome = 'desync_aborted';
        break;
      }

      if (!verifiedBattleCanvas) {
        verifiedBattleCanvas = true;
        const battleCanvasOk = await verifyCanvasPaused();
        if (!battleCanvasOk) {
          desyncErrors.push(
            `[${options.runLabel}/act#${actionsTaken}] Main game canvas appears blank at battle-ready`,
          );
        }
      }

      const isBossBattle = shadow.battle?.isBoss === true;
      const battleShotTag = resolveBattleAutoScreenshotName({
        isBossBattle,
        floor: shadow.floor,
        flags: {
          capturedBattleShot,
          capturedBossShot,
          capturedFinalBossShot,
        },
      });
      if (battleShotTag === 'boss-battle-f5') {
        capturedFinalBossShot = true;
        await maybeShot('boss-battle-f5');
      } else if (battleShotTag === 'boss-battle') {
        capturedBossShot = true;
        await maybeShot('boss-battle');
      } else if (battleShotTag === 'battle-ready') {
        capturedBattleShot = true;
        await maybeShot('battle-ready');
      }

      const battleSync = await waitForDomSync(page, shadow, {
        checkCoords: false,
        checkBindingChance: true,
        context: `${options.runLabel}/act#${actionsTaken}/battleEnter`,
      });
      battleCheckpointsChecked += 1;
      if (battleSync.dom.battleChasePillVisible) {
        battleChasePillLeaks += 1;
      }
      if (isR48PactSetupHint(battleSync.dom)) {
        pactHintSeenCount += 1;
      }
      if ((battleSync.dom.relicSynergyActiveCount ?? 0) > maxRelicSynergiesActive) {
        maxRelicSynergiesActive = battleSync.dom.relicSynergyActiveCount ?? 0;
      }
      desyncErrors.push(...battleSync.errors);
      await sampleVisualCheckpointLayout(`battle-enter#${battlesEntered}`);
      await sampleBattlePopoversOnce();
      if (shadow.battle !== null) {
        const livingOnEnter = shadow.battle.enemies.filter((e) => e.hp > 0).length;
        const enterPactUnlock = resolveBattleTargetPactUnlockState(shadow.battle);
        await sampleDeepBattlePopoversOnce(
          `battle-enter#${battlesEntered}`,
          shadow.battle.turn,
          livingOnEnter,
          hasActiveDownsideRelicInShadow(shadow),
          shadow.battle.isBoss === true,
          enterPactUnlock.unlocked,
          enterPactUnlock.targetUid,
        );
      }
      prevModalFlags = extractMidRunModalOpenFlags(battleSync.dom);
      domCheckpoints.push(serializeDomCheckpoint(`battle-enter#${battlesEntered}`, battleSync.dom));
    } else if (leavingBattle) {
      mirror.reset();
      battleCadence.reset();
      let wasBossBattleExit = false;
      if (activeBattleTracker !== null) {
        wasBossBattleExit = activeBattleTracker.hasBossState === true;
        let pactedSpeciesId = activeBattleTracker.pactedSpeciesId;
        let fled = false;
        for (const ev of shadow.lastEvents) {
          if (ev.type === 'pact_resolved' && ev.succeeded) {
            pactedSpeciesId = ev.speciesId;
          } else if (ev.type === 'fled') {
            fled = true;
          }
        }
        battleLog.push({
          index: activeBattleTracker.index,
          floor: activeBattleTracker.floor,
          encounterId: activeBattleTracker.encounterId,
          tier: activeBattleTracker.tier,
          enemySpeciesIds: activeBattleTracker.enemySpeciesIds,
          hasBossState: activeBattleTracker.hasBossState,
          bossArchetypeId: activeBattleTracker.bossArchetypeId,
          turns: activeBattleTracker.turns,
          partyHpBefore: activeBattleTracker.partyHpBefore,
          partyHpAfter: shadow.party.members.map((m) => m.hp),
          outcome: fled ? 'fled' : pactedSpeciesId !== null ? 'pacted' : 'won',
          pactedSpeciesId,
        });
        activeBattleTracker = null;
      }
      // Wait out post-battle victory/pact outro (~0.74s-0.90s) until minimap returns.
      // On shots=ON runs, also live-verify Core [R169-Play-Core-1] (Space & non-landmark Enter
      // in-place battle-outro dismiss preserving 0 ticks & victory/pact whispers) inside a
      // strictly dual-anchored timing window so Clean 60Hz timing/frame-count remains 100% unchanged.
      const outroDeadline = Date.now() + 5000;
      let outroFinished = false;
      let outroLeakRecorded = false;
      let lastOutroDom: DomSnapshot | null = null;
      const isLowHzForFastDismiss =
        (cachedStartupRafPeriodMs !== null && cachedStartupRafPeriodMs > 25) ||
        (lastBattleEntryMedianMs !== null && lastBattleEntryMedianMs > 25);
      const isEligibleOutro =
        options.screenshotsDir !== null &&
        !isLowHzForFastDismiss &&
        battleExitInputSentMs !== null &&
        isEligibleForBattleOutroFastDismiss(shadow, wasBossBattleExit);
      if (isEligibleOutro) {
        eligibleBattleOutroFastDismissCount += 1;
      }
      const fastDismissKey = pendingBattleOutroFastDismissKeys[0] ?? null;
      const canExerciseFastDismiss = isEligibleOutro && fastDismissKey !== null;
      const fastDismissWindow = canExerciseFastDismiss
        ? resolveBattleOutroFastDismissWindowMs(options.preset)
        : null;
      // Formal start-time bracket: outroEarliestStartMs <= t_realStart <= outroActiveSinceMs.
      // Advances outroEarliestStartMs whenever battleOutroActive is still false (e.g. during
      // BATTLE_TURN_CADENCE_SEC deferred execution) without ever overestimating t_realStart.
      let outroEarliestStartMs: number | null =
        canExerciseFastDismiss && battleExitInputSentMs !== null
          ? pactModalNotYetOutroAtMs !== null
            ? Math.max(battleExitInputSentMs, pactModalNotYetOutroAtMs)
            : battleExitInputSentMs
          : null;
      let outroActiveSinceMs: number | null =
        canExerciseFastDismiss && pactModalOutroActiveAtMs !== null
          ? pactModalOutroActiveAtMs
          : null;
      let fastDismissHandledThisBattle = false;
      while (Date.now() < outroDeadline) {
        const beforeOutroReadMs =
          canExerciseFastDismiss && outroActiveSinceMs === null ? Date.now() : 0;
        lastOutroDom = await readDomSnapshot(page);
        if (canExerciseFastDismiss && outroActiveSinceMs === null) {
          if (lastOutroDom.battleOutroActive === true) {
            outroActiveSinceMs = Date.now();
          } else if (outroEarliestStartMs !== null && beforeOutroReadMs > outroEarliestStartMs) {
            outroEarliestStartMs = beforeOutroReadMs;
          }
        }
        if (!outroLeakRecorded) {
          const outroViolations = collectBattleOutroDomViolations(
            lastOutroDom,
            `[${options.runLabel}/act#${actionsTaken}/battleOutro] `,
          );
          if (outroViolations.length > 0) {
            desyncErrors.push(...outroViolations);
            outroLeakRecorded = true;
          }
        }
        if (!lastOutroDom.minimapHidden && !lastOutroDom.bindingBarVisible) {
          outroFinished = true;
          break;
        }
        if (
          canExerciseFastDismiss &&
          !fastDismissHandledThisBattle &&
          fastDismissKey !== null &&
          fastDismissWindow !== null &&
          outroActiveSinceMs !== null &&
          outroEarliestStartMs !== null
        ) {
          const nowMs = Date.now();
          const elapsedSinceLatestStartMs = nowMs - outroActiveSinceMs;
          const elapsedSinceEarliestStartMs = nowMs - outroEarliestStartMs;
          if (elapsedSinceEarliestStartMs > fastDismissWindow.maxElapsedMs) {
            // Missed safe upper bound (e.g. pactReplaceModal wait or host jitter); defer to next eligible battle exit to avoid natural-expiry race.
            fastDismissHandledThisBattle = true;
          } else if (
            elapsedSinceLatestStartMs >= fastDismissWindow.minElapsedMs &&
            lastOutroDom.battleOutroActive === true &&
            lastOutroDom.minimapHidden === true &&
            !hasOpenBlockingDomModal(lastOutroDom)
          ) {
            // Blur any interactive focused element (ExploreScene ignores Space/Enter outro dismiss when an interactive element holds focus).
            await page.evaluate<void>(
              '(() => { const active = document.activeElement; if (active && typeof active.blur === "function") active.blur(); })()',
            );
            const beforeDismissDom = await readDomSnapshot(page);
            const pressAtMs = Date.now();
            if (
              pressAtMs - outroEarliestStartMs > fastDismissWindow.maxElapsedMs ||
              beforeDismissDom.battleOutroActive !== true ||
              beforeDismissDom.minimapHidden !== true ||
              hasOpenBlockingDomModal(beforeDismissDom)
            ) {
              // Blur/re-read pushed past safe window or outro ended; defer cleanly without popping pendingBattleOutroFastDismissKeys.
              fastDismissHandledThisBattle = true;
              lastOutroDom = beforeDismissDom;
              if (
                !beforeDismissDom.minimapHidden &&
                !beforeDismissDom.bindingBarVisible &&
                beforeDismissDom.battleOutroActive !== true
              ) {
                outroFinished = true;
                break;
              }
            } else {
              fastDismissHandledThisBattle = true;
              pendingBattleOutroFastDismissKeys.shift();
              await page.pressKey(fastDismissKey);
              const dismissDeadline = Math.min(
                pressAtMs + fastDismissWindow.maxDismissWaitMs,
                outroEarliestStartMs + fastDismissWindow.baseOutroMs - 60,
              );
              let afterDismissDom = await readDomSnapshot(page);
              while (
                Date.now() < dismissDeadline &&
                (afterDismissDom.minimapHidden ||
                  afterDismissDom.bindingBarVisible ||
                  afterDismissDom.battleOutroActive === true)
              ) {
                await sleep(16);
                afterDismissDom = await readDomSnapshot(page);
              }
              const dismissErrs = evaluateBattleOutroFastDismissProbe({
                key: fastDismissKey,
                beforeDom: beforeDismissDom,
                afterDom: afterDismissDom,
                prefix: `[${options.runLabel}/act#${actionsTaken}/battleOutro:${fastDismissKey}] `,
                expectedCoords: {
                  x: shadow.dungeon.playerPos.x,
                  y: shadow.dungeon.playerPos.y,
                },
              });
              if (dismissErrs.length > 0) {
                desyncErrors.push(...dismissErrs);
              } else {
                battleOutroFastDismissKeysVerified.push(fastDismissKey);
              }
              lastOutroDom = afterDismissDom;
              if (
                !afterDismissDom.minimapHidden &&
                !afterDismissDom.bindingBarVisible &&
                afterDismissDom.battleOutroActive !== true
              ) {
                outroFinished = true;
                break;
              }
            }
          }
        }
        await sleep(canExerciseFastDismiss && !fastDismissHandledThisBattle ? 25 : 30);
      }
      if (!outroFinished) {
        desyncErrors.push(
          `[${options.runLabel}/act#${actionsTaken}] Battle outro failed to end within 5000ms (minimapHidden=${String(lastOutroDom?.minimapHidden)}, bindingBarVisible=${String(lastOutroDom?.bindingBarVisible)})`,
        );
        outcome = 'desync_aborted';
        break;
      }
      const postBattleSync = await waitForDomSync(page, shadow, {
        checkCoords: true,
        context: `${options.runLabel}/act#${actionsTaken}/battleExit`,
      });
      if (shadow.lastEvents.some((ev) => ev.type === 'elite_trial_resolved' && ev.choice === 'accept')) {
        eliteTrialsResolved += 1;
      }
      if ((postBattleSync.dom.relicSynergyActiveCount ?? 0) > maxRelicSynergiesActive) {
        maxRelicSynergiesActive = postBattleSync.dom.relicSynergyActiveCount ?? 0;
      }
      desyncErrors.push(...postBattleSync.errors);
      await sampleVisualCheckpointLayout(`battle-exit#${battlesEntered}`);
      domCheckpoints.push(serializeDomCheckpoint(`battle-exit#${battlesEntered}`, postBattleSync.dom));
      if (
        !capturedBattleRewardShot &&
        shadow.pendingBattleReward != null &&
        postBattleSync.dom.shrineOpen
      ) {
        capturedBattleRewardShot = true;
        await maybeShot('battle-reward');
      }
      await runMidRunReloadHookIfDue('battle_exit');
    } else {
      if (endedBattleToTerminal) {
        battleCadence.reset();
      }
      if (endedBattleToTerminal && activeBattleTracker !== null) {
        let pactedSpeciesId = activeBattleTracker.pactedSpeciesId;
        for (const ev of shadow.lastEvents) {
          if (ev.type === 'pact_resolved' && ev.succeeded) {
            pactedSpeciesId = ev.speciesId;
          }
        }
        battleLog.push({
          index: activeBattleTracker.index,
          floor: activeBattleTracker.floor,
          encounterId: activeBattleTracker.encounterId,
          tier: activeBattleTracker.tier,
          enemySpeciesIds: activeBattleTracker.enemySpeciesIds,
          hasBossState: activeBattleTracker.hasBossState,
          bossArchetypeId: activeBattleTracker.bossArchetypeId,
          turns: activeBattleTracker.turns,
          partyHpBefore: activeBattleTracker.partyHpBefore,
          partyHpAfter: shadow.party.members.map((m) => m.hp),
          outcome:
            shadow.phase === 'gameover' ? 'lost' : pactedSpeciesId !== null ? 'pacted' : 'won',
          pactedSpeciesId,
        });
        activeBattleTracker = null;
      } else if (shadow.phase === 'battle' && activeBattleTracker !== null) {
        activeBattleTracker.turns = Math.max(
          activeBattleTracker.turns,
          shadow.battle?.turn ?? activeBattleTracker.turns,
        );
        for (const ev of shadow.lastEvents) {
          if (ev.type === 'pact_resolved' && ev.succeeded) {
            activeBattleTracker.pactedSpeciesId = ev.speciesId;
          }
        }
      }
      if (shadow.phase === 'explore' && plan.simInput.type === 'move') {
        stepsOnFloor += 1;
        if (!revealedSecretRoomThisStep) {
          recentExplorePos.push(
            `${shadow.floor}:${shadow.dungeon.playerPos.x},${shadow.dungeon.playerPos.y}`,
          );
          if (recentExplorePos.length > 8) {
            recentExplorePos.shift();
          }
        }
      }
      if (descendingFloor) {
        stepsOnFloor = 0;
        battlesOnFloor = 0;
        recentExplorePos.length = 0;
        declinedEliteTrialKeys.clear();
      }
      const selectedTargetIdx =
        shadow.phase === 'battle' && shadow.battle !== null && mirror.hasManualTargetSelection
          ? mirror.resolveSelectedTargetIndex(shadow.battle)
          : undefined;
      const stepSync = await waitForDomSync(
        page,
        shadow,
        {
          checkCoords: shadow.phase === 'explore',
          checkBindingChance: shadow.phase === 'battle',
          ...(selectedTargetIdx !== undefined ? { selectedTargetIndex: selectedTargetIdx } : {}),
          context: `${options.runLabel}/act#${actionsTaken}/${plan.reason}`,
        },
        resolveStepSyncTimeoutMs(endedBattleToTerminal),
      );
      if (shadow.phase === 'battle') {
        // Anchor battle same-action cadence strictly AFTER waitForDomSync confirms
        // ExploreScene actually committed the turn and re-armed armBattleTurnCadence()
        // (prevents A -> B(deferred) -> B premature countdown).
        const committedRafSeq = await readProbeRafSeq();
        battleCadence.recordCommitted(nextBattleAction, performance.now(), committedRafSeq);
        battleCheckpointsChecked += 1;
        if (stepSync.dom.battleChasePillVisible) {
          battleChasePillLeaks += 1;
        }
        if (isR48PactSetupHint(stepSync.dom)) {
          pactHintSeenCount += 1;
        }
        if (shadow.battle !== null && pendingDeepBattlePopoverCheckpoints.size > 0) {
          const livingNow = shadow.battle.enemies.filter((e) => e.hp > 0).length;
          const turnPactUnlock = resolveBattleTargetPactUnlockState(shadow.battle, selectedTargetIdx);
          await sampleDeepBattlePopoversOnce(
            `battle#${battlesEntered}/T${shadow.battle.turn}`,
            shadow.battle.turn,
            livingNow,
            false,
            shadow.battle.isBoss === true,
            turnPactUnlock.unlocked,
            turnPactUnlock.targetUid,
          );
        }
      }
      const curModalFlags = extractMidRunModalOpenFlags(stepSync.dom);
      if (shouldSampleMidRunLayoutCheckpoint(prevModalFlags, curModalFlags)) {
        await sampleVisualCheckpointLayout(`act#${actionsTaken}/${plan.reason}`);
      }
      prevModalFlags = curModalFlags;
      desyncErrors.push(...stepSync.errors);
      if (shadow.lastEvents.some((ev) => ev.type === 'vault_resolved' && ev.choice !== 'leave')) {
        vaultsResolved += 1;
      }
      if (shadow.lastEvents.some((ev) => ev.type === 'altar_resolved' && ev.choice === 'offer')) {
        altarsResolved += 1;
      }
      if (shadow.lastEvents.some((ev) => ev.type === 'elite_trial_resolved' && ev.choice === 'accept')) {
        eliteTrialsResolved += 1;
      }
      if ((stepSync.dom.relicSynergyActiveCount ?? 0) > maxRelicSynergiesActive) {
        maxRelicSynergiesActive = stepSync.dom.relicSynergyActiveCount ?? 0;
      }
      let justCapturedSecretRoomRevealThisStep = false;
      if (descendingFloor) {
        domCheckpoints.push(serializeDomCheckpoint(`floor-transition#${shadow.floor}`, stepSync.dom));
        if (!capturedFloors.has(shadow.floor)) {
          capturedFloors.add(shadow.floor);
          if (options.screenshotsDir !== null) {
            await maybeShot(`floor-${shadow.floor}`, 80);
          }
        }
        await runMidRunReloadHookIfDue('floor_descend');
      } else if (!capturedShrineShot && shadow.pendingShrineOffer != null && stepSync.dom.shrineOpen) {
        capturedShrineShot = true;
        await maybeShot('shrine');
      } else if (
        !capturedBattleRewardShot &&
        shadow.pendingBattleReward != null &&
        stepSync.dom.shrineOpen
      ) {
        capturedBattleRewardShot = true;
        await maybeShot('battle-reward');
      } else if (!capturedVaultShot && shadow.pendingVaultId != null && stepSync.dom.vaultOpen) {
        capturedVaultShot = true;
        await maybeShot('vault');
      } else if (
        !capturedAltarShot &&
        shadow.altarMode === true &&
        shadow.pendingAltarId != null &&
        stepSync.dom.altarOpen === true
      ) {
        capturedAltarShot = true;
        await maybeShot('altar');
      } else if (
        !capturedEliteTrialShot &&
        shadow.eliteTrialMode === true &&
        shadow.pendingEliteTrialId != null &&
        stepSync.dom.eliteTrialOpen === true
      ) {
        capturedEliteTrialShot = true;
        await maybeShot('elite-trial');
      } else if (
        !capturedSecretRoomRevealShot &&
        revealedSecretRoomThisStep &&
        shadow.phase === 'explore'
      ) {
        capturedSecretRoomRevealShot = true;
        justCapturedSecretRoomRevealThisStep = true;
        await maybeShot('secret-room-revealed', 60);
      } else if (
        !capturedSecretRoomClaimShot &&
        claimedSecretRoomThisStep &&
        shadow.phase === 'explore'
      ) {
        capturedSecretRoomClaimShot = true;
        await maybeShot('secret-room-claimed', 60);
      } else if (!capturedTrapShot && triggeredTrapThisStep && shadow.phase === 'explore') {
        capturedTrapShot = true;
        await maybeShot('trap-triggered', 60);
      } else if (canTriggerMidRunReload(shadow) && shadow.stats.stepsTaken >= 6) {
        await runMidRunReloadHookIfDue('explore_checkpoint');
      }

      // Dedicated shots=ON-only visual hooks decoupled from midRunReloadOnce so shots=OFF
      // incurs zero extra checks and zero mid-run F5 reload timing shift.
      if (options.screenshotsDir !== null) {
        if (
          !capturedCourtyardHearthKindledShot &&
          shouldCaptureCourtyardHearthKindledShot(
            shadow,
            stepSync.dom,
            kindledCourtyardHearthThisStep,
          )
        ) {
          capturedCourtyardHearthKindledShot = true;
          await maybeShot('courtyard-hearth-kindled', 60);
        }
        if (
          !capturedLanternLitShot &&
          shouldCaptureLanternLitShot(shadow, ignitedSteleBrazierThisStep, stepSync.dom)
        ) {
          capturedLanternLitShot = true;
          await maybeShot('lantern-lit', 60);
        }
        if (
          !capturedTideSurgeShot &&
          shouldCaptureTideSurgeShot(shadow, triggeredTideSurgeThisStep)
        ) {
          capturedTideSurgeShot = true;
          await maybeShot('tide-surge', 60);
        }
        if (!capturedBossChargeShot && shouldCaptureBossChargeShot(shadow, stepSync.dom)) {
          capturedBossChargeShot = true;
          await sampleVisualCheckpointLayout('boss-charge');
          await maybeShot('boss-charge', 60);
        }
        if (!capturedVaultApproachShot && shouldCaptureVaultApproachShot(shadow, stepSync.dom)) {
          capturedVaultApproachShot = true;
          await maybeShot('vault-approach', 60);
        }
        if (
          shadow.floor >= 2 &&
          shadow.floor <= 5 &&
          !capturedFloorInlayApproachShots.has(shadow.floor) &&
          shouldCaptureSpecialRoomInlayApproachShot(shadow, stepSync.dom, shadow.floor, {
            includeSecret: !justCapturedSecretRoomRevealThisStep,
          })
        ) {
          capturedFloorInlayApproachShots.add(shadow.floor);
          await maybeShot(`floor-${shadow.floor}-inlay-approach`, 60);
        }
        if (
          !justCapturedSecretRoomRevealThisStep &&
          !capturedSecretRoomInlayApproachShot &&
          shouldCaptureRevealedSecretRoomInlayApproachShot(shadow, stepSync.dom)
        ) {
          capturedSecretRoomInlayApproachShot = true;
          await maybeShot('secret-room-inlay-approach', 60);
        }
      }
    }

    if (desyncErrors.length > 0) {
      outcome = 'desync_aborted';
      break;
    }
  }

  if (outcome === 'max_steps') {
    if (shadow.phase === 'victory') outcome = 'victory';
    else if (shadow.phase === 'gameover') outcome = 'gameover';
    else if (options.stopAfterFloor !== null && shadow.floor > options.stopAfterFloor) {
      outcome = 'stopped_at_floor';
    } else if (options.targetFloor !== null && shadow.floor >= options.targetFloor) {
      outcome = 'stopped_at_floor';
    }
  }

  desyncErrors.push(
    ...collectUnopenedRequiredBattlePopoverErrors(options.runLabel, pendingBattlePopoverSelectors, {
      screenshotsEnabled: options.screenshotsDir !== null,
      battlesEntered,
      outcome,
    }),
  );
  desyncErrors.push(
    ...collectUnverifiedBattleOutroFastDismissErrors(
      options.runLabel,
      battleOutroFastDismissKeysVerified,
      {
        screenshotsEnabled: options.screenshotsDir !== null,
        eligibleCount: eligibleBattleOutroFastDismissCount,
        outcome,
      },
    ),
  );

  await sleep(60);
  const finalDom = await readDomSnapshot(page);
  domCheckpoints.push(serializeDomCheckpoint('final-dom', finalDom));
  const browserDomDigest = computeBrowserDomDigest(domCheckpoints);
  await maybeShot('final');

  const finalSeg = await collectProbeTelemetrySegment(page, {
    cdpErrorStartIndex: cdpErrorOffset,
    cdpWarningStartIndex: cdpWarningOffset,
    probeErrorStartIndex: probeErrorOffset,
  });
  telemetrySegments.push(finalSeg);
  // Post-telemetry final-dom layout check runs AFTER collectProbeTelemetrySegment freezes perf buffers,
  // guaranteeing zero forced-reflow contamination on clean shots=OFF runs.
  try {
    recordUiLayoutOverflows('final-dom', await readUiLayoutOverflows(page));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    desyncErrors.push(`[${options.runLabel}/final-dom] readUiLayoutOverflows failed: ${msg}`);
  }
  const telemetry = aggregateProbeTelemetry(telemetrySegments);
  const reloadSegments =
    preReloadSegment !== null
      ? {
          preReload: toReloadSegmentMetrics(preReloadSegment),
          postReload: toReloadSegmentMetrics(finalSeg),
        }
      : undefined;

  const battleEntryRollup = summarizeBattleEntryMetrics(telemetry.battleEntries);

  if (activeBattleTracker !== null) {
    battleLog.push({
      index: activeBattleTracker.index,
      floor: activeBattleTracker.floor,
      encounterId: activeBattleTracker.encounterId,
      tier: activeBattleTracker.tier,
      enemySpeciesIds: activeBattleTracker.enemySpeciesIds,
      hasBossState: activeBattleTracker.hasBossState,
      bossArchetypeId: activeBattleTracker.bossArchetypeId,
      turns: activeBattleTracker.turns,
      partyHpBefore: activeBattleTracker.partyHpBefore,
      partyHpAfter: shadow.party.members.map((m) => m.hp),
      outcome: 'aborted',
      pactedSpeciesId: activeBattleTracker.pactedSpeciesId,
    });
    activeBattleTracker = null;
  }

  const wallDurationMs = Math.max(0, Date.now() - wallStart);
  const gameplayWallDurationMs = Math.max(
    0,
    wallDurationMs -
      screenshotPausedMs -
      canvasCheckPausedMs -
      layoutCheckPausedMs -
      reloadPausedMs -
      initialHarnessPausedMs,
  );

  return {
    seed: options.seed,
    runLabel: options.runLabel,
    motion: options.preset,
    floors: options.floors,
    outcome,
    finalPhase: shadow.phase,
    finalStateHash: hashShadow(shadow),
    browserDomDigest,
    floorReached: shadow.stats.maxFloorReached,
    finalFloor: shadow.floor,
    deathCause: shadow.stats.deathCause,
    deathFloor: shadow.stats.deathFloor,
    battlesEntered,
    battlesWon: shadow.stats.battlesWon,
    battleCheckpointsChecked,
    battleChasePillLeaks,
    stepsTaken: shadow.stats.stepsTaken,
    ticksTaken: shadow.tick,
    pactsAttempted: shadow.stats.pactsAttempted,
    pactsSucceeded: shadow.stats.pactsSucceeded,
    pactedSpeciesIds: [...shadow.stats.newlyPactedSpeciesIds],
    relicsCollected: shadow.relics.length,
    relicIds: shadow.relics.map((r) => r.id),
    battleLog,
    wallDurationMs,
    gameplayWallDurationMs,
    screenshotPausedMs,
    canvasCheckPausedMs,
    ...(layoutCheckPausedMs > 0 ? { layoutCheckPausedMs } : {}),
    reloadPausedMs,
    resumeTimeoutCount:
      telemetry.resumeTimeoutCount === undefined
        ? 0
        : typeof telemetry.resumeTimeoutCount === 'number'
          ? telemetry.resumeTimeoutCount
          : Number.NaN,
    motionVerification: options.motionVerification,
    framePacing: telemetry.framePacing,
    longTasks: telemetry.longTasks,
    battleEntries: telemetry.battleEntries,
    battleEntryMaxFrameMs: battleEntryRollup.battleEntryMaxFrameMs,
    battleEntryColdMaxFrameMs: battleEntryRollup.battleEntryColdMaxFrameMs,
    battleEntrySteadyMaxFrameMs: battleEntryRollup.battleEntrySteadyMaxFrameMs,
    battleEntryFramesOver33ms: battleEntryRollup.battleEntryFramesOver33ms,
    battleEntryFramesOver50ms: battleEntryRollup.battleEntryFramesOver50ms,
    vaultsResolved,
    ...(altarsResolved > 0 ? { altarsResolved } : {}),
    ...(eliteTrialsResolved > 0 ? { eliteTrialsResolved } : {}),
    ...(secretRoomsRevealed > 0 ? { secretRoomsRevealed } : {}),
    ...(secretRoomsClaimed > 0 ? { secretRoomsClaimed } : {}),
    ...(maxRelicSynergiesActive > 0 ? { maxRelicSynergiesActive } : {}),
    trapsTriggered,
    ...(courtyardHearthsKindled > 0 ? { courtyardHearthsKindled } : {}),
    floorThemeRulesSeen,
    corrodeTideSurges,
    corrodeTideDamage,
    pactHintSeenCount,
    ...(telemetry.segmentHzDriftPct !== undefined
      ? { segmentHzDriftPct: telemetry.segmentHzDriftPct }
      : {}),
    ...(telemetry.segmentHzDriftWarning !== undefined
      ? { segmentHzDriftWarning: telemetry.segmentHzDriftWarning }
      : {}),
    ...(reloadSegments !== undefined ? { reloadSegments } : {}),
    errors: telemetry.errors,
    warnings: telemetry.warnings,
    desyncErrors,
    ...(uiLayoutWarningMap.size > 0
      ? { uiLayoutWarnings: Array.from(uiLayoutWarningMap.values()) }
      : {}),
    uiLayoutCheckpointsSampled,
    ...(battleOutroFastDismissKeysVerified.length > 0
      ? { battleOutroFastDismissKeysVerified }
      : {}),
    screenshotsEnabled: options.screenshotsDir !== null,
    screenshots,
  };
}
