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
      if (opp != null && Number.isFinite(opp.hp) && opp.hp > 0) {
        all.push(i);
      }
    }
    return all;
  }
  if (explicitTargetIndex !== undefined && Number.isInteger(explicitTargetIndex)) {
    const explicit = opponents[explicitTargetIndex];
    if (explicit != null && Number.isFinite(explicit.hp) && explicit.hp > 0) {
      return [explicitTargetIndex];
    }
  }
  if (rowTarget === 'back') {
    const backIdx = opponents.findIndex(
      (opp) => opp != null && Number.isFinite(opp.hp) && opp.hp > 0 && opp.row === 'back',
    );
    if (backIdx !== -1) {
      return [backIdx];
    }
  } else if (rowTarget === 'front') {
    const frontIdx = opponents.findIndex(
      (opp) => opp != null && Number.isFinite(opp.hp) && opp.hp > 0 && opp.row === 'front',
    );
    if (frontIdx !== -1) {
      return [frontIdx];
    }
  }
  const firstLiving = opponents.findIndex(
    (opp) => opp != null && Number.isFinite(opp.hp) && opp.hp > 0,
  );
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
    bossHpFloor !== undefined && target.uid === bossHpFloor.uid && safeHp > 0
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
  if (!Number.isFinite(unit.hp) || unit.hp <= 0 || !Number.isFinite(stacks) || Math.floor(stacks) <= 0) {
    return unit;
  }
  if (statusId === STATUS_WEAKNESS) {
    weaknessAttemptedUids?.add(unit.uid);
    weaknessAttemptedTargetUids?.add(unit.uid);
  }
  const mutation = addStatusStacks(unit, statusId, stacks);
  if (mutation.addedStacks <= 0) {
    return unit;
  }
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
      : defenders.some((u) => u != null && Number.isFinite(u.hp) && u.hp > 0 && u.row === 'front');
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
  const allies = [...(params.casterSide === 'player' ? params.partyMembers : params.enemies)];
  const opponents = [...(params.casterSide === 'player' ? params.enemies : params.partyMembers)];
  const initiallyLivingOpponents = new Set<number>();
  const castTargetRows = new Map<number, BattleRow>();
  let castHasLivingFront = false;
  for (let i = 0; i < opponents.length; i += 1) {
    const opp = opponents[i];
    if (opp != null && Number.isFinite(opp.hp) && opp.hp > 0) {
      initiallyLivingOpponents.add(i);
      castTargetRows.set(i, opp.row);
      if (opp.row === 'front') {
        castHasLivingFront = true;
      }
    }
  }
  let currentActiveIndex = params.activeIndex;
  let enemyShieldBroken = params.enemyShieldBroken;
  let enemyAdvantageHits = params.enemyAdvantageHits;
  let damageDealt = params.damageDealt;
  let damageTaken = params.damageTaken;
  let creaturesLost = params.creaturesLost;
  let activeFainted = false;
  const brokenTargetIndices: number[] = [];
  const damagedTargetIndices: number[] = [];
  const hitTargetUids: string[] = [];
  const consumedByDetonate: DetonateConsumption[] = [];
  const events = params.events;
  const enemyWeaknessAttemptedTargetUids =
    params.casterSide === 'player' ? params.weaknessAttemptedTargetUids : undefined;
  const breakEnemyWeaknessBonus = clampInt(params.breakWeaknessEnemyStacks ?? 0, 0, 5);
  const breakSelfWeaknessBonus = clampInt(params.breakWeaknessSelfStacks ?? 0, 0, 5);

  const recordHitTargetUid = (uid: string): void => {
    if (!hitTargetUids.includes(uid)) {
      hitTargetUids.push(uid);
    }
  };

  const getCaster = (): CreatureInstance | undefined => allies[params.casterIndex];
  const updateCaster = (next: CreatureInstance): void => {
    allies[params.casterIndex] = next;
  };

  const applyImmediateCascade = (
    immediateBroken: readonly number[],
    immediateDamaged: readonly number[],
  ): void => {
    if (
      params.onImmediateBreakOrHit === undefined ||
      (immediateBroken.length === 0 && immediateDamaged.length === 0)
    ) {
      return;
    }
    const next = params.onImmediateBreakOrHit({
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
    const nextAllies = params.casterSide === 'player' ? next.partyMembers : next.enemies;
    const nextOpponents = params.casterSide === 'player' ? next.enemies : next.partyMembers;
    allies.splice(0, allies.length, ...nextAllies);
    opponents.splice(0, opponents.length, ...nextOpponents);
    if (next.activeIndex !== undefined) {
      currentActiveIndex = next.activeIndex;
      activeFainted = next.activeFainted;
    } else {
      activeFainted = activeFainted || next.activeFainted;
    }
    enemyShieldBroken = next.enemyShieldBroken;
    enemyAdvantageHits = next.enemyAdvantageHits;
    damageDealt = next.damageDealt;
    damageTaken = next.damageTaken;
    creaturesLost = next.creaturesLost;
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
    if (
      caster == null ||
      !Number.isFinite(caster.hp) ||
      caster.hp <= 0 ||
      target == null ||
      !Number.isFinite(target.hp) ||
      target.hp <= 0
    ) {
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
    const hitOnceKeys = isDetonate ? params.detonateDamageOnceKeys : params.directDamageOnceKeys;
    const hitOnceEntries = isDetonate
      ? params.detonateDamageOnceEntries
      : params.directDamageOnceEntries;
    const alreadyClaimedByOwnCast = isDetonate ? ownDetonateDamageClaimed : ownDirectDamageClaimed;
    let activeOffenseBp: number | undefined;
    if (alreadyClaimedByOwnCast) {
      activeOffenseBp = isDetonate
        ? (claimedDetonateOffenseBp ?? params.detonateOffenseBp)
        : (claimedDirectOffenseBp ?? params.offenseBp);
    } else if (
      hitOnceEntries !== undefined &&
      hitOnceEntries.length > 0 &&
      params.triggeredOnceKeys !== undefined
    ) {
      const anyPriorConsumed = hitOnceEntries.some((entry) =>
        params.triggeredOnceKeys!.has(entry.key),
      );
      if (!anyPriorConsumed) {
        activeOffenseBp = isDetonate ? params.detonateOffenseBp : params.offenseBp;
        markOnceKeysConsumed(
          hitOnceEntries.map((entry) => entry.key),
          params.triggeredOnceKeys,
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
          params.triggeredOnceKeys,
        );
        activeOffenseBp = live.offenseBp;
        if (live.unconsumedKeys.length > 0) {
          markOnceKeysConsumed(live.unconsumedKeys, params.triggeredOnceKeys);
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
        params.triggeredOnceKeys !== undefined &&
        hitOnceKeys.some((k) => params.triggeredOnceKeys!.has(k));
      activeOffenseBp = isDetonate
        ? consumedByPriorCascade
          ? (params.permanentDetonateOffenseBp ?? params.detonateOffenseBp)
          : params.detonateOffenseBp
        : consumedByPriorCascade
          ? (params.permanentOffenseBp ?? params.offenseBp)
          : params.offenseBp;
      if (!consumedByPriorCascade && hitOnceKeys !== undefined && hitOnceKeys.length > 0) {
        markOnceKeysConsumed(hitOnceKeys, params.triggeredOnceKeys);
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
        params.brokenEnemyUids?.add(target.uid);
      }
      if (params.onImmediateBreakOrHit === undefined) {
        brokenTargetIndices.push(oppIdx);
      }
      events.push({ type: 'shield_broken', targetUid: target.uid });
      if (defenderSide === 'enemy' && breakSelfWeaknessBonus > 0) {
        const casterNow = getCaster();
        if (casterNow != null && Number.isFinite(casterNow.hp) && casterNow.hp > 0) {
          updateCaster(
            applyStatusWithEvent(
              casterNow,
              STATUS_WEAKNESS,
              breakSelfWeaknessBonus,
              events,
              params.weaknessAttemptedUids,
            ),
          );
        }
      }
    }

    if (defenderSide === 'enemy' && calc.relation === 'advantage') {
      enemyAdvantageHits += 1;
      if (params.enemyAdvantageHitsByUid !== undefined) {
        params.enemyAdvantageHitsByUid.set(
          target.uid,
          (params.enemyAdvantageHitsByUid.get(target.uid) ?? 0) + 1,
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
          params.weaknessAttemptedUids,
          enemyWeaknessAttemptedTargetUids,
        );
      }
    }

    const survivedWithHpDamage = dmg.hpDamage > 0 && updatedTarget.hp > 0;
    if (survivedWithHpDamage && params.onImmediateBreakOrHit === undefined) {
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
    if (params.onImmediateBreakOrHit !== undefined) {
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
    if (caster == null || !Number.isFinite(caster.hp) || caster.hp <= 0) {
      break;
    }

    switch (eff.kind) {
      case 'damage': {
        const hits = clampInt(eff.hits ?? 1, 1, 10);
        const basePower = clampInt(eff.power, 1, 1000000);
        const pierceShield = eff.pierceShield === true;
        const livingTargetIndices = params.targetIndices.filter((idx) => {
          const u = opponents[idx];
          return u != null && Number.isFinite(u.hp) && u.hp > 0;
        });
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
          : opponents.some(
              (u) => u != null && Number.isFinite(u.hp) && u.hp > 0 && u.row === 'front',
            );
        const waveTargetRows = new Map<number, BattleRow>();
        for (const idx of livingTargetIndices) {
          const u = opponents[idx];
          if (u != null) {
            waveTargetRows.set(
              idx,
              (useCastRowSnapshot ? castTargetRows.get(idx) : undefined) ?? u.row,
            );
          }
        }

        for (const oppIdx of livingTargetIndices) {
          const outerCaster = getCaster();
          if (outerCaster == null || !Number.isFinite(outerCaster.hp) || outerCaster.hp <= 0) {
            break;
          }
          const preWaveRow = waveTargetRows.get(oppIdx);
          let totalDealt = 0;
          for (let h = 0; h < hits; h += 1) {
            const innerCaster = getCaster();
            const currentOpp = opponents[oppIdx];
            if (
              innerCaster == null ||
              !Number.isFinite(innerCaster.hp) ||
              innerCaster.hp <= 0 ||
              currentOpp == null ||
              !Number.isFinite(currentOpp.hp) ||
              currentOpp.hp <= 0
            ) {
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
            if (casterNow != null && Number.isFinite(casterNow.hp) && casterNow.hp > 0) {
              const gain = computePendingEchoGain(totalDealt, echoRatioBp, targetDivisor);
              if (gain > 0) {
                if (baseEchoRatioBp > 0) {
                  markOnceKeysConsumed(params.echoRatioOnceKeys, params.triggeredOnceKeys);
                }
                const updatedCaster = addStatusStacks(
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
        const amount = scaleSupportAmount(caster, eff.power);
        if (params.skillTarget === 'ally_all') {
          for (let i = 0; i < allies.length; i += 1) {
            const ally = allies[i];
            if (ally != null && Number.isFinite(ally.hp) && ally.hp > 0) {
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
                if (u != null && Number.isFinite(u.hp) && u.hp > 0) acc.push(idx);
                return acc;
              }, [])
            : [params.casterIndex];
        for (const idx of recipientIndices) {
          const recipient = allies[idx];
          if (
            recipient == null ||
            !Number.isFinite(recipient.hp) ||
            !Number.isFinite(recipient.maxHp) ||
            recipient.hp <= 0 ||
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
        const statusSideKey: 'self' | 'enemy' =
          eff.target === 'self' || eff.target === 'ally_all' ? 'self' : 'enemy';
        const hasLivingRecipient =
          eff.target === 'self'
            ? caster.hp > 0
            : eff.target === 'ally_all'
              ? allies.some((a) => a != null && Number.isFinite(a.hp) && a.hp > 0)
              : eff.target === 'enemy_all'
                ? opponents.some((o) => o != null && Number.isFinite(o.hp) && o.hp > 0)
                : params.targetIndices.some((oppIdx) => {
                    const o = opponents[oppIdx];
                    return o != null && Number.isFinite(o.hp) && o.hp > 0;
                  });
        if (!hasLivingRecipient) {
          break;
        }
        const relicStatusBonus = consumeRelicStatusBonus(
          params.statusBonusByStatusId,
          params.statusBonusEntriesByStatusId,
          statusSideKey,
          eff.statusId,
          params.triggeredOnceKeys,
        );
        const stacks = clampInt(eff.stacks + relicStatusBonus, 1, 99);
        if (eff.target === 'self') {
          if (caster.hp > 0) {
            updateCaster(
              applyStatusWithEvent(caster, eff.statusId, stacks, events, params.weaknessAttemptedUids),
            );
          }
        } else if (eff.target === 'ally_all') {
          for (let i = 0; i < allies.length; i += 1) {
            const ally = allies[i];
            if (ally != null && Number.isFinite(ally.hp) && ally.hp > 0) {
              allies[i] = applyStatusWithEvent(
                ally,
                eff.statusId,
                stacks,
                events,
                params.weaknessAttemptedUids,
              );
            }
          }
        } else if (eff.target === 'enemy_all') {
          for (let i = 0; i < opponents.length; i += 1) {
            const opp = opponents[i];
            if (opp != null && Number.isFinite(opp.hp) && opp.hp > 0) {
              opponents[i] = applyStatusWithEvent(
                opp,
                eff.statusId,
                stacks,
                events,
                params.weaknessAttemptedUids,
                enemyWeaknessAttemptedTargetUids,
              );
            }
          }
        } else {
          for (const oppIdx of params.targetIndices) {
            const opp = opponents[oppIdx];
            if (opp != null && Number.isFinite(opp.hp) && opp.hp > 0) {
              opponents[oppIdx] = applyStatusWithEvent(
                opp,
                eff.statusId,
                stacks,
                events,
                params.weaknessAttemptedUids,
                enemyWeaknessAttemptedTargetUids,
              );
            }
          }
        }
        break;
      }

      case 'detonate_status': {
        const powerPerStack = clampInt(eff.powerPerStack, 1, 10000);
        const bonus = eff.bonusEffect ?? 'damage';
        // Snapshot front-line liveness & pre-wave rows once per wave so simultaneous AoE mitigation is order-independent.
        const useCastRowSnapshot = params.casterSide === 'enemy';
        const waveHasLivingFront = useCastRowSnapshot
          ? castHasLivingFront
          : opponents.some(
              (u) => u != null && Number.isFinite(u.hp) && u.hp > 0 && u.row === 'front',
            );
        const waveTargetRows = new Map<number, BattleRow>();
        for (const idx of params.targetIndices) {
          const u = opponents[idx];
          if (u != null) {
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
            !params.targetIndices.some((idx) => {
              const opp = opponents[idx];
              return opp != null && Number.isFinite(opp.hp) && opp.hp > 0;
            })
          ) {
            break;
          }
          const remaining = eff.consumeAll ? 0 : Math.max(0, stacks - 1);
          updateCaster(setStatusStacks(caster, eff.statusId, remaining));
          consumedByDetonate.push({
            from: 'self',
            statusId: eff.statusId,
            consumed: stacks - remaining,
          });
          const totalPower = clampInt(stacks * powerPerStack, 1, MAX_SAFE_EFFECT_VALUE);
          if (bonus === 'shield') {
            const casterNow = getCaster();
            if (casterNow != null && Number.isFinite(casterNow.hp) && casterNow.hp > 0) {
              const scaledShield = scaleSupportAmount(casterNow, totalPower);
              updateCaster({ ...casterNow, shield: addSafeShield(casterNow.shield, scaledShield) });
            }
          } else {
            let selfDetonateWaveWeakBonus: number | undefined;
            for (const oppIdx of params.targetIndices) {
              const detCaster = getCaster();
              if (detCaster == null || !Number.isFinite(detCaster.hp) || detCaster.hp <= 0) {
                break;
              }
              const opp = opponents[oppIdx];
              if (opp == null || !Number.isFinite(opp.hp) || opp.hp <= 0) {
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
                if (oppAfter != null && Number.isFinite(oppAfter.hp) && oppAfter.hp > 0) {
                  if (selfDetonateWaveWeakBonus === undefined) {
                    selfDetonateWaveWeakBonus =
                      params.casterSide === 'player'
                        ? consumeRelicStatusBonus(
                            params.statusBonusByStatusId,
                            params.statusBonusEntriesByStatusId,
                            'enemy',
                            STATUS_WEAKNESS,
                            params.triggeredOnceKeys,
                          )
                        : 0;
                  }
                  opponents[oppIdx] = applyStatusWithEvent(
                    oppAfter,
                    STATUS_WEAKNESS,
                    clampInt(clampInt(stacks, 1, 3) + selfDetonateWaveWeakBonus, 1, 5),
                    events,
                    params.weaknessAttemptedUids,
                    enemyWeaknessAttemptedTargetUids,
                  );
                }
              }
            }
          }
          break;
        }

        let targetDetonateWaveWeakBonus: number | undefined;
        for (const oppIdx of params.targetIndices) {
          const detCaster = getCaster();
          if (detCaster == null || !Number.isFinite(detCaster.hp) || detCaster.hp <= 0) {
            break;
          }
          const opp = opponents[oppIdx];
          // For bonus === 'shield' (e.g. seal_aegis), allow harvesting stacks only if the target was alive
          // when this skill cast began (KO'd by an earlier effect in the same cast), never pre-fainted corpses.
          if (
            opp == null ||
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
          opponents[oppIdx] = setStatusStacks(opp, eff.statusId, remaining);
          consumedByDetonate.push({
            from: 'target',
            targetIndex: oppIdx,
            statusId: eff.statusId,
            consumed: stacks - remaining,
          });
          const totalPower = clampInt(stacks * powerPerStack, 1, MAX_SAFE_EFFECT_VALUE);
          if (bonus === 'shield') {
            const casterNow = getCaster();
            if (casterNow != null && Number.isFinite(casterNow.hp) && casterNow.hp > 0) {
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
              if (oppAfter != null && Number.isFinite(oppAfter.hp) && oppAfter.hp > 0) {
                if (targetDetonateWaveWeakBonus === undefined) {
                  targetDetonateWaveWeakBonus =
                    params.casterSide === 'player'
                      ? consumeRelicStatusBonus(
                          params.statusBonusByStatusId,
                          params.statusBonusEntriesByStatusId,
                          'enemy',
                          STATUS_WEAKNESS,
                          params.triggeredOnceKeys,
                        )
                      : 0;
                }
                opponents[oppIdx] = applyStatusWithEvent(
                  oppAfter,
                  STATUS_WEAKNESS,
                  clampInt(clampInt(stacks, 1, 3) + targetDetonateWaveWeakBonus, 1, 5),
                  events,
                  params.weaknessAttemptedUids,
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
                if (u != null && Number.isFinite(u.hp) && u.hp > 0) acc.push(idx);
                return acc;
              }, [])
            : [params.casterIndex];
        for (const idx of recipientIndices) {
          const recipient = allies[idx];
          if (
            recipient != null &&
            Number.isFinite(recipient.hp) &&
            recipient.hp > 0 &&
            getStatusStacks(recipient, STATUS_CHARGE_LOCK) === 0
          ) {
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
        for (const oppIdx of params.targetIndices) {
          const stripCaster = getCaster();
          if (stripCaster == null || !Number.isFinite(stripCaster.hp) || stripCaster.hp <= 0) {
            break;
          }
          const opp = opponents[oppIdx];
          if (opp == null || !Number.isFinite(opp.hp) || opp.hp <= 0) {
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
              params.brokenEnemyUids?.add(opp.uid);
              if (breakEnemyWeaknessBonus > 0 && updatedOpp.hp > 0) {
                updatedOpp = applyStatusWithEvent(
                  updatedOpp,
                  STATUS_WEAKNESS,
                  breakEnemyWeaknessBonus,
                  events,
                  params.weaknessAttemptedUids,
                  enemyWeaknessAttemptedTargetUids,
                );
              }
              if (breakSelfWeaknessBonus > 0) {
                const casterNow = getCaster();
                if (casterNow != null && Number.isFinite(casterNow.hp) && casterNow.hp > 0) {
                  updateCaster(
                    applyStatusWithEvent(
                      casterNow,
                      STATUS_WEAKNESS,
                      breakSelfWeaknessBonus,
                      events,
                      params.weaknessAttemptedUids,
                    ),
                  );
                }
              }
            }
            opponents[oppIdx] = updatedOpp;
            if (params.onImmediateBreakOrHit !== undefined) {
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
                if (u != null && Number.isFinite(u.hp) && u.hp > 0) acc.push(idx);
                return acc;
              }, [])
            : [...params.targetIndices];
        for (const oppIdx of calmIndices) {
          const opp = opponents[oppIdx];
          if (opp != null && Number.isFinite(opp.hp) && opp.hp > 0) {
            opponents[oppIdx] =
              params.casterSide === 'player'
                ? applyEnemyHostilityDelta(
                    opp,
                    -reduction,
                    params.hostilityReliefByUid,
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
  let total = 0;
  for (const entry of consumedByDetonate) {
    if (entry.from !== from || entry.statusId !== statusId) {
      continue;
    }
    if (from === 'target' && targetIndex !== undefined && entry.targetIndex !== targetIndex) {
      continue;
    }
    total += entry.consumed;
  }
  return total;
}

/**
 * Discharges stored `pending_echo` damage onto the first living opponent (shield first, then HP).
 * Triggered when an echo unit switches out or at end of turn.
 */
export function dischargePendingEcho(params: EchoDischargeParams): EchoDischargeResult {
  const allies = [...(params.sourceSide === 'player' ? params.partyMembers : params.enemies)];
  const opponents = [...(params.sourceSide === 'player' ? params.enemies : params.partyMembers)];
  const source = allies[params.sourceIndex];
  if (source == null || !Number.isFinite(source.hp) || source.hp <= 0) {
    return {
      partyMembers: params.partyMembers,
      enemies: params.enemies,
      enemyShieldBroken: params.enemyShieldBroken,
      damageDealt: params.damageDealt,
      damageTaken: params.damageTaken,
      creaturesLost: params.creaturesLost,
      activeFainted: false,
      brokenTargetIndices: [],
      discharged: false,
    };
  }

  const pending = getStatusStacks(source, STATUS_PENDING_ECHO);
  if (pending <= 0) {
    return {
      partyMembers: params.partyMembers,
      enemies: params.enemies,
      enemyShieldBroken: params.enemyShieldBroken,
      damageDealt: params.damageDealt,
      damageTaken: params.damageTaken,
      creaturesLost: params.creaturesLost,
      activeFainted: false,
      brokenTargetIndices: [],
      discharged: false,
    };
  }

  allies[params.sourceIndex] = setStatusStacks(source, STATUS_PENDING_ECHO, 0);

  const targetIdx =
    params.sourceSide === 'player'
      ? opponents.findIndex((u) => u != null && Number.isFinite(u.hp) && u.hp > 0)
      : params.activeIndex;
  const target = targetIdx >= 0 ? opponents[targetIdx] : undefined;
  if (target == null || !Number.isFinite(target.hp) || target.hp <= 0) {
    return {
      partyMembers: params.sourceSide === 'player' ? allies : opponents,
      enemies: params.sourceSide === 'player' ? opponents : allies,
      enemyShieldBroken: params.enemyShieldBroken,
      damageDealt: params.damageDealt,
      damageTaken: params.damageTaken,
      creaturesLost: params.creaturesLost,
      activeFainted: false,
      brokenTargetIndices: [],
      discharged: false,
    };
  }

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

  let enemyShieldBroken = params.enemyShieldBroken;
  let damageDealt = params.damageDealt;
  let damageTaken = params.damageTaken;
  let creaturesLost = params.creaturesLost;
  let activeFainted = false;
  const brokenTargetIndices: number[] = [];

  if (params.sourceSide === 'player') {
    damageDealt += dmg.hpDamage;
  } else {
    damageTaken += dmg.hpDamage;
  }

  params.events.push({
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
    params.events.push({ type: 'shield_broken', targetUid: target.uid });
    if (defenderSide === 'enemy') {
      enemyShieldBroken = true;
      params.brokenEnemyUids?.add(target.uid);
      const enemyWeakBonus = clampInt(params.breakWeaknessEnemyStacks ?? 0, 0, 5, 0);
      if (enemyWeakBonus > 0 && !dmg.fainted && updatedTarget.hp > 0) {
        updatedTarget = applyStatusWithEvent(
          updatedTarget,
          STATUS_WEAKNESS,
          enemyWeakBonus,
          params.events,
          params.weaknessAttemptedUids,
          params.sourceSide === 'player' ? params.weaknessAttemptedTargetUids : undefined,
        );
      }
      const selfWeakBonus = clampInt(params.breakWeaknessSelfStacks ?? 0, 0, 5, 0);
      const srcAfter = allies[params.sourceIndex];
      if (selfWeakBonus > 0 && srcAfter != null && Number.isFinite(srcAfter.hp) && srcAfter.hp > 0) {
        allies[params.sourceIndex] = applyStatusWithEvent(
          srcAfter,
          STATUS_WEAKNESS,
          selfWeakBonus,
          params.events,
          params.weaknessAttemptedUids,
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
    params.events.push({ type: 'unit_fainted', uid: target.uid, side: defenderSide });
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
