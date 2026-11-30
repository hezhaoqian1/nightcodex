import { CONTENT_PACK } from '../../src/data/content-pack';
import {
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  loadMetaSave,
  loadRunSave,
  type StorageLike,
} from '../../src/save/storage';
import {
  sleep,
  type BrowserErrorEvent,
  type CdpBrowserClient,
  type CdpPage,
  type PlaytestEnvironmentInfo,
} from './cdp';
import {
  deduplicateBrowserErrors,
  installPassiveProbe,
  markGameplayReady,
  readBaseCampSnapshot,
  readDomSnapshot,
  resetPerfBuffers,
  type BaseCampSnapshot,
  type DomSnapshot,
} from './probe';
import {
  captureTaggedScreenshot,
  configureMotionPreset,
  playRunOnPage,
  validateBattleEntries,
  verifyMotionPreset,
  waitForAppReady,
  waitForBaseCampOpen,
  waitForDomSync,
  waitForSettlementSettled,
  type MotionPreset,
  type PlaythroughSummary,
} from './playthrough';
import { createShadowRun, createShadowRunFromMeta, hashShadow } from './strategy';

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
  readonly errors: readonly string[];
}

export interface CampaignMidRunReloadCheck {
  readonly triggered: boolean;
  readonly passed: boolean;
  readonly trigger: 'battle_exit' | 'floor_descend' | null;
  readonly floor: number | null;
  readonly stepCount: number | null;
  readonly relicCount: number | null;
  readonly savedRunStatus: string | null;
  readonly expectedHash: string | null;
  readonly savedHash: string | null;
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
  readonly screenshots: readonly string[];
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

async function verifySettlementAndStorage(
  page: CdpPage,
  expectedOutcome: 'victory' | 'gameover',
  expectedRunsAttempted: number,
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
  if (settlement.unlockBannerVisible && !settlement.unlockBannerDing) {
    errors.push(`[${context}] .nc-settlement-unlock-banner visible but data-ding !== "true"`);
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

  if (metaRes.status !== 'ok') {
    errors.push(
      `[${context}] loadMetaSave failed: status=${metaRes.status}${metaRes.status === 'corrupted' ? ` (${metaRes.reason})` : ''}`,
    );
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
    runSlotCleared,
    metaStatus: metaRes.status,
    runsAttempted,
    runsCompleted,
    codexPactedCount,
    lastRunSummaryPresent,
    errors,
  };
}

/**
 * Executes a real-browser persistent 2-run campaign on ONE `CdpPage` starting from clean `localStorage`:
 * Run 1 (seed 20261128) -> Settlement -> [B] Base Camp -> Loadout Edit -> F5 Reload in Base Camp ->
 * [Enter] Embark Run 2 (seed 20261129) -> Mid-Run F5 Resume -> Run 2 Completion -> Settlement.
 */
export async function runBaseCampCampaign(
  options: RunBaseCampCampaignOptions,
): Promise<CampaignReport> {
  const wallStart = Date.now();
  const label = options.label ?? 'campaign';
  // Keep URL query-free on default 5-floor runs so ExploreScene enables persistRun=true & persistMeta=true.
  const bootUrl =
    options.floors === 5 ? `${options.baseUrl}/` : `${options.baseUrl}/?floors=${options.floors}`;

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
    await sleep(60);
    await markGameplayReady(page);

    const shadowRun1 = createShadowRun(DEFAULT_CAMPAIGN_SEED, options.floors);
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
      screenshotsDir: null,
      initialCdpErrorOffset: cdpErrorCursor,
      initialCdpWarningOffset: cdpWarningCursor,
    });
    cdpErrorCursor = page.getCdpErrors().length;
    cdpWarningCursor = page.getCdpWarnings().length;
    await syncProbeErrorCursor();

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
    if (!run1.motionVerification.passed) {
      failureReasons.push(`${run1.runLabel}: motion verification failed`);
    }
    failureReasons.push(...validateBattleEntries([run1], options.preset));
    if (run1.outcome !== 'victory' && run1.outcome !== 'gameover') {
      failureReasons.push(
        `${run1.runLabel}: ended with outcome="${run1.outcome}" instead of victory/gameover`,
      );
      return buildFinalReport();
    }

    // =========================================================================
    // Step 2: Run 1 Settlement & Persistent Storage Check
    // =========================================================================
    run1Settlement = await verifySettlementAndStorage(page, run1.outcome, 1, `${label}/run1-settlement`);
    await sleep(60);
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
    await captureShot('basecamp-initial');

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
    if (curSnap.unlockedNonSelectedStarterIds.length > 0) {
      const newStarterId = curSnap.unlockedNonSelectedStarterIds[0]!;
      let removedSlot3: string | null = null;
      if (curSnap.squadSpeciesIds.length >= 3) {
        const slot3Id = curSnap.squadSpeciesIds[2]!;
        const removeSel = `button.nc-basecamp-remove-btn[data-species-id=${JSON.stringify(slot3Id)}]`;
        const clickedRemove = await page.clickSelector(removeSel);
        if (!clickedRemove) {
          bcErrors.push(`[${label}/basecamp] Failed to click slot 3 remove button ${removeSel}`);
        } else {
          removedSlot3 = slot3Id;
          await sleep(80);
        }
      }
      const starterSel = `button.nc-starter-card--unlocked[data-species-id=${JSON.stringify(newStarterId)}]`;
      const clickedStarter = await page.clickSelector(starterSel);
      if (!clickedStarter) {
        bcErrors.push(`[${label}/basecamp] Failed to click unlocked starter card ${starterSel}`);
      } else {
        await sleep(80);
        curSnap = await readBaseCampSnapshot(page);
        if (!curSnap.squadSpeciesIds.includes(newStarterId)) {
          bcErrors.push(
            `[${label}/basecamp] Starter "${newStarterId}" did not enter squad (squad=[${curSnap.squadSpeciesIds.join(', ')}])`,
          );
        } else {
          squadAction =
            removedSlot3 !== null
              ? `replaced:${removedSlot3}->${newStarterId}`
              : `added:${newStarterId}`;
        }
      }
    } else if (curSnap.squadSpeciesIds.length >= 2) {
      const slot2Id = curSnap.squadSpeciesIds[1]!;
      const promoteSel = `button.nc-basecamp-promote-btn[data-species-id=${JSON.stringify(slot2Id)}]`;
      const clickedPromote = await page.clickSelector(promoteSel);
      if (!clickedPromote) {
        bcErrors.push(`[${label}/basecamp] Failed to click slot 2 promote button ${promoteSel}`);
      } else {
        await sleep(80);
        curSnap = await readBaseCampSnapshot(page);
        if (curSnap.squadSpeciesIds[0] !== slot2Id) {
          bcErrors.push(
            `[${label}/basecamp] Promoting "${slot2Id}" did not move it to slot 1 (squad=[${curSnap.squadSpeciesIds.join(', ')}])`,
          );
        } else {
          squadAction = `promoted_slot2:${slot2Id}`;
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
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      bcErrors.push(`[${label}/basecamp-f5] Base Camp failed to reopen after F5 reload: ${msg}`);
    }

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
    await drainInterPhaseErrors();
    await resetPerfBuffers(page);

    const metaBeforeRun2 = postF5MetaRes.data;
    const expectedRun2Seed = ((DEFAULT_CAMPAIGN_SEED + metaBeforeRun2.runsAttempted) >>> 0) || 1;
    const shadowRun2 = createShadowRunFromMeta(expectedRun2Seed, options.floors, metaBeforeRun2);
    const expectedRun2Hash = hashShadow(shadowRun2);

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

    const embarkSlots = await readBrowserStorageSlots(page);
    const embarkRunSave = loadRunSave(createMemoryStorage(embarkSlots));
    let savedSeed: number | null = null;
    let savedStateHash: string | null = null;
    if (embarkRunSave.status !== 'ok') {
      embarkErrors.push(
        `[${label}/run2-embark] loadRunSave failed right after embark: status=${embarkRunSave.status}${embarkRunSave.status === 'corrupted' ? ` (${embarkRunSave.reason})` : ''}`,
      );
    } else {
      savedSeed = embarkRunSave.data.state.seed;
      savedStateHash = hashShadow(embarkRunSave.data.state);
      if (savedSeed !== expectedRun2Seed) {
        embarkErrors.push(
          `[${label}/run2-embark] saved Run 2 seed=${savedSeed} !== expected ${expectedRun2Seed}`,
        );
      }
      if (savedStateHash !== expectedRun2Hash) {
        embarkErrors.push(
          `[${label}/run2-embark] saved Run 2 stateHash=${savedStateHash} !== shadow ${expectedRun2Hash}`,
        );
      }
    }

    run2Embark = {
      passed: embarkErrors.length === 0,
      expectedSeed: expectedRun2Seed,
      savedSeed,
      expectedStateHash: expectedRun2Hash,
      savedStateHash,
      runSaveStatus: embarkRunSave.status,
      embarkedViaEnter,
      errors: embarkErrors,
    };

    if (!run2Embark.passed) {
      failureReasons.push(...embarkErrors);
      await drainInterPhaseErrors();
      return buildFinalReport();
    }

    // Verify motion preset (non-mutating; ui-reduced persisted across reload via localStorage)
    const motion2 = await verifyMotionPreset(page, options.preset);
    await sleep(60);
    await markGameplayReady(page);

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
      initialCdpErrorOffset: cdpErrorCursor,
      initialCdpWarningOffset: cdpWarningCursor,
      initialProbeErrorOffset: probeErrorCursor,
      midRunReloadOnce: async ({ shadow, trigger, capturePreReloadSegment }) => {
        const reloadErrors: string[] = [];
        const expectedHash = hashShadow(shadow);
        const preReloadSlots = await readBrowserStorageSlots(page);
        const preReloadSave = loadRunSave(createMemoryStorage(preReloadSlots));
        let savedHash: string | null = null;
        if (preReloadSave.status !== 'ok') {
          reloadErrors.push(
            `[${label}-run2/midRunF5/${trigger}] loadRunSave before F5 failed: status=${preReloadSave.status}${preReloadSave.status === 'corrupted' ? ` (${preReloadSave.reason})` : ''}`,
          );
        } else {
          savedHash = hashShadow(preReloadSave.data.state);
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
        }

        // Capture pre-reload telemetry immediately before page.reload() so zero probe errors/frames are dropped.
        await capturePreReloadSegment();
        await page.reload();
        let resumedDom: DomSnapshot | null = null;
        let resumedWithoutBaseCamp = false;
        let domSyncedAfterReload = false;

        try {
          const readyDom = await waitForAppReady(page, 15000);
          resumedWithoutBaseCamp = !readyDom.baseCampOpen;
          if (!resumedWithoutBaseCamp) {
            reloadErrors.push(
              `[${label}-run2/midRunF5/${trigger}] Mid-run F5 opened Base Camp instead of resuming Run 2 from ${RUN_STORAGE_KEY}`,
            );
          }
          const syncRes = await waitForDomSync(
            page,
            shadow,
            {
              checkCoords: true,
              context: `${label}-run2/midRunF5Resume`,
            },
            2000,
          );
          resumedDom = syncRes.dom;
          domSyncedAfterReload = syncRes.errors.length === 0;
          reloadErrors.push(...syncRes.errors);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          reloadErrors.push(`[${label}-run2/midRunF5/${trigger}] Reload readiness failed: ${msg}`);
        }

        await sleep(60);
        try {
          await markGameplayReady(page);
        } catch {
          // Ignore if reload failed and probe is unavailable.
        }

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
          resumedWithoutBaseCamp,
          domSyncedAfterReload,
          errors: reloadErrors,
        };

        return {
          passed: midRunCheck.passed,
          errors: reloadErrors,
          resumedDom,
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
        `${run2.runLabel}: mid-run F5 reload was never triggered (Run 2 ended before battle exit or floor descent)`,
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
    if (!run2.motionVerification.passed) {
      failureReasons.push(`${run2.runLabel}: motion verification failed after Base Camp F5`);
    }
    failureReasons.push(...validateBattleEntries([run2], options.preset));
    if (run2.outcome !== 'victory' && run2.outcome !== 'gameover') {
      failureReasons.push(
        `${run2.runLabel}: ended with outcome="${run2.outcome}" instead of victory/gameover`,
      );
      await drainInterPhaseErrors();
      return buildFinalReport();
    }

    // Run 2 Settlement & Storage Check (runsAttempted === 2, run.v1 === null)
    run2Settlement = await verifySettlementAndStorage(page, run2.outcome, 2, `${label}/run2-settlement`);
    await sleep(60);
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
    return {
      ok: failureReasons.length === 0 && totalBrowserErrors === 0 && totalDesyncErrors === 0,
      environment: options.environment,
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
      screenshots,
      failureReasons,
    };
  }
}
