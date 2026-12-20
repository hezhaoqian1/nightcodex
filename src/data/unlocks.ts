/**
 * Sanctuary / 归灯亭 Hub & Meta-Progression Unlock Table for Nightcodex (夜谱).
 *
 * Authoritative content definition consumed by `CONTENT_PACK` (`src/data/content-pack.ts`),
 * evaluated purely in integers by `src/save/progression.ts` (`evaluateMetaProgress`), and
 * presented read-only by the Sanctuary Hub UI.
 *
 * Design & Pacing Targets (calibrated for the full 84-species / 180-skill / 120-relic / 168-encounter Codex; see `docs/UNLOCKS.md`):
 * - 3 Run-1 default starters (echo_eave / corrode_moss / ember_candle) + 21 unlockable starters
 *   = 24 balanced starters across all 4 clans (exact 2 Common + 2 Uncommon + 2 Rare per clan,
 *   covering all 5 elements in every single clan and all 8 tactical roles).
 * - 9 unlockable starting relics forming an exact 3×3 (combat / dungeon / bond × C / U / R) matrix
 *   along the monotonic Codex milestone ladder (6 / 10 / 16 / 20 / 24 / 30 / 36 / 42 / 48).
 * - 3 difficulty tiers: standard (default), ashen (codex 12), abyssal (first 5-floor clear).
 * - Total 36 rules (4 defaults + 32 earnable unlocks); first 20 rule IDs & ordering preserved for 100%
 *   backwards compatibility with M3 campaign saves (with starter_seal_stele eased from 5 -> 4 for Run-1
 *   4th-clan onboarding), extending seamlessly through Codex 36/84, half-codex 42/84, endgame Codex
 *   cap (48/84), and per-clan mastery ladder (3 / 6 / 9 / 12 of 21 per clan).
 */

import type { DifficultyDef, UnlockRuleDef } from '../sim/index';
import { deepFreezeData } from './immutable';

export const SANCTUARY_DEFAULT_STARTER_SPECIES_IDS = deepFreezeData([
  'echo_eave',
  'corrode_moss',
  'ember_candle',
] as const);

export const SANCTUARY_DIFFICULTIES: readonly DifficultyDef[] = deepFreezeData([
  {
    id: 'standard',
    order: 1,
    name: '常规夜行',
    description: '标准遗迹巡行强度，适合稳步结契与熟悉各族配合。',
    enemyScaleBp: 10000,
    enemyExtraShield: 0,
    floorHostilityStart: 0,
    maxFloors: 5,
  },
  {
    id: 'ashen',
    order: 2,
    name: '灰烬深夜',
    description: '敌阵战力提升 12%，每战敌方额外获得 3 点初始护盾且每层起始敌意 +5。',
    enemyScaleBp: 11200,
    enemyExtraShield: 3,
    floorHostilityStart: 5,
    maxFloors: 5,
    badgeLabel: '敌强 +12%',
  },
  {
    id: 'abyssal',
    order: 3,
    name: '渊夜试炼',
    description: '敌阵战力提升 25%，每战敌方额外获得 6 点初始护盾且每层起始敌意 +10。',
    enemyScaleBp: 12500,
    enemyExtraShield: 6,
    floorHostilityStart: 10,
    maxFloors: 5,
    badgeLabel: '敌强 +25%',
  },
]);

export const SANCTUARY_UNLOCK_RULES: readonly UnlockRuleDef[] = deepFreezeData([
  // =========================================================================
  // Run-1 Defaults (4 rules: 3 starter species + standard difficulty)
  // =========================================================================
  {
    id: 'default_starter_echo_eave',
    order: 1,
    reward: { kind: 'starter_species', speciesId: 'echo_eave' },
    condition: { kind: 'default' },
    title: '檐鸣兽',
    conditionLabel: '初始解锁',
    detail: '幽鸣族·金·普通：越排游击与回声清场，适合先手点破后排脆敌。',
  },
  {
    id: 'default_starter_corrode_moss',
    order: 2,
    reward: { kind: 'starter_species', speciesId: 'corrode_moss' },
    condition: { kind: 'default' },
    title: '苔蚀兽',
    conditionLabel: '初始解锁',
    detail: '蚀渊族·木·普通：叠蚀削防并引爆转虚弱，兼顾零伤安抚与稳健结契。',
  },
  {
    id: 'default_starter_ember_candle',
    order: 3,
    reward: { kind: 'starter_species', speciesId: 'ember_candle' },
    condition: { kind: 'default' },
    title: '烛烬兽',
    conditionLabel: '初始解锁',
    detail: '残薪族·火·普通：燃血蓄薪换厚盾爆发，适合快节奏速攻。',
  },
  {
    id: 'default_difficulty_standard',
    order: 4,
    reward: { kind: 'difficulty', difficultyId: 'standard' },
    condition: { kind: 'default' },
    title: '常规夜行',
    conditionLabel: '初始解锁',
    detail: '标准 5 层遗迹夜行强度，敌阵基础属性 100%，适合积累兽谱与磨合阵容。',
  },

  // =========================================================================
  // Early Progression (Runs ~1–10): 4th Clan Starter + First Relics + Clan Uncommons
  // =========================================================================
  {
    id: 'starter_seal_stele',
    order: 10,
    reward: { kind: 'starter_species', speciesId: 'seal_stele' },
    condition: { kind: 'codex_bound_count', count: 4 },
    title: '碑印兽',
    conditionLabel: '兽谱累计入谱 4 种夜兽',
    detail: '刻印族·土·普通：开场 22 点厚盾与回合末续盾，补齐四族开局防线选择。',
  },
  {
    id: 'relic_start_night_lantern',
    order: 12,
    reward: { kind: 'starting_relic', relicId: 'relic_night_lantern' },
    condition: { kind: 'codex_bound_count', count: 6 },
    title: '夜巡竹灯',
    conditionLabel: '兽谱累计入谱 6 种夜兽',
    detail: '开局遗物（普通·行夜探路）：探索视野 +1、撤退敌意增幅减半（-50%，撤退敌意增幅叠加钳制 -100%–+100% / 0–20 点，视野修正钳制 -2–+3），专精探图避强；入战初始敌意 +5。',
  },
  {
    id: 'starter_corrode_rust',
    order: 14,
    reward: { kind: 'starter_species', speciesId: 'corrode_rust' },
    condition: { kind: 'clan_bound_count', clan: 'corrode', count: 3 },
    title: '锈蚀兽',
    conditionLabel: '蚀渊族入谱 3 种夜兽',
    detail: '蚀渊族·金·罕见：开场 12 点护盾与重盾拆解，专克前排高护盾守卫。',
  },
  {
    id: 'starter_echo_well',
    order: 15,
    reward: { kind: 'starter_species', speciesId: 'echo_well' },
    condition: { kind: 'clan_bound_count', clan: 'echo', count: 3 },
    title: '井鸣兽',
    conditionLabel: '幽鸣族入谱 3 种夜兽',
    detail: '幽鸣族·水·罕见：开场 10 点护盾，群愈渡能并安抚敌意，支撑长线续航与稳步结契。',
  },
  {
    id: 'starter_seal_vermilion',
    order: 16,
    reward: { kind: 'starter_species', speciesId: 'seal_vermilion' },
    condition: { kind: 'clan_bound_count', clan: 'seal', count: 3 },
    title: '朱印兽',
    conditionLabel: '刻印族入谱 3 种夜兽',
    detail: '刻印族·火·罕见：开场 12 点护盾，擅借印记穿盾与收割残血目标。',
  },
  {
    id: 'starter_ember_shrine',
    order: 17,
    reward: { kind: 'starter_species', speciesId: 'ember_shrine' },
    condition: { kind: 'clan_bound_count', clan: 'ember', count: 3 },
    title: '龛烬兽',
    conditionLabel: '残薪族入谱 3 种夜兽',
    detail: '残薪族·木·罕见：受创蓄薪并自愈炼盾，擅打以战养战的反打节奏。',
  },
  {
    id: 'relic_start_vermilion_cord',
    order: 20,
    reward: { kind: 'starting_relic', relicId: 'relic_vermilion_cord' },
    condition: { kind: 'codex_bound_count', count: 10 },
    title: '朱砂契绳',
    conditionLabel: '兽谱累计入谱 10 种夜兽',
    detail: '开局遗物（普通·结契）：结契成功率 +18%（多件结契加成叠加至多 +50%，最终结契率钳制 5%–95%），全队直接伤害降低 17%（引爆结算不受此减成；多件直伤减成叠加至多 -75% / ×0.25）。',
  },
  {
    id: 'difficulty_ashen',
    order: 22,
    reward: { kind: 'difficulty', difficultyId: 'ashen' },
    condition: { kind: 'codex_bound_count', count: 12 },
    title: '灰烬深夜',
    conditionLabel: '兽谱累计入谱 12 种夜兽',
    detail: '解锁深夜试炼「灰烬深夜」：敌强 +12%、初始敌盾 +3、每层起始敌意 +5。',
  },

  // =========================================================================
  // Mid-to-Late Progression (Runs ~14–28): Combat Relics + 4 Clan Rares + Abyssal Tier
  // =========================================================================
  {
    id: 'difficulty_abyssal',
    order: 25,
    reward: { kind: 'difficulty', difficultyId: 'abyssal' },
    condition: { kind: 'runs_completed', count: 1 },
    title: '渊夜试炼',
    conditionLabel: '完成 1 次夜行通关',
    detail: '高阶难度档：敌强 +25%、敌方初始护盾 +6、每层起始敌意 +10。',
  },
  {
    id: 'relic_start_bronze_ruler',
    order: 28,
    reward: { kind: 'starting_relic', relicId: 'relic_bronze_ruler' },
    condition: { kind: 'codex_bound_count', count: 16 },
    title: '青铜镇尺',
    conditionLabel: '兽谱累计入谱 16 种夜兽',
    detail: '开局遗物（普通·战斗）：每战开场首发获得 14 点护盾，全队直接伤害降低 15%（引爆结算不受此减成；多件直伤减成叠加至多 -75% / ×0.25）。',
  },
  {
    id: 'relic_start_echo_bell',
    order: 30,
    reward: { kind: 'starting_relic', relicId: 'relic_echo_bell' },
    condition: { kind: 'codex_bound_count', count: 20 },
    title: '裂檐铜铎',
    conditionLabel: '兽谱累计入谱 20 种夜兽',
    detail: '开局遗物（罕见·战斗）：幽鸣族回声余响额外放大 60%（多件回声增幅叠加至多 +200% / ×3.00），结契成功率降低 1%（多件结契减成叠加至多 -50%，最终结契率保底 5%）。',
  },
  {
    id: 'starter_corrode_abyss',
    order: 32,
    reward: { kind: 'starter_species', speciesId: 'corrode_abyss' },
    condition: { kind: 'clan_bound_count', clan: 'corrode', count: 6 },
    title: '渊蚀兽',
    conditionLabel: '蚀渊族入谱 6 种夜兽',
    detail: '蚀渊族·水·稀有：开场 8 点护盾，回合末自动续蚀保层，专精全阵铺蚀压弱并托起队友引爆。',
  },
  {
    id: 'starter_seal_script',
    order: 33,
    reward: { kind: 'starter_species', speciesId: 'seal_script' },
    condition: { kind: 'clan_bound_count', clan: 'seal', count: 6 },
    title: '篆印兽',
    conditionLabel: '刻印族入谱 6 种夜兽',
    detail: '刻印族·金·稀有：全谱第一速（19 速）与开场 22 点厚盾，先手封能压制首领。',
  },
  {
    id: 'starter_echo_chime',
    order: 34,
    reward: { kind: 'starter_species', speciesId: 'echo_chime' },
    condition: { kind: 'clan_bound_count', clan: 'echo', count: 6 },
    title: '磬鸣兽',
    conditionLabel: '幽鸣族入谱 6 种夜兽',
    detail: '幽鸣族·土·稀有：开场 4 点护盾，换阵入场震全阵并叠回声，高机动换位构筑核心。',
  },
  {
    id: 'starter_ember_kiln',
    order: 35,
    reward: { kind: 'starter_species', speciesId: 'ember_kiln' },
    condition: { kind: 'clan_bound_count', clan: 'ember', count: 6 },
    title: '窑烬兽',
    conditionLabel: '残薪族入谱 6 种夜兽',
    detail: '残薪族·土·稀有：开场 12 点护盾，擅借穿盾焚阵打出高额爆发。',
  },
  {
    id: 'relic_start_obsidian_jade',
    order: 40,
    reward: { kind: 'starting_relic', relicId: 'relic_obsidian_jade' },
    condition: { kind: 'codex_bound_count', count: 24 },
    title: '墨玉剑珌',
    conditionLabel: '兽谱累计入谱 24 种夜兽（初阶大礼里程碑）',
    detail: '开局遗物（稀有·战斗）：全队技能与引爆伤害提高 21%（多件伤害增幅叠加至多 +200% / ×3.00），最大气血上限降低 12%。',
  },

  // =========================================================================
  // Extended Progression — Wave 4 (Codex 26–34): 4 Extra Clan Commons + Mid-Tier Relic
  // =========================================================================
  {
    id: 'starter_corrode_ash',
    order: 42,
    reward: { kind: 'starter_species', speciesId: 'corrode_ash' },
    condition: { kind: 'codex_bound_count', count: 26 },
    title: '灰蚀兽',
    conditionLabel: '兽谱累计入谱 26 种夜兽',
    detail: '蚀渊族·火·普通：开场 8 点护盾，擅群铺腐蚀、降敌意并清蚀转虚弱，兼顾自凝护盾与稳步结契。',
  },
  {
    id: 'starter_seal_nail',
    order: 44,
    reward: { kind: 'starter_species', speciesId: 'seal_nail' },
    condition: { kind: 'codex_bound_count', count: 28 },
    title: '钉印兽',
    conditionLabel: '兽谱累计入谱 28 种夜兽',
    detail: '刻印族·金·普通：开场 6 点护盾，前排剥盾落印并借碎盾回能叠虚弱，专治重盾守卫。',
  },
  {
    id: 'relic_start_night_oil_lamp',
    order: 46,
    reward: { kind: 'starting_relic', relicId: 'relic_night_oil_lamp' },
    condition: { kind: 'codex_bound_count', count: 30 },
    title: '夜渡油灯',
    conditionLabel: '兽谱累计入谱 30 种夜兽（中阶入谱里程碑）',
    detail: '开局遗物（罕见·行夜提速）：每战开场全队额外获得 1 点充能（若上战充能归零则本战起手为 1 点，多件开场充能叠加至多 4/4），过层休整回血削减 7%（存活基础 20%、下限 0% 不扣血；倒地复苏同受影响，基础 25%、钳制 5%–75%）。',
  },
  {
    id: 'starter_echo_flint',
    order: 48,
    reward: { kind: 'starter_species', speciesId: 'echo_flint' },
    condition: { kind: 'codex_bound_count', count: 32 },
    title: '燧鸣兽',
    conditionLabel: '兽谱累计入谱 32 种夜兽',
    detail: '幽鸣族·火·普通：开场 6 点护盾，全阵铺回声与易伤，擅留层转虚弱并借回合末余鸣续叠。',
  },
  {
    id: 'starter_ember_chain',
    order: 50,
    reward: { kind: 'starter_species', speciesId: 'ember_chain' },
    condition: { kind: 'codex_bound_count', count: 34 },
    title: '链烬兽',
    conditionLabel: '兽谱累计入谱 34 种夜兽',
    detail: '残薪族·金·普通：开场 8 点护盾，燃血借薪全阵压弱挂易伤，兼备穿盾自愈与降敌意续航。',
  },

  // =========================================================================
  // Extended Progression — Wave 5 (Codex 36 & Clan 9): Advanced Relic + 4 Clan Uncommons
  // =========================================================================
  {
    id: 'relic_start_hush_talisman',
    order: 54,
    reward: { kind: 'starting_relic', relicId: 'relic_hush_talisman' },
    condition: { kind: 'codex_bound_count', count: 36 },
    title: '止息玉符',
    conditionLabel: '兽谱累计入谱 36 种夜兽（进阶入谱里程碑）',
    detail: '开局遗物（罕见·结契）：全队任意夜兽施加「虚弱」额外 +2 层（受 5 层上限约束），过层休整回血削减 9%（存活基础 20%、下限 0% 不扣血；倒地复苏同受影响，基础 25%、钳制 5%–75%）。',
  },
  {
    id: 'starter_corrode_mire',
    order: 56,
    reward: { kind: 'starter_species', speciesId: 'corrode_mire' },
    condition: { kind: 'clan_bound_count', clan: 'corrode', count: 9 },
    title: '泽蚀兽',
    conditionLabel: '蚀渊族入谱 9 种夜兽',
    detail: '蚀渊族·水·罕见：零伤全队护盾回血并降敌意，回合末自动润愈全阵，稳撑长线与结契节奏。',
  },
  {
    id: 'starter_seal_mirror',
    order: 57,
    reward: { kind: 'starter_species', speciesId: 'seal_mirror' },
    condition: { kind: 'clan_bound_count', clan: 'seal', count: 9 },
    title: '鉴印兽',
    conditionLabel: '刻印族入谱 9 种夜兽',
    detail: '刻印族·水·罕见：前排受创反落双印并回能，借留印引爆自愈缠斗，兼具安抚降敌意能力。',
  },
  {
    id: 'starter_echo_drum',
    order: 58,
    reward: { kind: 'starter_species', speciesId: 'echo_drum' },
    condition: { kind: 'clan_bound_count', clan: 'echo', count: 9 },
    title: '鼓鸣兽',
    conditionLabel: '幽鸣族入谱 9 种夜兽',
    detail: '幽鸣族·木·罕见：开场 16 点护盾，前排连擂叠鸣挂易伤并施双层封能，耗 2 充能可全阵震律清场。',
  },
  {
    id: 'starter_ember_lamp',
    order: 59,
    reward: { kind: 'starter_species', speciesId: 'ember_lamp' },
    condition: { kind: 'clan_bound_count', clan: 'ember', count: 9 },
    title: '盏烬兽',
    conditionLabel: '残薪族入谱 9 种夜兽',
    detail: '残薪族·火·罕见：开场 8 点护盾，无自损越排穿盾配回合末续薪，蓄足薪火即横扫全阵。',
  },

  // =========================================================================
  // Extended Progression — Wave 6 (Codex 42–48 & Clan 12): Half-Codex & Endgame Relics + 4 Clan Rares
  // =========================================================================
  {
    id: 'relic_start_incense_censer',
    order: 64,
    reward: { kind: 'starting_relic', relicId: 'relic_incense_censer' },
    condition: { kind: 'codex_bound_count', count: 42 },
    title: '沉香契炉',
    conditionLabel: '兽谱累计入谱 42 种夜兽（半谱里程碑）',
    detail: '开局遗物（稀有·结契）：结契成功率提高 22%（多件结契加成叠加至多 +50%，最终结契率钳制 5%–95%）且不折损攻防气血，入战敌方初始敌意 +24（未安抚时等效抵消 12% 结契率，净 +10%），宜配安抚敌意阵容。',
  },
  {
    id: 'starter_corrode_ruin',
    order: 68,
    reward: { kind: 'starter_species', speciesId: 'corrode_ruin' },
    condition: { kind: 'clan_bound_count', clan: 'corrode', count: 12 },
    title: '墟蚀兽',
    conditionLabel: '蚀渊族入谱 12 种夜兽',
    detail: '蚀渊族·土·稀有：开场 14 点护盾，回合末全阵续蚀保层，擅借留蚀化盾并全阵压弱固守前排。',
  },
  {
    id: 'starter_seal_cypress',
    order: 69,
    reward: { kind: 'starter_species', speciesId: 'seal_cypress' },
    condition: { kind: 'clan_bound_count', clan: 'seal', count: 12 },
    title: '柏印兽',
    conditionLabel: '刻印族入谱 12 种夜兽',
    detail: '刻印族·木·稀有：开场 12 点护盾，登场免费叠盾并向敌全阵落双印降敌意，耗 2 充能清印重击攻守兼备。',
  },
  {
    id: 'starter_echo_gong',
    order: 70,
    reward: { kind: 'starter_species', speciesId: 'echo_gong' },
    condition: { kind: 'clan_bound_count', clan: 'echo', count: 12 },
    title: '钲鸣兽',
    conditionLabel: '幽鸣族入谱 12 种夜兽',
    detail: '幽鸣族·金·稀有：17 速配开场 14 点护盾，先手全阵双层封能叠鸣，兼备越排双响与 2 充能震律收官。',
  },
  {
    id: 'starter_ember_kettle',
    order: 71,
    reward: { kind: 'starter_species', speciesId: 'ember_kettle' },
    condition: { kind: 'clan_bound_count', clan: 'ember', count: 12 },
    title: '釜烬兽',
    conditionLabel: '残薪族入谱 12 种夜兽',
    detail: '残薪族·水·稀有：开场 10 点护盾，主战回合末向全队渡薪（仅残薪族享薪火增伤）回血降敌意，耗 2 充能穿盾燃薪并挂双层封能。',
  },
  {
    id: 'relic_start_bastion_mail',
    order: 80,
    reward: { kind: 'starting_relic', relicId: 'relic_bastion_mail' },
    condition: { kind: 'codex_bound_count', count: 48 },
    title: '镇关铁铠',
    conditionLabel: '兽谱累计入谱 48 种夜兽（终局入谱里程碑）',
    detail: '开局遗物（稀有·行夜铁壁）：全队最大气血上限提高 18% 且保留完整直伤与过层休整，结契成功率降低 24%（多件结契减成叠加至多 -50%，最终结契率保底 5%）。',
  },
]);
