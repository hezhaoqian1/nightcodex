import { BP_UNIT, computeIntegerSkillDamage } from '../battle/damage';
import {
  STATUS_CHARGE_LOCK,
  STATUS_CORRODE,
  STATUS_ECHO,
  STATUS_EMBER,
  STATUS_PENDING_ECHO,
  STATUS_SEAL,
  STATUS_VULNERABLE,
  STATUS_WEAKNESS,
  addStatusStacks,
  getStatusStacks,
  setStatusStacks,
} from '../battle/statuses';
import { BACK_ROW_DAMAGE_BP, FRONT_ROW_DAMAGE_BP } from '../battle/wuxing';
import type { ContentPack, CreatureInstance, SimEvent, SpeciesDef } from '../types';
import { getBossArchetypeSpec, resolveBossArchetype } from './registry';
import type {
  BossBattleState,
  BossChargeState,
  BossInterruptKind,
  BossSimEvent,
} from './types';

const MAX_LIVING_BOSS_ENEMIES = 3;
const MAX_BATTLE_ENEMIES = 16;
const DEFAULT_MAX_CHARGE = 4;
const MIN_SUMMON_SCALE_BP = 2500;
const MAX_VALID_POWER_SCALE_BP = 100_000;
const MAX_SAFE_BOSS_STAT = 1_000_000;
const MAX_VALID_CHARGE_TURNS = 20;
const MAX_VALID_COUNTER = 100_000;
const MAX_VALID_SUMMON_COUNT = 16;
const MAX_VALID_STATUS_STACKS = 99;
const MAX_VALID_WEAKNESS_STACKS = 5;
const MAX_ID_LENGTH = 64;

const PHASE_CLEANSE_STATUS_IDS: readonly string[] = [
  STATUS_CORRODE,
  STATUS_ECHO,
  STATUS_SEAL,
  STATUS_VULNERABLE,
  STATUS_CHARGE_LOCK,
  STATUS_PENDING_ECHO,
];

export interface BossHpFloor {
  readonly uid: string;
  readonly minHp: number;
}

export type BossUltimateSimEvent =
  | BossSimEvent
  | Extract<
      SimEvent,
      {
        readonly type:
          | 'attack_resolved'
          | 'shield_broken'
          | 'weakness_applied'
          | 'status_applied'
          | 'unit_fainted';
      }
    >;

export type BossTurnEndSimEvent =
  | BossSimEvent
  | Extract<
      SimEvent,
      {
        readonly type: 'shield_broken' | 'status_applied';
      }
    >;

export interface ClampBossHpResult {
  readonly hp: number;
  readonly crossedThreshold: boolean;
}

export interface EvaluateBossChargeInterruptParams {
  readonly bossState: BossBattleState;
  readonly enemies: readonly CreatureInstance[];
  readonly bossShieldBrokenThisAction: boolean;
  readonly counterElementHitThisAction: boolean;
  readonly weaknessAppliedThisAction?: boolean;
  readonly chargeLockAppliedThisAction?: boolean;
  readonly addDefeatedThisAction?: boolean;
}

export interface EvaluateBossChargeInterruptResult {
  readonly bossState: BossBattleState;
  readonly enemies: readonly CreatureInstance[];
  readonly interrupted: boolean;
  readonly events: readonly BossSimEvent[];
  readonly selfDamage: number;
}

export interface ApplyBossPhaseTransitionParams {
  readonly bossState: BossBattleState;
  readonly enemies: readonly CreatureInstance[];
  readonly floor: number;
  readonly content?: ContentPack;
  readonly nextUidSeed: () => number;
  readonly preserveVulnerableStacks?: number;
}

export interface ApplyBossPhaseTransitionResult {
  readonly bossState: BossBattleState;
  readonly enemies: readonly CreatureInstance[];
  readonly transitioned: boolean;
  readonly events: readonly BossSimEvent[];
  readonly summonedSpeciesId: string | null;
}

export interface ResolveBossUltimateParams {
  readonly bossState: BossBattleState;
  readonly enemies: readonly CreatureInstance[];
  readonly partyMembers: readonly CreatureInstance[];
  readonly activeIndex: number;
  readonly defenseBp: number;
}

export interface ResolveBossUltimateResult {
  readonly bossState: BossBattleState;
  readonly enemies: readonly CreatureInstance[];
  readonly partyMembers: readonly CreatureInstance[];
  readonly damageTaken: number;
  readonly creaturesLost: number;
  readonly activeFainted: boolean;
  readonly damagedTargetIndices: readonly number[];
  readonly brokenTargetIndices: readonly number[];
  readonly events: readonly BossUltimateSimEvent[];
  readonly bossSpeciesId: string;
}

export interface AdvanceBossTurnEndParams {
  readonly bossState: BossBattleState;
  readonly enemies: readonly CreatureInstance[];
  readonly battleTurn: number;
}

export interface AdvanceBossTurnEndResult {
  readonly bossState: BossBattleState;
  readonly enemies: readonly CreatureInstance[];
  readonly events: readonly BossTurnEndSimEvent[];
}

function isUnitObject(value: unknown): value is CreatureInstance {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function isLivingUnit(value: unknown): value is CreatureInstance {
  return isUnitObject(value) && Number.isFinite(value.hp) && value.hp > 0;
}

function findBossIndex(enemies: readonly CreatureInstance[], bossUid: string): number {
  if (!Array.isArray(enemies)) {
    return -1;
  }
  return enemies.findIndex((enemy) => isUnitObject(enemy) && enemy.uid === bossUid);
}

function clampNonNegInt(value: number, max: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return 0;
  }
  const floored = Math.floor(value);
  return floored > max ? max : floored;
}

function normalizeBossShield(value: number): number {
  return value === Number.POSITIVE_INFINITY
    ? MAX_SAFE_BOSS_STAT
    : clampNonNegInt(value, MAX_SAFE_BOSS_STAT);
}

function isUnsafeKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

function isValidNonEmptyId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_ID_LENGTH &&
    value === value.trim() &&
    !isUnsafeKey(value)
  );
}

function buildUniqueSummonUid(
  summonOrdinal: number,
  uidSeed: number,
  usedUids: ReadonlySet<string>,
): string {
  const uidHex = (uidSeed >>> 0).toString(16).padStart(8, '0');
  const baseUid = `enemy_summon_${String(summonOrdinal)}_${uidHex}`;
  if (!usedUids.has(baseUid)) {
    return baseUid;
  }
  let suffix = 2;
  while (usedUids.has(`${baseUid}_${String(suffix)}`)) {
    suffix += 1;
  }
  return `${baseUid}_${String(suffix)}`;
}

function createSummonedReinforcement(
  species: SpeciesDef,
  boss: CreatureInstance,
  scaleRatioBp: number,
  floor: number,
  uidSeed: number,
  summonOrdinal: number,
  usedUids: ReadonlySet<string>,
): { readonly unit: CreatureInstance; readonly scaleBp: number } {
  const safeFloor = Math.max(1, clampNonNegInt(floor, MAX_SAFE_BOSS_STAT));
  const flooredBossScale =
    boss.powerScaleBp !== undefined
      ? clampNonNegInt(boss.powerScaleBp, MAX_VALID_POWER_SCALE_BP)
      : 0;
  const bossScaleBp = flooredBossScale > 0 ? flooredBossScale : BP_UNIT;
  const safeRatioBp = clampNonNegInt(scaleRatioBp, MAX_VALID_POWER_SCALE_BP);
  const scaleBp = Math.max(
    MIN_SUMMON_SCALE_BP,
    Math.min(MAX_VALID_POWER_SCALE_BP, Math.floor((bossScaleBp * safeRatioBp + 5000) / BP_UNIT)),
  );
  const baseStats =
    species.baseStats != null &&
    typeof species.baseStats === 'object' &&
    !Array.isArray(species.baseStats)
      ? species.baseStats
      : undefined;
  const baseMaxHp =
    baseStats !== undefined ? clampNonNegInt(baseStats.maxHp, MAX_SAFE_BOSS_STAT) : 0;
  const baseAtk = baseStats !== undefined ? clampNonNegInt(baseStats.atk, MAX_SAFE_BOSS_STAT) : 0;
  const baseDef = baseStats !== undefined ? clampNonNegInt(baseStats.def, MAX_SAFE_BOSS_STAT) : 0;
  const baseSpd = baseStats !== undefined ? clampNonNegInt(baseStats.spd, MAX_SAFE_BOSS_STAT) : 0;
  const baseShield = clampNonNegInt(species.startingShield ?? 0, MAX_SAFE_BOSS_STAT);
  const maxHp = Math.max(
    20,
    Math.min(MAX_SAFE_BOSS_STAT, Math.floor((baseMaxHp * scaleBp + 5000) / BP_UNIT)),
  );
  const atk = Math.max(
    4,
    Math.min(MAX_SAFE_BOSS_STAT, Math.floor((baseAtk * scaleBp + 5000) / BP_UNIT)),
  );
  const def = Math.max(
    2,
    Math.min(MAX_SAFE_BOSS_STAT, Math.floor((baseDef * scaleBp + 5000) / BP_UNIT)),
  );
  const spdScaleBp = 9000 + Math.floor(scaleBp / 10);
  const spd = Math.max(
    2,
    Math.min(MAX_SAFE_BOSS_STAT, Math.floor((baseSpd * spdScaleBp + 5000) / BP_UNIT)),
  );
  const shield = Math.min(
    MAX_SAFE_BOSS_STAT,
    Math.max(0, Math.floor((baseShield * scaleBp + 5000) / BP_UNIT)),
  );
  const uid = buildUniqueSummonUid(summonOrdinal, uidSeed, usedUids);
  const filteredSkillIds = Array.isArray(species.skillIds)
    ? species.skillIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
    : [];
  const skillIds = filteredSkillIds.length > 0 ? filteredSkillIds : ['basic_strike'];

  return {
    scaleBp,
    unit: {
      uid,
      speciesId: species.id,
      element: species.element ?? boss.element,
      clan: species.clan ?? boss.clan,
      row: 'back',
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
      hostility: clampNonNegInt(species.baseHostility, MAX_SAFE_BOSS_STAT),
      skillIds,
      affixes: [],
      statuses: [],
      powerScaleBp: scaleBp,
    },
  };
}

function applyUltimateStatusToTarget(
  target: CreatureInstance,
  statusId: string,
  stacks: number | undefined,
  events: BossUltimateSimEvent[],
): CreatureInstance {
  if (!isLivingUnit(target) || stacks === undefined || !Number.isFinite(stacks) || stacks <= 0) {
    return target;
  }
  const mutation = addStatusStacks(target, statusId, stacks);
  if (mutation.addedStacks <= 0) {
    return target;
  }
  if (statusId === STATUS_WEAKNESS) {
    events.push({
      type: 'weakness_applied',
      targetUid: target.uid,
      stacks: mutation.addedStacks,
      totalWeakness: mutation.totalStacks,
    });
  } else {
    events.push({
      type: 'status_applied',
      targetUid: target.uid,
      statusId,
      stacks: mutation.addedStacks,
    });
  }
  return mutation.updatedUnit;
}

export function createInitialBossBattleState(
  floor: number,
  encounterId: string,
  leadEnemy: CreatureInstance | undefined,
): BossBattleState | undefined {
  if (!isUnitObject(leadEnemy) || !isValidNonEmptyId(leadEnemy.uid)) {
    return undefined;
  }
  const spec = resolveBossArchetype(floor, encounterId, leadEnemy.speciesId);
  if (spec === undefined) {
    return undefined;
  }
  return {
    archetypeId: spec.archetypeId,
    bossUid: leadEnemy.uid,
    phase: 1,
    maxPhases: spec.maxPhases,
    phaseThresholdsBp: [...spec.phaseThresholdsBp],
    turnsSinceCharge: 0,
    summonCount: 0,
    charge: null,
  };
}

export function clearBossChargeIfDefeated(
  bossState: BossBattleState,
  enemies: readonly CreatureInstance[],
): BossBattleState {
  const bossIdx = findBossIndex(enemies, bossState.bossUid);
  const boss = bossIdx >= 0 ? enemies[bossIdx] : undefined;
  if (!isLivingUnit(boss)) {
    if (bossState.charge == null && bossState.turnsSinceCharge === 0) {
      return bossState;
    }
    return {
      ...bossState,
      turnsSinceCharge: 0,
      charge: null,
    };
  }
  return bossState;
}

export function getNextBossPhaseThresholdHp(
  boss: CreatureInstance,
  bossState: BossBattleState,
): number | null {
  if (
    !isUnitObject(boss) ||
    bossState == null ||
    typeof bossState !== 'object' ||
    boss.uid !== bossState.bossUid ||
    !Number.isInteger(bossState.phase) ||
    bossState.phase < 1 ||
    bossState.phase >= bossState.maxPhases
  ) {
    return null;
  }
  const spec = getBossArchetypeSpec(bossState.archetypeId);
  if (
    spec === undefined ||
    !Array.isArray(spec.phaseTransitions) ||
    !spec.phaseTransitions.some(
      (transition) => transition != null && transition.phase === bossState.phase + 1,
    )
  ) {
    return null;
  }
  const safeMaxHp = clampNonNegInt(boss.maxHp, MAX_SAFE_BOSS_STAT);
  if (safeMaxHp <= 1) {
    return null;
  }
  if (!Array.isArray(bossState.phaseThresholdsBp)) {
    return null;
  }
  const thresholdBp = bossState.phaseThresholdsBp[bossState.phase - 1];
  if (thresholdBp === undefined || !Number.isFinite(thresholdBp)) {
    return null;
  }
  const safeBp = Math.floor(thresholdBp);
  if (safeBp <= 0 || safeBp >= BP_UNIT) {
    return null;
  }
  return Math.max(1, Math.floor((safeMaxHp * safeBp) / BP_UNIT));
}

export function getBossHpFloor(
  bossState: BossBattleState | undefined,
  enemies: readonly CreatureInstance[],
): BossHpFloor | undefined {
  if (bossState == null || typeof bossState !== 'object') {
    return undefined;
  }
  const bossIdx = findBossIndex(enemies, bossState.bossUid);
  const boss = bossIdx >= 0 ? enemies[bossIdx] : undefined;
  if (!isLivingUnit(boss)) {
    return undefined;
  }
  const thresholdHp = getNextBossPhaseThresholdHp(boss, bossState);
  if (thresholdHp === null) {
    return undefined;
  }
  const safeBossHp = clampNonNegInt(boss.hp, MAX_SAFE_BOSS_STAT);
  return { uid: bossState.bossUid, minHp: Math.min(safeBossHp, thresholdHp) };
}

export function clampBossHpToNextThreshold(
  prevHp: number,
  candidateHp: number,
  boss: CreatureInstance,
  bossState: BossBattleState,
): ClampBossHpResult {
  const safePrevHp = clampNonNegInt(prevHp, MAX_SAFE_BOSS_STAT);
  const safeCandidateHp = clampNonNegInt(candidateHp, MAX_SAFE_BOSS_STAT);
  const thresholdHp = getNextBossPhaseThresholdHp(boss, bossState);
  if (thresholdHp !== null) {
    if (safePrevHp > thresholdHp && safeCandidateHp <= thresholdHp) {
      return {
        hp: thresholdHp,
        crossedThreshold: true,
      };
    }
    if (safePrevHp <= thresholdHp && safeCandidateHp < safePrevHp) {
      return {
        hp: safePrevHp,
        crossedThreshold: false,
      };
    }
  }
  return {
    hp: safeCandidateHp,
    crossedThreshold: false,
  };
}

export function evaluateBossChargeInterrupt(
  params: EvaluateBossChargeInterruptParams,
): EvaluateBossChargeInterruptResult {
  const { bossState, enemies } = params;
  const charge = bossState.charge;
  if (charge == null) {
    return {
      bossState,
      enemies,
      interrupted: false,
      events: [],
      selfDamage: 0,
    };
  }

  const bossIdx = findBossIndex(enemies, bossState.bossUid);
  const boss = bossIdx >= 0 ? enemies[bossIdx] : undefined;
  if (!isLivingUnit(boss)) {
    return {
      bossState: clearBossChargeIfDefeated(bossState, enemies),
      enemies,
      interrupted: false,
      events: [],
      selfDamage: 0,
    };
  }

  if (!Array.isArray(charge.interruptKinds)) {
    return {
      bossState,
      enemies,
      interrupted: false,
      events: [],
      selfDamage: 0,
    };
  }

  let triggeredReason: BossInterruptKind | null = null;
  for (const kind of charge.interruptKinds) {
    if (kind === 'shield_break') {
      if (params.bossShieldBrokenThisAction) {
        triggeredReason = kind;
        break;
      }
    } else if (kind === 'counter_element') {
      if (params.counterElementHitThisAction) {
        triggeredReason = kind;
        break;
      }
    } else if (kind === 'min_weakness') {
      const rawMinWeakness =
        charge.interruptMinWeakness !== undefined && Number.isFinite(charge.interruptMinWeakness)
          ? Math.floor(charge.interruptMinWeakness)
          : 2;
      const requiredWeakness = Math.max(1, Math.min(MAX_VALID_WEAKNESS_STACKS, rawMinWeakness));
      if (
        params.weaknessAppliedThisAction !== false &&
        getStatusStacks(boss, STATUS_WEAKNESS) >= requiredWeakness
      ) {
        triggeredReason = kind;
        break;
      }
    } else if (kind === 'charge_lock') {
      if (
        params.chargeLockAppliedThisAction !== false &&
        getStatusStacks(boss, STATUS_CHARGE_LOCK) > 0
      ) {
        triggeredReason = kind;
        break;
      }
    } else if (kind === 'clear_adds') {
      const livingAdds = Array.isArray(enemies)
        ? enemies.filter(
            (enemy) => isLivingUnit(enemy) && enemy.uid !== bossState.bossUid,
          ).length
        : 0;
      if (params.addDefeatedThisAction !== false && livingAdds === 0) {
        triggeredReason = kind;
        break;
      }
    }
  }

  if (triggeredReason === null) {
    return {
      bossState,
      enemies,
      interrupted: false,
      events: [],
      selfDamage: 0,
    };
  }

  const safeBossHp = clampNonNegInt(boss.hp, MAX_SAFE_BOSS_STAT);
  const safeMaxHp = clampNonNegInt(boss.maxHp, MAX_SAFE_BOSS_STAT);
  const safeBacklashBp = clampNonNegInt(charge.backlashDamageBp, BP_UNIT);
  const rawSelfDamage =
    safeBacklashBp > 0
      ? Math.max(1, Math.floor((safeMaxHp * safeBacklashBp) / BP_UNIT))
      : 0;
  const hasPendingPhase = getNextBossPhaseThresholdHp(boss, bossState) !== null;
  const minBacklashHp = hasPendingPhase ? 1 : 0;
  const candidateHp = Math.max(minBacklashHp, safeBossHp - rawSelfDamage);
  const clamped = clampBossHpToNextThreshold(safeBossHp, candidateHp, boss, bossState);
  const nextHp = clamped.hp;
  const selfDamage = Math.max(0, safeBossHp - nextHp);

  let updatedBoss: CreatureInstance = {
    ...boss,
    hp: nextHp,
  };
  let weaknessApplied = 0;
  let vulnerableApplied = 0;
  if (nextHp > 0) {
    if (charge.backlashWeakness > 0) {
      const weakMutation = addStatusStacks(updatedBoss, STATUS_WEAKNESS, charge.backlashWeakness);
      updatedBoss = weakMutation.updatedUnit;
      weaknessApplied = weakMutation.addedStacks;
    }
    if (charge.backlashVulnerable > 0) {
      const vulnMutation = addStatusStacks(
        updatedBoss,
        STATUS_VULNERABLE,
        charge.backlashVulnerable,
      );
      updatedBoss = vulnMutation.updatedUnit;
      vulnerableApplied = vulnMutation.addedStacks;
    }
  }

  const nextEnemies = enemies.map((enemy, idx) => (idx === bossIdx ? updatedBoss : enemy));
  const nextBossState: BossBattleState = {
    ...bossState,
    turnsSinceCharge: 0,
    charge: null,
  };
  const interruptEvent: BossSimEvent = {
    type: 'boss_charge_interrupted',
    bossUid: bossState.bossUid,
    ultimateId: charge.ultimateId,
    reason: triggeredReason,
    selfDamage,
    weaknessApplied,
    vulnerableApplied,
    phase: bossState.phase,
  };

  return {
    bossState: nextBossState,
    enemies: nextEnemies,
    interrupted: true,
    events: [interruptEvent],
    selfDamage,
  };
}

export function applyBossPhaseTransitionIfNeeded(
  params: ApplyBossPhaseTransitionParams,
): ApplyBossPhaseTransitionResult {
  const { bossState, enemies } = params;
  const bossIdx = findBossIndex(enemies, bossState.bossUid);
  const boss = bossIdx >= 0 ? enemies[bossIdx] : undefined;
  if (!isLivingUnit(boss)) {
    return {
      bossState: clearBossChargeIfDefeated(bossState, enemies),
      enemies,
      transitioned: false,
      events: [],
      summonedSpeciesId: null,
    };
  }

  const safeBossHp = clampNonNegInt(boss.hp, MAX_SAFE_BOSS_STAT);
  const thresholdHp = getNextBossPhaseThresholdHp(boss, bossState);
  if (thresholdHp === null || safeBossHp > thresholdHp) {
    return {
      bossState,
      enemies,
      transitioned: false,
      events: [],
      summonedSpeciesId: null,
    };
  }

  const spec = getBossArchetypeSpec(bossState.archetypeId);
  if (spec === undefined) {
    return {
      bossState,
      enemies,
      transitioned: false,
      events: [],
      summonedSpeciesId: null,
    };
  }

  if (bossState.phase !== 1 && bossState.phase !== 2) {
    return {
      bossState,
      enemies,
      transitioned: false,
      events: [],
      summonedSpeciesId: null,
    };
  }
  const fromPhase: 1 | 2 = bossState.phase;
  const toPhase: 2 | 3 = fromPhase === 1 ? 2 : 3;
  const transition = Array.isArray(spec.phaseTransitions)
    ? spec.phaseTransitions.find((item) => item != null && item.phase === toPhase)
    : undefined;
  if (transition === undefined) {
    return {
      bossState,
      enemies,
      transitioned: false,
      events: [],
      summonedSpeciesId: null,
    };
  }

  let updatedBoss: CreatureInstance = boss;
  if (transition.cleanseDebuffs) {
    for (const statusId of PHASE_CLEANSE_STATUS_IDS) {
      updatedBoss = setStatusStacks(updatedBoss, statusId, 0);
    }
    const preservedVuln = clampNonNegInt(
      params.preserveVulnerableStacks ?? 0,
      MAX_VALID_STATUS_STACKS,
    );
    if (preservedVuln > 0) {
      updatedBoss = setStatusStacks(updatedBoss, STATUS_VULNERABLE, preservedVuln);
    }
  }

  const existingCharge = bossState.charge;
  const nextPhaseChargeSpec = spec.phaseCharges[toPhase];
  const carriedCharge: BossChargeState | null =
    existingCharge != null && nextPhaseChargeSpec !== undefined
      ? {
          ultimateId: nextPhaseChargeSpec.ultimateId,
          element: nextPhaseChargeSpec.element,
          targetRow: nextPhaseChargeSpec.targetRow,
          basePower: nextPhaseChargeSpec.basePower,
          pierceShield: nextPhaseChargeSpec.pierceShield,
          remainingTurns: Math.max(
            1,
            Math.min(
              clampNonNegInt(existingCharge.remainingTurns, MAX_VALID_CHARGE_TURNS),
              nextPhaseChargeSpec.chargeTurns,
            ),
          ),
          totalTurns: nextPhaseChargeSpec.chargeTurns,
          interruptKinds: [...nextPhaseChargeSpec.interruptKinds],
          ...(nextPhaseChargeSpec.interruptKinds.includes('min_weakness') &&
          nextPhaseChargeSpec.interruptMinWeakness !== undefined &&
          nextPhaseChargeSpec.interruptMinWeakness > 0
            ? { interruptMinWeakness: nextPhaseChargeSpec.interruptMinWeakness }
            : {}),
          backlashDamageBp: nextPhaseChargeSpec.backlashDamageBp,
          backlashWeakness: nextPhaseChargeSpec.backlashWeakness,
          backlashVulnerable: nextPhaseChargeSpec.backlashVulnerable,
          ...(nextPhaseChargeSpec.applyCorrode !== undefined && nextPhaseChargeSpec.applyCorrode > 0
            ? { applyCorrode: nextPhaseChargeSpec.applyCorrode }
            : {}),
          ...(nextPhaseChargeSpec.applySeal !== undefined && nextPhaseChargeSpec.applySeal > 0
            ? { applySeal: nextPhaseChargeSpec.applySeal }
            : {}),
          ...(nextPhaseChargeSpec.applyWeakness !== undefined &&
          nextPhaseChargeSpec.applyWeakness > 0
            ? { applyWeakness: nextPhaseChargeSpec.applyWeakness }
            : {}),
          ...(nextPhaseChargeSpec.applyVulnerable !== undefined &&
          nextPhaseChargeSpec.applyVulnerable > 0
            ? { applyVulnerable: nextPhaseChargeSpec.applyVulnerable }
            : {}),
          ...(nextPhaseChargeSpec.applySelfEmber !== undefined &&
          nextPhaseChargeSpec.applySelfEmber > 0
            ? { applySelfEmber: nextPhaseChargeSpec.applySelfEmber }
            : {}),
        }
      : null;

  const targetShield = clampNonNegInt(transition.shieldGain, MAX_SAFE_BOSS_STAT);
  const spdDelta = clampNonNegInt(transition.spdDelta, MAX_SAFE_BOSS_STAT);
  const defDelta = clampNonNegInt(transition.defDelta ?? 0, MAX_SAFE_BOSS_STAT);
  const currentBossShield = normalizeBossShield(updatedBoss.shield);
  const currentBossSpd = clampNonNegInt(updatedBoss.spd, MAX_SAFE_BOSS_STAT);
  const currentBossDef = clampNonNegInt(updatedBoss.def, MAX_SAFE_BOSS_STAT);
  const nextBossShield =
    existingCharge != null && carriedCharge === null
      ? Math.min(MAX_SAFE_BOSS_STAT, targetShield)
      : Math.min(MAX_SAFE_BOSS_STAT, Math.max(currentBossShield, targetShield));
  const nextBossSpd = Math.min(MAX_SAFE_BOSS_STAT, currentBossSpd + spdDelta);
  const nextBossDef = Math.min(MAX_SAFE_BOSS_STAT, currentBossDef + defDelta);
  const actualSpdDelta = nextBossSpd - currentBossSpd;

  updatedBoss = {
    ...updatedBoss,
    shield: nextBossShield,
    spd: nextBossSpd,
    def: nextBossDef,
  };

  let elementShiftEvent: BossSimEvent | null = null;
  if (
    transition.shiftElementTo !== undefined &&
    updatedBoss.element !== transition.shiftElementTo
  ) {
    const fromElement = updatedBoss.element;
    updatedBoss = {
      ...updatedBoss,
      element: transition.shiftElementTo,
    };
    elementShiftEvent = {
      type: 'boss_element_shifted',
      bossUid: bossState.bossUid,
      fromElement,
      toElement: transition.shiftElementTo,
      phase: toPhase,
    };
  }

  if (transition.phaseSkillIds !== undefined && transition.phaseSkillIds.length > 0) {
    updatedBoss = {
      ...updatedBoss,
      skillIds: [...transition.phaseSkillIds],
    };
  }
  if (transition.selfEmberGain !== undefined && transition.selfEmberGain > 0) {
    const emberGain = clampNonNegInt(transition.selfEmberGain, MAX_VALID_STATUS_STACKS);
    if (emberGain > 0) {
      updatedBoss = addStatusStacks(updatedBoss, STATUS_EMBER, emberGain).updatedUnit;
    }
  }
  if (transition.maxSelfEmber !== undefined) {
    const emberCap = clampNonNegInt(transition.maxSelfEmber, MAX_VALID_STATUS_STACKS);
    if (getStatusStacks(updatedBoss, STATUS_EMBER) > emberCap) {
      updatedBoss = setStatusStacks(updatedBoss, STATUS_EMBER, emberCap);
    }
  }

  let nextEnemies = enemies.map((enemy, idx) => (idx === bossIdx ? updatedBoss : enemy));
  const currentSummonCount = clampNonNegInt(bossState.summonCount, MAX_VALID_SUMMON_COUNT);
  let nextSummonCount = currentSummonCount;
  let summonedSpeciesId: string | null = null;
  let summonEvent: BossSimEvent | null = null;

  if (transition.summon !== undefined) {
    const livingCount = nextEnemies.filter((enemy) => isLivingUnit(enemy)).length;
    const summonSpecies = Array.isArray(params.content?.species)
      ? params.content.species.find(
          (sp) =>
            sp != null &&
            typeof sp === 'object' &&
            !Array.isArray(sp) &&
            sp.id === transition.summon?.speciesId,
        )
      : undefined;

    if (
      livingCount < MAX_LIVING_BOSS_ENEMIES &&
      nextEnemies.length < MAX_BATTLE_ENEMIES &&
      currentSummonCount < MAX_VALID_SUMMON_COUNT &&
      summonSpecies !== undefined
    ) {
      const nextSummonOrdinal = currentSummonCount + 1;
      const usedUids = new Set<string>();
      for (const enemy of nextEnemies) {
        if (isUnitObject(enemy) && typeof enemy.uid === 'string') {
          usedUids.add(enemy.uid);
        }
      }
      const created = createSummonedReinforcement(
        summonSpecies,
        updatedBoss,
        transition.summon.scaleRatioBp,
        params.floor,
        params.nextUidSeed(),
        nextSummonOrdinal,
        usedUids,
      );
      nextEnemies = [...nextEnemies, created.unit];
      nextSummonCount = nextSummonOrdinal;
      summonedSpeciesId = created.unit.speciesId;
      summonEvent = {
        type: 'boss_summoned',
        bossUid: bossState.bossUid,
        summonedUid: created.unit.uid,
        speciesId: created.unit.speciesId,
        row: 'back',
        scaleBp: created.scaleBp,
      };
    } else {
      const fallbackShield = clampNonNegInt(
        transition.summon.fallbackAllShield,
        MAX_SAFE_BOSS_STAT,
      );
      if (fallbackShield > 0) {
        nextEnemies = nextEnemies.map((enemy) =>
          isLivingUnit(enemy)
            ? {
                ...enemy,
                shield: Math.min(
                  MAX_SAFE_BOSS_STAT,
                  normalizeBossShield(enemy.shield) + fallbackShield,
                ),
              }
            : enemy,
        );
      }
    }
  }

  const finalBoss = nextEnemies[bossIdx];
  const totalBossShieldGained = isUnitObject(finalBoss)
    ? Math.max(
        0,
        normalizeBossShield(finalBoss.shield) - normalizeBossShield(boss.shield),
      )
    : 0;

  const events: BossSimEvent[] = [
    {
      type: 'boss_phase_changed',
      bossUid: bossState.bossUid,
      archetypeId: bossState.archetypeId,
      fromPhase,
      toPhase,
      shieldGained: totalBossShieldGained,
      spdDelta: actualSpdDelta,
    },
  ];
  if (elementShiftEvent !== null) {
    events.push(elementShiftEvent);
  }
  if (summonEvent !== null) {
    events.push(summonEvent);
  }

  const entryTurnsSinceCharge =
    carriedCharge !== null
      ? bossState.turnsSinceCharge
      : transition.chargeOnEnter === true && nextPhaseChargeSpec !== undefined
        ? Math.max(0, clampNonNegInt(nextPhaseChargeSpec.chargeCadenceTurns, MAX_VALID_COUNTER) - 1)
        : 0;

  const nextBossState: BossBattleState = {
    ...bossState,
    phase: toPhase,
    turnsSinceCharge: entryTurnsSinceCharge,
    summonCount: nextSummonCount,
    charge: carriedCharge,
  };

  return {
    bossState: nextBossState,
    enemies: nextEnemies,
    transitioned: true,
    events,
    summonedSpeciesId,
  };
}

export function isBossReleasingUltimateThisTurn(
  bossState: BossBattleState | undefined,
  enemies?: readonly CreatureInstance[],
): boolean {
  if (
    bossState == null ||
    typeof bossState !== 'object' ||
    bossState.charge == null ||
    bossState.charge.remainingTurns !== 1
  ) {
    return false;
  }
  if (enemies !== undefined) {
    const bossIdx = findBossIndex(enemies, bossState.bossUid);
    const boss = bossIdx >= 0 ? enemies[bossIdx] : undefined;
    if (!isLivingUnit(boss)) {
      return false;
    }
  }
  return true;
}

export function resolveBossUltimateExecution(
  params: ResolveBossUltimateParams,
): ResolveBossUltimateResult {
  const { bossState, enemies, partyMembers, activeIndex } = params;
  const bossIdx = findBossIndex(enemies, bossState.bossUid);
  const boss = bossIdx >= 0 ? enemies[bossIdx] : undefined;
  const bossSpeciesId = isUnitObject(boss) ? boss.speciesId : '';

  if (!isLivingUnit(boss)) {
    return {
      bossState: clearBossChargeIfDefeated(bossState, enemies),
      enemies,
      partyMembers,
      damageTaken: 0,
      creaturesLost: 0,
      activeFainted: false,
      damagedTargetIndices: [],
      brokenTargetIndices: [],
      events: [],
      bossSpeciesId,
    };
  }

  const charge = bossState.charge;
  if (
    charge == null ||
    charge.remainingTurns !== 1 ||
    !Array.isArray(partyMembers) ||
    !partyMembers.some((member) => isLivingUnit(member))
  ) {
    return {
      bossState,
      enemies,
      partyMembers,
      damageTaken: 0,
      creaturesLost: 0,
      activeFainted: false,
      damagedTargetIndices: [],
      brokenTargetIndices: [],
      events: [],
      bossSpeciesId,
    };
  }

  const activeMember = partyMembers[activeIndex];
  const hasLivingActive = isLivingUnit(activeMember);

  const targetPlan: Array<{ readonly index: number; readonly rowWeightBp: number }> = [];
  if (charge.targetRow === 'all') {
    if (hasLivingActive) {
      targetPlan.push({ index: activeIndex, rowWeightBp: FRONT_ROW_DAMAGE_BP });
    }
    const benchRowWeightBp = hasLivingActive ? BACK_ROW_DAMAGE_BP : FRONT_ROW_DAMAGE_BP;
    for (let idx = 0; idx < partyMembers.length; idx += 1) {
      if (idx === activeIndex) {
        continue;
      }
      const member = partyMembers[idx];
      if (isLivingUnit(member)) {
        targetPlan.push({ index: idx, rowWeightBp: benchRowWeightBp });
      }
    }
  } else if (charge.targetRow === 'front') {
    if (hasLivingActive) {
      targetPlan.push({ index: activeIndex, rowWeightBp: FRONT_ROW_DAMAGE_BP });
    } else {
      const firstLiving = partyMembers.findIndex((member) => isLivingUnit(member));
      if (firstLiving >= 0) {
        targetPlan.push({ index: firstLiving, rowWeightBp: FRONT_ROW_DAMAGE_BP });
      }
    }
  } else {
    let benchTargetIdx = -1;
    for (let idx = 0; idx < partyMembers.length; idx += 1) {
      if (idx !== activeIndex && isLivingUnit(partyMembers[idx])) {
        benchTargetIdx = idx;
        break;
      }
    }
    if (benchTargetIdx >= 0) {
      targetPlan.push({ index: benchTargetIdx, rowWeightBp: FRONT_ROW_DAMAGE_BP });
    } else if (hasLivingActive) {
      targetPlan.push({ index: activeIndex, rowWeightBp: FRONT_ROW_DAMAGE_BP });
    }
  }

  const nextPartyMembers = [...partyMembers];
  const events: BossUltimateSimEvent[] = [];
  const damagedTargetIndices: number[] = [];
  const brokenTargetIndices: number[] = [];
  let damageTaken = 0;
  let creaturesLost = 0;
  let activeFainted = false;
  const bossWeakness = getStatusStacks(boss, STATUS_WEAKNESS);
  const bossEmberStacks = getStatusStacks(boss, STATUS_EMBER);

  for (const planned of targetPlan) {
    const target = nextPartyMembers[planned.index];
    if (!isLivingUnit(target)) {
      continue;
    }

    const calc = computeIntegerSkillDamage({
      attackerAtk: boss.atk,
      skillPower: 100,
      basePower: charge.basePower,
      powerScaleBp: boss.powerScaleBp ?? BP_UNIT,
      attackElement: charge.element,
      defenderDef: target.def,
      defenderElement: target.element,
      defenderRow: target.row,
      rowWeightBp: planned.rowWeightBp,
      defenderCorrodeStacks: getStatusStacks(target, STATUS_CORRODE),
      defenderVulnerableStacks: getStatusStacks(target, STATUS_VULNERABLE),
      attackerWeaknessStacks: bossWeakness,
      attackerClan: boss.clan,
      attackerHp: boss.hp,
      attackerMaxHp: boss.maxHp,
      attackerEmberStacks: bossEmberStacks,
      defenseBp: params.defenseBp,
    });

    const safeShield = normalizeBossShield(target.shield);
    const safeHp = clampNonNegInt(target.hp, MAX_SAFE_BOSS_STAT);
    const safeTotalDamage = clampNonNegInt(calc.totalDamage, Number.MAX_SAFE_INTEGER);
    const blockedByShield = charge.pierceShield ? 0 : Math.min(safeShield, safeTotalDamage);
    const nextShield = safeShield - blockedByShield;
    const hpDamage = Math.min(safeHp, safeTotalDamage - blockedByShield);
    const nextHp = safeHp - hpDamage;
    const shieldBroken = !charge.pierceShield && safeShield > 0 && nextShield === 0;
    const fainted = safeHp > 0 && nextHp === 0;

    damageTaken += hpDamage;

    let updatedTarget: CreatureInstance = {
      ...target,
      shield: nextShield,
      hp: nextHp,
    };

    events.push({
      type: 'attack_resolved',
      actorUid: boss.uid,
      targetUid: target.uid,
      skillId: charge.ultimateId,
      damage: hpDamage,
      relation: calc.relation,
      isCrit: false,
      blockedByShield,
    });

    if (shieldBroken) {
      brokenTargetIndices.push(planned.index);
      events.push({
        type: 'shield_broken',
        targetUid: target.uid,
      });
    }

    if (fainted) {
      creaturesLost += 1;
      if (planned.index === activeIndex) {
        activeFainted = true;
      }
      events.push({
        type: 'unit_fainted',
        uid: target.uid,
        side: 'player',
      });
    } else if (updatedTarget.hp > 0) {
      if (hpDamage > 0) {
        damagedTargetIndices.push(planned.index);
      }
      updatedTarget = applyUltimateStatusToTarget(
        updatedTarget,
        STATUS_CORRODE,
        charge.applyCorrode,
        events,
      );
      updatedTarget = applyUltimateStatusToTarget(
        updatedTarget,
        STATUS_SEAL,
        charge.applySeal,
        events,
      );
      updatedTarget = applyUltimateStatusToTarget(
        updatedTarget,
        STATUS_WEAKNESS,
        charge.applyWeakness,
        events,
      );
      updatedTarget = applyUltimateStatusToTarget(
        updatedTarget,
        STATUS_VULNERABLE,
        charge.applyVulnerable,
        events,
      );
    }

    nextPartyMembers[planned.index] = updatedTarget;
  }

  let nextEnemies = enemies;
  if (charge.applySelfEmber !== undefined && charge.applySelfEmber > 0) {
    const emberMutation = addStatusStacks(boss, STATUS_EMBER, charge.applySelfEmber);
    if (emberMutation.addedStacks > 0) {
      nextEnemies = enemies.map((enemy, idx) =>
        idx === bossIdx ? emberMutation.updatedUnit : enemy,
      );
      events.push({
        type: 'status_applied',
        targetUid: boss.uid,
        statusId: STATUS_EMBER,
        stacks: emberMutation.addedStacks,
      });
    }
  }

  events.push({
    type: 'boss_ultimate_unleashed',
    bossUid: bossState.bossUid,
    ultimateId: charge.ultimateId,
    element: charge.element,
    totalDamage: damageTaken,
    targetsHit: targetPlan.length,
    phase: bossState.phase,
    targetRow: charge.targetRow,
  });

  const nextBossState: BossBattleState = {
    ...bossState,
    turnsSinceCharge: 0,
    charge: null,
  };

  return {
    bossState: nextBossState,
    enemies: nextEnemies,
    partyMembers: nextPartyMembers,
    damageTaken,
    creaturesLost,
    activeFainted,
    damagedTargetIndices,
    brokenTargetIndices,
    events,
    bossSpeciesId,
  };
}

export function advanceBossTurnEnd(params: AdvanceBossTurnEndParams): AdvanceBossTurnEndResult {
  const { bossState, enemies } = params;
  const bossIdx = findBossIndex(enemies, bossState.bossUid);
  const boss = bossIdx >= 0 ? enemies[bossIdx] : undefined;
  const bossDefeated = isUnitObject(boss) && Number.isFinite(boss.hp) && boss.hp <= 0;
  if (!isLivingUnit(boss)) {
    let nextEnemies = enemies;
    const collapseEvents: BossTurnEndSimEvent[] = [];
    if (bossDefeated && Array.isArray(enemies)) {
      let collapsed = false;
      const hasValidBossUid = isValidNonEmptyId(bossState.bossUid);
      const mapped = enemies.map((enemy, idx) => {
        if (
          !isLivingUnit(enemy) ||
          idx === bossIdx ||
          (hasValidBossUid && enemy.uid === bossState.bossUid)
        ) {
          return enemy;
        }
        const safeEnemyShield = clampNonNegInt(enemy.shield, MAX_SAFE_BOSS_STAT);
        const hasMalformedShield =
          !Number.isFinite(enemy.shield) ||
          (safeEnemyShield === 0 && (enemy.shield !== 0 || Object.is(enemy.shield, -0)));
        const existingVuln = getStatusStacks(enemy, STATUS_VULNERABLE);
        if (safeEnemyShield <= 0 && !hasMalformedShield && existingVuln >= 2) {
          return enemy;
        }
        collapsed = true;
        const hasValidEnemyUid = isValidNonEmptyId(enemy.uid);
        if (safeEnemyShield > 0 && hasValidEnemyUid) {
          collapseEvents.push({
            type: 'shield_broken',
            targetUid: enemy.uid,
          });
        }
        if (existingVuln < 2 && hasValidEnemyUid) {
          collapseEvents.push({
            type: 'status_applied',
            targetUid: enemy.uid,
            statusId: STATUS_VULNERABLE,
            stacks: 2 - existingVuln,
          });
        }
        const stripped: CreatureInstance =
          safeEnemyShield > 0 || hasMalformedShield ? { ...enemy, shield: 0 } : enemy;
        return existingVuln < 2 ? setStatusStacks(stripped, STATUS_VULNERABLE, 2) : stripped;
      });
      if (collapsed) {
        nextEnemies = mapped;
      }
    }
    return {
      bossState: clearBossChargeIfDefeated(bossState, enemies),
      enemies: nextEnemies,
      events: collapseEvents,
    };
  }

  const specForCap = getBossArchetypeSpec(bossState.archetypeId);
  const activePhaseTrans = Array.isArray(specForCap?.phaseTransitions)
    ? specForCap.phaseTransitions.find((t) => t != null && t.phase === bossState.phase)
    : undefined;
  let cappedBoss = boss;
  let workingEnemies = enemies;
  if (activePhaseTrans?.maxSelfEmber !== undefined) {
    const emberCap = clampNonNegInt(activePhaseTrans.maxSelfEmber, MAX_VALID_STATUS_STACKS);
    if (getStatusStacks(cappedBoss, STATUS_EMBER) > emberCap) {
      cappedBoss = setStatusStacks(cappedBoss, STATUS_EMBER, emberCap);
      workingEnemies = enemies.map((enemy, idx) => (idx === bossIdx ? cappedBoss : enemy));
    }
  }

  if (bossState.charge != null) {
    const currentRemaining = clampNonNegInt(
      bossState.charge.remainingTurns,
      MAX_VALID_CHARGE_TURNS,
    );
    if (currentRemaining > 1) {
      return {
        bossState: {
          ...bossState,
          charge: {
            ...bossState.charge,
            remainingTurns: currentRemaining - 1,
          },
        },
        enemies: workingEnemies,
        events: [],
      };
    }
    return {
      bossState: {
        ...bossState,
        turnsSinceCharge: 0,
        charge: null,
      },
      enemies: workingEnemies,
      events: [],
    };
  }

  const safeTurn = clampNonNegInt(params.battleTurn, MAX_VALID_COUNTER);
  const safeTurnsSinceCharge = clampNonNegInt(bossState.turnsSinceCharge, MAX_VALID_COUNTER);
  const nextTurnsSinceCharge = Math.min(MAX_VALID_COUNTER, safeTurnsSinceCharge + 1);
  const spec = specForCap;
  const chargeSpec = spec?.phaseCharges[bossState.phase];

  if (chargeSpec === undefined) {
    return {
      bossState: {
        ...bossState,
        turnsSinceCharge: nextTurnsSinceCharge,
      },
      enemies: workingEnemies,
      events: [],
    };
  }

  const shouldStartCharge =
    chargeSpec.firstChargeTurn !== undefined && safeTurn < chargeSpec.firstChargeTurn
      ? false
      : (chargeSpec.firstChargeTurn !== undefined && safeTurn === chargeSpec.firstChargeTurn) ||
        nextTurnsSinceCharge >= chargeSpec.chargeCadenceTurns;

  if (!shouldStartCharge) {
    return {
      bossState: {
        ...bossState,
        turnsSinceCharge: nextTurnsSinceCharge,
      },
      enemies: workingEnemies,
      events: [],
    };
  }

  const targetShield = clampNonNegInt(chargeSpec.chargeShieldGain, MAX_SAFE_BOSS_STAT);
  const safeBossShield = normalizeBossShield(cappedBoss.shield);
  const nextShield = Math.min(MAX_SAFE_BOSS_STAT, Math.max(safeBossShield, targetShield));
  const actualShieldGained = nextShield - safeBossShield;
  const shieldChanged =
    actualShieldGained > 0 ||
    cappedBoss.shield !== nextShield ||
    Object.is(cappedBoss.shield, -0);
  const updatedBoss: CreatureInstance = shieldChanged
    ? { ...cappedBoss, shield: nextShield }
    : cappedBoss;
  const nextEnemies = shieldChanged
    ? workingEnemies.map((enemy, idx) => (idx === bossIdx ? updatedBoss : enemy))
    : workingEnemies;

  const nextCharge: BossChargeState = {
    ultimateId: chargeSpec.ultimateId,
    element: chargeSpec.element,
    targetRow: chargeSpec.targetRow,
    basePower: chargeSpec.basePower,
    pierceShield: chargeSpec.pierceShield,
    remainingTurns: chargeSpec.chargeTurns,
    totalTurns: chargeSpec.chargeTurns,
    interruptKinds: [...chargeSpec.interruptKinds],
    ...(chargeSpec.interruptKinds.includes('min_weakness') &&
    chargeSpec.interruptMinWeakness !== undefined &&
    chargeSpec.interruptMinWeakness > 0
      ? { interruptMinWeakness: chargeSpec.interruptMinWeakness }
      : {}),
    backlashDamageBp: chargeSpec.backlashDamageBp,
    backlashWeakness: chargeSpec.backlashWeakness,
    backlashVulnerable: chargeSpec.backlashVulnerable,
    ...(chargeSpec.applyCorrode !== undefined && chargeSpec.applyCorrode > 0
      ? { applyCorrode: chargeSpec.applyCorrode }
      : {}),
    ...(chargeSpec.applySeal !== undefined && chargeSpec.applySeal > 0
      ? { applySeal: chargeSpec.applySeal }
      : {}),
    ...(chargeSpec.applyWeakness !== undefined && chargeSpec.applyWeakness > 0
      ? { applyWeakness: chargeSpec.applyWeakness }
      : {}),
    ...(chargeSpec.applyVulnerable !== undefined && chargeSpec.applyVulnerable > 0
      ? { applyVulnerable: chargeSpec.applyVulnerable }
      : {}),
    ...(chargeSpec.applySelfEmber !== undefined && chargeSpec.applySelfEmber > 0
      ? { applySelfEmber: chargeSpec.applySelfEmber }
      : {}),
  };

  const startedEvent: BossSimEvent = {
    type: 'boss_charge_started',
    bossUid: bossState.bossUid,
    ultimateId: nextCharge.ultimateId,
    element: nextCharge.element,
    remainingTurns: nextCharge.remainingTurns,
    shieldGained: actualShieldGained,
    interruptKinds: [...nextCharge.interruptKinds],
  };

  return {
    bossState: {
      ...bossState,
      turnsSinceCharge: 0,
      charge: nextCharge,
    },
    enemies: nextEnemies,
    events: [startedEvent],
  };
}

/**
 * Multi-phase bosses cannot be pacted in an earlier phase (preventing Phase-1 pact skips).
 * Pact unlocks normally once the boss reaches its final phase (`phase >= maxPhases`).
 */
export function isBossPhaseLockedForPact(
  bossState: BossBattleState | undefined,
  target: CreatureInstance | null | undefined,
): boolean {
  return (
    bossState != null &&
    typeof bossState === 'object' &&
    !Array.isArray(bossState) &&
    target != null &&
    typeof target === 'object' &&
    !Array.isArray(target) &&
    typeof bossState.bossUid === 'string' &&
    bossState.bossUid.trim().length > 0 &&
    bossState.bossUid === target.uid &&
    Number.isFinite(bossState.phase) &&
    Number.isFinite(bossState.maxPhases) &&
    bossState.phase < bossState.maxPhases
  );
}
