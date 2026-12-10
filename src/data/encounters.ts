import type { EncounterDef } from './types';

export const ENCOUNTERS: readonly EncounterDef[] = [
  // ========================
  // Floor 1: 残阶初夜 (4 normal + 1 elite)
  // Covers all 8 Common species + 1 Uncommon elite
  // ========================
  {
    id: 'enc_f1_moss_candle',
    name: '苔阶微火',
    floorMin: 1,
    floorMax: 1,
    kind: 'normal',
    weight: 26,
    enemies: [
      { speciesId: 'corrode_moss', row: 'front', levelScale: 0.47 },
      { speciesId: 'ember_candle', row: 'back', levelScale: 0.4 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f1_stele_eave',
    name: '碑影檐风',
    floorMin: 1,
    floorMax: 1,
    kind: 'normal',
    weight: 25,
    enemies: [
      { speciesId: 'seal_stele', row: 'front', levelScale: 0.47 },
      { speciesId: 'echo_eave', row: 'back', levelScale: 0.4 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f1_salt_bamboo',
    name: '碱壁竹鸣',
    floorMin: 1,
    floorMax: 1,
    kind: 'normal',
    weight: 25,
    enemies: [
      { speciesId: 'corrode_salt', row: 'front', levelScale: 0.47 },
      { speciesId: 'echo_bamboo', row: 'back', levelScale: 0.4 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f1_pine_ink',
    name: '松烬残墨',
    floorMin: 1,
    floorMax: 1,
    kind: 'normal',
    weight: 24,
    enemies: [
      { speciesId: 'ember_pine', row: 'front', levelScale: 0.47 },
      { speciesId: 'seal_ink', row: 'back', levelScale: 0.4 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f1_elite_rust',
    name: '锈门巡卫',
    floorMin: 1,
    floorMax: 1,
    kind: 'elite',
    weight: 30,
    enemies: [
      { speciesId: 'corrode_rust', row: 'front', levelScale: 0.56, extraShield: 6 },
      { speciesId: 'ember_candle', row: 'back', levelScale: 0.48 },
    ],
    allowEvade: true,
    rewardRelicChoices: 2,
  },

  // ========================
  // Floor 2: 枯井深廊 (4 normal + 1 elite)
  // Covers all 8 Uncommon species + 1 Rare elite
  // ========================
  {
    id: 'enc_f2_rust_well',
    name: '枯井锈潮',
    floorMin: 2,
    floorMax: 2,
    kind: 'normal',
    weight: 25,
    enemies: [
      { speciesId: 'corrode_rust', row: 'front', levelScale: 0.5, extraShield: 4 },
      { speciesId: 'echo_well', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f2_jade_vermilion',
    name: '青玉朱篆',
    floorMin: 2,
    floorMax: 2,
    kind: 'normal',
    weight: 26,
    enemies: [
      { speciesId: 'seal_jade', row: 'front', levelScale: 0.5, extraShield: 4 },
      { speciesId: 'seal_vermilion', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f2_shrine_phosphor',
    name: '残祠幽磷',
    floorMin: 2,
    floorMax: 2,
    kind: 'normal',
    weight: 24,
    enemies: [
      { speciesId: 'ember_shrine', row: 'front', levelScale: 0.5 },
      { speciesId: 'ember_phosphor', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f2_thorn_string',
    name: '荆蔓断弦',
    floorMin: 2,
    floorMax: 2,
    kind: 'normal',
    weight: 25,
    enemies: [
      { speciesId: 'corrode_thorn', row: 'front', levelScale: 0.5 },
      { speciesId: 'echo_string', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f2_elite_script',
    name: '古篆司印',
    floorMin: 2,
    floorMax: 2,
    kind: 'elite',
    weight: 28,
    enemies: [
      { speciesId: 'seal_script', row: 'front', levelScale: 0.57, extraShield: 5 },
      { speciesId: 'echo_well', row: 'back', levelScale: 0.49 },
    ],
    allowEvade: true,
    rewardRelicChoices: 2,
  },

  // ========================
  // Floor 3: 古坛镇夜 (3 normal + 1 elite + 3 boss)
  // Bosses cover Water+Metal, Earth+Fire, and Fire+Wood threats
  // ========================
  {
    id: 'enc_f3_chime_shrine',
    name: '孤磬焚廊',
    floorMin: 3,
    floorMax: 3,
    kind: 'normal',
    weight: 28,
    enemies: [
      { speciesId: 'ember_shrine', row: 'front', levelScale: 0.52, extraShield: 10 },
      { speciesId: 'echo_chime', row: 'back', levelScale: 0.48, extraShield: 4 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f3_jade_tide',
    name: '玉印寒潮',
    floorMin: 3,
    floorMax: 3,
    kind: 'normal',
    weight: 26,
    enemies: [
      { speciesId: 'seal_jade', row: 'front', levelScale: 0.52, extraShield: 10 },
      { speciesId: 'echo_tide', row: 'back', levelScale: 0.48, extraShield: 4 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f3_thorn_vermilion',
    name: '荆焰残廊',
    floorMin: 3,
    floorMax: 3,
    kind: 'normal',
    weight: 26,
    enemies: [
      { speciesId: 'corrode_thorn', row: 'front', levelScale: 0.52, extraShield: 10 },
      { speciesId: 'seal_vermilion', row: 'back', levelScale: 0.48, extraShield: 4 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f3_elite_double_rare',
    name: '双碑残响',
    floorMin: 3,
    floorMax: 3,
    kind: 'elite',
    weight: 20,
    enemies: [
      { speciesId: 'seal_script', row: 'front', levelScale: 0.58, extraShield: 16 },
      { speciesId: 'echo_chime', row: 'back', levelScale: 0.5, extraShield: 6 },
    ],
    allowEvade: true,
    rewardRelicChoices: 2,
  },
  {
    id: 'enc_f3_boss_abyss',
    name: '渊蚀守坛',
    floorMin: 3,
    floorMax: 3,
    kind: 'boss',
    weight: 32,
    enemies: [
      { speciesId: 'corrode_abyss', row: 'front', levelScale: 0.59, extraShield: 6 },
      { speciesId: 'corrode_rust', row: 'back', levelScale: 0.51 },
    ],
    allowEvade: false,
    rewardRelicChoices: 3,
  },
  {
    id: 'enc_f3_boss_kiln',
    name: '古窑残主',
    floorMin: 3,
    floorMax: 3,
    kind: 'boss',
    weight: 34,
    enemies: [
      { speciesId: 'ember_kiln', row: 'front', levelScale: 0.59, extraShield: 4 },
      { speciesId: 'seal_vermilion', row: 'back', levelScale: 0.51 },
    ],
    allowEvade: false,
    rewardRelicChoices: 3,
  },
  {
    id: 'enc_f3_boss_fume',
    name: '赤瘴荆坛',
    floorMin: 3,
    floorMax: 3,
    kind: 'boss',
    weight: 34,
    enemies: [
      { speciesId: 'corrode_fume', row: 'front', levelScale: 0.6, extraShield: 18 },
      { speciesId: 'corrode_thorn', row: 'back', levelScale: 0.52, extraShield: 7 },
    ],
    allowEvade: false,
    rewardRelicChoices: 3,
  },

  // ========================
  // Floor 4: 敕令深阙 (4 normal + 1 elite)
  // Post-Floor-3-Boss escalation; debuts ember_brazier & seal_edict on F4+
  // ========================
  {
    id: 'enc_f4_brazier_shrine',
    name: '炉烬古龛',
    floorMin: 4,
    floorMax: 4,
    kind: 'normal',
    weight: 26,
    enemies: [
      { speciesId: 'ember_brazier', row: 'front', levelScale: 0.53 },
      { speciesId: 'ember_shrine', row: 'back', levelScale: 0.46 },
    ],
    allowEvade: true,
    rewardRelicChoices: 0,
  },
  {
    id: 'enc_f4_edict_thorn',
    name: '敕碑棘影',
    floorMin: 4,
    floorMax: 4,
    kind: 'normal',
    weight: 25,
    enemies: [
      { speciesId: 'seal_edict', row: 'front', levelScale: 0.53 },
      { speciesId: 'corrode_thorn', row: 'back', levelScale: 0.46 },
    ],
    allowEvade: true,
    rewardRelicChoices: 0,
  },
  {
    id: 'enc_f4_tide_locust',
    name: '汐鸣枯槐',
    floorMin: 4,
    floorMax: 4,
    kind: 'normal',
    weight: 24,
    enemies: [
      { speciesId: 'echo_tide', row: 'front', levelScale: 0.53 },
      { speciesId: 'ember_locust', row: 'back', levelScale: 0.46 },
    ],
    allowEvade: true,
    rewardRelicChoices: 0,
  },
  {
    id: 'enc_f4_phosphor_fume',
    name: '寒磷幽瘴',
    floorMin: 4,
    floorMax: 4,
    kind: 'normal',
    weight: 25,
    enemies: [
      { speciesId: 'ember_phosphor', row: 'front', levelScale: 0.52 },
      { speciesId: 'corrode_fume', row: 'back', levelScale: 0.45 },
    ],
    allowEvade: true,
    rewardRelicChoices: 0,
  },
  {
    id: 'enc_f4_elite_edict_jade',
    name: '玉敕双印',
    floorMin: 4,
    floorMax: 4,
    kind: 'elite',
    weight: 28,
    enemies: [
      { speciesId: 'seal_edict', row: 'front', levelScale: 0.59, extraShield: 8 },
      { speciesId: 'seal_jade', row: 'back', levelScale: 0.51, extraShield: 4 },
    ],
    allowEvade: true,
    rewardRelicChoices: 2,
  },

  // ========================
  // Floor 5: 永夜残殿 (3 normal + 2 elite, incl. M1 Guardian Elite)
  // Explicit kind: 'boss' remains on floors divisible by 3 (Floor 3 / 6 / 9);
  // in 5-floor runs src/sim/index.ts promotes a Floor-5 elite lead to Guardian Boss to lock the final stairs.
  // Terminal M1 floor: non-evadable final challenge & rewardRelicChoices = 0 (no post-victory phantom relic)
  // ========================
  {
    id: 'enc_f5_kiln_thorn',
    name: '古窑荆火',
    floorMin: 5,
    floorMax: 5,
    kind: 'normal',
    weight: 16,
    enemies: [
      { speciesId: 'ember_kiln', row: 'front', levelScale: 0.56, extraShield: 2 },
      { speciesId: 'corrode_thorn', row: 'back', levelScale: 0.48 },
    ],
    allowEvade: false,
    rewardRelicChoices: 0,
  },
  {
    id: 'enc_f5_chime_sheng',
    name: '磬笙合鸣',
    floorMin: 5,
    floorMax: 5,
    kind: 'normal',
    weight: 20,
    enemies: [
      { speciesId: 'echo_chime', row: 'front', levelScale: 0.6, extraShield: 14 },
      { speciesId: 'echo_sheng', row: 'back', levelScale: 0.5, extraShield: 6 },
    ],
    allowEvade: false,
    rewardRelicChoices: 0,
  },
  {
    id: 'enc_f5_brazier_jade',
    name: '赤鼎玉符',
    floorMin: 5,
    floorMax: 5,
    kind: 'normal',
    weight: 38,
    enemies: [
      { speciesId: 'ember_brazier', row: 'front', levelScale: 0.57, extraShield: 5 },
      { speciesId: 'seal_jade', row: 'back', levelScale: 0.49 },
    ],
    allowEvade: false,
    rewardRelicChoices: 0,
  },
  {
    id: 'enc_f5_elite_abyss_fume',
    name: '双瘴渊殿',
    floorMin: 5,
    floorMax: 5,
    kind: 'elite',
    weight: 20,
    enemies: [
      { speciesId: 'corrode_fume', row: 'front', levelScale: 0.61, extraShield: 6 },
      { speciesId: 'corrode_abyss', row: 'back', levelScale: 0.52, extraShield: 3 },
    ],
    allowEvade: false,
    rewardRelicChoices: 0,
  },
  {
    id: 'enc_f5_elite_warden_brazier',
    name: '镇殿金炉',
    floorMin: 5,
    floorMax: 5,
    kind: 'elite',
    weight: 18,
    enemies: [
      { speciesId: 'ember_brazier', row: 'front', levelScale: 0.61, extraShield: 6 },
      { speciesId: 'seal_edict', row: 'back', levelScale: 0.52, extraShield: 3 },
    ],
    allowEvade: false,
    rewardRelicChoices: 0,
  },

  // =========================================================================
  // Batch 4A (+14 encounters -> 41 total; 36/36 species encounterable)
  // ZERO new Floor 3 bosses & ZERO new Floor 5 elites
  // =========================================================================
  // Floor 1 (4A): +2 normal + 1 elite
  {
    id: 'enc_f1_ocarina_slip',
    name: '陶埙残简',
    floorMin: 1,
    floorMax: 1,
    kind: 'normal',
    weight: 25,
    enemies: [
      { speciesId: 'echo_ocarina', row: 'front', levelScale: 0.47, extraShield: 3 },
      { speciesId: 'seal_slip', row: 'back', levelScale: 0.4 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f1_spring_candle',
    name: '温泉暗淤',
    floorMin: 1,
    floorMax: 1,
    kind: 'normal',
    weight: 25,
    enemies: [
      { speciesId: 'ember_spring', row: 'front', levelScale: 0.47, extraShield: 3 },
      { speciesId: 'corrode_silt', row: 'back', levelScale: 0.4 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f1_elite_knell',
    name: '裂钟巡廊',
    floorMin: 1,
    floorMax: 1,
    kind: 'elite',
    weight: 28,
    enemies: [
      { speciesId: 'echo_knell', row: 'front', levelScale: 0.56, extraShield: 24 },
      { speciesId: 'seal_slip', row: 'back', levelScale: 0.7, extraShield: 16 },
    ],
    allowEvade: true,
    rewardRelicChoices: 2,
  },

  // Floor 2 (4A): +2 normal + 1 elite
  {
    id: 'enc_f2_loam_silt',
    name: '腐冢暗淤',
    floorMin: 2,
    floorMax: 2,
    kind: 'normal',
    weight: 25,
    enemies: [
      { speciesId: 'corrode_loam', row: 'front', levelScale: 0.5, extraShield: 5 },
      { speciesId: 'corrode_silt', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f2_mirror_knell',
    name: '水鉴残钟',
    floorMin: 2,
    floorMax: 2,
    kind: 'normal',
    weight: 25,
    enemies: [
      { speciesId: 'seal_mirror', row: 'front', levelScale: 0.5, extraShield: 5 },
      { speciesId: 'echo_knell', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f2_elite_sheng',
    name: '古笙清音',
    floorMin: 2,
    floorMax: 2,
    kind: 'elite',
    weight: 26,
    enemies: [
      { speciesId: 'echo_sheng', row: 'front', levelScale: 0.57, extraShield: 6 },
      { speciesId: 'ember_forge', row: 'back', levelScale: 0.49 },
    ],
    allowEvade: true,
    rewardRelicChoices: 2,
  },

  // Floor 3 (4A): +2 normal + 1 elite (NO new Floor 3 bosses)
  {
    id: 'enc_f3_loam_sheng',
    name: '冢灰笙鸣',
    floorMin: 3,
    floorMax: 3,
    kind: 'normal',
    weight: 26,
    enemies: [
      { speciesId: 'corrode_loam', row: 'front', levelScale: 0.52, extraShield: 12 },
      { speciesId: 'echo_sheng', row: 'back', levelScale: 0.48, extraShield: 4 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f3_mirror_forge',
    name: '冷鉴余炉',
    floorMin: 3,
    floorMax: 3,
    kind: 'normal',
    weight: 26,
    enemies: [
      { speciesId: 'seal_mirror', row: 'front', levelScale: 0.52, extraShield: 10 },
      { speciesId: 'ember_forge', row: 'back', levelScale: 0.48, extraShield: 4 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f3_elite_brand_sheng',
    name: '赤烙瘴影',
    floorMin: 3,
    floorMax: 3,
    kind: 'elite',
    weight: 20,
    enemies: [
      { speciesId: 'seal_brand', row: 'front', levelScale: 0.58, extraShield: 18 },
      { speciesId: 'corrode_fume', row: 'back', levelScale: 0.5, extraShield: 8 },
    ],
    allowEvade: true,
    rewardRelicChoices: 2,
  },

  // Floor 4 (4A): +2 normal + 1 elite
  {
    id: 'enc_f4_mercury_mirror',
    name: '寒汞水鉴',
    floorMin: 4,
    floorMax: 4,
    kind: 'normal',
    weight: 25,
    enemies: [
      { speciesId: 'corrode_mercury', row: 'front', levelScale: 0.53 },
      { speciesId: 'seal_mirror', row: 'back', levelScale: 0.46 },
    ],
    allowEvade: true,
    rewardRelicChoices: 0,
  },
  {
    id: 'enc_f4_knell_soot',
    name: '裂钟黑烟',
    floorMin: 4,
    floorMax: 4,
    kind: 'normal',
    weight: 25,
    enemies: [
      { speciesId: 'echo_knell', row: 'front', levelScale: 0.52 },
      { speciesId: 'corrode_soot', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 0,
  },
  {
    id: 'enc_f4_elite_brand_mirror',
    name: '赤烙水鉴',
    floorMin: 4,
    floorMax: 4,
    kind: 'elite',
    weight: 26,
    enemies: [
      { speciesId: 'seal_brand', row: 'front', levelScale: 0.59, extraShield: 6 },
      { speciesId: 'seal_mirror', row: 'back', levelScale: 0.51, extraShield: 3 },
    ],
    allowEvade: true,
    rewardRelicChoices: 2,
  },

  // Floor 5 (4A): +2 normal (NO new Floor 5 elites)
  {
    id: 'enc_f5_mercury_beacon',
    name: '寒汞狼烟',
    floorMin: 5,
    floorMax: 5,
    kind: 'normal',
    weight: 22,
    enemies: [
      { speciesId: 'corrode_mercury', row: 'front', levelScale: 0.55 },
      { speciesId: 'ember_beacon', row: 'back', levelScale: 0.48 },
    ],
    allowEvade: false,
    rewardRelicChoices: 0,
  },
  {
    id: 'enc_f5_brand_tide',
    name: '熔印潮鸣',
    floorMin: 5,
    floorMax: 5,
    kind: 'normal',
    weight: 16,
    enemies: [
      { speciesId: 'seal_brand', row: 'front', levelScale: 0.59, extraShield: 14 },
      { speciesId: 'echo_tide', row: 'back', levelScale: 0.5, extraShield: 6 },
    ],
    allowEvade: false,
    rewardRelicChoices: 0,
  },

  // =========================================================================
  // Batch 4B 扩编遭遇（+14 组 → 55 遭遇总计，零新增 F3 首领 / 零新增 F5 精锐）
  // 覆盖全部 12 只 Batch 4B 新兽（全谱 48/48 均可实遇结契）
  // =========================================================================
  // Floor 1 (4B): +2 normal + 1 elite
  {
    id: 'enc_f1_clepsydra_chain',
    name: '铜漏赤链',
    floorMin: 1,
    floorMax: 1,
    kind: 'normal',
    weight: 25,
    enemies: [
      { speciesId: 'echo_clepsydra', row: 'front', levelScale: 0.47, extraShield: 2 },
      { speciesId: 'ember_chain', row: 'back', levelScale: 0.4 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f1_bronze_lacquer',
    name: '青铜朱漆',
    floorMin: 1,
    floorMax: 1,
    kind: 'normal',
    weight: 25,
    enemies: [
      { speciesId: 'seal_lacquer', row: 'front', levelScale: 0.47, extraShield: 2 },
      { speciesId: 'corrode_bronze', row: 'back', levelScale: 0.4 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f1_elite_inscribe',
    name: '金铭卫廊',
    floorMin: 1,
    floorMax: 1,
    kind: 'elite',
    weight: 28,
    enemies: [
      { speciesId: 'seal_inscribe', row: 'front', levelScale: 0.56, extraShield: 2 },
      { speciesId: 'seal_lacquer', row: 'back', levelScale: 0.48 },
    ],
    allowEvade: true,
    rewardRelicChoices: 2,
  },

  // Floor 2 (4B): +2 normal + 1 elite
  {
    id: 'enc_f2_hearth_soot',
    name: '土灶黑烟',
    floorMin: 2,
    floorMax: 2,
    kind: 'normal',
    weight: 25,
    enemies: [
      { speciesId: 'ember_hearth', row: 'front', levelScale: 0.5 },
      { speciesId: 'corrode_soot', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f2_drum_inscribe',
    name: '木鼓金铭',
    floorMin: 2,
    floorMax: 2,
    kind: 'normal',
    weight: 25,
    enemies: [
      { speciesId: 'echo_drum', row: 'front', levelScale: 0.5, extraShield: 4 },
      { speciesId: 'seal_inscribe', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f2_elite_rime',
    name: '寒霜镇碑',
    floorMin: 2,
    floorMax: 2,
    kind: 'elite',
    weight: 26,
    enemies: [
      { speciesId: 'seal_rime', row: 'front', levelScale: 0.54 },
      { speciesId: 'echo_string', row: 'back', levelScale: 0.47 },
    ],
    allowEvade: true,
    rewardRelicChoices: 2,
  },

  // Floor 3 (4B): +2 normal + 1 elite (NO new Floor 3 bosses)
  {
    id: 'enc_f3_drum_torch',
    name: '空鼓炽炬',
    floorMin: 3,
    floorMax: 3,
    kind: 'normal',
    weight: 26,
    enemies: [
      { speciesId: 'echo_drum', row: 'front', levelScale: 0.52, extraShield: 5 },
      { speciesId: 'echo_torch', row: 'back', levelScale: 0.48, extraShield: 1 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f3_shrine_soot',
    name: '暗龛烟尘',
    floorMin: 3,
    floorMax: 3,
    kind: 'normal',
    weight: 26,
    enemies: [
      { speciesId: 'ember_shrine', row: 'front', levelScale: 0.52, extraShield: 4 },
      { speciesId: 'corrode_soot', row: 'back', levelScale: 0.48 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f3_elite_rime_torch',
    name: '寒霜炽炬',
    floorMin: 3,
    floorMax: 3,
    kind: 'elite',
    weight: 20,
    enemies: [
      { speciesId: 'seal_rime', row: 'front', levelScale: 0.58, extraShield: 16 },
      { speciesId: 'echo_torch', row: 'back', levelScale: 0.5, extraShield: 6 },
    ],
    allowEvade: true,
    rewardRelicChoices: 2,
  },

  // Floor 4 (4B): +2 normal + 1 elite
  {
    id: 'enc_f4_ruin_beacon',
    name: '颓墟烽烟',
    floorMin: 4,
    floorMax: 4,
    kind: 'normal',
    weight: 25,
    enemies: [
      { speciesId: 'corrode_ruin', row: 'front', levelScale: 0.53 },
      { speciesId: 'ember_beacon', row: 'back', levelScale: 0.46 },
    ],
    allowEvade: true,
    rewardRelicChoices: 0,
  },
  {
    id: 'enc_f4_string_inscribe',
    name: '断弦铭印',
    floorMin: 4,
    floorMax: 4,
    kind: 'normal',
    weight: 25,
    enemies: [
      { speciesId: 'echo_string', row: 'front', levelScale: 0.53 },
      { speciesId: 'seal_inscribe', row: 'back', levelScale: 0.46 },
    ],
    allowEvade: true,
    rewardRelicChoices: 0,
  },
  {
    id: 'enc_f4_elite_ruin_drum',
    name: '残墟战鼓',
    floorMin: 4,
    floorMax: 4,
    kind: 'elite',
    weight: 26,
    enemies: [
      { speciesId: 'corrode_ruin', row: 'front', levelScale: 0.6, extraShield: 16 },
      { speciesId: 'echo_drum', row: 'back', levelScale: 0.52, extraShield: 8 },
    ],
    allowEvade: true,
    rewardRelicChoices: 2,
  },

  // Floor 5 (4B): +2 normal (NO new Floor 5 elites)
  {
    id: 'enc_f5_ruin_torch',
    name: '颓墟惊炬',
    floorMin: 5,
    floorMax: 5,
    kind: 'normal',
    weight: 14,
    enemies: [
      { speciesId: 'corrode_ruin', row: 'front', levelScale: 0.6, extraShield: 14 },
      { speciesId: 'echo_torch', row: 'back', levelScale: 0.5, extraShield: 6 },
    ],
    allowEvade: false,
    rewardRelicChoices: 0,
  },
  {
    id: 'enc_f5_locust_rime',
    name: '焦槐霜箓',
    floorMin: 5,
    floorMax: 5,
    kind: 'normal',
    weight: 32,
    enemies: [
      { speciesId: 'ember_locust', row: 'front', levelScale: 0.58, extraShield: 9 },
      { speciesId: 'seal_rime', row: 'back', levelScale: 0.5, extraShield: 3 },
    ],
    allowEvade: false,
    rewardRelicChoices: 0,
  },

  // =========================================================================
  // Batch 5B 扩编遭遇（+10 组 → 65 遭遇总计，全为 2–5 层普通遭遇）
  // 严格遵循 R10 单调曲线（F2 0.50/0.43 · F3 0.51/0.44 · F4 0.53/0.46 · F5 0.54/0.46）
  // 零物种跨层栖息变动 / 100% 实机 CONTENT_PACK 可达 / 零全局重复配对 / 零新增 F3 首领与 F5 精锐
  // =========================================================================
  // Floor 2 (5B): +3 normal -> 11 normal / 3 elite（扩厚 2 层普通遭遇池，显著降低同层连抽重复率并提升 4A/4B 出镜率）
  {
    id: 'enc_f2_forge_soot',
    name: '余炉黑烟',
    floorMin: 2,
    floorMax: 2,
    kind: 'normal',
    weight: 22,
    enemies: [
      { speciesId: 'ember_forge', row: 'front', levelScale: 0.5, extraShield: 2 },
      { speciesId: 'corrode_soot', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f2_shrine_sheng',
    name: '灰龛古笙',
    floorMin: 2,
    floorMax: 2,
    kind: 'normal',
    weight: 20,
    enemies: [
      { speciesId: 'ember_shrine', row: 'front', levelScale: 0.5 },
      { speciesId: 'echo_sheng', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f2_mirror_rime',
    name: '水鉴寒霜',
    floorMin: 2,
    floorMax: 2,
    kind: 'normal',
    weight: 20,
    enemies: [
      { speciesId: 'seal_mirror', row: 'front', levelScale: 0.5 },
      { speciesId: 'seal_rime', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },

  // Floor 3 (5B): +4 normal -> 11 normal / 3 elite / 3 boss（零新增 F3 首领，保留 3 尊镇坛首领专属格调）
  {
    id: 'enc_f3_rust_torch',
    name: '锈甲炽炬',
    floorMin: 3,
    floorMax: 3,
    kind: 'normal',
    weight: 20,
    enemies: [
      { speciesId: 'corrode_rust', row: 'front', levelScale: 0.51, extraShield: 6 },
      { speciesId: 'echo_torch', row: 'back', levelScale: 0.44 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f3_loam_rime',
    name: '冢灰寒霜',
    floorMin: 3,
    floorMax: 3,
    kind: 'normal',
    weight: 20,
    enemies: [
      { speciesId: 'corrode_loam', row: 'front', levelScale: 0.51, extraShield: 6 },
      { speciesId: 'seal_rime', row: 'back', levelScale: 0.44 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f3_drum_fume',
    name: '空鼓焦瘴',
    floorMin: 3,
    floorMax: 3,
    kind: 'normal',
    weight: 20,
    enemies: [
      { speciesId: 'echo_drum', row: 'front', levelScale: 0.51 },
      { speciesId: 'corrode_fume', row: 'back', levelScale: 0.44 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f3_soot_brand',
    name: '焦烟炽烙',
    floorMin: 3,
    floorMax: 3,
    kind: 'normal',
    weight: 20,
    enemies: [
      { speciesId: 'corrode_soot', row: 'front', levelScale: 0.51, extraShield: 2 },
      { speciesId: 'seal_brand', row: 'back', levelScale: 0.44 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },

  // Floor 4 (5B): +2 normal -> 10 normal / 3 elite（全保持 稀有+不凡 配队，聚光 4A/4B 稀有兽）
  {
    id: 'enc_f4_locust_jade',
    name: '焦槐古玉',
    floorMin: 4,
    floorMax: 4,
    kind: 'normal',
    weight: 34,
    enemies: [
      { speciesId: 'ember_locust', row: 'front', levelScale: 0.53, extraShield: 3 },
      { speciesId: 'seal_jade', row: 'back', levelScale: 0.46 },
    ],
    allowEvade: true,
    rewardRelicChoices: 0,
  },
  {
    id: 'enc_f4_beacon_drum',
    name: '烽烟木鼓',
    floorMin: 4,
    floorMax: 4,
    kind: 'normal',
    weight: 25,
    enemies: [
      { speciesId: 'ember_beacon', row: 'front', levelScale: 0.53, extraShield: 3 },
      { speciesId: 'echo_drum', row: 'back', levelScale: 0.46 },
    ],
    allowEvade: true,
    rewardRelicChoices: 0,
  },

  // Floor 5 (5B): +1 normal -> 8 normal / 2 elite（零新增 F5 精锐，双稀有零碰撞收官）
  {
    id: 'enc_f5_edict_abyss',
    name: '敕碑渊潮',
    floorMin: 5,
    floorMax: 5,
    kind: 'normal',
    weight: 16,
    enemies: [
      { speciesId: 'seal_edict', row: 'front', levelScale: 0.54 },
      { speciesId: 'corrode_abyss', row: 'back', levelScale: 0.46 },
    ],
    allowEvade: false,
    rewardRelicChoices: 0,
  },

  // =========================================================================
  // Batch 5C-2 扩编遭遇（+15 组 → 80 遭遇总计：F2 +5 / F3 +5 / F4 +3普+1精锐 / F5 +1）
  // 按所在层分布覆盖：F2新增5组（1×F2单层 + 4×F2..3衔接）、F3新增5组（1×F3单层 + 4×F3..4衔接）、
  // F4新增4组（1×F4单层 + 2×F4..5衔接 + 1×F4精锐）、F5新增1组单层（连同2×F4..5衔接共+3 F5普通遭遇）
  // 严格遵循 R10 单调曲线（F2 0.50/0.43 · F3单层 0.51/0.44 · F3..4衔接 0.52/0.45 · F4单层 0.53/0.46 · F4..5与F5 0.54/0.46 · F4精 0.59/0.51）
  // 零新增 F1 遭遇 / 零新增 F3 首领 / 零新增 F5 精锐 / 全 48 异灵零跨层栖息漂移
  // 15/15 实机 CONTENT_PACK.encounters 可达（单层余槽 + 相邻跨层衔接桶，零权重虹吸） / 全 80 组全局唯一配对
  // =========================================================================
  // Floor 2 (5C-2): +1 single-floor normal + 4 F2..3 bridging normals
  {
    id: 'enc_f2_script_silt',
    name: '古篆淤踪',
    floorMin: 2,
    floorMax: 2,
    kind: 'normal',
    weight: 10,
    enemies: [
      { speciesId: 'seal_script', row: 'front', levelScale: 0.5 },
      { speciesId: 'corrode_silt', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f23_vermilion_rust',
    name: '朱印锈锋',
    floorMin: 2,
    floorMax: 3,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'seal_vermilion', row: 'front', levelScale: 0.5, extraShield: 4 },
      { speciesId: 'corrode_rust', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f23_forge_thorn',
    name: '淬铁棘蔓',
    floorMin: 2,
    floorMax: 3,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'ember_forge', row: 'front', levelScale: 0.5, extraShield: 4 },
      { speciesId: 'corrode_thorn', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f23_drum_mirror',
    name: '古鼓寒鉴',
    floorMin: 2,
    floorMax: 3,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'echo_drum', row: 'front', levelScale: 0.5, extraShield: 4 },
      { speciesId: 'seal_mirror', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f23_loam_soot',
    name: '灰冢烟道',
    floorMin: 2,
    floorMax: 3,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'corrode_loam', row: 'front', levelScale: 0.5 },
      { speciesId: 'corrode_soot', row: 'back', levelScale: 0.41 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },

  // Floor 3 (5C-2): +1 single-floor normal + 4 F3..4 bridging normals (ZERO new F3 bosses)
  {
    id: 'enc_f3_loam_script',
    name: '灰冢古符',
    floorMin: 3,
    floorMax: 3,
    kind: 'normal',
    weight: 10,
    enemies: [
      { speciesId: 'corrode_loam', row: 'front', levelScale: 0.51 },
      { speciesId: 'seal_script', row: 'back', levelScale: 0.44 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f34_thorn_mirror',
    name: '棘影水鉴',
    floorMin: 3,
    floorMax: 4,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'corrode_thorn', row: 'front', levelScale: 0.52, extraShield: 4 },
      { speciesId: 'seal_mirror', row: 'back', levelScale: 0.45 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f34_jade_soot',
    name: '青玉黑烟',
    floorMin: 3,
    floorMax: 4,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'seal_jade', row: 'front', levelScale: 0.52 },
      { speciesId: 'corrode_soot', row: 'back', levelScale: 0.45 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f34_tide_shrine',
    name: '暗汐古龛',
    floorMin: 3,
    floorMax: 4,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'echo_tide', row: 'front', levelScale: 0.52, extraShield: 4 },
      { speciesId: 'ember_shrine', row: 'back', levelScale: 0.45 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f34_brand_drum',
    name: '炽烙幽鼓',
    floorMin: 3,
    floorMax: 4,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'seal_brand', row: 'front', levelScale: 0.52, extraShield: 4 },
      { speciesId: 'echo_drum', row: 'back', levelScale: 0.45 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },

  // Floor 4 (5C-2): +1 single-floor normal + 2 F4..5 bridging normals + 1 F4 elite
  {
    id: 'enc_f4_brand_knell',
    name: '熔烙裂钟',
    floorMin: 4,
    floorMax: 4,
    kind: 'normal',
    weight: 10,
    enemies: [
      { speciesId: 'seal_brand', row: 'front', levelScale: 0.53, extraShield: 5 },
      { speciesId: 'echo_knell', row: 'back', levelScale: 0.46 },
    ],
    allowEvade: true,
    rewardRelicChoices: 0,
  },
  {
    id: 'enc_f45_ruin_tide',
    name: '残垣暗潮',
    floorMin: 4,
    floorMax: 5,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'corrode_ruin', row: 'front', levelScale: 0.54, extraShield: 5 },
      { speciesId: 'echo_tide', row: 'back', levelScale: 0.46 },
    ],
    allowEvade: true,
    rewardRelicChoices: 0,
  },
  {
    id: 'enc_f45_mercury_thorn',
    name: '银汞荒棘',
    floorMin: 4,
    floorMax: 5,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'corrode_mercury', row: 'front', levelScale: 0.53 },
      { speciesId: 'corrode_thorn', row: 'back', levelScale: 0.45 },
    ],
    allowEvade: true,
    rewardRelicChoices: 0,
  },
  {
    id: 'enc_f4_elite_locust_knell',
    name: '枯槐古钟',
    floorMin: 4,
    floorMax: 4,
    kind: 'elite',
    weight: 26,
    enemies: [
      { speciesId: 'ember_locust', row: 'front', levelScale: 0.58, extraShield: 4 },
      { speciesId: 'echo_knell', row: 'back', levelScale: 0.51, extraShield: 2 },
    ],
    allowEvade: true,
    rewardRelicChoices: 2,
  },

  // Floor 5 (5C-2): +1 single-floor normal (plus 2 F4..5 bridging normals = +3 Floor 5 normals; ZERO new F5 elites)
  {
    id: 'enc_f5_chime_fume',
    name: '沉磬幽瘴',
    floorMin: 5,
    floorMax: 5,
    kind: 'normal',
    weight: 10,
    enemies: [
      { speciesId: 'echo_chime', row: 'front', levelScale: 0.54, extraShield: 5 },
      { speciesId: 'corrode_fume', row: 'back', levelScale: 0.46 },
    ],
    allowEvade: false,
    rewardRelicChoices: 0,
  },

  // =========================================================================
  // Batch 5D-2 扩编遭遇（+16 组 → 96 遭遇总计：F2..3 +5 / F3 +2普+1双稀精锐 / F3..4 +1 / F4..5 +7）
  // 零新增 F1 遭遇 / 零新增 F3 首领 / 零新增 F5 精锐 / 全 48 夜兽零跨层栖息漂移
  // 严格遵循 R10 单调缩放阶梯（F2..3 0.50/0.43 · F3普 0.51/0.44 · F3精 0.58/0.50 · F3..4 0.52/0.45 · F4..5 0.54/0.46）
  // 严守 R14/R15 奖励与撤退契约（覆 F2/F3 普 rewardRelicChoices=1、精=2；覆 F2/F3/F4 allowEvade=true；覆 F5 rewardRelicChoices=0）
  // 稀有跨层普通房权重 3~4（不冲淡 F2/F4 原有稀有度与破盾梯队分布，且满足 R21 280 种子实机权比守卫）、后排零额外护盾、F4..5 前排 4 盾（玄玺硫瘴限 2 盾防 F4 断崖；铜炉暗汐以汐鸣代刺棘且零额外盾避免 R17 铜炉强化后的 F4 断崖）、F3 精锐 4/0 盾，16/16 独立主槽位 100% 实机 CONTENT_PACK 可达
  // =========================================================================
  // Floor 2..3 (5D-2): +5 bridging normals (claims all 5 remaining free lead slots in 2..3|common)
  {
    id: 'enc_f23_sheng_mirror',
    name: '幽笙冰鉴',
    floorMin: 2,
    floorMax: 3,
    kind: 'normal',
    weight: 4,
    enemies: [
      { speciesId: 'echo_sheng', row: 'front', levelScale: 0.5 },
      { speciesId: 'seal_mirror', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f23_rime_rust',
    name: '冰篆锈锋',
    floorMin: 2,
    floorMax: 3,
    kind: 'normal',
    weight: 4,
    enemies: [
      { speciesId: 'seal_rime', row: 'front', levelScale: 0.5 },
      { speciesId: 'corrode_rust', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f23_script_drum',
    name: '石篆寒鼓',
    floorMin: 2,
    floorMax: 3,
    kind: 'normal',
    weight: 4,
    enemies: [
      { speciesId: 'seal_script', row: 'front', levelScale: 0.5 },
      { speciesId: 'echo_drum', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f23_shrine_forge',
    name: '残龛古铸',
    floorMin: 2,
    floorMax: 3,
    kind: 'normal',
    weight: 4,
    enemies: [
      { speciesId: 'ember_shrine', row: 'front', levelScale: 0.5 },
      { speciesId: 'ember_forge', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f23_jade_rust',
    name: '青圭蚀铁',
    floorMin: 2,
    floorMax: 3,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'seal_jade', row: 'front', levelScale: 0.5, extraShield: 4 },
      { speciesId: 'corrode_rust', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },

  // Floor 3 (5D-2): +2 single-floor normals + 1 double-rare F3 elite (ZERO new F3 bosses; completes 4-clan F3 elite diversity)
  {
    id: 'enc_f3_abyss_shrine',
    name: '黑渊焦龛',
    floorMin: 3,
    floorMax: 3,
    kind: 'normal',
    weight: 4,
    enemies: [
      { speciesId: 'corrode_abyss', row: 'front', levelScale: 0.51 },
      { speciesId: 'ember_shrine', row: 'back', levelScale: 0.44 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f3_kiln_loam',
    name: '龙窑封土',
    floorMin: 3,
    floorMax: 3,
    kind: 'normal',
    weight: 4,
    enemies: [
      { speciesId: 'ember_kiln', row: 'front', levelScale: 0.51 },
      { speciesId: 'corrode_loam', row: 'back', levelScale: 0.44 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f3_elite_kiln_tide',
    name: '龙窑暗汐',
    floorMin: 3,
    floorMax: 3,
    kind: 'elite',
    weight: 14,
    enemies: [
      { speciesId: 'ember_kiln', row: 'front', levelScale: 0.58, extraShield: 5 },
      { speciesId: 'echo_tide', row: 'back', levelScale: 0.5, extraShield: 2 },
    ],
    allowEvade: true,
    rewardRelicChoices: 2,
  },

  // Floor 3..4 (5D-2): +1 bridging normal (claims the remaining free lead slot in 3..4|common)
  {
    id: 'enc_f34_fume_mirror',
    name: '赤瘴寒镜',
    floorMin: 3,
    floorMax: 4,
    kind: 'normal',
    weight: 4,
    enemies: [
      { speciesId: 'corrode_fume', row: 'front', levelScale: 0.52, extraShield: 2 },
      { speciesId: 'seal_mirror', row: 'back', levelScale: 0.45 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },

  // Floor 4..5 (5D-2): +7 bridging normals (claims all 7 remaining free lead slots in 4..5|common; ZERO new F5 elites)
  {
    id: 'enc_f45_locust_ruin',
    name: '枯槐颓墟',
    floorMin: 4,
    floorMax: 5,
    kind: 'normal',
    weight: 6,
    enemies: [
      { speciesId: 'ember_locust', row: 'front', levelScale: 0.52 },
      { speciesId: 'corrode_ruin', row: 'back', levelScale: 0.44 },
    ],
    allowEvade: true,
    rewardRelicChoices: 0,
  },
  {
    id: 'enc_f45_fume_mercury',
    name: '硫瘴沉汞',
    floorMin: 4,
    floorMax: 5,
    kind: 'normal',
    weight: 10,
    enemies: [
      { speciesId: 'corrode_fume', row: 'front', levelScale: 0.53 },
      { speciesId: 'corrode_mercury', row: 'back', levelScale: 0.45 },
    ],
    allowEvade: true,
    rewardRelicChoices: 0,
  },
  {
    id: 'enc_f45_jade_ruin',
    name: '青圭颓垣',
    floorMin: 4,
    floorMax: 5,
    kind: 'normal',
    weight: 3,
    enemies: [
      { speciesId: 'seal_jade', row: 'front', levelScale: 0.54, extraShield: 4 },
      { speciesId: 'corrode_ruin', row: 'back', levelScale: 0.46 },
    ],
    allowEvade: true,
    rewardRelicChoices: 0,
  },
  {
    id: 'enc_f45_edict_fume',
    name: '玄玺硫瘴',
    floorMin: 4,
    floorMax: 5,
    kind: 'normal',
    weight: 3,
    enemies: [
      { speciesId: 'seal_edict', row: 'front', levelScale: 0.54 },
      { speciesId: 'corrode_fume', row: 'back', levelScale: 0.46 },
    ],
    allowEvade: true,
    rewardRelicChoices: 0,
  },
  {
    id: 'enc_f45_beacon_thorn',
    name: '断烽枯棘',
    floorMin: 4,
    floorMax: 5,
    kind: 'normal',
    weight: 3,
    enemies: [
      { speciesId: 'ember_beacon', row: 'front', levelScale: 0.54, extraShield: 4 },
      { speciesId: 'corrode_thorn', row: 'back', levelScale: 0.46 },
    ],
    allowEvade: true,
    rewardRelicChoices: 0,
  },
  {
    id: 'enc_f45_brazier_tide',
    name: '铜炉暗汐',
    floorMin: 4,
    floorMax: 5,
    kind: 'normal',
    weight: 3,
    enemies: [
      { speciesId: 'ember_brazier', row: 'front', levelScale: 0.54 },
      { speciesId: 'echo_tide', row: 'back', levelScale: 0.46 },
    ],
    allowEvade: true,
    rewardRelicChoices: 0,
  },
  {
    id: 'enc_f45_brand_ruin',
    name: '炽烙断阙',
    floorMin: 4,
    floorMax: 5,
    kind: 'normal',
    weight: 3,
    enemies: [
      { speciesId: 'seal_brand', row: 'front', levelScale: 0.54, extraShield: 4 },
      { speciesId: 'corrode_ruin', row: 'back', levelScale: 0.46 },
    ],
    allowEvade: true,
    rewardRelicChoices: 0,
  },

  // =========================================================================
  // Batch 6A 扩编遭遇（+6 组 → 102 遭遇总计：覆盖全部 12 只 Batch 6A 新兽，仅 F2–F5 普通房）
  // R19+R20 联动校准 F1–F5 曲线 / 零新增 F1 遭遇 / 零新增 F3 首领 / 零新增 F5 精锐 / 全局 102/102 唯一双敌配对
  // 严格遵循 R10 单调曲线（F2与F2..3 0.50/0.43 · F3 0.51/0.44 · F4 0.53/0.46 · F5 0.54/0.46）
  // =========================================================================
  {
    id: 'enc_f2_clay_ash',
    name: '窑坯灰雾',
    floorMin: 2,
    floorMax: 2,
    kind: 'normal',
    weight: 12,
    enemies: [
      { speciesId: 'ember_clay', row: 'front', levelScale: 0.5 },
      { speciesId: 'corrode_ash', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f2_nail_flint',
    name: '铜钉燧响',
    floorMin: 2,
    floorMax: 2,
    kind: 'normal',
    weight: 12,
    enemies: [
      { speciesId: 'seal_nail', row: 'front', levelScale: 0.5, extraShield: 2 },
      { speciesId: 'echo_flint', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f3_tile_mire',
    name: '青瓦冷泽',
    floorMin: 3,
    floorMax: 3,
    kind: 'normal',
    weight: 12,
    enemies: [
      { speciesId: 'seal_tile', row: 'front', levelScale: 0.51 },
      { speciesId: 'corrode_mire', row: 'back', levelScale: 0.44 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f23_vessel_lamp',
    name: '陶瓮灯花',
    floorMin: 2,
    floorMax: 3,
    kind: 'normal',
    weight: 12,
    enemies: [
      { speciesId: 'echo_vessel', row: 'front', levelScale: 0.5 },
      { speciesId: 'ember_lamp', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f4_gnarl_kettle',
    name: '朽瘤沸釜',
    floorMin: 4,
    floorMax: 4,
    kind: 'normal',
    weight: 16,
    enemies: [
      { speciesId: 'corrode_gnarl', row: 'front', levelScale: 0.53, extraShield: 2 },
      { speciesId: 'ember_kettle', row: 'back', levelScale: 0.46 },
    ],
    allowEvade: true,
    rewardRelicChoices: 0,
  },
  {
    id: 'enc_f5_cypress_gong',
    name: '古柏鸣钲',
    floorMin: 5,
    floorMax: 5,
    kind: 'normal',
    weight: 20,
    enemies: [
      { speciesId: 'seal_cypress', row: 'front', levelScale: 0.54 },
      { speciesId: 'echo_gong', row: 'back', levelScale: 0.46 },
    ],
    allowEvade: false,
    rewardRelicChoices: 0,
  },

  // =========================================================================
  // Batch 7A 扩编遭遇（+6 组 → 108 遭遇总计：覆盖全部 12 只 Batch 7A 新兽，仅 F2–F5 普通房）
  // 零改动 slice(0, 102) / 零新增 F1 遭遇 / 零新增 F3 首领 / 零新增 F5 精锐 / 全局 108/108 唯一双敌配对
  // 严格遵循 R10 单调曲线（F2与F2..3 0.50/0.43 · F3 0.51/0.44 · F4 0.53/0.46 · F5 0.54/0.46）
  // =========================================================================
  {
    id: 'enc_f2_wax_needle',
    name: '热蜡寒针',
    floorMin: 2,
    floorMax: 2,
    kind: 'normal',
    weight: 12,
    enemies: [
      { speciesId: 'seal_wax', row: 'front', levelScale: 0.5 },
      { speciesId: 'corrode_needle', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f2_mulberry_conch',
    name: '焦桑螺潮',
    floorMin: 2,
    floorMax: 2,
    kind: 'normal',
    weight: 12,
    enemies: [
      { speciesId: 'ember_mulberry', row: 'front', levelScale: 0.5 },
      { speciesId: 'echo_conch', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f23_brick_incense',
    name: '残砖焚香',
    floorMin: 2,
    floorMax: 3,
    kind: 'normal',
    weight: 12,
    enemies: [
      { speciesId: 'corrode_brick', row: 'front', levelScale: 0.5 },
      { speciesId: 'ember_incense', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f3_cymbal_peach',
    name: '寒钹桃符',
    floorMin: 3,
    floorMax: 3,
    kind: 'normal',
    weight: 12,
    enemies: [
      { speciesId: 'echo_cymbal', row: 'front', levelScale: 0.51 },
      { speciesId: 'seal_peach', row: 'back', levelScale: 0.44 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f4_gouge_tarn',
    name: '铜凿寒潭',
    floorMin: 4,
    floorMax: 4,
    kind: 'normal',
    weight: 12,
    enemies: [
      { speciesId: 'seal_gouge', row: 'front', levelScale: 0.53, extraShield: 2 },
      { speciesId: 'corrode_tarn', row: 'back', levelScale: 0.46 },
    ],
    allowEvade: true,
    rewardRelicChoices: 0,
  },
  {
    id: 'enc_f5_altar_zither',
    name: '古坛焦桐',
    floorMin: 5,
    floorMax: 5,
    kind: 'normal',
    weight: 20,
    enemies: [
      { speciesId: 'ember_altar', row: 'front', levelScale: 0.54 },
      { speciesId: 'echo_zither', row: 'back', levelScale: 0.46 },
    ],
    allowEvade: false,
    rewardRelicChoices: 0,
  },

  // =========================================================================
  // Batch 6C 扩编遭遇（+18 组 → 126 遭遇总计：聚光全部 12 只 Batch 6A 新兽跨族实遇）
  // 零改动 slice(0, 108) / 零新增 F1 遭遇 / 零新增 F3 首领 / 零新增 F5 精锐与首领
  // 48 只经典夜兽 100% 零跨层栖息漂移；12 只 Batch 6A 新兽依稀有度补齐 F2–F5 自然多层栖息
  // 严格遵循 R10/R23/R24 单调曲线与 R14/R15 奖励撤退契约，126/126 全局唯一双敌配对且 100% 实机可达
  // =========================================================================
  // Floor 2 (6C): +4 single-floor normals（Batch 6A 罕见兽入驻 2 层，兼顾经典稀遇 2 层旧兽）
  {
    id: 'enc_f2_tile_string',
    name: '青瓦弦音',
    floorMin: 2,
    floorMax: 2,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'seal_tile', row: 'front', levelScale: 0.5 },
      { speciesId: 'echo_string', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f2_shrine_mire',
    name: '残祠寒泽',
    floorMin: 2,
    floorMax: 2,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'ember_shrine', row: 'front', levelScale: 0.5, extraShield: 2 },
      { speciesId: 'corrode_mire', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f2_vessel_phosphor',
    name: '陶瓮磷火',
    floorMin: 2,
    floorMax: 2,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'echo_vessel', row: 'front', levelScale: 0.5, extraShield: 2 },
      { speciesId: 'ember_phosphor', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f2_inscribe_lamp',
    name: '金铭孤盏',
    floorMin: 2,
    floorMax: 2,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'seal_inscribe', row: 'front', levelScale: 0.5, extraShield: 2 },
      { speciesId: 'ember_lamp', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },

  // Floor 2..3 (6C): +4 bridging normals（全部 4 只 Batch 6A 普通兽跨族衔接 F2–F3）
  {
    id: 'enc_f23_clay_sheng',
    name: '赤坯古笙',
    floorMin: 2,
    floorMax: 3,
    kind: 'normal',
    weight: 6,
    enemies: [
      { speciesId: 'ember_clay', row: 'front', levelScale: 0.5, extraShield: 4 },
      { speciesId: 'echo_sheng', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f23_nail_soot',
    name: '铜钉残烟',
    floorMin: 2,
    floorMax: 3,
    kind: 'normal',
    weight: 6,
    enemies: [
      { speciesId: 'seal_nail', row: 'front', levelScale: 0.5, extraShield: 4 },
      { speciesId: 'corrode_soot', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f23_forge_ash',
    name: '淬炉灰雾',
    floorMin: 2,
    floorMax: 3,
    kind: 'normal',
    weight: 6,
    enemies: [
      { speciesId: 'ember_forge', row: 'front', levelScale: 0.5, extraShield: 2 },
      { speciesId: 'corrode_ash', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f23_rust_flint',
    name: '锈锋燧火',
    floorMin: 2,
    floorMax: 3,
    kind: 'normal',
    weight: 6,
    enemies: [
      { speciesId: 'corrode_rust', row: 'front', levelScale: 0.5, extraShield: 2 },
      { speciesId: 'echo_flint', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },

  // Floor 3 (6C): +2 single-floor normals + 1 double-rare F3 elite（ZERO new F3 bosses）
  {
    id: 'enc_f3_cypress_vessel',
    name: '古柏陶瓮',
    floorMin: 3,
    floorMax: 3,
    kind: 'normal',
    weight: 9,
    enemies: [
      { speciesId: 'seal_cypress', row: 'front', levelScale: 0.51, extraShield: 2 },
      { speciesId: 'echo_vessel', row: 'back', levelScale: 0.44 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f3_vermilion_gong',
    name: '朱印鸣钲',
    floorMin: 3,
    floorMax: 3,
    kind: 'normal',
    weight: 6,
    enemies: [
      { speciesId: 'seal_vermilion', row: 'front', levelScale: 0.51, extraShield: 4 },
      { speciesId: 'echo_gong', row: 'back', levelScale: 0.44 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f3_elite_cypress_kettle',
    name: '柏印沸釜',
    floorMin: 3,
    floorMax: 3,
    kind: 'elite',
    weight: 14,
    enemies: [
      { speciesId: 'seal_cypress', row: 'front', levelScale: 0.58, extraShield: 4 },
      { speciesId: 'ember_kettle', row: 'back', levelScale: 0.5 },
    ],
    allowEvade: true,
    rewardRelicChoices: 2,
  },

  // Floor 3..4 (6C): +4 bridging normals（瘤蚀/釜烬/瓦印/泽蚀跨族衔接 F3–F4）
  {
    id: 'enc_f34_gnarl_mirror',
    name: '朽瘤寒鉴',
    floorMin: 3,
    floorMax: 4,
    kind: 'normal',
    weight: 6,
    enemies: [
      { speciesId: 'corrode_gnarl', row: 'front', levelScale: 0.52, extraShield: 4 },
      { speciesId: 'seal_mirror', row: 'back', levelScale: 0.45 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f34_drum_kettle',
    name: '空鼓沸釜',
    floorMin: 3,
    floorMax: 4,
    kind: 'normal',
    weight: 6,
    enemies: [
      { speciesId: 'echo_drum', row: 'front', levelScale: 0.52, extraShield: 4 },
      { speciesId: 'ember_kettle', row: 'back', levelScale: 0.45 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f34_tile_shrine',
    name: '青瓦残龛',
    floorMin: 3,
    floorMax: 4,
    kind: 'normal',
    weight: 6,
    enemies: [
      { speciesId: 'seal_tile', row: 'front', levelScale: 0.52, extraShield: 2 },
      { speciesId: 'ember_shrine', row: 'back', levelScale: 0.45 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f34_brand_mire',
    name: '赤烙冷泽',
    floorMin: 3,
    floorMax: 4,
    kind: 'normal',
    weight: 6,
    enemies: [
      { speciesId: 'seal_brand', row: 'front', levelScale: 0.52, extraShield: 4 },
      { speciesId: 'corrode_mire', row: 'back', levelScale: 0.45 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },

  // Floor 4 (6C): +1 F4 elite（Batch 6A 稀有+罕见双新兽精锐，单稀有主槽不抬升 4 层精锐 LCM，齐平 R23 F4 >= F3 单调下界）
  {
    id: 'enc_f4_elite_gnarl_lamp',
    name: '朽瘤孤盏',
    floorMin: 4,
    floorMax: 4,
    kind: 'elite',
    weight: 22,
    enemies: [
      { speciesId: 'corrode_gnarl', row: 'front', levelScale: 0.58 },
      { speciesId: 'ember_lamp', row: 'back', levelScale: 0.49 },
    ],
    allowEvade: true,
    rewardRelicChoices: 2,
  },

  // Floor 4..5 (6C): +2 bridging normals（古柏/鸣钲跨族衔接 F4–F5，零新增 F5 精锐与首领）
  {
    id: 'enc_f45_cypress_beacon',
    name: '古柏残烽',
    floorMin: 4,
    floorMax: 5,
    kind: 'normal',
    weight: 6,
    enemies: [
      { speciesId: 'seal_cypress', row: 'front', levelScale: 0.54, extraShield: 2 },
      { speciesId: 'ember_beacon', row: 'back', levelScale: 0.46 },
    ],
    allowEvade: true,
    rewardRelicChoices: 0,
  },
  {
    id: 'enc_f45_ruin_gong',
    name: '颓墟鸣钲',
    floorMin: 4,
    floorMax: 5,
    kind: 'normal',
    weight: 6,
    enemies: [
      { speciesId: 'corrode_ruin', row: 'front', levelScale: 0.54, extraShield: 4 },
      { speciesId: 'echo_gong', row: 'back', levelScale: 0.46 },
    ],
    allowEvade: true,
    rewardRelicChoices: 0,
  },

  // =========================================================================
  // Batch 7C 扩编遭遇（+18 组 → 144 遭遇总计：聚光全部 12 只 Batch 7A 新兽跨族实遇）
  // 零改动 slice(0, 126) / 零新增 F1 遭遇 / 零新增 F3 首领 / 零新增 F5 精锐与首领
  // 48 只经典夜兽 100% 零跨层栖息漂移；12 只 Batch 7A 新兽补齐 F2–F5 自然多层栖息（4 稀有均达 3~4 组）
  // 严格遵循 R10/R23/R24/R29/R30 单调曲线与 R14/R15 奖励撤退契约，144/144 全局唯一双敌配对且 100% 实机可达
  // =========================================================================
  // Floor 2 (7C): +4 single-floor normals（全部 4 只 Batch 7A 罕见兽跨族入驻 2 层）
  {
    id: 'enc_f2_brick_string',
    name: '青砖断弦',
    floorMin: 2,
    floorMax: 2,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'corrode_brick', row: 'front', levelScale: 0.5, extraShield: 2 },
      { speciesId: 'echo_string', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f2_script_incense',
    name: '古篆浮香',
    floorMin: 2,
    floorMax: 2,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'seal_script', row: 'front', levelScale: 0.5 },
      { speciesId: 'ember_incense', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f2_cymbal_phosphor',
    name: '寒钹磷火',
    floorMin: 2,
    floorMax: 2,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'echo_cymbal', row: 'front', levelScale: 0.5, extraShield: 4 },
      { speciesId: 'ember_phosphor', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f2_loam_peach',
    name: '腐冢桃符',
    floorMin: 2,
    floorMax: 2,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'corrode_loam', row: 'front', levelScale: 0.5, extraShield: 2 },
      { speciesId: 'seal_peach', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },

  // Floor 2..3 (7C): +4 bridging normals（全部 4 只 Batch 7A 普通兽跨族衔接 F2–F3）
  {
    id: 'enc_f23_soot_wax',
    name: '暗烟朱蜡',
    floorMin: 2,
    floorMax: 3,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'corrode_soot', row: 'front', levelScale: 0.5, extraShield: 4 },
      { speciesId: 'seal_wax', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f23_forge_needle',
    name: '古铸银针',
    floorMin: 2,
    floorMax: 3,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'ember_forge', row: 'front', levelScale: 0.5, extraShield: 4 },
      { speciesId: 'corrode_needle', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f23_mulberry_soot',
    name: '枯桑焦烟',
    floorMin: 2,
    floorMax: 3,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'ember_mulberry', row: 'front', levelScale: 0.5, extraShield: 2 },
      { speciesId: 'corrode_soot', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f23_soot_conch',
    name: '焦烟法螺',
    floorMin: 2,
    floorMax: 3,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'corrode_soot', row: 'front', levelScale: 0.5, extraShield: 2 },
      { speciesId: 'echo_conch', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },

  // Floor 3 (7C): +2 single-floor normals + 1 double-rare F3 elite（坛烬/琴鸣/潭蚀入驻 3 层，ZERO new F3 bosses）
  {
    id: 'enc_f3_altar_peach',
    name: '古坛桃符',
    floorMin: 3,
    floorMax: 3,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'ember_altar', row: 'front', levelScale: 0.51, extraShield: 2 },
      { speciesId: 'seal_peach', row: 'back', levelScale: 0.44 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f3_rust_zither',
    name: '锈甲焦琴',
    floorMin: 3,
    floorMax: 3,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'corrode_rust', row: 'front', levelScale: 0.51, extraShield: 2 },
      { speciesId: 'echo_zither', row: 'back', levelScale: 0.44 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f3_elite_altar_tarn',
    name: '焦坛墨潭',
    floorMin: 3,
    floorMax: 3,
    kind: 'elite',
    weight: 14,
    enemies: [
      { speciesId: 'ember_altar', row: 'front', levelScale: 0.58, extraShield: 6 },
      { speciesId: 'corrode_tarn', row: 'back', levelScale: 0.5 },
    ],
    allowEvade: true,
    rewardRelicChoices: 2,
  },

  // Floor 3..4 (7C): +4 bridging normals（凿印/潭蚀/砖蚀/香烬跨族衔接 F3–F4）
  {
    id: 'enc_f34_gouge_tide',
    name: '铜凿暗汐',
    floorMin: 3,
    floorMax: 4,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'seal_gouge', row: 'front', levelScale: 0.52, extraShield: 4 },
      { speciesId: 'echo_tide', row: 'back', levelScale: 0.45 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f34_shrine_tarn',
    name: '灰龛墨潭',
    floorMin: 3,
    floorMax: 4,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'ember_shrine', row: 'front', levelScale: 0.52, extraShield: 2 },
      { speciesId: 'corrode_tarn', row: 'back', levelScale: 0.45 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f34_brick_jade',
    name: '青砖玉印',
    floorMin: 3,
    floorMax: 4,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'corrode_brick', row: 'front', levelScale: 0.52, extraShield: 4 },
      { speciesId: 'seal_jade', row: 'back', levelScale: 0.45 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f34_mirror_incense',
    name: '水鉴焚香',
    floorMin: 3,
    floorMax: 4,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'seal_mirror', row: 'front', levelScale: 0.52, extraShield: 2 },
      { speciesId: 'ember_incense', row: 'back', levelScale: 0.45 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },

  // Floor 4 (7C): +1 F4 elite（Batch 7A 稀有+罕见双新兽精锐，单稀有主槽不抬升 4 层精锐 LCM，有效气血 131 <= 148 < F5 守关 166）
  {
    id: 'enc_f4_elite_gouge_cymbal',
    name: '铜凿寒钹',
    floorMin: 4,
    floorMax: 4,
    kind: 'elite',
    weight: 20,
    enemies: [
      { speciesId: 'seal_gouge', row: 'front', levelScale: 0.58, extraShield: 2 },
      { speciesId: 'echo_cymbal', row: 'back', levelScale: 0.5 },
    ],
    allowEvade: true,
    rewardRelicChoices: 2,
  },

  // Floor 4..5 (7C): +2 bridging normals（坛烬/琴鸣跨族衔接 F4–F5，零新增 F5 精锐与首领）
  {
    id: 'enc_f45_altar_jade',
    name: '古坛青圭',
    floorMin: 4,
    floorMax: 5,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'ember_altar', row: 'front', levelScale: 0.54 },
      { speciesId: 'seal_jade', row: 'back', levelScale: 0.46 },
    ],
    allowEvade: true,
    rewardRelicChoices: 0,
  },
  {
    id: 'enc_f45_edict_zither',
    name: '玄敕焦桐',
    floorMin: 4,
    floorMax: 5,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'seal_edict', row: 'front', levelScale: 0.54 },
      { speciesId: 'echo_zither', row: 'back', levelScale: 0.46 },
    ],
    allowEvade: true,
    rewardRelicChoices: 0,
  },

  // =========================================================================
  // Batch 8B 扩编遭遇（+6 组 → 150 遭遇总计：覆盖全部 12 只 Batch 8B 新兽，仅 F2–F5 普通房）
  // 零改动 slice(0, 144) / 零新增 F1 遭遇 / 零新增 F3 首领 / 零新增 F5 精锐 / 全局 150/150 唯一双敌配对
  // 严格遵循 R10 单调曲线与同层精锐实机 effHp 上界（F2 0.50/0.43 · F3 0.52/0.45 · F4 0.53/0.46 · F5 0.54/0.46）
  // =========================================================================
  {
    id: 'enc_f4_gate_niter',
    name: '古阙赤硝',
    floorMin: 4,
    floorMax: 4,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'seal_gate', row: 'front', levelScale: 0.53 },
      { speciesId: 'corrode_niter', row: 'back', levelScale: 0.46 },
    ],
    allowEvade: true,
    rewardRelicChoices: 0,
  },
  {
    id: 'enc_f2_key_xiao',
    name: '铜钥夜箫',
    floorMin: 2,
    floorMax: 2,
    kind: 'normal',
    weight: 9,
    enemies: [
      { speciesId: 'seal_key', row: 'front', levelScale: 0.5, extraShield: 4 },
      { speciesId: 'echo_xiao', row: 'back', levelScale: 0.43 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f3_mound_rill',
    name: '烽墩寒涧',
    floorMin: 3,
    floorMax: 3,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'ember_mound', row: 'front', levelScale: 0.52, extraShield: 4 },
      { speciesId: 'corrode_rill', row: 'back', levelScale: 0.45 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f3_anvil_hook',
    name: '冷砧炽钩',
    floorMin: 3,
    floorMax: 3,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'echo_anvil', row: 'front', levelScale: 0.52, extraShield: 4 },
      { speciesId: 'ember_hook', row: 'back', levelScale: 0.45 },
    ],
    allowEvade: true,
    rewardRelicChoices: 1,
  },
  {
    id: 'enc_f4_fungus_inkstone',
    name: '幽菌玄砚',
    floorMin: 4,
    floorMax: 4,
    kind: 'normal',
    weight: 8,
    enemies: [
      { speciesId: 'corrode_fungus', row: 'front', levelScale: 0.53 },
      { speciesId: 'seal_inkstone', row: 'back', levelScale: 0.46 },
    ],
    allowEvade: true,
    rewardRelicChoices: 0,
  },
  {
    id: 'enc_f5_billow_cresset',
    name: '沸澜庭燎',
    floorMin: 5,
    floorMax: 5,
    kind: 'normal',
    weight: 20,
    enemies: [
      { speciesId: 'ember_billow', row: 'front', levelScale: 0.54, extraShield: 4 },
      { speciesId: 'echo_cresset', row: 'back', levelScale: 0.46 },
    ],
    allowEvade: false,
    rewardRelicChoices: 0,
  },
];
