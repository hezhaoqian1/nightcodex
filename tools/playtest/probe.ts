import {
  CANONICAL_MIN_60HZ,
  effectiveHzFromMedianMs,
  resolveEffectiveMeasuredHz,
  sleep,
  type BrowserErrorEvent,
  type CdpPage,
} from './cdp';

const MAX_ATTRIBUTED_PERF_EVENTS = 16;

export interface PerfSpikeAttribution {
  readonly segmentIndex?: number;
  readonly floor: number | null;
  readonly step: number | null;
  readonly screen:
    | 'battle'
    | 'codex'
    | 'chronicle'
    | 'basecamp'
    | 'settlement'
    | 'shrine'
    | 'sanctuary'
    | 'vault'
    | 'altar'
    | 'elite_trial'
    | 'pact_replace'
    | 'explore'
    | 'unknown';
  readonly battleTurn?: number | null;
  readonly lastKey: string | null;
  readonly msSinceLastKey: number | null;
  readonly whisper: string | null;
}

export interface AttributedLongTaskEvent extends PerfSpikeAttribution {
  readonly startTimeMs: number;
  readonly durationMs: number;
  readonly name: string;
}

export interface AttributedSlowFrameEvent extends PerfSpikeAttribution {
  readonly startTimeMs: number;
  readonly deltaMs: number;
}

export interface FramePacingSummary {
  readonly totalFrames: number;
  readonly medianMs: number;
  readonly effectiveHz: number;
  readonly maxFrameMs: number;
  readonly p95Ms: number;
  readonly p99Ms: number;
  readonly over20ms: number;
  readonly over33ms: number;
  readonly over50ms: number;
  readonly droppedFramesVsMedian: number;
  readonly maxExcessOverMedianMs: number;
  readonly bootFrames: number;
  readonly bootMaxFrameMs: number;
  readonly slowFramesOver50ms?: readonly AttributedSlowFrameEvent[];
}

export interface LongTaskSummary {
  readonly supported: boolean;
  readonly bootCount: number;
  readonly bootMaxMs: number;
  readonly gameplayCount: number;
  readonly gameplayMaxMs: number;
  readonly gameplayTotalMs: number;
  readonly totalCount: number;
  readonly maxDurationMs: number;
  readonly gameplayEvents?: readonly AttributedLongTaskEvent[];
}

export interface WalkSampleMetrics {
  readonly kind: 'single-step' | 'continuous-hold';
  readonly snapThresholdPx: number;
  readonly activeFrames: number;
  readonly totalSessionFrames: number;
  readonly frameDeltasPx: readonly number[];
  readonly totalDistancePx: number;
  readonly meanPxPerFrame: number;
  readonly maxPxPerFrame: number;
  readonly zeroMoveFrames: number;
  readonly snapFrames: number;
  readonly selfShiftCount: number;
  readonly cacheFullRebuilds: number;
  readonly tilesWalked?: number;
  readonly syncVerified?: boolean;
}

export interface BlitStatus {
  readonly hasBlit: boolean;
  readonly worldX: number | null;
  readonly worldY: number | null;
  readonly rafSeq: number;
  readonly lastMoveRafSeq: number;
}

export const MIN_BATTLE_ENTRY_FRAMES_FOR_OWN_HZ = 1;

export interface BattleEntryMetric {
  readonly battleIndex: number;
  readonly segmentBattleIndex?: number;
  readonly segmentMedianMs?: number;
  readonly segmentEffectiveHz?: number;
  readonly floor: number;
  readonly isBoss: boolean;
  readonly speciesId: string;
  readonly expectedTotalMs: number;
  readonly expectedInputUnlockMs?: number;
  readonly hudVisibleMs: number;
  readonly entranceDurationMs: number;
  readonly frameCount: number;
  readonly medianMs: number;
  readonly effectiveHz?: number;
  readonly maxFrameMs: number;
  readonly p95FrameMs: number;
  readonly droppedFramesVsMedian: number;
  readonly maxExcessOverMedianMs: number;
  readonly framesOver20ms: number;
  readonly framesOver33ms: number;
  readonly framesOver50ms: number;
  readonly longTasksCount: number;
  readonly longTasksMaxMs: number;
}

export interface BattleEntryStatus {
  readonly active: boolean;
  readonly hudVisible: boolean;
  readonly hudVisibleMs: number | null;
  readonly clampedElapsedSinceHudMs: number;
  readonly wallElapsedMs: number;
  readonly expectedTotalMs: number;
  readonly expectedInputUnlockMs?: number;
  readonly exactHudThresholdMs: number;
  readonly readyForInput: boolean;
}

export interface DomPartySlotSnapshot {
  readonly index: number;
  readonly empty: boolean;
  readonly active: boolean;
  readonly name: string;
  readonly hpText: string;
  readonly hp: number | null;
  readonly maxHp: number | null;
}

export interface UiLayoutOverflowSample {
  readonly kind:
    | 'whisper_overflow'
    | 'whisper_bar_line_clamp_sliver'
    | 'synergy_strip_overflow'
    | 'synergy_pill_clipped'
    | 'synergy_overflow_cue_missing'
    | 'relic_overflow_cue_missing'
    | 'target_popover_overflow_cue_missing'
    | 'pact_popover_overflow_uncued'
    | 'coach_strip_overflow'
    | 'coach_relic_overlap'
    | 'coach_relic_flush_contact'
    | 'pact_replace_affix_clipped'
    | 'pact_replace_diff_overflow'
    | 'battle_popover_overflow'
    | 'modal_card_overflow'
    | 'codex_grid_overflow_cue_missing'
    | 'codex_sections_overflow'
    | 'condition_pill_overflow'
    | 'shrine_card_overflow'
    | 'battle_log_drawer_stale_count'
    | 'whisper_bar_modal_bleed'
    | 'floor_chip_overflow'
    | 'topbar_overflow';
  readonly selector: string;
  readonly axis: 'x' | 'y';
  readonly scrollPx: number;
  readonly clientPx: number;
  readonly sampleText: string;
}

/**
 * Classifies whether a `UiLayoutOverflowSample['kind']` represents a hard UI layout contract
 * violation that MUST fail automated playtest gates (`EXIT=1`).
 *
 * `synergy_pill_clipped` (horizontal scroll via `overflow-x: auto` is intentional as long as
 * `.nc-synergy-overflow-cue` is active; missing/clipped cues are caught separately by
 * `synergy_overflow_cue_missing`) and `coach_relic_flush_contact` (sub-2px flush contact between
 * battle coach strip and relic panel without overlap; actual overlap is caught separately by hard
 * violation `coach_relic_overlap`) remain informational.
 * `pact_popover_overflow_uncued` (`[R135-Play-1]`) was promoted to a hard violation
 * after `@mon-ui R69-B8O` (`ac07d0f6`) closed `[R135-Play-1]`; `whisper_bar_line_clamp_sliver`
 * (`[QA-Vis-WhisperLineClampSliver][P2]`) was promoted in `R58` after `@mon-ui R69-B9B`
 * (`5ae1d429`) closed the 3rd-line sliver (`R110-vis` `1 -> 0`, `Visual QA R110` `0 px`); and
 * `condition_pill_overflow` (`[R156-Play-1]`) & `codex_sections_overflow` (`[R154-Play-1]`) were
 * promoted in `R63` after `@mon-ui R69-B9G` (`a7e4dc0f`, Batch 12W `05b262b7`) closed both to `0`
 * across all `184+8` live checkpoints (`R122-vis` + `Visual QA R122 3/3 PASS` + `@mon-core 16780`);
 * `shrine_card_overflow` (`07-shrine` 720p card/inline-pill bounds) was added as a hard gate in `R65`
 * after `@mon-ui R69-B9H` (`4469ade9`) & `Visual QA R124` signed off 0px cross-card skew; and
 * `battle_log_drawer_stale_count` (`@mon-core [R161-Play-2]`) was promoted to a HARD gate in `R70`
 * after `@mon-ui` Push #56–#58 (`R69-B9J/B9K/B9L`, Batch 13K `2458766e`) cleared it `160 -> 0` across
 * all `128` live checkpoints (`R134-vis EXIT=0 PASS` + `Visual QA R134 3/3 PASS`).
 */
export function isHardUiLayoutViolationKind(kind: UiLayoutOverflowSample['kind']): boolean {
  switch (kind) {
    case 'synergy_pill_clipped':
    case 'coach_relic_flush_contact':
      return false;
    case 'battle_log_drawer_stale_count':
    case 'condition_pill_overflow':
    case 'codex_sections_overflow':
    case 'shrine_card_overflow':
    case 'whisper_bar_line_clamp_sliver':
    case 'whisper_overflow':
    case 'synergy_strip_overflow':
    case 'synergy_overflow_cue_missing':
    case 'relic_overflow_cue_missing':
    case 'target_popover_overflow_cue_missing':
    case 'pact_popover_overflow_uncued':
    case 'coach_strip_overflow':
    case 'coach_relic_overlap':
    case 'pact_replace_affix_clipped':
    case 'pact_replace_diff_overflow':
    case 'battle_popover_overflow':
    case 'modal_card_overflow':
    case 'codex_grid_overflow_cue_missing':
    case 'whisper_bar_modal_bleed':
    case 'floor_chip_overflow':
    case 'topbar_overflow':
      return true;
    default: {
      const _exhaustive: never = kind;
      return Boolean(_exhaustive);
    }
  }
}

export interface DomSnapshot {
  readonly ready: boolean;
  readonly floorBadgeText: string;
  readonly floor: number | null;
  readonly maxFloors: number | null;
  readonly stepCount: number | null;
  readonly relicCount: number | null;
  readonly relicIds: readonly string[];
  readonly codexPactedCount: number | null;
  readonly minimapHidden: boolean;
  readonly minimapHearthLegendVisible?: boolean;
  readonly minimapBrazierLegendVisible?: boolean;
  readonly floorTelemetryVisible?: boolean;
  readonly floorTelemetryVaultCount?: number;
  readonly floorTelemetryTrapCount?: number;
  readonly floorTelemetryAltarCount?: number;
  readonly floorTelemetryEliteTrialCount?: number;
  readonly floorTelemetrySecretRoomCount?: number;
  readonly floorThemeChipText?: string | null;
  readonly floorThemeRuleId?: string | null;
  readonly floorThemeTidePhase?: string | null;
  readonly playerX: number | null;
  readonly playerY: number | null;
  readonly motionBtnText: string;
  readonly motionBtnTitle: string;
  readonly motionAttr: string | null;
  readonly osReducedMedia: boolean;
  readonly bindingBarVisible: boolean;
  readonly bindingTargetName: string;
  readonly bindingChancePct: number | null;
  readonly bindingBonusPct?: number | null;
  readonly conditionPillState: 'hidden' | 'met' | 'unmet';
  readonly battleFleeDisabled?: boolean | null;
  readonly battleTurn?: number | null;
  readonly battleOutroActive?: boolean;
  readonly battleActionsVisible?: boolean;
  readonly battleTargetBtnVisible?: boolean;
  readonly battleActionHintVisible?: boolean;
  readonly battleVisibleEnabledActionBtnCount?: number;
  readonly pactHintVisible?: boolean;
  readonly pactHintText?: string;
  readonly whisperBarVisible?: boolean;
  readonly whisperTick?: number | null;
  readonly whisperText?: string;
  readonly battleChasePillVisible: boolean;
  readonly baseCampOpen: boolean;
  readonly shrineOpen: boolean;
  readonly sanctuaryOpen: boolean;
  readonly vaultOpen?: boolean;
  readonly vaultOptionCount?: number;
  readonly altarOpen?: boolean;
  readonly altarOptionCount?: number;
  readonly eliteTrialOpen?: boolean;
  readonly eliteTrialOptionCount?: number;
  readonly relicSynergyActiveCount?: number;
  readonly pactReplaceOpen: boolean;
  readonly pactReplaceRecommendedSlot?: number | null;
  readonly uiLayoutOverflows?: readonly UiLayoutOverflowSample[];
  readonly settlementOpen: boolean;
  readonly settlementOutcome: 'victory' | 'gameover' | null;
  readonly partySlots: readonly DomPartySlotSnapshot[];
}

export interface BaseCampChipSnapshot {
  readonly id: string;
  readonly label: string;
  readonly locked: boolean;
  readonly selected: boolean;
  readonly ariaPressed: string | null;
  readonly ariaDisabled: string | null;
  readonly disabled: boolean;
}

export interface BaseCampSquadSlotSnapshot {
  readonly slotNumber: number;
  readonly speciesId: string;
  readonly canPromote: boolean;
  readonly canRemove: boolean;
}

export interface BaseCampUnlockPillSnapshot {
  readonly id: string;
  readonly title: string;
  readonly ding: boolean;
}

export interface BaseCampRosterCardSnapshot {
  readonly speciesId: string;
  readonly disabled: boolean;
  readonly justUnlocked: boolean;
  readonly quickSwap: boolean;
  readonly actionHintText: string;
}

export interface BaseCampSnapshot {
  readonly open: boolean;
  readonly careerPillText: string;
  readonly resonanceText: string;
  readonly harvestSummaryText: string;
  readonly sealedHarvestCount: number;
  readonly revealedHarvestCount: number;
  readonly unlockPills: readonly BaseCampUnlockPillSnapshot[];
  readonly squadSlots: readonly BaseCampSquadSlotSnapshot[];
  readonly squadSpeciesIds: readonly string[];
  readonly difficultyChips: readonly BaseCampChipSnapshot[];
  readonly selectedDifficultyId: string | null;
  readonly relicChips: readonly BaseCampChipSnapshot[];
  readonly selectedRelicId: string | null;
  readonly loadoutDetailText: string;
  readonly unlockedNonSelectedStarterIds: readonly string[];
  readonly rosterUnlockedCards: readonly BaseCampRosterCardSnapshot[];
  readonly lockedStarterIds: readonly string[];
  readonly lockedStarterCount: number;
  readonly startBtnText: string;
  readonly startBtnDisabled: boolean;
  readonly hasEmojiLock: boolean;
}

export interface SettlementSnapshot {
  readonly open: boolean;
  readonly outcome: 'victory' | 'gameover' | null;
  readonly title: string;
  readonly unrevealedCardCount: number;
  readonly revealedCardCount: number;
  readonly unlockBannerVisible: boolean;
  readonly unlockBannerDing: boolean;
  readonly unlockBannerText: string;
  readonly baseCampBtnVisible: boolean;
}

export interface RawFrameDeltas {
  readonly gameplayFrameDeltas: readonly number[];
  readonly bootFrameDeltas: readonly number[];
}

export interface ProbeTelemetrySnapshot {
  readonly errors: readonly BrowserErrorEvent[];
  readonly warnings: readonly BrowserErrorEvent[];
  readonly framePacing: FramePacingSummary;
  readonly longTasks: LongTaskSummary;
  readonly battleEntries: readonly BattleEntryMetric[];
  readonly resumeTimeoutCount?: number;
  readonly segmentHzDriftPct?: number;
  readonly segmentHzDriftWarning?: string;
}

export interface ProbeTelemetrySegment extends ProbeTelemetrySnapshot {
  readonly rawFrames: RawFrameDeltas;
}

/**
 * Passive browser telemetry probe injected via `Page.addScriptToEvaluateOnNewDocument`.
 * Performs zero game logic mutations and zero changes to `src/**`.
 */
export const PASSIVE_PROBE_SCRIPT = `(() => {
  if (window.__ncPlaytestProbe) return;

  const round2 = (v) => {
    if (!Number.isFinite(v)) return 0;
    const rounded = Math.round(v * 100) / 100;
    return rounded === 0 ? 0 : rounded;
  };
  const round2PreserveInvalid = (v) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return Number.NaN;
    const rounded = Math.round(v * 100) / 100;
    return rounded === 0 ? 0 : rounded;
  };
  const percentile = (sorted, q) => {
    if (sorted.length === 0) return 0;
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * q) - 1));
    return sorted[idx];
  };

  const probeErrors = [];
  window.addEventListener('error', (ev) => {
    probeErrors.push({
      source: 'window-error',
      message: String(ev.message || (ev.error && ev.error.message) || 'window error'),
      detail: ev.filename ? (ev.filename + ':' + ev.lineno + ':' + ev.colno) : undefined,
      timestampMs: Date.now(),
    });
  });
  window.addEventListener('unhandledrejection', (ev) => {
    const r = ev.reason;
    const msg = r instanceof Error ? (r.stack || r.message) : String(r);
    probeErrors.push({
      source: 'unhandledrejection',
      message: msg,
      timestampMs: Date.now(),
    });
  });

  // Passive zero-reflow spike attribution (ONLY invoked on >=50ms gameplay LongTasks or >50ms gameplay frames).
  const MAX_ATTRIBUTED_EVENTS = 16;
  const MAX_ATTRIBUTED_LONG_TASKS = 256;
  const MAX_RECENT_KEYS = 8;
  const recentKeys = [];
  window.addEventListener(
    'keydown',
    (ev) => {
      const rawKey = ev ? String(ev.code || ev.key || '').slice(0, 24) : '';
      if (rawKey.length > 0) {
        recentKeys.push({ key: rawKey, ts: performance.now() });
        if (recentKeys.length > MAX_RECENT_KEYS) {
          recentKeys.shift();
        }
      }
    },
    { capture: true, passive: true },
  );

  // Perf pause-window tracking (declared before PerformanceObserver so queued LongTask callbacks can query pause overlap with zero TDZ risk).
  const perfPauseWindows = [];
  let pauseDepth = 0;
  let pauseEpoch = 0;
  let activeResumeWaitEpoch = -1;
  let activeResumeWaitPromise = null;
  let cancelActiveResumeWait = null;
  let activePerfPauseStart = null;
  let activePerfResumeTs = null;
  let skipGameplayRafRemaining = 0;
  let resumeTimeoutCount = 0;
  // Cap post-resume pause-window extension at 24ms (< 25ms = half of W3C 50ms LongTask minimum):
  // covers a 60Hz drain frame (16.7ms) + positive BeginMainFrame skew (<= +7.3ms) while guaranteeing
  // ZERO post-resume LongTasks starting at >= resumeFloor can ever exceed 50% overlap and get erased.
  const MAX_POST_RESUME_RAF_DRAIN_MS = 24;

  const getActivePerfPauseEnd = (includeLiveDrain = false) => {
    if (activePerfPauseStart === null) {
      return null;
    }
    if (pauseDepth === 0 && activePerfResumeTs !== null) {
      if (includeLiveDrain) {
        const drainCap = activePerfResumeTs + MAX_POST_RESUME_RAF_DRAIN_MS;
        const now = performance.now();
        const liveDrainEnd = Number.isFinite(now) ? Math.min(now, drainCap) : activePerfResumeTs;
        return Math.max(activePerfPauseStart, activePerfResumeTs, liveDrainEnd);
      }
      return Math.max(activePerfPauseStart, activePerfResumeTs);
    }
    return Math.max(activePerfPauseStart, performance.now());
  };

  const collectPauseIntervals = (includeLiveDrain = false) => {
    const out = [];
    for (let i = 0; i < perfPauseWindows.length; i += 1) {
      const w = perfPauseWindows[i];
      if (w && Number.isFinite(w.startTs) && Number.isFinite(w.endTs) && w.endTs > w.startTs) {
        out.push([w.startTs, w.endTs]);
      }
    }
    const activeEnd = getActivePerfPauseEnd(includeLiveDrain);
    if (
      activePerfPauseStart !== null &&
      activeEnd !== null &&
      Number.isFinite(activePerfPauseStart) &&
      Number.isFinite(activeEnd) &&
      activeEnd > activePerfPauseStart
    ) {
      out.push([activePerfPauseStart, activeEnd]);
    }
    return out;
  };

  const sumMergedPauseOverlapMs = (startMs, endMs, includeLiveDrain = false) => {
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || !(endMs > startMs)) {
      return 0;
    }
    const intervals = collectPauseIntervals(includeLiveDrain);
    const clamped = [];
    for (let i = 0; i < intervals.length; i += 1) {
      const pair = intervals[i];
      const ovStart = Math.max(startMs, pair[0]);
      const ovEnd = Math.min(endMs, pair[1]);
      if (ovEnd > ovStart) {
        clamped.push([ovStart, ovEnd]);
      }
    }
    if (clamped.length === 0) {
      return 0;
    }
    if (clamped.length === 1) {
      return clamped[0][1] - clamped[0][0];
    }
    clamped.sort((a, b) => a[0] - b[0]);
    let mergedStart = clamped[0][0];
    let mergedEnd = clamped[0][1];
    let total = 0;
    for (let i = 1; i < clamped.length; i += 1) {
      const cur = clamped[i];
      if (cur[0] <= mergedEnd) {
        if (cur[1] > mergedEnd) {
          mergedEnd = cur[1];
        }
      } else {
        total += mergedEnd - mergedStart;
        mergedStart = cur[0];
        mergedEnd = cur[1];
      }
    }
    total += mergedEnd - mergedStart;
    return total;
  };

  const isInPerfPauseWindow = (startMs, durationMs, includeLiveDrain = false) => {
    if (!Number.isFinite(startMs) || !Number.isFinite(durationMs) || durationMs < 0) {
      return false;
    }
    if (durationMs === 0) {
      const intervals = collectPauseIntervals(includeLiveDrain);
      for (let i = 0; i < intervals.length; i += 1) {
        if (startMs >= intervals[i][0] && startMs < intervals[i][1]) {
          return true;
        }
      }
      return false;
    }
    return (
      sumMergedPauseOverlapMs(startMs, startMs + durationMs, includeLiveDrain) > durationMs * 0.5
    );
  };

  // Intentionally omits includeLiveDrain (default false): post-resume unpaused wall gap before
  // onRaf belongs to live entrance elapsed time (audit-r11:1417), unlike LongTask pause overlap.
  const elapsedUnpausedMs = (startTs, endTs) => {
    if (!Number.isFinite(startTs) || !Number.isFinite(endTs) || !(endTs > startTs)) {
      return 0;
    }
    return Math.max(0, endTs - startTs - sumMergedPauseOverlapMs(startTs, endTs));
  };

  const isElVisibleNoReflow = (el) =>
    Boolean(
      el &&
        !el.hidden &&
        !(typeof el.closest === 'function' && el.closest('[hidden]')),
    );

  const readZeroReflowAttribution = (windowStartTs, windowEndTs, mode) => {
    let floor = null;
    let step = null;
    let screen = 'unknown';
    let battleTurn = null;
    let whisper = null;
    let matchedKey = null;
    let msSinceLastKey = null;
    const hasStart = Number.isFinite(windowStartTs);
    const upperTs = Number.isFinite(windowEndTs)
      ? windowEndTs
      : hasStart
        ? windowStartTs
        : Infinity;
    if (hasStart && mode === 'slowframe') {
      let inWindowKey = null;
      for (let i = 0; i < recentKeys.length; i += 1) {
        const k = recentKeys[i];
        if (k && Number.isFinite(k.ts) && k.ts >= windowStartTs && k.ts <= upperTs) {
          inWindowKey = k;
          break;
        }
      }
      if (inWindowKey !== null) {
        matchedKey = inWindowKey.key;
        msSinceLastKey = round2(windowStartTs - inWindowKey.ts);
      } else {
        for (let i = recentKeys.length - 1; i >= 0; i -= 1) {
          const k = recentKeys[i];
          if (k && Number.isFinite(k.ts) && k.ts < windowStartTs) {
            matchedKey = k.key;
            msSinceLastKey = round2(windowStartTs - k.ts);
            break;
          }
        }
      }
    } else if (hasStart) {
      let preKey = null;
      for (let i = recentKeys.length - 1; i >= 0; i -= 1) {
        const k = recentKeys[i];
        if (k && Number.isFinite(k.ts) && k.ts <= windowStartTs) {
          preKey = k;
          break;
        }
      }
      let inWindowKey = null;
      for (let i = 0; i < recentKeys.length; i += 1) {
        const k = recentKeys[i];
        if (k && Number.isFinite(k.ts) && k.ts > windowStartTs && k.ts <= upperTs) {
          inWindowKey = k;
          break;
        }
      }
      const preGap = preKey !== null ? windowStartTs - preKey.ts : Infinity;
      const inGap = inWindowKey !== null ? inWindowKey.ts - windowStartTs : Infinity;
      // In Chromium/Blink, a synchronous keydown-triggered LongTask starts at WillProcessTask
      // just before JS capture keydown records performance.now() (inGap ~0.05..16ms). Prefer
      // that task-entry key when strictly closer to windowStartTs than preKey, while preserving
      // preKey for delayed tasks (preGap <= inGap) or late buffered keys (inGap > 16ms).
      if (inWindowKey !== null && inGap <= 16 && inGap < preGap) {
        matchedKey = inWindowKey.key;
        msSinceLastKey = round2(windowStartTs - inWindowKey.ts);
      } else if (preKey !== null && (preGap <= 500 || inWindowKey === null)) {
        matchedKey = preKey.key;
        msSinceLastKey = round2(Math.max(0, preGap));
      } else if (inWindowKey !== null) {
        matchedKey = inWindowKey.key;
        msSinceLastKey = round2(windowStartTs - inWindowKey.ts);
      }
    } else {
      for (let i = recentKeys.length - 1; i >= 0; i -= 1) {
        const k = recentKeys[i];
        if (k && Number.isFinite(k.ts) && k.ts <= upperTs) {
          matchedKey = k.key;
          msSinceLastKey = null;
          break;
        }
      }
    }

    if (typeof document !== 'undefined' && document !== null) {
      const q =
        typeof document.querySelector === 'function'
          ? (sel) => document.querySelector(sel)
          : () => null;
      const qAll =
        typeof document.querySelectorAll === 'function'
          ? (sel) => document.querySelectorAll(sel)
          : () => [];

      const floorEl = q('.nc-floor-badge');
      if (floorEl) {
        const floorMatch = /第\\s*(\\d+)\\s*\\/\\s*(\\d+)\\s*层/.exec(
          String(floorEl.textContent || '').trim(),
        );
        if (floorMatch) {
          const parsedFloor = Number.parseInt(floorMatch[1], 10);
          if (Number.isInteger(parsedFloor)) {
            floor = parsedFloor;
          }
        }
      }

      const metaPills = qAll('.nc-topbar-left .nc-meta-pill');
      if (metaPills && typeof metaPills.length === 'number') {
        for (let i = 0; i < metaPills.length; i += 1) {
          const pill = metaPills[i];
          if (!pill || typeof pill.querySelector !== 'function') continue;
          const labelSpan = pill.querySelector('span');
          if (labelSpan && String(labelSpan.textContent || '').trim() === '步数') {
            const strongEl = pill.querySelector('strong');
            const parsed = strongEl
              ? Number.parseInt(String(strongEl.textContent || '').trim(), 10)
              : NaN;
            if (Number.isInteger(parsed) && parsed >= 0) {
              step = parsed;
            }
            break;
          }
        }
      }

      const bindingBarEl = q('.nc-binding-bar');
      const minimapEl = q('.nc-minimap-panel');
      if (isElVisibleNoReflow(q('.nc-codex-backdrop'))) {
        screen = 'codex';
      } else if (isElVisibleNoReflow(q('.nc-chronicle-backdrop'))) {
        screen = 'chronicle';
      } else if (isElVisibleNoReflow(q('.nc-settlement-backdrop'))) {
        screen = 'settlement';
      } else if (isElVisibleNoReflow(q('.nc-basecamp-backdrop'))) {
        screen = 'basecamp';
      } else if (isElVisibleNoReflow(q('.nc-pact-replace-backdrop'))) {
        screen = 'pact_replace';
      } else if (isElVisibleNoReflow(q('.nc-shrine-backdrop'))) {
        screen = 'shrine';
      } else if (isElVisibleNoReflow(q('.nc-sanctuary-backdrop'))) {
        screen = 'sanctuary';
      } else if (isElVisibleNoReflow(q('.nc-vault-backdrop'))) {
        screen = 'vault';
      } else if (isElVisibleNoReflow(q('.nc-altar-backdrop'))) {
        screen = 'altar';
      } else if (isElVisibleNoReflow(q('.nc-elite-trial-backdrop'))) {
        screen = 'elite_trial';
      } else if (isElVisibleNoReflow(bindingBarEl) || Boolean(minimapEl && minimapEl.hidden)) {
        screen = 'battle';
        if (isElVisibleNoReflow(bindingBarEl)) {
          const turnEl = q('.nc-binding-bar .nc-meta-pill');
          if (isElVisibleNoReflow(turnEl)) {
            const tm = /^第\\s*(\\d+)\\s*回合$/.exec(String(turnEl.textContent || '').trim());
            if (tm) {
              const parsedTurn = Number.parseInt(tm[1], 10);
              if (Number.isFinite(parsedTurn)) {
                battleTurn = parsedTurn;
              }
            }
          }
        }
      } else if (isElVisibleNoReflow(floorEl)) {
        screen = 'explore';
      }

      const whisperBarEl = q('.nc-whisper-bar');
      if (isElVisibleNoReflow(whisperBarEl)) {
        const cleaned = String(whisperBarEl.textContent || '')
          .replace(/\\s+/g, ' ')
          .trim()
          .slice(0, 64);
        if (cleaned.length > 0) {
          whisper = cleaned;
        }
      }
    }

    const attr = {
      floor,
      step,
      screen,
      lastKey: matchedKey,
      msSinceLastKey,
      whisper,
    };
    if (screen === 'battle') {
      attr.battleTurn = battleTurn;
    }
    return attr;
  };

  // Long Tasks PerformanceObserver
  const longTasks = [];
  let attributedGameplayLongTasks = 0;
  let longTaskSupported = false;
  let gameplayReadyTs = null;
  let perfResetTs = 0;
  // Intentional anti-masking contract (Audit a7ef3e7f #4 [P1]): any LongTask extending past
  // gameplayReadyTs (rawStart + rawDur > gameplayReadyTs) stalls live post-ready gameplay and
  // MUST classify as gameplay consistently in both PerformanceObserver and summarizeLongTasks.
  const isGameplayLongTask = (rawStart, rawDur) =>
    gameplayReadyTs !== null &&
    Number.isFinite(rawStart) &&
    Number.isFinite(rawDur) &&
    rawStart + rawDur > gameplayReadyTs;
  try {
    if (typeof PerformanceObserver !== 'undefined') {
      const obs = new PerformanceObserver((list) => {
        const entries = list.getEntries();
        for (let i = 0; i < entries.length; i += 1) {
          const entry = entries[i];
          if (
            typeof entry.startTime === 'number' &&
            typeof entry.duration === 'number' &&
            Number.isFinite(entry.startTime) &&
            Number.isFinite(entry.duration) &&
            entry.duration >= 0 &&
            entry.startTime + entry.duration <= perfResetTs
          ) {
            continue;
          }
          const isGameplayCandidate =
            isGameplayLongTask(entry.startTime, entry.duration) &&
            !isInPerfPauseWindow(entry.startTime, entry.duration, true);
          let attr = null;
          if (isGameplayCandidate && attributedGameplayLongTasks < MAX_ATTRIBUTED_LONG_TASKS) {
            attr = readZeroReflowAttribution(
              entry.startTime,
              entry.startTime + entry.duration,
              'longtask',
            );
            attributedGameplayLongTasks += 1;
          }
          longTasks.push({
            rawStartTime: entry.startTime,
            rawDuration: entry.duration,
            startTime: round2PreserveInvalid(entry.startTime),
            duration: round2PreserveInvalid(entry.duration),
            name: String(entry.name || 'longtask'),
            attr,
          });
        }
      });
      obs.observe({ entryTypes: ['longtask'] });
      longTaskSupported = true;
    } else {
      probeErrors.push({
        source: 'probe-error',
        message: 'PerformanceObserver unavailable; cannot observe longtask entries',
        timestampMs: Date.now(),
      });
    }
  } catch (err) {
    longTaskSupported = false;
    const msg = err && err.message ? String(err.message) : String(err);
    probeErrors.push({
      source: 'probe-error',
      message: 'PerformanceObserver longtask observe failed: ' + msg,
      timestampMs: Date.now(),
    });
  }

  // Passive Canvas2D drawImage / clearRect / fillRect observer for static dungeon tile cache blits
  let trackedStaticCanvas = null;
  let sawConnectedViewportCanvas = false;
  let cacheShiftX = 0;
  let cacheShiftY = 0;
  let pendingFullRebuild = false;
  let lastStaticClearRect = null;
  let totalSelfShiftCount = 0;
  let totalFullRebuildCount = 0;
  let latestBlit = null;
  let blitUpdatedSinceLastRaf = false;
  let lastBlitMoveRafSeq = 0;
  let rafSeq = 0;

  const proto = typeof CanvasRenderingContext2D !== 'undefined' ? CanvasRenderingContext2D.prototype : null;
  if (proto && typeof proto.drawImage === 'function') {
    const origDrawImage = proto.drawImage;
    proto.drawImage = function patchedDrawImage() {
      const img = arguments[0];
      if (img && typeof img.width === 'number' && typeof img.height === 'number' && img.width > 1280 && img.height > 720) {
        const targetCanvas = this && this.canvas ? this.canvas : null;
        if (targetCanvas === img && arguments.length >= 3) {
          lastStaticClearRect = null;
          const sx = Number(arguments[1]);
          const sy = Number(arguments[2]);
          if (Number.isFinite(sx) && Number.isFinite(sy)) {
            cacheShiftX += sx;
            cacheShiftY += sy;
            totalSelfShiftCount += 1;
          }
        } else if (
          targetCanvas &&
          targetCanvas !== img &&
          targetCanvas.width === 1280 &&
          targetCanvas.height === 720 &&
          arguments.length === 3
        ) {
          if (targetCanvas.isConnected === true) {
            sawConnectedViewportCanvas = true;
          } else if (targetCanvas.isConnected === false && sawConnectedViewportCanvas) {
            return origDrawImage.apply(this, arguments);
          }
          const dx = Number(arguments[1]);
          const dy = Number(arguments[2]);
          if (Number.isFinite(dx) && Number.isFinite(dy)) {
            if (trackedStaticCanvas !== img) {
              trackedStaticCanvas = img;
              cacheShiftX = 0;
              cacheShiftY = 0;
              lastStaticClearRect = null;
            }
            const nextWorldX = dx + cacheShiftX;
            const nextWorldY = dy + cacheShiftY;
            const moved =
              latestBlit === null ||
              Math.hypot(nextWorldX - latestBlit.worldX, nextWorldY - latestBlit.worldY) > 0.05;
            if (moved) {
              lastBlitMoveRafSeq = rafSeq;
            }
            latestBlit = {
              worldX: nextWorldX,
              worldY: nextWorldY,
              frameSeq: rafSeq,
              ts: performance.now(),
              rebuilt: pendingFullRebuild,
            };
            pendingFullRebuild = false;
            blitUpdatedSinceLastRaf = true;
          }
        }
      }
      return origDrawImage.apply(this, arguments);
    };
  }

  if (proto && typeof proto.clearRect === 'function') {
    const origClearRect = proto.clearRect;
    proto.clearRect = function patchedClearRect(x, y, w, h) {
      const targetCanvas = this && this.canvas ? this.canvas : null;
      if (trackedStaticCanvas !== null && targetCanvas === trackedStaticCanvas) {
        // Incremental dirty-cell patches in src/render/tiles.ts (TileLayerCache) always call clearRect before fillRect.
        lastStaticClearRect = {
          x: Number(x),
          y: Number(y),
          w: Number(w),
          h: Number(h),
        };
      }
      return origClearRect.apply(this, arguments);
    };
  }

  if (proto && typeof proto.fillRect === 'function') {
    const origFillRect = proto.fillRect;
    proto.fillRect = function patchedFillRect(x, y, w, h) {
      const targetCanvas = this && this.canvas ? this.canvas : null;
      if (trackedStaticCanvas !== null && targetCanvas === trackedStaticCanvas) {
        const prevClear = lastStaticClearRect;
        lastStaticClearRect = null;
        const precededByMatchingClear =
          prevClear !== null &&
          prevClear.x <= x &&
          prevClear.y <= y &&
          prevClear.x + prevClear.w >= x + w &&
          prevClear.y + prevClear.h >= y + h;
        // Full cache rebuild in src/render/tiles.ts (TileLayerCache) fills (0, 0, bufW, bufH) WITHOUT a preceding clearRect.
        if (
          !precededByMatchingClear &&
          x === 0 &&
          y === 0 &&
          w >= targetCanvas.width &&
          h >= targetCanvas.height
        ) {
          pendingFullRebuild = true;
          totalFullRebuildCount += 1;
        }
      }
      return origFillRect.apply(this, arguments);
    };
  }

  // Global rAF frame pacing + walk session + battle entrance tracker
  const bootFrameDeltas = [];
  const gameplayFrameDeltas = [];
  const slowFramesOver50ms = [];
  let prevRafTs = null;

  let activeWalkSession = null;

  let activeBattleEntry = null;
  const completedBattleEntries = [];
  let battleEntryCounter = 0;
  let bindingBarObserver = null;
  let observedBindingBar = null;

  // Anchor battle-entry start strictly inside the browser on the triggering keydown event (t = 0ms,
  // zero Node<->Chrome CDP IPC skew, covering the full zoom + ink-wash + HUD fade-in + arrive phases),
  // with fallback to minimap hide / binding-bar unhide if triggered programmatically.
  // Also stamps Base Camp sub-modal cold-open probe keyAnchorTs BEFORE baseCampOverlay.ts's later
  // capture-phase stopImmediatePropagation() handler runs.
  window.addEventListener(
    'keydown',
    (e) => {
      if (activeBattleEntry !== null && activeBattleEntry.entranceActualStartTs === null) {
        activeBattleEntry.entranceActualStartTs = performance.now();
      }
      const subPerf = window.__ncSubModalPerf;
      if (
        subPerf &&
        !subPerf.disposed &&
        subPerf.keyAnchorTs === null &&
        e &&
        e.code === subPerf.expectedKey
      ) {
        subPerf.keyAnchorTs = performance.now();
      }
    },
    true,
  );

  const checkBattleEntered = () => {
    const mm = document.querySelector('.nc-minimap-panel');
    if (mm && mm.hidden) return true;
    const bar = document.querySelector('.nc-binding-bar');
    return Boolean(bar && !bar.hidden);
  };

  const checkBindingBarFull = () => {
    const bar = document.querySelector('.nc-binding-bar');
    return Boolean(bar && !bar.hidden && bar.style.opacity === '' && bar.style.pointerEvents !== 'none');
  };

  const disconnectBindingBarObserver = () => {
    if (bindingBarObserver !== null) {
      try {
        bindingBarObserver.disconnect();
      } catch {
        // Ignore observer disconnect errors.
      }
      bindingBarObserver = null;
    }
    observedBindingBar = null;
  };

  const recordHudVisibleIfReady = () => {
    if (activeBattleEntry === null || activeBattleEntry.hudVisibleAtMs !== null) {
      return;
    }
    if (!checkBindingBarFull()) {
      return;
    }
    const now = performance.now();
    if (activeBattleEntry.entranceActualStartTs === null) {
      activeBattleEntry.entranceActualStartTs = now;
    }
    const hudMs = elapsedUnpausedMs(activeBattleEntry.entranceActualStartTs, now);
    activeBattleEntry.hudVisibleAtMs = hudMs;
    const preHudFrames = activeBattleEntry.preHudFrames;
    const preHudDeltas = activeBattleEntry.preHudFrameDeltas;
    const preHudSorted = preHudDeltas.length > 0 ? preHudDeltas.slice().sort((a, b) => a - b) : [];
    const preHudMedianDt =
      preHudSorted.length > 0
        ? percentile(preHudSorted, 0.5)
        : preHudFrames > 0
          ? activeBattleEntry.preHudWallSum / preHudFrames
          : 16.67;
    const isLowHz =
      preHudFrames >= 4 &&
      Number.isFinite(preHudMedianDt) &&
      preHudMedianDt > 0 &&
      Math.max(1, Math.round(1000 / preHudMedianDt)) < 50;
    activeBattleEntry.postHudPerFrameCap = isLowHz
      ? Math.min(50, Math.max(12, activeBattleEntry.exactHudThresholdMs / preHudFrames))
      : 50;
    const hudOvershootMs = isLowHz
      ? 0
      : Math.max(
          0,
          Math.min(
            50,
            activeBattleEntry.clampedElapsedBeforeHudMs - activeBattleEntry.exactHudThresholdMs,
          ),
        );
    activeBattleEntry.effectiveRemainingAfterHudMs = Math.max(
      0,
      activeBattleEntry.remainingAfterHudMs - hudOvershootMs,
    );
    if (
      activeBattleEntry.effectiveRemainingAfterHudMs <= 0 &&
      activeBattleEntry.entranceFinishedAtMs === null
    ) {
      activeBattleEntry.entranceFinishedAtMs = hudMs;
      activeBattleEntry.entranceFinishedTs = now;
      // MutationObserver runs in the microtask of the HUD-unlock frame BEFORE the browser finishes
      // painting/compositing that frame; capture the very next rAF delta so HUD-unlock paint stalls
      // are never silently dropped when effectiveRemainingAfterHudMs === 0!
      activeBattleEntry.awaitFinalHudFrame = true;
    }
  };

  const ensureBindingBarObserver = () => {
    if (typeof MutationObserver === 'undefined') {
      return;
    }
    const bar = document.querySelector('.nc-binding-bar');
    if (!bar) {
      return;
    }
    if (observedBindingBar === bar && bindingBarObserver !== null) {
      return;
    }
    disconnectBindingBarObserver();
    observedBindingBar = bar;
    bindingBarObserver = new MutationObserver(() => {
      recordHudVisibleIfReady();
    });
    bindingBarObserver.observe(bar, {
      attributes: true,
      attributeFilter: ['hidden', 'style'],
    });
  };

  const onRaf = (ts) => {
    rafSeq += 1;
    const isPerfPaused = pauseDepth > 0;
    const isSkippedPostPauseRaf = !isPerfPaused && skipGameplayRafRemaining > 0;
    if (isSkippedPostPauseRaf) {
      skipGameplayRafRemaining -= 1;
      if (skipGameplayRafRemaining === 0 && activePerfPauseStart !== null) {
        const resumeFloor = activePerfResumeTs !== null ? activePerfResumeTs : activePerfPauseStart;
        const clampedRafEnd = Number.isFinite(ts)
          ? Math.min(ts, resumeFloor + MAX_POST_RESUME_RAF_DRAIN_MS)
          : resumeFloor;
        perfPauseWindows.push({
          startTs: activePerfPauseStart,
          endTs: Math.max(activePerfPauseStart, resumeFloor, clampedRafEnd),
        });
        activePerfPauseStart = null;
        activePerfResumeTs = null;
      }
    }
    if (
      activeBattleEntry !== null &&
      activeBattleEntry.awaitFinalHudFrame &&
      (isPerfPaused || isSkippedPostPauseRaf)
    ) {
      // Never latch awaitFinalHudFrame across a screenshot/perf pause or smear post-resume dt
      // onto the finished battle-entry window (even if ts is non-finite or prevRafTs is null).
      activeBattleEntry.awaitFinalHudFrame = false;
    }
    if (prevRafTs !== null && Number.isFinite(ts)) {
      const dt = Math.max(0, ts - prevRafTs);
      if (!isPerfPaused && !isSkippedPostPauseRaf) {
        if (gameplayReadyTs !== null && prevRafTs >= gameplayReadyTs) {
          gameplayFrameDeltas.push(dt);
          if (dt > 50) {
            const roundedDt = round2(dt);
            let replaceIdx = -1;
            if (slowFramesOver50ms.length >= MAX_ATTRIBUTED_EVENTS) {
              let minIdx = 0;
              let minDelta = slowFramesOver50ms[0].deltaMs;
              for (let i = 1; i < slowFramesOver50ms.length; i += 1) {
                const curDelta = slowFramesOver50ms[i].deltaMs;
                if (curDelta <= minDelta) {
                  minDelta = curDelta;
                  minIdx = i;
                }
              }
              if (roundedDt > minDelta) {
                replaceIdx = minIdx;
              }
            }
            if (slowFramesOver50ms.length < MAX_ATTRIBUTED_EVENTS || replaceIdx >= 0) {
              const attr = readZeroReflowAttribution(prevRafTs, ts, 'slowframe');
              const ev = {
                startTimeMs: round2(prevRafTs),
                deltaMs: roundedDt,
                floor: attr.floor,
                step: attr.step,
                screen: attr.screen,
                lastKey: attr.lastKey,
                msSinceLastKey: attr.msSinceLastKey,
                whisper: attr.whisper,
              };
              if (attr.battleTurn !== undefined) {
                ev.battleTurn = attr.battleTurn;
              }
              if (replaceIdx >= 0) {
                slowFramesOver50ms.splice(replaceIdx, 1);
              }
              slowFramesOver50ms.push(ev);
            }
          }
        } else {
          bootFrameDeltas.push(dt);
        }
      }

      if (activeWalkSession !== null) {
        if (blitUpdatedSinceLastRaf && latestBlit !== null) {
          blitUpdatedSinceLastRaf = false;
          if (!activeWalkSession.hasBaselineBlit) {
            // Initialize baseline on the first real blit seen during this session (never synthesize 0,0).
            activeWalkSession.hasBaselineBlit = true;
            activeWalkSession.lastWorldX = latestBlit.worldX;
            activeWalkSession.lastWorldY = latestBlit.worldY;
            activeWalkSession.samples.push({
              hasBlit: true,
              worldX: latestBlit.worldX,
              worldY: latestBlit.worldY,
              rebuilt: false,
              dt,
            });
          } else {
            activeWalkSession.lastWorldX = latestBlit.worldX;
            activeWalkSession.lastWorldY = latestBlit.worldY;
            activeWalkSession.samples.push({
              hasBlit: true,
              worldX: latestBlit.worldX,
              worldY: latestBlit.worldY,
              rebuilt: latestBlit.rebuilt,
              dt,
            });
          }
        } else if (activeWalkSession.hasBaselineBlit) {
          activeWalkSession.samples.push({
            hasBlit: false,
            worldX: activeWalkSession.lastWorldX,
            worldY: activeWalkSession.lastWorldY,
            rebuilt: false,
            dt,
          });
        }
      }

      if (activeBattleEntry !== null) {
        if (observedBindingBar === null) {
          ensureBindingBarObserver();
        }
        if (activeBattleEntry.entranceActualStartTs === null && checkBattleEntered()) {
          activeBattleEntry.entranceActualStartTs = performance.now();
        }
        if (
          activeBattleEntry.entranceActualStartTs !== null &&
          (activeBattleEntry.entranceFinishedAtMs === null || activeBattleEntry.awaitFinalHudFrame) &&
          ts > activeBattleEntry.entranceActualStartTs &&
          !isPerfPaused &&
          !isSkippedPostPauseRaf
        ) {
          const isPartialStartFrame = prevRafTs < activeBattleEntry.entranceActualStartTs;
          const effectiveDt = isPartialStartFrame
            ? Math.max(0, ts - activeBattleEntry.entranceActualStartTs)
            : dt;
          if (!isPartialStartFrame || effectiveDt >= 12) {
            activeBattleEntry.frameDeltas.push(effectiveDt);
            if (activeBattleEntry.awaitFinalHudFrame) {
              activeBattleEntry.awaitFinalHudFrame = false;
              const postHudNow = performance.now();
              activeBattleEntry.entranceFinishedTs = Math.max(
                activeBattleEntry.entranceFinishedTs || 0,
                postHudNow,
              );
              activeBattleEntry.entranceFinishedAtMs = elapsedUnpausedMs(
                activeBattleEntry.entranceActualStartTs,
                activeBattleEntry.entranceFinishedTs,
              );
            } else if (activeBattleEntry.hudVisibleAtMs === null) {
              activeBattleEntry.preHudFrames += 1;
              activeBattleEntry.preHudWallSum += effectiveDt;
              activeBattleEntry.preHudFrameDeltas.push(effectiveDt);
              activeBattleEntry.clampedElapsedBeforeHudMs += Math.min(effectiveDt, 50);
            }
          } else if (activeBattleEntry.awaitFinalHudFrame) {
            activeBattleEntry.awaitFinalHudFrame = false;
          }
        }
        if (activeBattleEntry.entranceActualStartTs !== null) {
          if (activeBattleEntry.hudVisibleAtMs === null) {
            recordHudVisibleIfReady();
          } else if (!isPerfPaused && !isSkippedPostPauseRaf) {
            activeBattleEntry.clampedElapsedSinceHudMs += Math.min(
              dt,
              activeBattleEntry.postHudPerFrameCap,
            );
            if (
              activeBattleEntry.entranceFinishedAtMs === null &&
              activeBattleEntry.clampedElapsedSinceHudMs >= activeBattleEntry.effectiveRemainingAfterHudMs
            ) {
              const now = performance.now();
              activeBattleEntry.entranceFinishedAtMs = elapsedUnpausedMs(
                activeBattleEntry.entranceActualStartTs,
                now,
              );
              activeBattleEntry.entranceFinishedTs = now;
            }
          }
        }
      }
    }
    if (Number.isFinite(ts)) {
      prevRafTs = ts;
    } else if (isSkippedPostPauseRaf) {
      prevRafTs = null;
    }
    window.requestAnimationFrame(onRaf);
  };
  window.requestAnimationFrame(onRaf);

  const summarizeFrames = () => {
    let hasInvalidGameplayDelta = false;
    for (let i = 0; i < gameplayFrameDeltas.length; i += 1) {
      const d = gameplayFrameDeltas[i];
      if (typeof d !== 'number' || !Number.isFinite(d) || d < 0) {
        hasInvalidGameplayDelta = true;
        break;
      }
    }
    let hasInvalidBootDelta = false;
    let bootMaxFrameMs = 0;
    for (let i = 0; i < bootFrameDeltas.length; i += 1) {
      const bd = bootFrameDeltas[i];
      if (typeof bd !== 'number' || !Number.isFinite(bd) || bd < 0) {
        hasInvalidBootDelta = true;
        bootMaxFrameMs = Number.NaN;
        break;
      }
      if (bd > bootMaxFrameMs) bootMaxFrameMs = bd;
    }
    if (hasInvalidGameplayDelta) {
      const summary = {
        totalFrames: gameplayFrameDeltas.length,
        medianMs: Number.NaN,
        effectiveHz: 0,
        maxFrameMs: Number.NaN,
        p95Ms: Number.NaN,
        p99Ms: Number.NaN,
        over20ms: Number.NaN,
        over33ms: Number.NaN,
        over50ms: Number.NaN,
        droppedFramesVsMedian: Number.NaN,
        maxExcessOverMedianMs: Number.NaN,
        bootFrames: bootFrameDeltas.length,
        bootMaxFrameMs: round2PreserveInvalid(bootMaxFrameMs),
      };
      if (slowFramesOver50ms.length > 0) {
        summary.slowFramesOver50ms = slowFramesOver50ms.slice();
      }
      return summary;
    }
    const sorted = gameplayFrameDeltas.slice().sort((a, b) => a - b);
    const medianMs = percentile(sorted, 0.5);
    const effectiveHz =
      Number.isFinite(medianMs) && medianMs > 0.5 ? Math.max(1, Math.round(1000 / medianMs)) : 0;
    const dropThresholdMs = medianMs > 0 ? medianMs * 1.5 : Infinity;
    let maxFrameMs = 0;
    let over20ms = 0;
    let over33ms = 0;
    let over50ms = 0;
    let droppedFramesVsMedian = 0;
    let maxExcessOverMedianMs = 0;
    for (let i = 0; i < gameplayFrameDeltas.length; i += 1) {
      const d = gameplayFrameDeltas[i];
      if (d > maxFrameMs) maxFrameMs = d;
      if (d > 20) over20ms += 1;
      if (d > 33.3) over33ms += 1;
      if (d > 50) over50ms += 1;
      if (medianMs > 0 && d > dropThresholdMs) droppedFramesVsMedian += 1;
      const excess = Math.max(0, d - medianMs);
      if (excess > maxExcessOverMedianMs) maxExcessOverMedianMs = excess;
    }
    const summary = {
      totalFrames: gameplayFrameDeltas.length,
      medianMs: round2PreserveInvalid(medianMs),
      effectiveHz,
      maxFrameMs: round2PreserveInvalid(maxFrameMs),
      p95Ms: round2PreserveInvalid(percentile(sorted, 0.95)),
      p99Ms: round2PreserveInvalid(percentile(sorted, 0.99)),
      over20ms,
      over33ms,
      over50ms,
      droppedFramesVsMedian,
      maxExcessOverMedianMs: round2PreserveInvalid(maxExcessOverMedianMs),
      bootFrames: bootFrameDeltas.length,
      bootMaxFrameMs: hasInvalidBootDelta ? Number.NaN : round2PreserveInvalid(bootMaxFrameMs),
    };
    if (slowFramesOver50ms.length > 0) {
      summary.slowFramesOver50ms = slowFramesOver50ms.slice();
    }
    return summary;
  };

  const summarizeLongTasks = () => {
    let bootCount = 0;
    let bootMaxMs = 0;
    let gameplayCount = 0;
    let gameplayMaxMs = 0;
    let gameplayTotalMs = 0;
    let maxDurationMs = 0;
    let totalCount = 0;
    let hasInvalidBootDur = false;
    let hasInvalidGameplayDur = false;
    let hasInvalidAnyDur = false;
    const rankedGameplayEvents = [];
    for (let i = 0; i < longTasks.length; i += 1) {
      const t = longTasks[i];
      const rawStart = typeof t.rawStartTime === 'number' ? t.rawStartTime : t.startTime;
      const rawDur = typeof t.rawDuration === 'number' ? t.rawDuration : t.duration;
      const isValidDur =
        typeof rawStart === 'number' &&
        Number.isFinite(rawStart) &&
        typeof t.startTime === 'number' &&
        Number.isFinite(t.startTime) &&
        typeof rawDur === 'number' &&
        Number.isFinite(rawDur) &&
        rawDur >= 0 &&
        typeof t.duration === 'number' &&
        Number.isFinite(t.duration) &&
        t.duration >= 0;
      if (isValidDur && isInPerfPauseWindow(rawStart, rawDur, true)) {
        continue;
      }
      totalCount += 1;
      if (!isValidDur) {
        hasInvalidAnyDur = true;
        const classifyAsGameplay =
          gameplayReadyTs !== null &&
          (!Number.isFinite(rawStart) || rawStart >= gameplayReadyTs || !Number.isFinite(rawDur));
        if (classifyAsGameplay) {
          gameplayCount += 1;
          hasInvalidGameplayDur = true;
        } else {
          bootCount += 1;
          hasInvalidBootDur = true;
        }
        continue;
      }
      if (t.duration > maxDurationMs) maxDurationMs = t.duration;
      const isGameplay = isGameplayLongTask(rawStart, rawDur);
      if (isGameplay) {
        gameplayCount += 1;
        gameplayTotalMs += t.duration;
        if (t.duration > gameplayMaxMs) gameplayMaxMs = t.duration;
        const attr = t.attr || {
          floor: null,
          step: null,
          screen: 'unknown',
          lastKey: null,
          msSinceLastKey: null,
          whisper: null,
        };
        const ev = {
          startTimeMs: t.startTime,
          durationMs: t.duration,
          name: t.name,
          floor: attr.floor,
          step: attr.step,
          screen: attr.screen,
          lastKey: attr.lastKey,
          msSinceLastKey: attr.msSinceLastKey,
          whisper: attr.whisper,
        };
        if (attr.battleTurn !== undefined) {
          ev.battleTurn = attr.battleTurn;
        }
        rankedGameplayEvents.push({
          ev,
          severityMs: Number.isFinite(ev.durationMs) ? ev.durationMs : 0,
          startTimeMs: Number.isFinite(ev.startTimeMs) ? ev.startTimeMs : 0,
          order: rankedGameplayEvents.length,
        });
      } else {
        bootCount += 1;
        if (t.duration > bootMaxMs) bootMaxMs = t.duration;
      }
    }
    let selectedGameplayEvents = rankedGameplayEvents;
    if (rankedGameplayEvents.length > MAX_ATTRIBUTED_EVENTS) {
      rankedGameplayEvents.sort((a, b) => {
        if (b.severityMs !== a.severityMs) return b.severityMs - a.severityMs;
        if (a.startTimeMs !== b.startTimeMs) return a.startTimeMs - b.startTimeMs;
        return a.order - b.order;
      });
      selectedGameplayEvents = rankedGameplayEvents.slice(0, MAX_ATTRIBUTED_EVENTS);
    }
    selectedGameplayEvents.sort((a, b) => {
      if (a.startTimeMs !== b.startTimeMs) return a.startTimeMs - b.startTimeMs;
      return a.order - b.order;
    });
    const gameplayEvents = selectedGameplayEvents.map((item) => item.ev);
    const summary = {
      supported: longTaskSupported,
      bootCount,
      bootMaxMs: hasInvalidBootDur ? Number.NaN : round2PreserveInvalid(bootMaxMs),
      gameplayCount,
      gameplayMaxMs: hasInvalidGameplayDur ? Number.NaN : round2PreserveInvalid(gameplayMaxMs),
      gameplayTotalMs: hasInvalidGameplayDur ? Number.NaN : round2PreserveInvalid(gameplayTotalMs),
      totalCount,
      maxDurationMs: hasInvalidAnyDur ? Number.NaN : round2PreserveInvalid(maxDurationMs),
    };
    if (gameplayEvents.length > 0) {
      summary.gameplayEvents = gameplayEvents;
    }
    return summary;
  };

  const readUiLayoutOverflows = () => {
    const uiLayoutOverflows = [];
    const windowViewportRight =
      typeof window !== 'undefined' &&
      Number.isFinite(window.innerWidth) &&
      window.innerWidth > 0
        ? window.innerWidth
        : 0;
    const windowViewportBottom =
      typeof window !== 'undefined' &&
      Number.isFinite(window.innerHeight) &&
      window.innerHeight > 0
        ? window.innerHeight
        : 0;
    const checkRelicHeaderOverflowCue = (
      kind,
      containerEl,
      containerSelector,
      overflowClassName,
      cueClassName,
      overflowAxis,
      overflowScrollPx,
      overflowClientPx,
    ) => {
      const hasOverflowClass =
        containerEl.classList && typeof containerEl.classList.contains === 'function'
          ? Boolean(containerEl.classList.contains(overflowClassName))
          : typeof containerEl.className === 'string' &&
            (' ' + containerEl.className + ' ')
              .replace(/\\s+/g, ' ')
              .indexOf(' ' + overflowClassName + ' ') !== -1;
      const relicHeaderEl = document.querySelector('.nc-relic-header');
      const cueSelector = '.nc-relic-header .' + cueClassName;
      const cueEl =
        (relicHeaderEl && typeof relicHeaderEl.querySelector === 'function'
          ? relicHeaderEl.querySelector('.' + cueClassName)
          : null) || document.querySelector(cueSelector);
      let cueVisible = Boolean(
        cueEl &&
          !cueEl.hidden &&
          !(typeof cueEl.closest === 'function' && cueEl.closest('[hidden]')),
      );
      if (cueVisible && cueEl && typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
        try {
          const cueStyle = window.getComputedStyle(cueEl);
          const cueOpacity = Number.parseFloat(String(cueStyle?.opacity ?? '1'));
          if (
            cueStyle?.display === 'none' ||
            cueStyle?.visibility === 'hidden' ||
            (Number.isFinite(cueOpacity) && cueOpacity <= 0)
          ) {
            cueVisible = false;
          }
        } catch {
          cueVisible = false;
        }
      }
      const cueText = cueVisible && cueEl ? String(cueEl.textContent || '').trim() : '';
      if (!hasOverflowClass) {
        uiLayoutOverflows.push({
          kind,
          selector: containerSelector,
          axis: overflowAxis,
          scrollPx: Math.round(overflowScrollPx),
          clientPx: Math.round(overflowClientPx),
          sampleText: 'missing ' + overflowClassName + ' class',
        });
      } else if (!cueVisible || cueText.length === 0) {
        uiLayoutOverflows.push({
          kind,
          selector: cueSelector,
          axis: overflowAxis,
          scrollPx: Math.round(overflowScrollPx),
          clientPx: Math.round(overflowClientPx),
          sampleText: !cueEl
            ? 'missing .' + cueClassName
            : !cueVisible
              ? 'hidden .' + cueClassName
              : 'blank .' + cueClassName,
        });
      } else if (typeof cueEl.getBoundingClientRect === 'function') {
        const cueRect = cueEl.getBoundingClientRect();
        const headerRect =
          relicHeaderEl && typeof relicHeaderEl.getBoundingClientRect === 'function'
            ? relicHeaderEl.getBoundingClientRect()
            : null;
        const headerVisibleRight =
          headerRect && Number.isFinite(headerRect.right) && headerRect.right > 0
            ? windowViewportRight > 0
              ? Math.min(headerRect.right, windowViewportRight)
              : headerRect.right
            : windowViewportRight;
        if (!cueRect || !Number.isFinite(cueRect.width) || cueRect.width <= 0) {
          uiLayoutOverflows.push({
            kind,
            selector: cueSelector,
            axis: 'x',
            scrollPx: 0,
            clientPx: Math.round(headerVisibleRight),
            sampleText: 'zero-width cue: ' + cueText.slice(0, 32),
          });
        } else if (
          Number.isFinite(cueRect.right) &&
          headerVisibleRight > 0 &&
          cueRect.right > headerVisibleRight + 2
        ) {
          uiLayoutOverflows.push({
            kind,
            selector: cueSelector,
            axis: 'x',
            scrollPx: Math.round(cueRect.right),
            clientPx: Math.round(headerVisibleRight),
            sampleText: 'clipped cue: ' + cueText.slice(0, 36),
          });
        }
      }
    };
    const checkOverflowEl = (kind, selector, el, axis, sampleText, skipScrollable = true) => {
      if (!el || el.hidden) return;
      if (typeof el.closest === 'function' && el.closest('[hidden]')) return;
      if (skipScrollable && typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
        try {
          const cs = window.getComputedStyle(el);
          if (cs) {
            const ov = axis === 'x' ? cs.overflowX : cs.overflowY;
            if (ov === 'auto' || ov === 'scroll') {
              return;
            }
          }
        } catch {
          // Ignore computed style errors in minimal headless environments
        }
      }
      const clientPx = axis === 'x' ? Number(el.clientWidth || 0) : Number(el.clientHeight || 0);
      const scrollPx = axis === 'x' ? Number(el.scrollWidth || 0) : Number(el.scrollHeight || 0);
      if (clientPx > 0 && scrollPx > clientPx + 2) {
        uiLayoutOverflows.push({
          kind,
          selector,
          axis,
          scrollPx: Math.round(scrollPx),
          clientPx: Math.round(clientPx),
          sampleText: String(sampleText || '').trim().slice(0, 48),
        });
      }
    };
    const whisperBarEl = document.querySelector('.nc-whisper-bar');
    const whisperBarVisible = Boolean(
      whisperBarEl &&
        !whisperBarEl.hidden &&
        !(typeof whisperBarEl.closest === 'function' && whisperBarEl.closest('[hidden]')),
    );
    if (whisperBarVisible && whisperBarEl) {
      checkOverflowEl('whisper_overflow', '.nc-whisper-bar', whisperBarEl, 'x', whisperBarEl.textContent);
      // [QA-Vis-WhisperLineClampSliver][P2] Informational line-clamp sliver check (runs ONLY inside
      // readUiLayoutOverflows, NEVER in readDom): detects overflow line N+1 bleeding >=1px into the
      // padding box beneath -webkit-line-clamp: N. Checks .nc-whisper-bar or an inner clamped child.
      try {
        if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
          const parseLineClamp = (cs) => {
            if (!cs) return Number.NaN;
            const wk = Number.parseInt(String(cs.webkitLineClamp || ''), 10);
            if (Number.isInteger(wk) && wk >= 1) return wk;
            const std = Number.parseInt(String(cs.lineClamp || ''), 10);
            return Number.isInteger(std) && std >= 1 ? std : Number.NaN;
          };
          const outerStyle = window.getComputedStyle(whisperBarEl);
          let clampTarget = whisperBarEl;
          let clampStyle = outerStyle;
          let clampN = parseLineClamp(outerStyle);
          if (!(Number.isInteger(clampN) && clampN >= 1) && whisperBarEl.firstElementChild) {
            const childEl = whisperBarEl.firstElementChild;
            if (!childEl.hidden) {
              const childStyle = window.getComputedStyle(childEl);
              const childClamp = parseLineClamp(childStyle);
              if (Number.isInteger(childClamp) && childClamp >= 1) {
                clampTarget = childEl;
                clampStyle = childStyle;
                clampN = childClamp;
              }
            }
          }
          // [R65-5] Separate inner clampTarget from outer clipTarget when inner child does not
          // self-clip so outer-clipped/inner-clamped wrappers still detect padding-bottom slivers.
          const clampOvY = clampStyle ? String(clampStyle.overflowY || '') : '';
          const clampSelfClips = clampOvY === 'hidden' || clampOvY === 'clip';
          const clipTarget = clampSelfClips ? clampTarget : whisperBarEl;
          const clipStyle = clampSelfClips ? clampStyle : outerStyle;
          const wText = String(clampTarget.textContent || whisperBarEl.textContent || '').trim();
          const wClientH = Number(clipTarget.clientHeight || 0);
          const wScrollH = Math.max(
            Number(clampTarget.scrollHeight || 0),
            Number(clipTarget.scrollHeight || 0),
          );
          const wOvY = clipStyle ? String(clipStyle.overflowY || '') : '';
          if (
            Number.isInteger(clampN) &&
            clampN >= 1 &&
            wText.length > 0 &&
            wClientH > 0 &&
            wScrollH > wClientH + 2 &&
            (wOvY === 'hidden' || wOvY === 'clip')
          ) {
            const paddingBottom = Math.max(0, Number.parseFloat(String(clipStyle.paddingBottom || '0')) || 0);
            const borderBottom = Math.max(0, Number.parseFloat(String(clipStyle.borderBottomWidth || '0')) || 0);
            const lineH = Number.parseFloat(String((clampStyle && clampStyle.lineHeight) || '15')) || 15;
            // CSS Overflow L3: overflow-clip-margin ONLY takes effect when overflow-y: clip
            // (completely inert under overflow-y: hidden). Supports @mon-ui R69-B9B
            // overflow: clip; overflow-clip-margin: content-box; without false positives.
            let clipBox = 'padding-box';
            let clipOffsetPx = 0;
            if (wOvY === 'clip') {
              const rawClipProp =
                String(clipStyle.overflowClipMargin || '').trim() ||
                (typeof clipStyle.getPropertyValue === 'function'
                  ? String(clipStyle.getPropertyValue('overflow-clip-margin') || '').trim()
                  : '');
              if (rawClipProp.length > 0) {
                const tokens = rawClipProp.toLowerCase().split(/\\s+/);
                for (let ti = 0; ti < tokens.length; ti += 1) {
                  const tok = tokens[ti];
                  if (tok === 'content-box' || tok === 'padding-box' || tok === 'border-box') {
                    clipBox = tok;
                  } else if (tok === '0') {
                    clipOffsetPx = 0;
                  } else {
                    const pxm = /^(\\d+(?:\\.\\d+)?)px$/.exec(tok);
                    if (pxm) {
                      const parsedPx = Number.parseFloat(pxm[1]);
                      if (Number.isFinite(parsedPx) && parsedPx >= 0) {
                        clipOffsetPx = parsedPx;
                      }
                    }
                  }
                }
              }
            }
            let sliverPx = 0;
            let measuredByRange = false;
            if (
              typeof document.createRange === 'function' &&
              typeof clipTarget.getBoundingClientRect === 'function'
            ) {
              const elRect = clipTarget.getBoundingClientRect();
              if (elRect && Number.isFinite(elRect.bottom) && elRect.height > 0) {
                const range = document.createRange();
                if (
                  range &&
                  typeof range.selectNodeContents === 'function' &&
                  typeof range.getClientRects === 'function'
                ) {
                  range.selectNodeContents(clampTarget);
                  const rects = range.getClientRects();
                  const lines = [];
                  const lineTol = Math.max(2, lineH * 0.45);
                  for (let ri = 0; ri < rects.length && ri < 256; ri += 1) {
                    const r = rects[ri];
                    if (
                      !r ||
                      !(r.width > 0) ||
                      !(r.height > 0) ||
                      !Number.isFinite(r.top) ||
                      !Number.isFinite(r.bottom)
                    ) {
                      continue;
                    }
                    let matchedLine = null;
                    for (let li = 0; li < lines.length; li += 1) {
                      if (Math.abs(r.top - lines[li].top) <= lineTol) {
                        matchedLine = lines[li];
                        break;
                      }
                    }
                    if (matchedLine) {
                      if (r.top < matchedLine.top) matchedLine.top = r.top;
                      if (r.bottom > matchedLine.bottom) matchedLine.bottom = r.bottom;
                    } else {
                      lines.push({ top: r.top, bottom: r.bottom });
                    }
                  }
                  if (lines.length > 0) {
                    measuredByRange = true;
                    lines.sort((a, b) => a.top - b.top);
                    const clipBottom =
                      wOvY !== 'clip'
                        ? elRect.bottom - borderBottom
                        : clipBox === 'content-box'
                          ? elRect.bottom - borderBottom - paddingBottom + clipOffsetPx
                          : clipBox === 'border-box'
                            ? elRect.bottom + clipOffsetPx
                            : elRect.bottom - borderBottom + clipOffsetPx;
                    if (lines.length > clampN) {
                      const bleed = clipBottom - lines[clampN].top;
                      if (Number.isFinite(bleed) && bleed > sliverPx) {
                        sliverPx = bleed;
                      }
                    }
                  }
                }
              }
            }
            if (!measuredByRange) {
              const fallbackBleed =
                wOvY !== 'clip'
                  ? paddingBottom
                  : clipBox === 'content-box'
                    ? clipOffsetPx
                    : clipBox === 'border-box'
                      ? paddingBottom + borderBottom + clipOffsetPx
                      : paddingBottom + clipOffsetPx;
              if (fallbackBleed >= 1) {
                sliverPx = fallbackBleed;
              }
            }
            if (sliverPx >= 1) {
              uiLayoutOverflows.push({
                kind: 'whisper_bar_line_clamp_sliver',
                selector: '.nc-whisper-bar',
                axis: 'y',
                scrollPx: Math.round(wScrollH),
                clientPx: Math.round(wClientH),
                sampleText: (wText.slice(0, 32) + ' (sliver=' + round2(sliverPx) + 'px)').trim(),
              });
            }
          }
        }
      } catch {
        // Ignore Range/style errors in minimal headless DOM environments
      }
    }
    const synergyStripEl = document.querySelector('.nc-synergy-strip');
    if (synergyStripEl) {
      const stripHidden = Boolean(
        synergyStripEl.hidden ||
          (typeof synergyStripEl.closest === 'function' && synergyStripEl.closest('[hidden]')),
      );
      const activePillEls = !stripHidden ? synergyStripEl.querySelectorAll('.nc-synergy-pill') : [];
      const activePills = activePillEls.length;
      if (activePills > 0) {
        // Horizontal scroll is skipped automatically when styles.css sets overflow-x: auto;
        // vertical clipping (axis='y') is always flagged.
        checkOverflowEl(
          'synergy_strip_overflow',
          '.nc-synergy-strip',
          synergyStripEl,
          'x',
          activePills + ' pills',
        );
        checkOverflowEl(
          'synergy_strip_overflow',
          '.nc-synergy-strip',
          synergyStripEl,
          'y',
          activePills + ' pills',
        );
        // @mon-core [R107-Play-1][P1]: even when overflow-x: auto suppresses container overflow,
        // flag any visible .nc-synergy-pill clipped beyond the strip or viewport right edge!
        if (typeof synergyStripEl.getBoundingClientRect === 'function') {
          try {
            const stripRect = synergyStripEl.getBoundingClientRect();
            const hasMeasuredStripRect = Boolean(
              stripRect &&
                Number.isFinite(stripRect.right) &&
                Number.isFinite(stripRect.width) &&
                stripRect.width > 0,
            );
            const visibleRight =
              hasMeasuredStripRect && stripRect.right > 0
                ? windowViewportRight > 0
                  ? Math.min(stripRect.right, windowViewportRight)
                  : stripRect.right
                : windowViewportRight;
            if (visibleRight > 0 || hasMeasuredStripRect) {
              let stripClippedPillCount = 0;
              let maxStripClippedPillRight = -Infinity;
              for (let i = 0; i < activePillEls.length; i += 1) {
                const pEl = activePillEls[i];
                if (
                  !pEl ||
                  pEl.hidden ||
                  (typeof pEl.closest === 'function' && pEl.closest('[hidden]')) ||
                  typeof pEl.getBoundingClientRect !== 'function'
                ) {
                  continue;
                }
                const pr = pEl.getBoundingClientRect();
                if (!pr || !Number.isFinite(pr.width) || pr.width <= 0 || !Number.isFinite(pr.right)) {
                  continue;
                }
                if (visibleRight > 0 && pr.right > visibleRight + 2) {
                  uiLayoutOverflows.push({
                    kind: 'synergy_pill_clipped',
                    selector: '.nc-synergy-strip .nc-synergy-pill',
                    axis: 'x',
                    scrollPx: Math.round(pr.right),
                    clientPx: Math.round(visibleRight),
                    sampleText: String(pEl.textContent || '').trim().slice(0, 48),
                  });
                }
                if (hasMeasuredStripRect && pr.right > stripRect.right + 2) {
                  stripClippedPillCount += 1;
                  if (pr.right > maxStripClippedPillRight) {
                    maxStripClippedPillRight = pr.right;
                  }
                }
              }
              // @mon-ui R69-B7W (113ac1e9) [R107-Play-1] + @mon-core [R115-6] overflow cue contract:
              // whenever >=1 synergy pill overflows the strip itself (pr.right > stripRect.right + 2,
              // matching src/ui/hud.ts syncSynergyStripOverflow), .nc-synergy-strip--overflow AND a
              // visible, non-empty, unclipped .nc-relic-header .nc-synergy-overflow-cue MUST be active!
              if (stripClippedPillCount > 0) {
                checkRelicHeaderOverflowCue(
                  'synergy_overflow_cue_missing',
                  synergyStripEl,
                  '.nc-synergy-strip',
                  'nc-synergy-strip--overflow',
                  'nc-synergy-overflow-cue',
                  'x',
                  maxStripClippedPillRight,
                  stripRect.right,
                );
              }
            }
          } catch {
            // Ignore rect read errors in minimal headless environments
          }
        }
      }
    }
    // Commit R32: @mon-ui R69-B7Q/B7U .nc-relic-list vertical overflow cue contract (1:1 aligned
    // with src/ui/hud.ts measureRelicListOverflow / commitRelicListOverflowDom): whenever visible
    // .nc-relic-list has >=1 .nc-relic-slot and scrollH - clientH - scrollT > 2, .nc-relic-list--overflow
    // AND a visible, non-empty, unclipped .nc-relic-header .nc-relic-overflow-cue MUST be active!
    const relicListEl = document.querySelector('.nc-relic-list');
    if (relicListEl) {
      const relicListHidden = Boolean(
        relicListEl.hidden ||
          (typeof relicListEl.closest === 'function' && relicListEl.closest('[hidden]')),
      );
      const relicSlotEls =
        !relicListHidden && typeof relicListEl.querySelectorAll === 'function'
          ? relicListEl.querySelectorAll('.nc-relic-slot')
          : [];
      if (!relicListHidden && relicSlotEls.length > 0) {
        const rawClientH = relicListEl.clientHeight;
        const rawScrollH = relicListEl.scrollHeight;
        const rawScrollT = relicListEl.scrollTop;
        const clientH =
          typeof rawClientH === 'number' && Number.isFinite(rawClientH) ? rawClientH : 0;
        const scrollH =
          typeof rawScrollH === 'number' && Number.isFinite(rawScrollH) ? rawScrollH : 0;
        const scrollT =
          typeof rawScrollT === 'number' && Number.isFinite(rawScrollT) ? rawScrollT : 0;
        if (clientH > 0 && scrollH > 0 && scrollH - clientH - scrollT > 2) {
          try {
            checkRelicHeaderOverflowCue(
              'relic_overflow_cue_missing',
              relicListEl,
              '.nc-relic-list',
              'nc-relic-list--overflow',
              'nc-relic-overflow-cue',
              'y',
              scrollH - scrollT,
              clientH,
            );
          } catch {
            // Ignore rect read errors in minimal headless environments
          }
        }
      }
    }
    const coachStripEl = document.querySelector('.nc-coach-strip');
    const coachStripVisible = Boolean(
      coachStripEl &&
        !coachStripEl.hidden &&
        !(typeof coachStripEl.closest === 'function' && coachStripEl.closest('[hidden]')),
    );
    if (coachStripVisible && coachStripEl) {
      const coachIsBattle =
        typeof coachStripEl.classList?.contains === 'function' &&
        coachStripEl.classList.contains('nc-coach-strip--battle');
      const relicPanelEl = coachIsBattle ? document.querySelector('.nc-relic-panel') : null;
      const relicPanelVisible = Boolean(
        relicPanelEl &&
          !relicPanelEl.hidden &&
          !(typeof relicPanelEl.closest === 'function' && relicPanelEl.closest('[hidden]')),
      );
      if (
        relicPanelVisible &&
        relicPanelEl &&
        typeof coachStripEl.getBoundingClientRect === 'function' &&
        typeof relicPanelEl.getBoundingClientRect === 'function'
      ) {
        try {
          const cr = coachStripEl.getBoundingClientRect();
          const rr = relicPanelEl.getBoundingClientRect();
          const horizOverlap =
            cr &&
            rr &&
            Number.isFinite(cr.left) &&
            Number.isFinite(cr.right) &&
            Number.isFinite(cr.bottom) &&
            Number.isFinite(rr.left) &&
            Number.isFinite(rr.right) &&
            Number.isFinite(rr.top) &&
            cr.width > 0 &&
            rr.width > 0 &&
            cr.right > rr.left + 1 &&
            rr.right > cr.left + 1;
          if (horizOverlap) {
            const gapPx = rr.top - cr.bottom;
            if (gapPx < -1) {
              uiLayoutOverflows.push({
                kind: 'coach_relic_overlap',
                selector: '.nc-coach-strip--battle vs .nc-relic-panel',
                axis: 'y',
                scrollPx: Math.round(cr.bottom),
                clientPx: Math.round(rr.top),
                sampleText: 'overlap ' + Math.round(-gapPx) + 'px',
              });
            } else if (gapPx < 2) {
              uiLayoutOverflows.push({
                kind: 'coach_relic_flush_contact',
                selector: '.nc-coach-strip--battle vs .nc-relic-panel',
                axis: 'y',
                scrollPx: Math.round(cr.bottom),
                clientPx: Math.round(rr.top),
                sampleText: 'gap ' + Math.round(gapPx) + 'px (<2px)',
              });
            }
          }
        } catch {
          // Ignore rect read errors in minimal headless environments
        }
      }
    }
    if (coachStripVisible && coachStripEl) {
      checkOverflowEl('coach_strip_overflow', '.nc-coach-strip', coachStripEl, 'x', coachStripEl.textContent);
      checkOverflowEl('coach_strip_overflow', '.nc-coach-strip', coachStripEl, 'y', coachStripEl.textContent);
    }
    const pactBackdrop = document.querySelector('.nc-pact-replace-backdrop');
    const pactReplaceOpen = Boolean(
      pactBackdrop &&
        !pactBackdrop.hidden &&
        !(typeof pactBackdrop.closest === 'function' && pactBackdrop.closest('[hidden]')),
    );
    if (pactReplaceOpen) {
      const affixEls = document.querySelectorAll('.nc-pact-replace-backdrop .nc-pact-replace-affix-summary');
      for (let i = 0; i < affixEls.length; i += 1) {
        const aEl = affixEls[i];
        checkOverflowEl('pact_replace_affix_clipped', '.nc-pact-replace-affix-summary', aEl, 'y', aEl.textContent);
        checkOverflowEl('pact_replace_affix_clipped', '.nc-pact-replace-affix-summary', aEl, 'x', aEl.textContent);
      }
      const diffRowEls = document.querySelectorAll('.nc-pact-replace-backdrop .nc-pact-replace-diff');
      for (let i = 0; i < diffRowEls.length; i += 1) {
        const dEl = diffRowEls[i];
        checkOverflowEl('pact_replace_diff_overflow', '.nc-pact-replace-diff', dEl, 'x', dEl.textContent);
        checkOverflowEl('pact_replace_diff_overflow', '.nc-pact-replace-diff', dEl, 'y', dEl.textContent);
        if (
          dEl &&
          !dEl.hidden &&
          !(typeof dEl.closest === 'function' && dEl.closest('[hidden]')) &&
          typeof dEl.querySelectorAll === 'function'
        ) {
          let rowRect = null;
          try {
            rowRect =
              typeof dEl.getBoundingClientRect === 'function' ? dEl.getBoundingClientRect() : null;
          } catch {
            rowRect = null;
          }
          const hasMeasuredRowRight = Boolean(
            rowRect &&
              Number.isFinite(rowRect.right) &&
              Number.isFinite(rowRect.width) &&
              rowRect.width > 0,
          );
          const rowVisibleRight =
            hasMeasuredRowRight && rowRect.right > 0
              ? windowViewportRight > 0
                ? Math.min(rowRect.right, windowViewportRight)
                : rowRect.right
              : windowViewportRight;
          const diffChipEls = dEl.querySelectorAll('.nc-pact-replace-diff-chip');
          for (let j = 0; j < diffChipEls.length; j += 1) {
            const chipEl = diffChipEls[j];
            checkOverflowEl(
              'pact_replace_diff_overflow',
              '.nc-pact-replace-diff-chip',
              chipEl,
              'x',
              chipEl.textContent,
            );
            if (
              chipEl &&
              !chipEl.hidden &&
              !(typeof chipEl.closest === 'function' && chipEl.closest('[hidden]')) &&
              typeof chipEl.getBoundingClientRect === 'function'
            ) {
              try {
                const cr = chipEl.getBoundingClientRect();
                if (
                  cr &&
                  Number.isFinite(cr.width) &&
                  cr.width > 0 &&
                  Number.isFinite(cr.right) &&
                  rowVisibleRight > 0 &&
                  cr.right > rowVisibleRight + 2
                ) {
                  uiLayoutOverflows.push({
                    kind: 'pact_replace_diff_overflow',
                    selector: '.nc-pact-replace-diff-chip',
                    axis: 'x',
                    scrollPx: Math.round(cr.right),
                    clientPx: Math.round(rowVisibleRight),
                    sampleText: String(chipEl.textContent || '').trim().slice(0, 48),
                  });
                }
              } catch {
                // Ignore rect read errors in minimal headless environments
              }
            }
          }
        }
      }
    }
    const checkOverlaySurfaceOverflow = (kind, sel, surfaceEl) => {
      const surfaceVisible = Boolean(
        surfaceEl &&
          !surfaceEl.hidden &&
          !(typeof surfaceEl.closest === 'function' && surfaceEl.closest('[hidden]')),
      );
      if (!surfaceVisible || !surfaceEl) return;
      // Per CSS Overflow L3, declaring only overflow-y: auto promotes computed overflowX to 'auto';
      // enforce horizontal overflow detection (skipScrollable=false) while still honoring intentional vertical scroll.
      checkOverflowEl(kind, sel, surfaceEl, 'x', surfaceEl.textContent, false);
      checkOverflowEl(kind, sel, surfaceEl, 'y', surfaceEl.textContent, true);
      if (typeof surfaceEl.getBoundingClientRect === 'function') {
        try {
          const pr = surfaceEl.getBoundingClientRect();
          if (
            pr &&
            Number.isFinite(pr.width) &&
            pr.width > 0 &&
            Number.isFinite(pr.height) &&
            pr.height > 0
          ) {
            if (windowViewportRight > 0) {
              if (Number.isFinite(pr.right) && pr.right > windowViewportRight + 2) {
                uiLayoutOverflows.push({
                  kind,
                  selector: sel,
                  axis: 'x',
                  scrollPx: Math.round(pr.right),
                  clientPx: Math.round(windowViewportRight),
                  sampleText: 'viewport-right: ' + String(surfaceEl.textContent || '').trim().slice(0, 32),
                });
              }
              if (Number.isFinite(pr.left) && pr.left < -2) {
                uiLayoutOverflows.push({
                  kind,
                  selector: sel,
                  axis: 'x',
                  scrollPx: Math.round(-pr.left),
                  clientPx: 0,
                  sampleText: 'viewport-left: ' + String(surfaceEl.textContent || '').trim().slice(0, 32),
                });
              }
            }
            if (windowViewportBottom > 0) {
              if (Number.isFinite(pr.bottom) && pr.bottom > windowViewportBottom + 2) {
                uiLayoutOverflows.push({
                  kind,
                  selector: sel,
                  axis: 'y',
                  scrollPx: Math.round(pr.bottom),
                  clientPx: Math.round(windowViewportBottom),
                  sampleText: 'viewport-bottom: ' + String(surfaceEl.textContent || '').trim().slice(0, 32),
                });
              }
              if (Number.isFinite(pr.top) && pr.top < -2) {
                uiLayoutOverflows.push({
                  kind,
                  selector: sel,
                  axis: 'y',
                  scrollPx: Math.round(-pr.top),
                  clientPx: 0,
                  sampleText: 'viewport-top: ' + String(surfaceEl.textContent || '').trim().slice(0, 32),
                });
              }
            }
          }
        } catch {
          // Ignore rect read errors in minimal headless environments
        }
      }
    };
    const battlePopoverSelectors = [
      '.nc-battle-log-drawer',
      '.nc-target-popover',
      '.nc-pact-popover',
      '.nc-skill-popover',
      '.nc-party-affix-popover',
      '.nc-relic-popover',
    ];
    for (let i = 0; i < battlePopoverSelectors.length; i += 1) {
      const sel = battlePopoverSelectors[i];
      checkOverlaySurfaceOverflow('battle_popover_overflow', sel, document.querySelector(sel));
    }
    // Commit R40+R50 (@mon-ui R69-B8H ced51cd4 & R69-B8R [R139-Play-2]): .nc-target-popover vertical
    // overflow cue contract (1:1 aligned with src/ui/hud.ts computeTargetPopoverOverflowState:
    // scrollH - clientH > 2 and scrollH - scrollT - clientH > min(6, max(2, floor((scrollH-clientH)*0.5)))):
    // whenever visible .nc-target-popover overflows above bottom, BOTH .nc-target-popover--overflow
    // AND a visible, non-empty, unclipped .nc-target-pop-scroll-cue MUST be active!
    const targetPopEl = document.querySelector('.nc-target-popover');
    if (targetPopEl) {
      const targetPopHidden = Boolean(
        targetPopEl.hidden ||
          (typeof targetPopEl.closest === 'function' && targetPopEl.closest('[hidden]')),
      );
      if (!targetPopHidden) {
        const rawClientH = targetPopEl.clientHeight;
        const rawScrollH = targetPopEl.scrollHeight;
        const rawScrollT = targetPopEl.scrollTop;
        const clientH =
          typeof rawClientH === 'number' && Number.isFinite(rawClientH) ? rawClientH : 0;
        const scrollH =
          typeof rawScrollH === 'number' && Number.isFinite(rawScrollH) ? rawScrollH : 0;
        const scrollT =
          typeof rawScrollT === 'number' && Number.isFinite(rawScrollT) ? rawScrollT : 0;
        const targetOverflowDelta = scrollH - clientH;
        const targetBottomTol = Math.min(6, Math.max(2, Math.floor(targetOverflowDelta * 0.5)));
        if (
          clientH > 0 &&
          scrollH > 0 &&
          targetOverflowDelta > 2 &&
          scrollH - scrollT - clientH > targetBottomTol
        ) {
          let targetPopCssVisible = true;
          if (typeof window.getComputedStyle === 'function') {
            try {
              const popStyle = window.getComputedStyle(targetPopEl);
              const popOpacity = Number.parseFloat(String(popStyle?.opacity ?? '1'));
              if (
                popStyle?.display === 'none' ||
                popStyle?.visibility === 'hidden' ||
                (Number.isFinite(popOpacity) && popOpacity <= 0)
              ) {
                targetPopCssVisible = false;
              }
            } catch {
              targetPopCssVisible = true;
            }
          }
          if (targetPopCssVisible) {
            const hasOverflowClass = Boolean(
              targetPopEl.classList &&
                typeof targetPopEl.classList.contains === 'function' &&
                targetPopEl.classList.contains('nc-target-popover--overflow'),
            );
            const cueEl =
              typeof targetPopEl.querySelector === 'function'
                ? targetPopEl.querySelector('.nc-target-pop-scroll-cue')
                : null;
            let cueVisible = Boolean(
              cueEl &&
                !cueEl.hidden &&
                !(typeof cueEl.closest === 'function' && cueEl.closest('[hidden]')),
            );
            if (cueVisible && cueEl && typeof window.getComputedStyle === 'function') {
              try {
                const cueStyle = window.getComputedStyle(cueEl);
                const cueOpacity = Number.parseFloat(String(cueStyle?.opacity ?? '1'));
                if (
                  cueStyle?.display === 'none' ||
                  cueStyle?.visibility === 'hidden' ||
                  (Number.isFinite(cueOpacity) && cueOpacity <= 0)
                ) {
                  cueVisible = false;
                }
              } catch {
                cueVisible = false;
              }
            }
            const cueText = cueVisible && cueEl ? String(cueEl.textContent || '').trim() : '';
            let cueRectOk = cueVisible;
            if (cueVisible && cueEl && typeof cueEl.getBoundingClientRect === 'function') {
              try {
                const cr = cueEl.getBoundingClientRect();
                const tr =
                  typeof targetPopEl.getBoundingClientRect === 'function'
                    ? targetPopEl.getBoundingClientRect()
                    : null;
                const rightBound =
                  tr && Number.isFinite(tr.right) && tr.right > 0
                    ? windowViewportRight > 0
                      ? Math.min(tr.right, windowViewportRight)
                      : tr.right
                    : windowViewportRight;
                const topBound =
                  tr && Number.isFinite(tr.top) ? Math.max(0, tr.top) : 0;
                const bottomBound =
                  tr && Number.isFinite(tr.bottom) && tr.bottom > 0
                    ? windowViewportBottom > 0
                      ? Math.min(tr.bottom, windowViewportBottom)
                      : tr.bottom
                    : windowViewportBottom;
                cueRectOk = Boolean(
                  cr &&
                    Number.isFinite(cr.width) &&
                    cr.width > 0 &&
                    Number.isFinite(cr.height) &&
                    cr.height > 0 &&
                    (rightBound <= 0 || cr.right <= rightBound + 2) &&
                    (bottomBound <= 0 ||
                      (Number.isFinite(cr.top) &&
                        cr.top < bottomBound &&
                        Number.isFinite(cr.bottom) &&
                        cr.bottom > topBound)),
                );
              } catch {
                cueRectOk = false;
              }
            }
            if (!hasOverflowClass || !cueVisible || cueText.length === 0 || !cueRectOk) {
              uiLayoutOverflows.push({
                kind: 'target_popover_overflow_cue_missing',
                selector: '.nc-target-popover',
                axis: 'y',
                scrollPx: Math.round(scrollH - scrollT),
                clientPx: Math.round(clientH),
                sampleText:
                  'class=' +
                  String(hasOverflowClass) +
                  ' cue=' +
                  String(cueVisible) +
                  ' rect=' +
                  String(cueRectOk),
              });
            }
          }
        }
      }
    }
    const pactPopEl = document.querySelector('.nc-pact-popover');
    if (pactPopEl) {
      const pactPopHidden = Boolean(
        pactPopEl.hidden ||
          (typeof pactPopEl.closest === 'function' && pactPopEl.closest('[hidden]')),
      );
      if (!pactPopHidden) {
        const rawClientH = pactPopEl.clientHeight;
        const rawScrollH = pactPopEl.scrollHeight;
        const rawScrollT = pactPopEl.scrollTop;
        const clientH =
          typeof rawClientH === 'number' && Number.isFinite(rawClientH) ? rawClientH : 0;
        const scrollH =
          typeof rawScrollH === 'number' && Number.isFinite(rawScrollH) ? rawScrollH : 0;
        const scrollT =
          typeof rawScrollT === 'number' && Number.isFinite(rawScrollT) ? rawScrollT : 0;
        const pactOverflowDelta = scrollH - clientH;
        const pactBottomTol = Math.min(6, Math.max(2, Math.floor(pactOverflowDelta * 0.5)));
        if (
          clientH > 0 &&
          scrollH > 0 &&
          pactOverflowDelta > 2 &&
          scrollH - scrollT - clientH > pactBottomTol
        ) {
          let popCssVisible = true;
          if (typeof window.getComputedStyle === 'function') {
            try {
              const popStyle = window.getComputedStyle(pactPopEl);
              const popOpacity = Number.parseFloat(String(popStyle?.opacity ?? '1'));
              if (
                popStyle?.display === 'none' ||
                popStyle?.visibility === 'hidden' ||
                (Number.isFinite(popOpacity) && popOpacity <= 0)
              ) {
                popCssVisible = false;
              }
            } catch {
              popCssVisible = true;
            }
          }
          if (popCssVisible) {
            const cueEl =
              typeof pactPopEl.querySelector === 'function'
                ? pactPopEl.querySelector('.nc-pact-pop-scroll-cue') ||
                  pactPopEl.querySelector('[class*="scroll-cue"]')
                : null;
            let cueVisible = Boolean(
              cueEl &&
                !cueEl.hidden &&
                !(typeof cueEl.closest === 'function' && cueEl.closest('[hidden]')),
            );
            if (cueVisible && cueEl && typeof window.getComputedStyle === 'function') {
              try {
                const cueStyle = window.getComputedStyle(cueEl);
                const cueOpacity = Number.parseFloat(String(cueStyle?.opacity ?? '1'));
                if (
                  cueStyle?.display === 'none' ||
                  cueStyle?.visibility === 'hidden' ||
                  (Number.isFinite(cueOpacity) && cueOpacity <= 0)
                ) {
                  cueVisible = false;
                }
              } catch {
                cueVisible = false;
              }
            }
            const cueText = cueVisible && cueEl ? String(cueEl.textContent || '').trim() : '';
            let cueRectOk = cueVisible;
            if (cueVisible && cueEl && typeof cueEl.getBoundingClientRect === 'function') {
              try {
                const cr = cueEl.getBoundingClientRect();
                const pr =
                  typeof pactPopEl.getBoundingClientRect === 'function'
                    ? pactPopEl.getBoundingClientRect()
                    : null;
                const rightBound =
                  pr && Number.isFinite(pr.right) && pr.right > 0
                    ? windowViewportRight > 0
                      ? Math.min(pr.right, windowViewportRight)
                      : pr.right
                    : windowViewportRight;
                const topBound =
                  pr && Number.isFinite(pr.top) ? Math.max(0, pr.top) : 0;
                const bottomBound =
                  pr && Number.isFinite(pr.bottom) && pr.bottom > 0
                    ? windowViewportBottom > 0
                      ? Math.min(pr.bottom, windowViewportBottom)
                      : pr.bottom
                    : windowViewportBottom;
                cueRectOk = Boolean(
                  cr &&
                    Number.isFinite(cr.width) &&
                    cr.width > 0 &&
                    Number.isFinite(cr.height) &&
                    cr.height > 0 &&
                    (rightBound <= 0 || cr.right <= rightBound + 2) &&
                    (bottomBound <= 0 ||
                      (Number.isFinite(cr.top) &&
                        cr.top < bottomBound &&
                        Number.isFinite(cr.bottom) &&
                        cr.bottom > topBound)),
                );
              } catch {
                cueRectOk = false;
              }
            }
            if (!cueVisible || cueText.length === 0 || !cueRectOk) {
              uiLayoutOverflows.push({
                kind: 'pact_popover_overflow_uncued',
                selector: '.nc-pact-popover',
                axis: 'y',
                scrollPx: Math.round(scrollH - scrollT),
                clientPx: Math.round(clientH),
                sampleText: String(pactPopEl.textContent || '').trim().slice(0, 60),
              });
            }
          }
        }
      }
    }
    const blockingModalSelectors = [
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
    ];
    const modalCardSelectors = [
      ...blockingModalSelectors,
      '.nc-audio-mixer-popover',
    ];
    for (let i = 0; i < modalCardSelectors.length; i += 1) {
      const sel = modalCardSelectors[i];
      checkOverlaySurfaceOverflow('modal_card_overflow', sel, document.querySelector(sel));
    }
    // [R60-4] Batch 11P R69-B8U (src/ui/codexModal.ts:1756-1769): when .nc-codex-grid-pane
    // has vertical overflow (maxScroll > 4 && scrollTop < maxScroll - 4), require active
    // .nc-codex-grid-wrap--has-more-below class AND visible, non-empty, in-bounds
    // .nc-codex-grid-scroll-cue inside .nc-codex-grid-wrap.
    const codexWrapEl = document.querySelector('.nc-codex-grid-wrap');
    const codexPaneEl =
      codexWrapEl && typeof codexWrapEl.querySelector === 'function'
        ? codexWrapEl.querySelector('.nc-codex-grid-pane')
        : document.querySelector('.nc-codex-grid-pane');
    if (codexWrapEl && codexPaneEl) {
      const codexHidden = Boolean(
        codexWrapEl.hidden ||
          codexPaneEl.hidden ||
          (typeof codexWrapEl.closest === 'function' && codexWrapEl.closest('[hidden]')) ||
          (typeof codexPaneEl.closest === 'function' && codexPaneEl.closest('[hidden]')),
      );
      if (!codexHidden) {
        const rawClientH = codexPaneEl.clientHeight;
        const rawScrollH = codexPaneEl.scrollHeight;
        const rawScrollT = codexPaneEl.scrollTop;
        const clientH =
          typeof rawClientH === 'number' && Number.isFinite(rawClientH) ? rawClientH : 0;
        const scrollH =
          typeof rawScrollH === 'number' && Number.isFinite(rawScrollH) ? rawScrollH : 0;
        const scrollT =
          typeof rawScrollT === 'number' && Number.isFinite(rawScrollT) ? rawScrollT : 0;
        const maxScroll = scrollH - clientH;
        if (clientH > 0 && scrollH > 0 && maxScroll > 4 && scrollT < maxScroll - 4) {
          let codexHasMoreBelow = true;
          if (maxScroll - scrollT <= 46 && typeof codexPaneEl.getBoundingClientRect === 'function') {
            const codexGridContentEl =
              codexPaneEl.firstElementChild ||
              (typeof codexPaneEl.querySelector === 'function'
                ? codexPaneEl.querySelector('.nc-codex-sections, .nc-codex-grid')
                : null);
            if (
              codexGridContentEl &&
              typeof codexGridContentEl.getBoundingClientRect === 'function'
            ) {
              try {
                const paneRect = codexPaneEl.getBoundingClientRect();
                const gridRect = codexGridContentEl.getBoundingClientRect();
                if (
                  paneRect &&
                  gridRect &&
                  Number.isFinite(paneRect.height) &&
                  paneRect.height > 0 &&
                  Number.isFinite(gridRect.height) &&
                  gridRect.height > 0 &&
                  Number.isFinite(paneRect.bottom) &&
                  Number.isFinite(gridRect.bottom)
                ) {
                  codexHasMoreBelow = gridRect.bottom - paneRect.bottom > 4;
                }
              } catch {
                codexHasMoreBelow = true;
              }
            }
          }
          let codexWrapCssVisible = codexHasMoreBelow;
          if (codexWrapCssVisible && typeof window.getComputedStyle === 'function') {
            try {
              const wrapStyle = window.getComputedStyle(codexWrapEl);
              const wrapOpacity = Number.parseFloat(String(wrapStyle?.opacity ?? '1'));
              if (
                wrapStyle?.display === 'none' ||
                wrapStyle?.visibility === 'hidden' ||
                (Number.isFinite(wrapOpacity) && wrapOpacity <= 0)
              ) {
                codexWrapCssVisible = false;
              }
            } catch {
              codexWrapCssVisible = true;
            }
          }
          if (codexWrapCssVisible) {
          const hasMoreClass =
            codexWrapEl.classList && typeof codexWrapEl.classList.contains === 'function'
              ? Boolean(codexWrapEl.classList.contains('nc-codex-grid-wrap--has-more-below'))
              : typeof codexWrapEl.className === 'string' &&
                (' ' + codexWrapEl.className + ' ')
                  .replace(/\\s+/g, ' ')
                  .indexOf(' nc-codex-grid-wrap--has-more-below ') !== -1;
          const cueEl =
            typeof codexWrapEl.querySelector === 'function'
              ? codexWrapEl.querySelector('.nc-codex-grid-scroll-cue')
              : document.querySelector('.nc-codex-grid-scroll-cue');
          let cueVisible = Boolean(
            cueEl &&
              !cueEl.hidden &&
              !(typeof cueEl.closest === 'function' && cueEl.closest('[hidden]')),
          );
          if (cueVisible && cueEl && typeof window.getComputedStyle === 'function') {
            try {
              const cueStyle = window.getComputedStyle(cueEl);
              const cueOpacity = Number.parseFloat(String(cueStyle?.opacity ?? '1'));
              if (
                cueStyle?.display === 'none' ||
                cueStyle?.visibility === 'hidden' ||
                (Number.isFinite(cueOpacity) && cueOpacity <= 0)
              ) {
                cueVisible = false;
              }
            } catch {
              cueVisible = false;
            }
          }
          const cueText = cueVisible && cueEl ? String(cueEl.textContent || '').trim() : '';
          let cueRectOk = cueVisible;
          if (cueVisible && cueEl && typeof cueEl.getBoundingClientRect === 'function') {
            try {
              const cr = cueEl.getBoundingClientRect();
              const wr =
                typeof codexWrapEl.getBoundingClientRect === 'function'
                  ? codexWrapEl.getBoundingClientRect()
                  : null;
              const rightBound =
                wr && Number.isFinite(wr.right) && wr.right > 0
                  ? windowViewportRight > 0
                    ? Math.min(wr.right, windowViewportRight)
                    : wr.right
                  : windowViewportRight;
              const topBound = wr && Number.isFinite(wr.top) ? Math.max(0, wr.top) : 0;
              const bottomBound =
                wr && Number.isFinite(wr.bottom) && wr.bottom > 0
                  ? windowViewportBottom > 0
                    ? Math.min(wr.bottom, windowViewportBottom)
                    : wr.bottom
                  : windowViewportBottom;
              cueRectOk = Boolean(
                cr &&
                  Number.isFinite(cr.width) &&
                  cr.width > 0 &&
                  Number.isFinite(cr.height) &&
                  cr.height > 0 &&
                  (rightBound <= 0 || cr.right <= rightBound + 2) &&
                  (bottomBound <= 0 ||
                    (Number.isFinite(cr.top) &&
                      cr.top < bottomBound &&
                      Number.isFinite(cr.bottom) &&
                      cr.bottom > topBound)),
              );
            } catch {
              cueRectOk = false;
            }
          }
          if (!hasMoreClass || !cueVisible || cueText.length === 0 || !cueRectOk) {
            uiLayoutOverflows.push({
              kind: 'codex_grid_overflow_cue_missing',
              selector: '.nc-codex-grid-wrap .nc-codex-grid-scroll-cue',
              axis: 'y',
              scrollPx: Math.round(scrollH - scrollT),
              clientPx: Math.round(clientH),
              sampleText:
                'class=' +
                String(hasMoreClass) +
                ' cue=' +
                String(cueVisible) +
                ' rect=' +
                String(cueRectOk),
            });
          }
          }
        }
      }
    }
    const readRenderedBoxHeight = (el, allowZeroOpacity) => {
      if (!el || el.hidden || (typeof el.closest === 'function' && el.closest('[hidden]'))) {
        return 0;
      }
      if (typeof window.getComputedStyle === 'function') {
        try {
          const cs = window.getComputedStyle(el);
          const op = Number.parseFloat(String(cs?.opacity ?? '1'));
          if (
            cs?.display === 'none' ||
            cs?.visibility === 'hidden' ||
            (!allowZeroOpacity && Number.isFinite(op) && op <= 0)
          ) {
            return 0;
          }
        } catch {
          return 0;
        }
      }
      if (typeof el.getBoundingClientRect === 'function') {
        try {
          const r = el.getBoundingClientRect();
          if (
            !r ||
            !Number.isFinite(r.width) ||
            r.width <= 0 ||
            !Number.isFinite(r.height) ||
            r.height <= 0
          ) {
            return 0;
          }
          return r.height;
        } catch {
          return 0;
        }
      }
      return String(el.textContent || '').trim().length > 0 ? 1 : 0;
    };
    let openBlockingModalSel = '';
    for (let i = 0; i < blockingModalSelectors.length; i += 1) {
      const sel = blockingModalSelectors[i];
      // [QA-R55-1] 8/10 blocking modals animate in via nc-panel-enter starting at opacity: 0
      // while their backdrop is immediately opaque — ignore transient opacity: 0 on modal cards!
      if (readRenderedBoxHeight(document.querySelector(sel), true) > 0) {
        openBlockingModalSel = sel;
        break;
      }
    }
    if (openBlockingModalSel.length > 0) {
      const modalWhisperEl = document.querySelector('.nc-whisper-bar');
      const modalWhisperH = readRenderedBoxHeight(modalWhisperEl, false);
      if (modalWhisperH > 0) {
        const modalWhisperText = String(modalWhisperEl?.textContent || '').trim();
        uiLayoutOverflows.push({
          kind: 'whisper_bar_modal_bleed',
          selector: '.nc-whisper-bar',
          axis: 'y',
          scrollPx: Math.round(modalWhisperH),
          clientPx: 0,
          sampleText: (openBlockingModalSel + ': ' + modalWhisperText).slice(0, 60),
        });
      }
    }
    const floorTelemetryEl = document.querySelector('.nc-floor-telemetry');
    const floorTelemetryVisible = Boolean(
      floorTelemetryEl &&
        !floorTelemetryEl.hidden &&
        !(typeof floorTelemetryEl.closest === 'function' && floorTelemetryEl.closest('[hidden]')),
    );
    if (floorTelemetryVisible) {
      const chipEls = document.querySelectorAll('.nc-floor-telemetry .nc-floor-chip');
      for (let i = 0; i < chipEls.length; i += 1) {
        const cEl = chipEls[i];
        checkOverflowEl('floor_chip_overflow', '.nc-floor-chip', cEl, 'x', cEl.textContent);
      }
    }
    const topbarEl = document.querySelector('.nc-topbar');
    const topbarVisible = Boolean(
      topbarEl &&
        !topbarEl.hidden &&
        !(typeof topbarEl.closest === 'function' && topbarEl.closest('[hidden]')),
    );
    if (topbarVisible && topbarEl) {
      checkOverflowEl('topbar_overflow', '.nc-topbar', topbarEl, 'x', topbarEl.textContent);
    }
    // [R61][R63] Hard horizontal overflow guards enforcing @mon-core [R156-Play-1] / [R154-Play-1]
    // (runs ONLY inside readUiLayoutOverflows, NEVER in readDom(false) — zero forced reflow on Clean 60Hz).
    const condPillEl = document.querySelector('.nc-binding-bar .nc-condition-pill');
    if (condPillEl) {
      checkOverflowEl(
        'condition_pill_overflow',
        '.nc-condition-pill',
        condPillEl,
        'x',
        condPillEl.textContent,
        false,
      );
    }
    const codexGridPaneEl = document.querySelector('.nc-codex-modal .nc-codex-grid-pane');
    if (codexGridPaneEl) {
      checkOverflowEl(
        'codex_sections_overflow',
        '.nc-codex-grid-pane',
        codexGridPaneEl,
        'x',
        codexGridPaneEl.textContent,
        false,
      );
    }
    const codexSectionsEl = document.querySelector('.nc-codex-modal .nc-codex-sections');
    if (codexSectionsEl) {
      checkOverflowEl(
        'codex_sections_overflow',
        '.nc-codex-sections',
        codexSectionsEl,
        'x',
        codexSectionsEl.textContent,
        false,
      );
    }
    const codexSectionEls = document.querySelectorAll('.nc-codex-modal .nc-codex-section');
    for (let i = 0; i < codexSectionEls.length; i += 1) {
      const secEl = codexSectionEls[i];
      if (secEl) {
        checkOverflowEl(
          'codex_sections_overflow',
          '.nc-codex-section',
          secEl,
          'x',
          secEl.textContent,
          false,
        );
      }
    }
    const codexGridEls = document.querySelectorAll('.nc-codex-modal .nc-codex-grid');
    if (codexGridEls.length > 0) {
      for (let i = 0; i < codexGridEls.length; i += 1) {
        const gridEl = codexGridEls[i];
        if (gridEl) {
          checkOverflowEl(
            'codex_sections_overflow',
            '.nc-codex-grid',
            gridEl,
            'x',
            gridEl.textContent,
            false,
          );
        }
      }
    } else {
      const codexFlatGridEl = document.querySelector('.nc-codex-modal .nc-codex-grid');
      if (codexFlatGridEl) {
        checkOverflowEl(
          'codex_sections_overflow',
          '.nc-codex-grid',
          codexFlatGridEl,
          'x',
          codexFlatGridEl.textContent,
          false,
        );
      }
    }
    // [R65][R67][R68][R69] Informational cross-battle stale-count guard tracking @mon-core [R161-Play-2]
    // (pure DOM visibility/text/children read; runs ONLY inside readUiLayoutOverflows).
    const isElHiddenForLog = (el) => {
      if (!el) return true;
      if (
        el.hidden ||
        (typeof el.closest === 'function' && el.closest('[hidden]'))
      ) {
        return true;
      }
      let cur = el;
      let depth = 0;
      while (cur && depth < 32) {
        if (cur.hidden) {
          return true;
        }
        if (typeof window.getComputedStyle === 'function') {
          try {
            const st = window.getComputedStyle(cur);
            if (st && (st.display === 'none' || st.visibility === 'hidden')) {
              return true;
            }
          } catch {
            // fall through
          }
        }
        cur = cur.parentElement || null;
        depth += 1;
      }
      return false;
    };
    // [R69][R77-1][R78-1] Boundary-scoped visibility check strictly inside stopAt (drawerBodyEl):
    // NEVER walks into or past stopAt (nor calls closest('[hidden]')), AND handles real browser CSS
    // visibility inheritance when stopAt itself inherits visibility:hidden from a hidden drawer ancestor!
    const isElHiddenWithin = (el, stopAt, stopAtVisibilityHidden) => {
      if (!el) return true;
      let cur = el;
      let depth = 0;
      while (cur && cur !== stopAt && depth < 32) {
        if (cur.hidden) {
          return true;
        }
        if (stopAtVisibilityHidden && cur.style && cur.style.visibility === 'hidden') {
          return true;
        }
        if (typeof window.getComputedStyle === 'function') {
          try {
            const st = window.getComputedStyle(cur);
            if (
              st &&
              (st.display === 'none' || (!stopAtVisibilityHidden && st.visibility === 'hidden'))
            ) {
              return true;
            }
          } catch {
            // fall through
          }
        }
        cur = cur.parentElement || null;
        depth += 1;
      }
      return false;
    };
    const battleLogDrawerEl = document.querySelector('.nc-battle-log-drawer');
    if (battleLogDrawerEl) {
      const drawerHidden = isElHiddenForLog(battleLogDrawerEl);
      if (drawerHidden) {
        const drawerCountEl =
          (typeof battleLogDrawerEl.querySelector === 'function'
            ? battleLogDrawerEl.querySelector('.nc-battle-log-count')
            : null) || document.querySelector('.nc-battle-log-drawer .nc-battle-log-count');
        const countText = String(drawerCountEl?.textContent || '').trim();
        const countMatch = /(最近|关键)?\\s*(\\d+)\\s*\\/\\s*(\\d+)\\s*条/.exec(countText);
        const countPrefix = countMatch ? String(countMatch[1] || '') : '';
        const parsedFirst = countMatch ? Number.parseInt(countMatch[2], 10) : 0;
        const parsedSecond = countMatch ? Number.parseInt(countMatch[3], 10) : 0;
        const staleCount =
          countPrefix === '关键'
            ? Math.max(
                Number.isFinite(parsedFirst) ? parsedFirst : 0,
                Number.isFinite(parsedSecond) ? parsedSecond : 0,
              )
            : Number.isFinite(parsedFirst)
              ? parsedFirst
              : 0;
        if (staleCount > 0 || countPrefix === '关键') {
          const drawerBodyEl =
            (typeof battleLogDrawerEl.querySelector === 'function'
              ? battleLogDrawerEl.querySelector('.nc-battle-log-body')
              : null) || document.querySelector('.nc-battle-log-drawer .nc-battle-log-body');
          let bodyVisibilityHidden = false;
          if (drawerBodyEl && typeof window.getComputedStyle === 'function') {
            try {
              const bodySt = window.getComputedStyle(drawerBodyEl);
              if (bodySt && bodySt.visibility === 'hidden') {
                bodyVisibilityHidden = true;
              }
            } catch {
              // fall through
            }
          }
          const bodyChildrenLen =
            drawerBodyEl && drawerBodyEl.children && typeof drawerBodyEl.children.length === 'number'
              ? drawerBodyEl.children.length
              : 0;
          // [R78-1] Query .nc-battle-log-item strictly (src/ui/hud.ts renders items inside
          // .nc-battle-log-group wrappers, so a visible wrapper holding only hidden items must NOT
          // mask a stale count).
          const bodyEntryNodes =
            drawerBodyEl && typeof drawerBodyEl.querySelectorAll === 'function'
              ? Array.from(drawerBodyEl.querySelectorAll('.nc-battle-log-item'))
              : [];
          // [R79-2] In real src/ui/hud.ts, .nc-battle-log-group and .nc-battle-log-empty are
          // never rendered together; query .nc-battle-log-group so a visible group holding only
          // hidden .nc-battle-log-item children (without .nc-battle-log-empty) still triggers
          // stale-count detection when parsedFirst > 0.
          const bodyGroupNodes =
            drawerBodyEl && typeof drawerBodyEl.querySelectorAll === 'function'
              ? Array.from(drawerBodyEl.querySelectorAll('.nc-battle-log-group'))
              : [];
          let visibleEntryCount = 0;
          for (let bi = 0; bi < bodyEntryNodes.length; bi += 1) {
            if (!isElHiddenWithin(bodyEntryNodes[bi], drawerBodyEl, bodyVisibilityHidden)) {
              visibleEntryCount += 1;
            }
          }
          const emptyNodes =
            drawerBodyEl && typeof drawerBodyEl.querySelectorAll === 'function'
              ? Array.from(drawerBodyEl.querySelectorAll('.nc-battle-log-empty'))
              : [];
          const collectEmptyNodes = [];
          for (let ei = 0; ei < emptyNodes.length; ei += 1) {
            if (
              emptyNodes[ei] &&
              !isElHiddenWithin(emptyNodes[ei], drawerBodyEl, bodyVisibilityHidden)
            ) {
              collectEmptyNodes.push(emptyNodes[ei]);
            }
          }
          if (collectEmptyNodes.length === 0 && drawerBodyEl && drawerBodyEl.children && bodyChildrenLen > 0) {
            for (let ci = 0; ci < bodyChildrenLen; ci += 1) {
              const ch = drawerBodyEl.children[ci];
              if (
                ch &&
                ch.classList &&
                typeof ch.classList.contains === 'function' &&
                ch.classList.contains('nc-battle-log-empty') &&
                !isElHiddenWithin(ch, drawerBodyEl, bodyVisibilityHidden)
              ) {
                collectEmptyNodes.push(ch);
              }
            }
          }
          let hasUnfilteredEmptyPlaceholder = false;
          let hasFilteredEmptyPlaceholder = false;
          for (let ei = 0; ei < collectEmptyNodes.length; ei += 1) {
            const en = collectEmptyNodes[ei];
            const isFiltered = Boolean(
              en &&
                en.classList &&
                typeof en.classList.contains === 'function' &&
                en.classList.contains('nc-battle-log-empty--filtered'),
            );
            if (isFiltered) {
              hasFilteredEmptyPlaceholder = true;
            } else {
              hasUnfilteredEmptyPlaceholder = true;
            }
          }
          const bodyEmpty = Boolean(
            drawerBodyEl &&
              ((bodyChildrenLen === 0 &&
                String(drawerBodyEl.textContent || '').trim().length === 0) ||
                (visibleEntryCount === 0 &&
                  hasUnfilteredEmptyPlaceholder &&
                  staleCount > 0) ||
                (visibleEntryCount === 0 &&
                  hasFilteredEmptyPlaceholder &&
                  Number.isFinite(parsedFirst) &&
                  parsedFirst > 0) ||
                (visibleEntryCount === 0 &&
                  (bodyEntryNodes.length > 0 || bodyGroupNodes.length > 0) &&
                  Number.isFinite(parsedFirst) &&
                  parsedFirst > 0)),
          );
          const bindingBarForLog = document.querySelector('.nc-binding-bar');
          const outOfBattle = !bindingBarForLog || isElHiddenForLog(bindingBarForLog);
          if (bodyEmpty || outOfBattle) {
            uiLayoutOverflows.push({
              kind: 'battle_log_drawer_stale_count',
              selector: '.nc-battle-log-drawer .nc-battle-log-count',
              axis: 'y',
              scrollPx: staleCount > 0 ? staleCount : 1,
              clientPx: 0,
              sampleText: countText.slice(0, 60),
            });
          }
        }
      }
    }
    // [R65] Hard 07-shrine 720p card & inline pill overflow guard (runs ONLY inside
    // readUiLayoutOverflows, NEVER in readDom(false)). Uses getClientRects/getBoundingClientRect
    // for display:inline .nc-shrine-num / .nc-shrine-effect-note where Blink clientWidth===0.
    const shrineModalEl = document.querySelector('.nc-shrine-modal');
    const shrineModalVisible = Boolean(
      shrineModalEl &&
        !shrineModalEl.hidden &&
        !(typeof shrineModalEl.closest === 'function' && shrineModalEl.closest('[hidden]')),
    );
    if (shrineModalVisible && shrineModalEl) {
      const shrineModalRect =
        typeof shrineModalEl.getBoundingClientRect === 'function'
          ? shrineModalEl.getBoundingClientRect()
          : null;
      const shrineCardsEl =
        (typeof shrineModalEl.querySelector === 'function'
          ? shrineModalEl.querySelector('.nc-shrine-cards')
          : null) || document.querySelector('.nc-shrine-modal .nc-shrine-cards');
      if (shrineCardsEl) {
        checkOverflowEl(
          'shrine_card_overflow',
          '.nc-shrine-cards',
          shrineCardsEl,
          'x',
          shrineCardsEl.textContent,
          false,
        );
      }
      const shrineCardEls =
        typeof shrineModalEl.querySelectorAll === 'function'
          ? shrineModalEl.querySelectorAll('.nc-shrine-card')
          : document.querySelectorAll('.nc-shrine-modal .nc-shrine-card');
      for (let ci = 0; ci < shrineCardEls.length; ci += 1) {
        const cardEl = shrineCardEls[ci];
        if (
          !cardEl ||
          cardEl.hidden ||
          (typeof cardEl.closest === 'function' && cardEl.closest('[hidden]'))
        ) {
          continue;
        }
        checkOverflowEl('shrine_card_overflow', '.nc-shrine-card', cardEl, 'x', cardEl.textContent, false);
        checkOverflowEl('shrine_card_overflow', '.nc-shrine-card', cardEl, 'y', cardEl.textContent, false);
        if (
          shrineModalRect &&
          Number.isFinite(shrineModalRect.left) &&
          Number.isFinite(shrineModalRect.right) &&
          Number.isFinite(shrineModalRect.top) &&
          Number.isFinite(shrineModalRect.bottom) &&
          shrineModalRect.right > shrineModalRect.left &&
          shrineModalRect.bottom > shrineModalRect.top &&
          typeof cardEl.getBoundingClientRect === 'function'
        ) {
          const cardRect = cardEl.getBoundingClientRect();
          if (
            cardRect &&
            Number.isFinite(cardRect.left) &&
            Number.isFinite(cardRect.right) &&
            Number.isFinite(cardRect.top) &&
            Number.isFinite(cardRect.bottom) &&
            cardRect.right > cardRect.left &&
            cardRect.bottom > cardRect.top
          ) {
            const rawVpW = window.innerWidth;
            const vpRight = typeof rawVpW === 'number' && Number.isFinite(rawVpW) && rawVpW > 0 ? rawVpW : 0;
            const boundLeft = Math.max(shrineModalRect.left, 0);
            const boundRight = vpRight > 0 ? Math.min(shrineModalRect.right, vpRight) : shrineModalRect.right;
            const boundW = Math.max(1, boundRight - boundLeft);
            const overrunX = Math.max(
              cardRect.right - boundRight,
              boundLeft - cardRect.left,
              0,
            );
            if (overrunX > 2) {
              uiLayoutOverflows.push({
                kind: 'shrine_card_overflow',
                selector: '.nc-shrine-card',
                axis: 'x',
                scrollPx: Math.round(boundW + overrunX),
                clientPx: Math.round(boundW),
                sampleText: String(cardEl.textContent || '').trim().slice(0, 60),
              });
            }
            const rawVpH = window.innerHeight;
            const vpBottom = typeof rawVpH === 'number' && Number.isFinite(rawVpH) && rawVpH > 0 ? rawVpH : 0;
            const boundTop = Math.max(shrineModalRect.top, 0);
            const boundBottom = vpBottom > 0 ? Math.min(shrineModalRect.bottom, vpBottom) : shrineModalRect.bottom;
            const boundH = Math.max(1, boundBottom - boundTop);
            const overrunY = Math.max(
              cardRect.bottom - boundBottom,
              boundTop - cardRect.top,
              0,
            );
            if (overrunY > 2) {
              uiLayoutOverflows.push({
                kind: 'shrine_card_overflow',
                selector: '.nc-shrine-card',
                axis: 'y',
                scrollPx: Math.round(boundH + overrunY),
                clientPx: Math.round(boundH),
                sampleText: String(cardEl.textContent || '').trim().slice(0, 60),
              });
            }
          }
        }
        const effectEls =
          typeof cardEl.querySelectorAll === 'function' ? cardEl.querySelectorAll('.nc-shrine-effect') : [];
        for (let ei = 0; ei < effectEls.length; ei += 1) {
          const effectEl = effectEls[ei];
          if (
            !effectEl ||
            effectEl.hidden ||
            (typeof effectEl.closest === 'function' && effectEl.closest('[hidden]'))
          ) {
            continue;
          }
          checkOverflowEl('shrine_card_overflow', '.nc-shrine-effect', effectEl, 'x', effectEl.textContent, false);
          checkOverflowEl('shrine_card_overflow', '.nc-shrine-effect', effectEl, 'y', effectEl.textContent, false);
          const effectTextEls =
            typeof effectEl.querySelectorAll === 'function'
              ? effectEl.querySelectorAll('.nc-shrine-effect-text')
              : [];
          for (let ti = 0; ti < effectTextEls.length; ti += 1) {
            const textEl = effectTextEls[ti];
            if (
              !textEl ||
              textEl.hidden ||
              (typeof textEl.closest === 'function' && textEl.closest('[hidden]'))
            ) {
              continue;
            }
            checkOverflowEl(
              'shrine_card_overflow',
              '.nc-shrine-effect-text',
              textEl,
              'x',
              textEl.textContent,
              false,
            );
            checkOverflowEl(
              'shrine_card_overflow',
              '.nc-shrine-effect-text',
              textEl,
              'y',
              textEl.textContent,
              false,
            );
          }
          const effectRect =
            typeof effectEl.getBoundingClientRect === 'function'
              ? effectEl.getBoundingClientRect()
              : null;
          const inlineEls =
            typeof effectEl.querySelectorAll === 'function'
              ? effectEl.querySelectorAll('.nc-shrine-effect-note, .nc-shrine-num')
              : [];
          for (let ii = 0; ii < inlineEls.length; ii += 1) {
            const inlineEl = inlineEls[ii];
            if (
              !inlineEl ||
              inlineEl.hidden ||
              (typeof inlineEl.closest === 'function' && inlineEl.closest('[hidden]'))
            ) {
              continue;
            }
            const inlineSel =
              inlineEl.classList &&
              typeof inlineEl.classList.contains === 'function' &&
              inlineEl.classList.contains('nc-shrine-num')
                ? '.nc-shrine-num'
                : '.nc-shrine-effect-note';
            const rawInlineCw = inlineEl.clientWidth;
            if (typeof rawInlineCw === 'number' && Number.isFinite(rawInlineCw) && rawInlineCw > 0) {
              checkOverflowEl(
                'shrine_card_overflow',
                inlineSel,
                inlineEl,
                'x',
                inlineEl.textContent,
                false,
              );
            }
            if (
              effectRect &&
              Number.isFinite(effectRect.left) &&
              Number.isFinite(effectRect.right) &&
              Number.isFinite(effectRect.top) &&
              Number.isFinite(effectRect.bottom) &&
              effectRect.right > effectRect.left &&
              effectRect.bottom > effectRect.top
            ) {
              const clientRects =
                typeof inlineEl.getClientRects === 'function'
                  ? Array.from(inlineEl.getClientRects())
                  : [];
              const rawRects =
                clientRects.length > 0
                  ? clientRects
                  : typeof inlineEl.getBoundingClientRect === 'function'
                    ? [inlineEl.getBoundingClientRect()]
                    : [];
              for (let ri = 0; ri < rawRects.length; ri += 1) {
                const r = rawRects[ri];
                if (
                  !r ||
                  !Number.isFinite(r.left) ||
                  !Number.isFinite(r.right) ||
                  !Number.isFinite(r.top) ||
                  !Number.isFinite(r.bottom) ||
                  r.right <= r.left ||
                  r.bottom <= r.top
                ) {
                  continue;
                }
                if (r.right > effectRect.right + 2 || r.left < effectRect.left - 2) {
                  const overrunX = Math.max(r.right - effectRect.right, effectRect.left - r.left, 0);
                  uiLayoutOverflows.push({
                    kind: 'shrine_card_overflow',
                    selector: inlineSel,
                    axis: 'x',
                    scrollPx: Math.round(effectRect.right - effectRect.left + overrunX),
                    clientPx: Math.round(effectRect.right - effectRect.left),
                    sampleText: String(inlineEl.textContent || '').trim().slice(0, 60),
                  });
                  break;
                }
                if (r.bottom > effectRect.bottom + 2 || r.top < effectRect.top - 2) {
                  const overrunY = Math.max(r.bottom - effectRect.bottom, effectRect.top - r.top, 0);
                  uiLayoutOverflows.push({
                    kind: 'shrine_card_overflow',
                    selector: inlineSel,
                    axis: 'y',
                    scrollPx: Math.round(effectRect.bottom - effectRect.top + overrunY),
                    clientPx: Math.round(effectRect.bottom - effectRect.top),
                    sampleText: String(inlineEl.textContent || '').trim().slice(0, 60),
                  });
                  break;
                }
              }
            }
          }
        }
      }
    }
    return uiLayoutOverflows;
  };

  const readDom = (includeLayoutCheck = false) => {
    const floorEl = document.querySelector('.nc-floor-badge');
    const floorBadgeText = floorEl ? String(floorEl.textContent || '').trim() : '';
    const floorMatch = /第\\s*(\\d+)\\s*\\/\\s*(\\d+)\\s*层/.exec(floorBadgeText);
    const floor = floorMatch ? Number.parseInt(floorMatch[1], 10) : null;
    const maxFloors = floorMatch ? Number.parseInt(floorMatch[2], 10) : null;

    let stepCount = null;
    const metaPills = document.querySelectorAll('.nc-topbar-left .nc-meta-pill');
    for (let i = 0; i < metaPills.length; i += 1) {
      const pill = metaPills[i];
      const labelSpan = pill.querySelector('span');
      if (labelSpan && String(labelSpan.textContent || '').trim() === '步数') {
        const strongEl = pill.querySelector('strong');
        const parsed = strongEl ? Number.parseInt(String(strongEl.textContent || '').trim(), 10) : NaN;
        if (Number.isInteger(parsed) && parsed >= 0) {
          stepCount = parsed;
        }
        break;
      }
    }

    const relicCountEl = document.querySelector('.nc-relic-count');
    const relicCountMatch = relicCountEl
      ? /^(\\d+)\\s*件/.exec(String(relicCountEl.textContent || '').trim())
      : null;
    const relicCount = relicCountMatch ? Number.parseInt(relicCountMatch[1], 10) : null;
    const relicListEl = document.querySelector('.nc-relic-list');
    const relicIds =
      relicListEl && !relicListEl.hidden
        ? Array.from(relicListEl.querySelectorAll('.nc-relic-slot[data-relic-id]'))
            .map((el) => String((el.dataset && el.dataset.relicId) || '').trim())
            .filter((id) => id.length > 0)
        : [];

    const codexBtnEl = document.querySelector('.nc-codex-btn');
    const codexMatch = codexBtnEl
      ? /兽谱\\s*\\(\\s*(\\d+)\\s*\\/\\s*(\\d+)\\s*\\)/.exec(String(codexBtnEl.textContent || ''))
      : null;
    const codexPactedCount = codexMatch ? Number.parseInt(codexMatch[1], 10) : null;

    const minimapPanel = document.querySelector('.nc-minimap-panel');
    const minimapHidden = minimapPanel ? Boolean(minimapPanel.hidden) : true;
    const minimapHearthLegendEl =
      minimapPanel && typeof minimapPanel.querySelector === 'function'
        ? minimapPanel.querySelector('.nc-minimap-legend .nc-legend-item[data-legend-marker="hearth"]')
        : document.querySelector('.nc-minimap-legend .nc-legend-item[data-legend-marker="hearth"]');
    const minimapHearthLegendVisible = Boolean(
      !minimapHidden &&
        minimapHearthLegendEl &&
        !minimapHearthLegendEl.hidden &&
        !(
          typeof minimapHearthLegendEl.closest === 'function' &&
          minimapHearthLegendEl.closest('[hidden]')
        ),
    );
    const minimapBrazierLegendEl =
      minimapPanel && typeof minimapPanel.querySelector === 'function'
        ? minimapPanel.querySelector('.nc-minimap-legend .nc-legend-item[data-legend-marker="brazier"]')
        : document.querySelector('.nc-minimap-legend .nc-legend-item[data-legend-marker="brazier"]');
    const minimapBrazierLegendVisible = Boolean(
      !minimapHidden &&
        minimapBrazierLegendEl &&
        !minimapBrazierLegendEl.hidden &&
        !(
          typeof minimapBrazierLegendEl.closest === 'function' &&
          minimapBrazierLegendEl.closest('[hidden]')
        ),
    );
    const floorTelemetryEl = document.querySelector('.nc-floor-telemetry');
    const floorTelemetryVisible = Boolean(
      floorTelemetryEl &&
        !floorTelemetryEl.hidden &&
        !(typeof floorTelemetryEl.closest === 'function' && floorTelemetryEl.closest('[hidden]')),
    );
    const vaultChipEl = floorTelemetryVisible ? floorTelemetryEl.querySelector('.nc-floor-chip--vault') : null;
    const vaultChipMatch = vaultChipEl ? /宝库\\s*(\\d+)/.exec(String(vaultChipEl.textContent || '')) : null;
    const floorTelemetryVaultCount = vaultChipMatch ? Number.parseInt(vaultChipMatch[1], 10) : 0;
    const trapChipEl = floorTelemetryVisible ? floorTelemetryEl.querySelector('.nc-floor-chip--trap') : null;
    const trapChipMatch = trapChipEl ? /机关\\s*(\\d+)/.exec(String(trapChipEl.textContent || '')) : null;
    const floorTelemetryTrapCount = trapChipMatch ? Number.parseInt(trapChipMatch[1], 10) : 0;
    const altarChipEl = floorTelemetryVisible ? floorTelemetryEl.querySelector('.nc-floor-chip--altar') : null;
    const altarChipMatch = altarChipEl ? /血契\\s*(\\d+)/.exec(String(altarChipEl.textContent || '')) : null;
    const floorTelemetryAltarCount = altarChipMatch ? Number.parseInt(altarChipMatch[1], 10) : 0;
    const eliteTrialChipEl = floorTelemetryVisible
      ? floorTelemetryEl.querySelector('.nc-floor-chip--elite-trial')
      : null;
    const eliteTrialChipMatch = eliteTrialChipEl
      ? /试炼\\s*(\\d+)/.exec(String(eliteTrialChipEl.textContent || ''))
      : null;
    const floorTelemetryEliteTrialCount = eliteTrialChipMatch
      ? Number.parseInt(eliteTrialChipMatch[1], 10)
      : 0;
    const secretRoomChipEl = floorTelemetryVisible
      ? floorTelemetryEl.querySelector('.nc-floor-chip--secret-room')
      : null;
    const secretRoomChipMatch = secretRoomChipEl
      ? /暗室\\s*(\\d+)/.exec(String(secretRoomChipEl.textContent || ''))
      : null;
    const floorTelemetrySecretRoomCount = secretRoomChipMatch
      ? Number.parseInt(secretRoomChipMatch[1], 10)
      : 0;
    const rawThemeChipEl = floorTelemetryVisible
      ? floorTelemetryEl.querySelector('.nc-floor-chip--theme')
      : null;
    const themeChipVisible = Boolean(
      rawThemeChipEl &&
        !rawThemeChipEl.hidden &&
        !(typeof rawThemeChipEl.closest === 'function' && rawThemeChipEl.closest('[hidden]')),
    );
    const floorThemeChipText = themeChipVisible
      ? String(rawThemeChipEl.textContent || '').trim() || null
      : null;
    const floorThemeRuleId =
      themeChipVisible && rawThemeChipEl.dataset && rawThemeChipEl.dataset.ruleId
        ? String(rawThemeChipEl.dataset.ruleId).trim() || null
        : null;
    const floorThemeTidePhase =
      themeChipVisible && rawThemeChipEl.dataset && rawThemeChipEl.dataset.tidePhase
        ? String(rawThemeChipEl.dataset.tidePhase).trim() || null
        : null;
    const coordEl = document.querySelector('.nc-minimap-coord');
    const minimapCoordText = coordEl ? String(coordEl.textContent || '').trim() : '';
    const coordMatch = /\\(\\s*(-?\\d+)\\s*,\\s*(-?\\d+)\\s*\\)/.exec(minimapCoordText);
    const playerX = coordMatch ? Number.parseInt(coordMatch[1], 10) : null;
    const playerY = coordMatch ? Number.parseInt(coordMatch[2], 10) : null;

    const motionBtn = document.querySelector('.nc-motion-btn');
    const motionBtnText = motionBtn ? String(motionBtn.textContent || '').trim() : '';
    const motionBtnTitle = motionBtn ? String(motionBtn.title || '').trim() : '';
    const shell = document.querySelector('.nc-stage-shell');
    const motionAttr = shell && shell.dataset ? (shell.dataset.ncMotion || null) : null;
    const osReducedMedia =
      typeof window.matchMedia === 'function'
        ? Boolean(window.matchMedia('(prefers-reduced-motion: reduce)').matches)
        : false;

    const bindingBar = document.querySelector('.nc-binding-bar');
    const bindingBarVisible = Boolean(bindingBar && !bindingBar.hidden);
    const targetNameEl = document.querySelector('.nc-binding-target-name');
    const bindingTargetName =
      bindingBarVisible && targetNameEl ? String(targetNameEl.textContent || '').trim() : '';
    const chanceEl = document.querySelector('.nc-binding-chance-value');
    const bindingChanceText = chanceEl ? String(chanceEl.textContent || '').trim() : '';
    const chanceMatch = /(\\d+)\\s*%/.exec(bindingChanceText);
    const bindingChancePct = chanceMatch ? Number.parseInt(chanceMatch[1], 10) : null;
    let bindingBonusPct = null;
    if (bindingBarVisible) {
      const factorChips = Array.from(document.querySelectorAll('.nc-binding-factors .nc-factor-chip'));
      for (let i = 0; i < factorChips.length; i += 1) {
        const chip = factorChips[i];
        if (!chip || chip.hidden) continue;
        const m = /^[▲▼]\\s*契修?\\s*([+-]?\\d+)\\s*%$/.exec(String(chip.textContent || '').trim());
        if (m) {
          const parsed = Number.parseInt(m[1], 10);
          if (Number.isFinite(parsed)) {
            bindingBonusPct = parsed;
          }
          break;
        }
      }
    }
    const conditionPillEl = document.querySelector('.nc-condition-pill');
    const conditionPillState =
      !bindingBarVisible || !conditionPillEl || conditionPillEl.hidden
        ? 'hidden'
        : conditionPillEl.classList.contains('nc-condition-pill--met')
          ? 'met'
          : conditionPillEl.classList.contains('nc-condition-pill--unmet')
            ? 'unmet'
            : 'hidden';
    const fleeBtnEl = bindingBarVisible
      ? document.querySelector('.nc-battle-action-btn--flee')
      : null;
    const fleeBtnVisible = Boolean(
      fleeBtnEl &&
        !fleeBtnEl.hidden &&
        !(typeof fleeBtnEl.closest === 'function' && fleeBtnEl.closest('[hidden]')),
    );
    const battleFleeDisabled = fleeBtnVisible ? Boolean(fleeBtnEl.disabled) : null;

    let battleTurn = null;
    if (bindingBarVisible) {
      const turnEl = document.querySelector('.nc-binding-bar .nc-meta-pill');
      if (
        turnEl &&
        !turnEl.hidden &&
        !(typeof turnEl.closest === 'function' && turnEl.closest('[hidden]'))
      ) {
        const tm = /^第\\s*(\\d+)\\s*回合$/.exec(String(turnEl.textContent || '').trim());
        if (tm) {
          const parsedTurn = Number.parseInt(tm[1], 10);
          if (Number.isFinite(parsedTurn)) {
            battleTurn = parsedTurn;
          }
        }
      }
    }

    const pactHintEl = bindingBarVisible ? document.querySelector('.nc-pact-hint-strip') : null;
    const pactHintVisible = Boolean(
      pactHintEl &&
        !pactHintEl.hidden &&
        !(typeof pactHintEl.closest === 'function' && pactHintEl.closest('[hidden]')),
    );
    const pactHintText = pactHintVisible ? String(pactHintEl.textContent || '').trim() : '';

    // [R65] Zero-reflow battle-outro / non-battle empty-shell & single-foe [Tab] DOM snapshot
    // (strictly .hidden / closest('[hidden]') / .disabled / .classList / .getAttribute — 0 layout reads!).
    const isDomElVisibleNoReflow = (el) =>
      Boolean(el && !el.hidden && !(typeof el.closest === 'function' && el.closest('[hidden]')));
    const hudRootEl = document.querySelector('.nc-hud');
    const battleOutroActive = Boolean(
      hudRootEl &&
        ((hudRootEl.classList &&
          typeof hudRootEl.classList.contains === 'function' &&
          hudRootEl.classList.contains('nc-hud--battle-outro')) ||
          (typeof hudRootEl.getAttribute === 'function' &&
            hudRootEl.getAttribute('data-battle-outro') === 'true')),
    );
    const battleActionsVisible = isDomElVisibleNoReflow(document.querySelector('.nc-battle-actions'));
    const battleTargetBtnVisible = isDomElVisibleNoReflow(
      document.querySelector('.nc-battle-action-btn--target'),
    );
    const battleActionHintVisible = isDomElVisibleNoReflow(
      document.querySelector('.nc-battle-hint-pill'),
    );
    const battleActionBtns = document.querySelectorAll('.nc-battle-actions .nc-battle-action-btn');
    let battleVisibleEnabledActionBtnCount = 0;
    for (let i = 0; i < battleActionBtns.length; i += 1) {
      const ab = battleActionBtns[i];
      if (isDomElVisibleNoReflow(ab) && !ab.disabled) {
        battleVisibleEnabledActionBtnCount += 1;
      }
    }

    const whisperBarEl = document.querySelector('.nc-whisper-bar');
    const whisperBarVisible = Boolean(
      whisperBarEl &&
        !whisperBarEl.hidden &&
        !(typeof whisperBarEl.closest === 'function' && whisperBarEl.closest('[hidden]')),
    );
    const whisperText =
      whisperBarVisible && whisperBarEl
        ? String(whisperBarEl.textContent || '').trim().slice(0, 160)
        : '';
    let whisperTick = null;
    const whisperHasClass = (cls) =>
      Boolean(
        whisperBarEl &&
          whisperBarEl.classList &&
          typeof whisperBarEl.classList.contains === 'function' &&
          whisperBarEl.classList.contains(cls),
      );
    if (
      whisperBarVisible &&
      !whisperHasClass('nc-whisper-bar--saved') &&
      !whisperHasClass('nc-whisper-bar--warn')
    ) {
      const wm = /^#(\\d+)\\s+/.exec(whisperText);
      if (wm) {
        const parsedTick = Number.parseInt(wm[1], 10);
        if (Number.isFinite(parsedTick)) {
          whisperTick = parsedTick;
        }
      }
    }

    const chasingPill = document.querySelector('.nc-chasing-pill');
    const battleChasePillVisible = Boolean(chasingPill && !chasingPill.hidden);

    const isBackdropOpen = (sel) => {
      const el = document.querySelector(sel);
      return Boolean(el && !el.hidden);
    };
    const baseCampOpen = isBackdropOpen('.nc-basecamp-backdrop');
    const shrineOpen = isBackdropOpen('.nc-shrine-backdrop');
    const sanctuaryOpen = isBackdropOpen('.nc-sanctuary-backdrop');
    const vaultOpen = isBackdropOpen('.nc-vault-backdrop');
    const vaultOptionCount = vaultOpen
      ? document.querySelectorAll('.nc-vault-options button').length
      : 0;
    const altarOpen = isBackdropOpen('.nc-altar-backdrop');
    const altarOptionCount = altarOpen
      ? document.querySelectorAll('.nc-altar-options button').length
      : 0;
    const eliteTrialOpen = isBackdropOpen('.nc-elite-trial-backdrop');
    const eliteTrialOptionCount = eliteTrialOpen
      ? document.querySelectorAll('.nc-elite-trial-options button').length
      : 0;
    const synergyStripEl = document.querySelector('.nc-synergy-strip');
    const synergyHostEl = document.querySelector('.nc-relic-synergy-hud');
    let relicSynergyActiveCount = 0;
    if (synergyStripEl) {
      const stripHidden = Boolean(
        synergyStripEl.hidden ||
          (typeof synergyStripEl.closest === 'function' && synergyStripEl.closest('[hidden]')),
      );
      relicSynergyActiveCount = !stripHidden
        ? synergyStripEl.querySelectorAll('.nc-synergy-pill').length
        : 0;
    } else {
      const synergyActive = Boolean(
        synergyHostEl &&
          synergyHostEl.getAttribute &&
          synergyHostEl.getAttribute('data-relic-synergy-hud') === 'active',
      );
      const synergyCountMatch = synergyActive
        ? /遗物共鸣\\s*\\(\\s*(\\d+)\\s*\\)/.exec(String(synergyHostEl.textContent || ''))
        : null;
      relicSynergyActiveCount = synergyCountMatch
        ? Number.parseInt(synergyCountMatch[1], 10)
        : synergyActive
          ? document.querySelectorAll('.nc-relic-synergy-hud .nc-relic-synergy-chip').length
          : 0;
    }
    const pactReplaceOpen = isBackdropOpen('.nc-pact-replace-backdrop');
    let pactReplaceRecommendedSlot = null;
    if (pactReplaceOpen) {
      const recEl = document.querySelector(
        '.nc-pact-replace-backdrop [aria-current="true"][data-slot-index]',
      );
      if (recEl && typeof recEl.getAttribute === 'function') {
        const parsedRec = Number.parseInt(String(recEl.getAttribute('data-slot-index') || ''), 10);
        if (Number.isFinite(parsedRec)) {
          pactReplaceRecommendedSlot = parsedRec;
        }
      }
    }

    // Layout overflow diagnostics are strictly opt-in (includeLayoutCheck=true or readUiLayoutOverflows())
    // so hot polling in runWalkBurst / waitForDomSync / outroDeadline NEVER triggers forced synchronous layouts.
    const uiLayoutOverflows = includeLayoutCheck === true ? readUiLayoutOverflows() : undefined;
    const settlementOpen = isBackdropOpen('.nc-settlement-backdrop');
    const settlementCard = document.querySelector('.nc-settlement-card');
    const settlementOutcome =
      !settlementOpen || !settlementCard
        ? null
        : settlementCard.classList.contains('nc-settlement-card--victory')
          ? 'victory'
          : settlementCard.classList.contains('nc-settlement-card--defeat')
            ? 'gameover'
            : null;

    const slotNodes = Array.from(document.querySelectorAll('.nc-party-slot'));
    const partySlots = slotNodes.map((btn, index) => {
      const empty = btn.classList.contains('nc-party-slot--empty');
      const active = btn.classList.contains('nc-party-slot--active');
      const nameEl = btn.querySelector('.nc-slot-name');
      const hpEl = btn.querySelector('.nc-hp-text');
      const hpText = hpEl ? String(hpEl.textContent || '').trim() : '';
      const hpMatch = /(\\d+)\\s*\\/\\s*(\\d+)/.exec(hpText);
      return {
        index,
        empty,
        active,
        name: nameEl ? String(nameEl.textContent || '').trim() : '',
        hpText,
        hp: hpMatch ? Number.parseInt(hpMatch[1], 10) : null,
        maxHp: hpMatch ? Number.parseInt(hpMatch[2], 10) : null,
      };
    });

    const ready = floor !== null && partySlots.length > 0 && !partySlots[0].empty;
    return {
      ready,
      floorBadgeText,
      floor,
      maxFloors,
      stepCount,
      relicCount,
      relicIds,
      codexPactedCount,
      minimapHidden,
      minimapHearthLegendVisible,
      minimapBrazierLegendVisible,
      floorTelemetryVisible,
      floorTelemetryVaultCount,
      floorTelemetryTrapCount,
      floorTelemetryAltarCount,
      floorTelemetryEliteTrialCount,
      floorTelemetrySecretRoomCount,
      floorThemeChipText,
      floorThemeRuleId,
      floorThemeTidePhase,
      playerX,
      playerY,
      motionBtnText,
      motionBtnTitle,
      motionAttr,
      osReducedMedia,
      bindingBarVisible,
      bindingTargetName,
      bindingChancePct,
      bindingBonusPct,
      conditionPillState,
      battleFleeDisabled,
      battleTurn,
      battleOutroActive,
      battleActionsVisible,
      battleTargetBtnVisible,
      battleActionHintVisible,
      battleVisibleEnabledActionBtnCount,
      pactHintVisible,
      pactHintText,
      whisperBarVisible,
      whisperTick,
      whisperText,
      battleChasePillVisible,
      baseCampOpen,
      shrineOpen,
      sanctuaryOpen,
      vaultOpen,
      vaultOptionCount,
      altarOpen,
      altarOptionCount,
      eliteTrialOpen,
      eliteTrialOptionCount,
      relicSynergyActiveCount,
      pactReplaceOpen,
      pactReplaceRecommendedSlot,
      uiLayoutOverflows,
      settlementOpen,
      settlementOutcome,
      partySlots,
    };
  };

  window.__ncPlaytestProbe = {
    markGameplayReady() {
      if (gameplayReadyTs === null) {
        gameplayReadyTs = performance.now();
      }
      return gameplayReadyTs;
    },

    awaitGameplayRafAnchor(timeoutMs) {
      const limitMs =
        typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
          ? timeoutMs
          : 500;
      if (gameplayReadyTs === null) {
        gameplayReadyTs = performance.now();
      }
      if (prevRafTs !== null && prevRafTs >= gameplayReadyTs) {
        return Promise.resolve(true);
      }
      return new Promise((resolve) => {
        const startedAt = performance.now();
        let settled = false;
        let pollRafId = null;
        let timer = null;
        const finish = (ok) => {
          if (settled) return;
          settled = true;
          if (timer !== null) {
            clearTimeout(timer);
            timer = null;
          }
          if (pollRafId !== null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(pollRafId);
            pollRafId = null;
          }
          resolve(ok);
        };
        timer = setTimeout(
          () => finish(gameplayReadyTs !== null && prevRafTs !== null && prevRafTs >= gameplayReadyTs),
          limitMs,
        );
        const poll = () => {
          pollRafId = null;
          if (settled) return;
          if (gameplayReadyTs !== null && prevRafTs !== null && prevRafTs >= gameplayReadyTs) {
            finish(true);
            return;
          }
          if (performance.now() - startedAt >= limitMs) {
            finish(false);
            return;
          }
          pollRafId = requestAnimationFrame(poll);
        };
        pollRafId = requestAnimationFrame(poll);
      });
    },

    pausePerfRecording() {
      pauseDepth += 1;
      if (pauseDepth === 1) {
        if (cancelActiveResumeWait !== null) {
          const cancel = cancelActiveResumeWait;
          cancelActiveResumeWait = null;
          cancel();
        }
        pauseEpoch += 1;
        activeResumeWaitEpoch = -1;
        activeResumeWaitPromise = null;
        // [R67-4a] + R24 #7: if a prior pause already resumed (pauseDepth was 0 before increment)
        // and the next onRaf has not drained yet, close the prior window using the capped live drain
        // bound min(now, activePerfResumeTs + MAX_POST_RESUME_RAF_DRAIN_MS) (24ms < 25ms) so unpaused
        // 50ms+ gameplay LongTasks are NEVER swallowed while staying consistent with PerformanceObserver.
        const nowTs = performance.now();
        if (activePerfPauseStart !== null) {
          let prevEnd = activePerfPauseStart;
          if (activePerfResumeTs !== null) {
            const drainCap = activePerfResumeTs + MAX_POST_RESUME_RAF_DRAIN_MS;
            const liveDrainEnd = Number.isFinite(nowTs)
              ? Math.min(nowTs, drainCap)
              : activePerfResumeTs;
            prevEnd = Math.max(activePerfPauseStart, activePerfResumeTs, liveDrainEnd);
          }
          perfPauseWindows.push({
            startTs: activePerfPauseStart,
            endTs: prevEnd,
          });
        }
        skipGameplayRafRemaining = 0;
        activePerfResumeTs = null;
        activePerfPauseStart = nowTs;
      }
      return activePerfPauseStart;
    },

    resumePerfRecording() {
      const resumeNow = performance.now();
      if (pauseDepth > 0) {
        pauseDepth -= 1;
        if (pauseDepth === 0) {
          if (prevRafTs !== null) {
            // Skip ONLY the single pause-spanning rAF delta (ts1 - prevRafTs), closing the
            // LongTask window at max(pauseStart, resumeNow, min(ts1, resumeNow + MAX_POST_RESUME_RAF_DRAIN_MS))
            // so rAF #2 (ts2 - ts1) is NEVER blacked out, BeginMainFrame clock skew can NEVER collapse
            // endTs <= startTs, and a delayed post-resume rAF can NEVER retroactively swallow gameplay LongTasks.
            activePerfResumeTs = resumeNow;
            skipGameplayRafRemaining = 1;
          } else {
            if (activePerfPauseStart !== null) {
              perfPauseWindows.push({
                startTs: activePerfPauseStart,
                endTs: Math.max(activePerfPauseStart, resumeNow),
              });
              activePerfPauseStart = null;
            }
            activePerfResumeTs = null;
            skipGameplayRafRemaining = 0;
          }
        }
      }
      return resumeNow;
    },

    getPerfPauseState() {
      return {
        pauseDepth,
        skipGameplayRafRemaining,
        pauseActive: activePerfPauseStart !== null,
        pauseWindowCount: perfPauseWindows.length,
        resumeTimeoutCount,
      };
    },

    waitResumeSettled(maxWaitMs) {
      const limitMs =
        Number.isFinite(Number(maxWaitMs)) && Number(maxWaitMs) > 0 ? Number(maxWaitMs) : 600;
      if (pauseDepth > 0 || (skipGameplayRafRemaining <= 0 && activePerfPauseStart === null)) {
        return Promise.resolve(true);
      }
      const myEpoch = pauseEpoch;
      if (activeResumeWaitPromise !== null && activeResumeWaitEpoch === myEpoch) {
        return activeResumeWaitPromise;
      }
      let settled = false;
      let finishRef = null;
      const waitPromise = new Promise((resolve) => {
        let timerId = null;
        let pollRafId = null;
        const finish = (drainedByRaf) => {
          if (settled) return;
          settled = true;
          if (activeResumeWaitEpoch === myEpoch) {
            activeResumeWaitEpoch = -1;
            activeResumeWaitPromise = null;
          }
          if (cancelActiveResumeWait === cancelThisWait) {
            cancelActiveResumeWait = null;
          }
          if (timerId !== null) {
            clearTimeout(timerId);
            timerId = null;
          }
          if (pollRafId !== null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(pollRafId);
            pollRafId = null;
          }
          if (!drainedByRaf && pauseDepth === 0 && pauseEpoch === myEpoch) {
            resumeTimeoutCount += 1;
            skipGameplayRafRemaining = 0;
            prevRafTs = null;
            if (activePerfPauseStart !== null) {
              const resumeFloor = activePerfResumeTs !== null ? activePerfResumeTs : activePerfPauseStart;
              perfPauseWindows.push({
                startTs: activePerfPauseStart,
                endTs: Math.max(activePerfPauseStart, resumeFloor),
              });
              activePerfPauseStart = null;
              activePerfResumeTs = null;
            }
          }
          resolve(pauseEpoch !== myEpoch ? true : drainedByRaf);
        };
        const cancelThisWait = () => finish(true);
        finishRef = cancelThisWait;
        if (typeof setTimeout === 'function') {
          timerId = setTimeout(() => finish(false), limitMs);
        }
        const deadline = performance.now() + limitMs;
        const poll = () => {
          pollRafId = null;
          if (settled) return;
          if (
            pauseEpoch !== myEpoch ||
            pauseDepth > 0 ||
            (skipGameplayRafRemaining <= 0 && activePerfPauseStart === null)
          ) {
            finish(true);
            return;
          }
          if (performance.now() >= deadline) {
            finish(false);
            return;
          }
          pollRafId = requestAnimationFrame(poll);
        };
        pollRafId = requestAnimationFrame(poll);
      });
      if (!settled) {
        activeResumeWaitEpoch = myEpoch;
        activeResumeWaitPromise = waitPromise;
        cancelActiveResumeWait = finishRef;
      }
      return waitPromise;
    },

    getBlitStatus() {
      return {
        hasBlit: latestBlit !== null,
        worldX: latestBlit !== null ? round2(latestBlit.worldX) : null,
        worldY: latestBlit !== null ? round2(latestBlit.worldY) : null,
        rafSeq,
        lastMoveRafSeq: lastBlitMoveRafSeq,
      };
    },

    beginWalkSession(kind) {
      blitUpdatedSinceLastRaf = false;
      const hasInit = latestBlit !== null;
      activeWalkSession = {
        kind: kind === 'continuous-hold' ? 'continuous-hold' : 'single-step',
        startShiftCount: totalSelfShiftCount,
        startRebuildCount: totalFullRebuildCount,
        hasBaselineBlit: hasInit,
        lastWorldX: hasInit ? latestBlit.worldX : 0,
        lastWorldY: hasInit ? latestBlit.worldY : 0,
        samples: hasInit
          ? [
              {
                hasBlit: true,
                worldX: latestBlit.worldX,
                worldY: latestBlit.worldY,
                rebuilt: false,
                dt: 0,
              },
            ]
          : [],
      };
      return true;
    },

    endWalkSession() {
      if (activeWalkSession === null) {
        return null;
      }
      const sess = activeWalkSession;
      activeWalkSession = null;

      // src/scenes/ExploreScene.ts (player tile glide) uses linear glide (~5.71px/frame at 60Hz) for both keyboard
      // single-step taps and continuous-hold, so >= 24px (half of a 48px tile) catches real snaps in both modes.
      const snapThresholdPx = 24;

      const allDeltas = [];
      for (let i = 1; i < sess.samples.length; i += 1) {
        const cur = sess.samples[i];
        const prev = sess.samples[i - 1];
        if (!cur.hasBlit || cur.rebuilt) {
          allDeltas.push(0);
        } else {
          const dist = Math.hypot(cur.worldX - prev.worldX, cur.worldY - prev.worldY);
          allDeltas.push(dist);
        }
      }

      let firstMoved = -1;
      let lastMoved = -1;
      for (let i = 0; i < allDeltas.length; i += 1) {
        if (allDeltas[i] > 0.05) {
          if (firstMoved === -1) firstMoved = i;
          lastMoved = i;
        }
      }

      const activeSlice =
        firstMoved >= 0 && lastMoved >= firstMoved ? allDeltas.slice(firstMoved, lastMoved + 1) : [];
      let sum = 0;
      let maxPx = 0;
      let zeroMoveFrames = 0;
      let snapFrames = 0;
      const frameDeltasPx = [];
      for (let i = 0; i < activeSlice.length; i += 1) {
        const d = activeSlice[i];
        const r = round2(d);
        frameDeltasPx.push(r);
        sum += d;
        if (d > maxPx) maxPx = d;
        if (d <= 0.05) zeroMoveFrames += 1;
        if (d >= snapThresholdPx) snapFrames += 1;
      }

      return {
        kind: sess.kind,
        snapThresholdPx,
        activeFrames: activeSlice.length,
        totalSessionFrames: allDeltas.length,
        frameDeltasPx,
        totalDistancePx: round2(sum),
        meanPxPerFrame: activeSlice.length > 0 ? round2(sum / activeSlice.length) : 0,
        maxPxPerFrame: round2(maxPx),
        zeroMoveFrames,
        snapFrames,
        selfShiftCount: totalSelfShiftCount - sess.startShiftCount,
        cacheFullRebuilds: totalFullRebuildCount - sess.startRebuildCount,
      };
    },

    beginBattleEntry(expectedTotalMs, exactHudThresholdMs, meta) {
      battleEntryCounter += 1;
      const rawTotal = Number(expectedTotalMs);
      const rawHudThreshold = Number(exactHudThresholdMs);
      const total = Number.isFinite(rawTotal) && rawTotal > 0 ? rawTotal : 1020;
      const hudThreshold =
        Number.isFinite(rawHudThreshold) && rawHudThreshold >= 0 ? rawHudThreshold : 820;
      const rawUnlock =
        meta && meta.expectedInputUnlockMs !== undefined ? Number(meta.expectedInputUnlockMs) : total;
      const expectedInputUnlockMs =
        Number.isFinite(rawUnlock) && rawUnlock > 0 ? Math.min(total, rawUnlock) : total;
      const remainingAfterHudMs = Math.max(0, expectedInputUnlockMs - hudThreshold);
      const readySafetyBufferMs = expectedInputUnlockMs < total ? 36 : 120;
      activeBattleEntry = {
        battleIndex: battleEntryCounter,
        floor: Number(meta && meta.floor) || 1,
        isBoss: Boolean(meta && meta.isBoss),
        speciesId: String((meta && meta.speciesId) || ''),
        expectedTotalMs: total,
        expectedInputUnlockMs,
        exactHudThresholdMs: hudThreshold,
        remainingAfterHudMs,
        effectiveRemainingAfterHudMs: remainingAfterHudMs,
        readySafetyBufferMs,
        postHudPerFrameCap: 50,
        startTs: performance.now(),
        entranceActualStartTs: null,
        entranceFinishedTs: null,
        frameDeltas: [],
        preHudFrames: 0,
        preHudWallSum: 0,
        preHudFrameDeltas: [],
        clampedElapsedBeforeHudMs: 0,
        clampedElapsedSinceHudMs: 0,
        hudVisibleAtMs: null,
        entranceFinishedAtMs: null,
        awaitFinalHudFrame: false,
      };
      ensureBindingBarObserver();
      return battleEntryCounter;
    },

    getBattleEntryStatus() {
      if (activeBattleEntry === null) {
        return {
          active: false,
          hudVisible: false,
          hudVisibleMs: null,
          clampedElapsedSinceHudMs: 0,
          wallElapsedMs: 0,
          expectedTotalMs: 0,
          expectedInputUnlockMs: 0,
          exactHudThresholdMs: 0,
          readyForInput: false,
        };
      }
      const wallElapsedMs = performance.now() - activeBattleEntry.startTs;
      const hudVisible = activeBattleEntry.hudVisibleAtMs !== null;
      const readyForInput =
        hudVisible &&
        !activeBattleEntry.awaitFinalHudFrame &&
        activeBattleEntry.clampedElapsedSinceHudMs >=
          activeBattleEntry.effectiveRemainingAfterHudMs + activeBattleEntry.readySafetyBufferMs;
      return {
        active: true,
        hudVisible,
        hudVisibleMs: activeBattleEntry.hudVisibleAtMs !== null ? round2(activeBattleEntry.hudVisibleAtMs) : null,
        clampedElapsedSinceHudMs: round2(activeBattleEntry.clampedElapsedSinceHudMs),
        wallElapsedMs: round2(wallElapsedMs),
        expectedTotalMs: activeBattleEntry.expectedTotalMs,
        expectedInputUnlockMs: activeBattleEntry.expectedInputUnlockMs,
        exactHudThresholdMs: activeBattleEntry.exactHudThresholdMs,
        readyForInput,
      };
    },

    endBattleEntry() {
      if (activeBattleEntry === null) {
        return null;
      }
      const entry = activeBattleEntry;
      activeBattleEntry = null;
      disconnectBindingBarObserver();
      const endTs = performance.now();
      const deltas = entry.frameDeltas;
      let hasInvalidDelta = false;
      for (let i = 0; i < deltas.length; i += 1) {
        const d = deltas[i];
        if (typeof d !== 'number' || !Number.isFinite(d) || d < 0) {
          hasInvalidDelta = true;
          break;
        }
      }
      let medianMs = Number.NaN;
      let effectiveHz = 0;
      let maxFrameMs = Number.NaN;
      let p95FrameMs = Number.NaN;
      let over20 = Number.NaN;
      let over33 = Number.NaN;
      let over50 = Number.NaN;
      let droppedFramesVsMedian = Number.NaN;
      let maxExcessOverMedianMs = Number.NaN;
      if (!hasInvalidDelta) {
        const sorted = deltas.slice().sort((a, b) => a - b);
        medianMs = sorted.length > 0 ? percentile(sorted, 0.5) : 0;
        effectiveHz =
          Number.isFinite(medianMs) && medianMs > 0.5 ? Math.max(1, Math.round(1000 / medianMs)) : 0;
        const dropThresholdMs = medianMs > 0 ? medianMs * 1.5 : Number.POSITIVE_INFINITY;
        maxFrameMs = 0;
        p95FrameMs = percentile(sorted, 0.95);
        over20 = 0;
        over33 = 0;
        over50 = 0;
        droppedFramesVsMedian = 0;
        maxExcessOverMedianMs = 0;
        for (let i = 0; i < deltas.length; i += 1) {
          const d = deltas[i];
          if (d > maxFrameMs) maxFrameMs = d;
          if (d > 20) over20 += 1;
          if (d > 33.3) over33 += 1;
          if (d > 50) over50 += 1;
          if (medianMs > 0 && d > dropThresholdMs) droppedFramesVsMedian += 1;
          const excess = Math.max(0, d - medianMs);
          if (excess > maxExcessOverMedianMs) maxExcessOverMedianMs = excess;
        }
      }
      const windowStartTs =
        entry.entranceActualStartTs !== null ? entry.entranceActualStartTs : entry.startTs;
      const windowEndTs =
        entry.entranceFinishedTs !== null && !entry.awaitFinalHudFrame
          ? entry.entranceFinishedTs
          : endTs;
      let ltCount = 0;
      let ltMax = 0;
      let hasInvalidLtDur = false;
      for (let i = 0; i < longTasks.length; i += 1) {
        const lt = longTasks[i];
        const rawStart = typeof lt.rawStartTime === 'number' ? lt.rawStartTime : lt.startTime;
        const rawDur = typeof lt.rawDuration === 'number' ? lt.rawDuration : lt.duration;
        const isValidLtDur =
          typeof rawStart === 'number' &&
          Number.isFinite(rawStart) &&
          typeof lt.startTime === 'number' &&
          Number.isFinite(lt.startTime) &&
          typeof rawDur === 'number' &&
          Number.isFinite(rawDur) &&
          rawDur >= 0 &&
          typeof lt.duration === 'number' &&
          Number.isFinite(lt.duration) &&
          lt.duration >= 0;
        if (isValidLtDur && isInPerfPauseWindow(rawStart, rawDur, true)) {
          continue;
        }
        if (!isValidLtDur) {
          const overlapsCorrupt =
            !Number.isFinite(rawStart) ||
            (rawStart < windowEndTs &&
              (!Number.isFinite(rawDur) || rawStart >= windowStartTs || rawStart + rawDur > windowStartTs));
          if (overlapsCorrupt) {
            ltCount += 1;
            hasInvalidLtDur = true;
          }
          continue;
        }
        if (
          (gameplayReadyTs === null || isGameplayLongTask(rawStart, rawDur)) &&
          rawStart + rawDur > windowStartTs &&
          rawStart < windowEndTs
        ) {
          ltCount += 1;
          if (lt.duration > ltMax) ltMax = lt.duration;
        }
      }
      const metric = {
        battleIndex: entry.battleIndex,
        floor: entry.floor,
        isBoss: entry.isBoss,
        speciesId: entry.speciesId,
        expectedTotalMs: entry.expectedTotalMs,
        expectedInputUnlockMs: entry.expectedInputUnlockMs,
        hudVisibleMs: round2PreserveInvalid(
          entry.hudVisibleAtMs !== null
            ? entry.hudVisibleAtMs
            : elapsedUnpausedMs(windowStartTs, endTs),
        ),
        entranceDurationMs: round2PreserveInvalid(
          entry.entranceFinishedAtMs !== null
            ? entry.entranceFinishedAtMs
            : elapsedUnpausedMs(windowStartTs, endTs),
        ),
        frameCount: deltas.length,
        medianMs: hasInvalidDelta ? Number.NaN : round2PreserveInvalid(medianMs),
        effectiveHz,
        maxFrameMs: hasInvalidDelta ? Number.NaN : round2PreserveInvalid(maxFrameMs),
        p95FrameMs: hasInvalidDelta ? Number.NaN : round2PreserveInvalid(p95FrameMs),
        droppedFramesVsMedian,
        maxExcessOverMedianMs: hasInvalidDelta ? Number.NaN : round2PreserveInvalid(maxExcessOverMedianMs),
        framesOver20ms: over20,
        framesOver33ms: over33,
        framesOver50ms: over50,
        longTasksCount: ltCount,
        longTasksMaxMs: hasInvalidLtDur ? Number.NaN : round2PreserveInvalid(ltMax),
      };
      completedBattleEntries.push(metric);
      return metric;
    },

    resetPerfBuffers() {
      perfResetTs = performance.now();
      bootFrameDeltas.length = 0;
      gameplayFrameDeltas.length = 0;
      slowFramesOver50ms.length = 0;
      longTasks.length = 0;
      attributedGameplayLongTasks = 0;
      recentKeys.length = 0;
      completedBattleEntries.length = 0;
      perfPauseWindows.length = 0;
      if (cancelActiveResumeWait !== null) {
        const cancel = cancelActiveResumeWait;
        cancelActiveResumeWait = null;
        cancel();
      }
      pauseDepth = 0;
      pauseEpoch += 1;
      activeResumeWaitEpoch = -1;
      activeResumeWaitPromise = null;
      activePerfPauseStart = null;
      activePerfResumeTs = null;
      skipGameplayRafRemaining = 0;
      resumeTimeoutCount = 0;
      prevRafTs = null;
      gameplayReadyTs = null;
      battleEntryCounter = 0;
      activeBattleEntry = null;
      disconnectBindingBarObserver();
      return true;
    },

    readDom,
    readUiLayoutOverflows,

    getRawFrameDeltas() {
      return {
        gameplayFrameDeltas: gameplayFrameDeltas.slice(),
        bootFrameDeltas: bootFrameDeltas.slice(),
      };
    },

    getTelemetry() {
      return {
        errors: probeErrors.slice(),
        framePacing: summarizeFrames(),
        longTasks: summarizeLongTasks(),
        battleEntries: completedBattleEntries.slice(),
        resumeTimeoutCount,
      };
    },

    getTelemetrySegment() {
      const gameplaySlice = gameplayFrameDeltas.slice();
      const bootSlice = bootFrameDeltas.slice();
      return {
        errors: probeErrors.slice(),
        framePacing: summarizeFrames(),
        longTasks: summarizeLongTasks(),
        battleEntries: completedBattleEntries.slice(),
        resumeTimeoutCount,
        rawFrames: {
          gameplayFrameDeltas: gameplaySlice,
          bootFrameDeltas: bootSlice,
        },
      };
    },
  };
})();`;

export async function installPassiveProbe(page: CdpPage): Promise<void> {
  await page.addScriptOnNewDocument(PASSIVE_PROBE_SCRIPT);
}

export async function markGameplayReady(page: CdpPage): Promise<void> {
  await page.evaluate<number>('window.__ncPlaytestProbe.markGameplayReady()');
}

/**
 * Marks gameplay ready AND waits for at least one probe `onRaf(ts)` tick with
 * `prevRafTs >= gameplayReadyTs` so the immediately following live gameplay action
 * (e.g., Base Camp `[Enter]` Run 2 embark after `resetPerfBuffers`) can NEVER be
 * dropped (`prevRafTs === null`) or misrouted into unbudgeted `bootFrameDeltas`.
 */
export async function markGameplayReadyAndAnchor(
  page: CdpPage,
  timeoutMs = 500,
): Promise<boolean> {
  const safeTimeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : 500;
  return page.evaluate<boolean>(
    `window.__ncPlaytestProbe ? (window.__ncPlaytestProbe.markGameplayReady(), typeof window.__ncPlaytestProbe.awaitGameplayRafAnchor === 'function' ? window.__ncPlaytestProbe.awaitGameplayRafAnchor(${safeTimeoutMs}) : true) : false`,
    true,
  );
}

export async function resetPerfBuffers(page: CdpPage): Promise<void> {
  await page.evaluate<boolean>('window.__ncPlaytestProbe.resetPerfBuffers()');
}

export async function pausePerfRecording(page: CdpPage): Promise<void> {
  await page.evaluate<number>('window.__ncPlaytestProbe.pausePerfRecording()');
}

export async function resumePerfRecordingWithStatus(
  page: CdpPage,
  maxDrainMs = 600,
): Promise<boolean> {
  const safeDrainMs = Number.isFinite(maxDrainMs) && maxDrainMs > 0 ? Math.floor(maxDrainMs) : 600;
  return page.evaluate<boolean>(
    `window.__ncPlaytestProbe ? (window.__ncPlaytestProbe.resumePerfRecording(), typeof window.__ncPlaytestProbe.waitResumeSettled === 'function' ? window.__ncPlaytestProbe.waitResumeSettled(${safeDrainMs}) : true) : true`,
    true,
  );
}

export async function resumePerfRecording(page: CdpPage, maxDrainMs = 600): Promise<void> {
  await resumePerfRecordingWithStatus(page, maxDrainMs);
}

export async function readDomSnapshot(page: CdpPage): Promise<DomSnapshot> {
  return page.evaluate<DomSnapshot>('window.__ncPlaytestProbe.readDom()');
}

/**
 * Explicit opt-in layout overflow diagnostic check. Must NEVER be called inside
 * unpaused hot-polling loops (`runWalkBurst`, `waitForDomSync`, `outroDeadline`)
 * because reading `clientWidth`/`scrollWidth` forces synchronous Blink layout reflow.
 */
export async function readUiLayoutOverflows(
  page: CdpPage,
): Promise<readonly UiLayoutOverflowSample[]> {
  return page.evaluate<readonly UiLayoutOverflowSample[]>(
    'window.__ncPlaytestProbe && typeof window.__ncPlaytestProbe.readUiLayoutOverflows === "function" ? window.__ncPlaytestProbe.readUiLayoutOverflows() : []',
  );
}

/**
 * Samples a lightweight 12x8 grid from the main Phaser `<canvas>` into an offscreen 2D canvas
 * to verify non-blank, non-uniform rendering. Call only at key checkpoints (boot & first battle).
 */
export async function verifyCanvasNonBlank(page: CdpPage): Promise<boolean> {
  return page.evaluate<boolean>(`(() => {
    const canvas =
      document.querySelector('.nc-stage-canvas-host canvas') ||
      Array.from(document.querySelectorAll('canvas')).find((c) => c.width >= 320 && c.height >= 180) ||
      null;
    if (!(canvas instanceof HTMLCanvasElement) || canvas.width <= 0 || canvas.height <= 0) {
      return false;
    }
    try {
      const cols = 12;
      const rows = 8;
      const sampleCanvas = document.createElement('canvas');
      sampleCanvas.width = cols;
      sampleCanvas.height = rows;
      const sctx = sampleCanvas.getContext('2d', { willReadFrequently: true });
      if (!sctx) {
        return false;
      }
      sctx.drawImage(canvas, 0, 0, canvas.width, canvas.height, 0, 0, cols, rows);
      const data = sctx.getImageData(0, 0, cols, rows).data;
      if (!data || data.length < 4) {
        return false;
      }
      const r0 = data[0];
      const g0 = data[1];
      const b0 = data[2];
      const a0 = data[3];
      let hasNonZeroAlpha = a0 > 0;
      let hasNonUniformPixels = false;
      for (let i = 4; i < data.length; i += 4) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        const a = data[i + 3];
        if (a > 0) hasNonZeroAlpha = true;
        if (
          Math.abs(r - r0) > 4 ||
          Math.abs(g - g0) > 4 ||
          Math.abs(b - b0) > 4 ||
          Math.abs(a - a0) > 4
        ) {
          hasNonUniformPixels = true;
          break;
        }
      }
      return hasNonZeroAlpha && hasNonUniformPixels;
    } catch {
      return false;
    }
  })()`);
}

export async function getBlitStatus(page: CdpPage): Promise<BlitStatus> {
  return page.evaluate<BlitStatus>('window.__ncPlaytestProbe.getBlitStatus()');
}

/**
 * Polls the passive probe until the static tile-cache blit world position has been
 * stationary for at least `minConsecutiveFrames` consecutive rAF frames after waiting began.
 */
export async function waitForBlitStationary(
  page: CdpPage,
  minConsecutiveFrames = 3,
  timeoutMs = 1500,
): Promise<boolean> {
  const initial = await getBlitStatus(page);
  const startRafSeq = initial.rafSeq;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const status = await getBlitStatus(page);
    const baselineSeq = Math.max(startRafSeq, status.lastMoveRafSeq);
    if (status.hasBlit && status.rafSeq - baselineSeq >= minConsecutiveFrames) {
      return true;
    }
    await sleep(20);
  }
  return false;
}

export async function beginWalkSession(
  page: CdpPage,
  kind: 'single-step' | 'continuous-hold',
): Promise<void> {
  await page.evaluate<boolean>(`window.__ncPlaytestProbe.beginWalkSession(${JSON.stringify(kind)})`);
}

export async function endWalkSession(page: CdpPage): Promise<WalkSampleMetrics | null> {
  return page.evaluate<WalkSampleMetrics | null>('window.__ncPlaytestProbe.endWalkSession()');
}

export async function beginBattleEntry(
  page: CdpPage,
  expectedTotalMs: number,
  exactHudThresholdMs: number,
  meta: {
    readonly floor: number;
    readonly isBoss: boolean;
    readonly speciesId: string;
    readonly expectedInputUnlockMs?: number;
  },
): Promise<number> {
  return page.evaluate<number>(
    `window.__ncPlaytestProbe.beginBattleEntry(${JSON.stringify(expectedTotalMs)}, ${JSON.stringify(exactHudThresholdMs)}, ${JSON.stringify(meta)})`,
  );
}

export async function getBattleEntryStatus(page: CdpPage): Promise<BattleEntryStatus> {
  return page.evaluate<BattleEntryStatus>('window.__ncPlaytestProbe.getBattleEntryStatus()');
}

export async function endBattleEntry(page: CdpPage): Promise<BattleEntryMetric | null> {
  return page.evaluate<BattleEntryMetric | null>('window.__ncPlaytestProbe.endBattleEntry()');
}

function normalizeErrorHead(message: string): string {
  const firstLine = message.split(/\r?\n/, 1)[0] ?? '';
  return firstLine.replace(/^Uncaught\s*(?:\(in promise\)\s*)?/i, '').trim();
}

function errorHeadsMatch(cdpHead: string, probeHead: string): boolean {
  if (cdpHead.length === 0 || probeHead.length === 0) {
    return false;
  }
  if (cdpHead === probeHead) {
    return true;
  }
  // Handle Error-type prefix differences (e.g. "TypeError: bad" vs "bad") without allowing
  // bare generic heads like "Error" to falsely match unrelated "TypeError: something else".
  if (cdpHead.endsWith(`: ${probeHead}`) || probeHead.endsWith(`: ${cdpHead}`)) {
    return true;
  }
  return false;
}

export function deduplicateBrowserErrors(
  cdpErrors: readonly BrowserErrorEvent[],
  probeErrors: readonly BrowserErrorEvent[],
): readonly BrowserErrorEvent[] {
  const MAX_BROWSER_ERRORS_DEDUP = 4096;
  const copySafeBrowserErrors = (raw: unknown): BrowserErrorEvent[] => {
    try {
      if (!Array.isArray(raw)) {
        return [];
      }
      const len: unknown = raw.length;
      if (typeof len !== 'number' || !Number.isInteger(len) || len < 0 || len > MAX_BROWSER_ERRORS_DEDUP) {
        return [];
      }
      const out: BrowserErrorEvent[] = [];
      for (let i = 0; i < len; i += 1) {
        if (!Object.prototype.hasOwnProperty.call(raw, i)) {
          continue;
        }
        const item: unknown = raw[i];
        if (typeof item !== 'object' || item === null || Array.isArray(item)) {
          continue;
        }
        const rec = item as Record<string, unknown>;
        const source = rec.source;
        const message = rec.message;
        const detail = rec.detail;
        const timestampMs = rec.timestampMs;
        if (
          (source !== 'runtime-exception' &&
            source !== 'console-error' &&
            source !== 'log-error' &&
            source !== 'window-error' &&
            source !== 'unhandledrejection' &&
            source !== 'probe-error') ||
          typeof message !== 'string' ||
          (detail !== undefined && typeof detail !== 'string') ||
          typeof timestampMs !== 'number' ||
          !Number.isFinite(timestampMs)
        ) {
          continue;
        }
        out.push({
          source,
          message,
          ...(detail !== undefined ? { detail } : {}),
          timestampMs,
        });
      }
      return out;
    } catch {
      return [];
    }
  };
  const safeCdpErrors = copySafeBrowserErrors(cdpErrors);
  const safeProbeErrors = copySafeBrowserErrors(probeErrors);
  const merged: BrowserErrorEvent[] = safeCdpErrors.slice();
  const runtimeExceptionRecords = safeCdpErrors
    .filter((e) => e.source === 'runtime-exception')
    .map((e, index) => ({
      index,
      timestampMs: e.timestampMs,
      head: normalizeErrorHead(e.message),
      isPromiseFallback: /^Uncaught\s*\(in promise\)\s*$/i.test(e.message.trim()),
    }));
  const matchedCdpIndices = new Set<number>();

  for (const probeErr of safeProbeErrors) {
    if (probeErr.source === 'window-error' || probeErr.source === 'unhandledrejection') {
      const probeHead = normalizeErrorHead(probeErr.message);
      const matched = runtimeExceptionRecords.find((rec) => {
        if (matchedCdpIndices.has(rec.index)) {
          return false;
        }
        if (Math.abs(rec.timestampMs - probeErr.timestampMs) > 500) {
          return false;
        }
        if (errorHeadsMatch(rec.head, probeHead)) {
          return true;
        }
        return probeErr.source === 'unhandledrejection' && rec.isPromiseFallback;
      });
      if (matched !== undefined) {
        matchedCdpIndices.add(matched.index);
        continue;
      }
    }
    merged.push(probeErr);
  }
  return merged;
}

export async function readBaseCampSnapshot(page: CdpPage): Promise<BaseCampSnapshot> {
  return page.evaluate<BaseCampSnapshot>(`(() => {
    const backdrop = document.querySelector('.nc-basecamp-backdrop');
    const open = Boolean(backdrop && !backdrop.hidden);
    const textOf = (sel) => {
      const el = document.querySelector(sel);
      return el ? String(el.textContent || '').trim() : '';
    };

    const sealedHarvestCount = document.querySelectorAll('.nc-basecamp-harvest-card--sealed').length;
    const revealedHarvestCount = document.querySelectorAll('.nc-basecamp-harvest-card--revealed').length;

    const unlockPills = Array.from(document.querySelectorAll('.nc-basecamp-unlock-pill')).map((el) => {
      const titleEl = el.querySelector('.nc-basecamp-unlock-title');
      return {
        id: String((el.dataset && el.dataset.unlockId) || ''),
        title: titleEl ? String(titleEl.textContent || '').trim() : String(el.textContent || '').trim(),
        ding: el.classList.contains('nc-basecamp-unlock-pill--ding'),
      };
    });

    const squadSlots = Array.from(document.querySelectorAll('.nc-basecamp-slot--filled'))
      .map((el) => {
        const slotNumber = Number.parseInt(String((el.dataset && el.dataset.slotNumber) || '0'), 10) || 0;
        const speciesId = String((el.dataset && el.dataset.speciesId) || '');
        const promoteBtn = el.querySelector('button.nc-basecamp-promote-btn[data-action="promote"][data-species-id]');
        const removeBtn = el.querySelector('button.nc-basecamp-remove-btn[data-action="remove"][data-species-id]');
        return {
          slotNumber,
          speciesId,
          canPromote: Boolean(promoteBtn && !promoteBtn.disabled),
          canRemove: Boolean(removeBtn && !removeBtn.disabled),
        };
      })
      .filter((s) => s.speciesId.length > 0)
      .sort((a, b) => a.slotNumber - b.slotNumber);

    const squadSpeciesIds = squadSlots.map((s) => s.speciesId);

    const readChip = (btn, attrKey) => ({
      id: String((btn.dataset && btn.dataset[attrKey]) || ''),
      label: String(btn.textContent || '').trim(),
      locked: btn.classList.contains('nc-basecamp-loadout-chip--locked'),
      selected: btn.classList.contains('nc-basecamp-loadout-chip--selected'),
      ariaPressed: btn.getAttribute('aria-pressed'),
      ariaDisabled: btn.getAttribute('aria-disabled'),
      disabled: Boolean(btn.disabled),
    });

    const difficultyChips = Array.from(
      document.querySelectorAll('button.nc-basecamp-loadout-chip[data-difficulty-id]'),
    ).map((btn) => readChip(btn, 'difficultyId'));
    const selectedDiffChip = difficultyChips.find((c) => c.selected);
    const selectedDifficultyId = selectedDiffChip && selectedDiffChip.id.length > 0 ? selectedDiffChip.id : null;

    const relicChips = Array.from(
      document.querySelectorAll('button.nc-basecamp-loadout-chip[data-relic-id]'),
    ).map((btn) => readChip(btn, 'relicId'));
    const selectedRelicChip = relicChips.find((c) => c.selected && c.id.length > 0);
    const selectedRelicId = selectedRelicChip ? selectedRelicChip.id : null;

    const rosterUnlockedCards = Array.from(
      document.querySelectorAll('button.nc-starter-card--unlocked[data-species-id]'),
    )
      .map((btn) => {
        const hintEl = btn.querySelector('.nc-starter-action-hint');
        return {
          speciesId: String((btn.dataset && btn.dataset.speciesId) || ''),
          disabled: Boolean(btn.disabled),
          justUnlocked: btn.classList.contains('nc-starter-card--just-unlocked'),
          quickSwap:
            btn.getAttribute('data-quick-swap') === 'true' ||
            btn.classList.contains('nc-starter-card--quick-swap'),
          actionHintText: hintEl ? String(hintEl.textContent || '').trim() : '',
        };
      })
      .filter((c) => c.speciesId.length > 0);
    const unlockedNonSelectedStarterIds = rosterUnlockedCards.map((c) => c.speciesId);

    const lockedNodes = Array.from(document.querySelectorAll('.nc-starter-card--locked'));
    const lockedStarterIds = lockedNodes
      .map((el) => String((el.dataset && el.dataset.speciesId) || ''))
      .filter((id) => id.length > 0);

    const startBtn = document.querySelector('.nc-basecamp-start-btn');
    const startBtnText = startBtn ? String(startBtn.textContent || '').trim() : '';
    const startBtnDisabled = Boolean(!startBtn || startBtn.disabled);
    const hasEmojiLock = Boolean(
      backdrop && String(backdrop.textContent || '').includes(String.fromCodePoint(0x1f512)),
    );

    return {
      open,
      careerPillText: textOf('.nc-basecamp-career-pill'),
      resonanceText: textOf('.nc-basecamp-resonance-text'),
      harvestSummaryText: textOf('.nc-basecamp-harvest-summary'),
      sealedHarvestCount,
      revealedHarvestCount,
      unlockPills,
      squadSlots,
      squadSpeciesIds,
      difficultyChips,
      selectedDifficultyId,
      relicChips,
      selectedRelicId,
      loadoutDetailText: textOf('.nc-basecamp-loadout-detail'),
      unlockedNonSelectedStarterIds,
      rosterUnlockedCards,
      lockedStarterIds,
      lockedStarterCount: lockedNodes.length,
      startBtnText,
      startBtnDisabled,
      hasEmojiLock,
    };
  })()`);
}

export async function readSettlementSnapshot(page: CdpPage): Promise<SettlementSnapshot> {
  return page.evaluate<SettlementSnapshot>(`(() => {
    const backdrop = document.querySelector('.nc-settlement-backdrop');
    const open = Boolean(backdrop && !backdrop.hidden);
    const card = document.querySelector('.nc-settlement-card');
    const outcome =
      !open || !card
        ? null
        : card.classList.contains('nc-settlement-card--victory')
          ? 'victory'
          : card.classList.contains('nc-settlement-card--defeat')
            ? 'gameover'
            : null;
    const titleEl = document.querySelector('.nc-settlement-title');
    const title = titleEl ? String(titleEl.textContent || '').trim() : '';
    const unrevealedCardCount = document.querySelectorAll('.nc-settlement-backdrop [data-revealed="false"]').length;
    const revealedCardCount = document.querySelectorAll('.nc-settlement-backdrop [data-revealed="true"]').length;
    const bannerEl = document.querySelector('.nc-settlement-unlock-banner');
    const unlockBannerVisible = Boolean(bannerEl && !bannerEl.hidden);
    const unlockBannerDing = Boolean(bannerEl && bannerEl.getAttribute('data-ding') === 'true');
    const unlockBannerText = bannerEl ? String(bannerEl.textContent || '').trim() : '';
    const baseCampBtn = document.querySelector('.nc-settlement-basecamp-btn');
    const baseCampBtnVisible = Boolean(baseCampBtn && !baseCampBtn.hidden && !baseCampBtn.disabled);
    return {
      open,
      outcome,
      title,
      unrevealedCardCount,
      revealedCardCount,
      unlockBannerVisible,
      unlockBannerDing,
      unlockBannerText,
      baseCampBtnVisible,
    };
  })()`);
}

function round2(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : 0;
}

function round2PreserveInvalid(v: number): number {
  return Number.isFinite(v) ? round2(v) : Number.NaN;
}

function percentileSorted(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) {
    return 0;
  }
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * q) - 1));
  return sorted[idx] ?? 0;
}

const MAX_TELEMETRY_SEGMENTS = 64;
const MAX_RAW_FRAME_DELTAS_PER_SEGMENT = 250_000;
const MAX_RAW_FRAME_DELTAS_TOTAL = 500_000;
const MAX_BOOT_FRAME_DELTAS_PER_SEGMENT = 50_000;
const MAX_BOOT_FRAME_DELTAS_TOTAL = 100_000;
const MAX_SEGMENT_BATTLE_ENTRIES = 1024;
const MAX_ATTRIBUTED_PERF_EVENTS_INPUT = 1024;
const MAX_SEGMENT_BROWSER_ERRORS = 4096;

function makePoisonedFramePacingSummary(
  totalFrames = Number.NaN,
  bootFrames = Number.NaN,
  bootMaxFrameMs = Number.NaN,
): FramePacingSummary {
  return {
    totalFrames,
    medianMs: Number.NaN,
    effectiveHz: 0,
    maxFrameMs: Number.NaN,
    p95Ms: Number.NaN,
    p99Ms: Number.NaN,
    over20ms: Number.NaN,
    over33ms: Number.NaN,
    over50ms: Number.NaN,
    droppedFramesVsMedian: Number.NaN,
    maxExcessOverMedianMs: Number.NaN,
    bootFrames,
    bootMaxFrameMs,
  };
}

function makePoisonedLongTaskSummary(): LongTaskSummary {
  return {
    supported: false,
    bootCount: Number.NaN,
    bootMaxMs: Number.NaN,
    gameplayCount: Number.NaN,
    gameplayMaxMs: Number.NaN,
    gameplayTotalMs: Number.NaN,
    totalCount: Number.NaN,
    maxDurationMs: Number.NaN,
  };
}

function makePoisonedTelemetrySnapshot(): ProbeTelemetrySnapshot {
  return {
    errors: [],
    warnings: [],
    framePacing: makePoisonedFramePacingSummary(),
    longTasks: makePoisonedLongTaskSummary(),
    battleEntries: [],
    resumeTimeoutCount: Number.NaN,
  };
}

function summarizeRawFrames(
  gameplayFrameDeltas: readonly number[],
  bootFrameDeltas: readonly number[],
): FramePacingSummary {
  let hasInvalidGameplayDelta = false;
  let hasInvalidBootDelta = false;
  let bootMaxFrameMs = 0;
  let rawGameplayLen = 0;
  let rawBootLen = 0;
  const copiedGameplay: number[] = [];

  try {
    if (!Array.isArray(gameplayFrameDeltas)) {
      hasInvalidGameplayDelta = true;
    } else {
      const len: unknown = gameplayFrameDeltas.length;
      if (typeof len !== 'number' || !Number.isInteger(len) || len < 0) {
        hasInvalidGameplayDelta = true;
      } else {
        rawGameplayLen = len;
        if (rawGameplayLen > MAX_RAW_FRAME_DELTAS_TOTAL) {
          hasInvalidGameplayDelta = true;
        } else {
          for (let i = 0; i < rawGameplayLen; i += 1) {
            if (!Object.prototype.hasOwnProperty.call(gameplayFrameDeltas, i)) {
              hasInvalidGameplayDelta = true;
              break;
            }
            const d = gameplayFrameDeltas[i];
            if (typeof d !== 'number' || !Number.isFinite(d) || d < 0) {
              hasInvalidGameplayDelta = true;
              break;
            }
            copiedGameplay.push(d);
          }
        }
      }
    }
  } catch {
    hasInvalidGameplayDelta = true;
  }

  try {
    if (!Array.isArray(bootFrameDeltas)) {
      hasInvalidBootDelta = true;
    } else {
      const len: unknown = bootFrameDeltas.length;
      if (typeof len !== 'number' || !Number.isInteger(len) || len < 0) {
        hasInvalidBootDelta = true;
      } else {
        rawBootLen = len;
        if (rawBootLen > MAX_BOOT_FRAME_DELTAS_TOTAL) {
          hasInvalidBootDelta = true;
        } else {
          for (let i = 0; i < rawBootLen; i += 1) {
            if (!Object.prototype.hasOwnProperty.call(bootFrameDeltas, i)) {
              hasInvalidBootDelta = true;
              break;
            }
            const d = bootFrameDeltas[i];
            if (typeof d !== 'number' || !Number.isFinite(d) || d < 0) {
              hasInvalidBootDelta = true;
              break;
            }
            if (d > bootMaxFrameMs) bootMaxFrameMs = d;
          }
        }
      }
    }
  } catch {
    hasInvalidBootDelta = true;
  }

  const finalBootMaxFrameMs = hasInvalidBootDelta
    ? Number.NaN
    : round2PreserveInvalid(bootMaxFrameMs);
  if (hasInvalidGameplayDelta) {
    return makePoisonedFramePacingSummary(rawGameplayLen, rawBootLen, finalBootMaxFrameMs);
  }
  const sorted = copiedGameplay.slice().sort((a, b) => a - b);
  const medianMs = percentileSorted(sorted, 0.5);
  const effectiveHz =
    Number.isFinite(medianMs) && medianMs > 0.5 ? Math.max(1, Math.round(1000 / medianMs)) : 0;
  const dropThresholdMs = medianMs > 0 ? medianMs * 1.5 : Number.POSITIVE_INFINITY;
  let maxFrameMs = 0;
  let over20ms = 0;
  let over33ms = 0;
  let over50ms = 0;
  let droppedFramesVsMedian = 0;
  let maxExcessOverMedianMs = 0;
  for (let i = 0; i < copiedGameplay.length; i += 1) {
    const d = copiedGameplay[i]!;
    if (d > maxFrameMs) maxFrameMs = d;
    if (d > 20) over20ms += 1;
    if (d > 33.3) over33ms += 1;
    if (d > 50) over50ms += 1;
    if (medianMs > 0 && d > dropThresholdMs) droppedFramesVsMedian += 1;
    const excess = Math.max(0, d - medianMs);
    if (excess > maxExcessOverMedianMs) maxExcessOverMedianMs = excess;
  }
  return {
    totalFrames: copiedGameplay.length,
    medianMs: round2PreserveInvalid(medianMs),
    effectiveHz,
    maxFrameMs: round2PreserveInvalid(maxFrameMs),
    p95Ms: round2PreserveInvalid(percentileSorted(sorted, 0.95)),
    p99Ms: round2PreserveInvalid(percentileSorted(sorted, 0.99)),
    over20ms,
    over33ms,
    over50ms,
    droppedFramesVsMedian,
    maxExcessOverMedianMs: round2PreserveInvalid(maxExcessOverMedianMs),
    bootFrames: rawBootLen,
    bootMaxFrameMs: finalBootMaxFrameMs,
  };
}

export async function collectProbeTelemetry(
  page: CdpPage,
  options?: {
    readonly cdpErrorStartIndex?: number;
    readonly cdpWarningStartIndex?: number;
    readonly probeErrorStartIndex?: number;
  },
): Promise<ProbeTelemetrySnapshot> {
  const probe = await page.evaluate<Omit<ProbeTelemetrySnapshot, 'warnings'>>(
    'window.__ncPlaytestProbe.getTelemetry()',
  );
  const cdpErrors = page.getCdpErrors().slice(options?.cdpErrorStartIndex ?? 0);
  const probeErrors = probe.errors.slice(options?.probeErrorStartIndex ?? 0);
  const mergedErrors = deduplicateBrowserErrors(cdpErrors, probeErrors);
  const warnings: BrowserErrorEvent[] = page
    .getCdpWarnings()
    .slice(options?.cdpWarningStartIndex ?? 0);
  return {
    ...probe,
    errors: mergedErrors,
    warnings,
  };
}

export async function collectProbeTelemetrySegment(
  page: CdpPage,
  options?: {
    readonly cdpErrorStartIndex?: number;
    readonly cdpWarningStartIndex?: number;
    readonly probeErrorStartIndex?: number;
  },
): Promise<ProbeTelemetrySegment> {
  const probe = await page.evaluate<
    Omit<ProbeTelemetrySnapshot, 'warnings'> & { readonly rawFrames: RawFrameDeltas }
  >('window.__ncPlaytestProbe.getTelemetrySegment()');
  const cdpErrors = page.getCdpErrors().slice(options?.cdpErrorStartIndex ?? 0);
  const probeErrors = probe.errors.slice(options?.probeErrorStartIndex ?? 0);
  const mergedErrors = deduplicateBrowserErrors(cdpErrors, probeErrors);
  const warnings: BrowserErrorEvent[] = page
    .getCdpWarnings()
    .slice(options?.cdpWarningStartIndex ?? 0);
  const rawResumeTimeoutCount: unknown = probe.resumeTimeoutCount;
  const preservedResumeTimeoutCount =
    rawResumeTimeoutCount === undefined
      ? 0
      : typeof rawResumeTimeoutCount === 'number'
        ? rawResumeTimeoutCount
        : Number.NaN;
  return {
    errors: mergedErrors,
    warnings,
    framePacing: probe.framePacing,
    longTasks: probe.longTasks,
    battleEntries: probe.battleEntries,
    resumeTimeoutCount: preservedResumeTimeoutCount,
    rawFrames: probe.rawFrames,
  };
}

interface RankedAttributedEvent<T> {
  readonly event: T;
  readonly severityMs: number;
  readonly segmentIndex: number;
  readonly startTimeMs: number;
  readonly order: number;
}

function mergeCappedAttributedEvents<
  T extends { readonly startTimeMs: number; readonly segmentIndex?: number },
>(
  perSegmentEvents: readonly (readonly T[])[],
  getSeverityMs: (event: T) => number,
  cap: number,
): T[] {
  if (!Number.isFinite(cap) || cap <= 0) {
    return [];
  }
  const compareChrono = (
    a: RankedAttributedEvent<T>,
    b: RankedAttributedEvent<T>,
  ): number => {
    if (a.segmentIndex !== b.segmentIndex) {
      return a.segmentIndex - b.segmentIndex;
    }
    if (a.startTimeMs !== b.startTimeMs) {
      return a.startTimeMs - b.startTimeMs;
    }
    return a.order - b.order;
  };
  const compareBySeverityDesc = (
    a: RankedAttributedEvent<T>,
    b: RankedAttributedEvent<T>,
  ): number => {
    if (b.severityMs !== a.severityMs) {
      return b.severityMs - a.severityMs;
    }
    if (a.segmentIndex !== b.segmentIndex) {
      return a.segmentIndex - b.segmentIndex;
    }
    if (a.startTimeMs !== b.startTimeMs) {
      return a.startTimeMs - b.startTimeMs;
    }
    return a.order - b.order;
  };

  const rankedBySegment: RankedAttributedEvent<T>[][] = [];
  let totalCount = 0;
  let globalOrder = 0;
  try {
    if (!Array.isArray(perSegmentEvents)) {
      return [];
    }
    const segCount: unknown = perSegmentEvents.length;
    if (
      typeof segCount !== 'number' ||
      !Number.isInteger(segCount) ||
      segCount < 0 ||
      segCount > MAX_TELEMETRY_SEGMENTS
    ) {
      return [];
    }
    for (let segPos = 0; segPos < segCount; segPos += 1) {
      if (!Object.prototype.hasOwnProperty.call(perSegmentEvents, segPos)) {
        continue;
      }
      const segEvents = perSegmentEvents[segPos];
      if (!Array.isArray(segEvents)) {
        continue;
      }
      const evLen: unknown = segEvents.length;
      if (
        typeof evLen !== 'number' ||
        !Number.isInteger(evLen) ||
        evLen <= 0 ||
        evLen > MAX_ATTRIBUTED_PERF_EVENTS_INPUT
      ) {
        continue;
      }
      const rankedSeg: RankedAttributedEvent<T>[] = [];
      for (let i = 0; i < evLen; i += 1) {
        if (!Object.prototype.hasOwnProperty.call(segEvents, i)) {
          continue;
        }
        const event = segEvents[i];
        if (typeof event !== 'object' || event === null || Array.isArray(event)) {
          continue;
        }
        const rawSeverity = getSeverityMs(event);
        const rawStart = event.startTimeMs;
        const rawSeg = event.segmentIndex;
        rankedSeg.push({
          event,
          severityMs: Number.isFinite(rawSeverity) ? rawSeverity : 0,
          segmentIndex:
            rawSeg !== undefined && Number.isFinite(rawSeg) ? rawSeg : segPos + 1,
          startTimeMs: Number.isFinite(rawStart) ? rawStart : 0,
          order: globalOrder,
        });
        globalOrder += 1;
      }
      if (rankedSeg.length > 0) {
        rankedBySegment.push(rankedSeg);
        totalCount += rankedSeg.length;
      }
    }
  } catch {
    return [];
  }

  if (totalCount === 0) {
    return [];
  }
  if (totalCount <= cap) {
    const all: RankedAttributedEvent<T>[] = [];
    for (let s = 0; s < rankedBySegment.length; s += 1) {
      const seg = rankedBySegment[s]!;
      for (let i = 0; i < seg.length; i += 1) {
        all.push(seg[i]!);
      }
    }
    all.sort(compareChrono);
    return all.map((entry) => entry.event);
  }

  const segmentPeaks: RankedAttributedEvent<T>[] = [];
  const remaining: RankedAttributedEvent<T>[] = [];
  for (const seg of rankedBySegment) {
    let bestIdx = 0;
    for (let i = 1; i < seg.length; i += 1) {
      if (compareBySeverityDesc(seg[i]!, seg[bestIdx]!) < 0) {
        bestIdx = i;
      }
    }
    segmentPeaks.push(seg[bestIdx]!);
    for (let i = 0; i < seg.length; i += 1) {
      if (i !== bestIdx) {
        remaining.push(seg[i]!);
      }
    }
  }

  let selected: RankedAttributedEvent<T>[];
  if (segmentPeaks.length >= cap) {
    segmentPeaks.sort(compareBySeverityDesc);
    selected = segmentPeaks.slice(0, cap);
  } else {
    remaining.sort(compareBySeverityDesc);
    selected = [...segmentPeaks, ...remaining.slice(0, cap - segmentPeaks.length)];
  }
  selected.sort(compareChrono);
  return selected.map((entry) => entry.event);
}

export function aggregateProbeTelemetry(
  segments: readonly ProbeTelemetrySegment[],
): ProbeTelemetrySnapshot {
  const safeSegments: ProbeTelemetrySegment[] = [];
  try {
    if (!Array.isArray(segments)) {
      return makePoisonedTelemetrySnapshot();
    }
    const segLen: unknown = segments.length;
    if (
      typeof segLen !== 'number' ||
      !Number.isInteger(segLen) ||
      segLen < 0 ||
      segLen > MAX_TELEMETRY_SEGMENTS
    ) {
      return makePoisonedTelemetrySnapshot();
    }
    if (segLen === 0) {
      return {
        errors: [],
        warnings: [],
        framePacing: summarizeRawFrames([], []),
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
        battleEntries: [],
        resumeTimeoutCount: 0,
      };
    }
    for (let i = 0; i < segLen; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(segments, i)) {
        return makePoisonedTelemetrySnapshot();
      }
      const seg: unknown = segments[i];
      if (typeof seg !== 'object' || seg === null || Array.isArray(seg)) {
        return makePoisonedTelemetrySnapshot();
      }
      safeSegments.push(seg as ProbeTelemetrySegment);
    }
  } catch {
    return makePoisonedTelemetrySnapshot();
  }

  const isNonNegIntMetric = (v: unknown): v is number =>
    typeof v === 'number' && Number.isInteger(v) && v >= 0;
  const isNonNegFiniteMetric = (v: unknown): v is number =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0;
  const readNumberOrNaN = (v: unknown): number =>
    typeof v === 'number' ? v : Number.NaN;
  const safeMetricLabel = (v: unknown): string =>
    typeof v === 'number' && Number.isFinite(v) ? String(v) : '<invalid>';

  const isPlainNonArrayObject = (v: unknown): v is Record<string, unknown> => {
    try {
      return typeof v === 'object' && v !== null && !Array.isArray(v);
    } catch {
      return false;
    }
  };

  const VALID_PERF_SCREENS = new Set<PerfSpikeAttribution['screen']>([
    'battle',
    'codex',
    'chronicle',
    'basecamp',
    'settlement',
    'shrine',
    'sanctuary',
    'vault',
    'altar',
    'elite_trial',
    'pact_replace',
    'explore',
    'unknown',
  ]);
  const isValidPerfScreen = (v: unknown): v is PerfSpikeAttribution['screen'] =>
    typeof v === 'string' && VALID_PERF_SCREENS.has(v as PerfSpikeAttribution['screen']);

  const readBoundedArrayLen = (raw: unknown, maxLen: number): number | null => {
    if (!Array.isArray(raw)) {
      return null;
    }
    const len: unknown = raw.length;
    if (typeof len !== 'number' || !Number.isInteger(len) || len < 0 || len > maxLen) {
      return null;
    }
    return len;
  };

  const sanitizeBrowserEvents = (
    raw: unknown,
  ): { readonly valid: boolean; readonly events: readonly BrowserErrorEvent[] } => {
    try {
      const len = readBoundedArrayLen(raw, MAX_SEGMENT_BROWSER_ERRORS);
      if (len === null) {
        return { valid: false, events: [] };
      }
      const arr = raw as readonly unknown[];
      const events: BrowserErrorEvent[] = [];
      for (let i = 0; i < len; i += 1) {
        if (!Object.prototype.hasOwnProperty.call(arr, i)) {
          return { valid: false, events: [] };
        }
        const item: unknown = arr[i];
        if (!isPlainNonArrayObject(item)) {
          return { valid: false, events: [] };
        }
        const keys = Object.keys(item);
        if (keys.length > 32) {
          return { valid: false, events: [] };
        }
        const source = item.source;
        const message = item.message;
        const detail = item.detail;
        const timestampMs = item.timestampMs;
        if (
          (source !== 'runtime-exception' &&
            source !== 'console-error' &&
            source !== 'log-error' &&
            source !== 'window-error' &&
            source !== 'unhandledrejection' &&
            source !== 'probe-error') ||
          typeof message !== 'string' ||
          (detail !== undefined && typeof detail !== 'string') ||
          typeof timestampMs !== 'number' ||
          !Number.isFinite(timestampMs)
        ) {
          return { valid: false, events: [] };
        }
        events.push({
          source,
          message,
          ...(detail !== undefined ? { detail } : {}),
          timestampMs,
        });
      }
      return { valid: true, events };
    } catch {
      return { valid: false, events: [] };
    }
  };

  const snapshotSlowFrameEvents = (
    raw: unknown,
    segmentIndex?: number,
  ): { readonly valid: boolean; readonly events: readonly AttributedSlowFrameEvent[] } => {
    try {
      const len = readBoundedArrayLen(raw, MAX_ATTRIBUTED_PERF_EVENTS_INPUT);
      if (len === null) {
        return { valid: false, events: [] };
      }
      const arr = raw as readonly unknown[];
      const events: AttributedSlowFrameEvent[] = [];
      for (let i = 0; i < len; i += 1) {
        if (!Object.prototype.hasOwnProperty.call(arr, i)) {
          return { valid: false, events: [] };
        }
        const ev: unknown = arr[i];
        if (!isPlainNonArrayObject(ev)) {
          return { valid: false, events: [] };
        }
        const keys = Object.keys(ev);
        if (keys.length > 64) {
          return { valid: false, events: [] };
        }
        const deltaMs = ev.deltaMs;
        const startTimeMs = ev.startTimeMs;
        const evSegIdx = ev.segmentIndex;
        const floor = ev.floor;
        const step = ev.step;
        const screen = ev.screen;
        const battleTurn = ev.battleTurn;
        const lastKey = ev.lastKey;
        const msSinceLastKey = ev.msSinceLastKey;
        const whisper = ev.whisper;
        if (
          typeof deltaMs !== 'number' ||
          !Number.isFinite(deltaMs) ||
          deltaMs < 0 ||
          typeof startTimeMs !== 'number' ||
          !Number.isFinite(startTimeMs) ||
          startTimeMs < 0 ||
          (evSegIdx !== undefined && !isNonNegIntMetric(evSegIdx)) ||
          (floor !== null && (typeof floor !== 'number' || !Number.isFinite(floor))) ||
          (step !== null && (typeof step !== 'number' || !Number.isFinite(step))) ||
          !isValidPerfScreen(screen) ||
          (battleTurn !== undefined &&
            battleTurn !== null &&
            (typeof battleTurn !== 'number' || !Number.isFinite(battleTurn))) ||
          (lastKey !== null && typeof lastKey !== 'string') ||
          (msSinceLastKey !== null &&
            (typeof msSinceLastKey !== 'number' || !Number.isFinite(msSinceLastKey))) ||
          (whisper !== null && typeof whisper !== 'string')
        ) {
          return { valid: false, events: [] };
        }
        events.push({
          ...(segmentIndex !== undefined
            ? { segmentIndex }
            : evSegIdx !== undefined
              ? { segmentIndex: evSegIdx }
              : {}),
          floor,
          step,
          screen,
          ...(battleTurn !== undefined ? { battleTurn } : {}),
          lastKey,
          msSinceLastKey,
          whisper,
          startTimeMs,
          deltaMs,
        });
      }
      return { valid: true, events };
    } catch {
      return { valid: false, events: [] };
    }
  };

  const snapshotLongTaskEvents = (
    raw: unknown,
    segmentIndex?: number,
  ): { readonly valid: boolean; readonly events: readonly AttributedLongTaskEvent[] } => {
    try {
      const len = readBoundedArrayLen(raw, MAX_ATTRIBUTED_PERF_EVENTS_INPUT);
      if (len === null) {
        return { valid: false, events: [] };
      }
      const arr = raw as readonly unknown[];
      const events: AttributedLongTaskEvent[] = [];
      for (let i = 0; i < len; i += 1) {
        if (!Object.prototype.hasOwnProperty.call(arr, i)) {
          return { valid: false, events: [] };
        }
        const ev: unknown = arr[i];
        if (!isPlainNonArrayObject(ev)) {
          return { valid: false, events: [] };
        }
        const keys = Object.keys(ev);
        if (keys.length > 64) {
          return { valid: false, events: [] };
        }
        const durationMs = ev.durationMs;
        const startTimeMs = ev.startTimeMs;
        const evSegIdx = ev.segmentIndex;
        const floor = ev.floor;
        const step = ev.step;
        const screen = ev.screen;
        const battleTurn = ev.battleTurn;
        const lastKey = ev.lastKey;
        const msSinceLastKey = ev.msSinceLastKey;
        const whisper = ev.whisper;
        const name = ev.name;
        if (
          typeof durationMs !== 'number' ||
          !Number.isFinite(durationMs) ||
          durationMs < 0 ||
          typeof startTimeMs !== 'number' ||
          !Number.isFinite(startTimeMs) ||
          startTimeMs < 0 ||
          (evSegIdx !== undefined && !isNonNegIntMetric(evSegIdx)) ||
          (floor !== null && (typeof floor !== 'number' || !Number.isFinite(floor))) ||
          (step !== null && (typeof step !== 'number' || !Number.isFinite(step))) ||
          !isValidPerfScreen(screen) ||
          (battleTurn !== undefined &&
            battleTurn !== null &&
            (typeof battleTurn !== 'number' || !Number.isFinite(battleTurn))) ||
          (lastKey !== null && typeof lastKey !== 'string') ||
          (msSinceLastKey !== null &&
            (typeof msSinceLastKey !== 'number' || !Number.isFinite(msSinceLastKey))) ||
          (whisper !== null && typeof whisper !== 'string') ||
          typeof name !== 'string'
        ) {
          return { valid: false, events: [] };
        }
        events.push({
          ...(segmentIndex !== undefined
            ? { segmentIndex }
            : evSegIdx !== undefined
              ? { segmentIndex: evSegIdx }
              : {}),
          floor,
          step,
          screen,
          ...(battleTurn !== undefined ? { battleTurn } : {}),
          lastKey,
          msSinceLastKey,
          whisper,
          startTimeMs,
          durationMs,
          name,
        });
      }
      return { valid: true, events };
    } catch {
      return { valid: false, events: [] };
    }
  };

  const snapshotFramePacing = (
    rawFp: unknown,
    segmentIndex?: number,
  ): {
    readonly readable: boolean;
    readonly hasRawSlowFramesProp: boolean;
    readonly slowFramesValid: boolean;
    readonly fp: FramePacingSummary;
  } => {
    try {
      if (!isPlainNonArrayObject(rawFp)) {
        return {
          readable: false,
          hasRawSlowFramesProp: false,
          slowFramesValid: false,
          fp: makePoisonedFramePacingSummary(),
        };
      }
      // Verify enumerable own-keys do not throw when cloning/inspecting untrusted proxies.
      const keys = Object.keys(rawFp);
      if (keys.length > 64) {
        return {
          readable: false,
          hasRawSlowFramesProp: false,
          slowFramesValid: false,
          fp: makePoisonedFramePacingSummary(),
        };
      }
      const rawSlowFrames = rawFp.slowFramesOver50ms;
      const hasRawSlowFramesProp = rawSlowFrames !== undefined;
      const sfSnap = hasRawSlowFramesProp
        ? snapshotSlowFrameEvents(rawSlowFrames, segmentIndex)
        : { valid: true, events: [] as readonly AttributedSlowFrameEvent[] };
      const fp: FramePacingSummary = {
        totalFrames: readNumberOrNaN(rawFp.totalFrames),
        medianMs: readNumberOrNaN(rawFp.medianMs),
        effectiveHz: readNumberOrNaN(rawFp.effectiveHz),
        maxFrameMs: readNumberOrNaN(rawFp.maxFrameMs),
        p95Ms: readNumberOrNaN(rawFp.p95Ms),
        p99Ms: readNumberOrNaN(rawFp.p99Ms),
        over20ms: readNumberOrNaN(rawFp.over20ms),
        over33ms: readNumberOrNaN(rawFp.over33ms),
        over50ms: readNumberOrNaN(rawFp.over50ms),
        droppedFramesVsMedian: readNumberOrNaN(rawFp.droppedFramesVsMedian),
        maxExcessOverMedianMs: readNumberOrNaN(rawFp.maxExcessOverMedianMs),
        bootFrames: readNumberOrNaN(rawFp.bootFrames),
        bootMaxFrameMs: readNumberOrNaN(rawFp.bootMaxFrameMs),
        ...(hasRawSlowFramesProp && sfSnap.valid ? { slowFramesOver50ms: sfSnap.events } : {}),
      };
      return {
        readable: true,
        hasRawSlowFramesProp,
        slowFramesValid: sfSnap.valid,
        fp,
      };
    } catch {
      return {
        readable: false,
        hasRawSlowFramesProp: false,
        slowFramesValid: false,
        fp: makePoisonedFramePacingSummary(),
      };
    }
  };

  const snapshotLongTasks = (
    rawLt: unknown,
    segmentIndex?: number,
  ): {
    readonly readable: boolean;
    readonly hasRawGameplayEventsProp: boolean;
    readonly gameplayEventsValid: boolean;
    readonly lt: LongTaskSummary;
  } => {
    try {
      if (!isPlainNonArrayObject(rawLt)) {
        return {
          readable: false,
          hasRawGameplayEventsProp: false,
          gameplayEventsValid: false,
          lt: makePoisonedLongTaskSummary(),
        };
      }
      const keys = Object.keys(rawLt);
      if (keys.length > 64) {
        return {
          readable: false,
          hasRawGameplayEventsProp: false,
          gameplayEventsValid: false,
          lt: makePoisonedLongTaskSummary(),
        };
      }
      const rawSupported = rawLt.supported;
      if (typeof rawSupported !== 'boolean') {
        return {
          readable: false,
          hasRawGameplayEventsProp: false,
          gameplayEventsValid: false,
          lt: makePoisonedLongTaskSummary(),
        };
      }
      const rawGameplayEvents = rawLt.gameplayEvents;
      const hasRawGameplayEventsProp = rawGameplayEvents !== undefined;
      const evSnap = hasRawGameplayEventsProp
        ? snapshotLongTaskEvents(rawGameplayEvents, segmentIndex)
        : { valid: true, events: [] as readonly AttributedLongTaskEvent[] };
      const lt: LongTaskSummary = {
        supported: rawSupported,
        bootCount: readNumberOrNaN(rawLt.bootCount),
        bootMaxMs: readNumberOrNaN(rawLt.bootMaxMs),
        gameplayCount: readNumberOrNaN(rawLt.gameplayCount),
        gameplayMaxMs: readNumberOrNaN(rawLt.gameplayMaxMs),
        gameplayTotalMs: readNumberOrNaN(rawLt.gameplayTotalMs),
        totalCount: readNumberOrNaN(rawLt.totalCount),
        maxDurationMs: readNumberOrNaN(rawLt.maxDurationMs),
        ...(hasRawGameplayEventsProp && evSnap.valid ? { gameplayEvents: evSnap.events } : {}),
      };
      return {
        readable: true,
        hasRawGameplayEventsProp,
        gameplayEventsValid: evSnap.valid,
        lt,
      };
    } catch {
      return {
        readable: false,
        hasRawGameplayEventsProp: false,
        gameplayEventsValid: false,
        lt: makePoisonedLongTaskSummary(),
      };
    }
  };

  const snapshotRawFrameArray = (
    rawArr: unknown,
    maxLen: number,
  ): {
    readonly readable: boolean;
    readonly valid: boolean;
    readonly rawLength: number;
    readonly deltas: readonly number[];
  } => {
    try {
      if (!Array.isArray(rawArr)) {
        return { readable: false, valid: false, rawLength: 0, deltas: [] };
      }
      const len: unknown = rawArr.length;
      if (typeof len !== 'number' || !Number.isInteger(len) || len < 0) {
        return { readable: false, valid: false, rawLength: 0, deltas: [] };
      }
      if (len > maxLen) {
        return { readable: true, valid: false, rawLength: len, deltas: [] };
      }
      const deltas: number[] = [];
      for (let i = 0; i < len; i += 1) {
        if (!Object.prototype.hasOwnProperty.call(rawArr, i)) {
          return { readable: true, valid: false, rawLength: len, deltas: [] };
        }
        const d = rawArr[i];
        if (typeof d !== 'number' || !Number.isFinite(d) || d < 0) {
          return { readable: true, valid: false, rawLength: len, deltas: [] };
        }
        deltas.push(d);
      }
      return { readable: true, valid: true, rawLength: len, deltas };
    } catch {
      return { readable: false, valid: false, rawLength: 0, deltas: [] };
    }
  };

  const snapshotSegmentRawFrames = (
    rawFrames: unknown,
  ): {
    readonly present: boolean;
    readonly gameplay: {
      readonly readable: boolean;
      readonly valid: boolean;
      readonly rawLength: number;
      readonly deltas: readonly number[];
    };
    readonly boot: {
      readonly readable: boolean;
      readonly valid: boolean;
      readonly rawLength: number;
      readonly deltas: readonly number[];
    };
  } => {
    try {
      if (!isPlainNonArrayObject(rawFrames)) {
        return {
          present: false,
          gameplay: { readable: false, valid: false, rawLength: 0, deltas: [] },
          boot: { readable: false, valid: false, rawLength: 0, deltas: [] },
        };
      }
      return {
        present: true,
        gameplay: snapshotRawFrameArray(rawFrames.gameplayFrameDeltas, MAX_RAW_FRAME_DELTAS_PER_SEGMENT),
        boot: snapshotRawFrameArray(rawFrames.bootFrameDeltas, MAX_BOOT_FRAME_DELTAS_PER_SEGMENT),
      };
    } catch {
      return {
        present: false,
        gameplay: { readable: false, valid: false, rawLength: 0, deltas: [] },
        boot: { readable: false, valid: false, rawLength: 0, deltas: [] },
      };
    }
  };

  const isValidSegmentLongTasks = (
    ltSnap: ReturnType<typeof snapshotLongTasks>,
  ): boolean => {
    if (!ltSnap.readable || !ltSnap.gameplayEventsValid) {
      return false;
    }
    const lt = ltSnap.lt;
    if (
      !isNonNegIntMetric(lt.bootCount) ||
      !isNonNegIntMetric(lt.gameplayCount) ||
      !isNonNegIntMetric(lt.totalCount) ||
      !isNonNegFiniteMetric(lt.bootMaxMs) ||
      !isNonNegFiniteMetric(lt.gameplayMaxMs) ||
      !isNonNegFiniteMetric(lt.gameplayTotalMs) ||
      !isNonNegFiniteMetric(lt.maxDurationMs)
    ) {
      return false;
    }
    if (lt.totalCount !== lt.bootCount + lt.gameplayCount) {
      return false;
    }
    if (lt.bootCount === 0 ? lt.bootMaxMs > 0 : lt.bootMaxMs < 49.95) {
      return false;
    }
    if (
      lt.gameplayCount === 0
        ? lt.gameplayMaxMs > 0 || lt.gameplayTotalMs > 0
        : lt.gameplayMaxMs < 49.95 ||
          lt.gameplayTotalMs <
            lt.gameplayMaxMs + (lt.gameplayCount - 1) * 49.95 - 0.05 * lt.gameplayCount ||
          lt.gameplayTotalMs > lt.gameplayMaxMs * lt.gameplayCount + 0.05 * lt.gameplayCount
    ) {
      return false;
    }
    if (
      lt.totalCount === 0
        ? lt.maxDurationMs > 0
        : lt.maxDurationMs < 49.95 ||
          Math.abs(lt.maxDurationMs - Math.max(lt.bootMaxMs, lt.gameplayMaxMs)) > 0.05
    ) {
      return false;
    }
    if (ltSnap.hasRawGameplayEventsProp) {
      const events = lt.gameplayEvents ?? [];
      if (
        events.length > lt.gameplayCount ||
        (lt.gameplayCount > 0 && events.length === 0)
      ) {
        return false;
      }
      let evSum = 0;
      let evMax = 0;
      for (let i = 0; i < events.length; i += 1) {
        const ev = events[i]!;
        if (ev.durationMs < 49.95 || ev.durationMs > lt.gameplayMaxMs + 0.05) {
          return false;
        }
        evSum += ev.durationMs;
        if (ev.durationMs > evMax) evMax = ev.durationMs;
      }
      if (events.length > 0 && evSum > lt.gameplayTotalMs + 0.05 * events.length) {
        return false;
      }
      if (events.length === lt.gameplayCount && lt.gameplayCount > 0) {
        if (
          Math.abs(evMax - lt.gameplayMaxMs) > 0.05 ||
          Math.abs(evSum - lt.gameplayTotalMs) > 0.05 * lt.gameplayCount
        ) {
          return false;
        }
      } else if (events.length > 0 && events.length < lt.gameplayCount) {
        const remainingCount = lt.gameplayCount - events.length;
        const minRemainingSum =
          evMax < lt.gameplayMaxMs - 0.05
            ? lt.gameplayMaxMs + (remainingCount - 1) * 49.95
            : remainingCount * 49.95;
        if (
          evSum + remainingCount * lt.gameplayMaxMs < lt.gameplayTotalMs - 0.05 * lt.gameplayCount ||
          evSum + minRemainingSum > lt.gameplayTotalMs + 0.05 * lt.gameplayCount
        ) {
          return false;
        }
      }
    }
    return true;
  };

  const isSegmentHzMetadataConsistentWithRawFrames = (
    fpSnap: ReturnType<typeof snapshotFramePacing>,
    rawSnap: ReturnType<typeof snapshotSegmentRawFrames>,
  ): boolean => {
    if (!fpSnap.readable || !rawSnap.present || !rawSnap.gameplay.readable) {
      return false;
    }
    const fp = fpSnap.fp;
    if (rawSnap.gameplay.rawLength === 0) {
      return fp.totalFrames === 0 && fp.medianMs === 0 && fp.effectiveHz === 0;
    }
    if (
      !isNonNegIntMetric(fp.totalFrames) ||
      fp.totalFrames <= 0 ||
      fp.totalFrames !== rawSnap.gameplay.rawLength
    ) {
      return false;
    }
    if (!rawSnap.gameplay.valid) {
      return true;
    }
    const rawCheck = summarizeRawFrames(rawSnap.gameplay.deltas, []);
    if (!Number.isFinite(rawCheck.medianMs) || !Number.isFinite(rawCheck.effectiveHz)) {
      return true;
    }
    if (!isNonNegFiniteMetric(fp.medianMs) || !isNonNegFiniteMetric(fp.effectiveHz)) {
      return false;
    }
    return (
      Math.abs(rawCheck.medianMs - fp.medianMs) <= 0.1 &&
      Math.abs(rawCheck.effectiveHz - fp.effectiveHz) <= 1
    );
  };

  const isValidSegmentFramePacingAndRawFrames = (
    fpSnap: ReturnType<typeof snapshotFramePacing>,
    rawSnap: ReturnType<typeof snapshotSegmentRawFrames>,
  ): boolean => {
    if (
      !fpSnap.readable ||
      !fpSnap.slowFramesValid ||
      !rawSnap.present ||
      !rawSnap.gameplay.readable ||
      !rawSnap.gameplay.valid ||
      !rawSnap.boot.readable ||
      !rawSnap.boot.valid
    ) {
      return false;
    }
    const fp = fpSnap.fp;
    if (
      !isNonNegIntMetric(fp.totalFrames) ||
      !isNonNegFiniteMetric(fp.medianMs) ||
      !isNonNegFiniteMetric(fp.effectiveHz) ||
      !isNonNegFiniteMetric(fp.maxFrameMs) ||
      !isNonNegFiniteMetric(fp.p95Ms) ||
      !isNonNegFiniteMetric(fp.p99Ms) ||
      !isNonNegIntMetric(fp.over20ms) ||
      !isNonNegIntMetric(fp.over33ms) ||
      !isNonNegIntMetric(fp.over50ms) ||
      !isNonNegIntMetric(fp.droppedFramesVsMedian) ||
      !isNonNegFiniteMetric(fp.maxExcessOverMedianMs) ||
      !isNonNegIntMetric(fp.bootFrames) ||
      !isNonNegFiniteMetric(fp.bootMaxFrameMs)
    ) {
      return false;
    }
    if (fp.bootFrames === 0 ? fp.bootMaxFrameMs > 0 : fp.bootMaxFrameMs <= 0) {
      return false;
    }
    if (
      rawSnap.gameplay.deltas.length !== fp.totalFrames ||
      rawSnap.boot.deltas.length !== fp.bootFrames
    ) {
      return false;
    }
    const rawCheck = summarizeRawFrames(rawSnap.gameplay.deltas, rawSnap.boot.deltas);
    if (
      !Number.isFinite(rawCheck.medianMs) ||
      !Number.isFinite(rawCheck.effectiveHz) ||
      !Number.isFinite(rawCheck.maxFrameMs) ||
      !Number.isFinite(rawCheck.p95Ms) ||
      !Number.isFinite(rawCheck.p99Ms) ||
      !Number.isFinite(rawCheck.over20ms) ||
      !Number.isFinite(rawCheck.over33ms) ||
      !Number.isFinite(rawCheck.over50ms) ||
      !Number.isFinite(rawCheck.droppedFramesVsMedian) ||
      !Number.isFinite(rawCheck.maxExcessOverMedianMs) ||
      !Number.isFinite(rawCheck.bootMaxFrameMs) ||
      Math.abs(rawCheck.medianMs - fp.medianMs) > 0.1 ||
      Math.abs(rawCheck.effectiveHz - fp.effectiveHz) > 1 ||
      Math.abs(rawCheck.maxFrameMs - fp.maxFrameMs) > 0.1 ||
      Math.abs(rawCheck.p95Ms - fp.p95Ms) > 0.1 ||
      Math.abs(rawCheck.p99Ms - fp.p99Ms) > 0.1 ||
      rawCheck.over20ms !== fp.over20ms ||
      rawCheck.over33ms !== fp.over33ms ||
      rawCheck.over50ms !== fp.over50ms ||
      rawCheck.droppedFramesVsMedian !== fp.droppedFramesVsMedian ||
      Math.abs(rawCheck.maxExcessOverMedianMs - fp.maxExcessOverMedianMs) > 0.1 ||
      Math.abs(rawCheck.bootMaxFrameMs - fp.bootMaxFrameMs) > 0.1
    ) {
      return false;
    }
    if (fpSnap.hasRawSlowFramesProp) {
      const slowFrames = fp.slowFramesOver50ms ?? [];
      if (
        slowFrames.length > fp.over50ms ||
        (fp.over50ms > 0 && slowFrames.length === 0)
      ) {
        return false;
      }
      let sfMax = 0;
      for (let i = 0; i < slowFrames.length; i += 1) {
        const ev = slowFrames[i]!;
        if (ev.deltaMs <= 49.95 || ev.deltaMs > fp.maxFrameMs + 0.05) {
          return false;
        }
        if (ev.deltaMs > sfMax) sfMax = ev.deltaMs;
      }
      if (fp.over50ms > 0 && slowFrames.length > 0) {
        if (Math.abs(sfMax - fp.maxFrameMs) > 0.05) {
          return false;
        }
      }
    }
    return true;
  };

  // [R169-2][P1] Fail closed in O(1) on sparse-array DoS (`new Array(1e8)`), oversized arrays,
  // revoked Proxies, and throwing `ownKeys`/getter traps by capping length, exiting immediately on
  // the first invalid/sparse slot, and snapshotting explicit BattleEntryMetric fields inside try/catch.
  const sanitizeSegmentBattleEntries = (
    raw: unknown,
  ): { readonly valid: boolean; readonly entries: readonly BattleEntryMetric[] } => {
    try {
      const len = readBoundedArrayLen(raw, MAX_SEGMENT_BATTLE_ENTRIES);
      if (len === null) {
        return { valid: false, entries: [] };
      }
      const arr = raw as readonly unknown[];
      const entries: BattleEntryMetric[] = [];
      for (let i = 0; i < len; i += 1) {
        if (!Object.prototype.hasOwnProperty.call(arr, i)) {
          return { valid: false, entries: [] };
        }
        const item: unknown = arr[i];
        if (!isPlainNonArrayObject(item)) {
          return { valid: false, entries: [] };
        }
        const keys = Object.keys(item);
        if (keys.length > 64) {
          return { valid: false, entries: [] };
        }
        const battleIndex = item.battleIndex;
        const segmentBattleIndex = item.segmentBattleIndex;
        const segmentMedianMs = item.segmentMedianMs;
        const segmentEffectiveHz = item.segmentEffectiveHz;
        const floor = item.floor;
        const isBoss = item.isBoss;
        const speciesId = item.speciesId;
        const expectedTotalMs = item.expectedTotalMs;
        const expectedInputUnlockMs = item.expectedInputUnlockMs;
        const hudVisibleMs = item.hudVisibleMs;
        const entranceDurationMs = item.entranceDurationMs;
        const frameCount = item.frameCount;
        const medianMs = item.medianMs;
        const effectiveHz = item.effectiveHz;
        const maxFrameMs = item.maxFrameMs;
        const p95FrameMs = item.p95FrameMs;
        const droppedFramesVsMedian = item.droppedFramesVsMedian;
        const maxExcessOverMedianMs = item.maxExcessOverMedianMs;
        const framesOver20ms = item.framesOver20ms;
        const framesOver33ms = item.framesOver33ms;
        const framesOver50ms = item.framesOver50ms;
        const longTasksCount = item.longTasksCount;
        const longTasksMaxMs = item.longTasksMaxMs;
        if (
          typeof battleIndex !== 'number' ||
          (segmentBattleIndex !== undefined && typeof segmentBattleIndex !== 'number') ||
          (segmentMedianMs !== undefined && typeof segmentMedianMs !== 'number') ||
          (segmentEffectiveHz !== undefined && typeof segmentEffectiveHz !== 'number') ||
          typeof floor !== 'number' ||
          typeof isBoss !== 'boolean' ||
          typeof speciesId !== 'string' ||
          typeof expectedTotalMs !== 'number' ||
          (expectedInputUnlockMs !== undefined && typeof expectedInputUnlockMs !== 'number') ||
          typeof hudVisibleMs !== 'number' ||
          typeof entranceDurationMs !== 'number' ||
          typeof frameCount !== 'number' ||
          typeof medianMs !== 'number' ||
          (effectiveHz !== undefined && typeof effectiveHz !== 'number') ||
          typeof maxFrameMs !== 'number' ||
          typeof p95FrameMs !== 'number' ||
          typeof droppedFramesVsMedian !== 'number' ||
          typeof maxExcessOverMedianMs !== 'number' ||
          typeof framesOver20ms !== 'number' ||
          typeof framesOver33ms !== 'number' ||
          typeof framesOver50ms !== 'number' ||
          typeof longTasksCount !== 'number' ||
          typeof longTasksMaxMs !== 'number'
        ) {
          return { valid: false, entries: [] };
        }
        entries.push({
          battleIndex,
          ...(segmentBattleIndex !== undefined ? { segmentBattleIndex } : {}),
          ...(segmentMedianMs !== undefined ? { segmentMedianMs } : {}),
          ...(segmentEffectiveHz !== undefined ? { segmentEffectiveHz } : {}),
          floor,
          isBoss,
          speciesId,
          expectedTotalMs,
          ...(expectedInputUnlockMs !== undefined ? { expectedInputUnlockMs } : {}),
          hudVisibleMs,
          entranceDurationMs,
          frameCount,
          medianMs,
          ...(effectiveHz !== undefined ? { effectiveHz } : {}),
          maxFrameMs,
          p95FrameMs,
          droppedFramesVsMedian,
          maxExcessOverMedianMs,
          framesOver20ms,
          framesOver33ms,
          framesOver50ms,
          longTasksCount,
          longTasksMaxMs,
        });
      }
      return { valid: true, entries };
    } catch {
      return { valid: false, entries: [] };
    }
  };

  const accumulateResumeTimeoutCount = (acc: number, raw: unknown): number => {
    if (raw === undefined) return acc;
    if (!Number.isFinite(acc) || !isNonNegIntMetric(raw)) return Number.NaN;
    return acc + raw;
  };

  if (safeSegments.length === 1) {
    const sole = safeSegments[0]!;
    let soleRawFp: unknown;
    let soleRawLt: unknown;
    let soleRawFramesProp: unknown;
    let soleRawErrors: unknown;
    let soleRawWarnings: unknown;
    let soleRawBattleEntries: unknown;
    let soleRawResumeTimeout: unknown;
    try {
      soleRawFp = sole.framePacing;
      soleRawLt = sole.longTasks;
      soleRawFramesProp = sole.rawFrames;
      soleRawErrors = sole.errors;
      soleRawWarnings = sole.warnings;
      soleRawBattleEntries = sole.battleEntries;
      soleRawResumeTimeout = sole.resumeTimeoutCount;
    } catch {
      return makePoisonedTelemetrySnapshot();
    }
    const soleFpSnap = snapshotFramePacing(soleRawFp);
    const soleLtSnap = snapshotLongTasks(soleRawLt);
    const soleRawSnap = snapshotSegmentRawFrames(soleRawFramesProp);
    const soleErrorsSnap = sanitizeBrowserEvents(soleRawErrors);
    const soleWarningsSnap = sanitizeBrowserEvents(soleRawWarnings);
    const soleBattleEntriesCheck = sanitizeSegmentBattleEntries(soleRawBattleEntries);
    const hasInvalidRawGameplay = soleRawSnap.present && soleRawSnap.gameplay.readable && !soleRawSnap.gameplay.valid;
    const hasInvalidRawBoot = soleRawSnap.present && soleRawSnap.boot.readable && !soleRawSnap.boot.valid;
    const soleFpRawValid =
      isValidSegmentFramePacingAndRawFrames(soleFpSnap, soleRawSnap) &&
      soleBattleEntriesCheck.valid &&
      soleErrorsSnap.valid &&
      soleWarningsSnap.valid;
    const soleHzConsistent = isSegmentHzMetadataConsistentWithRawFrames(soleFpSnap, soleRawSnap);
    const soleLtValid = isValidSegmentLongTasks(soleLtSnap);
    const baseSoleFramePacing: FramePacingSummary = {
      ...soleFpSnap.fp,
      ...(hasInvalidRawGameplay || !soleHzConsistent
        ? {
            ...(hasInvalidRawGameplay ? { totalFrames: soleRawSnap.gameplay.rawLength } : {}),
            medianMs: Number.NaN,
            effectiveHz: hasInvalidRawGameplay ? 0 : Number.NaN,
            maxFrameMs: Number.NaN,
            p95Ms: Number.NaN,
            p99Ms: Number.NaN,
            over20ms: Number.NaN,
            over33ms: Number.NaN,
            over50ms: Number.NaN,
            droppedFramesVsMedian: Number.NaN,
            maxExcessOverMedianMs: Number.NaN,
          }
        : !soleFpRawValid
          ? {
              maxFrameMs: Number.NaN,
              over20ms: Number.NaN,
              over33ms: Number.NaN,
              over50ms: Number.NaN,
            }
          : {}),
      ...(hasInvalidRawBoot
        ? {
            bootMaxFrameMs: Number.NaN,
          }
        : {}),
    };
    const segMedianMsValid =
      isNonNegIntMetric(baseSoleFramePacing.totalFrames) &&
      baseSoleFramePacing.totalFrames > 0 &&
      effectiveHzFromMedianMs(baseSoleFramePacing.medianMs) > 0;
    const segMedianMs = segMedianMsValid ? baseSoleFramePacing.medianMs : undefined;
    const segEffectiveHz =
      segMedianMsValid &&
      Number.isFinite(baseSoleFramePacing.effectiveHz) &&
      baseSoleFramePacing.effectiveHz > 0
        ? baseSoleFramePacing.effectiveHz
        : undefined;
    const soleResolvedHz = resolveEffectiveMeasuredHz(baseSoleFramePacing);
    const soleUnmeasured =
      !Number.isFinite(baseSoleFramePacing.totalFrames) ||
      baseSoleFramePacing.totalFrames <= 0 ||
      segMedianMs === undefined ||
      segEffectiveHz === undefined ||
      soleResolvedHz <= 0;
    const soleWarning = soleUnmeasured
      ? `Segment telemetry incomplete: 1/1 segment recorded ${safeMetricLabel(baseSoleFramePacing.totalFrames)} frames / ${Number.isFinite(baseSoleFramePacing.effectiveHz) ? `${baseSoleFramePacing.effectiveHz}Hz` : 'NaNHz'} (medianMs=${safeMetricLabel(baseSoleFramePacing.medianMs)}ms)`
      : undefined;
    const soleSlowFrames =
      soleFpSnap.slowFramesValid &&
      soleFpSnap.fp.slowFramesOver50ms !== undefined &&
      soleFpSnap.fp.slowFramesOver50ms.length > 0
        ? mergeCappedAttributedEvents(
            [soleFpSnap.fp.slowFramesOver50ms],
            (ev) => ev.deltaMs,
            MAX_ATTRIBUTED_PERF_EVENTS,
          )
        : undefined;
    const { slowFramesOver50ms: _omitSlowFrames, ...restSoleFp } = baseSoleFramePacing;
    const soleFramePacing: FramePacingSummary =
      soleSlowFrames !== undefined ? { ...restSoleFp, slowFramesOver50ms: soleSlowFrames } : restSoleFp;
    const soleGameplayEvents =
      soleLtSnap.gameplayEventsValid &&
      soleLtSnap.lt.gameplayEvents !== undefined &&
      soleLtSnap.lt.gameplayEvents.length > 0
        ? mergeCappedAttributedEvents(
            [soleLtSnap.lt.gameplayEvents],
            (ev) => ev.durationMs,
            MAX_ATTRIBUTED_PERF_EVENTS,
          )
        : undefined;
    const { gameplayEvents: _omitGameplayEvents, ...restSoleLt } = soleLtSnap.lt;
    const rawSoleLongTasks: LongTaskSummary =
      soleGameplayEvents !== undefined
        ? { ...restSoleLt, gameplayEvents: soleGameplayEvents }
        : restSoleLt;
    const soleLongTasks: LongTaskSummary = soleLtValid
      ? rawSoleLongTasks
      : {
          ...rawSoleLongTasks,
          totalCount: Number.NaN,
          maxDurationMs: Number.NaN,
        };
    return {
      errors: soleErrorsSnap.events,
      warnings: soleWarningsSnap.events,
      framePacing: soleFramePacing,
      longTasks: soleLongTasks,
      battleEntries: soleBattleEntriesCheck.entries.map((entry) => ({
        ...entry,
        ...(entry.segmentMedianMs !== undefined
          ? {}
          : { segmentMedianMs: segMedianMs !== undefined ? segMedianMs : baseSoleFramePacing.medianMs }),
        ...(entry.segmentEffectiveHz !== undefined
          ? {}
          : { segmentEffectiveHz: segEffectiveHz !== undefined ? segEffectiveHz : 0 }),
      })),
      resumeTimeoutCount: accumulateResumeTimeoutCount(0, soleRawResumeTimeout),
      ...(soleWarning !== undefined ? { segmentHzDriftWarning: soleWarning } : {}),
    };
  }

  const errors: BrowserErrorEvent[] = [];
  const warnings: BrowserErrorEvent[] = [];
  const gameplayFrameDeltas: number[] = [];
  const bootFrameDeltas: number[] = [];
  const battleEntries: BattleEntryMetric[] = [];
  const perSegmentSlowFrames: AttributedSlowFrameEvent[][] = [];
  const perSegmentGameplayEvents: AttributedLongTaskEvent[][] = [];
  let supported = safeSegments.length > 0;
  let bootCount = 0;
  let bootMaxMs = 0;
  let gameplayCount = 0;
  let gameplayMaxMs = 0;
  let gameplayTotalMs = 0;
  let totalCount = 0;
  let maxDurationMs = 0;
  let resumeTimeoutCount = 0;
  let anySegmentLongTasksInvalid = false;
  let anySegmentFramePacingInvalid = false;
  let anySegmentHzMetadataCorrupt = false;

  const positiveSegmentHz: number[] = [];
  const unmeasuredSegmentDetails: string[] = [];
  for (let segIdx = 0; segIdx < safeSegments.length; segIdx += 1) {
    const seg = safeSegments[segIdx]!;
    const segmentIndex = segIdx + 1;
    let segRawFp: unknown;
    let segRawLt: unknown;
    let segRawFramesProp: unknown;
    let segRawErrors: unknown;
    let segRawWarnings: unknown;
    let segRawBattleEntries: unknown;
    let segRawResumeTimeout: unknown;
    try {
      segRawFp = seg.framePacing;
      segRawLt = seg.longTasks;
      segRawFramesProp = seg.rawFrames;
      segRawErrors = seg.errors;
      segRawWarnings = seg.warnings;
      segRawBattleEntries = seg.battleEntries;
      segRawResumeTimeout = seg.resumeTimeoutCount;
    } catch {
      anySegmentFramePacingInvalid = true;
      anySegmentHzMetadataCorrupt = true;
      anySegmentLongTasksInvalid = true;
      supported = false;
      continue;
    }
    const segErrorsSnap = sanitizeBrowserEvents(segRawErrors);
    const segWarningsSnap = sanitizeBrowserEvents(segRawWarnings);
    if (!segErrorsSnap.valid || !segWarningsSnap.valid) {
      anySegmentFramePacingInvalid = true;
    }
    for (let ei = 0; ei < segErrorsSnap.events.length && errors.length < MAX_SEGMENT_BROWSER_ERRORS; ei += 1) {
      errors.push(segErrorsSnap.events[ei]!);
    }
    for (let wi = 0; wi < segWarningsSnap.events.length && warnings.length < MAX_SEGMENT_BROWSER_ERRORS; wi += 1) {
      warnings.push(segWarningsSnap.events[wi]!);
    }

    const segFpSnap = snapshotFramePacing(segRawFp, segmentIndex);
    const segLtSnap = snapshotLongTasks(segRawLt, segmentIndex);
    const segRawSnap = snapshotSegmentRawFrames(segRawFramesProp);
    const segFpRawValid = isValidSegmentFramePacingAndRawFrames(segFpSnap, segRawSnap);
    const segHzConsistent = isSegmentHzMetadataConsistentWithRawFrames(segFpSnap, segRawSnap);
    const segHasInvalidRawGameplay = segRawSnap.present && segRawSnap.gameplay.readable && !segRawSnap.gameplay.valid;
    const segHzUsable = segHzConsistent && !segHasInvalidRawGameplay;
    if (!segFpRawValid) {
      anySegmentFramePacingInvalid = true;
    }
    if (!segHzConsistent) {
      anySegmentHzMetadataCorrupt = true;
    }
    if (segRawSnap.gameplay.valid) {
      if (gameplayFrameDeltas.length + segRawSnap.gameplay.deltas.length > MAX_RAW_FRAME_DELTAS_TOTAL) {
        anySegmentHzMetadataCorrupt = true;
        anySegmentFramePacingInvalid = true;
        gameplayFrameDeltas.push(Number.NaN);
      } else {
        for (let i = 0; i < segRawSnap.gameplay.deltas.length; i += 1) {
          gameplayFrameDeltas.push(segRawSnap.gameplay.deltas[i]!);
        }
      }
    } else if (segRawSnap.present && segRawSnap.gameplay.readable) {
      anySegmentFramePacingInvalid = true;
      gameplayFrameDeltas.push(Number.NaN);
    }
    if (segRawSnap.boot.valid) {
      if (bootFrameDeltas.length + segRawSnap.boot.deltas.length > MAX_BOOT_FRAME_DELTAS_TOTAL) {
        anySegmentFramePacingInvalid = true;
        bootFrameDeltas.push(Number.NaN);
      } else {
        for (let i = 0; i < segRawSnap.boot.deltas.length; i += 1) {
          bootFrameDeltas.push(segRawSnap.boot.deltas[i]!);
        }
      }
    } else if (segRawSnap.present && segRawSnap.boot.readable) {
      anySegmentFramePacingInvalid = true;
      bootFrameDeltas.push(Number.NaN);
    }
    perSegmentSlowFrames.push(
      segFpSnap.slowFramesValid && segFpSnap.fp.slowFramesOver50ms !== undefined
        ? [...segFpSnap.fp.slowFramesOver50ms]
        : [],
    );
    const segFp = segFpSnap.fp;
    const segMedianValid =
      segHzUsable &&
      isNonNegIntMetric(segFp.totalFrames) &&
      segFp.totalFrames > 0 &&
      effectiveHzFromMedianMs(segFp.medianMs) > 0;
    const segEffectiveValid =
      segMedianValid &&
      Number.isFinite(segFp.effectiveHz) &&
      segFp.effectiveHz > 0;
    const segResolvedHz = segHzUsable ? resolveEffectiveMeasuredHz(segFp) : 0;
    if (
      segHzUsable &&
      Number.isFinite(segFp.totalFrames) &&
      segFp.totalFrames > 0 &&
      segMedianValid &&
      segEffectiveValid &&
      segResolvedHz > 0
    ) {
      positiveSegmentHz.push(segResolvedHz);
    } else {
      const hzLabel = !segHzUsable
        ? 'invalid/corrupt'
        : Number.isFinite(segFp.effectiveHz)
          ? `${segFp.effectiveHz}Hz`
          : 'NaNHz';
      const medianLabel = Number.isFinite(segFp.medianMs)
        ? `${segFp.medianMs}ms`
        : 'NaNms';
      unmeasuredSegmentDetails.push(
        `seg#${segIdx + 1}: ${safeMetricLabel(segFp.totalFrames)} frames / ${hzLabel} (medianMs=${medianLabel})`,
      );
    }

    const segLt = segLtSnap.lt;
    if (!segLtSnap.readable || !segLt.supported) supported = false;
    if (!isValidSegmentLongTasks(segLtSnap)) {
      anySegmentLongTasksInvalid = true;
    }
    const addNonNegMetric = (acc: number, raw: number): number =>
      !Number.isFinite(acc) || !Number.isFinite(raw) || raw < 0 ? Number.NaN : acc + raw;
    const maxNonNegMetric = (acc: number, raw: number): number =>
      !Number.isFinite(acc) || !Number.isFinite(raw) || raw < 0
        ? Number.NaN
        : raw > acc
          ? raw
          : acc;
    bootCount = addNonNegMetric(bootCount, segLt.bootCount);
    bootMaxMs = maxNonNegMetric(bootMaxMs, segLt.bootMaxMs);
    gameplayCount = addNonNegMetric(gameplayCount, segLt.gameplayCount);
    gameplayMaxMs = maxNonNegMetric(gameplayMaxMs, segLt.gameplayMaxMs);
    gameplayTotalMs = addNonNegMetric(gameplayTotalMs, segLt.gameplayTotalMs);
    totalCount = addNonNegMetric(totalCount, segLt.totalCount);
    maxDurationMs = maxNonNegMetric(maxDurationMs, segLt.maxDurationMs);
    perSegmentGameplayEvents.push(
      segLtSnap.gameplayEventsValid && segLt.gameplayEvents !== undefined
        ? [...segLt.gameplayEvents]
        : [],
    );
    resumeTimeoutCount = accumulateResumeTimeoutCount(resumeTimeoutCount, segRawResumeTimeout);

    const segMedianMs = segMedianValid ? segFp.medianMs : undefined;
    const segEffectiveHz = segEffectiveValid ? segFp.effectiveHz : undefined;
    const stampedSegmentMedianMs =
      segMedianMs !== undefined
        ? segMedianMs
        : segHzUsable
          ? segFp.medianMs
          : Number.NaN;
    const segBattleEntriesCheck = sanitizeSegmentBattleEntries(segRawBattleEntries);
    if (!segBattleEntriesCheck.valid) {
      anySegmentFramePacingInvalid = true;
    }
    for (const entry of segBattleEntriesCheck.entries) {
      if (battleEntries.length >= MAX_SEGMENT_BATTLE_ENTRIES * MAX_TELEMETRY_SEGMENTS) {
        anySegmentFramePacingInvalid = true;
        break;
      }
      battleEntries.push({
        ...entry,
        segmentBattleIndex: entry.segmentBattleIndex ?? entry.battleIndex,
        ...(entry.segmentMedianMs !== undefined
          ? {}
          : { segmentMedianMs: stampedSegmentMedianMs }),
        ...(entry.segmentEffectiveHz !== undefined
          ? {}
          : { segmentEffectiveHz: segEffectiveHz !== undefined ? segEffectiveHz : 0 }),
        battleIndex: battleEntries.length + 1,
      });
    }
  }

  let segmentHzDriftPct: number | undefined;
  let segmentHzDriftWarning: string | undefined;
  if (positiveSegmentHz.length >= 2) {
    let maxHz = positiveSegmentHz[0]!;
    let minHz = positiveSegmentHz[0]!;
    for (let i = 1; i < positiveSegmentHz.length; i += 1) {
      const h = positiveSegmentHz[i]!;
      if (h > maxHz) maxHz = h;
      if (h < minHz) minHz = h;
    }
    if (maxHz > 0) {
      segmentHzDriftPct = round2(((maxHz - minHz) / maxHz) * 100);
      const crossesCanonical50Hz = minHz < CANONICAL_MIN_60HZ && maxHz >= CANONICAL_MIN_60HZ;
      if (segmentHzDriftPct >= 20 || crossesCanonical50Hz) {
        segmentHzDriftWarning = `Cross-reload effectiveHz drifted ${segmentHzDriftPct}% across segments (${positiveSegmentHz.map((h) => `${h}Hz`).join(' vs ')})`;
      }
    }
  }
  if (unmeasuredSegmentDetails.length > 0) {
    const unmeasuredWarning = `Cross-reload segment telemetry incomplete: ${unmeasuredSegmentDetails.length}/${safeSegments.length} reload segment(s) recorded incomplete frame pacing (${unmeasuredSegmentDetails.join(', ')})`;
    segmentHzDriftWarning = segmentHzDriftWarning
      ? `${segmentHzDriftWarning}; ${unmeasuredWarning}`
      : unmeasuredWarning;
  }

  const mergedSlowFramesOver50ms = mergeCappedAttributedEvents(
    perSegmentSlowFrames,
    (ev) => ev.deltaMs,
    MAX_ATTRIBUTED_PERF_EVENTS,
  );
  const mergedGameplayEvents = mergeCappedAttributedEvents(
    perSegmentGameplayEvents,
    (ev) => ev.durationMs,
    MAX_ATTRIBUTED_PERF_EVENTS,
  );
  const rawMergedFramePacing = summarizeRawFrames(gameplayFrameDeltas, bootFrameDeltas);
  const mergedFramePacing: FramePacingSummary = anySegmentHzMetadataCorrupt
    ? {
        ...rawMergedFramePacing,
        medianMs: Number.NaN,
        effectiveHz: Number.NaN,
        maxFrameMs: Number.NaN,
        p95Ms: Number.NaN,
        p99Ms: Number.NaN,
        over20ms: Number.NaN,
        over33ms: Number.NaN,
        over50ms: Number.NaN,
        droppedFramesVsMedian: Number.NaN,
        maxExcessOverMedianMs: Number.NaN,
      }
    : anySegmentFramePacingInvalid
      ? {
          ...rawMergedFramePacing,
          maxFrameMs: Number.NaN,
          over20ms: Number.NaN,
          over33ms: Number.NaN,
          over50ms: Number.NaN,
        }
      : rawMergedFramePacing;
  const finalTotalCount = anySegmentLongTasksInvalid ? Number.NaN : totalCount;
  const finalMaxDurationMs = anySegmentLongTasksInvalid
    ? Number.NaN
    : round2PreserveInvalid(maxDurationMs);
  return {
    errors,
    warnings,
    framePacing:
      mergedSlowFramesOver50ms.length > 0
        ? { ...mergedFramePacing, slowFramesOver50ms: mergedSlowFramesOver50ms }
        : mergedFramePacing,
    longTasks: {
      supported,
      bootCount,
      bootMaxMs: round2PreserveInvalid(bootMaxMs),
      gameplayCount,
      gameplayMaxMs: round2PreserveInvalid(gameplayMaxMs),
      gameplayTotalMs: round2PreserveInvalid(gameplayTotalMs),
      totalCount: finalTotalCount,
      maxDurationMs: finalMaxDurationMs,
      ...(mergedGameplayEvents.length > 0 ? { gameplayEvents: mergedGameplayEvents } : {}),
    },
    battleEntries,
    resumeTimeoutCount,
    ...(segmentHzDriftPct !== undefined ? { segmentHzDriftPct } : {}),
    ...(segmentHzDriftWarning !== undefined ? { segmentHzDriftWarning } : {}),
  };
}
