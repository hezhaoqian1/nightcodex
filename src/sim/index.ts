import {
  DEFAULT_MAX_CHARGE,
  applyBattleStartRelicAndAffixHooks,
  applyRelicPickupMaxHpMod,
  clearBattleStatuses,
  computeFleeHostilityDelta,
  computePactFactors,
  computeRelicCombatProfile,
  createEnemyCreature,
  createEnemyCreatureFromSlot,
  createInitialBattleState,
  handleAttemptPact,
  handleBattleSwitch,
  handleUseSkill,
  isBossTargetEnemy,
  resolveFallbackSpeciesProfile,
  rollDeterministicAffixes,
  serializeBrokenEnemyUids,
  serializeEnemyAdvantageHitsByUid,
  serializeHostilityReliefByUid,
  serializeTriggeredOnceKeys,
  syncEnemyRows,
  syncPartyRows,
  triggerUnitPassives,
  type PassiveExecutionState,
} from './battle';
import {
  ELITE_TRIAL_HIGH_BOND_PACT_BONUS_BP,
  applyPostBattleRecovery,
  resolveBossVictoryRewards,
  resolveEliteTrialVictoryRewards,
  sanitizeBattleTrackingFieldsState,
  sumHealEventsSince,
} from './battle/combat';
import {
  compactRelicListSafe, compactSparseParty,
  hasLivingPartyMemberSafe, isIntactSimOwnedDataShell, isIntactSimOwnedPlainObjectShell, isSimOwnedPlainRef, markSimOwnedPlainRef, readSafeArrayMeta, readSafeOwnElement, resolveSafeFloorForCloneFallback,
  sanitizeBattleEnemiesState,
  sanitizeNonNullCreaturesInPlace,
} from './battle/statuses';
import {
  applyBossPhaseTransitionIfNeeded,
  createInitialBossBattleState,
  getBossHpFloor,
  isBossPhaseLockedForPact,
  resolveBossArchetype,
} from './boss';
import {
  FLEE_DISENGAGE_GRACE_STEPS, COURTYARD_HEARTH_EMBER_RADIUS, COURTYARD_HEARTH_KINDLED_RADIUS, COURTYARD_HEARTH_KINDLED_TURNS,
  STELE_BRAZIER_ALERT_RADIUS,
  STELE_BRAZIER_DURATION_TURNS,
  STELE_BRAZIER_LIGHT_RADIUS,
  advanceCorrodeTide, advanceCourtyardHearths,
  advanceEncounters,
  advancePatrolLanterns,
  advanceSteleBraziers,
  alertEncountersNear,
  applyPatrolLanternVisibility, applyCourtyardHearthVisibility,
  applySteleBrazierVisibility,
  computeFloorVisionRadius,
  createPatrolLanterns, createCourtyardHearths,
  createSteleBraziers, kindleCourtyardHearth,
  evaluateCorrodeTide,
  generateDungeonFloor,
  getFloorStructuralProfile,
  igniteSteleBrazier,
  isTileUnderCorrodeTide,
  markAltarUsed,
  markEncounterResolved,
  markSanctuaryUsed,
  markSecretRoomClaimed,
  markShrineClaimed,
  markTrapTriggered,
  markVaultOpened,
  movePlayer,
  revealSecretRoom,
  updateFloorVisibility,
  type CorrodeTidePhase, type CorrodeTideTileState, type CourtyardHearthNode, type DungeonConfig, type PatrolLanternNode, type SteleBrazierNode,
  type DungeonFloor,
  type EncounterNode,
  type EncounterStepEvent,
  type TrapNode,
} from './dungeon';
import { stateHash as computeStateHash } from './hash';
import { createRngCursor, createRngState, nextUint32, normalizeSeed, type RngCursor } from './rng';
import type {
  AffixDef,
  AltarChoice,
  BattleRewardOffer,
  BattleRewardSource,
  CodexEntry,
  CodexSnapshot,
  ContentPack,
  CreatureInstance,
  DifficultyDef,
  Direction,
  EliteTrialChoice,
  EliteTrialKind,
  EliteTrialNode,
  EliteTrialRewardKind,
  FloorEncounterEnemySlot,
  FloorEncounterEntry,
  FloorThemeRuntimeState,
  Input,
  Loadout,
  PartyState,
  Point,
  Rarity,
  RelicDef,
  RelicInstance,
  RngState,
  RunState,
  RunStats,
  SanctuaryChoice,
  SecretRoomKind,
  SecretRoomNode,
  ShrineOffer,
  SimEvent,
  SpeciesDef,
  StarterCreatureSpec,
  VaultChoice,
} from './types';

const FIXED_STEP_MS = 50;
const DEFAULT_MAX_FLOORS = 6;
const DEFAULT_TOTAL_SPECIES = 48;
const FLEE_HOSTILITY_DELTA = 10;
const SHRINE_HEAL_LIVING_BP = 1500;
const SHRINE_REVIVE_BP = 2000;
const SHRINE_HOSTILITY_RELIEF = 10;
const SANCTUARY_KINDLE_HEAL_PCT = 45;
const SANCTUARY_KINDLE_REVIVE_PCT = 35;
const SANCTUARY_KINDLE_HOSTILITY_DELTA = 10;
const SANCTUARY_MEDITATE_HEAL_PCT = 15;
const SANCTUARY_MEDITATE_HOSTILITY_RELIEF = 15;
const SANCTUARY_MEDITATE_CHARGE_GAIN = 1;
const VAULT_SKIM_FALLBACK_HEAL_BP = 1500;
const VAULT_PLUNDER_FALLBACK_HEAL_BP = 2500;
const VAULT_PLUNDER_FALLBACK_CHARGE_GAIN = 1;
const VAULT_PLUNDER_HOSTILITY_DELTA = 8;
const MAX_VAULT_FLOOR_HOSTILITY = 100;
const ALTAR_VITALITY_MAX_HP_PCT = 15;
const ALTAR_VITALITY_MIN_MAX_HP_BONUS = 4;
const ALTAR_VITALITY_ATK_BONUS = 1;
const ALTAR_CHARGE_FALLBACK_ATK_BONUS = 2;
const ALTAR_SIGHT_VISION_BONUS = 2;
const MAX_TRAP_FLOOR_HOSTILITY = 100;
const TRAP_SPIKE_BASE_DAMAGE = 4;
const TRAP_SPIKE_FLOOR_SCALE = 2;
const TRAP_SPIKE_MAX_DAMAGE = 20;
const TRAP_EMBER_BASE_DAMAGE = 2;
const TRAP_EMBER_MAX_DAMAGE = 12;
const TRAP_EMBER_CHARGE_GAIN = 1;
const TRAP_CORRODE_BASE_DAMAGE = 2;
const TRAP_CORRODE_MAX_DAMAGE = 10;
const TRAP_CORRODE_BASE_HOSTILITY = 3;
const TRAP_CORRODE_MAX_HOSTILITY = 10;
const CORRODE_TIDE_BASE_DAMAGE = 2;
const CORRODE_TIDE_MAX_DAMAGE = 10;
const DESCEND_HEAL_LIVING_BP = 2000;
const DESCEND_REVIVE_BP = 2500;
const FLOOR_GROWTH_MAX_HP = 3;
const FLOOR_GROWTH_ATK = 1;
const FLOOR_GROWTH_DEF = 1;
const BASE_VISION_RADIUS = 7;
const MIN_VISION_RADIUS = 3;
const MAX_VISION_RADIUS = 10;
const MAX_STARTING_RELICS = 4;
const DEFAULT_DIFFICULTY_ID = 'standard';
const MIN_DIFFICULTY_SCALE_BP = 5000;
const MAX_DIFFICULTY_SCALE_BP = 30000;
const MAX_DIFFICULTY_EXTRA_SHIELD = 1000;
const MAX_DIFFICULTY_HOSTILITY_START = 500;
const MIN_DIFFICULTY_MAX_FLOORS = 1;
const MAX_DIFFICULTY_MAX_FLOORS = 12;
const MAX_ENCOUNTER_SLOT_SCALE_BP = 50000;
const MAX_ENCOUNTER_SLOT_EXTRA_SHIELD = 100000;
const MAX_ENCOUNTER_ENTRY_WEIGHT = 200;
const BATTLE_REWARD_ELITE_CHOICES = 2;
const BATTLE_REWARD_BOSS_CHOICES = 3;
const ELITE_TRIAL_IRON_EXTRA_SHIELD = 6;
const ELITE_TRIAL_EMBER_OFFENSE_BONUS_BP = 1000;
const ELITE_TRIAL_ECHO_SPD_BONUS = 2;
const ELITE_TRIAL_ECHO_CHARGE_BONUS = 2;
const ELITE_TRIAL_FRONT_BASE_SCALE_BP = 5500;
const ELITE_TRIAL_FRONT_FLOOR_SCALE_STEP_BP = 150;
const ELITE_TRIAL_BACK_BASE_SCALE_BP = 4700;
const ELITE_TRIAL_BACK_FLOOR_SCALE_STEP_BP = 125;
const ELITE_TRIAL_FRONT_BASE_EXTRA_SHIELD = 4;
const SECRET_ROOM_FALLBACK_HEAL_BP = 2500;
const SECRET_ROOM_SHRINE_HEAL_BP = 3000;
const SECRET_ROOM_SHRINE_REVIVE_BP = 2500;
const SECRET_ROOM_SHRINE_HOSTILITY_RELIEF = 15;
const SECRET_ROOM_SHRINE_CHARGE_GAIN = 1;
const SECRET_ROOM_LORE_FALLBACK_HEAL_BP = 2000;
const SECRET_ROOM_LORE_HOSTILITY_RELIEF = 10;
const SECRET_ROOM_LORE_CHARGE_GAIN = 1;

const DEFAULT_ELITE_TRIAL_FALLBACK_PAIRS: Readonly<
  Record<EliteTrialKind, readonly [string, string]>
> = {
  iron_gauntlet: ['wild_seal_01', 'wild_corrode_01'],
  ember_crucible: ['wild_ember_01', 'wild_corrode_01'],
  echo_duel: ['wild_echo_01', 'wild_seal_01'],
};

interface ResolvedDifficultyProfile {
  readonly id: string;
  readonly enemyScaleBp: number;
  readonly enemyExtraShield: number;
  readonly floorHostilityStart: number;
  readonly maxFloors?: number;
}

const BUILTIN_DIFFICULTY_PROFILES: Readonly<Record<string, ResolvedDifficultyProfile>> = {
  standard: {
    id: 'standard',
    enemyScaleBp: 10000,
    enemyExtraShield: 0,
    floorHostilityStart: 0,
  },
  ashen: {
    id: 'ashen',
    enemyScaleBp: 11200,
    enemyExtraShield: 3,
    floorHostilityStart: 5,
  },
  abyssal: {
    id: 'abyssal',
    enemyScaleBp: 12500,
    enemyExtraShield: 6,
    floorHostilityStart: 10,
  },
};

const FALLBACK_SHRINE_RELIC_IDS: readonly string[] = [
  'relic_moon_lantern',
  'relic_jade_bell',
  'relic_pact_incense',
  'relic_ruin_seal',
  'relic_ember_hearth',
  'relic_echo_chime',
];

export type {
  AffixDef,
  AffixStatMod,
  AlertEncountersResult,
  AltarChoice,
  AltarEffectKind,
  AltarKind,
  AltarNode,
  AtomicOp,
  BattleRewardOffer,
  BattleRewardSource,
  BattleRow,
  BattleState,
  BossArchetypeId,
  BossBattleState,
  BossChargeState,
  BossInterruptKind,
  BossSimEvent,
  Clan,
  CodexEntry,
  CodexSnapshot,
  ContentPack,
  CorrodeTidePhase,
  CorrodeTideTileState,
  CreatureBaseStats,
  CreatureInstance,
  DifficultyDef,
  DifficultyId,
  Direction,
  DungeonFloor,
  DungeonRelicMod,
  EffectHook,
  Element,
  EliteTrialChoice,
  EliteTrialKind,
  EliteTrialNode,
  EliteTrialRewardKind,
  EncounterAiState,
  EncounterNode,
  EncounterTier,
  EnemyIntent,
  FloorEncounterEnemySlot,
  FloorEncounterEntry,
  FloorRuleId,
  FloorThemeRuntimeState,
  Input,
  Loadout,
  PactBreakdown,
  PactConditionDef,
  PactFactors,
  PartyState,
  PatrolLanternNode,
  Point,
  Rarity,
  RelicCategory,
  RelicDef,
  RelicInstance,
  RevealSecretRoomResult,
  RngState,
  Room,
  RoomKind,
  RunPhase,
  RunState,
  RunStats,
  SanctuaryChoice,
  SanctuaryNode,
  SecretRoomKind,
  SecretRoomNode,
  ShrineNode,
  ShrineOffer,
  SimEvent,
  SimSkillEffect,
  SimStatusTarget,
  SkillCost,
  SkillDef,
  SkillEffectKind,
  SkillTarget,
  SkillTrigger,
  SpeciesDef,
  StarterCreatureSpec,
  StatusEffectState,
  CourtyardHearthNode, SteleBrazierNode,
  CourtyardHearthState, SteleBrazierState,
  TileKind,
  TrapKind,
  TrapNode,
  TriggeredEffect,
  UnlockCondition,
  UnlockReward,
  UnlockRuleDef,
  VaultChoice,
  VaultNode,
  WuXingRelation,
} from './types';

export type {
  ActiveRelicSynergy,
  RelicSynergyAggregatedBonus,
  RelicSynergyEvaluation,
  RelicSynergyTag,
  RelicSynergyTier,
  RelicSynergyTierBonus,
  RelicSynergyTierRule,
} from './battle/relicSynergy';

const MAX_SAFE_STAT = 1000000;
const MIN_STAT_BP = -9999;
const MAX_STAT_BP = 100000;

function safeFiniteInt(
  value: number | undefined,
  min = -MAX_SAFE_STAT,
  max = MAX_SAFE_STAT,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    const fallback = 0 < min ? min : 0 > max ? max : 0;
    return fallback === 0 ? 0 : fallback;
  }
  const floored = Math.floor(value);
  const clamped = floored < min ? min : floored > max ? max : floored;
  return clamped === 0 ? 0 : clamped;
}

function applyBp(base: number, bp: number, minValue = 1): number {
  const safeBase =
    typeof base === 'number' && Number.isFinite(base)
      ? Math.max(minValue, Math.min(MAX_SAFE_STAT, Math.floor(base)))
      : minValue;
  const safeBp = safeFiniteInt(bp, MIN_STAT_BP, MAX_STAT_BP);
  if (safeBp === 0) {
    return safeBase === 0 ? 0 : safeBase;
  }
  const scaled = Math.floor((safeBase * (10000 + safeBp) + 5000) / 10000);
  if (!Number.isFinite(scaled)) {
    return MAX_SAFE_STAT;
  }
  const clamped = Math.max(minValue, Math.min(MAX_SAFE_STAT, scaled));
  return clamped === 0 ? 0 : clamped;
}

function computeCarriedCodexBonusBp(
  carried: CarriedCodexSnapshot,
  contentSpeciesCount?: number,
): number {
  if (!carried.valid || carried.totalSpeciesCount <= 0) {
    return 0;
  }
  const effectiveTotal = Math.max(
    carried.totalSpeciesCount,
    contentSpeciesCount !== undefined && contentSpeciesCount > 0 ? contentSpeciesCount : 0,
    carried.pactedSpeciesCount,
  );
  return Math.min(1000, Math.floor((carried.pactedSpeciesCount * 1000) / effectiveTotal));
}

function resolveCarriedCodexBonusBp(
  codex: CodexSnapshot | undefined,
  contentSpeciesCount?: number,
): number {
  return computeCarriedCodexBonusBp(snapshotSafeCarriedCodex(codex), contentSpeciesCount);
}

function createInitialStats(): RunStats {
  return {
    stepsTaken: 0,
    battlesWon: 0,
    pactsAttempted: 0,
    pactsSucceeded: 0,
    newlyPactedSpeciesIds: [],
    encountersAvoided: 0,
    creaturesLost: 0,
    damageDealt: 0,
    damageTaken: 0,
    maxFloorReached: 1,
    deathFloor: null,
    deathCause: null,
  };
}

function sanitizeAffixes(affixes: readonly string[] | undefined): readonly string[] {
  const result: string[] = [];
  appendSafeAffixes(affixes, new Set<string>(), result);
  return result;
}

function resolveStartingShield(speciesDef: SpeciesDef | undefined): number {
  if (speciesDef?.startingShield !== undefined && Number.isFinite(speciesDef.startingShield)) {
    return Math.max(0, Math.floor(speciesDef.startingShield));
  }
  return 0;
}

function createStarterCreature(
  spec: StarterCreatureSpec,
  uidSeed: number,
  partyIndex: number,
  content?: ContentPack,
  codexBonusBp = 0,
): CreatureInstance {
  const speciesId = spec.speciesId.trim();
  const suffix = (uidSeed >>> 0).toString(16).padStart(8, '0');
  let rawAffixes: unknown;
  try { rawAffixes = spec.affixes; } catch { rawAffixes = undefined; }
  const affixes = sanitizeAffixes(rawAffixes as readonly string[] | undefined);

  const speciesDef: SpeciesDef | undefined = content?.species.find((s) => s.id === speciesId);
  let maxHpBp = 0;
  let atkBp = 0;
  let defBp = 0;
  let hpFlat = 0;
  let atkFlat = 0;
  let defFlat = 0;
  let spdFlat = 0;

  if (content !== undefined && affixes.length > 0) {
    const affixById =
      affixes.length > 8 ? new Map(content.affixes.map((a) => [a.id, a])) : undefined;
    for (const affixId of affixes) {
      const affixDef: AffixDef | undefined =
        affixById !== undefined ? affixById.get(affixId) : content.affixes.find((a) => a.id === affixId);
      const statMod = affixDef?.statMod;
      if (statMod !== undefined) {
        maxHpBp += safeFiniteInt(statMod.maxHpBp, MIN_STAT_BP, MAX_STAT_BP);
        atkBp += safeFiniteInt(statMod.atkBp, MIN_STAT_BP, MAX_STAT_BP);
        defBp += safeFiniteInt(statMod.defBp, MIN_STAT_BP, MAX_STAT_BP);
        hpFlat += safeFiniteInt(statMod.hpFlat, -MAX_SAFE_STAT, MAX_SAFE_STAT);
        atkFlat += safeFiniteInt(statMod.atkFlat, -MAX_SAFE_STAT, MAX_SAFE_STAT);
        defFlat += safeFiniteInt(statMod.defFlat, -MAX_SAFE_STAT, MAX_SAFE_STAT);
        spdFlat += safeFiniteInt(statMod.spdFlat, -MAX_SAFE_STAT, MAX_SAFE_STAT);
      }
    }
  }

  const safeCodexBp =
    typeof codexBonusBp === 'number' && Number.isFinite(codexBonusBp) && codexBonusBp > 0
      ? Math.min(1000, Math.floor(codexBonusBp))
      : 0;

  const speciesHp =
    speciesDef !== undefined && Number.isFinite(speciesDef.baseStats.maxHp)
      ? Math.max(1, Math.min(MAX_SAFE_STAT, Math.floor(speciesDef.baseStats.maxHp)))
      : 36;
  const speciesAtk =
    speciesDef !== undefined && Number.isFinite(speciesDef.baseStats.atk)
      ? Math.max(1, Math.min(MAX_SAFE_STAT, Math.floor(speciesDef.baseStats.atk)))
      : 10;
  const speciesDefVal =
    speciesDef !== undefined && Number.isFinite(speciesDef.baseStats.def)
      ? Math.max(0, Math.min(MAX_SAFE_STAT, Math.floor(speciesDef.baseStats.def)))
      : 6;
  const speciesSpd =
    speciesDef !== undefined && Number.isFinite(speciesDef.baseStats.spd)
      ? Math.max(1, Math.min(MAX_SAFE_STAT, Math.floor(speciesDef.baseStats.spd)))
      : 8;

  const baseMaxHp = Math.max(1, Math.min(MAX_SAFE_STAT, speciesHp + hpFlat));
  const baseAtk = Math.max(1, Math.min(MAX_SAFE_STAT, speciesAtk + atkFlat));
  const baseDef = Math.max(0, Math.min(MAX_SAFE_STAT, speciesDefVal + defFlat));

  const maxHp = applyBp(baseMaxHp, maxHpBp + safeCodexBp, 1);
  const atk = applyBp(baseAtk, atkBp + safeCodexBp, 1);
  const def = applyBp(baseDef, defBp + safeCodexBp, 0);
  const spd = Math.max(1, Math.min(MAX_SAFE_STAT, speciesSpd + spdFlat));

  const fallbackProfile =
    speciesDef === undefined ? resolveFallbackSpeciesProfile(speciesId) : undefined;

  return {
    uid: `beast_${suffix}`,
    speciesId,
    element: speciesDef?.element ?? fallbackProfile?.element ?? 'water',
    clan: speciesDef?.clan ?? fallbackProfile?.clan ?? 'echo',
    row: partyIndex === 0 ? 'front' : 'back',
    level: 1,
    hp: maxHp,
    maxHp,
    shield: resolveStartingShield(speciesDef),
    atk,
    def,
    spd,
    charge: 1,
    maxCharge: DEFAULT_MAX_CHARGE,
    weakness: 0,
    hostility: speciesDef !== undefined ? Math.max(0, Math.floor(speciesDef.baseHostility)) : 0,
    skillIds: speciesDef !== undefined ? [...speciesDef.skillIds] : [],
    affixes,
    statuses: [],
  };
}

function resolveRelicMaxHpDeltaBp(relicId: string, content?: ContentPack): number {
  if (content === undefined || !Array.isArray(content.relics) || content.relics.length === 0) {
    return 0;
  }
  const def = content.relics.find(
    (r) => r != null && typeof r.id === 'string' && r.id.trim() === relicId,
  );
  if (def === undefined) {
    return 0;
  }
  const triggers = def.downside !== undefined ? [...def.effects, def.downside] : def.effects;
  let rawDeltaBp = 0;
  for (const trig of triggers) {
    if (trig.op.op === 'modify_max_hp_bp') {
      rawDeltaBp += safeFiniteInt(trig.op.value, -5000, 10000);
    }
  }
  return safeFiniteInt(rawDeltaBp, -5000, 10000);
}

function undoRelicMaxHpDeltaBp(currentMaxHp: number, maxHpDeltaBp: number): number {
  const safeCurrent = Math.max(1, Math.min(MAX_SAFE_STAT, Math.floor(currentMaxHp)));
  if (maxHpDeltaBp === 0) {
    return safeCurrent;
  }
  const factor = 10000 + maxHpDeltaBp;
  if (factor <= 0) {
    return safeCurrent;
  }
  const halfFactor = Math.floor(factor / 2);
  return Math.max(
    1,
    Math.min(MAX_SAFE_STAT, Math.floor((safeCurrent * 10000 + halfFactor) / factor)),
  );
}

const VALID_RESTART_ELEMENTS: ReadonlySet<string> = new Set([
  'metal',
  'wood',
  'water',
  'fire',
  'earth',
]);
const VALID_RESTART_CLANS: ReadonlySet<string> = new Set([
  'corrode',
  'seal',
  'echo',
  'ember',
]);

const MAX_RESTART_UNIT_STAT = 100000000;

function isLivingMember(
  member: CreatureInstance | null | undefined,
): member is CreatureInstance {
  return member != null && Number.isFinite(member.hp) && member.hp > 0;
}

function isBoundedRestartInt(value: unknown, min: number, max: number): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    !Object.is(value, -0) &&
    value >= min &&
    value <= max
  );
}

function isRebuiltFromBaseOnRestart(member: CreatureInstance, content?: ContentPack): boolean {
  if (content === undefined) {
    return false;
  }
  if (content.species.some((s) => s.id === member.speciesId)) {
    return true;
  }
  return (
    resolveFallbackSpeciesProfile(member.speciesId) !== undefined &&
    (!Array.isArray(member.skillIds) || member.skillIds.length === 0)
  );
}

function resetCreatureForRestart(
  member: CreatureInstance,
  uidSeed: number,
  partyIndex: number,
  content?: ContentPack,
  codexBonusBp = 0,
  nonStartingActiveRelicIds?: readonly string[],
): CreatureInstance {
  const safeAffixes = Array.isArray(member.affixes) ? member.affixes : [];
  if (isRebuiltFromBaseOnRestart(member, content)) {
    return createStarterCreature(
      { speciesId: member.speciesId, affixes: safeAffixes },
      uidSeed,
      partyIndex,
      content,
      codexBonusBp,
    );
  }
  const suffix = (uidSeed >>> 0).toString(16).padStart(8, '0');
  const gainedLevels = Math.max(0, Math.floor(member.level) - 1);
  let baseMaxHp = Math.max(1, member.maxHp - gainedLevels * FLOOR_GROWTH_MAX_HP);
  if (
    content !== undefined &&
    nonStartingActiveRelicIds !== undefined &&
    nonStartingActiveRelicIds.length > 0
  ) {
    for (let i = nonStartingActiveRelicIds.length - 1; i >= 0; i -= 1) {
      const relicId = nonStartingActiveRelicIds[i];
      if (relicId === undefined) {
        continue;
      }
      const deltaBp = resolveRelicMaxHpDeltaBp(relicId, content);
      if (deltaBp !== 0) {
        baseMaxHp = undoRelicMaxHpDeltaBp(baseMaxHp, deltaBp);
      }
    }
  }
  const baseAtk = Math.max(1, member.atk - gainedLevels * FLOOR_GROWTH_ATK);
  const baseDef = Math.max(0, member.def - gainedLevels * FLOOR_GROWTH_DEF);
  return {
    uid: `beast_${suffix}`,
    speciesId: member.speciesId,
    element: member.element,
    clan: member.clan,
    row: partyIndex === 0 ? 'front' : 'back',
    level: 1,
    hp: baseMaxHp,
    maxHp: baseMaxHp,
    shield: 0,
    atk: baseAtk,
    def: baseDef,
    spd: member.spd,
    charge: 1,
    maxCharge: DEFAULT_MAX_CHARGE,
    weakness: 0,
    hostility: member.hostility,
    skillIds: Array.isArray(member.skillIds) ? [...member.skillIds] : [],
    affixes: [...safeAffixes],
    statuses: [],
  };
}

function hasPendingShrineOffer(state: RunState): state is RunState & {
  readonly pendingShrineOffer: ShrineOffer;
} {
  return state.pendingShrineOffer !== undefined && state.pendingShrineOffer !== null;
}

function omitPendingShrineOffer(state: RunState): RunState {
  if (!('pendingShrineOffer' in state)) {
    return state;
  }
  const { pendingShrineOffer: _cleared, ...rest } = state;
  return rest;
}

function hasPendingSanctuary(state: RunState): state is RunState & {
  readonly pendingSanctuaryId: string;
} {
  return (
    state.sanctuaryMode === true &&
    typeof state.pendingSanctuaryId === 'string' &&
    state.pendingSanctuaryId.trim().length > 0
  );
}

function omitPendingSanctuaryId(state: RunState): RunState {
  if (!('pendingSanctuaryId' in state)) {
    return state;
  }
  const { pendingSanctuaryId: _cleared, ...rest } = state;
  return rest;
}

function hasPendingVault(state: RunState): state is RunState & {
  readonly pendingVaultId: string;
} {
  return (
    state.vaultMode === true &&
    typeof state.pendingVaultId === 'string' &&
    state.pendingVaultId.trim().length > 0
  );
}

function omitPendingVaultId(state: RunState): RunState {
  if (!('pendingVaultId' in state)) {
    return state;
  }
  const { pendingVaultId: _cleared, ...rest } = state;
  return rest;
}

function hasPendingAltar(state: RunState): state is RunState & {
  readonly pendingAltarId: string;
} {
  return (
    state.altarMode === true &&
    typeof state.pendingAltarId === 'string' &&
    state.pendingAltarId.trim().length > 0
  );
}

function omitPendingAltarId(state: RunState): RunState {
  if (!('pendingAltarId' in state)) {
    return state;
  }
  const { pendingAltarId: _cleared, ...rest } = state;
  return rest;
}

function hasPendingEliteTrial(state: RunState): state is RunState & {
  readonly pendingEliteTrialId: string;
} {
  return (
    state.eliteTrialMode === true &&
    typeof state.pendingEliteTrialId === 'string' &&
    state.pendingEliteTrialId.trim().length > 0
  );
}

function omitPendingEliteTrialId(state: RunState): RunState {
  if (!('pendingEliteTrialId' in state)) {
    return state;
  }
  const { pendingEliteTrialId: _cleared, ...rest } = state;
  return rest;
}

function hasPendingBattleReward(state: RunState): state is RunState & {
  readonly pendingBattleReward: BattleRewardOffer;
} {
  return (
    state.battleRewardMode === true &&
    state.pendingBattleReward !== undefined &&
    state.pendingBattleReward !== null
  );
}

function omitPendingBattleReward(state: RunState): RunState {
  if (!('pendingBattleReward' in state)) {
    return state;
  }
  const { pendingBattleReward: _cleared, ...rest } = state;
  return rest;
}

const OPT_IN_RUN_MODE_KEYS = [
  'shrineChoiceMode',
  'sanctuaryMode',
  'vaultMode',
  'altarMode',
  'eliteTrialMode',
  'secretRoomMode',
  'trapMode',
  'floorThemeMode',
  'dedupeFloorEncounters',
  'battleRewardMode',
  'relicSynergyMode',
] as const;

function stripExplorePendingAndFalseFlags(state: RunState): RunState {
  let cleaned = omitPendingBattleReward(
    omitPendingEliteTrialId(
      omitPendingAltarId(
        omitPendingVaultId(omitPendingSanctuaryId(omitPendingShrineOffer(state))),
      ),
    ),
  );
  let hasFalseFlag = false;
  for (const key of OPT_IN_RUN_MODE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(cleaned, key) && cleaned[key] !== true) {
      hasFalseFlag = true;
      break;
    }
  }
  if (!hasFalseFlag) {
    return cleaned;
  }
  const mutable: Record<string, unknown> = { ...cleaned };
  for (const key of OPT_IN_RUN_MODE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(mutable, key) && mutable[key] !== true) {
      delete mutable[key];
    }
  }
  cleaned = mutable as unknown as RunState;
  return cleaned;
}

function battleRewardRarityRank(rarity: Rarity): number {
  switch (rarity) {
    case 'boss':
      return 3;
    case 'rare':
      return 2;
    case 'uncommon':
      return 1;
    case 'common':
    default:
      return 0;
  }
}

function pickDeterministicRelicsFromBucket(
  sortedBucket: readonly string[],
  count: number,
  seed: number,
  floor: number,
  encounterId: string,
  slotOffset: number,
): readonly string[] {
  if (count <= 0 || sortedBucket.length === 0) {
    return [];
  }
  const pool = [...sortedBucket];
  const take = Math.min(count, pool.length);
  const picked: string[] = [];
  for (let i = 0; i < take; i += 1) {
    const h = hashEncounterSelectionUint32(
      seed,
      floor,
      `${encounterId}:battle_reward:${String(slotOffset + i)}`,
      'battle_reward',
    );
    const remaining = pool.length - i;
    const pickIdx = i + (h % remaining);
    const chosen = pool[pickIdx];
    const atI = pool[i];
    if (chosen !== undefined && atI !== undefined) {
      pool[pickIdx] = atI;
      pool[i] = chosen;
      picked.push(chosen);
    }
  }
  return picked;
}

function sanitizeRelicContentPack(content?: ContentPack): ContentPack | undefined {
  if (content === undefined || !Array.isArray(content.relics)) {
    return content;
  }
  const raw = content.relics;
  let needsCompact = false;
  for (let i = 0; i < raw.length; i += 1) {
    if (!(i in raw)) {
      needsCompact = true;
      break;
    }
    const r = raw[i];
    if (r == null || typeof r !== 'object' || Array.isArray(r) || typeof r.id !== 'string') {
      needsCompact = true;
      break;
    }
  }
  if (!needsCompact) {
    return content;
  }
  const cleanRelics: RelicDef[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    if (i in raw) {
      const r = raw[i];
      if (r != null && typeof r === 'object' && !Array.isArray(r) && typeof r.id === 'string') {
        cleanRelics.push(r);
      }
    }
  }
  return { ...content, relics: cleanRelics };
}

function collectHeldRelicIds(
  relics: readonly RelicInstance[] | undefined,
  trim = true,
): Set<string> {
  const held = new Set<string>();
  if (!Array.isArray(relics)) {
    return held;
  }
  for (let i = 0; i < relics.length; i += 1) {
    if (!(i in relics)) {
      continue;
    }
    const r = relics[i];
    if (r != null && typeof r.id === 'string') {
      const id = trim ? r.id.trim() : r.id;
      if (id.length > 0) {
        held.add(id);
      }
    }
  }
  return held;
}

function buildBattleRewardRelicIds(
  seed: number,
  floor: number,
  encounterId: string,
  source: BattleRewardSource,
  relics: readonly RelicInstance[],
  content?: ContentPack,
  rarePreferred = false,
): readonly string[] {
  if (content === undefined || !Array.isArray(content.relics) || content.relics.length === 0) {
    return [];
  }
  const heldIds = collectHeldRelicIds(relics, true);
  const rawEntries: { readonly id: string; readonly rarity: Rarity }[] = [];
  for (const relic of content.relics) {
    if (relic == null || typeof relic.id !== 'string') {
      continue;
    }
    const trimmed = relic.id.trim();
    if (trimmed.length === 0 || isUnsafeCodexKey(trimmed) || heldIds.has(trimmed)) {
      continue;
    }
    rawEntries.push({ id: trimmed, rarity: relic.rarity });
  }
  if (rawEntries.length === 0) {
    return [];
  }

  // Canonical UTF-16 sort guarantees 100% content.relics array-order invariance (even with duplicate IDs).
  rawEntries.sort((a, b) => {
    const idCmp = compareCodeUnits(a.id, b.id);
    if (idCmp !== 0) {
      return idCmp;
    }
    return battleRewardRarityRank(b.rarity) - battleRewardRarityRank(a.rarity);
  });

  const uniqueUnowned: { readonly id: string; readonly rarity: Rarity }[] = [];
  let lastId = '';
  for (const entry of rawEntries) {
    if (entry.id !== lastId) {
      lastId = entry.id;
      uniqueUnowned.push(entry);
    }
  }
  if (uniqueUnowned.length === 0) {
    return [];
  }

  const targetCount = Math.max(
    1,
    Math.min(3, source === 'boss' ? BATTLE_REWARD_BOSS_CHOICES : BATTLE_REWARD_ELITE_CHOICES),
  );

  const buckets: readonly (readonly string[])[] =
    source === 'boss' || rarePreferred
      ? [
          uniqueUnowned
            .filter((r) => r.rarity === 'rare' || r.rarity === 'boss')
            .map((r) => r.id),
          uniqueUnowned.filter((r) => r.rarity === 'uncommon').map((r) => r.id),
          uniqueUnowned.filter((r) => r.rarity === 'common').map((r) => r.id),
        ]
      : [
          uniqueUnowned
            .filter((r) => r.rarity === 'uncommon' || r.rarity === 'rare' || r.rarity === 'boss')
            .map((r) => r.id),
          uniqueUnowned.filter((r) => r.rarity === 'common').map((r) => r.id),
        ];

  const selected: string[] = [];
  for (const bucket of buckets) {
    const needed = targetCount - selected.length;
    if (needed <= 0) {
      break;
    }
    if (bucket.length === 0) {
      continue;
    }
    const drawn = pickDeterministicRelicsFromBucket(
      bucket,
      needed,
      seed,
      floor,
      encounterId,
      selected.length,
    );
    for (const id of drawn) {
      selected.push(id);
    }
  }
  return selected;
}

function attachBattleRewardForVictory(
  state: RunState,
  encounterId: string,
  content?: ContentPack,
  eliteTrialRewardKind?: EliteTrialRewardKind,
): RunState {
  if (state.battleRewardMode !== true || state.phase !== 'explore') {
    return state;
  }
  if (eliteTrialRewardKind !== undefined) {
    if (eliteTrialRewardKind !== 'rare_relic' || state.eliteTrialMode !== true) {
      return state;
    }
    const trial = Array.isArray(state.dungeon.eliteTrials)
      ? state.dungeon.eliteTrials.find((t) => t != null && t.id === encounterId)
      : undefined;
    if (trial === undefined || !trial.resolved || trial.rewardKind !== 'rare_relic') {
      return state;
    }
    const relicIds = buildBattleRewardRelicIds(
      state.seed,
      state.floor,
      trial.id,
      'elite',
      state.relics,
      content,
      true,
    );
    if (relicIds.length === 0) {
      return state;
    }
    const offer: BattleRewardOffer = {
      encounterId: trial.id,
      source: 'elite',
      relicIds,
    };
    const offeredEvent: SimEvent = {
      type: 'battle_reward_offered',
      encounterId: trial.id,
      source: 'elite',
      relicIds: [...relicIds],
    };
    return {
      ...omitPendingBattleReward(
        omitPendingEliteTrialId(
          omitPendingAltarId(
            omitPendingVaultId(omitPendingSanctuaryId(omitPendingShrineOffer(state))),
          ),
        ),
      ),
      pendingBattleReward: offer,
      lastEvents: [...state.lastEvents, offeredEvent],
    };
  }
  const encounter = state.dungeon.encounters.find((e) => e != null && e.id === encounterId);
  if (encounter === undefined || !encounter.resolved) {
    return state;
  }
  let source: BattleRewardSource;
  if (encounter.tier === 'elite') {
    source = 'elite';
  } else if (encounter.tier === 'boss' && state.floor < state.maxFloors) {
    source = 'boss';
  } else {
    return state;
  }
  const relicIds = buildBattleRewardRelicIds(
    state.seed,
    state.floor,
    encounter.id,
    source,
    state.relics,
    content,
  );
  if (relicIds.length === 0) {
    return state;
  }
  const offer: BattleRewardOffer = {
    encounterId: encounter.id,
    source,
    relicIds,
  };
  const offeredEvent: SimEvent = {
    type: 'battle_reward_offered',
    encounterId: encounter.id,
    source,
    relicIds: [...relicIds],
  };
  return {
    ...omitPendingBattleReward(
      omitPendingEliteTrialId(
        omitPendingAltarId(
          omitPendingVaultId(omitPendingSanctuaryId(omitPendingShrineOffer(state))),
        ),
      ),
    ),
    pendingBattleReward: offer,
    lastEvents: [...state.lastEvents, offeredEvent],
  };
}

function canonicalizeBossEncounterNodeSpecies(
  dungeon: DungeonFloor,
  encounterId: string,
  bossSpeciesId: string,
): DungeonFloor {
  if (
    dungeon == null ||
    !Array.isArray(dungeon.encounters) ||
    typeof encounterId !== 'string' ||
    typeof bossSpeciesId !== 'string' ||
    encounterId.length === 0 ||
    bossSpeciesId.length === 0
  ) {
    return dungeon;
  }
  let changed = false;
  const nextEncounters = dungeon.encounters.map((enc) => {
    if (
      enc != null &&
      typeof enc === 'object' &&
      enc.id === encounterId &&
      enc.tier === 'boss' &&
      enc.speciesId !== bossSpeciesId
    ) {
      changed = true;
      return { ...enc, speciesId: bossSpeciesId };
    }
    return enc;
  });
  return changed ? { ...dungeon, encounters: nextEncounters } : dungeon;
}

function isValidBattleObject(battle: unknown): battle is NonNullable<RunState['battle']> {
  try { return battle !== null && typeof battle === 'object' && !Array.isArray(battle); } catch { return false; }
}

function canonicalizeResolvedBossEncounter(
  prevState: RunState,
  nextState: RunState,
): RunState {
  if (
    prevState.phase !== 'battle' ||
    !isValidBattleObject(prevState.battle) ||
    !prevState.battle.isBoss ||
    prevState.battle.bossState == null ||
    typeof prevState.battle.bossState !== 'object' ||
    typeof prevState.battle.encounterId !== 'string' ||
    !Array.isArray(prevState.battle.enemies) ||
    nextState.battle !== null ||
    nextState.phase === 'gameover' ||
    nextState.stats.battlesWon <= prevState.stats.battlesWon
  ) {
    return nextState;
  }
  const bossUid =
    typeof prevState.battle.bossState.bossUid === 'string'
      ? prevState.battle.bossState.bossUid
      : '';
  const bossEnemy =
    (bossUid.length > 0
      ? prevState.battle.enemies.find((enemy) => enemy != null && enemy.uid === bossUid)
      : undefined) ?? prevState.battle.enemies.find((enemy) => enemy != null);
  const canonicalSpeciesId =
    bossEnemy != null && typeof bossEnemy.speciesId === 'string'
      ? bossEnemy.speciesId.trim()
      : '';
  if (canonicalSpeciesId.length === 0) {
    return nextState;
  }
  const nextDungeon = canonicalizeBossEncounterNodeSpecies(
    nextState.dungeon,
    prevState.battle.encounterId,
    canonicalSpeciesId,
  );
  return nextDungeon === nextState.dungeon ? nextState : { ...nextState, dungeon: nextDungeon };
}

function refreshSteleBrazierVisibilityOnExploreReturn(state: RunState): RunState {
  if (state.phase !== 'explore' || state.floorThemeMode !== true) {
    return state;
  }
  const safeTheme = readSafeFloorTheme(state);
  if (safeTheme === null) {
    return state;
  }
  const litDungeon = applyFloorThemeExploreVisibility(state.dungeon, safeTheme);
  if (!isAlivePlainFloorThemeObject(safeTheme)) {
    return cloneRunStateWithOverrides(
      state,
      litDungeon === state.dungeon ? {} : { dungeon: litDungeon },
      undefined,
      'floorTheme',
    );
  }
  return litDungeon === state.dungeon
    ? state
    : cloneRunStateWithOverrides(state, { dungeon: litDungeon }, { floorTheme: safeTheme });
}

function disperseFinalFloorNonBossEncounters(state: RunState): RunState {
  if (
    state.phase !== 'explore' ||
    state.battle !== null ||
    !Number.isSafeInteger(state.floor) ||
    !Number.isSafeInteger(state.maxFloors) ||
    state.maxFloors <= 0 ||
    state.floor < state.maxFloors ||
    state.dungeon == null ||
    state.dungeon.isBossFloor !== true ||
    state.dungeon.stairsUnlocked !== true ||
    !Array.isArray(state.dungeon.encounters) ||
    state.dungeon.encounters.length === 0
  ) {
    return state;
  }
  let hasResolvedBoss = false;
  for (const enc of state.dungeon.encounters) {
    if (enc == null || typeof enc !== 'object') {
      continue;
    }
    if (enc.tier === 'boss') {
      if (enc.resolved !== true) {
        return state;
      }
      hasResolvedBoss = true;
    }
  }
  if (!hasResolvedBoss) {
    return state;
  }
  const dispersedIds: string[] = [];
  let changed = false;
  const nextEncounters = state.dungeon.encounters.map((enc) => {
    if (
      enc != null &&
      typeof enc === 'object' &&
      typeof enc.id === 'string' &&
      enc.id.length > 0 &&
      enc.tier !== 'boss' &&
      enc.resolved === false
    ) {
      changed = true;
      dispersedIds.push(enc.id);
      const { disengageGraceSteps: _omittedGrace, ...restEnc } = enc;
      void _omittedGrace;
      return {
        ...restEnc,
        resolved: true,
        aiState: 'idle' as const,
      };
    }
    return enc;
  });
  if (!changed || dispersedIds.length === 0) {
    return state;
  }
  const dispersedEvent: SimEvent = {
    type: 'encounters_dispersed',
    floor: state.floor,
    count: dispersedIds.length,
    encounterIds: dispersedIds,
  };
  return {
    ...state,
    dungeon: {
      ...state.dungeon,
      encounters: nextEncounters,
    },
    lastEvents: [...state.lastEvents, dispersedEvent],
  };
}

function disperseFinalFloorEncountersAfterBossVictory(
  prevState: RunState,
  nextState: RunState,
): RunState {
  if (
    prevState.phase !== 'battle' ||
    !isValidBattleObject(prevState.battle) ||
    prevState.battle.isBoss !== true ||
    prevState.battle.eliteTrialId !== undefined ||
    nextState.phase !== 'explore' ||
    nextState.battle !== null ||
    nextState.stats.battlesWon <= prevState.stats.battlesWon
  ) {
    return nextState;
  }
  return disperseFinalFloorNonBossEncounters(nextState);
}

function maybeAttachBattleReward(
  prevState: RunState,
  nextState: RunState,
  content?: ContentPack,
): RunState {
  const canonicalNext = refreshSteleBrazierVisibilityOnExploreReturn(
    disperseFinalFloorEncountersAfterBossVictory(
      prevState,
      canonicalizeResolvedBossEncounter(prevState, nextState),
    ),
  );
  if (
    prevState.battleRewardMode !== true ||
    prevState.phase !== 'battle' ||
    !isValidBattleObject(prevState.battle) ||
    canonicalNext.phase !== 'explore' ||
    canonicalNext.battle !== null ||
    canonicalNext.stats.battlesWon <= prevState.stats.battlesWon
  ) {
    return canonicalNext;
  }
  const trialRewardKind =
    prevState.battle.eliteTrialId !== undefined
      ? prevState.battle.eliteTrialRewardKind
      : undefined;
  return attachBattleRewardForVictory(
    canonicalNext,
    prevState.battle.encounterId,
    content,
    trialRewardKind,
  );
}

function acquireExploreRelic(
  state: RunState,
  chosenId: string,
  content?: ContentPack,
): {
  readonly dungeon: DungeonFloor;
  readonly party: PartyState;
  readonly relics: readonly RelicInstance[];
} {
  const safeContent = sanitizeRelicContentPack(content);
  const cleanRelics = compactRelicList(state.relics);
  const normalizedChosenId = chosenId.trim();
  const alreadyHeld = cleanRelics.some((r) => r.id === normalizedChosenId);
  if (normalizedChosenId.length === 0 || alreadyHeld) {
    return {
      dungeon: state.dungeon,
      party: state.party,
      relics: cleanRelics,
    };
  }
  const nextRelics: readonly RelicInstance[] = [
    ...cleanRelics,
    {
      id: normalizedChosenId,
      active: true,
      charges: 0,
      maxCharges: null,
      triggeredCount: 0,
    },
  ];
  const nextParty = applyRelicPickupMaxHpMod(state.party, normalizedChosenId, safeContent);
  const nextDungeon = applyRelicVisionRadius(
    state.dungeon,
    nextRelics,
    nextParty,
    safeContent,
    state.floorThemeMode === true,
    state.floorTheme,
    state.altarMode === true,
  );
  return {
    dungeon: nextDungeon,
    party: nextParty,
    relics: nextRelics,
  };
}

function clampTrapInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  const floored = Math.floor(value);
  const clamped = floored < min ? min : floored > max ? max : floored;
  return clamped === 0 ? 0 : clamped;
}

function initializeFloorTheme(
  dungeon: DungeonFloor,
): {
  readonly dungeon: DungeonFloor;
  readonly floorTheme: FloorThemeRuntimeState;
} {
  const profile = getFloorStructuralProfile(dungeon.floorIndex);
  if (profile.ruleId === 'stele_mist') {
    const steleBraziers = createSteleBraziers(dungeon);
    const litDungeon = applySteleBrazierVisibility(dungeon, steleBraziers);
    return {
      dungeon: litDungeon,
      floorTheme: {
        ruleId: profile.ruleId,
        turn: 0,
        ...(steleBraziers.length > 0 ? { steleBraziers } : {}),
      },
    };
  }
  if (profile.ruleId === 'patrol_lantern') {
    const patrolLanterns = createPatrolLanterns(dungeon);
    const litDungeon = applyPatrolLanternVisibility(dungeon, patrolLanterns);
    return {
      dungeon: litDungeon,
      floorTheme: {
        ruleId: profile.ruleId,
        turn: 0,
        patrolLanterns,
      },
    };
  }
  if (profile.ruleId === 'corrode_tide') {
    const corrodeTide = registerSimOwnedCorrodeTideMask(evaluateCorrodeTide(dungeon, 0));
    return {
      dungeon,
      floorTheme: {
        ruleId: profile.ruleId,
        turn: 0,
        corrodeTide,
      },
    };
  }
  if (profile.ruleId === 'standard_lantern') {
    return initializeStandardLanternTheme(dungeon);
  }
  return {
    dungeon,
    floorTheme: { ruleId: profile.ruleId, turn: 0 },
  };
}

const SIM_OWNED_CORRODE_TIDE_MASKS = new WeakSet<readonly boolean[]>();

function registerSimOwnedCorrodeTideMask(tide: CorrodeTideTileState): CorrodeTideTileState {
  SIM_OWNED_CORRODE_TIDE_MASKS.add(tide.floodedMask);
  return tide;
}

function inspectSafeCorrodeTideMask(
  mask: unknown,
  expectedLength: number,
  playerIdx: number,
): { readonly mask: readonly boolean[]; readonly playerTileFlooded: boolean } | null {
  if (
    !Number.isSafeInteger(expectedLength) ||
    expectedLength < 0 ||
    expectedLength > 1_000_000
  ) {
    return null;
  }
  if (mask === null || mask === undefined || typeof mask !== 'object') {
    return null;
  }
  try {
    if (!Array.isArray(mask)) {
      return null;
    }
    if (Object.getPrototypeOf(mask) !== Array.prototype) {
      return null;
    }
    const lenDesc = Object.getOwnPropertyDescriptor(mask, 'length');
    if (
      lenDesc === undefined ||
      !('value' in lenDesc) ||
      lenDesc.enumerable !== false ||
      lenDesc.configurable !== false ||
      lenDesc.value !== expectedLength
    ) {
      return null;
    }
    if (mask.length !== expectedLength) {
      return null;
    }
    if (Object.keys(mask).length !== expectedLength) {
      return null;
    }
    if (Object.getOwnPropertyNames(mask).length !== expectedLength + 1) {
      return null;
    }
    if (Object.getOwnPropertySymbols(mask).length !== 0) {
      return null;
    }
    const isSimOwned = SIM_OWNED_CORRODE_TIDE_MASKS.has(mask as readonly boolean[]);
    const cloned = isSimOwned ? null : new Array<boolean>(expectedLength);
    let playerTileFlooded = false;
    for (let i = 0; i < expectedLength; i += 1) {
      const desc = Object.getOwnPropertyDescriptor(mask, i);
      if (
        desc === undefined ||
        !('value' in desc) ||
        desc.enumerable !== true ||
        (desc.value !== true && desc.value !== false)
      ) {
        return null;
      }
      const liveVal: unknown = mask[i];
      if (liveVal !== desc.value) {
        return null;
      }
      if (cloned !== null) {
        cloned[i] = desc.value;
      }
      if (i === playerIdx) {
        playerTileFlooded = desc.value;
      }
    }
    if (cloned !== null) {
      if (mask.length !== expectedLength) {
        return null;
      }
      SIM_OWNED_CORRODE_TIDE_MASKS.add(cloned);
      return { mask: cloned, playerTileFlooded };
    }
    return { mask: mask as readonly boolean[], playerTileFlooded };
  } catch {
    return null;
  }
}

function advanceFloorThemeStep(
  state: RunState,
  nextFloor: DungeonFloor,
): {
  readonly state: RunState;
  readonly dungeon: DungeonFloor;
  readonly events: readonly SimEvent[];
} {
  if (state.floorThemeMode !== true) {
    return { state, dungeon: nextFloor, events: [] };
  }
  const currentTheme = readSafeFloorTheme(state);
  if (currentTheme === null) {
    return {
      state: cloneRunStateWithOverrides(state, {}, undefined, 'floorTheme'),
      dungeon: nextFloor,
      events: [],
    };
  }
  const themeRuleId = readSafeThemeRuleId(currentTheme);
  const nextTurn = safeFiniteInt(readSafeThemeTurn(currentTheme), 0, MAX_SAFE_STAT) + 1;
  if (themeRuleId === 'standard_lantern') {
    return advanceStandardLanternThemeStep(state, currentTheme, nextFloor, nextTurn);
  }
  if (themeRuleId === 'stele_mist') {
    const safeBraziers = snapshotSafeSteleBraziers(currentTheme);
    return advanceSteleMistThemeStepWithBraziers(state, safeBraziers, nextFloor, nextTurn);
  }

  if (themeRuleId === 'patrol_lantern') {
    const safeLanterns = snapshotSafePatrolLanterns(currentTheme);
    const nextLanterns =
      safeLanterns !== undefined && safeLanterns.length > 0
        ? advancePatrolLanterns(safeLanterns, 1)
        : [];
    const litFloor = applyPatrolLanternVisibility(nextFloor, nextLanterns);
    return {
      state: cloneRunStateWithOverrides(state, {
        floorTheme: {
          ruleId: 'patrol_lantern',
          turn: nextTurn,
          patrolLanterns: nextLanterns,
        },
      }),
      dungeon: litFloor,
      events: [],
    };
  }

  if (themeRuleId === 'corrode_tide') {
    const width = nextFloor.width;
    const height = nextFloor.height;
    const expectedTiles = width * height;
    const px = nextFloor.playerPos.x;
    const py = nextFloor.playerPos.y;
    const playerIdx =
      typeof width === 'number' &&
      typeof height === 'number' &&
      Number.isInteger(width) &&
      Number.isInteger(height) &&
      width > 0 &&
      height > 0 &&
      typeof px === 'number' &&
      typeof py === 'number' &&
      Number.isInteger(px) &&
      Number.isInteger(py) &&
      px >= 0 &&
      px < width &&
      py >= 0 &&
      py < height
        ? py * width + px
        : -1;
    const safePrevTide = readSafeValidCorrodeTide(currentTheme, expectedTiles, playerIdx);
    let nextTide: CorrodeTideTileState;
    let playerTileFlooded = false;
    if (safePrevTide !== null) {
      const advancedTide = advanceCorrodeTide(safePrevTide.tide, nextTurn);
      let advancedIntact = false;
      try {
        advancedIntact =
          advancedTide.floodedMask === safePrevTide.tide.floodedMask &&
          advancedTide.period === safePrevTide.tide.period &&
          advancedTide.turn === nextTurn &&
          (advancedTide.phase === 'calm' ||
            advancedTide.phase === 'warning' ||
            advancedTide.phase === 'surge') &&
          Array.isArray(advancedTide.floodedMask) &&
          advancedTide.floodedMask.length === expectedTiles;
      } catch {
        advancedIntact = false;
      }
      if (advancedIntact) {
        nextTide = advancedTide;
        playerTileFlooded = safePrevTide.playerTileFlooded;
      } else {
        nextTide = registerSimOwnedCorrodeTideMask(evaluateCorrodeTide(nextFloor, nextTurn));
        playerTileFlooded = isTileUnderCorrodeTide(nextTide, px, py, width);
      }
    } else {
      nextTide = registerSimOwnedCorrodeTideMask(evaluateCorrodeTide(nextFloor, nextTurn));
      playerTileFlooded = isTileUnderCorrodeTide(nextTide, px, py, width);
    }
    const nextFloorTheme: FloorThemeRuntimeState = {
      ruleId: 'corrode_tide',
      turn: nextTurn,
      corrodeTide: nextTide,
    };

    if (nextTide.phase === 'surge' && playerTileFlooded) {
      const safeFloor = safeFiniteInt(state.floor, 1, 1000);
      const activeMember = state.party.members[state.party.activeIndex];
      const targetIdx =
        isLivingMember(activeMember)
          ? state.party.activeIndex
          : state.party.members.findIndex((m) => isLivingMember(m));
      const targetMember = targetIdx >= 0 ? state.party.members[targetIdx] : undefined;
      const actorUid: string | null = targetMember != null ? targetMember.uid : null;
      const hp = targetMember != null ? targetMember.hp : 0;
      const rawDamage = clampTrapInt(
        CORRODE_TIDE_BASE_DAMAGE + safeFloor,
        1,
        CORRODE_TIDE_MAX_DAMAGE,
      );
      const damage = hp > 1 ? Math.min(hp - 1, rawDamage) : 0;

      let nextParty = state.party;
      if (targetMember !== undefined && damage > 0) {
        const resultingHp = Math.max(1, targetMember.hp - damage);
        nextParty = {
          ...state.party,
          members: state.party.members.map((m, idx) =>
            idx === targetIdx ? { ...m, hp: resultingHp } : m,
          ),
        };
      }
      const nextStats =
        damage > 0
          ? {
              ...state.stats,
              damageTaken: Math.min(
                Number.MAX_SAFE_INTEGER,
                sanitizeSafeNonNegStatInt(state.stats.damageTaken) +
                  sanitizeSafeNonNegStatInt(damage),
              ),
            }
          : state.stats;

      const surgeEvent: SimEvent = {
        type: 'corrode_tide_surge',
        pos: { x: nextFloor.playerPos.x, y: nextFloor.playerPos.y },
        actorUid,
        damage,
        floorTurn: nextTurn,
      };
      return {
        state: cloneRunStateWithOverrides(state, {
          party: nextParty,
          stats: nextStats,
          floorTheme: nextFloorTheme,
        }),
        dungeon: nextFloor,
        events: [surgeEvent],
      };
    }

    return {
      state: cloneRunStateWithOverrides(state, {
        floorTheme: nextFloorTheme,
      }),
      dungeon: nextFloor,
      events: [],
    };
  }

  const fallbackRuleId = themeRuleId === 'bell_echo' ? ('bell_echo' as const) : ('standard_lantern' as const);
  return {
    state: cloneRunStateWithOverrides(state, {
      floorTheme: {
        ruleId: fallbackRuleId,
        turn: nextTurn,
      },
    }),
    dungeon: nextFloor,
    events: [],
  };
}

function resolveTrapTrigger(
  state: RunState,
  floor: DungeonFloor,
  trap: TrapNode,
): {
  readonly dungeon: DungeonFloor;
  readonly party: PartyState;
  readonly floorHostility: number;
  readonly damageTakenDelta: number;
  readonly event: Extract<SimEvent, { readonly type: 'trap_triggered' }>;
} {
  const rawTriggeredFloor = markTrapTriggered(floor, trap.id);
  const triggeredFloor: DungeonFloor =
    !trap.visible && rawTriggeredFloor.traps !== undefined
      ? {
          ...rawTriggeredFloor,
          traps: rawTriggeredFloor.traps.map((t) =>
            t != null && t.id === trap.id && !t.visible ? { ...t, visible: true } : t,
          ),
        }
      : rawTriggeredFloor;
  const safeFloor = safeFiniteInt(state.floor, 1, 1000);
  const activeMember = state.party.members[state.party.activeIndex];
  const targetIdx =
    isLivingMember(activeMember)
      ? state.party.activeIndex
      : state.party.members.findIndex((m) => isLivingMember(m));
  const targetMember = targetIdx >= 0 ? state.party.members[targetIdx] : undefined;
  const actorUid: string | null = targetMember != null ? targetMember.uid : null;
  const hp = targetMember != null ? targetMember.hp : 0;

  let damage = 0;
  let chargeGained = 0;
  let hostilityDelta = 0;

  if (trap.kind === 'spike_plate') {
    const rawDamage = clampTrapInt(
      TRAP_SPIKE_BASE_DAMAGE + safeFloor * TRAP_SPIKE_FLOOR_SCALE,
      1,
      TRAP_SPIKE_MAX_DAMAGE,
    );
    damage = hp > 1 ? Math.min(hp - 1, rawDamage) : 0;
  } else if (trap.kind === 'ember_vent') {
    const rawDamage = clampTrapInt(
      TRAP_EMBER_BASE_DAMAGE + safeFloor,
      1,
      TRAP_EMBER_MAX_DAMAGE,
    );
    damage = hp > 1 ? Math.min(hp - 1, rawDamage) : 0;
    if (targetMember !== undefined) {
      const nextCharge = Math.min(
        targetMember.maxCharge,
        targetMember.charge + TRAP_EMBER_CHARGE_GAIN,
      );
      chargeGained = Math.max(0, nextCharge - targetMember.charge);
    }
  } else {
    const rawDamage = clampTrapInt(
      TRAP_CORRODE_BASE_DAMAGE + safeFloor,
      1,
      TRAP_CORRODE_MAX_DAMAGE,
    );
    damage = hp > 1 ? Math.min(hp - 1, rawDamage) : 0;
    const rawHostilityGain = clampTrapInt(
      TRAP_CORRODE_BASE_HOSTILITY + safeFloor,
      1,
      TRAP_CORRODE_MAX_HOSTILITY,
    );
    const safeHostility = safeFiniteInt(state.floorHostility, 0, MAX_SAFE_STAT);
    const cappedNextHostility = Math.min(
      MAX_TRAP_FLOOR_HOSTILITY,
      safeHostility + rawHostilityGain,
    );
    hostilityDelta = Math.max(0, cappedNextHostility - safeHostility);
  }

  const nextHostility = state.floorHostility + hostilityDelta;
  let nextParty = state.party;
  if (targetMember !== undefined && (damage > 0 || chargeGained > 0)) {
    const resultingHp = Math.max(1, targetMember.hp - damage);
    const resultingCharge = targetMember.charge + chargeGained;
    nextParty = {
      ...state.party,
      members: state.party.members.map((m, idx) =>
        idx === targetIdx ? { ...m, hp: resultingHp, charge: resultingCharge } : m,
      ),
    };
  }

  return {
    dungeon: triggeredFloor,
    party: nextParty,
    floorHostility: nextHostility,
    damageTakenDelta: damage,
    event: {
      type: 'trap_triggered',
      trapId: trap.id,
      kind: trap.kind,
      pos: triggeredFloor.playerPos,
      actorUid,
      damage,
      chargeGained,
      hostilityDelta,
    },
  };
}

const SECRET_ROOM_CARDINAL_DIRS: readonly Direction[] = ['up', 'right', 'down', 'left'];

function isPlainObjectRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidSecretRoomKind(value: unknown): value is SecretRoomKind {
  return value === 'relic_cache' || value === 'shrine_alcove' || value === 'lore_vault';
}

function isIntegerPointRecord(value: unknown): value is Point {
  return (
    isPlainObjectRecord(value) &&
    Number.isInteger(value['x']) &&
    Number.isInteger(value['y'])
  );
}

function stepPointInDirection(pos: Point, dir: Direction): Point {
  switch (dir) {
    case 'up':
      return { x: pos.x, y: pos.y - 1 };
    case 'right':
      return { x: pos.x + 1, y: pos.y };
    case 'down':
      return { x: pos.x, y: pos.y + 1 };
    case 'left':
      return { x: pos.x - 1, y: pos.y };
  }
}

function isWellFormedSecretRoomEntry(value: unknown): value is SecretRoomNode {
  if (!isPlainObjectRecord(value)) {
    return false;
  }
  return (
    typeof value['id'] === 'string' &&
    value['id'].trim().length > 0 &&
    isValidSecretRoomKind(value['kind']) &&
    typeof value['revealed'] === 'boolean' &&
    typeof value['claimed'] === 'boolean' &&
    isIntegerPointRecord(value['crackedWallPos']) &&
    isIntegerPointRecord(value['pos'])
  );
}

function findSecretRoomById(
  secretRooms: readonly SecretRoomNode[] | undefined,
  secretRoomId: string,
): SecretRoomNode | undefined {
  if (!Array.isArray(secretRooms) || typeof secretRoomId !== 'string') {
    return undefined;
  }
  for (let i = 0; i < secretRooms.length; i += 1) {
    const entry = secretRooms[i];
    if (isWellFormedSecretRoomEntry(entry) && entry.id === secretRoomId) {
      return entry;
    }
  }
  return undefined;
}

function findUnrevealedSecretRoomAtWallPos(
  secretRooms: readonly SecretRoomNode[] | undefined,
  wallPos: Point,
): SecretRoomNode | undefined {
  if (!Array.isArray(secretRooms) || !isIntegerPointRecord(wallPos)) {
    return undefined;
  }
  for (let i = 0; i < secretRooms.length; i += 1) {
    const entry = secretRooms[i];
    if (
      isWellFormedSecretRoomEntry(entry) &&
      entry.revealed === false &&
      entry.claimed === false &&
      entry.crackedWallPos.x === wallPos.x &&
      entry.crackedWallPos.y === wallPos.y
    ) {
      return entry;
    }
  }
  return undefined;
}

function findRevealedUnclaimedSecretRoomAtPos(
  secretRooms: readonly SecretRoomNode[] | undefined,
  pos: Point,
): SecretRoomNode | undefined {
  if (!Array.isArray(secretRooms) || !isIntegerPointRecord(pos)) {
    return undefined;
  }
  for (let i = 0; i < secretRooms.length; i += 1) {
    const entry = secretRooms[i];
    if (
      isWellFormedSecretRoomEntry(entry) &&
      entry.revealed === true &&
      entry.claimed === false &&
      entry.pos.x === pos.x &&
      entry.pos.y === pos.y
    ) {
      return entry;
    }
  }
  return undefined;
}

function findAdjacentUnrevealedSecretRoomWallPos(
  floor: DungeonFloor,
  pos: Point,
): Point | undefined {
  if (
    !Array.isArray(floor.secretRooms) ||
    floor.secretRooms.length === 0 ||
    !isIntegerPointRecord(pos) ||
    !Number.isInteger(floor.width) ||
    !Number.isInteger(floor.height) ||
    floor.width < 3 ||
    floor.height < 3 ||
    !Array.isArray(floor.tiles)
  ) {
    return undefined;
  }
  for (const dir of SECRET_ROOM_CARDINAL_DIRS) {
    const candidate = stepPointInDirection(pos, dir);
    if (
      candidate.x < 1 ||
      candidate.x > floor.width - 2 ||
      candidate.y < 1 ||
      candidate.y > floor.height - 2
    ) {
      continue;
    }
    if (floor.tiles[candidate.y * floor.width + candidate.x] !== 'wall') {
      continue;
    }
    if (findUnrevealedSecretRoomAtWallPos(floor.secretRooms, candidate) !== undefined) {
      return candidate;
    }
  }
  return undefined;
}

function collectSecretRoomRelicCandidates(
  relics: readonly RelicInstance[],
  kind: 'relic_cache' | 'lore_vault',
  content?: ContentPack,
): readonly string[] {
  if (content === undefined || content.relics.length === 0) {
    return [];
  }
  const heldIds = new Set<string>();
  if (Array.isArray(relics)) {
    for (const relic of relics) {
      if (relic != null && typeof relic.id === 'string') {
        heldIds.add(relic.id.trim());
      }
    }
  }
  const rawEntries: { readonly id: string; readonly rarity: Rarity }[] = [];
  for (const relic of content.relics) {
    if (relic == null || typeof relic.id !== 'string') {
      continue;
    }
    const trimmed = relic.id.trim();
    if (trimmed.length === 0 || isUnsafeCodexKey(trimmed) || heldIds.has(trimmed)) {
      continue;
    }
    rawEntries.push({ id: trimmed, rarity: relic.rarity });
  }
  if (rawEntries.length === 0) {
    return [];
  }
  rawEntries.sort((a, b) => {
    const idCmp = compareCodeUnits(a.id, b.id);
    if (idCmp !== 0) {
      return idCmp;
    }
    return battleRewardRarityRank(b.rarity) - battleRewardRarityRank(a.rarity);
  });
  const uniqueUnowned: { readonly id: string; readonly rarity: Rarity }[] = [];
  let lastId = '';
  for (const entry of rawEntries) {
    if (entry.id !== lastId) {
      lastId = entry.id;
      uniqueUnowned.push(entry);
    }
  }
  if (uniqueUnowned.length === 0) {
    return [];
  }
  if (kind === 'relic_cache') {
    const rare = uniqueUnowned.filter((r) => r.rarity === 'rare').map((r) => r.id);
    if (rare.length > 0) {
      return rare;
    }
    const uncommon = uniqueUnowned.filter((r) => r.rarity === 'uncommon').map((r) => r.id);
    if (uncommon.length > 0) {
      return uncommon;
    }
    return uniqueUnowned.map((r) => r.id);
  }
  const uncommon = uniqueUnowned.filter((r) => r.rarity === 'uncommon').map((r) => r.id);
  if (uncommon.length > 0) {
    return uncommon;
  }
  const rare = uniqueUnowned.filter((r) => r.rarity === 'rare').map((r) => r.id);
  if (rare.length > 0) {
    return rare;
  }
  return uniqueUnowned.map((r) => r.id);
}

function healPartyForSecretRoom(
  party: PartyState,
  livingHealBp: number,
  reviveHealBp: number,
  chargeGain: number,
  events: SimEvent[],
): {
  readonly party: PartyState;
  readonly totalHealed: number;
} {
  if (!Array.isArray(party.members)) {
    return { party, totalHealed: 0 };
  }
  let totalHealed = 0;
  let partyChanged = false;
  const updatedMembers = party.members.map((member) => {
    if (member == null || typeof member !== 'object') {
      return member;
    }
    if (
      typeof member.hp !== 'number' ||
      !Number.isFinite(member.hp) ||
      typeof member.maxHp !== 'number' ||
      !Number.isFinite(member.maxHp) ||
      member.maxHp <= 0
    ) {
      return member;
    }
    const memberUid = typeof member.uid === 'string' ? member.uid : '';
    if (member.hp <= 0) {
      if (reviveHealBp <= 0) {
        return member;
      }
      const revivedHp = Math.min(
        member.maxHp,
        Math.max(1, Math.floor((member.maxHp * reviveHealBp) / 10000)),
      );
      if (revivedHp <= 0) {
        return member;
      }
      partyChanged = true;
      totalHealed += revivedHp;
      events.push({
        type: 'heal_resolved',
        actorUid: memberUid,
        targetUid: memberUid,
        amount: revivedHp,
        resultingHp: revivedHp,
      });
      return { ...member, hp: revivedHp };
    }
    let resultingHp = member.hp;
    if (livingHealBp > 0 && member.hp < member.maxHp) {
      const healAmount = Math.min(
        member.maxHp - member.hp,
        Math.max(1, Math.floor((member.maxHp * livingHealBp) / 10000)),
      );
      if (healAmount > 0) {
        resultingHp = member.hp + healAmount;
        totalHealed += healAmount;
        events.push({
          type: 'heal_resolved',
          actorUid: memberUid,
          targetUid: memberUid,
          amount: healAmount,
          resultingHp,
        });
      }
    }
    const hasFiniteCharge =
      typeof member.charge === 'number' &&
      Number.isFinite(member.charge) &&
      typeof member.maxCharge === 'number' &&
      Number.isFinite(member.maxCharge);
    const resultingCharge =
      chargeGain > 0 && hasFiniteCharge
        ? Math.min(member.maxCharge, member.charge + chargeGain)
        : member.charge;
    const hpChanged = resultingHp !== member.hp;
    const chargeChanged = chargeGain > 0 && hasFiniteCharge && resultingCharge !== member.charge;
    if (hpChanged || chargeChanged) {
      partyChanged = true;
      return { ...member, hp: resultingHp, charge: resultingCharge };
    }
    return member;
  });
  return {
    party: partyChanged ? { ...party, members: updatedMembers } : party,
    totalHealed,
  };
}

function claimSecretRoom(
  state: RunState,
  floor: DungeonFloor,
  secretRoom: SecretRoomNode,
  nextTick: number,
  nextStepsTaken: number,
  priorEvents: readonly SimEvent[],
  content?: ContentPack,
): RunState {
  const safeRelics = compactRelicList(state.relics);
  const claimedFloor = markSecretRoomClaimed(floor, secretRoom.id);
  if (claimedFloor === floor) {
    return advanceEncountersAndMaybeEngage(
      safeRelics !== state.relics ? { ...state, relics: safeRelics } : state,
      floor,
      state.rngState,
      nextTick,
      nextStepsTaken,
      priorEvents,
      content,
    );
  }

  const events: SimEvent[] = [...priorEvents];
  let nextParty = state.party;
  let nextRelics: readonly RelicInstance[] = safeRelics;
  let nextHostility = state.floorHostility;
  const claimPos: Point = { x: secretRoom.pos.x, y: secretRoom.pos.y };

  if (secretRoom.kind === 'relic_cache') {
    const candidates = collectSecretRoomRelicCandidates(safeRelics, 'relic_cache', content);
    const drawHash = hashEncounterSelectionUint32(
      state.seed,
      state.floor,
      `${secretRoom.id}:relic_cache`,
      'secret_room',
    );
    const chosenId = candidates.length > 0 ? candidates[drawHash % candidates.length] : undefined;
    if (chosenId !== undefined) {
      nextRelics = [
        ...safeRelics,
        {
          id: chosenId,
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        },
      ];
      nextParty = applyRelicPickupMaxHpMod(nextParty, chosenId, content);
      events.push({
        type: 'secret_room_claimed',
        secretRoomId: secretRoom.id,
        kind: 'relic_cache',
        pos: claimPos,
        relicId: chosenId,
      });
    } else {
      const healRes = healPartyForSecretRoom(
        nextParty,
        SECRET_ROOM_FALLBACK_HEAL_BP,
        0,
        SECRET_ROOM_SHRINE_CHARGE_GAIN,
        events,
      );
      nextParty = healRes.party;
      events.push({
        type: 'secret_room_claimed',
        secretRoomId: secretRoom.id,
        kind: 'relic_cache',
        pos: claimPos,
        healAmount: healRes.totalHealed,
      });
    }
  } else if (secretRoom.kind === 'shrine_alcove') {
    const healRes = healPartyForSecretRoom(
      nextParty,
      SECRET_ROOM_SHRINE_HEAL_BP,
      SECRET_ROOM_SHRINE_REVIVE_BP,
      SECRET_ROOM_SHRINE_CHARGE_GAIN,
      events,
    );
    nextParty = healRes.party;
    nextHostility = Math.max(0, state.floorHostility - SECRET_ROOM_SHRINE_HOSTILITY_RELIEF);
    const rawDelta = nextHostility - state.floorHostility;
    const hostilityDelta = rawDelta === 0 ? 0 : rawDelta;
    events.push({
      type: 'secret_room_claimed',
      secretRoomId: secretRoom.id,
      kind: 'shrine_alcove',
      pos: claimPos,
      healAmount: healRes.totalHealed,
      hostilityDelta,
    });
  } else {
    // lore_vault
    nextHostility = Math.max(0, state.floorHostility - SECRET_ROOM_LORE_HOSTILITY_RELIEF);
    const rawDelta = nextHostility - state.floorHostility;
    const hostilityDelta = rawDelta === 0 ? 0 : rawDelta;
    const candidates = collectSecretRoomRelicCandidates(safeRelics, 'lore_vault', content);
    const drawHash = hashEncounterSelectionUint32(
      state.seed,
      state.floor,
      `${secretRoom.id}:lore_vault`,
      'secret_room',
    );
    const chosenId = candidates.length > 0 ? candidates[drawHash % candidates.length] : undefined;
    if (chosenId !== undefined) {
      nextRelics = [
        ...safeRelics,
        {
          id: chosenId,
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        },
      ];
      nextParty = applyRelicPickupMaxHpMod(nextParty, chosenId, content);
      nextParty = healPartyForSecretRoom(
        nextParty,
        0,
        0,
        SECRET_ROOM_LORE_CHARGE_GAIN,
        events,
      ).party;
      events.push({
        type: 'secret_room_claimed',
        secretRoomId: secretRoom.id,
        kind: 'lore_vault',
        pos: claimPos,
        relicId: chosenId,
        hostilityDelta,
      });
    } else {
      const healRes = healPartyForSecretRoom(
        nextParty,
        SECRET_ROOM_LORE_FALLBACK_HEAL_BP,
        0,
        SECRET_ROOM_LORE_CHARGE_GAIN,
        events,
      );
      nextParty = healRes.party;
      events.push({
        type: 'secret_room_claimed',
        secretRoomId: secretRoom.id,
        kind: 'lore_vault',
        pos: claimPos,
        healAmount: healRes.totalHealed,
        hostilityDelta,
      });
    }
  }

  const effectiveFloor = applyRelicVisionRadius(
    claimedFloor,
    nextRelics,
    nextParty,
    content,
    state.floorThemeMode === true,
    state.floorTheme,
    state.altarMode === true,
  );
  const claimedState: RunState = {
    ...state,
    floorHostility: nextHostility,
    party: nextParty,
    relics: nextRelics,
  };
  return advanceEncountersAndMaybeEngage(
    claimedState,
    effectiveFloor,
    state.rngState,
    nextTick,
    nextStepsTaken,
    events,
    content,
  );
}

function collectVaultRelicCandidates(
  relics: readonly RelicInstance[],
  choice: 'skim' | 'plunder',
  content?: ContentPack,
): readonly string[] {
  if (content === undefined || !Array.isArray(content.relics) || content.relics.length === 0) {
    return [];
  }
  const heldIds = collectHeldRelicIds(relics, true);
  const rawEntries: { readonly id: string; readonly rarity: Rarity }[] = [];
  for (const relic of content.relics) {
    if (relic == null || typeof relic.id !== 'string') {
      continue;
    }
    const trimmed = relic.id.trim();
    if (trimmed.length === 0 || isUnsafeCodexKey(trimmed) || heldIds.has(trimmed)) {
      continue;
    }
    rawEntries.push({ id: trimmed, rarity: relic.rarity });
  }
  if (rawEntries.length === 0) {
    return [];
  }
  rawEntries.sort((a, b) => {
    const idCmp = compareCodeUnits(a.id, b.id);
    if (idCmp !== 0) {
      return idCmp;
    }
    return battleRewardRarityRank(b.rarity) - battleRewardRarityRank(a.rarity);
  });
  const allUnowned: { readonly id: string; readonly rarity: Rarity }[] = [];
  let lastId = '';
  for (const entry of rawEntries) {
    if (entry.id !== lastId) {
      lastId = entry.id;
      allUnowned.push(entry);
    }
  }
  if (allUnowned.length === 0) {
    return [];
  }
  if (choice === 'skim') {
    const common = allUnowned.filter((r) => r.rarity === 'common').map((r) => r.id);
    if (common.length > 0) {
      return common;
    }
    return allUnowned.filter((r) => r.rarity === 'uncommon').map((r) => r.id);
  }
  const rare = allUnowned.filter((r) => r.rarity === 'rare').map((r) => r.id);
  if (rare.length > 0) {
    return rare;
  }
  const uncommon = allUnowned.filter((r) => r.rarity === 'uncommon').map((r) => r.id);
  if (uncommon.length > 0) {
    return uncommon;
  }
  return allUnowned.map((r) => r.id);
}

function handleChooseVault(
  state: RunState,
  input: Extract<Input, { readonly type: 'choose_vault' }>,
  nextTick: number,
  content?: ContentPack,
): RunState {
  if (state.phase !== 'explore') {
    return withIgnored(state, nextTick, input, 'not_in_explore_phase');
  }
  if (!hasLivingPartyMember(state.party)) {
    return transitionExploreToPartyDefeated(state, nextTick);
  }
  if (hasPendingBattleReward(state)) {
    return withIgnored(state, nextTick, input, 'battle_reward_pending');
  }
  if (hasPendingShrineOffer(state)) {
    return withIgnored(state, nextTick, input, 'shrine_offer_pending');
  }
  if (hasPendingSanctuary(state)) {
    return withIgnored(state, nextTick, input, 'sanctuary_choice_pending');
  }
  if (hasPendingAltar(state)) {
    return withIgnored(state, nextTick, input, 'altar_choice_pending');
  }
  if (hasPendingEliteTrial(state)) {
    return withIgnored(state, nextTick, input, 'pending_elite_trial_choice');
  }
  if (!hasPendingVault(state)) {
    return withIgnored(state, nextTick, input, 'no_pending_vault');
  }
  const vaultId = state.pendingVaultId;
  const vault = Array.isArray(state.dungeon.vaults)
    ? state.dungeon.vaults.find((v) => v != null && v.id === vaultId)
    : undefined;
  if (
    vault === undefined ||
    vault.opened ||
    vault.pos == null ||
    !Number.isInteger(vault.pos.x) ||
    !Number.isInteger(vault.pos.y) ||
    vault.pos.x !== state.dungeon.playerPos.x ||
    vault.pos.y !== state.dungeon.playerPos.y
  ) {
    return withIgnored(state, nextTick, input, 'vault_not_found');
  }

  const choice: VaultChoice = input.choice;
  if (choice !== 'plunder' && choice !== 'skim' && choice !== 'leave') {
    return withIgnored(state, nextTick, input, 'invalid_vault_choice');
  }

  const safeRelics = compactRelicList(state.relics);
  if (choice === 'leave') {
    return {
      ...omitPendingVaultId(state),
      ...(safeRelics !== state.relics ? { relics: safeRelics } : {}),
      tick: nextTick,
      lastEvents: [
        {
          type: 'vault_resolved',
          vaultId,
          choice: 'leave',
          hostilityDelta: 0,
          alertedEncounterIds: [],
        },
      ],
    };
  }

  const events: SimEvent[] = [];
  const openedDungeon = markVaultOpened(state.dungeon, vaultId);
  const candidates = collectVaultRelicCandidates(safeRelics, choice, content);

  let nextRngState = state.rngState;
  let nextParty = state.party;
  let nextRelics: readonly RelicInstance[] = safeRelics;
  let awardedRelicId: string | undefined;
  let fallbackHealed: number | undefined;

  if (candidates.length > 0) {
    const draw = nextUint32(state.rngState);
    nextRngState = draw.state;
    const chosenId = candidates[draw.value % candidates.length];
    if (chosenId !== undefined) {
      awardedRelicId = chosenId;
      nextRelics = [
        ...safeRelics,
        {
          id: chosenId,
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        },
      ];
      nextParty = applyRelicPickupMaxHpMod(nextParty, chosenId, content);
    }
  } else if (choice === 'skim') {
    const activeMember = state.party.members[state.party.activeIndex];
    const targetIdx =
      isLivingMember(activeMember)
        ? state.party.activeIndex
        : state.party.members.findIndex((m) => isLivingMember(m));
    let healedAmount = 0;
    if (targetIdx >= 0) {
      const target = state.party.members[targetIdx];
      if (isLivingMember(target) && Number.isFinite(target.maxHp) && target.hp < target.maxHp) {
        const rawHeal = Math.max(
          1,
          Math.floor((target.maxHp * VAULT_SKIM_FALLBACK_HEAL_BP) / 10000),
        );
        const actualHeal = Math.min(target.maxHp - target.hp, rawHeal);
        if (actualHeal > 0) {
          const resultingHp = target.hp + actualHeal;
          healedAmount = actualHeal;
          events.push({
            type: 'heal_resolved',
            actorUid: target.uid,
            targetUid: target.uid,
            amount: actualHeal,
            resultingHp,
          });
          nextParty = {
            ...state.party,
            members: state.party.members.map((m, idx) =>
              idx === targetIdx ? { ...m, hp: resultingHp } : m,
            ),
          };
        }
      }
    }
    fallbackHealed = healedAmount;
  } else {
    let totalHealed = 0;
    let partyChanged = false;
    const updatedMembers = state.party.members.map((member) => {
      if (!isLivingMember(member) || !Number.isFinite(member.maxHp)) {
        return member;
      }
      let resultingHp = member.hp;
      if (member.hp < member.maxHp) {
        const healAmount = Math.min(
          member.maxHp - member.hp,
          Math.max(1, Math.floor((member.maxHp * VAULT_PLUNDER_FALLBACK_HEAL_BP) / 10000)),
        );
        if (healAmount > 0) {
          resultingHp = member.hp + healAmount;
          totalHealed += healAmount;
          events.push({
            type: 'heal_resolved',
            actorUid: member.uid,
            targetUid: member.uid,
            amount: healAmount,
            resultingHp,
          });
        }
      }
      const resultingCharge = Math.min(
        member.maxCharge,
        member.charge + VAULT_PLUNDER_FALLBACK_CHARGE_GAIN,
      );
      if (resultingHp !== member.hp || resultingCharge !== member.charge) {
        partyChanged = true;
        return { ...member, hp: resultingHp, charge: resultingCharge };
      }
      return member;
    });
    if (partyChanged) {
      nextParty = { ...state.party, members: updatedMembers };
    }
    fallbackHealed = totalHealed;
  }

  if (choice === 'skim') {
    const effectiveDungeon = applyRelicVisionRadius(
      openedDungeon,
      nextRelics,
      nextParty,
      content,
      state.floorThemeMode === true,
      state.floorTheme,
      state.altarMode === true,
    );
    events.push({
      type: 'vault_resolved',
      vaultId,
      choice: 'skim',
      ...(awardedRelicId !== undefined ? { relicId: awardedRelicId } : {}),
      ...(fallbackHealed !== undefined ? { healed: fallbackHealed } : {}),
      hostilityDelta: 0,
      alertedEncounterIds: [],
    });
    return {
      ...omitPendingVaultId(state),
      tick: nextTick,
      rngState: nextRngState,
      dungeon: effectiveDungeon,
      party: nextParty,
      relics: nextRelics,
      lastEvents: events,
    };
  }

  // choice === 'plunder'
  const alertResult = alertEncountersNear(openedDungeon, vault.pos, vault.alertRadius);
  const effectiveDungeon = applyRelicVisionRadius(
    alertResult.floor,
    nextRelics,
    nextParty,
    content,
    state.floorThemeMode === true,
    state.floorTheme,
    state.altarMode === true,
  );
  const baseHostility = Math.max(0, state.floorHostility);
  const nextHostility =
    baseHostility >= MAX_VAULT_FLOOR_HOSTILITY
      ? baseHostility
      : Math.min(MAX_VAULT_FLOOR_HOSTILITY, baseHostility + VAULT_PLUNDER_HOSTILITY_DELTA);
  const rawHostilityDelta = nextHostility - state.floorHostility;
  const hostilityDelta = rawHostilityDelta === 0 ? 0 : rawHostilityDelta;

  events.push({
    type: 'vault_resolved',
    vaultId,
    choice: 'plunder',
    ...(awardedRelicId !== undefined ? { relicId: awardedRelicId } : {}),
    ...(fallbackHealed !== undefined ? { healed: fallbackHealed } : {}),
    hostilityDelta,
    alertedEncounterIds: alertResult.alertedIds,
  });

  return {
    ...omitPendingVaultId(state),
    tick: nextTick,
    rngState: nextRngState,
    floorHostility: nextHostility,
    dungeon: effectiveDungeon,
    party: nextParty,
    relics: nextRelics,
    lastEvents: events,
  };
}

function handleChooseAltar(
  state: RunState,
  input: Extract<Input, { readonly type: 'choose_altar' }>,
  nextTick: number,
  content?: ContentPack,
): RunState {
  if (state.phase !== 'explore') {
    return withIgnored(state, nextTick, input, 'not_in_explore_phase');
  }
  if (!hasLivingPartyMember(state.party)) {
    return transitionExploreToPartyDefeated(state, nextTick);
  }
  if (hasPendingBattleReward(state)) {
    return withIgnored(state, nextTick, input, 'battle_reward_pending');
  }
  if (hasPendingShrineOffer(state)) {
    return withIgnored(state, nextTick, input, 'shrine_offer_pending');
  }
  if (hasPendingSanctuary(state)) {
    return withIgnored(state, nextTick, input, 'sanctuary_choice_pending');
  }
  if (hasPendingVault(state)) {
    return withIgnored(state, nextTick, input, 'vault_choice_pending');
  }
  if (hasPendingEliteTrial(state)) {
    return withIgnored(state, nextTick, input, 'pending_elite_trial_choice');
  }
  if (!hasPendingAltar(state)) {
    return withIgnored(state, nextTick, input, 'no_pending_altar');
  }
  const altarId = state.pendingAltarId;
  const altar = Array.isArray(state.dungeon.altars)
    ? state.dungeon.altars.find((a) => a != null && a.id === altarId)
    : undefined;
  if (
    altar === undefined ||
    altar.used ||
    altar.pos == null ||
    !Number.isInteger(altar.pos.x) ||
    !Number.isInteger(altar.pos.y) ||
    altar.pos.x !== state.dungeon.playerPos.x ||
    altar.pos.y !== state.dungeon.playerPos.y
  ) {
    return withIgnored(state, nextTick, input, 'altar_not_found');
  }

  const choice: AltarChoice = input.choice;
  if (choice !== 'offer' && choice !== 'leave') {
    return withIgnored(state, nextTick, input, 'invalid_altar_choice');
  }

  const safeRelics = compactRelicList(state.relics);
  if (choice === 'leave') {
    return {
      ...omitPendingAltarId(state),
      ...(safeRelics !== state.relics ? { relics: safeRelics } : {}),
      tick: nextTick,
      lastEvents: [
        {
          type: 'altar_resolved',
          altarId,
          kind: altar.kind,
          choice: 'leave',
          hpSacrificed: 0,
          effect: 'left',
        },
      ],
    };
  }

  const safeHpCostPct = safeFiniteInt(altar.hpCostPct, 10, 40);
  let totalDesiredLoss = 0;
  let hpSacrificed = 0;
  const sacrificedMembers = state.party.members.map((member) => {
    if (!isLivingMember(member) || !Number.isFinite(member.maxHp)) {
      return member;
    }
    const rawLoss = Math.floor((member.maxHp * safeHpCostPct) / 100);
    const desiredLoss = Math.max(1, rawLoss);
    totalDesiredLoss += desiredLoss;
    const nextHp = Math.max(1, member.hp - desiredLoss);
    const actualLoss = Math.max(0, member.hp - nextHp);
    hpSacrificed += actualLoss;
    return actualLoss > 0 ? { ...member, hp: nextHp } : member;
  });
  if (hpSacrificed <= 0 || hpSacrificed < totalDesiredLoss) {
    return withIgnored(state, nextTick, input, 'insufficient_hp');
  }
  const nextStats =
    hpSacrificed > 0
      ? {
          ...state.stats,
          damageTaken: Math.min(
            Number.MAX_SAFE_INTEGER,
            sanitizeSafeNonNegStatInt(state.stats.damageTaken) +
              sanitizeSafeNonNegStatInt(hpSacrificed),
          ),
        }
      : state.stats;
  const usedDungeon = markAltarUsed(state.dungeon, altarId);

  if (altar.kind === 'vitality_pact') {
    let totalMaxHpBonus = 0;
    let totalAtkBonus = 0;
    const boostedMembers = sacrificedMembers.map((member, idx) => {
      if (!isLivingMember(member) || !Number.isFinite(member.maxHp) || !Number.isFinite(member.atk)) {
        return member;
      }
      const preMember = state.party.members[idx];
      const preHp =
        preMember !== undefined && isLivingMember(preMember) ? preMember.hp : member.hp;
      const rawBonus = Math.max(
        ALTAR_VITALITY_MIN_MAX_HP_BONUS,
        Math.floor((member.maxHp * ALTAR_VITALITY_MAX_HP_PCT) / 100),
      );
      const nextMaxHp = Math.min(MAX_SAFE_STAT, member.maxHp + rawBonus);
      const actualMaxHpBonus = Math.max(0, nextMaxHp - member.maxHp);
      const healBack = Math.floor(actualMaxHpBonus / 2);
      const nextHp = Math.min(nextMaxHp, preHp, member.hp + healBack);
      const nextAtk = Math.min(MAX_SAFE_STAT, member.atk + ALTAR_VITALITY_ATK_BONUS);
      const actualAtkBonus = Math.max(0, nextAtk - member.atk);
      totalMaxHpBonus += actualMaxHpBonus;
      totalAtkBonus += actualAtkBonus;
      return {
        ...member,
        hp: nextHp,
        maxHp: nextMaxHp,
        atk: nextAtk,
      };
    });
    return {
      ...omitPendingAltarId(state),
      ...(safeRelics !== state.relics ? { relics: safeRelics } : {}),
      tick: nextTick,
      dungeon: usedDungeon,
      party: { ...state.party, members: boostedMembers },
      stats: nextStats,
      lastEvents: [
        {
          type: 'altar_resolved',
          altarId,
          kind: 'vitality_pact',
          choice: 'offer',
          hpSacrificed,
          effect: 'vitality_boost',
          maxHpBonus: totalMaxHpBonus,
          atkBonus: totalAtkBonus,
        },
      ],
    };
  }

  if (altar.kind === 'charge_pact') {
    const chargedMembers = sacrificedMembers.map((member) => {
      if (!isLivingMember(member)) {
        return member;
      }
      return member.charge === member.maxCharge
        ? member
        : { ...member, charge: member.maxCharge };
    });
    let nextParty: PartyState = { ...state.party, members: chargedMembers };
    const safeRelics = Array.isArray(state.relics)
      ? state.relics.filter((r): r is RelicInstance => r != null)
      : [];
    const candidates = collectVaultRelicCandidates(safeRelics, 'plunder', content);
    if (candidates.length > 0) {
      const drawHash = hashEncounterSelectionUint32(
        state.seed,
        state.floor,
        `${altarId}:charge_pact`,
        'altar',
      );
      const chosenId = candidates[drawHash % candidates.length];
      if (chosenId !== undefined) {
        const nextRelics: readonly RelicInstance[] = [
          ...safeRelics,
          {
            id: chosenId,
            active: true,
            charges: 0,
            maxCharges: null,
            triggeredCount: 0,
          },
        ];
        nextParty = applyRelicPickupMaxHpMod(nextParty, chosenId, content);
        const nextDungeon = applyRelicVisionRadius(
          usedDungeon,
          nextRelics,
          nextParty,
          content,
          state.floorThemeMode === true,
          state.floorTheme,
          state.altarMode === true,
        );
        return {
          ...omitPendingAltarId(state),
          tick: nextTick,
          dungeon: nextDungeon,
          party: nextParty,
          relics: nextRelics,
          stats: nextStats,
          lastEvents: [
            {
              type: 'altar_resolved',
              altarId,
              kind: 'charge_pact',
              choice: 'offer',
              hpSacrificed,
              effect: 'charge_and_relic',
              relicId: chosenId,
            },
          ],
        };
      }
    }

    let totalAtkBonus = 0;
    const fallbackMembers = chargedMembers.map((member) => {
      if (!isLivingMember(member) || !Number.isFinite(member.atk)) {
        return member;
      }
      const nextAtk = Math.min(MAX_SAFE_STAT, member.atk + ALTAR_CHARGE_FALLBACK_ATK_BONUS);
      const actualAtkBonus = Math.max(0, nextAtk - member.atk);
      totalAtkBonus += actualAtkBonus;
      return actualAtkBonus > 0 ? { ...member, atk: nextAtk } : member;
    });
    return {
      ...omitPendingAltarId(state),
      ...(safeRelics !== state.relics ? { relics: safeRelics } : {}),
      tick: nextTick,
      dungeon: usedDungeon,
      party: { ...state.party, members: fallbackMembers },
      ...(!Array.isArray(state.relics) || safeRelics.length !== state.relics.length
        ? { relics: safeRelics }
        : {}),
      stats: nextStats,
      lastEvents: [
        {
          type: 'altar_resolved',
          altarId,
          kind: 'charge_pact',
          choice: 'offer',
          hpSacrificed,
          effect: 'charge_and_atk',
          atkBonus: totalAtkBonus,
        },
      ],
    };
  }

  // altar.kind === 'sight_pact'
  const preExplored = Array.isArray(usedDungeon.explored) ? usedDungeon.explored : [];
  const currentVision = safeFiniteInt(usedDungeon.visionRadius, MIN_VISION_RADIUS, MAX_SAFE_STAT);
  const boostedVision =
    currentVision >= MAX_VISION_RADIUS
      ? currentVision
      : Math.min(MAX_VISION_RADIUS, currentVision + ALTAR_SIGHT_VISION_BONUS);
  const resizedFloor: DungeonFloor =
    boostedVision !== usedDungeon.visionRadius
      ? { ...usedDungeon, visionRadius: boostedVision }
      : usedDungeon;
  const altarFloorTheme =
    state.floorThemeMode === true
      ? readSafeFloorTheme(state)
      : null;
  const litFloor: DungeonFloor =
    applyResizedFloorThemeVisibility(
      resizedFloor,
      state.floorThemeMode === true,
      altarFloorTheme,
    );

  const width = Number.isInteger(litFloor.width) && litFloor.width > 0 ? litFloor.width : 0;
  const height = Number.isInteger(litFloor.height) && litFloor.height > 0 ? litFloor.height : 0;
  const totalTiles = Array.isArray(litFloor.tiles) && litFloor.tiles.length === width * height ? width * height : 0;
  let nextExplored: boolean[] | null = null;
  let revealedNodes = 0;

  const markTileExploredOnly = (pos: Point): void => {
    if (
      !Number.isInteger(pos.x) ||
      !Number.isInteger(pos.y) ||
      pos.x < 0 ||
      pos.x >= width ||
      pos.y < 0 ||
      pos.y >= height
    ) {
      return;
    }
    const idx = pos.y * width + pos.x;
    if (idx < 0 || idx >= totalTiles) {
      return;
    }
    const already =
      nextExplored !== null ? nextExplored[idx] === true : isSafeExploredAt(litFloor.explored, idx);
    if (!already) {
      if (nextExplored === null) {
        nextExplored = cloneBoundedExploredForSightPact(litFloor.explored, totalTiles);
      }
      nextExplored[idx] = true;
    }
  };

  let revealedTraps = 0;
  let revealedHiddenTraps = 0;
  let trapsChanged = false;
  const revealedTrapList =
    state.trapMode === true && Array.isArray(litFloor.traps)
      ? litFloor.traps.map((trap) => {
          if (trap == null) {
            return trap;
          }
          const wasHiddenFlag = !trap.visible;
          const isActiveTrap = !trap.triggered && !trap.disarmed;
          const pos = trap.pos;
          const hasValidPos =
            pos != null &&
            Number.isInteger(pos.x) &&
            Number.isInteger(pos.y) &&
            pos.x >= 0 &&
            pos.x < width &&
            pos.y >= 0 &&
            pos.y < height;
          const trapIdx = hasValidPos ? pos.y * width + pos.x : -1;
          const wasUnexploredActive =
            isActiveTrap &&
            hasValidPos &&
            trapIdx >= 0 &&
            trapIdx < totalTiles &&
            !isSafeExploredAt(preExplored, trapIdx);
          if (isActiveTrap && wasHiddenFlag) {
            revealedHiddenTraps += 1;
          }
          if ((isActiveTrap && wasHiddenFlag) || wasUnexploredActive) {
            revealedTraps += 1;
          }
          if (isActiveTrap && hasValidPos) {
            markTileExploredOnly(pos);
          }
          if (wasHiddenFlag) {
            trapsChanged = true;
            return { ...trap, visible: true };
          }
          return trap;
        })
      : undefined;

  const countedNodeIndices = new Set<number>();

  const markNodeExplored = (pos: Point): void => {
    if (
      pos == null ||
      !Number.isInteger(pos.x) ||
      !Number.isInteger(pos.y) ||
      pos.x < 0 ||
      pos.x >= width ||
      pos.y < 0 ||
      pos.y >= height
    ) {
      return;
    }
    const idx = pos.y * width + pos.x;
    if (idx < 0 || idx >= totalTiles) {
      return;
    }
    const already =
      nextExplored !== null ? nextExplored[idx] === true : isSafeExploredAt(litFloor.explored, idx);
    if (!already) {
      if (nextExplored === null) {
        nextExplored = cloneBoundedExploredForSightPact(litFloor.explored, totalTiles);
      }
      nextExplored[idx] = true;
    }
    if (!isSafeExploredAt(preExplored, idx) && !countedNodeIndices.has(idx)) {
      countedNodeIndices.add(idx);
      revealedNodes += 1;
    }
  };

  markNodeExplored(litFloor.stairsPos);
  if (Array.isArray(litFloor.shrines)) {
    for (const shrine of litFloor.shrines) {
      if (
        shrine != null &&
        shrine.claimed !== true &&
        shrine.pos != null &&
        Number.isInteger(shrine.pos.x) &&
        Number.isInteger(shrine.pos.y)
      ) {
        markNodeExplored(shrine.pos);
      }
    }
  }
  if (state.sanctuaryMode === true && Array.isArray(litFloor.sanctuaries)) {
    for (const sanctuary of litFloor.sanctuaries) {
      if (
        sanctuary != null &&
        sanctuary.used !== true &&
        sanctuary.pos != null &&
        Number.isInteger(sanctuary.pos.x) &&
        Number.isInteger(sanctuary.pos.y)
      ) {
        markNodeExplored(sanctuary.pos);
      }
    }
  }
  if (state.vaultMode === true && Array.isArray(litFloor.vaults)) {
    for (const vault of litFloor.vaults) {
      if (
        vault != null &&
        vault.opened !== true &&
        vault.pos != null &&
        Number.isInteger(vault.pos.x) &&
        Number.isInteger(vault.pos.y)
      ) {
        markNodeExplored(vault.pos);
      }
    }
  }
  if (Array.isArray(litFloor.altars)) {
    for (const altarNode of litFloor.altars) {
      if (
        altarNode != null &&
        altarNode.used !== true &&
        altarNode.id !== altar.id &&
        altarNode.pos != null &&
        Number.isInteger(altarNode.pos.x) &&
        Number.isInteger(altarNode.pos.y)
      ) {
        markNodeExplored(altarNode.pos);
      }
    }
  }
  if (state.eliteTrialMode === true && Array.isArray(litFloor.eliteTrials)) {
    for (const trial of litFloor.eliteTrials) {
      if (
        trial != null &&
        trial.resolved !== true &&
        trial.pos != null &&
        Number.isInteger(trial.pos.x) &&
        Number.isInteger(trial.pos.y)
      ) {
        markNodeExplored(trial.pos);
      }
    }
  }
  if (state.secretRoomMode === true && Array.isArray(litFloor.secretRooms)) {
    for (const secretRoom of litFloor.secretRooms) {
      if (secretRoom == null || secretRoom.claimed) {
        continue;
      }
      const anchor = secretRoom.revealed ? secretRoom.pos : secretRoom.crackedWallPos;
      if (anchor != null && Number.isInteger(anchor.x) && Number.isInteger(anchor.y)) {
        markNodeExplored(anchor);
      }
    }
  }

  const visionGain = Math.max(0, boostedVision - currentVision);
  if (visionGain === 0 && revealedHiddenTraps === 0 && revealedNodes === 0) {
    return withIgnored(state, nextTick, input, 'sight_pact_no_effect');
  }

  const finalDungeon: DungeonFloor =
    trapsChanged || nextExplored !== null
      ? {
          ...litFloor,
          ...(trapsChanged && revealedTrapList !== undefined ? { traps: revealedTrapList } : {}),
          ...(nextExplored !== null ? { explored: nextExplored } : {}),
        }
      : litFloor;

  return {
    ...omitPendingAltarId(state),
    ...(safeRelics !== state.relics ? { relics: safeRelics } : {}),
    tick: nextTick,
    dungeon: finalDungeon,
    party: { ...state.party, members: sacrificedMembers },
    stats: nextStats,
    lastEvents: [
      {
        type: 'altar_resolved',
        altarId,
        kind: 'sight_pact',
        choice: 'offer',
        hpSacrificed,
        effect: 'sight_reveal',
        visionRadius: finalDungeon.visionRadius,
        revealedTraps,
        revealedNodes,
      },
    ],
  };
}

interface EliteTrialBattleContext {
  readonly trial: EliteTrialNode;
  readonly partnerSpeciesId: string;
}

function matchesEliteTrialPrimaryClan(species: SpeciesDef, kind: EliteTrialKind): boolean {
  if (kind === 'iron_gauntlet') {
    return species.clan === 'seal';
  }
  if (kind === 'ember_crucible') {
    return species.clan === 'ember';
  }
  return species.clan === 'echo';
}

function matchesEliteTrialAffinity(species: SpeciesDef, kind: EliteTrialKind): boolean {
  if (kind === 'iron_gauntlet') {
    return species.clan === 'seal' || species.element === 'metal' || species.element === 'earth';
  }
  if (kind === 'ember_crucible') {
    return species.clan === 'ember' || species.element === 'fire';
  }
  return species.clan === 'echo' || species.element === 'metal' || species.element === 'water';
}

function resolveEliteTrialEnemyPair(
  trial: EliteTrialNode,
  floor: number,
  seed: number,
  content?: ContentPack,
): readonly [string, string] {
  if (
    content === undefined ||
    (content.species.length === 0 && content.encounters.length === 0)
  ) {
    return DEFAULT_ELITE_TRIAL_FALLBACK_PAIRS[trial.kind];
  }

  const speciesById = new Map<string, SpeciesDef>();
  const sortedSpecies = [...content.species]
    .filter((sp) => typeof sp.id === 'string' && sp.id.trim().length > 0 && !isUnsafeCodexKey(sp.id.trim()))
    .sort((a, b) => compareCodeUnits(a.id.trim(), b.id.trim()));
  for (const sp of sortedSpecies) {
    const trimmed = sp.id.trim();
    if (!speciesById.has(trimmed)) {
      speciesById.set(trimmed, sp);
    }
  }

  const effectiveFloor = resolveEffectiveEncounterFloor(floor, content);
  const floorEliteSet = new Set<string>();
  const floorNonBossSet = new Set<string>();
  for (const entry of content.encounters) {
    if (effectiveFloor < entry.floorMin || effectiveFloor > entry.floorMax || entry.tier === 'boss') {
      continue;
    }
    const id = entry.speciesId.trim();
    if (id.length === 0 || isUnsafeCodexKey(id) || clampEncounterEntryWeight(entry.weight) <= 0) {
      continue;
    }
    const sp = speciesById.get(id);
    if (sp?.rarity === 'boss') {
      continue;
    }
    floorNonBossSet.add(id);
    if (entry.tier === 'elite') {
      floorEliteSet.add(id);
    }
  }

  const floorEliteIds = [...floorEliteSet].sort(compareCodeUnits);
  const floorNonBossIds = [...floorNonBossSet].sort(compareCodeUnits);
  const allNonBossIds = [...speciesById.entries()]
    .filter(([, sp]) => sp.rarity !== 'boss')
    .map(([id]) => id)
    .sort(compareCodeUnits);
  const allSpeciesIds = [...speciesById.keys()].sort(compareCodeUnits);

  const filterByPrimaryClan = (ids: readonly string[]): readonly string[] =>
    ids.filter((id) => {
      const sp = speciesById.get(id);
      return sp !== undefined && matchesEliteTrialPrimaryClan(sp, trial.kind);
    });
  const filterByAffinity = (ids: readonly string[]): readonly string[] =>
    ids.filter((id) => {
      const sp = speciesById.get(id);
      return sp !== undefined && matchesEliteTrialAffinity(sp, trial.kind);
    });

  const prioritizedPools: readonly (readonly string[])[] = [
    filterByPrimaryClan(floorEliteIds),
    filterByAffinity(floorEliteIds),
    filterByPrimaryClan(floorNonBossIds),
    filterByAffinity(floorNonBossIds),
    floorEliteIds,
    floorNonBossIds,
    filterByPrimaryClan(allNonBossIds),
    filterByAffinity(allNonBossIds),
    allNonBossIds,
    allSpeciesIds,
  ];

  let leadSpeciesId: string | undefined;
  for (const pool of prioritizedPools) {
    if (pool.length > 0) {
      const roll = hashEncounterSelectionUint32(seed, floor, `${trial.id}:lead`, trial.kind);
      leadSpeciesId = pool[roll % pool.length];
      break;
    }
  }
  if (leadSpeciesId === undefined) {
    return DEFAULT_ELITE_TRIAL_FALLBACK_PAIRS[trial.kind];
  }

  let partnerSpeciesId: string | undefined;
  for (const pool of prioritizedPools) {
    const distinct = pool.filter((id) => id !== leadSpeciesId);
    if (distinct.length > 0) {
      const roll = hashEncounterSelectionUint32(seed, floor, `${trial.id}:partner`, trial.kind);
      partnerSpeciesId = distinct[roll % distinct.length];
      break;
    }
  }
  return [leadSpeciesId, partnerSpeciesId ?? leadSpeciesId];
}

function applyEliteTrialModifier(
  enemy: CreatureInstance,
  kind: EliteTrialKind,
): CreatureInstance {
  if (kind === 'iron_gauntlet') {
    return {
      ...enemy,
      shield: Math.min(MAX_SAFE_STAT, enemy.shield + ELITE_TRIAL_IRON_EXTRA_SHIELD),
    };
  }
  if (kind === 'ember_crucible') {
    const baseScaleBp =
      enemy.powerScaleBp !== undefined &&
      Number.isFinite(enemy.powerScaleBp) &&
      enemy.powerScaleBp > 0
        ? Math.max(1, Math.min(MAX_ENCOUNTER_SLOT_SCALE_BP, Math.floor(enemy.powerScaleBp)))
        : 10000;
    const boostedScaleBp = Math.min(
      MAX_ENCOUNTER_SLOT_SCALE_BP,
      baseScaleBp + ELITE_TRIAL_EMBER_OFFENSE_BONUS_BP,
    );
    const boostedAtk = applyBp(enemy.atk, ELITE_TRIAL_EMBER_OFFENSE_BONUS_BP, 1);
    const { powerScaleBp: _prevScale, ...enemyBase } = enemy;
    void _prevScale;
    return {
      ...enemyBase,
      atk: boostedAtk,
      ...(boostedScaleBp !== 10000 ? { powerScaleBp: boostedScaleBp } : {}),
    };
  }
  // kind === 'echo_duel'
  return {
    ...enemy,
    spd: Math.min(MAX_SAFE_STAT, enemy.spd + ELITE_TRIAL_ECHO_SPD_BONUS),
    charge: Math.min(enemy.maxCharge, enemy.charge + ELITE_TRIAL_ECHO_CHARGE_BONUS),
  };
}

function handleChooseEliteTrial(
  state: RunState,
  input: Extract<Input, { readonly type: 'choose_elite_trial' }>,
  nextTick: number,
  content?: ContentPack,
): RunState {
  if (state.phase !== 'explore') {
    return withIgnored(state, nextTick, input, 'not_in_explore_phase');
  }
  if (!hasLivingPartyMember(state.party)) {
    return transitionExploreToPartyDefeated(state, nextTick);
  }
  if (hasPendingBattleReward(state)) {
    return withIgnored(state, nextTick, input, 'battle_reward_pending');
  }
  if (hasPendingShrineOffer(state)) {
    return withIgnored(state, nextTick, input, 'shrine_offer_pending');
  }
  if (hasPendingSanctuary(state)) {
    return withIgnored(state, nextTick, input, 'sanctuary_choice_pending');
  }
  if (hasPendingVault(state)) {
    return withIgnored(state, nextTick, input, 'vault_choice_pending');
  }
  if (hasPendingAltar(state)) {
    return withIgnored(state, nextTick, input, 'altar_choice_pending');
  }
  if (!hasPendingEliteTrial(state)) {
    return withIgnored(state, nextTick, input, 'no_pending_elite_trial');
  }

  const eliteTrialId = state.pendingEliteTrialId;
  const trial = Array.isArray(state.dungeon.eliteTrials)
    ? state.dungeon.eliteTrials.find((t) => t != null && t.id === eliteTrialId)
    : undefined;
  if (
    trial === undefined ||
    trial.resolved ||
    trial.pos == null ||
    !Number.isInteger(trial.pos.x) ||
    !Number.isInteger(trial.pos.y) ||
    trial.pos.x !== state.dungeon.playerPos.x ||
    trial.pos.y !== state.dungeon.playerPos.y
  ) {
    return withIgnored(state, nextTick, input, 'elite_trial_not_found');
  }

  const choice: EliteTrialChoice = input.choice;
  if (choice !== 'accept' && choice !== 'leave') {
    return withIgnored(state, nextTick, input, 'invalid_elite_trial_choice');
  }

  const safeFloor = sanitizeFloorNumber(readOwnEnumerableDataProp(state, 'floor'));
  const safeMaxFloors = Math.max(
    safeFloor,
    sanitizePositiveMaxFloors(readOwnEnumerableDataProp(state, 'maxFloors'), safeFloor),
  );
  const clearedState: RunState = {
    ...omitPendingEliteTrialId(state),
    floor: safeFloor,
    maxFloors: safeMaxFloors,
  };
  if (choice === 'leave') {
    return {
      ...clearedState,
      tick: nextTick,
      lastEvents: [
        {
          type: 'elite_trial_resolved',
          eliteTrialId: trial.id,
          kind: trial.kind,
          rewardKind: trial.rewardKind,
          choice: 'leave',
        },
      ],
    };
  }
  const [leadSpeciesId, partnerSpeciesId] = resolveEliteTrialEnemyPair(
    trial,
    safeFloor,
    state.seed,
    content,
  );
  const trialEncounter: EncounterNode = {
    id: trial.id,
    speciesId: leadSpeciesId,
    pos: trial.pos,
    tier: 'elite',
    aiState: 'idle',
    aggroRadius: 0,
    resolved: false,
  };

  return enterBattle(
    clearedState,
    state.dungeon,
    state.rngState,
    nextTick,
    sanitizeSafeNonNegStatInt(state.stats.stepsTaken),
    trialEncounter,
    'player',
    [],
    content,
    { trial, partnerSpeciesId },
  );
}

function handleChooseSanctuary(
  state: RunState,
  input: Extract<Input, { readonly type: 'choose_sanctuary' }>,
  nextTick: number,
): RunState {
  if (state.phase !== 'explore') {
    return withIgnored(state, nextTick, input, 'not_in_explore_phase');
  }
  if (!hasLivingPartyMember(state.party)) {
    return transitionExploreToPartyDefeated(state, nextTick);
  }
  if (hasPendingBattleReward(state)) {
    return withIgnored(state, nextTick, input, 'battle_reward_pending');
  }
  if (hasPendingShrineOffer(state)) {
    return withIgnored(state, nextTick, input, 'shrine_offer_pending');
  }
  if (hasPendingVault(state)) {
    return withIgnored(state, nextTick, input, 'vault_choice_pending');
  }
  if (hasPendingAltar(state)) {
    return withIgnored(state, nextTick, input, 'altar_choice_pending');
  }
  if (hasPendingEliteTrial(state)) {
    return withIgnored(state, nextTick, input, 'pending_elite_trial_choice');
  }
  if (!hasPendingSanctuary(state)) {
    return withIgnored(state, nextTick, input, 'no_pending_sanctuary');
  }
  const sanctuaryId = state.pendingSanctuaryId;
  const sanctuary = Array.isArray(state.dungeon.sanctuaries)
    ? state.dungeon.sanctuaries.find((s) => s != null && s.id === sanctuaryId)
    : undefined;
  if (
    sanctuary === undefined ||
    sanctuary.used ||
    sanctuary.pos == null ||
    !Number.isInteger(sanctuary.pos.x) ||
    !Number.isInteger(sanctuary.pos.y) ||
    sanctuary.pos.x !== state.dungeon.playerPos.x ||
    sanctuary.pos.y !== state.dungeon.playerPos.y
  ) {
    return withIgnored(state, nextTick, input, 'sanctuary_not_found');
  }

  const choice: SanctuaryChoice = input.choice;
  if (choice !== 'kindle' && choice !== 'meditate' && choice !== 'leave') {
    return withIgnored(state, nextTick, input, 'invalid_sanctuary_choice');
  }

  if (choice === 'leave') {
    return {
      ...omitPendingSanctuaryId(state),
      tick: nextTick,
      lastEvents: [
        {
          type: 'sanctuary_resolved',
          sanctuaryId,
          choice: 'leave',
          hostilityDelta: 0,
        },
      ],
    };
  }

  const events: SimEvent[] = [];
  let partyChanged = false;

  if (choice === 'kindle') {
    const healedMembers = state.party.members.map((member) => {
      if (
        member == null ||
        !Number.isFinite(member.hp) ||
        !Number.isFinite(member.maxHp) ||
        member.maxHp <= 0
      ) {
        return member;
      }
      if (member.hp <= 0) {
        const revivedHp = Math.min(
          member.maxHp,
          Math.max(1, Math.floor((member.maxHp * SANCTUARY_KINDLE_REVIVE_PCT) / 100)),
        );
        partyChanged = true;
        events.push({
          type: 'heal_resolved',
          actorUid: member.uid,
          targetUid: member.uid,
          amount: revivedHp,
          resultingHp: revivedHp,
        });
        return { ...member, hp: revivedHp };
      }
      if (member.hp >= member.maxHp) {
        return member;
      }
      const healAmount = Math.min(
        member.maxHp - member.hp,
        Math.max(1, Math.floor((member.maxHp * SANCTUARY_KINDLE_HEAL_PCT) / 100)),
      );
      if (healAmount <= 0) {
        return member;
      }
      partyChanged = true;
      const resultingHp = member.hp + healAmount;
      events.push({
        type: 'heal_resolved',
        actorUid: member.uid,
        targetUid: member.uid,
        amount: healAmount,
        resultingHp,
      });
      return { ...member, hp: resultingHp };
    });

    const nextParty: PartyState = partyChanged
      ? { ...state.party, members: healedMembers }
      : state.party;
    const nextHostility = state.floorHostility + SANCTUARY_KINDLE_HOSTILITY_DELTA;
    const nextDungeon = markSanctuaryUsed(state.dungeon, sanctuaryId);
    events.push({
      type: 'sanctuary_resolved',
      sanctuaryId,
      choice: 'kindle',
      hostilityDelta: SANCTUARY_KINDLE_HOSTILITY_DELTA,
    });

    return {
      ...omitPendingSanctuaryId(state),
      tick: nextTick,
      floorHostility: nextHostility,
      dungeon: nextDungeon,
      party: nextParty,
      lastEvents: events,
    };
  }

  // choice === 'meditate'
  const nextHostility = Math.max(0, state.floorHostility - SANCTUARY_MEDITATE_HOSTILITY_RELIEF);
  const rawDelta = nextHostility - state.floorHostility;
  const hostilityDelta = rawDelta === 0 ? 0 : rawDelta;

  const meditatedMembers = state.party.members.map((member) => {
    if (!isLivingMember(member) || !Number.isFinite(member.maxHp)) {
      return member;
    }
    let resultingHp = member.hp;
    if (member.hp < member.maxHp) {
      const healAmount = Math.min(
        member.maxHp - member.hp,
        Math.max(1, Math.floor((member.maxHp * SANCTUARY_MEDITATE_HEAL_PCT) / 100)),
      );
      if (healAmount > 0) {
        resultingHp = member.hp + healAmount;
        events.push({
          type: 'heal_resolved',
          actorUid: member.uid,
          targetUid: member.uid,
          amount: healAmount,
          resultingHp,
        });
      }
    }
    const resultingCharge = Math.min(
      member.maxCharge,
      member.charge + SANCTUARY_MEDITATE_CHARGE_GAIN,
    );
    if (resultingHp !== member.hp || resultingCharge !== member.charge) {
      partyChanged = true;
      return { ...member, hp: resultingHp, charge: resultingCharge };
    }
    return member;
  });

  const nextParty: PartyState = partyChanged
    ? { ...state.party, members: meditatedMembers }
    : state.party;
  const nextDungeon = markSanctuaryUsed(state.dungeon, sanctuaryId);
  events.push({
    type: 'sanctuary_resolved',
    sanctuaryId,
    choice: 'meditate',
    hostilityDelta,
  });

  return {
    ...omitPendingSanctuaryId(state),
    tick: nextTick,
    floorHostility: nextHostility,
    dungeon: nextDungeon,
    party: nextParty,
    lastEvents: events,
  };
}

function healPartyAtShrine(party: PartyState, events: SimEvent[]): PartyState {
  let partyChanged = false;
  const healedMembers = party.members.map((member) => {
    if (
      member == null ||
      !Number.isFinite(member.hp) ||
      !Number.isFinite(member.maxHp) ||
      member.maxHp <= 0
    ) {
      return member;
    }
    if (member.hp >= member.maxHp) {
      return member;
    }
    const ratioBp = member.hp <= 0 ? SHRINE_REVIVE_BP : SHRINE_HEAL_LIVING_BP;
    const healAmount = Math.min(
      member.maxHp - member.hp,
      Math.max(1, Math.floor((member.maxHp * ratioBp) / 10000)),
    );
    if (healAmount <= 0) {
      return member;
    }
    partyChanged = true;
    const resultingHp = member.hp + healAmount;
    events.push({
      type: 'heal_resolved',
      actorUid: member.uid,
      targetUid: member.uid,
      amount: healAmount,
      resultingHp,
    });
    return { ...member, hp: resultingHp };
  });
  return partyChanged ? { ...party, members: healedMembers } : party;
}

function collectAvailableShrineRelicIds(
  relics: readonly RelicInstance[],
  content?: ContentPack,
): readonly string[] {
  const heldIds = collectHeldRelicIds(relics, true);
  const available: string[] = [];
  const seenCandidates = new Set<string>();
  if (content !== undefined && Array.isArray(content.relics) && content.relics.length > 0) {
    for (const relic of content.relics) {
      if (relic == null || typeof relic.id !== 'string') {
        continue;
      }
      const trimmed = relic.id.trim();
      if (
        trimmed.length > 0 &&
        !isUnsafeCodexKey(trimmed) &&
        !heldIds.has(trimmed) &&
        !seenCandidates.has(trimmed)
      ) {
        seenCandidates.add(trimmed);
        available.push(trimmed);
      }
    }
  } else {
    for (const rawId of FALLBACK_SHRINE_RELIC_IDS) {
      const trimmed = rawId.trim();
      if (trimmed.length > 0 && !heldIds.has(trimmed) && !seenCandidates.has(trimmed)) {
        seenCandidates.add(trimmed);
        available.push(trimmed);
      }
    }
  }
  available.sort(compareCodeUnits);
  return available;
}

function sampleShrineOfferRelicIds(
  available: readonly string[],
  rngState: RngState,
): {
  readonly relicIds: readonly string[];
  readonly rngState: RngState;
} {
  const pool = [...available];
  const offerCount = Math.min(3, pool.length);
  const offered: string[] = [];
  let nextRng = rngState;
  for (let i = 0; i < offerCount; i += 1) {
    const draw = nextUint32(nextRng);
    nextRng = draw.state;
    const pickIdx = i + (draw.value % (pool.length - i));
    const picked = pool[pickIdx];
    const atI = pool[i];
    if (picked !== undefined && atI !== undefined) {
      pool[pickIdx] = atI;
      pool[i] = picked;
      offered.push(picked);
    }
  }
  return { relicIds: offered, rngState: nextRng };
}

function applyRelicVisionRadius(
  floor: DungeonFloor,
  relics: readonly RelicInstance[],
  party: PartyState,
  content?: ContentPack,
  floorThemeMode = false,
  floorTheme?: FloorThemeRuntimeState,
  altarMode = false,
): DungeonFloor {
  const shrineRelicProfile = computeRelicCombatProfile(
    relics,
    party,
    sanitizeRelicContentPack(content),
  );
  const usedSightAltars =
    altarMode && Array.isArray(floor.altars)
      ? floor.altars.filter((a) => a != null && a.used && a.kind === 'sight_pact').length
      : 0;
  const totalVisionDelta =
    shrineRelicProfile.visionRadiusDelta + usedSightAltars * ALTAR_SIGHT_VISION_BONUS;
  const desiredVisionRadius = floorThemeMode
    ? computeFloorVisionRadius(floor.floorIndex, totalVisionDelta)
    : Math.max(
        MIN_VISION_RADIUS,
        Math.min(MAX_VISION_RADIUS, BASE_VISION_RADIUS + totalVisionDelta),
      );
  if (desiredVisionRadius !== floor.visionRadius) {
    const resizedFloor = {
      ...floor,
      visionRadius: desiredVisionRadius,
    };
    let safeTheme: FloorThemeRuntimeState | null = null;
    if (
      floorThemeMode &&
      floorTheme != null &&
      typeof floorTheme === 'object'
    ) {
      try {
        if (!Array.isArray(floorTheme)) {
          safeTheme = floorTheme;
        }
      } catch {
        safeTheme = null;
      }
    }
    return applyResizedFloorThemeVisibility(resizedFloor, floorThemeMode, safeTheme);
  }
  return floor;
}

function applyShrineBlessing(
  party: PartyState,
  relics: readonly RelicInstance[],
  rngState: RngState,
  events: SimEvent[],
  content?: ContentPack,
): {
  readonly party: PartyState;
  readonly relics: readonly RelicInstance[];
  readonly rngState: RngState;
} {
  const safeRelics = compactRelicList(relics);
  let nextParty = healPartyAtShrine(party, events);
  const available = collectAvailableShrineRelicIds(safeRelics, content);

  let nextRelics: readonly RelicInstance[] = safeRelics;
  let nextRngState = rngState;
  if (available.length > 0) {
    const draw = nextUint32(rngState);
    nextRngState = draw.state;
    const chosenId = available[draw.value % available.length];
    if (chosenId !== undefined) {
      nextRelics = [
        ...safeRelics,
        {
          id: chosenId,
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        },
      ];
      nextParty = applyRelicPickupMaxHpMod(nextParty, chosenId, content);
    }
  }

  return {
    party: nextParty,
    relics: nextRelics,
    rngState: nextRngState,
  };
}

function claimShrine(
  state: RunState,
  floor: DungeonFloor,
  shrineId: string,
  nextTick: number,
  nextStepsTaken: number,
  priorEvents: readonly SimEvent[],
  content?: ContentPack,
): RunState {
  if (state.shrineChoiceMode === true) {
    const encounterStep = advanceEncounters(floor);
    const movedEncounterEvents = mapEncounterMoves(encounterStep.movedEncounters);
    if (encounterStep.triggeredEncounterId !== undefined) {
      const triggered = encounterStep.floor.encounters.find(
        (e) => e != null && e.id === encounterStep.triggeredEncounterId,
      );
      if (triggered !== undefined) {
        return enterBattle(
          state,
          encounterStep.floor,
          state.rngState,
          nextTick,
          nextStepsTaken,
          triggered,
          'enemy',
          [...priorEvents, ...movedEncounterEvents],
          content,
        );
      }
    }

    const claimedFloor = markShrineClaimed(encounterStep.floor, shrineId);
    const events: SimEvent[] = [
      ...priorEvents,
      {
        type: 'shrine_claimed',
        shrineId,
        pos: claimedFloor.playerPos,
      },
    ];
    const calmedHostility = Math.max(0, state.floorHostility - SHRINE_HOSTILITY_RELIEF);
    const healedParty = healPartyAtShrine(state.party, events);
    events.push(...movedEncounterEvents);
    const safeRelics = compactRelicList(state.relics);
    const available = collectAvailableShrineRelicIds(safeRelics, content);
    if (available.length > 0) {
      const sampled = sampleShrineOfferRelicIds(available, state.rngState);
      return {
        ...omitPendingShrineOffer(state),
        ...(safeRelics !== state.relics ? { relics: safeRelics } : {}),
        tick: nextTick,
        rngState: sampled.rngState,
        floorHostility: calmedHostility,
        dungeon: claimedFloor,
        party: healedParty,
        pendingShrineOffer: {
          shrineId,
          relicIds: sampled.relicIds,
        },
        stats: {
          ...state.stats,
          stepsTaken: nextStepsTaken,
        },
        lastEvents: events,
      };
    }

    return {
      ...omitPendingShrineOffer(state),
      ...(safeRelics !== state.relics ? { relics: safeRelics } : {}),
      tick: nextTick,
      rngState: state.rngState,
      floorHostility: calmedHostility,
      dungeon: claimedFloor,
      party: healedParty,
      stats: {
        ...state.stats,
        stepsTaken: nextStepsTaken,
      },
      lastEvents: events,
    };
  }

  const claimedFloor = markShrineClaimed(floor, shrineId);
  const events: SimEvent[] = [
    ...priorEvents,
    {
      type: 'shrine_claimed',
      shrineId,
      pos: claimedFloor.playerPos,
    },
  ];
  const calmedHostility = Math.max(0, state.floorHostility - SHRINE_HOSTILITY_RELIEF);

  const blessing = applyShrineBlessing(
    state.party,
    state.relics,
    state.rngState,
    events,
    content,
  );
  const shrineState: RunState = {
    ...state,
    floorHostility: calmedHostility,
    party: blessing.party,
    relics: blessing.relics,
  };
  const effectiveClaimedFloor = applyRelicVisionRadius(
    claimedFloor,
    blessing.relics,
    blessing.party,
    content,
    state.floorThemeMode === true,
    state.floorTheme,
    state.altarMode === true,
  );
  return advanceEncountersAndMaybeEngage(
    shrineState,
    effectiveClaimedFloor,
    blessing.rngState,
    nextTick,
    nextStepsTaken,
    events,
    content,
  );
}

function advancePartyOnDescend(
  party: PartyState,
  events: SimEvent[],
  relics?: readonly RelicInstance[],
  content?: ContentPack,
  relicSynergyMode?: boolean,
): PartyState {
  const floorHealDeltaBp = computeRelicCombatProfile(
    relics,
    party,
    content,
    relicSynergyMode,
  ).floorHealDeltaBp;
  const livingHealBp = Math.max(0, Math.min(7000, DESCEND_HEAL_LIVING_BP + floorHealDeltaBp));
  const reviveHealBp = Math.max(500, Math.min(7500, DESCEND_REVIVE_BP + floorHealDeltaBp));
  const members = party.members.map((member) => {
    if (
      member == null ||
      !Number.isFinite(member.hp) ||
      !Number.isFinite(member.maxHp) ||
      member.maxHp <= 0
    ) {
      return member;
    }
    const wasUndamaged = member.hp >= member.maxHp;
    const wasFainted = member.hp <= 0;
    const nextMaxHp = member.maxHp + FLOOR_GROWTH_MAX_HP;
    const nextAtk = member.atk + FLOOR_GROWTH_ATK;
    const nextDef = member.def + FLOOR_GROWTH_DEF;
    const nextLevel = member.level + 1;

    if (wasUndamaged) {
      return {
        ...member,
        level: nextLevel,
        maxHp: nextMaxHp,
        hp: nextMaxHp,
        atk: nextAtk,
        def: nextDef,
        weakness: 0,
      };
    }

    const baseHpAfterGrowth = wasFainted ? 0 : member.hp + FLOOR_GROWTH_MAX_HP;
    const healBp = wasFainted ? reviveHealBp : livingHealBp;
    const healAmount =
      healBp > 0
        ? Math.min(
            nextMaxHp - baseHpAfterGrowth,
            Math.max(1, Math.floor((nextMaxHp * healBp) / 10000)),
          )
        : 0;
    const resultingHp = baseHpAfterGrowth + healAmount;
    if (healAmount > 0) {
      events.push({
        type: 'heal_resolved',
        actorUid: member.uid,
        targetUid: member.uid,
        amount: healAmount,
        resultingHp,
      });
    }

    return {
      ...member,
      level: nextLevel,
      maxHp: nextMaxHp,
      hp: resultingHp,
      atk: nextAtk,
      def: nextDef,
      weakness: 0,
    };
  });

  return {
    ...party,
    members: syncPartyRows(members, party.activeIndex),
  };
}

function calmFledEncounter(floor: DungeonFloor, encounterId: string): DungeonFloor {
  let changed = false;
  const encounters = floor.encounters.map((enc) => {
    if (enc != null && enc.id === encounterId && !enc.resolved && enc.tier !== 'boss') {
      changed = true;
      return {
        ...enc,
        aiState: 'idle' as const,
        disengageGraceSteps: FLEE_DISENGAGE_GRACE_STEPS,
      };
    }
    return enc;
  });
  return changed ? { ...floor, encounters } : floor;
}

function clearEncounterDisengageGrace(floor: DungeonFloor, encounterId: string): DungeonFloor {
  let changed = false;
  const encounters = floor.encounters.map((enc) => {
    if (enc != null && enc.id === encounterId && enc.disengageGraceSteps !== undefined) {
      changed = true;
      const { disengageGraceSteps: _omittedGrace, ...restEnc } = enc;
      void _omittedGrace;
      return restEnc;
    }
    return enc;
  });
  return changed ? { ...floor, encounters } : floor;
}

function createInitialParty(members: readonly CreatureInstance[]): PartyState {
  return {
    members: syncPartyRows(members, 0),
    activeIndex: 0,
    maxSize: 3,
  };
}

function computeCodexSummary(
  entries: Readonly<Record<string, CodexEntry>>,
  rawTotalSpeciesCount: number,
): CodexSnapshot {
  let pactedSpeciesCount = 0;
  for (const key of Object.keys(entries)) {
    const entry = entries[key];
    if (entry !== undefined && entry.pactedCount > 0) {
      pactedSpeciesCount += 1;
    }
  }

  const totalSpeciesCount =
    rawTotalSpeciesCount > 0 ? Math.max(rawTotalSpeciesCount, pactedSpeciesCount) : 0;

  const globalBonusBp =
    totalSpeciesCount > 0
      ? Math.min(1000, Math.floor((pactedSpeciesCount * 1000) / totalSpeciesCount))
      : 0;

  return {
    entries,
    pactedSpeciesCount,
    totalSpeciesCount,
    globalBonusBp,
  };
}

function compareCodeUnits(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

const MAX_SAFE_AFFIX_SCAN = 1024;
const MAX_SAFE_CODEX_ENTRIES = 1024;

interface CarriedCodexSnapshot {
  readonly valid: boolean;
  readonly entries: Record<string, CodexEntry>;
  readonly pactedSpeciesCount: number;
  readonly totalSpeciesCount: number;
}

function appendSafeAffixes(raw: unknown, seen: Set<string>, out: string[]): void {
  const meta = readSafeArrayMeta(raw, MAX_SAFE_AFFIX_SCAN);
  if (meta.kind !== 'array') return;
  const arr = raw as readonly unknown[];
  for (let i = 0; i < meta.scanLength; i += 1) {
    const slot = readSafeOwnElement(arr, i);
    if (!slot.ok || !slot.present || typeof slot.value !== 'string') continue;
    const trimmed = slot.value.trim();
    if (trimmed.length > 0 && !isUnsafeCodexKey(trimmed) && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
}

function mergeAffixList(
  existing: readonly string[],
  added: readonly string[],
): readonly string[] {
  const merged: string[] = [];
  const seen = new Set<string>();
  appendSafeAffixes(existing, seen, merged);
  appendSafeAffixes(added, seen, merged);
  merged.sort(compareCodeUnits);
  return merged;
}

function isUnsafeCodexKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

function safeNonNegCodexInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.min(Number.MAX_SAFE_INTEGER, Math.floor(value))
    : 0;
}

function snapshotSafeCarriedCodex(codex: unknown): CarriedCodexSnapshot {
  const entries: Record<string, CodexEntry> = {};
  const rProp = (o: unknown, k: string): unknown => {
    try { return (o as Record<string, unknown>)[k]; } catch { return undefined; }
  };
  let rawEntries: unknown;
  try {
    if (codex == null || typeof codex !== 'object' || Array.isArray(codex)) {
      return { valid: false, entries, pactedSpeciesCount: 0, totalSpeciesCount: 0 };
    }
    rawEntries = (codex as CodexSnapshot).entries;
  } catch {
    return { valid: false, entries, pactedSpeciesCount: 0, totalSpeciesCount: 0 };
  }
  const rawTotal = rProp(codex, 'totalSpeciesCount');
  const totalSpeciesCount =
    typeof rawTotal === 'number' && Number.isFinite(rawTotal) && rawTotal > 0
      ? Math.min(MAX_SAFE_STAT, Math.floor(rawTotal))
      : 0;
  let pactedSpeciesCount = 0;
  if (rawEntries != null && typeof rawEntries === 'object') {
    let keys: string[];
    try { keys = Array.isArray(rawEntries) ? [] : Object.keys(rawEntries); } catch { keys = []; }
    const scanLen = keys.length > MAX_SAFE_CODEX_ENTRIES ? MAX_SAFE_CODEX_ENTRIES : keys.length;
    for (let i = 0; i < scanLen; i += 1) {
      const key = keys[i]!;
      if (key.length === 0 || isUnsafeCodexKey(key)) continue;
      let entry: unknown;
      try {
        entry = Object.prototype.hasOwnProperty.call(rawEntries, key) ? (rawEntries as Record<string, unknown>)[key] : undefined;
        if (entry == null || typeof entry !== 'object' || Array.isArray(entry)) continue;
      } catch { continue; }
      const pactedCount = safeNonNegCodexInt(rProp(entry, 'pactedCount'));
      if (pactedCount > 0) pactedSpeciesCount += 1;
      const rawSpeciesId = rProp(entry, 'speciesId');
      entries[key] = {
        speciesId:
          typeof rawSpeciesId === 'string' && rawSpeciesId.length > 0 && !isUnsafeCodexKey(rawSpeciesId)
            ? rawSpeciesId
            : key,
        seenCount: Math.max(pactedCount, safeNonNegCodexInt(rProp(entry, 'seenCount'))),
        pactedCount,
        discoveredAffixes: mergeAffixList([], rProp(entry, 'discoveredAffixes') as readonly string[]),
      };
    }
  }
  return { valid: true, entries, pactedSpeciesCount, totalSpeciesCount };
}

function buildCodexWithStarters(
  carried: CarriedCodexSnapshot,
  starters: readonly { readonly speciesId: string; readonly affixes: readonly string[] }[],
  contentSpeciesCount?: number,
): CodexSnapshot {
  const clonedEntries: Record<string, CodexEntry> = { ...carried.entries };
  for (const starter of starters) {
    if (isUnsafeCodexKey(starter.speciesId)) {
      continue;
    }
    const existing = Object.prototype.hasOwnProperty.call(clonedEntries, starter.speciesId)
      ? clonedEntries[starter.speciesId]
      : undefined;
    if (existing === undefined) {
      clonedEntries[starter.speciesId] = {
        speciesId: starter.speciesId,
        seenCount: 1,
        pactedCount: 1,
        discoveredAffixes: mergeAffixList([], starter.affixes),
      };
    } else {
      const nextPacted = Math.max(1, existing.pactedCount);
      clonedEntries[starter.speciesId] = {
        speciesId: existing.speciesId,
        seenCount: Math.max(nextPacted, existing.seenCount),
        pactedCount: nextPacted,
        discoveredAffixes: mergeAffixList(existing.discoveredAffixes, starter.affixes),
      };
    }
  }

  const hasContentCount = contentSpeciesCount !== undefined && contentSpeciesCount > 0;
  const fallbackTotal = hasContentCount ? contentSpeciesCount : DEFAULT_TOTAL_SPECIES;
  const carriedTotal = carried.valid ? carried.totalSpeciesCount : fallbackTotal;
  const totalSpeciesCount =
    carriedTotal > 0 ? Math.max(carriedTotal, hasContentCount ? contentSpeciesCount : 0) : 0;

  return computeCodexSummary(clonedEntries, totalSpeciesCount);
}

function cloneCodexWithStarters(
  codex: CodexSnapshot | undefined,
  starters: readonly { readonly speciesId: string; readonly affixes: readonly string[] }[],
  contentSpeciesCount?: number,
): CodexSnapshot {
  return buildCodexWithStarters(snapshotSafeCarriedCodex(codex), starters, contentSpeciesCount);
}

function recordSpeciesSeen(codex: CodexSnapshot, speciesId: string): CodexSnapshot {
  const existing = Object.prototype.hasOwnProperty.call(codex.entries, speciesId)
    ? codex.entries[speciesId]
    : undefined;
  const updatedEntry: CodexEntry =
    existing === undefined
      ? {
          speciesId,
          seenCount: 1,
          pactedCount: 0,
          discoveredAffixes: [],
        }
      : {
          speciesId: existing.speciesId,
          seenCount: existing.seenCount + 1,
          pactedCount: existing.pactedCount,
          discoveredAffixes: [...existing.discoveredAffixes],
        };

  return computeCodexSummary(
    {
      ...codex.entries,
      [speciesId]: updatedEntry,
    },
    codex.totalSpeciesCount,
  );
}

function selectPreferredBossEntries(
  entries: readonly FloorEncounterEntry[],
  rarityById: ReadonlyMap<string, Rarity>,
): readonly FloorEncounterEntry[] {
  const bossRarity = entries.filter((entry) => rarityById.get(entry.speciesId.trim()) === 'boss');
  if (bossRarity.length > 0) {
    return bossRarity;
  }
  const rareRarity = entries.filter((entry) => rarityById.get(entry.speciesId.trim()) === 'rare');
  if (rareRarity.length > 0) {
    return rareRarity;
  }
  return entries;
}

function pickWeightedSpeciesId(
  entries: readonly FloorEncounterEntry[],
  cursor?: RngCursor,
  resolveSpeciesId?: (entry: FloorEncounterEntry) => string,
): string | undefined {
  const sortedEntries = [...entries].sort((a, b) =>
    compareCodeUnits(encounterEntryCanonicalKey(a), encounterEntryCanonicalKey(b)),
  );
  const weighted: string[] = [];
  for (const entry of sortedEntries) {
    const speciesId = entry.speciesId.trim();
    if (speciesId.length === 0 || !Number.isFinite(entry.weight) || entry.weight <= 0) {
      continue;
    }
    const resolved = resolveSpeciesId !== undefined ? resolveSpeciesId(entry).trim() : '';
    const effectiveId = resolved.length > 0 ? resolved : speciesId;
    const weight = Math.max(1, Math.min(MAX_ENCOUNTER_ENTRY_WEIGHT, Math.floor(entry.weight)));
    for (let w = 0; w < weight; w += 1) {
      weighted.push(effectiveId);
    }
  }
  const first = weighted[0];
  if (first === undefined) {
    return undefined;
  }
  if (cursor === undefined || weighted.every((id) => id === first)) {
    return first;
  }
  return weighted[cursor.nextInt(0, weighted.length - 1)] ?? first;
}

function resolveEffectiveEncounterFloor(
  floorIndex: number,
  content: ContentPack,
  tierFilter?: EncounterNode['tier'],
): number {
  let maxEncounterFloor = -Infinity;
  for (const entry of content.encounters) {
    if (tierFilter !== undefined && entry.tier !== tierFilter) {
      continue;
    }
    const speciesId = entry.speciesId.trim();
    if (
      speciesId.length === 0 ||
      !Number.isFinite(entry.weight) ||
      entry.weight <= 0 ||
      !Number.isFinite(entry.floorMin) ||
      !Number.isFinite(entry.floorMax)
    ) {
      continue;
    }
    if (floorIndex >= entry.floorMin && floorIndex <= entry.floorMax) {
      return floorIndex;
    }
    if (entry.floorMax > maxEncounterFloor) {
      maxEncounterFloor = entry.floorMax;
    }
  }
  return Number.isFinite(maxEncounterFloor)
    ? Math.min(floorIndex, maxEncounterFloor)
    : floorIndex;
}

function buildDungeonConfig(
  floorIndex: number,
  maxFloors: number,
  content?: ContentPack,
  cursor?: RngCursor,
  visionRadiusDelta = 0,
  includeSanctuary = false,
  includeVault = false,
  includeTraps = false,
  useFloorProfile = false,
  includeAltar = false,
  includeEliteTrial = false,
  includeSecretRoom = false,
): DungeonConfig {
  const isBossFloor = floorIndex % 3 === 0 || (maxFloors >= 5 && floorIndex === maxFloors);
  const visionRadius = useFloorProfile
    ? visionRadiusDelta !== 0
      ? computeFloorVisionRadius(floorIndex, visionRadiusDelta)
      : undefined
    : visionRadiusDelta !== 0
      ? Math.max(MIN_VISION_RADIUS, Math.min(MAX_VISION_RADIUS, BASE_VISION_RADIUS + visionRadiusDelta))
      : undefined;
  if (content === undefined || content.encounters.length === 0) {
    return {
      floorIndex,
      isBossFloor,
      ...(visionRadius !== undefined ? { visionRadius } : {}),
      ...(includeSanctuary ? { includeSanctuary: true } : {}),
      ...(includeVault ? { includeVault: true } : {}),
      ...(includeAltar ? { includeAltar: true } : {}),
      ...(includeEliteTrial ? { includeEliteTrial: true } : {}),
      ...(includeTraps ? { includeTraps: true } : {}),
      ...(includeSecretRoom ? { includeSecretRoom: true } : {}),
      ...(useFloorProfile ? { useFloorProfile: true } : {}),
    };
  }

  const commonSpeciesPool: string[] = [];
  const eliteSpeciesPool: string[] = [];
  const bossEntries: FloorEncounterEntry[] = [];
  const eliteEntries: FloorEncounterEntry[] = [];
  const commonEntries: FloorEncounterEntry[] = [];
  const sortedEncounters = [...content.encounters].sort((a, b) => {
    const tierCmp = compareCodeUnits(a.tier, b.tier);
    if (tierCmp !== 0) {
      return tierCmp;
    }
    const fMinCmp = Math.floor(a.floorMin) - Math.floor(b.floorMin);
    if (fMinCmp !== 0) {
      return fMinCmp;
    }
    const fMaxCmp = Math.floor(a.floorMax) - Math.floor(b.floorMax);
    if (fMaxCmp !== 0) {
      return fMaxCmp;
    }
    if (a.tier === 'common') {
      const partnerCmp = compareCodeUnits(
        a.partnerSpeciesId?.trim() ?? '',
        b.partnerSpeciesId?.trim() ?? '',
      );
      if (partnerCmp !== 0) {
        return partnerCmp;
      }
    }
    return compareCodeUnits(encounterEntryCanonicalKey(a), encounterEntryCanonicalKey(b));
  });

  const effectiveFloor = resolveEffectiveEncounterFloor(floorIndex, content);
  for (const entry of sortedEncounters) {
    if (effectiveFloor < entry.floorMin || effectiveFloor > entry.floorMax) {
      continue;
    }
    const speciesId = entry.speciesId.trim();
    if (speciesId.length === 0 || !Number.isFinite(entry.weight) || entry.weight <= 0) {
      continue;
    }
    const weight = Math.max(1, Math.min(MAX_ENCOUNTER_ENTRY_WEIGHT, Math.floor(entry.weight)));
    if (entry.tier === 'boss') {
      bossEntries.push(entry);
    } else if (entry.tier === 'elite') {
      eliteEntries.push(entry);
    } else {
      commonEntries.push(entry);
      for (let w = 0; w < weight; w += 1) {
        commonSpeciesPool.push(speciesId);
      }
    }
  }

  // Canonicalize non-boss overworld elite pool leads to each authored encounter's front slot when
  // that frontline species uniquely identifies the same elite encounter on this floor, while keeping
  // `eliteEntries` intact so Floor 5 boss promotion still rotates across all rare guardians.
  const eliteIdentityFor = (entry: FloorEncounterEntry): string => {
    const encId = entry.encounterId?.trim() ?? '';
    return encId.length > 0 ? `id:${encId}` : `slots:${encounterSlotsCanonicalKey(entry.enemySlots)}`;
  };
  const eliteIdentitiesBySpecies = new Map<string, Set<string>>();
  for (const entry of eliteEntries) {
    const sp = entry.speciesId.trim();
    const idKey = eliteIdentityFor(entry);
    let ids = eliteIdentitiesBySpecies.get(sp);
    if (ids === undefined) {
      ids = new Set<string>();
      eliteIdentitiesBySpecies.set(sp, ids);
    }
    ids.add(idKey);
  }
  for (const entry of eliteEntries) {
    const speciesId = entry.speciesId.trim();
    const weight = Math.max(1, Math.min(MAX_ENCOUNTER_ENTRY_WEIGHT, Math.floor(entry.weight)));
    const firstSlot =
      entry.enemySlots !== undefined && entry.enemySlots.length > 0 ? entry.enemySlots[0] : undefined;
    const frontSpeciesId = firstSlot !== undefined && firstSlot.row === 'front' ? firstSlot.speciesId.trim() : '';
    const frontIds = frontSpeciesId.length > 0 ? eliteIdentitiesBySpecies.get(frontSpeciesId) : undefined;
    const poolSpeciesId =
      frontSpeciesId.length > 0 &&
      frontSpeciesId !== speciesId &&
      frontIds !== undefined &&
      frontIds.size === 1 &&
      frontIds.has(eliteIdentityFor(entry))
        ? frontSpeciesId
        : speciesId;
    for (let w = 0; w < weight; w += 1) {
      eliteSpeciesPool.push(poolSpeciesId);
    }
  }

  const speciesPool = commonSpeciesPool.length > 0 ? commonSpeciesPool : eliteSpeciesPool;

  let bossSpeciesId: string | undefined;
  if (isBossFloor) {
    const rarityById = new Map<string, Rarity>();
    const sortedSpecies = [...content.species]
      .map((sp) => ({ id: sp.id.trim(), rarity: sp.rarity }))
      .filter((sp) => sp.id.length > 0)
      .sort((a, b) => {
        const idCmp = compareCodeUnits(a.id, b.id);
        if (idCmp !== 0) {
          return idCmp;
        }
        return battleRewardRarityRank(b.rarity) - battleRewardRarityRank(a.rarity);
      });
    for (const sp of sortedSpecies) {
      if (!rarityById.has(sp.id)) {
        rarityById.set(sp.id, sp.rarity);
      }
    }
    let preferredTierEntries: readonly FloorEncounterEntry[] =
      bossEntries.length > 0
        ? bossEntries
        : eliteEntries.length > 0
          ? eliteEntries
          : [];
    if (preferredTierEntries.length === 0) {
      const clampedBossFloor = resolveEffectiveEncounterFloor(floorIndex, content, 'boss');
      const clampedBossEntries = sortedEncounters.filter(
        (entry) =>
          entry.tier === 'boss' &&
          clampedBossFloor >= entry.floorMin &&
          clampedBossFloor <= entry.floorMax &&
          entry.speciesId.trim().length > 0 &&
          Number.isFinite(entry.weight) &&
          entry.weight > 0,
      );
      if (clampedBossEntries.length > 0) {
        preferredTierEntries = clampedBossEntries;
      } else {
        const clampedEliteFloor = resolveEffectiveEncounterFloor(floorIndex, content, 'elite');
        const clampedEliteEntries = sortedEncounters.filter(
          (entry) =>
            entry.tier === 'elite' &&
            clampedEliteFloor >= entry.floorMin &&
            clampedEliteFloor <= entry.floorMax &&
            entry.speciesId.trim().length > 0 &&
            Number.isFinite(entry.weight) &&
            entry.weight > 0,
        );
        preferredTierEntries =
          clampedEliteEntries.length > 0 ? clampedEliteEntries : commonEntries;
      }
    }
    if (preferredTierEntries.length > 0) {
      bossSpeciesId = pickWeightedSpeciesId(
        selectPreferredBossEntries(preferredTierEntries, rarityById),
        cursor,
        (entry) => resolveRegisteredBossLeadSpeciesId(floorIndex, entry) ?? entry.speciesId.trim(),
      );
    }
  }

  return {
    floorIndex,
    isBossFloor,
    ...(visionRadius !== undefined ? { visionRadius } : {}),
    ...(includeSanctuary ? { includeSanctuary: true } : {}),
    ...(includeVault ? { includeVault: true } : {}),
    ...(includeAltar ? { includeAltar: true } : {}),
    ...(includeEliteTrial ? { includeEliteTrial: true } : {}),
    ...(includeTraps ? { includeTraps: true } : {}),
    ...(includeSecretRoom ? { includeSecretRoom: true } : {}),
    ...(useFloorProfile ? { useFloorProfile: true } : {}),
    ...(speciesPool.length > 0 ? { speciesPool } : {}),
    ...(eliteSpeciesPool.length > 0 ? { eliteSpeciesPool } : {}),
    ...(bossSpeciesId !== undefined ? { bossSpeciesId } : {}),
  };
}

function mapEncounterMoves(moves: readonly EncounterStepEvent[]): SimEvent[] {
  const events: SimEvent[] = [];
  for (const move of moves) {
    events.push({
      type: 'encounter_moved',
      encounterId: move.encounterId,
      from: move.from,
      to: move.to,
      aiState: move.aiState,
    });
  }
  return events;
}

interface ResolvedPartnerSelection {
  readonly partnerSpeciesId: string | undefined;
  readonly matchedEntry: FloorEncounterEntry | undefined;
}

function resolvePartnerSelection(
  encounter: EncounterNode,
  floor: number,
  seed: number,
  cursor: RngCursor,
  content?: ContentPack,
): ResolvedPartnerSelection {
  if (content === undefined || content.encounters.length === 0) {
    return { partnerSpeciesId: undefined, matchedEntry: undefined };
  }

  const leadSpeciesId = encounter.speciesId.trim();
  const activeEntries: FloorEncounterEntry[] = [];
  const distinctSpecies = new Set<string>();
  const exactPartnerEntries: FloorEncounterEntry[] = [];
  const fallbackPartnerEntries: FloorEncounterEntry[] = [];

  const effectiveFloor = resolveEffectiveEncounterFloor(floor, content);
  for (const entry of content.encounters) {
    if (effectiveFloor < entry.floorMin || effectiveFloor > entry.floorMax) {
      continue;
    }
    const speciesId = entry.speciesId.trim();
    if (speciesId.length === 0 || clampEncounterEntryWeight(entry.weight) <= 0) {
      continue;
    }
    activeEntries.push(entry);
    distinctSpecies.add(speciesId);

    const candidatePartner = entry.partnerSpeciesId?.trim();
    if (
      candidatePartner !== undefined &&
      candidatePartner.length > 0 &&
      speciesId === leadSpeciesId
    ) {
      if (entry.tier === encounter.tier) {
        exactPartnerEntries.push(entry);
      } else {
        fallbackPartnerEntries.push(entry);
      }
    }
  }

  if (exactPartnerEntries.length > 0) {
    const chosen = pickWeightedEncounterEntry(
      exactPartnerEntries,
      seed,
      floor,
      encounter.id,
      encounter.tier,
    );
    const chosenPartner = chosen?.partnerSpeciesId?.trim();
    if (chosenPartner !== undefined && chosenPartner.length > 0) {
      return { partnerSpeciesId: chosenPartner, matchedEntry: chosen };
    }
  }

  if (fallbackPartnerEntries.length > 0) {
    const chosen = pickWeightedEncounterEntry(
      fallbackPartnerEntries,
      seed,
      floor,
      encounter.id,
      encounter.tier,
    );
    const chosenPartner = chosen?.partnerSpeciesId?.trim();
    if (chosenPartner !== undefined && chosenPartner.length > 0) {
      return { partnerSpeciesId: chosenPartner, matchedEntry: chosen };
    }
  }

  if (distinctSpecies.size < 2) {
    return { partnerSpeciesId: undefined, matchedEntry: undefined };
  }

  const commonDifferent = activeEntries.filter(
    (entry) => entry.tier === 'common' && entry.speciesId.trim() !== leadSpeciesId,
  );
  if (commonDifferent.length > 0) {
    return {
      partnerSpeciesId: pickWeightedSpeciesId(commonDifferent, cursor),
      matchedEntry: undefined,
    };
  }

  const nonBossDifferent = activeEntries.filter(
    (entry) => entry.tier !== 'boss' && entry.speciesId.trim() !== leadSpeciesId,
  );
  if (nonBossDifferent.length > 0) {
    return {
      partnerSpeciesId: pickWeightedSpeciesId(nonBossDifferent, cursor),
      matchedEntry: undefined,
    };
  }

  const anyDifferent = activeEntries.filter((entry) => entry.speciesId.trim() !== leadSpeciesId);
  if (anyDifferent.length > 0) {
    return {
      partnerSpeciesId: pickWeightedSpeciesId(anyDifferent, cursor),
      matchedEntry: undefined,
    };
  }

  return { partnerSpeciesId: undefined, matchedEntry: undefined };
}

function createStartingRelicInstances(relicIds: readonly string[]): readonly RelicInstance[] {
  return relicIds.map((id) => ({
    id,
    active: true,
    charges: 0,
    maxCharges: null,
    triggeredCount: 0,
  }));
}

function sanitizeDifficultyDef(
  def: DifficultyDef,
  normalizedId: string,
): ResolvedDifficultyProfile {
  const enemyScaleBp =
    typeof def.enemyScaleBp === 'number' && Number.isFinite(def.enemyScaleBp)
      ? Math.max(
          MIN_DIFFICULTY_SCALE_BP,
          Math.min(MAX_DIFFICULTY_SCALE_BP, Math.floor(def.enemyScaleBp)),
        )
      : 10000;
  const enemyExtraShield =
    typeof def.enemyExtraShield === 'number' && Number.isFinite(def.enemyExtraShield)
      ? Math.max(0, Math.min(MAX_DIFFICULTY_EXTRA_SHIELD, Math.floor(def.enemyExtraShield)))
      : 0;
  const floorHostilityStart =
    typeof def.floorHostilityStart === 'number' && Number.isFinite(def.floorHostilityStart)
      ? Math.max(
          0,
          Math.min(MAX_DIFFICULTY_HOSTILITY_START, Math.floor(def.floorHostilityStart)),
        )
      : 0;
  const maxFloors =
    typeof def.maxFloors === 'number' && Number.isFinite(def.maxFloors)
      ? Math.max(
          MIN_DIFFICULTY_MAX_FLOORS,
          Math.min(MAX_DIFFICULTY_MAX_FLOORS, Math.floor(def.maxFloors)),
        )
      : undefined;
  return {
    id: normalizedId,
    enemyScaleBp,
    enemyExtraShield,
    floorHostilityStart,
    ...(maxFloors !== undefined ? { maxFloors } : {}),
  };
}

function resolveDifficultyProfile(
  rawDifficultyId: string | undefined,
  content?: ContentPack,
): ResolvedDifficultyProfile {
  const fallbackStandard = BUILTIN_DIFFICULTY_PROFILES[DEFAULT_DIFFICULTY_ID]!;
  const normalizedId =
    typeof rawDifficultyId === 'string' && rawDifficultyId.trim().length > 0
      ? rawDifficultyId.trim()
      : DEFAULT_DIFFICULTY_ID;
  if (normalizedId === DEFAULT_DIFFICULTY_ID || isUnsafeCodexKey(normalizedId)) {
    return fallbackStandard;
  }
  const contentDiffs = content?.difficulties;
  if (Array.isArray(contentDiffs) && contentDiffs.length > 0) {
    const matched = contentDiffs.find(
      (diff) => typeof diff.id === 'string' && diff.id.trim() === normalizedId,
    );
    if (matched !== undefined) {
      return sanitizeDifficultyDef(matched, normalizedId);
    }
  }
  if (Object.prototype.hasOwnProperty.call(BUILTIN_DIFFICULTY_PROFILES, normalizedId)) {
    return BUILTIN_DIFFICULTY_PROFILES[normalizedId]!;
  }
  return fallbackStandard;
}

function applyDifficultyToEncounterSlot(
  slot: FloorEncounterEnemySlot,
  difficulty: ResolvedDifficultyProfile,
): FloorEncounterEnemySlot {
  if (difficulty.enemyScaleBp === 10000 && difficulty.enemyExtraShield === 0) {
    return slot;
  }
  const baseScaleBp =
    typeof slot.levelScaleBp === 'number' && Number.isFinite(slot.levelScaleBp)
      ? Math.max(1, Math.min(MAX_ENCOUNTER_SLOT_SCALE_BP, Math.floor(slot.levelScaleBp)))
      : 10000;
  const scaledLevelScaleBp = Math.max(
    1,
    Math.min(
      MAX_ENCOUNTER_SLOT_SCALE_BP,
      Math.floor((baseScaleBp * difficulty.enemyScaleBp + 5000) / 10000),
    ),
  );
  const baseExtraShield =
    slot.extraShield !== undefined && Number.isFinite(slot.extraShield)
      ? Math.max(0, Math.min(MAX_ENCOUNTER_SLOT_EXTRA_SHIELD, Math.floor(slot.extraShield)))
      : 0;
  const totalExtraShield = Math.min(
    MAX_ENCOUNTER_SLOT_EXTRA_SHIELD,
    baseExtraShield + difficulty.enemyExtraShield,
  );
  return {
    speciesId: slot.speciesId,
    row: slot.row,
    levelScaleBp: scaledLevelScaleBp,
    ...(totalExtraShield > 0 ? { extraShield: totalExtraShield } : {}),
  };
}

function applyDifficultyToFallbackEnemy(
  enemy: CreatureInstance,
  difficulty: ResolvedDifficultyProfile,
): CreatureInstance {
  if (difficulty.enemyScaleBp === 10000 && difficulty.enemyExtraShield === 0) {
    return enemy;
  }
  const scaleBp = difficulty.enemyScaleBp;
  const safeMaxHp = safeFiniteInt(enemy.maxHp, 1, MAX_SAFE_STAT);
  const safeAtk = safeFiniteInt(enemy.atk, 1, MAX_SAFE_STAT);
  const safeDef = safeFiniteInt(enemy.def, 0, MAX_SAFE_STAT);
  const safeShield = safeFiniteInt(enemy.shield, 0, MAX_SAFE_STAT);
  const scaledMaxHp =
    scaleBp === 10000
      ? safeMaxHp
      : Math.max(1, Math.min(MAX_SAFE_STAT, Math.floor((safeMaxHp * scaleBp + 5000) / 10000)));
  const scaledAtk =
    scaleBp === 10000
      ? safeAtk
      : Math.max(1, Math.min(MAX_SAFE_STAT, Math.floor((safeAtk * scaleBp + 5000) / 10000)));
  const scaledDef =
    scaleBp === 10000
      ? safeDef
      : Math.max(0, Math.min(MAX_SAFE_STAT, Math.floor((safeDef * scaleBp + 5000) / 10000)));
  const baseScaledShield =
    scaleBp === 10000
      ? safeShield
      : Math.min(MAX_SAFE_STAT, Math.floor((safeShield * scaleBp + 5000) / 10000));
  const scaledShield = Math.max(
    0,
    Math.min(MAX_SAFE_STAT, baseScaledShield + difficulty.enemyExtraShield),
  );
  const basePowerScaleBp =
    enemy.powerScaleBp !== undefined &&
    Number.isFinite(enemy.powerScaleBp) &&
    enemy.powerScaleBp > 0
      ? Math.max(1, Math.min(MAX_ENCOUNTER_SLOT_SCALE_BP, Math.floor(enemy.powerScaleBp)))
      : 10000;
  const scaledPowerScaleBp = Math.max(
    1,
    Math.min(
      MAX_ENCOUNTER_SLOT_SCALE_BP,
      Math.floor((basePowerScaleBp * scaleBp + 5000) / 10000),
    ),
  );
  const { powerScaleBp: _prevPowerScaleBp, ...enemyBase } = enemy;
  void _prevPowerScaleBp;
  return {
    ...enemyBase,
    hp: scaledMaxHp,
    maxHp: scaledMaxHp,
    atk: scaledAtk,
    def: scaledDef,
    shield: scaledShield,
    ...(scaledPowerScaleBp !== 10000 ? { powerScaleBp: scaledPowerScaleBp } : {}),
  };
}

function alignEncounterSlotsToLead(
  slots: readonly FloorEncounterEnemySlot[],
  leadSpeciesId: string,
): readonly FloorEncounterEnemySlot[] {
  const leadIdx = slots.findIndex((s) => s.speciesId.trim() === leadSpeciesId);
  if (leadIdx <= 0) {
    return slots;
  }
  const origFrontSlot = slots[0]!;
  const leadSlot = slots[leadIdx]!;
  const promotedLead: FloorEncounterEnemySlot = {
    speciesId: leadSlot.speciesId,
    row: 'front',
    levelScaleBp: origFrontSlot.levelScaleBp,
    ...(origFrontSlot.extraShield !== undefined
      ? { extraShield: origFrontSlot.extraShield }
      : {}),
  };
  const demotedFront: FloorEncounterEnemySlot = {
    speciesId: origFrontSlot.speciesId,
    row: 'back',
    levelScaleBp: leadSlot.levelScaleBp,
    ...(leadSlot.extraShield !== undefined ? { extraShield: leadSlot.extraShield } : {}),
  };
  const aligned: FloorEncounterEnemySlot[] = [promotedLead];
  for (let idx = 0; idx < slots.length; idx += 1) {
    if (idx === leadIdx) {
      continue;
    }
    const other = slots[idx];
    if (other !== undefined) {
      if (idx === 0) {
        aligned.push(demotedFront);
      } else {
        aligned.push({ ...other, row: 'back' });
      }
    }
  }
  return aligned;
}

function resolveRegisteredBossLeadSpeciesId(
  floor: number,
  entry: FloorEncounterEntry,
): string | undefined {
  const slots = entry.enemySlots;
  if (slots === undefined || slots.length === 0) {
    return undefined;
  }
  const encounterId = entry.encounterId?.trim() ?? '';
  const firstSlot = slots[0];
  if (firstSlot !== undefined && firstSlot.row === 'front') {
    const frontSpeciesId = firstSlot.speciesId.trim();
    if (frontSpeciesId.length > 0) {
      const spec = resolveBossArchetype(floor, encounterId, frontSpeciesId);
      if (
        spec !== undefined &&
        (spec.leadSpeciesIds.length === 0 || spec.leadSpeciesIds.includes(frontSpeciesId))
      ) {
        return frontSpeciesId;
      }
    }
  }
  if (encounterId.length > 0) {
    const spec = resolveBossArchetype(floor, encounterId, '');
    if (spec !== undefined) {
      const bossLeadSlot = slots.find((slot) => spec.leadSpeciesIds.includes(slot.speciesId.trim()));
      if (bossLeadSlot !== undefined) {
        return bossLeadSlot.speciesId.trim();
      }
    }
  }
  return undefined;
}

function resolveBossEncounterSlots(
  floor: number,
  entry: FloorEncounterEntry,
  leadSpeciesId: string,
): readonly FloorEncounterEnemySlot[] {
  const slots = entry.enemySlots!;
  const bossLeadSpeciesId = resolveRegisteredBossLeadSpeciesId(floor, entry);
  if (bossLeadSpeciesId !== undefined) {
    if (slots[0]?.row === 'front' && slots[0].speciesId.trim() === bossLeadSpeciesId) {
      return slots;
    }
    return alignEncounterSlotsToLead(slots, bossLeadSpeciesId);
  }
  return alignEncounterSlotsToLead(slots, leadSpeciesId);
}

function clampEncounterEntryWeight(weight: number): number {
  if (!Number.isFinite(weight) || weight <= 0) {
    return 0;
  }
  return Math.max(1, Math.min(MAX_ENCOUNTER_ENTRY_WEIGHT, Math.floor(weight)));
}

function hashEncounterSelectionUint32(
  seed: number,
  floor: number,
  encounterId: string,
  tier: string,
): number {
  let h = 0x811c9dc5;
  const mixUint32 = (value: number): void => {
    const u = value >>> 0;
    h = Math.imul(h ^ (u & 0xff), 0x01000193) >>> 0;
    h = Math.imul(h ^ ((u >>> 8) & 0xff), 0x01000193) >>> 0;
    h = Math.imul(h ^ ((u >>> 16) & 0xff), 0x01000193) >>> 0;
    h = Math.imul(h ^ ((u >>> 24) & 0xff), 0x01000193) >>> 0;
  };
  const mixString = (text: string): void => {
    mixUint32(text.length);
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      h = Math.imul(h ^ (code & 0xff), 0x01000193) >>> 0;
      h = Math.imul(h ^ ((code >>> 8) & 0xff), 0x01000193) >>> 0;
    }
  };
  mixUint32(Number.isFinite(seed) ? (seed | 0) >>> 0 : 0);
  mixUint32(Number.isFinite(floor) ? (floor | 0) >>> 0 : 0);
  mixString(encounterId);
  mixString(tier);
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

function encounterSlotsCanonicalKey(
  slots: readonly FloorEncounterEnemySlot[] | undefined,
): string {
  return slots !== undefined && slots.length > 0
    ? slots
        .map(
          (slot) =>
            `${slot.speciesId.trim()}:${slot.row}:${String(Math.floor(slot.levelScaleBp ?? 0))}:${String(Math.floor(slot.extraShield ?? 0))}`,
        )
        .join(',')
    : '';
}

function encounterEntryCanonicalKey(entry: FloorEncounterEntry): string {
  const slotsKey = encounterSlotsCanonicalKey(entry.enemySlots);
  const floorMinKey = String(Math.max(0, Math.floor(entry.floorMin))).padStart(6, '0');
  const floorMaxKey = String(Math.max(0, Math.floor(entry.floorMax))).padStart(6, '0');
  const weightKey = String(clampEncounterEntryWeight(entry.weight)).padStart(6, '0');
  const allowEvadeKey = entry.allowEvade === false ? '0' : '1';
  return [
    floorMinKey,
    floorMaxKey,
    entry.speciesId.trim(),
    entry.tier,
    entry.encounterId?.trim() ?? '',
    slotsKey,
    entry.partnerSpeciesId?.trim() ?? '',
    weightKey,
    allowEvadeKey,
  ].join('\u0000');
}

function pickWeightedEncounterEntry<T extends FloorEncounterEntry>(
  entries: readonly T[],
  seed: number,
  floor: number,
  encounterId: string,
  tier: string,
): T | undefined {
  if (entries.length === 0) {
    return undefined;
  }
  const weighted: Array<{ readonly entry: T; readonly weight: number; readonly key: string }> = [];
  let totalWeight = 0;
  for (const entry of entries) {
    const weight = clampEncounterEntryWeight(entry.weight);
    if (weight <= 0) {
      continue;
    }
    weighted.push({ entry, weight, key: encounterEntryCanonicalKey(entry) });
    totalWeight += weight;
  }
  if (weighted.length === 0 || totalWeight <= 0) {
    return undefined;
  }
  if (weighted.length === 1) {
    return weighted[0]!.entry;
  }
  weighted.sort((a, b) => compareCodeUnits(a.key, b.key));
  const roll = hashEncounterSelectionUint32(seed, floor, encounterId, tier) % totalWeight;
  let cumulative = 0;
  for (const item of weighted) {
    cumulative += item.weight;
    if (roll < cumulative) {
      return item.entry;
    }
  }
  return weighted[weighted.length - 1]!.entry;
}

interface ResolvedExplicitEncounter {
  readonly entry: FloorEncounterEntry;
  readonly slots: readonly FloorEncounterEnemySlot[];
}

function resolveEncounterWithSlots(
  encounter: EncounterNode,
  floor: number,
  seed: number,
  content?: ContentPack,
): ResolvedExplicitEncounter | undefined {
  if (
    encounter == null ||
    typeof encounter.speciesId !== 'string' ||
    content === undefined ||
    content.encounters.length === 0
  ) {
    return undefined;
  }
  const effectiveFloor = resolveEffectiveEncounterFloor(floor, content);
  const leadSpeciesId = encounter.speciesId.trim();
  const activeWithSlots = content.encounters.filter(
    (entry) =>
      entry.floorMin <= effectiveFloor &&
      effectiveFloor <= entry.floorMax &&
      entry.speciesId.trim() === leadSpeciesId &&
      clampEncounterEntryWeight(entry.weight) > 0 &&
      entry.enemySlots !== undefined &&
      entry.enemySlots.length > 0,
  );
  const pickAlignedForTier = (
    tier: EncounterNode['tier'],
  ): ResolvedExplicitEncounter | undefined => {
    const tierEntries = activeWithSlots.filter((entry) => entry.tier === tier);
    const chosen = pickWeightedEncounterEntry(tierEntries, seed, floor, encounter.id, tier);
    if (chosen?.enemySlots === undefined) {
      return undefined;
    }
    // Preserve authored [front, back] slots on non-boss elite encounters (e.g. double-rare elites)
    // so secondary co-guardian entries never demote the primary frontline attacker into the back row.
    // Registered boss encounters keep their registered boss lead in enemies[0] (front) so an escort
    // species roll never demotes the boss behind its escort and drops bossState. Other boss
    // encounters and malformed non-front slot[0] entries still align the announced lead to front.
    if (encounter.tier === 'elite' && chosen.enemySlots[0]?.row === 'front') {
      return { entry: chosen, slots: chosen.enemySlots };
    }
    if (encounter.tier === 'boss') {
      return { entry: chosen, slots: resolveBossEncounterSlots(floor, chosen, leadSpeciesId) };
    }
    return { entry: chosen, slots: alignEncounterSlotsToLead(chosen.enemySlots, leadSpeciesId) };
  };
  const exact = pickAlignedForTier(encounter.tier);
  if (exact !== undefined) {
    return exact;
  }
  // Promoted Guardian/Boss encounters check registered boss entries containing a rolled escort
  // before falling back to elite, tier-clamped boss, then common entries.
  if (encounter.tier === 'boss') {
    const escortBossEntries = content.encounters.filter(
      (entry) =>
        entry.tier === 'boss' &&
        entry.floorMin <= effectiveFloor &&
        effectiveFloor <= entry.floorMax &&
        clampEncounterEntryWeight(entry.weight) > 0 &&
        entry.enemySlots !== undefined &&
        entry.enemySlots.length > 0 &&
        entry.enemySlots.some((slot) => slot.speciesId.trim() === leadSpeciesId) &&
        resolveRegisteredBossLeadSpeciesId(floor, entry) !== undefined,
    );
    const chosenEscortBoss = pickWeightedEncounterEntry(
      escortBossEntries,
      seed,
      floor,
      encounter.id,
      'boss',
    );
    if (chosenEscortBoss?.enemySlots !== undefined) {
      return {
        entry: chosenEscortBoss,
        slots: resolveBossEncounterSlots(floor, chosenEscortBoss, leadSpeciesId),
      };
    }
    const eliteFallback = pickAlignedForTier('elite');
    if (eliteFallback !== undefined) {
      return eliteFallback;
    }
    const escortEliteBossEntries = content.encounters.filter(
      (entry) =>
        entry.tier === 'elite' &&
        entry.floorMin <= effectiveFloor &&
        effectiveFloor <= entry.floorMax &&
        clampEncounterEntryWeight(entry.weight) > 0 &&
        entry.enemySlots !== undefined &&
        entry.enemySlots.length > 0 &&
        entry.enemySlots.some((slot) => slot.speciesId.trim() === leadSpeciesId) &&
        resolveRegisteredBossLeadSpeciesId(floor, entry) !== undefined,
    );
    const chosenEscortEliteBoss = pickWeightedEncounterEntry(
      escortEliteBossEntries,
      seed,
      floor,
      encounter.id,
      'elite',
    );
    if (chosenEscortEliteBoss?.enemySlots !== undefined) {
      return {
        entry: chosenEscortEliteBoss,
        slots: resolveBossEncounterSlots(floor, chosenEscortEliteBoss, leadSpeciesId),
      };
    }
    const clampedBossFloor = resolveEffectiveEncounterFloor(floor, content, 'boss');
    if (clampedBossFloor !== effectiveFloor) {
      const clampedBossEntries = content.encounters.filter(
        (entry) =>
          entry.tier === 'boss' &&
          entry.floorMin <= clampedBossFloor &&
          clampedBossFloor <= entry.floorMax &&
          entry.speciesId.trim() === leadSpeciesId &&
          clampEncounterEntryWeight(entry.weight) > 0 &&
          entry.enemySlots !== undefined &&
          entry.enemySlots.length > 0,
      );
      const chosenClamped = pickWeightedEncounterEntry(
        clampedBossEntries,
        seed,
        floor,
        encounter.id,
        'boss',
      );
      if (chosenClamped?.enemySlots !== undefined) {
        return {
          entry: chosenClamped,
          slots: resolveBossEncounterSlots(floor, chosenClamped, leadSpeciesId),
        };
      }
    }
    const commonFallback = pickAlignedForTier('common');
    if (commonFallback !== undefined) {
      return commonFallback;
    }
  }
  return undefined;
}

function resolveEncounterEnemySlots(
  encounter: EncounterNode,
  floor: number,
  seed: number,
  content?: ContentPack,
): readonly FloorEncounterEnemySlot[] | undefined {
  return resolveEncounterWithSlots(encounter, floor, seed, content)?.slots;
}

function resolveMatchedEncounterEntryWithoutSlots(
  encounter: EncounterNode,
  floor: number,
  seed: number,
  content?: ContentPack,
): FloorEncounterEntry | undefined {
  if (content === undefined || content.encounters.length === 0) {
    return undefined;
  }
  const effectiveFloor = resolveEffectiveEncounterFloor(floor, content);
  const leadSpeciesId = encounter.speciesId.trim();
  const activeEntries = content.encounters.filter(
    (entry) =>
      entry.floorMin <= effectiveFloor &&
      effectiveFloor <= entry.floorMax &&
      entry.speciesId.trim() === leadSpeciesId &&
      clampEncounterEntryWeight(entry.weight) > 0,
  );
  const pickForTier = (tier: EncounterNode['tier']): FloorEncounterEntry | undefined => {
    const tierEntries = activeEntries.filter((entry) => entry.tier === tier);
    return pickWeightedEncounterEntry(tierEntries, seed, floor, encounter.id, tier);
  };
  const exact = pickForTier(encounter.tier);
  if (exact !== undefined) {
    return exact;
  }
  if (encounter.tier === 'boss') {
    const eliteFallback = pickForTier('elite');
    if (eliteFallback !== undefined) {
      return eliteFallback;
    }
    const clampedBossFloor = resolveEffectiveEncounterFloor(floor, content, 'boss');
    if (clampedBossFloor !== effectiveFloor) {
      const clampedBossEntries = content.encounters.filter(
        (entry) =>
          entry.tier === 'boss' &&
          entry.floorMin <= clampedBossFloor &&
          clampedBossFloor <= entry.floorMax &&
          entry.speciesId.trim() === leadSpeciesId &&
          clampEncounterEntryWeight(entry.weight) > 0,
      );
      const chosenClamped = pickWeightedEncounterEntry(
        clampedBossEntries,
        seed,
        floor,
        encounter.id,
        'boss',
      );
      if (chosenClamped !== undefined) {
        return chosenClamped;
      }
    }
    const commonFallback = pickForTier('common');
    if (commonFallback !== undefined) {
      return commonFallback;
    }
  }
  return undefined;
}

function resolveEncounterPairKey(
  encounter: EncounterNode,
  floor: number,
  seed: number,
  content: ContentPack,
): string {
  if (encounter == null || typeof encounter.speciesId !== 'string') {
    return '';
  }
  const explicitSlots = resolveEncounterEnemySlots(encounter, floor, seed, content);
  if (explicitSlots !== undefined && explicitSlots.length > 0) {
    const ids: string[] = [];
    for (const slot of explicitSlots) {
      const trimmed = slot.speciesId.trim();
      if (trimmed.length > 0) {
        ids.push(trimmed);
      }
    }
    if (ids.length > 0) {
      ids.sort(compareCodeUnits);
      return ids.join('|');
    }
  }

  const effectiveFloor = resolveEffectiveEncounterFloor(floor, content);
  const leadSpeciesId = encounter.speciesId.trim();
  const exactPartnerEntries: FloorEncounterEntry[] = [];
  const fallbackPartnerEntries: FloorEncounterEntry[] = [];
  for (const entry of content.encounters) {
    if (effectiveFloor < entry.floorMin || effectiveFloor > entry.floorMax) {
      continue;
    }
    const entrySpeciesId = entry.speciesId.trim();
    if (entrySpeciesId !== leadSpeciesId || clampEncounterEntryWeight(entry.weight) <= 0) {
      continue;
    }
    const partner = entry.partnerSpeciesId?.trim();
    if (partner !== undefined && partner.length > 0) {
      if (entry.tier === encounter.tier) {
        exactPartnerEntries.push(entry);
      } else {
        fallbackPartnerEntries.push(entry);
      }
    }
  }

  const chosenPartnerEntry =
    exactPartnerEntries.length > 0
      ? pickWeightedEncounterEntry(exactPartnerEntries, seed, floor, encounter.id, encounter.tier)
      : fallbackPartnerEntries.length > 0
        ? pickWeightedEncounterEntry(
            fallbackPartnerEntries,
            seed,
            floor,
            encounter.id,
            encounter.tier,
          )
        : undefined;
  const partnerSpeciesId = chosenPartnerEntry?.partnerSpeciesId?.trim();
  if (partnerSpeciesId !== undefined && partnerSpeciesId.length > 0) {
    const pair = [leadSpeciesId, partnerSpeciesId];
    pair.sort(compareCodeUnits);
    return pair.join('|');
  }
  return leadSpeciesId;
}

function collectFloorEncounterPairKeys(
  dungeon: DungeonFloor,
  floor: number,
  seed: number,
  content: ContentPack,
): ReadonlySet<string> {
  const keys = new Set<string>();
  if (!Array.isArray(dungeon.encounters)) {
    return keys;
  }
  for (const enc of dungeon.encounters) {
    if (enc == null || typeof enc.speciesId !== 'string') {
      continue;
    }
    const key = resolveEncounterPairKey(enc, floor, seed, content);
    if (key.length > 0) {
      keys.add(key);
    }
  }
  return keys;
}

interface DedupEncounterCandidate {
  readonly speciesId: string;
  readonly pairKey: string;
  readonly weight: number;
}

function pairKeyContainsSpecies(pairKey: string, speciesIds: ReadonlySet<string>): boolean {
  if (pairKey.length === 0 || speciesIds.size === 0) {
    return false;
  }
  const parts = pairKey.split('|');
  for (const part of parts) {
    if (speciesIds.has(part)) {
      return true;
    }
  }
  return false;
}

function pickWeightedDedupCandidate(
  candidates: readonly DedupEncounterCandidate[],
  seed: number,
  floor: number,
  encounterId: string,
  tier: EncounterNode['tier'] = 'common',
): DedupEncounterCandidate | undefined {
  if (candidates.length === 0) {
    return undefined;
  }
  if (candidates.length === 1) {
    return candidates[0];
  }
  let totalWeight = 0;
  for (const candidate of candidates) {
    totalWeight += candidate.weight;
  }
  if (totalWeight <= 0) {
    return candidates[0];
  }
  const roll =
    hashEncounterSelectionUint32(seed, floor, `${encounterId}:dedup`, tier) % totalWeight;
  let cumulative = 0;
  for (const candidate of candidates) {
    cumulative += candidate.weight;
    if (roll < cumulative) {
      return candidate;
    }
  }
  return candidates[candidates.length - 1];
}

function dedupeFloorEncountersOnFloor(
  dungeon: DungeonFloor,
  seed: number,
  content?: ContentPack,
  prevFloorPairKeys?: ReadonlySet<string>,
): DungeonFloor {
  if (content === undefined || content.encounters.length === 0 || dungeon.encounters.length === 0) {
    return dungeon;
  }

  const floor = dungeon.floorIndex;
  const effectiveFloor = resolveEffectiveEncounterFloor(floor, content);
  const commonWeightBySpecies = new Map<string, number>();
  for (const entry of content.encounters) {
    if (effectiveFloor < entry.floorMin || effectiveFloor > entry.floorMax || entry.tier !== 'common') {
      continue;
    }
    const speciesId = entry.speciesId.trim();
    const weight = clampEncounterEntryWeight(entry.weight);
    if (speciesId.length === 0 || weight <= 0) {
      continue;
    }
    commonWeightBySpecies.set(speciesId, (commonWeightBySpecies.get(speciesId) ?? 0) + weight);
  }

  // Collect all boss lead species and seed usedPairKeys with boss encounters first (never altered).
  const bossLeadSpeciesIds = new Set<string>();
  const usedPairKeys = new Set<string>();
  for (const enc of dungeon.encounters) {
    if (enc == null || enc.tier !== 'boss') {
      continue;
    }
    const trimmedSpeciesId = typeof enc.speciesId === 'string' ? enc.speciesId.trim() : '';
    if (trimmedSpeciesId.length > 0) {
      bossLeadSpeciesIds.add(trimmedSpeciesId);
    }
    const resolvedBoss = resolveEncounterWithSlots(enc, floor, seed, content);
    if (resolvedBoss !== undefined) {
      const registeredLead = resolveRegisteredBossLeadSpeciesId(floor, resolvedBoss.entry);
      if (registeredLead !== undefined && registeredLead.length > 0) {
        bossLeadSpeciesIds.add(registeredLead);
      }
      const frontLead = resolvedBoss.slots[0]?.speciesId.trim();
      if (frontLead !== undefined && frontLead.length > 0) {
        bossLeadSpeciesIds.add(frontLead);
      }
    }
    const key = resolveEncounterPairKey(enc, floor, seed, content);
    if (key.length > 0) {
      usedPairKeys.add(key);
    }
  }

  if (commonWeightBySpecies.size === 0 && bossLeadSpeciesIds.size === 0) {
    return dungeon;
  }

  // Canonical UTF-16 code-unit sort ensures 100% entry-order invariance across candidate selection.
  const sortedCommonSpeciesIds = [...commonWeightBySpecies.keys()].sort(compareCodeUnits);

  // On boss floors, collect canonicalized elite candidates so colliding elites can re-pick
  // deterministically without breaking frontline lead alignment or 100% encounter reachability.
  const eliteWeightBySpecies = new Map<string, number>();
  if (bossLeadSpeciesIds.size > 0) {
    let eliteEntries = content.encounters.filter(
      (entry) =>
        entry.tier === 'elite' &&
        effectiveFloor >= entry.floorMin &&
        effectiveFloor <= entry.floorMax &&
        entry.speciesId.trim().length > 0 &&
        clampEncounterEntryWeight(entry.weight) > 0,
    );
    if (eliteEntries.length === 0) {
      const clampedEliteFloor = resolveEffectiveEncounterFloor(floor, content, 'elite');
      if (clampedEliteFloor !== effectiveFloor) {
        eliteEntries = content.encounters.filter(
          (entry) =>
            entry.tier === 'elite' &&
            clampedEliteFloor >= entry.floorMin &&
            clampedEliteFloor <= entry.floorMax &&
            entry.speciesId.trim().length > 0 &&
            clampEncounterEntryWeight(entry.weight) > 0,
        );
      }
    }
    if (eliteEntries.length > 0) {
      const eliteIdentityFor = (entry: FloorEncounterEntry): string => {
        const encId = entry.encounterId?.trim() ?? '';
        return encId.length > 0
          ? `id:${encId}`
          : `slots:${encounterSlotsCanonicalKey(entry.enemySlots)}`;
      };
      const eliteIdentitiesBySpecies = new Map<string, Set<string>>();
      for (const entry of eliteEntries) {
        const sp = entry.speciesId.trim();
        const idKey = eliteIdentityFor(entry);
        let ids = eliteIdentitiesBySpecies.get(sp);
        if (ids === undefined) {
          ids = new Set<string>();
          eliteIdentitiesBySpecies.set(sp, ids);
        }
        ids.add(idKey);
      }
      for (const entry of eliteEntries) {
        const speciesId = entry.speciesId.trim();
        const weight = clampEncounterEntryWeight(entry.weight);
        const firstSlot =
          entry.enemySlots !== undefined && entry.enemySlots.length > 0
            ? entry.enemySlots[0]
            : undefined;
        const frontSpeciesId =
          firstSlot !== undefined && firstSlot.row === 'front' ? firstSlot.speciesId.trim() : '';
        const frontIds =
          frontSpeciesId.length > 0 ? eliteIdentitiesBySpecies.get(frontSpeciesId) : undefined;
        const poolSpeciesId =
          frontSpeciesId.length > 0 &&
          frontSpeciesId !== speciesId &&
          frontIds !== undefined &&
          frontIds.size === 1 &&
          frontIds.has(eliteIdentityFor(entry))
            ? frontSpeciesId
            : speciesId;
        eliteWeightBySpecies.set(
          poolSpeciesId,
          (eliteWeightBySpecies.get(poolSpeciesId) ?? 0) + weight,
        );
      }
    }
  }
  const sortedEliteSpeciesIds = [...eliteWeightBySpecies.keys()].sort(compareCodeUnits);

  // Resolve elites before commons so all final elite pairKeys are registered in usedPairKeys
  // prior to common deduplication. Non-boss floors keep elites 100% untouched.
  let changed = false;
  const resolvedElitesByIndex = new Map<number, EncounterNode>();
  const collidingEliteIndices: number[] = [];
  for (let i = 0; i < dungeon.encounters.length; i += 1) {
    const enc = dungeon.encounters[i];
    if (enc == null || enc.tier !== 'elite') {
      continue;
    }
    const trimmedSpeciesId = typeof enc.speciesId === 'string' ? enc.speciesId.trim() : '';
    const currentPairKey = resolveEncounterPairKey(enc, floor, seed, content);
    const collidesWithBoss =
      bossLeadSpeciesIds.size > 0 &&
      (bossLeadSpeciesIds.has(trimmedSpeciesId) ||
        pairKeyContainsSpecies(currentPairKey, bossLeadSpeciesIds));
    if (collidesWithBoss && sortedEliteSpeciesIds.length > 0) {
      collidingEliteIndices.push(i);
    } else {
      if (currentPairKey.length > 0) {
        usedPairKeys.add(currentPairKey);
      }
      resolvedElitesByIndex.set(i, enc);
    }
  }

  for (const idx of collidingEliteIndices) {
    const enc = dungeon.encounters[idx]!;
    const currentPairKey = resolveEncounterPairKey(enc, floor, seed, content);
    const freshBossFree: DedupEncounterCandidate[] = [];
    const floorOnlyBossFree: DedupEncounterCandidate[] = [];
    const anyBossFree: DedupEncounterCandidate[] = [];
    const leadOnlyNonBoss: DedupEncounterCandidate[] = [];
    for (const candidateSpeciesId of sortedEliteSpeciesIds) {
      const candidateWeight = eliteWeightBySpecies.get(candidateSpeciesId) ?? 0;
      if (candidateWeight <= 0 || bossLeadSpeciesIds.has(candidateSpeciesId)) {
        continue;
      }
      const candidateNode: EncounterNode = { ...enc, speciesId: candidateSpeciesId };
      const candidatePairKey = resolveEncounterPairKey(candidateNode, floor, seed, content);
      if (candidatePairKey.length === 0) {
        continue;
      }
      const candidate: DedupEncounterCandidate = {
        speciesId: candidateSpeciesId,
        pairKey: candidatePairKey,
        weight: candidateWeight,
      };
      const containsBoss = pairKeyContainsSpecies(candidatePairKey, bossLeadSpeciesIds);
      if (!containsBoss) {
        if (!usedPairKeys.has(candidatePairKey)) {
          if (prevFloorPairKeys === undefined || !prevFloorPairKeys.has(candidatePairKey)) {
            freshBossFree.push(candidate);
          } else {
            floorOnlyBossFree.push(candidate);
          }
        } else {
          anyBossFree.push(candidate);
        }
      } else {
        leadOnlyNonBoss.push(candidate);
      }
    }

    const chosenElite =
      freshBossFree.length > 0
        ? pickWeightedDedupCandidate(freshBossFree, seed, floor, enc.id, 'elite')
        : floorOnlyBossFree.length > 0
          ? pickWeightedDedupCandidate(floorOnlyBossFree, seed, floor, enc.id, 'elite')
          : anyBossFree.length > 0
            ? pickWeightedDedupCandidate(anyBossFree, seed, floor, enc.id, 'elite')
            : leadOnlyNonBoss.length > 0
              ? pickWeightedDedupCandidate(leadOnlyNonBoss, seed, floor, enc.id, 'elite')
              : undefined;

    if (chosenElite !== undefined) {
      if (chosenElite.speciesId !== enc.speciesId) {
        changed = true;
        resolvedElitesByIndex.set(idx, { ...enc, speciesId: chosenElite.speciesId });
      } else {
        resolvedElitesByIndex.set(idx, enc);
      }
      usedPairKeys.add(chosenElite.pairKey);
    } else {
      if (currentPairKey.length > 0) {
        usedPairKeys.add(currentPairKey);
      }
      resolvedElitesByIndex.set(idx, enc);
    }
  }

  const nextEncounters: EncounterNode[] = [];
  for (let i = 0; i < dungeon.encounters.length; i += 1) {
    const enc = dungeon.encounters[i];
    if (enc == null) {
      changed = true;
      continue;
    }
    if (enc.tier === 'elite') {
      nextEncounters.push(resolvedElitesByIndex.get(i) ?? enc);
      continue;
    }
    if (enc.tier !== 'common' || commonWeightBySpecies.size === 0) {
      nextEncounters.push(enc);
      continue;
    }

    const trimmedSpeciesId = typeof enc.speciesId === 'string' ? enc.speciesId.trim() : '';
    const currentPairKey = resolveEncounterPairKey(enc, floor, seed, content);
    const collidesOnFloor = currentPairKey.length > 0 && usedPairKeys.has(currentPairKey);
    const repeatsPrevFloor =
      prevFloorPairKeys !== undefined &&
      currentPairKey.length > 0 &&
      prevFloorPairKeys.has(currentPairKey);
    const collidesWithBoss =
      bossLeadSpeciesIds.size > 0 &&
      (bossLeadSpeciesIds.has(trimmedSpeciesId) ||
        pairKeyContainsSpecies(currentPairKey, bossLeadSpeciesIds));

    if (!collidesOnFloor && !repeatsPrevFloor && !collidesWithBoss) {
      if (currentPairKey.length > 0) {
        usedPairKeys.add(currentPairKey);
      }
      nextEncounters.push(enc);
      continue;
    }

    const freshBossFreeCandidates: DedupEncounterCandidate[] = [];
    const floorOnlyBossFreeCandidates: DedupEncounterCandidate[] = [];
    const anyBossFreeCandidates: DedupEncounterCandidate[] = [];
    const freshAnyCandidates: DedupEncounterCandidate[] = [];
    const floorOnlyAnyCandidates: DedupEncounterCandidate[] = [];
    for (const candidateSpeciesId of sortedCommonSpeciesIds) {
      const candidateWeight = commonWeightBySpecies.get(candidateSpeciesId) ?? 0;
      if (candidateWeight <= 0) {
        continue;
      }
      const candidateNode: EncounterNode = { ...enc, speciesId: candidateSpeciesId };
      const candidatePairKey = resolveEncounterPairKey(candidateNode, floor, seed, content);
      if (candidatePairKey.length === 0) {
        continue;
      }
      const candidate: DedupEncounterCandidate = {
        speciesId: candidateSpeciesId,
        pairKey: candidatePairKey,
        weight: candidateWeight,
      };
      const candidateHasBoss =
        bossLeadSpeciesIds.size > 0 &&
        (bossLeadSpeciesIds.has(candidateSpeciesId) ||
          pairKeyContainsSpecies(candidatePairKey, bossLeadSpeciesIds));
      if (usedPairKeys.has(candidatePairKey)) {
        if (bossLeadSpeciesIds.size > 0 && !candidateHasBoss) {
          anyBossFreeCandidates.push(candidate);
        }
        continue;
      }
      const isFresh = prevFloorPairKeys === undefined || !prevFloorPairKeys.has(candidatePairKey);
      if (!candidateHasBoss) {
        if (isFresh) {
          freshBossFreeCandidates.push(candidate);
        } else {
          floorOnlyBossFreeCandidates.push(candidate);
        }
      }
      if (isFresh) {
        freshAnyCandidates.push(candidate);
      } else {
        floorOnlyAnyCandidates.push(candidate);
      }
    }

    const hasBossFreeCommonPool =
      freshBossFreeCandidates.length > 0 ||
      floorOnlyBossFreeCandidates.length > 0 ||
      anyBossFreeCandidates.length > 0;
    const chosen =
      freshBossFreeCandidates.length > 0
        ? pickWeightedDedupCandidate(freshBossFreeCandidates, seed, floor, enc.id)
        : (collidesOnFloor || collidesWithBoss) && floorOnlyBossFreeCandidates.length > 0
          ? pickWeightedDedupCandidate(floorOnlyBossFreeCandidates, seed, floor, enc.id)
          : collidesWithBoss && anyBossFreeCandidates.length > 0
            ? pickWeightedDedupCandidate(anyBossFreeCandidates, seed, floor, enc.id)
            : !hasBossFreeCommonPool && collidesOnFloor && freshAnyCandidates.length > 0
              ? pickWeightedDedupCandidate(freshAnyCandidates, seed, floor, enc.id)
              : !hasBossFreeCommonPool && collidesOnFloor && floorOnlyAnyCandidates.length > 0
                ? pickWeightedDedupCandidate(floorOnlyAnyCandidates, seed, floor, enc.id)
                : undefined;

    if (chosen !== undefined) {
      if (chosen.speciesId !== enc.speciesId) {
        changed = true;
        nextEncounters.push({ ...enc, speciesId: chosen.speciesId });
      } else {
        nextEncounters.push(enc);
      }
      usedPairKeys.add(chosen.pairKey);
    } else {
      if (currentPairKey.length > 0) {
        usedPairKeys.add(currentPairKey);
      }
      nextEncounters.push(enc);
    }
  }

  return changed ? { ...dungeon, encounters: nextEncounters } : dungeon;
}

function hasLivingPartyMember(party: PartyState): boolean {
  return hasLivingPartyMemberSafe(party);
}

function transitionExploreToPartyDefeated(
  state: RunState,
  nextTick: number,
  priorEvents: readonly SimEvent[] = [],
  dungeon: DungeonFloor = state.dungeon,
  nextStepsTaken: number = sanitizeSafeNonNegStatInt(state.stats.stepsTaken),
): RunState {
  const safeFloor = sanitizeFloorNumber(readOwnEnumerableDataProp(state, 'floor'));
  const safeMaxFloors = Math.max(
    safeFloor,
    sanitizePositiveMaxFloors(readOwnEnumerableDataProp(state, 'maxFloors'), safeFloor),
  );
  return {
    ...stripExplorePendingAndFalseFlags(state),
    tick: nextTick,
    phase: 'gameover',
    floor: safeFloor,
    maxFloors: safeMaxFloors,
    dungeon,
    battle: null,
    stats: {
      ...state.stats,
      stepsTaken: sanitizeSafeNonNegStatInt(nextStepsTaken),
      deathFloor: safeFloor,
      deathCause: 'party_defeated',
    },
    lastEvents: [
      ...normalizePriorMovedEventsFloor(priorEvents, safeFloor),
      { type: 'phase_changed', from: 'explore', to: 'gameover' },
    ],
  };
}

function enterBattle(
  state: RunState,
  dungeon: DungeonFloor,
  rngState: RngState,
  nextTick: number,
  nextStepsTaken: number,
  encounter: EncounterNode,
  initiatedBy: 'player' | 'enemy',
  priorEvents: readonly SimEvent[],
  content?: ContentPack,
  eliteTrialContext?: EliteTrialBattleContext,
): RunState {
  const safeFloor = sanitizeFloorNumber(readOwnEnumerableDataProp(state, 'floor'));
  const safeMaxFloors = Math.max(
    safeFloor,
    sanitizePositiveMaxFloors(readOwnEnumerableDataProp(state, 'maxFloors'), safeFloor),
  );
  const normalizedPriorEvents = normalizePriorMovedEventsFloor(priorEvents, safeFloor);
  const safeStepsTaken = sanitizeSafeNonNegStatInt(nextStepsTaken);
  if (!hasLivingPartyMember(state.party)) {
    return transitionExploreToPartyDefeated(
      { ...state, floor: safeFloor, maxFloors: safeMaxFloors, rngState },
      nextTick,
      normalizedPriorEvents,
      dungeon,
      safeStepsTaken,
    );
  }
  const cursor = createRngCursor(rngState);
  const isBoss = eliteTrialContext === undefined && encounter.tier === 'boss';
  const difficulty = resolveDifficultyProfile(state.difficultyId, content);
  const explicitResolved =
    eliteTrialContext === undefined
      ? resolveEncounterWithSlots(encounter, safeFloor, state.seed, content)
      : undefined;
  const explicitSlots = explicitResolved?.slots;
  let matchedEncounterEntry: FloorEncounterEntry | undefined = explicitResolved?.entry;
  let enemies: CreatureInstance[] = [];

  if (eliteTrialContext !== undefined) {
    const trialSlots: readonly FloorEncounterEnemySlot[] = [
      {
        speciesId: encounter.speciesId,
        row: 'front',
        levelScaleBp: Math.min(
          MAX_ENCOUNTER_SLOT_SCALE_BP,
          ELITE_TRIAL_FRONT_BASE_SCALE_BP + safeFloor * ELITE_TRIAL_FRONT_FLOOR_SCALE_STEP_BP,
        ),
        extraShield: ELITE_TRIAL_FRONT_BASE_EXTRA_SHIELD + Math.min(6, Math.max(0, safeFloor - 1)),
      },
      {
        speciesId: eliteTrialContext.partnerSpeciesId,
        row: 'back',
        levelScaleBp: Math.min(
          MAX_ENCOUNTER_SLOT_SCALE_BP,
          ELITE_TRIAL_BACK_BASE_SCALE_BP + safeFloor * ELITE_TRIAL_BACK_FLOOR_SCALE_STEP_BP,
        ),
      },
    ];
    for (const slot of trialSlots) {
      const scaledSlot = applyDifficultyToEncounterSlot(slot, difficulty);
      const baseEnemy = createEnemyCreatureFromSlot(
        scaledSlot,
        safeFloor,
        cursor.nextUint32(),
        content,
      );
      enemies.push(applyEliteTrialModifier(baseEnemy, eliteTrialContext.trial.kind));
    }
  } else if (explicitSlots !== undefined && explicitSlots.length > 0) {
    for (const slot of explicitSlots) {
      const scaledSlot = applyDifficultyToEncounterSlot(slot, difficulty);
      enemies.push(
        createEnemyCreatureFromSlot(scaledSlot, safeFloor, cursor.nextUint32(), content),
      );
    }
  } else {
    const leadUidSeed = cursor.nextUint32();
    const partnerSelection = resolvePartnerSelection(
      encounter,
      safeFloor,
      state.seed,
      cursor,
      content,
    );
    const partnerSpeciesId = partnerSelection.partnerSpeciesId;
    matchedEncounterEntry =
      partnerSelection.matchedEntry ??
      resolveMatchedEncounterEntryWithoutSlots(encounter, safeFloor, state.seed, content);
    const hasPartner = partnerSpeciesId !== undefined;
    const leadEnemy = applyDifficultyToFallbackEnemy(
      createEnemyCreature(
        encounter,
        safeFloor,
        leadUidSeed,
        content,
        hasPartner ? 'duo_front' : 'solo',
      ),
      difficulty,
    );
    enemies.push(leadEnemy);

    if (partnerSpeciesId !== undefined) {
      const partnerEncounter: EncounterNode = {
        ...encounter,
        id: `${encounter.id}_back`,
        speciesId: partnerSpeciesId,
        tier: 'common',
      };
      const backEnemy = applyDifficultyToFallbackEnemy(
        createEnemyCreature(
          partnerEncounter,
          safeFloor,
          cursor.nextUint32(),
          content,
          'duo_back',
        ),
        difficulty,
      );
      enemies.push(backEnemy);
    }
  }

  const bossEncounterId =
    matchedEncounterEntry?.encounterId !== undefined &&
    matchedEncounterEntry.encounterId.trim().length > 0
      ? matchedEncounterEntry.encounterId.trim()
      : encounter.id;
  let bossState = isBoss
    ? createInitialBossBattleState(safeFloor, bossEncounterId, enemies[0])
    : undefined;
  const canonicalBossSpeciesId =
    isBoss &&
    bossState !== undefined &&
    enemies[0] !== undefined &&
    encounter.speciesId !== enemies[0].speciesId
      ? enemies[0].speciesId
      : undefined;
  const baseEffectiveDungeon: DungeonFloor =
    canonicalBossSpeciesId !== undefined
      ? canonicalizeBossEncounterNodeSpecies(dungeon, encounter.id, canonicalBossSpeciesId)
      : dungeon;
  const effectiveDungeon: DungeonFloor =
    encounter.disengageGraceSteps !== undefined
      ? clearEncounterDisengageGrace(baseEffectiveDungeon, encounter.id)
      : baseEffectiveDungeon;
  const effectiveEncounterSpeciesId = canonicalBossSpeciesId ?? encounter.speciesId;

  let nextCodex = state.codex;
  for (const spawned of enemies) {
    nextCodex = recordSpeciesSeen(nextCodex, spawned.speciesId);
  }

  const events: SimEvent[] = [
    ...normalizedPriorEvents,
    {
      type: 'encounter_triggered',
      encounterId: encounter.id,
      speciesId: effectiveEncounterSpeciesId,
      tier: encounter.tier,
      initiatedBy,
    },
  ];
  if (isBoss) {
    events.push({
      type: 'boss_appeared',
      encounterId: encounter.id,
      speciesId: enemies[0]?.speciesId ?? effectiveEncounterSpeciesId,
      floor: safeFloor,
    });
  }
  events.push({
    type: 'phase_changed',
    from: 'explore',
    to: 'battle',
  });

  // Promote a living bench creature (or normalize an out-of-bounds activeIndex) BEFORE
  // applying battle-start relic & affix hooks so `ally_active` / `self` bonuses land on the
  // actual active lead rather than being silently dropped on a fainted/missing slot.
  const compactedEnter = compactSparseParty(state.party.members, state.party.activeIndex);
  let nextParty: PartyState =
    compactedEnter.members === state.party.members
      ? state.party
      : {
          ...state.party,
          activeIndex: compactedEnter.activeIndex,
          members: syncPartyRows(compactedEnter.members, compactedEnter.activeIndex),
        };
  if (!((nextParty.members[nextParty.activeIndex]?.hp ?? 0) > 0)) {
    const replacementIdx = nextParty.members.findIndex((m) => isLivingMember(m));
    if (replacementIdx !== -1 && replacementIdx !== nextParty.activeIndex) {
      const fromIdx = nextParty.activeIndex;
      nextParty = {
        ...nextParty,
        activeIndex: replacementIdx,
        members: syncPartyRows(nextParty.members, replacementIdx),
      };
      if (Number.isInteger(fromIdx) && fromIdx >= 0 && fromIdx < nextParty.members.length) {
        events.push({ type: 'active_switched', fromIndex: fromIdx, toIndex: replacementIdx });
      }
    }
  }

  const enterHostilityReliefByUid = new Map<string, number>();
  // Reset per-battle base shields cleanly before applying battle-start relic & creature-affix hooks.
  if (content !== undefined) {
    const resetMembers = nextParty.members.map((member) => {
      const speciesDef = content.species.find((s) => s.id === member.speciesId);
      const baseShield = isLivingMember(member) ? resolveStartingShield(speciesDef) : 0;
      return member.shield === baseShield ? member : { ...member, shield: baseShield };
    });
    if (resetMembers.some((member, idx) => member !== nextParty.members[idx])) {
      nextParty = {
        ...nextParty,
        members: resetMembers,
      };
    }
    const battleStartHooks = applyBattleStartRelicAndAffixHooks({
      party: nextParty,
      enemies,
      relics: state.relics,
      events,
      content,
      hostilityReliefByUid: enterHostilityReliefByUid,
      ...(state.relicSynergyMode === true ? { relicSynergyMode: true } : {}),
    });
    nextParty = battleStartHooks.party;
    enemies = [...battleStartHooks.enemies];
  }

  // Trigger battle-start structured `on_enter` passives (active starter first, then spawned enemies).
  let enterShieldBroken = false;
  let enterAdvantageHits = 0;
  let enterDamageDealt = sanitizeSafeNonNegStatInt(state.stats.damageDealt);
  let enterDamageTaken = sanitizeSafeNonNegStatInt(state.stats.damageTaken);
  let enterCreaturesLost = sanitizeSafeNonNegStatInt(state.stats.creaturesLost);
  const enterTriggeredOnceKeys = new Set<string>();
  const enterBrokenEnemyUids = new Set<string>();
  const enterAdvantageHitsByUid = new Map<string, number>();
  const enterBossHpFloor = getBossHpFloor(bossState, enemies);

  if (content !== undefined) {
    let passiveState: PassiveExecutionState = {
      partyMembers: nextParty.members,
      activeIndex: nextParty.activeIndex,
      enemies: enemies as readonly CreatureInstance[],
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      damageDealt: enterDamageDealt,
      damageTaken: enterDamageTaken,
      creaturesLost: enterCreaturesLost,
      activeFainted: false,
      events,
      onHitTriggeredUids: new Set<string>(),
      relics: state.relics,
      battleTurn: 1,
      triggeredOnceKeys: enterTriggeredOnceKeys,
      brokenEnemyUids: enterBrokenEnemyUids,
      enemyAdvantageHitsByUid: enterAdvantageHitsByUid,
      hostilityReliefByUid: enterHostilityReliefByUid,
      ...(enterBossHpFloor !== undefined ? { bossHpFloor: enterBossHpFloor } : {}),
      ...(state.relicSynergyMode === true ? { relicSynergyMode: true } : {}),
    };

    const runEnterBossPhaseCheck = (): void => {
      if (bossState === undefined || !passiveState.partyMembers.some((m) => isLivingMember(m))) {
        return;
      }
      const enterTransition = applyBossPhaseTransitionIfNeeded({
        bossState,
        enemies: passiveState.enemies,
        floor: safeFloor,
        content,
        nextUidSeed: () => cursor.nextUint32(),
      });
      if (enterTransition.transitioned) {
        bossState = enterTransition.bossState;
        const nextEnemies = syncEnemyRows(enterTransition.enemies);
        events.push(...enterTransition.events);
        if (enterTransition.summonedSpeciesId !== null) {
          nextCodex = recordSpeciesSeen(nextCodex, enterTransition.summonedSpeciesId);
        }
        const nextBossHpFloor = getBossHpFloor(bossState, nextEnemies);
        const { bossHpFloor: _staleBossHpFloor, ...restPassiveState } = passiveState;
        passiveState = {
          ...restPassiveState,
          enemies: nextEnemies,
          ...(nextBossHpFloor !== undefined ? { bossHpFloor: nextBossHpFloor } : {}),
        };
      }
    };

    const promoteEnterReplacement = (): void => {
      while (
        !((passiveState.partyMembers[passiveState.activeIndex]?.hp ?? 0) > 0) &&
        passiveState.partyMembers.some((m) => isLivingMember(m))
      ) {
        runEnterBossPhaseCheck();
        const replacementIdx = passiveState.partyMembers.findIndex((m) => isLivingMember(m));
        if (replacementIdx === -1) {
          break;
        }
        const fromIdx = passiveState.activeIndex;
        const syncedMembers = syncPartyRows(passiveState.partyMembers, replacementIdx);
        if (
          Number.isInteger(fromIdx) &&
          fromIdx >= 0 &&
          fromIdx < passiveState.partyMembers.length
        ) {
          events.push({ type: 'active_switched', fromIndex: fromIdx, toIndex: replacementIdx });
        }
        passiveState = {
          ...passiveState,
          partyMembers: syncedMembers,
          activeIndex: replacementIdx,
          activeFainted: false,
        };
        if (passiveState.enemies.some((e) => e.hp > 0)) {
          passiveState = triggerUnitPassives({
            state: passiveState,
            ownerSide: 'player',
            ownerIndex: replacementIdx,
            trigger: 'on_enter',
            depth: 0,
            content,
          });
          passiveState = {
            ...passiveState,
            enemies: syncEnemyRows(passiveState.enemies),
          };
        }
      }
    };

    const initialEnemyUids = passiveState.enemies.map((e) => e.uid);

    passiveState = triggerUnitPassives({
      state: passiveState,
      ownerSide: 'player',
      ownerIndex: passiveState.activeIndex,
      trigger: 'on_enter',
      depth: 0,
      content,
    });
    passiveState = {
      ...passiveState,
      enemies: syncEnemyRows(passiveState.enemies),
    };
    promoteEnterReplacement();

    for (const enemyUid of initialEnemyUids) {
      const enemyIdx = passiveState.enemies.findIndex((e) => e.uid === enemyUid);
      if (
        enemyIdx !== -1 &&
        (passiveState.enemies[enemyIdx]?.hp ?? 0) > 0 &&
        passiveState.partyMembers.some((m) => isLivingMember(m))
      ) {
        passiveState = triggerUnitPassives({
          state: passiveState,
          ownerSide: 'enemy',
          ownerIndex: enemyIdx,
          trigger: 'on_enter',
          depth: 0,
          content,
        });
        passiveState = {
          ...passiveState,
          enemies: syncEnemyRows(passiveState.enemies),
        };
        promoteEnterReplacement();
      }
    }

    nextParty = {
      ...nextParty,
      activeIndex: passiveState.activeIndex,
      members: passiveState.partyMembers,
    };
    enemies = [...passiveState.enemies];
    enterShieldBroken = passiveState.enemyShieldBroken;
    enterAdvantageHits = passiveState.enemyAdvantageHits;
    enterDamageDealt = sanitizeSafeNonNegStatInt(passiveState.damageDealt);
    enterDamageTaken = sanitizeSafeNonNegStatInt(passiveState.damageTaken);
    enterCreaturesLost = sanitizeSafeNonNegStatInt(passiveState.creaturesLost);
  }

  if (bossState !== undefined && nextParty.members.some((m) => isLivingMember(m))) {
    const enterTransition = applyBossPhaseTransitionIfNeeded({
      bossState,
      enemies,
      floor: safeFloor,
      content,
      nextUidSeed: () => cursor.nextUint32(),
    });
    if (enterTransition.transitioned) {
      bossState = enterTransition.bossState;
      enemies = [...syncEnemyRows(enterTransition.enemies)];
      events.push(...enterTransition.events);
      if (enterTransition.summonedSpeciesId !== null) {
        nextCodex = recordSpeciesSeen(nextCodex, enterTransition.summonedSpeciesId);
      }
    }
  }

  if (!((nextParty.members[nextParty.activeIndex]?.hp ?? 0) > 0)) {
    const replacementIdx = nextParty.members.findIndex((m) => isLivingMember(m));
    if (replacementIdx !== -1 && replacementIdx !== nextParty.activeIndex) {
      const fromIdx = nextParty.activeIndex;
      nextParty = {
        ...nextParty,
        activeIndex: replacementIdx,
        members: syncPartyRows(nextParty.members, replacementIdx),
      };
      if (Number.isInteger(fromIdx) && fromIdx >= 0 && fromIdx < nextParty.members.length) {
        events.push({ type: 'active_switched', fromIndex: fromIdx, toIndex: replacementIdx });
      }
    }
  }

  if (!nextParty.members.some((m) => isLivingMember(m))) {
    events.push({ type: 'phase_changed', from: 'battle', to: 'gameover' });
    return {
      ...stripExplorePendingAndFalseFlags(state),
      tick: nextTick,
      rngState: cursor.getState(),
      phase: 'gameover',
      floor: safeFloor,
      maxFloors: safeMaxFloors,
      dungeon: effectiveDungeon,
      party: nextParty,
      codex: nextCodex,
      battle: null,
      stats: {
        ...state.stats,
        stepsTaken: safeStepsTaken,
        damageDealt: enterDamageDealt,
        damageTaken: enterDamageTaken,
        creaturesLost: enterCreaturesLost,
        deathFloor: safeFloor,
        deathCause: effectiveEncounterSpeciesId,
      },
      lastEvents: events,
    };
  }

  if (!enemies.some((e) => e.hp > 0)) {
    let resolvedDungeon = markEncounterResolved(effectiveDungeon, encounter.id);
    const recEvIdx = events.length;
    let recoveredParty = applyPostBattleRecovery(nextParty, events);
    let nextRelics = state.relics;
    let nextFloorHostility = state.floorHostility;
    let nextRngState = cursor.getState();
    if (bossState !== undefined) {
      const defeatedBossState =
        bossState.phase < bossState.maxPhases
          ? { ...bossState, phase: bossState.maxPhases }
          : bossState;
      const bossWin = resolveBossVictoryRewards({
        bossState: defeatedBossState,
        party: recoveredParty,
        relics: nextRelics,
        rngState: nextRngState,
        floor: safeFloor,
        maxFloors: safeMaxFloors,
        floorHostility: nextFloorHostility,
        bossPacted: bossState.bossPacted === true,
        standardHealAmount: sumHealEventsSince(events, recEvIdx),
        events,
        content,
        dungeon: resolvedDungeon,
        floorThemeMode: state.floorThemeMode === true,
        floorTheme: state.floorTheme,
        battleRewardMode: state.battleRewardMode === true,
        altarMode: state.altarMode === true,
        relicSynergyMode: state.relicSynergyMode === true,
      });
      recoveredParty = bossWin.party;
      nextRelics = bossWin.relics;
      nextRngState = bossWin.rngState;
      nextFloorHostility = bossWin.floorHostility;
      resolvedDungeon = bossWin.dungeon;
    } else if (eliteTrialContext !== undefined) {
      const trialWin = resolveEliteTrialVictoryRewards({
        battle: {
          eliteTrialId: eliteTrialContext.trial.id,
          eliteTrialKind: eliteTrialContext.trial.kind,
          eliteTrialRewardKind: eliteTrialContext.trial.rewardKind,
        },
        seed: state.seed,
        floor: safeFloor,
        floorHostility: nextFloorHostility,
        dungeon: resolvedDungeon,
        party: recoveredParty,
        relics: nextRelics,
        events,
        content,
        floorThemeMode: state.floorThemeMode === true,
        floorTheme: state.floorTheme,
        battleRewardMode: state.battleRewardMode === true,
        altarMode: state.altarMode === true,
      });
      resolvedDungeon = trialWin.dungeon;
      recoveredParty = trialWin.party;
      nextRelics = trialWin.relics;
      nextFloorHostility = trialWin.floorHostility;
    }
    events.push({ type: 'phase_changed', from: 'battle', to: 'explore' });
    const wonState: RunState = {
      ...stripExplorePendingAndFalseFlags(state),
      tick: nextTick,
      rngState: nextRngState,
      phase: 'explore',
      floor: safeFloor,
      maxFloors: safeMaxFloors,
      floorHostility: nextFloorHostility,
      dungeon: resolvedDungeon,
      party: recoveredParty,
      relics: nextRelics,
      codex: nextCodex,
      battle: null,
      stats: {
        ...state.stats,
        stepsTaken: safeStepsTaken,
        battlesWon: Math.min(
          Number.MAX_SAFE_INTEGER,
          sanitizeSafeNonNegStatInt(state.stats.battlesWon) + 1,
        ),
        damageDealt: enterDamageDealt,
        damageTaken: enterDamageTaken,
        creaturesLost: enterCreaturesLost,
      },
      lastEvents: events,
    };
    const postBossWonState = isBoss
      ? disperseFinalFloorNonBossEncounters(wonState)
      : wonState;
    return attachBattleRewardForVictory(
      refreshSteleBrazierVisibilityOnExploreReturn(postBossWonState),
      encounter.id,
      content,
      eliteTrialContext?.trial.rewardKind,
    );
  }

  const eliteTrialPactBonusBp =
    eliteTrialContext?.trial.rewardKind === 'high_bond_sigil'
      ? ELITE_TRIAL_HIGH_BOND_PACT_BONUS_BP
      : 0;
  const baseBattle = createInitialBattleState(
    encounter,
    enemies,
    nextParty,
    state.floorHostility,
    content,
    state.relics,
    state.relicSynergyMode,
    eliteTrialPactBonusBp,
    bossState,
  );
  const livingEnemies = enemies.filter((e) => e.hp > 0);
  const postEnterPactBonusBp =
    computeRelicCombatProfile(state.relics, nextParty, content, state.relicSynergyMode)
      .pactBonusBp + eliteTrialPactBonusBp;
  const rawEnterOnceKeys = serializeTriggeredOnceKeys(enterTriggeredOnceKeys);
  const serializedEnterOnceKeys =
    rawEnterOnceKeys !== undefined ? markSimOwnedPlainRef(rawEnterOnceKeys as string[]) : undefined;
  const serializedEnterBrokenUids = serializeBrokenEnemyUids(enterBrokenEnemyUids);
  const serializedEnterAdvantageHits = serializeEnemyAdvantageHitsByUid(enterAdvantageHitsByUid);
  const serializedEnterHostilityRelief = serializeHostilityReliefByUid(
    enterHostilityReliefByUid,
    enemies,
  );
  const battleWithExtras =
    enterShieldBroken ||
    enterAdvantageHits > 0 ||
    livingEnemies.length !== enemies.length ||
    serializedEnterOnceKeys !== undefined ||
    serializedEnterBrokenUids !== undefined ||
    serializedEnterAdvantageHits !== undefined ||
    serializedEnterHostilityRelief !== undefined ||
    bossState !== undefined ||
    eliteTrialContext !== undefined
      ? {
          ...baseBattle,
          enemyShieldBroken: enterShieldBroken,
          enemyAdvantageHits: enterAdvantageHits,
          pactTargetUid: livingEnemies[0]?.uid ?? null,
          pactFactors: computePactFactors(
            livingEnemies[0] ?? null,
            nextParty,
            state.floorHostility,
            isBossTargetEnemy(isBoss, enemies, livingEnemies[0] ?? null, bossState?.bossUid, bossState != null),
            enterShieldBroken,
            livingEnemies.length,
            content,
            enterAdvantageHits,
            postEnterPactBonusBp,
            serializedEnterBrokenUids,
            serializedEnterAdvantageHits,
            isBossPhaseLockedForPact(bossState, livingEnemies[0] ?? null),
          ),
          ...(serializedEnterOnceKeys !== undefined
            ? { triggeredOnceKeys: serializedEnterOnceKeys }
            : {}),
          ...(serializedEnterBrokenUids !== undefined
            ? { brokenEnemyUids: serializedEnterBrokenUids }
            : {}),
          ...(serializedEnterAdvantageHits !== undefined
            ? { enemyAdvantageHitsByUid: serializedEnterAdvantageHits }
            : {}),
          ...(serializedEnterHostilityRelief !== undefined
            ? { hostilityReliefByUid: serializedEnterHostilityRelief }
            : {}),
          ...(bossState !== undefined ? { bossState } : {}),
          ...(eliteTrialContext !== undefined
            ? {
                eliteTrialId: eliteTrialContext.trial.id,
                eliteTrialKind: eliteTrialContext.trial.kind,
                eliteTrialRewardKind: eliteTrialContext.trial.rewardKind,
              }
            : {}),
        }
      : baseBattle;
  const battle =
    eliteTrialContext === undefined && matchedEncounterEntry?.allowEvade === false
      ? { ...battleWithExtras, allowEvade: false }
      : battleWithExtras;

  return {
    ...stripExplorePendingAndFalseFlags(state),
    tick: nextTick,
    rngState: cursor.getState(),
    phase: 'battle',
    floor: safeFloor,
    maxFloors: safeMaxFloors,
    dungeon: effectiveDungeon,
    party: nextParty,
    codex: nextCodex,
    battle,
    stats: {
      ...state.stats,
      stepsTaken: safeStepsTaken,
      damageDealt: enterDamageDealt,
      damageTaken: enterDamageTaken,
      creaturesLost: enterCreaturesLost,
    },
    lastEvents: events,
  };
}

function advanceEncountersAndMaybeEngage(
  state: RunState,
  dungeon: DungeonFloor,
  rngState: RngState,
  nextTick: number,
  nextStepsTaken: number,
  baseEvents: readonly SimEvent[],
  content?: ContentPack,
): RunState {
  const encounterStep = advanceEncounters(dungeon);
  const events: SimEvent[] = [
    ...baseEvents,
    ...mapEncounterMoves(encounterStep.movedEncounters),
  ];

  if (encounterStep.triggeredEncounterId !== undefined) {
    const triggered = encounterStep.floor.encounters.find(
      (e) => e != null && e.id === encounterStep.triggeredEncounterId,
    );
    if (triggered !== undefined) {
      return enterBattle(
        state,
        encounterStep.floor,
        rngState,
        nextTick,
        nextStepsTaken,
        triggered,
        'enemy',
        events,
        content,
      );
    }
  }

  return {
    ...state,
    tick: nextTick,
    rngState,
    dungeon: encounterStep.floor,
    stats: {
      ...state.stats,
      stepsTaken: nextStepsTaken,
    },
    lastEvents: events,
  };
}

function advanceEncountersOrOpenPending(
  state: RunState,
  dungeon: DungeonFloor,
  rngState: RngState,
  nextTick: number,
  nextStepsTaken: number,
  baseEvents: readonly SimEvent[],
  content: ContentPack | undefined,
  buildPendingState: (floor: DungeonFloor, events: readonly SimEvent[]) => RunState,
): RunState {
  const encounterStep = advanceEncounters(dungeon);
  const events: SimEvent[] = [
    ...baseEvents,
    ...mapEncounterMoves(encounterStep.movedEncounters),
  ];

  if (encounterStep.triggeredEncounterId !== undefined) {
    const triggered = encounterStep.floor.encounters.find(
      (e) => e != null && e.id === encounterStep.triggeredEncounterId,
    );
    if (triggered !== undefined) {
      return enterBattle(
        state,
        encounterStep.floor,
        rngState,
        nextTick,
        nextStepsTaken,
        triggered,
        'enemy',
        events,
        content,
      );
    }
  }

  return buildPendingState(encounterStep.floor, events);
}

function withIgnored(state: RunState, nextTick: number, input: Input, reason: string): RunState {
  return {
    ...state,
    tick: nextTick,
    lastEvents: [
      {
        type: 'action_ignored',
        inputType: input.type,
        reason,
      },
    ],
  };
}

function withUnknownInputIgnored(state: RunState, nextTick: number): RunState {
  return withIgnored(state, nextTick, { type: 'wait' }, 'unknown_input');
}

function isValidGridPoint(point: unknown): point is Point {
  if (point === null || typeof point !== 'object') {
    return false;
  }
  try {
    const px: unknown = (point as Point).x;
    const py: unknown = (point as Point).y;
    return (
      typeof px === 'number' &&
      Number.isFinite(px) &&
      typeof py === 'number' &&
      Number.isFinite(py)
    );
  } catch {
    return false;
  }
}

function isValidRngState(rngState: unknown): rngState is RngState {
  try {
    if (!Array.isArray(rngState) || rngState.length < 4) {
      return false;
    }
    const r0: unknown = rngState[0];
    const r1: unknown = rngState[1];
    const r2: unknown = rngState[2];
    const r3: unknown = rngState[3];
    if (
      typeof r0 !== 'number' ||
      !Number.isFinite(r0) ||
      typeof r1 !== 'number' ||
      !Number.isFinite(r1) ||
      typeof r2 !== 'number' ||
      !Number.isFinite(r2) ||
      typeof r3 !== 'number' ||
      !Number.isFinite(r3)
    ) {
      return false;
    }
    return ((r0 >>> 0) | (r1 >>> 0) | (r2 >>> 0) | (r3 >>> 0)) !== 0;
  } catch {
    return false;
  }
}

function hasValidDungeonCore(dungeon: unknown): dungeon is DungeonFloor {
  if (dungeon === null || typeof dungeon !== 'object') {
    return false;
  }
  try {
    if (Array.isArray(dungeon)) {
      return false;
    }
    const candidate = dungeon as DungeonFloor;
    return (
      isValidGridPoint(candidate.playerPos) &&
      isValidGridPoint(candidate.stairsPos) &&
      Array.isArray(candidate.tiles) &&
      Array.isArray(candidate.encounters)
    );
  } catch {
    return false;
  }
}

function hasValidStatsCore(stats: unknown): stats is RunStats {
  if (stats === null || typeof stats !== 'object') {
    return false;
  }
  try {
    return !Array.isArray(stats);
  } catch {
    return false;
  }
}

function hasValidCodexCore(codex: unknown): codex is CodexSnapshot {
  if (codex === null || typeof codex !== 'object') {
    return false;
  }
  try {
    if (Array.isArray(codex)) {
      return false;
    }
    const entries: unknown = (codex as CodexSnapshot).entries;
    return entries !== null && typeof entries === 'object' && !Array.isArray(entries);
  } catch {
    return false;
  }
}

function isStandingOnStairs(dungeon: DungeonFloor): boolean {
  return (
    dungeon != null &&
    isValidGridPoint(dungeon.playerPos) &&
    isValidGridPoint(dungeon.stairsPos) &&
    dungeon.playerPos.x === dungeon.stairsPos.x &&
    dungeon.playerPos.y === dungeon.stairsPos.y
  );
}

function handleDescend(
  state: RunState,
  nextTick: number,
  input: Input,
  content?: ContentPack,
): RunState {
  if (!hasLivingPartyMember(state.party)) {
    return transitionExploreToPartyDefeated(state, nextTick);
  }
  if (!isStandingOnStairs(state.dungeon)) {
    return withIgnored(state, nextTick, input, 'not_on_stairs');
  }
  if (!state.dungeon.stairsUnlocked) {
    return withIgnored(state, nextTick, input, 'boss_locks_stairs');
  }
  const safeCurrentFloor = sanitizeFloorNumber(readOwnEnumerableDataProp(state, 'floor'));
  const safeMaxFloors = sanitizePositiveMaxFloors(
    readOwnEnumerableDataProp(state, 'maxFloors'),
    safeCurrentFloor,
  );
  if (safeCurrentFloor >= safeMaxFloors) {
    const victoryFloor = safeMaxFloors;
    const rawMaxFloorReached = readOwnEnumerableDataProp(state.stats, 'maxFloorReached');
    const safeMaxFloorReached = Math.min(
      safeMaxFloors,
      Math.max(sanitizeSafePosStatInt(rawMaxFloorReached, victoryFloor), victoryFloor),
    );
    return {
      ...stripExplorePendingAndFalseFlags(state),
      tick: nextTick,
      phase: 'victory',
      floor: victoryFloor,
      maxFloors: safeMaxFloors,
      stats: Object.is(rawMaxFloorReached, safeMaxFloorReached)
        ? state.stats
        : {
            ...state.stats,
            maxFloorReached: safeMaxFloorReached,
          },
      lastEvents: [{ type: 'phase_changed', from: 'explore', to: 'victory' }],
    };
  }

  const nextFloor = Math.min(Number.MAX_SAFE_INTEGER, safeCurrentFloor + 1);
  const cursor = createRngCursor(state.rngState);
  const difficulty = resolveDifficultyProfile(state.difficultyId, content);
  const descendRelicProfile = computeRelicCombatProfile(
    state.relics,
    state.party,
    content,
    state.relicSynergyMode,
  );
  const useFloorTheme = state.floorThemeMode === true;
  const dedupeEncounters = state.dedupeFloorEncounters === true;
  const prevFloorPairKeys =
    dedupeEncounters && content !== undefined && content.encounters.length > 0
      ? collectFloorEncounterPairKeys(state.dungeon, safeCurrentFloor, state.seed, content)
      : undefined;
  const rawNextDungeon = generateDungeonFloor(
    cursor,
    buildDungeonConfig(
      nextFloor,
      safeMaxFloors,
      content,
      cursor,
      descendRelicProfile.visionRadiusDelta,
      state.sanctuaryMode === true,
      state.vaultMode === true,
      state.trapMode === true,
      useFloorTheme,
      state.altarMode === true,
      state.eliteTrialMode === true,
      state.secretRoomMode === true,
    ),
  );
  const dedupedNextDungeon = dedupeEncounters
    ? dedupeFloorEncountersOnFloor(rawNextDungeon, state.seed, content, prevFloorPairKeys)
    : rawNextDungeon;
  const nextThemed = useFloorTheme ? initializeFloorTheme(dedupedNextDungeon) : null;
  const nextDungeon = nextThemed !== null ? nextThemed.dungeon : dedupedNextDungeon;
  const descendEvents: SimEvent[] = [];
  const grownParty = advancePartyOnDescend(
    state.party,
    descendEvents,
    state.relics,
    content,
    state.relicSynergyMode,
  );
  descendEvents.push({
    type: 'floor_descended',
    floor: nextFloor,
    isBossFloor: nextDungeon.isBossFloor,
  });

  return {
    ...stripExplorePendingAndFalseFlags(state),
    tick: nextTick,
    rngState: cursor.getState(),
    floor: nextFloor,
    maxFloors: safeMaxFloors,
    floorHostility: Math.max(
      0,
      difficulty.floorHostilityStart + descendRelicProfile.floorHostilityDelta,
    ),
    dungeon: nextDungeon,
    party: grownParty,
    stats: {
      ...state.stats,
      maxFloorReached: Math.max(
        sanitizeSafePosStatInt(
          readOwnEnumerableDataProp(state.stats, 'maxFloorReached'),
          nextFloor,
        ),
        nextFloor,
      ),
    },
    lastEvents: descendEvents,
    ...(nextThemed !== null ? { floorTheme: nextThemed.floorTheme } : {}),
  };
}

export function createRun(seed: number, loadout: Loadout): RunState {
  const normalizedSeed = normalizeSeed(seed);
  if (loadout == null || typeof loadout !== 'object') {
    throw new RangeError('loadout must be a non-null object');
  }
  let rawStarterParty: unknown;
  try {
    if (Array.isArray(loadout)) throw new RangeError('loadout must be a non-null object');
    rawStarterParty = loadout.starterParty;
  } catch (err) {
    if (err instanceof RangeError) throw err;
    throw new RangeError('loadout.starterParty is unreadable');
  }
  const spMeta = readSafeArrayMeta(rawStarterParty, 3);
  if (spMeta.kind !== 'array' || spMeta.truncated || spMeta.rawLength < 1 || spMeta.rawLength > 3) {
    throw new RangeError('loadout.starterParty must contain between 1 and 3 creatures');
  }
  const starterSpecs: {
    readonly speciesId: string;
    readonly affixesReadable: boolean;
    readonly rawAffixes: unknown;
  }[] = [];
  const spArr = rawStarterParty as readonly unknown[];
  for (let i = 0; i < spMeta.rawLength; i += 1) {
    const slot = readSafeOwnElement(spArr, i);
    if (!slot.ok || !slot.present || slot.value == null || typeof slot.value !== 'object') {
      throw new RangeError('loadout.starterParty entries must be valid creature specs');
    }
    let rawSpeciesId: unknown;
    try {
      if (Array.isArray(slot.value)) {
        throw new RangeError('loadout.starterParty entries must be valid creature specs');
      }
      rawSpeciesId = (slot.value as StarterCreatureSpec).speciesId;
    } catch (err) {
      if (err instanceof RangeError) throw err;
      throw new RangeError('loadout.starterParty entries must have a valid non-empty speciesId');
    }
    const trimmed = typeof rawSpeciesId === 'string' ? rawSpeciesId.trim() : '';
    if (trimmed.length === 0 || isUnsafeCodexKey(trimmed)) {
      throw new RangeError('loadout.starterParty entries must have a valid non-empty speciesId');
    }
    let rawAffixes: unknown;
    let affixesReadable = true;
    try {
      rawAffixes = (slot.value as StarterCreatureSpec).affixes;
    } catch {
      rawAffixes = undefined;
      affixesReadable = false;
    }
    starterSpecs.push({ speciesId: trimmed, affixesReadable, rawAffixes });
  }

  const difficulty = resolveDifficultyProfile(loadout.difficultyId, loadout.content);
  const maxFloors =
    loadout.maxFloors !== undefined &&
    Number.isInteger(loadout.maxFloors) &&
    loadout.maxFloors >= 1
      ? loadout.maxFloors
      : loadout.maxFloors === undefined && difficulty.maxFloors !== undefined
        ? difficulty.maxFloors
        : DEFAULT_MAX_FLOORS;

  let rawCodex: unknown;
  try { rawCodex = loadout.codex; } catch { rawCodex = undefined; }
  const carriedCodex = snapshotSafeCarriedCodex(rawCodex);
  const carriedCodexBonusBp = computeCarriedCodexBonusBp(
    carriedCodex,
    loadout.content?.species.length,
  );
  const cursor = createRngCursor(createRngState(normalizedSeed));
  const members: CreatureInstance[] = [];
  for (let i = 0; i < starterSpecs.length; i += 1) {
    const spec = starterSpecs[i]!;
    const uidSeed = cursor.nextUint32();
    const resolvedAffixes: readonly string[] =
      loadout.rollStarterAffixes === true && spec.affixesReadable && spec.rawAffixes === undefined
        ? rollDeterministicAffixes(loadout.content, () => cursor.nextUint32())
        : sanitizeAffixes(spec.rawAffixes as readonly string[] | undefined);
    members.push(
      createStarterCreature(
        { speciesId: spec.speciesId, affixes: resolvedAffixes },
        uidSeed,
        i,
        loadout.content,
        carriedCodexBonusBp,
      ),
    );
  }

  const safeRelicContent = sanitizeRelicContentPack(loadout.content);
  const startingRelicIds = sanitizeStartingRelicIds(loadout.startingRelicIds, safeRelicContent);
  const startingRelics = createStartingRelicInstances(startingRelicIds);
  let party = createInitialParty(members);
  for (const relicId of startingRelicIds) {
    party = applyRelicPickupMaxHpMod(party, relicId, safeRelicContent);
  }
  const startRelicProfile = computeRelicCombatProfile(
    startingRelics,
    party,
    safeRelicContent,
    loadout.relicSynergyMode,
  );

  const useFloorTheme = loadout.floorThemeMode === true;
  const dedupeEncounters = loadout.dedupeFloorEncounters === true;
  const rawDungeon = generateDungeonFloor(
    cursor,
    buildDungeonConfig(
      1,
      maxFloors,
      loadout.content,
      cursor,
      startRelicProfile.visionRadiusDelta,
      loadout.sanctuaryMode === true,
      loadout.vaultMode === true,
      loadout.trapMode === true,
      useFloorTheme,
      loadout.altarMode === true,
      loadout.eliteTrialMode === true,
      loadout.secretRoomMode === true,
    ),
  );
  const dedupedDungeon = dedupeEncounters
    ? dedupeFloorEncountersOnFloor(rawDungeon, normalizedSeed, loadout.content)
    : rawDungeon;
  const initialThemed = useFloorTheme ? initializeFloorTheme(dedupedDungeon) : null;
  const dungeon = initialThemed !== null ? initialThemed.dungeon : dedupedDungeon;
  const initialFloorHostility = Math.max(
    0,
    difficulty.floorHostilityStart + startRelicProfile.floorHostilityDelta,
  );
  const starterSpeciesIds = members.map((m) => m.speciesId);

  return markSimOwnedPlainRef({
    version: 1,
    seed: normalizedSeed,
    tick: 0,
    fixedStepMs: FIXED_STEP_MS,
    rngState: cursor.getState(),
    phase: 'explore',
    floor: 1,
    maxFloors,
    floorHostility: initialFloorHostility,
    dungeon,
    party,
    relics: startingRelics,
    codex: buildCodexWithStarters(carriedCodex, members, loadout.content?.species.length),
    battle: null,
    stats: createInitialStats(),
    lastEvents: [
      {
        type: 'run_started',
        seed: normalizedSeed,
        starterSpeciesIds,
      },
    ],
    ...(loadout.shrineChoiceMode === true ? { shrineChoiceMode: true } : {}),
    ...(loadout.sanctuaryMode === true ? { sanctuaryMode: true } : {}),
    ...(loadout.vaultMode === true ? { vaultMode: true } : {}),
    ...(loadout.altarMode === true ? { altarMode: true } : {}),
    ...(loadout.eliteTrialMode === true ? { eliteTrialMode: true } : {}),
    ...(loadout.secretRoomMode === true ? { secretRoomMode: true } : {}),
    ...(loadout.trapMode === true ? { trapMode: true } : {}),
    ...(initialThemed !== null
      ? { floorThemeMode: true, floorTheme: initialThemed.floorTheme }
      : {}),
    ...(dedupeEncounters ? { dedupeFloorEncounters: true } : {}),
    ...(loadout.battleRewardMode === true ? { battleRewardMode: true } : {}),
    ...(loadout.relicSynergyMode === true ? { relicSynergyMode: true } : {}),
    ...(difficulty.id !== DEFAULT_DIFFICULTY_ID ? { difficultyId: difficulty.id } : {}),
    ...(startingRelicIds.length > 0 ? { startingRelicIds } : {}),
  });
}

const PACT_HOSTILITY_PENALTY_BP = 50;
const PACT_MIN_CHANCE_BP = 500;
const PACT_MAX_CHANCE_BP = 9500;
const PACT_MAX_BONUS_BP = 5000;
const PACT_MAX_ENEMY_HOSTILITY = 100000000;

function sanitizeFloorHostility(value: unknown): number {
  return safeFiniteInt(typeof value === 'number' ? value : undefined, 0, MAX_SAFE_STAT);
}

function isSafeExploredAt(explored: unknown, idx: number): boolean {
  return Array.isArray(explored) && idx >= 0 && idx < explored.length && explored[idx] === true;
}

function cloneBoundedExploredForSightPact(explored: unknown, totalTiles: number): boolean[] {
  const src = Array.isArray(explored) ? explored : null;
  const out = new Array<boolean>(totalTiles);
  for (let i = 0; i < totalTiles; i += 1) {
    out[i] = src !== null && i < src.length && src[i] === true;
  }
  return out;
}

const INVALID_OWN_STAT_PROP = Symbol('invalid_own_stat_prop');

function readOwnEnumerableDataProp(obj: object, key: string): unknown {
  const desc = Object.getOwnPropertyDescriptor(obj, key);
  if (desc !== undefined && 'value' in desc && desc.enumerable === true) {
    return desc.value;
  }
  return INVALID_OWN_STAT_PROP;
}

function isCanonicalArrayIndexKey(key: string, length: number): boolean {
  if (key.length === 0 || (key.length > 1 && key.charCodeAt(0) === 48)) {
    return false;
  }
  const num = Number(key);
  return Number.isInteger(num) && num >= 0 && num < length && String(num) === key;
}

function sanitizeFloorNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(1, Math.floor(value)))
    : 1;
}

function sanitizeSafeNonNegStatInt(raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw)
    ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(raw)))
    : 0;
}

function sanitizeSafePosStatInt(raw: unknown, fallback: number): number {
  return typeof raw === 'number' && Number.isFinite(raw)
    ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(1, Math.floor(raw)))
    : fallback;
}

function sanitizePositiveMaxFloors(raw: unknown, fallback: number): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const floored = Math.floor(raw);
    if (floored >= 1) {
      return Math.min(Number.MAX_SAFE_INTEGER, floored);
    }
  }
  return fallback;
}

function normalizePriorMovedEventsFloor(
  priorEvents: readonly SimEvent[],
  safeFloor: number,
): readonly SimEvent[] {
  let changed = false;
  for (let i = 0; i < priorEvents.length; i += 1) {
    const ev = priorEvents[i];
    if (ev !== undefined && ev.type === 'moved' && !Object.is(ev.floor, safeFloor)) {
      changed = true;
      break;
    }
  }
  if (!changed) {
    return priorEvents;
  }
  return priorEvents.map((ev) =>
    ev.type === 'moved' && !Object.is(ev.floor, safeFloor)
      ? { ...ev, floor: safeFloor }
      : ev,
  );
}

function sanitizeNewlyPactedSpeciesIds(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const len = raw.length;
  const ownKeys = Object.keys(raw);
  if (
    Object.getPrototypeOf(raw) === Array.prototype &&
    ownKeys.length === len &&
    Object.getOwnPropertyNames(raw).length === len + 1 &&
    Object.getOwnPropertySymbols(raw).length === 0
  ) {
    let clean = true;
    for (let i = 0; i < len; i += 1) {
      const desc = Object.getOwnPropertyDescriptor(raw, i);
      if (
        desc === undefined ||
        !('value' in desc) ||
        desc.enumerable !== true ||
        typeof desc.value !== 'string'
      ) {
        clean = false;
        break;
      }
    }
    if (clean) {
      return raw;
    }
  }
  const cleaned: string[] = [];
  for (let k = 0; k < ownKeys.length; k += 1) {
    const key = ownKeys[k]!;
    if (!isCanonicalArrayIndexKey(key, len)) {
      continue;
    }
    const desc = Object.getOwnPropertyDescriptor(raw, key);
    if (
      desc !== undefined &&
      'value' in desc &&
      desc.enumerable === true &&
      typeof desc.value === 'string'
    ) {
      cleaned.push(desc.value);
    }
  }
  return cleaned;
}

function sanitizeBattleStatsObject(stats: unknown, safeFloor: number): RunStats {
  const proto: unknown =
    stats !== null && typeof stats === 'object' && !Array.isArray(stats)
      ? Object.getPrototypeOf(stats)
      : undefined;
  if (proto !== Object.prototype && proto !== null) {
    return {
      stepsTaken: 0,
      battlesWon: 0,
      pactsAttempted: 0,
      pactsSucceeded: 0,
      newlyPactedSpeciesIds: [],
      encountersAvoided: 0,
      creaturesLost: 0,
      damageDealt: 0,
      damageTaken: 0,
      maxFloorReached: safeFloor,
      deathFloor: null,
      deathCause: null,
    };
  }
  const s = stats as object;
  const rawStepsTaken = readOwnEnumerableDataProp(s, 'stepsTaken');
  const rawBattlesWon = readOwnEnumerableDataProp(s, 'battlesWon');
  const rawPactsAttempted = readOwnEnumerableDataProp(s, 'pactsAttempted');
  const rawPactsSucceeded = readOwnEnumerableDataProp(s, 'pactsSucceeded');
  const rawNewlyPacted = readOwnEnumerableDataProp(s, 'newlyPactedSpeciesIds');
  const rawEncountersAvoided = readOwnEnumerableDataProp(s, 'encountersAvoided');
  const rawCreaturesLost = readOwnEnumerableDataProp(s, 'creaturesLost');
  const rawDamageDealt = readOwnEnumerableDataProp(s, 'damageDealt');
  const rawDamageTaken = readOwnEnumerableDataProp(s, 'damageTaken');
  const rawMaxFloorReached = readOwnEnumerableDataProp(s, 'maxFloorReached');
  const rawDeathFloor = readOwnEnumerableDataProp(s, 'deathFloor');
  const rawDeathCause = readOwnEnumerableDataProp(s, 'deathCause');

  const stepsTaken = sanitizeSafeNonNegStatInt(rawStepsTaken);
  const battlesWon = sanitizeSafeNonNegStatInt(rawBattlesWon);
  const pactsAttempted = sanitizeSafeNonNegStatInt(rawPactsAttempted);
  const pactsSucceeded = sanitizeSafeNonNegStatInt(rawPactsSucceeded);
  const newlyPactedSpeciesIds = sanitizeNewlyPactedSpeciesIds(rawNewlyPacted);
  const encountersAvoided = sanitizeSafeNonNegStatInt(rawEncountersAvoided);
  const creaturesLost = sanitizeSafeNonNegStatInt(rawCreaturesLost);
  const damageDealt = sanitizeSafeNonNegStatInt(rawDamageDealt);
  const damageTaken = sanitizeSafeNonNegStatInt(rawDamageTaken);
  const maxFloorReached = sanitizeSafePosStatInt(rawMaxFloorReached, safeFloor);
  const deathFloor =
    rawDeathFloor === null
      ? null
      : typeof rawDeathFloor === 'number' && Number.isFinite(rawDeathFloor)
        ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(1, Math.floor(rawDeathFloor)))
        : null;
  const deathCause =
    rawDeathCause === null || typeof rawDeathCause === 'string'
      ? rawDeathCause
      : null;
  if (
    Object.keys(s).length === 12 &&
    Object.getOwnPropertyNames(s).length === 12 &&
    Object.getOwnPropertySymbols(s).length === 0 &&
    Object.is(stepsTaken, rawStepsTaken) &&
    Object.is(battlesWon, rawBattlesWon) &&
    Object.is(pactsAttempted, rawPactsAttempted) &&
    Object.is(pactsSucceeded, rawPactsSucceeded) &&
    newlyPactedSpeciesIds === rawNewlyPacted &&
    Object.is(encountersAvoided, rawEncountersAvoided) &&
    Object.is(creaturesLost, rawCreaturesLost) &&
    Object.is(damageDealt, rawDamageDealt) &&
    Object.is(damageTaken, rawDamageTaken) &&
    Object.is(maxFloorReached, rawMaxFloorReached) &&
    Object.is(deathFloor, rawDeathFloor) &&
    Object.is(deathCause, rawDeathCause)
  ) {
    return s as RunStats;
  }
  return {
    stepsTaken,
    battlesWon,
    pactsAttempted,
    pactsSucceeded,
    newlyPactedSpeciesIds,
    encountersAvoided,
    creaturesLost,
    damageDealt,
    damageTaken,
    maxFloorReached,
    deathFloor,
    deathCause,
  };
}

function isValidBattleObjectSafe(battle: unknown): battle is NonNullable<RunState['battle']> {
  if (battle === null || typeof battle !== 'object') {
    return false;
  }
  try {
    return !Array.isArray(battle);
  } catch {
    return false;
  }
}

function reconcileBattlePactFactorsForHostility(
  state: RunState,
  sanitizedHostility: number,
): RunState {
  try {
    if (state.phase !== 'battle' || !isValidBattleObjectSafe(state.battle)) {
      return state;
    }
    const battle = state.battle;
    const pactFactors = battle.pactFactors;
    if (
      pactFactors == null ||
      typeof pactFactors !== 'object' ||
      Array.isArray(pactFactors)
    ) {
      return state;
    }
    const breakdown = pactFactors.breakdown;
    if (
      breakdown == null ||
      typeof breakdown !== 'object' ||
      Array.isArray(breakdown)
    ) {
      return state;
    }

    let pactTargetEnemy: CreatureInstance | null = null;
    if (Array.isArray(battle.enemies)) {
      const targetUid = typeof battle.pactTargetUid === 'string' ? battle.pactTargetUid : null;
      let firstLiving: CreatureInstance | null = null;
      for (let i = 0; i < battle.enemies.length; i += 1) {
        const enemy = battle.enemies[i];
        if (
          enemy != null &&
          typeof enemy === 'object' &&
          typeof enemy.hp === 'number' &&
          Number.isFinite(enemy.hp) &&
          enemy.hp > 0
        ) {
          if (firstLiving === null) {
            firstLiving = enemy;
          }
          if (targetUid !== null && enemy.uid === targetUid) {
            pactTargetEnemy = enemy;
            break;
          }
        }
      }
      if (pactTargetEnemy === null) {
        pactTargetEnemy = firstLiving;
      }
    }

    const enemyHostility =
      pactTargetEnemy !== null &&
      typeof pactTargetEnemy.hostility === 'number' &&
      Number.isFinite(pactTargetEnemy.hostility)
        ? Math.min(PACT_MAX_ENEMY_HOSTILITY, Math.max(0, Math.floor(pactTargetEnemy.hostility)))
        : 0;
    const rawHostility = sanitizedHostility + enemyHostility;
    const hostility = rawHostility <= 0 ? 0 : rawHostility;
    const rawPenaltyBp = hostility * PACT_HOSTILITY_PENALTY_BP;
    const hostilityPenaltyBp = rawPenaltyBp <= 0 ? 0 : rawPenaltyBp;
    const baseBp = safeFiniteInt(breakdown.baseBp, 0, 10000);
    const weaknessBp = safeFiniteInt(breakdown.weaknessBp, 0, 10000);
    const sameClanBp = safeFiniteInt(breakdown.sameClanBp, 0, 10000);
    const bonusBp =
      typeof breakdown.bonusBp === 'number' && Number.isFinite(breakdown.bonusBp)
        ? safeFiniteInt(breakdown.bonusBp, -PACT_MAX_BONUS_BP, PACT_MAX_BONUS_BP)
        : 0;
    const rawChanceBp = baseBp + weaknessBp + sameClanBp - hostilityPenaltyBp + bonusBp;
    const chanceBp =
      rawChanceBp < PACT_MIN_CHANCE_BP
        ? PACT_MIN_CHANCE_BP
        : rawChanceBp > PACT_MAX_CHANCE_BP
          ? PACT_MAX_CHANCE_BP
          : rawChanceBp;

    if (
      Object.is(pactFactors.hostility, hostility) &&
      Object.is(breakdown.hostilityPenaltyBp, hostilityPenaltyBp) &&
      Object.is(pactFactors.chanceBp, chanceBp)
    ) {
      return state;
    }

    return {
      ...state,
      battle: {
        ...battle,
        pactFactors: {
          ...pactFactors,
          hostility,
          chanceBp,
          breakdown: {
            ...breakdown,
            hostilityPenaltyBp,
          },
        },
      },
    };
  } catch {
    return state;
  }
}

function sanitizeStepOutput(state: RunState, floorHostilitySanitized = false): RunState {
  let next = state;
  let rawMembers: readonly CreatureInstance[] | undefined;
  let partyReadFailed = false;
  try {
    rawMembers = next.party?.members;
  } catch {
    rawMembers = undefined;
    partyReadFailed = true;
  }
  if (partyReadFailed) {
    next = cloneRunStateWithOverrides(next, {
      party: markSimOwnedPlainRef({ members: markSimOwnedPlainRef([]), activeIndex: 0, maxSize: 3 }),
    });
  } else if (rawMembers !== undefined) {
    const sanitizedMembers = sanitizeNonNullCreaturesInPlace(rawMembers, true);
    if (sanitizedMembers !== rawMembers) {
      next = {
        ...next,
        party: markSimOwnedPlainRef({
          ...next.party,
          members: sanitizedMembers,
        }),
      };
    }
  }
  let rawRelics: unknown;
  let relicsReadFailed = false;
  try {
    rawRelics = next.relics;
  } catch {
    rawRelics = undefined;
    relicsReadFailed = true;
  }
  if (relicsReadFailed) {
    next = cloneRunStateWithOverrides(next, { relics: markSimOwnedPlainRef([]) });
  } else {
    const safeRelics = compactRelicList(rawRelics as readonly RelicInstance[] | null | undefined);
    if (safeRelics !== rawRelics) {
      next = {
        ...next,
        relics: safeRelics,
      };
    }
  }
  if (isValidBattleObjectSafe(next.battle)) {
    next = sanitizeBattleEnemiesState(next, undefined, true).state;
    const cleanBattle = sanitizeBattleTrackingFieldsState(next.battle!);
    if (cleanBattle !== next.battle) {
      next = cloneRunStateWithOverrides(next, { battle: cleanBattle });
    }
  }
  const sanitizedHostility = sanitizeFloorHostility(next.floorHostility);
  const outputHostilitySanitized = !Object.is(next.floorHostility, sanitizedHostility);
  if (outputHostilitySanitized) {
    next = { ...next, floorHostility: sanitizedHostility };
  }
  if (floorHostilitySanitized || outputHostilitySanitized) {
    next = reconcileBattlePactFactorsForHostility(next, sanitizedHostility);
  }
  return next;
}

const SAFE_INPUT_WAIT: Input = { type: 'wait' };
const SAFE_INPUT_INTERACT: Input = { type: 'interact' };
const SAFE_INPUT_FLEE: Input = { type: 'flee' };
const SAFE_INPUT_DESCEND: Input = { type: 'descend' };
const SAFE_INPUT_MOVE_UP: Input = { type: 'move', dir: 'up' };
const SAFE_INPUT_MOVE_DOWN: Input = { type: 'move', dir: 'down' };
const SAFE_INPUT_MOVE_LEFT: Input = { type: 'move', dir: 'left' };
const SAFE_INPUT_MOVE_RIGHT: Input = { type: 'move', dir: 'right' };

function readSafeStepInput(rawInput: unknown): Input | null {
  if (rawInput == null || typeof rawInput !== 'object') {
    return null;
  }
  let rawType: unknown;
  try {
    rawType = (rawInput as { readonly type?: unknown }).type;
  } catch {
    return null;
  }
  if (typeof rawType !== 'string') {
    return null;
  }
  const rec = rawInput as Record<string, unknown>;
  try {
    switch (rawType) {
      case 'wait':
        return SAFE_INPUT_WAIT;
      case 'interact':
        return SAFE_INPUT_INTERACT;
      case 'flee':
        return SAFE_INPUT_FLEE;
      case 'descend':
        return SAFE_INPUT_DESCEND;
      case 'move': {
        const dir = rec['dir'];
        if (dir === 'up') return SAFE_INPUT_MOVE_UP;
        if (dir === 'down') return SAFE_INPUT_MOVE_DOWN;
        if (dir === 'left') return SAFE_INPUT_MOVE_LEFT;
        if (dir === 'right') return SAFE_INPUT_MOVE_RIGHT;
        return { type: 'move', dir: (typeof dir === 'string' ? dir : undefined) as Direction };
      }
      case 'use_skill': {
        const rawSkillIndex = rec['skillIndex'];
        const rawTargetIndex = rec['targetIndex'];
        const skillIndex = typeof rawSkillIndex === 'number' ? rawSkillIndex : Number.NaN;
        if (rawTargetIndex === undefined) {
          return { type: 'use_skill', skillIndex };
        }
        return {
          type: 'use_skill',
          skillIndex,
          targetIndex: typeof rawTargetIndex === 'number' ? rawTargetIndex : Number.NaN,
        };
      }
      case 'switch_active': {
        const rawMemberIndex = rec['memberIndex'];
        return {
          type: 'switch_active',
          memberIndex: typeof rawMemberIndex === 'number' ? rawMemberIndex : Number.NaN,
        };
      }
      case 'attempt_pact': {
        const rawTargetIndex = rec['targetIndex'];
        const rawReplaceSlotIndex = rec['replaceSlotIndex'];
        return {
          type: 'attempt_pact',
          ...(rawTargetIndex !== undefined
            ? { targetIndex: typeof rawTargetIndex === 'number' ? rawTargetIndex : Number.NaN }
            : {}),
          ...(rawReplaceSlotIndex !== undefined
            ? {
                replaceSlotIndex:
                  typeof rawReplaceSlotIndex === 'number' ? rawReplaceSlotIndex : Number.NaN,
              }
            : {}),
        };
      }
      case 'choose_reward': {
        const rawOptionIndex = rec['optionIndex'];
        return {
          type: 'choose_reward',
          optionIndex: typeof rawOptionIndex === 'number' ? rawOptionIndex : Number.NaN,
        };
      }
      case 'choose_sanctuary': {
        const choice = rec['choice'];
        return {
          type: 'choose_sanctuary',
          choice: (typeof choice === 'string' ? choice : '') as SanctuaryChoice,
        };
      }
      case 'choose_vault': {
        const choice = rec['choice'];
        return {
          type: 'choose_vault',
          choice: (typeof choice === 'string' ? choice : '') as VaultChoice,
        };
      }
      case 'choose_altar': {
        const choice = rec['choice'];
        return {
          type: 'choose_altar',
          choice: (typeof choice === 'string' ? choice : '') as AltarChoice,
        };
      }
      case 'choose_elite_trial': {
        const choice = rec['choice'];
        return {
          type: 'choose_elite_trial',
          choice: (typeof choice === 'string' ? choice : '') as EliteTrialChoice,
        };
      }
      case 'restart': {
        const rawSeed = rec['seed'];
        if (rawSeed === undefined) {
          return { type: 'restart' };
        }
        return {
          type: 'restart',
          seed: typeof rawSeed === 'number' ? rawSeed : Number.NaN,
        };
      }
      default:
        return null;
    }
  } catch {
    return null;
  }
}

function sanitizeRelicContentPackSafe(content?: ContentPack): ContentPack | undefined {
  if (content === undefined) {
    return undefined;
  }
  try {
    return sanitizeRelicContentPack(content);
  } catch {
    return undefined;
  }
}

function finalizeStepResult(
  rawState: RunState,
  entryState: RunState,
  result: RunState,
): RunState {
  if (result !== rawState && result != null && typeof result === 'object') {
    markSimOwnedPlainRef(result);
    if (
      result.party != null &&
      typeof result.party === 'object' &&
      result.party !== entryState.party &&
      !isSimOwnedPlainRef(result.party)
    ) {
      try {
        if (
          !Array.isArray(result.party) &&
          Object.getPrototypeOf(result.party) === Object.prototype
        ) {
          markSimOwnedPlainRef(result.party);
        }
      } catch {
        // Leave unmarked if non-plain
      }
    }
    if (
      result.battle != null &&
      typeof result.battle === 'object' &&
      result.battle !== entryState.battle &&
      !isSimOwnedPlainRef(result.battle)
    ) {
      try {
        if (
          !Array.isArray(result.battle) &&
          Object.getPrototypeOf(result.battle) === Object.prototype
        ) {
          markSimOwnedPlainRef(result.battle);
        }
      } catch {
        // Leave unmarked if non-plain
      }
    }
  }
  return result;
}

export function step(rawState: RunState, input: Input, content?: ContentPack): RunState {
  if (rawState == null || typeof rawState !== 'object') {
    return rawState;
  }
  const entrySnapshottedState = trySnapshotStepEntryStateOnce(rawState);
  if (entrySnapshottedState === null) {
    return rawState;
  }
  const safeInput = readSafeStepInput(input);
  if (safeInput === null) {
    const baseTick =
      typeof entrySnapshottedState.tick === 'number' && Number.isFinite(entrySnapshottedState.tick)
        ? entrySnapshottedState.tick
        : 0;
    const result = sanitizeStepOutput(
      withUnknownInputIgnored(entrySnapshottedState, baseTick + 1),
    );
    return finalizeStepResult(rawState, entrySnapshottedState, result);
  }
  const safeContent = sanitizeRelicContentPackSafe(content);
  if (safeInput.type === 'restart') {
    if (safeInput.seed === undefined && !isValidRngState(entrySnapshottedState.rngState)) {
      return rawState;
    }
    const result = sanitizeStepOutput(stepInternal(entrySnapshottedState, safeInput, safeContent));
    return finalizeStepResult(rawState, entrySnapshottedState, result);
  }
  const isBattleActionInput =
    safeInput.type === 'use_skill' ||
    safeInput.type === 'attempt_pact' ||
    safeInput.type === 'flee' ||
    (safeInput.type === 'switch_active' && entrySnapshottedState.phase === 'battle');
  if (
    !hasValidDungeonCore(entrySnapshottedState.dungeon) ||
    (!isBattleActionInput && !hasValidStatsCore(entrySnapshottedState.stats)) ||
    !isValidRngState(entrySnapshottedState.rngState) ||
    !hasValidCodexCore(entrySnapshottedState.codex)
  ) {
    return rawState;
  }
  const exploreState = entrySnapshottedState;
  const sanitizedHostility = sanitizeFloorHostility(exploreState.floorHostility);
  const entryHostilitySanitized = !Object.is(exploreState.floorHostility, sanitizedHostility);
  const rawEntryFloor = isBattleActionInput
    ? readOwnEnumerableDataProp(exploreState, 'floor')
    : undefined;
  const sanitizedFloor = isBattleActionInput ? sanitizeFloorNumber(rawEntryFloor) : 1;
  const entryFloorSanitized =
    isBattleActionInput && !Object.is(rawEntryFloor, sanitizedFloor);
  const rawEntryMaxFloors = isBattleActionInput
    ? readOwnEnumerableDataProp(exploreState, 'maxFloors')
    : undefined;
  const sanitizedMaxFloors = isBattleActionInput
    ? Math.max(sanitizedFloor, sanitizePositiveMaxFloors(rawEntryMaxFloors, sanitizedFloor))
    : 1;
  const entryMaxFloorsSanitized =
    isBattleActionInput && !Object.is(rawEntryMaxFloors, sanitizedMaxFloors);
  const sanitizedStats = isBattleActionInput
    ? sanitizeBattleStatsObject(exploreState.stats, sanitizedFloor)
    : exploreState.stats;
  const entryStatsSanitized = sanitizedStats !== exploreState.stats;
  const state =
    entryHostilitySanitized ||
    entryFloorSanitized ||
    entryMaxFloorsSanitized ||
    entryStatsSanitized
      ? cloneRunStateWithOverrides(exploreState, {
          ...(isBattleActionInput
            ? { floor: sanitizedFloor, maxFloors: sanitizedMaxFloors }
            : {}),
          floorHostility: sanitizedHostility,
          stats: sanitizedStats,
        })
      : exploreState;
  const result = sanitizeStepOutput(
    stepInternal(state, safeInput, safeContent),
    entryHostilitySanitized,
  );
  return finalizeStepResult(rawState, entrySnapshottedState, result);
}

function stepInternal(state: RunState, input: Input, content?: ContentPack): RunState {
  const nextTick = Number.isFinite(state.tick) ? state.tick + 1 : 1;

  switch (input.type) {
    case 'move': {
      if (state.phase !== 'explore') {
        return withIgnored(state, nextTick, input, 'not_in_explore_phase');
      }
      if (!hasLivingPartyMember(state.party)) {
        return transitionExploreToPartyDefeated(state, nextTick);
      }
      if (hasPendingShrineOffer(state)) {
        return withIgnored(state, nextTick, input, 'shrine_offer_pending');
      }
      if (hasPendingSanctuary(state)) {
        return withIgnored(state, nextTick, input, 'sanctuary_choice_pending');
      }
      if (hasPendingVault(state)) {
        return withIgnored(state, nextTick, input, 'vault_choice_pending');
      }
      if (hasPendingAltar(state)) {
        return withIgnored(state, nextTick, input, 'altar_choice_pending');
      }
      if (hasPendingEliteTrial(state)) {
        return withIgnored(state, nextTick, input, 'pending_elite_trial_choice');
      }
      if (hasPendingBattleReward(state)) {
        return withIgnored(state, nextTick, input, 'battle_reward_pending');
      }
      if (
        input.dir !== 'up' &&
        input.dir !== 'down' &&
        input.dir !== 'left' &&
        input.dir !== 'right'
      ) {
        return withIgnored(state, nextTick, input, 'invalid_direction');
      }

      const rawMoveFloor = readOwnEnumerableDataProp(state, 'floor');
      const safeMoveFloor = sanitizeFloorNumber(rawMoveFloor);
      const rawMoveMaxFloors = readOwnEnumerableDataProp(state, 'maxFloors');
      const safeMoveMaxFloors = Math.max(
        safeMoveFloor,
        sanitizePositiveMaxFloors(rawMoveMaxFloors, safeMoveFloor),
      );
      const moveState =
        Object.is(rawMoveFloor, safeMoveFloor) &&
        Object.is(rawMoveMaxFloors, safeMoveMaxFloors)
          ? state
          : { ...state, floor: safeMoveFloor, maxFloors: safeMoveMaxFloors };

      const fromPos = moveState.dungeon.playerPos;
      const moveResult = movePlayer(moveState.dungeon, input.dir);
      const nextStepsTaken = Math.min(
        Number.MAX_SAFE_INTEGER,
        sanitizeSafeNonNegStatInt(moveState.stats.stepsTaken) + 1,
      );

      if (moveResult.outcome === 'blocked') {
        if (
          moveState.secretRoomMode === true &&
          Array.isArray(moveState.dungeon.secretRooms) &&
          moveState.dungeon.secretRooms.length > 0
        ) {
          const targetPos = stepPointInDirection(fromPos, input.dir);
          const candidateNode = findUnrevealedSecretRoomAtWallPos(
            moveState.dungeon.secretRooms,
            targetPos,
          );
          if (candidateNode !== undefined) {
            const revealResult = revealSecretRoom(moveState.dungeon, targetPos);
            if (revealResult.revealed && revealResult.secretRoomId !== undefined) {
              const revealedRoom = findSecretRoomById(
                revealResult.floor.secretRooms,
                revealResult.secretRoomId,
              );
              if (revealedRoom !== undefined) {
                const revealedEvent: SimEvent = {
                  type: 'secret_room_revealed',
                  secretRoomId: revealedRoom.id,
                  kind: revealedRoom.kind,
                  crackedWallPos: {
                    x: revealedRoom.crackedWallPos.x,
                    y: revealedRoom.crackedWallPos.y,
                  },
                  pos: { x: revealedRoom.pos.x, y: revealedRoom.pos.y },
                };
                const themeStep = advanceFloorThemeStep(moveState, revealResult.floor);
                return advanceEncountersAndMaybeEngage(
                  themeStep.state,
                  themeStep.dungeon,
                  moveState.rngState,
                  nextTick,
                  nextStepsTaken,
                  [revealedEvent, ...themeStep.events],
                  content,
                );
              }
            }
          }
        }
        return {
          ...moveState,
          tick: nextTick,
          lastEvents: [{ type: 'move_blocked', dir: input.dir, pos: fromPos }],
        };
      }

      if (moveResult.outcome === 'encounter') {
        const encounter = moveResult.floor.encounters.find(
          (e) => e != null && e.id === moveResult.encounterId,
        );
        if (encounter === undefined) {
          return withIgnored(moveState, nextTick, input, 'encounter_not_found');
        }
        return enterBattle(
          moveState,
          moveResult.floor,
          moveState.rngState,
          nextTick,
          sanitizeSafeNonNegStatInt(moveState.stats.stepsTaken),
          encounter,
          'player',
          [],
          content,
        );
      }

      if (moveResult.outcome === 'shrine') {
        const movedEvent: SimEvent = {
          type: 'moved',
          dir: input.dir,
          from: fromPos,
          to: moveResult.floor.playerPos,
          floor: safeMoveFloor,
        };
        const themeStep = advanceFloorThemeStep(moveState, moveResult.floor);
        const priorEvents: SimEvent[] = [movedEvent, ...themeStep.events];
        if (moveResult.shrineId !== undefined) {
          return claimShrine(
            themeStep.state,
            themeStep.dungeon,
            moveResult.shrineId,
            nextTick,
            nextStepsTaken,
            priorEvents,
            content,
          );
        }
        return advanceEncountersAndMaybeEngage(
          themeStep.state,
          themeStep.dungeon,
          moveState.rngState,
          nextTick,
          nextStepsTaken,
          priorEvents,
          content,
        );
      }

      if (
        moveResult.outcome === 'sanctuary' &&
        moveState.sanctuaryMode === true &&
        moveResult.sanctuaryId !== undefined
      ) {
        const sanctuaryId = moveResult.sanctuaryId;
        const movedEvent: SimEvent = {
          type: 'moved',
          dir: input.dir,
          from: fromPos,
          to: moveResult.floor.playerPos,
          floor: safeMoveFloor,
        };
        const themeStep = advanceFloorThemeStep(moveState, moveResult.floor);
        return advanceEncountersOrOpenPending(
          themeStep.state,
          themeStep.dungeon,
          themeStep.state.rngState,
          nextTick,
          nextStepsTaken,
          [movedEvent, ...themeStep.events],
          content,
          (floor, events) => ({
            ...omitPendingSanctuaryId(themeStep.state),
            tick: nextTick,
            dungeon: floor,
            pendingSanctuaryId: sanctuaryId,
            stats: {
              ...themeStep.state.stats,
              stepsTaken: nextStepsTaken,
            },
            lastEvents: [
              ...events,
              {
                type: 'sanctuary_entered',
                sanctuaryId,
                pos: floor.playerPos,
              },
            ],
          }),
        );
      }

      if (
        moveResult.outcome === 'vault' &&
        moveState.vaultMode === true &&
        moveResult.vaultId !== undefined
      ) {
        const matchedVault = moveResult.floor.vaults?.find(
          (v) => v != null && v.id === moveResult.vaultId && !v.opened,
        );
        if (matchedVault !== undefined) {
          const movedEvent: SimEvent = {
            type: 'moved',
            dir: input.dir,
            from: fromPos,
            to: moveResult.floor.playerPos,
            floor: safeMoveFloor,
          };
          const themeStep = advanceFloorThemeStep(moveState, moveResult.floor);
          return advanceEncountersOrOpenPending(
            themeStep.state,
            themeStep.dungeon,
            themeStep.state.rngState,
            nextTick,
            nextStepsTaken,
            [movedEvent, ...themeStep.events],
            content,
            (floor, events) => ({
              ...omitPendingVaultId(themeStep.state),
              tick: nextTick,
              dungeon: floor,
              pendingVaultId: matchedVault.id,
              stats: {
                ...themeStep.state.stats,
                stepsTaken: nextStepsTaken,
              },
              lastEvents: [
                ...events,
                {
                  type: 'vault_entered',
                  vaultId: matchedVault.id,
                  pos: floor.playerPos,
                  alertRadius: matchedVault.alertRadius,
                },
              ],
            }),
          );
        }
      }

      if (
        moveResult.outcome === 'altar' &&
        moveState.altarMode === true &&
        moveResult.altarId !== undefined
      ) {
        const matchedAltar = moveResult.floor.altars?.find(
          (a) => a != null && a.id === moveResult.altarId && !a.used,
        );
        if (matchedAltar !== undefined) {
          const movedEvent: SimEvent = {
            type: 'moved',
            dir: input.dir,
            from: fromPos,
            to: moveResult.floor.playerPos,
            floor: safeMoveFloor,
          };
          const themeStep = advanceFloorThemeStep(moveState, moveResult.floor);
          return advanceEncountersOrOpenPending(
            themeStep.state,
            themeStep.dungeon,
            themeStep.state.rngState,
            nextTick,
            nextStepsTaken,
            [movedEvent, ...themeStep.events],
            content,
            (floor, events) => ({
              ...omitPendingAltarId(themeStep.state),
              tick: nextTick,
              dungeon: floor,
              pendingAltarId: matchedAltar.id,
              stats: {
                ...themeStep.state.stats,
                stepsTaken: nextStepsTaken,
              },
              lastEvents: [
                ...events,
                {
                  type: 'altar_entered',
                  altarId: matchedAltar.id,
                  kind: matchedAltar.kind,
                  pos: floor.playerPos,
                  hpCostPct: matchedAltar.hpCostPct,
                },
              ],
            }),
          );
        }
      }

      if (
        moveResult.outcome === 'elite_trial' &&
        moveState.eliteTrialMode === true &&
        moveResult.eliteTrialId !== undefined
      ) {
        const matchedTrial = moveResult.floor.eliteTrials?.find(
          (t) => t != null && t.id === moveResult.eliteTrialId && !t.resolved,
        );
        if (matchedTrial !== undefined) {
          const movedEvent: SimEvent = {
            type: 'moved',
            dir: input.dir,
            from: fromPos,
            to: moveResult.floor.playerPos,
            floor: safeMoveFloor,
          };
          const themeStep = advanceFloorThemeStep(moveState, moveResult.floor);
          return advanceEncountersOrOpenPending(
            themeStep.state,
            themeStep.dungeon,
            themeStep.state.rngState,
            nextTick,
            nextStepsTaken,
            [movedEvent, ...themeStep.events],
            content,
            (floor, events) => ({
              ...omitPendingEliteTrialId(themeStep.state),
              tick: nextTick,
              dungeon: floor,
              pendingEliteTrialId: matchedTrial.id,
              stats: {
                ...themeStep.state.stats,
                stepsTaken: nextStepsTaken,
              },
              lastEvents: [
                ...events,
                {
                  type: 'elite_trial_entered',
                  eliteTrialId: matchedTrial.id,
                  kind: matchedTrial.kind,
                  rewardKind: matchedTrial.rewardKind,
                  pos: floor.playerPos,
                },
              ],
            }),
          );
        }
      }

      if (
        moveResult.outcome === 'secret' &&
        moveState.secretRoomMode === true &&
        moveResult.secretRoomId !== undefined
      ) {
        const matchedSecretRoom = findSecretRoomById(
          moveResult.floor.secretRooms,
          moveResult.secretRoomId,
        );
        if (
          matchedSecretRoom !== undefined &&
          matchedSecretRoom.revealed &&
          !matchedSecretRoom.claimed
        ) {
          const movedEvent: SimEvent = {
            type: 'moved',
            dir: input.dir,
            from: fromPos,
            to: moveResult.floor.playerPos,
            floor: safeMoveFloor,
          };
          const themeStep = advanceFloorThemeStep(moveState, moveResult.floor);
          return claimSecretRoom(
            themeStep.state,
            themeStep.dungeon,
            matchedSecretRoom,
            nextTick,
            nextStepsTaken,
            [movedEvent, ...themeStep.events],
            content,
          );
        }
      }

      if (
        moveResult.outcome === 'trap' &&
        moveState.trapMode === true &&
        moveResult.trapId !== undefined
      ) {
        const matchedTrap = moveResult.floor.traps?.find(
          (t) => t != null && t.id === moveResult.trapId && !t.triggered && !t.disarmed,
        );
        if (matchedTrap !== undefined) {
          const movedEvent: SimEvent = {
            type: 'moved',
            dir: input.dir,
            from: fromPos,
            to: moveResult.floor.playerPos,
            floor: safeMoveFloor,
          };
          const resolvedTrap = resolveTrapTrigger(moveState, moveResult.floor, matchedTrap);
          const trapState: RunState = {
            ...moveState,
            floorHostility: resolvedTrap.floorHostility,
            party: resolvedTrap.party,
            stats:
              resolvedTrap.damageTakenDelta > 0
                ? {
                    ...moveState.stats,
                    damageTaken: Math.min(
                      Number.MAX_SAFE_INTEGER,
                      sanitizeSafeNonNegStatInt(moveState.stats.damageTaken) +
                        sanitizeSafeNonNegStatInt(resolvedTrap.damageTakenDelta),
                    ),
                  }
                : moveState.stats,
          };
          const themeStep = advanceFloorThemeStep(trapState, resolvedTrap.dungeon);
          return advanceEncountersAndMaybeEngage(
            themeStep.state,
            themeStep.dungeon,
            moveState.rngState,
            nextTick,
            nextStepsTaken,
            [movedEvent, resolvedTrap.event, ...themeStep.events],
            content,
          );
        }
      }

      const movedEvent: SimEvent = {
        type: 'moved',
        dir: input.dir,
        from: fromPos,
        to: moveResult.floor.playerPos,
        floor: safeMoveFloor,
      };
      const themeStep = advanceFloorThemeStep(moveState, moveResult.floor);
      return advanceEncountersAndMaybeEngage(
        themeStep.state,
        themeStep.dungeon,
        moveState.rngState,
        nextTick,
        nextStepsTaken,
        [movedEvent, ...themeStep.events],
        content,
      );
    }

    case 'wait': {
      if (state.phase !== 'explore') {
        return withIgnored(state, nextTick, input, 'not_in_explore_phase');
      }
      if (!hasLivingPartyMember(state.party)) {
        return transitionExploreToPartyDefeated(state, nextTick);
      }
      if (hasPendingShrineOffer(state)) {
        return withIgnored(state, nextTick, input, 'shrine_offer_pending');
      }
      if (hasPendingSanctuary(state)) {
        return withIgnored(state, nextTick, input, 'sanctuary_choice_pending');
      }
      if (hasPendingVault(state)) {
        return withIgnored(state, nextTick, input, 'vault_choice_pending');
      }
      if (hasPendingAltar(state)) {
        return withIgnored(state, nextTick, input, 'altar_choice_pending');
      }
      if (hasPendingEliteTrial(state)) {
        return withIgnored(state, nextTick, input, 'pending_elite_trial_choice');
      }
      if (hasPendingBattleReward(state)) {
        return withIgnored(state, nextTick, input, 'battle_reward_pending');
      }
      const rawWaitFloor = readOwnEnumerableDataProp(state, 'floor');
      const safeWaitFloor = sanitizeFloorNumber(rawWaitFloor);
      const rawWaitMaxFloors = readOwnEnumerableDataProp(state, 'maxFloors');
      const safeWaitMaxFloors = Math.max(
        safeWaitFloor,
        sanitizePositiveMaxFloors(rawWaitMaxFloors, safeWaitFloor),
      );
      const waitState =
        Object.is(rawWaitFloor, safeWaitFloor) &&
        Object.is(rawWaitMaxFloors, safeWaitMaxFloors)
          ? state
          : { ...state, floor: safeWaitFloor, maxFloors: safeWaitMaxFloors };
      const rngAdvance = nextUint32(waitState.rngState);
      const themeStep = advanceFloorThemeStep(waitState, waitState.dungeon);
      const nextStepsTaken = Math.min(
        Number.MAX_SAFE_INTEGER,
        sanitizeSafeNonNegStatInt(waitState.stats.stepsTaken) + 1,
      );
      return advanceEncountersAndMaybeEngage(
        themeStep.state,
        themeStep.dungeon,
        rngAdvance.state,
        nextTick,
        nextStepsTaken,
        [{ type: 'waited', tick: nextTick }, ...themeStep.events],
        content,
      );
    }

    case 'interact': {
      if (state.phase !== 'explore') {
        return withIgnored(state, nextTick, input, 'not_in_explore_phase');
      }
      if (!hasLivingPartyMember(state.party)) {
        return transitionExploreToPartyDefeated(state, nextTick);
      }
      if (hasPendingShrineOffer(state)) {
        return withIgnored(state, nextTick, input, 'shrine_offer_pending');
      }
      if (hasPendingSanctuary(state)) {
        return withIgnored(state, nextTick, input, 'sanctuary_choice_pending');
      }
      if (hasPendingVault(state)) {
        return withIgnored(state, nextTick, input, 'vault_choice_pending');
      }
      if (hasPendingAltar(state)) {
        return withIgnored(state, nextTick, input, 'altar_choice_pending');
      }
      if (hasPendingEliteTrial(state)) {
        return withIgnored(state, nextTick, input, 'pending_elite_trial_choice');
      }
      if (hasPendingBattleReward(state)) {
        return withIgnored(state, nextTick, input, 'battle_reward_pending');
      }
      if (isStandingOnStairs(state.dungeon)) {
        return handleDescend(state, nextTick, input, content);
      }
      const rawInteractFloor = readOwnEnumerableDataProp(state, 'floor');
      const safeInteractFloor = sanitizeFloorNumber(rawInteractFloor);
      const rawInteractMaxFloors = readOwnEnumerableDataProp(state, 'maxFloors');
      const safeInteractMaxFloors = Math.max(
        safeInteractFloor,
        sanitizePositiveMaxFloors(rawInteractMaxFloors, safeInteractFloor),
      );
      const interactState =
        Object.is(rawInteractFloor, safeInteractFloor) &&
        Object.is(rawInteractMaxFloors, safeInteractMaxFloors)
          ? state
          : { ...state, floor: safeInteractFloor, maxFloors: safeInteractMaxFloors };
      const unclaimedShrineHere = Array.isArray(interactState.dungeon.shrines)
        ? interactState.dungeon.shrines.find(
            (s) =>
              s != null &&
              !s.claimed &&
              s.pos != null &&
              s.pos.x === interactState.dungeon.playerPos.x &&
              s.pos.y === interactState.dungeon.playerPos.y,
          )
        : undefined;
      if (unclaimedShrineHere !== undefined) {
        const themeStep = advanceFloorThemeStep(interactState, interactState.dungeon);
        const nextStepsTaken = Math.min(
          Number.MAX_SAFE_INTEGER,
          sanitizeSafeNonNegStatInt(interactState.stats.stepsTaken) + 1,
        );
        return claimShrine(
          themeStep.state,
          themeStep.dungeon,
          unclaimedShrineHere.id,
          nextTick,
          nextStepsTaken,
          [...themeStep.events],
          content,
        );
      }
      const unusedSanctuaryHere =
        interactState.sanctuaryMode === true && Array.isArray(interactState.dungeon.sanctuaries)
          ? interactState.dungeon.sanctuaries.find(
              (s) =>
                s != null &&
                !s.used &&
                s.pos != null &&
                s.pos.x === interactState.dungeon.playerPos.x &&
                s.pos.y === interactState.dungeon.playerPos.y,
            )
          : undefined;
      if (unusedSanctuaryHere !== undefined) {
        return {
          ...omitPendingSanctuaryId(interactState),
          tick: nextTick,
          pendingSanctuaryId: unusedSanctuaryHere.id,
          lastEvents: [
            {
              type: 'sanctuary_entered',
              sanctuaryId: unusedSanctuaryHere.id,
              pos: interactState.dungeon.playerPos,
            },
          ],
        };
      }
      const unopenedVaultHere =
        interactState.vaultMode === true && Array.isArray(interactState.dungeon.vaults)
          ? interactState.dungeon.vaults.find(
              (v) =>
                v != null &&
                !v.opened &&
                v.pos != null &&
                v.pos.x === interactState.dungeon.playerPos.x &&
                v.pos.y === interactState.dungeon.playerPos.y,
            )
          : undefined;
      if (unopenedVaultHere !== undefined) {
        return {
          ...omitPendingVaultId(interactState),
          tick: nextTick,
          pendingVaultId: unopenedVaultHere.id,
          lastEvents: [
            {
              type: 'vault_entered',
              vaultId: unopenedVaultHere.id,
              pos: interactState.dungeon.playerPos,
              alertRadius: unopenedVaultHere.alertRadius,
            },
          ],
        };
      }
      const unusedAltarHere =
        interactState.altarMode === true && Array.isArray(interactState.dungeon.altars)
          ? interactState.dungeon.altars.find(
              (a) =>
                a != null &&
                !a.used &&
                a.pos != null &&
                a.pos.x === interactState.dungeon.playerPos.x &&
                a.pos.y === interactState.dungeon.playerPos.y,
            )
          : undefined;
      if (unusedAltarHere !== undefined) {
        return {
          ...omitPendingAltarId(interactState),
          tick: nextTick,
          pendingAltarId: unusedAltarHere.id,
          lastEvents: [
            {
              type: 'altar_entered',
              altarId: unusedAltarHere.id,
              kind: unusedAltarHere.kind,
              pos: interactState.dungeon.playerPos,
              hpCostPct: unusedAltarHere.hpCostPct,
            },
          ],
        };
      }
      const unresolvedEliteTrialHere =
        interactState.eliteTrialMode === true && Array.isArray(interactState.dungeon.eliteTrials)
          ? interactState.dungeon.eliteTrials.find(
              (t) =>
                t != null &&
                !t.resolved &&
                t.pos != null &&
                t.pos.x === interactState.dungeon.playerPos.x &&
                t.pos.y === interactState.dungeon.playerPos.y,
            )
          : undefined;
      if (unresolvedEliteTrialHere !== undefined) {
        return {
          ...omitPendingEliteTrialId(interactState),
          tick: nextTick,
          pendingEliteTrialId: unresolvedEliteTrialHere.id,
          lastEvents: [
            {
              type: 'elite_trial_entered',
              eliteTrialId: unresolvedEliteTrialHere.id,
              kind: unresolvedEliteTrialHere.kind,
              rewardKind: unresolvedEliteTrialHere.rewardKind,
              pos: interactState.dungeon.playerPos,
            },
          ],
        };
      }
      if (
        interactState.secretRoomMode === true &&
        Array.isArray(interactState.dungeon.secretRooms) &&
        interactState.dungeon.secretRooms.length > 0
      ) {
        const claimableSecretHere = findRevealedUnclaimedSecretRoomAtPos(
          interactState.dungeon.secretRooms,
          interactState.dungeon.playerPos,
        );
        if (claimableSecretHere !== undefined) {
          const themeStep = advanceFloorThemeStep(interactState, interactState.dungeon);
          const nextStepsTaken = Math.min(
            Number.MAX_SAFE_INTEGER,
            sanitizeSafeNonNegStatInt(interactState.stats.stepsTaken) + 1,
          );
          return claimSecretRoom(
            themeStep.state,
            themeStep.dungeon,
            claimableSecretHere,
            nextTick,
            nextStepsTaken,
            [...themeStep.events],
            content,
          );
        }
        const adjacentWallPos = findAdjacentUnrevealedSecretRoomWallPos(
          interactState.dungeon,
          interactState.dungeon.playerPos,
        );
        if (adjacentWallPos !== undefined) {
          const revealResult = revealSecretRoom(interactState.dungeon, adjacentWallPos);
          if (revealResult.revealed && revealResult.secretRoomId !== undefined) {
            const revealedRoom = findSecretRoomById(
              revealResult.floor.secretRooms,
              revealResult.secretRoomId,
            );
            if (revealedRoom !== undefined) {
              const revealedEvent: SimEvent = {
                type: 'secret_room_revealed',
                secretRoomId: revealedRoom.id,
                kind: revealedRoom.kind,
                crackedWallPos: {
                  x: revealedRoom.crackedWallPos.x,
                  y: revealedRoom.crackedWallPos.y,
                },
                pos: { x: revealedRoom.pos.x, y: revealedRoom.pos.y },
              };
              const themeStep = advanceFloorThemeStep(interactState, revealResult.floor);
              const nextStepsTaken = Math.min(
                Number.MAX_SAFE_INTEGER,
                sanitizeSafeNonNegStatInt(interactState.stats.stepsTaken) + 1,
              );
              return advanceEncountersAndMaybeEngage(
                themeStep.state,
                themeStep.dungeon,
                interactState.rngState,
                nextTick,
                nextStepsTaken,
                [revealedEvent, ...themeStep.events],
                content,
              );
            }
          }
        }
      }
      let stripInteractFloorTheme = false;
      if (interactState.floorThemeMode === true) {
        const interactTheme = readSafeFloorTheme(interactState);
        if (interactTheme === null) {
          stripInteractFloorTheme = true;
        } else {
          let interactRuleId: unknown;
          let themeReadFailed = false;
          try {
            interactRuleId = interactTheme.ruleId;
          } catch {
            themeReadFailed = true;
          }
          if (!themeReadFailed && interactRuleId === 'stele_mist') {
            const safeBraziers = snapshotSafeSteleBraziers(interactTheme);
            if (safeBraziers !== undefined && safeBraziers.length > 0) {
              let hasUnlitBrazierHere = false;
              const px = interactState.dungeon.playerPos.x;
              const py = interactState.dungeon.playerPos.y;
              for (let i = 0; i < safeBraziers.length; i += 1) {
                const b = safeBraziers[i];
                if (b !== undefined && b.state === 'unlit' && b.pos.x === px && b.pos.y === py) {
                  hasUnlitBrazierHere = true;
                  break;
                }
              }
              if (hasUnlitBrazierHere) {
                const nextTurn =
                  safeFiniteInt(readSafeThemeTurn(interactTheme), 0, MAX_SAFE_STAT) + 1;
                const themeStep = advanceSteleMistThemeStepWithBraziers(
                  interactState,
                  safeBraziers,
                  interactState.dungeon,
                  nextTurn,
                );
                const nextStepsTaken = Math.min(
                  Number.MAX_SAFE_INTEGER,
                  sanitizeSafeNonNegStatInt(interactState.stats.stepsTaken) + 1,
                );
                return advanceEncountersAndMaybeEngage(
                  themeStep.state,
                  themeStep.dungeon,
                  interactState.rngState,
                  nextTick,
                  nextStepsTaken,
                  [...themeStep.events],
                  content,
                );
              }
            }
          } else if (!themeReadFailed && interactRuleId === 'standard_lantern') {
            const safeHearths = snapshotSafeCourtyardHearths(interactTheme);
            if (safeHearths !== undefined && safeHearths.length > 0) {
              let hasDimHearthHere = false;
              const px = interactState.dungeon.playerPos.x;
              const py = interactState.dungeon.playerPos.y;
              for (let i = 0; i < safeHearths.length; i += 1) {
                const h = safeHearths[i];
                if (h !== undefined && h.state === 'dim' && h.pos.x === px && h.pos.y === py) {
                  hasDimHearthHere = true;
                  break;
                }
              }
              if (hasDimHearthHere) {
                const nextTurn =
                  safeFiniteInt(readSafeThemeTurn(interactTheme), 0, MAX_SAFE_STAT) + 1;
                const themeStep = advanceStandardLanternThemeStepWithHearths(
                  interactState,
                  safeHearths,
                  interactState.dungeon,
                  nextTurn,
                );
                const nextStepsTaken = Math.min(
                  Number.MAX_SAFE_INTEGER,
                  sanitizeSafeNonNegStatInt(interactState.stats.stepsTaken) + 1,
                );
                return advanceEncountersAndMaybeEngage(
                  themeStep.state,
                  themeStep.dungeon,
                  interactState.rngState,
                  nextTick,
                  nextStepsTaken,
                  [...themeStep.events],
                  content,
                );
              }
            }
          }
          if (themeReadFailed || !isAlivePlainFloorThemeObject(interactTheme)) {
            stripInteractFloorTheme = true;
          }
        }
      }
      const interactedEvents: readonly SimEvent[] = [
        {
          type: 'interacted',
          floor: safeInteractFloor,
          pos: interactState.dungeon.playerPos,
        },
      ];
      if (stripInteractFloorTheme) {
        return cloneRunStateWithOverrides(
          interactState,
          {
            tick: nextTick,
            lastEvents: interactedEvents,
          },
          undefined,
          'floorTheme',
        );
      }
      return {
        ...interactState,
        tick: nextTick,
        lastEvents: interactedEvents,
      };
    }

    case 'descend': {
      if (state.phase !== 'explore') {
        return withIgnored(state, nextTick, input, 'not_in_explore_phase');
      }
      if (!hasLivingPartyMember(state.party)) {
        return transitionExploreToPartyDefeated(state, nextTick);
      }
      if (hasPendingShrineOffer(state)) {
        return withIgnored(state, nextTick, input, 'shrine_offer_pending');
      }
      if (hasPendingSanctuary(state)) {
        return withIgnored(state, nextTick, input, 'sanctuary_choice_pending');
      }
      if (hasPendingVault(state)) {
        return withIgnored(state, nextTick, input, 'vault_choice_pending');
      }
      if (hasPendingAltar(state)) {
        return withIgnored(state, nextTick, input, 'altar_choice_pending');
      }
      if (hasPendingEliteTrial(state)) {
        return withIgnored(state, nextTick, input, 'pending_elite_trial_choice');
      }
      if (hasPendingBattleReward(state)) {
        return withIgnored(state, nextTick, input, 'battle_reward_pending');
      }
      return handleDescend(state, nextTick, input, content);
    }

    case 'switch_active': {
      if (state.phase !== 'explore' && state.phase !== 'battle') {
        return withIgnored(state, nextTick, input, 'invalid_phase_for_switch');
      }
      if (state.phase === 'explore' && !hasLivingPartyMember(state.party)) {
        return transitionExploreToPartyDefeated(state, nextTick);
      }
      if (state.phase === 'explore' && hasPendingShrineOffer(state)) {
        return withIgnored(state, nextTick, input, 'shrine_offer_pending');
      }
      if (state.phase === 'explore' && hasPendingSanctuary(state)) {
        return withIgnored(state, nextTick, input, 'sanctuary_choice_pending');
      }
      if (state.phase === 'explore' && hasPendingVault(state)) {
        return withIgnored(state, nextTick, input, 'vault_choice_pending');
      }
      if (state.phase === 'explore' && hasPendingAltar(state)) {
        return withIgnored(state, nextTick, input, 'altar_choice_pending');
      }
      if (state.phase === 'explore' && hasPendingEliteTrial(state)) {
        return withIgnored(state, nextTick, input, 'pending_elite_trial_choice');
      }
      if (state.phase === 'explore' && hasPendingBattleReward(state)) {
        return withIgnored(state, nextTick, input, 'battle_reward_pending');
      }
      if (state.phase === 'battle' && !isValidBattleObject(state.battle)) {
        return withIgnored(state, nextTick, input, 'not_in_battle_phase');
      }
      if (
        state.phase === 'battle' &&
        isValidBattleObject(state.battle) &&
        !hasLivingPartyMember(state.party)
      ) {
        return handleBattleSwitch(state, input.memberIndex, nextTick, content);
      }
      if (!Array.isArray(state.party?.members)) {
        return transitionExploreToPartyDefeated(state, nextTick);
      }
      const idx = input.memberIndex;
      if (!Number.isInteger(idx) || idx < 0 || idx >= state.party.members.length) {
        return withIgnored(state, nextTick, input, 'member_index_out_of_bounds');
      }
      if (idx === state.party.activeIndex) {
        return withIgnored(state, nextTick, input, 'member_already_active');
      }
      const target = state.party.members[idx];
      if (target == null || !Number.isFinite(target.hp) || target.hp <= 0) {
        return withIgnored(state, nextTick, input, 'member_fainted');
      }
      if (state.phase === 'battle' && isValidBattleObject(state.battle)) {
        const next = handleBattleSwitch(state, idx, nextTick, content);
        return maybeAttachBattleReward(state, next, content);
      }

      const fromIndex = state.party.activeIndex;
      const switchedParty: PartyState = {
        ...state.party,
        activeIndex: idx,
        members: syncPartyRows(state.party.members, idx),
      };
      const switchEvents: SimEvent[] =
        Number.isInteger(fromIndex) && fromIndex >= 0 && fromIndex < state.party.members.length
          ? [{ type: 'active_switched', fromIndex, toIndex: idx }]
          : [];

      return {
        ...state,
        tick: nextTick,
        party: switchedParty,
        lastEvents: switchEvents,
      };
    }

    case 'flee': {
      const safeFloor = sanitizeFloorNumber(state.floor);
      const safeHostility = sanitizeFloorHostility(state.floorHostility);
      const safeStats = sanitizeBattleStatsObject(state.stats, safeFloor);
      const fleeState =
        Object.is(safeFloor, state.floor) &&
        Object.is(safeHostility, state.floorHostility) &&
        safeStats === state.stats
          ? state
          : {
              ...state,
              floor: safeFloor,
              floorHostility: safeHostility,
              stats: safeStats,
            };
      if (fleeState.phase !== 'battle' || !isValidBattleObject(fleeState.battle)) {
        return withIgnored(fleeState, nextTick, input, 'not_in_battle_phase');
      }
      if (!hasLivingPartyMember(fleeState.party)) {
        return {
          ...stripExplorePendingAndFalseFlags(fleeState),
          tick: nextTick,
          phase: 'gameover',
          floor: safeFloor,
          floorHostility: safeHostility,
          battle: null,
          stats: {
            ...safeStats,
            deathFloor: safeFloor,
            deathCause: 'party_defeated',
          },
          lastEvents: [{ type: 'phase_changed', from: 'battle', to: 'gameover' }],
        };
      }
      if (fleeState.battle.isBoss) {
        return {
          ...fleeState,
          tick: nextTick,
          lastEvents: [{ type: 'fled', succeeded: false, hostilityDelta: 0 }],
        };
      }
      if (fleeState.battle.eliteTrialId !== undefined) {
        return withIgnored(fleeState, nextTick, input, 'cannot_flee_elite_trial');
      }
      if (fleeState.battle.allowEvade === false) {
        return withIgnored(fleeState, nextTick, input, 'cannot_flee_encounter');
      }
      const fleeHostilityDelta = computeFleeHostilityDelta(
        FLEE_HOSTILITY_DELTA,
        fleeState.relics,
        content,
      );
      const compactedFlee = compactSparseParty(
        fleeState.party.members,
        fleeState.party.activeIndex,
      );
      let nextActiveIndex = compactedFlee.activeIndex;
      let cleanedMembers: readonly CreatureInstance[] =
        compactedFlee.members.map(clearBattleStatuses);
      const fleeEvents: SimEvent[] = [
        { type: 'fled', succeeded: true, hostilityDelta: fleeHostilityDelta },
      ];
      if (!((cleanedMembers[nextActiveIndex]?.hp ?? 0) > 0)) {
        const nextLivingIdx = cleanedMembers.findIndex((member) => isLivingMember(member));
        if (nextLivingIdx >= 0 && nextLivingIdx !== nextActiveIndex) {
          const fromIndex = nextActiveIndex;
          nextActiveIndex = nextLivingIdx;
          cleanedMembers = syncPartyRows(cleanedMembers, nextActiveIndex);
          if (
            Number.isInteger(fromIndex) &&
            fromIndex >= 0 &&
            fromIndex < cleanedMembers.length
          ) {
            fleeEvents.push({ type: 'active_switched', fromIndex, toIndex: nextActiveIndex });
          }
        }
      } else if (compactedFlee.members !== fleeState.party.members) {
        cleanedMembers = syncPartyRows(cleanedMembers, nextActiveIndex);
      }
      fleeEvents.push({ type: 'phase_changed', from: 'battle', to: 'explore' });
      const safeEncountersAvoided = safeStats.encountersAvoided;
      return {
        ...stripExplorePendingAndFalseFlags(fleeState),
        tick: nextTick,
        phase: 'explore',
        floor: safeFloor,
        floorHostility: sanitizeFloorHostility(safeHostility + fleeHostilityDelta),
        dungeon: calmFledEncounter(fleeState.dungeon, fleeState.battle.encounterId),
        party: {
          ...fleeState.party,
          activeIndex: nextActiveIndex,
          members: cleanedMembers,
        },
        battle: null,
        stats: {
          ...safeStats,
          encountersAvoided: Math.min(Number.MAX_SAFE_INTEGER, safeEncountersAvoided + 1),
        },
        lastEvents: fleeEvents,
      };
    }

    case 'use_skill': {
      const next = handleUseSkill(state, input, nextTick, content);
      return maybeAttachBattleReward(state, next, content);
    }

    case 'attempt_pact': {
      const next = handleAttemptPact(state, input, nextTick, content);
      return maybeAttachBattleReward(state, next, content);
    }

    case 'choose_reward': {
      if (state.phase === 'explore' && !hasLivingPartyMember(state.party)) {
        return transitionExploreToPartyDefeated(state, nextTick);
      }
      if (hasPendingBattleReward(state)) {
        if (state.phase !== 'explore') {
          return withIgnored(state, nextTick, input, 'not_in_explore_phase');
        }
        const offer = state.pendingBattleReward;
        const idx = input.optionIndex;
        let encounterId = '';
        let source: 'boss' | 'elite' = 'elite';
        try {
          encounterId = typeof offer.encounterId === 'string' ? offer.encounterId : '';
          source = offer.source === 'boss' ? 'boss' : 'elite';
        } catch {
          encounterId = '';
          source = 'elite';
        }
        if (idx === -1) {
          return {
            ...omitPendingBattleReward(state),
            tick: nextTick,
            lastEvents: [
              {
                type: 'battle_reward_skipped',
                encounterId,
                source,
              },
            ],
          };
        }
        let rawRelicIds: unknown;
        let relicIdsLen = -1;
        let rawChosenId: unknown;
        let offerReadOk = false;
        try {
          rawRelicIds = offer.relicIds;
          if (Array.isArray(rawRelicIds)) {
            relicIdsLen = rawRelicIds.length;
            if (typeof idx === 'number' && Number.isInteger(idx) && idx >= 0 && idx < relicIdsLen) {
              const normalizedIdx = idx === 0 ? 0 : idx;
              rawChosenId = rawRelicIds[normalizedIdx];
              offerReadOk = true;
            }
          }
        } catch {
          offerReadOk = false;
        }
        if (!offerReadOk) {
          return withIgnored(state, nextTick, input, 'invalid_reward_option');
        }
        const normalizedIdx = idx === 0 ? 0 : idx;
        const chosenId = typeof rawChosenId === 'string' ? rawChosenId.trim() : '';
        if (chosenId.length === 0 || isUnsafeCodexKey(chosenId)) {
          return withIgnored(state, nextTick, input, 'invalid_reward_option');
        }
        const acquired = acquireExploreRelic(state, chosenId, content);
        return {
          ...omitPendingBattleReward(state),
          tick: nextTick,
          dungeon: acquired.dungeon,
          party: acquired.party,
          relics: acquired.relics,
          lastEvents: [
            { type: 'reward_chosen', optionIndex: normalizedIdx },
            {
              type: 'battle_reward_claimed',
              encounterId,
              source,
              relicId: chosenId,
            },
          ],
        };
      }
      if (hasPendingShrineOffer(state)) {
        if (state.phase !== 'explore') {
          return withIgnored(state, nextTick, input, 'not_in_explore_phase');
        }
        const offer = state.pendingShrineOffer;
        const idx = input.optionIndex;
        if (idx === -1) {
          return {
            ...omitPendingShrineOffer(state),
            tick: nextTick,
            lastEvents: [{ type: 'reward_chosen', optionIndex: -1 }],
          };
        }
        let shrineId = '';
        let rawRelicIds: unknown;
        let rawChosenId: unknown;
        let offerReadOk = false;
        try {
          shrineId = typeof offer.shrineId === 'string' ? offer.shrineId : '';
          rawRelicIds = offer.relicIds;
          if (
            Array.isArray(rawRelicIds) &&
            typeof idx === 'number' &&
            Number.isInteger(idx) &&
            idx >= 0 &&
            idx < rawRelicIds.length
          ) {
            const normalizedIdx = idx === 0 ? 0 : idx;
            rawChosenId = rawRelicIds[normalizedIdx];
            offerReadOk = true;
          }
        } catch {
          offerReadOk = false;
        }
        if (!offerReadOk) {
          return withIgnored(state, nextTick, input, 'invalid_shrine_offer_index');
        }
        const normalizedIdx = idx === 0 ? 0 : idx;
        const chosenId = typeof rawChosenId === 'string' ? rawChosenId.trim() : '';
        if (chosenId.length === 0 || isUnsafeCodexKey(chosenId)) {
          return withIgnored(state, nextTick, input, 'invalid_shrine_offer_index');
        }
        const acquired = acquireExploreRelic(state, chosenId, content);
        return {
          ...omitPendingShrineOffer(state),
          tick: nextTick,
          dungeon: acquired.dungeon,
          party: acquired.party,
          relics: acquired.relics,
          lastEvents: [
            { type: 'reward_chosen', optionIndex: normalizedIdx },
            {
              type: 'shrine_claimed',
              shrineId,
              pos: acquired.dungeon.playerPos,
            },
          ],
        };
      }
      if (state.phase === 'explore' && hasPendingAltar(state)) {
        return withIgnored(state, nextTick, input, 'altar_choice_pending');
      }
      if (state.phase === 'explore' && hasPendingEliteTrial(state)) {
        return withIgnored(state, nextTick, input, 'pending_elite_trial_choice');
      }
      if (state.battleRewardMode === true) {
        return withIgnored(state, nextTick, input, 'no_pending_battle_reward');
      }
      if (state.phase !== 'reward') {
        return withIgnored(state, nextTick, input, 'not_in_reward_phase');
      }
      return withIgnored(state, nextTick, input, 'reward_module_pending');
    }

    case 'choose_sanctuary': {
      return handleChooseSanctuary(state, input, nextTick);
    }

    case 'choose_vault': {
      return handleChooseVault(state, input, nextTick, content);
    }

    case 'choose_altar': {
      return handleChooseAltar(state, input, nextTick, content);
    }

    case 'choose_elite_trial': {
      return handleChooseEliteTrial(state, input, nextTick, content);
    }

    case 'restart': {
      if (
        input.seed !== undefined &&
        (typeof input.seed !== 'number' || !Number.isFinite(input.seed))
      ) {
        return withIgnored(state, nextTick, input, 'invalid_seed');
      }
      const nextSeed =
        input.seed !== undefined
          ? normalizeSeed(input.seed)
          : nextUint32(state.rngState).value;
      const cursor = createRngCursor(createRngState(nextSeed));

      const restartContentCount =
        content !== undefined && content.species.length >= 2 ? content.species.length : undefined;
      const hasValidRestartCodex = hasValidCodexCore(state.codex);
      const restartSourceCodex: CodexSnapshot | undefined = hasValidRestartCodex
        ? restartContentCount !== undefined &&
          Number.isFinite(state.codex.totalSpeciesCount) &&
          state.codex.totalSpeciesCount > 0 &&
          state.codex.totalSpeciesCount !== restartContentCount
          ? computeCodexSummary(state.codex.entries, restartContentCount)
          : state.codex
        : undefined;
      const carriedCodexBonusBp = resolveCarriedCodexBonusBp(
        restartSourceCodex,
        content?.species.length,
      );
      const difficulty = resolveDifficultyProfile(state.difficultyId, content);
      let rawStartingRelicIds: readonly string[] | undefined;
      try {
        rawStartingRelicIds = state.startingRelicIds;
      } catch {
        rawStartingRelicIds = undefined;
      }
      const startingRelicIds = sanitizeStartingRelicIds(rawStartingRelicIds, content);
      const startingRelics = createStartingRelicInstances(startingRelicIds);
      const startingRelicIdSet = new Set<string>(startingRelicIds);
      const nonStartingActiveRelicIds: string[] = [];
      const priorActiveRelicIds = new Set<string>();
      let rawRestartRelics: unknown;
      try {
        rawRestartRelics = state.relics;
      } catch {
        rawRestartRelics = undefined;
      }
      if (rawRestartRelics != null && typeof rawRestartRelics === 'object') {
        let relicsLen: unknown;
        try {
          if (Array.isArray(rawRestartRelics)) {
            relicsLen = (rawRestartRelics as readonly unknown[]).length;
          }
        } catch {
          relicsLen = -1;
        }
        if (typeof relicsLen === 'number' && Number.isInteger(relicsLen) && relicsLen > 0) {
          const scanLen = relicsLen > MAX_SAFE_RELICS_SCAN ? MAX_SAFE_RELICS_SCAN : relicsLen;
          const arr = rawRestartRelics as readonly unknown[];
          for (let i = 0; i < scanLen; i += 1) {
            let hasOwn = false;
            try {
              hasOwn = Object.prototype.hasOwnProperty.call(arr, i);
            } catch {
              break;
            }
            if (!hasOwn) {
              continue;
            }
            try {
              const r = arr[i] as RelicInstance | null | undefined;
              if (r != null && typeof r === 'object' && r.active === true && typeof r.id === 'string') {
                const trimmed = r.id.trim();
                priorActiveRelicIds.add(trimmed);
                if (trimmed.length > 0 && !startingRelicIdSet.has(trimmed)) {
                  nonStartingActiveRelicIds.push(trimmed);
                }
              }
            } catch {
              continue;
            }
          }
        }
      }

      const sourceMembers: CreatureInstance[] = [];
      let rawRestartMembers: unknown;
      try {
        rawRestartMembers = state.party?.members;
      } catch {
        rawRestartMembers = undefined;
      }
      if (rawRestartMembers != null && typeof rawRestartMembers === 'object') {
        let membersLen: unknown;
        try {
          if (Array.isArray(rawRestartMembers)) {
            membersLen = (rawRestartMembers as readonly unknown[]).length;
          }
        } catch {
          membersLen = -1;
        }
        if (typeof membersLen === 'number' && Number.isInteger(membersLen) && membersLen > 0) {
          const scanLen = membersLen > MAX_SAFE_PARTY_SCAN ? MAX_SAFE_PARTY_SCAN : membersLen;
          const arr = rawRestartMembers as readonly unknown[];
          for (let i = 0; i < scanLen && sourceMembers.length < 3; i += 1) {
            let hasOwn = false;
            try {
              hasOwn = Object.prototype.hasOwnProperty.call(arr, i);
            } catch {
              break;
            }
            if (!hasOwn) {
              continue;
            }
            let candidate: unknown;
            try {
              candidate = arr[i];
            } catch {
              continue;
            }
            const snapMember = snapshotValidRestartMember(candidate);
            if (snapMember !== null) {
              sourceMembers.push(snapMember);
            }
          }
        }
      }
      const rebuiltFromBaseFlags: boolean[] = [];
      const members: CreatureInstance[] =
        sourceMembers.length > 0
          ? sourceMembers.map((member, index) => {
              rebuiltFromBaseFlags.push(isRebuiltFromBaseOnRestart(member, content));
              return resetCreatureForRestart(
                member,
                cursor.nextUint32(),
                index,
                content,
                carriedCodexBonusBp,
                nonStartingActiveRelicIds,
              );
            })
          : (() => {
              rebuiltFromBaseFlags.push(true);
              const validSpeciesIdSet = new Set<string>(
                (content?.species ?? [])
                  .map((sp) => sp.id.trim())
                  .filter((id) => id.length > 0),
              );
              const defaultStarterFallback = (content?.defaultStarterSpeciesIds ?? [])
                .map((id) => id.trim())
                .find((id) => id.length > 0 && validSpeciesIdSet.has(id));
              const canonicalFirstSpecies =
                defaultStarterFallback ??
                [...validSpeciesIdSet].sort(compareCodeUnits)[0] ??
                'starter_echo';
              return [
                createStarterCreature(
                  { speciesId: canonicalFirstSpecies },
                  cursor.nextUint32(),
                  0,
                  content,
                  carriedCodexBonusBp,
                ),
              ];
            })();

      const scaledMembers =
        startingRelicIds.length > 0
          ? members.map((member, idx) => {
              const rebuiltFromBase = rebuiltFromBaseFlags[idx] === true;
              let singleParty: PartyState = {
                members: [member],
                activeIndex: 0,
                maxSize: 3,
              };
              for (const relicId of startingRelicIds) {
                if (!rebuiltFromBase && priorActiveRelicIds.has(relicId)) {
                  continue;
                }
                singleParty = applyRelicPickupMaxHpMod(singleParty, relicId, content);
              }
              return singleParty.members[0] ?? member;
            })
          : members;
      const party = createInitialParty(scaledMembers);
      const restartRelicProfile = computeRelicCombatProfile(
        startingRelics,
        party,
        content,
        state.relicSynergyMode,
      );

      const useFloorTheme = state.floorThemeMode === true;
      const dedupeEncounters = state.dedupeFloorEncounters === true;
      const restartMaxFloors =
        typeof state.maxFloors === 'number' &&
        Number.isInteger(state.maxFloors) &&
        state.maxFloors >= 1
          ? state.maxFloors
          : difficulty.maxFloors ?? DEFAULT_MAX_FLOORS;
      const rawDungeon = generateDungeonFloor(
        cursor,
        buildDungeonConfig(
          1,
          restartMaxFloors,
          content,
          cursor,
          restartRelicProfile.visionRadiusDelta,
          state.sanctuaryMode === true,
          state.vaultMode === true,
          state.trapMode === true,
          useFloorTheme,
          state.altarMode === true,
          state.eliteTrialMode === true,
          state.secretRoomMode === true,
        ),
      );
      const dedupedDungeon = dedupeEncounters
        ? dedupeFloorEncountersOnFloor(rawDungeon, nextSeed, content)
        : rawDungeon;
      const restartThemed = useFloorTheme ? initializeFloorTheme(dedupedDungeon) : null;
      const dungeon = restartThemed !== null ? restartThemed.dungeon : dedupedDungeon;
      const initialFloorHostility = Math.max(
        0,
        difficulty.floorHostilityStart + restartRelicProfile.floorHostilityDelta,
      );

      return {
        version: 1,
        seed: nextSeed,
        tick: nextTick,
        fixedStepMs: FIXED_STEP_MS,
        rngState: cursor.getState(),
        phase: 'explore',
        floor: 1,
        maxFloors: restartMaxFloors,
        floorHostility: initialFloorHostility,
        dungeon,
        party,
        relics: startingRelics,
        codex: cloneCodexWithStarters(restartSourceCodex, members, content?.species.length),
        battle: null,
        stats: createInitialStats(),
        lastEvents: [{ type: 'run_restarted', seed: nextSeed }],
        ...(state.shrineChoiceMode === true ? { shrineChoiceMode: true } : {}),
        ...(state.sanctuaryMode === true ? { sanctuaryMode: true } : {}),
        ...(state.vaultMode === true ? { vaultMode: true } : {}),
        ...(state.altarMode === true ? { altarMode: true } : {}),
        ...(state.eliteTrialMode === true ? { eliteTrialMode: true } : {}),
        ...(state.secretRoomMode === true ? { secretRoomMode: true } : {}),
        ...(state.trapMode === true ? { trapMode: true } : {}),
        ...(restartThemed !== null
          ? { floorThemeMode: true, floorTheme: restartThemed.floorTheme }
          : {}),
        ...(dedupeEncounters ? { dedupeFloorEncounters: true } : {}),
        ...(state.battleRewardMode === true ? { battleRewardMode: true } : {}),
        ...(state.relicSynergyMode === true ? { relicSynergyMode: true } : {}),
        ...(difficulty.id !== DEFAULT_DIFFICULTY_ID ? { difficultyId: difficulty.id } : {}),
        ...(startingRelicIds.length > 0 ? { startingRelicIds } : {}),
      };
    }

    default: {
      const _exhaustive: never = input;
      void _exhaustive;
      return withUnknownInputIgnored(state, nextTick);
    }
  }
}

const MAX_SAFE_FLOOR_THEME_NODES = 64;
const MAX_SAFE_PATROL_LANTERN_ROUTE_LENGTH = 4096;

function defineClonedOwnDataProp(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function cloneRunStateWithOverridesOrNull(
  state: RunState,
  overrides: Readonly<Record<string, unknown>>,
  presnapshotted?: Readonly<Record<string, unknown>>,
  omitKey?: string | ReadonlySet<string>,
): RunState | null {
  const cloned: Record<string, unknown> = {};
  let keys: string[];
  try {
    keys = Object.keys(state as unknown as object);
  } catch {
    return null;
  }
  const isOmitted = (k: string): boolean =>
    omitKey !== undefined && (typeof omitKey === 'string' ? k === omitKey : omitKey.has(k));
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    if (key === undefined || isOmitted(key) || isUnsafeCodexKey(key)) {
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(overrides, key)) {
      defineClonedOwnDataProp(cloned, key, overrides[key]);
      continue;
    }
    if (
      presnapshotted !== undefined &&
      Object.prototype.hasOwnProperty.call(presnapshotted, key)
    ) {
      defineClonedOwnDataProp(cloned, key, presnapshotted[key]);
      continue;
    }
    try {
      const desc = Object.getOwnPropertyDescriptor(state as unknown as object, key);
      if (desc !== undefined && 'value' in desc) {
        defineClonedOwnDataProp(cloned, key, desc.value);
        continue;
      }
      if (key === 'floor') {
        defineClonedOwnDataProp(cloned, 'floor', 1);
        continue;
      }
      if (key === 'maxFloors') {
        defineClonedOwnDataProp(
          cloned,
          'maxFloors',
          resolveSafeFloorForCloneFallback(state as unknown as object, overrides, presnapshotted),
        );
        continue;
      }
      defineClonedOwnDataProp(cloned, key, (state as unknown as Record<string, unknown>)[key]);
    } catch {
      if (key === 'floor') {
        defineClonedOwnDataProp(cloned, 'floor', 1);
      } else if (key === 'maxFloors') {
        defineClonedOwnDataProp(
          cloned,
          'maxFloors',
          resolveSafeFloorForCloneFallback(state as unknown as object, overrides, presnapshotted),
        );
      }
      continue;
    }
  }
  const overrideKeys = Object.keys(overrides);
  for (let i = 0; i < overrideKeys.length; i += 1) {
    const key = overrideKeys[i];
    if (
      key !== undefined &&
      !isUnsafeCodexKey(key) &&
      !Object.prototype.hasOwnProperty.call(cloned, key)
    ) {
      defineClonedOwnDataProp(cloned, key, overrides[key]);
    }
  }
  if (!isOmitted('floor') && !Object.prototype.hasOwnProperty.call(cloned, 'floor')) {
    let floorDesc: PropertyDescriptor | undefined;
    let floorDescFailed = false;
    try {
      floorDesc = Object.getOwnPropertyDescriptor(state, 'floor');
    } catch {
      floorDescFailed = true;
    }
    if (floorDescFailed || floorDesc !== undefined) {
      defineClonedOwnDataProp(
        cloned,
        'floor',
        !floorDescFailed && floorDesc !== undefined && 'value' in floorDesc ? floorDesc.value : 1,
      );
    }
  }
  if (!isOmitted('maxFloors') && !Object.prototype.hasOwnProperty.call(cloned, 'maxFloors')) {
    let maxDesc: PropertyDescriptor | undefined;
    let maxDescFailed = false;
    try {
      maxDesc = Object.getOwnPropertyDescriptor(state, 'maxFloors');
    } catch {
      maxDescFailed = true;
    }
    if (maxDescFailed || maxDesc !== undefined) {
      defineClonedOwnDataProp(
        cloned,
        'maxFloors',
        !maxDescFailed && maxDesc !== undefined && 'value' in maxDesc
          ? maxDesc.value
          : resolveSafeFloorForCloneFallback(state as unknown as object, overrides, presnapshotted),
      );
    }
  }
  return cloned as unknown as RunState;
}

function cloneRunStateWithOverrides(
  state: RunState,
  overrides: Readonly<Record<string, unknown>>,
  presnapshotted?: Readonly<Record<string, unknown>>,
  omitKey?: string,
): RunState {
  return cloneRunStateWithOverridesOrNull(state, overrides, presnapshotted, omitKey) ?? state;
}

function isAlivePlainFloorThemeObject(value: unknown): value is FloorThemeRuntimeState {
  if (value === null || value === undefined || typeof value !== 'object') {
    return false;
  }
  try {
    if (Array.isArray(value)) {
      return false;
    }
    const proto: unknown = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
  } catch {
    return false;
  }
}

function readSafeFloorTheme(state: RunState): FloorThemeRuntimeState | null {
  let raw: unknown;
  try {
    raw = state.floorTheme;
  } catch {
    return null;
  }
  return isAlivePlainFloorThemeObject(raw) ? raw : null;
}

const MAX_SAFE_PARTY_SCAN = 64;
const MAX_SAFE_RELICS_SCAN = 256;

function snapshotBoundedStringArray(value: unknown, maxLen: number): readonly string[] | null {
  if (value == null || typeof value !== 'object') {
    return null;
  }
  let len: unknown;
  try {
    if (!Array.isArray(value)) {
      return null;
    }
    len = (value as readonly unknown[]).length;
  } catch {
    return null;
  }
  if (typeof len !== 'number' || !Number.isInteger(len) || len < 0 || len > maxLen) {
    return null;
  }
  const arr = value as readonly unknown[];
  const out: string[] = [];
  for (let i = 0; i < len; i += 1) {
    let hasOwn = false;
    try {
      hasOwn = Object.prototype.hasOwnProperty.call(arr, i);
    } catch {
      return null;
    }
    if (!hasOwn) {
      return null;
    }
    try {
      const item = arr[i];
      if (typeof item !== 'string') {
        return null;
      }
      out.push(item);
    } catch {
      return null;
    }
  }
  return out;
}

function snapshotValidRestartMember(member: unknown): CreatureInstance | null {
  if (member == null || typeof member !== 'object') {
    return null;
  }
  try {
    if (Array.isArray(member)) {
      return null;
    }
    const c = member as Partial<CreatureInstance>;
    const rawSpeciesId: unknown = c.speciesId;
    if (typeof rawSpeciesId !== 'string') {
      return null;
    }
    const trimmedId = rawSpeciesId.trim();
    if (trimmedId.length === 0 || trimmedId !== rawSpeciesId || isUnsafeCodexKey(trimmedId)) {
      return null;
    }
    const rawMaxHp: unknown = c.maxHp;
    const rawAtk: unknown = c.atk;
    const rawDef: unknown = c.def;
    const rawSpd: unknown = c.spd;
    const rawLevel: unknown = c.level;
    const rawHostility: unknown = c.hostility;
    const rawElement: unknown = c.element;
    const rawClan: unknown = c.clan;
    const rawSkillIds: unknown = c.skillIds;
    const rawAffixes: unknown = c.affixes;
    if (
      !isBoundedRestartInt(rawMaxHp, 1, MAX_RESTART_UNIT_STAT) ||
      !isBoundedRestartInt(rawAtk, 1, MAX_RESTART_UNIT_STAT) ||
      !isBoundedRestartInt(rawDef, 0, MAX_RESTART_UNIT_STAT) ||
      !isBoundedRestartInt(rawSpd, 1, MAX_RESTART_UNIT_STAT) ||
      !isBoundedRestartInt(rawLevel, 1, MAX_RESTART_UNIT_STAT) ||
      !isBoundedRestartInt(rawHostility, 0, MAX_RESTART_UNIT_STAT) ||
      typeof rawElement !== 'string' ||
      !VALID_RESTART_ELEMENTS.has(rawElement) ||
      typeof rawClan !== 'string' ||
      !VALID_RESTART_CLANS.has(rawClan)
    ) {
      return null;
    }
    const safeSkillIds = snapshotBoundedStringArray(rawSkillIds, MAX_SAFE_PARTY_SCAN);
    const safeAffixes = snapshotBoundedStringArray(rawAffixes, MAX_SAFE_PARTY_SCAN);
    if (safeSkillIds === null || safeAffixes === null) {
      return null;
    }
    return {
      uid: '',
      speciesId: trimmedId,
      element: rawElement as CreatureInstance['element'],
      clan: rawClan as CreatureInstance['clan'],
      row: 'front',
      level: rawLevel,
      hp: rawMaxHp,
      maxHp: rawMaxHp,
      shield: 0,
      atk: rawAtk,
      def: rawDef,
      spd: rawSpd,
      charge: 1,
      maxCharge: DEFAULT_MAX_CHARGE,
      weakness: 0,
      hostility: rawHostility,
      skillIds: safeSkillIds,
      affixes: safeAffixes,
      statuses: [],
    };
  } catch {
    return null;
  }
}

function compactRelicList(
  relics: readonly RelicInstance[] | null | undefined,
): readonly RelicInstance[] {
  return compactRelicListSafe(relics);
}

function sanitizeStartingRelicIds(
  rawIds: readonly string[] | undefined,
  content?: ContentPack,
): readonly string[] {
  if (rawIds == null || typeof rawIds !== 'object') {
    return [];
  }
  let rawLen: unknown;
  try {
    if (!Array.isArray(rawIds)) {
      return [];
    }
    rawLen = rawIds.length;
  } catch {
    return [];
  }
  if (typeof rawLen !== 'number' || !Number.isInteger(rawLen) || rawLen <= 0) {
    return [];
  }
  const scanLen = rawLen > MAX_SAFE_RELICS_SCAN ? MAX_SAFE_RELICS_SCAN : rawLen;
  const validIds =
    content !== undefined && Array.isArray(content.relics)
      ? new Set<string>(
          content.relics
            .filter((relic): relic is RelicDef => relic != null && typeof relic.id === 'string')
            .map((relic) => relic.id.trim()),
        )
      : undefined;
  const result: string[] = [];
  for (let i = 0; i < scanLen; i += 1) {
    let hasOwn = false;
    try {
      hasOwn = Object.prototype.hasOwnProperty.call(rawIds, i);
    } catch {
      break;
    }
    if (!hasOwn) {
      continue;
    }
    let raw: unknown;
    try {
      raw = rawIds[i];
    } catch {
      continue;
    }
    if (typeof raw !== 'string') {
      continue;
    }
    const trimmed = raw.trim();
    if (trimmed.length === 0 || isUnsafeCodexKey(trimmed)) {
      continue;
    }
    if (validIds !== undefined && !validIds.has(trimmed)) {
      continue;
    }
    if (result.includes(trimmed)) {
      continue;
    }
    result.push(trimmed);
    if (result.length >= MAX_STARTING_RELICS) {
      break;
    }
  }
  return result;
}

function readSafeExpectedFloorTilesFromDungeon(rawDungeon: unknown): number {
  try {
    if (rawDungeon == null || typeof rawDungeon !== 'object') {
      return 0;
    }
    const d = rawDungeon as DungeonFloor;
    const w = d.width;
    const h = d.height;
    if (
      typeof w === 'number' &&
      typeof h === 'number' &&
      Number.isInteger(w) &&
      Number.isInteger(h) &&
      w > 0 &&
      h > 0 &&
      w * h <= 1_000_000
    ) {
      return w * h;
    }
    return 0;
  } catch {
    return 0;
  }
}

const PARTY_STATE_KEYS = new Set<string>(['members', 'activeIndex', 'maxSize']);
const BELL_ECHO_THEME_KEYS = new Set<string>(['ruleId', 'turn']);

function snapshotFloorThemeValueOnce(
  rawTheme: FloorThemeRuntimeState,
  getDungeonOnce: () => unknown,
): FloorThemeRuntimeState | null {
  if (!isAlivePlainFloorThemeObject(rawTheme)) {
    return null;
  }
  let ruleId: unknown;
  try {
    ruleId = rawTheme.ruleId;
  } catch {
    return null;
  }
  if (!isAlivePlainFloorThemeObject(rawTheme)) {
    return null;
  }
  let rawTurn: unknown;
  try {
    rawTurn = rawTheme.turn;
  } catch {
    return null;
  }
  if (!isAlivePlainFloorThemeObject(rawTheme)) {
    return null;
  }
  const safeTurn = safeFiniteInt(
    typeof rawTurn === 'number' ? rawTurn : undefined,
    0,
    MAX_SAFE_STAT,
  );
  if (ruleId === 'patrol_lantern') {
    const safeLanterns = snapshotSafePatrolLanterns(rawTheme);
    if (!isAlivePlainFloorThemeObject(rawTheme)) {
      return null;
    }
    return markSimOwnedPlainRef<FloorThemeRuntimeState>({
      ruleId: 'patrol_lantern',
      turn: safeTurn,
      ...(safeLanterns !== undefined ? { patrolLanterns: safeLanterns } : {}),
    });
  }
  if (ruleId === 'stele_mist') {
    const safeBraziers = snapshotSafeSteleBraziers(rawTheme);
    if (!isAlivePlainFloorThemeObject(rawTheme)) {
      return null;
    }
    return markSimOwnedPlainRef<FloorThemeRuntimeState>({
      ruleId: 'stele_mist',
      turn: safeTurn,
      ...(safeBraziers !== undefined ? { steleBraziers: safeBraziers } : {}),
    });
  }
  if (ruleId === 'standard_lantern') {
    const safeHearths = snapshotSafeCourtyardHearths(rawTheme);
    if (!isAlivePlainFloorThemeObject(rawTheme)) {
      return null;
    }
    return markSimOwnedPlainRef<FloorThemeRuntimeState>({
      ruleId: 'standard_lantern',
      turn: safeTurn,
      ...(safeHearths !== undefined ? { courtyardHearths: safeHearths } : {}),
    });
  }
  if (ruleId === 'corrode_tide') {
    const expectedTiles = readSafeExpectedFloorTilesFromDungeon(getDungeonOnce());
    const tideSnap =
      expectedTiles > 0 ? readSafeValidCorrodeTide(rawTheme, expectedTiles, 0) : null;
    if (!isAlivePlainFloorThemeObject(rawTheme)) {
      return null;
    }
    return markSimOwnedPlainRef<FloorThemeRuntimeState>({
      ruleId: 'corrode_tide',
      turn: safeTurn,
      ...(tideSnap !== null ? { corrodeTide: tideSnap.tide } : {}),
    });
  }
  if (ruleId === 'bell_echo') {
    if (
      rawTurn === safeTurn &&
      !Object.is(rawTurn, -0) &&
      isIntactSimOwnedPlainObjectShell(rawTheme, BELL_ECHO_THEME_KEYS)
    ) {
      return rawTheme;
    }
    return markSimOwnedPlainRef<FloorThemeRuntimeState>({
      ruleId: 'bell_echo',
      turn: safeTurn,
    });
  }
  // Plain non-throwing floorTheme with corrupted/unknown ruleId (e.g. NaN, null, Date, arbitrary string):
  // normalize to clean hashable 'standard_lantern' preserving safeTurn so advanceFloorThemeStep advances turn cleanly.
  return markSimOwnedPlainRef<FloorThemeRuntimeState>({
    ruleId: 'standard_lantern',
    turn: safeTurn,
  });
}

function isAliveNonThrowingObject(value: unknown): boolean {
  if (value == null || typeof value !== 'object') {
    return false;
  }
  try {
    Object.getPrototypeOf(value);
    Array.isArray(value);
    return true;
  } catch {
    return false;
  }
}

function isAliveNonArrayPlainObject(value: unknown): boolean {
  if (value == null || typeof value !== 'object') {
    return false;
  }
  try {
    Object.getPrototypeOf(value);
    return !Array.isArray(value);
  } catch {
    return false;
  }
}

function buildSafePartyState(
  rawParty: unknown,
  rawMembers: unknown,
  rawActiveIndex: unknown,
  rawMaxSize: unknown,
  partyShellIntact: boolean,
): PartyState {
  const safeActive =
    typeof rawActiveIndex === 'number' && Number.isFinite(rawActiveIndex)
      ? rawActiveIndex === 0
        ? 0
        : rawActiveIndex
      : 0;
  const tracker = { index: safeActive, droppedCount: 0 };
  const safeMembers = sanitizeNonNullCreaturesInPlace(
    rawMembers as readonly CreatureInstance[],
    true,
    true,
    tracker,
  );
  const adjustedActive = safeMembers.length === 0 ? 0 : tracker.index;
  if (
    partyShellIntact &&
    safeMembers === rawMembers &&
    rawActiveIndex === adjustedActive &&
    !Object.is(rawActiveIndex, -0) &&
    rawMaxSize === 3
  ) {
    return rawParty as PartyState;
  }
  const finalMembers =
    tracker.droppedCount > 0 && safeMembers.length > 0
      ? markSimOwnedPlainRef(syncPartyRows(safeMembers, adjustedActive) as CreatureInstance[])
      : safeMembers;
  return markSimOwnedPlainRef<PartyState>({
    members: finalMembers,
    activeIndex: adjustedActive,
    maxSize: 3,
  });
}

function sanitizePartySnapshotAfterSideEffects(rawParty: unknown): PartyState {
  if (rawParty == null || typeof rawParty !== 'object') {
    return markSimOwnedPlainRef<PartyState>({
      members: markSimOwnedPlainRef([]),
      activeIndex: 0,
      maxSize: 3,
    });
  }
  const partyShellIntact = isIntactSimOwnedPlainObjectShell(rawParty, PARTY_STATE_KEYS);
  if (!partyShellIntact) {
    let partyIsPlain = false;
    try {
      if (!Array.isArray(rawParty)) {
        const proto: unknown = Object.getPrototypeOf(rawParty);
        partyIsPlain = proto === Object.prototype || proto === null;
      }
    } catch {
      partyIsPlain = false;
    }
    if (!partyIsPlain) {
      return markSimOwnedPlainRef<PartyState>({
        members: markSimOwnedPlainRef([]),
        activeIndex: 0,
        maxSize: 3,
      });
    }
  }
  let rawMembers: unknown;
  let rawActiveIndex: unknown;
  let rawMaxSize: unknown;
  try {
    rawMembers = (rawParty as PartyState).members;
    rawActiveIndex = (rawParty as PartyState).activeIndex;
    rawMaxSize = (rawParty as PartyState).maxSize;
  } catch {
    return markSimOwnedPlainRef<PartyState>({
      members: markSimOwnedPlainRef([]),
      activeIndex: 0,
      maxSize: 3,
    });
  }
  return buildSafePartyState(rawParty, rawMembers, rawActiveIndex, rawMaxSize, partyShellIntact);
}

function reverifyClonedVolatileRefs(cloned: RunState, checkPartyMembers = false): void {
  const clonedRec = cloned as unknown as Record<string, unknown>;
  if (checkPartyMembers) {
    const clonedParty = clonedRec['party'];
    const nextParty = sanitizePartySnapshotAfterSideEffects(clonedParty);
    if (nextParty !== clonedParty) {
      defineClonedOwnDataProp(clonedRec, 'party', nextParty);
    }
  }
  if (
    clonedRec['battle'] != null &&
    typeof clonedRec['battle'] === 'object' &&
    !isAliveNonThrowingObject(clonedRec['battle'])
  ) {
    defineClonedOwnDataProp(clonedRec, 'battle', null);
  }
  if (
    clonedRec['pendingBattleReward'] != null &&
    typeof clonedRec['pendingBattleReward'] === 'object' &&
    !isAliveNonArrayPlainObject(clonedRec['pendingBattleReward'])
  ) {
    delete clonedRec['pendingBattleReward'];
  }
  if (
    clonedRec['pendingShrineOffer'] != null &&
    typeof clonedRec['pendingShrineOffer'] === 'object' &&
    !isAliveNonArrayPlainObject(clonedRec['pendingShrineOffer'])
  ) {
    delete clonedRec['pendingShrineOffer'];
  }
  if (
    clonedRec['floorTheme'] != null &&
    typeof clonedRec['floorTheme'] === 'object' &&
    !isAlivePlainFloorThemeObject(clonedRec['floorTheme'])
  ) {
    delete clonedRec['floorTheme'];
  }
}

function trySnapshotStepEntryStateOnce(state: RunState): RunState | null {
  // Fast path for verified intact sim-owned shells:
  // isIntactSimOwnedDataShell proves SIM_OWNED_PLAIN_REFS membership (never a Proxy),
  // Object.prototype, 0 symbols, no unsafe keys, and 100% own enumerable data descriptors.
  // Any non-sim-owned battle or non-null pendingBattleReward / pendingShrineOffer falls straight
  // through to the hardened slow path (with full gOPD + Step 4 post-clone re-verification).
  if (
    isIntactSimOwnedDataShell(state) &&
    (state.battle == null || isSimOwnedPlainRef(state.battle)) &&
    state.pendingBattleReward == null &&
    state.pendingShrineOffer == null
  ) {
    const rawTheme = state.floorTheme;
    const isNoTrapTheme =
      rawTheme === undefined ||
      (isIntactSimOwnedPlainObjectShell(rawTheme, BELL_ECHO_THEME_KEYS) &&
        rawTheme.ruleId === 'bell_echo' &&
        typeof rawTheme.turn === 'number' &&
        Number.isSafeInteger(rawTheme.turn) &&
        rawTheme.turn >= 0 &&
        rawTheme.turn <= MAX_SAFE_STAT &&
        !Object.is(rawTheme.turn, -0));

    if (isNoTrapTheme) {
      const rawParty = state.party;
      if (isIntactSimOwnedPlainObjectShell(rawParty, PARTY_STATE_KEYS)) {
        const rawMembers = rawParty.members;
        const rawActiveIndex = rawParty.activeIndex;
        const rawMaxSize = rawParty.maxSize;
        const rawRelics = state.relics;
        if (isSimOwnedPlainRef(rawMembers) && isSimOwnedPlainRef(rawRelics)) {
          const rawBattle = state.battle;
          const rawPbr = state.pendingBattleReward;
          const rawPso = state.pendingShrineOffer;
          const rawThemeTurn = rawTheme !== undefined ? rawTheme.turn : 0;
          const safeRelics = compactRelicList(rawRelics);
          const safeParty =
            safeRelics === rawRelics
              ? buildSafePartyState(rawParty, rawMembers, rawActiveIndex, rawMaxSize, true)
              : sanitizePartySnapshotAfterSideEffects(rawParty);
          if (safeRelics === rawRelics && safeParty === rawParty) {
            return state;
          }
          const dirtyOverrides: Record<string, unknown> = {
            party: safeParty,
            relics: safeRelics,
          };
          const dirtyOmit = new Set<string>();
          if (rawBattle !== undefined) {
            dirtyOverrides['battle'] = rawBattle;
          } else {
            dirtyOmit.add('battle');
          }
          if (rawTheme !== undefined) {
            dirtyOverrides['floorTheme'] = markSimOwnedPlainRef<FloorThemeRuntimeState>({
              ruleId: 'bell_echo',
              turn: rawThemeTurn,
            });
          } else {
            dirtyOmit.add('floorTheme');
          }
          if (rawPbr === null) {
            dirtyOverrides['pendingBattleReward'] = null;
          } else {
            dirtyOmit.add('pendingBattleReward');
          }
          if (rawPso === null) {
            dirtyOverrides['pendingShrineOffer'] = null;
          } else {
            dirtyOmit.add('pendingShrineOffer');
          }
          const cloned = cloneRunStateWithOverridesOrNull(
            state,
            dirtyOverrides,
            undefined,
            dirtyOmit,
          );
          if (cloned === null) {
            return null;
          }
          reverifyClonedVolatileRefs(cloned, true);
          return cloned;
        }
      }
    } else {
      // Themed F1-F4 (or mutated floorTheme) on an intact sim-owned shell:
      // 1. Pre-snapshot top-level own data props BEFORE running rawTheme so rawTheme traps cannot
      //    replace shallow's fields/descriptors.
      // 2. Step 0 (floorTheme) runs FIRST; Step 1 (party) and Step 2 (relics) validate AFTER.
      const rawDungeon = state.dungeon;
      const shallow: Record<string, unknown> = { ...state };
      const safeTheme = isAlivePlainFloorThemeObject(rawTheme)
        ? snapshotFloorThemeValueOnce(rawTheme, () => rawDungeon)
        : null;
      if (safeTheme === null) {
        delete shallow['floorTheme'];
      } else {
        shallow['floorTheme'] = safeTheme;
      }
      const shallowParty = shallow['party'];
      const sanitizedParty = sanitizePartySnapshotAfterSideEffects(shallowParty);
      if (sanitizedParty !== shallowParty) {
        shallow['party'] = sanitizedParty;
      }
      const shallowRelics = shallow['relics'];
      const safeRelics = compactRelicList(
        shallowRelics as readonly RelicInstance[] | null | undefined,
      );
      if (safeRelics !== shallowRelics) {
        shallow['relics'] = safeRelics;
      }
      if (sanitizedParty !== shallowParty || safeRelics !== shallowRelics) {
        reverifyClonedVolatileRefs(shallow as unknown as RunState, true);
      }
      return shallow as unknown as RunState;
    }
  }

  try {
    Object.getPrototypeOf(state);
    if (Array.isArray(state)) {
      return null;
    }
  } catch {
    return null;
  }

  const overrides: Record<string, unknown> = {};
  let needsClone = false;
  let omitFloorTheme = false;
  let floorThemeSnapCaptured = false;
  let floorThemeSnapValue: unknown;
  let dungeonSnapCaptured = false;
  let dungeonSnapValue: unknown;
  const getDungeonOnce = (): unknown => {
    if (!dungeonSnapCaptured) {
      dungeonSnapCaptured = true;
      try {
        const desc = Object.getOwnPropertyDescriptor(state, 'dungeon');
        if (desc !== undefined && desc.enumerable === true) {
          dungeonSnapValue = 'value' in desc ? desc.value : state.dungeon;
        } else {
          dungeonSnapValue = undefined;
        }
      } catch {
        dungeonSnapValue = undefined;
      }
    }
    return dungeonSnapValue;
  };

  // 0. floorTheme single-read + enumerable-descriptor check (always recorded in omit or presnapshotted)
  let themeDesc: PropertyDescriptor | undefined;
  let themeDescFailed = false;
  try {
    themeDesc = Object.getOwnPropertyDescriptor(state, 'floorTheme');
  } catch {
    themeDescFailed = true;
  }
  if (themeDescFailed) {
    omitFloorTheme = true;
    needsClone = true;
  } else if (themeDesc === undefined) {
    omitFloorTheme = true;
  } else {
    const themeIsAccessor = 'get' in themeDesc || 'set' in themeDesc;
    const themeIsNonEnum = themeDesc.enumerable !== true;
    if (!themeIsAccessor) {
      const rawVal = themeDesc.value;
      if (rawVal === undefined) {
        omitFloorTheme = true;
        if (themeIsNonEnum) {
          needsClone = true;
        }
      } else {
        const safeTheme = isAlivePlainFloorThemeObject(rawVal)
          ? snapshotFloorThemeValueOnce(rawVal, getDungeonOnce)
          : null;
        if (safeTheme === null) {
          omitFloorTheme = true;
          needsClone = true;
        } else if (safeTheme !== rawVal || themeIsNonEnum) {
          overrides['floorTheme'] = safeTheme;
          needsClone = true;
        } else {
          floorThemeSnapCaptured = true;
          floorThemeSnapValue = safeTheme;
        }
      }
    } else {
      const rawTheme = readSafeFloorTheme(state);
      const safeTheme =
        rawTheme !== null ? snapshotFloorThemeValueOnce(rawTheme, getDungeonOnce) : null;
      if (safeTheme === null) {
        omitFloorTheme = true;
        needsClone = true;
      } else {
        overrides['floorTheme'] = safeTheme;
        needsClone = true;
      }
    }
  }

  // 1. Party single-read + enumerable-descriptor & bounded materialization check
  let partyDesc: PropertyDescriptor | undefined;
  let partyDescFailed = false;
  try {
    partyDesc = Object.getOwnPropertyDescriptor(state, 'party');
  } catch {
    partyDescFailed = true;
  }
  let rawParty: unknown;
  let partyIsAccessor = false;
  let partyIsNonEnum = true;
  let partyReadFailed = partyDescFailed;
  if (!partyDescFailed && partyDesc !== undefined) {
    partyIsAccessor = 'get' in partyDesc || 'set' in partyDesc;
    partyIsNonEnum = partyDesc.enumerable !== true;
    if (partyIsAccessor) {
      try {
        rawParty = state.party;
      } catch {
        partyReadFailed = true;
      }
    } else {
      rawParty = partyDesc.value;
    }
  }
  if (partyReadFailed || rawParty == null || typeof rawParty !== 'object') {
    overrides['party'] = markSimOwnedPlainRef({
      members: markSimOwnedPlainRef([]),
      activeIndex: 0,
      maxSize: 3,
    });
    needsClone = true;
  } else {
    let partyIsPlain = false;
    try {
      if (!Array.isArray(rawParty)) {
        const proto: unknown = Object.getPrototypeOf(rawParty);
        partyIsPlain = proto === Object.prototype || proto === null;
      }
    } catch {
      partyIsPlain = false;
    }
    if (!partyIsPlain) {
      overrides['party'] = markSimOwnedPlainRef({
        members: markSimOwnedPlainRef([]),
        activeIndex: 0,
        maxSize: 3,
      });
      needsClone = true;
    } else {
      const partyShellIntact =
        !partyIsAccessor && isIntactSimOwnedPlainObjectShell(rawParty, PARTY_STATE_KEYS);
      let rawMembers: unknown;
      let rawActiveIndex: unknown;
      let rawMaxSize: unknown;
      let partyFieldsOk = true;
      try {
        rawMembers = (rawParty as PartyState).members;
        rawActiveIndex = (rawParty as PartyState).activeIndex;
        rawMaxSize = (rawParty as PartyState).maxSize;
      } catch {
        partyFieldsOk = false;
      }
      if (!partyFieldsOk) {
        overrides['party'] = markSimOwnedPlainRef({
          members: markSimOwnedPlainRef([]),
          activeIndex: 0,
          maxSize: 3,
        });
        needsClone = true;
      } else {
        const safeParty = buildSafePartyState(
          rawParty,
          rawMembers,
          rawActiveIndex,
          rawMaxSize,
          partyShellIntact,
        );
        if (safeParty !== rawParty || partyIsNonEnum) {
          overrides['party'] = safeParty;
          needsClone = true;
        }
      }
    }
  }

  // 2. Relics single-read + enumerable-descriptor & bounded materialization check
  let relicsDesc: PropertyDescriptor | undefined;
  let relicsDescFailed = false;
  try {
    relicsDesc = Object.getOwnPropertyDescriptor(state, 'relics');
  } catch {
    relicsDescFailed = true;
  }
  let rawRelics: unknown;
  let relicsIsAccessor = false;
  let relicsIsNonEnum = true;
  let relicsReadFailed = relicsDescFailed;
  if (!relicsDescFailed && relicsDesc !== undefined) {
    relicsIsAccessor = 'get' in relicsDesc || 'set' in relicsDesc;
    relicsIsNonEnum = relicsDesc.enumerable !== true;
    if (relicsIsAccessor) {
      try {
        rawRelics = state.relics;
      } catch {
        relicsReadFailed = true;
      }
    } else {
      rawRelics = relicsDesc.value;
    }
  }
  if (relicsReadFailed) {
    overrides['relics'] = markSimOwnedPlainRef([]);
    needsClone = true;
  } else {
    const safeRelics = compactRelicList(rawRelics as readonly RelicInstance[] | null | undefined);
    if (relicsIsAccessor || relicsIsNonEnum || safeRelics !== rawRelics) {
      overrides['relics'] = safeRelics;
      needsClone = true;
    }
  }

  // 2b. Battle single-read + revoked-Proxy guard (always presnapshotted if cloning, 0 allocs on clean path)
  let battleDesc: PropertyDescriptor | undefined;
  let battleDescFailed = false;
  let battleSnapCaptured = false;
  let battleSnapValue: unknown;
  let omitBattle = false;
  try {
    battleDesc = Object.getOwnPropertyDescriptor(state, 'battle');
  } catch {
    battleDescFailed = true;
  }
  if (battleDescFailed) {
    overrides['battle'] = null;
    needsClone = true;
  } else if (battleDesc === undefined) {
    omitBattle = true;
  } else {
    const battleIsAccessor = 'get' in battleDesc || 'set' in battleDesc;
    let rawBattle: unknown;
    let battleReadFailed = false;
    if (battleIsAccessor) {
      try {
        rawBattle = state.battle;
      } catch {
        battleReadFailed = true;
      }
    } else {
      rawBattle = battleDesc.value;
    }
    if (battleReadFailed) {
      overrides['battle'] = null;
      needsClone = true;
    } else if (rawBattle != null && typeof rawBattle === 'object') {
      if (!isAliveNonThrowingObject(rawBattle)) {
        overrides['battle'] = null;
        needsClone = true;
      } else if (battleIsAccessor || battleDesc.enumerable !== true) {
        overrides['battle'] = rawBattle;
        needsClone = true;
      } else {
        battleSnapCaptured = true;
        battleSnapValue = rawBattle;
      }
    } else if (battleIsAccessor || battleDesc.enumerable !== true) {
      overrides['battle'] = rawBattle;
      needsClone = true;
    } else {
      battleSnapCaptured = true;
      battleSnapValue = rawBattle;
    }
  }

  // 2c. Pending offer objects (pendingBattleReward / pendingShrineOffer) single-read + revoked-Proxy guard
  let omitPendingBattleReward = false;
  let pendingBattleRewardSnapCaptured = false;
  let pendingBattleRewardSnapValue: unknown;
  let pbrDesc: PropertyDescriptor | undefined;
  let pbrDescFailed = false;
  try {
    pbrDesc = Object.getOwnPropertyDescriptor(state, 'pendingBattleReward');
  } catch {
    pbrDescFailed = true;
  }
  if (pbrDescFailed) {
    omitPendingBattleReward = true;
    needsClone = true;
  } else if (pbrDesc === undefined) {
    omitPendingBattleReward = true;
  } else {
    const pbrIsAccessor = 'get' in pbrDesc || 'set' in pbrDesc;
    const pbrIsNonEnum = pbrDesc.enumerable !== true;
    let rawPbr: unknown;
    let pbrReadFailed = false;
    if (pbrIsAccessor) {
      try {
        rawPbr = state.pendingBattleReward;
      } catch {
        pbrReadFailed = true;
      }
    } else {
      rawPbr = pbrDesc.value;
    }
    if (pbrReadFailed || rawPbr === undefined) {
      omitPendingBattleReward = true;
      if (pbrReadFailed || pbrIsAccessor || pbrIsNonEnum) {
        needsClone = true;
      }
    } else if (rawPbr === null) {
      if (pbrIsAccessor || pbrIsNonEnum) {
        overrides['pendingBattleReward'] = null;
        needsClone = true;
      } else {
        pendingBattleRewardSnapCaptured = true;
        pendingBattleRewardSnapValue = null;
      }
    } else if (!isAliveNonArrayPlainObject(rawPbr)) {
      omitPendingBattleReward = true;
      needsClone = true;
    } else if (pbrIsAccessor || pbrIsNonEnum) {
      overrides['pendingBattleReward'] = rawPbr;
      needsClone = true;
    } else {
      pendingBattleRewardSnapCaptured = true;
      pendingBattleRewardSnapValue = rawPbr;
    }
  }

  let omitPendingShrineOffer = false;
  let pendingShrineOfferSnapCaptured = false;
  let pendingShrineOfferSnapValue: unknown;
  let psoDesc: PropertyDescriptor | undefined;
  let psoDescFailed = false;
  try {
    psoDesc = Object.getOwnPropertyDescriptor(state, 'pendingShrineOffer');
  } catch {
    psoDescFailed = true;
  }
  if (psoDescFailed) {
    omitPendingShrineOffer = true;
    needsClone = true;
  } else if (psoDesc === undefined) {
    omitPendingShrineOffer = true;
  } else {
    const psoIsAccessor = 'get' in psoDesc || 'set' in psoDesc;
    const psoIsNonEnum = psoDesc.enumerable !== true;
    let rawPso: unknown;
    let psoReadFailed = false;
    if (psoIsAccessor) {
      try {
        rawPso = state.pendingShrineOffer;
      } catch {
        psoReadFailed = true;
      }
    } else {
      rawPso = psoDesc.value;
    }
    if (psoReadFailed || rawPso === undefined) {
      omitPendingShrineOffer = true;
      if (psoReadFailed || psoIsAccessor || psoIsNonEnum) {
        needsClone = true;
      }
    } else if (rawPso === null) {
      if (psoIsAccessor || psoIsNonEnum) {
        overrides['pendingShrineOffer'] = null;
        needsClone = true;
      } else {
        pendingShrineOfferSnapCaptured = true;
        pendingShrineOfferSnapValue = null;
      }
    } else if (!isAliveNonArrayPlainObject(rawPso)) {
      omitPendingShrineOffer = true;
      needsClone = true;
    } else if (psoIsAccessor || psoIsNonEnum) {
      overrides['pendingShrineOffer'] = rawPso;
      needsClone = true;
    } else {
      pendingShrineOfferSnapCaptured = true;
      pendingShrineOfferSnapValue = rawPso;
    }
  }

  // 3. Slow path always clones because !isIntactSimOwnedDataShell(state) was already established above.
  void needsClone;

  let presnapshotted: Record<string, unknown> | undefined;
  if (
    dungeonSnapCaptured ||
    floorThemeSnapCaptured ||
    battleSnapCaptured ||
    pendingBattleRewardSnapCaptured ||
    pendingShrineOfferSnapCaptured
  ) {
    presnapshotted = {};
    if (dungeonSnapCaptured) {
      presnapshotted['dungeon'] = dungeonSnapValue;
    }
    if (floorThemeSnapCaptured) {
      presnapshotted['floorTheme'] = floorThemeSnapValue;
    }
    if (battleSnapCaptured) {
      presnapshotted['battle'] = battleSnapValue;
    }
    if (pendingBattleRewardSnapCaptured) {
      presnapshotted['pendingBattleReward'] = pendingBattleRewardSnapValue;
    }
    if (pendingShrineOfferSnapCaptured) {
      presnapshotted['pendingShrineOffer'] = pendingShrineOfferSnapValue;
    }
  }

  let omitKeys: string | Set<string> | undefined;
  const omitCount =
    (omitFloorTheme ? 1 : 0) +
    (omitBattle ? 1 : 0) +
    (omitPendingBattleReward ? 1 : 0) +
    (omitPendingShrineOffer ? 1 : 0);
  if (omitCount === 1) {
    omitKeys = omitFloorTheme
      ? 'floorTheme'
      : omitBattle
        ? 'battle'
        : omitPendingBattleReward
          ? 'pendingBattleReward'
          : 'pendingShrineOffer';
  } else if (omitCount > 1) {
    const omitSet = new Set<string>();
    if (omitFloorTheme) omitSet.add('floorTheme');
    if (omitBattle) omitSet.add('battle');
    if (omitPendingBattleReward) omitSet.add('pendingBattleReward');
    if (omitPendingShrineOffer) omitSet.add('pendingShrineOffer');
    omitKeys = omitSet;
  }

  const cloned = cloneRunStateWithOverridesOrNull(state, overrides, presnapshotted, omitKeys);
  if (cloned === null) {
    return null;
  }

  // 4. Post-clone liveness re-verification (guards against sibling getters revoking Proxies mid-clone)
  reverifyClonedVolatileRefs(cloned, true);

  return cloned;
}

function readSafeThemeRuleId(theme: FloorThemeRuntimeState): unknown {
  try {
    return theme.ruleId;
  } catch {
    return undefined;
  }
}

function readSafeThemeTurn(theme: FloorThemeRuntimeState): number | undefined {
  try {
    const raw: unknown = theme.turn;
    return typeof raw === 'number' ? raw : undefined;
  } catch {
    return undefined;
  }
}

function readSafeBoundedThemeArrayWithLength(
  theme: FloorThemeRuntimeState,
  key: 'courtyardHearths' | 'steleBraziers' | 'patrolLanterns',
): { readonly array: readonly unknown[]; readonly length: number } | undefined {
  let raw: unknown;
  try {
    raw = (theme as unknown as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
  if (raw === null || raw === undefined || typeof raw !== 'object') {
    return undefined;
  }
  try {
    if (!Array.isArray(raw)) {
      return undefined;
    }
    const len: unknown = raw.length;
    if (
      typeof len !== 'number' ||
      !Number.isInteger(len) ||
      len < 0 ||
      len > MAX_SAFE_FLOOR_THEME_NODES
    ) {
      return undefined;
    }
    return { array: raw as readonly unknown[], length: len };
  } catch {
    return undefined;
  }
}

function safeBoundedThemeArrayLength(arr: readonly unknown[] | undefined): number {
  if (arr === undefined) {
    return 0;
  }
  try {
    const len: unknown = arr.length;
    return typeof len === 'number' &&
      Number.isInteger(len) &&
      len > 0 &&
      len <= MAX_SAFE_FLOOR_THEME_NODES
      ? len
      : 0;
  } catch {
    return 0;
  }
}

function snapshotSafeSteleBraziers(
  theme: FloorThemeRuntimeState,
): readonly SteleBrazierNode[] | undefined {
  const bounded = readSafeBoundedThemeArrayWithLength(theme, 'steleBraziers');
  if (bounded === undefined) {
    return undefined;
  }
  const { array: rawArr, length: len } = bounded;
  const out: SteleBrazierNode[] = [];
  for (let i = 0; i < len; i += 1) {
    let hasSlot = false;
    try {
      hasSlot = Object.prototype.hasOwnProperty.call(rawArr, i);
    } catch {
      continue;
    }
    if (!hasSlot) {
      continue;
    }
    try {
      const rawNode = rawArr[i];
      if (rawNode === null || rawNode === undefined || typeof rawNode !== 'object') {
        continue;
      }
      if (Array.isArray(rawNode)) {
        continue;
      }
      const rec = rawNode as Record<string, unknown>;
      const id = rec['id'];
      const rawState = rec['state'];
      const rawPos = rec['pos'];
      if (
        typeof id !== 'string' ||
        id.length === 0 ||
        (rawState !== 'unlit' && rawState !== 'lit' && rawState !== 'spent') ||
        rawPos === null ||
        rawPos === undefined ||
        typeof rawPos !== 'object' ||
        Array.isArray(rawPos)
      ) {
        continue;
      }
      const posRec = rawPos as Record<string, unknown>;
      const x = posRec['x'];
      const y = posRec['y'];
      if (
        typeof x !== 'number' ||
        !Number.isInteger(x) ||
        !Number.isSafeInteger(x) ||
        typeof y !== 'number' ||
        !Number.isInteger(y) ||
        !Number.isSafeInteger(y)
      ) {
        continue;
      }
      const rawRoomId = rec['roomId'];
      const rawTurns = rec['turnsRemaining'];
      const rawLightRadius = rec['lightRadius'];
      const rawAlertRadius = rec['alertRadius'];
      const roomId = safeFiniteInt(
        typeof rawRoomId === 'number' ? rawRoomId : undefined,
        0,
        MAX_SAFE_STAT,
      );
      const turnsRemaining =
        rawState === 'lit'
          ? safeFiniteInt(
              typeof rawTurns === 'number' ? rawTurns : undefined,
              0,
              MAX_SAFE_STAT,
            )
          : 0;
      const flooredLight =
        typeof rawLightRadius === 'number' && Number.isFinite(rawLightRadius)
          ? Math.floor(rawLightRadius)
          : -1;
      const lightRadius =
        Number.isSafeInteger(flooredLight) && flooredLight >= 1
          ? Math.min(MAX_SAFE_STAT, flooredLight)
          : STELE_BRAZIER_LIGHT_RADIUS;
      const flooredAlert =
        typeof rawAlertRadius === 'number' && Number.isFinite(rawAlertRadius)
          ? Math.floor(rawAlertRadius)
          : -1;
      const alertRadius =
        Number.isSafeInteger(flooredAlert) && flooredAlert >= 0
          ? flooredAlert === 0
            ? 0
            : Math.min(MAX_SAFE_STAT, flooredAlert)
          : STELE_BRAZIER_ALERT_RADIUS;
      out.push({
        id,
        pos: { x: x === 0 ? 0 : x, y: y === 0 ? 0 : y },
        roomId,
        state: rawState,
        turnsRemaining,
        lightRadius,
        alertRadius,
      });
    } catch {
      continue;
    }
  }
  return out;
}

function snapshotSafePatrolLanterns(
  theme: FloorThemeRuntimeState,
): readonly PatrolLanternNode[] | undefined {
  const bounded = readSafeBoundedThemeArrayWithLength(theme, 'patrolLanterns');
  if (bounded === undefined) {
    return undefined;
  }
  const { array: rawArr, length: len } = bounded;
  const defaultLightRadius = getFloorStructuralProfile(3).patrolLanternLightRadius;
  const out: PatrolLanternNode[] = [];
  for (let i = 0; i < len; i += 1) {
    let hasSlot = false;
    try {
      hasSlot = Object.prototype.hasOwnProperty.call(rawArr, i);
    } catch {
      continue;
    }
    if (!hasSlot) {
      continue;
    }
    try {
      const rawNode = rawArr[i];
      if (rawNode === null || rawNode === undefined || typeof rawNode !== 'object') {
        continue;
      }
      if (Array.isArray(rawNode)) {
        continue;
      }
      const rec = rawNode as Record<string, unknown>;
      const id = rec['id'];
      const rawRoute = rec['route'];
      const rawRouteIndex = rec['routeIndex'];
      const rawLightRadius = rec['lightRadius'];
      if (
        typeof id !== 'string' ||
        id.length === 0 ||
        rawRoute === null ||
        rawRoute === undefined ||
        typeof rawRoute !== 'object' ||
        !Array.isArray(rawRoute)
      ) {
        continue;
      }
      const routeLen: unknown = rawRoute.length;
      if (
        typeof routeLen !== 'number' ||
        !Number.isInteger(routeLen) ||
        routeLen < 1 ||
        routeLen > MAX_SAFE_PATROL_LANTERN_ROUTE_LENGTH
      ) {
        continue;
      }
      const safeRoute: Point[] = [];
      let routeValid = true;
      for (let j = 0; j < routeLen; j += 1) {
        if (!Object.prototype.hasOwnProperty.call(rawRoute, j)) {
          routeValid = false;
          break;
        }
        const rawPt = rawRoute[j];
        if (
          rawPt === null ||
          rawPt === undefined ||
          typeof rawPt !== 'object' ||
          Array.isArray(rawPt)
        ) {
          routeValid = false;
          break;
        }
        const ptRec = rawPt as Record<string, unknown>;
        const x = ptRec['x'];
        const y = ptRec['y'];
        if (
          typeof x !== 'number' ||
          !Number.isInteger(x) ||
          !Number.isSafeInteger(x) ||
          typeof y !== 'number' ||
          !Number.isInteger(y) ||
          !Number.isSafeInteger(y)
        ) {
          routeValid = false;
          break;
        }
        safeRoute.push({ x: x === 0 ? 0 : x, y: y === 0 ? 0 : y });
      }
      if (!routeValid) {
        continue;
      }
      let safeRouteIndex = 0;
      if (typeof rawRouteIndex === 'number' && Number.isFinite(rawRouteIndex)) {
        const flooredIdx = Math.floor(rawRouteIndex);
        if (Number.isSafeInteger(flooredIdx)) {
          const mod = ((flooredIdx % routeLen) + routeLen) % routeLen;
          safeRouteIndex = mod === 0 ? 0 : mod;
        }
      }
      const flooredLight =
        typeof rawLightRadius === 'number' && Number.isFinite(rawLightRadius)
          ? Math.floor(rawLightRadius)
          : -1;
      const lightRadius =
        Number.isSafeInteger(flooredLight) && flooredLight >= 1
          ? Math.min(MAX_SAFE_STAT, flooredLight)
          : defaultLightRadius;
      out.push({
        id,
        route: safeRoute,
        routeIndex: safeRouteIndex,
        lightRadius,
      });
    } catch {
      continue;
    }
  }
  return out;
}

interface SafeCorrodeTideSnapshot {
  readonly tide: CorrodeTideTileState;
  readonly playerTileFlooded: boolean;
}

function readSafeValidCorrodeTide(
  theme: FloorThemeRuntimeState,
  expectedTiles: number,
  playerIdx: number,
): SafeCorrodeTideSnapshot | null {
  let rawTide: unknown;
  try {
    rawTide = theme.corrodeTide;
  } catch {
    return null;
  }
  if (rawTide === null || rawTide === undefined || typeof rawTide !== 'object') {
    return null;
  }
  try {
    if (Array.isArray(rawTide)) {
      return null;
    }
  } catch {
    return null;
  }
  const rec = rawTide as Record<string, unknown>;
  let rawPeriod: unknown;
  let rawTurn: unknown;
  let rawPhase: unknown;
  let rawMask: unknown;
  try {
    rawPeriod = rec['period'];
    rawTurn = rec['turn'];
    rawPhase = rec['phase'];
    rawMask = rec['floodedMask'];
  } catch {
    return null;
  }
  if (
    typeof rawPeriod !== 'number' ||
    !Number.isInteger(rawPeriod) ||
    !Number.isSafeInteger(rawPeriod) ||
    rawPeriod <= 1
  ) {
    return null;
  }
  const maskCheck = inspectSafeCorrodeTideMask(rawMask, expectedTiles, playerIdx);
  if (maskCheck === null) {
    return null;
  }
  const safeTurn = safeFiniteInt(
    typeof rawTurn === 'number' ? rawTurn : undefined,
    0,
    MAX_SAFE_STAT,
  );
  const safePhase: CorrodeTidePhase =
    rawPhase === 'calm' || rawPhase === 'warning' || rawPhase === 'surge'
      ? rawPhase
      : 'calm';
  return {
    tide: {
      period: rawPeriod,
      turn: safeTurn,
      phase: safePhase,
      floodedMask: maskCheck.mask,
    },
    playerTileFlooded: maskCheck.playerTileFlooded,
  };
}

function findSafeSteleBrazierById(
  braziers: readonly SteleBrazierNode[],
  targetId: string,
  targetPos?: Point,
  prevBraziers?: readonly SteleBrazierNode[],
): SteleBrazierNode | undefined {
  const len = safeBoundedThemeArrayLength(braziers);
  let firstLitAtPos: SteleBrazierNode | undefined;
  let firstLitMatch: SteleBrazierNode | undefined;
  for (let i = 0; i < len; i += 1) {
    try {
      const desc = Object.getOwnPropertyDescriptor(braziers, i);
      if (desc === undefined || !('value' in desc)) {
        continue;
      }
      const b = desc.value;
      if (b === null || b === undefined || typeof b !== 'object' || Array.isArray(b)) {
        continue;
      }
      if (readOwnEnumerableDataProp(b, 'id') !== targetId) {
        continue;
      }
      if (readOwnEnumerableDataProp(b, 'state') !== 'lit') {
        continue;
      }
      if (targetPos !== undefined) {
        const rawPos = readOwnEnumerableDataProp(b, 'pos');
        if (
          rawPos !== null &&
          rawPos !== undefined &&
          typeof rawPos === 'object' &&
          !Array.isArray(rawPos) &&
          readOwnEnumerableDataProp(rawPos, 'x') === targetPos.x &&
          readOwnEnumerableDataProp(rawPos, 'y') === targetPos.y
        ) {
          if (prevBraziers !== undefined && i < prevBraziers.length) {
            const prev = prevBraziers[i];
            if (
              prev !== null &&
              prev !== undefined &&
              typeof prev === 'object' &&
              readOwnEnumerableDataProp(prev, 'state') === 'unlit'
            ) {
              return b as SteleBrazierNode;
            }
          }
          if (firstLitAtPos === undefined) {
            firstLitAtPos = b as SteleBrazierNode;
          }
        }
      }
      if (firstLitMatch === undefined) {
        firstLitMatch = b as SteleBrazierNode;
      }
    } catch {
      continue;
    }
  }
  return firstLitAtPos ?? firstLitMatch;
}

function readSafeSteleBrazierPositiveInt(
  node: SteleBrazierNode | undefined,
  key: 'lightRadius' | 'turnsRemaining',
  fallback: number,
  max: number,
): number {
  if (node === undefined) {
    return fallback;
  }
  let raw: unknown;
  try {
    raw = readOwnEnumerableDataProp(node, key);
  } catch {
    return fallback;
  }
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return fallback;
  }
  const floored = Math.floor(raw);
  if (!Number.isSafeInteger(floored) || floored < 1) {
    return fallback;
  }
  return floored > max ? max : floored;
}

function advanceSteleMistThemeStepWithBraziers(
  state: RunState,
  safeBraziers: readonly SteleBrazierNode[] | undefined,
  nextFloor: DungeonFloor,
  nextTurn: number,
): {
  readonly state: RunState;
  readonly dungeon: DungeonFloor;
  readonly events: readonly SimEvent[];
} {
  if (safeBraziers === undefined || safeBraziers.length === 0) {
    return {
      state: cloneRunStateWithOverrides(state, {
        floorTheme: {
          ruleId: 'stele_mist',
          turn: nextTurn,
        },
      }),
      dungeon: nextFloor,
      events: [],
    };
  }

  const tickedBraziers = advanceSteleBraziers(safeBraziers);
  const ignited = igniteSteleBrazier(nextFloor, tickedBraziers, nextFloor.playerPos);
  if (ignited.ignitedId !== undefined) {
    const ignitedNode = findSafeSteleBrazierById(
      ignited.braziers,
      ignited.ignitedId,
      nextFloor.playerPos,
      tickedBraziers,
    );
    const lightRadius = readSafeSteleBrazierPositiveInt(
      ignitedNode,
      'lightRadius',
      STELE_BRAZIER_LIGHT_RADIUS,
      MAX_SAFE_STAT,
    );
    const durationTurns = readSafeSteleBrazierPositiveInt(
      ignitedNode,
      'turnsRemaining',
      STELE_BRAZIER_DURATION_TURNS,
      MAX_SAFE_STAT,
    );
    const igniteEvent: SimEvent = {
      type: 'stele_brazier_ignited',
      brazierId: ignited.ignitedId,
      pos: { x: nextFloor.playerPos.x, y: nextFloor.playerPos.y },
      lightRadius,
      durationTurns,
      alertedEncounterIds: [...ignited.alertedIds],
      floorTurn: nextTurn,
    };
    return {
      state: cloneRunStateWithOverrides(state, {
        floorTheme: {
          ruleId: 'stele_mist',
          turn: nextTurn,
          steleBraziers: ignited.braziers,
        },
      }),
      dungeon: ignited.floor,
      events: [igniteEvent],
    };
  }

  const litFloor = applySteleBrazierVisibility(nextFloor, tickedBraziers);
  return {
    state: cloneRunStateWithOverrides(state, {
      floorTheme: {
        ruleId: 'stele_mist',
        turn: nextTurn,
        steleBraziers: tickedBraziers,
      },
    }),
    dungeon: litFloor,
    events: [],
  };
}

function snapshotSafeCourtyardHearths(
  theme: FloorThemeRuntimeState,
): readonly CourtyardHearthNode[] | undefined {
  const bounded = readSafeBoundedThemeArrayWithLength(theme, 'courtyardHearths');
  if (bounded === undefined) {
    return undefined;
  }
  const { array: rawArr, length: len } = bounded;
  const out: CourtyardHearthNode[] = [];
  for (let i = 0; i < len; i += 1) {
    let hasSlot = false;
    try {
      hasSlot = Object.prototype.hasOwnProperty.call(rawArr, i);
    } catch {
      continue;
    }
    if (!hasSlot) {
      continue;
    }
    try {
      const rawNode = rawArr[i];
      if (rawNode === null || rawNode === undefined || typeof rawNode !== 'object') {
        continue;
      }
      if (Array.isArray(rawNode)) {
        continue;
      }
      const rec = rawNode as Record<string, unknown>;
      const id = rec['id'];
      const rawState = rec['state'];
      const rawPos = rec['pos'];
      if (
        typeof id !== 'string' ||
        id.length === 0 ||
        (rawState !== 'dim' && rawState !== 'kindled' && rawState !== 'embers') ||
        rawPos === null ||
        rawPos === undefined ||
        typeof rawPos !== 'object' ||
        Array.isArray(rawPos)
      ) {
        continue;
      }
      const posRec = rawPos as Record<string, unknown>;
      const x = posRec['x'];
      const y = posRec['y'];
      if (
        typeof x !== 'number' ||
        !Number.isInteger(x) ||
        !Number.isSafeInteger(x) ||
        typeof y !== 'number' ||
        !Number.isInteger(y) ||
        !Number.isSafeInteger(y)
      ) {
        continue;
      }
      const rawRoomId = rec['roomId'];
      const rawTurns = rec['turnsRemaining'];
      const rawKindledRadius = rec['kindledRadius'];
      const rawEmberRadius = rec['emberRadius'];
      const roomId = safeFiniteInt(
        typeof rawRoomId === 'number' ? rawRoomId : undefined,
        0,
        MAX_SAFE_STAT,
      );
      const turnsRemaining =
        rawState === 'kindled'
          ? safeFiniteInt(
              typeof rawTurns === 'number' ? rawTurns : undefined,
              0,
              MAX_SAFE_STAT,
            )
          : 0;
      const flooredKindled =
        typeof rawKindledRadius === 'number' && Number.isFinite(rawKindledRadius)
          ? Math.floor(rawKindledRadius)
          : -1;
      const kindledRadius =
        Number.isSafeInteger(flooredKindled) && flooredKindled >= 1
          ? Math.min(MAX_SAFE_STAT, flooredKindled)
          : COURTYARD_HEARTH_KINDLED_RADIUS;
      const flooredEmber =
        typeof rawEmberRadius === 'number' && Number.isFinite(rawEmberRadius)
          ? Math.floor(rawEmberRadius)
          : -1;
      const emberRadius =
        Number.isSafeInteger(flooredEmber) && flooredEmber >= 1
          ? Math.min(MAX_SAFE_STAT, flooredEmber)
          : COURTYARD_HEARTH_EMBER_RADIUS;
      out.push({
        id,
        pos: { x: x === 0 ? 0 : x, y: y === 0 ? 0 : y },
        roomId,
        state: rawState,
        turnsRemaining,
        kindledRadius,
        emberRadius,
      });
    } catch {
      continue;
    }
  }
  return out;
}

function applyFloorThemeExploreVisibility(
  dungeon: DungeonFloor,
  floorTheme: FloorThemeRuntimeState,
): DungeonFloor {
  const ruleId = readSafeThemeRuleId(floorTheme);
  if (ruleId === 'stele_mist') {
    const braziers = snapshotSafeSteleBraziers(floorTheme);
    if (braziers !== undefined && braziers.length > 0) {
      return applySteleBrazierVisibility(dungeon, braziers);
    }
    return dungeon;
  }
  if (ruleId === 'standard_lantern') {
    const hearths = snapshotSafeCourtyardHearths(floorTheme);
    if (hearths !== undefined && hearths.length > 0) {
      return applyCourtyardHearthVisibility(dungeon, hearths);
    }
  }
  return dungeon;
}

function applyResizedFloorThemeVisibility(
  resizedFloor: DungeonFloor,
  floorThemeMode: boolean,
  floorTheme: FloorThemeRuntimeState | null,
): DungeonFloor {
  if (floorThemeMode && floorTheme !== null) {
    const ruleId = readSafeThemeRuleId(floorTheme);
    if (ruleId === 'patrol_lantern') {
      const lanterns = snapshotSafePatrolLanterns(floorTheme);
      if (lanterns !== undefined) {
        return applyPatrolLanternVisibility(resizedFloor, lanterns);
      }
    } else if (ruleId === 'stele_mist') {
      const braziers = snapshotSafeSteleBraziers(floorTheme);
      if (braziers !== undefined) {
        return applySteleBrazierVisibility(resizedFloor, braziers);
      }
    } else if (ruleId === 'standard_lantern') {
      const hearths = snapshotSafeCourtyardHearths(floorTheme);
      if (hearths !== undefined && hearths.length > 0) {
        return applyCourtyardHearthVisibility(resizedFloor, hearths);
      }
    }
  }
  return updateFloorVisibility(resizedFloor);
}

function initializeStandardLanternTheme(
  dungeon: DungeonFloor,
): {
  readonly dungeon: DungeonFloor;
  readonly floorTheme: FloorThemeRuntimeState;
} {
  const courtyardHearths = createCourtyardHearths(dungeon);
  const litDungeon = applyCourtyardHearthVisibility(dungeon, courtyardHearths);
  return {
    dungeon: litDungeon,
    floorTheme: {
      ruleId: 'standard_lantern',
      turn: 0,
      ...(courtyardHearths.length > 0 ? { courtyardHearths } : {}),
    },
  };
}

function findSafeKindledHearthById(
  hearths: readonly CourtyardHearthNode[],
  targetId: string,
): CourtyardHearthNode | undefined {
  for (let i = 0; i < hearths.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(hearths, i)) {
      continue;
    }
    try {
      const h = hearths[i];
      if (h != null && typeof h === 'object' && readOwnEnumerableDataProp(h, 'id') === targetId) {
        return h;
      }
    } catch {
      continue;
    }
  }
  return undefined;
}

function advanceStandardLanternThemeStepWithHearths(
  state: RunState,
  rawHearths: readonly CourtyardHearthNode[] | undefined,
  nextFloor: DungeonFloor,
  nextTurn: number,
): {
  readonly state: RunState;
  readonly dungeon: DungeonFloor;
  readonly events: readonly SimEvent[];
} {
  if (rawHearths === undefined || rawHearths.length === 0) {
    return {
      state: cloneRunStateWithOverrides(state, {
        floorTheme: {
          ruleId: 'standard_lantern',
          turn: nextTurn,
        },
      }),
      dungeon: nextFloor,
      events: [],
    };
  }

  const tickedHearths = advanceCourtyardHearths(rawHearths);
  const kindled = kindleCourtyardHearth(nextFloor, tickedHearths, nextFloor.playerPos);
  if (kindled.kindledId !== undefined) {
    const kindledNode = findSafeKindledHearthById(kindled.hearths, kindled.kindledId);
    const kindledRadius =
      kindledNode !== undefined &&
      typeof kindledNode.kindledRadius === 'number' &&
      Number.isFinite(kindledNode.kindledRadius)
        ? kindledNode.kindledRadius
        : COURTYARD_HEARTH_KINDLED_RADIUS;
    const emberRadius =
      kindledNode !== undefined &&
      typeof kindledNode.emberRadius === 'number' &&
      Number.isFinite(kindledNode.emberRadius)
        ? kindledNode.emberRadius
        : COURTYARD_HEARTH_EMBER_RADIUS;
    const durationTurns =
      kindledNode !== undefined &&
      typeof kindledNode.turnsRemaining === 'number' &&
      Number.isFinite(kindledNode.turnsRemaining)
        ? kindledNode.turnsRemaining
        : COURTYARD_HEARTH_KINDLED_TURNS;
    const kindleEvent: SimEvent = {
      type: 'courtyard_hearth_kindled',
      hearthId: kindled.kindledId,
      pos: { x: nextFloor.playerPos.x, y: nextFloor.playerPos.y },
      kindledRadius,
      emberRadius,
      durationTurns,
      ...(kindled.bankedId !== undefined ? { bankedHearthId: kindled.bankedId } : {}),
      newlyRevealedTiles: kindled.newlyRevealedTiles,
      revealedCrackedWallIds: [...kindled.revealedCrackedWallIds],
      floorTurn: nextTurn,
    };
    return {
      state: cloneRunStateWithOverrides(state, {
        floorTheme: {
          ruleId: 'standard_lantern',
          turn: nextTurn,
          courtyardHearths: kindled.hearths,
        },
      }),
      dungeon: kindled.floor,
      events: [kindleEvent],
    };
  }

  const litFloor = applyCourtyardHearthVisibility(nextFloor, tickedHearths);
  return {
    state: cloneRunStateWithOverrides(state, {
      floorTheme: {
        ruleId: 'standard_lantern',
        turn: nextTurn,
        courtyardHearths: tickedHearths,
      },
    }),
    dungeon: litFloor,
    events: [],
  };
}

function advanceStandardLanternThemeStep(
  state: RunState,
  currentTheme: FloorThemeRuntimeState,
  nextFloor: DungeonFloor,
  nextTurn: number,
): {
  readonly state: RunState;
  readonly dungeon: DungeonFloor;
  readonly events: readonly SimEvent[];
} {
  const safeHearths = snapshotSafeCourtyardHearths(currentTheme);
  return advanceStandardLanternThemeStepWithHearths(state, safeHearths, nextFloor, nextTurn);
}

export function stateHash(state: RunState): string {
  return computeStateHash(state);
}
