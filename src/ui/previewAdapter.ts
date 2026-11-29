/**
 * Strictly isolated, read-only preview ViewModel adapter for Nightcodex (夜谱).
 *
 * Architecture rule:
 * - Implements `UiViewModelSource` with `mode: 'preview'`.
 * - Contains ZERO simulation logic, damage formulas, probability math, or RNG.
 * - Exposes only frozen static snapshots for UI layout inspection and screenshot audits.
 */

import type {
  AffixView,
  BattleEventView,
  BattleView,
  CodexEntryView,
  CodexView,
  DungeonView,
  FogState,
  MinimapCellView,
  RelicView,
  RoomMarker,
  SettlementView,
  UiViewModel,
  UiViewModelSource,
  UnitView,
} from './viewModel';

export type PreviewScenario = 'dungeon' | 'battle' | 'settlement';

/**
 * Parses URL query string (e.g. `window.location.search`) for the isolated preview toggle.
 * Recognized values:
 * - `?preview=ui` or `?preview=dungeon` -> `'dungeon'`
 * - `?preview=battle` -> `'battle'`
 * - `?preview=settlement` -> `'settlement'`
 * Anything else returns `null` so live simulation mode remains untouched.
 */
export function parsePreviewScenario(search: string): PreviewScenario | null {
  if (!search) {
    return null;
  }
  const withoutHash = search.split('#', 1)[0] ?? '';
  const queryIndex = withoutHash.indexOf('?');
  const query = queryIndex >= 0 ? withoutHash.slice(queryIndex + 1) : withoutHash;
  const params = new URLSearchParams(query);
  const raw = params.get('preview')?.trim().toLowerCase();

  switch (raw) {
    case 'ui':
    case 'dungeon':
      return 'dungeon';
    case 'battle':
      return 'battle';
    case 'settlement':
      return 'settlement';
    default:
      return null;
  }
}

/**
 * Convenience predicate checking whether the URL query requests the isolated preview adapter.
 */
export function isPreviewEnabled(search: string): boolean {
  return parsePreviewScenario(search) !== null;
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (!Object.isFrozen(value)) {
    Object.freeze(value);
  }
  for (const key of Object.keys(value)) {
    const record = value as Record<string, unknown>;
    const child = record[key];
    if (child !== null && typeof child === 'object') {
      deepFreeze(child);
    }
  }
  return value;
}

/**
 * Static 11x8 blueprint for Floor 2 (第 2 层 · 残碑回廊).
 * Legend:
 * - `#` wall, `.` floor
 * - `N` entrance, `R` relic, `E` encounter, `H` sanctuary, `X` exit, `B` boss, `@` player floor
 */
const FLOOR_LAYOUT_ROWS: readonly string[] = [
  '###########',
  '#...#.E.#B#',
  '#.R.....#.#',
  '##.##.....#',
  '#N...@.E.X#',
  '####...##.#',
  '#....H.#..#',
  '###########',
];

/**
 * Static fog visibility layer matching the 11x8 grid above:
 * - `0` hidden, `1` explored, `2` visible (lantern-lit central chamber)
 */
const FLOOR_FOG_ROWS: readonly string[] = [
  '11111111111',
  '11111111111',
  '11111222111',
  '11122222211',
  '11122222211',
  '00022222111',
  '00001221000',
  '00001111000',
];

const LANTERN_COORDS: ReadonlySet<string> = new Set([
  '4,3',
  '6,5',
  '4,1',
  '8,3',
]);

/**
 * Static fog visibility layer for Floor 3 settlement preview around the boss chamber (9, 1).
 */
const FLOOR_3_FOG_ROWS: readonly string[] = [
  '11111111222',
  '11111111222',
  '11111111222',
  '11111112222',
  '11111111111',
  '00011111111',
  '00001111000',
  '00001111000',
];

const FLOOR_3_LANTERN_COORDS: ReadonlySet<string> = new Set([
  '9,1',
  '9,2',
  '8,3',
  '9,3',
]);

function buildStaticMinimapCells(
  fogRows: readonly string[],
  lanternCoords: ReadonlySet<string>,
): readonly MinimapCellView[] {
  const cells: MinimapCellView[] = [];
  for (let y = 0; y < FLOOR_LAYOUT_ROWS.length; y++) {
    const layoutRow = FLOOR_LAYOUT_ROWS[y] ?? '';
    const fogRow = fogRows[y] ?? '';
    for (let x = 0; x < layoutRow.length; x++) {
      const tileChar = layoutRow[x] ?? '#';
      const fogChar = fogRow[x] ?? '0';

      const walkable = tileChar !== '#';
      const fog: FogState =
        fogChar === '2' ? 'visible' : fogChar === '1' ? 'explored' : 'hidden';

      let marker: RoomMarker = 'none';
      switch (tileChar) {
        case 'N':
          marker = 'entrance';
          break;
        case 'R':
          marker = 'relic';
          break;
        case 'E':
          marker = 'encounter';
          break;
        case 'H':
          marker = 'sanctuary';
          break;
        case 'X':
          marker = 'exit';
          break;
        case 'B':
          marker = 'boss';
          break;
        default:
          marker = 'none';
          break;
      }

      cells.push({
        x,
        y,
        walkable,
        fog,
        marker,
        hasLantern: lanternCoords.has(`${x},${y}`),
      });
    }
  }
  return cells;
}

const PREVIEW_MINIMAP_CELLS: readonly MinimapCellView[] = buildStaticMinimapCells(
  FLOOR_FOG_ROWS,
  LANTERN_COORDS,
);

const PREVIEW_MINIMAP_CELLS_FLOOR_3: readonly MinimapCellView[] = buildStaticMinimapCells(
  FLOOR_3_FOG_ROWS,
  FLOOR_3_LANTERN_COORDS,
);

const PREVIEW_DUNGEON_FLOOR_2: DungeonView = {
  floor: 2,
  maxFloor: 5,
  floorTitle: '第 2 层 · 残碑回廊',
  width: 11,
  height: 8,
  playerX: 5,
  playerY: 4,
  turn: 14,
  cells: PREVIEW_MINIMAP_CELLS,
};

const PREVIEW_DUNGEON_FLOOR_3: DungeonView = {
  floor: 3,
  maxFloor: 5,
  floorTitle: '第 3 层 · 镇碑古庭',
  width: 11,
  height: 8,
  playerX: 9,
  playerY: 1,
  turn: 42,
  cells: PREVIEW_MINIMAP_CELLS_FLOOR_3,
};

const PREVIEW_PARTY: readonly UnitView[] = [
  {
    instanceId: 'party_01',
    speciesId: 'ink_corrode_01',
    name: '渊蚀兽',
    clan: 'corrode',
    element: 'water',
    side: 'ally',
    row: 'front',
    isActive: true,
    isBoss: false,
    hp: 78,
    maxHp: 96,
    shield: 18,
    weakness: 1,
    hostility: 0,
    charge: 2,
    maxCharge: 3,
    affixes: [
      {
        id: 'afx_corrode_tide',
        name: '潮蚀甲',
        summary: '击破敌方护盾时额外附加 1 层虚弱',
        polarity: 'positive',
      },
      {
        id: 'afx_thin_carapace',
        name: '薄壳回潮',
        summary: '回合初获 6 护盾，但承受火行伤害 +15%',
        polarity: 'tradeoff',
      },
    ],
  },
  {
    instanceId: 'party_02',
    speciesId: 'jade_seal_02',
    name: '玄印兽',
    clan: 'seal',
    element: 'earth',
    side: 'ally',
    row: 'back',
    isActive: false,
    isBoss: false,
    hp: 112,
    maxHp: 112,
    shield: 24,
    weakness: 0,
    hostility: 0,
    charge: 1,
    maxCharge: 3,
    affixes: [
      {
        id: 'afx_seal_ward',
        name: '磐印镇守',
        summary: '位于后排时为主战兽分担 20% 伤害',
        polarity: 'positive',
      },
      {
        id: 'afx_heavy_stele',
        name: '重铭石阶',
        summary: '叠印上限 +2，但切换入场时清空充能',
        polarity: 'tradeoff',
      },
    ],
  },
  {
    instanceId: 'party_03',
    speciesId: 'cinder_ember_03',
    name: '残烬兽',
    clan: 'ember',
    element: 'fire',
    side: 'ally',
    row: 'back',
    isActive: false,
    isBoss: false,
    hp: 54,
    maxHp: 82,
    shield: 0,
    weakness: 2,
    hostility: 0,
    charge: 3,
    maxCharge: 3,
    affixes: [
      {
        id: 'afx_ember_rekindle',
        name: '余薪续燃',
        summary: '满充能施放技能后为下一次攻击附加灼纹',
        polarity: 'positive',
      },
      {
        id: 'afx_scorched_core',
        name: '焦核自焚',
        summary: '火行伤害 +22%，施放技能自损 8% 最大生命',
        polarity: 'cursed',
      },
    ],
  },
];

const PREVIEW_RELICS: readonly RelicView[] = [
  {
    id: 'rel_bronze_lantern',
    name: '青铜夜灯',
    category: 'dungeon',
    upside: '提灯视野半径 +1 格，进层即显露遗物坛位置',
    downside: '同层所有敌兽初始敌意 +6',
    charges: null,
    active: true,
  },
  {
    id: 'rel_jade_tally',
    name: '半璧契符',
    category: 'pact',
    upside: '对处于虚弱状态的目标尝试结契时成功率 +8%',
    downside: '结契失败时目标激怒额外提升 1 层攻防',
    charges: 2,
    active: true,
  },
  {
    id: 'rel_cracked_chime',
    name: '裂纹编磬',
    category: 'combat',
    upside: '击破敌方护盾时，我方主战立刻获得 1 点充能',
    downside: '我方换人后的首个回合护盾获取 -25%',
    charges: 3,
    active: true,
  },
  {
    id: 'rel_ash_censer',
    name: '残灰香炉',
    category: 'combat',
    upside: '进入新层时，全队立刻回复 12% 最大生命',
    downside: '后排兽在战斗中不再自动回复护盾',
    charges: 0,
    active: false,
  },
];

function makeAffix(
  id: string,
  name: string,
  summary: string,
  polarity: AffixView['polarity'],
): AffixView {
  return { id, name, summary, polarity };
}

const PREVIEW_CODEX_ENTRIES: readonly CodexEntryView[] = [
  // Corrode clan (3)
  {
    speciesId: 'ink_corrode_01',
    name: '渊蚀兽',
    clan: 'corrode',
    element: 'water',
    discovered: true,
    boundCount: 2,
    rarity: 'common',
    lore: '栖于断渠暗井的墨玉残影，外壳常年渗出冷蚀水雾，专擅削薄护盾并留下虚弱裂纹。',
    signatureAffixes: [
      makeAffix('afx_corrode_tide', '潮蚀甲', '击破敌方护盾时额外附加 1 层虚弱', 'positive'),
      makeAffix('afx_thin_carapace', '薄壳回潮', '回合初获 6 护盾，但承受火行伤害 +15%', 'tradeoff'),
    ],
    bondHint: null,
    minFloor: 1,
    habitatLabel: '第 1 层',
  },
  {
    speciesId: 'moss_corrode_04',
    name: '苔蚀兽',
    clan: 'corrode',
    element: 'wood',
    discovered: true,
    boundCount: 0,
    rarity: 'common',
    lore: '沿潮湿碑缝滋生的青苔蚀体，会在漫长对峙中汲取腐朽生机以修补缺口。',
    signatureAffixes: [
      makeAffix('afx_moss_drain', '腐木返青', '目标每有 1 层虚弱，自身回合末回复 3 生命', 'positive'),
      makeAffix('afx_slow_root', '滞根', '换人离场后护盾减半', 'tradeoff'),
    ],
    bondHint: null,
    minFloor: 1,
    habitatLabel: '第 1–2 层',
  },
  {
    speciesId: 'rust_corrode_05',
    name: '锈蚀兽',
    clan: 'corrode',
    element: 'metal',
    discovered: false,
    boundCount: 0,
    rarity: 'rare',
    lore: '古铜礼器剥落而成的稀世残影，边缘浮动的碎棱能持续削蚀敌方铭文甲胄。',
    signatureAffixes: [
      makeAffix('afx_rust_edge', '剥铜刃', '普攻无视目标 30% 护盾', 'positive'),
      makeAffix('afx_corrosive_aura', '锈雾蔓延', '每回合双方同时附加 1 层虚弱', 'cursed'),
    ],
    bondHint: '需在单场战斗中令其叠加至少 3 层虚弱',
    minFloor: 2,
    habitatLabel: '第 2–4 层',
  },

  // Seal clan (3)
  {
    speciesId: 'jade_seal_02',
    name: '玄印兽',
    clan: 'seal',
    element: 'earth',
    discovered: true,
    boundCount: 1,
    rarity: 'common',
    lore: '以旧殿镇石凝形的方印之兽，重心沉稳如碑，常守于后排分担前线重击。',
    signatureAffixes: [
      makeAffix('afx_seal_ward', '磐印镇守', '位于后排时为主战兽分担 20% 伤害', 'positive'),
      makeAffix('afx_heavy_stele', '重铭石阶', '叠印上限 +2，但切换入场时清空充能', 'tradeoff'),
    ],
    bondHint: null,
    minFloor: 1,
    habitatLabel: '第 1–2 层',
  },
  {
    speciesId: 'bronze_seal_06',
    name: '铜印兽',
    clan: 'seal',
    element: 'metal',
    discovered: true,
    boundCount: 1,
    rarity: 'common',
    lore: '青铜符印重叠而成的双翼碑兽，善将受击时的震荡转化为沉重的反击印记。',
    signatureAffixes: [
      makeAffix('afx_bronze_counter', '铭锋反振', '护盾承伤后获得 1 层叠印', 'positive'),
      makeAffix('afx_rigid_stance', '固印', '无法主动撤至后排，但初始护盾 +14', 'tradeoff'),
    ],
    bondHint: null,
    minFloor: 2,
    habitatLabel: '第 2–3 层',
  },
  {
    speciesId: 'stele_seal_07',
    name: '镇碑印兽',
    clan: 'seal',
    element: 'earth',
    discovered: true,
    boundCount: 0,
    rarity: 'boss',
    lore: '镇守第三层古庭石门的巨型篆碑，周身悬垂青铜星盘刻度，三枚护碑不碎则寸步难越。',
    signatureAffixes: [
      makeAffix('afx_boss_tri_ward', '三重镇碑', '开战获得三段高额护盾，每击破一段降低其敌意', 'positive'),
      makeAffix('afx_boss_quake', '碑压四野', '每 3 回合震击前后排，但自身暴露 1 层虚弱', 'tradeoff'),
    ],
    bondHint: '第 3 层首领：须击碎三枚碑盾后方可尝试结契',
    minFloor: 3,
    habitatLabel: '第 3 层首领',
  },

  // Echo clan (3)
  {
    speciesId: 'moon_echo_08',
    name: '月鸣兽',
    clan: 'echo',
    element: 'water',
    discovered: true,
    boundCount: 0,
    rarity: 'rare',
    lore: '悬于残檐月影间的双弦共鸣体，每一次挥击都会在半拍之后唤起清越回声。',
    signatureAffixes: [
      makeAffix('afx_moon_reverb', '月弦重响', '技能命中后于下回合初再次触发 40% 回声伤害', 'positive'),
      makeAffix('afx_glass_harmonic', '脆鸣', '护盾被击破时立刻额外获得 2 层虚弱', 'tradeoff'),
    ],
    bondHint: '需先击破其护盾',
    minFloor: 2,
    habitatLabel: '第 2–3 层',
  },
  {
    speciesId: 'chime_echo_09',
    name: '磬鸣兽',
    clan: 'echo',
    element: 'metal',
    discovered: true,
    boundCount: 1,
    rarity: 'common',
    lore: '碎玉编磬化成的游鸣残影，双弧音片随步律轻颤，可借同族回响加速队伍充能。',
    signatureAffixes: [
      makeAffix('afx_chime_cadence', '清磬协律', '队友触发克制攻击时，自身获得 1 点充能', 'positive'),
      makeAffix('afx_hollow_bell', '空腔', '最大生命 -10%，但初始充能 +1', 'tradeoff'),
    ],
    bondHint: null,
    minFloor: 1,
    habitatLabel: '第 1–2 层',
  },
  {
    speciesId: 'reed_echo_10',
    name: '芦鸣兽',
    clan: 'echo',
    element: 'wood',
    discovered: false,
    boundCount: 0,
    rarity: 'common',
    lore: '废池枯苇随夜风低吟所聚的回声兽影，擅在换人瞬间留下生息余韵。',
    signatureAffixes: [
      makeAffix('afx_reed_whisper', '风苇余韵', '换人离场时为接替者附加 10 点护盾', 'positive'),
      makeAffix('afx_wind_sway', '易散', '受金行克制时额外失去 1 点充能', 'cursed'),
    ],
    bondHint: null,
    minFloor: 3,
    habitatLabel: '第 3–4 层',
  },

  // Ember clan (3)
  {
    speciesId: 'cinder_ember_03',
    name: '残烬兽',
    clan: 'ember',
    element: 'fire',
    discovered: true,
    boundCount: 2,
    rarity: 'common',
    lore: '冷灶余炭中尚未熄灭的棱形火魂，以焚烧自身为代价换取撕裂暗夜的炽烈一击。',
    signatureAffixes: [
      makeAffix('afx_ember_rekindle', '余薪续燃', '满充能施放技能后为下一次攻击附加灼纹', 'positive'),
      makeAffix('afx_scorched_core', '焦核自焚', '火行伤害 +22%，施放技能自损 8% 最大生命', 'cursed'),
    ],
    bondHint: null,
    minFloor: 1,
    habitatLabel: '第 1 层',
  },
  {
    speciesId: 'kiln_ember_11',
    name: '窑烬兽',
    clan: 'ember',
    element: 'earth',
    discovered: false,
    boundCount: 0,
    rarity: 'common',
    lore: '旧陶窑深处凝结的裂釉炭兽，外坚内炽，护盾破碎之际会将余热泼洒向前排。',
    signatureAffixes: [
      makeAffix('afx_kiln_burst', '窑裂余温', '护盾耗尽时对敌方前排造成等量余烬伤害', 'positive'),
      makeAffix('afx_slow_burn', '闷火', '每回合末自损 4 生命换取 1 点充能', 'tradeoff'),
    ],
    bondHint: null,
    minFloor: 4,
    habitatLabel: '第 4–5 层',
  },
  {
    speciesId: 'wick_ember_12',
    name: '灯烬兽',
    clan: 'ember',
    element: 'fire',
    discovered: false,
    boundCount: 0,
    rarity: 'common',
    lore: '游走于旧纸灯笼边缘的微弱星火，以自身薪灰点亮迷雾，却也引来暗处敌意。',
    signatureAffixes: [
      makeAffix('afx_wick_glow', '孤灯引路', '在队伍中时，进入新战斗首回合全队获 1 点充能', 'positive'),
      makeAffix('afx_moth_lure', '明火招敌', '敌方首回合敌意 +5', 'cursed'),
    ],
    bondHint: null,
    minFloor: 5,
    habitatLabel: '第 5 层',
  },
];

const PREVIEW_CODEX: CodexView = {
  totalSpecies: 48,
  discoveredCount: 8,
  boundSpeciesCount: 5,
  completionPct: 10,
  globalBonusPct: 2,
  globalBonusSummary: '兽谱共鸣：下局全局加成 +2%',
  nextTarget: {
    speciesId: 'moss_corrode_04',
    floorLabel: '第 1–2 层',
    summary: '第 1–2 层可遇「苔蚀兽」（曾遭遇未结契，战中按 [P] 结契）',
  },
  entries: PREVIEW_CODEX_ENTRIES,
};

const PREVIEW_BATTLE_FOES: readonly UnitView[] = [
  {
    instanceId: 'foe_01',
    speciesId: 'moon_echo_08',
    name: '月鸣兽',
    clan: 'echo',
    element: 'water',
    side: 'foe',
    row: 'front',
    isActive: true,
    isBoss: false,
    hp: 46,
    maxHp: 90,
    shield: 0,
    weakness: 2,
    hostility: 24,
    charge: 2,
    maxCharge: 3,
    affixes: [
      makeAffix('afx_moon_reverb', '月弦重响', '技能命中后于下回合初再次触发 40% 回声伤害', 'positive'),
      makeAffix('afx_glass_harmonic', '脆鸣', '护盾被击破时立刻额外获得 2 层虚弱', 'tradeoff'),
    ],
  },
  {
    instanceId: 'foe_02',
    speciesId: 'moss_corrode_04',
    name: '苔蚀兽',
    clan: 'corrode',
    element: 'wood',
    side: 'foe',
    row: 'back',
    isActive: false,
    isBoss: false,
    hp: 64,
    maxHp: 74,
    shield: 12,
    weakness: 0,
    hostility: 10,
    charge: 1,
    maxCharge: 3,
    affixes: [
      makeAffix('afx_moss_drain', '腐木返青', '目标每有 1 层虚弱，自身回合末回复 3 生命', 'positive'),
    ],
  },
];

const PREVIEW_BATTLE_EVENTS: readonly BattleEventView[] = [
  {
    id: 'evt_preview_01',
    kind: 'shield_break',
    sourceId: 'party_01',
    targetId: 'foe_01',
    value: 18,
    effectiveness: 'neutral',
    label: '渊蚀兽击破了月鸣兽的护盾',
  },
  {
    id: 'evt_preview_02',
    kind: 'weakness_add',
    sourceId: 'party_01',
    targetId: 'foe_01',
    value: 2,
    effectiveness: null,
    label: '潮蚀甲生效：月鸣兽叠加至 2 层虚弱',
  },
  {
    id: 'evt_preview_03',
    kind: 'hit',
    sourceId: 'foe_02',
    targetId: 'party_01',
    value: 14,
    effectiveness: 'advantage',
    label: '苔蚀兽木行克制击中渊蚀兽（护盾吸收 14）',
  },
];

const PREVIEW_BATTLE: BattleView = {
  turn: 4,
  allies: PREVIEW_PARTY,
  foes: PREVIEW_BATTLE_FOES,
  binding: {
    targetInstanceId: 'foe_01',
    targetSpeciesId: 'moon_echo_08',
    targetName: '月鸣兽',
    chancePct: 62,
    breakdown: {
      weaknessBonusPct: 24,
      sameClanCount: 1,
      sameClanBonusPct: 10,
      hostilityPenaltyPct: 12,
    },
    bondConditionLabel: '需先击破其护盾',
    conditionMet: true,
  },
  recentEvents: PREVIEW_BATTLE_EVENTS,
};

const PREVIEW_SETTLEMENT: SettlementView = {
  outcome: 'victory',
  floorReached: 3,
  maxFloor: 5,
  turnsElapsed: 42,
  newlyBoundSpecies: ['渊蚀兽', '磬鸣兽'],
  newlyBoundBeasts: [
    { speciesId: 'ink_corrode_01', name: '渊蚀兽', clan: 'corrode', element: 'water' },
    { speciesId: 'chime_echo_09', name: '磬鸣兽', clan: 'echo', element: 'metal' },
  ],
  relicsCollected: 4,
  battlesWon: 9,
  pactsSucceeded: 3,
  pactsAttempted: 4,
  codexBoundCount: 5,
  codexTotalSpecies: 48,
  nextRunBonusPct: 2,
  nextTargetHint: '第 1 层可遇「苔蚀兽」（曾遭遇未结契，战中按 [P] 结契）',
};

const PREVIEW_SNAPSHOTS: Readonly<Record<PreviewScenario, UiViewModel>> = deepFreeze({
  dungeon: {
    phase: 'explore',
    seedLabel: '预览 · NYX-0218',
    dungeon: PREVIEW_DUNGEON_FLOOR_2,
    party: PREVIEW_PARTY,
    relics: PREVIEW_RELICS,
    codex: PREVIEW_CODEX,
    battle: null,
    settlement: null,
    audioMuted: false,
  },
  battle: {
    phase: 'battle',
    seedLabel: '预览 · NYX-0218',
    dungeon: PREVIEW_DUNGEON_FLOOR_2,
    party: PREVIEW_PARTY,
    relics: PREVIEW_RELICS,
    codex: PREVIEW_CODEX,
    battle: PREVIEW_BATTLE,
    settlement: null,
    audioMuted: false,
  },
  settlement: {
    phase: 'victory',
    seedLabel: '预览 · NYX-0218',
    dungeon: PREVIEW_DUNGEON_FLOOR_3,
    party: PREVIEW_PARTY,
    relics: PREVIEW_RELICS,
    codex: PREVIEW_CODEX,
    battle: null,
    settlement: PREVIEW_SETTLEMENT,
    audioMuted: false,
  },
});

/**
 * Returns a strictly read-only, frozen `UiViewModelSource` operating in `preview` mode.
 */
export function createPreviewViewModelSource(
  scenario: PreviewScenario = 'dungeon',
): UiViewModelSource {
  const snapshot = PREVIEW_SNAPSHOTS[scenario] ?? PREVIEW_SNAPSHOTS.dungeon;
  return Object.freeze({
    mode: 'preview' as const,
    getSnapshot(): UiViewModel {
      return snapshot;
    },
  });
}
