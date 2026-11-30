import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_VITE_PORT,
  launchManagedChrome,
  sleep,
  startViteServer,
  type BrowserErrorEvent,
  type CdpBrowserClient,
  type CdpPage,
  type ManagedChromeHandle,
  type ViteServerHandle,
} from './cdp';
import {
  beginBattleEntry,
  beginWalkSession,
  collectProbeTelemetry,
  endBattleEntry,
  endWalkSession,
  getBattleEntryStatus,
  installPassiveProbe,
  markGameplayReady,
  pausePerfRecording,
  readDomSnapshot,
  resumePerfRecording,
  waitForBlitStationary,
  type BattleEntryMetric,
  type BattleEntryStatus,
  type DomSnapshot,
  type FramePacingSummary,
  type LongTaskSummary,
  type WalkSampleMetrics,
} from './probe';
import {
  BattleUiMirror,
  DIR_TO_KEY,
  createShadowRun,
  decideBattleAction,
  decideExploreAction,
  findFloor1WalkCorridor,
  hashShadow,
  stepShadow,
  verifyDomMatchesShadow,
} from './strategy';

export type MotionPreset = 'normal' | 'os-reduced' | 'ui-reduced';
export type MotionCliOption = MotionPreset | 'both';

interface CliOptions {
  readonly seeds: readonly number[];
  readonly floors: number;
  readonly stopAfterFloor: number | null;
  readonly targetFloor: number | null;
  readonly motion: MotionCliOption;
  readonly verifyDeterminism: boolean;
  readonly screenshotsDir: string | null;
  readonly port: number;
  readonly maxSteps: number;
  readonly json: boolean;
  readonly help: boolean;
}

interface MotionVerification {
  readonly preset: MotionPreset;
  readonly passed: boolean;
  readonly motionBtnText: string;
  readonly motionAttr: string | null;
  readonly osReducedMedia: boolean;
  readonly notes: readonly string[];
}

interface WalkBurstReport {
  readonly seed: number;
  readonly motion: MotionPreset;
  readonly corridorDir: string | null;
  readonly corridorMaxTiles: number;
  readonly singleStep: WalkSampleMetrics | null;
  readonly continuousHold: WalkSampleMetrics | null;
  readonly errors: readonly BrowserErrorEvent[];
  readonly warnings: readonly BrowserErrorEvent[];
  readonly desyncErrors: readonly string[];
  readonly passed: boolean;
}

interface PlaythroughSummary {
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
  readonly battlesEntered: number;
  readonly battlesWon: number;
  readonly stepsTaken: number;
  readonly ticksTaken: number;
  readonly pactsAttempted: number;
  readonly pactsSucceeded: number;
  readonly relicsCollected: number;
  readonly wallDurationMs: number;
  readonly motionVerification: MotionVerification;
  readonly framePacing: FramePacingSummary;
  readonly longTasks: LongTaskSummary;
  readonly battleEntries: readonly BattleEntryMetric[];
  readonly battleEntryMaxFrameMs: number;
  readonly battleEntryFramesOver33ms: number;
  readonly battleEntryFramesOver50ms: number;
  readonly errors: readonly BrowserErrorEvent[];
  readonly warnings: readonly BrowserErrorEvent[];
  readonly desyncErrors: readonly string[];
  readonly screenshots: readonly string[];
}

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
  readonly port: number;
  readonly floors: number;
  readonly motionOption: MotionCliOption;
  readonly verifyDeterminism: boolean;
  readonly walkBursts: readonly WalkBurstReport[];
  readonly runs: readonly PlaythroughSummary[];
  readonly determinismChecks: readonly DeterminismCheckReport[];
  readonly failureReasons: readonly string[];
}

function parseIntArg(raw: string, name: string, min: number, max: number): number {
  const n = Number.parseInt(raw, 10);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`Invalid ${name}="${raw}" (expected integer in [${min}, ${max}])`);
  }
  return n;
}

function parseCliArgs(argv: readonly string[]): CliOptions {
  let seed = 42;
  let seeds: number[] | null = null;
  let floors = 5;
  let stopAfterFloor: number | null = null;
  let targetFloor: number | null = null;
  let motion: MotionCliOption = 'normal';
  let verifyDeterminism = false;
  let screenshotsDir: string | null = null;
  let port = DEFAULT_VITE_PORT;
  let maxSteps = 900;
  let json = false;
  let help = false;

  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--verify-determinism') {
      verifyDeterminism = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg.startsWith('--seed=')) {
      seed = parseIntArg(arg.slice('--seed='.length), '--seed', 0, 0x7fffffff);
    } else if (arg.startsWith('--seeds=')) {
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

  return {
    seeds: seeds ?? [seed],
    floors,
    stopAfterFloor,
    targetFloor,
    motion,
    verifyDeterminism,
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
  --screenshots=<dir>          Capture PNG screenshots at key moments
  --port=<int>                 Fixed Vite dev port (default: 16788)
  --max-steps=<int>            Safety action limit per run (default: 900)
  --json                       Output full structured JSON report
  --help, -h                   Show this help
`);
}

async function waitForAppReady(page: CdpPage, timeoutMs = 15000): Promise<DomSnapshot> {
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

async function configureMotionPreset(
  page: CdpPage,
  preset: MotionPreset,
): Promise<MotionVerification> {
  const notes: string[] = [];

  if (preset === 'ui-reduced') {
    const clicked = await page.clickSelector('.nc-motion-btn');
    if (!clicked) {
      notes.push('Failed to click .nc-motion-btn');
    } else {
      await sleep(80);
      // Blur button focus back to stage so Enter/Space never re-triggers the motion toggle.
      await page.evaluate<void>(
        '(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); })()',
      );
      await sleep(40);
    }
  }

  const dom = await readDomSnapshot(page);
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
    motionAttr: dom.motionAttr,
    osReducedMedia: dom.osReducedMedia,
    notes,
  };
}

async function openFreshGamePage(
  browser: CdpBrowserClient,
  baseUrl: string,
  seed: number,
  floors: number,
  preset: MotionPreset,
): Promise<{ readonly page: CdpPage; readonly motionVerification: MotionVerification }> {
  const page = await browser.createIsolatedPage({ width: 1280, height: 720 });
  try {
    await installPassiveProbe(page);
    await page.setReducedMotionMedia(preset === 'os-reduced');
    const url = `${baseUrl}/?seed=${seed}&floors=${floors}`;
    await page.navigate(url);
    await waitForAppReady(page);
    const motionVerification = await configureMotionPreset(page, preset);
    await sleep(60);
    await markGameplayReady(page);
    return { page, motionVerification };
  } catch (err) {
    await page.close();
    throw err;
  }
}

async function waitForDomSync(
  page: CdpPage,
  shadow: ReturnType<typeof createShadowRun>,
  options: { readonly checkCoords?: boolean; readonly checkBindingChance?: boolean; readonly context: string },
  timeoutMs = 500,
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

function serializeDomCheckpoint(tag: string, dom: DomSnapshot): string {
  const slots = dom.partySlots
    .map(
      (s) =>
        `${s.index}:${s.empty ? 'E' : `${s.active ? '*' : ''}${s.name}:${String(s.hp)}/${String(s.maxHp)}`}`,
    )
    .join(',');
  return [
    tag,
    `f=${String(dom.floor)}/${String(dom.maxFloors)}`,
    `st=${String(dom.stepCount)}`,
    `rel=${String(dom.relicCount)}`,
    `cdx=${String(dom.codexPactedCount)}`,
    `mm=${dom.minimapHidden ? 'H' : `${String(dom.playerX)},${String(dom.playerY)}`}`,
    `bb=${dom.bindingBarVisible ? String(dom.bindingChancePct) : 'H'}`,
    `sh=${dom.shrineOpen ? 1 : 0}`,
    `sa=${dom.sanctuaryOpen ? 1 : 0}`,
    `pr=${dom.pactReplaceOpen ? 1 : 0}`,
    `set=${dom.settlementOpen ? String(dom.settlementOutcome) : '0'}`,
    `p=[${slots}]`,
  ].join('|');
}

function computeBrowserDomDigest(checkpoints: readonly string[]): string {
  let hash = 0x811c9dc5;
  const payload = checkpoints.join('\n');
  for (let i = 0; i < payload.length; i += 1) {
    hash ^= payload.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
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
): Promise<WalkBurstReport> {
  const initialShadow = createShadowRun(seed, floors);
  const plan = findFloor1WalkCorridor(initialShadow);
  if (plan === null) {
    return {
      seed,
      motion: preset,
      corridorDir: null,
      corridorMaxTiles: 0,
      singleStep: null,
      continuousHold: null,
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
  );
  const desyncErrors: string[] = [];
  if (!motionVerification.passed) {
    desyncErrors.push(...motionVerification.notes.map((n) => `[walkBurst/${preset}] ${n}`));
  }

  try {
    let shadow = initialShadow;
    // Let initial render settle onto static cache.
    await waitForBlitStationary(page, 3, 1500);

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
    await waitForBlitStationary(page, 3, 1500);

    // 2. Single-step walk sample (sample each discrete step in its own session so inter-step settle frames never appear as mid-walk stalls)
    let singleStepMetrics: WalkSampleMetrics | null = null;
    if (plan.singleStepMoves.length > 0) {
      const stepSamples: WalkSampleMetrics[] = [];
      for (const dir of plan.singleStepMoves) {
        await waitForBlitStationary(page, 3, 1500);
        await beginWalkSession(page, 'single-step');
        await page.pressKey(DIR_TO_KEY[dir]);
        shadow = stepShadow(shadow, { type: 'move', dir });
        await waitForBlitStationary(page, 3, 1500);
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

    // 3. Continuous held-key walk across >= 3 straight tiles
    await waitForBlitStationary(page, 3, 1500);
    const startPos = shadow.dungeon.playerPos;
    const holdKey = DIR_TO_KEY[plan.holdDir];
    const targetHoldTiles = Math.min(plan.holdMaxTiles, Math.max(3, Math.min(4, plan.holdMaxTiles - 1)));
    const holdSafetyTimeoutMs = 1200;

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
    await waitForBlitStationary(page, 3, 1500);
    const rawHold = await endWalkSession(page);
    const domAfterHold = await readDomSnapshot(page);

    let tilesWalked = 0;
    if (domAfterHold.playerX !== null && domAfterHold.playerY !== null) {
      tilesWalked =
        Math.abs(domAfterHold.playerX - startPos.x) + Math.abs(domAfterHold.playerY - startPos.y);
    }
    const clampedSteps = Math.max(0, Math.min(plan.holdMaxTiles, tilesWalked));
    for (let i = 0; i < clampedSteps; i += 1) {
      shadow = stepShadow(shadow, { type: 'move', dir: plan.holdDir });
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
    const holdOk =
      continuousHoldMetrics !== null &&
      tilesWalked >= 3 &&
      continuousHoldMetrics.activeFrames >= 6 &&
      continuousHoldMetrics.meanPxPerFrame > 0.5 &&
      continuousHoldMetrics.snapFrames === 0;
    const singleOk =
      singleStepMetrics === null ||
      (singleStepMetrics.activeFrames >= 2 &&
        singleStepMetrics.meanPxPerFrame > 0.5 &&
        singleStepMetrics.snapFrames === 0);

    if (!holdOk) {
      desyncErrors.push(
        `[walkBurst/${preset}] continuous hold check failed: tilesWalked=${tilesWalked}, activeFrames=${String(continuousHoldMetrics?.activeFrames)}, meanPx=${String(continuousHoldMetrics?.meanPxPerFrame)}, snapFrames=${String(continuousHoldMetrics?.snapFrames)}`,
      );
    }
    if (!singleOk && singleStepMetrics !== null) {
      desyncErrors.push(
        `[walkBurst/${preset}] single-step check failed: activeFrames=${singleStepMetrics.activeFrames}, meanPx=${singleStepMetrics.meanPxPerFrame}, snapFrames=${singleStepMetrics.snapFrames}`,
      );
    }

    return {
      seed,
      motion: preset,
      corridorDir: plan.holdDir,
      corridorMaxTiles: plan.holdMaxTiles,
      singleStep: singleStepMetrics,
      continuousHold: continuousHoldMetrics,
      errors: telemetry.errors,
      warnings: telemetry.warnings,
      desyncErrors,
      passed: telemetry.errors.length === 0 && desyncErrors.length === 0 && holdOk && singleOk,
    };
  } finally {
    await page.close();
  }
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
}): Promise<PlaythroughSummary> {
  const wallStart = Date.now();
  const { page, motionVerification } = await openFreshGamePage(
    options.browser,
    options.baseUrl,
    options.seed,
    options.floors,
    options.preset,
  );

  const desyncErrors: string[] = [];
  const screenshots: string[] = [];

  if (!motionVerification.passed) {
    desyncErrors.push(...motionVerification.notes.map((n) => `[${options.runLabel}] ${n}`));
  }

  const maybeShot = async (tag: string): Promise<void> => {
    if (options.screenshotsDir === null) {
      return;
    }
    const safeLabel = options.runLabel.replace(/[^a-zA-Z0-9_-]/g, '_');
    const outPath = path.join(options.screenshotsDir, `${safeLabel}-${tag}.png`);
    await pausePerfRecording(page);
    try {
      await page.captureScreenshot(outPath);
    } finally {
      await resumePerfRecording(page);
    }
    screenshots.push(outPath);
  };

  try {
    let shadow = createShadowRun(options.seed, options.floors);
    const mirror = new BattleUiMirror();

    const bootSync = await waitForDomSync(page, shadow, {
      checkCoords: true,
      context: `${options.runLabel}/boot`,
    });
    desyncErrors.push(...bootSync.errors);
    const domCheckpoints: string[] = [serializeDomCheckpoint('initial-explore', bootSync.dom)];
    await maybeShot('explore-start');

    let actionsTaken = 0;
    let stepsOnFloor = 0;
    let battlesOnFloor = 0;
    let battlesEntered = 0;
    let capturedBattleShot = false;
    let capturedFloor2Shot = false;
    let outcome: PlaythroughSummary['outcome'] = 'max_steps';
    const recentExplorePos: string[] = [];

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
      const isOscillating =
        recentExplorePos.filter((k) => k === curPosKey).length >= 2;
      const plan =
        shadow.phase === 'battle'
          ? decideBattleAction(shadow, mirror)
          : decideExploreAction(shadow, {
              stepsOnFloor,
              battlesOnFloor,
              avoidEncounters: !isOscillating,
            });

      const nextShadow = stepShadow(shadow, plan.simInput);
      const enteringBattle = shadow.phase !== 'battle' && nextShadow.phase === 'battle';
      const leavingBattle = shadow.phase === 'battle' && nextShadow.phase === 'explore';
      const descendingFloor = nextShadow.floor > shadow.floor;

      if (enteringBattle) {
        const isBoss = nextShadow.battle?.isBoss === true;
        // Exact hudAlpha >= 0.99 thresholds from src/render/battleEntrance.ts (easeOutCubic(t) >= 0.99 at t ~= 0.7846)
        const expectedTotalMs =
          options.preset === 'ui-reduced' ? 840 : isBoss ? 1560 : 1020;
        const exactHudThresholdMs =
          options.preset === 'ui-reduced' ? 316 : isBoss ? 1131 : 764;
        await beginBattleEntry(page, expectedTotalMs, exactHudThresholdMs, {
          floor: nextShadow.floor,
          isBoss,
          speciesId: nextShadow.battle?.enemies[0]?.speciesId ?? '',
        });
      }

      if (plan.expectsPactReplaceModal === true) {
        await page.pressKey('KeyP');
        await page.waitAnimationFrame();
        const modalDeadline = Date.now() + 600;
        let modalOpened = false;
        while (Date.now() < modalDeadline) {
          const domMid = await readDomSnapshot(page);
          if (domMid.pactReplaceOpen) {
            modalOpened = true;
            break;
          }
          await sleep(20);
        }
        if (!modalOpened) {
          desyncErrors.push(
            `[${options.runLabel}/act#${actionsTaken}] Expected pactReplaceModal after KeyP (${plan.reason})`,
          );
          outcome = 'desync_aborted';
          break;
        }
        await page.pressKey('Enter');
        await page.waitAnimationFrame();
        const closeDeadline = Date.now() + 600;
        let modalClosed = false;
        while (Date.now() < closeDeadline) {
          const domClosed = await readDomSnapshot(page);
          if (!domClosed.pactReplaceOpen) {
            modalClosed = true;
            break;
          }
          await sleep(20);
        }
        if (!modalClosed) {
          desyncErrors.push(
            `[${options.runLabel}/act#${actionsTaken}] pactReplaceModal failed to close within 600ms after Enter (${plan.reason})`,
          );
          outcome = 'desync_aborted';
          break;
        }
      } else {
        for (const key of plan.keys) {
          await page.pressKey(key);
          if (!enteringBattle) {
            await page.waitAnimationFrame();
          }
        }
      }

      actionsTaken += 1;
      shadow = nextShadow;

      if (enteringBattle) {
        battlesEntered += 1;
        battlesOnFloor += 1;
        mirror.reset();

        // Wait out the full real battle entrance animation without pressing any key!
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
        await endBattleEntry(page);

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

        if (!capturedBattleShot) {
          capturedBattleShot = true;
          await maybeShot('battle-ready');
        }

        const checkBindingChance =
          shadow.battle !== null &&
          shadow.battle.enemies[mirror.resolveSelectedTargetIndex(shadow.battle)]?.uid ===
            shadow.battle.pactTargetUid;
        const battleSync = await waitForDomSync(page, shadow, {
          checkCoords: false,
          checkBindingChance,
          context: `${options.runLabel}/act#${actionsTaken}/battleEnter`,
        });
        desyncErrors.push(...battleSync.errors);
        domCheckpoints.push(serializeDomCheckpoint(`battle-enter#${battlesEntered}`, battleSync.dom));
      } else if (leavingBattle) {
        mirror.reset();
        // Wait out post-battle victory/pact outro (~0.74s-0.90s) until minimap returns.
        const outroDeadline = Date.now() + 2400;
        let outroFinished = false;
        let lastOutroDom: DomSnapshot | null = null;
        while (Date.now() < outroDeadline) {
          lastOutroDom = await readDomSnapshot(page);
          if (!lastOutroDom.minimapHidden && !lastOutroDom.bindingBarVisible) {
            outroFinished = true;
            break;
          }
          await sleep(30);
        }
        if (!outroFinished) {
          desyncErrors.push(
            `[${options.runLabel}/act#${actionsTaken}] Battle outro failed to end within 2400ms (minimapHidden=${String(lastOutroDom?.minimapHidden)}, bindingBarVisible=${String(lastOutroDom?.bindingBarVisible)})`,
          );
          outcome = 'desync_aborted';
          break;
        }
        const postBattleSync = await waitForDomSync(page, shadow, {
          checkCoords: true,
          context: `${options.runLabel}/act#${actionsTaken}/battleExit`,
        });
        desyncErrors.push(...postBattleSync.errors);
        domCheckpoints.push(serializeDomCheckpoint(`battle-exit#${battlesEntered}`, postBattleSync.dom));
      } else {
        if (shadow.phase === 'explore' && plan.simInput.type === 'move') {
          stepsOnFloor += 1;
          recentExplorePos.push(
            `${shadow.floor}:${shadow.dungeon.playerPos.x},${shadow.dungeon.playerPos.y}`,
          );
          if (recentExplorePos.length > 8) {
            recentExplorePos.shift();
          }
        }
        if (descendingFloor) {
          stepsOnFloor = 0;
          battlesOnFloor = 0;
          recentExplorePos.length = 0;
          if (!capturedFloor2Shot && shadow.floor >= 2) {
            capturedFloor2Shot = true;
            await sleep(80);
            await maybeShot(`floor-${shadow.floor}`);
          }
        }
        const checkBindingChance =
          shadow.phase === 'battle' &&
          shadow.battle !== null &&
          shadow.battle.enemies[mirror.resolveSelectedTargetIndex(shadow.battle)]?.uid ===
            shadow.battle.pactTargetUid;
        const stepSync = await waitForDomSync(page, shadow, {
          checkCoords: shadow.phase === 'explore',
          checkBindingChance,
          context: `${options.runLabel}/act#${actionsTaken}/${plan.reason}`,
        });
        desyncErrors.push(...stepSync.errors);
        if (descendingFloor) {
          domCheckpoints.push(serializeDomCheckpoint(`floor-transition#${shadow.floor}`, stepSync.dom));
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

    await sleep(60);
    const finalDom = await readDomSnapshot(page);
    domCheckpoints.push(serializeDomCheckpoint('final-dom', finalDom));
    const browserDomDigest = computeBrowserDomDigest(domCheckpoints);
    await maybeShot('final');

    const telemetry = await collectProbeTelemetry(page);
    let battleEntryMaxFrameMs = 0;
    let battleEntryFramesOver33ms = 0;
    let battleEntryFramesOver50ms = 0;
    for (const entry of telemetry.battleEntries) {
      if (entry.maxFrameMs > battleEntryMaxFrameMs) {
        battleEntryMaxFrameMs = entry.maxFrameMs;
      }
      battleEntryFramesOver33ms += entry.framesOver33ms;
      battleEntryFramesOver50ms += entry.framesOver50ms;
    }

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
      battlesEntered,
      battlesWon: shadow.stats.battlesWon,
      stepsTaken: shadow.stats.stepsTaken,
      ticksTaken: shadow.tick,
      pactsAttempted: shadow.stats.pactsAttempted,
      pactsSucceeded: shadow.stats.pactsSucceeded,
      relicsCollected: shadow.relics.length,
      wallDurationMs: Date.now() - wallStart,
      motionVerification,
      framePacing: telemetry.framePacing,
      longTasks: telemetry.longTasks,
      battleEntries: telemetry.battleEntries,
      battleEntryMaxFrameMs: Math.round(battleEntryMaxFrameMs * 100) / 100,
      battleEntryFramesOver33ms,
      battleEntryFramesOver50ms,
      errors: telemetry.errors,
      warnings: telemetry.warnings,
      desyncErrors,
      screenshots,
    };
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

function printHumanReport(report: FullPlaytestReport): void {
  console.log('\n================ NIGHTCODEX CDP PLAYTEST REPORT ================');
  console.log(
    `Status: ${report.ok ? 'PASS' : 'FAIL'} | Port: ${report.port} | Floors: ${report.floors} | Motion: ${report.motionOption} | Determinism: ${report.verifyDeterminism}`,
  );

  console.log('\n--- Walk Sample Bursts (Floor 1 Canvas2D Tile-Cache Blits) ---');
  for (const wb of report.walkBursts) {
    console.log(
      `[seed=${wb.seed} | motion=${wb.motion}] ${wb.passed ? 'PASS' : 'FAIL'} | dir=${String(wb.corridorDir)} (maxSafe=${wb.corridorMaxTiles}) | errors=${wb.errors.length} | desync=${wb.desyncErrors.length}`,
    );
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
    for (const err of wb.errors) {
      console.log(`  ! [${err.source}] ${err.message}${err.detail ? ` (${err.detail})` : ''}`);
    }
    for (const err of wb.desyncErrors) {
      console.log(`  ! ${err}`);
    }
  }

  console.log('\n--- Playthrough Runs ---');
  for (const r of report.runs) {
    const entryDurations = r.battleEntries.map((e) => `${e.entranceDurationMs}ms(max=${e.maxFrameMs}ms)`).join(', ');
    console.log(
      `[${r.runLabel}] motion=${r.motion} (HUD="${r.motionVerification.motionBtnText}", osReduced=${r.motionVerification.osReducedMedia}, attr=${String(r.motionVerification.motionAttr)})`,
    );
    console.log(
      `  outcome=${r.outcome} phase=${r.finalPhase} floor=${r.finalFloor}/${r.floors} (maxReached=${r.floorReached}) steps=${r.stepsTaken} battles=${r.battlesWon}/${r.battlesEntered} pacts=${r.pactsSucceeded}/${r.pactsAttempted} relics=${r.relicsCollected} hash=${r.finalStateHash} domDigest=${r.browserDomDigest} wall=${r.wallDurationMs}ms`,
    );
    console.log(
      `  rAF: frames=${r.framePacing.totalFrames} medianMs=${r.framePacing.medianMs}ms effectiveHz=${r.framePacing.effectiveHz}Hz max=${r.framePacing.maxFrameMs}ms p95=${r.framePacing.p95Ms}ms p99=${r.framePacing.p99Ms}ms >20ms=${r.framePacing.over20ms} >33.3ms=${r.framePacing.over33ms} >50ms=${r.framePacing.over50ms} | relJank: dropped(>1.5xMedian)=${r.framePacing.droppedFramesVsMedian} maxExcessOverMedian=${r.framePacing.maxExcessOverMedianMs}ms (bootMax=${r.framePacing.bootMaxFrameMs}ms)`,
    );
    console.log(
      `  battleEntry: count=${r.battleEntries.length} maxFrameMs=${r.battleEntryMaxFrameMs}ms >33.3ms=${r.battleEntryFramesOver33ms} >50ms=${r.battleEntryFramesOver50ms}${entryDurations ? ` | perBattle=[${entryDurations}]` : ''}`,
    );
    console.log(
      `  longTasks: gameplay=${r.longTasks.gameplayCount} (max=${r.longTasks.gameplayMaxMs}ms, total=${r.longTasks.gameplayTotalMs}ms) | boot=${r.longTasks.bootCount} (max=${r.longTasks.bootMaxMs}ms)`,
    );
    console.log(
      `  integrity: browserErrors=${r.errors.length} desyncErrors=${r.desyncErrors.length}${r.warnings.length > 0 ? ` favicon404Warnings=${r.warnings.length}` : ''}${r.screenshots.length > 0 ? ` screenshots=${r.screenshots.length}` : ''}`,
    );
    for (const err of r.errors) {
      console.log(`  ! [${err.source}] ${err.message}${err.detail ? ` (${err.detail})` : ''}`);
    }
    for (const d of r.desyncErrors) {
      console.log(`  ! [desync] ${d}`);
    }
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

    const walkBursts: WalkBurstReport[] = [];
    const runs: PlaythroughSummary[] = [];
    const determinismChecks: DeterminismCheckReport[] = [];
    const failureReasons: string[] = [];

    const checkRunOutcome = (run: PlaythroughSummary): void => {
      if (run.errors.length > 0) {
        failureReasons.push(`${run.runLabel}: ${run.errors.length} browser error(s)`);
      }
      if (run.desyncErrors.length > 0) {
        failureReasons.push(`${run.runLabel}: ${run.desyncErrors.length} DOM desync error(s)`);
      }
      if (!run.motionVerification.passed) {
        failureReasons.push(`${run.runLabel}: motion verification failed`);
      }
      if (run.outcome === 'max_steps') {
        failureReasons.push(
          `${run.runLabel}: hit max_steps (${opts.maxSteps}) without reaching victory, gameover, or target floor`,
        );
      }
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
        const wb = await runWalkBurst(chrome.browser, vite.url, seed, opts.floors, preset);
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
        });
        runs.push(run1);
        seedRuns.push(run1);
        checkRunOutcome(run1);

        // For --verify-determinism, run the primary preset twice in fresh pages.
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
            screenshotsDir: null,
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

    const report: FullPlaytestReport = {
      ok: failureReasons.length === 0,
      port: opts.port,
      floors: opts.floors,
      motionOption: opts.motion,
      verifyDeterminism: opts.verifyDeterminism,
      walkBursts,
      runs,
      determinismChecks,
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

await main();
