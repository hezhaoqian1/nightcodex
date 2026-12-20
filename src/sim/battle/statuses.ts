import type {
  BattleState,
  CreatureInstance,
  EnemyIntent,
  PartyState,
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

const SIM_OWNED_DENSE_ARRAYS = new WeakSet<readonly unknown[]>();
const SIM_OWNED_INPLACE_ARRAYS = new WeakSet<readonly unknown[]>();
const SIM_OWNED_INTENT_ARRAYS = new WeakSet<readonly unknown[]>();
const SIM_OWNED_RELIC_ARRAYS = new WeakSet<readonly unknown[]>();

export function markSimOwnedDenseArray<T extends readonly unknown[]>(arr: T): T {
  SIM_OWNED_DENSE_ARRAYS.add(arr);
  SIM_OWNED_INPLACE_ARRAYS.add(arr);
  return arr;
}

export function isSimOwnedDenseArray(value: unknown): boolean {
  return value != null && typeof value === 'object' && SIM_OWNED_DENSE_ARRAYS.has(value as readonly unknown[]);
}

export function isSimOwnedInPlaceArray(value: unknown): boolean {
  return value != null && typeof value === 'object' && SIM_OWNED_INPLACE_ARRAYS.has(value as readonly unknown[]);
}

export function markSimOwnedRelicArray<T extends readonly unknown[]>(arr: T): T {
  SIM_OWNED_RELIC_ARRAYS.add(arr);
  return arr;
}

export function isSimOwnedRelicArray(value: unknown): boolean {
  return value != null && typeof value === 'object' && SIM_OWNED_RELIC_ARRAYS.has(value as readonly unknown[]);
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

function readSafeArrayMeta(value: unknown, maxScan: number): SafeArrayMeta {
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

function readSafeOwnElement(
  arr: readonly unknown[],
  index: number,
): { readonly present: boolean; readonly ok: boolean; readonly value: unknown } {
  let hasOwn = false;
  try {
    hasOwn = Object.prototype.hasOwnProperty.call(arr, index);
  } catch {
    return { present: false, ok: false, value: undefined };
  }
  if (!hasOwn) {
    return { present: false, ok: true, value: undefined };
  }
  try {
    return { present: true, ok: true, value: arr[index] };
  } catch {
    return { present: true, ok: false, value: undefined };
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
  if (unit == null) {
    return 0;
  }
  if (statusId === STATUS_WEAKNESS) {
    return clampInt(unit.weakness, 0, MAX_WEAKNESS_STACKS_LOCAL);
  }
  if (!Array.isArray(unit.statuses)) {
    return 0;
  }
  const cap = maxStacksForStatus(statusId);
  let total = 0;
  for (const st of unit.statuses) {
    if (st != null && st.id === statusId) {
      total = Math.min(cap, total + clampInt(st.stacks, 0, cap));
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
  if (unit == null) {
    return unit;
  }
  const maxStacks = maxStacksForStatus(statusId);
  const clamped = clampInt(nextStacks, 0, maxStacks);
  if (statusId === STATUS_WEAKNESS) {
    return clamped === unit.weakness ? unit : { ...unit, weakness: clamped };
  }

  const safeDuration = clampInt(duration, 0, MAX_STATUS_STACKS);
  const filtered: StatusEffectState[] = [];
  const existingStatuses = Array.isArray(unit.statuses) ? unit.statuses : [];
  for (const st of existingStatuses) {
    if (st != null && st.id !== statusId && Number.isFinite(st.stacks) && Math.floor(st.stacks) > 0) {
      filtered.push(st);
    }
  }
  if (clamped > 0) {
    filtered.push({ id: statusId, stacks: clamped, duration: safeDuration });
  }
  filtered.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  return {
    ...unit,
    statuses: filtered,
  };
}

export function addStatusStacks(
  unit: CreatureInstance,
  statusId: string,
  delta: number,
  duration = 0,
): StatusMutationResult {
  if (unit == null) {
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
  if (unit == null) {
    return 1;
  }
  const baseSpd = clampInt(unit.spd, 1, 1000000);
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
  const stacks = getStatusStacks(unit, STATUS_CORRODE);
  if (!Number.isFinite(unit.hp) || unit.hp <= 0 || stacks <= 0) {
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
  const dot = computeCorrodeDot(stacks, side);
  const safeShield = normalizeStatusShield(unit.shield);
  const blockedByShield = Math.min(safeShield, dot);
  const nextShield = safeShield - blockedByShield;
  const hpDamage = Math.min(unit.hp, dot - blockedByShield);
  const nextHp = unit.hp - hpDamage;
  const shieldBroken = safeShield > 0 && nextShield === 0;
  const fainted = unit.hp > 0 && nextHp === 0;
  const remainingCorrode = Math.max(0, stacks - 1);

  const afterDamage: CreatureInstance = {
    ...unit,
    shield: nextShield,
    hp: nextHp,
  };
  const updatedUnit = setStatusStacks(afterDamage, STATUS_CORRODE, remainingCorrode);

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
  if (
    unit == null ||
    !Number.isFinite(unit.hp) ||
    unit.hp <= 0 ||
    !Array.isArray(unit.statuses) ||
    unit.statuses.length === 0
  ) {
    return unit;
  }
  let next = unit;
  const vuln = getStatusStacks(next, STATUS_VULNERABLE);
  if (vuln > 0) {
    next = setStatusStacks(next, STATUS_VULNERABLE, vuln - 1);
  }
  const lock = getStatusStacks(next, STATUS_CHARGE_LOCK);
  if (lock > 0) {
    next = setStatusStacks(next, STATUS_CHARGE_LOCK, lock - 1);
  }
  return next;
}

/**
 * Clears all transient in-battle statuses (including `weakness`) and shields when returning to exploration.
 */
export function clearBattleStatuses(unit: CreatureInstance): CreatureInstance {
  if (unit == null) {
    return unit;
  }
  if (
    Array.isArray(unit.statuses) &&
    unit.statuses.length === 0 &&
    unit.weakness === 0 &&
    unit.shield === 0 &&
    !Object.is(unit.shield, -0)
  ) {
    return unit;
  }
  return { ...unit, statuses: [], weakness: 0, shield: 0 };
}

function snapshotValidStringArray(
  value: unknown,
  maxScan: number,
): { readonly valid: boolean; readonly snapshot: readonly string[] } {
  const meta = readSafeArrayMeta(value, maxScan);
  if (meta.kind !== 'array') {
    return { valid: false, snapshot: [] };
  }
  const arr = value as readonly unknown[];
  const out: string[] = [];
  let allClean = !meta.truncated;
  for (let i = 0; i < meta.scanLength; i += 1) {
    const slot = readSafeOwnElement(arr, i);
    if (!slot.ok || !slot.present || typeof slot.value !== 'string') {
      allClean = false;
      continue;
    }
    out.push(slot.value);
  }
  return { valid: allClean, snapshot: out };
}

function snapshotValidStatusesArray(
  value: unknown,
  maxScan: number,
): { readonly valid: boolean; readonly snapshot: readonly StatusEffectState[] } {
  const meta = readSafeArrayMeta(value, maxScan);
  if (meta.kind !== 'array') {
    return { valid: false, snapshot: [] };
  }
  const arr = value as readonly unknown[];
  const out: StatusEffectState[] = [];
  let allClean = !meta.truncated;
  for (let i = 0; i < meta.scanLength; i += 1) {
    const slot = readSafeOwnElement(arr, i);
    if (!slot.ok || !slot.present || slot.value == null || typeof slot.value !== 'object') {
      allClean = false;
      continue;
    }
    try {
      if (Array.isArray(slot.value)) {
        allClean = false;
        continue;
      }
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
        continue;
      }
      out.push({
        id,
        stacks: stacks === 0 ? 0 : stacks,
        duration: duration === 0 ? 0 : duration,
      });
    } catch {
      allClean = false;
      continue;
    }
  }
  return { valid: allClean, snapshot: out };
}

function snapshotOrInspectCreature(
  raw: unknown,
  forceMaterialize: boolean,
): { readonly wasClean: boolean; readonly creature: CreatureInstance } | null {
  if (raw == null || typeof raw !== 'object') {
    return null;
  }
  try {
    if (Array.isArray(raw)) {
      return null;
    }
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

    const skillIdsSnap = snapshotValidStringArray(rawSkillIds, MAX_SAFE_STATUSES_SCAN);
    const statusesSnap = snapshotValidStatusesArray(rawStatuses, MAX_SAFE_STATUSES_SCAN);
    const affixesSnap = snapshotValidStringArray(rawAffixes, MAX_SAFE_STATUSES_SCAN);

    const isClean =
      typeof rawLevel === 'number' &&
      Number.isFinite(rawLevel) &&
      typeof rawHp === 'number' &&
      Number.isFinite(rawHp) &&
      typeof rawMaxHp === 'number' &&
      Number.isFinite(rawMaxHp) &&
      rawMaxHp > 0 &&
      typeof rawAtk === 'number' &&
      Number.isFinite(rawAtk) &&
      typeof rawDef === 'number' &&
      Number.isFinite(rawDef) &&
      typeof rawSpd === 'number' &&
      Number.isFinite(rawSpd) &&
      typeof rawShield === 'number' &&
      Number.isFinite(rawShield) &&
      rawShield >= 0 &&
      rawShield <= MAX_STATUS_SHIELD &&
      Number.isInteger(rawShield) &&
      !Object.is(rawShield, -0) &&
      typeof rawCharge === 'number' &&
      Number.isFinite(rawCharge) &&
      typeof rawMaxCharge === 'number' &&
      Number.isFinite(rawMaxCharge) &&
      rawMaxCharge > 0 &&
      typeof rawWeakness === 'number' &&
      Number.isFinite(rawWeakness) &&
      typeof rawHostility === 'number' &&
      Number.isFinite(rawHostility) &&
      (rawPowerScaleBp === undefined ||
        (typeof rawPowerScaleBp === 'number' && Number.isFinite(rawPowerScaleBp))) &&
      skillIdsSnap.valid &&
      statusesSnap.valid &&
      affixesSnap.valid;

    if (isClean && !forceMaterialize) {
      return { wasClean: true, creature: m };
    }

    const safeMaxHp =
      typeof rawMaxHp === 'number' && Number.isFinite(rawMaxHp) && rawMaxHp > 0 ? rawMaxHp : 1;
    const safeHp = isClean
      ? (rawHp as number)
      : typeof rawHp === 'number' && Number.isFinite(rawHp)
        ? Math.min(safeMaxHp, Math.max(0, rawHp))
        : 0;
    const safeMaxCharge =
      typeof rawMaxCharge === 'number' && Number.isFinite(rawMaxCharge) && rawMaxCharge > 0
        ? rawMaxCharge
        : 3;
    const safeCharge = isClean
      ? (rawCharge as number)
      : Math.min(
          safeMaxCharge,
          Math.max(0, typeof rawCharge === 'number' && Number.isFinite(rawCharge) ? rawCharge : 0),
        );
    const safeShield = isClean ? (rawShield as number) : normalizeStatusShield(rawShield as number);
    const safeWeakness = isClean
      ? (rawWeakness as number)
      : Math.min(
          MAX_WEAKNESS_STACKS_LOCAL,
          Math.max(
            0,
            typeof rawWeakness === 'number' && Number.isFinite(rawWeakness) ? rawWeakness : 0,
          ),
        );
    const safeHostility = isClean
      ? (rawHostility as number)
      : typeof rawHostility === 'number' && Number.isFinite(rawHostility) && rawHostility > 0
        ? rawHostility
        : 0;
    const safeLevel = isClean
      ? (rawLevel as number)
      : typeof rawLevel === 'number' && Number.isFinite(rawLevel) && rawLevel > 0
        ? Math.floor(rawLevel)
        : 1;
    const safeAtk = typeof rawAtk === 'number' && Number.isFinite(rawAtk) ? rawAtk : 1;
    const safeDef =
      typeof rawDef === 'number' && Number.isFinite(rawDef) ? (rawDef === 0 ? 0 : rawDef) : 0;
    const safeSpd = typeof rawSpd === 'number' && Number.isFinite(rawSpd) ? rawSpd : 1;
    const hasPowerScaleBp = rawPowerScaleBp !== undefined;
    const safePowerScaleBp =
      typeof rawPowerScaleBp === 'number' && Number.isFinite(rawPowerScaleBp)
        ? rawPowerScaleBp === 0
          ? 0
          : rawPowerScaleBp
        : BP_UNIT;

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
      def: safeDef,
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
    return {
      wasClean: isClean,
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
  if (SIM_OWNED_DENSE_ARRAYS.has(members)) {
    return false;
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
  if (SIM_OWNED_INPLACE_ARRAYS.has(members)) {
    return false;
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
): readonly CreatureInstance[] {
  const meta = readSafeArrayMeta(members, MAX_SAFE_PARTY_SCAN);
  if (meta.kind === 'non_array') {
    return materializeUntrusted ? markSimOwnedDenseArray([]) : members;
  }
  if (meta.kind === 'throwing') {
    return markSimOwnedDenseArray([]);
  }
  if (!meta.truncated && SIM_OWNED_INPLACE_ARRAYS.has(members)) {
    return members;
  }
  const forceMaterialize = materializeUntrusted && !SIM_OWNED_INPLACE_ARRAYS.has(members);
  const out: CreatureInstance[] = [];
  let needsRebuild = meta.truncated || forceMaterialize;
  let allDenseWellFormed = !meta.truncated;
  for (let i = 0; i < meta.scanLength; i += 1) {
    const slot = readSafeOwnElement(members, i);
    if (!slot.ok) {
      needsRebuild = true;
      allDenseWellFormed = false;
      out.push(null as unknown as CreatureInstance);
      continue;
    }
    if (!slot.present) {
      allDenseWellFormed = false;
      out.push(undefined as unknown as CreatureInstance);
      continue;
    }
    const m = slot.value;
    if (m == null) {
      allDenseWellFormed = false;
      out.push(m as unknown as CreatureInstance);
      continue;
    }
    const snap = snapshotOrInspectCreature(m, forceMaterialize);
    if (snap === null) {
      needsRebuild = true;
      allDenseWellFormed = false;
      out.push(null as unknown as CreatureInstance);
      continue;
    }
    if (!snap.wasClean) {
      needsRebuild = true;
    }
    out.push(snap.creature);
  }
  if (!needsRebuild) {
    return members;
  }
  if (allDenseWellFormed) {
    markSimOwnedDenseArray(out);
  } else {
    SIM_OWNED_INPLACE_ARRAYS.add(out);
  }
  return out;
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
      members: markSimOwnedDenseArray([]),
      activeIndex: 0,
      targetIndex: -1,
    };
  }
  if (!meta.truncated && SIM_OWNED_DENSE_ARRAYS.has(members)) {
    return {
      members,
      activeIndex,
      targetIndex: targetIndex ?? -1,
    };
  }
  const forceMaterialize = materializeUntrusted && !SIM_OWNED_DENSE_ARRAYS.has(members);
  const compacted: CreatureInstance[] = [];
  let needsRebuild = meta.truncated || forceMaterialize;
  let nextActive = -1;
  let nextTarget = -1;
  for (let i = 0; i < meta.scanLength; i += 1) {
    const slot = readSafeOwnElement(members, i);
    if (!slot.ok || !slot.present || slot.value == null) {
      needsRebuild = true;
      continue;
    }
    const snap = snapshotOrInspectCreature(slot.value, forceMaterialize);
    if (snap === null) {
      needsRebuild = true;
      continue;
    }
    if (!snap.wasClean) {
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
  markSimOwnedDenseArray(compacted);
  return {
    members: compacted,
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
} {
  const meta = readSafeArrayMeta(enemies, MAX_SAFE_ENEMIES_SCAN);
  if (meta.kind !== 'array') {
    return {
      enemies: markSimOwnedDenseArray([]),
      targetIndex: -1,
      rawEnemiesLength: 0,
      enemiesChanged: true,
    };
  }
  if (!meta.truncated && SIM_OWNED_DENSE_ARRAYS.has(enemies)) {
    return {
      enemies,
      targetIndex: requestedTargetIndex ?? -1,
      rawEnemiesLength: meta.scanLength,
      enemiesChanged: false,
    };
  }
  const forceMaterialize = materializeUntrusted && !SIM_OWNED_DENSE_ARRAYS.has(enemies);
  const compacted: CreatureInstance[] = [];
  let needsRebuild = meta.truncated || forceMaterialize;
  let nextTarget = -1;
  for (let i = 0; i < meta.scanLength; i += 1) {
    const slot = readSafeOwnElement(enemies, i);
    if (!slot.ok || !slot.present || slot.value == null) {
      needsRebuild = true;
      continue;
    }
    const snap = snapshotOrInspectCreature(slot.value, forceMaterialize);
    if (snap === null) {
      needsRebuild = true;
      continue;
    }
    if (!snap.wasClean) {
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
    };
  }
  markSimOwnedDenseArray(compacted);
  return {
    enemies: compacted,
    targetIndex: nextTarget,
    rawEnemiesLength: meta.scanLength,
    enemiesChanged: true,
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
  const compacted = compactSparseEnemiesInternal(
    battle.enemies,
    requestedTargetIndex,
    materializeUntrusted,
  );
  const enemiesChanged = compacted.enemiesChanged;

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
  if (
    !enemiesChanged &&
    !intentsReadFailed &&
    rawIntents != null &&
    typeof rawIntents === 'object' &&
    SIM_OWNED_INTENT_ARRAYS.has(rawIntents as readonly unknown[])
  ) {
    alignedIntents = rawIntents as readonly EnemyIntent[];
  } else {
    const intentsMeta = intentsReadFailed
      ? ({ kind: 'throwing' } as const)
      : readSafeArrayMeta(rawIntents, MAX_SAFE_ENEMIES_SCAN);
    if (intentsMeta.kind !== 'array') {
      intentsChanged = true;
      alignedIntents = [];
      SIM_OWNED_INTENT_ARRAYS.add(alignedIntents);
    } else {
      const livingUids = new Set<string>();
      for (let i = 0; i < compacted.enemies.length; i += 1) {
        const enemy = compacted.enemies[i];
        if (enemy != null && Number.isFinite(enemy.hp) && enemy.hp > 0) {
          livingUids.add(enemy.uid);
        }
      }
      const forceIntentsMaterialize =
        enemiesChanged ||
        intentsMeta.truncated ||
        (materializeUntrusted &&
          !SIM_OWNED_INTENT_ARRAYS.has(rawIntents as readonly unknown[]));
      const intentsArr = rawIntents as readonly unknown[];
      const rebuilt: EnemyIntent[] = [];
      let needsIntentRebuild = forceIntentsMaterialize;
      for (let i = 0; i < intentsMeta.scanLength; i += 1) {
        const slot = readSafeOwnElement(intentsArr, i);
        if (!slot.ok || !slot.present || slot.value == null || typeof slot.value !== 'object') {
          needsIntentRebuild = true;
          continue;
        }
        try {
          if (Array.isArray(slot.value)) {
            needsIntentRebuild = true;
            continue;
          }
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
          if (enemiesChanged && !livingUids.has(actorUid)) {
            needsIntentRebuild = true;
            continue;
          }
          rebuilt.push({
            actorUid,
            skillId,
            targetSide,
            targetRow,
            estimatedDamage: estimatedDamage === 0 ? 0 : estimatedDamage,
          });
        } catch {
          needsIntentRebuild = true;
          continue;
        }
      }
      if (!needsIntentRebuild) {
        alignedIntents = rawIntents as readonly EnemyIntent[];
      } else {
        intentsChanged = true;
        SIM_OWNED_INTENT_ARRAYS.add(rebuilt);
        alignedIntents = rebuilt;
      }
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
      const val = (source as Record<string, unknown>)[key];
      Object.defineProperty(cloned, key, {
        value: val,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    } catch {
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
  return cloned as T;
}
