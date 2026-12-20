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

import type { Input, RunState } from '../sim/index';

export const ONBOARDING_FUNNEL_STORAGE_KEY = 'nightcodex.onboarding.funnel.v1';
export const ONBOARDING_FUNNEL_SCHEMA_VERSION = 1 as const;

export const ONBOARDING_FUNNEL_STEPS = Object.freeze([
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
] as const);

export type OnboardingFunnelStepId = (typeof ONBOARDING_FUNNEL_STEPS)[number];

export const ONBOARDING_FUNNEL_STEP_LABELS: Readonly<Record<OnboardingFunnelStepId, string>> =
  Object.freeze({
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
  });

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
const MAX_LAST_EVENTS_SCAN = 256;
const MAX_PARTY_MEMBERS_SCAN = 16;
const MAX_BATTLE_ENEMIES_SCAN = 16;
const MAX_RELICS_SCAN = 512;
const MAX_STARTING_RELIC_IDS_SCAN = 512;
const MAX_UNIT_STATUSES_SCAN = 64;
const MAX_COOLDOWN_KEYS_SCAN = 256;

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

function findMinMilestoneReachedAtMs(
  milestones: Readonly<Partial<Record<OnboardingFunnelStepId, OnboardingFunnelMilestone>>>,
): number | null {
  let minMs: number | null = null;
  for (let i = 0; i < ONBOARDING_FUNNEL_STEPS.length; i += 1) {
    const stepId = ONBOARDING_FUNNEL_STEPS[i]!;
    if (Object.prototype.hasOwnProperty.call(milestones, stepId)) {
      const entry = milestones[stepId];
      if (entry !== undefined && (minMs === null || entry.reachedAtMs < minMs)) {
        minMs = entry.reachedAtMs;
      }
    }
  }
  return minMs;
}

function finalizeCanonicalFunnel(state: OnboardingFunnelState): OnboardingFunnelState {
  const minMilestoneMs = findMinMilestoneReachedAtMs(state.milestones);
  const safeState: OnboardingFunnelState =
    minMilestoneMs !== null && state.startedAtMs === null
      ? {
          schemaVersion: state.schemaVersion,
          startedAtMs: minMilestoneMs,
          runsObserved: state.runsObserved,
          firstRunOutcome: state.firstRunOutcome,
          firstRunFloorReached: state.firstRunFloorReached,
          firstRunDeathCause: state.firstRunDeathCause,
          milestones: state.milestones,
        }
      : state;
  Object.freeze(safeState.milestones);
  Object.freeze(safeState);
  CANONICAL_FUNNEL_STATES.add(safeState);
  return safeState;
}

// ---------------------------------------------------------------------------
// Defensive Pure Validators & Clamping Primitives
// ---------------------------------------------------------------------------

function isUnsafeKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

function isSafeArray(value: unknown): value is readonly unknown[] {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
}

function isNonArrayObject(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  try {
    return !Array.isArray(value);
  } catch {
    return false;
  }
}

function safeHasOwn(obj: object, key: PropertyKey): boolean {
  try {
    return Object.prototype.hasOwnProperty.call(obj, key);
  } catch {
    return false;
  }
}

function safeReadProp(obj: unknown, key: string): unknown {
  if (typeof obj !== 'object' || obj === null) {
    return undefined;
  }
  try {
    return (obj as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

interface OwnPropReadResult {
  readonly present: boolean;
  readonly ok: boolean;
  readonly value: unknown;
}

function readEnumerableOwnPropOnce(obj: Record<string, unknown>, key: string): OwnPropReadResult {
  try {
    if (!Object.prototype.propertyIsEnumerable.call(obj, key)) {
      return { present: false, ok: true, value: undefined };
    }
    return { present: true, ok: true, value: obj[key] };
  } catch {
    return { present: true, ok: false, value: undefined };
  }
}

interface OwnRecordShape {
  readonly allOwnKeysAllowedAndEnumerableData: boolean;
  readonly hasNonAllowedEnumerableKey: boolean;
}

function inspectOwnRecordShape(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  requireAllAllowed: boolean,
): OwnRecordShape {
  try {
    const ownNames = Object.getOwnPropertyNames(record);
    const ownSymbols = Object.getOwnPropertySymbols(record);
    let allOk = ownSymbols.length === 0 && ownNames.length <= allowed.size;
    if (requireAllAllowed && ownNames.length !== allowed.size) {
      allOk = false;
    }
    if (allOk) {
      for (let i = 0; i < ownNames.length; i += 1) {
        const key = ownNames[i]!;
        if (!allowed.has(key)) {
          if (Object.prototype.propertyIsEnumerable.call(record, key)) {
            return {
              allOwnKeysAllowedAndEnumerableData: false,
              hasNonAllowedEnumerableKey: true,
            };
          }
          allOk = false;
          continue;
        }
        const desc = Object.getOwnPropertyDescriptor(record, key);
        if (
          desc === undefined ||
          !desc.enumerable ||
          desc.get !== undefined ||
          desc.set !== undefined
        ) {
          allOk = false;
        }
      }
      if (allOk) {
        return { allOwnKeysAllowedAndEnumerableData: true, hasNonAllowedEnumerableKey: false };
      }
    }
    let enumSeen = 0;
    for (const key in record) {
      if (Object.prototype.propertyIsEnumerable.call(record, key)) {
        if (!allowed.has(key)) {
          return { allOwnKeysAllowedAndEnumerableData: false, hasNonAllowedEnumerableKey: true };
        }
        enumSeen += 1;
        if (enumSeen > allowed.size) {
          return { allOwnKeysAllowedAndEnumerableData: false, hasNonAllowedEnumerableKey: true };
        }
      }
    }
    return { allOwnKeysAllowedAndEnumerableData: false, hasNonAllowedEnumerableKey: false };
  } catch {
    return { allOwnKeysAllowedAndEnumerableData: false, hasNonAllowedEnumerableKey: true };
  }
}

function safeArrayScanLimit(arr: readonly unknown[], cap: number): number {
  try {
    const rawLen = arr.length;
    if (typeof rawLen !== 'number' || !Number.isFinite(rawLen) || rawLen <= 0) {
      return 0;
    }
    return Math.min(Math.floor(rawLen), cap);
  } catch {
    return 0;
  }
}

function safeReadArrayElement(arr: readonly unknown[], index: number): unknown {
  try {
    if (!Object.prototype.hasOwnProperty.call(arr, index)) {
      return undefined;
    }
    return arr[index];
  } catch {
    return undefined;
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  try {
    if (Array.isArray(value)) {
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
  } catch {
    return false;
  }
}

function hasOnlyAllowedKeys(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
): boolean {
  try {
    let seen = 0;
    for (const key in record) {
      if (Object.prototype.propertyIsEnumerable.call(record, key)) {
        if (!allowed.has(key)) {
          return false;
        }
        seen += 1;
        if (seen > allowed.size) {
          return false;
        }
      }
    }
    return true;
  } catch {
    return false;
  }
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
  if (CANONICAL_FUNNEL_STATES.has(funnel)) {
    return (
      Object.prototype.hasOwnProperty.call(funnel.milestones, stepId) &&
      funnel.milestones[stepId] !== undefined
    );
  }
  try {
    const milestones = funnel.milestones;
    return (
      typeof milestones === 'object' &&
      milestones !== null &&
      Object.prototype.propertyIsEnumerable.call(milestones, stepId) &&
      milestones[stepId] !== undefined
    );
  } catch {
    return false;
  }
}

interface ParsedMilestoneResult {
  readonly milestone: OnboardingFunnelMilestone | null;
  readonly isCanonical: boolean;
}

function parseFunnelMilestoneSingleRead(value: unknown): ParsedMilestoneResult {
  if (!isPlainRecord(value)) {
    return { milestone: null, isCanonical: false };
  }
  const shape = inspectOwnRecordShape(value, VALID_MILESTONE_KEYS, false);
  if (shape.hasNonAllowedEnumerableKey) {
    return { milestone: null, isCanonical: false };
  }

  const reachedAtRead = readEnumerableOwnPropOnce(value, 'reachedAtMs');
  const elapsedRead = readEnumerableOwnPropOnce(value, 'elapsedFromStartMs');
  const runNumberRead = readEnumerableOwnPropOnce(value, 'runNumber');
  const floorRead = readEnumerableOwnPropOnce(value, 'floor');
  const stepsRead = readEnumerableOwnPropOnce(value, 'stepsTaken');
  const detailRead = readEnumerableOwnPropOnce(value, 'detail');

  if (
    !reachedAtRead.ok ||
    !elapsedRead.ok ||
    !runNumberRead.ok ||
    !floorRead.ok ||
    !stepsRead.ok ||
    !detailRead.ok
  ) {
    return { milestone: null, isCanonical: false };
  }

  const reachedAtMs = reachedAtRead.value;
  const elapsedFromStartMs = elapsedRead.value;
  const runNumber = runNumberRead.value;
  const floor = floorRead.value;
  const stepsTaken = stepsRead.value;
  const detail = detailRead.value;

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
    return { milestone: null, isCanonical: false };
  }
  if (detail !== undefined && !isValidOptionalBoundedString(detail, MAX_DETAIL_LEN)) {
    return { milestone: null, isCanonical: false };
  }

  const isCanonical =
    shape.allOwnKeysAllowedAndEnumerableData &&
    reachedAtRead.present &&
    elapsedRead.present &&
    runNumberRead.present &&
    floorRead.present &&
    stepsRead.present &&
    (!detailRead.present || detail !== undefined);

  return {
    milestone: Object.freeze({
      reachedAtMs,
      elapsedFromStartMs,
      runNumber,
      floor,
      stepsTaken,
      ...(detail !== undefined ? { detail } : {}),
    }),
    isCanonical,
  };
}

interface ResolvedFunnelBase {
  readonly snapshot: OnboardingFunnelState;
  readonly canonicalOriginal: OnboardingFunnelState | null;
}

function resolveNonCachedFunnelBase(funnel: unknown): ResolvedFunnelBase {
  if (!isPlainRecord(funnel)) {
    return { snapshot: createEmptyOnboardingFunnel(), canonicalOriginal: null };
  }

  const topShape = inspectOwnRecordShape(funnel, VALID_TOP_LEVEL_KEYS, true);
  let isCanonical = topShape.allOwnKeysAllowedAndEnumerableData;

  const schemaRead = readEnumerableOwnPropOnce(funnel, 'schemaVersion');
  const startedAtRead = readEnumerableOwnPropOnce(funnel, 'startedAtMs');
  const runsObservedRead = readEnumerableOwnPropOnce(funnel, 'runsObserved');
  const outcomeRead = readEnumerableOwnPropOnce(funnel, 'firstRunOutcome');
  const floorRead = readEnumerableOwnPropOnce(funnel, 'firstRunFloorReached');
  const deathCauseRead = readEnumerableOwnPropOnce(funnel, 'firstRunDeathCause');
  const milestonesRead = readEnumerableOwnPropOnce(funnel, 'milestones');

  if (
    !schemaRead.ok ||
    !startedAtRead.ok ||
    !runsObservedRead.ok ||
    !outcomeRead.ok ||
    !floorRead.ok ||
    !deathCauseRead.ok ||
    !milestonesRead.ok
  ) {
    isCanonical = false;
  }

  if (!schemaRead.present || schemaRead.value !== ONBOARDING_FUNNEL_SCHEMA_VERSION) {
    isCanonical = false;
  }

  const rawStartedAtMs = startedAtRead.value;
  if (!startedAtRead.present || (rawStartedAtMs !== null && !isNonNegSafeInt(rawStartedAtMs))) {
    isCanonical = false;
  }

  const rawRunsObserved = runsObservedRead.value;
  if (
    !runsObservedRead.present ||
    !isNonNegSafeInt(rawRunsObserved) ||
    rawRunsObserved > MAX_BOUNDED_FUNNEL_INT
  ) {
    isCanonical = false;
  }

  const rawOutcome = outcomeRead.value;
  if (
    !outcomeRead.present ||
    (rawOutcome !== null && rawOutcome !== 'victory' && rawOutcome !== 'defeat')
  ) {
    isCanonical = false;
  }

  const rawFloor = floorRead.value;
  if (
    !floorRead.present ||
    (rawFloor !== null &&
      (!isNonNegSafeInt(rawFloor) || rawFloor < 1 || rawFloor > MAX_FUNNEL_FLOOR))
  ) {
    isCanonical = false;
  }

  const rawDeathCause = deathCauseRead.value;
  if (
    !deathCauseRead.present ||
    (rawDeathCause !== null && !isValidOptionalBoundedString(rawDeathCause, MAX_DEATH_CAUSE_LEN))
  ) {
    isCanonical = false;
  }

  const rawMilestones = milestonesRead.value;
  const milestones: Partial<Record<OnboardingFunnelStepId, OnboardingFunnelMilestone>> = {};
  let recordedCount = 0;
  let minMilestoneReachedAtMs: number | null = null;

  if (!milestonesRead.present || !isPlainRecord(rawMilestones)) {
    isCanonical = false;
  } else {
    const milestonesShape = inspectOwnRecordShape(
      rawMilestones,
      ONBOARDING_FUNNEL_STEP_SET,
      false,
    );
    if (!milestonesShape.allOwnKeysAllowedAndEnumerableData) {
      isCanonical = false;
    }
    for (let i = 0; i < ONBOARDING_FUNNEL_STEPS.length; i += 1) {
      const stepId = ONBOARDING_FUNNEL_STEPS[i]!;
      const entryRead = readEnumerableOwnPropOnce(rawMilestones, stepId);
      if (!entryRead.ok) {
        isCanonical = false;
        continue;
      }
      if (!entryRead.present) {
        continue;
      }
      const parsed = parseFunnelMilestoneSingleRead(entryRead.value);
      if (!parsed.isCanonical) {
        isCanonical = false;
      }
      if (parsed.milestone !== null) {
        milestones[stepId] = parsed.milestone;
        recordedCount += 1;
        if (
          minMilestoneReachedAtMs === null ||
          parsed.milestone.reachedAtMs < minMilestoneReachedAtMs
        ) {
          minMilestoneReachedAtMs = parsed.milestone.reachedAtMs;
        }
      }
    }
  }

  if (recordedCount > 0 && rawStartedAtMs === null) {
    isCanonical = false;
  }

  const clampedStartedAtMs: number | null =
    typeof rawStartedAtMs === 'number' && Number.isFinite(rawStartedAtMs)
      ? clampNonNegInt(rawStartedAtMs, 0, Number.MAX_SAFE_INTEGER)
      : minMilestoneReachedAtMs;
  const startedAtMs: number | null =
    recordedCount > 0 && clampedStartedAtMs === null ? minMilestoneReachedAtMs : clampedStartedAtMs;

  const snapshot = finalizeCanonicalFunnel({
    schemaVersion: ONBOARDING_FUNNEL_SCHEMA_VERSION,
    startedAtMs,
    runsObserved: clampNonNegInt(rawRunsObserved, 0, MAX_BOUNDED_FUNNEL_INT),
    firstRunOutcome: normalizeFirstRunOutcome(rawOutcome),
    firstRunFloorReached: normalizeFirstRunFloorReached(rawFloor),
    firstRunDeathCause: sanitizeOptionalText(rawDeathCause, MAX_DEATH_CAUSE_LEN) ?? null,
    milestones,
  });

  return {
    snapshot,
    canonicalOriginal: isCanonical ? (funnel as unknown as OnboardingFunnelState) : null,
  };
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

function cloneCanonicalMilestones(
  safeFunnel: OnboardingFunnelState,
): Partial<Record<OnboardingFunnelStepId, OnboardingFunnelMilestone>> {
  const next: Partial<Record<OnboardingFunnelStepId, OnboardingFunnelMilestone>> = {};
  const src = safeFunnel.milestones;
  for (let i = 0; i < ONBOARDING_FUNNEL_STEPS.length; i += 1) {
    const stepId = ONBOARDING_FUNNEL_STEPS[i]!;
    if (Object.prototype.hasOwnProperty.call(src, stepId)) {
      const entry = src[stepId];
      if (entry !== undefined) {
        next[stepId] = entry;
      }
    }
  }
  return next;
}

function validateOnboardingFunnelState(value: unknown): OnboardingFunnelState | null {
  if (isCachedCanonicalFunnel(value)) {
    return value;
  }
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, VALID_TOP_LEVEL_KEYS)) {
    return null;
  }
  const schemaRead = readEnumerableOwnPropOnce(value, 'schemaVersion');
  const startedAtRead = readEnumerableOwnPropOnce(value, 'startedAtMs');
  const runsObservedRead = readEnumerableOwnPropOnce(value, 'runsObserved');
  const outcomeRead = readEnumerableOwnPropOnce(value, 'firstRunOutcome');
  const floorRead = readEnumerableOwnPropOnce(value, 'firstRunFloorReached');
  const deathCauseRead = readEnumerableOwnPropOnce(value, 'firstRunDeathCause');
  const milestonesRead = readEnumerableOwnPropOnce(value, 'milestones');

  if (
    !schemaRead.ok ||
    !startedAtRead.ok ||
    !runsObservedRead.ok ||
    !outcomeRead.ok ||
    !floorRead.ok ||
    !deathCauseRead.ok ||
    !milestonesRead.ok
  ) {
    return null;
  }

  if (schemaRead.value !== ONBOARDING_FUNNEL_SCHEMA_VERSION) {
    return null;
  }
  const startedAtMs = startedAtRead.value;
  if (startedAtMs !== null && !isNonNegSafeInt(startedAtMs)) {
    return null;
  }
  const runsObserved = runsObservedRead.value;
  if (!isNonNegSafeInt(runsObserved) || runsObserved > MAX_BOUNDED_FUNNEL_INT) {
    return null;
  }
  const firstRunOutcome = outcomeRead.value;
  if (firstRunOutcome !== null && firstRunOutcome !== 'victory' && firstRunOutcome !== 'defeat') {
    return null;
  }
  const firstRunFloorReached = floorRead.value;
  if (
    firstRunFloorReached !== null &&
    (!isNonNegSafeInt(firstRunFloorReached) ||
      firstRunFloorReached < 1 ||
      firstRunFloorReached > MAX_FUNNEL_FLOOR)
  ) {
    return null;
  }
  const firstRunDeathCause = deathCauseRead.value;
  if (
    firstRunDeathCause !== null &&
    !isValidOptionalBoundedString(firstRunDeathCause, MAX_DEATH_CAUSE_LEN)
  ) {
    return null;
  }
  const rawMilestones = milestonesRead.value;
  if (!isPlainRecord(rawMilestones)) {
    return null;
  }

  const milestones: Partial<Record<OnboardingFunnelStepId, OnboardingFunnelMilestone>> = {};
  let seenMilestoneKeys = 0;
  let recordedCount = 0;
  try {
    for (const key in rawMilestones) {
      if (!Object.prototype.propertyIsEnumerable.call(rawMilestones, key)) {
        continue;
      }
      if (!isValidFunnelStepId(key)) {
        return null;
      }
      seenMilestoneKeys += 1;
      if (seenMilestoneKeys > ONBOARDING_FUNNEL_STEPS.length) {
        return null;
      }
      const rawEntry = rawMilestones[key];
      if (rawEntry === undefined) {
        continue;
      }
      const parsed = parseFunnelMilestoneSingleRead(rawEntry);
      if (parsed.milestone === null) {
        return null;
      }
      milestones[key] = parsed.milestone;
      recordedCount += 1;
    }
  } catch {
    return null;
  }

  if (recordedCount > 0 && startedAtMs === null) {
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
  const cached = isCachedCanonicalFunnel(funnel);
  const resolved = cached ? null : resolveNonCachedFunnelBase(funnel);
  const snapshot = cached ? funnel : resolved!.snapshot;
  const passthrough = cached ? funnel : resolved!.canonicalOriginal;
  if (!isValidFunnelStepId(stepId) || !isPlainRecord(ctx)) {
    return passthrough ?? snapshot;
  }
  if (hasCanonicalMilestone(snapshot, stepId)) {
    return passthrough ?? snapshot;
  }
  const reachedAtMs = clampNonNegInt(safeReadProp(ctx, 'nowMs'), 0, Number.MAX_SAFE_INTEGER);
  const startedAtMs = snapshot.startedAtMs !== null ? snapshot.startedAtMs : reachedAtMs;
  const elapsedFromStartMs = Math.max(0, reachedAtMs - startedAtMs);
  const safeRunsObserved = snapshot.runsObserved;
  const defaultRunNumber = Math.max(1, safeRunsObserved);
  const rawRunNumber = safeReadProp(ctx, 'runNumber');
  const runNumber = clampNonNegInt(
    rawRunNumber ?? defaultRunNumber,
    defaultRunNumber,
    MAX_BOUNDED_FUNNEL_INT,
  );
  const rawFloor = safeReadProp(ctx, 'floor');
  const floor = clampNonNegInt(rawFloor ?? 0, 0, MAX_FUNNEL_FLOOR);
  const rawSteps = safeReadProp(ctx, 'stepsTaken');
  const stepsTaken = clampNonNegInt(rawSteps ?? 0, 0, MAX_BOUNDED_FUNNEL_INT);
  const detail = sanitizeOptionalText(safeReadProp(ctx, 'detail'), MAX_DETAIL_LEN);

  const nextMilestones = cloneCanonicalMilestones(snapshot);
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
    firstRunOutcome: snapshot.firstRunOutcome,
    firstRunFloorReached: snapshot.firstRunFloorReached,
    firstRunDeathCause: snapshot.firstRunDeathCause,
    milestones: nextMilestones,
  });
}

export function observeRunStartForFunnel(
  funnel: OnboardingFunnelState,
  state: RunState,
  metaRunsAttempted: number,
  nowMs: number,
): OnboardingFunnelState {
  const cached = isCachedCanonicalFunnel(funnel);
  const resolved = cached ? null : resolveNonCachedFunnelBase(funnel);
  const snapshot = cached ? funnel : resolved!.snapshot;
  const passthrough = cached ? funnel : resolved!.canonicalOriginal;
  if (!isPlainRecord(state)) {
    return passthrough ?? snapshot;
  }
  const safeMetaRuns = clampNonNegInt(metaRunsAttempted, 0, MAX_BOUNDED_FUNNEL_INT);
  const safeSeed = clampNonNegInt(safeReadProp(state, 'seed'), 0, Number.MAX_SAFE_INTEGER);
  const seedDetail = `seed:${safeSeed}`;
  const existingRun1 = hasCanonicalMilestone(snapshot, 'run1_started')
    ? snapshot.milestones.run1_started
    : undefined;
  if (
    safeMetaRuns === 0 &&
    !hasCanonicalMilestone(snapshot, 'first_run_ended') &&
    existingRun1 !== undefined &&
    existingRun1.detail === seedDetail
  ) {
    return passthrough ?? snapshot;
  }

  const safeNowMs = clampNonNegInt(nowMs, 0, Number.MAX_SAFE_INTEGER);
  const safeFloor = Math.max(1, clampNonNegInt(safeReadProp(state, 'floor'), 1, MAX_FUNNEL_FLOOR));
  const rawStateStats = safeReadProp(state, 'stats');
  const stateStats = isPlainRecord(rawStateStats) ? rawStateStats : null;
  const safeSteps = clampNonNegInt(
    stateStats !== null ? safeReadProp(stateStats, 'stepsTaken') : undefined,
    0,
    MAX_BOUNDED_FUNNEL_INT,
  );
  const safeRunsObserved = snapshot.runsObserved;
  const nextRunsObserved = Math.min(
    MAX_BOUNDED_FUNNEL_INT,
    Math.max(safeRunsObserved + 1, safeMetaRuns + 1),
  );

  let next: OnboardingFunnelState = finalizeCanonicalFunnel({
    schemaVersion: ONBOARDING_FUNNEL_SCHEMA_VERSION,
    startedAtMs: snapshot.startedAtMs,
    runsObserved: nextRunsObserved,
    firstRunOutcome: snapshot.firstRunOutcome,
    firstRunFloorReached: snapshot.firstRunFloorReached,
    firstRunDeathCause: snapshot.firstRunDeathCause,
    milestones: cloneCanonicalMilestones(snapshot),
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

function collectUnitUids(
  prevUnits: readonly unknown[] | null,
  nextUnits: readonly unknown[] | null,
  cap: number,
): ReadonlySet<string> {
  const uids = new Set<string>();
  const addUnits = (units: readonly unknown[] | null): void => {
    if (units === null || !isSafeArray(units)) {
      return;
    }
    const limit = safeArrayScanLimit(units, cap);
    for (let i = 0; i < limit; i += 1) {
      const unit = safeReadArrayElement(units, i);
      if (isPlainRecord(unit)) {
        const uid = safeReadProp(unit, 'uid');
        if (typeof uid === 'string' && uid.length > 0) {
          uids.add(uid);
        }
      }
    }
  };
  addUnits(prevUnits);
  addUnits(nextUnits);
  return uids;
}

function countValidRelics(relics: unknown): number {
  if (!isSafeArray(relics)) {
    return 0;
  }
  const limit = safeArrayScanLimit(relics, MAX_RELICS_SCAN);
  let count = 0;
  for (let i = 0; i < limit; i += 1) {
    const item = safeReadArrayElement(relics, i);
    if (isNonArrayObject(item)) {
      count += 1;
    }
  }
  return count;
}

function countValidStartingRelicIds(ids: unknown): number {
  if (!isSafeArray(ids)) {
    return 0;
  }
  const limit = safeArrayScanLimit(ids, MAX_STARTING_RELIC_IDS_SCAN);
  let count = 0;
  for (let i = 0; i < limit; i += 1) {
    const id = safeReadArrayElement(ids, i);
    if (typeof id === 'string' && id.trim().length > 0) {
      count += 1;
    }
  }
  return count;
}

function isMemberFaintedRecord(member: unknown): boolean {
  if (!isPlainRecord(member)) {
    return false;
  }
  const hp = safeReadProp(member, 'hp');
  return typeof hp !== 'number' || !Number.isFinite(hp) || hp <= 0;
}

const END_OF_TURN_ATTACK_SKILL_IDS: ReadonlySet<string> = new Set([
  'echo_discharge',
  'corrode_seep',
  'echo_wind',
  'seal_flutter',
  'ember_glimmer',
]);

function computeEffectiveUnitSpd(unit: unknown): number | null {
  if (!isPlainRecord(unit) || !safeHasOwn(unit, 'spd')) {
    return null;
  }
  const rawSpd = safeReadProp(unit, 'spd');
  const baseSpd =
    typeof rawSpd === 'number' && Number.isFinite(rawSpd) && rawSpd > 0
      ? Math.max(1, clampNonNegInt(rawSpd, 1, 1_000_000))
      : 1;
  let sealStacks = 0;
  const rawStatuses = safeReadProp(unit, 'statuses');
  if (isSafeArray(rawStatuses)) {
    const statusLimit = safeArrayScanLimit(rawStatuses, MAX_UNIT_STATUSES_SCAN);
    for (let i = 0; i < statusLimit; i += 1) {
      const st = safeReadArrayElement(rawStatuses, i);
      if (isPlainRecord(st) && safeReadProp(st, 'id') === 'seal') {
        const stacks = safeReadProp(st, 'stacks');
        if (typeof stacks === 'number' && Number.isFinite(stacks) && stacks > 0) {
          sealStacks = Math.min(99, sealStacks + Math.floor(stacks));
        }
      }
    }
  }
  const slow = sealStacks >= 3 ? Math.min(4, sealStacks - 2) : 0;
  return Math.max(1, baseSpd - slow);
}

function readFiniteNonNegNumber(record: unknown, key: string): number | null {
  if (!isPlainRecord(record)) {
    return null;
  }
  const raw = safeReadProp(record, key);
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : null;
}

function findUnitByUid(units: readonly unknown[], uid: string, cap: number): unknown {
  const limit = safeArrayScanLimit(units, cap);
  for (let i = 0; i < limit; i += 1) {
    const unit = safeReadArrayElement(units, i);
    if (isPlainRecord(unit) && safeReadProp(unit, 'uid') === uid) {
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
  try {
    let scanned = 0;
    for (const key in nextCooldowns) {
      if (!Object.prototype.hasOwnProperty.call(nextCooldowns, key)) {
        continue;
      }
      scanned += 1;
      if (scanned > MAX_COOLDOWN_KEYS_SCAN) {
        break;
      }
      if (!key.startsWith(prefix)) {
        continue;
      }
      const rawNext = safeReadProp(nextCooldowns, key);
      if (typeof rawNext !== 'number' || !Number.isFinite(rawNext) || rawNext <= 0) {
        continue;
      }
      const nextVal = Math.floor(rawNext);
      let prevVal = 0;
      if (prevRecord !== null && safeHasOwn(prevRecord, key)) {
        const rawPrev = safeReadProp(prevRecord, key);
        if (typeof rawPrev === 'number' && Number.isFinite(rawPrev) && rawPrev > 0) {
          prevVal = Math.floor(rawPrev);
        }
      }
      if (nextVal > prevVal) {
        return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

function hasEnemyHostilityDecrease(prevEnemies: unknown, nextEnemies: unknown): boolean {
  if (!isSafeArray(prevEnemies) || !isSafeArray(nextEnemies)) {
    return false;
  }
  const limit = safeArrayScanLimit(nextEnemies, MAX_BATTLE_ENEMIES_SCAN);
  for (let i = 0; i < limit; i += 1) {
    const nextEnemy = safeReadArrayElement(nextEnemies, i);
    if (!isPlainRecord(nextEnemy)) {
      continue;
    }
    const enemyUid = safeReadProp(nextEnemy, 'uid');
    if (typeof enemyUid !== 'string' || enemyUid.length === 0) {
      continue;
    }
    const nextHostility = readFiniteNonNegNumber(nextEnemy, 'hostility');
    if (nextHostility === null) {
      continue;
    }
    const prevEnemy = findUnitByUid(prevEnemies, enemyUid, MAX_BATTLE_ENEMIES_SCAN);
    const prevHostility = readFiniteNonNegNumber(prevEnemy, 'hostility');
    if (prevHostility !== null && nextHostility < prevHostility) {
      return true;
    }
  }
  return false;
}

function eventIsBossSignal(evType: string): boolean {
  return (
    evType === 'boss_appeared' ||
    evType === 'boss_phase_changed' ||
    evType === 'boss_charge_started' ||
    evType === 'boss_charge_interrupted' ||
    evType === 'boss_ultimate_unleashed' ||
    evType === 'boss_summoned' ||
    evType === 'boss_element_shifted' ||
    evType === 'boss_defeated'
  );
}

function eventGrantedExplicitRelic(ev: Record<string, unknown>, evType: string): boolean {
  switch (evType) {
    case 'battle_reward_claimed':
    case 'vault_resolved':
    case 'altar_resolved':
    case 'elite_trial_resolved':
    case 'secret_room_claimed': {
      const relicId = safeReadProp(ev, 'relicId');
      return typeof relicId === 'string' && relicId.trim().length > 0;
    }
    case 'boss_defeated':
      return safeReadProp(ev, 'relicRewardGranted') === true;
    default:
      return false;
  }
}

function readSimInputType(value: unknown): string | undefined {
  if (!isPlainRecord(value)) {
    return undefined;
  }
  const inputType = safeReadProp(value, 'type');
  return typeof inputType === 'string' && inputType.length > 0 ? inputType : undefined;
}

export function observeRunStepForFunnel(
  funnel: OnboardingFunnelState,
  prevState: RunState | null,
  nextState: RunState,
  nowMs?: number,
  deathCauseOrInput?: string | Input | null,
  inputOrDeathCause?: Input | string | null,
): OnboardingFunnelState {
  const cached = isCachedCanonicalFunnel(funnel);
  const resolved = cached ? null : resolveNonCachedFunnelBase(funnel);
  const snapshot = cached ? funnel : resolved!.snapshot;
  const passthrough = cached ? funnel : resolved!.canonicalOriginal;
  if (!isPlainRecord(nextState)) {
    return passthrough ?? snapshot;
  }
  if (areAllStepObservableMilestonesRecorded(snapshot)) {
    return passthrough ?? snapshot;
  }

  let deathCauseName: string | null | undefined;
  let stepInputType: string | undefined;
  if (typeof deathCauseOrInput === 'string' || deathCauseOrInput === null) {
    deathCauseName = deathCauseOrInput;
  } else {
    stepInputType = readSimInputType(deathCauseOrInput);
  }
  if (typeof inputOrDeathCause === 'string' || inputOrDeathCause === null) {
    if (deathCauseName === undefined) {
      deathCauseName = inputOrDeathCause;
    }
  } else if (stepInputType === undefined) {
    stepInputType = readSimInputType(inputOrDeathCause);
  }

  const safePrev = isPlainRecord(prevState) ? (prevState as unknown as RunState) : null;
  const rawNextStats = safeReadProp(nextState, 'stats');
  const nextStats = isPlainRecord(rawNextStats) ? rawNextStats : null;
  const rawPrevStats = safePrev !== null ? safeReadProp(safePrev, 'stats') : null;
  const prevStats = isPlainRecord(rawPrevStats) ? rawPrevStats : null;
  const rawLastEvents = safeReadProp(nextState, 'lastEvents');
  const events: readonly unknown[] = isSafeArray(rawLastEvents) ? rawLastEvents : [];
  const eventsLimit = safeArrayScanLimit(events, MAX_LAST_EVENTS_SCAN);

  let hasRunResetEvent = stepInputType === 'restart';
  let hasMovedEvent = false;
  let hasBattleEnteredEvent = false;
  let hasPactEvent = false;
  let hasPactSucceededEvent = false;
  let hasFleeEvent = false;
  let hasExplicitRelicGrantEvent = false;
  let hasFloorDescendedEvent = false;
  let hasBossEvent = false;
  let hasIgnoredUseSkillEvent = false;
  let hasIgnoredBattleAction = false;
  let deferredBattleEvents: Record<string, unknown>[] | null = null;
  let deferredBattleTypes: string[] | null = null;

  // Single pass over lastEvents[0..eventsLimit-1]: reads each element and ev.type strictly once.
  // Steady explore steps allocate zero arrays because only battle/switch events defer until sameRunAsPrev is resolved.
  for (let i = 0; i < eventsLimit; i += 1) {
    const ev = safeReadArrayElement(events, i);
    if (!isPlainRecord(ev)) {
      continue;
    }
    const evType = safeReadProp(ev, 'type');
    if (typeof evType !== 'string') {
      continue;
    }
    switch (evType) {
      case 'run_started':
      case 'run_restarted':
        hasRunResetEvent = true;
        break;
      case 'moved':
        hasMovedEvent = true;
        break;
      case 'encounter_triggered':
        hasBattleEnteredEvent = true;
        if (safeReadProp(ev, 'tier') === 'boss') {
          hasBossEvent = true;
        }
        break;
      case 'phase_changed':
        if (safeReadProp(ev, 'to') === 'battle') {
          hasBattleEnteredEvent = true;
        }
        break;
      case 'action_ignored':
        hasIgnoredBattleAction = true;
        if (safeReadProp(ev, 'inputType') === 'use_skill') {
          hasIgnoredUseSkillEvent = true;
        }
        break;
      case 'pact_attempted':
        hasPactEvent = true;
        break;
      case 'pact_resolved':
        hasPactEvent = true;
        if (safeReadProp(ev, 'succeeded') === true) {
          hasPactSucceededEvent = true;
        }
        break;
      case 'fled':
        hasFleeEvent = true;
        break;
      case 'floor_descended':
        hasFloorDescendedEvent = true;
        break;
      case 'attack_resolved':
      case 'attack_missed':
      case 'heal_resolved':
      case 'shield_broken':
      case 'weakness_applied':
      case 'status_applied':
      case 'status_damage':
      case 'boss_ultimate_unleashed':
      case 'unit_fainted':
      case 'active_switched':
        if (deferredBattleEvents === null) {
          deferredBattleEvents = [ev];
          deferredBattleTypes = [evType];
        } else {
          deferredBattleEvents.push(ev);
          deferredBattleTypes!.push(evType);
        }
        break;
      default:
        break;
    }
    if (eventIsBossSignal(evType)) {
      hasBossEvent = true;
    }
    if (eventGrantedExplicitRelic(ev, evType)) {
      hasExplicitRelicGrantEvent = true;
    }
  }

  const prevSeed = safePrev !== null ? safeReadProp(safePrev, 'seed') : undefined;
  const nextSeed = safeReadProp(nextState, 'seed');
  const prevTick = safePrev !== null ? safeReadProp(safePrev, 'tick') : undefined;
  const nextTick = safeReadProp(nextState, 'tick');
  const sameRunAsPrev =
    safePrev !== null &&
    !hasRunResetEvent &&
    prevSeed === nextSeed &&
    (typeof prevTick !== 'number' || typeof nextTick !== 'number' || nextTick >= prevTick);

  const rawNextPhase = safeReadProp(nextState, 'phase');
  const rawPhase: string = typeof rawNextPhase === 'string' ? rawNextPhase : '';
  const isGameoverPhase = rawPhase === 'gameover' || rawPhase === 'defeat';
  const wasInBattle = sameRunAsPrev && safeReadProp(safePrev, 'phase') === 'battle';
  const rawNextBattle = safeReadProp(nextState, 'battle');
  const nextBattleRecord = isPlainRecord(rawNextBattle) ? rawNextBattle : null;
  const nextBattle = rawPhase === 'battle' ? nextBattleRecord : null;
  const rawPrevBattle = sameRunAsPrev ? safeReadProp(safePrev, 'battle') : null;
  const prevBattleRecord = isPlainRecord(rawPrevBattle) ? rawPrevBattle : null;
  const prevBattle = wasInBattle ? prevBattleRecord : null;
  const isInBattle = rawPhase === 'battle' && nextBattle !== null;

  const rawNextParty = safeReadProp(nextState, 'party');
  const nextParty = isPlainRecord(rawNextParty) ? rawNextParty : null;
  const rawPrevParty = safePrev !== null ? safeReadProp(safePrev, 'party') : null;
  const prevParty = isPlainRecord(rawPrevParty) ? rawPrevParty : null;
  const rawNextActiveIndex = nextParty !== null ? safeReadProp(nextParty, 'activeIndex') : undefined;
  const nextActiveIndex =
    typeof rawNextActiveIndex === 'number' &&
    Number.isInteger(rawNextActiveIndex) &&
    rawNextActiveIndex >= 0
      ? rawNextActiveIndex
      : -1;
  const rawPrevActiveIndex = prevParty !== null ? safeReadProp(prevParty, 'activeIndex') : undefined;
  const prevActiveIndex =
    typeof rawPrevActiveIndex === 'number' &&
    Number.isInteger(rawPrevActiveIndex) &&
    rawPrevActiveIndex >= 0
      ? rawPrevActiveIndex
      : -1;

  // Lazily access members / enemies / UID sets / milestone context so steady explore steps do zero scans/allocations
  let prevMembersCache: readonly unknown[] | null = null;
  const getPrevMembers = (): readonly unknown[] => {
    if (prevMembersCache === null) {
      const rawMembers = prevParty !== null ? safeReadProp(prevParty, 'members') : undefined;
      prevMembersCache = isSafeArray(rawMembers) ? rawMembers : [];
    }
    return prevMembersCache;
  };
  let nextMembersCache: readonly unknown[] | null = null;
  const getNextMembers = (): readonly unknown[] => {
    if (nextMembersCache === null) {
      const rawMembers = nextParty !== null ? safeReadProp(nextParty, 'members') : undefined;
      nextMembersCache = isSafeArray(rawMembers) ? rawMembers : [];
    }
    return nextMembersCache;
  };
  let prevEnemiesCache: readonly unknown[] | null = null;
  const getPrevEnemies = (): readonly unknown[] => {
    if (prevEnemiesCache === null) {
      const rawEnemies =
        prevBattleRecord !== null ? safeReadProp(prevBattleRecord, 'enemies') : undefined;
      prevEnemiesCache = isSafeArray(rawEnemies) ? rawEnemies : [];
    }
    return prevEnemiesCache;
  };
  let nextEnemiesCache: readonly unknown[] | null = null;
  const getNextEnemies = (): readonly unknown[] => {
    if (nextEnemiesCache === null) {
      const rawEnemies =
        nextBattleRecord !== null ? safeReadProp(nextBattleRecord, 'enemies') : undefined;
      nextEnemiesCache = isSafeArray(rawEnemies) ? rawEnemies : [];
    }
    return nextEnemiesCache;
  };
  let allyUidsCache: ReadonlySet<string> | null = null;
  const getAllyUids = (): ReadonlySet<string> => {
    if (allyUidsCache === null) {
      allyUidsCache = collectUnitUids(
        sameRunAsPrev ? getPrevMembers() : null,
        getNextMembers(),
        MAX_PARTY_MEMBERS_SCAN,
      );
    }
    return allyUidsCache;
  };
  let enemyUidsCache: ReadonlySet<string> | null = null;
  const getEnemyUids = (): ReadonlySet<string> => {
    if (enemyUidsCache === null) {
      enemyUidsCache = collectUnitUids(
        sameRunAsPrev ? getPrevEnemies() : null,
        getNextEnemies(),
        MAX_BATTLE_ENEMIES_SCAN,
      );
    }
    return enemyUidsCache;
  };
  let faintedPlayerUids: Set<string> | null = null;

  const safeFloor = Math.max(1, clampNonNegInt(safeReadProp(nextState, 'floor'), 1, MAX_FUNNEL_FLOOR));
  const safeSteps = clampNonNegInt(
    nextStats !== null ? safeReadProp(nextStats, 'stepsTaken') : undefined,
    0,
    MAX_BOUNDED_FUNNEL_INT,
  );
  let baseCtxCache: RecordFunnelMilestoneContext | null = null;
  const getBaseCtx = (): RecordFunnelMilestoneContext => {
    if (baseCtxCache === null) {
      baseCtxCache = {
        nowMs: clampNonNegInt(nowMs, 0, Number.MAX_SAFE_INTEGER),
        runNumber: Math.max(1, clampNonNegInt(snapshot.runsObserved, 0, MAX_BOUNDED_FUNNEL_INT)),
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
      if (sameRunAsPrev && prevActiveIndex >= 0 && prevActiveIndex < MAX_PARTY_MEMBERS_SCAN) {
        const members = getPrevMembers();
        if (prevActiveIndex < safeArrayScanLimit(members, MAX_PARTY_MEMBERS_SCAN)) {
          prevActiveMemberCache = safeReadArrayElement(members, prevActiveIndex);
        }
      }
    }
    return prevActiveMemberCache;
  };

  let prevActiveUid: string | undefined;
  if (wasInBattle) {
    const member = getPrevActiveMember();
    if (isPlainRecord(member)) {
      const memberUid = safeReadProp(member, 'uid');
      if (typeof memberUid === 'string' && memberUid.length > 0) {
        prevActiveUid = memberUid;
      }
    }
  }

  let hasAllyAttackEvent = false;
  let hasAllyHealEvent = false;
  let hasEnemyShieldBrokenEvent = false;
  let hasEnemyWeaknessEvent = false;
  let hasEnemyStatusAppliedEvent = false;
  let hasAnySwitchEvent = false;
  let hasNonFaintSwitchEvent = false;
  let prevActiveFaintedInEvents = false;
  let hasPrevActiveDirectActionBeforeFaint = false;
  let hasPrevActiveActiveAttackBeforeFaint = false;
  let hasEnemyNonEmberStatusBeforeFaint = false;
  let prevActiveTookHpDamageBeforeFaint = false;
  let prevActiveSurvivedHpHitBeforeFaint = false;
  let prevActiveShieldConsumedBeforeFirstHpHit = 0;
  let prevActiveShieldBrokenBeforeFirstHpHit = false;
  let otherAllyFaintedBeforePrevActive = false;
  let inPostTurnQueuePhase = false;
  let prevActiveFaintCauseKind: 'none' | 'enemy_attack' | 'end_of_turn_dot' = 'none';
  let prevActiveFaintAttackerUid: string | undefined;
  let bossUltimateUid: string | undefined;

  if (deferredBattleEvents !== null) {
    for (let i = 0; i < deferredBattleEvents.length; i += 1) {
      const ev = deferredBattleEvents[i]!;
      const evType = deferredBattleTypes![i]!;
      switch (evType) {
        case 'attack_resolved':
        case 'attack_missed': {
          const actorUid = safeReadProp(ev, 'actorUid');
          const skillId = safeReadProp(ev, 'skillId');
          if (typeof actorUid === 'string' && getAllyUids().has(actorUid)) {
            hasAllyAttackEvent = true;
            const isEotPassiveAttack =
              typeof skillId === 'string' && END_OF_TURN_ATTACK_SKILL_IDS.has(skillId);
            if (
              !prevActiveFaintedInEvents &&
              !isEotPassiveAttack &&
              (prevActiveUid === undefined || actorUid === prevActiveUid)
            ) {
              hasPrevActiveDirectActionBeforeFaint = true;
              hasPrevActiveActiveAttackBeforeFaint = true;
            }
          } else if (evType === 'attack_resolved') {
            const isEotEnemyAttack =
              typeof skillId === 'string' && END_OF_TURN_ATTACK_SKILL_IDS.has(skillId);
            if (isEotEnemyAttack) {
              inPostTurnQueuePhase = true;
            }
            const targetUid = safeReadProp(ev, 'targetUid');
            if (
              !prevActiveFaintedInEvents &&
              prevActiveUid !== undefined &&
              targetUid === prevActiveUid &&
              typeof actorUid === 'string' &&
              actorUid.length > 0
            ) {
              if (inPostTurnQueuePhase) {
                prevActiveFaintCauseKind = 'end_of_turn_dot';
                prevActiveFaintAttackerUid = undefined;
              } else {
                prevActiveFaintCauseKind = 'enemy_attack';
                prevActiveFaintAttackerUid = actorUid;
              }
              const rawBlocked = safeReadProp(ev, 'blockedByShield');
              const blocked =
                typeof rawBlocked === 'number' && Number.isFinite(rawBlocked) && rawBlocked > 0
                  ? rawBlocked
                  : 0;
              const rawDmg = safeReadProp(ev, 'damage');
              const dmg =
                typeof rawDmg === 'number' && Number.isFinite(rawDmg) && rawDmg > 0 ? rawDmg : 0;
              if (!prevActiveTookHpDamageBeforeFaint) {
                prevActiveShieldConsumedBeforeFirstHpHit += blocked;
              } else {
                prevActiveSurvivedHpHitBeforeFaint = true;
              }
              if (dmg > 0) {
                prevActiveTookHpDamageBeforeFaint = true;
              }
            }
          }
          break;
        }
        case 'heal_resolved': {
          const actorUid = safeReadProp(ev, 'actorUid');
          if (typeof actorUid === 'string' && getAllyUids().has(actorUid)) {
            hasAllyHealEvent = true;
            if (
              !prevActiveFaintedInEvents &&
              (prevActiveUid === undefined || actorUid === prevActiveUid)
            ) {
              hasPrevActiveDirectActionBeforeFaint = true;
            }
          }
          break;
        }
        case 'shield_broken': {
          const targetUid = safeReadProp(ev, 'targetUid');
          if (
            typeof targetUid === 'string' &&
            (getEnemyUids().has(targetUid) || !getAllyUids().has(targetUid))
          ) {
            hasEnemyShieldBrokenEvent = true;
            if (!prevActiveFaintedInEvents) {
              hasPrevActiveDirectActionBeforeFaint = true;
            }
          } else if (
            !prevActiveFaintedInEvents &&
            prevActiveUid !== undefined &&
            targetUid === prevActiveUid &&
            !prevActiveTookHpDamageBeforeFaint
          ) {
            prevActiveShieldBrokenBeforeFirstHpHit = true;
          }
          break;
        }
        case 'weakness_applied': {
          const targetUid = safeReadProp(ev, 'targetUid');
          if (
            typeof targetUid === 'string' &&
            (getEnemyUids().has(targetUid) || !getAllyUids().has(targetUid))
          ) {
            hasEnemyWeaknessEvent = true;
            if (!prevActiveFaintedInEvents) {
              hasPrevActiveDirectActionBeforeFaint = true;
            }
          }
          break;
        }
        case 'status_applied': {
          const targetUid = safeReadProp(ev, 'targetUid');
          const statusId = safeReadProp(ev, 'statusId');
          if (
            typeof targetUid === 'string' &&
            targetUid.length > 0 &&
            !getAllyUids().has(targetUid) &&
            statusId !== 'ember'
          ) {
            hasEnemyStatusAppliedEvent = true;
            if (!prevActiveFaintedInEvents) {
              hasEnemyNonEmberStatusBeforeFaint = true;
            }
          }
          break;
        }
        case 'status_damage': {
          const statusId = safeReadProp(ev, 'statusId');
          if (statusId !== 'ember_recoil') {
            inPostTurnQueuePhase = true;
          }
          const targetUid = safeReadProp(ev, 'targetUid');
          if (
            !prevActiveFaintedInEvents &&
            prevActiveUid !== undefined &&
            targetUid === prevActiveUid &&
            statusId !== 'ember_recoil'
          ) {
            prevActiveFaintCauseKind = 'end_of_turn_dot';
            prevActiveFaintAttackerUid = undefined;
            const rawBlocked = safeReadProp(ev, 'blockedByShield');
            const blocked =
              typeof rawBlocked === 'number' && Number.isFinite(rawBlocked) && rawBlocked > 0
                ? rawBlocked
                : 0;
            const rawDmg = safeReadProp(ev, 'damage');
            const dmg =
              typeof rawDmg === 'number' && Number.isFinite(rawDmg) && rawDmg > 0 ? rawDmg : 0;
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
        }
        case 'boss_ultimate_unleashed': {
          inPostTurnQueuePhase = true;
          const bossUid = safeReadProp(ev, 'bossUid');
          if (typeof bossUid === 'string' && bossUid.length > 0) {
            bossUltimateUid = bossUid;
          }
          break;
        }
        case 'unit_fainted': {
          const side = safeReadProp(ev, 'side');
          const uid = safeReadProp(ev, 'uid');
          if (side === 'player' && typeof uid === 'string' && uid.length > 0) {
            if (faintedPlayerUids === null) {
              faintedPlayerUids = new Set<string>();
            }
            faintedPlayerUids.add(uid);
            if (prevActiveUid !== undefined) {
              if (uid === prevActiveUid) {
                prevActiveFaintedInEvents = true;
              } else if (!prevActiveFaintedInEvents) {
                otherAllyFaintedBeforePrevActive = true;
              }
            }
          }
          break;
        }
        case 'active_switched': {
          hasAnySwitchEvent = true;
          const rawFromIndex = safeReadProp(ev, 'fromIndex');
          const fromIndex =
            typeof rawFromIndex === 'number' &&
            Number.isInteger(rawFromIndex) &&
            rawFromIndex >= 0
              ? rawFromIndex
              : prevActiveIndex;
          const prevMembers = sameRunAsPrev ? getPrevMembers() : [];
          const nextMembers = getNextMembers();
          const prevFromMember =
            sameRunAsPrev &&
            fromIndex >= 0 &&
            fromIndex < safeArrayScanLimit(prevMembers, MAX_PARTY_MEMBERS_SCAN)
              ? safeReadArrayElement(prevMembers, fromIndex)
              : undefined;
          const nextFromMember =
            fromIndex >= 0 && fromIndex < safeArrayScanLimit(nextMembers, MAX_PARTY_MEMBERS_SCAN)
              ? safeReadArrayElement(nextMembers, fromIndex)
              : undefined;
          const rawPrevFromUid = isPlainRecord(prevFromMember)
            ? safeReadProp(prevFromMember, 'uid')
            : undefined;
          const prevFromUid = typeof rawPrevFromUid === 'string' ? rawPrevFromUid : undefined;
          const rawNextFromUid = isPlainRecord(nextFromMember)
            ? safeReadProp(nextFromMember, 'uid')
            : undefined;
          const nextFromUid = typeof rawNextFromUid === 'string' ? rawNextFromUid : undefined;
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
        default:
          break;
      }
    }
  }

  let next = snapshot;

  // 2. first_move
  if (!hasCanonicalMilestone(next, 'first_move') && (safeSteps > 0 || hasMovedEvent)) {
    next = recordFunnelMilestone(next, 'first_move', getBaseCtx());
  }

  // 3. first_battle_entered
  if (!hasCanonicalMilestone(next, 'first_battle_entered') && (isInBattle || hasBattleEnteredEvent)) {
    next = recordFunnelMilestone(next, 'first_battle_entered', getBaseCtx());
  }

  // Classify manual party switch vs automatic KO / battle-entry / flee promotion
  const nextPactsAttempted = clampNonNegInt(
    nextStats !== null ? safeReadProp(nextStats, 'pactsAttempted') : undefined,
    0,
    MAX_BOUNDED_FUNNEL_INT,
  );
  const prevPactsAttempted = clampNonNegInt(
    prevStats !== null ? safeReadProp(prevStats, 'pactsAttempted') : undefined,
    0,
    MAX_BOUNDED_FUNNEL_INT,
  );
  const effectivePactAction =
    hasPactEvent || (sameRunAsPrev && nextPactsAttempted > prevPactsAttempted);

  let prevActiveFaintedResolved = false;
  let prevActiveFaintedCache = false;
  const isPrevActiveFainted = (): boolean => {
    if (!prevActiveFaintedResolved) {
      prevActiveFaintedResolved = true;
      const prevActiveMember = getPrevActiveMember();
      const rawMemberUid = isPlainRecord(prevActiveMember)
        ? safeReadProp(prevActiveMember, 'uid')
        : undefined;
      const memberUid =
        prevActiveUid ?? (typeof rawMemberUid === 'string' ? rawMemberUid : undefined);
      const nextMembers = sameRunAsPrev ? getNextMembers() : [];
      const nextPrevActiveMember =
        sameRunAsPrev &&
        prevActiveIndex >= 0 &&
        prevActiveIndex < safeArrayScanLimit(nextMembers, MAX_PARTY_MEMBERS_SCAN)
          ? safeReadArrayElement(nextMembers, prevActiveIndex)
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
    (wasInBattle ||
      (stepInputType !== undefined && safePrev === null && (isInBattle || isGameoverPhase)))
  ) {
    const nextBattleTurn = nextBattle !== null ? safeReadProp(nextBattle, 'turn') : undefined;
    const prevBattleTurn = prevBattle !== null ? safeReadProp(prevBattle, 'turn') : undefined;
    const battleTurnAdvanced =
      wasInBattle &&
      isInBattle &&
      prevBattle !== null &&
      nextBattle !== null &&
      typeof nextBattleTurn === 'number' &&
      typeof prevBattleTurn === 'number' &&
      Number.isFinite(nextBattleTurn) &&
      Number.isFinite(prevBattleTurn) &&
      nextBattleTurn > prevBattleTurn;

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
          prevBattle !== null
        ) {
          const prevActiveSpd = computeEffectiveUnitSpd(prevActiveMember);
          if (prevActiveSpd !== null) {
            const killer = findUnitByUid(
              getPrevEnemies(),
              prevActiveFaintAttackerUid,
              MAX_BATTLE_ENEMIES_SCAN,
            );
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

      if (hasPrevActiveDirectActionBeforeFaint || hasEnemyNonEmberStatusBeforeFaint) {
        return true;
      }

      // State-delta evidence for genuine zero-event support casts (e.g. full-HP echo_lullaby / ember_hearth_wall):
      // (a) Active skill cooldown newly added or increased for prevActiveUid (bench promotion)
      if (
        nextBattle !== null &&
        prevActiveUid !== undefined &&
        hasCooldownIncreaseForActor(
          prevBattle !== null ? safeReadProp(prevBattle, 'skillCooldowns') : undefined,
          safeReadProp(nextBattle, 'skillCooldowns'),
          prevActiveUid,
        )
      ) {
        return true;
      }

      // (b) prevActive charge spent (always skill) or gained (when not outsped), or ally_all charge gain on bench
      const nextMembers = getNextMembers();
      const nextMembersLimit = safeArrayScanLimit(nextMembers, MAX_PARTY_MEMBERS_SCAN);
      const nextPrevActiveMember =
        prevActiveUid !== undefined
          ? findUnitByUid(nextMembers, prevActiveUid, MAX_PARTY_MEMBERS_SCAN)
          : prevActiveIndex >= 0 && prevActiveIndex < nextMembersLimit
            ? safeReadArrayElement(nextMembers, prevActiveIndex)
            : undefined;
      const prevCharge = readFiniteNonNegNumber(prevActiveMember, 'charge');
      const nextCharge = readFiniteNonNegNumber(nextPrevActiveMember, 'charge');
      if (prevCharge !== null && nextCharge !== null) {
        if (nextCharge < prevCharge) {
          return true;
        }
        if (nextCharge > prevCharge && !wasOutspedBeforeFaint) {
          return true;
        }
      }
      if (!wasOutspedBeforeFaint && !otherAllyFaintedBeforePrevActive) {
        const nextActiveMember =
          !isGameoverPhase && nextActiveIndex >= 0 && nextActiveIndex < nextMembersLimit
            ? safeReadArrayElement(nextMembers, nextActiveIndex)
            : undefined;
        const rawNextActiveUid = isPlainRecord(nextActiveMember)
          ? safeReadProp(nextActiveMember, 'uid')
          : undefined;
        const nextActiveUid =
          typeof rawNextActiveUid === 'string' && rawNextActiveUid.length > 0
            ? rawNextActiveUid
            : undefined;
        const prevMembers = getPrevMembers();
        const prevMembersLimit = safeArrayScanLimit(prevMembers, MAX_PARTY_MEMBERS_SCAN);
        for (let i = 0; i < prevMembersLimit; i += 1) {
          const prevM = safeReadArrayElement(prevMembers, i);
          if (!isPlainRecord(prevM)) {
            continue;
          }
          const prevMUid = safeReadProp(prevM, 'uid');
          if (
            typeof prevMUid !== 'string' ||
            prevMUid.length === 0 ||
            prevMUid === prevActiveUid ||
            (!isGameoverPhase &&
              (nextActiveUid !== undefined ? prevMUid === nextActiveUid : i === nextActiveIndex)) ||
            isMemberFaintedRecord(prevM)
          ) {
            continue;
          }
          const prevBenchCharge = readFiniteNonNegNumber(prevM, 'charge');
          const nextBenchCharge = readFiniteNonNegNumber(
            findUnitByUid(nextMembers, prevMUid, MAX_PARTY_MEMBERS_SCAN),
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
      if (!wasOutspedBeforeFaint && !otherAllyFaintedBeforePrevActive) {
        const prevShield = readFiniteNonNegNumber(prevActiveMember, 'shield') ?? 0;
        const nextShield = readFiniteNonNegNumber(nextPrevActiveMember, 'shield') ?? 0;
        if (
          prevActiveShieldConsumedBeforeFirstHpHit > prevShield ||
          (prevActiveShieldBrokenBeforeFirstHpHit && prevShield === 0) ||
          (!prevActiveSurvivedHpHitBeforeFaint && nextShield > prevShield)
        ) {
          return true;
        }
      }

      // (d) Enemy hostility decreased on surviving battle state when prevActive was not outsped
      if (
        prevBattle !== null &&
        nextBattle !== null &&
        !wasOutspedBeforeFaint &&
        !otherAllyFaintedBeforePrevActive &&
        hasEnemyHostilityDecrease(getPrevEnemies(), getNextEnemies())
      ) {
        return true;
      }

      // (e) Speed-order invariant fallback (e.g. full-HP + full-charge echo_lullaby -> solo gameover where nextBattle === null)
      if (
        prevActiveActedBeforeFaintBySpeed &&
        (allowAllPhaseSpeedFallback || (isGameoverPhase && !otherAllyFaintedBeforePrevActive))
      ) {
        return true;
      }

      return false;
    };

    let skillCastDuringBattle = false;
    if (stepInputType !== undefined) {
      if (
        stepInputType === 'use_skill' &&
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
            clampNonNegInt(
              nextStats !== null ? safeReadProp(nextStats, 'damageDealt') : undefined,
              0,
              MAX_BOUNDED_FUNNEL_INT,
            ) >
            clampNonNegInt(
              prevStats !== null ? safeReadProp(prevStats, 'damageDealt') : undefined,
              0,
              MAX_BOUNDED_FUNNEL_INT,
            );
          skillCastDuringBattle =
            battleTurnAdvanced ||
            !isInBattle ||
            hasAllyAttackEvent ||
            hasAllyHealEvent ||
            hasEnemyShieldBrokenEvent ||
            hasEnemyWeaknessEvent ||
            hasEnemyStatusAppliedEvent ||
            damageIncreased;
        } else {
          // safePrev === null: require explicit battle-action evidence rather than bare !isInBattle
          skillCastDuringBattle =
            hasPrevActiveDirectActionBeforeFaint || hasEnemyNonEmberStatusBeforeFaint;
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
            clampNonNegInt(
              nextStats !== null ? safeReadProp(nextStats, 'damageDealt') : undefined,
              0,
              MAX_BOUNDED_FUNNEL_INT,
            ) >
            clampNonNegInt(
              prevStats !== null ? safeReadProp(prevStats, 'damageDealt') : undefined,
              0,
              MAX_BOUNDED_FUNNEL_INT,
            );
          skillCastDuringBattle =
            hasAllyAttackEvent ||
            battleTurnAdvanced ||
            damageIncreasedInBattle ||
            ((isInBattle || isGameoverPhase) && hasAllyHealEvent) ||
            hasEnemyShieldBrokenEvent ||
            hasEnemyWeaknessEvent ||
            hasEnemyStatusAppliedEvent;
        }
      }
    }

    if (skillCastDuringBattle) {
      next = recordFunnelMilestone(next, 'first_skill_cast', getBaseCtx());
    }
  }

  // 5. first_weakness_applied
  if (!hasCanonicalMilestone(next, 'first_weakness_applied')) {
    let enemyHasWeakness = false;
    if (!hasEnemyWeaknessEvent && isInBattle && nextBattle !== null) {
      const nextEnemies = getNextEnemies();
      const enemyLimit = safeArrayScanLimit(nextEnemies, MAX_BATTLE_ENEMIES_SCAN);
      for (let i = 0; i < enemyLimit; i += 1) {
        const e = safeReadArrayElement(nextEnemies, i);
        if (isPlainRecord(e)) {
          const weakness = safeReadProp(e, 'weakness');
          if (typeof weakness === 'number' && Number.isFinite(weakness) && weakness > 0) {
            enemyHasWeakness = true;
            break;
          }
        }
      }
      if (!enemyHasWeakness) {
        const rawPactFactors = safeReadProp(nextBattle, 'pactFactors');
        if (isPlainRecord(rawPactFactors)) {
          const pfWeakness = safeReadProp(rawPactFactors, 'weakness');
          if (typeof pfWeakness === 'number' && Number.isFinite(pfWeakness) && pfWeakness > 0) {
            enemyHasWeakness = true;
          }
        }
      }
    }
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
    (clampNonNegInt(
      nextStats !== null ? safeReadProp(nextStats, 'pactsSucceeded') : undefined,
      0,
      MAX_BOUNDED_FUNNEL_INT,
    ) > 0 ||
      hasPactSucceededEvent)
  ) {
    next = recordFunnelMilestone(next, 'first_pact_succeeded', getBaseCtx());
  }

  // 9. first_relic_claimed (valid non-null relic count growth or explicit non-skip relic grant)
  if (!hasCanonicalMilestone(next, 'first_relic_claimed')) {
    const nextRelicCount = countValidRelics(safeReadProp(nextState, 'relics'));
    const prevRelicCount = sameRunAsPrev
      ? countValidRelics(safeReadProp(safePrev, 'relics'))
      : countValidStartingRelicIds(safeReadProp(nextState, 'startingRelicIds'));
    const pendingShrineOffer = safeReadProp(nextState, 'pendingShrineOffer');
    const hasPendingShrineOffer = pendingShrineOffer !== null && pendingShrineOffer !== undefined;
    if (nextRelicCount > prevRelicCount || (!hasPendingShrineOffer && hasExplicitRelicGrantEvent)) {
      next = recordFunnelMilestone(next, 'first_relic_claimed', getBaseCtx());
    }
  }

  // 10. first_floor_descended
  const maxFloorReached = Math.max(
    safeFloor,
    clampNonNegInt(
      nextStats !== null ? safeReadProp(nextStats, 'maxFloorReached') : undefined,
      safeFloor,
      MAX_FUNNEL_FLOOR,
    ),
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
      (safeReadProp(nextBattle, 'isBoss') === true ||
        isPlainRecord(safeReadProp(nextBattle, 'bossState')));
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
            sanitizeOptionalText(
              nextStats !== null ? safeReadProp(nextStats, 'deathCause') : undefined,
              MAX_DEATH_CAUSE_LEN,
            ) ??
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

  return next === snapshot && passthrough !== null ? passthrough : next;
}

export function observeBaseCampVisitForFunnel(
  funnel: OnboardingFunnelState,
  runsAttempted: number,
  nowMs: number,
): OnboardingFunnelState {
  const cached = isCachedCanonicalFunnel(funnel);
  const resolved = cached ? null : resolveNonCachedFunnelBase(funnel);
  const snapshot = cached ? funnel : resolved!.snapshot;
  const passthrough = cached ? funnel : resolved!.canonicalOriginal;
  const safeRunsAttempted = clampNonNegInt(runsAttempted, 0, MAX_BOUNDED_FUNNEL_INT);
  const safeRunsObserved = snapshot.runsObserved;
  const next = recordFunnelMilestone(snapshot, 'first_basecamp_visited', {
    nowMs,
    runNumber: Math.max(safeRunsObserved, safeRunsAttempted),
    floor: 0,
    stepsTaken: 0,
    detail: safeRunsAttempted > 0 ? 'post_run' : 'initial',
  });
  return next === snapshot && passthrough !== null ? passthrough : next;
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
