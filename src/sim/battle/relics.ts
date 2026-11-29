import type {
  AtomicOp,
  Clan,
  ContentPack,
  CreatureInstance,
  Element,
  PartyState,
  RelicDef,
  RelicInstance,
  SimEvent,
  TriggeredEffect,
} from '../types';
import { BP_UNIT } from './damage';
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

export interface AttackerRelicModifiers {
  readonly offenseBp: number;
  readonly detonateOffenseBp: number;
  readonly echoRatioDeltaBp: number;
  readonly echoDamageBp: number;
  readonly selfHpCostDeltaBp: number;
  readonly statusBonusByStatusId: Readonly<Record<string, number>>;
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
  detonateOffenseBp: BP_UNIT,
  echoRatioDeltaBp: 0,
  echoDamageBp: BP_UNIT,
  selfHpCostDeltaBp: 0,
  statusBonusByStatusId: {},
  onHitStatusOps: [],
  onHitHealBp: 0,
  onHitDrainBp: 0,
});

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

function isAliveUnit(unit: CreatureInstance | undefined): unit is CreatureInstance {
  return unit !== undefined && typeof unit.hp === 'number' && Number.isFinite(unit.hp) && unit.hp > 0;
}

function safePositiveHp(unit: CreatureInstance): number {
  return clampInt(unit.hp, 0, MAX_SAFE_UNIT_HP, 0);
}

function safePositiveMaxHp(unit: CreatureInstance): number {
  return clampInt(unit.maxHp, 0, MAX_SAFE_UNIT_HP, 0);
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
  onHitStatusOps: RelicStatusOp[],
): void {
  const op = trig.op;
  if (op.op === 'apply_status') {
    const stacks = clampInt(op.stacks, 0, MAX_STATUS_BONUS);
    const statusId = op.statusId.trim();
    if (stacks > 0 && statusId.length > 0 && !isUnsafeRecordKey(statusId)) {
      if (trig.triggerStatusId !== undefined && trig.triggerStatusId.trim().length > 0) {
        const rawKey = trig.triggerStatusId.trim();
        if (!isUnsafeRecordKey(rawKey)) {
          const scopedKey = `${op.target}:${rawKey}`;
          statusBonusByStatusId[scopedKey] = clampInt(
            (statusBonusByStatusId[scopedKey] ?? 0) + stacks,
            0,
            MAX_STATUS_BONUS,
          );
        }
      } else {
        onHitStatusOps.push({
          statusId,
          stacks,
          duration: clampInt(op.duration, 0, 10),
          target: op.target,
        });
      }
    }
  } else if (op.op === 'apply_weakness') {
    const stacks = clampInt(op.stacks, 0, MAX_STATUS_BONUS);
    if (stacks > 0) {
      if (trig.triggerStatusId !== undefined && trig.triggerStatusId.trim().length > 0) {
        const rawKey = trig.triggerStatusId.trim();
        if (!isUnsafeRecordKey(rawKey)) {
          const scopedKey = `${op.target}:${rawKey}`;
          statusBonusByStatusId[scopedKey] = clampInt(
            (statusBonusByStatusId[scopedKey] ?? 0) + stacks,
            0,
            MAX_STATUS_BONUS,
          );
        }
      } else {
        onHitStatusOps.push({
          statusId: STATUS_WEAKNESS,
          stacks,
          duration: 0,
          target: op.target,
        });
      }
    }
  }
}

function collectActiveRelics(
  relics: readonly RelicInstance[] | undefined,
): readonly RelicInstance[] {
  if (!Array.isArray(relics) || relics.length === 0) {
    return [];
  }
  return relics.filter(
    (r): r is RelicInstance =>
      r !== undefined && r !== null && r.active === true && typeof r.id === 'string',
  );
}

function collectRelicEffects(def: RelicDef): readonly TriggeredEffect[] {
  if (def.downside === undefined) {
    return def.effects;
  }
  return [...def.effects, def.downside];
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
  battleTurn: number,
): boolean {
  if (trig.clanFilter !== undefined && trig.clanFilter !== clan) {
    return false;
  }
  if (trig.elementFilter !== undefined && trig.elementFilter !== element) {
    return false;
  }
  if (trig.oncePerBattle === true && battleTurn > 1) {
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
): RelicCombatProfile {
  if (content === undefined) {
    return EMPTY_RELIC_COMBAT_PROFILE;
  }

  let pactBonusBp = 0;
  const activeMember =
    party !== undefined ? party.members[party.activeIndex] : undefined;
  if (
    activeMember !== undefined &&
    activeMember.hp > 0 &&
    activeMember.affixes.length > 0 &&
    content.affixes.length > 0
  ) {
    for (const affixId of activeMember.affixes) {
      const affixDef = content.affixes.find((a) => a.id === affixId);
      const bonus = affixDef?.statMod?.pactBonusBp;
      if (bonus !== undefined && Number.isFinite(bonus)) {
        pactBonusBp += clampInt(bonus, -MAX_PACT_BONUS_BP, MAX_PACT_BONUS_BP);
      }
    }
  }

  const activeRelics = collectActiveRelics(relics);
  if (activeRelics.length === 0 || content.relics.length === 0) {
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
    const def = content.relics.find((r) => r.id === relic.id);
    if (def === undefined) {
      continue;
    }

    const effects = collectRelicEffects(def);
    const hasBattleStartHostilityOp = effects.some(
      (t) => t.hook === 'on_battle_start' && t.op.op === 'modify_hostility',
    );

    if (def.dungeonMod !== undefined) {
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
              if (stacks > 0 && op.statusId.trim().length > 0) {
                onHitStatusOps.push({
                  statusId: op.statusId.trim(),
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
            const statusId = op.statusId.trim();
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
  battleTurn = 1,
): AttackerRelicModifiers {
  if (content === undefined || attacker === undefined) {
    return EMPTY_ATTACKER_RELIC_MODIFIERS;
  }

  const activeRelics = collectActiveRelics(relics);
  const hasAffixes = attacker.affixes.length > 0 && content.affixes.length > 0;
  if ((activeRelics.length === 0 || content.relics.length === 0) && !hasAffixes) {
    return EMPTY_ATTACKER_RELIC_MODIFIERS;
  }

  let offenseDeltaBp = 0;
  let detonateOffenseDeltaBp = 0;
  let echoRatioDeltaBp = 0;
  let echoDamageDeltaBp = 0;
  let selfHpCostDeltaBp = 0;
  const statusBonusByStatusId: Record<string, number> = Object.create(null) as Record<
    string,
    number
  >;
  const onHitStatusOps: RelicStatusOp[] = [];
  let onHitHealBp = 0;
  let onHitDrainBp = 0;

  if (activeRelics.length > 0 && content.relics.length > 0) {
    for (const relic of activeRelics) {
      const def = content.relics.find((r) => r.id === relic.id);
      if (def === undefined) {
        continue;
      }
      for (const trig of collectRelicEffects(def)) {
        if (!matchesTriggerScope(trig, attacker.clan, skillElement, battleTurn)) {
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
          } else if (op.op === 'modify_self_hp_cost_bp') {
            selfHpCostDeltaBp += clampInt(op.value, -7500, MAX_SELF_HP_COST_DELTA_BP);
          } else if (op.op === 'modify_echo_ratio_bp') {
            echoRatioDeltaBp += clampInt(op.value, -10000, MAX_ECHO_RATIO_DELTA_BP);
          } else if (op.op === 'apply_status' || op.op === 'apply_weakness') {
            recordTriggeredStatusOp(trig, statusBonusByStatusId, onHitStatusOps);
          } else if (op.op === 'heal_hp_bp') {
            onHitHealBp += clampInt(op.value, 0, MAX_HP_BP_OP);
          } else if (op.op === 'drain_hp_bp') {
            onHitDrainBp += clampInt(op.value, 0, MAX_HP_BP_OP);
          }
        } else if (trig.hook === 'on_turn_end') {
          if (op.op === 'add_damage_bp') {
            echoDamageDeltaBp += clampInt(op.value, -7500, 20000);
          } else if (op.op === 'modify_echo_ratio_bp') {
            echoRatioDeltaBp += clampInt(op.value, -10000, MAX_ECHO_RATIO_DELTA_BP);
          }
        }
      }
    }
  }

  if (hasAffixes) {
    for (const affixId of attacker.affixes) {
      const def = content.affixes.find((a) => a.id === affixId);
      if (def?.effects === undefined) {
        continue;
      }
      for (const trig of def.effects) {
        if (trig.hook !== 'on_hit') {
          continue;
        }
        if (!matchesTriggerScope(trig, attacker.clan, skillElement, battleTurn)) {
          continue;
        }
        if (trig.op.op === 'apply_status' || trig.op.op === 'apply_weakness') {
          recordTriggeredStatusOp(trig, statusBonusByStatusId, onHitStatusOps);
        }
      }
    }
  }

  return {
    offenseBp: clampInt(BP_UNIT + offenseDeltaBp, MIN_MULT_BP, MAX_MULT_BP),
    detonateOffenseBp: clampInt(BP_UNIT + detonateOffenseDeltaBp, MIN_MULT_BP, MAX_MULT_BP),
    echoRatioDeltaBp: clampInt(echoRatioDeltaBp, -10000, MAX_ECHO_RATIO_DELTA_BP),
    echoDamageBp: clampInt(BP_UNIT + echoDamageDeltaBp, MIN_MULT_BP, MAX_MULT_BP),
    selfHpCostDeltaBp: clampInt(selfHpCostDeltaBp, -7500, MAX_SELF_HP_COST_DELTA_BP),
    statusBonusByStatusId,
    onHitStatusOps,
    onHitHealBp: clampInt(onHitHealBp, 0, MAX_HP_BP_OP),
    onHitDrainBp: clampInt(onHitDrainBp, 0, MAX_HP_BP_OP),
  };
}

/**
 * Collects per-creature unscoped `on_hit` status ops from the unit's own `affixes`,
 * honoring `clanFilter`, `elementFilter`, and `oncePerBattle` (skipping `triggerStatusId` ops).
 */
export function collectCreatureAffixOnHitOps(
  unit: CreatureInstance,
  content?: ContentPack,
  battleTurn = 1,
  skillElement?: Element,
): readonly RelicStatusOp[] {
  if (content === undefined || unit.affixes.length === 0 || content.affixes.length === 0) {
    return [];
  }
  const ops: RelicStatusOp[] = [];
  for (const affixId of unit.affixes) {
    const def = content.affixes.find((a) => a.id === affixId);
    if (def?.effects === undefined) {
      continue;
    }
    for (const trig of def.effects) {
      if (trig.hook !== 'on_hit') {
        continue;
      }
      if (trig.triggerStatusId !== undefined && trig.triggerStatusId.trim().length > 0) {
        continue;
      }
      if (!matchesTriggerScope(trig, unit.clan, skillElement, battleTurn)) {
        continue;
      }
      if (trig.op.op === 'apply_status') {
        const stacks = clampInt(trig.op.stacks, 0, MAX_STATUS_BONUS);
        const statusId = trig.op.statusId.trim();
        if (stacks > 0 && statusId.length > 0 && !isUnsafeRecordKey(statusId)) {
          ops.push({
            statusId,
            stacks,
            duration: clampInt(trig.op.duration, 0, 10),
            target: trig.op.target,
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
}): {
  readonly partyMembers: readonly CreatureInstance[];
  readonly enemies: readonly CreatureInstance[];
} {
  const { attackerMod, hitTargetUids, events } = params;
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
  const nextEnemies = params.enemies.map((enemy) => {
    if (!isAliveUnit(enemy) || !hitUidSet.has(enemy.uid)) {
      return enemy;
    }
    let updatedEnemy = enemy;
    for (const op of attackerMod.onHitStatusOps) {
      if (op.target !== 'enemy') {
        continue;
      }
      const res = addStatusStacks(updatedEnemy, op.statusId, op.stacks, op.duration);
      if (res.addedStacks > 0) {
        updatedEnemy = res.updatedUnit;
        emitStatusOrWeaknessEvent(events, updatedEnemy.uid, op.statusId, res.addedStacks, res.totalStacks);
      }
    }
    if (updatedEnemy !== enemy) {
      enemiesChanged = true;
    }
    return updatedEnemy;
  });

  for (const op of attackerMod.onHitStatusOps) {
    if (op.target !== 'self') {
      continue;
    }
    const res = addStatusStacks(updatedAttacker, op.statusId, op.stacks, op.duration);
    if (res.addedStacks > 0) {
      updatedAttacker = res.updatedUnit;
      emitStatusOrWeaknessEvent(events, updatedAttacker.uid, op.statusId, res.addedStacks, res.totalStacks);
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
  if (safeBase === 0 || content === undefined || relics === undefined || relics.length === 0) {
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
  if (content === undefined || content.relics.length === 0) {
    return party;
  }
  const def = content.relics.find((r) => r.id === relicId);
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
}): {
  readonly party: PartyState;
  readonly enemies: readonly CreatureInstance[];
} {
  const { content, events } = params;
  if (content === undefined) {
    return { party: params.party, enemies: params.enemies };
  }

  const profile = computeRelicCombatProfile(params.relics, params.party, content);
  const hasAnyPartyAffix = params.party.members.some((m) => m.affixes.length > 0);
  if (!profile.hasActiveEffects && !hasAnyPartyAffix) {
    return { party: params.party, enemies: params.enemies };
  }

  let partyChanged = false;
  const nextMembers = params.party.members.map((member, idx) => {
    if (!isAliveUnit(member)) {
      return member;
    }
    let updated = member;

    // 1. Creature affix battle-start shields (`on_battle_start` `add_shield`)
    if (updated.affixes.length > 0 && content.affixes.length > 0) {
      let affixShield = 0;
      for (const affixId of updated.affixes) {
        const affixDef = content.affixes.find((a) => a.id === affixId);
        if (affixDef?.effects === undefined) continue;
        for (const trig of affixDef.effects) {
          if (trig.hook === 'on_battle_start' && trig.op.op === 'add_shield') {
            affixShield += clampInt(trig.op.amount, 0, MAX_FLAT_SHIELD);
          }
        }
      }
      if (affixShield > 0) {
        updated = { ...updated, shield: addSafeShield(updated.shield, affixShield) };
      }
    }

    // 2. Relic battle-start shield on active front ally
    if (idx === params.party.activeIndex && profile.battleStartShieldActive > 0) {
      updated = {
        ...updated,
        shield: addSafeShield(updated.shield, profile.battleStartShieldActive),
      };
    }

    // 3. Relic battle-start statuses on active front ally (e.g. charge_lock / weakness)
    if (idx === params.party.activeIndex && profile.battleStartStatusesSelf.length > 0) {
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
      idx === params.party.activeIndex &&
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
  const shouldMutateEnemies =
    profile.battleStartHostilityDelta !== 0 || profile.battleStartStatusesEnemy.length > 0;
  const nextEnemies = shouldMutateEnemies
    ? params.enemies.map((enemy) => {
        if (!isAliveUnit(enemy)) {
          return enemy;
        }
        let updatedEnemy = enemy;
        if (profile.battleStartHostilityDelta !== 0) {
          const safeHostility = clampInt(updatedEnemy.hostility, 0, MAX_HOSTILITY_DELTA, 0);
          const nextHostility = Math.max(
            0,
            Math.min(MAX_HOSTILITY_DELTA, safeHostility + profile.battleStartHostilityDelta),
          );
          if (nextHostility !== safeHostility) {
            updatedEnemy = { ...updatedEnemy, hostility: nextHostility };
          }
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
    : params.enemies;

  return {
    party: partyChanged ? { ...params.party, members: nextMembers } : params.party,
    enemies: enemiesChanged ? nextEnemies : params.enemies,
  };
}
