import {
  advanceBossTurnEnd,
  applyBossPhaseTransitionIfNeeded,
  clampBossHpToNextThreshold, getBossHpFloor,
  clearBossChargeIfDefeated,
  evaluateBossChargeInterrupt, getBossArchetypeSpec,
  isBossPhaseLockedForPact, isBossReleasingUltimateThisTurn,
  resolveBossUltimateExecution,
} from '../boss';
import { applyCourtyardHearthVisibility, applyPatrolLanternVisibility, applySteleBrazierVisibility, computeFloorVisionRadius, COURTYARD_HEARTH_EMBER_RADIUS, COURTYARD_HEARTH_KINDLED_RADIUS, getFloorStructuralProfile, markEliteTrialResolved, markEncounterResolved, STELE_BRAZIER_ALERT_RADIUS, STELE_BRAZIER_LIGHT_RADIUS, updateFloorVisibility, type CourtyardHearthNode, type PatrolLanternNode, type SteleBrazierNode } from '../dungeon';
import { createRngCursor, nextUint32 } from '../rng';
import type {
  AffixDef, BattleRow,
  BattleState, BossBattleState,
  Clan, CodexEntry,
  CodexSnapshot, ContentPack,
  CreatureInstance, DungeonFloor, Element, EliteTrialKind, EliteTrialRewardKind,
  EncounterNode, EnemyIntent,
  FloorEncounterEnemySlot, FloorThemeRuntimeState, Input,
  PactConditionDef, PactFactors,
  PartyState, RelicDef,
  RelicInstance, RngState,
  RunState, SimEvent,
  SimSkillEffect,
  SkillCost,
  SkillEffectKind,
  SkillTarget,
  SkillTrigger,
} from '../types';
import { BP_UNIT, computeIntegerSkillDamage, type DamageCalculation } from './damage';
import { FRONT_ROW_DAMAGE_BP } from './wuxing';
import {
  countDetonatedStacksForCost,
  dischargePendingEcho,
  executeStructuredSkillEffects,
  resolveRowTargetIndices, type BossHpFloor,
} from './effects';
import {
  triggerHitAndBreakPassives,
  triggerUnitPassives,
  type PassiveExecutionState,
} from './passives';
import {
  adjustSkillHpCostByRelics,
  applyActiveRelicMaxHpMods, applyRelicPickupMaxHpMod,
  applyPlayerOnHitRelicAndAffixHooks,
  computeRelicCombatProfile,
  consumeRelicStatusBonus,
  markOnceKeysConsumed,
  resolveAttackerRelicModifiers,
  rollDeterministicAffixes,
  serializeTriggeredOnceKeys, applyEnemyHostilityDelta, initHostilityReliefByUid, serializeHostilityReliefByUid,
} from './relics';
import {
  STATUS_CHARGE_LOCK,
  STATUS_CORRODE,
  STATUS_EMBER,
  STATUS_VULNERABLE,
  STATUS_WEAKNESS,
  applyCorrodeEndOfTurn,
  clearBattleStatuses, compactRelicListSafe, compactSparseEnemies, compactSparseParty, hasLivingPartyMemberSafe, markSimOwnedPlainRef, resolveSafeFloorForCloneFallback, sanitizeBattleEnemiesState, sanitizeNonNullCreaturesInPlace,
  decayTransientStatuses,
  effectiveUnitSpd,
  getStatusStacks,
  setStatusStacks,
} from './statuses';

export type { DamageCalculation } from './damage';

export const DEFAULT_MAX_CHARGE = 4;
export const DEFAULT_MAX_PACT_ATTEMPTS = 3;
export const MAX_WEAKNESS_STACKS = 5;

const DEFAULT_SKILL_ID = 'basic_strike';
const PROBE_WEAKNESS_SKILL_ID = 'probe_weakness';
const DEFAULT_SKILL_POWER = 100;
const PROBE_WEAKNESS_POWER = 65;
const DEFAULT_BASE_PACT_BP = 2500;
const WEAKNESS_PACT_BP = 800;
const SAME_CLAN_PACT_BP = 800;
const HOSTILITY_PENALTY_BP = 50;
const MIN_PACT_BP = 500;
const MAX_PACT_BP = 9500;
const STRIP_SHIELD_MULT_BP = 15000;
const POST_BATTLE_HEAL_BP = 1000;
const ENEMY_FLOOR_HP_STEP_BP = 700;
const ENEMY_FLOOR_ATK_STEP_BP = 600;
const ENEMY_FLOOR_DEF_STEP_BP = 400;
const ENEMY_ELITE_HP_BP = 10800;
const ENEMY_ELITE_ATK_BP = 10500;
const ENEMY_ELITE_DEF_BP = 10400;
const ENEMY_BOSS_HP_BP = 12800;
const ENEMY_BOSS_ATK_BP = 11200;
const ENEMY_BOSS_DEF_BP = 10800;
const ENEMY_ELITE_SHIELD_STEP = 3;
const ENEMY_BOSS_LATE_SHIELD_STEP = 6;
const DUO_FRONT_HP_BP = 5100;
const DUO_FRONT_ATK_BP = 5100;
const DUO_FRONT_DEF_BP = 5800;
const DUO_FRONT_SHIELD_BP = 5500;
const DUO_BACK_HP_BP = 4300;
const DUO_BACK_ATK_BP = 4300;
const DUO_BACK_DEF_BP = 4800;
const DUO_BACK_SHIELD_BP = 3500;
const MAX_ENEMY_SCALE_FLOOR_DELTA = 20;
const PACT_FAIL_ENEMY_HOSTILITY_DELTA = 15;
const PACT_FAIL_FLOOR_HOSTILITY_DELTA = 5;
const PACT_FAIL_ATK_MULT_BP = 12500;
const PACT_FAIL_DEF_MULT_BP = 11500;
const RECRUIT_FLOOR_GROWTH_MAX_HP = 3;
const RECRUIT_FLOOR_GROWTH_ATK = 1;
const RECRUIT_FLOOR_GROWTH_DEF = 1;
const MAX_SAFE_RECRUIT_STAT = 1000000;
const MIN_RECRUIT_STAT_BP = -9999;
const MAX_RECRUIT_STAT_BP = 100000;

const ELEMENTS: readonly Element[] = ['metal', 'wood', 'water', 'fire', 'earth'];
const CLANS: readonly Clan[] = ['corrode', 'seal', 'echo', 'ember'];

export interface FallbackSpeciesProfile {
  readonly element: Element;
  readonly clan: Clan;
}

const FALLBACK_SPECIES_PROFILE: Readonly<Record<string, FallbackSpeciesProfile>> = {
  starter_echo: { element: 'water', clan: 'echo' },
  starter_corrode: { element: 'wood', clan: 'corrode' },
  starter_ember: { element: 'fire', clan: 'ember' },
  starter_seal: { element: 'earth', clan: 'seal' },
  wild_corrode_01: { element: 'wood', clan: 'corrode' },
  wild_seal_01: { element: 'earth', clan: 'seal' },
  wild_echo_01: { element: 'water', clan: 'echo' },
  wild_ember_01: { element: 'fire', clan: 'ember' },
  boss_ruin_warden: { element: 'metal', clan: 'seal' },
};

export function resolveFallbackSpeciesProfile(
  speciesId: string,
): FallbackSpeciesProfile | undefined {
  return Object.prototype.hasOwnProperty.call(FALLBACK_SPECIES_PROFILE, speciesId)
    ? FALLBACK_SPECIES_PROFILE[speciesId]
    : undefined;
}

function resolveEnemyTargetRow(turn: number): BattleRow | 'all' {
  return turn % 2 === 0 ? 'all' : 'front';
}

interface SkillSpec {
  readonly skillId: string;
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
  readonly weaknessStacks: number;
  readonly effects?: readonly SimSkillEffect[];
}

interface DamageApplication {
  readonly updatedTarget: CreatureInstance;
  readonly blockedByShield: number;
  readonly hpDamage: number;
  readonly shieldBroken: boolean;
  readonly fainted: boolean;
}

function clampInt(value: number, min: number, max: number, fallback = min): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    const fb = fallback < min ? min : fallback > max ? max : fallback;
    return fb === 0 ? 0 : fb;
  }
  const floored = Math.floor(value);
  const clamped = floored < min ? min : floored > max ? max : floored;
  return clamped === 0 ? 0 : clamped;
}

function cloneBondCondition(condition: PactConditionDef): PactConditionDef {
  if (condition.value !== undefined && Number.isFinite(condition.value)) {
    return { kind: condition.kind, value: Math.floor(condition.value) };
  }
  return { kind: condition.kind };
}

function hashSpeciesId(speciesId: string): number {
  let acc = 0;
  for (let i = 0; i < speciesId.length; i += 1) {
    acc = (Math.imul(acc, 31) + speciesId.charCodeAt(i)) >>> 0;
  }
  return acc;
}

function ignoreAction(state: RunState, nextTick: number, input: Input, reason: string): RunState {
  return cloneCombatRunStateWithOverrides(
    state, {
      tick: nextTick,
      lastEvents: [{ type: 'action_ignored', inputType: input.type, reason }],
    });
}

export function syncPartyRows(
  members: readonly CreatureInstance[],
  activeIndex: number,
): readonly CreatureInstance[] {
  // Delegated to bounded safe helper (guards revoked Proxies, throwing getters, and 1e7 sparse arrays)
  return syncPartyRowsSafe(
    members,
    activeIndex,
  );
}

export function syncEnemyRows(
  enemies: readonly CreatureInstance[],
): readonly CreatureInstance[] {
  // Delegated to bounded safe helper (guards revoked Proxies, throwing getters, and 1e7 sparse arrays;
  // preserves reference identity on valid bounded arrays with an active front-row living enemy)
  return syncEnemyRowsSafe(
    enemies,
  );
}





export function calculateAttackDamage(
  attackerAtk: number,
  skillPower: number,
  attackElement: Element,
  defenderDef: number,
  defenderElement: Element,
  defenderRow: BattleRow,
  offenseBp = BP_UNIT,
  defenseBp = BP_UNIT,
): DamageCalculation {
  return computeIntegerSkillDamage({
    attackerAtk,
    skillPower,
    attackElement,
    defenderDef,
    defenderElement,
    defenderRow,
    offenseBp,
    defenseBp,
  });
}

function applyDamageToUnit(
  target: CreatureInstance,
  totalDamage: number,
  stripShield = false, bossHpFloor?: BossHpFloor,
): DamageApplication {
  const minHp = bossHpFloor !== undefined && target.uid === bossHpFloor.uid && target.hp > 0
    ? Math.min(target.hp, bossHpFloor.minHp) : 0;
  const maxHpDamage = Math.max(0, target.hp - minHp);
  if (stripShield && target.shield > 0) {
    const shieldBreakPower = Math.max(
      1,
      Math.floor((totalDamage * STRIP_SHIELD_MULT_BP) / 10000),
    );
    if (shieldBreakPower <= target.shield) {
      const nextShield = target.shield - shieldBreakPower;
      return {
        updatedTarget: { ...target, shield: nextShield },
        blockedByShield: shieldBreakPower,
        hpDamage: 0,
        shieldBroken: nextShield === 0,
        fainted: false,
      };
    }
    const remainingShieldPower = shieldBreakPower - target.shield;
    const overflowDamage = Math.floor((remainingShieldPower * 10000) / STRIP_SHIELD_MULT_BP);
    const hpDamage = Math.min(maxHpDamage, Math.max(0, overflowDamage));
    const nextHp = target.hp - hpDamage;
    return {
      updatedTarget: {
        ...target,
        shield: 0,
        hp: nextHp,
      },
      blockedByShield: target.shield,
      hpDamage,
      shieldBroken: true,
      fainted: target.hp > 0 && nextHp === 0,
    };
  }

  const blockedByShield = Math.min(target.shield, totalDamage);
  const nextShield = target.shield - blockedByShield;
  const hpDamage = Math.min(maxHpDamage, totalDamage - blockedByShield);
  const nextHp = target.hp - hpDamage;
  return {
    updatedTarget: {
      ...target,
      shield: nextShield,
      hp: nextHp,
    },
    blockedByShield,
    hpDamage,
    shieldBroken: target.shield > 0 && nextShield === 0,
    fainted: target.hp > 0 && nextHp === 0,
  };
}

function sanitizeSkillCost(cost: SkillCost | undefined): SkillCost {
  if (cost === undefined) {
    return { type: 'none', amount: 0 };
  }
  const amount =
    Number.isFinite(cost.amount) && cost.amount > 0 ? Math.floor(cost.amount) : 0;
  return {
    type: cost.type,
    amount,
    ...(cost.statusId !== undefined ? { statusId: cost.statusId } : {}),
    ...(cost.from !== undefined ? { from: cost.from } : {}),
  };
}

function usesRealStackCost(cost: SkillCost): boolean {
  return (
    cost.type === 'stacks' &&
    cost.from !== undefined &&
    cost.statusId !== undefined &&
    cost.amount > 0
  );
}

function hasRequiredStacks(
  actor: CreatureInstance,
  primaryTarget: CreatureInstance | undefined,
  cost: SkillCost,
): boolean {
  if (!usesRealStackCost(cost) || cost.statusId === undefined) {
    return true;
  }
  const holder = cost.from === 'self' ? actor : primaryTarget;
  if (holder === undefined || holder.hp <= 0) {
    return false;
  }
  return getStatusStacks(holder, cost.statusId) >= cost.amount;
}

function stacksConsumedByDetonate(spec: SkillSpec): boolean {
  if (!usesRealStackCost(spec.cost) || !Array.isArray(spec.effects)) {
    return false;
  }
  return spec.effects.some(
    (eff) =>
      eff != null && typeof eff === 'object' && eff.kind === 'detonate_status' &&
      eff.statusId === spec.cost.statusId &&
      eff.from === spec.cost.from,
  );
}

function resolveSkillChargeGain(spec: SkillSpec): number {
  if (spec.chargeGain !== undefined) {
    return Number.isFinite(spec.chargeGain) && spec.chargeGain > 0
      ? Math.floor(spec.chargeGain)
      : 0;
  }
  return spec.cost.type === 'none' ? 1 : 0;
}

function applyPostCastChargeGain(actor: CreatureInstance, spec: SkillSpec): CreatureInstance {
  if (actor.hp <= 0) {
    return actor;
  }
  const gain = resolveSkillChargeGain(spec);
  if (gain <= 0 || getStatusStacks(actor, STATUS_CHARGE_LOCK) > 0) {
    return actor;
  }
  const nextCharge = Math.min(actor.maxCharge, actor.charge + gain);
  return nextCharge === actor.charge ? actor : { ...actor, charge: nextCharge };
}

function resolveSkillSpecById(
  actor: CreatureInstance,
  skillId: string,
  content?: ContentPack,
): SkillSpec {
  const skillDef = content?.skills.find((s) => s.id === skillId);
  const trigger: SkillTrigger = skillDef?.trigger ?? 'active';
  const target: SkillTarget = skillDef?.target ?? 'enemy_active';
  const effect: SkillEffectKind = skillDef?.effect ?? 'damage';
  const isNonDamageEffect =
    effect === 'shield' ||
    effect === 'heal' ||
    effect === 'apply_weakness' ||
    effect === 'apply_status';
  const power = isNonDamageEffect
    ? skillDef !== undefined && Number.isFinite(skillDef.power) && skillDef.power >= 0
      ? Math.floor(skillDef.power)
      : 0
    : skillDef !== undefined && Number.isFinite(skillDef.power) && skillDef.power > 0
      ? Math.floor(skillDef.power)
      : DEFAULT_SKILL_POWER;
  let weaknessStacks = 0;
  if (skillDef !== undefined) {
    if (
      skillDef.weaknessStacks !== undefined &&
      Number.isFinite(skillDef.weaknessStacks) &&
      skillDef.weaknessStacks > 0
    ) {
      weaknessStacks = Math.floor(skillDef.weaknessStacks);
    } else if (skillDef.effect === 'apply_weakness') {
      weaknessStacks = 1;
    }
  }
  const basePower =
    skillDef?.basePower !== undefined &&
    Number.isFinite(skillDef.basePower) &&
    skillDef.basePower > 0
      ? Math.floor(skillDef.basePower)
      : undefined;
  const chargeGain =
    skillDef?.chargeGain !== undefined &&
    Number.isFinite(skillDef.chargeGain) &&
    skillDef.chargeGain >= 0
      ? Math.floor(skillDef.chargeGain)
      : undefined;
  return {
    skillId,
    element: skillDef?.element ?? actor.element,
    ...(skillDef?.clan !== undefined ? { clan: skillDef.clan } : {}),
    trigger,
    target,
    ...(skillDef?.rowTarget !== undefined ? { rowTarget: skillDef.rowTarget } : {}),
    effect,
    power,
    ...(basePower !== undefined ? { basePower } : {}),
    ...(chargeGain !== undefined ? { chargeGain } : {}),
    cost: sanitizeSkillCost(skillDef?.cost),
    weaknessStacks,
    ...(Array.isArray(skillDef?.effects) && skillDef.effects.length > 0
      ? { effects: skillDef.effects }
      : {}),
  };
}

function resolveSkillSpec(
  actor: CreatureInstance,
  skillIndex: number,
  content?: ContentPack,
): SkillSpec | null {
  if (!Number.isInteger(skillIndex) || skillIndex < 0) {
    return null;
  }
  if (!Array.isArray(actor.skillIds) || actor.skillIds.length === 0) {
    if (skillIndex === 0) {
      return {
        skillId: DEFAULT_SKILL_ID,
        element: actor.element,
        trigger: 'active',
        target: 'enemy_active',
        effect: 'damage',
        power: DEFAULT_SKILL_POWER,
        cost: { type: 'none', amount: 0 },
        weaknessStacks: 0,
      };
    }
    if (skillIndex === 1) {
      return {
        skillId: PROBE_WEAKNESS_SKILL_ID,
        element: actor.element,
        trigger: 'active',
        target: 'enemy_active',
        effect: 'damage',
        power: PROBE_WEAKNESS_POWER,
        cost: { type: 'none', amount: 0 },
        weaknessStacks: 1,
      };
    }
    return null;
  }
  if (skillIndex >= actor.skillIds.length) {
    return null;
  }
  return resolveSkillSpecById(actor, actor.skillIds[skillIndex] ?? DEFAULT_SKILL_ID, content);
}

function computeSkillHpCost(
  actor: CreatureInstance,
  cost: SkillCost,
  selfHpCostDeltaBp = 0,
): number {
  if (cost.type !== 'hp_pct' || !Number.isFinite(actor.maxHp) || actor.maxHp <= 0) {
    return 0;
  }
  const hpCostBp = clampInt(cost.amount, 0, 10000, 0);
  if (hpCostBp <= 0) {
    return 0;
  }
  const safeMaxHp = clampInt(actor.maxHp, 1, 1000000, 1);
  const baseCost = Math.max(1, Math.floor((safeMaxHp * hpCostBp) / 10000));
  return adjustSkillHpCostByRelics(baseCost, selfHpCostDeltaBp);
}

function isSkillLegalForUnit(
  actor: CreatureInstance,
  spec: SkillSpec,
  skillCooldowns: Readonly<Record<string, number>>,
  primaryOpponent?: CreatureInstance,
): boolean {
  if (spec.trigger !== 'active') {
    return false;
  }
  if (getSkillCooldownRemaining(skillCooldowns, actor.uid, spec.skillId) > 0) {
    return false;
  }
  if (usesRealStackCost(spec.cost)) {
    if (!hasRequiredStacks(actor, primaryOpponent, spec.cost)) {
      return false;
    }
  } else if (
    (spec.cost.type === 'charge' || spec.cost.type === 'stacks') &&
    spec.cost.amount > 0 &&
    actor.charge < spec.cost.amount
  ) {
    return false;
  }
  const hpCost = computeSkillHpCost(actor, spec.cost);
  if (hpCost > 0 && actor.hp <= hpCost) {
    return false;
  }
  return true;
}

function estimateStructuredSkillDamage(
  attacker: CreatureInstance,
  spec: SkillSpec,
  defender: CreatureInstance | undefined,
  defenseBp = BP_UNIT,
): number {
  if (spec.effects === undefined || spec.effects.length === 0) {
    return 0;
  }
  const hpCost = computeSkillHpCost(attacker, spec.cost);
  const simAttackerHp =
    hpCost > 0 && attacker.hp > hpCost ? attacker.hp - hpCost : attacker.hp;
  let simDefenderCorrodeStacks =
    defender !== undefined ? getStatusStacks(defender, STATUS_CORRODE) : 0;
  let simAttackerEmberStacks = getStatusStacks(attacker, STATUS_EMBER);
  const rowWeightBp =
    defender !== undefined && (defender.row === 'front' || spec.rowTarget === 'back')
      ? FRONT_ROW_DAMAGE_BP
      : undefined;
  let total = 0;
  for (const eff of spec.effects) { if (eff == null || typeof eff !== 'object') continue;
    if (eff.kind === 'damage') {
      const hits = eff.hits !== undefined && Number.isFinite(eff.hits) && eff.hits > 0 ? Math.floor(eff.hits) : 1;
      const single =
        defender !== undefined
          ? computeIntegerSkillDamage({
              attackerAtk: attacker.atk,
              skillPower: 100,
              basePower: eff.power,
              ...(attacker.powerScaleBp !== undefined ? { powerScaleBp: attacker.powerScaleBp } : {}),
              attackElement: spec.element,
              defenderDef: defender.def,
              defenderElement: defender.element,
              defenderRow: defender.row,
              ...(rowWeightBp !== undefined ? { rowWeightBp } : {}),
              defenderCorrodeStacks: simDefenderCorrodeStacks,
              defenderVulnerableStacks: getStatusStacks(defender, STATUS_VULNERABLE),
              attackerWeaknessStacks: getStatusStacks(attacker, STATUS_WEAKNESS),
              attackerClan: attacker.clan,
              skillClan: spec.clan,
              attackerHp: simAttackerHp,
              attackerMaxHp: attacker.maxHp,
              attackerEmberStacks: simAttackerEmberStacks,
              defenseBp,
            }).totalDamage
          : Math.max(1, eff.power);
      total += single * hits;
    } else if (eff.kind === 'detonate_status') {
      const holder = eff.from === 'self' ? attacker : defender;
      const stacks =
        eff.from === 'self' && eff.statusId === STATUS_EMBER
          ? simAttackerEmberStacks
          : eff.from === 'target' && eff.statusId === STATUS_CORRODE
            ? simDefenderCorrodeStacks
            : holder !== undefined
              ? getStatusStacks(holder, eff.statusId)
              : 0;
      if (stacks > 0) {
        const remainingAfterDetonate = eff.consumeAll ? 0 : Math.max(0, stacks - 1);
        if (eff.from === 'target' && eff.statusId === STATUS_CORRODE) {
          simDefenderCorrodeStacks = remainingAfterDetonate;
        }
        if (eff.from === 'self' && eff.statusId === STATUS_EMBER) {
          simAttackerEmberStacks = remainingAfterDetonate;
        }
        if (eff.bonusEffect !== 'shield') {
          const detPower = stacks * Math.max(1, Math.floor(eff.powerPerStack));
          const detDmg =
            defender !== undefined
              ? computeIntegerSkillDamage({
                  attackerAtk: attacker.atk,
                  skillPower: 100,
                  basePower: detPower,
                  ...(attacker.powerScaleBp !== undefined ? { powerScaleBp: attacker.powerScaleBp } : {}),
                  attackElement: spec.element,
                  defenderDef: defender.def,
                  defenderElement: defender.element,
                  defenderRow: defender.row,
                  ...(rowWeightBp !== undefined ? { rowWeightBp } : {}),
                  defenderCorrodeStacks: simDefenderCorrodeStacks,
                  defenderVulnerableStacks: getStatusStacks(defender, STATUS_VULNERABLE),
                  attackerWeaknessStacks: getStatusStacks(attacker, STATUS_WEAKNESS),
                  attackerClan: attacker.clan,
                  skillClan: spec.clan,
                  attackerHp: simAttackerHp,
                  attackerMaxHp: attacker.maxHp,
                  attackerEmberStacks: simAttackerEmberStacks,
                  defenseBp,
                }).totalDamage
              : detPower;
          total += detDmg;
        }
      }
    }
  }
  return total;
}

function createFallbackEnemyStrike(enemy: CreatureInstance): SkillSpec {
  return {
    skillId: DEFAULT_SKILL_ID,
    element: enemy.element,
    trigger: 'active',
    target: 'enemy_active',
    effect: 'damage',
    power: DEFAULT_SKILL_POWER,
    cost: { type: 'none', amount: 0 },
    weaknessStacks: 0,
  };
}

function scoreEnemySkillSpec(
  enemy: CreatureInstance,
  enemies: readonly CreatureInstance[],
  activePlayer: CreatureInstance | undefined,
  livingPartyCount: number,
  spec: SkillSpec,
  needsChargeForFinisher: boolean,
  defenseBp = BP_UNIT,
): number {
  let score = 0;

  if (spec.effects !== undefined && spec.effects.length > 0) {
    const estDmg = estimateStructuredSkillDamage(enemy, spec, activePlayer, defenseBp);
    for (const eff of spec.effects) { if (eff == null || typeof eff !== 'object') continue;
      if (eff.kind === 'damage') {
        score += estDmg * 10;
        if (spec.target === 'enemy_all' && livingPartyCount > 1) {
          score += Math.floor((estDmg * 6 * (livingPartyCount - 1)) / 10);
        }
        if (eff.echoRatioBp !== undefined && eff.echoRatioBp > 0) {
          score += Math.floor(eff.echoRatioBp / 100);
        }
      } else if (eff.kind === 'detonate_status') {
        const holder = eff.from === 'self' ? enemy : activePlayer;
        const stacks = holder !== undefined ? getStatusStacks(holder, eff.statusId) : 0;
        score += stacks > 0 ? stacks * eff.powerPerStack * 35 : -100;
      } else if (eff.kind === 'strip_shield') {
        score += activePlayer !== undefined && activePlayer.shield > 0 ? 220 : -40;
      } else if (eff.kind === 'heal') {
        const healTargets =
          spec.target === 'ally_all' ? enemies.filter((ally) => ally != null && ally.hp > 0) : [enemy];
        const needsHeal = healTargets.some((unit) => unit.maxHp > 0 && unit.hp * 100 < unit.maxHp * 72);
        score += needsHeal ? Math.max(1, eff.power) * 14 + 120 : 20;
      } else if (eff.kind === 'shield') {
        score += enemy.shield < 18 ? Math.max(1, eff.power) * 11 : Math.max(1, eff.power) * 4;
      } else if (eff.kind === 'apply_status') {
        const targetCount = eff.target === 'enemy_all' ? Math.max(1, livingPartyCount) : 1;
        const current = activePlayer !== undefined ? getStatusStacks(activePlayer, eff.statusId) : 0;
        if (eff.statusId === STATUS_CHARGE_LOCK) {
          score += eff.stacks * targetCount * (current === 0 ? 140 : 30);
        } else {
          score += eff.stacks * targetCount * (current < 3 ? 75 : 30);
        }
      } else if (eff.kind === 'gain_charge') {
        score +=
          getStatusStacks(enemy, STATUS_CHARGE_LOCK) === 0 && enemy.charge < enemy.maxCharge
            ? 110
            : 10;
      } else if (eff.kind === 'calm_hostility') {
        score += activePlayer !== undefined && activePlayer.hostility > 20 ? 100 : 10;
      }
    }
    if (activePlayer !== undefined && estDmg >= activePlayer.hp + activePlayer.shield) {
      score += 250;
    }
    if (spec.cost.type === 'hp_pct' && enemy.maxHp > 0 && enemy.hp * 100 < enemy.maxHp * 35) {
      score -= 120;
    }
    const chargeGain = resolveSkillChargeGain(spec);
    if (
      chargeGain > 0 &&
      getStatusStacks(enemy, STATUS_CHARGE_LOCK) === 0 &&
      enemy.charge < enemy.maxCharge
    ) {
      score += chargeGain * (needsChargeForFinisher ? 40 : 10);
    }
    return score;
  }

  if (spec.effect === 'damage' || spec.effect === 'strip_shield') {
    const effPower = spec.power > 0 ? spec.power : DEFAULT_SKILL_POWER;
    const estDamage =
      activePlayer !== undefined
        ? calculateAttackDamage(
            enemy.atk,
            effPower,
            spec.element,
            activePlayer.def,
            activePlayer.element,
            activePlayer.row,
            BP_UNIT,
            defenseBp,
          ).totalDamage
        : Math.max(1, enemy.atk);

    if (spec.effect === 'strip_shield') {
      score += activePlayer !== undefined && activePlayer.shield > 0 ? estDamage * 15 : estDamage * 9;
    } else {
      score += estDamage * 10;
    }

    if (spec.target === 'enemy_all' && livingPartyCount > 1) {
      score += Math.floor((estDamage * 6 * (livingPartyCount - 1)) / 10);
    }
    if (spec.weaknessStacks > 0) {
      score += spec.weaknessStacks * 25;
    }
    if (activePlayer !== undefined && estDamage >= activePlayer.hp + activePlayer.shield) {
      score += 250;
    }
    if (spec.cost.type === 'hp_pct' && enemy.maxHp > 0 && enemy.hp * 100 < enemy.maxHp * 35) {
      score -= 120;
    }
  } else if (spec.effect === 'heal') {
    const healTargets =
      spec.target === 'ally_all' ? enemies.filter((ally) => ally != null && ally.hp > 0) : [enemy];
    const needsHeal = healTargets.some((unit) => unit.maxHp > 0 && unit.hp * 100 < unit.maxHp * 72);
    score += needsHeal ? Math.max(1, spec.power) * 14 + 120 : 20;
  } else if (spec.effect === 'shield') {
    const shieldGain = Math.max(1, spec.power);
    score += enemy.shield < 18 ? shieldGain * 11 : shieldGain * 4;
    if (spec.weaknessStacks > 0) {
      score += spec.weaknessStacks * 25;
    }
  } else if (spec.effect === 'apply_weakness') {
    const stacks = Math.max(1, spec.weaknessStacks);
    score += activePlayer !== undefined && activePlayer.weakness < 3 ? stacks * 30 : 10;
  } else if (spec.power > 0) {
    const estDamage =
      activePlayer !== undefined
        ? calculateAttackDamage(
            enemy.atk,
            spec.power,
            spec.element,
            activePlayer.def,
            activePlayer.element,
            activePlayer.row,
            BP_UNIT,
            defenseBp,
          ).totalDamage
        : Math.max(1, enemy.atk);
    score += estDamage * 8;
  } else {
    score += 35;
  }

  if (
    resolveSkillChargeGain(spec) > 0 &&
    getStatusStacks(enemy, STATUS_CHARGE_LOCK) === 0 &&
    enemy.charge < enemy.maxCharge
  ) {
    score += needsChargeForFinisher ? 40 : 10;
  }

  return score;
}

function resolveEnemyPrimaryTargetForSpec(
  partyMembers: readonly CreatureInstance[] | undefined,
  activePlayer: CreatureInstance | undefined,
  spec: SkillSpec,
): { readonly target: CreatureInstance | undefined; readonly targetIdx: number } {
  if (partyMembers !== undefined && spec.rowTarget === 'back') {
    const indices = resolveRowTargetIndices(partyMembers, spec.target, 'back');
    const idx = indices[0];
    if (idx !== undefined && partyMembers[idx] !== undefined && partyMembers[idx]!.hp > 0) {
      return { target: partyMembers[idx], targetIdx: idx };
    }
  }
  const activeIdx =
    partyMembers !== undefined && activePlayer !== undefined
      ? partyMembers.findIndex((m) => m != null && m.uid === activePlayer.uid)
      : -1;
  return { target: activePlayer, targetIdx: activeIdx };
}

export function selectEnemySkill(
  enemy: CreatureInstance,
  enemies: readonly CreatureInstance[],
  activePlayer: CreatureInstance | undefined,
  livingPartyCount: number,
  skillCooldowns: Readonly<Record<string, number>>,
  content?: ContentPack,
  partyMembers?: readonly CreatureInstance[],
  defenseBp = BP_UNIT,
): SkillSpec {
  const safeSkillIds = readSafeSkillIdsForSelectEnemy(enemy);
  if (safeSkillIds === null || safeSkillIds.length === 0) { return createFallbackEnemyStrikeSafe(enemy); }
  const safeEnemies = compactSparseEnemies(enemies, undefined, true).enemies;
  const safePartyMembers = partyMembers !== undefined ? compactSparseParty(partyMembers, 0, undefined, true).members : undefined;
  const safeActivePlayer = readSafeActivePlayerForSelectEnemy(activePlayer);
  const safeCooldowns = readSafeCooldownsForSelectEnemy(skillCooldowns);
  const safeCharge = readSafeEnemyChargeForSelectEnemy(enemy);
  const allSpecs = safeSkillIds.map((id) => resolveSkillSpecByIdSafe(enemy, id, content));
  const needsChargeForFinisher = allSpecs.some(
    (spec) =>
      spec.trigger === 'active' &&
      ((spec.cost.type === 'charge' && spec.cost.amount >= 2 && safeCharge < spec.cost.amount) ||
        (spec.cost.type === 'stacks' &&
          !usesRealStackCost(spec.cost) &&
          spec.cost.amount >= 2 &&
          safeCharge < spec.cost.amount)),
  );
  let bestSpec: SkillSpec | null = null;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const spec of allSpecs) {
    try {
      const resolvedTarget = resolveEnemyPrimaryTargetForSpec(safePartyMembers, safeActivePlayer, spec).target;
      if (!isSkillLegalForUnit(enemy, spec, safeCooldowns, resolvedTarget)) {
        continue;
      }
      const score = scoreEnemySkillSpec(
        enemy,
        safeEnemies,
        resolvedTarget,
        livingPartyCount,
        spec,
        needsChargeForFinisher,
        defenseBp,
      );
      if (bestSpec === null || score > bestScore) {
        bestScore = score;
        bestSpec = spec;
      }
    } catch { continue; }
  }
  return bestSpec !== null ? bestSpec : createFallbackEnemyStrikeSafe(enemy);
}

export function applyPostBattleRecovery(party: PartyState, events: SimEvent[]): PartyState {
  try {
    const rawMembers = party.members;
    if (!Array.isArray(rawMembers) || rawMembers.length > MAX_SAFE_COMBAT_UNIT_SCAN) return applyPostBattleRecoveryFallback(party, events);
    const rawLen = rawMembers.length;
    let changed = false;
    const members: CreatureInstance[] = new Array<CreatureInstance>(rawLen);
    for (let i = 0; i < rawLen; i += 1) {
      const member = rawMembers[i]!;
      const cleaned = clearBattleStatuses(member);
      if (cleaned !== member) changed = true;
      if (cleaned == null || !Number.isFinite(cleaned.hp) || !Number.isFinite(cleaned.maxHp) || !(cleaned.hp > 0) || cleaned.hp >= cleaned.maxHp) {
        members[i] = cleaned;
        continue;
      }
      const healAmount = Math.min(
        cleaned.maxHp - cleaned.hp,
        Math.max(1, Math.floor((cleaned.maxHp * POST_BATTLE_HEAL_BP) / 10000)),
      );
      if (healAmount <= 0) {
        members[i] = cleaned;
        continue;
      }
      changed = true;
      const resultingHp = cleaned.hp + healAmount;
      events.push({ type: 'heal_resolved', actorUid: cleaned.uid, targetUid: cleaned.uid, amount: healAmount, resultingHp });
      members[i] = { ...cleaned, hp: resultingHp };
    }
    return changed ? { ...party, members } : party;
  } catch {
    return applyPostBattleRecoveryFallback(party, events);
  }
}

function compareCodeUnits(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function isUnsafeAffixKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

function sanitizeAffixIds(affixes: readonly string[] | undefined): readonly string[] {
  if (affixes === undefined || affixes.length === 0) {
    return [];
  }
  const result: string[] = [];
  for (const raw of affixes) {
    if (typeof raw !== 'string') {
      continue;
    }
    const trimmed = raw.trim();
    if (trimmed.length > 0 && !isUnsafeAffixKey(trimmed) && !result.includes(trimmed)) {
      result.push(trimmed);
    }
  }
  return result;
}

function mergeCodexAffixList(
  existing: readonly string[],
  added?: readonly string[],
): readonly string[] {
  const merged: string[] = [];
  for (const raw of existing) {
    if (typeof raw !== 'string') {
      continue;
    }
    const trimmed = raw.trim();
    if (trimmed.length > 0 && !isUnsafeAffixKey(trimmed) && !merged.includes(trimmed)) {
      merged.push(trimmed);
    }
  }
  if (added !== undefined) {
    for (const raw of added) {
      if (typeof raw !== 'string') {
        continue;
      }
      const trimmed = raw.trim();
      if (trimmed.length > 0 && !isUnsafeAffixKey(trimmed) && !merged.includes(trimmed)) {
        merged.push(trimmed);
      }
    }
  }
  merged.sort(compareCodeUnits);
  return merged;
}

function applyRecruitBp(base: number, bp: number, minValue: number): number {
  const safeBase = clampInt(base, minValue, MAX_SAFE_RECRUIT_STAT, minValue);
  const safeBp = clampInt(bp, MIN_RECRUIT_STAT_BP, MAX_RECRUIT_STAT_BP, 0);
  if (safeBp === 0) {
    return safeBase === 0 ? 0 : safeBase;
  }
  const scaled = Math.floor((safeBase * (10000 + safeBp) + 5000) / 10000);
  if (!Number.isFinite(scaled)) {
    return MAX_SAFE_RECRUIT_STAT;
  }
  const clamped = Math.max(minValue, Math.min(MAX_SAFE_RECRUIT_STAT, scaled));
  return clamped === 0 ? 0 : clamped;
}

function resolveSpeciesRarityRank(speciesId: string, content?: ContentPack): number {
  const rarity = content?.species.find((s) => s.id === speciesId)?.rarity;
  if (rarity === 'boss') return 4;
  if (rarity === 'rare') return 3;
  if (rarity === 'uncommon') return 2;
  return 1;
}

export function selectFullPartyReplacementSlot(
  partyMembers: readonly CreatureInstance[],
  activeIndex: number,
  target: CreatureInstance,
  replaceSlotIndex: number | undefined,
  content?: ContentPack,
): number {
  if (replaceSlotIndex === -1) return -1;
  const rawLen = readSafeArrayLengthOrNegOne(partyMembers);
  if (rawLen <= 0) return -1;
  const scanLen = rawLen > MAX_SAFE_COMBAT_UNIT_SCAN ? MAX_SAFE_COMBAT_UNIT_SCAN : rawLen;
  if (replaceSlotIndex !== undefined && Number.isInteger(replaceSlotIndex) && replaceSlotIndex >= 0 && replaceSlotIndex < scanLen) {
    if (replaceSlotIndex !== activeIndex) return replaceSlotIndex;
    if (Number.isInteger(activeIndex) && activeIndex >= 0 && activeIndex < scanLen) {
      try {
        if (HAS_OWN_COMBAT.call(partyMembers, activeIndex)) {
          const activeMember = partyMembers[activeIndex];
          if (activeMember != null && !(activeMember.hp > 0)) return replaceSlotIndex;
        }
      } catch { /* ignore unreadable active slot */ }
    }
  }
  for (let idx = 0; idx < scanLen; idx += 1) {
    try {
      if (!HAS_OWN_COMBAT.call(partyMembers, idx)) continue;
      const member = partyMembers[idx];
      if (member != null && !(member.hp > 0)) return idx;
    } catch { continue; }
  }
  let weakestBenchIdx = -1;
  let weakestRank = Number.MAX_SAFE_INTEGER;
  let weakestHp = 1n;
  let weakestMaxHp = 1n;
  for (let idx = 0; idx < scanLen; idx += 1) {
    if (idx === activeIndex) continue;
    try {
      if (!HAS_OWN_COMBAT.call(partyMembers, idx)) continue;
      const member = partyMembers[idx];
      if (member == null || typeof member.speciesId !== 'string') continue;
      const rank = resolveSpeciesRarityRankSafe(member.speciesId, content);
      const safeMaxHp = Number.isFinite(member.maxHp) ? Math.max(1, Math.floor(member.maxHp)) : 1;
      const safeHp = Number.isFinite(member.hp) ? Math.max(0, Math.floor(member.hp)) : (member.hp === Number.POSITIVE_INFINITY ? safeMaxHp : 0);
      const hpBig = BigInt(safeHp);
      const maxHpBig = BigInt(safeMaxHp);
      const ratioCmp = weakestBenchIdx === -1 ? -1n : hpBig * weakestMaxHp - weakestHp * maxHpBig;
      if (weakestBenchIdx === -1 || rank < weakestRank || (rank === weakestRank && ratioCmp < 0n) || (rank === weakestRank && ratioCmp === 0n && idx > weakestBenchIdx)) {
        weakestBenchIdx = idx; weakestRank = rank; weakestHp = hpBig; weakestMaxHp = maxHpBig;
      }
    } catch { continue; }
  }
  if (weakestBenchIdx === -1) return -1;
  let targetSpeciesId: unknown;
  try { targetSpeciesId = target?.speciesId; } catch { return -1; }
  if (typeof targetSpeciesId !== 'string') return -1;
  const targetRank = resolveSpeciesRarityRankSafe(targetSpeciesId, content);
  let alreadyOwned = false;
  for (let idx = 0; idx < scanLen; idx += 1) {
    try {
      if (HAS_OWN_COMBAT.call(partyMembers, idx) && partyMembers[idx]?.speciesId === targetSpeciesId) { alreadyOwned = true; break; }
    } catch { continue; }
  }
  if (targetRank > weakestRank || (targetRank === weakestRank && !alreadyOwned)) return weakestBenchIdx;
  return -1;
}

function recordSpeciesPacted(
  codex: CodexSnapshot,
  speciesId: string,
  discoveredAffixes?: readonly string[],
): { readonly codex: CodexSnapshot; readonly isNewlyPacted: boolean } {
  const safeCodex = snapshotSafeCodexForWrite(codex);
  const safeSpeciesId = typeof speciesId === 'string' && speciesId.trim().length > 0 && !isUnsafeAffixKey(speciesId) ? speciesId : '';
  if (safeSpeciesId.length === 0) { return { codex: safeCodex, isNewlyPacted: false }; }
  const existing = Object.prototype.hasOwnProperty.call(safeCodex.entries, safeSpeciesId)
    ? safeCodex.entries[safeSpeciesId] : undefined;
  const isNewlyPacted = existing === undefined || existing.pactedCount === 0;
  const safeAddedAffixes = readSafeCodexAffixList(discoveredAffixes);
  const hasAddedAffixes = safeAddedAffixes.length > 0;
  const updatedEntry: CodexEntry =
    existing === undefined
      ? {
          speciesId: safeSpeciesId,
          seenCount: 1,
          pactedCount: 1,
          discoveredAffixes: hasAddedAffixes ? mergeCodexAffixList([], safeAddedAffixes) : [],
        }
      : {
          speciesId: existing.speciesId,
          seenCount: Math.max(existing.seenCount, existing.pactedCount + 1),
          pactedCount: existing.pactedCount + 1,
          discoveredAffixes: hasAddedAffixes
            ? mergeCodexAffixList(existing.discoveredAffixes, safeAddedAffixes)
            : [...existing.discoveredAffixes],
        };
  const nextEntries: Record<string, CodexEntry> = {
    ...safeCodex.entries,
    [safeSpeciesId]: updatedEntry,
  };
  let pactedSpeciesCount = 0;
  for (const key of Object.keys(nextEntries)) {
    const entry = nextEntries[key];
    if (entry != null && entry.pactedCount > 0) {
      pactedSpeciesCount += 1;
    }
  }
  const totalSpeciesCount =
    safeCodex.totalSpeciesCount > 0
      ? Math.max(safeCodex.totalSpeciesCount, pactedSpeciesCount)
      : 0;
  const globalBonusBp =
    totalSpeciesCount > 0
      ? Math.min(1000, Math.floor((pactedSpeciesCount * 1000) / totalSpeciesCount))
      : 0;
  return {
    codex: {
      entries: nextEntries,
      pactedSpeciesCount,
      totalSpeciesCount,
      globalBonusBp,
    },
    isNewlyPacted,
  };
}

function createRecruitedCreature(
  target: CreatureInstance,
  encounter: EncounterNode | undefined,
  floor: number,
  uidSeed: number,
  nextUint32: () => number,
  relics: readonly RelicInstance[],
  codexBonusBp: number,
  content?: ContentPack,
  allowAffixRoll = true,
): CreatureInstance {
  const suffix = (uidSeed >>> 0).toString(16).padStart(8, '0');
  const speciesDef = content?.species.find((s) => s.id === target.speciesId);

  const inheritedAffixes = sanitizeAffixIds(target.affixes);
  const affixes: readonly string[] =
    inheritedAffixes.length > 0
      ? inheritedAffixes
      : allowAffixRoll && content !== undefined && content.affixes.length > 0
        ? rollDeterministicAffixes(content, nextUint32)
        : [];

  let maxHp: number;
  let atk: number;
  let def: number;
  let spd: number;
  let level: number;
  let skillIds: readonly string[];

  if (speciesDef !== undefined) {
    let maxHpBp = 0;
    let atkBp = 0;
    let defBp = 0;
    let hpFlat = 0;
    let atkFlat = 0;
    let defFlat = 0;
    let spdFlat = 0;

    if (content !== undefined && affixes.length > 0) {
      for (const affixId of affixes) {
        const affixDef: AffixDef | undefined = content.affixes.find((a) => a.id === affixId);
        const statMod = affixDef?.statMod;
        if (statMod !== undefined) {
          maxHpBp += clampInt(statMod.maxHpBp ?? 0, MIN_RECRUIT_STAT_BP, MAX_RECRUIT_STAT_BP, 0);
          atkBp += clampInt(statMod.atkBp ?? 0, MIN_RECRUIT_STAT_BP, MAX_RECRUIT_STAT_BP, 0);
          defBp += clampInt(statMod.defBp ?? 0, MIN_RECRUIT_STAT_BP, MAX_RECRUIT_STAT_BP, 0);
          hpFlat += clampInt(statMod.hpFlat ?? 0, -MAX_SAFE_RECRUIT_STAT, MAX_SAFE_RECRUIT_STAT, 0);
          atkFlat += clampInt(statMod.atkFlat ?? 0, -MAX_SAFE_RECRUIT_STAT, MAX_SAFE_RECRUIT_STAT, 0);
          defFlat += clampInt(statMod.defFlat ?? 0, -MAX_SAFE_RECRUIT_STAT, MAX_SAFE_RECRUIT_STAT, 0);
          spdFlat += clampInt(statMod.spdFlat ?? 0, -MAX_SAFE_RECRUIT_STAT, MAX_SAFE_RECRUIT_STAT, 0);
        }
      }
    }

    const safeCodexBp =
      typeof codexBonusBp === 'number' && Number.isFinite(codexBonusBp) && codexBonusBp > 0
        ? Math.min(1000, Math.floor(codexBonusBp))
        : 0;

    const speciesHp = clampInt(speciesDef.baseStats.maxHp, 1, MAX_SAFE_RECRUIT_STAT, 1);
    const speciesAtk = clampInt(speciesDef.baseStats.atk, 1, MAX_SAFE_RECRUIT_STAT, 1);
    const speciesDefVal = clampInt(speciesDef.baseStats.def, 0, MAX_SAFE_RECRUIT_STAT, 0);
    const speciesSpd = clampInt(speciesDef.baseStats.spd, 1, MAX_SAFE_RECRUIT_STAT, 1);

    const baseMaxHp = clampInt(speciesHp + hpFlat, 1, MAX_SAFE_RECRUIT_STAT, 1);
    const baseAtk = clampInt(speciesAtk + atkFlat, 1, MAX_SAFE_RECRUIT_STAT, 1);
    const baseDef = clampInt(speciesDefVal + defFlat, 0, MAX_SAFE_RECRUIT_STAT, 0);

    level = clampInt(floor, 1, MAX_SAFE_RECRUIT_STAT, 1);
    const gainedLevels = Math.max(0, level - 1);

    const lv1MaxHp = applyRecruitBp(baseMaxHp, maxHpBp + safeCodexBp, 1);
    const lv1Atk = applyRecruitBp(baseAtk, atkBp + safeCodexBp, 1);
    const lv1Def = applyRecruitBp(baseDef, defBp + safeCodexBp, 0);

    maxHp = clampInt(
      lv1MaxHp + gainedLevels * RECRUIT_FLOOR_GROWTH_MAX_HP,
      1,
      MAX_SAFE_RECRUIT_STAT,
      1,
    );
    atk = clampInt(
      lv1Atk + gainedLevels * RECRUIT_FLOOR_GROWTH_ATK,
      1,
      MAX_SAFE_RECRUIT_STAT,
      1,
    );
    def = clampInt(
      lv1Def + gainedLevels * RECRUIT_FLOOR_GROWTH_DEF,
      0,
      MAX_SAFE_RECRUIT_STAT,
      0,
    );
    spd = clampInt(speciesSpd + spdFlat, 1, MAX_SAFE_RECRUIT_STAT, 1);
    skillIds = [...speciesDef.skillIds];
  } else {
    // Recompute clean un-enraged base stats matching floor tier so failed pacts cannot inflate recruited stats.
    const tier = encounter?.tier ?? 'common';
    const safeFloor = clampInt(floor, 1, Number.MAX_SAFE_INTEGER);
    const scaledFloor = 1 + clampInt(safeFloor - 1, 0, MAX_ENEMY_SCALE_FLOOR_DELTA);
    level = scaledFloor;
    if (tier === 'boss') {
      maxHp = 72 + scaledFloor * 12;
      atk = 13 + scaledFloor * 3;
      def = 8 + scaledFloor * 2;
      spd = 9 + scaledFloor;
    } else if (tier === 'elite') {
      maxHp = 44 + scaledFloor * 8;
      atk = 10 + scaledFloor * 2;
      def = 6 + scaledFloor;
      spd = 8 + scaledFloor;
    } else {
      maxHp = 28 + scaledFloor * 6;
      atk = 7 + scaledFloor * 2;
      def = 4 + scaledFloor;
      spd = 7 + scaledFloor;
    }
    skillIds = [];
  }

  maxHp = applyActiveRelicMaxHpMods(maxHp, relics, content);

  const startHp = Math.max(1, Math.min(maxHp, Math.max(Math.floor(maxHp / 2), target.hp)));

  return {
    uid: `beast_${suffix}`,
    speciesId: target.speciesId,
    element: speciesDef?.element ?? target.element,
    clan: target.clan,
    row: 'back',
    level,
    hp: startHp,
    maxHp,
    shield: 0,
    atk,
    def,
    spd,
    charge: 1,
    maxCharge: DEFAULT_MAX_CHARGE,
    weakness: 0,
    hostility: 0,
    skillIds,
    affixes,
    statuses: [],
  };
}

function scaleEnemyStat(
  base: number,
  floorBp: number,
  tierBp: number,
  minValue: number,
): number {
  const afterFloor = Math.floor((base * floorBp) / 10000);
  const afterTier = Math.floor((afterFloor * tierBp) / 10000);
  return Math.max(minValue, afterTier);
}

export type EnemyFormationSlot = 'solo' | 'duo_front' | 'duo_back';

export function createEnemyCreature(
  encounter: EncounterNode,
  floor: number,
  uidSeed: number,
  content?: ContentPack,
  formation: EnemyFormationSlot = 'solo',
): CreatureInstance {
  const suffix = (uidSeed >>> 0).toString(16).padStart(8, '0');
  const speciesDef = content?.species.find((s) => s.id === encounter.speciesId);
  const row: BattleRow = formation === 'duo_back' ? 'back' : 'front';

  let element: Element;
  let clan: Clan;
  let maxHp: number;
  let atk: number;
  let def: number;
  let spd: number;
  let shield: number;
  let hostility: number;
  let skillIds: readonly string[];

  const safeFloor = clampInt(floor, 1, Number.MAX_SAFE_INTEGER);
  const floorDelta = clampInt(safeFloor - 1, 0, MAX_ENEMY_SCALE_FLOOR_DELTA);
  const scaledFloor = 1 + floorDelta;
  const defaultShield = encounter.tier === 'boss' ? 20 : encounter.tier === 'elite' ? 10 : 0;

  if (speciesDef !== undefined) {
    const floorHpBp = 10000 + floorDelta * ENEMY_FLOOR_HP_STEP_BP;
    const floorAtkBp = 10000 + floorDelta * ENEMY_FLOOR_ATK_STEP_BP;
    const floorDefBp = 10000 + floorDelta * ENEMY_FLOOR_DEF_STEP_BP;
    const isScaledElite = safeFloor >= 2 && encounter.tier === 'elite';
    const isBossTier = encounter.tier === 'boss';
    const tierHpBp = isBossTier ? ENEMY_BOSS_HP_BP : isScaledElite ? ENEMY_ELITE_HP_BP : 10000;
    const tierAtkBp = isBossTier ? ENEMY_BOSS_ATK_BP : isScaledElite ? ENEMY_ELITE_ATK_BP : 10000;
    const tierDefBp = isBossTier ? ENEMY_BOSS_DEF_BP : isScaledElite ? ENEMY_ELITE_DEF_BP : 10000;
    const baseMaxHp = Math.max(1, Math.floor(speciesDef.baseStats.maxHp));
    const baseAtk = Math.max(1, Math.floor(speciesDef.baseStats.atk));
    const baseDef = Math.max(0, Math.floor(speciesDef.baseStats.def));
    const baseShield =
      speciesDef.startingShield !== undefined && Number.isFinite(speciesDef.startingShield)
        ? Math.max(0, Math.floor(speciesDef.startingShield))
        : defaultShield;
    const bonusShield = isBossTier
      ? Math.max(0, floorDelta - 2) * ENEMY_BOSS_LATE_SHIELD_STEP
      : isScaledElite
        ? floorDelta * ENEMY_ELITE_SHIELD_STEP
        : 0;

    element = speciesDef.element;
    clan = speciesDef.clan;
    maxHp = scaleEnemyStat(baseMaxHp, floorHpBp, tierHpBp, 1);
    atk = scaleEnemyStat(baseAtk, floorAtkBp, tierAtkBp, 1);
    def = scaleEnemyStat(baseDef, floorDefBp, tierDefBp, 0);
    spd = Math.max(1, Math.floor(speciesDef.baseStats.spd));
    shield = baseShield + bonusShield;
    hostility = Math.max(0, Math.floor(speciesDef.baseHostility));
    skillIds = speciesDef.skillIds.length > 0 ? [...speciesDef.skillIds] : [DEFAULT_SKILL_ID];
  } else {
    const profile = resolveFallbackSpeciesProfile(encounter.speciesId);
    if (profile !== undefined) {
      element = profile.element;
      clan = profile.clan;
    } else {
      const speciesHash = hashSpeciesId(encounter.speciesId);
      element = ELEMENTS[speciesHash % ELEMENTS.length] ?? 'fire';
      clan = CLANS[(speciesHash >>> 3) % CLANS.length] ?? 'ember';
    }

    if (encounter.tier === 'boss') {
      maxHp = 72 + scaledFloor * 12;
      atk = 13 + scaledFloor * 3;
      def = 8 + scaledFloor * 2;
      spd = 9 + scaledFloor;
      shield = 20;
      hostility = 50;
    } else if (encounter.tier === 'elite') {
      maxHp = 44 + scaledFloor * 8;
      atk = 10 + scaledFloor * 2;
      def = 6 + scaledFloor;
      spd = 8 + scaledFloor;
      shield = 10;
      hostility = 35;
    } else {
      maxHp = 28 + scaledFloor * 6;
      atk = 7 + scaledFloor * 2;
      def = 4 + scaledFloor;
      spd = 7 + scaledFloor;
      shield = 0;
      hostility = 20;
    }
    skillIds = [DEFAULT_SKILL_ID];
  }

  if (formation === 'duo_front') {
    maxHp = Math.max(1, Math.floor((maxHp * DUO_FRONT_HP_BP) / 10000));
    atk = Math.max(1, Math.floor((atk * DUO_FRONT_ATK_BP) / 10000));
    def = Math.max(0, Math.floor((def * DUO_FRONT_DEF_BP) / 10000));
    shield = Math.floor((shield * DUO_FRONT_SHIELD_BP) / 10000);
  } else if (formation === 'duo_back') {
    maxHp = Math.max(1, Math.floor((maxHp * DUO_BACK_HP_BP) / 10000));
    atk = Math.max(1, Math.floor((atk * DUO_BACK_ATK_BP) / 10000));
    def = Math.max(0, Math.floor((def * DUO_BACK_DEF_BP) / 10000));
    shield = Math.floor((shield * DUO_BACK_SHIELD_BP) / 10000);
  }

  return {
    uid: `enemy_${suffix}`,
    speciesId: encounter.speciesId,
    element,
    clan,
    row,
    level: safeFloor,
    hp: maxHp,
    maxHp,
    shield,
    atk,
    def,
    spd,
    charge: 1,
    maxCharge: DEFAULT_MAX_CHARGE,
    weakness: 0,
    hostility,
    skillIds,
    affixes: [],
    statuses: [],
  };
}

/**
 * Spawns an enemy creature directly from an explicit `FloorEncounterEnemySlot` using pure-integer
 * `levelScaleBp` rounding (exact integer mirror of `sim.ts` `createEnemyUnit`).
 */
export function createEnemyCreatureFromSlot(
  slot: FloorEncounterEnemySlot,
  floor: number,
  uidSeed: number,
  content?: ContentPack,
): CreatureInstance {
  const safeFloor = Math.max(1, Math.floor(floor));
  const scaleBp = clampInt(slot.levelScaleBp, 1000, 50000);
  const extraShield = clampInt(slot.extraShield ?? 0, 0, 100000);
  const suffix = (uidSeed >>> 0).toString(16).padStart(8, '0');
  const species = content?.species.find((s) => s.id === slot.speciesId);
  const fallbackProfile = resolveFallbackSpeciesProfile(slot.speciesId);
  const speciesHash = hashSpeciesId(slot.speciesId);

  const element: Element =
    species?.element ??
    fallbackProfile?.element ??
    ELEMENTS[speciesHash % ELEMENTS.length] ??
    'metal';
  const clan: Clan =
    species?.clan ??
    fallbackProfile?.clan ??
    CLANS[(speciesHash >>> 3) % CLANS.length] ??
    'corrode';

  const baseHp = species?.baseStats.maxHp ?? 44 + safeFloor * 10;
  const baseAtk = species?.baseStats.atk ?? 9 + safeFloor * 2;
  const baseDef = species?.baseStats.def ?? 4 + safeFloor;
  const baseSpd = species?.baseStats.spd ?? 8 + (speciesHash % 4);
  const baseShield = species?.startingShield ?? 0;
  const hostility = Math.max(0, Math.floor(species?.baseHostility ?? 20));

  const maxHp = Math.max(20, Math.floor((baseHp * scaleBp + 5000) / 10000));
  const atk = Math.max(4, Math.floor((baseAtk * scaleBp + 5000) / 10000));
  const def = Math.max(2, Math.floor((baseDef * scaleBp + 5000) / 10000));
  const spdScaleBp = 9000 + Math.floor(scaleBp / 10);
  const spd = Math.max(2, Math.floor((baseSpd * spdScaleBp + 5000) / 10000));
  const shield = Math.max(0, Math.floor((baseShield * scaleBp + 5000) / 10000) + extraShield);
  const skillIds =
    species !== undefined && species.skillIds.length > 0
      ? [...species.skillIds]
      : [DEFAULT_SKILL_ID];

  return {
    uid: `enemy_${suffix}`,
    speciesId: slot.speciesId,
    element,
    clan,
    row: slot.row,
    level: safeFloor,
    hp: maxHp,
    maxHp,
    shield,
    atk,
    def,
    spd,
    charge: 1,
    maxCharge: DEFAULT_MAX_CHARGE,
    weakness: 0,
    hostility,
    skillIds,
    affixes: [],
    statuses: [],
    ...(scaleBp !== 10000 ? { powerScaleBp: scaleBp } : {}),
  };
}

export function buildEnemyIntents(
  enemies: readonly CreatureInstance[],
  activePlayer: CreatureInstance | undefined,
  turn: number,
  content?: ContentPack,
  skillCooldowns: Readonly<Record<string, number>> = {},
  livingPartyCount = 1,
  partyMembers?: readonly CreatureInstance[],
  defenseBp = BP_UNIT, bossState?: BossBattleState,
): readonly EnemyIntent[] {
  try {
    if (!Array.isArray(enemies)) return [];
    const rawLen = enemies.length;
    if (rawLen <= 0) return [];
    if (rawLen > MAX_SAFE_COMBAT_UNIT_SCAN || (partyMembers !== undefined && (!Array.isArray(partyMembers) || partyMembers.length > MAX_SAFE_COMBAT_UNIT_SCAN))) {
      return buildEnemyIntentsHardened(enemies, activePlayer, turn, content, skillCooldowns, livingPartyCount, partyMembers, defenseBp, bossState);
    }
    const cadenceTargetRow = resolveEnemyTargetRow(turn);
    const intents: EnemyIntent[] = [];
    for (let i = 0; i < rawLen; i += 1) {
      const intent = buildSingleEnemyIntent(enemies[i], enemies, activePlayer, cadenceTargetRow, content, skillCooldowns, livingPartyCount, partyMembers, defenseBp, bossState);
      if (intent !== null) intents.push(intent);
    }
    return intents;
  } catch {
    return buildEnemyIntentsHardened(enemies, activePlayer, turn, content, skillCooldowns, livingPartyCount, partyMembers, defenseBp, bossState);
  }
}

function buildSingleEnemyIntent(
  enemy: CreatureInstance | undefined,
  enemies: readonly CreatureInstance[],
  activePlayer: CreatureInstance | undefined,
  cadenceTargetRow: BattleRow | 'all',
  content: ContentPack | undefined,
  skillCooldowns: Readonly<Record<string, number>>,
  livingPartyCount: number,
  partyMembers: readonly CreatureInstance[] | undefined,
  defenseBp: number,
  bossState: BossBattleState | undefined,
): EnemyIntent | null {
  if (enemy == null || !Number.isFinite(enemy.hp) || enemy.hp <= 0) return null;
  const bossUltIntent = buildBossUltimateIntent(enemy, enemies, activePlayer, partyMembers, defenseBp, bossState);
  if (bossUltIntent !== null) return bossUltIntent;
  const spec = selectEnemySkill(enemy, enemies, activePlayer, livingPartyCount, skillCooldowns, content, partyMembers, defenseBp);
  const effs = spec.effects;
  if (effs !== undefined && Array.isArray(effs) && effs.length > 0) {
    const effScan = effs.length > MAX_SAFE_EFFECTS_SCAN ? MAX_SAFE_EFFECTS_SCAN : effs.length;
    let hasOffensiveEffect = false;
    let hasHostileUtility = false;
    for (let eIdx = 0; eIdx < effScan; eIdx += 1) {
      const eff = effs[eIdx];
      if (eff == null || typeof eff !== 'object') continue;
      if (eff.kind === 'damage' || eff.kind === 'strip_shield' || (eff.kind === 'detonate_status' && eff.bonusEffect !== 'shield')) {
        hasOffensiveEffect = true;
      }
      if ((eff.kind === 'apply_status' && (eff.target === 'target' || eff.target === 'enemy_all')) || eff.kind === 'calm_hostility') {
        hasHostileUtility = true;
      }
    }
    if (!hasOffensiveEffect && !hasHostileUtility) {
      return {
        actorUid: enemy.uid,
        skillId: spec.skillId,
        targetSide: 'enemy',
        targetRow: spec.target === 'ally_all' ? 'all' : enemy.row,
        estimatedDamage: 0,
      };
    }
    const previewTarget = resolveEnemyPrimaryTargetForSpec(partyMembers, activePlayer, spec).target;
    const estimatedDamage = hasOffensiveEffect ? estimateStructuredSkillDamage(enemy, spec, previewTarget, defenseBp) : 0;
    const targetRow: BattleRow | 'all' =
      spec.target === 'enemy_all' ? 'all' : spec.rowTarget === 'back' ? 'back' : 'front';
    return {
      actorUid: enemy.uid,
      skillId: spec.skillId,
      targetSide: 'player',
      targetRow,
      estimatedDamage,
    };
  }
  if (spec.effect === 'shield' || spec.effect === 'heal') {
    return {
      actorUid: enemy.uid,
      skillId: spec.skillId,
      targetSide: 'enemy',
      targetRow: spec.target === 'ally_all' ? 'all' : enemy.row,
      estimatedDamage: 0,
    };
  }
  if (spec.effect === 'apply_weakness' || (spec.effect === 'apply_status' && spec.power <= 0)) {
    return {
      actorUid: enemy.uid,
      skillId: spec.skillId,
      targetSide: 'player',
      targetRow: spec.target === 'enemy_all' ? 'all' : 'front',
      estimatedDamage: 0,
    };
  }
  const effPower = spec.power > 0 ? spec.power : DEFAULT_SKILL_POWER;
  const usesEvenTurnSweep = enemy.row === 'front' && cadenceTargetRow === 'all';
  const targetRow: BattleRow | 'all' = spec.target === 'enemy_all' || usesEvenTurnSweep ? 'all' : 'front';
  const estimatedDamage =
    activePlayer !== undefined
      ? calculateAttackDamage(enemy.atk, effPower, spec.element, activePlayer.def, activePlayer.element, activePlayer.row, BP_UNIT, defenseBp).totalDamage
      : Math.max(1, enemy.atk);
  return {
    actorUid: enemy.uid, skillId: spec.skillId, targetSide: 'player', targetRow, estimatedDamage,
  };
}

function isUnsafeBattleKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

function initBrokenEnemyUids(raw: readonly string[] | undefined): Set<string> {
  const out = new Set<string>();
  if (!Array.isArray(raw)) {
    return out;
  }
  for (const uid of raw) {
    if (typeof uid === 'string' && uid.length > 0 && uid === uid.trim() && !isUnsafeBattleKey(uid)) {
      out.add(uid);
    }
  }
  return out;
}

export function serializeBrokenEnemyUids(
  uids: ReadonlySet<string>,
): readonly string[] | undefined {
  if (uids.size === 0) {
    return undefined;
  }
  const sorted: string[] = [];
  for (const uid of uids) {
    if (typeof uid === 'string' && uid.length > 0 && uid === uid.trim() && !isUnsafeBattleKey(uid)) {
      sorted.push(uid);
    }
  }
  if (sorted.length === 0) {
    return undefined;
  }
  sorted.sort(compareCodeUnits);
  return sorted;
}

function initEnemyAdvantageHitsByUid(
  raw: Readonly<Record<string, number>> | undefined,
): Map<string, number> {
  const out = new Map<string, number>();
  if (raw === undefined || raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return out;
  }
  for (const key of Object.keys(raw)) {
    if (key.length === 0 || key !== key.trim() || isUnsafeBattleKey(key)) {
      continue;
    }
    const count = raw[key];
    if (typeof count === 'number' && Number.isFinite(count) && count >= 1) {
      out.set(key, Math.floor(count));
    }
  }
  return out;
}

export function serializeEnemyAdvantageHitsByUid(
  hits: ReadonlyMap<string, number>,
): Readonly<Record<string, number>> | undefined {
  if (hits.size === 0) {
    return undefined;
  }
  const keys: string[] = [];
  for (const [uid, count] of hits.entries()) {
    if (
      typeof uid === 'string' &&
      uid.length > 0 &&
      uid === uid.trim() &&
      !isUnsafeBattleKey(uid) &&
      Number.isSafeInteger(count) &&
      count >= 1
    ) {
      keys.push(uid);
    }
  }
  if (keys.length === 0) {
    return undefined;
  }
  keys.sort(compareCodeUnits);
  const out: Record<string, number> = {};
  for (const key of keys) {
    const val = hits.get(key);
    if (val !== undefined && Number.isSafeInteger(val) && val >= 1) {
      out[key] = val;
    }
  }
  return out;
}

function evaluateBondCondition(
  condition: PactConditionDef | null,
  targetEnemy: CreatureInstance | null,
  enemyShieldBroken: boolean,
  livingEnemyCount: number,
  enemyAdvantageHits: number,
  brokenEnemyUids?: readonly string[],
  enemyAdvantageHitsByUid?: Readonly<Record<string, number>>,
): boolean {
  if (condition === null || condition.kind === 'none') {
    return true;
  }
  if (condition.kind === 'shield_broken') {
    if (Array.isArray(brokenEnemyUids)) {
      return targetEnemy !== null && brokenEnemyUids.includes(targetEnemy.uid);
    }
    return enemyShieldBroken;
  }
  if (condition.kind === 'min_weakness') {
    return (targetEnemy?.weakness ?? 0) >= Math.max(1, Math.floor(condition.value ?? 1));
  }
  if (condition.kind === 'clear_adds') {
    return livingEnemyCount <= 1;
  }
  if (condition.kind === 'advantage_hits') {
    if (targetEnemy === null) {
      return false;
    }
    const required =
      condition.value !== undefined && Number.isFinite(condition.value)
        ? Math.max(1, Math.floor(condition.value))
        : 1;
    if (enemyAdvantageHitsByUid !== undefined && enemyAdvantageHitsByUid !== null && typeof enemyAdvantageHitsByUid === 'object' && !Array.isArray(enemyAdvantageHitsByUid)) {
      const rawPerEnemy = Object.prototype.hasOwnProperty.call(
        enemyAdvantageHitsByUid,
        targetEnemy.uid,
      )
        ? enemyAdvantageHitsByUid[targetEnemy.uid]
        : 0;
      const safePerEnemy =
        typeof rawPerEnemy === 'number' && Number.isFinite(rawPerEnemy)
          ? Math.max(0, Math.floor(rawPerEnemy))
          : 0;
      return safePerEnemy >= required;
    }
    const safeAdvantageHits = Number.isFinite(enemyAdvantageHits)
      ? Math.max(0, Math.floor(enemyAdvantageHits))
      : 0;
    return safeAdvantageHits >= required;
  }
  if (condition.kind === 'hp_below_pct') {
    if (targetEnemy === null || targetEnemy.maxHp <= 0) {
      return false;
    }
    return targetEnemy.hp * 100 < targetEnemy.maxHp * (condition.value ?? 50);
  }
  return false;
}

export function isBossTargetEnemy(
  isBossBattle: boolean,
  enemies: readonly CreatureInstance[],
  targetEnemy: CreatureInstance | null, bossUid?: string | null, hasBossState?: boolean,
): boolean {
  return resolveIsBossTargetEnemy(isBossBattle, enemies, targetEnemy, bossUid, hasBossState);
}

export function computePactFactors(
  targetEnemy: CreatureInstance | null,
  party: PartyState,
  floorHostility: number,
  isBoss: boolean,
  enemyShieldBroken: boolean,
  livingEnemyCount: number,
  content?: ContentPack,
  enemyAdvantageHits = 0,
  pactBonusBp = 0,
  brokenEnemyUids?: readonly string[],
  enemyAdvantageHitsByUid?: Readonly<Record<string, number>>, bossPhaseLockedForPact = false,
): PactFactors {
  try {
    let sameClanCount = 0;
    if (targetEnemy != null && Array.isArray(party?.members)) {
      const targetClan = targetEnemy.clan;
      const rawMembers = party.members;
      const mScan = rawMembers.length > MAX_SAFE_COMBAT_UNIT_SCAN ? MAX_SAFE_COMBAT_UNIT_SCAN : rawMembers.length;
      for (let i = 0; i < mScan; i += 1) {
        const member = rawMembers[i];
        if (member != null && Number.isFinite(member.hp) && member.hp > 0 && member.clan === targetClan) sameClanCount += 1;
      }
    }
    const speciesDef = targetEnemy != null ? findSafeSpeciesDef(targetEnemy.speciesId, content) : undefined;
    const baseBp =
      speciesDef?.basePactBp !== undefined && Number.isFinite(speciesDef.basePactBp)
        ? Math.max(0, Math.floor(speciesDef.basePactBp))
        : DEFAULT_BASE_PACT_BP;
    const weakness = targetEnemy?.weakness ?? 0;
    const safeFloorHostility = typeof floorHostility === 'number' && Number.isFinite(floorHostility) ? floorHostility : 0;
    const hostility = Math.max(0, safeFloorHostility + (targetEnemy?.hostility ?? 0));
    const weaknessBp = weakness * WEAKNESS_PACT_BP;
    const sameClanBp = sameClanCount * SAME_CLAN_PACT_BP;
    const hostilityPenaltyBp = hostility * HOSTILITY_PENALTY_BP;
    const safePactBonusBp = clampInt(pactBonusBp, -5000, 5000, 0);
    const chanceBp = clampInt(
      baseBp + weaknessBp + sameClanBp - hostilityPenaltyBp + safePactBonusBp,
      MIN_PACT_BP,
      MAX_PACT_BP,
    );
    const bondCondition: PactConditionDef | null =
      speciesDef?.bondCondition !== undefined
        ? cloneBondCondition(speciesDef.bondCondition)
        : isBoss
          ? { kind: 'shield_broken' }
          : null;
    const conditionMet = !bossPhaseLockedForPact && evaluateBondConditionSafe(
      bondCondition, targetEnemy ?? null, targetEnemy?.uid ?? '',
      enemyShieldBroken, livingEnemyCount, enemyAdvantageHits, brokenEnemyUids, enemyAdvantageHitsByUid,
    );
    return {
      weakness,
      sameClanCount,
      hostility,
      chanceBp,
      breakdown: {
        baseBp,
        weaknessBp,
        sameClanBp,
        hostilityPenaltyBp,
        ...(safePactBonusBp !== 0 ? { bonusBp: safePactBonusBp } : {}),
      },
      bondCondition,
      conditionMet,
    };
  } catch {
    return computePactFactorsHardened(
      targetEnemy, party, floorHostility, isBoss, enemyShieldBroken, livingEnemyCount,
      content, enemyAdvantageHits, pactBonusBp, brokenEnemyUids, enemyAdvantageHitsByUid, bossPhaseLockedForPact,
    );
  }
}

function makeSkillCooldownKey(actorUid: string, skillId: string): string {
  return `${actorUid}:${skillId}`;
}

function getSkillCooldownRemaining(
  cooldowns: Readonly<Record<string, number>>,
  actorUid: string,
  skillId: string,
): number {
  const key = makeSkillCooldownKey(actorUid, skillId);
  try {
    if (cooldowns == null || typeof cooldowns !== 'object' || Array.isArray(cooldowns) || !Object.prototype.hasOwnProperty.call(cooldowns, key)) return 0;
    const raw = cooldowns[key];
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
  } catch { return 0; }
}

function advanceSkillCooldownsBatch(
  cooldowns: Readonly<Record<string, number>>,
  newlyApplied: ReadonlyMap<string, number>,
): Readonly<Record<string, number>> {
  const next: Record<string, number> = {}; const safeCooldowns = snapshotSafeCooldownsRecord(cooldowns);
  for (const key of Object.keys(safeCooldowns)) {
    if (newlyApplied.has(key)) {
      continue;
    }
    const raw = safeCooldowns[key];
    const remaining = raw !== undefined && Number.isFinite(raw) ? Math.floor(raw) - 1 : 0;
    if (remaining > 0) {
      next[key] = remaining;
    }
  }
  for (const [key, turns] of newlyApplied.entries()) {
    if (Number.isFinite(turns) && turns > 0 && !isUnsafeAffixKey(key)) {
      next[key] = Math.floor(turns);
    }
  }
  return next;
}

function mergeActiveCooldowns(
  baseCooldowns: Readonly<Record<string, number>>,
  newlyApplied: ReadonlyMap<string, number>,
): Readonly<Record<string, number>> {
  const merged: Record<string, number> = snapshotSafeCooldownsRecord(baseCooldowns);
  if (newlyApplied.size === 0) {
    return merged;
  }
  for (const [key, turns] of newlyApplied.entries()) {
    if (Number.isFinite(turns) && turns > 0 && !isUnsafeAffixKey(key)) {
      merged[key] = Math.floor(turns);
    }
  }
  return merged;
}

export function createInitialBattleState(
  encounter: EncounterNode,
  enemyOrEnemies: CreatureInstance | readonly CreatureInstance[],
  party: PartyState,
  floorHostility: number,
  content?: ContentPack,
  relics?: readonly RelicInstance[], relicSynergyMode?: boolean, extraPactBonusBp = 0, bossState?: BossBattleState,
): BattleState {
  const prepared = prepareInitialBattleInputsSafe(
    encounter,
    enemyOrEnemies,
    party,
    floorHostility,
    relics,
    extraPactBonusBp, bossState,
  );
  const { isBoss, encounterId, enemies, livingEnemies, primaryEnemy, safeParty, nonNullPartyMembers, activePlayer, livingPartyCount, safeRelics, safeHostility, safeExtraPactBonusBp, safeBossState } = prepared;
  const relicProfile = computeRelicCombatProfile(safeRelics, activePlayer == null ? undefined : safeParty, content, relicSynergyMode);
  return {
    turn: 1,
    encounterId,
    enemies,
    enemyIntents: buildEnemyIntents(
      enemies,
      activePlayer,
      1,
      content,
      {},
      livingPartyCount,
      nonNullPartyMembers,
      relicProfile.defenseBp, safeBossState,
    ),
    enemyEnrageStacks: 0,
    enemyShieldBroken: false,
    enemyAdvantageHits: 0,
    skillCooldowns: {},
    pactAttempts: 0,
    maxPactAttempts: DEFAULT_MAX_PACT_ATTEMPTS,
    pactTargetUid: primaryEnemy?.uid ?? null,
    pactFactors: computePactFactors(
      primaryEnemy,
      safeParty,
      safeHostility,
      isBossTargetEnemy(isBoss, enemies, primaryEnemy, readSafeBossUid(safeBossState), safeBossState !== undefined),
      false,
      livingEnemies.length,
      content,
      0,
      relicProfile.pactBonusBp + safeExtraPactBonusBp, undefined, undefined, isBossPhaseLockedForPact(safeBossState, primaryEnemy),
    ),
    awaitingAction: 'player',
    isBoss, ...(safeBossState != null ? { bossState: safeBossState } : {}),
  };
}

function applyWeaknessToUnit(
  unit: CreatureInstance,
  rawGain: number,
  events: SimEvent[], weaknessAttemptedUids?: Set<string>,
): CreatureInstance {
  if (!Number.isFinite(unit.hp) || unit.hp <= 0 || !Number.isFinite(rawGain) || rawGain <= 0) {
    return unit;
  }
  weaknessAttemptedUids?.add(unit.uid); const addedWeakness = Math.min(
    Math.max(0, MAX_WEAKNESS_STACKS - unit.weakness),
    rawGain,
  );
  if (addedWeakness <= 0) {
    return unit;
  }
  const totalWeakness = unit.weakness + addedWeakness;
  events.push({
    type: 'weakness_applied',
    targetUid: unit.uid,
    stacks: addedWeakness,
    totalWeakness,
  });
  return {
    ...unit,
    weakness: totalWeakness,
  };
}

type PlayerTurnAction =
  | { readonly kind: 'use_skill'; readonly skillSpec: SkillSpec; readonly targetIdx: number }
  | { readonly kind: 'switch_active'; readonly toIndex: number }
  | { readonly kind: 'attempt_pact'; readonly targetIdx: number; readonly replaceSlotIndex?: number };

interface TurnQueueActor {
  readonly side: 'player' | 'enemy';
  readonly slotIndex: number;
  readonly uid: string;
  readonly spd: number;
}

function buildSpeedTurnQueue(
  partyMembers: readonly CreatureInstance[],
  activeIndex: number,
  enemies: readonly CreatureInstance[],
): readonly TurnQueueActor[] {
  const queue: TurnQueueActor[] = [];
  const activePlayer = partyMembers[activeIndex];
  if (activePlayer != null && Number.isFinite(activePlayer.hp) && activePlayer.hp > 0) {
    queue.push({
      side: 'player',
      slotIndex: activeIndex,
      uid: activePlayer.uid,
      spd: effectiveUnitSpd(activePlayer),
    });
  }
  for (let i = 0; i < enemies.length; i += 1) {
    const enemy = enemies[i];
    if (enemy != null && Number.isFinite(enemy.hp) && enemy.hp > 0) {
      queue.push({
        side: 'enemy',
        slotIndex: i,
        uid: enemy.uid,
        spd: effectiveUnitSpd(enemy),
      });
    }
  }
  // Deterministic speed order: SPD desc -> player wins speed ties -> ascending slotIndex
  queue.sort((a, b) => {
    const spdDiff = b.spd - a.spd;
    if (spdDiff !== 0) {
      return spdDiff;
    }
    if (a.side !== b.side) {
      return a.side === 'player' ? -1 : 1;
    }
    return a.slotIndex - b.slotIndex;
  });
  return queue;
}

function resolveSpeedOrderedBattleTurn(
  state: RunState,
  battle: BattleState,
  playerAction: PlayerTurnAction,
  nextTick: number,
  content?: ContentPack,
): RunState {
  const compactedTurn = compactSparseParty(state.party.members, state.party.activeIndex, playerAction.kind === 'switch_active' ? playerAction.toIndex : playerAction.kind === 'attempt_pact' && playerAction.replaceSlotIndex !== undefined && playerAction.replaceSlotIndex >= 0 ? playerAction.replaceSlotIndex : undefined, true);
  let partyMembers: readonly CreatureInstance[] = compactedTurn.members, activeIndex = compactedTurn.activeIndex;
  const compactedEnemies = compactSparseEnemies(battle.enemies, playerAction.kind === 'switch_active' ? undefined : playerAction.targetIdx, true); let enemies: readonly CreatureInstance[] = compactedEnemies.enemies;
  let rngState: RngState = state.rngState; const safeTurn = Number.isFinite(battle.turn) ? Math.max(1, Math.floor(battle.turn)) : 1; const safeMaxPactAttempts = Number.isFinite(battle.maxPactAttempts) ? Math.max(0, Math.floor(battle.maxPactAttempts)) : 0; const safeBattlesWon = Number.isFinite(state.stats.battlesWon) ? Math.max(0, Math.floor(state.stats.battlesWon)) : 0;
  let floorHostility = Number.isFinite(state.floorHostility) ? Math.min(1_000_000, Math.max(0, Math.floor(state.floorHostility))) : 0;
  let enemyEnrageStacks = Number.isFinite(battle.enemyEnrageStacks) ? Math.max(0, Math.floor(battle.enemyEnrageStacks)) : 0;
  let enemyShieldBroken = battle.enemyShieldBroken === true;
  let enemyAdvantageHits = Number.isFinite(battle.enemyAdvantageHits) ? Math.max(0, Math.floor(battle.enemyAdvantageHits)) : 0;
  let pactAttempts = Number.isFinite(battle.pactAttempts) ? Math.max(0, Math.floor(battle.pactAttempts)) : safeMaxPactAttempts;
  let codex: CodexSnapshot = readSafeStateCodex(state);
  let damageDealt = Number.isFinite(state.stats.damageDealt) ? Math.max(0, Math.floor(state.stats.damageDealt)) : 0;
  let damageTaken = Number.isFinite(state.stats.damageTaken) ? Math.max(0, Math.floor(state.stats.damageTaken)) : 0;
  let creaturesLost = Number.isFinite(state.stats.creaturesLost) ? Math.max(0, Math.floor(state.stats.creaturesLost)) : 0;
  let pactsAttempted = Number.isFinite(state.stats.pactsAttempted) ? Math.max(0, Math.floor(state.stats.pactsAttempted)) : 0;
  let pactsSucceeded = Number.isFinite(state.stats.pactsSucceeded) ? Math.max(0, Math.floor(state.stats.pactsSucceeded)) : 0;
  let newlyPactedSpeciesIds = Array.isArray(state.stats.newlyPactedSpeciesIds) ? state.stats.newlyPactedSpeciesIds : [];

  const newlyAppliedCooldowns = new Map<string, number>();
  const onHitTriggeredUids = new Set<string>();
  const triggeredOnceKeys = new Set<string>(Array.isArray(battle.triggeredOnceKeys) ? battle.triggeredOnceKeys.filter((k): k is string => typeof k === 'string') : []);
  const preserveLegacyShieldFallback = enemyShieldBroken && battle.brokenEnemyUids === undefined;
  const preserveLegacyAdvantageFallback = enemyAdvantageHits > 0 && battle.enemyAdvantageHitsByUid === undefined;
  const brokenEnemyUids = initBrokenEnemyUids(battle.brokenEnemyUids);
  const enemyAdvantageHitsByUid = initEnemyAdvantageHitsByUid(battle.enemyAdvantageHitsByUid); const hostilityReliefByUid = initHostilityReliefByUid(battle.hostilityReliefByUid);
  const events: SimEvent[] = [];
  const relicProfile = computeRelicCombatProfile(state.relics, partyMembers === state.party.members ? state.party : { ...state.party, members: partyMembers, activeIndex }, content, state.relicSynergyMode);
  const cadenceTargetRow = resolveEnemyTargetRow(safeTurn);
  const turnQueue = buildSpeedTurnQueue(partyMembers, activeIndex, enemies);
  let bossState: BossBattleState | undefined = battle.bossState ?? undefined;
  let bossUltPending = false; let bossPacted = false;
  let bossInterruptVulnProtected = 0; const weaknessAttemptedUids = new Set<string>();
  let nextRelics: readonly RelicInstance[] = state.relics;
  const bossChargingAtStart = bossState != null && bossState.charge != null && enemies.some((e) => e != null && e.uid === bossState?.bossUid && e.hp > 0); let activeBossSnap: BossActionSnapshot | null = null; const captureTurnBossSnap = (): BossActionSnapshot | null => { activeBossSnap = captureBossActionSnap(bossState, enemies, events.length, enemyAdvantageHitsByUid, weaknessAttemptedUids); return activeBossSnap; };
  const runBossPostAction = (snap: BossActionSnapshot | null): void => {
    const effectiveSnap = snap === null ? null : (activeBossSnap ?? snap); const weaknessAttemptedOnBoss = bossState != null && weaknessAttemptedUids.has(bossState.bossUid); weaknessAttemptedUids.clear(); const res = resolveBossPostAction({ bossState, snap: effectiveSnap, enemies, rngState, codex, damageDealt, events, enemyAdvantageHitsByUid, floor: state.floor, content, weaknessAttemptedOnBoss, protectedVulnerableStacks: bossInterruptVulnProtected });
    bossState = res.bossState; enemies = res.enemies; rngState = res.rngState; codex = res.codex; damageDealt = res.damageDealt; bossInterruptVulnProtected = res.cleansedDebuffs ? res.interruptVulnerableApplied : bossInterruptVulnProtected + res.interruptVulnerableApplied; activeBossSnap = captureBossActionSnap(bossState, enemies, events.length, enemyAdvantageHitsByUid, weaknessAttemptedUids);
  };

  const buildPassiveState = (): PassiveExecutionState => {
    const bossHpFloor = getBossHpFloor(bossState, enemies);
    return {
      partyMembers, activeIndex, enemies, enemyShieldBroken, enemyAdvantageHits,
      damageDealt, damageTaken, creaturesLost, activeFainted: false, events,
      onHitTriggeredUids, relics: state.relics, battleTurn: safeTurn,
      triggeredOnceKeys, brokenEnemyUids, enemyAdvantageHitsByUid, hostilityReliefByUid, weaknessAttemptedUids,
      ...(bossHpFloor !== undefined ? { bossHpFloor } : {}), ...(state.relicSynergyMode === true ? { relicSynergyMode: true } : {}),
    };
  };

  const applyPassiveState = (next: PassiveExecutionState): boolean => {
    partyMembers = next.partyMembers;
    enemies = syncEnemyRows(next.enemies);
    enemyShieldBroken = next.enemyShieldBroken;
    enemyAdvantageHits = next.enemyAdvantageHits;
    damageDealt = next.damageDealt;
    damageTaken = next.damageTaken;
    creaturesLost = next.creaturesLost;
    return next.activeFainted;
  };

  const makeGameoverState = (deathCause: string): RunState => {
    events.push({ type: 'phase_changed', from: 'battle', to: 'gameover' });
    return {
      ...state,
      tick: nextTick,
      rngState,
      phase: 'gameover',
      floorHostility,
      party: { ...state.party, members: partyMembers, activeIndex },
      codex,
      battle: null,
      stats: {
        ...state.stats, battlesWon: safeBattlesWon,
        pactsAttempted,
        pactsSucceeded,
        newlyPactedSpeciesIds,
        damageDealt,
        damageTaken,
        creaturesLost,
        deathFloor: Number.isFinite(state.floor) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(1, Math.floor(state.floor))) : 1,
        deathCause: resolveBossBattleDeathCause(battle.isBoss, enemies, deathCause, bossState?.bossUid),
      },
      lastEvents: events,
    };
  };

  const promoteReplacementIfNeeded = (): boolean => {
    if ((partyMembers[activeIndex]?.hp ?? 0) <= 0 && bossState != null && activeBossSnap !== null && partyMembers.some((member) => member.hp > 0)) { runBossPostAction(activeBossSnap); }
    while ((partyMembers[activeIndex]?.hp ?? 0) <= 0) {
      const nextAliveIdx = partyMembers.findIndex((member) => member.hp > 0);
      if (nextAliveIdx === -1) {
        return false;
      }
      const fromIndex = activeIndex;
      activeIndex = nextAliveIdx;
      partyMembers = syncPartyRows(partyMembers, activeIndex);
      if (Number.isInteger(fromIndex) && fromIndex >= 0 && fromIndex < partyMembers.length) events.push({ type: 'active_switched', fromIndex, toIndex: activeIndex });
      if (enemies.some((enemy) => enemy.hp > 0)) {
        const enterBossSnap = captureTurnBossSnap();
        const enterState = triggerUnitPassives({
          state: buildPassiveState(),
          ownerSide: 'player',
          ownerIndex: activeIndex,
          trigger: 'on_enter',
          depth: 0,
          content,
        });
        applyPassiveState(enterState); if (bossState != null && enterBossSnap !== null && partyMembers.some((member) => member.hp > 0)) { runBossPostAction(enterBossSnap); }
      }
    } return true; };

  const promoteReplacementOrGameover = (deathCause: string): RunState | null => {
    return promoteReplacementIfNeeded() ? null : makeGameoverState(deathCause);
  };

  for (const queueActor of turnQueue) {
    if (!enemies.some((enemy) => enemy.hp > 0) || !partyMembers.some((member) => member.hp > 0)) {
      break;
    }

    if (queueActor.side === 'player') {
      const currentActive = partyMembers[activeIndex];
      // If a faster enemy already KO'd the active beast before its speed slot, skip the KO'd beast's action.
      if (currentActive == null || currentActive.hp <= 0 || currentActive.uid !== queueActor.uid) {
        continue;
      }
      const bossSnap = captureTurnBossSnap();
      if (playerAction.kind === 'switch_active') {
        const incoming = partyMembers[compactedTurn.targetIndex];
        if (incoming == null || incoming.hp <= 0 || compactedTurn.targetIndex === activeIndex) {
          continue;
        }
        // Outgoing unit discharges any stored pending_echo before switching out
        const switchEchoMod = resolveAttackerRelicModifiers(state.relics, currentActive, currentActive.element, content, triggeredOnceKeys, state.relicSynergyMode);
        const switchEchoFloor = getBossHpFloor(bossState, enemies);
        const echoOut = dischargePendingEcho({
          sourceSide: 'player', sourceIndex: activeIndex, partyMembers, activeIndex, enemies,
          enemyShieldBroken, damageDealt, damageTaken, creaturesLost, events,
          echoDamageBp: switchEchoMod.echoDamageBp, brokenEnemyUids, weaknessAttemptedUids,
          breakWeaknessEnemyStacks: relicProfile.breakWeaknessEnemyStacks,
          breakWeaknessSelfStacks: relicProfile.breakWeaknessSelfStacks,
          ...(switchEchoFloor !== undefined ? { bossHpFloor: switchEchoFloor } : {}),
        });
        if (echoOut.discharged) {
          markOnceKeysConsumed(switchEchoMod.echoDamageOnceKeys, triggeredOnceKeys);
        }
        partyMembers = echoOut.partyMembers;
        enemies = syncEnemyRows(echoOut.enemies);
        enemyShieldBroken = echoOut.enemyShieldBroken;
        damageDealt = echoOut.damageDealt;
        damageTaken = echoOut.damageTaken;
        creaturesLost = echoOut.creaturesLost;

        if (echoOut.brokenTargetIndices.length > 0) {
          const breakState = triggerHitAndBreakPassives({
            state: buildPassiveState(),
            attackerSide: 'player',
            attackerIndex: activeIndex,
            brokenTargetIndices: echoOut.brokenTargetIndices,
            damagedTargetIndices: [],
            depth: 1,
            content,
          });
          const echoFainted = applyPassiveState(breakState);
          if (!partyMembers.some((member) => member.hp > 0)) {
            return makeGameoverState('passive_counter');
          }
          if ((partyMembers[compactedTurn.targetIndex]?.hp ?? 0) <= 0) {
            if (echoFainted) {
              const over = promoteReplacementOrGameover('passive_counter');
              if (over !== null) {
                return over;
              }
            }
            runBossPostAction(bossSnap);
            if (!enemies.some((enemy) => enemy.hp > 0)) {
              break;
            }
            continue;
          }
        }
        if (bossState != null && echoOut.discharged && partyMembers.some((member) => member.hp > 0)) { runBossPostAction(bossSnap); }
        const fromIndex = activeIndex;
        activeIndex = compactedTurn.targetIndex;
        partyMembers = syncPartyRows(partyMembers, activeIndex);
        if (Number.isInteger(fromIndex) && fromIndex >= 0 && fromIndex < partyMembers.length) events.push({ type: 'active_switched', fromIndex, toIndex: activeIndex });
        if (enemies.some((enemy) => enemy.hp > 0)) {
          const enterState = triggerUnitPassives({
            state: buildPassiveState(),
            ownerSide: 'player',
            ownerIndex: activeIndex,
            trigger: 'on_enter',
            depth: 0,
            content,
          });
          if (applyPassiveState(enterState)) {
            const over = promoteReplacementOrGameover('passive_counter');
            if (over !== null) {
              return over;
            }
          }
        }
        runBossPostAction(bossSnap);
        if (!enemies.some((enemy) => enemy.hp > 0)) {
          break;
        }
        continue;
      }

      if (playerAction.kind === 'use_skill') {
        const skillSpec = playerAction.skillSpec;
        let effectiveTargetIdx = compactedEnemies.targetIndex >= 0 ? compactedEnemies.targetIndex : playerAction.targetIdx;
        const requestedTarget = enemies[effectiveTargetIdx];
        if (requestedTarget == null || !Number.isFinite(requestedTarget.hp) || requestedTarget.hp <= 0) {
          effectiveTargetIdx = enemies.findIndex((enemy) => enemy != null && Number.isFinite(enemy.hp) && enemy.hp > 0);
        }
        const liveTargetBefore = effectiveTargetIdx !== -1 ? enemies[effectiveTargetIdx] : undefined;

        if (usesRealStackCost(skillSpec.cost) && !hasRequiredStacks(currentActive, liveTargetBefore, skillSpec.cost)) {
          events.push({ type: 'action_ignored', inputType: 'use_skill', reason: 'stacks_lost_mid_turn' });
          continue;
        }

        const attackerMod = resolveAttackerRelicModifiers(
          state.relics,
          currentActive,
          skillSpec.element,
          content,
          triggeredOnceKeys, state.relicSynergyMode,
        );
        const isRealStack = usesRealStackCost(skillSpec.cost);
        const chargeCost =
          skillSpec.cost.type === 'charge' || (skillSpec.cost.type === 'stacks' && !isRealStack)
            ? skillSpec.cost.amount
            : 0;
        const hpCost = computeSkillHpCost(
          currentActive,
          skillSpec.cost,
          attackerMod.selfHpCostDeltaBp,
        );
        if (hpCost > 0) {
          markOnceKeysConsumed(attackerMod.selfHpCostOnceKeys, triggeredOnceKeys);
        }
        const cooldownTurns = skillSpec.cost.type === 'cooldown' ? skillSpec.cost.amount : 0;
        if (cooldownTurns > 0) {
          newlyAppliedCooldowns.set(
            makeSkillCooldownKey(currentActive.uid, skillSpec.skillId),
            cooldownTurns,
          );
        }

        const hasStructuredEffects = skillSpec.effects !== undefined && skillSpec.effects.length > 0;
        // Clamp recoil to >= 1 HP if a faster enemy chipped HP before the player's speed slot.
        const spentHp = hpCost > 0 ? Math.max(1, currentActive.hp - hpCost) : currentActive.hp;
        const actualHpRecoil = currentActive.hp - spentHp;
        if (actualHpRecoil > 0) {
          events.push({
            type: 'status_damage',
            targetUid: currentActive.uid,
            statusId: 'ember_recoil',
            damage: actualHpRecoil,
            blockedByShield: 0,
            remainingHp: spentHp,
            stacks: getStatusStacks(currentActive, STATUS_EMBER),
          });
        }
        const chargeAfterSpend =
          chargeCost > 0 ? Math.max(0, currentActive.charge - chargeCost) : currentActive.charge;
        let spentActor: CreatureInstance = {
          ...currentActive,
          hp: spentHp,
          charge: hasStructuredEffects
            ? chargeAfterSpend
            : applyPostCastChargeGain({ ...currentActive, charge: chargeAfterSpend }, skillSpec).charge,
        };
        if (isRealStack && !stacksConsumedByDetonate(skillSpec) && skillSpec.cost.statusId !== undefined) {
          if (skillSpec.cost.from === 'self') {
            const rem = Math.max(0, getStatusStacks(spentActor, skillSpec.cost.statusId) - skillSpec.cost.amount);
            spentActor = setStatusStacks(spentActor, skillSpec.cost.statusId, rem);
          } else if (effectiveTargetIdx !== -1 && liveTargetBefore !== undefined) {
            const rem = Math.max(0, getStatusStacks(liveTargetBefore, skillSpec.cost.statusId) - skillSpec.cost.amount);
            enemies = enemies.map((enemy, idx) =>
              idx === effectiveTargetIdx ? setStatusStacks(enemy, skillSpec.cost.statusId!, rem) : enemy,
            );
          }
        }
        partyMembers = partyMembers.map((member, idx) =>
          idx === activeIndex ? spentActor : member,
        );

        if (hasStructuredEffects && skillSpec.effects !== undefined) {
          const structuredTargetIndices =
            skillSpec.target === 'enemy_all'
              ? enemies.reduce<number[]>((acc, enemy, idx) => {
                  if (enemy.hp > 0) acc.push(idx);
                  return acc;
                }, [])
              : effectiveTargetIdx !== -1
                ? [effectiveTargetIdx]
                : [];
          const res = executeStructuredSkillEffects({
            casterSide: 'player',
            casterIndex: activeIndex,
            skillId: skillSpec.skillId,
            skillElement: skillSpec.element,
            ...(skillSpec.clan !== undefined ? { skillClan: skillSpec.clan } : {}),
            skillTarget: skillSpec.target,
            ...(skillSpec.rowTarget !== undefined ? { rowTarget: skillSpec.rowTarget } : {}),
            targetIndices: structuredTargetIndices,
            effects: skillSpec.effects,
            partyMembers,
            activeIndex,
            enemies,
            enemyShieldBroken,
            enemyAdvantageHits,
            damageDealt,
            damageTaken,
            creaturesLost,
            events,
            offenseBp: attackerMod.offenseBp,
            permanentOffenseBp: attackerMod.permanentOffenseBp, permanentOffenseDeltaBp: attackerMod.permanentOffenseDeltaBp,
            detonateOffenseBp: attackerMod.detonateOffenseBp,
            permanentDetonateOffenseBp: attackerMod.permanentDetonateOffenseBp, permanentDetonateOffenseDeltaBp: attackerMod.permanentDetonateOffenseDeltaBp,
            echoRatioDeltaBp: attackerMod.echoRatioDeltaBp,
            statusBonusByStatusId: attackerMod.statusBonusByStatusId,
            statusBonusEntriesByStatusId: attackerMod.statusBonusEntriesByStatusId,
            directDamageOnceKeys: attackerMod.directDamageOnceKeys, directDamageOnceEntries: attackerMod.directDamageOnceEntries,
            detonateDamageOnceKeys: attackerMod.detonateDamageOnceKeys, detonateDamageOnceEntries: attackerMod.detonateDamageOnceEntries,
            echoRatioOnceKeys: attackerMod.echoRatioOnceKeys,
            triggeredOnceKeys,
            brokenEnemyUids, weaknessAttemptedUids,
            enemyAdvantageHitsByUid, hostilityReliefByUid,
            breakWeaknessEnemyStacks: relicProfile.breakWeaknessEnemyStacks,
            breakWeaknessSelfStacks: relicProfile.breakWeaknessSelfStacks,
            ...(getBossHpFloor(bossState, enemies) !== undefined ? { bossHpFloor: getBossHpFloor(bossState, enemies)! } : {}),
            ...(content !== undefined
              ? {
                  onImmediateBreakOrHit: (snap) => {
                    const cascadeFloor = getBossHpFloor(bossState, snap.enemies);
                    return triggerHitAndBreakPassives({
                      state: {
                        partyMembers: snap.partyMembers,
                        activeIndex,
                        enemies: snap.enemies,
                        enemyShieldBroken: snap.enemyShieldBroken,
                        enemyAdvantageHits: snap.enemyAdvantageHits,
                        damageDealt: snap.damageDealt,
                        damageTaken: snap.damageTaken,
                        creaturesLost: snap.creaturesLost,
                        activeFainted: snap.activeFainted,
                        events,
                        onHitTriggeredUids,
                        relics: state.relics,
                        battleTurn: safeTurn,
                        triggeredOnceKeys,
                        brokenEnemyUids, weaknessAttemptedUids,
                        enemyAdvantageHitsByUid, hostilityReliefByUid,
                        ...(cascadeFloor !== undefined ? { bossHpFloor: cascadeFloor } : {}), ...(state.relicSynergyMode === true ? { relicSynergyMode: true } : {}),
                      },
                      attackerSide: 'player',
                      attackerIndex: activeIndex,
                      brokenTargetIndices: snap.brokenTargetIndices,
                      damagedTargetIndices: snap.damagedTargetIndices,
                      depth: 1,
                      content,
                    });
                  },
                }
              : {}),
          });
          partyMembers = res.partyMembers.map((member, idx) =>
            idx === activeIndex ? applyPostCastChargeGain(member, skillSpec) : member,
          );
          enemies = res.enemies;
          damageDealt = res.damageDealt;
          if (
            isRealStack &&
            stacksConsumedByDetonate(skillSpec) &&
            skillSpec.cost.statusId !== undefined &&
            skillSpec.cost.from !== undefined
          ) {
            const detonated = countDetonatedStacksForCost(
              res.consumedByDetonate,
              skillSpec.cost.from,
              skillSpec.cost.statusId,
              effectiveTargetIdx !== -1 ? effectiveTargetIdx : undefined,
            );
            const unpaid = Math.max(0, skillSpec.cost.amount - detonated);
            if (unpaid > 0) {
              if (skillSpec.cost.from === 'self') {
                partyMembers = partyMembers.map((member, idx) =>
                  idx === activeIndex
                    ? setStatusStacks(
                        member,
                        skillSpec.cost.statusId!,
                        Math.max(0, getStatusStacks(member, skillSpec.cost.statusId!) - unpaid),
                      )
                    : member,
                );
              } else if (effectiveTargetIdx !== -1) {
                enemies = enemies.map((enemy, idx) =>
                  idx === effectiveTargetIdx
                    ? setStatusStacks(
                        enemy,
                        skillSpec.cost.statusId!,
                        Math.max(0, getStatusStacks(enemy, skillSpec.cost.statusId!) - unpaid),
                      )
                    : enemy,
                );
              }
            }
          }
          if (!res.activeFainted && res.hitTargetUids.length > 0) {
            const onHitHooks = applyPlayerOnHitRelicAndAffixHooks({
              partyMembers,
              activeIndex,
              enemies,
              hitTargetUids: res.hitTargetUids,
              attackerMod,
              events,
              triggeredOnceKeys, weaknessAttemptedUids,
            });
            partyMembers = onHitHooks.partyMembers;
            enemies = onHitHooks.enemies;
          }
          enemies = syncEnemyRows(enemies);
          enemyShieldBroken = res.enemyShieldBroken;
          enemyAdvantageHits = res.enemyAdvantageHits;
          damageTaken = res.damageTaken;
          creaturesLost = res.creaturesLost;

          if (res.activeFainted) {
            const over = promoteReplacementOrGameover(
              enemies[effectiveTargetIdx]?.speciesId ?? 'passive_counter',
            );
            if (over !== null) {
              return over;
            }
          }
          if (res.brokenTargetIndices.length > 0 || res.damagedTargetIndices.length > 0) {
            const cascade = triggerHitAndBreakPassives({
              state: buildPassiveState(),
              attackerSide: 'player',
              attackerIndex: activeIndex,
              brokenTargetIndices: res.brokenTargetIndices,
              damagedTargetIndices: res.damagedTargetIndices,
              depth: 1,
              content,
            });
            if (applyPassiveState(cascade)) {
              const over = promoteReplacementOrGameover(
                enemies[effectiveTargetIdx]?.speciesId ?? 'passive_counter',
              );
              if (over !== null) {
                return over;
              }
            }
          }

          runBossPostAction(bossSnap);
          if (!enemies.some((enemy) => enemy.hp > 0)) {
            break;
          }
          continue;
        }

        const resolveLegacyWeaknessBonus = (): number =>
          consumeRelicStatusBonus(
            attackerMod.statusBonusByStatusId,
            attackerMod.statusBonusEntriesByStatusId,
            'enemy',
            'weakness',
            triggeredOnceKeys,
          );

        if (skillSpec.effect === 'shield') {
          const shieldGain = Math.max(1, skillSpec.power);
          if (skillSpec.target === 'ally_all') {
            partyMembers = partyMembers.map((member) =>
              member.hp > 0 ? { ...member, shield: member.shield + shieldGain } : member,
            );
          } else {
            // Both self/ally_active and enemy_active shield skills (e.g., corrode_siphon) shield the caster, never the foe.
            partyMembers = partyMembers.map((member, idx) =>
              idx === activeIndex ? { ...member, shield: member.shield + shieldGain } : member,
            );
          }
          if (skillSpec.weaknessStacks > 0 && effectiveTargetIdx !== -1) {
            const weakTargetIndices =
              skillSpec.target === 'enemy_all'
                ? enemies.reduce<number[]>((acc, enemy, idx) => {
                    if (enemy.hp > 0) acc.push(idx);
                    return acc;
                  }, [])
                : [effectiveTargetIdx];
            const hasLivingWeakTarget = weakTargetIndices.some((idx) => (enemies[idx]?.hp ?? 0) > 0);
            const legacyWeaknessBonus = hasLivingWeakTarget ? resolveLegacyWeaknessBonus() : 0;
            const updated = [...enemies];
            for (const idx of weakTargetIndices) {
              const enemy = updated[idx];
              if (enemy !== undefined && enemy.hp > 0) {
                updated[idx] = applyWeaknessToUnit(
                  enemy,
                  skillSpec.weaknessStacks + legacyWeaknessBonus,
                  events, weaknessAttemptedUids,
                );
              }
            }
            enemies = updated;
          }
        } else if (skillSpec.effect === 'heal') {
          const healPower = Math.max(1, skillSpec.power);
          if (skillSpec.target === 'ally_all') {
            partyMembers = partyMembers.map((member) => {
              if (member.hp <= 0 || member.hp >= member.maxHp) {
                return member;
              }
              const amount = Math.min(member.maxHp - member.hp, healPower);
              if (amount <= 0) {
                return member;
              }
              const resultingHp = member.hp + amount;
              events.push({
                type: 'heal_resolved',
                actorUid: spentActor.uid,
                targetUid: member.uid,
                amount,
                resultingHp,
              });
              return { ...member, hp: resultingHp };
            });
          } else {
            const selfNow = partyMembers[activeIndex];
            if (selfNow !== undefined && selfNow.hp > 0 && selfNow.hp < selfNow.maxHp) {
              const amount = Math.min(selfNow.maxHp - selfNow.hp, healPower);
              if (amount > 0) {
                const resultingHp = selfNow.hp + amount;
                events.push({
                  type: 'heal_resolved',
                  actorUid: spentActor.uid,
                  targetUid: selfNow.uid,
                  amount,
                  resultingHp,
                });
                partyMembers = partyMembers.map((member, idx) =>
                  idx === activeIndex ? { ...member, hp: resultingHp } : member,
                );
              }
            }
          }
        } else if (skillSpec.effect === 'apply_weakness') {
          if (effectiveTargetIdx !== -1) {
            const weakTargetIndices =
              skillSpec.target === 'enemy_all'
                ? enemies.reduce<number[]>((acc, enemy, idx) => {
                    if (enemy.hp > 0) acc.push(idx);
                    return acc;
                  }, [])
                : [effectiveTargetIdx];
            const hasLivingWeakTarget = weakTargetIndices.some((idx) => (enemies[idx]?.hp ?? 0) > 0);
            const stacks =
              Math.max(1, skillSpec.weaknessStacks) +
              (hasLivingWeakTarget ? resolveLegacyWeaknessBonus() : 0);
            const updated = [...enemies];
            for (const idx of weakTargetIndices) {
              const enemy = updated[idx];
              if (enemy !== undefined && enemy.hp > 0) {
                updated[idx] = applyWeaknessToUnit(enemy, stacks, events, weaknessAttemptedUids);
              }
            }
            enemies = updated;
          }
        } else if (skillSpec.effect === 'apply_status' && skillSpec.power <= 0) {
          // Pure status-only skill (power 0): apply optional weaknessStacks without phantom damage.
          if (skillSpec.weaknessStacks > 0 && effectiveTargetIdx !== -1) {
            const weakTargetIndices =
              skillSpec.target === 'enemy_all'
                ? enemies.reduce<number[]>((acc, enemy, idx) => {
                    if (enemy.hp > 0) acc.push(idx);
                    return acc;
                  }, [])
                : [effectiveTargetIdx];
            const hasLivingWeakTarget = weakTargetIndices.some((idx) => (enemies[idx]?.hp ?? 0) > 0);
            const legacyWeaknessBonus = hasLivingWeakTarget ? resolveLegacyWeaknessBonus() : 0;
            const updated = [...enemies];
            for (const idx of weakTargetIndices) {
              const enemy = updated[idx];
              if (enemy !== undefined && enemy.hp > 0) {
                updated[idx] = applyWeaknessToUnit(
                  enemy,
                  skillSpec.weaknessStacks + legacyWeaknessBonus,
                  events, weaknessAttemptedUids,
                );
              }
            }
            enemies = updated;
          }
        } else if (effectiveTargetIdx !== -1) {
          const isStripShield = skillSpec.effect === 'strip_shield';
          const hitIndices =
            skillSpec.target === 'enemy_all'
              ? enemies.reduce<number[]>((acc, enemy, idx) => {
                  if (enemy.hp > 0) acc.push(idx);
                  return acc;
                }, [])
              : [effectiveTargetIdx];
          const updated = [...enemies];
          const legacyBroken: number[] = [];
          const legacyDamaged: number[] = [];
          const legacyHitTargetUids: string[] = [];
          let legacyAttackWeakBonus: number | undefined;

          for (const idx of hitIndices) {
            const target = updated[idx];
            if (target === undefined || target.hp <= 0) {
              continue;
            }
            const calc = calculateAttackDamage(
              spentActor.atk,
              skillSpec.power,
              skillSpec.element,
              target.def,
              target.element,
              target.row,
              attackerMod.offenseBp,
            );
            legacyHitTargetUids.push(target.uid);
            const dmg = applyDamageToUnit(target, calc.totalDamage, isStripShield, getBossHpFloor(bossState, updated));
            let updatedEnemy = dmg.updatedTarget;
            damageDealt += dmg.hpDamage;
            events.push({
              type: 'attack_resolved',
              actorUid: spentActor.uid,
              targetUid: target.uid,
              skillId: skillSpec.skillId,
              damage: dmg.hpDamage,
              relation: calc.relation,
              isCrit: false,
              blockedByShield: dmg.blockedByShield,
            });

            if (dmg.shieldBroken) {
              enemyShieldBroken = true;
              brokenEnemyUids.add(target.uid);
              legacyBroken.push(idx);
              events.push({ type: 'shield_broken', targetUid: target.uid });
              if (relicProfile.breakWeaknessSelfStacks > 0) {
                const selfNow = partyMembers[activeIndex];
                if (selfNow !== undefined && selfNow.hp > 0) {
                  const weakenedSelf = applyWeaknessToUnit(
                    selfNow,
                    relicProfile.breakWeaknessSelfStacks,
                    events,
                  );
                  partyMembers = partyMembers.map((member, mIdx) =>
                    mIdx === activeIndex ? weakenedSelf : member,
                  );
                }
              }
            }

            if (calc.relation === 'advantage') {
              enemyAdvantageHits += 1;
              enemyAdvantageHitsByUid.set(
                target.uid,
                (enemyAdvantageHitsByUid.get(target.uid) ?? 0) + 1,
              );
            }

            // Stack weakness cleanly on surviving enemies via explicit skill weakness (+N + relic/affix bonus) and break-weakness relics (Option B: no universal free WuXing/shield-break weakness).
            if (!dmg.fainted && updatedEnemy.hp > 0) {
              let skillWeakGain = 0;
              if (skillSpec.weaknessStacks > 0) {
                if (legacyAttackWeakBonus === undefined) {
                  legacyAttackWeakBonus = resolveLegacyWeaknessBonus();
                }
                skillWeakGain = skillSpec.weaknessStacks + legacyAttackWeakBonus;
              }
              const rawWeaknessGain =
                skillWeakGain + (dmg.shieldBroken ? relicProfile.breakWeaknessEnemyStacks : 0);
              updatedEnemy = applyWeaknessToUnit(updatedEnemy, rawWeaknessGain, events, weaknessAttemptedUids);
              if (dmg.hpDamage > 0) {
                legacyDamaged.push(idx);
              }
            }

            if (dmg.fainted) {
              events.push({ type: 'unit_fainted', uid: target.uid, side: 'enemy' });
            }

            updated[idx] = updatedEnemy;
          }

          enemies = syncEnemyRows(updated);
          if (legacyHitTargetUids.length > 0) {
            markOnceKeysConsumed(attackerMod.directDamageOnceKeys, triggeredOnceKeys);
          }
          if (content !== undefined && (legacyBroken.length > 0 || legacyDamaged.length > 0)) {
            const cascade = triggerHitAndBreakPassives({
              state: buildPassiveState(),
              attackerSide: 'player',
              attackerIndex: activeIndex,
              brokenTargetIndices: legacyBroken,
              damagedTargetIndices: legacyDamaged,
              depth: 1,
              content,
            });
            if (applyPassiveState(cascade)) {
              const over = promoteReplacementOrGameover(
                enemies[effectiveTargetIdx]?.speciesId ?? 'passive_counter',
              );
              if (over !== null) {
                return over;
              }
            }
          }
          if (
            legacyHitTargetUids.length > 0 &&
            partyMembers[activeIndex]?.uid === spentActor.uid &&
            (partyMembers[activeIndex]?.hp ?? 0) > 0
          ) {
            const legacyOnHit = applyPlayerOnHitRelicAndAffixHooks({
              partyMembers,
              activeIndex,
              enemies,
              hitTargetUids: legacyHitTargetUids,
              attackerMod,
              events,
              triggeredOnceKeys, weaknessAttemptedUids,
            });
            partyMembers = legacyOnHit.partyMembers;
            enemies = syncEnemyRows(legacyOnHit.enemies);
          }
        }

        runBossPostAction(bossSnap);
        if (!enemies.some((enemy) => enemy.hp > 0)) {
          break;
        }
        continue;
      }

      // playerAction.kind === 'attempt_pact'
      const targetIdx = compactedEnemies.targetIndex >= 0 ? compactedEnemies.targetIndex : playerAction.targetIdx;
      const target = enemies[targetIdx];
      if (target == null || !Number.isFinite(target.hp) || target.hp <= 0) {
        continue;
      }
      const livePartyState: PartyState = {
        ...state.party,
        members: partyMembers,
        activeIndex,
      };
      const livingEnemyCount = enemies.filter((enemy) => enemy.hp > 0).length;
      const livePactBonusBp = computeRelicCombatProfile(
        state.relics,
        livePartyState,
        content, state.relicSynergyMode,
      ).pactBonusBp;
      const factors = computePactFactors(
        target,
        livePartyState,
        floorHostility,
        isBossTargetEnemy(battle.isBoss, enemies, target, bossState?.bossUid, isBossStateRecord(bossState)),
        enemyShieldBroken,
        livingEnemyCount,
        content,
        enemyAdvantageHits,
        livePactBonusBp + getEliteTrialPactBonusBp(battle),
        preserveLegacyShieldFallback ? undefined : serializeBrokenEnemyUids(brokenEnemyUids),
        preserveLegacyAdvantageFallback
          ? undefined
          : serializeEnemyAdvantageHitsByUid(enemyAdvantageHitsByUid),
        isBossPhaseLockedForPact(bossState, target), );
      if (!factors.conditionMet) {
        events.push({ type: 'action_ignored', inputType: 'attempt_pact', reason: 'pact_condition_invalidated_mid_turn' });
        continue;
      }
      const cursor = createRngCursor(rngState);
      const rollBp = cursor.nextUint32() % 10000;
      const succeeded = rollBp < factors.chanceBp;
      pactAttempts += 1;
      pactsAttempted += 1;

      events.push({
        type: 'pact_attempted',
        speciesId: target.speciesId,
        targetUid: target.uid,
        chanceBp: factors.chanceBp,
      });

      if (succeeded) {
        events.push({
          type: 'pact_resolved',
          speciesId: target.speciesId,
          succeeded: true,
          chanceBp: factors.chanceBp,
          enraged: false,
        });

        const encounterNode = state.dungeon.encounters.find((e) => e != null && e.id === battle.encounterId) ?? (battle.eliteTrialId !== undefined ? { id: battle.eliteTrialId, speciesId: target.speciesId, pos: state.dungeon.playerPos, tier: 'elite' as const, aiState: 'idle' as const, aggroRadius: 0, resolved: false } : undefined);
        const allowAffixRoll = partyMembers.some((member) => Array.isArray(member.affixes) && member.affixes.length > 0);
        let recruited: CreatureInstance | null = null;

        if (partyMembers.length < state.party.maxSize) {
          recruited = createRecruitedCreature(
            target,
            encounterNode,
            state.floor,
            cursor.nextUint32(),
            () => cursor.nextUint32(),
            state.relics,
            readSafeCodexGlobalBonusBp(codex),
            content,
            allowAffixRoll,
          );
          partyMembers = syncPartyRows([...partyMembers, recruited], activeIndex);
        } else {
          const replaceIdx = selectFullPartyReplacementSlot(
            partyMembers,
            activeIndex,
            target,
            playerAction.replaceSlotIndex === -1 ? -1 : playerAction.replaceSlotIndex !== undefined ? (compactedTurn.targetIndex >= 0 ? compactedTurn.targetIndex : undefined) : undefined,
            content,
          );
          if (replaceIdx >= 0 && replaceIdx < partyMembers.length) {
            recruited = createRecruitedCreature(
              target,
              encounterNode,
              state.floor,
              cursor.nextUint32(),
              () => cursor.nextUint32(),
              state.relics,
              readSafeCodexGlobalBonusBp(codex),
              content,
              allowAffixRoll,
            );
            const replacedMembers = partyMembers.map((member, idx) =>
              idx === replaceIdx ? recruited! : member,
            );
            partyMembers = syncPartyRows(replacedMembers, activeIndex);
          }
        }

        const discoveredForCodex = recruited !== null ? recruited.affixes : target.affixes;
        const codexUpdate = recordSpeciesPacted(codex, target.speciesId, discoveredForCodex);
        codex = codexUpdate.codex;
        if (codexUpdate.isNewlyPacted && !newlyPactedSpeciesIds.includes(target.speciesId)) {
          newlyPactedSpeciesIds = [...newlyPactedSpeciesIds, target.speciesId];
        }
        pactsSucceeded += 1;

        rngState = cursor.getState();
        if (bossState != null && target.uid === bossState.bossUid) {
          bossPacted = true; bossState = { ...bossState, bossPacted: true, charge: null, turnsSinceCharge: 0 };
        }
        enemies = syncEnemyRows(
          enemies.map((enemy, idx) =>
            idx === targetIdx ? { ...enemy, hp: 0, shield: 0 } : enemy,
          ),
        );
        runBossPostAction(bossSnap);
        if (!enemies.some((enemy) => enemy.hp > 0)) {
          break;
        }
      } else {
        // Failed pact enrages the target: ATK +25% (min +2), DEF +15% (min +1), hostility +15, floorHostility +5.
        const enragedAtk = Math.max(
          target.atk + 2,
          Math.floor((target.atk * PACT_FAIL_ATK_MULT_BP) / 10000),
        );
        const enragedDef = Math.max(
          target.def + 1,
          Math.floor((target.def * PACT_FAIL_DEF_MULT_BP) / 10000),
        );
        const enragedTarget: CreatureInstance = applyEnemyHostilityDelta({
          ...target,
          atk: enragedAtk,
          def: enragedDef,
        }, PACT_FAIL_ENEMY_HOSTILITY_DELTA, hostilityReliefByUid);
        // Banked relief absorbs pact-fail hostility before enemy hostility rises.
        enemies = enemies.map((enemy, idx) => (idx === targetIdx ? enragedTarget : enemy));
        floorHostility = Math.min(1_000_000, floorHostility + PACT_FAIL_FLOOR_HOSTILITY_DELTA);
        enemyEnrageStacks += 1;
        rngState = cursor.getState();

        events.push({
          type: 'pact_resolved',
          speciesId: target.speciesId,
          succeeded: false,
          chanceBp: factors.chanceBp,
          enraged: true,
        });
      }
      continue;
    }

    // Enemy turn execution in its exact speed slot
    const enemy = enemies[queueActor.slotIndex];
    if (enemy == null || enemy.hp <= 0) {
      continue;
    }
    if (bossState != null && queueActor.uid === bossState.bossUid && bossChargingAtStart) {
      if (isBossReleasingUltimateThisTurn(bossState, enemies)) bossUltPending = true;
      continue;
    }
    const activeMember = partyMembers[activeIndex];
    if (activeMember == null || activeMember.hp <= 0) {
      break;
    }
    const enemyBossSnap = captureTurnBossSnap();

    const livingPartyCount = partyMembers.filter((member) => member != null && member.hp > 0).length;
    const effectiveCooldowns = mergeActiveCooldowns(readSafeBattleCooldowns(battle), newlyAppliedCooldowns);
    // R16 1.1: During `switch_active`, honor each enemy's turn-start telegraphed intent whenever
    // that skill is still owned and legal for the enemy against the current target; fall back to
    // `selectEnemySkill` only when the telegraphed intent is absent, unowned, or no longer legal.
    let spec: SkillSpec | undefined;
    if (playerAction.kind === 'switch_active' && Array.isArray(battle.enemyIntents)) {
      const telegraphedIntent = battle.enemyIntents.find(
        (intent) => intent !== undefined && intent !== null && intent.actorUid === enemy.uid,
      );
      if (telegraphedIntent !== undefined) {
        const ownsTelegraphedSkill =
          Array.isArray(enemy.skillIds) && enemy.skillIds.length > 0
            ? enemy.skillIds.includes(telegraphedIntent.skillId)
            : telegraphedIntent.skillId === DEFAULT_SKILL_ID;
        if (ownsTelegraphedSkill) {
          const telegraphedSpec = resolveSkillSpecById(enemy, telegraphedIntent.skillId, content);
          const telegraphedTarget = resolveEnemyPrimaryTargetForSpec(
            partyMembers,
            activeMember,
            telegraphedSpec,
          ).target;
          if (
            isSkillLegalForUnit(enemy, telegraphedSpec, effectiveCooldowns, telegraphedTarget)
          ) {
            spec = telegraphedSpec;
          }
        }
      }
    }
    if (spec === undefined) {
      spec = selectEnemySkill(
        enemy,
        enemies,
        activeMember,
        livingPartyCount,
        effectiveCooldowns,
        content,
        partyMembers,
        relicProfile.defenseBp,
      );
    }
    const resolvedEnemyTarget = resolveEnemyPrimaryTargetForSpec(partyMembers, activeMember, spec);
    const enemyPrimaryTargetIdx =
      resolvedEnemyTarget.targetIdx >= 0 ? resolvedEnemyTarget.targetIdx : activeIndex;
    const enemyPrimaryTarget = partyMembers[enemyPrimaryTargetIdx] ?? activeMember;

    const enemyIsRealStack = usesRealStackCost(spec.cost);
    const enemyChargeCost =
      spec.cost.type === 'charge' || (spec.cost.type === 'stacks' && !enemyIsRealStack)
        ? spec.cost.amount
        : 0;
    const enemyHpCost = computeSkillHpCost(enemy, spec.cost);
    const enemyCooldownTurns = spec.cost.type === 'cooldown' ? spec.cost.amount : 0;
    if (enemyCooldownTurns > 0) {
      newlyAppliedCooldowns.set(makeSkillCooldownKey(enemy.uid, spec.skillId), enemyCooldownTurns);
    }
    const enemyHasStructuredEffects = spec.effects !== undefined && spec.effects.length > 0;
    const spentEnemyHp = enemyHpCost > 0 ? Math.max(1, bossState?.bossUid === enemy.uid && enemy.hp >= (getBossHpFloor(bossState, enemies)?.minHp ?? 1) ? (getBossHpFloor(bossState, enemies)?.minHp ?? 1) : 1, enemy.hp - enemyHpCost) : enemy.hp;
    const actualEnemyRecoil = enemy.hp - spentEnemyHp;
    if (actualEnemyRecoil > 0) {
      events.push({
        type: 'status_damage',
        targetUid: enemy.uid,
        statusId: 'ember_recoil',
        damage: actualEnemyRecoil,
        blockedByShield: 0,
        remainingHp: spentEnemyHp,
        stacks: getStatusStacks(enemy, STATUS_EMBER),
      });
    }
    const enemyChargeAfterSpend =
      enemyChargeCost > 0 ? Math.max(0, enemy.charge - enemyChargeCost) : enemy.charge;
    let spentEnemy: CreatureInstance = {
      ...enemy,
      hp: spentEnemyHp,
      charge: enemyHasStructuredEffects
        ? enemyChargeAfterSpend
        : applyPostCastChargeGain({ ...enemy, charge: enemyChargeAfterSpend }, spec).charge,
    };
    if (enemyIsRealStack && !stacksConsumedByDetonate(spec) && spec.cost.statusId !== undefined) {
      if (spec.cost.from === 'self') {
        const rem = Math.max(0, getStatusStacks(spentEnemy, spec.cost.statusId) - spec.cost.amount);
        spentEnemy = setStatusStacks(spentEnemy, spec.cost.statusId, rem);
      } else {
        const rem = Math.max(
          0,
          getStatusStacks(enemyPrimaryTarget, spec.cost.statusId) - spec.cost.amount,
        );
        partyMembers = partyMembers.map((member, idx) =>
          idx === enemyPrimaryTargetIdx ? setStatusStacks(member, spec.cost.statusId!, rem) : member,
        );
      }
    }
    enemies = enemies.map((unit, idx) => (idx === queueActor.slotIndex ? spentEnemy : unit));

    if (enemyHasStructuredEffects && spec.effects !== undefined) {
      const targetRow: BattleRow | 'all' =
        spec.target === 'enemy_all' ? 'all' : spec.rowTarget === 'back' ? 'back' : 'front';
      const structuredTargetIndices: number[] =
        targetRow === 'all'
          ? [
              activeIndex,
              ...partyMembers.reduce<number[]>((acc, m, idx) => {
                if (idx !== activeIndex && m.hp > 0) acc.push(idx);
                return acc;
              }, []),
            ]
          : targetRow === 'back'
            ? [...resolveRowTargetIndices(partyMembers, spec.target, 'back')]
            : [activeIndex];
      const immediateBreakTargetUids = new Set<string>(); const res = executeStructuredSkillEffects({
        casterSide: 'enemy',
        casterIndex: queueActor.slotIndex,
        skillId: spec.skillId,
        skillElement: spec.element,
        ...(spec.clan !== undefined ? { skillClan: spec.clan } : {}),
        skillTarget: spec.target,
        ...(spec.rowTarget !== undefined ? { rowTarget: spec.rowTarget } : {}),
        targetIndices: structuredTargetIndices,
        effects: spec.effects,
        partyMembers,
        activeIndex,
        enemies,
        enemyShieldBroken,
        enemyAdvantageHits,
        damageDealt,
        damageTaken,
        creaturesLost,
        events,
        defenseBp: relicProfile.defenseBp,
        brokenEnemyUids, weaknessAttemptedUids,
        enemyAdvantageHitsByUid, deferPlayerPostFaintCascade: true,
        ...(content !== undefined
          ? {
              onImmediateBreakOrHit: (snap) => {
                partyMembers = snap.partyMembers;
                enemies = snap.enemies;
                enemyShieldBroken = snap.enemyShieldBroken;
                enemyAdvantageHits = snap.enemyAdvantageHits;
                damageDealt = snap.damageDealt;
                damageTaken = snap.damageTaken;
                creaturesLost = snap.creaturesLost;

                // Mirror player-side immediate cascade: never promote replacements or sync rows mid-cast.
                const attackerAlive = (enemies[queueActor.slotIndex]?.hp ?? 0) > 0;
                const brokenForCascade = attackerAlive
                  ? snap.brokenTargetIndices.filter((idx) => {
                      const unit = partyMembers[idx];
                      return unit != null && Number.isFinite(unit.hp) && unit.hp > 0;
                    })
                  : [];
                for (const idx of brokenForCascade) {
                  const unit = partyMembers[idx];
                  if (unit != null) immediateBreakTargetUids.add(unit.uid);
                }
                if (brokenForCascade.length === 0 && snap.damagedTargetIndices.length === 0) {
                  return {
                    partyMembers,
                    enemies,
                    enemyShieldBroken,
                    enemyAdvantageHits,
                    damageDealt,
                    damageTaken,
                    creaturesLost,
                    activeFainted: snap.activeFainted || (partyMembers[activeIndex]?.hp ?? 0) <= 0,
                  };
                }
                const cascade = triggerHitAndBreakPassives({
                  state: buildPassiveState(),
                  attackerSide: 'enemy',
                  attackerIndex: queueActor.slotIndex,
                  brokenTargetIndices: brokenForCascade,
                  damagedTargetIndices: snap.damagedTargetIndices,
                  depth: 1,
                  content,
                });
                const cascadeFainted = applyPassiveState(cascade);
                return {
                  partyMembers,
                  enemies,
                  enemyShieldBroken,
                  enemyAdvantageHits,
                  damageDealt,
                  damageTaken,
                  creaturesLost,
                  activeFainted: snap.activeFainted || cascadeFainted || (partyMembers[activeIndex]?.hp ?? 0) <= 0,
                };
              },
            }
          : {}),
      });
      partyMembers = res.partyMembers;
      enemies = syncEnemyRows(
        res.enemies.map((unit, idx) =>
          idx === queueActor.slotIndex ? applyPostCastChargeGain(unit, spec) : unit,
        ),
      );
      if (
        enemyIsRealStack &&
        stacksConsumedByDetonate(spec) &&
        spec.cost.statusId !== undefined &&
        spec.cost.from !== undefined
      ) {
        const detonated = countDetonatedStacksForCost(
          res.consumedByDetonate,
          spec.cost.from,
          spec.cost.statusId,
          enemyPrimaryTargetIdx,
        );
        const unpaid = Math.max(0, spec.cost.amount - detonated);
        if (unpaid > 0) {
          if (spec.cost.from === 'self') {
            enemies = enemies.map((unit, idx) =>
              idx === queueActor.slotIndex
                ? setStatusStacks(
                    unit,
                    spec.cost.statusId!,
                    Math.max(0, getStatusStacks(unit, spec.cost.statusId!) - unpaid),
                  )
                : unit,
            );
          } else {
            partyMembers = partyMembers.map((member, idx) =>
              idx === enemyPrimaryTargetIdx
                ? setStatusStacks(
                    member,
                    spec.cost.statusId!,
                    Math.max(0, getStatusStacks(member, spec.cost.statusId!) - unpaid),
                  )
                : member,
            );
          }
        }
      }
      enemyShieldBroken = res.enemyShieldBroken;
      enemyAdvantageHits = res.enemyAdvantageHits;
      damageDealt = res.damageDealt;
      damageTaken = res.damageTaken;
      creaturesLost = res.creaturesLost;

      let activeFaintedFromEnemy = res.activeFainted || (partyMembers[activeIndex]?.hp ?? 0) <= 0;
      if (activeFaintedFromEnemy) {
        const over = promoteReplacementOrGameover(spentEnemy.speciesId);
        if (over !== null) {
          return over;
        }
        activeFaintedFromEnemy = false;
      }
      const effectiveDelayedBroken = resolveEffectiveBossUltBrokenIndices(
        res.brokenTargetIndices,
        partyMembers,
        activeIndex,
        immediateBreakTargetUids,
      );
      const delayedBrokenForCascade =
        (enemies[queueActor.slotIndex]?.hp ?? 0) > 0 ? effectiveDelayedBroken : [];
      if (
        content !== undefined &&
        (delayedBrokenForCascade.length > 0 || res.damagedTargetIndices.length > 0)
      ) {
        const cascade = triggerHitAndBreakPassives({
          state: buildPassiveState(),
          attackerSide: 'enemy',
          attackerIndex: queueActor.slotIndex,
          brokenTargetIndices: delayedBrokenForCascade,
          damagedTargetIndices: res.damagedTargetIndices,
          depth: 1,
          content,
        });
        activeFaintedFromEnemy =
          applyPassiveState(cascade) || (partyMembers[activeIndex]?.hp ?? 0) <= 0;
      }
      if (activeFaintedFromEnemy) {
        const over = promoteReplacementOrGameover(spentEnemy.speciesId);
        if (over !== null) return over;
      }

      if (enemyBossSnap !== null) runBossPostAction(enemyBossSnap);
      continue;
    }

    if (spec.effect === 'shield') {
      const shieldGain = Math.max(1, spec.power);
      if (spec.target === 'ally_all') {
        enemies = enemies.map((unit) =>
          unit.hp > 0 ? { ...unit, shield: unit.shield + shieldGain } : unit,
        );
      } else {
        enemies = enemies.map((unit, idx) =>
          idx === queueActor.slotIndex ? { ...unit, shield: unit.shield + shieldGain } : unit,
        );
      }
      if (spec.weaknessStacks > 0) {
        const weakTargets =
          spec.target === 'enemy_all'
            ? partyMembers.reduce<number[]>((acc, member, idx) => {
                if (member.hp > 0) acc.push(idx);
                return acc;
              }, [])
            : [activeIndex];
        const updatedParty = [...partyMembers];
        for (const idx of weakTargets) {
          const targetMember = updatedParty[idx];
          if (targetMember !== undefined && targetMember.hp > 0) {
            updatedParty[idx] = applyWeaknessToUnit(targetMember, spec.weaknessStacks, events);
          }
        }
        partyMembers = updatedParty;
      }
      if (enemyBossSnap !== null) runBossPostAction(enemyBossSnap); continue;
    }

    if (spec.effect === 'heal') {
      const healPower = Math.max(1, spec.power);
      if (spec.target === 'ally_all') {
        enemies = enemies.map((unit) => {
          if (unit.hp <= 0 || unit.hp >= unit.maxHp) {
            return unit;
          }
          const amount = Math.min(unit.maxHp - unit.hp, healPower);
          if (amount <= 0) {
            return unit;
          }
          const resultingHp = unit.hp + amount;
          events.push({
            type: 'heal_resolved',
            actorUid: spentEnemy.uid,
            targetUid: unit.uid,
            amount,
            resultingHp,
          });
          return { ...unit, hp: resultingHp };
        });
      } else {
        const selfNow = enemies[queueActor.slotIndex];
        if (selfNow !== undefined && selfNow.hp > 0 && selfNow.hp < selfNow.maxHp) {
          const amount = Math.min(selfNow.maxHp - selfNow.hp, healPower);
          if (amount > 0) {
            const resultingHp = selfNow.hp + amount;
            events.push({
              type: 'heal_resolved',
              actorUid: spentEnemy.uid,
              targetUid: selfNow.uid,
              amount,
              resultingHp,
            });
            enemies = enemies.map((unit, idx) =>
              idx === queueActor.slotIndex ? { ...unit, hp: resultingHp } : unit,
            );
          }
        }
      }
      if (enemyBossSnap !== null) runBossPostAction(enemyBossSnap); continue;
    }

    if (spec.effect === 'apply_weakness') {
      const stacks = Math.max(1, spec.weaknessStacks);
      const weakTargets =
        spec.target === 'enemy_all'
          ? partyMembers.reduce<number[]>((acc, member, idx) => {
              if (member.hp > 0) acc.push(idx);
              return acc;
            }, [])
          : [activeIndex];
      const updatedParty = [...partyMembers];
      for (const idx of weakTargets) {
        const targetMember = updatedParty[idx];
        if (targetMember !== undefined && targetMember.hp > 0) {
          updatedParty[idx] = applyWeaknessToUnit(targetMember, stacks, events);
        }
      }
      partyMembers = updatedParty;
      if (enemyBossSnap !== null) runBossPostAction(enemyBossSnap); continue;
    }

    if (spec.effect === 'apply_status' && spec.power <= 0) {
      if (enemyBossSnap !== null) runBossPostAction(enemyBossSnap); continue;
    }

    const effPower = spec.power > 0 ? spec.power : DEFAULT_SKILL_POWER;
    const isStripShield = spec.effect === 'strip_shield';
    const usesEvenTurnSweep = spentEnemy.row === 'front' && cadenceTargetRow === 'all';
    const targetRow: BattleRow | 'all' =
      spec.target === 'enemy_all' || usesEvenTurnSweep ? 'all' : 'front';
    const targetIndices: number[] = [activeIndex];
    if (targetRow === 'all') {
      for (let i = 0; i < partyMembers.length; i += 1) {
        if (i === activeIndex) {
          continue;
        }
        const benchMember = partyMembers[i];
        if (benchMember !== undefined && benchMember.hp > 0) {
          targetIndices.push(i);
        }
      }
    }

    let activeFainted = false;
    const legacyEnemyBroken: number[] = [];
    const legacyEnemyDamaged: number[] = [];
    for (const targetIdx of targetIndices) {
      const targetMember = partyMembers[targetIdx];
      if (targetMember === undefined || targetMember.hp <= 0) {
        continue;
      }

      const calc = calculateAttackDamage(
        spentEnemy.atk,
        effPower,
        spec.element,
        targetMember.def,
        targetMember.element,
        targetMember.row,
        BP_UNIT,
        relicProfile.defenseBp,
      );
      const dmg = applyDamageToUnit(targetMember, calc.totalDamage, isStripShield);
      let updatedMember = dmg.updatedTarget;
      damageTaken += dmg.hpDamage;

      events.push({
        type: 'attack_resolved',
        actorUid: spentEnemy.uid,
        targetUid: targetMember.uid,
        skillId: spec.skillId,
        damage: dmg.hpDamage,
        relation: calc.relation,
        isCrit: false,
        blockedByShield: dmg.blockedByShield,
      });

      if (dmg.shieldBroken) {
        legacyEnemyBroken.push(targetIdx);
        events.push({ type: 'shield_broken', targetUid: targetMember.uid });
      }

      if (!dmg.fainted && updatedMember.hp > 0 && spec.weaknessStacks > 0) {
        updatedMember = applyWeaknessToUnit(updatedMember, spec.weaknessStacks, events);
      }

      if (!dmg.fainted && updatedMember.hp > 0 && dmg.hpDamage > 0) {
        legacyEnemyDamaged.push(targetIdx);
      }

      partyMembers = partyMembers.map((member, idx) =>
        idx === targetIdx ? updatedMember : member,
      );

      if (dmg.fainted) {
        creaturesLost += 1;
        events.push({ type: 'unit_fainted', uid: targetMember.uid, side: 'player' });
        if (targetIdx === activeIndex) {
          activeFainted = true;
        }
      }
    }

    if (activeFainted || (partyMembers[activeIndex]?.hp ?? 0) <= 0) {
      const over = promoteReplacementOrGameover(spentEnemy.speciesId);
      if (over !== null) {
        return over;
      }
      activeFainted = false;
    }
    const effectiveLegacyBroken = resolveEffectiveBossUltBrokenIndices(
      legacyEnemyBroken,
      partyMembers,
      activeIndex,
    );

    const legacyAttackerAlive = (enemies[queueActor.slotIndex]?.hp ?? 0) > 0;
    const legacyBrokenForCascade = legacyAttackerAlive ? effectiveLegacyBroken : [];
    if (
      content !== undefined &&
      (legacyBrokenForCascade.length > 0 || legacyEnemyDamaged.length > 0)
    ) {
      const cascade = triggerHitAndBreakPassives({
        state: buildPassiveState(),
        attackerSide: 'enemy',
        attackerIndex: queueActor.slotIndex,
        brokenTargetIndices: legacyBrokenForCascade,
        damagedTargetIndices: legacyEnemyDamaged,
        depth: 1,
        content,
      });
      activeFainted = applyPassiveState(cascade) || (partyMembers[activeIndex]?.hp ?? 0) <= 0;
    }

    if (activeFainted) {
      const over = promoteReplacementOrGameover(spentEnemy.speciesId);
      if (over !== null) {
        return over;
      }
    }
    if (enemyBossSnap !== null) runBossPostAction(enemyBossSnap);
  }

  if (bossUltPending && bossState != null && isBossReleasingUltimateThisTurn(bossState, enemies) && partyMembers.some((member) => member.hp > 0)) {
    const ultSnap = captureTurnBossSnap();
    const ultRes = resolveBossUltimateExecution({ bossState, enemies, partyMembers, activeIndex, defenseBp: relicProfile.defenseBp });
    bossState = ultRes.bossState; enemies = syncEnemyRows(ultRes.enemies); partyMembers = ultRes.partyMembers;
    damageTaken += ultRes.damageTaken; creaturesLost += ultRes.creaturesLost; events.push(...ultRes.events);
    if (ultRes.activeFainted || (partyMembers[activeIndex]?.hp ?? 0) <= 0) {
      const over = promoteReplacementOrGameover(ultRes.bossSpeciesId || 'boss_ultimate');
      if (over !== null) return over;
    }
    const effectiveUltBroken = resolveEffectiveBossUltBrokenIndices(
      ultRes.brokenTargetIndices, partyMembers, activeIndex,
    );
    const ultBossIdx = enemies.findIndex((e) => e.uid === bossState!.bossUid);
    if (content !== undefined && ultBossIdx >= 0 && (ultRes.damagedTargetIndices.length > 0 || effectiveUltBroken.length > 0)) {
      const ultCascade = triggerHitAndBreakPassives({
        state: buildPassiveState(), attackerSide: 'enemy', attackerIndex: ultBossIdx,
        brokenTargetIndices: (enemies[ultBossIdx]?.hp ?? 0) > 0 ? effectiveUltBroken : [],
        damagedTargetIndices: ultRes.damagedTargetIndices, depth: 1, content,
      });
      if (applyPassiveState(ultCascade) || (partyMembers[activeIndex]?.hp ?? 0) <= 0) {
        const over = promoteReplacementOrGameover(ultRes.bossSpeciesId || 'boss_ultimate');
        if (over !== null) return over;
      }
    }
    if (ultSnap !== null) runBossPostAction(ultSnap);
  }

  // End-of-turn deterministic status & passive pipeline (PARITY.md Section 5):
  // (1) corrode DoT & -1 -> (2) on_turn_end passive -> (3) discharge pending_echo -> (4) decay vulnerable & charge_lock
  if (enemies.some((enemy) => enemy.hp > 0) && partyMembers.some((member) => member.hp > 0)) {
    const playerEotBossSnap = captureTurnBossSnap();
    const endActive = partyMembers[activeIndex];
    if (endActive !== undefined && endActive.hp > 0) {
      const corrodeTick = applyCorrodeEndOfTurn(endActive, 'player');
      if (corrodeTick.damageTotal > 0) {
        partyMembers = partyMembers.map((member, idx) =>
          idx === activeIndex ? corrodeTick.updatedUnit : member,
        );
        damageTaken += corrodeTick.hpDamage;
        events.push({
          type: 'status_damage',
          targetUid: endActive.uid,
          statusId: 'corrode',
          damage: corrodeTick.hpDamage,
          blockedByShield: corrodeTick.blockedByShield,
          remainingHp: corrodeTick.updatedUnit.hp,
          stacks: corrodeTick.remainingCorrode + 1,
        });
        if (corrodeTick.shieldBroken) {
          events.push({ type: 'shield_broken', targetUid: endActive.uid });
        }
        if (corrodeTick.fainted) {
          creaturesLost += 1;
          events.push({ type: 'unit_fainted', uid: endActive.uid, side: 'player' });
          const over = promoteReplacementOrGameover('corrode');
          if (over !== null) {
            return over;
          }
        }
      }

      if (!corrodeTick.fainted && enemies.some((enemy) => enemy.hp > 0)) {
        if (
          partyMembers[activeIndex]?.uid === endActive.uid &&
          (partyMembers[activeIndex]?.hp ?? 0) > 0
        ) {
          const eotInput = buildPassiveState(); const eotPassive = triggerUnitPassives({
            state: eotInput,
            ownerSide: 'player',
            ownerIndex: activeIndex,
            trigger: 'on_turn_end',
            depth: 0,
            content,
          });
          if (applyPassiveState(eotPassive)) {
            const over = promoteReplacementOrGameover('passive_counter');
            if (over !== null) {
              return over;
            }
          } else if (eotPassive !== eotInput && bossState != null && playerEotBossSnap !== null) { runBossPostAction(playerEotBossSnap); }
        }

        if (
          enemies.some((enemy) => enemy.hp > 0) &&
          partyMembers[activeIndex]?.uid === endActive.uid &&
          (partyMembers[activeIndex]?.hp ?? 0) > 0
        ) {
          const eotActor = partyMembers[activeIndex];
          const eotEchoMod = resolveAttackerRelicModifiers(
            state.relics,
            eotActor,
            eotActor?.element,
            content,
            triggeredOnceKeys, state.relicSynergyMode,
          );
          const eotEchoFloor = getBossHpFloor(bossState, enemies);
          const echoRes = dischargePendingEcho({
            sourceSide: 'player', sourceIndex: activeIndex, partyMembers, activeIndex, enemies,
            enemyShieldBroken, damageDealt, damageTaken, creaturesLost, events,
            echoDamageBp: eotEchoMod.echoDamageBp, brokenEnemyUids, weaknessAttemptedUids,
            breakWeaknessEnemyStacks: relicProfile.breakWeaknessEnemyStacks,
            breakWeaknessSelfStacks: relicProfile.breakWeaknessSelfStacks,
            ...(eotEchoFloor !== undefined ? { bossHpFloor: eotEchoFloor } : {}),
          });
          if (echoRes.discharged) {
            markOnceKeysConsumed(eotEchoMod.echoDamageOnceKeys, triggeredOnceKeys);
          }
          partyMembers = echoRes.partyMembers;
          enemies = syncEnemyRows(echoRes.enemies);
          enemyShieldBroken = echoRes.enemyShieldBroken;
          damageDealt = echoRes.damageDealt;
          damageTaken = echoRes.damageTaken;
          creaturesLost = echoRes.creaturesLost;

          if (echoRes.brokenTargetIndices.length > 0) {
            const echoBreak = triggerHitAndBreakPassives({
              state: buildPassiveState(),
              attackerSide: 'player',
              attackerIndex: activeIndex,
              brokenTargetIndices: echoRes.brokenTargetIndices,
              damagedTargetIndices: [],
              depth: 1,
              content,
            });
            if (applyPassiveState(echoBreak)) {
              const over = promoteReplacementOrGameover('passive_counter');
              if (over !== null) {
                return over;
              }
            }
          }
        }

        const postEchoActive = partyMembers[activeIndex];
        if (
          postEchoActive !== undefined &&
          postEchoActive.uid === endActive.uid &&
          postEchoActive.hp > 0
        ) {
          partyMembers = partyMembers.map((member, idx) =>
            idx === activeIndex ? decayTransientStatuses(member) : member,
          );
        }
      }
      if (playerEotBossSnap !== null) runBossPostAction(playerEotBossSnap);
    }

    if (enemies.some((enemy) => enemy.hp > 0)) {
      const benchEotBossSnap = captureTurnBossSnap();
      const processedEotUids = new Set<string>();
      if (endActive !== undefined) {
        processedEotUids.add(endActive.uid);
      }
      for (let idx = 0; idx < partyMembers.length; idx += 1) {
        if (!enemies.some((enemy) => enemy.hp > 0)) {
          break;
        }
        const benchMember = partyMembers[idx];
        if (
          benchMember == null ||
          benchMember.hp <= 0 ||
          processedEotUids.has(benchMember.uid)
        ) {
          continue;
        }
        processedEotUids.add(benchMember.uid);
        let nextBenchMember = benchMember;
        const benchCorrodeTick = applyCorrodeEndOfTurn(benchMember, 'player');
        if (benchCorrodeTick.damageTotal > 0) {
          nextBenchMember = benchCorrodeTick.updatedUnit;
          partyMembers = partyMembers.map((member, memberIdx) =>
            memberIdx === idx ? nextBenchMember : member,
          );
          damageTaken += benchCorrodeTick.hpDamage;
          events.push({
            type: 'status_damage',
            targetUid: benchMember.uid,
            statusId: 'corrode',
            damage: benchCorrodeTick.hpDamage,
            blockedByShield: benchCorrodeTick.blockedByShield,
            remainingHp: nextBenchMember.hp,
            stacks: benchCorrodeTick.remainingCorrode + 1,
          });
          if (benchCorrodeTick.shieldBroken) {
            events.push({ type: 'shield_broken', targetUid: benchMember.uid });
          }
          if (benchCorrodeTick.fainted) {
            creaturesLost += 1;
            events.push({ type: 'unit_fainted', uid: benchMember.uid, side: 'player' });
            if (idx === activeIndex) {
              const over = promoteReplacementOrGameover('corrode');
              if (over !== null) {
                return over;
              }
            } else if (!partyMembers.some((member) => member.hp > 0)) {
              return makeGameoverState('corrode');
            }
            continue;
          }
        }
        // Only decay transient debuffs on true bench units; a replacement promoted mid-EOT
        // keeps its transient statuses intact per the EOT no-spillover contract.
        if (idx !== activeIndex && nextBenchMember.hp > 0) {
          const decayedBench = decayTransientStatuses(nextBenchMember);
          if (decayedBench !== nextBenchMember) {
            partyMembers = partyMembers.map((member, memberIdx) =>
              memberIdx === idx ? decayedBench : member,
            );
          }
        }
      }
      if (benchEotBossSnap !== null) runBossPostAction(benchEotBossSnap);
    }

    if (enemies.some((enemy) => enemy.hp > 0)) {
      let enemyEotBossSnap = captureTurnBossSnap();
      const enemyEotCount = enemies.length;
      for (let i = 0; i < enemyEotCount; i += 1) {
        const endEnemy = enemies[i];
        if (endEnemy === undefined || endEnemy.hp <= 0) {
          continue;
        }
        const corrodeTick = applyEnemyCorrodeWithBossClamp(endEnemy, bossState);
        if (corrodeTick.damageTotal > 0) {
          enemies = enemies.map((unit, idx) => (idx === i ? corrodeTick.updatedUnit : unit));
          damageDealt += corrodeTick.hpDamage;
          events.push({
            type: 'status_damage',
            targetUid: endEnemy.uid,
            statusId: 'corrode',
            damage: corrodeTick.hpDamage,
            blockedByShield: corrodeTick.blockedByShield,
            remainingHp: corrodeTick.updatedUnit.hp,
            stacks: corrodeTick.remainingCorrode + 1,
          });
          if (corrodeTick.shieldBroken) {
            enemyShieldBroken = true;
            brokenEnemyUids.add(endEnemy.uid);
            events.push({ type: 'shield_broken', targetUid: endEnemy.uid });
          }
          if (corrodeTick.fainted) {
            events.push({ type: 'unit_fainted', uid: endEnemy.uid, side: 'enemy' });
          }
        }
        if (corrodeTick.fainted) {
          if (bossState != null && enemyEotBossSnap !== null) { runBossPostAction(enemyEotBossSnap); enemyEotBossSnap = activeBossSnap; } continue;
        }
        if (bossState != null && endEnemy.uid === bossState.bossUid && corrodeTick.damageTotal > 0 && enemyEotBossSnap !== null) {
          runBossPostAction(enemyEotBossSnap);
          enemyEotBossSnap = activeBossSnap;
        }

        if ((enemies[i]?.hp ?? 0) > 0 && partyMembers.some((member) => member.hp > 0)) {
          const enemyEotPassive = triggerUnitPassives({
            state: buildPassiveState(),
            ownerSide: 'enemy',
            ownerIndex: i,
            trigger: 'on_turn_end',
            depth: 0,
            content,
          });
          if (applyPassiveState(enemyEotPassive) || (partyMembers[activeIndex]?.hp ?? 0) <= 0) {
            const over = promoteReplacementOrGameover(endEnemy.speciesId);
            if (over !== null) {
              return over;
            }
          } if (bossState != null && enemyEotBossSnap !== null) { runBossPostAction(enemyEotBossSnap); enemyEotBossSnap = activeBossSnap; }
        }

        if ((enemies[i]?.hp ?? 0) > 0 && partyMembers.some((member) => member.hp > 0)) {
          const echoRes = dischargePendingEcho({
            sourceSide: 'enemy',
            sourceIndex: i,
            partyMembers,
            activeIndex,
            enemies,
            enemyShieldBroken,
            damageDealt,
            damageTaken,
            creaturesLost,
            events,
            defenseBp: relicProfile.defenseBp, weaknessAttemptedUids,
          });
          partyMembers = echoRes.partyMembers;
          enemies = echoRes.enemies;
          enemyShieldBroken = echoRes.enemyShieldBroken;
          damageDealt = echoRes.damageDealt;
          damageTaken = echoRes.damageTaken;
          creaturesLost = echoRes.creaturesLost;

          if (echoRes.activeFainted || (partyMembers[activeIndex]?.hp ?? 0) <= 0) {
            const over = promoteReplacementOrGameover(endEnemy.speciesId);
            if (over !== null) {
              return over;
            }
            if (bossState != null && enemyEotBossSnap !== null) { runBossPostAction(enemyEotBossSnap); enemyEotBossSnap = activeBossSnap; } }
          const effectiveEchoBroken = resolveEffectiveBossUltBrokenIndices(
            echoRes.brokenTargetIndices,
            partyMembers,
            activeIndex,
          );

          if (effectiveEchoBroken.length > 0 && (enemies[i]?.hp ?? 0) > 0) {
            const echoBreak = triggerHitAndBreakPassives({
              state: buildPassiveState(),
              attackerSide: 'enemy',
              attackerIndex: i,
              brokenTargetIndices: effectiveEchoBroken,
              damagedTargetIndices: [],
              depth: 1,
              content,
            });
            if (applyPassiveState(echoBreak) || (partyMembers[activeIndex]?.hp ?? 0) <= 0) {
              const over = promoteReplacementOrGameover(endEnemy.speciesId);
              if (over !== null) {
                return over;
              }
            }
          } if (bossState != null && enemyEotBossSnap !== null) { runBossPostAction(enemyEotBossSnap); enemyEotBossSnap = activeBossSnap; }
        }

        const enemyPostEcho = enemies[i];
        if (enemyPostEcho !== undefined && enemyPostEcho.hp > 0) {
          const decayedUnit = bossState != null ? decayEnemyTransientStatusesForBoss(enemyPostEcho, bossState, bossInterruptVulnProtected) : decayTransientStatuses(enemyPostEcho); enemies = enemies.map((unit, idx) => (idx === i ? decayedUnit : unit));
        }
      }
      enemies = syncEnemyRows(enemies);
      if (bossState != null) {
        runBossPostAction(enemyEotBossSnap);
        if (enemies.some((e) => e.hp > 0) && partyMembers.some((m) => m.hp > 0)) {
          const turnEndBoss = advanceBossTurnEnd({ bossState, enemies, battleTurn: safeTurn });
          bossState = turnEndBoss.bossState; enemies = syncEnemyRows(turnEndBoss.enemies); for (const ev of turnEndBoss.events) { if (ev.type === 'shield_broken' && typeof ev.targetUid === 'string' && ev.targetUid.length > 0 && ev.targetUid === ev.targetUid.trim() && !isUnsafeBattleKey(ev.targetUid) && enemies.some((e) => e.uid === ev.targetUid)) { enemyShieldBroken = true; brokenEnemyUids.add(ev.targetUid); } events.push(ev); }
        }
      }
    }
  }

  if (!partyMembers.some((member) => member.hp > 0)) {
    return makeGameoverState('party_defeated');
  }

  const nextParty: PartyState = {
    ...state.party,
    members: partyMembers,
    activeIndex,
  };

  if (!enemies.some((enemy) => enemy.hp > 0)) {
    let resolvedDungeon = markEncounterResolved(state.dungeon, battle.encounterId);
    const recEvIdx = events.length;
    let recoveredParty = applyPostBattleRecovery(nextParty, events);
    if (bossState != null) {
      const bossWin = resolveBossVictoryRewards({
        bossState, party: recoveredParty, relics: nextRelics, rngState,
        floor: state.floor, maxFloors: state.maxFloors, floorHostility,
        bossPacted: bossPacted || bossState.bossPacted === true,
        standardHealAmount: sumHealEventsSince(events, recEvIdx),
        events, content, dungeon: resolvedDungeon,
        floorThemeMode: state.floorThemeMode === true, floorTheme: readSafeStateFloorTheme(state), battleRewardMode: state.battleRewardMode === true, altarMode: state.altarMode === true, relicSynergyMode: state.relicSynergyMode === true,
      });
      recoveredParty = bossWin.party; nextRelics = bossWin.relics;
      rngState = bossWin.rngState; floorHostility = bossWin.floorHostility; resolvedDungeon = bossWin.dungeon;
    } else if (battle.eliteTrialId !== undefined) { const trialWin = resolveEliteTrialVictoryRewards({ battle, seed: state.seed, floor: state.floor, floorHostility, dungeon: resolvedDungeon, party: recoveredParty, relics: nextRelics, events, content, floorThemeMode: state.floorThemeMode === true, floorTheme: readSafeStateFloorTheme(state), battleRewardMode: state.battleRewardMode === true, altarMode: state.altarMode === true }); resolvedDungeon = trialWin.dungeon; recoveredParty = trialWin.party; nextRelics = trialWin.relics; floorHostility = trialWin.floorHostility; }
    events.push({ type: 'phase_changed', from: 'battle', to: 'explore' });
    return cloneCombatRunStateWithOverrides(
      state, {
        tick: nextTick,
        rngState,
        phase: 'explore',
        floorHostility,
        dungeon: resolvedDungeon,
        party: recoveredParty,
        relics: nextRelics,
        codex,
        battle: null,
        stats: {
          ...state.stats,
          battlesWon: safeBattlesWon + 1,
          pactsAttempted,
          pactsSucceeded,
          newlyPactedSpeciesIds,
          damageDealt,
          damageTaken,
          creaturesLost,
        },
        lastEvents: events,
      });
  }

  const nextSkillCooldowns = pruneSkillCooldownsToParticipants(advanceSkillCooldownsBatch(readSafeBattleCooldowns(battle), newlyAppliedCooldowns), nextParty.members, enemies);
  enemies = syncEnemyRows(enemies);
  const livingEnemies = enemies.filter((enemy) => enemy.hp > 0);
  const primaryEnemy = livingEnemies[0] ?? null;
  const activePlayer = nextParty.members[nextParty.activeIndex];
  const nextLivingPartyCount = nextParty.members.filter((member) => member.hp > 0).length;
  const nextTurn = safeTurn + 1;
  const nextRelicProfile = computeRelicCombatProfile(state.relics, nextParty, content, state.relicSynergyMode);

  const {
    triggeredOnceKeys: _prevBattleOnceKeys,
    brokenEnemyUids: _prevBrokenEnemyUids,
    enemyAdvantageHitsByUid: _prevAdvantageHitsByUid, hostilityReliefByUid: _prevHostilityReliefByUid,
    bossState: _prevBossState,
    ...battleBase
  } = battle;
  void _prevBattleOnceKeys; void _prevBrokenEnemyUids; void _prevAdvantageHitsByUid; void _prevHostilityReliefByUid; void _prevBossState;
  const serializedOnceKeys = serializeTriggeredOnceKeys(pruneTriggeredOnceKeysToParticipants(triggeredOnceKeys, nextParty.members, enemies));
  const serializedBrokenEnemyUids = preserveLegacyShieldFallback ? undefined : serializeBrokenEnemyUids(brokenEnemyUids);
  const serializedAdvantageHitsByUid = preserveLegacyAdvantageFallback ? undefined : serializeEnemyAdvantageHitsByUid(enemyAdvantageHitsByUid); const serializedHostilityReliefByUid = serializeHostilityReliefByUid(hostilityReliefByUid, enemies);
  const nextBattle: BattleState = {
    ...battleBase,
    turn: nextTurn,
    enemies,
    enemyIntents: buildEnemyIntents(enemies, activePlayer, nextTurn, content, nextSkillCooldowns, nextLivingPartyCount, partyMembers, nextRelicProfile.defenseBp, bossState),
    enemyEnrageStacks, enemyShieldBroken, enemyAdvantageHits, skillCooldowns: nextSkillCooldowns,
    pactAttempts, maxPactAttempts: safeMaxPactAttempts, pactTargetUid: primaryEnemy?.uid ?? null,
    pactFactors: computePactFactors(primaryEnemy, nextParty, floorHostility, isBossTargetEnemy(battle.isBoss, enemies, primaryEnemy, readSafeBossUid(bossState), isBossStateRecord(bossState)), enemyShieldBroken, livingEnemies.length, content, enemyAdvantageHits, nextRelicProfile.pactBonusBp + getEliteTrialPactBonusBp(battle), serializedBrokenEnemyUids, serializedAdvantageHitsByUid, isBossPhaseLockedForPact(bossState, primaryEnemy)),
    awaitingAction: 'player',
    ...(serializedOnceKeys !== undefined ? { triggeredOnceKeys: serializedOnceKeys } : {}),
    ...(serializedBrokenEnemyUids !== undefined ? { brokenEnemyUids: serializedBrokenEnemyUids } : {}),
    ...(serializedAdvantageHitsByUid !== undefined ? { enemyAdvantageHitsByUid: serializedAdvantageHitsByUid } : {}), ...(serializedHostilityReliefByUid !== undefined ? { hostilityReliefByUid: serializedHostilityReliefByUid } : {}),
    ...(bossState != null ? { bossState } : {}),
  };
  return cloneCombatRunStateWithOverrides(state, {
    tick: nextTick, rngState, floorHostility, party: nextParty, codex, battle: nextBattle,
    stats: { ...state.stats, battlesWon: safeBattlesWon, pactsAttempted, pactsSucceeded, newlyPactedSpeciesIds, damageDealt, damageTaken, creaturesLost }, lastEvents: events,
  });
}

function transitionBattleToPartyDefeated(rawState: RunState, nextTick: number): RunState {
  const state = sanitizeBattleActionEntryState(rawState); return cloneCombatRunStateWithOverrides(
    state, {
      tick: nextTick,
      phase: 'gameover',
      battle: null,
      stats: {
        ...state.stats,
        deathFloor: Number.isFinite(state.floor) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(1, Math.floor(state.floor))) : 1,
        deathCause: 'party_defeated',
      },
      lastEvents: [{ type: 'phase_changed', from: 'battle', to: 'gameover' }],
    });
}

export function handleUseSkill(
  rawState: RunState,
  input: Extract<Input, { readonly type: 'use_skill' }>,
  nextTick: number,
  content?: ContentPack,
): RunState {
  const state = sanitizeBattleActionEntryState(rawState); if (state.phase !== 'battle' || state.battle == null || typeof state.battle !== 'object' || Array.isArray(state.battle)) {
    return ignoreAction(state, nextTick, input, 'not_in_battle_phase');
  }

  if (!hasLivingPartyMemberSafe(state.party)) {
    return transitionBattleToPartyDefeated(state, nextTick);
  }

  const sanUse = sanitizeBattleEnemiesState(state, input.targetIndex, true); const battle = sanUse.battle;
  const activeIdx = state.party.activeIndex;
  const actor = state.party.members[activeIdx];
  if (actor == null || !Number.isFinite(actor.hp) || !(actor.hp > 0)) {
    return ignoreAction(sanUse.state, nextTick, input, 'no_active_creature');
  }

  const skillSpec = resolveSkillSpec(actor, input.skillIndex, content);
  if (skillSpec === null) {
    return ignoreAction(sanUse.state, nextTick, input, 'skill_index_out_of_bounds');
  }
  if (skillSpec.trigger !== 'active') {
    return ignoreAction(sanUse.state, nextTick, input, 'passive_skill_not_castable');
  }

  let targetIdx: number;
  if (input.targetIndex === undefined) {
    const resolvedDefaults = resolveRowTargetIndices(
      battle.enemies,
      'enemy_active',
      skillSpec.rowTarget,
    );
    targetIdx = resolvedDefaults[0] ?? -1;
    if (targetIdx === -1) {
      return ignoreAction(sanUse.state, nextTick, input, 'no_living_enemy');
    }
  } else {
    if (
      !Number.isInteger(input.targetIndex) ||
      input.targetIndex < 0 ||
      sanUse.rawEnemiesLength <= 0 || input.targetIndex >= sanUse.rawEnemiesLength
    ) {
      return ignoreAction(sanUse.state, nextTick, input, 'target_index_out_of_bounds');
    }
    const chosen = sanUse.targetIndex >= 0 ? battle.enemies[sanUse.targetIndex] : undefined;
    if (chosen == null || !Number.isFinite(chosen.hp) || !(chosen.hp > 0)) {
      return ignoreAction(sanUse.state, nextTick, input, 'target_fainted');
    }
    targetIdx = sanUse.targetIndex;
  }

  const primaryTarget = battle.enemies[targetIdx];
  if (primaryTarget == null || !Number.isFinite(primaryTarget.hp) || !(primaryTarget.hp > 0)) {
    return ignoreAction(sanUse.state, nextTick, input, 'no_living_enemy');
  }

  // Enforce cooldown, charge, and hp_pct active skill costs before mutating state or advancing turns.
  if (getSkillCooldownRemaining(readSafeBattleCooldowns(battle), actor.uid, skillSpec.skillId) > 0) {
    return ignoreAction(sanUse.state, nextTick, input, 'skill_on_cooldown');
  }

  if (usesRealStackCost(skillSpec.cost)) {
    if (!hasRequiredStacks(actor, primaryTarget, skillSpec.cost)) {
      return ignoreAction(sanUse.state, nextTick, input, 'insufficient_stacks');
    }
  } else {
    const chargeCost =
      skillSpec.cost.type === 'charge' || skillSpec.cost.type === 'stacks'
        ? skillSpec.cost.amount
        : 0;
    if (chargeCost > 0 && (!Number.isFinite(actor.charge) || actor.charge < chargeCost)) {
      return ignoreAction(sanUse.state, nextTick, input, 'insufficient_charge');
    }
  }

  const useAttackerMod = resolveAttackerRelicModifiers(
    state.relics,
    actor,
    skillSpec.element,
    content,
    new Set<string>(Array.isArray(battle.triggeredOnceKeys) ? battle.triggeredOnceKeys.filter((k): k is string => typeof k === 'string') : []), state.relicSynergyMode,
  );
  const hpCost = computeSkillHpCost(actor, skillSpec.cost, useAttackerMod.selfHpCostDeltaBp);
  if (hpCost > 0 && actor.hp <= hpCost) {
    return ignoreAction(sanUse.state, nextTick, input, 'insufficient_hp');
  }

  return resolveSpeedOrderedBattleTurn(
    sanUse.state,
    battle,
    { kind: 'use_skill', skillSpec, targetIdx },
    nextTick,
    content,
  );
}

export function handleAttemptPact(
  rawState: RunState,
  input: Extract<Input, { readonly type: 'attempt_pact' }>,
  nextTick: number,
  content?: ContentPack,
): RunState {
  const state = sanitizeBattleActionEntryState(rawState); if (state.phase !== 'battle' || state.battle == null || typeof state.battle !== 'object' || Array.isArray(state.battle)) {
    return ignoreAction(state, nextTick, input, 'not_in_battle_phase');
  }

  if (!hasLivingPartyMemberSafe(state.party)) {
    return transitionBattleToPartyDefeated(state, nextTick);
  }

  const sanPact = sanitizeBattleEnemiesState(state, input.targetIndex, true); const activeActor = state.party.members[state.party.activeIndex];
  if (activeActor == null || !Number.isFinite(activeActor.hp) || !(activeActor.hp > 0)) {
    return ignoreAction(sanPact.state, nextTick, input, 'no_active_creature');
  }

  const rawBattle = sanPact.battle, safeMaxPactAttempts = Number.isFinite(rawBattle.maxPactAttempts) ? Math.max(0, Math.floor(rawBattle.maxPactAttempts)) : 0, safePactAttempts = Number.isFinite(rawBattle.pactAttempts) ? Math.max(0, Math.floor(rawBattle.pactAttempts)) : safeMaxPactAttempts, battle = safePactAttempts === rawBattle.pactAttempts && safeMaxPactAttempts === rawBattle.maxPactAttempts ? rawBattle : { ...rawBattle, pactAttempts: safePactAttempts, maxPactAttempts: safeMaxPactAttempts }, pactState = battle === rawBattle ? sanPact.state : cloneCombatRunStateWithOverrides(sanPact.state, { battle });
  if (safePactAttempts >= safeMaxPactAttempts) {
    return ignoreAction(pactState, nextTick, input, 'pact_attempts_exhausted');
  }

  let targetIdx: number;
  if (input.targetIndex === undefined) {
    targetIdx = battle.enemies.findIndex((enemy) => enemy != null && Number.isFinite(enemy.hp) && enemy.hp > 0);
    if (targetIdx === -1) {
      return ignoreAction(pactState, nextTick, input, 'no_living_enemy');
    }
  } else {
    if (
      !Number.isInteger(input.targetIndex) ||
      input.targetIndex < 0 ||
      sanPact.rawEnemiesLength <= 0 || input.targetIndex >= sanPact.rawEnemiesLength
    ) {
      return ignoreAction(pactState, nextTick, input, 'target_index_out_of_bounds');
    }
    const chosen = sanPact.targetIndex >= 0 ? battle.enemies[sanPact.targetIndex] : undefined;
    if (chosen == null || !Number.isFinite(chosen.hp) || !(chosen.hp > 0)) {
      return ignoreAction(pactState, nextTick, input, 'target_fainted');
    }
    targetIdx = sanPact.targetIndex;
  }

  const target = battle.enemies[targetIdx];
  if (target == null || !Number.isFinite(target.hp) || !(target.hp > 0)) {
    return ignoreAction(pactState, nextTick, input, 'no_living_enemy');
  }

  const livingCount = battle.enemies.filter((enemy) => enemy != null && Number.isFinite(enemy.hp) && enemy.hp > 0).length;
  const pactRelicProfile = computeRelicCombatProfile(state.relics, state.party, content, state.relicSynergyMode);
  const factors = computePactFactors(
    target,
    state.party,
    state.floorHostility,
    isBossTargetEnemy(battle.isBoss, battle.enemies, target, battle.bossState?.bossUid, isBossStateRecord(battle.bossState)),
    battle.enemyShieldBroken,
    livingCount,
    content,
    battle.enemyAdvantageHits,
    pactRelicProfile.pactBonusBp + getEliteTrialPactBonusBp(battle),
    battle.brokenEnemyUids,
    battle.enemyAdvantageHitsByUid, isBossPhaseLockedForPact(battle.bossState ?? undefined, target),
  );
  if (!factors.conditionMet) {
    return ignoreAction(pactState, nextTick, input, 'pact_condition_not_met');
  }

  return resolveSpeedOrderedBattleTurn(
    pactState,
    battle,
    {
      kind: 'attempt_pact',
      targetIdx,
      ...(input.replaceSlotIndex !== undefined ? { replaceSlotIndex: input.replaceSlotIndex } : {}),
    },
    nextTick,
    content,
  );
}

export function handleBattleSwitch(
  rawState: RunState,
  toIndex: number,
  nextTick: number,
  content?: ContentPack,
): RunState {
  const state = sanitizeBattleActionEntryState(rawState); if (state.battle == null || typeof state.battle !== 'object' || Array.isArray(state.battle)) {
    if (state.party == null || typeof state.party !== 'object' || !Array.isArray(state.party.members) || state.party.members.length === 0 || !Number.isInteger(toIndex) || toIndex < 0 || toIndex >= state.party.members.length || state.party.members[toIndex] == null) {
      return ignoreAction(state, nextTick, { type: 'switch_active', memberIndex: toIndex }, 'no_active_creature');
    }
    const fromIndex = state.party.activeIndex; const switchedParty: PartyState = {
      ...state.party, activeIndex: toIndex,
      members: syncPartyRows(state.party.members, toIndex), };
    return cloneCombatRunStateWithOverrides(state, {
      tick: nextTick,
      party: switchedParty,
      lastEvents: Number.isInteger(fromIndex) && fromIndex >= 0 && fromIndex < state.party.members.length && fromIndex !== toIndex ? [{ type: 'active_switched', fromIndex, toIndex }] : [],
    });
  }

  if (!hasLivingPartyMemberSafe(state.party)) {
    return transitionBattleToPartyDefeated(state, nextTick);
  }

  const currentActive = state.party.members[state.party.activeIndex];
  if (currentActive == null || !Number.isFinite(currentActive.hp) || !(currentActive.hp > 0)) {
    const rawFromIndex = state.party.activeIndex;
    const targetMember = state.party.members[toIndex];
    if (targetMember == null || !Number.isFinite(targetMember.hp) || !(targetMember.hp > 0)) {
      return ignoreAction(sanitizeBattleEnemiesState(state, undefined, true).state, nextTick, { type: 'switch_active', memberIndex: toIndex }, 'no_active_creature');
    }
    const compactedSwitch = compactSparseParty(state.party.members, toIndex, rawFromIndex, true);
    let partyMembers = syncPartyRows(compactedSwitch.members, compactedSwitch.activeIndex);
    let activeIndex = compactedSwitch.activeIndex;
    const fromIndex = Number.isInteger(compactedSwitch.targetIndex) && compactedSwitch.targetIndex >= 0 && compactedSwitch.targetIndex < partyMembers.length ? compactedSwitch.targetIndex : (Number.isInteger(rawFromIndex) && rawFromIndex >= 0 && rawFromIndex < state.party.members.length ? Math.min(rawFromIndex, Math.max(0, partyMembers.length - 1)) : -1);
    const events: SimEvent[] = Number.isInteger(fromIndex) && fromIndex >= 0 && fromIndex < partyMembers.length && activeIndex >= 0 && activeIndex < partyMembers.length && fromIndex !== activeIndex ? [{ type: 'active_switched', fromIndex, toIndex: activeIndex }] : [];
    const switchTriggeredOnceKeys = new Set<string>(Array.isArray(state.battle.triggeredOnceKeys) ? state.battle.triggeredOnceKeys.filter((k): k is string => typeof k === 'string') : []);
    let enemyShieldBroken = state.battle.enemyShieldBroken === true; const preserveLegacySwitchShieldFallback = enemyShieldBroken && state.battle.brokenEnemyUids === undefined;
    const safeSwitchTurn = Number.isFinite(state.battle.turn) ? Math.max(1, Math.floor(state.battle.turn)) : 1; const safeSwitchMaxPacts = Number.isFinite(state.battle.maxPactAttempts) ? Math.max(0, Math.floor(state.battle.maxPactAttempts)) : 0; const safeSwitchPactAttempts = Number.isFinite(state.battle.pactAttempts) ? Math.max(0, Math.floor(state.battle.pactAttempts)) : safeSwitchMaxPacts; const safeSwitchEnrage = Number.isFinite(state.battle.enemyEnrageStacks) ? Math.max(0, Math.floor(state.battle.enemyEnrageStacks)) : 0; let enemyAdvantageHits = Number.isFinite(state.battle.enemyAdvantageHits) ? Math.max(0, Math.floor(state.battle.enemyAdvantageHits)) : 0; const preserveLegacySwitchAdvantageFallback = enemyAdvantageHits > 0 && state.battle.enemyAdvantageHitsByUid === undefined;
    const switchBrokenEnemyUids = initBrokenEnemyUids(state.battle.brokenEnemyUids);
    const switchAdvantageHitsByUid = initEnemyAdvantageHitsByUid(
      state.battle.enemyAdvantageHitsByUid,
    ); const switchHostilityReliefByUid = initHostilityReliefByUid(state.battle.hostilityReliefByUid);
    let rawSwitchEnemies: unknown;
    try {
      rawSwitchEnemies = state.battle.enemies;
    } catch {
      rawSwitchEnemies = undefined;
    }
    let enemies = compactSparseEnemies(rawSwitchEnemies as readonly CreatureInstance[], undefined, true).enemies;
    const safeSwitchPactsAttempted = Number.isFinite(state.stats.pactsAttempted) ? Math.max(0, Math.floor(state.stats.pactsAttempted)) : 0; const safeSwitchPactsSucceeded = Number.isFinite(state.stats.pactsSucceeded) ? Math.max(0, Math.floor(state.stats.pactsSucceeded)) : 0;
    const safeSwitchBattlesWon = Number.isFinite(state.stats.battlesWon) ? Math.max(0, Math.floor(state.stats.battlesWon)) : 0;
    let damageDealt = Number.isFinite(state.stats.damageDealt) ? Math.max(0, Math.floor(state.stats.damageDealt)) : 0;
    let damageTaken = Number.isFinite(state.stats.damageTaken) ? Math.max(0, Math.floor(state.stats.damageTaken)) : 0;
    let creaturesLost = Number.isFinite(state.stats.creaturesLost) ? Math.max(0, Math.floor(state.stats.creaturesLost)) : 0;
    let bossState: BossBattleState | undefined = state.battle.bossState ?? undefined;
    let rngState: RngState = state.rngState;
    let floorHostility = Number.isFinite(state.floorHostility) ? Math.min(1_000_000, Math.max(0, Math.floor(state.floorHostility))) : 0;
    let codex: CodexSnapshot = readSafeStateCodex(state);
    let nextRelics: readonly RelicInstance[] = state.relics;
    const switchWeaknessAttemptedUids = new Set<string>();
    let switchBossSnap = captureBossActionSnap(
      bossState,
      enemies,
      events.length,
      switchAdvantageHitsByUid,
      switchWeaknessAttemptedUids,
    );
    let switchProtectedVuln = 0;
    let switchBossPostResolved = false;

    if (content !== undefined) {
      let guard = 0;
      const maxChainSteps = Math.max(1, partyMembers.length);
      const onHitTriggeredUids = new Set<string>();
      while (guard < maxChainSteps && enemies.some((e) => e != null && Number.isFinite(e.hp) && e.hp > 0)) {
        guard += 1;
        const switchFloor = getBossHpFloor(bossState, enemies);
        const enterState = triggerUnitPassives({
          state: {
            partyMembers,
            activeIndex,
            enemies,
            enemyShieldBroken,
            enemyAdvantageHits,
            damageDealt,
            damageTaken,
            creaturesLost,
            activeFainted: false,
            events,
            onHitTriggeredUids,
            relics: state.relics,
            battleTurn: safeSwitchTurn,
            triggeredOnceKeys: switchTriggeredOnceKeys,
            brokenEnemyUids: switchBrokenEnemyUids,
            enemyAdvantageHitsByUid: switchAdvantageHitsByUid, hostilityReliefByUid: switchHostilityReliefByUid,
            weaknessAttemptedUids: switchWeaknessAttemptedUids,
            ...(switchFloor !== undefined ? { bossHpFloor: switchFloor } : {}), ...(state.relicSynergyMode === true ? { relicSynergyMode: true } : {}),
          },
          ownerSide: 'player',
          ownerIndex: activeIndex,
          trigger: 'on_enter',
          depth: 0,
          content,
        });
        partyMembers = enterState.partyMembers;
        enemies = syncEnemyRows(enterState.enemies);
        enemyShieldBroken = enterState.enemyShieldBroken;
        enemyAdvantageHits = enterState.enemyAdvantageHits;
        damageDealt = enterState.damageDealt;
        damageTaken = enterState.damageTaken;
        creaturesLost = enterState.creaturesLost;
        if (!partyMembers.some((m) => m != null && m.hp > 0)) {
          events.push({ type: 'phase_changed', from: 'battle', to: 'gameover' });
          return {
            ...state,
            tick: nextTick,
            rngState,
            phase: 'gameover', floorHostility,
            party: { ...state.party, members: partyMembers, activeIndex },
            codex,
            battle: null,
            stats: {
              ...state.stats, battlesWon: safeSwitchBattlesWon, pactsAttempted: safeSwitchPactsAttempted, pactsSucceeded: safeSwitchPactsSucceeded,
              damageDealt,
              damageTaken,
              creaturesLost,
              deathFloor: Number.isFinite(state.floor) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(1, Math.floor(state.floor))) : 1,
              deathCause: resolveBossBattleDeathCause(state.battle.isBoss, enemies, 'passive_counter', bossState?.bossUid),
            },
            lastEvents: events,
          };
        }
        if (bossState != null) {
          const postSwitchBoss = resolveBossPostAction({
            bossState,
            snap: switchBossSnap,
            enemies,
            rngState,
            codex,
            damageDealt,
            events,
            enemyAdvantageHitsByUid: switchAdvantageHitsByUid,
            floor: state.floor,
            content,
            weaknessAttemptedOnBoss: switchWeaknessAttemptedUids.has(bossState.bossUid),
            protectedVulnerableStacks: switchProtectedVuln,
          });
          bossState = postSwitchBoss.bossState;
          enemies = postSwitchBoss.enemies;
          rngState = postSwitchBoss.rngState;
          codex = postSwitchBoss.codex;
          damageDealt = postSwitchBoss.damageDealt;
          switchProtectedVuln = postSwitchBoss.cleansedDebuffs
            ? postSwitchBoss.interruptVulnerableApplied
            : switchProtectedVuln + postSwitchBoss.interruptVulnerableApplied;
          switchWeaknessAttemptedUids.clear();
          switchBossSnap = captureBossActionSnap(
            bossState,
            enemies,
            events.length,
            switchAdvantageHitsByUid,
            switchWeaknessAttemptedUids,
          );
          switchBossPostResolved = true;
        }
        if ((partyMembers[activeIndex]?.hp ?? 0) > 0) {
          break;
        }
        const nextAlive = partyMembers.findIndex((m) => m != null && m.hp > 0);
        if (nextAlive < 0) {
          break;
        }
        const prevIdx = activeIndex;
        activeIndex = nextAlive;
        partyMembers = syncPartyRows(partyMembers, activeIndex);
        if (Number.isInteger(prevIdx) && prevIdx >= 0 && prevIdx < partyMembers.length) events.push({ type: 'active_switched', fromIndex: prevIdx, toIndex: activeIndex });
        if (!enemies.some((e) => e != null && Number.isFinite(e.hp) && e.hp > 0)) {
          break;
        }
      }
    }

    if (bossState != null && !switchBossPostResolved) {
      const postSwitchBoss = resolveBossPostAction({
        bossState,
        snap: switchBossSnap,
        enemies,
        rngState,
        codex,
        damageDealt,
        events,
        enemyAdvantageHitsByUid: switchAdvantageHitsByUid,
        floor: state.floor,
        content,
        weaknessAttemptedOnBoss: switchWeaknessAttemptedUids.has(bossState.bossUid),
        protectedVulnerableStacks: switchProtectedVuln,
      });
      bossState = postSwitchBoss.bossState;
      enemies = postSwitchBoss.enemies;
      rngState = postSwitchBoss.rngState;
      codex = postSwitchBoss.codex;
      damageDealt = postSwitchBoss.damageDealt;
    }

    const nextParty: PartyState = {
      ...state.party,
      activeIndex,
      members: partyMembers,
    };
    if (!enemies.some((e) => e != null && Number.isFinite(e.hp) && e.hp > 0)) {
      let resolvedDungeon = markEncounterResolved(state.dungeon, state.battle.encounterId);
      const recEvIdx = events.length;
      let recoveredParty = applyPostBattleRecovery(nextParty, events);
      if (bossState != null) {
        const bossWin = resolveBossVictoryRewards({
          bossState,
          party: recoveredParty,
          relics: nextRelics,
          rngState,
          floor: state.floor,
          maxFloors: state.maxFloors,
          floorHostility,
          bossPacted: bossState.bossPacted === true,
          standardHealAmount: sumHealEventsSince(events, recEvIdx),
          events,
          content,
          dungeon: resolvedDungeon,
          floorThemeMode: state.floorThemeMode === true,
          floorTheme: readSafeStateFloorTheme(state),
          battleRewardMode: state.battleRewardMode === true,
          altarMode: state.altarMode === true,
          relicSynergyMode: state.relicSynergyMode === true,
        });
        recoveredParty = bossWin.party;
        nextRelics = bossWin.relics;
        rngState = bossWin.rngState;
        floorHostility = bossWin.floorHostility;
        resolvedDungeon = bossWin.dungeon;
      } else if (state.battle.eliteTrialId !== undefined) { const trialWin = resolveEliteTrialVictoryRewards({ battle: state.battle, seed: state.seed, floor: state.floor, floorHostility, dungeon: resolvedDungeon, party: recoveredParty, relics: nextRelics, events, content, floorThemeMode: state.floorThemeMode === true, floorTheme: readSafeStateFloorTheme(state), battleRewardMode: state.battleRewardMode === true, altarMode: state.altarMode === true }); resolvedDungeon = trialWin.dungeon; recoveredParty = trialWin.party; nextRelics = trialWin.relics; floorHostility = trialWin.floorHostility; }
      events.push({ type: 'phase_changed', from: 'battle', to: 'explore' });
      return cloneCombatRunStateWithOverrides(state, {
        tick: nextTick,
        rngState,
        phase: 'explore',
        floorHostility,
        dungeon: resolvedDungeon,
        party: recoveredParty,
        relics: nextRelics,
        codex,
        battle: null,
        stats: {
          ...state.stats, pactsAttempted: safeSwitchPactsAttempted, pactsSucceeded: safeSwitchPactsSucceeded,
          battlesWon: safeSwitchBattlesWon + 1,
          damageDealt,
          damageTaken,
          creaturesLost,
        },
        lastEvents: events,
      });
    }

    const livingEnemies = enemies.filter((e) => e != null && Number.isFinite(e.hp) && e.hp > 0);
    const primaryEnemy = livingEnemies[0] ?? null;
    const livingPartyCount = partyMembers.filter((m) => m != null && m.hp > 0).length;
    const switchRelicProfile = computeRelicCombatProfile(state.relics, nextParty, content, state.relicSynergyMode);
    const {
      triggeredOnceKeys: _prevSwitchOnceKeys,
      brokenEnemyUids: _prevSwitchBrokenEnemyUids,
      enemyAdvantageHitsByUid: _prevSwitchAdvantageHitsByUid, hostilityReliefByUid: _prevSwitchHostilityReliefByUid,
      bossState: _prevSwitchBossState,
      ...switchBattleBase
    } = state.battle;
    void _prevSwitchOnceKeys;
    void _prevSwitchBrokenEnemyUids;
    void _prevSwitchAdvantageHitsByUid; void _prevSwitchHostilityReliefByUid;
    void _prevSwitchBossState;
    const serializedSwitchOnceKeys = serializeTriggeredOnceKeys(switchTriggeredOnceKeys);
    const serializedSwitchBrokenUids = preserveLegacySwitchShieldFallback
      ? undefined
      : serializeBrokenEnemyUids(switchBrokenEnemyUids);
    const serializedSwitchAdvantageHits = preserveLegacySwitchAdvantageFallback
      ? undefined
      : serializeEnemyAdvantageHitsByUid(switchAdvantageHitsByUid); const serializedSwitchHostilityRelief = serializeHostilityReliefByUid(switchHostilityReliefByUid, enemies);
    return cloneCombatRunStateWithOverrides(state, {
      tick: nextTick,
      rngState, floorHostility,
      party: nextParty,
      codex,
      battle: {
        ...switchBattleBase, turn: safeSwitchTurn, enemyEnrageStacks: safeSwitchEnrage, pactAttempts: safeSwitchPactAttempts, maxPactAttempts: safeSwitchMaxPacts,
        enemies,
        skillCooldowns: snapshotSafeCooldownsRecord(readSafeBattleCooldowns(state.battle)),
        enemyIntents: buildEnemyIntents(
          enemies,
          partyMembers[activeIndex],
          safeSwitchTurn,
          content,
          readSafeBattleCooldowns(state.battle),
          livingPartyCount,
          partyMembers,
          switchRelicProfile.defenseBp,
          bossState,
        ),
        enemyShieldBroken,
        enemyAdvantageHits,
        pactTargetUid: primaryEnemy?.uid ?? null,
        pactFactors: computePactFactors(
          primaryEnemy,
          nextParty,
          floorHostility,
          isBossTargetEnemy(state.battle.isBoss, enemies, primaryEnemy, readSafeBossUid(bossState), isBossStateRecord(bossState)),
          enemyShieldBroken,
          livingEnemies.length,
          content,
          enemyAdvantageHits,
          switchRelicProfile.pactBonusBp + getEliteTrialPactBonusBp(state.battle),
          serializedSwitchBrokenUids,
          serializedSwitchAdvantageHits, isBossPhaseLockedForPact(bossState, primaryEnemy),
        ),
        ...(serializedSwitchOnceKeys !== undefined
          ? { triggeredOnceKeys: serializedSwitchOnceKeys }
          : {}),
        ...(serializedSwitchBrokenUids !== undefined
          ? { brokenEnemyUids: serializedSwitchBrokenUids }
          : {}),
        ...(serializedSwitchAdvantageHits !== undefined
          ? { enemyAdvantageHitsByUid: serializedSwitchAdvantageHits }
          : {}), ...(serializedSwitchHostilityRelief !== undefined ? { hostilityReliefByUid: serializedSwitchHostilityRelief } : {}),
        ...(bossState != null ? { bossState } : {}),
      },
      stats: {
        ...state.stats, battlesWon: safeSwitchBattlesWon, pactsAttempted: safeSwitchPactsAttempted, pactsSucceeded: safeSwitchPactsSucceeded,
        damageDealt,
        damageTaken,
        creaturesLost,
      },
      lastEvents: events,
    });
  }

  const sanSwitch = sanitizeBattleEnemiesState(state, undefined, true);
  return resolveSpeedOrderedBattleTurn(
    sanSwitch.state,
    sanSwitch.battle,
    { kind: 'switch_active', toIndex },
    nextTick,
    content,
  );
}

const BOSS_TROPHY_BONUS_HEAL_BP = 2000;
const BOSS_TROPHY_FALLBACK_HEAL_BP = 1500;
const BOSS_TROPHY_HOSTILITY_RELIEF = 10;
const BOSS_BASE_VISION_RADIUS = 7;
const BOSS_MIN_VISION_RADIUS = 3;
const BOSS_MAX_VISION_RADIUS = 10;

interface BossActionSnapshot {
  readonly bossHp: number;
  readonly bossShield: number;
  readonly advHits: number;
  readonly bossWeakness: number;
  readonly bossChargeLock: number;
  readonly livingAdds: number;
  readonly eventsLen: number;
}

function buildBossUltimateIntent(
  enemy: CreatureInstance,
  _enemies: readonly CreatureInstance[],
  activePlayer: CreatureInstance | undefined,
  partyMembers: readonly CreatureInstance[] | undefined,
  defenseBp: number,
  bossState: BossBattleState | undefined,
): EnemyIntent | null {
  if (!isBossStateRecord(bossState) || enemy == null || enemy.hp <= 0) {
    return null;
  }
  let bossUid: unknown;
  let charge: BossBattleState['charge'] | undefined;
  let remainingTurns: unknown;
  let ultimateId: unknown;
  let targetRow: unknown;
  let basePower: unknown;
  let element: unknown;
  try {
    bossUid = bossState.bossUid;
    if (typeof bossUid !== 'string' || enemy.uid !== bossUid) {
      return null;
    }
    charge = bossState.charge;
    if (charge == null || typeof charge !== 'object' || Array.isArray(charge)) {
      return null;
    }
    remainingTurns = charge.remainingTurns;
    ultimateId = charge.ultimateId;
    targetRow = charge.targetRow;
    basePower = charge.basePower;
    element = charge.element;
  } catch {
    return null;
  }
  if (
    typeof ultimateId !== 'string' ||
    (targetRow !== 'front' && targetRow !== 'back' && targetRow !== 'all') ||
    typeof remainingTurns !== 'number' ||
    !Number.isFinite(remainingTurns) ||
    typeof basePower !== 'number' ||
    !Number.isFinite(basePower) ||
    (element !== 'metal' && element !== 'wood' && element !== 'water' && element !== 'fire' && element !== 'earth')
  ) {
    return null;
  }
  if (remainingTurns > 1) {
    return {
      actorUid: enemy.uid,
      skillId: ultimateId,
      targetSide: 'player',
      targetRow,
      estimatedDamage: 0,
    };
  }
  let previewTarget: CreatureInstance | undefined;
  if (targetRow === 'back') {
    previewTarget =
      partyMembers?.find((member) => member != null && member.hp > 0 && member.row === 'back') ??
      (activePlayer !== undefined && activePlayer.hp > 0 ? activePlayer : undefined);
  } else {
    previewTarget =
      activePlayer !== undefined && activePlayer.hp > 0
        ? activePlayer
        : partyMembers?.find((member) => member != null && member.hp > 0);
  }
  const estimatedDamage =
    previewTarget !== undefined
      ? computeIntegerSkillDamage({
          attackerAtk: enemy.atk,
          skillPower: 100,
          basePower,
          powerScaleBp: enemy.powerScaleBp ?? BP_UNIT,
          attackElement: element,
          defenderDef: previewTarget.def,
          defenderElement: previewTarget.element,
          defenderRow: previewTarget.row,
          rowWeightBp: FRONT_ROW_DAMAGE_BP,
          defenderCorrodeStacks: getStatusStacks(previewTarget, STATUS_CORRODE),
          defenderVulnerableStacks: getStatusStacks(previewTarget, STATUS_VULNERABLE),
          attackerWeaknessStacks: getStatusStacks(enemy, STATUS_WEAKNESS),
          attackerClan: enemy.clan,
          attackerHp: enemy.hp,
          attackerMaxHp: enemy.maxHp,
          attackerEmberStacks: getStatusStacks(enemy, STATUS_EMBER),
          defenseBp,
        }).totalDamage
      : Math.max(1, basePower);
  return {
    actorUid: enemy.uid,
    skillId: ultimateId,
    targetSide: 'player',
    targetRow,
    estimatedDamage,
  };
}

function captureBossActionSnap(
  bossState: BossBattleState | undefined,
  enemies: readonly CreatureInstance[],
  eventsLen: number,
  enemyAdvantageHitsByUid: ReadonlyMap<string, number>,
  weaknessAttemptedUids?: Set<string>,
): BossActionSnapshot | null {
  weaknessAttemptedUids?.clear();
  if (bossState == null) {
    return null;
  }
  const boss = enemies.find((enemy) => enemy.uid === bossState.bossUid);
  let livingAdds = 0;
  for (const enemy of enemies) {
    if (enemy.uid !== bossState.bossUid && enemy.hp > 0) {
      livingAdds += 1;
    }
  }
  return {
    bossHp: boss?.hp ?? 0,
    bossShield: boss?.shield ?? 0,
    advHits: enemyAdvantageHitsByUid.get(bossState.bossUid) ?? 0,
    bossWeakness: boss !== undefined ? getStatusStacks(boss, STATUS_WEAKNESS) : 0,
    bossChargeLock: boss !== undefined ? getStatusStacks(boss, STATUS_CHARGE_LOCK) : 0,
    livingAdds,
    eventsLen,
  };
}

function hasShieldBrokenEventSince(
  events: readonly SimEvent[],
  startIdx: number,
  targetUid: string,
): boolean {
  for (let i = startIdx; i < events.length; i += 1) {
    const ev = events[i];
    if (ev?.type === 'shield_broken' && ev.targetUid === targetUid) {
      return true;
    }
  }
  return false;
}

function hasWeaknessAppliedEventSince(
  events: readonly SimEvent[],
  startIdx: number,
  targetUid: string,
): boolean {
  for (let i = startIdx; i < events.length; i += 1) {
    const ev = events[i];
    if (ev?.type === 'weakness_applied' && ev.targetUid === targetUid && ev.stacks > 0) {
      return true;
    }
  }
  return false;
}

function hasStatusAppliedEventSince(
  events: readonly SimEvent[],
  startIdx: number,
  targetUid: string,
  statusId: string,
): boolean {
  for (let i = startIdx; i < events.length; i += 1) {
    const ev = events[i];
    if (
      ev?.type === 'status_applied' &&
      ev.targetUid === targetUid &&
      ev.statusId === statusId &&
      ev.stacks > 0
    ) {
      return true;
    }
  }
  return false;
}

const MAX_SAFE_CODEX_AFFIXES = 256;
const MAX_SAFE_CODEX_ENTRIES = 512;
const MAX_SAFE_SELECT_ENEMY_SKILLS = 64;

function readSafeCodexAffixList(raw: unknown): readonly string[] {
  if (raw == null || typeof raw !== 'object') {
    return [];
  }
  let len: unknown;
  try {
    if (!Array.isArray(raw)) {
      return [];
    }
    len = (raw as readonly unknown[]).length;
  } catch {
    return [];
  }
  if (typeof len !== 'number' || !Number.isInteger(len) || len <= 0) {
    return [];
  }
  const scanLen = len > MAX_SAFE_CODEX_AFFIXES ? MAX_SAFE_CODEX_AFFIXES : len;
  const arr = raw as readonly unknown[];
  const out: string[] = [];
  for (let i = 0; i < scanLen; i += 1) {
    let hasSlot = false;
    try {
      hasSlot = Object.prototype.hasOwnProperty.call(arr, i);
    } catch {
      continue;
    }
    if (!hasSlot) {
      continue;
    }
    let item: unknown;
    try {
      item = arr[i];
    } catch {
      continue;
    }
    if (typeof item !== 'string') {
      continue;
    }
    const trimmed = item.trim();
    if (trimmed.length > 0 && !isUnsafeAffixKey(trimmed) && !out.includes(trimmed)) {
      out.push(trimmed);
    }
  }
  return out;
}

function snapshotSafeCodexEntry(rawEntry: unknown, fallbackSpeciesId: string): CodexEntry | null {
  if (rawEntry == null || typeof rawEntry !== 'object') {
    return null;
  }
  try {
    if (Array.isArray(rawEntry)) {
      return null;
    }
    const rec = rawEntry as Record<string, unknown>;
    const rawId = rec['speciesId'];
    const rawSeen = rec['seenCount'];
    const rawPacted = rec['pactedCount'];
    const rawAffixes = rec['discoveredAffixes'];
    const speciesId =
      typeof rawId === 'string' && rawId.trim().length > 0 && !isUnsafeAffixKey(rawId)
        ? rawId
        : fallbackSpeciesId;
    const seenCount =
      typeof rawSeen === 'number' && Number.isFinite(rawSeen) && rawSeen > 0
        ? Math.min(Number.MAX_SAFE_INTEGER, Math.floor(rawSeen))
        : 0;
    const pactedCount =
      typeof rawPacted === 'number' && Number.isFinite(rawPacted) && rawPacted > 0
        ? Math.min(Number.MAX_SAFE_INTEGER, Math.floor(rawPacted))
        : 0;
    const discoveredAffixes = readSafeCodexAffixList(rawAffixes);
    return {
      speciesId,
      seenCount,
      pactedCount,
      discoveredAffixes,
    };
  } catch {
    return null;
  }
}

function snapshotSafeCodexForWrite(codex: CodexSnapshot | null | undefined): CodexSnapshot {
  const empty: CodexSnapshot = {
    entries: {},
    pactedSpeciesCount: 0,
    totalSpeciesCount: 0,
    globalBonusBp: 0,
  };
  if (codex == null || typeof codex !== 'object') {
    return empty;
  }
  try {
    if (Array.isArray(codex)) {
      return empty;
    }
  } catch {
    return empty;
  }
  let rawEntries: unknown;
  let rawPactedCount: unknown;
  let rawTotalCount: unknown;
  let rawBonusBp: unknown;
  try {
    rawEntries = codex.entries;
  } catch {
    rawEntries = undefined;
  }
  try {
    rawPactedCount = codex.pactedSpeciesCount;
  } catch {
    rawPactedCount = 0;
  }
  try {
    rawTotalCount = codex.totalSpeciesCount;
  } catch {
    rawTotalCount = 0;
  }
  try {
    rawBonusBp = codex.globalBonusBp;
  } catch {
    rawBonusBp = 0;
  }
  const safeEntries: Record<string, CodexEntry> = {};
  if (rawEntries != null && typeof rawEntries === 'object') {
    let entryKeys: string[] = [];
    try {
      if (!Array.isArray(rawEntries)) {
        entryKeys = Object.keys(rawEntries);
      }
    } catch {
      entryKeys = [];
    }
    const maxKeys = entryKeys.length > MAX_SAFE_CODEX_ENTRIES ? MAX_SAFE_CODEX_ENTRIES : entryKeys.length;
    for (let i = 0; i < maxKeys; i += 1) {
      const key = entryKeys[i];
      if (key === undefined || key.length === 0 || isUnsafeAffixKey(key)) {
        continue;
      }
      let rawVal: unknown;
      try {
        rawVal = (rawEntries as Record<string, unknown>)[key];
      } catch {
        continue;
      }
      const snapped = snapshotSafeCodexEntry(rawVal, key);
      if (snapped !== null) {
        safeEntries[key] = snapped;
      }
    }
  }
  const pactedSpeciesCount =
    typeof rawPactedCount === 'number' && Number.isFinite(rawPactedCount) && rawPactedCount > 0
      ? Math.min(Number.MAX_SAFE_INTEGER, Math.floor(rawPactedCount))
      : 0;
  const totalSpeciesCount =
    typeof rawTotalCount === 'number' && Number.isFinite(rawTotalCount) && rawTotalCount > 0
      ? Math.min(Number.MAX_SAFE_INTEGER, Math.floor(rawTotalCount))
      : 0;
  const globalBonusBp =
    typeof rawBonusBp === 'number' && Number.isFinite(rawBonusBp) && rawBonusBp > 0
      ? Math.min(1000, Math.floor(rawBonusBp))
      : 0;
  return {
    entries: safeEntries,
    pactedSpeciesCount,
    totalSpeciesCount,
    globalBonusBp,
  };
}

function readSafeStateCodex(state: RunState): CodexSnapshot {
  try {
    const raw = state.codex;
    if (raw != null && typeof raw === 'object' && !Array.isArray(raw)) {
      return raw;
    }
  } catch {
    // Fall through to clean empty codex snapshot
  }
  return {
    entries: {},
    pactedSpeciesCount: 0,
    totalSpeciesCount: 0,
    globalBonusBp: 0,
  };
}

function readSafeCodexGlobalBonusBp(codex: CodexSnapshot | null | undefined): number {
  if (codex == null || typeof codex !== 'object') {
    return 0;
  }
  try {
    const raw: unknown = codex.globalBonusBp;
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0
      ? Math.min(1000, Math.floor(raw))
      : 0;
  } catch {
    return 0;
  }
}

function readSafeSkillIdsForSelectEnemy(enemy: CreatureInstance): readonly string[] | null {
  if (enemy == null || typeof enemy !== 'object') {
    return null;
  }
  let rawSkillIds: unknown;
  try {
    if (Array.isArray(enemy)) {
      return null;
    }
    rawSkillIds = enemy.skillIds;
  } catch {
    return null;
  }
  if (rawSkillIds == null || typeof rawSkillIds !== 'object') {
    return null;
  }
  let len: unknown;
  try {
    if (!Array.isArray(rawSkillIds)) {
      return null;
    }
    len = (rawSkillIds as readonly unknown[]).length;
  } catch {
    return null;
  }
  if (typeof len !== 'number' || !Number.isInteger(len) || len <= 0) {
    return null;
  }
  const scanLen = len > MAX_SAFE_SELECT_ENEMY_SKILLS ? MAX_SAFE_SELECT_ENEMY_SKILLS : len;
  const arr = rawSkillIds as readonly unknown[];
  const out: string[] = [];
  for (let i = 0; i < scanLen; i += 1) {
    let hasSlot = false;
    try {
      hasSlot = Object.prototype.hasOwnProperty.call(arr, i);
    } catch {
      continue;
    }
    if (!hasSlot) {
      continue;
    }
    let val: unknown;
    try {
      val = arr[i];
    } catch {
      continue;
    }
    if (typeof val === 'string' && val.length > 0) {
      out.push(val);
    }
  }
  return out;
}

function createFallbackEnemyStrikeSafe(enemy: CreatureInstance): SkillSpec {
  let element: Element = 'wood';
  if (enemy != null && typeof enemy === 'object') {
    try {
      const rawEl: unknown = enemy.element;
      if (
        rawEl === 'metal' ||
        rawEl === 'wood' ||
        rawEl === 'water' ||
        rawEl === 'fire' ||
        rawEl === 'earth'
      ) {
        element = rawEl;
      }
    } catch {
      element = 'wood';
    }
  }
  return {
    skillId: DEFAULT_SKILL_ID,
    element,
    trigger: 'active',
    target: 'enemy_active',
    effect: 'damage',
    power: DEFAULT_SKILL_POWER,
    cost: { type: 'none', amount: 0 },
    weaknessStacks: 0,
  };
}

function readSafeEnemyChargeForSelectEnemy(enemy: CreatureInstance): number {
  try {
    const raw: unknown = enemy.charge;
    return typeof raw === 'number' && Number.isFinite(raw) ? Math.floor(raw) : 0;
  } catch {
    return 0;
  }
}

function readSafeActivePlayerForSelectEnemy(
  activePlayer: CreatureInstance | undefined,
): CreatureInstance | undefined {
  if (activePlayer == null || typeof activePlayer !== 'object') {
    return undefined;
  }
  try {
    if (Array.isArray(activePlayer)) {
      return undefined;
    }
    const uid: unknown = activePlayer.uid;
    return typeof uid === 'string' ? activePlayer : undefined;
  } catch {
    return undefined;
  }
}

function readSafeCooldownsForSelectEnemy(
  cooldowns: Readonly<Record<string, number>> | null | undefined,
): Readonly<Record<string, number>> {
  if (cooldowns == null || typeof cooldowns !== 'object') {
    return {};
  }
  try {
    if (Array.isArray(cooldowns)) {
      return {};
    }
    return cooldowns;
  } catch {
    return {};
  }
}

function resolveSkillSpecByIdSafe(
  enemy: CreatureInstance,
  id: string,
  content?: ContentPack,
): SkillSpec {
  try {
    return resolveSkillSpecById(enemy, id, content);
  } catch {
    return createFallbackEnemyStrikeSafe(enemy);
  }
}

const MAX_SAFE_COOLDOWN_KEYS = 256;

function snapshotSafeCooldownsRecord(cooldowns: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (cooldowns == null || typeof cooldowns !== 'object') {
    return out;
  }
  let keys: string[];
  try {
    if (Array.isArray(cooldowns)) {
      return out;
    }
    keys = Object.keys(cooldowns);
  } catch {
    return out;
  }
  const scanLen = keys.length > MAX_SAFE_COOLDOWN_KEYS ? MAX_SAFE_COOLDOWN_KEYS : keys.length;
  const rec = cooldowns as Record<string, unknown>;
  for (let i = 0; i < scanLen; i += 1) {
    const key = keys[i];
    if (key === undefined || key.length === 0 || isUnsafeAffixKey(key)) {
      continue;
    }
    let raw: unknown;
    try {
      raw = rec[key];
    } catch {
      continue;
    }
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
      const floored = Math.floor(raw);
      if (floored > 0) {
        out[key] = floored;
      }
    }
  }
  return out;
}

function readSafeBattleCooldowns(
  battle: Pick<BattleState, 'skillCooldowns'> | null | undefined,
): Readonly<Record<string, number>> {
  if (battle == null || typeof battle !== 'object') {
    return {};
  }
  try {
    const raw = battle.skillCooldowns;
    return raw != null && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

function sanitizeBattleCooldownsIfDirty(
  battle: BattleState,
): { readonly changed: boolean; readonly cooldowns: Readonly<Record<string, number>> } {
  let desc: PropertyDescriptor | undefined;
  let descFailed = false;
  try {
    desc = Object.getOwnPropertyDescriptor(battle, 'skillCooldowns');
  } catch {
    descFailed = true;
  }
  if (descFailed) {
    return { changed: true, cooldowns: {} };
  }
  const isAccessor = desc !== undefined && ('get' in desc || 'set' in desc);
  const isNonEnum = desc !== undefined && desc.enumerable !== true;
  let raw: unknown;
  try {
    raw = isAccessor ? battle.skillCooldowns : desc?.value;
  } catch {
    return { changed: true, cooldowns: {} };
  }
  if (raw == null || typeof raw !== 'object') {
    return { changed: true, cooldowns: {} };
  }
  let keys: string[];
  try {
    if (Array.isArray(raw)) {
      return { changed: true, cooldowns: {} };
    }
    const proto: unknown = Object.getPrototypeOf(raw);
    if (proto !== Object.prototype && proto !== null) {
      return { changed: true, cooldowns: snapshotSafeCooldownsRecord(raw) };
    }
    keys = Object.keys(raw);
  } catch {
    return { changed: true, cooldowns: {} };
  }
  if (keys.length > MAX_SAFE_COOLDOWN_KEYS) {
    return { changed: true, cooldowns: snapshotSafeCooldownsRecord(raw) };
  }
  let dirty = isAccessor || isNonEnum;
  if (!dirty) {
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (k === undefined || k.length === 0 || isUnsafeAffixKey(k)) {
        dirty = true;
        break;
      }
      let kDesc: PropertyDescriptor | undefined;
      try {
        kDesc = Object.getOwnPropertyDescriptor(raw, k);
      } catch {
        dirty = true;
        break;
      }
      if (
        kDesc === undefined ||
        !('value' in kDesc) ||
        kDesc.enumerable !== true ||
        typeof kDesc.value !== 'number' ||
        !Number.isInteger(kDesc.value) ||
        kDesc.value < 0 ||
        Object.is(kDesc.value, -0)
      ) {
        dirty = true;
        break;
      }
    }
  }
  if (!dirty) {
    return { changed: false, cooldowns: raw as Readonly<Record<string, number>> };
  }
  return { changed: true, cooldowns: snapshotSafeCooldownsRecord(raw) };
}

function cloneBattleWithOverrides(
  battle: BattleState,
  overrides: Readonly<Record<string, unknown>>,
): BattleState {
  const cloned: Record<string, unknown> = {};
  let keys: string[] = [];
  try {
    keys = Object.keys(battle);
  } catch {
    keys = [];
  }
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    if (key === undefined || isUnsafeAffixKey(key)) {
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(overrides, key)) {
      cloned[key] = overrides[key];
      continue;
    }
    try {
      cloned[key] = (battle as unknown as Record<string, unknown>)[key];
    } catch {
      continue;
    }
  }
  const overrideKeys = Object.keys(overrides);
  for (let i = 0; i < overrideKeys.length; i += 1) {
    const key = overrideKeys[i];
    if (key !== undefined && !isUnsafeAffixKey(key) && !Object.prototype.hasOwnProperty.call(cloned, key)) {
      cloned[key] = overrides[key];
    }
  }
  return cloned as unknown as BattleState;
}

function readSafeBossUid(bossState: unknown): string | undefined {
  if (!isBossStateRecord(bossState)) {
    return undefined;
  }
  try {
    const uid: unknown = bossState.bossUid;
    return typeof uid === 'string' ? uid : undefined;
  } catch {
    return undefined;
  }
}

function snapshotSafeBossChargeForInit(rawCharge: unknown): BossBattleState['charge'] {
  if (rawCharge == null || typeof rawCharge !== 'object') {
    return null;
  }
  try {
    if (Array.isArray(rawCharge)) {
      return null;
    }
    const c = rawCharge as Record<string, unknown>;
    const ultimateId = c['ultimateId'];
    const element = c['element'];
    const targetRow = c['targetRow'];
    const basePower = c['basePower'];
    const pierceShield = c['pierceShield'];
    const remainingTurns = c['remainingTurns'];
    const totalTurns = c['totalTurns'];
    const rawKinds = c['interruptKinds'];
    const interruptMinWeakness = c['interruptMinWeakness'];
    const backlashDamageBp = c['backlashDamageBp'];
    const backlashWeakness = c['backlashWeakness'];
    const backlashVulnerable = c['backlashVulnerable'];
    const applyCorrode = c['applyCorrode'];
    const applySeal = c['applySeal'];
    const applyWeakness = c['applyWeakness'];
    const applyVulnerable = c['applyVulnerable'];
    const applySelfEmber = c['applySelfEmber'];
    if (
      typeof ultimateId !== 'string' ||
      (element !== 'metal' && element !== 'wood' && element !== 'water' && element !== 'fire' && element !== 'earth') ||
      (targetRow !== 'front' && targetRow !== 'back' && targetRow !== 'all') ||
      typeof basePower !== 'number' ||
      !Number.isFinite(basePower) ||
      typeof remainingTurns !== 'number' ||
      !Number.isFinite(remainingTurns) ||
      typeof totalTurns !== 'number' ||
      !Number.isFinite(totalTurns)
    ) {
      return null;
    }
    const kinds: NonNullable<BossBattleState['charge']>['interruptKinds'][number][] = [];
    if (Array.isArray(rawKinds)) {
      const kLen = rawKinds.length > 16 ? 16 : rawKinds.length;
      for (let i = 0; i < kLen; i += 1) {
        if (!Object.prototype.hasOwnProperty.call(rawKinds, i)) continue;
        const k = rawKinds[i];
        if (
          k === 'shield_break' ||
          k === 'counter_element' ||
          k === 'min_weakness' ||
          k === 'charge_lock' ||
          k === 'clear_adds'
        ) {
          kinds.push(k);
        }
      }
    }
    const safeBasePower = Math.floor(basePower);
    const safeRemainingTurns = Math.floor(remainingTurns);
    const safeTotalTurns = Math.floor(totalTurns);
    const safeBacklashDamageBp =
      typeof backlashDamageBp === 'number' && Number.isFinite(backlashDamageBp)
        ? Math.floor(backlashDamageBp)
        : 0;
    const safeBacklashWeakness =
      typeof backlashWeakness === 'number' && Number.isFinite(backlashWeakness)
        ? Math.floor(backlashWeakness)
        : 0;
    const safeBacklashVulnerable =
      typeof backlashVulnerable === 'number' && Number.isFinite(backlashVulnerable)
        ? Math.floor(backlashVulnerable)
        : 0;
    return {
      ultimateId,
      element,
      targetRow,
      basePower: safeBasePower === 0 ? 0 : safeBasePower,
      pierceShield: pierceShield === true,
      remainingTurns: safeRemainingTurns === 0 ? 0 : safeRemainingTurns,
      totalTurns: safeTotalTurns === 0 ? 0 : safeTotalTurns,
      interruptKinds: kinds,
      ...(typeof interruptMinWeakness === 'number' && Number.isFinite(interruptMinWeakness)
        ? { interruptMinWeakness: Math.floor(interruptMinWeakness) === 0 ? 0 : Math.floor(interruptMinWeakness) }
        : {}),
      backlashDamageBp: safeBacklashDamageBp === 0 ? 0 : safeBacklashDamageBp,
      backlashWeakness: safeBacklashWeakness === 0 ? 0 : safeBacklashWeakness,
      backlashVulnerable: safeBacklashVulnerable === 0 ? 0 : safeBacklashVulnerable,
      ...(typeof applyCorrode === 'number' && Number.isFinite(applyCorrode)
        ? { applyCorrode: Math.floor(applyCorrode) === 0 ? 0 : Math.floor(applyCorrode) }
        : {}),
      ...(typeof applySeal === 'number' && Number.isFinite(applySeal)
        ? { applySeal: Math.floor(applySeal) === 0 ? 0 : Math.floor(applySeal) }
        : {}),
      ...(typeof applyWeakness === 'number' && Number.isFinite(applyWeakness)
        ? { applyWeakness: Math.floor(applyWeakness) === 0 ? 0 : Math.floor(applyWeakness) }
        : {}),
      ...(typeof applyVulnerable === 'number' && Number.isFinite(applyVulnerable)
        ? { applyVulnerable: Math.floor(applyVulnerable) === 0 ? 0 : Math.floor(applyVulnerable) }
        : {}),
      ...(typeof applySelfEmber === 'number' && Number.isFinite(applySelfEmber)
        ? { applySelfEmber: Math.floor(applySelfEmber) === 0 ? 0 : Math.floor(applySelfEmber) }
        : {}),
    };
  } catch {
    return null;
  }
}

function snapshotSafeBossStateForInit(bossState: unknown): BossBattleState | undefined {
  if (!isBossStateRecord(bossState)) {
    return undefined;
  }
  try {
    const rec = bossState as unknown as Record<string, unknown>;
    const archetypeId = rec['archetypeId'];
    const rawBossUid = rec['bossUid'];
    const phase = rec['phase'];
    const maxPhases = rec['maxPhases'];
    const rawThresholds = rec['phaseThresholdsBp'];
    const turnsSinceCharge = rec['turnsSinceCharge'];
    const summonCount = rec['summonCount'];
    const rawCharge = rec['charge'];
    const bossPacted = rec['bossPacted'];
    if (typeof archetypeId !== 'string') {
      return undefined;
    }
    const bossUid = typeof rawBossUid === 'string' ? rawBossUid : '';
    const thresholds: number[] = [];
    if (Array.isArray(rawThresholds)) {
      const tLen = rawThresholds.length > 16 ? 16 : rawThresholds.length;
      for (let i = 0; i < tLen; i += 1) {
        if (!Object.prototype.hasOwnProperty.call(rawThresholds, i)) continue;
        const val = rawThresholds[i];
        if (typeof val === 'number' && Number.isFinite(val)) {
          const floored = Math.floor(val);
          thresholds.push(floored === 0 ? 0 : floored);
        }
      }
    }
    const safePhase: 1 | 2 | 3 =
      phase === 1 || phase === 2 || phase === 3
        ? phase
        : typeof phase === 'number' && Number.isFinite(phase)
          ? (Math.max(1, Math.min(3, Math.floor(phase))) as 1 | 2 | 3)
          : 1;
    const safeMaxPhases: 2 | 3 = maxPhases === 3 ? 3 : 2;
    const safeTurnsSinceCharge =
      typeof turnsSinceCharge === 'number' && Number.isFinite(turnsSinceCharge) && turnsSinceCharge > 0
        ? Math.floor(turnsSinceCharge)
        : 0;
    const safeSummonCount =
      typeof summonCount === 'number' && Number.isFinite(summonCount) && summonCount > 0
        ? Math.floor(summonCount)
        : 0;
    return {
      archetypeId: archetypeId as BossBattleState['archetypeId'],
      bossUid,
      phase: safePhase,
      maxPhases: safeMaxPhases,
      phaseThresholdsBp: thresholds,
      turnsSinceCharge: safeTurnsSinceCharge,
      summonCount: safeSummonCount,
      charge: snapshotSafeBossChargeForInit(rawCharge),
      ...(bossPacted === true ? { bossPacted: true as const } : {}),
    };
  } catch {
    return undefined;
  }
}

function prepareInitialBattleInputsSafe(
  encounter: EncounterNode,
  enemyOrEnemies: CreatureInstance | readonly CreatureInstance[],
  party: PartyState,
  floorHostility: number,
  relics?: readonly RelicInstance[],
  extraPactBonusBp = 0,
  bossState?: BossBattleState,
): {
  readonly isBoss: boolean;
  readonly encounterId: string;
  readonly enemies: readonly CreatureInstance[];
  readonly livingEnemies: readonly CreatureInstance[];
  readonly primaryEnemy: CreatureInstance | null;
  readonly safeParty: PartyState;
  readonly nonNullPartyMembers: readonly CreatureInstance[];
  readonly activePlayer: CreatureInstance | undefined;
  readonly livingPartyCount: number;
  readonly safeRelics: readonly RelicInstance[];
  readonly safeHostility: number;
  readonly safeExtraPactBonusBp: number;
  readonly safeBossState: BossBattleState | undefined;
} {
  let isBoss = false;
  let encounterId = '';
  if (encounter != null && typeof encounter === 'object') {
    try {
      isBoss = encounter.tier === 'boss';
    } catch {
      isBoss = false;
    }
    try {
      const rawId: unknown = encounter.id;
      encounterId = typeof rawId === 'string' ? rawId : '';
    } catch {
      encounterId = '';
    }
  }

  let compactedEnemies: readonly CreatureInstance[] = [];
  if (enemyOrEnemies != null && typeof enemyOrEnemies === 'object') {
    let isArr = false;
    let isArrOk = true;
    try {
      isArr = Array.isArray(enemyOrEnemies);
    } catch {
      isArrOk = false;
    }
    if (isArrOk) {
      compactedEnemies = isArr
        ? compactSparseEnemies(enemyOrEnemies as readonly CreatureInstance[], undefined, true).enemies
        : compactSparseEnemies([enemyOrEnemies as CreatureInstance], undefined, true).enemies;
    }
  }
  const enemies = syncEnemyRows(compactedEnemies);
  const livingEnemies = enemies.filter((enemy) => enemy != null && Number.isFinite(enemy.hp) && enemy.hp > 0);
  const primaryEnemy = livingEnemies[0] ?? null;

  let rawPartyMembers: unknown = undefined;
  let rawActiveIndex: unknown = 0;
  let partyReadable = false;
  if (party != null && typeof party === 'object') {
    try {
      if (!Array.isArray(party)) {
        rawPartyMembers = party.members;
        rawActiveIndex = party.activeIndex;
        partyReadable = true;
      }
    } catch {
      partyReadable = false;
    }
  }
  const safeMembers: readonly CreatureInstance[] = partyReadable
    ? sanitizeNonNullCreaturesInPlace(rawPartyMembers as readonly CreatureInstance[], true)
    : [];
  const safeActiveIndex =
    typeof rawActiveIndex === 'number' &&
    Number.isInteger(rawActiveIndex) &&
    rawActiveIndex >= 0 &&
    rawActiveIndex < safeMembers.length
      ? rawActiveIndex
      : 0;
  const activePlayer =
    typeof rawActiveIndex === 'number' &&
    Number.isInteger(rawActiveIndex) &&
    rawActiveIndex >= 0 &&
    rawActiveIndex < safeMembers.length
      ? (safeMembers[rawActiveIndex] ?? undefined)
      : undefined;
  const hasNullMember = safeMembers.findIndex((member) => member == null) !== -1;
  const nonNullPartyMembers = hasNullMember
    ? safeMembers.filter((member) => member != null)
    : safeMembers;
  const livingPartyCount = nonNullPartyMembers.filter(
    (member) => Number.isFinite(member.hp) && member.hp > 0,
  ).length;
  const safeParty: PartyState = {
    members: safeMembers,
    activeIndex: safeActiveIndex,
    maxSize: 3,
  };
  const safeRelics = relics !== undefined ? compactRelicListSafe(relics) : [];
  const safeHostility = Number.isFinite(floorHostility) ? floorHostility : 0;
  const safeExtraPactBonusBp = Number.isFinite(extraPactBonusBp) ? extraPactBonusBp : 0;
  const safeBossState = snapshotSafeBossStateForInit(bossState);

  return {
    isBoss,
    encounterId,
    enemies,
    livingEnemies,
    primaryEnemy,
    safeParty,
    nonNullPartyMembers,
    activePlayer,
    livingPartyCount,
    safeRelics,
    safeHostility,
    safeExtraPactBonusBp,
    safeBossState,
  };
}

function recordSpeciesSeenInBattle(codex: CodexSnapshot, speciesId: string): CodexSnapshot {
  const safeCodex = snapshotSafeCodexForWrite(codex);
  if (typeof speciesId !== 'string' || speciesId.trim().length === 0 || isUnsafeAffixKey(speciesId)) {
    return safeCodex;
  }
  const existing = Object.prototype.hasOwnProperty.call(safeCodex.entries, speciesId)
    ? safeCodex.entries[speciesId]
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
          seenCount: Math.min(Number.MAX_SAFE_INTEGER, existing.seenCount + 1),
          pactedCount: existing.pactedCount,
          discoveredAffixes: [...existing.discoveredAffixes],
        };
  return {
    ...safeCodex,
    entries: {
      ...safeCodex.entries,
      [speciesId]: updatedEntry,
    },
  };
}

interface ResolveBossPostActionParams {
  readonly bossState: BossBattleState | undefined;
  readonly snap: BossActionSnapshot | null;
  readonly enemies: readonly CreatureInstance[];
  readonly rngState: RngState;
  readonly codex: CodexSnapshot;
  readonly damageDealt: number;
  readonly events: SimEvent[];
  readonly enemyAdvantageHitsByUid: ReadonlyMap<string, number>;
  readonly floor: number;
  readonly content?: ContentPack;
  readonly weaknessAttemptedOnBoss?: boolean;
  readonly protectedVulnerableStacks?: number;
}

interface ResolveBossPostActionResult {
  readonly bossState: BossBattleState | undefined;
  readonly enemies: readonly CreatureInstance[];
  readonly rngState: RngState;
  readonly codex: CodexSnapshot;
  readonly damageDealt: number;
  readonly interruptVulnerableApplied: number;
  readonly cleansedDebuffs: boolean;
}

function resolveBossPostAction(params: ResolveBossPostActionParams): ResolveBossPostActionResult {
  let bossState = params.bossState;
  let enemies = params.enemies;
  let rngState = params.rngState;
  let codex = params.codex;
  let damageDealt = params.damageDealt;
  if (bossState == null) {
    return {
      bossState,
      enemies,
      rngState,
      codex,
      damageDealt,
      interruptVulnerableApplied: 0,
      cleansedDebuffs: false,
    };
  }

  const snap = params.snap;
  const bossNow = enemies.find((enemy) => enemy.uid === bossState!.bossUid);
  const bossShieldBrokenThisAction =
    snap !== null &&
    bossNow !== undefined &&
    bossNow.hp > 0 &&
    ((snap.bossShield > 0 && bossNow.shield === 0) ||
      hasShieldBrokenEventSince(params.events, snap.eventsLen, bossState.bossUid));
  const advHitsNow = params.enemyAdvantageHitsByUid.get(bossState.bossUid) ?? 0;
  const counterElementHitThisAction = snap !== null && advHitsNow > snap.advHits;
  const bossWeaknessNow = bossNow !== undefined ? getStatusStacks(bossNow, STATUS_WEAKNESS) : 0;
  const weaknessAppliedThisAction =
    snap !== null &&
    bossNow !== undefined &&
    bossNow.hp > 0 &&
    (bossWeaknessNow > snap.bossWeakness ||
      hasWeaknessAppliedEventSince(params.events, snap.eventsLen, bossState.bossUid) ||
      (bossWeaknessNow >= 5 && params.weaknessAttemptedOnBoss === true));
  const bossChargeLockNow =
    bossNow !== undefined ? getStatusStacks(bossNow, STATUS_CHARGE_LOCK) : 0;
  const chargeLockAppliedThisAction =
    snap !== null &&
    bossNow !== undefined &&
    bossNow.hp > 0 &&
    (bossChargeLockNow > snap.bossChargeLock ||
      hasStatusAppliedEventSince(params.events, snap.eventsLen, bossState.bossUid, STATUS_CHARGE_LOCK));
  let livingAddsNow = 0;
  for (const enemy of enemies) {
    if (enemy.uid !== bossState.bossUid && enemy.hp > 0) {
      livingAddsNow += 1;
    }
  }
  const addDefeatedThisAction = snap !== null && snap.livingAdds > 0 && livingAddsNow === 0;

  const bossHpPreInterrupt = bossNow?.hp ?? 0;
  const interruptRes = evaluateBossChargeInterrupt({
    bossState,
    enemies,
    bossShieldBrokenThisAction,
    counterElementHitThisAction,
    weaknessAppliedThisAction,
    chargeLockAppliedThisAction,
    addDefeatedThisAction,
  });
  bossState = interruptRes.bossState;
  enemies = interruptRes.enemies;
  damageDealt += interruptRes.selfDamage;
  if (interruptRes.events.length > 0) {
    params.events.push(...interruptRes.events);
  }
  if (interruptRes.interrupted && bossHpPreInterrupt > 0) {
    const bossPostInterrupt = enemies.find((enemy) => enemy.uid === bossState!.bossUid);
    if (bossPostInterrupt !== undefined && bossPostInterrupt.hp === 0) {
      params.events.push({ type: 'unit_fainted', uid: bossState.bossUid, side: 'enemy' });
      enemies = syncEnemyRows(enemies);
    }
  }

  const thisCallInterruptVuln = interruptRes.interrupted
    ? interruptRes.events.reduce(
        (sum, ev) => (ev.type === 'boss_charge_interrupted' ? sum + ev.vulnerableApplied : sum),
        0,
      )
    : 0;
  const priorProtectedVuln =
    params.protectedVulnerableStacks !== undefined &&
    Number.isFinite(params.protectedVulnerableStacks) &&
    params.protectedVulnerableStacks > 0
      ? Math.floor(params.protectedVulnerableStacks)
      : 0;
  const bossBeforeTransition = enemies.find((enemy) => enemy.uid === bossState!.bossUid);
  const liveBossVulnBeforeTransition =
    bossBeforeTransition !== undefined && bossBeforeTransition.hp > 0
      ? getStatusStacks(bossBeforeTransition, STATUS_VULNERABLE)
      : 0;
  const preserveVulnerableStacks = Math.min(
    liveBossVulnBeforeTransition,
    priorProtectedVuln + thisCallInterruptVuln,
  );

  const transitionRes = applyBossPhaseTransitionIfNeeded({
    bossState,
    enemies,
    floor: params.floor,
    content: params.content,
    nextUidSeed: () => {
      const draw = nextUint32(rngState);
      rngState = draw.state;
      return draw.value;
    },
    preserveVulnerableStacks,
  });
  let cleansedDebuffs = false;
  if (transitionRes.transitioned) {
    const spec = getBossArchetypeSpec(bossState.archetypeId);
    cleansedDebuffs = transitionRes.events.some(
      (ev) =>
        ev.type === 'boss_phase_changed' &&
        spec?.phaseTransitions.some(
          (tr) => tr != null && tr.phase === ev.toPhase && tr.cleanseDebuffs === true,
        ) === true,
    );
    bossState = transitionRes.bossState;
    enemies = syncEnemyRows(transitionRes.enemies);
    params.events.push(...transitionRes.events);
    if (transitionRes.summonedSpeciesId !== null) {
      codex = recordSpeciesSeenInBattle(codex, transitionRes.summonedSpeciesId);
    }
  }

  bossState = clearBossChargeIfDefeated(bossState, enemies);
  return {
    bossState,
    enemies,
    rngState,
    codex,
    damageDealt,
    interruptVulnerableApplied: cleansedDebuffs ? preserveVulnerableStacks : thisCallInterruptVuln,
    cleansedDebuffs,
  };
}

function decayEnemyTransientStatusesForBoss(
  unit: CreatureInstance,
  bossState: BossBattleState | undefined,
  protectedVulnerableStacks: number,
): CreatureInstance {
  if (
    unit == null ||
    !Number.isFinite(unit.hp) ||
    unit.hp <= 0 ||
    !Array.isArray(unit.statuses) ||
    unit.statuses.length === 0
  ) {
    return unit;
  }
  if (
    bossState == null ||
    unit.uid !== bossState.bossUid ||
    protectedVulnerableStacks <= 0
  ) {
    return decayTransientStatuses(unit);
  }
  let next = unit;
  const vuln = getStatusStacks(next, STATUS_VULNERABLE);
  if (vuln > 0) {
    const minVuln = Math.min(vuln, protectedVulnerableStacks);
    const nextVuln = Math.max(vuln - 1, minVuln);
    if (nextVuln !== vuln) {
      next = setStatusStacks(next, STATUS_VULNERABLE, nextVuln);
    }
  }
  const lock = getStatusStacks(next, STATUS_CHARGE_LOCK);
  if (lock > 0) {
    next = setStatusStacks(next, STATUS_CHARGE_LOCK, lock - 1);
  }
  return next;
}

function applyEnemyCorrodeWithBossClamp(
  enemy: CreatureInstance,
  bossState: BossBattleState | undefined,
): ReturnType<typeof applyCorrodeEndOfTurn> {
  const tick = applyCorrodeEndOfTurn(enemy, 'enemy');
  if (
    bossState == null ||
    enemy.uid !== bossState.bossUid ||
    tick.damageTotal <= 0
  ) {
    return tick;
  }
  const clamped = clampBossHpToNextThreshold(enemy.hp, tick.updatedUnit.hp, enemy, bossState);
  if (clamped.hp <= tick.updatedUnit.hp) {
    return tick;
  }
  const adjustedHpDamage = Math.max(0, enemy.hp - clamped.hp);
  return {
    ...tick,
    updatedUnit: {
      ...tick.updatedUnit,
      hp: clamped.hp,
    },
    hpDamage: adjustedHpDamage,
    damageTotal: tick.blockedByShield + adjustedHpDamage,
    fainted: clamped.hp === 0,
  };
}

export function sumHealEventsSince(events: readonly SimEvent[], startIdx: number): number {
  const safeStart =
    typeof startIdx === 'number' && Number.isFinite(startIdx)
      ? Math.max(0, Math.floor(startIdx))
      : 0;
  try {
    if (!Array.isArray(events)) return 0;
    const rawLen = events.length;
    if (safeStart >= rawLen) return 0;
    const end = Math.min(rawLen, safeStart + MAX_SAFE_HEAL_EVENTS_SCAN);
    let total = 0;
    for (let i = safeStart; i < end; i += 1) {
      const ev = events[i];
      if (ev != null && ev.type === 'heal_resolved') {
        const amt = ev.amount;
        if (typeof amt === 'number' && Number.isFinite(amt)) {
          total += amt;
        }
      }
    }
    return total;
  } catch {
    const rawLen = readSafeArrayLengthOrNegOne(events);
    if (rawLen <= 0 || safeStart >= rawLen) return 0;
    const end = Math.min(rawLen, safeStart + MAX_SAFE_HEAL_EVENTS_SCAN);
    let total = 0;
    for (let i = safeStart; i < end; i += 1) {
      try {
        if (!HAS_OWN_COMBAT.call(events, i)) continue;
        const ev = events[i];
        if (ev != null && typeof ev === 'object' && ev.type === 'heal_resolved') {
          const amt = ev.amount;
          if (typeof amt === 'number' && Number.isFinite(amt)) total += amt;
        }
      } catch { continue; }
    }
    return total;
  }
}

function healLivingPartyByBp(
  party: PartyState,
  healBp: number,
  events: SimEvent[],
): { readonly party: PartyState; readonly healed: number } {
  let healed = 0;
  let changed = false;
  const members = party.members.map((member) => {
    if (member == null || !Number.isFinite(member.hp) || !Number.isFinite(member.maxHp) || !(member.hp > 0) || member.hp >= member.maxHp) {
      return member;
    }
    const rawHeal = Math.max(1, Math.floor((member.maxHp * healBp) / BP_UNIT));
    const amount = Math.min(member.maxHp - member.hp, rawHeal);
    if (amount <= 0) {
      return member;
    }
    changed = true;
    healed += amount;
    const resultingHp = member.hp + amount;
    events.push({
      type: 'heal_resolved',
      actorUid: member.uid,
      targetUid: member.uid,
      amount,
      resultingHp,
    });
    return { ...member, hp: resultingHp };
  });
  return {
    party: changed ? { ...party, members } : party,
    healed,
  };
}

const MAX_SAFE_PATROL_LANTERNS_FOR_VISION_RESIZE = 64;
const MAX_SAFE_PATROL_LANTERN_ROUTE_LENGTH = 4096;

function cloneCombatRunStateWithOverrides(
  state: RunState,
  overrides: Readonly<Record<string, unknown>>,
): RunState {
  const cloned: Record<string, unknown> = {};
  let keys: string[];
  try {
    keys = Object.keys(state as unknown as object);
  } catch {
    return state;
  }
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    if (key === undefined || isUnsafeAffixKey(key)) {
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(overrides, key)) {
      Object.defineProperty(cloned, key, {
        value: overrides[key],
        enumerable: true,
        writable: true,
        configurable: true,
      });
      continue;
    }
    try {
      const desc = Object.getOwnPropertyDescriptor(state as unknown as object, key);
      if (desc !== undefined && 'value' in desc) {
        Object.defineProperty(cloned, key, {
          value: desc.value,
          enumerable: true,
          writable: true,
          configurable: true,
        });
        continue;
      }
      if (key === 'floor') {
        Object.defineProperty(cloned, 'floor', {
          value: 1,
          enumerable: true,
          writable: true,
          configurable: true,
        });
        continue;
      }
      if (key === 'maxFloors') {
        Object.defineProperty(cloned, 'maxFloors', {
          value: resolveSafeFloorForCloneFallback(state as unknown as object, overrides),
          enumerable: true,
          writable: true,
          configurable: true,
        });
        continue;
      }
      const val = (state as unknown as Record<string, unknown>)[key];
      Object.defineProperty(cloned, key, {
        value: val,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    } catch {
      if (key === 'floor') {
        Object.defineProperty(cloned, 'floor', {
          value: 1,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      } else if (key === 'maxFloors') {
        Object.defineProperty(cloned, 'maxFloors', {
          value: resolveSafeFloorForCloneFallback(state as unknown as object, overrides),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      continue;
    }
  }
  const overrideKeys = Object.keys(overrides);
  for (let i = 0; i < overrideKeys.length; i += 1) {
    const key = overrideKeys[i];
    if (
      key !== undefined &&
      !isUnsafeAffixKey(key) &&
      !Object.prototype.hasOwnProperty.call(cloned, key)
    ) {
      Object.defineProperty(cloned, key, {
        value: overrides[key],
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  if (!Object.prototype.hasOwnProperty.call(cloned, 'floor')) {
    let floorDesc: PropertyDescriptor | undefined;
    let floorDescFailed = false;
    try {
      floorDesc = Object.getOwnPropertyDescriptor(state, 'floor');
    } catch {
      floorDescFailed = true;
    }
    if (floorDescFailed || floorDesc !== undefined) {
      Object.defineProperty(cloned, 'floor', {
        value:
          !floorDescFailed && floorDesc !== undefined && 'value' in floorDesc ? floorDesc.value : 1,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  if (!Object.prototype.hasOwnProperty.call(cloned, 'maxFloors')) {
    let maxDesc: PropertyDescriptor | undefined;
    let maxDescFailed = false;
    try {
      maxDesc = Object.getOwnPropertyDescriptor(state, 'maxFloors');
    } catch {
      maxDescFailed = true;
    }
    if (maxDescFailed || maxDesc !== undefined) {
      Object.defineProperty(cloned, 'maxFloors', {
        value:
          !maxDescFailed && maxDesc !== undefined && 'value' in maxDesc
            ? maxDesc.value
            : resolveSafeFloorForCloneFallback(state as unknown as object, overrides),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return cloned as unknown as RunState;
}

function readSafeStateFloorTheme(state: RunState): FloorThemeRuntimeState | undefined {
  try {
    const raw = state.floorTheme;
    return raw != null && typeof raw === 'object' ? raw : undefined;
  } catch {
    return undefined;
  }
}

function safeThemeIntForVisionResize(
  value: unknown,
  min: number,
  max: number,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    const fallback = 0 < min ? min : 0 > max ? max : 0;
    return fallback === 0 ? 0 : fallback;
  }
  const floored = Math.floor(value);
  const clamped = floored < min ? min : floored > max ? max : floored;
  return clamped === 0 ? 0 : clamped;
}

function readSafeBoundedThemeArrayForVisionResize(
  floorTheme: FloorThemeRuntimeState,
  key: 'patrolLanterns' | 'steleBraziers' | 'courtyardHearths',
): { readonly array: readonly unknown[]; readonly length: number } | undefined {
  let raw: unknown;
  try {
    raw = (floorTheme as unknown as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
  if (raw == null || typeof raw !== 'object') {
    return undefined;
  }
  let len: unknown;
  try {
    if (!Array.isArray(raw)) {
      return undefined;
    }
    len = (raw as readonly unknown[]).length;
  } catch {
    return undefined;
  }
  if (
    typeof len !== 'number' ||
    !Number.isInteger(len) ||
    len < 0 ||
    len > MAX_SAFE_PATROL_LANTERNS_FOR_VISION_RESIZE
  ) {
    return undefined;
  }
  return { array: raw as readonly unknown[], length: len };
}

function snapshotSafePatrolLanternsForVisionResize(
  floorTheme: FloorThemeRuntimeState,
): readonly PatrolLanternNode[] | undefined {
  const bounded = readSafeBoundedThemeArrayForVisionResize(floorTheme, 'patrolLanterns');
  if (bounded === undefined) {
    return undefined;
  }
  const { array: rawArr, length: len } = bounded;
  const defaultLightRadius = getFloorStructuralProfile(3).patrolLanternLightRadius;
  const snapshot: PatrolLanternNode[] = [];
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
      if (rawNode == null || typeof rawNode !== 'object' || Array.isArray(rawNode)) {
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
        rawRoute == null ||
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
      const safeRoute: { readonly x: number; readonly y: number }[] = [];
      let routeValid = true;
      for (let j = 0; j < routeLen; j += 1) {
        if (!Object.prototype.hasOwnProperty.call(rawRoute, j)) {
          routeValid = false;
          break;
        }
        const pt: unknown = rawRoute[j];
        if (pt == null || typeof pt !== 'object' || Array.isArray(pt)) {
          routeValid = false;
          break;
        }
        const ptRec = pt as Record<string, unknown>;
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
          const modIdx = ((flooredIdx % routeLen) + routeLen) % routeLen;
          safeRouteIndex = modIdx === 0 ? 0 : modIdx;
        }
      }
      const flooredLight =
        typeof rawLightRadius === 'number' && Number.isFinite(rawLightRadius)
          ? Math.floor(rawLightRadius)
          : -1;
      const lightRadius =
        Number.isSafeInteger(flooredLight) && flooredLight >= 1
          ? Math.min(MAX_SAFE_RECRUIT_STAT, flooredLight)
          : defaultLightRadius;
      snapshot.push({
        id,
        route: safeRoute,
        routeIndex: safeRouteIndex,
        lightRadius,
      });
    } catch {
      continue;
    }
  }
  return snapshot;
}

function snapshotSafeSteleBraziersForVisionResize(
  floorTheme: FloorThemeRuntimeState,
): readonly SteleBrazierNode[] | undefined {
  const bounded = readSafeBoundedThemeArrayForVisionResize(floorTheme, 'steleBraziers');
  if (bounded === undefined) {
    return undefined;
  }
  const { array: rawArr, length: len } = bounded;
  const snapshot: SteleBrazierNode[] = [];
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
      if (rawNode == null || typeof rawNode !== 'object' || Array.isArray(rawNode)) {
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
        rawPos == null ||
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
      const roomId = safeThemeIntForVisionResize(rec['roomId'], 0, MAX_SAFE_RECRUIT_STAT);
      const turnsRemaining =
        rawState === 'lit'
          ? safeThemeIntForVisionResize(rec['turnsRemaining'], 0, MAX_SAFE_RECRUIT_STAT)
          : 0;
      const rawLightRadius = rec['lightRadius'];
      const flooredLight =
        typeof rawLightRadius === 'number' && Number.isFinite(rawLightRadius)
          ? Math.floor(rawLightRadius)
          : -1;
      const lightRadius =
        Number.isSafeInteger(flooredLight) && flooredLight >= 1
          ? Math.min(MAX_SAFE_RECRUIT_STAT, flooredLight)
          : STELE_BRAZIER_LIGHT_RADIUS;
      const rawAlertRadius = rec['alertRadius'];
      const flooredAlert =
        typeof rawAlertRadius === 'number' && Number.isFinite(rawAlertRadius)
          ? Math.floor(rawAlertRadius)
          : -1;
      const alertRadius =
        Number.isSafeInteger(flooredAlert) && flooredAlert >= 0
          ? flooredAlert === 0
            ? 0
            : Math.min(MAX_SAFE_RECRUIT_STAT, flooredAlert)
          : STELE_BRAZIER_ALERT_RADIUS;
      snapshot.push({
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
  return snapshot;
}

function snapshotSafeCourtyardHearthsForVisionResize(
  floorTheme: FloorThemeRuntimeState,
): readonly CourtyardHearthNode[] | undefined {
  const bounded = readSafeBoundedThemeArrayForVisionResize(floorTheme, 'courtyardHearths');
  if (bounded === undefined) {
    return undefined;
  }
  const { array: rawArr, length: len } = bounded;
  const snapshot: CourtyardHearthNode[] = [];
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
      if (rawNode == null || typeof rawNode !== 'object' || Array.isArray(rawNode)) {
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
        rawPos == null ||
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
      const roomId = safeThemeIntForVisionResize(rec['roomId'], 0, MAX_SAFE_RECRUIT_STAT);
      const turnsRemaining =
        rawState === 'kindled'
          ? safeThemeIntForVisionResize(rec['turnsRemaining'], 0, MAX_SAFE_RECRUIT_STAT)
          : 0;
      const rawKindledRadius = rec['kindledRadius'];
      const flooredKindled =
        typeof rawKindledRadius === 'number' && Number.isFinite(rawKindledRadius)
          ? Math.floor(rawKindledRadius)
          : -1;
      const kindledRadius =
        Number.isSafeInteger(flooredKindled) && flooredKindled >= 1
          ? Math.min(MAX_SAFE_RECRUIT_STAT, flooredKindled)
          : COURTYARD_HEARTH_KINDLED_RADIUS;
      const rawEmberRadius = rec['emberRadius'];
      const flooredEmber =
        typeof rawEmberRadius === 'number' && Number.isFinite(rawEmberRadius)
          ? Math.floor(rawEmberRadius)
          : -1;
      const emberRadius =
        Number.isSafeInteger(flooredEmber) && flooredEmber >= 1
          ? Math.min(MAX_SAFE_RECRUIT_STAT, flooredEmber)
          : COURTYARD_HEARTH_EMBER_RADIUS;
      snapshot.push({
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
  return snapshot;
}

function applyResizedFloorThemeVisibilityForReward(
  resizedDungeon: DungeonFloor,
  floorThemeMode: boolean,
  floorTheme: FloorThemeRuntimeState | undefined,
): DungeonFloor {
  if (floorThemeMode && floorTheme != null && typeof floorTheme === 'object') {
    let isArr = false;
    try {
      isArr = Array.isArray(floorTheme);
    } catch {
      return updateFloorVisibility(resizedDungeon);
    }
    if (!isArr) {
      let ruleId: unknown;
      try {
        ruleId = floorTheme.ruleId;
      } catch {
        ruleId = undefined;
      }
      if (ruleId === 'patrol_lantern') {
        const lanterns = snapshotSafePatrolLanternsForVisionResize(floorTheme);
        if (lanterns !== undefined) {
          return applyPatrolLanternVisibility(resizedDungeon, lanterns);
        }
      } else if (ruleId === 'stele_mist') {
        const braziers = snapshotSafeSteleBraziersForVisionResize(floorTheme);
        if (braziers !== undefined) {
          return applySteleBrazierVisibility(resizedDungeon, braziers);
        }
      } else if (ruleId === 'standard_lantern') {
        const hearths = snapshotSafeCourtyardHearthsForVisionResize(floorTheme);
        if (hearths !== undefined && hearths.length > 0) {
          return applyCourtyardHearthVisibility(resizedDungeon, hearths);
        }
      }
    }
  }
  return updateFloorVisibility(resizedDungeon);
}

function compactRelicList(
  relics: readonly RelicInstance[] | null | undefined,
): readonly RelicInstance[] {
  return compactRelicListSafe(relics);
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
    const trimmed = r.id.trim();
    if (trimmed.length === 0 || isUnsafeAffixKey(trimmed) || r.id !== trimmed) {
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
        const trimmed = r.id.trim();
        if (trimmed.length > 0 && !isUnsafeAffixKey(trimmed)) {
          cleanRelics.push(r.id === trimmed ? r : { ...r, id: trimmed });
        }
      }
    }
  }
  return { ...content, relics: cleanRelics };
}

function selectBossTrophyRelicCandidates(
  relics: readonly RelicInstance[],
  content?: ContentPack,
): readonly string[] {
  if (content === undefined || !Array.isArray(content.relics) || content.relics.length === 0) {
    return [];
  }
  const safeRelics = compactRelicList(relics);
  const heldIds = new Set(safeRelics.map((relic) => relic.id.trim()));
  const rawEntries: { readonly id: string; readonly rarity: RelicDef['rarity'] }[] = [];
  for (const relic of content.relics) {
    if (
      relic == null ||
      typeof relic !== 'object' ||
      Array.isArray(relic) ||
      typeof relic.id !== 'string'
    ) {
      continue;
    }
    const trimmed = relic.id.trim();
    if (trimmed.length === 0 || isUnsafeAffixKey(trimmed) || heldIds.has(trimmed)) {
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
    return eliteTrialRelicRarityRank(b.rarity) - eliteTrialRelicRarityRank(a.rarity);
  });
  const unowned: { readonly id: string; readonly rarity: RelicDef['rarity'] }[] = [];
  let lastId = '';
  for (const entry of rawEntries) {
    if (entry.id !== lastId) {
      lastId = entry.id;
      unowned.push(entry);
    }
  }
  const rareIds = unowned.filter((relic) => relic.rarity === 'rare').map((relic) => relic.id);
  if (rareIds.length > 0) {
    return rareIds;
  }
  return unowned.filter((relic) => relic.rarity === 'uncommon').map((relic) => relic.id);
}

interface ResolveBossVictoryRewardsParams {
  readonly bossState: BossBattleState;
  readonly party: PartyState;
  readonly relics: readonly RelicInstance[];
  readonly rngState: RngState;
  readonly floor: number;
  readonly maxFloors: number;
  readonly floorHostility: number;
  readonly bossPacted: boolean;
  readonly standardHealAmount: number;
  readonly events: SimEvent[];
  readonly content?: ContentPack;
  readonly dungeon: DungeonFloor;
  readonly floorThemeMode: boolean;
  readonly floorTheme?: FloorThemeRuntimeState;
  readonly battleRewardMode?: boolean;
  readonly altarMode?: boolean;
  readonly relicSynergyMode?: boolean;
}

interface ResolveBossVictoryRewardsResult {
  readonly party: PartyState;
  readonly relics: readonly RelicInstance[];
  readonly rngState: RngState;
  readonly floorHostility: number;
  readonly dungeon: DungeonFloor;
}

export function resolveBossVictoryRewards(
  params: ResolveBossVictoryRewardsParams,
): ResolveBossVictoryRewardsResult {
  const safeContent = sanitizeRelicContentPack(params.content);
  let party = params.party;
  let relics = compactRelicList(params.relics);
  let rngState = params.rngState;
  const safeHostility = Number.isFinite(params.floorHostility)
    ? Math.max(0, Math.min(1_000_000, Math.floor(params.floorHostility)))
    : 0;
  let floorHostility = safeHostility;
  let dungeon = params.dungeon;
  let partyHealAmount = params.standardHealAmount;
  let relicRewardGranted = false;
  let awardedRelicId: string | undefined;

  if (params.floor < params.maxFloors) {
    const bonusRecovery = healLivingPartyByBp(party, BOSS_TROPHY_BONUS_HEAL_BP, params.events);
    party = bonusRecovery.party;
    partyHealAmount += bonusRecovery.healed;
    floorHostility = Math.max(0, floorHostility - BOSS_TROPHY_HOSTILITY_RELIEF);

    if (params.battleRewardMode !== true) {
      const candidates = selectBossTrophyRelicCandidates(relics, safeContent);
      if (candidates.length > 0) {
        const draw = nextUint32(rngState);
        rngState = draw.state;
        const chosenId = candidates[draw.value % candidates.length];
        if (chosenId !== undefined) {
          relics = [
            ...relics,
            {
              id: chosenId,
              active: true,
              charges: 0,
              maxCharges: null,
              triggeredCount: 0,
            },
          ];
          party = applyRelicPickupMaxHpMod(party, chosenId, safeContent);
          relicRewardGranted = true;
          awardedRelicId = chosenId;
          const nextRelicProfile = computeRelicCombatProfile(relics, party, safeContent, params.relicSynergyMode);
          const usedSightAltars =
            params.altarMode === true && Array.isArray(dungeon.altars)
              ? dungeon.altars.filter((a) => a != null && a.used && a.kind === 'sight_pact').length
              : 0;
          const totalVisionDelta =
            nextRelicProfile.visionRadiusDelta + usedSightAltars * 2;
          const floorThemeMode = params.floorThemeMode === true;
          const desiredVisionRadius = floorThemeMode
            ? computeFloorVisionRadius(dungeon.floorIndex, totalVisionDelta)
            : clampInt(
                BOSS_BASE_VISION_RADIUS + totalVisionDelta,
                BOSS_MIN_VISION_RADIUS,
                BOSS_MAX_VISION_RADIUS,
                BOSS_BASE_VISION_RADIUS,
              );
          if (desiredVisionRadius !== dungeon.visionRadius) {
            const resizedDungeon = { ...dungeon, visionRadius: desiredVisionRadius };
            let safeFloorTheme: FloorThemeRuntimeState | undefined;
            if (floorThemeMode) {
              try {
                safeFloorTheme = params.floorTheme;
              } catch {
                safeFloorTheme = undefined;
              }
            }
            dungeon = applyResizedFloorThemeVisibilityForReward(
              resizedDungeon,
              floorThemeMode,
              safeFloorTheme,
            );
          }
        }
      } else {
        const fallbackRecovery = healLivingPartyByBp(
          party,
          BOSS_TROPHY_FALLBACK_HEAL_BP,
          params.events,
        );
        party = fallbackRecovery.party;
        partyHealAmount += fallbackRecovery.healed;
      }
    }
  }

  params.events.push({
    type: 'boss_defeated',
    bossUid: params.bossState.bossUid,
    archetypeId: params.bossState.archetypeId,
    floor: params.floor,
    finalPhase: params.bossState.phase,
    outcome: params.bossPacted ? 'pacted' : 'slain',
    partyHealAmount,
    relicRewardGranted,
    ...(awardedRelicId !== undefined ? { relicId: awardedRelicId } : {}),
  });

  return { party, relics, rngState, floorHostility, dungeon };
}

function pruneSkillCooldownsToParticipants(
  cooldowns: Readonly<Record<string, number>>,
  partyMembers: readonly CreatureInstance[],
  enemies: readonly CreatureInstance[],
): Readonly<Record<string, number>> {
  const safeCooldowns = snapshotSafeCooldownsRecord(cooldowns);
  const keys = Object.keys(safeCooldowns);
  if (keys.length === 0) {
    return safeCooldowns;
  }
  const participantUids = new Set<string>();
  for (const member of partyMembers) {
    if (member != null && typeof member.uid === 'string') participantUids.add(member.uid);
  }
  for (const enemy of enemies) {
    if (enemy != null && typeof enemy.uid === 'string') participantUids.add(enemy.uid);
  }
  let hasOrphan = false;
  for (const key of keys) {
    const sepIdx = key.indexOf(':');
    const actorUid = sepIdx > 0 ? key.slice(0, sepIdx) : '';
    if (!participantUids.has(actorUid)) {
      hasOrphan = true;
      break;
    }
  }
  if (!hasOrphan) {
    return safeCooldowns;
  }
  const pruned: Record<string, number> = {};
  for (const key of keys) {
    const sepIdx = key.indexOf(':');
    const actorUid = sepIdx > 0 ? key.slice(0, sepIdx) : '';
    if (participantUids.has(actorUid)) {
      const value = safeCooldowns[key];
      if (value !== undefined) {
        pruned[key] = value;
      }
    }
  }
  return pruned;
}

function pruneTriggeredOnceKeysToParticipants(
  keys: ReadonlySet<string>,
  partyMembers: readonly CreatureInstance[],
  enemies: readonly CreatureInstance[],
): ReadonlySet<string> {
  if (keys.size === 0) {
    return keys;
  }
  const participantUids = new Set<string>();
  for (const member of partyMembers) {
    if (member != null) participantUids.add(member.uid);
  }
  for (const enemy of enemies) {
    if (enemy != null) participantUids.add(enemy.uid);
  }
  let hasOrphan = false;
  for (const key of keys) {
    if (key.startsWith('relic:')) {
      continue;
    }
    const sepIdx = key.indexOf(':');
    const actorUid = sepIdx > 0 ? key.slice(0, sepIdx) : '';
    if (!participantUids.has(actorUid)) {
      hasOrphan = true;
      break;
    }
  }
  if (!hasOrphan) {
    return keys;
  }
  const pruned = new Set<string>();
  for (const key of keys) {
    if (key.startsWith('relic:')) {
      pruned.add(key);
      continue;
    }
    const sepIdx = key.indexOf(':');
    const actorUid = sepIdx > 0 ? key.slice(0, sepIdx) : '';
    if (participantUids.has(actorUid)) {
      pruned.add(key);
    }
  }
  return pruned;
}

export function resolveBossBattleDeathCause(
  isBoss: boolean,
  enemies: readonly CreatureInstance[],
  fallbackCause: string,
  bossUid?: string,
): string {
  if (!isBoss || !Array.isArray(enemies)) {
    return fallbackCause;
  }
  const bossLead =
    (bossUid !== undefined ? enemies.find((enemy) => enemy != null && enemy.uid === bossUid) : undefined) ?? enemies.find((enemy) => enemy != null);
  if (bossLead == null) {
    return fallbackCause;
  }
  const bossAlive = Number.isFinite(bossLead.hp) && bossLead.hp > 0;
  if (!bossAlive) {
    if (fallbackCause.length > 0 && fallbackCause !== 'party_defeated') {
      return fallbackCause;
    }
    const livingAdd = enemies.find(
      (enemy) =>
        enemy != null &&
        enemy.uid !== bossLead.uid &&
        Number.isFinite(enemy.hp) &&
        enemy.hp > 0 &&
        typeof enemy.speciesId === 'string' &&
        enemy.speciesId.trim().length > 0,
    );
    return livingAdd !== undefined ? livingAdd.speciesId : fallbackCause;
  }
  const bossSpeciesId = bossLead.speciesId;
  return typeof bossSpeciesId === 'string' && bossSpeciesId.trim().length > 0
    ? bossSpeciesId
    : fallbackCause;
}

export const ELITE_TRIAL_HIGH_BOND_PACT_BONUS_BP = 1500;
const ELITE_TRIAL_BOND_VICTORY_HEAL_BP = 2000;
const ELITE_TRIAL_BOND_HOSTILITY_RELIEF = 15;

export function getEliteTrialPactBonusBp(
  battle: Pick<BattleState, 'eliteTrialId' | 'eliteTrialRewardKind'> | null | undefined,
): number {
  return battle !== undefined &&
    battle !== null &&
    typeof battle.eliteTrialId === 'string' &&
    battle.eliteTrialId.length > 0 &&
    battle.eliteTrialRewardKind === 'high_bond_sigil'
    ? ELITE_TRIAL_HIGH_BOND_PACT_BONUS_BP
    : 0;
}

function hashEliteTrialRelicUint32(
  seed: number,
  floor: number,
  trialId: string,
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
  mixString(`${trialId}:elite_trial_relic`);
  mixString('elite_trial');
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

function eliteTrialRelicRarityRank(rarity: RelicDef['rarity']): number {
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

function selectEliteTrialRareRelicId(
  seed: number,
  floor: number,
  trialId: string,
  relics: readonly RelicInstance[],
  content?: ContentPack,
): string | undefined {
  if (content === undefined || !Array.isArray(content.relics) || content.relics.length === 0) {
    return undefined;
  }
  const safeRelics = compactRelicList(relics);
  const heldIds = new Set(safeRelics.map((relic) => relic.id.trim()));
  const rawEntries: { readonly id: string; readonly rarity: RelicDef['rarity'] }[] = [];
  for (const relic of content.relics) {
    if (
      relic == null ||
      typeof relic !== 'object' ||
      Array.isArray(relic) ||
      typeof relic.id !== 'string'
    ) {
      continue;
    }
    const trimmed = relic.id.trim();
    if (trimmed.length === 0 || isUnsafeAffixKey(trimmed) || heldIds.has(trimmed)) {
      continue;
    }
    rawEntries.push({ id: trimmed, rarity: relic.rarity });
  }
  if (rawEntries.length === 0) {
    return undefined;
  }
  rawEntries.sort((a, b) => {
    const idCmp = compareCodeUnits(a.id, b.id);
    if (idCmp !== 0) {
      return idCmp;
    }
    return eliteTrialRelicRarityRank(b.rarity) - eliteTrialRelicRarityRank(a.rarity);
  });
  const unowned: { readonly id: string; readonly rarity: RelicDef['rarity'] }[] = [];
  let lastId = '';
  for (const entry of rawEntries) {
    if (entry.id !== lastId) {
      lastId = entry.id;
      unowned.push(entry);
    }
  }
  const rareBucket = unowned
    .filter((r) => r.rarity === 'rare' || r.rarity === 'boss')
    .map((r) => r.id);
  const uncommonBucket = unowned.filter((r) => r.rarity === 'uncommon').map((r) => r.id);
  const commonBucket = unowned.filter((r) => r.rarity === 'common').map((r) => r.id);
  const chosenBucket =
    rareBucket.length > 0
      ? rareBucket
      : uncommonBucket.length > 0
        ? uncommonBucket
        : commonBucket;
  if (chosenBucket.length === 0) {
    return undefined;
  }
  const roll = hashEliteTrialRelicUint32(seed, floor, trialId);
  return chosenBucket[roll % chosenBucket.length];
}

export interface ResolveEliteTrialVictoryRewardsParams {
  readonly battle: Pick<BattleState, 'eliteTrialId' | 'eliteTrialKind' | 'eliteTrialRewardKind'>;
  readonly seed: number;
  readonly floor: number;
  readonly floorHostility: number;
  readonly dungeon: DungeonFloor;
  readonly party: PartyState;
  readonly relics: readonly RelicInstance[];
  readonly events: SimEvent[];
  readonly content?: ContentPack;
  readonly floorThemeMode: boolean;
  readonly floorTheme?: FloorThemeRuntimeState;
  readonly battleRewardMode?: boolean;
  readonly altarMode?: boolean;
}

export interface ResolveEliteTrialVictoryRewardsResult {
  readonly dungeon: DungeonFloor;
  readonly party: PartyState;
  readonly relics: readonly RelicInstance[];
  readonly floorHostility: number;
}

export function resolveEliteTrialVictoryRewards(
  params: ResolveEliteTrialVictoryRewardsParams,
): ResolveEliteTrialVictoryRewardsResult {
  const safeContent = sanitizeRelicContentPack(params.content);
  const safeHostility = Number.isFinite(params.floorHostility)
    ? Math.max(0, Math.min(1_000_000, Math.floor(params.floorHostility)))
    : 0;
  let relics = compactRelicList(params.relics);
  const trialId = params.battle.eliteTrialId;
  if (typeof trialId !== 'string' || trialId.trim().length === 0) {
    return {
      dungeon: params.dungeon,
      party: params.party,
      relics,
      floorHostility: safeHostility,
    };
  }
  const matchedNode = (Array.isArray(params.dungeon?.eliteTrials) ? params.dungeon.eliteTrials : []).find((t) => t != null && t.id === trialId);
  const kind: EliteTrialKind | undefined = params.battle.eliteTrialKind ?? matchedNode?.kind;
  const rewardKind: EliteTrialRewardKind | undefined =
    params.battle.eliteTrialRewardKind ?? matchedNode?.rewardKind;

  let dungeon = markEliteTrialResolved(params.dungeon, trialId);
  let party = params.party;
  let floorHostility = safeHostility;

  if (kind === undefined || rewardKind === undefined) {
    return { dungeon, party, relics, floorHostility };
  }

  if (rewardKind === 'high_bond_sigil') {
    const bonusRecovery = healLivingPartyByBp(
      party,
      ELITE_TRIAL_BOND_VICTORY_HEAL_BP,
      params.events,
    );
    party = bonusRecovery.party;
    const nextHostility = Math.max(0, floorHostility - ELITE_TRIAL_BOND_HOSTILITY_RELIEF);
    const rawDelta = nextHostility - floorHostility;
    const hostilityDelta = rawDelta === 0 ? 0 : rawDelta;
    floorHostility = nextHostility;
    params.events.push({
      type: 'elite_trial_resolved',
      eliteTrialId: trialId,
      kind,
      rewardKind: 'high_bond_sigil',
      choice: 'accept',
      healed: bonusRecovery.healed,
      hostilityDelta,
    });
    return { dungeon, party, relics, floorHostility };
  }

  let awardedRelicId: string | undefined;
  if (params.battleRewardMode !== true) {
    const chosenId = selectEliteTrialRareRelicId(
      params.seed,
      params.floor,
      trialId,
      relics,
      safeContent,
    );
    if (chosenId !== undefined) {
      awardedRelicId = chosenId;
      relics = [
        ...relics,
        {
          id: chosenId,
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        },
      ];
      party = applyRelicPickupMaxHpMod(party, chosenId, safeContent);
      const nextRelicProfile = computeRelicCombatProfile(relics, party, safeContent);
      const usedSightAltars =
        params.altarMode === true && Array.isArray(dungeon.altars)
          ? dungeon.altars.filter((a) => a != null && a.used && a.kind === 'sight_pact').length
          : 0;
      const totalVisionDelta =
        nextRelicProfile.visionRadiusDelta + usedSightAltars * 2;
      const floorThemeMode = params.floorThemeMode === true;
      const desiredVisionRadius = floorThemeMode
        ? computeFloorVisionRadius(dungeon.floorIndex, totalVisionDelta)
        : clampInt(
            BOSS_BASE_VISION_RADIUS + totalVisionDelta,
            BOSS_MIN_VISION_RADIUS,
            BOSS_MAX_VISION_RADIUS,
            BOSS_BASE_VISION_RADIUS,
          );
      if (desiredVisionRadius !== dungeon.visionRadius) {
        const resizedDungeon = { ...dungeon, visionRadius: desiredVisionRadius };
        let safeFloorTheme: FloorThemeRuntimeState | undefined;
        if (floorThemeMode) {
          try {
            safeFloorTheme = params.floorTheme;
          } catch {
            safeFloorTheme = undefined;
          }
        }
        dungeon = applyResizedFloorThemeVisibilityForReward(
          resizedDungeon,
          floorThemeMode,
          safeFloorTheme,
        );
      }
    }
  }

  params.events.push({
    type: 'elite_trial_resolved',
    eliteTrialId: trialId,
    kind,
    rewardKind: 'rare_relic',
    choice: 'accept',
    ...(awardedRelicId !== undefined ? { relicId: awardedRelicId } : {}),
  });

  return { dungeon, party, relics, floorHostility };
}

function resolveEffectiveBossUltBrokenIndices(
  brokenTargetIndices: readonly number[],
  partyMembers: readonly CreatureInstance[],
  activeIndex: number,
  alreadyBrokenUids?: Set<string>,
): readonly number[] {
  if (brokenTargetIndices.length === 0 || partyMembers.length === 0) {
    return [];
  }
  const activeLiving =
    Number.isInteger(activeIndex) &&
    activeIndex >= 0 &&
    activeIndex < partyMembers.length &&
    (partyMembers[activeIndex]?.hp ?? 0) > 0
      ? activeIndex
      : partyMembers.findIndex(
          (member) => member != null && Number.isFinite(member.hp) && member.hp > 0,
        );
  const deduped: number[] = [];
  const seenIndices = new Set<number>();
  const seenUids = new Set<string>();
  for (const rawIdx of brokenTargetIndices) {
    if (!Number.isInteger(rawIdx) || rawIdx < 0 || rawIdx >= partyMembers.length) {
      continue;
    }
    const rawUnit = partyMembers[rawIdx];
    const resolvedIdx =
      rawUnit != null && Number.isFinite(rawUnit.hp) && rawUnit.hp > 0 ? rawIdx : activeLiving;
    if (resolvedIdx < 0 || resolvedIdx >= partyMembers.length) {
      continue;
    }
    const resolvedUnit = partyMembers[resolvedIdx];
    if (resolvedUnit == null || !Number.isFinite(resolvedUnit.hp) || resolvedUnit.hp <= 0) {
      continue;
    }
    if (
      seenIndices.has(resolvedIdx) ||
      seenUids.has(resolvedUnit.uid) ||
      alreadyBrokenUids?.has(resolvedUnit.uid) === true
    ) {
      continue;
    }
    seenIndices.add(resolvedIdx);
    seenUids.add(resolvedUnit.uid);
    alreadyBrokenUids?.add(resolvedUnit.uid);
    deduped.push(resolvedIdx);
  }
  return deduped;
}

function hasNonBlankEnemyUid(uid: unknown): uid is string {
  if (typeof uid !== 'string') {
    return false;
  }
  for (let i = 0; i < uid.length; i += 1) {
    const ch = uid.charCodeAt(i);
    if (
      ch !== 0x20 &&
      ch !== 0x09 &&
      ch !== 0x0a &&
      ch !== 0x0d &&
      ch !== 0x0c &&
      ch !== 0x0b &&
      ch !== 0xa0 &&
      ch !== 0xfeff &&
      ch !== 0x1680 &&
      !(ch >= 0x2000 && ch <= 0x200a) &&
      ch !== 0x2028 &&
      ch !== 0x2029 &&
      ch !== 0x202f &&
      ch !== 0x205f &&
      ch !== 0x3000
    ) {
      return true;
    }
  }
  return false;
}

function resolveIsBossTargetEnemy(
  isBossBattle: boolean,
  enemies: readonly CreatureInstance[],
  targetEnemy: CreatureInstance | null,
  bossUid?: string | null,
  hasBossState?: boolean,
): boolean {
  if (!isBossBattle || targetEnemy == null || !Array.isArray(enemies)) {
    return false;
  }
  if (hasBossState === true) {
    if (!hasNonBlankEnemyUid(bossUid)) {
      return false;
    }
    let hasBossInEnemies = false;
    for (let i = 0; i < enemies.length; i += 1) {
      const candidate = enemies[i];
      if (candidate != null && candidate.uid === bossUid) {
        hasBossInEnemies = true;
        break;
      }
    }
    return hasBossInEnemies && hasNonBlankEnemyUid(targetEnemy.uid) && targetEnemy.uid === bossUid;
  }
  if (hasNonBlankEnemyUid(bossUid)) {
    let hasBossInEnemies = false;
    for (let i = 0; i < enemies.length; i += 1) {
      const candidate = enemies[i];
      if (candidate != null && candidate.uid === bossUid) {
        hasBossInEnemies = true;
        break;
      }
    }
    if (hasBossInEnemies) {
      return hasNonBlankEnemyUid(targetEnemy.uid) && targetEnemy.uid === bossUid;
    }
  }
  let lead: CreatureInstance | null = null;
  for (let i = 0; i < enemies.length; i += 1) {
    const candidate = enemies[i];
    if (candidate != null) {
      lead = candidate;
      break;
    }
  }
  if (lead === null) {
    return false;
  }
  if (lead === targetEnemy) {
    return true;
  }
  return hasNonBlankEnemyUid(lead.uid) && lead.uid === targetEnemy.uid;
}

function isBossStateRecord(bossState: unknown): bossState is BossBattleState {
  if (bossState == null || typeof bossState !== 'object') {
    return false;
  }
  try {
    return !Array.isArray(bossState);
  } catch {
    return false;
  }
}

const INVALID_OWN_STAT_PROP = Symbol('invalid_own_stat_prop');
const MAX_BATTLE_ENTRY_HOSTILITY = 1_000_000;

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

function sanitizeBattleActionEntryState(state: RunState): RunState {
  if (state == null || typeof state !== 'object') {
    return state;
  }
  const rawFloor = readOwnEnumerableDataProp(state as unknown as object, 'floor');
  const safeFloor = sanitizeSafePosStatInt(rawFloor, 1);
  const floorChanged = !Object.is(safeFloor, rawFloor);
  const rawMaxFloors = readOwnEnumerableDataProp(state as unknown as object, 'maxFloors');
  const safeMaxFloors = Math.max(safeFloor, sanitizeSafePosStatInt(rawMaxFloors, safeFloor));
  const maxFloorsChanged = !Object.is(safeMaxFloors, rawMaxFloors);

  const safeHostility =
    typeof state.floorHostility === 'number' && Number.isFinite(state.floorHostility)
      ? Math.min(MAX_BATTLE_ENTRY_HOSTILITY, Math.max(0, Math.floor(state.floorHostility)))
      : 0;
  const hostilityChanged = !Object.is(safeHostility, state.floorHostility);

  let nextStats: RunState['stats'] = state.stats;
  const statsProto: unknown =
    state.stats != null && typeof state.stats === 'object' && !Array.isArray(state.stats)
      ? Object.getPrototypeOf(state.stats)
      : undefined;
  if (statsProto === Object.prototype || statsProto === null) {
    const s = state.stats;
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
      Object.keys(s).length !== 12 ||
      Object.getOwnPropertyNames(s).length !== 12 ||
      Object.getOwnPropertySymbols(s).length !== 0 ||
      !Object.is(stepsTaken, rawStepsTaken) ||
      !Object.is(battlesWon, rawBattlesWon) ||
      !Object.is(pactsAttempted, rawPactsAttempted) ||
      !Object.is(pactsSucceeded, rawPactsSucceeded) ||
      newlyPactedSpeciesIds !== rawNewlyPacted ||
      !Object.is(encountersAvoided, rawEncountersAvoided) ||
      !Object.is(creaturesLost, rawCreaturesLost) ||
      !Object.is(damageDealt, rawDamageDealt) ||
      !Object.is(damageTaken, rawDamageTaken) ||
      !Object.is(maxFloorReached, rawMaxFloorReached) ||
      !Object.is(deathFloor, rawDeathFloor) ||
      !Object.is(deathCause, rawDeathCause)
    ) {
      nextStats = {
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
  } else {
    nextStats = {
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

  let nextBattle = state.battle;
  if (state.battle != null && typeof state.battle === 'object' && !Array.isArray(state.battle)) {
    const b = state.battle;
    const turn = Number.isFinite(b.turn) ? Math.max(1, Math.floor(b.turn)) : 1;
    const maxPactAttempts = Number.isFinite(b.maxPactAttempts)
      ? Math.max(0, Math.floor(b.maxPactAttempts))
      : 0;
    const pactAttempts = Number.isFinite(b.pactAttempts)
      ? Math.max(0, Math.floor(b.pactAttempts))
      : maxPactAttempts;
    const enemyEnrageStacks = Number.isFinite(b.enemyEnrageStacks)
      ? Math.max(0, Math.floor(b.enemyEnrageStacks))
      : 0;
    const enemyAdvantageHits = Number.isFinite(b.enemyAdvantageHits)
      ? Math.max(0, Math.floor(b.enemyAdvantageHits))
      : 0;
    const enemyShieldBroken = b.enemyShieldBroken === true;
    const safeCooldownCheck = sanitizeBattleCooldownsIfDirty(b);
    if (
      !Object.is(turn, b.turn) ||
      !Object.is(maxPactAttempts, b.maxPactAttempts) ||
      !Object.is(pactAttempts, b.pactAttempts) ||
      !Object.is(enemyEnrageStacks, b.enemyEnrageStacks) ||
      !Object.is(enemyAdvantageHits, b.enemyAdvantageHits) ||
      enemyShieldBroken !== b.enemyShieldBroken ||
      safeCooldownCheck.changed
    ) {
      nextBattle = cloneBattleWithOverrides(b, {
        turn,
        maxPactAttempts,
        pactAttempts,
        enemyEnrageStacks,
        enemyAdvantageHits,
        enemyShieldBroken,
        skillCooldowns: safeCooldownCheck.cooldowns,
      });
    }
  }

  let nextRelics: readonly RelicInstance[];
  let relicsChanged = false;
  try {
    const rawRelics = state.relics;
    nextRelics = compactRelicList(rawRelics);
    relicsChanged = nextRelics !== rawRelics;
  } catch {
    nextRelics = [];
    relicsChanged = true;
  }

  let nextParty: PartyState;
  let partyChanged = false;
  try {
    const rawParty = state.party;
    if (rawParty == null || typeof rawParty !== 'object' || Array.isArray(rawParty)) {
      nextParty = { members: [], activeIndex: 0, maxSize: 3 };
      partyChanged = true;
    } else {
      const rawMembers = rawParty.members;
      const safeMembers = sanitizeNonNullCreaturesInPlace(rawMembers, true);
      if (safeMembers !== rawMembers) {
        nextParty = markSimOwnedPlainRef({
          members: safeMembers,
          activeIndex:
            typeof rawParty.activeIndex === 'number' && Number.isFinite(rawParty.activeIndex)
              ? rawParty.activeIndex
              : 0,
          maxSize: 3,
        });
        partyChanged = true;
      } else {
        nextParty = rawParty;
      }
    }
  } catch {
    nextParty = { members: [], activeIndex: 0, maxSize: 3 };
    partyChanged = true;
  }

  if (
    !floorChanged &&
    !maxFloorsChanged &&
    !hostilityChanged &&
    nextStats === state.stats &&
    nextBattle === state.battle &&
    !relicsChanged &&
    !partyChanged
  ) {
    return state;
  }
  return cloneCombatRunStateWithOverrides(state, {
    floor: safeFloor,
    maxFloors: safeMaxFloors,
    floorHostility: safeHostility,
    stats: nextStats,
    battle: nextBattle,
    relics: nextRelics,
    party: nextParty,
  });
}

const HAS_OWN_COMBAT = Object.prototype.hasOwnProperty;
const MAX_SAFE_COMBAT_UNIT_SCAN = 64;
const MAX_SAFE_SPECIES_SCAN = 512;
const MAX_SAFE_BROKEN_UIDS_SCAN = 256;
const MAX_SAFE_EFFECTS_SCAN = 64;
const MAX_SAFE_HEAL_EVENTS_SCAN = 4096;

function readSafeArrayLengthOrNegOne(value: unknown): number {
  if (value == null || typeof value !== 'object') {
    return -1;
  }
  try {
    if (!Array.isArray(value)) {
      return -1;
    }
    const rawLen: unknown = value.length;
    return typeof rawLen === 'number' && Number.isInteger(rawLen) && rawLen >= 0 ? rawLen : -1;
  } catch {
    return -1;
  }
}

function syncPartyRowsSafe(
  members: readonly CreatureInstance[],
  activeIndex: number,
): readonly CreatureInstance[] {
  try {
    if (!Array.isArray(members)) return [];
    const rawLen = members.length;
    if (rawLen <= 0) return [];
    const scanLen = rawLen > MAX_SAFE_COMBAT_UNIT_SCAN ? MAX_SAFE_COMBAT_UNIT_SCAN : rawLen;
    const out: CreatureInstance[] = new Array<CreatureInstance>(scanLen);
    for (let index = 0; index < scanLen; index += 1) {
      const nextRow: BattleRow = index === activeIndex ? 'front' : 'back';
      const member = members[index];
      out[index] =
        member == null || member.row === nextRow
          ? (member as unknown as CreatureInstance)
          : { ...member, row: nextRow };
    }
    return out;
  } catch {
    const rawLen = readSafeArrayLengthOrNegOne(members);
    if (rawLen <= 0) return [];
    const scanLen = rawLen > MAX_SAFE_COMBAT_UNIT_SCAN ? MAX_SAFE_COMBAT_UNIT_SCAN : rawLen;
    const out: CreatureInstance[] = new Array<CreatureInstance>(scanLen);
    for (let index = 0; index < scanLen; index += 1) {
      const nextRow: BattleRow = index === activeIndex ? 'front' : 'back';
      try {
        if (!HAS_OWN_COMBAT.call(members, index)) { out[index] = undefined as unknown as CreatureInstance; continue; }
        const member = members[index];
        out[index] = member == null || member.row === nextRow ? (member as unknown as CreatureInstance) : { ...member, row: nextRow };
      } catch { out[index] = null as unknown as CreatureInstance; }
    }
    return out;
  }
}

function syncEnemyRowsSafe(
  enemies: readonly CreatureInstance[],
): readonly CreatureInstance[] {
  try {
    if (!Array.isArray(enemies)) return [];
    const rawLen = enemies.length;
    if (rawLen <= 0) return [];
    const truncated = rawLen > MAX_SAFE_COMBAT_UNIT_SCAN;
    const scanLen = truncated ? MAX_SAFE_COMBAT_UNIT_SCAN : rawLen;
    let hasFrontLiving = false;
    let firstLivingIdx = -1;
    for (let i = 0; i < scanLen; i += 1) {
      const enemy = enemies[i];
      if (enemy != null && Number.isFinite(enemy.hp) && enemy.hp > 0) {
        if (firstLivingIdx === -1) firstLivingIdx = i;
        if (enemy.row === 'front') hasFrontLiving = true;
      }
    }
    if (!truncated && (hasFrontLiving || firstLivingIdx === -1)) return enemies;
    const out: CreatureInstance[] = new Array<CreatureInstance>(scanLen);
    for (let idx = 0; idx < scanLen; idx += 1) {
      const enemy = enemies[idx];
      out[idx] =
        !hasFrontLiving && idx === firstLivingIdx && enemy != null && enemy.row !== 'front'
          ? { ...enemy, row: 'front' as const }
          : (enemy as unknown as CreatureInstance);
    }
    return out;
  } catch {
    const rawLen = readSafeArrayLengthOrNegOne(enemies);
    if (rawLen <= 0) return [];
    const scanLen = rawLen > MAX_SAFE_COMBAT_UNIT_SCAN ? MAX_SAFE_COMBAT_UNIT_SCAN : rawLen;
    let hasFrontLiving = false;
    let firstLivingIdx = -1;
    for (let i = 0; i < scanLen; i += 1) {
      try {
        if (!HAS_OWN_COMBAT.call(enemies, i)) continue;
        const enemy = enemies[i];
        if (enemy != null && Number.isFinite(enemy.hp) && enemy.hp > 0) {
          if (firstLivingIdx === -1) firstLivingIdx = i;
          if (enemy.row === 'front') hasFrontLiving = true;
        }
      } catch { continue; }
    }
    const out: CreatureInstance[] = new Array<CreatureInstance>(scanLen);
    for (let idx = 0; idx < scanLen; idx += 1) {
      try {
        if (!HAS_OWN_COMBAT.call(enemies, idx)) { out[idx] = undefined as unknown as CreatureInstance; continue; }
        const enemy = enemies[idx];
        if (enemy == null) { out[idx] = enemy as unknown as CreatureInstance; continue; }
        if (!hasFrontLiving && idx === firstLivingIdx && enemy.row !== 'front') {
          out[idx] = { ...enemy, row: 'front' as const };
        } else {
          void enemy.hp;
          out[idx] = enemy;
        }
      } catch { out[idx] = null as unknown as CreatureInstance; }
    }
    return out;
  }
}

function applyPostBattleRecoveryFallback(party: PartyState, events: SimEvent[]): PartyState {
  if (party == null || typeof party !== 'object') {
    return { members: [], activeIndex: 0, maxSize: 3 };
  }
  let rawMembers: readonly CreatureInstance[];
  try {
    rawMembers = party.members;
  } catch {
    return { members: [], activeIndex: 0, maxSize: 3 };
  }
  const rawLen = readSafeArrayLengthOrNegOne(rawMembers);
  if (rawLen < 0) {
    try { return { ...party, members: [] }; } catch { return { members: [], activeIndex: 0, maxSize: 3 }; }
  }
  const scanLen = rawLen > MAX_SAFE_COMBAT_UNIT_SCAN ? MAX_SAFE_COMBAT_UNIT_SCAN : rawLen;
  const canPushEvents = readSafeArrayLengthOrNegOne(events) >= 0;
  let changed = rawLen > MAX_SAFE_COMBAT_UNIT_SCAN;
  const members: CreatureInstance[] = new Array<CreatureInstance>(scanLen);
  for (let i = 0; i < scanLen; i += 1) {
    try {
      if (!HAS_OWN_COMBAT.call(rawMembers, i)) {
        members[i] = undefined as unknown as CreatureInstance;
        continue;
      }
      const member = rawMembers[i]!;
      const cleaned = clearBattleStatuses(member);
      if (cleaned !== member) changed = true;
      if (
        cleaned == null ||
        !Number.isFinite(cleaned.hp) ||
        !Number.isFinite(cleaned.maxHp) ||
        !(cleaned.hp > 0) ||
        cleaned.hp >= cleaned.maxHp
      ) {
        members[i] = cleaned;
        continue;
      }
      const healAmount = Math.min(
        cleaned.maxHp - cleaned.hp,
        Math.max(1, Math.floor((cleaned.maxHp * POST_BATTLE_HEAL_BP) / 10000)),
      );
      if (healAmount <= 0) {
        members[i] = cleaned;
        continue;
      }
      changed = true;
      const resultingHp = cleaned.hp + healAmount;
      if (canPushEvents) {
        try {
          events.push({ type: 'heal_resolved', actorUid: cleaned.uid, targetUid: cleaned.uid, amount: healAmount, resultingHp });
        } catch { /* ignore */ }
      }
      members[i] = { ...cleaned, hp: resultingHp };
    } catch {
      changed = true;
      members[i] = null as unknown as CreatureInstance;
    }
  }
  if (!changed) return party;
  try { return { ...party, members }; } catch { return { members, activeIndex: 0, maxSize: 3 }; }
}

function buildEnemyIntentsHardened(
  enemies: readonly CreatureInstance[],
  activePlayer: CreatureInstance | undefined,
  turn: number,
  content?: ContentPack,
  skillCooldowns: Readonly<Record<string, number>> = {},
  livingPartyCount = 1,
  partyMembers?: readonly CreatureInstance[],
  defenseBp = BP_UNIT,
  bossState?: BossBattleState,
): readonly EnemyIntent[] {
  const safeEnemies = compactSparseEnemies(enemies, undefined, true).enemies;
  if (safeEnemies.length === 0) return [];
  const safePartyMembers =
    partyMembers !== undefined
      ? compactSparseParty(partyMembers, 0, undefined, true).members
      : undefined;
  const safeActivePlayer = readSafeActivePlayerForSelectEnemy(activePlayer);
  const safeCooldowns = readSafeCooldownsForSelectEnemy(skillCooldowns);
  const cadenceTargetRow = resolveEnemyTargetRow(typeof turn === 'number' && Number.isFinite(turn) ? turn : 1);
  const intents: EnemyIntent[] = [];
  for (let i = 0; i < safeEnemies.length; i += 1) {
    try {
      const intent = buildSingleEnemyIntent(
        safeEnemies[i], safeEnemies, safeActivePlayer, cadenceTargetRow, content,
        safeCooldowns, livingPartyCount, safePartyMembers, defenseBp, bossState,
      );
      if (intent !== null) intents.push(intent);
    } catch { continue; }
  }
  return intents;
}

function computePactFactorsHardened(
  targetEnemy: CreatureInstance | null,
  party: PartyState,
  floorHostility: number,
  isBoss: boolean,
  enemyShieldBroken: boolean,
  livingEnemyCount: number,
  content?: ContentPack,
  enemyAdvantageHits = 0,
  pactBonusBp = 0,
  brokenEnemyUids?: readonly string[],
  enemyAdvantageHitsByUid?: Readonly<Record<string, number>>,
  bossPhaseLockedForPact = false,
): PactFactors {
  let safeTarget: CreatureInstance | null = null;
  let targetClan: CreatureInstance['clan'] | undefined;
  let targetSpeciesId: string | undefined;
  let targetUid = '';
  let weakness = 0;
  let targetHostility = 0;
  if (targetEnemy != null && typeof targetEnemy === 'object') {
    try {
      const rUid: unknown = targetEnemy.uid; const rClan: unknown = targetEnemy.clan; const rSp: unknown = targetEnemy.speciesId;
      const rWk: unknown = targetEnemy.weakness; const rHo: unknown = targetEnemy.hostility; const rHp: unknown = targetEnemy.hp; const rMax: unknown = targetEnemy.maxHp;
      targetUid = typeof rUid === 'string' ? rUid : '';
      targetClan = typeof rClan === 'string' ? (rClan as CreatureInstance['clan']) : undefined;
      targetSpeciesId = typeof rSp === 'string' ? rSp : undefined;
      weakness = typeof rWk === 'number' && Number.isFinite(rWk) ? (rWk === 0 ? 0 : rWk) : 0;
      targetHostility = typeof rHo === 'number' && Number.isFinite(rHo) ? rHo : 0;
      safeTarget = { uid: targetUid, weakness, hp: typeof rHp === 'number' && Number.isFinite(rHp) ? rHp : 0, maxHp: typeof rMax === 'number' && Number.isFinite(rMax) ? rMax : 0 } as unknown as CreatureInstance;
    } catch { safeTarget = null; }
  }
  let sameClanCount = 0;
  if (safeTarget !== null && targetClan !== undefined && party != null && typeof party === 'object') {
    let rawMembers: unknown;
    try { rawMembers = party.members; } catch { rawMembers = undefined; }
    const mLen = readSafeArrayLengthOrNegOne(rawMembers);
    const mScan = mLen > MAX_SAFE_COMBAT_UNIT_SCAN ? MAX_SAFE_COMBAT_UNIT_SCAN : mLen;
    for (let i = 0; i < mScan; i += 1) {
      try {
        if (!HAS_OWN_COMBAT.call(rawMembers, i)) continue;
        const member = (rawMembers as readonly CreatureInstance[])[i];
        if (member != null && Number.isFinite(member.hp) && member.hp > 0 && member.clan === targetClan) sameClanCount += 1;
      } catch { continue; }
    }
  }
  const speciesDef = targetSpeciesId !== undefined ? findSafeSpeciesDef(targetSpeciesId, content) : undefined;
  let baseBp = DEFAULT_BASE_PACT_BP;
  let bondCondition: PactConditionDef | null = isBoss ? { kind: 'shield_broken' } : null;
  if (speciesDef !== undefined) {
    try { if (speciesDef.basePactBp !== undefined && Number.isFinite(speciesDef.basePactBp)) baseBp = Math.max(0, Math.floor(speciesDef.basePactBp)); } catch { baseBp = DEFAULT_BASE_PACT_BP; }
    try { if (speciesDef.bondCondition !== undefined) bondCondition = cloneBondCondition(speciesDef.bondCondition); } catch { bondCondition = isBoss ? { kind: 'shield_broken' } : null; }
  }
  const safeFloorHostility = typeof floorHostility === 'number' && Number.isFinite(floorHostility) ? floorHostility : 0;
  const hostility = Math.max(0, safeFloorHostility + targetHostility);
  const weaknessBp = weakness * WEAKNESS_PACT_BP;
  const sameClanBp = sameClanCount * SAME_CLAN_PACT_BP;
  const hostilityPenaltyBp = hostility * HOSTILITY_PENALTY_BP;
  const safePactBonusBp = clampInt(pactBonusBp, -5000, 5000, 0);
  const chanceBp = clampInt(baseBp + weaknessBp + sameClanBp - hostilityPenaltyBp + safePactBonusBp, MIN_PACT_BP, MAX_PACT_BP);
  const conditionMet = !bossPhaseLockedForPact && evaluateBondConditionSafe(
    bondCondition, safeTarget, targetUid, enemyShieldBroken, livingEnemyCount, enemyAdvantageHits, brokenEnemyUids, enemyAdvantageHitsByUid,
  );
  return {
    weakness, sameClanCount, hostility, chanceBp,
    breakdown: { baseBp, weaknessBp, sameClanBp, hostilityPenaltyBp, ...(safePactBonusBp !== 0 ? { bonusBp: safePactBonusBp } : {}) },
    bondCondition, conditionMet,
  };
}

function findSafeSpeciesDef(
  speciesId: string,
  content?: ContentPack,
): ContentPack['species'][number] | undefined {
  if (content == null || typeof content !== 'object') return undefined;
  try {
    const rawSpecies = content.species;
    if (!Array.isArray(rawSpecies)) return undefined;
    const scanLen = rawSpecies.length > MAX_SAFE_SPECIES_SCAN ? MAX_SAFE_SPECIES_SCAN : rawSpecies.length;
    for (let i = 0; i < scanLen; i += 1) {
      const sp = rawSpecies[i];
      if (sp != null && sp.id === speciesId) return sp;
    }
    return undefined;
  } catch {
    let rawSpecies: readonly ContentPack['species'][number][];
    try { rawSpecies = content.species; } catch { return undefined; }
    const rawLen = readSafeArrayLengthOrNegOne(rawSpecies);
    if (rawLen <= 0) return undefined;
    const scanLen = rawLen > MAX_SAFE_SPECIES_SCAN ? MAX_SAFE_SPECIES_SCAN : rawLen;
    for (let i = 0; i < scanLen; i += 1) {
      try {
        if (!HAS_OWN_COMBAT.call(rawSpecies, i)) continue;
        const sp = rawSpecies[i];
        if (sp != null && typeof sp === 'object' && sp.id === speciesId) return sp;
      } catch { continue; }
    }
    return undefined;
  }
}

function resolveSpeciesRarityRankSafe(speciesId: string, content?: ContentPack): number {
  const sp = findSafeSpeciesDef(speciesId, content);
  if (sp === undefined) {
    return 1;
  }
  try {
    const rarity = sp.rarity;
    if (rarity === 'boss') return 4;
    if (rarity === 'rare') return 3;
    if (rarity === 'uncommon') return 2;
  } catch {
    return 1;
  }
  return 1;
}

function evaluateBondConditionSafe(
  condition: PactConditionDef | null,
  targetEnemy: CreatureInstance | null,
  targetUid: string,
  enemyShieldBroken: boolean,
  livingEnemyCount: number,
  enemyAdvantageHits: number,
  brokenEnemyUids?: readonly string[],
  enemyAdvantageHitsByUid?: Readonly<Record<string, number>>,
): boolean {
  if (condition === null || condition.kind === 'none') {
    return true;
  }
  if (condition.kind === 'shield_broken') {
    const brokenLen = readSafeArrayLengthOrNegOne(brokenEnemyUids);
    if (brokenLen >= 0) {
      if (targetEnemy === null) {
        return false;
      }
      const bScan = brokenLen > MAX_SAFE_BROKEN_UIDS_SCAN ? MAX_SAFE_BROKEN_UIDS_SCAN : brokenLen;
      const bArr = brokenEnemyUids as readonly string[];
      for (let i = 0; i < bScan; i += 1) {
        try {
          if (HAS_OWN_COMBAT.call(bArr, i) && bArr[i] === targetUid) {
            return true;
          }
        } catch {
          continue;
        }
      }
      return false;
    }
    return enemyShieldBroken;
  }
  if (condition.kind === 'advantage_hits') {
    if (targetEnemy === null) {
      return false;
    }
    const required =
      condition.value !== undefined && Number.isFinite(condition.value)
        ? Math.max(1, Math.floor(condition.value))
        : 1;
    if (
      enemyAdvantageHitsByUid !== undefined &&
      enemyAdvantageHitsByUid !== null &&
      typeof enemyAdvantageHitsByUid === 'object'
    ) {
      try {
        if (!Array.isArray(enemyAdvantageHitsByUid)) {
          const rawPerEnemy = HAS_OWN_COMBAT.call(enemyAdvantageHitsByUid, targetUid)
            ? enemyAdvantageHitsByUid[targetUid]
            : 0;
          const safePerEnemy =
            typeof rawPerEnemy === 'number' && Number.isFinite(rawPerEnemy)
              ? Math.max(0, Math.floor(rawPerEnemy))
              : 0;
          return safePerEnemy >= required;
        }
      } catch {
        return false;
      }
    }
    const safeAdvantageHits = Number.isFinite(enemyAdvantageHits)
      ? Math.max(0, Math.floor(enemyAdvantageHits))
      : 0;
    return safeAdvantageHits >= required;
  }
  return evaluateBondCondition(
    condition,
    targetEnemy,
    enemyShieldBroken,
    livingEnemyCount,
    enemyAdvantageHits,
    undefined,
    undefined,
  );
}
