import type {
  AffixDef as SimAffixDef,
  AffixStatMod,
  Clan,
  ContentPack,
  DungeonRelicMod,
  EncounterTier,
  FloorEncounterEnemySlot,
  FloorEncounterEntry,
  PactConditionDef,
  RelicCategory as SimRelicCategory,
  RelicDef as SimRelicDef,
  SimSkillEffect,
  SkillCost as SimSkillCost,
  SkillDef as SimSkillDef,
  SkillEffectKind,
  SkillTarget as SimSkillTarget,
  SpeciesDef as SimSpeciesDef,
  TriggeredEffect,
} from '../sim/index';
import { CODEX_DATASET } from './index';
import {
  SANCTUARY_DEFAULT_STARTER_SPECIES_IDS,
  SANCTUARY_DIFFICULTIES,
  SANCTUARY_UNLOCK_RULES,
} from './unlocks';
import type {
  AffixDef as DataAffixDef,
  BondCondition,
  ClanId,
  CodexDataset,
  EncounterDef as DataEncounterDef,
  RelicCategory as DataRelicCategory,
  RelicDef as DataRelicDef,
  RelicModifier,
  SkillCost as DataSkillCost,
  SkillDef as DataSkillDef,
  SkillEffect as DataSkillEffect,
  SkillTarget as DataSkillTarget,
  SpeciesDef as DataSpeciesDef,
  SpeciesRole,
  StatusId,
} from './types';

export const CONTENT_PACK_VERSION = 1;

const FNV1A_OFFSET_BASIS = 0x811c9dc5;
const FNV1A_PRIME = 0x01000193;
const BP_SCALE = 10000;
const DEFAULT_STATUS_DURATION = 3;
// Base non-boss evade HP cost (10%) used to project evade_cost_delta into relative integer bp (10000 = 100%).
const BASE_EVADE_COST_RATIO = 0.1;
// Converts flat attack/strip skill power (4..41; standard zero-cost attack 12..15)
// into src/sim integer ATK percentage (100 = 1.0x ATK, so 12 -> 96%, 15 -> 120%, 26 -> 208%).
const SKILL_ATTACK_PCT_PER_FLAT = 8;

// Fallback HP basis-point scale for synthetic negative start_shield modifiers.
const FALLBACK_SHIELD_DRAIN_BP_PER_PT = 100;
const AFFIX_REF_SPD = 12;
const AFFIX_GUARD_SHIELD = 6;
const AFFIX_BOND_PACT_BP = 500;

const CLAN_TITLE_ZH: Readonly<Record<ClanId, string>> = {
  corrode: '蚀渊',
  seal: '刻印',
  echo: '幽鸣',
  ember: '残薪',
};

const ROLE_TITLE_ZH: Readonly<Record<SpeciesRole, string>> = {
  tank: '承伤',
  striker: '强攻',
  breaker: '破盾',
  debuff: '减益',
  controller: '控场',
  support: '辅助',
  skirmisher: '游击',
  bruiser: '缠斗',
};

const CLAN_SET: ReadonlySet<string> = new Set<Clan>(['corrode', 'seal', 'echo', 'ember']);
const MAX_ENCOUNTER_WEIGHT = 1_000_000;
const ARRAY_INDEX_KEY_RE = /^(?:0|[1-9]\d*)$/;

function isRecord<T>(value: T): value is NonNullable<T> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function collectDenseRecords<T>(arr: readonly T[] | undefined): T[] {
  if (!Array.isArray(arr)) {
    return [];
  }
  const result: T[] = [];
  const keys = Object.keys(arr);
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]!;
    if (!ARRAY_INDEX_KEY_RE.test(key)) {
      continue;
    }
    const idx = Number(key);
    if (idx >= arr.length) {
      continue;
    }
    const item = arr[idx];
    if (isRecord(item)) {
      result.push(item);
    }
  }
  return result;
}

function collectDenseStrings(arr: readonly string[] | undefined): string[] {
  if (!Array.isArray(arr)) {
    return [];
  }
  const result: string[] = [];
  const keys = Object.keys(arr);
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]!;
    if (!ARRAY_INDEX_KEY_RE.test(key)) {
      continue;
    }
    const idx = Number(key);
    if (idx >= arr.length) {
      continue;
    }
    const item = arr[idx];
    if (typeof item === 'string') {
      result.push(item);
    }
  }
  return result;
}

function toInt(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  const rounded = Math.round(value);
  if (Object.is(rounded, -0)) {
    return 0;
  }
  return Math.max(-Number.MAX_SAFE_INTEGER, Math.min(Number.MAX_SAFE_INTEGER, rounded));
}

function toSaturatedInt(value: number): number {
  if (Number.isNaN(value)) {
    return 0;
  }
  if (!Number.isFinite(value)) {
    return value > 0 ? Number.MAX_SAFE_INTEGER : -Number.MAX_SAFE_INTEGER;
  }
  return toInt(value);
}

function scaleToInt(value: number, scale: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(scale)) {
    return 0;
  }
  return toSaturatedInt(value * scale);
}

function toBp(fraction: number): number {
  return scaleToInt(fraction, BP_SCALE);
}

/**
 * Deterministic positive uint32 FNV-1a hash of a species ID for procedural visuals.
 */
export function computeVisualSeed(speciesId: string): number {
  const safeId = typeof speciesId === 'string' ? speciesId : '';
  let hash = FNV1A_OFFSET_BASIS;
  for (let i = 0; i < safeId.length; i += 1) {
    hash ^= safeId.charCodeAt(i);
    hash = Math.imul(hash, FNV1A_PRIME) >>> 0;
  }
  return hash === 0 ? 1 : hash;
}

function mapBondCondition(condition: BondCondition): PactConditionDef {
  switch (condition.type) {
    case 'shield_broken':
      return { kind: 'shield_broken' };
    case 'min_weakness':
      return { kind: 'min_weakness', value: Math.max(1, toInt(condition.stacks)) };
    case 'element_counter_hit':
      return { kind: 'advantage_hits', value: 1 };
    case 'hp_below_pct':
      // Both data & live v1 PactConditionDef use integer percent 1..99 (50 = strictly below 50% HP).
      return { kind: 'hp_below_pct', value: Math.max(1, Math.min(99, toInt(condition.pct))) };
    default: {
      const _exhaustive: never = condition;
      void _exhaustive;
      return { kind: 'shield_broken' };
    }
  }
}

function mapSpecies(species: DataSpeciesDef): SimSpeciesDef {
  const safeClan =
    typeof species.clan === 'string' && Object.prototype.hasOwnProperty.call(CLAN_TITLE_ZH, species.clan)
      ? species.clan
      : undefined;
  const safeRole =
    typeof species.role === 'string' && Object.prototype.hasOwnProperty.call(ROLE_TITLE_ZH, species.role)
      ? species.role
      : undefined;
  const safeElement = typeof species.element === 'string' ? species.element : '';
  const clanLabel = safeClan !== undefined ? CLAN_TITLE_ZH[safeClan] : '';
  const roleLabel = safeRole !== undefined ? ROLE_TITLE_ZH[safeRole] : '';
  const title = `${clanLabel}·${roleLabel}`;
  const playstyleTip = typeof species.playstyleTip === 'string' ? species.playstyleTip.trim() : '';
  const safeLore = typeof species.lore === 'string' ? species.lore : '';
  const baseLore =
    playstyleTip.length > 0 ? `${safeLore} 【玩法说明】${playstyleTip}` : safeLore;
  const safeWeaknessNote = typeof species.weaknessNote === 'string' ? species.weaknessNote : '';
  const description =
    safeWeaknessNote.trim().length > 0
      ? `${baseLore}（弱点：${safeWeaknessNote}）`
      : baseLore;

  const startingShield =
    species.startingShield !== undefined && Number.isFinite(species.startingShield)
      ? toInt(species.startingShield)
      : 0;
  const safeStats = isRecord(species.stats)
    ? species.stats
    : { hp: 1, atk: 1, def: 0, spd: 1 };
  const safeId = typeof species.id === 'string' ? species.id : '';
  const clanToken = typeof species.clan === 'string' ? species.clan : '';
  const roleToken = typeof species.role === 'string' ? species.role : '';

  const mapped: SimSpeciesDef = {
    id: safeId,
    name: typeof species.name === 'string' ? species.name : '',
    title,
    description,
    element: species.element,
    clan: species.clan,
    rarity: species.rarity,
    preferredRow: species.preferredRow,
    baseStats: {
      maxHp: Math.max(1, toInt(safeStats.hp)),
      atk: Math.max(1, toInt(safeStats.atk)),
      def: Math.max(0, toInt(safeStats.def)),
      spd: Math.max(1, toInt(safeStats.spd)),
    },
    ...(startingShield > 0 ? { startingShield } : {}),
    basePactBp: Math.max(0, toBp(species.baseBondRate)),
    skillIds: collectDenseStrings(species.skillIds),
    baseHostility: Math.max(0, toInt(species.baseHostility)),
    visualSeed: computeVisualSeed(safeId),
    silhouetteId: `${clanToken}_${roleToken}`,
    accentToken: `clan_${clanToken}_${safeElement}`,
    ...(isRecord(species.bondCondition)
      ? { bondCondition: mapBondCondition(species.bondCondition) }
      : {}),
  };

  return mapped;
}

function mapSkillTarget(target: DataSkillTarget): SimSkillTarget {
  switch (target) {
    case 'enemy_single':
    case 'enemy_front':
    case 'enemy_back':
      return 'enemy_active';
    case 'enemy_all':
      return 'enemy_all';
    case 'self':
      return 'self';
    case 'ally_all':
      return 'ally_all';
    default: {
      const _exhaustive: never = target;
      void _exhaustive;
      return 'enemy_active';
    }
  }
}

function mapSkillCost(cost: DataSkillCost | undefined): SimSkillCost {
  if (!isRecord(cost)) {
    return { type: 'none', amount: 0 };
  }
  switch (cost.type) {
    case 'none':
      return { type: 'none', amount: 0 };
    case 'charge':
      return { type: 'charge', amount: Math.max(0, toInt(cost.value)) };
    case 'cooldown':
      return { type: 'cooldown', amount: Math.max(0, toInt(cost.value)) };
    case 'hp_pct':
      return { type: 'hp_pct', amount: Math.max(0, toBp(cost.value)) };
    case 'stacks':
      return {
        type: 'stacks',
        amount: Math.max(0, toInt(cost.value)),
        statusId: cost.statusId,
        from: cost.from,
      };
    default: {
      const _exhaustive: never = cost;
      void _exhaustive;
      return { type: 'none', amount: 0 };
    }
  }
}

function mapSkillEffects(
  effects: readonly DataSkillEffect[],
  alreadyDense = false,
): readonly SimSkillEffect[] {
  const mapped: SimSkillEffect[] = [];
  const safeEffects = alreadyDense ? effects : collectDenseRecords(effects);
  for (const eff of safeEffects) {
    switch (eff.kind) {
      case 'damage': {
        const effHits =
          eff.hits !== undefined && Number.isFinite(eff.hits) && eff.hits > 1
            ? Math.max(1, toInt(eff.hits))
            : 1;
        mapped.push({
          kind: 'damage',
          power: Math.max(1, toInt(eff.power ?? 0)),
          ...(effHits > 1 ? { hits: effHits } : {}),
          ...(eff.pierceShield === true ? { pierceShield: true } : {}),
          ...(eff.echoRatio !== undefined && Number.isFinite(eff.echoRatio) && eff.echoRatio > 0
            ? { echoRatioBp: toBp(eff.echoRatio) }
            : {}),
        });
        break;
      }
      case 'shield':
        mapped.push({
          kind: 'shield',
          power: Math.max(0, toInt(eff.power ?? 0)),
        });
        break;
      case 'heal':
        mapped.push({
          kind: 'heal',
          power: Math.max(0, toInt(eff.power ?? 0)),
        });
        break;
      case 'apply_status':
        if (isRecord(eff.status)) {
          mapped.push({
            kind: 'apply_status',
            statusId: eff.status.statusId,
            stacks: Math.max(0, toInt(eff.status.stacks)),
            target: eff.status.target,
          });
        }
        break;
      case 'detonate_status':
        if (isRecord(eff.detonate)) {
          mapped.push({
            kind: 'detonate_status',
            statusId: eff.detonate.statusId,
            from: eff.detonate.from,
            consumeAll: eff.detonate.consumeAll,
            powerPerStack: Math.max(1, toInt(eff.detonate.powerPerStack)),
            ...(eff.detonate.bonusEffect !== undefined
              ? { bonusEffect: eff.detonate.bonusEffect }
              : {}),
          });
        }
        break;
      case 'gain_charge':
        mapped.push({
          kind: 'gain_charge',
          amount: Math.max(1, toInt(eff.chargeGain ?? 1)),
        });
        break;
      case 'strip_shield':
        mapped.push({
          kind: 'strip_shield',
          ...(eff.power !== undefined ? { power: Math.max(0, toInt(eff.power)) } : {}),
        });
        break;
      case 'calm_hostility':
        mapped.push({
          kind: 'calm_hostility',
          delta: toInt(eff.hostilityDelta ?? 0),
        });
        break;
      default: {
        const _exhaustive: never = eff.kind;
        void _exhaustive;
        break;
      }
    }
  }
  return mapped;
}

function mapSkill(skill: DataSkillDef): SimSkillDef {
  let stripShieldPower = 0;
  let damagePower = 0;
  let shieldPower = 0;
  let healPower = 0;
  let detonateDamagePower = 0;
  let detonateShieldPower = 0;
  let chargeGainPower = 0;
  let hasCalmHostility = false;

  let weaknessStacks = 0;
  let primaryStatusId: StatusId | undefined;
  let primaryStatusStacks = 0;

  const finiteNonNeg = (value: number | undefined): number =>
    value !== undefined && Number.isFinite(value) && value > 0 ? value : 0;

  const rawEffects = collectDenseRecords(skill.effects);

  for (const eff of rawEffects) {
    switch (eff.kind) {
      case 'strip_shield':
        stripShieldPower += finiteNonNeg(eff.power);
        break;
      case 'damage': {
        const effHits =
          eff.hits !== undefined && Number.isFinite(eff.hits) && eff.hits > 1
            ? Math.max(1, toInt(eff.hits))
            : 1;
        damagePower += finiteNonNeg(eff.power) * effHits;
        break;
      }
      case 'shield':
        shieldPower += finiteNonNeg(eff.power);
        break;
      case 'heal':
        healPower += finiteNonNeg(eff.power);
        break;
      case 'apply_status': {
        if (isRecord(eff.status)) {
          const stacks = Math.max(0, toInt(eff.status.stacks));
          if (eff.status.statusId === 'weakness') {
            weaknessStacks = toSaturatedInt(weaknessStacks + stacks);
          } else if (primaryStatusId === undefined) {
            primaryStatusId = eff.status.statusId;
            primaryStatusStacks = stacks;
          } else if (primaryStatusId === eff.status.statusId) {
            primaryStatusStacks = toSaturatedInt(primaryStatusStacks + stacks);
          } else if (eff.status.statusId === 'charge_lock') {
            // R34 [P1-4]: Always preserve signature hard control (`charge_lock`) in
            // SimSkillDef.statusId regardless of effect order (e.g. seal_shatter_mark,
            // echo_reverberate, echo_halt where clan status precedes charge_lock).
            primaryStatusId = 'charge_lock';
            primaryStatusStacks = stacks;
          } else if (
            CLAN_SET.has(eff.status.statusId) &&
            !CLAN_SET.has(primaryStatusId) &&
            primaryStatusId !== 'charge_lock'
          ) {
            // Prioritize clan core resource/status (e.g. ember_furnace's ember:3 over vulnerable:2)
            // without overwriting signature hard control (seal_shackle's charge_lock:1).
            primaryStatusId = eff.status.statusId;
            primaryStatusStacks = stacks;
          }
        }
        break;
      }
      case 'detonate_status': {
        if (isRecord(eff.detonate)) {
          const baselineStacks =
            isRecord(skill.cost) &&
            skill.cost.type === 'stacks' &&
            skill.cost.statusId === eff.detonate.statusId
              ? Math.max(1, toInt(skill.cost.value))
              : 2;
          const totalDetonatePower = finiteNonNeg(eff.detonate.powerPerStack) * baselineStacks;
          if (eff.detonate.bonusEffect === 'shield') {
            detonateShieldPower += totalDetonatePower;
          } else {
            detonateDamagePower += totalDetonatePower;
            if (eff.detonate.bonusEffect === 'weakness') {
              weaknessStacks = toSaturatedInt(
                weaknessStacks + Math.max(1, Math.min(3, baselineStacks)),
              );
            }
          }
        }
        break;
      }
      case 'gain_charge':
        chargeGainPower +=
          eff.chargeGain !== undefined && Number.isFinite(eff.chargeGain) && eff.chargeGain > 0
            ? eff.chargeGain
            : 1;
        break;
      case 'calm_hostility':
        hasCalmHostility = true;
        break;
      default: {
        const _exhaustive: never = eff.kind;
        void _exhaustive;
        break;
      }
    }
  }

  const firstEffectKind = rawEffects.find((eff) => isRecord(eff))?.kind;
  let effect: SkillEffectKind;
  let power: number;

  const rawDamageTotal = damagePower + detonateDamagePower;
  const scaledDamagePower = Number.isFinite(rawDamageTotal)
    ? scaleToInt(rawDamageTotal, SKILL_ATTACK_PCT_PER_FLAT)
    : Number.MAX_SAFE_INTEGER;
  const rawStripTotal = Math.max(stripShieldPower, rawDamageTotal);
  const scaledStripPower = Number.isFinite(rawStripTotal)
    ? scaleToInt(rawStripTotal, SKILL_ATTACK_PCT_PER_FLAT)
    : Number.MAX_SAFE_INTEGER;

  if (firstEffectKind === 'strip_shield' && stripShieldPower > 0) {
    effect = 'strip_shield';
    power = Math.max(1, scaledStripPower);
  } else if (rawDamageTotal > 0) {
    effect = 'damage';
    power = Math.max(1, scaledDamagePower);
  } else if (shieldPower + detonateShieldPower > 0) {
    effect = 'shield';
    power = Math.max(0, toSaturatedInt(shieldPower + detonateShieldPower));
  } else if (healPower > 0 && (skill.target === 'self' || skill.target === 'ally_all')) {
    effect = 'heal';
    power = Math.max(0, toSaturatedInt(healPower));
  } else if (weaknessStacks > 0) {
    effect = 'apply_weakness';
    power = 0;
  } else if (primaryStatusId !== undefined) {
    effect = 'apply_status';
    power = 0;
  } else if (healPower > 0) {
    effect = 'heal';
    power = Math.max(0, toSaturatedInt(healPower));
  } else if (chargeGainPower > 0) {
    effect = 'buff_atk';
    power = Math.max(1, toSaturatedInt(chargeGainPower));
  } else if (hasCalmHostility) {
    effect = 'apply_weakness';
    power = 0;
  } else {
    effect = 'apply_status';
    power = 0;
  }

  const rowTarget: 'front' | 'back' | undefined =
    skill.target === 'enemy_front'
      ? 'front'
      : skill.target === 'enemy_back'
        ? 'back'
        : undefined;
  const flatAttackPower =
    effect === 'strip_shield'
      ? Math.max(1, toSaturatedInt(rawStripTotal))
      : effect === 'damage'
        ? Math.max(1, toSaturatedInt(rawDamageTotal))
        : undefined;
  const mappedEffects = mapSkillEffects(rawEffects, true);
  const mappedChargeGain =
    skill.chargeGain !== undefined && Number.isFinite(skill.chargeGain)
      ? toInt(skill.chargeGain)
      : 0;

  return {
    id: skill.id,
    name: skill.name,
    description: skill.description,
    element: skill.element,
    ...(skill.clan !== 'universal' ? { clan: skill.clan } : {}),
    trigger: skill.trigger,
    target: mapSkillTarget(skill.target),
    ...(rowTarget !== undefined ? { rowTarget } : {}),
    effect,
    power,
    ...(flatAttackPower !== undefined ? { basePower: flatAttackPower } : {}),
    ...(mappedChargeGain > 0
      ? { chargeGain: mappedChargeGain }
      : skill.trigger === 'active' && (!isRecord(skill.cost) || skill.cost.type === 'none')
        ? { chargeGain: 0 }
        : {}),
    cost: mapSkillCost(skill.cost),
    ...(weaknessStacks > 0 ? { weaknessStacks } : {}),
    ...(primaryStatusId !== undefined && primaryStatusStacks > 0
      ? { statusId: primaryStatusId, statusStacks: primaryStatusStacks }
      : {}),
    ...(mappedEffects.length > 0 ? { effects: mappedEffects } : {}),
  };
}

function mapRelicCategory(category: DataRelicCategory): SimRelicCategory {
  switch (category) {
    case 'bond':
      return 'pact';
    case 'combat':
      return 'combat';
    case 'dungeon':
      return 'dungeon';
    default: {
      const _exhaustive: never = category;
      void _exhaustive;
      return 'combat';
    }
  }
}

function mapRelicModifierToEffect(mod: RelicModifier | undefined): TriggeredEffect {
  if (!isRecord(mod)) {
    return {
      hook: 'on_battle_start',
      op: { op: 'add_shield', amount: 0, target: 'ally_active' },
    };
  }
  const finiteVal = Number.isFinite(mod.value) ? mod.value : 0;
  const multVal = Number.isFinite(mod.value) ? mod.value : 1;
  const scope = {
    ...(mod.clan !== undefined ? { clanFilter: mod.clan } : {}),
    ...(mod.element !== undefined ? { elementFilter: mod.element } : {}),
  };

  switch (mod.type) {
    case 'damage_mult':
      return {
        hook: 'on_hit',
        ...scope,
        op: { op: 'add_damage_bp', value: toBp(multVal - 1) },
      };
    case 'incoming_damage_mult':
      // Positive reduce_damage_taken_bp reduces incoming damage; negative increases incoming damage.
      return {
        hook: 'on_damaged',
        ...scope,
        op: { op: 'reduce_damage_taken_bp', value: toBp(1 - multVal) },
      };
    case 'clan_status_bonus': {
      const statusId: StatusId = mod.statusId ?? mod.clan ?? 'corrode';
      if (finiteVal < 0) {
        return {
          hook: 'on_hit',
          ...scope,
          op: {
            op: 'apply_weakness',
            stacks: Math.max(1, toInt(Math.abs(finiteVal))),
            target: 'self',
          },
        };
      }
      const stacks = finiteVal > 0 ? Math.max(1, toInt(finiteVal)) : 0;
      if (statusId === 'weakness') {
        return {
          hook: 'on_hit',
          ...scope,
          triggerStatusId: 'weakness',
          op: { op: 'apply_weakness', stacks, target: 'enemy' },
        };
      }
      return {
        hook: 'on_hit',
        ...scope,
        triggerStatusId: statusId,
        op: {
          op: 'apply_status',
          statusId,
          stacks,
          duration: DEFAULT_STATUS_DURATION,
          target: statusId === 'ember' ? 'self' : 'enemy',
        },
      };
    }
    case 'bond_rate_bonus':
      return {
        hook: 'on_pact_calc',
        op: { op: 'modify_pact_bp', value: toBp(finiteVal) },
      };
    case 'hostility_delta':
      return {
        hook: 'on_battle_start',
        op: { op: 'modify_hostility', delta: toInt(finiteVal) },
      };
    case 'start_shield':
      if (finiteVal >= 0) {
        return {
          hook: 'on_battle_start',
          op: { op: 'add_shield', amount: toInt(finiteVal), target: 'ally_active' },
        };
      }
      return {
        hook: 'on_battle_start',
        op: {
          op: 'drain_hp_bp',
          value: Math.max(100, scaleToInt(Math.abs(finiteVal), FALLBACK_SHIELD_DRAIN_BP_PER_PT)),
          target: 'self',
        },
      };
    case 'start_charge':
      if (finiteVal >= 0) {
        return {
          hook: 'on_battle_start',
          op: { op: 'gain_charge', amount: toInt(finiteVal), target: 'self' },
        };
      }
      return {
        hook: 'on_battle_start',
        op: {
          op: 'apply_status',
          statusId: 'charge_lock',
          stacks: Math.max(1, toInt(Math.abs(finiteVal))),
          duration: 1,
          target: 'self',
        },
      };
    case 'max_hp_mult':
      // v1.3 lossless max-HP modifier applied once upon relic pickup (never per-battle HP drain/heal).
      return {
        hook: 'on_floor_enter',
        op: { op: 'modify_max_hp_bp', value: toBp(multVal - 1) },
      };
    case 'heal_between_floors':
      if (finiteVal >= 0) {
        return {
          hook: 'on_floor_enter',
          op: { op: 'heal_hp_bp', value: toBp(finiteVal), target: 'party' },
        };
      }
      return {
        hook: 'on_floor_enter',
        op: { op: 'drain_hp_bp', value: toBp(Math.abs(finiteVal)), target: 'self' },
      };
    case 'evade_cost_delta':
      // v1.3 lossless flee/evade cost scaling relative to the 10% base evade cost (clamped to [-10000, 10000] bp).
      return {
        hook: 'on_floor_enter',
        op: {
          op: 'modify_evade_cost_bp',
          value: Math.max(
            -BP_SCALE,
            Math.min(BP_SCALE, scaleToInt(finiteVal, BP_SCALE / BASE_EVADE_COST_RATIO)),
          ),
        },
      };
    case 'echo_ratio_bonus':
      // Multiplies EOT and switch-out dischargePendingEcho damage by (1 + mod.value) scoped to clanFilter.
      return {
        hook: 'on_turn_end',
        ...scope,
        op: { op: 'add_damage_bp', value: toBp(finiteVal) },
      };
    case 'self_hp_cost_mult':
      // v1.3 lossless multiplier delta on hp_pct skill self-HP costs (e.g. 0.45 -> -5500 bp = 0.45x cost).
      return {
        hook: 'on_hit',
        ...scope,
        op: { op: 'modify_self_hp_cost_bp', value: toBp(multVal - 1) },
      };
    case 'weakness_on_break':
      if (finiteVal >= 0) {
        const stacks = finiteVal > 0 ? Math.max(1, toInt(finiteVal)) : 0;
        return {
          hook: 'on_break',
          ...scope,
          op: { op: 'apply_weakness', stacks, target: 'enemy' },
        };
      }
      return {
        hook: 'on_break',
        ...scope,
        op: {
          op: 'apply_weakness',
          stacks: Math.max(1, toInt(Math.abs(finiteVal))),
          target: 'self',
        },
      };
    default: {
      const _exhaustive: never = mod.type;
      void _exhaustive;
      return {
        hook: 'on_battle_start',
        op: { op: 'add_shield', amount: 0, target: 'ally_active' },
      };
    }
  }
}

function buildDungeonRelicMod(relic: DataRelicDef): DungeonRelicMod | undefined {
  let visionRadiusDelta = 0;
  let floorHostilityDelta = 0;

  for (const mod of [relic.benefit, relic.drawback]) {
    if (!isRecord(mod) || !Number.isFinite(mod.value)) {
      continue;
    }
    if (mod.type === 'evade_cost_delta') {
      if (mod.value <= -0.09) {
        visionRadiusDelta += 2;
      } else if (mod.value < 0) {
        visionRadiusDelta += 1;
      } else if (mod.value > 0) {
        visionRadiusDelta -= 1;
      }
    } else if (mod.type === 'hostility_delta') {
      floorHostilityDelta = toSaturatedInt(floorHostilityDelta + toInt(mod.value));
    }
  }

  if (visionRadiusDelta === 0 && floorHostilityDelta === 0) {
    return undefined;
  }

  return {
    ...(visionRadiusDelta !== 0 ? { visionRadiusDelta } : {}),
    ...(floorHostilityDelta !== 0 ? { floorHostilityDelta } : {}),
  };
}

function mapRelic(relic: DataRelicDef): SimRelicDef {
  const dungeonMod = buildDungeonRelicMod(relic);
  const primaryEffect: TriggeredEffect = mapRelicModifierToEffect(relic.benefit);
  const downsideEffect: TriggeredEffect = mapRelicModifierToEffect(relic.drawback);

  return {
    id: relic.id,
    name: relic.name,
    description: relic.lore,
    category: mapRelicCategory(relic.category),
    rarity: relic.rarity,
    synergyTags: collectDenseStrings(relic.synergyTags),
    upsideSummary: relic.benefitText,
    downsideSummary: relic.drawbackText,
    effects: [primaryEffect],
    ...(dungeonMod !== undefined ? { dungeonMod } : {}),
    downside: downsideEffect,
  };
}

function isClan(value: string | undefined): value is Clan {
  return value !== undefined && CLAN_SET.has(value);
}

function mapAffix(affix: DataAffixDef): SimAffixDef {
  // v1.3 lossless split: exact flat stat deltas (hpFlat/atkFlat/defFlat/spdFlat) + exact percentage bp (maxHpBp/atkBp/defBp).
  const statMods = isRecord(affix.statMods) ? affix.statMods : {};
  const statPctMods = isRecord(affix.statPctMods) ? affix.statPctMods : undefined;
  const hpFlat = toInt(statMods.hp ?? 0);
  const atkFlat = toInt(statMods.atk ?? 0);
  const defFlat = toInt(statMods.def ?? 0);
  const maxHpBp = toBp(statPctMods?.hp ?? 0);
  const atkBp = toBp(statPctMods?.atk ?? 0);
  const defBp = toBp(statPctMods?.def ?? 0);
  const spdBase = Number.isFinite(statMods.spd) ? (statMods.spd ?? 0) : 0;
  const spdPct = Number.isFinite(statPctMods?.spd) ? (statPctMods?.spd ?? 0) : 0;
  const spdFlat = toSaturatedInt(spdBase + spdPct * AFFIX_REF_SPD);
  const pactBonusBp = affix.bonusTag === 'bond' ? AFFIX_BOND_PACT_BP : 0;

  const statMod: AffixStatMod = {
    ...(hpFlat !== 0 ? { hpFlat } : {}),
    ...(atkFlat !== 0 ? { atkFlat } : {}),
    ...(defFlat !== 0 ? { defFlat } : {}),
    ...(maxHpBp !== 0 ? { maxHpBp } : {}),
    ...(atkBp !== 0 ? { atkBp } : {}),
    ...(defBp !== 0 ? { defBp } : {}),
    ...(spdFlat !== 0 ? { spdFlat } : {}),
    ...(pactBonusBp !== 0 ? { pactBonusBp } : {}),
  };
  const hasStatMod = Object.keys(statMod).length > 0;

  const effects: TriggeredEffect[] = [];
  if (affix.bonusTag === 'guard') {
    effects.push({
      hook: 'on_battle_start',
      op: { op: 'add_shield', amount: AFFIX_GUARD_SHIELD, target: 'self' },
    });
  }
  if (affix.bonusStatus !== undefined) {
    if (affix.bonusStatus === 'weakness') {
      effects.push({
        hook: 'on_hit',
        oncePerBattle: true,
        triggerStatusId: 'weakness',
        op: { op: 'apply_weakness', stacks: 1, target: 'enemy' },
      });
    } else {
      effects.push({
        hook: 'on_hit',
        oncePerBattle: true,
        triggerStatusId: affix.bonusStatus,
        op: {
          op: 'apply_status',
          statusId: affix.bonusStatus,
          stacks: 1,
          duration: DEFAULT_STATUS_DURATION,
          target: affix.bonusStatus === 'ember' ? 'self' : 'enemy',
        },
      });
    }
  }

  const clanAffinity: Clan | undefined = isClan(affix.bonusTag)
    ? affix.bonusTag
    : isClan(affix.bonusStatus)
      ? affix.bonusStatus
      : undefined;

  return {
    id: affix.id,
    name: affix.name,
    description: affix.description,
    rarity: affix.rarity,
    ...(clanAffinity !== undefined ? { clanAffinity } : {}),
    ...(hasStatMod ? { statMod } : {}),
    ...(effects.length > 0 ? { effects } : {}),
  };
}

function mapEncounterTier(kind: DataEncounterDef['kind']): EncounterTier {
  switch (kind) {
    case 'normal':
      return 'common';
    case 'elite':
      return 'elite';
    case 'boss':
      return 'boss';
    default: {
      const _exhaustive: never = kind;
      void _exhaustive;
      return 'common';
    }
  }
}

interface MutableEncounterEntry {
  readonly floorMin: number;
  readonly floorMax: number;
  readonly speciesId: string;
  readonly tier: EncounterTier;
  partnerSpeciesId?: string;
  encounterId?: string;
  enemySlots?: readonly FloorEncounterEnemySlot[];
  allowEvade?: false;
  weight: number;
}

function mapEncounterEnemySlots(
  enemies: readonly DataEncounterDef['enemies'][number][],
  alreadyDense = false,
): readonly FloorEncounterEnemySlot[] {
  const safeEnemies = alreadyDense ? enemies : collectDenseRecords(enemies);
  const slots: FloorEncounterEnemySlot[] = [];
  for (const slot of safeEnemies) {
    if (typeof slot.speciesId !== 'string') {
      continue;
    }
    const speciesId = slot.speciesId.trim();
    if (speciesId.length === 0) {
      continue;
    }
    const extraShield =
      slot.extraShield !== undefined && Number.isFinite(slot.extraShield)
        ? toInt(slot.extraShield)
        : 0;
    slots.push({
      speciesId,
      row: slot.row,
      levelScaleBp: Math.max(1, toBp(slot.levelScale)),
      ...(extraShield > 0 ? { extraShield } : {}),
    });
  }
  return slots;
}

function isHighTierLeadRarity(rarity: DataSpeciesDef['rarity'] | undefined): boolean {
  return rarity === 'rare' || rarity === 'boss';
}

function selectEncounterSlotsForTier(
  enc: DataEncounterDef,
  rarityById: ReadonlyMap<string, DataSpeciesDef['rarity']>,
  denseEnemies?: readonly DataEncounterDef['enemies'][number][],
): readonly DataEncounterDef['enemies'][number][] {
  const safeEnemies = denseEnemies ?? collectDenseRecords(enc.enemies);
  const validEnemies: DataEncounterDef['enemies'][number][] = [];
  for (const slot of safeEnemies) {
    if (typeof slot.speciesId === 'string' && slot.speciesId.trim().length > 0) {
      validEnemies.push(slot);
    }
  }
  if (enc.kind === 'normal' || validEnemies.length <= 1) {
    return validEnemies;
  }
  if (enc.kind === 'boss') {
    const highTierLeads = validEnemies.filter((slot) =>
      isHighTierLeadRarity(rarityById.get(slot.speciesId.trim())),
    );
    if (highTierLeads.length > 0) {
      return highTierLeads;
    }
    const first = validEnemies[0];
    return first !== undefined ? [first] : [];
  }
  // enc.kind === 'elite': keep primary lead (index 0) and any rare/boss co-guardians; exclude common/uncommon sidekicks
  return validEnemies.filter(
    (slot, index) => index === 0 || isHighTierLeadRarity(rarityById.get(slot.speciesId.trim())),
  );
}

function mapEncounters(
  encounters: readonly DataEncounterDef[],
  species: readonly DataSpeciesDef[],
): readonly FloorEncounterEntry[] {
  const rarityById = new Map<string, DataSpeciesDef['rarity']>();
  for (const sp of species) {
    try {
      if (isRecord(sp) && typeof sp.id === 'string' && sp.id.length > 0 && !rarityById.has(sp.id)) {
        rarityById.set(sp.id, sp.rarity);
      }
    } catch {
      // Skip hostile throwing species entry without wiping encounter rarity lookup
    }
  }
  const deduped = new Map<string, MutableEncounterEntry>();
  const authoredWeightById = new Map<string, number>();

  for (const enc of encounters) {
    let floorMin: number;
    let floorMax: number;
    let tier: EncounterTier;
    let weight: number;
    let authoredSlots: readonly FloorEncounterEnemySlot[];
    let encounterId: string;
    let disallowEvade: boolean;
    let validEnemyIds: readonly string[];
    let selectedSpeciesIds: readonly string[];
    try {
      if (!isRecord(enc) || !Number.isFinite(enc.weight) || enc.weight <= 0) {
        continue;
      }
      floorMin = Math.max(1, toInt(enc.floorMin));
      floorMax = Math.max(floorMin, toInt(enc.floorMax));
      tier = mapEncounterTier(enc.kind);
      weight = Math.max(1, Math.min(MAX_ENCOUNTER_WEIGHT, toInt(enc.weight)));
      const denseEnemies = collectDenseRecords(enc.enemies);
      authoredSlots = mapEncounterEnemySlots(denseEnemies, true);
      encounterId = typeof enc.id === 'string' ? enc.id.trim() : '';
      disallowEvade = enc.allowEvade === false;
      validEnemyIds = denseEnemies
        .filter((other) => typeof other.speciesId === 'string')
        .map((other) => other.speciesId.trim())
        .filter((otherId) => otherId.length > 0);
      const selected: string[] = [];
      for (const slot of selectEncounterSlotsForTier(enc, rarityById, denseEnemies)) {
        if (!isRecord(slot) || typeof slot.speciesId !== 'string') {
          continue;
        }
        const speciesId = slot.speciesId.trim();
        if (speciesId.length > 0) {
          selected.push(speciesId);
        }
      }
      selectedSpeciesIds = selected;
    } catch {
      // Skip hostile throwing encounter entry atomically without wiping valid sibling encounters
      continue;
    }

    if (encounterId.length > 0 && !authoredWeightById.has(encounterId)) {
      authoredWeightById.set(encounterId, weight);
    }

    for (const speciesId of selectedSpeciesIds) {
      const companion = validEnemyIds.find((otherId) => otherId !== speciesId);
      const key = `${String(floorMin)}|${String(floorMax)}|${speciesId}|${tier}`;
      const existing = deduped.get(key);
      if (existing !== undefined) {
        // R12 P0-1 + Balance-Q1c P1-2 + Q5 P2-2 + Q6 P1-2: Only merge when both share the exact same non-empty
        // encounterId (anonymous empty-ID encounters stay unmergeable, preventing dead branches & partner bleed).
        const sameOwner = existing.encounterId !== undefined && existing.encounterId === encounterId;
        if (sameOwner) {
          existing.weight += weight;
          if (disallowEvade) {
            existing.allowEvade = false;
          }
          if (existing.partnerSpeciesId === undefined && companion !== undefined) {
            existing.partnerSpeciesId = companion;
          }
          if (existing.enemySlots === undefined && authoredSlots.length > 0) {
            existing.enemySlots = authoredSlots;
          }
        }
      } else {
        deduped.set(key, {
          floorMin,
          floorMax,
          speciesId,
          tier,
          ...(companion !== undefined ? { partnerSpeciesId: companion } : {}),
          ...(encounterId.length > 0 ? { encounterId } : {}),
          ...(authoredSlots.length > 0 ? { enemySlots: authoredSlots } : {}),
          ...(disallowEvade ? { allowEvade: false } : {}),
          weight,
        });
      }
    }
  }

  // R12 P0-1 + Balance-Q1c P1-1: Preserve exact authored spawn-weight proportionality across connected components
  // of overlapping [floorMin, floorMax] intervals per tier using per-component LCM/GCD and proportional maxWeightBig
  // scaling, preventing cross-bucket weight inversion on shared floors as well as cross-encounter weight siphoning
  // and odd-weight truncation drift. Iterative BigInt gcd/lcm prevents overflow & stack exhaustion.
  const gcdBig = (a: bigint, b: bigint): bigint => {
    let x = a < 0n ? -a : a;
    let y = b < 0n ? -b : b;
    while (y !== 0n) {
      const rem = x % y;
      x = y;
      y = rem;
    }
    return x;
  };
  const lcmBig = (a: bigint, b: bigint): bigint => (a === 0n || b === 0n ? 1n : (a / gcdBig(a, b)) * b);
  interface EncounterIntervalGroup {
    readonly floorMin: number;
    readonly floorMax: number;
    readonly tier: EncounterTier;
    readonly encounterId: string;
    readonly list: MutableEncounterEntry[];
  }
  const groupsByTier = new Map<EncounterTier, Map<string, EncounterIntervalGroup>>();
  for (const entry of deduped.values()) {
    if (entry.encounterId === undefined || !authoredWeightById.has(entry.encounterId)) {
      continue;
    }
    let tierGroups = groupsByTier.get(entry.tier);
    if (tierGroups === undefined) {
      tierGroups = new Map<string, EncounterIntervalGroup>();
      groupsByTier.set(entry.tier, tierGroups);
    }
    const groupKey = `${String(entry.floorMin)}|${String(entry.floorMax)}|${entry.encounterId}`;
    const existingGroup = tierGroups.get(groupKey);
    if (existingGroup !== undefined) {
      existingGroup.list.push(entry);
    } else {
      tierGroups.set(groupKey, {
        floorMin: entry.floorMin,
        floorMax: entry.floorMax,
        tier: entry.tier,
        encounterId: entry.encounterId,
        list: [entry],
      });
    }
  }
  const maxWeightBig = BigInt(MAX_ENCOUNTER_WEIGHT);
  for (const tierGroups of groupsByTier.values()) {
    const sorted = [...tierGroups.values()].sort(
      (a, b) => a.floorMin - b.floorMin || a.floorMax - b.floorMax,
    );
    const components: EncounterIntervalGroup[][] = [];
    let currentComponent: EncounterIntervalGroup[] = [];
    let componentMaxFloor = -1;
    for (const group of sorted) {
      if (currentComponent.length === 0) {
        currentComponent = [group];
        componentMaxFloor = group.floorMax;
      } else if (group.floorMin <= componentMaxFloor) {
        currentComponent.push(group);
        if (group.floorMax > componentMaxFloor) {
          componentMaxFloor = group.floorMax;
        }
      } else {
        components.push(currentComponent);
        currentComponent = [group];
        componentMaxFloor = group.floorMax;
      }
    }
    if (currentComponent.length > 0) {
      components.push(currentComponent);
    }

    for (const component of components) {
      let componentLcm = 1n;
      for (const group of component) {
        componentLcm = lcmBig(componentLcm, BigInt(Math.max(1, group.list.length)));
      }
      const rawWeights: bigint[] = [];
      let componentGcd = 0n;
      let maxRawWeight = 0n;
      for (const group of component) {
        const totalWeight = authoredWeightById.get(group.encounterId);
        if (totalWeight === undefined) {
          rawWeights.push(0n);
          continue;
        }
        const computed = (BigInt(totalWeight) * componentLcm) / BigInt(Math.max(1, group.list.length));
        const slotWeight = computed > 1n ? computed : 1n;
        rawWeights.push(slotWeight);
        if (slotWeight > maxRawWeight) maxRawWeight = slotWeight;
        componentGcd = componentGcd === 0n ? slotWeight : gcdBig(componentGcd, slotWeight);
      }
      const divisor = maxRawWeight > 200n && componentGcd > 1n ? componentGcd : 1n;
      const maxReducedBig = maxRawWeight / divisor;
      for (let idx = 0; idx < component.length; idx += 1) {
        const raw = rawWeights[idx];
        const group = component[idx];
        if (raw === undefined || raw <= 0n || group === undefined) continue;
        const reducedBig = raw / divisor;
        const bounded =
          maxReducedBig > maxWeightBig
            ? Number((reducedBig * maxWeightBig + maxReducedBig / 2n) / maxReducedBig)
            : Number(reducedBig);
        const reducedWeight = Math.max(1, bounded);
        for (const item of group.list) {
          item.weight = reducedWeight;
        }
      }
    }
  }

  const entries: FloorEncounterEntry[] = [];
  for (const entry of deduped.values()) {
    const sharedFields = {
      speciesId: entry.speciesId,
      weight: entry.weight,
      tier: entry.tier,
      ...(entry.partnerSpeciesId !== undefined
        ? { partnerSpeciesId: entry.partnerSpeciesId }
        : {}),
      ...(entry.encounterId !== undefined ? { encounterId: entry.encounterId } : {}),
      ...(entry.enemySlots !== undefined && entry.enemySlots.length > 0
        ? { enemySlots: entry.enemySlots }
        : {}),
    };
    if (entry.floorMin < 5 && entry.floorMax >= 5 && entry.tier !== 'boss') {
      // [R38 #6] Uniform Floor 5 allowEvade: false across ALL 26/26 F5 non-boss encounters:
      // emit two non-overlapping floor slices so Floor 1-4 omits allowEvade (zero F1-4 drift)
      // while Floor 5 enforces allowEvade: false uniformly on bridging enc_f45_* encounters too.
      entries.push({
        floorMin: entry.floorMin,
        floorMax: 4,
        ...sharedFields,
        ...(entry.allowEvade === false ? { allowEvade: false } : {}),
      });
      entries.push({
        floorMin: 5,
        floorMax: entry.floorMax,
        ...sharedFields,
        allowEvade: false,
      });
    } else {
      entries.push({
        floorMin: entry.floorMin,
        floorMax: entry.floorMax,
        ...sharedFields,
        ...(entry.allowEvade === false || (entry.floorMin >= 5 && entry.tier !== 'boss')
          ? { allowEvade: false }
          : {}),
      });
    }
  }
  return entries;
}

function safeReadCollection<T>(dataset: CodexDataset, key: keyof CodexDataset): readonly T[] {
  try {
    return collectDenseRecords<T>(dataset[key] as readonly T[] | undefined);
  } catch {
    return [];
  }
}

function dedupeByFirstId<T extends { readonly id?: unknown }>(
  items: readonly T[],
  trimId = false,
): readonly T[] {
  const seen = new Set<string>();
  const unique: T[] = [];
  for (const item of items) {
    let rawId: unknown;
    try {
      rawId = item.id;
    } catch {
      continue;
    }
    if (typeof rawId === 'string') {
      const normalized = trimId ? rawId.trim() : rawId;
      if (normalized.length > 0) {
        if (seen.has(normalized)) {
          continue;
        }
        seen.add(normalized);
      }
    }
    unique.push(item);
  }
  return unique;
}

function safeMapItems<T, U>(items: readonly T[], mapper: (item: T) => U): readonly U[] {
  const out: U[] = [];
  for (const item of items) {
    try {
      out.push(mapper(item));
    } catch {
      // Skip hostile throwing entries without crashing pack construction
    }
  }
  return out;
}

export function buildContentPack(dataset: CodexDataset): ContentPack {
  if (!isRecord(dataset)) {
    return {
      version: CONTENT_PACK_VERSION,
      species: [],
      skills: [],
      affixes: [],
      relics: [],
      encounters: [],
    };
  }
  const safeSpecies = safeReadCollection<DataSpeciesDef>(dataset, 'species');
  const safeSkills = dedupeByFirstId(safeReadCollection<DataSkillDef>(dataset, 'skills'));
  const safeAffixes = dedupeByFirstId(safeReadCollection<DataAffixDef>(dataset, 'affixes'));
  const safeRelics = dedupeByFirstId(safeReadCollection<DataRelicDef>(dataset, 'relics'));
  const safeEncounters = dedupeByFirstId(safeReadCollection<DataEncounterDef>(dataset, 'encounters'), true);

  const speciesIdSet = new Set<string>();
  const uniqueSpecies: DataSpeciesDef[] = [];
  const clanSpeciesCounts = new Map<string, number>();
  for (const sp of safeSpecies) {
    let spId: unknown;
    let spClan: unknown;
    try {
      spId = sp.id;
      spClan = sp.clan;
    } catch {
      continue;
    }
    if (typeof spId === 'string' && spId.length > 0) {
      if (speciesIdSet.has(spId)) {
        continue;
      }
      speciesIdSet.add(spId);
      if (typeof spClan === 'string') {
        clanSpeciesCounts.set(spClan, (clanSpeciesCounts.get(spClan) ?? 0) + 1);
      }
    }
    uniqueSpecies.push(sp);
  }
  const relicIdSet = new Set<string>();
  for (const r of safeRelics) {
    try {
      if (typeof r.id === 'string' && r.id.length > 0) {
        relicIdSet.add(r.id);
      }
    } catch {
      // ignore throwing relic id
    }
  }
  const difficultyIdSet = new Set(SANCTUARY_DIFFICULTIES.map((d) => d.id));

  const validDefaults = SANCTUARY_DEFAULT_STARTER_SPECIES_IDS.filter((id) => speciesIdSet.has(id));
  const validUnlockRules =
    validDefaults.length === 0
      ? []
      : SANCTUARY_UNLOCK_RULES.filter((rule) => {
          const rewardValid =
            rule.reward.kind === 'starter_species'
              ? speciesIdSet.has(rule.reward.speciesId)
              : rule.reward.kind === 'starting_relic'
                ? relicIdSet.has(rule.reward.relicId)
                : difficultyIdSet.has(rule.reward.difficultyId);
          if (!rewardValid) return false;

          const cond = rule.condition;
          if (cond.kind === 'bound_species') {
            return speciesIdSet.has(cond.speciesId);
          }
          if (cond.kind === 'codex_bound_count') {
            return cond.count <= speciesIdSet.size;
          }
          if (cond.kind === 'clan_bound_count') {
            return cond.count <= (clanSpeciesCounts.get(cond.clan) ?? 0);
          }
          if (cond.kind === 'clan_complete') {
            return (clanSpeciesCounts.get(cond.clan) ?? 0) > 0;
          }
          return true;
        });

  let mappedEncounters: readonly FloorEncounterEntry[] = [];
  try {
    mappedEncounters = mapEncounters(safeEncounters, uniqueSpecies);
  } catch {
    mappedEncounters = [];
  }

  return {
    version: CONTENT_PACK_VERSION,
    species: safeMapItems(uniqueSpecies, mapSpecies),
    skills: safeMapItems(safeSkills, mapSkill),
    affixes: safeMapItems(safeAffixes, mapAffix),
    relics: safeMapItems(safeRelics, mapRelic),
    encounters: mappedEncounters,
    ...(validDefaults.length > 0 ? { defaultStarterSpeciesIds: validDefaults } : {}),
    ...(validUnlockRules.length > 0
      ? {
          difficulties: SANCTUARY_DIFFICULTIES,
          unlockRules: validUnlockRules,
        }
      : {}),
  };
}

function deepFreeze<T>(value: T, seen: WeakSet<object> = new WeakSet()): T {
  if (typeof value !== 'object' || value === null || seen.has(value)) {
    return value;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      deepFreeze(value[i], seen);
    }
  } else {
    const values = Object.values(value);
    for (let i = 0; i < values.length; i += 1) {
      deepFreeze(values[i], seen);
    }
  }
  return Object.freeze(value);
}

export const CONTENT_PACK: ContentPack = deepFreeze(buildContentPack(CODEX_DATASET));
