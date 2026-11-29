import type { CreatureInstance, StatusEffectState } from '../types';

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
const MAX_WEAKNESS_STACKS_LOCAL = 5;
const MAX_SEAL_SLOW = 4;
const SEAL_SLOW_THRESHOLD = 3;
const BP_UNIT = 10000;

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
  if (statusId === STATUS_WEAKNESS) {
    return clampInt(unit.weakness, 0, MAX_WEAKNESS_STACKS_LOCAL);
  }
  const cap = maxStacksForStatus(statusId);
  let total = 0;
  for (const st of unit.statuses) {
    if (st.id === statusId) {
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
  const maxStacks = maxStacksForStatus(statusId);
  const clamped = clampInt(nextStacks, 0, maxStacks);
  if (statusId === STATUS_WEAKNESS) {
    return clamped === unit.weakness ? unit : { ...unit, weakness: clamped };
  }

  const safeDuration = clampInt(duration, 0, MAX_STATUS_STACKS);
  const filtered: StatusEffectState[] = [];
  for (const st of unit.statuses) {
    if (st.id !== statusId && Number.isFinite(st.stacks) && Math.floor(st.stacks) > 0) {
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
  const stacks = getStatusStacks(unit, STATUS_CORRODE);
  if (unit.hp <= 0 || stacks <= 0) {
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
  const blockedByShield = Math.min(unit.shield, dot);
  const nextShield = unit.shield - blockedByShield;
  const hpDamage = Math.min(unit.hp, dot - blockedByShield);
  const nextHp = unit.hp - hpDamage;
  const shieldBroken = unit.shield > 0 && nextShield === 0;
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
  if (unit.hp <= 0 || unit.statuses.length === 0) {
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
  if (unit.statuses.length === 0 && unit.weakness === 0 && unit.shield === 0) {
    return unit;
  }
  return { ...unit, statuses: [], weakness: 0, shield: 0 };
}
