import type {
  AlertEncountersResult,
  AltarKind,
  AltarNode,
  CorrodeTidePhase,
  CorrodeTideTileState,
  CourtyardHearthNode,
  CourtyardHearthState,
  Direction,
  DungeonFloor,
  EliteTrialKind,
  EliteTrialNode,
  EliteTrialRewardKind,
  EncounterAiState,
  EncounterNode,
  EncounterTier,
  FloorRuleId,
  PatrolLanternNode,
  Point,
  RevealSecretRoomResult,
  Room,
  RoomKind,
  SanctuaryNode,
  SecretRoomKind,
  SecretRoomNode,
  ShrineNode,
  SteleBrazierNode,
  SteleBrazierState,
  TileKind,
  TrapKind,
  TrapNode,
  VaultNode,
} from './dungeon';
import type { RngState } from './rng';
import type {
  BossArchetypeId,
  BossBattleState,
  BossChargeState,
  BossInterruptKind,
  BossSimEvent,
} from './boss/types';

export type {
  BossArchetypeId,
  BossBattleState,
  BossChargeState,
  BossInterruptKind,
  BossSimEvent,
};

export type {
  AlertEncountersResult,
  AltarKind,
  AltarNode,
  CorrodeTidePhase,
  CorrodeTideTileState,
  CourtyardHearthNode,
  CourtyardHearthState,
  Direction,
  DungeonFloor,
  EliteTrialKind,
  EliteTrialNode,
  EliteTrialRewardKind,
  EncounterAiState,
  EncounterNode,
  EncounterTier,
  FloorRuleId,
  PatrolLanternNode,
  Point,
  RevealSecretRoomResult,
  RngState,
  Room,
  RoomKind,
  SanctuaryNode,
  SecretRoomKind,
  SecretRoomNode,
  ShrineNode,
  SteleBrazierNode,
  SteleBrazierState,
  TileKind,
  TrapKind,
  TrapNode,
  VaultNode,
};

export interface FloorThemeRuntimeState {
  readonly ruleId: FloorRuleId;
  readonly turn: number;
  readonly courtyardHearths?: readonly CourtyardHearthNode[];
  readonly steleBraziers?: readonly SteleBrazierNode[];
  readonly patrolLanterns?: readonly PatrolLanternNode[];
  readonly corrodeTide?: CorrodeTideTileState;
}

export type Element = 'metal' | 'wood' | 'water' | 'fire' | 'earth';

export type WuXingRelation = 'advantage' | 'neutral' | 'disadvantage';

export type Clan = 'corrode' | 'seal' | 'echo' | 'ember';

export type BattleRow = 'front' | 'back';

export type RunPhase = 'explore' | 'battle' | 'reward' | 'gameover' | 'victory';

export type Rarity = 'common' | 'uncommon' | 'rare' | 'boss';

export type SkillTrigger = 'active' | 'on_enter' | 'on_hit' | 'on_turn_end' | 'on_break';

export type SkillTarget =
  | 'enemy_active'
  | 'enemy_all'
  | 'self'
  | 'ally_active'
  | 'ally_all';

export type SkillEffectKind =
  | 'damage'
  | 'shield'
  | 'heal'
  | 'apply_weakness'
  | 'apply_status'
  | 'buff_atk'
  | 'buff_def'
  | 'strip_shield'
  | 'move_row';

export type SimStatusTarget = 'self' | 'target' | 'ally_all' | 'enemy_all';

export type SimSkillEffect =
  | {
      readonly kind: 'damage';
      readonly power: number;
      readonly hits?: number;
      readonly pierceShield?: boolean;
      readonly echoRatioBp?: number;
    }
  | { readonly kind: 'shield'; readonly power: number }
  | { readonly kind: 'heal'; readonly power: number }
  | {
      readonly kind: 'apply_status';
      readonly statusId: string;
      readonly stacks: number;
      readonly target: SimStatusTarget;
    }
  | {
      readonly kind: 'detonate_status';
      readonly statusId: string;
      readonly from: 'self' | 'target';
      readonly consumeAll: boolean;
      readonly powerPerStack: number;
      readonly bonusEffect?: 'damage' | 'shield' | 'weakness';
    }
  | { readonly kind: 'gain_charge'; readonly amount: number }
  | { readonly kind: 'strip_shield'; readonly power?: number }
  | { readonly kind: 'calm_hostility'; readonly delta: number };

export interface SkillCost {
  readonly type: 'none' | 'charge' | 'hp_pct' | 'cooldown' | 'stacks';
  readonly amount: number;
  readonly statusId?: string;
  readonly from?: 'self' | 'target';
}

export interface SkillDef {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly element: Element;
  readonly clan?: Clan;
  readonly trigger: SkillTrigger;
  readonly target: SkillTarget;
  readonly rowTarget?: 'front' | 'back';
  readonly effect: SkillEffectKind;
  readonly power: number;
  readonly basePower?: number;
  readonly chargeGain?: number;
  readonly cost: SkillCost;
  readonly weaknessStacks?: number;
  readonly statusId?: string;
  readonly statusStacks?: number;
  readonly effects?: readonly SimSkillEffect[];
}

export type EffectHook =
  | 'on_battle_start'
  | 'on_enter'
  | 'on_hit'
  | 'on_damaged'
  | 'on_break'
  | 'on_turn_end'
  | 'on_pact_calc'
  | 'on_pact_fail'
  | 'on_pact_success'
  | 'on_floor_enter';

export type AtomicOp =
  | { readonly op: 'add_damage_bp'; readonly value: number }
  | { readonly op: 'reduce_damage_taken_bp'; readonly value: number }
  | { readonly op: 'modify_pact_bp'; readonly value: number }
  | { readonly op: 'apply_weakness'; readonly stacks: number; readonly target: 'enemy' | 'self' }
  | {
      readonly op: 'apply_status';
      readonly statusId: string;
      readonly stacks: number;
      readonly duration: number;
      readonly target: 'enemy' | 'self';
    }
  | { readonly op: 'add_shield'; readonly amount: number; readonly target: 'self' | 'ally_active' }
  | { readonly op: 'heal_hp_bp'; readonly value: number; readonly target: 'self' | 'party' }
  | { readonly op: 'drain_hp_bp'; readonly value: number; readonly target: 'self' }
  | { readonly op: 'gain_charge'; readonly amount: number; readonly target: 'self' }
  | { readonly op: 'modify_hostility'; readonly delta: number }
  | { readonly op: 'modify_max_hp_bp'; readonly value: number }
  | { readonly op: 'modify_self_hp_cost_bp'; readonly value: number }
  | { readonly op: 'modify_echo_ratio_bp'; readonly value: number }
  | { readonly op: 'modify_evade_cost_bp'; readonly value: number };

export interface TriggeredEffect {
  readonly hook: EffectHook;
  readonly op: AtomicOp;
  readonly clanFilter?: Clan;
  readonly elementFilter?: Element;
  readonly oncePerBattle?: boolean;
  readonly triggerStatusId?: string;
}

export interface DungeonRelicMod {
  readonly visionRadiusDelta?: number;
  readonly extraShrines?: number;
  readonly revealStairsOnEnter?: boolean;
  readonly floorHostilityDelta?: number;
}

export interface PactConditionDef {
  readonly kind:
    | 'none'
    | 'shield_broken'
    | 'min_weakness'
    | 'clear_adds'
    | 'advantage_hits'
    | 'hp_below_pct';
  readonly value?: number;
}

export interface CreatureBaseStats {
  readonly maxHp: number;
  readonly atk: number;
  readonly def: number;
  readonly spd: number;
}

export interface SpeciesDef {
  readonly id: string;
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly element: Element;
  readonly clan: Clan;
  readonly rarity: Rarity;
  readonly preferredRow: BattleRow;
  readonly baseStats: CreatureBaseStats;
  readonly startingShield?: number;
  readonly basePactBp?: number;
  readonly skillIds: readonly string[];
  readonly baseHostility: number;
  readonly bondCondition?: PactConditionDef;
  readonly visualSeed: number;
  readonly silhouetteId: string;
  readonly accentToken: string;
}

export interface AffixStatMod {
  readonly maxHpBp?: number;
  readonly atkBp?: number;
  readonly defBp?: number;
  readonly hpFlat?: number;
  readonly atkFlat?: number;
  readonly defFlat?: number;
  readonly spdFlat?: number;
  readonly pactBonusBp?: number;
}

export interface AffixDef {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly rarity: Rarity;
  readonly clanAffinity?: Clan;
  readonly statMod?: AffixStatMod;
  readonly effects?: readonly TriggeredEffect[];
  readonly downside?: TriggeredEffect;
}

export type RelicCategory = 'combat' | 'dungeon' | 'pact';

export interface RelicDef {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly category: RelicCategory;
  readonly rarity: Rarity;
  readonly synergyTags: readonly string[];
  readonly upsideSummary: string;
  readonly downsideSummary: string;
  readonly effects: readonly TriggeredEffect[];
  readonly dungeonMod?: DungeonRelicMod;
  readonly downside?: TriggeredEffect;
}

export interface FloorEncounterEnemySlot {
  readonly speciesId: string;
  readonly row: BattleRow;
  readonly levelScaleBp: number;
  readonly extraShield?: number;
}

export interface FloorEncounterEntry {
  readonly floorMin: number;
  readonly floorMax: number;
  readonly speciesId: string;
  readonly weight: number;
  readonly tier: EncounterTier;
  readonly minPartyLevel?: number;
  readonly partnerSpeciesId?: string;
  readonly encounterId?: string;
  readonly enemySlots?: readonly FloorEncounterEnemySlot[];
  /** Optional flee policy for this encounter (`true` when omitted; set `false` to block `{ type: 'flee' }`). */
  readonly allowEvade?: boolean;
}

export type DifficultyId = 'standard' | 'ashen' | 'abyssal' | (string & {});

export interface DifficultyDef {
  readonly id: string;
  readonly order: number;
  readonly name: string;
  readonly description: string;
  /** Integer basis points multiplying enemy levelScaleBp (10000 = 1.00x standard). */
  readonly enemyScaleBp: number;
  /** Extra flat starting shield added to every enemy in battle (0 for standard). */
  readonly enemyExtraShield?: number;
  /** Initial floorHostility applied on floor entry (0 for standard). */
  readonly floorHostilityStart?: number;
  /** Optional default floor depth override for this difficulty. */
  readonly maxFloors?: number;
  /** Optional concise badge text for hub UI (metadata only, never inside RunState). */
  readonly badgeLabel?: string;
}

export type UnlockCondition =
  | { readonly kind: 'default' }
  | { readonly kind: 'bound_species'; readonly speciesId: string }
  | { readonly kind: 'codex_bound_count'; readonly count: number }
  | { readonly kind: 'clan_bound_count'; readonly clan: Clan; readonly count: number }
  | { readonly kind: 'clan_complete'; readonly clan: Clan }
  | { readonly kind: 'reach_floor'; readonly floor: number }
  | { readonly kind: 'runs_completed'; readonly count: number };

export type UnlockReward =
  | { readonly kind: 'starter_species'; readonly speciesId: string }
  | { readonly kind: 'starting_relic'; readonly relicId: string }
  | { readonly kind: 'difficulty'; readonly difficultyId: string };

export interface UnlockRuleDef {
  readonly id: string;
  readonly order: number;
  readonly reward: UnlockReward;
  readonly condition: UnlockCondition;
  readonly title: string;
  readonly conditionLabel: string;
  readonly detail?: string;
}

export interface ContentPack {
  readonly version: number;
  readonly species: readonly SpeciesDef[];
  readonly skills: readonly SkillDef[];
  readonly affixes: readonly AffixDef[];
  readonly relics: readonly RelicDef[];
  readonly encounters: readonly FloorEncounterEntry[];
  readonly unlockRules?: readonly UnlockRuleDef[];
  readonly difficulties?: readonly DifficultyDef[];
  readonly defaultStarterSpeciesIds?: readonly string[];
}

export interface StatusEffectState {
  readonly id: string;
  readonly stacks: number;
  readonly duration: number;
}

export interface CreatureInstance {
  readonly uid: string;
  readonly speciesId: string;
  readonly element: Element;
  readonly clan: Clan;
  readonly row: BattleRow;
  readonly level: number;
  readonly hp: number;
  readonly maxHp: number;
  readonly shield: number;
  readonly atk: number;
  readonly def: number;
  readonly spd: number;
  readonly charge: number;
  readonly maxCharge: number;
  readonly weakness: number;
  readonly hostility: number;
  readonly skillIds: readonly string[];
  readonly affixes: readonly string[];
  readonly statuses: readonly StatusEffectState[];
  readonly powerScaleBp?: number;
}

export interface PartyState {
  readonly members: readonly CreatureInstance[];
  readonly activeIndex: number;
  readonly maxSize: 3;
}

export interface PactBreakdown {
  readonly baseBp: number;
  readonly weaknessBp: number;
  readonly sameClanBp: number;
  readonly hostilityPenaltyBp: number;
  /** Net integer basis-point pact modifier from active relics (`on_pact_calc` `modify_pact_bp`) and active ally affixes (`pactBonusBp`), clamped to `-5000..5000`; omitted when `0` to keep zero-bonus `stateHash` identical. */
  readonly bonusBp?: number;
}

export interface PactFactors {
  readonly weakness: number;
  readonly sameClanCount: number;
  readonly hostility: number;
  readonly chanceBp: number;
  readonly breakdown: PactBreakdown;
  readonly bondCondition: PactConditionDef | null;
  readonly conditionMet: boolean;
}

export interface EnemyIntent {
  readonly actorUid: string;
  readonly skillId: string;
  readonly targetSide: 'player' | 'enemy';
  readonly targetRow: BattleRow | 'all';
  readonly estimatedDamage: number;
}

export interface BattleState {
  readonly turn: number;
  readonly encounterId: string;
  readonly enemies: readonly CreatureInstance[];
  readonly enemyIntents: readonly EnemyIntent[];
  readonly enemyEnrageStacks: number;
  readonly enemyShieldBroken: boolean;
  readonly enemyAdvantageHits: number;
  readonly skillCooldowns: Readonly<Record<string, number>>;
  readonly pactAttempts: number;
  readonly maxPactAttempts: number;
  readonly pactTargetUid: string | null;
  readonly pactFactors: PactFactors;
  readonly awaitingAction: 'player' | 'enemy' | 'resolved';
  readonly isBoss: boolean;
  /** Canonical sorted per-battle `oncePerBattle` consumption keys (`<uid>:affix:<id>:<idx>` / `relic:<id>:<idx>`). */
  readonly triggeredOnceKeys?: readonly string[];
  /** Canonical UTF-16 code-unit sorted unique enemy UIDs whose shield was broken in this battle (direct attack, `strip_shield`, `echo_discharge`, `corrode` DoT, or post-boss-death escort collapse; omitted when empty). */
  readonly brokenEnemyUids?: readonly string[];
  /** Canonical UTF-16 code-unit key-sorted positive WuXing-advantage hit counts per enemy UID (omitted when empty). */
  readonly enemyAdvantageHitsByUid?: Readonly<Record<string, number>>;
  /** Canonical UTF-16 code-unit key-sorted positive unused hostility-relief buffer per living zero-hostility enemy UID (omitted when empty). */
  readonly hostilityReliefByUid?: Readonly<Record<string, number>>;
  /** Optional deterministic boss encounter state (omitted on non-boss or unregistered encounters). */
  readonly bossState?: BossBattleState;
  /** Optional Elite Trial metadata when fighting an Elite Trial chamber (omitted on normal battles). */
  readonly eliteTrialId?: string;
  readonly eliteTrialKind?: EliteTrialKind;
  readonly eliteTrialRewardKind?: EliteTrialRewardKind;
  /** Optional flee policy propagated from the matched `FloorEncounterEntry` (strictly omitted unless `false` for zero-drift `stateHash`). */
  readonly allowEvade?: boolean;
}

export interface RelicInstance {
  readonly id: string;
  readonly active: boolean;
  readonly charges: number;
  readonly maxCharges: number | null;
  readonly triggeredCount: number;
}

export interface ShrineOffer {
  readonly shrineId: string;
  readonly relicIds: readonly string[];
}

export type BattleRewardSource = 'elite' | 'boss';

export interface BattleRewardOffer {
  readonly encounterId: string;
  readonly source: BattleRewardSource;
  readonly relicIds: readonly string[];
}

export interface CodexEntry {
  readonly speciesId: string;
  readonly seenCount: number;
  readonly pactedCount: number;
  readonly discoveredAffixes: readonly string[];
}

export interface CodexSnapshot {
  readonly entries: Readonly<Record<string, CodexEntry>>;
  readonly pactedSpeciesCount: number;
  readonly totalSpeciesCount: number;
  readonly globalBonusBp: number;
}

export interface RunStats {
  readonly stepsTaken: number;
  readonly battlesWon: number;
  readonly pactsAttempted: number;
  readonly pactsSucceeded: number;
  readonly newlyPactedSpeciesIds: readonly string[];
  readonly encountersAvoided: number;
  readonly creaturesLost: number;
  readonly damageDealt: number;
  readonly damageTaken: number;
  readonly maxFloorReached: number;
  readonly deathFloor: number | null;
  readonly deathCause: string | null;
}

export interface StarterCreatureSpec {
  readonly speciesId: string;
  readonly affixes?: readonly string[];
}

export type SanctuaryChoice = 'kindle' | 'meditate' | 'leave';

export type VaultChoice = 'plunder' | 'skim' | 'leave';

export type AltarChoice = 'offer' | 'leave';

export type EliteTrialChoice = 'accept' | 'leave';

export type AltarEffectKind =
  | 'left'
  | 'vitality_boost'
  | 'charge_and_relic'
  | 'charge_and_atk'
  | 'sight_reveal';

export interface Loadout {
  readonly starterParty: readonly StarterCreatureSpec[];
  readonly content?: ContentPack;
  readonly codex?: CodexSnapshot;
  readonly unlockedRelicIds?: readonly string[];
  readonly startingRelicIds?: readonly string[];
  readonly difficultyId?: string;
  readonly maxFloors?: number;
  readonly rollStarterAffixes?: boolean;
  readonly shrineChoiceMode?: boolean;
  readonly sanctuaryMode?: boolean;
  readonly vaultMode?: boolean;
  readonly altarMode?: boolean;
  readonly eliteTrialMode?: boolean;
  readonly secretRoomMode?: boolean;
  readonly trapMode?: boolean;
  readonly floorThemeMode?: boolean;
  readonly dedupeFloorEncounters?: boolean;
  readonly battleRewardMode?: boolean;
  readonly relicSynergyMode?: boolean;
}

export type Input =
  | { readonly type: 'move'; readonly dir: Direction }
  | { readonly type: 'wait' }
  | { readonly type: 'interact' }
  | { readonly type: 'use_skill'; readonly skillIndex: number; readonly targetIndex?: number }
  | { readonly type: 'switch_active'; readonly memberIndex: number }
  /**
   * Attempts a pact with a living enemy in battle.
   * When the party is full (3/3), `replaceSlotIndex` selects bench/fainted slot `0..2` to replace,
   * `-1` explicitly performs a Codex-only bind keeping all 3 squad members untouched, and `undefined`
   * uses the default auto-replace priority rule.
   */
  | { readonly type: 'attempt_pact'; readonly targetIndex?: number; readonly replaceSlotIndex?: number }
  | { readonly type: 'flee' }
  | { readonly type: 'choose_reward'; readonly optionIndex: number }
  | { readonly type: 'choose_sanctuary'; readonly choice: SanctuaryChoice }
  | { readonly type: 'choose_vault'; readonly choice: VaultChoice }
  | { readonly type: 'choose_altar'; readonly choice: AltarChoice }
  | { readonly type: 'choose_elite_trial'; readonly choice: EliteTrialChoice }
  | { readonly type: 'descend' }
  | { readonly type: 'restart'; readonly seed?: number };

export type SimEvent =
  | {
      readonly type: 'run_started';
      readonly seed: number;
      readonly starterSpeciesIds: readonly string[];
    }
  | { readonly type: 'run_restarted'; readonly seed: number }
  | { readonly type: 'phase_changed'; readonly from: RunPhase; readonly to: RunPhase }
  | {
      readonly type: 'moved';
      readonly dir: Direction;
      readonly from: Point;
      readonly to: Point;
      readonly floor: number;
    }
  | { readonly type: 'move_blocked'; readonly dir: Direction; readonly pos: Point }
  | {
      readonly type: 'encounter_moved';
      readonly encounterId: string;
      readonly from: Point;
      readonly to: Point;
      readonly aiState: EncounterAiState;
    }
  | {
      readonly type: 'encounter_triggered';
      readonly encounterId: string;
      readonly speciesId: string;
      readonly tier: EncounterTier;
      readonly initiatedBy: 'player' | 'enemy';
    }
  | {
      readonly type: 'encounters_dispersed';
      readonly floor: number;
      readonly count: number;
      readonly encounterIds: readonly string[];
    }
  | { readonly type: 'shrine_claimed'; readonly shrineId: string; readonly pos: Point }
  | { readonly type: 'sanctuary_entered'; readonly sanctuaryId: string; readonly pos: Point }
  | {
      readonly type: 'sanctuary_resolved';
      readonly sanctuaryId: string;
      readonly choice: SanctuaryChoice;
      readonly hostilityDelta: number;
    }
  | {
      readonly type: 'vault_entered';
      readonly vaultId: string;
      readonly pos: Point;
      readonly alertRadius: number;
    }
  | {
      readonly type: 'vault_resolved';
      readonly vaultId: string;
      readonly choice: VaultChoice;
      readonly relicId?: string;
      readonly healed?: number;
      readonly hostilityDelta?: number;
      readonly alertedEncounterIds?: readonly string[];
    }
  | {
      readonly type: 'altar_entered';
      readonly altarId: string;
      readonly kind: AltarKind;
      readonly pos: Point;
      readonly hpCostPct: number;
    }
  | {
      readonly type: 'altar_resolved';
      readonly altarId: string;
      readonly kind: AltarKind;
      readonly choice: AltarChoice;
      readonly hpSacrificed: number;
      readonly effect: AltarEffectKind;
      readonly relicId?: string;
      readonly maxHpBonus?: number;
      readonly atkBonus?: number;
      readonly visionRadius?: number;
      readonly revealedTraps?: number;
      readonly revealedNodes?: number;
    }
  | {
      readonly type: 'elite_trial_entered';
      readonly eliteTrialId: string;
      readonly kind: EliteTrialKind;
      readonly rewardKind: EliteTrialRewardKind;
      readonly pos: Point;
    }
  | {
      readonly type: 'elite_trial_resolved';
      readonly eliteTrialId: string;
      readonly kind: EliteTrialKind;
      readonly rewardKind: EliteTrialRewardKind;
      readonly choice: EliteTrialChoice;
      readonly relicId?: string;
      readonly healed?: number;
      readonly hostilityDelta?: number;
    }
  | {
      readonly type: 'secret_room_revealed';
      readonly secretRoomId: string;
      readonly kind: SecretRoomKind;
      readonly crackedWallPos: Point;
      readonly pos: Point;
    }
  | {
      readonly type: 'secret_room_claimed';
      readonly secretRoomId: string;
      readonly kind: SecretRoomKind;
      readonly pos: Point;
      readonly relicId?: string;
      readonly healAmount?: number;
      readonly hostilityDelta?: number;
    }
  | {
      readonly type: 'trap_triggered';
      readonly trapId: string;
      readonly kind: TrapKind;
      readonly pos: Point;
      readonly actorUid: string | null;
      readonly damage: number;
      readonly chargeGained: number;
      readonly hostilityDelta: number;
    }
  | {
      readonly type: 'corrode_tide_surge';
      readonly pos: Point;
      readonly actorUid: string | null;
      readonly damage: number;
      readonly floorTurn: number;
    }
  | {
      readonly type: 'stele_brazier_ignited';
      readonly brazierId: string;
      readonly pos: Point;
      readonly lightRadius: number;
      readonly durationTurns: number;
      readonly alertedEncounterIds: readonly string[];
      readonly floorTurn: number;
    }
  | {
      readonly type: 'courtyard_hearth_kindled';
      readonly hearthId: string;
      readonly pos: Point;
      readonly kindledRadius: number;
      readonly emberRadius: number;
      readonly durationTurns: number;
      readonly bankedHearthId?: string;
      readonly newlyRevealedTiles: number;
      readonly revealedCrackedWallIds: readonly string[];
      readonly floorTurn: number;
    }
  | { readonly type: 'waited'; readonly tick: number }
  | { readonly type: 'interacted'; readonly floor: number; readonly pos: Point }
  | { readonly type: 'floor_descended'; readonly floor: number; readonly isBossFloor: boolean }
  | {
      readonly type: 'boss_appeared';
      readonly encounterId: string;
      readonly speciesId: string;
      readonly floor: number;
    }
  | {
      readonly type: 'attack_resolved';
      readonly actorUid: string;
      readonly targetUid: string;
      readonly skillId: string;
      readonly damage: number;
      readonly relation: WuXingRelation;
      readonly isCrit: boolean;
      readonly blockedByShield: number;
    }
  | {
      readonly type: 'heal_resolved';
      readonly actorUid: string;
      readonly targetUid: string;
      readonly amount: number;
      readonly resultingHp: number;
    }
  | {
      readonly type: 'attack_missed';
      readonly actorUid: string;
      readonly targetUid: string;
      readonly skillId: string;
    }
  | { readonly type: 'shield_broken'; readonly targetUid: string }
  | {
      readonly type: 'weakness_applied';
      readonly targetUid: string;
      readonly stacks: number;
      readonly totalWeakness: number;
    }
  | {
      readonly type: 'status_applied';
      readonly targetUid: string;
      readonly statusId: string;
      readonly stacks: number;
    }
  | {
      readonly type: 'status_damage';
      readonly targetUid: string;
      readonly statusId: 'corrode' | 'ember_recoil';
      readonly damage: number;
      readonly blockedByShield: number;
      readonly remainingHp: number;
      readonly stacks: number;
    }
  | { readonly type: 'active_switched'; readonly fromIndex: number; readonly toIndex: number }
  | {
      readonly type: 'pact_attempted';
      readonly speciesId: string;
      readonly targetUid: string;
      readonly chanceBp: number;
    }
  | {
      readonly type: 'pact_resolved';
      readonly speciesId: string;
      readonly succeeded: boolean;
      readonly chanceBp: number;
      readonly enraged: boolean;
    }
  | { readonly type: 'unit_fainted'; readonly uid: string; readonly side: 'player' | 'enemy' }
  | { readonly type: 'fled'; readonly succeeded: boolean; readonly hostilityDelta: number }
  | {
      readonly type: 'battle_reward_offered';
      readonly encounterId: string;
      readonly source: BattleRewardSource;
      readonly relicIds: readonly string[];
    }
  | {
      readonly type: 'battle_reward_claimed';
      readonly encounterId: string;
      readonly source: BattleRewardSource;
      readonly relicId: string;
    }
  | {
      readonly type: 'battle_reward_skipped';
      readonly encounterId: string;
      readonly source: BattleRewardSource;
    }
  | { readonly type: 'reward_chosen'; readonly optionIndex: number }
  | { readonly type: 'action_ignored'; readonly inputType: Input['type']; readonly reason: string }
  | BossSimEvent;

export interface RunState {
  readonly version: 1;
  readonly seed: number;
  readonly tick: number;
  readonly fixedStepMs: number;
  readonly rngState: RngState;
  readonly phase: RunPhase;
  readonly floor: number;
  readonly maxFloors: number;
  readonly floorHostility: number;
  readonly dungeon: DungeonFloor;
  readonly party: PartyState;
  readonly relics: readonly RelicInstance[];
  readonly codex: CodexSnapshot;
  readonly battle: BattleState | null;
  readonly stats: RunStats;
  readonly lastEvents: readonly SimEvent[];
  readonly shrineChoiceMode?: boolean;
  readonly pendingShrineOffer?: ShrineOffer | null;
  readonly sanctuaryMode?: boolean;
  readonly pendingSanctuaryId?: string;
  readonly vaultMode?: boolean;
  readonly pendingVaultId?: string;
  readonly altarMode?: boolean;
  readonly pendingAltarId?: string;
  readonly eliteTrialMode?: boolean;
  readonly pendingEliteTrialId?: string;
  readonly secretRoomMode?: boolean;
  readonly trapMode?: boolean;
  readonly floorThemeMode?: boolean;
  readonly floorTheme?: FloorThemeRuntimeState;
  readonly dedupeFloorEncounters?: boolean;
  readonly battleRewardMode?: boolean;
  readonly pendingBattleReward?: BattleRewardOffer;
  readonly relicSynergyMode?: boolean;
  /** Optional non-standard difficulty ID (omitted when 'standard' for zero hash drift). */
  readonly difficultyId?: string;
  /** Optional validated starting relic IDs granted at run start (omitted when empty). */
  readonly startingRelicIds?: readonly string[];
}
