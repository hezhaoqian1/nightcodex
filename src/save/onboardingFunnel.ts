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

import type { Input, RunState, SimEvent } from '../sim/index';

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

const STEP_OBSERVABLE_FUNNEL_STEPS: readonly OnboardingFunnelStepId[] = [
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
];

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
const MAX_KEY_SCAN = 256;
const MAX_FUNNEL_UNITS_SCAN = 32;
const MAX_FUNNEL_RELICS_SCAN = 256;
const MAX_FUNNEL_EVENTS_SCAN = 256;
const MAX_FUNNEL_STATUS_SCAN = 64;

/**
 * Tamper-proof O(1) cache of canonical `OnboardingFunnelState` objects produced
 * by this module. Every object inserted here has its top-level record, its
 * `milestones` map, and every milestone record frozen via `Object.freeze`, so
 * external mutation cannot poison the cache or bypass validation.
 */
const CANONICAL_FUNNEL_STATES = new WeakSet<OnboardingFunnelState>();

function isCachedCanonicalFunnel(value: unknown): value is OnboardingFunnelState {
  return (
    typeof value === 'object' &&
    value !== null &&
    CANONICAL_FUNNEL_STATES.has(value as OnboardingFunnelState)
  );
}

function finalizeCanonicalFunnel(state: OnboardingFunnelState): OnboardingFunnelState {
  Object.freeze(state.milestones);
  Object.freeze(state);
  CANONICAL_FUNNEL_STATES.add(state);
  return state;
}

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
  for (const key in record) {
    if (Object.prototype.hasOwnProperty.call(record, key) && !allowed.has(key)) {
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
  if (
    Object.prototype.hasOwnProperty.call(value, '__proto__') ||
    Object.prototype.hasOwnProperty.call(value, 'constructor') ||
    Object.prototype.hasOwnProperty.call(value, 'prototype')
  ) {
    return true;
  }
  if (Array.isArray(value)) {
    const scanLimit = Math.min(value.length, MAX_KEY_SCAN);
    for (let i = 0; i < scanLimit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(value, i)) {
        continue;
      }
      if (containsUnsafeOwnKey(value[i], depth + 1)) {
        return true;
      }
    }
    return false;
  }
  let scanned = 0;
  for (const key in value) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) {
      continue;
    }
    scanned += 1;
    if (scanned > MAX_KEY_SCAN || isUnsafeKey(key)) {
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
  if (cleaned.length === 0) {
    return undefined;
  }
  const sliced = cleaned.slice(0, maxLen).trim();
  if (sliced.length === 0 || isUnsafeKey(sliced)) {
    return undefined;
  }
  return sliced;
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

function hasCanonicalMilestone(
  funnel: OnboardingFunnelState,
  stepId: OnboardingFunnelStepId,
): boolean {
  return (
    Object.prototype.hasOwnProperty.call(funnel.milestones, stepId) &&
    funnel.milestones[stepId] !== undefined
  );
}

function isCanonicalOnboardingFunnelState(value: unknown): value is OnboardingFunnelState {
  if (!isPlainRecord(value)) {
    return false;
  }
  let topKeyCount = 0;
  for (const key in value) {
    if (Object.prototype.hasOwnProperty.call(value, key)) {
      if (!VALID_TOP_LEVEL_KEYS.has(key)) {
        return false;
      }
      topKeyCount += 1;
    }
  }
  if (topKeyCount !== VALID_TOP_LEVEL_KEYS.size) {
    return false;
  }
  if (value['schemaVersion'] !== ONBOARDING_FUNNEL_SCHEMA_VERSION) {
    return false;
  }
  const startedAtMs = value['startedAtMs'];
  if (startedAtMs !== null && !isNonNegSafeInt(startedAtMs)) {
    return false;
  }
  const runsObserved = value['runsObserved'];
  if (!isNonNegSafeInt(runsObserved) || runsObserved > MAX_BOUNDED_FUNNEL_INT) {
    return false;
  }
  const firstRunOutcome = value['firstRunOutcome'];
  if (firstRunOutcome !== null && firstRunOutcome !== 'victory' && firstRunOutcome !== 'defeat') {
    return false;
  }
  const firstRunFloorReached = value['firstRunFloorReached'];
  if (
    firstRunFloorReached !== null &&
    (!isNonNegSafeInt(firstRunFloorReached) ||
      firstRunFloorReached < 1 ||
      firstRunFloorReached > MAX_FUNNEL_FLOOR)
  ) {
    return false;
  }
  const firstRunDeathCause = value['firstRunDeathCause'];
  if (
    firstRunDeathCause !== null &&
    !isValidOptionalBoundedString(firstRunDeathCause, MAX_DEATH_CAUSE_LEN)
  ) {
    return false;
  }
  const rawMilestones = value['milestones'];
  if (!isPlainRecord(rawMilestones)) {
    return false;
  }
  let milestoneCount = 0;
  for (const key in rawMilestones) {
    if (!Object.prototype.hasOwnProperty.call(rawMilestones, key)) {
      continue;
    }
    if (!isValidFunnelStepId(key)) {
      return false;
    }
    if (!isValidFunnelMilestone(rawMilestones[key])) {
      return false;
    }
    milestoneCount += 1;
  }
  if (milestoneCount > 0 && startedAtMs === null) {
    return false;
  }
  return true;
}

function normalizeFunnelBase(funnel: unknown): OnboardingFunnelState {
  if (isCachedCanonicalFunnel(funnel)) {
    return funnel;
  }
  if (isCanonicalOnboardingFunnelState(funnel)) {
    return funnel;
  }
  if (!isPlainRecord(funnel)) {
    return createEmptyOnboardingFunnel();
  }
  const milestones = cloneMilestones(funnel['milestones']);
  let minMilestoneReachedAtMs: number | null = null;
  for (let i = 0; i < ONBOARDING_FUNNEL_STEPS.length; i += 1) {
    const stepId = ONBOARDING_FUNNEL_STEPS[i]!;
    const entry = milestones[stepId];
    if (
      entry !== undefined &&
      (minMilestoneReachedAtMs === null || entry.reachedAtMs < minMilestoneReachedAtMs)
    ) {
      minMilestoneReachedAtMs = entry.reachedAtMs;
    }
  }
  const rawStartedAtMs = funnel['startedAtMs'];
  const startedAtMs: number | null =
    typeof rawStartedAtMs === 'number' && Number.isFinite(rawStartedAtMs)
      ? clampNonNegInt(rawStartedAtMs, 0, Number.MAX_SAFE_INTEGER)
      : minMilestoneReachedAtMs;
  return finalizeCanonicalFunnel({
    schemaVersion: ONBOARDING_FUNNEL_SCHEMA_VERSION,
    startedAtMs,
    runsObserved: clampNonNegInt(funnel['runsObserved'], 0, MAX_BOUNDED_FUNNEL_INT),
    firstRunOutcome: normalizeFirstRunOutcome(funnel['firstRunOutcome']),
    firstRunFloorReached: normalizeFirstRunFloorReached(funnel['firstRunFloorReached']),
    firstRunDeathCause:
      sanitizeOptionalText(funnel['firstRunDeathCause'], MAX_DEATH_CAUSE_LEN) ?? null,
    milestones,
  });
}

function normalizeFirstRunOutcome(value: unknown): 'victory' | 'defeat' | null {
  return value === 'victory' || value === 'defeat' ? value : null;
}

function normalizeFirstRunFloorReached(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
    return null;
  }
  return Math.max(1, clampNonNegInt(value, 1, MAX_FUNNEL_FLOOR));
}

function areAllStepObservableMilestonesRecorded(funnel: OnboardingFunnelState): boolean {
  if (funnel.firstRunOutcome === null) {
    return false;
  }
  for (let i = 0; i < STEP_OBSERVABLE_FUNNEL_STEPS.length; i += 1) {
    if (!hasCanonicalMilestone(funnel, STEP_OBSERVABLE_FUNNEL_STEPS[i]!)) {
      return false;
    }
  }
  return true;
}

function cloneMilestone(milestone: OnboardingFunnelMilestone): OnboardingFunnelMilestone {
  return Object.freeze({
    reachedAtMs: milestone.reachedAtMs,
    elapsedFromStartMs: milestone.elapsedFromStartMs,
    runNumber: milestone.runNumber,
    floor: milestone.floor,
    stepsTaken: milestone.stepsTaken,
    ...(milestone.detail !== undefined ? { detail: milestone.detail } : {}),
  });
}

function cloneCanonicalMilestones(
  safeFunnel: OnboardingFunnelState,
): Partial<Record<OnboardingFunnelStepId, OnboardingFunnelMilestone>> {
  const next: Partial<Record<OnboardingFunnelStepId, OnboardingFunnelMilestone>> = {};
  const src = safeFunnel.milestones;
  const alreadyFrozen = CANONICAL_FUNNEL_STATES.has(safeFunnel);
  for (let i = 0; i < ONBOARDING_FUNNEL_STEPS.length; i += 1) {
    const stepId = ONBOARDING_FUNNEL_STEPS[i]!;
    if (Object.prototype.hasOwnProperty.call(src, stepId)) {
      const entry = src[stepId];
      if (entry !== undefined) {
        next[stepId] = alreadyFrozen ? entry : cloneMilestone(entry);
      }
    }
  }
  return next;
}

function cloneMilestones(
  milestones: unknown,
): Partial<Record<OnboardingFunnelStepId, OnboardingFunnelMilestone>> {
  const next: Partial<Record<OnboardingFunnelStepId, OnboardingFunnelMilestone>> = {};
  if (!isPlainRecord(milestones)) {
    return next;
  }
  for (let i = 0; i < ONBOARDING_FUNNEL_STEPS.length; i += 1) {
    const stepId = ONBOARDING_FUNNEL_STEPS[i]!;
    if (Object.prototype.hasOwnProperty.call(milestones, stepId)) {
      const entry = milestones[stepId];
      if (isValidFunnelMilestone(entry)) {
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
  if (isCachedCanonicalFunnel(value)) {
    return value;
  }
  if (
    !isPlainRecord(value) ||
    !hasOnlyAllowedKeys(value, VALID_TOP_LEVEL_KEYS) ||
    containsUnsafeOwnKey(value)
  ) {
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
  let milestoneCount = 0;
  for (const key in rawMilestones) {
    if (!Object.prototype.hasOwnProperty.call(rawMilestones, key)) {
      continue;
    }
    if (!isValidFunnelStepId(key)) {
      return null;
    }
    const rawEntry = rawMilestones[key];
    if (rawEntry === undefined) {
      continue;
    }
    if (!isValidFunnelMilestone(rawEntry)) {
      return null;
    }
    milestones[key] = cloneMilestone(rawEntry);
    milestoneCount += 1;
  }

  if (milestoneCount > 0 && startedAtMs === null) {
    return null;
  }

  return finalizeCanonicalFunnel({
    schemaVersion: ONBOARDING_FUNNEL_SCHEMA_VERSION,
    startedAtMs,
    runsObserved,
    firstRunOutcome,
    firstRunFloorReached,
    firstRunDeathCause,
    milestones,
  });
}

// ---------------------------------------------------------------------------
// Pure Immutable Factory & Monotonic Recording Functions
// ---------------------------------------------------------------------------

export function createEmptyOnboardingFunnel(): OnboardingFunnelState {
  return finalizeCanonicalFunnel({
    schemaVersion: ONBOARDING_FUNNEL_SCHEMA_VERSION,
    startedAtMs: null,
    runsObserved: 0,
    firstRunOutcome: null,
    firstRunFloorReached: null,
    firstRunDeathCause: null,
    milestones: {},
  });
}

export function recordFunnelMilestone(
  funnel: OnboardingFunnelState,
  stepId: OnboardingFunnelStepId,
  ctx: RecordFunnelMilestoneContext,
): OnboardingFunnelState {
  const safeFunnel = normalizeFunnelBase(funnel);
  if (!isValidFunnelStepId(stepId) || !isPlainRecord(ctx)) {
    return safeFunnel;
  }
  if (hasCanonicalMilestone(safeFunnel, stepId)) {
    return safeFunnel;
  }
  const reachedAtMs = clampNonNegInt(ctx.nowMs, 0, Number.MAX_SAFE_INTEGER);
  const startedAtMs = safeFunnel.startedAtMs !== null ? safeFunnel.startedAtMs : reachedAtMs;
  const elapsedFromStartMs = Math.max(0, reachedAtMs - startedAtMs);
  const safeRunsObserved = safeFunnel.runsObserved;
  const defaultRunNumber = Math.max(1, safeRunsObserved);
  const runNumber = clampNonNegInt(
    ctx.runNumber ?? defaultRunNumber,
    defaultRunNumber,
    MAX_BOUNDED_FUNNEL_INT,
  );
  const floor = clampNonNegInt(ctx.floor ?? 0, 0, MAX_FUNNEL_FLOOR);
  const stepsTaken = clampNonNegInt(ctx.stepsTaken ?? 0, 0, MAX_BOUNDED_FUNNEL_INT);
  const detail = sanitizeOptionalText(ctx.detail, MAX_DETAIL_LEN);

  const nextMilestones = cloneCanonicalMilestones(safeFunnel);
  nextMilestones[stepId] = Object.freeze({
    reachedAtMs,
    elapsedFromStartMs,
    runNumber,
    floor,
    stepsTaken,
    ...(detail !== undefined ? { detail } : {}),
  });

  return finalizeCanonicalFunnel({
    schemaVersion: ONBOARDING_FUNNEL_SCHEMA_VERSION,
    startedAtMs,
    runsObserved: safeRunsObserved,
    firstRunOutcome: safeFunnel.firstRunOutcome,
    firstRunFloorReached: safeFunnel.firstRunFloorReached,
    firstRunDeathCause: safeFunnel.firstRunDeathCause,
    milestones: nextMilestones,
  });
}

export function observeRunStartForFunnel(
  funnel: OnboardingFunnelState,
  state: RunState,
  metaRunsAttempted: number,
  nowMs: number,
): OnboardingFunnelState {
  const safeFunnel = normalizeFunnelBase(funnel);
  if (!isPlainRecord(state)) {
    return safeFunnel;
  }
  const safeMetaRuns = clampNonNegInt(metaRunsAttempted, 0, MAX_BOUNDED_FUNNEL_INT);
  const safeSeed = clampNonNegInt(state.seed, 0, Number.MAX_SAFE_INTEGER);
  const seedDetail = `seed:${safeSeed}`;
  const existingRun1 = hasCanonicalMilestone(safeFunnel, 'run1_started')
    ? safeFunnel.milestones.run1_started
    : undefined;
  if (
    safeMetaRuns === 0 &&
    !hasCanonicalMilestone(safeFunnel, 'first_run_ended') &&
    existingRun1 !== undefined &&
    safeFunnel.runsObserved >= 1
  ) {
    return safeFunnel;
  }

  const safeNowMs = clampNonNegInt(nowMs, 0, Number.MAX_SAFE_INTEGER);
  const safeFloor = Math.max(1, clampNonNegInt(state.floor, 1, MAX_FUNNEL_FLOOR));
  const stateStats = isPlainRecord(state.stats) ? state.stats : null;
  const safeSteps = clampNonNegInt(stateStats?.stepsTaken, 0, MAX_BOUNDED_FUNNEL_INT);
  const safeRunsObserved = safeFunnel.runsObserved;
  const nextRunsObserved = Math.min(
    MAX_BOUNDED_FUNNEL_INT,
    Math.max(safeRunsObserved + 1, safeMetaRuns + 1),
  );
  const existingStartedAtMs = safeFunnel.startedAtMs;

  let next: OnboardingFunnelState = finalizeCanonicalFunnel({
    schemaVersion: ONBOARDING_FUNNEL_SCHEMA_VERSION,
    startedAtMs: existingStartedAtMs,
    runsObserved: nextRunsObserved,
    firstRunOutcome: safeFunnel.firstRunOutcome,
    firstRunFloorReached: safeFunnel.firstRunFloorReached,
    firstRunDeathCause: safeFunnel.firstRunDeathCause,
    milestones: cloneCanonicalMilestones(safeFunnel),
  });

  if (safeMetaRuns === 0 && !hasCanonicalMilestone(next, 'run1_started')) {
    next = recordFunnelMilestone(next, 'run1_started', {
      nowMs: safeNowMs,
      runNumber: 1,
      floor: safeFloor,
      stepsTaken: safeSteps,
      detail: seedDetail,
    });
  } else if (
    hasCanonicalMilestone(next, 'run1_started') &&
    (safeMetaRuns >= 1 || hasCanonicalMilestone(next, 'first_run_ended'))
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
    if (
      !isPlainRecord(state) ||
      !Object.prototype.hasOwnProperty.call(state, 'party') ||
      !isPlainRecord(state.party) ||
      !Object.prototype.hasOwnProperty.call(state.party, 'members')
    ) {
      return;
    }
    const members = state.party.members;
    if (!Array.isArray(members)) {
      return;
    }
    const scanLimit = Math.min(members.length, MAX_FUNNEL_UNITS_SCAN);
    for (let i = 0; i < scanLimit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(members, i)) {
        continue;
      }
      const m = members[i];
      if (
        isPlainRecord(m) &&
        Object.prototype.hasOwnProperty.call(m, 'uid') &&
        typeof m.uid === 'string' &&
        m.uid.length > 0
      ) {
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
    if (
      !isPlainRecord(state) ||
      !Object.prototype.hasOwnProperty.call(state, 'battle') ||
      !isPlainRecord(state.battle) ||
      !Object.prototype.hasOwnProperty.call(state.battle, 'enemies')
    ) {
      return;
    }
    const enemies = state.battle.enemies;
    if (!Array.isArray(enemies)) {
      return;
    }
    const scanLimit = Math.min(enemies.length, MAX_FUNNEL_UNITS_SCAN);
    for (let i = 0; i < scanLimit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(enemies, i)) {
        continue;
      }
      const e = enemies[i];
      if (
        isPlainRecord(e) &&
        Object.prototype.hasOwnProperty.call(e, 'uid') &&
        typeof e.uid === 'string' &&
        e.uid.length > 0
      ) {
        uids.add(e.uid);
      }
    }
  };
  addEnemies(prevState);
  addEnemies(nextState);
  return uids;
}

function countValidRelics(relics: unknown): number {
  if (!Array.isArray(relics)) {
    return 0;
  }
  let count = 0;
  const scanLimit = Math.min(relics.length, MAX_FUNNEL_RELICS_SCAN);
  for (let i = 0; i < scanLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(relics, i)) {
      continue;
    }
    const item = relics[i];
    if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
      count += 1;
    }
  }
  return count;
}

function countValidStartingRelicIds(ids: unknown): number {
  if (!Array.isArray(ids)) {
    return 0;
  }
  let count = 0;
  const scanLimit = Math.min(ids.length, MAX_FUNNEL_RELICS_SCAN);
  for (let i = 0; i < scanLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(ids, i)) {
      continue;
    }
    const id = ids[i];
    if (typeof id === 'string' && id.trim().length > 0) {
      count += 1;
    }
  }
  return count;
}

function isMemberFaintedRecord(member: unknown): boolean {
  return (
    isPlainRecord(member) &&
    (typeof member.hp !== 'number' || !Number.isFinite(member.hp) || member.hp <= 0)
  );
}

const STRICT_ON_TURN_END_ATTACK_SKILL_IDS: ReadonlySet<string> = new Set([
  'corrode_seep',
  'echo_wind',
  'seal_flutter',
  'ember_glimmer',
]);

const END_OF_TURN_ATTACK_SKILL_IDS: ReadonlySet<string> = new Set([
  'echo_discharge',
  ...STRICT_ON_TURN_END_ATTACK_SKILL_IDS,
]);

const MAX_CORRODE_SEEP_LOOKAHEAD = 16;
const MAX_STATUS_STACKS = 99;
const MAX_STATUS_BONUS = 10;
const MAX_RELIC_SCAN = 128;
const MAX_AFFIX_SCAN = 16;
const MAX_SKILL_SCAN = 32;
const MAX_TRIGGERED_ONCE_KEYS = 256;

const RELIC_ENEMY_STATUS_BONUS_MAP: Readonly<
  Record<string, { readonly statusId: 'corrode' | 'seal' | 'echo'; readonly stacks: number }>
> = Object.freeze({
  relic_corrode_censer: Object.freeze({ statusId: 'corrode', stacks: 1 }),
  relic_still_incense: Object.freeze({ statusId: 'corrode', stacks: 2 }),
  relic_brine_jar: Object.freeze({ statusId: 'corrode', stacks: 1 }),
  relic_seal_shackle: Object.freeze({ statusId: 'seal', stacks: 1 }),
  relic_seal_tablet: Object.freeze({ statusId: 'seal', stacks: 2 }),
  relic_seal_scepter: Object.freeze({ statusId: 'seal', stacks: 3 }),
  relic_bamboo_reed: Object.freeze({ statusId: 'echo', stacks: 1 }),
  relic_bone_flute: Object.freeze({ statusId: 'echo', stacks: 2 }),
  relic_bronze_chimes: Object.freeze({ statusId: 'echo', stacks: 3 }),
});

const AFFIX_ENEMY_STATUS_BONUS_MAP: Readonly<
  Record<
    string,
    {
      readonly statusId: 'corrode' | 'seal' | 'echo';
      readonly stacks: number;
      readonly effectIdx: 0 | 1;
    }
  >
> = Object.freeze({
  // corrode (8) — affix_salt_crust has bonusTag: 'guard' (on_battle_start at effectIdx 0, bonusStatus at effectIdx 1)
  affix_deep_miasma: Object.freeze({ statusId: 'corrode', stacks: 1, effectIdx: 0 }),
  affix_alkali_frost: Object.freeze({ statusId: 'corrode', stacks: 1, effectIdx: 0 }),
  affix_abyss_blight: Object.freeze({ statusId: 'corrode', stacks: 1, effectIdx: 0 }),
  affix_corrode_mist: Object.freeze({ statusId: 'corrode', stacks: 1, effectIdx: 0 }),
  affix_salt_crust: Object.freeze({ statusId: 'corrode', stacks: 1, effectIdx: 1 }),
  affix_miasma_tide: Object.freeze({ statusId: 'corrode', stacks: 1, effectIdx: 0 }),
  affix_verdigris: Object.freeze({ statusId: 'corrode', stacks: 1, effectIdx: 0 }),
  affix_blight_marrow: Object.freeze({ statusId: 'corrode', stacks: 1, effectIdx: 0 }),
  // seal (8) — affix_ancient_bulwark has bonusTag: 'guard' (on_battle_start at effectIdx 0, bonusStatus at effectIdx 1)
  affix_carved_vein: Object.freeze({ statusId: 'seal', stacks: 1, effectIdx: 0 }),
  affix_ancient_bulwark: Object.freeze({ statusId: 'seal', stacks: 1, effectIdx: 1 }),
  affix_cinnabar_carve: Object.freeze({ statusId: 'seal', stacks: 1, effectIdx: 0 }),
  affix_seal_talisman: Object.freeze({ statusId: 'seal', stacks: 1, effectIdx: 0 }),
  affix_vermilion_seal: Object.freeze({ statusId: 'seal', stacks: 1, effectIdx: 0 }),
  affix_jade_edict: Object.freeze({ statusId: 'seal', stacks: 1, effectIdx: 0 }),
  affix_stone_glyph: Object.freeze({ statusId: 'seal', stacks: 1, effectIdx: 0 }),
  affix_ink_edict: Object.freeze({ statusId: 'seal', stacks: 1, effectIdx: 0 }),
  // echo (8) — affix_crisp_chime has bonusTag: 'guard' (on_battle_start at effectIdx 0, bonusStatus at effectIdx 1)
  affix_hollow_bone: Object.freeze({ statusId: 'echo', stacks: 1, effectIdx: 0 }),
  affix_night_resonance: Object.freeze({ statusId: 'echo', stacks: 1, effectIdx: 0 }),
  affix_echo_ripple: Object.freeze({ statusId: 'echo', stacks: 1, effectIdx: 0 }),
  affix_crisp_chime: Object.freeze({ statusId: 'echo', stacks: 1, effectIdx: 1 }),
  affix_bronze_echo: Object.freeze({ statusId: 'echo', stacks: 1, effectIdx: 0 }),
  affix_chime_gale: Object.freeze({ statusId: 'echo', stacks: 1, effectIdx: 0 }),
  affix_singing_string: Object.freeze({ statusId: 'echo', stacks: 1, effectIdx: 0 }),
  affix_frost_bell: Object.freeze({ statusId: 'echo', stacks: 1, effectIdx: 0 }),
});

function buildTriggeredOnceKeySet(rawKeys: unknown): ReadonlySet<string> | null {
  if (!Array.isArray(rawKeys) || rawKeys.length === 0) {
    return null;
  }
  const scanLimit = Math.min(rawKeys.length, MAX_TRIGGERED_ONCE_KEYS);
  let set: Set<string> | null = null;
  for (let i = 0; i < scanLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(rawKeys, i)) {
      continue;
    }
    const key = rawKeys[i];
    if (typeof key === 'string' && key.length > 0) {
      if (set === null) {
        set = new Set<string>();
      }
      set.add(key);
    }
  }
  return set;
}

function getMaxExpectedPassiveStatusStacks(
  relics: unknown,
  owner: unknown,
  statusId: 'corrode' | 'seal' | 'echo',
  triggeredOnceKeys?: unknown,
): number {
  let relicBonus = 0;
  if (Array.isArray(relics) && relics.length > 0) {
    const scanLimit = Math.min(relics.length, MAX_RELIC_SCAN);
    for (let i = 0; i < scanLimit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(relics, i)) {
        continue;
      }
      const r = relics[i];
      if (!isPlainRecord(r)) {
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(r, 'active') && r['active'] === false) {
        continue;
      }
      const id = Object.prototype.hasOwnProperty.call(r, 'id') ? r['id'] : undefined;
      if (
        typeof id === 'string' &&
        Object.prototype.hasOwnProperty.call(RELIC_ENEMY_STATUS_BONUS_MAP, id)
      ) {
        const entry = RELIC_ENEMY_STATUS_BONUS_MAP[id];
        if (entry !== undefined && entry.statusId === statusId) {
          relicBonus += entry.stacks;
        }
      }
    }
  }

  let affixBonus = 0;
  if (
    isPlainRecord(owner) &&
    Object.prototype.hasOwnProperty.call(owner, 'affixes') &&
    Array.isArray(owner['affixes']) &&
    owner['affixes'].length > 0
  ) {
    const affixes = owner['affixes'];
    const affixScanLimit = Math.min(affixes.length, MAX_AFFIX_SCAN);
    const rawOwnerUid = Object.prototype.hasOwnProperty.call(owner, 'uid')
      ? owner['uid']
      : undefined;
    const ownerUid = typeof rawOwnerUid === 'string' ? rawOwnerUid : '';
    let triggeredOnceKeySetResolved = false;
    let triggeredOnceKeySet: ReadonlySet<string> | null = null;
    let seenAffixIds: Set<string> | null = null;
    for (let i = 0; i < affixScanLimit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(affixes, i)) {
        continue;
      }
      const affixId = affixes[i];
      if (
        typeof affixId !== 'string' ||
        !Object.prototype.hasOwnProperty.call(AFFIX_ENEMY_STATUS_BONUS_MAP, affixId)
      ) {
        continue;
      }
      const entry = AFFIX_ENEMY_STATUS_BONUS_MAP[affixId];
      if (entry === undefined || entry.statusId !== statusId) {
        continue;
      }
      if (ownerUid.length > 0) {
        if (!triggeredOnceKeySetResolved) {
          triggeredOnceKeySetResolved = true;
          triggeredOnceKeySet = buildTriggeredOnceKeySet(triggeredOnceKeys);
        }
        if (
          triggeredOnceKeySet !== null &&
          triggeredOnceKeySet.has(`${ownerUid}:affix:${affixId}:${entry.effectIdx}`)
        ) {
          continue;
        }
      }
      if (seenAffixIds === null) {
        seenAffixIds = new Set<string>();
      } else if (seenAffixIds.has(affixId)) {
        continue;
      }
      seenAffixIds.add(affixId);
      affixBonus += entry.stacks;
    }
  }

  return Math.min(MAX_STATUS_STACKS, 1 + Math.min(MAX_STATUS_BONUS, relicBonus + affixBonus));
}

const PASSIVE_ON_HIT_OR_EOT_CALM_SKILL_IDS: ReadonlySet<string> = new Set([
  'uni_tide_calm',
  'seal_arch_seal',
  'echo_xiao_lull',
  'uni_ink_mist',
  'ember_bath',
  'seal_flutter',
]);

const PASSIVE_PROMOTED_CALM_SKILL_IDS: ReadonlySet<string> = new Set([
  'seal_decree',
  'corrode_ambush',
  ...PASSIVE_ON_HIT_OR_EOT_CALM_SKILL_IDS,
]);

function unitHasSkillId(unit: unknown, skillId: string): boolean {
  if (
    !isPlainRecord(unit) ||
    !Object.prototype.hasOwnProperty.call(unit, 'skillIds') ||
    !Array.isArray(unit['skillIds'])
  ) {
    return false;
  }
  const skillIds = unit['skillIds'];
  const scanLimit = Math.min(skillIds.length, MAX_SKILL_SCAN);
  for (let i = 0; i < scanLimit; i += 1) {
    if (Object.prototype.hasOwnProperty.call(skillIds, i) && skillIds[i] === skillId) {
      return true;
    }
  }
  return false;
}

function unitHasAnySkillId(unit: unknown, skillIds: ReadonlySet<string>): boolean {
  if (
    !isPlainRecord(unit) ||
    !Object.prototype.hasOwnProperty.call(unit, 'skillIds') ||
    !Array.isArray(unit['skillIds'])
  ) {
    return false;
  }
  const unitSkillIds = unit['skillIds'];
  const scanLimit = Math.min(unitSkillIds.length, MAX_SKILL_SCAN);
  for (let i = 0; i < scanLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(unitSkillIds, i)) {
      continue;
    }
    const id = unitSkillIds[i];
    if (typeof id === 'string' && skillIds.has(id)) {
      return true;
    }
  }
  return false;
}

function scalePassiveSupportAmount(unit: unknown, power: number): number {
  const safePower = Math.max(1, Math.floor(power));
  if (!isPlainRecord(unit)) {
    return safePower;
  }
  const rawScale = unit['powerScaleBp'];
  const scaleBp =
    typeof rawScale === 'number' && Number.isFinite(rawScale) && rawScale > 0
      ? Math.max(1, Math.min(100_000, Math.floor(rawScale)))
      : 10_000;
  if (scaleBp === 10_000) {
    return safePower;
  }
  return Math.max(1, Math.floor((safePower * scaleBp + 5000) / 10_000));
}

function getUnitEotPassiveShieldBonus(unit: unknown): number {
  let bonus = 0;
  if (unitHasSkillId(unit, 'seal_rebound')) {
    bonus += scalePassiveSupportAmount(unit, 10);
  }
  if (unitHasSkillId(unit, 'ember_stoke')) {
    bonus += scalePassiveSupportAmount(unit, 7);
  }
  return bonus;
}

function collectEnemyCorrodeStacks(battle: unknown): ReadonlyMap<string, number> | undefined {
  if (
    !isPlainRecord(battle) ||
    !Object.prototype.hasOwnProperty.call(battle, 'enemies') ||
    !Array.isArray(battle['enemies'])
  ) {
    return undefined;
  }
  const enemies = battle['enemies'];
  const enemyLimit = Math.min(enemies.length, MAX_FUNNEL_UNITS_SCAN);
  let map: Map<string, number> | undefined;
  for (let i = 0; i < enemyLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(enemies, i)) {
      continue;
    }
    const enemy = enemies[i];
    if (
      !isPlainRecord(enemy) ||
      !Object.prototype.hasOwnProperty.call(enemy, 'uid') ||
      typeof enemy['uid'] !== 'string' ||
      enemy['uid'].length === 0
    ) {
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(enemy, 'statuses')) {
      continue;
    }
    const rawStatuses = enemy['statuses'];
    if (!Array.isArray(rawStatuses)) {
      continue;
    }
    let corrodeStacks = 0;
    const statusLimit = Math.min(rawStatuses.length, MAX_FUNNEL_STATUS_SCAN);
    for (let j = 0; j < statusLimit; j += 1) {
      if (!Object.prototype.hasOwnProperty.call(rawStatuses, j)) {
        continue;
      }
      const st = rawStatuses[j];
      if (
        isPlainRecord(st) &&
        st['id'] === 'corrode' &&
        typeof st['stacks'] === 'number' &&
        Number.isFinite(st['stacks']) &&
        st['stacks'] > 0
      ) {
        corrodeStacks = Math.min(MAX_STATUS_STACKS, corrodeStacks + Math.floor(st['stacks']));
      }
    }
    if (corrodeStacks > 0) {
      if (map === undefined) {
        map = new Map<string, number>();
      }
      map.set(enemy['uid'], corrodeStacks);
    }
  }
  return map;
}

function isCorrodeSeepPreAttackStatus(
  events: readonly unknown[],
  index: number,
  targetUid: string,
  allyUids: ReadonlySet<string>,
  appliedStacks = 1,
  maxExpectedStacks = 1,
  prevEnemyCorrodeStacks?: ReadonlyMap<string, number>,
  allowCappedActiveAttribution = false,
): boolean {
  if (appliedStacks < 1 || appliedStacks > maxExpectedStacks) {
    return false;
  }
  if (allowCappedActiveAttribution && prevEnemyCorrodeStacks !== undefined) {
    const prevCorrode = prevEnemyCorrodeStacks.get(targetUid);
    if (prevCorrode !== undefined && prevCorrode + appliedStacks >= MAX_STATUS_STACKS) {
      return false;
    }
  }
  const lookaheadEnd = Math.min(
    events.length,
    MAX_FUNNEL_EVENTS_SCAN,
    index + 1 + MAX_CORRODE_SEEP_LOOKAHEAD,
  );
  for (let j = index + 1; j < lookaheadEnd; j += 1) {
    if (!Object.prototype.hasOwnProperty.call(events, j)) {
      continue;
    }
    const nextEv = events[j];
    if (!isPlainRecord(nextEv) || typeof nextEv.type !== 'string') {
      continue;
    }
    if (nextEv.type === 'status_applied') {
      const nextStacks =
        typeof nextEv.stacks === 'number' && Number.isFinite(nextEv.stacks)
          ? Math.floor(nextEv.stacks)
          : 0;
      if (
        nextEv.statusId !== 'corrode' ||
        nextStacks < 1 ||
        nextStacks > maxExpectedStacks ||
        typeof nextEv.targetUid !== 'string' ||
        nextEv.targetUid.length === 0 ||
        allyUids.has(nextEv.targetUid) ||
        nextEv.targetUid === targetUid
      ) {
        return false;
      }
      for (let k = index + 1; k < j; k += 1) {
        if (!Object.prototype.hasOwnProperty.call(events, k)) {
          continue;
        }
        const prevEv = events[k];
        if (
          isPlainRecord(prevEv) &&
          prevEv.type === 'status_applied' &&
          prevEv.targetUid === nextEv.targetUid
        ) {
          return false;
        }
      }
      continue;
    }
    return (
      nextEv.type === 'attack_resolved' &&
      nextEv.skillId === 'corrode_seep' &&
      typeof nextEv.actorUid === 'string' &&
      allyUids.has(nextEv.actorUid)
    );
  }
  return false;
}

function computeEffectiveUnitSpd(unit: unknown): number | null {
  if (!isPlainRecord(unit) || !Object.prototype.hasOwnProperty.call(unit, 'spd')) {
    return null;
  }
  const rawSpd = unit['spd'];
  const baseSpd =
    typeof rawSpd === 'number' && Number.isFinite(rawSpd) && rawSpd > 0
      ? Math.max(1, clampNonNegInt(rawSpd, 1, 1_000_000))
      : 1;
  let sealStacks = 0;
  const rawStatuses = Object.prototype.hasOwnProperty.call(unit, 'statuses')
    ? unit['statuses']
    : undefined;
  if (Array.isArray(rawStatuses)) {
    const statusLimit = Math.min(rawStatuses.length, MAX_FUNNEL_STATUS_SCAN);
    for (let i = 0; i < statusLimit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(rawStatuses, i)) {
        continue;
      }
      const st = rawStatuses[i];
      if (
        isPlainRecord(st) &&
        st['id'] === 'seal' &&
        typeof st['stacks'] === 'number' &&
        Number.isFinite(st['stacks']) &&
        st['stacks'] > 0
      ) {
        sealStacks = Math.min(99, sealStacks + Math.floor(st['stacks']));
      }
    }
  }
  const slow = sealStacks >= 3 ? Math.min(4, sealStacks - 2) : 0;
  return Math.max(1, baseSpd - slow);
}

function readFiniteNonNegNumber(record: unknown, key: string): number | null {
  if (!isPlainRecord(record) || !Object.prototype.hasOwnProperty.call(record, key)) {
    return null;
  }
  const raw = record[key];
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : null;
}

function findUnitByUid(units: readonly unknown[], uid: string): unknown {
  const scanLimit = Math.min(units.length, MAX_FUNNEL_UNITS_SCAN);
  for (let i = 0; i < scanLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(units, i)) {
      continue;
    }
    const unit = units[i];
    if (
      isPlainRecord(unit) &&
      Object.prototype.hasOwnProperty.call(unit, 'uid') &&
      unit['uid'] === uid
    ) {
      return unit;
    }
  }
  return undefined;
}

function hasCooldownIncreaseForActor(
  prevCooldowns: unknown,
  nextCooldowns: unknown,
  actorUid: string,
): boolean {
  if (!isPlainRecord(nextCooldowns)) {
    return false;
  }
  const prevRecord = isPlainRecord(prevCooldowns) ? prevCooldowns : null;
  const prefix = `${actorUid}:`;
  let scanned = 0;
  for (const key in nextCooldowns) {
    if (!Object.prototype.hasOwnProperty.call(nextCooldowns, key)) {
      continue;
    }
    scanned += 1;
    if (scanned > MAX_KEY_SCAN) {
      break;
    }
    if (!key.startsWith(prefix)) {
      continue;
    }
    const rawNext = nextCooldowns[key];
    if (typeof rawNext !== 'number' || !Number.isFinite(rawNext) || rawNext <= 0) {
      continue;
    }
    const nextVal = Math.floor(rawNext);
    let prevVal = 0;
    if (prevRecord !== null && Object.prototype.hasOwnProperty.call(prevRecord, key)) {
      const rawPrev = prevRecord[key];
      if (typeof rawPrev === 'number' && Number.isFinite(rawPrev) && rawPrev > 0) {
        prevVal = Math.floor(rawPrev);
      }
    }
    if (nextVal > prevVal) {
      return true;
    }
  }
  return false;
}

function hasEnemyHostilityDecrease(prevEnemies: unknown, nextEnemies: unknown): boolean {
  if (!Array.isArray(prevEnemies) || !Array.isArray(nextEnemies)) {
    return false;
  }
  const scanLimit = Math.min(nextEnemies.length, MAX_FUNNEL_UNITS_SCAN);
  for (let i = 0; i < scanLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(nextEnemies, i)) {
      continue;
    }
    const nextEnemy = nextEnemies[i];
    if (
      !isPlainRecord(nextEnemy) ||
      !Object.prototype.hasOwnProperty.call(nextEnemy, 'uid') ||
      typeof nextEnemy['uid'] !== 'string' ||
      nextEnemy['uid'].length === 0
    ) {
      continue;
    }
    const nextHostility = readFiniteNonNegNumber(nextEnemy, 'hostility');
    if (nextHostility === null) {
      continue;
    }
    const prevEnemy = findUnitByUid(prevEnemies, nextEnemy['uid']);
    const prevHostility = readFiniteNonNegNumber(prevEnemy, 'hostility');
    if (prevHostility !== null && nextHostility < prevHostility) {
      return true;
    }
  }
  return false;
}

function hasEnemyWithPositiveWeakness(enemies: unknown): boolean {
  if (!Array.isArray(enemies)) {
    return false;
  }
  const scanLimit = Math.min(enemies.length, MAX_FUNNEL_UNITS_SCAN);
  for (let i = 0; i < scanLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(enemies, i)) {
      continue;
    }
    const e = enemies[i];
    if (
      isPlainRecord(e) &&
      Object.prototype.hasOwnProperty.call(e, 'weakness') &&
      typeof e['weakness'] === 'number' &&
      Number.isFinite(e['weakness']) &&
      e['weakness'] > 0
    ) {
      return true;
    }
  }
  return false;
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

function eventGrantedExplicitRelic(ev: SimEvent): boolean {
  switch (ev.type) {
    case 'battle_reward_claimed':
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

function isSimInputLike(value: unknown): value is Input {
  return isPlainRecord(value) && typeof value['type'] === 'string' && value['type'].length > 0;
}

export function observeRunStepForFunnel(
  funnel: OnboardingFunnelState,
  prevState: RunState | null,
  nextState: RunState,
  nowMs?: number,
  deathCauseOrInput?: string | Input | null,
  inputOrDeathCause?: Input | string | null,
): OnboardingFunnelState {
  const safeFunnel = normalizeFunnelBase(funnel);
  if (!isPlainRecord(nextState)) {
    return safeFunnel;
  }
  if (areAllStepObservableMilestonesRecorded(safeFunnel)) {
    return safeFunnel;
  }

  let deathCauseName: string | null | undefined;
  let stepInput: Input | undefined;
  if (typeof deathCauseOrInput === 'string' || deathCauseOrInput === null) {
    deathCauseName = deathCauseOrInput;
  } else if (isSimInputLike(deathCauseOrInput)) {
    stepInput = deathCauseOrInput;
  }
  if (typeof inputOrDeathCause === 'string' || inputOrDeathCause === null) {
    if (deathCauseName === undefined) {
      deathCauseName = inputOrDeathCause;
    }
  } else if (isSimInputLike(inputOrDeathCause)) {
    if (stepInput === undefined) {
      stepInput = inputOrDeathCause;
    }
  }

  const safePrev = isPlainRecord(prevState) ? (prevState as unknown as RunState) : null;
  const nextStats = isPlainRecord(nextState.stats) ? nextState.stats : null;
  const prevStats = safePrev !== null && isPlainRecord(safePrev.stats) ? safePrev.stats : null;
  const events: readonly SimEvent[] =
    Object.prototype.hasOwnProperty.call(nextState, 'lastEvents') &&
    Array.isArray(nextState.lastEvents)
      ? nextState.lastEvents
      : [];
  const eventsScanLimit = Math.min(events.length, MAX_FUNNEL_EVENTS_SCAN);

  let hasRunResetEvent = stepInput?.type === 'restart';
  if (!hasRunResetEvent) {
    for (let i = 0; i < eventsScanLimit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(events, i)) {
        continue;
      }
      const ev = events[i];
      if (isPlainRecord(ev) && (ev.type === 'run_started' || ev.type === 'run_restarted')) {
        hasRunResetEvent = true;
        break;
      }
    }
  }

  const sameRunAsPrev =
    safePrev !== null &&
    !hasRunResetEvent &&
    safePrev.seed === nextState.seed &&
    (typeof safePrev.tick !== 'number' ||
      typeof nextState.tick !== 'number' ||
      nextState.tick >= safePrev.tick);

  const rawPhase: string = typeof nextState.phase === 'string' ? nextState.phase : '';
  const isGameoverPhase = rawPhase === 'gameover' || rawPhase === 'defeat';
  const wasInBattle = sameRunAsPrev && safePrev.phase === 'battle';
  const nextBattle =
    rawPhase === 'battle' && isPlainRecord(nextState.battle) ? nextState.battle : null;
  const prevBattle =
    wasInBattle &&
    Object.prototype.hasOwnProperty.call(safePrev, 'battle') &&
    isPlainRecord(safePrev.battle)
      ? safePrev.battle
      : null;
  const prevBattleTriggeredOnceKeys =
    prevBattle !== null && Object.prototype.hasOwnProperty.call(prevBattle, 'triggeredOnceKeys')
      ? prevBattle['triggeredOnceKeys']
      : undefined;
  const isInBattle = rawPhase === 'battle' && nextBattle !== null;

  const nextParty = isPlainRecord(nextState.party) ? nextState.party : null;
  const prevParty = safePrev !== null && isPlainRecord(safePrev.party) ? safePrev.party : null;
  const nextActiveIndex =
    nextParty !== null &&
    typeof nextParty.activeIndex === 'number' &&
    Number.isInteger(nextParty.activeIndex) &&
    nextParty.activeIndex >= 0
      ? nextParty.activeIndex
      : -1;
  const prevActiveIndex =
    prevParty !== null &&
    typeof prevParty.activeIndex === 'number' &&
    Number.isInteger(prevParty.activeIndex) &&
    prevParty.activeIndex >= 0
      ? prevParty.activeIndex
      : -1;

  // Lazily access members / UID sets / milestone context so steady explore steps do zero scans/allocations
  let prevMembersCache: readonly unknown[] | null = null;
  const getPrevMembers = (): readonly unknown[] => {
    if (prevMembersCache === null) {
      prevMembersCache =
        prevParty !== null &&
        Object.prototype.hasOwnProperty.call(prevParty, 'members') &&
        Array.isArray(prevParty.members)
          ? prevParty.members
          : [];
    }
    return prevMembersCache;
  };
  let nextMembersCache: readonly unknown[] | null = null;
  const getNextMembers = (): readonly unknown[] => {
    if (nextMembersCache === null) {
      nextMembersCache =
        nextParty !== null &&
        Object.prototype.hasOwnProperty.call(nextParty, 'members') &&
        Array.isArray(nextParty.members)
          ? nextParty.members
          : [];
    }
    return nextMembersCache;
  };
  let allyUidsCache: ReadonlySet<string> | null = null;
  const getAllyUids = (): ReadonlySet<string> => {
    if (allyUidsCache === null) {
      allyUidsCache = collectPartyUids(sameRunAsPrev ? safePrev : null, nextState);
    }
    return allyUidsCache;
  };
  let enemyUidsCache: ReadonlySet<string> | null = null;
  const getEnemyUids = (): ReadonlySet<string> => {
    if (enemyUidsCache === null) {
      enemyUidsCache = collectEnemyUids(sameRunAsPrev ? safePrev : null, nextState);
    }
    return enemyUidsCache;
  };
  let faintedPlayerUids: Set<string> | null = null;

  const safeFloor = Math.max(1, clampNonNegInt(nextState.floor, 1, MAX_FUNNEL_FLOOR));
  const safeSteps = clampNonNegInt(nextStats?.stepsTaken, 0, MAX_BOUNDED_FUNNEL_INT);
  let baseCtxCache: RecordFunnelMilestoneContext | null = null;
  const getBaseCtx = (): RecordFunnelMilestoneContext => {
    if (baseCtxCache === null) {
      baseCtxCache = {
        nowMs: clampNonNegInt(nowMs, 0, Number.MAX_SAFE_INTEGER),
        runNumber: Math.max(1, clampNonNegInt(safeFunnel.runsObserved, 0, MAX_BOUNDED_FUNNEL_INT)),
        floor: safeFloor,
        stepsTaken: safeSteps,
      };
    }
    return baseCtxCache;
  };

  let prevActiveMemberResolved = false;
  let prevActiveMemberCache: unknown = undefined;
  const getPrevActiveMember = (): unknown => {
    if (!prevActiveMemberResolved) {
      prevActiveMemberResolved = true;
      if (sameRunAsPrev && prevActiveIndex >= 0) {
        const members = getPrevMembers();
        if (
          prevActiveIndex < members.length &&
          Object.prototype.hasOwnProperty.call(members, prevActiveIndex)
        ) {
          prevActiveMemberCache = members[prevActiveIndex];
        }
      }
    }
    return prevActiveMemberCache;
  };

  let nextActiveMemberResolved = false;
  let nextActiveMemberCache: unknown = undefined;
  const getNextActiveMember = (): unknown => {
    if (!nextActiveMemberResolved) {
      nextActiveMemberResolved = true;
      if (nextActiveIndex >= 0) {
        const members = getNextMembers();
        if (
          nextActiveIndex < members.length &&
          Object.prototype.hasOwnProperty.call(members, nextActiveIndex)
        ) {
          nextActiveMemberCache = members[nextActiveIndex];
        }
      }
    }
    return nextActiveMemberCache;
  };

  const findPartyMemberByUid = (uid: string): unknown => {
    if (sameRunAsPrev) {
      const foundPrev = findUnitByUid(getPrevMembers(), uid);
      if (foundPrev !== undefined) {
        return foundPrev;
      }
    }
    return findUnitByUid(getNextMembers(), uid);
  };

  let prevEnemyCorrodeResolved = false;
  let prevEnemyCorrodeCache: ReadonlyMap<string, number> | undefined;
  const getPrevEnemyCorrodeStacks = (): ReadonlyMap<string, number> | undefined => {
    if (!prevEnemyCorrodeResolved) {
      prevEnemyCorrodeResolved = true;
      prevEnemyCorrodeCache = collectEnemyCorrodeStacks(prevBattle);
    }
    return prevEnemyCorrodeCache;
  };

  let prevActiveUid: string | undefined;
  if (wasInBattle) {
    const member = getPrevActiveMember();
    if (isPlainRecord(member) && typeof member.uid === 'string' && member.uid.length > 0) {
      prevActiveUid = member.uid;
    }
  }

  let hasMovedEvent = false;
  let hasBattleEnteredEvent = false;
  let hasAllyAttackEvent = false;
  let hasAllyHealEvent = false;
  let hasEnemyShieldBrokenEvent = false;
  let hasEnemyWeaknessEvent = false;
  let hasNonEotEnemyWeaknessEvent = false;
  let hasEnemyStatusAppliedEvent = false;
  let hasAnySwitchEvent = false;
  let hasNonFaintSwitchEvent = false;
  let hasPactEvent = false;
  let hasPactSucceededEvent = false;
  let hasFleeEvent = false;
  let hasExplicitRelicGrantEvent = false;
  let hasFloorDescendedEvent = false;
  let hasBossEvent = false;
  let hasIgnoredUseSkillEvent = false;
  let hasIgnoredBattleAction = false;
  let prevActiveFaintedInEvents = false;
  let hasPrevActiveDirectActionBeforeFaint = false;
  let hasPrevActiveActiveAttackBeforeFaint = false;
  let hasPrevActiveHealBeforeFaint = false;
  let hasEnemyNonEmberStatusBeforeFaint = false;
  let echoDischargeBreakTargetUid: string | undefined;
  let prevActiveTookHpDamageBeforeFaint = false;
  let prevActiveSurvivedHpHitBeforeFaint = false;
  let prevActiveShieldConsumedBeforeFirstHpHit = 0;
  let prevActiveShieldConsumedBeforePostTurn = 0;
  let prevActiveShieldBrokenBeforeFirstHpHit = false;
  let prevActiveShieldBrokenBeforePostTurn = false;
  let otherAllyFaintedBeforePrevActive = false;
  let inPostTurnQueuePhase = false;
  let passiveSealReboundStatusMatches = 0;
  let passiveEchoXiaoLullStatusMatches = 0;
  let passiveHealCountByPair: Map<string, number> | null = null;
  let hasAllyNonAttackEotPassiveEvent = false;
  let promotedAllyIndices: number[] | null = null;
  let prevActiveFaintCauseKind: 'none' | 'enemy_attack' | 'end_of_turn_dot' = 'none';
  let prevActiveFaintAttackerUid: string | undefined;
  let bossUltimateUid: string | undefined;

  for (let i = 0; i < eventsScanLimit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(events, i)) {
      continue;
    }
    const ev = events[i];
    if (!isPlainRecord(ev) || typeof ev.type !== 'string') {
      continue;
    }
    if (ev.type !== 'shield_broken' && ev.type !== 'weakness_applied') {
      echoDischargeBreakTargetUid = undefined;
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
      case 'action_ignored':
        hasIgnoredBattleAction = true;
        if (ev.inputType === 'use_skill') {
          hasIgnoredUseSkillEvent = true;
        }
        break;
      case 'attack_resolved':
      case 'attack_missed':
        if (typeof ev.actorUid === 'string' && getAllyUids().has(ev.actorUid)) {
          const skillId = typeof ev.skillId === 'string' ? ev.skillId : undefined;
          const isEotPassiveAttack =
            skillId !== undefined && END_OF_TURN_ATTACK_SKILL_IDS.has(skillId);
          if (skillId !== undefined && STRICT_ON_TURN_END_ATTACK_SKILL_IDS.has(skillId)) {
            inPostTurnQueuePhase = true;
          } else if (
            ev.type === 'attack_resolved' &&
            skillId === 'echo_discharge' &&
            typeof ev.targetUid === 'string' &&
            ev.targetUid.length > 0
          ) {
            echoDischargeBreakTargetUid = ev.targetUid;
          }
          if (!isEotPassiveAttack) {
            hasAllyAttackEvent = true;
            if (
              !prevActiveFaintedInEvents &&
              (prevActiveUid === undefined || ev.actorUid === prevActiveUid)
            ) {
              hasPrevActiveDirectActionBeforeFaint = true;
              hasPrevActiveActiveAttackBeforeFaint = true;
            }
          }
        } else if (ev.type === 'attack_resolved') {
          const isEotEnemyAttack =
            typeof ev.skillId === 'string' && END_OF_TURN_ATTACK_SKILL_IDS.has(ev.skillId);
          if (isEotEnemyAttack) {
            inPostTurnQueuePhase = true;
          }
          if (
            !prevActiveFaintedInEvents &&
            prevActiveUid !== undefined &&
            ev.targetUid === prevActiveUid &&
            typeof ev.actorUid === 'string' &&
            ev.actorUid.length > 0
          ) {
            if (inPostTurnQueuePhase) {
              prevActiveFaintCauseKind = 'end_of_turn_dot';
              prevActiveFaintAttackerUid = undefined;
            } else {
              prevActiveFaintCauseKind = 'enemy_attack';
              prevActiveFaintAttackerUid = ev.actorUid;
            }
            const blocked =
              typeof ev.blockedByShield === 'number' &&
              Number.isFinite(ev.blockedByShield) &&
              ev.blockedByShield > 0
                ? ev.blockedByShield
                : 0;
            const dmg =
              typeof ev.damage === 'number' && Number.isFinite(ev.damage) && ev.damage > 0
                ? ev.damage
                : 0;
            if (!prevActiveTookHpDamageBeforeFaint) {
              prevActiveShieldConsumedBeforeFirstHpHit += blocked;
              if (!inPostTurnQueuePhase) {
                prevActiveShieldConsumedBeforePostTurn += blocked;
              }
            } else {
              prevActiveSurvivedHpHitBeforeFaint = true;
            }
            if (dmg > 0) {
              prevActiveTookHpDamageBeforeFaint = true;
            }
          }
        }
        break;
      case 'heal_resolved':
        if (typeof ev.actorUid === 'string' && getAllyUids().has(ev.actorUid)) {
          if (!inPostTurnQueuePhase) {
            const healActor = findPartyMemberByUid(ev.actorUid);
            const hasUniInkMist = unitHasSkillId(healActor, 'uni_ink_mist');
            const hasEmberBath = unitHasSkillId(healActor, 'ember_bath');
            const passiveHealCountLimit = (hasUniInkMist ? 1 : 0) + (hasEmberBath ? 1 : 0);
            const maxPassiveHeal = Math.max(
              hasUniInkMist ? scalePassiveSupportAmount(healActor, 6) : 0,
              hasEmberBath ? scalePassiveSupportAmount(healActor, 3) : 0,
            );
            const healAmount =
              typeof ev.amount === 'number' && Number.isFinite(ev.amount) ? ev.amount : 0;
            let matchesEotHealPassive = false;
            if (
              passiveHealCountLimit > 0 &&
              typeof ev.targetUid === 'string' &&
              getAllyUids().has(ev.targetUid) &&
              healAmount > 0 &&
              healAmount <= maxPassiveHeal
            ) {
              const pairKey = `${ev.actorUid}\0${ev.targetUid}`;
              if (passiveHealCountByPair === null) {
                passiveHealCountByPair = new Map<string, number>();
              }
              const seen = passiveHealCountByPair.get(pairKey) ?? 0;
              if (seen < passiveHealCountLimit) {
                passiveHealCountByPair.set(pairKey, seen + 1);
                matchesEotHealPassive = true;
                hasAllyNonAttackEotPassiveEvent = true;
              }
            }
            if (!matchesEotHealPassive) {
              hasAllyHealEvent = true;
              if (
                !prevActiveFaintedInEvents &&
                (prevActiveUid === undefined || ev.actorUid === prevActiveUid)
              ) {
                hasPrevActiveHealBeforeFaint = true;
              }
            }
          }
        }
        break;
      case 'shield_broken':
        if (
          typeof ev.targetUid === 'string' &&
          (getEnemyUids().has(ev.targetUid) || !getAllyUids().has(ev.targetUid))
        ) {
          if (!inPostTurnQueuePhase && ev.targetUid !== echoDischargeBreakTargetUid) {
            hasEnemyShieldBrokenEvent = true;
            if (!prevActiveFaintedInEvents) {
              hasPrevActiveDirectActionBeforeFaint = true;
            }
          }
        } else if (
          !prevActiveFaintedInEvents &&
          prevActiveUid !== undefined &&
          ev.targetUid === prevActiveUid &&
          !prevActiveTookHpDamageBeforeFaint
        ) {
          prevActiveShieldBrokenBeforeFirstHpHit = true;
          if (!inPostTurnQueuePhase) {
            prevActiveShieldBrokenBeforePostTurn = true;
          }
        }
        break;
      case 'weakness_applied':
        if (
          typeof ev.targetUid === 'string' &&
          (getEnemyUids().has(ev.targetUid) || !getAllyUids().has(ev.targetUid))
        ) {
          hasEnemyWeaknessEvent = true;
          if (!inPostTurnQueuePhase && ev.targetUid !== echoDischargeBreakTargetUid) {
            hasNonEotEnemyWeaknessEvent = true;
            if (!prevActiveFaintedInEvents) {
              hasPrevActiveDirectActionBeforeFaint = true;
            }
          }
        }
        break;
      case 'status_applied':
        if (
          typeof ev.targetUid === 'string' &&
          ev.targetUid.length > 0 &&
          !getAllyUids().has(ev.targetUid) &&
          ev.statusId !== 'ember'
        ) {
          const appliedStacks =
            typeof ev.stacks === 'number' && Number.isFinite(ev.stacks)
              ? Math.floor(ev.stacks)
              : 0;
          const activeRelicsSource = safePrev !== null ? safePrev.relics : nextState.relics;
          const eotStatusOwner = !prevActiveFaintedInEvents
            ? (getPrevActiveMember() ?? getNextActiveMember())
            : getNextActiveMember();
          if (
            ev.statusId === 'corrode' &&
            isCorrodeSeepPreAttackStatus(
              events,
              i,
              ev.targetUid,
              getAllyUids(),
              appliedStacks,
              getMaxExpectedPassiveStatusStacks(
                activeRelicsSource,
                eotStatusOwner,
                'corrode',
                prevBattleTriggeredOnceKeys,
              ),
              getPrevEnemyCorrodeStacks(),
              stepInput?.type === 'use_skill',
            )
          ) {
            inPostTurnQueuePhase = true;
          } else if (!inPostTurnQueuePhase) {
            let matchesNonAttackEotStatus = false;
            if (
              ev.statusId === 'seal' &&
              appliedStacks >= 1 &&
              passiveSealReboundStatusMatches === 0 &&
              unitHasSkillId(eotStatusOwner, 'seal_rebound') &&
              appliedStacks <=
                getMaxExpectedPassiveStatusStacks(
                  activeRelicsSource,
                  eotStatusOwner,
                  'seal',
                  prevBattleTriggeredOnceKeys,
                )
            ) {
              passiveSealReboundStatusMatches = 1;
              matchesNonAttackEotStatus = true;
              hasAllyNonAttackEotPassiveEvent = true;
            } else if (
              ev.statusId === 'echo' &&
              appliedStacks >= 1 &&
              passiveEchoXiaoLullStatusMatches === 0 &&
              unitHasSkillId(eotStatusOwner, 'echo_xiao_lull') &&
              appliedStacks <=
                getMaxExpectedPassiveStatusStacks(
                  activeRelicsSource,
                  eotStatusOwner,
                  'echo',
                  prevBattleTriggeredOnceKeys,
                )
            ) {
              passiveEchoXiaoLullStatusMatches = 1;
              matchesNonAttackEotStatus = true;
              hasAllyNonAttackEotPassiveEvent = true;
            }
            if (!matchesNonAttackEotStatus) {
              hasEnemyStatusAppliedEvent = true;
              if (!prevActiveFaintedInEvents) {
                hasEnemyNonEmberStatusBeforeFaint = true;
              }
            }
          }
        }
        break;
      case 'status_damage':
        if (ev.statusId !== 'ember_recoil') {
          inPostTurnQueuePhase = true;
        }
        if (
          !prevActiveFaintedInEvents &&
          prevActiveUid !== undefined &&
          ev.targetUid === prevActiveUid &&
          ev.statusId !== 'ember_recoil'
        ) {
          prevActiveFaintCauseKind = 'end_of_turn_dot';
          prevActiveFaintAttackerUid = undefined;
          const blocked =
            typeof ev.blockedByShield === 'number' &&
            Number.isFinite(ev.blockedByShield) &&
            ev.blockedByShield > 0
              ? ev.blockedByShield
              : 0;
          const dmg =
            typeof ev.damage === 'number' && Number.isFinite(ev.damage) && ev.damage > 0
              ? ev.damage
              : 0;
          if (!prevActiveTookHpDamageBeforeFaint) {
            prevActiveShieldConsumedBeforeFirstHpHit += blocked;
          } else if (dmg > 0) {
            prevActiveSurvivedHpHitBeforeFaint = true;
          }
          if (dmg > 0) {
            prevActiveTookHpDamageBeforeFaint = true;
          }
        }
        break;
      case 'boss_ultimate_unleashed':
        inPostTurnQueuePhase = true;
        if (typeof ev.bossUid === 'string' && ev.bossUid.length > 0) {
          bossUltimateUid = ev.bossUid;
        }
        break;
      case 'unit_fainted':
        if (ev.side === 'player' && typeof ev.uid === 'string' && ev.uid.length > 0) {
          if (faintedPlayerUids === null) {
            faintedPlayerUids = new Set<string>();
          }
          faintedPlayerUids.add(ev.uid);
          if (prevActiveUid !== undefined) {
            if (ev.uid === prevActiveUid) {
              prevActiveFaintedInEvents = true;
            } else if (!prevActiveFaintedInEvents) {
              otherAllyFaintedBeforePrevActive = true;
            }
          }
        }
        break;
      case 'active_switched': {
        hasAnySwitchEvent = true;
        if (typeof ev.toIndex === 'number' && Number.isInteger(ev.toIndex) && ev.toIndex >= 0) {
          if (promotedAllyIndices === null) {
            promotedAllyIndices = [];
          }
          promotedAllyIndices.push(ev.toIndex);
        }
        const fromIndex =
          typeof ev.fromIndex === 'number' &&
          Number.isInteger(ev.fromIndex) &&
          ev.fromIndex >= 0
            ? ev.fromIndex
            : prevActiveIndex;
        const prevMembers = sameRunAsPrev ? getPrevMembers() : [];
        const nextMembers = getNextMembers();
        const prevFromMember =
          sameRunAsPrev &&
          fromIndex >= 0 &&
          fromIndex < prevMembers.length &&
          Object.prototype.hasOwnProperty.call(prevMembers, fromIndex)
            ? prevMembers[fromIndex]
            : undefined;
        const nextFromMember =
          fromIndex >= 0 &&
          fromIndex < nextMembers.length &&
          Object.prototype.hasOwnProperty.call(nextMembers, fromIndex)
            ? nextMembers[fromIndex]
            : undefined;
        const prevFromUid =
          isPlainRecord(prevFromMember) && typeof prevFromMember.uid === 'string'
            ? prevFromMember.uid
            : undefined;
        const nextFromUid =
          isPlainRecord(nextFromMember) && typeof nextFromMember.uid === 'string'
            ? nextFromMember.uid
            : undefined;
        const faintedBeforeSwitch =
          isMemberFaintedRecord(prevFromMember) ||
          (prevFromUid !== undefined &&
            faintedPlayerUids !== null &&
            faintedPlayerUids.has(prevFromUid)) ||
          (nextFromUid !== undefined &&
            faintedPlayerUids !== null &&
            faintedPlayerUids.has(nextFromUid)) ||
          (!sameRunAsPrev && isMemberFaintedRecord(nextFromMember));
        if (!faintedBeforeSwitch) {
          hasNonFaintSwitchEvent = true;
        }
        break;
      }
      case 'pact_attempted':
        hasPactEvent = true;
        break;
      case 'pact_resolved':
        hasPactEvent = true;
        if (ev.succeeded === true) {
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
    if (eventGrantedExplicitRelic(ev)) {
      hasExplicitRelicGrantEvent = true;
    }
  }

  let next = safeFunnel;

  // 2. first_move
  if (!hasCanonicalMilestone(next, 'first_move') && (safeSteps > 0 || hasMovedEvent)) {
    next = recordFunnelMilestone(next, 'first_move', getBaseCtx());
  }

  // 3. first_battle_entered
  if (!hasCanonicalMilestone(next, 'first_battle_entered') && (isInBattle || hasBattleEnteredEvent)) {
    next = recordFunnelMilestone(next, 'first_battle_entered', getBaseCtx());
  }

  // Classify manual party switch vs automatic KO / battle-entry / flee promotion
  const nextPactsAttempted = clampNonNegInt(nextStats?.pactsAttempted, 0, MAX_BOUNDED_FUNNEL_INT);
  const prevPactsAttempted = clampNonNegInt(prevStats?.pactsAttempted, 0, MAX_BOUNDED_FUNNEL_INT);
  const effectivePactAction =
    hasPactEvent || (sameRunAsPrev && nextPactsAttempted > prevPactsAttempted);

  let prevActiveFaintedResolved = false;
  let prevActiveFaintedCache = false;
  const isPrevActiveFainted = (): boolean => {
    if (!prevActiveFaintedResolved) {
      prevActiveFaintedResolved = true;
      const prevActiveMember = getPrevActiveMember();
      const memberUid =
        prevActiveUid ??
        (isPlainRecord(prevActiveMember) && typeof prevActiveMember.uid === 'string'
          ? prevActiveMember.uid
          : undefined);
      const nextMembers = sameRunAsPrev ? getNextMembers() : [];
      const nextPrevActiveMember =
        sameRunAsPrev &&
        prevActiveIndex >= 0 &&
        prevActiveIndex < nextMembers.length &&
        Object.prototype.hasOwnProperty.call(nextMembers, prevActiveIndex)
          ? nextMembers[prevActiveIndex]
          : undefined;
      prevActiveFaintedCache =
        isMemberFaintedRecord(prevActiveMember) ||
        (memberUid !== undefined &&
          faintedPlayerUids !== null &&
          faintedPlayerUids.has(memberUid)) ||
        isMemberFaintedRecord(nextPrevActiveMember);
    }
    return prevActiveFaintedCache;
  };

  const hasManualSwitchEvent =
    hasNonFaintSwitchEvent && !hasBattleEnteredEvent && !hasFleeEvent;
  const manualActiveIndexChanged =
    sameRunAsPrev &&
    !hasAnySwitchEvent &&
    !hasBattleEnteredEvent &&
    !hasFleeEvent &&
    !effectivePactAction &&
    prevActiveIndex >= 0 &&
    nextActiveIndex >= 0 &&
    nextActiveIndex !== prevActiveIndex &&
    !isPrevActiveFainted();
  const didManualPartySwitch = hasManualSwitchEvent || manualActiveIndexChanged;

  // 4. first_skill_cast (direct Input classification when supplied, hardened fallback heuristic otherwise)
  if (
    !hasCanonicalMilestone(next, 'first_skill_cast') &&
    (wasInBattle || (stepInput !== undefined && safePrev === null && (isInBattle || isGameoverPhase)))
  ) {
    const battleTurnAdvanced =
      wasInBattle &&
      isInBattle &&
      prevBattle !== null &&
      nextBattle !== null &&
      typeof nextBattle.turn === 'number' &&
      typeof prevBattle.turn === 'number' &&
      Number.isFinite(nextBattle.turn) &&
      Number.isFinite(prevBattle.turn) &&
      nextBattle.turn > prevBattle.turn;

    const evaluatePrevActiveSameTurnKoSkillEvidence = (
      allowAllPhaseSpeedFallback: boolean,
    ): boolean => {
      const prevActiveMember = getPrevActiveMember();
      if (isMemberFaintedRecord(prevActiveMember)) {
        return false;
      }

      // Compute speed-order relation between prevActive and the lethal action (matches sim turn queue)
      // BEFORE evaluating passive-producible signals (on_hit status_applied / weakness_applied / heal_resolved).
      let wasOutspedBeforeFaint = false;
      let prevActiveActedBeforeFaintBySpeed = false;
      if (prevActiveFaintedInEvents && prevActiveFaintCauseKind !== 'none') {
        if (
          prevActiveFaintCauseKind === 'end_of_turn_dot' ||
          (prevActiveFaintCauseKind === 'enemy_attack' &&
            bossUltimateUid !== undefined &&
            prevActiveFaintAttackerUid === bossUltimateUid)
        ) {
          prevActiveActedBeforeFaintBySpeed = true;
        } else if (
          prevActiveFaintCauseKind === 'enemy_attack' &&
          prevActiveFaintAttackerUid !== undefined &&
          prevBattle !== null &&
          Array.isArray(prevBattle.enemies)
        ) {
          const prevActiveSpd = computeEffectiveUnitSpd(prevActiveMember);
          if (prevActiveSpd !== null) {
            const killer = findUnitByUid(prevBattle.enemies, prevActiveFaintAttackerUid);
            const killerSpd = computeEffectiveUnitSpd(killer);
            if (killerSpd !== null) {
              if (killerSpd > prevActiveSpd) {
                wasOutspedBeforeFaint = true;
              } else {
                prevActiveActedBeforeFaintBySpeed = true;
              }
            }
          }
        }
      }

      // If a strictly faster enemy KO'd prevActive in its turn slot before prevActive's speed slot
      // (and prevActive did not already execute an active attack), combat.ts skips prevActive's turn;
      // any pre-faint status/weakness/heal/charge/shield/hostility signals came from on_hit passives.
      if (wasOutspedBeforeFaint && !hasPrevActiveActiveAttackBeforeFaint) {
        return false;
      }

      if (hasPrevActiveDirectActionBeforeFaint) {
        return true;
      }

      if (
        (hasPrevActiveHealBeforeFaint || hasEnemyNonEmberStatusBeforeFaint) &&
        (allowAllPhaseSpeedFallback || !otherAllyFaintedBeforePrevActive)
      ) {
        return true;
      }

      // State-delta evidence for genuine zero-event support casts (e.g. full-HP echo_lullaby / ember_hearth_wall):
      // (a) Active skill cooldown newly added or increased for prevActiveUid (bench promotion)
      if (
        nextBattle !== null &&
        prevActiveUid !== undefined &&
        hasCooldownIncreaseForActor(prevBattle?.skillCooldowns, nextBattle.skillCooldowns, prevActiveUid)
      ) {
        return true;
      }

      // (b) prevActive charge spent (always skill) or gained (when not outsped), or ally_all charge gain on bench
      const nextMembers = getNextMembers();
      const nextPrevActiveMember =
        prevActiveUid !== undefined
          ? findUnitByUid(nextMembers, prevActiveUid)
          : prevActiveIndex >= 0 &&
              prevActiveIndex < nextMembers.length &&
              Object.prototype.hasOwnProperty.call(nextMembers, prevActiveIndex)
            ? nextMembers[prevActiveIndex]
            : undefined;
      const prevCharge = readFiniteNonNegNumber(prevActiveMember, 'charge');
      const nextCharge = readFiniteNonNegNumber(nextPrevActiveMember, 'charge');
      if (prevCharge !== null && nextCharge !== null) {
        if (nextCharge < prevCharge) {
          return true;
        }
        if (
          nextCharge > prevCharge &&
          !wasOutspedBeforeFaint &&
          (allowAllPhaseSpeedFallback || !otherAllyFaintedBeforePrevActive)
        ) {
          return true;
        }
      }
      if (
        !wasOutspedBeforeFaint &&
        (allowAllPhaseSpeedFallback || !otherAllyFaintedBeforePrevActive)
      ) {
        const nextActiveMember =
          !isGameoverPhase &&
          nextActiveIndex >= 0 &&
          nextActiveIndex < nextMembers.length &&
          Object.prototype.hasOwnProperty.call(nextMembers, nextActiveIndex)
            ? nextMembers[nextActiveIndex]
            : undefined;
        const nextActiveUid =
          isPlainRecord(nextActiveMember) &&
          typeof nextActiveMember['uid'] === 'string' &&
          nextActiveMember['uid'].length > 0
            ? nextActiveMember['uid']
            : undefined;
        const prevMembers = getPrevMembers();
        const prevMembersLimit = Math.min(prevMembers.length, MAX_FUNNEL_UNITS_SCAN);
        for (let i = 0; i < prevMembersLimit; i += 1) {
          if (!Object.prototype.hasOwnProperty.call(prevMembers, i)) {
            continue;
          }
          const prevM = prevMembers[i];
          if (
            !isPlainRecord(prevM) ||
            typeof prevM['uid'] !== 'string' ||
            prevM['uid'].length === 0 ||
            prevM['uid'] === prevActiveUid ||
            (!isGameoverPhase &&
              (nextActiveUid !== undefined ? prevM['uid'] === nextActiveUid : i === nextActiveIndex)) ||
            isMemberFaintedRecord(prevM)
          ) {
            continue;
          }
          const prevBenchCharge = readFiniteNonNegNumber(prevM, 'charge');
          const nextBenchCharge = readFiniteNonNegNumber(
            findUnitByUid(nextMembers, prevM['uid']),
            'charge',
          );
          if (
            prevBenchCharge !== null &&
            nextBenchCharge !== null &&
            nextBenchCharge > prevBenchCharge
          ) {
            return true;
          }
        }
      }

      // (c) prevActive gained shield prior to first HP damage (e.g. ember_hearth_wall shield absorbed/broken or pierced)
      if (
        !wasOutspedBeforeFaint &&
        (allowAllPhaseSpeedFallback || !otherAllyFaintedBeforePrevActive)
      ) {
        const prevShield = readFiniteNonNegNumber(prevActiveMember, 'shield') ?? 0;
        const nextShield = readFiniteNonNegNumber(nextPrevActiveMember, 'shield') ?? 0;
        const eotPassiveShieldBonus = getUnitEotPassiveShieldBonus(prevActiveMember);
        const postTurnShieldCap = prevShield + eotPassiveShieldBonus;
        if (
          prevActiveShieldConsumedBeforePostTurn > prevShield ||
          prevActiveShieldConsumedBeforeFirstHpHit > postTurnShieldCap ||
          (prevActiveShieldBrokenBeforePostTurn && prevShield === 0) ||
          (prevActiveShieldBrokenBeforeFirstHpHit && prevShield === 0 && eotPassiveShieldBonus === 0) ||
          (!prevActiveSurvivedHpHitBeforeFaint && nextShield > postTurnShieldCap)
        ) {
          return true;
        }
      }

      // (d) Enemy hostility decreased on surviving battle state when neither prevActive nor promoted ally has passive calm
      if (
        prevBattle !== null &&
        nextBattle !== null &&
        !wasOutspedBeforeFaint &&
        (allowAllPhaseSpeedFallback || !otherAllyFaintedBeforePrevActive) &&
        !unitHasAnySkillId(prevActiveMember, PASSIVE_ON_HIT_OR_EOT_CALM_SKILL_IDS)
      ) {
        let promotedHasPassiveCalm = false;
        if (promotedAllyIndices !== null) {
          for (let i = 0; i < promotedAllyIndices.length; i += 1) {
            const idx = promotedAllyIndices[i]!;
            if (
              idx >= 0 &&
              idx < nextMembers.length &&
              Object.prototype.hasOwnProperty.call(nextMembers, idx) &&
              unitHasAnySkillId(nextMembers[idx], PASSIVE_PROMOTED_CALM_SKILL_IDS)
            ) {
              promotedHasPassiveCalm = true;
              break;
            }
          }
        }
        const prevBattleEnemies = Object.prototype.hasOwnProperty.call(prevBattle, 'enemies')
          ? prevBattle.enemies
          : undefined;
        const nextBattleEnemies = Object.prototype.hasOwnProperty.call(nextBattle, 'enemies')
          ? nextBattle.enemies
          : undefined;
        if (!promotedHasPassiveCalm && hasEnemyHostilityDecrease(prevBattleEnemies, nextBattleEnemies)) {
          return true;
        }
      }

      // (e) Speed-order invariant fallback (e.g. full-HP + full-charge echo_lullaby -> solo gameover where nextBattle === null)
      if (
        prevActiveActedBeforeFaintBySpeed &&
        !hasAllyNonAttackEotPassiveEvent &&
        (allowAllPhaseSpeedFallback || (isGameoverPhase && !otherAllyFaintedBeforePrevActive))
      ) {
        return true;
      }

      return false;
    };

    let skillCastDuringBattle = false;
    if (stepInput !== undefined) {
      if (
        stepInput.type === 'use_skill' &&
        !hasRunResetEvent &&
        !hasBattleEnteredEvent &&
        !hasIgnoredUseSkillEvent &&
        !hasIgnoredBattleAction &&
        (wasInBattle || (safePrev === null && (isInBattle || isGameoverPhase)))
      ) {
        if (wasInBattle && isPrevActiveFainted()) {
          skillCastDuringBattle = evaluatePrevActiveSameTurnKoSkillEvidence(true);
        } else if (wasInBattle) {
          const damageIncreased =
            clampNonNegInt(nextStats?.damageDealt, 0, MAX_BOUNDED_FUNNEL_INT) >
            clampNonNegInt(prevStats?.damageDealt, 0, MAX_BOUNDED_FUNNEL_INT);
          skillCastDuringBattle =
            battleTurnAdvanced ||
            !isInBattle ||
            hasAllyAttackEvent ||
            hasAllyHealEvent ||
            hasEnemyShieldBrokenEvent ||
            hasNonEotEnemyWeaknessEvent ||
            hasEnemyStatusAppliedEvent ||
            damageIncreased;
        } else {
          // safePrev === null: require explicit battle-action evidence rather than bare !isInBattle
          skillCastDuringBattle =
            hasPrevActiveDirectActionBeforeFaint ||
            hasPrevActiveHealBeforeFaint ||
            hasEnemyNonEmberStatusBeforeFaint;
        }
      }
    } else if (wasInBattle) {
      const nonSkillBattleAction =
        hasBattleEnteredEvent ||
        effectivePactAction ||
        hasFleeEvent ||
        didManualPartySwitch ||
        hasIgnoredBattleAction;
      if (!nonSkillBattleAction) {
        if (isPrevActiveFainted()) {
          skillCastDuringBattle = evaluatePrevActiveSameTurnKoSkillEvidence(false);
        } else {
          const damageIncreasedInBattle =
            clampNonNegInt(nextStats?.damageDealt, 0, MAX_BOUNDED_FUNNEL_INT) >
            clampNonNegInt(prevStats?.damageDealt, 0, MAX_BOUNDED_FUNNEL_INT);
          const prevActiveMember = getPrevActiveMember();
          const nextMembers = getNextMembers();
          const nextPrevActiveMember =
            prevActiveUid !== undefined
              ? findUnitByUid(nextMembers, prevActiveUid)
              : prevActiveIndex >= 0 &&
                  prevActiveIndex < nextMembers.length &&
                  Object.prototype.hasOwnProperty.call(nextMembers, prevActiveIndex)
                ? nextMembers[prevActiveIndex]
                : undefined;
          const prevCharge = readFiniteNonNegNumber(prevActiveMember, 'charge');
          const nextCharge = readFiniteNonNegNumber(nextPrevActiveMember, 'charge');
          const hasChargeSpend =
            prevCharge !== null && nextCharge !== null && nextCharge < prevCharge;
          const hasCooldownGain =
            nextBattle !== null &&
            prevActiveUid !== undefined &&
            hasCooldownIncreaseForActor(
              prevBattle?.skillCooldowns,
              nextBattle.skillCooldowns,
              prevActiveUid,
            );
          if (otherAllyFaintedBeforePrevActive) {
            skillCastDuringBattle =
              hasAllyAttackEvent ||
              hasCooldownGain ||
              hasChargeSpend ||
              ((isInBattle || isGameoverPhase) && hasAllyHealEvent) ||
              hasEnemyShieldBrokenEvent ||
              hasNonEotEnemyWeaknessEvent ||
              hasEnemyStatusAppliedEvent;
          } else {
            skillCastDuringBattle =
              hasAllyAttackEvent ||
              hasCooldownGain ||
              hasChargeSpend ||
              battleTurnAdvanced ||
              damageIncreasedInBattle ||
              ((isInBattle || isGameoverPhase) && hasAllyHealEvent) ||
              hasEnemyShieldBrokenEvent ||
              hasNonEotEnemyWeaknessEvent ||
              hasEnemyStatusAppliedEvent;
          }
        }
      }
    }

    if (skillCastDuringBattle) {
      next = recordFunnelMilestone(next, 'first_skill_cast', getBaseCtx());
    }
  }

  // 5. first_weakness_applied
  if (!hasCanonicalMilestone(next, 'first_weakness_applied')) {
    const nextPactFactors =
      isInBattle && nextBattle !== null && isPlainRecord(nextBattle.pactFactors)
        ? nextBattle.pactFactors
        : null;
    const enemyHasWeakness =
      isInBattle &&
      nextBattle !== null &&
      (hasEnemyWithPositiveWeakness(
        Object.prototype.hasOwnProperty.call(nextBattle, 'enemies') ? nextBattle.enemies : undefined,
      ) ||
        (nextPactFactors !== null &&
          typeof nextPactFactors.weakness === 'number' &&
          Number.isFinite(nextPactFactors.weakness) &&
          nextPactFactors.weakness > 0));
    if (enemyHasWeakness || hasEnemyWeaknessEvent) {
      next = recordFunnelMilestone(next, 'first_weakness_applied', getBaseCtx());
    }
  }

  // 6. first_party_switch (manual switch only; excludes KO / battle-entry / flee auto-promotion)
  if (!hasCanonicalMilestone(next, 'first_party_switch') && didManualPartySwitch) {
    next = recordFunnelMilestone(next, 'first_party_switch', getBaseCtx());
  }

  // 7. first_pact_attempted
  if (!hasCanonicalMilestone(next, 'first_pact_attempted') && (nextPactsAttempted > 0 || hasPactEvent)) {
    next = recordFunnelMilestone(next, 'first_pact_attempted', getBaseCtx());
  }

  // 8. first_pact_succeeded
  if (
    !hasCanonicalMilestone(next, 'first_pact_succeeded') &&
    (clampNonNegInt(nextStats?.pactsSucceeded, 0, MAX_BOUNDED_FUNNEL_INT) > 0 ||
      hasPactSucceededEvent)
  ) {
    next = recordFunnelMilestone(next, 'first_pact_succeeded', getBaseCtx());
  }

  // 9. first_relic_claimed (valid non-null relic count growth or explicit non-skip relic grant)
  if (!hasCanonicalMilestone(next, 'first_relic_claimed')) {
    const nextRelicCount = countValidRelics(
      Object.prototype.hasOwnProperty.call(nextState, 'relics') ? nextState.relics : undefined,
    );
    const prevRelicCount = sameRunAsPrev
      ? countValidRelics(
          Object.prototype.hasOwnProperty.call(safePrev, 'relics') ? safePrev.relics : undefined,
        )
      : countValidStartingRelicIds(
          Object.prototype.hasOwnProperty.call(nextState, 'startingRelicIds')
            ? nextState.startingRelicIds
            : undefined,
        );
    const hasPendingShrineOffer =
      nextState.pendingShrineOffer !== null && nextState.pendingShrineOffer !== undefined;
    if (nextRelicCount > prevRelicCount || (!hasPendingShrineOffer && hasExplicitRelicGrantEvent)) {
      next = recordFunnelMilestone(next, 'first_relic_claimed', getBaseCtx());
    }
  }

  // 10. first_floor_descended
  const maxFloorReached = Math.max(
    safeFloor,
    clampNonNegInt(nextStats?.maxFloorReached, safeFloor, MAX_FUNNEL_FLOOR),
  );
  if (
    !hasCanonicalMilestone(next, 'first_floor_descended') &&
    (safeFloor >= 2 || maxFloorReached >= 2 || hasFloorDescendedEvent)
  ) {
    next = recordFunnelMilestone(next, 'first_floor_descended', getBaseCtx());
  }

  // 11. first_boss_encountered
  if (!hasCanonicalMilestone(next, 'first_boss_encountered')) {
    const inBossBattle =
      isInBattle &&
      nextBattle !== null &&
      (nextBattle.isBoss === true || isPlainRecord(nextBattle.bossState));
    if (inBossBattle || hasBossEvent) {
      next = recordFunnelMilestone(next, 'first_boss_encountered', getBaseCtx());
    }
  }

  // 12. first_run_ended
  if (rawPhase === 'victory' || isGameoverPhase) {
    const outcome: 'victory' | 'defeat' = rawPhase === 'victory' ? 'victory' : 'defeat';
    if (!hasCanonicalMilestone(next, 'first_run_ended')) {
      next = recordFunnelMilestone(next, 'first_run_ended', {
        ...getBaseCtx(),
        floor: maxFloorReached,
        detail: outcome,
      });
    }
    if (next.firstRunOutcome === null) {
      const resolvedDeathCause =
        outcome === 'victory'
          ? null
          : (sanitizeOptionalText(deathCauseName, MAX_DEATH_CAUSE_LEN) ??
            sanitizeOptionalText(nextStats?.deathCause, MAX_DEATH_CAUSE_LEN) ??
            null);
      next = finalizeCanonicalFunnel({
        schemaVersion: ONBOARDING_FUNNEL_SCHEMA_VERSION,
        startedAtMs: next.startedAtMs,
        runsObserved: next.runsObserved,
        firstRunOutcome: outcome,
        firstRunFloorReached: maxFloorReached,
        firstRunDeathCause: resolvedDeathCause,
        milestones: cloneCanonicalMilestones(next),
      });
    }
  }

  return next;
}

export function observeBaseCampVisitForFunnel(
  funnel: OnboardingFunnelState,
  runsAttempted: number,
  nowMs: number,
): OnboardingFunnelState {
  const safeFunnel = normalizeFunnelBase(funnel);
  const safeRunsAttempted = clampNonNegInt(runsAttempted, 0, MAX_BOUNDED_FUNNEL_INT);
  const safeRunsObserved = clampNonNegInt(safeFunnel.runsObserved, 0, MAX_BOUNDED_FUNNEL_INT);
  return recordFunnelMilestone(safeFunnel, 'first_basecamp_visited', {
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
    const roundedMs = Math.round(ms);
    if (roundedMs < 1000) {
      return `${roundedMs}ms`;
    }
    return '1.0s';
  }
  const totalTenths = Math.round(ms / 100);
  if (totalTenths < 600) {
    return `${(totalTenths / 10).toFixed(1)}s`;
  }
  const minutes = Math.floor(totalTenths / 600);
  const remSec = (totalTenths % 600) / 10;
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
  const firstMissingStep = missingSteps.length > 0 ? missingSteps[0]! : null;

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
