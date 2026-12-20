import v8 from 'node:v8';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import {
  createAutosaveController,
  type AutosaveControllerOptions,
  type AutosaveFlushTrigger,
} from '../src/save/autosave';
import { createRun, type Input, type RunState } from '../src/sim/index';

interface ScheduledTask {
  readonly id: number;
  readonly dueAtMs: number;
  readonly fn: () => void;
  cancelled: boolean;
}

class FakeTimerClock {
  public nowMs: number;
  private nextId = 1;
  private readonly tasks: ScheduledTask[] = [];
  public scheduledCount = 0;
  public cancelledCount = 0;

  constructor(initialMs = 1000) {
    this.nowMs = initialMs;
  }

  public readonly now = (): number => this.nowMs;

  public readonly scheduleTimer = (fn: () => void, delayMs: number): number => {
    const id = this.nextId++;
    this.scheduledCount += 1;
    this.tasks.push({
      id,
      dueAtMs: this.nowMs + Math.max(0, delayMs),
      fn,
      cancelled: false,
    });
    return id;
  };

  public readonly clearTimer = (handle: unknown): void => {
    const task = this.tasks.find((entry) => entry.id === handle && !entry.cancelled);
    if (task !== undefined) {
      task.cancelled = true;
      this.cancelledCount += 1;
    }
  };

  public activeTimerCount(): number {
    return this.tasks.filter((entry) => !entry.cancelled).length;
  }

  public getAllCallbacks(): ReadonlyArray<() => void> {
    return this.tasks.map((entry) => entry.fn);
  }

  public advanceBy(ms: number): void {
    const targetMs = this.nowMs + ms;
    while (true) {
      let nextTask: ScheduledTask | null = null;
      for (const task of this.tasks) {
        if (task.cancelled) {
          continue;
        }
        if (task.dueAtMs <= targetMs) {
          if (
            nextTask === null ||
            task.dueAtMs < nextTask.dueAtMs ||
            (task.dueAtMs === nextTask.dueAtMs && task.id < nextTask.id)
          ) {
            nextTask = task;
          }
        }
      }
      if (nextTask === null) {
        break;
      }
      this.nowMs = nextTask.dueAtMs;
      nextTask.cancelled = true;
      nextTask.fn();
    }
    this.nowMs = targetMs;
  }
}

const BASE_RUN: RunState = createRun(4201, {
  starterParty: [{ speciesId: CONTENT_PACK.species[0]!.id }],
  content: CONTENT_PACK,
});

function makeState(overrides: Partial<RunState> = {}): RunState {
  return {
    ...BASE_RUN,
    ...overrides,
  };
}

function makeExploreMovePair(
  stepNum: number,
  extraNext: Partial<RunState> = {},
): { prev: RunState; next: RunState; input: Input } {
  const prev = makeState({
    phase: 'explore',
    floor: 1,
    tick: stepNum,
    stats: { ...BASE_RUN.stats, stepsTaken: stepNum },
    lastEvents: [],
  });
  const next = makeState({
    phase: 'explore',
    floor: 1,
    tick: stepNum + 1,
    stats: { ...BASE_RUN.stats, stepsTaken: stepNum + 1 },
    lastEvents: [
      {
        type: 'moved',
        dir: 'right',
        from: { x: stepNum, y: 1 },
        to: { x: stepNum + 1, y: 1 },
        floor: 1,
      },
    ],
    ...extraNext,
  });
  return { prev, next, input: { type: 'move', dir: 'right' } };
}

function createHarness(
  options: {
    initialNowMs?: number;
    continuousMovement?: boolean;
    canPersist?: boolean;
    persistReturn?: boolean;
    clearReturn?: boolean;
    persistImpl?: (state: RunState, trigger: AutosaveFlushTrigger) => boolean;
    clearImpl?: (state: RunState, trigger: AutosaveFlushTrigger) => boolean;
    canPersistImpl?: () => boolean;
    clearTimerImpl?: (handle: unknown) => void;
  } = {},
) {
  const clock = new FakeTimerClock(options.initialNowMs ?? 1000);
  const persisted: Array<{ state: RunState; trigger: AutosaveFlushTrigger }> = [];
  const cleared: Array<{ state: RunState; trigger: AutosaveFlushTrigger }> = [];

  let continuous = options.continuousMovement ?? false;
  let canPersist = options.canPersist ?? true;
  let persistReturn = options.persistReturn ?? true;
  let clearReturn = options.clearReturn ?? true;

  const ctrlOpts: AutosaveControllerOptions = {
    now: clock.now,
    scheduleTimer: clock.scheduleTimer,
    clearTimer: (handle) => {
      if (options.clearTimerImpl !== undefined) {
        options.clearTimerImpl(handle);
        return;
      }
      clock.clearTimer(handle);
    },
    persistRun: (state, trigger) => {
      persisted.push({ state, trigger });
      if (options.persistImpl !== undefined) {
        return options.persistImpl(state, trigger);
      }
      return persistReturn;
    },
    clearTerminalRun: (state, trigger) => {
      cleared.push({ state, trigger });
      if (options.clearImpl !== undefined) {
        return options.clearImpl(state, trigger);
      }
      return clearReturn;
    },
    isContinuousMovementActive: () => continuous,
    canPersistRun: () => {
      if (options.canPersistImpl !== undefined) {
        return options.canPersistImpl();
      }
      return canPersist;
    },
  };

  return {
    clock,
    persisted,
    cleared,
    setContinuousMovement: (active: boolean) => {
      continuous = active;
    },
    setCanPersist: (allowed: boolean) => {
      canPersist = allowed;
    },
    setPersistReturn: (ok: boolean) => {
      persistReturn = ok;
    },
    setClearReturn: (ok: boolean) => {
      clearReturn = ok;
    },
    controller: createAutosaveController(ctrlOpts),
  };
}

function runExposedGc(): (() => void) | null {
  try {
    v8.setFlagsFromString('--expose-gc');
    const gcFn = vm.runInNewContext('gc') as unknown;
    return typeof gcFn === 'function' ? (gcFn as () => void) : null;
  } catch {
    return null;
  }
}

describe('R155-6: autosave controller post-dispose latch, state release & timer leak prevention', () => {
  it('clears dirty state, cancels timers, and blocks trailing re-arm/writes after dispose when persistRun returns false', () => {
    const h = createHarness({ persistReturn: false });
    const s1 = makeExploreMovePair(0);
    const s2 = makeExploreMovePair(1);

    h.controller.handleStep(s1.prev, s1.next, s1.input);
    expect(h.clock.activeTimerCount()).toBe(1);
    expect(h.controller.getSnapshot().dirty).toBe(true);

    const scheduledBeforeDispose = h.clock.scheduledCount;
    expect(h.controller.handleLifecycleEvent('dispose', s2.next)).toBe(false);

    // Best-effort final flush attempted once, then controller is cleanly disposed
    expect(h.persisted).toHaveLength(1);
    expect(h.persisted[0]).toEqual({ state: s2.next, trigger: 'lifecycle_dispose' });
    expect(h.clock.activeTimerCount()).toBe(0);
    expect(h.controller.getSnapshot()).toEqual({
      dirty: false,
      dirtySteps: 0,
      firstDirtyAtMs: null,
      hasPendingTimer: false,
      totalFlushes: 0,
      backstopFlushes: 0,
      lifecycleFlushes: 0,
      lastFlushTrigger: null,
    });

    // Even if storage recovers after dispose, ALL trailing calls MUST no-op with 0 timers & 0 writes
    h.setPersistReturn(true);
    expect(h.controller.notifyMovementStopped(s2.next)).toBe(false);
    expect(h.controller.notifyMovementStopped()).toBe(false);

    const trailingExplore = h.controller.handleStep(s2.prev, s2.next, s2.input);
    expect(trailingExplore).toEqual({
      decision: { kind: 'noop', reason: 'disposed', isTerminalTransition: false },
      flushed: false,
      writeOk: null,
      trigger: null,
      scheduledTimer: false,
      blockedByGuard: false,
    });

    const battleState = makeState({ phase: 'battle', floor: 1, tick: 99 });
    const trailingImmediate = h.controller.handleStep(s2.next, battleState, {
      type: 'move',
      dir: 'right',
    });
    expect(trailingImmediate.decision.kind).toBe('noop');
    expect(trailingImmediate.flushed).toBe(false);
    expect(trailingImmediate.scheduledTimer).toBe(false);

    const gameoverState = makeState({ phase: 'gameover', floor: 1, tick: 100 });
    const trailingTerminal = h.controller.handleStep(battleState, gameoverState, { type: 'wait' });
    expect(trailingTerminal.decision.kind).toBe('noop');
    expect(trailingTerminal.flushed).toBe(false);

    expect(h.controller.handleLifecycleEvent('pagehide', s2.next)).toBe(false);
    expect(h.controller.handleLifecycleEvent('visibility_hidden', s2.next)).toBe(false);
    expect(h.controller.handleLifecycleEvent('beforeunload', s2.next)).toBe(false);
    expect(h.controller.handleLifecycleEvent('dispose', s2.next)).toBe(false);
    expect(h.controller.flushManual(s2.next)).toBe(false);
    expect(h.controller.flushManual(gameoverState)).toBe(false);

    h.clock.advanceBy(10_000);

    expect(h.clock.scheduledCount).toBe(scheduledBeforeDispose);
    expect(h.clock.activeTimerCount()).toBe(0);
    expect(h.persisted).toHaveLength(1);
    expect(h.cleared).toHaveLength(0);
    expect(h.controller.getSnapshot()).toEqual({
      dirty: false,
      dirtySteps: 0,
      firstDirtyAtMs: null,
      hasPendingTimer: false,
      totalFlushes: 0,
      backstopFlushes: 0,
      lifecycleFlushes: 0,
      lastFlushTrigger: null,
    });
  });

  it('clears dirty state and latches disposed when canPersistRun returns false or throws during dispose', () => {
    // 1. canPersistRun returns false at dispose
    {
      const h = createHarness({ canPersist: true });
      const s1 = makeExploreMovePair(0);
      const s2 = makeExploreMovePair(1);
      h.controller.handleStep(s1.prev, s1.next, s1.input);
      expect(h.clock.activeTimerCount()).toBe(1);

      h.setCanPersist(false);
      const scheduledBeforeDispose = h.clock.scheduledCount;
      expect(h.controller.handleLifecycleEvent('dispose', s2.next)).toBe(false);
      expect(h.persisted).toHaveLength(0);
      expect(h.clock.activeTimerCount()).toBe(0);
      expect(h.controller.getSnapshot()).toEqual({
        dirty: false,
        dirtySteps: 0,
        firstDirtyAtMs: null,
        hasPendingTimer: false,
        totalFlushes: 0,
        backstopFlushes: 0,
        lifecycleFlushes: 0,
        lastFlushTrigger: null,
      });

      // Re-enabling canPersist after dispose must NOT re-arm timers or flush
      h.setCanPersist(true);
      expect(h.controller.notifyMovementStopped(s2.next)).toBe(false);
      expect(h.controller.handleStep(s2.prev, s2.next, s2.input).scheduledTimer).toBe(false);
      expect(h.controller.handleLifecycleEvent('pagehide', s2.next)).toBe(false);
      expect(h.controller.flushManual(s2.next)).toBe(false);
      h.clock.advanceBy(5000);
      expect(h.clock.scheduledCount).toBe(scheduledBeforeDispose);
      expect(h.clock.activeTimerCount()).toBe(0);
      expect(h.persisted).toHaveLength(0);
    }

    // 2. canPersistRun throws at dispose
    {
      let shouldThrowGuard = false;
      const h = createHarness({
        canPersistImpl: () => {
          if (shouldThrowGuard) {
            throw new Error('guard failure during teardown');
          }
          return true;
        },
      });
      const s1 = makeExploreMovePair(0);
      const s2 = makeExploreMovePair(1);
      h.controller.handleStep(s1.prev, s1.next, s1.input);
      expect(h.clock.activeTimerCount()).toBe(1);

      shouldThrowGuard = true;
      const scheduledBeforeDispose = h.clock.scheduledCount;
      expect(h.controller.handleLifecycleEvent('dispose', s2.next)).toBe(false);
      expect(h.clock.activeTimerCount()).toBe(0);
      expect(h.controller.getSnapshot().dirty).toBe(false);
      expect(h.controller.getSnapshot().hasPendingTimer).toBe(false);

      shouldThrowGuard = false;
      expect(h.controller.notifyMovementStopped(s2.next)).toBe(false);
      expect(h.controller.handleStep(s2.prev, s2.next, s2.input).scheduledTimer).toBe(false);
      expect(h.controller.handleLifecycleEvent('pagehide', s2.next)).toBe(false);
      expect(h.clock.scheduledCount).toBe(scheduledBeforeDispose);
      expect(h.persisted).toHaveLength(0);
    }
  });

  it('clears dirty state and latches disposed when persistRun or clearTerminalRun throws during dispose', () => {
    // 1. persistRun throws during dispose
    {
      let shouldThrowPersist = true;
      const h = createHarness({
        persistImpl: () => {
          if (shouldThrowPersist) {
            throw new Error('QuotaExceededError');
          }
          return true;
        },
      });
      const s1 = makeExploreMovePair(0);
      const s2 = makeExploreMovePair(1);
      h.controller.handleStep(s1.prev, s1.next, s1.input);
      const scheduledBeforeDispose = h.clock.scheduledCount;

      expect(() => h.controller.handleLifecycleEvent('dispose', s2.next)).not.toThrow();
      expect(h.persisted).toHaveLength(1);
      expect(h.clock.activeTimerCount()).toBe(0);
      expect(h.controller.getSnapshot()).toEqual({
        dirty: false,
        dirtySteps: 0,
        firstDirtyAtMs: null,
        hasPendingTimer: false,
        totalFlushes: 0,
        backstopFlushes: 0,
        lifecycleFlushes: 0,
        lastFlushTrigger: null,
      });

      shouldThrowPersist = false;
      expect(h.controller.notifyMovementStopped(s2.next)).toBe(false);
      expect(h.controller.handleStep(s2.prev, s2.next, s2.input).scheduledTimer).toBe(false);
      expect(h.controller.handleLifecycleEvent('pagehide', s2.next)).toBe(false);
      expect(h.controller.flushManual(s2.next)).toBe(false);
      expect(h.clock.scheduledCount).toBe(scheduledBeforeDispose);
      expect(h.persisted).toHaveLength(1);
    }

    // 2. clearTerminalRun throws during dispose with terminal state
    {
      const h = createHarness({
        clearImpl: () => {
          throw new Error('TerminalClearFailed');
        },
      });
      const s1 = makeExploreMovePair(0);
      const victoryState = makeState({ phase: 'victory', floor: 5 });
      h.controller.handleStep(s1.prev, s1.next, s1.input);
      const scheduledBeforeDispose = h.clock.scheduledCount;

      expect(h.controller.handleLifecycleEvent('dispose', victoryState)).toBe(false);
      expect(h.cleared).toHaveLength(1);
      expect(h.clock.activeTimerCount()).toBe(0);
      expect(h.controller.getSnapshot().dirty).toBe(false);

      expect(h.controller.notifyMovementStopped(s1.next)).toBe(false);
      expect(h.controller.handleStep(s1.prev, s1.next, s1.input).scheduledTimer).toBe(false);
      expect(h.clock.scheduledCount).toBe(scheduledBeforeDispose);
      expect(h.persisted).toHaveLength(0);
      expect(h.cleared).toHaveLength(1);
    }
  });

  it('preserves normal successful dispose flush return value true, latches disposed, and does not revive on reset()', () => {
    // 1. Dirty dispose succeeding
    {
      const h = createHarness({ persistReturn: true });
      const s1 = makeExploreMovePair(0);
      const s2 = makeExploreMovePair(1);
      h.controller.handleStep(s1.prev, s1.next, s1.input);
      const scheduledBeforeDispose = h.clock.scheduledCount;

      expect(h.controller.handleLifecycleEvent('dispose', s2.next)).toBe(true);
      expect(h.persisted).toEqual([{ state: s2.next, trigger: 'lifecycle_dispose' }]);
      expect(h.clock.activeTimerCount()).toBe(0);
      expect(h.controller.getSnapshot()).toEqual({
        dirty: false,
        dirtySteps: 0,
        firstDirtyAtMs: null,
        hasPendingTimer: false,
        totalFlushes: 1,
        backstopFlushes: 0,
        lifecycleFlushes: 1,
        lastFlushTrigger: 'lifecycle_dispose',
      });

      // Trailing calls after successful dispose are all strict no-ops
      expect(h.controller.notifyMovementStopped(s2.next)).toBe(false);
      expect(h.controller.handleStep(s2.prev, s2.next, s2.input).decision.reason).toBe('disposed');
      expect(h.controller.handleLifecycleEvent('pagehide', s2.next)).toBe(false);
      expect(h.controller.flushManual(s2.next)).toBe(false);

      // Even reset() clears telemetry safely without un-disposing the controller
      expect(() => h.controller.reset()).not.toThrow();
      expect(h.controller.getSnapshot().totalFlushes).toBe(0);
      expect(h.controller.handleStep(s2.prev, s2.next, s2.input).scheduledTimer).toBe(false);
      expect(h.controller.flushManual(s2.next)).toBe(false);
      expect(h.clock.scheduledCount).toBe(scheduledBeforeDispose);
      expect(h.persisted).toHaveLength(1);
    }

    // 2. Clean dispose returns false with 0 writes and still latches disposed
    {
      const h = createHarness({ persistReturn: true });
      const s1 = makeExploreMovePair(0);
      expect(h.controller.handleLifecycleEvent('dispose', BASE_RUN)).toBe(false);
      expect(h.persisted).toHaveLength(0);

      const postDisposeStep = h.controller.handleStep(s1.prev, s1.next, s1.input);
      expect(postDisposeStep.decision.kind).toBe('noop');
      expect(postDisposeStep.scheduledTimer).toBe(false);
      expect(h.controller.notifyMovementStopped(s1.next)).toBe(false);
      expect(h.controller.flushManual(s1.next)).toBe(false);
      expect(h.clock.scheduledCount).toBe(0);
      expect(h.persisted).toHaveLength(0);
    }
  });

  it('keeps non-dispose lifecycle retry behavior 100% intact before dispose', () => {
    const h = createHarness({ persistReturn: false });
    const s1 = makeExploreMovePair(0);
    h.controller.handleStep(s1.prev, s1.next, s1.input);

    // Failed pagehide BEFORE dispose preserves dirty awareness for later retry
    expect(h.controller.handleLifecycleEvent('pagehide')).toBe(false);
    expect(h.controller.getSnapshot().dirty).toBe(true);
    expect(h.clock.activeTimerCount()).toBe(0);

    // Storage recovers -> visibility_hidden succeeds
    h.setPersistReturn(true);
    expect(h.controller.handleLifecycleEvent('visibility_hidden')).toBe(true);
    expect(h.persisted).toHaveLength(2);
    expect(h.persisted[1]).toEqual({ state: s1.next, trigger: 'lifecycle_visibility_hidden' });
    expect(h.controller.getSnapshot().dirty).toBe(false);

    // Controller still works for subsequent steps until dispose
    const s2 = makeExploreMovePair(1);
    expect(h.controller.handleStep(s2.prev, s2.next, s2.input).scheduledTimer).toBe(true);
    expect(h.clock.activeTimerCount()).toBe(1);
  });

  it('makes any late-firing timer callback after dispose a strict no-op (even if clearTimer threw or host raced)', () => {
    for (const persistAtDispose of [true, false]) {
      const canPersistSpy = vi.fn(() => true);
      const movementSpy = vi.fn(() => false);
      const persistSpy = vi.fn(() => persistAtDispose);
      const clearSpy = vi.fn(() => true);
      const clock = new FakeTimerClock(1000);

      const ctrl = createAutosaveController({
        now: clock.now,
        scheduleTimer: clock.scheduleTimer,
        clearTimer: () => {
          throw new Error('clearTimer failure during teardown');
        },
        persistRun: persistSpy,
        clearTerminalRun: clearSpy,
        isContinuousMovementActive: movementSpy,
        canPersistRun: canPersistSpy,
      });

      const s1 = makeExploreMovePair(0);
      ctrl.handleStep(s1.prev, s1.next, s1.input);
      expect(clock.getAllCallbacks()).toHaveLength(1);

      expect(ctrl.handleLifecycleEvent('dispose', s1.next)).toBe(persistAtDispose);

      const persistCallsAtDispose = persistSpy.mock.calls.length;
      const canPersistCallsAtDispose = canPersistSpy.mock.calls.length;
      const movementCallsAtDispose = movementSpy.mock.calls.length;

      // Simulate host timer firing late after dispose (e.g. clearTimer failed or race)
      persistSpy.mockImplementation(() => true);
      clock.advanceBy(1000);
      for (const cb of clock.getAllCallbacks()) {
        expect(() => cb()).not.toThrow();
      }

      expect(persistSpy.mock.calls.length).toBe(persistCallsAtDispose);
      expect(canPersistSpy.mock.calls.length).toBe(canPersistCallsAtDispose);
      expect(movementSpy.mock.calls.length).toBe(movementCallsAtDispose);
      expect(clearSpy).not.toHaveBeenCalled();
      expect(ctrl.getSnapshot().dirty).toBe(false);
      expect(ctrl.getSnapshot().hasPendingTimer).toBe(false);
    }
  });

  it('guards against re-entrant dispose inside persistRun, scheduleTimer, now(), and throwing Proxy state', () => {
    // 1. Re-entrant calls inside persistRun during dispose cannot double-flush or arm timers
    {
      let ctrl!: ReturnType<typeof createAutosaveController>;
      const clock = new FakeTimerClock(1000);
      const s1 = makeExploreMovePair(0);
      const s2 = makeExploreMovePair(1);
      const persisted: Array<{ state: RunState; trigger: AutosaveFlushTrigger }> = [];
      let attemptedReentry = false;

      ctrl = createAutosaveController({
        now: clock.now,
        scheduleTimer: clock.scheduleTimer,
        clearTimer: clock.clearTimer,
        persistRun: (state, trigger) => {
          persisted.push({ state, trigger });
          // Attempt re-entrant mutations once during dispose (bounded so BEFORE-RED fails cleanly)
          if (!attemptedReentry) {
            attemptedReentry = true;
            ctrl.handleStep(s2.prev, s2.next, s2.input);
            ctrl.notifyMovementStopped(s2.next);
            ctrl.handleLifecycleEvent('dispose', s2.next);
            ctrl.flushManual(s2.next);
          }
          return false;
        },
        clearTerminalRun: () => true,
      });

      ctrl.handleStep(s1.prev, s1.next, s1.input);
      const scheduledBefore = clock.scheduledCount;
      expect(ctrl.handleLifecycleEvent('dispose', s1.next)).toBe(false);
      expect(persisted).toHaveLength(1);
      expect(clock.scheduledCount).toBe(scheduledBefore);
      expect(clock.activeTimerCount()).toBe(0);
      expect(ctrl.getSnapshot().dirty).toBe(false);
    }

    // 2. Re-entrant dispose inside scheduleTimer cancels the orphaned host handle immediately
    {
      let ctrl!: ReturnType<typeof createAutosaveController>;
      const clock = new FakeTimerClock(1000);
      const s1 = makeExploreMovePair(0);
      let triggerDisposeOnSchedule = true;

      ctrl = createAutosaveController({
        now: clock.now,
        scheduleTimer: (fn, delayMs) => {
          const handle = clock.scheduleTimer(fn, delayMs);
          if (triggerDisposeOnSchedule) {
            triggerDisposeOnSchedule = false;
            ctrl.handleLifecycleEvent('dispose');
          }
          return handle;
        },
        clearTimer: clock.clearTimer,
        persistRun: () => false,
        clearTerminalRun: () => true,
      });

      const outcome = ctrl.handleStep(s1.prev, s1.next, s1.input);
      expect(outcome.scheduledTimer).toBe(false);
      expect(clock.activeTimerCount()).toBe(0);
      expect(ctrl.getSnapshot().hasPendingTimer).toBe(false);
      expect(ctrl.getSnapshot().dirty).toBe(false);
    }

    // 3. Re-entrant dispose inside now() during handleStep does not re-dirty or schedule a timer
    {
      let ctrl!: ReturnType<typeof createAutosaveController>;
      const clock = new FakeTimerClock(1000);
      const s1 = makeExploreMovePair(0);
      let disposeInNow = true;

      ctrl = createAutosaveController({
        now: () => {
          if (disposeInNow) {
            disposeInNow = false;
            ctrl.handleLifecycleEvent('dispose');
          }
          return clock.nowMs;
        },
        scheduleTimer: clock.scheduleTimer,
        clearTimer: clock.clearTimer,
        persistRun: () => true,
        clearTerminalRun: () => true,
      });

      const outcome = ctrl.handleStep(s1.prev, s1.next, s1.input);
      expect(outcome.decision.reason).toBe('disposed');
      expect(outcome.scheduledTimer).toBe(false);
      expect(clock.activeTimerCount()).toBe(0);
      expect(ctrl.getSnapshot().dirty).toBe(false);
    }

    // 4. Revoked Proxy currentState during dispose fails closed without throwing and still runs finally cleanup (R155-6 + R158-1)
    {
      const h = createHarness({ persistReturn: true });
      const s1 = makeExploreMovePair(0);
      h.controller.handleStep(s1.prev, s1.next, s1.input);
      expect(h.clock.activeTimerCount()).toBe(1);

      const { proxy, revoke } = Proxy.revocable(makeState({ tick: 77 }), {});
      revoke();

      expect(() => h.controller.handleLifecycleEvent('dispose', proxy)).not.toThrow();
      expect(h.clock.activeTimerCount()).toBe(0);
      expect(h.controller.getSnapshot()).toEqual({
        dirty: false,
        dirtySteps: 0,
        firstDirtyAtMs: null,
        hasPendingTimer: false,
        totalFlushes: 0,
        backstopFlushes: 0,
        lifecycleFlushes: 0,
        lastFlushTrigger: null,
      });

      // Controller is permanently latched disposed even when currentState was a revoked Proxy
      expect(h.controller.notifyMovementStopped(s1.next)).toBe(false);
      expect(h.controller.handleStep(s1.prev, s1.next, s1.input).decision.reason).toBe('disposed');
      expect(h.clock.activeTimerCount()).toBe(0);
    }
  });

  it('releases retained RunState references from closure memory on failed dispose (WeakRef + non-emission check)', async () => {
    const gc = runExposedGc();
    const clock = new FakeTimerClock(1000);
    let persistCalls = 0;

    // Keep controller strongly alive for the entire test to prove closure does NOT retain RunState
    const controller = createAutosaveController({
      now: clock.now,
      scheduleTimer: clock.scheduleTimer,
      clearTimer: clock.clearTimer,
      persistRun: () => {
        persistCalls += 1;
        return false; // fail at dispose to reproduce R155-6 retention bug
      },
      clearTerminalRun: () => false,
    });

    const createAndDisposeState = (): WeakRef<RunState> => {
      const s1 = makeExploreMovePair(0);
      const s2: RunState = {
        ...makeExploreMovePair(1).next,
        // Attach an extra distinct object graph payload on this RunState instance
        lastEvents: [
          {
            type: 'moved',
            dir: 'right',
            from: { x: 1, y: 1 },
            to: { x: 2, y: 1 },
            floor: 1,
          },
        ],
      };
      const ref = new WeakRef(s2);
      controller.handleStep(s1.prev, s2, s1.input);
      expect(controller.handleLifecycleEvent('dispose', s2)).toBe(false);
      return ref;
    };

    const stateRef = createAndDisposeState();
    expect(persistCalls).toBe(1);
    expect(controller.getSnapshot().dirty).toBe(false);
    expect(clock.activeTimerCount()).toBe(0);

    // Behavioral check: no subsequent call can resurrect or emit the disposed state
    expect(controller.notifyMovementStopped()).toBe(false);
    expect(controller.handleLifecycleEvent('pagehide')).toBe(false);
    clock.advanceBy(10_000);
    expect(persistCalls).toBe(1);

    // Real GC WeakRef check proving latestDirtyState was released even while controller stays live.
    // Yield a macrotask first so V8 clears ECMAScript WeakRef KeepDuringJob objects before GC.
    if (gc !== null) {
      for (let i = 0; i < 5; i += 1) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        gc();
        if (stateRef.deref() === undefined) {
          break;
        }
      }
      expect(stateRef.deref() === undefined).toBe(true);
    }

    // Same WeakRef release proof when canPersistRun() returns false during dispose
    {
      let allowPersist = true;
      const clock2 = new FakeTimerClock(2000);
      const controller2 = createAutosaveController({
        now: clock2.now,
        scheduleTimer: clock2.scheduleTimer,
        clearTimer: clock2.clearTimer,
        persistRun: () => true,
        clearTerminalRun: () => true,
        canPersistRun: () => allowPersist,
      });

      const createAndDisposeBlocked = (): WeakRef<RunState> => {
        const s1 = makeExploreMovePair(0);
        const s2: RunState = { ...makeExploreMovePair(1).next, tick: 321 };
        const ref = new WeakRef(s2);
        controller2.handleStep(s1.prev, s2, s1.input);
        allowPersist = false;
        expect(controller2.handleLifecycleEvent('dispose', s2)).toBe(false);
        return ref;
      };

      const blockedRef = createAndDisposeBlocked();
      expect(controller2.getSnapshot().dirty).toBe(false);
      expect(clock2.activeTimerCount()).toBe(0);

      if (gc !== null) {
        for (let i = 0; i < 5; i += 1) {
          await new Promise<void>((resolve) => setImmediate(resolve));
          gc();
          if (blockedRef.deref() === undefined) {
            break;
          }
        }
        expect(blockedRef.deref() === undefined).toBe(true);
      }
    }
  });
});
