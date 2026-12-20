/**
 * Pure read-only skill presentation catalog & simulation event skill resolver
 * for Nightcodex (夜谱) combat VFX choreography.
 *
 * Redlines:
 * - Presentation metadata ONLY: ZERO gameplay math, ZERO simulation mutations.
 * - Imports ONLY TypeScript types from `../sim/index` and `./palette`.
 * - Deterministic classification purely from `SkillDef` metadata.
 */

import type { SimEvent, SkillDef } from '../sim/index';
import type { ElementId } from './palette';

export type SkillVisualTier = 'light' | 'heavy' | 'ultimate';

export interface SkillVfxProfile {
  readonly skillId: string;
  readonly element: ElementId;
  readonly tier: SkillVisualTier;
  readonly isAoe: boolean;
  readonly isDetonate: boolean;
  readonly isMultiHit: boolean;
  readonly piercesShield: boolean;
}

const SIM_BATTLE_EVENT_ID_RE = /^sim_\d+_(\d+)$/;
const MAX_SKILL_EFFECTS_SCAN = 64;
const MAX_SKILL_CATALOG_SCAN = 2048;
const MAX_SIM_EVENTS_SCAN = 512;

const DEFAULT_SKILL_VFX_PROFILE: SkillVfxProfile = Object.freeze({
  skillId: '',
  element: 'metal',
  tier: 'light',
  isAoe: false,
  isDetonate: false,
  isMultiHit: false,
  piercesShield: false,
});

function isSafeArray(value: unknown): value is readonly unknown[] {
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
}

function isSafeNonArrayObject(value: unknown): value is Record<string, unknown> {
  if (value == null || typeof value !== 'object') {
    return false;
  }
  try {
    return !Array.isArray(value);
  } catch {
    return false;
  }
}

function safeReadProp(obj: Record<string, unknown>, key: string): unknown {
  try {
    return obj[key];
  } catch {
    return undefined;
  }
}

function safeBoundedArrayLength(arr: unknown, cap: number): number {
  if (!isSafeArray(arr)) {
    return -1;
  }
  let rawLen: unknown;
  try {
    rawLen = arr.length;
  } catch {
    return -1;
  }
  if (typeof rawLen !== 'number' || !Number.isFinite(rawLen) || rawLen <= 0) {
    return 0;
  }
  const intLen = Math.floor(rawLen);
  return intLen > cap ? cap : intLen;
}

function normalizeSkillElement(element: unknown): ElementId {
  switch (element) {
    case 'metal':
    case 'wood':
    case 'water':
    case 'fire':
    case 'earth':
      return element;
    default:
      return 'metal';
  }
}

function classifySafeSkillObject(
  skill: Record<string, unknown>,
  preReadId?: string,
): SkillVfxProfile {
  const rawEffects = safeReadProp(skill, 'effects');
  const target = safeReadProp(skill, 'target');
  const isAoe = target === 'enemy_all' || target === 'ally_all';

  let isDetonate = false;
  let isOffensiveDetonate = false;
  let isMultiHit = false;
  let piercesShield = false;
  let hasDamageEffect = false;
  let maxStripPower = 0;
  let maxSingleHitDamage = 0;

  const effectsScanLen = safeBoundedArrayLength(rawEffects, MAX_SKILL_EFFECTS_SCAN);
  if (effectsScanLen > 0) {
    const effects = rawEffects as readonly unknown[];
    for (let i = 0; i < effectsScanLen; i += 1) {
      let hasOwn = false;
      try {
        hasOwn = Object.prototype.hasOwnProperty.call(effects, i);
      } catch {
        break;
      }
      if (!hasOwn) {
        continue;
      }
      let rawEff: unknown;
      try {
        rawEff = effects[i];
      } catch {
        continue;
      }
      if (!isSafeNonArrayObject(rawEff)) {
        continue;
      }
      const kind = safeReadProp(rawEff, 'kind');
      if (kind === 'detonate_status') {
        isDetonate = true;
        if (!isOffensiveDetonate && safeReadProp(rawEff, 'bonusEffect') !== 'shield') {
          isOffensiveDetonate = true;
        }
      } else if (kind === 'damage') {
        hasDamageEffect = true;
        const rawHits = safeReadProp(rawEff, 'hits');
        const hits = typeof rawHits === 'number' && Number.isFinite(rawHits) ? rawHits : 1;
        if (hits > 1) {
          isMultiHit = true;
        } else {
          const effPower = safeReadProp(rawEff, 'power');
          if (
            typeof effPower === 'number' &&
            Number.isFinite(effPower) &&
            effPower > maxSingleHitDamage
          ) {
            maxSingleHitDamage = effPower;
          }
        }
        if (!piercesShield && safeReadProp(rawEff, 'pierceShield') === true) {
          piercesShield = true;
        }
      } else if (kind === 'strip_shield') {
        const effPower = safeReadProp(rawEff, 'power');
        if (typeof effPower === 'number' && Number.isFinite(effPower) && effPower > maxStripPower) {
          maxStripPower = effPower;
        }
      }
    }
  }

  const rawCost = safeReadProp(skill, 'cost');
  let costType: unknown = 'none';
  let costAmount = 0;
  if (isSafeNonArrayObject(rawCost)) {
    const readType = safeReadProp(rawCost, 'type');
    costType = readType ?? 'none';
    const readAmount = safeReadProp(rawCost, 'amount');
    costAmount = typeof readAmount === 'number' && Number.isFinite(readAmount) ? readAmount : 0;
  }

  const rawPower = safeReadProp(skill, 'power');
  const power = typeof rawPower === 'number' && Number.isFinite(rawPower) ? rawPower : 0;
  const effect = safeReadProp(skill, 'effect');
  const trigger = safeReadProp(skill, 'trigger');
  const isOffensive =
    effect === 'damage' ||
    effect === 'strip_shield' ||
    hasDamageEffect ||
    isOffensiveDetonate;
  const isHeavyStripCleave =
    effect === 'strip_shield' &&
    !isAoe &&
    !isMultiHit &&
    maxStripPower >= 14 &&
    maxSingleHitDamage >= 13;

  let tier: SkillVisualTier;
  if (trigger !== 'active') {
    tier = 'light';
  } else if (
    isOffensive &&
    (isOffensiveDetonate ||
      (costType === 'charge' && costAmount >= 2) ||
      costType === 'stacks' ||
      (target === 'enemy_all' &&
        costType !== 'none' &&
        (costType === 'cooldown' || (costType === 'charge' && costAmount >= 2) || power >= 160)) ||
      power >= 200)
  ) {
    tier = 'ultimate';
  } else if (
    (costType === 'charge' && costAmount >= 1) ||
    costType === 'stacks' ||
    costType === 'hp_pct' ||
    costType === 'cooldown' ||
    power >= 145 ||
    (effect === 'strip_shield' && (costType !== 'none' || power >= 145 || isHeavyStripCleave))
  ) {
    tier = 'heavy';
  } else {
    tier = 'light';
  }

  const skillId =
    preReadId !== undefined
      ? preReadId
      : (() => {
          const rawId = safeReadProp(skill, 'id');
          return typeof rawId === 'string' ? rawId : '';
        })();

  return {
    skillId,
    element: normalizeSkillElement(safeReadProp(skill, 'element')),
    tier,
    isAoe,
    isDetonate,
    isMultiHit,
    piercesShield,
  };
}

/**
 * Classifies a `SkillDef` into its deterministic visual intensity tier and
 * presentation flags without altering or evaluating any gameplay formulas.
 */
export function classifySkillVfxProfile(skill: SkillDef): SkillVfxProfile {
  if (!isSafeNonArrayObject(skill)) {
    return DEFAULT_SKILL_VFX_PROFILE;
  }
  return classifySafeSkillObject(skill);
}

/**
 * Builds an immutable lookup map from `skillId` to `SkillVfxProfile`.
 */
export function buildSkillVfxCatalog(
  skills: readonly SkillDef[],
): ReadonlyMap<string, SkillVfxProfile> {
  const catalog = new Map<string, SkillVfxProfile>();
  const scanLen = safeBoundedArrayLength(skills, MAX_SKILL_CATALOG_SCAN);
  if (scanLen <= 0) {
    return catalog;
  }
  for (let i = 0; i < scanLen; i += 1) {
    let hasOwn = false;
    try {
      hasOwn = Object.prototype.hasOwnProperty.call(skills, i);
    } catch {
      break;
    }
    if (!hasOwn) {
      continue;
    }
    let skill: unknown;
    try {
      skill = skills[i];
    } catch {
      continue;
    }
    if (!isSafeNonArrayObject(skill)) {
      continue;
    }
    const id = safeReadProp(skill, 'id');
    if (typeof id !== 'string' || id.length === 0) {
      continue;
    }
    catalog.set(id, classifySafeSkillObject(skill, id));
  }
  return catalog;
}

/**
 * Resolves the numeric `SimEvent` array index for a `liveAdapter`-projected
 * `BattleEventView.id` (`sim_${tick}_${index}`). Returns `-1` safely for non-sim IDs,
 * malformed inputs, or out-of-bounds indices.
 */
export function resolveSimEventIndex(
  battleEventId: string,
  lastEvents: readonly SimEvent[],
): number {
  if (typeof battleEventId !== 'string') {
    return -1;
  }
  const scanLen = safeBoundedArrayLength(lastEvents, MAX_SIM_EVENTS_SCAN);
  if (scanLen <= 0) {
    return -1;
  }
  const match = SIM_BATTLE_EVENT_ID_RE.exec(battleEventId);
  if (match === null || match[1] === undefined) {
    return -1;
  }
  const index = Number.parseInt(match[1], 10);
  if (!Number.isSafeInteger(index) || index < 0 || index >= scanLen) {
    return -1;
  }
  try {
    if (!Object.prototype.hasOwnProperty.call(lastEvents, index)) {
      return -1;
    }
  } catch {
    return -1;
  }
  return index;
}

function resolveSafeSimEventAt(
  battleEventId: string,
  lastEvents: readonly SimEvent[],
  preResolvedIndex?: number,
): Record<string, unknown> | null {
  let index: number;
  if (preResolvedIndex !== undefined) {
    const scanLen = safeBoundedArrayLength(lastEvents, MAX_SIM_EVENTS_SCAN);
    if (
      scanLen <= 0 ||
      typeof preResolvedIndex !== 'number' ||
      !Number.isSafeInteger(preResolvedIndex) ||
      preResolvedIndex < 0 ||
      preResolvedIndex >= scanLen
    ) {
      return null;
    }
    index = preResolvedIndex;
  } else {
    index = resolveSimEventIndex(battleEventId, lastEvents);
    if (index < 0) {
      return null;
    }
  }
  let ev: unknown;
  try {
    if (!Object.prototype.hasOwnProperty.call(lastEvents, index)) {
      return null;
    }
    ev = lastEvents[index];
  } catch {
    return null;
  }
  return isSafeNonArrayObject(ev) ? ev : null;
}

/**
 * Resolves the originating `skillId` for a `liveAdapter`-projected `BattleEventView.id`
 * (`sim_${tick}_${index}`) by inspecting `lastEvents[index]`.
 * Returns `null` safely for non-sim IDs, out-of-bounds indices, or non-attack events.
 */
export function resolveSimEventSkillId(
  battleEventId: string,
  lastEvents: readonly SimEvent[],
  preResolvedIndex?: number,
): string | null {
  const ev = resolveSafeSimEventAt(battleEventId, lastEvents, preResolvedIndex);
  if (ev === null) {
    return null;
  }
  const evType = safeReadProp(ev, 'type');
  if (evType === 'attack_resolved' || evType === 'attack_missed') {
    const skillId = safeReadProp(ev, 'skillId');
    if (typeof skillId !== 'string') {
      return null;
    }
    const trimmed = skillId.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  return null;
}

/**
 * Resolves the positive integer `blockedByShield` absorbed by a defender's shield
 * for a `liveAdapter`-projected `BattleEventView.id` (`sim_${tick}_${index}`).
 * Returns `0` safely for non-sim IDs, out-of-bounds indices, or non-damage events.
 */
export function resolveSimEventBlockedByShield(
  battleEventId: string,
  lastEvents: readonly SimEvent[],
  preResolvedIndex?: number,
): number {
  const ev = resolveSafeSimEventAt(battleEventId, lastEvents, preResolvedIndex);
  if (ev === null) {
    return 0;
  }
  const evType = safeReadProp(ev, 'type');
  if (evType === 'attack_resolved' || evType === 'status_damage') {
    const blocked = safeReadProp(ev, 'blockedByShield');
    if (typeof blocked === 'number' && Number.isFinite(blocked) && blocked > 0) {
      return Math.floor(blocked);
    }
  }
  return 0;
}
