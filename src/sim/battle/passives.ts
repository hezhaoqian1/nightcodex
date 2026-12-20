import type {
  ContentPack,
  CreatureInstance,
  Element,
  RelicInstance,
  SimEvent,
  SimSkillEffect,
  SkillCost,
  SkillDef,
  SkillTarget,
} from '../types';
import {
  countDetonatedStacksForCost,
  executeStructuredSkillEffects,
  forEachBoundedArrayItem,
  isLivingUnit,
  isValidStatusId,
  resolveRowTargetIndices,
  resolveStringNumberMap,
  resolveStringSet,
  resolveWritableEventArray,
  safeFiniteNumber,
  safeGetStatusStacks,
  safeHasOwn,
  safeIsArray,
  safePatchUnit,
  safeProp,
  safePushEvent,
  safeSetAdd,
  safeSetHas,
  safeSetStatusStacks,
  snapshotBossHpFloor,
  type BossHpFloor,
} from './effects';
import {
  computeRelicCombatProfile,
  resolveAttackerRelicModifiers,
} from './relics';
import {
  STATUS_CHARGE_LOCK,
  STATUS_EMBER,
} from './statuses';

export type PassiveTriggerKind = 'on_enter' | 'on_hit' | 'on_turn_end' | 'on_break';

export const MAX_PASSIVE_DEPTH = 2;

const MAX_UNIT_SLOTS = 256;
const MAX_PASSIVE_EFFECTS = 256;
const MAX_PASSIVE_SKILLS = 4096;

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

function createEmptyPassiveExecutionState(): PassiveExecutionState {
  return {
    partyMembers: [],
    activeIndex: 0,
    enemies: [],
    enemyShieldBroken: false,
    enemyAdvantageHits: 0,
    damageDealt: 0,
    damageTaken: 0,
    creaturesLost: 0,
    activeFainted: false,
    events: [],
    onHitTriggeredUids: new Set<string>(),
  };
}

function clampNonNegInt(value: unknown, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  const floored = Math.floor(value);
  return floored > max ? max : floored;
}

function safeUnitAt(
  units: readonly CreatureInstance[] | null | undefined,
  idx: number,
): CreatureInstance | undefined {
  if (!safeIsArray(units) || !Number.isInteger(idx) || idx < 0 || idx >= MAX_UNIT_SLOTS) {
    return undefined;
  }
  const rawLen = safeProp(units, 'length');
  if (typeof rawLen !== 'number' || !Number.isInteger(rawLen) || idx >= rawLen) {
    return undefined;
  }
  if (!safeHasOwn(units, idx)) {
    return undefined;
  }
  return safeProp<CreatureInstance>(units, idx);
}

function replaceUnitAtBounded(
  units: readonly CreatureInstance[],
  targetIdx: number,
  replacement: CreatureInstance,
): readonly CreatureInstance[] {
  if (!safeIsArray(units)) {
    return [];
  }
  const rawLen = safeProp(units, 'length');
  const len =
    typeof rawLen === 'number' && Number.isInteger(rawLen) && rawLen > 0
      ? rawLen > MAX_UNIT_SLOTS
        ? MAX_UNIT_SLOTS
        : rawLen
      : 0;
  const out = new Array<CreatureInstance>(len);
  for (let i = 0; i < len; i += 1) {
    out[i] =
      i === targetIdx
        ? replacement
        : ((safeHasOwn(units, i) ? safeProp<CreatureInstance>(units, i) : undefined) as CreatureInstance);
  }
  return out;
}

function hasLivingUnit(units: readonly CreatureInstance[] | null | undefined): boolean {
  let found = false;
  forEachBoundedArrayItem(units, MAX_UNIT_SLOTS, (unit) => {
    if (isLivingUnit(unit as CreatureInstance | null | undefined)) {
      found = true;
      return false;
    }
  });
  return found;
}

function findSkillDefBounded(skills: unknown, skillId: string): SkillDef | undefined {
  let matched: SkillDef | undefined;
  forEachBoundedArrayItem(skills, MAX_PASSIVE_SKILLS, (sk) => {
    if (sk != null && typeof sk === 'object' && safeProp(sk, 'id') === skillId) {
      matched = sk as SkillDef;
      return false;
    }
  });
  return matched;
}

function collectSkillIdsBounded(owner: CreatureInstance): readonly string[] {
  const rawSkillIds = safeProp(owner, 'skillIds');
  if (!safeIsArray(rawSkillIds)) {
    return [];
  }
  const out: string[] = [];
  forEachBoundedArrayItem(rawSkillIds, MAX_PASSIVE_EFFECTS, (item) => {
    if (typeof item === 'string' && item.length > 0) {
      out.push(item);
    }
  });
  return out;
}

function computePassiveHpCost(unit: CreatureInstance, cost: SkillCost): number {
  const rawType = safeProp(cost, 'type');
  const rawMaxHp = safeProp(unit, 'maxHp');
  if (
    rawType !== 'hp_pct' ||
    typeof rawMaxHp !== 'number' ||
    !Number.isFinite(rawMaxHp) ||
    rawMaxHp <= 0
  ) {
    return 0;
  }
  const bp = clampNonNegInt(safeProp(cost, 'amount'), 10000);
  if (bp <= 0) {
    return 0;
  }
  return Math.max(1, Math.floor((Math.floor(rawMaxHp) * bp) / 10000));
}

function isPassiveAffordable(
  owner: CreatureInstance,
  cost: SkillCost | undefined,
  primaryOpponent: CreatureInstance | undefined,
): boolean {
  if (cost == null || typeof cost !== 'object') {
    return true;
  }
  const costType = safeProp(cost, 'type');
  if (costType === 'none' || costType === undefined) {
    return true;
  }
  if (costType === 'charge') {
    const rawCharge = safeProp(owner, 'charge');
    return (
      typeof rawCharge === 'number' &&
      Number.isFinite(rawCharge) &&
      rawCharge >= clampNonNegInt(safeProp(cost, 'amount'), 100)
    );
  }
  if (costType === 'hp_pct') {
    const hpCost = computePassiveHpCost(owner, cost);
    const rawHp = safeProp(owner, 'hp');
    return hpCost === 0 || (typeof rawHp === 'number' && Number.isFinite(rawHp) && rawHp > hpCost);
  }
  if (costType === 'stacks') {
    const statusId = safeProp(cost, 'statusId');
    const from = safeProp(cost, 'from');
    if (isValidStatusId(statusId) && (from === 'self' || from === 'target')) {
      const holder = from === 'self' ? owner : primaryOpponent;
      return (
        isLivingUnit(holder) &&
        safeGetStatusStacks(holder, statusId) >= clampNonNegInt(safeProp(cost, 'amount'), 99)
      );
    }
    const rawCharge = safeProp(owner, 'charge');
    return (
      typeof rawCharge === 'number' &&
      Number.isFinite(rawCharge) &&
      rawCharge >= clampNonNegInt(safeProp(cost, 'amount'), 100)
    );
  }
  return true;
}

function passiveStacksConsumedByDetonate(
  costStatusId: string,
  costFrom: 'self' | 'target',
  effects: readonly SimSkillEffect[],
): boolean {
  for (let i = 0; i < effects.length; i += 1) {
    const eff = effects[i];
    if (
      eff != null &&
      typeof eff === 'object' &&
      safeProp(eff, 'kind') === 'detonate_status' &&
      safeProp(eff, 'statusId') === costStatusId &&
      safeProp(eff, 'from') === costFrom
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Triggers all structured passive skills (`trigger` matching `on_enter` / `on_hit` / `on_turn_end` / `on_break`)
 * owned by a living unit, enforcing recursion depth <= 2 and once-per-turn `on_hit` guardrails.
 */
function isReadableObject<T>(value: T | null | undefined): value is T {
  if (value == null || typeof value !== 'object') {
    return false;
  }
  try {
    Object.getPrototypeOf(value);
    return true;
  } catch {
    return false;
  }
}

export function triggerUnitPassives(params: TriggerPassiveParams): PassiveExecutionState {
  if (!isReadableObject(params)) {
    return createEmptyPassiveExecutionState();
  }
  const rawState = safeProp<PassiveExecutionState>(params, 'state');
  if (!isReadableObject(rawState)) {
    return createEmptyPassiveExecutionState();
  }
  const ownerSide = safeProp(params, 'ownerSide');
  const rawDepth = safeProp(params, 'depth');
  const rawContent = safeProp<ContentPack>(params, 'content');
  const contentSkills = rawContent != null && typeof rawContent === 'object' ? safeProp(rawContent, 'skills') : undefined;
  const rawParty = safeProp(rawState, 'partyMembers');
  const rawEnemies = safeProp(rawState, 'enemies');

  if (
    (ownerSide !== 'player' && ownerSide !== 'enemy') ||
    typeof rawDepth !== 'number' ||
    !Number.isFinite(rawDepth) ||
    rawDepth < 0 ||
    rawDepth > MAX_PASSIVE_DEPTH ||
    !safeIsArray(contentSkills) ||
    !safeIsArray(rawParty) ||
    !safeIsArray(rawEnemies)
  ) {
    return rawState;
  }

  const rawOwnerIndex = safeProp(params, 'ownerIndex');
  const ownerIndex =
    typeof rawOwnerIndex === 'number' && Number.isInteger(rawOwnerIndex) ? rawOwnerIndex : -1;
  const trigger = safeProp(params, 'trigger');
  const rawPrimaryOppIdx = safeProp(params, 'primaryOpponentIndex');
  const primaryOpponentIndex =
    typeof rawPrimaryOppIdx === 'number' && Number.isInteger(rawPrimaryOppIdx)
      ? rawPrimaryOppIdx
      : undefined;

  // Single-read state fields once to avoid TOCTOU double-reads and persist fallbacks.
  let cur: PassiveExecutionState = rawState;
  const rawEvents = safeProp(cur, 'events');
  const events = resolveWritableEventArray(rawEvents);
  const rawOnHitSet = safeProp(cur, 'onHitTriggeredUids');
  const resolvedOnHitSet = resolveStringSet(rawOnHitSet);
  const onHitTriggeredUids = resolvedOnHitSet ?? new Set<string>();
  const triggeredOnceKeys = resolveStringSet(safeProp(cur, 'triggeredOnceKeys'));
  const brokenEnemyUids = resolveStringSet(safeProp(cur, 'brokenEnemyUids'));
  const enemyAdvantageHitsByUid = resolveStringNumberMap(safeProp(cur, 'enemyAdvantageHitsByUid'));
  const hostilityReliefByUid = resolveStringNumberMap(safeProp(cur, 'hostilityReliefByUid'));
  const weaknessAttemptedUids = resolveStringSet(safeProp(cur, 'weaknessAttemptedUids'));
  const weaknessAttemptedTargetUids = resolveStringSet(safeProp(cur, 'weaknessAttemptedTargetUids'));
  const bossHpFloor = snapshotBossHpFloor(safeProp(cur, 'bossHpFloor'));
  const relics = safeProp<readonly RelicInstance[] | undefined>(cur, 'relics');
  const battleTurn = safeProp<number | undefined>(cur, 'battleTurn');
  const relicSynergyMode = safeProp(cur, 'relicSynergyMode') === true;
  const rawActiveIndex = safeProp(cur, 'activeIndex');
  const stateActiveIndex =
    typeof rawActiveIndex === 'number' && Number.isInteger(rawActiveIndex) ? rawActiveIndex : 0;

  let curPartyMembers = rawParty as readonly CreatureInstance[];
  let curEnemies = rawEnemies as readonly CreatureInstance[];
  let curEnemyShieldBroken = Boolean(safeProp(cur, 'enemyShieldBroken'));
  let curEnemyAdvantageHits = safeFiniteNumber(safeProp(cur, 'enemyAdvantageHits'), 0);
  let curDamageDealt = safeFiniteNumber(safeProp(cur, 'damageDealt'), 0);
  let curDamageTaken = safeFiniteNumber(safeProp(cur, 'damageTaken'), 0);
  let curCreaturesLost = safeFiniteNumber(safeProp(cur, 'creaturesLost'), 0);
  let curActiveFainted = Boolean(safeProp(cur, 'activeFainted'));

  const buildCurrentState = (): PassiveExecutionState => ({
    partyMembers: curPartyMembers,
    activeIndex: stateActiveIndex,
    enemies: curEnemies,
    enemyShieldBroken: curEnemyShieldBroken,
    enemyAdvantageHits: curEnemyAdvantageHits,
    damageDealt: curDamageDealt,
    damageTaken: curDamageTaken,
    creaturesLost: curCreaturesLost,
    activeFainted: curActiveFainted,
    events,
    onHitTriggeredUids,
    ...(relics !== undefined ? { relics } : {}),
    ...(battleTurn !== undefined ? { battleTurn } : {}),
    ...(triggeredOnceKeys !== undefined ? { triggeredOnceKeys } : {}),
    ...(brokenEnemyUids !== undefined ? { brokenEnemyUids } : {}),
    ...(enemyAdvantageHitsByUid !== undefined ? { enemyAdvantageHitsByUid } : {}),
    ...(hostilityReliefByUid !== undefined ? { hostilityReliefByUid } : {}),
    ...(weaknessAttemptedUids !== undefined ? { weaknessAttemptedUids } : {}),
    ...(weaknessAttemptedTargetUids !== undefined ? { weaknessAttemptedTargetUids } : {}),
    ...(bossHpFloor !== undefined ? { bossHpFloor } : {}),
    ...(relicSynergyMode ? { relicSynergyMode: true } : {}),
  });

  if (events !== rawEvents || resolvedOnHitSet === undefined) {
    cur = buildCurrentState();
  }

  const getOwner = (): CreatureInstance | undefined =>
    safeUnitAt(ownerSide === 'player' ? curPartyMembers : curEnemies, ownerIndex);

  const initialOwner = getOwner();
  if (!isLivingUnit(initialOwner)) {
    return cur;
  }
  const ownerSkillIds = collectSkillIdsBounded(initialOwner);
  if (ownerSkillIds.length === 0) {
    return cur;
  }
  const initialOwnerUid = safeProp(initialOwner, 'uid');
  if (
    trigger === 'on_hit' &&
    typeof initialOwnerUid === 'string' &&
    safeSetHas(onHitTriggeredUids, initialOwnerUid)
  ) {
    return cur;
  }

  for (let skillIdx = 0; skillIdx < ownerSkillIds.length; skillIdx += 1) {
    const skillId = ownerSkillIds[skillIdx]!;
    const owner = getOwner();
    if (!isLivingUnit(owner)) {
      break;
    }
    const ownerUid = safeProp(owner, 'uid');
    const safeOwnerUid = typeof ownerUid === 'string' ? ownerUid : '';
    if (trigger === 'on_hit' && safeOwnerUid.length > 0 && safeSetHas(onHitTriggeredUids, safeOwnerUid)) {
      break;
    }
    if (!hasLivingUnit(curPartyMembers) || !hasLivingUnit(curEnemies)) {
      break;
    }
    const skillDef = findSkillDefBounded(contentSkills, skillId);
    if (skillDef == null || safeProp(skillDef, 'trigger') !== trigger) {
      continue;
    }
    const rawSkillEffects = safeProp(skillDef, 'effects');
    if (!safeIsArray(rawSkillEffects)) {
      continue;
    }
    const skillEffects: SimSkillEffect[] = [];
    forEachBoundedArrayItem(rawSkillEffects, MAX_PASSIVE_EFFECTS, (eff) => {
      if (eff != null && typeof eff === 'object') {
        skillEffects.push(eff as SimSkillEffect);
      }
    });
    if (skillEffects.length === 0) {
      continue;
    }

    const rawSkillTarget = safeProp(skillDef, 'target') as SkillTarget;
    const rawRowTarget = safeProp(skillDef, 'rowTarget');
    const skillRowTarget =
      rawRowTarget === 'front' || rawRowTarget === 'back' ? rawRowTarget : undefined;
    const opponents = ownerSide === 'player' ? curEnemies : curPartyMembers;
    const explicitOverride =
      primaryOpponentIndex !== undefined
        ? primaryOpponentIndex
        : ownerSide === 'enemy' && skillRowTarget === undefined
          ? stateActiveIndex
          : undefined;
    const targetIndices = resolveRowTargetIndices(
      opponents,
      rawSkillTarget,
      skillRowTarget,
      explicitOverride,
    );
    const primaryTargetIdx = targetIndices[0];
    const primaryOpponent =
      primaryTargetIdx !== undefined ? safeUnitAt(opponents, primaryTargetIdx) : undefined;

    const rawCost = safeProp(skillDef, 'cost');
    const cost = rawCost != null && typeof rawCost === 'object' ? (rawCost as SkillCost) : undefined;
    if (!isPassiveAffordable(owner, cost, primaryOpponent)) {
      continue;
    }

    if (trigger === 'on_hit' && safeOwnerUid.length > 0) {
      safeSetAdd(onHitTriggeredUids, safeOwnerUid);
    }

    // Pay passive cost if any (usually 'none')
    let nextPartyMembers = curPartyMembers;
    let nextEnemies = curEnemies;
    let updatedOwner = owner;
    const costType = cost !== undefined ? safeProp(cost, 'type') : undefined;
    const costStatusId = cost !== undefined ? safeProp(cost, 'statusId') : undefined;
    const costFrom = cost !== undefined ? safeProp(cost, 'from') : undefined;
    const costAmount = cost !== undefined ? safeProp(cost, 'amount') : 0;
    const isRealStackCost =
      costType === 'stacks' &&
      isValidStatusId(costStatusId) &&
      (costFrom === 'self' || costFrom === 'target');
    const deferToDetonate =
      isRealStackCost && passiveStacksConsumedByDetonate(costStatusId, costFrom, skillEffects);

    if (costType === 'charge' || (costType === 'stacks' && !isRealStackCost)) {
      const amt = clampNonNegInt(costAmount, 100);
      const rawCharge = safeProp(updatedOwner, 'charge');
      const baseCharge = typeof rawCharge === 'number' && Number.isFinite(rawCharge) ? Math.floor(rawCharge) : 0;
      updatedOwner = safePatchUnit(updatedOwner, { charge: Math.max(0, baseCharge - amt) });
    } else if (costType === 'hp_pct' && cost !== undefined) {
      const hpCost = computePassiveHpCost(updatedOwner, cost);
      const curOwnerHp = safeFiniteNumber(safeProp(updatedOwner, 'hp'), 0);
      if (hpCost > 0 && curOwnerHp > 0) {
        const safeFloorMin = bossHpFloor !== undefined ? clampNonNegInt(bossHpFloor.minHp, 1000000) : 1;
        const recoilFloor =
          ownerSide === 'enemy' &&
          bossHpFloor !== undefined &&
          bossHpFloor.uid === safeOwnerUid &&
          curOwnerHp >= safeFloorMin
            ? safeFloorMin
            : 1;
        const nextHp = Math.max(1, recoilFloor, curOwnerHp - hpCost);
        const actualRecoil = curOwnerHp - nextHp;
        updatedOwner = safePatchUnit(updatedOwner, { hp: nextHp });
        if (actualRecoil > 0) {
          safePushEvent(events, {
            type: 'status_damage',
            targetUid: safeOwnerUid,
            statusId: 'ember_recoil',
            damage: actualRecoil,
            blockedByShield: 0,
            remainingHp: nextHp,
            stacks: safeGetStatusStacks(updatedOwner, STATUS_EMBER),
          });
        }
      }
    } else if (isRealStackCost && !deferToDetonate) {
      const amt = clampNonNegInt(costAmount, 99);
      if (costFrom === 'self') {
        const rem = Math.max(0, safeGetStatusStacks(updatedOwner, costStatusId) - amt);
        updatedOwner = safeSetStatusStacks(updatedOwner, costStatusId, rem);
      } else if (primaryTargetIdx !== undefined && isLivingUnit(primaryOpponent)) {
        const rem = Math.max(0, safeGetStatusStacks(primaryOpponent, costStatusId) - amt);
        const updatedTarget = safeSetStatusStacks(primaryOpponent, costStatusId, rem);
        if (ownerSide === 'player') {
          nextEnemies = replaceUnitAtBounded(nextEnemies, primaryTargetIdx, updatedTarget);
        } else {
          nextPartyMembers = replaceUnitAtBounded(nextPartyMembers, primaryTargetIdx, updatedTarget);
        }
      }
    }
    if (updatedOwner !== owner) {
      if (ownerSide === 'player') {
        nextPartyMembers = replaceUnitAtBounded(nextPartyMembers, ownerIndex, updatedOwner);
      } else {
        nextEnemies = replaceUnitAtBounded(nextEnemies, ownerIndex, updatedOwner);
      }
    }

    const skillElement = safeProp(skillDef, 'element') as Element;
    const skillClan = safeProp(skillDef, 'clan');
    const safeSkillId = safeProp(skillDef, 'id');

    let passiveRelicProfile: ReturnType<typeof computeRelicCombatProfile> | undefined;
    try {
      passiveRelicProfile = computeRelicCombatProfile(
        relics,
        undefined,
        rawContent,
        relicSynergyMode,
      );
    } catch {
      passiveRelicProfile = undefined;
    }
    let passiveAttackerMod: ReturnType<typeof resolveAttackerRelicModifiers> | undefined;
    if (ownerSide === 'player') {
      try {
        passiveAttackerMod = resolveAttackerRelicModifiers(
          relics,
          updatedOwner,
          skillElement,
          rawContent,
          triggeredOnceKeys,
          relicSynergyMode,
        );
      } catch {
        passiveAttackerMod = undefined;
      }
    }

    const res = executeStructuredSkillEffects({
      casterSide: ownerSide,
      casterIndex: ownerIndex,
      skillId: typeof safeSkillId === 'string' ? safeSkillId : skillId,
      skillElement,
      ...(skillClan !== undefined ? { skillClan: skillClan as SkillDef['clan'] } : {}),
      skillTarget: rawSkillTarget,
      ...(skillRowTarget !== undefined ? { rowTarget: skillRowTarget } : {}),
      targetIndices,
      effects: skillEffects,
      partyMembers: nextPartyMembers,
      activeIndex: stateActiveIndex,
      enemies: nextEnemies,
      enemyShieldBroken: curEnemyShieldBroken,
      enemyAdvantageHits: curEnemyAdvantageHits,
      damageDealt: curDamageDealt,
      damageTaken: curDamageTaken,
      creaturesLost: curCreaturesLost,
      events,
      ...(brokenEnemyUids !== undefined ? { brokenEnemyUids } : {}),
      ...(enemyAdvantageHitsByUid !== undefined ? { enemyAdvantageHitsByUid } : {}),
      ...(hostilityReliefByUid !== undefined ? { hostilityReliefByUid } : {}),
      ...(weaknessAttemptedUids !== undefined ? { weaknessAttemptedUids } : {}),
      ...(ownerSide === 'player' && weaknessAttemptedTargetUids !== undefined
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
            ...(passiveRelicProfile !== undefined
              ? {
                  breakWeaknessEnemyStacks: passiveRelicProfile.breakWeaknessEnemyStacks,
                  breakWeaknessSelfStacks: passiveRelicProfile.breakWeaknessSelfStacks,
                }
              : {}),
          }
        : {
            ...(passiveRelicProfile !== undefined ? { defenseBp: passiveRelicProfile.defenseBp } : {}),
          }),
      onImmediateBreakOrHit: (snap) =>
        triggerHitAndBreakPassives({
          state: {
            partyMembers: snap.partyMembers,
            activeIndex: stateActiveIndex,
            enemies: snap.enemies,
            enemyShieldBroken: snap.enemyShieldBroken,
            enemyAdvantageHits: snap.enemyAdvantageHits,
            damageDealt: snap.damageDealt,
            damageTaken: snap.damageTaken,
            creaturesLost: snap.creaturesLost,
            activeFainted: snap.activeFainted,
            events,
            onHitTriggeredUids,
            ...(relics !== undefined ? { relics } : {}),
            ...(battleTurn !== undefined ? { battleTurn } : {}),
            ...(triggeredOnceKeys !== undefined ? { triggeredOnceKeys } : {}),
            ...(brokenEnemyUids !== undefined ? { brokenEnemyUids } : {}),
            ...(enemyAdvantageHitsByUid !== undefined ? { enemyAdvantageHitsByUid } : {}),
            ...(hostilityReliefByUid !== undefined ? { hostilityReliefByUid } : {}),
            ...(weaknessAttemptedUids !== undefined ? { weaknessAttemptedUids } : {}),
            ...(weaknessAttemptedTargetUids !== undefined ? { weaknessAttemptedTargetUids } : {}),
            ...(bossHpFloor !== undefined ? { bossHpFloor } : {}),
            ...(relicSynergyMode ? { relicSynergyMode: true } : {}),
          },
          attackerSide: ownerSide,
          attackerIndex: ownerIndex,
          brokenTargetIndices: snap.brokenTargetIndices,
          damagedTargetIndices: snap.damagedTargetIndices,
          depth: rawDepth + 1,
          content: rawContent,
        }),
    });

    // Apply optional explicit passive chargeGain respecting charge_lock
    let postParty = res.partyMembers;
    let postEnemies = res.enemies;
    if (deferToDetonate && isRealStackCost) {
      const requiredStacks = clampNonNegInt(costAmount, 99);
      const detonated = countDetonatedStacksForCost(
        res.consumedByDetonate,
        costFrom,
        costStatusId,
        primaryTargetIdx,
      );
      const unpaid = Math.max(0, requiredStacks - detonated);
      if (unpaid > 0) {
        if (costFrom === 'self') {
          if (ownerSide === 'player') {
            const m = safeUnitAt(postParty, ownerIndex);
            if (m != null) {
              postParty = replaceUnitAtBounded(
                postParty,
                ownerIndex,
                safeSetStatusStacks(m, costStatusId, Math.max(0, safeGetStatusStacks(m, costStatusId) - unpaid)),
              );
            }
          } else {
            const e = safeUnitAt(postEnemies, ownerIndex);
            if (e != null) {
              postEnemies = replaceUnitAtBounded(
                postEnemies,
                ownerIndex,
                safeSetStatusStacks(e, costStatusId, Math.max(0, safeGetStatusStacks(e, costStatusId) - unpaid)),
              );
            }
          }
        } else if (primaryTargetIdx !== undefined) {
          if (ownerSide === 'player') {
            const e = safeUnitAt(postEnemies, primaryTargetIdx);
            if (e != null) {
              postEnemies = replaceUnitAtBounded(
                postEnemies,
                primaryTargetIdx,
                safeSetStatusStacks(e, costStatusId, Math.max(0, safeGetStatusStacks(e, costStatusId) - unpaid)),
              );
            }
          } else {
            const m = safeUnitAt(postParty, primaryTargetIdx);
            if (m != null) {
              postParty = replaceUnitAtBounded(
                postParty,
                primaryTargetIdx,
                safeSetStatusStacks(m, costStatusId, Math.max(0, safeGetStatusStacks(m, costStatusId) - unpaid)),
              );
            }
          }
        }
      }
    }
    const explicitChargeGain = clampNonNegInt(safeProp(skillDef, 'chargeGain'), 10);
    if (explicitChargeGain > 0) {
      if (ownerSide === 'player') {
        const afterOwner = safeUnitAt(postParty, ownerIndex);
        if (isLivingUnit(afterOwner) && safeGetStatusStacks(afterOwner, STATUS_CHARGE_LOCK) === 0) {
          const maxC = clampNonNegInt(safeProp(afterOwner, 'maxCharge'), 1000000);
          const curC = clampNonNegInt(safeProp(afterOwner, 'charge'), 1000000);
          postParty = replaceUnitAtBounded(
            postParty,
            ownerIndex,
            safePatchUnit(afterOwner, { charge: Math.min(maxC, curC + explicitChargeGain) }),
          );
        }
      } else {
        const afterOwner = safeUnitAt(postEnemies, ownerIndex);
        if (isLivingUnit(afterOwner) && safeGetStatusStacks(afterOwner, STATUS_CHARGE_LOCK) === 0) {
          const maxC = clampNonNegInt(safeProp(afterOwner, 'maxCharge'), 1000000);
          const curC = clampNonNegInt(safeProp(afterOwner, 'charge'), 1000000);
          postEnemies = replaceUnitAtBounded(
            postEnemies,
            ownerIndex,
            safePatchUnit(afterOwner, { charge: Math.min(maxC, curC + explicitChargeGain) }),
          );
        }
      }
    }

    curPartyMembers = postParty;
    curEnemies = postEnemies;
    curEnemyShieldBroken = res.enemyShieldBroken;
    curEnemyAdvantageHits = res.enemyAdvantageHits;
    curDamageDealt = res.damageDealt;
    curDamageTaken = res.damageTaken;
    curCreaturesLost = res.creaturesLost;
    curActiveFainted = curActiveFainted || res.activeFainted;
    cur = buildCurrentState();

    if (res.brokenTargetIndices.length > 0 || res.damagedTargetIndices.length > 0) {
      cur = triggerHitAndBreakPassives({
        state: cur,
        attackerSide: ownerSide,
        attackerIndex: ownerIndex,
        brokenTargetIndices: res.brokenTargetIndices,
        damagedTargetIndices: res.damagedTargetIndices,
        depth: rawDepth + 1,
        content: rawContent,
      });
      curPartyMembers = cur.partyMembers;
      curEnemies = cur.enemies;
      curEnemyShieldBroken = cur.enemyShieldBroken;
      curEnemyAdvantageHits = cur.enemyAdvantageHits;
      curDamageDealt = cur.damageDealt;
      curDamageTaken = cur.damageTaken;
      curCreaturesLost = cur.creaturesLost;
      curActiveFainted = cur.activeFainted;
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
  if (!isReadableObject(params)) {
    return createEmptyPassiveExecutionState();
  }
  const rawState = safeProp<PassiveExecutionState>(params, 'state');
  if (!isReadableObject(rawState)) {
    return createEmptyPassiveExecutionState();
  }
  const attackerSide = safeProp(params, 'attackerSide');
  const rawDepth = safeProp(params, 'depth');
  const rawContent = safeProp<ContentPack>(params, 'content');
  const contentSkills = rawContent != null && typeof rawContent === 'object' ? safeProp(rawContent, 'skills') : undefined;
  const rawParty = safeProp(rawState, 'partyMembers');
  const rawEnemies = safeProp(rawState, 'enemies');

  if (
    (attackerSide !== 'player' && attackerSide !== 'enemy') ||
    typeof rawDepth !== 'number' ||
    !Number.isFinite(rawDepth) ||
    rawDepth < 0 ||
    rawDepth > MAX_PASSIVE_DEPTH ||
    !safeIsArray(contentSkills) ||
    !safeIsArray(rawParty) ||
    !safeIsArray(rawEnemies)
  ) {
    return rawState;
  }

  const rawAttackerIndex = safeProp(params, 'attackerIndex');
  const attackerIndex =
    typeof rawAttackerIndex === 'number' && Number.isInteger(rawAttackerIndex)
      ? rawAttackerIndex
      : -1;

  let cur: PassiveExecutionState = rawState;
  const rawOnHitSet = safeProp(cur, 'onHitTriggeredUids');
  const resolvedOnHitSet = resolveStringSet(rawOnHitSet);
  const onHitTriggeredUids = resolvedOnHitSet ?? new Set<string>();
  const rawEvents = safeProp(cur, 'events');
  const events = resolveWritableEventArray(rawEvents);
  if (resolvedOnHitSet === undefined || events !== rawEvents) {
    try {
      cur = { ...cur, events, onHitTriggeredUids };
    } catch {
      return createEmptyPassiveExecutionState();
    }
  }
  const defenderSide: 'player' | 'enemy' = attackerSide === 'player' ? 'enemy' : 'player';
  let curParty = rawParty as readonly CreatureInstance[];
  let curEnemies = rawEnemies as readonly CreatureInstance[];

  const syncCurRosters = (nextState: PassiveExecutionState): void => {
    const nextParty = safeProp(nextState, 'partyMembers');
    if (safeIsArray(nextParty)) {
      curParty = nextParty as readonly CreatureInstance[];
    }
    const nextEnemies = safeProp(nextState, 'enemies');
    if (safeIsArray(nextEnemies)) {
      curEnemies = nextEnemies as readonly CreatureInstance[];
    }
  };

  const brokenIndices: number[] = [];
  forEachBoundedArrayItem(safeProp(params, 'brokenTargetIndices'), MAX_PASSIVE_EFFECTS, (idx) => {
    if (typeof idx === 'number' && Number.isInteger(idx) && idx >= 0 && idx < MAX_UNIT_SLOTS) {
      brokenIndices.push(idx);
    }
  });
  for (let i = 0; i < brokenIndices.length; i += 1) {
    const brokenIdx = brokenIndices[i]!;
    if (!hasLivingUnit(curParty) || !hasLivingUnit(curEnemies)) {
      break;
    }
    cur = triggerUnitPassives({
      state: cur,
      ownerSide: attackerSide,
      ownerIndex: attackerIndex,
      trigger: 'on_break',
      primaryOpponentIndex: brokenIdx,
      depth: rawDepth,
      content: rawContent,
    });
    syncCurRosters(cur);
  }

  const damagedIndices: number[] = [];
  forEachBoundedArrayItem(safeProp(params, 'damagedTargetIndices'), MAX_PASSIVE_EFFECTS, (idx) => {
    if (typeof idx === 'number' && Number.isInteger(idx) && idx >= 0 && idx < MAX_UNIT_SLOTS) {
      damagedIndices.push(idx);
    }
  });
  for (let i = 0; i < damagedIndices.length; i += 1) {
    const damagedIdx = damagedIndices[i]!;
    if (!hasLivingUnit(curParty) || !hasLivingUnit(curEnemies)) {
      break;
    }
    const defenders = defenderSide === 'player' ? curParty : curEnemies;
    const defender = safeUnitAt(defenders, damagedIdx);
    const defUid = defender != null ? safeProp(defender, 'uid') : undefined;
    if (
      !isLivingUnit(defender) ||
      (typeof defUid === 'string' && safeSetHas(onHitTriggeredUids, defUid))
    ) {
      continue;
    }
    cur = triggerUnitPassives({
      state: cur,
      ownerSide: defenderSide,
      ownerIndex: damagedIdx,
      trigger: 'on_hit',
      primaryOpponentIndex: attackerIndex,
      depth: rawDepth,
      content: rawContent,
    });
    syncCurRosters(cur);
  }

  return cur;
}
