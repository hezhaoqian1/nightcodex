export type {
  BossArchetypeId,
  BossBattleState,
  BossChargeState,
  BossInterruptKind,
  BossSimEvent,
} from './types';

export {
  BOSS_ARCHETYPE_REGISTRY,
  getBossArchetypeSpec,
  resolveBossArchetype,
  type BossArchetypeSpec,
  type BossPhaseChargeSpec,
  type BossPhaseTransitionSpec,
  type BossSummonSpec,
} from './registry';

export {
  advanceBossTurnEnd,
  applyBossPhaseTransitionIfNeeded,
  clampBossHpToNextThreshold,
  clearBossChargeIfDefeated,
  createInitialBossBattleState,
  evaluateBossChargeInterrupt,
  getBossHpFloor,
  getNextBossPhaseThresholdHp,
  isBossPhaseLockedForPact,
  isBossReleasingUltimateThisTurn,
  resolveBossUltimateExecution,
  type AdvanceBossTurnEndParams,
  type AdvanceBossTurnEndResult,
  type ApplyBossPhaseTransitionParams,
  type ApplyBossPhaseTransitionResult,
  type BossHpFloor,
  type BossTurnEndSimEvent,
  type BossUltimateSimEvent,
  type ClampBossHpResult,
  type EvaluateBossChargeInterruptParams,
  type EvaluateBossChargeInterruptResult,
  type ResolveBossUltimateParams,
  type ResolveBossUltimateResult,
} from './mechanics';
