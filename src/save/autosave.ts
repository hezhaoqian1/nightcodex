/**
 * Pure autosave classification and stateful debounce/backstop policy controller
 * for Nightcodex (夜谱) run persistence.
 *
 * Architectural boundaries:
 * - Lives strictly outside `src/sim/**` and imports ONLY types from `../sim/index`.
 * - Zero Phaser, DOM, `localStorage`, or global timer coupling: clock and timer
 *   primitives are injected so policy behavior is 100% deterministic and unit-testable.
 * - Solves infinite deferral during sustained held-key or auto-walk movement via
 *   explicit step-count (`maxDirtySteps`) and elapsed-time (`maxDirtyMs`) backstops.
 */

import type { Input, RunState, SimEvent } from '../sim/index';

export type AutosaveDecisionKind = 'immediate' | 'debounced' | 'terminal_settle' | 'noop';

export type AutosaveLifecycleEvent =
  | 'pagehide'
  | 'visibility_hidden'
  | 'beforeunload'
  | 'dispose';

export interface AutosaveDecision {
  readonly kind: AutosaveDecisionKind;
  readonly reason: string;
  readonly isTerminalTransition: boolean;
}

export interface AutosavePolicyConfig {
  readonly debounceMs?: number;
  readonly maxDirtySteps?: number;
  readonly maxDirtyMs?: number;
}

export interface ResolvedAutosavePolicyConfig {
  readonly debounceMs: number;
  readonly maxDirtySteps: number;
  readonly maxDirtyMs: number;
}

export const DEFAULT_AUTOSAVE_POLICY: ResolvedAutosavePolicyConfig = Object.freeze({
  debounceMs: 350,
  maxDirtySteps: 12,
  maxDirtyMs: 2500,
});

export type AutosaveFlushTrigger =
  | 'immediate'
  | 'debounced_timer'
  | 'max_dirty_steps_backstop'
  | 'max_dirty_ms_backstop'
  | 'movement_stopped'
  | 'lifecycle_pagehide'
  | 'lifecycle_visibility_hidden'
  | 'lifecycle_beforeunload'
  | 'lifecycle_dispose'
  | 'manual'
  | 'terminal_settle';

export interface AutosaveStepOutcome {
  readonly decision: AutosaveDecision;
  readonly flushed: boolean;
  readonly writeOk: boolean | null;
  readonly trigger: AutosaveFlushTrigger | null;
  readonly scheduledTimer: boolean;
  readonly blockedByGuard: boolean;
}

export interface AutosaveControllerSnapshot {
  readonly dirty: boolean;
  readonly dirtySteps: number;
  readonly firstDirtyAtMs: number | null;
  readonly hasPendingTimer: boolean;
  readonly totalFlushes: number;
  readonly backstopFlushes: number;
  readonly lifecycleFlushes: number;
  readonly lastFlushTrigger: AutosaveFlushTrigger | null;
}

export interface AutosaveControllerOptions {
  readonly config?: AutosavePolicyConfig;
  readonly now?: () => number;
  readonly scheduleTimer: (fn: () => void, delayMs: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
  readonly persistRun: (state: RunState, trigger: AutosaveFlushTrigger) => boolean;
  readonly clearTerminalRun: (state: RunState, trigger: AutosaveFlushTrigger) => boolean;
  readonly isContinuousMovementActive?: () => boolean;
  readonly canPersistRun?: () => boolean;
}

export interface AutosaveController {
  handleStep(prevState: RunState, nextState: RunState, input: Input): AutosaveStepOutcome;
  /**
   * Called when held-key movement or auto-walk stops.
   * Returns `true` iff a synchronous backstop/terminal/timer flush occurred and succeeded;
   * returns `false` if clean, blocked, failed, or only deferred via async timer re-arm.
   */
  notifyMovementStopped(currentState?: RunState): boolean;
  /**
   * Handles page/scene lifecycle flush hooks (`pagehide`, `visibility_hidden`,
   * `beforeunload`, `dispose`). Always cancels any pending debounce timer for valid
   * lifecycle events; flushes synchronously only when dirty and `canPersistRun()` is true.
   * For `'dispose'`, attempts the final best-effort flush and then permanently latches
   * disposed while releasing all retained state, timer, and callback references even if
   * persistence or cancellation fails or throws.
   */
  handleLifecycleEvent(event: AutosaveLifecycleEvent, currentState?: RunState): boolean;
  /**
   * Forces a synchronous manual save (or terminal slot clear) immediately.
   * Always cancels any pending debounce timer.
   */
  flushManual(currentState: RunState): boolean;
  cancelPending(): void;
  reset(): void;
  getSnapshot(): AutosaveControllerSnapshot;
}

export const CRITICAL_AUTOSAVE_INPUT_TYPES: readonly Input['type'][] = Object.freeze([
  'restart',
  'choose_reward',
  'choose_sanctuary',
  'choose_vault',
  'choose_altar',
  'choose_elite_trial',
]);

export const CRITICAL_AUTOSAVE_EVENT_TYPES: readonly SimEvent['type'][] = Object.freeze([
  'shrine_claimed',
  'sanctuary_entered',
  'sanctuary_resolved',
  'vault_entered',
  'vault_resolved',
  'altar_entered',
  'altar_resolved',
  'elite_trial_entered',
  'elite_trial_resolved',
  'battle_reward_offered',
  'battle_reward_claimed',
  'battle_reward_skipped',
  'floor_descended',
  'pact_resolved',
  'boss_defeated',
]);

export const SECRET_ROOM_AUTOSAVE_EVENT_TYPES: readonly SimEvent['type'][] = Object.freeze([
  'secret_room_revealed',
  'secret_room_claimed',
]);

const CRITICAL_INPUT_TYPE_SET: ReadonlySet<string> = new Set<string>(
  CRITICAL_AUTOSAVE_INPUT_TYPES,
);

const CRITICAL_EVENT_TYPE_SET: ReadonlySet<string> = new Set<string>(
  CRITICAL_AUTOSAVE_EVENT_TYPES,
);

const SECRET_ROOM_EVENT_TYPE_SET: ReadonlySet<string> = new Set<string>(
  SECRET_ROOM_AUTOSAVE_EVENT_TYPES,
);

const LIFECYCLE_TRIGGER_BY_EVENT: Readonly<Record<AutosaveLifecycleEvent, AutosaveFlushTrigger>> =
  Object.freeze({
    pagehide: 'lifecycle_pagehide',
    visibility_hidden: 'lifecycle_visibility_hidden',
    beforeunload: 'lifecycle_beforeunload',
    dispose: 'lifecycle_dispose',
  });

const DECISION_INVALID_STATE: AutosaveDecision = Object.freeze({
  kind: 'noop',
  reason: 'invalid_state',
  isTerminalTransition: false,
});

const DECISION_NOOP: AutosaveDecision = Object.freeze({
  kind: 'noop',
  reason: 'blocked_or_ignored',
  isTerminalTransition: false,
});

const DECISION_DISPOSED: AutosaveDecision = Object.freeze({
  kind: 'noop',
  reason: 'disposed',
  isTerminalTransition: false,
});

const DECISION_TERMINAL_TRANSITION: AutosaveDecision = Object.freeze({
  kind: 'terminal_settle',
  reason: 'terminal_transition',
  isTerminalTransition: true,
});

const DECISION_ALREADY_TERMINAL: AutosaveDecision = Object.freeze({
  kind: 'terminal_settle',
  reason: 'already_terminal',
  isTerminalTransition: false,
});

const DECISION_PHASE_CHANGED: AutosaveDecision = Object.freeze({
  kind: 'immediate',
  reason: 'phase_changed',
  isTerminalTransition: false,
});

const DECISION_FLOOR_CHANGED: AutosaveDecision = Object.freeze({
  kind: 'immediate',
  reason: 'floor_changed',
  isTerminalTransition: false,
});

const DECISION_CRITICAL_INPUT: AutosaveDecision = Object.freeze({
  kind: 'immediate',
  reason: 'critical_input',
  isTerminalTransition: false,
});

const DECISION_BATTLE_STEP: AutosaveDecision = Object.freeze({
  kind: 'immediate',
  reason: 'battle_step',
  isTerminalTransition: false,
});

const DECISION_CRITICAL_EVENT: AutosaveDecision = Object.freeze({
  kind: 'immediate',
  reason: 'critical_event',
  isTerminalTransition: false,
});

const DECISION_EXPLORE_STEP: AutosaveDecision = Object.freeze({
  kind: 'debounced',
  reason: 'explore_step',
  isTerminalTransition: false,
});

interface FlushAttemptResult {
  readonly flushed: boolean;
  readonly writeOk: boolean | null;
  readonly trigger: AutosaveFlushTrigger | null;
}

interface ArmTimerResult extends FlushAttemptResult {
  readonly scheduledTimer: boolean;
}

const NO_FLUSH_RESULT: FlushAttemptResult = Object.freeze({
  flushed: false,
  writeOk: null,
  trigger: null,
});

function resolveLifecycleTrigger(event: unknown): AutosaveFlushTrigger | null {
  if (
    typeof event === 'string' &&
    Object.prototype.hasOwnProperty.call(LIFECYCLE_TRIGGER_BY_EVENT, event)
  ) {
    return LIFECYCLE_TRIGGER_BY_EVENT[event as AutosaveLifecycleEvent];
  }
  return null;
}

function normalizeNonNegativeInt(value: unknown, min: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min) {
    return fallback;
  }
  const floored = Math.floor(value);
  return floored === 0 ? 0 : floored;
}

export function isTerminalRunPhase(phase: RunState['phase'] | undefined): boolean {
  return phase === 'victory' || phase === 'gameover';
}

export function resolveAutosavePolicyConfig(
  config?: AutosavePolicyConfig,
): ResolvedAutosavePolicyConfig {
  const cfg = config != null && typeof config === 'object' ? config : undefined;
  return {
    debounceMs: normalizeNonNegativeInt(cfg?.debounceMs, 0, DEFAULT_AUTOSAVE_POLICY.debounceMs),
    maxDirtySteps: normalizeNonNegativeInt(
      cfg?.maxDirtySteps,
      1,
      DEFAULT_AUTOSAVE_POLICY.maxDirtySteps,
    ),
    maxDirtyMs: normalizeNonNegativeInt(cfg?.maxDirtyMs, 0, DEFAULT_AUTOSAVE_POLICY.maxDirtyMs),
  };
}

function isNoOpEvent(ev: SimEvent | null | undefined): boolean {
  return (
    ev != null &&
    typeof ev === 'object' &&
    (ev.type === 'move_blocked' || ev.type === 'action_ignored')
  );
}

function isCriticalEvent(ev: SimEvent | null | undefined, secretRoomMode: boolean): boolean {
  if (ev == null || typeof ev !== 'object' || typeof ev.type !== 'string') {
    return false;
  }
  if (CRITICAL_EVENT_TYPE_SET.has(ev.type)) {
    return true;
  }
  return secretRoomMode && SECRET_ROOM_EVENT_TYPE_SET.has(ev.type);
}

/**
 * Pure classification of a single simulation step transition for run autosave.
 *
 * Priority order:
 * 1. `noop` (invalid nullish nextState, or blocked/ignored no-op with identical phase & floor)
 * 2. `terminal_settle` (`victory` / `gameover`)
 * 3. `immediate` (phase/floor transitions, critical inputs, battle steps, critical events)
 * 4. `debounced` (ordinary explore steps)
 */
export function classifyAutosaveStep(
  prevState: RunState,
  nextState: RunState,
  input: Input,
): AutosaveDecision {
  if (nextState == null || typeof nextState !== 'object') {
    return DECISION_INVALID_STATE;
  }

  const prevObj = prevState != null && typeof prevState === 'object' ? prevState : null;
  const prevPhase = prevObj?.phase;
  const prevFloor = prevObj?.floor;
  const nextPhase = nextState.phase;
  const nextFloor = nextState.floor;
  const samePhaseAndFloor =
    prevObj !== null && nextPhase === prevPhase && nextFloor === prevFloor;

  const events = Array.isArray(nextState.lastEvents) ? nextState.lastEvents : null;
  const secretRoomMode = nextState.secretRoomMode === true;

  let scannedEvents = false;
  let hasCriticalEvent = false;

  if (samePhaseAndFloor && events !== null && events.length > 0) {
    scannedEvents = true;
    let allNoOp = true;
    for (let i = 0; i < events.length; i += 1) {
      const ev = events[i];
      if (isNoOpEvent(ev)) {
        continue;
      }
      allNoOp = false;
      if (!hasCriticalEvent && isCriticalEvent(ev, secretRoomMode)) {
        hasCriticalEvent = true;
        break;
      }
    }
    if (allNoOp) {
      return DECISION_NOOP;
    }
  }

  if (isTerminalRunPhase(nextPhase)) {
    return isTerminalRunPhase(prevPhase) ? DECISION_ALREADY_TERMINAL : DECISION_TERMINAL_TRANSITION;
  }

  if (nextPhase !== prevPhase) {
    return DECISION_PHASE_CHANGED;
  }

  if (nextFloor !== prevFloor) {
    return DECISION_FLOOR_CHANGED;
  }

  const inputType = input != null && typeof input === 'object' ? input.type : undefined;
  if (typeof inputType === 'string' && CRITICAL_INPUT_TYPE_SET.has(inputType)) {
    return DECISION_CRITICAL_INPUT;
  }

  if (nextPhase === 'battle') {
    return DECISION_BATTLE_STEP;
  }

  if (hasCriticalEvent) {
    return DECISION_CRITICAL_EVENT;
  }

  if (!scannedEvents && events !== null && events.length > 0) {
    for (let i = 0; i < events.length; i += 1) {
      if (isCriticalEvent(events[i], secretRoomMode)) {
        return DECISION_CRITICAL_EVENT;
      }
    }
  }

  return DECISION_EXPLORE_STEP;
}

function isBackstopTrigger(trigger: AutosaveFlushTrigger): boolean {
  return trigger === 'max_dirty_steps_backstop' || trigger === 'max_dirty_ms_backstop';
}

function isLifecycleTrigger(trigger: AutosaveFlushTrigger): boolean {
  return (
    trigger === 'lifecycle_pagehide' ||
    trigger === 'lifecycle_visibility_hidden' ||
    trigger === 'lifecycle_beforeunload' ||
    trigger === 'lifecycle_dispose'
  );
}

export function createAutosaveController(options: AutosaveControllerOptions): AutosaveController {
  const opts: Partial<AutosaveControllerOptions> =
    options != null && typeof options === 'object' ? options : {};
  const resolvedConfig = resolveAutosavePolicyConfig(opts.config);
  let nowFn: (() => number) | null = typeof opts.now === 'function' ? opts.now : () => Date.now();
  let scheduleTimerFn = typeof opts.scheduleTimer === 'function' ? opts.scheduleTimer : null;
  let clearTimerFn = typeof opts.clearTimer === 'function' ? opts.clearTimer : null;
  let persistRunFn = typeof opts.persistRun === 'function' ? opts.persistRun : null;
  let clearTerminalRunFn =
    typeof opts.clearTerminalRun === 'function' ? opts.clearTerminalRun : null;
  let isContinuousMovementActiveFn =
    typeof opts.isContinuousMovementActive === 'function' ? opts.isContinuousMovementActive : null;
  let hasExplicitCanPersist = opts.canPersistRun !== undefined;
  let canPersistRunFn = typeof opts.canPersistRun === 'function' ? opts.canPersistRun : null;

  let disposed = false;
  let dirty = false;
  let dirtySteps = 0;
  let firstDirtyAtMs: number | null = null;
  let latestDirtyState: RunState | null = null;
  let pendingTimerHandle: unknown = null;
  let hasPendingTimer = false;
  let timerGeneration = 0;
  let mutationEpoch = 0;
  let resetEpoch = 0;

  let totalFlushes = 0;
  let backstopFlushes = 0;
  let lifecycleFlushes = 0;
  let lastFlushTrigger: AutosaveFlushTrigger | null = null;

  const safeNow = (): number | null => {
    if (nowFn === null) {
      return null;
    }
    try {
      const value = nowFn();
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return null;
      }
      return value === 0 ? 0 : value;
    } catch {
      return null;
    }
  };

  const safeCanPersistRun = (): boolean => {
    if (!hasExplicitCanPersist) {
      return true;
    }
    if (canPersistRunFn === null) {
      return false;
    }
    try {
      return canPersistRunFn() === true;
    } catch {
      return false;
    }
  };

  const safeIsContinuousMovementActive = (): boolean => {
    if (isContinuousMovementActiveFn === null) {
      return false;
    }
    try {
      return isContinuousMovementActiveFn() === true;
    } catch {
      return false;
    }
  };

  const safeClearTimer = (handle: unknown): void => {
    if (clearTimerFn === null) {
      return;
    }
    try {
      clearTimerFn(handle);
    } catch {
      // Swallow timer cancellation failures so flushes and resets never abort.
    }
  };

  const safePersistRun = (state: RunState, trigger: AutosaveFlushTrigger): boolean => {
    if (persistRunFn === null) {
      return false;
    }
    try {
      return persistRunFn(state, trigger) === true;
    } catch {
      return false;
    }
  };

  const safeClearTerminalRun = (state: RunState, trigger: AutosaveFlushTrigger): boolean => {
    if (clearTerminalRunFn === null) {
      return false;
    }
    try {
      return clearTerminalRunFn(state, trigger) === true;
    } catch {
      return false;
    }
  };

  const clearDirtyState = (): void => {
    dirty = false;
    dirtySteps = 0;
    firstDirtyAtMs = null;
    latestDirtyState = null;
  };

  const syncFirstDirtyAt = (currentNow: number | null): number | null => {
    if (!dirty || currentNow === null) {
      return null;
    }
    if (firstDirtyAtMs === null || currentNow < firstDirtyAtMs) {
      firstDirtyAtMs = currentNow;
      return 0;
    }
    return currentNow - firstDirtyAtMs;
  };

  const cancelPending = (): void => {
    timerGeneration += 1;
    if (!hasPendingTimer) {
      pendingTimerHandle = null;
      return;
    }
    const handle = pendingTimerHandle;
    hasPendingTimer = false;
    pendingTimerHandle = null;
    safeClearTimer(handle);
  };

  const finalizeDispose = (): void => {
    disposed = true;
    mutationEpoch += 1;
    cancelPending();
    clearDirtyState();
    nowFn = null;
    scheduleTimerFn = null;
    clearTimerFn = null;
    persistRunFn = null;
    clearTerminalRunFn = null;
    isContinuousMovementActiveFn = null;
    canPersistRunFn = null;
    hasExplicitCanPersist = true;
  };

  const createDisposedStepOutcome = (): AutosaveStepOutcome => ({
    decision: DECISION_DISPOSED,
    flushed: false,
    writeOk: null,
    trigger: null,
    scheduledTimer: false,
    blockedByGuard: false,
  });

  const recordSuccessfulFlush = (trigger: AutosaveFlushTrigger): void => {
    totalFlushes += 1;
    if (isBackstopTrigger(trigger)) {
      backstopFlushes += 1;
    }
    if (isLifecycleTrigger(trigger)) {
      lifecycleFlushes += 1;
    }
    lastFlushTrigger = trigger;
  };

  const clearTerminalWithEpoch = (state: RunState, trigger: AutosaveFlushTrigger): boolean => {
    mutationEpoch += 1;
    clearDirtyState();
    const capturedResetEpoch = resetEpoch;
    const ok = safeClearTerminalRun(state, trigger);
    if (ok && resetEpoch === capturedResetEpoch) {
      recordSuccessfulFlush(trigger);
    }
    return ok;
  };

  const persistNonTerminal = (
    state: RunState,
    trigger: AutosaveFlushTrigger,
    failureStepIncrement: number,
  ): boolean => {
    const prevDirty = dirty;
    const prevDirtySteps = dirtySteps;
    const prevFirstDirtyAtMs = firstDirtyAtMs;

    mutationEpoch += 1;
    clearDirtyState();

    const capturedMutationEpoch = mutationEpoch;
    const capturedResetEpoch = resetEpoch;
    const ok = safePersistRun(state, trigger);
    if (ok) {
      if (resetEpoch === capturedResetEpoch) {
        recordSuccessfulFlush(trigger);
      }
      return true;
    }

    if (!disposed && mutationEpoch === capturedMutationEpoch) {
      const fallbackNow = prevFirstDirtyAtMs ?? safeNow();
      if (!disposed && mutationEpoch === capturedMutationEpoch) {
        // Preserve accurate dirty awareness when a write fails so a later retry
        // or lifecycle flush can persist the unsaved progress without crashing.
        dirty = true;
        dirtySteps = prevDirty ? Math.max(1, prevDirtySteps + failureStepIncrement) : 1;
        firstDirtyAtMs = fallbackNow;
        latestDirtyState = state;
      }
    }
    return false;
  };

  const onDebounceTimerFired = (
    timerTrigger: 'debounced_timer' | 'movement_stopped',
  ): FlushAttemptResult => {
    if (disposed || !dirty || latestDirtyState === null || !safeCanPersistRun()) {
      return NO_FLUSH_RESULT;
    }
    if (disposed || !dirty || latestDirtyState === null) {
      return NO_FLUSH_RESULT;
    }

    const state = latestDirtyState;
    if (isTerminalRunPhase(state.phase)) {
      const ok = clearTerminalWithEpoch(state, 'terminal_settle');
      return {
        flushed: ok,
        writeOk: ok,
        trigger: 'terminal_settle',
      };
    }

    if (state.phase === 'explore' && safeIsContinuousMovementActive()) {
      if (disposed || !dirty || latestDirtyState === null) {
        return NO_FLUSH_RESULT;
      }
      const freshState = latestDirtyState;
      if (isTerminalRunPhase(freshState.phase)) {
        const ok = clearTerminalWithEpoch(freshState, 'terminal_settle');
        return {
          flushed: ok,
          writeOk: ok,
          trigger: 'terminal_settle',
        };
      }
      const elapsedMs = syncFirstDirtyAt(safeNow());
      if (disposed || !dirty || latestDirtyState === null) {
        return NO_FLUSH_RESULT;
      }
      if (isTerminalRunPhase(latestDirtyState.phase)) {
        const ok = clearTerminalWithEpoch(latestDirtyState, 'terminal_settle');
        return {
          flushed: ok,
          writeOk: ok,
          trigger: 'terminal_settle',
        };
      }
      if (elapsedMs !== null && elapsedMs >= resolvedConfig.maxDirtyMs) {
        const ok = persistNonTerminal(latestDirtyState, 'max_dirty_ms_backstop', 0);
        return {
          flushed: ok,
          writeOk: ok,
          trigger: 'max_dirty_ms_backstop',
        };
      }
      // Otherwise remain dirty and wait for the next step or notifyMovementStopped().
      return NO_FLUSH_RESULT;
    }

    if (disposed || !dirty || latestDirtyState === null) {
      return NO_FLUSH_RESULT;
    }
    const freshState = latestDirtyState;
    if (isTerminalRunPhase(freshState.phase)) {
      const ok = clearTerminalWithEpoch(freshState, 'terminal_settle');
      return {
        flushed: ok,
        writeOk: ok,
        trigger: 'terminal_settle',
      };
    }

    const ok = persistNonTerminal(freshState, timerTrigger, 0);
    return {
      flushed: ok,
      writeOk: ok,
      trigger: timerTrigger,
    };
  };

  const armDebounceTimer = (
    timerTrigger: 'debounced_timer' | 'movement_stopped',
  ): ArmTimerResult => {
    if (disposed) {
      return {
        flushed: false,
        writeOk: null,
        trigger: null,
        scheduledTimer: false,
      };
    }
    cancelPending();
    if (disposed || scheduleTimerFn === null) {
      return {
        flushed: false,
        writeOk: null,
        trigger: null,
        scheduledTimer: false,
      };
    }

    const gen = timerGeneration;
    const localClearTimerFn = clearTimerFn;
    let inScheduleCall = true;
    let fired = false;
    let firedSynchronously = false;
    let syncFlushResult: FlushAttemptResult = NO_FLUSH_RESULT;
    hasPendingTimer = true;
    pendingTimerHandle = null;

    try {
      const handle = scheduleTimerFn(() => {
        if (fired || disposed || gen !== timerGeneration) {
          return;
        }
        fired = true;
        if (inScheduleCall) {
          firedSynchronously = true;
        }
        hasPendingTimer = false;
        pendingTimerHandle = null;
        const result = onDebounceTimerFired(timerTrigger);
        if (inScheduleCall) {
          syncFlushResult = result;
        }
      }, resolvedConfig.debounceMs);

      inScheduleCall = false;
      if (!firedSynchronously && !disposed && gen === timerGeneration && hasPendingTimer) {
        pendingTimerHandle = handle;
        return {
          flushed: false,
          writeOk: null,
          trigger: null,
          scheduledTimer: true,
        };
      }
      if (!firedSynchronously && localClearTimerFn !== null) {
        try {
          localClearTimerFn(handle);
        } catch {
          // Swallow cancellation failures for handles orphaned by re-entrant cancel/reset/dispose.
        }
      }
    } catch {
      inScheduleCall = false;
      if (gen === timerGeneration && !firedSynchronously) {
        timerGeneration += 1;
        hasPendingTimer = false;
        pendingTimerHandle = null;
      }
    }

    if (firedSynchronously) {
      return {
        flushed: syncFlushResult.flushed,
        writeOk: syncFlushResult.writeOk,
        trigger: syncFlushResult.trigger,
        scheduledTimer: false,
      };
    }

    return {
      flushed: false,
      writeOk: null,
      trigger: null,
      scheduledTimer: false,
    };
  };

  const handleStep = (
    prevState: RunState,
    nextState: RunState,
    input: Input,
  ): AutosaveStepOutcome => {
    if (disposed) {
      return createDisposedStepOutcome();
    }

    const decision = classifyAutosaveStep(prevState, nextState, input);

    if (decision.kind === 'noop') {
      return {
        decision,
        flushed: false,
        writeOk: null,
        trigger: null,
        scheduledTimer: false,
        blockedByGuard: false,
      };
    }

    mutationEpoch += 1;

    if (decision.kind === 'terminal_settle') {
      cancelPending();
      clearDirtyState();
      if (disposed) {
        return createDisposedStepOutcome();
      }
      if (!decision.isTerminalTransition) {
        return {
          decision,
          flushed: false,
          writeOk: null,
          trigger: null,
          scheduledTimer: false,
          blockedByGuard: false,
        };
      }
      if (!safeCanPersistRun()) {
        if (disposed) {
          return createDisposedStepOutcome();
        }
        return {
          decision,
          flushed: false,
          writeOk: null,
          trigger: null,
          scheduledTimer: false,
          blockedByGuard: true,
        };
      }
      if (disposed) {
        return createDisposedStepOutcome();
      }
      const ok = clearTerminalWithEpoch(nextState, 'terminal_settle');
      return {
        decision,
        flushed: ok,
        writeOk: ok,
        trigger: 'terminal_settle',
        scheduledTimer: false,
        blockedByGuard: false,
      };
    }

    if (decision.kind === 'immediate') {
      cancelPending();
      if (disposed) {
        return createDisposedStepOutcome();
      }
      if (!safeCanPersistRun()) {
        if (disposed) {
          return createDisposedStepOutcome();
        }
        if (dirty) {
          mutationEpoch += 1;
          latestDirtyState = nextState;
        }
        return {
          decision,
          flushed: false,
          writeOk: null,
          trigger: null,
          scheduledTimer: false,
          blockedByGuard: true,
        };
      }
      if (disposed) {
        return createDisposedStepOutcome();
      }
      const ok = persistNonTerminal(nextState, 'immediate', 1);
      return {
        decision,
        flushed: ok,
        writeOk: ok,
        trigger: 'immediate',
        scheduledTimer: false,
        blockedByGuard: false,
      };
    }

    // decision.kind === 'debounced'
    if (!safeCanPersistRun()) {
      if (disposed) {
        return createDisposedStepOutcome();
      }
      cancelPending();
      if (disposed) {
        return createDisposedStepOutcome();
      }
      if (dirty) {
        mutationEpoch += 1;
        latestDirtyState = nextState;
      }
      return {
        decision,
        flushed: false,
        writeOk: null,
        trigger: null,
        scheduledTimer: false,
        blockedByGuard: true,
      };
    }
    if (disposed) {
      return createDisposedStepOutcome();
    }

    const currentNow = safeNow();
    if (disposed) {
      return createDisposedStepOutcome();
    }
    dirty = true;
    dirtySteps += 1;
    latestDirtyState = nextState;
    const elapsedMs = syncFirstDirtyAt(currentNow);

    if (dirtySteps >= resolvedConfig.maxDirtySteps) {
      cancelPending();
      if (disposed) {
        return createDisposedStepOutcome();
      }
      const ok = persistNonTerminal(nextState, 'max_dirty_steps_backstop', 0);
      return {
        decision,
        flushed: ok,
        writeOk: ok,
        trigger: 'max_dirty_steps_backstop',
        scheduledTimer: false,
        blockedByGuard: false,
      };
    }

    if (elapsedMs !== null && elapsedMs >= resolvedConfig.maxDirtyMs) {
      cancelPending();
      if (disposed) {
        return createDisposedStepOutcome();
      }
      const ok = persistNonTerminal(nextState, 'max_dirty_ms_backstop', 0);
      return {
        decision,
        flushed: ok,
        writeOk: ok,
        trigger: 'max_dirty_ms_backstop',
        scheduledTimer: false,
        blockedByGuard: false,
      };
    }

    const timerOutcome = armDebounceTimer('debounced_timer');
    return {
      decision,
      flushed: timerOutcome.flushed,
      writeOk: timerOutcome.writeOk,
      trigger: timerOutcome.trigger,
      scheduledTimer: timerOutcome.scheduledTimer,
      blockedByGuard: false,
    };
  };

  const notifyMovementStopped = (currentState?: RunState): boolean => {
    if (disposed) {
      return false;
    }

    const providedState =
      currentState != null && typeof currentState === 'object' ? currentState : undefined;

    if (providedState !== undefined && isTerminalRunPhase(providedState.phase)) {
      cancelPending();
      if (disposed || !dirty) {
        return false;
      }
      mutationEpoch += 1;
      clearDirtyState();
      if (!safeCanPersistRun() || disposed) {
        return false;
      }
      return clearTerminalWithEpoch(providedState, 'terminal_settle');
    }

    if (!dirty) {
      return false;
    }

    if (!safeCanPersistRun()) {
      if (disposed) {
        return false;
      }
      cancelPending();
      if (disposed || !dirty) {
        return false;
      }
      if (providedState !== undefined) {
        mutationEpoch += 1;
        latestDirtyState = providedState;
      } else if (latestDirtyState !== null && isTerminalRunPhase(latestDirtyState.phase)) {
        mutationEpoch += 1;
        clearDirtyState();
      }
      return false;
    }

    if (disposed || !dirty) {
      return false;
    }

    const state = providedState ?? latestDirtyState;
    if (state === null) {
      mutationEpoch += 1;
      clearDirtyState();
      return false;
    }
    if (providedState !== undefined) {
      mutationEpoch += 1;
      latestDirtyState = providedState;
    }

    if (isTerminalRunPhase(state.phase)) {
      cancelPending();
      if (disposed || !dirty) {
        return false;
      }
      const freshTerminal = latestDirtyState ?? state;
      if (isTerminalRunPhase(freshTerminal.phase)) {
        return clearTerminalWithEpoch(freshTerminal, 'terminal_settle');
      }
    }

    if (dirtySteps >= resolvedConfig.maxDirtySteps) {
      cancelPending();
      if (disposed || !dirty || latestDirtyState === null) {
        return false;
      }
      const freshStepState = latestDirtyState;
      if (isTerminalRunPhase(freshStepState.phase)) {
        return clearTerminalWithEpoch(freshStepState, 'terminal_settle');
      }
      return persistNonTerminal(freshStepState, 'max_dirty_steps_backstop', 0);
    }

    const elapsedMs = syncFirstDirtyAt(safeNow());
    if (disposed || !dirty || latestDirtyState === null) {
      return false;
    }
    const freshAfterNow = latestDirtyState;
    if (isTerminalRunPhase(freshAfterNow.phase)) {
      cancelPending();
      if (disposed || !dirty || latestDirtyState === null) {
        return false;
      }
      if (isTerminalRunPhase(latestDirtyState.phase)) {
        return clearTerminalWithEpoch(latestDirtyState, 'terminal_settle');
      }
    }
    if (elapsedMs !== null && elapsedMs >= resolvedConfig.maxDirtyMs) {
      cancelPending();
      if (disposed || !dirty || latestDirtyState === null) {
        return false;
      }
      const freshMsState = latestDirtyState;
      if (isTerminalRunPhase(freshMsState.phase)) {
        return clearTerminalWithEpoch(freshMsState, 'terminal_settle');
      }
      return persistNonTerminal(freshMsState, 'max_dirty_ms_backstop', 0);
    }

    if (!hasPendingTimer) {
      const timerOutcome = armDebounceTimer('movement_stopped');
      return timerOutcome.flushed;
    }
    return false;
  };

  const handleLifecycleEvent = (
    event: AutosaveLifecycleEvent,
    currentState?: RunState,
  ): boolean => {
    if (disposed) {
      return false;
    }
    const trigger = resolveLifecycleTrigger(event);
    if (trigger === null) {
      return false;
    }
    const isDispose = event === 'dispose';
    if (isDispose) {
      disposed = true;
    }
    try {
      const providedState =
        currentState != null && typeof currentState === 'object' ? currentState : undefined;
      cancelPending();
      if ((!isDispose && disposed) || !dirty) {
        return false;
      }

      if (!safeCanPersistRun()) {
        if (isDispose || disposed || !dirty) {
          return false;
        }
        if (providedState !== undefined) {
          mutationEpoch += 1;
          if (isTerminalRunPhase(providedState.phase)) {
            clearDirtyState();
          } else {
            latestDirtyState = providedState;
          }
        } else if (latestDirtyState !== null && isTerminalRunPhase(latestDirtyState.phase)) {
          mutationEpoch += 1;
          clearDirtyState();
        }
        return false;
      }

      if ((!isDispose && disposed) || !dirty) {
        return false;
      }

      const state = providedState ?? latestDirtyState;
      if (state === null) {
        mutationEpoch += 1;
        clearDirtyState();
        return false;
      }

      if (isTerminalRunPhase(state.phase)) {
        return clearTerminalWithEpoch(state, trigger);
      }

      return persistNonTerminal(state, trigger, 0);
    } finally {
      if (isDispose) {
        finalizeDispose();
      }
    }
  };

  const flushManual = (currentState: RunState): boolean => {
    if (disposed) {
      return false;
    }
    if (currentState == null || typeof currentState !== 'object') {
      return false;
    }
    cancelPending();
    if (disposed) {
      return false;
    }
    if (!safeCanPersistRun()) {
      if (disposed) {
        return false;
      }
      if (dirty) {
        mutationEpoch += 1;
        if (isTerminalRunPhase(currentState.phase)) {
          clearDirtyState();
        } else {
          latestDirtyState = currentState;
        }
      }
      return false;
    }
    if (disposed) {
      return false;
    }

    if (isTerminalRunPhase(currentState.phase)) {
      return clearTerminalWithEpoch(currentState, 'manual');
    }

    return persistNonTerminal(currentState, 'manual', 0);
  };

  const reset = (): void => {
    mutationEpoch += 1;
    resetEpoch += 1;
    cancelPending();
    clearDirtyState();
    totalFlushes = 0;
    backstopFlushes = 0;
    lifecycleFlushes = 0;
    lastFlushTrigger = null;
  };

  const getSnapshot = (): AutosaveControllerSnapshot => ({
    dirty,
    dirtySteps,
    firstDirtyAtMs,
    hasPendingTimer,
    totalFlushes,
    backstopFlushes,
    lifecycleFlushes,
    lastFlushTrigger,
  });

  return {
    handleStep,
    notifyMovementStopped,
    handleLifecycleEvent,
    flushManual,
    cancelPending,
    reset,
    getSnapshot,
  };
}
