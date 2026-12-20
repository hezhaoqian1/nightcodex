import type {
  BattleState,
  CreatureInstance,
  EnemyIntent,
  PartyState,
  RelicInstance,
  RunState,
  StatusEffectState,
} from '../types';

export const STATUS_CORRODE = 'corrode';
export const STATUS_SEAL = 'seal';
export const STATUS_ECHO = 'echo';
export const STATUS_EMBER = 'ember';
export const STATUS_VULNERABLE = 'vulnerable';
export const STATUS_CHARGE_LOCK = 'charge_lock';
export const STATUS_WEAKNESS = 'weakness';
export const STATUS_PENDING_ECHO = 'pending_echo';

const MAX_STATUS_STACKS = 99;
const MAX_PENDING_ECHO_STACKS = 1000000;
const MAX_STATUS_SHIELD = 1_000_000;
const MAX_WEAKNESS_STACKS_LOCAL = 5;
const MAX_SEAL_SLOW = 4;
const SEAL_SLOW_THRESHOLD = 3;
const BP_UNIT = 10000;
const MAX_SAFE_PARTY_SCAN = 64;
const MAX_SAFE_ENEMIES_SCAN = 64;
const MAX_SAFE_STATUSES_SCAN = 64;
const MAX_SAFE_RELICS_SCAN = 256;

/**
 * Tracks plain objects/arrays created directly by `src/sim` (guaranteeing they
 * are NOT external Proxies). NEVER skips validation or scanning: callers MUST
 * still run full bounded own-descriptor verification on every pass, and may
 * reuse a reference by identity ONLY after 100% of shell and element checks pass.
 */
const SIM_OWNED_PLAIN_REFS = new WeakSet<object>();

const CREATURE_INSTANCE_KEYS = new Set<string>([
  'uid',
  'speciesId',
  'element',
  'clan',
  'row',
  'level',
  'hp',
  'maxHp',
  'shield',
  'atk',
  'def',
  'spd',
  'charge',
  'maxCharge',
  'weakness',
  'hostility',
  'skillIds',
  'affixes',
  'statuses',
  'powerScaleBp',
]);

const STATUS_EFFECT_KEYS = new Set<string>(['id', 'stacks', 'duration']);
const ENEMY_INTENT_KEYS = new Set<string>([
  'actorUid',
  'skillId',
  'targetSide',
  'targetRow',
  'estimatedDamage',
]);
const RELIC_INSTANCE_KEYS = new Set<string>([
  'id',
  'active',
  'charges',
  'maxCharges',
  'triggeredCount',
]);

export function markSimOwnedPlainRef<T extends object>(value: T): T {
  SIM_OWNED_PLAIN_REFS.add(value);
  return value;
}

export function isSimOwnedPlainRef(value: unknown): boolean {
  return value != null && typeof value === 'object' && SIM_OWNED_PLAIN_REFS.has(value);
}

export function isIntactSimOwnedArrayShell(value: unknown, expectedLen: number): boolean {
  if (!isSimOwnedPlainRef(value)) {
    return false;
  }
  try {
    const obj = value as object;
    if (Object.getPrototypeOf(obj) !== Array.prototype) {
      return false;
    }
    if (Object.getOwnPropertySymbols(obj).length !== 0) {
      return false;
    }
    const lenDesc = Object.getOwnPropertyDescriptor(obj, 'length');
    if (
      lenDesc === undefined ||
      !('value' in lenDesc) ||
      lenDesc.enumerable !== false ||
      lenDesc.configurable !== false ||
      lenDesc.value !== expectedLen
    ) {
      return false;
    }
    return Object.getOwnPropertyNames(obj).length === expectedLen + 1;
  } catch {
    return false;
  }
}

export function isIntactSimOwnedPlainObjectShell(
  value: unknown,
  allowedKeys: ReadonlySet<string>,
): boolean {
  if (!isSimOwnedPlainRef(value)) {
    return false;
  }
  try {
    const obj = value as object;
    if (Object.getPrototypeOf(obj) !== Object.prototype) {
      return false;
    }
    if (Object.getOwnPropertySymbols(obj).length !== 0) {
      return false;
    }
    const ownNames = Object.getOwnPropertyNames(obj);
    for (let i = 0; i < ownNames.length; i += 1) {
      const k = ownNames[i];
      if (k === undefined || !allowedKeys.has(k)) {
        return false;
      }
      const desc = Object.getOwnPropertyDescriptor(obj, k);
      if (desc === undefined || !('value' in desc) || desc.enumerable !== true) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

export function isIntactSimOwnedDataShell(value: unknown): boolean {
  if (!isSimOwnedPlainRef(value)) {
    return false;
  }
  try {
    const obj = value as object;
    if (Object.getPrototypeOf(obj) !== Object.prototype) {
      return false;
    }
    if (Object.getOwnPropertySymbols(obj).length !== 0) {
      return false;
    }
    const ownNames = Object.getOwnPropertyNames(obj);
    for (let i = 0; i < ownNames.length; i += 1) {
      const k = ownNames[i];
      if (k === undefined || isUnsafePlainKey(k)) {
        return false;
      }
      const desc = Object.getOwnPropertyDescriptor(obj, k);
      if (desc === undefined || !('value' in desc) || desc.enumerable !== true) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

export function resolveSafeFloorForCloneFallback(
  source: object,
  overrides: Readonly<Record<string, unknown>>,
  presnapshotted?: Readonly<Record<string, unknown>>,
): number {
  let rawFloor: unknown;
  if (Object.prototype.hasOwnProperty.call(overrides, 'floor')) {
    rawFloor = overrides['floor'];
  } else if (
    presnapshotted !== undefined &&
    Object.prototype.hasOwnProperty.call(presnapshotted, 'floor')
  ) {
    rawFloor = presnapshotted['floor'];
  } else {
    try {
      const floorDesc = Object.getOwnPropertyDescriptor(source, 'floor');
      if (floorDesc !== undefined && 'value' in floorDesc) {
        rawFloor = floorDesc.value;
      }
    } catch {
      rawFloor = undefined;
    }
  }
  return typeof rawFloor === 'number' && Number.isFinite(rawFloor)
    ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(1, Math.floor(rawFloor)))
    : 1;
}

function isUnsafePlainKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

/**
 * Single-pass bounded relic list sanitizer (cap 256). Always scans every slot
 * and relic field so post-step in-place mutations are caught; preserves the
 * original array reference ONLY when it is an intact sim-owned plain array
 * whose elements are all intact sim-owned plain RelicInstances with valid data.
 */
export function compactRelicListSafe(
  relics: readonly RelicInstance[] | null | undefined,
): readonly RelicInstance[] {
  if (relics == null || typeof relics !== 'object') {
    return markSimOwnedPlainRef([]);
  }
  let rawLen: unknown;
  try {
    if (!Array.isArray(relics)) {
      return markSimOwnedPlainRef([]);
    }
    rawLen = relics.length;
  } catch {
    return markSimOwnedPlainRef([]);
  }
  if (typeof rawLen !== 'number' || !Number.isInteger(rawLen) || rawLen < 0) {
    return markSimOwnedPlainRef([]);
  }
  if (rawLen === 0) {
    if (isIntactSimOwnedArrayShell(relics, 0)) {
      return relics;
    }
    return markSimOwnedPlainRef([]);
  }
  const truncated = rawLen > MAX_SAFE_RELICS_SCAN;
  const scanLen = truncated ? MAX_SAFE_RELICS_SCAN : rawLen;
  const arrayShellIntact = !truncated && isIntactSimOwnedArrayShell(relics, scanLen);
  let canReuseArray = arrayShellIntact;
  const compacted: RelicInstance[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < scanLen; i += 1) {
    const slot = readSafeOwnElement(relics, i, arrayShellIntact);
    if (!slot.ok) {
      canReuseArray = false;
      if (!slot.present) {
        break;
      }
      continue;
    }
    if (!slot.present) {
      canReuseArray = false;
      continue;
    }
    if (arrayShellIntact && !slot.isDataProp) {
      canReuseArray = false;
    }
    try {
      const entry = slot.value;
      if (entry == null || typeof entry !== 'object' || Array.isArray(entry)) {
        canReuseArray = false;
        continue;
      }
      const entryShellIntact =
        arrayShellIntact && isIntactSimOwnedPlainObjectShell(entry, RELIC_INSTANCE_KEYS);
      const r = entry as RelicInstance;
      const rawId: unknown = r.id;
      if (typeof rawId !== 'string') {
        canReuseArray = false;
        continue;
      }
      const trimmed = rawId.trim();
      if (trimmed.length === 0 || isUnsafePlainKey(trimmed) || seen.has(trimmed)) {
        canReuseArray = false;
        continue;
      }
      const rawActive: unknown = r.active;
      const rawCharges: unknown = r.charges;
      const rawMaxCharges: unknown = r.maxCharges;
      const rawTriggeredCount: unknown = r.triggeredCount;
      seen.add(trimmed);
      const chargesValid =
        rawCharges === undefined ||
        (typeof rawCharges === 'number' && Number.isFinite(rawCharges) && !Object.is(rawCharges, -0));
      const maxChargesValid =
        rawMaxCharges === undefined ||
        rawMaxCharges === null ||
        (typeof rawMaxCharges === 'number' &&
          Number.isFinite(rawMaxCharges) &&
          !Object.is(rawMaxCharges, -0));
      const triggeredValid =
        rawTriggeredCount === undefined ||
        (typeof rawTriggeredCount === 'number' &&
          Number.isFinite(rawTriggeredCount) &&
          !Object.is(rawTriggeredCount, -0));
      const entryClean =
        entryShellIntact &&
        rawId === trimmed &&
        (rawActive === true || rawActive === false) &&
        chargesValid &&
        maxChargesValid &&
        triggeredValid;
      if (entryClean) {
        compacted.push(r);
        continue;
      }
      canReuseArray = false;
      const snap: Record<string, unknown> = {
        id: trimmed,
        active: rawActive === true,
      };
      if (rawCharges !== undefined) {
        snap['charges'] =
          typeof rawCharges === 'number' && Number.isFinite(rawCharges)
            ? rawCharges === 0
              ? 0
              : rawCharges
            : 0;
      }
      if (rawMaxCharges !== undefined) {
        snap['maxCharges'] =
          rawMaxCharges === null
            ? null
            : typeof rawMaxCharges === 'number' && Number.isFinite(rawMaxCharges)
              ? rawMaxCharges === 0
                ? 0
                : rawMaxCharges
              : null;
      }
      if (rawTriggeredCount !== undefined) {
        snap['triggeredCount'] =
          typeof rawTriggeredCount === 'number' && Number.isFinite(rawTriggeredCount)
            ? rawTriggeredCount === 0
              ? 0
              : rawTriggeredCount
            : 0;
      }
      compacted.push(markSimOwnedPlainRef(snap) as unknown as RelicInstance);
    } catch {
      canReuseArray = false;
      continue;
    }
  }
  if (canReuseArray && compacted.length === scanLen) {
    return relics;
  }
  return markSimOwnedPlainRef(compacted);
}

export function hasLivingPartyMemberSafe(party: PartyState | null | undefined): boolean {
  if (party == null || typeof party !== 'object') {
    return false;
  }
  let members: unknown;
  try {
    members = party.members;
  } catch {
    return false;
  }
  const meta = readSafeArrayMeta(members, MAX_SAFE_PARTY_SCAN);
  if (meta.kind !== 'array' || meta.scanLength <= 0) {
    return false;
  }
  const arr = members as readonly unknown[];
  for (let i = 0; i < meta.scanLength; i += 1) {
    const slot = readSafeOwnElement(arr, i);
    if (!slot.ok || !slot.present || slot.value == null || typeof slot.value !== 'object') {
      continue;
    }
    try {
      const hp = (slot.value as CreatureInstance).hp;
      if (typeof hp === 'number' && Number.isFinite(hp) && hp > 0) {
        return true;
      }
    } catch {
      continue;
    }
  }
  return false;
}

type SafeArrayMeta =
  | { readonly kind: 'non_array' }
  | { readonly kind: 'throwing' }
  | {
      readonly kind: 'array';
      readonly rawLength: number;
      readonly scanLength: number;
      readonly truncated: boolean;
    };

export function readSafeArrayMeta(value: unknown, maxScan: number): SafeArrayMeta {
  if (value == null || typeof value !== 'object') {
    return { kind: 'non_array' };
  }
  let isArr: boolean;
  try {
    isArr = Array.isArray(value);
  } catch {
    return { kind: 'throwing' };
  }
  if (!isArr) {
    return { kind: 'non_array' };
  }
  let rawLen: unknown;
  try {
    rawLen = (value as readonly unknown[]).length;
  } catch {
    return { kind: 'throwing' };
  }
  if (typeof rawLen !== 'number' || !Number.isInteger(rawLen) || rawLen < 0) {
    return { kind: 'throwing' };
  }
  const truncated = rawLen > maxScan;
  return {
    kind: 'array',
    rawLength: rawLen,
    scanLength: truncated ? maxScan : rawLen,
    truncated,
  };
}

export function readSafeOwnElement(
  arr: readonly unknown[],
  index: number,
  checkDataDesc = false,
): {
  readonly present: boolean;
  readonly ok: boolean;
  readonly isDataProp: boolean;
  readonly value: unknown;
} {
  if (checkDataDesc) {
    let desc: PropertyDescriptor | undefined;
    try {
      desc = Object.getOwnPropertyDescriptor(arr, index);
    } catch {
      return { present: false, ok: false, isDataProp: false, value: undefined };
    }
    if (desc === undefined) {
      return { present: false, ok: true, isDataProp: false, value: undefined };
    }
    if ('value' in desc && desc.enumerable === true) {
      return { present: true, ok: true, isDataProp: true, value: desc.value };
    }
    try {
      return { present: true, ok: true, isDataProp: false, value: arr[index] };
    } catch {
      return { present: true, ok: false, isDataProp: false, value: undefined };
    }
  }
  let hasOwn = false;
  try {
    hasOwn = Object.prototype.hasOwnProperty.call(arr, index);
  } catch {
    return { present: false, ok: false, isDataProp: false, value: undefined };
  }
  if (!hasOwn) {
    return { present: false, ok: true, isDataProp: false, value: undefined };
  }
  try {
    return { present: true, ok: true, isDataProp: false, value: arr[index] };
  } catch {
    return { present: true, ok: false, isDataProp: false, value: undefined };
  }
}

export interface StatusMutationResult {
  readonly updatedUnit: CreatureInstance;
  readonly addedStacks: number;
  readonly totalStacks: number;
}

export interface CorrodeTickResult {
  readonly updatedUnit: CreatureInstance;
  readonly damageTotal: number;
  readonly blockedByShield: number;
  readonly hpDamage: number;
  readonly shieldBroken: boolean;
  readonly fainted: boolean;
  readonly remainingCorrode: number;
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  const floored = Math.floor(value);
  const clamped = floored < min ? min : floored > max ? max : floored;
  return clamped === 0 ? 0 : clamped;
}

function normalizeStatusShield(value: number): number {
  return value === Number.POSITIVE_INFINITY
    ? MAX_STATUS_SHIELD
    : Number.isFinite(value) && value > 0
      ? Math.min(MAX_STATUS_SHIELD, Math.floor(value))
      : 0;
}

function maxStacksForStatus(statusId: string): number {
  if (statusId === STATUS_WEAKNESS) {
    return MAX_WEAKNESS_STACKS_LOCAL;
  }
  if (statusId === STATUS_PENDING_ECHO) {
    return MAX_PENDING_ECHO_STACKS;
  }
  return MAX_STATUS_STACKS;
}

export function getStatusStacks(unit: CreatureInstance, statusId: string): number {
  if (unit == null || typeof statusId !== 'string') {
    return 0;
  }
  if (statusId === STATUS_WEAKNESS) {
    try {
      return clampInt(unit.weakness, 0, MAX_WEAKNESS_STACKS_LOCAL);
    } catch {
      return 0;
    }
  }
  let rawStatuses: unknown;
  try {
    rawStatuses = unit.statuses;
  } catch {
    return 0;
  }
  const meta = readSafeArrayMeta(rawStatuses, MAX_SAFE_STATUSES_SCAN);
  if (meta.kind !== 'array' || meta.scanLength === 0) {
    return 0;
  }
  const arr = rawStatuses as readonly unknown[];
  const cap = maxStacksForStatus(statusId);
  let total = 0;
  for (let i = 0; i < meta.scanLength; i += 1) {
    const slot = readSafeOwnElement(arr, i);
    if (!slot.ok || !slot.present || slot.value == null || typeof slot.value !== 'object') {
      continue;
    }
    try {
      if (Array.isArray(slot.value)) {
        continue;
      }
      const st = slot.value as StatusEffectState;
      const id: unknown = st.id;
      if (typeof id === 'string' && id === statusId) {
        total = Math.min(cap, total + clampInt(st.stacks, 0, cap));
      }
    } catch {
      continue;
    }
  }
  return total;
}

export function setStatusStacks(
  unit: CreatureInstance,
  statusId: string,
  nextStacks: number,
  duration = 0,
): CreatureInstance {
  if (unit == null || typeof statusId !== 'string') {
    return unit;
  }
  const maxStacks = maxStacksForStatus(statusId);
  const clamped = clampInt(nextStacks, 0, maxStacks);
  if (statusId === STATUS_WEAKNESS) {
    try {
      return clamped === unit.weakness && !Object.is(unit.weakness, -0)
        ? unit
        : { ...unit, weakness: clamped };
    } catch {
      return unit;
    }
  }

  const safeDuration = clampInt(duration, 0, MAX_STATUS_STACKS);
  const filtered: StatusEffectState[] = [];
  let rawStatuses: unknown;
  try {
    rawStatuses = unit.statuses;
  } catch {
    rawStatuses = undefined;
  }
  const meta = readSafeArrayMeta(rawStatuses, MAX_SAFE_STATUSES_SCAN);
  if (meta.kind === 'array' && meta.scanLength > 0) {
    const arr = rawStatuses as readonly unknown[];
    for (let i = 0; i < meta.scanLength; i += 1) {
      const slot = readSafeOwnElement(arr, i);
      if (!slot.ok || !slot.present || slot.value == null || typeof slot.value !== 'object') {
        continue;
      }
      try {
        if (Array.isArray(slot.value)) {
          continue;
        }
        const st = slot.value as StatusEffectState;
        const id: unknown = st.id;
        const rawStacks: unknown = st.stacks;
        const rawDur: unknown = st.duration;
        if (
          typeof id !== 'string' ||
          id === statusId ||
          typeof rawStacks !== 'number' ||
          !Number.isFinite(rawStacks)
        ) {
          continue;
        }
        const flooredStacks = Math.floor(rawStacks);
        if (flooredStacks <= 0) {
          continue;
        }
        const safeDur =
          typeof rawDur === 'number' && Number.isFinite(rawDur) && rawDur > 0
            ? Math.min(MAX_STATUS_STACKS, Math.floor(rawDur))
            : 0;
        filtered.push(
          markSimOwnedPlainRef({
            id,
            stacks: flooredStacks,
            duration: safeDur,
          }),
        );
      } catch {
        continue;
      }
    }
  }
  if (clamped > 0) {
    filtered.push(
      markSimOwnedPlainRef({ id: statusId, stacks: clamped, duration: safeDuration }),
    );
  }
  filtered.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  try {
    return {
      ...unit,
      statuses: markSimOwnedPlainRef(filtered),
    };
  } catch {
    return unit;
  }
}

export function addStatusStacks(
  unit: CreatureInstance,
  statusId: string,
  delta: number,
  duration = 0,
): StatusMutationResult {
  if (unit == null || typeof statusId !== 'string') {
    return { updatedUnit: unit, addedStacks: 0, totalStacks: 0 };
  }
  const safeDelta = clampInt(delta, 0, maxStacksForStatus(statusId));
  const current = getStatusStacks(unit, statusId);
  if (safeDelta <= 0) {
    return { updatedUnit: unit, addedStacks: 0, totalStacks: current };
  }
  const maxStacks = maxStacksForStatus(statusId);
  const nextTotal = Math.min(maxStacks, current + safeDelta);
  const added = nextTotal - current;
  if (added <= 0) {
    return { updatedUnit: unit, addedStacks: 0, totalStacks: current };
  }
  return {
    updatedUnit: setStatusStacks(unit, statusId, nextTotal, duration),
    addedStacks: added,
    totalStacks: nextTotal,
  };
}

/**
 * Effective turn-order speed after `seal` slow:
 * `seal >= 3` reduces SPD by `min(4, seal - 2)`, floored at `1`.
 */
export function effectiveUnitSpd(unit: CreatureInstance): number {
  if (unit == null || typeof unit !== 'object') {
    return 1;
  }
  let rawSpd: number;
  try {
    rawSpd = unit.spd;
  } catch {
    return 1;
  }
  const baseSpd = clampInt(rawSpd, 1, 1000000);
  const sealStacks = getStatusStacks(unit, STATUS_SEAL);
  const slow = sealStacks >= SEAL_SLOW_THRESHOLD ? Math.min(MAX_SEAL_SLOW, sealStacks - 2) : 0;
  return Math.max(1, baseSpd - slow);
}

/**
 * Pure-integer `corrode` end-of-turn DoT:
 * - Enemy: `stacks * 3`
 * - Player: exact integer mirror of `Math.max(1, Math.round(stacks * 3 * 0.75))`
 *   === `Math.max(1, Math.floor((stacks * 9 + 2) / 4))`
 */
export function computeCorrodeDot(corrodeStacks: number, side: 'player' | 'enemy'): number {
  const stacks = clampInt(corrodeStacks, 0, MAX_STATUS_STACKS);
  if (stacks <= 0) {
    return 0;
  }
  if (side === 'player') {
    return Math.max(1, Math.floor((stacks * 9 + 2) / 4));
  }
  return stacks * 3;
}

/**
 * Pure-integer mirror of `Math.max(1, Math.round((totalDealt * echoRatio) / targetDivisor))`:
 * `echoRatioBp` is in basis points (`4500` = `0.45`).
 */
export function computePendingEchoGain(
  totalDealt: number,
  echoRatioBp: number,
  targetCount: number,
): number {
  const safeDealt = clampInt(totalDealt, 0, MAX_PENDING_ECHO_STACKS);
  const safeRatioBp = clampInt(echoRatioBp, 0, 100000);
  if (safeDealt <= 0 || safeRatioBp <= 0) {
    return 0;
  }
  const divisor = clampInt(targetCount, 1, 100);
  const denom = BP_UNIT * divisor;
  return Math.max(1, Math.floor((safeDealt * safeRatioBp + Math.floor(denom / 2)) / denom));
}

/**
 * Applies `corrode` end-of-turn DoT (shield first, then HP) and decrements `corrode` by 1.
 */
export function applyCorrodeEndOfTurn(
  unit: CreatureInstance,
  side: 'player' | 'enemy',
): CorrodeTickResult {
  if (unit == null) {
    return {
      updatedUnit: unit,
      damageTotal: 0,
      blockedByShield: 0,
      hpDamage: 0,
      shieldBroken: false,
      fainted: false,
      remainingCorrode: 0,
    };
  }
  let rawStatuses: unknown;
  try {
    rawStatuses = unit.statuses;
  } catch {
    rawStatuses = undefined;
  }
  const meta = readSafeArrayMeta(rawStatuses, MAX_SAFE_STATUSES_SCAN);
  const corrodeCap = maxStacksForStatus(STATUS_CORRODE);
  let stacks = 0;
  let otherStatuses: StatusEffectState[] | null = null;
  if (meta.kind === 'array' && meta.scanLength > 0) {
    const arr = rawStatuses as readonly unknown[];
    for (let i = 0; i < meta.scanLength; i += 1) {
      const slot = readSafeOwnElement(arr, i);
      if (!slot.ok || !slot.present || slot.value == null || typeof slot.value !== 'object') {
        continue;
      }
      try {
        if (Array.isArray(slot.value)) {
          continue;
        }
        const st = slot.value as StatusEffectState;
        const id: unknown = st.id;
        const rawStacks: unknown = st.stacks;
        const rawDur: unknown = st.duration;
        if (typeof id !== 'string') {
          continue;
        }
        if (id === STATUS_CORRODE) {
          stacks = Math.min(corrodeCap, stacks + clampInt(rawStacks as number, 0, corrodeCap));
          continue;
        }
        if (typeof rawStacks !== 'number' || !Number.isFinite(rawStacks)) {
          continue;
        }
        const flooredStacks = Math.floor(rawStacks);
        if (flooredStacks <= 0) {
          continue;
        }
        const safeDur =
          typeof rawDur === 'number' && Number.isFinite(rawDur) && rawDur > 0
            ? Math.min(MAX_STATUS_STACKS, Math.floor(rawDur))
            : 0;
        if (otherStatuses === null) {
          otherStatuses = [];
        }
        otherStatuses.push(
          markSimOwnedPlainRef({
            id,
            stacks: flooredStacks,
            duration: safeDur,
          }),
        );
      } catch {
        continue;
      }
    }
  }
  let rawHp: unknown;
  let rawShield: unknown;
  try {
    rawHp = unit.hp;
    rawShield = unit.shield;
  } catch {
    return {
      updatedUnit: unit,
      damageTotal: 0,
      blockedByShield: 0,
      hpDamage: 0,
      shieldBroken: false,
      fainted: false,
      remainingCorrode: stacks,
    };
  }
  const hasPositiveFiniteHp = typeof rawHp === 'number' && Number.isFinite(rawHp) && rawHp > 0;
  const safeHp = hasPositiveFiniteHp ? Math.floor(rawHp as number) : 0;
  if (safeHp <= 0 || stacks <= 0) {
    let nextUnit = unit;
    const needsHpNormalize =
      typeof rawHp !== 'number' ||
      !Number.isInteger(rawHp) ||
      rawHp < 0 ||
      Object.is(rawHp, -0);
    if (needsHpNormalize) {
      try {
        nextUnit = { ...unit, hp: safeHp === 0 ? 0 : safeHp };
      } catch {
        nextUnit = unit;
      }
    }
    return {
      updatedUnit: nextUnit,
      damageTotal: 0,
      blockedByShield: 0,
      hpDamage: 0,
      shieldBroken: false,
      fainted: false,
      remainingCorrode: stacks,
    };
  }
  const dot = computeCorrodeDot(stacks, side);
  const safeShield = normalizeStatusShield(typeof rawShield === 'number' ? rawShield : 0);
  const blockedByShield = Math.min(safeShield, dot);
  const nextShield = safeShield - blockedByShield;
  const hpDamage = Math.min(safeHp, dot - blockedByShield);
  const nextHp = safeHp - hpDamage;
  const shieldBroken = safeShield > 0 && nextShield === 0;
  const fainted = safeHp > 0 && nextHp === 0;
  const remainingCorrode = Math.max(0, stacks - 1);

  const nextStatuses: StatusEffectState[] = otherStatuses ?? [];
  if (remainingCorrode > 0) {
    nextStatuses.push(
      markSimOwnedPlainRef({ id: STATUS_CORRODE, stacks: remainingCorrode, duration: 0 }),
    );
  }
  nextStatuses.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  let updatedUnit: CreatureInstance;
  try {
    updatedUnit = {
      ...unit,
      shield: nextShield === 0 ? 0 : nextShield,
      hp: nextHp === 0 ? 0 : nextHp,
      statuses: markSimOwnedPlainRef(nextStatuses),
    };
  } catch {
    return {
      updatedUnit: unit,
      damageTotal: 0,
      blockedByShield: 0,
      hpDamage: 0,
      shieldBroken: false,
      fainted: false,
      remainingCorrode: stacks,
    };
  }

  return {
    updatedUnit,
    damageTotal: dot,
    blockedByShield,
    hpDamage,
    shieldBroken,
    fainted,
    remainingCorrode,
  };
}

/**
 * Decays transient end-of-turn debuffs (`vulnerable` and `charge_lock`) by 1 stack.
 */
export function decayTransientStatuses(unit: CreatureInstance): CreatureInstance {
  if (unit == null || typeof unit !== 'object') return unit;
  let next = unit;
  try {
    const hp = unit.hp;
    if (typeof hp !== 'number' || !Number.isFinite(hp) || hp <= 0) return unit;
    const meta = readSafeArrayMeta(unit.statuses, MAX_SAFE_STATUSES_SCAN);
    if (meta.kind !== 'array' || meta.scanLength === 0) return unit;
    const vuln = getStatusStacks(next, STATUS_VULNERABLE);
    if (vuln > 0) next = setStatusStacks(next, STATUS_VULNERABLE, vuln - 1);
    const lock = getStatusStacks(next, STATUS_CHARGE_LOCK);
    if (lock > 0) next = setStatusStacks(next, STATUS_CHARGE_LOCK, lock - 1);
  } catch {
    return next;
  }
  return next;
}

/**
 * Clears all transient in-battle statuses (including `weakness`) and shields when returning to exploration.
 */
export function clearBattleStatuses(unit: CreatureInstance): CreatureInstance {
  if (unit == null || typeof unit !== 'object') {
    return unit;
  }
  try {
    if (
      Array.isArray(unit.statuses) &&
      unit.statuses.length === 0 &&
      unit.weakness === 0 &&
      !Object.is(unit.weakness, -0) &&
      unit.shield === 0 &&
      !Object.is(unit.shield, -0)
    ) {
      return unit;
    }
    return { ...unit, statuses: [], weakness: 0, shield: 0 };
  } catch {
    let keys: string[];
    try { keys = Object.keys(unit as unknown as object); } catch { return null as unknown as CreatureInstance; }
    const copy: Record<string, unknown> = { statuses: [], weakness: 0, shield: 0 };
    const rec = unit as unknown as Record<string, unknown>;
    const cap = keys.length > 64 ? 64 : keys.length;
    for (let i = 0; i < cap; i += 1) {
      const k = keys[i]!;
      if (k !== 'statuses' && k !== 'weakness' && k !== 'shield' && !isUnsafePlainKey(k)) {
        try { copy[k] = rec[k]; } catch { /* skip throwing prop */ }
      }
    }
    return copy as unknown as CreatureInstance;
  }
}

function snapshotValidStringArray(
  value: unknown,
  maxScan: number,
  materializeUntrusted = false,
): {
  readonly valid: boolean;
  readonly reusable: boolean;
  readonly snapshot: readonly string[];
} {
  const meta = readSafeArrayMeta(value, maxScan);
  if (meta.kind !== 'array') {
    return { valid: false, reusable: false, snapshot: markSimOwnedPlainRef([]) };
  }
  const arr = value as readonly unknown[];
  const shellIntact =
    !meta.truncated && (!materializeUntrusted || isIntactSimOwnedArrayShell(arr, meta.scanLength));
  const checkDesc = materializeUntrusted && shellIntact;
  const out: string[] = [];
  let allClean = !meta.truncated;
  let allData = shellIntact;
  for (let i = 0; i < meta.scanLength; i += 1) {
    const slot = readSafeOwnElement(arr, i, checkDesc);
    if (!slot.ok || !slot.present || typeof slot.value !== 'string') {
      allClean = false;
      allData = false;
      continue;
    }
    if (checkDesc && !slot.isDataProp) {
      allData = false;
    }
    out.push(slot.value);
  }
  const reusable = allClean && allData && out.length === meta.scanLength;
  return {
    valid: allClean,
    reusable,
    snapshot: reusable ? (arr as readonly string[]) : markSimOwnedPlainRef(out),
  };
}

function snapshotValidStatusesArray(
  value: unknown,
  maxScan: number,
  materializeUntrusted = false,
): {
  readonly valid: boolean;
  readonly reusable: boolean;
  readonly snapshot: readonly StatusEffectState[];
} {
  const meta = readSafeArrayMeta(value, maxScan);
  if (meta.kind !== 'array') {
    return { valid: false, reusable: false, snapshot: markSimOwnedPlainRef([]) };
  }
  const arr = value as readonly unknown[];
  const shellIntact =
    !meta.truncated && (!materializeUntrusted || isIntactSimOwnedArrayShell(arr, meta.scanLength));
  const checkDesc = materializeUntrusted && shellIntact;
  const out: StatusEffectState[] = [];
  let allClean = !meta.truncated;
  let allReusable = shellIntact;
  for (let i = 0; i < meta.scanLength; i += 1) {
    const slot = readSafeOwnElement(arr, i, checkDesc);
    if (!slot.ok || !slot.present || slot.value == null || typeof slot.value !== 'object') {
      allClean = false;
      allReusable = false;
      continue;
    }
    if (checkDesc && !slot.isDataProp) {
      allReusable = false;
    }
    try {
      if (Array.isArray(slot.value)) {
        allClean = false;
        allReusable = false;
        continue;
      }
      const stShellIntact =
        !materializeUntrusted ||
        isIntactSimOwnedPlainObjectShell(slot.value, STATUS_EFFECT_KEYS);
      const st = slot.value as StatusEffectState;
      const id = st.id;
      const stacks = st.stacks;
      const duration = st.duration;
      if (
        typeof id !== 'string' ||
        typeof stacks !== 'number' ||
        !Number.isFinite(stacks) ||
        typeof duration !== 'number' ||
        !Number.isFinite(duration)
      ) {
        allClean = false;
        allReusable = false;
        continue;
      }
      const stacksIsInt = Number.isInteger(stacks) && !Object.is(stacks, -0);
      const durationIsInt = Number.isInteger(duration) && !Object.is(duration, -0);
      if (!stacksIsInt || !durationIsInt) {
        allClean = false;
      }
      const itemReusable = stShellIntact && stacksIsInt && durationIsInt;
      if (itemReusable) {
        out.push(st);
      } else {
        allReusable = false;
        const flooredStacks = Math.floor(stacks);
        const flooredDuration = Math.floor(duration);
        out.push(
          markSimOwnedPlainRef({
            id,
            stacks: flooredStacks === 0 ? 0 : flooredStacks,
            duration: flooredDuration === 0 ? 0 : flooredDuration,
          }),
        );
      }
    } catch {
      allClean = false;
      allReusable = false;
      continue;
    }
  }
  const reusable = allClean && allReusable && out.length === meta.scanLength;
  return {
    valid: allClean,
    reusable,
    snapshot: reusable ? (arr as readonly StatusEffectState[]) : markSimOwnedPlainRef(out),
  };
}

function snapshotOrInspectCreature(
  raw: unknown,
  materializeUntrusted: boolean,
): {
  readonly wasClean: boolean;
  readonly reusable: boolean;
  readonly creature: CreatureInstance;
} | null {
  if (raw == null || typeof raw !== 'object') {
    return null;
  }
  try {
    if (Array.isArray(raw)) {
      return null;
    }
    const shellIntact =
      !materializeUntrusted ||
      isIntactSimOwnedPlainObjectShell(raw, CREATURE_INSTANCE_KEYS);
    const m = raw as CreatureInstance;
    const rawUid: unknown = m.uid;
    const rawSpeciesId: unknown = m.speciesId;
    const rawElement: unknown = m.element;
    const rawClan: unknown = m.clan;
    const rawRow: unknown = m.row;
    const rawLevel: unknown = m.level;
    const rawHp: unknown = m.hp;
    const rawMaxHp: unknown = m.maxHp;
    const rawShield: unknown = m.shield;
    const rawAtk: unknown = m.atk;
    const rawDef: unknown = m.def;
    const rawSpd: unknown = m.spd;
    const rawCharge: unknown = m.charge;
    const rawMaxCharge: unknown = m.maxCharge;
    const rawWeakness: unknown = m.weakness;
    const rawHostility: unknown = m.hostility;
    const rawPowerScaleBp: unknown = m.powerScaleBp;
    const rawSkillIds: unknown = m.skillIds;
    const rawStatuses: unknown = m.statuses;
    const rawAffixes: unknown = m.affixes;

    const skillIdsSnap = snapshotValidStringArray(
      rawSkillIds,
      MAX_SAFE_STATUSES_SCAN,
      materializeUntrusted,
    );
    const statusesSnap = snapshotValidStatusesArray(
      rawStatuses,
      MAX_SAFE_STATUSES_SCAN,
      materializeUntrusted,
    );
    const affixesSnap = snapshotValidStringArray(
      rawAffixes,
      MAX_SAFE_STATUSES_SCAN,
      materializeUntrusted,
    );

    const isClean =
      typeof rawLevel === 'number' &&
      Number.isInteger(rawLevel) &&
      !Object.is(rawLevel, -0) &&
      typeof rawHp === 'number' &&
      Number.isInteger(rawHp) &&
      !Object.is(rawHp, -0) &&
      typeof rawMaxHp === 'number' &&
      Number.isInteger(rawMaxHp) &&
      rawMaxHp > 0 &&
      typeof rawAtk === 'number' &&
      Number.isInteger(rawAtk) &&
      !Object.is(rawAtk, -0) &&
      typeof rawDef === 'number' &&
      Number.isInteger(rawDef) &&
      !Object.is(rawDef, -0) &&
      typeof rawSpd === 'number' &&
      Number.isInteger(rawSpd) &&
      !Object.is(rawSpd, -0) &&
      typeof rawShield === 'number' &&
      Number.isInteger(rawShield) &&
      rawShield >= 0 &&
      rawShield <= MAX_STATUS_SHIELD &&
      !Object.is(rawShield, -0) &&
      typeof rawCharge === 'number' &&
      Number.isInteger(rawCharge) &&
      !Object.is(rawCharge, -0) &&
      typeof rawMaxCharge === 'number' &&
      Number.isInteger(rawMaxCharge) &&
      rawMaxCharge > 0 &&
      typeof rawWeakness === 'number' &&
      Number.isInteger(rawWeakness) &&
      !Object.is(rawWeakness, -0) &&
      typeof rawHostility === 'number' &&
      Number.isInteger(rawHostility) &&
      !Object.is(rawHostility, -0) &&
      (rawPowerScaleBp === undefined ||
        (typeof rawPowerScaleBp === 'number' &&
          Number.isInteger(rawPowerScaleBp) &&
          !Object.is(rawPowerScaleBp, -0))) &&
      skillIdsSnap.valid &&
      statusesSnap.valid &&
      affixesSnap.valid;

    const canReuse =
      isClean &&
      shellIntact &&
      (!materializeUntrusted ||
        (typeof rawUid === 'string' &&
          typeof rawSpeciesId === 'string' &&
          (rawElement === undefined || typeof rawElement === 'string') &&
          (rawClan === undefined || typeof rawClan === 'string') &&
          (rawRow === undefined || typeof rawRow === 'string') &&
          skillIdsSnap.reusable &&
          statusesSnap.reusable &&
          affixesSnap.reusable));

    if (canReuse) {
      return { wasClean: true, reusable: true, creature: m };
    }

    const safeMaxHp =
      typeof rawMaxHp === 'number' && Number.isFinite(rawMaxHp) && rawMaxHp > 0
        ? Math.max(1, Math.floor(rawMaxHp))
        : 1;
    const safeHp = isClean
      ? (rawHp as number)
      : typeof rawHp === 'number' && Number.isFinite(rawHp)
        ? Math.min(safeMaxHp, Math.max(0, Math.floor(rawHp)))
        : 0;
    const safeMaxCharge =
      typeof rawMaxCharge === 'number' && Number.isFinite(rawMaxCharge) && rawMaxCharge > 0
        ? Math.max(1, Math.floor(rawMaxCharge))
        : 3;
    const safeCharge = isClean
      ? (rawCharge as number)
      : Math.min(
          safeMaxCharge,
          Math.max(
            0,
            typeof rawCharge === 'number' && Number.isFinite(rawCharge) ? Math.floor(rawCharge) : 0,
          ),
        );
    const safeShield = isClean ? (rawShield as number) : normalizeStatusShield(rawShield as number);
    const safeWeakness = isClean
      ? (rawWeakness as number)
      : Math.min(
          MAX_WEAKNESS_STACKS_LOCAL,
          Math.max(
            0,
            typeof rawWeakness === 'number' && Number.isFinite(rawWeakness)
              ? Math.floor(rawWeakness)
              : 0,
          ),
        );
    const safeHostility = isClean
      ? (rawHostility as number)
      : typeof rawHostility === 'number' && Number.isFinite(rawHostility) && rawHostility > 0
        ? Math.floor(rawHostility)
        : 0;
    const safeLevel = isClean
      ? (rawLevel as number)
      : typeof rawLevel === 'number' && Number.isFinite(rawLevel) && rawLevel > 0
        ? Math.max(1, Math.floor(rawLevel))
        : 1;
    const safeAtk =
      typeof rawAtk === 'number' && Number.isFinite(rawAtk) ? Math.floor(rawAtk) : 1;
    const safeDef =
      typeof rawDef === 'number' && Number.isFinite(rawDef) ? Math.floor(rawDef) : 0;
    const safeSpd =
      typeof rawSpd === 'number' && Number.isFinite(rawSpd) ? Math.floor(rawSpd) : 1;
    const hasPowerScaleBp = rawPowerScaleBp !== undefined;
    const flooredPowerScaleBp =
      typeof rawPowerScaleBp === 'number' && Number.isFinite(rawPowerScaleBp)
        ? Math.floor(rawPowerScaleBp)
        : BP_UNIT;
    const safePowerScaleBp = flooredPowerScaleBp === 0 ? 0 : flooredPowerScaleBp;

    const materialized: Record<string, unknown> = {
      uid: typeof rawUid === 'string' ? rawUid : '',
      speciesId: typeof rawSpeciesId === 'string' ? rawSpeciesId : '',
      ...(typeof rawElement === 'string' ? { element: rawElement } : {}),
      ...(typeof rawClan === 'string' ? { clan: rawClan } : {}),
      ...(typeof rawRow === 'string' ? { row: rawRow } : {}),
      level: safeLevel === 0 ? 0 : safeLevel,
      hp: safeHp === 0 ? 0 : safeHp,
      maxHp: safeMaxHp,
      atk: safeAtk === 0 ? 0 : safeAtk,
      def: safeDef === 0 ? 0 : safeDef,
      spd: safeSpd === 0 ? 0 : safeSpd,
      shield: safeShield === 0 ? 0 : safeShield,
      charge: safeCharge === 0 ? 0 : safeCharge,
      maxCharge: safeMaxCharge,
      weakness: safeWeakness === 0 ? 0 : safeWeakness,
      hostility: safeHostility === 0 ? 0 : safeHostility,
      skillIds: skillIdsSnap.snapshot,
      statuses: statusesSnap.snapshot,
      affixes: affixesSnap.snapshot,
      ...(hasPowerScaleBp ? { powerScaleBp: safePowerScaleBp } : {}),
    };
    markSimOwnedPlainRef(materialized);
    return {
      wasClean: isClean,
      reusable: false,
      creature: materialized as unknown as CreatureInstance,
    };
  } catch {
    return null;
  }
}

function isWellFormedCreature(
  m: CreatureInstance | null | undefined,
): boolean {
  const snap = snapshotOrInspectCreature(m, false);
  return snap !== null && snap.wasClean;
}

function hasMalformedCreatureArrayWithMeta(
  members: readonly CreatureInstance[],
  meta: Extract<SafeArrayMeta, { readonly kind: 'array' }>,
): boolean {
  if (meta.truncated) {
    return true;
  }
  for (let i = 0; i < meta.scanLength; i += 1) {
    const slot = readSafeOwnElement(members, i);
    if (!slot.ok || !slot.present) {
      return true;
    }
    if (!isWellFormedCreature(slot.value as CreatureInstance | null | undefined)) {
      return true;
    }
  }
  return false;
}

function hasMalformedNonNullCreatureWithMeta(
  members: readonly CreatureInstance[],
  meta: Extract<SafeArrayMeta, { readonly kind: 'array' }>,
): boolean {
  if (meta.truncated) {
    return true;
  }
  for (let i = 0; i < meta.scanLength; i += 1) {
    const slot = readSafeOwnElement(members, i);
    if (!slot.ok) {
      return true;
    }
    if (!slot.present) {
      continue;
    }
    const m = slot.value as CreatureInstance | null | undefined;
    if (m != null && !isWellFormedCreature(m)) {
      return true;
    }
  }
  return false;
}

/**
 * Zero-allocation fast-path predicate detecting sparse/null entries, oversized arrays,
 * revoked/throwing proxies, or non-finite stats in a party or enemy creature array.
 */
export function hasMalformedPartyMember(
  members: readonly CreatureInstance[] | null | undefined,
): boolean {
  const meta = readSafeArrayMeta(members, MAX_SAFE_PARTY_SCAN);
  if (meta.kind !== 'array') {
    return true;
  }
  return hasMalformedCreatureArrayWithMeta(members!, meta);
}

/**
 * Zero-allocation fast-path predicate detecting any non-null creature entry
 * with non-finite stats or malformed array fields (while tolerating sparse null slots
 * within the bounded scan cap).
 */
export function hasMalformedNonNullCreature(
  members: readonly CreatureInstance[] | null | undefined,
): boolean {
  const meta = readSafeArrayMeta(members, MAX_SAFE_PARTY_SCAN);
  if (meta.kind === 'non_array') {
    return false;
  }
  if (meta.kind === 'throwing') {
    return true;
  }
  return hasMalformedNonNullCreatureWithMeta(members!, meta);
}

/**
 * Repairs non-finite stats on non-null creature entries in a single pass without compacting
 * or shifting sparse null slots within the bounded scan cap, with a zero-allocation fast path
 * when all entries are well-formed.
 */
export function sanitizeNonNullCreaturesInPlace(
  members: readonly CreatureInstance[],
  materializeUntrusted = false,
  dropCorrupted = false,
  activeTracker?: { index: number; droppedCount: number },
): readonly CreatureInstance[] {
  const meta = readSafeArrayMeta(members, MAX_SAFE_PARTY_SCAN);
  if (meta.kind !== 'array') {
    if (activeTracker !== undefined) {
      activeTracker.index = 0;
      activeTracker.droppedCount = 1;
    }
    return meta.kind === 'throwing' || materializeUntrusted ? markSimOwnedPlainRef([]) : members;
  }
  const arrayShellIntact =
    !meta.truncated &&
    (!materializeUntrusted || isIntactSimOwnedArrayShell(members, meta.scanLength));
  const checkDesc = materializeUntrusted && arrayShellIntact;
  const origActive = activeTracker !== undefined ? activeTracker.index : -1;
  let droppedCount = 0;
  let droppedBefore = 0;
  let activeDropped = false;
  const out: CreatureInstance[] = [];
  let needsRebuild = meta.truncated || !arrayShellIntact;
  for (let i = 0; i < meta.scanLength; i += 1) {
    const slot = readSafeOwnElement(members, i, checkDesc);
    let snap: { readonly creature: CreatureInstance; readonly wasClean: boolean; readonly reusable: boolean } | null = null;
    if (slot.ok) {
      if (!slot.present) {
        if (materializeUntrusted) needsRebuild = true;
        out.push(undefined as unknown as CreatureInstance);
        continue;
      }
      if (checkDesc && !slot.isDataProp) needsRebuild = true;
      const m = slot.value;
      if (m == null) {
        if (materializeUntrusted) needsRebuild = true;
        out.push(m as unknown as CreatureInstance);
        continue;
      }
      snap = snapshotOrInspectCreature(m, materializeUntrusted);
    }
    if (snap === null) {
      needsRebuild = true;
      if (dropCorrupted) {
        droppedCount += 1;
        if (i < origActive) droppedBefore += 1;
        else if (i === origActive) activeDropped = true;
      } else {
        out.push(null as unknown as CreatureInstance);
      }
      continue;
    }
    if (!snap.wasClean || !snap.reusable) needsRebuild = true;
    out.push(snap.creature);
  }
  if (activeTracker !== undefined) {
    activeTracker.droppedCount = droppedCount;
    if (out.length === 0) {
      activeTracker.index = 0;
    } else if (droppedCount > 0) {
      const shifted = activeDropped ? 0 : origActive - droppedBefore;
      activeTracker.index =
        Number.isInteger(shifted) && shifted >= 0 && shifted < out.length ? shifted : 0;
    }
  }
  if (!needsRebuild) {
    return members;
  }
  return markSimOwnedPlainRef(out);
}

/**
 * Compacts sparse/null-containing party arrays in a single bounded pass and repairs non-array
 * creature lists or non-finite numeric stats without allocating or altering indices when the
 * party is already well-formed.
 */
export function compactSparseParty(
  members: readonly CreatureInstance[],
  activeIndex: number,
  targetIndex?: number,
  materializeUntrusted = false,
): {
  readonly members: readonly CreatureInstance[];
  readonly activeIndex: number;
  readonly targetIndex: number;
} {
  const meta = readSafeArrayMeta(members, MAX_SAFE_PARTY_SCAN);
  if (meta.kind !== 'array') {
    return {
      members: markSimOwnedPlainRef([]),
      activeIndex: 0,
      targetIndex: -1,
    };
  }
  const arrayShellIntact =
    !meta.truncated &&
    (!materializeUntrusted || isIntactSimOwnedArrayShell(members, meta.scanLength));
  const checkDesc = materializeUntrusted && arrayShellIntact;
  const compacted: CreatureInstance[] = [];
  let needsRebuild = meta.truncated || !arrayShellIntact;
  let nextActive = -1;
  let nextTarget = -1;
  for (let i = 0; i < meta.scanLength; i += 1) {
    const slot = readSafeOwnElement(members, i, checkDesc);
    if (!slot.ok || !slot.present || slot.value == null) {
      needsRebuild = true;
      continue;
    }
    if (checkDesc && !slot.isDataProp) {
      needsRebuild = true;
    }
    const snap = snapshotOrInspectCreature(slot.value, materializeUntrusted);
    if (snap === null) {
      needsRebuild = true;
      continue;
    }
    if (!snap.wasClean || !snap.reusable) {
      needsRebuild = true;
    }
    if (i === activeIndex) {
      nextActive = compacted.length;
    }
    if (targetIndex !== undefined && i === targetIndex) {
      nextTarget = compacted.length;
    }
    compacted.push(snap.creature);
  }
  if (!needsRebuild) {
    return {
      members,
      activeIndex,
      targetIndex: targetIndex ?? -1,
    };
  }
  if (nextActive === -1 && compacted.length > 0) {
    const firstLiving = compacted.findIndex((m) => Number.isFinite(m.hp) && m.hp > 0);
    nextActive = firstLiving >= 0 ? firstLiving : 0;
  }
  return {
    members: markSimOwnedPlainRef(compacted),
    activeIndex: nextActive >= 0 ? nextActive : 0,
    targetIndex: nextTarget,
  };
}

function compactSparseEnemiesInternal(
  enemies: readonly CreatureInstance[],
  requestedTargetIndex?: number,
  materializeUntrusted = false,
): {
  readonly enemies: readonly CreatureInstance[];
  readonly targetIndex: number;
  readonly rawEnemiesLength: number;
  readonly enemiesChanged: boolean;
  readonly enemiesHadMalformed: boolean;
} {
  const meta = readSafeArrayMeta(enemies, MAX_SAFE_ENEMIES_SCAN);
  if (meta.kind !== 'array') {
    return {
      enemies: markSimOwnedPlainRef([]),
      targetIndex: -1,
      rawEnemiesLength: 0,
      enemiesChanged: true,
      enemiesHadMalformed: true,
    };
  }
  const arrayShellIntact =
    !meta.truncated &&
    (!materializeUntrusted || isIntactSimOwnedArrayShell(enemies, meta.scanLength));
  const checkDesc = materializeUntrusted && arrayShellIntact;
  const compacted: CreatureInstance[] = [];
  let hadMalformed = meta.truncated;
  let needsRebuild = meta.truncated || !arrayShellIntact;
  let nextTarget = -1;
  for (let i = 0; i < meta.scanLength; i += 1) {
    const slot = readSafeOwnElement(enemies, i, checkDesc);
    if (!slot.ok || !slot.present || slot.value == null) {
      hadMalformed = true;
      needsRebuild = true;
      continue;
    }
    if (checkDesc && !slot.isDataProp) {
      needsRebuild = true;
    }
    const snap = snapshotOrInspectCreature(slot.value, materializeUntrusted);
    if (snap === null) {
      hadMalformed = true;
      needsRebuild = true;
      continue;
    }
    if (!snap.wasClean) {
      hadMalformed = true;
      needsRebuild = true;
    } else if (!snap.reusable) {
      needsRebuild = true;
    }
    if (requestedTargetIndex !== undefined && i === requestedTargetIndex) {
      nextTarget = compacted.length;
    }
    compacted.push(snap.creature);
  }
  if (!needsRebuild) {
    return {
      enemies,
      targetIndex: requestedTargetIndex ?? -1,
      rawEnemiesLength: meta.scanLength,
      enemiesChanged: false,
      enemiesHadMalformed: false,
    };
  }
  return {
    enemies: markSimOwnedPlainRef(compacted),
    targetIndex: nextTarget,
    rawEnemiesLength: meta.scanLength,
    enemiesChanged: true,
    enemiesHadMalformed: hadMalformed,
  };
}

/**
 * Compacts sparse/null-containing battle enemy arrays in a single bounded pass and repairs
 * non-finite numeric stats with a zero-allocation fast path when enemies are already well-formed,
 * remapping an optional requested enemy target index to its compacted slot.
 */
export function compactSparseEnemies(
  enemies: readonly CreatureInstance[],
  requestedTargetIndex?: number,
  materializeUntrusted = false,
): {
  readonly enemies: readonly CreatureInstance[];
  readonly targetIndex: number;
} {
  const res = compactSparseEnemiesInternal(enemies, requestedTargetIndex, materializeUntrusted);
  return {
    enemies: res.enemies,
    targetIndex: res.targetIndex,
  };
}

/**
 * Single-pass bounded sanitizer for battle.enemies and aligned battle.enemyIntents.
 * Always inspects battle.enemyIntents (even when battle.enemies is valid) so oversized,
 * malformed, or revoked enemyIntents arrays never leak into battle state.
 */
export function sanitizeBattleEnemiesState(
  state: RunState,
  requestedTargetIndex?: number,
  materializeUntrusted = false,
): {
  readonly state: RunState;
  readonly battle: BattleState;
  readonly targetIndex: number;
  readonly rawEnemiesLength: number;
} {
  const battle = state.battle!;
  let rawEnemies: unknown;
  let enemiesReadFailed = false;
  try {
    rawEnemies = battle.enemies;
  } catch {
    rawEnemies = undefined;
    enemiesReadFailed = true;
  }
  const compacted = enemiesReadFailed
    ? {
        enemies: [] as readonly CreatureInstance[],
        targetIndex: -1,
        rawEnemiesLength: 0,
        enemiesChanged: true,
        enemiesHadMalformed: true,
      }
    : compactSparseEnemiesInternal(
        rawEnemies as readonly CreatureInstance[],
        requestedTargetIndex,
        materializeUntrusted,
      );
  const enemiesChanged = compacted.enemiesChanged;
  const enemiesHadMalformed = compacted.enemiesHadMalformed;

  let rawIntents: unknown;
  let intentsReadFailed = false;
  try {
    rawIntents = battle.enemyIntents;
  } catch {
    rawIntents = undefined;
    intentsReadFailed = true;
  }

  let intentsChanged = false;
  let alignedIntents: readonly EnemyIntent[] = [];
  const intentsMeta = intentsReadFailed
    ? ({ kind: 'throwing' } as const)
    : readSafeArrayMeta(rawIntents, MAX_SAFE_ENEMIES_SCAN);
  if (intentsMeta.kind !== 'array') {
    intentsChanged = true;
    alignedIntents = markSimOwnedPlainRef([]);
  } else {
    const livingUids = new Set<string>();
    for (let i = 0; i < compacted.enemies.length; i += 1) {
      const enemy = compacted.enemies[i];
      if (enemy != null && Number.isFinite(enemy.hp) && enemy.hp > 0) {
        livingUids.add(enemy.uid);
      }
    }
    const intentsArr = rawIntents as readonly unknown[];
    const intentsShellIntact =
      !intentsMeta.truncated &&
      (!materializeUntrusted || isIntactSimOwnedArrayShell(intentsArr, intentsMeta.scanLength));
    const checkIntentDesc = materializeUntrusted && intentsShellIntact;
    const rebuilt: EnemyIntent[] = [];
    let needsIntentRebuild = enemiesHadMalformed || intentsMeta.truncated || !intentsShellIntact;
    for (let i = 0; i < intentsMeta.scanLength; i += 1) {
      const slot = readSafeOwnElement(intentsArr, i, checkIntentDesc);
      if (!slot.ok || !slot.present || slot.value == null || typeof slot.value !== 'object') {
        needsIntentRebuild = true;
        continue;
      }
      if (checkIntentDesc && !slot.isDataProp) {
        needsIntentRebuild = true;
      }
      try {
        if (Array.isArray(slot.value)) {
          needsIntentRebuild = true;
          continue;
        }
        const intentShellIntact =
          !materializeUntrusted ||
          isIntactSimOwnedPlainObjectShell(slot.value, ENEMY_INTENT_KEYS);
        const intent = slot.value as EnemyIntent;
        const actorUid: unknown = intent.actorUid;
        const skillId: unknown = intent.skillId;
        const targetSide: unknown = intent.targetSide;
        const targetRow: unknown = intent.targetRow;
        const estimatedDamage: unknown = intent.estimatedDamage;
        if (
          typeof actorUid !== 'string' ||
          typeof skillId !== 'string' ||
          (targetSide !== 'player' && targetSide !== 'enemy') ||
          (targetRow !== 'front' && targetRow !== 'back' && targetRow !== 'all') ||
          typeof estimatedDamage !== 'number' ||
          !Number.isFinite(estimatedDamage)
        ) {
          needsIntentRebuild = true;
          continue;
        }
        if (enemiesHadMalformed && !livingUids.has(actorUid)) {
          needsIntentRebuild = true;
          continue;
        }
        if (intentShellIntact && !Object.is(estimatedDamage, -0)) {
          rebuilt.push(intent);
        } else {
          needsIntentRebuild = true;
          rebuilt.push(
            markSimOwnedPlainRef({
              actorUid,
              skillId,
              targetSide,
              targetRow,
              estimatedDamage: estimatedDamage === 0 ? 0 : estimatedDamage,
            }),
          );
        }
      } catch {
        needsIntentRebuild = true;
        continue;
      }
    }
    if (!needsIntentRebuild) {
      alignedIntents = rawIntents as readonly EnemyIntent[];
    } else {
      intentsChanged = true;
      alignedIntents = markSimOwnedPlainRef(rebuilt);
    }
  }

  if (!enemiesChanged && !intentsChanged) {
    return {
      state,
      battle,
      targetIndex: compacted.targetIndex,
      rawEnemiesLength: compacted.rawEnemiesLength,
    };
  }
  const nextBattle = clonePlainObjectWithOverrides(battle, {
    enemies: compacted.enemies,
    enemyIntents: alignedIntents,
  });
  return {
    state: clonePlainObjectWithOverrides(state, { battle: nextBattle }),
    battle: nextBattle,
    targetIndex: compacted.targetIndex,
    rawEnemiesLength: compacted.rawEnemiesLength,
  };
}

function clonePlainObjectWithOverrides<T extends object>(
  source: T,
  overrides: Readonly<Record<string, unknown>>,
): T {
  const cloned: Record<string, unknown> = {};
  let keys: string[];
  try {
    keys = Object.keys(source);
  } catch {
    return source;
  }
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    if (
      key === undefined ||
      key === '__proto__' ||
      key === 'constructor' ||
      key === 'prototype'
    ) {
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(overrides, key)) {
      Object.defineProperty(cloned, key, {
        value: overrides[key],
        enumerable: true,
        writable: true,
        configurable: true,
      });
      continue;
    }
    try {
      const desc = Object.getOwnPropertyDescriptor(source, key);
      if (desc !== undefined && 'value' in desc) {
        Object.defineProperty(cloned, key, {
          value: desc.value,
          enumerable: true,
          writable: true,
          configurable: true,
        });
        continue;
      }
      if (key === 'floor') {
        Object.defineProperty(cloned, 'floor', {
          value: 1,
          enumerable: true,
          writable: true,
          configurable: true,
        });
        continue;
      }
      if (key === 'maxFloors') {
        Object.defineProperty(cloned, 'maxFloors', {
          value: resolveSafeFloorForCloneFallback(source, overrides),
          enumerable: true,
          writable: true,
          configurable: true,
        });
        continue;
      }
      const val = (source as Record<string, unknown>)[key];
      Object.defineProperty(cloned, key, {
        value: val,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    } catch {
      if (key === 'floor') {
        Object.defineProperty(cloned, 'floor', {
          value: 1,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      } else if (key === 'maxFloors') {
        Object.defineProperty(cloned, 'maxFloors', {
          value: resolveSafeFloorForCloneFallback(source, overrides),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      continue;
    }
  }
  const overrideKeys = Object.keys(overrides);
  for (let i = 0; i < overrideKeys.length; i += 1) {
    const key = overrideKeys[i];
    if (
      key !== undefined &&
      key !== '__proto__' &&
      key !== 'constructor' &&
      key !== 'prototype' &&
      !Object.prototype.hasOwnProperty.call(cloned, key)
    ) {
      Object.defineProperty(cloned, key, {
        value: overrides[key],
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  if (!Object.prototype.hasOwnProperty.call(cloned, 'floor')) {
    let floorDesc: PropertyDescriptor | undefined;
    let floorDescFailed = false;
    try {
      floorDesc = Object.getOwnPropertyDescriptor(source, 'floor');
    } catch {
      floorDescFailed = true;
    }
    if (floorDescFailed || floorDesc !== undefined) {
      Object.defineProperty(cloned, 'floor', {
        value:
          !floorDescFailed && floorDesc !== undefined && 'value' in floorDesc ? floorDesc.value : 1,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  if (!Object.prototype.hasOwnProperty.call(cloned, 'maxFloors')) {
    let maxDesc: PropertyDescriptor | undefined;
    let maxDescFailed = false;
    try {
      maxDesc = Object.getOwnPropertyDescriptor(source, 'maxFloors');
    } catch {
      maxDescFailed = true;
    }
    if (maxDescFailed || maxDesc !== undefined) {
      Object.defineProperty(cloned, 'maxFloors', {
        value:
          !maxDescFailed && maxDesc !== undefined && 'value' in maxDesc
            ? maxDesc.value
            : resolveSafeFloorForCloneFallback(source, overrides),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return cloned as T;
}
