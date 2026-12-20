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
  if (aIdx !== -1) return bIdx !== -1 ? aIdx - bIdx : -1;
  if (bIdx !== -1) return 1;
  return a === b ? 0 : a < b ? -1 : 1;
}

function isValidReliefUid(key: unknown): key is string {
  return (
    typeof key === 'string' &&
    key.length > 0 &&
    key === key.trim() &&
    key !== '__proto__' &&
    key !== 'constructor' &&
    key !== 'prototype'
  );
}

function clampNonNegInt(value: unknown, max: number): number {
  if (!Number.isFinite(value) || (value as number) <= 0) {
    return 0;
  }
  const floored = Math.floor(value as number);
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
    if (Array.isArray(raw)) return map;
    keys = Object.keys(raw);
  } catch {
    return map;
  }
  const scanLen =
    keys.length > MAX_HOSTILITY_RELIEF_ENTRIES ? MAX_HOSTILITY_RELIEF_ENTRIES : keys.length;
  for (let i = 0; i < scanLen; i += 1) {
    const key = keys[i]!;
    if (!isValidReliefUid(key)) continue;
    try {
      const val = clampNonNegInt(raw[key], MAX_HOSTILITY_RELIEF);
      if (val > 0) map.set(key, val);
    } catch {
      // skip throwing getter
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
  let rawHostility: unknown;
  let rawUid: unknown;
  try {
    if (Array.isArray(enemy)) return enemy;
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
  const safeUid = isValidReliefUid(rawUid) ? rawUid : '';
  if (reliefByUid != null && typeof reliefByUid === 'object' && safeUid.length > 0) {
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
    }
  }

  if (delta < 0) {
    const reduction = clampNonNegInt(-delta, MAX_HOSTILITY_RELIEF);
    if (reduction <= 0) return enemy;
    if (safeHostility >= reduction) {
      return withUpdatedHostility(enemy, rawHostility, safeHostility - reduction);
    }
    const updated = withUpdatedHostility(enemy, rawHostility, 0);
    if (canTrackRelief && (updated !== enemy || Object.is(rawHostility, 0))) {
      const nextRelief = Math.min(MAX_HOSTILITY_RELIEF, existingRelief + (reduction - safeHostility));
      if (nextRelief > 0) {
        try {
          reliefByUid!.set(safeUid, nextRelief);
        } catch {
          // ignore hostile relief map
        }
      }
    }
    return updated;
  }

  const gain = clampNonNegInt(delta, safeMaxHostility);
  if (gain <= 0) return enemy;
  if (existingRelief > 0 && canTrackRelief) {
    const absorbed = Math.min(existingRelief, gain);
    const remainingRelief = existingRelief - absorbed;
    const netGain = gain - absorbed;
    const targetHostility =
      netGain <= 0 ? safeHostility : Math.min(safeMaxHostility, safeHostility + netGain);
    const normalized = targetHostility === 0 ? 0 : targetHostility;
    const updated = withUpdatedHostility(enemy, rawHostility, normalized);
    if (updated !== enemy || Object.is(rawHostility, normalized)) {
      try {
        if (remainingRelief > 0) reliefByUid!.set(safeUid, remainingRelief);
        else reliefByUid!.delete(safeUid);
      } catch {
        // ignore hostile relief map
      }
    }
    return updated;
  }

  return withUpdatedHostility(enemy, rawHostility, Math.min(safeMaxHostility, safeHostility + gain));
}

function addLivingZeroHostilityUid(set: Set<string>, enemy: unknown): void {
  if (enemy == null || typeof enemy !== 'object' || Array.isArray(enemy)) return;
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
  if (reliefByUid == null || typeof reliefByUid !== 'object') return undefined;
  let rawSize: unknown;
  try {
    rawSize = reliefByUid.size;
  } catch {
    return undefined;
  }
  if (!Number.isFinite(rawSize) || (rawSize as number) <= 0) return undefined;

  let livingZeroHostilityUids: Set<string> | undefined;
  if (enemies != null && typeof enemies === 'object') {
    let isArr = false;
    let rawLen: unknown;
    try {
      isArr = Array.isArray(enemies);
      if (isArr) rawLen = enemies.length;
    } catch {
      return undefined;
    }
    if (isArr) {
      if (!Number.isInteger(rawLen) || (rawLen as number) < 0) return undefined;
      livingZeroHostilityUids = new Set<string>();
      const scanLen =
        (rawLen as number) > MAX_BATTLE_ENEMIES_SCAN ? MAX_BATTLE_ENEMIES_SCAN : (rawLen as number);
      for (let i = 0; i < scanLen; i += 1) {
        try {
          addLivingZeroHostilityUid(livingZeroHostilityUids, enemies[i]);
        } catch {
          try {
            if (!Array.isArray(enemies)) break;
          } catch {
            break;
          }
        }
      }
    }
  }

  const keys: string[] = [];
  const valsByUid: Record<string, number> = Object.create(null) as Record<string, number>;
  try {
    if (typeof reliefByUid.entries !== 'function') return undefined;
    let scanned = 0;
    for (const entry of reliefByUid.entries()) {
      if (scanned >= MAX_HOSTILITY_RELIEF_ENTRIES) break;
      scanned += 1;
      if (!Array.isArray(entry)) continue;
      const uid: unknown = entry[0];
      if (!isValidReliefUid(uid)) continue;
      if (livingZeroHostilityUids !== undefined && !livingZeroHostilityUids.has(uid)) continue;
      const val = clampNonNegInt(entry[1], MAX_HOSTILITY_RELIEF);
      if (val > 0) {
        if (!HAS_OWN.call(valsByUid, uid)) keys.push(uid);
        valsByUid[uid] = val;
      }
    }
  } catch {
    return undefined;
  }
  if (keys.length === 0) return undefined;
  keys.sort(compareCanonicalObjectKeys);
  const out: Record<string, number> = {};
  for (let i = 0; i < keys.length; i += 1) {
    const uid = keys[i]!;
    out[uid] = valsByUid[uid]!;
  }
  return out;
}
