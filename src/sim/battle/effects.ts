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
  computePendingEchoGain,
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
  if (!safeIsArray(opponents)) {
    return [];
  }
  if (skillTarget === 'enemy_all') {
    const all: number[] = [];
    forEachBoundedArrayItem(opponents, MAX_UNIT_SLOTS, (opp, idx) => {
      if (isLivingUnit(opp as CreatureInstance | null | undefined)) {
        all.push(idx);
      }
    });
    return all;
  }
  const rawLen = safeProp(opponents, 'length');
  const oppLen = typeof rawLen === 'number' && Number.isInteger(rawLen) && rawLen > 0 ? rawLen : 0;
  if (
    typeof explicitTargetIndex === 'number' &&
    Number.isInteger(explicitTargetIndex) &&
    explicitTargetIndex >= 0 &&
    explicitTargetIndex < oppLen
  ) {
    const explicit = safeOwnIndex(opponents, explicitTargetIndex);
    if (isLivingUnit(explicit)) {
      return [explicitTargetIndex];
    }
  }
  let preferredIdx = -1;
  let firstLivingIdx = -1;
  forEachBoundedArrayItem(opponents, MAX_UNIT_SLOTS, (rawOpp, idx) => {
    const opp = rawOpp as CreatureInstance | null | undefined;
    if (!isLivingUnit(opp)) {
      return;
    }
    if (firstLivingIdx === -1) {
      firstLivingIdx = idx;
    }
    if (rowTarget === 'back' || rowTarget === 'front') {
      if (safeProp(opp, 'row') === rowTarget) {
        preferredIdx = idx;
        return false;
      }
    } else {
      return false;
    }
  });
  if (preferredIdx !== -1) {
    return [preferredIdx];
  }
  return firstLivingIdx !== -1 ? [firstLivingIdx] : [];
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
  const rawScaleBp = safeProp(caster, 'powerScaleBp');
  const scaleBp =
    typeof rawScaleBp === 'number' && Number.isFinite(rawScaleBp) && rawScaleBp > 0
      ? clampInt(rawScaleBp, 1, 100000)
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
  let hasLivingFront = hasLivingFrontOverride === true;
  if (hasLivingFrontOverride === undefined && safeIsArray(defenders)) {
    forEachBoundedArrayItem(defenders, MAX_UNIT_SLOTS, (raw) => {
      const u = raw as CreatureInstance | null | undefined;
      if (isLivingUnit(u) && safeProp(u, 'row') === 'front') {
        hasLivingFront = true;
        return false;
      }
    });
  }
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
  const p = snapshotStructuredSkillParams(params);
  if (p === undefined) {
    return createEmptyStructuredSkillResult();
  }
  if (p.casterSide === undefined) {
    return createEmptyStructuredSkillResult(p.safePartyMembers, p.safeEnemies, p);
  }
  const casterSide = p.casterSide;
  const allies = copyBoundedArray(
    casterSide === 'player' ? p.safePartyMembers : p.safeEnemies,
    MAX_UNIT_SLOTS,
  );
  const opponents = copyBoundedArray(
    casterSide === 'player' ? p.safeEnemies : p.safePartyMembers,
    MAX_UNIT_SLOTS,
  );
  const safeTargetIndices = p.safeTargetIndices;
  const safeCasterIndex = p.safeCasterIndex;
  const initiallyLivingOpponents = new Set<number>();
  const castTargetRows = new Map<number, BattleRow>();
  let castHasLivingFront = false;
  for (let i = 0; i < opponents.length; i += 1) {
    const opp = opponents[i];
    if (isLivingUnit(opp)) {
      const row = safeUnitRow(opp);
      initiallyLivingOpponents.add(i);
      castTargetRows.set(i, row);
      if (row === 'front') {
        castHasLivingFront = true;
      }
    }
  }
  let currentActiveIndex = p.activeIndex;
  let enemyShieldBroken = p.enemyShieldBroken;
  let enemyAdvantageHits = p.enemyAdvantageHits;
  let damageDealt = p.damageDealt;
  let damageTaken = p.damageTaken;
  let creaturesLost = p.creaturesLost;
  let activeFainted = false;
  const brokenTargetIndices: number[] = [];
  const damagedTargetIndices: number[] = [];
  const hitTargetUids: string[] = [];
  const consumedByDetonate: DetonateConsumption[] = [];
  const events = p.events;
  const triggeredOnceKeys = p.triggeredOnceKeys;
  const brokenEnemyUids = p.brokenEnemyUids;
  const weaknessAttemptedUids = p.weaknessAttemptedUids;
  const enemyWeaknessAttemptedTargetUids =
    casterSide === 'player' ? p.weaknessAttemptedTargetUids : undefined;
  const enemyAdvantageHitsByUid = p.enemyAdvantageHitsByUid;
  const hostilityReliefByUid = p.hostilityReliefByUid;
  const statusBonusByStatusId = p.statusBonusByStatusId;
  const statusBonusEntriesByStatusId = p.statusBonusEntriesByStatusId;
  const onImmediateBreakOrHit = p.onImmediateBreakOrHit;
  const breakEnemyWeaknessBonus = p.breakEnemyWeaknessBonus;
  const breakSelfWeaknessBonus = p.breakSelfWeaknessBonus;

  const recordHitTargetUid = (uid: string): void => {
    if (uid.length > 0 && !hitTargetUids.includes(uid)) {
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
    let next: ImmediateCascadeSnapshot | undefined;
    try {
      next = onImmediateBreakOrHit({
        partyMembers: casterSide === 'player' ? copyBoundedArray(allies, MAX_UNIT_SLOTS) : copyBoundedArray(opponents, MAX_UNIT_SLOTS),
        activeIndex: currentActiveIndex,
        enemies: casterSide === 'player' ? copyBoundedArray(opponents, MAX_UNIT_SLOTS) : copyBoundedArray(allies, MAX_UNIT_SLOTS),
        enemyShieldBroken,
        enemyAdvantageHits,
        damageDealt,
        damageTaken,
        creaturesLost,
        activeFainted,
        brokenTargetIndices: immediateBroken,
        damagedTargetIndices: immediateDamaged,
      });
    } catch {
      return;
    }
    if (next == null || typeof next !== 'object') {
      return;
    }
    const rawNextParty = safeProp(next, 'partyMembers');
    const rawNextEnemies = safeProp(next, 'enemies');
    const nextParty = safeIsArray(rawNextParty) ? (rawNextParty as readonly CreatureInstance[]) : [];
    const nextEnemies = safeIsArray(rawNextEnemies) ? (rawNextEnemies as readonly CreatureInstance[]) : [];
    const nextAllies = casterSide === 'player' ? nextParty : nextEnemies;
    const nextOpponents = casterSide === 'player' ? nextEnemies : nextParty;
    replaceArrayBounded(allies, nextAllies, MAX_UNIT_SLOTS);
    replaceArrayBounded(opponents, nextOpponents, MAX_UNIT_SLOTS);
    const nextActiveIndex = safeProp(next, 'activeIndex');
    if (typeof nextActiveIndex === 'number' && Number.isInteger(nextActiveIndex)) {
      currentActiveIndex = nextActiveIndex;
      activeFainted = Boolean(safeProp(next, 'activeFainted'));
    } else {
      activeFainted = activeFainted || Boolean(safeProp(next, 'activeFainted'));
    }
    enemyShieldBroken = Boolean(safeProp(next, 'enemyShieldBroken'));
    enemyAdvantageHits = safeFiniteNumber(safeProp(next, 'enemyAdvantageHits'), enemyAdvantageHits);
    damageDealt = safeFiniteNumber(safeProp(next, 'damageDealt'), damageDealt);
    damageTaken = safeFiniteNumber(safeProp(next, 'damageTaken'), damageTaken);
    creaturesLost = safeFiniteNumber(safeProp(next, 'creaturesLost'), creaturesLost);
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
    const defenderSide: 'player' | 'enemy' = casterSide === 'player' ? 'enemy' : 'player';
    const effectiveRow = defenderRowOverride ?? safeUnitRow(target);
    const rowBp = resolveRowWeightBp(
      effectiveRow,
      defenderSide,
      p.skillTarget,
      p.rowTarget,
      opponents,
      hasLivingFrontOverride,
    );
    const hitOnceKeys = isDetonate ? p.detonateDamageOnceKeys : p.directDamageOnceKeys;
    const hitOnceEntries = isDetonate ? p.detonateDamageOnceEntries : p.directDamageOnceEntries;
    const alreadyClaimedByOwnCast = isDetonate ? ownDetonateDamageClaimed : ownDirectDamageClaimed;
    let activeOffenseBp: number | undefined;
    if (alreadyClaimedByOwnCast) {
      activeOffenseBp = isDetonate
        ? (claimedDetonateOffenseBp ?? p.detonateOffenseBp)
        : (claimedDirectOffenseBp ?? p.offenseBp);
    } else if (
      hitOnceEntries !== undefined &&
      hitOnceEntries.length > 0 &&
      triggeredOnceKeys !== undefined
    ) {
      const anyPriorConsumed = hitOnceEntries.some((entry) => safeSetHas(triggeredOnceKeys, entry.key));
      if (!anyPriorConsumed) {
        activeOffenseBp = isDetonate ? p.detonateOffenseBp : p.offenseBp;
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
          ? (p.permanentDetonateOffenseDeltaBp ??
            (p.permanentDetonateOffenseBp !== undefined
              ? p.permanentDetonateOffenseBp - BP_UNIT
              : 0))
          : (p.permanentOffenseDeltaBp ??
            (p.permanentOffenseBp !== undefined ? p.permanentOffenseBp - BP_UNIT : 0));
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
        hitOnceKeys.some((k) => safeSetHas(triggeredOnceKeys, k));
      activeOffenseBp = isDetonate
        ? consumedByPriorCascade
          ? (p.permanentDetonateOffenseBp ?? p.detonateOffenseBp)
          : p.detonateOffenseBp
        : consumedByPriorCascade
          ? (p.permanentOffenseBp ?? p.offenseBp)
          : p.offenseBp;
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
    const casterPowerScale = safeOptionalFiniteNumber(safeProp(caster, 'powerScaleBp'));
    const calc = computeIntegerSkillDamage({
      attackerAtk: safeFiniteNumber(safeProp(caster, 'atk'), 0),
      skillPower: 100,
      basePower,
      ...(casterPowerScale !== undefined ? { powerScaleBp: casterPowerScale } : {}),
      attackElement: p.skillElement,
      defenderDef: safeFiniteNumber(safeProp(target, 'def'), 0),
      defenderElement: safeProp(target, 'element') as Element,
      defenderRow: effectiveRow,
      rowWeightBp: rowBp,
      defenderCorrodeStacks: safeGetStatusStacks(target, STATUS_CORRODE),
      defenderVulnerableStacks: safeGetStatusStacks(target, STATUS_VULNERABLE),
      attackerWeaknessStacks: safeGetStatusStacks(caster, STATUS_WEAKNESS),
      attackerClan: safeProp(caster, 'clan') as Clan,
      skillClan: p.skillClan,
      attackerHp: clampLivingUnitHp(safeProp(caster, 'hp')),
      attackerMaxHp: clampInt(safeFiniteNumber(safeProp(caster, 'maxHp'), 0), 0, MAX_SAFE_EFFECT_VALUE),
      attackerEmberStacks: safeGetStatusStacks(caster, STATUS_EMBER),
      ...(activeOffenseBp !== undefined ? { offenseBp: activeOffenseBp } : {}),
      ...(p.defenseBp !== undefined ? { defenseBp: p.defenseBp } : {}),
    });

    const casterUid = safeUnitUid(caster);
    const targetUid = safeUnitUid(target);
    recordHitTargetUid(targetUid);
    const dmg = applyRawDamageToUnit(target, calc.totalDamage, pierceShield, p.bossHpFloor);
    let updatedTarget = dmg.updatedTarget;

    if (casterSide === 'player') {
      damageDealt += dmg.hpDamage;
    } else {
      damageTaken += dmg.hpDamage;
    }

    safePushEvent(events, {
      type: 'attack_resolved',
      actorUid: casterUid,
      targetUid,
      skillId: p.skillId,
      damage: dmg.hpDamage,
      relation: calc.relation,
      isCrit: false,
      blockedByShield: dmg.blockedByShield,
    });

    if (dmg.shieldBroken) {
      if (defenderSide === 'enemy') {
        enemyShieldBroken = true;
        if (targetUid.length > 0) {
          safeSetAdd(brokenEnemyUids, targetUid);
        }
      }
      if (onImmediateBreakOrHit === undefined) {
        brokenTargetIndices.push(oppIdx);
      }
      safePushEvent(events, { type: 'shield_broken', targetUid });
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
      if (enemyAdvantageHitsByUid !== undefined && targetUid.length > 0) {
        safeMapIncrement(enemyAdvantageHitsByUid, targetUid);
      }
    }

    if (defenderSide === 'enemy' && !dmg.fainted && isLivingUnit(updatedTarget)) {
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

    const survivedWithHpDamage = dmg.hpDamage > 0 && isLivingUnit(updatedTarget);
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
      safePushEvent(events, { type: 'unit_fainted', uid: targetUid, side: defenderSide });
    }

    opponents[oppIdx] = updatedTarget;

    const deferPlayerPostFaintCascade =
      p.deferPlayerPostFaintCascade &&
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

  for (let effIdx = 0; effIdx < p.effects.length; effIdx += 1) {
    const eff = p.effects[effIdx];
    if (eff == null || typeof eff !== 'object') {
      continue;
    }
    const caster = getCaster();
    if (!isLivingUnit(caster)) {
      break;
    }
    const effKind = safeProp(eff, 'kind');

    switch (effKind) {
      case 'damage': {
        const rawHits = safeProp(eff, 'hits');
        const hits = clampInt(typeof rawHits === 'number' ? rawHits : 1, 1, 10);
        const rawPower = safeProp(eff, 'power');
        const basePower = clampInt(typeof rawPower === 'number' ? rawPower : 1, 1, 1000000);
        const pierceShield = safeProp(eff, 'pierceShield') === true;
        const livingTargetIndices = safeTargetIndices.filter((idx) => isLivingUnit(opponents[idx]));
        const targetDivisor = Math.max(1, livingTargetIndices.length);
        const rawEchoRatioBp = safeProp(eff, 'echoRatioBp');
        const baseEchoRatioBp =
          typeof rawEchoRatioBp === 'number' ? clampInt(rawEchoRatioBp, 0, 100000) : 0;
        const echoRatioBp =
          baseEchoRatioBp > 0
            ? clampInt(baseEchoRatioBp + p.echoRatioDeltaBp, 0, 100000)
            : 0;
        // Snapshot front-row presence & pre-wave rows once for the entire AoE wave so
        // mid-wave KO/promotion or target ordering cannot alter simultaneous back-row mitigation.
        // For enemy casts against the player party, reuse the cast-start snapshot across effects.
        const useCastRowSnapshot = casterSide === 'enemy';
        const waveHasLivingFront = useCastRowSnapshot
          ? castHasLivingFront
          : opponents.some((u) => isLivingUnit(u) && safeUnitRow(u) === 'front');
        const waveTargetRows = new Map<number, BattleRow>();
        for (const idx of livingTargetIndices) {
          const u = opponents[idx];
          if (u != null && typeof u === 'object') {
            waveTargetRows.set(
              idx,
              (useCastRowSnapshot ? castTargetRows.get(idx) : undefined) ?? safeUnitRow(u),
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
                  markOnceKeysConsumed(p.echoRatioOnceKeys, triggeredOnceKeys);
                }
                const updatedCaster = safeAddStatusStacks(
                  casterNow,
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
        const rawPower = safeProp(eff, 'power');
        const amount = scaleSupportAmount(caster, typeof rawPower === 'number' ? rawPower : 1);
        if (p.skillTarget === 'ally_all') {
          for (let i = 0; i < allies.length; i += 1) {
            const ally = allies[i];
            if (isLivingUnit(ally)) {
              const rawAllyShield = safeProp(ally, 'shield');
              allies[i] = safePatchUnit(ally, {
                shield: addSafeShield(typeof rawAllyShield === 'number' ? rawAllyShield : 0, amount),
              });
            }
          }
        } else if (safeFiniteNumber(safeProp(caster, 'hp'), 0) > 0) {
          const rawCasterShield = safeProp(caster, 'shield');
          updateCaster(
            safePatchUnit(caster, {
              shield: addSafeShield(typeof rawCasterShield === 'number' ? rawCasterShield : 0, amount),
            }),
          );
        }
        break;
      }

      case 'heal': {
        const rawPower = safeProp(eff, 'power');
        const amount = scaleSupportAmount(caster, typeof rawPower === 'number' ? rawPower : 1);
        const casterUid = safeUnitUid(caster);
        const recipientIndices =
          p.skillTarget === 'ally_all'
            ? allies.reduce<number[]>((acc, u, idx) => {
                if (isLivingUnit(u)) acc.push(idx);
                return acc;
              }, [])
            : [safeCasterIndex];
        for (const idx of recipientIndices) {
          const recipient = allies[idx];
          if (!isLivingUnit(recipient)) {
            continue;
          }
          const rawRecipHp = safeProp(recipient, 'hp');
          const rawRecipMaxHp = safeProp(recipient, 'maxHp');
          if (
            typeof rawRecipHp !== 'number' ||
            typeof rawRecipMaxHp !== 'number' ||
            !Number.isFinite(rawRecipMaxHp) ||
            rawRecipMaxHp <= 0
          ) {
            continue;
          }
          const safeHp = clampLivingUnitHp(rawRecipHp);
          const safeMaxHp = clampInt(rawRecipMaxHp, 0, MAX_SAFE_EFFECT_VALUE);
          if (safeHp <= 0 || safeMaxHp <= 0 || safeHp >= safeMaxHp) {
            continue;
          }
          const healed = Math.min(safeMaxHp - safeHp, amount);
          if (healed <= 0) {
            continue;
          }
          const resultingHp = safeHp + healed;
          allies[idx] = safePatchUnit(recipient, { hp: resultingHp });
          safePushEvent(events, {
            type: 'heal_resolved',
            actorUid: casterUid,
            targetUid: safeUnitUid(recipient),
            amount: healed,
            resultingHp,
          });
        }
        break;
      }

      case 'apply_status': {
        const statusId = safeProp(eff, 'statusId');
        if (!isValidStatusId(statusId)) {
          break;
        }
        const effTarget = safeProp(eff, 'target');
        const statusSideKey: 'self' | 'enemy' =
          effTarget === 'self' || effTarget === 'ally_all' ? 'self' : 'enemy';
        const hasLivingRecipient =
          effTarget === 'self'
            ? safeFiniteNumber(safeProp(caster, 'hp'), 0) > 0
            : effTarget === 'ally_all'
              ? allies.some((a) => isLivingUnit(a))
              : effTarget === 'enemy_all'
                ? opponents.some((o) => isLivingUnit(o))
                : safeTargetIndices.some((oppIdx) => isLivingUnit(opponents[oppIdx]));
        if (!hasLivingRecipient) {
          break;
        }
        const relicStatusBonus = safeConsumeRelicStatusBonus(
          statusBonusByStatusId,
          statusBonusEntriesByStatusId,
          statusSideKey,
          statusId,
          triggeredOnceKeys,
        );
        const baseEffStacks = safeFiniteNumber(safeProp(eff, 'stacks'), 1);
        const stacks = clampInt(baseEffStacks + relicStatusBonus, 1, 99);
        if (effTarget === 'self') {
          if (safeFiniteNumber(safeProp(caster, 'hp'), 0) > 0) {
            updateCaster(
              applyStatusWithEvent(caster, statusId, stacks, events, weaknessAttemptedUids),
            );
          }
        } else if (effTarget === 'ally_all') {
          for (let i = 0; i < allies.length; i += 1) {
            const ally = allies[i];
            if (isLivingUnit(ally)) {
              allies[i] = applyStatusWithEvent(
                ally,
                statusId,
                stacks,
                events,
                weaknessAttemptedUids,
              );
            }
          }
        } else if (effTarget === 'enemy_all') {
          for (let i = 0; i < opponents.length; i += 1) {
            const opp = opponents[i];
            if (isLivingUnit(opp)) {
              opponents[i] = applyStatusWithEvent(
                opp,
                statusId,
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
                statusId,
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
        const statusId = safeProp(eff, 'statusId');
        const effFrom = safeProp(eff, 'from');
        if (!isValidStatusId(statusId) || (effFrom !== 'self' && effFrom !== 'target')) {
          break;
        }
        const rawPowerPerStack = safeProp(eff, 'powerPerStack');
        const powerPerStack = clampInt(
          typeof rawPowerPerStack === 'number' ? rawPowerPerStack : 1,
          1,
          10000,
        );
        const rawBonus = safeProp(eff, 'bonusEffect');
        const bonus =
          rawBonus === 'shield' || rawBonus === 'weakness' || rawBonus === 'damage'
            ? rawBonus
            : 'damage';
        const consumeAll = safeProp(eff, 'consumeAll') === true;
        // Snapshot front-line liveness & pre-wave rows once per wave so simultaneous AoE mitigation is order-independent.
        const useCastRowSnapshot = casterSide === 'enemy';
        const waveHasLivingFront = useCastRowSnapshot
          ? castHasLivingFront
          : opponents.some((u) => isLivingUnit(u) && safeUnitRow(u) === 'front');
        const waveTargetRows = new Map<number, BattleRow>();
        for (const idx of safeTargetIndices) {
          const u = opponents[idx];
          if (u != null && typeof u === 'object') {
            waveTargetRows.set(
              idx,
              (useCastRowSnapshot ? castTargetRows.get(idx) : undefined) ?? safeUnitRow(u),
            );
          }
        }
        if (effFrom === 'self') {
          const stacks = safeGetStatusStacks(caster, statusId);
          if (stacks <= 0) {
            break;
          }
          if (
            bonus !== 'shield' &&
            !safeTargetIndices.some((idx) => isLivingUnit(opponents[idx]))
          ) {
            break;
          }
          const remaining = consumeAll ? 0 : Math.max(0, stacks - 1);
          updateCaster(safeSetStatusStacks(caster, statusId, remaining));
          consumedByDetonate.push({
            from: 'self',
            statusId,
            consumed: stacks - remaining,
          });
          const totalPower = clampInt(stacks * powerPerStack, 1, MAX_SAFE_EFFECT_VALUE);
          if (bonus === 'shield') {
            const casterNow = getCaster();
            if (isLivingUnit(casterNow)) {
              const scaledShield = scaleSupportAmount(casterNow, totalPower);
              const rawCurShield = safeProp(casterNow, 'shield');
              updateCaster(
                safePatchUnit(casterNow, {
                  shield: addSafeShield(
                    typeof rawCurShield === 'number' ? rawCurShield : 0,
                    scaledShield,
                  ),
                }),
              );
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
                      casterSide === 'player'
                        ? safeConsumeRelicStatusBonus(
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
          const rawOppHp = opp != null && typeof opp === 'object' ? safeProp(opp, 'hp') : undefined;
          if (
            opp == null ||
            typeof opp !== 'object' ||
            typeof rawOppHp !== 'number' ||
            !Number.isFinite(rawOppHp) ||
            (rawOppHp <= 0 && !(bonus === 'shield' && initiallyLivingOpponents.has(oppIdx)))
          ) {
            continue;
          }
          const stacks = safeGetStatusStacks(opp, statusId);
          if (stacks <= 0) {
            continue;
          }
          const remaining = consumeAll ? 0 : Math.max(0, stacks - 1);
          opponents[oppIdx] = safeSetStatusStacks(opp, statusId, remaining);
          consumedByDetonate.push({
            from: 'target',
            targetIndex: oppIdx,
            statusId,
            consumed: stacks - remaining,
          });
          const totalPower = clampInt(stacks * powerPerStack, 1, MAX_SAFE_EFFECT_VALUE);
          if (bonus === 'shield') {
            const casterNow = getCaster();
            if (isLivingUnit(casterNow)) {
              const scaledShield = scaleSupportAmount(casterNow, totalPower);
              const rawCurShield = safeProp(casterNow, 'shield');
              updateCaster(
                safePatchUnit(casterNow, {
                  shield: addSafeShield(
                    typeof rawCurShield === 'number' ? rawCurShield : 0,
                    scaledShield,
                  ),
                }),
              );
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
                    casterSide === 'player'
                      ? safeConsumeRelicStatusBonus(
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
        const rawAmt = safeProp(eff, 'amount');
        const gain = clampInt(typeof rawAmt === 'number' ? rawAmt : 1, 1, 10);
        const recipientIndices =
          p.skillTarget === 'ally_all'
            ? allies.reduce<number[]>((acc, u, idx) => {
                if (isLivingUnit(u)) acc.push(idx);
                return acc;
              }, [])
            : [safeCasterIndex];
        for (const idx of recipientIndices) {
          const recipient = allies[idx];
          if (isLivingUnit(recipient) && safeGetStatusStacks(recipient, STATUS_CHARGE_LOCK) === 0) {
            const rawMaxCharge = safeProp(recipient, 'maxCharge');
            const rawCharge = safeProp(recipient, 'charge');
            const safeMaxCharge = clampInt(
              typeof rawMaxCharge === 'number' ? rawMaxCharge : 0,
              0,
              MAX_SAFE_EFFECT_VALUE,
            );
            const safeCharge = clampInt(
              typeof rawCharge === 'number' ? rawCharge : 0,
              0,
              MAX_SAFE_EFFECT_VALUE,
            );
            allies[idx] = safePatchUnit(recipient, {
              charge: Math.min(safeMaxCharge, safeCharge + gain),
            });
          }
        }
        break;
      }

      case 'strip_shield': {
        const defenderSide: 'player' | 'enemy' = casterSide === 'player' ? 'enemy' : 'player';
        const rawEffPower = safeProp(eff, 'power');
        for (const oppIdx of safeTargetIndices) {
          const stripCaster = getCaster();
          if (!isLivingUnit(stripCaster)) {
            break;
          }
          const opp = opponents[oppIdx];
          if (!isLivingUnit(opp)) {
            continue;
          }
          const rawOppShield = safeProp(opp, 'shield');
          const currentShield = normalizeShield(typeof rawOppShield === 'number' ? rawOppShield : 0);
          if (currentShield <= 0) {
            continue;
          }
          if (
            rawEffPower !== undefined &&
            !(typeof rawEffPower === 'number' && Number.isFinite(rawEffPower) && rawEffPower > 0)
          ) {
            continue;
          }
          const nextShield =
            rawEffPower !== undefined
              ? Math.max(0, currentShield - scaleSupportAmount(stripCaster, rawEffPower))
              : 0;
          const stripped = currentShield - nextShield;
          if (stripped <= 0) {
            continue;
          }
          const oppUid = safeUnitUid(opp);
          recordHitTargetUid(oppUid);
          let updatedOpp: CreatureInstance = safePatchUnit(opp, { shield: nextShield });
          if (nextShield === 0) {
            safePushEvent(events, { type: 'shield_broken', targetUid: oppUid });
            if (defenderSide === 'enemy') {
              enemyShieldBroken = true;
              if (oppUid.length > 0) {
                safeSetAdd(brokenEnemyUids, oppUid);
              }
              if (breakEnemyWeaknessBonus > 0 && isLivingUnit(updatedOpp)) {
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
                p.deferPlayerPostFaintCascade &&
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
        const rawDelta = safeProp(eff, 'delta');
        if (typeof rawDelta !== 'number' || !Number.isFinite(rawDelta)) {
          break;
        }
        const reduction = clampInt(Math.abs(rawDelta), 0, 1000);
        if (reduction <= 0) {
          break;
        }
        const calmIndices =
          p.skillTarget === 'self' || p.skillTarget === 'ally_all'
            ? opponents.reduce<number[]>((acc, u, idx) => {
                if (isLivingUnit(u)) acc.push(idx);
                return acc;
              }, [])
            : [...safeTargetIndices];
        for (const oppIdx of calmIndices) {
          const opp = opponents[oppIdx];
          if (isLivingUnit(opp)) {
            const rawHostility = safeProp(opp, 'hostility');
            opponents[oppIdx] =
              casterSide === 'player'
                ? safeApplyEnemyHostilityDelta(opp, -reduction, hostilityReliefByUid)
                : safePatchUnit(opp, {
                    hostility: Math.max(
                      0,
                      clampInt(
                        typeof rawHostility === 'number' ? rawHostility : 0,
                        0,
                        MAX_SAFE_EFFECT_VALUE,
                      ) - reduction,
                    ),
                  });
          }
        }
        break;
      }
    }
  }

  return {
    partyMembers: casterSide === 'player' ? allies : opponents,
    enemies: casterSide === 'player' ? opponents : allies,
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
  if (!safeIsArray(consumedByDetonate) || !isValidStatusId(statusId)) {
    return 0;
  }
  let total = 0;
  forEachBoundedArrayItem(consumedByDetonate, MAX_BOUNDED_EFFECTS, (entry) => {
    if (entry == null || typeof entry !== 'object') {
      return;
    }
    if (safeProp(entry, 'from') !== from || safeProp(entry, 'statusId') !== statusId) {
      return;
    }
    if (
      from === 'target' &&
      targetIndex !== undefined &&
      safeProp(entry, 'targetIndex') !== targetIndex
    ) {
      return;
    }
    const consumed = safeProp(entry, 'consumed');
    if (typeof consumed === 'number' && Number.isFinite(consumed) && consumed > 0) {
      total += Math.floor(consumed);
    }
  });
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
  const rawParty = safeProp(params, 'partyMembers');
  const rawEnemies = safeProp(params, 'enemies');
  const safePartyMembers = safeIsArray(rawParty)
    ? (rawParty as readonly CreatureInstance[])
    : [];
  const safeEnemies = safeIsArray(rawEnemies)
    ? (rawEnemies as readonly CreatureInstance[])
    : [];
  const safeEnemyShieldBroken = Boolean(safeProp(params, 'enemyShieldBroken'));
  const safeDamageDealt = safeFiniteNumber(safeProp(params, 'damageDealt'), 0);
  const safeDamageTaken = safeFiniteNumber(safeProp(params, 'damageTaken'), 0);
  const safeCreaturesLost = safeFiniteNumber(safeProp(params, 'creaturesLost'), 0);
  const sourceSide = safeProp(params, 'sourceSide');

  const noDischargeResult = (): EchoDischargeResult => ({
    partyMembers: safePartyMembers,
    enemies: safeEnemies,
    enemyShieldBroken: safeEnemyShieldBroken,
    damageDealt: safeDamageDealt,
    damageTaken: safeDamageTaken,
    creaturesLost: safeCreaturesLost,
    activeFainted: false,
    brokenTargetIndices: [],
    discharged: false,
  });

  if (sourceSide !== 'player' && sourceSide !== 'enemy') {
    return noDischargeResult();
  }

  const alliesView = sourceSide === 'player' ? safePartyMembers : safeEnemies;
  const opponentsView = sourceSide === 'player' ? safeEnemies : safePartyMembers;
  const alliesLen = boundedArrayLen(alliesView, MAX_UNIT_SLOTS);
  const opponentsLen = boundedArrayLen(opponentsView, MAX_UNIT_SLOTS);
  const rawSourceIndex = safeProp(params, 'sourceIndex');
  const safeSourceIndex =
    typeof rawSourceIndex === 'number' &&
    Number.isInteger(rawSourceIndex) &&
    rawSourceIndex >= 0 &&
    rawSourceIndex < alliesLen
      ? rawSourceIndex
      : -1;
  const source = safeSourceIndex >= 0 ? safeOwnIndex(alliesView, safeSourceIndex) : undefined;
  if (!isLivingUnit(source)) {
    return noDischargeResult();
  }

  const pending = safeGetStatusStacks(source, STATUS_PENDING_ECHO);
  if (pending <= 0) {
    return noDischargeResult();
  }

  // Single-read activeIndex once to eliminate TOCTOU double-reads.
  const rawActiveIndex = safeProp(params, 'activeIndex');
  const safeActiveIndex =
    typeof rawActiveIndex === 'number' && Number.isInteger(rawActiveIndex) ? rawActiveIndex : -1;

  let targetIdx = -1;
  if (sourceSide === 'player') {
    for (let i = 0; i < opponentsLen; i += 1) {
      if (isLivingUnit(safeOwnIndex(opponentsView, i))) {
        targetIdx = i;
        break;
      }
    }
  } else if (safeActiveIndex >= 0 && safeActiveIndex < opponentsLen) {
    targetIdx = safeActiveIndex;
  }

  const target = targetIdx >= 0 ? safeOwnIndex(opponentsView, targetIdx) : undefined;
  if (!isLivingUnit(target)) {
    return noDischargeResult();
  }

  // Defer array copies and pending_echo consumption until a valid living target is confirmed.
  const allies = copyBoundedArray(alliesView, MAX_UNIT_SLOTS);
  const opponents = copyBoundedArray(opponentsView, MAX_UNIT_SLOTS);
  allies[safeSourceIndex] = safeSetStatusStacks(source, STATUS_PENDING_ECHO, 0);

  const events = resolveWritableEventArray(safeProp(params, 'events'));
  const brokenEnemyUids = resolveStringSet(safeProp(params, 'brokenEnemyUids'));
  const weaknessAttemptedUids = resolveStringSet(safeProp(params, 'weaknessAttemptedUids'));
  const weaknessAttemptedTargetUids =
    sourceSide === 'player'
      ? resolveStringSet(safeProp(params, 'weaknessAttemptedTargetUids'))
      : undefined;
  const echoDamageBp = safeOptionalFiniteNumber(safeProp(params, 'echoDamageBp'));
  const defenseBp = safeOptionalFiniteNumber(safeProp(params, 'defenseBp'));
  const bossHpFloor = snapshotBossHpFloor(safeProp(params, 'bossHpFloor'));
  const breakEnemyWeaknessStacks = clampInt(
    safeFiniteNumber(safeProp(params, 'breakWeaknessEnemyStacks'), 0),
    0,
    5,
    0,
  );
  const breakSelfWeaknessStacks = clampInt(
    safeFiniteNumber(safeProp(params, 'breakWeaknessSelfStacks'), 0),
    0,
    5,
    0,
  );

  const defenderSide: 'player' | 'enemy' = sourceSide === 'player' ? 'enemy' : 'player';
  let effectivePending = pending;
  if (sourceSide === 'player' && echoDamageBp !== undefined && echoDamageBp !== BP_UNIT) {
    const safeEchoBp = clampInt(echoDamageBp, 2500, 30000, BP_UNIT);
    effectivePending = Math.max(1, Math.floor((effectivePending * safeEchoBp + 5000) / BP_UNIT));
  }
  if (defenderSide === 'player' && defenseBp !== undefined && defenseBp !== BP_UNIT) {
    const safeDefBp = clampInt(defenseBp, 2500, 30000, BP_UNIT);
    effectivePending = Math.max(1, Math.floor((effectivePending * safeDefBp + 5000) / BP_UNIT));
  }
  const dmg = applyRawDamageToUnit(target, effectivePending, false, bossHpFloor);
  let updatedTarget = dmg.updatedTarget;

  let enemyShieldBroken = safeEnemyShieldBroken;
  let damageDealt = safeDamageDealt;
  let damageTaken = safeDamageTaken;
  let creaturesLost = safeCreaturesLost;
  let activeFainted = false;
  const brokenTargetIndices: number[] = [];

  if (sourceSide === 'player') {
    damageDealt += dmg.hpDamage;
  } else {
    damageTaken += dmg.hpDamage;
  }

  const sourceUid = safeUnitUid(source);
  const targetUid = safeUnitUid(target);
  safePushEvent(events, {
    type: 'attack_resolved',
    actorUid: sourceUid,
    targetUid,
    skillId: 'echo_discharge',
    damage: dmg.hpDamage,
    relation: 'neutral',
    isCrit: false,
    blockedByShield: dmg.blockedByShield,
  });

  if (dmg.shieldBroken) {
    brokenTargetIndices.push(targetIdx);
    safePushEvent(events, { type: 'shield_broken', targetUid });
    if (defenderSide === 'enemy') {
      enemyShieldBroken = true;
      if (targetUid.length > 0) {
        safeSetAdd(brokenEnemyUids, targetUid);
      }
      if (breakEnemyWeaknessStacks > 0 && !dmg.fainted && isLivingUnit(updatedTarget)) {
        updatedTarget = applyStatusWithEvent(
          updatedTarget,
          STATUS_WEAKNESS,
          breakEnemyWeaknessStacks,
          events,
          weaknessAttemptedUids,
          weaknessAttemptedTargetUids,
        );
      }
      const srcAfter = allies[safeSourceIndex];
      if (breakSelfWeaknessStacks > 0 && isLivingUnit(srcAfter)) {
        allies[safeSourceIndex] = applyStatusWithEvent(
          srcAfter,
          STATUS_WEAKNESS,
          breakSelfWeaknessStacks,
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
      if (targetIdx === safeActiveIndex) {
        activeFainted = true;
      }
    }
    safePushEvent(events, { type: 'unit_fainted', uid: targetUid, side: defenderSide });
  }

  return {
    partyMembers: sourceSide === 'player' ? allies : opponents,
    enemies: sourceSide === 'player' ? opponents : allies,
    enemyShieldBroken,
    damageDealt,
    damageTaken,
    creaturesLost,
    activeFainted,
    brokenTargetIndices,
    discharged: true,
  };
}

const MAX_UNIT_SLOTS = 256;
const MAX_BOUNDED_EFFECTS = 256;
const MAX_BOUNDED_STATUSES = 256;
const MAX_BOUNDED_TARGETS = 256;
const MAX_BOUNDED_ONCE_ITEMS = 256;
const MAX_CANONICAL_INDEX = 4294967294;

export function safeIsArray(value: unknown): value is readonly unknown[] {
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
}

export function safeProp<T = unknown>(obj: unknown, key: PropertyKey): T | undefined {
  if (obj == null || (typeof obj !== 'object' && typeof obj !== 'function')) {
    return undefined;
  }
  try {
    return (obj as Record<PropertyKey, T>)[key];
  } catch {
    return undefined;
  }
}

export function safeHasOwn(obj: unknown, key: PropertyKey): boolean {
  if (obj == null || (typeof obj !== 'object' && typeof obj !== 'function')) {
    return false;
  }
  try {
    return Object.prototype.hasOwnProperty.call(obj, key);
  } catch {
    return false;
  }
}

function safeOwnIndex<T>(arr: readonly T[], idx: number): T | undefined {
  if (!safeHasOwn(arr, idx)) {
    return undefined;
  }
  return safeProp<T>(arr, idx);
}

function parseCanonicalIndex(key: string): number {
  const len = key.length;
  if (len === 0 || len > 10) {
    return -1;
  }
  if (len > 1 && key.charCodeAt(0) === 48) {
    return -1;
  }
  let value = 0;
  for (let i = 0; i < len; i += 1) {
    const code = key.charCodeAt(i);
    if (code < 48 || code > 57) {
      return -1;
    }
    value = value * 10 + (code - 48);
  }
  return value <= MAX_CANONICAL_INDEX ? value : -1;
}

export function forEachBoundedArrayItem(
  arr: unknown,
  cap: number,
  visitor: (item: unknown, index: number) => boolean | void,
): void {
  if (!safeIsArray(arr)) {
    return;
  }
  const rawLen = safeProp(arr, 'length');
  if (typeof rawLen !== 'number' || !Number.isInteger(rawLen) || rawLen <= 0) {
    return;
  }
  if (rawLen <= cap) {
    for (let i = 0; i < rawLen; i += 1) {
      if (!safeHasOwn(arr, i)) {
        continue;
      }
      if (visitor(safeProp(arr, i), i) === false) {
        return;
      }
    }
    return;
  }
  // Dense oversized array fast path: avoid enumerating all keys on 200k+ dense arrays.
  if (safeHasOwn(arr, 0) && safeHasOwn(arr, cap - 1)) {
    for (let i = 0; i < cap; i += 1) {
      if (!safeHasOwn(arr, i)) {
        continue;
      }
      if (visitor(safeProp(arr, i), i) === false) {
        return;
      }
    }
    return;
  }
  // Sparse oversized array fallback: enumerate own canonical array indices up to cap.
  let visited = 0;
  try {
    for (const key in arr) {
      if (!safeHasOwn(arr, key)) {
        continue;
      }
      const idx = parseCanonicalIndex(key);
      if (idx < 0 || idx >= rawLen) {
        continue;
      }
      if (visitor(safeProp(arr, idx), idx) === false) {
        return;
      }
      visited += 1;
      if (visited >= cap) {
        return;
      }
    }
  } catch {
    // Fail closed on hostile Proxy traps
  }
}

function boundedArrayLen(arr: readonly unknown[], cap: number): number {
  const rawLen = safeProp(arr, 'length');
  if (typeof rawLen !== 'number' || !Number.isInteger(rawLen) || rawLen <= 0) {
    return 0;
  }
  return rawLen > cap ? cap : rawLen;
}

function copyBoundedArray<T>(arr: readonly T[], cap: number): T[] {
  const len = boundedArrayLen(arr, cap);
  const out = new Array<T>(len);
  for (let i = 0; i < len; i += 1) {
    out[i] = safeOwnIndex(arr, i) as T;
  }
  return out;
}

function replaceArrayBounded<T>(target: T[], source: readonly T[], cap: number): void {
  const copied = copyBoundedArray(source, cap);
  target.length = 0;
  for (let i = 0; i < copied.length; i += 1) {
    target.push(copied[i]!);
  }
}

export function isUnsafeRecordKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

export function isValidStatusId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !isUnsafeRecordKey(value);
}

export function isLivingUnit(unit: CreatureInstance | null | undefined): unit is CreatureInstance {
  if (unit == null || typeof unit !== 'object') {
    return false;
  }
  const hp = safeProp(unit, 'hp');
  return typeof hp === 'number' && Number.isFinite(hp) && hp > 0;
}

export function clampLivingUnitHp(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  const floored = Math.floor(value);
  if (floored <= 0) {
    return 1;
  }
  return floored > MAX_SAFE_EFFECT_VALUE ? MAX_SAFE_EFFECT_VALUE : floored;
}

function safeUnitUid(unit: CreatureInstance): string {
  const uid = safeProp(unit, 'uid');
  return typeof uid === 'string' ? uid : '';
}

function safeUnitRow(unit: CreatureInstance): BattleRow {
  return safeProp(unit, 'row') === 'back' ? 'back' : 'front';
}

export function safeFiniteNumber(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value === 0 ? 0 : value;
  }
  return fallback === 0 ? 0 : fallback;
}

function safeOptionalFiniteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value === 0 ? 0 : value;
  }
  return undefined;
}

function normalizeTargetIndices(raw: unknown): readonly number[] {
  if (!safeIsArray(raw)) {
    return [];
  }
  const out: number[] = [];
  forEachBoundedArrayItem(raw, MAX_BOUNDED_TARGETS, (idx) => {
    if (typeof idx === 'number' && Number.isInteger(idx) && idx >= 0 && idx < MAX_UNIT_SLOTS) {
      out.push(idx);
    }
  });
  return out;
}

export function resolveStringSet(value: unknown): Set<string> | undefined {
  if (value == null || typeof value !== 'object') {
    return undefined;
  }
  try {
    Set.prototype.has.call(value, '');
    if (
      (value as Set<string>).has !== Set.prototype.has ||
      (value as Set<string>).add !== Set.prototype.add
    ) {
      return undefined;
    }
    return value as Set<string>;
  } catch {
    return undefined;
  }
}

export function safeSetHas(set: Set<string> | undefined, value: string): boolean {
  if (set === undefined || typeof value !== 'string') {
    return false;
  }
  try {
    return Set.prototype.has.call(set, value);
  } catch {
    return false;
  }
}

export function safeSetAdd(set: Set<string> | undefined, value: string): void {
  if (set === undefined || typeof value !== 'string') {
    return;
  }
  try {
    Set.prototype.add.call(set, value);
  } catch {
    // Fail closed on corrupted/revoked Set
  }
}

export function resolveStringNumberMap(value: unknown): Map<string, number> | undefined {
  if (value == null || typeof value !== 'object') {
    return undefined;
  }
  try {
    Map.prototype.get.call(value, '');
    if (
      (value as Map<string, number>).get !== Map.prototype.get ||
      (value as Map<string, number>).set !== Map.prototype.set
    ) {
      return undefined;
    }
    return value as Map<string, number>;
  } catch {
    return undefined;
  }
}

function safeMapIncrement(map: Map<string, number>, key: string): void {
  try {
    const prev = safeFiniteNumber(Map.prototype.get.call(map, key), 0);
    Map.prototype.set.call(map, key, prev + 1);
  } catch {
    // Fail closed on corrupted/revoked Map
  }
}

export function resolveWritableEventArray(raw: unknown): SimEvent[] {
  if (!safeIsArray(raw)) {
    return [];
  }
  try {
    if (!Object.isExtensible(raw)) {
      return [];
    }
    const lenDesc = Object.getOwnPropertyDescriptor(raw, 'length');
    if (lenDesc !== undefined && lenDesc.writable === false) {
      return [];
    }
    return raw as SimEvent[];
  } catch {
    return [];
  }
}

export function safePushEvent(events: SimEvent[], event: SimEvent): void {
  if (!safeIsArray(events)) {
    return;
  }
  try {
    if (Object.isExtensible(events)) {
      Array.prototype.push.call(events, event);
    }
  } catch {
    // Fail closed if events was frozen mid-execution or is a hostile Proxy
  }
}

function resolvePlainRecord<T>(value: unknown): Readonly<Record<string, T>> | undefined {
  if (value == null || typeof value !== 'object' || safeIsArray(value)) {
    return undefined;
  }
  return value as Readonly<Record<string, T>>;
}

function filterStringArray(raw: unknown): readonly string[] | undefined {
  if (!safeIsArray(raw)) {
    return undefined;
  }
  const out: string[] = [];
  forEachBoundedArrayItem(raw, MAX_BOUNDED_ONCE_ITEMS, (item) => {
    if (typeof item === 'string' && item.length > 0) {
      out.push(item);
    }
  });
  return out.length > 0 ? out : undefined;
}

function filterOnceEntries(raw: unknown): readonly RelicDamageOnceEntry[] | undefined {
  if (!safeIsArray(raw)) {
    return undefined;
  }
  const out: RelicDamageOnceEntry[] = [];
  forEachBoundedArrayItem(raw, MAX_BOUNDED_ONCE_ITEMS, (entry) => {
    if (entry == null || typeof entry !== 'object') {
      return;
    }
    const key = safeProp(entry, 'key');
    const deltaBp = safeProp(entry, 'deltaBp');
    if (typeof key === 'string' && key.length > 0 && typeof deltaBp === 'number' && Number.isFinite(deltaBp)) {
      out.push({ key, deltaBp });
    }
  });
  return out.length > 0 ? out : undefined;
}

function snapshotUnitStatuses(unit: CreatureInstance): Array<{ readonly id: string; readonly stacks: number; readonly duration: number }> {
  const rawStatuses = safeProp(unit, 'statuses');
  if (!safeIsArray(rawStatuses)) {
    return [];
  }
  const out: Array<{ readonly id: string; readonly stacks: number; readonly duration: number }> = [];
  forEachBoundedArrayItem(rawStatuses, MAX_BOUNDED_STATUSES, (st) => {
    if (st == null || typeof st !== 'object') {
      return;
    }
    const id = safeProp(st, 'id');
    if (!isValidStatusId(id)) {
      return;
    }
    const stacks = safeProp(st, 'stacks');
    if (typeof stacks !== 'number' || !Number.isFinite(stacks) || Math.floor(stacks) <= 0) {
      return;
    }
    const rawDuration = safeProp(st, 'duration');
    const duration =
      typeof rawDuration === 'number' && Number.isFinite(rawDuration) && rawDuration > 0
        ? Math.min(99, Math.floor(rawDuration))
        : 0;
    const cap = id === STATUS_PENDING_ECHO ? MAX_SAFE_EFFECT_VALUE : 99;
    const floored = Math.floor(stacks);
    out.push({
      id,
      stacks: floored > cap ? cap : floored,
      duration,
    });
  });
  return out;
}

export function safeGetStatusStacks(
  unit: CreatureInstance | null | undefined,
  statusId: string,
): number {
  if (unit == null || typeof unit !== 'object' || !isValidStatusId(statusId)) {
    return 0;
  }
  if (statusId === STATUS_WEAKNESS) {
    const rawWeakness = safeProp(unit, 'weakness');
    return clampInt(typeof rawWeakness === 'number' ? rawWeakness : 0, 0, 5, 0);
  }
  const rawStatuses = safeProp(unit, 'statuses');
  if (!safeIsArray(rawStatuses)) {
    return 0;
  }
  const cap = statusId === STATUS_PENDING_ECHO ? MAX_SAFE_EFFECT_VALUE : 99;
  let total = 0;
  forEachBoundedArrayItem(rawStatuses, MAX_BOUNDED_STATUSES, (st) => {
    if (st == null || typeof st !== 'object') {
      return;
    }
    if (safeProp(st, 'id') !== statusId) {
      return;
    }
    const stacks = safeProp(st, 'stacks');
    if (typeof stacks === 'number' && Number.isFinite(stacks) && stacks > 0) {
      const floored = Math.floor(stacks);
      total = Math.min(cap, total + (floored > cap ? cap : floored));
    }
  });
  return total;
}

export function safeSetStatusStacks(
  unit: CreatureInstance,
  statusId: string,
  nextStacks: number,
  duration = 0,
): CreatureInstance {
  if (unit == null || typeof unit !== 'object' || !isValidStatusId(statusId)) {
    return unit;
  }
  try {
    if (statusId === STATUS_WEAKNESS) {
      return setStatusStacks(unit, statusId, nextStacks, duration);
    }
    const cleanStatuses = snapshotUnitStatuses(unit);
    return setStatusStacks({ ...unit, statuses: cleanStatuses }, statusId, nextStacks, duration);
  } catch {
    return unit;
  }
}

export function safeAddStatusStacks(
  unit: CreatureInstance,
  statusId: string,
  delta: number,
  duration = 0,
): { readonly updatedUnit: CreatureInstance; readonly addedStacks: number; readonly totalStacks: number } {
  if (unit == null || typeof unit !== 'object' || !isValidStatusId(statusId)) {
    return { updatedUnit: unit, addedStacks: 0, totalStacks: 0 };
  }
  const cap =
    statusId === STATUS_WEAKNESS
      ? 5
      : statusId === STATUS_PENDING_ECHO
        ? MAX_SAFE_EFFECT_VALUE
        : 99;
  const safeDelta = clampInt(delta, 0, cap, 0);
  if (statusId === STATUS_WEAKNESS) {
    const rawWeakness = safeProp(unit, 'weakness');
    const current = clampInt(typeof rawWeakness === 'number' ? rawWeakness : 0, 0, 5, 0);
    if (safeDelta <= 0) {
      return { updatedUnit: unit, addedStacks: 0, totalStacks: current };
    }
    const nextTotal = Math.min(5, current + safeDelta);
    const added = nextTotal - current;
    if (added <= 0) {
      return { updatedUnit: unit, addedStacks: 0, totalStacks: current };
    }
    try {
      return {
        updatedUnit: setStatusStacks(unit, STATUS_WEAKNESS, nextTotal, duration),
        addedStacks: added,
        totalStacks: nextTotal,
      };
    } catch {
      return { updatedUnit: unit, addedStacks: 0, totalStacks: current };
    }
  }
  const cleanStatuses = snapshotUnitStatuses(unit);
  let current = 0;
  for (let i = 0; i < cleanStatuses.length; i += 1) {
    const st = cleanStatuses[i]!;
    if (st.id === statusId) {
      current = Math.min(cap, current + st.stacks);
    }
  }
  if (safeDelta <= 0) {
    return { updatedUnit: unit, addedStacks: 0, totalStacks: current };
  }
  const nextTotal = Math.min(cap, current + safeDelta);
  const added = nextTotal - current;
  if (added <= 0) {
    return { updatedUnit: unit, addedStacks: 0, totalStacks: current };
  }
  try {
    return {
      updatedUnit: setStatusStacks(
        { ...unit, statuses: cleanStatuses },
        statusId,
        nextTotal,
        duration,
      ),
      addedStacks: added,
      totalStacks: nextTotal,
    };
  } catch {
    return { updatedUnit: unit, addedStacks: 0, totalStacks: current };
  }
}

export function snapshotBossHpFloor(raw: unknown): BossHpFloor | undefined {
  if (raw == null || typeof raw !== 'object') {
    return undefined;
  }
  const uid = safeProp(raw, 'uid');
  const minHp = safeProp(raw, 'minHp');
  if (typeof uid !== 'string' || typeof minHp !== 'number' || !Number.isFinite(minHp)) {
    return undefined;
  }
  return { uid, minHp: clampInt(minHp, 0, MAX_SAFE_EFFECT_VALUE, 0) };
}

function safeConsumeRelicStatusBonus(
  rawStatusBonusByStatusId: Readonly<Record<string, number>> | undefined,
  rawStatusBonusEntriesByStatusId:
    | Readonly<Record<string, readonly RelicStatusBonusEntry[]>>
    | undefined,
  side: 'self' | 'enemy',
  statusId: string,
  triggeredOnceKeys: Set<string> | undefined,
): number {
  if (!isValidStatusId(statusId)) {
    return 0;
  }
  const scopedKey = `${side}:${statusId}`;
  let cleanEntriesMap: Record<string, readonly RelicStatusBonusEntry[]> | undefined;
  if (
    rawStatusBonusEntriesByStatusId !== undefined &&
    safeHasOwn(rawStatusBonusEntriesByStatusId, scopedKey)
  ) {
    const rawEntries = safeProp(rawStatusBonusEntriesByStatusId, scopedKey);
    if (safeIsArray(rawEntries)) {
      const sanitized: RelicStatusBonusEntry[] = [];
      forEachBoundedArrayItem(rawEntries, MAX_BOUNDED_ONCE_ITEMS, (entry) => {
        if (entry == null || typeof entry !== 'object') {
          return;
        }
        const rawStacks = safeProp(entry, 'stacks');
        if (typeof rawStacks !== 'number' || !Number.isFinite(rawStacks) || rawStacks <= 0) {
          return;
        }
        const rawOnceKey = safeProp(entry, 'onceKey');
        if (rawOnceKey !== undefined && typeof rawOnceKey !== 'string') {
          return;
        }
        sanitized.push(
          rawOnceKey !== undefined
            ? { stacks: Math.floor(rawStacks), onceKey: rawOnceKey }
            : { stacks: Math.floor(rawStacks) },
        );
      });
      if (sanitized.length > 0) {
        cleanEntriesMap = Object.create(null) as Record<string, readonly RelicStatusBonusEntry[]>;
        cleanEntriesMap[scopedKey] = sanitized;
      }
    }
  }

  let cleanFlatMap: Record<string, number> | undefined;
  if (cleanEntriesMap === undefined && rawStatusBonusByStatusId !== undefined) {
    const rawVal = safeHasOwn(rawStatusBonusByStatusId, scopedKey)
      ? safeProp(rawStatusBonusByStatusId, scopedKey)
      : safeHasOwn(rawStatusBonusByStatusId, statusId)
        ? safeProp(rawStatusBonusByStatusId, statusId)
        : undefined;
    if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
      cleanFlatMap = Object.create(null) as Record<string, number>;
      cleanFlatMap[scopedKey] = rawVal;
    }
  }

  if (cleanEntriesMap === undefined && cleanFlatMap === undefined) {
    return 0;
  }
  return consumeRelicStatusBonus(cleanFlatMap, cleanEntriesMap, side, statusId, triggeredOnceKeys);
}

interface StructuredSkillParamsSnapshot {
  readonly casterSide: 'player' | 'enemy' | undefined;
  readonly safePartyMembers: readonly CreatureInstance[];
  readonly safeEnemies: readonly CreatureInstance[];
  readonly safeCasterIndex: number;
  readonly activeIndex: number;
  readonly skillId: string;
  readonly skillElement: Element;
  readonly skillClan: Clan | undefined;
  readonly skillTarget: SkillTarget;
  readonly rowTarget: 'front' | 'back' | undefined;
  readonly safeTargetIndices: readonly number[];
  readonly effects: readonly SimSkillEffect[];
  readonly enemyShieldBroken: boolean;
  readonly enemyAdvantageHits: number;
  readonly damageDealt: number;
  readonly damageTaken: number;
  readonly creaturesLost: number;
  readonly events: SimEvent[];
  readonly offenseBp: number | undefined;
  readonly permanentOffenseBp: number | undefined;
  readonly permanentOffenseDeltaBp: number | undefined;
  readonly detonateOffenseBp: number | undefined;
  readonly permanentDetonateOffenseBp: number | undefined;
  readonly permanentDetonateOffenseDeltaBp: number | undefined;
  readonly defenseBp: number | undefined;
  readonly echoRatioDeltaBp: number;
  readonly statusBonusByStatusId: Readonly<Record<string, number>> | undefined;
  readonly statusBonusEntriesByStatusId:
    | Readonly<Record<string, readonly RelicStatusBonusEntry[]>>
    | undefined;
  readonly directDamageOnceKeys: readonly string[] | undefined;
  readonly detonateDamageOnceKeys: readonly string[] | undefined;
  readonly directDamageOnceEntries: readonly RelicDamageOnceEntry[] | undefined;
  readonly detonateDamageOnceEntries: readonly RelicDamageOnceEntry[] | undefined;
  readonly echoRatioOnceKeys: readonly string[] | undefined;
  readonly triggeredOnceKeys: Set<string> | undefined;
  readonly brokenEnemyUids: Set<string> | undefined;
  readonly enemyAdvantageHitsByUid: Map<string, number> | undefined;
  readonly hostilityReliefByUid: Map<string, number> | undefined;
  readonly weaknessAttemptedUids: Set<string> | undefined;
  readonly weaknessAttemptedTargetUids: Set<string> | undefined;
  readonly breakEnemyWeaknessBonus: number;
  readonly breakSelfWeaknessBonus: number;
  readonly bossHpFloor: BossHpFloor | undefined;
  readonly onImmediateBreakOrHit:
    | ((input: ImmediateCascadeInput) => ImmediateCascadeSnapshot)
    | undefined;
  readonly deferPlayerPostFaintCascade: boolean;
}

function snapshotStructuredSkillParams(
  params: StructuredSkillParams,
): StructuredSkillParamsSnapshot | undefined {
  if (params == null || typeof params !== 'object') {
    return undefined;
  }
  const rawParty = safeProp(params, 'partyMembers');
  const rawEnemies = safeProp(params, 'enemies');
  const safePartyMembers = safeIsArray(rawParty)
    ? (rawParty as readonly CreatureInstance[])
    : [];
  const safeEnemies = safeIsArray(rawEnemies)
    ? (rawEnemies as readonly CreatureInstance[])
    : [];
  const rawSide = safeProp(params, 'casterSide');
  const casterSide = rawSide === 'player' || rawSide === 'enemy' ? rawSide : undefined;
  const rawCasterIndex = safeProp(params, 'casterIndex');
  const rawActiveIndex = safeProp(params, 'activeIndex');
  const rawSkillId = safeProp(params, 'skillId');
  const rawRowTarget = safeProp(params, 'rowTarget');
  const rawEffects = safeProp(params, 'effects');
  const effects: SimSkillEffect[] = [];
  forEachBoundedArrayItem(rawEffects, MAX_BOUNDED_EFFECTS, (item) => {
    if (item != null && typeof item === 'object') {
      effects.push(item as SimSkillEffect);
    }
  });
  const rawCallback = safeProp(params, 'onImmediateBreakOrHit');
  return {
    casterSide,
    safePartyMembers,
    safeEnemies,
    safeCasterIndex:
      typeof rawCasterIndex === 'number' && Number.isInteger(rawCasterIndex) ? rawCasterIndex : -1,
    activeIndex:
      typeof rawActiveIndex === 'number' && Number.isInteger(rawActiveIndex) ? rawActiveIndex : -1,
    skillId: typeof rawSkillId === 'string' ? rawSkillId : '',
    skillElement: safeProp(params, 'skillElement') as Element,
    skillClan: safeProp(params, 'skillClan') as Clan | undefined,
    skillTarget: safeProp(params, 'skillTarget') as SkillTarget,
    rowTarget: rawRowTarget === 'front' || rawRowTarget === 'back' ? rawRowTarget : undefined,
    safeTargetIndices: normalizeTargetIndices(safeProp(params, 'targetIndices')),
    effects,
    enemyShieldBroken: Boolean(safeProp(params, 'enemyShieldBroken')),
    enemyAdvantageHits: safeFiniteNumber(safeProp(params, 'enemyAdvantageHits'), 0),
    damageDealt: safeFiniteNumber(safeProp(params, 'damageDealt'), 0),
    damageTaken: safeFiniteNumber(safeProp(params, 'damageTaken'), 0),
    creaturesLost: safeFiniteNumber(safeProp(params, 'creaturesLost'), 0),
    events: resolveWritableEventArray(safeProp(params, 'events')),
    offenseBp: safeOptionalFiniteNumber(safeProp(params, 'offenseBp')),
    permanentOffenseBp: safeOptionalFiniteNumber(safeProp(params, 'permanentOffenseBp')),
    permanentOffenseDeltaBp: safeOptionalFiniteNumber(safeProp(params, 'permanentOffenseDeltaBp')),
    detonateOffenseBp: safeOptionalFiniteNumber(safeProp(params, 'detonateOffenseBp')),
    permanentDetonateOffenseBp: safeOptionalFiniteNumber(
      safeProp(params, 'permanentDetonateOffenseBp'),
    ),
    permanentDetonateOffenseDeltaBp: safeOptionalFiniteNumber(
      safeProp(params, 'permanentDetonateOffenseDeltaBp'),
    ),
    defenseBp: safeOptionalFiniteNumber(safeProp(params, 'defenseBp')),
    echoRatioDeltaBp: safeFiniteNumber(safeProp(params, 'echoRatioDeltaBp'), 0),
    statusBonusByStatusId: resolvePlainRecord<number>(safeProp(params, 'statusBonusByStatusId')),
    statusBonusEntriesByStatusId: resolvePlainRecord<readonly RelicStatusBonusEntry[]>(
      safeProp(params, 'statusBonusEntriesByStatusId'),
    ),
    directDamageOnceKeys: filterStringArray(safeProp(params, 'directDamageOnceKeys')),
    detonateDamageOnceKeys: filterStringArray(safeProp(params, 'detonateDamageOnceKeys')),
    directDamageOnceEntries: filterOnceEntries(safeProp(params, 'directDamageOnceEntries')),
    detonateDamageOnceEntries: filterOnceEntries(safeProp(params, 'detonateDamageOnceEntries')),
    echoRatioOnceKeys: filterStringArray(safeProp(params, 'echoRatioOnceKeys')),
    triggeredOnceKeys: resolveStringSet(safeProp(params, 'triggeredOnceKeys')),
    brokenEnemyUids: resolveStringSet(safeProp(params, 'brokenEnemyUids')),
    enemyAdvantageHitsByUid: resolveStringNumberMap(safeProp(params, 'enemyAdvantageHitsByUid')),
    hostilityReliefByUid: resolveStringNumberMap(safeProp(params, 'hostilityReliefByUid')),
    weaknessAttemptedUids: resolveStringSet(safeProp(params, 'weaknessAttemptedUids')),
    weaknessAttemptedTargetUids: resolveStringSet(safeProp(params, 'weaknessAttemptedTargetUids')),
    breakEnemyWeaknessBonus: clampInt(
      safeFiniteNumber(safeProp(params, 'breakWeaknessEnemyStacks'), 0),
      0,
      5,
    ),
    breakSelfWeaknessBonus: clampInt(
      safeFiniteNumber(safeProp(params, 'breakWeaknessSelfStacks'), 0),
      0,
      5,
    ),
    bossHpFloor: snapshotBossHpFloor(safeProp(params, 'bossHpFloor')),
    onImmediateBreakOrHit:
      typeof rawCallback === 'function'
        ? (rawCallback as (input: ImmediateCascadeInput) => ImmediateCascadeSnapshot)
        : undefined,
    deferPlayerPostFaintCascade: safeProp(params, 'deferPlayerPostFaintCascade') === true,
  };
}

function createEmptyStructuredSkillResult(
  partyMembers: readonly CreatureInstance[] = [],
  enemies: readonly CreatureInstance[] = [],
  snap?: StructuredSkillParamsSnapshot,
): StructuredSkillResult {
  return {
    partyMembers,
    enemies,
    enemyShieldBroken: snap !== undefined ? snap.enemyShieldBroken : false,
    enemyAdvantageHits: snap !== undefined ? snap.enemyAdvantageHits : 0,
    damageDealt: snap !== undefined ? snap.damageDealt : 0,
    damageTaken: snap !== undefined ? snap.damageTaken : 0,
    creaturesLost: snap !== undefined ? snap.creaturesLost : 0,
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

export function safePatchUnit(
  unit: CreatureInstance,
  patch: Partial<CreatureInstance>,
): CreatureInstance {
  try {
    return { ...unit, ...patch };
  } catch {
    return unit;
  }
}

function safeApplyEnemyHostilityDelta(
  enemy: CreatureInstance,
  delta: number,
  reliefByUid?: Map<string, number>,
): CreatureInstance {
  try {
    return applyEnemyHostilityDelta(enemy, delta, reliefByUid, MAX_SAFE_ENEMY_HOSTILITY);
  } catch {
    return enemy;
  }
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
  const rawShield = safeProp(target, 'shield');
  const rawHp = safeProp(target, 'hp');
  const targetUid = safeProp(target, 'uid');
  const safeShield = normalizeShield(typeof rawShield === 'number' ? rawShield : 0);
  const safeHp = clampLivingUnitHp(rawHp);
  const blockedByShield = pierceShield ? 0 : Math.min(safeShield, safeDmg);
  const nextShield = safeShield - blockedByShield;
  const minHp =
    bossHpFloor !== undefined && targetUid === bossHpFloor.uid && safeHp > 0
      ? Math.min(safeHp, clampInt(bossHpFloor.minHp, 0, MAX_SAFE_EFFECT_VALUE))
      : 0;
  const maxHpDamage = Math.max(0, safeHp - minHp);
  const hpDamage = Math.min(maxHpDamage, safeDmg - blockedByShield);
  const nextHp = safeHp - hpDamage;
  return {
    updatedTarget: safePatchUnit(target, { shield: nextShield, hp: nextHp }),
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
    !isValidStatusId(statusId) ||
    typeof stacks !== 'number' ||
    !Number.isFinite(stacks) ||
    Math.floor(stacks) <= 0
  ) {
    return unit;
  }
  const uid = safeUnitUid(unit);
  if (statusId === STATUS_WEAKNESS && uid.length > 0) {
    safeSetAdd(weaknessAttemptedUids, uid);
    safeSetAdd(weaknessAttemptedTargetUids, uid);
  }
  const mutation = safeAddStatusStacks(unit, statusId, stacks);
  if (mutation.addedStacks <= 0) {
    return unit;
  }
  if (statusId === STATUS_WEAKNESS) {
    safePushEvent(events, {
      type: 'weakness_applied',
      targetUid: uid,
      stacks: mutation.addedStacks,
      totalWeakness: mutation.totalStacks,
    });
  } else {
    safePushEvent(events, {
      type: 'status_applied',
      targetUid: uid,
      statusId,
      stacks: mutation.addedStacks,
    });
  }
  return mutation.updatedUnit;
}
