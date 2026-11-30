import path from 'node:path';
import type { RunState } from '../../src/sim/index';
import { sleep, type BrowserErrorEvent, type CdpPage } from './cdp';
import {
  aggregateProbeTelemetry,
  beginBattleEntry,
  collectProbeTelemetrySegment,
  endBattleEntry,
  getBattleEntryStatus,
  pausePerfRecording,
  readBaseCampSnapshot,
  readDomSnapshot,
  readSettlementSnapshot,
  resumePerfRecording,
  type BaseCampSnapshot,
  type BattleEntryMetric,
  type BattleEntryStatus,
  type DomSnapshot,
  type FramePacingSummary,
  type LongTaskSummary,
  type ProbeTelemetrySegment,
  type SettlementSnapshot,
} from './probe';
import {
  BattleUiMirror,
  decideBattleAction,
  decideExploreAction,
  hashShadow,
  stepShadow,
  verifyDomMatchesShadow,
} from './strategy';

export type MotionPreset = 'normal' | 'os-reduced' | 'ui-reduced';
export type MotionCliOption = MotionPreset | 'both';

export interface MotionVerification {
  readonly preset: MotionPreset;
  readonly passed: boolean;
  readonly motionBtnText: string;
  readonly motionAttr: string | null;
  readonly osReducedMedia: boolean;
  readonly notes: readonly string[];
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
  readonly battlesEntered: number;
  readonly battlesWon: number;
  readonly battleCheckpointsChecked: number;
  readonly battleChasePillLeaks: number;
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

export interface MidRunReloadContext {
  readonly page: CdpPage;
  readonly shadow: RunState;
  readonly trigger: 'battle_exit' | 'floor_descend';
  readonly actionsTaken: number;
}

export interface MidRunReloadHookResult {
  readonly passed: boolean;
  readonly errors: readonly string[];
  readonly resumedDom: DomSnapshot | null;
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
  readonly initialCdpErrorOffset?: number;
  readonly initialCdpWarningOffset?: number;
  readonly midRunReloadOnce?: (ctx: MidRunReloadContext) => Promise<MidRunReloadHookResult>;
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

export async function waitForBaseCampOpen(
  page: CdpPage,
  options?: {
    readonly waitHarvestReveal?: boolean;
    readonly timeoutMs?: number;
    readonly revealTimeoutMs?: number;
  },
): Promise<BaseCampSnapshot> {
  const timeoutMs = options?.timeoutMs ?? 15000;
  const waitHarvestReveal = options?.waitHarvestReveal ?? false;
  const revealTimeoutMs = options?.revealTimeoutMs ?? 4500;
  const deadline = Date.now() + timeoutMs;
  let openedAt: number | null = null;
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
          if (openedAt === null) {
            openedAt = Date.now();
          }
          const harvestDone =
            snap.sealedHarvestCount === 0 &&
            (snap.unlockPills.length === 0 || snap.unlockPills.every((p) => p.ding));
          if (harvestDone) {
            return snap;
          }
          if (Date.now() - openedAt >= revealTimeoutMs) {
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
    `Timed out waiting for Base Camp overlay open after ${timeoutMs}ms (lastOpen=${String(lastSnap?.open)}, sealedHarvest=${String(lastSnap?.sealedHarvestCount)})`,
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

export async function verifyMotionPreset(
  page: CdpPage,
  preset: MotionPreset,
): Promise<MotionVerification> {
  const notes: string[] = [];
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

export async function configureMotionPreset(
  page: CdpPage,
  preset: MotionPreset,
): Promise<MotionVerification> {
  const preNotes: string[] = [];

  if (preset === 'ui-reduced') {
    const before = await readDomSnapshot(page);
    if (before.motionAttr !== 'reduced') {
      const clicked = await page.clickSelector('.nc-motion-btn');
      if (!clicked) {
        preNotes.push('Failed to click .nc-motion-btn');
      } else {
        await sleep(80);
        // Blur button focus back to stage so Enter/Space never re-triggers the motion toggle.
        await page.evaluate<void>(
          '(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); })()',
        );
        await sleep(40);
      }
    }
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

export async function waitForDomSync(
  page: CdpPage,
  shadow: RunState,
  options: {
    readonly checkCoords?: boolean;
    readonly checkBindingChance?: boolean;
    readonly context: string;
  },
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

export function serializeDomCheckpoint(tag: string, dom: DomSnapshot): string {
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
    `cp=${dom.battleChasePillVisible ? 1 : 0}`,
    `bc=${dom.baseCampOpen ? 1 : 0}`,
    `sh=${dom.shrineOpen ? 1 : 0}`,
    `sa=${dom.sanctuaryOpen ? 1 : 0}`,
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

export async function captureTaggedScreenshot(
  page: CdpPage,
  screenshotsDir: string | null,
  label: string,
  tag: string,
): Promise<string | null> {
  if (screenshotsDir === null) {
    return null;
  }
  const safeLabel = label.replace(/[^a-zA-Z0-9_-]/g, '_');
  const outPath = path.join(screenshotsDir, `${safeLabel}-${tag}.png`);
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
export async function playRunOnPage(options: PlayRunOnPageOptions): Promise<PlaythroughSummary> {
  const { page } = options;
  const wallStart = Date.now();
  const desyncErrors: string[] = [];
  const screenshots: string[] = [];
  const telemetrySegments: ProbeTelemetrySegment[] = [];
  let cdpErrorOffset = options.initialCdpErrorOffset ?? 0;
  let cdpWarningOffset = options.initialCdpWarningOffset ?? 0;

  if (!options.motionVerification.passed) {
    desyncErrors.push(...options.motionVerification.notes.map((n) => `[${options.runLabel}] ${n}`));
  }

  const maybeShot = async (tag: string): Promise<void> => {
    const outPath = await captureTaggedScreenshot(
      page,
      options.screenshotsDir,
      options.runLabel,
      tag,
    );
    if (outPath !== null) {
      screenshots.push(outPath);
    }
  };

  let shadow = options.initialShadow;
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
  let battleCheckpointsChecked = 0;
  let battleChasePillLeaks = 0;
  let capturedBattleShot = false;
  let capturedBossShot = false;
  let capturedShrineShot = false;
  const capturedFloors = new Set<number>([shadow.floor]);
  let midRunReloadTriggered = false;
  let outcome: PlaythroughSummary['outcome'] = 'max_steps';
  const recentExplorePos: string[] = [];

  const runMidRunReloadHookIfDue = async (
    trigger: 'battle_exit' | 'floor_descend',
  ): Promise<void> => {
    if (
      options.midRunReloadOnce === undefined ||
      midRunReloadTriggered ||
      desyncErrors.length > 0 ||
      shadow.phase !== 'explore'
    ) {
      return;
    }
    midRunReloadTriggered = true;
    const preSeg = await collectProbeTelemetrySegment(page, {
      cdpErrorStartIndex: cdpErrorOffset,
      cdpWarningStartIndex: cdpWarningOffset,
    });
    cdpErrorOffset = page.getCdpErrors().length;
    cdpWarningOffset = page.getCdpWarnings().length;
    telemetrySegments.push(preSeg);

    const hookResult = await options.midRunReloadOnce({
      page,
      shadow,
      trigger,
      actionsTaken,
    });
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

    const nextShadow = stepShadow(shadow, plan.simInput);
    const enteringBattle = shadow.phase !== 'battle' && nextShadow.phase === 'battle';
    const leavingBattle = shadow.phase === 'battle' && nextShadow.phase === 'explore';
    const descendingFloor = nextShadow.floor > shadow.floor;

    if (enteringBattle) {
      const isBoss = nextShadow.battle?.isBoss === true;
      // Exact hudAlpha >= 0.99 thresholds from src/render/battleEntrance.ts (easeOutCubic(t) >= 0.99 at t ~= 0.7846)
      const expectedTotalMs = options.preset === 'ui-reduced' ? 840 : isBoss ? 1560 : 1020;
      const exactHudThresholdMs = options.preset === 'ui-reduced' ? 316 : isBoss ? 1131 : 764;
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

      const isBossBattle = shadow.battle?.isBoss === true;
      if (isBossBattle && !capturedBossShot) {
        capturedBossShot = true;
        await maybeShot('boss-battle');
      } else if (!isBossBattle && !capturedBattleShot) {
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
      battleCheckpointsChecked += 1;
      if (battleSync.dom.battleChasePillVisible) {
        battleChasePillLeaks += 1;
      }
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
      await runMidRunReloadHookIfDue('battle_exit');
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
      if (shadow.phase === 'battle') {
        battleCheckpointsChecked += 1;
        if (stepSync.dom.battleChasePillVisible) {
          battleChasePillLeaks += 1;
        }
      }
      desyncErrors.push(...stepSync.errors);
      if (descendingFloor) {
        domCheckpoints.push(serializeDomCheckpoint(`floor-transition#${shadow.floor}`, stepSync.dom));
        if (!capturedFloors.has(shadow.floor)) {
          capturedFloors.add(shadow.floor);
          if (options.screenshotsDir !== null) {
            await sleep(80);
            await maybeShot(`floor-${shadow.floor}`);
          }
        }
        await runMidRunReloadHookIfDue('floor_descend');
      } else if (!capturedShrineShot && shadow.pendingShrineOffer != null && stepSync.dom.shrineOpen) {
        capturedShrineShot = true;
        await maybeShot('shrine');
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

  const finalSeg = await collectProbeTelemetrySegment(page, {
    cdpErrorStartIndex: cdpErrorOffset,
    cdpWarningStartIndex: cdpWarningOffset,
  });
  telemetrySegments.push(finalSeg);
  const telemetry = aggregateProbeTelemetry(telemetrySegments);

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
    battleCheckpointsChecked,
    battleChasePillLeaks,
    stepsTaken: shadow.stats.stepsTaken,
    ticksTaken: shadow.tick,
    pactsAttempted: shadow.stats.pactsAttempted,
    pactsSucceeded: shadow.stats.pactsSucceeded,
    relicsCollected: shadow.relics.length,
    wallDurationMs: Date.now() - wallStart,
    motionVerification: options.motionVerification,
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
}
