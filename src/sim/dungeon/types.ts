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
  readonly trapId?: string;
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
   * When true, active traps (`triggered !== true && disarmed !== true`) are
   * treated as impassable (except the `from`/`to` endpoints so chasing
   * encounters can still approach a player standing on a trap to adjacent
   * range without stepping onto the trap itself).
   */
  readonly avoidTraps?: boolean;
  /**
   * When true, `stairsPos` and all active static POIs (unclaimed `shrines`,
   * unused `sanctuaries`, unopened `vaults`, unused `altars`, and unresolved
   * `eliteTrials` where `claimed`/`used`/`opened`/`resolved !== true`) on
   * intermediate tiles are treated as impassable while leaving `from` and `to`
   * passable (mirroring `avoidTraps` so chasing encounters can still approach
   * a player standing on stairs or an active POI without stepping onto it).
   */
  readonly avoidStaticPois?: boolean;
}
