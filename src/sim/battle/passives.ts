import type {
  ContentPack,
  CreatureInstance,
  RelicInstance,
  SimEvent,
  SkillCost,
  SkillDef,
} from '../types';
import {
  countDetonatedStacksForCost,
  executeStructuredSkillEffects,
  resolveRowTargetIndices,
  type BossHpFloor,
} from './effects';
import {
  computeRelicCombatProfile,
  resolveAttackerRelicModifiers,
} from './relics';
import {
  STATUS_CHARGE_LOCK,
  STATUS_EMBER,
  getStatusStacks,
  setStatusStacks,
} from './statuses';

export type PassiveTriggerKind = 'on_enter' | 'on_hit' | 'on_turn_end' | 'on_break';

export const MAX_PASSIVE_DEPTH = 2;

export interface PassiveExecutionState {
  readonly partyMembers: readonly CreatureInstance[];
  readonly activeIndex: number;
  readonly enemies: readonly CreatureInstance[];
  readonly enemyShieldBroken: boolean;
  readonly enemyAdvantageHits: number;
  readonly damageDealt: number;
  readonly damageTaken: number;
  readonly creaturesLost: number;
  readonly activeFainted: boolean;
  readonly events: SimEvent[];
  readonly onHitTriggeredUids: Set<string>;
  readonly relics?: readonly RelicInstance[];
  readonly battleTurn?: number;
  readonly triggeredOnceKeys?: Set<string>;
  readonly brokenEnemyUids?: Set<string>;
  readonly enemyAdvantageHitsByUid?: Map<string, number>;
  readonly hostilityReliefByUid?: Map<string, number>;
  readonly weaknessAttemptedUids?: Set<string>;
  readonly weaknessAttemptedTargetUids?: Set<string>;
  readonly bossHpFloor?: BossHpFloor;
  readonly relicSynergyMode?: boolean;
}

export interface TriggerPassiveParams {
  readonly state: PassiveExecutionState;
  readonly ownerSide: 'player' | 'enemy';
  readonly ownerIndex: number;
  readonly trigger: PassiveTriggerKind;
  readonly primaryOpponentIndex?: number;
  readonly depth: number;
  readonly content?: ContentPack;
}

export interface HitAndBreakCascadeParams {
  readonly state: PassiveExecutionState;
  readonly attackerSide: 'player' | 'enemy';
  readonly attackerIndex: number;
  readonly brokenTargetIndices: readonly number[];
  readonly damagedTargetIndices: readonly number[];
  readonly depth: number;
  readonly content?: ContentPack;
}

function clampNonNegInt(value: number | undefined, max: number): number {
  if (value == null || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  const floored = Math.floor(value);
  return floored > max ? max : floored;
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

function resolveStringSet(value: unknown): Set<string> | undefined {
  return value != null &&
    typeof value === 'object' &&
    typeof (value as Set<string>).has === 'function' &&
    typeof (value as Set<string>).add === 'function'
    ? (value as Set<string>)
    : undefined;
}

function resolveStringNumberMap(value: unknown): Map<string, number> | undefined {
  return value != null &&
    typeof value === 'object' &&
    typeof (value as Map<string, number>).get === 'function' &&
    typeof (value as Map<string, number>).set === 'function'
    ? (value as Map<string, number>)
    : undefined;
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

function hasLivingUnit(units: readonly CreatureInstance[] | null | undefined): boolean {
  if (!Array.isArray(units)) {
    return false;
  }
  for (let i = 0; i < units.length; i += 1) {
    if (isLivingUnit(units[i])) {
      return true;
    }
  }
  return false;
}

function computePassiveHpCost(unit: CreatureInstance, cost: SkillCost): number {
  if (
    cost == null ||
    typeof cost !== 'object' ||
    cost.type !== 'hp_pct' ||
    !Number.isFinite(unit.maxHp) ||
    unit.maxHp <= 0
  ) {
    return 0;
  }
  const bp = clampNonNegInt(cost.amount, 10000);
  if (bp <= 0) {
    return 0;
  }
  return Math.max(1, Math.floor((Math.floor(unit.maxHp) * bp) / 10000));
}

function isPassiveAffordable(
  owner: CreatureInstance,
  skillDef: SkillDef,
  primaryOpponent: CreatureInstance | undefined,
): boolean {
  const cost = skillDef.cost;
  if (cost == null || typeof cost !== 'object' || cost.type === 'none') {
    return true;
  }
  if (cost.type === 'charge') {
    return Number.isFinite(owner.charge) && owner.charge >= clampNonNegInt(cost.amount, 100);
  }
  if (cost.type === 'hp_pct') {
    const hpCost = computePassiveHpCost(owner, cost);
    return hpCost === 0 || (Number.isFinite(owner.hp) && owner.hp > hpCost);
  }
  if (cost.type === 'stacks') {
    if (typeof cost.statusId === 'string' && cost.statusId.length > 0 && cost.from !== undefined) {
      const holder = cost.from === 'self' ? owner : primaryOpponent;
      return (
        isLivingUnit(holder) &&
        getStatusStacks(holder, cost.statusId) >= clampNonNegInt(cost.amount, 99)
      );
    }
    return Number.isFinite(owner.charge) && owner.charge >= clampNonNegInt(cost.amount, 100);
  }
  return true;
}

function passiveStacksConsumedByDetonate(skillDef: SkillDef): boolean {
  const cost = skillDef.cost;
  if (
    cost == null ||
    typeof cost !== 'object' ||
    cost.type !== 'stacks' ||
    cost.from === undefined ||
    typeof cost.statusId !== 'string' ||
    cost.statusId.length === 0 ||
    !Array.isArray(skillDef.effects)
  ) {
    return false;
  }
  return skillDef.effects.some(
    (eff) =>
      eff != null &&
      typeof eff === 'object' &&
      eff.kind === 'detonate_status' &&
      eff.statusId === cost.statusId &&
      eff.from === cost.from,
  );
}

/**
 * Triggers all structured passive skills (`trigger` matching `on_enter` / `on_hit` / `on_turn_end` / `on_break`)
 * owned by a living unit, enforcing recursion depth <= 2 and once-per-turn `on_hit` guardrails.
 */
export function triggerUnitPassives(params: TriggerPassiveParams): PassiveExecutionState {
  if (params == null || typeof params !== 'object') {
    return undefined as unknown as PassiveExecutionState;
  }
  if (
    (params.ownerSide !== 'player' && params.ownerSide !== 'enemy') ||
    !Number.isFinite(params.depth) ||
    params.depth < 0 ||
    params.depth > MAX_PASSIVE_DEPTH ||
    params.content == null ||
    typeof params.content !== 'object' ||
    !Array.isArray(params.content.skills) ||
    params.state == null ||
    typeof params.state !== 'object' ||
    !Array.isArray(params.state.partyMembers) ||
    !Array.isArray(params.state.enemies)
  ) {
    return params.state;
  }

  let cur = params.state;
  const events: SimEvent[] = Array.isArray(cur.events) ? cur.events : [];
  const onHitTriggeredUids = resolveStringSet(cur.onHitTriggeredUids) ?? new Set<string>();
  const triggeredOnceKeys = resolveStringSet(cur.triggeredOnceKeys);
  const brokenEnemyUids = resolveStringSet(cur.brokenEnemyUids);
  const enemyAdvantageHitsByUid = resolveStringNumberMap(cur.enemyAdvantageHitsByUid);
  const hostilityReliefByUid = resolveStringNumberMap(cur.hostilityReliefByUid);
  const weaknessAttemptedUids = resolveStringSet(cur.weaknessAttemptedUids);
  const weaknessAttemptedTargetUids = resolveStringSet(cur.weaknessAttemptedTargetUids);
  const bossHpFloor =
    cur.bossHpFloor != null &&
    typeof cur.bossHpFloor === 'object' &&
    typeof cur.bossHpFloor.uid === 'string' &&
    typeof cur.bossHpFloor.minHp === 'number' &&
    Number.isFinite(cur.bossHpFloor.minHp)
      ? cur.bossHpFloor
      : undefined;

  const getOwner = (): CreatureInstance | undefined => {
    const list = params.ownerSide === 'player' ? cur.partyMembers : cur.enemies;
    if (
      !Array.isArray(list) ||
      !Number.isInteger(params.ownerIndex) ||
      params.ownerIndex < 0 ||
      params.ownerIndex >= list.length
    ) {
      return undefined;
    }
    return list[params.ownerIndex];
  };

  const initialOwner = getOwner();
  if (
    !isLivingUnit(initialOwner) ||
    !Array.isArray(initialOwner.skillIds) ||
    initialOwner.skillIds.length === 0
  ) {
    return cur;
  }
  if (params.trigger === 'on_hit' && onHitTriggeredUids.has(initialOwner.uid)) {
    return cur;
  }

  for (const skillId of initialOwner.skillIds) {
    if (typeof skillId !== 'string' || skillId.length === 0) {
      continue;
    }
    const owner = getOwner();
    if (!isLivingUnit(owner)) {
      break;
    }
    if (params.trigger === 'on_hit' && onHitTriggeredUids.has(owner.uid)) {
      break;
    }
    if (!hasLivingUnit(cur.partyMembers) || !hasLivingUnit(cur.enemies)) {
      break;
    }
    const skillDef = params.content.skills.find(
      (sk) => sk != null && typeof sk === 'object' && sk.id === skillId,
    );
    if (
      skillDef == null ||
      skillDef.trigger !== params.trigger ||
      !Array.isArray(skillDef.effects) ||
      skillDef.effects.length === 0
    ) {
      continue;
    }

    const opponents = params.ownerSide === 'player' ? cur.enemies : cur.partyMembers;
    const explicitOverride =
      params.primaryOpponentIndex !== undefined
        ? params.primaryOpponentIndex
        : params.ownerSide === 'enemy' && skillDef.rowTarget === undefined
          ? cur.activeIndex
          : undefined;
    const targetIndices = resolveRowTargetIndices(
      opponents,
      skillDef.target,
      skillDef.rowTarget,
      explicitOverride,
    );
    const primaryOpponent =
      targetIndices[0] !== undefined ? opponents[targetIndices[0]] : undefined;

    if (!isPassiveAffordable(owner, skillDef, primaryOpponent)) {
      continue;
    }

    if (params.trigger === 'on_hit') {
      onHitTriggeredUids.add(owner.uid);
    }

    // Pay passive cost if any (usually 'none')
    let nextPartyMembers = cur.partyMembers;
    let nextEnemies = cur.enemies;
    let updatedOwner = owner;
    const cost = skillDef.cost != null && typeof skillDef.cost === 'object' ? skillDef.cost : undefined;
    const isRealStackCost =
      cost != null &&
      cost.type === 'stacks' &&
      typeof cost.statusId === 'string' &&
      cost.statusId.length > 0 &&
      cost.from !== undefined;
    const deferToDetonate = isRealStackCost && passiveStacksConsumedByDetonate(skillDef);
    if (cost != null && (cost.type === 'charge' || (cost.type === 'stacks' && !isRealStackCost))) {
      const amt = clampNonNegInt(cost.amount, 100);
      const baseCharge = Number.isFinite(updatedOwner.charge) ? Math.floor(updatedOwner.charge) : 0;
      updatedOwner = { ...updatedOwner, charge: Math.max(0, baseCharge - amt) };
    } else if (cost != null && cost.type === 'hp_pct') {
      const hpCost = computePassiveHpCost(updatedOwner, cost);
      if (hpCost > 0) {
        const safeFloorMin = bossHpFloor !== undefined ? clampNonNegInt(bossHpFloor.minHp, 1000000) : 1;
        const recoilFloor =
          params.ownerSide === 'enemy' &&
          bossHpFloor !== undefined &&
          bossHpFloor.uid === updatedOwner.uid &&
          updatedOwner.hp >= safeFloorMin
            ? safeFloorMin
            : 1;
        const nextHp = Math.max(1, recoilFloor, updatedOwner.hp - hpCost);
        const actualRecoil = updatedOwner.hp - nextHp;
        updatedOwner = { ...updatedOwner, hp: nextHp };
        if (actualRecoil > 0) {
          events.push({
            type: 'status_damage',
            targetUid: updatedOwner.uid,
            statusId: 'ember_recoil',
            damage: actualRecoil,
            blockedByShield: 0,
            remainingHp: nextHp,
            stacks: getStatusStacks(updatedOwner, STATUS_EMBER),
          });
        }
      }
    } else if (isRealStackCost && !deferToDetonate && cost.statusId !== undefined) {
      const amt = clampNonNegInt(cost.amount, 99);
      if (cost.from === 'self') {
        const rem = Math.max(0, getStatusStacks(updatedOwner, cost.statusId) - amt);
        updatedOwner = setStatusStacks(sanitizeUnitStatusArray(updatedOwner), cost.statusId, rem);
      } else if (targetIndices[0] !== undefined && isLivingUnit(primaryOpponent)) {
        const rem = Math.max(0, getStatusStacks(primaryOpponent, cost.statusId) - amt);
        const tIdx = targetIndices[0];
        if (params.ownerSide === 'player') {
          nextEnemies = nextEnemies.map((e, idx) =>
            idx === tIdx && e != null ? setStatusStacks(sanitizeUnitStatusArray(e), cost.statusId!, rem) : e,
          );
        } else {
          nextPartyMembers = nextPartyMembers.map((m, idx) =>
            idx === tIdx && m != null ? setStatusStacks(sanitizeUnitStatusArray(m), cost.statusId!, rem) : m,
          );
        }
      }
    }
    if (updatedOwner !== owner) {
      if (params.ownerSide === 'player') {
        nextPartyMembers = nextPartyMembers.map((m, idx) =>
          idx === params.ownerIndex ? updatedOwner : m,
        );
      } else {
        nextEnemies = nextEnemies.map((e, idx) =>
          idx === params.ownerIndex ? updatedOwner : e,
        );
      }
    }

    const passiveRelicProfile = computeRelicCombatProfile(
      cur.relics,
      undefined,
      params.content,
      cur.relicSynergyMode,
    );
    const passiveAttackerMod =
      params.ownerSide === 'player'
        ? resolveAttackerRelicModifiers(
            cur.relics,
            updatedOwner,
            skillDef.element,
            params.content,
            triggeredOnceKeys,
            cur.relicSynergyMode,
          )
        : undefined;

    const res = executeStructuredSkillEffects({
      casterSide: params.ownerSide,
      casterIndex: params.ownerIndex,
      skillId: skillDef.id,
      skillElement: skillDef.element,
      ...(skillDef.clan !== undefined ? { skillClan: skillDef.clan } : {}),
      skillTarget: skillDef.target,
      ...(skillDef.rowTarget !== undefined ? { rowTarget: skillDef.rowTarget } : {}),
      targetIndices,
      effects: skillDef.effects,
      partyMembers: nextPartyMembers,
      activeIndex: cur.activeIndex,
      enemies: nextEnemies,
      enemyShieldBroken: cur.enemyShieldBroken,
      enemyAdvantageHits: cur.enemyAdvantageHits,
      damageDealt: cur.damageDealt,
      damageTaken: cur.damageTaken,
      creaturesLost: cur.creaturesLost,
      events,
      ...(brokenEnemyUids !== undefined ? { brokenEnemyUids } : {}),
      ...(enemyAdvantageHitsByUid !== undefined ? { enemyAdvantageHitsByUid } : {}),
      ...(hostilityReliefByUid !== undefined ? { hostilityReliefByUid } : {}),
      ...(weaknessAttemptedUids !== undefined ? { weaknessAttemptedUids } : {}),
      ...(params.ownerSide === 'player' && weaknessAttemptedTargetUids !== undefined
        ? { weaknessAttemptedTargetUids }
        : {}),
      ...(bossHpFloor !== undefined ? { bossHpFloor } : {}),
      ...(passiveAttackerMod !== undefined
        ? {
            offenseBp: passiveAttackerMod.offenseBp,
            permanentOffenseBp: passiveAttackerMod.permanentOffenseBp,
            permanentOffenseDeltaBp: passiveAttackerMod.permanentOffenseDeltaBp,
            detonateOffenseBp: passiveAttackerMod.detonateOffenseBp,
            permanentDetonateOffenseBp: passiveAttackerMod.permanentDetonateOffenseBp,
            permanentDetonateOffenseDeltaBp: passiveAttackerMod.permanentDetonateOffenseDeltaBp,
            echoRatioDeltaBp: passiveAttackerMod.echoRatioDeltaBp,
            statusBonusByStatusId: passiveAttackerMod.statusBonusByStatusId,
            statusBonusEntriesByStatusId: passiveAttackerMod.statusBonusEntriesByStatusId,
            directDamageOnceKeys: passiveAttackerMod.directDamageOnceKeys,
            detonateDamageOnceKeys: passiveAttackerMod.detonateDamageOnceKeys,
            directDamageOnceEntries: passiveAttackerMod.directDamageOnceEntries,
            detonateDamageOnceEntries: passiveAttackerMod.detonateDamageOnceEntries,
            echoRatioOnceKeys: passiveAttackerMod.echoRatioOnceKeys,
            ...(triggeredOnceKeys !== undefined ? { triggeredOnceKeys } : {}),
            breakWeaknessEnemyStacks: passiveRelicProfile.breakWeaknessEnemyStacks,
            breakWeaknessSelfStacks: passiveRelicProfile.breakWeaknessSelfStacks,
          }
        : {
            defenseBp: passiveRelicProfile.defenseBp,
          }),
      onImmediateBreakOrHit: (snap) =>
        triggerHitAndBreakPassives({
          state: {
            partyMembers: snap.partyMembers,
            activeIndex: cur.activeIndex,
            enemies: snap.enemies,
            enemyShieldBroken: snap.enemyShieldBroken,
            enemyAdvantageHits: snap.enemyAdvantageHits,
            damageDealt: snap.damageDealt,
            damageTaken: snap.damageTaken,
            creaturesLost: snap.creaturesLost,
            activeFainted: snap.activeFainted,
            events,
            onHitTriggeredUids,
            ...(cur.relics !== undefined ? { relics: cur.relics } : {}),
            ...(cur.battleTurn !== undefined ? { battleTurn: cur.battleTurn } : {}),
            ...(triggeredOnceKeys !== undefined ? { triggeredOnceKeys } : {}),
            ...(brokenEnemyUids !== undefined ? { brokenEnemyUids } : {}),
            ...(enemyAdvantageHitsByUid !== undefined ? { enemyAdvantageHitsByUid } : {}),
            ...(hostilityReliefByUid !== undefined ? { hostilityReliefByUid } : {}),
            ...(weaknessAttemptedUids !== undefined ? { weaknessAttemptedUids } : {}),
            ...(weaknessAttemptedTargetUids !== undefined ? { weaknessAttemptedTargetUids } : {}),
            ...(bossHpFloor !== undefined ? { bossHpFloor } : {}),
            ...(cur.relicSynergyMode === true ? { relicSynergyMode: true } : {}),
          },
          attackerSide: params.ownerSide,
          attackerIndex: params.ownerIndex,
          brokenTargetIndices: snap.brokenTargetIndices,
          damagedTargetIndices: snap.damagedTargetIndices,
          depth: params.depth + 1,
          content: params.content,
        }),
    });

    // Apply optional explicit passive chargeGain respecting charge_lock
    let postParty = res.partyMembers;
    let postEnemies = res.enemies;
    if (deferToDetonate && cost != null && cost.statusId !== undefined && cost.from !== undefined) {
      const requiredStacks = clampNonNegInt(cost.amount, 99);
      const detonated = countDetonatedStacksForCost(
        res.consumedByDetonate,
        cost.from,
        cost.statusId,
        targetIndices[0],
      );
      const unpaid = Math.max(0, requiredStacks - detonated);
      if (unpaid > 0) {
        if (cost.from === 'self') {
          if (params.ownerSide === 'player') {
            postParty = postParty.map((m, idx) =>
              idx === params.ownerIndex && m != null
                ? setStatusStacks(
                    sanitizeUnitStatusArray(m),
                    cost.statusId!,
                    Math.max(0, getStatusStacks(m, cost.statusId!) - unpaid),
                  )
                : m,
            );
          } else {
            postEnemies = postEnemies.map((e, idx) =>
              idx === params.ownerIndex && e != null
                ? setStatusStacks(
                    sanitizeUnitStatusArray(e),
                    cost.statusId!,
                    Math.max(0, getStatusStacks(e, cost.statusId!) - unpaid),
                  )
                : e,
            );
          }
        } else if (targetIndices[0] !== undefined) {
          const tIdx = targetIndices[0];
          if (params.ownerSide === 'player') {
            postEnemies = postEnemies.map((e, idx) =>
              idx === tIdx && e != null
                ? setStatusStacks(
                    sanitizeUnitStatusArray(e),
                    cost.statusId!,
                    Math.max(0, getStatusStacks(e, cost.statusId!) - unpaid),
                  )
                : e,
            );
          } else {
            postParty = postParty.map((m, idx) =>
              idx === tIdx && m != null
                ? setStatusStacks(
                    sanitizeUnitStatusArray(m),
                    cost.statusId!,
                    Math.max(0, getStatusStacks(m, cost.statusId!) - unpaid),
                  )
                : m,
            );
          }
        }
      }
    }
    const explicitChargeGain = clampNonNegInt(skillDef.chargeGain, 10);
    if (explicitChargeGain > 0) {
      if (params.ownerSide === 'player') {
        const afterOwner = Array.isArray(postParty) ? postParty[params.ownerIndex] : undefined;
        if (isLivingUnit(afterOwner) && getStatusStacks(afterOwner, STATUS_CHARGE_LOCK) === 0) {
          postParty = postParty.map((m, idx) =>
            idx === params.ownerIndex && m != null
              ? {
                  ...m,
                  charge: Math.min(
                    Number.isFinite(m.maxCharge) ? Math.max(0, Math.floor(m.maxCharge)) : 0,
                    (Number.isFinite(m.charge) ? Math.max(0, Math.floor(m.charge)) : 0) +
                      explicitChargeGain,
                  ),
                }
              : m,
          );
        }
      } else {
        const afterOwner = Array.isArray(postEnemies) ? postEnemies[params.ownerIndex] : undefined;
        if (isLivingUnit(afterOwner) && getStatusStacks(afterOwner, STATUS_CHARGE_LOCK) === 0) {
          postEnemies = postEnemies.map((e, idx) =>
            idx === params.ownerIndex && e != null
              ? {
                  ...e,
                  charge: Math.min(
                    Number.isFinite(e.maxCharge) ? Math.max(0, Math.floor(e.maxCharge)) : 0,
                    (Number.isFinite(e.charge) ? Math.max(0, Math.floor(e.charge)) : 0) +
                      explicitChargeGain,
                  ),
                }
              : e,
          );
        }
      }
    }

    cur = {
      ...cur,
      partyMembers: postParty,
      enemies: postEnemies,
      enemyShieldBroken: res.enemyShieldBroken,
      enemyAdvantageHits: res.enemyAdvantageHits,
      damageDealt: res.damageDealt,
      damageTaken: res.damageTaken,
      creaturesLost: res.creaturesLost,
      activeFainted: cur.activeFainted || res.activeFainted,
    };

    if (res.brokenTargetIndices.length > 0 || res.damagedTargetIndices.length > 0) {
      const cascadeState =
        cur.onHitTriggeredUids === onHitTriggeredUids && cur.events === events
          ? cur
          : { ...cur, events, onHitTriggeredUids };
      cur = triggerHitAndBreakPassives({
        state: cascadeState,
        attackerSide: params.ownerSide,
        attackerIndex: params.ownerIndex,
        brokenTargetIndices: res.brokenTargetIndices,
        damagedTargetIndices: res.damagedTargetIndices,
        depth: params.depth + 1,
        content: params.content,
      });
    }
  }

  return cur;
}

/**
 * Cascades `on_break` (on attacker) and `on_hit` (on surviving damaged defenders, max 1/unit/turn).
 */
export function triggerHitAndBreakPassives(
  params: HitAndBreakCascadeParams,
): PassiveExecutionState {
  if (params == null || typeof params !== 'object') {
    return undefined as unknown as PassiveExecutionState;
  }
  if (
    (params.attackerSide !== 'player' && params.attackerSide !== 'enemy') ||
    !Number.isFinite(params.depth) ||
    params.depth < 0 ||
    params.depth > MAX_PASSIVE_DEPTH ||
    params.content == null ||
    typeof params.content !== 'object' ||
    !Array.isArray(params.content.skills) ||
    params.state == null ||
    typeof params.state !== 'object' ||
    !Array.isArray(params.state.partyMembers) ||
    !Array.isArray(params.state.enemies)
  ) {
    return params.state;
  }

  let cur = params.state;
  const onHitTriggeredUids = resolveStringSet(cur.onHitTriggeredUids) ?? new Set<string>();
  const events: SimEvent[] = Array.isArray(cur.events) ? cur.events : [];
  if (cur.onHitTriggeredUids !== onHitTriggeredUids || cur.events !== events) {
    cur = { ...cur, events, onHitTriggeredUids };
  }
  const defenderSide: 'player' | 'enemy' =
    params.attackerSide === 'player' ? 'enemy' : 'player';

  const brokenTargets = Array.isArray(params.brokenTargetIndices)
    ? params.brokenTargetIndices
    : [];
  for (let i = 0; i < brokenTargets.length; i += 1) {
    const brokenIdx = brokenTargets[i];
    if (typeof brokenIdx !== 'number' || !Number.isInteger(brokenIdx) || brokenIdx < 0) {
      continue;
    }
    if (!hasLivingUnit(cur.partyMembers) || !hasLivingUnit(cur.enemies)) {
      break;
    }
    cur = triggerUnitPassives({
      state: cur,
      ownerSide: params.attackerSide,
      ownerIndex: params.attackerIndex,
      trigger: 'on_break',
      primaryOpponentIndex: brokenIdx,
      depth: params.depth,
      content: params.content,
    });
  }

  const damagedTargets = Array.isArray(params.damagedTargetIndices)
    ? params.damagedTargetIndices
    : [];
  for (let i = 0; i < damagedTargets.length; i += 1) {
    const damagedIdx = damagedTargets[i];
    if (typeof damagedIdx !== 'number' || !Number.isInteger(damagedIdx) || damagedIdx < 0) {
      continue;
    }
    if (!hasLivingUnit(cur.partyMembers) || !hasLivingUnit(cur.enemies)) {
      break;
    }
    const defenders = defenderSide === 'player' ? cur.partyMembers : cur.enemies;
    const defender =
      Array.isArray(defenders) && damagedIdx < defenders.length
        ? defenders[damagedIdx]
        : undefined;
    if (!isLivingUnit(defender) || onHitTriggeredUids.has(defender.uid)) {
      continue;
    }
    cur = triggerUnitPassives({
      state: cur,
      ownerSide: defenderSide,
      ownerIndex: damagedIdx,
      trigger: 'on_hit',
      primaryOpponentIndex: params.attackerIndex,
      depth: params.depth,
      content: params.content,
    });
  }

  return cur;
}
