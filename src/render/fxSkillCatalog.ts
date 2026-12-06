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

const DEFAULT_SKILL_VFX_PROFILE: SkillVfxProfile = Object.freeze({
  skillId: '',
  element: 'metal',
  tier: 'light',
  isAoe: false,
  isDetonate: false,
  isMultiHit: false,
  piercesShield: false,
});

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

/**
 * Classifies a `SkillDef` into its deterministic visual intensity tier and
 * presentation flags without altering or evaluating any gameplay formulas.
 */
export function classifySkillVfxProfile(skill: SkillDef): SkillVfxProfile {
  if (skill == null || typeof skill !== 'object' || Array.isArray(skill)) {
    return DEFAULT_SKILL_VFX_PROFILE;
  }
  const effects = Array.isArray(skill.effects) ? skill.effects : undefined;
  const isAoe = skill.target === 'enemy_all' || skill.target === 'ally_all';
  const isDetonate =
    effects?.some(
      (e) => e !== undefined && e !== null && typeof e === 'object' && e.kind === 'detonate_status',
    ) ?? false;
  const isOffensiveDetonate =
    effects?.some(
      (e) =>
        e !== undefined &&
        e !== null &&
        typeof e === 'object' &&
        e.kind === 'detonate_status' &&
        e.bonusEffect !== 'shield',
    ) ?? false;
  const isMultiHit =
    effects?.some(
      (e) =>
        e !== undefined &&
        e !== null &&
        typeof e === 'object' &&
        e.kind === 'damage' &&
        (typeof e.hits === 'number' && Number.isFinite(e.hits) ? e.hits : 1) > 1,
    ) ?? false;
  const piercesShield =
    effects?.some(
      (e) =>
        e !== undefined &&
        e !== null &&
        typeof e === 'object' &&
        e.kind === 'damage' &&
        e.pierceShield === true,
    ) ?? false;
  const hasDamageEffect =
    effects?.some(
      (e) => e !== undefined && e !== null && typeof e === 'object' && e.kind === 'damage',
    ) ?? false;

  let maxStripPower = 0;
  let maxSingleHitDamage = 0;
  if (effects !== undefined) {
    for (let i = 0; i < effects.length; i += 1) {
      const e = effects[i];
      if (e === undefined || e === null || typeof e !== 'object') {
        continue;
      }
      if (e.kind === 'strip_shield' && Number.isFinite(e.power) && e.power > maxStripPower) {
        maxStripPower = e.power;
      } else if (
        e.kind === 'damage' &&
        (typeof e.hits === 'number' && Number.isFinite(e.hits) ? e.hits : 1) <= 1 &&
        Number.isFinite(e.power) &&
        e.power > maxSingleHitDamage
      ) {
        maxSingleHitDamage = e.power;
      }
    }
  }

  const costType = skill.cost?.type ?? 'none';
  const costAmount = Number.isFinite(skill.cost?.amount) ? skill.cost.amount : 0;
  const power = Number.isFinite(skill.power) ? skill.power : 0;
  const isOffensive =
    skill.effect === 'damage' ||
    skill.effect === 'strip_shield' ||
    hasDamageEffect ||
    isOffensiveDetonate;
  const isHeavyStripCleave =
    skill.effect === 'strip_shield' &&
    !isAoe &&
    !isMultiHit &&
    maxStripPower >= 14 &&
    maxSingleHitDamage >= 13;

  let tier: SkillVisualTier;
  if (skill.trigger !== 'active') {
    tier = 'light';
  } else if (
    isOffensive &&
    (isOffensiveDetonate ||
      (costType === 'charge' && costAmount >= 2) ||
      costType === 'stacks' ||
      (skill.target === 'enemy_all' &&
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
    (skill.effect === 'strip_shield' && (costType !== 'none' || power >= 145 || isHeavyStripCleave))
  ) {
    tier = 'heavy';
  } else {
    tier = 'light';
  }

  return {
    skillId: typeof skill.id === 'string' ? skill.id : '',
    element: normalizeSkillElement(skill.element),
    tier,
    isAoe,
    isDetonate,
    isMultiHit,
    piercesShield,
  };
}

/**
 * Builds an immutable lookup map from `skillId` to `SkillVfxProfile`.
 */
export function buildSkillVfxCatalog(
  skills: readonly SkillDef[],
): ReadonlyMap<string, SkillVfxProfile> {
  const catalog = new Map<string, SkillVfxProfile>();
  if (!Array.isArray(skills)) {
    return catalog;
  }
  for (let i = 0; i < skills.length; i += 1) {
    const skill = skills[i];
    if (skill === undefined || skill === null || typeof skill.id !== 'string' || skill.id.length === 0) {
      continue;
    }
    catalog.set(skill.id, classifySkillVfxProfile(skill));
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
  if (typeof battleEventId !== 'string' || !Array.isArray(lastEvents) || lastEvents.length === 0) {
    return -1;
  }
  const match = SIM_BATTLE_EVENT_ID_RE.exec(battleEventId);
  if (match === null || match[1] === undefined) {
    return -1;
  }
  const index = Number.parseInt(match[1], 10);
  if (!Number.isSafeInteger(index) || index < 0 || index >= lastEvents.length) {
    return -1;
  }
  return index;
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
  const index =
    preResolvedIndex !== undefined
      ? Number.isSafeInteger(preResolvedIndex) &&
        Array.isArray(lastEvents) &&
        preResolvedIndex >= 0 &&
        preResolvedIndex < lastEvents.length
        ? preResolvedIndex
        : -1
      : resolveSimEventIndex(battleEventId, lastEvents);
  if (index < 0) {
    return null;
  }
  const ev = lastEvents[index];
  if (ev === undefined || ev === null || typeof ev !== 'object') {
    return null;
  }
  if (ev.type === 'attack_resolved' || ev.type === 'attack_missed') {
    if (typeof ev.skillId !== 'string') {
      return null;
    }
    const trimmed = ev.skillId.trim();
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
  const index =
    preResolvedIndex !== undefined
      ? Number.isSafeInteger(preResolvedIndex) &&
        Array.isArray(lastEvents) &&
        preResolvedIndex >= 0 &&
        preResolvedIndex < lastEvents.length
        ? preResolvedIndex
        : -1
      : resolveSimEventIndex(battleEventId, lastEvents);
  if (index < 0) {
    return 0;
  }
  const ev = lastEvents[index];
  if (ev === undefined || ev === null || typeof ev !== 'object') {
    return 0;
  }
  if (ev.type === 'attack_resolved' || ev.type === 'status_damage') {
    const blocked = ev.blockedByShield;
    if (typeof blocked === 'number' && Number.isFinite(blocked) && blocked > 0) {
      return Math.floor(blocked);
    }
  }
  return 0;
}
