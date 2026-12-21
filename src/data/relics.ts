import { deepFreezeData } from './immutable';
import type { RelicDef } from './types';

export const RELICS: readonly RelicDef[] = deepFreezeData([
  {
    id: 'relic_corrode_censer',
    name: '蚀铜残炉',
    category: 'combat',
    rarity: 'common',
    synergyTags: ['corrode', 'breaker', 'debuff', 'detonate'],
    benefit: {
      type: 'clan_status_bonus',
      clan: 'corrode',
      statusId: 'corrode',
      value: 1,
    },
    drawback: {
      type: 'incoming_damage_mult',
      value: 1.07,
    },
    benefitText: '蚀渊族每次施加「腐蚀」额外 +1 层，加速叠蚀破甲与引爆（腐蚀削甲至多 60%，余层可叠至 99 层供毒耗与引爆）',
    drawbackText: '炉瘴侵身，全队承受的敌方攻击与回声伤害提高 7%，迫使速战或靠护盾周转（多件承伤增幅叠加至多 +200% / ×3.00，涵盖敌技、首领绝技与回声，不含腐蚀结算）',
    lore: '残殿祭坛边拾得的绿锈香炉，炉灰仍带着蚀骨余温。',
  },
  {
    id: 'relic_seal_tablet',
    name: '镇坛石笏',
    category: 'combat',
    rarity: 'uncommon',
    synergyTags: ['seal', 'detonate', 'control', 'bond'],
    benefit: {
      type: 'clan_status_bonus',
      clan: 'seal',
      statusId: 'seal',
      value: 2,
    },
    drawback: {
      type: 'damage_mult',
      value: 0.95,
    },
    benefitText: '刻印族每次落印额外 +2 层「印记」，单发即可触发 3 层印记减速并极速堆满引印爆发与吸盾（印记减速至多 -4 速，余层仍可叠加供引爆）',
    drawbackText: '石笏沉重滞手，全队直接伤害降低 5%（引爆印记结算不受此减成），必须靠叠印结算而非硬拼直击（多件直伤减成叠加至多 -75% / ×0.25）',
    lore: '刻满旧朝禁咒的青灰朝笏，擅借印诀制敌而不擅莽攻。',
  },
  {
    id: 'relic_echo_bell',
    name: '裂檐铜铎',
    category: 'combat',
    rarity: 'uncommon',
    synergyTags: ['echo', 'swap', 'backline', 'multi_hit'],
    benefit: {
      type: 'echo_ratio_bonus',
      clan: 'echo',
      value: 0.6,
    },
    drawback: {
      type: 'bond_rate_bonus',
      value: -0.01,
    },
    benefitText:
      '幽鸣族「回声」在回合末与换人时结算的余响伤害额外放大 60%（×1.60；多件回声增幅叠加至多 +200% / ×3.00）',
    drawbackText: '断铎凄鸣微扰夜兽灵息，结契成功率降低 1%，更偏重高频换人回声清场推进（多件结契减成叠加至多 -50%，最终结契率保底 5%）',
    lore: '断檐下悬了百年的缺口铜铃，风停后余响仍绕梁三息。',
  },
  {
    id: 'relic_ember_wick',
    name: '余烬灯芯',
    category: 'combat',
    rarity: 'uncommon',
    synergyTags: ['ember', 'detonate', 'burst'],
    benefit: {
      type: 'clan_status_bonus',
      clan: 'ember',
      statusId: 'ember',
      value: 1,
    },
    drawback: {
      type: 'bond_rate_bonus',
      value: -0.24,
    },
    benefitText: '残薪族每次叠「薪火」额外 +1 层且保留完整过层休整，2 层起手技立刻达标触发 3 层「薪尽爆燃」或放大「焦木续烬」护盾（薪火被动增伤 5 层封顶 +30%，余层可叠至 99 层供引爆）',
    drawbackText: '烈芯惊兽难缔灵契，全队结契成功率骤降 24%，彻底舍弃沿途结契入谱、专走残薪爆燃清场推进（多件结契减成叠加至多 -50%，最终结契率保底 5%）',
    lore: '从古窑长明灯中抽出的焦黑灯芯，一触血气便骤然蹿焰。',
  },
  {
    id: 'relic_night_lantern',
    name: '夜巡竹灯',
    category: 'dungeon',
    rarity: 'common',
    synergyTags: ['dungeon', 'evade', 'scout', 'elite_hunt', 'echo'],
    benefit: {
      type: 'evade_cost_delta',
      value: -0.05,
    },
    drawback: {
      type: 'hostility_delta',
      value: 5,
    },
    benefitText: '探索视野 +1，且战斗中撤退引起的本层敌意增幅减半（-50%，仅增 5 点敌意），专精探路避强（撤退敌意增幅叠加钳制 -100%–+100% / 0–20 点，视野修正钳制 -2–+3）',
    drawbackText: '提灯夜行稍显招摇，一旦开战敌方初始敌意 +5，强行结契时须多加安抚',
    lore: '旧守夜人提过的薄竹纸灯，能辨暗道，却也容易惊动夜兽。',
  },
  {
    id: 'relic_moss_gourd',
    name: '青苔药瓢',
    category: 'dungeon',
    rarity: 'common',
    synergyTags: ['dungeon', 'sustain', 'ember', 'low_hp'],
    benefit: {
      type: 'heal_between_floors',
      value: 0.09,
    },
    drawback: {
      type: 'bond_rate_bonus',
      value: -0.12,
    },
    benefitText: '每推进一层全队额外回复 9% 最大气血，允许每层以血换节奏硬拼（存活基础 20%、叠加至多 70%；倒地复苏同受影响，基础 25%、钳制 5%–75%）',
    drawbackText: '苦药气味令夜兽抗拒，结契成功率降低 12%，迫使转向纯战推进（多件结契减成叠加至多 -50%，最终结契率保底 5%）',
    lore: '石井边捞起的旧木瓢，内壁青苔渗出的清露能迅速止血。',
  },
  {
    id: 'relic_vermilion_cord',
    name: '朱砂契绳',
    category: 'bond',
    rarity: 'common',
    synergyTags: ['bond', 'control', 'weakness', 'seal'],
    benefit: {
      type: 'bond_rate_bonus',
      value: 0.18,
    },
    drawback: {
      type: 'damage_mult',
      value: 0.83,
    },
    benefitText: '结契成功率额外提高 18%（多件结契加成叠加至多 +50%，最终结契率钳制 5%–95%），适合围绕叠虚弱与结契扩编组建契约流',
    drawbackText: '留手结契削弱杀意，全队直接伤害降低 17%（引爆结算不受此减成），正面斩杀明显变慢（多件直伤减成叠加至多 -75% / ×0.25）',
    lore: '浸过陈年朱砂的细麻绳，绕腕三匝即可安抚焦躁的兽魂。',
  },
  {
    id: 'relic_fracture_mirror',
    name: '破障古镜',
    category: 'combat',
    rarity: 'rare',
    synergyTags: ['weakness', 'control', 'corrode', 'seal'],
    benefit: {
      type: 'clan_status_bonus',
      statusId: 'weakness',
      value: 3,
    },
    drawback: {
      type: 'bond_rate_bonus',
      value: -0.14,
    },
    benefitText: '全队任意夜兽施加「虚弱」时额外 +3 层，单发挂弱技即可直逼 5 层封顶减攻压制敌阵火力',
    drawbackText: '裂镜映煞扰乱灵息，全队结契成功率降低 14%，须舍弃频繁结契、转向强控压攻推进（多件结契减成叠加至多 -50%，最终结契率保底 5%）',
    lore: '半面龟裂的青铜古镜，能照见敌势虚实放大其破绽，镜面裂纹却会惊散灵兽亲和。',
  },
  // ==================== 扩充遗物池 (全池 120 件：combat 69 / dungeon 26 / bond 25) ====================
  {
    id: 'relic_bronze_ruler',
    name: '青铜镇尺',
    category: 'combat',
    rarity: 'common',
    synergyTags: ['shield', 'tank', 'detonate', 'seal', 'corrode'],
    benefit: {
      type: 'start_shield',
      value: 14,
    },
    drawback: {
      type: 'damage_mult',
      value: 0.85,
    },
    benefitText: '每场战斗开场为首发夜兽赋予 14 点青铜厚盾，稳吃首轮集火并撑起慢热铺垫窗口',
    drawbackText: '镇尺沉重滞锋，全队直接伤害降低 15%（引爆结算不受此减成），迫使放弃直击抢血、改打盾防与状态引爆（多件直伤减成叠加至多 -75% / ×0.25）',
    lore: '古观藏经阁镇压残卷的厚重青铜镇尺，落案有定风止浪之势。',
  },
  {
    id: 'relic_scorched_tallies',
    name: '焦尾算筹',
    category: 'combat',
    rarity: 'rare',
    synergyTags: ['charge', 'burst', 'control'],
    benefit: {
      type: 'start_charge',
      value: 2,
    },
    drawback: {
      type: 'max_hp_mult',
      value: 0.92,
    },
    benefitText: '全队每场战斗开场额外获得 +2 点充能（含首战基础 1 点可达 3/4 充能，多件开场充能叠加至多 4/4），高耗能绝技与控场秘术首回合即可倾泻、彻底改写起手节奏',
    drawbackText: '焚筹透支精气，全队最大气血上限降低 8%，首轮爆发若未能控杀便易遭反扑压血',
    lore: '一束尾端焦黑的旧竹算筹，据传每起一卦必以持筹者血气折算先机。',
  },
  {
    id: 'relic_blood_wick_bowl',
    name: '涸血瓷盏',
    category: 'combat',
    rarity: 'uncommon',
    synergyTags: ['ember', 'self_damage', 'low_hp', 'burst'],
    benefit: {
      type: 'self_hp_cost_mult',
      value: 0.45,
    },
    drawback: {
      type: 'max_hp_mult',
      value: 0.97,
    },
    benefitText:
      '所有消耗自身气血比例的技能血耗降低 55%（×0.45；多件血耗减免叠加至多 -75% / ×0.25，至少耗 1 血），让高危燃血重击变为可连发的控血引擎',
    drawbackText: '浅腹瓷盏难蓄长气，全队最大气血上限降低 3%，必须精算控血区间稳住容错',
    lore: '荒祠供桌下的裂釉浅瓷灯盏，盏底凝着暗红残脂，以半滴心血即可引燃烈焰。',
  },
  {
    id: 'relic_cold_iron_awl',
    name: '寒铁破锥',
    category: 'combat',
    rarity: 'uncommon',
    synergyTags: ['metal', 'breaker', 'burst'],
    benefit: {
      type: 'damage_mult',
      element: 'metal',
      value: 1.28,
    },
    drawback: {
      type: 'hostility_delta',
      value: 18,
    },
    benefitText: '所有「金行」技能及金行引爆伤害提高 28%，鼓励跨族重组纯金锐攻与破甲链（多件伤害增幅叠加至多 +200% / ×3.00）',
    drawbackText: '寒铁杀气惊扰暗廊兽群，敌方开场初始敌意提高 18 点，强行结契难度骤增，逼迫以金行锐锋速战压制',
    lore: '从崩塌铁匠铺灰烬里掘出的乌沉铁锥，锥尖久历夜露而不锈，专裂木石。',
  },
  {
    id: 'relic_wither_staff',
    name: '枯藤祭杖',
    category: 'combat',
    rarity: 'common',
    synergyTags: ['wood', 'burst', 'detonate'],
    benefit: {
      type: 'damage_mult',
      element: 'wood',
      value: 1.26,
    },
    drawback: {
      type: 'heal_between_floors',
      value: -0.05,
    },
    benefitText: '仅对「木行」技能及木行引爆生效、伤害提高 26%（非木行技能不享受加成），专克土行重坦并适配木行主力构筑（多件伤害增幅叠加至多 +200% / ×3.00）',
    drawbackText: '枯藤暗汲沿途生机，每层推进时的休整回血削减 5%，迫使依赖战内回血或速战保血（存活基础 20%、下限 0% 不扣血；倒地复苏同受影响，基础 25%、钳制 5%–75%）',
    lore: '盘绕古碑根须纠结而成的枯木祭杖，杖头残叶在月蚀之夜仍会渗出微光。',
  },
  {
    id: 'relic_splinter_halberd',
    name: '裂甲断戈',
    category: 'combat',
    rarity: 'rare',
    synergyTags: ['vulnerable', 'burst', 'breaker'],
    benefit: {
      type: 'clan_status_bonus',
      statusId: 'vulnerable',
      value: 3,
    },
    drawback: {
      type: 'bond_rate_bonus',
      value: -0.04,
    },
    benefitText: '任意族夜兽施加「易伤」时额外 +3 层，单发即可直逼 4 层封顶易伤增幅（+48%，余层可叠至 99 层延长回合末衰减续航），围绕易伤组建跨族集火速斩流',
    drawbackText: '断戈煞重微疏兽魂亲和，全队结契成功率降低 4%，更宜正面借易伤爆发速斩推进（多件结契减成叠加至多 -50%，最终结契率保底 5%）',
    lore: '半截斜插在残垣砖缝里的青铜古戈，戈刃崩口处仍留着劈开重甲的寒芒。',
  },
  // ==================== 新增地牢/战斗遗物 ====================
  {
    id: 'relic_shadow_compass',
    name: '幽影罗盘',
    category: 'dungeon',
    rarity: 'uncommon',
    synergyTags: ['dungeon', 'evade', 'scout', 'elite_hunt', 'echo'],
    benefit: {
      type: 'evade_cost_delta',
      value: -0.1,
    },
    drawback: {
      type: 'bond_rate_bonus',
      value: -0.03,
    },
    benefitText: '探索视野 +2，且战斗中撤退引起的本层敌意增幅降低 100%（不增敌意），支持精准挑图、零敌意撤退直狙精英（撤退敌意增幅叠加钳制 -100%–+100% / 0–20 点，视野修正钳制 -2–+3）',
    drawbackText: '磁针避灵微隔兽魂，全队结契成功率降低 3%，偏向深广视野侦察与零敌意撤退而非沿途结契（多件结契减成叠加至多 -50%，最终结契率保底 5%）',
    lore: '漆盘褪尽的古旧铜罗盘，磁针不指南北，只在夜兽巡廊的死角微微轻颤。',
  },
  {
    id: 'relic_night_oil_lamp',
    name: '夜渡油灯',
    category: 'dungeon',
    rarity: 'uncommon',
    synergyTags: ['dungeon', 'charge', 'tempo', 'control', 'seal'],
    benefit: {
      type: 'start_charge',
      value: 1,
    },
    drawback: {
      type: 'heal_between_floors',
      value: -0.07,
    },
    benefitText: '全队每场战斗开场额外获得 +1 点充能，加快首回合施放破盾、控场或治疗等耗 1~2 充能的中枢技节奏（若上战充能归零则本战起手为 1 点，多件开场充能叠加至多 4/4）',
    drawbackText: '孤灯夜渡难得歇脚，每推进一层时的休整回血削减 7%，须凭先手控场与战内回护保住血线（存活基础 20%、下限 0% 不扣血；倒地复苏同受影响，基础 25%、钳制 5%–75%）',
    lore: '荒渡石亭遗落的铁皮防风油灯，油火虽微，却照得暗廊步步皆明、既抢先机亦难安憩。',
  },
  {
    id: 'relic_still_incense',
    name: '静夜香盂',
    category: 'combat',
    rarity: 'rare',
    synergyTags: ['corrode', 'debuff', 'detonate', 'control'],
    benefit: {
      type: 'clan_status_bonus',
      clan: 'corrode',
      statusId: 'corrode',
      value: 2,
    },
    drawback: {
      type: 'max_hp_mult',
      value: 0.96,
    },
    benefitText: '残香暗浊随雾渗甲，蚀渊族每次施加「腐蚀」额外 +2 层且保留满额直伤与休整，迅速逼近 60% 腐蚀削甲上限并抬高腐渊引爆直伤（转弱上限 3 层，余层可叠至 99 层）',
    drawbackText: '浓瘴透骨暗耗生机，全队最大气血上限降低 4%，面对高速直击与穿盾爆发须靠护盾或虚弱压攻兜底',
    lore: '青铜三足矮身香盂，余灰里埋着旧庙残香，烟缕过处暗蚀潜滋、生机渐损。',
  },
  // ==================== 新增结契遗物 (bond +3 -> 共 5) ====================
  {
    id: 'relic_well_chime',
    name: '枯井铜铃',
    category: 'bond',
    rarity: 'common',
    synergyTags: ['bond', 'weakness', 'control'],
    benefit: {
      type: 'clan_status_bonus',
      statusId: 'weakness',
      value: 1,
    },
    drawback: {
      type: 'hostility_delta',
      value: 15,
    },
    benefitText:
      '井铃清颤牵引破绽，全队任意夜兽施加「虚弱」时额外 +1 层（受 5 层上限约束）且保留满额火力，加速叠弱压攻（每层削敌伤 7%、5 层封顶 -35%）并凑齐「结契」2/3 件共鸣（+7%/+14% 结契率，3 件另降开场敌意 8）',
    drawbackText:
      '铜铃入廊惊扰兽性，敌方开场初始敌意提高 15 点（折合 -7.5% 结契率）：未叠弱（0 层）或目标已满 5 层虚弱遭上限截断时净 -7.5%；单次额外 +1 层虚弱仅净 +0.5%，连续低层叠弱未触顶累计额外 +2 层时单件可达净 +8.5%，须凭多次低层叠弱、配安抚消敌意或激活「结契」共鸣方显稳定结契收益',
    lore: '从荒院枯井绳索上解下的绿锈小铜铃，轻晃一声虽惊兽性，却令敌势破绽纤毫毕现。',
  },
  {
    id: 'relic_shatter_net',
    name: '缚盾铁网',
    category: 'bond',
    rarity: 'uncommon',
    synergyTags: ['bond', 'breaker', 'weakness'],
    benefit: {
      type: 'weakness_on_break',
      value: 2,
    },
    drawback: {
      type: 'incoming_damage_mult',
      value: 1.13,
    },
    benefitText: '每当以技能或回声击破敌方护盾（回合末腐蚀破盾不触发），立刻额外施加 2 层「虚弱」（受 5 层上限约束），专为破盾结契队打造「碎盾即锁息」连段',
    drawbackText: '持网欺身破甲疏于自守，全队承受的敌方攻击与回声伤害提高 13%，面对无盾快攻敌阵将承受严峻血线压力（多件承伤增幅叠加至多 +200% / ×3.00，涵盖敌技、首领绝技与回声，不含腐蚀结算）',
    lore: '细密乌铁丝编成的古旧缠锁之器，专为在夜兽石甲崩裂的刹那顺势收束灵息。',
  },
  {
    id: 'relic_cinnabar_casket',
    name: '朱砂印匣',
    category: 'bond',
    rarity: 'rare',
    synergyTags: ['bond', 'recruit_sustain', 'weakness', 'elite_hunt'],
    benefit: {
      type: 'bond_rate_bonus',
      value: 0.21,
    },
    drawback: {
      type: 'heal_between_floors',
      value: -0.13,
    },
    benefitText: '结契成功率提高 21%（多件结契加成叠加至多 +50%，最终结契率钳制 5%–95%）且保留满额火力，可借高频结契迅速收束战局并稳步点亮兽谱共鸣',
    drawbackText: '印匣朱煞涸脉，过层休整回血骤减 13%，迫使凭高频结契速结战局与战内护盾回护打穿夜墟（存活基础 20%、下限 0% 不扣血；倒地复苏同受影响，基础 25%、钳制 5%–75%）',
    lore: '漆面剥落的紫檀印匣，内藏陈年朱砂印泥，启盖时红雾萦指，既引契约亦招反噬。',
  },
  // ==================== 批次3A新增战斗遗物 ====================
  {
    id: 'relic_cinder_flint',
    name: '赤燧火镰',
    category: 'combat',
    rarity: 'common',
    synergyTags: ['fire', 'burst', 'detonate'],
    benefit: {
      type: 'damage_mult',
      element: 'fire',
      value: 1.3,
    },
    drawback: {
      type: 'incoming_damage_mult',
      value: 1.1,
    },
    benefitText: '所有「火行」技能及火行引爆伤害提高 30%，鼓励跨族汇聚残薪、硫瘴与朱砂裂印打纯火速斩（多件伤害增幅叠加至多 +200% / ×3.00）',
    drawbackText: '炽焰焚身露绽，全队承受的敌方攻击与回声伤害提高 10%，迫使抢先手速爆或配护盾承压（多件承伤增幅叠加至多 +200% / ×3.00，涵盖敌技、首领绝技与回声，不含腐蚀结算）',
    lore: '古废窑边拾得的赤铁火镰，轻击燧石便火星四溅，映得断壁夜影骤亮。',
  },
  {
    id: 'relic_abyss_inkstone',
    name: '寒渊古砚',
    category: 'combat',
    rarity: 'common',
    synergyTags: ['water', 'control', 'burst'],
    benefit: {
      type: 'damage_mult',
      element: 'water',
      value: 1.3,
    },
    drawback: {
      type: 'max_hp_mult',
      value: 0.94,
    },
    benefitText: '所有「水行」技能及水行引爆伤害提高 30%，将暗潮、渊瘴与冷焰穿魂整合为跨族纯水控杀队（多件伤害增幅叠加至多 +200% / ×3.00）',
    drawbackText: '寒砚冰气侵脉，全队最大气血上限降低 6%，必须借水行控场与战内回复稳住血线',
    lore: '苔井石阶下掘出的端溪旧砚，砚池常蓄一泓不涸寒水，研墨时泛起微凉霜雾。',
  },
  {
    id: 'relic_ruin_pestle',
    name: '沉岩石杵',
    category: 'combat',
    rarity: 'common',
    synergyTags: ['earth', 'tank', 'breaker'],
    benefit: {
      type: 'damage_mult',
      element: 'earth',
      value: 1.22,
    },
    drawback: {
      type: 'bond_rate_bonus',
      value: -0.16,
    },
    benefitText: '所有「土行」技能及土行引爆伤害提高 22%，强化落碑、石磬余震与开窑重击的正面压制（多件伤害增幅叠加至多 +200% / ×3.00）',
    drawbackText: '石杵落地震骇兽魂，结契成功率降低 16%，舍弃沿途结契入谱、逼迫凭土行重攻硬撼强敌（多件结契减成叠加至多 -50%，最终结契率保底 5%）',
    lore: '坍塌药坊遗落的玄岩药杵，沉坠如岳，落手便能震裂青砖残瓦。',
  },
  {
    id: 'relic_brine_jar',
    name: '蚀盐陶罐',
    category: 'combat',
    rarity: 'uncommon',
    synergyTags: ['corrode', 'burst', 'debuff', 'detonate'],
    benefit: {
      type: 'clan_status_bonus',
      clan: 'corrode',
      statusId: 'corrode',
      value: 1,
    },
    drawback: {
      type: 'heal_between_floors',
      value: -0.06,
    },
    benefitText: '蚀渊族每次施加「腐蚀」额外 +1 层且保留完整身板，极速叠毒融甲并提速引爆（腐蚀削甲至多 60%，余层可叠至 99 层供毒耗与引爆）',
    drawbackText: '咸涩毒瘴阻滞沿途休养，每推进一层时的休整回血削减 6%，须凭战内吸盾与速清减少血耗（存活基础 20%、下限 0% 不扣血；倒地复苏同受影响，基础 25%、钳制 5%–75%）',
    lore: '封口崩裂的粗陶盐罐，罐身结满青白碱霜，触之蚀铁穿木、久散不消。',
  },
  {
    id: 'relic_seal_shackle',
    name: '玄石封枷',
    category: 'combat',
    rarity: 'common',
    synergyTags: ['seal', 'control', 'shield', 'detonate'],
    benefit: {
      type: 'clan_status_bonus',
      clan: 'seal',
      statusId: 'seal',
      value: 1,
    },
    drawback: {
      type: 'heal_between_floors',
      value: -0.03,
    },
    benefitText: '刻印族每次落印额外 +1 层「印记」且不折损直伤，高速触发印记减速与穿盾裂印连段（印记减速至多 -4 速，余层仍可叠加供引爆）',
    drawbackText: '沉枷寒气阻滞休养，过层休整回血削减 3%，迫使凭厚盾与先手控能减少跨层血损（存活基础 20%、下限 0% 不扣血；倒地复苏同受影响，基础 25%、钳制 5%–75%）',
    lore: '镇压古牢的刻篆青石沉枷，戴之如负山岳，每落一击皆携禁印余威。',
  },
  {
    id: 'relic_bone_flute',
    name: '裂骨夜笛',
    category: 'combat',
    rarity: 'uncommon',
    synergyTags: ['echo', 'detonate', 'backline', 'multi_hit'],
    benefit: {
      type: 'clan_status_bonus',
      clan: 'echo',
      statusId: 'echo',
      value: 2,
    },
    drawback: {
      type: 'hostility_delta',
      value: 6,
    },
    benefitText: '幽鸣族每次施加「回声」额外 +2 层，急速叠高「余音震律」与「断弦绝响」的引爆伤害',
    drawbackText: '凄厉骨啸惊扰暗廊兽群，敌方开场初始敌意提高 6 点，迫使搭配安抚技或放弃结契纯战速杀',
    lore: '残楼风口拾得的七孔兽骨短笛，微风穿窍便啸起绕梁不绝的凄清回音。',
  },
  {
    id: 'relic_bronze_clepsydra',
    name: '青铜漏壶',
    category: 'combat',
    rarity: 'rare',
    synergyTags: ['seal', 'burst', 'detonate', 'shield'],
    benefit: {
      type: 'damage_mult',
      clan: 'seal',
      value: 1.4,
    },
    drawback: {
      type: 'max_hp_mult',
      value: 0.9,
    },
    benefitText: '漏滴凝势增威，刻印族所有技能及裂印引爆伤害提高 40%，将刻印铁壁转化为高频重击核心（多件伤害增幅叠加至多 +200% / ×3.00）',
    drawbackText: '铜壶冷重耗损精气，全队最大气血上限降低 10%，须靠厚盾与封能稳住先手节奏',
    lore: '荒观更楼倾倒的青铜滴漏，铜绿半堵箭尺，滴水沉缓仿佛能凝滞敌势流转。',
  },
  {
    id: 'relic_jade_bi',
    name: '寒玉残璧',
    category: 'combat',
    rarity: 'rare',
    synergyTags: ['shield', 'seal', 'tempo'],
    benefit: {
      type: 'start_shield',
      value: 16,
    },
    drawback: {
      type: 'max_hp_mult',
      value: 0.88,
    },
    benefitText: '每场战斗开场为首发夜兽赋予 16 点寒玉护盾，凭借每战再生的厚障无伤换取先手爆发窗口',
    drawbackText: '寒玉汲精微损根本，全队最大气血上限降低 12%，护盾一破或遇穿盾重击仍须稳控血线',
    lore: '祭坛瓦砾中掘出的半阙青白玉璧，触之生寒，能在交锋刹那凝起清冷玉障。',
  },
  {
    id: 'relic_bronze_cauldron',
    name: '镇岳铜鼎',
    category: 'combat',
    rarity: 'rare',
    synergyTags: ['tank', 'sustain', 'detonate'],
    benefit: {
      type: 'incoming_damage_mult',
      value: 0.88,
    },
    drawback: {
      type: 'damage_mult',
      value: 0.88,
    },
    benefitText: '铜鼎镇气卸去重锋，全队承受的敌方攻击与回声伤害降低 12%（多件减伤叠加至多 -75% / ×0.25，涵盖敌技、首领绝技与回声，不含腐蚀结算），抬高多回合缠斗与首领持久战容错',
    drawbackText: '鼎重滞兵微敛疾锋，全队直接伤害降低 12%（引爆结算不受此减成），更宜围绕腐蚀毒耗与状态引爆构建铁壁耗战阵（多件直伤减成叠加至多 -75% / ×0.25）',
    lore: '三足覆锈的旧朝青铜小鼎，沉浑厚重，置于阵前便如古岳镇潮、稳承烈锋。',
  },
  {
    id: 'relic_dark_iron_bell',
    name: '玄铁古钟',
    category: 'combat',
    rarity: 'rare',
    synergyTags: ['tank', 'bruiser', 'ember'],
    benefit: {
      type: 'max_hp_mult',
      value: 1.18,
    },
    drawback: {
      type: 'heal_between_floors',
      value: -0.1,
    },
    benefitText: '玄铁钟气护持筋骨，全队最大气血上限提高 18%，单战血池大增，从容承接首领爆发或燃血重击',
    drawbackText: '钟煞隔阻沿途生机，过层休整回血削减 10%，须靠厚盾与战内回血维持深层续航（存活基础 20%、下限 0% 不扣血；倒地复苏同受影响，基础 25%、钳制 5%–75%）',
    lore: '残寺塌梁下悬存的玄铁覆钟，浑厚余韵强骨壮脉，却令草木清露近身即涸。',
  },
  // ==================== 批次3A新增地牢/战斗遗物 ====================
  {
    id: 'relic_mist_clasp',
    name: '隐雾铜扣',
    category: 'dungeon',
    rarity: 'common',
    synergyTags: ['dungeon', 'sustain', 'tank', 'scout'],
    benefit: {
      type: 'incoming_damage_mult',
      value: 0.95,
    },
    drawback: {
      type: 'bond_rate_bonus',
      value: -0.04,
    },
    benefitText: '暗雾掩形卸去锐锋，全队承受的敌方攻击与回声伤害降低 5%（多件减伤叠加至多 -75% / ×0.25，涵盖敌技、首领绝技与回声，不含腐蚀结算）且保留满额输出，稳固暗廊长线推进容错',
    drawbackText: '敛息藏影微隔灵契，结契成功率降低 4%，更宜少结契多凭首发精锐稳推遗迹（多件结契减成叠加至多 -50%，最终结契率保底 5%）',
    lore: '昔年斥候披风遗落的暗纹铜扣，扣紧便与夜雾同息，既能化卸来袭重击，亦令夜兽生出疏离。',
  },
  {
    id: 'relic_watch_buckler',
    name: '巡廊木盾',
    category: 'dungeon',
    rarity: 'common',
    synergyTags: ['dungeon', 'shield', 'tempo', 'seal'],
    benefit: {
      type: 'start_shield',
      value: 10,
    },
    drawback: {
      type: 'heal_between_floors',
      value: -0.06,
    },
    benefitText: '每场战斗开场为首发夜兽赋予 10 点木盾且不减输出，每入一室皆能稳稳缓冲首轮冲击',
    drawbackText: '负盾夜巡耗神费力，过层休整回血削减 6%，长线损耗须靠每战再生木盾或战内回复兜底（存活基础 20%、下限 0% 不扣血；倒地复苏同受影响，基础 25%、钳制 5%–75%）',
    lore: '荒城夜卒弃于石阶的包铁硬木圆盾，盾面刀痕犹在，宜于守巷迎敌却累于长途休整。',
  },
  {
    id: 'relic_pilgrim_bowl',
    name: '苦行陶钵',
    category: 'dungeon',
    rarity: 'uncommon',
    synergyTags: ['dungeon', 'sustain', 'detonate'],
    benefit: {
      type: 'heal_between_floors',
      value: 0.14,
    },
    drawback: {
      type: 'damage_mult',
      value: 0.95,
    },
    benefitText: '每推进一层全队额外回复 14% 最大气血，大幅增强长线清图与多战磨血的容错（存活基础 20%、叠加至多 70%；倒地复苏同受影响，基础 25%、钳制 5%–75%）',
    drawbackText: '持钵苦行须敛锐锋，全队直接伤害降低 5%（引爆结算不受此减成），迫使改打稳守续航与状态引爆（多件直伤减成叠加至多 -75% / ×0.25）',
    lore: '枯泉旁旧僧遗落的粗胎陶钵，每过一阶皆聚冷露润脉，却容不得半点躁急杀意。',
  },
  {
    id: 'relic_jade_pendant',
    name: '素玉佩玦',
    category: 'combat',
    rarity: 'uncommon',
    synergyTags: ['burst', 'breaker'],
    benefit: {
      type: 'damage_mult',
      value: 1.12,
    },
    drawback: {
      type: 'heal_between_floors',
      value: -0.07,
    },
    benefitText: '玉振清鸣催动全阵攻势，全队所有技能及状态引爆伤害提高 12%，适配跨系混编速斩队（多件伤害增幅叠加至多 +200% / ×3.00）',
    drawbackText: '寒玉佩身涩阻清露，每层推进时的休整回血削减 7%，迫使凭速战收割与战内护盾保住血线（存活基础 20%、下限 0% 不扣血；倒地复苏同受影响，基础 25%、钳制 5%–75%）',
    lore: '雕饰云纹的缺口白玉佩玦，悬于腰际清越催锋，却令沿途生机难聚。',
  },
  {
    id: 'relic_war_drum',
    name: '破阵皮鼓',
    category: 'dungeon',
    rarity: 'rare',
    synergyTags: ['dungeon', 'sustain', 'bruiser'],
    benefit: {
      type: 'heal_between_floors',
      value: 0.17,
    },
    drawback: {
      type: 'incoming_damage_mult',
      value: 1.04,
    },
    benefitText: '擂鼓振气每推进一层全队额外回复 17% 最大气血且保满火力结契，大幅强化跨层连战与持久磨血续航（存活基础 20%、叠加至多 70%；倒地复苏同受影响，基础 25%、钳制 5%–75%）',
    drawbackText: '疾鼓催战疏于戒备，全队承受的敌方攻击与回声伤害提高 4%，须靠厚盾与控场扛过单战强攻方能兑现战后速愈（多件承伤增幅叠加至多 +200% / ×3.00，涵盖敌技、首领绝技与回声，不含腐蚀结算）',
    lore: '残关箭楼拾得的裂漆牛皮战鼓，敲响便战后速愈、血气再涌，却令阵前守势微露破绽。',
  },
  // ==================== 批次3A新增结契遗物 (bond +5 -> 共 10) ====================
  {
    id: 'relic_offering_bowl',
    name: '息戾供碗',
    category: 'bond',
    rarity: 'common',
    synergyTags: ['bond', 'weakness', 'control'],
    benefit: {
      type: 'bond_rate_bonus',
      value: 0.14,
    },
    drawback: {
      type: 'incoming_damage_mult',
      value: 1.1,
    },
    benefitText: '冷灰残香先声示诚，全队结契成功率稳定提高 14%（不受敌意归零封顶限制，多件结契加成叠加至多 +50%，最终结契率钳制 5%–95%）且保留满额火力，适配控弱结契流',
    drawbackText: '敞怀献供疏于守御，全队承受的敌方攻击与回声伤害提高 10%，拖延战局将承受额外血线代价（多件承伤增幅叠加至多 +200% / ×3.00，涵盖敌技、首领绝技与回声，不含腐蚀结算）',
    lore: '荒庙石龛前的裂纹青瓷供碗，盛以旧香冷灰便可平息兽戾、引灵入契，却也令持碗者无暇举盾。',
  },
  {
    id: 'relic_bone_harpoon',
    name: '碎甲骨钩',
    category: 'bond',
    rarity: 'common',
    synergyTags: ['bond', 'breaker', 'weakness'],
    benefit: {
      type: 'weakness_on_break',
      value: 1,
    },
    drawback: {
      type: 'max_hp_mult',
      value: 0.93,
    },
    benefitText: '每当以技能或回声击破敌方护盾（回合末腐蚀破盾不触发），额外施加 1 层「虚弱」（受 5 层上限约束）且保留完整输出与休整，顺势抢抓碎盾结契窗口',
    drawbackText: '骨钩轻锋难护周身，全队最大气血上限降低 7%，面对无盾快攻敌阵须谨慎稳控血线',
    lore: '兽骨打磨的倒刺钩镰，专于护盾龟裂的刹那勾出破绽，握柄常年透着阴冷寒气。',
  },
  {
    id: 'relic_spirit_ring',
    name: '灵犀契环',
    category: 'bond',
    rarity: 'uncommon',
    synergyTags: ['bond', 'recruit_sustain', 'weakness', 'echo'],
    benefit: {
      type: 'bond_rate_bonus',
      value: 0.19,
    },
    drawback: {
      type: 'max_hp_mult',
      value: 0.89,
    },
    benefitText: '结契成功率提高 19%（多件结契加成叠加至多 +50%，最终结契率钳制 5%–95%）且保留满额火力，可凭高额直伤快速压低状态并高频结契强敌',
    drawbackText: '以血通契耗损根基，全队最大气血上限降低 11%，须借高频结契速结战局与护盾控场对冲脆身风险',
    lore: '缠绕旧红线的青铜双耳契环，轻摇即与夜兽神息相通，却须分出持环者一缕精气。',
  },
  {
    id: 'relic_blunt_chisel',
    name: '钝锋破凿',
    category: 'bond',
    rarity: 'uncommon',
    synergyTags: ['bond', 'calm', 'weakness', 'seal'],
    benefit: {
      type: 'hostility_delta',
      value: -24,
    },
    drawback: {
      type: 'heal_between_floors',
      value: -0.03,
    },
    benefitText: '钝锋示弱不惊兽性，每场战斗敌方开场初始敌意降低 24 点（至多等效提高 12% 结契率；敌意最低降至 0，溢出减免转存缓冲可抵消后续结契失败激怒），显著扩大前期无损结契窗口',
    drawbackText: '沉凿寒息微滞休养，每推进一层时的休整回血削减 3%，须凭高频结契速结战局减少消耗（存活基础 20%、下限 0% 不扣血；倒地复苏同受影响，基础 25%、钳制 5%–75%）',
    lore: '刃口刻意磨钝的青铜石凿，专敲石甲而不惊兽脉，是旧时守夜人安抚夜兽的巧器。',
  },
  {
    id: 'relic_oath_snare',
    name: '绝路契索',
    category: 'bond',
    rarity: 'common',
    synergyTags: ['bond', 'elite_hunt', 'weakness'],
    benefit: {
      type: 'bond_rate_bonus',
      value: 0.04,
    },
    drawback: {
      type: 'evade_cost_delta',
      value: 0.1,
    },
    benefitText: '结契成功率提高 4%（多件结契加成叠加至多 +50%，最终结契率钳制 5%–95%）且不削减单战攻防战力，专为正面稳推进房与早期铺垫结契而设',
    drawbackText: '携索入廊只进不退，探索视野 -1 且战斗撤退引起的本层敌意增幅翻倍（+100%，升至 20 点敌意），断绝撤退退路、每房皆须正面结契（撤退敌意增幅叠加钳制 -100%–+100% / 0–20 点，视野修正钳制 -2–+3）',
    lore: '浸过松烟与古漆的铁芯契索，收放沉稳不损己身，唯契索一出便再无避战回旋余地。',
  },

  // ==================== Batch 4 新增战斗遗物 (combat +5 -> 27) ====================
  {
    id: 'relic_verdigris_dagger',
    name: '铜绿残匕',
    category: 'combat',
    rarity: 'common',
    synergyTags: ['corrode', 'burst', 'detonate'],
    benefit: {
      type: 'damage_mult',
      clan: 'corrode',
      value: 1.28,
    },
    drawback: {
      type: 'incoming_damage_mult',
      value: 1.08,
    },
    benefitText: '蚀渊族所有技能及腐蚀引爆伤害提高 28%，让蚀渊队兼具直击破阵与引爆收官火力（多件伤害增幅叠加至多 +200% / ×3.00）',
    drawbackText: '铜锈毒煞反蚀己甲，全队承受的敌方攻击与回声伤害提高 8%，须靠盐盾或虚弱压攻稳住前排（多件承伤增幅叠加至多 +200% / ×3.00，涵盖敌技、首领绝技与回声，不含腐蚀结算）',
    lore: '埋于枯井湿苔下的绿锈断匕，刃槽凝着不干铜毒，专助蚀渊夜兽撕开硬壳。',
  },
  {
    id: 'relic_jade_peg',
    name: '残弦玉轸',
    category: 'combat',
    rarity: 'common',
    synergyTags: ['echo', 'burst', 'backline', 'detonate'],
    benefit: {
      type: 'damage_mult',
      clan: 'echo',
      value: 1.07,
    },
    drawback: {
      type: 'heal_between_floors',
      value: -0.03,
    },
    benefitText: '幽鸣族所有技能及回声引爆伤害提高 7%，稳步放大越排连斩与「余音震律」输出（多件伤害增幅叠加至多 +200% / ×3.00）',
    drawbackText: '急弦脆震暗耗元气，每推进一层时的休整回血削减 3%，幽鸣薄身更须谨慎换阵保血（存活基础 20%、下限 0% 不扣血；倒地复苏同受影响，基础 25%、钳制 5%–75%）',
    lore: '古琴残轸上剥落的青灰玉栓，轻旋半寸便生急弦杀音，既催锋芒亦损周身护持。',
  },
  {
    id: 'relic_ember_iron',
    name: '焦炭火斗',
    category: 'combat',
    rarity: 'uncommon',
    synergyTags: ['ember', 'burst', 'detonate'],
    benefit: {
      type: 'damage_mult',
      clan: 'ember',
      value: 1.18,
    },
    drawback: {
      type: 'heal_between_floors',
      value: -0.07,
    },
    benefitText: '残薪族所有技能及薪火引爆伤害提高 18%，全面抬高燃血重击与「薪尽爆燃」爆发上限（多件伤害增幅叠加至多 +200% / ×3.00）',
    drawbackText: '炭火炙脉微阻清露，每推进一层时的休整回血削减 7%，须靠战内自愈与速斩控制血线（存活基础 20%、下限 0% 不扣血；倒地复苏同受影响，基础 25%、钳制 5%–75%）',
    lore: '废窑墙角拾得的乌铁长柄火斗，斗腹尚存暗红余炭，一经挥动便催起烈焰骤燃。',
  },
  {
    id: 'relic_corridor_chime',
    name: '回廊编磬',
    category: 'combat',
    rarity: 'rare',
    synergyTags: ['echo', 'swap', 'backline', 'multi_hit'],
    benefit: {
      type: 'echo_ratio_bonus',
      clan: 'echo',
      value: 1.9,
    },
    drawback: {
      type: 'heal_between_floors',
      value: -0.03,
    },
    benefitText: '幽鸣族「回声」在回合末与换人时结算的余响伤害额外放大 190%（×2.90；多件回声增幅叠加至多 +200% / ×3.00）且保留完整气血上限，将高频轮换推至清场顶峰',
    drawbackText: '石磬清振久绕难息，每推进一层时的休整回血削减 3%，须凭高额回声余响速结战局减少损耗（存活基础 20%、下限 0% 不扣血；倒地复苏同受影响，基础 25%、钳制 5%–75%）',
    lore: '悬于残殿长廊尽头的半列青石古磬，一击未绝而数响叠加，空谷回音足以震裂石甲。',
  },
  {
    id: 'relic_crimson_chalice',
    name: '赤髓玉卮',
    category: 'combat',
    rarity: 'rare',
    synergyTags: ['ember', 'self_damage', 'low_hp', 'burst'],
    benefit: {
      type: 'self_hp_cost_mult',
      value: 0.35,
    },
    drawback: {
      type: 'bond_rate_bonus',
      value: -0.1,
    },
    benefitText:
      '所有消耗自身气血比例的技能血耗降低 65%（×0.35；多件血耗减免叠加至多 -75% / ×0.25，至少耗 1 血）且保留完整气血上限，让燃血重击近乎无损连发',
    drawbackText: '血玉煞气微扰灵契共鸣，全队结契成功率降低 10%，更宜偏重残薪重焰强推推进（多件结契减成叠加至多 -50%，最终结契率保底 5%）',
    lore: '旧祭台地砖下掘出的暗红玉卮，杯壁浸满千年赤脂，能代持器者承去大半燃血反噬。',
  },

  // ==================== Batch 4 新增地牢遗物 (dungeon +3 -> 11) ====================
  {
    id: 'relic_stone_pack',
    name: '负石行囊',
    category: 'dungeon',
    rarity: 'common',
    synergyTags: ['dungeon', 'tank', 'bruiser', 'detonate', 'sustain'],
    benefit: {
      type: 'max_hp_mult',
      value: 1.1,
    },
    drawback: {
      type: 'damage_mult',
      value: 0.89,
    },
    benefitText: '全队最大气血上限提高 10% 且保留完整过层休整，显著抬高前期容错与持久战血池',
    drawbackText: '负石沉肩滞缓挥锋，全队直接伤害降低 11%（引爆结算不受此减成），更宜搭配腐蚀、引爆与盾防耗战（多件直伤减成叠加至多 -75% / ×0.25）',
    lore: '旧守夜人装满镇石与干药的粗麻行囊，背之气血充沛，却令出招难展凌厉疾势。',
  },
  {
    id: 'relic_garrison_plate',
    name: '戍关石甲',
    category: 'dungeon',
    rarity: 'uncommon',
    synergyTags: ['dungeon', 'shield', 'tank', 'tempo', 'seal'],
    benefit: {
      type: 'start_shield',
      value: 15,
    },
    drawback: {
      type: 'incoming_damage_mult',
      value: 1.1,
    },
    benefitText: '每场战斗开场为首发夜兽赋予 15 点石甲护盾且不折损气血上限与输出，稳吃暗廊遭遇的首轮冲击',
    drawbackText: '重甲缝隙笨拙难避，全队承受的敌方攻击与回声伤害提高 10%，护盾健在时占尽先机、拖入持久战破盾后便须速切防线止损（多件承伤增幅叠加至多 +200% / ×3.00，涵盖敌技、首领绝技与回声，不含腐蚀结算）',
    lore: '荒关石门旁卸下的厚重片甲，虽已斑驳生苔，披挂入廊仍能替首发夜兽硬挡开局杀锋，唯盾碎后极难闪避重击。',
  },
  {
    id: 'relic_watch_clapper',
    name: '启更梆子',
    category: 'dungeon',
    rarity: 'common',
    synergyTags: ['dungeon', 'charge', 'tempo', 'control', 'burst'],
    benefit: {
      type: 'start_charge',
      value: 1,
    },
    drawback: {
      type: 'incoming_damage_mult',
      value: 1.08,
    },
    benefitText: '全队每场战斗开场额外获得 +1 点充能，加快首回合施放耗 1~2 充能的控场、群蚀或清场技节奏（若上战充能归零则本战起手为 1 点，多件开场充能叠加至多 4/4）',
    drawbackText: '敲梆示警露迹招攻，全队承受的敌方攻击与回声伤害提高 8%，须靠先手控场与护盾稳住前两回合（多件承伤增幅叠加至多 +200% / ×3.00，涵盖敌技、首领绝技与回声，不含腐蚀结算）',
    lore: '昔年打更人悬于腰间的老枣木梆子，入室轻叩一声便先聚灵气，却也因梆声露迹引来敌方重击。',
  },

  // ==================== Batch 4 新增结契/破盾压攻遗物 (bond +1 -> 10, combat +1 -> 29) ====================
  {
    id: 'relic_hush_talisman',
    name: '止息玉符',
    category: 'bond',
    rarity: 'uncommon',
    synergyTags: ['bond', 'weakness', 'control'],
    benefit: {
      type: 'clan_status_bonus',
      statusId: 'weakness',
      value: 2,
    },
    drawback: {
      type: 'heal_between_floors',
      value: -0.09,
    },
    benefitText: '全队任意夜兽施加「虚弱」时额外 +2 层（受 5 层上限约束）且保留满额火力与敌意基准，加速压攻与叠弱创造稳健结契窗口',
    drawbackText: '寒符定息暗耗余力，每推进一层时的休整回血削减 9%，须凭高频叠弱降攻减少单战损耗（存活基础 20%、下限 0% 不扣血；倒地复苏同受影响，基础 25%、钳制 5%–75%）',
    lore: '青灰残玉雕成的止息窄符，悬于阵前可令敌方锐势渐颓，换来从容结契之隙。',
  },
  {
    id: 'relic_breach_lock',
    name: '裂障玄锁',
    category: 'combat',
    rarity: 'rare',
    synergyTags: ['breaker', 'weakness', 'control'],
    benefit: {
      type: 'weakness_on_break',
      value: 3,
    },
    drawback: {
      type: 'bond_rate_bonus',
      value: -0.28,
    },
    benefitText: '每当以技能或回声击破敌方护盾（回合末腐蚀破盾不触发），立刻额外施加 3 层「虚弱」（至多叠至 5 层上限），单次破盾即可强力压低敌攻',
    drawbackText: '重锁镇煞令夜兽惊惧抗拒，全队结契成功率降低 28%，须舍弃频繁结契、转向纯战强拆破盾压攻推进（多件结契减成叠加至多 -50%，最终结契率保底 5%）',
    lore: '旧地宫铁门遗落的玄铁连环锁，专趁夜兽护壁碎裂刹那扣锁其气脉，令其攻势顿竭。',
  },

  // ==================== Batch 5A 新增战斗遗物 (combat +5 -> 34) ====================
  {
    id: 'relic_amber_chime',
    name: '残珀小铎',
    category: 'combat',
    rarity: 'common',
    synergyTags: ['echo', 'swap', 'backline', 'multi_hit'],
    benefit: {
      type: 'echo_ratio_bonus',
      clan: 'echo',
      value: 0.45,
    },
    drawback: {
      type: 'incoming_damage_mult',
      value: 1.03,
    },
    benefitText:
      '幽鸣族「回声」在回合末与换人时结算的余响伤害额外放大 45%（×1.45；多件回声增幅叠加至多 +200% / ×3.00），补强前期高频轮换的余韵补刀',
    drawbackText:
      '残珀轻脆难护周身，全队承受的敌方攻击与回声伤害提高 3%，须借换阵与先手压低正面承伤（多件承伤增幅叠加至多 +200% / ×3.00，涵盖敌技、首领绝技与回声，不含腐蚀结算）',
    lore: '旧窗棂边拾得的琥珀小铎，虽已半裂，摇动时仍能替幽鸣余韵续上一缕轻响。',
  },
  {
    id: 'relic_ash_ladle',
    name: '冷灰铜勺',
    category: 'combat',
    rarity: 'common',
    synergyTags: ['ember', 'self_damage', 'low_hp', 'burst'],
    benefit: {
      type: 'self_hp_cost_mult',
      value: 0.65,
    },
    drawback: {
      type: 'heal_between_floors',
      value: -0.03,
    },
    benefitText:
      '所有消耗自身气血比例的技能血耗降低 35%（×0.65；多件血耗减免叠加至多 -75% / ×0.25，至少耗 1 血），让前期燃血起手与控血续航更从容可控',
    drawbackText:
      '冷灰敛息略滞沿途休养，每推进一层时的休整回血削减 3%，更宜以高频燃血与战内护盾推进（存活基础 20%、下限 0% 不扣血；倒地复苏同受影响，基础 25%、钳制 5%–75%）',
    lore: '古窑炉膛边遗落的短柄铜灰勺，勺腹久经炭火炙烤，可替持器者分去逾三成燃血反噬。',
  },
  {
    id: 'relic_obsidian_jade',
    name: '墨玉剑珌',
    category: 'combat',
    rarity: 'rare',
    synergyTags: ['burst', 'breaker'],
    benefit: {
      type: 'damage_mult',
      value: 1.21,
    },
    drawback: {
      type: 'max_hp_mult',
      value: 0.88,
    },
    benefitText:
      '墨玉催动全阵锐势，全队所有技能及状态引爆伤害提高 21%，全面拔高跨族强攻与爆发上限（多件伤害增幅叠加至多 +200% / ×3.00）',
    drawbackText:
      '古玉阴寒暗耗气血，全队最大气血上限降低 12%，须凭高额输出抢先破敌或借护盾兜底',
    lore: '旧鞘尽毁后仅存的漆黑玉珌，握之寒意透腕，却能将全队攻势凝成一线直穿重甲。',
  },
  {
    id: 'relic_seal_scepter',
    name: '玄印石圭',
    category: 'combat',
    rarity: 'rare',
    synergyTags: ['seal', 'detonate', 'control', 'shield'],
    benefit: {
      type: 'clan_status_bonus',
      clan: 'seal',
      statusId: 'seal',
      value: 3,
    },
    drawback: {
      type: 'max_hp_mult',
      value: 0.95,
    },
    benefitText:
      '刻印族每次落印额外 +3 层「印记」且保留完整直伤，单发即可叠出高阶减速并大幅放大引印爆发与吸盾收益（印记减速至多 -4 速，余层可叠至 99 层供引爆）',
    drawbackText:
      '古圭寒篆暗耗精气，全队最大气血上限降低 5%，须凭高频叠印吸盾与封能控场稳住前排',
    lore: '废坛地基下起出的玄青石圭，圭身深镌连环重篆，一印落处便如三印并叠、镇压敌势。',
  },
  {
    id: 'relic_kiln_hammer',
    name: '窑火铁锤',
    category: 'combat',
    rarity: 'rare',
    synergyTags: ['ember', 'burst', 'detonate'],
    benefit: {
      type: 'damage_mult',
      clan: 'ember',
      value: 1.36,
    },
    drawback: {
      type: 'incoming_damage_mult',
      value: 1.09,
    },
    benefitText:
      '残薪族所有技能及薪火引爆伤害提高 36%，将燃血重击与「薪尽爆燃」收官火力推至顶峰（多件伤害增幅叠加至多 +200% / ×3.00）',
    drawbackText:
      '锻锤炽烈迫使舍防猛攻，全队承受的敌方攻击与回声伤害提高 9%，须借护盾与速斩化解反扑（多件承伤增幅叠加至多 +200% / ×3.00，涵盖敌技、首领绝技与回声，不含腐蚀结算）',
    lore: '塌陷古窑里掘出的锻铁重锤，锤面凝着赤红熔渣，挥落之间余焰骤炽、势不可挡。',
  },

  // ==================== Batch 5A 新增地牢遗物 (dungeon +3 -> 14) ====================
  {
    id: 'relic_dew_cup',
    name: '晨露陶杯',
    category: 'dungeon',
    rarity: 'common',
    synergyTags: ['dungeon', 'sustain', 'ember', 'low_hp'],
    benefit: {
      type: 'heal_between_floors',
      value: 0.07,
    },
    drawback: {
      type: 'max_hp_mult',
      value: 0.94,
    },
    benefitText:
      '每推进一层全队额外回复 7% 最大气血，稳步抚平暗廊连战累积的血线磨损（存活基础 20%、叠加至多 70%；倒地复苏同受影响，基础 25%、钳制 5%–75%）',
    drawbackText:
      '浅胎粗杯难纳盈气，全队最大气血上限降低 6%，单战爆发容错略降、更宜打长线稳推',
    lore: '枯井石栏上遗留的粗陶小杯，每逢晨雾沉降便聚起一汪甘露，虽浅却足以润脉续行。',
  },
  {
    id: 'relic_iron_sash',
    name: '玄铁护腰',
    category: 'dungeon',
    rarity: 'uncommon',
    synergyTags: ['dungeon', 'tank', 'bruiser', 'sustain'],
    benefit: {
      type: 'max_hp_mult',
      value: 1.15,
    },
    drawback: {
      type: 'incoming_damage_mult',
      value: 1.08,
    },
    benefitText:
      '全队最大气血上限提高 15% 且保留完整火力与休整，大幅撑开血池并放大按比例回血与燃血容错',
    drawbackText:
      '铁带沉重稍滞闪避，全队承受的敌方攻击与回声伤害提高 8%，面对高频集火须靠厚血与回复周转（多件承伤增幅叠加至多 +200% / ×3.00，涵盖敌技、首领绝技与回声，不含腐蚀结算）',
    lore: '古驿护卫卸下的锻铁宽带，束于腰际筋骨倍健，唯铁叶沉坠难避轻捷袭锋。',
  },
  {
    id: 'relic_gauze_cloak',
    name: '青纱暗披',
    category: 'dungeon',
    rarity: 'uncommon',
    synergyTags: ['dungeon', 'tank', 'seal', 'scout'],
    benefit: {
      type: 'incoming_damage_mult',
      value: 0.9,
    },
    drawback: {
      type: 'heal_between_floors',
      value: -0.08,
    },
    benefitText:
      '青纱障目卸去来势，全队承受的敌方攻击与回声伤害降低 10%（多件减伤叠加至多 -75% / ×0.25，涵盖敌技、首领绝技与回声，不含腐蚀结算）且保留满额火力，大幅稳固暗廊长线承伤',
    drawbackText:
      '寒纱覆体微隔生机，每推进一层时的休整回血削减 8%，须凭减伤与战内护盾减少跨层损耗（存活基础 20%、下限 0% 不扣血；倒地复苏同受影响，基础 25%、钳制 5%–75%）',
    lore: '残楼帷幔裁改的墨青薄披，夜色下微光难透，既能卸去锋锐重击，亦令沿途休养稍缓。',
  },

  // ==================== Batch 5A 新增结契遗物 (bond +2 -> 12) ====================
  {
    id: 'relic_moss_tassel',
    name: '蚀藤契穗',
    category: 'bond',
    rarity: 'uncommon',
    synergyTags: ['bond', 'corrode', 'weakness', 'control'],
    benefit: {
      type: 'clan_status_bonus',
      clan: 'corrode',
      statusId: 'weakness',
      value: 3,
    },
    drawback: {
      type: 'max_hp_mult',
      value: 0.96,
    },
    benefitText:
      '蚀渊族每次施加「虚弱」时额外 +3 层（受 5 层上限约束），配合「腐渊溃爆」「渊潮漫蚀」或「冷苔润契」单发即可叠出高额减攻与结契窗口',
    drawbackText:
      '藤穗引瘴暗耗气血，全队最大气血上限降低 4%，未及时压低敌攻时前排将承压加重',
    lore: '青藤缠结蚀玉编成的旧契穗，悬于蚀渊夜兽身侧可借微瘴令强敌气力骤泄、甘愿受契。',
  },
  {
    id: 'relic_echo_knot',
    name: '回响契结',
    category: 'bond',
    rarity: 'uncommon',
    synergyTags: ['bond', 'echo', 'weakness', 'control'],
    benefit: {
      type: 'clan_status_bonus',
      clan: 'echo',
      statusId: 'weakness',
      value: 3,
    },
    drawback: {
      type: 'damage_mult',
      value: 0.97,
    },
    benefitText:
      '幽鸣族每次施加「虚弱」时额外 +3 层（受 5 层上限约束），配合「余音震律」「潮音镇息」或「夜泉敛气」疾速压攻并打开结契窗口',
    drawbackText:
      '留韵示诚微敛杀锋，全队直接伤害降低 3%（引爆结算不受此减成），更宜凭叠弱控场与高频结契推进（多件直伤减成叠加至多 -75% / ×0.25）',
    lore: '旧琴丝编成的同心丝结，随幽鸣余韵轻震即可令暗廊夜兽卸去戒心、顺势入契。',
  },

  // ==================== Batch 5C-1 新增战斗遗物 (combat +6 -> 40) ====================
  {
    id: 'relic_loess_seal',
    name: '玄土镇石',
    category: 'combat',
    rarity: 'uncommon',
    synergyTags: ['earth', 'tank', 'breaker'],
    benefit: {
      type: 'damage_mult',
      element: 'earth',
      value: 1.38,
    },
    drawback: {
      type: 'heal_between_floors',
      value: -0.05,
    },
    benefitText: '所有「土行」技能及土行引爆伤害提高 38%，显著放大落碑、石磬余震与开窑重焰的跨族正面压制（多件伤害增幅叠加至多 +200% / ×3.00）',
    drawbackText: '沉石寒气阻滞沿途休养，每推进一层时的休整回血削减 5%，须靠护盾与战内回复稳住跨层血线（存活基础 20%、下限 0% 不扣血；倒地复苏同受影响，基础 25%、钳制 5%–75%）',
    lore: '古殿地基深处起出的厚重玄土镇石，沉稳压阵可助土行重击裂甲穿壁，唯阴寒之气涩阻草木生机。',
  },
  {
    id: 'relic_seal_mallet',
    name: '青石印槌',
    category: 'combat',
    rarity: 'common',
    synergyTags: ['seal', 'burst', 'detonate', 'shield'],
    benefit: {
      type: 'damage_mult',
      clan: 'seal',
      value: 1.22,
    },
    drawback: {
      type: 'heal_between_floors',
      value: -0.06,
    },
    benefitText: '刻印族所有技能及裂印引爆伤害提高 22%，强化前期落碑、朱砂裂印与熔印崩壁的正面压制（多件伤害增幅叠加至多 +200% / ×3.00）',
    drawbackText: '重槌寒石阻滞沿途休养，每推进一层时的休整回血削减 6%，须靠厚盾与战内回复稳住跨层血线（存活基础 20%、下限 0% 不扣血；倒地复苏同受影响，基础 25%、钳制 5%–75%）',
    lore: '旧印坊用来拓印碑铭的青石方槌，石面沾着经年未褪的朱砂，落手沉劲却耗神难憩。',
  },
  {
    id: 'relic_charred_tongs',
    name: '焦铁火钳',
    category: 'combat',
    rarity: 'common',
    synergyTags: ['ember', 'burst', 'detonate'],
    benefit: {
      type: 'damage_mult',
      clan: 'ember',
      value: 1.12,
    },
    drawback: {
      type: 'max_hp_mult',
      value: 0.94,
    },
    benefitText: '残薪族所有技能及薪火引爆伤害提高 12%，平缓抬高前期燃血重击与薪火爆发的清场效率（多件伤害增幅叠加至多 +200% / ×3.00）',
    drawbackText: '热钳夹炭微灼心脉，全队最大气血上限降低 6%，燃血控血时须更谨慎留足护盾容错',
    lore: '荒窑灰坑边遗落的锻铁长火钳，钳口尚凝黑红灰痂，既能拨旺残焰亦易灼伤持器之手。',
  },
  {
    id: 'relic_bronze_plectrum',
    name: '铜拨残弦',
    category: 'combat',
    rarity: 'uncommon',
    synergyTags: ['echo', 'burst', 'backline', 'detonate'],
    benefit: {
      type: 'damage_mult',
      clan: 'echo',
      value: 1.36,
    },
    drawback: {
      type: 'incoming_damage_mult',
      value: 1.05,
    },
    benefitText: '幽鸣族所有技能及回声引爆伤害提高 36%，大幅强化越排多段点杀与「余音震律」清场威力（多件伤害增幅叠加至多 +200% / ×3.00）',
    drawbackText: '铜拨激弦破空露隙，全队承受的敌方攻击与回声伤害提高 5%，幽鸣薄身更须勤换阵规避重击（多件承伤增幅叠加至多 +200% / ×3.00，涵盖敌技、首领绝技与回声，不含腐蚀结算）',
    lore: '古瑟断槽间寻获的绿锈青铜琴拨，指落弦急声穿石壁，唯杀音过烈令周身门户洞开。',
  },
  {
    id: 'relic_kiln_bellows',
    name: '古窑风箱',
    category: 'combat',
    rarity: 'rare',
    synergyTags: ['ember', 'detonate'],
    benefit: {
      type: 'clan_status_bonus',
      clan: 'ember',
      statusId: 'ember',
      value: 2,
    },
    drawback: {
      type: 'damage_mult',
      value: 0.97,
    },
    benefitText: '残薪族每次叠「薪火」额外 +2 层，单发蓄薪技即可一步跨过 3 层「薪尽爆燃」门槛并极速叠满 5 层薪火增伤与放大炼盾转化（薪火被动增伤 5 层封顶 +30%，余层可叠至 99 层供引爆）',
    drawbackText:
      '风箱急鼓散焰耗势，全队常规技能直伤降低 3%（引爆不受减成；多件直伤减成叠加至多 -75% / ×0.25），与余烬灯芯结契代价及残炭火折回血代价正交分轨，更宜走叠薪引爆推进',
    lore: '崩塌龙窑侧室掘出的包铜厚木风箱，推拉一息便激起冲天炽火，唯风势过猛令寻常招式略显散乱。',
  },
  {
    id: 'relic_abyss_halberd',
    name: '蚀骨铜戟',
    category: 'combat',
    rarity: 'rare',
    synergyTags: ['corrode', 'burst', 'detonate'],
    benefit: {
      type: 'damage_mult',
      clan: 'corrode',
      value: 1.42,
    },
    drawback: {
      type: 'max_hp_mult',
      value: 0.91,
    },
    benefitText: '蚀渊族所有技能及腐蚀引爆伤害提高 42%，将破甲直击与「腐渊溃爆」「硫烟燃蚀」终结爆发推至顶峰（多件伤害增幅叠加至多 +200% / ×3.00）',
    drawbackText: '古戟浓瘴蚀骨损元，全队最大气血上限降低 9%，须凭厚盾与叠弱压攻护住前排血线',
    lore: '沉于古渠淤泥中的残损青铜长戟，戟刃遍布暗青蚀纹，挥锋所至铁甲脆裂如朽木。',
  },

  // ==================== Batch 5C-1 新增地牢遗物 (dungeon +3 -> 17) ====================
  {
    id: 'relic_stone_mirror',
    name: '青石护镜',
    category: 'dungeon',
    rarity: 'common',
    synergyTags: ['dungeon', 'tank', 'shield', 'sustain'],
    benefit: {
      type: 'incoming_damage_mult',
      value: 0.94,
    },
    drawback: {
      type: 'hostility_delta',
      value: 15,
    },
    benefitText: '石镜聚光化卸直锋，全队承受的敌方攻击与回声伤害降低 6%（多件减伤叠加至多 -75% / ×0.25，涵盖敌技、首领绝技与回声，不含腐蚀结算），稳步放大战内护盾与回复的实际承伤价值',
    drawbackText: '寒石反光微扰夜兽心神，敌方开场初始敌意提高 15 点，须借叠弱或安抚稳控结契节奏',
    lore: '残甲胸前卸下的青灰护心石镜，虽微引敌意戒备，却能在暗廊交锋间稳稳化去来袭锐劲。',
  },
  {
    id: 'relic_copper_gong',
    name: '暗廊铜锣',
    category: 'dungeon',
    rarity: 'common',
    synergyTags: ['dungeon', 'charge', 'tempo', 'detonate', 'seal'],
    benefit: {
      type: 'start_charge',
      value: 1,
    },
    drawback: {
      type: 'damage_mult',
      value: 0.88,
    },
    benefitText:
      '全队每场战斗开场额外获得 +1 点充能且保留完整血池与结契，加快首回合施放耗 1~2 充能的核心技节奏（若上战充能归零则本战起手为 1 点，多件开场充能叠加至多 4/4）',
    drawbackText: '鸣锣震气微敛直锋，全队直接伤害降低 12%（引爆结算不受此减成），更宜搭配控场、叠层与引爆流（多件直伤减成叠加至多 -75% / ×0.25）',
    lore: '旧巡夜哨塔遗落的斑驳小铜锣，入室一击便振起全队灵气，唯震气敛锋不擅正面蛮力直击。',
  },
  {
    id: 'relic_beacon_brazier',
    name: '更楼铜烽',
    category: 'dungeon',
    rarity: 'rare',
    synergyTags: ['dungeon', 'charge', 'tempo', 'burst', 'control'],
    benefit: {
      type: 'start_charge',
      value: 3,
    },
    drawback: {
      type: 'bond_rate_bonus',
      value: -0.22,
    },
    benefitText:
      '全队每场战斗开场额外获得 +3 点充能（含首战基础 1 点可达 4/4 满充能，多件开场充能叠加至多 4/4）且保留完整气血上限，高耗能核心技首回合即可启动并连环运转、抢占全场先机',
    drawbackText: '烽火炽盛惊散兽魂，全队结契成功率降低 22%，舍弃高频结契、专凭首轮高能连招强推夜墟（多件结契减成叠加至多 -50%，最终结契率保底 5%）',
    lore: '残城更楼顶端的青铜小烽盆，火星一引便令全队蓄势骤升，火光却也将行踪尽露于暗廊深处。',
  },

  // ==================== Batch 5C-1 新增结契遗物 (bond +3 -> 15) ====================
  {
    id: 'relic_seal_signet',
    name: '青篆契印',
    category: 'bond',
    rarity: 'uncommon',
    synergyTags: ['bond', 'seal', 'weakness', 'control'],
    benefit: {
      type: 'clan_status_bonus',
      clan: 'seal',
      statusId: 'weakness',
      value: 3,
    },
    drawback: {
      type: 'heal_between_floors',
      value: -0.04,
    },
    benefitText:
      '刻印族每次施加「虚弱」时额外 +3 层（受 5 层上限约束），配合「金箓引盾」「玉圭裂篆」或「炽漆蚀印」单发即可叠出高额减攻并撑开结契窗口',
    drawbackText: '古篆寒石微滞沿途休养，每推进一层时的休整回血削减 4%，须借刻印厚盾与高弱压攻稳住跨层血线（存活基础 20%、下限 0% 不扣血；倒地复苏同受影响，基础 25%、钳制 5%–75%）',
    lore: '青灰旧石刻就的方寸契印，篆文温润沉静，每逢刻印夜兽施弱制敌便顺势平息其斗志。',
  },
  {
    id: 'relic_ember_tassel',
    name: '赤灰契穗',
    category: 'bond',
    rarity: 'uncommon',
    synergyTags: ['bond', 'ember', 'weakness', 'control'],
    benefit: {
      type: 'clan_status_bonus',
      clan: 'ember',
      statusId: 'weakness',
      value: 3,
    },
    drawback: {
      type: 'max_hp_mult',
      value: 0.94,
    },
    benefitText:
      '残薪族每次施加「虚弱」时额外 +3 层（受 5 层上限约束），配合「灼松饲焰」「寒磷掠影」或「灼链缠弱」迅速压低敌攻并开启结契窗口',
    drawbackText: '余灰暗耗气血底蕴，全队最大气血上限降低 6%，未及时压低敌攻时燃血前排将承压加重',
    lore: '裹以冷窑赤灰编成的旧麻契穗，能借残薪余温软化夜兽戾气，令烈焰族系亦能从容缔约。',
  },
  {
    id: 'relic_incense_censer',
    name: '沉香契炉',
    category: 'bond',
    rarity: 'rare',
    synergyTags: ['bond', 'calm', 'weakness', 'control'],
    benefit: {
      type: 'bond_rate_bonus',
      value: 0.22,
    },
    drawback: {
      type: 'hostility_delta',
      value: 24,
    },
    benefitText:
      '沉香异韵深契兽魂，全队结契成功率提高 22%（多件结契加成叠加至多 +50%，最终结契率钳制 5%–95%）且不折损气血、火力与过层休整，配合安抚敌意技可解锁全池最高无损结契加成',
    drawbackText:
      '浓香初散易惹夜兽戾气躁动，每场战斗敌方开场初始敌意提高 24 点（未安抚时等效抵消 12% 结契率），须搭配「空井安魂」「冷苔润契」等安抚敌意技化敌为契',
    lore: '旧祠深处拾得的紫铜镂空熏炉，炉中沉香未熄，初闻躁烈惊兽，待安抚定息后却能引动至深灵契。',
  },

  // ==================== Batch 5D-1 新增战斗遗物 (combat +6 -> 46) ====================
  {
    id: 'relic_gilt_knife',
    name: '素金短刃',
    category: 'combat',
    rarity: 'common',
    synergyTags: ['metal', 'breaker'],
    benefit: {
      type: 'damage_mult',
      element: 'metal',
      value: 1.24,
    },
    drawback: {
      type: 'heal_between_floors',
      value: -0.04,
    },
    benefitText:
      '仅对「金行」技能及金行引爆生效、伤害提高 24%（非金行技能不享受加成），补强前期跨族金行破甲与速斩火力（多件伤害增幅叠加至多 +200% / ×3.00）',
    drawbackText:
      '冷刃寒锋暗阻沿途休养，每推进一层时的休整回血削减 4%，须靠护盾与先手压低跨层血损（存活基础 20%、下限 0% 不扣血；倒地复苏同受影响，基础 25%、钳制 5%–75%）',
    lore: '旧兵器库残瓦间拾得的素面精金短刃，刃口寒气逼人，专助金行锐锋破木裂甲却微滞调息。',
  },
  {
    id: 'relic_bamboo_reed',
    name: '残篁竹哨',
    category: 'combat',
    rarity: 'common',
    synergyTags: ['echo', 'detonate', 'backline', 'swap'],
    benefit: {
      type: 'clan_status_bonus',
      clan: 'echo',
      statusId: 'echo',
      value: 1,
    },
    drawback: {
      type: 'heal_between_floors',
      value: -0.03,
    },
    benefitText:
      '幽鸣族每次施加「回声」额外 +1 层且保留完整血池，加速前期「余音震律」与「断弦绝响」叠层收官',
    drawbackText:
      '枯竹清啸微滞沿途调息，每推进一层时的休整回血削减 3%，须借高频换阵与回声爆发速决战局（存活基础 20%、下限 0% 不扣血；倒地复苏同受影响，基础 25%、钳制 5%–75%）',
    lore: '枯竹截段削成的旧夜哨，吹响时细韵绕梁，能替幽鸣夜兽多留一缕可引爆的回声。',
  },
  {
    id: 'relic_cypress_blade',
    name: '古柏木剑',
    category: 'combat',
    rarity: 'uncommon',
    synergyTags: ['wood', 'burst', 'detonate'],
    benefit: {
      type: 'damage_mult',
      element: 'wood',
      value: 1.4,
    },
    drawback: {
      type: 'incoming_damage_mult',
      value: 1.07,
    },
    benefitText:
      '仅对「木行」技能及木行引爆生效、伤害提高 40%（非木行技能不享受加成），全面放大跨族木行拆盾与克土爆发（多件伤害增幅叠加至多 +200% / ×3.00）',
    drawbackText:
      '轻木长剑偏重进袭疏于护体，全队承受的敌方攻击与回声伤害提高 7%，须借厚盾或叠弱兜底（多件承伤增幅叠加至多 +200% / ×3.00，涵盖敌技、首领绝技与回声，不含腐蚀结算）',
    lore: '老柏雷击木雕成的古拙仪剑，木纹沉韧如铁，挥斩间草木锐意大盛而守势略疏。',
  },
  {
    id: 'relic_frost_ewer',
    name: '冷泉玉瓶',
    category: 'combat',
    rarity: 'uncommon',
    synergyTags: ['water', 'control', 'burst'],
    benefit: {
      type: 'damage_mult',
      element: 'water',
      value: 1.38,
    },
    drawback: {
      type: 'heal_between_floors',
      value: -0.06,
    },
    benefitText:
      '仅对「水行」技能及水行引爆生效、伤害提高 38%（非水行技能不享受加成），将渊瘴、暗汐与冷焰推向高阶纯水控杀（多件伤害增幅叠加至多 +200% / ×3.00）',
    drawbackText:
      '瓶中冷泉寒冽涩滞沿途调息，每推进一层时的休整回血削减 6%，须靠战内回护稳控血线（存活基础 20%、下限 0% 不扣血；倒地复苏同受影响，基础 25%、钳制 5%–75%）',
    lore: '残井玉栏旁掘出的青白细颈玉瓶，瓶腹常凝寒露，能催动水行秘术而令沿途休养微滞。',
  },
  {
    id: 'relic_flame_jue',
    name: '朱焰铜爵',
    category: 'combat',
    rarity: 'rare',
    synergyTags: ['fire', 'burst', 'detonate'],
    benefit: {
      type: 'damage_mult',
      element: 'fire',
      value: 1.44,
    },
    drawback: {
      type: 'max_hp_mult',
      value: 0.91,
    },
    benefitText:
      '仅对「火行」技能及火行引爆生效、伤害提高 44%（非火行技能不享受加成），将朱砂裂印、硫烟燃蚀与薪尽爆燃推至烈焰顶峰（多件伤害增幅叠加至多 +200% / ×3.00）',
    drawbackText:
      '炽铜酒爵炙脉耗精，全队最大气血上限降低 9%，须借先手速爆与护盾稳住薄甲容错',
    lore: '古祭坛灰烬下起出的三足朱锈铜爵，爵口犹带灼温，饮其烈意可焚金裂石而微损气血。',
  },
  {
    id: 'relic_wutong_se',
    name: '孤桐古瑟',
    category: 'combat',
    rarity: 'rare',
    synergyTags: ['echo', 'burst', 'backline', 'detonate', 'swap'],
    benefit: {
      type: 'damage_mult',
      clan: 'echo',
      value: 1.44,
    },
    drawback: {
      type: 'max_hp_mult',
      value: 0.91,
    },
    benefitText:
      '幽鸣族所有技能及回声引爆伤害提高 44%，把越排连袭、换阵震响与「余音震律」推至收割顶峰（多件伤害增幅叠加至多 +200% / ×3.00）',
    drawbackText:
      '孤桐清绝暗耗持者精气，全队最大气血上限降低 9%，幽鸣薄身更须频繁换阵规避集火',
    lore: '断楼梁间悬存的焦尾孤桐古瑟，虽仅余半弦，拨动时清音裂空，专助幽鸣一族疾斩破阵。',
  },

  // ==================== Batch 5D-1 新增地牢遗物 (dungeon +3 -> 20) ====================
  {
    id: 'relic_patrol_plaque',
    name: '巡夜铁牌',
    category: 'dungeon',
    rarity: 'common',
    synergyTags: ['dungeon', 'shield', 'tempo', 'tank', 'sustain'],
    benefit: {
      type: 'start_shield',
      value: 8,
    },
    drawback: {
      type: 'hostility_delta',
      value: 22,
    },
    benefitText:
      '每场战斗开场为首发夜兽赋予 8 点乌铁护盾且不折损气血、火力与休整，稳挡暗廊遭遇首轮冲击',
    drawbackText:
      '铁牌冷肃惊扰暗廊兽群，敌方开场初始敌意提高 22 点，强行结契须先搭配安抚技或改走纯战稳推',
    lore: '旧城守夜司遗落的乌铁腰牌，牌面刻有巡更密符，入室即凝铁障护身却易激怒暗廊夜兽。',
  },
  {
    id: 'relic_post_lantern',
    name: '驿道风灯',
    category: 'dungeon',
    rarity: 'uncommon',
    synergyTags: ['dungeon', 'charge', 'tempo', 'control', 'burst'],
    benefit: {
      type: 'start_charge',
      value: 1,
    },
    drawback: {
      type: 'hostility_delta',
      value: 24,
    },
    benefitText:
      '全队每场战斗开场额外获得 +1 点充能且保留完整直伤与过层休整，加快首回合施放控场或核心技节奏（若上战充能归零则本战起手为 1 点，多件开场充能叠加至多 4/4）',
    drawbackText:
      '风灯明火惊扰暗廊兽群，敌方开场初始敌意提高 24 点，强行结契须先以安抚或高叠弱平复杀意',
    lore: '古驿道石柱上悬存的铁骨防风提灯，灯焰稳聚灵气抢得先手，微光却也惊动暗廊巡行夜兽。',
  },
  {
    id: 'relic_bastion_mail',
    name: '镇关铁铠',
    category: 'dungeon',
    rarity: 'rare',
    synergyTags: ['dungeon', 'tank', 'bruiser', 'sustain', 'ember'],
    benefit: {
      type: 'max_hp_mult',
      value: 1.18,
    },
    drawback: {
      type: 'bond_rate_bonus',
      value: -0.24,
    },
    benefitText:
      '铁铠护脉令全队最大气血上限提高 18% 且保留完整过层休整与直伤，显著撑开重坦与燃血队血池',
    drawbackText:
      '重铠杀气凛冽隔绝灵息，全队结契成功率降低 24%，彻底转向纯战厚血硬撼深层强敌（多件结契减成叠加至多 -50%，最终结契率保底 5%）',
    lore: '古关城楼卸下的玄铁札甲，披之气血充沛如岳镇长廊，唯铁甲寒威令夜兽望而却步。',
  },

  // ==================== Batch 5D-1 新增结契遗物 (bond +3 -> 18) ====================
  {
    id: 'relic_silk_clasp',
    name: '素弦契扣',
    category: 'bond',
    rarity: 'common',
    synergyTags: ['bond', 'echo', 'weakness', 'control'],
    benefit: {
      type: 'clan_status_bonus',
      clan: 'echo',
      statusId: 'weakness',
      value: 2,
    },
    drawback: {
      type: 'heal_between_floors',
      value: -0.03,
    },
    benefitText:
      '幽鸣族每次施加「虚弱」时额外 +2 层（受 5 层上限约束），配合「余音震律」「焦弦惊尾」或「夜泉敛气」加速压攻并撑开结契窗口',
    drawbackText:
      '旧弦寒扣微滞沿途休养，每推进一层时的休整回血削减 3%，须凭高频叠弱减少战内血损（存活基础 20%、下限 0% 不扣血；倒地复苏同受影响，基础 25%、钳制 5%–75%）',
    lore: '旧琴素弦编成的青铜小扣，轻振间能顺幽鸣余势柔化敌意、为结契铺平道路。',
  },
  {
    id: 'relic_blight_sash',
    name: '蚀露契带',
    category: 'bond',
    rarity: 'common',
    synergyTags: ['bond', 'calm', 'corrode', 'detonate'],
    benefit: {
      type: 'hostility_delta',
      value: -18,
    },
    drawback: {
      type: 'damage_mult',
      value: 0.95,
    },
    benefitText:
      '每场战斗开场令敌方全阵初始敌意降低 18 点（至多等效提高 9% 结契率且保留完整血池与过层休整；敌意最低降至 0，溢出减免转存缓冲可抵消后续结契失败激怒），配合腐蚀引爆与安抚控场顺势开启结契窗口',
    drawbackText:
      '柔带敛锋微削直击杀意，全队直接伤害降低 5%（引爆结算不受此减成），更宜依托腐蚀引爆与安抚结契推进（多件直伤减成叠加至多 -75% / ×0.25）',
    lore: '沾染旧井青露的素麻宽带，缠于身侧可化暴烈杀意为沉柔蚀雾、令暗廊夜兽戾气先敛、从容入契。',
  },
  {
    id: 'relic_chime_cord',
    name: '清磬契绶',
    category: 'bond',
    rarity: 'rare',
    synergyTags: ['bond', 'echo', 'weakness', 'control'],
    benefit: {
      type: 'clan_status_bonus',
      clan: 'echo',
      statusId: 'weakness',
      value: 4,
    },
    drawback: {
      type: 'max_hp_mult',
      value: 0.97,
    },
    benefitText:
      '幽鸣族每次施加「虚弱」时额外 +4 层（至多叠至 5 层封顶），配合「余音震律」「焦弦惊尾」或「敛韵筑壁」单发即可叠满 5 层虚弱压攻并大开结契窗口',
    drawbackText:
      '丝绶通灵暗耗精气，全队最大气血上限降低 3%，幽鸣薄身须先手叠弱压制方能稳步结契',
    lore: '系于古礼石磬之上的青丝宽绶，随幽鸣一击轻振即散发出沉静清韵，令强敌攻势骤竭、俯首入契。',
  },

  // ==================== Batch 6B 新增战斗遗物 (combat +6 -> 52) ====================
  {
    id: 'relic_bronze_tally',
    name: '青铜兵符',
    category: 'combat',
    rarity: 'common',
    synergyTags: ['burst', 'breaker'],
    benefit: {
      type: 'damage_mult',
      value: 1.06,
    },
    drawback: {
      type: 'bond_rate_bonus',
      value: -0.06,
    },
    benefitText:
      '兵符催阵提振锋芒，全队所有技能及状态引爆伤害提高 6%，补强前期跨族直攻与引爆清场（多件伤害增幅叠加至多 +200% / ×3.00）',
    drawbackText:
      '军符杀气凛冽惊散兽魂，全队结契成功率降低 6%，舍弃高频结契、专走纯战推进（多件结契减成叠加至多 -50%，最终结契率保底 5%）',
    lore: '旧戍营掘出的半枚青铜虎符，符背刻有催阵急令，执之全队锐气渐盛却令夜兽难近其锋。',
  },
  {
    id: 'relic_cinder_basin',
    name: '赤炭铜盆',
    category: 'combat',
    rarity: 'uncommon',
    synergyTags: ['fire', 'burst', 'detonate'],
    benefit: {
      type: 'damage_mult',
      element: 'fire',
      value: 1.37,
    },
    drawback: {
      type: 'heal_between_floors',
      value: -0.07,
    },
    benefitText:
      '仅对「火行」技能及火行引爆生效、伤害提高 37%（非火行技能不享受加成），承接跨族火行中阶爆燃与朱砂裂印火力（多件伤害增幅叠加至多 +200% / ×3.00）',
    drawbackText:
      '盆中赤炭燥气伤津，每推进一层时的休整回血削减 7%，须凭战内护盾与速爆控血（存活基础 20%、下限 0% 不扣血；倒地复苏同受影响，基础 25%、钳制 5%–75%）',
    lore: '废窑长廊遗留的三足赤铜火盆，残炭逢夜风即炽，专助火行秘术焚金破阵却微耗调息。',
  },
  {
    id: 'relic_verdigris_axe',
    name: '绿锈青钺',
    category: 'combat',
    rarity: 'uncommon',
    synergyTags: ['corrode', 'burst', 'detonate'],
    benefit: {
      type: 'damage_mult',
      clan: 'corrode',
      value: 1.35,
    },
    drawback: {
      type: 'heal_between_floors',
      value: -0.06,
    },
    benefitText:
      '蚀渊族所有技能及腐蚀引爆伤害提高 35%，大幅放大融甲直击与「腐渊溃爆」「硫烟燃蚀」中盘收割威力（多件伤害增幅叠加至多 +200% / ×3.00）',
    drawbackText:
      '青钺毒锈暗阻清露，每推进一层时的休整回血削减 6%，须靠盐盾与叠弱减少跨层损耗（存活基础 20%、下限 0% 不扣血；倒地复苏同受影响，基础 25%、钳制 5%–75%）',
    lore: '古殿苔阶下掘出的青铜仪式短钺，斧刃覆满厚重绿锈，挥斩间蚀毒随锋渗骨。',
  },
  {
    id: 'relic_seal_mace',
    name: '玄篆铁锏',
    category: 'combat',
    rarity: 'uncommon',
    synergyTags: ['seal', 'burst', 'detonate', 'shield'],
    benefit: {
      type: 'damage_mult',
      clan: 'seal',
      value: 1.32,
    },
    drawback: {
      type: 'incoming_damage_mult',
      value: 1.09,
    },
    benefitText:
      '刻印族所有技能及裂印引爆伤害提高 32%，将刻印重阵推向攻守兼备的中高阶重击核心（多件伤害增幅叠加至多 +200% / ×3.00）',
    drawbackText:
      '铁锏沉猛疏于避锋，全队承受的敌方攻击与回声伤害提高 9%，须借厚盾与封能稳住前排（多件承伤增幅叠加至多 +200% / ×3.00，涵盖敌技、首领绝技与回声，不含腐蚀结算）',
    lore: '四棱刻满鸟虫古篆的乌铁旧锏，虽无利刃却能震裂重甲，挥击间门户微露破绽。',
  },
  {
    id: 'relic_gilt_sword',
    name: '玄金古剑',
    category: 'combat',
    rarity: 'rare',
    synergyTags: ['metal', 'breaker', 'burst'],
    benefit: {
      type: 'damage_mult',
      element: 'metal',
      value: 1.44,
    },
    drawback: {
      type: 'bond_rate_bonus',
      value: -0.2,
    },
    benefitText:
      '仅对「金行」技能及金行引爆生效、伤害提高 44%（非金行技能不享受加成），将跨族纯金锐攻、破甲与克木速斩推至顶峰（多件伤害增幅叠加至多 +200% / ×3.00）',
    drawbackText:
      '古剑肃杀寒威隔绝兽魂，全队结契成功率降低 20%，舍弃高频结契、专凭金行锐锋纯战强推（多件结契减成叠加至多 -50%，最终结契率保底 5%）',
    lore: '残祠石匣内封存的错金青铜古剑，剑脊冷芒历百年不黯，一剑破木裂石却令夜兽难近其锋。',
  },
  {
    id: 'relic_bronze_chimes',
    name: '古铜编钟',
    category: 'combat',
    rarity: 'rare',
    synergyTags: ['echo', 'detonate', 'backline', 'multi_hit', 'swap'],
    benefit: {
      type: 'clan_status_bonus',
      clan: 'echo',
      statusId: 'echo',
      value: 3,
    },
    drawback: {
      type: 'bond_rate_bonus',
      value: -0.03,
    },
    benefitText:
      '幽鸣族每次施加「回声」额外 +3 层且保留完整身板，单轮即可极速拉高「余音震律」与「断弦绝响」引爆威力（回声可叠至 99 层供引爆）',
    drawbackText:
      '洪钟齐鸣震散夜兽灵息，全队结契成功率降低 3%，舍弃沿途结契、专走高频回声引爆清场（多件结契减成叠加至多 -50%，最终结契率保底 5%）',
    lore: '旧乐府坍梁下起出的青铜甬钟三枚，一叩而三音叠起，空谷回声如潮水般顷刻灌满敌阵。',
  },

  // ==================== Batch 6B 新增地牢遗物 (dungeon +3 -> 23) ====================
  {
    id: 'relic_wayfarer_pack',
    name: '古道石囊',
    category: 'dungeon',
    rarity: 'common',
    synergyTags: ['dungeon', 'tank', 'bruiser', 'sustain'],
    benefit: {
      type: 'incoming_damage_mult',
      value: 0.96,
    },
    drawback: {
      type: 'evade_cost_delta',
      value: 0.1,
    },
    benefitText:
      '石囊护身卸去暗锋，全队承受的敌方攻击与回声伤害降低 4%（多件减伤叠加至多 -75% / ×0.25，涵盖敌技、首领绝技与回声，不含腐蚀结算）且保留完整血池、火力与休整，稳步降低暗廊连战战损',
    drawbackText:
      '负囊沉重难避强敌，探索视野 -1 且战斗撤退引起的本层敌意增幅提高 100%（升至 20 点敌意），迫使正面硬撼每一房遭遇（撤退敌意增幅叠加钳制 -100%–+100% / 0–20 点，视野修正钳制 -2–+3）',
    lore: '荒驿守夜人遗落的粗布压石行囊，背之可缓去袭身暗劲，唯负重行廊难于闪避抽身。',
  },
  {
    id: 'relic_dew_flask',
    name: '冷露药筒',
    category: 'dungeon',
    rarity: 'uncommon',
    synergyTags: ['dungeon', 'sustain', 'ember', 'bruiser'],
    benefit: {
      type: 'heal_between_floors',
      value: 0.1,
    },
    drawback: {
      type: 'hostility_delta',
      value: 28,
    },
    benefitText:
      '每推进一层全队额外回复 10% 最大气血且保留完整直伤与血池，稳健增强长线多战续航（存活基础 20%、叠加至多 70%；倒地复苏同受影响，基础 25%、钳制 5%–75%）',
    drawbackText:
      '药筒草木浓香惊扰兽性，敌方开场初始敌意提高 28 点，须搭配安抚技或凭充裕续航纯战推进',
    lore: '青竹截节密封的旧药筒，筒内冷露每过一阶皆能润伤止血，清冽药香却令夜兽戒备倍增。',
  },
  {
    id: 'relic_iron_bulwark',
    name: '玄铁壁盾',
    category: 'dungeon',
    rarity: 'rare',
    synergyTags: ['dungeon', 'tank', 'bruiser', 'sustain'],
    benefit: {
      type: 'incoming_damage_mult',
      value: 0.89,
    },
    drawback: {
      type: 'max_hp_mult',
      value: 0.92,
    },
    benefitText:
      '玄铁重壁横前卸锋，全队承受的敌方攻击与回声伤害降低 11%（多件减伤叠加至多 -75% / ×0.25，涵盖敌技、首领绝技与回声，不含腐蚀结算）且保留完整火力、休整与结契窗口，稳扛高阶连战与首领重压',
    drawbackText:
      '重壁沉铁暗压元气，全队最大气血上限降低 8%，须凭厚盾与减伤控稳血线',
    lore: '旧城暗门边遗留的玄铁方壁盾，盾面密布凿痕，举之宛若残垣横前，虽沉重耗气却可稳卸猛锋。',
  },

  // ==================== Batch 6B 新增结契遗物 (bond +3 -> 21) ====================
  {
    id: 'relic_stele_clasp',
    name: '碑纹契扣',
    category: 'bond',
    rarity: 'common',
    synergyTags: ['bond', 'seal', 'weakness', 'control'],
    benefit: {
      type: 'clan_status_bonus',
      clan: 'seal',
      statusId: 'weakness',
      value: 2,
    },
    drawback: {
      type: 'damage_mult',
      value: 0.95,
    },
    benefitText:
      '刻印族每次施加「虚弱」时额外 +2 层（受 5 层上限约束），配合「金箓引盾」「玉圭裂篆」或「炽漆蚀印」稳步压攻并打开结契窗口',
    drawbackText:
      '石扣敛锋微削直击杀意，全队直接伤害降低 5%（引爆结算不受此减成），更宜凭叠弱引印与结契稳推（多件直伤减成叠加至多 -75% / ×0.25）',
    lore: '拓印残碑古纹的青石方扣，扣于阵前可借碑意缓和兽势，令刻印夜兽更易慑服强敌入契。',
  },
  {
    id: 'relic_hearth_sash',
    name: '炉灰契带',
    category: 'bond',
    rarity: 'common',
    synergyTags: ['bond', 'ember', 'weakness', 'control'],
    benefit: {
      type: 'clan_status_bonus',
      clan: 'ember',
      statusId: 'weakness',
      value: 2,
    },
    drawback: {
      type: 'heal_between_floors',
      value: -0.03,
    },
    benefitText:
      '残薪族每次施加「虚弱」时额外 +2 层（受 5 层上限约束），配合「灼松饲焰」「寒磷掠影」或「灼链缠弱」迅速压低敌攻并开启结契窗口',
    drawbackText:
      '灰带余燥微阻沿途休养，每推进一层时的休整回血削减 3%，须借叠弱降攻减少跨层损耗（存活基础 20%、下限 0% 不扣血；倒地复苏同受影响，基础 25%、钳制 5%–75%）',
    lore: '熏染古窑冷灰的粗麻窄带，系于残薪夜兽身侧可借温灰卸去强敌锋芒、顺势缔约。',
  },
  {
    id: 'relic_abyss_cord',
    name: '沉渊契绶',
    category: 'bond',
    rarity: 'rare',
    synergyTags: ['bond', 'corrode', 'weakness', 'control'],
    benefit: {
      type: 'clan_status_bonus',
      clan: 'corrode',
      statusId: 'weakness',
      value: 4,
    },
    drawback: {
      type: 'damage_mult',
      value: 0.95,
    },
    benefitText:
      '蚀渊族每次施加「虚弱」时额外 +4 层（至多叠至 5 层封顶）且保留完整气血、休整与结契率，配合「腐渊溃爆」「渊潮漫蚀」或「析盐敛盾」单发即可叠满 5 层虚弱压攻开契',
    drawbackText:
      '深渊暗绶柔化直锋杀意，全队直接伤害降低 5%（引爆结算不受此减成），更宜凭叠弱控场与腐蚀引爆稳步入契（多件直伤减成叠加至多 -75% / ×0.25）',
    lore: '浸过深井玄露的青丝宽绶，随蚀渊秘术一振即化敌势于无形，令暗廊巨兽低首归契。',
  },

  // ==================== Batch 7B 新增战斗遗物 (combat +6 -> 58) ====================
  {
    id: 'relic_bronze_arrow',
    name: '青铜战镞',
    category: 'combat',
    rarity: 'common',
    synergyTags: ['burst', 'breaker'],
    benefit: {
      type: 'damage_mult',
      value: 1.04,
    },
    drawback: {
      type: 'hostility_delta',
      value: 10,
    },
    benefitText:
      '战镞破风提振全阵杀势，全队所有技能及状态引爆伤害提高 4% 且保留完整血池与过层休整，稳步放大前期跨族直攻与引爆清场（多件伤害增幅叠加至多 +200% / ×3.00）',
    drawbackText:
      '古镞肃杀锐气惊扰夜兽，敌方开场初始敌意提高 10 点，须搭配安抚技或专走纯战推进',
    lore: '古关城壕下掘出的三棱青铜箭镞，锋脊冷芒未销，佩之令全队锐气微涨而兽群戒备。',
  },
  {
    id: 'relic_ash_tinder',
    name: '残炭火折',
    category: 'combat',
    rarity: 'common',
    synergyTags: ['ember', 'detonate', 'burst'],
    benefit: {
      type: 'clan_status_bonus',
      clan: 'ember',
      statusId: 'ember',
      value: 1,
    },
    drawback: {
      type: 'heal_between_floors',
      value: -0.06,
    },
    benefitText:
      '残薪族每次叠「薪火」额外 +1 层且保留完整结契窗口，加快前期起手技衔接 3 层「薪尽爆燃」或放大「焦木续烬」护盾（薪火被动增伤 5 层封顶 +30%，余层可叠至 99 层供引爆）',
    drawbackText:
      '焦炭燥息微滞沿途休养，每推进一层时的休整回血削减 6%，须凭速爆收割与战内护盾稳住血线（存活基础 20%、下限 0% 不扣血；倒地复苏同受影响，基础 25%、钳制 5%–75%）',
    lore: '废窑火塘旁遗落的竹筒老火折，吹气即见暗星窜焰，专助残薪夜兽早早聚足炉火。',
  },
  {
    id: 'relic_hanging_chime',
    name: '素铜悬铎',
    category: 'combat',
    rarity: 'uncommon',
    synergyTags: ['seal', 'vulnerable', 'breaker'],
    benefit: {
      type: 'clan_status_bonus',
      clan: 'seal',
      statusId: 'vulnerable',
      value: 2,
    },
    drawback: {
      type: 'hostility_delta',
      value: 6,
    },
    benefitText:
      '刻印族每次施加「易伤」时额外 +2 层（4 层封顶易伤增幅 +48%，余层可叠至 99 层延长回合末衰减续航）且保留完整血池与过层休整，放大刻印破甲重击与印记引爆爆发',
    drawbackText:
      '悬铎金石锐音轻扰暗廊兽群，敌方开场初始敌意提高 6 点，更宜依托刻印先手破壁速决战局',
    lore: '残楼檐角垂挂的素面古铜长铎，清音贯石之际能震开敌甲裂隙，却也惊动周遭夜兽戾气。',
  },
  {
    id: 'relic_serrated_pike',
    name: '错锋铜矛',
    category: 'combat',
    rarity: 'uncommon',
    synergyTags: ['vulnerable', 'breaker', 'detonate'],
    benefit: {
      type: 'clan_status_bonus',
      statusId: 'vulnerable',
      value: 2,
    },
    drawback: {
      type: 'hostility_delta',
      value: 10,
    },
    benefitText:
      '任意族夜兽施加「易伤」时额外 +2 层且保留完整血池、直伤与过层休整，单轮即可迅速叠近 4 层封顶易伤增幅（+48%，余层可叠至 99 层延长回合末衰减续航），放大跨族破甲集火与引爆收官威力',
    drawbackText:
      '错齿铜矛寒锋惊兽，敌方开场初始敌意提高 10 点，须借叠弱或安抚稳控结契节奏，更宜依托多层易伤与状态引爆破壁清场',
    lore: '旧武库尘封的倒刺青铜短矛，矛身错锋专撕石甲裂隙，以寸寸破绽换取后手致命一击。',
  },
  {
    id: 'relic_spring_huang',
    name: '沧泉玉璜',
    category: 'combat',
    rarity: 'rare',
    synergyTags: ['water', 'burst', 'control'],
    benefit: {
      type: 'damage_mult',
      element: 'water',
      value: 1.48,
    },
    drawback: {
      type: 'incoming_damage_mult',
      value: 1.06,
    },
    benefitText:
      '仅对「水行」技能及水行引爆生效、伤害提高 48%（非水行技能不享受加成），全面放大跨族水行克火爆发、控场与渊潮清场上限（多件伤害增幅叠加至多 +200% / ×3.00）',
    drawbackText:
      '寒玉孤清偏重进袭疏于护体，全队承受的敌方攻击与回声伤害提高 6%，须借厚盾或叠弱稳控前排血线（多件承伤增幅叠加至多 +200% / ×3.00，涵盖敌技、首领绝技与回声，不含腐蚀结算）',
    lore: '深井残碑下掘出的半璧青玉古璜，玉纹如暗潮涌动，执之令水行攻势骤烈而守势微疏。',
  },
  {
    id: 'relic_earth_cong',
    name: '厚土玉琮',
    category: 'combat',
    rarity: 'rare',
    synergyTags: ['earth', 'breaker', 'burst'],
    benefit: {
      type: 'damage_mult',
      element: 'earth',
      value: 1.48,
    },
    drawback: {
      type: 'max_hp_mult',
      value: 0.93,
    },
    benefitText:
      '仅对「土行」技能及土行引爆生效、伤害提高 48%（非土行技能不享受加成），将跨族土行重击、破水克制与厚阵收官推至顶峰（多件伤害增幅叠加至多 +200% / ×3.00）',
    drawbackText:
      '礼琮沉重暗压血脉，全队最大气血上限降低 7%，须凭厚盾与减伤控稳前排血线',
    lore: '古祭坛石室中起出的方柱青黄玉琮，内圆外方凝集地脉沉势，催动土行秘术威猛异常。',
  },

  // ==================== Batch 7B 新增地牢遗物 (dungeon +3 -> 26) ====================
  {
    id: 'relic_celadon_flask',
    name: '青瓷露壶',
    category: 'dungeon',
    rarity: 'common',
    synergyTags: ['dungeon', 'bond', 'control'],
    benefit: {
      type: 'hostility_delta',
      value: -16,
    },
    drawback: {
      type: 'max_hp_mult',
      value: 0.97,
    },
    benefitText:
      '冷露清气安抚暗廊兽性，敌方开场初始敌意降低 16 点（至多等效提高 8% 结契率；敌意最低降至 0，溢出减免转存缓冲可抵消后续结契失败激怒）且保留完整火力、过层休整与探索视野，稳步拓宽沿途控场与结契空间',
    drawbackText:
      '瓷露寒气微凝血脉，全队最大气血上限降低 3%，须借低敌意早开结契与护盾控稳前排血线',
    lore: '古驿茶寮遗存的青釉长颈小壶，壶口微散冷露清香可抚平夜兽戾气，唯寒气侵身微损气血。',
  },
  {
    id: 'relic_basalt_cuirass',
    name: '磐石护铠',
    category: 'dungeon',
    rarity: 'uncommon',
    synergyTags: ['dungeon', 'tank', 'bruiser', 'sustain'],
    benefit: {
      type: 'max_hp_mult',
      value: 1.13,
    },
    drawback: {
      type: 'hostility_delta',
      value: 39,
    },
    benefitText:
      '磐石重铠固本培元，全队最大气血上限提高 13% 且保留完整直伤、过层休整与探索视野，稳步拓宽正面推进的承伤容错',
    drawbackText:
      '重甲行廊石声沉响惊动暗兽，敌方开场初始敌意提高 39 点，强行结契时须多加安抚或专走纯战推进',
    lore: '旧城暗关守卒遗落的青石鳞片护铠，披之周身气血厚实沉稳，唯步履铿然易引廊中夜兽警觉。',
  },
  {
    id: 'relic_gate_shield',
    name: '古关铁盾',
    category: 'dungeon',
    rarity: 'rare',
    synergyTags: ['dungeon', 'shield', 'tempo', 'sustain', 'tank'],
    benefit: {
      type: 'start_shield',
      value: 16,
    },
    drawback: {
      type: 'bond_rate_bonus',
      value: -0.45,
    },
    benefitText:
      '每场战斗开场为首发主战夜兽提供 16 点护盾且保留完整气血上限、火力与过层休整，稳稳挡下高阶首轮重击与精英猛攻',
    drawbackText:
      '关防重铁煞气凛冽隔绝灵契，全队结契成功率骤降 45%，彻底舍弃沿途结契、专凭铁盾纯战强推（多件结契减成叠加至多 -50%，最终结契率保底 5%）',
    lore: '坍塌边关门楼下掘出的厚胎玄铁方盾，盾面尚存戍火焦痕，持之开阵如城门横前。',
  },

  // ==================== Batch 7B 新增结契/战斗遗物 (bond +2 -> 23, combat +1 [calm_pendant R69 正名] -> 59) ====================
  {
    id: 'relic_brine_clasp',
    name: '盐露契扣',
    category: 'bond',
    rarity: 'common',
    synergyTags: ['bond', 'corrode', 'weakness', 'control'],
    benefit: {
      type: 'clan_status_bonus',
      clan: 'corrode',
      statusId: 'weakness',
      value: 2,
    },
    drawback: {
      type: 'heal_between_floors',
      value: -0.04,
    },
    benefitText:
      '蚀渊族每次施加「虚弱」时额外 +2 层（受 5 层上限约束），配合「腐渊溃爆」「渊潮漫蚀」或「析盐敛盾」稳步压低敌攻并开启前期结契窗口',
    drawbackText:
      '卤盐涩气微阻沿途调息，每推进一层时的休整回血削减 4%，须借叠弱压攻与护盾减少跨层损耗（存活基础 20%、下限 0% 不扣血；倒地复苏同受影响，基础 25%、钳制 5%–75%）',
    lore: '古盐井石阶旁拾得的青铜方扣，扣面凝着薄霜盐花，悬于蚀渊夜兽身侧可借咸露缓去敌势。',
  },
  {
    id: 'relic_calm_pendant',
    name: '静澜玉坠',
    category: 'combat',
    rarity: 'uncommon',
    synergyTags: ['seal', 'control'],
    benefit: {
      type: 'clan_status_bonus',
      clan: 'seal',
      statusId: 'charge_lock',
      value: 4,
    },
    drawback: {
      type: 'hostility_delta',
      value: 7,
    },
    benefitText:
      '刻印族每次施加「封能」时额外 +4 层且保留完整血池、火力与过层休整，配合「古篆封能」「玉圭裂篆」或「镇玺重压」长时锁断强敌蓄势杀招、稳掌战局节奏',
    drawbackText:
      '玉坠初振镇脉微引兽群警觉，敌方开场初始敌意提高 7 点，小幅抬升结契阻力、更宜以长时封能控场稳推战局',
    lore: '枯井古亭下起出的水纹素白玉坠，静澜微荡可长久锁滞夜兽真息，令暴烈蓄势归于沉寂。',
  },
  {
    id: 'relic_ember_cord',
    name: '余焰契绶',
    category: 'bond',
    rarity: 'rare',
    synergyTags: ['bond', 'ember', 'weakness', 'control', 'detonate'],
    benefit: {
      type: 'clan_status_bonus',
      clan: 'ember',
      statusId: 'weakness',
      value: 4,
    },
    drawback: {
      type: 'incoming_damage_mult',
      value: 1.05,
    },
    benefitText:
      '残薪族每次施加「虚弱」时额外 +4 层（至多叠至 5 层封顶）且保留完整气血、火力与休整，配合「灼松饲焰」「寒磷掠影」或「灼链缠弱」单发即逼近满层虚弱压攻开契',
    drawbackText:
      '温绶疏于护身，全队承受的敌方攻击与回声伤害提高 5%，须凭高叠弱压攻与护盾控稳血线（多件承伤增幅叠加至多 +200% / ×3.00，涵盖敌技、首领绝技与回声，不含腐蚀结算）',
    lore: '旧窑神龛前织就的赤灰丝绶，余温绵柔而不烈，缠于残薪夜兽身侧可令强敌锋芒顿歇、俯首入契。',
  },

  // ==================== Batch 8A-Part1 新增战斗遗物 (combat +6 -> 65) ====================
  {
    id: 'relic_notched_awl',
    name: '缺锋短锥',
    category: 'combat',
    rarity: 'common',
    synergyTags: ['breaker', 'detonate'],
    benefit: {
      type: 'clan_status_bonus',
      statusId: 'vulnerable',
      value: 1,
    },
    drawback: {
      type: 'damage_mult',
      value: 0.97,
    },
    benefitText:
      '任意夜兽每次施加「易伤」时额外 +1 层（4 层封顶易伤增幅 +48%，余层可叠至 99 层延长回合末衰减续航）且保留完整血池、结契率与过层休整，补足前期破甲集火输出',
    drawbackText:
      '缺锋短锥微敛正面直击，全队直接伤害降低 3%（引爆结算不受此减成；多件直伤减成叠加至多 -75% / ×0.25），更宜凭高频易伤与引爆结算收割',
    lore: '石阶缝间拾得的缺刃铁锥，锥锋虽已崩损，专刺甲隙却仍能撕开一层脆弱破口。',
  },
  {
    id: 'relic_hush_pin',
    name: '哑铜短簪',
    category: 'combat',
    rarity: 'common',
    synergyTags: ['seal', 'echo'],
    benefit: {
      type: 'clan_status_bonus',
      statusId: 'charge_lock',
      value: 2,
    },
    drawback: {
      type: 'bond_rate_bonus',
      value: -0.04,
    },
    benefitText:
      '任意夜兽每次施加「封能」时额外 +2 层且保留完整血池、直伤与过层休整，延长敌方蓄势空窗、压制蓄能强袭',
    drawbackText:
      '哑铜滞息微阻夜兽亲和，全队结契成功率降低 4%，更宜凭先手控能稳步击溃敌阵（多件结契减成叠加至多 -50%，最终结契率保底 5%）',
    lore: '旧祠香案下拾得的哑音素铜簪，簪身无纹却能滞涩灵脉流转，令强敌蓄势迟滞。',
  },
  {
    id: 'relic_chord_needle',
    name: '裂弦铜针',
    category: 'combat',
    rarity: 'uncommon',
    synergyTags: ['echo', 'breaker'],
    benefit: {
      type: 'clan_status_bonus',
      clan: 'echo',
      statusId: 'vulnerable',
      value: 2,
    },
    drawback: {
      type: 'heal_between_floors',
      value: -0.03,
    },
    benefitText:
      '幽鸣族每次施加「易伤」时额外 +2 层（4 层封顶易伤增幅 +48%，余层可叠至 99 层延长回合末衰减续航）且保留完整血池、直伤与结契率，大幅放大余响连击与破甲齐鸣爆发',
    drawbackText:
      '裂弦余震滞缓过层调息，全队过层休整回复量削减 3%，更宜依托幽鸣先手破甲速决战局（存活基础 20%、下限 0% 不扣血；倒地复苏同受影响，基础 25%、钳制 5%–75%）',
    lore: '旧乐府断琴槽内遗存的细长青铜挑针，拨弦震响之际能直贯敌甲隙缝、令敌周身破绽大开。',
  },
  {
    id: 'relic_cinder_hook',
    name: '焦铁裂钩',
    category: 'combat',
    rarity: 'uncommon',
    synergyTags: ['ember', 'breaker'],
    benefit: {
      type: 'clan_status_bonus',
      clan: 'ember',
      statusId: 'vulnerable',
      value: 2,
    },
    drawback: {
      type: 'bond_rate_bonus',
      value: -0.03,
    },
    benefitText:
      '残薪族每次施加「易伤」时额外 +2 层（4 层封顶易伤增幅 +48%，余层可叠至 99 层延长回合末衰减续航）且保留完整血池、直伤与过层休整，大幅放大燃血重击与薪火爆燃收割',
    drawbackText:
      '焦铁炽气略疏夜兽亲和，全队结契成功率降低 3%，更宜围绕残薪破甲强攻快速清场（多件结契减成叠加至多 -50%，最终结契率保底 5%）',
    lore: '旧冶坊炭槽边掘出的倒钩焦铁叉，钩刃饱经烈火淬炼，入甲即裂、令残薪焚势倍增。',
  },
  {
    id: 'relic_alkali_spike',
    name: '碱蚀骨刺',
    category: 'combat',
    rarity: 'uncommon',
    synergyTags: ['corrode', 'breaker'],
    benefit: {
      type: 'clan_status_bonus',
      clan: 'corrode',
      statusId: 'vulnerable',
      value: 2,
    },
    drawback: {
      type: 'damage_mult',
      value: 0.97,
    },
    benefitText:
      '蚀渊族每次施加「易伤」时额外 +2 层（4 层封顶易伤增幅 +48%，余层可叠至 99 层延长回合末衰减续航）且保留完整血池、过层休整与结契率，放大溶甲集火与腐蚀引爆连段',
    drawbackText:
      '苦卤碱毒微敛直锋，全队直接伤害降低 3%（引爆结算不受此减成），须借蚀渊多层易伤与腐蚀引爆速破敌阵（多件直伤减成叠加至多 -75% / ×0.25）',
    lore: '盐碱地宫深处凝成的灰白骨刺，刺尖浸满苦卤蚀液，轻挑即可令夜兽护壁脆裂洞开。',
  },
  {
    id: 'relic_locust_gui',
    name: '古槐玉圭',
    category: 'combat',
    rarity: 'rare',
    synergyTags: ['wood', 'breaker', 'burst'],
    benefit: {
      type: 'damage_mult',
      element: 'wood',
      value: 1.44,
    },
    drawback: {
      type: 'max_hp_mult',
      value: 0.93,
    },
    benefitText:
      '所有木行技能与木行引爆伤害提高 44% 且保留完整过层休整与结契窗口（非木行技能不享受此加成），以跨族木行终极爆发压制土行强敌（多件伤害增幅叠加至多 +200% / ×3.00）',
    drawbackText:
      '古槐灵气峻烈折损根基，全队最大气血上限降低 7%，须靠护盾控场与高额木行速杀化解脆身风险',
    lore: '古道残槐树心雕琢而成的苍绿玉圭，木气沛然勃发，催动木行攻势如老根破石。',
  },

  // ==================== Batch 8A-Part1 新增战斗专精遗物 ([R58 P1-1] 正名归类为 combat，combat +3 -> 68，零视野负向、全正交) ====================
  {
    id: 'relic_stone_girdle',
    name: '负岩束带',
    category: 'combat',
    rarity: 'common',
    synergyTags: ['seal'],
    benefit: {
      type: 'clan_status_bonus',
      clan: 'seal',
      statusId: 'charge_lock',
      value: 2,
    },
    drawback: {
      type: 'bond_rate_bonus',
      value: -0.03,
    },
    benefitText:
      '刻印族每次施加「封能」时额外 +2 层且保留完整视野、气血上限、直伤与过层休整，稳健延阻强敌蓄势杀招',
    drawbackText:
      '沉岩束腰微阻灵契共鸣，全队结契成功率降低 3%（多件结契减成叠加至多 -50%，最终结契率保底 5%），以轻幅结契折损换取零战损的刻印控能（严轻于静澜玉坠开场敌意 +7）',
    lore: '旧城巡夜卒用以镇脉的青石缀片腰带，垂挂阵前可沉滞强敌真息、延缓蓄能反扑。',
  },
  {
    id: 'relic_threshold_buckler',
    name: '守槛木牌',
    category: 'combat',
    rarity: 'common',
    synergyTags: ['echo', 'burst'],
    benefit: {
      type: 'echo_ratio_bonus',
      value: 0.35,
    },
    drawback: {
      type: 'max_hp_mult',
      value: 0.97,
    },
    benefitText:
      '回合末与换阵待发「回声」余响伤害提高 35%（×1.35；当前仅幽鸣族技能附带回声；多件回声增幅叠加至多 +200% / ×3.00）且保留完整视野、直伤、结契与过层休整，温和补强幽鸣回声连击节奏',
    drawbackText:
      '铁木重牌微耗气脉，全队最大气血上限降低 3%，须借高频回声与换阵控损稳住前排',
    lore: '坍塌驿站门槛下挖出的包铜铁木手牌，牌面空腔能聚音回荡，令阵间余响倍增。',
  },
  {
    id: 'relic_mist_lantern',
    name: '藏雾提灯',
    category: 'combat',
    rarity: 'rare',
    synergyTags: ['echo'],
    benefit: {
      type: 'echo_ratio_bonus',
      value: 1.5,
    },
    drawback: {
      type: 'damage_mult',
      value: 0.97,
    },
    benefitText:
      '回合末与换阵待发「回声」余响伤害提高 150%（×2.50；当前仅幽鸣族技能附带回声，多件回声增幅叠加至多 +200% / ×3.00）且保留完整血池、视野、过层休整与结契率，铸就幽鸣高额余响清场核心',
    drawbackText:
      '暗灯敛光微抑直锋杀意，全队直接伤害降低 3%（引爆结算不受此减成），更宜依托高频回声与状态引爆稳步推进（多件直伤减成叠加至多 -75% / ×0.25）',
    lore: '青纱罩面的薄铜藏雾灯，灯罩微震回响不绝，能将阵中每一次回声余波倍增扩散。',
  },

  // ==================== Batch 8A-Part1 新增结契遗物 ([R69 F3] pulse_bracelet 已正名归入战斗，combat +1 -> 69, bond +2 -> 25) ====================
  {
    id: 'relic_pulse_bracelet',
    name: '锁脉铜钏',
    category: 'combat',
    rarity: 'uncommon',
    synergyTags: ['seal', 'control'],
    benefit: {
      type: 'clan_status_bonus',
      statusId: 'charge_lock',
      value: 3,
    },
    drawback: {
      type: 'hostility_delta',
      value: 10,
    },
    benefitText:
      '任意夜兽每次施加「封能」时额外 +3 层且保留完整血池、火力与过层休整，跨族长时封锁强敌蓄势杀招、压制敌方高耗绝技节奏',
    drawbackText:
      '重钏镇脉引动兽群警觉，敌方开场初始敌意提高 10 点（折合 -5% 结契阻力，严于普通哑铜短簪 -4%），更偏重以跨族封能控场稳健破阵',
    lore: '古驿牢门遗存的宽环青铜臂钏，内壁阴刻锁脉符纹，扣于阵前可长时阻断夜兽聚能、压制敌阵强袭节奏。',
  },
  {
    id: 'relic_seal_cord',
    name: '篆石契绶',
    category: 'bond',
    rarity: 'rare',
    synergyTags: ['bond', 'seal'],
    benefit: {
      type: 'clan_status_bonus',
      clan: 'seal',
      statusId: 'weakness',
      value: 4,
    },
    drawback: {
      type: 'hostility_delta',
      value: 6,
    },
    benefitText:
      '刻印族每次施加「虚弱」时额外 +4 层（至多叠至 5 层上限）且保留完整血池、火力与休整，配合「金箓引盾」「玉圭裂篆」或「古柏震印」单发即逼近 5 层上限压攻开契',
    drawbackText:
      '篆石威压惊扰暗廊兽群，敌方开场初始敌意提高 6 点，须凭刻印高叠弱与安抚技平息敌意入契',
    lore: '古碑顶檐悬存的青灰篆纹丝绶，垂于刻印夜兽身侧可借石印镇威，令强敌骤敛锋芒入契。',
  },
  {
    id: 'relic_soothe_chime',
    name: '安魂玉磬',
    category: 'bond',
    rarity: 'rare',
    synergyTags: ['bond'],
    benefit: {
      type: 'hostility_delta',
      value: -48,
    },
    drawback: {
      type: 'incoming_damage_mult',
      value: 1.05,
    },
    benefitText:
      '玉磬清音涤尽凶戾，每场战斗开场令敌方全阵初始敌意骤降 48 点（敌意最低降至 0，溢出减免转存缓冲可抵消后续结契失败激怒）且保留完整气血上限、火力与过层休整，几乎抹平常规夜兽敌意阻力、极大拓宽结契窗口',
    drawbackText:
      '温玉清鸣敛护疏防，全队承受的敌方攻击与回声伤害提高 5%，须凭高频结契速结战局与护盾稳守前排（多件承伤增幅叠加至多 +200% / ×3.00，涵盖敌技、首领绝技与回声，不含腐蚀结算）',
    lore: '古坛祭台遗落的月白单枚玉磬，轻叩一声余韵清寂，可令暴躁夜兽戾气尽散、静候订契。',
  },
]);
