import type { ContentPack, RelicDef, RelicInstance } from '../types';

export const RELIC_SYNERGY_TAGS = [
  'corrode',
  'ember',
  'echo',
  'seal',
  'bond',
  'breaker',
  'sustain',
  'burst',
] as const;

export type RelicSynergyTag = (typeof RELIC_SYNERGY_TAGS)[number];

export type RelicSynergyTier = 1 | 2;

export interface RelicSynergyTierBonus {
  readonly offenseBp?: number;
  readonly detonateOffenseBp?: number;
  readonly defenseBp?: number;
  readonly echoDamageBp?: number;
  readonly echoRatioDeltaBp?: number;
  readonly selfHpCostDeltaBp?: number;
  readonly pactBonusBp?: number;
  readonly breakWeaknessEnemyStacks?: number;
  readonly onHitHealBp?: number;
  readonly floorHealDeltaBp?: number;
  readonly battleStartShieldActive?: number;
  readonly battleStartChargeParty?: number;
  readonly battleStartHostilityDelta?: number;
}

export interface RelicSynergyTierRule {
  readonly tag: RelicSynergyTag;
  readonly tier: RelicSynergyTier;
  readonly threshold: 2 | 3;
  readonly bonus: RelicSynergyTierBonus;
}

export interface ActiveRelicSynergy {
  readonly tag: RelicSynergyTag;
  readonly count: number;
  readonly activeTier: RelicSynergyTier;
  readonly nextThreshold: 3 | null;
}

export interface RelicSynergyAggregatedBonus {
  readonly offenseBp: number;
  readonly detonateOffenseBp: number;
  readonly defenseBp: number;
  readonly echoDamageBp: number;
  readonly echoRatioDeltaBp: number;
  readonly selfHpCostDeltaBp: number;
  readonly pactBonusBp: number;
  readonly breakWeaknessEnemyStacks: number;
  readonly onHitHealBp: number;
  readonly floorHealDeltaBp: number;
  readonly battleStartShieldActive: number;
  readonly battleStartChargeParty: number;
  readonly battleStartHostilityDelta: number;
}

export interface RelicSynergyEvaluation {
  readonly counts: Readonly<Record<RelicSynergyTag, number>>;
  readonly activeTiers: readonly ActiveRelicSynergy[];
  readonly bonuses: RelicSynergyAggregatedBonus;
}

const MIN_MULT_DELTA_BP = -7500;
const MAX_MULT_DELTA_BP = 20000;
const MIN_ECHO_RATIO_DELTA_BP = -10000;
const MAX_ECHO_RATIO_DELTA_BP = 20000;
const MIN_SELF_HP_COST_DELTA_BP = -7500;
const MAX_SELF_HP_COST_DELTA_BP = 10000;
const MAX_PACT_BONUS_BP = 5000;
const MAX_STATUS_BONUS = 10;
const MAX_HP_BP_OP = 5000;
const MAX_FLOOR_HEAL_DELTA_BP = 5000;
const MAX_FLAT_SHIELD = 10000;
const MAX_FLAT_CHARGE = 10;
const MAX_HOSTILITY_DELTA = 1000;

const RELIC_SYNERGY_TAG_SET: ReadonlySet<string> = new Set<string>(RELIC_SYNERGY_TAGS);

export const RELIC_SYNERGY_TIER_RULES: readonly RelicSynergyTierRule[] = Object.freeze([
  Object.freeze({
    tag: 'corrode',
    tier: 1,
    threshold: 2,
    bonus: Object.freeze({ detonateOffenseBp: 800 }),
  }),
  Object.freeze({
    tag: 'corrode',
    tier: 2,
    threshold: 3,
    bonus: Object.freeze({ detonateOffenseBp: 1500, offenseBp: 400 }),
  }),
  Object.freeze({
    tag: 'ember',
    tier: 1,
    threshold: 2,
    bonus: Object.freeze({ offenseBp: 600, selfHpCostDeltaBp: -1500 }),
  }),
  Object.freeze({
    tag: 'ember',
    tier: 2,
    threshold: 3,
    bonus: Object.freeze({ offenseBp: 1200, selfHpCostDeltaBp: -2500 }),
  }),
  Object.freeze({
    tag: 'echo',
    tier: 1,
    threshold: 2,
    bonus: Object.freeze({ echoDamageBp: 800, battleStartChargeParty: 1 }),
  }),
  Object.freeze({
    tag: 'echo',
    tier: 2,
    threshold: 3,
    bonus: Object.freeze({ echoDamageBp: 1500, echoRatioDeltaBp: 1500, battleStartChargeParty: 1 }),
  }),
  Object.freeze({
    tag: 'seal',
    tier: 1,
    threshold: 2,
    bonus: Object.freeze({ battleStartShieldActive: 5, defenseBp: -500 }),
  }),
  Object.freeze({
    tag: 'seal',
    tier: 2,
    threshold: 3,
    bonus: Object.freeze({ battleStartShieldActive: 10, defenseBp: -1000 }),
  }),
  Object.freeze({
    tag: 'bond',
    tier: 1,
    threshold: 2,
    bonus: Object.freeze({ pactBonusBp: 700 }),
  }),
  Object.freeze({
    tag: 'bond',
    tier: 2,
    threshold: 3,
    bonus: Object.freeze({ pactBonusBp: 1400, battleStartHostilityDelta: -8 }),
  }),
  Object.freeze({
    tag: 'breaker',
    tier: 1,
    threshold: 2,
    bonus: Object.freeze({ breakWeaknessEnemyStacks: 1, offenseBp: 400 }),
  }),
  Object.freeze({
    tag: 'breaker',
    tier: 2,
    threshold: 3,
    bonus: Object.freeze({ breakWeaknessEnemyStacks: 2, offenseBp: 900 }),
  }),
  Object.freeze({
    tag: 'sustain',
    tier: 1,
    threshold: 2,
    bonus: Object.freeze({ floorHealDeltaBp: 800, onHitHealBp: 200 }),
  }),
  Object.freeze({
    tag: 'sustain',
    tier: 2,
    threshold: 3,
    bonus: Object.freeze({ floorHealDeltaBp: 1500, onHitHealBp: 400 }),
  }),
  Object.freeze({
    tag: 'burst',
    tier: 1,
    threshold: 2,
    bonus: Object.freeze({ offenseBp: 700, battleStartChargeParty: 1 }),
  }),
  Object.freeze({
    tag: 'burst',
    tier: 2,
    threshold: 3,
    bonus: Object.freeze({ offenseBp: 1300, battleStartChargeParty: 1, detonateOffenseBp: 500 }),
  }),
]);

const TIER_RULE_BY_TAG_AND_TIER: ReadonlyMap<string, RelicSynergyTierRule> = new Map(
  RELIC_SYNERGY_TIER_RULES.map((rule) => [`${rule.tag}:${String(rule.tier)}`, rule]),
);

export const EMPTY_RELIC_SYNERGY_COUNTS: Readonly<Record<RelicSynergyTag, number>> = Object.freeze({
  corrode: 0,
  ember: 0,
  echo: 0,
  seal: 0,
  bond: 0,
  breaker: 0,
  sustain: 0,
  burst: 0,
});

export const EMPTY_RELIC_SYNERGY_BONUSES: RelicSynergyAggregatedBonus = Object.freeze({
  offenseBp: 0,
  detonateOffenseBp: 0,
  defenseBp: 0,
  echoDamageBp: 0,
  echoRatioDeltaBp: 0,
  selfHpCostDeltaBp: 0,
  pactBonusBp: 0,
  breakWeaknessEnemyStacks: 0,
  onHitHealBp: 0,
  floorHealDeltaBp: 0,
  battleStartShieldActive: 0,
  battleStartChargeParty: 0,
  battleStartHostilityDelta: 0,
});

export const EMPTY_RELIC_SYNERGY_EVALUATION: RelicSynergyEvaluation = Object.freeze({
  counts: EMPTY_RELIC_SYNERGY_COUNTS,
  activeTiers: Object.freeze([]),
  bonuses: EMPTY_RELIC_SYNERGY_BONUSES,
});

function clampInt(value: number, min: number, max: number, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    const safeFallback = fallback < min ? min : fallback > max ? max : fallback;
    return safeFallback === 0 ? 0 : safeFallback;
  }
  const floored = Math.floor(value);
  const clamped = floored < min ? min : floored > max ? max : floored;
  return clamped === 0 ? 0 : clamped;
}

function isRelicSynergyTag(tag: string): tag is RelicSynergyTag {
  return RELIC_SYNERGY_TAG_SET.has(tag);
}

/**
 * Pure, deterministic evaluation of relic tag resonance tiers (2-piece and 3-piece)
 * from unique active `RelicInstance` entries resolved strictly against `content.relics`.
 */
export function evaluateRelicSynergies(
  relics: readonly RelicInstance[],
  content?: ContentPack,
): RelicSynergyEvaluation {
  if (
    !Array.isArray(relics) ||
    relics.length === 0 ||
    content === undefined ||
    !Array.isArray(content.relics) ||
    content.relics.length === 0
  ) {
    return EMPTY_RELIC_SYNERGY_EVALUATION;
  }

  const defsById = new Map<string, RelicDef>();
  for (const def of content.relics) {
    if (
      def !== undefined &&
      def !== null &&
      typeof def.id === 'string' &&
      def.id.length > 0 &&
      !defsById.has(def.id)
    ) {
      defsById.set(def.id, def);
    }
  }
  if (defsById.size === 0) {
    return EMPTY_RELIC_SYNERGY_EVALUATION;
  }

  const counts: Record<RelicSynergyTag, number> = {
    corrode: 0,
    ember: 0,
    echo: 0,
    seal: 0,
    bond: 0,
    breaker: 0,
    sustain: 0,
    burst: 0,
  };

  const seenRelicIds = new Set<string>();
  for (const relic of relics) {
    if (
      relic === undefined ||
      relic === null ||
      relic.active !== true ||
      typeof relic.id !== 'string' ||
      relic.id.length === 0
    ) {
      continue;
    }
    if (seenRelicIds.has(relic.id)) {
      continue;
    }
    seenRelicIds.add(relic.id);

    const def = defsById.get(relic.id);
    if (def === undefined || !Array.isArray(def.synergyTags) || def.synergyTags.length === 0) {
      continue;
    }

    const seenTagsOnRelic = new Set<RelicSynergyTag>();
    for (const rawTag of def.synergyTags) {
      if (typeof rawTag !== 'string' || !isRelicSynergyTag(rawTag) || seenTagsOnRelic.has(rawTag)) {
        continue;
      }
      seenTagsOnRelic.add(rawTag);
      counts[rawTag] += 1;
    }
  }

  const activeTiers: ActiveRelicSynergy[] = [];
  let offenseBp = 0;
  let detonateOffenseBp = 0;
  let defenseBp = 0;
  let echoDamageBp = 0;
  let echoRatioDeltaBp = 0;
  let selfHpCostDeltaBp = 0;
  let pactBonusBp = 0;
  let breakWeaknessEnemyStacks = 0;
  let onHitHealBp = 0;
  let floorHealDeltaBp = 0;
  let battleStartShieldActive = 0;
  let battleStartChargeParty = 0;
  let battleStartHostilityDelta = 0;

  for (const tag of RELIC_SYNERGY_TAGS) {
    const count = counts[tag];
    if (count < 2) {
      continue;
    }
    const activeTier: RelicSynergyTier = count >= 3 ? 2 : 1;
    activeTiers.push({
      tag,
      count,
      activeTier,
      nextThreshold: activeTier === 1 ? 3 : null,
    });
    const rule = TIER_RULE_BY_TAG_AND_TIER.get(`${tag}:${String(activeTier)}`);
    if (rule === undefined) {
      continue;
    }
    const b = rule.bonus;
    if (b.offenseBp !== undefined) offenseBp += b.offenseBp;
    if (b.detonateOffenseBp !== undefined) detonateOffenseBp += b.detonateOffenseBp;
    if (b.defenseBp !== undefined) defenseBp += b.defenseBp;
    if (b.echoDamageBp !== undefined) echoDamageBp += b.echoDamageBp;
    if (b.echoRatioDeltaBp !== undefined) echoRatioDeltaBp += b.echoRatioDeltaBp;
    if (b.selfHpCostDeltaBp !== undefined) selfHpCostDeltaBp += b.selfHpCostDeltaBp;
    if (b.pactBonusBp !== undefined) pactBonusBp += b.pactBonusBp;
    if (b.breakWeaknessEnemyStacks !== undefined) {
      breakWeaknessEnemyStacks += b.breakWeaknessEnemyStacks;
    }
    if (b.onHitHealBp !== undefined) onHitHealBp += b.onHitHealBp;
    if (b.floorHealDeltaBp !== undefined) floorHealDeltaBp += b.floorHealDeltaBp;
    if (b.battleStartShieldActive !== undefined) {
      battleStartShieldActive += b.battleStartShieldActive;
    }
    if (b.battleStartChargeParty !== undefined) {
      battleStartChargeParty += b.battleStartChargeParty;
    }
    if (b.battleStartHostilityDelta !== undefined) {
      battleStartHostilityDelta += b.battleStartHostilityDelta;
    }
  }

  if (activeTiers.length === 0) {
    return {
      counts,
      activeTiers: [],
      bonuses: EMPTY_RELIC_SYNERGY_BONUSES,
    };
  }

  return {
    counts,
    activeTiers,
    bonuses: {
      offenseBp: clampInt(offenseBp, MIN_MULT_DELTA_BP, MAX_MULT_DELTA_BP),
      detonateOffenseBp: clampInt(detonateOffenseBp, MIN_MULT_DELTA_BP, MAX_MULT_DELTA_BP),
      defenseBp: clampInt(defenseBp, MIN_MULT_DELTA_BP, MAX_MULT_DELTA_BP),
      echoDamageBp: clampInt(echoDamageBp, MIN_MULT_DELTA_BP, MAX_MULT_DELTA_BP),
      echoRatioDeltaBp: clampInt(echoRatioDeltaBp, MIN_ECHO_RATIO_DELTA_BP, MAX_ECHO_RATIO_DELTA_BP),
      selfHpCostDeltaBp: clampInt(
        selfHpCostDeltaBp,
        MIN_SELF_HP_COST_DELTA_BP,
        MAX_SELF_HP_COST_DELTA_BP,
      ),
      pactBonusBp: clampInt(pactBonusBp, -MAX_PACT_BONUS_BP, MAX_PACT_BONUS_BP),
      breakWeaknessEnemyStacks: clampInt(breakWeaknessEnemyStacks, 0, MAX_STATUS_BONUS),
      onHitHealBp: clampInt(onHitHealBp, 0, MAX_HP_BP_OP),
      floorHealDeltaBp: clampInt(
        floorHealDeltaBp,
        -MAX_FLOOR_HEAL_DELTA_BP,
        MAX_FLOOR_HEAL_DELTA_BP,
      ),
      battleStartShieldActive: clampInt(battleStartShieldActive, 0, MAX_FLAT_SHIELD),
      battleStartChargeParty: clampInt(battleStartChargeParty, 0, MAX_FLAT_CHARGE),
      battleStartHostilityDelta: clampInt(
        battleStartHostilityDelta,
        -MAX_HOSTILITY_DELTA,
        MAX_HOSTILITY_DELTA,
      ),
    },
  };
}
