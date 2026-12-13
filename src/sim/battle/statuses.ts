import type {
  BattleState,
  CreatureInstance,
  EnemyIntent,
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

function isWellFormedCreature(
  m: CreatureInstance | null | undefined,
): boolean {
  if (
    m == null ||
    typeof m.level !== 'number' ||
    !Number.isFinite(m.level) ||
    typeof m.hp !== 'number' ||
    !Number.isFinite(m.hp) ||
    typeof m.maxHp !== 'number' ||
    !Number.isFinite(m.maxHp) ||
    m.maxHp <= 0 ||
    typeof m.atk !== 'number' ||
    !Number.isFinite(m.atk) ||
    typeof m.def !== 'number' ||
    !Number.isFinite(m.def) ||
    typeof m.spd !== 'number' ||
    !Number.isFinite(m.spd) ||
    typeof m.shield !== 'number' ||
    !Number.isFinite(m.shield) ||
    m.shield < 0 ||
    m.shield > MAX_STATUS_SHIELD ||
    !Number.isInteger(m.shield) ||
    Object.is(m.shield, -0) ||
    typeof m.charge !== 'number' ||
    !Number.isFinite(m.charge) ||
    typeof m.maxCharge !== 'number' ||
    !Number.isFinite(m.maxCharge) ||
    m.maxCharge <= 0 ||
    typeof m.weakness !== 'number' ||
    !Number.isFinite(m.weakness) ||
    typeof m.hostility !== 'number' ||
    !Number.isFinite(m.hostility) ||
    (m.powerScaleBp !== undefined &&
      (typeof m.powerScaleBp !== 'number' || !Number.isFinite(m.powerScaleBp))) ||
    !Array.isArray(m.skillIds) ||
    !Array.isArray(m.statuses) ||
    !Array.isArray(m.affixes)
  ) {
    return false;
  }
  for (let i = 0; i < m.statuses.length; i += 1) {
    const st = m.statuses[i];
    if (
      st == null ||
      typeof st.id !== 'string' ||
      typeof st.stacks !== 'number' ||
      !Number.isFinite(st.stacks) ||
      typeof st.duration !== 'number' ||
      !Number.isFinite(st.duration)
    ) {
      return false;
    }
  }
  return true;
}

function repairCreature(m: CreatureInstance): CreatureInstance {
  if (isWellFormedCreature(m)) {
    return m;
  }
  const safeMaxHp =
    typeof m.maxHp === 'number' && Number.isFinite(m.maxHp) && m.maxHp > 0 ? m.maxHp : 1;
  const safeHp =
    typeof m.hp === 'number' && Number.isFinite(m.hp)
      ? Math.min(safeMaxHp, Math.max(0, m.hp))
      : 0;
  const safeMaxCharge =
    typeof m.maxCharge === 'number' && Number.isFinite(m.maxCharge) && m.maxCharge > 0
      ? m.maxCharge
      : 3;
  const rawCharge = typeof m.charge === 'number' && Number.isFinite(m.charge) ? m.charge : 0;
  const safeCharge = Math.min(safeMaxCharge, Math.max(0, rawCharge));
  const safeShield = normalizeStatusShield(m.shield);
  const rawWeakness = typeof m.weakness === 'number' && Number.isFinite(m.weakness) ? m.weakness : 0;
  const safeWeakness = Math.min(MAX_WEAKNESS_STACKS_LOCAL, Math.max(0, rawWeakness));
  const rawHostility =
    typeof m.hostility === 'number' && Number.isFinite(m.hostility) ? m.hostility : 0;
  const safeHostility = rawHostility > 0 ? rawHostility : 0;
  const safeLevel =
    typeof m.level === 'number' && Number.isFinite(m.level) && m.level > 0
      ? Math.floor(m.level)
      : 1;
  const safeStatuses: StatusEffectState[] = Array.isArray(m.statuses)
    ? m.statuses.filter(
        (st): st is StatusEffectState =>
          st != null &&
          typeof st.id === 'string' &&
          typeof st.stacks === 'number' &&
          Number.isFinite(st.stacks) &&
          typeof st.duration === 'number' &&
          Number.isFinite(st.duration),
      )
    : [];
  const needsPowerScaleRepair =
    m.powerScaleBp !== undefined &&
    (typeof m.powerScaleBp !== 'number' || !Number.isFinite(m.powerScaleBp));
  return {
    ...m,
    uid: typeof m.uid === 'string' ? m.uid : '',
    speciesId: typeof m.speciesId === 'string' ? m.speciesId : '',
    level: safeLevel,
    hp: safeHp === 0 ? 0 : safeHp,
    maxHp: safeMaxHp,
    atk: typeof m.atk === 'number' && Number.isFinite(m.atk) ? m.atk : 1,
    def: typeof m.def === 'number' && Number.isFinite(m.def) ? (m.def === 0 ? 0 : m.def) : 0,
    spd: typeof m.spd === 'number' && Number.isFinite(m.spd) ? m.spd : 1,
    shield: safeShield === 0 ? 0 : safeShield,
    charge: safeCharge === 0 ? 0 : safeCharge,
    maxCharge: safeMaxCharge,
    weakness: safeWeakness === 0 ? 0 : safeWeakness,
    hostility: safeHostility === 0 ? 0 : safeHostility,
    skillIds: Array.isArray(m.skillIds) ? m.skillIds : [],
    statuses: safeStatuses,
    affixes: Array.isArray(m.affixes) ? m.affixes : [],
    ...(needsPowerScaleRepair ? { powerScaleBp: BP_UNIT } : {}),
  };
}

/**
 * Zero-allocation fast-path predicate detecting sparse/null entries or non-finite stats
 * in a party or enemy creature array.
 */
export function hasMalformedPartyMember(
  members: readonly CreatureInstance[] | null | undefined,
): boolean {
  if (!Array.isArray(members)) {
    return true;
  }
  for (let i = 0; i < members.length; i += 1) {
    if (!isWellFormedCreature(members[i])) {
      return true;
    }
  }
  return false;
}

/**
 * Zero-allocation fast-path predicate detecting any non-null creature entry
 * with non-finite stats or malformed array fields (while tolerating sparse null slots).
 */
export function hasMalformedNonNullCreature(
  members: readonly CreatureInstance[] | null | undefined,
): boolean {
  if (!Array.isArray(members)) {
    return false;
  }
  for (let i = 0; i < members.length; i += 1) {
    const m = members[i];
    if (m != null && !isWellFormedCreature(m)) {
      return true;
    }
  }
  return false;
}

/**
 * Repairs non-finite stats on non-null creature entries without compacting or shifting
 * sparse null slots, with a zero-allocation fast path when all entries are well-formed.
 */
export function sanitizeNonNullCreaturesInPlace(
  members: readonly CreatureInstance[],
): readonly CreatureInstance[] {
  if (!hasMalformedNonNullCreature(members)) {
    return members;
  }
  return members.map((m) => (m == null ? m : repairCreature(m)));
}

/**
 * Compacts sparse/null-containing party arrays and repairs non-array creature lists
 * or non-finite numeric stats without allocating or altering indices when the party
 * is already well-formed.
 */
export function compactSparseParty(
  members: readonly CreatureInstance[],
  activeIndex: number,
  targetIndex?: number,
): {
  readonly members: readonly CreatureInstance[];
  readonly activeIndex: number;
  readonly targetIndex: number;
} {
  if (!Array.isArray(members)) {
    return {
      members: [],
      activeIndex: 0,
      targetIndex: -1,
    };
  }
  if (!hasMalformedPartyMember(members)) {
    return {
      members,
      activeIndex,
      targetIndex: targetIndex ?? -1,
    };
  }
  const compacted: CreatureInstance[] = [];
  let nextActive = -1;
  let nextTarget = -1;
  for (let i = 0; i < members.length; i += 1) {
    const m = members[i];
    if (m != null) {
      if (i === activeIndex) {
        nextActive = compacted.length;
      }
      if (targetIndex !== undefined && i === targetIndex) {
        nextTarget = compacted.length;
      }
      compacted.push(repairCreature(m));
    }
  }
  if (nextActive === -1 && compacted.length > 0) {
    const firstLiving = compacted.findIndex((m) => Number.isFinite(m.hp) && m.hp > 0);
    nextActive = firstLiving >= 0 ? firstLiving : 0;
  }
  return {
    members: compacted,
    activeIndex: nextActive >= 0 ? nextActive : 0,
    targetIndex: nextTarget,
  };
}

/**
 * Compacts sparse/null-containing battle enemy arrays and repairs non-finite numeric stats
 * with a zero-allocation fast path when enemies are already well-formed, remapping an optional
 * requested enemy target index to its compacted slot.
 */
export function compactSparseEnemies(
  enemies: readonly CreatureInstance[],
  requestedTargetIndex?: number,
): {
  readonly enemies: readonly CreatureInstance[];
  readonly targetIndex: number;
} {
  if (!Array.isArray(enemies)) {
    return {
      enemies: [],
      targetIndex: -1,
    };
  }
  if (!hasMalformedPartyMember(enemies)) {
    return {
      enemies,
      targetIndex: requestedTargetIndex ?? -1,
    };
  }
  const compacted: CreatureInstance[] = [];
  let nextTarget = -1;
  for (let i = 0; i < enemies.length; i += 1) {
    const e = enemies[i];
    if (e != null) {
      if (requestedTargetIndex !== undefined && i === requestedTargetIndex) {
        nextTarget = compacted.length;
      }
      compacted.push(repairCreature(e));
    }
  }
  return {
    enemies: compacted,
    targetIndex: nextTarget,
  };
}

/**
 * Zero-allocation fast-path sanitizer for battle.enemies and aligned battle.enemyIntents.
 * Only allocates when battle.enemies contains nullish entries or non-finite numeric fields.
 */
export function sanitizeBattleEnemiesState(
  state: RunState,
  requestedTargetIndex?: number,
): {
  readonly state: RunState;
  readonly battle: BattleState;
  readonly targetIndex: number;
} {
  const battle = state.battle!;
  const compacted = compactSparseEnemies(battle.enemies, requestedTargetIndex);
  if (compacted.enemies === battle.enemies) {
    return {
      state,
      battle,
      targetIndex: compacted.targetIndex,
    };
  }
  const livingUids = new Set<string>();
  for (let i = 0; i < compacted.enemies.length; i += 1) {
    const enemy = compacted.enemies[i];
    if (enemy != null && Number.isFinite(enemy.hp) && enemy.hp > 0) {
      livingUids.add(enemy.uid);
    }
  }
  const alignedIntents: readonly EnemyIntent[] = Array.isArray(battle.enemyIntents)
    ? battle.enemyIntents.filter(
        (intent): intent is EnemyIntent =>
          intent != null &&
          typeof intent.actorUid === 'string' &&
          livingUids.has(intent.actorUid) &&
          typeof intent.estimatedDamage === 'number' &&
          Number.isFinite(intent.estimatedDamage),
      )
    : [];
  const nextBattle: BattleState = {
    ...battle,
    enemies: compacted.enemies,
    enemyIntents: alignedIntents,
  };
  return {
    state: { ...state, battle: nextBattle },
    battle: nextBattle,
    targetIndex: compacted.targetIndex,
  };
}
