/**
 * Public exports for the pure procedural dungeon module.
 */

export type {
  AdvanceEncountersResult,
  AlertEncountersOptions,
  AlertEncountersResult,
  AltarKind,
  AltarNode,
  Direction,
  DungeonConfig,
  DungeonFloor,
  DungeonRng,
  EliteTrialKind,
  EliteTrialNode,
  EliteTrialRewardKind,
  EncounterAiState,
  EncounterNode,
  EncounterStepEvent,
  EncounterTier,
  FindPathOptions,
  MoveOutcome,
  MoveResult,
  Point,
  RevealSecretRoomResult,
  Room,
  RoomKind,
  SanctuaryNode,
  SecretRoomKind,
  SecretRoomNode,
  ShrineNode,
  TileKind,
  TrapKind,
  TrapNode,
  VaultNode,
} from './types';

export { computeVisible, updateFloorVisibility } from './fov';
export { generateDungeonFloor, isWalkable, tileAt } from './generator';
export {
  advanceEncounters,
  alertEncountersNear,
  findPath,
  markAltarUsed,
  markEliteTrialResolved,
  markEncounterResolved,
  markSanctuaryUsed,
  markSecretRoomClaimed,
  markShrineClaimed,
  markTrapDisarmed,
  markTrapTriggered,
  markVaultOpened,
  movePlayer,
  revealSecretRoom,
} from './movement';
export { renderDungeonAscii } from './ascii';
export type { AsciiRenderMode } from './ascii';
export { validateDungeonBatch, validateDungeonFloor } from './validator';
export type {
  DungeonBatchFailure,
  DungeonBatchReport,
  DungeonFloorMetrics,
  DungeonMetricRange,
  DungeonValidationResult,
  ValidateDungeonOptions,
} from './validator';
export {
  advanceCorrodeTide,
  advancePatrolLanterns,
  applyPatrolLanternVisibility,
  BASE_BOSS_AGGRO_RADIUS,
  BASE_NORMAL_AGGRO_RADIUS,
  buildCorrodeTideMask,
  computeCorrodeTidePhase,
  computeFloorAggroRadius,
  computeFloorVisionRadius,
  createPatrolLanterns,
  evaluateCorrodeTide,
  FLOOR_STRUCTURAL_PROFILES,
  getFloorStructuralProfile,
  getPatrolLanternPosition,
  isTileUnderCorrodeTide,
  MAX_VISION_RADIUS,
  MIN_VISION_RADIUS,
  normalizeCampaignFloor,
} from './themes';
export type {
  BossHallSpec,
  CampaignFloorNumber,
  CorrodeTidePhase,
  CorrodeTideTileState,
  FloorArchetypeId,
  FloorRuleId,
  FloorStructuralProfile,
  PatrolLanternNode,
} from './themes';
