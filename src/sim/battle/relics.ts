import type {
  AffixDef,
  AtomicOp,
  Clan,
  ContentPack,
  CreatureInstance,
  Element,
  PartyState,
  Rarity,
  RelicDef,
  RelicInstance,
  SimEvent,
  TriggeredEffect,
} from '../types';
import { BP_UNIT } from './damage';
import {
  applyEnemyHostilityDelta,
  initHostilityReliefByUid,
  serializeHostilityReliefByUid,
} from './hostilityRelief';
import { evaluateRelicSynergies } from './relicSynergy';

export { applyEnemyHostilityDelta, initHostilityReliefByUid, serializeHostilityReliefByUid };
import {
  STATUS_CHARGE_LOCK,
  STATUS_WEAKNESS,
  addStatusStacks,
  getStatusStacks,
} from './statuses';

const MIN_MULT_BP = 2500;
const MAX_MULT_BP = 30000;
const MAX_PACT_BONUS_BP = 5000;
const MAX_FLAT_SHIELD = 10000;
const MAX_FLAT_CHARGE = 10;
const MAX_HOSTILITY_DELTA = 1000;
const MAX_STATUS_BONUS = 10;
const MAX_FLOOR_HEAL_DELTA_BP = 5000;
const MAX_HP_BP_OP = 5000;
const MAX_ECHO_RATIO_DELTA_BP = 20000;
const MAX_SELF_HP_COST_DELTA_BP = 10000;
const MAX_EVADE_COST_DELTA_BP = 10000;
const MAX_SAFE_UNIT_HP = 1000000;

export interface RelicStatusOp {
  readonly statusId: string;
  readonly stacks: number;
  readonly duration: number;
  readonly target: 'enemy' | 'self';
  readonly onceKey?: string;
}

export interface RelicCombatProfile {
  readonly hasActiveEffects: boolean;
  readonly offenseBp: number;
  readonly detonateOffenseBp: number;
  readonly defenseBp: number;
  readonly echoDamageBp: number;
  readonly echoRatioDeltaBp: number;
  readonly selfHpCostDeltaBp: number;
  readonly evadeCostDeltaBp: number;
  readonly pactBonusBp: number;
  readonly breakWeaknessEnemyStacks: number;
  readonly breakWeaknessSelfStacks: number;
  readonly onHitStatusOps: readonly RelicStatusOp[];
  readonly onHitHealBp: number;
  readonly onHitDrainBp: number;
  readonly floorHealDeltaBp: number;
  readonly visionRadiusDelta: number;
  readonly floorHostilityDelta: number;
  readonly battleStartShieldActive: number;
  readonly battleStartChargeParty: number;
  readonly battleStartHostilityDelta: number;
  readonly battleStartHealPartyBp: number;
  readonly battleStartDrainActiveBp: number;
  readonly battleStartStatusesSelf: readonly RelicStatusOp[];
  readonly battleStartStatusesEnemy: readonly RelicStatusOp[];
}

export interface RelicStatusBonusEntry {
  readonly stacks: number;
  readonly onceKey?: string;
}

export interface RelicDamageOnceEntry {
  readonly key: string;
  readonly deltaBp: number;
}

export interface AttackerRelicModifiers {
  readonly offenseBp: number;
  readonly permanentOffenseBp: number;
  readonly permanentOffenseDeltaBp: number;
  readonly detonateOffenseBp: number;
  readonly permanentDetonateOffenseBp: number;
  readonly permanentDetonateOffenseDeltaBp: number;
  readonly echoRatioDeltaBp: number;
  readonly echoDamageBp: number;
  readonly selfHpCostDeltaBp: number;
  readonly statusBonusByStatusId: Readonly<Record<string, number>>;
  readonly statusBonusEntriesByStatusId: Readonly<Record<string, readonly RelicStatusBonusEntry[]>>;
  readonly directDamageOnceKeys: readonly string[];
  readonly detonateDamageOnceKeys: readonly string[];
  readonly directDamageOnceEntries: readonly RelicDamageOnceEntry[];
  readonly detonateDamageOnceEntries: readonly RelicDamageOnceEntry[];
  readonly selfHpCostOnceKeys: readonly string[];
  readonly echoRatioOnceKeys: readonly string[];
  readonly echoDamageOnceKeys: readonly string[];
  readonly onHitHealOnceKeys: readonly string[];
  readonly onHitDrainOnceKeys: readonly string[];
  readonly onHitStatusOps: readonly RelicStatusOp[];
  readonly onHitHealBp: number;
  readonly onHitDrainBp: number;
}

export const EMPTY_RELIC_COMBAT_PROFILE: RelicCombatProfile = Object.freeze({
  hasActiveEffects: false,
  offenseBp: BP_UNIT,
  detonateOffenseBp: BP_UNIT,
  defenseBp: BP_UNIT,
  echoDamageBp: BP_UNIT,
  echoRatioDeltaBp: 0,
  selfHpCostDeltaBp: 0,
  evadeCostDeltaBp: 0,
  pactBonusBp: 0,
  breakWeaknessEnemyStacks: 0,
  breakWeaknessSelfStacks: 0,
  onHitStatusOps: [],
  onHitHealBp: 0,
  onHitDrainBp: 0,
  floorHealDeltaBp: 0,
  visionRadiusDelta: 0,
  floorHostilityDelta: 0,
  battleStartShieldActive: 0,
  battleStartChargeParty: 0,
  battleStartHostilityDelta: 0,
  battleStartHealPartyBp: 0,
  battleStartDrainActiveBp: 0,
  battleStartStatusesSelf: [],
  battleStartStatusesEnemy: [],
});

export const EMPTY_ATTACKER_RELIC_MODIFIERS: AttackerRelicModifiers = Object.freeze({
  offenseBp: BP_UNIT,
  permanentOffenseBp: BP_UNIT,
  permanentOffenseDeltaBp: 0,
  detonateOffenseBp: BP_UNIT,
  permanentDetonateOffenseBp: BP_UNIT,
  permanentDetonateOffenseDeltaBp: 0,
  echoRatioDeltaBp: 0,
  echoDamageBp: BP_UNIT,
  selfHpCostDeltaBp: 0,
  statusBonusByStatusId: {},
  statusBonusEntriesByStatusId: {},
  directDamageOnceKeys: [],
  detonateDamageOnceKeys: [],
  directDamageOnceEntries: [],
  detonateDamageOnceEntries: [],
  selfHpCostOnceKeys: [],
  echoRatioOnceKeys: [],
  echoDamageOnceKeys: [],
  onHitHealOnceKeys: [],
  onHitDrainOnceKeys: [],
  onHitStatusOps: [],
  onHitHealBp: 0,
  onHitDrainBp: 0,
});

export function resolveLiveOffenseBpForOnceEntries(
  permanentDeltaBp: number,
  entries: readonly RelicDamageOnceEntry[],
  triggeredOnceKeys?: ReadonlySet<string>,
): { readonly offenseBp: number; readonly unconsumedKeys: readonly string[] } {
  const safePermDelta = Number.isFinite(permanentDeltaBp) ? Math.floor(permanentDeltaBp) : 0;
  let remainingDelta = 0;
  const unconsumedKeys: string[] = [];
  if (Array.isArray(entries)) {
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      if (entry === undefined) continue;
      if (triggeredOnceKeys !== undefined && triggeredOnceKeys.has(entry.key)) {
        continue;
      }
      if (!Number.isFinite(entry.deltaBp)) continue;
      remainingDelta += clampInt(entry.deltaBp, -7500, 20000, 0);
      unconsumedKeys.push(entry.key);
    }
  }
  return {
    offenseBp: clampInt(BP_UNIT + safePermDelta + remainingDelta, MIN_MULT_BP, MAX_MULT_BP, BP_UNIT),
    unconsumedKeys,
  };
}

function compareCodeUnits(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * Serializes a per-battle consumed `oncePerBattle` key set into a canonical sorted array,
 * returning `undefined` when empty so battles without consumed once-per-battle triggers keep clean state.
 */
export function serializeTriggeredOnceKeys(
  keys: ReadonlySet<string> | undefined,
): readonly string[] | undefined {
  if (keys === undefined || keys.size === 0) {
    return undefined;
  }
  const out: string[] = [];
  for (const k of keys) {
    if (typeof k === 'string' && k.length > 0 && !isUnsafeRecordKey(k)) {
      out.push(k);
    }
  }
  if (out.length === 0) {
    return undefined;
  }
  out.sort(compareCodeUnits);
  return out;
}

/**
 * Marks a list of `oncePerBattle` consumption keys into the active battle's working set.
 */
export function markOnceKeysConsumed(
  keys: readonly string[] | undefined,
  triggeredOnceKeys: Set<string> | undefined,
): void {
  if (keys === undefined || keys.length === 0 || triggeredOnceKeys === undefined) {
    return;
  }
  for (const key of keys) {
    if (key.length > 0 && !isUnsafeRecordKey(key)) {
      triggeredOnceKeys.add(key);
    }
  }
}

/**
 * Resolves and consumes bonus status stacks for `(side, statusId)` from active relic/affix entries,
 * marking each applied `oncePerBattle` entry in `triggeredOnceKeys` so it fires strictly once per battle.
 */
export function consumeRelicStatusBonus(
  statusBonusByStatusId: Readonly<Record<string, number>> | undefined,
  statusBonusEntriesByStatusId: Readonly<Record<string, readonly RelicStatusBonusEntry[]>> | undefined,
  side: 'self' | 'enemy',
  statusId: string,
  triggeredOnceKeys: Set<string> | undefined,
): number {
  const scopedKey = `${side}:${statusId}`;
  if (
    statusBonusEntriesByStatusId !== undefined &&
    Object.prototype.hasOwnProperty.call(statusBonusEntriesByStatusId, scopedKey)
  ) {
    const entries = statusBonusEntriesByStatusId[scopedKey];
    if (entries !== undefined && entries.length > 0) {
      let total = 0;
      for (const entry of entries) {
        const stacks = clampInt(entry.stacks, 0, MAX_STATUS_BONUS, 0);
        if (stacks <= 0) {
          continue;
        }
        if (entry.onceKey !== undefined) {
          if (triggeredOnceKeys !== undefined && triggeredOnceKeys.has(entry.onceKey)) {
            continue;
          }
          if (entry.onceKey.length > 0 && !isUnsafeRecordKey(entry.onceKey)) {
            triggeredOnceKeys?.add(entry.onceKey);
          }
        }
        total += stacks;
      }
      return clampInt(total, 0, MAX_STATUS_BONUS, 0);
    }
  }
  if (statusBonusByStatusId === undefined) {
    return 0;
  }
  const raw = Object.prototype.hasOwnProperty.call(statusBonusByStatusId, scopedKey)
    ? statusBonusByStatusId[scopedKey]
    : Object.prototype.hasOwnProperty.call(statusBonusByStatusId, statusId)
      ? statusBonusByStatusId[statusId]
      : 0;
  return clampInt(raw ?? 0, 0, MAX_STATUS_BONUS, 0);
}

function clampInt(value: number, min: number, max: number, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    const safeFallback = fallback < min ? min : fallback > max ? max : fallback;
    return safeFallback === 0 ? 0 : safeFallback;
  }
  const floored = Math.floor(value);
  const clamped = floored < min ? min : floored > max ? max : floored;
  return clamped === 0 ? 0 : clamped;
}

function isUnsafeRecordKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

function isAliveUnit(unit: CreatureInstance | null | undefined): unit is CreatureInstance {
  return unit != null && typeof unit.hp === 'number' && Number.isFinite(unit.hp) && unit.hp > 0;
}

function safePositiveHp(unit: CreatureInstance | null | undefined): number {
  return unit == null ? 0 : clampInt(unit.hp, 0, MAX_SAFE_UNIT_HP, 0);
}

function safePositiveMaxHp(unit: CreatureInstance | null | undefined): number {
  return unit == null ? 0 : clampInt(unit.maxHp, 0, MAX_SAFE_UNIT_HP, 0);
}

function emitStatusOrWeaknessEvent(
  events: SimEvent[],
  targetUid: string,
  statusId: string,
  addedStacks: number,
  totalStacks: number,
): void {
  if (addedStacks <= 0) {
    return;
  }
  if (statusId === STATUS_WEAKNESS) {
    events.push({
      type: 'weakness_applied',
      targetUid,
      stacks: addedStacks,
      totalWeakness: totalStacks,
    });
  } else {
    events.push({
      type: 'status_applied',
      targetUid,
      statusId,
      stacks: addedStacks,
    });
  }
}

function recordTriggeredStatusOp(
  trig: TriggeredEffect,
  statusBonusByStatusId: Record<string, number>,
  statusBonusEntriesByStatusId: Record<string, RelicStatusBonusEntry[]>,
  onHitStatusOps: RelicStatusOp[],
  onceKey?: string,
): void {
  const op = trig.op;
  const activeOnceKey = trig.oncePerBattle === true ? onceKey : undefined;
  if (op.op === 'apply_status') {
    const stacks = clampInt(op.stacks, 0, MAX_STATUS_BONUS);
    const statusId = typeof op.statusId === 'string' ? op.statusId.trim() : '';
    if (stacks > 0 && statusId.length > 0 && !isUnsafeRecordKey(statusId)) {
      if (typeof trig.triggerStatusId === 'string' && trig.triggerStatusId.trim().length > 0) {
        const rawKey = trig.triggerStatusId.trim();
        if (!isUnsafeRecordKey(rawKey)) {
          const scopedKey = `${op.target}:${rawKey}`;
          statusBonusByStatusId[scopedKey] = clampInt(
            (statusBonusByStatusId[scopedKey] ?? 0) + stacks,
            0,
            MAX_STATUS_BONUS,
          );
          const list = statusBonusEntriesByStatusId[scopedKey] ?? [];
          list.push(activeOnceKey !== undefined ? { stacks, onceKey: activeOnceKey } : { stacks });
          statusBonusEntriesByStatusId[scopedKey] = list;
        }
      } else {
        onHitStatusOps.push({
          statusId,
          stacks,
          duration: clampInt(op.duration, 0, 10),
          target: op.target,
          ...(activeOnceKey !== undefined ? { onceKey: activeOnceKey } : {}),
        });
      }
    }
  } else if (op.op === 'apply_weakness') {
    const stacks = clampInt(op.stacks, 0, MAX_STATUS_BONUS);
    if (stacks > 0) {
      if (typeof trig.triggerStatusId === 'string' && trig.triggerStatusId.trim().length > 0) {
        const rawKey = trig.triggerStatusId.trim();
        if (!isUnsafeRecordKey(rawKey)) {
          const scopedKey = `${op.target}:${rawKey}`;
          statusBonusByStatusId[scopedKey] = clampInt(
            (statusBonusByStatusId[scopedKey] ?? 0) + stacks,
            0,
            MAX_STATUS_BONUS,
          );
          const list = statusBonusEntriesByStatusId[scopedKey] ?? [];
          list.push(activeOnceKey !== undefined ? { stacks, onceKey: activeOnceKey } : { stacks });
          statusBonusEntriesByStatusId[scopedKey] = list;
        }
      } else {
        onHitStatusOps.push({
          statusId: STATUS_WEAKNESS,
          stacks,
          duration: 0,
          target: op.target,
          ...(activeOnceKey !== undefined ? { onceKey: activeOnceKey } : {}),
        });
      }
    }
  }
}

function isValidTriggeredEffect(t: unknown): t is TriggeredEffect {
  if (t == null || typeof t !== 'object' || Array.isArray(t)) {
    return false;
  }
  const op = (t as { readonly op?: unknown }).op;
  return op != null && typeof op === 'object' && !Array.isArray(op);
}

function collectRelicEffects(def: RelicDef): readonly TriggeredEffect[] {
  const rawEffects = Array.isArray(def.effects) ? def.effects : [];
  const validEffects: TriggeredEffect[] = [];
  for (let i = 0; i < rawEffects.length; i += 1) {
    const trig = rawEffects[i];
    if (isValidTriggeredEffect(trig)) {
      validEffects.push(trig);
    }
  }
  if (isValidTriggeredEffect(def.downside)) {
    validEffects.push(def.downside);
  }
  return validEffects;
}

function addSafeShield(current: number, delta: number): number {
  const safeCurrent = clampInt(current, 0, MAX_SAFE_UNIT_HP);
  const safeDelta = clampInt(delta, 0, MAX_FLAT_SHIELD);
  return Math.min(MAX_SAFE_UNIT_HP, safeCurrent + safeDelta);
}

function matchesTriggerScope(
  trig: TriggeredEffect,
  clan: Clan | undefined,
  element: Element | undefined,
  onceKey?: string,
  triggeredOnceKeys?: ReadonlySet<string>,
): boolean {
  if (trig == null || typeof trig !== 'object') {
    return false;
  }
  if (trig.clanFilter !== undefined && trig.clanFilter !== clan) {
    return false;
  }
  if (trig.elementFilter !== undefined && trig.elementFilter !== element) {
    return false;
  }
  if (
    trig.oncePerBattle === true &&
    onceKey !== undefined &&
    triggeredOnceKeys !== undefined &&
    triggeredOnceKeys.has(onceKey)
  ) {
    return false;
  }
  return true;
}

/**
 * Aggregates pure-integer run-wide, defensive, pact, battle-start, and dungeon modifiers
 * from all active `RelicInstance`s plus the active party beast's `AffixStatMod.pactBonusBp`
 * strictly from `ContentPack` data (supporting both v1.1/v1.2 and v1.3 additive ops).
 */
export function computeRelicCombatProfile(
  relics: readonly RelicInstance[] | undefined,
  party: PartyState | undefined,
  content?: ContentPack,
  relicSynergyMode?: boolean,
): RelicCombatProfile {
  if (content == null || typeof content !== 'object') {
    return EMPTY_RELIC_COMBAT_PROFILE;
  }
  const contentAffixes = Array.isArray(content.affixes) ? content.affixes : [];
  const contentRelics = Array.isArray(content.relics) ? content.relics : [];

  let pactBonusBp = 0;
  const activeMember =
    party != null && typeof party === 'object' && Array.isArray(party.members)
      ? party.members[party.activeIndex]
      : undefined;
  const activeAffixes = Array.isArray(activeMember?.affixes) ? activeMember.affixes : [];
  if (
    activeMember != null &&
    Number.isFinite(activeMember.hp) &&
    activeMember.hp > 0 &&
    activeAffixes.length > 0 &&
    contentAffixes.length > 0
  ) {
    for (const affixId of activeAffixes) {
      const affixDef =
        typeof affixId === 'string'
          ? contentAffixes.find(
              (a) =>
                a != null &&
                typeof a === 'object' &&
                !Array.isArray(a) &&
                typeof a.id === 'string' &&
                a.id === affixId,
            )
          : undefined;
      const bonus = affixDef?.statMod?.pactBonusBp;
      if (bonus !== undefined && Number.isFinite(bonus)) {
        pactBonusBp += clampInt(bonus, -MAX_PACT_BONUS_BP, MAX_PACT_BONUS_BP);
      }
    }
  }

  const activeRelics = collectActiveRelics(relics);
  if (activeRelics.length === 0 || contentRelics.length === 0) {
    if (pactBonusBp === 0) {
      return EMPTY_RELIC_COMBAT_PROFILE;
    }
    return {
      ...EMPTY_RELIC_COMBAT_PROFILE,
      hasActiveEffects: true,
      pactBonusBp: clampInt(pactBonusBp, -MAX_PACT_BONUS_BP, MAX_PACT_BONUS_BP),
    };
  }

  let offenseDeltaBp = 0;
  let detonateOffenseDeltaBp = 0;
  let defenseReduceBp = 0;
  let echoDamageDeltaBp = 0;
  let echoRatioDeltaBp = 0;
  let selfHpCostDeltaBp = 0;
  let evadeCostDeltaBp = 0;
  let breakWeaknessEnemyStacks = 0;
  let breakWeaknessSelfStacks = 0;
  const onHitStatusOps: RelicStatusOp[] = [];
  let onHitHealBp = 0;
  let onHitDrainBp = 0;
  let floorHealDeltaBp = 0;
  let visionRadiusDelta = 0;
  let floorHostilityDelta = 0;
  let battleStartShieldActive = 0;
  let battleStartChargeParty = 0;
  let battleStartHostilityDelta = 0;
  let battleStartHealPartyBp = 0;
  let battleStartDrainActiveBp = 0;
  const battleStartStatusesSelf: RelicStatusOp[] = [];
  const battleStartStatusesEnemy: RelicStatusOp[] = [];

  for (const relic of activeRelics) {
    const def = contentRelics.find(
      (r) =>
        r != null &&
        typeof r === 'object' &&
        !Array.isArray(r) &&
        typeof r.id === 'string' &&
        r.id === relic.id,
    );
    if (def === undefined) {
      continue;
    }

    const effects = collectRelicEffects(def);
    const hasBattleStartHostilityOp = effects.some(
      (t) => t.hook === 'on_battle_start' && t.op.op === 'modify_hostility',
    );

    if (def.dungeonMod != null && typeof def.dungeonMod === 'object' && !Array.isArray(def.dungeonMod)) {
      if (def.dungeonMod.visionRadiusDelta !== undefined) {
        visionRadiusDelta += clampInt(def.dungeonMod.visionRadiusDelta, -3, 3);
      }
      // Avoid double-counting hostility when a v1.1 relic declares BOTH on_battle_start modify_hostility
      // and dungeonMod.floorHostilityDelta from the same underlying hostility_delta modifier.
      if (def.dungeonMod.floorHostilityDelta !== undefined && !hasBattleStartHostilityOp) {
        floorHostilityDelta += clampInt(def.dungeonMod.floorHostilityDelta, -50, 50);
      }
    }

    for (const trig of effects) {
      const op: AtomicOp = trig.op;
      switch (trig.hook) {
        case 'on_hit': {
          if (op.op === 'add_damage_bp') {
            if (trig.clanFilter === undefined && trig.elementFilter === undefined) {
              const val = clampInt(op.value, -7500, 20000);
              offenseDeltaBp += val;
              if (val > 0) {
                detonateOffenseDeltaBp += val;
              }
            }
          } else if (op.op === 'modify_self_hp_cost_bp') {
            if (
              trig.clanFilter === undefined &&
              trig.elementFilter === undefined &&
              trig.oncePerBattle !== true
            ) {
              selfHpCostDeltaBp += clampInt(op.value, -7500, MAX_SELF_HP_COST_DELTA_BP);
            }
          } else if (op.op === 'modify_echo_ratio_bp') {
            if (trig.clanFilter === undefined) {
              echoRatioDeltaBp += clampInt(op.value, -10000, MAX_ECHO_RATIO_DELTA_BP);
            }
          } else if (op.op === 'apply_status') {
            if (
              trig.clanFilter === undefined &&
              trig.elementFilter === undefined &&
              trig.triggerStatusId === undefined
            ) {
              const stacks = clampInt(op.stacks, 0, MAX_STATUS_BONUS);
              const trimmedStatusId = typeof op.statusId === 'string' ? op.statusId.trim() : '';
              if (stacks > 0 && trimmedStatusId.length > 0 && !isUnsafeRecordKey(trimmedStatusId)) {
                onHitStatusOps.push({
                  statusId: trimmedStatusId,
                  stacks,
                  duration: clampInt(op.duration, 0, 10),
                  target: op.target,
                });
              }
            }
          } else if (op.op === 'apply_weakness') {
            if (
              trig.clanFilter === undefined &&
              trig.elementFilter === undefined &&
              trig.triggerStatusId === undefined
            ) {
              const stacks = clampInt(op.stacks, 0, MAX_STATUS_BONUS);
              if (stacks > 0) {
                onHitStatusOps.push({
                  statusId: STATUS_WEAKNESS,
                  stacks,
                  duration: 0,
                  target: op.target,
                });
              }
            }
          } else if (op.op === 'heal_hp_bp') {
            onHitHealBp += clampInt(op.value, 0, MAX_HP_BP_OP);
          } else if (op.op === 'drain_hp_bp') {
            onHitDrainBp += clampInt(op.value, 0, MAX_HP_BP_OP);
          }
          break;
        }

        case 'on_damaged': {
          if (op.op === 'reduce_damage_taken_bp') {
            defenseReduceBp += clampInt(op.value, -20000, 7500);
          }
          break;
        }

        case 'on_break': {
          if (op.op === 'apply_weakness') {
            const stacks = clampInt(op.stacks, 0, MAX_STATUS_BONUS);
            if (op.target === 'enemy') {
              breakWeaknessEnemyStacks += stacks;
            } else {
              breakWeaknessSelfStacks += stacks;
            }
          }
          break;
        }

        case 'on_turn_end': {
          if (op.op === 'add_damage_bp') {
            if (trig.clanFilter === undefined) {
              echoDamageDeltaBp += clampInt(op.value, -7500, 20000);
            }
          } else if (op.op === 'modify_echo_ratio_bp') {
            if (trig.clanFilter === undefined) {
              echoRatioDeltaBp += clampInt(op.value, -10000, MAX_ECHO_RATIO_DELTA_BP);
            }
          }
          break;
        }

        case 'on_pact_calc': {
          if (op.op === 'modify_pact_bp') {
            pactBonusBp += clampInt(op.value, -MAX_PACT_BONUS_BP, MAX_PACT_BONUS_BP);
          }
          break;
        }

        case 'on_floor_enter': {
          if (op.op === 'heal_hp_bp') {
            floorHealDeltaBp += clampInt(op.value, 0, MAX_FLOOR_HEAL_DELTA_BP);
          } else if (op.op === 'drain_hp_bp') {
            floorHealDeltaBp -= clampInt(op.value, 0, MAX_FLOOR_HEAL_DELTA_BP);
          } else if (op.op === 'modify_evade_cost_bp') {
            evadeCostDeltaBp += clampInt(op.value, -MAX_EVADE_COST_DELTA_BP, MAX_EVADE_COST_DELTA_BP);
          }
          break;
        }

        case 'on_battle_start': {
          if (op.op === 'add_shield') {
            battleStartShieldActive += clampInt(op.amount, 0, MAX_FLAT_SHIELD);
          } else if (op.op === 'gain_charge') {
            battleStartChargeParty += clampInt(op.amount, 0, MAX_FLAT_CHARGE);
          } else if (op.op === 'modify_hostility') {
            battleStartHostilityDelta += clampInt(
              op.delta,
              -MAX_HOSTILITY_DELTA,
              MAX_HOSTILITY_DELTA,
            );
          } else if (op.op === 'heal_hp_bp') {
            battleStartHealPartyBp += clampInt(op.value, 0, MAX_HP_BP_OP);
          } else if (op.op === 'drain_hp_bp') {
            battleStartDrainActiveBp += clampInt(op.value, 0, MAX_HP_BP_OP);
          } else if (op.op === 'apply_status') {
            const stacks = clampInt(op.stacks, 0, MAX_STATUS_BONUS);
            const statusId = typeof op.statusId === 'string' ? op.statusId.trim() : '';
            if (stacks > 0 && statusId.length > 0 && !isUnsafeRecordKey(statusId)) {
              const entry: RelicStatusOp = {
                statusId,
                stacks,
                duration: clampInt(op.duration, 0, 10),
                target: op.target,
              };
              if (op.target === 'enemy') {
                battleStartStatusesEnemy.push(entry);
              } else {
                battleStartStatusesSelf.push(entry);
              }
            }
          } else if (op.op === 'apply_weakness') {
            const stacks = clampInt(op.stacks, 0, MAX_STATUS_BONUS);
            if (stacks > 0) {
              const entry: RelicStatusOp = {
                statusId: STATUS_WEAKNESS,
                stacks,
                duration: 0,
                target: op.target,
              };
              if (op.target === 'enemy') {
                battleStartStatusesEnemy.push(entry);
              } else {
                battleStartStatusesSelf.push(entry);
              }
            }
          }
          break;
        }

        default:
          break;
      }
    }
  }

  if (relicSynergyMode === true) {
    const synergy = evaluateRelicSynergies(activeRelics, content).bonuses;
    offenseDeltaBp += synergy.offenseBp;
    detonateOffenseDeltaBp += synergy.detonateOffenseBp;
    defenseReduceBp -= synergy.defenseBp;
    echoDamageDeltaBp += synergy.echoDamageBp;
    echoRatioDeltaBp += synergy.echoRatioDeltaBp;
    selfHpCostDeltaBp += synergy.selfHpCostDeltaBp;
    pactBonusBp += synergy.pactBonusBp;
    breakWeaknessEnemyStacks += synergy.breakWeaknessEnemyStacks;
    onHitHealBp += synergy.onHitHealBp;
    floorHealDeltaBp += synergy.floorHealDeltaBp;
    battleStartShieldActive += synergy.battleStartShieldActive;
    battleStartChargeParty += synergy.battleStartChargeParty;
    battleStartHostilityDelta += synergy.battleStartHostilityDelta;
  }

  return {
    hasActiveEffects: true,
    offenseBp: clampInt(BP_UNIT + offenseDeltaBp, MIN_MULT_BP, MAX_MULT_BP),
    detonateOffenseBp: clampInt(BP_UNIT + detonateOffenseDeltaBp, MIN_MULT_BP, MAX_MULT_BP),
    defenseBp: clampInt(BP_UNIT - defenseReduceBp, MIN_MULT_BP, MAX_MULT_BP),
    echoDamageBp: clampInt(BP_UNIT + echoDamageDeltaBp, MIN_MULT_BP, MAX_MULT_BP),
    echoRatioDeltaBp: clampInt(echoRatioDeltaBp, -10000, MAX_ECHO_RATIO_DELTA_BP),
    selfHpCostDeltaBp: clampInt(selfHpCostDeltaBp, -7500, MAX_SELF_HP_COST_DELTA_BP),
    evadeCostDeltaBp: clampInt(evadeCostDeltaBp, -MAX_EVADE_COST_DELTA_BP, MAX_EVADE_COST_DELTA_BP),
    pactBonusBp: clampInt(pactBonusBp, -MAX_PACT_BONUS_BP, MAX_PACT_BONUS_BP),
    breakWeaknessEnemyStacks: clampInt(breakWeaknessEnemyStacks, 0, MAX_STATUS_BONUS),
    breakWeaknessSelfStacks: clampInt(breakWeaknessSelfStacks, 0, MAX_STATUS_BONUS),
    onHitStatusOps,
    onHitHealBp: clampInt(onHitHealBp, 0, MAX_HP_BP_OP),
    onHitDrainBp: clampInt(onHitDrainBp, 0, MAX_HP_BP_OP),
    floorHealDeltaBp: clampInt(
      floorHealDeltaBp,
      -MAX_FLOOR_HEAL_DELTA_BP,
      MAX_FLOOR_HEAL_DELTA_BP,
    ),
    visionRadiusDelta: clampInt(visionRadiusDelta, -2, 3),
    floorHostilityDelta: clampInt(floorHostilityDelta, -20, 40),
    battleStartShieldActive: clampInt(battleStartShieldActive, 0, MAX_FLAT_SHIELD),
    battleStartChargeParty: clampInt(battleStartChargeParty, 0, MAX_FLAT_CHARGE),
    battleStartHostilityDelta: clampInt(
      battleStartHostilityDelta,
      -MAX_HOSTILITY_DELTA,
      MAX_HOSTILITY_DELTA,
    ),
    battleStartHealPartyBp: clampInt(battleStartHealPartyBp, 0, MAX_HP_BP_OP),
    battleStartDrainActiveBp: clampInt(battleStartDrainActiveBp, 0, MAX_HP_BP_OP),
    battleStartStatusesSelf,
    battleStartStatusesEnemy,
  };
}

/**
 * Resolves attacker-scoped offensive & status relic/affix modifiers for a specific player cast,
 * honoring v1.3 `clanFilter`, `elementFilter`, `triggerStatusId`, `oncePerBattle`, and
 * global direct-damage drawback exemption on `detonate_status`.
 */
export function resolveAttackerRelicModifiers(
  relics: readonly RelicInstance[] | undefined,
  attacker: CreatureInstance | undefined,
  skillElement: Element | undefined,
  content?: ContentPack,
  triggeredOnceKeys?: ReadonlySet<string>,
  relicSynergyMode?: boolean,
): AttackerRelicModifiers {
  if (
    content == null ||
    typeof content !== 'object' ||
    attacker == null ||
    typeof attacker !== 'object'
  ) {
    return EMPTY_ATTACKER_RELIC_MODIFIERS;
  }

  const contentAffixes = Array.isArray(content.affixes) ? content.affixes : [];
  const contentRelics = Array.isArray(content.relics) ? content.relics : [];
  const activeRelics = collectActiveRelics(relics);
  const attackerAffixes = Array.isArray(attacker.affixes) ? attacker.affixes : [];
  const hasAffixes = attackerAffixes.length > 0 && contentAffixes.length > 0;
  if ((activeRelics.length === 0 || contentRelics.length === 0) && !hasAffixes) {
    return EMPTY_ATTACKER_RELIC_MODIFIERS;
  }

  let offenseDeltaBp = 0;
  let permOffenseDeltaBp = 0;
  let detonateOffenseDeltaBp = 0;
  let permDetonateOffenseDeltaBp = 0;
  let echoRatioDeltaBp = 0;
  let echoDamageDeltaBp = 0;
  let selfHpCostDeltaBp = 0;
  const statusBonusByStatusId: Record<string, number> = Object.create(null) as Record<
    string,
    number
  >;
  const statusBonusEntriesByStatusId: Record<string, RelicStatusBonusEntry[]> = Object.create(
    null,
  ) as Record<string, RelicStatusBonusEntry[]>;
  const directDamageOnceKeys: string[] = [];
  const detonateDamageOnceKeys: string[] = [];
  const directDamageOnceEntries: RelicDamageOnceEntry[] = [];
  const detonateDamageOnceEntries: RelicDamageOnceEntry[] = [];
  const selfHpCostOnceKeys: string[] = [];
  const echoRatioOnceKeys: string[] = [];
  const echoDamageOnceKeys: string[] = [];
  const onHitHealOnceKeys: string[] = [];
  const onHitDrainOnceKeys: string[] = [];
  const onHitStatusOps: RelicStatusOp[] = [];
  let onHitHealBp = 0;
  let onHitDrainBp = 0;

  if (activeRelics.length > 0 && contentRelics.length > 0) {
    for (const relic of activeRelics) {
      const def = contentRelics.find(
        (r) =>
          r != null &&
          typeof r === 'object' &&
          !Array.isArray(r) &&
          typeof r.id === 'string' &&
          r.id === relic.id,
      );
      if (def === undefined) {
        continue;
      }
      const relicEffects = collectRelicEffects(def);
      for (let effectIdx = 0; effectIdx < relicEffects.length; effectIdx += 1) {
        const trig = relicEffects[effectIdx];
        if (trig === undefined) {
          continue;
        }
        const onceKey = `relic:${relic.id}:${effectIdx}`;
        if (!matchesTriggerScope(trig, attacker.clan, skillElement, onceKey, triggeredOnceKeys)) {
          continue;
        }
        const op = trig.op;
        if (trig.hook === 'on_hit') {
          if (op.op === 'add_damage_bp') {
            const val = clampInt(op.value, -7500, 20000);
            offenseDeltaBp += val;
            const isGlobalPenalty =
              trig.clanFilter === undefined && trig.elementFilter === undefined && val < 0;
            if (!isGlobalPenalty) {
              detonateOffenseDeltaBp += val;
            }
            if (trig.oncePerBattle === true) {
              directDamageOnceKeys.push(onceKey);
              directDamageOnceEntries.push({ key: onceKey, deltaBp: val });
              if (!isGlobalPenalty) {
                detonateDamageOnceKeys.push(onceKey);
                detonateDamageOnceEntries.push({ key: onceKey, deltaBp: val });
              }
            } else {
              permOffenseDeltaBp += val;
              if (!isGlobalPenalty) {
                permDetonateOffenseDeltaBp += val;
              }
            }
          } else if (op.op === 'modify_self_hp_cost_bp') {
            selfHpCostDeltaBp += clampInt(op.value, -7500, MAX_SELF_HP_COST_DELTA_BP);
            if (trig.oncePerBattle === true) {
              selfHpCostOnceKeys.push(onceKey);
            }
          } else if (op.op === 'modify_echo_ratio_bp') {
            echoRatioDeltaBp += clampInt(op.value, -10000, MAX_ECHO_RATIO_DELTA_BP);
            if (trig.oncePerBattle === true) {
              echoRatioOnceKeys.push(onceKey);
            }
          } else if (op.op === 'apply_status' || op.op === 'apply_weakness') {
            recordTriggeredStatusOp(
              trig,
              statusBonusByStatusId,
              statusBonusEntriesByStatusId,
              onHitStatusOps,
              onceKey,
            );
          } else if (op.op === 'heal_hp_bp') {
            const healVal = clampInt(op.value, 0, MAX_HP_BP_OP);
            onHitHealBp += healVal;
            if (trig.oncePerBattle === true && healVal > 0) {
              onHitHealOnceKeys.push(onceKey);
            }
          } else if (op.op === 'drain_hp_bp') {
            const drainVal = clampInt(op.value, 0, MAX_HP_BP_OP);
            onHitDrainBp += drainVal;
            if (trig.oncePerBattle === true && drainVal > 0) {
              onHitDrainOnceKeys.push(onceKey);
            }
          }
        } else if (trig.hook === 'on_turn_end') {
          if (op.op === 'add_damage_bp') {
            echoDamageDeltaBp += clampInt(op.value, -7500, 20000);
            if (trig.oncePerBattle === true) {
              echoDamageOnceKeys.push(onceKey);
            }
          } else if (op.op === 'modify_echo_ratio_bp') {
            echoRatioDeltaBp += clampInt(op.value, -10000, MAX_ECHO_RATIO_DELTA_BP);
            if (trig.oncePerBattle === true) {
              echoRatioOnceKeys.push(onceKey);
            }
          }
        }
      }
    }
    if (relicSynergyMode === true) {
      const synergy = evaluateRelicSynergies(activeRelics, content).bonuses;
      offenseDeltaBp += synergy.offenseBp;
      permOffenseDeltaBp += synergy.offenseBp;
      detonateOffenseDeltaBp += synergy.detonateOffenseBp;
      permDetonateOffenseDeltaBp += synergy.detonateOffenseBp;
      echoRatioDeltaBp += synergy.echoRatioDeltaBp;
      echoDamageDeltaBp += synergy.echoDamageBp;
      selfHpCostDeltaBp += synergy.selfHpCostDeltaBp;
      onHitHealBp += synergy.onHitHealBp;
    }
  }

  if (hasAffixes) {
    for (const affixId of attackerAffixes) {
      const def =
        typeof affixId === 'string'
          ? contentAffixes.find(
              (a) =>
                a != null &&
                typeof a === 'object' &&
                !Array.isArray(a) &&
                typeof a.id === 'string' &&
                a.id === affixId,
            )
          : undefined;
      if (!Array.isArray(def?.effects)) {
        continue;
      }
      for (let effectIdx = 0; effectIdx < def.effects.length; effectIdx += 1) {
        const trig = def.effects[effectIdx];
        if (!isValidTriggeredEffect(trig) || trig.hook !== 'on_hit') {
          continue;
        }
        const onceKey = `${attacker.uid}:affix:${affixId}:${effectIdx}`;
        if (!matchesTriggerScope(trig, attacker.clan, skillElement, onceKey, triggeredOnceKeys)) {
          continue;
        }
        if (trig.op.op === 'apply_status' || trig.op.op === 'apply_weakness') {
          recordTriggeredStatusOp(
            trig,
            statusBonusByStatusId,
            statusBonusEntriesByStatusId,
            onHitStatusOps,
            onceKey,
          );
        }
      }
    }
  }

  return {
    offenseBp: clampInt(BP_UNIT + offenseDeltaBp, MIN_MULT_BP, MAX_MULT_BP),
    permanentOffenseBp: clampInt(BP_UNIT + permOffenseDeltaBp, MIN_MULT_BP, MAX_MULT_BP),
    permanentOffenseDeltaBp: permOffenseDeltaBp,
    detonateOffenseBp: clampInt(BP_UNIT + detonateOffenseDeltaBp, MIN_MULT_BP, MAX_MULT_BP),
    permanentDetonateOffenseBp: clampInt(BP_UNIT + permDetonateOffenseDeltaBp, MIN_MULT_BP, MAX_MULT_BP),
    permanentDetonateOffenseDeltaBp: permDetonateOffenseDeltaBp,
    echoRatioDeltaBp: clampInt(echoRatioDeltaBp, -10000, MAX_ECHO_RATIO_DELTA_BP),
    echoDamageBp: clampInt(BP_UNIT + echoDamageDeltaBp, MIN_MULT_BP, MAX_MULT_BP),
    selfHpCostDeltaBp: clampInt(selfHpCostDeltaBp, -7500, MAX_SELF_HP_COST_DELTA_BP),
    statusBonusByStatusId,
    statusBonusEntriesByStatusId,
    directDamageOnceKeys,
    detonateDamageOnceKeys,
    directDamageOnceEntries,
    detonateDamageOnceEntries,
    selfHpCostOnceKeys,
    echoRatioOnceKeys,
    echoDamageOnceKeys,
    onHitHealOnceKeys,
    onHitDrainOnceKeys,
    onHitStatusOps,
    onHitHealBp: clampInt(onHitHealBp, 0, MAX_HP_BP_OP),
    onHitDrainBp: clampInt(onHitDrainBp, 0, MAX_HP_BP_OP),
  };
}

/**
 * Purely collects per-creature unscoped `on_hit` status ops from the unit's own `affixes`,
 * honoring `clanFilter`, `elementFilter`, and read-only `triggeredOnceKeys` filtering
 * without mutating `triggeredOnceKeys` prior to actual hit application.
 */
export function collectCreatureAffixOnHitOps(
  unit: CreatureInstance,
  content?: ContentPack,
  triggeredOnceKeys?: ReadonlySet<string>,
  skillElement?: Element,
): readonly RelicStatusOp[] {
  const unitAffixes = Array.isArray(unit?.affixes) ? unit.affixes : [];
  if (content == null || unitAffixes.length === 0 || !Array.isArray(content.affixes) || content.affixes.length === 0) {
    return [];
  }
  const ops: RelicStatusOp[] = [];
  for (const affixId of unitAffixes) {
    const def = typeof affixId === 'string' ? content.affixes.find((a) => a != null && typeof a === 'object' && !Array.isArray(a) && typeof a.id === 'string' && a.id === affixId) : undefined;
    if (def == null || !Array.isArray(def.effects)) {
      continue;
    }
    for (let effectIdx = 0; effectIdx < def.effects.length; effectIdx += 1) {
      const trig = def.effects[effectIdx];
      if (trig == null || typeof trig !== 'object' || Array.isArray(trig) || trig.op == null || typeof trig.op !== 'object' || Array.isArray(trig.op) || trig.hook !== 'on_hit') {
        continue;
      }
      if (typeof trig.triggerStatusId === 'string' && trig.triggerStatusId.trim().length > 0) {
        continue;
      }
      const onceKey = `${unit.uid}:affix:${affixId}:${effectIdx}`;
      if (!matchesTriggerScope(trig, unit.clan, skillElement, onceKey, triggeredOnceKeys)) {
        continue;
      }
      const activeOnceKey = trig.oncePerBattle === true ? onceKey : undefined;
      if (trig.op.op === 'apply_status') {
        const stacks = clampInt(trig.op.stacks, 0, MAX_STATUS_BONUS);
        const statusId = typeof trig.op.statusId === 'string' ? trig.op.statusId.trim() : '';
        if (stacks > 0 && statusId.length > 0 && !isUnsafeRecordKey(statusId)) {
          ops.push({
            statusId,
            stacks,
            duration: clampInt(trig.op.duration, 0, 10),
            target: trig.op.target,
            ...(activeOnceKey !== undefined ? { onceKey: activeOnceKey } : {}),
          });
        }
      } else if (trig.op.op === 'apply_weakness') {
        const stacks = clampInt(trig.op.stacks, 0, MAX_STATUS_BONUS);
        if (stacks > 0) {
          ops.push({
            statusId: STATUS_WEAKNESS,
            stacks,
            duration: 0,
            target: trig.op.target,
            ...(activeOnceKey !== undefined ? { onceKey: activeOnceKey } : {}),
          });
        }
      }
    }
  }
  return ops;
}

/**
 * Applies once-per-cast player `on_hit` relic & affix ops (unscoped/fallback status bonuses,
 * self-heal, and safe >=1 HP drain) after a player offensive skill hits at least one enemy.
 */
export function applyPlayerOnHitRelicAndAffixHooks(params: {
  readonly partyMembers: readonly CreatureInstance[];
  readonly activeIndex: number;
  readonly enemies: readonly CreatureInstance[];
  readonly hitTargetUids: readonly string[];
  readonly attackerMod: AttackerRelicModifiers;
  readonly events: SimEvent[];
  readonly triggeredOnceKeys?: Set<string>;
  readonly weaknessAttemptedUids?: Set<string>;
}): {
  readonly partyMembers: readonly CreatureInstance[];
  readonly enemies: readonly CreatureInstance[];
} {
  const { attackerMod, hitTargetUids, events, triggeredOnceKeys } = params;
  if (
    hitTargetUids.length === 0 ||
    (attackerMod.onHitStatusOps.length === 0 &&
      attackerMod.onHitHealBp <= 0 &&
      attackerMod.onHitDrainBp <= 0)
  ) {
    return { partyMembers: params.partyMembers, enemies: params.enemies };
  }

  const attacker = params.partyMembers[params.activeIndex];
  if (!isAliveUnit(attacker)) {
    return { partyMembers: params.partyMembers, enemies: params.enemies };
  }

  let updatedAttacker = attacker;
  let enemiesChanged = false;
  const hitUidSet = new Set(hitTargetUids);
  const consumedEnemyOpKeys: string[] = [];
  const nextEnemies = params.enemies.map((enemy) => {
    if (!isAliveUnit(enemy) || !hitUidSet.has(enemy.uid)) {
      return enemy;
    }
    let updatedEnemy = enemy;
    for (const op of attackerMod.onHitStatusOps) {
      if (op.target !== 'enemy') {
        continue;
      }
      if (op.onceKey !== undefined && triggeredOnceKeys?.has(op.onceKey)) {
        continue;
      }
      const isWeaknessAttempt = op.statusId === STATUS_WEAKNESS && op.stacks > 0;
      if (isWeaknessAttempt) {
        params.weaknessAttemptedUids?.add(updatedEnemy.uid);
      }
      const res = addStatusStacks(updatedEnemy, op.statusId, op.stacks, op.duration);
      if (res.addedStacks > 0) {
        updatedEnemy = res.updatedUnit;
        emitStatusOrWeaknessEvent(events, updatedEnemy.uid, op.statusId, res.addedStacks, res.totalStacks);
      }
      if (op.onceKey !== undefined && (res.addedStacks > 0 || isWeaknessAttempt)) {
        consumedEnemyOpKeys.push(op.onceKey);
      }
    }
    if (updatedEnemy !== enemy) {
      enemiesChanged = true;
    }
    return updatedEnemy;
  });
  markOnceKeysConsumed(consumedEnemyOpKeys, triggeredOnceKeys);

  for (const op of attackerMod.onHitStatusOps) {
    if (op.target !== 'self') {
      continue;
    }
    if (op.onceKey !== undefined && triggeredOnceKeys?.has(op.onceKey)) {
      continue;
    }
    const res = addStatusStacks(updatedAttacker, op.statusId, op.stacks, op.duration);
    if (res.addedStacks > 0) {
      updatedAttacker = res.updatedUnit;
      emitStatusOrWeaknessEvent(events, updatedAttacker.uid, op.statusId, res.addedStacks, res.totalStacks);
      if (op.onceKey !== undefined) {
        markOnceKeysConsumed([op.onceKey], triggeredOnceKeys);
      }
    }
  }

  const safeAttackerMaxHp = safePositiveMaxHp(updatedAttacker);
  const safeAttackerHp = safePositiveHp(updatedAttacker);
  if (
    attackerMod.onHitHealBp > 0 &&
    safeAttackerMaxHp > 0 &&
    safeAttackerHp > 0 &&
    safeAttackerHp < safeAttackerMaxHp
  ) {
    const healAmt = Math.min(
      safeAttackerMaxHp - safeAttackerHp,
      Math.max(1, Math.floor((safeAttackerMaxHp * attackerMod.onHitHealBp) / BP_UNIT)),
    );
    if (healAmt > 0) {
      const resultingHp = safeAttackerHp + healAmt;
      updatedAttacker = { ...updatedAttacker, hp: resultingHp };
      events.push({
        type: 'heal_resolved',
        actorUid: updatedAttacker.uid,
        targetUid: updatedAttacker.uid,
        amount: healAmt,
        resultingHp,
      });
      markOnceKeysConsumed(attackerMod.onHitHealOnceKeys, triggeredOnceKeys);
    }
  }

  const hpAfterHeal = safePositiveHp(updatedAttacker);
  if (attackerMod.onHitDrainBp > 0 && safeAttackerMaxHp > 0 && hpAfterHeal > 1) {
    const drainAmt = Math.max(
      1,
      Math.floor((safeAttackerMaxHp * attackerMod.onHitDrainBp) / BP_UNIT),
    );
    const nextHp = Math.max(1, hpAfterHeal - drainAmt);
    if (nextHp !== hpAfterHeal) {
      updatedAttacker = { ...updatedAttacker, hp: nextHp };
      markOnceKeysConsumed(attackerMod.onHitDrainOnceKeys, triggeredOnceKeys);
    }
  }

  const nextPartyMembers =
    updatedAttacker !== attacker
      ? params.partyMembers.map((m, idx) => (idx === params.activeIndex ? updatedAttacker : m))
      : params.partyMembers;

  return {
    partyMembers: nextPartyMembers,
    enemies: enemiesChanged ? nextEnemies : params.enemies,
  };
}

/**
 * Scales a `hp_pct` skill's computed HP cost by active `modify_self_hp_cost_bp` relics.
 */
export function adjustSkillHpCostByRelics(baseHpCost: number, selfHpCostDeltaBp: number): number {
  if (typeof baseHpCost !== 'number' || !Number.isFinite(baseHpCost) || baseHpCost <= 0) {
    return 0;
  }
  const safeBase = clampInt(baseHpCost, 1, MAX_SAFE_UNIT_HP);
  const safeDelta = clampInt(selfHpCostDeltaBp, -7500, MAX_SELF_HP_COST_DELTA_BP);
  if (safeDelta === 0) {
    return safeBase;
  }
  return Math.max(1, Math.floor((safeBase * (BP_UNIT + safeDelta) + 5000) / BP_UNIT));
}

/**
 * Scales flee hostility penalty by active v1.3 `modify_evade_cost_bp` relics.
 */
export function computeFleeHostilityDelta(
  baseDelta: number,
  relics: readonly RelicInstance[] | undefined,
  content?: ContentPack,
): number {
  const safeBase = clampInt(baseDelta, 0, MAX_HOSTILITY_DELTA);
  if (safeBase === 0 || content == null || !Array.isArray(relics) || relics.length === 0) {
    return safeBase;
  }
  const profile = computeRelicCombatProfile(relics, undefined, content);
  if (profile.evadeCostDeltaBp === 0) {
    return safeBase;
  }
  return Math.max(
    0,
    Math.floor((safeBase * (BP_UNIT + profile.evadeCostDeltaBp) + 5000) / BP_UNIT),
  );
}

/**
 * Applies v1.3 `modify_max_hp_bp` once upon claiming a relic at a shrine, scaling party
 * `maxHp` and living `hp` proportionally (never killing living allies or exceeding `maxHp`).
 */
export function applyRelicPickupMaxHpMod(
  party: PartyState,
  relicId: string,
  content?: ContentPack,
): PartyState {
  if (party == null || typeof party !== 'object' || !Array.isArray(party.members)) {
    return {
      activeIndex:
        party != null &&
        typeof party === 'object' &&
        Number.isInteger(party.activeIndex) &&
        party.activeIndex >= 0
          ? party.activeIndex
          : 0,
      maxSize:
        party != null &&
        typeof party === 'object' &&
        Number.isInteger(party.maxSize) &&
        party.maxSize > 0
          ? party.maxSize
          : 3,
      members: [],
    };
  }
  if (
    content == null ||
    typeof content !== 'object' ||
    !Array.isArray(content.relics) ||
    content.relics.length === 0 ||
    typeof relicId !== 'string'
  ) {
    return party;
  }
  const def = content.relics.find(
    (r) =>
      r != null &&
      typeof r === 'object' &&
      !Array.isArray(r) &&
      typeof r.id === 'string' &&
      r.id === relicId,
  );
  if (def === undefined) {
    return party;
  }
  let rawMaxHpDeltaBp = 0;
  for (const trig of collectRelicEffects(def)) {
    if (trig.op.op === 'modify_max_hp_bp') {
      rawMaxHpDeltaBp += clampInt(trig.op.value, -5000, 10000);
    }
  }
  const maxHpDeltaBp = clampInt(rawMaxHpDeltaBp, -5000, 10000);
  if (maxHpDeltaBp === 0) {
    return party;
  }
  let changed = false;
  const nextMembers = party.members.map((member) => {
    if (member == null) {
      return member;
    }
    const safeMaxHp = Math.max(1, safePositiveMaxHp(member));
    const nextMaxHp = Math.max(
      1,
      Math.min(MAX_SAFE_UNIT_HP, Math.floor((safeMaxHp * (BP_UNIT + maxHpDeltaBp) + 5000) / BP_UNIT)),
    );
    if (nextMaxHp === safeMaxHp) {
      return member;
    }
    changed = true;
    const memberAlive = isAliveUnit(member);
    const safeHp = safePositiveHp(member);
    const nextHp = !memberAlive
      ? 0
      : nextMaxHp > safeMaxHp
        ? Math.min(nextMaxHp, safeHp + (nextMaxHp - safeMaxHp))
        : Math.max(1, Math.min(nextMaxHp, safeHp));
    return {
      ...member,
      maxHp: nextMaxHp,
      hp: nextHp,
    };
  });
  return changed ? { ...party, members: nextMembers } : party;
}

function affixRarityWeight(rarity: Rarity): number {
  if (rarity === 'common') return 10;
  if (rarity === 'uncommon') return 6;
  if (rarity === 'rare') return 3;
  return 10;
}

/**
 * Pure-integer deterministic affix roller mirroring `tools/balance/sim.ts` rarity weights
 * (`common: 10`, `uncommon: 6`, `rare: 3`, fallback `10`; 45% chance for 2 affixes when >= 2 exist).
 */
function affixRarityTieRank(rarity: Rarity): number {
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

function compareAffixCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function rollDeterministicAffixes(
  content: ContentPack | undefined,
  nextUint32: () => number,
): readonly string[] {
  if (content == null || !Array.isArray(content.affixes) || content.affixes.length === 0) {
    return [];
  }

  const rawEntries: { readonly id: string; readonly rarity: Rarity }[] = [];
  for (const affix of content.affixes as readonly AffixDef[]) {
    if (
      affix == null ||
      typeof affix !== 'object' ||
      Array.isArray(affix) ||
      typeof affix.id !== 'string'
    ) {
      continue;
    }
    const trimmed = affix.id.trim();
    if (trimmed.length === 0 || isUnsafeRecordKey(trimmed)) {
      continue;
    }
    rawEntries.push({ id: trimmed, rarity: affix.rarity });
  }
  if (rawEntries.length === 0) {
    return [];
  }
  rawEntries.sort((a, b) => {
    const cmp = compareAffixCodeUnits(a.id, b.id);
    if (cmp !== 0) {
      return cmp;
    }
    return affixRarityTieRank(b.rarity) - affixRarityTieRank(a.rarity);
  });

  const pool: { readonly id: string; readonly rarity: Rarity }[] = [];
  let lastId = '';
  for (const entry of rawEntries) {
    if (entry.id !== lastId) {
      lastId = entry.id;
      pool.push(entry);
    }
  }
  if (pool.length === 0) {
    return [];
  }

  const countRoll = (nextUint32() >>> 0) % 10000;
  const count = countRoll < 4500 && pool.length >= 2 ? 2 : 1;
  const chosen: string[] = [];
  const used = new Set<string>();

  for (let i = 0; i < count; i += 1) {
    const remaining = pool.filter((entry) => !used.has(entry.id));
    if (remaining.length === 0) {
      break;
    }
    let totalWeight = 0;
    for (const entry of remaining) {
      totalWeight += affixRarityWeight(entry.rarity);
    }
    if (totalWeight <= 0) {
      break;
    }
    let roll = (nextUint32() >>> 0) % totalWeight;
    let picked = remaining[remaining.length - 1]!;
    for (const entry of remaining) {
      const weight = affixRarityWeight(entry.rarity);
      if (roll < weight) {
        picked = entry;
        break;
      }
      roll -= weight;
    }
    used.add(picked.id);
    chosen.push(picked.id);
  }

  return chosen;
}

/**
 * Applies all currently active `modify_max_hp_bp` relics to a single creature's `maxHp`
 * using the exact sequential half-up integer basis-point math of `applyRelicPickupMaxHpMod`.
 */
export function applyActiveRelicMaxHpMods(
  baseMaxHp: number,
  relics: readonly RelicInstance[] | undefined,
  content?: ContentPack,
): number {
  let maxHp = clampInt(baseMaxHp, 1, MAX_SAFE_UNIT_HP, 1);
  if (content == null || !Array.isArray(content.relics) || content.relics.length === 0) {
    return maxHp;
  }
  const activeRelics = collectActiveRelics(relics);
  if (activeRelics.length === 0) {
    return maxHp;
  }
  for (const relic of activeRelics) {
    const def = content.relics.find(
      (r) =>
        r != null &&
        typeof r === 'object' &&
        !Array.isArray(r) &&
        typeof r.id === 'string' &&
        r.id === relic.id,
    );
    if (def === undefined) {
      continue;
    }
    let rawMaxHpDeltaBp = 0;
    for (const trig of collectRelicEffects(def)) {
      if (trig.op.op === 'modify_max_hp_bp') {
        rawMaxHpDeltaBp += clampInt(trig.op.value, -5000, 10000);
      }
    }
    const maxHpDeltaBp = clampInt(rawMaxHpDeltaBp, -5000, 10000);
    if (maxHpDeltaBp !== 0) {
      maxHp = Math.max(
        1,
        Math.min(MAX_SAFE_UNIT_HP, Math.floor((maxHp * (BP_UNIT + maxHpDeltaBp) + 5000) / BP_UNIT)),
      );
    }
  }
  return maxHp;
}

/**
 * Applies battle-start relic & creature-affix hooks (`on_battle_start`) deterministically
 * at battle entry without ever causing Frame-0 self-KO (downside HP drains clamp at >= 1 HP).
 */
export function applyBattleStartRelicAndAffixHooks(params: {
  readonly party: PartyState;
  readonly enemies: readonly CreatureInstance[];
  readonly relics: readonly RelicInstance[];
  readonly events: SimEvent[];
  readonly content?: ContentPack;
  readonly relicSynergyMode?: boolean;
  readonly hostilityReliefByUid?: Map<string, number>;
}): {
  readonly party: PartyState;
  readonly enemies: readonly CreatureInstance[];
  readonly hostilityReliefByUid?: Readonly<Record<string, number>>;
} {
  if (params == null || typeof params !== 'object') {
    return { party: { activeIndex: 0, maxSize: 3, members: [] }, enemies: [] };
  }
  const safeParty: PartyState =
    params.party != null && typeof params.party === 'object' && Array.isArray(params.party.members)
      ? params.party
      : {
          activeIndex:
            params.party != null &&
            typeof params.party === 'object' &&
            Number.isInteger(params.party.activeIndex) &&
            params.party.activeIndex >= 0
              ? params.party.activeIndex
              : 0,
          maxSize:
            params.party != null &&
            typeof params.party === 'object' &&
            Number.isInteger(params.party.maxSize) &&
            params.party.maxSize > 0
              ? params.party.maxSize
              : 3,
          members: [],
        };
  const safeEnemies = Array.isArray(params.enemies) ? params.enemies : [];
  const events = Array.isArray(params.events) ? params.events : [];
  const content = params.content;
  if (content == null || typeof content !== 'object') {
    return { party: safeParty, enemies: safeEnemies };
  }
  const contentAffixes = Array.isArray(content.affixes) ? content.affixes : [];

  const profile = computeRelicCombatProfile(
    params.relics,
    safeParty,
    content,
    params.relicSynergyMode,
  );
  const hasAnyPartyAffix = safeParty.members.some(
    (m) => m != null && Array.isArray(m.affixes) && m.affixes.length > 0,
  );
  if (!profile.hasActiveEffects && !hasAnyPartyAffix) {
    return { party: safeParty, enemies: safeEnemies };
  }

  let partyChanged = false;
  const nextMembers = safeParty.members.map((member, idx) => {
    if (member == null || !isAliveUnit(member)) {
      return member;
    }
    let updated = member;

    // 1. Creature affix battle-start shields (`on_battle_start` `add_shield`)
    const updatedAffixes = Array.isArray(updated.affixes) ? updated.affixes : [];
    if (updatedAffixes.length > 0 && contentAffixes.length > 0) {
      let affixShield = 0;
      for (const affixId of updatedAffixes) {
        const affixDef =
          typeof affixId === 'string'
            ? contentAffixes.find(
                (a) =>
                  a != null &&
                  typeof a === 'object' &&
                  !Array.isArray(a) &&
                  typeof a.id === 'string' &&
                  a.id === affixId,
              )
            : undefined;
        if (!Array.isArray(affixDef?.effects)) continue;
        for (const trig of affixDef.effects) {
          if (
            isValidTriggeredEffect(trig) &&
            trig.hook === 'on_battle_start' &&
            trig.op.op === 'add_shield'
          ) {
            affixShield += clampInt(trig.op.amount, 0, MAX_FLAT_SHIELD);
          }
        }
      }
      if (affixShield > 0) {
        updated = { ...updated, shield: addSafeShield(updated.shield, affixShield) };
      }
    }

    // 2. Relic battle-start shield on active front ally
    if (idx === safeParty.activeIndex && profile.battleStartShieldActive > 0) {
      updated = {
        ...updated,
        shield: addSafeShield(updated.shield, profile.battleStartShieldActive),
      };
    }

    // 3. Relic battle-start statuses on active front ally (e.g. charge_lock / weakness)
    if (idx === safeParty.activeIndex && profile.battleStartStatusesSelf.length > 0) {
      for (const st of profile.battleStartStatusesSelf) {
        const res = addStatusStacks(updated, st.statusId, st.stacks, st.duration);
        if (res.addedStacks > 0) {
          updated = res.updatedUnit;
          emitStatusOrWeaknessEvent(events, updated.uid, st.statusId, res.addedStacks, res.totalStacks);
        }
      }
    }

    // 4. Relic battle-start charge gain across living party (respecting charge_lock)
    if (
      profile.battleStartChargeParty > 0 &&
      getStatusStacks(updated, STATUS_CHARGE_LOCK) === 0
    ) {
      const safeCharge = clampInt(updated.charge, 0, MAX_FLAT_CHARGE, 0);
      const safeMaxCharge = clampInt(updated.maxCharge, 0, MAX_FLAT_CHARGE, 0);
      const nextCharge = Math.min(safeMaxCharge, safeCharge + profile.battleStartChargeParty);
      if (nextCharge !== safeCharge) {
        updated = { ...updated, charge: nextCharge };
      }
    }

    // 5. Relic battle-start party heal / active HP drain (clamped >= 1 HP)
    const safeMemberMaxHp = safePositiveMaxHp(updated);
    const safeMemberHp = safePositiveHp(updated);
    if (profile.battleStartHealPartyBp > 0 && safeMemberMaxHp > 0 && safeMemberHp < safeMemberMaxHp) {
      const healAmt = Math.min(
        safeMemberMaxHp - safeMemberHp,
        Math.max(1, Math.floor((safeMemberMaxHp * profile.battleStartHealPartyBp) / BP_UNIT)),
      );
      if (healAmt > 0) {
        const resultingHp = safeMemberHp + healAmt;
        updated = { ...updated, hp: resultingHp };
        events.push({
          type: 'heal_resolved',
          actorUid: updated.uid,
          targetUid: updated.uid,
          amount: healAmt,
          resultingHp,
        });
      }
    }
    const memberHpAfterHeal = safePositiveHp(updated);
    if (
      idx === safeParty.activeIndex &&
      profile.battleStartDrainActiveBp > 0 &&
      safeMemberMaxHp > 0 &&
      memberHpAfterHeal > 1
    ) {
      const drainAmt = Math.max(
        1,
        Math.floor((safeMemberMaxHp * profile.battleStartDrainActiveBp) / BP_UNIT),
      );
      const nextHp = Math.max(1, memberHpAfterHeal - drainAmt);
      if (nextHp !== memberHpAfterHeal) {
        updated = { ...updated, hp: nextHp };
      }
    }

    if (updated !== member) {
      partyChanged = true;
    }
    return updated;
  });

  let enemiesChanged = false;
  const reliefMap = params.hostilityReliefByUid ?? new Map<string, number>();
  const shouldMutateEnemies =
    profile.battleStartHostilityDelta !== 0 || profile.battleStartStatusesEnemy.length > 0;
  const nextEnemies = shouldMutateEnemies
    ? safeEnemies.map((enemy) => {
        if (enemy == null || !isAliveUnit(enemy)) {
          return enemy;
        }
        let updatedEnemy = enemy;
        if (profile.battleStartHostilityDelta !== 0) {
          updatedEnemy = applyEnemyHostilityDelta(
            updatedEnemy,
            profile.battleStartHostilityDelta,
            reliefMap,
            MAX_HOSTILITY_DELTA,
          );
        }
        for (const st of profile.battleStartStatusesEnemy) {
          const res = addStatusStacks(updatedEnemy, st.statusId, st.stacks, st.duration);
          if (res.addedStacks > 0) {
            updatedEnemy = res.updatedUnit;
            emitStatusOrWeaknessEvent(
              events,
              updatedEnemy.uid,
              st.statusId,
              res.addedStacks,
              res.totalStacks,
            );
          }
        }
        if (updatedEnemy !== enemy) {
          enemiesChanged = true;
        }
        return updatedEnemy;
      })
    : safeEnemies;

  const finalEnemies = enemiesChanged ? nextEnemies : safeEnemies;
  const serializedRelief = serializeHostilityReliefByUid(reliefMap, finalEnemies);
  return {
    party: partyChanged ? { ...safeParty, members: nextMembers } : safeParty,
    enemies: finalEnemies,
    ...(serializedRelief !== undefined ? { hostilityReliefByUid: serializedRelief } : {}),
  };
}

function collectActiveRelics(
  relics: readonly RelicInstance[] | undefined,
): readonly RelicInstance[] {
  const MAX_SAFE_ACTIVE_RELICS_SCAN = 256;
  if (relics == null || typeof relics !== 'object') {
    return [];
  }
  let rawLen: unknown;
  try {
    if (!Array.isArray(relics)) {
      return [];
    }
    rawLen = relics.length;
  } catch {
    return [];
  }
  if (typeof rawLen !== 'number' || !Number.isInteger(rawLen) || rawLen <= 0) {
    return [];
  }
  const scanLen = rawLen > MAX_SAFE_ACTIVE_RELICS_SCAN ? MAX_SAFE_ACTIVE_RELICS_SCAN : rawLen;
  const active: RelicInstance[] = [];
  for (let i = 0; i < scanLen; i += 1) {
    let hasOwn = false;
    try {
      hasOwn = Object.prototype.hasOwnProperty.call(relics, i);
    } catch {
      break;
    }
    if (!hasOwn) {
      continue;
    }
    try {
      const r = relics[i];
      if (
        r != null &&
        typeof r === 'object' &&
        !Array.isArray(r) &&
        r.active === true &&
        typeof r.id === 'string'
      ) {
        active.push({
          id: r.id,
          active: true,
          charges: typeof r.charges === 'number' && Number.isFinite(r.charges) ? r.charges : 0,
          maxCharges:
            r.maxCharges === null ||
            (typeof r.maxCharges === 'number' && Number.isFinite(r.maxCharges))
              ? r.maxCharges
              : null,
          triggeredCount:
            typeof r.triggeredCount === 'number' && Number.isFinite(r.triggeredCount)
              ? r.triggeredCount
              : 0,
        });
      }
    } catch {
      continue;
    }
  }
  return active;
}
