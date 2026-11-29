/**
 * Public exports for the pure procedural dungeon module.
 */

export type {
  AdvanceEncountersResult,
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
} from './types';

export { computeVisible, updateFloorVisibility } from './fov';
export { generateDungeonFloor, isWalkable, tileAt } from './generator';
export {
  advanceEncounters,
  findPath,
  markEncounterResolved,
  markSanctuaryUsed,
  markShrineClaimed,
  movePlayer,
} from './movement';
export { renderDungeonAscii } from './ascii';
export type { AsciiRenderMode } from './ascii';
