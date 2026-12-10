import type { CreatureInstance } from '../types';

export const MAX_HOSTILITY_RELIEF = 1000;
export const MAX_SAFE_ENEMY_HOSTILITY = 100000000;
const MAX_CANONICAL_ARRAY_INDEX = 4294967294;

function parseCanonicalArrayIndex(key: string): number {
  const len = key.length;
  if (len === 0 || len > 10) {
    return -1;
  }
  if (len > 1 && key.charCodeAt(0) === 48) {
    return -1;
  }
  let value = 0;
  for (let i = 0; i < len; i += 1) {
    const code = key.charCodeAt(i);
    if (code < 48 || code > 57) {
      return -1;
    }
    value = value * 10 + (code - 48);
  }
  return value <= MAX_CANONICAL_ARRAY_INDEX ? value : -1;
}

/**
 * Compares two object property keys in exact ECMA-262 `OrdinaryOwnPropertyKeys` order:
 * canonical array-index keys (`0`..`4294967294`) ascending numerically first, followed by
 * non-index string keys in ascending UTF-16 code-unit order.
 */
export function compareCanonicalObjectKeys(a: string, b: string): number {
  const aIdx = parseCanonicalArrayIndex(a);
  const bIdx = parseCanonicalArrayIndex(b);
  if (aIdx !== -1 && bIdx !== -1) {
    return aIdx - bIdx;
  }
  if (aIdx !== -1) {
    return -1;
  }
  if (bIdx !== -1) {
    return 1;
  }
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}

function isUnsafeRecordKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

function clampNonNegInt(value: unknown, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  const floored = Math.floor(value);
  return floored > max ? max : floored;
}

/**
 * Hydrates a mutable per-battle enemy hostility-relief buffer from an optional serialized
 * `BattleState.hostilityReliefByUid` record, ignoring unsafe keys and non-positive/non-finite entries.
 */
export function initHostilityReliefByUid(
  raw: Readonly<Record<string, number>> | undefined,
): Map<string, number> {
  const map = new Map<string, number>();
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
    return map;
  }
  for (const key of Object.keys(raw)) {
    if (key.length === 0 || key !== key.trim() || isUnsafeRecordKey(key)) {
      continue;
    }
    const val = clampNonNegInt(raw[key], MAX_HOSTILITY_RELIEF);
    if (val > 0) {
      map.set(key, val);
    }
  }
  return map;
}

/**
 * Applies a signed integer hostility delta to an enemy while banking unused negative relief
 * in `reliefByUid` instead of losing it to premature zero-clamping, and consuming banked relief
 * before positive hostility gains increase `enemy.hostility`.
 */
export function applyEnemyHostilityDelta(
  enemy: CreatureInstance,
  rawDelta: number,
  reliefByUid?: Map<string, number>,
  maxHostility = MAX_SAFE_ENEMY_HOSTILITY,
): CreatureInstance {
  if (enemy == null || typeof enemy !== 'object' || !Number.isFinite(rawDelta)) {
    return enemy;
  }
  const delta = Math.trunc(rawDelta);
  if (delta === 0) {
    return enemy;
  }
  const safeMaxHostility =
    clampNonNegInt(maxHostility, MAX_SAFE_ENEMY_HOSTILITY) || MAX_SAFE_ENEMY_HOSTILITY;
  const safeHostility = clampNonNegInt(enemy.hostility, safeMaxHostility);
  const canTrackRelief =
    reliefByUid !== undefined &&
    typeof enemy.uid === 'string' &&
    enemy.uid.length > 0 &&
    enemy.uid === enemy.uid.trim() &&
    !isUnsafeRecordKey(enemy.uid);
  const existingRelief = canTrackRelief
    ? clampNonNegInt(reliefByUid.get(enemy.uid), MAX_HOSTILITY_RELIEF)
    : 0;

  if (delta < 0) {
    const reduction = clampNonNegInt(-delta, MAX_HOSTILITY_RELIEF);
    if (reduction <= 0) {
      return enemy;
    }
    if (safeHostility >= reduction) {
      const nextHostility = safeHostility - reduction;
      const normalized = nextHostility === 0 ? 0 : nextHostility;
      return Object.is(enemy.hostility, normalized)
        ? enemy
        : { ...enemy, hostility: normalized };
    }
    const excessRelief = reduction - safeHostility;
    if (canTrackRelief) {
      const nextRelief = Math.min(MAX_HOSTILITY_RELIEF, existingRelief + excessRelief);
      if (nextRelief > 0) {
        reliefByUid.set(enemy.uid, nextRelief);
      }
    }
    return Object.is(enemy.hostility, 0) ? enemy : { ...enemy, hostility: 0 };
  }

  const gain = clampNonNegInt(delta, safeMaxHostility);
  if (gain <= 0) {
    return enemy;
  }
  if (existingRelief > 0 && canTrackRelief) {
    const absorbed = Math.min(existingRelief, gain);
    const remainingRelief = existingRelief - absorbed;
    if (remainingRelief > 0) {
      reliefByUid.set(enemy.uid, remainingRelief);
    } else {
      reliefByUid.delete(enemy.uid);
    }
    const netGain = gain - absorbed;
    if (netGain <= 0) {
      const normalized = safeHostility === 0 ? 0 : safeHostility;
      return Object.is(enemy.hostility, normalized)
        ? enemy
        : { ...enemy, hostility: normalized };
    }
    const nextHostility = Math.min(safeMaxHostility, safeHostility + netGain);
    const normalized = nextHostility === 0 ? 0 : nextHostility;
    return Object.is(enemy.hostility, normalized) ? enemy : { ...enemy, hostility: normalized };
  }

  const nextHostility = Math.min(safeMaxHostility, safeHostility + gain);
  const normalized = nextHostility === 0 ? 0 : nextHostility;
  return Object.is(enemy.hostility, normalized) ? enemy : { ...enemy, hostility: normalized };
}

/**
 * Serializes positive hostility-relief credits for living zero-hostility enemies in canonical
 * ECMA-262 `OrdinaryOwnPropertyKeys` key order (array indices numerically ascending, then
 * UTF-16 code-unit order), returning `undefined` when empty for zero `stateHash` drift.
 */
export function serializeHostilityReliefByUid(
  reliefByUid: ReadonlyMap<string, number> | undefined,
  enemies?: readonly CreatureInstance[],
): Readonly<Record<string, number>> | undefined {
  if (reliefByUid === undefined || reliefByUid.size === 0) {
    return undefined;
  }
  let livingZeroHostilityUids: Set<string> | undefined;
  if (Array.isArray(enemies)) {
    livingZeroHostilityUids = new Set<string>();
    for (const enemy of enemies) {
      if (
        enemy != null &&
        typeof enemy.uid === 'string' &&
        enemy.uid.length > 0 &&
        Number.isFinite(enemy.hp) &&
        enemy.hp > 0 &&
        Number.isFinite(enemy.hostility) &&
        enemy.hostility <= 0
      ) {
        livingZeroHostilityUids.add(enemy.uid);
      }
    }
  }
  const keys: string[] = [];
  for (const [uid, rawVal] of reliefByUid.entries()) {
    if (uid.length === 0 || uid !== uid.trim() || isUnsafeRecordKey(uid)) {
      continue;
    }
    if (livingZeroHostilityUids !== undefined && !livingZeroHostilityUids.has(uid)) {
      continue;
    }
    if (clampNonNegInt(rawVal, MAX_HOSTILITY_RELIEF) > 0) {
      keys.push(uid);
    }
  }
  if (keys.length === 0) {
    return undefined;
  }
  keys.sort(compareCanonicalObjectKeys);
  const out: Record<string, number> = {};
  for (const uid of keys) {
    out[uid] = clampNonNegInt(reliefByUid.get(uid), MAX_HOSTILITY_RELIEF);
  }
  return out;
}
