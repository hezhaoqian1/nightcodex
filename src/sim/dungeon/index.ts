/**
 * Public exports for the pure procedural dungeon module.
 */

export type {
  AdvanceEncountersResult,
  AlertEncountersOptions,
  AlertEncountersResult,
  Direction,
  DungeonConfig,
  DungeonFloor,
  DungeonRng,
  EncounterAiState,
  EncounterNode,
  EncounterStepEvent,
  EncounterTier,
  FindPathOptions,
  MoveOutcome,
  MoveResult,
  Point,
  Room,
  RoomKind,
  SanctuaryNode,
  ShrineNode,
  TileKind,
  VaultNode,
} from './types';

export { computeVisible, updateFloorVisibility } from './fov';
export { generateDungeonFloor, isWalkable, tileAt } from './generator';
export {
  advanceEncounters,
  alertEncountersNear,
  findPath,
  markEncounterResolved,
  markSanctuaryUsed,
  markShrineClaimed,
  markVaultOpened,
  movePlayer,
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
