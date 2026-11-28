export {
  BACK_ROW_DAMAGE_BP,
  FRONT_ROW_DAMAGE_BP,
  WUXING_ADVANTAGE_BP,
  WUXING_DISADVANTAGE_BP,
  WUXING_NEUTRAL_BP,
  resolveWuXingRelation,
  rowDamageWeightBp,
  wuxingMultiplierBp,
} from './wuxing';

export {
  DEFAULT_MAX_CHARGE,
  DEFAULT_MAX_PACT_ATTEMPTS,
  MAX_WEAKNESS_STACKS,
  buildEnemyIntents,
  calculateAttackDamage,
  computePactFactors,
  createEnemyCreature,
  createInitialBattleState,
  handleAttemptPact,
  handleBattleSwitch,
  handleUseSkill,
  resolveFallbackSpeciesProfile,
  syncPartyRows,
  type DamageCalculation,
  type FallbackSpeciesProfile,
} from './combat';
