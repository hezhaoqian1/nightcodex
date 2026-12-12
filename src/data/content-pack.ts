import type {
  AffixDef as SimAffixDef,
  AffixStatMod,
  Clan,
  ContentPack,
  DungeonRelicMod,
  Element,
  EncounterTier,
  FloorEncounterEnemySlot,
  FloorEncounterEntry,
  PactConditionDef,
  Rarity,
  RelicCategory as SimRelicCategory,
  RelicDef as SimRelicDef,
  SimSkillEffect,
  SkillCost as SimSkillCost,
  SkillDef as SimSkillDef,
  SkillEffectKind,
  SkillTarget as SimSkillTarget,
  SkillTrigger,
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
const ELEMENT_SET: ReadonlySet<string> = new Set<Element>(['metal', 'wood', 'water', 'fire', 'earth']);
const RARITY_SET: ReadonlySet<string> = new Set<Rarity>(['common', 'uncommon', 'rare', 'boss']);
const SKILL_TRIGGER_SET: ReadonlySet<string> = new Set<SkillTrigger>([
  'active',
  'on_enter',
  'on_hit',
  'on_turn_end',
  'on_break',
]);
const STATUS_ID_SET: ReadonlySet<string> = new Set<StatusId>([
  'corrode',
  'seal',
  'echo',
  'ember',
  'weakness',
  'vulnerable',
  'charge_lock',
]);
const STATUS_TARGET_SET: ReadonlySet<string> = new Set(['self', 'target', 'ally_all', 'enemy_all']);
const DETONATE_BONUS_SET: ReadonlySet<string> = new Set(['damage', 'shield', 'weakness']);
const MAX_ENCOUNTER_WEIGHT = 1_000_000;
const ARRAY_INDEX_KEY_RE = /^(?:0|[1-9]\d*)$/;

function isRecord<T>(value: T): value is NonNullable<T> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function collectDenseRecords<T>(arr: readonly T[] | undefined): T[] {
  if (!Array.isArray(arr)) {
    return [];
  }
  const len = arr.length;
  if (typeof len !== 'number' || !Number.isSafeInteger(len) || len < 0 || len > 0xffffffff) {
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
    if (idx >= len) {
      continue;
    }
    let item: unknown;
    try {
      if (!Object.prototype.hasOwnProperty.call(arr, key)) {
        continue;
      }
      item = arr[idx];
    } catch {
      continue;
    }
    if (isRecord(item)) {
      result.push(item as T);
    }
  }
  return result;
}

function collectDenseStrings(arr: readonly string[] | undefined): string[] {
  if (!Array.isArray(arr)) {
    return [];
  }
  const len = arr.length;
  if (typeof len !== 'number' || !Number.isSafeInteger(len) || len < 0 || len > 0xffffffff) {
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
    if (idx >= len) {
      continue;
    }
    let item: unknown;
    try {
      if (!Object.prototype.hasOwnProperty.call(arr, key)) {
        continue;
      }
      item = arr[idx];
    } catch {
      continue;
    }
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
  if (typeof value !== 'number' || Number.isNaN(value)) {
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
  const rawId = species.id;
  const rawName = species.name;
  const rawClan = species.clan;
  const rawRole = species.role;
  const rawElement = species.element;
  const rawRarity = species.rarity;
  const rawPreferredRow = species.preferredRow;
  const rawStartingShield = species.startingShield;
  const rawBondCondition = species.bondCondition;
  const safeClan: Clan | undefined =
    typeof rawClan === 'string' && Object.prototype.hasOwnProperty.call(CLAN_TITLE_ZH, rawClan)
      ? (rawClan as Clan)
      : undefined;
  const safeRole =
    typeof rawRole === 'string' && Object.prototype.hasOwnProperty.call(ROLE_TITLE_ZH, rawRole)
      ? rawRole
      : undefined;
  const validElement: Element =
    typeof rawElement === 'string' && ELEMENT_SET.has(rawElement) ? (rawElement as Element) : 'wood';
  const validClan: Clan = safeClan ?? 'corrode';
  const validRarity: Rarity =
    typeof rawRarity === 'string' && RARITY_SET.has(rawRarity) ? (rawRarity as Rarity) : 'common';
  const validPreferredRow: 'front' | 'back' = rawPreferredRow === 'back' ? 'back' : 'front';
  const safeElementToken = typeof rawElement === 'string' ? rawElement : '';
  const clanLabel = safeClan !== undefined ? CLAN_TITLE_ZH[safeClan] : '';
  const roleLabel = safeRole !== undefined ? ROLE_TITLE_ZH[safeRole] : '';
  const title = `${clanLabel}·${roleLabel}`;
  const rawPlaystyleTip = species.playstyleTip;
  const playstyleTip = typeof rawPlaystyleTip === 'string' ? rawPlaystyleTip.trim() : '';
  const rawLore = species.lore;
  const safeLore = typeof rawLore === 'string' ? rawLore : '';
  const baseLore =
    playstyleTip.length > 0 ? `${safeLore} 【玩法说明】${playstyleTip}` : safeLore;
  const rawWeaknessNote = species.weaknessNote;
  const safeWeaknessNote = typeof rawWeaknessNote === 'string' ? rawWeaknessNote : '';
  const description =
    safeWeaknessNote.trim().length > 0
      ? `${baseLore}（弱点：${safeWeaknessNote}）`
      : baseLore;

  const startingShield =
    rawStartingShield !== undefined && Number.isFinite(rawStartingShield)
      ? toInt(rawStartingShield)
      : 0;
  const rawStats = species.stats;
  const safeStats = isRecord(rawStats)
    ? rawStats
    : { hp: 1, atk: 1, def: 0, spd: 1 };
  const safeId = typeof rawId === 'string' ? rawId : '';
  const clanToken = typeof rawClan === 'string' ? rawClan : '';
  const roleToken = typeof rawRole === 'string' ? rawRole : '';

  const mapped: SimSpeciesDef = {
    id: safeId,
    name: typeof rawName === 'string' ? rawName : '',
    title,
    description,
    element: validElement,
    clan: validClan,
    rarity: validRarity,
    preferredRow: validPreferredRow,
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
    accentToken: `clan_${clanToken}_${safeElementToken}`,
    ...(isRecord(rawBondCondition)
      ? { bondCondition: mapBondCondition(rawBondCondition) }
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
  const costType = cost.type;
  switch (costType) {
    case 'none':
      return { type: 'none', amount: 0 };
    case 'charge':
      return { type: 'charge', amount: Math.max(0, toInt(cost.value)) };
    case 'cooldown':
      return { type: 'cooldown', amount: Math.max(0, toInt(cost.value)) };
    case 'hp_pct':
      return { type: 'hp_pct', amount: Math.max(0, toBp(cost.value)) };
    case 'stacks': {
      const rawStatusId = cost.statusId;
      const rawFrom = cost.from;
      const rawValue = cost.value;
      if (
        typeof rawStatusId !== 'string' ||
        !STATUS_ID_SET.has(rawStatusId) ||
        (rawFrom !== 'self' && rawFrom !== 'target')
      ) {
        return { type: 'none', amount: 0 };
      }
      return {
        type: 'stacks',
        amount: Math.max(0, toInt(rawValue)),
        statusId: rawStatusId as StatusId,
        from: rawFrom,
      };
    }
    default: {
      const _exhaustive: never = costType;
      void _exhaustive;
      return { type: 'none', amount: 0 };
    }
  }
}

function mapSkill(skill: DataSkillDef): SimSkillDef {
  const rawId = skill.id;
  const rawName = skill.name;
  const rawDescription = skill.description;
  const rawElement = skill.element;
  const rawClan = skill.clan;
  const rawTrigger = skill.trigger;
  const rawTarget = skill.target;
  const rawCost = skill.cost;
  const rawChargeGain = skill.chargeGain;

  const safeId = typeof rawId === 'string' ? rawId : '';
  const safeName = typeof rawName === 'string' ? rawName : '';
  const safeDescription = typeof rawDescription === 'string' ? rawDescription : '';
  const safeElement: Element =
    typeof rawElement === 'string' && ELEMENT_SET.has(rawElement) ? (rawElement as Element) : 'wood';
  const safeClan: Clan | undefined =
    typeof rawClan === 'string' && CLAN_SET.has(rawClan) ? (rawClan as Clan) : undefined;
  const safeTrigger: SkillTrigger =
    typeof rawTrigger === 'string' && SKILL_TRIGGER_SET.has(rawTrigger)
      ? (rawTrigger as SkillTrigger)
      : 'active';
  const mappedCost = mapSkillCost(rawCost);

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
  let firstEffectKind: DataSkillEffect['kind'] | undefined;
  const mappedEffects: SimSkillEffect[] = [];

  const finiteNonNeg = (value: number | undefined): number =>
    value !== undefined && Number.isFinite(value) && value > 0 ? value : 0;

  const rawEffects = collectDenseRecords(skill.effects);

  for (const eff of rawEffects) {
    const effKind = eff.kind;
    if (firstEffectKind === undefined) {
      firstEffectKind = effKind;
    }
    switch (effKind) {
      case 'strip_shield': {
        const effPower = eff.power;
        stripShieldPower += finiteNonNeg(effPower);
        mappedEffects.push({
          kind: 'strip_shield',
          ...(effPower !== undefined ? { power: Math.max(0, toInt(effPower)) } : {}),
        });
        break;
      }
      case 'damage': {
        const effPower = eff.power;
        const rawHits = eff.hits;
        const effHits =
          rawHits !== undefined && Number.isFinite(rawHits) && rawHits > 1
            ? Math.max(1, toInt(rawHits))
            : 1;
        const rawPierce = eff.pierceShield;
        const rawEchoRatio = eff.echoRatio;
        damagePower += finiteNonNeg(effPower) * effHits;
        mappedEffects.push({
          kind: 'damage',
          power: Math.max(1, toInt(effPower ?? 0)),
          ...(effHits > 1 ? { hits: effHits } : {}),
          ...(rawPierce === true ? { pierceShield: true } : {}),
          ...(rawEchoRatio !== undefined && Number.isFinite(rawEchoRatio) && rawEchoRatio > 0
            ? { echoRatioBp: toBp(rawEchoRatio) }
            : {}),
        });
        break;
      }
      case 'shield': {
        const effPower = eff.power;
        shieldPower += finiteNonNeg(effPower);
        mappedEffects.push({
          kind: 'shield',
          power: Math.max(0, toInt(effPower ?? 0)),
        });
        break;
      }
      case 'heal': {
        const effPower = eff.power;
        healPower += finiteNonNeg(effPower);
        mappedEffects.push({
          kind: 'heal',
          power: Math.max(0, toInt(effPower ?? 0)),
        });
        break;
      }
      case 'apply_status': {
        const effStatus = eff.status;
        if (isRecord(effStatus)) {
          const rawStId = effStatus.statusId;
          const rawStTarget = effStatus.target;
          const stacks = Math.max(0, toInt(effStatus.stacks));
          if (
            typeof rawStId !== 'string' ||
            !STATUS_ID_SET.has(rawStId) ||
            typeof rawStTarget !== 'string' ||
            !STATUS_TARGET_SET.has(rawStTarget)
          ) {
            break;
          }
          const stId = rawStId as StatusId;
          const stTarget = rawStTarget as 'self' | 'target' | 'ally_all' | 'enemy_all';
          mappedEffects.push({
            kind: 'apply_status',
            statusId: stId,
            stacks,
            target: stTarget,
          });
          if (stId === 'weakness') {
            weaknessStacks = toSaturatedInt(weaknessStacks + stacks);
          } else if (primaryStatusId === undefined) {
            primaryStatusId = stId;
            primaryStatusStacks = stacks;
          } else if (primaryStatusId === stId) {
            primaryStatusStacks = toSaturatedInt(primaryStatusStacks + stacks);
          } else if (stId === 'charge_lock') {
            // R34 [P1-4]: Always preserve signature hard control (`charge_lock`) in
            // SimSkillDef.statusId regardless of effect order (e.g. seal_shatter_mark,
            // echo_reverberate, echo_halt where clan status precedes charge_lock).
            primaryStatusId = 'charge_lock';
            primaryStatusStacks = stacks;
          } else if (
            CLAN_SET.has(stId) &&
            !CLAN_SET.has(primaryStatusId) &&
            primaryStatusId !== 'charge_lock'
          ) {
            // Prioritize clan core resource/status (e.g. ember_furnace's ember:3 over vulnerable:2)
            // without overwriting signature hard control (seal_shackle's charge_lock:1).
            primaryStatusId = stId;
            primaryStatusStacks = stacks;
          }
        }
        break;
      }
      case 'detonate_status': {
        const effDet = eff.detonate;
        if (isRecord(effDet)) {
          const rawDetStatusId = effDet.statusId;
          const rawDetFrom = effDet.from;
          const rawDetConsumeAll = effDet.consumeAll;
          const detPowerPerStack = effDet.powerPerStack;
          const rawDetBonusEffect = effDet.bonusEffect;
          if (
            typeof rawDetStatusId !== 'string' ||
            !STATUS_ID_SET.has(rawDetStatusId) ||
            (rawDetFrom !== 'self' && rawDetFrom !== 'target')
          ) {
            break;
          }
          const detStatusId = rawDetStatusId as StatusId;
          const detFrom = rawDetFrom;
          const detConsumeAll = rawDetConsumeAll === true;
          const detBonusEffect =
            typeof rawDetBonusEffect === 'string' && DETONATE_BONUS_SET.has(rawDetBonusEffect)
              ? (rawDetBonusEffect as 'damage' | 'shield' | 'weakness')
              : undefined;
          mappedEffects.push({
            kind: 'detonate_status',
            statusId: detStatusId,
            from: detFrom,
            consumeAll: detConsumeAll,
            powerPerStack: Math.max(1, toInt(detPowerPerStack)),
            ...(detBonusEffect !== undefined ? { bonusEffect: detBonusEffect } : {}),
          });
          const baselineStacks =
            mappedCost.type === 'stacks' && mappedCost.statusId === detStatusId
              ? Math.max(1, mappedCost.amount)
              : 2;
          const totalDetonatePower = finiteNonNeg(detPowerPerStack) * baselineStacks;
          if (detBonusEffect === 'shield') {
            detonateShieldPower += totalDetonatePower;
          } else {
            detonateDamagePower += totalDetonatePower;
            if (detBonusEffect === 'weakness') {
              weaknessStacks = toSaturatedInt(
                weaknessStacks + Math.max(1, Math.min(3, baselineStacks)),
              );
            }
          }
        }
        break;
      }
      case 'gain_charge': {
        const effGain = eff.chargeGain;
        chargeGainPower +=
          effGain !== undefined && Number.isFinite(effGain) && effGain > 0 ? effGain : 1;
        mappedEffects.push({
          kind: 'gain_charge',
          amount: Math.max(1, toInt(effGain ?? 1)),
        });
        break;
      }
      case 'calm_hostility': {
        hasCalmHostility = true;
        mappedEffects.push({
          kind: 'calm_hostility',
          delta: toInt(eff.hostilityDelta ?? 0),
        });
        break;
      }
      default: {
        const _exhaustive: never = effKind;
        void _exhaustive;
        break;
      }
    }
  }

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
  } else if (healPower > 0 && (rawTarget === 'self' || rawTarget === 'ally_all')) {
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
    rawTarget === 'enemy_front'
      ? 'front'
      : rawTarget === 'enemy_back'
        ? 'back'
        : undefined;
  const flatAttackPower =
    effect === 'strip_shield'
      ? Math.max(1, toSaturatedInt(rawStripTotal))
      : effect === 'damage'
        ? Math.max(1, toSaturatedInt(rawDamageTotal))
        : undefined;
  const mappedChargeGain =
    rawChargeGain !== undefined && Number.isFinite(rawChargeGain) ? toInt(rawChargeGain) : 0;

  return {
    id: safeId,
    name: safeName,
    description: safeDescription,
    element: safeElement,
    ...(safeClan !== undefined ? { clan: safeClan } : {}),
    trigger: safeTrigger,
    target: mapSkillTarget(rawTarget),
    ...(rowTarget !== undefined ? { rowTarget } : {}),
    effect,
    power,
    ...(flatAttackPower !== undefined ? { basePower: flatAttackPower } : {}),
    ...(mappedChargeGain > 0
      ? { chargeGain: mappedChargeGain }
      : safeTrigger === 'active' && mappedCost.type === 'none'
        ? { chargeGain: 0 }
        : {}),
    cost: mappedCost,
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
  const rawValue = mod.value;
  const rawClan = mod.clan;
  const rawElement = mod.element;
  const rawStatusId = mod.statusId;
  const finiteVal = typeof rawValue === 'number' && Number.isFinite(rawValue) ? rawValue : 0;
  const multVal = typeof rawValue === 'number' && Number.isFinite(rawValue) ? rawValue : 1;
  const safeClan: Clan | undefined =
    typeof rawClan === 'string' && CLAN_SET.has(rawClan) ? (rawClan as Clan) : undefined;
  const safeElement: Element | undefined =
    typeof rawElement === 'string' && ELEMENT_SET.has(rawElement)
      ? (rawElement as Element)
      : undefined;
  const safeStatusId: StatusId | undefined =
    typeof rawStatusId === 'string' && STATUS_ID_SET.has(rawStatusId)
      ? (rawStatusId as StatusId)
      : undefined;
  const scope = {
    ...(safeClan !== undefined ? { clanFilter: safeClan } : {}),
    ...(safeElement !== undefined ? { elementFilter: safeElement } : {}),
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
      const statusId: StatusId = safeStatusId ?? safeClan ?? 'corrode';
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

function snapshotRelicModifier(mod: RelicModifier | undefined): RelicModifier | undefined {
  if (!isRecord(mod)) {
    return undefined;
  }
  const type = mod.type;
  const value = mod.value;
  const clan = mod.clan;
  const element = mod.element;
  const statusId = mod.statusId;
  return {
    type,
    value,
    ...(clan !== undefined ? { clan } : {}),
    ...(element !== undefined ? { element } : {}),
    ...(statusId !== undefined ? { statusId } : {}),
  };
}

function buildDungeonRelicMod(
  benefit: RelicModifier | undefined,
  drawback: RelicModifier | undefined,
): DungeonRelicMod | undefined {
  let visionRadiusDelta = 0;
  let floorHostilityDelta = 0;

  for (const mod of [benefit, drawback]) {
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
  const rawId = relic.id;
  const rawName = relic.name;
  const rawLore = relic.lore;
  const rawCategory = relic.category;
  const rawRarity = relic.rarity;
  const rawBenefitText = relic.benefitText;
  const rawDrawbackText = relic.drawbackText;
  const benefitSnap = snapshotRelicModifier(relic.benefit);
  const drawbackSnap = snapshotRelicModifier(relic.drawback);
  const dungeonMod = buildDungeonRelicMod(benefitSnap, drawbackSnap);
  const primaryEffect: TriggeredEffect = mapRelicModifierToEffect(benefitSnap);
  const downsideEffect: TriggeredEffect = mapRelicModifierToEffect(drawbackSnap);
  const validRarity: Rarity =
    typeof rawRarity === 'string' && RARITY_SET.has(rawRarity) ? (rawRarity as Rarity) : 'common';

  return {
    id: typeof rawId === 'string' ? rawId : '',
    name: typeof rawName === 'string' ? rawName : '',
    description: typeof rawLore === 'string' ? rawLore : '',
    category: mapRelicCategory(rawCategory),
    rarity: validRarity,
    synergyTags: collectDenseStrings(relic.synergyTags),
    upsideSummary: typeof rawBenefitText === 'string' ? rawBenefitText : '',
    downsideSummary: typeof rawDrawbackText === 'string' ? rawDrawbackText : '',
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
  const rawId = affix.id;
  const rawName = affix.name;
  const rawDescription = affix.description;
  const rawRarity = affix.rarity;
  const rawStatMods = affix.statMods;
  const rawStatPctMods = affix.statPctMods;
  const rawBonusTag = affix.bonusTag;
  const rawBonusStatus = affix.bonusStatus;

  const statMods = isRecord(rawStatMods) ? rawStatMods : {};
  const statPctMods = isRecord(rawStatPctMods) ? rawStatPctMods : undefined;
  const hpFlat = toInt(statMods.hp ?? 0);
  const atkFlat = toInt(statMods.atk ?? 0);
  const defFlat = toInt(statMods.def ?? 0);
  const maxHpBp = toBp(statPctMods?.hp ?? 0);
  const atkBp = toBp(statPctMods?.atk ?? 0);
  const defBp = toBp(statPctMods?.def ?? 0);
  const rawSpdBase = statMods.spd;
  const rawSpdPct = statPctMods?.spd;
  const spdBase = typeof rawSpdBase === 'number' && Number.isFinite(rawSpdBase) ? rawSpdBase : 0;
  const spdPct = typeof rawSpdPct === 'number' && Number.isFinite(rawSpdPct) ? rawSpdPct : 0;
  const spdFlat = toSaturatedInt(spdBase + spdPct * AFFIX_REF_SPD);
  const safeBonusTag = typeof rawBonusTag === 'string' ? rawBonusTag : undefined;
  const safeBonusStatus: StatusId | undefined =
    typeof rawBonusStatus === 'string' && STATUS_ID_SET.has(rawBonusStatus)
      ? (rawBonusStatus as StatusId)
      : undefined;
  const pactBonusBp = safeBonusTag === 'bond' ? AFFIX_BOND_PACT_BP : 0;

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
  if (safeBonusTag === 'guard') {
    effects.push({
      hook: 'on_battle_start',
      op: { op: 'add_shield', amount: AFFIX_GUARD_SHIELD, target: 'self' },
    });
  }
  if (safeBonusStatus !== undefined) {
    if (safeBonusStatus === 'weakness') {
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
        triggerStatusId: safeBonusStatus,
        op: {
          op: 'apply_status',
          statusId: safeBonusStatus,
          stacks: 1,
          duration: DEFAULT_STATUS_DURATION,
          target: safeBonusStatus === 'ember' ? 'self' : 'enemy',
        },
      });
    }
  }

  const clanAffinity: Clan | undefined = isClan(safeBonusTag)
    ? safeBonusTag
    : isClan(safeBonusStatus)
      ? safeBonusStatus
      : undefined;
  const validRarity: Rarity =
    typeof rawRarity === 'string' && RARITY_SET.has(rawRarity) ? (rawRarity as Rarity) : 'common';

  return {
    id: typeof rawId === 'string' ? rawId : '',
    name: typeof rawName === 'string' ? rawName : '',
    description: typeof rawDescription === 'string' ? rawDescription : '',
    rarity: validRarity,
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
    const rawSpeciesId = slot.speciesId;
    if (typeof rawSpeciesId !== 'string') {
      continue;
    }
    const speciesId = rawSpeciesId.trim();
    if (speciesId.length === 0) {
      continue;
    }
    const rawRow = slot.row;
    const rawLevelScale = slot.levelScale;
    const rawExtraShield = slot.extraShield;
    const extraShield =
      typeof rawExtraShield === 'number' && Number.isFinite(rawExtraShield)
        ? toInt(rawExtraShield)
        : 0;
    slots.push({
      speciesId,
      row: rawRow === 'back' ? 'back' : 'front',
      levelScaleBp: Math.max(1, toBp(rawLevelScale)),
      ...(extraShield > 0 ? { extraShield } : {}),
    });
  }
  return slots;
}

function isHighTierLeadRarity(rarity: DataSpeciesDef['rarity'] | undefined): boolean {
  return rarity === 'rare' || rarity === 'boss';
}

function selectEncounterSlotsForTier(
  kind: DataEncounterDef['kind'],
  rarityById: ReadonlyMap<string, DataSpeciesDef['rarity']>,
  authoredSlots: readonly FloorEncounterEnemySlot[],
): readonly FloorEncounterEnemySlot[] {
  if (kind === 'normal' || authoredSlots.length <= 1) {
    return authoredSlots;
  }
  if (kind === 'boss') {
    const highTierLeads = authoredSlots.filter((slot) =>
      isHighTierLeadRarity(rarityById.get(slot.speciesId)),
    );
    if (highTierLeads.length > 0) {
      return highTierLeads;
    }
    const first = authoredSlots[0];
    return first !== undefined ? [first] : [];
  }
  // kind === 'elite': keep primary lead (index 0) and any rare/boss co-guardians; exclude common/uncommon sidekicks
  return authoredSlots.filter(
    (slot, index) => index === 0 || isHighTierLeadRarity(rarityById.get(slot.speciesId)),
  );
}

function mapEncounters(
  encounters: readonly DataEncounterDef[],
  species: readonly Pick<DataSpeciesDef, 'id' | 'rarity'>[],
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
  const seenEncounterIds = new Set<string>();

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
      if (!isRecord(enc)) {
        continue;
      }
      const rawWeight = enc.weight;
      if (!Number.isFinite(rawWeight) || rawWeight <= 0) {
        continue;
      }
      const rawKind = enc.kind;
      floorMin = Math.max(1, toInt(enc.floorMin));
      floorMax = Math.max(floorMin, toInt(enc.floorMax));
      tier = mapEncounterTier(rawKind);
      weight = Math.max(1, Math.min(MAX_ENCOUNTER_WEIGHT, toInt(rawWeight)));
      const denseEnemies = collectDenseRecords(enc.enemies);
      authoredSlots = mapEncounterEnemySlots(denseEnemies, true);
      const rawEncId = enc.id;
      encounterId = typeof rawEncId === 'string' ? rawEncId.trim() : '';
      disallowEvade = enc.allowEvade === false;
      validEnemyIds = authoredSlots.map((slot) => slot.speciesId);
      selectedSpeciesIds = selectEncounterSlotsForTier(rawKind, rarityById, authoredSlots).map(
        (slot) => slot.speciesId,
      );
    } catch {
      // Skip hostile throwing encounter entry atomically without wiping valid sibling encounters
      continue;
    }

    if (selectedSpeciesIds.length === 0) {
      continue;
    }
    if (encounterId.length > 0) {
      if (seenEncounterIds.has(encounterId)) {
        continue;
      }
      seenEncounterIds.add(encounterId);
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
  const safeSkills = safeReadCollection<DataSkillDef>(dataset, 'skills');
  const safeAffixes = safeReadCollection<DataAffixDef>(dataset, 'affixes');
  const safeRelics = safeReadCollection<DataRelicDef>(dataset, 'relics');
  const safeEncounters = safeReadCollection<DataEncounterDef>(dataset, 'encounters');

  // Map first, then deduplicate on materialized plain outputs so throwing/invalid first entries
  // never poison valid duplicate siblings and flipping .id getters cannot emit duplicate IDs.
  const mappedSpecies = dedupeByFirstId(safeMapItems(safeSpecies, mapSpecies));
  const speciesIdSet = new Set<string>();
  const clanSpeciesCounts = new Map<string, number>();
  for (const mapped of mappedSpecies) {
    if (typeof mapped.id === 'string' && mapped.id.length > 0 && !speciesIdSet.has(mapped.id)) {
      speciesIdSet.add(mapped.id);
      if (typeof mapped.clan === 'string') {
        clanSpeciesCounts.set(mapped.clan, (clanSpeciesCounts.get(mapped.clan) ?? 0) + 1);
      }
    }
  }
  const mappedSkills = dedupeByFirstId(safeMapItems(safeSkills, mapSkill));
  const mappedAffixes = dedupeByFirstId(safeMapItems(safeAffixes, mapAffix));
  const mappedRelics = dedupeByFirstId(safeMapItems(safeRelics, mapRelic));
  const relicIdSet = new Set<string>();
  for (const r of mappedRelics) {
    if (typeof r.id === 'string' && r.id.length > 0) {
      relicIdSet.add(r.id);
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
    mappedEncounters = mapEncounters(safeEncounters, mappedSpecies);
  } catch {
    mappedEncounters = [];
  }

  return {
    version: CONTENT_PACK_VERSION,
    species: mappedSpecies,
    skills: mappedSkills,
    affixes: mappedAffixes,
    relics: mappedRelics,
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

export const CONTENT_PACK: ContentPack = buildContentPack(CODEX_DATASET);
