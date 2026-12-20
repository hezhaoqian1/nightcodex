import type {
  BattleRow,
  Clan,
  CreatureInstance,
  Element,
  SimEvent,
  SimSkillEffect,
  SkillTarget,
} from '../types';
import {
  BP_UNIT,
  ENEMY_ALL_BACK_ROW_BP,
  computeIntegerSkillDamage,
} from './damage';
import { MAX_SAFE_ENEMY_HOSTILITY, applyEnemyHostilityDelta } from './hostilityRelief';
import {
  consumeRelicStatusBonus,
  markOnceKeysConsumed,
  resolveLiveOffenseBpForOnceEntries,
  type RelicDamageOnceEntry,
  type RelicStatusBonusEntry,
} from './relics';
import {
  STATUS_CHARGE_LOCK,
  STATUS_CORRODE,
  STATUS_EMBER,
  STATUS_PENDING_ECHO,
  STATUS_VULNERABLE,
  STATUS_WEAKNESS,
  addStatusStacks,
  computePendingEchoGain,
  getStatusStacks,
  setStatusStacks,
} from './statuses';
import { FRONT_ROW_DAMAGE_BP, rowDamageWeightBp } from './wuxing';

export interface BossHpFloor {
  readonly uid: string;
  readonly minHp: number;
}

export interface ImmediateCascadeSnapshot {
  readonly partyMembers: readonly CreatureInstance[];
  readonly activeIndex?: number;
  readonly enemies: readonly CreatureInstance[];
  readonly enemyShieldBroken: boolean;
  readonly enemyAdvantageHits: number;
  readonly damageDealt: number;
  readonly damageTaken: number;
  readonly creaturesLost: number;
  readonly activeFainted: boolean;
}

export interface ImmediateCascadeInput extends ImmediateCascadeSnapshot {
  readonly brokenTargetIndices: readonly number[];
  readonly damagedTargetIndices: readonly number[];
}

export interface StructuredSkillParams {
  readonly casterSide: 'player' | 'enemy';
  readonly casterIndex: number;
  readonly skillId: string;
  readonly skillElement: Element;
  readonly skillClan?: Clan;
  readonly skillTarget: SkillTarget;
  readonly rowTarget?: 'front' | 'back';
  readonly targetIndices: readonly number[];
  readonly effects: readonly SimSkillEffect[];
  readonly partyMembers: readonly CreatureInstance[];
  readonly activeIndex: number;
  readonly enemies: readonly CreatureInstance[];
  readonly enemyShieldBroken: boolean;
  readonly enemyAdvantageHits: number;
  readonly damageDealt: number;
  readonly damageTaken: number;
  readonly creaturesLost: number;
  readonly events: SimEvent[];
  readonly offenseBp?: number;
  readonly permanentOffenseBp?: number;
  readonly permanentOffenseDeltaBp?: number;
  readonly detonateOffenseBp?: number;
  readonly permanentDetonateOffenseBp?: number;
  readonly permanentDetonateOffenseDeltaBp?: number;
  readonly defenseBp?: number;
  readonly echoRatioDeltaBp?: number;
  readonly statusBonusByStatusId?: Readonly<Record<string, number>>;
  readonly statusBonusEntriesByStatusId?: Readonly<Record<string, readonly RelicStatusBonusEntry[]>>;
  readonly directDamageOnceKeys?: readonly string[];
  readonly detonateDamageOnceKeys?: readonly string[];
  readonly directDamageOnceEntries?: readonly RelicDamageOnceEntry[];
  readonly detonateDamageOnceEntries?: readonly RelicDamageOnceEntry[];
  readonly echoRatioOnceKeys?: readonly string[];
  readonly triggeredOnceKeys?: Set<string>;
  readonly brokenEnemyUids?: Set<string>;
  readonly enemyAdvantageHitsByUid?: Map<string, number>;
  readonly hostilityReliefByUid?: Map<string, number>;
  readonly weaknessAttemptedUids?: Set<string>;
  readonly weaknessAttemptedTargetUids?: Set<string>;
  readonly breakWeaknessEnemyStacks?: number;
  readonly breakWeaknessSelfStacks?: number;
  readonly bossHpFloor?: BossHpFloor;
  readonly onImmediateBreakOrHit?: (input: ImmediateCascadeInput) => ImmediateCascadeSnapshot;
  readonly deferPlayerPostFaintCascade?: boolean;
}

export interface DetonateConsumption {
  readonly from: 'self' | 'target';
  readonly targetIndex?: number;
  readonly statusId: string;
  readonly consumed: number;
}

export interface StructuredSkillResult {
  readonly partyMembers: readonly CreatureInstance[];
  readonly enemies: readonly CreatureInstance[];
  readonly enemyShieldBroken: boolean;
  readonly enemyAdvantageHits: number;
  readonly damageDealt: number;
  readonly damageTaken: number;
  readonly creaturesLost: number;
  readonly activeFainted: boolean;
  readonly brokenTargetIndices: readonly number[];
  readonly damagedTargetIndices: readonly number[];
  readonly hitTargetUids: readonly string[];
  readonly consumedByDetonate: readonly DetonateConsumption[];
}

export interface EchoDischargeParams {
  readonly sourceSide: 'player' | 'enemy';
  readonly sourceIndex: number;
  readonly partyMembers: readonly CreatureInstance[];
  readonly activeIndex: number;
  readonly enemies: readonly CreatureInstance[];
  readonly enemyShieldBroken: boolean;
  readonly damageDealt: number;
  readonly damageTaken: number;
  readonly creaturesLost: number;
  readonly events: SimEvent[];
  readonly echoDamageBp?: number;
  readonly defenseBp?: number;
  readonly brokenEnemyUids?: Set<string>;
  readonly weaknessAttemptedUids?: Set<string>;
  readonly weaknessAttemptedTargetUids?: Set<string>;
  readonly breakWeaknessEnemyStacks?: number;
  readonly breakWeaknessSelfStacks?: number;
  readonly bossHpFloor?: BossHpFloor;
}

export interface EchoDischargeResult {
  readonly partyMembers: readonly CreatureInstance[];
  readonly enemies: readonly CreatureInstance[];
  readonly enemyShieldBroken: boolean;
  readonly damageDealt: number;
  readonly damageTaken: number;
  readonly creaturesLost: number;
  readonly activeFainted: boolean;
  readonly brokenTargetIndices: readonly number[];
  readonly discharged: boolean;
}

/**
 * Pure deterministic target-index selection respecting `skillTarget` and optional `rowTarget`
 * (`'front'` / `'back'`), falling back cleanly to living opponents when the preferred row is empty.
 */
export function resolveRowTargetIndices(
  opponents: readonly CreatureInstance[],
  skillTarget: SkillTarget,
  rowTarget?: 'front' | 'back',
  explicitTargetIndex?: number,
): readonly number[] {
  if (!Array.isArray(opponents)) {
    return [];
  }
  if (skillTarget === 'enemy_all') {
    const all: number[] = [];
    for (let i = 0; i < opponents.length; i += 1) {
      const opp = opponents[i];
      if (isLivingUnit(opp)) {
        all.push(i);
      }
    }
    return all;
  }
  if (
    explicitTargetIndex !== undefined &&
    Number.isInteger(explicitTargetIndex) &&
    explicitTargetIndex >= 0 &&
    explicitTargetIndex < opponents.length
  ) {
    const explicit = opponents[explicitTargetIndex];
    if (isLivingUnit(explicit)) {
      return [explicitTargetIndex];
    }
  }
  if (rowTarget === 'back') {
    const backIdx = opponents.findIndex((opp) => isLivingUnit(opp) && opp.row === 'back');
    if (backIdx !== -1) {
      return [backIdx];
    }
  } else if (rowTarget === 'front') {
    const frontIdx = opponents.findIndex((opp) => isLivingUnit(opp) && opp.row === 'front');
    if (frontIdx !== -1) {
      return [frontIdx];
    }
  }
  const firstLiving = opponents.findIndex((opp) => isLivingUnit(opp));
  return firstLiving !== -1 ? [firstLiving] : [];
}

const MAX_SAFE_EFFECT_VALUE = 1000000;

function clampInt(value: number, min: number, max: number, fallback = min): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    const fb = fallback < min ? min : fallback > max ? max : fallback;
    return fb === 0 ? 0 : fb;
  }
  const floored = Math.floor(value);
  const clamped = floored < min ? min : floored > max ? max : floored;
  return clamped === 0 ? 0 : clamped;
}

function scaleSupportAmount(caster: CreatureInstance, power: number): number {
  const safePower = clampInt(power, 1, MAX_SAFE_EFFECT_VALUE);
  const scaleBp =
    caster.powerScaleBp !== undefined &&
    Number.isFinite(caster.powerScaleBp) &&
    caster.powerScaleBp > 0
      ? clampInt(caster.powerScaleBp, 1, 100000)
      : 10000;
  if (scaleBp === 10000) {
    return safePower;
  }
  return Math.max(1, clampInt(Math.floor((safePower * scaleBp + 5000) / 10000), 1, MAX_SAFE_EFFECT_VALUE));
}

function normalizeShield(raw: number): number {
  return raw === Number.POSITIVE_INFINITY
    ? MAX_SAFE_EFFECT_VALUE
    : clampInt(raw, 0, MAX_SAFE_EFFECT_VALUE);
}

function addSafeShield(currentShield: number, delta: number): number {
  const safeCurrent = normalizeShield(currentShield);
  const safeDelta = clampInt(delta, 0, MAX_SAFE_EFFECT_VALUE);
  return Math.min(MAX_SAFE_EFFECT_VALUE, safeCurrent + safeDelta);
}

function applyRawDamageToUnit(
  target: CreatureInstance,
  totalDamage: number,
  pierceShield: boolean,
  bossHpFloor?: BossHpFloor,
): {
  readonly updatedTarget: CreatureInstance;
  readonly blockedByShield: number;
  readonly hpDamage: number;
  readonly shieldBroken: boolean;
  readonly fainted: boolean;
} {
  const safeDmg = clampInt(totalDamage, 0, MAX_SAFE_EFFECT_VALUE);
  const safeShield = normalizeShield(target.shield);
  const safeHp = clampInt(target.hp, 0, MAX_SAFE_EFFECT_VALUE);
  const blockedByShield = pierceShield ? 0 : Math.min(safeShield, safeDmg);
  const nextShield = safeShield - blockedByShield;
  const minHp =
    bossHpFloor != null &&
    typeof bossHpFloor === 'object' &&
    target.uid === bossHpFloor.uid &&
    safeHp > 0
      ? Math.min(safeHp, clampInt(bossHpFloor.minHp, 0, MAX_SAFE_EFFECT_VALUE))
      : 0;
  const maxHpDamage = Math.max(0, safeHp - minHp);
  const hpDamage = Math.min(maxHpDamage, safeDmg - blockedByShield);
  const nextHp = safeHp - hpDamage;
  return {
    updatedTarget: {
      ...target,
      shield: nextShield,
      hp: nextHp,
    },
    blockedByShield,
    hpDamage,
    shieldBroken: !pierceShield && safeShield > 0 && nextShield === 0,
    fainted: safeHp > 0 && nextHp === 0,
  };
}

function applyStatusWithEvent(
  unit: CreatureInstance,
  statusId: string,
  stacks: number,
  events: SimEvent[],
  weaknessAttemptedUids?: Set<string>,
  weaknessAttemptedTargetUids?: Set<string>,
): CreatureInstance {
  if (
    !isLivingUnit(unit) ||
    typeof statusId !== 'string' ||
    statusId.length === 0 ||
    !Number.isFinite(stacks) ||
    Math.floor(stacks) <= 0
  ) {
    return unit;
  }
  if (statusId === STATUS_WEAKNESS) {
    safeSetAdd(weaknessAttemptedUids, unit.uid);
    safeSetAdd(weaknessAttemptedTargetUids, unit.uid);
  }
  const mutation = addStatusStacks(sanitizeUnitStatusArray(unit), statusId, stacks);
  if (mutation.addedStacks <= 0) {
    return unit;
  }
  if (Array.isArray(events)) {
    if (statusId === STATUS_WEAKNESS) {
      events.push({
        type: 'weakness_applied',
        targetUid: unit.uid,
        stacks: mutation.addedStacks,
        totalWeakness: mutation.totalStacks,
      });
    } else {
      events.push({
        type: 'status_applied',
        targetUid: unit.uid,
        statusId,
        stacks: mutation.addedStacks,
      });
    }
  }
  return mutation.updatedUnit;
}

function resolveRowWeightBp(
  defenderRow: BattleRow,
  defenderSide: 'player' | 'enemy',
  skillTarget: SkillTarget,
  rowTarget: 'front' | 'back' | undefined,
  defenders: readonly CreatureInstance[],
  hasLivingFrontOverride?: boolean,
): number {
  if (defenderRow === 'front') {
    return FRONT_ROW_DAMAGE_BP;
  }
  if (rowTarget === 'back') {
    return FRONT_ROW_DAMAGE_BP;
  }
  const hasLivingFront =
    hasLivingFrontOverride !== undefined
      ? hasLivingFrontOverride
      : Array.isArray(defenders) && defenders.some((u) => isLivingUnit(u) && u.row === 'front');
  if (!hasLivingFront) {
    return FRONT_ROW_DAMAGE_BP;
  }
  if (defenderSide === 'enemy') {
    return skillTarget === 'enemy_all' ? ENEMY_ALL_BACK_ROW_BP : rowDamageWeightBp('back');
  }
  return rowDamageWeightBp(defenderRow);
}

/**
 * Executes an ordered array of structured `SimSkillEffect` operations deterministically
 * using pure-integer hyperbolic damage and canonical status math for either side.
 */
export function executeStructuredSkillEffects(
  params: StructuredSkillParams,
): StructuredSkillResult {
  if (params == null || typeof params !== 'object') {
    return createEmptyStructuredSkillResult();
  }
  const safePartyMembers = Array.isArray(params.partyMembers) ? params.partyMembers : [];
  const safeEnemies = Array.isArray(params.enemies) ? params.enemies : [];
  if (params.casterSide !== 'player' && params.casterSide !== 'enemy') {
    return createEmptyStructuredSkillResult(safePartyMembers, safeEnemies, params);
  }
  const allies = [...(params.casterSide === 'player' ? safePartyMembers : safeEnemies)];
  const opponents = [...(params.casterSide === 'player' ? safeEnemies : safePartyMembers)];
  const safeTargetIndices = normalizeTargetIndices(params.targetIndices);
  const safeCasterIndex = Number.isInteger(params.casterIndex) ? params.casterIndex : -1;
  const initiallyLivingOpponents = new Set<number>();
  const castTargetRows = new Map<number, BattleRow>();
  let castHasLivingFront = false;
  for (let i = 0; i < opponents.length; i += 1) {
    const opp = opponents[i];
    if (isLivingUnit(opp)) {
      initiallyLivingOpponents.add(i);
      castTargetRows.set(i, opp.row);
      if (opp.row === 'front') {
        castHasLivingFront = true;
      }
    }
  }
  let currentActiveIndex = Number.isInteger(params.activeIndex) ? params.activeIndex : -1;
  let enemyShieldBroken = Boolean(params.enemyShieldBroken);
  let enemyAdvantageHits = safeFiniteNumber(params.enemyAdvantageHits, 0);
  let damageDealt = safeFiniteNumber(params.damageDealt, 0);
  let damageTaken = safeFiniteNumber(params.damageTaken, 0);
  let creaturesLost = safeFiniteNumber(params.creaturesLost, 0);
  let activeFainted = false;
  const brokenTargetIndices: number[] = [];
  const damagedTargetIndices: number[] = [];
  const hitTargetUids: string[] = [];
  const consumedByDetonate: DetonateConsumption[] = [];
  const events: SimEvent[] = Array.isArray(params.events) ? params.events : [];
  const triggeredOnceKeys = resolveStringSet(params.triggeredOnceKeys);
  const brokenEnemyUids = resolveStringSet(params.brokenEnemyUids);
  const weaknessAttemptedUids = resolveStringSet(params.weaknessAttemptedUids);
  const enemyWeaknessAttemptedTargetUids =
    params.casterSide === 'player'
      ? resolveStringSet(params.weaknessAttemptedTargetUids)
      : undefined;
  const enemyAdvantageHitsByUid = resolveStringNumberMap(params.enemyAdvantageHitsByUid);
  const hostilityReliefByUid = resolveStringNumberMap(params.hostilityReliefByUid);
  const statusBonusByStatusId = resolvePlainRecord<number>(params.statusBonusByStatusId);
  const statusBonusEntriesByStatusId = resolvePlainRecord<readonly RelicStatusBonusEntry[]>(
    params.statusBonusEntriesByStatusId,
  );
  const onImmediateBreakOrHit =
    typeof params.onImmediateBreakOrHit === 'function' ? params.onImmediateBreakOrHit : undefined;
  const breakEnemyWeaknessBonus = clampInt(params.breakWeaknessEnemyStacks ?? 0, 0, 5);
  const breakSelfWeaknessBonus = clampInt(params.breakWeaknessSelfStacks ?? 0, 0, 5);

  const recordHitTargetUid = (uid: string): void => {
    if (!hitTargetUids.includes(uid)) {
      hitTargetUids.push(uid);
    }
  };

  const getCaster = (): CreatureInstance | undefined =>
    safeCasterIndex >= 0 && safeCasterIndex < allies.length ? allies[safeCasterIndex] : undefined;
  const updateCaster = (next: CreatureInstance): void => {
    if (safeCasterIndex >= 0 && safeCasterIndex < allies.length) {
      allies[safeCasterIndex] = next;
    }
  };

  const applyImmediateCascade = (
    immediateBroken: readonly number[],
    immediateDamaged: readonly number[],
  ): void => {
    if (
      onImmediateBreakOrHit === undefined ||
      (immediateBroken.length === 0 && immediateDamaged.length === 0)
    ) {
      return;
    }
    const next = onImmediateBreakOrHit({
      partyMembers: params.casterSide === 'player' ? [...allies] : [...opponents],
      activeIndex: currentActiveIndex,
      enemies: params.casterSide === 'player' ? [...opponents] : [...allies],
      enemyShieldBroken,
      enemyAdvantageHits,
      damageDealt,
      damageTaken,
      creaturesLost,
      activeFainted,
      brokenTargetIndices: immediateBroken,
      damagedTargetIndices: immediateDamaged,
    });
    if (next == null || typeof next !== 'object') {
      return;
    }
    const nextParty = Array.isArray(next.partyMembers) ? next.partyMembers : [];
    const nextEnemies = Array.isArray(next.enemies) ? next.enemies : [];
    const nextAllies = params.casterSide === 'player' ? nextParty : nextEnemies;
    const nextOpponents = params.casterSide === 'player' ? nextEnemies : nextParty;
    allies.splice(0, allies.length, ...nextAllies);
    opponents.splice(0, opponents.length, ...nextOpponents);
    if (next.activeIndex !== undefined && Number.isInteger(next.activeIndex)) {
      currentActiveIndex = next.activeIndex;
      activeFainted = Boolean(next.activeFainted);
    } else {
      activeFainted = activeFainted || Boolean(next.activeFainted);
    }
    enemyShieldBroken = Boolean(next.enemyShieldBroken);
    enemyAdvantageHits = safeFiniteNumber(next.enemyAdvantageHits, enemyAdvantageHits);
    damageDealt = safeFiniteNumber(next.damageDealt, damageDealt);
    damageTaken = safeFiniteNumber(next.damageTaken, damageTaken);
    creaturesLost = safeFiniteNumber(next.creaturesLost, creaturesLost);
  };

  let ownDirectDamageClaimed = false;
  let ownDetonateDamageClaimed = false;
  let claimedDirectOffenseBp: number | undefined;
  let claimedDetonateOffenseBp: number | undefined;

  const applyHitToOpponent = (
    oppIdx: number,
    basePower: number,
    pierceShield: boolean,
    hasLivingFrontOverride?: boolean,
    defenderRowOverride?: BattleRow,
    isDetonate = false,
  ): number => {
    const caster = getCaster();
    const target = opponents[oppIdx];
    if (!isLivingUnit(caster) || !isLivingUnit(target)) {
      return 0;
    }
    const defenderSide: 'player' | 'enemy' = params.casterSide === 'player' ? 'enemy' : 'player';
    const effectiveRow = defenderRowOverride ?? target.row;
    const rowBp = resolveRowWeightBp(
      effectiveRow,
      defenderSide,
      params.skillTarget,
      params.rowTarget,
      opponents,
      hasLivingFrontOverride,
    );
    const hitOnceKeys = filterStringArray(
      isDetonate ? params.detonateDamageOnceKeys : params.directDamageOnceKeys,
    );
    const hitOnceEntries = filterOnceEntries(
      isDetonate ? params.detonateDamageOnceEntries : params.directDamageOnceEntries,
    );
    const alreadyClaimedByOwnCast = isDetonate ? ownDetonateDamageClaimed : ownDirectDamageClaimed;
    let activeOffenseBp: number | undefined;
    if (alreadyClaimedByOwnCast) {
      activeOffenseBp = isDetonate
        ? (claimedDetonateOffenseBp ?? params.detonateOffenseBp)
        : (claimedDirectOffenseBp ?? params.offenseBp);
    } else if (
      hitOnceEntries !== undefined &&
      hitOnceEntries.length > 0 &&
      triggeredOnceKeys !== undefined
    ) {
      const anyPriorConsumed = hitOnceEntries.some((entry) => triggeredOnceKeys.has(entry.key));
      if (!anyPriorConsumed) {
        activeOffenseBp = isDetonate ? params.detonateOffenseBp : params.offenseBp;
        markOnceKeysConsumed(
          hitOnceEntries.map((entry) => entry.key),
          triggeredOnceKeys,
        );
        if (isDetonate) {
          ownDetonateDamageClaimed = true;
          claimedDetonateOffenseBp = activeOffenseBp;
        } else {
          ownDirectDamageClaimed = true;
          claimedDirectOffenseBp = activeOffenseBp;
        }
      } else {
        const permDeltaBp = isDetonate
          ? (params.permanentDetonateOffenseDeltaBp ??
            (params.permanentDetonateOffenseBp !== undefined
              ? params.permanentDetonateOffenseBp - BP_UNIT
              : 0))
          : (params.permanentOffenseDeltaBp ??
            (params.permanentOffenseBp !== undefined ? params.permanentOffenseBp - BP_UNIT : 0));
        const live = resolveLiveOffenseBpForOnceEntries(
          permDeltaBp,
          hitOnceEntries,
          triggeredOnceKeys,
        );
        activeOffenseBp = live.offenseBp;
        if (live.unconsumedKeys.length > 0) {
          markOnceKeysConsumed(live.unconsumedKeys, triggeredOnceKeys);
          if (isDetonate) {
            ownDetonateDamageClaimed = true;
            claimedDetonateOffenseBp = activeOffenseBp;
          } else {
            ownDirectDamageClaimed = true;
            claimedDirectOffenseBp = activeOffenseBp;
          }
        }
      }
    } else {
      const consumedByPriorCascade =
        hitOnceKeys !== undefined &&
        hitOnceKeys.length > 0 &&
        triggeredOnceKeys !== undefined &&
        hitOnceKeys.some((k) => triggeredOnceKeys.has(k));
      activeOffenseBp = isDetonate
        ? consumedByPriorCascade
          ? (params.permanentDetonateOffenseBp ?? params.detonateOffenseBp)
          : params.detonateOffenseBp
        : consumedByPriorCascade
          ? (params.permanentOffenseBp ?? params.offenseBp)
          : params.offenseBp;
      if (!consumedByPriorCascade && hitOnceKeys !== undefined && hitOnceKeys.length > 0) {
        markOnceKeysConsumed(hitOnceKeys, triggeredOnceKeys);
        if (isDetonate) {
          ownDetonateDamageClaimed = true;
          claimedDetonateOffenseBp = activeOffenseBp;
        } else {
          ownDirectDamageClaimed = true;
          claimedDirectOffenseBp = activeOffenseBp;
        }
      }
    }
    const calc = computeIntegerSkillDamage({
      attackerAtk: caster.atk,
      skillPower: 100,
      basePower,
      ...(caster.powerScaleBp !== undefined ? { powerScaleBp: caster.powerScaleBp } : {}),
      attackElement: params.skillElement,
      defenderDef: target.def,
      defenderElement: target.element,
      defenderRow: effectiveRow,
      rowWeightBp: rowBp,
      defenderCorrodeStacks: getStatusStacks(target, STATUS_CORRODE),
      defenderVulnerableStacks: getStatusStacks(target, STATUS_VULNERABLE),
      attackerWeaknessStacks: getStatusStacks(caster, STATUS_WEAKNESS),
      attackerClan: caster.clan,
      skillClan: params.skillClan,
      attackerHp: caster.hp,
      attackerMaxHp: caster.maxHp,
      attackerEmberStacks: getStatusStacks(caster, STATUS_EMBER),
      ...(activeOffenseBp !== undefined ? { offenseBp: activeOffenseBp } : {}),
      ...(params.defenseBp !== undefined ? { defenseBp: params.defenseBp } : {}),
    });

    recordHitTargetUid(target.uid);
    const dmg = applyRawDamageToUnit(target, calc.totalDamage, pierceShield, params.bossHpFloor);
    let updatedTarget = dmg.updatedTarget;

    if (params.casterSide === 'player') {
      damageDealt += dmg.hpDamage;
    } else {
      damageTaken += dmg.hpDamage;
    }

    events.push({
      type: 'attack_resolved',
      actorUid: caster.uid,
      targetUid: target.uid,
      skillId: params.skillId,
      damage: dmg.hpDamage,
      relation: calc.relation,
      isCrit: false,
      blockedByShield: dmg.blockedByShield,
    });

    if (dmg.shieldBroken) {
      if (defenderSide === 'enemy') {
        enemyShieldBroken = true;
        brokenEnemyUids?.add(target.uid);
      }
      if (onImmediateBreakOrHit === undefined) {
        brokenTargetIndices.push(oppIdx);
      }
      events.push({ type: 'shield_broken', targetUid: target.uid });
      if (defenderSide === 'enemy' && breakSelfWeaknessBonus > 0) {
        const casterNow = getCaster();
        if (isLivingUnit(casterNow)) {
          updateCaster(
            applyStatusWithEvent(
              casterNow,
              STATUS_WEAKNESS,
              breakSelfWeaknessBonus,
              events,
              weaknessAttemptedUids,
            ),
          );
        }
      }
    }

    if (defenderSide === 'enemy' && calc.relation === 'advantage') {
      enemyAdvantageHits += 1;
      if (enemyAdvantageHitsByUid !== undefined) {
        enemyAdvantageHitsByUid.set(
          target.uid,
          (enemyAdvantageHitsByUid.get(target.uid) ?? 0) + 1,
        );
      }
    }

    if (defenderSide === 'enemy' && !dmg.fainted && updatedTarget.hp > 0) {
      const bonusWeakness = dmg.shieldBroken ? breakEnemyWeaknessBonus : 0;
      if (bonusWeakness > 0) {
        updatedTarget = applyStatusWithEvent(
          updatedTarget,
          STATUS_WEAKNESS,
          bonusWeakness,
          events,
          weaknessAttemptedUids,
          enemyWeaknessAttemptedTargetUids,
        );
      }
    }

    const survivedWithHpDamage = dmg.hpDamage > 0 && updatedTarget.hp > 0;
    if (survivedWithHpDamage && onImmediateBreakOrHit === undefined) {
      damagedTargetIndices.push(oppIdx);
    }

    if (dmg.fainted) {
      if (defenderSide === 'player') {
        creaturesLost += 1;
        if (oppIdx === currentActiveIndex) {
          activeFainted = true;
        }
      }
      events.push({ type: 'unit_fainted', uid: target.uid, side: defenderSide });
    }

    opponents[oppIdx] = updatedTarget;

    const deferPlayerPostFaintCascade =
      params.deferPlayerPostFaintCascade === true &&
      defenderSide === 'player' &&
      ((dmg.shieldBroken && dmg.fainted) || activeFainted);
    if (onImmediateBreakOrHit !== undefined) {
      if (deferPlayerPostFaintCascade) {
        if (dmg.shieldBroken) {
          brokenTargetIndices.push(oppIdx);
        }
        if (survivedWithHpDamage) {
          damagedTargetIndices.push(oppIdx);
        }
      } else if (dmg.shieldBroken || survivedWithHpDamage) {
        applyImmediateCascade(
          dmg.shieldBroken ? [oppIdx] : [],
          survivedWithHpDamage ? [oppIdx] : [],
        );
      }
    }

    return calc.totalDamage;
  };

  for (const eff of Array.isArray(params.effects) ? params.effects : []) {
    if (eff == null || typeof eff !== 'object') {
      continue;
    }
    const caster = getCaster();
    if (!isLivingUnit(caster)) {
      break;
    }

    switch (eff.kind) {
      case 'damage': {
        const hits = clampInt(eff.hits ?? 1, 1, 10);
        const basePower = clampInt(eff.power, 1, 1000000);
        const pierceShield = eff.pierceShield === true;
        const livingTargetIndices = safeTargetIndices.filter((idx) => isLivingUnit(opponents[idx]));
        const targetDivisor = Math.max(1, livingTargetIndices.length);
        const baseEchoRatioBp =
          eff.echoRatioBp !== undefined ? clampInt(eff.echoRatioBp, 0, 100000) : 0;
        const echoRatioBp =
          baseEchoRatioBp > 0
            ? clampInt(baseEchoRatioBp + (params.echoRatioDeltaBp ?? 0), 0, 100000)
            : 0;
        // Snapshot front-row presence & pre-wave rows once for the entire AoE wave so
        // mid-wave KO/promotion or target ordering cannot alter simultaneous back-row mitigation.
        // For enemy casts against the player party, reuse the cast-start snapshot across effects.
        const useCastRowSnapshot = params.casterSide === 'enemy';
        const waveHasLivingFront = useCastRowSnapshot
          ? castHasLivingFront
          : opponents.some((u) => isLivingUnit(u) && u.row === 'front');
        const waveTargetRows = new Map<number, BattleRow>();
        for (const idx of livingTargetIndices) {
          const u = opponents[idx];
          if (u != null && typeof u === 'object') {
            waveTargetRows.set(
              idx,
              (useCastRowSnapshot ? castTargetRows.get(idx) : undefined) ?? u.row,
            );
          }
        }

        for (const oppIdx of livingTargetIndices) {
          const outerCaster = getCaster();
          if (!isLivingUnit(outerCaster)) {
            break;
          }
          const preWaveRow = waveTargetRows.get(oppIdx);
          let totalDealt = 0;
          for (let h = 0; h < hits; h += 1) {
            const innerCaster = getCaster();
            const currentOpp = opponents[oppIdx];
            if (!isLivingUnit(innerCaster) || !isLivingUnit(currentOpp)) {
              break;
            }
            totalDealt += applyHitToOpponent(
              oppIdx,
              basePower,
              pierceShield,
              waveHasLivingFront,
              preWaveRow,
            );
          }
          if (echoRatioBp > 0 && totalDealt > 0) {
            const casterNow = getCaster();
            if (isLivingUnit(casterNow)) {
              const gain = computePendingEchoGain(totalDealt, echoRatioBp, targetDivisor);
              if (gain > 0) {
                if (baseEchoRatioBp > 0) {
                  markOnceKeysConsumed(filterStringArray(params.echoRatioOnceKeys), triggeredOnceKeys);
                }
                const updatedCaster = addStatusStacks(
                  sanitizeUnitStatusArray(casterNow),
                  STATUS_PENDING_ECHO,
                  gain,
                  1,
                ).updatedUnit;
                updateCaster(updatedCaster);
              }
            }
          }
        }
        break;
      }

      case 'shield': {
        const amount = scaleSupportAmount(caster, eff.power);
        if (params.skillTarget === 'ally_all') {
          for (let i = 0; i < allies.length; i += 1) {
            const ally = allies[i];
            if (isLivingUnit(ally)) {
              allies[i] = { ...ally, shield: addSafeShield(ally.shield, amount) };
            }
          }
        } else if (caster.hp > 0) {
          updateCaster({ ...caster, shield: addSafeShield(caster.shield, amount) });
        }
        break;
      }

      case 'heal': {
        const amount = scaleSupportAmount(caster, eff.power);
        const recipientIndices =
          params.skillTarget === 'ally_all'
            ? allies.reduce<number[]>((acc, u, idx) => {
                if (isLivingUnit(u)) acc.push(idx);
                return acc;
              }, [])
            : [safeCasterIndex];
        for (const idx of recipientIndices) {
          const recipient = allies[idx];
          if (
            !isLivingUnit(recipient) ||
            !Number.isFinite(recipient.maxHp) ||
            recipient.maxHp <= 0
          ) {
            continue;
          }
          const safeHp = clampInt(recipient.hp, 0, MAX_SAFE_EFFECT_VALUE);
          const safeMaxHp = clampInt(recipient.maxHp, 0, MAX_SAFE_EFFECT_VALUE);
          if (safeHp <= 0 || safeMaxHp <= 0 || safeHp >= safeMaxHp) {
            continue;
          }
          const healed = Math.min(safeMaxHp - safeHp, amount);
          if (healed <= 0) {
            continue;
          }
          const resultingHp = safeHp + healed;
          allies[idx] = { ...recipient, hp: resultingHp };
          events.push({
            type: 'heal_resolved',
            actorUid: caster.uid,
            targetUid: recipient.uid,
            amount: healed,
            resultingHp,
          });
        }
        break;
      }

      case 'apply_status': {
        if (typeof eff.statusId !== 'string' || eff.statusId.length === 0) {
          break;
        }
        const statusSideKey: 'self' | 'enemy' =
          eff.target === 'self' || eff.target === 'ally_all' ? 'self' : 'enemy';
        const hasLivingRecipient =
          eff.target === 'self'
            ? caster.hp > 0
            : eff.target === 'ally_all'
              ? allies.some((a) => isLivingUnit(a))
              : eff.target === 'enemy_all'
                ? opponents.some((o) => isLivingUnit(o))
                : safeTargetIndices.some((oppIdx) => isLivingUnit(opponents[oppIdx]));
        if (!hasLivingRecipient) {
          break;
        }
        const relicStatusBonus = consumeRelicStatusBonus(
          statusBonusByStatusId,
          statusBonusEntriesByStatusId,
          statusSideKey,
          eff.statusId,
          triggeredOnceKeys,
        );
        const stacks = clampInt(eff.stacks + relicStatusBonus, 1, 99);
        if (eff.target === 'self') {
          if (caster.hp > 0) {
            updateCaster(
              applyStatusWithEvent(caster, eff.statusId, stacks, events, weaknessAttemptedUids),
            );
          }
        } else if (eff.target === 'ally_all') {
          for (let i = 0; i < allies.length; i += 1) {
            const ally = allies[i];
            if (isLivingUnit(ally)) {
              allies[i] = applyStatusWithEvent(
                ally,
                eff.statusId,
                stacks,
                events,
                weaknessAttemptedUids,
              );
            }
          }
        } else if (eff.target === 'enemy_all') {
          for (let i = 0; i < opponents.length; i += 1) {
            const opp = opponents[i];
            if (isLivingUnit(opp)) {
              opponents[i] = applyStatusWithEvent(
                opp,
                eff.statusId,
                stacks,
                events,
                weaknessAttemptedUids,
                enemyWeaknessAttemptedTargetUids,
              );
            }
          }
        } else {
          for (const oppIdx of safeTargetIndices) {
            const opp = opponents[oppIdx];
            if (isLivingUnit(opp)) {
              opponents[oppIdx] = applyStatusWithEvent(
                opp,
                eff.statusId,
                stacks,
                events,
                weaknessAttemptedUids,
                enemyWeaknessAttemptedTargetUids,
              );
            }
          }
        }
        break;
      }

      case 'detonate_status': {
        if (
          typeof eff.statusId !== 'string' ||
          eff.statusId.length === 0 ||
          (eff.from !== 'self' && eff.from !== 'target')
        ) {
          break;
        }
        const powerPerStack = clampInt(eff.powerPerStack, 1, 10000);
        const bonus = eff.bonusEffect ?? 'damage';
        // Snapshot front-line liveness & pre-wave rows once per wave so simultaneous AoE mitigation is order-independent.
        const useCastRowSnapshot = params.casterSide === 'enemy';
        const waveHasLivingFront = useCastRowSnapshot
          ? castHasLivingFront
          : opponents.some((u) => isLivingUnit(u) && u.row === 'front');
        const waveTargetRows = new Map<number, BattleRow>();
        for (const idx of safeTargetIndices) {
          const u = opponents[idx];
          if (u != null && typeof u === 'object') {
            waveTargetRows.set(
              idx,
              (useCastRowSnapshot ? castTargetRows.get(idx) : undefined) ?? u.row,
            );
          }
        }
        if (eff.from === 'self') {
          const stacks = getStatusStacks(caster, eff.statusId);
          if (stacks <= 0) {
            break;
          }
          if (
            bonus !== 'shield' &&
            !safeTargetIndices.some((idx) => isLivingUnit(opponents[idx]))
          ) {
            break;
          }
          const remaining = eff.consumeAll ? 0 : Math.max(0, stacks - 1);
          updateCaster(setStatusStacks(sanitizeUnitStatusArray(caster), eff.statusId, remaining));
          consumedByDetonate.push({
            from: 'self',
            statusId: eff.statusId,
            consumed: stacks - remaining,
          });
          const totalPower = clampInt(stacks * powerPerStack, 1, MAX_SAFE_EFFECT_VALUE);
          if (bonus === 'shield') {
            const casterNow = getCaster();
            if (isLivingUnit(casterNow)) {
              const scaledShield = scaleSupportAmount(casterNow, totalPower);
              updateCaster({ ...casterNow, shield: addSafeShield(casterNow.shield, scaledShield) });
            }
          } else {
            let selfDetonateWaveWeakBonus: number | undefined;
            for (const oppIdx of safeTargetIndices) {
              const detCaster = getCaster();
              if (!isLivingUnit(detCaster)) {
                break;
              }
              const opp = opponents[oppIdx];
              if (!isLivingUnit(opp)) {
                continue;
              }
              const dealt = applyHitToOpponent(
                oppIdx,
                totalPower,
                false,
                waveHasLivingFront,
                waveTargetRows.get(oppIdx),
                true,
              );
              if (dealt > 0 && bonus === 'weakness') {
                const oppAfter = opponents[oppIdx];
                if (isLivingUnit(oppAfter)) {
                  if (selfDetonateWaveWeakBonus === undefined) {
                    selfDetonateWaveWeakBonus =
                      params.casterSide === 'player'
                        ? consumeRelicStatusBonus(
                            statusBonusByStatusId,
                            statusBonusEntriesByStatusId,
                            'enemy',
                            STATUS_WEAKNESS,
                            triggeredOnceKeys,
                          )
                        : 0;
                  }
                  opponents[oppIdx] = applyStatusWithEvent(
                    oppAfter,
                    STATUS_WEAKNESS,
                    clampInt(clampInt(stacks, 1, 3) + selfDetonateWaveWeakBonus, 1, 5),
                    events,
                    weaknessAttemptedUids,
                    enemyWeaknessAttemptedTargetUids,
                  );
                }
              }
            }
          }
          break;
        }

        let targetDetonateWaveWeakBonus: number | undefined;
        for (const oppIdx of safeTargetIndices) {
          const detCaster = getCaster();
          if (!isLivingUnit(detCaster)) {
            break;
          }
          const opp = opponents[oppIdx];
          // For bonus === 'shield' (e.g. seal_aegis), allow harvesting stacks only if the target was alive
          // when this skill cast began (KO'd by an earlier effect in the same cast), never pre-fainted corpses.
          if (
            opp == null ||
            typeof opp !== 'object' ||
            !Number.isFinite(opp.hp) ||
            (opp.hp <= 0 && !(bonus === 'shield' && initiallyLivingOpponents.has(oppIdx)))
          ) {
            continue;
          }
          const stacks = getStatusStacks(opp, eff.statusId);
          if (stacks <= 0) {
            continue;
          }
          const remaining = eff.consumeAll ? 0 : Math.max(0, stacks - 1);
          opponents[oppIdx] = setStatusStacks(sanitizeUnitStatusArray(opp), eff.statusId, remaining);
          consumedByDetonate.push({
            from: 'target',
            targetIndex: oppIdx,
            statusId: eff.statusId,
            consumed: stacks - remaining,
          });
          const totalPower = clampInt(stacks * powerPerStack, 1, MAX_SAFE_EFFECT_VALUE);
          if (bonus === 'shield') {
            const casterNow = getCaster();
            if (isLivingUnit(casterNow)) {
              const scaledShield = scaleSupportAmount(casterNow, totalPower);
              updateCaster({ ...casterNow, shield: addSafeShield(casterNow.shield, scaledShield) });
            }
          } else {
            const dealt = applyHitToOpponent(
              oppIdx,
              totalPower,
              false,
              waveHasLivingFront,
              waveTargetRows.get(oppIdx),
              true,
            );
            if (dealt > 0 && bonus === 'weakness') {
              const oppAfter = opponents[oppIdx];
              if (isLivingUnit(oppAfter)) {
                if (targetDetonateWaveWeakBonus === undefined) {
                  targetDetonateWaveWeakBonus =
                    params.casterSide === 'player'
                      ? consumeRelicStatusBonus(
                          statusBonusByStatusId,
                          statusBonusEntriesByStatusId,
                          'enemy',
                          STATUS_WEAKNESS,
                          triggeredOnceKeys,
                        )
                      : 0;
                }
                opponents[oppIdx] = applyStatusWithEvent(
                  oppAfter,
                  STATUS_WEAKNESS,
                  clampInt(clampInt(stacks, 1, 3) + targetDetonateWaveWeakBonus, 1, 5),
                  events,
                  weaknessAttemptedUids,
                  enemyWeaknessAttemptedTargetUids,
                );
              }
            }
          }
        }
        break;
      }

      case 'gain_charge': {
        const gain = clampInt(eff.amount, 1, 10);
        const recipientIndices =
          params.skillTarget === 'ally_all'
            ? allies.reduce<number[]>((acc, u, idx) => {
                if (isLivingUnit(u)) acc.push(idx);
                return acc;
              }, [])
            : [safeCasterIndex];
        for (const idx of recipientIndices) {
          const recipient = allies[idx];
          if (isLivingUnit(recipient) && getStatusStacks(recipient, STATUS_CHARGE_LOCK) === 0) {
            const safeMaxCharge = clampInt(recipient.maxCharge, 0, MAX_SAFE_EFFECT_VALUE);
            const safeCharge = clampInt(recipient.charge, 0, MAX_SAFE_EFFECT_VALUE);
            allies[idx] = {
              ...recipient,
              charge: Math.min(safeMaxCharge, safeCharge + gain),
            };
          }
        }
        break;
      }

      case 'strip_shield': {
        const defenderSide: 'player' | 'enemy' =
          params.casterSide === 'player' ? 'enemy' : 'player';
        for (const oppIdx of safeTargetIndices) {
          const stripCaster = getCaster();
          if (!isLivingUnit(stripCaster)) {
            break;
          }
          const opp = opponents[oppIdx];
          if (!isLivingUnit(opp)) {
            continue;
          }
          const currentShield = normalizeShield(opp.shield);
          if (currentShield <= 0) {
            continue;
          }
          if (eff.power !== undefined && !(Number.isFinite(eff.power) && eff.power > 0)) {
            continue;
          }
          const nextShield =
            eff.power !== undefined
              ? Math.max(0, currentShield - scaleSupportAmount(stripCaster, eff.power))
              : 0;
          const stripped = currentShield - nextShield;
          if (stripped <= 0) {
            continue;
          }
          recordHitTargetUid(opp.uid);
          let updatedOpp: CreatureInstance = { ...opp, shield: nextShield };
          if (nextShield === 0) {
            events.push({ type: 'shield_broken', targetUid: opp.uid });
            if (defenderSide === 'enemy') {
              enemyShieldBroken = true;
              brokenEnemyUids?.add(opp.uid);
              if (breakEnemyWeaknessBonus > 0 && updatedOpp.hp > 0) {
                updatedOpp = applyStatusWithEvent(
                  updatedOpp,
                  STATUS_WEAKNESS,
                  breakEnemyWeaknessBonus,
                  events,
                  weaknessAttemptedUids,
                  enemyWeaknessAttemptedTargetUids,
                );
              }
              if (breakSelfWeaknessBonus > 0) {
                const casterNow = getCaster();
                if (isLivingUnit(casterNow)) {
                  updateCaster(
                    applyStatusWithEvent(
                      casterNow,
                      STATUS_WEAKNESS,
                      breakSelfWeaknessBonus,
                      events,
                      weaknessAttemptedUids,
                    ),
                  );
                }
              }
            }
            opponents[oppIdx] = updatedOpp;
            if (onImmediateBreakOrHit !== undefined) {
              if (
                params.deferPlayerPostFaintCascade === true &&
                defenderSide === 'player' &&
                activeFainted
              ) {
                brokenTargetIndices.push(oppIdx);
              } else {
                applyImmediateCascade([oppIdx], []);
              }
            } else {
              brokenTargetIndices.push(oppIdx);
            }
          } else {
            opponents[oppIdx] = updatedOpp;
          }
        }
        break;
      }

      case 'calm_hostility': {
        if (!Number.isFinite(eff.delta)) {
          break;
        }
        const reduction = clampInt(Math.abs(eff.delta), 0, 1000);
        if (reduction <= 0) {
          break;
        }
        const calmIndices =
          params.skillTarget === 'self' || params.skillTarget === 'ally_all'
            ? opponents.reduce<number[]>((acc, u, idx) => {
                if (isLivingUnit(u)) acc.push(idx);
                return acc;
              }, [])
            : [...safeTargetIndices];
        for (const oppIdx of calmIndices) {
          const opp = opponents[oppIdx];
          if (isLivingUnit(opp)) {
            opponents[oppIdx] =
              params.casterSide === 'player'
                ? applyEnemyHostilityDelta(
                    opp,
                    -reduction,
                    hostilityReliefByUid,
                    MAX_SAFE_ENEMY_HOSTILITY,
                  )
                : {
                    ...opp,
                    hostility: Math.max(0, clampInt(opp.hostility, 0, MAX_SAFE_EFFECT_VALUE) - reduction),
                  };
          }
        }
        break;
      }
    }
  }

  return {
    partyMembers: params.casterSide === 'player' ? allies : opponents,
    enemies: params.casterSide === 'player' ? opponents : allies,
    enemyShieldBroken,
    enemyAdvantageHits,
    damageDealt,
    damageTaken,
    creaturesLost,
    activeFainted,
    brokenTargetIndices,
    damagedTargetIndices,
    hitTargetUids,
    consumedByDetonate,
  };
}

/**
 * Counts how many stacks of `statusId` were consumed by `detonate_status` for the given holder,
 * so stack-cost reconciliation can deduct any unpaid remainder (e.g., `consumeAll: false` with cost > 1,
 * or a `detonate_status` skipped because the target fainted to an earlier effect).
 */
export function countDetonatedStacksForCost(
  consumedByDetonate: readonly DetonateConsumption[],
  from: 'self' | 'target',
  statusId: string,
  targetIndex?: number,
): number {
  if (!Array.isArray(consumedByDetonate)) {
    return 0;
  }
  let total = 0;
  for (let i = 0; i < consumedByDetonate.length; i += 1) {
    const entry = consumedByDetonate[i];
    if (entry == null || typeof entry !== 'object') {
      continue;
    }
    if (entry.from !== from || entry.statusId !== statusId) {
      continue;
    }
    if (from === 'target' && targetIndex !== undefined && entry.targetIndex !== targetIndex) {
      continue;
    }
    if (typeof entry.consumed === 'number' && Number.isFinite(entry.consumed) && entry.consumed > 0) {
      total += Math.floor(entry.consumed);
    }
  }
  return total;
}

/**
 * Discharges stored `pending_echo` damage onto the first living opponent (shield first, then HP).
 * Triggered when an echo unit switches out or at end of turn.
 */
export function dischargePendingEcho(params: EchoDischargeParams): EchoDischargeResult {
  if (params == null || typeof params !== 'object') {
    return createEmptyEchoDischargeResult();
  }
  const safePartyMembers = Array.isArray(params.partyMembers) ? params.partyMembers : [];
  const safeEnemies = Array.isArray(params.enemies) ? params.enemies : [];
  const safeEnemyShieldBroken = Boolean(params.enemyShieldBroken);
  const safeDamageDealt = safeFiniteNumber(params.damageDealt, 0);
  const safeDamageTaken = safeFiniteNumber(params.damageTaken, 0);
  const safeCreaturesLost = safeFiniteNumber(params.creaturesLost, 0);

  if (params.sourceSide !== 'player' && params.sourceSide !== 'enemy') {
    return {
      partyMembers: safePartyMembers,
      enemies: safeEnemies,
      enemyShieldBroken: safeEnemyShieldBroken,
      damageDealt: safeDamageDealt,
      damageTaken: safeDamageTaken,
      creaturesLost: safeCreaturesLost,
      activeFainted: false,
      brokenTargetIndices: [],
      discharged: false,
    };
  }

  const allies = [...(params.sourceSide === 'player' ? safePartyMembers : safeEnemies)];
  const opponents = [...(params.sourceSide === 'player' ? safeEnemies : safePartyMembers)];
  const safeSourceIndex =
    typeof params.sourceIndex === 'number' &&
    Number.isInteger(params.sourceIndex) &&
    params.sourceIndex >= 0 &&
    params.sourceIndex < allies.length
      ? params.sourceIndex
      : -1;
  const source = safeSourceIndex >= 0 ? allies[safeSourceIndex] : undefined;
  if (!isLivingUnit(source)) {
    return {
      partyMembers: safePartyMembers,
      enemies: safeEnemies,
      enemyShieldBroken: safeEnemyShieldBroken,
      damageDealt: safeDamageDealt,
      damageTaken: safeDamageTaken,
      creaturesLost: safeCreaturesLost,
      activeFainted: false,
      brokenTargetIndices: [],
      discharged: false,
    };
  }

  const pending = getStatusStacks(source, STATUS_PENDING_ECHO);
  if (pending <= 0) {
    return {
      partyMembers: safePartyMembers,
      enemies: safeEnemies,
      enemyShieldBroken: safeEnemyShieldBroken,
      damageDealt: safeDamageDealt,
      damageTaken: safeDamageTaken,
      creaturesLost: safeCreaturesLost,
      activeFainted: false,
      brokenTargetIndices: [],
      discharged: false,
    };
  }

  const targetIdx =
    params.sourceSide === 'player'
      ? opponents.findIndex((u) => isLivingUnit(u))
      : typeof params.activeIndex === 'number' &&
          Number.isInteger(params.activeIndex) &&
          params.activeIndex >= 0 &&
          params.activeIndex < opponents.length
        ? params.activeIndex
        : -1;
  const target = targetIdx >= 0 ? opponents[targetIdx] : undefined;
  if (!isLivingUnit(target)) {
    return {
      partyMembers: safePartyMembers,
      enemies: safeEnemies,
      enemyShieldBroken: safeEnemyShieldBroken,
      damageDealt: safeDamageDealt,
      damageTaken: safeDamageTaken,
      creaturesLost: safeCreaturesLost,
      activeFainted: false,
      brokenTargetIndices: [],
      discharged: false,
    };
  }

  // Only clear pending_echo once a valid living target actually receives the discharge.
  allies[safeSourceIndex] = setStatusStacks(sanitizeUnitStatusArray(source), STATUS_PENDING_ECHO, 0);

  const events: SimEvent[] = Array.isArray(params.events) ? params.events : [];
  const brokenEnemyUids = resolveStringSet(params.brokenEnemyUids);
  const weaknessAttemptedUids = resolveStringSet(params.weaknessAttemptedUids);
  const weaknessAttemptedTargetUids =
    params.sourceSide === 'player'
      ? resolveStringSet(params.weaknessAttemptedTargetUids)
      : undefined;

  const defenderSide: 'player' | 'enemy' = params.sourceSide === 'player' ? 'enemy' : 'player';
  let effectivePending = pending;
  if (params.sourceSide === 'player' && params.echoDamageBp !== undefined && params.echoDamageBp !== BP_UNIT) {
    const safeEchoBp = clampInt(params.echoDamageBp, 2500, 30000, BP_UNIT);
    effectivePending = Math.max(1, Math.floor((effectivePending * safeEchoBp + 5000) / BP_UNIT));
  }
  if (defenderSide === 'player' && params.defenseBp !== undefined && params.defenseBp !== BP_UNIT) {
    const safeDefBp = clampInt(params.defenseBp, 2500, 30000, BP_UNIT);
    effectivePending = Math.max(1, Math.floor((effectivePending * safeDefBp + 5000) / BP_UNIT));
  }
  const dmg = applyRawDamageToUnit(target, effectivePending, false, params.bossHpFloor);
  let updatedTarget = dmg.updatedTarget;

  let enemyShieldBroken = safeEnemyShieldBroken;
  let damageDealt = safeDamageDealt;
  let damageTaken = safeDamageTaken;
  let creaturesLost = safeCreaturesLost;
  let activeFainted = false;
  const brokenTargetIndices: number[] = [];

  if (params.sourceSide === 'player') {
    damageDealt += dmg.hpDamage;
  } else {
    damageTaken += dmg.hpDamage;
  }

  events.push({
    type: 'attack_resolved',
    actorUid: source.uid,
    targetUid: target.uid,
    skillId: 'echo_discharge',
    damage: dmg.hpDamage,
    relation: 'neutral',
    isCrit: false,
    blockedByShield: dmg.blockedByShield,
  });

  if (dmg.shieldBroken) {
    brokenTargetIndices.push(targetIdx);
    events.push({ type: 'shield_broken', targetUid: target.uid });
    if (defenderSide === 'enemy') {
      enemyShieldBroken = true;
      brokenEnemyUids?.add(target.uid);
      const enemyWeakBonus = clampInt(params.breakWeaknessEnemyStacks ?? 0, 0, 5, 0);
      if (enemyWeakBonus > 0 && !dmg.fainted && updatedTarget.hp > 0) {
        updatedTarget = applyStatusWithEvent(
          updatedTarget,
          STATUS_WEAKNESS,
          enemyWeakBonus,
          events,
          weaknessAttemptedUids,
          weaknessAttemptedTargetUids,
        );
      }
      const selfWeakBonus = clampInt(params.breakWeaknessSelfStacks ?? 0, 0, 5, 0);
      const srcAfter = allies[safeSourceIndex];
      if (selfWeakBonus > 0 && isLivingUnit(srcAfter)) {
        allies[safeSourceIndex] = applyStatusWithEvent(
          srcAfter,
          STATUS_WEAKNESS,
          selfWeakBonus,
          events,
          weaknessAttemptedUids,
        );
      }
    }
  }
  opponents[targetIdx] = updatedTarget;

  if (dmg.fainted) {
    if (defenderSide === 'player') {
      creaturesLost += 1;
      if (targetIdx === params.activeIndex) {
        activeFainted = true;
      }
    }
    events.push({ type: 'unit_fainted', uid: target.uid, side: defenderSide });
  }

  return {
    partyMembers: params.sourceSide === 'player' ? allies : opponents,
    enemies: params.sourceSide === 'player' ? opponents : allies,
    enemyShieldBroken,
    damageDealt,
    damageTaken,
    creaturesLost,
    activeFainted,
    brokenTargetIndices,
    discharged: true,
  };
}

function isLivingUnit(unit: CreatureInstance | null | undefined): unit is CreatureInstance {
  return (
    unit != null &&
    typeof unit === 'object' &&
    typeof unit.hp === 'number' &&
    Number.isFinite(unit.hp) &&
    unit.hp > 0
  );
}

function safeFiniteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function normalizeTargetIndices(raw: readonly number[] | null | undefined): readonly number[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: number[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const idx = raw[i];
    if (typeof idx === 'number' && Number.isInteger(idx) && idx >= 0) {
      out.push(idx);
    }
  }
  return out;
}

function resolveStringSet(value: unknown): Set<string> | undefined {
  return value != null &&
    typeof value === 'object' &&
    typeof (value as Set<string>).has === 'function' &&
    typeof (value as Set<string>).add === 'function'
    ? (value as Set<string>)
    : undefined;
}

function safeSetAdd(set: Set<string> | undefined, value: string): void {
  if (
    set != null &&
    typeof set === 'object' &&
    typeof set.add === 'function' &&
    typeof value === 'string'
  ) {
    set.add(value);
  }
}

function resolveStringNumberMap(value: unknown): Map<string, number> | undefined {
  return value != null &&
    typeof value === 'object' &&
    typeof (value as Map<string, number>).get === 'function' &&
    typeof (value as Map<string, number>).set === 'function'
    ? (value as Map<string, number>)
    : undefined;
}

function resolvePlainRecord<T>(value: unknown): Readonly<Record<string, T>> | undefined {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Readonly<Record<string, T>>)
    : undefined;
}

function filterStringArray(raw: readonly string[] | null | undefined): readonly string[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const out: string[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (typeof item === 'string') {
      out.push(item);
    }
  }
  return out;
}

function filterOnceEntries(
  raw: readonly RelicDamageOnceEntry[] | null | undefined,
): readonly RelicDamageOnceEntry[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const out: RelicDamageOnceEntry[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i];
    if (entry != null && typeof entry === 'object' && typeof entry.key === 'string') {
      out.push(entry);
    }
  }
  return out;
}

function hasCleanStatusArray(unit: CreatureInstance): boolean {
  if (!Array.isArray(unit.statuses)) {
    return false;
  }
  for (let i = 0; i < unit.statuses.length; i += 1) {
    if (!(i in unit.statuses)) {
      return false;
    }
    const st = unit.statuses[i];
    if (
      st == null ||
      typeof st !== 'object' ||
      typeof st.id !== 'string' ||
      typeof st.stacks !== 'number' ||
      !Number.isFinite(st.stacks)
    ) {
      return false;
    }
  }
  return true;
}

function sanitizeUnitStatusArray(unit: CreatureInstance): CreatureInstance {
  if (hasCleanStatusArray(unit)) {
    return unit;
  }
  if (!Array.isArray(unit.statuses)) {
    return { ...unit, statuses: [] };
  }
  const cleaned = [];
  for (let i = 0; i < unit.statuses.length; i += 1) {
    if (!(i in unit.statuses)) {
      continue;
    }
    const st = unit.statuses[i];
    if (
      st != null &&
      typeof st === 'object' &&
      typeof st.id === 'string' &&
      st.id.length > 0 &&
      typeof st.stacks === 'number' &&
      Number.isFinite(st.stacks) &&
      Math.floor(st.stacks) > 0
    ) {
      cleaned.push(st);
    }
  }
  return { ...unit, statuses: cleaned };
}

function createEmptyStructuredSkillResult(
  partyMembers: readonly CreatureInstance[] = [],
  enemies: readonly CreatureInstance[] = [],
  params?: StructuredSkillParams,
): StructuredSkillResult {
  return {
    partyMembers,
    enemies,
    enemyShieldBroken: params != null ? Boolean(params.enemyShieldBroken) : false,
    enemyAdvantageHits: params != null ? safeFiniteNumber(params.enemyAdvantageHits, 0) : 0,
    damageDealt: params != null ? safeFiniteNumber(params.damageDealt, 0) : 0,
    damageTaken: params != null ? safeFiniteNumber(params.damageTaken, 0) : 0,
    creaturesLost: params != null ? safeFiniteNumber(params.creaturesLost, 0) : 0,
    activeFainted: false,
    brokenTargetIndices: [],
    damagedTargetIndices: [],
    hitTargetUids: [],
    consumedByDetonate: [],
  };
}

function createEmptyEchoDischargeResult(): EchoDischargeResult {
  return {
    partyMembers: [],
    enemies: [],
    enemyShieldBroken: false,
    damageDealt: 0,
    damageTaken: 0,
    creaturesLost: 0,
    activeFainted: false,
    brokenTargetIndices: [],
    discharged: false,
  };
}
