/**
 * Pure local 14-step Onboarding Funnel telemetry for Nightcodex (夜谱).
 *
 * Architectural boundaries:
 * - Lives strictly outside `src/sim/**` (wall-clock timestamps NEVER enter `RunState`).
 * - Imports types strictly from `../sim/index` (zero deep sim imports, zero runtime sim deps).
 * - Zero mutation of `RunState` or `OnboardingFunnelState`; zero impact on `stateHash`.
 * - Zero network calls, zero third-party telemetry, zero non-deterministic randomness.
 * - Persists exclusively to an isolated browser `localStorage` key
 *   (`nightcodex.onboarding.funnel.v1`) with strict schema & prototype-pollution validation
 *   and graceful degradation under unavailable/throwing/corrupted storage.
 */

import type { RunState, SimEvent } from '../sim/index';

export const ONBOARDING_FUNNEL_STORAGE_KEY = 'nightcodex.onboarding.funnel.v1';
export const ONBOARDING_FUNNEL_SCHEMA_VERSION = 1 as const;

export const ONBOARDING_FUNNEL_STEPS = [
  'run1_started',
  'first_move',
  'first_battle_entered',
  'first_skill_cast',
  'first_weakness_applied',
  'first_party_switch',
  'first_pact_attempted',
  'first_pact_succeeded',
  'first_relic_claimed',
  'first_floor_descended',
  'first_boss_encountered',
  'first_run_ended',
  'first_basecamp_visited',
  'second_night_started',
] as const;

export type OnboardingFunnelStepId = (typeof ONBOARDING_FUNNEL_STEPS)[number];

export const ONBOARDING_FUNNEL_STEP_LABELS: Readonly<Record<OnboardingFunnelStepId, string>> = {
  run1_started: '首夜启程',
  first_move: '首次移动探索',
  first_battle_entered: '首次遭遇战斗',
  first_skill_cast: '首次施放技能',
  first_weakness_applied: '首次施加虚弱',
  first_party_switch: '首次切阵换人',
  first_pact_attempted: '首次尝试结契',
  first_pact_succeeded: '首次结契成功',
  first_relic_claimed: '首次拾取遗物',
  first_floor_descended: '首次下探新层',
  first_boss_encountered: '首次遭遇镇守',
  first_run_ended: '首夜结算完成',
  first_basecamp_visited: '首次返抵据点',
  second_night_started: '次夜再度启程',
};

export interface OnboardingFunnelStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface OnboardingFunnelMilestone {
  readonly reachedAtMs: number;
  readonly elapsedFromStartMs: number;
  readonly runNumber: number;
  readonly floor: number;
  readonly stepsTaken: number;
  readonly detail?: string;
}

export interface OnboardingFunnelState {
  readonly schemaVersion: typeof ONBOARDING_FUNNEL_SCHEMA_VERSION;
  readonly startedAtMs: number | null;
  readonly runsObserved: number;
  readonly firstRunOutcome: 'victory' | 'defeat' | null;
  readonly firstRunFloorReached: number | null;
  readonly firstRunDeathCause: string | null;
  readonly milestones: Readonly<
    Partial<Record<OnboardingFunnelStepId, OnboardingFunnelMilestone>>
  >;
}

export interface RecordFunnelMilestoneContext {
  readonly nowMs: number;
  readonly runNumber?: number;
  readonly floor?: number;
  readonly stepsTaken?: number;
  readonly detail?: string;
}

export interface OnboardingFunnelStepSummary {
  readonly stepId: OnboardingFunnelStepId;
  readonly index: number;
  readonly label: string;
  readonly reached: boolean;
  readonly elapsedFromStartMs: number | null;
  readonly runNumber: number | null;
  readonly floor: number | null;
  readonly stepsTaken: number | null;
  readonly detail: string | null;
}

export interface OnboardingFunnelTransitionGap {
  readonly fromStep: OnboardingFunnelStepId;
  readonly toStep: OnboardingFunnelStepId;
  readonly deltaMs: number;
}

export interface OnboardingFunnelElapsedSummary {
  readonly totalElapsedMs: number | null;
  readonly medianStepElapsedMs: number | null;
  readonly medianStepGapMs: number | null;
  readonly slowestTransition: OnboardingFunnelTransitionGap | null;
  readonly summaryText: string;
}

export interface OnboardingFunnelReport {
  readonly completedCount: number;
  readonly totalSteps: number;
  readonly completionPct: number;
  readonly reachedSteps: readonly OnboardingFunnelStepId[];
  readonly missingSteps: readonly OnboardingFunnelStepId[];
  readonly firstMissingStep: OnboardingFunnelStepId | null;
  readonly runsObserved: number;
  readonly firstRunOutcome: 'victory' | 'defeat' | null;
  readonly firstRunFloorReached: number | null;
  readonly firstRunDeathCause: string | null;
  readonly steps: readonly OnboardingFunnelStepSummary[];
  readonly medianOrElapsedSummary: OnboardingFunnelElapsedSummary;
}

const ONBOARDING_FUNNEL_STEP_SET: ReadonlySet<string> = new Set(ONBOARDING_FUNNEL_STEPS);

const VALID_TOP_LEVEL_KEYS: ReadonlySet<string> = new Set([
  'schemaVersion',
  'startedAtMs',
  'runsObserved',
  'firstRunOutcome',
  'firstRunFloorReached',
  'firstRunDeathCause',
  'milestones',
]);

const VALID_MILESTONE_KEYS: ReadonlySet<string> = new Set([
  'reachedAtMs',
  'elapsedFromStartMs',
  'runNumber',
  'floor',
  'stepsTaken',
  'detail',
]);

const MAX_BOUNDED_FUNNEL_INT = 1_000_000_000;
const MAX_FUNNEL_FLOOR = 1000;
const MAX_DETAIL_LEN = 64;
const MAX_DEATH_CAUSE_LEN = 128;
const MAX_JSON_BYTES = 65_536;
const MAX_SCAN_DEPTH = 16;

// ---------------------------------------------------------------------------
// Defensive Pure Validators & Clamping Primitives
// ---------------------------------------------------------------------------

function isUnsafeKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return false;
  }
  if (
    Object.prototype.hasOwnProperty.call(value, '__proto__') ||
    Object.prototype.hasOwnProperty.call(value, 'constructor') ||
    Object.prototype.hasOwnProperty.call(value, 'prototype')
  ) {
    return false;
  }
  return true;
}

function hasOnlyAllowedKeys(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
): boolean {
  const keys = Object.keys(record);
  for (let i = 0; i < keys.length; i += 1) {
    if (!allowed.has(keys[i]!)) {
      return false;
    }
  }
  return true;
}

function containsUnsafeOwnKey(value: unknown, depth = 0): boolean {
  if (depth > MAX_SCAN_DEPTH) {
    return true;
  }
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      if (containsUnsafeOwnKey(value[i], depth + 1)) {
        return true;
      }
    }
    return false;
  }
  if (
    Object.prototype.hasOwnProperty.call(value, '__proto__') ||
    Object.prototype.hasOwnProperty.call(value, 'constructor') ||
    Object.prototype.hasOwnProperty.call(value, 'prototype')
  ) {
    return true;
  }
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]!;
    if (isUnsafeKey(key)) {
      return true;
    }
    if (containsUnsafeOwnKey((value as Record<string, unknown>)[key], depth + 1)) {
      return true;
    }
  }
  return false;
}

function isNonNegSafeInt(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    !Object.is(value, -0) &&
    value >= 0
  );
}

function clampNonNegInt(
  value: unknown,
  fallback = 0,
  max: number = Number.MAX_SAFE_INTEGER,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  const floored = Math.floor(value);
  if (floored <= 0) {
    return 0;
  }
  return Math.min(max, floored);
}

function sanitizeOptionalText(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (cleaned.length === 0 || isUnsafeKey(cleaned)) {
    return undefined;
  }
  return cleaned.slice(0, maxLen);
}

function isValidOptionalBoundedString(value: unknown, maxLen: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxLen &&
    value === value.trim() &&
    !isUnsafeKey(value) &&
    !/[\u0000-\u001f\u007f]/.test(value)
  );
}

export function isValidFunnelStepId(value: unknown): value is OnboardingFunnelStepId {
  return typeof value === 'string' && ONBOARDING_FUNNEL_STEP_SET.has(value);
}

function hasMilestone(
  funnel: OnboardingFunnelState,
  stepId: OnboardingFunnelStepId,
): boolean {
  return (
    Object.prototype.hasOwnProperty.call(funnel.milestones, stepId) &&
    funnel.milestones[stepId] !== undefined
  );
}

function cloneMilestone(milestone: OnboardingFunnelMilestone): OnboardingFunnelMilestone {
  return {
    reachedAtMs: milestone.reachedAtMs,
    elapsedFromStartMs: milestone.elapsedFromStartMs,
    runNumber: milestone.runNumber,
    floor: milestone.floor,
    stepsTaken: milestone.stepsTaken,
    ...(milestone.detail !== undefined ? { detail: milestone.detail } : {}),
  };
}

function cloneMilestones(
  milestones: OnboardingFunnelState['milestones'],
): Partial<Record<OnboardingFunnelStepId, OnboardingFunnelMilestone>> {
  const next: Partial<Record<OnboardingFunnelStepId, OnboardingFunnelMilestone>> = {};
  for (let i = 0; i < ONBOARDING_FUNNEL_STEPS.length; i += 1) {
    const stepId = ONBOARDING_FUNNEL_STEPS[i]!;
    if (Object.prototype.hasOwnProperty.call(milestones, stepId)) {
      const entry = milestones[stepId];
      if (entry !== undefined) {
        next[stepId] = cloneMilestone(entry);
      }
    }
  }
  return next;
}

function isValidFunnelMilestone(value: unknown): value is OnboardingFunnelMilestone {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, VALID_MILESTONE_KEYS)) {
    return false;
  }
  const reachedAtMs = value['reachedAtMs'];
  const elapsedFromStartMs = value['elapsedFromStartMs'];
  const runNumber = value['runNumber'];
  const floor = value['floor'];
  const stepsTaken = value['stepsTaken'];
  const detail = value['detail'];

  if (
    !isNonNegSafeInt(reachedAtMs) ||
    !isNonNegSafeInt(elapsedFromStartMs) ||
    !isNonNegSafeInt(runNumber) ||
    runNumber > MAX_BOUNDED_FUNNEL_INT ||
    !isNonNegSafeInt(floor) ||
    floor > MAX_FUNNEL_FLOOR ||
    !isNonNegSafeInt(stepsTaken) ||
    stepsTaken > MAX_BOUNDED_FUNNEL_INT
  ) {
    return false;
  }
  if (detail !== undefined && !isValidOptionalBoundedString(detail, MAX_DETAIL_LEN)) {
    return false;
  }
  return true;
}

function validateOnboardingFunnelState(value: unknown): OnboardingFunnelState | null {
  if (containsUnsafeOwnKey(value) || !isPlainRecord(value)) {
    return null;
  }
  if (!hasOnlyAllowedKeys(value, VALID_TOP_LEVEL_KEYS)) {
    return null;
  }
  if (value['schemaVersion'] !== ONBOARDING_FUNNEL_SCHEMA_VERSION) {
    return null;
  }
  const startedAtMs = value['startedAtMs'];
  if (startedAtMs !== null && !isNonNegSafeInt(startedAtMs)) {
    return null;
  }
  const runsObserved = value['runsObserved'];
  if (!isNonNegSafeInt(runsObserved) || runsObserved > MAX_BOUNDED_FUNNEL_INT) {
    return null;
  }
  const firstRunOutcome = value['firstRunOutcome'];
  if (firstRunOutcome !== null && firstRunOutcome !== 'victory' && firstRunOutcome !== 'defeat') {
    return null;
  }
  const firstRunFloorReached = value['firstRunFloorReached'];
  if (
    firstRunFloorReached !== null &&
    (!isNonNegSafeInt(firstRunFloorReached) ||
      firstRunFloorReached < 1 ||
      firstRunFloorReached > MAX_FUNNEL_FLOOR)
  ) {
    return null;
  }
  const firstRunDeathCause = value['firstRunDeathCause'];
  if (
    firstRunDeathCause !== null &&
    !isValidOptionalBoundedString(firstRunDeathCause, MAX_DEATH_CAUSE_LEN)
  ) {
    return null;
  }
  const rawMilestones = value['milestones'];
  if (!isPlainRecord(rawMilestones)) {
    return null;
  }

  const milestones: Partial<Record<OnboardingFunnelStepId, OnboardingFunnelMilestone>> = {};
  const milestoneKeys = Object.keys(rawMilestones);
  for (let i = 0; i < milestoneKeys.length; i += 1) {
    const key = milestoneKeys[i]!;
    if (!isValidFunnelStepId(key)) {
      return null;
    }
    const rawEntry = Object.prototype.hasOwnProperty.call(rawMilestones, key)
      ? rawMilestones[key]
      : undefined;
    if (rawEntry === undefined) {
      continue;
    }
    if (!isValidFunnelMilestone(rawEntry)) {
      return null;
    }
    milestones[key] = cloneMilestone(rawEntry);
  }

  if (Object.keys(milestones).length > 0 && startedAtMs === null) {
    return null;
  }

  return {
    schemaVersion: ONBOARDING_FUNNEL_SCHEMA_VERSION,
    startedAtMs,
    runsObserved,
    firstRunOutcome,
    firstRunFloorReached,
    firstRunDeathCause,
    milestones,
  };
}

// ---------------------------------------------------------------------------
// Pure Immutable Factory & Monotonic Recording Functions
// ---------------------------------------------------------------------------

export function createEmptyOnboardingFunnel(): OnboardingFunnelState {
  return {
    schemaVersion: ONBOARDING_FUNNEL_SCHEMA_VERSION,
    startedAtMs: null,
    runsObserved: 0,
    firstRunOutcome: null,
    firstRunFloorReached: null,
    firstRunDeathCause: null,
    milestones: {},
  };
}

export function recordFunnelMilestone(
  funnel: OnboardingFunnelState,
  stepId: OnboardingFunnelStepId,
  ctx: RecordFunnelMilestoneContext,
): OnboardingFunnelState {
  if (!isValidFunnelStepId(stepId)) {
    return funnel;
  }
  if (hasMilestone(funnel, stepId)) {
    return funnel;
  }
  const reachedAtMs = clampNonNegInt(ctx.nowMs, 0, Number.MAX_SAFE_INTEGER);
  const startedAtMs =
    funnel.startedAtMs !== null
      ? clampNonNegInt(funnel.startedAtMs, reachedAtMs, Number.MAX_SAFE_INTEGER)
      : reachedAtMs;
  const elapsedFromStartMs = Math.max(0, reachedAtMs - startedAtMs);
  const defaultRunNumber = Math.max(1, clampNonNegInt(funnel.runsObserved, 0, MAX_BOUNDED_FUNNEL_INT));
  const runNumber = clampNonNegInt(
    ctx.runNumber ?? defaultRunNumber,
    defaultRunNumber,
    MAX_BOUNDED_FUNNEL_INT,
  );
  const floor = clampNonNegInt(ctx.floor ?? 0, 0, MAX_FUNNEL_FLOOR);
  const stepsTaken = clampNonNegInt(ctx.stepsTaken ?? 0, 0, MAX_BOUNDED_FUNNEL_INT);
  const detail = sanitizeOptionalText(ctx.detail, MAX_DETAIL_LEN);

  const nextMilestones = cloneMilestones(funnel.milestones);
  nextMilestones[stepId] = {
    reachedAtMs,
    elapsedFromStartMs,
    runNumber,
    floor,
    stepsTaken,
    ...(detail !== undefined ? { detail } : {}),
  };

  return {
    schemaVersion: ONBOARDING_FUNNEL_SCHEMA_VERSION,
    startedAtMs,
    runsObserved: clampNonNegInt(funnel.runsObserved, 0, MAX_BOUNDED_FUNNEL_INT),
    firstRunOutcome: funnel.firstRunOutcome,
    firstRunFloorReached: funnel.firstRunFloorReached,
    firstRunDeathCause: funnel.firstRunDeathCause,
    milestones: nextMilestones,
  };
}

export function observeRunStartForFunnel(
  funnel: OnboardingFunnelState,
  state: RunState,
  metaRunsAttempted: number,
  nowMs: number,
): OnboardingFunnelState {
  const safeMetaRuns = clampNonNegInt(metaRunsAttempted, 0, MAX_BOUNDED_FUNNEL_INT);
  const safeNowMs = clampNonNegInt(nowMs, 0, Number.MAX_SAFE_INTEGER);
  const safeFloor = Math.max(1, clampNonNegInt(state.floor, 1, MAX_FUNNEL_FLOOR));
  const safeSteps = clampNonNegInt(state.stats?.stepsTaken, 0, MAX_BOUNDED_FUNNEL_INT);
  const safeRunsObserved = clampNonNegInt(funnel.runsObserved, 0, MAX_BOUNDED_FUNNEL_INT);
  const nextRunsObserved = Math.min(
    MAX_BOUNDED_FUNNEL_INT,
    Math.max(safeRunsObserved + 1, safeMetaRuns + 1),
  );

  let next: OnboardingFunnelState = {
    ...funnel,
    runsObserved: nextRunsObserved,
    milestones: cloneMilestones(funnel.milestones),
  };

  if (safeMetaRuns === 0 && !hasMilestone(next, 'run1_started')) {
    next = recordFunnelMilestone(next, 'run1_started', {
      nowMs: safeNowMs,
      runNumber: 1,
      floor: safeFloor,
      stepsTaken: safeSteps,
      detail: `seed:${clampNonNegInt(state.seed, 0, Number.MAX_SAFE_INTEGER)}`,
    });
  } else if (
    hasMilestone(next, 'run1_started') &&
    (safeMetaRuns >= 1 || safeRunsObserved >= 1)
  ) {
    next = recordFunnelMilestone(next, 'second_night_started', {
      nowMs: safeNowMs,
      runNumber: nextRunsObserved,
      floor: safeFloor,
      stepsTaken: safeSteps,
      detail: `run:${nextRunsObserved}`,
    });
  }

  return next;
}

function collectPartyUids(prevState: RunState | null, nextState: RunState): ReadonlySet<string> {
  const uids = new Set<string>();
  const addMembers = (state: RunState | null): void => {
    const members = state?.party?.members;
    if (!Array.isArray(members)) {
      return;
    }
    for (let i = 0; i < members.length; i += 1) {
      const m = members[i];
      if (m && typeof m.uid === 'string' && m.uid.length > 0) {
        uids.add(m.uid);
      }
    }
  };
  addMembers(prevState);
  addMembers(nextState);
  return uids;
}

function collectEnemyUids(prevState: RunState | null, nextState: RunState): ReadonlySet<string> {
  const uids = new Set<string>();
  const addEnemies = (state: RunState | null): void => {
    const enemies = state?.battle?.enemies;
    if (!Array.isArray(enemies)) {
      return;
    }
    for (let i = 0; i < enemies.length; i += 1) {
      const e = enemies[i];
      if (e && typeof e.uid === 'string' && e.uid.length > 0) {
        uids.add(e.uid);
      }
    }
  };
  addEnemies(prevState);
  addEnemies(nextState);
  return uids;
}

function eventIsBossSignal(ev: SimEvent): boolean {
  return (
    ev.type === 'boss_appeared' ||
    ev.type === 'boss_phase_changed' ||
    ev.type === 'boss_charge_started' ||
    ev.type === 'boss_charge_interrupted' ||
    ev.type === 'boss_ultimate_unleashed' ||
    ev.type === 'boss_summoned' ||
    ev.type === 'boss_element_shifted' ||
    ev.type === 'boss_defeated'
  );
}

function eventClaimedRelic(ev: SimEvent): boolean {
  switch (ev.type) {
    case 'shrine_claimed':
    case 'battle_reward_claimed':
      return true;
    case 'reward_chosen':
      return ev.optionIndex >= 0;
    case 'vault_resolved':
    case 'altar_resolved':
    case 'elite_trial_resolved':
    case 'secret_room_claimed':
      return typeof ev.relicId === 'string' && ev.relicId.trim().length > 0;
    case 'boss_defeated':
      return ev.relicRewardGranted === true;
    default:
      return false;
  }
}

export function observeRunStepForFunnel(
  funnel: OnboardingFunnelState,
  prevState: RunState | null,
  nextState: RunState,
  nowMs: number,
  deathCauseName?: string | null,
): OnboardingFunnelState {
  const safeNowMs = clampNonNegInt(nowMs, 0, Number.MAX_SAFE_INTEGER);
  const safeFloor = Math.max(1, clampNonNegInt(nextState.floor, 1, MAX_FUNNEL_FLOOR));
  const safeSteps = clampNonNegInt(nextState.stats?.stepsTaken, 0, MAX_BOUNDED_FUNNEL_INT);
  const runNumber = Math.max(1, clampNonNegInt(funnel.runsObserved, 0, MAX_BOUNDED_FUNNEL_INT));
  const baseCtx: RecordFunnelMilestoneContext = {
    nowMs: safeNowMs,
    runNumber,
    floor: safeFloor,
    stepsTaken: safeSteps,
  };

  const events: readonly SimEvent[] = Array.isArray(nextState.lastEvents)
    ? nextState.lastEvents
    : [];
  const sameRunAsPrev = prevState !== null && prevState.seed === nextState.seed;
  const wasInBattle = sameRunAsPrev && prevState.phase === 'battle';
  const isInBattle = nextState.phase === 'battle' && nextState.battle !== null;
  const allyUids = collectPartyUids(sameRunAsPrev ? prevState : null, nextState);
  const enemyUids = collectEnemyUids(sameRunAsPrev ? prevState : null, nextState);

  let hasMovedEvent = false;
  let hasBattleEnteredEvent = false;
  let hasAllyAttackEvent = false;
  let hasAllyHealEvent = false;
  let hasEnemyShieldBrokenEvent = false;
  let hasEnemyWeaknessEvent = false;
  let hasStatusAppliedEvent = false;
  let hasSwitchEvent = false;
  let hasPactEvent = false;
  let hasPactSucceededEvent = false;
  let hasFleeEvent = false;
  let hasRelicClaimedEvent = false;
  let hasFloorDescendedEvent = false;
  let hasBossEvent = false;

  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    if (!ev || typeof ev !== 'object') {
      continue;
    }
    switch (ev.type) {
      case 'moved':
        hasMovedEvent = true;
        break;
      case 'encounter_triggered':
        hasBattleEnteredEvent = true;
        if (ev.tier === 'boss') {
          hasBossEvent = true;
        }
        break;
      case 'phase_changed':
        if (ev.to === 'battle') {
          hasBattleEnteredEvent = true;
        }
        break;
      case 'attack_resolved':
      case 'attack_missed':
        if (allyUids.has(ev.actorUid)) {
          hasAllyAttackEvent = true;
        }
        break;
      case 'heal_resolved':
        if (allyUids.has(ev.actorUid)) {
          hasAllyHealEvent = true;
        }
        break;
      case 'shield_broken':
        if (enemyUids.has(ev.targetUid) || !allyUids.has(ev.targetUid)) {
          hasEnemyShieldBrokenEvent = true;
        }
        break;
      case 'weakness_applied':
        if (enemyUids.has(ev.targetUid) || !allyUids.has(ev.targetUid)) {
          hasEnemyWeaknessEvent = true;
        }
        break;
      case 'status_applied':
        hasStatusAppliedEvent = true;
        break;
      case 'active_switched':
        hasSwitchEvent = true;
        break;
      case 'pact_attempted':
        hasPactEvent = true;
        break;
      case 'pact_resolved':
        hasPactEvent = true;
        if (ev.succeeded) {
          hasPactSucceededEvent = true;
        }
        break;
      case 'fled':
        hasFleeEvent = true;
        break;
      case 'floor_descended':
        hasFloorDescendedEvent = true;
        break;
      default:
        break;
    }
    if (eventIsBossSignal(ev)) {
      hasBossEvent = true;
    }
    if (eventClaimedRelic(ev)) {
      hasRelicClaimedEvent = true;
    }
  }

  let next = funnel;

  // 2. first_move
  if (safeSteps > 0 || hasMovedEvent) {
    next = recordFunnelMilestone(next, 'first_move', baseCtx);
  }

  // 3. first_battle_entered
  if (isInBattle || hasBattleEnteredEvent) {
    next = recordFunnelMilestone(next, 'first_battle_entered', baseCtx);
  }

  // 4. first_skill_cast
  const battleTurnAdvanced =
    wasInBattle &&
    isInBattle &&
    prevState.battle !== null &&
    nextState.battle !== null &&
    nextState.battle.turn > prevState.battle.turn;
  const nonSkillBattleAction = hasPactEvent || hasFleeEvent || (hasSwitchEvent && !hasAllyAttackEvent);
  const damageIncreasedInBattle =
    wasInBattle &&
    !nonSkillBattleAction &&
    clampNonNegInt(nextState.stats?.damageDealt, 0, MAX_BOUNDED_FUNNEL_INT) >
      clampNonNegInt(prevState.stats?.damageDealt, 0, MAX_BOUNDED_FUNNEL_INT);
  const skillCastDuringBattle =
    hasAllyAttackEvent ||
    (wasInBattle &&
      !nonSkillBattleAction &&
      (battleTurnAdvanced ||
        damageIncreasedInBattle ||
        (isInBattle && hasAllyHealEvent) ||
        hasEnemyShieldBrokenEvent ||
        hasEnemyWeaknessEvent ||
        hasStatusAppliedEvent)) ||
    (!sameRunAsPrev &&
      isInBattle &&
      nextState.battle !== null &&
      nextState.battle.turn > 1 &&
      !nonSkillBattleAction);
  if (skillCastDuringBattle) {
    next = recordFunnelMilestone(next, 'first_skill_cast', baseCtx);
  }

  // 5. first_weakness_applied
  const enemyHasWeakness =
    nextState.battle !== null &&
    ((Array.isArray(nextState.battle.enemies) &&
      nextState.battle.enemies.some((e) => e && Number.isFinite(e.weakness) && e.weakness > 0)) ||
      (Number.isFinite(nextState.battle.pactFactors?.weakness) &&
        nextState.battle.pactFactors.weakness > 0));
  if (enemyHasWeakness || hasEnemyWeaknessEvent) {
    next = recordFunnelMilestone(next, 'first_weakness_applied', baseCtx);
  }

  // 6. first_party_switch
  const activeIndexChanged =
    sameRunAsPrev &&
    prevState.party !== undefined &&
    nextState.party !== undefined &&
    nextState.party.activeIndex !== prevState.party.activeIndex;
  if (activeIndexChanged || hasSwitchEvent) {
    next = recordFunnelMilestone(next, 'first_party_switch', baseCtx);
  }

  // 7. first_pact_attempted
  if (
    clampNonNegInt(nextState.stats?.pactsAttempted, 0, MAX_BOUNDED_FUNNEL_INT) > 0 ||
    hasPactEvent
  ) {
    next = recordFunnelMilestone(next, 'first_pact_attempted', baseCtx);
  }

  // 8. first_pact_succeeded
  if (
    clampNonNegInt(nextState.stats?.pactsSucceeded, 0, MAX_BOUNDED_FUNNEL_INT) > 0 ||
    hasPactSucceededEvent
  ) {
    next = recordFunnelMilestone(next, 'first_pact_succeeded', baseCtx);
  }

  // 9. first_relic_claimed
  const nextRelicCount = Array.isArray(nextState.relics) ? nextState.relics.length : 0;
  const prevRelicCount =
    sameRunAsPrev && Array.isArray(prevState.relics)
      ? prevState.relics.length
      : Array.isArray(nextState.startingRelicIds)
        ? nextState.startingRelicIds.length
        : 0;
  if (nextRelicCount > prevRelicCount || hasRelicClaimedEvent) {
    next = recordFunnelMilestone(next, 'first_relic_claimed', baseCtx);
  }

  // 10. first_floor_descended
  const maxFloorReached = Math.max(
    safeFloor,
    clampNonNegInt(nextState.stats?.maxFloorReached, safeFloor, MAX_FUNNEL_FLOOR),
  );
  if (safeFloor >= 2 || maxFloorReached >= 2 || hasFloorDescendedEvent) {
    next = recordFunnelMilestone(next, 'first_floor_descended', baseCtx);
  }

  // 11. first_boss_encountered
  const inBossBattle =
    isInBattle &&
    nextState.battle !== null &&
    (nextState.battle.isBoss === true || nextState.battle.bossState !== undefined);
  if (inBossBattle || hasBossEvent) {
    next = recordFunnelMilestone(next, 'first_boss_encountered', baseCtx);
  }

  // 12. first_run_ended
  const rawPhase = nextState.phase as string;
  if (rawPhase === 'victory' || rawPhase === 'gameover' || rawPhase === 'defeat') {
    const outcome: 'victory' | 'defeat' = rawPhase === 'victory' ? 'victory' : 'defeat';
    next = recordFunnelMilestone(next, 'first_run_ended', {
      ...baseCtx,
      floor: maxFloorReached,
      detail: outcome,
    });
    if (next.firstRunOutcome === null) {
      const resolvedDeathCause =
        outcome === 'victory'
          ? null
          : (sanitizeOptionalText(deathCauseName, MAX_DEATH_CAUSE_LEN) ??
            sanitizeOptionalText(nextState.stats?.deathCause, MAX_DEATH_CAUSE_LEN) ??
            null);
      next = {
        ...next,
        firstRunOutcome: outcome,
        firstRunFloorReached: maxFloorReached,
        firstRunDeathCause: resolvedDeathCause,
      };
    }
  }

  return next;
}

export function observeBaseCampVisitForFunnel(
  funnel: OnboardingFunnelState,
  runsAttempted: number,
  nowMs: number,
): OnboardingFunnelState {
  const safeRunsAttempted = clampNonNegInt(runsAttempted, 0, MAX_BOUNDED_FUNNEL_INT);
  const safeRunsObserved = clampNonNegInt(funnel.runsObserved, 0, MAX_BOUNDED_FUNNEL_INT);
  return recordFunnelMilestone(funnel, 'first_basecamp_visited', {
    nowMs,
    runNumber: Math.max(safeRunsObserved, safeRunsAttempted),
    floor: 0,
    stepsTaken: 0,
    detail: safeRunsAttempted > 0 ? 'post_run' : 'initial',
  });
}

// ---------------------------------------------------------------------------
// Tamper-Safe, Graceful LocalStorage I/O
// ---------------------------------------------------------------------------

function resolveStorage(
  storage?: OnboardingFunnelStorageLike | null,
): OnboardingFunnelStorageLike | null {
  if (storage === null) {
    return null;
  }
  if (storage !== undefined) {
    return storage;
  }
  try {
    if (typeof globalThis === 'undefined') {
      return null;
    }
    const candidate = (globalThis as { readonly localStorage?: unknown }).localStorage;
    if (
      candidate !== null &&
      typeof candidate === 'object' &&
      typeof (candidate as OnboardingFunnelStorageLike).getItem === 'function' &&
      typeof (candidate as OnboardingFunnelStorageLike).setItem === 'function' &&
      typeof (candidate as OnboardingFunnelStorageLike).removeItem === 'function'
    ) {
      return candidate as OnboardingFunnelStorageLike;
    }
    return null;
  } catch {
    return null;
  }
}

export function loadOnboardingFunnel(
  storage?: OnboardingFunnelStorageLike | null,
): OnboardingFunnelState {
  const target = resolveStorage(storage);
  if (target === null) {
    return createEmptyOnboardingFunnel();
  }
  try {
    const raw = target.getItem(ONBOARDING_FUNNEL_STORAGE_KEY);
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_JSON_BYTES) {
      return createEmptyOnboardingFunnel();
    }
    const parsed: unknown = JSON.parse(raw);
    return validateOnboardingFunnelState(parsed) ?? createEmptyOnboardingFunnel();
  } catch {
    return createEmptyOnboardingFunnel();
  }
}

export function saveOnboardingFunnel(
  funnel: OnboardingFunnelState,
  storage?: OnboardingFunnelStorageLike | null,
): boolean {
  const target = resolveStorage(storage);
  if (target === null) {
    return false;
  }
  const validated = validateOnboardingFunnelState(funnel);
  if (validated === null) {
    return false;
  }
  try {
    const serialized = JSON.stringify(validated);
    if (serialized.length > MAX_JSON_BYTES) {
      return false;
    }
    target.setItem(ONBOARDING_FUNNEL_STORAGE_KEY, serialized);
    return true;
  } catch {
    return false;
  }
}

export function clearOnboardingFunnel(
  storage?: OnboardingFunnelStorageLike | null,
): boolean {
  const target = resolveStorage(storage);
  if (target === null) {
    return false;
  }
  try {
    target.removeItem(ONBOARDING_FUNNEL_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Funnel Analytics & Markdown Report Formatting
// ---------------------------------------------------------------------------

function computeMedian(sortedValues: readonly number[]): number | null {
  const n = sortedValues.length;
  if (n === 0) {
    return null;
  }
  const mid = Math.floor(n / 2);
  if (n % 2 === 1) {
    return sortedValues[mid]!;
  }
  return Math.round((sortedValues[mid - 1]! + sortedValues[mid]!) / 2);
}

function formatDurationMs(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) {
    return '—';
  }
  if (ms < 1000) {
    return `${Math.round(ms)}ms`;
  }
  const totalSec = ms / 1000;
  if (totalSec < 60) {
    return `${totalSec.toFixed(1)}s`;
  }
  const minutes = Math.floor(totalSec / 60);
  const remSec = totalSec - minutes * 60;
  return `${minutes}m ${remSec.toFixed(1)}s`;
}

export function summarizeOnboardingFunnel(
  funnel: OnboardingFunnelState,
): OnboardingFunnelReport {
  const safeFunnel = validateOnboardingFunnelState(funnel) ?? createEmptyOnboardingFunnel();
  const totalSteps = ONBOARDING_FUNNEL_STEPS.length;
  const reachedSteps: OnboardingFunnelStepId[] = [];
  const missingSteps: OnboardingFunnelStepId[] = [];
  const steps: OnboardingFunnelStepSummary[] = [];
  const chronological: Array<{
    readonly stepId: OnboardingFunnelStepId;
    readonly orderIndex: number;
    readonly elapsedFromStartMs: number;
  }> = [];

  for (let i = 0; i < totalSteps; i += 1) {
    const stepId = ONBOARDING_FUNNEL_STEPS[i]!;
    const entry = Object.prototype.hasOwnProperty.call(safeFunnel.milestones, stepId)
      ? safeFunnel.milestones[stepId]
      : undefined;
    if (entry !== undefined) {
      reachedSteps.push(stepId);
      chronological.push({
        stepId,
        orderIndex: i,
        elapsedFromStartMs: entry.elapsedFromStartMs,
      });
      steps.push({
        stepId,
        index: i + 1,
        label: ONBOARDING_FUNNEL_STEP_LABELS[stepId],
        reached: true,
        elapsedFromStartMs: entry.elapsedFromStartMs,
        runNumber: entry.runNumber,
        floor: entry.floor,
        stepsTaken: entry.stepsTaken,
        detail: entry.detail ?? null,
      });
    } else {
      missingSteps.push(stepId);
      steps.push({
        stepId,
        index: i + 1,
        label: ONBOARDING_FUNNEL_STEP_LABELS[stepId],
        reached: false,
        elapsedFromStartMs: null,
        runNumber: null,
        floor: null,
        stepsTaken: null,
        detail: null,
      });
    }
  }

  chronological.sort(
    (a, b) => a.elapsedFromStartMs - b.elapsedFromStartMs || a.orderIndex - b.orderIndex,
  );

  const elapsedValues = chronological.map((item) => item.elapsedFromStartMs);
  const totalElapsedMs =
    elapsedValues.length > 0 ? elapsedValues[elapsedValues.length - 1]! : null;
  const medianStepElapsedMs = computeMedian(elapsedValues);

  const gapValues: number[] = [];
  let slowestTransition: OnboardingFunnelTransitionGap | null = null;
  for (let i = 1; i < chronological.length; i += 1) {
    const prev = chronological[i - 1]!;
    const curr = chronological[i]!;
    const deltaMs = Math.max(0, curr.elapsedFromStartMs - prev.elapsedFromStartMs);
    gapValues.push(deltaMs);
    if (slowestTransition === null || deltaMs > slowestTransition.deltaMs) {
      slowestTransition = {
        fromStep: prev.stepId,
        toStep: curr.stepId,
        deltaMs,
      };
    }
  }
  gapValues.sort((a, b) => a - b);
  const medianStepGapMs = computeMedian(gapValues);

  const completedCount = reachedSteps.length;
  const completionPct = Math.round((completedCount / totalSteps) * 100);
  const firstMissingStep = missingSteps[0] ?? null;

  const summaryText =
    completedCount === 0
      ? '尚未记录新手漏斗节点'
      : medianStepGapMs !== null
        ? `已完成 ${completedCount}/${totalSteps} 步 · 总耗时 ${formatDurationMs(totalElapsedMs)} · 单步中位间隔 ${formatDurationMs(medianStepGapMs)}`
        : `已完成 ${completedCount}/${totalSteps} 步 · 累计耗时 ${formatDurationMs(totalElapsedMs)}`;

  return {
    completedCount,
    totalSteps,
    completionPct,
    reachedSteps,
    missingSteps,
    firstMissingStep,
    runsObserved: safeFunnel.runsObserved,
    firstRunOutcome: safeFunnel.firstRunOutcome,
    firstRunFloorReached: safeFunnel.firstRunFloorReached,
    firstRunDeathCause: safeFunnel.firstRunDeathCause,
    steps,
    medianOrElapsedSummary: {
      totalElapsedMs,
      medianStepElapsedMs,
      medianStepGapMs,
      slowestTransition,
      summaryText,
    },
  };
}

function escapeMarkdownCell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

export function formatOnboardingFunnelMarkdown(funnel: OnboardingFunnelState): string {
  const report = summarizeOnboardingFunnel(funnel);
  const outcomeLabel =
    report.firstRunOutcome === 'victory'
      ? `凯旋（第 ${report.firstRunFloorReached ?? 1} 层）`
      : report.firstRunOutcome === 'defeat'
        ? `止步第 ${report.firstRunFloorReached ?? 1} 层${report.firstRunDeathCause ? ` · ${report.firstRunDeathCause}` : ''}`
        : '尚未结算';
  const dropOffLabel =
    report.firstMissingStep !== null
      ? `${report.firstMissingStep}（${ONBOARDING_FUNNEL_STEP_LABELS[report.firstMissingStep]}）`
      : '无（14 步全部达成）';

  const lines: string[] = [
    '# Nightcodex 新手 14 步漏斗报告',
    '',
    `- 完成进度：${report.completedCount}/${report.totalSteps}（${report.completionPct}%）`,
    `- 首个流失节点：${dropOffLabel}`,
    `- 观察夜数：${report.runsObserved}`,
    `- 首夜结果：${outcomeLabel}`,
    `- 耗时摘要：${report.medianOrElapsedSummary.summaryText}`,
    '',
    '| # | 节点标识 | 节点名称 | 状态 | 累计耗时 | 夜次 | 层数 | 步数 | 备注 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];

  for (let i = 0; i < report.steps.length; i += 1) {
    const step = report.steps[i]!;
    const status = step.reached ? '已达成' : '未达成';
    const elapsed = formatDurationMs(step.elapsedFromStartMs);
    const runCol = step.runNumber !== null ? String(step.runNumber) : '—';
    const floorCol = step.floor !== null ? String(step.floor) : '—';
    const stepsCol = step.stepsTaken !== null ? String(step.stepsTaken) : '—';
    const detailCol = step.detail !== null ? escapeMarkdownCell(step.detail) : '—';
    lines.push(
      `| ${step.index} | \`${step.stepId}\` | ${step.label} | ${status} | ${elapsed} | ${runCol} | ${floorCol} | ${stepsCol} | ${detailCol} |`,
    );
  }

  return lines.join('\n');
}
