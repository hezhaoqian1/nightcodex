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
  const safePermDelta = Number.isFinite(permanentDeltaBp) ? Math.floor(permanentDeltaBp) : 0;
  let remainingDelta = 0;
  const unconsumedKeys: string[] = [];
  const scanLen = boundedScanLen(entries, MAX_ONCE_KEYS_SCAN);
  if (scanLen > 0) {
    for (let i = 0; i < scanLen; i += 1) {
      try {
        const entry = entries[i];
        if (entry == null || typeof entry !== 'object') continue;
        const key: unknown = entry.key;
        if (typeof key !== 'string' || (triggeredOnceKeys != null && safeSetHas(triggeredOnceKeys, key))) {
          continue;
        }
        const deltaBp: unknown = entry.deltaBp;
        if (!Number.isFinite(deltaBp)) continue;
        remainingDelta += clampInt(deltaBp as number, -7500, 20000, 0);
        unconsumedKeys.push(key);
      } catch {
        if (safeReadArrayLen(entries) < 0) break;
      }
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
  if (keys == null || typeof keys !== 'object') return undefined;
  const out: string[] = [];
  try {
    const rawSize: unknown = (keys as { readonly size?: unknown }).size;
    if (!Number.isFinite(rawSize) || (rawSize as number) <= 0) return undefined;
    let scanned = 0;
    for (const k of keys) {
      if (scanned >= MAX_ONCE_KEYS_SCAN) break;
      scanned += 1;
      if (typeof k === 'string' && k.length > 0 && !isUnsafeRecordKey(k)) out.push(k);
    }
  } catch {
    return undefined;
  }
  if (out.length === 0) return undefined;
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
  if (triggeredOnceKeys == null || typeof triggeredOnceKeys !== 'object') return;
  const scanLen = boundedScanLen(keys, MAX_ONCE_KEYS_SCAN);
  if (scanLen <= 0) return;
  try {
    if (typeof triggeredOnceKeys.add !== 'function') return;
    for (let i = 0; i < scanLen; i += 1) {
      const key: unknown = keys![i];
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
    let entries: readonly RelicStatusBonusEntry[] | undefined;
    try {
      if (HAS_OWN.call(statusBonusEntriesByStatusId, scopedKey)) {
        entries = statusBonusEntriesByStatusId[scopedKey];
      }
    } catch {
      return 0;
    }
    const scanLen = boundedScanLen(entries, MAX_ONCE_KEYS_SCAN);
    if (scanLen > 0) {
      let total = 0;
      let toConsume: string[] | undefined;
      for (let i = 0; i < scanLen; i += 1) {
        try {
          const entry = entries![i];
          if (entry == null || typeof entry !== 'object') continue;
          const stacks = clampInt(entry.stacks, 0, MAX_STATUS_BONUS, 0);
          if (stacks <= 0) continue;
          const onceKey: unknown = entry.onceKey;
          if (onceKey !== undefined) {
            if (
              typeof onceKey !== 'string' ||
              (triggeredOnceKeys != null && safeSetHas(triggeredOnceKeys, onceKey)) ||
              toConsume?.includes(onceKey) === true
            ) {
              continue;
            }
            if (onceKey.length > 0 && !isUnsafeRecordKey(onceKey)) {
              (toConsume ??= []).push(onceKey);
            }
          }
          total += stacks;
        } catch {
          if (safeReadArrayLen(entries) < 0) break;
        }
      }
      const result = clampInt(total, 0, MAX_STATUS_BONUS, 0);
      if (result > 0 && toConsume !== undefined) {
        markOnceKeysConsumed(toConsume, triggeredOnceKeys);
      }
      return result;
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

function clampInt(value: number, min: number, max: number, fallback = 0): number {
  const v = Number.isFinite(value) ? Math.floor(value) : fallback;
  const c = v < min ? min : v > max ? max : v;
  return c === 0 ? 0 : c;
}

function isUnsafeRecordKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

function compareCodeUnits(a: string, b: string): number {
  return a === b ? 0 : a < b ? -1 : 1;
}

function isPlainObj(value: unknown): value is Record<string, unknown> {
  if (value == null || typeof value !== 'object') return false;
  try {
    return !Array.isArray(value);
  } catch {
    return false;
  }
}

function toRelicStatusOp(op: AtomicOp, onceKey?: string): RelicStatusOp | undefined {
  const isStatus = op.op === 'apply_status';
  if (!isStatus && op.op !== 'apply_weakness') return undefined;
  const stacks = clampInt(op.stacks, 0, MAX_STATUS_BONUS);
  if (stacks <= 0) return undefined;
  const statusId = isStatus
    ? typeof op.statusId === 'string'
      ? op.statusId.trim()
      : ''
    : STATUS_WEAKNESS;
  if (statusId.length === 0 || isUnsafeRecordKey(statusId)) return undefined;
  return {
    statusId,
    stacks,
    duration: isStatus ? clampInt(op.duration, 0, 10) : 0,
    target: op.target === 'enemy' ? 'enemy' : 'self',
    ...(onceKey !== undefined ? { onceKey } : {}),
  };
}

function recordTriggeredStatusOp(
  trig: TriggeredEffect,
  statusBonusByStatusId: Record<string, number>,
  statusBonusEntriesByStatusId: Record<string, RelicStatusBonusEntry[]>,
  onHitStatusOps: RelicStatusOp[],
  onceKey?: string,
): void {
  const activeOnceKey = trig.oncePerBattle === true ? onceKey : undefined;
  const statusOp = toRelicStatusOp(trig.op, activeOnceKey);
  if (statusOp === undefined) return;
  if (typeof trig.triggerStatusId === 'string' && trig.triggerStatusId.trim().length > 0) {
    const rawKey = trig.triggerStatusId.trim();
    if (!isUnsafeRecordKey(rawKey)) {
      const scopedKey = `${statusOp.target}:${rawKey}`;
      statusBonusByStatusId[scopedKey] = clampInt(
        (statusBonusByStatusId[scopedKey] ?? 0) + statusOp.stacks,
        0,
        MAX_STATUS_BONUS,
      );
      const list = statusBonusEntriesByStatusId[scopedKey] ?? [];
      list.push(
        activeOnceKey !== undefined
          ? { stacks: statusOp.stacks, onceKey: activeOnceKey }
          : { stacks: statusOp.stacks },
      );
      statusBonusEntriesByStatusId[scopedKey] = list;
    }
  } else {
    onHitStatusOps.push(statusOp);
  }
}

function isAliveUnit(unit: CreatureInstance | null | undefined): unit is CreatureInstance {
  if (!isPlainObj(unit)) return false;
  try {
    return Number.isFinite(unit.hp) && unit.hp > 0;
  } catch {
    return false;
  }
}

function safeUnitHp(unit: CreatureInstance | null | undefined, readMax = false): number {
  if (unit == null || typeof unit !== 'object') return 0;
  try {
    return clampInt(readMax ? unit.maxHp : unit.hp, 0, MAX_SAFE_UNIT_HP, 0);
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
  if (addedStacks <= 0) return;
  safePushEvent(
    events,
    statusId === STATUS_WEAKNESS
      ? { type: 'weakness_applied', targetUid, stacks: addedStacks, totalWeakness: totalStacks }
      : { type: 'status_applied', targetUid, statusId, stacks: addedStacks },
  );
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
  const contentAffixes = safeContentList<AffixDef>(content, 'affixes');
  const contentRelics = safeContentList<RelicDef>(content, 'relics');

  let pactBonusBp = 0;
  if (party != null && typeof party === 'object' && contentAffixes.length > 0) {
    try {
      const members = party.members;
      const activeIdx = party.activeIndex;
      const mLen = boundedScanLen(members, MAX_PARTY_SCAN);
      if (Number.isInteger(activeIdx) && activeIdx >= 0 && activeIdx < mLen) {
        const activeMember = members[activeIdx];
        if (isAliveUnit(activeMember)) {
          const activeAffixes = activeMember.affixes;
          const scanLen = boundedScanLen(activeAffixes, MAX_CREATURE_AFFIXES_SCAN);
          for (let i = 0; i < scanLen; i += 1) {
            try {
              const affixId: unknown = activeAffixes[i];
              if (typeof affixId !== 'string' || affixId.length === 0) continue;
              const affixDef = findDefById(contentAffixes, MAX_CONTENT_AFFIXES_SCAN, affixId);
              const bonus = affixDef?.statMod?.pactBonusBp;
              if (Number.isFinite(bonus)) {
                pactBonusBp += clampInt(bonus!, -MAX_PACT_BONUS_BP, MAX_PACT_BONUS_BP);
              }
            } catch {
              if (safeReadArrayLen(activeAffixes) < 0) break;
            }
          }
        }
      }
    } catch {
      // ignore hostile party/affix getter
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
    const def = findDefById(contentRelics, MAX_CONTENT_RELICS_SCAN, relic.id);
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
          } else if (op.op === 'apply_status' || op.op === 'apply_weakness') {
            if (
              trig.clanFilter === undefined &&
              trig.elementFilter === undefined &&
              trig.triggerStatusId === undefined
            ) {
              const statusOp = toRelicStatusOp(op);
              if (statusOp !== undefined) {
                onHitStatusOps.push(statusOp);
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
          } else if (op.op === 'apply_status' || op.op === 'apply_weakness') {
            const entry = toRelicStatusOp(op);
            if (entry !== undefined) {
              if (entry.target === 'enemy') {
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

  const contentAffixes = safeContentList<AffixDef>(content, 'affixes');
  const contentRelics = safeContentList<RelicDef>(content, 'relics');
  let attackerAffixes: readonly unknown[] = EMPTY_ARR;
  let attackerAffixesLen = 0;
  let attackerClan: Clan | undefined;
  let safeAttackerUid = '';
  try {
    if (Array.isArray(attacker)) return EMPTY_ATTACKER_RELIC_MODIFIERS;
    const aa = attacker.affixes;
    attackerAffixesLen = boundedScanLen(aa, MAX_CREATURE_AFFIXES_SCAN);
    if (attackerAffixesLen > 0) attackerAffixes = aa;
    attackerClan = attacker.clan;
    safeAttackerUid = typeof attacker.uid === 'string' ? attacker.uid : '';
  } catch {
    return EMPTY_ATTACKER_RELIC_MODIFIERS;
  }

  const activeRelics = collectActiveRelics(relics);
  const hasAffixes = attackerAffixesLen > 0 && contentAffixes.length > 0;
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
      const def = findDefById(contentRelics, MAX_CONTENT_RELICS_SCAN, relic.id);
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
      forEachAffixEffect(attackerAffixes, attackerAffixesLen, contentAffixes, (affixId, effectIdx, trig) => {
        if (trig.hook !== 'on_hit') return;
        const onceKey = `${safeAttackerUid}:affix:${affixId}:${effectIdx}`;
        if (!matchesTriggerScope(trig, attackerClan, skillElement, onceKey, triggeredOnceKeys)) return;
        if (trig.op.op === 'apply_status' || trig.op.op === 'apply_weakness') {
          recordTriggeredStatusOp(
            trig,
            statusBonusByStatusId,
            statusBonusEntriesByStatusId,
            onHitStatusOps,
            onceKey,
          );
        }
      });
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
  if (unit == null || typeof unit !== 'object') return [];
  const contentAffixes = safeContentList<AffixDef>(content, 'affixes');
  if (contentAffixes.length === 0) return [];
  let unitAffixes: readonly unknown[];
  let unitScanLen: number;
  let safeUid: string;
  let unitClan: Clan | undefined;
  try {
    if (Array.isArray(unit)) return [];
    const ua = unit.affixes;
    unitScanLen = boundedScanLen(ua, MAX_CREATURE_AFFIXES_SCAN);
    if (unitScanLen <= 0) return [];
    unitAffixes = ua;
    safeUid = typeof unit.uid === 'string' ? unit.uid : '';
    unitClan = unit.clan;
  } catch {
    return [];
  }
  const ops: RelicStatusOp[] = [];
  try {
    forEachAffixEffect(unitAffixes, unitScanLen, contentAffixes, (affixId, effectIdx, trig) => {
      if (trig.hook !== 'on_hit') return;
      if (typeof trig.triggerStatusId === 'string' && trig.triggerStatusId.trim().length > 0) return;
      const onceKey = `${safeUid}:affix:${affixId}:${effectIdx}`;
      if (!matchesTriggerScope(trig, unitClan, skillElement, onceKey, triggeredOnceKeys)) return;
      const statusOp = toRelicStatusOp(trig.op, trig.oncePerBattle === true ? onceKey : undefined);
      if (statusOp !== undefined) ops.push(statusOp);
    });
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
  let partyMembers: readonly CreatureInstance[] = [];
  let partyRawLen = -1;
  let activeIndex = -1;
  let enemies: readonly CreatureInstance[] = [];
  let enemiesRawLen = -1;
  let hitTargetUids: readonly unknown[] = [];
  let hitScanLen = 0;
  let rawStatusOps: unknown;
  let onHitHealBp = 0;
  let onHitDrainBp = 0;
  let onHitHealOnceKeys: readonly string[] | undefined;
  let onHitDrainOnceKeys: readonly string[] | undefined;
  let events: SimEvent[] = [];
  let triggeredOnceKeys: Set<string> | undefined;
  let weaknessAttemptedUids: Set<string> | undefined;
  try {
    if (!isPlainObj(params)) return { partyMembers: EMPTY_ARR, enemies: EMPTY_ARR };
    const rawParty = params.partyMembers;
    partyRawLen = safeReadArrayLen(rawParty);
    partyMembers = partyRawLen >= 0 ? rawParty : EMPTY_ARR;
    const rawAi: unknown = params.activeIndex;
    activeIndex = Number.isInteger(rawAi) ? (rawAi as number) : -1;
    const rawEnemies = params.enemies;
    enemiesRawLen = safeReadArrayLen(rawEnemies);
    enemies = enemiesRawLen >= 0 ? rawEnemies : EMPTY_ARR;
    const rawHits = params.hitTargetUids;
    hitScanLen = boundedScanLen(rawHits, MAX_ENEMIES_SCAN);
    if (hitScanLen > 0) hitTargetUids = rawHits;
    const rawEvents = params.events;
    events = safeReadArrayLen(rawEvents) >= 0 ? rawEvents : [];
    triggeredOnceKeys = params.triggeredOnceKeys;
    weaknessAttemptedUids = params.weaknessAttemptedUids;
    const mod = params.attackerMod;
    if (!isPlainObj(mod) || hitScanLen === 0) return { partyMembers, enemies };
    rawStatusOps = mod.onHitStatusOps;
    onHitHealBp = clampInt(mod.onHitHealBp, 0, MAX_HP_BP_OP);
    onHitDrainBp = clampInt(mod.onHitDrainBp, 0, MAX_HP_BP_OP);
    onHitHealOnceKeys = mod.onHitHealOnceKeys;
    onHitDrainOnceKeys = mod.onHitDrainOnceKeys;
  } catch {
    return { partyMembers, enemies };
  }

  const opsScanLen = boundedScanLen(rawStatusOps, MAX_EFFECTS_SCAN);
  const statusOps: RelicStatusOp[] = [];
  if (opsScanLen > 0) {
    const opsArr = rawStatusOps as readonly unknown[];
    for (let i = 0; i < opsScanLen; i += 1) {
      try {
        const op = opsArr[i];
        if (op == null || typeof op !== 'object' || Array.isArray(op)) continue;
        const o = op as RelicStatusOp;
        const sid: unknown = o.statusId;
        const tgt: unknown = o.target;
        const stacks = clampInt(o.stacks, 0, MAX_STATUS_BONUS, 0);
        if (
          typeof sid !== 'string' ||
          sid.length === 0 ||
          isUnsafeRecordKey(sid) ||
          (tgt !== 'enemy' && tgt !== 'self') ||
          stacks <= 0
        ) {
          continue;
        }
        const ok: unknown = o.onceKey;
        statusOps.push({
          statusId: sid,
          stacks,
          duration: clampInt(o.duration, 0, 10, 0),
          target: tgt,
          ...(typeof ok === 'string' && ok.length > 0 && !isUnsafeRecordKey(ok) ? { onceKey: ok } : {}),
        });
      } catch {
        if (safeReadArrayLen(opsArr) < 0) break;
      }
    }
  }

  if (statusOps.length === 0 && onHitHealBp <= 0 && onHitDrainBp <= 0) {
    return { partyMembers, enemies };
  }

  const partyScanLen = clampScan(partyRawLen, MAX_PARTY_SCAN);
  const attacker = activeIndex >= 0 && activeIndex < partyScanLen ? safeSlot(partyMembers, activeIndex) : undefined;
  if (!isAliveUnit(attacker)) {
    return { partyMembers, enemies };
  }

  const hitUidSet = new Set<string>();
  for (let i = 0; i < hitScanLen; i += 1) {
    const uid = safeSlot(hitTargetUids, i);
    if (typeof uid === 'string' && uid.length > 0) hitUidSet.add(uid);
  }
  if (hitUidSet.size === 0) {
    return { partyMembers, enemies };
  }

  let updatedAttacker = attacker;
  const enemiesScanLen = clampScan(enemiesRawLen, MAX_ENEMIES_SCAN);
  let enemiesChanged = enemiesRawLen > MAX_ENEMIES_SCAN;
  const consumedEnemyOpKeys: string[] = [];
  const nextEnemies: CreatureInstance[] = [];
  for (let i = 0; i < enemiesScanLen; i += 1) {
    const enemy = safeSlot(enemies, i) as CreatureInstance;
    let enemyUid: unknown;
    try {
      enemyUid = isAliveUnit(enemy) ? enemy.uid : undefined;
    } catch {
      enemyUid = undefined;
    }
    if (typeof enemyUid !== 'string' || !hitUidSet.has(enemyUid)) {
      nextEnemies.push(enemy);
      continue;
    }
    let updatedEnemy = enemy;
    for (let j = 0; j < statusOps.length; j += 1) {
      const op = statusOps[j]!;
      if (op.target !== 'enemy') continue;
      if (op.onceKey !== undefined && safeSetHas(triggeredOnceKeys, op.onceKey)) continue;
      const isWeaknessAttempt = op.statusId === STATUS_WEAKNESS && op.stacks > 0;
      const prevEnemy = updatedEnemy;
      try {
        const res = addStatusStacks(prevEnemy, op.statusId, op.stacks, op.duration);
        if (res.addedStacks > 0) {
          if (res.updatedUnit !== prevEnemy) {
            updatedEnemy = res.updatedUnit;
            if (isWeaknessAttempt) safeSetAdd(weaknessAttemptedUids, enemyUid);
            emitStatusOrWeaknessEvent(events, enemyUid, op.statusId, res.addedStacks, res.totalStacks);
            if (op.onceKey !== undefined) consumedEnemyOpKeys.push(op.onceKey);
          }
        } else if (isWeaknessAttempt) {
          safeSetAdd(weaknessAttemptedUids, enemyUid);
          if (op.onceKey !== undefined) consumedEnemyOpKeys.push(op.onceKey);
        }
      } catch {
        // skip hostile enemy status update
      }
    }
    if (updatedEnemy !== enemy) enemiesChanged = true;
    nextEnemies.push(updatedEnemy);
  }
  markOnceKeysConsumed(consumedEnemyOpKeys, triggeredOnceKeys);

  for (let j = 0; j < statusOps.length; j += 1) {
    const op = statusOps[j]!;
    if (op.target !== 'self') continue;
    if (op.onceKey !== undefined && safeSetHas(triggeredOnceKeys, op.onceKey)) continue;
    const nextSelf = applyStatusOpSafe(updatedAttacker, op.statusId, op.stacks, op.duration, events);
    if (nextSelf !== updatedAttacker) {
      updatedAttacker = nextSelf;
      if (op.onceKey !== undefined) markOnceKeysConsumed([op.onceKey], triggeredOnceKeys);
    }
  }

  updatedAttacker = applyUnitHpHealAndDrain(
    updatedAttacker,
    onHitHealBp,
    onHitDrainBp,
    events,
    triggeredOnceKeys,
    onHitHealOnceKeys,
    onHitDrainOnceKeys,
  );

  let nextPartyMembers: readonly CreatureInstance[] = partyMembers;
  if (updatedAttacker !== attacker || partyRawLen > MAX_PARTY_SCAN) {
    const rebuilt: CreatureInstance[] = [];
    for (let i = 0; i < partyScanLen; i += 1) {
      rebuilt.push(i === activeIndex ? updatedAttacker : (safeSlot(partyMembers, i) as CreatureInstance));
    }
    nextPartyMembers = rebuilt;
  }

  return {
    partyMembers: nextPartyMembers,
    enemies: enemiesChanged ? nextEnemies : enemies,
  };
}

/**
 * Scales a `hp_pct` skill's computed HP cost by active `modify_self_hp_cost_bp` relics.
 */
export function adjustSkillHpCostByRelics(baseHpCost: number, selfHpCostDeltaBp: number): number {
  if (!Number.isFinite(baseHpCost) || baseHpCost <= 0) return 0;
  const safeBase = clampInt(baseHpCost, 1, MAX_SAFE_UNIT_HP);
  const safeDelta = clampInt(selfHpCostDeltaBp, -7500, MAX_SELF_HP_COST_DELTA_BP);
  return safeDelta === 0
    ? safeBase
    : Math.max(1, Math.floor((safeBase * (BP_UNIT + safeDelta) + 5000) / BP_UNIT));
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
  if (safeBase === 0 || content == null || safeReadArrayLen(relics) <= 0) return safeBase;
  const d = computeRelicCombatProfile(relics, undefined, content).evadeCostDeltaBp;
  return d === 0 ? safeBase : Math.max(0, Math.floor((safeBase * (BP_UNIT + d) + 5000) / BP_UNIT));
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
  const sp = unpackSafeParty(party);
  if (sp.rawLen < 0) {
    return sp.party;
  }
  const contentRelics = safeContentList<RelicDef>(content, 'relics');
  if (contentRelics.length === 0 || typeof relicId !== 'string') {
    return party;
  }
  const def = findDefById(contentRelics, MAX_CONTENT_RELICS_SCAN, relicId);
  if (def === undefined) {
    return party;
  }
  const maxHpDeltaBp = sumRelicMaxHpDeltaBp(def);
  if (maxHpDeltaBp === 0) {
    return party;
  }
  let changed = sp.rawLen > MAX_PARTY_SCAN;
  const nextMembers: CreatureInstance[] = [];
  for (let i = 0; i < sp.scanLen; i += 1) {
    const member = safeSlot(sp.members, i) as CreatureInstance;
    if (member == null || typeof member !== 'object') {
      nextMembers.push(member);
      continue;
    }
    const safeMaxHp = Math.max(1, safeUnitHp(member, true));
    const nextMaxHp = scaleMaxHpByBp(safeMaxHp, maxHpDeltaBp);
    if (nextMaxHp === safeMaxHp) {
      nextMembers.push(member);
      continue;
    }
    const safeHp = safeUnitHp(member);
    const nextHp = !isAliveUnit(member)
      ? 0
      : nextMaxHp > safeMaxHp
        ? Math.min(nextMaxHp, safeHp + (nextMaxHp - safeMaxHp))
        : Math.max(1, Math.min(nextMaxHp, safeHp));
    try {
      nextMembers.push({ ...member, maxHp: nextMaxHp, hp: nextHp });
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
    return { activeIndex: sp.activeIndex, maxSize: sp.maxSize, members: nextMembers };
  }
}

function affixRarityWeight(r: Rarity): number {
  return r === 'uncommon' ? 6 : r === 'rare' ? 3 : 10;
}

/**
 * Pure-integer deterministic affix roller mirroring `tools/balance/sim.ts` rarity weights
 * (`common: 10`, `uncommon: 6`, `rare: 3`, fallback `10`; 45% chance for 2 affixes when >= 2 exist).
 */
function affixRarityTieRank(r: Rarity): number {
  return r === 'boss' ? 3 : r === 'rare' ? 2 : r === 'uncommon' ? 1 : 0;
}

export function rollDeterministicAffixes(
  content: ContentPack | undefined,
  nextUint32: () => number,
): readonly string[] {
  const affixesArr = safeContentList<AffixDef>(content, 'affixes');
  const scanLen = boundedScanLen(affixesArr, MAX_CONTENT_AFFIXES_SCAN);
  if (scanLen <= 0 || typeof nextUint32 !== 'function') {
    return [];
  }
  const safeNext = (): number => {
    try {
      const raw: unknown = nextUint32();
      return Number.isFinite(raw) ? (raw as number) >>> 0 : 0;
    } catch {
      return 0;
    }
  };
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
      if (safeReadArrayLen(affixesArr) < 0) break;
    }
  }
  if (rawEntries.length === 0) return [];
  rawEntries.sort((a, b) => compareCodeUnits(a.id, b.id) || affixRarityTieRank(b.rarity) - affixRarityTieRank(a.rarity));

  const pool: { readonly id: string; readonly rarity: Rarity }[] = [];
  let lastId = '';
  for (const entry of rawEntries) {
    if (entry.id !== lastId) {
      lastId = entry.id;
      pool.push(entry);
    }
  }
  if (pool.length === 0) return [];

  const count = safeNext() % 10000 < 4500 && pool.length >= 2 ? 2 : 1;
  const chosen: string[] = [];
  const used = new Set<string>();

  for (let i = 0; i < count; i += 1) {
    const remaining = pool.filter((entry) => !used.has(entry.id));
    if (remaining.length === 0) break;
    let totalWeight = 0;
    for (const entry of remaining) totalWeight += affixRarityWeight(entry.rarity);
    if (totalWeight <= 0) break;
    let roll = safeNext() % totalWeight;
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
  const contentRelics = safeContentList<RelicDef>(content, 'relics');
  if (contentRelics.length === 0) return maxHp;
  for (const relic of collectActiveRelics(relics)) {
    const def = findDefById(contentRelics, MAX_CONTENT_RELICS_SCAN, relic.id);
    if (def === undefined) continue;
    const maxHpDeltaBp = sumRelicMaxHpDeltaBp(def);
    if (maxHpDeltaBp !== 0) maxHp = scaleMaxHpByBp(maxHp, maxHpDeltaBp);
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
  let rawParty: PartyState | undefined;
  let rawEnemies: readonly CreatureInstance[] | undefined;
  let rawEvents: SimEvent[] | undefined;
  let content: ContentPack | undefined;
  let rawRelics: readonly RelicInstance[] | undefined;
  let rawSynergyMode = false;
  let rawReliefMap: Map<string, number> | undefined;
  try {
    if (!isPlainObj(params)) {
      return { party: { activeIndex: 0, maxSize: 3, members: [] }, enemies: EMPTY_ARR };
    }
    rawParty = params.party;
    rawEnemies = params.enemies;
    rawEvents = params.events;
    content = params.content;
    rawRelics = params.relics;
    rawSynergyMode = params.relicSynergyMode === true;
    rawReliefMap = params.hostilityReliefByUid;
  } catch {
    return { party: { activeIndex: 0, maxSize: 3, members: [] }, enemies: EMPTY_ARR };
  }

  const sp = unpackSafeParty(rawParty);
  const enemiesRawLen = safeReadArrayLen(rawEnemies);
  const safeEnemies: readonly CreatureInstance[] =
    enemiesRawLen >= 0 ? (rawEnemies as readonly CreatureInstance[]) : [];
  const enemiesScanLen = clampScan(enemiesRawLen, MAX_ENEMIES_SCAN);
  const events: SimEvent[] = safeReadArrayLen(rawEvents) >= 0 ? (rawEvents as SimEvent[]) : [];
  if (!isPlainObj(content)) {
    return { party: sp.party, enemies: safeEnemies };
  }
  const contentAffixes = safeContentList<AffixDef>(content, 'affixes');
  const profile = computeRelicCombatProfile(rawRelics, sp.party, content, rawSynergyMode);

  let hasAnyPartyAffix = false;
  try {
    for (let idx = 0; idx < sp.scanLen; idx += 1) {
      const m = sp.members[idx];
      if (m != null && typeof m === 'object' && safeReadArrayLen(m.affixes) > 0) {
        hasAnyPartyAffix = true;
        break;
      }
    }
  } catch {
    hasAnyPartyAffix = true;
  }
  if (!profile.hasActiveEffects && !hasAnyPartyAffix) {
    return { party: sp.party, enemies: safeEnemies };
  }

  let partyChanged = sp.rawLen > MAX_PARTY_SCAN;
  const nextMembers: CreatureInstance[] = [];
  for (let idx = 0; idx < sp.scanLen; idx += 1) {
    const member = safeSlot(sp.members, idx) as CreatureInstance;
    if (!isAliveUnit(member)) {
      nextMembers.push(member);
      continue;
    }
    let updated = member;

    // 1. Creature affix battle-start shields (`on_battle_start` `add_shield`)
    if (contentAffixes.length > 0) {
      try {
        const ua = updated.affixes;
        const affixScanLen = boundedScanLen(ua, MAX_CREATURE_AFFIXES_SCAN);
        if (affixScanLen > 0) {
          let affixShield = 0;
          forEachAffixEffect(ua, affixScanLen, contentAffixes, (_aid, _ei, trig) => {
            if (trig.hook === 'on_battle_start' && trig.op.op === 'add_shield') {
              affixShield += clampInt(trig.op.amount, 0, MAX_FLAT_SHIELD);
            }
          });
          if (affixShield > 0) {
            updated = { ...updated, shield: addSafeShield(updated.shield, affixShield) };
          }
        }
      } catch {
        // skip hostile member affixes
      }
    }

    // 2. Relic battle-start shield & statuses on active front ally
    if (idx === sp.activeIndex) {
      if (profile.battleStartShieldActive > 0) {
        try {
          updated = { ...updated, shield: addSafeShield(updated.shield, profile.battleStartShieldActive) };
        } catch {
          // skip hostile member spread
        }
      }
      for (const st of profile.battleStartStatusesSelf) {
        updated = applyStatusOpSafe(updated, st.statusId, st.stacks, st.duration, events);
      }
    }

    // 3. Relic battle-start charge gain across living party (respecting charge_lock)
    if (profile.battleStartChargeParty > 0) {
      try {
        if (getStatusStacks(updated, STATUS_CHARGE_LOCK) === 0) {
          const safeCharge = clampInt(updated.charge, 0, MAX_FLAT_CHARGE, 0);
          const nextCharge = Math.min(
            clampInt(updated.maxCharge, 0, MAX_FLAT_CHARGE, 0),
            safeCharge + profile.battleStartChargeParty,
          );
          if (nextCharge !== safeCharge) updated = { ...updated, charge: nextCharge };
        }
      } catch {
        // skip hostile member
      }
    }

    // 4. Relic battle-start party heal / active HP drain (clamped >= 1 HP)
    updated = applyUnitHpHealAndDrain(
      updated,
      profile.battleStartHealPartyBp,
      idx === sp.activeIndex ? profile.battleStartDrainActiveBp : 0,
      events,
    );

    if (updated !== member) partyChanged = true;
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
      const enemy = safeSlot(safeEnemies, idx) as CreatureInstance;
      if (!isAliveUnit(enemy)) {
        nextEnemies.push(enemy);
        continue;
      }
      let updatedEnemy =
        profile.battleStartHostilityDelta !== 0
          ? applyEnemyHostilityDelta(enemy, profile.battleStartHostilityDelta, reliefMap, MAX_HOSTILITY_DELTA)
          : enemy;
      for (const st of profile.battleStartStatusesEnemy) {
        updatedEnemy = applyStatusOpSafe(updatedEnemy, st.statusId, st.stacks, st.duration, events);
      }
      if (updatedEnemy !== enemy) enemiesChanged = true;
      nextEnemies.push(updatedEnemy);
    }
    if (enemiesChanged) finalEnemies = nextEnemies;
  }

  const serializedRelief = serializeHostilityReliefByUid(reliefMap, finalEnemies);
  let nextParty: PartyState = sp.party;
  if (partyChanged) {
    try {
      nextParty = { ...sp.party, members: nextMembers };
    } catch {
      nextParty = { activeIndex: sp.activeIndex, maxSize: sp.maxSize, members: nextMembers };
    }
  }
  return {
    party: nextParty,
    enemies: finalEnemies,
    ...(serializedRelief !== undefined ? { hostilityReliefByUid: serializedRelief } : {}),
  };
}

function clampScan(len: number, max: number): number {
  return len <= 0 ? 0 : len > max ? max : len;
}

function safeSlot<T>(arr: readonly T[], index: number): T | undefined {
  try {
    return arr[index];
  } catch {
    return undefined;
  }
}

function safeReadArrayLen(value: unknown): number {
  if (value == null || typeof value !== 'object') return -1;
  try {
    if (!Array.isArray(value)) return -1;
    const rawLen: unknown = value.length;
    return Number.isInteger(rawLen) && (rawLen as number) >= 0 ? (rawLen as number) : -1;
  } catch {
    return -1;
  }
}

function boundedScanLen(value: unknown, max: number): number {
  return clampScan(safeReadArrayLen(value), max);
}

function safeContentList<T>(
  content: ContentPack | undefined,
  key: 'affixes' | 'relics',
): readonly T[] {
  if (!isPlainObj(content)) return EMPTY_ARR;
  try {
    const raw = (content as unknown as Record<string, unknown>)[key];
    return safeReadArrayLen(raw) > 0 ? (raw as readonly T[]) : EMPTY_ARR;
  } catch {
    return EMPTY_ARR;
  }
}

function forEachAffixEffect(
  affixes: readonly unknown[],
  affixLen: number,
  contentAffixes: readonly AffixDef[],
  cb: (affixId: string, effectIdx: number, trig: TriggeredEffect) => void,
): void {
  let i = 0;
  while (i < affixLen) {
    try {
      for (; i < affixLen; i += 1) {
        const affixId: unknown = affixes[i];
        if (typeof affixId !== 'string' || affixId.length === 0) continue;
        const def = findDefById(contentAffixes, MAX_CONTENT_AFFIXES_SCAN, affixId);
        if (def === undefined) continue;
        const effects = def.effects;
        const effLen = boundedScanLen(effects, MAX_EFFECTS_SCAN);
        for (let ei = 0; ei < effLen; ei += 1) {
          const trig = snapshotTriggeredEffect(safeSlot(effects!, ei));
          if (trig !== undefined) cb(affixId, ei, trig);
        }
      }
    } catch {
      if (safeReadArrayLen(affixes) < 0) break;
      i += 1;
    }
  }
}

function applyUnitHpHealAndDrain(
  unit: CreatureInstance,
  healBp: number,
  drainBp: number,
  events: SimEvent[],
  triggeredOnceKeys?: Set<string>,
  healOnceKeys?: readonly string[],
  drainOnceKeys?: readonly string[],
): CreatureInstance {
  let updated = unit;
  const maxHp = safeUnitHp(updated, true);
  const hp = safeUnitHp(updated);
  if (healBp > 0 && maxHp > 0 && hp > 0 && hp < maxHp) {
    const healAmt = Math.min(maxHp - hp, Math.max(1, Math.floor((maxHp * healBp) / BP_UNIT)));
    if (healAmt > 0) {
      const resultingHp = hp + healAmt;
      try {
        const uid: unknown = updated.uid;
        updated = { ...updated, hp: resultingHp };
        if (typeof uid === 'string') {
          safePushEvent(events, {
            type: 'heal_resolved',
            actorUid: uid,
            targetUid: uid,
            amount: healAmt,
            resultingHp,
          });
        }
        markOnceKeysConsumed(healOnceKeys, triggeredOnceKeys);
      } catch {
        // skip hostile spread
      }
    }
  }
  const hpAfter = safeUnitHp(updated);
  if (drainBp > 0 && maxHp > 0 && hpAfter > 1) {
    const nextHp = Math.max(1, hpAfter - Math.max(1, Math.floor((maxHp * drainBp) / BP_UNIT)));
    if (nextHp !== hpAfter) {
      try {
        updated = { ...updated, hp: nextHp };
        markOnceKeysConsumed(drainOnceKeys, triggeredOnceKeys);
      } catch {
        // skip hostile spread
      }
    }
  }
  return updated;
}

function unpackSafeParty(rawParty: unknown): {
  readonly party: PartyState;
  readonly members: readonly CreatureInstance[];
  readonly rawLen: number;
  readonly scanLen: number;
  readonly activeIndex: number;
  readonly maxSize: PartyState['maxSize'];
} {
  let activeIndex = 0;
  let maxSize: PartyState['maxSize'] = 3;
  let rawMembers: unknown;
  let rawLen = -1;
  try {
    if (isPlainObj(rawParty)) {
      const p = rawParty as unknown as PartyState;
      const ai: unknown = p.activeIndex;
      if (Number.isInteger(ai) && (ai as number) >= 0) activeIndex = ai as number;
      const ms: unknown = p.maxSize;
      if (Number.isInteger(ms) && (ms as number) > 0) maxSize = ms as PartyState['maxSize'];
      rawMembers = p.members;
      rawLen = safeReadArrayLen(rawMembers);
    }
  } catch {
    rawLen = -1;
  }
  return {
    party: rawLen >= 0 ? (rawParty as PartyState) : { activeIndex, maxSize, members: [] },
    members: rawLen > 0 ? (rawMembers as readonly CreatureInstance[]) : EMPTY_ARR,
    rawLen,
    scanLen: clampScan(rawLen, MAX_PARTY_SCAN),
    activeIndex,
    maxSize,
  };
}

function sumRelicMaxHpDeltaBp(def: RelicDef): number {
  let sum = 0;
  for (const trig of collectRelicEffects(def)) {
    if (trig.op.op === 'modify_max_hp_bp') sum += clampInt(trig.op.value, -5000, 10000);
  }
  return clampInt(sum, -5000, 10000);
}

function scaleMaxHpByBp(safeMaxHp: number, maxHpDeltaBp: number): number {
  return Math.max(
    1,
    Math.min(MAX_SAFE_UNIT_HP, Math.floor((safeMaxHp * (BP_UNIT + maxHpDeltaBp) + 5000) / BP_UNIT)),
  );
}

function safeSetHas(set: ReadonlySet<string> | undefined, key: string): boolean {
  try {
    return set != null && typeof set.has === 'function' && set.has(key) === true;
  } catch {
    return false;
  }
}

function safeSetAdd(set: Set<string> | undefined, key: string): void {
  try {
    if (set != null && typeof set.add === 'function') set.add(key);
  } catch {
    // ignore hostile set
  }
}

function safePushEvent(events: SimEvent[] | undefined, ev: SimEvent): void {
  try {
    if (events != null && typeof events.push === 'function') events.push(ev);
  } catch {
    // ignore hostile/frozen events array
  }
}

function applyStatusOpSafe(
  unit: CreatureInstance,
  statusId: string,
  stacks: number,
  duration: number,
  events: SimEvent[],
): CreatureInstance {
  try {
    const res = addStatusStacks(unit, statusId, stacks, duration);
    if (res.addedStacks > 0 && res.updatedUnit !== unit) {
      const uid: unknown = res.updatedUnit.uid;
      if (typeof uid === 'string') {
        emitStatusOrWeaknessEvent(events, uid, statusId, res.addedStacks, res.totalStacks);
      }
      return res.updatedUnit;
    }
  } catch {
    // ignore hostile unit/status error
  }
  return unit;
}

function findDefById<T extends { readonly id: string }>(
  list: readonly T[],
  maxScan: number,
  id: string,
): T | undefined {
  const scanLen = boundedScanLen(list, maxScan);
  let i = 0;
  while (i < scanLen) {
    try {
      for (; i < scanLen; i += 1) {
        const item = list[i];
        if (item != null && typeof item === 'object' && item.id === id && !Array.isArray(item)) {
          return item;
        }
      }
    } catch {
      if (safeReadArrayLen(list) < 0) return undefined;
      i += 1;
    }
  }
  return undefined;
}

function snapshotTriggeredEffect(raw: unknown): TriggeredEffect | undefined {
  if (raw == null || typeof raw !== 'object') return undefined;
  try {
    if (Array.isArray(raw)) return undefined;
    const t = raw as TriggeredEffect;
    const hook: unknown = t.hook;
    const rawOp: unknown = t.op;
    if (typeof hook !== 'string' || rawOp == null || typeof rawOp !== 'object' || Array.isArray(rawOp)) {
      return undefined;
    }
    const o = rawOp as Record<string, unknown>;
    const opName = o['op'];
    if (typeof opName !== 'string') return undefined;
    const tgt: 'enemy' | 'self' = o['target'] === 'enemy' ? 'enemy' : 'self';
    const op: AtomicOp =
      opName === 'apply_status'
        ? {
            op: 'apply_status',
            statusId: typeof o['statusId'] === 'string' ? o['statusId'] : '',
            stacks: o['stacks'] as number,
            duration: o['duration'] as number,
            target: tgt,
          }
        : opName === 'apply_weakness'
          ? { op: 'apply_weakness', stacks: o['stacks'] as number, target: tgt }
          : opName === 'add_shield' || opName === 'gain_charge'
            ? { op: opName, amount: o['amount'] as number, target: 'self' }
            : opName === 'modify_hostility'
              ? { op: 'modify_hostility', delta: o['delta'] as number }
              : { op: opName as 'add_damage_bp', value: o['value'] as number };
    const cf: unknown = t.clanFilter;
    const ef: unknown = t.elementFilter;
    const ts: unknown = t.triggerStatusId;
    return {
      hook: hook as TriggeredEffect['hook'],
      op,
      clanFilter: typeof cf === 'string' ? (cf as Clan) : undefined,
      elementFilter: typeof ef === 'string' ? (ef as Element) : undefined,
      oncePerBattle: t.oncePerBattle === true,
      triggerStatusId: typeof ts === 'string' ? ts : undefined,
    };
  } catch {
    return undefined;
  }
}

function collectRelicEffects(def: RelicDef): readonly TriggeredEffect[] {
  const validEffects: TriggeredEffect[] = [];
  try {
    const rawEffects = def.effects;
    const scanLen = boundedScanLen(rawEffects, MAX_EFFECTS_SCAN);
    let i = 0;
    while (i < scanLen) {
      try {
        for (; i < scanLen; i += 1) {
          const snap = snapshotTriggeredEffect(rawEffects[i]);
          if (snap !== undefined) validEffects.push(snap);
        }
      } catch {
        if (safeReadArrayLen(rawEffects) < 0) break;
        i += 1;
      }
    }
  } catch {
    // ignore hostile effects getter
  }
  try {
    const rawDownside = def.downside;
    if (rawDownside !== undefined) {
      const downside = snapshotTriggeredEffect(rawDownside);
      if (downside !== undefined) validEffects.push(downside);
    }
  } catch {
    // ignore hostile downside getter
  }
  return validEffects;
}

function addSafeShield(current: number, delta: number): number {
  return Math.min(MAX_SAFE_UNIT_HP, clampInt(current, 0, MAX_SAFE_UNIT_HP) + clampInt(delta, 0, MAX_FLAT_SHIELD));
}

function matchesTriggerScope(
  trig: TriggeredEffect,
  clan: Clan | undefined,
  element: Element | undefined,
  onceKey?: string,
  triggeredOnceKeys?: ReadonlySet<string>,
): boolean {
  if (trig == null || typeof trig !== 'object') return false;
  try {
    if (trig.clanFilter !== undefined && trig.clanFilter !== clan) return false;
    if (trig.elementFilter !== undefined && trig.elementFilter !== element) return false;
    return !(
      trig.oncePerBattle === true &&
      onceKey !== undefined &&
      triggeredOnceKeys != null &&
      safeSetHas(triggeredOnceKeys, onceKey)
    );
  } catch {
    return false;
  }
}

function collectActiveRelics(
  relics: readonly RelicInstance[] | undefined,
): readonly RelicInstance[] {
  const scanLen = boundedScanLen(relics, 256);
  if (scanLen <= 0) return EMPTY_ARR;
  const arr = relics as readonly unknown[];
  const active: RelicInstance[] = [];
  let i = 0;
  while (i < scanLen) {
    try {
      for (; i < scanLen; i += 1) {
        const raw = arr[i];
        if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) continue;
        const r = raw as RelicInstance;
        if (r.active !== true) continue;
        const id: unknown = r.id;
        if (typeof id !== 'string') continue;
        const charges: unknown = r.charges;
        const maxCharges: unknown = r.maxCharges;
        const triggeredCount: unknown = r.triggeredCount;
        active.push({
          id,
          active: true,
          charges: Number.isFinite(charges) ? (charges as number) : 0,
          maxCharges: maxCharges === null || Number.isFinite(maxCharges) ? (maxCharges as number | null) : null,
          triggeredCount: Number.isFinite(triggeredCount) ? (triggeredCount as number) : 0,
        });
      }
    } catch {
      if (safeReadArrayLen(arr) < 0) break;
      i += 1;
    }
  }
  return active;
}
