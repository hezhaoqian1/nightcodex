import type {
  AtomicOp,
  ContentPack,
  CreatureInstance,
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
}

export const EMPTY_RELIC_COMBAT_PROFILE: RelicCombatProfile = Object.freeze({
  hasActiveEffects: false,
  offenseBp: BP_UNIT,
  detonateOffenseBp: BP_UNIT,
  defenseBp: BP_UNIT,
  echoDamageBp: BP_UNIT,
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
});

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  const floored = Math.floor(value);
  const clamped = floored < min ? min : floored > max ? max : floored;
  return clamped === 0 ? 0 : clamped;
}

function collectRelicEffects(def: RelicDef): readonly TriggeredEffect[] {
  if (def.downside === undefined) {
    return def.effects;
  }
  return [...def.effects, def.downside];
}

function addSafeShield(current: number, delta: number): number {
  const safeCurrent = clampInt(current, 0, 1000000);
  const safeDelta = clampInt(delta, 0, MAX_FLAT_SHIELD);
  return Math.min(1000000, safeCurrent + safeDelta);
}

/**
 * Aggregates pure-integer combat, pact, and dungeon modifiers from all active `RelicInstance`s
 * plus the active party beast's `AffixStatMod.pactBonusBp` strictly from `ContentPack` data.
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
        pactBonusBp += Math.floor(bonus);
      }
    }
  }

  const activeRelics = relics !== undefined ? relics.filter((r) => r.active) : [];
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

  for (const relic of activeRelics) {
    const def = content.relics.find((r) => r.id === relic.id);
    if (def === undefined) {
      continue;
    }

    if (def.dungeonMod !== undefined) {
      if (def.dungeonMod.visionRadiusDelta !== undefined) {
        visionRadiusDelta += clampInt(def.dungeonMod.visionRadiusDelta, -3, 3);
      }
      if (def.dungeonMod.floorHostilityDelta !== undefined) {
        floorHostilityDelta += clampInt(def.dungeonMod.floorHostilityDelta, -50, 50);
      }
    }

    for (const trig of collectRelicEffects(def)) {
      const op: AtomicOp = trig.op;
      switch (trig.hook) {
        case 'on_hit': {
          if (op.op === 'add_damage_bp') {
            const val = clampInt(op.value, -7500, 20000);
            offenseDeltaBp += val;
            if (val > 0) {
              detonateOffenseDeltaBp += val;
            }
          } else if (op.op === 'apply_status') {
            const stacks = clampInt(op.stacks, 0, MAX_STATUS_BONUS);
            if (stacks > 0 && op.statusId.trim().length > 0) {
              onHitStatusOps.push({
                statusId: op.statusId.trim(),
                stacks,
                duration: clampInt(op.duration, 0, 10),
                target: op.target,
              });
            }
          } else if (op.op === 'apply_weakness') {
            const stacks = clampInt(op.stacks, 0, MAX_STATUS_BONUS);
            if (stacks > 0) {
              onHitStatusOps.push({
                statusId: STATUS_WEAKNESS,
                stacks,
                duration: 0,
                target: op.target,
              });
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
            echoDamageDeltaBp += clampInt(op.value, -7500, 20000);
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
          }
          break;
        }

        case 'on_battle_start': {
          if (op.op === 'add_shield') {
            battleStartShieldActive += clampInt(op.amount, 0, MAX_FLAT_SHIELD);
          } else if (op.op === 'gain_charge') {
            battleStartChargeParty += clampInt(op.amount, 0, MAX_FLAT_CHARGE);
          } else if (op.op === 'modify_hostility') {
            battleStartHostilityDelta += clampInt(op.delta, -MAX_HOSTILITY_DELTA, MAX_HOSTILITY_DELTA);
          } else if (op.op === 'heal_hp_bp') {
            battleStartHealPartyBp += clampInt(op.value, 0, MAX_HP_BP_OP);
          } else if (op.op === 'drain_hp_bp') {
            battleStartDrainActiveBp += clampInt(op.value, 0, MAX_HP_BP_OP);
          } else if (op.op === 'apply_status') {
            const stacks = clampInt(op.stacks, 0, MAX_STATUS_BONUS);
            if (stacks > 0 && op.statusId.trim().length > 0) {
              battleStartStatusesSelf.push({
                statusId: op.statusId.trim(),
                stacks,
                duration: clampInt(op.duration, 0, 10),
                target: 'self',
              });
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
    pactBonusBp: clampInt(pactBonusBp, -MAX_PACT_BONUS_BP, MAX_PACT_BONUS_BP),
    breakWeaknessEnemyStacks: clampInt(breakWeaknessEnemyStacks, 0, MAX_STATUS_BONUS),
    breakWeaknessSelfStacks: clampInt(breakWeaknessSelfStacks, 0, MAX_STATUS_BONUS),
    onHitStatusOps,
    onHitHealBp: clampInt(onHitHealBp, 0, MAX_HP_BP_OP),
    onHitDrainBp: clampInt(onHitDrainBp, 0, MAX_HP_BP_OP),
    floorHealDeltaBp: clampInt(floorHealDeltaBp, -MAX_FLOOR_HEAL_DELTA_BP, MAX_FLOOR_HEAL_DELTA_BP),
    visionRadiusDelta: clampInt(visionRadiusDelta, -2, 3),
    floorHostilityDelta: clampInt(floorHostilityDelta, -20, 40),
    battleStartShieldActive: clampInt(battleStartShieldActive, 0, MAX_FLAT_SHIELD),
    battleStartChargeParty: clampInt(battleStartChargeParty, 0, MAX_FLAT_CHARGE),
    battleStartHostilityDelta: clampInt(battleStartHostilityDelta, -MAX_HOSTILITY_DELTA, MAX_HOSTILITY_DELTA),
    battleStartHealPartyBp: clampInt(battleStartHealPartyBp, 0, MAX_HP_BP_OP),
    battleStartDrainActiveBp: clampInt(battleStartDrainActiveBp, 0, MAX_HP_BP_OP),
    battleStartStatusesSelf,
  };
}

/**
 * Collects per-creature `on_hit` status ops from the unit's own `affixes`.
 */
export function collectCreatureAffixOnHitOps(
  unit: CreatureInstance,
  content?: ContentPack,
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
      if (trig.op.op === 'apply_status') {
        const stacks = clampInt(trig.op.stacks, 0, MAX_STATUS_BONUS);
        if (stacks > 0 && trig.op.statusId.trim().length > 0) {
          ops.push({
            statusId: trig.op.statusId.trim(),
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
    if (member.hp <= 0) {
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

    // 3. Relic battle-start statuses on active front ally (e.g. charge_lock downside)
    if (idx === params.party.activeIndex && profile.battleStartStatusesSelf.length > 0) {
      for (const st of profile.battleStartStatusesSelf) {
        const res = addStatusStacks(updated, st.statusId, st.stacks, st.duration);
        if (res.addedStacks > 0) {
          updated = res.updatedUnit;
          events.push({
            type: 'status_applied',
            targetUid: updated.uid,
            statusId: st.statusId,
            stacks: res.addedStacks,
          });
        }
      }
    }

    // 4. Relic battle-start charge gain across living party (respecting charge_lock)
    if (
      profile.battleStartChargeParty > 0 &&
      getStatusStacks(updated, STATUS_CHARGE_LOCK) === 0
    ) {
      const nextCharge = Math.min(updated.maxCharge, updated.charge + profile.battleStartChargeParty);
      if (nextCharge !== updated.charge) {
        updated = { ...updated, charge: nextCharge };
      }
    }

    // 5. Relic battle-start party heal / active HP drain (clamped >= 1 HP)
    if (profile.battleStartHealPartyBp > 0 && updated.hp < updated.maxHp) {
      const healAmt = Math.min(
        updated.maxHp - updated.hp,
        Math.max(1, Math.floor((updated.maxHp * profile.battleStartHealPartyBp) / BP_UNIT)),
      );
      if (healAmt > 0) {
        const resultingHp = updated.hp + healAmt;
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
    if (idx === params.party.activeIndex && profile.battleStartDrainActiveBp > 0 && updated.hp > 1) {
      const drainAmt = Math.max(
        1,
        Math.floor((updated.maxHp * profile.battleStartDrainActiveBp) / BP_UNIT),
      );
      const nextHp = Math.max(1, updated.hp - drainAmt);
      if (nextHp !== updated.hp) {
        updated = { ...updated, hp: nextHp };
      }
    }

    if (updated !== member) {
      partyChanged = true;
    }
    return updated;
  });

  let enemiesChanged = false;
  const nextEnemies =
    profile.battleStartHostilityDelta !== 0
      ? params.enemies.map((enemy) => {
          if (enemy.hp <= 0) {
            return enemy;
          }
          const nextHostility = Math.max(0, enemy.hostility + profile.battleStartHostilityDelta);
          if (nextHostility !== enemy.hostility) {
            enemiesChanged = true;
            return { ...enemy, hostility: nextHostility };
          }
          return enemy;
        })
      : params.enemies;

  return {
    party: partyChanged ? { ...params.party, members: nextMembers } : params.party,
    enemies: enemiesChanged ? nextEnemies : params.enemies,
  };
}
