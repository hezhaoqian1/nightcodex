import type { CreatureInstance } from '../types';

export const MAX_HOSTILITY_RELIEF = 1000;
export const MAX_SAFE_ENEMY_HOSTILITY = 100000000;
const MAX_CANONICAL_ARRAY_INDEX = 4294967294;
const MAX_BATTLE_ENEMIES_SCAN = 64;
const MAX_HOSTILITY_RELIEF_ENTRIES = 128;
const HAS_OWN = Object.prototype.hasOwnProperty;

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
  if (typeof a !== 'string' || typeof b !== 'string') {
    const sa = typeof a === 'string' ? a : '';
    const sb = typeof b === 'string' ? b : '';
    return sa === sb ? 0 : sa < sb ? -1 : 1;
  }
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

function withUpdatedHostility(
  enemy: CreatureInstance,
  rawHostility: unknown,
  nextHostility: number,
): CreatureInstance {
  const normalized = nextHostility === 0 ? 0 : nextHostility;
  if (Object.is(rawHostility, normalized)) {
    return enemy;
  }
  try {
    return { ...enemy, hostility: normalized };
  } catch {
    return enemy;
  }
}

/**
 * Hydrates a mutable per-battle enemy hostility-relief buffer from an optional serialized
 * `BattleState.hostilityReliefByUid` record, ignoring unsafe keys and non-positive/non-finite entries.
 */
export function initHostilityReliefByUid(
  raw: Readonly<Record<string, number>> | undefined,
): Map<string, number> {
  const map = new Map<string, number>();
  if (raw == null || typeof raw !== 'object') {
    return map;
  }
  let keys: string[];
  try {
    if (Array.isArray(raw)) {
      return map;
    }
    keys = Object.keys(raw);
  } catch {
    return map;
  }
  const scanLen =
    keys.length > MAX_HOSTILITY_RELIEF_ENTRIES ? MAX_HOSTILITY_RELIEF_ENTRIES : keys.length;
  for (let i = 0; i < scanLen; i += 1) {
    const key = keys[i]!;
    if (key.length === 0 || key !== key.trim() || isUnsafeRecordKey(key)) {
      continue;
    }
    let rawVal: unknown;
    try {
      rawVal = raw[key];
    } catch {
      continue;
    }
    const val = clampNonNegInt(rawVal, MAX_HOSTILITY_RELIEF);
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
  if (
    enemy == null ||
    typeof enemy !== 'object' ||
    typeof rawDelta !== 'number' ||
    !Number.isFinite(rawDelta)
  ) {
    return enemy;
  }
  const delta = Math.trunc(rawDelta);
  if (delta === 0) {
    return enemy;
  }
  let rawHostility: unknown;
  let rawUid: unknown;
  try {
    if (Array.isArray(enemy)) {
      return enemy;
    }
    rawHostility = enemy.hostility;
  } catch {
    return enemy;
  }
  try {
    rawUid = enemy.uid;
  } catch {
    rawUid = undefined;
  }
  const safeMaxHostility =
    clampNonNegInt(maxHostility, MAX_SAFE_ENEMY_HOSTILITY) || MAX_SAFE_ENEMY_HOSTILITY;
  const safeHostility = clampNonNegInt(rawHostility, safeMaxHostility);
  let canTrackRelief = false;
  let existingRelief = 0;
  let safeUid = '';
  if (
    reliefByUid != null &&
    typeof reliefByUid === 'object' &&
    typeof rawUid === 'string' &&
    rawUid.length > 0 &&
    rawUid === rawUid.trim() &&
    !isUnsafeRecordKey(rawUid)
  ) {
    safeUid = rawUid;
    try {
      if (
        typeof reliefByUid.get === 'function' &&
        typeof reliefByUid.set === 'function' &&
        typeof reliefByUid.delete === 'function'
      ) {
        existingRelief = clampNonNegInt(reliefByUid.get(safeUid), MAX_HOSTILITY_RELIEF);
        canTrackRelief = true;
      }
    } catch {
      canTrackRelief = false;
      existingRelief = 0;
    }
  }

  if (delta < 0) {
    const reduction = clampNonNegInt(-delta, MAX_HOSTILITY_RELIEF);
    if (reduction <= 0) {
      return enemy;
    }
    if (safeHostility >= reduction) {
      return withUpdatedHostility(enemy, rawHostility, safeHostility - reduction);
    }
    const excessRelief = reduction - safeHostility;
    if (canTrackRelief) {
      const nextRelief = Math.min(MAX_HOSTILITY_RELIEF, existingRelief + excessRelief);
      if (nextRelief > 0) {
        try {
          reliefByUid!.set(safeUid, nextRelief);
        } catch {
          // ignore hostile relief map
        }
      }
    }
    return withUpdatedHostility(enemy, rawHostility, 0);
  }

  const gain = clampNonNegInt(delta, safeMaxHostility);
  if (gain <= 0) {
    return enemy;
  }
  if (existingRelief > 0 && canTrackRelief) {
    const absorbed = Math.min(existingRelief, gain);
    const remainingRelief = existingRelief - absorbed;
    try {
      if (remainingRelief > 0) {
        reliefByUid!.set(safeUid, remainingRelief);
      } else {
        reliefByUid!.delete(safeUid);
      }
    } catch {
      // ignore hostile relief map
    }
    const netGain = gain - absorbed;
    if (netGain <= 0) {
      return withUpdatedHostility(enemy, rawHostility, safeHostility);
    }
    return withUpdatedHostility(enemy, rawHostility, Math.min(safeMaxHostility, safeHostility + netGain));
  }

  return withUpdatedHostility(enemy, rawHostility, Math.min(safeMaxHostility, safeHostility + gain));
}

function addLivingZeroHostilityUid(set: Set<string>, enemy: unknown): void {
  if (enemy == null || typeof enemy !== 'object' || Array.isArray(enemy)) {
    return;
  }
  const e = enemy as CreatureInstance;
  const uid: unknown = e.uid;
  const hp: unknown = e.hp;
  const hostility: unknown = e.hostility;
  if (
    typeof uid === 'string' &&
    uid.length > 0 &&
    Number.isFinite(hp) &&
    (hp as number) > 0 &&
    Number.isFinite(hostility) &&
    (hostility as number) <= 0
  ) {
    set.add(uid);
  }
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
  if (reliefByUid == null || typeof reliefByUid !== 'object') {
    return undefined;
  }
  let rawSize: unknown;
  try {
    rawSize = reliefByUid.size;
  } catch {
    return undefined;
  }
  if (typeof rawSize !== 'number' || !Number.isFinite(rawSize) || rawSize <= 0) {
    return undefined;
  }

  let livingZeroHostilityUids: Set<string> | undefined;
  if (enemies !== undefined && enemies !== null && typeof enemies === 'object') {
    let isArr = false;
    let rawLen: unknown;
    try {
      isArr = Array.isArray(enemies);
      if (isArr) {
        rawLen = enemies.length;
      }
    } catch {
      return undefined;
    }
    if (isArr) {
      if (typeof rawLen !== 'number' || !Number.isInteger(rawLen) || rawLen < 0) {
        return undefined;
      }
      livingZeroHostilityUids = new Set<string>();
      const scanLen = rawLen > MAX_BATTLE_ENEMIES_SCAN ? MAX_BATTLE_ENEMIES_SCAN : rawLen;
      let i = 0;
      try {
        for (; i < scanLen; i += 1) {
          addLivingZeroHostilityUid(livingZeroHostilityUids, enemies[i]);
        }
      } catch {
        for (i += 1; i < scanLen; i += 1) {
          try {
            if (HAS_OWN.call(enemies, i)) {
              addLivingZeroHostilityUid(livingZeroHostilityUids, enemies[i]);
            }
          } catch {
            try {
              if (!Array.isArray(enemies)) {
                break;
              }
            } catch {
              break;
            }
          }
        }
      }
    }
  }

  const keys: string[] = [];
  const valsByUid: Record<string, number> = Object.create(null) as Record<string, number>;
  try {
    if (typeof reliefByUid.entries !== 'function') {
      return undefined;
    }
    let scanned = 0;
    for (const entry of reliefByUid.entries()) {
      if (scanned >= MAX_HOSTILITY_RELIEF_ENTRIES) {
        break;
      }
      scanned += 1;
      if (!Array.isArray(entry)) {
        continue;
      }
      const uid: unknown = entry[0];
      const rawVal: unknown = entry[1];
      if (
        typeof uid !== 'string' ||
        uid.length === 0 ||
        uid !== uid.trim() ||
        isUnsafeRecordKey(uid)
      ) {
        continue;
      }
      if (livingZeroHostilityUids !== undefined && !livingZeroHostilityUids.has(uid)) {
        continue;
      }
      const val = clampNonNegInt(rawVal, MAX_HOSTILITY_RELIEF);
      if (val > 0) {
        if (!HAS_OWN.call(valsByUid, uid)) {
          keys.push(uid);
        }
        valsByUid[uid] = val;
      }
    }
  } catch {
    return undefined;
  }
  if (keys.length === 0) {
    return undefined;
  }
  keys.sort(compareCanonicalObjectKeys);
  const out: Record<string, number> = {};
  for (let i = 0; i < keys.length; i += 1) {
    const uid = keys[i]!;
    out[uid] = valsByUid[uid]!;
  }
  return out;
}
