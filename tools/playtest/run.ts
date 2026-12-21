import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CODEX_DATASET } from '../../src/data/index';
import {
  DEFAULT_BROWSER_RUN_MODE_FLAGS,
  resolveBrowserRunModeFlags,
  type BrowserRunModeFlags,
} from '../../src/save/browserModes';
import { parseBootQuery } from '../../src/save/storage';
import { buildSeedSyncedUrl } from '../../src/scenes/exploreSceneHelpers';
import {
  formatCampaignUiLayoutWarningsLine,
  resolveCampaignMeasuredHz,
  runBaseCampCampaign,
  type BaseCampSubModalPerfMetric,
  type CampaignReport,
} from './campaign';
import {
  CANONICAL_MIN_60HZ,
  DEFAULT_VITE_PORT,
  LOW_HZ_NON_COMPARABLE_TAG,
  SHOTS_ON_NON_COMPARABLE_TAG,
  attachMeasuredHzToEnvironment,
  effectiveHzFromMedianMs,
  isLowHzFramePacing,
  launchManagedChrome,
  resolveEffectiveMeasuredHz,
  resolvePlaytestEnvironment,
  sleep,
  startViteServer,
  type BrowserErrorEvent,
  type CdpBrowserClient,
  type CdpPage,
  type ManagedChromeHandle,
  type PlaytestEnvironmentInfo,
  type ViteServerHandle,
} from './cdp';
import {
  collectHardUiLayoutFailures,
  configureMotionPreset,
  playRunOnPage,
  settlePreGameplayReady,
  validateBattleEntries as validateBattleEntriesCore,
  validateCrossRunHzComparability,
  validateCrossRunPerfComparability,
  validateRunPerfBudget,
  waitForAppReady,
  waitForDomSync,
  type BattleEntryValidationTarget as CoreBattleEntryValidationTarget,
  type BattleLogEntry,
  type MeasuredHzSample,
  type MotionCliOption,
  type MotionPreset,
  type MotionVerification,
  type PerfValidationOptions,
  type PlaythroughSummary,
} from './playthrough';
import {
  MIN_BATTLE_ENTRY_FRAMES_FOR_OWN_HZ,
  beginWalkSession,
  collectProbeTelemetry,
  endWalkSession,
  installPassiveProbe,
  markGameplayReadyAndAnchor,
  readDomSnapshot,
  waitForBlitStationary,
  type BattleEntryMetric,
  type FramePacingSummary,
  type LongTaskSummary,
  type PerfSpikeAttribution,
  type WalkSampleMetrics,
} from './probe';
import {
  DIR_TO_KEY,
  createShadowRun,
  findFloor1WalkCorridor,
  serializeBrowserRunModeQuery,
  stepShadow,
} from './strategy';

export {
  playRunOnPage,
  type BattleLogEntry,
  type MotionCliOption,
  type MotionPreset,
  type MotionVerification,
  type PerfValidationOptions,
  type PlaythroughSummary,
};

export interface BattleEntryValidationTarget extends CoreBattleEntryValidationTarget {
  readonly screenshotsEnabled?: boolean;
}

/**
 * Validates battle-entry perf budgets and cross-motion timing invariants, and rejects mixing
 * `screenshotsEnabled: true` with `screenshotsEnabled: false` under `motionOption === 'both'`
 * (uniform all-true, all-false, or omitted `screenshotsEnabled` remain backward-compatible).
 */
export function validateBattleEntries(
  runs: readonly BattleEntryValidationTarget[],
  motionOption: MotionCliOption,
  options?: PerfValidationOptions,
): readonly string[] {
  return validateBattleEntriesCore(runs, motionOption, options);
}

export interface CliOptions {
  readonly seeds: readonly number[];
  readonly floors: number;
  readonly stopAfterFloor: number | null;
  readonly targetFloor: number | null;
  readonly motion: MotionCliOption;
  readonly verifyDeterminism: boolean;
  readonly campaign: boolean;
  readonly browserModes: BrowserRunModeFlags;
  readonly altarMode: boolean;
  readonly secretRoomMode: boolean;
  readonly gpu: boolean;
  readonly screenshotsDir: string | null;
  readonly port: number;
  readonly maxSteps: number;
  readonly json: boolean;
  readonly help: boolean;
}

export interface WalkBurstReport {
  readonly seed: number;
  readonly motion: MotionPreset;
  readonly screenshotsEnabled: false;
  readonly corridorDir: string | null;
  readonly corridorMaxTiles: number;
  readonly singleStep: WalkSampleMetrics | null;
  readonly continuousHold: WalkSampleMetrics | null;
  readonly framePacing: FramePacingSummary;
  readonly longTasks?: LongTaskSummary;
  readonly errors: readonly BrowserErrorEvent[];
  readonly warnings: readonly BrowserErrorEvent[];
  readonly desyncErrors: readonly string[];
  readonly passed: boolean;
}

export interface WalkBurstPerfTarget {
  readonly label?: string;
  readonly seed?: number;
  readonly motion?: MotionPreset;
  readonly framePacing: FramePacingSummary;
  readonly longTasks?: LongTaskSummary;
}

const EMPTY_LONG_TASK_SUMMARY: LongTaskSummary = {
  supported: false,
  bootCount: 0,
  bootMaxMs: 0,
  gameplayCount: 0,
  gameplayMaxMs: 0,
  gameplayTotalMs: 0,
  totalCount: 0,
  maxDurationMs: 0,
};

/**
 * Validates frame-pacing & gameplay LongTask perf budgets for a Floor 1 walk burst sample
 * using the same canonical >=50Hz (>50ms) and low-Hz (>max(50, 2.5*median)) thresholds
 * as `validateRunPerfBudget`.
 */
export function validateWalkBurstPerf(
  report: WalkBurstPerfTarget,
  options?: PerfValidationOptions,
): string[] {
  const runLabel =
    report.label ??
    (report.seed !== undefined && report.motion !== undefined
      ? `walkBurst(seed=${report.seed},${report.motion})`
      : report.motion !== undefined
        ? `walkBurst/${report.motion}`
        : 'walkBurst');
  return [
    ...validateRunPerfBudget(
      {
        runLabel,
        framePacing: report.framePacing,
        longTasks: report.longTasks ?? EMPTY_LONG_TASK_SUMMARY,
      },
      undefined,
      options,
    ),
  ];
}

const EMPTY_FRAME_PACING_SUMMARY: FramePacingSummary = {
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
};

interface DeterminismCheckReport {
  readonly seed: number;
  readonly passed: boolean;
  readonly baselineLabel: string;
  readonly baselineHash: string;
  readonly baselineDomDigest: string;
  readonly comparisons: ReadonlyArray<{
    readonly label: string;
    readonly motion: MotionPreset;
    readonly hash: string;
    readonly domDigest: string;
    readonly matched: boolean;
    readonly diffs: readonly string[];
  }>;
}

interface FullPlaytestReport {
  readonly ok: boolean;
  readonly environment: PlaytestEnvironmentInfo;
  readonly port: number;
  readonly floors: number;
  readonly legacyMode?: boolean;
  readonly shrineChoiceMode?: boolean;
  readonly sanctuaryMode?: boolean;
  readonly vaultMode?: boolean;
  readonly trapMode?: boolean;
  readonly floorThemeMode?: boolean;
  readonly dedupeFloorEncounters?: boolean;
  readonly battleRewardMode?: boolean;
  readonly relicSynergyMode?: boolean;
  readonly eliteTrialMode?: boolean;
  readonly altarMode?: boolean;
  readonly secretRoomMode?: boolean;
  readonly motionOption: MotionCliOption;
  readonly verifyDeterminism: boolean;
  readonly walkBursts: readonly WalkBurstReport[];
  readonly runs: readonly PlaythroughSummary[];
  readonly determinismChecks: readonly DeterminismCheckReport[];
  readonly perfComparabilityNotes?: readonly string[];
  readonly failureReasons: readonly string[];
}

function parseIntArg(raw: string, name: string, min: number, max: number): number {
  const trimmed = raw.trim();
  if (!/^[+-]?\d+$/.test(trimmed)) {
    throw new Error(`Invalid ${name}="${raw}" (expected integer in [${min}, ${max}])`);
  }
  const n = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(`Invalid ${name}="${raw}" (expected integer in [${min}, ${max}])`);
  }
  return n;
}

export function parseCliArgs(argv: readonly string[]): CliOptions {
  let seed = 42;
  let seeds: number[] | null = null;
  let hasSeedArg = false;
  let hasSeedsArg = false;
  let floors = 5;
  let stopAfterFloor: number | null = null;
  let targetFloor: number | null = null;
  let motion: MotionCliOption = 'normal';
  let verifyDeterminism = false;
  let campaign = false;
  const modeQueryParts: string[] = [];
  let gpu = false;
  let screenshotsDir: string | null = null;
  let port = DEFAULT_VITE_PORT;
  let maxSteps = 1200;
  let json = false;
  let help = false;

  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--verify-determinism') {
      verifyDeterminism = true;
    } else if (arg === '--campaign') {
      campaign = true;
    } else if (arg === '--legacy') {
      modeQueryParts.push('legacy=1');
    } else if (arg === '--no-legacy') {
      modeQueryParts.push('legacy=0');
    } else if (arg === '--vault') {
      modeQueryParts.push('vault=1');
    } else if (arg === '--no-vault') {
      modeQueryParts.push('vault=0');
    } else if (arg === '--trap') {
      modeQueryParts.push('trap=1');
    } else if (arg === '--no-trap') {
      modeQueryParts.push('trap=0');
    } else if (arg === '--floor-theme' || arg === '--floorTheme') {
      modeQueryParts.push('floorTheme=1');
    } else if (arg === '--no-floor-theme' || arg === '--no-floorTheme') {
      modeQueryParts.push('floorTheme=0');
    } else if (arg === '--dedupe') {
      modeQueryParts.push('dedupe=1');
    } else if (arg === '--no-dedupe') {
      modeQueryParts.push('dedupe=0');
    } else if (arg === '--battle-reward' || arg === '--battleReward') {
      modeQueryParts.push('battleReward=1');
    } else if (arg === '--no-battle-reward' || arg === '--no-battleReward') {
      modeQueryParts.push('battleReward=0');
    } else if (arg === '--relic-synergy' || arg === '--relicSynergy') {
      modeQueryParts.push('relicSynergy=1');
    } else if (arg === '--no-relic-synergy' || arg === '--no-relicSynergy') {
      modeQueryParts.push('relicSynergy=0');
    } else if (arg === '--elite-trial' || arg === '--eliteTrial') {
      modeQueryParts.push('eliteTrial=1');
    } else if (arg === '--no-elite-trial' || arg === '--no-eliteTrial') {
      modeQueryParts.push('eliteTrial=0');
    } else if (arg === '--shrine') {
      modeQueryParts.push('shrine=1');
    } else if (arg === '--no-shrine') {
      modeQueryParts.push('shrine=0');
    } else if (arg === '--sanctuary') {
      modeQueryParts.push('sanctuary=1');
    } else if (arg === '--no-sanctuary') {
      modeQueryParts.push('sanctuary=0');
    } else if (arg === '--altar') {
      modeQueryParts.push('altar=1');
    } else if (arg === '--no-altar') {
      modeQueryParts.push('altar=0');
    } else if (arg === '--secret-room' || arg === '--secretRoom') {
      modeQueryParts.push('secretRoom=1');
    } else if (arg === '--no-secret-room' || arg === '--no-secretRoom') {
      modeQueryParts.push('secretRoom=0');
    } else if (arg === '--gpu') {
      gpu = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg.startsWith('--seed=')) {
      hasSeedArg = true;
      seed = parseIntArg(arg.slice('--seed='.length), '--seed', 0, 0x7fffffff);
    } else if (arg.startsWith('--seeds=')) {
      hasSeedsArg = true;
      const parts = arg
        .slice('--seeds='.length)
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      if (parts.length === 0) {
        throw new Error('--seeds requires at least one integer');
      }
      seeds = parts.map((p) => parseIntArg(p, '--seeds', 0, 0x7fffffff));
    } else if (arg.startsWith('--floors=')) {
      floors = parseIntArg(arg.slice('--floors='.length), '--floors', 1, 12);
    } else if (arg.startsWith('--stop-after-floor=')) {
      stopAfterFloor = parseIntArg(
        arg.slice('--stop-after-floor='.length),
        '--stop-after-floor',
        1,
        12,
      );
    } else if (arg.startsWith('--stop-after-floors=')) {
      stopAfterFloor = parseIntArg(
        arg.slice('--stop-after-floors='.length),
        '--stop-after-floors',
        1,
        12,
      );
    } else if (arg.startsWith('--target-floor=')) {
      targetFloor = parseIntArg(arg.slice('--target-floor='.length), '--target-floor', 1, 12);
    } else if (arg.startsWith('--motion=')) {
      const val = arg.slice('--motion='.length);
      if (val !== 'normal' && val !== 'os-reduced' && val !== 'ui-reduced' && val !== 'both') {
        throw new Error(`Invalid --motion="${val}" (expected normal|os-reduced|ui-reduced|both)`);
      }
      motion = val;
    } else if (arg.startsWith('--screenshots=')) {
      const val = arg.slice('--screenshots='.length).trim();
      screenshotsDir = val.length > 0 ? path.resolve(val) : null;
    } else if (arg.startsWith('--port=')) {
      port = parseIntArg(arg.slice('--port='.length), '--port', 1024, 65535);
    } else if (arg.startsWith('--max-steps=')) {
      maxSteps = parseIntArg(arg.slice('--max-steps='.length), '--max-steps', 20, 10000);
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }

  if (hasSeedArg && hasSeedsArg) {
    throw new Error('Cannot combine --seed and --seeds (use either --seed=<int> or --seeds=<a,b,...>)');
  }
  if (campaign && (hasSeedArg || hasSeedsArg)) {
    throw new Error(
      'Cannot combine --campaign with --seed or --seeds (--campaign uses canonical Base Camp seeds 20261128 -> 20261129)',
    );
  }
  if (campaign && verifyDeterminism) {
    throw new Error(
      'Cannot combine --campaign with --verify-determinism (campaign mode executes a single persistent 2-night sequence per motion preset)',
    );
  }
  if (campaign && stopAfterFloor !== null) {
    throw new Error(
      'Cannot combine --campaign with --stop-after-floor / --stop-after-floors (campaign runs require full settlement progression)',
    );
  }
  if (campaign && targetFloor !== null) {
    throw new Error(
      'Cannot combine --campaign with --target-floor (campaign runs require full settlement progression)',
    );
  }

  const browserModes = resolveBrowserRunModeFlags(
    modeQueryParts.length > 0 ? `?${modeQueryParts.join('&')}` : '',
  );

  return {
    seeds: seeds ?? [seed],
    floors,
    stopAfterFloor,
    targetFloor,
    motion,
    verifyDeterminism,
    campaign,
    browserModes,
    altarMode: browserModes.altarMode,
    secretRoomMode: browserModes.secretRoomMode,
    gpu,
    screenshotsDir,
    port,
    maxSteps,
    json,
    help,
  };
}

function printHelp(): void {
  console.log(`Nightcodex Headless Chrome (CDP) Playtest Bot

Usage:
  node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts [options]

Options:
  --seed=<int>                 Seed to run (default: 42)
  --seeds=<a,b,...>            Comma-separated list of seeds
  --floors=<int>               Dungeon maxFloors (default: 5)
  --stop-after-floor=<int>     Stop cleanly after clearing floor N (alias: --stop-after-floors=<int>)
  --target-floor=<int>         Stop cleanly upon reaching floor N
  --motion=<mode>              normal | os-reduced | ui-reduced | both (default: normal)
  --verify-determinism         Run each seed twice in fresh pages & verify identical finalStateHash
  --campaign                   Run full-night persistent 2-run Base Camp + F5 reload campaign
  --legacy / --no-legacy       Toggle ?legacy=1 fallback (default: all 11 mature browser modes ON)
  --vault / --no-vault         Override Treasure Vault mode (?vault=1 / ?vault=0)
  --trap / --no-trap           Override Corridor Trap mode (?trap=1 / ?trap=0)
  --floor-theme / --no-floor-theme  Override Floor Theme mode (?floorTheme=1 / ?floorTheme=0)
  --dedupe / --no-dedupe       Override Floor Encounter Dedupe (?dedupe=1 / ?dedupe=0)
  --shrine / --no-shrine       Override Shrine Choice mode (?shrine=1 / ?shrine=0)
  --sanctuary / --no-sanctuary Override Sanctuary mode (?sanctuary=1 / ?sanctuary=0)
  --battle-reward / --no-battle-reward  Override Elite/Boss Battle Reward mode (?battleReward=1 / ?battleReward=0)
  --relic-synergy / --no-relic-synergy  Override Relic Synergy mode (?relicSynergy=1 / ?relicSynergy=0)
  --elite-trial / --no-elite-trial      Override Elite Trial mode (?eliteTrial=1 / ?eliteTrial=0)
  --altar / --no-altar         Override Blood-Pact Altar mode (?altar=1 / ?altar=0)
  --secret-room / --no-secret-room      Override Secret Room mode (?secretRoom=1 / ?secretRoom=0)
  --gpu                        Enable hardware GPU compositor (default: --disable-gpu for canonical 60Hz)
  --screenshots=<dir>          Capture PNG screenshots at key moments
  --port=<int>                 Fixed Vite dev port (default: 16788)
  --max-steps=<int>            Safety action limit per run (default: 1200)
  --json                       Output full structured JSON report
  --help, -h                   Show this help
`);
}

async function openFreshGamePage(
  browser: CdpBrowserClient,
  baseUrl: string,
  seed: number,
  floors: number,
  preset: MotionPreset,
  browserModes: BrowserRunModeFlags = DEFAULT_BROWSER_RUN_MODE_FLAGS,
): Promise<{ readonly page: CdpPage; readonly motionVerification: MotionVerification; readonly bootUrl: string }> {
  const page = await browser.createIsolatedPage({ width: 1280, height: 720 });
  try {
    await installPassiveProbe(page);
    await page.setReducedMotionMedia(preset === 'os-reduced');
    const modeQuery = serializeBrowserRunModeQuery(browserModes);
    const url = `${baseUrl}/?seed=${seed}&floors=${floors}${modeQuery.length > 0 ? `&${modeQuery}` : ''}`;
    await page.navigate(url);
    await waitForAppReady(page);
    const motionVerification = await configureMotionPreset(page, preset);
    await settlePreGameplayReady(page);
    const anchored = await markGameplayReadyAndAnchor(page);
    if (!anchored) {
      throw new Error(`markGameplayReadyAndAnchor timed out on boot for seed=${seed} preset=${preset}`);
    }
    return { page, motionVerification, bootUrl: url };
  } catch (err) {
    await page.close();
    throw err;
  }
}

export function resolveWalkHoldSafetyTimeoutMs(measuredMedianMs: number): number {
  const safeMedian =
    Number.isFinite(measuredMedianMs) && measuredMedianMs > 0 ? measuredMedianMs : 16.67;
  const scale = Math.max(1, safeMedian / 16.67);
  return Math.min(3600, Math.round(1200 * scale));
}

export interface WalkBurstMetricsEvaluation {
  readonly holdOk: boolean;
  readonly singleOk: boolean;
  readonly errors: readonly string[];
}

export function evaluateWalkBurstMetrics(input: {
  readonly preset: MotionPreset;
  readonly tilesWalked: number;
  readonly minRequiredHoldTiles: number;
  readonly continuousHold: WalkSampleMetrics | null;
  readonly singleStep: WalkSampleMetrics | null;
}): WalkBurstMetricsEvaluation {
  const { preset, tilesWalked, minRequiredHoldTiles, continuousHold, singleStep } = input;
  const holdOk =
    continuousHold !== null &&
    tilesWalked >= minRequiredHoldTiles &&
    continuousHold.activeFrames >= 6 &&
    continuousHold.meanPxPerFrame > 0.5 &&
    continuousHold.snapFrames === 0 &&
    continuousHold.zeroMoveFrames === 0 &&
    continuousHold.cacheFullRebuilds === 0;
  const singleOk =
    singleStep === null ||
    (singleStep.activeFrames >= 2 &&
      singleStep.meanPxPerFrame > 0.5 &&
      singleStep.snapFrames === 0 &&
      singleStep.zeroMoveFrames === 0 &&
      singleStep.cacheFullRebuilds === 0);

  const errors: string[] = [];
  if (!holdOk) {
    errors.push(
      `[walkBurst/${preset}] continuous hold check failed: tilesWalked=${tilesWalked}, activeFrames=${String(continuousHold?.activeFrames)}, meanPx=${String(continuousHold?.meanPxPerFrame)}, snapFrames=${String(continuousHold?.snapFrames)}, zeroMoveFrames=${String(continuousHold?.zeroMoveFrames)}, cacheFullRebuilds=${String(continuousHold?.cacheFullRebuilds)}`,
    );
  }
  if (!singleOk && singleStep !== null) {
    errors.push(
      `[walkBurst/${preset}] single-step check failed: activeFrames=${singleStep.activeFrames}, meanPx=${singleStep.meanPxPerFrame}, snapFrames=${singleStep.snapFrames}, zeroMoveFrames=${singleStep.zeroMoveFrames}, cacheFullRebuilds=${singleStep.cacheFullRebuilds}`,
    );
  }
  return { holdOk, singleOk, errors };
}

/**
 * Dedicated Floor 1 walk sample burst: measures per-frame Canvas2D tile-cache displacement
 * during BOTH discrete single-step walking AND continuous held-key walking across >= 3 tiles.
 */
async function runWalkBurst(
  browser: CdpBrowserClient,
  baseUrl: string,
  seed: number,
  floors: number,
  preset: MotionPreset,
  browserModes: BrowserRunModeFlags = DEFAULT_BROWSER_RUN_MODE_FLAGS,
  requireCanonical60Hz = false,
): Promise<WalkBurstReport> {
  const modeQuery = serializeBrowserRunModeQuery(browserModes);
  const resolvedModes = resolveBrowserRunModeFlags(modeQuery.length > 0 ? `?${modeQuery}` : '');
  const initialShadow = createShadowRun(seed, floors, {
    browserModes: resolvedModes,
  });
  const plan = findFloor1WalkCorridor(initialShadow);
  if (plan === null) {
    return {
      seed,
      motion: preset,
      screenshotsEnabled: false,
      corridorDir: null,
      corridorMaxTiles: 0,
      singleStep: null,
      continuousHold: null,
      framePacing: EMPTY_FRAME_PACING_SUMMARY,
      longTasks: {
        supported: false,
        bootCount: 0,
        bootMaxMs: 0,
        gameplayCount: 0,
        gameplayMaxMs: 0,
        gameplayTotalMs: 0,
        totalCount: 0,
        maxDurationMs: 0,
      },
      errors: [],
      warnings: [],
      desyncErrors: [`No safe >=3-tile straight corridor found on Floor 1 for seed=${seed}`],
      passed: false,
    };
  }

  const { page, motionVerification } = await openFreshGamePage(
    browser,
    baseUrl,
    seed,
    floors,
    preset,
    resolvedModes,
  );
  const desyncErrors: string[] = [];
  if (!motionVerification.passed) {
    desyncErrors.push(...motionVerification.notes.map((n) => `[walkBurst/${preset}] ${n}`));
  }

  try {
    let shadow = initialShadow;
    const waitBlitOrRecord = async (stage: string): Promise<void> => {
      const settled = await waitForBlitStationary(page, 3, 1500);
      if (!settled) {
        desyncErrors.push(
          `[walkBurst/${preset}/${stage}] waitForBlitStationary timed out after 1500ms`,
        );
      }
    };

    // Let initial render settle onto static cache.
    await waitBlitOrRecord('initialSettle');

    // 1. Approach corridor start (if needed)
    for (const dir of plan.approachMoves) {
      await page.pressKey(DIR_TO_KEY[dir]);
      await page.waitAnimationFrame();
      shadow = stepShadow(shadow, { type: 'move', dir });
    }
    const preSingleSync = await waitForDomSync(page, shadow, {
      checkCoords: true,
      context: `walkBurst/${preset}/approach`,
    });
    desyncErrors.push(...preSingleSync.errors);
    await waitBlitOrRecord('postApproach');

    // 2. Single-step walk sample (sample each discrete step in its own session so inter-step settle frames never appear as mid-walk stalls)
    let singleStepMetrics: WalkSampleMetrics | null = null;
    if (plan.singleStepMoves.length > 0) {
      const stepSamples: WalkSampleMetrics[] = [];
      for (let idx = 0; idx < plan.singleStepMoves.length; idx += 1) {
        const dir = plan.singleStepMoves[idx]!;
        await waitBlitOrRecord(`preSingleStep#${idx}`);
        await beginWalkSession(page, 'single-step');
        await page.pressKey(DIR_TO_KEY[dir]);
        shadow = stepShadow(shadow, { type: 'move', dir });
        await waitBlitOrRecord(`postSingleStep#${idx}`);
        const rawStep = await endWalkSession(page);
        if (rawStep !== null) {
          stepSamples.push(rawStep);
        }
      }
      const afterSingleSync = await waitForDomSync(page, shadow, {
        checkCoords: true,
        context: `walkBurst/${preset}/singleStep`,
      });
      desyncErrors.push(...afterSingleSync.errors);
      if (stepSamples.length > 0) {
        const frameDeltasPx: number[] = [];
        let activeFrames = 0;
        let totalSessionFrames = 0;
        let totalDistancePx = 0;
        let maxPxPerFrame = 0;
        let zeroMoveFrames = 0;
        let snapFrames = 0;
        let selfShiftCount = 0;
        let cacheFullRebuilds = 0;
        for (const s of stepSamples) {
          frameDeltasPx.push(...s.frameDeltasPx);
          activeFrames += s.activeFrames;
          totalSessionFrames += s.totalSessionFrames;
          totalDistancePx += s.totalDistancePx;
          if (s.maxPxPerFrame > maxPxPerFrame) {
            maxPxPerFrame = s.maxPxPerFrame;
          }
          zeroMoveFrames += s.zeroMoveFrames;
          snapFrames += s.snapFrames;
          selfShiftCount += s.selfShiftCount;
          cacheFullRebuilds += s.cacheFullRebuilds;
        }
        const round2 = (v: number): number => Math.round(v * 100) / 100;
        singleStepMetrics = {
          kind: 'single-step',
          snapThresholdPx: stepSamples[0]!.snapThresholdPx,
          activeFrames,
          totalSessionFrames,
          frameDeltasPx,
          totalDistancePx: round2(totalDistancePx),
          meanPxPerFrame: activeFrames > 0 ? round2(totalDistancePx / activeFrames) : 0,
          maxPxPerFrame: round2(maxPxPerFrame),
          zeroMoveFrames,
          snapFrames,
          selfShiftCount,
          cacheFullRebuilds,
          tilesWalked: plan.singleStepMoves.length,
          syncVerified: afterSingleSync.errors.length === 0,
        };
      }
    }

    // 3. Continuous held-key walk keeping >= 1 safe overshoot buffer tile
    await waitBlitOrRecord('preContinuousHold');
    const preHoldTelemetry = await collectProbeTelemetry(page);
    const startPos = shadow.dungeon.playerPos;
    const holdKey = DIR_TO_KEY[plan.holdDir];
    const targetHoldTiles =
      plan.holdMaxTiles >= 4 ? Math.min(4, plan.holdMaxTiles - 1) : Math.max(2, plan.holdMaxTiles - 1);
    const minRequiredHoldTiles = plan.holdMaxTiles >= 4 ? 3 : 2;
    const holdSafetyTimeoutMs = resolveWalkHoldSafetyTimeoutMs(preHoldTelemetry.framePacing.medianMs);

    await beginWalkSession(page, 'continuous-hold');
    const holdStart = Date.now();
    await page.keyDown(holdKey, false);
    try {
      while (Date.now() - holdStart < holdSafetyTimeoutMs) {
        await sleep(20);
        const domNow = await readDomSnapshot(page);
        if (
          domNow.minimapHidden ||
          domNow.shrineOpen ||
          domNow.sanctuaryOpen ||
          domNow.vaultOpen === true ||
          domNow.altarOpen === true ||
          domNow.eliteTrialOpen === true ||
          domNow.settlementOpen
        ) {
          break;
        }
        if (domNow.playerX !== null && domNow.playerY !== null) {
          const tilesMoved =
            Math.abs(domNow.playerX - startPos.x) + Math.abs(domNow.playerY - startPos.y);
          if (tilesMoved >= targetHoldTiles) {
            break;
          }
        }
      }
    } finally {
      await page.keyUp(holdKey);
    }

    // Allow final tile's 140ms glide to complete smoothly before closing session.
    await waitBlitOrRecord('postContinuousHold');
    const rawHold = await endWalkSession(page);
    const domAfterHold = await readDomSnapshot(page);

    let tilesWalked = 0;
    if (domAfterHold.playerX !== null && domAfterHold.playerY !== null) {
      tilesWalked =
        Math.abs(domAfterHold.playerX - startPos.x) + Math.abs(domAfterHold.playerY - startPos.y);
    }
    for (let i = 0; i < tilesWalked; i += 1) {
      const prevPos = shadow.dungeon.playerPos;
      const next = stepShadow(shadow, { type: 'move', dir: plan.holdDir });
      const movedDist =
        Math.abs(next.dungeon.playerPos.x - prevPos.x) +
        Math.abs(next.dungeon.playerPos.y - prevPos.y);
      if (
        next.phase !== 'explore' ||
        next.pendingShrineOffer != null ||
        next.pendingBattleReward != null ||
        next.pendingSanctuaryId != null ||
        next.pendingVaultId != null ||
        next.pendingAltarId != null ||
        next.pendingEliteTrialId != null ||
        movedDist !== 1
      ) {
        break;
      }
      shadow = next;
    }
    const afterHoldSync = await waitForDomSync(page, shadow, {
      checkCoords: true,
      context: `walkBurst/${preset}/continuousHold`,
    });
    desyncErrors.push(...afterHoldSync.errors);

    const continuousHoldMetrics: WalkSampleMetrics | null =
      rawHold !== null
        ? {
            ...rawHold,
            tilesWalked,
            syncVerified: afterHoldSync.errors.length === 0,
          }
        : null;

    const telemetry = await collectProbeTelemetry(page);
    const {
      holdOk,
      singleOk,
      errors: walkMetricErrors,
    } = evaluateWalkBurstMetrics({
      preset,
      tilesWalked,
      minRequiredHoldTiles,
      continuousHold: continuousHoldMetrics,
      singleStep: singleStepMetrics,
    });
    desyncErrors.push(...walkMetricErrors);
    const perfErrors = validateWalkBurstPerf(
      {
        seed,
        motion: preset,
        framePacing: telemetry.framePacing,
        longTasks: telemetry.longTasks,
      },
      { requireCanonical60Hz },
    );
    desyncErrors.push(...perfErrors);

    return {
      seed,
      motion: preset,
      screenshotsEnabled: false,
      corridorDir: plan.holdDir,
      corridorMaxTiles: plan.holdMaxTiles,
      singleStep: singleStepMetrics,
      continuousHold: continuousHoldMetrics,
      framePacing: telemetry.framePacing,
      longTasks: telemetry.longTasks,
      errors: telemetry.errors,
      warnings: telemetry.warnings,
      desyncErrors,
      passed: telemetry.errors.length === 0 && desyncErrors.length === 0 && holdOk && singleOk,
    };
  } finally {
    await page.close();
  }
}

export interface QuickRestartSeedSyncResult {
  readonly checked: boolean;
  readonly passed: boolean;
  readonly expectedNextSeed: number | null;
  readonly observedUrl: string | null;
  readonly sameDocumentNoReload: boolean;
  readonly errors: readonly string[];
}

/**
 * Verifies Core `[R148-Play-2]` (`src/scenes/exploreSceneHelpers.ts:syncBrowserSeedQueryParam`):
 * after a seeded run finishes on settlement (strictly AFTER perf telemetry is frozen), pressing
 * `[R]` MUST advance `?seed=S -> ?seed=S+1` via `history.replaceState` without reloading the
 * document, so a subsequent F5 stays on the new seed. Clean query-free URLs are strict no-ops.
 */
export async function verifySeededQuickRestartUrlSync(
  page: CdpPage,
  bootUrl: string,
  prevSeed: number,
  options?: {
    readonly timeoutMs?: number;
    readonly pollIntervalMs?: number;
    readonly label?: string;
  },
): Promise<QuickRestartSeedSyncResult> {
  const prefix = options?.label ? `[${options.label}/quick-restart-seed-sync] ` : '[quick-restart-seed-sync] ';
  if (!Number.isFinite(prevSeed)) {
    return {
      checked: false,
      passed: true,
      expectedNextSeed: null,
      observedUrl: null,
      sameDocumentNoReload: true,
      errors: [],
    };
  }
  const normalizedPrevSeed = (prevSeed | 0) >>> 0;
  const expectedNextSeed = ((normalizedPrevSeed + 1) >>> 0) || 1;
  const expectedUrl = buildSeedSyncedUrl(bootUrl, expectedNextSeed);
  if (expectedUrl === null) {
    return {
      checked: false,
      passed: true,
      expectedNextSeed: null,
      observedUrl: null,
      sameDocumentNoReload: true,
      errors: [],
    };
  }

  const token = `nc_r55_seed_sync_${normalizedPrevSeed}_${expectedNextSeed}`;
  try {
    await page.evaluate(`(() => { window.__ncR55SeedSyncSentinel = ${JSON.stringify(token)}; return true; })()`);
    await page.pressKey('KeyR');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      checked: true,
      passed: false,
      expectedNextSeed,
      observedUrl: null,
      sameDocumentNoReload: false,
      errors: [`${prefix}failed to arm sentinel or dispatch [R] quick restart: ${msg}`],
    };
  }

  const timeoutMs = options?.timeoutMs ?? 2000;
  const pollIntervalMs = options?.pollIntervalMs ?? 25;
  const deadline = Date.now() + Math.max(0, timeoutMs);
  let observedAnySnapshot = false;
  let observedHref = '';
  let observedSearch = '';
  let sentinelValue: unknown = null;
  let remountedCleanly = false;
  let lastPollError: string | null = null;

  for (;;) {
    try {
      const snap = await page.evaluate<{
        readonly href: string;
        readonly search: string;
        readonly sentinel: unknown;
      }>(
        `(() => ({
          href: String(window.location.href || ''),
          search: String(window.location.search || ''),
          sentinel: window.__ncR55SeedSyncSentinel ?? null,
        }))()`,
      );
      observedAnySnapshot = true;
      lastPollError = null;
      observedHref = typeof snap?.href === 'string' ? snap.href : '';
      observedSearch = typeof snap?.search === 'string' ? snap.search : '';
      sentinelValue = snap?.sentinel ?? null;
      if (sentinelValue !== token) {
        break;
      }
      const dom = await readDomSnapshot(page);
      remountedCleanly = Boolean(dom.ready && !dom.settlementOpen && dom.floor === 1);
      if (observedHref === expectedUrl && remountedCleanly) {
        break;
      }
    } catch (err) {
      // A real Chromium navigation/reload destroys the active CDP execution context mid-poll;
      // retry until deadline so we either observe the reloaded document (sentinel === null)
      // or fail closed with the CDP error instead of throwing uncaught out of the runner.
      lastPollError = err instanceof Error ? err.message : String(err);
    }
    if (Date.now() >= deadline) {
      break;
    }
    await sleep(pollIntervalMs);
  }

  if (!observedAnySnapshot && lastPollError !== null) {
    return {
      checked: true,
      passed: false,
      expectedNextSeed,
      observedUrl: null,
      sameDocumentNoReload: false,
      errors: [
        `${prefix}CDP evaluation failed after [R] restart (possible page reload / navigation): ${lastPollError}`,
      ],
    };
  }

  const errors: string[] = [];
  const sameDocumentNoReload = sentinelValue === token;
  if (!sameDocumentNoReload) {
    errors.push(
      `${prefix}pressing [R] reloaded page instead of history.replaceState (sentinel=${String(sentinelValue)})`,
    );
  }
  if (observedHref !== expectedUrl) {
    errors.push(
      `${prefix}expected URL "${expectedUrl}" after [R] restart from seed=${normalizedPrevSeed}, got "${observedHref}"`,
    );
  }
  const parsedBoot = parseBootQuery(observedSearch);
  if (parsedBoot.explicitSeed !== expectedNextSeed) {
    errors.push(
      `${prefix}parseBootQuery("${observedSearch}").explicitSeed=${String(parsedBoot.explicitSeed)} !== expected ${expectedNextSeed}`,
    );
  }
  if (sameDocumentNoReload && !remountedCleanly) {
    errors.push(
      `${prefix}Floor 1 run did not mount cleanly after [R] restart (settlement still open or not ready)`,
    );
  }
  if (lastPollError !== null) {
    errors.push(`${prefix}CDP evaluation interrupted before [R] restart settled: ${lastPollError}`);
  }
  return {
    checked: true,
    passed: errors.length === 0,
    expectedNextSeed,
    observedUrl: observedHref,
    sameDocumentNoReload,
    errors,
  };
}

/**
 * Runs a full deterministic playthrough on a fresh browser page with real keyboard inputs,
 * lockstep shadow RunState verification, and passive telemetry capture.
 */
async function runPlaythrough(options: {
  readonly browser: CdpBrowserClient;
  readonly baseUrl: string;
  readonly seed: number;
  readonly floors: number;
  readonly preset: MotionPreset;
  readonly runLabel: string;
  readonly stopAfterFloor: number | null;
  readonly targetFloor: number | null;
  readonly maxSteps: number;
  readonly screenshotsDir: string | null;
  readonly browserModes?: BrowserRunModeFlags;
}): Promise<PlaythroughSummary> {
  const requestedModes = options.browserModes ?? DEFAULT_BROWSER_RUN_MODE_FLAGS;
  const { page, motionVerification, bootUrl } = await openFreshGamePage(
    options.browser,
    options.baseUrl,
    options.seed,
    options.floors,
    options.preset,
    requestedModes,
  );
  try {
    const resolvedModes = resolveBrowserRunModeFlags(bootUrl);
    const initialShadow = createShadowRun(options.seed, options.floors, {
      browserModes: resolvedModes,
    });
    const summary = await playRunOnPage({
      page,
      initialShadow,
      seed: options.seed,
      floors: options.floors,
      preset: options.preset,
      runLabel: options.runLabel,
      motionVerification,
      stopAfterFloor: options.stopAfterFloor,
      targetFloor: options.targetFloor,
      maxSteps: options.maxSteps,
      screenshotsDir: options.screenshotsDir,
    });
    if (
      summary.errors.length === 0 &&
      summary.desyncErrors.length === 0 &&
      (summary.outcome === 'victory' || summary.outcome === 'gameover')
    ) {
      const seedSync = await verifySeededQuickRestartUrlSync(page, bootUrl, options.seed, {
        label: options.runLabel,
      });
      if (!seedSync.passed) {
        return {
          ...summary,
          desyncErrors: [...summary.desyncErrors, ...seedSync.errors],
        };
      }
    }
    return summary;
  } finally {
    await page.close();
  }
}

function compareDeterminism(
  baseline: PlaythroughSummary,
  candidate: PlaythroughSummary,
): readonly string[] {
  const diffs: string[] = [];
  const check = <T>(name: string, a: T, b: T): void => {
    if (a !== b) {
      diffs.push(`${name}: ${String(a)} !== ${String(b)}`);
    }
  };
  check('finalStateHash', baseline.finalStateHash, candidate.finalStateHash);
  check('browserDomDigest', baseline.browserDomDigest, candidate.browserDomDigest);
  check('outcome', baseline.outcome, candidate.outcome);
  check('floorReached', baseline.floorReached, candidate.floorReached);
  check('battlesWon', baseline.battlesWon, candidate.battlesWon);
  check('stepsTaken', baseline.stepsTaken, candidate.stepsTaken);
  check('pactsAttempted', baseline.pactsAttempted, candidate.pactsAttempted);
  check('pactsSucceeded', baseline.pactsSucceeded, candidate.pactsSucceeded);
  check('relicsCollected', baseline.relicsCollected, candidate.relicsCollected);
  return diffs;
}

export function validateCampaignCrossMotionBattleEntries(
  campaigns: ReadonlyArray<{
    readonly environment?: { readonly rendererMode?: 'hardware-gpu' | 'software-60hz' };
    readonly run1: BattleEntryValidationTarget | null;
    readonly run2: BattleEntryValidationTarget | null;
  }>,
  motionOption: MotionCliOption,
  options?: PerfValidationOptions,
): readonly string[] {
  if (motionOption !== 'both') {
    return [];
  }
  const errors: string[] = [];
  const run1Group: BattleEntryValidationTarget[] = [];
  const run2Group: BattleEntryValidationTarget[] = [];
  const snapshotCampaignRun = (
    rawRun: unknown,
    envRenderer: 'hardware-gpu' | 'software-60hz' | undefined,
    runTag: 'run1' | 'run2',
    idx: number,
  ): BattleEntryValidationTarget | null => {
    if (rawRun === null || rawRun === undefined) return null;
    try {
      if (typeof rawRun !== 'object' || Array.isArray(rawRun)) {
        errors.push(`motion=both (${runTag}): invalid campaign[${idx}] ${runTag} (expected object)`);
        return null;
      }
      const keys = Object.keys(rawRun);
      if (keys.length > 256) {
        errors.push(`motion=both (${runTag}): campaign[${idx}] ${runTag} key count ${keys.length} exceeds max 256`);
        return null;
      }
      const r = rawRun as BattleEntryValidationTarget;
      const rawSeed = r.seed;
      const rawFloors = r.floors;
      const rawShots = r.screenshotsEnabled;
      const rawRenderer = r.rendererMode;
      const rawRunLabel = r.runLabel;
      const rawMotion = r.motion;
      const rawFramePacing = r.framePacing;
      const rawBattleEntries = r.battleEntries;
      const resolvedRenderer = rawRenderer !== undefined ? rawRenderer : envRenderer;
      return {
        ...(rawSeed !== undefined ? { seed: rawSeed } : {}),
        ...(rawFloors !== undefined ? { floors: rawFloors } : {}),
        ...(rawShots !== undefined ? { screenshotsEnabled: rawShots } : {}),
        ...(resolvedRenderer !== undefined ? { rendererMode: resolvedRenderer } : {}),
        runLabel: rawRunLabel,
        motion: rawMotion,
        ...(rawFramePacing !== undefined ? { framePacing: rawFramePacing } : {}),
        battleEntries: rawBattleEntries,
      };
    } catch {
      errors.push(`motion=both (${runTag}): unreadable campaign[${idx}] ${runTag} object`);
      return null;
    }
  };
  try {
    if (!Array.isArray(campaigns)) {
      return ['motion=both: invalid campaigns input (expected array)'];
    }
    const campLen: unknown = campaigns.length;
    if (typeof campLen !== 'number' || !Number.isInteger(campLen) || campLen < 0) {
      return ['motion=both: invalid campaigns length'];
    }
    if (campLen > 256) {
      return [`motion=both: campaigns length ${campLen} exceeds max 256`];
    }
    for (let i = 0; i < campLen; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(campaigns, i)) {
        errors.push(`motion=both: sparse campaigns hole at index ${i}`);
        break;
      }
      const c: unknown = campaigns[i];
      if (typeof c !== 'object' || c === null || Array.isArray(c)) {
        errors.push(`motion=both: invalid campaigns[${i}] (expected object)`);
        continue;
      }
      const rec = c as {
        readonly environment?: { readonly rendererMode?: 'hardware-gpu' | 'software-60hz' };
        readonly run1: BattleEntryValidationTarget | null;
        readonly run2: BattleEntryValidationTarget | null;
      };
      const envRenderer = rec.environment?.rendererMode;
      const r1 = snapshotCampaignRun(rec.run1, envRenderer, 'run1', i);
      if (r1 !== null) run1Group.push(r1);
      const r2 = snapshotCampaignRun(rec.run2, envRenderer, 'run2', i);
      if (r2 !== null) run2Group.push(r2);
    }
  } catch {
    return ['motion=both: unreadable campaigns input'];
  }

  const rewriteCampaignError = (err: string, runTag: 'run1' | 'run2'): string | null => {
    const match = /^motion=both(?:\s*\(([^)]*)\))?:(.*)$/.exec(err);
    if (match === null) {
      return null;
    }
    const subtag = match[1]?.trim();
    const detail = match[2] ?? '';
    return subtag && subtag.length > 0
      ? `motion=both (${runTag}, ${subtag}):${detail}`
      : `motion=both (${runTag}):${detail}`;
  };

  if (run1Group.length === 0) {
    errors.push('motion=both (run1): no runs provided — cannot perform cross-motion comparison');
  } else {
    for (const err of validateBattleEntries(run1Group, 'both', options)) {
      const rewritten = rewriteCampaignError(err, 'run1');
      if (rewritten !== null) {
        errors.push(rewritten);
      }
    }
  }
  if (run2Group.length > 0) {
    for (const err of validateBattleEntries(run2Group, 'both', options)) {
      const rewritten = rewriteCampaignError(err, 'run2');
      if (rewritten !== null) {
        errors.push(rewritten);
      }
    }
  }
  return errors;
}

export function evaluatePlaythroughOutcomeFailures(
  run: Pick<
    PlaythroughSummary,
    | 'runLabel'
    | 'errors'
    | 'desyncErrors'
    | 'battleChasePillLeaks'
    | 'motionVerification'
    | 'outcome'
    | 'framePacing'
    | 'longTasks'
    | 'resumeTimeoutCount'
    | 'segmentHzDriftWarning'
    | 'reloadSegments'
    | 'uiLayoutWarnings'
  >,
  options: {
    readonly maxSteps: number;
    readonly requireCanonical60Hz: boolean;
  },
): readonly string[] {
  const failures: string[] = [];
  if (run.errors.length > 0) {
    failures.push(`${run.runLabel}: ${run.errors.length} browser error(s)`);
  }
  if (run.desyncErrors.length > 0) {
    failures.push(`${run.runLabel}: ${run.desyncErrors.length} DOM desync error(s)`);
  }
  if (run.battleChasePillLeaks > 0) {
    failures.push(`${run.runLabel}: ${run.battleChasePillLeaks} battle chase-pill leak(s)`);
  }
  failures.push(...collectHardUiLayoutFailures(run.runLabel, run.uiLayoutWarnings));
  if (!run.motionVerification.passed) {
    failures.push(`${run.runLabel}: motion verification failed`);
  }
  failures.push(
    ...validateRunPerfBudget(run, run.reloadSegments, {
      requireCanonical60Hz: options.requireCanonical60Hz,
    }),
  );
  if (run.outcome === 'max_steps') {
    failures.push(
      `${run.runLabel}: hit max_steps (${options.maxSteps}) without reaching victory, gameover, or target floor`,
    );
  }
  return failures;
}

export function hasConstituentLowHz(
  run: Pick<PlaythroughSummary, 'framePacing' | 'reloadSegments' | 'battleEntries'>,
): boolean {
  try {
    if (typeof run !== 'object' || run === null || Array.isArray(run)) {
      return false;
    }
    if (isLowHzFramePacing(run.framePacing)) {
      return true;
    }
    const reloadSegments = run.reloadSegments;
    if (reloadSegments !== undefined && typeof reloadSegments === 'object' && reloadSegments !== null && !Array.isArray(reloadSegments)) {
      if (
        isLowHzFramePacing(reloadSegments.preReload) ||
        isLowHzFramePacing(reloadSegments.postReload)
      ) {
        return true;
      }
    }
    const battleEntries: unknown = run.battleEntries;
    if (!Array.isArray(battleEntries)) {
      return false;
    }
    const len: unknown = battleEntries.length;
    if (typeof len !== 'number' || !Number.isInteger(len) || len < 0 || len > 1024) {
      return false;
    }
    for (let i = 0; i < len; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(battleEntries, i)) {
        break;
      }
      const rawEntry: unknown = battleEntries[i];
      if (typeof rawEntry !== 'object' || rawEntry === null || Array.isArray(rawEntry)) {
        continue;
      }
      const entry = rawEntry as BattleEntryMetric;
      const segMedianMs = entry.segmentMedianMs;
      const segEffectiveHz = entry.segmentEffectiveHz;
      const frameCount = entry.frameCount;
      const medianMs = entry.medianMs;
      const effectiveHz = entry.effectiveHz;
      const segHz = resolveEffectiveMeasuredHz({
        medianMs: segMedianMs,
        effectiveHz: segEffectiveHz,
      });
      const ownHz =
        typeof frameCount === 'number' &&
        Number.isInteger(frameCount) &&
        frameCount >= MIN_BATTLE_ENTRY_FRAMES_FOR_OWN_HZ &&
        typeof medianMs === 'number' &&
        effectiveHzFromMedianMs(medianMs) > 0
          ? resolveEffectiveMeasuredHz({ medianMs, effectiveHz })
          : 0;
      if ((segHz > 0 && segHz < CANONICAL_MIN_60HZ) || (ownHz > 0 && ownHz < CANONICAL_MIN_60HZ)) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

export function formatFramePacingLine(
  fp: FramePacingSummary,
  constituentLowHz = false,
  screenshotsEnabled = false,
): string {
  const lowHzSuffix =
    constituentLowHz || isLowHzFramePacing(fp)
      ? ` ${LOW_HZ_NON_COMPARABLE_TAG}`
      : '';
  const shotsSuffix = screenshotsEnabled ? ` ${SHOTS_ON_NON_COMPARABLE_TAG}` : '';
  return `  rAF: frames=${fp.totalFrames} medianMs=${fp.medianMs}ms effectiveHz=${fp.effectiveHz}Hz max=${fp.maxFrameMs}ms p95=${fp.p95Ms}ms p99=${fp.p99Ms}ms >20ms=${fp.over20ms} >33.3ms=${fp.over33ms} >50ms=${fp.over50ms}${lowHzSuffix}${shotsSuffix} | relJank: dropped(>1.5xMedian)=${fp.droppedFramesVsMedian} maxExcessOverMedian=${fp.maxExcessOverMedianMs}ms (bootMax=${fp.bootMaxFrameMs}ms)`;
}

function formatPerfAttributionItem(durationMs: number, attr: PerfSpikeAttribution): string {
  const segPart =
    attr.segmentIndex !== undefined && Number.isFinite(attr.segmentIndex)
      ? `S${attr.segmentIndex}/`
      : '';
  const floorPart = attr.floor !== null ? `F${attr.floor}` : 'F?';
  const stepPart = attr.step !== null ? ` step=${attr.step}` : '';
  const screenPart =
    attr.screen === 'battle' && attr.battleTurn !== null && attr.battleTurn !== undefined
      ? ` screen=battle(T${attr.battleTurn})`
      : ` screen=${attr.screen}`;
  const keyOffsetPart =
    attr.msSinceLastKey !== null && Number.isFinite(attr.msSinceLastKey)
      ? attr.msSinceLastKey < 0
        ? `@+${Math.abs(attr.msSinceLastKey)}ms`
        : `+${attr.msSinceLastKey}ms`
      : '';
  const keyPart = attr.lastKey !== null ? ` key=${attr.lastKey}${keyOffsetPart}` : '';
  const whisperPart =
    attr.whisper !== null && attr.whisper.length > 0
      ? ` whisper=${JSON.stringify(attr.whisper)}`
      : '';
  return `${durationMs}ms @ ${segPart}${floorPart}${stepPart}${screenPart}${keyPart}${whisperPart}`;
}

export function formatPerfAttributionLines(
  fp: Pick<FramePacingSummary, 'slowFramesOver50ms'>,
  lt: Pick<LongTaskSummary, 'gameplayEvents'>,
): readonly string[] {
  const lines: string[] = [];
  if (Array.isArray(lt.gameplayEvents) && lt.gameplayEvents.length > 0) {
    const items = lt.gameplayEvents
      .map((ev) => formatPerfAttributionItem(ev.durationMs, ev))
      .join('; ');
    lines.push(`  longTaskAttribution: [${items}]`);
  }
  if (Array.isArray(fp.slowFramesOver50ms) && fp.slowFramesOver50ms.length > 0) {
    const items = fp.slowFramesOver50ms
      .map((ev) => formatPerfAttributionItem(ev.deltaMs, ev))
      .join('; ');
    lines.push(`  slowFrameAttribution: [${items}]`);
  }
  return lines;
}

export function formatBattleEntryLine(
  r: Pick<
    PlaythroughSummary,
    | 'battleEntries'
    | 'battleEntryMaxFrameMs'
    | 'battleEntryColdMaxFrameMs'
    | 'battleEntrySteadyMaxFrameMs'
    | 'battleEntryFramesOver33ms'
    | 'battleEntryFramesOver50ms'
    | 'framePacing'
    | 'reloadSegments'
  > & { readonly screenshotsEnabled?: boolean },
): string {
  const entryDurations = r.battleEntries
    .map((e) => `${e.entranceDurationMs}ms(max=${e.maxFrameMs}ms)`)
    .join(', ');
  const hasSteady = r.battleEntries.some((e) => (e.segmentBattleIndex ?? e.battleIndex) > 1);
  const coldLabel = r.battleEntries.length > 0 ? `${r.battleEntryColdMaxFrameMs}ms` : 'N/A';
  const steadyLabel = hasSteady ? `${r.battleEntrySteadyMaxFrameMs}ms` : 'N/A';
  const lowHzSuffix = hasConstituentLowHz(r) ? ` ${LOW_HZ_NON_COMPARABLE_TAG}` : '';
  const shotsSuffix = r.screenshotsEnabled === true ? ` ${SHOTS_ON_NON_COMPARABLE_TAG}` : '';
  return `  battleEntry: count=${r.battleEntries.length} maxFrameMs=${r.battleEntryMaxFrameMs}ms (coldB1=${coldLabel} steady=${steadyLabel}) >33.3ms=${r.battleEntryFramesOver33ms} >50ms=${r.battleEntryFramesOver50ms}${lowHzSuffix}${shotsSuffix}${entryDurations ? ` | perBattle=[${entryDurations}]` : ''}`;
}

export function formatReloadSegmentsLine(
  segs: NonNullable<PlaythroughSummary['reloadSegments']>,
  drift?: {
    readonly segmentHzDriftPct?: number;
    readonly segmentHzDriftWarning?: string;
    readonly screenshotsEnabled?: boolean;
  },
): string {
  const pre = segs.preReload;
  const post = segs.postReload;
  const preLowHz = isLowHzFramePacing(pre);
  const postLowHz = isLowHzFramePacing(post);
  const lowHzSuffix = preLowHz || postLowHz ? ` ${LOW_HZ_NON_COMPARABLE_TAG}` : '';
  const shotsSuffix = drift?.screenshotsEnabled === true ? ` ${SHOTS_ON_NON_COMPARABLE_TAG}` : '';
  const driftPart =
    drift?.segmentHzDriftPct !== undefined ? ` | hzDrift=${drift.segmentHzDriftPct}%` : '';
  const driftWarnPart =
    drift?.segmentHzDriftWarning !== undefined ? ` | WARNING: ${drift.segmentHzDriftWarning}` : '';
  return `  reloadSegments: preReload(frames=${pre.frames}, median=${pre.medianMs}ms/${pre.effectiveHz}Hz, p95=${pre.p95Ms}ms, p99=${pre.p99Ms}ms, >50ms=${pre.over50ms}, dropped=${pre.droppedFramesVsMedian}, max=${pre.maxFrameMs}ms, bootMax=${pre.bootMaxFrameMs}ms, lt=${pre.gameplayLongTasks}/${pre.bootLongTasks}) | postReload(frames=${post.frames}, median=${post.medianMs}ms/${post.effectiveHz}Hz, p95=${post.p95Ms}ms, p99=${post.p99Ms}ms, >50ms=${post.over50ms}, dropped=${post.droppedFramesVsMedian}, max=${post.maxFrameMs}ms, bootMax=${post.bootMaxFrameMs}ms, lt=${post.gameplayLongTasks}/${post.bootLongTasks})${lowHzSuffix}${shotsSuffix}${driftPart}${driftWarnPart}`;
}

export function formatPlaythroughIntegrityLine(
  run: Pick<
    PlaythroughSummary,
    | 'errors'
    | 'warnings'
    | 'desyncErrors'
    | 'battleChasePillLeaks'
    | 'battleCheckpointsChecked'
    | 'screenshotsEnabled'
    | 'screenshots'
  > &
    Partial<Pick<PlaythroughSummary, 'uiLayoutCheckpointsSampled'>>,
): string {
  const layoutCheckpointsPart =
    run.uiLayoutCheckpointsSampled !== undefined
      ? ` layoutCheckpoints=${run.uiLayoutCheckpointsSampled.length}${
          run.uiLayoutCheckpointsSampled.length === 1 &&
          run.uiLayoutCheckpointsSampled[0] === 'final-dom'
            ? '(final-dom only)'
            : ''
        }`
      : '';
  return `  integrity: browserErrors=${run.errors.length} desyncErrors=${run.desyncErrors.length} chasePillLeaks=${run.battleChasePillLeaks}/${run.battleCheckpointsChecked} screenshotsEnabled=${String(run.screenshotsEnabled)}${layoutCheckpointsPart}${run.warnings.length > 0 ? ` favicon404Warnings=${run.warnings.length}` : ''}${run.screenshots.length > 0 ? ` screenshots=${run.screenshots.length}` : ''}`;
}

export function formatWalkBurstHeaderLine(
  burst: Pick<
    WalkBurstReport,
    | 'seed'
    | 'motion'
    | 'passed'
    | 'corridorDir'
    | 'corridorMaxTiles'
    | 'framePacing'
    | 'longTasks'
    | 'errors'
    | 'desyncErrors'
  >,
): string {
  const lowHzTag = isLowHzFramePacing(burst.framePacing)
    ? ` ${LOW_HZ_NON_COMPARABLE_TAG}`
    : '';
  const ltPart =
    burst.longTasks !== undefined
      ? ` | lt=${burst.longTasks.gameplayCount}${burst.longTasks.supported !== true ? ' (UNSUPPORTED)' : ''}`
      : '';
  return `[seed=${burst.seed} | motion=${burst.motion}] ${burst.passed ? 'PASS' : 'FAIL'} | dir=${String(burst.corridorDir)} (maxSafe=${burst.corridorMaxTiles}) | rAF=${burst.framePacing.effectiveHz}Hz (median=${burst.framePacing.medianMs}ms, max=${burst.framePacing.maxFrameMs}ms)${lowHzTag}${ltPart} | errors=${burst.errors.length} | desync=${burst.desyncErrors.length}`;
}

type HzSampleRunTarget = Pick<PlaythroughSummary, 'runLabel' | 'framePacing' | 'reloadSegments'> &
  Partial<Pick<PlaythroughSummary, 'battleEntries'>>;

export function collectCampaignHzSamples(
  campaigns: ReadonlyArray<{
    readonly run1: HzSampleRunTarget | null;
    readonly run2: HzSampleRunTarget | null;
  }>,
): readonly MeasuredHzSample[] {
  const runs: HzSampleRunTarget[] = [];
  try {
    if (!Array.isArray(campaigns)) {
      return [];
    }
    const len: unknown = campaigns.length;
    if (typeof len !== 'number' || !Number.isInteger(len) || len < 0 || len > 256) {
      return [];
    }
    for (let i = 0; i < len; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(campaigns, i)) {
        break;
      }
      const camp: unknown = campaigns[i];
      if (typeof camp !== 'object' || camp === null || Array.isArray(camp)) {
        continue;
      }
      const rec = camp as { readonly run1?: HzSampleRunTarget | null; readonly run2?: HzSampleRunTarget | null };
      const r1 = rec.run1;
      const r2 = rec.run2;
      if (r1 !== null && r1 !== undefined) runs.push(r1);
      if (r2 !== null && r2 !== undefined) runs.push(r2);
    }
  } catch {
    return [];
  }
  return collectSuiteHzSamples(runs, []);
}

export function collectSuiteHzSamples(
  runs: ReadonlyArray<HzSampleRunTarget>,
  walkBursts: ReadonlyArray<Pick<WalkBurstReport, 'seed' | 'motion' | 'framePacing'>>,
): readonly MeasuredHzSample[] {
  const safeLabel = (v: unknown): string => {
    try {
      return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
        ? String(v)
        : '<invalid>';
    } catch {
      return '<unreadable>';
    }
  };
  const samples: MeasuredHzSample[] = [];
  try {
    if (Array.isArray(walkBursts)) {
      const wbLen: unknown = walkBursts.length;
      if (typeof wbLen === 'number' && Number.isInteger(wbLen) && wbLen >= 0 && wbLen <= 256) {
        for (let i = 0; i < wbLen; i += 1) {
          if (!Object.prototype.hasOwnProperty.call(walkBursts, i)) {
            break;
          }
          const wb: unknown = walkBursts[i];
          if (typeof wb !== 'object' || wb === null || Array.isArray(wb)) {
            continue;
          }
          const rec = wb as Pick<WalkBurstReport, 'seed' | 'motion' | 'framePacing'>;
          samples.push({
            label: `walkBurst(seed=${safeLabel(rec.seed)},${safeLabel(rec.motion)})`,
            effectiveHz: resolveEffectiveMeasuredHz(rec.framePacing),
          });
        }
      }
    }
  } catch {
    // Keep partial valid samples rather than crashing on poisoned walkBursts.
  }
  try {
    if (!Array.isArray(runs)) {
      return samples;
    }
    const runsLen: unknown = runs.length;
    if (typeof runsLen !== 'number' || !Number.isInteger(runsLen) || runsLen < 0 || runsLen > 256) {
      return samples;
    }
    for (let ri = 0; ri < runsLen; ri += 1) {
      if (!Object.prototype.hasOwnProperty.call(runs, ri)) {
        break;
      }
      const rawRun: unknown = runs[ri];
      if (typeof rawRun !== 'object' || rawRun === null || Array.isArray(rawRun)) {
        continue;
      }
      try {
        const r = rawRun as HzSampleRunTarget;
        const rLabel = safeLabel(r.runLabel);
        const reloadSegments = r.reloadSegments;
        if (
          reloadSegments !== undefined &&
          typeof reloadSegments === 'object' &&
          reloadSegments !== null &&
          !Array.isArray(reloadSegments)
        ) {
          samples.push(
            {
              label: `${rLabel}/preReload`,
              effectiveHz: resolveEffectiveMeasuredHz(reloadSegments.preReload),
            },
            {
              label: `${rLabel}/postReload`,
              effectiveHz: resolveEffectiveMeasuredHz(reloadSegments.postReload),
            },
          );
        } else {
          samples.push({
            label: rLabel,
            effectiveHz: resolveEffectiveMeasuredHz(r.framePacing),
          });
        }
        const battleEntries: unknown = r.battleEntries;
        if (Array.isArray(battleEntries)) {
          const beLen: unknown = battleEntries.length;
          if (typeof beLen === 'number' && Number.isInteger(beLen) && beLen >= 0 && beLen <= 1024) {
            for (let bi = 0; bi < beLen; bi += 1) {
              if (!Object.prototype.hasOwnProperty.call(battleEntries, bi)) {
                break;
              }
              const rawEntry: unknown = battleEntries[bi];
              if (typeof rawEntry !== 'object' || rawEntry === null || Array.isArray(rawEntry)) {
                continue;
              }
              const entry = rawEntry as BattleEntryMetric;
              const battleIndexLabel = safeLabel(entry.battleIndex);
              const frameCount = entry.frameCount;
              const medianMs = entry.medianMs;
              const effectiveHz = entry.effectiveHz;
              const segMedianMs = entry.segmentMedianMs;
              const segEffectiveHz = entry.segmentEffectiveHz;
              if (
                typeof frameCount === 'number' &&
                Number.isInteger(frameCount) &&
                frameCount >= MIN_BATTLE_ENTRY_FRAMES_FOR_OWN_HZ
              ) {
                const ownHz =
                  typeof medianMs === 'number' && effectiveHzFromMedianMs(medianMs) > 0
                    ? resolveEffectiveMeasuredHz({ medianMs, effectiveHz })
                    : 0;
                samples.push({
                  label: `${rLabel}/battle#${battleIndexLabel}`,
                  effectiveHz: ownHz,
                });
              }
              if (segMedianMs !== undefined || segEffectiveHz !== undefined) {
                const segHz = resolveEffectiveMeasuredHz({
                  medianMs: segMedianMs,
                  effectiveHz: segEffectiveHz,
                });
                samples.push({
                  label: `${rLabel}/battle#${battleIndexLabel}/seg`,
                  effectiveHz: segHz,
                });
              }
            }
          }
        }
      } catch {
        continue;
      }
    }
  } catch {
    return samples;
  }
  return samples;
}

function tokenizeShellArgs(rawArgs: string): {
  readonly tokens: readonly string[];
  readonly effectiveRaw: string;
  readonly error?: string;
} {
  const tokens: string[] = [];
  let current = '';
  let hasToken = false;
  let inQuote: '"' | "'" | null = null;
  let commentStartIdx = rawArgs.length;
  for (let i = 0; i < rawArgs.length; i += 1) {
    const ch = rawArgs[i]!;
    if (inQuote !== null) {
      if (ch === inQuote) {
        inQuote = null;
      } else if (inQuote === '"' && ch === '\\' && i + 1 < rawArgs.length) {
        const next = rawArgs[i + 1]!;
        if (next === '"' || next === '\\') {
          current += next;
          i += 1;
        } else {
          current += ch;
        }
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '#' && !hasToken) {
      commentStartIdx = i;
      break;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
      hasToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }
  const effectiveRaw = rawArgs.slice(0, commentStartIdx).trim();
  if (inQuote !== null) {
    return { tokens, effectiveRaw, error: `unterminated ${inQuote} quote` };
  }
  if (hasToken) {
    tokens.push(current);
  }
  return { tokens, effectiveRaw };
}

export interface AuditPlaytestDocOptions {
  readonly repoRoot?: string;
}

export function auditPlaytestDocSyntax(
  docText: string,
  diskPngNames: readonly string[],
  options?: AuditPlaytestDocOptions,
): readonly string[] {
  const errors: string[] = [];
  const normalizedDoc = docText.replace(/\\[ \t]*\r?\n[ \t]*/g, ' ');
  const windowsDrivePathRe = /[A-Za-z]:[\\/]/;
  const posixWorkstationPathRe = /(?:^|[\s=`"'])\/(?:tmp|Users|home|var|etc|mnt)(?:\/|$|[\s`"'])/;

  const cmdMatches = Array.from(normalizedDoc.matchAll(/tools\/playtest\/run\.ts([^\n`]*)/g));
  for (const match of cmdMatches) {
    const rawArgs = (match[1] ?? '').trim();
    const cmdText = match[0].trim();
    const tokenized = tokenizeShellArgs(rawArgs);
    const rawHasWindowsDrive = windowsDrivePathRe.test(tokenized.effectiveRaw);
    const rawHasPosixAbs = posixWorkstationPathRe.test(tokenized.effectiveRaw);
    if (rawHasWindowsDrive) {
      errors.push(`non-portable Windows drive path in CLI command: ${cmdText}`);
    }
    if (rawHasPosixAbs) {
      errors.push(`non-portable POSIX workstation path in CLI command: ${cmdText}`);
    }
    if (tokenized.error !== undefined) {
      errors.push(`CLI command syntax error (${tokenized.error}): ${cmdText}`);
      continue;
    }
    for (const token of tokenized.tokens) {
      if (!rawHasWindowsDrive && windowsDrivePathRe.test(token)) {
        errors.push(`non-portable Windows drive path in CLI arg "${token}": ${cmdText}`);
      }
      if (!rawHasPosixAbs && posixWorkstationPathRe.test(token)) {
        errors.push(`non-portable POSIX workstation path in CLI arg "${token}": ${cmdText}`);
      }
    }
    try {
      parseCliArgs(tokenized.tokens);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`CLI command failed parseCliArgs (${msg}): ${cmdText}`);
    }
  }

  const docPngExact = new Set<string>();
  const docPngLower = new Map<string, string>();
  for (const m of docText.matchAll(
    /(?:^|[^\w./\\-])((?:(?:[a-z]:)?[\\/]+)?(?:[a-z0-9._-]+[\\/]+)*\.?[a-z0-9_-][a-z0-9._-]*\.png)(?!\w|\.\w)/gi,
  )) {
    const rawRef = m[1]!;
    const normalizedRef = rawRef.replace(/\\/g, '/');
    const lastSlash = normalizedRef.lastIndexOf('/');
    let name = normalizedRef;
    if (lastSlash >= 0) {
      const dirPrefix = normalizedRef.slice(0, lastSlash + 1).replace(/^\.\//, '');
      name = normalizedRef.slice(lastSlash + 1);
      if (dirPrefix !== 'tools/playtest/screens/') {
        errors.push(
          `invalid screenshot directory prefix "${rawRef}" (expected "tools/playtest/screens/")`,
        );
      }
    }
    docPngExact.add(name);
    const lower = name.toLowerCase();
    const existing = docPngLower.get(lower);
    if (existing !== undefined && existing !== name) {
      errors.push(`doc PNG case collision: "${existing}" vs "${name}"`);
    } else {
      docPngLower.set(lower, name);
    }
  }

  const diskPngExact = new Set<string>();
  const diskPngLower = new Map<string, string>();
  for (const rawName of diskPngNames) {
    if (!rawName.toLowerCase().endsWith('.png')) {
      continue;
    }
    diskPngExact.add(rawName);
    const lower = rawName.toLowerCase();
    const existing = diskPngLower.get(lower);
    if (existing !== undefined && existing !== rawName) {
      errors.push(`disk PNG case collision: "${existing}" vs "${rawName}"`);
    } else {
      diskPngLower.set(lower, rawName);
    }
  }

  for (const docName of Array.from(docPngExact).sort()) {
    if (!diskPngExact.has(docName)) {
      const caseMatch = diskPngLower.get(docName.toLowerCase());
      if (caseMatch !== undefined) {
        errors.push(`PNG casing mismatch between doc "${docName}" and disk "${caseMatch}"`);
      } else {
        errors.push(`doc referenced PNG missing on disk: "${docName}"`);
      }
    }
  }
  for (const diskName of Array.from(diskPngExact).sort()) {
    if (!docPngExact.has(diskName)) {
      const caseMatch = docPngLower.get(diskName.toLowerCase());
      if (caseMatch === undefined) {
        errors.push(`orphan PNG on disk not referenced in doc: "${diskName}"`);
      }
    }
  }

  if (options?.repoRoot !== undefined) {
    const resolvedRoot = path.resolve(options.repoRoot);
    const fileLinesCache = new Map<string, readonly string[] | null>();
    const loadRepoLines = (relPath: string): readonly string[] | null => {
      if (fileLinesCache.has(relPath)) {
        return fileLinesCache.get(relPath) ?? null;
      }
      const absPath = path.resolve(resolvedRoot, relPath);
      const relCheck = path.relative(resolvedRoot, absPath);
      if (
        relCheck.startsWith('..') ||
        path.isAbsolute(relCheck) ||
        !fs.existsSync(absPath) ||
        !fs.statSync(absPath).isFile()
      ) {
        fileLinesCache.set(relPath, null);
        return null;
      }
      const lines = fs.readFileSync(absPath, 'utf8').split(/\r?\n/);
      fileLinesCache.set(relPath, lines);
      return lines;
    };

    const extractAdjacentSymbols = (sameLineAfter: string): readonly string[] => {
      // Match an immediately adjacent backticked CSS selector (`.nc-...`) or identifier
      // (`fnName()` / `identifier`) plus any slash-chained siblings (`symA` / `symB`).
      const firstMatch =
        /^`?[ \t]*(?:[（(][ \t]*)?`(\.[a-z][a-z0-9_-]*|[A-Za-z_][A-Za-z0-9_]{2,}(?:\(\))?)`/.exec(
          sameLineAfter,
        );
      if (firstMatch === null) {
        return [];
      }
      const out: string[] = [firstMatch[1]!];
      let rest = sameLineAfter.slice(firstMatch[0].length);
      for (;;) {
        const nextMatch =
          /^[ \t]*\/[ \t]*`(\.[a-z][a-z0-9_-]*|[A-Za-z_][A-Za-z0-9_]{2,}(?:\(\))?)`/.exec(rest);
        if (nextMatch === null) {
          break;
        }
        out.push(nextMatch[1]!);
        rest = rest.slice(nextMatch[0].length);
      }
      return out;
    };

    // (1) Validate every `*.(ts|css):L1[-L2]` source citation: require repo-relative
    // `src/`/`tools/`/`tests/` paths, verify file existence and line bounds, and verify all
    // immediately adjacent backticked symbol/CSS-selector anchors appear inside the cited slice.
    const anyCodeCiteRe =
      /(?<![A-Za-z0-9_./-])([A-Za-z0-9_./-]+\.(?:ts|css)):(\d+)(?:-(\d+))?(?![\d])/g;
    for (const m of docText.matchAll(anyCodeCiteRe)) {
      const relPath = m[1]!;
      const startLine = Number.parseInt(m[2]!, 10);
      const endLine = m[3] !== undefined ? Number.parseInt(m[3], 10) : startLine;
      const citeLabel = m[0];
      if (!/^(?:src|tools|tests)\//.test(relPath)) {
        errors.push(
          `source citation must use repo-relative path (src/..., tools/..., or tests/...): "${citeLabel}"`,
        );
        continue;
      }
      const lines = loadRepoLines(relPath);
      if (lines === null) {
        errors.push(`source citation file missing on disk: "${citeLabel}"`);
        continue;
      }
      if (!Number.isInteger(startLine) || !Number.isInteger(endLine) || startLine < 1 || endLine < startLine) {
        errors.push(`source citation has invalid line range: "${citeLabel}"`);
        continue;
      }
      if (endLine > lines.length) {
        errors.push(
          `source citation out of bounds: "${citeLabel}" (file has ${lines.length} lines)`,
        );
        continue;
      }
      const matchEnd = (m.index ?? 0) + citeLabel.length;
      const afterText = docText.slice(matchEnd, Math.min(docText.length, matchEnd + 160));
      const sameLineAfter = afterText.split(/\r?\n/, 1)[0] ?? '';
      const sliceText = lines.slice(startLine - 1, endLine).join('\n');
      for (const rawSym of extractAdjacentSymbols(sameLineAfter)) {
        const needle = rawSym.endsWith('()') ? rawSym.slice(0, -2) : rawSym;
        if (!sliceText.includes(needle)) {
          errors.push(
            `source citation symbol mismatch: "${citeLabel}" does not contain "${rawSym}"`,
          );
        }
      }
    }

    // (2) Validate every `*.(ts|css):symbol` citation (e.g. `src/sim/battle/combat.ts:isBossTargetEnemy`).
    const anySymbolCiteRe =
      /(?<![A-Za-z0-9_./-])([A-Za-z0-9_./-]+\.(?:ts|css)):(\.[a-z][a-z0-9_-]*|[A-Za-z_][A-Za-z0-9_]{2,}(?:\(\))?)(?![\w./-])/g;
    for (const m of docText.matchAll(anySymbolCiteRe)) {
      const relPath = m[1]!;
      const rawSym = m[2]!;
      const citeLabel = m[0];
      if (!/^(?:src|tools|tests)\//.test(relPath)) {
        errors.push(
          `source citation must use repo-relative path (src/..., tools/..., or tests/...): "${citeLabel}"`,
        );
        continue;
      }
      const lines = loadRepoLines(relPath);
      if (lines === null) {
        errors.push(`source citation file missing on disk: "${citeLabel}"`);
        continue;
      }
      const needle = rawSym.endsWith('()') ? rawSym.slice(0, -2) : rawSym;
      if (!lines.join('\n').includes(needle)) {
        errors.push(
          `source citation symbol mismatch: "${citeLabel}" does not contain "${rawSym}"`,
        );
      }
    }

    // (3) Validate every repo-relative `(src|tools|tests)/<path>.(ts|css)` citation (without `:line`/`:symbol`)
    // so symbol-anchored docs remain verified for file existence and all chained adjacent symbols.
    const fileOnlyCiteRe =
      /(?<![A-Za-z0-9_./-])((?:src|tools|tests)\/[A-Za-z0-9_./-]+\.(?:ts|css))(?![:\w./-])/g;
    for (const m of docText.matchAll(fileOnlyCiteRe)) {
      const relPath = m[1]!;
      const lines = loadRepoLines(relPath);
      if (lines === null) {
        errors.push(`source file citation missing on disk: "${relPath}"`);
        continue;
      }
      const matchEnd = (m.index ?? 0) + relPath.length;
      const afterText = docText.slice(matchEnd, Math.min(docText.length, matchEnd + 160));
      const sameLineAfter = afterText.split(/\r?\n/, 1)[0] ?? '';
      const adjacentSyms = extractAdjacentSymbols(sameLineAfter);
      if (adjacentSyms.length > 0) {
        const fullText = lines.join('\n');
        for (const rawSym of adjacentSyms) {
          const needle = rawSym.endsWith('()') ? rawSym.slice(0, -2) : rawSym;
          if (!fullText.includes(needle)) {
            errors.push(
              `source file symbol mismatch: "${relPath}" does not contain "${rawSym}"`,
            );
          }
        }
      }
    }

    // (4) Flag bare backticked `*.(ts|css)` filenames lacking a repo-relative prefix
    //     (e.g. `` `hud.ts` `` instead of `` `src/ui/hud.ts` `` — R28 StrictAudit #2/#6).
    const bareFileCiteRe = /`([A-Za-z0-9_.-]+\.(?:ts|css))`/g;
    for (const m of docText.matchAll(bareFileCiteRe)) {
      const bareFile = m[1]!;
      errors.push(
        `source citation must use repo-relative path (src/..., tools/..., or tests/...): "${bareFile}"`,
      );
    }

    // (5) [R59-6][R60] Cross-check `内容包` count tuple against live `CODEX_DATASET` lengths:
    //     strictly fail-closed on overclaimed/fabricated (`docCount > liveCount`) or non-positive
    //     counts, while tolerating legitimate forward expansions (`liveCount >= docCount`) so
    //     `@mon-content` expansion PRs (Ship #8/#9/Batch 9A) are never blocked by historical docs.
    const packTupleRe =
      /内容包[^`\n]*`(\d+)`\s*兽\s*\/\s*`(\d+)`\s*技\s*\/\s*`(\d+)`\s*遗物\s*\/\s*`(\d+)`\s*词条\s*\/\s*`(\d+)`\s*遭遇/g;
    for (const m of docText.matchAll(packTupleRe)) {
      const checks: readonly [string, string, number, number][] = [
        ['species', '兽', Number.parseInt(m[1]!, 10), CODEX_DATASET.species.length],
        ['skills', '技', Number.parseInt(m[2]!, 10), CODEX_DATASET.skills.length],
        ['relics', '遗物', Number.parseInt(m[3]!, 10), CODEX_DATASET.relics.length],
        ['affixes', '词条', Number.parseInt(m[4]!, 10), CODEX_DATASET.affixes.length],
        ['encounters', '遭遇', Number.parseInt(m[5]!, 10), CODEX_DATASET.encounters.length],
      ];
      for (const [key, label, docCount, liveCount] of checks) {
        if (!Number.isInteger(docCount) || docCount <= 0 || docCount > liveCount) {
          errors.push(
            `content pack count mismatch (${key}/${label}): doc=${docCount} vs live CODEX_DATASET=${liveCount}`,
          );
        }
      }
    }
  }

  // (6) [R61-6][R65-6][R66-4][R67-4][R69-1][R70-1][R71-1][R160-8][R73-3][R74-2][R75-2][R76-4][R164-5][R77-5][R78-4][R79-5][R80-6]
  //     Every `shots=ON` performance-reporting clause MUST carry the canonical caliber isolation tag
  //     `[SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF]` in its immediate clause so screenshot-enabled
  //     runs are never silently mixed with Clean 60Hz numbers.
  const SHOTS_CALIBER_TAG = '[SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF]';
  const shotsPerfMetricRe =
    /(?:(?:VIS_(?:CAPTURE_)?)?EXIT\s{0,2}[:=：＝]\s{0,2}[01]|\b(?:max|maxFrameMs|med|median|medianMs|p50|p50Ms|p99|p99Ms|p95|p95Ms|p95FrameMs|bMax|bCold|bSteady|coldB1|preMax|postMax|open|openWallMs|firstRaf|firstRafMs|over(?:50|33|20)(?:ms)?|framesOver(?:50|33|20)ms|battleEntryMaxFrameMs|battleEntryColdMaxFrameMs|battleEntrySteadyMaxFrameMs|battleEntryFramesOver(?:50|33|20)ms|effectiveHz|dropped|droppedFramesVsMedian|maxExcessOverMedianMs|bootMax|bootMaxMs|bootMaxFrameMs|maxDurationMs|gameplayWall|gameplayWallDurationMs|wallDurationMs|entranceDurationMs|hudVisibleMs|longTasksCount|longTasksMaxMs|gameplayCount|gameplayMaxMs|gameplayTotalMs|shotPause|layoutPause|canvasPause|reloadPause|layoutCheckPausedMs|screenshotPausedMs|canvasCheckPausedMs|reloadPausedMs|r2PauseMs|wall|lt)["'`*]{0,3}(?:\s{0,2}(?:<=|>=|[<>≤≥:=：＝])\s{0,2})["'`*]{0,3}\d|\b\d+(?:\.\d+)?(?:\s{0,2}[-–—~]\s{0,2}\d+(?:\.\d+)?)?\s{0,2}["'`*]{0,3}\s{0,2}(?:ms["'`*]{0,3}\s{0,2})?(?:(?:局内|次|个|条)\s{0,2})?["'`*]{0,3}(?:(?:LT|LongTask)\b|慢帧|长任务)|[零无]\s{0,2}(?:局内\s{0,2})?["'`*]{0,3}(?:(?:LT|LongTask)\b|慢帧|长任务)|\b\d+\s{0,2}["'`*]{0,3}\s{0,2}帧\s{0,2}["'`*]{0,3}\s{0,2}(?:[>≥]\s{0,2}(?:20|33(?:\.3)?|50)(?:ms)?|\d+(?:\.\d+)?(?:\s{0,2}[-–—~]\s{0,2}\d+(?:\.\d+)?)?\s{0,2}ms)|\b\d+\s{0,2}["'`*]{0,3}\s{0,2}[>≥]\s{0,2}(?:20|33(?:\.3)?|50)(?:ms)?\b|[>≥]\s{0,2}(?:20|33(?:\.3)?|50)(?:ms)?\s{0,2}(?:<=|>=|[<>≤≥:=：＝])\s{0,2}["'`*]{0,3}\d|\b\d+(?:\.\d+)?(?:ms)?\s{0,2}\/\s{0,2}\d+(?:\.\d+)?ms\b)/i;
  const shotsTriggerRe =
    /`?(?:"?\bshots"?\s{0,2}[:=：＝]\s{0,2}"?ON\b"?|"?\bscreenshotsEnabled"?\s{0,2}[:=：＝]\s{0,2}"?true\b"?)`?|VIS_(?:CAPTURE_)?EXIT\s{0,2}[:=：＝]\s{0,2}[01]|截屏(?:采拍|通宵)|--screenshots(?:=[^\s`）)|,，]+)?|`?\b[rR]\d+[a-z]?(?:-[a-z0-9]+)*-vis\b`?/gi;
  const newRunCommaBoundaryRe =
    /[,，]\s*(?:`?Run\s*\d+|次轮|第\s*\d+\s*轮|复跑|另测|再跑|以及|另(?:一次|外|一轮)?|又|与|和)/i;
  const disjunctiveBetweenRe =
    /、|——|(?<!\d)\/(?!\d)|(?<![a-zA-Z0-9])(?:以及|及|与|和|并|且|而|随后|接着|紧接|复跑|再跑|另测|次轮|对比|相比|另(?:一次|外|一轮)?|较|vs\.?)(?![a-zA-Z0-9])|[+→&]|(?<![a-zA-Z0-9])(?:并|且|而|随后|接着|紧接|复跑|再跑|另测|次轮|对比|相比)(?=[a-zA-Z0-9`])/i;
  const hasDisallowedCommaBetween = (
    fullClause: string,
    betweenStart: number,
    betweenEnd: number,
  ): boolean => {
    const betweenText = fullClause.slice(betweenStart, betweenEnd);
    if (!/[,，]/.test(betweenText)) {
      return false;
    }
    const isPureComma = /^[，,]$/.test(betweenText.trim());
    let depth = 0;
    const commaDepths: Array<{ readonly idx: number; readonly depth: number }> = [];
    for (let i = 0; i < betweenEnd; i += 1) {
      const ch = fullClause[i]!;
      if (ch === '(' || ch === '（') {
        depth += 1;
      } else if (ch === ')' || ch === '）') {
        if (depth > 0) depth -= 1;
      } else if (i >= betweenStart && (ch === ',' || ch === '，')) {
        if (depth === 0) {
          return true;
        }
        commaDepths.push({ idx: i, depth });
      }
    }
    if (isPureComma) {
      return false;
    }
    // Non-pure comma inside parentheses is only allowed if its enclosing parenthetical closes
    // before `betweenEnd` (e.g. `shots=ON r66（1c833b38-dirty, 27 图）R66_VIS_EXIT=0`).
    for (const cd of commaDepths) {
      let curDepth = cd.depth;
      let closedBeforeEnd = false;
      for (let j = cd.idx + 1; j < betweenEnd; j += 1) {
        const ch = fullClause[j]!;
        if (ch === '(' || ch === '（') {
          curDepth += 1;
        } else if (ch === ')' || ch === '）') {
          if (curDepth > 0) curDepth -= 1;
          if (curDepth < cd.depth) {
            closedBeforeEnd = true;
            break;
          }
        }
      }
      if (!closedBeforeEnd) {
        return true;
      }
    }
    return false;
  };
  const getShotsTriggerClass = (tok: string): 'shots' | 'vis_exit' | 'capture' | 'flag' | 'vis_run' => {
    if (
      /^`?(?:"?shots"?\s{0,2}[:=：＝]\s{0,2}"?ON"?|"?screenshotsEnabled"?\s{0,2}[:=：＝]\s{0,2}"?true"?)`?$/i.test(
        tok,
      )
    ) {
      return 'shots';
    }
    if (/^VIS_(?:CAPTURE_)?EXIT\s{0,2}[:=：＝]\s{0,2}[01]$/i.test(tok)) return 'vis_exit';
    if (tok.toLowerCase().startsWith('--screenshots')) return 'flag';
    if (/^`?[rR]\d+[a-z]?(?:-[a-z0-9]+)*-vis`?$/i.test(tok)) return 'vis_run';
    return 'capture';
  };
  const docLines = docText.split(/\r?\n/);
  let openFenceChar: '`' | '~' | null = null;
  let openFenceLen = 0;
  for (let lineIdx = 0; lineIdx < docLines.length; lineIdx += 1) {
    const line = docLines[lineIdx]!;
    if (openFenceChar === null) {
      // CommonMark §4.5: fenced code blocks allow at most 0–3 leading spaces (4+ spaces is indented text).
      const btOpen = /^ {0,3}(`{3,})[^`]*$/.exec(line);
      const tildeOpen = /^ {0,3}(~{3,}).*$/.exec(line);
      if (btOpen !== null) {
        openFenceChar = '`';
        openFenceLen = btOpen[1]!.length;
        continue;
      }
      if (tildeOpen !== null) {
        openFenceChar = '~';
        openFenceLen = tildeOpen[1]!.length;
        continue;
      }
    } else {
      const closeRe =
        openFenceChar === '`' ? /^ {0,3}(`{3,})[ \t]*$/ : /^ {0,3}(~{3,})[ \t]*$/;
      const closeMatch = closeRe.exec(line);
      if (closeMatch !== null && closeMatch[1]!.length >= openFenceLen) {
        openFenceChar = null;
        openFenceLen = 0;
      }
      continue;
    }
    if (/^\s*#/.test(line) && !shotsPerfMetricRe.test(line)) {
      continue;
    }
    // Split prose clauses (`；`/`。`/`;`/markdown table `|`) so CLI command table cells never
    // bleed across columns, while full-clause windows (`beforeStart`/`afterEnd`) never truncate.
    const clauses = line.split(/[；。;|]/);
    for (let cIdx = 0; cIdx < clauses.length; cIdx += 1) {
      const clause = clauses[cIdx]!;
      const tagSpans: Array<{ readonly start: number; readonly end: number }> = [];
      let searchPos = 0;
      while (searchPos < clause.length) {
        const tagIdx = clause.indexOf(SHOTS_CALIBER_TAG, searchPos);
        if (tagIdx < 0) break;
        tagSpans.push({ start: tagIdx, end: tagIdx + SHOTS_CALIBER_TAG.length });
        searchPos = tagIdx + SHOTS_CALIBER_TAG.length;
      }
      const rawTriggerMatches = Array.from(clause.matchAll(shotsTriggerRe));
      const triggerMatches = rawTriggerMatches.filter((m) => {
        const mStart = m.index ?? 0;
        const mEnd = mStart + m[0].length;
        return !tagSpans.some((sp) => mStart >= sp.start && mEnd <= sp.end);
      });
      if (triggerMatches.length === 0) {
        continue;
      }
      const groups: Array<{
        start: number;
        end: number;
        lastText: string;
        seenClasses: Set<'shots' | 'vis_exit' | 'capture' | 'flag' | 'vis_run'>;
      }> = [];
      for (const m of triggerMatches) {
        const mStart = m.index ?? 0;
        const mEnd = mStart + m[0].length;
        const curClass = getShotsTriggerClass(m[0]);
        const prev = groups.length > 0 ? groups[groups.length - 1]! : null;
        if (prev !== null) {
          const prevGroupEnd = groups.length >= 2 ? groups[groups.length - 2]!.end : 0;
          const rawBeforePrev = clause.slice(prevGroupEnd, prev.start);
          const lastBeforeTagIdx = rawBeforePrev.lastIndexOf(SHOTS_CALIBER_TAG);
          const beforePrevAfterTag =
            lastBeforeTagIdx >= 0
              ? rawBeforePrev.slice(lastBeforeTagIdx + SHOTS_CALIBER_TAG.length)
              : rawBeforePrev;
          const between = clause.slice(prev.end, mStart);
          const betweenAndCur = clause.slice(prev.end, mEnd);
          const hasCommaBetween = /[,，]/.test(between);
          const precedingMetricBlocksMerge =
            shotsPerfMetricRe.test(beforePrevAfterTag) ||
            (hasCommaBetween && shotsPerfMetricRe.test(rawBeforePrev));
          const canMergeSameRun =
            !prev.seenClasses.has(curClass) &&
            !precedingMetricBlocksMerge &&
            !shotsPerfMetricRe.test(prev.lastText) &&
            !shotsPerfMetricRe.test(between) &&
            !newRunCommaBoundaryRe.test(betweenAndCur) &&
            !disjunctiveBetweenRe.test(between) &&
            !hasDisallowedCommaBetween(clause, prev.end, mStart) &&
            !between.includes(SHOTS_CALIBER_TAG);
          if (canMergeSameRun) {
            prev.end = mEnd;
            prev.lastText = m[0];
            prev.seenClasses.add(curClass);
            continue;
          }
        }
        groups.push({ start: mStart, end: mEnd, lastText: m[0], seenClasses: new Set([curClass]) });
      }
      let usedTagEnd = 0;
      for (let gIdx = 0; gIdx < groups.length; gIdx += 1) {
        const g = groups[gIdx]!;
        const prevEnd = gIdx > 0 ? groups[gIdx - 1]!.end : 0;
        const nextStart = gIdx + 1 < groups.length ? groups[gIdx + 1]!.start : clause.length;
        const beforeStart = Math.max(prevEnd, usedTagEnd);
        const beforeSub = beforeStart < g.start ? clause.slice(beforeStart, g.start) : '';
        const groupText = clause.slice(g.start, g.end);
        const afterSub = clause.slice(g.end, nextStart);
        if (
          shotsPerfMetricRe.test(beforeSub) ||
          shotsPerfMetricRe.test(groupText) ||
          shotsPerfMetricRe.test(afterSub)
        ) {
          const beforeTagIdx = beforeSub.indexOf(SHOTS_CALIBER_TAG);
          const groupTagIdx = groupText.indexOf(SHOTS_CALIBER_TAG);
          const afterTagIdx = afterSub.indexOf(SHOTS_CALIBER_TAG);
          if (beforeTagIdx >= 0) {
            usedTagEnd = Math.max(usedTagEnd, beforeStart + beforeTagIdx + SHOTS_CALIBER_TAG.length);
          } else if (groupTagIdx >= 0) {
            usedTagEnd = Math.max(usedTagEnd, g.start + groupTagIdx + SHOTS_CALIBER_TAG.length);
          } else if (afterTagIdx >= 0) {
            usedTagEnd = Math.max(usedTagEnd, g.end + afterTagIdx + SHOTS_CALIBER_TAG.length);
          } else {
            const snippet = (beforeSub + groupText + afterSub).trim().slice(0, 120);
            errors.push(
              `line ${lineIdx + 1}: shots=ON performance clause missing "${SHOTS_CALIBER_TAG}": ${snippet}`,
            );
          }
        }
      }
    }
  }

  return errors;
}

function printPlaythroughSummary(r: PlaythroughSummary): void {
  const constituentLowHz = hasConstituentLowHz(r);
  console.log(
    `[${r.runLabel}] seed=${r.seed} motion=${r.motion} (HUD="${r.motionVerification.motionBtnText}", osReduced=${r.motionVerification.osReducedMedia}, attr=${String(r.motionVerification.motionAttr)})`,
  );
  console.log(
    `  outcome=${r.outcome} phase=${r.finalPhase} floor=${r.finalFloor}/${r.floors} (maxReached=${r.floorReached})${r.deathCause !== null ? ` death=${r.deathCause}@F${String(r.deathFloor)}` : ''} steps=${r.stepsTaken} battles=${r.battlesWon}/${r.battlesEntered} pacts=${r.pactsSucceeded}/${r.pactsAttempted} relics=${r.relicsCollected}${r.vaultsResolved > 0 ? ` vaults=${r.vaultsResolved}` : ''}${(r.altarsResolved ?? 0) > 0 ? ` altars=${r.altarsResolved}` : ''}${(r.eliteTrialsResolved ?? 0) > 0 ? ` trials=${r.eliteTrialsResolved}` : ''}${(r.secretRoomsRevealed ?? 0) > 0 || (r.secretRoomsClaimed ?? 0) > 0 ? ` secretRooms=${r.secretRoomsClaimed ?? 0}/${r.secretRoomsRevealed ?? 0}` : ''}${(r.maxRelicSynergiesActive ?? 0) > 0 ? ` synergies=${r.maxRelicSynergiesActive}` : ''}${r.trapsTriggered > 0 ? ` traps=${r.trapsTriggered}` : ''}${(r.courtyardHearthsKindled ?? 0) > 0 ? ` hearths=${r.courtyardHearthsKindled}` : ''}${r.floorThemeRulesSeen.length > 0 ? ` themes=[${r.floorThemeRulesSeen.join(',')}]` : ''}${r.corrodeTideSurges > 0 ? ` tideSurges=${r.corrodeTideSurges}(-${r.corrodeTideDamage}hp)` : ''}${r.pactHintSeenCount > 0 ? ` pactHints=${r.pactHintSeenCount}` : ''} hash=${r.finalStateHash} domDigest=${r.browserDomDigest} wall=${r.wallDurationMs}ms gameplayWall=${r.gameplayWallDurationMs}ms${r.screenshotPausedMs > 0 ? ` shotPause=${r.screenshotPausedMs}ms` : ''}${(r.canvasCheckPausedMs ?? 0) > 0 ? ` canvasPause=${r.canvasCheckPausedMs}ms` : ''}${(r.layoutCheckPausedMs ?? 0) > 0 ? ` layoutPause=${r.layoutCheckPausedMs}ms` : ''}${r.reloadPausedMs > 0 ? ` reloadPause=${r.reloadPausedMs}ms` : ''}${(r.resumeTimeoutCount ?? 0) > 0 ? ` resumeTimeouts=${r.resumeTimeoutCount}` : ''}`,
  );
  console.log(formatFramePacingLine(r.framePacing, constituentLowHz, r.screenshotsEnabled));
  console.log(formatBattleEntryLine(r));
  console.log(
    `  longTasks: gameplay=${r.longTasks.gameplayCount} (max=${r.longTasks.gameplayMaxMs}ms, total=${r.longTasks.gameplayTotalMs}ms) | boot=${r.longTasks.bootCount} (max=${r.longTasks.bootMaxMs}ms)${r.longTasks.supported !== true ? ' [UNSUPPORTED]' : ''}`,
  );
  for (const attrLine of formatPerfAttributionLines(r.framePacing, r.longTasks)) {
    console.log(attrLine);
  }
  if (r.reloadSegments !== undefined) {
    console.log(
      formatReloadSegmentsLine(r.reloadSegments, {
        ...(r.segmentHzDriftPct !== undefined ? { segmentHzDriftPct: r.segmentHzDriftPct } : {}),
        ...(r.segmentHzDriftWarning !== undefined
          ? { segmentHzDriftWarning: r.segmentHzDriftWarning }
          : {}),
        screenshotsEnabled: r.screenshotsEnabled,
      }),
    );
  }
  console.log(formatPlaythroughIntegrityLine(r));
  const missingBossState = r.battleLog.filter(
    (b) => b.tier === 'boss' && b.hasBossState === false,
  );
  if (missingBossState.length > 0) {
    const desc = missingBossState
      .map((b) => `F${b.floor}:${b.enemySpeciesIds.join('+')}`)
      .join(', ');
    console.log(`  bossStateTelemetry: ${missingBossState.length} boss battle(s) missing bossState [${desc}]`);
  }
  if (r.uiLayoutWarnings && r.uiLayoutWarnings.length > 0) {
    const desc = r.uiLayoutWarnings
      .map(
        (w) =>
          `${w.kind}(${w.axis}:${w.maxScrollPx}>${w.minClientPx}px x${w.count} @${w.firstCheckpoint})`,
      )
      .join(', ');
    console.log(`  uiLayoutWarnings: ${desc}`);
  }
  for (const err of r.errors) {
    console.log(`  ! [${err.source}] ${err.message}${err.detail ? ` (${err.detail})` : ''}`);
  }
  for (const d of r.desyncErrors) {
    console.log(`  ! [desync] ${d}`);
  }
}

export function formatEnvironmentLine(env: PlaytestEnvironmentInfo): string {
  const isLowHz = env.measuredHz !== undefined && env.measuredHz > 0 && env.measuredHz < CANONICAL_MIN_60HZ;
  const lowHzTag = isLowHz ? ` ${LOW_HZ_NON_COMPARABLE_TAG}` : '';
  const measuredPart = env.measuredHz !== undefined ? ` measuredHz=${env.measuredHz}Hz` : '';
  const warningPart = env.lowHzWarning !== undefined ? ` | WARNING: ${env.lowHzWarning}` : '';
  return `Environment: git=${env.gitSha} | chrome=${env.chromeVersion} | renderer=${env.rendererMode}${lowHzTag} (gpuDisabled=${String(env.gpuDisabled)}${measuredPart}) | viewport=${env.viewport}@${env.devicePixelRatio}x${warningPart}`;
}

export function formatCampaignSuiteHeaderLines(
  env: PlaytestEnvironmentInfo,
  perfComparabilityNotes?: readonly string[],
): readonly string[] {
  const lines: string[] = [formatEnvironmentLine(env)];
  if (perfComparabilityNotes && perfComparabilityNotes.length > 0) {
    for (const note of perfComparabilityNotes) {
      lines.push(`PerfNote: ${note}`);
    }
  }
  return lines;
}

export function formatBaseCampSubModalPerfLine(
  metrics: readonly BaseCampSubModalPerfMetric[] | undefined,
  options?: { readonly lowHz?: boolean; readonly screenshotsEnabled?: boolean },
): string | null {
  if (!Array.isArray(metrics) || metrics.length === 0) {
    return null;
  }
  const parts = metrics.map(
    (m) =>
      `${m.checkpoint}: open=${m.openWallMs}ms firstRaf=${m.firstRafMs}ms LT=${m.longTasksCount}${m.longTasksCount > 0 ? `(max=${m.longTasksMaxMs}ms)` : ''}${m.keyAnchored ? '' : ' [unanchored]'}${m.rafMeasured ? '' : ' [raf-unmeasured]'}${m.longTasksSupported ? '' : ' [LT-unsupported]'}`,
  );
  const shotsSuffix =
    options?.screenshotsEnabled === false ? '' : ` ${SHOTS_ON_NON_COMPARABLE_TAG}`;
  const lowHzSuffix = options?.lowHz === true ? ` ${LOW_HZ_NON_COMPARABLE_TAG}` : '';
  return `  subModalPerf${shotsSuffix}${lowHzSuffix}: ${parts.join(' | ')}`;
}

export function printCampaignHumanReport(report: CampaignReport): void {
  console.log('\n=========== NIGHTCODEX BASE CAMP PERSISTENT CAMPAIGN ===========');
  console.log(
    `Status: ${report.ok ? 'PASS' : 'FAIL'} | Label: ${report.label} | Boot: ${report.bootUrl} | Floors: ${report.floors} | Motion: ${report.motion} | Wall: ${report.wallDurationMs}ms`,
  );
  console.log(formatEnvironmentLine(report.environment));
  if (report.perfComparabilityNotes && report.perfComparabilityNotes.length > 0) {
    for (const note of report.perfComparabilityNotes) {
      console.log(`PerfNote: ${note}`);
    }
  }
  console.log(
    `Totals: browserErrors=${report.totalBrowserErrors} | desyncErrors=${report.totalDesyncErrors} | warnings=${report.totalBrowserWarnings} | screenshots=${report.screenshots.length}`,
  );

  if (report.run1 !== null) {
    console.log('\n--- Step 1: Run 1 (Clean localStorage) ---');
    printPlaythroughSummary(report.run1);
  }

  if (report.run1Settlement !== null) {
    const s = report.run1Settlement;
    console.log('\n--- Step 2: Run 1 Settlement & Storage ---');
    console.log(
      `  ${s.passed ? 'PASS' : 'FAIL'} | outcome=${String(s.settlementOutcome)} | title="${s.settlementTitle}" | cardsRevealed=${s.revealedCardCount} unrevealed=${s.unrevealedCardCount} | unlockDing=${String(s.unlockBannerDing)} (visible=${String(s.unlockBannerVisible)}) unlocks=[${s.lastRunUnlockIds.join(',')}] | run.v1=null:${String(s.runSlotCleared)} | meta=${s.metaStatus} runsAttempted=${String(s.runsAttempted)} codex=${String(s.codexPactedCount)} lastRunSummary=${String(s.lastRunSummaryPresent)}`,
    );
    for (const err of s.errors) {
      console.log(`  ! ${err}`);
    }
  }

  if (report.baseCamp !== null) {
    const bc = report.baseCamp;
    console.log('\n--- Step 3: [B] Base Camp, Customization & F5 Reload ---');
    console.log(
      `  ${bc.passed ? 'PASS' : 'FAIL'} | enteredViaKeyB=${String(bc.enteredViaKeyB)} | harvestRevealed=${bc.initialRevealedHarvestCount} sealed=${bc.initialSealedHarvestCount} unlockPills=${bc.unlockPillCount} harvestPreservedAcrossF5=${String(bc.harvestSummaryPreservedAcrossF5)} | emojiLock=${String(bc.hasEmojiLockInitial)}/${String(bc.hasEmojiLockAfterF5)}`,
    );
    console.log(
      `  lockedChip: tested=${String(bc.lockedChipTested)} passed=${String(bc.lockedChipPassed)}${bc.lockedChipDetailText !== null ? ` detail="${bc.lockedChipDetailText}"` : ''}`,
    );
    console.log(
      `  loadout: squad [${bc.squadBefore.join(',')}] -> [${bc.squadCustomized.join(',')}] (${bc.squadAction}) | relic ${String(bc.relicBefore)} -> ${String(bc.relicCustomized)} (${bc.relicAction}) | metaPersisted=${String(bc.metaPersistedBeforeF5)}`,
    );
    console.log(
      `  baseCampF5: reopened=${String(bc.f5ReopenedBaseCamp)} | run.v1=null:${String(bc.f5RunSlotRemainedNull)} | preservedLoadout=${String(bc.f5PreservedLoadout)} | postF5Squad=[${bc.squadAfterF5.join(',')}] postF5Relic=${String(bc.relicAfterF5)}`,
    );
    const subModalPerfLine = formatBaseCampSubModalPerfLine(bc.subModalPerf, {
      screenshotsEnabled:
        report.run1?.screenshotsEnabled === true ||
        report.run2?.screenshotsEnabled === true ||
        report.screenshots.length > 0,
      lowHz:
        typeof report.environment.measuredHz === 'number' &&
        report.environment.measuredHz > 0 &&
        report.environment.measuredHz < CANONICAL_MIN_60HZ,
    });
    if (subModalPerfLine !== null) {
      console.log(subModalPerfLine);
    }
    const bcWarnLine = formatCampaignUiLayoutWarningsLine(bc.uiLayoutWarnings);
    if (bcWarnLine !== null) {
      console.log(bcWarnLine);
    }
    for (const err of bc.errors) {
      console.log(`  ! ${err}`);
    }
  }

  if (report.run2Embark !== null) {
    const e = report.run2Embark;
    console.log('\n--- Step 4a: [Enter] Run 2 Embark From Base Camp ---');
    console.log(
      `  ${e.passed ? 'PASS' : 'FAIL'} | viaEnter=${String(e.embarkedViaEnter)} | seed=${String(e.savedSeed)} (expected=${e.expectedSeed}) | runSave=${e.runSaveStatus} | preRunBaseline=${String(e.preRunBaselinePresent)} unbound=[${e.preRunUnboundStarterIds.join(',')}] | stateHash=${String(e.savedStateHash)} (expected=${e.expectedStateHash})`,
    );
    for (const err of e.errors) {
      console.log(`  ! ${err}`);
    }
  }

  if (report.run2MidRunReload !== null) {
    const mr = report.run2MidRunReload;
    console.log('\n--- Step 4b: Run 2 Mid-Run F5 Reload & Resume ---');
    console.log(
      `  ${mr.passed ? 'PASS' : 'FAIL'} | triggered=${String(mr.triggered)} trigger=${String(mr.trigger)} | floor=${String(mr.floor)} steps=${String(mr.stepCount)} relics=${String(mr.relicCount)} | runSave=${String(mr.savedRunStatus)} rewritten=${String(mr.postReloadSaveRewritten)} baseline(pre/post)=${String(mr.preReloadBaselinePresent)}/${String(mr.postReloadBaselinePresent)} unbound=[${mr.preRunUnboundStarterIds.join(',')}] hash=${String(mr.savedHash)} (expected=${String(mr.expectedHash)}) | resumedWithoutBaseCamp=${String(mr.resumedWithoutBaseCamp)} domSynced=${String(mr.domSyncedAfterReload)}`,
    );
    for (const err of mr.errors) {
      console.log(`  ! ${err}`);
    }
  }

  if (report.run2 !== null) {
    const reloadSuffix =
      report.run2.reloadSegments !== undefined ? ' (Aggregated Pre+Post F5 Telemetry)' : '';
    console.log(`\n--- Step 4c: Run 2 Full Playthrough${reloadSuffix} ---`);
    printPlaythroughSummary(report.run2);
  }

  if (report.run2Settlement !== null) {
    const s = report.run2Settlement;
    console.log('\n--- Step 4d: Run 2 Settlement & Storage ---');
    console.log(
      `  ${s.passed ? 'PASS' : 'FAIL'} | outcome=${String(s.settlementOutcome)} | title="${s.settlementTitle}" | cardsRevealed=${s.revealedCardCount} unrevealed=${s.unrevealedCardCount} | unlockDing=${String(s.unlockBannerDing)} (visible=${String(s.unlockBannerVisible)}) unlocks=[${s.lastRunUnlockIds.join(',')}] | run.v1=null:${String(s.runSlotCleared)} | meta=${s.metaStatus} runsAttempted=${String(s.runsAttempted)} runsCompleted=${String(s.runsCompleted)} codex=${String(s.codexPactedCount)}`,
    );
    for (const err of s.errors) {
      console.log(`  ! ${err}`);
    }
  }

  if (report.extraErrors.length > 0) {
    console.log('\n--- Settlement / Base Camp Browser Errors ---');
    for (const err of report.extraErrors) {
      console.log(`  ! [${err.source}] ${err.message}${err.detail ? ` (${err.detail})` : ''}`);
    }
  }

  const interPhaseWarnLine = formatCampaignUiLayoutWarningsLine(
    report.interPhaseUiLayoutWarnings,
    '  interPhaseUiLayoutWarnings: ',
  );
  if (interPhaseWarnLine !== null) {
    console.log('\n--- Settlement / Inter-Phase UI Layout Warnings ---');
    console.log(interPhaseWarnLine);
  }

  if (report.failureReasons.length > 0) {
    console.log('\n--- Campaign Failure Reasons ---');
    for (const reason of report.failureReasons) {
      console.log(`  - ${reason}`);
    }
  }
  console.log('================================================================\n');
}

export function resolveModeSummary(
  report: Pick<
    FullPlaytestReport,
    | 'legacyMode'
    | 'shrineChoiceMode'
    | 'sanctuaryMode'
    | 'vaultMode'
    | 'trapMode'
    | 'floorThemeMode'
    | 'dedupeFloorEncounters'
    | 'battleRewardMode'
    | 'relicSynergyMode'
    | 'eliteTrialMode'
    | 'altarMode'
    | 'secretRoomMode'
  > & { readonly legacy?: boolean },
): string {
  const isLegacy = report.legacyMode === true || report.legacy === true;
  const modeFlags = [
    report.shrineChoiceMode === true ? 'shrine' : null,
    report.sanctuaryMode === true ? 'sanctuary' : null,
    report.vaultMode === true ? 'vault' : null,
    report.trapMode === true ? 'trap' : null,
    report.floorThemeMode === true ? 'floorTheme' : null,
    report.dedupeFloorEncounters === true ? 'dedupe' : null,
    report.battleRewardMode === true ? 'battleReward' : null,
    report.relicSynergyMode === true ? 'relicSynergy' : null,
    report.eliteTrialMode === true ? 'eliteTrial' : null,
    report.altarMode === true ? 'altar' : null,
    report.secretRoomMode === true ? 'secretRoom' : null,
  ].filter((x): x is string => x !== null);
  const modeLabel = isLegacy
    ? 'legacy'
    : modeFlags.length === 11
      ? 'default-11'
      : `custom-${modeFlags.length}`;
  return modeFlags.length > 0 ? `${modeLabel} [${modeFlags.join('+')}]` : modeLabel;
}

function printHumanReport(report: FullPlaytestReport): void {
  const modeSummary = resolveModeSummary(report);
  console.log('\n================ NIGHTCODEX CDP PLAYTEST REPORT ================');
  console.log(
    `Status: ${report.ok ? 'PASS' : 'FAIL'} | Port: ${report.port} | Floors: ${report.floors} | Mode: ${modeSummary} | Motion: ${report.motionOption} | Determinism: ${report.verifyDeterminism}`,
  );
  console.log(formatEnvironmentLine(report.environment));
  if (report.perfComparabilityNotes && report.perfComparabilityNotes.length > 0) {
    for (const note of report.perfComparabilityNotes) {
      console.log(`PerfNote: ${note}`);
    }
  }

  console.log('\n--- Walk Sample Bursts (Floor 1 Canvas2D Tile-Cache Blits) ---');
  for (const wb of report.walkBursts) {
    console.log(formatWalkBurstHeaderLine(wb));
    if (wb.singleStep !== null) {
      const s = wb.singleStep;
      console.log(
        `  single-step:     tiles=${String(s.tilesWalked)} activeFrames=${s.activeFrames} mean=${s.meanPxPerFrame}px max=${s.maxPxPerFrame}px zeroMove=${s.zeroMoveFrames} snap(>=${s.snapThresholdPx}px)=${s.snapFrames} selfShifts=${s.selfShiftCount} rebuilds=${s.cacheFullRebuilds} deltas=[${s.frameDeltasPx.join(', ')}]`,
      );
    }
    if (wb.continuousHold !== null) {
      const c = wb.continuousHold;
      console.log(
        `  continuous-hold: tiles=${String(c.tilesWalked)} activeFrames=${c.activeFrames} mean=${c.meanPxPerFrame}px max=${c.maxPxPerFrame}px zeroMove=${c.zeroMoveFrames} snap(>=${c.snapThresholdPx}px)=${c.snapFrames} selfShifts=${c.selfShiftCount} rebuilds=${c.cacheFullRebuilds} deltas=[${c.frameDeltasPx.join(', ')}]`,
      );
    }
    for (const attrLine of formatPerfAttributionLines(
      wb.framePacing,
      wb.longTasks ?? EMPTY_LONG_TASK_SUMMARY,
    )) {
      console.log(attrLine);
    }
    for (const err of wb.errors) {
      console.log(`  ! [${err.source}] ${err.message}${err.detail ? ` (${err.detail})` : ''}`);
    }
    for (const err of wb.desyncErrors) {
      console.log(`  ! ${err}`);
    }
  }

  console.log('\n--- Playthrough Runs ---');
  for (const r of report.runs) {
    printPlaythroughSummary(r);
  }

  if (report.determinismChecks.length > 0) {
    console.log('\n--- Determinism & Motion-Invariance Checks ---');
    for (const dc of report.determinismChecks) {
      console.log(
        `[seed=${dc.seed}] ${dc.passed ? 'PASS' : 'FAIL'} baseline=${dc.baselineLabel} (hash=${dc.baselineHash}, domDigest=${dc.baselineDomDigest})`,
      );
      for (const cmp of dc.comparisons) {
        console.log(
          `  vs ${cmp.label} (${cmp.motion}): ${cmp.matched ? 'IDENTICAL' : 'MISMATCH'} hash=${cmp.hash} domDigest=${cmp.domDigest}${cmp.diffs.length > 0 ? ` diffs=[${cmp.diffs.join('; ')}]` : ''}`,
        );
      }
    }
  }

  if (report.failureReasons.length > 0) {
    console.log('\n--- Failure Reasons ---');
    for (const reason of report.failureReasons) {
      console.log(`  - ${reason}`);
    }
  }
  console.log('================================================================\n');
}

async function main(): Promise<void> {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const __filename = fileURLToPath(import.meta.url);
  const __dirname = path.dirname(__filename);
  const repoRoot = path.resolve(__dirname, '..', '..');

  const presets: readonly MotionPreset[] =
    opts.motion === 'both' ? ['normal', 'os-reduced', 'ui-reduced'] : [opts.motion];

  let vite: ViteServerHandle | null = null;
  let chrome: ManagedChromeHandle | null = null;
  let pendingViteLaunch: Promise<ViteServerHandle> | null = null;
  let pendingChromeLaunch: Promise<ManagedChromeHandle> | null = null;
  let aborted = false;
  const abortController = new AbortController();
  let cleanupPromise: Promise<void> | null = null;

  const cleanup = (): Promise<void> => {
    if (cleanupPromise !== null) {
      return cleanupPromise;
    }
    cleanupPromise = (async () => {
      // Wait for any in-flight startup to observe abort and also capture handles that may
      // have resolved right at the signal boundary before main() assigned them.
      const pendingVite = pendingViteLaunch;
      const pendingChrome = pendingChromeLaunch;
      let resolvedVite: ViteServerHandle | null = null;
      let resolvedChrome: ManagedChromeHandle | null = null;
      if (pendingVite !== null) {
        try {
          resolvedVite = await pendingVite;
        } catch {
          // Startup rejected and cleaned itself up.
        }
      }
      if (pendingChrome !== null) {
        try {
          resolvedChrome = await pendingChrome;
        } catch {
          // Startup rejected and cleaned itself up.
        }
      }

      const chromeToClose = chrome ?? resolvedChrome;
      const viteToStop = vite ?? resolvedVite;
      chrome = null;
      vite = null;
      if (chromeToClose !== null) {
        try {
          await chromeToClose.close();
        } catch {
          // Best-effort cleanup.
        }
      }
      if (viteToStop !== null) {
        try {
          await viteToStop.stop();
        } catch {
          // Best-effort cleanup.
        }
      }
    })();
    return cleanupPromise;
  };

  const onSignal = (): void => {
    aborted = true;
    abortController.abort();
    void cleanup().finally(() => {
      process.exit(130);
    });
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
    pendingViteLaunch = startViteServer({
      repoRoot,
      port: opts.port,
      signal: abortController.signal,
    });
    const startedVite = await pendingViteLaunch;
    pendingViteLaunch = null;
    vite = startedVite;
    if (aborted) {
      await vite.stop();
      vite = null;
      throw new Error('Aborted by signal during Vite startup');
    }

    pendingChromeLaunch = launchManagedChrome({
      disableGpu: !opts.gpu,
      signal: abortController.signal,
    });
    const launchedChrome = await pendingChromeLaunch;
    pendingChromeLaunch = null;
    chrome = launchedChrome;
    if (aborted) {
      await chrome.close();
      chrome = null;
      throw new Error('Aborted by signal during Chrome launch');
    }

    const environment = resolvePlaytestEnvironment({
      repoRoot,
      chromeVersion: chrome.chromeVersion,
      gpuDisabled: chrome.gpuDisabled,
      viewport: '1280x720',
      devicePixelRatio: 1,
    });

    if (opts.campaign) {
      const campaigns: CampaignReport[] = [];
      for (const preset of presets) {
        if (aborted) {
          break;
        }
        const label = presets.length === 1 ? 'campaign' : `campaign-${preset}`;
        const campReport = await runBaseCampCampaign({
          browser: chrome.browser,
          environment,
          baseUrl: vite.url,
          floors: opts.floors,
          preset,
          maxSteps: opts.maxSteps,
          screenshotsDir: opts.screenshotsDir,
          browserModes: opts.browserModes,
          label,
        });
        campaigns.push(campReport);
      }

      if (aborted) {
        process.exitCode = 130;
        return;
      }

      const requireCanonical60Hz = environment.gpuDisabled === true;
      const allCampaignRuns = campaigns.flatMap((c) =>
        [c.run1, c.run2]
          .filter((r): r is PlaythroughSummary => r !== null)
          .map((r) => ({ ...r, rendererMode: c.environment.rendererMode })),
      );
      const campaignPerfComparabilityErrors =
        campaigns.length > 1
          ? validateCrossRunPerfComparability(allCampaignRuns, 'campaign-suite (cross-motion)')
          : [];
      const crossMotionErrors = [
        ...validateCampaignCrossMotionBattleEntries(campaigns, opts.motion, {
          requireCanonical60Hz,
        }),
        ...campaignPerfComparabilityErrors,
        ...(campaigns.length > 1
          ? validateCrossRunHzComparability(
              collectCampaignHzSamples(campaigns),
              'campaign-suite (cross-motion)',
              { requireCanonical60Hz },
            )
          : []),
      ];
      const campaignPerfComparabilityNotes: string[] = [...campaignPerfComparabilityErrors];
      if (campaigns.length > 1 && opts.screenshotsDir !== null) {
        campaignPerfComparabilityNotes.push(
          `campaign-suite (cross-motion): screenshotsEnabled=true ${SHOTS_ON_NON_COMPARABLE_TAG} — run without --screenshots for canonical perf comparisons`,
        );
      }
      const campaignMinHz = resolveCampaignMeasuredHz(
        ...campaigns.flatMap((c) => [c.run1, c.run2]),
      );
      const campaignEnv = attachMeasuredHzToEnvironment(environment, campaignMinHz);
      const combinedFailures = [
        ...campaigns.flatMap((c) => c.failureReasons),
        ...crossMotionErrors,
      ];
      const allOk =
        campaigns.length > 0 && campaigns.every((c) => c.ok) && crossMotionErrors.length === 0;
      if (opts.json) {
        const jsonPayload =
          campaigns.length === 1
            ? campaigns[0]!
            : {
                ok: allOk,
                environment: campaignEnv,
                port: opts.port,
                floors: opts.floors,
                motionOption: opts.motion,
                campaigns,
                ...(campaignPerfComparabilityNotes.length > 0
                  ? { perfComparabilityNotes: campaignPerfComparabilityNotes }
                  : {}),
                failureReasons: combinedFailures,
              };
        console.log(JSON.stringify(jsonPayload, null, 2));
      } else {
        if (campaigns.length > 1) {
          for (const line of formatCampaignSuiteHeaderLines(
            campaignEnv,
            campaignPerfComparabilityNotes,
          )) {
            console.log(line);
          }
        }
        for (const campReport of campaigns) {
          printCampaignHumanReport(campReport);
        }
        if (crossMotionErrors.length > 0) {
          console.log('--- Cross-Motion Failures ---');
          for (const err of crossMotionErrors) {
            console.log(`  - ${err}`);
          }
        }
      }

      if (!allOk) {
        process.exitCode = 1;
      }
      return;
    }

    const walkBursts: WalkBurstReport[] = [];
    const runs: PlaythroughSummary[] = [];
    const determinismChecks: DeterminismCheckReport[] = [];
    const failureReasons: string[] = [];

    const requireCanonical60Hz = environment.gpuDisabled === true;
    const checkRunOutcome = (run: PlaythroughSummary): void => {
      failureReasons.push(
        ...evaluatePlaythroughOutcomeFailures(run, {
          maxSteps: opts.maxSteps,
          requireCanonical60Hz,
        }),
      );
    };

    for (const seed of opts.seeds) {
      if (aborted) {
        break;
      }
      // 1. Dedicated walk bursts for each motion preset
      for (const preset of presets) {
        if (aborted) {
          break;
        }
        const wb = await runWalkBurst(
          chrome.browser,
          vite.url,
          seed,
          opts.floors,
          preset,
          opts.browserModes,
          requireCanonical60Hz,
        );
        walkBursts.push(wb);
        if (!wb.passed) {
          failureReasons.push(`Walk burst failed for seed=${seed} motion=${preset}`);
        }
      }

      // 2. Playthrough runs
      const seedRuns: PlaythroughSummary[] = [];
      for (let idx = 0; idx < presets.length; idx += 1) {
        if (aborted) {
          break;
        }
        const preset = presets[idx]!;
        const run1 = await runPlaythrough({
          browser: chrome.browser,
          baseUrl: vite.url,
          seed,
          floors: opts.floors,
          preset,
          runLabel: `seed${seed}-${preset}-run1`,
          stopAfterFloor: opts.stopAfterFloor,
          targetFloor: opts.targetFloor,
          maxSteps: opts.maxSteps,
          screenshotsDir: opts.screenshotsDir,
          browserModes: opts.browserModes,
        });
        runs.push(run1);
        seedRuns.push(run1);
        checkRunOutcome(run1);

        // For --verify-determinism, run the primary preset twice in fresh pages.
        // Share the exact same `screenshotsDir` (unique `runLabel` prefix avoids PNG overwrites)
        // so cross-motion & determinism runs never mix `screenshotsEnabled=true` and `false`.
        if (opts.verifyDeterminism && idx === 0 && !aborted) {
          const run2 = await runPlaythrough({
            browser: chrome.browser,
            baseUrl: vite.url,
            seed,
            floors: opts.floors,
            preset,
            runLabel: `seed${seed}-${preset}-run2`,
            stopAfterFloor: opts.stopAfterFloor,
            targetFloor: opts.targetFloor,
            maxSteps: opts.maxSteps,
            screenshotsDir: opts.screenshotsDir,
            browserModes: opts.browserModes,
          });
          runs.push(run2);
          seedRuns.push(run2);
          checkRunOutcome(run2);
        }
      }

      if (opts.verifyDeterminism && seedRuns.length >= 2) {
        const baseline = seedRuns[0]!;
        const comparisons = seedRuns.slice(1).map((candidate) => {
          const diffs = compareDeterminism(baseline, candidate);
          return {
            label: candidate.runLabel,
            motion: candidate.motion,
            hash: candidate.finalStateHash,
            domDigest: candidate.browserDomDigest,
            matched: diffs.length === 0,
            diffs,
          };
        });
        const passed = comparisons.every((c) => c.matched);
        if (!passed) {
          failureReasons.push(`Determinism mismatch for seed=${seed}`);
        }
        determinismChecks.push({
          seed,
          passed,
          baselineLabel: baseline.runLabel,
          baselineHash: baseline.finalStateHash,
          baselineDomDigest: baseline.browserDomDigest,
          comparisons,
        });
      }
    }

    if (aborted) {
      process.exitCode = 130;
      return;
    }

    failureReasons.push(
      ...validateBattleEntries(
        runs.map((r) => ({ ...r, rendererMode: environment.rendererMode })),
        opts.motion,
        { requireCanonical60Hz },
      ),
    );

    const suiteHzSamples = collectSuiteHzSamples(runs, walkBursts);
    failureReasons.push(
      ...validateCrossRunHzComparability(suiteHzSamples, 'playtest-suite', {
        requireCanonical60Hz,
      }),
    );
    const runPerfComparabilityErrors = validateCrossRunPerfComparability(
      runs.map((r) => ({ ...r, rendererMode: environment.rendererMode })),
      'playtest-suite',
    );
    failureReasons.push(...runPerfComparabilityErrors);
    const perfComparabilityNotes: string[] = [...runPerfComparabilityErrors];
    if (opts.screenshotsDir !== null) {
      perfComparabilityNotes.push(
        `playtest-suite: playthrough runs captured screenshots ${SHOTS_ON_NON_COMPARABLE_TAG} while walkBursts ran with screenshotsEnabled=false — run without --screenshots for canonical perf comparisons`,
      );
    }
    const positiveHzValues = suiteHzSamples
      .map((s) => s.effectiveHz)
      .filter((hz) => Number.isFinite(hz) && hz > 0);
    const finalEnvironment = attachMeasuredHzToEnvironment(
      environment,
      positiveHzValues.length > 0 ? Math.min(...positiveHzValues) : null,
    );

    const report: FullPlaytestReport = {
      ok: failureReasons.length === 0,
      environment: finalEnvironment,
      port: opts.port,
      floors: opts.floors,
      ...(opts.browserModes.legacy ? { legacyMode: true } : {}),
      ...(opts.browserModes.shrineChoiceMode ? { shrineChoiceMode: true } : {}),
      ...(opts.browserModes.sanctuaryMode ? { sanctuaryMode: true } : {}),
      ...(opts.browserModes.vaultMode ? { vaultMode: true } : {}),
      ...(opts.browserModes.trapMode ? { trapMode: true } : {}),
      ...(opts.browserModes.floorThemeMode ? { floorThemeMode: true } : {}),
      ...(opts.browserModes.dedupeFloorEncounters ? { dedupeFloorEncounters: true } : {}),
      ...(opts.browserModes.battleRewardMode ? { battleRewardMode: true } : {}),
      ...(opts.browserModes.relicSynergyMode ? { relicSynergyMode: true } : {}),
      ...(opts.browserModes.eliteTrialMode ? { eliteTrialMode: true } : {}),
      ...(opts.browserModes.altarMode ? { altarMode: true } : {}),
      ...(opts.browserModes.secretRoomMode ? { secretRoomMode: true } : {}),
      motionOption: opts.motion,
      verifyDeterminism: opts.verifyDeterminism,
      walkBursts,
      runs,
      determinismChecks,
      ...(perfComparabilityNotes.length > 0 ? { perfComparabilityNotes } : {}),
      failureReasons,
    };

    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      printHumanReport(report);
    }

    if (!report.ok) {
      process.exitCode = 1;
    }
  } catch (err) {
    if (!aborted) {
      throw err;
    }
    process.exitCode = 130;
  } finally {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    await cleanup();
  }
}

const normalizeEntryPath = (p: string): string => {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
};
const isDirectEntry =
  process.argv[1] !== undefined &&
  normalizeEntryPath(process.argv[1]) === normalizeEntryPath(fileURLToPath(import.meta.url));
if (isDirectEntry) {
  await main();
}
