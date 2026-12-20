import v8 from 'node:v8';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import {
  DEFAULT_AUTOSAVE_POLICY,
  classifyAutosaveStep,
  createAutosaveController,
  resolveAutosavePolicyConfig,
  type AutosaveControllerOptions,
  type AutosaveFlushTrigger,
  type AutosavePolicyConfig,
} from '../src/save/autosave';
import { META_HASH_HEX_REGEX, computeBackupChecksum } from '../src/save/chronicle';
import {
  compareChronicleNewestFirst,
  type RunChronicleEntry,
} from '../src/save/chronicleCore';
import { createDefaultMetaProgress } from '../src/save/progression';
import {
  computeMetaHash,
  computePreRunBaselineHash,
  type MetaHashInput,
  type RunPreRunBaseline,
} from '../src/save/storage';
import { createRun, type Input, type RunState, type SimEvent } from '../src/sim/index';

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

const BASE_RUN: RunState = createRun(15801, {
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

function makeRevokedProxy<T extends object = Record<string, unknown>>(target?: T): T {
  const { proxy, revoke } = Proxy.revocable((target ?? {}) as T, {});
  revoke();
  return proxy;
}

function makeThrowingGetterObject(prop: string): Record<string, unknown> {
  const obj: Record<string, unknown> = {};
  Object.defineProperty(obj, prop, {
    enumerable: true,
    configurable: true,
    get() {
      throw new Error(`boom_getter_${prop}`);
    },
  });
  return obj;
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

function makeValidChronicleEntry(
  runNumber: number,
  overrides: Partial<RunChronicleEntry> = {},
): RunChronicleEntry {
  return {
    runNumber,
    seed: 15800 + runNumber,
    difficulty: 'standard',
    outcome: 'victory',
    maxFloor: 3,
    turns: 20,
    defeatedCount: 4,
    bondedCount: 1,
    partySpeciesIds: ['echo_eave'],
    relicIds: [CONTENT_PACK.relics[0]!.id],
    recordedOrder: runNumber,
    ...overrides,
  };
}

describe('R158-1: src/save/autosave.ts revoked Proxy, throwing getter, teardown & sparse-array DoS hardening', () => {
  it('onDebounceTimerFired fails closed without throwing on revoked latestDirtyState, clears dirty flag, and releases retained state', async () => {
    const clock = new FakeTimerClock(1000);
    const persistSpy = vi.fn(() => true);
    const clearSpy = vi.fn(() => true);
    const controller = createAutosaveController({
      now: clock.now,
      scheduleTimer: clock.scheduleTimer,
      clearTimer: clock.clearTimer,
      persistRun: persistSpy,
      clearTerminalRun: clearSpy,
    });

    const armRevokeAndFire = (): WeakRef<RunState> => {
      const pair = makeExploreMovePair(0);
      const revocable = Proxy.revocable(pair.next, {});
      const ref = new WeakRef(revocable.proxy);

      const outcome = controller.handleStep(pair.prev, revocable.proxy, pair.input);
      expect(outcome.decision.kind).toBe('debounced');
      expect(outcome.scheduledTimer).toBe(true);
      expect(controller.getSnapshot().dirty).toBe(true);

      // Revoke Proxy before debounce timer fires
      revocable.revoke();

      expect(() => clock.advanceBy(DEFAULT_AUTOSAVE_POLICY.debounceMs)).not.toThrow();
      return ref;
    };

    const weakState = armRevokeAndFire();
    expect(persistSpy).not.toHaveBeenCalled();
    expect(clearSpy).not.toHaveBeenCalled();
    expect(controller.getSnapshot()).toEqual({
      dirty: false,
      dirtySteps: 0,
      firstDirtyAtMs: null,
      hasPendingTimer: false,
      totalFlushes: 0,
      backstopFlushes: 0,
      lifecycleFlushes: 0,
      lastFlushTrigger: null,
    });

    // Subsequent lifecycle flush must perform zero writes because latestDirtyState was cleared
    expect(() => controller.handleLifecycleEvent('pagehide')).not.toThrow();
    expect(persistSpy).not.toHaveBeenCalled();
    expect(clearSpy).not.toHaveBeenCalled();

    const gcFn = runExposedGc();
    if (gcFn !== null) {
      for (let i = 0; i < 6; i += 1) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        gcFn();
        if (weakState.deref() === undefined) {
          break;
        }
      }
      expect(weakState.deref() === undefined).toBe(true);
    }
  });

  it('onDebounceTimerFired fails closed when latestDirtyState throws from phase getter or revokes mid-callback (continuous movement / now)', () => {
    // 1. Throwing phase getter activated after handleStep
    {
      const clock = new FakeTimerClock(1000);
      const persistSpy = vi.fn(() => true);
      const controller = createAutosaveController({
        now: clock.now,
        scheduleTimer: clock.scheduleTimer,
        clearTimer: clock.clearTimer,
        persistRun: persistSpy,
        clearTerminalRun: vi.fn(() => true),
      });

      const pair = makeExploreMovePair(0);
      let shouldThrowPhase = false;
      const hostileState = { ...pair.next };
      Object.defineProperty(hostileState, 'phase', {
        enumerable: true,
        configurable: true,
        get() {
          if (shouldThrowPhase) {
            throw new Error('phase_getter_boom');
          }
          return 'explore';
        },
      });

      controller.handleStep(pair.prev, hostileState as RunState, pair.input);
      expect(controller.getSnapshot().dirty).toBe(true);
      shouldThrowPhase = true;

      expect(() => clock.advanceBy(DEFAULT_AUTOSAVE_POLICY.debounceMs)).not.toThrow();
      expect(persistSpy).not.toHaveBeenCalled();
      expect(controller.getSnapshot().dirty).toBe(false);
    }

    // 2. Proxy revoked during isContinuousMovementActive callback
    {
      const clock = new FakeTimerClock(1000);
      const persistSpy = vi.fn(() => true);
      const pair = makeExploreMovePair(0);
      const { proxy, revoke } = Proxy.revocable(pair.next, {});

      const controller = createAutosaveController({
        now: clock.now,
        scheduleTimer: clock.scheduleTimer,
        clearTimer: clock.clearTimer,
        persistRun: persistSpy,
        clearTerminalRun: vi.fn(() => true),
        isContinuousMovementActive: () => {
          revoke();
          return true;
        },
      });

      controller.handleStep(pair.prev, proxy, pair.input);
      expect(() => clock.advanceBy(DEFAULT_AUTOSAVE_POLICY.debounceMs)).not.toThrow();
      expect(persistSpy).not.toHaveBeenCalled();
      expect(controller.getSnapshot().dirty).toBe(false);
    }
  });

  it('handleLifecycleEvent(dispose) never throws on revoked/throwing currentState or latestDirtyState and always finalizes disposal', () => {
    // 1. Revoked latestDirtyState with handleLifecycleEvent('dispose')
    {
      const clock = new FakeTimerClock(1000);
      const persistSpy = vi.fn(() => true);
      const clearSpy = vi.fn(() => true);
      const controller = createAutosaveController({
        now: clock.now,
        scheduleTimer: clock.scheduleTimer,
        clearTimer: clock.clearTimer,
        persistRun: persistSpy,
        clearTerminalRun: clearSpy,
      });

      const pair = makeExploreMovePair(0);
      const { proxy, revoke } = Proxy.revocable(pair.next, {});
      controller.handleStep(pair.prev, proxy, pair.input);
      revoke();

      let result = true;
      expect(() => {
        result = controller.handleLifecycleEvent('dispose');
      }).not.toThrow();
      expect(result).toBe(false);
      expect(persistSpy).not.toHaveBeenCalled();
      expect(clearSpy).not.toHaveBeenCalled();
      expect(clock.activeTimerCount()).toBe(0);
      expect(controller.getSnapshot().dirty).toBe(false);

      // Must be permanently disposed (finalizeDispose ran)
      const trailing = controller.handleStep(pair.prev, pair.next, pair.input);
      expect(trailing.decision).toEqual({
        kind: 'noop',
        reason: 'disposed',
        isTerminalTransition: false,
      });
    }

    // 2. Revoked currentState passed directly to handleLifecycleEvent('dispose', revokedProxy)
    {
      const clock = new FakeTimerClock(1000);
      const persistSpy = vi.fn(() => true);
      const controller = createAutosaveController({
        now: clock.now,
        scheduleTimer: clock.scheduleTimer,
        clearTimer: clock.clearTimer,
        persistRun: persistSpy,
        clearTerminalRun: vi.fn(() => true),
      });

      const pair = makeExploreMovePair(0);
      controller.handleStep(pair.prev, pair.next, pair.input);
      const revoked = makeRevokedProxy<RunState>();

      let result = true;
      expect(() => {
        result = controller.handleLifecycleEvent('dispose', revoked);
      }).not.toThrow();
      expect(result).toBe(false);
      expect(persistSpy).not.toHaveBeenCalled();
      expect(clock.activeTimerCount()).toBe(0);
      expect(controller.getSnapshot().dirty).toBe(false);

      const trailing = controller.handleStep(pair.prev, pair.next, pair.input);
      expect(trailing.decision.reason).toBe('disposed');
    }

    // 3. Throwing phase getter on currentState during pagehide with canPersistRun === false
    {
      const clock = new FakeTimerClock(1000);
      const controller = createAutosaveController({
        now: clock.now,
        scheduleTimer: clock.scheduleTimer,
        clearTimer: clock.clearTimer,
        persistRun: vi.fn(() => true),
        clearTerminalRun: vi.fn(() => true),
        canPersistRun: () => false,
      });

      const pair = makeExploreMovePair(0);
      const { proxy, revoke } = Proxy.revocable(pair.next, {});
      // Force dirty with a separate controller where canPersistRun flips
      let allow = true;
      const ctrl2 = createAutosaveController({
        now: clock.now,
        scheduleTimer: clock.scheduleTimer,
        clearTimer: clock.clearTimer,
        persistRun: vi.fn(() => true),
        clearTerminalRun: vi.fn(() => true),
        canPersistRun: () => allow,
      });
      ctrl2.handleStep(pair.prev, proxy, pair.input);
      allow = false;
      revoke();

      expect(() =>
        ctrl2.handleLifecycleEvent(
          'pagehide',
          makeThrowingGetterObject('phase') as unknown as RunState,
        ),
      ).not.toThrow();
      expect(ctrl2.getSnapshot().dirty).toBe(false);

      expect(() =>
        controller.handleLifecycleEvent(
          'dispose',
          makeThrowingGetterObject('phase') as unknown as RunState,
        ),
      ).not.toThrow();
    }
  });

  it('notifyMovementStopped and flushManual fail closed without throwing on revoked Proxy or throwing phase getter', () => {
    const clock = new FakeTimerClock(1000);
    const persistSpy = vi.fn(() => true);
    const clearSpy = vi.fn(() => true);
    let allowPersist = true;

    const controller = createAutosaveController({
      now: clock.now,
      scheduleTimer: clock.scheduleTimer,
      clearTimer: clock.clearTimer,
      persistRun: persistSpy,
      clearTerminalRun: clearSpy,
      canPersistRun: () => allowPersist,
    });

    const pair = makeExploreMovePair(0);
    const revoked = makeRevokedProxy<RunState>();
    const throwingPhase = makeThrowingGetterObject('phase') as unknown as RunState;

    // Direct hostile currentState
    expect(() => controller.notifyMovementStopped(revoked)).not.toThrow();
    expect(controller.notifyMovementStopped(revoked)).toBe(false);
    expect(() => controller.notifyMovementStopped(throwingPhase)).not.toThrow();
    expect(controller.notifyMovementStopped(throwingPhase)).toBe(false);
    expect(() => controller.flushManual(revoked)).not.toThrow();
    expect(controller.flushManual(revoked)).toBe(false);
    expect(() => controller.flushManual(throwingPhase)).not.toThrow();
    expect(controller.flushManual(throwingPhase)).toBe(false);

    // Revoked latestDirtyState during notifyMovementStopped() with canPersistRun true
    const { proxy: p1, revoke: revoke1 } = Proxy.revocable(pair.next, {});
    controller.handleStep(pair.prev, p1, pair.input);
    revoke1();
    expect(() => controller.notifyMovementStopped()).not.toThrow();
    expect(controller.notifyMovementStopped()).toBe(false);
    expect(controller.getSnapshot().dirty).toBe(false);

    // Revoked latestDirtyState during notifyMovementStopped() with canPersistRun false
    const { proxy: p2, revoke: revoke2 } = Proxy.revocable(pair.next, {});
    controller.handleStep(pair.prev, p2, pair.input);
    allowPersist = false;
    revoke2();
    expect(() => controller.notifyMovementStopped()).not.toThrow();
    expect(controller.getSnapshot().dirty).toBe(false);

    // flushManual when canPersistRun is false and currentState is revoked
    allowPersist = true;
    controller.handleStep(pair.prev, pair.next, pair.input);
    allowPersist = false;
    expect(() => controller.flushManual(revoked)).not.toThrow();
    expect(controller.flushManual(revoked)).toBe(false);

    expect(persistSpy).not.toHaveBeenCalled();
    expect(clearSpy).not.toHaveBeenCalled();
  });

  it('classifyAutosaveStep, resolveAutosavePolicyConfig, and createAutosaveController handle revoked Proxies & throwing getters safely', () => {
    const pair = makeExploreMovePair(0);
    const revokedState = makeRevokedProxy<RunState>();
    const revokedInput = makeRevokedProxy<Input>();
    const revokedConfig = makeRevokedProxy<AutosavePolicyConfig>();
    const revokedOptions = makeRevokedProxy<AutosaveControllerOptions>();

    // resolveAutosavePolicyConfig
    expect(() => resolveAutosavePolicyConfig(revokedConfig)).not.toThrow();
    expect(resolveAutosavePolicyConfig(revokedConfig)).toEqual(DEFAULT_AUTOSAVE_POLICY);
    expect(() =>
      resolveAutosavePolicyConfig(
        makeThrowingGetterObject('debounceMs') as unknown as AutosavePolicyConfig,
      ),
    ).not.toThrow();
    expect(
      resolveAutosavePolicyConfig(
        makeThrowingGetterObject('debounceMs') as unknown as AutosavePolicyConfig,
      ),
    ).toEqual(DEFAULT_AUTOSAVE_POLICY);

    // createAutosaveController with revoked / throwing options
    expect(() => createAutosaveController(revokedOptions)).not.toThrow();
    const revokedCtrl = createAutosaveController(revokedOptions);
    expect(() => revokedCtrl.handleStep(pair.prev, pair.next, pair.input)).not.toThrow();
    expect(revokedCtrl.handleStep(pair.prev, pair.next, pair.input).blockedByGuard).toBe(true);
    expect(() => revokedCtrl.handleLifecycleEvent('dispose')).not.toThrow();

    const throwingCanPersistOpts = makeThrowingGetterObject('canPersistRun');
    const persistSpy = vi.fn(() => true);
    Object.assign(throwingCanPersistOpts, {
      scheduleTimer: () => 1,
      clearTimer: () => {},
      persistRun: persistSpy,
      clearTerminalRun: () => true,
    });
    const guardFailCtrl = createAutosaveController(
      throwingCanPersistOpts as unknown as AutosaveControllerOptions,
    );
    expect(guardFailCtrl.handleStep(pair.prev, pair.next, pair.input).blockedByGuard).toBe(true);
    expect(persistSpy).not.toHaveBeenCalled();

    // classifyAutosaveStep with revoked nextState, prevState, input, lastEvents, and event items
    expect(() => classifyAutosaveStep(pair.prev, revokedState, pair.input)).not.toThrow();
    expect(classifyAutosaveStep(pair.prev, revokedState, pair.input)).toEqual({
      kind: 'noop',
      reason: 'invalid_state',
      isTerminalTransition: false,
    });

    expect(() => classifyAutosaveStep(revokedState, pair.next, pair.input)).not.toThrow();
    expect(classifyAutosaveStep(revokedState, pair.next, pair.input)).toEqual({
      kind: 'immediate',
      reason: 'phase_changed',
      isTerminalTransition: false,
    });

    expect(() => classifyAutosaveStep(pair.prev, pair.next, revokedInput)).not.toThrow();
    expect(classifyAutosaveStep(pair.prev, pair.next, revokedInput).kind).toBe('debounced');

    const revokedEventsArr = Proxy.revocable<SimEvent[]>([], {});
    revokedEventsArr.revoke();
    const stateWithRevokedEvents = makeState({
      phase: 'explore',
      floor: 1,
      lastEvents: revokedEventsArr.proxy,
    });
    expect(() =>
      classifyAutosaveStep(pair.prev, stateWithRevokedEvents, pair.input),
    ).not.toThrow();
    expect(classifyAutosaveStep(pair.prev, stateWithRevokedEvents, pair.input).kind).toBe(
      'debounced',
    );

    const throwingEv = makeThrowingGetterObject('type') as unknown as SimEvent;
    const stateWithThrowingEv = makeState({
      phase: 'explore',
      floor: 1,
      lastEvents: [throwingEv],
    });
    expect(() => classifyAutosaveStep(pair.prev, stateWithThrowingEv, pair.input)).not.toThrow();
    expect(classifyAutosaveStep(pair.prev, stateWithThrowingEv, pair.input).kind).toBe('debounced');
  });

  it('classifyAutosaveStep bounds sparse lastEvents scan (new Array(50_000_000) completes in < 20ms and is not misclassified as noop)', () => {
    const pair = makeExploreMovePair(0);
    const hugeSparse = new Array<SimEvent>(50_000_000);
    const nextHugeSparse = makeState({
      phase: 'explore',
      floor: 1,
      lastEvents: hugeSparse,
    });

    const startSamePhase = performance.now();
    const decisionSamePhase = classifyAutosaveStep(pair.prev, nextHugeSparse, pair.input);
    const elapsedSamePhaseMs = performance.now() - startSamePhase;

    expect(decisionSamePhase).toEqual({
      kind: 'debounced',
      reason: 'explore_step',
      isTerminalTransition: false,
    });
    expect(elapsedSamePhaseMs).toBeLessThan(20);

    // Also test the second scan path (!scannedEvents, when prevState has null/different floor vs same explore phase?
    // Wait: floor change returns early; test when prevState is valid explore and hugeSparse has a leading move_blocked!)
    const hugeSparseWithLeadingNoop = new Array<SimEvent>(50_000_000);
    hugeSparseWithLeadingNoop[0] = { type: 'move_blocked', dir: 'up', pos: { x: 1, y: 1 } };
    const nextHugeWithLeadingNoop = makeState({
      phase: 'explore',
      floor: 1,
      lastEvents: hugeSparseWithLeadingNoop,
    });

    const startLeadingNoop = performance.now();
    const decisionLeadingNoop = classifyAutosaveStep(
      pair.prev,
      nextHugeWithLeadingNoop,
      pair.input,
    );
    const elapsedLeadingNoopMs = performance.now() - startLeadingNoop;

    expect(decisionLeadingNoop).toEqual({
      kind: 'debounced',
      reason: 'explore_step',
      isTerminalTransition: false,
    });
    expect(elapsedLeadingNoopMs).toBeLessThan(20);

    // Huge sparse array with a critical event within bounded prefix still detects critical_event quickly
    const hugeSparseWithCritical = new Array<SimEvent>(50_000_000);
    hugeSparseWithCritical[1] = { type: 'shrine_claimed' } as unknown as SimEvent;
    const nextHugeWithCritical = makeState({
      phase: 'explore',
      floor: 1,
      lastEvents: hugeSparseWithCritical,
    });

    const startCritical = performance.now();
    const decisionCritical = classifyAutosaveStep(pair.prev, nextHugeWithCritical, pair.input);
    const elapsedCriticalMs = performance.now() - startCritical;

    expect(decisionCritical).toEqual({
      kind: 'immediate',
      reason: 'critical_event',
      isTerminalTransition: false,
    });
    expect(elapsedCriticalMs).toBeLessThan(20);
  });
});

describe('R158-7a: auxiliary save/chronicle helpers revoked Proxy, Symbol & sparse-array hardening', () => {
  it('computeMetaHash fails closed cleanly on revoked Proxy, null, non-objects, throwing getters, circular refs, and huge sparse arrays while preserving valid hashes', () => {
    const revObj = makeRevokedProxy<MetaHashInput>();
    const poisonSym = Symbol('poison') as unknown as MetaHashInput;
    const defaultMeta = createDefaultMetaProgress(CONTENT_PACK);
    const validMeta: MetaHashInput = {
      codex: defaultMeta.codex,
      unlockedRelicIds: defaultMeta.unlockedRelicIds,
      bestFloor: defaultMeta.bestFloor,
      runsCompleted: defaultMeta.runsCompleted,
      runsAttempted: defaultMeta.runsAttempted,
      unlockedStarterIds: defaultMeta.unlockedStarterIds ?? [],
      unlockedStartingRelicIds: defaultMeta.unlockedStartingRelicIds ?? [],
      unlockedDifficultyIds: defaultMeta.unlockedDifficultyIds ?? ['standard'],
      unlockedRuleIds: defaultMeta.unlockedRuleIds ?? [],
      selectedStarterIds: defaultMeta.selectedStarterIds ?? [],
      selectedStartingRelicId: defaultMeta.selectedStartingRelicId ?? null,
      selectedDifficultyId: defaultMeta.selectedDifficultyId ?? 'standard',
      lastRunSummary: defaultMeta.lastRunSummary ?? null,
      lastRunUnlocks: defaultMeta.lastRunUnlocks ?? [],
    };

    expect(() => computeMetaHash(revObj)).not.toThrow();
    const revHash = computeMetaHash(revObj);
    expect(typeof revHash).toBe('string');
    expect(revHash).toBe('');
    expect(META_HASH_HEX_REGEX.test(revHash)).toBe(false);

    expect(() => computeMetaHash(null as unknown as MetaHashInput)).not.toThrow();
    expect(computeMetaHash(null as unknown as MetaHashInput)).toBe('');
    expect(() => computeMetaHash(undefined as unknown as MetaHashInput)).not.toThrow();
    expect(computeMetaHash(undefined as unknown as MetaHashInput)).toBe('');
    expect(() => computeMetaHash(poisonSym)).not.toThrow();
    expect(computeMetaHash(poisonSym)).toBe('');
    expect(() => computeMetaHash(42 as unknown as MetaHashInput)).not.toThrow();
    expect(computeMetaHash(42 as unknown as MetaHashInput)).toBe('');

    const throwingMeta = { ...validMeta };
    Object.defineProperty(throwingMeta, 'codex', {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('boom_codex');
      },
    });
    expect(() => computeMetaHash(throwingMeta as unknown as MetaHashInput)).not.toThrow();
    expect(computeMetaHash(throwingMeta as unknown as MetaHashInput)).toBe('');

    // Circular reference fails closed without throwing
    const circularMeta = { ...validMeta } as unknown as Record<string, unknown>;
    circularMeta['codex'] = circularMeta;
    expect(() => computeMetaHash(circularMeta as unknown as MetaHashInput)).not.toThrow();
    expect(computeMetaHash(circularMeta as unknown as MetaHashInput)).toBe('');

    // Huge sparse unlockedRelicIds fails closed quickly without DoS
    const hugeMeta = {
      ...validMeta,
      unlockedRelicIds: new Array<string>(50_000_000),
    };
    const startSparse = performance.now();
    const sparseHash = computeMetaHash(hugeMeta);
    const elapsedSparseMs = performance.now() - startSparse;
    expect(sparseHash).toBe('');
    expect(elapsedSparseMs).toBeLessThan(20);

    // Valid meta still produces deterministic 16-hex hash invariant to unlockedRelicIds ordering
    const validA = computeMetaHash({
      ...validMeta,
      unlockedRelicIds: ['r_b', 'r_a'],
    });
    const validB = computeMetaHash({
      ...validMeta,
      unlockedRelicIds: ['r_a', 'r_b'],
    });
    expect(validA).toMatch(META_HASH_HEX_REGEX);
    expect(validA).toBe(validB);
  });

  it('computePreRunBaselineHash fails closed cleanly on Symbol, revoked Proxy, null, throwing getters, and huge sparse arrays while preserving valid hashes', () => {
    const revObj = makeRevokedProxy<RunPreRunBaseline>();
    const poisonSym = Symbol('poison') as unknown as string;

    expect(() => computePreRunBaselineHash(poisonSym, revObj)).not.toThrow();
    expect(computePreRunBaselineHash(poisonSym, revObj)).toBe('');

    expect(() => computePreRunBaselineHash('0123456789abcdef', revObj)).not.toThrow();
    expect(computePreRunBaselineHash('0123456789abcdef', revObj)).toBe('');

    expect(() =>
      computePreRunBaselineHash('0123456789abcdef', null as unknown as RunPreRunBaseline),
    ).not.toThrow();
    expect(
      computePreRunBaselineHash('0123456789abcdef', null as unknown as RunPreRunBaseline),
    ).toBe('');

    const throwingBaseline = makeThrowingGetterObject('bestFloor') as unknown as RunPreRunBaseline;
    expect(() => computePreRunBaselineHash('0123456789abcdef', throwingBaseline)).not.toThrow();
    expect(computePreRunBaselineHash('0123456789abcdef', throwingBaseline)).toBe('');

    const sparseBaseline: RunPreRunBaseline = {
      bestFloor: 2,
      unlockedRelicIds: new Array<string>(50_000_000),
      unboundStarterIds: [],
    };
    const startSparse = performance.now();
    const sparseRes = computePreRunBaselineHash('0123456789abcdef', sparseBaseline);
    const elapsedSparseMs = performance.now() - startSparse;
    expect(sparseRes).toBe('');
    expect(elapsedSparseMs).toBeLessThan(20);

    const validBaseline: RunPreRunBaseline = {
      bestFloor: 3,
      unlockedRelicIds: [CONTENT_PACK.relics[0]!.id],
      unboundStarterIds: [],
    };
    const validHash = computePreRunBaselineHash('0123456789abcdef', validBaseline);
    expect(validHash).toMatch(META_HASH_HEX_REGEX);
    expect(validHash).toBe(computePreRunBaselineHash('0123456789abcdef', validBaseline));
  });

  it('computeBackupChecksum fails closed cleanly on Symbol and non-string arguments without throwing', () => {
    const poisonSym = Symbol('poison') as unknown as string;
    const revObj = makeRevokedProxy() as unknown as string;
    const throwingToString = {
      toString() {
        throw new Error('boom_toString');
      },
    } as unknown as string;

    expect(() => computeBackupChecksum(poisonSym, '')).not.toThrow();
    expect(computeBackupChecksum(poisonSym, '')).toBe('');

    expect(() => computeBackupChecksum('NC1', poisonSym)).not.toThrow();
    expect(computeBackupChecksum('NC1', poisonSym)).toBe('');

    expect(() => computeBackupChecksum(revObj, revObj)).not.toThrow();
    expect(computeBackupChecksum(revObj, revObj)).toBe('');

    expect(() => computeBackupChecksum(throwingToString, 'abc')).not.toThrow();
    expect(computeBackupChecksum(throwingToString, 'abc')).toBe('');

    expect(() =>
      computeBackupChecksum(null as unknown as string, undefined as unknown as string),
    ).not.toThrow();
    expect(
      computeBackupChecksum(null as unknown as string, undefined as unknown as string),
    ).toBe('');

    // Valid strings still produce deterministic 16-hex checksum
    const validChecksum = computeBackupChecksum('NC1', 'eyJ0ZXN0IjoxfQ');
    expect(validChecksum).toMatch(META_HASH_HEX_REGEX);
    expect(validChecksum).toBe(computeBackupChecksum('NC1', 'eyJ0ZXN0IjoxfQ'));
  });

  it('compareChronicleNewestFirst fails closed on revoked Proxy, null, non-objects, throwing getters, and huge sparse arrays while preserving strict weak order', () => {
    const revObj = makeRevokedProxy<RunChronicleEntry>();
    const validA = makeValidChronicleEntry(10);
    const validB = makeValidChronicleEntry(5);
    const throwingEntry = makeThrowingGetterObject('recordedOrder') as unknown as RunChronicleEntry;
    const hugeSparseEntry = {
      ...validA,
      partySpeciesIds: new Array<string>(50_000_000),
    } as unknown as RunChronicleEntry;

    expect(() => compareChronicleNewestFirst(revObj, revObj)).not.toThrow();
    expect(compareChronicleNewestFirst(revObj, revObj)).toBe(0);

    expect(() =>
      compareChronicleNewestFirst(
        null as unknown as RunChronicleEntry,
        undefined as unknown as RunChronicleEntry,
      ),
    ).not.toThrow();
    expect(
      compareChronicleNewestFirst(
        null as unknown as RunChronicleEntry,
        undefined as unknown as RunChronicleEntry,
      ),
    ).toBe(0);

    expect(() => compareChronicleNewestFirst(throwingEntry, validA)).not.toThrow();
    expect(() => compareChronicleNewestFirst(validA, throwingEntry)).not.toThrow();

    const startSparse = performance.now();
    const sparseCmp = compareChronicleNewestFirst(hugeSparseEntry, validA);
    const elapsedSparseMs = performance.now() - startSparse;
    expect(elapsedSparseMs).toBeLessThan(20);
    expect(sparseCmp).toBeGreaterThan(0); // valid sorts before invalid

    // Verify strict weak ordering (irreflexive, antisymmetric, transitive) across mixed valid & hostile items
    const mixed: readonly RunChronicleEntry[] = [
      validA,
      validB,
      revObj,
      null as unknown as RunChronicleEntry,
      Symbol('poison') as unknown as RunChronicleEntry,
      throwingEntry,
      hugeSparseEntry,
    ];

    for (let i = 0; i < mixed.length; i += 1) {
      const x = mixed[i]!;
      expect(compareChronicleNewestFirst(x, x)).toBe(0);
      for (let j = 0; j < mixed.length; j += 1) {
        const y = mixed[j]!;
        const xy = Math.sign(compareChronicleNewestFirst(x, y));
        const yx = Math.sign(compareChronicleNewestFirst(y, x));
        expect(xy).toBe(yx === 0 ? 0 : -yx);
        for (let k = 0; k < mixed.length; k += 1) {
          const z = mixed[k]!;
          const yz = Math.sign(compareChronicleNewestFirst(y, z));
          const xz = Math.sign(compareChronicleNewestFirst(x, z));
          if (xy < 0 && yz < 0) {
            expect(xz).toBeLessThan(0);
          }
          if (xy === 0 && yz === 0) {
            expect(xz).toBe(0);
          }
        }
      }
    }

    // Sorting a mixed array puts valid entries newest-first ahead of invalid entries without throwing
    const sorted = [revObj, validB, throwingEntry, validA].sort(compareChronicleNewestFirst);
    expect(sorted[0]).toBe(validA);
    expect(sorted[1]).toBe(validB);
  });
});
