import { CONTENT_PACK } from '../../src/data/content-pack';
import {
  DEFAULT_BROWSER_RUN_MODE_FLAGS,
  resolveBrowserRunModeFlags,
  type BrowserRunModeFlags,
} from '../../src/save/browserModes';
import {
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  evaluateMetaProgress,
  loadMetaSave,
  loadRunSave,
  type LoadResult,
  type MetaProgress,
  type MetaSavePayload,
  type RunPreRunBaseline,
  type RunSavePayload,
  type StorageLike,
} from '../../src/save/storage';
import type { RunState } from '../../src/sim/index';
import {
  SHOTS_ON_NON_COMPARABLE_TAG,
  attachMeasuredHzToEnvironment,
  effectiveHzFromMedianMs,
  isLowHzFramePacing,
  resolveEffectiveMeasuredHz,
  sleep,
  type BrowserErrorEvent,
  type CdpBrowserClient,
  type CdpPage,
  type PlaytestEnvironmentInfo,
} from './cdp';
import {
  MIN_BATTLE_ENTRY_FRAMES_FOR_OWN_HZ,
  deduplicateBrowserErrors,
  installPassiveProbe,
  isHardUiLayoutViolationKind,
  markGameplayReadyAndAnchor,
  pausePerfRecording,
  readBaseCampSnapshot,
  readDomSnapshot,
  readUiLayoutOverflows,
  resetPerfBuffers,
  resumePerfRecording,
  type BaseCampSnapshot,
  type DomSnapshot,
  type SettlementSnapshot,
  type UiLayoutOverflowSample,
} from './probe';
import {
  captureTaggedScreenshot,
  collectHardUiLayoutFailures,
  configureMotionPreset,
  dispatchDirectDomClick,
  playRunOnPage,
  settlePreGameplayReady,
  validateBattleEntries,
  validateCrossRunHzComparability,
  validateCrossRunPerfComparability,
  validateRunPerfBudget,
  verifyMotionPreset,
  waitForAppReady,
  waitForBaseCampOpen,
  waitForDomSync,
  waitForSettlementSettled,
  type MeasuredHzSample,
  type MotionPreset,
  type MotionVerification,
  type PlaythroughSummary,
  type UiLayoutWarning,
} from './playthrough';
import {
  createShadowRun,
  createShadowRunFromMeta,
  hashShadow,
  serializeBrowserRunModeQuery,
} from './strategy';

export const DEFAULT_CAMPAIGN_SEED = 20261128;

interface RawStorageSlots {
  readonly metaRaw: string | null;
  readonly runRaw: string | null;
}

export interface CampaignSettlementStorageCheck {
  readonly passed: boolean;
  readonly settlementOpen: boolean;
  readonly settlementOutcome: 'victory' | 'gameover' | null;
  readonly settlementTitle: string;
  readonly unrevealedCardCount: number;
  readonly revealedCardCount: number;
  readonly unlockBannerVisible: boolean;
  readonly unlockBannerDing: boolean;
  readonly lastRunUnlockIds: readonly string[];
  readonly runSlotCleared: boolean;
  readonly metaStatus: string;
  readonly runsAttempted: number | null;
  readonly runsCompleted: number | null;
  readonly codexPactedCount: number | null;
  readonly lastRunSummaryPresent: boolean;
  readonly errors: readonly string[];
}

export interface CampaignBaseCampCheck {
  readonly passed: boolean;
  readonly enteredViaKeyB: boolean;
  readonly initialSealedHarvestCount: number;
  readonly initialRevealedHarvestCount: number;
  readonly harvestSummaryInitial: string;
  readonly harvestSummaryAfterF5: string | null;
  readonly harvestSummaryPreservedAcrossF5: boolean;
  readonly unlockPillCount: number;
  readonly hasEmojiLockInitial: boolean;
  readonly hasEmojiLockAfterF5: boolean;
  readonly lockedChipTested: boolean;
  readonly lockedChipSelector: string | null;
  readonly lockedChipDetailText: string | null;
  readonly lockedChipPassed: boolean;
  readonly squadBefore: readonly string[];
  readonly squadCustomized: readonly string[];
  readonly squadAfterF5: readonly string[];
  readonly squadAction: string;
  readonly relicBefore: string | null;
  readonly relicCustomized: string | null;
  readonly relicAfterF5: string | null;
  readonly relicAction: string;
  readonly metaPersistedBeforeF5: boolean;
  readonly f5ReopenedBaseCamp: boolean;
  readonly f5RunSlotRemainedNull: boolean;
  readonly f5PreservedLoadout: boolean;
  readonly subModalPerf?: readonly BaseCampSubModalPerfMetric[];
  readonly uiLayoutWarnings?: readonly UiLayoutWarning[];
  readonly errors: readonly string[];
}

export interface CampaignRun2EmbarkCheck {
  readonly passed: boolean;
  readonly expectedSeed: number;
  readonly savedSeed: number | null;
  readonly expectedStateHash: string;
  readonly savedStateHash: string | null;
  readonly runSaveStatus: string;
  readonly embarkedViaEnter: boolean;
  readonly preRunBaselinePresent: boolean;
  readonly preRunUnboundStarterIds: readonly string[];
  readonly errors: readonly string[];
}

export interface CampaignMidRunReloadCheck {
  readonly triggered: boolean;
  readonly passed: boolean;
  readonly trigger: 'battle_exit' | 'floor_descend' | 'explore_checkpoint' | null;
  readonly floor: number | null;
  readonly stepCount: number | null;
  readonly relicCount: number | null;
  readonly savedRunStatus: string | null;
  readonly expectedHash: string | null;
  readonly savedHash: string | null;
  readonly preReloadBaselinePresent: boolean;
  readonly postReloadSaveRewritten: boolean;
  readonly postReloadBaselinePresent: boolean;
  readonly preRunUnboundStarterIds: readonly string[];
  readonly resumedWithoutBaseCamp: boolean;
  readonly domSyncedAfterReload: boolean;
  readonly errors: readonly string[];
}

export interface CampaignReport {
  readonly ok: boolean;
  readonly environment: PlaytestEnvironmentInfo;
  readonly label: string;
  readonly bootUrl: string;
  readonly floors: number;
  readonly motion: MotionPreset;
  readonly wallDurationMs: number;
  readonly run1: PlaythroughSummary | null;
  readonly run1Settlement: CampaignSettlementStorageCheck | null;
  readonly baseCamp: CampaignBaseCampCheck | null;
  readonly run2Embark: CampaignRun2EmbarkCheck | null;
  readonly run2MidRunReload: CampaignMidRunReloadCheck | null;
  readonly run2: PlaythroughSummary | null;
  readonly run2Settlement: CampaignSettlementStorageCheck | null;
  readonly totalBrowserErrors: number;
  readonly totalBrowserWarnings: number;
  readonly totalDesyncErrors: number;
  readonly extraErrors: readonly BrowserErrorEvent[];
  /** Non-BaseCamp (settlement/inter-phase) UI layout warnings, partitioned from `baseCamp.uiLayoutWarnings`. */
  readonly interPhaseUiLayoutWarnings?: readonly UiLayoutWarning[];
  readonly screenshots: readonly string[];
  readonly perfComparabilityNotes?: readonly string[];
  readonly failureReasons: readonly string[];
}

export interface RunBaseCampCampaignOptions {
  readonly browser: CdpBrowserClient;
  readonly environment: PlaytestEnvironmentInfo;
  readonly baseUrl: string;
  readonly floors: number;
  readonly preset: MotionPreset;
  readonly maxSteps: number;
  readonly screenshotsDir: string | null;
  readonly browserModes?: BrowserRunModeFlags;
  readonly altarMode?: boolean;
  readonly secretRoomMode?: boolean;
  readonly label?: string;
}

function createMemoryStorage(slots: RawStorageSlots): StorageLike {
  const map = new Map<string, string>();
  if (slots.metaRaw !== null) {
    map.set(META_STORAGE_KEY, slots.metaRaw);
  }
  if (slots.runRaw !== null) {
    map.set(RUN_STORAGE_KEY, slots.runRaw);
  }
  return {
    getItem(key: string): string | null {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      map.set(key, value);
    },
    removeItem(key: string): void {
      map.delete(key);
    },
  };
}

async function readBrowserStorageSlots(page: CdpPage): Promise<RawStorageSlots> {
  return page.evaluate<RawStorageSlots>(
    `(() => ({
      metaRaw: window.localStorage.getItem(${JSON.stringify(META_STORAGE_KEY)}),
      runRaw: window.localStorage.getItem(${JSON.stringify(RUN_STORAGE_KEY)}),
    }))()`,
  );
}

async function pollUntil<T>(
  read: () => Promise<T>,
  predicate: (value: T) => boolean,
  timeoutMs = 1500,
  intervalMs = 20,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last = await read();
  while (!predicate(last) && Date.now() < deadline) {
    await sleep(intervalMs);
    last = await read();
  }
  return last;
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

function stringSetsEqual(a: readonly string[], b: readonly string[]): boolean {
  const sortedA = [...new Set(a)].sort();
  const sortedB = [...new Set(b)].sort();
  return arraysEqual(sortedA, sortedB);
}

/**
 * Runs harness-only verification work while browser perf recording is paused, guaranteeing
 * `resumePerfRecording(page)` runs in `finally` without masking errors from `fn`, and returns
 * the exact wall duration spent paused so `playRunOnPage` can deduct it from `gameplayWallDurationMs`.
 */
export async function runWithPerfPaused<T>(
  page: CdpPage,
  fn: () => Promise<T>,
): Promise<{ readonly result: T; readonly pausedMs: number }> {
  await pausePerfRecording(page);
  const startMs = Date.now();
  let result!: T;
  let threw = false;
  try {
    result = await fn();
  } catch (err) {
    threw = true;
    throw err;
  } finally {
    if (threw) {
      try {
        await resumePerfRecording(page);
      } catch {
        // Ignore closed target so an original error from `fn` is never masked.
      }
    } else {
      await resumePerfRecording(page);
    }
  }
  return { result, pausedMs: Math.max(0, Date.now() - startMs) };
}

/**
 * Waits unpaused after Run 2 Base Camp embark mounts so rAF #1 Floor-1 canvas draw and rAF #2
 * `scheduleDeferredFloorPrewarm()` remain strictly inside live gameplay perf telemetry (`QA-R9-07`
 * anti-blackout invariant), then pauses perf ONLY around pure harness storage/DOM readback `verifyFn`.
 */
export async function settleRun2EmbarkAndVerify<T>(
  page: CdpPage,
  embarkReady: boolean,
  verifyFn: () => Promise<T>,
  settleMs = 60,
): Promise<{ readonly result: T; readonly pausedMs: number }> {
  if (embarkReady) {
    await page.waitAnimationFrame();
    await page.waitAnimationFrame();
    if (settleMs > 0) {
      await sleep(settleMs);
    }
  }
  return runWithPerfPaused(page, verifyFn);
}

/**
 * Mirrors `src/scenes/ExploreScene.ts:deriveEmbarkSeed` exact bijective `[1, 0xffffffff]` formula
 * so campaign seed verification never drifts on edge-case seeds or wraparound counts.
 */
export function deriveExpectedEmbarkSeed(baseSeed: number, runsAttempted: number): number {
  const safeBase = Number.isFinite(baseSeed)
    ? (Math.floor(baseSeed) >>> 0) || 1
    : DEFAULT_CAMPAIGN_SEED;
  const safeRuns =
    Number.isFinite(runsAttempted) && runsAttempted > 0 ? Math.floor(runsAttempted) : 0;
  if (safeRuns === 0) {
    return safeBase;
  }
  const span = 0xffffffff;
  const baseOffset = (safeBase - 1) % span;
  const runOffset = safeRuns % span;
  return 1 + ((baseOffset + runOffset) % span);
}

/**
 * Mirrors `ExploreScene` post-F5 Base Camp reload (`src/scenes/ExploreScene.ts` `create`) + Run 2
 * `launchHubRun` embark (`src/scenes/ExploreScene.ts` `launchHubRun`):
 * `await page.reload()` constructs the post-reload `runState` strictly from `browserModes` with NO
 * `prevState`, so pre-F5 `shadowRun1` mode flags must NEVER be forwarded into Run 2 (otherwise
 * `?legacy=1` inherits all 11 mature flags from `shadowRun1` via empty `explicitOverrides`).
 */
export function buildPostF5Run2Shadow(
  seed: number,
  floors: number,
  meta: MetaProgress | null,
  browserModes: BrowserRunModeFlags,
): RunState {
  return createShadowRunFromMeta(seed, floors, meta, {
    browserModes,
  });
}

export function buildExpectedPreRunBaseline(
  metaBefore: MetaProgress | null,
  starterSpeciesIds: readonly string[],
): RunPreRunBaseline {
  const unboundStarterIds: string[] = [];
  for (const id of starterSpeciesIds) {
    if ((metaBefore?.codex.entries[id]?.pactedCount ?? 0) === 0 && !unboundStarterIds.includes(id)) {
      unboundStarterIds.push(id);
    }
  }
  return {
    bestFloor: metaBefore?.bestFloor ?? 0,
    unlockedRelicIds: [...(metaBefore?.unlockedRelicIds ?? [])],
    unboundStarterIds,
  };
}

export function validateRunPreRunBaseline(
  savedBaseline: RunPreRunBaseline | undefined,
  expected: RunPreRunBaseline,
  context: string,
): readonly string[] {
  const errors: string[] = [];
  if (savedBaseline === undefined) {
    errors.push(
      `[${context}] savedRun.preRunBaseline is missing (expected bestFloor=${expected.bestFloor}, unboundStarterIds=[${expected.unboundStarterIds.join(',')}])`,
    );
    return errors;
  }
  if (savedBaseline.bestFloor !== expected.bestFloor) {
    errors.push(
      `[${context}] savedRun.preRunBaseline.bestFloor=${savedBaseline.bestFloor} !== expected ${expected.bestFloor}`,
    );
  }
  if (!stringSetsEqual(savedBaseline.unlockedRelicIds, expected.unlockedRelicIds)) {
    errors.push(
      `[${context}] savedRun.preRunBaseline.unlockedRelicIds=[${savedBaseline.unlockedRelicIds.join(',')}] !== expected [${expected.unlockedRelicIds.join(',')}]`,
    );
  }
  if (!stringSetsEqual(savedBaseline.unboundStarterIds, expected.unboundStarterIds)) {
    errors.push(
      `[${context}] savedRun.preRunBaseline.unboundStarterIds=[${savedBaseline.unboundStarterIds.join(',')}] !== expected [${expected.unboundStarterIds.join(',')}]`,
    );
  }
  return errors;
}

export function validatePostReloadRunSave(params: {
  readonly preReloadSavedAt: number | null;
  readonly clickedSavePill: boolean;
  readonly postReloadSave: LoadResult<RunSavePayload>;
  readonly expectedBaseline: RunPreRunBaseline;
  readonly context: string;
}): {
  readonly postReloadSaveRewritten: boolean;
  readonly postReloadBaselinePresent: boolean;
  readonly preRunUnboundStarterIds: readonly string[];
  readonly errors: readonly string[];
} {
  const { preReloadSavedAt, clickedSavePill, postReloadSave, expectedBaseline, context } = params;
  const errors: string[] = [];

  if (!clickedSavePill) {
    errors.push(`[${context}] Failed to click .nc-save-pill after F5 reload to rewrite ${RUN_STORAGE_KEY}`);
  }
  if (postReloadSave.status !== 'ok') {
    errors.push(
      `[${context}] loadRunSave after F5 failed: status=${postReloadSave.status}${postReloadSave.status === 'corrupted' ? ` (${postReloadSave.reason})` : ''}`,
    );
    return {
      postReloadSaveRewritten: false,
      postReloadBaselinePresent: false,
      preRunUnboundStarterIds: [],
      errors,
    };
  }

  if (preReloadSavedAt === null) {
    errors.push(
      `[${context}] Cannot verify post-F5 ${RUN_STORAGE_KEY} rewrite without a valid pre-F5 savedAt timestamp`,
    );
    return {
      postReloadSaveRewritten: false,
      postReloadBaselinePresent: false,
      preRunUnboundStarterIds: [],
      errors,
    };
  }

  const postReloadSaveRewritten =
    clickedSavePill && postReloadSave.data.savedAt > preReloadSavedAt;
  if (!postReloadSaveRewritten) {
    if (clickedSavePill) {
      errors.push(
        `[${context}] Post-F5 .nc-save-pill click did not rewrite ${RUN_STORAGE_KEY} (postReload savedAt=${postReloadSave.data.savedAt} <= preReload savedAt=${preReloadSavedAt})`,
      );
    }
    return {
      postReloadSaveRewritten: false,
      postReloadBaselinePresent: false,
      preRunUnboundStarterIds: [],
      errors,
    };
  }

  const postReloadBaselinePresent = postReloadSave.data.preRunBaseline !== undefined;
  const preRunUnboundStarterIds = [
    ...(postReloadSave.data.preRunBaseline?.unboundStarterIds ?? []),
  ];
  errors.push(
    ...validateRunPreRunBaseline(
      postReloadSave.data.preRunBaseline,
      expectedBaseline,
      `${context}/postF5`,
    ),
  );
  return {
    postReloadSaveRewritten: true,
    postReloadBaselinePresent,
    preRunUnboundStarterIds,
    errors,
  };
}

export function validateSettlementUnlockContracts(params: {
  readonly settlement: SettlementSnapshot;
  readonly metaBefore: MetaProgress | null;
  readonly metaAfter: MetaSavePayload;
  readonly outcome: 'victory' | 'gameover';
  readonly context: string;
}): { readonly lastRunUnlockIds: readonly string[]; readonly errors: readonly string[] } {
  const { settlement, metaBefore, metaAfter, outcome, context } = params;
  const errors: string[] = [];
  const lastRunUnlockIds = metaAfter.lastRunUnlocks.map((u) => u.id);

  if (metaAfter.lastRunUnlocks.length > 0) {
    if (!settlement.unlockBannerVisible) {
      errors.push(
        `[${context}] meta.lastRunUnlocks=[${lastRunUnlockIds.join(',')}] is non-empty, but .nc-settlement-unlock-banner is NOT visible`,
      );
    } else {
      if (!settlement.unlockBannerDing) {
        errors.push(
          `[${context}] meta.lastRunUnlocks=[${lastRunUnlockIds.join(',')}] is non-empty, but .nc-settlement-unlock-banner data-ding !== "true"`,
        );
      }
      if (!settlement.unlockBannerText.includes('解锁据点新内容')) {
        errors.push(
          `[${context}] .nc-settlement-unlock-banner text "${settlement.unlockBannerText}" missing expected "解锁据点新内容" for lastRunUnlocks=[${lastRunUnlockIds.join(',')}]`,
        );
      }
      for (const title of metaAfter.lastRunUnlocks.slice(0, 3).map((u) => u.title)) {
        if (!settlement.unlockBannerText.includes(title)) {
          errors.push(
            `[${context}] .nc-settlement-unlock-banner text "${settlement.unlockBannerText}" missing expected unlock title "${title}"`,
          );
        }
      }
    }
  } else if (settlement.unlockBannerVisible && !settlement.unlockBannerDing) {
    errors.push(`[${context}] .nc-settlement-unlock-banner visible but data-ding !== "true"`);
  }

  const beforeEval = evaluateMetaProgress(metaBefore, CONTENT_PACK);
  const afterEval = evaluateMetaProgress(metaAfter, CONTENT_PACK);
  const beforeRuleSet = new Set(beforeEval.unlockedRuleIds);
  const expectedCrossedRuleIds = afterEval.unlockedRuleIds.filter((id) => !beforeRuleSet.has(id));
  const reportedMissingRuleIds = new Set<string>();
  for (const ruleId of expectedCrossedRuleIds) {
    if (!lastRunUnlockIds.includes(ruleId)) {
      reportedMissingRuleIds.add(ruleId);
      errors.push(
        `[${context}] newly crossed unlock milestone "${ruleId}" is missing from meta.lastRunUnlocks=[${lastRunUnlockIds.join(',')}]`,
      );
    }
  }

  for (const unlockId of lastRunUnlockIds) {
    if (beforeRuleSet.has(unlockId)) {
      errors.push(
        `[${context}] meta.lastRunUnlocks spuriously re-emitted already-unlocked milestone "${unlockId}"`,
      );
    }
  }

  const prevRunsCompleted = metaBefore?.runsCompleted ?? 0;
  const expectedRunsCompleted = prevRunsCompleted + (outcome === 'victory' ? 1 : 0);
  if (metaAfter.runsCompleted !== expectedRunsCompleted) {
    errors.push(
      `[${context}] meta.runsCompleted=${metaAfter.runsCompleted} !== expected ${expectedRunsCompleted} (before=${prevRunsCompleted}, outcome=${outcome})`,
    );
  }

  // Explicit flagship milestone guards (deduplicated against expectedCrossedRuleIds;
  // thresholds follow CONTENT_PACK.unlockRules so future @mon-content adjustments stay synced).
  const resolveCodexBoundTarget = (ruleId: string, fallback: number): number => {
    const rule = CONTENT_PACK.unlockRules?.find((r) => r.id === ruleId);
    return rule?.condition.kind === 'codex_bound_count' ? rule.condition.count : fallback;
  };
  const steleThreshold = resolveCodexBoundTarget('starter_seal_stele', 4);
  const lanternThreshold = resolveCodexBoundTarget('relic_start_night_lantern', 6);
  const prevCodexCount = metaBefore?.codex.pactedSpeciesCount ?? 0;
  if (
    prevCodexCount < steleThreshold &&
    metaAfter.codex.pactedSpeciesCount >= steleThreshold &&
    !lastRunUnlockIds.includes('starter_seal_stele') &&
    !reportedMissingRuleIds.has('starter_seal_stele')
  ) {
    errors.push(
      `[${context}] codex crossed ${steleThreshold} (${prevCodexCount} -> ${metaAfter.codex.pactedSpeciesCount}) but "starter_seal_stele" is missing from meta.lastRunUnlocks=[${lastRunUnlockIds.join(',')}]`,
    );
  }
  if (
    prevCodexCount < lanternThreshold &&
    metaAfter.codex.pactedSpeciesCount >= lanternThreshold &&
    !lastRunUnlockIds.includes('relic_start_night_lantern') &&
    !reportedMissingRuleIds.has('relic_start_night_lantern')
  ) {
    errors.push(
      `[${context}] codex crossed ${lanternThreshold} (${prevCodexCount} -> ${metaAfter.codex.pactedSpeciesCount}) but "relic_start_night_lantern" is missing from meta.lastRunUnlocks=[${lastRunUnlockIds.join(',')}]`,
    );
  }
  if (
    prevRunsCompleted === 0 &&
    outcome === 'victory' &&
    metaAfter.runsCompleted >= 1 &&
    !lastRunUnlockIds.includes('difficulty_abyssal') &&
    !reportedMissingRuleIds.has('difficulty_abyssal')
  ) {
    errors.push(
      `[${context}] runsCompleted crossed 0 -> ${metaAfter.runsCompleted} on victory but "difficulty_abyssal" is missing from meta.lastRunUnlocks=[${lastRunUnlockIds.join(',')}]`,
    );
  }

  return { lastRunUnlockIds, errors };
}

export function validateBaseCampHarvestPersistence(params: {
  readonly initialHarvestSummaryText: string;
  readonly afterF5HarvestSummaryText: string | null;
  readonly expectedRelicsCollected: number;
  readonly expectedCodexBoundBefore?: number;
  readonly metaBeforeF5: MetaSavePayload | null;
  readonly metaAfterF5: MetaSavePayload | null;
  readonly context: string;
}): readonly string[] {
  const {
    initialHarvestSummaryText,
    afterF5HarvestSummaryText,
    expectedRelicsCollected,
    expectedCodexBoundBefore,
    metaBeforeF5,
    metaAfterF5,
    context,
  } = params;
  const errors: string[] = [];
  const trimmedInitial = initialHarvestSummaryText.trim();
  const trimmedAfterF5 = afterF5HarvestSummaryText?.trim() ?? null;
  const expectedRelicsFragment = `遗物 ${expectedRelicsCollected} 件`;

  if (trimmedInitial.length === 0) {
    errors.push(`[${context}] initial Base Camp harvestSummaryText is empty`);
  } else if (!trimmedInitial.includes(expectedRelicsFragment)) {
    errors.push(
      `[${context}] initial Base Camp harvestSummaryText "${initialHarvestSummaryText}" missing expected "${expectedRelicsFragment}"`,
    );
  }
  if (
    trimmedAfterF5 !== null &&
    (trimmedInitial.length === 0 || trimmedInitial !== trimmedAfterF5)
  ) {
    errors.push(
      `[${context}] Base Camp harvestSummaryText mutated across F5: before="${initialHarvestSummaryText}" vs after="${String(afterF5HarvestSummaryText)}"`,
    );
  }
  if (metaBeforeF5 !== null) {
    if (metaBeforeF5.lastRunSummary?.relicsCollected !== expectedRelicsCollected) {
      errors.push(
        `[${context}] metaBeforeF5.lastRunSummary.relicsCollected=${String(metaBeforeF5.lastRunSummary?.relicsCollected)} !== expected ${expectedRelicsCollected}`,
      );
    }
    if (typeof metaBeforeF5.lastRunSummary?.codexBoundBefore !== 'number') {
      errors.push(`[${context}] metaBeforeF5.lastRunSummary.codexBoundBefore is missing`);
    } else if (
      expectedCodexBoundBefore !== undefined &&
      metaBeforeF5.lastRunSummary.codexBoundBefore !== expectedCodexBoundBefore
    ) {
      errors.push(
        `[${context}] metaBeforeF5.lastRunSummary.codexBoundBefore=${metaBeforeF5.lastRunSummary.codexBoundBefore} !== expected ${expectedCodexBoundBefore}`,
      );
    }
  }
  if (metaAfterF5 !== null) {
    if (metaAfterF5.lastRunSummary?.relicsCollected !== expectedRelicsCollected) {
      errors.push(
        `[${context}] metaAfterF5.lastRunSummary.relicsCollected=${String(metaAfterF5.lastRunSummary?.relicsCollected)} !== expected ${expectedRelicsCollected}`,
      );
    }
    if (typeof metaAfterF5.lastRunSummary?.codexBoundBefore !== 'number') {
      errors.push(`[${context}] metaAfterF5.lastRunSummary.codexBoundBefore is missing`);
    } else if (
      expectedCodexBoundBefore !== undefined &&
      metaAfterF5.lastRunSummary.codexBoundBefore !== expectedCodexBoundBefore
    ) {
      errors.push(
        `[${context}] metaAfterF5.lastRunSummary.codexBoundBefore=${metaAfterF5.lastRunSummary.codexBoundBefore} !== expected ${expectedCodexBoundBefore}`,
      );
    }
  }
  if (
    metaBeforeF5 !== null &&
    metaAfterF5 !== null &&
    metaBeforeF5.lastRunSummary?.codexBoundBefore !== metaAfterF5.lastRunSummary?.codexBoundBefore
  ) {
    errors.push(
      `[${context}] meta.lastRunSummary.codexBoundBefore mutated across F5: before=${String(metaBeforeF5.lastRunSummary?.codexBoundBefore)} vs after=${String(metaAfterF5.lastRunSummary?.codexBoundBefore)}`,
    );
  }
  return errors;
}

export type BaseCampSquadEditPlan =
  | {
      readonly kind: 'quick_swap';
      readonly newStarterId: string;
      readonly oldSlot3Id: string;
      readonly disabled: boolean;
      readonly actionHintText: string;
    }
  | {
      readonly kind: 'replace_via_remove';
      readonly newStarterId: string;
      readonly oldSlot3Id: string;
    }
  | {
      readonly kind: 'add';
      readonly newStarterId: string;
    }
  | {
      readonly kind: 'promote_slot2';
      readonly slot2Id: string;
    }
  | {
      readonly kind: 'none';
    };

export function chooseBaseCampSquadEditPlan(
  snap: Pick<BaseCampSnapshot, 'squadSpeciesIds' | 'rosterUnlockedCards'>,
): BaseCampSquadEditPlan {
  const candidate =
    snap.squadSpeciesIds.length >= 3
      ? (snap.rosterUnlockedCards.find((c) => c.quickSwap) ?? snap.rosterUnlockedCards[0])
      : snap.rosterUnlockedCards[0];
  if (candidate !== undefined) {
    if (snap.squadSpeciesIds.length >= 3) {
      const oldSlot3Id = snap.squadSpeciesIds[2]!;
      if (candidate.quickSwap) {
        return {
          kind: 'quick_swap',
          newStarterId: candidate.speciesId,
          oldSlot3Id,
          disabled: candidate.disabled,
          actionHintText: candidate.actionHintText,
        };
      }
      return {
        kind: 'replace_via_remove',
        newStarterId: candidate.speciesId,
        oldSlot3Id,
      };
    }
    return {
      kind: 'add',
      newStarterId: candidate.speciesId,
    };
  }
  if (snap.squadSpeciesIds.length >= 2) {
    return {
      kind: 'promote_slot2',
      slot2Id: snap.squadSpeciesIds[1]!,
    };
  }
  return { kind: 'none' };
}

async function verifySettlementAndStorage(
  page: CdpPage,
  expectedOutcome: 'victory' | 'gameover',
  expectedRunsAttempted: number,
  metaBefore: MetaProgress | null,
  context: string,
): Promise<CampaignSettlementStorageCheck> {
  const errors: string[] = [];
  const settlement = await waitForSettlementSettled(page, 4000);
  if (!settlement.open) {
    errors.push(`[${context}] .nc-settlement-backdrop did not open`);
  }
  if (settlement.outcome !== expectedOutcome) {
    errors.push(
      `[${context}] settlement outcome="${String(settlement.outcome)}" !== expected "${expectedOutcome}"`,
    );
  }
  if (settlement.unrevealedCardCount > 0) {
    errors.push(
      `[${context}] ${settlement.unrevealedCardCount} settlement card(s) remained [data-revealed="false"] after 4000ms`,
    );
  }

  const slots = await readBrowserStorageSlots(page);
  const runSlotCleared = slots.runRaw === null;
  if (!runSlotCleared) {
    errors.push(`[${context}] expected localStorage['${RUN_STORAGE_KEY}'] === null after settlement`);
  }

  const mem = createMemoryStorage(slots);
  const metaRes = loadMetaSave(mem, { content: CONTENT_PACK });
  let runsAttempted: number | null = null;
  let runsCompleted: number | null = null;
  let codexPactedCount: number | null = null;
  let lastRunSummaryPresent = false;
  let lastRunUnlockIds: readonly string[] = [];

  if (metaRes.status !== 'ok') {
    errors.push(
      `[${context}] loadMetaSave failed: status=${metaRes.status}${metaRes.status === 'corrupted' ? ` (${metaRes.reason})` : ''}`,
    );
    if (settlement.unlockBannerVisible && !settlement.unlockBannerDing) {
      errors.push(`[${context}] .nc-settlement-unlock-banner visible but data-ding !== "true"`);
    }
  } else {
    runsAttempted = metaRes.data.runsAttempted;
    runsCompleted = metaRes.data.runsCompleted;
    codexPactedCount = metaRes.data.codex.pactedSpeciesCount;
    lastRunSummaryPresent = metaRes.data.lastRunSummary !== null;

    if (metaRes.data.runsAttempted !== expectedRunsAttempted) {
      errors.push(
        `[${context}] meta.runsAttempted=${metaRes.data.runsAttempted} !== expected ${expectedRunsAttempted}`,
      );
    }
    if (metaRes.data.lastRunSummary === null) {
      errors.push(`[${context}] expected meta.lastRunSummary !== null after settlement`);
    } else if (metaRes.data.lastRunSummary.outcome !== expectedOutcome) {
      errors.push(
        `[${context}] meta.lastRunSummary.outcome="${metaRes.data.lastRunSummary.outcome}" !== expected "${expectedOutcome}"`,
      );
    }

    const unlockCheck = validateSettlementUnlockContracts({
      settlement,
      metaBefore,
      metaAfter: metaRes.data,
      outcome: expectedOutcome,
      context,
    });
    lastRunUnlockIds = unlockCheck.lastRunUnlockIds;
    errors.push(...unlockCheck.errors);
  }

  return {
    passed: errors.length === 0,
    settlementOpen: settlement.open,
    settlementOutcome: settlement.outcome,
    settlementTitle: settlement.title,
    unrevealedCardCount: settlement.unrevealedCardCount,
    revealedCardCount: settlement.revealedCardCount,
    unlockBannerVisible: settlement.unlockBannerVisible,
    unlockBannerDing: settlement.unlockBannerDing,
    lastRunUnlockIds,
    runSlotCleared,
    metaStatus: metaRes.status,
    runsAttempted,
    runsCompleted,
    codexPactedCount,
    lastRunSummaryPresent,
    errors,
  };
}

export interface PreReloadSaveReadResult {
  readonly save: LoadResult<RunSavePayload>;
  readonly pausedMs: number;
}

/**
 * Reads the persisted run save before mid-run F5 without polluting pre-reload gameplay telemetry:
 * - On `explore_checkpoint`, `ExploreScene.scheduleDebouncedRunSave()` flushes after 350ms, so we
 *   first wait UNPAUSED for debounce settle + 1 paint rAF (keeping real `saveRunState()` serialization
 *   and `localStorage.setItem` budgeted under gameplay), then wrap ONLY harness `localStorage` CDP
 *   readback inside `runWithPerfPaused` (with unpaused retry waits if the timer is slightly delayed).
 * - On synchronous save triggers (`battle_exit` / `floor_descend`), performs a single paused
 *   harness storage readback.
 */
export async function readPreReloadSaveForMidRunF5(options: {
  readonly page: Pick<CdpPage, 'waitAnimationFrame'> & Partial<CdpPage>;
  readonly trigger: 'battle_exit' | 'floor_descend' | 'explore_checkpoint';
  readonly expectedHash: string;
  readonly debounceSettleMs?: number;
  readonly retryIntervalMs?: number;
  readonly timeoutMs?: number;
  readonly now?: () => number;
  readonly waitDebounceSettle?: (ms: number) => Promise<void>;
  readonly waitRetryUnpaused?: (ms: number) => Promise<void>;
  readonly runStorageReadPaused?: (
    fn: () => Promise<LoadResult<RunSavePayload>>,
  ) => Promise<{ readonly result: LoadResult<RunSavePayload>; readonly pausedMs: number }>;
  readonly readStorageOnce?: () => Promise<LoadResult<RunSavePayload>>;
  readonly hashState?: (state: RunSavePayload['state']) => string;
}): Promise<PreReloadSaveReadResult> {
  const now = options.now ?? (() => Date.now());
  const debounceSettleMs = options.debounceSettleMs ?? 450;
  const retryIntervalMs = options.retryIntervalMs ?? 50;
  const timeoutMs = options.timeoutMs ?? 2000;
  const waitDebounceSettle = options.waitDebounceSettle ?? ((ms: number) => sleep(ms));
  const waitRetryUnpaused = options.waitRetryUnpaused ?? ((ms: number) => sleep(ms));
  const readStorageOnce =
    options.readStorageOnce ??
    (async () => loadRunSave(createMemoryStorage(await readBrowserStorageSlots(options.page as CdpPage))));
  const runStorageReadPaused =
    options.runStorageReadPaused ??
    ((fn: () => Promise<LoadResult<RunSavePayload>>) =>
      runWithPerfPaused(options.page as CdpPage, fn));
  const hashState = options.hashState ?? ((state: RunSavePayload['state']) => hashShadow(state));

  if (options.trigger !== 'explore_checkpoint') {
    const { result, pausedMs } = await runStorageReadPaused(readStorageOnce);
    return {
      save: result,
      pausedMs: Math.max(0, pausedMs),
    };
  }

  await waitDebounceSettle(debounceSettleMs);
  await options.page.waitAnimationFrame();

  const deadline = now() + timeoutMs;
  const maxAttempts = Math.max(1, Math.ceil(timeoutMs / Math.max(1, retryIntervalMs)));
  let totalPausedMs = 0;
  let lastSave: LoadResult<RunSavePayload> = { status: 'empty', reason: 'not_found' };
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const { result, pausedMs } = await runStorageReadPaused(readStorageOnce);
    totalPausedMs += Math.max(0, pausedMs);
    lastSave = result;
    if (result.status === 'ok' && hashState(result.data.state) === options.expectedHash) {
      break;
    }
    if (attempt + 1 >= maxAttempts || now() >= deadline) {
      break;
    }
    await waitRetryUnpaused(retryIntervalMs);
  }
  return {
    save: lastSave,
    pausedMs: totalPausedMs,
  };
}

export interface PostReloadManualSaveCheckResult {
  readonly anchoredPostF5: boolean;
  readonly motionVerification: MotionVerification | null;
  readonly domSync: { readonly dom: DomSnapshot; readonly errors: readonly string[] } | null;
  readonly clickedSavePill: boolean;
  readonly postReloadSave: LoadResult<RunSavePayload>;
  readonly reloadPausedMs: number;
}

/**
 * Anchors `postReload` gameplay telemetry symmetrically (matching Run 1 & standard startup) BEFORE
 * running `waitForDomSync` and verifying `.nc-save-pill` manual save persistence so:
 * 1. A symmetrical pre-settle rAF + `verifyMotionPreset` runs BEFORE `settlePreGameplayReady` ->
 *    `markGameplayReadyAndAnchor`, matching `configureMotionPreset` on Run 1 / `run.ts` (`R28 StrictAudit #2`),
 * 2. Real user-facing post-F5 `waitForDomSync` + `ExploreScene.flushSaveManually()` (clicked via
 *    zero-FSL `dispatchDirectDomClick` + 1 unpaused paint rAF) stay budgeted under `gameplay`,
 * 3. `onPostAnchorPausedMs` reports `reloadReadyPausedMs` immediately after anchoring so any
 *    post-anchor exception never falls back to subtracting unpaused gameplay time, and
 * 4. ONLY pure harness `localStorage` readback polling runs inside `runWithPerfPaused` and is added
 *    to `reloadPausedMs` (`R26 Audit #1 [P1]`).
 */
export async function runPostReloadManualSaveCheck(options: {
  readonly page: Pick<CdpPage, 'evaluate' | 'waitAnimationFrame'>;
  readonly reloadWallStart: number;
  readonly preReloadSavedAt: number | null;
  readonly preset?: MotionPreset;
  readonly now?: () => number;
  readonly verifyPostReloadMotion?: () => Promise<MotionVerification>;
  readonly onPostAnchorPausedMs?: (pausedMs: number) => void;
  readonly settlePreGameplay?: () => Promise<void>;
  readonly anchorGameplay?: () => Promise<boolean>;
  readonly verifyDomSynced?: () => Promise<{
    readonly dom: DomSnapshot;
    readonly errors: readonly string[];
  }>;
  readonly waitTickGap?: () => Promise<void>;
  readonly clickSavePillDirect?: () => Promise<boolean>;
  readonly runStoragePollPaused?: (
    fn: () => Promise<LoadResult<RunSavePayload>>,
  ) => Promise<{ readonly result: LoadResult<RunSavePayload>; readonly pausedMs: number }>;
  readonly pollStorageAfterClick?: () => Promise<LoadResult<RunSavePayload>>;
  readonly readStorageOnce?: () => Promise<LoadResult<RunSavePayload>>;
}): Promise<PostReloadManualSaveCheckResult> {
  const now = options.now ?? (() => Date.now());
  const settlePreGameplay =
    options.settlePreGameplay ?? (() => settlePreGameplayReady(options.page));
  const anchorGameplay =
    options.anchorGameplay ?? (() => markGameplayReadyAndAnchor(options.page as CdpPage));
  const verifyPostReloadMotion =
    options.verifyPostReloadMotion ??
    (options.preset !== undefined
      ? () => verifyMotionPreset(options.page as CdpPage, options.preset!)
      : null);
  const waitTickGap = options.waitTickGap ?? (() => sleep(10));
  const clickSavePillDirect =
    options.clickSavePillDirect ?? (() => dispatchDirectDomClick(options.page, '.nc-save-pill'));
  const readStorageOnce =
    options.readStorageOnce ??
    (async () => loadRunSave(createMemoryStorage(await readBrowserStorageSlots(options.page as CdpPage))));
  const pollStorageAfterClick =
    options.pollStorageAfterClick ??
    (() =>
      pollUntil(
        readStorageOnce,
        (res) =>
          res.status === 'ok' &&
          options.preReloadSavedAt !== null &&
          res.data.savedAt > options.preReloadSavedAt,
        1500,
        20,
      ));
  const runStoragePollPaused =
    options.runStoragePollPaused ??
    ((fn: () => Promise<LoadResult<RunSavePayload>>) =>
      runWithPerfPaused(options.page as CdpPage, fn));

  // Match Run 1 / standard startup (`configureMotionPreset`): 1 symmetrical pre-settle rAF
  // + motion preset rehydration check BEFORE settlePreGameplayReady -> markGameplayReadyAndAnchor.
  await options.page.waitAnimationFrame();
  const motionVerification =
    verifyPostReloadMotion !== null ? await verifyPostReloadMotion() : null;

  await settlePreGameplay();
  const anchoredPostF5 = await anchorGameplay();
  const reloadReadyPausedMs = Math.max(0, now() - options.reloadWallStart);
  options.onPostAnchorPausedMs?.(reloadReadyPausedMs);

  // Verify resumed DOM parity AFTER anchoring post-F5 gameplay (symmetrical with Run 1 / standard startup).
  const domSync = options.verifyDomSynced !== undefined ? await options.verifyDomSynced() : null;

  // Keep user-facing `ExploreScene.flushSaveManually()` + its paint rAF unpaused inside gameplay
  // using zero-FSL direct DOM click (no `scrollIntoView` / `getBoundingClientRect`).
  await waitTickGap();
  const clickedSavePill = await clickSavePillDirect();
  if (clickedSavePill) {
    await options.page.waitAnimationFrame();
  }

  // Pause perf recording strictly around harness-only `localStorage` readback polling.
  // Skip the 1500ms poll when `preReloadSavedAt === null` since the `savedAt > preReloadSavedAt`
  // predicate can never become true.
  const { result: postReloadSave, pausedMs: storagePollPausedMs } = await runStoragePollPaused(
    () =>
      clickedSavePill && options.preReloadSavedAt !== null
        ? pollStorageAfterClick()
        : readStorageOnce(),
  );
  return {
    anchoredPostF5,
    motionVerification,
    domSync,
    clickedSavePill,
    postReloadSave,
    reloadPausedMs: reloadReadyPausedMs + Math.max(0, storagePollPausedMs),
  };
}

/**
 * Executes a real-browser persistent 2-run campaign on ONE `CdpPage` starting from clean `localStorage`:
 * Run 1 (seed 20261128) -> Settlement -> [B] Base Camp -> Loadout Edit -> F5 Reload in Base Camp ->
 * [Enter] Embark Run 2 (seed 20261129) -> Mid-Run F5 Resume -> Run 2 Completion -> Settlement.
 */
export function resolveCampaignMeasuredHz(
  ...runs: ReadonlyArray<
    | (Pick<PlaythroughSummary, 'framePacing' | 'reloadSegments'> &
        Partial<Pick<PlaythroughSummary, 'battleEntries'>>)
    | null
    | undefined
  >
): number | null {
  const positiveHz: number[] = [];
  const pushPositive = (hz: number | undefined): void => {
    if (typeof hz === 'number' && Number.isFinite(hz) && hz > 0) {
      positiveHz.push(hz);
    }
  };
  for (const run of runs) {
    if (run == null) continue;
    pushPositive(resolveEffectiveMeasuredHz(run.framePacing));
    if (run.reloadSegments !== undefined) {
      pushPositive(resolveEffectiveMeasuredHz(run.reloadSegments.preReload));
      pushPositive(resolveEffectiveMeasuredHz(run.reloadSegments.postReload));
    }
    for (const entry of run.battleEntries ?? []) {
      pushPositive(
        resolveEffectiveMeasuredHz({
          medianMs: entry.segmentMedianMs,
          effectiveHz: entry.segmentEffectiveHz,
        }),
      );
      if (
        entry.frameCount >= MIN_BATTLE_ENTRY_FRAMES_FOR_OWN_HZ &&
        effectiveHzFromMedianMs(entry.medianMs) > 0
      ) {
        pushPositive(
          resolveEffectiveMeasuredHz({ medianMs: entry.medianMs, effectiveHz: entry.effectiveHz }),
        );
      }
    }
  }
  return positiveHz.length > 0 ? Math.min(...positiveHz) : null;
}

export const BASECAMP_SUBMODAL_SPECS = [
  { key: 'KeyC', selector: '.nc-codex-modal', checkpoint: 'basecamp-codex' },
  { key: 'KeyH', selector: '.nc-chronicle-card', checkpoint: 'basecamp-chronicle' },
] as const;

export interface BaseCampSubModalPerfMetric {
  readonly checkpoint: string;
  readonly selector: string;
  readonly openWallMs: number;
  readonly firstRafMs: number;
  readonly keyAnchored: boolean;
  readonly rafMeasured: boolean;
  readonly longTasksSupported: boolean;
  readonly longTasksCount: number;
  readonly longTasksMaxMs: number;
}

export interface BaseCampSubModalInspectionResult {
  readonly openedSelectors: readonly string[];
  readonly samplesByCheckpoint: ReadonlyArray<{
    readonly checkpoint: string;
    readonly samples: readonly UiLayoutOverflowSample[];
  }>;
  readonly perfMetrics?: readonly BaseCampSubModalPerfMetric[];
  readonly errors: readonly string[];
}

export function parseBaseCampSubModalPerfSample(
  checkpoint: string,
  selector: string,
  raw: unknown,
): BaseCampSubModalPerfMetric | null {
  if (raw === null || typeof raw !== 'object') {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const openWallMs = obj.openWallMs;
  const firstRafMs = obj.firstRafMs;
  const keyAnchored = obj.keyAnchored;
  const rafMeasured = obj.rafMeasured;
  const longTasksSupported = obj.longTasksSupported;
  const longTasksCount = obj.longTasksCount;
  const longTasksMaxMs = obj.longTasksMaxMs;
  if (
    typeof openWallMs !== 'number' ||
    !Number.isFinite(openWallMs) ||
    openWallMs < 0 ||
    typeof firstRafMs !== 'number' ||
    !Number.isFinite(firstRafMs) ||
    firstRafMs < 0 ||
    typeof keyAnchored !== 'boolean' ||
    typeof rafMeasured !== 'boolean' ||
    typeof longTasksSupported !== 'boolean' ||
    typeof longTasksCount !== 'number' ||
    !Number.isInteger(longTasksCount) ||
    longTasksCount < 0 ||
    typeof longTasksMaxMs !== 'number' ||
    !Number.isFinite(longTasksMaxMs) ||
    longTasksMaxMs < 0 ||
    (!longTasksSupported && (longTasksCount > 0 || longTasksMaxMs > 0)) ||
    (longTasksCount === 0 && longTasksMaxMs > 0) ||
    (longTasksCount > 0 && longTasksMaxMs <= 0)
  ) {
    return null;
  }
  const round2 = (v: number): number => Math.round(v * 100) / 100;
  return {
    checkpoint,
    selector,
    openWallMs: round2(openWallMs),
    firstRafMs: round2(firstRafMs),
    keyAnchored,
    rafMeasured,
    longTasksSupported,
    longTasksCount,
    longTasksMaxMs: round2(longTasksMaxMs),
  };
}

/**
 * Pure-presentation `shots=ON`-only Base Camp sub-modal inspection pass (`[C]` Codex `.nc-codex-modal`
 * and `[H]` Chronicle `.nc-chronicle-card`), bringing live modal coverage to 11/11 overlays without
 * mutating meta/run state and capturing isolated cold-open latency/LongTask metrics.
 * Always restores clean closed state (`Escape` + blur) and cleans up perf observers in `finally`.
 */
export async function inspectBaseCampSubModals(
  page: CdpPage,
  label: string,
  options?: {
    readonly timeoutMs?: number;
    readonly includeLayoutCheck?: boolean;
    readonly maxFirstRafMs?: number;
  },
): Promise<BaseCampSubModalInspectionResult> {
  const includeLayoutCheck = options?.includeLayoutCheck ?? true;
  const timeoutMs =
    typeof options?.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : 1500;
  const maxFirstRafMs =
    typeof options?.maxFirstRafMs === 'number' &&
    Number.isFinite(options.maxFirstRafMs) &&
    options.maxFirstRafMs > 0
      ? options.maxFirstRafMs
      : 50;
  const openedSelectors: string[] = [];
  const samplesByCheckpoint: Array<{
    readonly checkpoint: string;
    readonly samples: readonly UiLayoutOverflowSample[];
  }> = [];
  const perfMetrics: BaseCampSubModalPerfMetric[] = [];
  const errors: string[] = [];

  const isVisible = async (selector: string): Promise<boolean> =>
    page.evaluate<boolean>(
      `(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        return Boolean(el && !el.hidden && !(typeof el.closest === 'function' && el.closest('[hidden]')));
      })()`,
    );

  const waitForVisibility = async (selector: string, wantVisible: boolean): Promise<boolean> => {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      if ((await isVisible(selector)) === wantVisible) {
        return true;
      }
      if (Date.now() >= deadline) {
        return false;
      }
      await sleep(20);
    }
  };

  const blurActive = async (): Promise<void> => {
    await page.evaluate<void>(
      `(() => {
        const active = document.activeElement;
        if (active && typeof active.blur === 'function') active.blur();
      })()`,
    );
  };

  const cleanupSubModalPerfProbe = async (): Promise<void> => {
    try {
      await page.evaluate<void>(
        `(() => {
          const prev = window.__ncSubModalPerf;
          if (prev && typeof prev.cleanup === 'function') prev.cleanup();
        })()`,
      );
    } catch {
      // Ignore cleanup errors on closed/navigating page
    }
  };

  const startSubModalPerfProbe = async (selector: string, keyCode: string): Promise<void> => {
    await page.evaluate<void>(
      `(() => {
        const prev = window.__ncSubModalPerf;
        if (prev && typeof prev.cleanup === 'function') prev.cleanup();
        const targetSel = ${JSON.stringify(selector)};
        const expectedKey = ${JSON.stringify(keyCode)};
        const armedAtTs = performance.now();
        const isTargetVisible = () => {
          if (typeof document === 'undefined' || typeof document.querySelector !== 'function') {
            return false;
          }
          const el = document.querySelector(targetSel);
          return Boolean(
            el && !el.hidden && !(typeof el.closest === 'function' && el.closest('[hidden]')),
          );
        };
        const state = {
          armedAtTs,
          expectedKey,
          keyAnchorTs: null,
          visibleAtMs: null,
          firstRafMs: null,
          rafId: null,
          obs: null,
          mutObs: null,
          disposed: false,
          longTasksSupported: false,
          hasCorruptLongTask: false,
          rawEntries: [],
          getAnchorTs() {
            return typeof state.keyAnchorTs === 'number' &&
              Number.isFinite(state.keyAnchorTs) &&
              state.keyAnchorTs >= state.armedAtTs
              ? state.keyAnchorTs
              : state.armedAtTs;
          },
          recordEntries(list) {
            if (!Array.isArray(list)) {
              state.hasCorruptLongTask = true;
              return;
            }
            for (let i = 0; i < list.length; i += 1) {
              const e = list[i];
              if (
                !e ||
                typeof e.startTime !== 'number' ||
                typeof e.duration !== 'number' ||
                !Number.isFinite(e.startTime) ||
                !Number.isFinite(e.duration) ||
                e.duration < 0
              ) {
                state.hasCorruptLongTask = true;
                continue;
              }
              if (e.duration === 0) continue;
              state.rawEntries.push({ startTime: e.startTime, duration: e.duration });
            }
          },
          cleanup() {
            state.disposed = true;
            if (state.rafId !== null && typeof cancelAnimationFrame === 'function') {
              try { cancelAnimationFrame(state.rafId); } catch {}
              state.rafId = null;
            }
            if (state.obs !== null) {
              try { state.obs.disconnect(); } catch {}
              state.obs = null;
            }
            if (state.mutObs !== null) {
              try { state.mutObs.disconnect(); } catch {}
              state.mutObs = null;
            }
            if (window.__ncSubModalPerf === state) {
              delete window.__ncSubModalPerf;
            }
          },
        };
        window.__ncSubModalPerf = state;
        if (typeof PerformanceObserver !== 'undefined') {
          try {
            const obs = new PerformanceObserver((entryList) => {
              state.recordEntries(entryList.getEntries());
            });
            obs.observe({ entryTypes: ['longtask'] });
            state.obs = obs;
            state.longTasksSupported = true;
          } catch {
            state.obs = null;
            state.longTasksSupported = false;
          }
        }
        if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
          const root = document.documentElement || document.body;
          if (root) {
            try {
              const mutObs = new MutationObserver(() => {
                if (state.disposed || state.visibleAtMs !== null) return;
                if (isTargetVisible()) {
                  state.visibleAtMs = Math.max(0, performance.now() - state.getAnchorTs());
                  try { mutObs.disconnect(); } catch {}
                  if (state.mutObs === mutObs) state.mutObs = null;
                }
              });
              mutObs.observe(root, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['hidden', 'class', 'style'],
              });
              state.mutObs = mutObs;
            } catch {
              state.mutObs = null;
            }
          }
        }
        if (typeof requestAnimationFrame === 'function') {
          const onRaf = () => {
            state.rafId = null;
            if (state.disposed) return;
            if (typeof document !== 'undefined' && typeof document.querySelector === 'function') {
              if (!isTargetVisible()) {
                state.rafId = requestAnimationFrame(onRaf);
                return;
              }
            }
            const elapsed = Math.max(0, performance.now() - state.getAnchorTs());
            if (state.visibleAtMs === null) {
              state.visibleAtMs = elapsed;
            }
            state.firstRafMs = elapsed;
          };
          state.rafId = requestAnimationFrame(onRaf);
        }
      })()`,
    );
  };

  const endSubModalPerfProbe = async (): Promise<unknown> =>
    page.evaluate<unknown>(
      `(() => {
        const state = window.__ncSubModalPerf;
        if (!state) return null;
        if (state.obs !== null && typeof state.obs.takeRecords === 'function') {
          try { state.recordEntries(state.obs.takeRecords()); } catch {}
        }
        const keyAnchored =
          typeof state.keyAnchorTs === 'number' &&
          Number.isFinite(state.keyAnchorTs) &&
          state.keyAnchorTs >= state.armedAtTs;
        const anchorTs = state.getAnchorTs();
        let longTasksCount = 0;
        let longTasksMaxMs = 0;
        for (let i = 0; i < state.rawEntries.length; i += 1) {
          const e = state.rawEntries[i];
          // Single-threaded Blink WillProcessTask lead is 0.05..16ms (probe.ts:590-594):
          // reject finished pre-keydown tasks (end <= anchorTs) and entries predating the 16ms lead window.
          if (!e || e.startTime + e.duration <= anchorTs || e.startTime < anchorTs - 16) continue;
          longTasksCount += 1;
          if (e.duration > longTasksMaxMs) longTasksMaxMs = e.duration;
        }
        const fallbackElapsedMs = Math.max(0, performance.now() - anchorTs);
        const rafMeasured =
          typeof state.firstRafMs === 'number' && Number.isFinite(state.firstRafMs) && state.firstRafMs >= 0;
        const firstRafMs = rafMeasured
          ? state.firstRafMs
          : typeof state.visibleAtMs === 'number' && Number.isFinite(state.visibleAtMs) && state.visibleAtMs >= 0
            ? state.visibleAtMs
            : fallbackElapsedMs;
        const openWallMs =
          typeof state.visibleAtMs === 'number' && Number.isFinite(state.visibleAtMs) && state.visibleAtMs >= 0
            ? state.visibleAtMs
            : firstRafMs;
        const result = {
          openWallMs,
          firstRafMs,
          keyAnchored,
          rafMeasured,
          longTasksSupported: state.longTasksSupported === true,
          longTasksCount: state.hasCorruptLongTask ? Math.max(1, longTasksCount) : longTasksCount,
          longTasksMaxMs: state.hasCorruptLongTask ? Number.NaN : longTasksMaxMs,
        };
        state.cleanup();
        return result;
      })()`,
    );

  try {
    for (const spec of BASECAMP_SUBMODAL_SPECS) {
      await blurActive();
      // Settle 1 rAF so prior captureShot('basecamp-initial') readback or previous modal Escape teardown
      // finishes cleanly before arming the cold-open perf probe window.
      await page.waitAnimationFrame();
      let opened = false;
      let rawPerf: unknown = null;
      try {
        await startSubModalPerfProbe(spec.selector, spec.key);
        await page.pressKey(spec.key);
        await page.waitAnimationFrame();
        opened = await waitForVisibility(spec.selector, true);
        if (opened) {
          const needsPostOpenRaf = await page.evaluate<boolean>(
            `Boolean(window.__ncSubModalPerf && window.__ncSubModalPerf.firstRafMs === null)`,
          );
          if (needsPostOpenRaf) {
            await page.waitAnimationFrame();
          }
          rawPerf = await endSubModalPerfProbe();
        }
      } finally {
        await cleanupSubModalPerfProbe();
      }
      if (!opened) {
        errors.push(
          `[${label}/${spec.checkpoint}] ${spec.key} failed to open ${spec.selector} within ${timeoutMs}ms`,
        );
        continue;
      }
      const parsedPerf = parseBaseCampSubModalPerfSample(spec.checkpoint, spec.selector, rawPerf);
      if (parsedPerf !== null) {
        perfMetrics.push(parsedPerf);
        if (!parsedPerf.keyAnchored) {
          errors.push(
            `[${label}/${spec.checkpoint}] subModalPerf probe was not keydown-anchored for ${spec.key} (possible CDP IPC skew)`,
          );
        }
        if (!parsedPerf.rafMeasured) {
          errors.push(
            `[${label}/${spec.checkpoint}] subModalPerf probe did not observe a post-open animation frame (rafMeasured=false)`,
          );
        }
        if (!parsedPerf.longTasksSupported) {
          errors.push(
            `[${label}/${spec.checkpoint}] subModalPerf LongTask PerformanceObserver is unsupported (longTasksSupported=false)`,
          );
        }
        if (parsedPerf.longTasksCount > 0) {
          errors.push(
            `[${label}/${spec.checkpoint}] cold-open had ${parsedPerf.longTasksCount} LongTask(s) (max=${parsedPerf.longTasksMaxMs}ms, open=${parsedPerf.openWallMs}ms, firstRaf=${parsedPerf.firstRafMs}ms)`,
          );
        } else if (
          parsedPerf.openWallMs > maxFirstRafMs ||
          parsedPerf.firstRafMs > maxFirstRafMs
        ) {
          errors.push(
            `[${label}/${spec.checkpoint}] cold-open exceeded ${maxFirstRafMs}ms first-paint budget (open=${parsedPerf.openWallMs}ms, firstRaf=${parsedPerf.firstRafMs}ms, LT=0)`,
          );
        }
      } else {
        errors.push(
          `[${label}/${spec.checkpoint}] invalid or missing subModalPerf sample for ${spec.selector}`,
        );
      }
      openedSelectors.push(spec.selector);
      if (includeLayoutCheck) {
        const samples = await readUiLayoutOverflows(page);
        samplesByCheckpoint.push({ checkpoint: spec.checkpoint, samples });
      }
      await page.pressKey('Escape');
      await page.waitAnimationFrame();
      const closed = await waitForVisibility(spec.selector, false);
      if (!closed) {
        errors.push(
          `[${label}/${spec.checkpoint}] Escape failed to close ${spec.selector} within ${timeoutMs}ms`,
        );
        break;
      }
      await blurActive();
    }
  } finally {
    await cleanupSubModalPerfProbe();
    try {
      for (const spec of BASECAMP_SUBMODAL_SPECS) {
        if (await isVisible(spec.selector)) {
          await page.pressKey('Escape');
          await page.waitAnimationFrame();
        }
      }
      await blurActive();
    } catch {
      // Ignore cleanup errors on closed/navigating page
    }
  }

  return {
    openedSelectors,
    samplesByCheckpoint,
    ...(perfMetrics.length > 0 ? { perfMetrics } : {}),
    errors,
  };
}

export interface BaseCampCodexVisualShotResult {
  readonly captured: boolean;
  readonly samples: readonly UiLayoutOverflowSample[];
  readonly errors: readonly string[];
}

/**
 * Pure-presentation `shots=ON`-only visual capture of Base Camp `[C]` Codex (`.nc-codex-modal`),
 * executed strictly AFTER `inspectBaseCampSubModals` cold-open latency measurements and
 * `basecamp-initial` screenshot so cold-open `subModalPerf` stays 100% isolated.
 * Settles `R69-B9C` progressive `24-card -> full-roster` rAF hydration until the mounted
 * `.nc-codex-modal .nc-codex-card` count AND painted `.nc-emblem-tag .nc-canvas-icon` count
 * (`>= cards * 2`, matching `codexModal.ts` `paintCachedCardCanvases()`) both stabilize across 2
 * consecutive rAFs (bounded by `maxHydrateFrames`, defaulting to `32`, or `10` rAF fallback on
 * minimal stubs without card DOM), runs post-hydration layout overflow inspection
 * (`codex_grid_overflow_cue_missing` / `codex_sections_overflow`), captures `basecamp-codex`, and
 * guarantees modal close + blur in `finally`.
 */
export async function captureBaseCampCodexVisualShot(
  page: CdpPage,
  label: string,
  captureShot: (tag: string) => Promise<void>,
  options?: {
    readonly timeoutMs?: number;
    readonly hydrateFrames?: number;
    readonly maxHydrateFrames?: number;
  },
): Promise<BaseCampCodexVisualShotResult> {
  const timeoutMs =
    typeof options?.timeoutMs === 'number' &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? options.timeoutMs
      : 1500;
  const hasExplicitHydrateFrames =
    typeof options?.hydrateFrames === 'number' &&
    Number.isInteger(options.hydrateFrames) &&
    options.hydrateFrames >= 0 &&
    options.hydrateFrames <= 32;
  // Always wait >= 1 post-open veil rAF so `queueGridScrollVeil()` never races layout reads.
  const minHydrateFrames = hasExplicitHydrateFrames ? Math.max(1, options!.hydrateFrames!) : 2;
  const fallbackFixedHydrateFrames = hasExplicitHydrateFrames
    ? Math.max(1, options!.hydrateFrames!)
    : 10;
  const rawMaxHydrate =
    typeof options?.maxHydrateFrames === 'number' &&
    Number.isInteger(options.maxHydrateFrames) &&
    options.maxHydrateFrames >= 2 &&
    options.maxHydrateFrames <= 64
      ? options.maxHydrateFrames
      : 32;
  const maxHydrateFrames = Math.max(minHydrateFrames, rawMaxHydrate);
  const errors: string[] = [];
  let samples: readonly UiLayoutOverflowSample[] = [];
  let captured = false;

  const isCodexVisible = async (): Promise<boolean> =>
    page.evaluate<boolean>(
      `(() => {
        const el = document.querySelector('.nc-codex-modal');
        return Boolean(el && !el.hidden && !(typeof el.closest === 'function' && el.closest('[hidden]')));
      })()`,
    );

  interface CodexHydrationState {
    readonly status: 'missing' | 'stub' | 'ready';
    readonly cards: number;
    readonly paintedEmblems: number | null;
  }

  const readCodexHydrationState = async (): Promise<CodexHydrationState> => {
    const raw = await page.evaluate<unknown>(
      `(() => {
        const modal = document.querySelector('.nc-codex-modal');
        if (!modal || modal.hidden || (typeof modal.closest === 'function' && modal.closest('[hidden]'))) {
          return { status: 'missing' };
        }
        if (typeof modal.querySelectorAll !== 'function') {
          return { status: 'stub' };
        }
        const cards = modal.querySelectorAll('.nc-codex-card').length;
        const paintedEmblems = modal.querySelectorAll('.nc-codex-card .nc-emblem-tag .nc-canvas-icon').length;
        return { status: 'ready', cards, paintedEmblems };
      })()`,
    );
    if (typeof raw === 'number' && Number.isInteger(raw)) {
      if (raw >= 0) {
        return { status: 'ready', cards: raw, paintedEmblems: null };
      }
      return { status: 'stub', cards: -1, paintedEmblems: null };
    }
    if (raw !== null && typeof raw === 'object') {
      const rec = raw as { status?: unknown; cards?: unknown; paintedEmblems?: unknown };
      if (rec.status === 'missing') {
        return { status: 'missing', cards: -1, paintedEmblems: null };
      }
      if (rec.status === 'stub') {
        return { status: 'stub', cards: -1, paintedEmblems: null };
      }
      const cards =
        typeof rec.cards === 'number' && Number.isInteger(rec.cards) && rec.cards >= 0
          ? rec.cards
          : -1;
      const paintedEmblems =
        typeof rec.paintedEmblems === 'number' &&
        Number.isInteger(rec.paintedEmblems) &&
        rec.paintedEmblems >= 0
          ? rec.paintedEmblems
          : null;
      return cards >= 0
        ? { status: 'ready', cards, paintedEmblems }
        : { status: 'missing', cards: -1, paintedEmblems: null };
    }
    return { status: 'missing', cards: -1, paintedEmblems: null };
  };

  const isFullyPainted = (st: CodexHydrationState): boolean =>
    st.status === 'ready' &&
    st.cards > 0 &&
    (st.paintedEmblems === null || st.paintedEmblems >= st.cards * 2);

  const waitForCodexVisibility = async (wantVisible: boolean): Promise<boolean> => {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      if ((await isCodexVisible()) === wantVisible) {
        return true;
      }
      if (Date.now() >= deadline) {
        return false;
      }
      await sleep(20);
    }
  };

  const blurActive = async (): Promise<void> => {
    await page.evaluate<void>(
      `(() => {
        const active = document.activeElement;
        if (active && typeof active.blur === 'function') active.blur();
      })()`,
    );
  };

  try {
    await blurActive();
    await page.waitAnimationFrame();
    await page.pressKey('KeyC');
    await page.waitAnimationFrame();
    const opened = await waitForCodexVisibility(true);
    if (!opened) {
      errors.push(
        `[${label}/basecamp-codex-shot] KeyC failed to open .nc-codex-modal within ${timeoutMs}ms`,
      );
      return { captured, samples, errors };
    }
    let prevState = await readCodexHydrationState();
    if (prevState.status === 'missing') {
      errors.push(
        `[${label}/basecamp-codex-shot] .nc-codex-modal vanished before hydration`,
      );
      return { captured, samples, errors };
    }
    if (prevState.status === 'ready') {
      let stableStreak = 0;
      let stabilized = false;
      let lostCodexDom = false;
      for (let i = 1; i <= maxHydrateFrames; i += 1) {
        await page.waitAnimationFrame();
        const curState = await readCodexHydrationState();
        if (curState.status !== 'ready') {
          lostCodexDom = true;
          break;
        }
        if (
          curState.cards > 0 &&
          curState.cards === prevState.cards &&
          curState.paintedEmblems === prevState.paintedEmblems &&
          isFullyPainted(curState)
        ) {
          stableStreak += 1;
        } else {
          stableStreak = 0;
          prevState = curState;
        }
        if (i >= minHydrateFrames && isFullyPainted(curState) && stableStreak >= 2) {
          stabilized = true;
          break;
        }
      }
      if (lostCodexDom) {
        errors.push(
          `[${label}/basecamp-codex-shot] .nc-codex-modal card DOM vanished during hydration`,
        );
        return { captured, samples, errors };
      }
      if (prevState.cards <= 0) {
        errors.push(
          `[${label}/basecamp-codex-shot] .nc-codex-modal hydrated 0 .nc-codex-card element(s)`,
        );
        return { captured, samples, errors };
      }
      if (!stabilized) {
        const emblemDetail =
          prevState.paintedEmblems !== null
            ? `, paintedEmblems=${prevState.paintedEmblems}/${prevState.cards * 2}`
            : '';
        errors.push(
          `[${label}/basecamp-codex-shot] .nc-codex-card hydration did not stabilize within ${maxHydrateFrames} rAF(s) (lastCount=${prevState.cards}${emblemDetail})`,
        );
        return { captured, samples, errors };
      }
    } else {
      for (let i = 0; i < fallbackFixedHydrateFrames; i += 1) {
        await page.waitAnimationFrame();
      }
    }
    try {
      samples = await readUiLayoutOverflows(page);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`[${label}/basecamp-codex-shot] post-hydration layout read failed: ${msg}`);
    }
    try {
      await captureShot('basecamp-codex');
      captured = true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`[${label}/basecamp-codex-shot] captureShot failed: ${msg}`);
    }
    await page.pressKey('Escape');
    await page.waitAnimationFrame();
    const closed = await waitForCodexVisibility(false);
    if (!closed) {
      errors.push(
        `[${label}/basecamp-codex-shot] Escape failed to close .nc-codex-modal within ${timeoutMs}ms`,
      );
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    errors.push(`[${label}/basecamp-codex-shot] unexpected error: ${msg}`);
  } finally {
    try {
      if (await isCodexVisible()) {
        await page.pressKey('Escape');
        await page.waitAnimationFrame();
      }
      await blurActive();
    } catch {
      // Ignore cleanup errors on closed/navigating page
    }
  }

  return { captured, samples, errors };
}

export interface MutableUiLayoutWarning {
  kind: UiLayoutOverflowSample['kind'];
  selector: string;
  axis: 'x' | 'y';
  maxScrollPx: number;
  minClientPx: number;
  count: number;
  firstCheckpoint: string;
  sampleText: string;
}

/**
 * Aggregates all `UiLayoutOverflowSample` entries (both hard violations and informational
 * diagnostics such as `synergy_pill_clipped`) into a deduplicated warning map so Base Camp
 * and inter-phase checkpoints never silently drop informational diagnostics.
 */
export function recordCampaignUiLayoutSamples(
  warningMap: Map<string, MutableUiLayoutWarning>,
  checkpoint: string,
  samples: readonly UiLayoutOverflowSample[] | undefined,
): void {
  if (!samples || samples.length === 0) {
    return;
  }
  for (const s of samples) {
    const key = `${s.kind}|${s.selector}|${s.axis}`;
    const existing = warningMap.get(key);
    if (existing === undefined) {
      warningMap.set(key, {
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
}

export interface CampaignLayoutRoutingTarget {
  readonly settlementWarningMap: Map<string, MutableUiLayoutWarning>;
  readonly baseCampWarningMap: Map<string, MutableUiLayoutWarning>;
  readonly baseCampErrors: string[];
  readonly failureReasons: string[];
}

/**
 * [R69-3] Strictly partitions Base Camp (`basecamp-*`) layout warnings and hard violations from
 * settlement/inter-phase checkpoints (`run1-settlement` / `run2-settlement`):
 * - `basecamp-*` samples record ONLY into `baseCampWarningMap`, and hard violations push into
 *   `baseCampErrors` (so `report.baseCamp.passed` flips `false` truthfully and `failureReasons`
 *   inherits `...bcErrors` once without duplication);
 * - non-`basecamp-*` samples record ONLY into `settlementWarningMap`, and hard violations push
 *   into `failureReasons`.
 */
export function routeCampaignPhaseLayoutSamples(
  target: CampaignLayoutRoutingTarget,
  label: string,
  checkpoint: string,
  samples: readonly UiLayoutOverflowSample[] | undefined,
): readonly string[] {
  const isBaseCamp = checkpoint.startsWith('basecamp-');
  recordCampaignUiLayoutSamples(
    isBaseCamp ? target.baseCampWarningMap : target.settlementWarningMap,
    checkpoint,
    samples,
  );
  if (!samples || samples.length === 0) {
    return [];
  }
  const hardFailures: string[] = [];
  for (const s of samples) {
    if (!isHardUiLayoutViolationKind(s.kind)) {
      continue;
    }
    hardFailures.push(
      `${label}/${checkpoint}: hard UI layout violation [${s.kind}] ${s.selector} (${s.axis}: ${s.scrollPx}px > ${s.clientPx}px${s.sampleText ? `, "${s.sampleText}"` : ''})`,
    );
  }
  if (hardFailures.length > 0) {
    if (isBaseCamp) {
      target.baseCampErrors.push(...hardFailures);
    } else {
      target.failureReasons.push(...hardFailures);
    }
  }
  return hardFailures;
}

export function applySettlementLayoutFailures(
  settlement: CampaignSettlementStorageCheck,
  failures: readonly string[],
): CampaignSettlementStorageCheck {
  if (failures.length === 0) {
    return settlement;
  }
  return {
    ...settlement,
    passed: false,
    errors: [...settlement.errors, ...failures],
  };
}

export function formatCampaignUiLayoutWarningsLine(
  warnings: readonly UiLayoutWarning[] | undefined,
  prefix = '  uiLayoutWarnings: ',
): string | null {
  if (!warnings || warnings.length === 0) {
    return null;
  }
  const desc = warnings
    .map(
      (w) =>
        `${w.kind}(${w.axis}:${w.maxScrollPx}>${w.minClientPx}px x${w.count} @${w.firstCheckpoint})`,
    )
    .join(', ');
  return `${prefix}${desc}`;
}

export async function runInterPhaseLayoutCheck(
  page: CdpPage,
  label: string,
  checkpoint: string,
  screenshotsEnabled: boolean,
  onSamples?: (samples: readonly UiLayoutOverflowSample[]) => void,
): Promise<string[]> {
  if (!screenshotsEnabled) {
    return [];
  }
  const failures: string[] = [];
  try {
    const samples = await readUiLayoutOverflows(page);
    if (onSamples !== undefined) {
      onSamples(samples);
    }
    for (const s of samples) {
      if (!isHardUiLayoutViolationKind(s.kind)) {
        continue;
      }
      failures.push(
        `${label}/${checkpoint}: hard UI layout violation [${s.kind}] ${s.selector} (${s.axis}: ${s.scrollPx}px > ${s.clientPx}px${s.sampleText ? `, "${s.sampleText}"` : ''})`,
      );
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    failures.push(`${label}/${checkpoint}: readUiLayoutOverflows failed: ${msg}`);
  }
  return failures;
}

export function collectCampaignRunHzSamples(
  run: Pick<PlaythroughSummary, 'runLabel' | 'battleEntries'>,
): readonly MeasuredHzSample[] {
  const out: MeasuredHzSample[] = [];
  for (const entry of run.battleEntries) {
    if (entry.frameCount >= MIN_BATTLE_ENTRY_FRAMES_FOR_OWN_HZ) {
      const ownHz =
        effectiveHzFromMedianMs(entry.medianMs) > 0
          ? resolveEffectiveMeasuredHz({
              medianMs: entry.medianMs,
              effectiveHz: entry.effectiveHz,
            })
          : 0;
      out.push({
        label: `${run.runLabel}/battle#${entry.battleIndex}`,
        effectiveHz: ownHz,
      });
    }
    if (entry.segmentMedianMs !== undefined || entry.segmentEffectiveHz !== undefined) {
      const segHz = resolveEffectiveMeasuredHz({
        medianMs: entry.segmentMedianMs,
        effectiveHz: entry.segmentEffectiveHz,
      });
      out.push({
        label: `${run.runLabel}/battle#${entry.battleIndex}/seg`,
        effectiveHz: segHz,
      });
    }
  }
  return out;
}

export async function runBaseCampCampaign(
  options: RunBaseCampCampaignOptions,
): Promise<CampaignReport> {
  const wallStart = Date.now();
  const label = options.label ?? 'campaign';
  const requestedModes = options.browserModes ?? DEFAULT_BROWSER_RUN_MODE_FLAGS;
  const altarOverride =
    options.altarMode !== undefined && options.altarMode !== requestedModes.altarMode
      ? options.altarMode
      : undefined;
  const secretRoomOverride =
    options.secretRoomMode !== undefined &&
    options.secretRoomMode !== requestedModes.secretRoomMode
      ? options.secretRoomMode
      : undefined;
  const effectiveRequestedModes: BrowserRunModeFlags =
    altarOverride !== undefined || secretRoomOverride !== undefined
      ? {
          ...requestedModes,
          ...(altarOverride !== undefined ? { altarMode: altarOverride } : {}),
          ...(secretRoomOverride !== undefined ? { secretRoomMode: secretRoomOverride } : {}),
          explicitOverrides: {
            ...requestedModes.explicitOverrides,
            ...(altarOverride !== undefined ? { altarMode: altarOverride } : {}),
            ...(secretRoomOverride !== undefined ? { secretRoomMode: secretRoomOverride } : {}),
          },
        }
      : requestedModes;
  const queryParts: string[] = [];
  if (options.floors !== 5) {
    queryParts.push(`floors=${options.floors}`);
  }
  const modeQuery = serializeBrowserRunModeQuery(effectiveRequestedModes);
  if (modeQuery.length > 0) {
    queryParts.push(modeQuery);
  }
  // Keep URL query-free on default 5-floor 11-mode runs (never add seed= or fresh=1 so persistence stays active).
  const bootUrl =
    queryParts.length > 0 ? `${options.baseUrl}/?${queryParts.join('&')}` : `${options.baseUrl}/`;
  const resolvedBrowserModes = resolveBrowserRunModeFlags(bootUrl);

  const failureReasons: string[] = [];
  const screenshots: string[] = [];
  const extraErrors: BrowserErrorEvent[] = [];
  let extraWarningsCount = 0;

  let run1: PlaythroughSummary | null = null;
  let run1Settlement: CampaignSettlementStorageCheck | null = null;
  let baseCamp: CampaignBaseCampCheck | null = null;
  let run2Embark: CampaignRun2EmbarkCheck | null = null;
  let run2MidRunReload: CampaignMidRunReloadCheck | null = null;
  let run2: PlaythroughSummary | null = null;
  let run2Settlement: CampaignSettlementStorageCheck | null = null;
  const settlementUiLayoutWarningMap = new Map<string, MutableUiLayoutWarning>();
  const bcUiLayoutWarningMap = new Map<string, MutableUiLayoutWarning>();

  const page = await options.browser.createIsolatedPage({ width: 1280, height: 720 });
  let cdpErrorCursor = 0;
  let cdpWarningCursor = 0;
  let probeErrorCursor = 0;

  const captureShot = async (tag: string): Promise<void> => {
    const outPath = await captureTaggedScreenshot(page, options.screenshotsDir, label, tag);
    if (outPath !== null) {
      screenshots.push(outPath);
    }
  };

  const syncProbeErrorCursor = async (): Promise<void> => {
    try {
      probeErrorCursor = await page.evaluate<number>(
        'window.__ncPlaytestProbe ? window.__ncPlaytestProbe.getTelemetry().errors.length : 0',
      );
    } catch {
      probeErrorCursor = 0;
    }
  };

  const drainInterPhaseErrors = async (): Promise<void> => {
    const newCdpErrors = page.getCdpErrors().slice(cdpErrorCursor);
    extraWarningsCount += page.getCdpWarnings().slice(cdpWarningCursor).length;
    cdpErrorCursor = page.getCdpErrors().length;
    cdpWarningCursor = page.getCdpWarnings().length;

    let newProbeErrors: readonly BrowserErrorEvent[] = [];
    try {
      const rawProbeErrors = await page.evaluate<readonly BrowserErrorEvent[]>(
        'window.__ncPlaytestProbe ? window.__ncPlaytestProbe.getTelemetry().errors : []',
      );
      newProbeErrors = rawProbeErrors.slice(probeErrorCursor);
      probeErrorCursor = rawProbeErrors.length;
    } catch {
      // Ignore if target closed or probe unavailable.
    }

    extraErrors.push(...deduplicateBrowserErrors(newCdpErrors, newProbeErrors));
  };

  try {
    await installPassiveProbe(page);
    await page.setReducedMotionMedia(options.preset === 'os-reduced');

    // =========================================================================
    // Step 1: Run 1 from clean localStorage on /
    // =========================================================================
    await page.navigate(bootUrl);
    await waitForAppReady(page);
    const motion1 = await configureMotionPreset(page, options.preset);
    await settlePreGameplayReady(page);
    const anchoredRun1 = await markGameplayReadyAndAnchor(page);
    if (!anchoredRun1) {
      failureReasons.push(`[${label}-run1] markGameplayReadyAndAnchor timed out before Run 1 start`);
    }

    const shadowRun1 = createShadowRun(DEFAULT_CAMPAIGN_SEED, options.floors, {
      browserModes: resolvedBrowserModes,
    });
    run1 = await playRunOnPage({
      page,
      initialShadow: shadowRun1,
      seed: DEFAULT_CAMPAIGN_SEED,
      floors: options.floors,
      preset: options.preset,
      runLabel: `${label}-run1`,
      motionVerification: motion1,
      stopAfterFloor: null,
      targetFloor: null,
      maxSteps: options.maxSteps,
      screenshotsDir: options.screenshotsDir,
      initialCdpErrorOffset: cdpErrorCursor,
      initialCdpWarningOffset: cdpWarningCursor,
    });
    cdpErrorCursor = page.getCdpErrors().length;
    cdpWarningCursor = page.getCdpWarnings().length;
    await syncProbeErrorCursor();
    screenshots.push(...run1.screenshots);

    if (run1.errors.length > 0) {
      failureReasons.push(`${run1.runLabel}: ${run1.errors.length} browser error(s)`);
    }
    if (run1.desyncErrors.length > 0) {
      failureReasons.push(`${run1.runLabel}: ${run1.desyncErrors.length} DOM desync error(s)`);
    }
    if (run1.battleChasePillLeaks > 0) {
      failureReasons.push(
        `${run1.runLabel}: .nc-chasing-pill leaked during ${run1.battleChasePillLeaks} battle checkpoint(s)`,
      );
    }
    failureReasons.push(...collectHardUiLayoutFailures(run1.runLabel, run1.uiLayoutWarnings));
    if (!run1.motionVerification.passed) {
      failureReasons.push(`${run1.runLabel}: motion verification failed`);
    }
    const requireCanonical60Hz = options.environment.gpuDisabled === true;
    failureReasons.push(
      ...validateRunPerfBudget(run1, run1.reloadSegments, { requireCanonical60Hz }),
    );
    failureReasons.push(
      ...validateBattleEntries([run1], options.preset, { requireCanonical60Hz }),
    );
    if (run1.outcome !== 'victory' && run1.outcome !== 'gameover') {
      failureReasons.push(
        `${run1.runLabel}: ended with outcome="${run1.outcome}" instead of victory/gameover`,
      );
      return buildFinalReport();
    }

    const checkInterPhaseLayout = async (
      checkpoint: string,
      bcErrorsTarget?: string[],
    ): Promise<readonly string[]> => {
      const isBaseCamp = checkpoint.startsWith('basecamp-');
      let capturedSamples: readonly UiLayoutOverflowSample[] | undefined;
      const rawFailures = await runInterPhaseLayoutCheck(
        page,
        label,
        checkpoint,
        options.screenshotsDir !== null,
        (samples) => {
          capturedSamples = samples;
        },
      );
      const localPhaseFailures: string[] = [];
      const routedHardFailures = routeCampaignPhaseLayoutSamples(
        {
          settlementWarningMap: settlementUiLayoutWarningMap,
          baseCampWarningMap: bcUiLayoutWarningMap,
          baseCampErrors: isBaseCamp && bcErrorsTarget !== undefined ? bcErrorsTarget : localPhaseFailures,
          failureReasons: localPhaseFailures,
        },
        label,
        checkpoint,
        capturedSamples,
      );
      const nonSampleFailures = rawFailures.filter((f) => !routedHardFailures.includes(f));
      if (nonSampleFailures.length > 0) {
        if (isBaseCamp && bcErrorsTarget !== undefined) {
          bcErrorsTarget.push(...nonSampleFailures);
        } else {
          localPhaseFailures.push(...nonSampleFailures);
        }
      }
      return isBaseCamp && bcErrorsTarget !== undefined
        ? [...routedHardFailures, ...nonSampleFailures]
        : localPhaseFailures;
    };

    // =========================================================================
    // Step 2: Run 1 Settlement & Persistent Storage Check
    // =========================================================================
    run1Settlement = await verifySettlementAndStorage(
      page,
      run1.outcome,
      1,
      null,
      `${label}/run1-settlement`,
    );
    await sleep(60);
    run1Settlement = applySettlementLayoutFailures(
      run1Settlement,
      await checkInterPhaseLayout('run1-settlement'),
    );
    await captureShot('run1-settlement');
    if (!run1Settlement.passed) {
      failureReasons.push(...run1Settlement.errors);
      await drainInterPhaseErrors();
      return buildFinalReport();
    }

    // =========================================================================
    // Step 3: [B] Base Camp Entry, Loadout Edit & F5 Reload Check
    // =========================================================================
    const bcErrors: string[] = [];
    await page.pressKey('KeyB');
    let initialSnap: BaseCampSnapshot;
    try {
      initialSnap = await waitForBaseCampOpen(page, {
        waitHarvestReveal: true,
        timeoutMs: 8000,
        revealTimeoutMs: 4500,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      bcErrors.push(`[${label}/basecamp] Failed to open Base Camp via KeyB: ${msg}`);
      baseCamp = {
        passed: false,
        enteredViaKeyB: false,
        initialSealedHarvestCount: -1,
        initialRevealedHarvestCount: 0,
        harvestSummaryInitial: '',
        harvestSummaryAfterF5: null,
        harvestSummaryPreservedAcrossF5: false,
        unlockPillCount: 0,
        hasEmojiLockInitial: false,
        hasEmojiLockAfterF5: false,
        lockedChipTested: false,
        lockedChipSelector: null,
        lockedChipDetailText: null,
        lockedChipPassed: false,
        squadBefore: [],
        squadCustomized: [],
        squadAfterF5: [],
        squadAction: 'none',
        relicBefore: null,
        relicCustomized: null,
        relicAfterF5: null,
        relicAction: 'none',
        metaPersistedBeforeF5: false,
        f5ReopenedBaseCamp: false,
        f5RunSlotRemainedNull: false,
        f5PreservedLoadout: false,
        errors: bcErrors,
      };
      failureReasons.push(...bcErrors);
      await drainInterPhaseErrors();
      return buildFinalReport();
    }

    if (initialSnap.sealedHarvestCount > 0) {
      bcErrors.push(
        `[${label}/basecamp] ${initialSnap.sealedHarvestCount} harvest card(s) still sealed after reveal timeout`,
      );
    }
    const initialUnDingedPills = initialSnap.unlockPills.filter((p) => !p.ding).length;
    if (initialUnDingedPills > 0) {
      bcErrors.push(
        `[${label}/basecamp] ${initialUnDingedPills}/${initialSnap.unlockPills.length} unlock pill(s) did not complete --ding highlight before F5`,
      );
    }
    if (initialSnap.hasEmojiLock) {
      bcErrors.push(`[${label}/basecamp] Found forbidden lock emoji in Base Camp DOM before F5`);
    }
    // [QA-R57-5] Run Codex/Chronicle cold-open LongTask perf gate BEFORE basecamp-initial layout read / PNG readback
    // on BOTH Clean 60Hz (shots=OFF, includeLayoutCheck=false) and shots=ON (includeLayoutCheck=true). Sits strictly
    // after Run 1 telemetry collection and before Run 2 resetPerfBuffers so Run 1/Run 2 pacing stays 100% isolated.
    let subModalPerf: readonly BaseCampSubModalPerfMetric[] = [];
    {
      const subModalMaxFirstRafMs =
        !requireCanonical60Hz && isLowHzFramePacing(run1.framePacing)
          ? Math.max(50, Math.round(run1.framePacing.medianMs * 2.5 * 100) / 100)
          : 50;
      const subModalRes = await inspectBaseCampSubModals(page, label, {
        includeLayoutCheck: options.screenshotsDir !== null,
        maxFirstRafMs: subModalMaxFirstRafMs,
      });
      if (subModalRes.perfMetrics !== undefined && subModalRes.perfMetrics.length > 0) {
        subModalPerf = subModalRes.perfMetrics;
      }
      if (subModalRes.errors.length > 0) {
        bcErrors.push(...subModalRes.errors);
      }
      const bcLayoutTarget: CampaignLayoutRoutingTarget = {
        settlementWarningMap: settlementUiLayoutWarningMap,
        baseCampWarningMap: bcUiLayoutWarningMap,
        baseCampErrors: bcErrors,
        failureReasons,
      };
      for (const entry of subModalRes.samplesByCheckpoint) {
        routeCampaignPhaseLayoutSamples(bcLayoutTarget, label, entry.checkpoint, entry.samples);
      }
    }
    await checkInterPhaseLayout('basecamp-initial', bcErrors);
    await captureShot('basecamp-initial');
    if (options.screenshotsDir !== null) {
      const codexShotRes = await captureBaseCampCodexVisualShot(page, label, captureShot);
      if (codexShotRes.errors.length > 0) {
        bcErrors.push(...codexShotRes.errors);
      }
      routeCampaignPhaseLayoutSamples(
        {
          settlementWarningMap: settlementUiLayoutWarningMap,
          baseCampWarningMap: bcUiLayoutWarningMap,
          baseCampErrors: bcErrors,
          failureReasons,
        },
        label,
        'basecamp-codex-hydrated',
        codexShotRes.samples,
      );
    }

    // Locked loadout chip click verification (find by .locked alone so removing aria-disabled fails loudly)
    let lockedChipTested = false;
    let lockedChipSelector: string | null = null;
    let lockedChipDetailText: string | null = null;
    let lockedChipPassed = true;

    const lockedDiff = initialSnap.difficultyChips.find((c) => c.locked);
    const lockedRelic = initialSnap.relicChips.find((c) => c.locked);
    const lockedTarget = lockedDiff ?? lockedRelic;
    if (lockedDiff !== undefined) {
      lockedChipSelector = `button.nc-basecamp-loadout-chip--locked[data-difficulty-id=${JSON.stringify(lockedDiff.id)}]`;
    } else if (lockedRelic !== undefined) {
      lockedChipSelector = `button.nc-basecamp-loadout-chip--locked[data-relic-id=${JSON.stringify(lockedRelic.id)}]`;
    }
    if (lockedTarget !== undefined && lockedChipSelector !== null) {
      lockedChipTested = true;
      if (lockedTarget.ariaDisabled !== 'true' || lockedTarget.disabled) {
        lockedChipPassed = false;
        bcErrors.push(
          `[${label}/basecamp] Locked chip ${lockedChipSelector} regressed accessibility contract: expected aria-disabled="true" & disabled=false, got aria-disabled=${String(lockedTarget.ariaDisabled)} disabled=${String(lockedTarget.disabled)}`,
        );
      } else {
        const clickedLocked = await page.clickSelector(lockedChipSelector);
        if (!clickedLocked) {
          lockedChipPassed = false;
          bcErrors.push(`[${label}/basecamp] Failed to click locked loadout chip: ${lockedChipSelector}`);
        } else {
          // Move pointer away and blur focus so mouseleave + blur invoke restoreDefaultDetail(),
          // genuinely proving click-pinning works independently of hover/focus.
          await page.moveMouseTo(0, 0);
          await page.evaluate<void>(
            '(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); })()',
          );
          await sleep(80);
          const afterLocked = await readBaseCampSnapshot(page);
          lockedChipDetailText = afterLocked.loadoutDetailText;
          if (!afterLocked.loadoutDetailText.includes('未解锁')) {
            lockedChipPassed = false;
            bcErrors.push(
              `[${label}/basecamp] Clicking locked chip did not pin "未解锁" after mouseleave+blur in .nc-basecamp-loadout-detail (got "${afterLocked.loadoutDetailText}")`,
            );
          }
          const recheckedChip =
            lockedDiff !== undefined
              ? afterLocked.difficultyChips.find((c) => c.id === lockedDiff.id)
              : afterLocked.relicChips.find((c) => c.id === lockedRelic?.id);
          if (recheckedChip === undefined || recheckedChip.ariaPressed !== 'false' || recheckedChip.selected) {
            lockedChipPassed = false;
            bcErrors.push(
              `[${label}/basecamp] Locked chip unexpectedly changed selection state (ariaPressed=${String(recheckedChip?.ariaPressed)}, selected=${String(recheckedChip?.selected)})`,
            );
          }
        }
      }
    }

    // Real loadout customization: starting relic (if any unlocked) + squad edit
    let curSnap = await readBaseCampSnapshot(page);
    const relicBefore = curSnap.selectedRelicId;
    let relicAction = 'none_unlocked';

    const unlockedCandidateRelic = curSnap.relicChips.find(
      (c) => c.id.length > 0 && !c.locked && !c.selected && !c.disabled,
    );
    if (unlockedCandidateRelic !== undefined) {
      const relicSel = `button.nc-basecamp-loadout-chip[data-relic-id=${JSON.stringify(unlockedCandidateRelic.id)}]`;
      const clickedRelic = await page.clickSelector(relicSel);
      if (!clickedRelic) {
        bcErrors.push(`[${label}/basecamp] Failed to click starting relic chip ${relicSel}`);
      } else {
        await sleep(80);
        curSnap = await readBaseCampSnapshot(page);
        if (curSnap.selectedRelicId !== unlockedCandidateRelic.id) {
          bcErrors.push(
            `[${label}/basecamp] Starting relic selection did not update to "${unlockedCandidateRelic.id}" (got "${String(curSnap.selectedRelicId)}")`,
          );
        } else {
          relicAction = `selected_relic:${unlockedCandidateRelic.id}`;
        }
      }
    }

    const squadBefore = [...curSnap.squadSpeciesIds];
    let squadAction = 'none';
    const squadPlan = chooseBaseCampSquadEditPlan(curSnap);
    if (squadPlan.kind === 'quick_swap') {
      if (squadPlan.disabled) {
        bcErrors.push(
          `[${label}/basecamp] Quick-swap candidate "${squadPlan.newStarterId}" unexpectedly has disabled=true`,
        );
      }
      if (!squadPlan.actionHintText.includes('替换')) {
        bcErrors.push(
          `[${label}/basecamp] Quick-swap candidate "${squadPlan.newStarterId}" .nc-starter-action-hint missing "替换" (got "${squadPlan.actionHintText}")`,
        );
      }
      // Exercise R44 (33c170f) one-click 3/3 Quick-Swap DIRECTLY without clicking remove first!
      const starterSel = `button.nc-starter-card--unlocked[data-species-id=${JSON.stringify(squadPlan.newStarterId)}]`;
      const clickedStarter = await page.clickSelector(starterSel);
      if (!clickedStarter) {
        bcErrors.push(`[${label}/basecamp] Failed to click quick-swap starter card ${starterSel}`);
      } else {
        await sleep(80);
        curSnap = await readBaseCampSnapshot(page);
        const swappedCleanly =
          curSnap.squadSpeciesIds.length === squadBefore.length &&
          curSnap.squadSpeciesIds[0] === squadBefore[0] &&
          curSnap.squadSpeciesIds[1] === squadBefore[1] &&
          curSnap.squadSpeciesIds[2] === squadPlan.newStarterId &&
          !curSnap.squadSpeciesIds.includes(squadPlan.oldSlot3Id);
        if (!swappedCleanly) {
          bcErrors.push(
            `[${label}/basecamp] One-click 3/3 quick-swap "${squadPlan.oldSlot3Id}->${squadPlan.newStarterId}" did not cleanly swap slot 3 (before=[${squadBefore.join(', ')}], after=[${curSnap.squadSpeciesIds.join(', ')}])`,
          );
        } else {
          squadAction = `quick_swap:${squadPlan.oldSlot3Id}->${squadPlan.newStarterId}`;
        }
      }
    } else if (squadPlan.kind === 'replace_via_remove' || squadPlan.kind === 'add') {
      let removedSlot3: string | null = null;
      if (squadPlan.kind === 'replace_via_remove') {
        const removeSel = `button.nc-basecamp-remove-btn[data-species-id=${JSON.stringify(squadPlan.oldSlot3Id)}]`;
        const clickedRemove = await page.clickSelector(removeSel);
        if (!clickedRemove) {
          bcErrors.push(`[${label}/basecamp] Failed to click slot 3 remove button ${removeSel}`);
        } else {
          removedSlot3 = squadPlan.oldSlot3Id;
          await sleep(80);
        }
      }
      const starterSel = `button.nc-starter-card--unlocked[data-species-id=${JSON.stringify(squadPlan.newStarterId)}]`;
      const clickedStarter = await page.clickSelector(starterSel);
      if (!clickedStarter) {
        bcErrors.push(`[${label}/basecamp] Failed to click unlocked starter card ${starterSel}`);
      } else {
        await sleep(80);
        curSnap = await readBaseCampSnapshot(page);
        if (!curSnap.squadSpeciesIds.includes(squadPlan.newStarterId)) {
          bcErrors.push(
            `[${label}/basecamp] Starter "${squadPlan.newStarterId}" did not enter squad (squad=[${curSnap.squadSpeciesIds.join(', ')}])`,
          );
        } else {
          squadAction =
            removedSlot3 !== null
              ? `replaced:${removedSlot3}->${squadPlan.newStarterId}`
              : `added:${squadPlan.newStarterId}`;
        }
      }
    } else if (squadPlan.kind === 'promote_slot2') {
      const promoteSel = `button.nc-basecamp-promote-btn[data-species-id=${JSON.stringify(squadPlan.slot2Id)}]`;
      const clickedPromote = await page.clickSelector(promoteSel);
      if (!clickedPromote) {
        bcErrors.push(`[${label}/basecamp] Failed to click slot 2 promote button ${promoteSel}`);
      } else {
        await sleep(80);
        curSnap = await readBaseCampSnapshot(page);
        if (curSnap.squadSpeciesIds[0] !== squadPlan.slot2Id) {
          bcErrors.push(
            `[${label}/basecamp] Promoting "${squadPlan.slot2Id}" did not move it to slot 1 (squad=[${curSnap.squadSpeciesIds.join(', ')}])`,
          );
        } else {
          squadAction = `promoted_slot2:${squadPlan.slot2Id}`;
        }
      }
    } else {
      bcErrors.push(
        `[${label}/basecamp] Unable to customize squad (size=${curSnap.squadSpeciesIds.length}, unlockedNonSelected=0)`,
      );
    }

    const squadCustomized = [...curSnap.squadSpeciesIds];
    const relicCustomized = curSnap.selectedRelicId;
    if (arraysEqual(squadBefore, squadCustomized)) {
      bcErrors.push(
        `[${label}/basecamp] Squad order/composition did not change after customization ([${squadCustomized.join(', ')}])`,
      );
    }

    await sleep(100);
    await checkInterPhaseLayout('basecamp-configured', bcErrors);
    await captureShot('basecamp-configured');

    // Verify customized meta persisted cleanly before F5
    const preF5Slots = await readBrowserStorageSlots(page);
    let metaPersistedBeforeF5 = false;
    if (preF5Slots.runRaw !== null) {
      bcErrors.push(`[${label}/basecamp] Expected ${RUN_STORAGE_KEY} === null before F5 reload`);
    }
    const preF5MetaRes = loadMetaSave(createMemoryStorage(preF5Slots), { content: CONTENT_PACK });
    if (preF5MetaRes.status !== 'ok') {
      bcErrors.push(
        `[${label}/basecamp] loadMetaSave failed before F5: status=${preF5MetaRes.status}`,
      );
    } else {
      const squadSaved = arraysEqual(preF5MetaRes.data.selectedStarterIds, squadCustomized);
      const relicSaved = preF5MetaRes.data.selectedStartingRelicId === relicCustomized;
      metaPersistedBeforeF5 = squadSaved && relicSaved;
      if (!squadSaved) {
        bcErrors.push(
          `[${label}/basecamp] Saved meta.selectedStarterIds=[${preF5MetaRes.data.selectedStarterIds.join(',')}] !== DOM [${squadCustomized.join(',')}]`,
        );
      }
      if (!relicSaved) {
        bcErrors.push(
          `[${label}/basecamp] Saved meta.selectedStartingRelicId=${String(preF5MetaRes.data.selectedStartingRelicId)} !== DOM ${String(relicCustomized)}`,
        );
      }
    }

    // Drain any Settlement + Base Camp pre-F5 errors before reloading the page
    await drainInterPhaseErrors();

    // F5 Reload in Base Camp!
    await page.reload();
    probeErrorCursor = 0;
    let afterF5Snap: BaseCampSnapshot | null = null;
    let f5ReopenedBaseCamp = false;
    try {
      afterF5Snap = await waitForBaseCampOpen(page, {
        waitHarvestReveal: true,
        timeoutMs: 15000,
        revealTimeoutMs: 4500,
      });
      f5ReopenedBaseCamp = afterF5Snap.open;
      const baseCampF5Motion = await verifyMotionPreset(page, options.preset);
      if (!baseCampF5Motion.passed) {
        bcErrors.push(
          `[${label}/basecamp-f5] Motion preset drift after Base Camp F5 (${options.preset}): ${baseCampF5Motion.notes.join('; ')}`,
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      bcErrors.push(`[${label}/basecamp-f5] Base Camp failed to reopen after F5 reload: ${msg}`);
    }

    await checkInterPhaseLayout('basecamp-after-f5', bcErrors);
    await captureShot('basecamp-after-f5');

    const postF5Slots = await readBrowserStorageSlots(page);
    const f5RunSlotRemainedNull = postF5Slots.runRaw === null;
    if (!f5RunSlotRemainedNull) {
      bcErrors.push(
        `[${label}/basecamp-f5] F5 reload in Base Camp unexpectedly wrote ${RUN_STORAGE_KEY}`,
      );
    }
    const postF5MetaRes = loadMetaSave(createMemoryStorage(postF5Slots), { content: CONTENT_PACK });
    if (postF5MetaRes.status !== 'ok') {
      bcErrors.push(
        `[${label}/basecamp-f5] loadMetaSave failed after F5: status=${postF5MetaRes.status}`,
      );
    }

    const squadAfterF5 = afterF5Snap !== null ? [...afterF5Snap.squadSpeciesIds] : [];
    const relicAfterF5 = afterF5Snap !== null ? afterF5Snap.selectedRelicId : null;
    const hasEmojiLockAfterF5 = afterF5Snap !== null ? afterF5Snap.hasEmojiLock : false;
    if (afterF5Snap !== null && afterF5Snap.sealedHarvestCount > 0) {
      bcErrors.push(
        `[${label}/basecamp-f5] ${afterF5Snap.sealedHarvestCount} harvest card(s) still sealed after F5 reveal timeout`,
      );
    }
    const postF5UnDingedPills =
      afterF5Snap !== null ? afterF5Snap.unlockPills.filter((p) => !p.ding).length : 0;
    if (postF5UnDingedPills > 0) {
      bcErrors.push(
        `[${label}/basecamp-f5] ${postF5UnDingedPills}/${String(afterF5Snap?.unlockPills.length ?? 0)} unlock pill(s) did not complete --ding highlight after F5`,
      );
    }
    if (hasEmojiLockAfterF5) {
      bcErrors.push(`[${label}/basecamp-f5] Found forbidden lock emoji in Base Camp DOM after F5`);
    }
    const initialHarvestTrimmed = initialSnap.harvestSummaryText.trim();
    const harvestSummaryAfterF5 = afterF5Snap !== null ? afterF5Snap.harvestSummaryText : null;
    const harvestSummaryPreservedAcrossF5 =
      initialHarvestTrimmed.length > 0 &&
      harvestSummaryAfterF5 !== null &&
      initialHarvestTrimmed === harvestSummaryAfterF5.trim();
    bcErrors.push(
      ...validateBaseCampHarvestPersistence({
        initialHarvestSummaryText: initialSnap.harvestSummaryText,
        afterF5HarvestSummaryText: harvestSummaryAfterF5,
        expectedRelicsCollected: run1.relicsCollected,
        expectedCodexBoundBefore: 0,
        metaBeforeF5: preF5MetaRes.status === 'ok' ? preF5MetaRes.data : null,
        metaAfterF5: postF5MetaRes.status === 'ok' ? postF5MetaRes.data : null,
        context: `${label}/basecamp-f5`,
      }),
    );

    const f5PreservedLoadout =
      f5ReopenedBaseCamp &&
      arraysEqual(squadAfterF5, squadCustomized) &&
      relicAfterF5 === relicCustomized;
    if (!f5PreservedLoadout) {
      bcErrors.push(
        `[${label}/basecamp-f5] Base Camp loadout drifted after F5: squad=[${squadAfterF5.join(',')}] vs [${squadCustomized.join(',')}], relic=${String(relicAfterF5)} vs ${String(relicCustomized)}`,
      );
    }

    baseCamp = {
      passed: bcErrors.length === 0,
      enteredViaKeyB: true,
      initialSealedHarvestCount: initialSnap.sealedHarvestCount,
      initialRevealedHarvestCount: initialSnap.revealedHarvestCount,
      harvestSummaryInitial: initialSnap.harvestSummaryText,
      harvestSummaryAfterF5,
      harvestSummaryPreservedAcrossF5,
      unlockPillCount: initialSnap.unlockPills.length,
      hasEmojiLockInitial: initialSnap.hasEmojiLock,
      hasEmojiLockAfterF5,
      lockedChipTested,
      lockedChipSelector,
      lockedChipDetailText,
      lockedChipPassed,
      squadBefore,
      squadCustomized,
      squadAfterF5,
      squadAction,
      relicBefore,
      relicCustomized,
      relicAfterF5,
      relicAction,
      metaPersistedBeforeF5,
      f5ReopenedBaseCamp,
      f5RunSlotRemainedNull,
      f5PreservedLoadout,
      ...(subModalPerf.length > 0 ? { subModalPerf } : {}),
      ...(bcUiLayoutWarningMap.size > 0
        ? { uiLayoutWarnings: Array.from(bcUiLayoutWarningMap.values()) }
        : {}),
      errors: bcErrors,
    };

    if (!baseCamp.passed || postF5MetaRes.status !== 'ok') {
      failureReasons.push(...bcErrors);
      await drainInterPhaseErrors();
      return buildFinalReport();
    }

    // =========================================================================
    // Step 4: [Enter] Embark Run 2 FROM Base Camp + Mid-Run F5 Resume Check
    // =========================================================================
    // Drain post-F5 Base Camp errors and reset probe perf buffers right before embark so Base Camp
    // F5 reload + 4.5s harvest animation frames/LongTasks/errors NEVER pollute Run 2 telemetry.
    // Arm markGameplayReady() BEFORE pressing [Enter] so live Base Camp -> Run 2 embark stalls
    // and LongTasks are strictly budgeted under gameplay (never dumped into unbudgeted `boot`).
    await drainInterPhaseErrors();
    await resetPerfBuffers(page);
    const anchoredRun2Embark = await markGameplayReadyAndAnchor(page);
    const run2GameplayStartMs = Date.now();
    if (!anchoredRun2Embark) {
      failureReasons.push(`[${label}-run2] markGameplayReadyAndAnchor timed out before Run 2 embark`);
    }

    const metaBeforeRun2 = postF5MetaRes.data;
    const expectedRun2Seed = deriveExpectedEmbarkSeed(
      DEFAULT_CAMPAIGN_SEED,
      metaBeforeRun2.runsAttempted,
    );
    const shadowRun2 = buildPostF5Run2Shadow(
      expectedRun2Seed,
      options.floors,
      metaBeforeRun2,
      resolvedBrowserModes,
    );
    const expectedRun2Hash = hashShadow(shadowRun2);
    const expectedPreRunBaseline = buildExpectedPreRunBaseline(
      metaBeforeRun2,
      shadowRun2.party.members.map((m) => m.speciesId),
    );

    const embarkErrors: string[] = [];
    const focusedStart = await page.evaluate<boolean>(
      `(() => {
        const btn = document.querySelector('button.nc-basecamp-start-btn');
        if (!(btn instanceof HTMLButtonElement) || btn.disabled) return false;
        btn.focus();
        return document.activeElement === btn;
      })()`,
    );
    let embarkedViaEnter = false;
    if (focusedStart) {
      await page.pressKey('Enter');
      embarkedViaEnter = true;
    } else {
      const clickedStart = await page.clickSelector('button.nc-basecamp-start-btn');
      if (!clickedStart) {
        embarkErrors.push(`[${label}/run2-embark] Failed to focus or click button.nc-basecamp-start-btn`);
      }
    }

    // Wait for Base Camp to close and Run 2 Floor 1 to become ready
    const embarkDeadline = Date.now() + 5000;
    let embarkedDom: DomSnapshot | null = null;
    while (Date.now() < embarkDeadline) {
      const dom = await readDomSnapshot(page);
      if (!dom.baseCampOpen && dom.ready && dom.floor === 1) {
        embarkedDom = dom;
        break;
      }
      await sleep(30);
    }
    if (embarkedDom === null) {
      embarkErrors.push(
        `[${label}/run2-embark] Timed out waiting for Base Camp to close and Floor 1 to mount`,
      );
    }

    // Keep rAF #1 Floor-1 canvas draw + rAF #2 deferred floor prewarm + settle strictly UNPAUSED
    // (`QA-R9-07` anti-blackout invariant), then pause perf ONLY around pure harness storage &
    // motion verification (`readBrowserStorageSlots`, `verifyMotionPreset`) so framework readback
    // never pollutes Run 2 gameplay frames/LongTasks while `initialHarnessPausedMs` aligns wall time.
    const {
      result: { embarkRunSave, savedSeed, savedStateHash, embarkBaselinePresent, embarkUnboundStarterIds, motion2 },
      pausedMs: run2HarnessPausedMs,
    } = await settleRun2EmbarkAndVerify(page, embarkedDom !== null, async () => {
      const embarkSlots = await readBrowserStorageSlots(page);
      const loadedSave = loadRunSave(createMemoryStorage(embarkSlots));
      let nextSavedSeed: number | null = null;
      let nextSavedStateHash: string | null = null;
      let nextBaselinePresent = false;
      let nextUnboundStarterIds: readonly string[] = [];
      if (loadedSave.status !== 'ok') {
        embarkErrors.push(
          `[${label}/run2-embark] loadRunSave failed right after embark: status=${loadedSave.status}${loadedSave.status === 'corrupted' ? ` (${loadedSave.reason})` : ''}`,
        );
      } else {
        nextSavedSeed = loadedSave.data.state.seed;
        nextSavedStateHash = hashShadow(loadedSave.data.state);
        nextBaselinePresent = loadedSave.data.preRunBaseline !== undefined;
        nextUnboundStarterIds = [...(loadedSave.data.preRunBaseline?.unboundStarterIds ?? [])];
        if (nextSavedSeed !== expectedRun2Seed) {
          embarkErrors.push(
            `[${label}/run2-embark] saved Run 2 seed=${nextSavedSeed} !== expected ${expectedRun2Seed}`,
          );
        }
        if (nextSavedStateHash !== expectedRun2Hash) {
          embarkErrors.push(
            `[${label}/run2-embark] saved Run 2 stateHash=${nextSavedStateHash} !== shadow ${expectedRun2Hash}`,
          );
        }
        embarkErrors.push(
          ...validateRunPreRunBaseline(
            loadedSave.data.preRunBaseline,
            expectedPreRunBaseline,
            `${label}/run2-embark`,
          ),
        );
      }

      // [R148-Play-2] Clean query-free campaign URL MUST NOT gain a spurious `?seed=` param on embark.
      if (!/[?&]seed=/i.test(bootUrl)) {
        const embarkSearch = await page.evaluate<string>('String(window.location.search || "")');
        if (/[?&]seed=/i.test(embarkSearch)) {
          embarkErrors.push(
            `[${label}/run2-embark] [R148-Play-2] clean query-free URL leaked ?seed= after embark: search="${embarkSearch}"`,
          );
        }
      }

      if (embarkErrors.length > 0) {
        return {
          embarkRunSave: loadedSave,
          savedSeed: nextSavedSeed,
          savedStateHash: nextSavedStateHash,
          embarkBaselinePresent: nextBaselinePresent,
          embarkUnboundStarterIds: nextUnboundStarterIds,
          motion2: null,
        };
      }

      // Verify motion preset (non-mutating; ui-reduced persisted across reload via localStorage)
      const verifiedMotion2 = await verifyMotionPreset(page, options.preset);
      return {
        embarkRunSave: loadedSave,
        savedSeed: nextSavedSeed,
        savedStateHash: nextSavedStateHash,
        embarkBaselinePresent: nextBaselinePresent,
        embarkUnboundStarterIds: nextUnboundStarterIds,
        motion2: verifiedMotion2,
      };
    });

    run2Embark = {
      passed: embarkErrors.length === 0,
      expectedSeed: expectedRun2Seed,
      savedSeed,
      expectedStateHash: expectedRun2Hash,
      savedStateHash,
      runSaveStatus: embarkRunSave.status,
      embarkedViaEnter,
      preRunBaselinePresent: embarkBaselinePresent,
      preRunUnboundStarterIds: embarkUnboundStarterIds,
      errors: embarkErrors,
    };

    if (!run2Embark.passed || motion2 === null) {
      failureReasons.push(...embarkErrors);
      await drainInterPhaseErrors();
      return buildFinalReport();
    }

    let midRunCheck: CampaignMidRunReloadCheck = {
      triggered: false,
      passed: false,
      trigger: null,
      floor: null,
      stepCount: null,
      relicCount: null,
      savedRunStatus: null,
      expectedHash: null,
      savedHash: null,
      preReloadBaselinePresent: false,
      postReloadSaveRewritten: false,
      postReloadBaselinePresent: false,
      preRunUnboundStarterIds: [],
      resumedWithoutBaseCamp: false,
      domSyncedAfterReload: false,
      errors: [],
    };

    run2 = await playRunOnPage({
      page,
      initialShadow: shadowRun2,
      seed: expectedRun2Seed,
      floors: options.floors,
      preset: options.preset,
      runLabel: `${label}-run2`,
      motionVerification: motion2,
      stopAfterFloor: null,
      targetFloor: null,
      maxSteps: options.maxSteps,
      screenshotsDir: options.screenshotsDir,
      initialWallStartMs: run2GameplayStartMs,
      initialHarnessPausedMs: run2HarnessPausedMs,
      initialCdpErrorOffset: cdpErrorCursor,
      initialCdpWarningOffset: cdpWarningCursor,
      initialProbeErrorOffset: probeErrorCursor,
      midRunReloadOnce: async ({ shadow, trigger, capturePreReloadSegment }) => {
        const reloadErrors: string[] = [];
        const expectedHash = hashShadow(shadow);
        // Keep ExploreScene's 350ms debounced auto-save unpaused on `explore_checkpoint`, while
        // wrapping pure harness `localStorage` CDP readbacks inside `runWithPerfPaused` so zero
        // unpaused storage polling contaminates pre-reload telemetry (`R27 DeepAudit #5`).
        const preReloadRead = await readPreReloadSaveForMidRunF5({
          page,
          trigger,
          expectedHash,
        });
        const preReloadSave = preReloadRead.save;
        const preReloadStoragePausedMs = preReloadRead.pausedMs;
        let savedHash: string | null = null;
        let preReloadSavedAt: number | null = null;
        let preReloadBaselinePresent = false;
        let postReloadSaveRewritten = false;
        let postReloadBaselinePresent = false;
        let preRunUnboundStarterIds: readonly string[] = [];
        if (preReloadSave.status !== 'ok') {
          reloadErrors.push(
            `[${label}-run2/midRunF5/${trigger}] loadRunSave before F5 failed: status=${preReloadSave.status}${preReloadSave.status === 'corrupted' ? ` (${preReloadSave.reason})` : ''}`,
          );
        } else {
          savedHash = hashShadow(preReloadSave.data.state);
          preReloadSavedAt = preReloadSave.data.savedAt;
          preReloadBaselinePresent = preReloadSave.data.preRunBaseline !== undefined;
          preRunUnboundStarterIds = [
            ...(preReloadSave.data.preRunBaseline?.unboundStarterIds ?? []),
          ];
          if (preReloadSave.data.state.seed !== expectedRun2Seed) {
            reloadErrors.push(
              `[${label}-run2/midRunF5/${trigger}] pre-F5 saved seed=${preReloadSave.data.state.seed} !== expected ${expectedRun2Seed}`,
            );
          }
          if (savedHash !== expectedHash) {
            reloadErrors.push(
              `[${label}-run2/midRunF5/${trigger}] pre-F5 saved stateHash=${savedHash} !== shadow ${expectedHash}`,
            );
          }
          reloadErrors.push(
            ...validateRunPreRunBaseline(
              preReloadSave.data.preRunBaseline,
              expectedPreRunBaseline,
              `${label}-run2/midRunF5/${trigger}/preF5`,
            ),
          );
        }

        // Capture pre-reload telemetry immediately before page.reload() so zero probe errors/frames are dropped.
        await capturePreReloadSegment();
        const reloadWallStart = Date.now();
        await page.reload();
        let resumedDom: DomSnapshot | null = null;
        let resumedWithoutBaseCamp = false;
        let domSyncedAfterReload = false;
        let exactReloadPausedMs: number | null = null;

        try {
          const readyDom = await waitForAppReady(page, 15000);
          resumedWithoutBaseCamp = !readyDom.baseCampOpen;
          if (!resumedWithoutBaseCamp) {
            reloadErrors.push(
              `[${label}-run2/midRunF5/${trigger}] Mid-run F5 opened Base Camp instead of resuming Run 2 from ${RUN_STORAGE_KEY}`,
            );
          }
          // Symmetrically anchor post-F5 gameplay perf recording FIRST (matching Run 1 & standard
          // startup), then verify resumed DOM parity & `.nc-save-pill` manual save via zero-FSL
          // direct DOM click inside budgeted gameplay while pausing perf strictly for harness
          // `localStorage` readback polling (`R26 Audit #1` + `R27 DeepAudit #5 [P1]`).
          const postReloadManualCheck = await runPostReloadManualSaveCheck({
            page,
            reloadWallStart,
            preReloadSavedAt,
            preset: options.preset,
            onPostAnchorPausedMs: (pausedMs) => {
              exactReloadPausedMs = pausedMs;
            },
            verifyDomSynced: () =>
              waitForDomSync(
                page,
                shadow,
                {
                  checkCoords: true,
                  context: `${label}-run2/midRunF5Resume`,
                },
                2000,
              ),
          });
          if (
            postReloadManualCheck.motionVerification !== null &&
            !postReloadManualCheck.motionVerification.passed
          ) {
            reloadErrors.push(
              `[${label}-run2/midRunF5/${trigger}] Motion preset drift after mid-run F5 (${options.preset}): ${postReloadManualCheck.motionVerification.notes.join('; ')}`,
            );
          }
          if (postReloadManualCheck.domSync !== null) {
            resumedDom = postReloadManualCheck.domSync.dom;
            domSyncedAfterReload = postReloadManualCheck.domSync.errors.length === 0;
            reloadErrors.push(...postReloadManualCheck.domSync.errors);
          }
          exactReloadPausedMs = postReloadManualCheck.reloadPausedMs;
          if (!postReloadManualCheck.anchoredPostF5) {
            reloadErrors.push(
              `[${label}-run2/midRunF5/${trigger}] markGameplayReadyAndAnchor timed out before post-F5 resume`,
            );
          }
          const postReloadCheck = validatePostReloadRunSave({
            preReloadSavedAt,
            clickedSavePill: postReloadManualCheck.clickedSavePill,
            postReloadSave: postReloadManualCheck.postReloadSave,
            expectedBaseline: expectedPreRunBaseline,
            context: `${label}-run2/midRunF5/${trigger}`,
          });
          postReloadSaveRewritten = postReloadCheck.postReloadSaveRewritten;
          postReloadBaselinePresent = postReloadCheck.postReloadBaselinePresent;
          if (postReloadCheck.postReloadSaveRewritten) {
            preRunUnboundStarterIds = postReloadCheck.preRunUnboundStarterIds;
          }
          reloadErrors.push(...postReloadCheck.errors);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          reloadErrors.push(`[${label}-run2/midRunF5/${trigger}] Reload readiness failed: ${msg}`);
        }

        const finalReloadPausedMs =
          Math.max(0, preReloadStoragePausedMs) +
          (exactReloadPausedMs !== null
            ? exactReloadPausedMs
            : Math.max(0, Date.now() - reloadWallStart));

        midRunCheck = {
          triggered: true,
          passed: reloadErrors.length === 0,
          trigger,
          floor: shadow.floor,
          stepCount: shadow.stats.stepsTaken,
          relicCount: shadow.relics.length,
          savedRunStatus: preReloadSave.status,
          expectedHash,
          savedHash,
          preReloadBaselinePresent,
          postReloadSaveRewritten,
          postReloadBaselinePresent,
          preRunUnboundStarterIds,
          resumedWithoutBaseCamp,
          domSyncedAfterReload,
          errors: reloadErrors,
        };

        return {
          passed: midRunCheck.passed,
          errors: reloadErrors,
          resumedDom,
          reloadPausedMs: finalReloadPausedMs,
        };
      },
    });
    cdpErrorCursor = page.getCdpErrors().length;
    cdpWarningCursor = page.getCdpWarnings().length;
    await syncProbeErrorCursor();
    screenshots.push(...run2.screenshots);
    run2MidRunReload = midRunCheck;

    if (!run2MidRunReload.triggered) {
      failureReasons.push(
        `${run2.runLabel}: mid-run F5 reload was never triggered (Run 2 ended before explore checkpoint, battle exit, or floor descent)`,
      );
    } else if (!run2MidRunReload.passed) {
      failureReasons.push(...run2MidRunReload.errors);
    }
    if (run2.errors.length > 0) {
      failureReasons.push(`${run2.runLabel}: ${run2.errors.length} browser error(s)`);
    }
    if (run2.desyncErrors.length > 0) {
      failureReasons.push(`${run2.runLabel}: ${run2.desyncErrors.length} DOM desync error(s)`);
    }
    if (run2.battleChasePillLeaks > 0) {
      failureReasons.push(
        `${run2.runLabel}: .nc-chasing-pill leaked during ${run2.battleChasePillLeaks} battle checkpoint(s)`,
      );
    }
    failureReasons.push(...collectHardUiLayoutFailures(run2.runLabel, run2.uiLayoutWarnings));
    if (!run2.motionVerification.passed) {
      failureReasons.push(`${run2.runLabel}: motion verification failed after Base Camp F5`);
    }
    failureReasons.push(
      ...validateRunPerfBudget(run2, run2.reloadSegments, { requireCanonical60Hz }),
    );
    const campaignHzSamples: MeasuredHzSample[] = [];
    const pushBattleEntryHzSamples = (run: PlaythroughSummary): void => {
      campaignHzSamples.push(...collectCampaignRunHzSamples(run));
    };
    if (run1 !== null) {
      campaignHzSamples.push({
        label: run1.runLabel,
        effectiveHz: resolveEffectiveMeasuredHz(run1.framePacing),
      });
      pushBattleEntryHzSamples(run1);
    }
    if (run2.reloadSegments !== undefined) {
      campaignHzSamples.push(
        {
          label: `${run2.runLabel}/preReload`,
          effectiveHz: resolveEffectiveMeasuredHz(run2.reloadSegments.preReload),
        },
        {
          label: `${run2.runLabel}/postReload`,
          effectiveHz: resolveEffectiveMeasuredHz(run2.reloadSegments.postReload),
        },
      );
    } else {
      campaignHzSamples.push({
        label: run2.runLabel,
        effectiveHz: resolveEffectiveMeasuredHz(run2.framePacing),
      });
    }
    pushBattleEntryHzSamples(run2);
    failureReasons.push(
      ...validateCrossRunHzComparability(campaignHzSamples, `${label} (run1 vs run2)`, {
        requireCanonical60Hz,
      }),
    );
    failureReasons.push(
      ...validateBattleEntries([run2], options.preset, { requireCanonical60Hz }),
    );
    if (run2.outcome !== 'victory' && run2.outcome !== 'gameover') {
      failureReasons.push(
        `${run2.runLabel}: ended with outcome="${run2.outcome}" instead of victory/gameover`,
      );
      await drainInterPhaseErrors();
      return buildFinalReport();
    }

    // Run 2 Settlement & Storage Check (runsAttempted === 2, run.v1 === null)
    run2Settlement = await verifySettlementAndStorage(
      page,
      run2.outcome,
      2,
      metaBeforeRun2,
      `${label}/run2-settlement`,
    );
    await sleep(60);
    run2Settlement = applySettlementLayoutFailures(
      run2Settlement,
      await checkInterPhaseLayout('run2-settlement'),
    );
    await captureShot('run2-settlement');
    if (!run2Settlement.passed) {
      failureReasons.push(...run2Settlement.errors);
    }
    await drainInterPhaseErrors();

    return buildFinalReport();
  } finally {
    await page.close();
  }

  function buildFinalReport(): CampaignReport {
    const totalBrowserErrors =
      (run1?.errors.length ?? 0) + (run2?.errors.length ?? 0) + extraErrors.length;
    const totalBrowserWarnings =
      (run1?.warnings.length ?? 0) + (run2?.warnings.length ?? 0) + extraWarningsCount;
    const totalDesyncErrors = (run1?.desyncErrors.length ?? 0) + (run2?.desyncErrors.length ?? 0);
    if (extraErrors.length > 0) {
      failureReasons.push(
        `${label}: ${extraErrors.length} browser error(s) during settlement/Base Camp phases`,
      );
    }
    const measuredHz = resolveCampaignMeasuredHz(run1, run2);
    const environment = attachMeasuredHzToEnvironment(options.environment, measuredHz);
    const completedRuns = [run1, run2].filter((r): r is PlaythroughSummary => r !== null);
    const perfComparabilityErrors = validateCrossRunPerfComparability(
      completedRuns.map((r) => ({ ...r, rendererMode: environment.rendererMode })),
      label,
    );
    for (const err of perfComparabilityErrors) {
      if (!failureReasons.includes(err)) {
        failureReasons.push(err);
      }
    }
    const perfComparabilityNotes: string[] = [...perfComparabilityErrors];
    if (options.screenshotsDir !== null) {
      perfComparabilityNotes.push(
        `${label}: screenshotsEnabled=true ${SHOTS_ON_NON_COMPARABLE_TAG} — use clean (no --screenshots) runs for canonical perf benchmarking`,
      );
    }
    return {
      ok: failureReasons.length === 0 && totalBrowserErrors === 0 && totalDesyncErrors === 0,
      environment,
      label,
      bootUrl,
      floors: options.floors,
      motion: options.preset,
      wallDurationMs: Date.now() - wallStart,
      run1,
      run1Settlement,
      baseCamp,
      run2Embark,
      run2MidRunReload,
      run2,
      run2Settlement,
      totalBrowserErrors,
      totalBrowserWarnings,
      totalDesyncErrors,
      extraErrors,
      ...(settlementUiLayoutWarningMap.size > 0
        ? { interPhaseUiLayoutWarnings: Array.from(settlementUiLayoutWarningMap.values()) }
        : {}),
      screenshots,
      ...(perfComparabilityNotes.length > 0 ? { perfComparabilityNotes } : {}),
      failureReasons,
    };
  }
}
