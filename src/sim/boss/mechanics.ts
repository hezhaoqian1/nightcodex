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
const MAX_SAFE_PARTY_SCAN = 64;
const MAX_SAFE_ENEMY_SCAN = 64;
const MAX_SAFE_STATUSES_SCAN = 64;
const MAX_SAFE_SPECIES_SCAN = 4096;
const MAX_SAFE_INTERRUPT_KINDS_SCAN = 16;
const MAX_SAFE_SKILL_IDS_SCAN = 16;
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

function isNonArrayObject(value: unknown): value is Record<string, unknown> {
  if (value === null || value === undefined || typeof value !== 'object') {
    return false;
  }
  try {
    return !Array.isArray(value);
  } catch {
    return false;
  }
}

function safeIsArray(value: unknown): value is readonly unknown[] {
  if (value === null || value === undefined || typeof value !== 'object') {
    return false;
  }
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
}

function safeGetProp(obj: unknown, key: string): unknown {
  if (!isNonArrayObject(obj)) {
    return undefined;
  }
  try {
    return obj[key];
  } catch {
    return undefined;
  }
}

function safeReadArrayLength(value: unknown): number {
  if (!safeIsArray(value)) {
    return -1;
  }
  try {
    const len: unknown = value.length;
    if (typeof len !== 'number' || !Number.isInteger(len) || len < 0) {
      return -1;
    }
    return len;
  } catch {
    return -1;
  }
}

function safeReadArraySlot<T>(arr: readonly T[], index: number): T | undefined {
  try {
    return Object.prototype.hasOwnProperty.call(arr, index) ? arr[index] : undefined;
  } catch {
    return undefined;
  }
}

function copyBoundedArrayWithLength<T>(source: readonly T[], boundedLen: number): T[] {
  if (boundedLen <= 0) {
    return [];
  }
  const out: T[] = new Array<T>(boundedLen);
  for (let idx = 0; idx < boundedLen; idx += 1) {
    out[idx] = safeReadArraySlot(source, idx) as T;
  }
  return out;
}

function copyBoundedArray<T>(source: readonly T[], limit: number): T[] {
  const rawLen = safeReadArrayLength(source);
  if (rawLen <= 0) {
    return [];
  }
  return copyBoundedArrayWithLength(source, rawLen > limit ? limit : rawLen);
}

function replaceBoundedArraySlot<T>(
  source: readonly T[],
  replaceIndex: number,
  replacement: T,
  limit: number,
): T[] {
  const out = copyBoundedArray(source, limit);
  if (replaceIndex >= 0 && replaceIndex < out.length) {
    out[replaceIndex] = replacement;
  }
  return out;
}

function isValidElement(value: unknown): value is CreatureInstance['element'] {
  return (
    value === 'metal' ||
    value === 'wood' ||
    value === 'water' ||
    value === 'fire' ||
    value === 'earth'
  );
}

function normalizeBossPhase(value: unknown): BossBattleState['phase'] {
  return value === 1 || value === 2 || value === 3 ? value : 1;
}

function normalizeUltimateTargetRow(value: unknown): BossChargeState['targetRow'] {
  return value === 'all' || value === 'front' ? value : 'back';
}

function isValidStatusId(value: unknown): value is string {
  return isValidNonEmptyId(value);
}

function snapshotCanonicalStatusesMap(
  unit: CreatureInstance,
): Map<string, { stacks: number; duration: number }> {
  const byId = new Map<string, { stacks: number; duration: number }>();
  const rawStatuses = safeGetProp(unit, 'statuses');
  const rawLen = safeReadArrayLength(rawStatuses);
  if (rawLen <= 0) {
    return byId;
  }
  const scanLen = rawLen > MAX_SAFE_STATUSES_SCAN ? MAX_SAFE_STATUSES_SCAN : rawLen;
  for (let idx = 0; idx < scanLen; idx += 1) {
    const st = safeReadArraySlot(rawStatuses as readonly unknown[], idx);
    if (!isNonArrayObject(st)) {
      continue;
    }
    const stId = safeGetProp(st, 'id');
    if (!isValidStatusId(stId)) {
      continue;
    }
    const cap = stId === STATUS_PENDING_ECHO ? MAX_SAFE_BOSS_STAT : MAX_VALID_STATUS_STACKS;
    const snappedStacks = clampNonNegInt(safeGetProp(st, 'stacks'), cap);
    if (snappedStacks <= 0) {
      continue;
    }
    const snappedDuration = clampNonNegInt(safeGetProp(st, 'duration'), MAX_VALID_STATUS_STACKS);
    const existing = byId.get(stId);
    if (existing !== undefined) {
      existing.stacks = Math.min(cap, existing.stacks + snappedStacks);
      if (snappedDuration > existing.duration) {
        existing.duration = snappedDuration;
      }
    } else {
      byId.set(stId, { stacks: snappedStacks, duration: snappedDuration });
    }
  }
  return byId;
}

function materializeSortedStatuses(
  byId: ReadonlyMap<string, { readonly stacks: number; readonly duration: number }>,
): CreatureInstance['statuses'][number][] {
  const entries: CreatureInstance['statuses'][number][] = [];
  for (const [id, entry] of byId.entries()) {
    entries.push({
      id,
      stacks: entry.stacks,
      duration: entry.duration,
    });
  }
  entries.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return entries;
}

function safeGetStatusStacks(unit: CreatureInstance, statusId: string): number {
  if (!isUnitObject(unit) || !isValidStatusId(statusId)) {
    return 0;
  }
  if (statusId === STATUS_WEAKNESS) {
    return clampNonNegInt(safeGetProp(unit, 'weakness'), MAX_VALID_WEAKNESS_STACKS);
  }
  const rawStatuses = safeGetProp(unit, 'statuses');
  const rawLen = safeReadArrayLength(rawStatuses);
  if (rawLen <= 0) {
    return 0;
  }
  const cap = statusId === STATUS_PENDING_ECHO ? MAX_SAFE_BOSS_STAT : MAX_VALID_STATUS_STACKS;
  const scanLen = rawLen > MAX_SAFE_STATUSES_SCAN ? MAX_SAFE_STATUSES_SCAN : rawLen;
  let total = 0;
  for (let idx = 0; idx < scanLen; idx += 1) {
    const st = safeReadArraySlot(rawStatuses as readonly unknown[], idx);
    if (isNonArrayObject(st) && safeGetProp(st, 'id') === statusId) {
      total = Math.min(cap, total + clampNonNegInt(safeGetProp(st, 'stacks'), cap));
    }
  }
  return total;
}

function safeSetStatusStacks(
  unit: CreatureInstance,
  statusId: string,
  nextStacks: number,
): CreatureInstance {
  if (!isUnitObject(unit) || !isValidStatusId(statusId)) {
    return unit;
  }
  if (statusId === STATUS_WEAKNESS) {
    const clamped = clampNonNegInt(nextStacks, MAX_VALID_WEAKNESS_STACKS);
    const curWeakness = safeGetProp(unit, 'weakness');
    if (typeof curWeakness === 'number' && Object.is(curWeakness, clamped)) {
      return unit;
    }
    try {
      return { ...unit, weakness: clamped };
    } catch {
      return unit;
    }
  }
  const maxStacks =
    statusId === STATUS_PENDING_ECHO ? MAX_SAFE_BOSS_STAT : MAX_VALID_STATUS_STACKS;
  const clamped = clampNonNegInt(nextStacks, maxStacks);
  const byId = snapshotCanonicalStatusesMap(unit);
  if (clamped > 0) {
    byId.set(statusId, { stacks: clamped, duration: 0 });
  } else {
    byId.delete(statusId);
  }
  const nextStatuses = materializeSortedStatuses(byId);
  try {
    return { ...unit, statuses: nextStatuses };
  } catch {
    return unit;
  }
}

function safeAddStatusStacks(
  unit: CreatureInstance,
  statusId: string,
  delta: number,
): { readonly updatedUnit: CreatureInstance; readonly addedStacks: number; readonly totalStacks: number } {
  if (!isUnitObject(unit) || !isValidStatusId(statusId)) {
    return { updatedUnit: unit, addedStacks: 0, totalStacks: 0 };
  }
  if (statusId === STATUS_WEAKNESS) {
    const safeDelta = clampNonNegInt(delta, MAX_VALID_WEAKNESS_STACKS);
    const current = clampNonNegInt(safeGetProp(unit, 'weakness'), MAX_VALID_WEAKNESS_STACKS);
    if (safeDelta <= 0) {
      return { updatedUnit: unit, addedStacks: 0, totalStacks: current };
    }
    const nextTotal = Math.min(MAX_VALID_WEAKNESS_STACKS, current + safeDelta);
    const added = nextTotal - current;
    if (added <= 0) {
      return { updatedUnit: unit, addedStacks: 0, totalStacks: current };
    }
    try {
      return {
        updatedUnit: { ...unit, weakness: nextTotal },
        addedStacks: added,
        totalStacks: nextTotal,
      };
    } catch {
      return { updatedUnit: unit, addedStacks: 0, totalStacks: current };
    }
  }
  const maxStacks =
    statusId === STATUS_PENDING_ECHO ? MAX_SAFE_BOSS_STAT : MAX_VALID_STATUS_STACKS;
  const safeDelta = clampNonNegInt(delta, maxStacks);
  const byId = snapshotCanonicalStatusesMap(unit);
  const current = byId.get(statusId)?.stacks ?? 0;
  if (safeDelta <= 0) {
    return { updatedUnit: unit, addedStacks: 0, totalStacks: current };
  }
  const nextTotal = Math.min(maxStacks, current + safeDelta);
  const added = nextTotal - current;
  if (added <= 0) {
    return { updatedUnit: unit, addedStacks: 0, totalStacks: current };
  }
  byId.set(statusId, { stacks: nextTotal, duration: 0 });
  const nextStatuses = materializeSortedStatuses(byId);
  try {
    return {
      updatedUnit: { ...unit, statuses: nextStatuses },
      addedStacks: added,
      totalStacks: nextTotal,
    };
  } catch {
    return { updatedUnit: unit, addedStacks: 0, totalStacks: current };
  }
}

function clearBossChargeForDeadBoss(bossState: BossBattleState): BossBattleState {
  if (!isNonArrayObject(bossState)) {
    return bossState;
  }
  let charge: unknown;
  let turnsSinceCharge: unknown;
  try {
    charge = bossState.charge;
    turnsSinceCharge = bossState.turnsSinceCharge;
  } catch {
    return bossState;
  }
  if (charge == null && Object.is(turnsSinceCharge, 0)) {
    return bossState;
  }
  try {
    return {
      ...bossState,
      turnsSinceCharge: 0,
      charge: null,
    };
  } catch {
    return bossState;
  }
}

function computePhaseThresholdHpFromSnapshot(
  bossUid: unknown,
  unitUid: unknown,
  phase: unknown,
  maxPhases: unknown,
  archetypeId: unknown,
  maxHp: unknown,
  phaseThresholdsBp: unknown,
): number | null {
  if (
    typeof bossUid !== 'string' ||
    unitUid !== bossUid ||
    typeof phase !== 'number' ||
    !Number.isInteger(phase) ||
    phase < 1 ||
    typeof maxPhases !== 'number' ||
    !Number.isFinite(maxPhases) ||
    phase >= maxPhases ||
    typeof archetypeId !== 'string'
  ) {
    return null;
  }
  const spec = getBossArchetypeSpec(archetypeId as BossBattleState['archetypeId']);
  if (
    spec === undefined ||
    !Array.isArray(spec.phaseTransitions) ||
    !spec.phaseTransitions.some(
      (transition) => transition != null && transition.phase === phase + 1,
    )
  ) {
    return null;
  }
  const safeMaxHp = clampNonNegInt(maxHp, MAX_SAFE_BOSS_STAT);
  if (safeMaxHp <= 1) {
    return null;
  }
  const thresholdsLen = safeReadArrayLength(phaseThresholdsBp);
  if (thresholdsLen <= phase - 1) {
    return null;
  }
  const thresholdBp = safeReadArraySlot(phaseThresholdsBp as readonly unknown[], phase - 1);
  if (typeof thresholdBp !== 'number' || !Number.isFinite(thresholdBp)) {
    return null;
  }
  const safeBp = Math.floor(thresholdBp);
  if (safeBp <= 0 || safeBp >= BP_UNIT) {
    return null;
  }
  return Math.max(1, Math.floor((safeMaxHp * safeBp) / BP_UNIT));
}

function clampBossHpWithThreshold(
  prevHp: number,
  candidateHp: number,
  thresholdHp: number | null,
): ClampBossHpResult {
  const safePrevHp = clampNonNegInt(prevHp, MAX_SAFE_BOSS_STAT);
  const safeCandidateHp = clampNonNegInt(candidateHp, MAX_SAFE_BOSS_STAT);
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

function isUnitObject(value: unknown): value is CreatureInstance {
  return isNonArrayObject(value);
}

function isLivingUnit(value: unknown): value is CreatureInstance {
  const hp = safeGetProp(value, 'hp');
  return typeof hp === 'number' && Number.isFinite(hp) && hp > 0;
}

function findBossIndex(enemies: readonly CreatureInstance[], bossUid: string): number {
  const rawLen = safeReadArrayLength(enemies);
  if (rawLen <= 0 || typeof bossUid !== 'string') {
    return -1;
  }
  const scanLen = rawLen > MAX_SAFE_ENEMY_SCAN ? MAX_SAFE_ENEMY_SCAN : rawLen;
  for (let idx = 0; idx < scanLen; idx += 1) {
    const enemy = safeReadArraySlot(enemies, idx);
    if (isUnitObject(enemy) && safeGetProp(enemy, 'uid') === bossUid) {
      return idx;
    }
  }
  return -1;
}

function clampNonNegInt(value: unknown, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  const floored = Math.floor(value);
  return floored > max ? max : floored;
}

function clampLivingUnitHp(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  const floored = Math.floor(value);
  if (floored <= 0) {
    return 1;
  }
  return floored > MAX_SAFE_BOSS_STAT ? MAX_SAFE_BOSS_STAT : floored;
}

function normalizeBossShield(value: unknown): number {
  if (typeof value !== 'number') {
    return 0;
  }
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
  const rawBaseStats = safeGetProp(species, 'baseStats');
  const baseStats = isNonArrayObject(rawBaseStats) ? rawBaseStats : undefined;
  const baseMaxHp =
    baseStats !== undefined ? clampNonNegInt(safeGetProp(baseStats, 'maxHp'), MAX_SAFE_BOSS_STAT) : 0;
  const baseAtk =
    baseStats !== undefined ? clampNonNegInt(safeGetProp(baseStats, 'atk'), MAX_SAFE_BOSS_STAT) : 0;
  const baseDef =
    baseStats !== undefined ? clampNonNegInt(safeGetProp(baseStats, 'def'), MAX_SAFE_BOSS_STAT) : 0;
  const baseSpd =
    baseStats !== undefined ? clampNonNegInt(safeGetProp(baseStats, 'spd'), MAX_SAFE_BOSS_STAT) : 0;
  const baseShield = clampNonNegInt(safeGetProp(species, 'startingShield') ?? 0, MAX_SAFE_BOSS_STAT);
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
  const rawSkillIds = safeGetProp(species, 'skillIds');
  const rawSkillLen = safeReadArrayLength(rawSkillIds);
  const filteredSkillIds: string[] = [];
  if (rawSkillLen > 0) {
    const skillScanLen = rawSkillLen > MAX_SAFE_SKILL_IDS_SCAN ? MAX_SAFE_SKILL_IDS_SCAN : rawSkillLen;
    for (let idx = 0; idx < skillScanLen; idx += 1) {
      const id = safeReadArraySlot(rawSkillIds as readonly unknown[], idx);
      if (typeof id === 'string' && id.trim().length > 0) {
        filteredSkillIds.push(id);
      }
    }
  }
  const skillIds = filteredSkillIds.length > 0 ? filteredSkillIds : ['basic_strike'];
  const rawSpeciesElement = safeGetProp(species, 'element');
  const rawSpeciesClan = safeGetProp(species, 'clan');
  const rawSpeciesId = safeGetProp(species, 'id');

  return {
    scaleBp,
    unit: {
      uid,
      speciesId: typeof rawSpeciesId === 'string' ? rawSpeciesId : '',
      element:
        (rawSpeciesElement as CreatureInstance['element'] | undefined) ?? boss.element,
      clan: (rawSpeciesClan as CreatureInstance['clan'] | undefined) ?? boss.clan,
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
      hostility: clampNonNegInt(safeGetProp(species, 'baseHostility'), MAX_SAFE_BOSS_STAT),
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
  if (
    !isLivingUnit(target) ||
    typeof stacks !== 'number' ||
    !Number.isFinite(stacks) ||
    stacks <= 0
  ) {
    return target;
  }
  const mutation = safeAddStatusStacks(target, statusId, stacks);
  if (mutation.addedStacks <= 0) {
    return target;
  }
  const rawUid = safeGetProp(target, 'uid');
  const targetUid = typeof rawUid === 'string' ? rawUid : '';
  if (statusId === STATUS_WEAKNESS) {
    events.push({
      type: 'weakness_applied',
      targetUid,
      stacks: mutation.addedStacks,
      totalWeakness: mutation.totalStacks,
    });
  } else {
    events.push({
      type: 'status_applied',
      targetUid,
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
  if (!isUnitObject(leadEnemy)) {
    return undefined;
  }
  let leadUid: unknown;
  let leadSpeciesId: unknown;
  try {
    leadUid = leadEnemy.uid;
    leadSpeciesId = leadEnemy.speciesId;
  } catch {
    return undefined;
  }
  if (!isValidNonEmptyId(leadUid) || typeof leadSpeciesId !== 'string') {
    return undefined;
  }
  const spec = resolveBossArchetype(floor, encounterId, leadSpeciesId);
  if (spec === undefined) {
    return undefined;
  }
  return {
    archetypeId: spec.archetypeId,
    bossUid: leadUid,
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
  if (!isNonArrayObject(bossState)) {
    return bossState;
  }
  let bossUid: unknown;
  try {
    bossUid = bossState.bossUid;
  } catch {
    return bossState;
  }
  const bossIdx = typeof bossUid === 'string' ? findBossIndex(enemies, bossUid) : -1;
  const boss = bossIdx >= 0 ? safeReadArraySlot(enemies, bossIdx) : undefined;
  if (!isLivingUnit(boss)) {
    return clearBossChargeForDeadBoss(bossState);
  }
  return bossState;
}

export function getNextBossPhaseThresholdHp(
  boss: CreatureInstance,
  bossState: BossBattleState,
): number | null {
  if (!isUnitObject(boss) || !isNonArrayObject(bossState)) {
    return null;
  }
  let bossUid: unknown;
  let unitUid: unknown;
  let phase: unknown;
  let maxPhases: unknown;
  let archetypeId: unknown;
  let maxHp: unknown;
  let phaseThresholdsBp: unknown;
  try {
    bossUid = bossState.bossUid;
    unitUid = boss.uid;
    phase = bossState.phase;
    maxPhases = bossState.maxPhases;
    archetypeId = bossState.archetypeId;
    maxHp = boss.maxHp;
    phaseThresholdsBp = bossState.phaseThresholdsBp;
  } catch {
    return null;
  }
  return computePhaseThresholdHpFromSnapshot(
    bossUid,
    unitUid,
    phase,
    maxPhases,
    archetypeId,
    maxHp,
    phaseThresholdsBp,
  );
}

export function getBossHpFloor(
  bossState: BossBattleState | undefined,
  enemies: readonly CreatureInstance[],
): BossHpFloor | undefined {
  if (!isNonArrayObject(bossState)) {
    return undefined;
  }
  let bossUid: unknown;
  let phase: unknown;
  let maxPhases: unknown;
  let archetypeId: unknown;
  let phaseThresholdsBp: unknown;
  try {
    bossUid = bossState.bossUid;
    phase = bossState.phase;
    maxPhases = bossState.maxPhases;
    archetypeId = bossState.archetypeId;
    phaseThresholdsBp = bossState.phaseThresholdsBp;
  } catch {
    return undefined;
  }
  if (typeof bossUid !== 'string') {
    return undefined;
  }
  const bossIdx = findBossIndex(enemies, bossUid);
  const boss = bossIdx >= 0 ? safeReadArraySlot(enemies, bossIdx) : undefined;
  if (!isUnitObject(boss)) {
    return undefined;
  }
  let unitUid: unknown;
  let rawBossHp: unknown;
  let rawBossMaxHp: unknown;
  try {
    unitUid = boss.uid;
    rawBossHp = boss.hp;
    rawBossMaxHp = boss.maxHp;
  } catch {
    return undefined;
  }
  const safeBossHp = clampLivingUnitHp(rawBossHp);
  if (safeBossHp <= 0) {
    return undefined;
  }
  const thresholdHp = computePhaseThresholdHpFromSnapshot(
    bossUid,
    unitUid,
    phase,
    maxPhases,
    archetypeId,
    rawBossMaxHp,
    phaseThresholdsBp,
  );
  if (thresholdHp === null) {
    return undefined;
  }
  return { uid: bossUid, minHp: Math.min(safeBossHp, thresholdHp) };
}

export function clampBossHpToNextThreshold(
  prevHp: number,
  candidateHp: number,
  boss: CreatureInstance,
  bossState: BossBattleState,
): ClampBossHpResult {
  const thresholdHp = getNextBossPhaseThresholdHp(boss, bossState);
  return clampBossHpWithThreshold(prevHp, candidateHp, thresholdHp);
}

export function evaluateBossChargeInterrupt(
  params: EvaluateBossChargeInterruptParams,
): EvaluateBossChargeInterruptResult {
  if (!isNonArrayObject(params)) {
    return {
      bossState: null as unknown as BossBattleState,
      enemies: [],
      interrupted: false,
      events: [],
      selfDamage: 0,
    };
  }
  let bossState: BossBattleState;
  let enemies: readonly CreatureInstance[];
  try {
    bossState = params.bossState;
    enemies = params.enemies;
  } catch {
    return {
      bossState: null as unknown as BossBattleState,
      enemies: [],
      interrupted: false,
      events: [],
      selfDamage: 0,
    };
  }
  if (!isNonArrayObject(bossState)) {
    return {
      bossState,
      enemies,
      interrupted: false,
      events: [],
      selfDamage: 0,
    };
  }
  let rawCharge: unknown;
  let rawBossUid: unknown;
  let rawPhase: unknown;
  let rawMaxPhases: unknown;
  let rawArchetypeId: unknown;
  let rawPhaseThresholdsBp: unknown;
  try {
    rawCharge = bossState.charge;
    rawBossUid = bossState.bossUid;
    rawPhase = bossState.phase;
    rawMaxPhases = bossState.maxPhases;
    rawArchetypeId = bossState.archetypeId;
    rawPhaseThresholdsBp = bossState.phaseThresholdsBp;
  } catch {
    return {
      bossState,
      enemies,
      interrupted: false,
      events: [],
      selfDamage: 0,
    };
  }
  if (!isNonArrayObject(rawCharge) || typeof rawBossUid !== 'string') {
    return {
      bossState,
      enemies,
      interrupted: false,
      events: [],
      selfDamage: 0,
    };
  }
  const charge = rawCharge as unknown as BossChargeState;
  const bossUid = rawBossUid;

  const bossIdx = findBossIndex(enemies, bossUid);
  const boss = bossIdx >= 0 ? safeReadArraySlot(enemies, bossIdx) : undefined;
  if (!isUnitObject(boss)) {
    return {
      bossState: clearBossChargeForDeadBoss(bossState),
      enemies,
      interrupted: false,
      events: [],
      selfDamage: 0,
    };
  }
  let rawBossUnitUid: unknown;
  let rawBossHp: unknown;
  let rawBossMaxHp: unknown;
  try {
    rawBossUnitUid = boss.uid;
    rawBossHp = boss.hp;
    rawBossMaxHp = boss.maxHp;
  } catch {
    return {
      bossState: clearBossChargeForDeadBoss(bossState),
      enemies,
      interrupted: false,
      events: [],
      selfDamage: 0,
    };
  }
  const safeBossHp = clampLivingUnitHp(rawBossHp);
  if (safeBossHp <= 0) {
    return {
      bossState: clearBossChargeForDeadBoss(bossState),
      enemies,
      interrupted: false,
      events: [],
      selfDamage: 0,
    };
  }

  const rawInterruptKinds = safeGetProp(charge, 'interruptKinds');
  const kindsLen = safeReadArrayLength(rawInterruptKinds);
  if (kindsLen <= 0) {
    return {
      bossState,
      enemies,
      interrupted: false,
      events: [],
      selfDamage: 0,
    };
  }

  let triggeredReason: BossInterruptKind | null = null;
  const kindsScanLen =
    kindsLen > MAX_SAFE_INTERRUPT_KINDS_SCAN ? MAX_SAFE_INTERRUPT_KINDS_SCAN : kindsLen;
  for (let idx = 0; idx < kindsScanLen; idx += 1) {
    const kind = safeReadArraySlot(rawInterruptKinds as readonly unknown[], idx);
    if (kind === 'shield_break') {
      if (safeGetProp(params, 'bossShieldBrokenThisAction')) {
        triggeredReason = kind;
        break;
      }
    } else if (kind === 'counter_element') {
      if (safeGetProp(params, 'counterElementHitThisAction')) {
        triggeredReason = kind;
        break;
      }
    } else if (kind === 'min_weakness') {
      const rawMinWeaknessProp = safeGetProp(charge, 'interruptMinWeakness');
      const rawMinWeakness =
        typeof rawMinWeaknessProp === 'number' && Number.isFinite(rawMinWeaknessProp)
          ? Math.floor(rawMinWeaknessProp)
          : 2;
      const requiredWeakness = Math.max(1, Math.min(MAX_VALID_WEAKNESS_STACKS, rawMinWeakness));
      if (
        safeGetProp(params, 'weaknessAppliedThisAction') !== false &&
        safeGetStatusStacks(boss, STATUS_WEAKNESS) >= requiredWeakness
      ) {
        triggeredReason = kind;
        break;
      }
    } else if (kind === 'charge_lock') {
      if (
        safeGetProp(params, 'chargeLockAppliedThisAction') !== false &&
        safeGetStatusStacks(boss, STATUS_CHARGE_LOCK) > 0
      ) {
        triggeredReason = kind;
        break;
      }
    } else if (kind === 'clear_adds') {
      let livingAdds = 0;
      const rawEnemiesLen = safeReadArrayLength(enemies);
      if (rawEnemiesLen > 0) {
        const enemyScanLen =
          rawEnemiesLen > MAX_SAFE_ENEMY_SCAN ? MAX_SAFE_ENEMY_SCAN : rawEnemiesLen;
        for (let eIdx = 0; eIdx < enemyScanLen; eIdx += 1) {
          const enemy = safeReadArraySlot(enemies, eIdx);
          if (isLivingUnit(enemy) && safeGetProp(enemy, 'uid') !== bossUid) {
            livingAdds += 1;
          }
        }
      }
      if (safeGetProp(params, 'addDefeatedThisAction') !== false && livingAdds === 0) {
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

  let nextBossState: BossBattleState;
  try {
    nextBossState = {
      ...bossState,
      turnsSinceCharge: 0,
      charge: null,
    };
  } catch {
    return {
      bossState,
      enemies,
      interrupted: false,
      events: [],
      selfDamage: 0,
    };
  }

  let rawBacklashBp: unknown;
  let rawBacklashWeakness: unknown;
  let rawBacklashVulnerable: unknown;
  let rawUltimateId: unknown;
  try {
    rawBacklashBp = charge.backlashDamageBp;
    rawBacklashWeakness = charge.backlashWeakness;
    rawBacklashVulnerable = charge.backlashVulnerable;
    rawUltimateId = charge.ultimateId;
  } catch {
    return {
      bossState,
      enemies,
      interrupted: false,
      events: [],
      selfDamage: 0,
    };
  }

  const safeMaxHp = clampNonNegInt(rawBossMaxHp, MAX_SAFE_BOSS_STAT);
  const safeBacklashBp = clampNonNegInt(rawBacklashBp, BP_UNIT);
  const rawSelfDamage =
    safeBacklashBp > 0
      ? Math.max(1, Math.floor((safeMaxHp * safeBacklashBp) / BP_UNIT))
      : 0;
  const thresholdHp = computePhaseThresholdHpFromSnapshot(
    bossUid,
    rawBossUnitUid,
    rawPhase,
    rawMaxPhases,
    rawArchetypeId,
    rawBossMaxHp,
    rawPhaseThresholdsBp,
  );
  const hasPendingPhase = thresholdHp !== null;
  const minBacklashHp = hasPendingPhase ? 1 : 0;
  const candidateHp = Math.max(minBacklashHp, safeBossHp - rawSelfDamage);
  const clamped = clampBossHpWithThreshold(safeBossHp, candidateHp, thresholdHp);
  const nextHp = clamped.hp;
  const selfDamage = Math.max(0, safeBossHp - nextHp);

  let updatedBoss: CreatureInstance;
  try {
    updatedBoss = {
      ...boss,
      hp: nextHp,
    };
  } catch {
    return {
      bossState,
      enemies,
      interrupted: false,
      events: [],
      selfDamage: 0,
    };
  }

  let weaknessApplied = 0;
  let vulnerableApplied = 0;
  if (nextHp > 0) {
    if (
      typeof rawBacklashWeakness === 'number' &&
      Number.isFinite(rawBacklashWeakness) &&
      rawBacklashWeakness > 0
    ) {
      const weakMutation = safeAddStatusStacks(updatedBoss, STATUS_WEAKNESS, rawBacklashWeakness);
      updatedBoss = weakMutation.updatedUnit;
      weaknessApplied = weakMutation.addedStacks;
    }
    if (
      typeof rawBacklashVulnerable === 'number' &&
      Number.isFinite(rawBacklashVulnerable) &&
      rawBacklashVulnerable > 0
    ) {
      const vulnMutation = safeAddStatusStacks(
        updatedBoss,
        STATUS_VULNERABLE,
        rawBacklashVulnerable,
      );
      updatedBoss = vulnMutation.updatedUnit;
      vulnerableApplied = vulnMutation.addedStacks;
    }
  }

  const nextEnemies = replaceBoundedArraySlot(enemies, bossIdx, updatedBoss, MAX_SAFE_ENEMY_SCAN);
  const interruptEvent: BossSimEvent = {
    type: 'boss_charge_interrupted',
    bossUid,
    ultimateId: typeof rawUltimateId === 'string' ? rawUltimateId : '',
    reason: triggeredReason,
    selfDamage,
    weaknessApplied,
    vulnerableApplied,
    phase: normalizeBossPhase(rawPhase),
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
  if (!isNonArrayObject(params)) {
    return {
      bossState: null as unknown as BossBattleState,
      enemies: [],
      transitioned: false,
      events: [],
      summonedSpeciesId: null,
    };
  }
  let bossState: BossBattleState;
  let enemies: readonly CreatureInstance[];
  try {
    bossState = params.bossState;
    enemies = params.enemies;
  } catch {
    return {
      bossState: null as unknown as BossBattleState,
      enemies: [],
      transitioned: false,
      events: [],
      summonedSpeciesId: null,
    };
  }
  if (!isNonArrayObject(bossState)) {
    return {
      bossState,
      enemies,
      transitioned: false,
      events: [],
      summonedSpeciesId: null,
    };
  }
  let rawBossUid: unknown;
  let rawArchetypeId: unknown;
  let rawPhase: unknown;
  let rawMaxPhases: unknown;
  let rawPhaseThresholdsBp: unknown;
  let rawSummonCount: unknown;
  let rawTurnsSinceCharge: unknown;
  let rawExistingCharge: unknown;
  try {
    rawBossUid = bossState.bossUid;
    rawArchetypeId = bossState.archetypeId;
    rawPhase = bossState.phase;
    rawMaxPhases = bossState.maxPhases;
    rawPhaseThresholdsBp = bossState.phaseThresholdsBp;
    rawSummonCount = bossState.summonCount;
    rawTurnsSinceCharge = bossState.turnsSinceCharge;
    rawExistingCharge = bossState.charge;
  } catch {
    return {
      bossState,
      enemies,
      transitioned: false,
      events: [],
      summonedSpeciesId: null,
    };
  }
  if (typeof rawBossUid !== 'string') {
    return {
      bossState,
      enemies,
      transitioned: false,
      events: [],
      summonedSpeciesId: null,
    };
  }
  const bossUid = rawBossUid;
  const bossIdx = findBossIndex(enemies, bossUid);
  const boss = bossIdx >= 0 ? safeReadArraySlot(enemies, bossIdx) : undefined;
  if (!isUnitObject(boss)) {
    return {
      bossState: clearBossChargeForDeadBoss(bossState),
      enemies,
      transitioned: false,
      events: [],
      summonedSpeciesId: null,
    };
  }
  let rawBossUnitUid: unknown;
  let rawBossHp: unknown;
  let rawBossMaxHp: unknown;
  try {
    rawBossUnitUid = boss.uid;
    rawBossHp = boss.hp;
    rawBossMaxHp = boss.maxHp;
  } catch {
    return {
      bossState: clearBossChargeForDeadBoss(bossState),
      enemies,
      transitioned: false,
      events: [],
      summonedSpeciesId: null,
    };
  }
  const safeBossHp = clampLivingUnitHp(rawBossHp);
  if (safeBossHp <= 0) {
    return {
      bossState: clearBossChargeForDeadBoss(bossState),
      enemies,
      transitioned: false,
      events: [],
      summonedSpeciesId: null,
    };
  }

  const thresholdHp = computePhaseThresholdHpFromSnapshot(
    bossUid,
    rawBossUnitUid,
    rawPhase,
    rawMaxPhases,
    rawArchetypeId,
    rawBossMaxHp,
    rawPhaseThresholdsBp,
  );
  if (thresholdHp === null || safeBossHp > thresholdHp) {
    return {
      bossState,
      enemies,
      transitioned: false,
      events: [],
      summonedSpeciesId: null,
    };
  }

  if (typeof rawArchetypeId !== 'string') {
    return {
      bossState,
      enemies,
      transitioned: false,
      events: [],
      summonedSpeciesId: null,
    };
  }
  const archetypeId = rawArchetypeId as BossBattleState['archetypeId'];
  const spec = getBossArchetypeSpec(archetypeId);
  if (spec === undefined) {
    return {
      bossState,
      enemies,
      transitioned: false,
      events: [],
      summonedSpeciesId: null,
    };
  }

  if (rawPhase !== 1 && rawPhase !== 2) {
    return {
      bossState,
      enemies,
      transitioned: false,
      events: [],
      summonedSpeciesId: null,
    };
  }
  const fromPhase: 1 | 2 = rawPhase;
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
      updatedBoss = safeSetStatusStacks(updatedBoss, statusId, 0);
    }
    const preservedVuln = clampNonNegInt(
      safeGetProp(params, 'preserveVulnerableStacks') ?? 0,
      MAX_VALID_STATUS_STACKS,
    );
    if (preservedVuln > 0) {
      updatedBoss = safeSetStatusStacks(updatedBoss, STATUS_VULNERABLE, preservedVuln);
    }
  }

  if (rawExistingCharge != null && !isNonArrayObject(rawExistingCharge)) {
    return {
      bossState,
      enemies,
      transitioned: false,
      events: [],
      summonedSpeciesId: null,
    };
  }
  const existingCharge = rawExistingCharge != null ? rawExistingCharge : null;
  const nextPhaseChargeSpec = spec.phaseCharges[toPhase];
  const carriedCharge: BossChargeState | null =
    existingCharge !== null && nextPhaseChargeSpec !== undefined
      ? {
          ultimateId: nextPhaseChargeSpec.ultimateId,
          element: nextPhaseChargeSpec.element,
          targetRow: nextPhaseChargeSpec.targetRow,
          basePower: nextPhaseChargeSpec.basePower,
          pierceShield: nextPhaseChargeSpec.pierceShield,
          remainingTurns: Math.max(
            1,
            Math.min(
              clampNonNegInt(safeGetProp(existingCharge, 'remainingTurns'), MAX_VALID_CHARGE_TURNS),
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

  const entryTurnsSinceCharge =
    carriedCharge !== null
      ? clampNonNegInt(rawTurnsSinceCharge, MAX_VALID_COUNTER)
      : transition.chargeOnEnter === true && nextPhaseChargeSpec !== undefined
        ? Math.max(0, clampNonNegInt(nextPhaseChargeSpec.chargeCadenceTurns, MAX_VALID_COUNTER) - 1)
        : 0;

  const currentSummonCount = clampNonNegInt(rawSummonCount, MAX_VALID_SUMMON_COUNT);
  let nextBossState: BossBattleState;
  try {
    nextBossState = {
      ...bossState,
      phase: toPhase,
      turnsSinceCharge: entryTurnsSinceCharge,
      summonCount: currentSummonCount,
      charge: carriedCharge,
    };
  } catch {
    return {
      bossState,
      enemies,
      transitioned: false,
      events: [],
      summonedSpeciesId: null,
    };
  }

  const targetShield = clampNonNegInt(transition.shieldGain, MAX_SAFE_BOSS_STAT);
  const spdDelta = clampNonNegInt(transition.spdDelta, MAX_SAFE_BOSS_STAT);
  const defDelta = clampNonNegInt(transition.defDelta ?? 0, MAX_SAFE_BOSS_STAT);
  const origBossShield = normalizeBossShield(safeGetProp(boss, 'shield'));
  const currentBossShield = normalizeBossShield(safeGetProp(updatedBoss, 'shield'));
  const currentBossSpd = clampNonNegInt(safeGetProp(updatedBoss, 'spd'), MAX_SAFE_BOSS_STAT);
  const currentBossDef = clampNonNegInt(safeGetProp(updatedBoss, 'def'), MAX_SAFE_BOSS_STAT);
  const nextBossShield =
    existingCharge !== null && carriedCharge === null
      ? Math.min(MAX_SAFE_BOSS_STAT, targetShield)
      : Math.min(MAX_SAFE_BOSS_STAT, Math.max(currentBossShield, targetShield));
  const nextBossSpd = Math.min(MAX_SAFE_BOSS_STAT, currentBossSpd + spdDelta);
  const nextBossDef = Math.min(MAX_SAFE_BOSS_STAT, currentBossDef + defDelta);
  const actualSpdDelta = nextBossSpd - currentBossSpd;

  try {
    updatedBoss = {
      ...updatedBoss,
      hp: safeBossHp,
      shield: nextBossShield,
      spd: nextBossSpd,
      def: nextBossDef,
    };
  } catch {
    return {
      bossState,
      enemies,
      transitioned: false,
      events: [],
      summonedSpeciesId: null,
    };
  }

  let elementShiftEvent: BossSimEvent | null = null;
  const currentElement = safeGetProp(updatedBoss, 'element');
  if (
    transition.shiftElementTo !== undefined &&
    currentElement !== transition.shiftElementTo
  ) {
    const fromElement = currentElement as CreatureInstance['element'];
    updatedBoss = {
      ...updatedBoss,
      element: transition.shiftElementTo,
    };
    elementShiftEvent = {
      type: 'boss_element_shifted',
      bossUid,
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
      updatedBoss = safeAddStatusStacks(updatedBoss, STATUS_EMBER, emberGain).updatedUnit;
    }
  }
  if (transition.maxSelfEmber !== undefined) {
    const emberCap = clampNonNegInt(transition.maxSelfEmber, MAX_VALID_STATUS_STACKS);
    if (safeGetStatusStacks(updatedBoss, STATUS_EMBER) > emberCap) {
      updatedBoss = safeSetStatusStacks(updatedBoss, STATUS_EMBER, emberCap);
    }
  }

  let nextEnemies = replaceBoundedArraySlot(enemies, bossIdx, updatedBoss, MAX_SAFE_ENEMY_SCAN);
  let nextSummonCount = currentSummonCount;
  let summonedSpeciesId: string | null = null;
  let summonEvent: BossSimEvent | null = null;

  if (transition.summon !== undefined) {
    let livingCount = 0;
    for (let idx = 0; idx < nextEnemies.length; idx += 1) {
      if (isLivingUnit(nextEnemies[idx])) {
        livingCount += 1;
      }
    }
    let summonSpecies: SpeciesDef | undefined;
    const rawContent = safeGetProp(params, 'content');
    const rawSpeciesList = safeGetProp(rawContent, 'species');
    const rawSpeciesLen = safeReadArrayLength(rawSpeciesList);
    if (rawSpeciesLen > 0) {
      const speciesScanLen =
        rawSpeciesLen > MAX_SAFE_SPECIES_SCAN ? MAX_SAFE_SPECIES_SCAN : rawSpeciesLen;
      for (let idx = 0; idx < speciesScanLen; idx += 1) {
        const sp = safeReadArraySlot(rawSpeciesList as readonly unknown[], idx);
        if (isNonArrayObject(sp) && safeGetProp(sp, 'id') === transition.summon.speciesId) {
          summonSpecies = sp as unknown as SpeciesDef;
          break;
        }
      }
    }

    if (
      livingCount < MAX_LIVING_BOSS_ENEMIES &&
      nextEnemies.length < MAX_BATTLE_ENEMIES &&
      currentSummonCount < MAX_VALID_SUMMON_COUNT &&
      summonSpecies !== undefined
    ) {
      const nextSummonOrdinal = currentSummonCount + 1;
      const usedUids = new Set<string>();
      for (const enemy of nextEnemies) {
        const enemyUid = safeGetProp(enemy, 'uid');
        if (typeof enemyUid === 'string') {
          usedUids.add(enemyUid);
        }
      }
      const rawNextUidSeed = safeGetProp(params, 'nextUidSeed');
      let uidSeed = 0;
      if (typeof rawNextUidSeed === 'function') {
        try {
          const seedResult: unknown = (rawNextUidSeed as () => unknown)();
          if (typeof seedResult === 'number' && Number.isFinite(seedResult)) {
            uidSeed = seedResult;
          }
        } catch {
          uidSeed = 0;
        }
      }
      const rawFloor = safeGetProp(params, 'floor');
      const created = createSummonedReinforcement(
        summonSpecies,
        updatedBoss,
        transition.summon.scaleRatioBp,
        typeof rawFloor === 'number' ? rawFloor : 1,
        uidSeed,
        nextSummonOrdinal,
        usedUids,
      );
      nextEnemies = [...nextEnemies, created.unit];
      nextSummonCount = nextSummonOrdinal;
      summonedSpeciesId = created.unit.speciesId;
      summonEvent = {
        type: 'boss_summoned',
        bossUid,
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
        nextEnemies = nextEnemies.map((enemy) => {
          if (!isLivingUnit(enemy)) {
            return enemy;
          }
          try {
            return {
              ...enemy,
              shield: Math.min(
                MAX_SAFE_BOSS_STAT,
                normalizeBossShield(enemy.shield) + fallbackShield,
              ),
            };
          } catch {
            return enemy;
          }
        });
      }
    }
  }

  const finalBoss = nextEnemies[bossIdx];
  const totalBossShieldGained = isUnitObject(finalBoss)
    ? Math.max(0, normalizeBossShield(safeGetProp(finalBoss, 'shield')) - origBossShield)
    : 0;

  const events: BossSimEvent[] = [
    {
      type: 'boss_phase_changed',
      bossUid,
      archetypeId,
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

  if (nextSummonCount !== currentSummonCount) {
    nextBossState = {
      ...nextBossState,
      summonCount: nextSummonCount,
    };
  }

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
  if (!isNonArrayObject(bossState)) {
    return false;
  }
  const charge = safeGetProp(bossState, 'charge');
  if (!isNonArrayObject(charge) || safeGetProp(charge, 'remainingTurns') !== 1) {
    return false;
  }
  if (enemies !== undefined) {
    const bossUid = safeGetProp(bossState, 'bossUid');
    if (typeof bossUid !== 'string') {
      return false;
    }
    const bossIdx = findBossIndex(enemies, bossUid);
    const boss = bossIdx >= 0 ? safeReadArraySlot(enemies, bossIdx) : undefined;
    if (!isLivingUnit(boss)) {
      return false;
    }
  }
  return true;
}

export function resolveBossUltimateExecution(
  params: ResolveBossUltimateParams,
): ResolveBossUltimateResult {
  const failClosed = (
    state: BossBattleState,
    enemyList: readonly CreatureInstance[],
    partyList: readonly CreatureInstance[],
    speciesId = '',
  ): ResolveBossUltimateResult => ({
    bossState: state,
    enemies: enemyList,
    partyMembers: partyList,
    damageTaken: 0,
    creaturesLost: 0,
    activeFainted: false,
    damagedTargetIndices: [],
    brokenTargetIndices: [],
    events: [],
    bossSpeciesId: speciesId,
  });

  if (!isNonArrayObject(params)) {
    return failClosed(null as unknown as BossBattleState, [], []);
  }
  let bossState: BossBattleState;
  let enemies: readonly CreatureInstance[];
  let partyMembers: readonly CreatureInstance[];
  let activeIndex: unknown;
  let defenseBp: unknown;
  try {
    bossState = params.bossState;
    enemies = params.enemies;
    partyMembers = params.partyMembers;
    activeIndex = params.activeIndex;
    defenseBp = params.defenseBp;
  } catch {
    return failClosed(null as unknown as BossBattleState, [], []);
  }
  if (!isNonArrayObject(bossState)) {
    return failClosed(bossState, enemies, partyMembers);
  }

  let rawBossUid: unknown;
  let rawCharge: unknown;
  let rawBossPhase: unknown;
  try {
    rawBossUid = bossState.bossUid;
    rawCharge = bossState.charge;
    rawBossPhase = bossState.phase;
  } catch {
    return failClosed(bossState, enemies, partyMembers);
  }
  if (typeof rawBossUid !== 'string') {
    return failClosed(bossState, enemies, partyMembers);
  }
  const bossUid = rawBossUid;

  const bossIdx = findBossIndex(enemies, bossUid);
  const boss = bossIdx >= 0 ? safeReadArraySlot(enemies, bossIdx) : undefined;
  if (!isUnitObject(boss)) {
    return failClosed(clearBossChargeForDeadBoss(bossState), enemies, partyMembers, '');
  }
  let rawBossSpeciesId: unknown;
  let rawBossUnitUid: unknown;
  let rawBossAtk: unknown;
  let rawBossPowerScaleBp: unknown;
  let rawBossClan: unknown;
  let rawBossHp: unknown;
  let rawBossMaxHp: unknown;
  try {
    rawBossSpeciesId = boss.speciesId;
    rawBossUnitUid = boss.uid;
    rawBossAtk = boss.atk;
    rawBossPowerScaleBp = boss.powerScaleBp;
    rawBossClan = boss.clan;
    rawBossHp = boss.hp;
    rawBossMaxHp = boss.maxHp;
  } catch {
    return failClosed(clearBossChargeForDeadBoss(bossState), enemies, partyMembers, '');
  }
  const bossSpeciesId = typeof rawBossSpeciesId === 'string' ? rawBossSpeciesId : '';
  const safeBossHp = clampLivingUnitHp(rawBossHp);
  if (safeBossHp <= 0) {
    return failClosed(clearBossChargeForDeadBoss(bossState), enemies, partyMembers, bossSpeciesId);
  }
  const bossUnitUid = typeof rawBossUnitUid === 'string' ? rawBossUnitUid : bossUid;
  const bossAtk = typeof rawBossAtk === 'number' ? rawBossAtk : 0;
  const bossPowerScaleBp = typeof rawBossPowerScaleBp === 'number' ? rawBossPowerScaleBp : BP_UNIT;
  const bossClan = rawBossClan as CreatureInstance['clan'];
  const bossMaxHp = typeof rawBossMaxHp === 'number' ? rawBossMaxHp : 0;

  if (!isNonArrayObject(rawCharge)) {
    return failClosed(bossState, enemies, partyMembers, bossSpeciesId);
  }
  const charge = rawCharge as unknown as BossChargeState;
  let chargeRemainingTurns: unknown;
  let rawChargeTargetRow: unknown;
  let rawChargeBasePower: unknown;
  let chargePierceShield: boolean;
  let rawChargeElement: unknown;
  let rawChargeUltimateId: unknown;
  let chargeApplyCorrode: number | undefined;
  let chargeApplySeal: number | undefined;
  let chargeApplyWeakness: number | undefined;
  let chargeApplyVulnerable: number | undefined;
  let chargeApplySelfEmber: number | undefined;
  try {
    chargeRemainingTurns = charge.remainingTurns;
    rawChargeTargetRow = charge.targetRow;
    rawChargeBasePower = charge.basePower;
    chargePierceShield = Boolean(charge.pierceShield);
    rawChargeElement = charge.element;
    rawChargeUltimateId = charge.ultimateId;
    chargeApplyCorrode = charge.applyCorrode;
    chargeApplySeal = charge.applySeal;
    chargeApplyWeakness = charge.applyWeakness;
    chargeApplyVulnerable = charge.applyVulnerable;
    chargeApplySelfEmber = charge.applySelfEmber;
  } catch {
    return failClosed(bossState, enemies, partyMembers, bossSpeciesId);
  }

  if (!isValidElement(rawChargeElement)) {
    return failClosed(bossState, enemies, partyMembers, bossSpeciesId);
  }
  const chargeElement = rawChargeElement;
  const chargeTargetRow = normalizeUltimateTargetRow(rawChargeTargetRow);
  const chargeBasePower = typeof rawChargeBasePower === 'number' ? rawChargeBasePower : 0;
  const chargeUltimateId = typeof rawChargeUltimateId === 'string' ? rawChargeUltimateId : '';

  const rawPartyLen = safeReadArrayLength(partyMembers);
  if (chargeRemainingTurns !== 1 || rawPartyLen <= 0) {
    return failClosed(bossState, enemies, partyMembers, bossSpeciesId);
  }

  const partyScanLen = rawPartyLen > MAX_SAFE_PARTY_SCAN ? MAX_SAFE_PARTY_SCAN : rawPartyLen;
  let hasAnyLivingParty = false;
  for (let idx = 0; idx < partyScanLen; idx += 1) {
    if (isLivingUnit(safeReadArraySlot(partyMembers, idx))) {
      hasAnyLivingParty = true;
      break;
    }
  }
  if (!hasAnyLivingParty) {
    return failClosed(bossState, enemies, partyMembers, bossSpeciesId);
  }

  let nextBossState: BossBattleState;
  try {
    nextBossState = {
      ...bossState,
      turnsSinceCharge: 0,
      charge: null,
    };
  } catch {
    return failClosed(bossState, enemies, partyMembers, bossSpeciesId);
  }

  const nextPartyMembers = copyBoundedArrayWithLength(partyMembers, partyScanLen);
  const safeActiveIndex =
    typeof activeIndex === 'number' &&
    Number.isInteger(activeIndex) &&
    activeIndex >= 0 &&
    activeIndex < partyScanLen
      ? activeIndex
      : -1;
  const activeMember = safeActiveIndex >= 0 ? nextPartyMembers[safeActiveIndex] : undefined;
  const hasLivingActive = isLivingUnit(activeMember);

  const targetPlan: Array<{ readonly index: number; readonly rowWeightBp: number }> = [];
  if (chargeTargetRow === 'all') {
    if (hasLivingActive) {
      targetPlan.push({ index: safeActiveIndex, rowWeightBp: FRONT_ROW_DAMAGE_BP });
    }
    const benchRowWeightBp = hasLivingActive ? BACK_ROW_DAMAGE_BP : FRONT_ROW_DAMAGE_BP;
    for (let idx = 0; idx < nextPartyMembers.length; idx += 1) {
      if (idx === safeActiveIndex) {
        continue;
      }
      if (isLivingUnit(nextPartyMembers[idx])) {
        targetPlan.push({ index: idx, rowWeightBp: benchRowWeightBp });
      }
    }
  } else if (chargeTargetRow === 'front') {
    if (hasLivingActive) {
      targetPlan.push({ index: safeActiveIndex, rowWeightBp: FRONT_ROW_DAMAGE_BP });
    } else {
      for (let idx = 0; idx < nextPartyMembers.length; idx += 1) {
        if (isLivingUnit(nextPartyMembers[idx])) {
          targetPlan.push({ index: idx, rowWeightBp: FRONT_ROW_DAMAGE_BP });
          break;
        }
      }
    }
  } else {
    let benchTargetIdx = -1;
    for (let idx = 0; idx < nextPartyMembers.length; idx += 1) {
      if (idx !== safeActiveIndex && isLivingUnit(nextPartyMembers[idx])) {
        benchTargetIdx = idx;
        break;
      }
    }
    if (benchTargetIdx >= 0) {
      targetPlan.push({ index: benchTargetIdx, rowWeightBp: FRONT_ROW_DAMAGE_BP });
    } else if (hasLivingActive) {
      targetPlan.push({ index: safeActiveIndex, rowWeightBp: FRONT_ROW_DAMAGE_BP });
    }
  }

  if (targetPlan.length === 0) {
    return failClosed(bossState, enemies, partyMembers, bossSpeciesId);
  }

  const events: BossUltimateSimEvent[] = [];
  const damagedTargetIndices: number[] = [];
  const brokenTargetIndices: number[] = [];
  let damageTaken = 0;
  let creaturesLost = 0;
  let activeFainted = false;
  let targetsHit = 0;
  const bossWeakness = safeGetStatusStacks(boss, STATUS_WEAKNESS);
  const bossEmberStacks = safeGetStatusStacks(boss, STATUS_EMBER);
  const safeDefenseBp = typeof defenseBp === 'number' ? defenseBp : BP_UNIT;

  for (const planned of targetPlan) {
    const target = nextPartyMembers[planned.index];
    if (!isUnitObject(target)) {
      continue;
    }

    let rawTargetUid: unknown;
    let rawTargetDef: unknown;
    let rawTargetElement: unknown;
    let rawTargetRow: unknown;
    let rawTargetHp: unknown;
    let rawTargetShield: unknown;
    try {
      rawTargetUid = target.uid;
      rawTargetDef = target.def;
      rawTargetElement = target.element;
      rawTargetRow = target.row;
      rawTargetHp = target.hp;
      rawTargetShield = target.shield;
    } catch {
      continue;
    }

    const safeHp = clampLivingUnitHp(rawTargetHp);
    if (safeHp <= 0 || !isValidElement(rawTargetElement)) {
      continue;
    }
    const targetUid = typeof rawTargetUid === 'string' ? rawTargetUid : '';
    const targetDef = typeof rawTargetDef === 'number' ? rawTargetDef : 0;
    const targetElement = rawTargetElement;
    const targetRow: CreatureInstance['row'] = rawTargetRow === 'back' ? 'back' : 'front';

    let calc: ReturnType<typeof computeIntegerSkillDamage>;
    try {
      calc = computeIntegerSkillDamage({
        attackerAtk: bossAtk,
        skillPower: 100,
        basePower: chargeBasePower,
        powerScaleBp: bossPowerScaleBp,
        attackElement: chargeElement,
        defenderDef: targetDef,
        defenderElement: targetElement,
        defenderRow: targetRow,
        rowWeightBp: planned.rowWeightBp,
        defenderCorrodeStacks: safeGetStatusStacks(target, STATUS_CORRODE),
        defenderVulnerableStacks: safeGetStatusStacks(target, STATUS_VULNERABLE),
        attackerWeaknessStacks: bossWeakness,
        attackerClan: bossClan,
        attackerHp: safeBossHp,
        attackerMaxHp: bossMaxHp,
        attackerEmberStacks: bossEmberStacks,
        defenseBp: safeDefenseBp,
      });
    } catch {
      continue;
    }

    const safeShield = normalizeBossShield(rawTargetShield);
    const safeTotalDamage = clampNonNegInt(calc.totalDamage, Number.MAX_SAFE_INTEGER);
    const blockedByShield = chargePierceShield ? 0 : Math.min(safeShield, safeTotalDamage);
    const nextShield = safeShield - blockedByShield;
    const hpDamage = Math.min(safeHp, safeTotalDamage - blockedByShield);
    const nextHp = safeHp - hpDamage;
    const shieldBroken = !chargePierceShield && safeShield > 0 && nextShield === 0;
    const fainted = safeHp > 0 && nextHp === 0;

    let updatedTarget: CreatureInstance;
    try {
      updatedTarget = {
        ...target,
        shield: nextShield,
        hp: nextHp,
      };
    } catch {
      continue;
    }

    damageTaken += hpDamage;
    targetsHit += 1;

    events.push({
      type: 'attack_resolved',
      actorUid: bossUnitUid,
      targetUid,
      skillId: chargeUltimateId,
      damage: hpDamage,
      relation: calc.relation,
      isCrit: false,
      blockedByShield,
    });

    if (shieldBroken) {
      brokenTargetIndices.push(planned.index);
      events.push({
        type: 'shield_broken',
        targetUid,
      });
    }

    if (fainted) {
      creaturesLost += 1;
      if (planned.index === safeActiveIndex) {
        activeFainted = true;
      }
      events.push({
        type: 'unit_fainted',
        uid: targetUid,
        side: 'player',
      });
    } else if (updatedTarget.hp > 0) {
      if (hpDamage > 0) {
        damagedTargetIndices.push(planned.index);
      }
      updatedTarget = applyUltimateStatusToTarget(
        updatedTarget,
        STATUS_CORRODE,
        chargeApplyCorrode,
        events,
      );
      updatedTarget = applyUltimateStatusToTarget(
        updatedTarget,
        STATUS_SEAL,
        chargeApplySeal,
        events,
      );
      updatedTarget = applyUltimateStatusToTarget(
        updatedTarget,
        STATUS_WEAKNESS,
        chargeApplyWeakness,
        events,
      );
      updatedTarget = applyUltimateStatusToTarget(
        updatedTarget,
        STATUS_VULNERABLE,
        chargeApplyVulnerable,
        events,
      );
    }

    nextPartyMembers[planned.index] = updatedTarget;
  }

  if (targetsHit === 0) {
    return failClosed(bossState, enemies, partyMembers, bossSpeciesId);
  }

  let nextEnemies = enemies;
  if (
    typeof chargeApplySelfEmber === 'number' &&
    Number.isFinite(chargeApplySelfEmber) &&
    chargeApplySelfEmber > 0
  ) {
    const emberMutation = safeAddStatusStacks(boss, STATUS_EMBER, chargeApplySelfEmber);
    if (emberMutation.addedStacks > 0) {
      nextEnemies = replaceBoundedArraySlot(
        enemies,
        bossIdx,
        emberMutation.updatedUnit,
        MAX_SAFE_ENEMY_SCAN,
      );
      events.push({
        type: 'status_applied',
        targetUid: bossUnitUid,
        statusId: STATUS_EMBER,
        stacks: emberMutation.addedStacks,
      });
    }
  }

  events.push({
    type: 'boss_ultimate_unleashed',
    bossUid,
    ultimateId: chargeUltimateId,
    element: chargeElement,
    totalDamage: damageTaken,
    targetsHit,
    phase: normalizeBossPhase(rawBossPhase),
    targetRow: chargeTargetRow,
  });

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
  if (!isNonArrayObject(params)) {
    return {
      bossState: null as unknown as BossBattleState,
      enemies: [],
      events: [],
    };
  }
  let bossState: BossBattleState;
  let enemies: readonly CreatureInstance[];
  let battleTurn: unknown;
  try {
    bossState = params.bossState;
    enemies = params.enemies;
    battleTurn = params.battleTurn;
  } catch {
    return {
      bossState: null as unknown as BossBattleState,
      enemies: [],
      events: [],
    };
  }
  if (!isNonArrayObject(bossState)) {
    return {
      bossState,
      enemies,
      events: [],
    };
  }
  let rawBossUid: unknown;
  let rawArchetypeId: unknown;
  let rawPhase: unknown;
  let rawCharge: unknown;
  let rawTurnsSinceCharge: unknown;
  try {
    rawBossUid = bossState.bossUid;
    rawArchetypeId = bossState.archetypeId;
    rawPhase = bossState.phase;
    rawCharge = bossState.charge;
    rawTurnsSinceCharge = bossState.turnsSinceCharge;
  } catch {
    return {
      bossState,
      enemies,
      events: [],
    };
  }
  if (typeof rawBossUid !== 'string') {
    return {
      bossState,
      enemies,
      events: [],
    };
  }
  const bossUid = rawBossUid;
  const bossIdx = findBossIndex(enemies, bossUid);
  const boss = bossIdx >= 0 ? safeReadArraySlot(enemies, bossIdx) : undefined;
  const rawBossHp = isUnitObject(boss) ? safeGetProp(boss, 'hp') : undefined;
  const safeBossHp = clampLivingUnitHp(rawBossHp);
  const bossDefeated =
    isUnitObject(boss) && typeof rawBossHp === 'number' && Number.isFinite(rawBossHp) && rawBossHp <= 0;
  if (!isUnitObject(boss) || safeBossHp <= 0) {
    let nextEnemies = enemies;
    const collapseEvents: BossTurnEndSimEvent[] = [];
    if (bossDefeated) {
      const rawEnemiesLen = safeReadArrayLength(enemies);
      if (rawEnemiesLen > 0) {
        const enemyScanLen =
          rawEnemiesLen > MAX_SAFE_ENEMY_SCAN ? MAX_SAFE_ENEMY_SCAN : rawEnemiesLen;
        let mapped: CreatureInstance[] | null = null;
        const hasValidBossUid = isValidNonEmptyId(bossUid);
        for (let idx = 0; idx < enemyScanLen; idx += 1) {
          const enemy = safeReadArraySlot(enemies, idx);
          if (!isLivingUnit(enemy) || idx === bossIdx) {
            continue;
          }
          const rawEnemyUid = safeGetProp(enemy, 'uid');
          if (hasValidBossUid && rawEnemyUid === bossUid) {
            continue;
          }
          const rawEnemyShield = safeGetProp(enemy, 'shield');
          const safeEnemyShield = clampNonNegInt(rawEnemyShield, MAX_SAFE_BOSS_STAT);
          const hasMalformedShield =
            typeof rawEnemyShield !== 'number' ||
            !Number.isFinite(rawEnemyShield) ||
            (safeEnemyShield === 0 &&
              (rawEnemyShield !== 0 || Object.is(rawEnemyShield, -0)));
          const existingVuln = safeGetStatusStacks(enemy, STATUS_VULNERABLE);
          if (safeEnemyShield <= 0 && !hasMalformedShield && existingVuln >= 2) {
            continue;
          }
          let updatedEnemy: CreatureInstance = enemy;
          if (safeEnemyShield > 0 || hasMalformedShield) {
            try {
              updatedEnemy = { ...enemy, shield: 0 };
            } catch {
              continue;
            }
          }
          if (existingVuln < 2) {
            updatedEnemy = safeSetStatusStacks(updatedEnemy, STATUS_VULNERABLE, 2);
          }
          if (mapped === null) {
            mapped = copyBoundedArrayWithLength(enemies, enemyScanLen);
          }
          mapped[idx] = updatedEnemy;
          const hasValidEnemyUid = isValidNonEmptyId(rawEnemyUid);
          if (safeEnemyShield > 0 && hasValidEnemyUid) {
            collapseEvents.push({
              type: 'shield_broken',
              targetUid: rawEnemyUid,
            });
          }
          if (existingVuln < 2 && hasValidEnemyUid) {
            collapseEvents.push({
              type: 'status_applied',
              targetUid: rawEnemyUid,
              statusId: STATUS_VULNERABLE,
              stacks: 2 - existingVuln,
            });
          }
        }
        if (mapped !== null) {
          nextEnemies = mapped;
        }
      }
    }
    return {
      bossState: clearBossChargeForDeadBoss(bossState),
      enemies: nextEnemies,
      events: collapseEvents,
    };
  }

  const specForCap =
    typeof rawArchetypeId === 'string'
      ? getBossArchetypeSpec(rawArchetypeId as BossBattleState['archetypeId'])
      : undefined;
  const activePhaseTrans = Array.isArray(specForCap?.phaseTransitions)
    ? specForCap.phaseTransitions.find((t) => t != null && t.phase === rawPhase)
    : undefined;
  let cappedBoss = boss;
  let workingEnemies = enemies;
  if (activePhaseTrans?.maxSelfEmber !== undefined) {
    const emberCap = clampNonNegInt(activePhaseTrans.maxSelfEmber, MAX_VALID_STATUS_STACKS);
    if (safeGetStatusStacks(cappedBoss, STATUS_EMBER) > emberCap) {
      cappedBoss = safeSetStatusStacks(cappedBoss, STATUS_EMBER, emberCap);
      workingEnemies = replaceBoundedArraySlot(enemies, bossIdx, cappedBoss, MAX_SAFE_ENEMY_SCAN);
    }
  }

  if (rawCharge != null) {
    if (!isNonArrayObject(rawCharge)) {
      return {
        bossState,
        enemies: workingEnemies,
        events: [],
      };
    }
    let rawRemainingTurns: unknown;
    try {
      rawRemainingTurns = rawCharge['remainingTurns'];
    } catch {
      return {
        bossState,
        enemies: workingEnemies,
        events: [],
      };
    }
    const currentRemaining = clampNonNegInt(rawRemainingTurns, MAX_VALID_CHARGE_TURNS);
    if (currentRemaining > 1) {
      const chargeObj = rawCharge as unknown as BossChargeState;
      try {
        return {
          bossState: {
            ...bossState,
            turnsSinceCharge: clampNonNegInt(rawTurnsSinceCharge, MAX_VALID_COUNTER),
            charge: {
              ...chargeObj,
              remainingTurns: currentRemaining - 1,
            },
          },
          enemies: workingEnemies,
          events: [],
        };
      } catch {
        return {
          bossState,
          enemies: workingEnemies,
          events: [],
        };
      }
    }
    try {
      return {
        bossState: {
          ...bossState,
          turnsSinceCharge: 0,
          charge: null,
        },
        enemies: workingEnemies,
        events: [],
      };
    } catch {
      return {
        bossState,
        enemies: workingEnemies,
        events: [],
      };
    }
  }

  const safeTurn = clampNonNegInt(battleTurn, MAX_VALID_COUNTER);
  const safeTurnsSinceCharge = clampNonNegInt(rawTurnsSinceCharge, MAX_VALID_COUNTER);
  const nextTurnsSinceCharge = Math.min(MAX_VALID_COUNTER, safeTurnsSinceCharge + 1);
  const spec = specForCap;
  const chargeSpec =
    rawPhase === 1 || rawPhase === 2 || rawPhase === 3 ? spec?.phaseCharges[rawPhase] : undefined;

  if (chargeSpec === undefined) {
    try {
      return {
        bossState: {
          ...bossState,
          turnsSinceCharge: nextTurnsSinceCharge,
        },
        enemies: workingEnemies,
        events: [],
      };
    } catch {
      return {
        bossState,
        enemies: workingEnemies,
        events: [],
      };
    }
  }

  const shouldStartCharge =
    chargeSpec.firstChargeTurn !== undefined && safeTurn < chargeSpec.firstChargeTurn
      ? false
      : (chargeSpec.firstChargeTurn !== undefined && safeTurn === chargeSpec.firstChargeTurn) ||
        nextTurnsSinceCharge >= chargeSpec.chargeCadenceTurns;

  if (!shouldStartCharge) {
    try {
      return {
        bossState: {
          ...bossState,
          turnsSinceCharge: nextTurnsSinceCharge,
        },
        enemies: workingEnemies,
        events: [],
      };
    } catch {
      return {
        bossState,
        enemies: workingEnemies,
        events: [],
      };
    }
  }

  const targetShield = clampNonNegInt(chargeSpec.chargeShieldGain, MAX_SAFE_BOSS_STAT);
  const rawCappedShield = safeGetProp(cappedBoss, 'shield');
  const safeBossShield = normalizeBossShield(rawCappedShield);
  const nextShield = Math.min(MAX_SAFE_BOSS_STAT, Math.max(safeBossShield, targetShield));
  const actualShieldGained = nextShield - safeBossShield;
  const shieldChanged =
    actualShieldGained > 0 ||
    rawCappedShield !== nextShield ||
    Object.is(rawCappedShield, -0);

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

  let nextBossState: BossBattleState;
  try {
    nextBossState = {
      ...bossState,
      turnsSinceCharge: 0,
      charge: nextCharge,
    };
  } catch {
    return {
      bossState,
      enemies: workingEnemies,
      events: [],
    };
  }

  let nextEnemies = workingEnemies;
  if (shieldChanged) {
    let updatedBoss: CreatureInstance;
    try {
      updatedBoss = { ...cappedBoss, shield: nextShield };
    } catch {
      return {
        bossState,
        enemies: workingEnemies,
        events: [],
      };
    }
    nextEnemies = replaceBoundedArraySlot(
      workingEnemies,
      bossIdx,
      updatedBoss,
      MAX_SAFE_ENEMY_SCAN,
    );
  }

  const startedEvent: BossSimEvent = {
    type: 'boss_charge_started',
    bossUid,
    ultimateId: nextCharge.ultimateId,
    element: nextCharge.element,
    remainingTurns: nextCharge.remainingTurns,
    shieldGained: actualShieldGained,
    interruptKinds: [...nextCharge.interruptKinds],
  };

  return {
    bossState: nextBossState,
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
  if (!isNonArrayObject(bossState) || !isUnitObject(target)) {
    return false;
  }
  try {
    const bossUid: unknown = bossState.bossUid;
    const targetUid: unknown = target.uid;
    const phase: unknown = bossState.phase;
    const maxPhases: unknown = bossState.maxPhases;
    return (
      typeof bossUid === 'string' &&
      bossUid.trim().length > 0 &&
      bossUid === targetUid &&
      typeof phase === 'number' &&
      typeof maxPhases === 'number' &&
      Number.isFinite(phase) &&
      Number.isFinite(maxPhases) &&
      phase < maxPhases
    );
  } catch {
    return false;
  }
}
