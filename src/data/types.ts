import { deepFreezeData } from './immutable';

export const ELEMENTS = deepFreezeData(['metal', 'wood', 'water', 'fire', 'earth'] as const);
export type Element = (typeof ELEMENTS)[number];

export const CLANS = deepFreezeData(['corrode', 'seal', 'echo', 'ember'] as const);
export type ClanId = (typeof CLANS)[number];
export type Clan = ClanId;

export const RARITIES = deepFreezeData(['common', 'uncommon', 'rare', 'boss'] as const);
export type Rarity = (typeof RARITIES)[number];

export const ROWS = deepFreezeData(['front', 'back'] as const);
export type BattleRow = (typeof ROWS)[number];

export const ROLES = deepFreezeData([
  'tank',
  'striker',
  'breaker',
  'debuff',
  'controller',
  'support',
  'skirmisher',
  'bruiser',
] as const);
export type SpeciesRole = (typeof ROLES)[number];

export const STATUS_IDS = deepFreezeData([
  'corrode',
  'seal',
  'echo',
  'ember',
  'weakness',
  'vulnerable',
  'charge_lock',
] as const);
export type StatusId = (typeof STATUS_IDS)[number];

export const SKILL_TRIGGERS = deepFreezeData([
  'active',
  'on_enter',
  'on_hit',
  'on_turn_end',
  'on_break',
] as const);
export type SkillTrigger = (typeof SKILL_TRIGGERS)[number];

export const SKILL_TARGETS = deepFreezeData([
  'enemy_single',
  'enemy_front',
  'enemy_back',
  'enemy_all',
  'self',
  'ally_all',
] as const);
export type SkillTarget = (typeof SKILL_TARGETS)[number];

export type SkillCost =
  | { readonly type: 'none' }
  | { readonly type: 'charge'; readonly value: number }
  | { readonly type: 'hp_pct'; readonly value: number }
  | { readonly type: 'cooldown'; readonly value: number }
  | {
      readonly type: 'stacks';
      readonly statusId: StatusId;
      readonly value: number;
      readonly from: 'self' | 'target';
    };

export interface StatusApplication {
  readonly statusId: StatusId;
  readonly stacks: number;
  readonly target: 'self' | 'target' | 'ally_all' | 'enemy_all';
}

export interface SkillEffect {
  readonly kind:
    | 'damage'
    | 'shield'
    | 'heal'
    | 'apply_status'
    | 'detonate_status'
    | 'gain_charge'
    | 'strip_shield'
    | 'calm_hostility';
  readonly power?: number;
  readonly hits?: number;
  readonly pierceShield?: boolean;
  readonly status?: StatusApplication;
  readonly detonate?: {
    readonly statusId: StatusId;
    readonly from: 'self' | 'target';
    readonly consumeAll: boolean;
    readonly powerPerStack: number;
    readonly bonusEffect?: 'damage' | 'shield' | 'weakness';
  };
  readonly chargeGain?: number;
  readonly hostilityDelta?: number;
  readonly echoRatio?: number;
}

export interface SkillDef {
  readonly id: string;
  readonly name: string;
  readonly clan: ClanId | 'universal';
  readonly element: Element;
  readonly trigger: SkillTrigger;
  readonly target: SkillTarget;
  readonly cost: SkillCost;
  readonly chargeGain?: number;
  readonly effects: readonly SkillEffect[];
  readonly tags: readonly string[];
  readonly description: string;
}

export interface BaseStats {
  readonly hp: number;
  readonly atk: number;
  readonly def: number;
  readonly spd: number;
}

export type BondCondition =
  | { readonly type: 'shield_broken'; readonly description: string }
  | { readonly type: 'min_weakness'; readonly stacks: number; readonly description: string }
  | { readonly type: 'hp_below_pct'; readonly pct: number; readonly description: string }
  | { readonly type: 'element_counter_hit'; readonly element: Element; readonly description: string };

export interface SpeciesDef {
  readonly id: string;
  readonly name: string;
  readonly clan: ClanId;
  readonly element: Element;
  readonly rarity: Rarity;
  readonly role: SpeciesRole;
  /**
   * Authoring, encounter-composition, and Codex reference metadata only — NOT a runtime battle row override.
   * In live `src/sim`, player rows are strictly assigned by activeIndex (`front` for active, `back` for bench)
   * and enemy rows come from encounter slot/formation definitions; in `tools/balance/sim.ts`, player row multiplier is always 1.00×.
   */
  readonly preferredRow: BattleRow;
  readonly stats: BaseStats;
  readonly startingShield?: number;
  readonly skillIds: readonly [string, string, string];
  readonly weaknessNote: string;
  readonly weaknessTags: readonly string[];
  readonly baseBondRate: number;
  readonly baseHostility: number;
  readonly bondCondition?: BondCondition;
  readonly lore: string;
  readonly playstyleTip?: string;
}

export type RelicCategory = 'combat' | 'dungeon' | 'bond';

export interface RelicModifier {
  readonly type:
    | 'damage_mult'
    | 'incoming_damage_mult'
    | 'clan_status_bonus'
    | 'bond_rate_bonus'
    | 'hostility_delta'
    | 'start_shield'
    | 'start_charge'
    | 'max_hp_mult'
    | 'heal_between_floors'
    | 'evade_cost_delta'
    | 'echo_ratio_bonus'
    | 'self_hp_cost_mult'
    | 'weakness_on_break';
  readonly value: number;
  readonly clan?: ClanId;
  readonly element?: Element;
  readonly statusId?: StatusId;
}

export interface RelicDef {
  readonly id: string;
  readonly name: string;
  readonly category: RelicCategory;
  readonly rarity: Exclude<Rarity, 'boss'>;
  /** 遗物标签：仅 `RELIC_SYNERGY_TAGS` 8 项规范共鸣标签（`corrode`/`ember`/`echo`/`seal`/`bond`/`breaker`/`sustain`/`burst`）参与 `src/sim/battle/relicSynergy.ts` 2/3 件共鸣触发；其余标签均为策划分类元数据（非战斗数值字段）。 */
  readonly synergyTags: readonly string[];
  readonly benefit: RelicModifier;
  readonly drawback: RelicModifier;
  readonly benefitText: string;
  readonly drawbackText: string;
  readonly lore: string;
}

export interface AffixDef {
  readonly id: string;
  readonly name: string;
  readonly rarity: Exclude<Rarity, 'boss'>;
  readonly statMods: Partial<BaseStats>;
  readonly statPctMods?: Partial<BaseStats>;
  readonly bonusStatus?: StatusId;
  /** 词条标签：仅 'guard'（开场 +6 护盾）与 'bond'（在场结契 +5%）具备实机与模拟器机制效力；其余 24 类标签及 `CONTENT_PACK.affixes[].clanAffinity` 均为图谱分类元数据（非战斗数值字段）。 */
  readonly bonusTag?: string;
  readonly description: string;
}

export interface EncounterSlot {
  readonly speciesId: string;
  readonly row: BattleRow;
  readonly levelScale: number;
  readonly extraShield?: number;
}

export interface EncounterDef {
  readonly id: string;
  readonly name: string;
  readonly floorMin: number;
  readonly floorMax: number;
  readonly kind: 'normal' | 'elite' | 'boss';
  readonly weight: number;
  readonly enemies: readonly EncounterSlot[];
  readonly allowEvade: boolean;
  readonly rewardRelicChoices: number;
}

export interface CodexDataset {
  readonly species: readonly SpeciesDef[];
  readonly skills: readonly SkillDef[];
  readonly relics: readonly RelicDef[];
  readonly affixes: readonly AffixDef[];
  readonly encounters: readonly EncounterDef[];
}
