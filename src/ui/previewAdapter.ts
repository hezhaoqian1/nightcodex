/**
 * Strictly isolated, read-only preview ViewModel adapter for Nightcodex (夜谱).
 *
 * Architecture rule:
 * - Implements `UiViewModelSource` with `mode: 'preview'`.
 * - Contains ZERO simulation logic, damage formulas, probability math, or RNG.
 * - Exposes only frozen static snapshots for UI layout inspection and screenshot audits.
 */

import { CONTENT_PACK } from '../data/content-pack';
import type {
  AffixView,
  AudioMixerView,
  BattleEventView,
  BattleView,
  CodexEntryView,
  CodexSkillSummaryView,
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

export type PreviewScenario = 'dungeon' | 'battle' | 'settlement' | 'base_camp';

/**
 * Parses URL query string (e.g. `window.location.search`) for the isolated preview toggle.
 * Recognized values:
 * - `?preview=ui` or `?preview=dungeon` -> `'dungeon'`
 * - `?preview=battle` -> `'battle'`
 * - `?preview=settlement` -> `'settlement'`
 * - `?preview=base_camp` / `?preview=basecamp` / `?preview=hub` -> `'base_camp'`
 * Anything else returns `null` so live simulation mode remains untouched.
 */
export function parsePreviewScenario(search: string): PreviewScenario | null {
  if (typeof search !== 'string' || search.length === 0) {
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
    case 'base_camp':
    case 'basecamp':
    case 'hub':
      return 'base_camp';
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
 * Static fog visibility layer for Floor 5 settlement preview around the boss chamber (9, 1).
 */
const FLOOR_5_FOG_ROWS: readonly string[] = [
  '11111111222',
  '11111111222',
  '11111111222',
  '11111112222',
  '11111111111',
  '00011111111',
  '00001111000',
  '00001111000',
];

const FLOOR_5_LANTERN_COORDS: ReadonlySet<string> = new Set([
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

const PREVIEW_MINIMAP_CELLS_FLOOR_5: readonly MinimapCellView[] = buildStaticMinimapCells(
  FLOOR_5_FOG_ROWS,
  FLOOR_5_LANTERN_COORDS,
);

const PREVIEW_DUNGEON_FLOOR_2: DungeonView = {
  floor: 2,
  maxFloor: 5,
  floorTitle: '残碑回廊',
  width: 11,
  height: 8,
  playerX: 5,
  playerY: 4,
  turn: 14,
  floorHostility: 18,
  cells: PREVIEW_MINIMAP_CELLS,
};

const PREVIEW_DUNGEON_FLOOR_5: DungeonView = {
  floor: 5,
  maxFloor: 5,
  floorTitle: '幽鸣钟廊',
  width: 11,
  height: 8,
  playerX: 9,
  playerY: 1,
  turn: 42,
  floorHostility: 34,
  cells: PREVIEW_MINIMAP_CELLS_FLOOR_5,
};

const PREVIEW_PARTY: readonly UnitView[] = [
  {
    instanceId: 'party_01',
    speciesId: 'corrode_moss',
    name: '苔蚀兽',
    clan: 'corrode',
    element: 'wood',
    side: 'ally',
    row: 'front',
    isActive: true,
    isBoss: false,
    hp: 68,
    maxHp: 84,
    shield: 18,
    weakness: 1,
    hostility: 0,
    charge: 2,
    maxCharge: 4,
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
    speciesId: 'seal_stele',
    name: '碑印兽',
    clan: 'seal',
    element: 'earth',
    side: 'ally',
    row: 'back',
    isActive: false,
    isBoss: false,
    hp: 104,
    maxHp: 104,
    shield: 24,
    weakness: 0,
    hostility: 0,
    charge: 1,
    maxCharge: 4,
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
    speciesId: 'ember_candle',
    name: '烛烬兽',
    clan: 'ember',
    element: 'fire',
    side: 'ally',
    row: 'back',
    isActive: false,
    isBoss: false,
    hp: 54,
    maxHp: 84,
    shield: 0,
    weakness: 2,
    hostility: 0,
    charge: 3,
    maxCharge: 4,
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
        summary: '火行伤害 +22%，施放技能自损 8% 最大气血',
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
    upside: '进入新层时，全队立刻回复 12% 最大气血',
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

function formatFloorRuns(sortedFloors: readonly number[]): string {
  if (sortedFloors.length === 0) {
    return '';
  }
  const runs: string[] = [];
  let runStart = sortedFloors[0]!;
  let runEnd = runStart;
  for (let i = 1; i < sortedFloors.length; i += 1) {
    const floor = sortedFloors[i]!;
    if (floor === runEnd) {
      continue;
    }
    if (floor === runEnd + 1) {
      runEnd = floor;
    } else {
      runs.push(runStart === runEnd ? String(runStart) : `${runStart}–${runEnd}`);
      runStart = floor;
      runEnd = floor;
    }
  }
  runs.push(runStart === runEnd ? String(runStart) : `${runStart}–${runEnd}`);
  return runs.join('、');
}

function buildPreviewCodexData(): { readonly codex: CodexView; readonly totalSpecies: number } {
  const skillsById = new Map(CONTENT_PACK.skills.map((sk) => [sk.id, sk]));
  const habitatBySpecies = new Map<
    string,
    { readonly floors: Set<number>; hasBossEncounter: boolean }
  >();
  for (const enc of CONTENT_PACK.encounters) {
    const isBoss = enc.tier === 'boss';
    const addFloors = (id: string | undefined, bossFlag: boolean): void => {
      if (!id) return;
      let info = habitatBySpecies.get(id);
      if (!info) {
        info = { floors: new Set<number>(), hasBossEncounter: false };
        habitatBySpecies.set(id, info);
      }
      const minF = Math.max(1, Math.floor(enc.floorMin));
      const maxF = Math.max(minF, Math.floor(enc.floorMax));
      for (let f = minF; f <= maxF; f += 1) {
        info.floors.add(f);
      }
      if (bossFlag) {
        info.hasBossEncounter = true;
      }
    };
    addFloors(enc.speciesId, isBoss);
    addFloors(enc.partnerSpeciesId, false);
    for (const slot of enc.enemySlots ?? []) {
      addFloors(slot.speciesId, isBoss && slot.row === 'front');
    }
  }

  const boundCounts: Readonly<Record<string, number>> = {
    corrode_moss: 2,
    seal_stele: 1,
    echo_eave: 2,
    ember_candle: 1,
    echo_chime: 1,
  };
  const seenUnboundIds = new Set<string>(['corrode_rust', 'seal_vermilion', 'ember_kiln']);
  const sampleAffixes: Readonly<Record<string, readonly AffixView[]>> = {
    corrode_moss: [
      makeAffix('afx_moss_drain', '腐木返青', '目标每有 1 层虚弱，自身回合末回复 3 气血', 'positive'),
      makeAffix('afx_thin_carapace', '薄壳回潮', '回合初获 6 护盾，但承受火行伤害 +15%', 'tradeoff'),
    ],
    seal_stele: [
      makeAffix('afx_seal_ward', '磐印镇守', '位于后排时为主战兽分担 20% 伤害', 'positive'),
      makeAffix('afx_heavy_stele', '重铭石阶', '叠印上限 +2，但切换入场时清空充能', 'tradeoff'),
    ],
    echo_eave: [
      makeAffix('afx_chime_cadence', '清磬协律', '队友触发克制攻击时，自身获得 1 点充能', 'positive'),
      makeAffix('afx_hollow_bell', '空腔', '最大气血 -10%，但初始充能 +1', 'tradeoff'),
    ],
    ember_candle: [
      makeAffix('afx_ember_rekindle', '余薪续燃', '满充能施放技能后为下一次攻击附加灼纹', 'positive'),
      makeAffix('afx_scorched_core', '焦核自焚', '火行伤害 +22%，施放技能自损 8% 最大气血', 'cursed'),
    ],
    echo_chime: [
      makeAffix('afx_moon_reverb', '月弦重响', '技能命中后于下回合初再次触发回声伤害', 'positive'),
    ],
    corrode_rust: [
      makeAffix('afx_rust_edge', '剥铜刃', '基础击无视目标 30% 护盾', 'positive'),
    ],
  };

  const formatSkillCost = (sk: (typeof CONTENT_PACK.skills)[number]): string | undefined => {
    const cost = sk.cost;
    if (!cost || cost.type === 'none') return undefined;
    const amt = Math.max(1, Math.round(cost.amount));
    if (cost.type === 'charge') return `充${amt}`;
    if (cost.type === 'hp_pct') return `血-${Math.max(1, Math.round(Math.min(10000, amt) / 100))}%`;
    if (cost.type === 'cooldown') return `冷${amt}`;
    if (cost.type === 'stacks') {
      const labelMap: Readonly<Record<string, string>> = {
        corrode: '蚀',
        seal: '印',
        echo: '鸣',
        ember: '烬',
        weakness: '弱',
      };
      return `${labelMap[cost.statusId ?? ''] ?? '层'}×${amt}`;
    }
    return undefined;
  };

  const extractNotes = (raw: string): { playstyleTip?: string; weaknessNote?: string } => {
    let working = raw.trim();
    let weaknessNote: string | undefined;
    const weakStart = working.lastIndexOf('（弱点：');
    if (weakStart >= 0 && working.endsWith('）')) {
      weaknessNote = working.slice(weakStart + '（弱点：'.length, -1).trim() || undefined;
      working = working.slice(0, weakStart).trim();
    }
    const playIdx = working.indexOf('【玩法说明】');
    const playstyleTip =
      playIdx >= 0 ? working.slice(playIdx + '【玩法说明】'.length).trim() || undefined : undefined;
    return {
      ...(playstyleTip ? { playstyleTip } : {}),
      ...(weaknessNote ? { weaknessNote } : {}),
    };
  };

  const entries: CodexEntryView[] = CONTENT_PACK.species.map((sp) => {
    const boundCount = boundCounts[sp.id] ?? 0;
    const discovered = boundCount > 0 || seenUnboundIds.has(sp.id);
    const habitatInfo = habitatBySpecies.get(sp.id);
    const rawFloors = Array.from(habitatInfo?.floors ?? []).sort((a, b) => a - b);
    const floors: readonly number[] = rawFloors.length > 0 ? rawFloors : [1];
    const minFloor = floors[0] ?? 1;
    const baseHabitat = `第 ${formatFloorRuns(floors)} 层`;
    const habitatLabel = habitatInfo?.hasBossEncounter ? `${baseHabitat}·镇守` : baseHabitat;
    const skills: CodexSkillSummaryView[] = discovered
      ? sp.skillIds
          .map((id) => skillsById.get(id))
          .filter((sk): sk is NonNullable<typeof sk> => sk !== undefined)
          .map((sk) => {
            const costTag = formatSkillCost(sk);
            return {
              id: sk.id,
              name: sk.name,
              trigger: sk.trigger === 'active' ? 'active' : 'passive',
              ...(costTag ? { costTag } : {}),
              ...(sk.rowTarget ? { rowTarget: sk.rowTarget } : {}),
              description: sk.description.trim() || '固有夜兽秘技。',
            };
          })
      : [];
    const notes = discovered ? extractNotes(sp.description) : {};
    const bondHint =
      sp.bondCondition?.kind === 'shield_broken'
        ? '需先击破其护盾'
        : sp.bondCondition?.kind === 'min_weakness'
          ? `目标需叠满 ${sp.bondCondition.value ?? 2} 层虚弱`
          : sp.bondCondition?.kind === 'clear_adds'
            ? '需先清除场上随从'
            : sp.bondCondition?.kind === 'hp_below_pct'
              ? `需将目标气血压至 ${sp.bondCondition.value ?? 50}% 以下`
              : sp.bondCondition?.kind === 'advantage_hits'
                ? `需以五行克制命中 ${sp.bondCondition.value ?? 1} 次`
                : null;

    return {
      speciesId: sp.id,
      name: sp.name,
      clan: sp.clan,
      element: sp.element,
      discovered,
      boundCount,
      rarity: sp.rarity,
      lore: sp.description,
      signatureAffixes: discovered ? (sampleAffixes[sp.id] ?? []) : [],
      bondHint,
      minFloor,
      floors,
      habitatLabel,
      ...(discovered
        ? {
            baseStats: {
              maxHp: sp.baseStats.maxHp,
              atk: sp.baseStats.atk,
              def: sp.baseStats.def,
              spd: sp.baseStats.spd,
            },
            skills,
            ...notes,
          }
        : {}),
    };
  });

  const totalSpecies = entries.length;
  const boundSpeciesCount = entries.filter((e) => e.boundCount > 0).length;
  const discoveredCount = entries.filter((e) => e.discovered).length;
  const completionPct = totalSpecies > 0 ? Math.round((boundSpeciesCount * 100) / totalSpecies) : 0;
  const globalBonusPct = Math.round(((boundSpeciesCount * 10) / Math.max(1, totalSpecies)) * 10) / 10;
  const nextSeen = entries.find((e) => e.discovered && e.boundCount === 0);

  return {
    totalSpecies,
    codex: {
      totalSpecies,
      discoveredCount,
      boundSpeciesCount,
      completionPct,
      globalBonusPct,
      globalBonusSummary: `兽谱共鸣：下局开局气血/攻/防 +${globalBonusPct.toFixed(1)}% (${boundSpeciesCount}/${totalSpecies}, 满谱 +10%)`,
      nextTarget: nextSeen
        ? {
            speciesId: nextSeen.speciesId,
            floorLabel: nextSeen.habitatLabel ?? '第 1–2 层',
            summary: `${nextSeen.habitatLabel ?? '第 1–2 层'}可遇「${nextSeen.name}」（曾遭遇未结契，战中按 [P] 结契）`,
          }
        : null,
      entries,
    },
  };
}

const PREVIEW_CODEX_DATA = buildPreviewCodexData();
const PREVIEW_CODEX: CodexView = PREVIEW_CODEX_DATA.codex;

const PREVIEW_BATTLE_FOES: readonly UnitView[] = [
  {
    instanceId: 'foe_01',
    speciesId: 'echo_eave',
    name: '檐鸣兽',
    clan: 'echo',
    element: 'metal',
    side: 'foe',
    row: 'front',
    isActive: true,
    isBoss: false,
    hp: 46,
    maxHp: 78,
    shield: 0,
    weakness: 2,
    hostility: 24,
    charge: 2,
    maxCharge: 4,
    spd: 16,
    affixes: [
      makeAffix('afx_moon_reverb', '月弦重响', '技能命中后于下回合初再次触发 40% 回声伤害', 'positive'),
      makeAffix('afx_glass_harmonic', '脆鸣', '护盾被击破时立刻额外获得 2 层虚弱', 'tradeoff'),
    ],
  },
  {
    instanceId: 'foe_02',
    speciesId: 'corrode_rust',
    name: '锈蚀兽',
    clan: 'corrode',
    element: 'metal',
    side: 'foe',
    row: 'back',
    isActive: false,
    isBoss: false,
    hp: 64,
    maxHp: 88,
    shield: 12,
    weakness: 0,
    hostility: 10,
    charge: 1,
    maxCharge: 4,
    spd: 11,
    affixes: [
      makeAffix('afx_rust_edge', '剥铜刃', '基础击无视目标 30% 护盾', 'positive'),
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
    label: '苔蚀兽击破了檐鸣兽的护盾',
  },
  {
    id: 'evt_preview_02',
    kind: 'weakness_add',
    sourceId: 'party_01',
    targetId: 'foe_01',
    value: 2,
    effectiveness: null,
    label: '潮蚀甲生效：檐鸣兽叠加至 2 层虚弱',
  },
  {
    id: 'evt_preview_03',
    kind: 'hit',
    sourceId: 'foe_02',
    targetId: 'party_01',
    value: 14,
    effectiveness: 'advantage',
    label: '锈蚀兽金行克制击中苔蚀兽（护盾吸收 14）',
  },
];

const PREVIEW_BATTLE: BattleView = {
  turn: 4,
  allies: PREVIEW_PARTY,
  foes: PREVIEW_BATTLE_FOES,
  selectedTargetName: '檐鸣兽',
  selectedTargetRow: 'front',
  activeSkills: [
    {
      id: 'corrode_spore',
      name: '蚀苔吐雾',
      keyHint: 'J',
      skillIndex: 0,
      costTag: null,
      castable: true,
      description: '无耗、+1 充能：喷吐冷苔浊雾击打单体，施加 2 层「腐蚀」。',
      impactPreview: {
        targetSummary: '檐鸣兽（前锋）',
        matchupTag: '木受金克',
        matchupTone: 'disadvantage',
        effectSummary: '约 9 伤 · 蚀+2 · 充+1',
      },
    },
    {
      id: 'corrode_bloom',
      name: '腐渊溃爆',
      keyHint: 'K',
      skillIndex: 1,
      costTag: '蚀×2',
      castable: false,
      blockedReason: '需目标 2 层腐蚀',
      description: '引爆目标全部「腐蚀」造成木行爆发并叠加虚弱。',
      impactPreview: {
        targetSummary: '檐鸣兽（前锋）',
        matchupTag: '木受金克',
        matchupTone: 'disadvantage',
        effectSummary: '需目标 2 层腐蚀方可引爆',
      },
    },
    {
      id: 'uni_moss_dew',
      name: '冷苔润契',
      keyHint: 'L',
      skillIndex: 2,
      costTag: '冷2',
      cooldownRemaining: 0,
      castable: true,
      description: '零伤保契：压低目标 2 层「虚弱」、平息 10 点敌意并自愈 12 点气血。',
      impactPreview: {
        targetSummary: '檐鸣兽（前锋）',
        matchupTag: null,
        matchupTone: 'neutral',
        effectSummary: '零伤 · 虚弱+2 · 敌意-10 · 自愈+12',
      },
    },
  ],
  enemyIntents: [
    {
      actorUid: 'foe_01',
      targetRow: 'back',
      estimatedDamage: 14,
      kind: 'snipe',
      skillName: '檐铃惊夜',
      label: '袭后排[2] · 预计 14 伤',
      shortLabel: '▲ 袭后[2] 14伤',
    },
    {
      actorUid: 'foe_02',
      targetRow: 'front',
      estimatedDamage: 16,
      kind: 'attack',
      skillName: '锈牙裂甲',
      label: '破盾 · 预计 16 伤',
      shortLabel: '▶ 破盾 16伤',
    },
  ],
  turnOrder: [
    {
      instanceId: 'foe_01',
      speciesId: 'echo_eave',
      name: '檐鸣兽',
      side: 'foe',
      clan: 'echo',
      element: 'metal',
      isCurrent: false,
      spd: 16,
    },
    {
      instanceId: 'party_01',
      speciesId: 'corrode_moss',
      name: '苔蚀兽',
      side: 'ally',
      clan: 'corrode',
      element: 'wood',
      isCurrent: true,
      spd: 14,
    },
    {
      instanceId: 'foe_02',
      speciesId: 'corrode_rust',
      name: '锈蚀兽',
      side: 'foe',
      clan: 'corrode',
      element: 'metal',
      isCurrent: false,
      spd: 11,
    },
  ],
  binding: {
    targetInstanceId: 'foe_01',
    targetSpeciesId: 'echo_eave',
    targetName: '檐鸣兽',
    targetElement: 'metal',
    targetRow: 'front',
    targetHp: 46,
    targetMaxHp: 78,
    targetShield: 0,
    chancePct: 62,
    breakdown: {
      basePct: 50,
      weaknessBonusPct: 24,
      sameClanCount: 0,
      sameClanBonusPct: 0,
      hostilityPenaltyPct: 12,
    },
    bondConditionLabel: '需先击破其护盾',
    conditionMet: true,
    attemptsRemaining: 2,
    maxAttempts: 3,
    effectiveHostility: 24,
  },
  recentEvents: PREVIEW_BATTLE_EVENTS,
};

// Expose `livingFoeCount` on the frozen preview battle snapshot while keeping it non-enumerable
// so downstream test clones that spread `{ ...battle, foes: [singleFoe] }` derive the live count
// from their overridden `foes` array instead of inheriting a stale `2`.
Object.defineProperty(PREVIEW_BATTLE, 'livingFoeCount', {
  value: 2,
  enumerable: false,
  writable: false,
  configurable: false,
});

const PREVIEW_SETTLEMENT: SettlementView = {
  outcome: 'victory',
  floorReached: 5,
  maxFloor: 5,
  turnsElapsed: 42,
  newlyBoundSpecies: ['苔蚀兽', '磬鸣兽'],
  newlyBoundBeasts: [
    { speciesId: 'corrode_moss', name: '苔蚀兽', clan: 'corrode', element: 'wood' },
    { speciesId: 'echo_chime', name: '磬鸣兽', clan: 'echo', element: 'earth' },
  ],
  relicsCollected: 4,
  battlesWon: 9,
  pactsSucceeded: 3,
  pactsAttempted: 4,
  codexBoundCount: PREVIEW_CODEX.boundSpeciesCount,
  codexTotalSpecies: PREVIEW_CODEX.totalSpecies,
  nextRunBonusPct: PREVIEW_CODEX.globalBonusPct ?? 0,
  nextRunBonusLabel: `+${(PREVIEW_CODEX.globalBonusPct ?? 0).toFixed(1)}%`,
  nextTargetHint:
    PREVIEW_CODEX.nextTarget?.summary ?? '第 1–3 层可遇「锈蚀兽」（曾遭遇未结契，战中按 [P] 结契）',
};

const PREVIEW_AUDIO_MIXER: AudioMixerView = {
  masterVolume: 0.55,
  sfxVolume: 1,
  ambienceVolume: 1,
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
    audioMixer: PREVIEW_AUDIO_MIXER,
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
    audioMixer: PREVIEW_AUDIO_MIXER,
  },
  settlement: {
    phase: 'victory',
    seedLabel: '预览 · NYX-0218',
    dungeon: PREVIEW_DUNGEON_FLOOR_5,
    party: PREVIEW_PARTY,
    relics: PREVIEW_RELICS,
    codex: PREVIEW_CODEX,
    battle: null,
    settlement: PREVIEW_SETTLEMENT,
    audioMuted: false,
    audioMixer: PREVIEW_AUDIO_MIXER,
  },
  base_camp: {
    phase: 'explore',
    seedLabel: '预览 · 归灯据点',
    dungeon: PREVIEW_DUNGEON_FLOOR_2,
    party: PREVIEW_PARTY,
    relics: PREVIEW_RELICS,
    codex: PREVIEW_CODEX,
    battle: null,
    settlement: null,
    audioMuted: false,
    audioMixer: PREVIEW_AUDIO_MIXER,
  },
});

/**
 * Returns a strictly read-only, frozen `UiViewModelSource` operating in `preview` mode.
 */
export function createPreviewViewModelSource(
  scenario: PreviewScenario = 'dungeon',
): UiViewModelSource {
  const snapshot =
    typeof scenario === 'string' && Object.prototype.hasOwnProperty.call(PREVIEW_SNAPSHOTS, scenario)
      ? PREVIEW_SNAPSHOTS[scenario]
      : PREVIEW_SNAPSHOTS.dungeon;
  return Object.freeze({
    mode: 'preview' as const,
    getSnapshot(): UiViewModel {
      return snapshot;
    },
  });
}
