/**
 * Codex (兽谱) Modal Overlay for Nightcodex (夜谱).
 *
 * Strictly presentation-only:
 * - Consumes immutable `CodexView` snapshots; zero game logic, zero state mutation.
 * - Maintains purely visual UI filter & selection state (clan, element, status, selectedSpeciesId).
 * - Renders live procedural Canvas2D creatures (64px cards + 128px detail portrait) and
 *   1-bit-legible clan/element emblems.
 */

import { SPRITE_SIZES } from '../render/coords';
import { drawCreature } from '../render/creatures';
import { drawClanEmblem, drawElementEmblem } from '../render/emblems';
import {
  CLAN_LABELS,
  ELEMENT_LABELS,
  type ClanId,
  type ElementId,
} from '../render/palette';
import {
  detectOsReducedMotion,
  loadStoredMotionMode,
  resolveEffectiveMotionMode,
} from '../scenes/sceneHelpers';
import type { AffixView, CodexEntryView, CodexView } from './viewModel';

export interface CodexModalController {
  open(codex: CodexView): void;
  update(codex: CodexView): void;
  close(): void;
  isOpen(): boolean;
  destroy(): void;
}

type ClanFilter = 'all' | ClanId;
type ElementFilter = 'all' | ElementId;
type FloorFilter = 'all' | '1' | '2' | '3' | '4' | '5';
type StatusFilter = 'all' | 'bound' | 'unbound' | 'skipped';

const SKIP_STORAGE_KEY = 'nightcodex.codex_skip.v1';
const CODEX_SYNC_PORTRAIT_LIMIT = 20;
const CODEX_DEFERRED_PORTRAIT_BATCH_SIZE = 12;

const MAX_CODEX_ENTRIES = 256;
const MAX_ENTRY_SKILLS = 32;
const MAX_ENTRY_AFFIXES = 16;
const MAX_ENTRY_FLOORS = 16;
const MAX_SKIPPED_SPECIES = 256;
const MAX_CODEX_COUNT = 9999;
const MAX_BASE_STAT = 99999;
const MAX_CODEX_FLOOR = 99;

const SIG_FIELD = '\u001f';
const SIG_RECORD = '\u001e';
const SIG_GROUP = '\u001d';

const CLAN_TACTICAL_ROLES: Readonly<Record<ClanId, { readonly short: string; readonly full: string }>> = {
  corrode: { short: '侵蚀·削甲', full: '持续侵蚀损血并削弱护甲，适合拉长回合消耗' },
  seal: { short: '叠印·厚盾', full: '叠加刻印降低敌速并筑盾反制，适合稳健控场' },
  echo: { short: '蓄鸣·先手', full: '高速抢先手并积蓄回合末追加回响，适合节奏压制' },
  ember: { short: '燃血·爆发', full: '以气血或薪火换取凌厉重创，适合速决破阵' },
};

const WUXING_ADVANTAGE: Readonly<Record<ElementId, ElementId>> = {
  metal: 'wood',
  wood: 'earth',
  earth: 'water',
  water: 'fire',
  fire: 'metal',
};

const WUXING_WEAK_TO: Readonly<Record<ElementId, ElementId>> = {
  metal: 'fire',
  wood: 'metal',
  earth: 'wood',
  water: 'earth',
  fire: 'water',
};

function formatElementFilterTitle(element: ElementId): string {
  const selfLabel = ELEMENT_LABELS[element];
  const advLabel = ELEMENT_LABELS[WUXING_ADVANTAGE[element]];
  const weakLabel = ELEMENT_LABELS[WUXING_WEAK_TO[element]];
  return `${selfLabel}行：克${advLabel}（×1.35），惧${weakLabel}（×1.35）；仅显示${selfLabel}行夜兽`;
}

const FLOOR_FILTER_OPTIONS: readonly {
  readonly value: FloorFilter;
  readonly label: string;
  readonly title: string;
}[] = [
  { value: 'all', label: '全部', title: '不限栖息层数，显示第 1–5 层全部夜兽' },
  { value: '1', label: '1层', title: '仅显示栖息于第 1 层的夜兽（浅层初探，含常规与精锐遭遇）' },
  { value: '2', label: '2层', title: '仅显示栖息于第 2 层的夜兽（中浅层，常规、进阶与初现稀有目标并存）' },
  { value: '3', label: '3层', title: '仅显示栖息于第 3 层的夜兽（中段镇守层，含镇守首领与多族稀有目标）' },
  { value: '4', label: '4层', title: '仅显示栖息于第 4 层的夜兽（深层过渡，以进阶与稀有夜兽为主）' },
  { value: '5', label: '5层', title: '仅显示栖息于第 5 层的夜兽（深层终局，含终层镇守与高阶稀有目标）' },
];

const CLAN_FILTER_OPTIONS: readonly {
  readonly value: ClanFilter;
  readonly label: string;
  readonly title: string;
}[] = [
  { value: 'all', label: '全部', title: '不限族系，显示蚀渊、刻印、幽鸣、残薪全部四族夜兽' },
  {
    value: 'corrode',
    label: '蚀渊',
    title: '仅显示蚀渊族夜兽：叠「腐蚀」持续削减防御并回合末损血，可引爆蚀层转虚弱或重创，擅长消耗破甲',
  },
  {
    value: 'seal',
    label: '刻印',
    title: '仅显示刻印族夜兽：叠「印记」满 3 层起降速（至多 -4）并兼顾厚盾与封能，可裂印穿盾或化盾反制',
  },
  {
    value: 'echo',
    label: '幽鸣',
    title: '仅显示幽鸣族夜兽：高机动抢先手并蓄积「回声」于回合末或换阵追加余响，擅长越排袭扰与群爆控场',
  },
  {
    value: 'ember',
    label: '残薪',
    title: '仅显示残薪族夜兽：借已损气血与「薪火」层数累加增伤，以燃血强攻或燃尽薪火打出凌厉爆发',
  },
];

const ELEMENT_FILTER_OPTIONS: readonly {
  readonly value: ElementFilter;
  readonly label: string;
  readonly title: string;
}[] = [
  {
    value: 'all',
    label: '全部',
    title: '不限五行，显示金、木、水、火、土全部夜兽（克制增伤 ×1.35，逆克减伤 ×0.75）',
  },
  { value: 'metal', label: '金', title: formatElementFilterTitle('metal') },
  { value: 'wood', label: '木', title: formatElementFilterTitle('wood') },
  { value: 'water', label: '水', title: formatElementFilterTitle('water') },
  { value: 'fire', label: '火', title: formatElementFilterTitle('fire') },
  { value: 'earth', label: '土', title: formatElementFilterTitle('earth') },
];

const STATUS_FILTER_OPTIONS: readonly {
  readonly value: StatusFilter;
  readonly label: string;
  readonly title: string;
}[] = [
  {
    value: 'all',
    label: '全部',
    title: '显示全部收录状态的夜兽，按已结契、曾遭遇（仅遭遇）、未遭遇与已暂略分区展示',
  },
  {
    value: 'bound',
    label: '已结契',
    title: '仅显示已结契入谱的夜兽：每种永久生效下局全队开局气血/攻/防共鸣（满谱 +10%）',
  },
  {
    value: 'unbound',
    label: '待追寻',
    title: '仅显示尚未结契且未暂略的夜兽：分区列出仅遭遇（已知栖息层与招式，宜优先补契）与未遭遇（尚隐夜雾）',
  },
  {
    value: 'skipped',
    label: '已暂略',
    title: '仅显示已标记暂略的未结契夜兽：手动暂避自动追寻推荐，随时可在右侧详情恢复',
  },
];

const NON_WEAKNESS_DESC_SKILL_IDS: ReadonlySet<string> = new Set(['corrode_dissolve']);

const UNKNOWN_CLAN_META = { name: '未知族系', short: '未', motif: '' } as const;
const UNKNOWN_CLAN_ROLE = { short: '未知定位', full: '未知族系特性' } as const;

function isPlainRecord(value: unknown): boolean {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function getOwnProp(obj: unknown, key: string): unknown {
  if (obj === null || typeof obj !== 'object') {
    return undefined;
  }
  return Object.prototype.hasOwnProperty.call(obj, key)
    ? (obj as Record<string, unknown>)[key]
    : undefined;
}

function sanitizeControlChars(raw: string): string {
  return raw.replace(/[\u0000-\u001f\u007f]+/g, '');
}

function safeOwnTrimmedString(obj: unknown, key: string, fallback = ''): string {
  const raw = getOwnProp(obj, key);
  if (typeof raw !== 'string') {
    return fallback;
  }
  const cleaned = sanitizeControlChars(raw).trim();
  return cleaned.length > 0 ? cleaned : fallback;
}

function safeBoundedInt(
  value: unknown,
  min = 0,
  max = MAX_CODEX_COUNT,
  fallback = min,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  const rounded = Math.round(value);
  if (rounded < min) {
    return min;
  }
  if (rounded > max) {
    return max;
  }
  return rounded;
}

function resolveSafeClanId(clan: unknown): ClanId | null {
  return typeof clan === 'string' && Object.prototype.hasOwnProperty.call(CLAN_LABELS, clan)
    ? (clan as ClanId)
    : null;
}

function resolveSafeElementId(element: unknown): ElementId | null {
  return typeof element === 'string' && Object.prototype.hasOwnProperty.call(ELEMENT_LABELS, element)
    ? (element as ElementId)
    : null;
}

function resolveSafeRarity(rarity: unknown): 'common' | 'uncommon' | 'rare' | 'boss' | null {
  if (
    rarity === 'common' ||
    rarity === 'uncommon' ||
    rarity === 'rare' ||
    rarity === 'boss'
  ) {
    return rarity;
  }
  return null;
}

function resolveSafePolarity(polarity: unknown): AffixView['polarity'] | null {
  if (polarity === 'positive' || polarity === 'tradeoff' || polarity === 'cursed') {
    return polarity;
  }
  return null;
}

function getSafeClanMeta(clan: unknown): {
  readonly name: string;
  readonly short: string;
  readonly motif: string;
} {
  const safe = resolveSafeClanId(clan);
  return safe !== null ? CLAN_LABELS[safe] : UNKNOWN_CLAN_META;
}

function getSafeClanRole(clan: unknown): { readonly short: string; readonly full: string } {
  const safe = resolveSafeClanId(clan);
  return safe !== null ? CLAN_TACTICAL_ROLES[safe] : UNKNOWN_CLAN_ROLE;
}

function getSafeElementLabel(element: unknown): string {
  const safe = resolveSafeElementId(element);
  return safe !== null ? ELEMENT_LABELS[safe] : '未知';
}

function getSafePolarityLabel(polarity: unknown): string {
  const safe = resolveSafePolarity(polarity);
  return safe !== null ? POLARITY_LABELS[safe] : '词条';
}

interface SafeCodexSkill {
  readonly id: string;
  readonly name: string;
  readonly trigger: 'active' | 'passive' | '';
  readonly costTag: string;
  readonly rowTarget: 'front' | 'back' | '';
  readonly description: string;
}

interface SafeCodexAffix {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly polarity: AffixView['polarity'] | null;
}

interface SafeCodexBaseStats {
  readonly maxHp: number;
  readonly atk: number;
  readonly def: number;
  readonly spd: number;
}

function getSafeEntrySpeciesId(entry: unknown): string {
  return safeOwnTrimmedString(entry, 'speciesId');
}

function getSafeEntryDiscovered(entry: unknown): boolean {
  return getOwnProp(entry, 'discovered') === true;
}

function getSafeEntryBoundCount(entry: unknown): number {
  return safeBoundedInt(getOwnProp(entry, 'boundCount'), 0, MAX_CODEX_COUNT);
}

function getSafeEntryMinFloor(entry: unknown): number | null {
  const raw = getOwnProp(entry, 'minFloor');
  if (
    typeof raw === 'number' &&
    Number.isInteger(raw) &&
    raw >= 1 &&
    raw <= MAX_CODEX_FLOOR
  ) {
    return raw;
  }
  return null;
}

function getSafeEntryFloors(entry: CodexEntryView): readonly number[] {
  const rawFloors = getOwnProp(entry, 'floors');
  if (!Array.isArray(rawFloors) || rawFloors.length === 0) {
    return [];
  }
  const result: number[] = [];
  const limit = Math.min(rawFloors.length, MAX_ENTRY_FLOORS);
  for (let i = 0; i < limit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(rawFloors, i)) {
      continue;
    }
    const f: unknown = rawFloors[i];
    if (typeof f === 'number' && Number.isInteger(f) && f >= 1 && f <= MAX_CODEX_FLOOR) {
      result.push(f);
    }
  }
  return result;
}

function getSafeEntrySkills(entry: CodexEntryView): readonly SafeCodexSkill[] {
  const rawSkills = getOwnProp(entry, 'skills');
  if (!Array.isArray(rawSkills) || rawSkills.length === 0) {
    return [];
  }
  const result: SafeCodexSkill[] = [];
  const limit = Math.min(rawSkills.length, MAX_ENTRY_SKILLS);
  for (let i = 0; i < limit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(rawSkills, i)) {
      continue;
    }
    const sk: unknown = rawSkills[i];
    if (!isPlainRecord(sk)) {
      continue;
    }
    const name = safeOwnTrimmedString(sk, 'name');
    const description = safeOwnTrimmedString(sk, 'description');
    if (name.length === 0 && description.length === 0) {
      continue;
    }
    const rawTrigger = getOwnProp(sk, 'trigger');
    const trigger: 'active' | 'passive' | '' =
      rawTrigger === 'active' || rawTrigger === 'passive' ? rawTrigger : '';
    const rawRowTarget = getOwnProp(sk, 'rowTarget');
    const rowTarget: 'front' | 'back' | '' =
      rawRowTarget === 'front' || rawRowTarget === 'back' ? rawRowTarget : '';
    result.push({
      id: safeOwnTrimmedString(sk, 'id'),
      name,
      trigger,
      costTag: safeOwnTrimmedString(sk, 'costTag'),
      rowTarget,
      description,
    });
  }
  return result;
}

function getSafeEntryAffixes(entry: CodexEntryView): readonly SafeCodexAffix[] {
  const rawAffixes = getOwnProp(entry, 'signatureAffixes');
  if (!Array.isArray(rawAffixes) || rawAffixes.length === 0) {
    return [];
  }
  const result: SafeCodexAffix[] = [];
  const limit = Math.min(rawAffixes.length, MAX_ENTRY_AFFIXES);
  for (let i = 0; i < limit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(rawAffixes, i)) {
      continue;
    }
    const affix: unknown = rawAffixes[i];
    if (!isPlainRecord(affix)) {
      continue;
    }
    const name = safeOwnTrimmedString(affix, 'name');
    const summary = safeOwnTrimmedString(affix, 'summary');
    if (name.length === 0 && summary.length === 0) {
      continue;
    }
    result.push({
      id: safeOwnTrimmedString(affix, 'id'),
      name,
      summary,
      polarity: resolveSafePolarity(getOwnProp(affix, 'polarity')),
    });
  }
  return result;
}

function getSafeEntryBaseStats(entry: CodexEntryView): SafeCodexBaseStats | null {
  const raw = getOwnProp(entry, 'baseStats');
  if (!isPlainRecord(raw)) {
    return null;
  }
  return {
    maxHp: safeBoundedInt(getOwnProp(raw, 'maxHp'), 1, MAX_BASE_STAT),
    atk: safeBoundedInt(getOwnProp(raw, 'atk'), 1, MAX_BASE_STAT),
    def: safeBoundedInt(getOwnProp(raw, 'def'), 0, MAX_BASE_STAT),
    spd: safeBoundedInt(getOwnProp(raw, 'spd'), 1, MAX_BASE_STAT),
  };
}

function getSafeCodexEntries(codex: CodexView | null | undefined): readonly CodexEntryView[] {
  if (!isPlainRecord(codex)) {
    return [];
  }
  const rawEntries = getOwnProp(codex, 'entries');
  if (!Array.isArray(rawEntries)) {
    return [];
  }
  const result: CodexEntryView[] = [];
  const indexBySpeciesId = new Map<string, number>();
  const limit = Math.min(rawEntries.length, MAX_CODEX_ENTRIES);
  for (let i = 0; i < limit; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(rawEntries, i)) {
      continue;
    }
    const item: unknown = rawEntries[i];
    if (!isPlainRecord(item)) {
      continue;
    }
    const speciesId = getSafeEntrySpeciesId(item);
    if (speciesId.length === 0) {
      continue;
    }
    const entry = item as unknown as CodexEntryView;
    const existingIdx = indexBySpeciesId.get(speciesId);
    if (existingIdx === undefined) {
      indexBySpeciesId.set(speciesId, result.length);
      result.push(entry);
    } else {
      const existing = result[existingIdx]!;
      const existingBound = getSafeEntryBoundCount(existing);
      const nextBound = getSafeEntryBoundCount(entry);
      const existingDiscovered = getSafeEntryDiscovered(existing);
      const nextDiscovered = getSafeEntryDiscovered(entry);
      if (
        nextBound > existingBound ||
        (nextBound === existingBound && !existingDiscovered && nextDiscovered)
      ) {
        result[existingIdx] = entry;
      }
    }
  }
  return result;
}

function entryHasWeaknessSkill(entry: CodexEntryView): boolean {
  const revealed = getSafeEntryDiscovered(entry) || getSafeEntryBoundCount(entry) > 0;
  if (!revealed) {
    return false;
  }
  const skills = getSafeEntrySkills(entry);
  for (let i = 0; i < skills.length; i += 1) {
    const sk = skills[i]!;
    if (sk.trigger !== 'active') {
      continue;
    }
    if (NON_WEAKNESS_DESC_SKILL_IDS.has(sk.id)) {
      continue;
    }
    if (sk.id === 'probe_weakness' || sk.description.includes('虚弱')) {
      return true;
    }
  }
  return false;
}

function extractRevealedPlaystyleTip(entry: CodexEntryView): string {
  const explicit = safeOwnTrimmedString(entry, 'playstyleTip');
  if (explicit.length > 0) {
    return explicit;
  }
  let cleanLore = safeOwnTrimmedString(entry, 'lore');
  if (cleanLore.length === 0) {
    return '';
  }
  const weakStart = cleanLore.lastIndexOf('（弱点：');
  if (weakStart >= 0 && cleanLore.endsWith('）')) {
    cleanLore = cleanLore.slice(0, weakStart).trim();
  }
  const playIdx = cleanLore.indexOf('【玩法说明】');
  if (playIdx >= 0) {
    return cleanLore.slice(playIdx + '【玩法说明】'.length).trim();
  }
  return '';
}

function entryMatchesSearchQuery(entry: CodexEntryView, normalizedQuery: string): boolean {
  if (normalizedQuery.length === 0) {
    return true;
  }
  const revealed = getSafeEntryDiscovered(entry) || getSafeEntryBoundCount(entry) > 0;
  const clanName = getSafeClanMeta(getOwnProp(entry, 'clan')).name;
  const elementLabel = `${getSafeElementLabel(getOwnProp(entry, 'element'))}行`;
  const habitat = safeOwnTrimmedString(entry, 'habitatLabel');
  const compactQuery = normalizedQuery.replace(/\s+/g, '');

  const matchesText = (raw: string | undefined): boolean => {
    if (typeof raw !== 'string' || raw.length === 0) {
      return false;
    }
    return raw.toLowerCase().includes(normalizedQuery);
  };

  if (
    matchesText(clanName) ||
    matchesText(elementLabel) ||
    matchesText(habitat) ||
    (habitat.length > 0 &&
      compactQuery.length > 0 &&
      habitat.toLowerCase().replace(/\s+/g, '').includes(compactQuery))
  ) {
    return true;
  }

  if (!revealed) {
    return '未知之兽'.includes(normalizedQuery);
  }

  if (
    matchesText(safeOwnTrimmedString(entry, 'name', '夜兽')) ||
    matchesText(extractRevealedPlaystyleTip(entry))
  ) {
    return true;
  }

  const skills = getSafeEntrySkills(entry);
  for (let i = 0; i < skills.length; i += 1) {
    const sk = skills[i]!;
    if (matchesText(sk.name) || matchesText(sk.description)) {
      return true;
    }
  }

  return false;
}

function loadSkippedSpecies(): Set<string> {
  const result = new Set<string>();
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return result;
    }
    const raw = window.localStorage.getItem(SKIP_STORAGE_KEY);
    if (!raw) return result;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return result;
    const limit = Math.min(parsed.length, MAX_SKIPPED_SPECIES);
    for (let i = 0; i < limit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(parsed, i)) {
        continue;
      }
      const item: unknown = parsed[i];
      if (typeof item === 'string') {
        const cleaned = sanitizeControlChars(item).trim();
        if (cleaned.length > 0) {
          result.add(cleaned);
        }
      }
    }
    return result;
  } catch {
    return result;
  }
}

function saveSkippedSpecies(ids: ReadonlySet<string>): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    window.localStorage.setItem(
      SKIP_STORAGE_KEY,
      JSON.stringify(Array.from(ids).slice(0, MAX_SKIPPED_SPECIES)),
    );
  } catch {
    // Ignore storage quota/privacy mode failures; skip markers still work for current session
  }
}

function entryMatchesFloor(entry: CodexEntryView, floorNum: number): boolean {
  const safeFloors = getSafeEntryFloors(entry);
  if (safeFloors.length > 0) {
    return safeFloors.includes(floorNum);
  }
  const habitat = safeOwnTrimmedString(entry, 'habitatLabel');
  const bodyMatch = /第\s*([^层]{1,64}?)\s*层/.exec(habitat);
  if (bodyMatch && bodyMatch[1]) {
    const segments = bodyMatch[1]
      .split(/[、,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
    let parsedAny = false;
    const segLimit = Math.min(segments.length, MAX_ENTRY_FLOORS);
    for (let i = 0; i < segLimit; i += 1) {
      const seg = segments[i]!;
      const rangeMatch = /^(\d+)\s*[–\-~]\s*(\d+)$/.exec(seg);
      if (rangeMatch) {
        const lo = Number.parseInt(rangeMatch[1] ?? '0', 10);
        const hi = Number.parseInt(rangeMatch[2] ?? '0', 10);
        if (
          Number.isInteger(lo) &&
          Number.isInteger(hi) &&
          lo >= 1 &&
          lo <= MAX_CODEX_FLOOR &&
          hi >= 1 &&
          hi <= MAX_CODEX_FLOOR
        ) {
          parsedAny = true;
          if (floorNum >= lo && floorNum <= hi) {
            return true;
          }
        }
        continue;
      }
      const singleMatch = /^(\d+)$/.exec(seg);
      if (singleMatch) {
        const f = Number.parseInt(singleMatch[1] ?? '0', 10);
        if (Number.isInteger(f) && f >= 1 && f <= MAX_CODEX_FLOOR) {
          parsedAny = true;
          if (floorNum === f) {
            return true;
          }
        }
      }
    }
    if (parsedAny) {
      return false;
    }
  }
  const safeMinFloor = getSafeEntryMinFloor(entry);
  return safeMinFloor !== null && safeMinFloor === floorNum;
}

function formatCompactCardFloorLabel(habitatLabel: unknown): string {
  const trimmed =
    typeof habitatLabel === 'string' ? sanitizeControlChars(habitatLabel).trim() : '';
  if (trimmed.length === 0) {
    return '';
  }
  const match = /^第\s*(.+?)\s*层(?:·.*)?$/.exec(trimmed);
  if (match && match[1]) {
    return `${match[1].replace(/\s+/g, '')}层`;
  }
  return trimmed.replace(/^第\s*/, '').replace(/\s+/g, '').replace(/·镇守$/, '');
}

const POLARITY_LABELS: Readonly<Record<AffixView['polarity'], string>> = {
  positive: '▲ 增益',
  tradeoff: '◆ 权衡',
  cursed: '▼ 异变',
};

function splitClassNames(className: unknown): string[] {
  if (typeof className !== 'string' || className.length === 0) {
    return [];
  }
  return className.split(/\s+/).filter((token) => token.length > 0);
}

function safeHasClass(el: Element | null | undefined, token: string): boolean {
  if (!el || !token) {
    return false;
  }
  if (el.classList && typeof el.classList.contains === 'function') {
    return el.classList.contains(token);
  }
  return splitClassNames((el as { readonly className?: unknown }).className).includes(token);
}

function safeAddClass(el: Element | null | undefined, token: string): void {
  if (!el || !token) {
    return;
  }
  if (el.classList && typeof el.classList.add === 'function') {
    el.classList.add(token);
    return;
  }
  const tokens = splitClassNames((el as { readonly className?: unknown }).className);
  if (!tokens.includes(token)) {
    tokens.push(token);
    (el as { className: string }).className = tokens.join(' ');
  }
}

function safeRemoveClass(el: Element | null | undefined, token: string): void {
  if (!el || !token) {
    return;
  }
  if (el.classList && typeof el.classList.remove === 'function') {
    el.classList.remove(token);
    return;
  }
  const tokens = splitClassNames((el as { readonly className?: unknown }).className);
  const idx = tokens.indexOf(token);
  if (idx >= 0) {
    tokens.splice(idx, 1);
    (el as { className: string }).className = tokens.join(' ');
  }
}

function safeToggleClass(el: Element | null | undefined, token: string, force?: boolean): void {
  if (!el || !token) {
    return;
  }
  if (el.classList && typeof el.classList.toggle === 'function') {
    if (force === undefined) {
      el.classList.toggle(token);
    } else {
      el.classList.toggle(token, force);
    }
    return;
  }
  const has = safeHasClass(el, token);
  const want = force === undefined ? !has : force;
  if (want) {
    safeAddClass(el, token);
  } else {
    safeRemoveClass(el, token);
  }
}

function safeSetAttr(el: Element | null | undefined, name: string, value: string): void {
  if (el && typeof el.setAttribute === 'function') {
    el.setAttribute(name, value);
  }
}

function safeRemoveAttr(el: Element | null | undefined, name: string): void {
  if (el && typeof el.removeAttribute === 'function') {
    el.removeAttribute(name);
  }
}

function safeClearChildren(el: HTMLElement): void {
  if (typeof el.replaceChildren === 'function') {
    el.replaceChildren();
    return;
  }
  el.textContent = '';
  if (el.children && typeof el.removeChild === 'function') {
    while (el.children.length > 0) {
      const prevLen = el.children.length;
      const child = el.children[prevLen - 1];
      if (!child) break;
      el.removeChild(child);
      if (el.children.length >= prevLen) break;
    }
  }
}

function isDomNode(value: unknown): value is Node {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  if (typeof Node === 'function') {
    return value instanceof Node;
  }
  return true;
}

function isDomElement(value: unknown): value is Element {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  if (typeof Element === 'function') {
    return value instanceof Element;
  }
  return typeof (value as { readonly closest?: unknown }).closest === 'function';
}

function isHtmlElement(value: unknown): value is HTMLElement {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  if (typeof HTMLElement === 'function') {
    return value instanceof HTMLElement;
  }
  return typeof (value as { readonly tagName?: unknown }).tagName === 'string';
}

function isHtmlButtonElement(value: unknown): value is HTMLButtonElement {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  if (typeof HTMLButtonElement === 'function') {
    return value instanceof HTMLButtonElement;
  }
  const tag = (value as { readonly tagName?: unknown }).tagName;
  return typeof tag === 'string' && tag.toUpperCase() === 'BUTTON';
}

function safeContains(parent: Node | null | undefined, target: unknown): boolean {
  if (!parent || !isDomNode(target) || typeof parent.contains !== 'function') {
    return false;
  }
  return parent.contains(target);
}

function resolveTargetButton(
  target: EventTarget | null,
  selector: string,
  datasetKey: string,
): HTMLButtonElement | null {
  if (isDomElement(target) && typeof target.closest === 'function') {
    const matched = target.closest(selector);
    return isHtmlButtonElement(matched) ? matched : null;
  }
  if (isHtmlButtonElement(target)) {
    const ds = target.dataset as Record<string, string | undefined> | undefined;
    if (ds && Object.prototype.hasOwnProperty.call(ds, datasetKey) && ds[datasetKey] !== undefined) {
      return target;
    }
  }
  return null;
}

function createEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) {
    el.className = className;
  }
  if (text !== undefined) {
    el.textContent = text;
  }
  return el;
}

function getHiDpiRatio(): number {
  const raw = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
  if (!Number.isFinite(raw) || raw <= 0) {
    return 1;
  }
  return Math.min(raw, 2);
}

function prepareCanvas(
  canvas: HTMLCanvasElement,
  cssSize: number,
): CanvasRenderingContext2D | null {
  const dpr = getHiDpiRatio();
  const target = Math.max(1, Math.round(cssSize * dpr));

  if (canvas.width !== target) {
    canvas.width = target;
  }
  if (canvas.height !== target) {
    canvas.height = target;
  }
  if (canvas.style) {
    canvas.style.width = `${cssSize}px`;
    canvas.style.height = `${cssSize}px`;
  }

  const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
  if (!ctx) {
    return null;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssSize, cssSize);
  return ctx;
}

function clampPct(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(100, value));
}

function resolveSafeNextTarget(raw: unknown): {
  readonly speciesId: string;
  readonly floorLabel: string;
  readonly summary: string;
} | null {
  if (!isPlainRecord(raw)) {
    return null;
  }
  const speciesId = safeOwnTrimmedString(raw, 'speciesId');
  const floorLabel = safeOwnTrimmedString(raw, 'floorLabel');
  const summary = safeOwnTrimmedString(raw, 'summary');
  if (speciesId.length === 0 || floorLabel.length === 0 || summary.length === 0) {
    return null;
  }
  return { speciesId, floorLabel, summary };
}

let nextCodexInstanceId = 1;

function getFocusableElements(root: HTMLElement): HTMLElement[] {
  if (typeof root.querySelectorAll !== 'function') {
    return [];
  }
  const nodes = root.querySelectorAll<HTMLElement>(
    'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
  );
  const result: HTMLElement[] = [];
  for (const el of nodes) {
    const hasRects =
      typeof el.getClientRects === 'function' ? el.getClientRects().length > 0 : true;
    if (!el.hidden && hasRects) {
      result.push(el);
    }
  }
  return result;
}

function rarityLabel(rarity: 'common' | 'uncommon' | 'rare' | 'boss' | null): string | null {
  if (rarity === 'boss') {
    return '首领';
  }
  if (rarity === 'rare') {
    return '稀有';
  }
  return null;
}

function drawEntryCreature(
  canvas: HTMLCanvasElement,
  entry: CodexEntryView,
  size: number,
): void {
  const ctx = prepareCanvas(canvas, size);
  if (!ctx) {
    return;
  }
  const revealed = getSafeEntryDiscovered(entry) || getSafeEntryBoundCount(entry) > 0;
  const safeAffixIds: readonly string[] = revealed
    ? getSafeEntryAffixes(entry)
        .map((a) => a.id)
        .filter((id) => id.length > 0)
    : [];
  drawCreature(
    ctx,
    {
      speciesId: getSafeEntrySpeciesId(entry),
      clan: resolveSafeClanId(getOwnProp(entry, 'clan')) ?? 'corrode',
      element: resolveSafeElementId(getOwnProp(entry, 'element')) ?? 'metal',
      affixes: safeAffixIds,
      isBoss: resolveSafeRarity(getOwnProp(entry, 'rarity')) === 'boss',
      undiscovered: !revealed,
      facing: 'right',
    },
    size / 2,
    size / 2,
    size,
    0,
  );
}

export interface CodexModalOptions {
  readonly onUiSound?: (variant: 'focus' | 'confirm') => void;
  /** Whether skip-list changes persist to `localStorage` (false in preview/isolated sessions). */
  readonly persistSkipState?: boolean;
}

/**
 * Mounts the Codex (兽谱) modal overlay into `container` (initially closed).
 */
export function mountCodexModal(
  container: HTMLElement,
  onClose?: () => void,
  options?: CodexModalOptions,
): CodexModalController {
  const persistSkipState = options?.persistSkipState !== false;
  let destroyed = false;
  let openState = false;
  let currentCodex: CodexView | null = null;
  let lastCodexSignature = '';
  let clanFilter: ClanFilter = 'all';
  let elementFilter: ElementFilter = 'all';
  let floorFilter: FloorFilter = 'all';
  let statusFilter: StatusFilter = 'all';
  let weaknessOnly = false;
  let searchQuery = '';
  let selectedSpeciesId: string | null = null;
  let previouslyFocused: HTMLElement | null = null;
  let undiscoveredCollapsed = false;
  let renderedCardButtons: HTMLButtonElement[] = [];
  interface CachedCardGeometry {
    readonly card: HTMLButtonElement;
    readonly cx: number;
    readonly cy: number;
    readonly height: number;
  }
  let cachedCardGeometry: CachedCardGeometry[] | null = null;
  let cachedCardGeometrySource: readonly HTMLButtonElement[] | null = null;
  let detailCanvases: HTMLCanvasElement[] = [];

  function invalidateCardGeometryCache(): void {
    cachedCardGeometry = null;
    cachedCardGeometrySource = null;
  }
  interface CachedCodexCard {
    readonly speciesId: string;
    readonly key: string;
    readonly button: HTMLButtonElement;
    readonly portraitCanvas: HTMLCanvasElement;
    readonly clanCanvas: HTMLCanvasElement;
    readonly elCanvas: HTMLCanvasElement;
    readonly canvases: readonly HTMLCanvasElement[];
    entry: CodexEntryView;
    revealed: boolean;
    portraitDrawn: boolean;
  }
  const cardCacheBySpecies = new Map<string, CachedCodexCard>();
  let portraitBatchRafId: number | null = null;
  let pendingPortraitQueue: CachedCodexCard[] = [];
  let pendingPortraitCursor = 0;
  const skippedSpeciesIds = persistSkipState ? loadSkippedSpecies() : new Set<string>();

  function releaseCanvases(canvases: readonly HTMLCanvasElement[]): void {
    for (const canvas of canvases) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  function canDeferCardPortraits(): boolean {
    return (
      typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
    );
  }

  function cancelPortraitBatchRaf(): void {
    if (portraitBatchRafId !== null) {
      if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(portraitBatchRafId);
      }
      portraitBatchRafId = null;
    }
    pendingPortraitQueue.length = 0;
    pendingPortraitCursor = 0;
  }

  function paintCachedCardCanvases(cached: CachedCodexCard): void {
    cached.portraitDrawn = true;
    drawEntryCreature(cached.portraitCanvas, cached.entry, SPRITE_SIZES.card);
    const safeClan = resolveSafeClanId(getOwnProp(cached.entry, 'clan'));
    const clanCtx = prepareCanvas(cached.clanCanvas, SPRITE_SIZES.emblemSmall);
    if (clanCtx && safeClan !== null) {
      drawClanEmblem(
        clanCtx,
        safeClan,
        SPRITE_SIZES.emblemSmall / 2,
        SPRITE_SIZES.emblemSmall / 2,
        SPRITE_SIZES.emblemSmall,
        { monochrome: !cached.revealed },
      );
    }
    const safeElement = resolveSafeElementId(getOwnProp(cached.entry, 'element'));
    const elCtx = prepareCanvas(cached.elCanvas, SPRITE_SIZES.emblemSmall);
    if (elCtx && safeElement !== null) {
      drawElementEmblem(
        elCtx,
        safeElement,
        SPRITE_SIZES.emblemSmall / 2,
        SPRITE_SIZES.emblemSmall / 2,
        SPRITE_SIZES.emblemSmall,
        { monochrome: !cached.revealed },
      );
    }
  }

  function flushNextPortraitBatch(): void {
    portraitBatchRafId = null;
    if (destroyed || !openState) {
      pendingPortraitQueue.length = 0;
      pendingPortraitCursor = 0;
      return;
    }
    let drawnInBatch = 0;
    while (
      pendingPortraitCursor < pendingPortraitQueue.length &&
      drawnInBatch < CODEX_DEFERRED_PORTRAIT_BATCH_SIZE
    ) {
      const item = pendingPortraitQueue[pendingPortraitCursor]!;
      pendingPortraitCursor += 1;
      if (item.portraitDrawn || cardCacheBySpecies.get(item.speciesId) !== item) {
        continue;
      }
      paintCachedCardCanvases(item);
      drawnInBatch += 1;
    }
    if (pendingPortraitCursor < pendingPortraitQueue.length) {
      schedulePortraitBatch();
    } else {
      pendingPortraitQueue.length = 0;
      pendingPortraitCursor = 0;
    }
  }

  function schedulePortraitBatch(): void {
    if (
      destroyed ||
      !openState ||
      portraitBatchRafId !== null ||
      pendingPortraitCursor >= pendingPortraitQueue.length
    ) {
      return;
    }
    if (!canDeferCardPortraits()) {
      while (pendingPortraitCursor < pendingPortraitQueue.length) {
        const item = pendingPortraitQueue[pendingPortraitCursor]!;
        pendingPortraitCursor += 1;
        if (!item.portraitDrawn && cardCacheBySpecies.get(item.speciesId) === item) {
          paintCachedCardCanvases(item);
        }
      }
      pendingPortraitQueue.length = 0;
      pendingPortraitCursor = 0;
      return;
    }
    let completedSync = false;
    const id = window.requestAnimationFrame(() => {
      completedSync = true;
      flushNextPortraitBatch();
    });
    if (!completedSync) {
      portraitBatchRafId = id;
    }
  }

  function resumePendingRenderedPortraits(): void {
    cancelPortraitBatchRaf();
    if (destroyed || !openState || renderedCardButtons.length === 0) {
      return;
    }
    const deferAllowed = canDeferCardPortraits();
    for (let i = 0; i < renderedCardButtons.length; i += 1) {
      const spId = renderedCardButtons[i]?.dataset.speciesId;
      if (!spId) {
        continue;
      }
      const cached = cardCacheBySpecies.get(spId);
      if (!cached || cached.portraitDrawn) {
        continue;
      }
      if (!deferAllowed || i < CODEX_SYNC_PORTRAIT_LIMIT || spId === selectedSpeciesId) {
        paintCachedCardCanvases(cached);
      } else {
        pendingPortraitQueue.push(cached);
      }
    }
    if (pendingPortraitQueue.length > 0) {
      schedulePortraitBatch();
    }
  }

  // =========================================================================
  // Modal Skeleton
  // =========================================================================
  const backdrop = createEl('div', 'nc-codex-backdrop');
  backdrop.hidden = true;

  const titleId = `nc-codex-title-${nextCodexInstanceId++}`;

  const modal = createEl('div', 'nc-codex-modal');
  safeSetAttr(modal, 'role', 'dialog');
  safeSetAttr(modal, 'aria-modal', 'true');
  safeSetAttr(modal, 'aria-labelledby', titleId);
  modal.tabIndex = -1;

  // Header
  const header = createEl('header', 'nc-codex-header');

  const titleGroup = createEl('div', 'nc-codex-title-group');
  const titleEl = createEl('h2', 'nc-codex-title', '夜谱 · 兽谱');
  titleEl.id = titleId;

  const countsWrap = createEl('div', 'nc-codex-counts nc-num');
  const boundCountSpan = createEl('span', undefined, '已结契 ');
  const boundCountStrong = createEl('strong', undefined, '0/0');
  boundCountSpan.appendChild(boundCountStrong);

  const missingSpan = createEl('span', undefined, '尚缺 ');
  const missingStrong = createEl('strong', 'nc-codex-missing-num', '0');
  missingSpan.appendChild(missingStrong);

  const discoveredSpan = createEl('span', undefined, '曾遭遇 ');
  const discoveredStrong = createEl('strong', undefined, '0');
  discoveredSpan.appendChild(discoveredStrong);

  countsWrap.appendChild(boundCountSpan);
  countsWrap.appendChild(missingSpan);
  countsWrap.appendChild(discoveredSpan);

  titleGroup.appendChild(titleEl);
  titleGroup.appendChild(countsWrap);

  const progressWrap = createEl('div', 'nc-codex-progress-wrap');
  const progressInfo = createEl('div', 'nc-codex-progress-info');
  const bonusEl = createEl('div', 'nc-codex-bonus', '');
  const progressTrack = createEl('div', 'nc-codex-progress-track');
  safeSetAttr(progressTrack, 'role', 'progressbar');
  safeSetAttr(progressTrack, 'aria-valuemin', '0');
  safeSetAttr(progressTrack, 'aria-valuemax', '100');
  safeSetAttr(progressTrack, 'aria-valuenow', '0');
  const progressFill = createEl('div', 'nc-codex-progress-fill');
  if (progressFill.style) {
    progressFill.style.transform = 'scaleX(0)';
  }
  progressTrack.appendChild(progressFill);

  progressInfo.appendChild(bonusEl);
  progressInfo.appendChild(progressTrack);

  const progressPctEl = createEl('span', 'nc-num', '0%');
  if (progressPctEl.style) {
    progressPctEl.style.fontWeight = '700';
    progressPctEl.style.color = 'var(--nc-amber-bright)';
  }
  progressWrap.appendChild(progressInfo);
  progressWrap.appendChild(progressPctEl);

  const closeBtn = createEl('button', 'nc-btn', '× 关闭');
  closeBtn.type = 'button';
  safeSetAttr(closeBtn, 'aria-label', '关闭兽谱');
  closeBtn.title = '关闭兽谱并返回（按 [C] 或 [Esc]）';

  header.appendChild(titleGroup);
  header.appendChild(progressWrap);
  header.appendChild(closeBtn);
  modal.appendChild(header);

  // Actionable Guide Bar: immediately answers "what's next and which floor?"
  const guideBar = createEl('div', 'nc-codex-guide-bar');
  const guideText = createEl('span', 'nc-codex-guide-text', '');
  const guideActions = createEl('div', 'nc-codex-guide-actions');
  const guideLocateBtn = createEl('button', 'nc-btn nc-codex-guide-btn nc-btn--amber', '定位下一只 →');
  guideLocateBtn.type = 'button';
  guideLocateBtn.title =
    '一键跳转到下一只推荐追寻的未结契夜兽（优先展示曾遭遇过的浅层目标，并自动重置阻挡筛选）';
  const guideMissingBtn = createEl('button', 'nc-btn nc-codex-guide-btn', '只看尚缺');
  guideMissingBtn.type = 'button';
  safeSetAttr(guideMissingBtn, 'aria-pressed', 'false');
  guideMissingBtn.title =
    '一键切换仅显示尚未永久结契入谱的待追寻夜兽（不含已暂略项），便于规划补契目标；再次点击恢复显示全部';
  guideActions.appendChild(guideLocateBtn);
  guideActions.appendChild(guideMissingBtn);
  guideBar.appendChild(guideText);
  guideBar.appendChild(guideActions);
  modal.appendChild(guideBar);

  // Filter Bar
  const filterBar = createEl('nav', 'nc-codex-filters');
  safeSetAttr(filterBar, 'aria-label', '兽谱筛选');

  const clanChipButtons: HTMLButtonElement[] = [];
  const elementChipButtons: HTMLButtonElement[] = [];
  const floorChipButtons: HTMLButtonElement[] = [];
  const statusChipButtons: HTMLButtonElement[] = [];

  function buildFilterGroup<T extends string>(
    groupLabel: string,
    options: readonly { readonly value: T; readonly label: string; readonly title: string }[],
    kind: 'clan' | 'element' | 'floor' | 'status',
    targetList: HTMLButtonElement[],
  ): HTMLDivElement {
    const group = createEl('div', 'nc-filter-group');
    safeSetAttr(group, 'role', 'group');
    safeSetAttr(group, 'aria-label', `${groupLabel}筛选`);
    const labelEl = createEl('span', 'nc-filter-label', `${groupLabel}：`);
    group.appendChild(labelEl);

    for (const opt of options) {
      const btn = createEl('button', 'nc-filter-chip', opt.label);
      btn.type = 'button';
      btn.title = opt.title;
      btn.dataset.filterKind = kind;
      btn.dataset.filterValue = opt.value;
      safeSetAttr(btn, 'aria-pressed', String(opt.value === 'all'));
      if (opt.value === 'all') {
        safeAddClass(btn, 'nc-filter-chip--active');
      }
      targetList.push(btn);
      group.appendChild(btn);
    }
    return group;
  }

  filterBar.appendChild(buildFilterGroup('层数', FLOOR_FILTER_OPTIONS, 'floor', floorChipButtons));
  filterBar.appendChild(buildFilterGroup('族系', CLAN_FILTER_OPTIONS, 'clan', clanChipButtons));
  filterBar.appendChild(buildFilterGroup('五行', ELEMENT_FILTER_OPTIONS, 'element', elementChipButtons));
  filterBar.appendChild(buildFilterGroup('收录', STATUS_FILTER_OPTIONS, 'status', statusChipButtons));

  const searchGroup = createEl('div', 'nc-filter-group nc-codex-search-group');
  safeSetAttr(searchGroup, 'role', 'search');
  safeSetAttr(searchGroup, 'aria-label', '搜索与战术筛选');

  const searchWrap = createEl('div', 'nc-codex-search-wrap');
  const searchInput = createEl('input', 'nc-codex-search-input');
  searchInput.type = 'search';
  searchInput.value = '';
  searchInput.placeholder = '搜兽名 / 技能… [/]';
  safeSetAttr(searchInput, 'aria-label', '搜索兽谱夜兽');
  searchInput.title =
    '支持按兽名、技能、族系、五行或栖息层数检索夜兽（按 [/] 快捷聚焦，按 [Esc] 先清空关键词）';
  safeSetAttr(searchInput, 'autocomplete', 'off');
  safeSetAttr(searchInput, 'spellcheck', 'false');

  const searchClearBtn = createEl('button', 'nc-codex-search-clear', '×');
  searchClearBtn.type = 'button';
  safeSetAttr(searchClearBtn, 'aria-label', '清空搜索');
  searchClearBtn.title = '清空当前搜索关键词';
  searchClearBtn.hidden = true;

  searchWrap.appendChild(searchInput);
  searchWrap.appendChild(searchClearBtn);
  searchGroup.appendChild(searchWrap);

  const weaknessChipBtn = createEl('button', 'nc-filter-chip nc-codex-weakness-chip', '✦ 挂弱技');
  weaknessChipBtn.type = 'button';
  weaknessChipBtn.dataset.filterKind = 'weakness';
  weaknessChipBtn.dataset.filterValue = 'toggle';
  safeSetAttr(weaknessChipBtn, 'aria-pressed', 'false');
  weaknessChipBtn.title = '仅显示已揭示、拥有主动施加或引爆「虚弱」技能的夜兽';
  searchGroup.appendChild(weaknessChipBtn);

  filterBar.appendChild(searchGroup);
  modal.appendChild(filterBar);

  // Body Split: Left Scrollable Grid + Right Detail Inspector
  const body = createEl('div', 'nc-codex-body');

  const gridPane = createEl('div', 'nc-codex-grid-pane');
  const gridContainer = createEl('div', 'nc-codex-grid');
  safeSetAttr(gridContainer, 'role', 'region');
  safeSetAttr(gridContainer, 'aria-label', '兽谱名录');
  gridPane.appendChild(gridContainer);

  const detailWrap = createEl('div', 'nc-codex-detail-wrap');
  const detailPane = createEl('aside', 'nc-codex-detail-pane');
  safeSetAttr(detailPane, 'aria-label', '兽影详情');
  detailPane.tabIndex = 0;

  const detailScrollCue = createEl('div', 'nc-codex-scroll-cue', '↓ 下滑查看更多技能');
  safeSetAttr(detailScrollCue, 'aria-hidden', 'true');
  detailScrollCue.hidden = true;

  detailWrap.appendChild(detailPane);
  detailWrap.appendChild(detailScrollCue);

  body.appendChild(gridPane);
  body.appendChild(detailWrap);
  modal.appendChild(body);
  backdrop.appendChild(modal);

  // =========================================================================
  // Pure View Filtering & Rendering
  // =========================================================================
  function setSearchQuery(next: string): void {
    searchQuery = next;
    searchInput.value = next;
    searchClearBtn.hidden = next.length === 0;
  }

  function getFilteredEntries(entries: readonly CodexEntryView[]): readonly CodexEntryView[] {
    if (!Array.isArray(entries)) {
      return [];
    }
    const normalizedQuery = sanitizeControlChars(searchQuery).trim().toLowerCase();
    return entries.filter((entry) => {
      if (!isPlainRecord(entry)) {
        return false;
      }
      const speciesId = getSafeEntrySpeciesId(entry);
      if (speciesId.length === 0) {
        return false;
      }
      if (floorFilter !== 'all') {
        const floorNum = Number.parseInt(floorFilter, 10);
        if (!entryMatchesFloor(entry, floorNum)) {
          return false;
        }
      }
      const safeClan = resolveSafeClanId(getOwnProp(entry, 'clan'));
      if (clanFilter !== 'all' && safeClan !== clanFilter) {
        return false;
      }
      const safeElement = resolveSafeElementId(getOwnProp(entry, 'element'));
      if (elementFilter !== 'all' && safeElement !== elementFilter) {
        return false;
      }
      const safeBound = getSafeEntryBoundCount(entry);
      const isSkipped = safeBound <= 0 && skippedSpeciesIds.has(speciesId);
      if (statusFilter === 'bound' && safeBound <= 0) {
        return false;
      }
      if (statusFilter === 'unbound' && (safeBound > 0 || isSkipped)) {
        return false;
      }
      if (statusFilter === 'skipped' && !isSkipped) {
        return false;
      }
      if (weaknessOnly && !entryHasWeaknessSkill(entry)) {
        return false;
      }
      if (normalizedQuery.length > 0 && !entryMatchesSearchQuery(entry, normalizedQuery)) {
        return false;
      }
      return true;
    });
  }

  function resolvePreferredNextTarget(
    codex: CodexView,
    safeEntries?: readonly CodexEntryView[],
  ): {
    readonly speciesId: string;
    readonly floorLabel: string;
    readonly summary: string;
  } | null {
    const base = resolveSafeNextTarget(getOwnProp(codex, 'nextTarget'));
    if (base !== null && !skippedSpeciesIds.has(base.speciesId)) {
      return base;
    }
    const entries = safeEntries ?? getSafeCodexEntries(codex);
    const candidate = entries.find((e) => {
      const spId = getSafeEntrySpeciesId(e);
      return spId.length > 0 && getSafeEntryBoundCount(e) <= 0 && !skippedSpeciesIds.has(spId);
    });
    if (!candidate) {
      return null;
    }
    const candidateSpeciesId = getSafeEntrySpeciesId(candidate);
    const candidateHabitat = safeOwnTrimmedString(candidate, 'habitatLabel');
    const safeMinFloor = getSafeEntryMinFloor(candidate);
    const floorLabel =
      candidateHabitat.length > 0
        ? candidateHabitat
        : safeMinFloor !== null
          ? `第 ${safeMinFloor} 层`
          : '深层夜墟';
    const candidateName = safeOwnTrimmedString(candidate, 'name', '夜兽');
    const candidateDiscovered = getSafeEntryDiscovered(candidate);
    const summary = candidateDiscovered
      ? `${floorLabel}可遇「${candidateName}」（曾遭遇未结契，叠虚弱后按 [P] 结契入谱）`
      : `${floorLabel}可寻「未知${getSafeClanMeta(getOwnProp(candidate, 'clan')).name} · ${getSafeElementLabel(getOwnProp(candidate, 'element'))}行」`;
    return { speciesId: candidateSpeciesId, floorLabel, summary };
  }

  function syncFilterChipStates(): void {
    for (const btn of floorChipButtons) {
      const active = btn.dataset.filterValue === floorFilter;
      safeToggleClass(btn, 'nc-filter-chip--active', active);
      safeSetAttr(btn, 'aria-pressed', String(active));
    }
    for (const btn of clanChipButtons) {
      const active = btn.dataset.filterValue === clanFilter;
      safeToggleClass(btn, 'nc-filter-chip--active', active);
      safeSetAttr(btn, 'aria-pressed', String(active));
    }
    for (const btn of elementChipButtons) {
      const active = btn.dataset.filterValue === elementFilter;
      safeToggleClass(btn, 'nc-filter-chip--active', active);
      safeSetAttr(btn, 'aria-pressed', String(active));
    }
    for (const btn of statusChipButtons) {
      const active = btn.dataset.filterValue === statusFilter;
      safeToggleClass(btn, 'nc-filter-chip--active', active);
      safeSetAttr(btn, 'aria-pressed', String(active));
    }
    safeToggleClass(weaknessChipBtn, 'nc-filter-chip--active', weaknessOnly);
    safeSetAttr(weaknessChipBtn, 'aria-pressed', String(weaknessOnly));
    searchClearBtn.hidden = searchQuery.length === 0;
  }

  let detailScrollRafId: number | null = null;
  let lastDetailHasMoreBelow = false;

  function cancelDetailScrollRaf(): void {
    if (detailScrollRafId !== null) {
      if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(detailScrollRafId);
      }
      detailScrollRafId = null;
    }
  }

  function setDetailHasMoreBelow(hasMoreBelow: boolean): void {
    lastDetailHasMoreBelow = hasMoreBelow;
    safeToggleClass(detailPane, 'nc-codex-detail-pane--has-more-below', hasMoreBelow);
    safeToggleClass(detailWrap, 'nc-codex-detail-wrap--has-more-below', hasMoreBelow);
    detailScrollCue.hidden = !hasMoreBelow;
  }

  let lastSkillCardEl: HTMLElement | null = null;

  function syncDetailScrollCue(): void {
    if (destroyed || !openState) {
      return;
    }
    const maxScroll = detailPane.scrollHeight - detailPane.clientHeight;
    const hasMoreBelow =
      Number.isFinite(maxScroll) &&
      maxScroll > 4 &&
      Number.isFinite(detailPane.scrollTop) &&
      detailPane.scrollTop < maxScroll - 4;
    if (hasMoreBelow) {
      let nextCueText = lastSkillCardEl === null ? '↓ 下滑查看兽谱纪要' : '↓ 下滑查看更多技能';
      if (
        lastSkillCardEl !== null &&
        typeof detailPane.getBoundingClientRect === 'function' &&
        typeof lastSkillCardEl.getBoundingClientRect === 'function'
      ) {
        const paneRect = detailPane.getBoundingClientRect();
        const lastRect = lastSkillCardEl.getBoundingClientRect();
        const measuredCueH =
          !detailScrollCue.hidden && typeof detailScrollCue.getBoundingClientRect === 'function'
            ? detailScrollCue.getBoundingClientRect().height
            : 0;
        const defaultCueH =
          typeof window !== 'undefined' &&
          Number.isFinite(window.innerHeight) &&
          window.innerHeight <= 780
            ? 20
            : 24;
        const cueHeight =
          Number.isFinite(measuredCueH) && measuredCueH > 0 ? measuredCueH : defaultCueH;
        if (
          paneRect.height > 0 &&
          lastRect.height > 0 &&
          lastRect.bottom <= paneRect.bottom - cueHeight + 2
        ) {
          nextCueText = '↓ 下滑查看兽谱纪要';
        }
      }
      if (detailScrollCue.textContent !== nextCueText) {
        detailScrollCue.textContent = nextCueText;
      }
    }
    if (hasMoreBelow !== lastDetailHasMoreBelow) {
      setDetailHasMoreBelow(hasMoreBelow);
    }
  }

  function queueDetailScrollCue(): void {
    if (destroyed || !openState) {
      return;
    }
    if (
      typeof window !== 'undefined' &&
      typeof window.requestAnimationFrame === 'function'
    ) {
      if (detailScrollRafId !== null) {
        return;
      }
      let completedSync = false;
      const id = window.requestAnimationFrame(() => {
        completedSync = true;
        detailScrollRafId = null;
        syncDetailScrollCue();
      });
      if (!completedSync) {
        detailScrollRafId = id;
      }
    } else {
      syncDetailScrollCue();
    }
  }

  function scheduleDetailScrollCue(): void {
    queueDetailScrollCue();
  }

  const onWindowResize = (): void => {
    invalidateCardGeometryCache();
    queueDetailScrollCue();
  };

  function renderDetailPanel(entry: CodexEntryView | null): void {
    lastSkillCardEl = null;
    releaseCanvases(detailCanvases);
    detailCanvases = [];
    safeClearChildren(detailPane);
    detailPane.scrollTop = 0;

    if (lastDetailHasMoreBelow) {
      setDetailHasMoreBelow(false);
    }

    if (!entry) {
      const empty = createEl('div', 'nc-codex-empty', '未选中兽影，请调整筛选条件。');
      detailPane.appendChild(empty);
      scheduleDetailScrollCue();
      return;
    }

    const entrySpeciesId = getSafeEntrySpeciesId(entry);
    const boundCount = getSafeEntryBoundCount(entry);
    const discovered = getSafeEntryDiscovered(entry);
    const revealed = discovered || boundCount > 0;
    const isSkipped = boundCount <= 0 && skippedSpeciesIds.has(entrySpeciesId);
    const isSeen = boundCount <= 0 && !isSkipped && discovered;
    const displayName = revealed ? safeOwnTrimmedString(entry, 'name', '夜兽') : '未知之兽';
    const safeClan = resolveSafeClanId(getOwnProp(entry, 'clan'));
    const safeElement = resolveSafeElementId(getOwnProp(entry, 'element'));
    const safeRarity = resolveSafeRarity(getOwnProp(entry, 'rarity'));
    const clanMeta = getSafeClanMeta(safeClan);
    const roleMeta = getSafeClanRole(safeClan);
    const elementText = getSafeElementLabel(safeElement);

    // Compact horizontal hero block so bond conditions & lore stay above the fold at 1280x720
    const hero = createEl('div', 'nc-detail-hero');
    const portraitFrame = createEl(
      'div',
      boundCount > 0
        ? 'nc-detail-portrait-frame nc-detail-portrait-frame--bound'
        : isSeen
          ? 'nc-detail-portrait-frame nc-detail-portrait-frame--seen'
          : !revealed
            ? 'nc-detail-portrait-frame nc-detail-portrait-frame--undiscovered'
            : 'nc-detail-portrait-frame',
    );
    const portraitCanvas = createEl('canvas', 'nc-canvas-icon');
    drawEntryCreature(portraitCanvas, entry, 96);
    portraitFrame.appendChild(portraitCanvas);
    hero.appendChild(portraitFrame);

    const heroInfo = createEl('div', 'nc-detail-hero-info');
    const titleRow = createEl('div', 'nc-detail-title-row');
    const nameHeading = createEl('h3', 'nc-detail-name', displayName);
    titleRow.appendChild(nameHeading);

    const rLabel = rarityLabel(safeRarity);
    if (rLabel && safeRarity !== null) {
      const rSeal = createEl(
        'span',
        `nc-codex-card-rarity nc-codex-card-rarity--${safeRarity}`,
        rLabel,
      );
      if (rSeal.style) {
        rSeal.style.position = 'static';
      }
      titleRow.appendChild(rSeal);
    }
    heroInfo.appendChild(titleRow);

    // Clan + Element + Floor + Bound badges
    const badges = createEl('div', 'nc-detail-badges');

    const clanPill = createEl('span', 'nc-detail-pill');
    const clanCanvas = createEl('canvas', 'nc-canvas-icon');
    const clanCtx = prepareCanvas(clanCanvas, SPRITE_SIZES.emblemSmall);
    if (clanCtx && safeClan !== null) {
      drawClanEmblem(
        clanCtx,
        safeClan,
        SPRITE_SIZES.emblemSmall / 2,
        SPRITE_SIZES.emblemSmall / 2,
        SPRITE_SIZES.emblemSmall,
        { monochrome: !revealed },
      );
    }
    clanPill.appendChild(clanCanvas);
    clanPill.appendChild(createEl('span', undefined, clanMeta.name));

    const elPill = createEl('span', 'nc-detail-pill');
    const elCanvas = createEl('canvas', 'nc-canvas-icon');
    const elCtx = prepareCanvas(elCanvas, SPRITE_SIZES.emblemSmall);
    if (elCtx && safeElement !== null) {
      drawElementEmblem(
        elCtx,
        safeElement,
        SPRITE_SIZES.emblemSmall / 2,
        SPRITE_SIZES.emblemSmall / 2,
        SPRITE_SIZES.emblemSmall,
        { monochrome: !revealed },
      );
    }
    elPill.appendChild(elCanvas);
    elPill.appendChild(createEl('span', undefined, `五行 · ${elementText}`));
    detailCanvases = [portraitCanvas, clanCanvas, elCanvas];

    const boundPill = createEl(
      'span',
      boundCount > 0
        ? 'nc-detail-pill nc-detail-pill--bound nc-num'
        : isSkipped
          ? 'nc-detail-pill nc-detail-pill--skipped'
          : isSeen
            ? 'nc-detail-pill nc-detail-pill--seen'
            : 'nc-detail-pill nc-num',
      boundCount > 0
        ? `✓ 已结契 ×${boundCount}`
        : isSkipped
          ? '⊘ 已标记暂略'
          : isSeen
            ? '◎ 曾遇 · 尚待结契'
            : '◇ 尚未遭遇',
    );

    const counterText = safeElement !== null ? ELEMENT_LABELS[WUXING_ADVANTAGE[safeElement]] : '未知';
    const weakToText = safeElement !== null ? ELEMENT_LABELS[WUXING_WEAK_TO[safeElement]] : '未知';
    const wuxingPill = createEl('span', 'nc-detail-pill nc-codex-wuxing-pill');
    wuxingPill.title = `五行相克：克制${counterText}行（×1.35），惧怕${weakToText}行（×1.35）`;
    safeSetAttr(wuxingPill, 'aria-label', wuxingPill.title);
    wuxingPill.appendChild(createEl('span', 'nc-codex-wuxing-pill-adv', `克${counterText}▲`));
    wuxingPill.appendChild(createEl('span', 'nc-codex-wuxing-pill-sep', ' · '));
    wuxingPill.appendChild(createEl('span', 'nc-codex-wuxing-pill-weak', `惧${weakToText}▼`));

    badges.appendChild(clanPill);
    badges.appendChild(elPill);
    badges.appendChild(wuxingPill);
    const rawHabitat = safeOwnTrimmedString(entry, 'habitatLabel');
    if (rawHabitat.length > 0) {
      const floorPill = createEl(
        'span',
        'nc-detail-pill nc-detail-pill--floor nc-num',
        `出没 · ${rawHabitat}`,
      );
      badges.appendChild(floorPill);
    }
    badges.appendChild(boundPill);
    heroInfo.appendChild(badges);

    const motifLine = createEl(
      'p',
      'nc-detail-motif',
      `定位：${roleMeta.short}（${roleMeta.full}）`,
    );
    heroInfo.appendChild(motifLine);

    if (boundCount <= 0) {
      const isSkipCapReached = !isSkipped && skippedSpeciesIds.size >= MAX_SKIPPED_SPECIES;
      const skipBtn = createEl(
        'button',
        isSkipped ? 'nc-btn nc-btn--active nc-codex-skip-btn' : 'nc-btn nc-codex-skip-btn',
        isSkipped
          ? '✓ 恢复追寻此兽'
          : isSkipCapReached
            ? `⊘ 暂略已满 (${MAX_SKIPPED_SPECIES})`
            : '⊘ 暂不追寻（避开此兽）',
      );
      skipBtn.type = 'button';
      skipBtn.dataset.skipSpeciesId = entrySpeciesId;
      safeSetAttr(skipBtn, 'aria-pressed', String(isSkipped));
      if (isSkipCapReached) {
        skipBtn.disabled = true;
        safeSetAttr(skipBtn, 'aria-disabled', 'true');
        skipBtn.title = `个人暂略清单已达上限（${MAX_SKIPPED_SPECIES} 种），请先在「已暂略」中恢复旧项后再标记新兽`;
      } else {
        skipBtn.title = '标记个人暂略清单：该兽会从「待追寻」推荐中避开，随时可恢复';
      }
      heroInfo.appendChild(skipBtn);
    }

    hero.appendChild(heroInfo);
    detailPane.appendChild(hero);

    // Rare / Boss Binding Condition Hint lifted above the fold so players immediately see requirements
    const safeBondHint = safeOwnTrimmedString(entry, 'bondHint');
    if (safeBondHint.length > 0) {
      const hintBox = createEl('section', 'nc-bond-hint-box');
      hintBox.appendChild(createEl('h4', 'nc-detail-section-title', '✦ 特殊结契条件'));
      hintBox.appendChild(createEl('p', 'nc-bond-hint-text', safeBondHint));
      detailPane.appendChild(hintBox);
    }

    // Clear acquisition guidance box: compact single-line for bound beasts so stats + playstyleTip sit above the fold
    const habitatDesc = rawHabitat.length > 0 ? rawHabitat : '深层夜墟';
    if (boundCount > 0) {
      const compactHabitat =
        rawHabitat.length > 0 ? formatCompactCardFloorLabel(rawHabitat) : habitatDesc;
      const boundStrip = createEl(
        'div',
        'nc-codex-acq-box nc-codex-acq-box--bound nc-codex-acq-box--compact',
        `✓ 已入谱（${compactHabitat} · ×${boundCount}）· 生效下局共鸣`,
      );
      boundStrip.title = `已永久入谱（${habitatDesc}，结契 ×${boundCount}）· 持续生效下局共鸣`;
      detailPane.appendChild(boundStrip);
    } else {
      const acqBox = createEl(
        'section',
        isSeen ? 'nc-codex-acq-box nc-codex-acq-box--seen' : 'nc-codex-acq-box',
      );
      acqBox.appendChild(
        createEl(
          'h4',
          'nc-detail-section-title',
          isSkipped
            ? '收录状态 · 刻意暂略'
            : isSeen
              ? '曾遇目标 · 结契指引'
              : '结契指引 · 如何入谱',
        ),
      );
      const acqText = isSkipped
        ? `你已将此兽标为暂略（出没于${habitatDesc}）；「下一只待契」与「待追寻」列表会自动跳过它。`
        : isSeen
          ? `已交锋记录档案（出没于${habitatDesc}）；${safeBondHint.length > 0 ? `需先满足「${safeBondHint}」，` : ''}战斗中切出挂弱夜兽或借破盾遗物叠高「虚弱」（每层 +8%），再按 [P] 尝试结契即可永久入谱并提升下局全局共鸣。`
          : safeBondHint.length > 0
            ? `建议深入${habitatDesc}探查，遭遇后需先满足「${safeBondHint}」，再叠高「虚弱」（每层 +8%）按 [P] 结契即可永久入谱并提升下局全局共鸣。`
            : `建议深入${habitatDesc}探查，遭遇后可切挂弱夜兽或借破盾遗物叠高「虚弱」（每层 +8%），再按 [P] 结契即可永久入谱并提升下局全局共鸣。`;
      acqBox.appendChild(createEl('p', 'nc-codex-acq-text', acqText));
      detailPane.appendChild(acqBox);
    }

    // Base stats strip for revealed beasts
    const safeBaseStats = revealed ? getSafeEntryBaseStats(entry) : null;
    if (safeBaseStats !== null) {
      const statsSection = createEl('section', 'nc-detail-section');
      statsSection.appendChild(createEl('h4', 'nc-detail-section-title', '基础属性'));
      const statsGrid = createEl('div', 'nc-codex-stats-grid');
      const statPairs: readonly { readonly label: string; readonly value: number }[] = [
        { label: '气血', value: safeBaseStats.maxHp },
        { label: '攻击', value: safeBaseStats.atk },
        { label: '防御', value: safeBaseStats.def },
        { label: '速度', value: safeBaseStats.spd },
      ];
      for (const pair of statPairs) {
        const cell = createEl('div', 'nc-codex-stat-cell');
        cell.appendChild(createEl('span', 'nc-codex-stat-label', pair.label));
        cell.appendChild(createEl('strong', 'nc-codex-stat-val nc-num', String(pair.value)));
        statsGrid.appendChild(cell);
      }
      statsSection.appendChild(statsGrid);
      detailPane.appendChild(statsSection);
    }

    // Extract playstyleTip & weaknessNote (explicit fields or fallback parse) and display ABOVE skills above the fold
    const rawLore = safeOwnTrimmedString(entry, 'lore');
    let displayLore = rawLore;
    let displayPlaystyle = safeOwnTrimmedString(entry, 'playstyleTip');
    let displayWeakness = safeOwnTrimmedString(entry, 'weaknessNote');
    if (revealed) {
      let cleanLore = rawLore;
      const weakStart = cleanLore.lastIndexOf('（弱点：');
      if (weakStart >= 0 && cleanLore.endsWith('）')) {
        if (!displayWeakness) {
          displayWeakness = cleanLore.slice(weakStart + '（弱点：'.length, -1).trim();
        }
        cleanLore = cleanLore.slice(0, weakStart).trim();
      }
      const playIdx = cleanLore.indexOf('【玩法说明】');
      if (playIdx >= 0) {
        if (!displayPlaystyle) {
          displayPlaystyle = cleanLore.slice(playIdx + '【玩法说明】'.length).trim();
        }
        cleanLore = cleanLore.slice(0, playIdx).trim();
      }
      displayLore = cleanLore.length > 0 ? cleanLore : rawLore;
    }

    if (revealed && (displayPlaystyle.length > 0 || displayWeakness.length > 0)) {
      const playSection = createEl('section', 'nc-detail-section');
      const playCard = createEl('div', 'nc-codex-playstyle-card');
      playCard.appendChild(createEl('h4', 'nc-codex-playstyle-title', '玩法要点与弱点'));
      if (displayPlaystyle.length > 0) {
        playCard.appendChild(createEl('p', 'nc-codex-playstyle-text', displayPlaystyle));
      }
      if (displayWeakness.length > 0) {
        const weakRow = createEl('p', 'nc-codex-weakness-note');
        weakRow.appendChild(createEl('span', 'nc-codex-weakness-tag', '弱点'));
        weakRow.appendChild(createEl('span', undefined, displayWeakness));
        playCard.appendChild(weakRow);
      }
      playSection.appendChild(playCard);
      detailPane.appendChild(playSection);
    }

    const validSkills = revealed ? getSafeEntrySkills(entry) : [];
    if (validSkills.length > 0) {
      const skillsSection = createEl('section', 'nc-detail-section');
      skillsSection.appendChild(createEl('h4', 'nc-detail-section-title', '固有技能'));
      const skillList = createEl('div', 'nc-codex-skill-list');
      for (const sk of validSkills) {
        const skCard = createEl(
          'div',
          sk.trigger === 'passive'
            ? 'nc-codex-skill-card nc-codex-skill-card--passive'
            : 'nc-codex-skill-card',
        );
        const skHead = createEl('div', 'nc-codex-skill-head');
        skHead.appendChild(createEl('span', 'nc-codex-skill-name', sk.name));
        const skTags = createEl('div', 'nc-codex-skill-tags');
        skTags.appendChild(
          createEl(
            'span',
            sk.trigger === 'passive'
              ? 'nc-codex-skill-tag nc-codex-skill-tag--passive'
              : 'nc-codex-skill-tag',
            sk.trigger === 'passive' ? '被动' : '主动',
          ),
        );
        if (sk.rowTarget === 'back') {
          skTags.appendChild(createEl('span', 'nc-codex-skill-tag nc-codex-skill-tag--back', '越排'));
        }
        if (sk.costTag.length > 0) {
          skTags.appendChild(
            createEl('span', 'nc-codex-skill-tag nc-codex-skill-tag--cost nc-num', sk.costTag),
          );
        }
        skHead.appendChild(skTags);
        skCard.appendChild(skHead);
        skCard.appendChild(createEl('p', 'nc-codex-skill-desc', sk.description));
        skillList.appendChild(skCard);
        lastSkillCardEl = skCard;
      }
      skillsSection.appendChild(skillList);
      detailPane.appendChild(skillsSection);
    }

    // Lore section (clean flavor text without duplicating surfaced playstyle/weakness notes)
    const loreSection = createEl('section', 'nc-detail-section');
    loreSection.appendChild(createEl('h4', 'nc-detail-section-title', '兽谱纪要'));
    const loreText = createEl(
      'p',
      'nc-detail-lore',
      revealed
        ? displayLore
        : '此兽尚隐于深层夜雾之中，遭遇后方可记录完整档案与特征词条。',
    );
    loreSection.appendChild(loreText);
    detailPane.appendChild(loreSection);

    // Signature Affixes section
    const affixSection = createEl('section', 'nc-detail-section');
    affixSection.appendChild(createEl('h4', 'nc-detail-section-title', '特征词条'));
    const affixList = createEl('div', 'nc-affix-list');

    const validSignatureAffixes = revealed ? getSafeEntryAffixes(entry) : [];
    if (!revealed) {
      const hiddenAffix = createEl('div', 'nc-affix-card');
      hiddenAffix.appendChild(createEl('span', 'nc-affix-name', '未识词条'));
      hiddenAffix.appendChild(
        createEl('p', 'nc-affix-summary', '首次遭遇此兽后将揭示其代表性词条组合。'),
      );
      affixList.appendChild(hiddenAffix);
    } else if (validSignatureAffixes.length === 0) {
      affixList.appendChild(
        createEl(
          'p',
          'nc-affix-summary',
          '尚未记录变异词条；战斗中遭遇携词条个体后将自动收录。',
        ),
      );
    } else {
      for (const affix of validSignatureAffixes) {
        const card = createEl(
          'div',
          affix.polarity !== null ? `nc-affix-card nc-affix-card--${affix.polarity}` : 'nc-affix-card',
        );
        const head = createEl('div', 'nc-affix-head');
        head.appendChild(createEl('span', 'nc-affix-name', affix.name));
        head.appendChild(
          createEl(
            'span',
            affix.polarity !== null
              ? `nc-affix-polarity nc-affix-polarity--${affix.polarity}`
              : 'nc-affix-polarity',
            getSafePolarityLabel(affix.polarity),
          ),
        );
        card.appendChild(head);
        card.appendChild(createEl('p', 'nc-affix-summary', affix.summary));
        affixList.appendChild(card);
      }
    }

    affixSection.appendChild(affixList);
    detailPane.appendChild(affixSection);
    scheduleDetailScrollCue();
  }

  function syncSelectedCardInPlace(): void {
    if (!currentCodex) {
      return;
    }
    const filtered = getFilteredEntries(getSafeCodexEntries(currentCodex));
    const renderedIds = new Set(
      renderedCardButtons
        .map((card) => card.dataset.speciesId)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    );
    const visibleFiltered =
      renderedIds.size > 0
        ? filtered.filter((e) => renderedIds.has(getSafeEntrySpeciesId(e)))
        : filtered;
    const fallbackId = renderedCardButtons[0]?.dataset.speciesId ?? null;
    const selectedEntry =
      visibleFiltered.find((e) => getSafeEntrySpeciesId(e) === selectedSpeciesId) ??
      (fallbackId !== null
        ? visibleFiltered.find((e) => getSafeEntrySpeciesId(e) === fallbackId)
        : undefined) ??
      visibleFiltered[0] ??
      filtered[0] ??
      null;
    selectedSpeciesId = selectedEntry ? getSafeEntrySpeciesId(selectedEntry) : null;

    for (const card of renderedCardButtons) {
      const isSelected = selectedSpeciesId !== null && card.dataset.speciesId === selectedSpeciesId;
      safeToggleClass(card, 'nc-codex-card--selected', isSelected);
      safeSetAttr(card, 'aria-pressed', String(isSelected));
      if (isSelected) {
        safeSetAttr(card, 'aria-current', 'true');
      } else {
        safeRemoveAttr(card, 'aria-current');
      }
    }

    if (selectedSpeciesId !== null) {
      const selectedCached = cardCacheBySpecies.get(selectedSpeciesId);
      if (selectedCached && !selectedCached.portraitDrawn) {
        paintCachedCardCanvases(selectedCached);
      }
    }

    renderDetailPanel(selectedEntry);
  }

  function buildCodexCard(
    entry: CodexEntryView,
    selectedEntry: CodexEntryView | null,
    drawPortraitSync: boolean,
  ): HTMLButtonElement {
    const entrySpeciesId = getSafeEntrySpeciesId(entry);
    const selectedId = selectedEntry !== null ? getSafeEntrySpeciesId(selectedEntry) : null;
    const isSelected = selectedId !== null && entrySpeciesId === selectedId;
    const boundCount = getSafeEntryBoundCount(entry);
    const discovered = getSafeEntryDiscovered(entry);
    const revealed = discovered || boundCount > 0;
    const isSkipped = boundCount <= 0 && skippedSpeciesIds.has(entrySpeciesId);
    const isSeen = boundCount <= 0 && !isSkipped && discovered;
    const isUndiscovered = boundCount <= 0 && !isSkipped && !discovered;
    const stateTag = boundCount > 0 ? 'b' : isSkipped ? 'k' : isSeen ? 's' : 'u';
    const safeClan = resolveSafeClanId(getOwnProp(entry, 'clan'));
    const safeElement = resolveSafeElementId(getOwnProp(entry, 'element'));
    const safeRarity = resolveSafeRarity(getOwnProp(entry, 'rarity'));
    const rawHabitatLabel = safeOwnTrimmedString(entry, 'habitatLabel');
    const safeBondHint = safeOwnTrimmedString(entry, 'bondHint');
    const safeAffixes = getSafeEntryAffixes(entry);
    const affixParts: string[] = [String(safeAffixes.length)];
    for (let i = 0; i < safeAffixes.length; i += 1) {
      const a = safeAffixes[i]!;
      affixParts.push(a.id, a.polarity ?? '');
    }
    const dprKey = String(getHiDpiRatio());
    const safeDisplayName = revealed ? safeOwnTrimmedString(entry, 'name', '夜兽') : '未知之兽';
    const scalarKey = [
      entrySpeciesId,
      safeDisplayName,
      safeClan ?? '',
      safeElement ?? '',
      safeRarity ?? '',
      revealed ? '1' : '0',
      stateTag,
      String(boundCount),
      rawHabitatLabel,
      safeBondHint.length > 0 ? '1' : '0',
      dprKey,
    ].join(SIG_FIELD);
    const cacheKey = [scalarKey, affixParts.join(SIG_FIELD)].join(SIG_RECORD);
    const cached = cardCacheBySpecies.get(entrySpeciesId);
    if (cached && cached.key === cacheKey) {
      cached.entry = entry;
      cached.revealed = revealed;
      safeToggleClass(cached.button, 'nc-codex-card--selected', isSelected);
      safeSetAttr(cached.button, 'aria-pressed', String(isSelected));
      if (isSelected) {
        safeSetAttr(cached.button, 'aria-current', 'true');
      } else {
        safeRemoveAttr(cached.button, 'aria-current');
      }
      if (!cached.portraitDrawn) {
        if (drawPortraitSync) {
          paintCachedCardCanvases(cached);
        } else {
          pendingPortraitQueue.push(cached);
        }
      }
      return cached.button;
    }

    const cardClasses = [
      'nc-codex-card',
      isSelected ? 'nc-codex-card--selected' : '',
      boundCount > 0 ? 'nc-codex-card--bound' : '',
      isSeen ? 'nc-codex-card--seen' : '',
      isSkipped ? 'nc-codex-card--skipped' : '',
      isUndiscovered ? 'nc-codex-card--undiscovered' : '',
    ]
      .filter(Boolean)
      .join(' ');

    const card = createEl('button', cardClasses);
    card.type = 'button';
    card.dataset.speciesId = entrySpeciesId;
    safeSetAttr(card, 'aria-pressed', String(isSelected));
    if (isSelected) {
      safeSetAttr(card, 'aria-current', 'true');
    }

    const displayName = safeDisplayName;
    const cardClanMeta = getSafeClanMeta(safeClan);
    const cardRoleMeta = getSafeClanRole(safeClan);
    const cardElementLabel = getSafeElementLabel(safeElement);
    const ariaParts = [
      displayName,
      cardClanMeta.name,
      cardRoleMeta.short,
      `${cardElementLabel}行`,
      rawHabitatLabel,
      boundCount > 0
        ? `已结契 ${boundCount} 次`
        : isSkipped
          ? '已标记暂略'
          : isSeen
            ? '曾遭遇尚待结契'
            : '尚未遭遇',
    ].filter((part) => part.length > 0);
    safeSetAttr(card, 'aria-label', ariaParts.join('，'));

    // Rarity seal
    const rLabel = rarityLabel(safeRarity);
    if (rLabel && safeRarity !== null) {
      card.appendChild(
        createEl(
          'span',
          `nc-codex-card-rarity nc-codex-card-rarity--${safeRarity}`,
          rLabel,
        ),
      );
    }

    // Distinct 3-state (+ skipped) status badge: ✓ 已契 / ◎ 待契 / ◇ 未遇 / ⊘ 暂略
    const boundPill = createEl(
      'span',
      boundCount > 0
        ? 'nc-codex-card-bound nc-codex-card-bound--ok nc-num'
        : isSkipped
          ? 'nc-codex-card-bound nc-codex-card-bound--skipped'
          : isSeen
            ? 'nc-codex-card-bound nc-codex-card-bound--seen nc-num'
            : 'nc-codex-card-bound nc-codex-card-bound--none nc-num',
      boundCount > 0 ? '✓ 已契' : isSkipped ? '⊘ 暂略' : isSeen ? '◎ 待契' : '◇ 未遇',
    );
    card.appendChild(boundPill);

    // 64x64 procedural Canvas creature preview (deferred offscreen cards reserve exact CSS box size with 0 backing store until painted)
    const stage = createEl('div', 'nc-codex-card-stage');
    const creatureCanvas = createEl('canvas', 'nc-canvas-icon');
    creatureCanvas.width = 0;
    creatureCanvas.height = 0;
    if (creatureCanvas.style) {
      creatureCanvas.style.width = `${SPRITE_SIZES.card}px`;
      creatureCanvas.style.height = `${SPRITE_SIZES.card}px`;
    }
    stage.appendChild(creatureCanvas);
    card.appendChild(stage);

    // Name
    card.appendChild(createEl('span', 'nc-codex-card-name', displayName));

    // 16px Clan & Element emblems
    const metaRow = createEl('div', 'nc-codex-card-meta');

    const clanTag = createEl('span', 'nc-emblem-tag');
    const clanCanvas = createEl('canvas', 'nc-canvas-icon');
    clanCanvas.width = 0;
    clanCanvas.height = 0;
    if (clanCanvas.style) {
      clanCanvas.style.width = `${SPRITE_SIZES.emblemSmall}px`;
      clanCanvas.style.height = `${SPRITE_SIZES.emblemSmall}px`;
    }
    clanTag.appendChild(clanCanvas);
    clanTag.appendChild(createEl('span', undefined, cardClanMeta.short));

    const elTag = createEl('span', 'nc-emblem-tag');
    const elCanvas = createEl('canvas', 'nc-canvas-icon');
    elCanvas.width = 0;
    elCanvas.height = 0;
    if (elCanvas.style) {
      elCanvas.style.width = `${SPRITE_SIZES.emblemSmall}px`;
      elCanvas.style.height = `${SPRITE_SIZES.emblemSmall}px`;
    }
    elTag.appendChild(elCanvas);
    elTag.appendChild(createEl('span', undefined, cardElementLabel));

    metaRow.appendChild(clanTag);
    metaRow.appendChild(elTag);
    card.appendChild(metaRow);

    // Tactical role + floor habitat row so cards are immediately actionable, never identical grey tiles
    const footerRow = createEl('div', 'nc-codex-card-foot');
    footerRow.appendChild(
      createEl(
        'span',
        'nc-codex-card-role',
        safeBondHint.length > 0 ? `✦ ${cardRoleMeta.short}` : cardRoleMeta.short,
      ),
    );
    if (rawHabitatLabel.length > 0) {
      const floorChip = createEl(
        'span',
        'nc-codex-card-floor nc-num',
        formatCompactCardFloorLabel(rawHabitatLabel),
      );
      floorChip.title = rawHabitatLabel;
      footerRow.appendChild(floorChip);
    }
    card.appendChild(footerRow);

    if (cached) {
      releaseCanvases(cached.canvases);
    }
    const nextCached: CachedCodexCard = {
      speciesId: entrySpeciesId,
      key: cacheKey,
      button: card,
      portraitCanvas: creatureCanvas,
      clanCanvas,
      elCanvas,
      canvases: [creatureCanvas, clanCanvas, elCanvas],
      entry,
      revealed,
      portraitDrawn: false,
    };
    cardCacheBySpecies.set(entrySpeciesId, nextCached);
    if (drawPortraitSync) {
      paintCachedCardCanvases(nextCached);
    } else {
      pendingPortraitQueue.push(nextCached);
    }
    return card;
  }

  function renderCodexView(precomputedSafeEntries?: readonly CodexEntryView[]): void {
    if (!currentCodex) {
      return;
    }

    cancelPortraitBatchRaf();

    const safeEntries = precomputedSafeEntries ?? getSafeCodexEntries(currentCodex);

    // Prune cached cards for species no longer present in the active codex snapshot.
    if (cardCacheBySpecies.size > 0) {
      const liveSpeciesIds = new Set(safeEntries.map((e) => getSafeEntrySpeciesId(e)));
      for (const [speciesId, cachedCard] of cardCacheBySpecies) {
        if (!liveSpeciesIds.has(speciesId)) {
          releaseCanvases(cachedCard.canvases);
          cardCacheBySpecies.delete(speciesId);
        }
      }
    }

    const currentActiveEl = typeof document !== 'undefined' ? document.activeElement : null;
    const activeCardSpeciesId =
      isHtmlButtonElement(currentActiveEl) && safeContains(gridContainer, currentActiveEl)
        ? (currentActiveEl.dataset?.speciesId ?? null)
        : null;

    // Header telemetry
    const boundSpeciesCount = safeBoundedInt(
      getOwnProp(currentCodex, 'boundSpeciesCount'),
      0,
      MAX_CODEX_COUNT,
    );
    const totalSpecies = safeBoundedInt(
      getOwnProp(currentCodex, 'totalSpecies'),
      0,
      MAX_CODEX_COUNT,
    );
    const missingCount = Math.max(0, totalSpecies - boundSpeciesCount);
    const discoveredCount = safeBoundedInt(
      getOwnProp(currentCodex, 'discoveredCount'),
      0,
      MAX_CODEX_COUNT,
    );
    boundCountStrong.textContent = `${boundSpeciesCount}/${totalSpecies}`;
    missingStrong.textContent = String(missingCount);
    discoveredStrong.textContent = String(discoveredCount);
    const pct = clampPct(safeBoundedInt(getOwnProp(currentCodex, 'completionPct'), 0, 100));
    const ratio = Math.max(0, Math.min(1, pct / 100));
    progressPctEl.textContent = `${pct}%`;
    safeSetAttr(progressTrack, 'aria-valuenow', String(pct));
    if (progressFill.style) {
      progressFill.style.transform = `scaleX(${ratio})`;
    }
    const rawGlobalBonus = safeOwnTrimmedString(currentCodex, 'globalBonusSummary');
    const globalBonusText =
      rawGlobalBonus.length > 0
        ? rawGlobalBonus
        : `已结契 ${boundSpeciesCount}/${totalSpecies} 种 · 每种结契永久提升下局共鸣`;
    bonusEl.textContent = globalBonusText;
    bonusEl.title = globalBonusText;

    // Guide bar: next unbound (and non-skipped) target & floor
    const nextTarget = resolvePreferredNextTarget(currentCodex, safeEntries);
    let skippedCount = 0;
    for (let i = 0; i < safeEntries.length; i += 1) {
      const e = safeEntries[i]!;
      if (getSafeEntryBoundCount(e) <= 0 && skippedSpeciesIds.has(getSafeEntrySpeciesId(e))) {
        skippedCount += 1;
      }
    }
    const wantedMissingCount = Math.max(0, missingCount - skippedCount);
    if (nextTarget !== null) {
      guideText.textContent =
        skippedCount > 0
          ? `◎ 下一只待契：${nextTarget.summary}（已暂略 ${skippedCount} 种）`
          : `◎ 下一只待契：${nextTarget.summary}`;
      guideLocateBtn.hidden = false;
      guideLocateBtn.textContent = `定位（${nextTarget.floorLabel}）→`;
    } else if (missingCount === 0 && totalSpecies > 0) {
      guideText.textContent = `✓ 全谱 ${boundSpeciesCount}/${totalSpecies} 已圆满收录，全局共鸣已达满阶！`;
      guideLocateBtn.hidden = true;
    } else if (skippedCount > 0 && wantedMissingCount === 0) {
      guideText.textContent = `尚余 ${missingCount} 种均已标为暂略，可切至「已暂略」随时恢复追寻。`;
      guideLocateBtn.hidden = true;
    } else {
      guideText.textContent = `已结契 ${boundSpeciesCount} 种，尚缺 ${missingCount} 种待探索。`;
      guideLocateBtn.hidden = true;
    }

    const showingUnboundOnly = statusFilter === 'unbound';
    guideMissingBtn.hidden = missingCount === 0;
    guideMissingBtn.textContent = showingUnboundOnly
      ? '显示全部'
      : `只看尚缺 (${wantedMissingCount})`;
    safeSetAttr(guideMissingBtn, 'aria-pressed', String(showingUnboundOnly));
    guideMissingBtn.className = showingUnboundOnly
      ? 'nc-btn nc-codex-guide-btn nc-btn--active'
      : 'nc-btn nc-codex-guide-btn';

    syncFilterChipStates();

    const filtered = getFilteredEntries(safeEntries);
    renderedCardButtons = [];
    invalidateCardGeometryCache();
    safeClearChildren(gridContainer);

    if (filtered.length === 0) {
      gridContainer.className = 'nc-codex-grid';
      const empty = createEl('div', 'nc-codex-empty');
      if (empty.style) {
        empty.style.gridColumn = '1 / -1';
      }
      const hasActiveFilters =
        floorFilter !== 'all' ||
        clanFilter !== 'all' ||
        elementFilter !== 'all' ||
        statusFilter !== 'all' ||
        weaknessOnly ||
        searchQuery.trim().length > 0;
      empty.appendChild(
        createEl(
          'p',
          'nc-codex-empty-text',
          hasActiveFilters
            ? '当前筛选或搜索条件下暂无符合的兽影。'
            : '当前筛选条件下暂无符合的兽影。',
        ),
      );
      if (hasActiveFilters) {
        const resetBtn = createEl('button', 'nc-btn nc-codex-empty-reset', '清除筛选与搜索');
        resetBtn.type = 'button';
        resetBtn.dataset.resetFilters = '1';
        resetBtn.title = '一键清空层数、族系、五行、收录、挂弱技筛选与搜索关键词，恢复显示全部夜兽';
        empty.appendChild(resetBtn);
      }
      gridContainer.appendChild(empty);
      selectedSpeciesId = null;
      renderDetailPanel(null);
      return;
    }

    const useSectionedLayout = statusFilter === 'all' || statusFilter === 'unbound';
    const boundEntries: CodexEntryView[] = [];
    const seenEntries: CodexEntryView[] = [];
    const undiscoveredEntries: CodexEntryView[] = [];
    const skippedEntries: CodexEntryView[] = [];

    for (const entry of filtered) {
      const boundCount = getSafeEntryBoundCount(entry);
      const spId = getSafeEntrySpeciesId(entry);
      const isSkipped = boundCount <= 0 && skippedSpeciesIds.has(spId);
      if (boundCount > 0) {
        boundEntries.push(entry);
      } else if (isSkipped) {
        skippedEntries.push(entry);
      } else if (getSafeEntryDiscovered(entry)) {
        seenEntries.push(entry);
      } else {
        undiscoveredEntries.push(entry);
      }
    }

    const canCollapseUndiscovered =
      useSectionedLayout &&
      undiscoveredEntries.length > 0 &&
      boundEntries.length + seenEntries.length + skippedEntries.length > 0;
    const hideUndiscoveredCards = canCollapseUndiscovered && undiscoveredCollapsed;

    const orderedEntries: readonly CodexEntryView[] = useSectionedLayout
      ? [...boundEntries, ...seenEntries, ...undiscoveredEntries, ...skippedEntries]
      : filtered;
    const visibleEntries: readonly CodexEntryView[] = hideUndiscoveredCards
      ? [...boundEntries, ...seenEntries, ...skippedEntries]
      : orderedEntries;

    // Keep current selection if still visible; otherwise default to first visible card in display order
    const selectedEntry =
      visibleEntries.find((e) => getSafeEntrySpeciesId(e) === selectedSpeciesId) ??
      visibleEntries[0] ??
      orderedEntries[0] ??
      null;
    selectedSpeciesId = selectedEntry ? getSafeEntrySpeciesId(selectedEntry) : null;

    const deferOffscreenPortraits =
      canDeferCardPortraits() && visibleEntries.length > CODEX_SYNC_PORTRAIT_LIMIT;
    let cardRenderIndex = 0;

    const appendCard = (targetGrid: HTMLElement, entry: CodexEntryView): void => {
      const isSelectedCard =
        selectedEntry !== null &&
        getSafeEntrySpeciesId(entry) === getSafeEntrySpeciesId(selectedEntry);
      const drawSync =
        !deferOffscreenPortraits ||
        isSelectedCard ||
        cardRenderIndex < CODEX_SYNC_PORTRAIT_LIMIT;
      cardRenderIndex += 1;
      const card = buildCodexCard(entry, selectedEntry, drawSync);
      targetGrid.appendChild(card);
      renderedCardButtons.push(card);
    };

    if (useSectionedLayout) {
      gridContainer.className = 'nc-codex-sections';

      const sections: readonly {
        readonly tier: 'bound' | 'seen' | 'undiscovered' | 'skipped';
        readonly title: string;
        readonly subtitle: string;
        readonly entries: readonly CodexEntryView[];
      }[] = [
        {
          tier: 'bound',
          title: '✦ 已结契入谱',
          subtitle: '永久共鸣生效，开局即享加成',
          entries: boundEntries,
        },
        {
          tier: 'seen',
          title: '◎ 曾遭遇 · 尚待结契',
          subtitle: '已交锋录影，战中按 [P] 即可结契',
          entries: seenEntries,
        },
        {
          tier: 'undiscovered',
          title: '◇ 尚未遭遇 · 夜雾未知',
          subtitle: '依出没层级探查，首次交锋后解锁档案',
          entries: undiscoveredEntries,
        },
        {
          tier: 'skipped',
          title: '⊘ 已标暂略',
          subtitle: '已避开自动追寻推荐，可随时恢复',
          entries: skippedEntries,
        },
      ];

      for (const sec of sections) {
        if (sec.entries.length === 0) {
          continue;
        }
        const sectionEl = createEl('section', `nc-codex-section nc-codex-section--${sec.tier}`);
        sectionEl.dataset.codexTier = sec.tier;
        safeSetAttr(sectionEl, 'aria-label', `${sec.title}（${sec.entries.length} 种）`);

        const headEl = createEl('div', 'nc-codex-section-head');
        const titleRowEl = createEl('div', 'nc-codex-section-title-row');
        titleRowEl.appendChild(createEl('h3', 'nc-codex-section-title', sec.title));
        titleRowEl.appendChild(
          createEl('span', 'nc-codex-section-count nc-num', `${sec.entries.length} 种`),
        );
        titleRowEl.appendChild(createEl('span', 'nc-codex-section-sub', sec.subtitle));
        headEl.appendChild(titleRowEl);

        if (sec.tier === 'undiscovered' && canCollapseUndiscovered) {
          const toggleBtn = createEl(
            'button',
            'nc-btn nc-codex-section-toggle',
            hideUndiscoveredCards ? `展开未遇 (${sec.entries.length})` : '折叠未遇',
          );
          toggleBtn.type = 'button';
          toggleBtn.dataset.toggleUndiscovered = '1';
          safeSetAttr(toggleBtn, 'aria-expanded', String(!hideUndiscoveredCards));
          toggleBtn.title = hideUndiscoveredCards
            ? '展开尚未遭遇的夜雾兽影，查看其栖息层数与族系五行'
            : '暂先折叠尚未遭遇的夜雾兽影，聚焦已结契与曾遭遇目标';
          headEl.appendChild(toggleBtn);
        }

        sectionEl.appendChild(headEl);

        if (sec.tier === 'undiscovered' && hideUndiscoveredCards) {
          sectionEl.appendChild(
            createEl(
              'p',
              'nc-codex-section-collapsed-note',
              `已折叠 ${sec.entries.length} 种尚未遭遇的夜雾兽影；按层数筛选或点击「展开未遇」可随时查阅出没层级。`,
            ),
          );
        } else {
          const secGrid = createEl('div', 'nc-codex-grid');
          for (const entry of sec.entries) {
            appendCard(secGrid, entry);
          }
          sectionEl.appendChild(secGrid);
        }

        gridContainer.appendChild(sectionEl);
      }
    } else {
      gridContainer.className = 'nc-codex-grid';
      for (const entry of orderedEntries) {
        appendCard(gridContainer, entry);
      }
    }

    if (activeCardSpeciesId !== null) {
      const cardToRefocus = renderedCardButtons.find(
        (card) => card.dataset.speciesId === activeCardSpeciesId,
      );
      cardToRefocus?.focus?.();
    }

    if (pendingPortraitQueue.length > 0) {
      schedulePortraitBatch();
    }

    renderDetailPanel(selectedEntry);
  }

  // =========================================================================
  // Event Delegation & Keyboard Handling
  // =========================================================================
  const onFilterClick = (event: MouseEvent): void => {
    const btn = resolveTargetButton(event.target, 'button[data-filter-kind]', 'filterKind');
    if (!btn) {
      return;
    }
    const kind = btn.dataset.filterKind;
    const val = btn.dataset.filterValue;
    if (!kind || !val) {
      return;
    }

    if (kind === 'floor') {
      if (val === 'all' || val === '1' || val === '2' || val === '3' || val === '4' || val === '5') {
        floorFilter = val;
      }
    } else if (kind === 'clan') {
      if (val === 'all' || val === 'corrode' || val === 'seal' || val === 'echo' || val === 'ember') {
        clanFilter = val;
      }
    } else if (kind === 'element') {
      if (
        val === 'all' ||
        val === 'metal' ||
        val === 'wood' ||
        val === 'water' ||
        val === 'fire' ||
        val === 'earth'
      ) {
        elementFilter = val;
      }
    } else if (kind === 'status') {
      if (val === 'all' || val === 'bound' || val === 'unbound' || val === 'skipped') {
        statusFilter = val;
      }
    } else if (kind === 'weakness' && val === 'toggle') {
      weaknessOnly = !weaknessOnly;
    }

    renderCodexView();
    options?.onUiSound?.('focus');
  };

  const onSearchInput = (): void => {
    const nextVal = typeof searchInput.value === 'string' ? searchInput.value : '';
    if (nextVal === searchQuery) {
      return;
    }
    searchQuery = nextVal;
    searchClearBtn.hidden = searchQuery.length === 0;
    renderCodexView();
  };

  const onSearchClearClick = (): void => {
    const rawVal = typeof searchInput.value === 'string' ? searchInput.value : '';
    if (searchQuery.length === 0 && rawVal.length === 0) {
      return;
    }
    setSearchQuery('');
    renderCodexView();
    searchInput.focus?.();
    options?.onUiSound?.('focus');
  };

  const onDetailClick = (event: MouseEvent): void => {
    const btn = resolveTargetButton(event.target, 'button[data-skip-species-id]', 'skipSpeciesId');
    if (!btn) {
      return;
    }
    const spId = sanitizeControlChars(btn.dataset.skipSpeciesId ?? '').trim();
    if (spId.length === 0) {
      return;
    }
    if (skippedSpeciesIds.has(spId)) {
      skippedSpeciesIds.delete(spId);
    } else {
      if (skippedSpeciesIds.size >= MAX_SKIPPED_SPECIES) {
        return;
      }
      skippedSpeciesIds.add(spId);
    }
    if (persistSkipState) {
      saveSkippedSpecies(skippedSpeciesIds);
    }
    renderCodexView();
    const replacementSkipBtn = detailPane.querySelector?.('button[data-skip-species-id]');
    if (isHtmlButtonElement(replacementSkipBtn) && !replacementSkipBtn.disabled) {
      replacementSkipBtn.focus?.();
    } else {
      closeBtn.focus?.();
    }
    options?.onUiSound?.('confirm');
  };

  const onGridClick = (event: MouseEvent): void => {
    const resetBtn = resolveTargetButton(event.target, 'button[data-reset-filters]', 'resetFilters');
    if (resetBtn) {
      floorFilter = 'all';
      clanFilter = 'all';
      elementFilter = 'all';
      statusFilter = 'all';
      weaknessOnly = false;
      setSearchQuery('');
      renderCodexView();
      const focusTarget = renderedCardButtons[0] ?? searchInput;
      focusTarget.focus?.();
      options?.onUiSound?.('focus');
      return;
    }
    const toggleBtn = resolveTargetButton(
      event.target,
      'button[data-toggle-undiscovered]',
      'toggleUndiscovered',
    );
    if (toggleBtn) {
      undiscoveredCollapsed = !undiscoveredCollapsed;
      renderCodexView();
      const replacementToggle = gridContainer.querySelector?.('button[data-toggle-undiscovered]');
      if (isHtmlButtonElement(replacementToggle)) {
        replacementToggle.focus?.();
      }
      options?.onUiSound?.('focus');
      return;
    }
    const card = resolveTargetButton(event.target, 'button[data-species-id]', 'speciesId');
    if (!card) {
      return;
    }
    const speciesId = card.dataset.speciesId ?? null;
    if (!speciesId || speciesId === selectedSpeciesId) {
      return;
    }
    selectedSpeciesId = speciesId;
    syncSelectedCardInPlace();
    options?.onUiSound?.('focus');
  };

  const onBackdropClick = (event: MouseEvent): void => {
    if (event.target === backdrop) {
      close();
    }
  };

  const onCloseBtnClick = (): void => {
    close();
  };

  const onGuideLocateClick = (): void => {
    const targetId = currentCodex ? (resolvePreferredNextTarget(currentCodex)?.speciesId ?? null) : null;
    if (!targetId) {
      return;
    }
    floorFilter = 'all';
    clanFilter = 'all';
    elementFilter = 'all';
    weaknessOnly = false;
    setSearchQuery('');
    undiscoveredCollapsed = false;
    if (statusFilter === 'bound' || statusFilter === 'skipped') {
      statusFilter = 'all';
    }
    selectedSpeciesId = targetId;
    renderCodexView();
    const targetCard = renderedCardButtons.find((card) => card.dataset.speciesId === targetId);
    const hostMotion = container.dataset?.ncMotion;
    const parentEl = backdrop.parentElement;
    const reduced =
      hostMotion === 'reduced'
        ? true
        : hostMotion === 'full'
          ? false
          : safeHasClass(parentEl, 'nc-motion--full')
            ? false
            : safeHasClass(parentEl, 'nc-motion--reduced')
              ? true
              : resolveEffectiveMotionMode(
                  options?.persistSkipState === false ? null : loadStoredMotionMode(),
                  detectOsReducedMotion(),
                ) === 'reduced';
    targetCard?.scrollIntoView?.({
      block: 'nearest',
      behavior: reduced ? 'auto' : 'smooth',
    });
    options?.onUiSound?.('confirm');
  };

  const onGuideMissingClick = (): void => {
    statusFilter = statusFilter === 'unbound' ? 'all' : 'unbound';
    renderCodexView();
    options?.onUiSound?.('focus');
  };

  const resolveGridArrowTarget = (
    cards: readonly HTMLButtonElement[],
    curIdx: number,
    key: 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown' | 'Home' | 'End',
  ): HTMLButtonElement | null => {
    if (cards.length === 0) {
      return null;
    }
    if (key === 'Home') {
      return cards[0] ?? null;
    }
    if (key === 'End') {
      return cards[cards.length - 1] ?? null;
    }
    const safeIdx = curIdx >= 0 ? curIdx : 0;
    if (key === 'ArrowLeft') {
      return cards[Math.max(0, safeIdx - 1)] ?? null;
    }
    if (key === 'ArrowRight') {
      return cards[Math.min(cards.length - 1, safeIdx + 1)] ?? null;
    }

    // Geometric row navigation handles multi-section Codex grids (已结契 / 曾遭遇 / 尚未遭遇) seamlessly.
    // Cache card centers lazily on first arrow press so repeated ArrowUp/ArrowDown never triggers O(N) reflows.
    if (cachedCardGeometry === null || cachedCardGeometrySource !== cards) {
      const curBtn = cards[safeIdx];
      const curRect = curBtn?.getBoundingClientRect?.();
      if (!curBtn || !curRect || curRect.width <= 0 || curRect.height <= 0) {
        // Fallback for headless mock DOM without layout geometry
        const stepStride = 5;
        const nextIdx =
          key === 'ArrowDown'
            ? Math.min(cards.length - 1, safeIdx + stepStride)
            : Math.max(0, safeIdx - stepStride);
        return cards[nextIdx] ?? null;
      }
      const measured: CachedCardGeometry[] = new Array<CachedCardGeometry>(cards.length);
      for (let i = 0; i < cards.length; i += 1) {
        const cand = cards[i]!;
        const r = i === safeIdx ? curRect : cand.getBoundingClientRect?.();
        if (r && r.width > 0 && r.height > 0) {
          measured[i] = {
            card: cand,
            cx: r.left + r.width * 0.5,
            cy: r.top + r.height * 0.5,
            height: r.height,
          };
        } else {
          measured[i] = { card: cand, cx: 0, cy: 0, height: 0 };
        }
      }
      cachedCardGeometry = measured;
      cachedCardGeometrySource = cards;
    }

    const curGeom = cachedCardGeometry[safeIdx];
    if (curGeom && curGeom.height > 0) {
      const goingDown = key === 'ArrowDown';
      let bestRowDist = Number.POSITIVE_INFINITY;
      let bestColDist = Number.POSITIVE_INFINITY;
      let bestCard: HTMLButtonElement | null = null;
      for (let i = 0; i < cachedCardGeometry.length; i += 1) {
        if (i === safeIdx) {
          continue;
        }
        const candGeom = cachedCardGeometry[i];
        if (!candGeom || candGeom.height <= 0) {
          continue;
        }
        const dy = candGeom.cy - curGeom.cy;
        if (goingDown ? dy <= curGeom.height * 0.45 : dy >= -curGeom.height * 0.45) {
          continue;
        }
        const absDy = Math.abs(dy);
        const absDx = Math.abs(candGeom.cx - curGeom.cx);
        if (absDy < bestRowDist - 12 || (Math.abs(absDy - bestRowDist) <= 12 && absDx < bestColDist)) {
          bestRowDist = absDy;
          bestColDist = absDx;
          bestCard = candGeom.card;
        }
      }
      if (bestCard !== null) {
        return bestCard;
      }
      return curGeom.card;
    }

    // Fallback for headless mock DOM without layout geometry
    const stepStride = 5;
    const nextIdx =
      key === 'ArrowDown'
        ? Math.min(cards.length - 1, safeIdx + stepStride)
        : Math.max(0, safeIdx - stepStride);
    return cards[nextIdx] ?? null;
  };

  const isEditableElement = (target: unknown): boolean => {
    if (target === searchInput) {
      return true;
    }
    if (!isHtmlElement(target)) {
      return false;
    }
    const tag = typeof target.tagName === 'string' ? target.tagName.toUpperCase() : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      return true;
    }
    return target.isContentEditable === true;
  };

  const onWindowKeyDown = (event: KeyboardEvent): void => {
    if (!openState || destroyed || event.defaultPrevented) {
      return;
    }
    if (event.isComposing === true || event.key === 'Process') {
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      const rawVal = typeof searchInput.value === 'string' ? searchInput.value : '';
      if (searchQuery.length > 0 || rawVal.length > 0) {
        const prevActive = typeof document !== 'undefined' ? document.activeElement : null;
        setSearchQuery('');
        renderCodexView();
        if (
          prevActive === searchClearBtn ||
          (isDomNode(prevActive) &&
            (!safeContains(modal, prevActive) ||
              (isHtmlElement(prevActive) && prevActive.hidden)))
        ) {
          searchInput.focus?.();
        }
        options?.onUiSound?.('focus');
        return;
      }
      if (!event.repeat) {
        close();
      }
      return;
    }
    if (
      event.key === '/' &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey
    ) {
      const currentActive = typeof document !== 'undefined' ? document.activeElement : null;
      if (isEditableElement(currentActive) || isEditableElement(event.target)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      searchInput.focus?.();
      searchInput.select?.();
      return;
    }
    if (
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      (event.key === 'ArrowLeft' ||
        event.key === 'ArrowRight' ||
        event.key === 'ArrowUp' ||
        event.key === 'ArrowDown' ||
        event.key === 'Home' ||
        event.key === 'End') &&
      renderedCardButtons.length > 0
    ) {
      const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
      if (isEditableElement(activeEl) || isEditableElement(event.target)) {
        return;
      }
      if (safeContains(detailPane, activeEl)) {
        return;
      }
      if ((event.key === 'Home' || event.key === 'End') && safeContains(filterBar, activeEl)) {
        return;
      }
      const curIdx = renderedCardButtons.findIndex(
        (btn) => btn.dataset.speciesId === selectedSpeciesId,
      );
      const nextCard = resolveGridArrowTarget(renderedCardButtons, curIdx, event.key);
      const nextId = nextCard?.dataset.speciesId ?? null;
      if (nextCard && nextId) {
        event.preventDefault();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        if (nextId !== selectedSpeciesId) {
          selectedSpeciesId = nextId;
          syncSelectedCardInPlace();
          options?.onUiSound?.('focus');
        }
        nextCard.focus?.();
        nextCard.scrollIntoView?.({ block: 'nearest' });
      }
      return;
    }
    if (event.key === 'Tab') {
      const focusables = getFocusableElements(modal);
      if (focusables.length === 0) {
        event.preventDefault();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        modal.focus?.();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!first || !last) {
        return;
      }
      const active = typeof document !== 'undefined' ? document.activeElement : null;
      const insideModal = safeContains(modal, active);
      if (event.shiftKey) {
        if (!insideModal || active === first || active === modal) {
          event.preventDefault();
          event.stopPropagation?.();
          event.stopImmediatePropagation?.();
          last.focus?.();
        } else {
          event.stopPropagation?.();
          event.stopImmediatePropagation?.();
        }
      } else if (!insideModal || active === last) {
        event.preventDefault();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        first.focus?.();
      } else {
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
      }
    }
  };

  filterBar.addEventListener?.('click', onFilterClick);
  searchInput.addEventListener?.('input', onSearchInput);
  searchClearBtn.addEventListener?.('click', onSearchClearClick);
  gridContainer.addEventListener?.('click', onGridClick);
  detailPane.addEventListener?.('click', onDetailClick);
  backdrop.addEventListener?.('click', onBackdropClick);
  closeBtn.addEventListener?.('click', onCloseBtnClick);
  guideLocateBtn.addEventListener?.('click', onGuideLocateClick);
  guideMissingBtn.addEventListener?.('click', onGuideMissingClick);
  detailPane.addEventListener?.('scroll', queueDetailScrollCue, { passive: true });
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('resize', onWindowResize);
    window.addEventListener('keydown', onWindowKeyDown, true);
  }

  container.appendChild(backdrop);

  // =========================================================================
  // Controller API
  // =========================================================================
  function computeCodexSignature(
    codex: CodexView,
    safeEntries: readonly CodexEntryView[],
  ): string {
    const boundSpeciesCount = safeBoundedInt(
      getOwnProp(codex, 'boundSpeciesCount'),
      0,
      MAX_CODEX_COUNT,
    );
    const totalSpecies = safeBoundedInt(getOwnProp(codex, 'totalSpecies'), 0, MAX_CODEX_COUNT);
    const discoveredCount = safeBoundedInt(
      getOwnProp(codex, 'discoveredCount'),
      0,
      MAX_CODEX_COUNT,
    );
    const completionPct = clampPct(safeBoundedInt(getOwnProp(codex, 'completionPct'), 0, 100));
    const globalBonus = safeOwnTrimmedString(codex, 'globalBonusSummary');
    const safeNextTarget = resolveSafeNextTarget(getOwnProp(codex, 'nextTarget'));

    const headerSig = [
      String(boundSpeciesCount),
      String(totalSpecies),
      String(discoveredCount),
      String(completionPct),
      globalBonus,
      safeNextTarget !== null ? '1' : '0',
      safeNextTarget?.speciesId ?? '',
      safeNextTarget?.floorLabel ?? '',
      safeNextTarget?.summary ?? '',
    ].join(SIG_FIELD);

    const groups: string[] = [headerSig];

    for (let i = 0; i < safeEntries.length; i += 1) {
      const e = safeEntries[i]!;
      const speciesId = getSafeEntrySpeciesId(e);
      const discovered = getSafeEntryDiscovered(e);
      const boundCount = getSafeEntryBoundCount(e);
      const safeClan = resolveSafeClanId(getOwnProp(e, 'clan')) ?? '';
      const safeElement = resolveSafeElementId(getOwnProp(e, 'element')) ?? '';
      const safeRarity = resolveSafeRarity(getOwnProp(e, 'rarity')) ?? '';
      const habitatLabel = safeOwnTrimmedString(e, 'habitatLabel');
      const bondHint = safeOwnTrimmedString(e, 'bondHint');
      const lore = safeOwnTrimmedString(e, 'lore');
      const playstyleTip = safeOwnTrimmedString(e, 'playstyleTip');
      const weaknessNote = safeOwnTrimmedString(e, 'weaknessNote');
      const nameSig = safeOwnTrimmedString(e, 'name');
      const safeMinFloor = getSafeEntryMinFloor(e);
      const minFloorSig = safeMinFloor !== null ? String(safeMinFloor) : '';
      const baseStats = getSafeEntryBaseStats(e);

      const scalarBlock = [
        speciesId,
        nameSig,
        safeClan,
        safeElement,
        safeRarity,
        discovered ? '1' : '0',
        String(boundCount),
        minFloorSig,
        habitatLabel,
        bondHint,
        lore,
        playstyleTip,
        weaknessNote,
        baseStats !== null ? '1' : '0',
        baseStats !== null ? String(baseStats.maxHp) : '',
        baseStats !== null ? String(baseStats.atk) : '',
        baseStats !== null ? String(baseStats.def) : '',
        baseStats !== null ? String(baseStats.spd) : '',
      ].join(SIG_FIELD);

      const floors = getSafeEntryFloors(e);
      const floorsBlock = [String(floors.length), ...floors.map((f) => String(f))].join(SIG_FIELD);

      const affixes = getSafeEntryAffixes(e);
      const affixFields: string[] = [String(affixes.length)];
      for (let j = 0; j < affixes.length; j += 1) {
        const a = affixes[j]!;
        affixFields.push(a.id, a.polarity ?? '', a.name, a.summary);
      }
      const affixesBlock = affixFields.join(SIG_FIELD);

      const skills = getSafeEntrySkills(e);
      const skillFields: string[] = [String(skills.length)];
      for (let j = 0; j < skills.length; j += 1) {
        const s = skills[j]!;
        skillFields.push(s.id, s.name, s.trigger, s.costTag, s.rowTarget, s.description);
      }
      const skillsBlock = skillFields.join(SIG_FIELD);

      groups.push([scalarBlock, floorsBlock, affixesBlock, skillsBlock].join(SIG_RECORD));
    }

    return groups.join(SIG_GROUP);
  }

  function pruneBoundFromSkipped(safeEntries: readonly CodexEntryView[]): boolean {
    let pruned = false;
    for (let i = 0; i < safeEntries.length; i += 1) {
      const e = safeEntries[i]!;
      const spId = getSafeEntrySpeciesId(e);
      if (getSafeEntryBoundCount(e) > 0 && spId.length > 0 && skippedSpeciesIds.delete(spId)) {
        pruned = true;
      }
    }
    if (pruned && persistSkipState) {
      saveSkippedSpecies(skippedSpeciesIds);
    }
    return pruned;
  }

  function open(codex: CodexView): void {
    if (destroyed || !isPlainRecord(codex)) {
      return;
    }
    const wasClosed = !openState;
    const safeEntries = getSafeCodexEntries(codex);
    const pruned = pruneBoundFromSkipped(safeEntries);
    const nextSig = computeCodexSignature(codex, safeEntries);
    const codexChanged = pruned || nextSig !== lastCodexSignature;
    currentCodex = codex;
    if (wasClosed) {
      const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
      previouslyFocused = isHtmlElement(activeEl) ? activeEl : null;
      openState = true;
      backdrop.hidden = false;
      invalidateCardGeometryCache();
    }
    if (lastCodexSignature === '' || codexChanged) {
      lastCodexSignature = nextSig;
      renderCodexView(safeEntries);
    } else if (wasClosed) {
      resumePendingRenderedPortraits();
      scheduleDetailScrollCue();
    }
    const postActiveEl = typeof document !== 'undefined' ? document.activeElement : null;
    const focusInsideModal = safeContains(modal, postActiveEl);
    if (wasClosed || !focusInsideModal) {
      closeBtn.focus?.();
    }
  }

  function update(codex: CodexView): void {
    if (destroyed || !isPlainRecord(codex)) {
      return;
    }
    const safeEntries = getSafeCodexEntries(codex);
    const pruned = pruneBoundFromSkipped(safeEntries);
    currentCodex = codex;
    if (!openState) {
      if (pruned) {
        lastCodexSignature = '';
      }
      return;
    }
    const nextSig = computeCodexSignature(codex, safeEntries);
    if (pruned || nextSig !== lastCodexSignature) {
      lastCodexSignature = nextSig;
      renderCodexView(safeEntries);
    }
  }

  function close(): void {
    if (destroyed || !openState) {
      return;
    }
    openState = false;
    invalidateCardGeometryCache();
    cancelPortraitBatchRaf();
    cancelDetailScrollRaf();
    backdrop.hidden = true;
    if (previouslyFocused && previouslyFocused.isConnected) {
      previouslyFocused.focus?.();
    }
    previouslyFocused = null;
    onClose?.();
  }

  function isOpen(): boolean {
    return openState;
  }

  function destroy(): void {
    if (destroyed) {
      return;
    }
    destroyed = true;
    openState = false;
    previouslyFocused = null;
    currentCodex = null;
    filterBar.removeEventListener?.('click', onFilterClick);
    searchInput.removeEventListener?.('input', onSearchInput);
    searchClearBtn.removeEventListener?.('click', onSearchClearClick);
    gridContainer.removeEventListener?.('click', onGridClick);
    detailPane.removeEventListener?.('click', onDetailClick);
    backdrop.removeEventListener?.('click', onBackdropClick);
    closeBtn.removeEventListener?.('click', onCloseBtnClick);
    guideLocateBtn.removeEventListener?.('click', onGuideLocateClick);
    guideMissingBtn.removeEventListener?.('click', onGuideMissingClick);
    detailPane.removeEventListener?.('scroll', queueDetailScrollCue);
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('resize', onWindowResize);
      window.removeEventListener('keydown', onWindowKeyDown, true);
    }
    cancelPortraitBatchRaf();
    cancelDetailScrollRaf();
    releaseCanvases(detailCanvases);
    detailCanvases = [];
    for (const cachedCard of cardCacheBySpecies.values()) {
      releaseCanvases(cachedCard.canvases);
    }
    cardCacheBySpecies.clear();
    renderedCardButtons = [];
    invalidateCardGeometryCache();
    lastSkillCardEl = null;
    safeClearChildren(detailPane);
    safeClearChildren(gridContainer);
    if (typeof backdrop.remove === 'function') {
      backdrop.remove();
    } else if (backdrop.parentNode && typeof backdrop.parentNode.removeChild === 'function') {
      backdrop.parentNode.removeChild(backdrop);
    }
  }

  return { open, update, close, isOpen, destroy };
}
