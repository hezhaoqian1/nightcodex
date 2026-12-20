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
const MAX_CREATURE_AFFIXES_SCAN = 64;
const MAX_CONTENT_AFFIXES_SCAN = 1024;
const MAX_CONTENT_RELICS_SCAN = 2048;
const MAX_EFFECTS_SCAN = 64;
const MAX_ONCE_KEYS_SCAN = 256;
const MAX_PARTY_SCAN = 64;
const MAX_ENEMIES_SCAN = 64;
const HAS_OWN = Object.prototype.hasOwnProperty;
const EMPTY_ARR: readonly never[] = Object.freeze([]);
const EMPTY_OBJ: Readonly<Record<string, never>> = Object.freeze({});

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
  onHitStatusOps: EMPTY_ARR,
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
  battleStartStatusesSelf: EMPTY_ARR,
  battleStartStatusesEnemy: EMPTY_ARR,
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
  statusBonusByStatusId: EMPTY_OBJ,
  statusBonusEntriesByStatusId: EMPTY_OBJ,
  directDamageOnceKeys: EMPTY_ARR,
  detonateDamageOnceKeys: EMPTY_ARR,
  directDamageOnceEntries: EMPTY_ARR,
  detonateDamageOnceEntries: EMPTY_ARR,
  selfHpCostOnceKeys: EMPTY_ARR,
  echoRatioOnceKeys: EMPTY_ARR,
  echoDamageOnceKeys: EMPTY_ARR,
  onHitHealOnceKeys: EMPTY_ARR,
  onHitDrainOnceKeys: EMPTY_ARR,
  onHitStatusOps: EMPTY_ARR,
  onHitHealBp: 0,
  onHitDrainBp: 0,
});

export function resolveLiveOffenseBpForOnceEntries(
  permanentDeltaBp: number,
  entries: readonly RelicDamageOnceEntry[],
  triggeredOnceKeys?: ReadonlySet<string>,
): { readonly offenseBp: number; readonly unconsumedKeys: readonly string[] } {
  const safePermDelta =
    typeof permanentDeltaBp === 'number' && Number.isFinite(permanentDeltaBp)
      ? Math.floor(permanentDeltaBp)
      : 0;
  let remainingDelta = 0;
  const unconsumedKeys: string[] = [];
  const rawLen = safeReadArrayLen(entries);
  if (rawLen > 0) {
    const scanLen = rawLen > MAX_ONCE_KEYS_SCAN ? MAX_ONCE_KEYS_SCAN : rawLen;
    try {
      for (let i = 0; i < scanLen; i += 1) {
        const entry = entries[i];
        if (entry == null || typeof entry !== 'object') continue;
        const key: unknown = entry.key;
        if (typeof key !== 'string' || (triggeredOnceKeys != null && safeSetHas(triggeredOnceKeys, key))) {
          continue;
        }
        const deltaBp: unknown = entry.deltaBp;
        if (typeof deltaBp !== 'number' || !Number.isFinite(deltaBp)) continue;
        remainingDelta += clampInt(deltaBp, -7500, 20000, 0);
        unconsumedKeys.push(key);
      }
    } catch {
      // stop on hostile entries
    }
  }
  return {
    offenseBp: clampInt(BP_UNIT + safePermDelta + remainingDelta, MIN_MULT_BP, MAX_MULT_BP, BP_UNIT),
    unconsumedKeys,
  };
}

export function serializeTriggeredOnceKeys(
  keys: ReadonlySet<string> | undefined,
): readonly string[] | undefined {
  if (keys == null || typeof keys !== 'object') {
    return undefined;
  }
  const out: string[] = [];
  try {
    const rawSize: unknown = (keys as { readonly size?: unknown }).size;
    if (typeof rawSize !== 'number' || !Number.isFinite(rawSize) || rawSize <= 0) {
      return undefined;
    }
    let scanned = 0;
    for (const k of keys) {
      if (scanned >= MAX_ONCE_KEYS_SCAN) {
        break;
      }
      scanned += 1;
      if (typeof k === 'string' && k.length > 0 && !isUnsafeRecordKey(k)) {
        out.push(k);
      }
    }
  } catch {
    return undefined;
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
  if (
    keys == null ||
    typeof keys !== 'object' ||
    triggeredOnceKeys == null ||
    typeof triggeredOnceKeys !== 'object'
  ) {
    return;
  }
  const rawLen = safeReadArrayLen(keys);
  if (rawLen <= 0) {
    return;
  }
  const scanLen = rawLen > MAX_ONCE_KEYS_SCAN ? MAX_ONCE_KEYS_SCAN : rawLen;
  try {
    if (typeof triggeredOnceKeys.add !== 'function') {
      return;
    }
    for (let i = 0; i < scanLen; i += 1) {
      const key: unknown = keys[i];
      if (typeof key === 'string' && key.length > 0 && !isUnsafeRecordKey(key)) {
        triggeredOnceKeys.add(key);
      }
    }
  } catch {
    return;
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
  if (
    typeof side !== 'string' ||
    typeof statusId !== 'string' ||
    statusId.length === 0 ||
    isUnsafeRecordKey(statusId)
  ) {
    return 0;
  }
  const scopedKey = `${side}:${statusId}`;
  if (statusBonusEntriesByStatusId != null && typeof statusBonusEntriesByStatusId === 'object') {
    try {
      if (HAS_OWN.call(statusBonusEntriesByStatusId, scopedKey)) {
        const entries = statusBonusEntriesByStatusId[scopedKey];
        const rawLen = safeReadArrayLen(entries);
        if (rawLen > 0) {
          const scanLen = rawLen > MAX_ONCE_KEYS_SCAN ? MAX_ONCE_KEYS_SCAN : rawLen;
          let total = 0;
          for (let i = 0; i < scanLen; i += 1) {
            const entry = entries![i];
            if (entry == null || typeof entry !== 'object') continue;
            const stacks = clampInt(entry.stacks, 0, MAX_STATUS_BONUS, 0);
            if (stacks <= 0) {
              continue;
            }
            const onceKey: unknown = entry.onceKey;
            if (onceKey !== undefined) {
              if (typeof onceKey !== 'string') {
                continue;
              }
              if (triggeredOnceKeys != null && safeSetHas(triggeredOnceKeys, onceKey)) {
                continue;
              }
              if (onceKey.length > 0 && !isUnsafeRecordKey(onceKey)) {
                safeSetAdd(triggeredOnceKeys, onceKey);
              }
            }
            total += stacks;
          }
          return clampInt(total, 0, MAX_STATUS_BONUS, 0);
        }
      }
    } catch {
      return 0;
    }
  }
  if (statusBonusByStatusId == null || typeof statusBonusByStatusId !== 'object') {
    return 0;
  }
  try {
    const raw = HAS_OWN.call(statusBonusByStatusId, scopedKey)
      ? statusBonusByStatusId[scopedKey]
      : HAS_OWN.call(statusBonusByStatusId, statusId)
        ? statusBonusByStatusId[statusId]
        : 0;
    return clampInt(raw ?? 0, 0, MAX_STATUS_BONUS, 0);
  } catch {
    return 0;
  }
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
  let contentAffixes: readonly AffixDef[] = EMPTY_ARR;
  let contentAffixesLen = 0;
  let contentRelics: readonly RelicDef[] = EMPTY_ARR;
  let contentRelicsLen = 0;
  try {
    if (Array.isArray(content)) return EMPTY_RELIC_COMBAT_PROFILE;
    const ra = content.affixes;
    if (Array.isArray(ra)) {
      const len = ra.length;
      if (typeof len === 'number' && Number.isInteger(len) && len > 0) {
        contentAffixes = ra;
        contentAffixesLen = len > MAX_CONTENT_AFFIXES_SCAN ? MAX_CONTENT_AFFIXES_SCAN : len;
      }
    }
    const rr = content.relics;
    if (Array.isArray(rr)) {
      const len = rr.length;
      if (typeof len === 'number' && Number.isInteger(len) && len > 0) {
        contentRelics = rr;
        contentRelicsLen = len > MAX_CONTENT_RELICS_SCAN ? MAX_CONTENT_RELICS_SCAN : len;
      }
    }
  } catch {
    return EMPTY_RELIC_COMBAT_PROFILE;
  }

  let pactBonusBp = 0;
  if (party != null && typeof party === 'object' && contentAffixesLen > 0) {
    try {
      const members = party.members;
      const activeIdx = party.activeIndex;
      if (
        Array.isArray(members) &&
        typeof activeIdx === 'number' &&
        Number.isInteger(activeIdx) &&
        activeIdx >= 0 &&
        activeIdx < members.length &&
        activeIdx < MAX_PARTY_SCAN
      ) {
        const activeMember = members[activeIdx];
        if (isAliveUnit(activeMember)) {
          const activeAffixes = activeMember.affixes;
          if (Array.isArray(activeAffixes)) {
            const rawLen = activeAffixes.length;
            if (typeof rawLen === 'number' && Number.isInteger(rawLen) && rawLen > 0) {
              const scanLen = rawLen > MAX_CREATURE_AFFIXES_SCAN ? MAX_CREATURE_AFFIXES_SCAN : rawLen;
              for (let i = 0; i < scanLen; i += 1) {
                const affixId: unknown = activeAffixes[i];
                if (typeof affixId !== 'string' || affixId.length === 0) continue;
                const affixDef = findDefById(contentAffixes, contentAffixesLen, affixId);
                const bonus = affixDef?.statMod?.pactBonusBp;
                if (typeof bonus === 'number' && Number.isFinite(bonus)) {
                  pactBonusBp += clampInt(bonus, -MAX_PACT_BONUS_BP, MAX_PACT_BONUS_BP);
                }
              }
            }
          }
        }
      }
    } catch {
      // ignore hostile party/affix getter
    }
  }

  const activeRelics = collectActiveRelics(relics);
  if (activeRelics.length === 0 || contentRelicsLen <= 0) {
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
    const def = findDefById(contentRelics, contentRelicsLen, relic.id);
    if (def === undefined) {
      continue;
    }

    const effects = collectRelicEffects(def);
    const hasBattleStartHostilityOp = effects.some(
      (t) => t.hook === 'on_battle_start' && t.op.op === 'modify_hostility',
    );

    try {
      const dm = def.dungeonMod;
      if (dm != null && typeof dm === 'object' && !Array.isArray(dm)) {
        if (dm.visionRadiusDelta !== undefined) {
          visionRadiusDelta += clampInt(dm.visionRadiusDelta, -3, 3);
        }
        // Avoid double-counting hostility when a v1.1 relic declares BOTH on_battle_start modify_hostility
        // and dungeonMod.floorHostilityDelta from the same underlying hostility_delta modifier.
        if (dm.floorHostilityDelta !== undefined && !hasBattleStartHostilityOp) {
          floorHostilityDelta += clampInt(dm.floorHostilityDelta, -50, 50);
        }
      }
    } catch {
      // ignore hostile dungeonMod getter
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

  let contentAffixes: readonly AffixDef[] = EMPTY_ARR;
  let contentAffixesLen = 0;
  let contentRelics: readonly RelicDef[] = EMPTY_ARR;
  let contentRelicsLen = 0;
  let attackerAffixes: readonly unknown[] = EMPTY_ARR;
  let attackerAffixesLen = 0;
  let attackerClan: Clan | undefined;
  let safeAttackerUid = '';
  try {
    if (Array.isArray(content) || Array.isArray(attacker)) {
      return EMPTY_ATTACKER_RELIC_MODIFIERS;
    }
    const ra = content.affixes;
    if (Array.isArray(ra)) {
      const len = ra.length;
      if (typeof len === 'number' && Number.isInteger(len) && len > 0) {
        contentAffixes = ra;
        contentAffixesLen = len > MAX_CONTENT_AFFIXES_SCAN ? MAX_CONTENT_AFFIXES_SCAN : len;
      }
    }
    const rr = content.relics;
    if (Array.isArray(rr)) {
      const len = rr.length;
      if (typeof len === 'number' && Number.isInteger(len) && len > 0) {
        contentRelics = rr;
        contentRelicsLen = len > MAX_CONTENT_RELICS_SCAN ? MAX_CONTENT_RELICS_SCAN : len;
      }
    }
    const aa = attacker.affixes;
    if (Array.isArray(aa)) {
      const len = aa.length;
      if (typeof len === 'number' && Number.isInteger(len) && len > 0) {
        attackerAffixes = aa;
        attackerAffixesLen = len > MAX_CREATURE_AFFIXES_SCAN ? MAX_CREATURE_AFFIXES_SCAN : len;
      }
    }
    attackerClan = attacker.clan;
    safeAttackerUid = typeof attacker.uid === 'string' ? attacker.uid : '';
  } catch {
    return EMPTY_ATTACKER_RELIC_MODIFIERS;
  }

  const activeRelics = collectActiveRelics(relics);
  const hasAffixes = attackerAffixesLen > 0 && contentAffixesLen > 0;
  if ((activeRelics.length === 0 || contentRelicsLen <= 0) && !hasAffixes) {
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

  if (activeRelics.length > 0 && contentRelicsLen > 0) {
    for (const relic of activeRelics) {
      const def = findDefById(contentRelics, contentRelicsLen, relic.id);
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
        if (!matchesTriggerScope(trig, attackerClan, skillElement, onceKey, triggeredOnceKeys)) {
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
    try {
      for (let i = 0; i < attackerAffixesLen; i += 1) {
        const affixId: unknown = attackerAffixes[i];
        if (typeof affixId !== 'string' || affixId.length === 0) continue;
        const def = findDefById(contentAffixes, contentAffixesLen, affixId);
        const effects = def?.effects;
        if (!Array.isArray(effects)) continue;
        const rawLen = effects.length;
        if (typeof rawLen !== 'number' || !Number.isInteger(rawLen) || rawLen <= 0) continue;
        const effectsScanLen = rawLen > MAX_EFFECTS_SCAN ? MAX_EFFECTS_SCAN : rawLen;
        for (let effectIdx = 0; effectIdx < effectsScanLen; effectIdx += 1) {
          const trig = effects[effectIdx];
          if (!isValidTriggeredEffect(trig) || trig.hook !== 'on_hit') continue;
          const onceKey = `${safeAttackerUid}:affix:${affixId}:${effectIdx}`;
          if (!matchesTriggerScope(trig, attackerClan, skillElement, onceKey, triggeredOnceKeys)) {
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
    } catch {
      // ignore hostile affix array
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
  if (
    unit == null ||
    typeof unit !== 'object' ||
    content == null ||
    typeof content !== 'object'
  ) {
    return [];
  }
  let unitAffixes: readonly unknown[];
  let unitScanLen: number;
  let contentAffixes: readonly AffixDef[];
  let contentScanLen: number;
  let safeUid: string;
  let unitClan: Clan | undefined;
  try {
    if (Array.isArray(unit) || Array.isArray(content)) return [];
    const ua = unit.affixes;
    if (!Array.isArray(ua)) return [];
    const uLen = ua.length;
    if (typeof uLen !== 'number' || !Number.isInteger(uLen) || uLen <= 0) return [];
    const ca = content.affixes;
    if (!Array.isArray(ca)) return [];
    const cLen = ca.length;
    if (typeof cLen !== 'number' || !Number.isInteger(cLen) || cLen <= 0) return [];
    unitAffixes = ua;
    unitScanLen = uLen > MAX_CREATURE_AFFIXES_SCAN ? MAX_CREATURE_AFFIXES_SCAN : uLen;
    contentAffixes = ca;
    contentScanLen = cLen > MAX_CONTENT_AFFIXES_SCAN ? MAX_CONTENT_AFFIXES_SCAN : cLen;
    safeUid = typeof unit.uid === 'string' ? unit.uid : '';
    unitClan = unit.clan;
  } catch {
    return [];
  }
  const ops: RelicStatusOp[] = [];
  try {
    for (let i = 0; i < unitScanLen; i += 1) {
      const affixId: unknown = unitAffixes[i];
      if (typeof affixId !== 'string' || affixId.length === 0) continue;
      const def = findDefById(contentAffixes, contentScanLen, affixId);
      const effects = def?.effects;
      if (!Array.isArray(effects)) continue;
      const rawEffLen = effects.length;
      if (typeof rawEffLen !== 'number' || !Number.isInteger(rawEffLen) || rawEffLen <= 0) continue;
      const effectsScanLen = rawEffLen > MAX_EFFECTS_SCAN ? MAX_EFFECTS_SCAN : rawEffLen;
      for (let effectIdx = 0; effectIdx < effectsScanLen; effectIdx += 1) {
        const trig = effects[effectIdx];
        if (!isValidTriggeredEffect(trig) || trig.hook !== 'on_hit') continue;
        if (typeof trig.triggerStatusId === 'string' && trig.triggerStatusId.trim().length > 0) {
          continue;
        }
        const onceKey = `${safeUid}:affix:${affixId}:${effectIdx}`;
        if (!matchesTriggerScope(trig, unitClan, skillElement, onceKey, triggeredOnceKeys)) {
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
  } catch {
    return ops;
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
  let partyMembers: readonly CreatureInstance[];
  let activeIndex: number;
  let enemies: readonly CreatureInstance[];
  let hitTargetUids: readonly string[];
  let attackerMod: AttackerRelicModifiers;
  let events: SimEvent[];
  let triggeredOnceKeys: Set<string> | undefined;
  let weaknessAttemptedUids: Set<string> | undefined;
  try {
    if (params == null || typeof params !== 'object') {
      return { partyMembers: [], enemies: [] };
    }
    partyMembers = Array.isArray(params.partyMembers) ? params.partyMembers : [];
    activeIndex = params.activeIndex;
    enemies = Array.isArray(params.enemies) ? params.enemies : [];
    hitTargetUids = Array.isArray(params.hitTargetUids) ? params.hitTargetUids : [];
    attackerMod = params.attackerMod;
    events = Array.isArray(params.events) ? params.events : [];
    triggeredOnceKeys = params.triggeredOnceKeys;
    weaknessAttemptedUids = params.weaknessAttemptedUids;
    if (
      attackerMod == null ||
      typeof attackerMod !== 'object' ||
      hitTargetUids.length === 0 ||
      (attackerMod.onHitStatusOps.length === 0 &&
        attackerMod.onHitHealBp <= 0 &&
        attackerMod.onHitDrainBp <= 0)
    ) {
      return { partyMembers, enemies };
    }
  } catch {
    return { partyMembers: [], enemies: [] };
  }

  const attacker = partyMembers[activeIndex];
  if (!isAliveUnit(attacker)) {
    return { partyMembers, enemies };
  }

  let updatedAttacker = attacker;
  let enemiesChanged = false;
  const hitUidSet = new Set(hitTargetUids);
  const consumedEnemyOpKeys: string[] = [];
  const nextEnemies = enemies.map((enemy) => {
    if (!isAliveUnit(enemy) || !hitUidSet.has(enemy.uid)) {
      return enemy;
    }
    let updatedEnemy = enemy;
    for (const op of attackerMod.onHitStatusOps) {
      if (op.target !== 'enemy') {
        continue;
      }
      if (op.onceKey !== undefined && safeSetHas(triggeredOnceKeys, op.onceKey)) {
        continue;
      }
      const isWeaknessAttempt = op.statusId === STATUS_WEAKNESS && op.stacks > 0;
      if (isWeaknessAttempt) {
        safeSetAdd(weaknessAttemptedUids, updatedEnemy.uid);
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
    if (op.onceKey !== undefined && safeSetHas(triggeredOnceKeys, op.onceKey)) {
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
      safePushEvent(events, {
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
      ? partyMembers.map((m, idx) => (idx === activeIndex ? updatedAttacker : m))
      : partyMembers;

  return {
    partyMembers: nextPartyMembers,
    enemies: enemiesChanged ? nextEnemies : enemies,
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
  if (safeBase === 0 || content == null || safeReadArrayLen(relics) <= 0) {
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
  let rawMembers: unknown;
  let membersRawLen = -1;
  let safeActiveIndex = 0;
  let safeMaxSize: PartyState['maxSize'] = 3;
  try {
    if (party != null && typeof party === 'object' && !Array.isArray(party)) {
      const ai: unknown = party.activeIndex;
      if (typeof ai === 'number' && Number.isInteger(ai) && ai >= 0) safeActiveIndex = ai;
      const ms: unknown = party.maxSize;
      if (typeof ms === 'number' && Number.isInteger(ms) && ms > 0) {
        safeMaxSize = ms as PartyState['maxSize'];
      }
      rawMembers = party.members;
      membersRawLen = safeReadArrayLen(rawMembers);
    }
  } catch {
    membersRawLen = -1;
  }
  if (membersRawLen < 0) {
    return { activeIndex: safeActiveIndex, maxSize: safeMaxSize, members: [] };
  }
  let contentRelics: readonly RelicDef[] = EMPTY_ARR;
  let contentRelicsLen = 0;
  try {
    if (content != null && typeof content === 'object' && !Array.isArray(content)) {
      const rr = content.relics;
      const len = safeReadArrayLen(rr);
      if (len > 0) {
        contentRelics = rr;
        contentRelicsLen = len > MAX_CONTENT_RELICS_SCAN ? MAX_CONTENT_RELICS_SCAN : len;
      }
    }
  } catch {
    return party;
  }
  if (contentRelicsLen <= 0 || typeof relicId !== 'string') {
    return party;
  }
  const def = findDefById(contentRelics, contentRelicsLen, relicId);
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
  const members = rawMembers as readonly CreatureInstance[];
  const scanLen = membersRawLen > MAX_PARTY_SCAN ? MAX_PARTY_SCAN : membersRawLen;
  let changed = membersRawLen > MAX_PARTY_SCAN;
  const nextMembers: CreatureInstance[] = [];
  for (let i = 0; i < scanLen; i += 1) {
    let member: CreatureInstance;
    try {
      member = members[i]!;
    } catch {
      nextMembers.push(undefined as unknown as CreatureInstance);
      continue;
    }
    if (member == null || typeof member !== 'object') {
      nextMembers.push(member);
      continue;
    }
    const safeMaxHp = Math.max(1, safePositiveMaxHp(member));
    const nextMaxHp = Math.max(
      1,
      Math.min(MAX_SAFE_UNIT_HP, Math.floor((safeMaxHp * (BP_UNIT + maxHpDeltaBp) + 5000) / BP_UNIT)),
    );
    if (nextMaxHp === safeMaxHp) {
      nextMembers.push(member);
      continue;
    }
    const memberAlive = isAliveUnit(member);
    const safeHp = safePositiveHp(member);
    const nextHp = !memberAlive
      ? 0
      : nextMaxHp > safeMaxHp
        ? Math.min(nextMaxHp, safeHp + (nextMaxHp - safeMaxHp))
        : Math.max(1, Math.min(nextMaxHp, safeHp));
    try {
      nextMembers.push({
        ...member,
        maxHp: nextMaxHp,
        hp: nextHp,
      });
      changed = true;
    } catch {
      nextMembers.push(member);
    }
  }
  if (!changed) {
    return party;
  }
  try {
    return { ...party, members: nextMembers };
  } catch {
    return { activeIndex: safeActiveIndex, maxSize: safeMaxSize, members: nextMembers };
  }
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
  if (content == null || typeof content !== 'object' || typeof nextUint32 !== 'function') {
    return [];
  }
  let affixesArr: readonly AffixDef[];
  let scanLen: number;
  try {
    if (Array.isArray(content)) return [];
    const ra = content.affixes;
    const len = safeReadArrayLen(ra);
    if (len <= 0) return [];
    affixesArr = ra;
    scanLen = len > MAX_CONTENT_AFFIXES_SCAN ? MAX_CONTENT_AFFIXES_SCAN : len;
  } catch {
    return [];
  }
  const rawEntries: { readonly id: string; readonly rarity: Rarity }[] = [];
  for (let i = 0; i < scanLen; i += 1) {
    try {
      const affix = affixesArr[i];
      if (
        affix == null ||
        typeof affix !== 'object' ||
        Array.isArray(affix) ||
        typeof affix.id !== 'string'
      ) {
        continue;
      }
      const trimmed = affix.id.trim();
      if (trimmed.length > 0 && !isUnsafeRecordKey(trimmed)) {
        rawEntries.push({ id: trimmed, rarity: affix.rarity });
      }
    } catch {
      if (!safeIsArray(affixesArr)) break;
    }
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
  if (content == null || typeof content !== 'object') {
    return maxHp;
  }
  let contentRelics: readonly RelicDef[];
  let contentRelicsLen: number;
  try {
    if (Array.isArray(content)) return maxHp;
    const rr = content.relics;
    const len = safeReadArrayLen(rr);
    if (len <= 0) return maxHp;
    contentRelics = rr;
    contentRelicsLen = len > MAX_CONTENT_RELICS_SCAN ? MAX_CONTENT_RELICS_SCAN : len;
  } catch {
    return maxHp;
  }
  const activeRelics = collectActiveRelics(relics);
  if (activeRelics.length === 0) {
    return maxHp;
  }
  for (const relic of activeRelics) {
    const def = findDefById(contentRelics, contentRelicsLen, relic.id);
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
  let rawParty: PartyState | undefined;
  let rawEnemies: readonly CreatureInstance[] | undefined;
  let rawEvents: SimEvent[] | undefined;
  let content: ContentPack | undefined;
  let rawRelics: readonly RelicInstance[] | undefined;
  let rawSynergyMode = false;
  let rawReliefMap: Map<string, number> | undefined;
  try {
    if (Array.isArray(params)) {
      return { party: { activeIndex: 0, maxSize: 3, members: [] }, enemies: [] };
    }
    rawParty = params.party;
    rawEnemies = params.enemies;
    rawEvents = params.events;
    content = params.content;
    rawRelics = params.relics;
    rawSynergyMode = params.relicSynergyMode === true;
    rawReliefMap = params.hostilityReliefByUid;
  } catch {
    return { party: { activeIndex: 0, maxSize: 3, members: [] }, enemies: [] };
  }

  let safeActiveIndex = 0;
  let safeMaxSize: PartyState['maxSize'] = 3;
  let membersRawLen = -1;
  let rawMembers: unknown;
  try {
    if (rawParty != null && typeof rawParty === 'object' && !Array.isArray(rawParty)) {
      const ai: unknown = rawParty.activeIndex;
      if (typeof ai === 'number' && Number.isInteger(ai) && ai >= 0) safeActiveIndex = ai;
      const ms: unknown = rawParty.maxSize;
      if (typeof ms === 'number' && Number.isInteger(ms) && ms > 0) {
        safeMaxSize = ms as PartyState['maxSize'];
      }
      rawMembers = rawParty.members;
      membersRawLen = safeReadArrayLen(rawMembers);
    }
  } catch {
    membersRawLen = -1;
  }
  const safeParty: PartyState =
    membersRawLen >= 0
      ? (rawParty as PartyState)
      : { activeIndex: safeActiveIndex, maxSize: safeMaxSize, members: [] };
  const membersArr = membersRawLen > 0 ? (rawMembers as readonly CreatureInstance[]) : EMPTY_ARR;
  const membersScanLen =
    membersRawLen > MAX_PARTY_SCAN ? MAX_PARTY_SCAN : membersRawLen > 0 ? membersRawLen : 0;

  const enemiesRawLen = safeReadArrayLen(rawEnemies);
  const safeEnemies: readonly CreatureInstance[] =
    enemiesRawLen >= 0 ? (rawEnemies as readonly CreatureInstance[]) : [];
  const enemiesScanLen =
    enemiesRawLen > MAX_ENEMIES_SCAN ? MAX_ENEMIES_SCAN : enemiesRawLen > 0 ? enemiesRawLen : 0;

  const events: SimEvent[] = safeReadArrayLen(rawEvents) >= 0 ? (rawEvents as SimEvent[]) : [];
  let contentAffixes: readonly AffixDef[] = EMPTY_ARR;
  let contentAffixesLen = 0;
  try {
    if (content == null || typeof content !== 'object' || Array.isArray(content)) {
      return { party: safeParty, enemies: safeEnemies };
    }
    const ca = content.affixes;
    const caLen = safeReadArrayLen(ca);
    if (caLen > 0) {
      contentAffixes = ca;
      contentAffixesLen = caLen > MAX_CONTENT_AFFIXES_SCAN ? MAX_CONTENT_AFFIXES_SCAN : caLen;
    }
  } catch {
    return { party: safeParty, enemies: safeEnemies };
  }

  const profile = computeRelicCombatProfile(rawRelics, safeParty, content, rawSynergyMode);

  let hasAnyPartyAffix = false;
  try {
    for (let idx = 0; idx < membersScanLen; idx += 1) {
      const m = membersArr[idx];
      if (m != null && typeof m === 'object' && safeReadArrayLen(m.affixes) > 0) {
        hasAnyPartyAffix = true;
        break;
      }
    }
  } catch {
    hasAnyPartyAffix = true;
  }
  if (!profile.hasActiveEffects && !hasAnyPartyAffix) {
    return { party: safeParty, enemies: safeEnemies };
  }

  let partyChanged = membersRawLen > MAX_PARTY_SCAN;
  const nextMembers: CreatureInstance[] = [];
  for (let idx = 0; idx < membersScanLen; idx += 1) {
    let member: CreatureInstance;
    try {
      member = membersArr[idx]!;
    } catch {
      nextMembers.push(undefined as unknown as CreatureInstance);
      continue;
    }
    if (member == null || !isAliveUnit(member)) {
      nextMembers.push(member);
      continue;
    }
    let updated = member;

    // 1. Creature affix battle-start shields (`on_battle_start` `add_shield`)
    if (contentAffixesLen > 0) {
      try {
        const ua = updated.affixes;
        const uaRawLen = safeReadArrayLen(ua);
        if (uaRawLen > 0) {
          const affixScanLen =
            uaRawLen > MAX_CREATURE_AFFIXES_SCAN ? MAX_CREATURE_AFFIXES_SCAN : uaRawLen;
          let affixShield = 0;
          for (let ai = 0; ai < affixScanLen; ai += 1) {
            const affixId: unknown = ua[ai];
            if (typeof affixId !== 'string' || affixId.length === 0) continue;
            const affixDef = findDefById(contentAffixes, contentAffixesLen, affixId);
            const effects = affixDef?.effects;
            const effRawLen = safeReadArrayLen(effects);
            if (effRawLen <= 0) continue;
            const effScanLen = effRawLen > MAX_EFFECTS_SCAN ? MAX_EFFECTS_SCAN : effRawLen;
            for (let ei = 0; ei < effScanLen; ei += 1) {
              const trig = effects![ei];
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
      } catch {
        // skip hostile member affixes
      }
    }

    // 2. Relic battle-start shield on active front ally
    if (idx === safeActiveIndex && profile.battleStartShieldActive > 0) {
      try {
        updated = {
          ...updated,
          shield: addSafeShield(updated.shield, profile.battleStartShieldActive),
        };
      } catch {
        // skip hostile member spread
      }
    }

    // 3. Relic battle-start statuses on active front ally (e.g. charge_lock / weakness)
    if (idx === safeActiveIndex && profile.battleStartStatusesSelf.length > 0) {
      for (const st of profile.battleStartStatusesSelf) {
        try {
          const res = addStatusStacks(updated, st.statusId, st.stacks, st.duration);
          if (res.addedStacks > 0) {
            updated = res.updatedUnit;
            emitStatusOrWeaknessEvent(events, updated.uid, st.statusId, res.addedStacks, res.totalStacks);
          }
        } catch {
          continue;
        }
      }
    }

    // 4. Relic battle-start charge gain across living party (respecting charge_lock)
    if (profile.battleStartChargeParty > 0) {
      try {
        if (getStatusStacks(updated, STATUS_CHARGE_LOCK) === 0) {
          const safeCharge = clampInt(updated.charge, 0, MAX_FLAT_CHARGE, 0);
          const safeMaxCharge = clampInt(updated.maxCharge, 0, MAX_FLAT_CHARGE, 0);
          const nextCharge = Math.min(safeMaxCharge, safeCharge + profile.battleStartChargeParty);
          if (nextCharge !== safeCharge) {
            updated = { ...updated, charge: nextCharge };
          }
        }
      } catch {
        // skip hostile member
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
        try {
          updated = { ...updated, hp: resultingHp };
          safePushEvent(events, {
            type: 'heal_resolved',
            actorUid: updated.uid,
            targetUid: updated.uid,
            amount: healAmt,
            resultingHp,
          });
        } catch {
          // skip hostile member
        }
      }
    }
    const memberHpAfterHeal = safePositiveHp(updated);
    if (
      idx === safeActiveIndex &&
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
        try {
          updated = { ...updated, hp: nextHp };
        } catch {
          // skip hostile member
        }
      }
    }

    if (updated !== member) {
      partyChanged = true;
    }
    nextMembers.push(updated);
  }

  let enemiesChanged = enemiesRawLen > MAX_ENEMIES_SCAN;
  const reliefMap = rawReliefMap ?? new Map<string, number>();
  const shouldMutateEnemies =
    profile.battleStartHostilityDelta !== 0 || profile.battleStartStatusesEnemy.length > 0;
  let finalEnemies: readonly CreatureInstance[] = safeEnemies;
  if (shouldMutateEnemies || enemiesRawLen > MAX_ENEMIES_SCAN) {
    const nextEnemies: CreatureInstance[] = [];
    for (let idx = 0; idx < enemiesScanLen; idx += 1) {
      let enemy: CreatureInstance;
      try {
        enemy = safeEnemies[idx]!;
      } catch {
        nextEnemies.push(undefined as unknown as CreatureInstance);
        continue;
      }
      if (enemy == null || !isAliveUnit(enemy)) {
        nextEnemies.push(enemy);
        continue;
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
        try {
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
        } catch {
          continue;
        }
      }
      if (updatedEnemy !== enemy) {
        enemiesChanged = true;
      }
      nextEnemies.push(updatedEnemy);
    }
    if (enemiesChanged) {
      finalEnemies = nextEnemies;
    }
  }

  const serializedRelief = serializeHostilityReliefByUid(reliefMap, finalEnemies);
  let nextParty: PartyState = safeParty;
  if (partyChanged) {
    try {
      nextParty = { ...safeParty, members: nextMembers };
    } catch {
      nextParty = { activeIndex: safeActiveIndex, maxSize: safeMaxSize, members: nextMembers };
    }
  }
  return {
    party: nextParty,
    enemies: finalEnemies,
    ...(serializedRelief !== undefined ? { hostilityReliefByUid: serializedRelief } : {}),
  };
}

function compareCodeUnits(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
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

function safeIsArray(value: unknown): value is readonly unknown[] {
  if (value == null || typeof value !== 'object') {
    return false;
  }
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
}

function safeReadArrayLen(value: unknown): number {
  if (value == null || typeof value !== 'object') {
    return -1;
  }
  try {
    if (!Array.isArray(value)) {
      return -1;
    }
    const rawLen: unknown = value.length;
    return typeof rawLen === 'number' && Number.isInteger(rawLen) && rawLen >= 0 ? rawLen : -1;
  } catch {
    return -1;
  }
}

function safeSetHas(set: ReadonlySet<string> | undefined, key: string): boolean {
  if (set == null || typeof set !== 'object') {
    return false;
  }
  try {
    return typeof set.has === 'function' && set.has(key) === true;
  } catch {
    return false;
  }
}

function safeSetAdd(set: Set<string> | undefined, key: string): void {
  if (set == null || typeof set !== 'object') {
    return;
  }
  try {
    if (typeof set.add === 'function') {
      set.add(key);
    }
  } catch {
    // ignore hostile set
  }
}

function safePushEvent(events: SimEvent[] | undefined, ev: SimEvent): void {
  if (events == null || typeof events !== 'object') {
    return;
  }
  try {
    if (typeof events.push === 'function') {
      events.push(ev);
    }
  } catch {
    // ignore hostile/frozen events array
  }
}

function findDefById<T extends { readonly id: string }>(
  list: readonly T[],
  scanLen: number,
  id: string,
): T | undefined {
  let i = 0;
  try {
    for (; i < scanLen; i += 1) {
      const item = list[i];
      if (item != null && typeof item === 'object' && !Array.isArray(item) && item.id === id) {
        return item;
      }
    }
    return undefined;
  } catch {
    if (!safeIsArray(list)) return undefined;
    for (i += 1; i < scanLen; i += 1) {
      try {
        if (!HAS_OWN.call(list, i)) continue;
        const item = list[i];
        if (item != null && typeof item === 'object' && !Array.isArray(item) && item.id === id) {
          return item;
        }
      } catch {
        if (!safeIsArray(list)) return undefined;
      }
    }
    return undefined;
  }
}

function isAliveUnit(unit: CreatureInstance | null | undefined): unit is CreatureInstance {
  if (unit == null || typeof unit !== 'object') {
    return false;
  }
  try {
    return (
      !Array.isArray(unit) &&
      typeof unit.hp === 'number' &&
      Number.isFinite(unit.hp) &&
      unit.hp > 0
    );
  } catch {
    return false;
  }
}

function safePositiveHp(unit: CreatureInstance | null | undefined): number {
  if (unit == null || typeof unit !== 'object') return 0;
  try {
    return clampInt(unit.hp, 0, MAX_SAFE_UNIT_HP, 0);
  } catch {
    return 0;
  }
}

function safePositiveMaxHp(unit: CreatureInstance | null | undefined): number {
  if (unit == null || typeof unit !== 'object') return 0;
  try {
    return clampInt(unit.maxHp, 0, MAX_SAFE_UNIT_HP, 0);
  } catch {
    return 0;
  }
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
    safePushEvent(events, {
      type: 'weakness_applied',
      targetUid,
      stacks: addedStacks,
      totalWeakness: totalStacks,
    });
  } else {
    safePushEvent(events, {
      type: 'status_applied',
      targetUid,
      statusId,
      stacks: addedStacks,
    });
  }
}

function isValidTriggeredEffect(t: unknown): t is TriggeredEffect {
  if (t == null || typeof t !== 'object') {
    return false;
  }
  try {
    if (Array.isArray(t)) return false;
    const op = (t as { readonly op?: unknown }).op;
    return op != null && typeof op === 'object' && !Array.isArray(op);
  } catch {
    return false;
  }
}

function collectRelicEffects(def: RelicDef): readonly TriggeredEffect[] {
  const validEffects: TriggeredEffect[] = [];
  try {
    const rawEffects = def.effects;
    if (Array.isArray(rawEffects)) {
      const rawLen = rawEffects.length;
      if (typeof rawLen === 'number' && Number.isInteger(rawLen) && rawLen > 0) {
        const scanLen = rawLen > MAX_EFFECTS_SCAN ? MAX_EFFECTS_SCAN : rawLen;
        for (let i = 0; i < scanLen; i += 1) {
          const trig = rawEffects[i];
          if (isValidTriggeredEffect(trig)) {
            validEffects.push(trig);
          }
        }
      }
    }
  } catch {
    // ignore hostile effects getter
  }
  try {
    const downside = def.downside;
    if (isValidTriggeredEffect(downside)) {
      validEffects.push(downside);
    }
  } catch {
    // ignore hostile downside getter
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
  try {
    if (trig.clanFilter !== undefined && trig.clanFilter !== clan) {
      return false;
    }
    if (trig.elementFilter !== undefined && trig.elementFilter !== element) {
      return false;
    }
    if (
      trig.oncePerBattle === true &&
      onceKey !== undefined &&
      safeSetHas(triggeredOnceKeys, onceKey)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function pushIfActiveRelic(active: RelicInstance[], raw: unknown): void {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
    return;
  }
  const r = raw as RelicInstance;
  if (r.active === true && typeof r.id === 'string') {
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
}

function collectActiveRelics(
  relics: readonly RelicInstance[] | undefined,
): readonly RelicInstance[] {
  const MAX_SAFE_ACTIVE_RELICS_SCAN = 256;
  const rawLen = safeReadArrayLen(relics);
  if (rawLen <= 0) {
    return EMPTY_ARR;
  }
  const arr = relics as readonly unknown[];
  const scanLen = rawLen > MAX_SAFE_ACTIVE_RELICS_SCAN ? MAX_SAFE_ACTIVE_RELICS_SCAN : rawLen;
  const active: RelicInstance[] = [];
  let i = 0;
  try {
    for (; i < scanLen; i += 1) {
      pushIfActiveRelic(active, arr[i]);
    }
    return active;
  } catch {
    if (!safeIsArray(arr)) {
      return active;
    }
    for (i += 1; i < scanLen; i += 1) {
      try {
        if (HAS_OWN.call(arr, i)) {
          pushIfActiveRelic(active, arr[i]);
        }
      } catch {
        if (!safeIsArray(arr)) break;
      }
    }
    return active;
  }
}
