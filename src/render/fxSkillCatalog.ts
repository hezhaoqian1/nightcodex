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

/**
 * Classifies a `SkillDef` into its deterministic visual intensity tier and
 * presentation flags without altering or evaluating any gameplay formulas.
 */
export function classifySkillVfxProfile(skill: SkillDef): SkillVfxProfile {
  const effects = Array.isArray(skill.effects) ? skill.effects : undefined;
  const isAoe = skill.target === 'enemy_all' || skill.target === 'ally_all';
  const isDetonate =
    effects?.some((e) => e !== undefined && e !== null && e.kind === 'detonate_status') ?? false;
  const isMultiHit =
    effects?.some(
      (e) => e !== undefined && e !== null && e.kind === 'damage' && (e.hits ?? 1) > 1,
    ) ?? false;
  const piercesShield =
    effects?.some(
      (e) => e !== undefined && e !== null && e.kind === 'damage' && e.pierceShield === true,
    ) ?? false;

  const costType = skill.cost?.type ?? 'none';
  const costAmount = Number.isFinite(skill.cost?.amount) ? skill.cost.amount : 0;
  const power = Number.isFinite(skill.power) ? skill.power : 0;

  let tier: SkillVisualTier;
  if (
    isDetonate ||
    (costType === 'charge' && costAmount >= 2) ||
    costType === 'stacks' ||
    (isAoe && costType !== 'none') ||
    power >= 200
  ) {
    tier = 'ultimate';
  } else if (
    (costType === 'charge' && costAmount === 1) ||
    costType === 'hp_pct' ||
    costType === 'cooldown' ||
    power >= 145 ||
    skill.effect === 'strip_shield'
  ) {
    tier = 'heavy';
  } else {
    tier = 'light';
  }

  return {
    skillId: skill.id,
    element: skill.element,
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
 * Resolves the originating `skillId` for a `liveAdapter`-projected `BattleEventView.id`
 * (`sim_${tick}_${index}`) by inspecting `lastEvents[index]`.
 * Returns `null` safely for non-sim IDs, out-of-bounds indices, or non-attack events.
 */
export function resolveSimEventSkillId(
  battleEventId: string,
  lastEvents: readonly SimEvent[],
): string | null {
  if (typeof battleEventId !== 'string' || !Array.isArray(lastEvents) || lastEvents.length === 0) {
    return null;
  }
  const match = SIM_BATTLE_EVENT_ID_RE.exec(battleEventId);
  if (match === null || match[1] === undefined) {
    return null;
  }
  const index = Number.parseInt(match[1], 10);
  if (!Number.isSafeInteger(index) || index < 0 || index >= lastEvents.length) {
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
