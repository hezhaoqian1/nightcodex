/**
 * Sanctuary / 归灯亭 Hub & Meta-Progression Unlock Table for Nightcodex (夜谱).
 *
 * Authoritative content definition consumed by `CONTENT_PACK` (`src/data/content-pack.ts`),
 * evaluated purely in integers by `src/save/progression.ts` (`evaluateMetaProgress`), and
 * presented read-only by the Sanctuary Hub UI.
 *
 * Design & Pacing Targets (calibrated via N=200 multi-run campaigns; see `docs/UNLOCKS.md`):
 * - 3 Run-1 default starters (echo_eave / corrode_moss / ember_candle) + 9 unlockable starters
 *   = 12 balanced starters across all 4 clans (exact 1 Common + 1 Uncommon + 1 Rare per clan).
 * - 5 unlockable starting relics spanning dungeon / bond / combat archetypes (codex 6 / 10 / 16 / 20 / 24).
 * - 3 difficulty tiers: standard (default), ashen (codex 12), abyssal (first 5-floor clear).
 * - Smooth 3~5 runs per unlock cadence (Ordinary +25% hunt: avg 3.00 runs/unlock, Run-1 avg 0.34,
 *   median max drought 7 runs < 10; Conservative raw sim.ts 0% extra hunt: avg 4.31 runs/unlock).
 */

import type { DifficultyDef, UnlockRuleDef } from '../sim/index';

export const SANCTUARY_DEFAULT_STARTER_SPECIES_IDS = [
  'echo_eave',
  'corrode_moss',
  'ember_candle',
] as const;

export const SANCTUARY_DIFFICULTIES: readonly DifficultyDef[] = [
  {
    id: 'standard',
    order: 1,
    name: '常规夜行',
    description: '标准遗迹巡行强度，适合稳步结契与熟悉各族配合。',
    enemyScaleBp: 10000,
    enemyExtraShield: 0,
    floorHostilityStart: 0,
  },
  {
    id: 'ashen',
    order: 2,
    name: '灰烬深夜',
    description: '敌阵战力提升 12%，每战敌方额外获得 3 点初始护盾且每层起始敌意 +5。',
    enemyScaleBp: 11200,
    enemyExtraShield: 3,
    floorHostilityStart: 5,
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
    badgeLabel: '敌强 +25%',
  },
];

export const SANCTUARY_UNLOCK_RULES: readonly UnlockRuleDef[] = [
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
  // Early Progression (Runs ~2–10): 4th Clan Starter + First Relics + Clan Uncommons
  // =========================================================================
  {
    id: 'starter_seal_stele',
    order: 10,
    reward: { kind: 'starter_species', speciesId: 'seal_stele' },
    condition: { kind: 'codex_bound_count', count: 5 },
    title: '碑印兽',
    conditionLabel: '兽谱累计入谱 5 种夜兽',
    detail: '刻印族·土·普通：开场 22 点厚盾与回合末续盾，补齐四族开局防线选择。',
  },
  {
    id: 'relic_start_night_lantern',
    order: 12,
    reward: { kind: 'starting_relic', relicId: 'relic_night_lantern' },
    condition: { kind: 'codex_bound_count', count: 6 },
    title: '夜巡竹灯',
    conditionLabel: '兽谱累计入谱 6 种夜兽',
    detail: '开局遗物（普通·行夜探路）：探索视野 +1、撤退敌意增幅减半，专精探图避强；入战初始敌意 +5。',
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
    detail: '开局遗物（普通·结契）：结契成功率 +18%，全队直接伤害降低 17%（引爆结算不受此减成）。',
  },
  {
    id: 'difficulty_ashen',
    order: 22,
    reward: { kind: 'difficulty', difficultyId: 'ashen' },
    condition: { kind: 'codex_bound_count', count: 12 },
    title: '灰烬深夜',
    conditionLabel: '兽谱累计入谱 12 种夜兽',
    detail: '深夜试炼档：敌强 +12%、敌方初始护盾 +3、每层起始敌意 +5。',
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
    detail: '开局遗物（普通·战斗）：每战开场首发获得 14 点护盾，全队直接伤害降低 14%（引爆结算不受此减成）。',
  },
  {
    id: 'relic_start_echo_bell',
    order: 30,
    reward: { kind: 'starting_relic', relicId: 'relic_echo_bell' },
    condition: { kind: 'codex_bound_count', count: 20 },
    title: '裂檐铜铎',
    conditionLabel: '兽谱累计入谱 20 种夜兽',
    detail: '开局遗物（罕见·战斗）：幽鸣族回声余响额外放大 60%，结契成功率降低 1%。',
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
    conditionLabel: '兽谱累计入谱 24 种夜兽（三分之一入谱里程碑）',
    detail: '开局遗物（稀有·战斗）：全队技能与引爆伤害提高 21%，最大气血上限降低 12%。',
  },
];
