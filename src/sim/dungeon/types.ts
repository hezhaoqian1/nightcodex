/**
 * Core data types for procedural nocturnal ruin dungeon floors.
 * All floor state is strictly JSON-serializable (no Map/Set/class instances)
 * so deterministic hashing and save serialization work without custom codecs.
 */

export interface DungeonRng {
  nextFloat(): number;
  nextInt(min: number, maxInclusive: number): number;
}

export type TileKind = 'wall' | 'floor' | 'corridor' | 'stairs_down';

export type Direction = 'up' | 'down' | 'left' | 'right';

export interface Point {
  readonly x: number;
  readonly y: number;
}

export type RoomKind =
  | 'spawn'
  | 'normal'
  | 'shrine'
  | 'stairs'
  | 'vault'
  | 'altar'
  | 'elite';

export interface Room {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly center: Point;
  readonly kind: RoomKind;
}

export type EncounterTier = 'common' | 'elite' | 'boss';

export type EncounterAiState = 'idle' | 'chasing';

export interface EncounterNode {
  readonly id: string;
  readonly speciesId: string;
  readonly pos: Point;
  readonly tier: EncounterTier;
  readonly aiState: EncounterAiState;
  readonly aggroRadius: number;
  readonly resolved: boolean;
  /**
   * Optional remaining explore-step disengage grace after fleeing this non-boss
   * encounter (positive integer `1..3`; strictly omitted when `0`/inactive so
   * non-fled and post-grace states have zero `stateHash` drift).
   */
  readonly disengageGraceSteps?: number;
}

export interface ShrineNode {
  readonly id: string;
  readonly pos: Point;
  readonly claimed: boolean;
}

export interface SanctuaryNode {
  readonly id: string;
  readonly pos: Point;
  readonly used: boolean;
}

export interface VaultNode {
  readonly id: string;
  readonly pos: Point;
  readonly opened: boolean;
  readonly alertRadius: number;
}

export type AltarKind = 'vitality_pact' | 'charge_pact' | 'sight_pact';

export interface AltarNode {
  readonly id: string;
  readonly pos: Point;
  readonly kind: AltarKind;
  readonly used: boolean;
  /** Percentage of current/max HP sacrificed on activation (integer 10..40). */
  readonly hpCostPct: number;
}

export type EliteTrialKind = 'iron_gauntlet' | 'ember_crucible' | 'echo_duel';

export type EliteTrialRewardKind = 'rare_relic' | 'high_bond_sigil';

export interface EliteTrialNode {
  readonly id: string;
  readonly pos: Point;
  readonly kind: EliteTrialKind;
  readonly rewardKind: EliteTrialRewardKind;
  readonly resolved: boolean;
}

export type TrapKind = 'spike_plate' | 'ember_vent' | 'corrode_snare';

export interface TrapNode {
  readonly id: string;
  readonly pos: Point;
  readonly kind: TrapKind;
  readonly triggered: boolean;
  readonly disarmed: boolean;
  readonly visible: boolean;
}

export type SecretRoomKind = 'relic_cache' | 'shrine_alcove' | 'lore_vault';

export interface SecretRoomNode {
  readonly id: string;
  /** Breakable cracked-wall tile separating the main dungeon from the hidden chamber. */
  readonly crackedWallPos: Point;
  /** Interior anchor / reward point inside the hidden chamber (walkable `'floor'` tile). */
  readonly pos: Point;
  /** All interior walkable tile coordinates belonging to this secret chamber. */
  readonly chamberTiles: readonly Point[];
  readonly kind: SecretRoomKind;
  /** False until the player breaks/inspects the cracked wall via `revealSecretRoom`. */
  readonly revealed: boolean;
  /** False until the player claims the secret chamber's interior reward/interaction. */
  readonly claimed: boolean;
}

export interface DungeonFloor {
  readonly width: number;
  readonly height: number;
  readonly floorIndex: number;
  readonly isBossFloor: boolean;
  readonly stairsUnlocked: boolean;
  readonly tiles: readonly TileKind[];
  readonly rooms: readonly Room[];
  readonly playerPos: Point;
  readonly stairsPos: Point;
  readonly encounters: readonly EncounterNode[];
  readonly shrines: readonly ShrineNode[];
  readonly sanctuaries?: readonly SanctuaryNode[];
  readonly vaults?: readonly VaultNode[];
  readonly altars?: readonly AltarNode[];
  readonly eliteTrials?: readonly EliteTrialNode[];
  readonly traps?: readonly TrapNode[];
  readonly secretRooms?: readonly SecretRoomNode[];
  readonly visionRadius: number;
  readonly visible: readonly boolean[];
  readonly explored: readonly boolean[];
}

export interface DungeonConfig {
  readonly width?: number;
  readonly height?: number;
  readonly floorIndex?: number;
  readonly visionRadius?: number;
  readonly targetRooms?: number;
  readonly isBossFloor?: boolean;
  readonly includeSanctuary?: boolean;
  readonly includeVault?: boolean;
  readonly includeAltar?: boolean;
  readonly includeEliteTrial?: boolean;
  readonly includeTraps?: boolean;
  readonly includeSecretRoom?: boolean;
  readonly useFloorProfile?: boolean;
  readonly speciesPool?: readonly string[];
  readonly eliteSpeciesPool?: readonly string[];
  readonly bossSpeciesId?: string;
}

export type MoveOutcome =
  | 'moved'
  | 'blocked'
  | 'encounter'
  | 'shrine'
  | 'sanctuary'
  | 'vault'
  | 'altar'
  | 'elite_trial'
  | 'secret'
  | 'trap'
  | 'stairs';

export interface MoveResult {
  readonly floor: DungeonFloor;
  readonly moved: boolean;
  readonly outcome: MoveOutcome;
  readonly encounterId?: string;
  readonly shrineId?: string;
  readonly sanctuaryId?: string;
  readonly vaultId?: string;
  readonly altarId?: string;
  readonly eliteTrialId?: string;
  readonly secretRoomId?: string;
  readonly trapId?: string;
}

export interface RevealSecretRoomResult {
  readonly floor: DungeonFloor;
  readonly revealed: boolean;
  readonly secretRoomId?: string;
}

export interface AlertEncountersOptions {
  /** When false (default), boss encounters are never pulled by non-boss alerts. */
  readonly includeBoss?: boolean;
  /**
   * Maximum walkable BFS path distance from `origin` to an encounter tile.
   * Defaults to `radius + 4` so alerts cannot pull enemies across solid walls
   * that are 20-30 steps away by corridor. Pass `Infinity` to disable BFS gating.
   */
  readonly maxWalkDistance?: number;
  /**
   * When true (default), active traps (`triggered === false && disarmed === false`)
   * on intermediate tiles are treated as impassable during alert BFS traversal
   * (matching `advanceEncounters` / `findPath(..., { avoidTraps: true })`),
   * while leaving `origin` and each encounter's own tile passable.
   * Pass `false` to ignore active traps.
   */
  readonly avoidTraps?: boolean;
  /**
   * When true (default), `stairsPos` and active static POIs (unclaimed `shrines`,
   * unused `sanctuaries`, unopened `vaults`, unused `altars`, unresolved
   * `eliteTrials`, and revealed unclaimed `secretRooms` where
   * `revealed === true && claimed === false`) on intermediate tiles are treated
   * as impassable during alert BFS traversal (matching `advanceEncounters` /
   * `findPath(..., { avoidStaticPois: true })`), while leaving `origin` and
   * each encounter's own tile passable.
   * Pass `false` to ignore active static POIs.
   */
  readonly avoidStaticPois?: boolean;
}

export interface AlertEncountersResult {
  readonly floor: DungeonFloor;
  readonly alertedIds: readonly string[];
}

export interface EncounterStepEvent {
  readonly encounterId: string;
  readonly from: Point;
  readonly to: Point;
  readonly aiState: EncounterAiState;
}

export interface AdvanceEncountersResult {
  readonly floor: DungeonFloor;
  readonly movedEncounters: readonly EncounterStepEvent[];
  readonly triggeredEncounterId?: string;
}

export interface FindPathOptions {
  /** When true, intermediate unresolved encounters are treated as impassable. */
  readonly avoidEncounters?: boolean;
  /** Optional encounter ID to ignore when avoidEncounters is true (e.g. the moving beast itself). */
  readonly ignoreEncounterId?: string;
  /**
   * When true (and `avoidEncounters === true`), unresolved encounters occupying
   * the `to` goal tile are not treated as impassable (mirroring `avoidTraps` and
   * `avoidStaticPois` endpoint passability) while all intermediate unresolved
   * encounters remain impassable. Used by `advanceEncounters` so chasing beasts
   * can flank around intervening beasts toward a player standing on a disengaged
   * encounter without stacking onto another beast. Defaults to `false`.
   */
  readonly allowGoalEncounter?: boolean;
  /**
   * When true (and `avoidEncounters === true`), unresolved non-boss encounters
   * with active pass-through disengage grace (`disengageGraceSteps >= 2`,
   * matching `movePlayer`) are treated as passable. Defaults to `false` so
   * beast-to-beast routing still treats disengaged encounters as impassable.
   */
  readonly allowDisengagedPassThrough?: boolean;
  /**
   * When true, active traps (`triggered === false && disarmed === false`) are
   * treated as impassable (except the `from`/`to` endpoints so chasing
   * encounters can still approach a player standing on a trap to adjacent
   * range without stepping onto the trap itself).
   */
  readonly avoidTraps?: boolean;
  /**
   * When true, `stairsPos` and all active static POIs (unclaimed `shrines`,
   * unused `sanctuaries`, unopened `vaults`, unused `altars`, unresolved
   * `eliteTrials`, and revealed unclaimed `secretRooms` where
   * `revealed === true && claimed === false`) on intermediate tiles are
   * treated as impassable while leaving `from` and `to` passable (mirroring
   * `avoidTraps` so chasing encounters can still approach a player standing on
   * stairs or an active POI without stepping onto it).
   */
  readonly avoidStaticPois?: boolean;
}
