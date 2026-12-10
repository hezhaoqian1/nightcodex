import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  CRITICAL_AUTOSAVE_EVENT_TYPES,
  CRITICAL_AUTOSAVE_INPUT_TYPES,
  DEFAULT_AUTOSAVE_POLICY,
  SECRET_ROOM_AUTOSAVE_EVENT_TYPES,
  classifyAutosaveStep,
  createAutosaveController,
  isTerminalRunPhase,
  resolveAutosavePolicyConfig,
  type AutosaveControllerOptions,
  type AutosaveFlushTrigger,
  type AutosaveLifecycleEvent,
  type AutosavePolicyConfig,
} from '../src/save/autosave';
import { createRun, step, type Input, type RunState, type SimEvent } from '../src/sim/index';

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

interface HarnessResult {
  clock: FakeTimerClock;
  persisted: Array<{ state: RunState; trigger: AutosaveFlushTrigger }>;
  cleared: Array<{ state: RunState; trigger: AutosaveFlushTrigger }>;
  setContinuousMovement: (active: boolean) => void;
  setCanPersist: (allowed: boolean) => void;
  setPersistReturn: (ok: boolean) => void;
  setClearReturn: (ok: boolean) => void;
  controller: ReturnType<typeof createAutosaveController>;
}

function createHarness(
  options: {
    config?: AutosavePolicyConfig;
    initialNowMs?: number;
    continuousMovement?: boolean;
    canPersist?: boolean;
    persistReturn?: boolean;
    clearReturn?: boolean;
    persistImpl?: (state: RunState, trigger: AutosaveFlushTrigger) => boolean;
    clearImpl?: (state: RunState, trigger: AutosaveFlushTrigger) => boolean;
  } = {},
): HarnessResult {
  const clock = new FakeTimerClock(options.initialNowMs ?? 1000);
  const persisted: Array<{ state: RunState; trigger: AutosaveFlushTrigger }> = [];
  const cleared: Array<{ state: RunState; trigger: AutosaveFlushTrigger }> = [];

  let continuous = options.continuousMovement ?? false;
  let canPersist = options.canPersist ?? true;
  let persistReturn = options.persistReturn ?? true;
  let clearReturn = options.clearReturn ?? true;

  const ctrlOpts: AutosaveControllerOptions = {
    config: options.config,
    now: clock.now,
    scheduleTimer: clock.scheduleTimer,
    clearTimer: clock.clearTimer,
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
    canPersistRun: () => canPersist,
  };

  return {
    clock,
    persisted,
    cleared,
    setContinuousMovement: (active) => {
      continuous = active;
    },
    setCanPersist: (allowed) => {
      canPersist = allowed;
    },
    setPersistReturn: (ok) => {
      persistReturn = ok;
    },
    setClearReturn: (ok) => {
      clearReturn = ok;
    },
    controller: createAutosaveController(ctrlOpts),
  };
}

function decodeTerm(codes: readonly number[]): string {
  return String.fromCharCode(...codes);
}

describe('autosave policy configuration & helpers', () => {
  it('exposes exact default policy values and normalizes invalid and -0 config overrides safely', () => {
    expect(DEFAULT_AUTOSAVE_POLICY).toEqual({
      debounceMs: 350,
      maxDirtySteps: 12,
      maxDirtyMs: 2500,
    });
    expect(resolveAutosavePolicyConfig()).toEqual(DEFAULT_AUTOSAVE_POLICY);
    expect(resolveAutosavePolicyConfig(null as unknown as AutosavePolicyConfig)).toEqual(
      DEFAULT_AUTOSAVE_POLICY,
    );
    expect(
      resolveAutosavePolicyConfig({
        debounceMs: 125.9,
        maxDirtySteps: 5.7,
        maxDirtyMs: 1800.4,
      }),
    ).toEqual({
      debounceMs: 125,
      maxDirtySteps: 5,
      maxDirtyMs: 1800,
    });
    expect(
      resolveAutosavePolicyConfig({
        debounceMs: -10,
        maxDirtySteps: 0,
        maxDirtyMs: Number.NaN,
      }),
    ).toEqual(DEFAULT_AUTOSAVE_POLICY);
    expect(
      resolveAutosavePolicyConfig({
        debounceMs: Number.POSITIVE_INFINITY,
        maxDirtySteps: -3,
        maxDirtyMs: -1,
      }),
    ).toEqual(DEFAULT_AUTOSAVE_POLICY);

    // P2-3: -0 normalizes to +0 (never leaks negative zero)
    const negZeroResolved = resolveAutosavePolicyConfig({
      debounceMs: -0,
      maxDirtySteps: -0,
      maxDirtyMs: -0,
    });
    expect(Object.is(negZeroResolved.debounceMs, 0)).toBe(true);
    expect(Object.is(negZeroResolved.maxDirtyMs, 0)).toBe(true);
    expect(negZeroResolved.maxDirtySteps).toBe(DEFAULT_AUTOSAVE_POLICY.maxDirtySteps);
  });

  it('identifies terminal run phases accurately', () => {
    expect(isTerminalRunPhase('victory')).toBe(true);
    expect(isTerminalRunPhase('gameover')).toBe(true);
    expect(isTerminalRunPhase('explore')).toBe(false);
    expect(isTerminalRunPhase('battle')).toBe(false);
    expect(isTerminalRunPhase('reward')).toBe(false);
    expect(isTerminalRunPhase(undefined)).toBe(false);
  });
});

describe('classifyAutosaveStep — full classification matrix', () => {
  it('classifies blocked and ignored same-phase/same-floor steps as noop', () => {
    const prev = makeState({ phase: 'explore', floor: 2 });
    const moveBlocked = makeState({
      phase: 'explore',
      floor: 2,
      lastEvents: [{ type: 'move_blocked', dir: 'up', pos: { x: 1, y: 1 } }],
    });
    const actionIgnored = makeState({
      phase: 'explore',
      floor: 2,
      lastEvents: [{ type: 'action_ignored', inputType: 'descend', reason: 'not_on_stairs' }],
    });
    const combinedNoOp = makeState({
      phase: 'explore',
      floor: 2,
      lastEvents: [
        { type: 'move_blocked', dir: 'up', pos: { x: 1, y: 1 } },
        { type: 'action_ignored', inputType: 'interact', reason: 'nothing_here' },
      ],
    });

    const d1 = classifyAutosaveStep(prev, moveBlocked, { type: 'move', dir: 'up' });
    const d2 = classifyAutosaveStep(prev, actionIgnored, { type: 'descend' });
    const d3 = classifyAutosaveStep(prev, combinedNoOp, {
      type: 'choose_sanctuary',
      choice: 'leave',
    });

    expect(d1).toEqual({
      kind: 'noop',
      reason: 'blocked_or_ignored',
      isTerminalTransition: false,
    });
    expect(d2).toBe(d1);
    expect(d3).toBe(d1);
    expect(Object.isFrozen(d1)).toBe(true);

    // Already terminal with action_ignored is also noop (rule 1 before rule 2)
    const terminalPrev = makeState({ phase: 'gameover', floor: 3 });
    const terminalIgnored = makeState({
      phase: 'gameover',
      floor: 3,
      lastEvents: [{ type: 'action_ignored', inputType: 'move', reason: 'run_ended' }],
    });
    expect(
      classifyAutosaveStep(terminalPrev, terminalIgnored, { type: 'move', dir: 'left' }),
    ).toEqual({
      kind: 'noop',
      reason: 'blocked_or_ignored',
      isTerminalTransition: false,
    });
  });

  it('does not treat empty lastEvents, mixed non-noop events, or phase/floor changes as noop', () => {
    const prev = makeState({ phase: 'explore', floor: 1 });
    const emptyEvents = makeState({ phase: 'explore', floor: 1, lastEvents: [] });
    expect(classifyAutosaveStep(prev, emptyEvents, { type: 'wait' }).kind).toBe('debounced');

    const mixedEvents = makeState({
      phase: 'explore',
      floor: 1,
      lastEvents: [
        { type: 'moved', dir: 'right', from: { x: 1, y: 1 }, to: { x: 2, y: 1 }, floor: 1 },
        { type: 'action_ignored', inputType: 'interact', reason: 'none' },
      ],
    });
    expect(classifyAutosaveStep(prev, mixedEvents, { type: 'move', dir: 'right' }).kind).toBe(
      'debounced',
    );

    const nullSlotEvents = makeState({
      phase: 'explore',
      floor: 1,
      lastEvents: [null as unknown as SimEvent],
    });
    expect(classifyAutosaveStep(prev, nullSlotEvents, { type: 'wait' }).kind).toBe('debounced');

    const floorChangedWithIgnored = makeState({
      phase: 'explore',
      floor: 2,
      lastEvents: [{ type: 'action_ignored', inputType: 'move', reason: 'edge' }],
    });
    expect(classifyAutosaveStep(prev, floorChangedWithIgnored, { type: 'descend' })).toEqual({
      kind: 'immediate',
      reason: 'floor_changed',
      isTerminalTransition: false,
    });
  });

  it('handles sparse/missing lastEvents and nullish prevState/nextState/input without throwing (P1-1, P2-2)', () => {
    const prev = makeState({ phase: 'explore', floor: 1 });

    // Sparse array of holes must NEVER be misclassified as noop
    const sparseAllHoles = new Array<SimEvent>(3);
    const nextSparseAllHoles = makeState({
      phase: 'explore',
      floor: 1,
      lastEvents: sparseAllHoles,
    });
    const dSparse1 = classifyAutosaveStep(prev, nextSparseAllHoles, { type: 'wait' });
    expect(dSparse1).toEqual({
      kind: 'debounced',
      reason: 'explore_step',
      isTerminalTransition: false,
    });
    expect(Object.isFrozen(dSparse1)).toBe(true);

    // Sparse array with a noop event followed by a hole must NEVER be misclassified as noop
    const sparseTrailingHole = new Array<SimEvent>(2);
    sparseTrailingHole[0] = { type: 'move_blocked', dir: 'up', pos: { x: 1, y: 1 } };
    const nextSparseTrailingHole = makeState({
      phase: 'explore',
      floor: 1,
      lastEvents: sparseTrailingHole,
    });
    expect(classifyAutosaveStep(prev, nextSparseTrailingHole, { type: 'move', dir: 'up' })).toBe(
      dSparse1,
    );

    // Sparse array with a leading hole and a critical event still detects critical_event
    const sparseWithCritical = new Array<SimEvent>(2);
    sparseWithCritical[1] = { type: 'shrine_claimed' } as unknown as SimEvent;
    const nextSparseCritical = makeState({
      phase: 'explore',
      floor: 1,
      lastEvents: sparseWithCritical,
    });
    expect(classifyAutosaveStep(prev, nextSparseCritical, { type: 'wait' })).toEqual({
      kind: 'immediate',
      reason: 'critical_event',
      isTerminalTransition: false,
    });

    // Missing or non-array lastEvents never throws
    for (const badEvents of [undefined, null, 'not-an-array', 42, { length: 1 }]) {
      const nextBadEvents = makeState({
        phase: 'explore',
        floor: 1,
        lastEvents: badEvents as unknown as SimEvent[],
      });
      expect(classifyAutosaveStep(prev, nextBadEvents, { type: 'wait' })).toBe(dSparse1);
    }

    // Nullish input never throws
    const exploreNext = makeState({ phase: 'explore', floor: 1, lastEvents: [] });
    expect(classifyAutosaveStep(prev, exploreNext, null as unknown as Input)).toBe(dSparse1);
    expect(classifyAutosaveStep(prev, exploreNext, undefined as unknown as Input)).toBe(dSparse1);
    expect(classifyAutosaveStep(prev, exploreNext, {} as unknown as Input)).toBe(dSparse1);

    // Nullish prevState with valid nextState never throws
    expect(
      classifyAutosaveStep(null as unknown as RunState, exploreNext, { type: 'wait' }),
    ).toEqual({
      kind: 'immediate',
      reason: 'phase_changed',
      isTerminalTransition: false,
    });
    expect(
      classifyAutosaveStep(
        undefined as unknown as RunState,
        makeState({ phase: 'gameover', floor: 2, lastEvents: [] }),
        undefined as unknown as Input,
      ),
    ).toEqual({
      kind: 'terminal_settle',
      reason: 'terminal_transition',
      isTerminalTransition: true,
    });

    // Nullish nextState never throws and returns noop/invalid_state
    for (const badNext of [null, undefined]) {
      expect(
        classifyAutosaveStep(prev, badNext as unknown as RunState, { type: 'wait' }),
      ).toEqual({
        kind: 'noop',
        reason: 'invalid_state',
        isTerminalTransition: false,
      });
    }

    // Controller also ignores nullish nextState safely without mutating state or writing
    const h = createHarness();
    const badOutcome = h.controller.handleStep(prev, null as unknown as RunState, { type: 'wait' });
    expect(badOutcome).toEqual({
      decision: { kind: 'noop', reason: 'invalid_state', isTerminalTransition: false },
      flushed: false,
      writeOk: null,
      trigger: null,
      scheduledTimer: false,
      blockedByGuard: false,
    });
    expect(h.persisted).toHaveLength(0);
    expect(h.controller.getSnapshot().dirty).toBe(false);
  });

  it('classifies terminal transitions and already-terminal steps as terminal_settle', () => {
    for (const prevPhase of ['explore', 'battle', 'reward'] as const) {
      for (const nextPhase of ['victory', 'gameover'] as const) {
        const prev = makeState({ phase: prevPhase, floor: 3 });
        const next = makeState({ phase: nextPhase, floor: 3, lastEvents: [] });
        expect(classifyAutosaveStep(prev, next, { type: 'use_skill', skillIndex: 0 })).toEqual({
          kind: 'terminal_settle',
          reason: 'terminal_transition',
          isTerminalTransition: true,
        });
      }
    }

    for (const terminalPhase of ['victory', 'gameover'] as const) {
      const prev = makeState({ phase: terminalPhase, floor: 3 });
      const next = makeState({ phase: terminalPhase, floor: 3, lastEvents: [] });
      expect(classifyAutosaveStep(prev, next, { type: 'wait' })).toEqual({
        kind: 'terminal_settle',
        reason: 'already_terminal',
        isTerminalTransition: false,
      });
    }

    // Leaving terminal phase via restart is an immediate phase transition, not terminal_settle
    const restarted = classifyAutosaveStep(
      makeState({ phase: 'gameover', floor: 4 }),
      makeState({ phase: 'explore', floor: 1, lastEvents: [{ type: 'run_restarted', seed: 9 }] }),
      { type: 'restart', seed: 9 },
    );
    expect(restarted).toEqual({
      kind: 'immediate',
      reason: 'phase_changed',
      isTerminalTransition: false,
    });
  });

  it('classifies phase_changed, floor_changed, all critical inputs, and battle_step as immediate', () => {
    // phase_changed
    expect(
      classifyAutosaveStep(
        makeState({ phase: 'explore', floor: 1 }),
        makeState({ phase: 'battle', floor: 1, lastEvents: [] }),
        { type: 'move', dir: 'right' },
      ),
    ).toEqual({
      kind: 'immediate',
      reason: 'phase_changed',
      isTerminalTransition: false,
    });

    expect(
      classifyAutosaveStep(
        makeState({ phase: 'battle', floor: 1 }),
        makeState({ phase: 'explore', floor: 1, lastEvents: [] }),
        { type: 'flee' },
      ),
    ).toEqual({
      kind: 'immediate',
      reason: 'phase_changed',
      isTerminalTransition: false,
    });

    // floor_changed
    expect(
      classifyAutosaveStep(
        makeState({ phase: 'explore', floor: 1 }),
        makeState({ phase: 'explore', floor: 2, lastEvents: [] }),
        { type: 'descend' },
      ),
    ).toEqual({
      kind: 'immediate',
      reason: 'floor_changed',
      isTerminalTransition: false,
    });

    // All 6 critical inputs
    const criticalInputs: readonly Input[] = [
      { type: 'restart' },
      { type: 'choose_reward', optionIndex: 0 },
      { type: 'choose_sanctuary', choice: 'kindle' },
      { type: 'choose_vault', choice: 'skim' },
      { type: 'choose_altar', choice: 'offer' },
      { type: 'choose_elite_trial', choice: 'accept' },
    ];
    expect(criticalInputs.map((entry) => entry.type)).toEqual([...CRITICAL_AUTOSAVE_INPUT_TYPES]);

    const explorePrev = makeState({ phase: 'explore', floor: 1 });
    const exploreNext = makeState({ phase: 'explore', floor: 1, lastEvents: [] });
    for (const input of criticalInputs) {
      expect(classifyAutosaveStep(explorePrev, exploreNext, input)).toEqual({
        kind: 'immediate',
        reason: 'critical_input',
        isTerminalTransition: false,
      });
    }

    // battle_step
    const battlePrev = makeState({ phase: 'battle', floor: 2 });
    const battleNext = makeState({ phase: 'battle', floor: 2, lastEvents: [] });
    for (const input of [
      { type: 'use_skill', skillIndex: 0 },
      { type: 'switch_active', memberIndex: 1 },
      { type: 'attempt_pact', targetIndex: 0 },
      { type: 'flee' },
      { type: 'wait' },
    ] satisfies readonly Input[]) {
      expect(classifyAutosaveStep(battlePrev, battleNext, input)).toEqual({
        kind: 'immediate',
        reason: 'battle_step',
        isTerminalTransition: false,
      });
    }
  });

  it('classifies every unconditional critical event and enforces secretRoomMode gating', () => {
    const prev = makeState({ phase: 'explore', floor: 1 });
    const input: Input = { type: 'move', dir: 'down' };

    const expectedUnconditionalEvents: readonly SimEvent['type'][] = [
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
    ];

    // Compile-time enforcement that exported event arrays strictly contain valid SimEvent['type'] values
    const typedCriticalEvents: readonly SimEvent['type'][] = CRITICAL_AUTOSAVE_EVENT_TYPES;
    const typedSecretRoomEvents: readonly SimEvent['type'][] = SECRET_ROOM_AUTOSAVE_EVENT_TYPES;
    expect([...typedCriticalEvents]).toEqual([...expectedUnconditionalEvents]);
    expect([...typedSecretRoomEvents]).toEqual(['secret_room_revealed', 'secret_room_claimed']);
    expect((CRITICAL_AUTOSAVE_EVENT_TYPES as readonly string[]).includes('relic_gained')).toBe(
      false,
    );

    // Phantom non-SimEvent type must NOT trigger immediate critical_event flush
    const phantomNext = makeState({
      phase: 'explore',
      floor: 1,
      secretRoomMode: false,
      lastEvents: [{ type: 'relic_gained' } as unknown as SimEvent],
    });
    expect(classifyAutosaveStep(prev, phantomNext, input)).toEqual({
      kind: 'debounced',
      reason: 'explore_step',
      isTerminalTransition: false,
    });

    for (const eventType of expectedUnconditionalEvents) {
      const syntheticEvent = { type: eventType } as unknown as SimEvent;
      const next = makeState({
        phase: 'explore',
        floor: 1,
        secretRoomMode: false,
        lastEvents: [
          { type: 'moved', dir: 'down', from: { x: 1, y: 1 }, to: { x: 1, y: 2 }, floor: 1 },
          syntheticEvent,
        ],
      });
      expect(classifyAutosaveStep(prev, next, input), `event=${eventType}`).toEqual({
        kind: 'immediate',
        reason: 'critical_event',
        isTerminalTransition: false,
      });
    }

    // Secret-room events are gated strictly on nextState.secretRoomMode === true
    expect([...SECRET_ROOM_AUTOSAVE_EVENT_TYPES]).toEqual([
      'secret_room_revealed',
      'secret_room_claimed',
    ]);

    for (const secretEventType of SECRET_ROOM_AUTOSAVE_EVENT_TYPES) {
      const syntheticEvent = { type: secretEventType } as unknown as SimEvent;

      const enabledNext = makeState({
        phase: 'explore',
        floor: 1,
        secretRoomMode: true,
        lastEvents: [syntheticEvent],
      });
      expect(classifyAutosaveStep(prev, enabledNext, input), `enabled ${secretEventType}`).toEqual({
        kind: 'immediate',
        reason: 'critical_event',
        isTerminalTransition: false,
      });

      const disabledNext = makeState({
        phase: 'explore',
        floor: 1,
        secretRoomMode: false,
        lastEvents: [syntheticEvent],
      });
      expect(classifyAutosaveStep(prev, disabledNext, input), `disabled ${secretEventType}`).toEqual(
        {
          kind: 'debounced',
          reason: 'explore_step',
          isTerminalTransition: false,
        },
      );

      const omittedNext = makeState({
        phase: 'explore',
        floor: 1,
        secretRoomMode: undefined,
        lastEvents: [syntheticEvent],
      });
      expect(classifyAutosaveStep(prev, omittedNext, input), `omitted ${secretEventType}`).toEqual({
        kind: 'debounced',
        reason: 'explore_step',
        isTerminalTransition: false,
      });
    }
  });

  it('classifies ordinary explore steps as debounced and matches exact deterministic sim transition', () => {
    const prev = makeState({ phase: 'explore', floor: 1 });
    const next = makeState({
      phase: 'explore',
      floor: 1,
      lastEvents: [{ type: 'waited', tick: 2 }],
    });
    expect(classifyAutosaveStep(prev, next, { type: 'wait' })).toEqual({
      kind: 'debounced',
      reason: 'explore_step',
      isTerminalTransition: false,
    });

    // Deterministic real simulation wait step on BASE_RUN (seed 4201)
    expect(BASE_RUN.phase).toBe('explore');
    const simNext = step(BASE_RUN, { type: 'wait' }, CONTENT_PACK);
    expect(simNext.phase).toBe('explore');
    expect(simNext.floor).toBe(1);
    expect(classifyAutosaveStep(BASE_RUN, simNext, { type: 'wait' })).toEqual({
      kind: 'debounced',
      reason: 'explore_step',
      isTerminalTransition: false,
    });
  });
});

describe('createAutosaveController — debounce, backstops, lifecycle, guards & failures', () => {
  it('coalesces multiple explore steps within 350ms into a single debounced write and ignores interleaved noops', () => {
    const h = createHarness();

    let lastNext = BASE_RUN;
    for (let i = 0; i < 4; i++) {
      const { prev, next, input } = makeExploreMovePair(i);
      const outcome = h.controller.handleStep(prev, next, input);
      expect(outcome).toEqual({
        decision: { kind: 'debounced', reason: 'explore_step', isTerminalTransition: false },
        flushed: false,
        writeOk: null,
        trigger: null,
        scheduledTimer: true,
        blockedByGuard: false,
      });
      lastNext = next;
      if (i < 3) {
        h.clock.advanceBy(100);
      }
    }

    // Interleaved noop does not change dirtySteps, does not cancel timer, and does not write
    const noopState = makeState({
      phase: 'explore',
      floor: 1,
      lastEvents: [{ type: 'move_blocked', dir: 'up', pos: { x: 4, y: 1 } }],
    });
    const noopOutcome = h.controller.handleStep(lastNext, noopState, { type: 'move', dir: 'up' });
    expect(noopOutcome.decision.kind).toBe('noop');
    expect(noopOutcome.flushed).toBe(false);
    expect(noopOutcome.scheduledTimer).toBe(false);

    expect(h.persisted).toHaveLength(0);
    expect(h.clock.activeTimerCount()).toBe(1);
    expect(h.controller.getSnapshot()).toEqual({
      dirty: true,
      dirtySteps: 4,
      firstDirtyAtMs: 1000,
      hasPendingTimer: true,
      totalFlushes: 0,
      backstopFlushes: 0,
      lifecycleFlushes: 0,
      lastFlushTrigger: null,
    });

    // Advance 349ms -> still not flushed
    h.clock.advanceBy(349);
    expect(h.persisted).toHaveLength(0);

    // Advance 1ms (350ms after step 4) -> single coalesced write of latest state
    h.clock.advanceBy(1);
    expect(h.persisted).toHaveLength(1);
    expect(h.persisted[0]).toEqual({ state: lastNext, trigger: 'debounced_timer' });
    expect(h.controller.getSnapshot()).toEqual({
      dirty: false,
      dirtySteps: 0,
      firstDirtyAtMs: null,
      hasPendingTimer: false,
      totalFlushes: 1,
      backstopFlushes: 0,
      lifecycleFlushes: 0,
      lastFlushTrigger: 'debounced_timer',
    });
  });

  it('defers debounced timer during held continuous movement and flushes after notifyMovementStopped re-arms', () => {
    const h = createHarness({ continuousMovement: true });

    let latestState = BASE_RUN;
    for (let i = 0; i < 3; i++) {
      const { prev, next, input } = makeExploreMovePair(i);
      h.controller.handleStep(prev, next, input);
      latestState = next;
      h.clock.advanceBy(100);
    }

    // Timer fires 350ms after last step while continuous movement is still active (< 2500ms) -> deferred
    h.clock.advanceBy(350);
    expect(h.persisted).toHaveLength(0);
    expect(h.controller.getSnapshot()).toEqual({
      dirty: true,
      dirtySteps: 3,
      firstDirtyAtMs: 1000,
      hasPendingTimer: false,
      totalFlushes: 0,
      backstopFlushes: 0,
      lifecycleFlushes: 0,
      lastFlushTrigger: null,
    });

    // Player stops moving -> notifyMovementStopped re-arms debounce timer
    h.setContinuousMovement(false);
    const updatedState = makeState({ ...latestState, tick: 99 });
    expect(h.controller.notifyMovementStopped(updatedState)).toBe(false);
    expect(h.persisted).toHaveLength(0);
    expect(h.controller.getSnapshot().hasPendingTimer).toBe(true);

    // 350ms later -> timer flushes updatedState
    h.clock.advanceBy(350);
    expect(h.persisted).toHaveLength(1);
    expect(h.persisted[0]).toEqual({ state: updatedState, trigger: 'movement_stopped' });
    expect(h.controller.getSnapshot()).toEqual({
      dirty: false,
      dirtySteps: 0,
      firstDirtyAtMs: null,
      hasPendingTimer: false,
      totalFlushes: 1,
      backstopFlushes: 0,
      lifecycleFlushes: 0,
      lastFlushTrigger: 'movement_stopped',
    });

    // Calling notifyMovementStopped when clean is a no-op
    expect(h.controller.notifyMovementStopped(updatedState)).toBe(false);
    expect(h.controller.getSnapshot().hasPendingTimer).toBe(false);
    expect(h.persisted).toHaveLength(1);
  });

  it('flushes immediately inside notifyMovementStopped if maxDirtyMs elapsed while movement was held', () => {
    const h = createHarness({ continuousMovement: true });
    const { prev, next, input } = makeExploreMovePair(0);
    h.controller.handleStep(prev, next, input);

    // Timer fires at +350ms (deferred), then player holds against wall until +2600ms
    h.clock.advanceBy(2600);
    expect(h.persisted).toHaveLength(0);

    h.setContinuousMovement(false);
    expect(h.controller.notifyMovementStopped()).toBe(true);
    expect(h.persisted).toHaveLength(1);
    expect(h.persisted[0]).toEqual({ state: next, trigger: 'max_dirty_ms_backstop' });
    expect(h.controller.getSnapshot()).toEqual({
      dirty: false,
      dirtySteps: 0,
      firstDirtyAtMs: null,
      hasPendingTimer: false,
      totalFlushes: 1,
      backstopFlushes: 1,
      lifecycleFlushes: 0,
      lastFlushTrigger: 'max_dirty_ms_backstop',
    });
  });

  it('forces synchronous maxDirtySteps backstop flush at step 12 even during continuous movement', () => {
    const h = createHarness({ continuousMovement: true });

    // Walk 11 steps spaced 50ms apart (550ms total << 2500ms)
    for (let i = 0; i < 11; i++) {
      const { prev, next, input } = makeExploreMovePair(i);
      const outcome = h.controller.handleStep(prev, next, input);
      expect(outcome.flushed).toBe(false);
      expect(outcome.scheduledTimer).toBe(true);
      h.clock.advanceBy(50);
    }
    expect(h.persisted).toHaveLength(0);
    expect(h.controller.getSnapshot().dirtySteps).toBe(11);

    // Step 12 triggers synchronous backstop immediately
    const step12 = makeExploreMovePair(11);
    const step12Outcome = h.controller.handleStep(step12.prev, step12.next, step12.input);
    expect(step12Outcome).toEqual({
      decision: { kind: 'debounced', reason: 'explore_step', isTerminalTransition: false },
      flushed: true,
      writeOk: true,
      trigger: 'max_dirty_steps_backstop',
      scheduledTimer: false,
      blockedByGuard: false,
    });
    expect(h.persisted).toHaveLength(1);
    expect(h.persisted[0]).toEqual({ state: step12.next, trigger: 'max_dirty_steps_backstop' });
    expect(h.clock.activeTimerCount()).toBe(0);
    expect(h.controller.getSnapshot()).toEqual({
      dirty: false,
      dirtySteps: 0,
      firstDirtyAtMs: null,
      hasPendingTimer: false,
      totalFlushes: 1,
      backstopFlushes: 1,
      lifecycleFlushes: 0,
      lastFlushTrigger: 'max_dirty_steps_backstop',
    });

    // Continuing another 12 steps forces a second backstop flush at step 24
    for (let i = 12; i < 24; i++) {
      h.clock.advanceBy(50);
      const { prev, next, input } = makeExploreMovePair(i);
      h.controller.handleStep(prev, next, input);
    }
    expect(h.persisted).toHaveLength(2);
    expect(h.persisted[1]!.trigger).toBe('max_dirty_steps_backstop');
    expect(h.controller.getSnapshot().backstopFlushes).toBe(2);
  });

  it('forces synchronous maxDirtyMs backstop flush at >= 2500ms during continuous movement (on step AND on timer wakeup)', () => {
    // 1. Triggered synchronously on step
    {
      const h = createHarness({ continuousMovement: true });
      const stepTimes = [0, 650, 1300, 1950, 2600]; // 5 steps < 12, 2600ms >= 2500ms
      let prevTime = 0;
      for (let i = 0; i < stepTimes.length; i++) {
        const dt = stepTimes[i]! - prevTime;
        if (dt > 0) {
          h.clock.advanceBy(dt);
        }
        prevTime = stepTimes[i]!;
        const { prev, next, input } = makeExploreMovePair(i);
        const outcome = h.controller.handleStep(prev, next, input);
        if (i < stepTimes.length - 1) {
          expect(outcome.flushed).toBe(false);
        } else {
          expect(outcome).toEqual({
            decision: { kind: 'debounced', reason: 'explore_step', isTerminalTransition: false },
            flushed: true,
            writeOk: true,
            trigger: 'max_dirty_ms_backstop',
            scheduledTimer: false,
            blockedByGuard: false,
          });
          expect(h.persisted).toEqual([{ state: next, trigger: 'max_dirty_ms_backstop' }]);
        }
      }
      expect(h.controller.getSnapshot()).toEqual({
        dirty: false,
        dirtySteps: 0,
        firstDirtyAtMs: null,
        hasPendingTimer: false,
        totalFlushes: 1,
        backstopFlushes: 1,
        lifecycleFlushes: 0,
        lastFlushTrigger: 'max_dirty_ms_backstop',
      });
    }

    // 2. Triggered on debounce timer wakeup while continuous movement is still active
    {
      const h = createHarness({ continuousMovement: true });
      const s1 = makeExploreMovePair(0);
      h.controller.handleStep(s1.prev, s1.next, s1.input); // t = 1000 (firstDirtyAtMs = 1000)

      // Advance 2300ms (t = 3300); first timer fired at t = 1350 and deferred
      h.clock.advanceBy(2300);
      expect(h.persisted).toHaveLength(0);

      // Step 2 at t = 3300 (elapsed 2300ms < 2500ms) arms timer for t = 3650
      const s2 = makeExploreMovePair(1);
      const outcome2 = h.controller.handleStep(s2.prev, s2.next, s2.input);
      expect(outcome2.flushed).toBe(false);
      expect(outcome2.scheduledTimer).toBe(true);

      // Timer wakes at t = 3650 while continuous movement is STILL active: elapsed = 2650ms >= 2500ms -> backstop flush!
      h.clock.advanceBy(350);
      expect(h.persisted).toEqual([{ state: s2.next, trigger: 'max_dirty_ms_backstop' }]);
      expect(h.controller.getSnapshot()).toEqual({
        dirty: false,
        dirtySteps: 0,
        firstDirtyAtMs: null,
        hasPendingTimer: false,
        totalFlushes: 1,
        backstopFlushes: 1,
        lifecycleFlushes: 0,
        lastFlushTrigger: 'max_dirty_ms_backstop',
      });
    }
  });

  it('cancels pending debounced timer and resets dirty counters on immediate and terminal events without duplicate writes', () => {
    // Immediate transition cancels pending debounced timer
    {
      const h = createHarness();
      const s1 = makeExploreMovePair(0);
      const s2 = makeExploreMovePair(1);
      h.controller.handleStep(s1.prev, s1.next, s1.input);
      h.clock.advanceBy(100);
      h.controller.handleStep(s2.prev, s2.next, s2.input);
      expect(h.controller.getSnapshot().hasPendingTimer).toBe(true);
      expect(h.controller.getSnapshot().dirtySteps).toBe(2);

      const battleNext = makeState({ phase: 'battle', floor: 1, tick: 20, lastEvents: [] });
      const immediateOutcome = h.controller.handleStep(s2.next, battleNext, {
        type: 'move',
        dir: 'right',
      });
      expect(immediateOutcome).toEqual({
        decision: { kind: 'immediate', reason: 'phase_changed', isTerminalTransition: false },
        flushed: true,
        writeOk: true,
        trigger: 'immediate',
        scheduledTimer: false,
        blockedByGuard: false,
      });
      expect(h.clock.activeTimerCount()).toBe(0);
      expect(h.persisted).toEqual([{ state: battleNext, trigger: 'immediate' }]);
      expect(h.controller.getSnapshot()).toEqual({
        dirty: false,
        dirtySteps: 0,
        firstDirtyAtMs: null,
        hasPendingTimer: false,
        totalFlushes: 1,
        backstopFlushes: 0,
        lifecycleFlushes: 0,
        lastFlushTrigger: 'immediate',
      });

      // Advancing clock long past debounce window produces zero duplicate writes
      h.clock.advanceBy(10_000);
      expect(h.persisted).toHaveLength(1);
    }

    // Terminal transition cancels pending debounced timer and clears run slot exactly once
    {
      const h = createHarness();
      const s1 = makeExploreMovePair(0);
      h.controller.handleStep(s1.prev, s1.next, s1.input);
      expect(h.controller.getSnapshot().hasPendingTimer).toBe(true);

      const gameoverState = makeState({ phase: 'gameover', floor: 1, lastEvents: [] });
      const termOutcome = h.controller.handleStep(s1.next, gameoverState, { type: 'wait' });
      expect(termOutcome).toEqual({
        decision: {
          kind: 'terminal_settle',
          reason: 'terminal_transition',
          isTerminalTransition: true,
        },
        flushed: true,
        writeOk: true,
        trigger: 'terminal_settle',
        scheduledTimer: false,
        blockedByGuard: false,
      });
      expect(h.persisted).toHaveLength(0);
      expect(h.cleared).toEqual([{ state: gameoverState, trigger: 'terminal_settle' }]);
      expect(h.clock.activeTimerCount()).toBe(0);
      expect(h.controller.getSnapshot()).toEqual({
        dirty: false,
        dirtySteps: 0,
        firstDirtyAtMs: null,
        hasPendingTimer: false,
        totalFlushes: 1,
        backstopFlushes: 0,
        lifecycleFlushes: 0,
        lastFlushTrigger: 'terminal_settle',
      });

      // Already-terminal step does not invoke clearTerminalRun again
      const repeatTerminal = h.controller.handleStep(gameoverState, gameoverState, { type: 'wait' });
      expect(repeatTerminal).toEqual({
        decision: {
          kind: 'terminal_settle',
          reason: 'already_terminal',
          isTerminalTransition: false,
        },
        flushed: false,
        writeOk: null,
        trigger: null,
        scheduledTimer: false,
        blockedByGuard: false,
      });
      expect(h.cleared).toHaveLength(1);

      // Advancing clock produces zero stale writes
      h.clock.advanceBy(10_000);
      expect(h.persisted).toHaveLength(0);
      expect(h.cleared).toHaveLength(1);
    }
  });

  it('flushes synchronously on all 4 lifecycle events when dirty, skips redundant writes when clean, and clears timers', () => {
    const events: readonly AutosaveLifecycleEvent[] = [
      'pagehide',
      'visibility_hidden',
      'beforeunload',
      'dispose',
    ];

    for (const event of events) {
      const h = createHarness();
      const expectedTrigger = `lifecycle_${event}` as AutosaveFlushTrigger;

      // Clean state -> skips redundant write
      expect(h.controller.handleLifecycleEvent(event, BASE_RUN)).toBe(false);
      expect(h.persisted).toHaveLength(0);
      expect(h.controller.getSnapshot().lifecycleFlushes).toBe(0);

      // Dirty state with pending timer -> cancels timer & flushes synchronously
      const s1 = makeExploreMovePair(0);
      h.controller.handleStep(s1.prev, s1.next, s1.input);
      expect(h.clock.activeTimerCount()).toBe(1);

      expect(h.controller.handleLifecycleEvent(event)).toBe(true);
      expect(h.clock.activeTimerCount()).toBe(0);
      expect(h.persisted).toEqual([{ state: s1.next, trigger: expectedTrigger }]);
      expect(h.controller.getSnapshot()).toEqual({
        dirty: false,
        dirtySteps: 0,
        firstDirtyAtMs: null,
        hasPendingTimer: false,
        totalFlushes: 1,
        backstopFlushes: 0,
        lifecycleFlushes: 1,
        lastFlushTrigger: expectedTrigger,
      });

      // Second immediate lifecycle call is clean -> skipped
      expect(h.controller.handleLifecycleEvent(event, s1.next)).toBe(false);
      expect(h.persisted).toHaveLength(1);

      // Advancing clock yields zero duplicate writes
      h.clock.advanceBy(5000);
      expect(h.persisted).toHaveLength(1);
    }

    // Lifecycle event with explicit non-terminal currentState while dirty uses provided state
    {
      const hExplicit = createHarness();
      const s1 = makeExploreMovePair(0);
      hExplicit.controller.handleStep(s1.prev, s1.next, s1.input);
      const fresherState = makeState({ ...s1.next, tick: 777 });
      expect(hExplicit.controller.handleLifecycleEvent('beforeunload', fresherState)).toBe(true);
      expect(hExplicit.persisted).toEqual([
        { state: fresherState, trigger: 'lifecycle_beforeunload' },
      ]);
    }

    // Lifecycle event with explicit terminal currentState while dirty clears terminal run instead of persisting it
    const h = createHarness();
    const s1 = makeExploreMovePair(0);
    h.controller.handleStep(s1.prev, s1.next, s1.input);
    const victoryState = makeState({ phase: 'victory', floor: 6 });
    expect(h.controller.handleLifecycleEvent('pagehide', victoryState)).toBe(true);
    expect(h.persisted).toHaveLength(0);
    expect(h.cleared).toEqual([{ state: victoryState, trigger: 'lifecycle_pagehide' }]);
    expect(h.controller.getSnapshot().lifecycleFlushes).toBe(1);
  });

  it('rejects prototype keys and invalid lifecycle events cleanly without cancelling timers or writing (P1-6)', () => {
    const h = createHarness();
    const s1 = makeExploreMovePair(0);
    h.controller.handleStep(s1.prev, s1.next, s1.input);
    expect(h.clock.activeTimerCount()).toBe(1);

    const invalidEvents: unknown[] = [
      'toString',
      'constructor',
      '__proto__',
      'valueOf',
      'hasOwnProperty',
      'invalid',
      '',
      null,
      undefined,
      123,
      {},
    ];

    for (const badEvent of invalidEvents) {
      expect(
        h.controller.handleLifecycleEvent(badEvent as AutosaveLifecycleEvent, s1.next),
        `badEvent=${String(badEvent)}`,
      ).toBe(false);
    }

    // Pending debounce timer & dirty state remain intact, zero writes performed
    expect(h.persisted).toHaveLength(0);
    expect(h.cleared).toHaveLength(0);
    expect(h.clock.activeTimerCount()).toBe(1);
    expect(h.controller.getSnapshot()).toEqual({
      dirty: true,
      dirtySteps: 1,
      firstDirtyAtMs: 1000,
      hasPendingTimer: true,
      totalFlushes: 0,
      backstopFlushes: 0,
      lifecycleFlushes: 0,
      lastFlushTrigger: null,
    });
  });

  it('honors custom config overrides, falsy timer handles (0), existing pending timers on movement stop, and default optional callbacks', () => {
    // Custom config overrides: debounceMs=120, maxDirtySteps=3, maxDirtyMs=500
    {
      const h = createHarness({
        config: { debounceMs: 120, maxDirtySteps: 3, maxDirtyMs: 500 },
        continuousMovement: true,
      });
      for (let i = 0; i < 2; i++) {
        const { prev, next, input } = makeExploreMovePair(i);
        expect(h.controller.handleStep(prev, next, input).flushed).toBe(false);
        h.clock.advanceBy(40);
      }
      const step3 = makeExploreMovePair(2);
      const out3 = h.controller.handleStep(step3.prev, step3.next, step3.input);
      expect(out3.flushed).toBe(true);
      expect(out3.trigger).toBe('max_dirty_steps_backstop');
      expect(h.persisted).toHaveLength(1);
    }

    // notifyMovementStopped while debounce timer is already pending updates latest state without re-arming
    {
      const h = createHarness({ continuousMovement: true });
      const s1 = makeExploreMovePair(0);
      h.controller.handleStep(s1.prev, s1.next, s1.input);
      const scheduledBefore = h.clock.scheduledCount;

      h.clock.advanceBy(100);
      h.setContinuousMovement(false);
      const fresher = makeState({ ...s1.next, tick: 123 });
      expect(h.controller.notifyMovementStopped(fresher)).toBe(false);
      expect(h.clock.scheduledCount).toBe(scheduledBefore);

      // Existing timer fires 250ms later with fresher state
      h.clock.advanceBy(250);
      expect(h.persisted).toEqual([{ state: fresher, trigger: 'debounced_timer' }]);
    }

    // notifyMovementStopped flushes immediately with max_dirty_steps_backstop if prior backstop failed and storage recovered
    {
      const h = createHarness({
        config: { maxDirtySteps: 2 },
        continuousMovement: true,
        persistReturn: false,
      });
      const s1 = makeExploreMovePair(0);
      const s2 = makeExploreMovePair(1);
      h.controller.handleStep(s1.prev, s1.next, s1.input);
      const failOut = h.controller.handleStep(s2.prev, s2.next, s2.input);
      expect(failOut.flushed).toBe(false);
      expect(failOut.writeOk).toBe(false);
      expect(h.controller.getSnapshot().dirtySteps).toBe(2);

      h.setContinuousMovement(false);
      h.setPersistReturn(true);
      expect(h.controller.notifyMovementStopped()).toBe(true);
      expect(h.persisted[h.persisted.length - 1]).toEqual({
        state: s2.next,
        trigger: 'max_dirty_steps_backstop',
      });
      expect(h.controller.getSnapshot().dirty).toBe(false);
    }

    // Falsy timer handle (0) is tracked and cleared properly, and omitted optional callbacks use safe defaults
    {
      const clearedHandles: unknown[] = [];
      let pendingFn: (() => void) | null = null;
      const persisted: RunState[] = [];
      const ctrl = createAutosaveController({
        scheduleTimer: (fn) => {
          pendingFn = fn;
          return 0; // falsy handle!
        },
        clearTimer: (handle) => {
          clearedHandles.push(handle);
          pendingFn = null;
        },
        persistRun: (state) => {
          persisted.push(state);
          return true;
        },
        clearTerminalRun: () => true,
      });

      const s1 = makeExploreMovePair(0);
      ctrl.handleStep(s1.prev, s1.next, s1.input);
      expect(ctrl.getSnapshot().hasPendingTimer).toBe(true);
      expect(typeof ctrl.getSnapshot().firstDirtyAtMs).toBe('number');

      ctrl.cancelPending();
      expect(clearedHandles).toEqual([0]);
      expect(ctrl.getSnapshot().hasPendingTimer).toBe(false);
      expect(pendingFn).toBeNull();

      // Re-arm and fire
      const s2 = makeExploreMovePair(1);
      ctrl.handleStep(s2.prev, s2.next, s2.input);
      expect(pendingFn).not.toBeNull();
      pendingFn!();
      expect(persisted).toEqual([s2.next]);
      expect(ctrl.getSnapshot().dirty).toBe(false);
    }
  });

  it('supports flushManual, cancelPending, and reset cleanly', () => {
    const h = createHarness();

    // flushManual writes non-terminal state synchronously even when clean
    const nonTerminal = makeState({ phase: 'explore', floor: 2, tick: 42 });
    expect(h.controller.flushManual(nonTerminal)).toBe(true);
    expect(h.persisted).toEqual([{ state: nonTerminal, trigger: 'manual' }]);
    expect(h.controller.getSnapshot().totalFlushes).toBe(1);
    expect(h.controller.getSnapshot().lastFlushTrigger).toBe('manual');

    // cancelPending cancels pending timer while retaining dirty state for lifecycle flush
    const s1 = makeExploreMovePair(0);
    h.controller.handleStep(s1.prev, s1.next, s1.input);
    expect(h.controller.getSnapshot().hasPendingTimer).toBe(true);
    h.controller.cancelPending();
    expect(h.clock.activeTimerCount()).toBe(0);
    expect(h.controller.getSnapshot().hasPendingTimer).toBe(false);
    expect(h.controller.getSnapshot().dirty).toBe(true);
    h.clock.advanceBy(5000);
    expect(h.persisted).toHaveLength(1);

    // flushManual on terminal state clears terminal run and cancels dirty state
    const victoryState = makeState({ phase: 'victory', floor: 6 });
    expect(h.controller.flushManual(victoryState)).toBe(true);
    expect(h.cleared).toEqual([{ state: victoryState, trigger: 'manual' }]);
    expect(h.controller.getSnapshot().dirty).toBe(false);
    expect(h.controller.getSnapshot().totalFlushes).toBe(2);

    // flushManual with nullish state never throws and never cancels an active debounce timer (P2)
    h.controller.handleStep(s1.prev, s1.next, s1.input);
    const cancelledBeforeInvalidManual = h.clock.cancelledCount;
    expect(h.clock.activeTimerCount()).toBe(1);
    expect(h.controller.getSnapshot().hasPendingTimer).toBe(true);
    expect(h.controller.flushManual(null as unknown as RunState)).toBe(false);
    expect(h.controller.flushManual(undefined as unknown as RunState)).toBe(false);
    expect(h.clock.cancelledCount).toBe(cancelledBeforeInvalidManual);
    expect(h.clock.activeTimerCount()).toBe(1);
    expect(h.controller.getSnapshot().hasPendingTimer).toBe(true);
    h.clock.advanceBy(350);
    expect(h.persisted).toHaveLength(2);
    expect(h.persisted[1]).toEqual({ state: s1.next, trigger: 'debounced_timer' });

    // reset zeroes all telemetry and cancels pending timers
    h.controller.handleStep(s1.prev, s1.next, s1.input);
    h.controller.reset();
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
  });

  it('guarantees zero writes across all paths when canPersistRun() returns false and preserves/clears dirty state across dynamic toggles (P1-5)', () => {
    const h = createHarness({ canPersist: false, continuousMovement: true });

    // Exceed both step backstop (15 > 12) and ms backstop (3000 > 2500)
    for (let i = 0; i < 15; i++) {
      const { prev, next, input } = makeExploreMovePair(i);
      const outcome = h.controller.handleStep(prev, next, input);
      expect(outcome.flushed).toBe(false);
      expect(outcome.blockedByGuard).toBe(true);
      expect(outcome.scheduledTimer).toBe(false);
      h.clock.advanceBy(250);
    }

    // Immediate step while clean stays clean
    const battleState = makeState({ phase: 'battle', floor: 1 });
    const immOutcome = h.controller.handleStep(BASE_RUN, battleState, { type: 'move', dir: 'right' });
    expect(immOutcome.flushed).toBe(false);
    expect(immOutcome.blockedByGuard).toBe(true);
    expect(h.controller.getSnapshot().dirty).toBe(false);

    // Terminal transition
    const gameoverState = makeState({ phase: 'gameover', floor: 1 });
    const termOutcome = h.controller.handleStep(battleState, gameoverState, { type: 'wait' });
    expect(termOutcome.flushed).toBe(false);
    expect(termOutcome.blockedByGuard).toBe(true);

    // Movement stopped, all lifecycle events, and manual flush
    expect(h.controller.notifyMovementStopped(BASE_RUN)).toBe(false);
    expect(h.controller.handleLifecycleEvent('pagehide', BASE_RUN)).toBe(false);
    expect(h.controller.handleLifecycleEvent('visibility_hidden', BASE_RUN)).toBe(false);
    expect(h.controller.handleLifecycleEvent('beforeunload', BASE_RUN)).toBe(false);
    expect(h.controller.handleLifecycleEvent('dispose', BASE_RUN)).toBe(false);
    expect(h.controller.flushManual(BASE_RUN)).toBe(false);
    expect(h.controller.flushManual(gameoverState)).toBe(false);

    h.clock.advanceBy(10_000);
    expect(h.persisted).toHaveLength(0);
    expect(h.cleared).toHaveLength(0);
    expect(h.clock.scheduledCount).toBe(0);
    expect(h.clock.cancelledCount).toBe(0);
    expect(h.controller.getSnapshot().totalFlushes).toBe(0);

    // Dynamic guard flip 1: armed while allowed, flipped to false before timer fires -> zero writes
    {
      const h2 = createHarness({ canPersist: true });
      const s1 = makeExploreMovePair(0);
      h2.controller.handleStep(s1.prev, s1.next, s1.input);
      h2.setCanPersist(false);
      h2.clock.advanceBy(500);
      expect(h2.persisted).toHaveLength(0);
      expect(h2.controller.getSnapshot().totalFlushes).toBe(0);
    }

    // Dynamic guard flip 2 (P1-5): immediate step while ALREADY dirty and !canPersistRun()
    // cancels pending timer, preserves dirty state, and updates latestDirtyState = nextState
    {
      const h3 = createHarness({ canPersist: true });
      const s1 = makeExploreMovePair(0);
      h3.controller.handleStep(s1.prev, s1.next, s1.input);
      expect(h3.clock.activeTimerCount()).toBe(1);

      h3.setCanPersist(false);
      const battleNext = makeState({ phase: 'battle', floor: 1, tick: 55, lastEvents: [] });
      const blockedImm = h3.controller.handleStep(s1.next, battleNext, {
        type: 'move',
        dir: 'right',
      });
      expect(blockedImm).toEqual({
        decision: { kind: 'immediate', reason: 'phase_changed', isTerminalTransition: false },
        flushed: false,
        writeOk: null,
        trigger: null,
        scheduledTimer: false,
        blockedByGuard: true,
      });
      expect(h3.clock.activeTimerCount()).toBe(0);
      expect(h3.controller.getSnapshot()).toEqual({
        dirty: true,
        dirtySteps: 1,
        firstDirtyAtMs: 1000,
        hasPendingTimer: false,
        totalFlushes: 0,
        backstopFlushes: 0,
        lifecycleFlushes: 0,
        lastFlushTrigger: null,
      });

      // Later when persistence resumes, lifecycle flush persists the fresher battleNext snapshot!
      h3.setCanPersist(true);
      expect(h3.controller.handleLifecycleEvent('pagehide')).toBe(true);
      expect(h3.persisted).toEqual([{ state: battleNext, trigger: 'lifecycle_pagehide' }]);
    }

    // Dynamic guard flip 3 (P1-5): notifyMovementStopped(terminal) while !canPersistRun()
    // cancels pending timer AND clears dirty state so stale pre-terminal state never persists later
    {
      const h4 = createHarness({ canPersist: true });
      const s1 = makeExploreMovePair(0);
      h4.controller.handleStep(s1.prev, s1.next, s1.input);
      expect(h4.clock.activeTimerCount()).toBe(1);

      h4.setCanPersist(false);
      const victoryState = makeState({ phase: 'victory', floor: 5 });
      expect(h4.controller.notifyMovementStopped(victoryState)).toBe(false);
      expect(h4.clock.activeTimerCount()).toBe(0);
      expect(h4.persisted).toHaveLength(0);
      expect(h4.cleared).toHaveLength(0);
      expect(h4.controller.getSnapshot().dirty).toBe(false);

      // Re-enabling guard and firing lifecycle does NOT resurrect or write stale pre-terminal explore state
      h4.setCanPersist(true);
      h4.clock.advanceBy(1000);
      expect(h4.controller.handleLifecycleEvent('pagehide')).toBe(false);
      expect(h4.persisted).toHaveLength(0);
      expect(h4.cleared).toHaveLength(0);
    }

    // Dynamic guard flip 4 (P1-5): notifyMovementStopped(fresherNonTerminal) while dirty & !canPersistRun()
    // cancels pending timer and updates latestDirtyState so stale timers never overwrite fresher state
    {
      const h5 = createHarness({ canPersist: true });
      const s1 = makeExploreMovePair(0);
      h5.controller.handleStep(s1.prev, s1.next, s1.input);
      expect(h5.clock.activeTimerCount()).toBe(1);

      h5.setCanPersist(false);
      const fresherExplore = makeState({ phase: 'explore', floor: 1, tick: 333 });
      expect(h5.controller.notifyMovementStopped(fresherExplore)).toBe(false);
      expect(h5.clock.activeTimerCount()).toBe(0);
      expect(h5.controller.getSnapshot().dirty).toBe(true);
      expect(h5.controller.getSnapshot().hasPendingTimer).toBe(false);

      // Re-enable guard before old timer would have fired: no stale timer exists
      h5.setCanPersist(true);
      h5.clock.advanceBy(1000);
      expect(h5.persisted).toHaveLength(0);

      // Subsequent lifecycle flush persists fresherExplore (not stale s1.next)
      expect(h5.controller.handleLifecycleEvent('visibility_hidden')).toBe(true);
      expect(h5.persisted).toEqual([
        { state: fresherExplore, trigger: 'lifecycle_visibility_hidden' },
      ]);
    }

    // Dynamic guard flip 5 (P1 — debounced branch): true -> false -> true never lets stale s1 timer overwrite s2,
    // and subsequent pagehide / notifyMovementStopped() persists fresher s2 (not stale s1)
    {
      // Scenario A + B1 (pagehide)
      const h6 = createHarness({ canPersist: true });
      const s1 = makeExploreMovePair(0);
      const s2 = makeExploreMovePair(1);
      h6.controller.handleStep(s1.prev, s1.next, s1.input);
      expect(h6.clock.activeTimerCount()).toBe(1);
      expect(h6.controller.getSnapshot().hasPendingTimer).toBe(true);

      h6.setCanPersist(false);
      const blockedDebounced = h6.controller.handleStep(s2.prev, s2.next, s2.input);
      expect(blockedDebounced).toEqual({
        decision: { kind: 'debounced', reason: 'explore_step', isTerminalTransition: false },
        flushed: false,
        writeOk: null,
        trigger: null,
        scheduledTimer: false,
        blockedByGuard: true,
      });
      expect(h6.clock.activeTimerCount()).toBe(0);
      expect(h6.controller.getSnapshot().dirty).toBe(true);
      expect(h6.controller.getSnapshot().hasPendingTimer).toBe(false);

      // Guard flips back true before s1's old 350ms deadline: stale s1 timer MUST NOT fire!
      h6.setCanPersist(true);
      h6.clock.advanceBy(1000);
      expect(h6.persisted).toHaveLength(0);

      // Subsequent pagehide persists fresher s2.next (not stale s1.next)
      expect(h6.controller.handleLifecycleEvent('pagehide')).toBe(true);
      expect(h6.persisted).toEqual([{ state: s2.next, trigger: 'lifecycle_pagehide' }]);

      // Scenario B2 (notifyMovementStopped re-arm flushes fresher s2.next)
      const h7 = createHarness({ canPersist: true });
      h7.controller.handleStep(s1.prev, s1.next, s1.input);
      h7.setCanPersist(false);
      expect(h7.controller.handleStep(s2.prev, s2.next, s2.input).blockedByGuard).toBe(true);
      expect(h7.clock.activeTimerCount()).toBe(0);

      h7.setCanPersist(true);
      expect(h7.controller.notifyMovementStopped()).toBe(false);
      expect(h7.controller.getSnapshot().hasPendingTimer).toBe(true);
      h7.clock.advanceBy(350);
      expect(h7.persisted).toEqual([{ state: s2.next, trigger: 'movement_stopped' }]);
    }

    // Dynamic guard flip 6 (P2): handleLifecycleEvent & flushManual while dirty & !canPersistRun()
    // clear dirty on terminal state and update latestDirtyState on non-terminal state
    {
      // handleLifecycleEvent with fresher non-terminal state
      const hLifeNonTerm = createHarness({ canPersist: true });
      const s1 = makeExploreMovePair(0);
      hLifeNonTerm.controller.handleStep(s1.prev, s1.next, s1.input);
      hLifeNonTerm.setCanPersist(false);
      const fresherLife = makeState({ phase: 'explore', floor: 1, tick: 404 });
      expect(hLifeNonTerm.controller.handleLifecycleEvent('pagehide', fresherLife)).toBe(false);
      expect(hLifeNonTerm.clock.activeTimerCount()).toBe(0);
      expect(hLifeNonTerm.controller.getSnapshot().dirty).toBe(true);
      hLifeNonTerm.setCanPersist(true);
      expect(hLifeNonTerm.controller.handleLifecycleEvent('dispose')).toBe(true);
      expect(hLifeNonTerm.persisted).toEqual([
        { state: fresherLife, trigger: 'lifecycle_dispose' },
      ]);

      // handleLifecycleEvent with terminal state clears dirty even when !canPersistRun()
      const hLifeTerm = createHarness({ canPersist: true });
      hLifeTerm.controller.handleStep(s1.prev, s1.next, s1.input);
      hLifeTerm.setCanPersist(false);
      expect(
        hLifeTerm.controller.handleLifecycleEvent(
          'pagehide',
          makeState({ phase: 'gameover', floor: 2 }),
        ),
      ).toBe(false);
      expect(hLifeTerm.clock.activeTimerCount()).toBe(0);
      expect(hLifeTerm.controller.getSnapshot().dirty).toBe(false);
      hLifeTerm.setCanPersist(true);
      expect(hLifeTerm.controller.handleLifecycleEvent('dispose')).toBe(false);
      expect(hLifeTerm.persisted).toHaveLength(0);
      expect(hLifeTerm.cleared).toHaveLength(0);

      // flushManual with fresher non-terminal state while dirty & !canPersistRun()
      const hManualNonTerm = createHarness({ canPersist: true });
      hManualNonTerm.controller.handleStep(s1.prev, s1.next, s1.input);
      hManualNonTerm.setCanPersist(false);
      const fresherManual = makeState({ phase: 'explore', floor: 1, tick: 505 });
      expect(hManualNonTerm.controller.flushManual(fresherManual)).toBe(false);
      expect(hManualNonTerm.clock.activeTimerCount()).toBe(0);
      expect(hManualNonTerm.controller.getSnapshot().dirty).toBe(true);
      hManualNonTerm.setCanPersist(true);
      expect(hManualNonTerm.controller.handleLifecycleEvent('pagehide')).toBe(true);
      expect(hManualNonTerm.persisted).toEqual([
        { state: fresherManual, trigger: 'lifecycle_pagehide' },
      ]);

      // flushManual with terminal state while dirty & !canPersistRun() clears dirty
      const hManualTerm = createHarness({ canPersist: true });
      hManualTerm.controller.handleStep(s1.prev, s1.next, s1.input);
      hManualTerm.setCanPersist(false);
      expect(
        hManualTerm.controller.flushManual(makeState({ phase: 'victory', floor: 6 })),
      ).toBe(false);
      expect(hManualTerm.clock.activeTimerCount()).toBe(0);
      expect(hManualTerm.controller.getSnapshot().dirty).toBe(false);
      hManualTerm.setCanPersist(true);
      expect(hManualTerm.controller.handleLifecycleEvent('pagehide')).toBe(false);
      expect(hManualTerm.persisted).toHaveLength(0);
      expect(hManualTerm.cleared).toHaveLength(0);
    }
  });

  it('handles failed or throwing persistRun / clearTerminalRun cleanly while keeping dirty awareness accurate', () => {
    // 1. Debounced timer write fails -> no crash, dirty retained, recovers cleanly on lifecycle flush
    {
      const h = createHarness({ persistReturn: false });
      const s1 = makeExploreMovePair(0);
      h.controller.handleStep(s1.prev, s1.next, s1.input);
      h.clock.advanceBy(350);

      expect(h.persisted).toHaveLength(1);
      expect(h.controller.getSnapshot()).toEqual({
        dirty: true,
        dirtySteps: 1,
        firstDirtyAtMs: 1000,
        hasPendingTimer: false,
        totalFlushes: 0,
        backstopFlushes: 0,
        lifecycleFlushes: 0,
        lastFlushTrigger: null,
      });

      // Storage recovers -> lifecycle flush persists the unsaved state and clears dirty
      h.setPersistReturn(true);
      expect(h.controller.handleLifecycleEvent('pagehide')).toBe(true);
      expect(h.persisted).toHaveLength(2);
      expect(h.persisted[1]).toEqual({ state: s1.next, trigger: 'lifecycle_pagehide' });
      expect(h.controller.getSnapshot()).toEqual({
        dirty: false,
        dirtySteps: 0,
        firstDirtyAtMs: null,
        hasPendingTimer: false,
        totalFlushes: 1,
        backstopFlushes: 0,
        lifecycleFlushes: 1,
        lastFlushTrigger: 'lifecycle_pagehide',
      });
    }

    // 2. Immediate write returning false keeps dirty=true without crashing, then recovers on flushManual
    {
      const h = createHarness({ persistReturn: false });
      const battleState = makeState({ phase: 'battle', floor: 1, tick: 7 });
      const outcome = h.controller.handleStep(BASE_RUN, battleState, { type: 'move', dir: 'right' });
      expect(outcome).toEqual({
        decision: { kind: 'immediate', reason: 'phase_changed', isTerminalTransition: false },
        flushed: false,
        writeOk: false,
        trigger: 'immediate',
        scheduledTimer: false,
        blockedByGuard: false,
      });
      expect(h.controller.getSnapshot().dirty).toBe(true);
      expect(h.controller.getSnapshot().totalFlushes).toBe(0);

      h.setPersistReturn(true);
      expect(h.controller.flushManual(battleState)).toBe(true);
      expect(h.controller.getSnapshot().dirty).toBe(false);
      expect(h.controller.getSnapshot().totalFlushes).toBe(1);
    }

    // 3. Throwing persistRun is caught safely without crashing
    {
      const persistSpy = vi.fn(() => {
        throw new Error('QuotaExceededError');
      });
      const h = createHarness({ persistImpl: persistSpy });
      const s1 = makeExploreMovePair(0);
      h.controller.handleStep(s1.prev, s1.next, s1.input);
      expect(() => h.clock.advanceBy(350)).not.toThrow();
      expect(persistSpy).toHaveBeenCalledTimes(1);
      expect(h.controller.getSnapshot().dirty).toBe(true);
      expect(h.controller.getSnapshot().totalFlushes).toBe(0);
    }

    // 4. Failed or throwing clearTerminalRun does not crash and never retains a terminal state as dirty
    {
      const h = createHarness({ clearReturn: false });
      const s1 = makeExploreMovePair(0);
      h.controller.handleStep(s1.prev, s1.next, s1.input);
      const gameoverState = makeState({ phase: 'gameover', floor: 1 });
      const outcome = h.controller.handleStep(s1.next, gameoverState, { type: 'wait' });
      expect(outcome.flushed).toBe(false);
      expect(outcome.writeOk).toBe(false);
      expect(h.controller.getSnapshot().dirty).toBe(false);
      expect(h.controller.getSnapshot().totalFlushes).toBe(0);

      const hThrow = createHarness({
        clearImpl: () => {
          throw new Error('ClearFailed');
        },
      });
      hThrow.controller.handleStep(s1.prev, s1.next, s1.input);
      expect(() => hThrow.controller.handleStep(s1.next, gameoverState, { type: 'wait' })).not.toThrow();
      expect(hThrow.controller.getSnapshot().dirty).toBe(false);
      expect(hThrow.controller.getSnapshot().totalFlushes).toBe(0);
    }
  });

  it('guards null/undefined options and throwing callbacks without crashing or getting stuck (P1-2)', () => {
    // 1. Null, undefined, and empty options never throw across all API methods
    for (const badOptions of [null, undefined, {}]) {
      const ctrl = createAutosaveController(badOptions as unknown as AutosaveControllerOptions);
      const s1 = makeExploreMovePair(0);
      expect(() => ctrl.handleStep(s1.prev, s1.next, s1.input)).not.toThrow();
      expect(ctrl.getSnapshot().hasPendingTimer).toBe(false);
      expect(ctrl.notifyMovementStopped(s1.next)).toBe(false);
      expect(ctrl.handleLifecycleEvent('pagehide', s1.next)).toBe(false);
      expect(ctrl.flushManual(s1.next)).toBe(false);
      expect(() => ctrl.cancelPending()).not.toThrow();
      expect(() => ctrl.reset()).not.toThrow();
      expect(ctrl.getSnapshot().dirty).toBe(false);
    }

    // 2. Non-function canPersistRun fails closed (false)
    {
      const persistSpy = vi.fn(() => true);
      const ctrl = createAutosaveController({
        scheduleTimer: () => 1,
        clearTimer: () => {},
        persistRun: persistSpy,
        clearTerminalRun: () => true,
        canPersistRun: 'not-a-function' as unknown as () => boolean,
      });
      const s1 = makeExploreMovePair(0);
      expect(ctrl.handleStep(s1.prev, s1.next, s1.input).blockedByGuard).toBe(true);
      expect(ctrl.flushManual(s1.next)).toBe(false);
      expect(persistSpy).not.toHaveBeenCalled();
    }

    // 3. Throwing canPersistRun fails closed (false) across all paths
    {
      const persistSpy = vi.fn(() => true);
      const clearSpy = vi.fn(() => true);
      const clock = new FakeTimerClock(1000);
      const ctrl = createAutosaveController({
        now: clock.now,
        scheduleTimer: clock.scheduleTimer,
        clearTimer: clock.clearTimer,
        persistRun: persistSpy,
        clearTerminalRun: clearSpy,
        canPersistRun: () => {
          throw new Error('guard boom');
        },
      });
      const s1 = makeExploreMovePair(0);
      const battleNext = makeState({ phase: 'battle', floor: 1 });
      const gameoverNext = makeState({ phase: 'gameover', floor: 1 });
      expect(ctrl.handleStep(s1.prev, s1.next, s1.input).blockedByGuard).toBe(true);
      expect(ctrl.handleStep(s1.next, battleNext, { type: 'move', dir: 'right' }).blockedByGuard).toBe(true);
      expect(ctrl.handleStep(battleNext, gameoverNext, { type: 'wait' }).blockedByGuard).toBe(true);
      expect(ctrl.notifyMovementStopped(s1.next)).toBe(false);
      expect(ctrl.handleLifecycleEvent('pagehide', s1.next)).toBe(false);
      expect(ctrl.flushManual(s1.next)).toBe(false);
      expect(persistSpy).not.toHaveBeenCalled();
      expect(clearSpy).not.toHaveBeenCalled();
    }

    // 4. Throwing isContinuousMovementActive fails safe (false) so timer still flushes cleanly
    {
      const clock = new FakeTimerClock(1000);
      const persisted: RunState[] = [];
      const ctrl = createAutosaveController({
        now: clock.now,
        scheduleTimer: clock.scheduleTimer,
        clearTimer: clock.clearTimer,
        persistRun: (state) => {
          persisted.push(state);
          return true;
        },
        clearTerminalRun: () => true,
        isContinuousMovementActive: () => {
          throw new Error('movement probe boom');
        },
      });
      const s1 = makeExploreMovePair(0);
      ctrl.handleStep(s1.prev, s1.next, s1.input);
      expect(() => clock.advanceBy(350)).not.toThrow();
      expect(persisted).toEqual([s1.next]);
      expect(ctrl.getSnapshot().dirty).toBe(false);
    }

    // 5. Throwing clearTimer never aborts cancelPending, immediate/lifecycle/manual flushes, or reset
    {
      const clock = new FakeTimerClock(1000);
      const persisted: Array<{ state: RunState; trigger: AutosaveFlushTrigger }> = [];
      const ctrl = createAutosaveController({
        now: clock.now,
        scheduleTimer: clock.scheduleTimer,
        clearTimer: () => {
          throw new Error('clearTimer boom');
        },
        persistRun: (state, trigger) => {
          persisted.push({ state, trigger });
          return true;
        },
        clearTerminalRun: () => true,
      });

      const s1 = makeExploreMovePair(0);
      ctrl.handleStep(s1.prev, s1.next, s1.input);
      expect(ctrl.getSnapshot().hasPendingTimer).toBe(true);

      // Immediate flush succeeds even though clearTimer throws
      const battleNext = makeState({ phase: 'battle', floor: 1 });
      const immOutcome = ctrl.handleStep(s1.next, battleNext, { type: 'move', dir: 'right' });
      expect(immOutcome.flushed).toBe(true);
      expect(immOutcome.writeOk).toBe(true);
      expect(ctrl.getSnapshot().hasPendingTimer).toBe(false);
      expect(persisted).toEqual([{ state: battleNext, trigger: 'immediate' }]);

      // Lifecycle flush & reset also complete cleanly despite throwing clearTimer
      const s2 = makeExploreMovePair(1);
      ctrl.handleStep(s2.prev, s2.next, s2.input);
      expect(ctrl.handleLifecycleEvent('dispose')).toBe(true);
      expect(persisted).toHaveLength(2);

      ctrl.handleStep(s2.prev, s2.next, s2.input);
      expect(() => ctrl.reset()).not.toThrow();
      expect(ctrl.getSnapshot()).toEqual({
        dirty: false,
        dirtySteps: 0,
        firstDirtyAtMs: null,
        hasPendingTimer: false,
        totalFlushes: 0,
        backstopFlushes: 0,
        lifecycleFlushes: 0,
        lastFlushTrigger: null,
      });

      // Advancing clock past all uncancelled host timers verifies timerGeneration suppresses all ghost callbacks
      clock.advanceBy(1000);
      expect(persisted).toHaveLength(2);
    }

    // 6. Throwing scheduleTimer resets hasPendingTimer/handle so controller is never stuck and recovers cleanly
    {
      const clock = new FakeTimerClock(1000);
      let shouldThrowSchedule = true;
      const persisted: Array<{ state: RunState; trigger: AutosaveFlushTrigger }> = [];
      const ctrl = createAutosaveController({
        now: clock.now,
        scheduleTimer: (fn, delayMs) => {
          if (shouldThrowSchedule) {
            throw new Error('scheduleTimer boom');
          }
          return clock.scheduleTimer(fn, delayMs);
        },
        clearTimer: clock.clearTimer,
        persistRun: (state, trigger) => {
          persisted.push({ state, trigger });
          return true;
        },
        clearTerminalRun: () => true,
      });

      const s1 = makeExploreMovePair(0);
      const out1 = ctrl.handleStep(s1.prev, s1.next, s1.input);
      expect(out1.flushed).toBe(false);
      expect(out1.scheduledTimer).toBe(false);
      expect(ctrl.getSnapshot().dirty).toBe(true);
      expect(ctrl.getSnapshot().hasPendingTimer).toBe(false);

      // Once scheduleTimer recovers, notifyMovementStopped can arm a timer and flush!
      shouldThrowSchedule = false;
      expect(ctrl.notifyMovementStopped()).toBe(false);
      expect(ctrl.getSnapshot().hasPendingTimer).toBe(true);
      clock.advanceBy(350);
      expect(persisted).toEqual([{ state: s1.next, trigger: 'movement_stopped' }]);
      expect(ctrl.getSnapshot().dirty).toBe(false);
    }
  });

  it('handles NaN/Infinity/throwing/negative-zero now() and backwards clock jumps without stalling backstop (P1-3)', () => {
    // 1. NaN, +Infinity, -Infinity, throwing now() never latch into firstDirtyAtMs; recovers once finite
    {
      const readings: Array<number | 'throw'> = [
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
        'throw',
        2000,
        4500,
      ];
      let idx = 0;
      const persisted: Array<{ state: RunState; trigger: AutosaveFlushTrigger }> = [];
      const ctrl = createAutosaveController({
        config: { maxDirtySteps: 12, maxDirtyMs: 2500 },
        now: () => {
          const val = readings[Math.min(idx, readings.length - 1)]!;
          idx += 1;
          if (val === 'throw') {
            throw new Error('clock boom');
          }
          return val;
        },
        scheduleTimer: () => 1,
        clearTimer: () => {},
        persistRun: (state, trigger) => {
          persisted.push({ state, trigger });
          return true;
        },
        clearTerminalRun: () => true,
      });

      // First 4 dirty steps have invalid/throwing clock -> firstDirtyAtMs stays null, never NaN/Infinity
      for (let i = 0; i < 4; i++) {
        const { prev, next, input } = makeExploreMovePair(i);
        const out = ctrl.handleStep(prev, next, input);
        expect(out.flushed).toBe(false);
        expect(ctrl.getSnapshot().firstDirtyAtMs).toBeNull();
      }
      expect(persisted).toHaveLength(0);

      // Step 5 has valid finite clock 2000 -> anchors firstDirtyAtMs = 2000
      const s5 = makeExploreMovePair(4);
      expect(ctrl.handleStep(s5.prev, s5.next, s5.input).flushed).toBe(false);
      expect(ctrl.getSnapshot().firstDirtyAtMs).toBe(2000);

      // Step 6 has clock 4500 (elapsed 2500ms >= maxDirtyMs) -> fires max_dirty_ms_backstop!
      const s6 = makeExploreMovePair(5);
      const out6 = ctrl.handleStep(s6.prev, s6.next, s6.input);
      expect(out6.flushed).toBe(true);
      expect(out6.trigger).toBe('max_dirty_ms_backstop');
      expect(persisted).toEqual([{ state: s6.next, trigger: 'max_dirty_ms_backstop' }]);
    }

    // 2. -0 clock reading normalizes firstDirtyAtMs to +0
    {
      const ctrl = createAutosaveController({
        now: () => -0,
        scheduleTimer: () => 1,
        clearTimer: () => {},
        persistRun: () => true,
        clearTerminalRun: () => true,
      });
      const s1 = makeExploreMovePair(0);
      ctrl.handleStep(s1.prev, s1.next, s1.input);
      expect(Object.is(ctrl.getSnapshot().firstDirtyAtMs, 0)).toBe(true);
    }

    // 3. Backwards clock jump re-anchors firstDirtyAtMs on step so maxDirtyMs backstop recovers cleanly
    {
      const h = createHarness({ initialNowMs: 10_000, continuousMovement: true });
      const s1 = makeExploreMovePair(0);
      h.controller.handleStep(s1.prev, s1.next, s1.input);
      expect(h.controller.getSnapshot().firstDirtyAtMs).toBe(10_000);

      // NTP / system clock jumps backwards from 10_000 -> 2_000
      h.clock.nowMs = 2_000;
      const s2 = makeExploreMovePair(1);
      const out2 = h.controller.handleStep(s2.prev, s2.next, s2.input);
      expect(out2.flushed).toBe(false);
      expect(h.controller.getSnapshot().firstDirtyAtMs).toBe(2_000);

      // Advancing 2_500ms from 2_000 -> 4_500 triggers backstop cleanly (without waiting for 12_500!)
      h.clock.nowMs = 4_500;
      const s3 = makeExploreMovePair(2);
      const out3 = h.controller.handleStep(s3.prev, s3.next, s3.input);
      expect(out3.flushed).toBe(true);
      expect(out3.trigger).toBe('max_dirty_ms_backstop');
      expect(h.persisted).toEqual([{ state: s3.next, trigger: 'max_dirty_ms_backstop' }]);
    }

    // 4. Backwards clock jump inside notifyMovementStopped also re-anchors firstDirtyAtMs cleanly
    {
      const h = createHarness({ initialNowMs: 10_000, continuousMovement: true });
      const s1 = makeExploreMovePair(0);
      h.controller.handleStep(s1.prev, s1.next, s1.input);
      h.clock.advanceBy(350); // deferred while continuousMovement=true
      expect(h.controller.getSnapshot().firstDirtyAtMs).toBe(10_000);

      h.clock.nowMs = 1_500;
      h.setContinuousMovement(false);
      expect(h.controller.notifyMovementStopped()).toBe(false);
      expect(h.controller.getSnapshot().firstDirtyAtMs).toBe(1_500);
      expect(h.controller.getSnapshot().hasPendingTimer).toBe(true);
    }

    // 5. Backwards clock jump on debounce timer wakeup during continuous movement re-anchors cleanly
    {
      let nowMs = 10_000;
      let timerCb: (() => void) | null = null;
      const persisted: Array<{ state: RunState; trigger: AutosaveFlushTrigger }> = [];
      const ctrl = createAutosaveController({
        now: () => nowMs,
        scheduleTimer: (fn) => {
          timerCb = fn;
          return 1;
        },
        clearTimer: () => {
          timerCb = null;
        },
        persistRun: (state, trigger) => {
          persisted.push({ state, trigger });
          return true;
        },
        clearTerminalRun: () => true,
        isContinuousMovementActive: () => true,
      });

      const s1 = makeExploreMovePair(0);
      ctrl.handleStep(s1.prev, s1.next, s1.input);
      expect(ctrl.getSnapshot().firstDirtyAtMs).toBe(10_000);

      // Clock jumps backwards before timer fires
      nowMs = 3_000;
      timerCb!();
      expect(persisted).toHaveLength(0);
      expect(ctrl.getSnapshot().firstDirtyAtMs).toBe(3_000);

      // 2_500ms later from re-anchored 3_000 -> backstop recovers and flushes!
      nowMs = 5_500;
      const s2 = makeExploreMovePair(1);
      const out2 = ctrl.handleStep(s2.prev, s2.next, s2.input);
      expect(out2.flushed).toBe(true);
      expect(out2.trigger).toBe('max_dirty_ms_backstop');
      expect(persisted).toEqual([{ state: s2.next, trigger: 'max_dirty_ms_backstop' }]);
    }
  });

  it('prevents stale state resurrection and stale telemetry on re-entrant reset() / handleStep() inside persistRun & clearTerminalRun (P1-4)', () => {
    // 1. Re-entrant reset() inside persistRun returning false does NOT resurrect stale dirty state
    {
      let ctrl!: ReturnType<typeof createAutosaveController>;
      const clock = new FakeTimerClock(1000);
      ctrl = createAutosaveController({
        now: clock.now,
        scheduleTimer: clock.scheduleTimer,
        clearTimer: clock.clearTimer,
        persistRun: () => {
          ctrl.reset();
          return false;
        },
        clearTerminalRun: () => true,
      });

      const s1 = makeExploreMovePair(0);
      ctrl.handleStep(s1.prev, s1.next, s1.input);
      clock.advanceBy(350);
      expect(ctrl.getSnapshot()).toEqual({
        dirty: false,
        dirtySteps: 0,
        firstDirtyAtMs: null,
        hasPendingTimer: false,
        totalFlushes: 0,
        backstopFlushes: 0,
        lifecycleFlushes: 0,
        lastFlushTrigger: null,
      });
    }

    // 2. Re-entrant reset() inside persistRun returning true does NOT record stale flush telemetry
    {
      let ctrl!: ReturnType<typeof createAutosaveController>;
      const clock = new FakeTimerClock(1000);
      ctrl = createAutosaveController({
        now: clock.now,
        scheduleTimer: clock.scheduleTimer,
        clearTimer: clock.clearTimer,
        persistRun: () => {
          ctrl.reset();
          return true;
        },
        clearTerminalRun: () => true,
      });

      const s1 = makeExploreMovePair(0);
      ctrl.handleStep(s1.prev, s1.next, s1.input);
      expect(ctrl.handleLifecycleEvent('pagehide')).toBe(true);
      expect(ctrl.getSnapshot()).toEqual({
        dirty: false,
        dirtySteps: 0,
        firstDirtyAtMs: null,
        hasPendingTimer: false,
        totalFlushes: 0,
        backstopFlushes: 0,
        lifecycleFlushes: 0,
        lastFlushTrigger: null,
      });
    }

    // 3. Re-entrant reset() inside clearTerminalRun returning true does NOT record stale telemetry
    {
      let ctrl!: ReturnType<typeof createAutosaveController>;
      const clock = new FakeTimerClock(1000);
      ctrl = createAutosaveController({
        now: clock.now,
        scheduleTimer: clock.scheduleTimer,
        clearTimer: clock.clearTimer,
        persistRun: () => true,
        clearTerminalRun: () => {
          ctrl.reset();
          return true;
        },
      });

      const gameoverState = makeState({ phase: 'gameover', floor: 2 });
      const out = ctrl.handleStep(BASE_RUN, gameoverState, { type: 'wait' });
      expect(out.flushed).toBe(true);
      expect(ctrl.getSnapshot()).toEqual({
        dirty: false,
        dirtySteps: 0,
        firstDirtyAtMs: null,
        hasPendingTimer: false,
        totalFlushes: 0,
        backstopFlushes: 0,
        lifecycleFlushes: 0,
        lastFlushTrigger: null,
      });
    }

    // 4. Re-entrant handleStep() inside persistRun (when outer returns false) preserves newer state
    {
      let ctrl!: ReturnType<typeof createAutosaveController>;
      const clock = new FakeTimerClock(1000);
      const newerPair = makeExploreMovePair(9);
      const persisted: Array<{ state: RunState; trigger: AutosaveFlushTrigger }> = [];
      let triggeredReentrant = false;

      ctrl = createAutosaveController({
        now: clock.now,
        scheduleTimer: clock.scheduleTimer,
        clearTimer: clock.clearTimer,
        persistRun: (state, trigger) => {
          persisted.push({ state, trigger });
          if (!triggeredReentrant) {
            triggeredReentrant = true;
            clock.nowMs = 2000;
            ctrl.handleStep(newerPair.prev, newerPair.next, newerPair.input);
            return false; // Outer write fails AFTER inner newer step mutated dirty state
          }
          return true;
        },
        clearTerminalRun: () => true,
      });

      const olderPair = makeExploreMovePair(0);
      ctrl.handleStep(olderPair.prev, olderPair.next, olderPair.input);
      clock.advanceBy(350);

      // Inner newer step's dirty state & timer must survive intact (never overwritten with olderPair.next)
      expect(ctrl.getSnapshot()).toEqual({
        dirty: true,
        dirtySteps: 1,
        firstDirtyAtMs: 2000,
        hasPendingTimer: true,
        totalFlushes: 0,
        backstopFlushes: 0,
        lifecycleFlushes: 0,
        lastFlushTrigger: null,
      });

      expect(ctrl.handleLifecycleEvent('pagehide')).toBe(true);
      expect(persisted[persisted.length - 1]).toEqual({
        state: newerPair.next,
        trigger: 'lifecycle_pagehide',
      });
    }

    // 5. Re-entrant terminal handleStep() inside persistRun (when outer returns false) never resurrects dirty state
    {
      let ctrl!: ReturnType<typeof createAutosaveController>;
      const clock = new FakeTimerClock(1000);
      const gameoverState = makeState({ phase: 'gameover', floor: 3 });

      ctrl = createAutosaveController({
        now: clock.now,
        scheduleTimer: clock.scheduleTimer,
        clearTimer: clock.clearTimer,
        persistRun: () => {
          ctrl.handleStep(BASE_RUN, gameoverState, { type: 'wait' });
          return false;
        },
        clearTerminalRun: () => true,
      });

      const s1 = makeExploreMovePair(0);
      ctrl.handleStep(s1.prev, s1.next, s1.input);
      clock.advanceBy(350);

      expect(ctrl.getSnapshot().dirty).toBe(false);
      expect(ctrl.getSnapshot().lastFlushTrigger).toBe('terminal_settle');
    }

    // 6. Re-entrant reset() inside now() during persistNonTerminal failure recovery never resurrects dirty state (P2)
    {
      let ctrl!: ReturnType<typeof createAutosaveController>;
      const clock = new FakeTimerClock(1000);
      let triggerResetInNow = false;

      ctrl = createAutosaveController({
        now: () => {
          if (triggerResetInNow) {
            triggerResetInNow = false;
            ctrl.reset();
          }
          return clock.nowMs;
        },
        scheduleTimer: clock.scheduleTimer,
        clearTimer: clock.clearTimer,
        persistRun: () => {
          triggerResetInNow = true;
          return false;
        },
        clearTerminalRun: () => true,
      });

      const battleNext = makeState({ phase: 'battle', floor: 1, tick: 15 });
      const out = ctrl.handleStep(BASE_RUN, battleNext, { type: 'move', dir: 'right' });
      expect(out.flushed).toBe(false);
      expect(out.writeOk).toBe(false);
      expect(ctrl.getSnapshot()).toEqual({
        dirty: false,
        dirtySteps: 0,
        firstDirtyAtMs: null,
        hasPendingTimer: false,
        totalFlushes: 0,
        backstopFlushes: 0,
        lifecycleFlushes: 0,
        lastFlushTrigger: null,
      });
    }

    // 7. Re-entrant handleStep() inside now() during notifyMovementStopped persists refreshed latestDirtyState (P2)
    {
      let ctrl!: ReturnType<typeof createAutosaveController>;
      const clock = new FakeTimerClock(1000);
      let continuous = true;
      let injectReentrantInNow = false;
      const newerPair = makeExploreMovePair(8);
      const persisted: Array<{ state: RunState; trigger: AutosaveFlushTrigger }> = [];

      ctrl = createAutosaveController({
        now: () => {
          if (injectReentrantInNow) {
            injectReentrantInNow = false;
            ctrl.handleStep(newerPair.prev, newerPair.next, newerPair.input);
          }
          return clock.nowMs;
        },
        scheduleTimer: clock.scheduleTimer,
        clearTimer: clock.clearTimer,
        persistRun: (state, trigger) => {
          persisted.push({ state, trigger });
          return true;
        },
        clearTerminalRun: () => true,
        isContinuousMovementActive: () => continuous,
      });

      const s1 = makeExploreMovePair(0);
      ctrl.handleStep(s1.prev, s1.next, s1.input);
      clock.advanceBy(2600);
      expect(persisted).toHaveLength(0);

      continuous = false;
      injectReentrantInNow = true;
      // Inside now(), re-entrant handleStep already sees elapsed=2600ms and flushes newerPair.next,
      // clearing dirty so outer notifyMovementStopped sees !dirty and does NOT write stale s1.next!
      expect(ctrl.notifyMovementStopped()).toBe(false);
      expect(persisted).toEqual([{ state: newerPair.next, trigger: 'max_dirty_ms_backstop' }]);
    }

    // 8. Re-entrant non-flushing mutation inside now() during notifyMovementStopped refreshes latestDirtyState before flushing (P2)
    {
      let ctrl!: ReturnType<typeof createAutosaveController>;
      const clock = new FakeTimerClock(1000);
      let continuous = true;
      let canPersist = true;
      let injectInNow = false;
      const fresherState = makeState({ phase: 'explore', floor: 1, tick: 888 });
      const persisted: Array<{ state: RunState; trigger: AutosaveFlushTrigger }> = [];

      ctrl = createAutosaveController({
        now: () => {
          if (injectInNow) {
            injectInNow = false;
            // Temporarily flip guard false so re-entrant blocked debounced step updates latestDirtyState without flushing
            canPersist = false;
            ctrl.handleStep(BASE_RUN, fresherState, { type: 'wait' });
            canPersist = true;
          }
          return clock.nowMs;
        },
        scheduleTimer: clock.scheduleTimer,
        clearTimer: clock.clearTimer,
        persistRun: (state, trigger) => {
          persisted.push({ state, trigger });
          return true;
        },
        clearTerminalRun: () => true,
        isContinuousMovementActive: () => continuous,
        canPersistRun: () => canPersist,
      });

      const s1 = makeExploreMovePair(0);
      ctrl.handleStep(s1.prev, s1.next, s1.input);
      clock.advanceBy(2600);
      expect(persisted).toHaveLength(0);

      continuous = false;
      injectInNow = true;
      expect(ctrl.notifyMovementStopped()).toBe(true);
      expect(persisted).toEqual([{ state: fresherState, trigger: 'max_dirty_ms_backstop' }]);
    }
  });

  it('surfaces synchronous scheduleTimer flush outcomes accurately from handleStep and notifyMovementStopped (P2-1)', () => {
    // 1. Synchronous scheduleTimer succeeding on handleStep
    {
      const persisted: Array<{ state: RunState; trigger: AutosaveFlushTrigger }> = [];
      let persistReturn = true;
      let continuous = false;
      const ctrl = createAutosaveController({
        now: () => 1000,
        scheduleTimer: (fn) => {
          fn();
          return 1;
        },
        clearTimer: () => {},
        persistRun: (state, trigger) => {
          persisted.push({ state, trigger });
          return persistReturn;
        },
        clearTerminalRun: () => true,
        isContinuousMovementActive: () => continuous,
      });

      const s1 = makeExploreMovePair(0);
      const outSuccess = ctrl.handleStep(s1.prev, s1.next, s1.input);
      expect(outSuccess).toEqual({
        decision: { kind: 'debounced', reason: 'explore_step', isTerminalTransition: false },
        flushed: true,
        writeOk: true,
        trigger: 'debounced_timer',
        scheduledTimer: false,
        blockedByGuard: false,
      });
      expect(persisted).toEqual([{ state: s1.next, trigger: 'debounced_timer' }]);
      expect(ctrl.getSnapshot().dirty).toBe(false);

      // 2. Synchronous scheduleTimer failing on handleStep
      persistReturn = false;
      const s2 = makeExploreMovePair(1);
      const outFail = ctrl.handleStep(s2.prev, s2.next, s2.input);
      expect(outFail).toEqual({
        decision: { kind: 'debounced', reason: 'explore_step', isTerminalTransition: false },
        flushed: false,
        writeOk: false,
        trigger: 'debounced_timer',
        scheduledTimer: false,
        blockedByGuard: false,
      });
      expect(ctrl.getSnapshot().dirty).toBe(true);

      // 3. Synchronous scheduleTimer deferred by continuous movement -> flushed=false, writeOk=null, trigger=null
      ctrl.reset();
      persistReturn = true;
      continuous = true;
      const s3 = makeExploreMovePair(2);
      const outDeferred = ctrl.handleStep(s3.prev, s3.next, s3.input);
      expect(outDeferred).toEqual({
        decision: { kind: 'debounced', reason: 'explore_step', isTerminalTransition: false },
        flushed: false,
        writeOk: null,
        trigger: null,
        scheduledTimer: false,
        blockedByGuard: false,
      });
      expect(ctrl.getSnapshot().dirty).toBe(true);
      expect(ctrl.getSnapshot().hasPendingTimer).toBe(false);

      // 4. notifyMovementStopped with synchronous scheduleTimer succeeding returns true
      continuous = false;
      expect(ctrl.notifyMovementStopped()).toBe(true);
      expect(persisted[persisted.length - 1]).toEqual({
        state: s3.next,
        trigger: 'movement_stopped',
      });
      expect(ctrl.getSnapshot().dirty).toBe(false);
      expect(ctrl.getSnapshot().lastFlushTrigger).toBe('movement_stopped');

      // 5. notifyMovementStopped with synchronous scheduleTimer failing returns false
      continuous = true;
      const s4 = makeExploreMovePair(3);
      ctrl.handleStep(s4.prev, s4.next, s4.input);
      continuous = false;
      persistReturn = false;
      expect(ctrl.notifyMovementStopped()).toBe(false);
      expect(ctrl.getSnapshot().dirty).toBe(true);
    }
  });
});

describe('autosave module architectural & originality redlines', () => {
  it('keeps src/save/autosave.ts and tests/save-autosave-policy.test.ts free of forbidden originality terms, DOM/Phaser/timer globals, and deep sim imports', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const autosavePath = path.resolve(repoRoot, 'src/save/autosave.ts');
    const testPath = path.resolve(repoRoot, 'tests/save-autosave-policy.test.ts');
    const source = fs.readFileSync(autosavePath, 'utf8');
    const testSource = fs.readFileSync(testPath, 'utf8');

    // Originality redline via authoritative dataset validator across both files
    for (const [label, content] of [
      ['src/save/autosave.ts', source],
      ['tests/save-autosave-policy.test.ts', testSource],
    ] as const) {
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        expect(
          findForbiddenTerm(lines[i]!),
          `${label}:${i + 1} matched forbidden term`,
        ).toBeNull();
      }
    }

    // Explicit encoded originality scan covering English & Chinese redlines
    const redlinePatterns: readonly RegExp[] = [
      new RegExp(decodeTerm([112, 111, 107, 101, 109, 111, 110]), 'i'),
      new RegExp(decodeTerm([112, 111, 107, 233, 109, 111, 110]), 'i'),
      new RegExp(`(?:^|[^a-z])${decodeTerm([112, 111, 107, 101])}`, 'i'),
      new RegExp(
        decodeTerm([112, 111, 99, 107, 101, 116, 32, 109, 111, 110, 115, 116, 101, 114]),
        'i',
      ),
      new RegExp(decodeTerm([31934, 28789, 29699])),
      new RegExp(decodeTerm([22823, 24072, 29699])),
      new RegExp(decodeTerm([37326, 20861])),
      new RegExp(decodeTerm([25910, 26381])),
      new RegExp(decodeTerm([39535, 20861])),
      new RegExp(decodeTerm([25429, 20861])),
      new RegExp(decodeTerm([31934, 28789])),
      new RegExp(decodeTerm([25429, 33719])),
      new RegExp(decodeTerm([25429, 25417])),
      new RegExp(decodeTerm([25235, 25429])),
      new RegExp(decodeTerm([22270, 37492])),
      new RegExp(decodeTerm([36947, 39302])),
      new RegExp(decodeTerm([35757, 32451, 23478])),
      new RegExp(decodeTerm([35757, 32451, 24072])),
    ];
    for (const [label, content] of [
      ['src/save/autosave.ts', source],
      ['tests/save-autosave-policy.test.ts', testSource],
    ] as const) {
      for (const pattern of redlinePatterns) {
        expect(pattern.test(content), `${label} matched ${pattern.source}`).toBe(false);
      }
    }

    // Zero Phaser/DOM/global-timer runtime references in code (strip comments first)
    const codeOnly = source
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    expect(
      /\b(window|document|localStorage|sessionStorage|Phaser|setTimeout|clearTimeout|setInterval|clearInterval|requestAnimationFrame|cancelAnimationFrame)\b/.test(
        codeOnly,
      ),
    ).toBe(false);

    // Imports strictly ONLY types from '../sim/index'
    const imports = [...source.matchAll(/^\s*import\s+[\s\S]*?from\s+['"]([^'"]+)['"];?/gm)];
    expect(imports).toHaveLength(1);
    expect(imports[0]![0]).toMatch(/^\s*import\s+type\s+\{/);
    expect(imports[0]![1]).toBe('../sim/index');
  });

  it('[Deep Audit P2] does not drop failed persist dirty state when a blocked re-entrant handleStep fires while clean', () => {
    let allowPersist = true;
    let reentrantFired = false;
    let persistShouldSucceed = false;
    const savedStates: RunState[] = [];
    let pendingTimerFn: (() => void) | null = null;
    let nowMs = 1000;

    const s0 = makeState({ phase: 'explore', floor: 1, tick: 1 });
    const s1 = makeState({ phase: 'explore', floor: 1, tick: 2 });
    const s2 = makeState({ phase: 'explore', floor: 1, tick: 3 });

    const ctrl = createAutosaveController({
      now: () => nowMs,
      canPersistRun: () => allowPersist,
      scheduleTimer: (fn) => {
        pendingTimerFn = fn;
        return 1;
      },
      clearTimer: () => {
        pendingTimerFn = null;
      },
      persistRun: (state) => {
        if (!reentrantFired) {
          reentrantFired = true;
          // Temporarily block persistence during a re-entrant debounced handleStep
          allowPersist = false;
          const nested = ctrl.handleStep(s1, s2, { type: 'wait' });
          expect(nested.blockedByGuard).toBe(true);
          allowPersist = true;
        }
        if (!persistShouldSucceed) {
          return false;
        }
        savedStates.push(state);
        return true;
      },
      clearTerminalRun: () => true,
    });

    // 1. Mark s1 dirty and arm debounce timer
    ctrl.handleStep(s0, s1, { type: 'move', dir: 'right' });
    expect(ctrl.getSnapshot().dirty).toBe(true);
    expect(pendingTimerFn).not.toBeNull();

    // 2. Fire timer: persistRun fails while re-entrant blocked handleStep runs
    nowMs += 400;
    const timerCb = pendingTimerFn!;
    pendingTimerFn = null;
    timerCb();

    // 3. Failed write's unsaved dirty state (s1) MUST still be preserved so pagehide retries it!
    expect(ctrl.getSnapshot().dirty).toBe(true);
    expect(ctrl.getSnapshot().dirtySteps).toBe(1);

    // 4. Subsequent lifecycle flush (pagehide) succeeds and saves s1
    persistShouldSucceed = true;
    expect(ctrl.handleLifecycleEvent('pagehide')).toBe(true);
    expect(savedStates).toEqual([s1]);
    expect(ctrl.getSnapshot().dirty).toBe(false);
  });
});
