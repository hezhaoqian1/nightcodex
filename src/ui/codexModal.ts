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
import { drawCreature, releaseCreatureContextCache } from '../render/creatures';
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
import type {
  AffixView,
  CodexBaseStatsView,
  CodexEntryView,
  CodexNextTargetView,
  CodexSkillSummaryView,
  CodexView,
} from './viewModel';

export interface CodexModalController {
  open(codex: CodexView): void;
  /** Non-blocking frame-sliced idle prewarm while closed so first open() hits the warm path. */
  prewarm(codex: CodexView): void;
  /** Cancels any in-flight prewarm rAF slices without discarding an already-completed warm cache. */
  cancelPrewarm?(): void;
  update(codex: CodexView): void;
  close(): void;
  isOpen(): boolean;
  destroy(): void;
  /** Immediately releases cached card/detail DOM nodes & canvas backing stores while closed. */
  releaseClosedCache?(): void;
}

type ClanFilter = 'all' | ClanId;
type ElementFilter = 'all' | ElementId;
type FloorFilter = 'all' | '1' | '2' | '3' | '4' | '5';
type StatusFilter = 'all' | 'bound' | 'unbound' | 'skipped';

const SKIP_STORAGE_KEY = 'nightcodex.codex_skip.v1';
const CODEX_OPEN_IMMEDIATE_CARDS = 24;
const CODEX_SYNC_PORTRAIT_LIMIT = 20;
const CODEX_DEFERRED_PORTRAIT_BATCH_SIZE = 10;
const CODEX_PREWARM_BATCH_SIZE = 8;
const CODEX_CLOSED_RELEASE_DELAY_MS = 1500;
const MAX_CODEX_ENTRIES = 512;
const MAX_CODEX_AFFIXES = 16;
const MAX_CODEX_SKILLS = 16;
const MAX_CODEX_FLOORS = 16;
const MAX_SKIP_STORAGE_IDS = 512;
const EMPTY_STRING_ARRAY: readonly string[] = Object.freeze([]);
const SAFE_PROP_THREW = Symbol('SAFE_PROP_THREW');

function isSafeRecord(value: unknown): value is Record<string, unknown> {
  if (value == null || typeof value !== 'object') {
    return false;
  }
  try {
    return !Array.isArray(value);
  } catch {
    return false;
  }
}

function isSafeArray(value: unknown): value is readonly unknown[] {
  if (value == null || typeof value !== 'object') {
    return false;
  }
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
}

function safeBoundedLength(arr: readonly unknown[], maxLen: number): number {
  try {
    const raw = arr.length;
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
      return 0;
    }
    return raw > maxLen ? maxLen : Math.floor(raw);
  } catch {
    return 0;
  }
}

function readPropStrict(obj: unknown, key: string): unknown {
  try {
    return (obj as Record<string, unknown>)[key];
  } catch {
    return SAFE_PROP_THREW;
  }
}

function safeProp<T>(obj: unknown, key: string, fallback: T): T {
  const val = readPropStrict(obj, key);
  return val === SAFE_PROP_THREW ? fallback : (val as T);
}

function safeFiniteNumberProp(obj: unknown, key: string, fallback: number): number {
  const val = readPropStrict(obj, key);
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function safeStringProp(obj: unknown, key: string, fallback: string): string {
  const val = readPropStrict(obj, key);
  return typeof val === 'string' ? val : fallback;
}

function safeHasIndex(arr: readonly unknown[], index: number): boolean {
  try {
    return Object.prototype.hasOwnProperty.call(arr, index);
  } catch {
    return false;
  }
}

function normalizeCodexSnapshot(raw: CodexView): CodexView | null {
  if (!isSafeRecord(raw)) {
    return null;
  }
  const rawEntriesProbe = readPropStrict(raw, 'entries');
  if (rawEntriesProbe === SAFE_PROP_THREW) {
    return null;
  }
  const entries: CodexEntryView[] = [];
  if (isSafeArray(rawEntriesProbe)) {
    const entryLimit = safeBoundedLength(rawEntriesProbe, MAX_CODEX_ENTRIES);
    for (let i = 0; i < entryLimit; i += 1) {
      if (!safeHasIndex(rawEntriesProbe, i)) {
        continue;
      }
      const rawEntry = readPropStrict(rawEntriesProbe, String(i));
      if (rawEntry === SAFE_PROP_THREW || !isSafeRecord(rawEntry)) {
        continue;
      }
      const speciesId = safeProp<unknown>(rawEntry, 'speciesId', '');
      if (typeof speciesId !== 'string' || speciesId.length === 0) {
        continue;
      }
      const rawAffixes = safeProp<unknown>(rawEntry, 'signatureAffixes', undefined);
      const signatureAffixes: AffixView[] = [];
      if (isSafeArray(rawAffixes)) {
        const affixLimit = safeBoundedLength(rawAffixes, MAX_CODEX_AFFIXES);
        for (let j = 0; j < affixLimit; j += 1) {
          if (!safeHasIndex(rawAffixes, j)) {
            continue;
          }
          const rawAffix = readPropStrict(rawAffixes, String(j));
          if (rawAffix === SAFE_PROP_THREW || !isSafeRecord(rawAffix)) {
            continue;
          }
          const id = safeProp<unknown>(rawAffix, 'id', '');
          const name = safeProp<unknown>(rawAffix, 'name', '');
          const summary = safeProp<unknown>(rawAffix, 'summary', '');
          const polarity = safeProp<unknown>(rawAffix, 'polarity', 'positive');
          signatureAffixes.push({
            id: typeof id === 'string' ? id : '',
            name: typeof name === 'string' ? name : '',
            summary: typeof summary === 'string' ? summary : '',
            polarity:
              polarity === 'positive' || polarity === 'tradeoff' || polarity === 'cursed'
                ? polarity
                : 'positive',
          });
        }
      }
      const rawSkills = safeProp<unknown>(rawEntry, 'skills', undefined);
      let skills: CodexSkillSummaryView[] | undefined;
      if (isSafeArray(rawSkills)) {
        const list: CodexSkillSummaryView[] = [];
        const skillLimit = safeBoundedLength(rawSkills, MAX_CODEX_SKILLS);
        for (let j = 0; j < skillLimit; j += 1) {
          if (!safeHasIndex(rawSkills, j)) {
            continue;
          }
          const rawSkill = readPropStrict(rawSkills, String(j));
          if (rawSkill === SAFE_PROP_THREW || !isSafeRecord(rawSkill)) {
            continue;
          }
          const id = safeProp<unknown>(rawSkill, 'id', '');
          const name = safeProp<unknown>(rawSkill, 'name', '');
          const trigger = safeProp<unknown>(rawSkill, 'trigger', 'active');
          const costTag = safeProp<unknown>(rawSkill, 'costTag', undefined);
          const rowTarget = safeProp<unknown>(rawSkill, 'rowTarget', undefined);
          const description = safeProp<unknown>(rawSkill, 'description', '');
          list.push({
            id: typeof id === 'string' ? id : '',
            name: typeof name === 'string' ? name : '',
            trigger: trigger === 'passive' ? 'passive' : 'active',
            ...(typeof costTag === 'string' || costTag === null ? { costTag } : {}),
            ...(rowTarget === 'front' || rowTarget === 'back' ? { rowTarget } : {}),
            description: typeof description === 'string' ? description : '',
          });
        }
        skills = list;
      }
      const rawFloors = safeProp<unknown>(rawEntry, 'floors', undefined);
      let floors: number[] | undefined;
      if (isSafeArray(rawFloors)) {
        const list: number[] = [];
        const floorLimit = safeBoundedLength(rawFloors, MAX_CODEX_FLOORS);
        for (let j = 0; j < floorLimit; j += 1) {
          if (!safeHasIndex(rawFloors, j)) {
            continue;
          }
          const fVal = readPropStrict(rawFloors, String(j));
          if (typeof fVal === 'number' && Number.isFinite(fVal)) {
            list.push(fVal);
          }
        }
        floors = list;
      }
      const rawStats = safeProp<unknown>(rawEntry, 'baseStats', undefined);
      let baseStats: CodexBaseStatsView | undefined;
      if (isSafeRecord(rawStats)) {
        baseStats = {
          maxHp: safeFiniteNumberProp(rawStats, 'maxHp', 0),
          atk: safeFiniteNumberProp(rawStats, 'atk', 0),
          def: safeFiniteNumberProp(rawStats, 'def', 0),
          spd: safeFiniteNumberProp(rawStats, 'spd', 0),
        };
      }
      const rawName = safeProp<unknown>(rawEntry, 'name', '');
      const rawClan = safeStringProp(rawEntry, 'clan', '');
      const rawElement = safeStringProp(rawEntry, 'element', '');
      const rawRarity = safeStringProp(rawEntry, 'rarity', 'common');
      const rawLore = safeProp<unknown>(rawEntry, 'lore', '');
      const rawBondHint = safeProp<unknown>(rawEntry, 'bondHint', null);
      const rawHabitat = safeProp<unknown>(rawEntry, 'habitatLabel', undefined);
      const rawMinFloor = safeProp<unknown>(rawEntry, 'minFloor', undefined);
      const rawPlaystyle = safeProp<unknown>(rawEntry, 'playstyleTip', undefined);
      const rawWeakness = safeProp<unknown>(rawEntry, 'weaknessNote', undefined);
      entries.push({
        speciesId,
        name: typeof rawName === 'string' ? rawName : '',
        clan: rawClan as CodexEntryView['clan'],
        element: rawElement as CodexEntryView['element'],
        discovered: Boolean(safeProp<unknown>(rawEntry, 'discovered', false)),
        boundCount: safeFiniteNumberProp(rawEntry, 'boundCount', 0),
        rarity: rawRarity as CodexEntryView['rarity'],
        lore: typeof rawLore === 'string' ? rawLore : '',
        signatureAffixes,
        bondHint: typeof rawBondHint === 'string' ? rawBondHint : null,
        ...(typeof rawMinFloor === 'number' && Number.isFinite(rawMinFloor)
          ? { minFloor: rawMinFloor }
          : {}),
        ...(floors !== undefined ? { floors } : {}),
        ...(typeof rawHabitat === 'string' ? { habitatLabel: rawHabitat } : {}),
        ...(baseStats !== undefined ? { baseStats } : {}),
        ...(skills !== undefined ? { skills } : {}),
        ...(typeof rawPlaystyle === 'string' ? { playstyleTip: rawPlaystyle } : {}),
        ...(typeof rawWeakness === 'string' ? { weaknessNote: rawWeakness } : {}),
      });
    }
  }
  const rawNextTarget = safeProp<unknown>(raw, 'nextTarget', null);
  let nextTarget: CodexNextTargetView | null = null;
  if (isSafeRecord(rawNextTarget)) {
    const ntSpeciesId = safeProp<unknown>(rawNextTarget, 'speciesId', '');
    const ntFloorLabel = safeProp<unknown>(rawNextTarget, 'floorLabel', '');
    const ntSummary = safeProp<unknown>(rawNextTarget, 'summary', '');
    if (typeof ntSpeciesId === 'string' && ntSpeciesId.length > 0) {
      nextTarget = {
        speciesId: ntSpeciesId,
        floorLabel: typeof ntFloorLabel === 'string' ? ntFloorLabel : '',
        summary: typeof ntSummary === 'string' ? ntSummary : '',
      };
    }
  }
  const rawBonusSummary = safeProp<unknown>(raw, 'globalBonusSummary', '');
  const rawBonusPct = safeProp<unknown>(raw, 'globalBonusPct', undefined);
  return {
    totalSpecies: safeFiniteNumberProp(raw, 'totalSpecies', entries.length),
    discoveredCount: safeFiniteNumberProp(raw, 'discoveredCount', 0),
    boundSpeciesCount: safeFiniteNumberProp(raw, 'boundSpeciesCount', 0),
    completionPct: safeFiniteNumberProp(raw, 'completionPct', 0),
    globalBonusSummary: typeof rawBonusSummary === 'string' ? rawBonusSummary : '',
    ...(typeof rawBonusPct === 'number' && Number.isFinite(rawBonusPct)
      ? { globalBonusPct: rawBonusPct }
      : {}),
    nextTarget,
    entries,
  };
}

const CLAN_TACTICAL_ROLES: Readonly<Record<ClanId, { readonly short: string; readonly full: string }>> = {
  corrode: { short: '侵蚀·削甲', full: '持续侵蚀损血并削弱护甲，适合拉长回合消耗' },
  seal: { short: '叠印·厚盾', full: '叠加刻印降低敌速并筑盾反制，适合稳健控场' },
  echo: { short: '蓄鸣·先手', full: '高速抢先手并积蓄回合末追加回响，适合节奏压制' },
  ember: { short: '燃血·爆发', full: '以气血或薪火换取凌厉重创，适合速决破阵' },
};

const FLOOR_FILTER_OPTIONS: readonly { readonly value: FloorFilter; readonly label: string }[] = [
  { value: 'all', label: '全部' },
  { value: '1', label: '1层' },
  { value: '2', label: '2层' },
  { value: '3', label: '3层' },
  { value: '4', label: '4层' },
  { value: '5', label: '5层' },
];

const CLAN_FILTER_OPTIONS: readonly { readonly value: ClanFilter; readonly label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'corrode', label: '蚀渊' },
  { value: 'seal', label: '刻印' },
  { value: 'echo', label: '幽鸣' },
  { value: 'ember', label: '残薪' },
];

const ELEMENT_FILTER_OPTIONS: readonly { readonly value: ElementFilter; readonly label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'metal', label: '金' },
  { value: 'wood', label: '木' },
  { value: 'water', label: '水' },
  { value: 'fire', label: '火' },
  { value: 'earth', label: '土' },
];

const STATUS_FILTER_OPTIONS: readonly { readonly value: StatusFilter; readonly label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'bound', label: '已结契' },
  { value: 'unbound', label: '待追寻' },
  { value: 'skipped', label: '已暂略' },
];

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

const NON_WEAKNESS_DESC_SKILL_IDS: ReadonlySet<string> = new Set(['corrode_dissolve']);

const UNKNOWN_CLAN_META = { name: '未知族系', short: '未', motif: '' } as const;
const UNKNOWN_CLAN_ROLE = { short: '未知定位', full: '未知族系特性' } as const;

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
  if (
    typeof polarity === 'string' &&
    Object.prototype.hasOwnProperty.call(POLARITY_LABELS, polarity)
  ) {
    return POLARITY_LABELS[polarity as keyof typeof POLARITY_LABELS];
  }
  return '词条';
}

function getSafeCodexEntries(codex: CodexView | null | undefined): readonly CodexEntryView[] {
  if (!isSafeRecord(codex)) {
    return [];
  }
  const rawEntries = safeProp<unknown>(codex, 'entries', undefined);
  if (!isSafeArray(rawEntries)) {
    return [];
  }
  const out: CodexEntryView[] = [];
  const limit = safeBoundedLength(rawEntries, MAX_CODEX_ENTRIES);
  for (let i = 0; i < limit; i += 1) {
    if (!safeHasIndex(rawEntries, i)) {
      continue;
    }
    const e = readPropStrict(rawEntries, String(i));
    if (e === SAFE_PROP_THREW || !isSafeRecord(e)) {
      continue;
    }
    const spId = safeProp<unknown>(e, 'speciesId', '');
    if (typeof spId === 'string' && spId.length > 0) {
      out.push(e as unknown as CodexEntryView);
    }
  }
  return out;
}

function entryHasWeaknessSkill(entry: CodexEntryView): boolean {
  const revealed = entry.discovered || safeInt(entry.boundCount, 0) > 0;
  if (!revealed || !Array.isArray(entry.skills) || entry.skills.length === 0) {
    return false;
  }
  return entry.skills.some((sk) => {
    if (sk == null || sk.trigger !== 'active') {
      return false;
    }
    if (NON_WEAKNESS_DESC_SKILL_IDS.has(sk.id)) {
      return false;
    }
    return (
      sk.id === 'probe_weakness' ||
      (typeof sk.description === 'string' && sk.description.includes('虚弱'))
    );
  });
}

const MAX_CODEX_TRIM_SCAN = 1024;
const MAX_CODEX_QUERY_LEN = 128;
const MAX_CODEX_HABITAT_LEN = 128;
const MAX_CODEX_TIP_LEN = 512;
const MAX_CODEX_LORE_LEN = 2048;
const MAX_CODEX_FLOOR_SEGS = 16;

function isCodexWsCode(code: number): boolean {
  return (
    code === 32 ||
    code === 9 ||
    code === 10 ||
    code === 13 ||
    code === 12 ||
    code === 11 ||
    code === 0xa0 ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

function boundedCodexTrim(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string' || raw.length === 0) return '';
  const scanLimit = Math.min(raw.length, MAX_CODEX_TRIM_SCAN);
  let start = 0;
  while (start < scanLimit && isCodexWsCode(raw.charCodeAt(start))) {
    start += 1;
  }
  if (start >= scanLimit) return '';
  let end = Math.min(raw.length, start + maxLen);
  while (end > start && isCodexWsCode(raw.charCodeAt(end - 1))) {
    end -= 1;
  }
  return end > start ? raw.slice(start, end) : '';
}

function boundedCodexSlice(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string' || raw.length === 0) return '';
  return raw.length > maxLen ? raw.slice(0, maxLen) : raw;
}

function extractRevealedPlaystyleTip(entry: CodexEntryView): string {
  const explicit = boundedCodexTrim(entry.playstyleTip, MAX_CODEX_TIP_LEN);
  if (explicit.length > 0) {
    return explicit;
  }
  if (typeof entry.lore !== 'string') {
    return '';
  }
  let cleanLore = boundedCodexTrim(entry.lore, MAX_CODEX_LORE_LEN);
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
  const safeQuery =
    normalizedQuery.length > MAX_CODEX_QUERY_LEN
      ? normalizedQuery.slice(0, MAX_CODEX_QUERY_LEN)
      : normalizedQuery;
  if (safeQuery.length === 0) {
    return true;
  }
  const revealed = entry.discovered || safeInt(entry.boundCount, 0) > 0;
  const clanName = getSafeClanMeta(entry.clan).name;
  const elementLabel = `${getSafeElementLabel(entry.element)}行`;
  const habitat = boundedCodexSlice(entry.habitatLabel, MAX_CODEX_HABITAT_LEN);
  const compactQuery = safeQuery.replace(/\s+/g, '');

  const matchesText = (raw: string | undefined): boolean => {
    if (typeof raw !== 'string' || raw.length === 0) {
      return false;
    }
    const bounded = raw.length > MAX_CODEX_LORE_LEN ? raw.slice(0, MAX_CODEX_LORE_LEN) : raw;
    return bounded.toLowerCase().includes(safeQuery);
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
    return '未知之兽'.includes(safeQuery);
  }

  if (matchesText(entry.name) || matchesText(extractRevealedPlaystyleTip(entry))) {
    return true;
  }

  if (Array.isArray(entry.skills)) {
    const skillLimit = Math.min(entry.skills.length, 16);
    for (let i = 0; i < skillLimit; i += 1) {
      const sk = entry.skills[i];
      if (sk != null && (matchesText(sk.name) || matchesText(sk.description))) {
        return true;
      }
    }
  }

  return false;
}

function loadSkippedSpecies(): Set<string> {
  try {
    if (typeof window === 'undefined' || window === null || !window.localStorage) {
      return new Set<string>();
    }
    const raw = window.localStorage.getItem(SKIP_STORAGE_KEY);
    if (!raw) return new Set<string>();
    const parsed: unknown = JSON.parse(raw);
    if (!isSafeArray(parsed)) return new Set<string>();
    const out = new Set<string>();
    const limit = safeBoundedLength(parsed, MAX_SKIP_STORAGE_IDS);
    for (let i = 0; i < limit; i += 1) {
      if (!safeHasIndex(parsed, i)) continue;
      const item = parsed[i];
      if (typeof item === 'string' && boundedCodexTrim(item, 128).length > 0) {
        out.add(item);
      }
    }
    return out;
  } catch {
    return new Set<string>();
  }
}

function saveSkippedSpecies(ids: ReadonlySet<string>): void {
  try {
    if (typeof window === 'undefined' || window === null || !window.localStorage) {
      return;
    }
    window.localStorage.setItem(SKIP_STORAGE_KEY, JSON.stringify(Array.from(ids)));
  } catch {
    // Ignore storage quota/privacy mode failures; skip markers still work for current session
  }
}

function entryMatchesFloor(entry: CodexEntryView, floorNum: number): boolean {
  if (Array.isArray(entry.floors) && entry.floors.length > 0) {
    return entry.floors.includes(floorNum);
  }
  const habitat = boundedCodexSlice(entry.habitatLabel, MAX_CODEX_HABITAT_LEN);
  let extractedFloors = '';
  let searchFrom = 0;
  while (searchFrom < habitat.length) {
    const diIdx = habitat.indexOf('第', searchFrom);
    if (diIdx < 0) {
      break;
    }
    const cengIdx = habitat.indexOf('层', diIdx + 1);
    if (cengIdx < 0) {
      break;
    }
    const candidate = habitat.slice(diIdx + 1, cengIdx).trim();
    if (candidate.length > 0) {
      extractedFloors = candidate;
      break;
    }
    searchFrom = cengIdx + 1;
  }
  if (extractedFloors.length > 0) {
    const rawSegments = extractedFloors.split(/[、,，]/, MAX_CODEX_FLOOR_SEGS + 1);
    const segLimit = Math.min(rawSegments.length, MAX_CODEX_FLOOR_SEGS);
    let parsedAny = false;
    for (let i = 0; i < segLimit; i += 1) {
      const seg = rawSegments[i]!.trim();
      if (seg.length === 0) continue;
      const rangeMatch = /^(\d{1,4})\s{0,4}[–\-~]\s{0,4}(\d{1,4})$/.exec(seg);
      if (rangeMatch) {
        const lo = Number.parseInt(rangeMatch[1] ?? '0', 10);
        const hi = Number.parseInt(rangeMatch[2] ?? '0', 10);
        if (Number.isFinite(lo) && Number.isFinite(hi)) {
          parsedAny = true;
          if (floorNum >= lo && floorNum <= hi) {
            return true;
          }
        }
        continue;
      }
      const singleMatch = /^(\d{1,4})$/.exec(seg);
      if (singleMatch) {
        const f = Number.parseInt(singleMatch[1] ?? '0', 10);
        if (Number.isFinite(f)) {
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
  return entry.minFloor === floorNum;
}

const MAX_CODEX_PROSE_LEN = 1024;
const MAX_CODEX_PROSE_SPANS = 16;
const CODEX_PROSE_NOWRAP_RE =
  /(?:(?:攻击|防御|速度|气血|护盾|伤害|敌意|结契率)\s{0,2}[+-]?\d{1,4}(?:\.\d{1,2})?%?[。]?|(?<!\d)[+-]?\d{1,4}(?:\.\d{1,2})?\s{0,2}(?:层|点|回合|次|名|格|步|种)|尝试结契。)/g;

function populateCodexProse(
  targetEl: HTMLElement,
  rawText: string,
  makeSpan: (text: string, className?: string) => HTMLSpanElement,
): void {
  if (rawText.length === 0 || rawText.length > MAX_CODEX_PROSE_LEN) {
    targetEl.textContent = rawText;
    return;
  }
  CODEX_PROSE_NOWRAP_RE.lastIndex = 0;
  let lastIdx = 0;
  let matched = false;
  let matchCount = 0;
  let match: RegExpExecArray | null;
  while ((match = CODEX_PROSE_NOWRAP_RE.exec(rawText)) !== null) {
    if (matchCount >= MAX_CODEX_PROSE_SPANS) {
      break;
    }
    matched = true;
    matchCount += 1;
    if (match.index > lastIdx) {
      targetEl.appendChild(makeSpan(rawText.slice(lastIdx, match.index)));
    }
    targetEl.appendChild(makeSpan(match[0], 'nc-nowrap'));
    lastIdx = match.index + match[0].length;
  }
  if (!matched) {
    targetEl.textContent = rawText;
    return;
  }
  if (lastIdx < rawText.length) {
    targetEl.appendChild(makeSpan(rawText.slice(lastIdx)));
  }
}

function formatCompactCardFloorLabel(habitatLabel: unknown): string {
  const trimmed = boundedCodexTrim(habitatLabel, MAX_CODEX_HABITAT_LEN);
  if (trimmed.length === 0) {
    return '';
  }
  if (trimmed.startsWith('第')) {
    const cengDotIdx = trimmed.indexOf('层·', 1);
    const cengIdx =
      cengDotIdx > 1
        ? cengDotIdx
        : trimmed.endsWith('层')
          ? trimmed.length - 1
          : -1;
    if (cengIdx > 1) {
      const inner = trimmed.slice(1, cengIdx).trim();
      if (inner.length > 0) {
        return `${inner.replace(/\s+/g, '')}层`;
      }
    }
  }
  return trimmed.replace(/^第\s*/, '').replace(/\s+/g, '').replace(/·镇守$/, '');
}

const POLARITY_LABELS: Readonly<Record<AffixView['polarity'], string>> = {
  positive: '▲ 增益',
  tradeoff: '◆ 权衡',
  cursed: '▼ 异变',
};

function getHiDpiRatio(): number {
  let raw = 1;
  if (typeof window !== 'undefined' && window !== null) {
    try {
      raw = window.devicePixelRatio;
    } catch {
      return 1;
    }
  }
  if (!Number.isFinite(raw) || raw <= 0) {
    return 1;
  }
  return Math.min(raw, 2);
}

function prepareCanvas(
  canvas: HTMLCanvasElement,
  cssSize: number,
  dprOverride?: number,
): CanvasRenderingContext2D | null {
  const dpr = dprOverride ?? getHiDpiRatio();
  const target = Math.max(1, Math.round(cssSize * dpr));

  if (canvas.width !== target) {
    canvas.width = target;
  }
  if (canvas.height !== target) {
    canvas.height = target;
  }
  const cssPx = `${cssSize}px`;
  if (canvas.style) {
    if (canvas.style.width !== cssPx) {
      canvas.style.width = cssPx;
    }
    if (canvas.style.height !== cssPx) {
      canvas.style.height = cssPx;
    }
  }

  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
  } catch {
    ctx = null;
  }
  if (!ctx) {
    canvas.width = 0;
    canvas.height = 0;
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

function safeInt(value: number, min = 0, fallback = min): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(min, Math.round(value));
}

const DETAIL_SIG_FIELD = '\u001f';
const DETAIL_SIG_RECORD = '\u001e';
const DETAIL_SIG_GROUP = '\u001d';

function isNodeLike(value: unknown): value is Node {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  try {
    if (typeof Node === 'function') {
      return value instanceof Node;
    }
    const candidate = value as { readonly nodeType?: unknown; readonly tagName?: unknown };
    return typeof candidate.nodeType === 'number' || typeof candidate.tagName === 'string';
  } catch {
    return false;
  }
}

function isElementLike(value: unknown): value is Element {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  try {
    if (typeof Element === 'function' && value instanceof Element) {
      return true;
    }
  } catch {
    // Ignore hostile or cross-realm Element[Symbol.hasInstance].
  }
  return isHtmlElementLike(value);
}

function isHtmlElementLike(value: unknown): value is HTMLElement {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  try {
    if (typeof HTMLElement === 'function' && value instanceof HTMLElement) {
      return true;
    }
  } catch {
    // Ignore hostile or cross-realm HTMLElement[Symbol.hasInstance].
  }
  try {
    const candidate = value as {
      readonly tagName?: unknown;
      readonly nodeType?: unknown;
    };
    return (
      (typeof candidate.tagName === 'string' && candidate.tagName.length > 0) ||
      candidate.nodeType === 1
    );
  } catch {
    return false;
  }
}

function isButtonElementLike(value: unknown): value is HTMLButtonElement {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  let tagName: string | null = null;
  try {
    const rawTag = (value as { readonly tagName?: unknown }).tagName;
    if (typeof rawTag === 'string' && rawTag.length > 0) {
      tagName = rawTag.toUpperCase();
    }
  } catch {
    tagName = null;
  }
  if (tagName !== null) {
    return tagName === 'BUTTON';
  }
  try {
    if (typeof HTMLButtonElement === 'function' && value instanceof HTMLButtonElement) {
      return true;
    }
  } catch {
    // Ignore hostile or cross-realm HTMLButtonElement[Symbol.hasInstance].
  }
  return false;
}

function getParentNodeSafe(node: unknown): unknown {
  if (node === null || node === undefined || typeof node !== 'object') {
    return null;
  }
  try {
    const parentEl = (node as { readonly parentElement?: unknown }).parentElement;
    if (parentEl !== null && parentEl !== undefined && typeof parentEl === 'object') {
      return parentEl;
    }
  } catch {
    // Fall through to parentNode.
  }
  try {
    const parent = (node as { readonly parentNode?: unknown }).parentNode;
    if (parent !== null && parent !== undefined && typeof parent === 'object') {
      return parent;
    }
  } catch {
    return null;
  }
  return null;
}

function readDataAttrSafe(el: unknown, datasetKey: string, attrName: string): string | null {
  if (el === null || el === undefined || typeof el !== 'object') {
    return null;
  }
  try {
    const ds = (el as { readonly dataset?: Record<string, unknown> | null }).dataset;
    if (ds !== null && ds !== undefined && typeof ds === 'object') {
      const val = ds[datasetKey];
      if (typeof val === 'string') {
        return val;
      }
    }
  } catch {
    // Fall through to getAttribute fallback.
  }
  try {
    const getAttr = (el as { readonly getAttribute?: unknown }).getAttribute;
    if (typeof getAttr === 'function') {
      const attrVal = (getAttr as (name: string) => unknown).call(el, attrName);
      if (typeof attrVal === 'string') {
        return attrVal;
      }
    }
  } catch {
    // Ignore hostile getAttribute.
  }
  return null;
}

function isStrictlyInsideBoundary(boundary: unknown, node: unknown): boolean {
  if (boundary === undefined || boundary === null) {
    return true;
  }
  if (node === boundary) {
    return false;
  }
  return isNodeInside(boundary as HTMLElement, node);
}

function isWalkMatchAllowedWithinBoundary(
  matched: HTMLButtonElement,
  boundary: unknown,
  hitBoundary: boolean,
): boolean {
  if (
    boundary === undefined ||
    boundary === null ||
    hitBoundary ||
    isStrictlyInsideBoundary(boundary, matched)
  ) {
    return true;
  }
  if (isNodeInside(matched, boundary)) {
    return false;
  }
  try {
    const rec = matched as {
      readonly parentNode?: unknown;
      readonly parentElement?: unknown;
      readonly isConnected?: unknown;
    };
    if (
      rec.isConnected === false ||
      rec.parentNode !== undefined ||
      rec.parentElement !== undefined
    ) {
      return false;
    }
  } catch {
    return false;
  }
  return true;
}

function findAncestorButtonWithAttr(
  target: unknown,
  selector: string,
  datasetKey: string,
  attrName: string,
  boundary?: unknown,
): HTMLButtonElement | null {
  if (target === null || target === undefined || typeof target !== 'object') {
    return null;
  }
  let cur: unknown = target;
  let hops = 0;
  let hitBoundary = false;
  let firstElementForClosest: unknown = null;
  let matchedInWalk: HTMLButtonElement | null = null;
  const seen = new Set<unknown>();
  while (cur !== null && cur !== undefined && typeof cur === 'object' && hops < 64) {
    if (seen.has(cur)) {
      break;
    }
    seen.add(cur);
    if (boundary !== undefined && cur === boundary) {
      hitBoundary = true;
      break;
    }
    if (
      matchedInWalk === null &&
      isButtonElementLike(cur) &&
      readDataAttrSafe(cur, datasetKey, attrName) !== null
    ) {
      matchedInWalk = cur;
    }
    if (firstElementForClosest === null && isElementLike(cur)) {
      firstElementForClosest = cur;
    }
    const next = getParentNodeSafe(cur);
    if (next === cur) {
      break;
    }
    cur = next;
    hops += 1;
  }
  if (matchedInWalk !== null) {
    return isWalkMatchAllowedWithinBoundary(matchedInWalk, boundary, hitBoundary)
      ? matchedInWalk
      : null;
  }
  // Only fall back to closest() for detached/stub targets whose parent chain never reached boundary.
  if (!hitBoundary && firstElementForClosest !== null) {
    try {
      const closestFn = (firstElementForClosest as { readonly closest?: unknown }).closest;
      if (typeof closestFn === 'function') {
        const matched = (closestFn as (sel: string) => unknown).call(
          firstElementForClosest,
          selector,
        );
        if (
          isButtonElementLike(matched) &&
          readDataAttrSafe(matched, datasetKey, attrName) !== null &&
          isStrictlyInsideBoundary(boundary, matched)
        ) {
          return matched;
        }
      }
    } catch {
      // Ignore hostile closest() stub.
    }
  }
  return null;
}

function findGridActionButton(
  target: unknown,
  boundary: HTMLElement,
):
  | { readonly kind: 'reset'; readonly button: HTMLButtonElement }
  | { readonly kind: 'toggle'; readonly button: HTMLButtonElement }
  | { readonly kind: 'card'; readonly button: HTMLButtonElement; readonly speciesId: string }
  | { readonly kind: 'none'; readonly hitBoundary: boolean } {
  if (target === null || target === undefined || typeof target !== 'object') {
    return { kind: 'none', hitBoundary: true };
  }
  type GridActionMatch =
    | { readonly kind: 'reset'; readonly button: HTMLButtonElement }
    | { readonly kind: 'toggle'; readonly button: HTMLButtonElement }
    | { readonly kind: 'card'; readonly button: HTMLButtonElement; readonly speciesId: string };
  const classifyButton = (candidate: unknown): GridActionMatch | null => {
    if (!isButtonElementLike(candidate)) {
      return null;
    }
    if (readDataAttrSafe(candidate, 'resetFilters', 'data-reset-filters') !== null) {
      return { kind: 'reset', button: candidate };
    }
    if (readDataAttrSafe(candidate, 'toggleUndiscovered', 'data-toggle-undiscovered') !== null) {
      return { kind: 'toggle', button: candidate };
    }
    const speciesId = readDataAttrSafe(candidate, 'speciesId', 'data-species-id');
    if (speciesId !== null) {
      return { kind: 'card', button: candidate, speciesId };
    }
    return null;
  };
  let cur: unknown = target;
  let hops = 0;
  let hitBoundary = false;
  let firstElementForClosest: unknown = null;
  let matchedInWalk: GridActionMatch | null = null;
  const seen = new Set<unknown>();
  while (cur !== null && cur !== undefined && typeof cur === 'object' && hops < 64) {
    if (seen.has(cur)) {
      break;
    }
    seen.add(cur);
    if (cur === boundary) {
      hitBoundary = true;
      break;
    }
    if (matchedInWalk === null) {
      const match = classifyButton(cur);
      if (match !== null) {
        matchedInWalk = match;
      }
    }
    if (firstElementForClosest === null && isElementLike(cur)) {
      firstElementForClosest = cur;
    }
    const next = getParentNodeSafe(cur);
    if (next === cur) {
      break;
    }
    cur = next;
    hops += 1;
  }
  if (matchedInWalk !== null) {
    return isWalkMatchAllowedWithinBoundary(matchedInWalk.button, boundary, hitBoundary)
      ? matchedInWalk
      : { kind: 'none', hitBoundary: true };
  }
  if (!hitBoundary && firstElementForClosest !== null) {
    try {
      const closestFn = (firstElementForClosest as { readonly closest?: unknown }).closest;
      if (typeof closestFn === 'function') {
        const matched = (closestFn as (sel: string) => unknown).call(
          firstElementForClosest,
          'button[data-reset-filters], button[data-toggle-undiscovered], button[data-species-id]',
        );
        if (isStrictlyInsideBoundary(boundary, matched)) {
          const match = classifyButton(matched);
          if (match !== null) {
            return match;
          }
        }
      }
    } catch {
      // Ignore hostile closest() stub.
    }
  }
  return { kind: 'none', hitBoundary };
}

function clearChildrenSafe(el: HTMLElement | null | undefined): void {
  if (el === null || el === undefined) {
    return;
  }
  try {
    if (typeof el.replaceChildren === 'function') {
      el.replaceChildren();
      return;
    }
  } catch {
    // Fall through to textContent fallback.
  }
  try {
    el.textContent = '';
  } catch {
    // Best-effort child clearing.
  }
}

function removeElementSafe(el: HTMLElement | null | undefined): void {
  if (el === null || el === undefined) {
    return;
  }
  let removed = false;
  try {
    const removeFn = (el as { readonly remove?: () => void }).remove;
    if (typeof removeFn === 'function') {
      removeFn.call(el);
      removed = el.parentNode === null || el.parentNode === undefined;
    }
  } catch {
    removed = false;
  }
  if (!removed) {
    try {
      const parent = el.parentNode;
      if (parent !== null && parent !== undefined && typeof parent.removeChild === 'function') {
        parent.removeChild(el);
      }
    } catch {
      // Best-effort DOM removal fallback.
    }
  }
}

function mountEmblemCanvasBeforeLabel(
  tagEl: HTMLSpanElement,
  canvas: HTMLCanvasElement,
  labelEl: HTMLSpanElement,
): void {
  if (typeof tagEl.insertBefore === 'function') {
    tagEl.insertBefore(canvas, labelEl);
  } else if (typeof tagEl.replaceChildren === 'function') {
    tagEl.replaceChildren(canvas, labelEl);
  } else {
    tagEl.appendChild(canvas);
  }
}

const FOCUS_NO_SCROLL_OPTIONS: FocusOptions = Object.freeze({ preventScroll: true });

interface FocusableLike {
  focus?: (options?: FocusOptions) => void;
  readonly isConnected?: boolean;
}

function isFocusableLike(value: unknown): value is FocusableLike {
  if (value === null || value === undefined || typeof value !== 'object') {
    return false;
  }
  try {
    return typeof (value as FocusableLike).focus === 'function';
  } catch {
    return false;
  }
}

function canCreateElementOnDoc(doc: Document | null | undefined): doc is Document {
  if (doc === null || doc === undefined) {
    return false;
  }
  try {
    return typeof doc.createElement === 'function';
  } catch {
    return false;
  }
}

function matchesDocRoot(doc: Document | null | undefined, value: unknown): boolean {
  if (doc === null || doc === undefined) {
    return false;
  }
  try {
    if (doc.body != null && value === doc.body) {
      return true;
    }
  } catch {
    // Continue checking documentElement.
  }
  try {
    if (doc.documentElement != null && value === doc.documentElement) {
      return true;
    }
  } catch {
    // Ignore hostile documentElement getter.
  }
  return false;
}

function isDocumentRootElement(value: unknown, fallbackDoc?: Document | null): boolean {
  if (value === null || value === undefined) {
    return false;
  }
  const liveDoc = typeof document !== 'undefined' && document !== null ? document : null;
  if (matchesDocRoot(liveDoc, value)) {
    return true;
  }
  if (fallbackDoc !== null && fallbackDoc !== undefined && fallbackDoc !== liveDoc) {
    return matchesDocRoot(fallbackDoc, value);
  }
  return false;
}

function isNodeInside(root: HTMLElement, target: unknown): boolean {
  if (target === null || target === undefined || typeof target !== 'object') {
    return false;
  }
  if (target === root) {
    return true;
  }
  if (typeof root.contains === 'function') {
    try {
      if (isNodeLike(target) || !isNodeLike(root as unknown)) {
        return root.contains(target as Node);
      }
    } catch {
      // Minimal headless stubs or cross-realm targets may not inherit DOM Node; fall back to parentNode traversal.
    }
  }
  let cur: unknown = getParentNodeSafe(target);
  let depth = 0;
  while (cur !== null && cur !== undefined && depth < 64) {
    if (cur === root) {
      return true;
    }
    const next = getParentNodeSafe(cur);
    if (next === cur) {
      break;
    }
    cur = next;
    depth += 1;
  }
  return false;
}

function focusElementSafely(target: FocusableLike | null | undefined): boolean {
  if (!isFocusableLike(target)) {
    return false;
  }
  try {
    if (target.isConnected === false) {
      return false;
    }
  } catch {
    return false;
  }
  let globalActive: unknown = null;
  if (typeof document !== 'undefined' && document !== null) {
    try {
      globalActive = document.activeElement as unknown;
      if (globalActive === target) {
        return false;
      }
    } catch {
      // Ignore hostile document.activeElement getters.
    }
  }
  if (globalActive === null || globalActive === undefined) {
    try {
      const ownerDoc = (target as { readonly ownerDocument?: Document | null }).ownerDocument;
      if (ownerDoc != null && (ownerDoc.activeElement as unknown) === target) {
        return false;
      }
    } catch {
      // Ignore hostile ownerDocument/activeElement getters.
    }
  }
  try {
    if (typeof target.focus !== 'function') {
      return false;
    }
    target.focus(FOCUS_NO_SCROLL_OPTIONS);
    return true;
  } catch {
    try {
      if (typeof target.focus !== 'function') {
        return false;
      }
      target.focus();
      return true;
    } catch {
      return false;
    }
  }
}

let nextCodexInstanceId = 1;

function getFocusableElements(root: HTMLElement): HTMLElement[] {
  if (root == null || typeof root.querySelectorAll !== 'function') {
    return [];
  }
  let nodes: ArrayLike<HTMLElement> | null = null;
  try {
    nodes = root.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
  } catch {
    // Minimal headless stubs or restricted DOM proxies may throw on querySelectorAll().
    return [];
  }
  if (nodes == null || typeof nodes.length !== 'number') {
    return [];
  }
  const result: HTMLElement[] = [];
  for (let i = 0; i < nodes.length; i += 1) {
    const el = nodes[i];
    if (!el) {
      continue;
    }
    let isHidden = false;
    try {
      isHidden = Boolean(el.hidden);
    } catch {
      continue;
    }
    if (isHidden) {
      continue;
    }
    try {
      if (typeof el.getClientRects === 'function') {
        const rects = el.getClientRects();
        if (rects != null && typeof rects.length === 'number' && rects.length <= 0) {
          continue;
        }
      }
    } catch {
      // Minimal headless stubs or restricted DOM proxies may throw on getClientRects getter/call; fall back to visible inclusion.
    }
    result.push(el);
  }
  return result;
}

function rarityLabel(rarity: CodexEntryView['rarity']): string | null {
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
  dprOverride?: number,
): void {
  const ctx = prepareCanvas(canvas, size, dprOverride);
  if (!ctx) {
    return;
  }
  const revealed = entry.discovered || safeInt(entry.boundCount, 0) > 0;
  let safeAffixIds: readonly string[] = EMPTY_STRING_ARRAY;
  if (revealed && Array.isArray(entry.signatureAffixes) && entry.signatureAffixes.length > 0) {
    const ids: string[] = [];
    for (let i = 0; i < entry.signatureAffixes.length; i += 1) {
      const a = entry.signatureAffixes[i];
      if (a != null) {
        ids.push(a.id);
      }
    }
    if (ids.length > 0) {
      safeAffixIds = ids;
    }
  }
  try {
    drawCreature(
      ctx,
      {
        speciesId: entry.speciesId,
        clan: entry.clan,
        element: entry.element,
        affixes: safeAffixIds,
        isBoss: entry.rarity === 'boss',
        undiscovered: !revealed,
        facing: 'right',
      },
      size / 2,
      size / 2,
      size,
      0,
    );
  } finally {
    releaseCreatureContextCache(ctx);
  }
}

export interface CodexModalOptions {
  readonly onUiSound?: (variant: 'focus' | 'confirm') => void;
  /** Whether skip-list changes persist to `localStorage` (false in preview/isolated sessions). */
  readonly persistSkipState?: boolean;
}

/**
 * Mounts the Codex (兽谱) modal overlay into `container` (initially closed).
 */
function readCodexPersistSkipState(options?: CodexModalOptions): boolean {
  if (options == null || typeof options !== 'object') {
    return true;
  }
  try {
    return options.persistSkipState !== false;
  } catch {
    return true;
  }
}

function emitCodexUiSound(
  options: CodexModalOptions | undefined,
  variant: 'focus' | 'confirm',
): void {
  if (options == null || typeof options !== 'object') {
    return;
  }
  try {
    const fn = options.onUiSound;
    if (typeof fn === 'function') {
      Reflect.apply(fn, options, [variant]);
    }
  } catch {
    // Ignore revoked Proxy / throwing getter on untrusted options
  }
}

export function mountCodexModal(
  container: HTMLElement,
  onClose?: () => void,
  options?: CodexModalOptions,
): CodexModalController {
  const persistSkipState = readCodexPersistSkipState(options);
  const containerOwnerDoc = (() => {
    try {
      return (container as { readonly ownerDocument?: Document | null }).ownerDocument ?? null;
    } catch {
      return null;
    }
  })();
  const ownerDoc: Document | null = canCreateElementOnDoc(containerOwnerDoc)
    ? containerOwnerDoc
    : typeof document !== 'undefined' && canCreateElementOnDoc(document)
      ? document
      : null;
  const getActiveElement = (): Element | null => {
    const liveDoc = typeof document !== 'undefined' && document !== null ? document : null;
    if (liveDoc !== null) {
      try {
        const active = liveDoc.activeElement;
        if (active != null) {
          return active;
        }
      } catch {
        // Fall through to container ownerDocument fallback.
      }
    }
    if (containerOwnerDoc !== null && containerOwnerDoc !== liveDoc) {
      try {
        return containerOwnerDoc.activeElement ?? null;
      } catch {
        return null;
      }
    }
    return null;
  };
  const createEl = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string,
  ): HTMLElementTagNameMap[K] => {
    const liveDoc = typeof document !== 'undefined' && document !== null ? document : null;
    const doc = canCreateElementOnDoc(liveDoc) ? liveDoc : ownerDoc;
    if (doc === null) {
      throw new Error('CodexModal requires a Document with createElement()');
    }
    const el = doc.createElement(tag);
    if (className) {
      el.className = className;
    }
    if (text !== undefined) {
      el.textContent = text;
    }
    return el;
  };
  const makeProseSpan = (text: string, className?: string): HTMLSpanElement =>
    createEl('span', className, text);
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
  let previouslyFocused: FocusableLike | null = null;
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
  let lastDetailRenderSignature = '';

  function invalidateCardGeometryCache(): void {
    cachedCardGeometry = null;
    cachedCardGeometrySource = null;
  }
  interface CachedCodexCard {
    readonly speciesId: string;
    readonly key: string;
    readonly button: HTMLButtonElement;
    readonly portraitCanvas: HTMLCanvasElement;
    readonly clanTagEl: HTMLSpanElement;
    readonly clanLabelEl: HTMLSpanElement;
    readonly elTagEl: HTMLSpanElement;
    readonly elLabelEl: HTMLSpanElement;
    clanCanvas: HTMLCanvasElement | null;
    elCanvas: HTMLCanvasElement | null;
    readonly canvases: HTMLCanvasElement[];
    entry: CodexEntryView;
    revealed: boolean;
    portraitDrawn: boolean;
  }
  const cardCacheBySpecies = new Map<string, CachedCodexCard>();
  let portraitBatchRafId: number | null = null;
  let pendingPortraitQueue: CachedCodexCard[] = [];
  let pendingPortraitCursor = 0;
  interface OpenHydrationTask {
    readonly targetGrid: HTMLElement;
    readonly entry: CodexEntryView;
    readonly orderIndex: number;
    readonly beforeNode: HTMLButtonElement | null;
  }
  let pendingHydrationTasks: OpenHydrationTask[] = [];
  let pendingHydrationCursor = 0;
  let hydratedOrderSlots: Array<HTMLButtonElement | null> = [];
  let pendingLocateScrollTarget: HTMLButtonElement | null = null;
  let pendingLocateOrderIndex = -1;

  function clearPendingLocateTarget(): void {
    pendingLocateScrollTarget = null;
    pendingLocateOrderIndex = -1;
  }
  let closedReleaseTimerId: ReturnType<typeof setTimeout> | null = null;
  interface PrewarmCardTask {
    readonly targetGrid: HTMLElement | DocumentFragment | null;
    readonly entry: CodexEntryView;
  }
  interface PrewarmJob {
    readonly codex: CodexView;
    readonly signature: string;
    readonly safeEntries: readonly CodexEntryView[];
    readonly gridClassName: string;
    readonly fragment: DocumentFragment | null;
    readonly fallbackRoots: HTMLElement[];
    readonly tasks: readonly PrewarmCardTask[];
    readonly selectedEntry: CodexEntryView | null;
    readonly stagedCards: HTMLButtonElement[];
    cursor: number;
  }
  let prewarmRafId: number | null = null;
  let prewarmJob: PrewarmJob | null = null;
  let prewarmSourceCodex: CodexView | null = null;
  const skippedSpeciesIds = persistSkipState ? loadSkippedSpecies() : new Set<string>();

  function releaseCanvases(canvases: readonly HTMLCanvasElement[]): void {
    for (const canvas of canvases) {
      try {
        canvas.width = 0;
      } catch {
        // Best-effort canvas teardown.
      }
      try {
        canvas.height = 0;
      } catch {
        // Best-effort canvas teardown.
      }
    }
  }

  function cancelClosedReleaseTimer(): void {
    const timerId = closedReleaseTimerId;
    closedReleaseTimerId = null;
    if (timerId !== null) {
      try {
        if (typeof clearTimeout === 'function') {
          clearTimeout(timerId);
        }
      } catch {
        // Best-effort timer teardown.
      }
    }
  }

  function canDeferCardPortraits(): boolean {
    return (
      typeof window !== 'undefined' &&
      window !== null &&
      typeof window.requestAnimationFrame === 'function'
    );
  }

  function hasPendingHydrationCards(): boolean {
    return pendingHydrationCursor < pendingHydrationTasks.length;
  }

  function clearPendingHydration(): void {
    pendingHydrationTasks.length = 0;
    pendingHydrationCursor = 0;
    hydratedOrderSlots = [];
    clearPendingLocateTarget();
  }

  function cancelPortraitBatchRaf(clearHydration = true): void {
    const rafId = portraitBatchRafId;
    portraitBatchRafId = null;
    pendingPortraitQueue.length = 0;
    pendingPortraitCursor = 0;
    if (clearHydration) {
      clearPendingHydration();
    }
    if (rafId !== null) {
      try {
        if (
          typeof window !== 'undefined' &&
          window !== null &&
          typeof window.cancelAnimationFrame === 'function'
        ) {
          window.cancelAnimationFrame(rafId);
        }
      } catch {
        // Best-effort RAF teardown.
      }
    }
  }

  function rebuildRenderedCardButtonsFromSlots(): void {
    if (hydratedOrderSlots.length === 0) {
      return;
    }
    const compacted: HTMLButtonElement[] = [];
    for (let i = 0; i < hydratedOrderSlots.length; i += 1) {
      const btn = hydratedOrderSlots[i];
      if (btn !== null && btn !== undefined) {
        compacted.push(btn);
      }
    }
    renderedCardButtons = compacted;
    invalidateCardGeometryCache();
  }

  function mountHydratedGroup(
    targetGrid: HTMLElement,
    cards: readonly HTMLButtonElement[],
    beforeNode: HTMLButtonElement | null,
  ): void {
    if (cards.length === 0) {
      return;
    }
    if (
      beforeNode !== null &&
      getParentNodeSafe(beforeNode) === targetGrid &&
      typeof targetGrid.insertBefore === 'function'
    ) {
      const frag = cards.length > 1 ? createDocumentFragmentSafe() : null;
      if (frag !== null) {
        for (let i = 0; i < cards.length; i += 1) {
          frag.appendChild(cards[i]!);
        }
        targetGrid.insertBefore(frag, beforeNode);
        return;
      }
      for (let i = 0; i < cards.length; i += 1) {
        targetGrid.insertBefore(cards[i]!, beforeNode);
      }
      return;
    }
    const frag = cards.length > 1 ? createDocumentFragmentSafe() : null;
    if (frag !== null) {
      for (let i = 0; i < cards.length; i += 1) {
        frag.appendChild(cards[i]!);
      }
      targetGrid.appendChild(frag);
      return;
    }
    for (let i = 0; i < cards.length; i += 1) {
      targetGrid.appendChild(cards[i]!);
    }
  }

  function hydratePendingCardsRange(
    startIdx: number,
    endIdx: number,
    drawPortraitSync: boolean,
  ): number {
    const safeEnd = Math.min(endIdx, pendingHydrationTasks.length);
    if (startIdx >= safeEnd) {
      return 0;
    }
    let groupGrid: HTMLElement | null = null;
    let groupBefore: HTMLButtonElement | null = null;
    let groupCards: HTMLButtonElement[] = [];
    let insertedBeforeLocateTarget = false;

    const flushGroup = (): void => {
      if (groupGrid !== null && groupCards.length > 0) {
        mountHydratedGroup(groupGrid, groupCards, groupBefore);
      }
      groupCards = [];
    };

    for (let i = startIdx; i < safeEnd; i += 1) {
      const task = pendingHydrationTasks[i]!;
      if (
        pendingLocateScrollTarget !== null &&
        ((pendingLocateOrderIndex >= 0 && task.orderIndex < pendingLocateOrderIndex) ||
          task.beforeNode === pendingLocateScrollTarget)
      ) {
        insertedBeforeLocateTarget = true;
      }
      const selectedForCard =
        selectedSpeciesId !== null && task.entry.speciesId === selectedSpeciesId
          ? task.entry
          : null;
      const card = buildCodexCard(task.entry, selectedForCard, drawPortraitSync);
      if (task.orderIndex >= 0 && task.orderIndex < hydratedOrderSlots.length) {
        hydratedOrderSlots[task.orderIndex] = card;
      } else {
        renderedCardButtons.push(card);
      }
      if (groupGrid !== task.targetGrid || groupBefore !== task.beforeNode) {
        flushGroup();
        groupGrid = task.targetGrid;
        groupBefore = task.beforeNode;
      }
      groupCards.push(card);
    }
    flushGroup();

    pendingHydrationCursor = safeEnd;
    rebuildRenderedCardButtonsFromSlots();
    if (insertedBeforeLocateTarget && pendingLocateScrollTarget !== null && openState && !destroyed) {
      const locateCard = pendingLocateScrollTarget;
      let stillHasPrecedingTasks = false;
      for (let i = pendingHydrationCursor; i < pendingHydrationTasks.length; i += 1) {
        const nextTask = pendingHydrationTasks[i]!;
        if (
          (pendingLocateOrderIndex >= 0 && nextTask.orderIndex < pendingLocateOrderIndex) ||
          nextTask.beforeNode === locateCard
        ) {
          stillHasPrecedingTasks = true;
          break;
        }
      }
      locateCard.scrollIntoView?.({
        block: 'nearest',
        behavior: 'auto',
      });
      if (!stillHasPrecedingTasks) {
        clearPendingLocateTarget();
      }
    }
    if (!hasPendingHydrationCards()) {
      clearPendingHydration();
    }
    queueGridScrollVeil();
    return safeEnd - startIdx;
  }

  function flushAllPendingHydrationSync(): void {
    if (!hasPendingHydrationCards()) {
      return;
    }
    const rafId = portraitBatchRafId;
    portraitBatchRafId = null;
    if (rafId !== null) {
      try {
        if (
          typeof window !== 'undefined' &&
          window !== null &&
          typeof window.cancelAnimationFrame === 'function'
        ) {
          window.cancelAnimationFrame(rafId);
        }
      } catch {
        // Best-effort RAF teardown.
      }
    }
    hydratePendingCardsRange(
      pendingHydrationCursor,
      pendingHydrationTasks.length,
      !canDeferCardPortraits(),
    );
    if (pendingPortraitCursor < pendingPortraitQueue.length) {
      schedulePortraitBatch();
    }
  }

  function paintCachedCardCanvases(cached: CachedCodexCard, dprOverride?: number): void {
    const dpr = dprOverride ?? getHiDpiRatio();
    cached.portraitDrawn = true;
    if (cached.clanCanvas === null) {
      const clanCanvas = createEl('canvas', 'nc-canvas-icon');
      mountEmblemCanvasBeforeLabel(cached.clanTagEl, clanCanvas, cached.clanLabelEl);
      cached.clanCanvas = clanCanvas;
      cached.canvases.push(clanCanvas);
    }
    if (cached.elCanvas === null) {
      const elCanvas = createEl('canvas', 'nc-canvas-icon');
      mountEmblemCanvasBeforeLabel(cached.elTagEl, elCanvas, cached.elLabelEl);
      cached.elCanvas = elCanvas;
      cached.canvases.push(elCanvas);
    }
    drawEntryCreature(cached.portraitCanvas, cached.entry, SPRITE_SIZES.card, dpr);
    const safeClan = resolveSafeClanId(cached.entry.clan);
    const clanCtx = prepareCanvas(cached.clanCanvas, SPRITE_SIZES.emblemSmall, dpr);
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
    const safeElement = resolveSafeElementId(cached.entry.element);
    const elCtx = prepareCanvas(cached.elCanvas, SPRITE_SIZES.emblemSmall, dpr);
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
    let workInBatch = 0;
    while (
      pendingPortraitCursor < pendingPortraitQueue.length &&
      workInBatch < CODEX_DEFERRED_PORTRAIT_BATCH_SIZE
    ) {
      const item = pendingPortraitQueue[pendingPortraitCursor]!;
      pendingPortraitCursor += 1;
      if (item.portraitDrawn || cardCacheBySpecies.get(item.speciesId) !== item) {
        continue;
      }
      paintCachedCardCanvases(item);
      workInBatch += 1;
    }
    if (pendingPortraitCursor >= pendingPortraitQueue.length) {
      pendingPortraitQueue.length = 0;
      pendingPortraitCursor = 0;
    }
    const remainingBudget = CODEX_DEFERRED_PORTRAIT_BATCH_SIZE - workInBatch;
    if (remainingBudget > 0 && hasPendingHydrationCards()) {
      hydratePendingCardsRange(
        pendingHydrationCursor,
        pendingHydrationCursor + remainingBudget,
        true,
      );
    }
    if (pendingPortraitCursor < pendingPortraitQueue.length || hasPendingHydrationCards()) {
      schedulePortraitBatch();
    }
  }

  function schedulePortraitBatch(): void {
    if (
      destroyed ||
      !openState ||
      portraitBatchRafId !== null ||
      (pendingPortraitCursor >= pendingPortraitQueue.length && !hasPendingHydrationCards())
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
      if (hasPendingHydrationCards()) {
        hydratePendingCardsRange(pendingHydrationCursor, pendingHydrationTasks.length, true);
      }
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
    cancelPortraitBatchRaf(false);
    if (destroyed || !openState || (renderedCardButtons.length === 0 && !hasPendingHydrationCards())) {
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
    if (pendingPortraitQueue.length > 0 || hasPendingHydrationCards()) {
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
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-labelledby', titleId);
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
  progressTrack.setAttribute('role', 'progressbar');
  progressTrack.setAttribute('aria-valuemin', '0');
  progressTrack.setAttribute('aria-valuemax', '100');
  progressTrack.setAttribute('aria-valuenow', '0');
  const progressFill = createEl('div', 'nc-codex-progress-fill');
  if (progressFill.style) {
    progressFill.style.transform = 'scaleX(0)';
  }
  progressTrack.appendChild(progressFill);

  progressInfo.appendChild(bonusEl);
  progressInfo.appendChild(progressTrack);

  const progressPctEl = createEl('span', 'nc-num', '0%');
  progressPctEl.style.fontWeight = '700';
  progressPctEl.style.color = 'var(--nc-amber-bright)';
  progressWrap.appendChild(progressInfo);
  progressWrap.appendChild(progressPctEl);

  const closeBtn = createEl('button', 'nc-btn', '× 关闭');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', '关闭兽谱');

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
  const guideMissingBtn = createEl('button', 'nc-btn nc-codex-guide-btn', '只看尚缺');
  guideMissingBtn.type = 'button';
  guideMissingBtn.setAttribute('aria-pressed', 'false');
  guideActions.appendChild(guideLocateBtn);
  guideActions.appendChild(guideMissingBtn);
  guideBar.appendChild(guideText);
  guideBar.appendChild(guideActions);
  modal.appendChild(guideBar);

  // Filter Bar
  const filterBar = createEl('nav', 'nc-codex-filters');
  filterBar.setAttribute('aria-label', '兽谱筛选');

  const clanChipButtons: HTMLButtonElement[] = [];
  const elementChipButtons: HTMLButtonElement[] = [];
  const floorChipButtons: HTMLButtonElement[] = [];
  const statusChipButtons: HTMLButtonElement[] = [];

  function buildFilterGroup<T extends string>(
    groupLabel: string,
    options: readonly { readonly value: T; readonly label: string }[],
    kind: 'clan' | 'element' | 'floor' | 'status',
    targetList: HTMLButtonElement[],
  ): HTMLDivElement {
    const group = createEl('div', 'nc-filter-group');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', `${groupLabel}筛选`);
    const labelEl = createEl('span', 'nc-filter-label', `${groupLabel}：`);
    group.appendChild(labelEl);

    for (const opt of options) {
      const btn = createEl('button', 'nc-filter-chip', opt.label);
      btn.type = 'button';
      btn.dataset.filterKind = kind;
      btn.dataset.filterValue = opt.value;
      btn.setAttribute('aria-pressed', String(opt.value === 'all'));
      if (opt.value === 'all') {
        btn.classList.add('nc-filter-chip--active');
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
  searchGroup.setAttribute('role', 'search');
  searchGroup.setAttribute('aria-label', '搜索与战术筛选');

  const searchWrap = createEl('div', 'nc-codex-search-wrap');
  const searchInput = createEl('input', 'nc-codex-search-input');
  searchInput.type = 'search';
  searchInput.value = '';
  searchInput.placeholder = '搜兽名 / 技能… [/]';
  searchInput.setAttribute('aria-label', '搜索兽谱夜兽');
  searchInput.setAttribute('autocomplete', 'off');
  searchInput.setAttribute('spellcheck', 'false');

  const searchClearBtn = createEl('button', 'nc-codex-search-clear', '×');
  searchClearBtn.type = 'button';
  searchClearBtn.setAttribute('aria-label', '清空搜索');
  searchClearBtn.hidden = true;

  searchWrap.appendChild(searchInput);
  searchWrap.appendChild(searchClearBtn);
  searchGroup.appendChild(searchWrap);

  const weaknessChipBtn = createEl('button', 'nc-filter-chip nc-codex-weakness-chip', '✦ 挂弱技');
  weaknessChipBtn.type = 'button';
  weaknessChipBtn.dataset.filterKind = 'weakness';
  weaknessChipBtn.dataset.filterValue = 'toggle';
  weaknessChipBtn.setAttribute('aria-pressed', 'false');
  weaknessChipBtn.title = '仅显示已揭示、拥有主动施加或引爆「虚弱」技能的夜兽';
  searchGroup.appendChild(weaknessChipBtn);

  filterBar.appendChild(searchGroup);
  modal.appendChild(filterBar);

  // Body Split: Left Scrollable Grid + Right Detail Inspector
  const body = createEl('div', 'nc-codex-body');

  const gridWrap = createEl('div', 'nc-codex-grid-wrap');
  const gridPane = createEl('div', 'nc-codex-grid-pane');
  const gridContainer = createEl('div', 'nc-codex-grid');
  gridContainer.setAttribute('role', 'region');
  gridContainer.setAttribute('aria-label', '兽谱名录');
  gridPane.appendChild(gridContainer);
  const gridScrollCue = createEl('div', 'nc-codex-grid-scroll-cue', '↓ 下滑浏览更多夜兽');
  gridScrollCue.setAttribute('aria-hidden', 'true');
  gridScrollCue.hidden = true;
  gridWrap.appendChild(gridPane);
  gridWrap.appendChild(gridScrollCue);

  const detailWrap = createEl('div', 'nc-codex-detail-wrap');
  const detailPane = createEl('aside', 'nc-codex-detail-pane');
  detailPane.setAttribute('aria-label', '兽影详情');
  detailPane.tabIndex = 0;

  const detailScrollCue = createEl('div', 'nc-codex-scroll-cue', '↓ 下滑查看更多技能');
  detailScrollCue.setAttribute('aria-hidden', 'true');
  detailScrollCue.hidden = true;

  detailWrap.appendChild(detailPane);
  detailWrap.appendChild(detailScrollCue);

  body.appendChild(gridWrap);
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
    const normalizedQuery = boundedCodexTrim(searchQuery, MAX_CODEX_QUERY_LEN).toLowerCase();
    return entries.filter((entry) => {
      if (entry == null) {
        return false;
      }
      if (floorFilter !== 'all') {
        const floorNum = Number.parseInt(floorFilter, 10);
        if (!entryMatchesFloor(entry, floorNum)) {
          return false;
        }
      }
      if (clanFilter !== 'all' && entry.clan !== clanFilter) {
        return false;
      }
      if (elementFilter !== 'all' && entry.element !== elementFilter) {
        return false;
      }
      const safeBound = safeInt(entry.boundCount, 0);
      const isSkipped = safeBound <= 0 && skippedSpeciesIds.has(entry.speciesId);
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

  function resolvePreferredNextTarget(codex: CodexView): {
    readonly speciesId: string;
    readonly floorLabel: string;
    readonly summary: string;
  } | null {
    const base = codex.nextTarget ?? null;
    if (base !== null && !skippedSpeciesIds.has(base.speciesId)) {
      return base;
    }
    const candidate = getSafeCodexEntries(codex).find(
      (e) => safeInt(e.boundCount, 0) <= 0 && !skippedSpeciesIds.has(e.speciesId),
    );
    if (!candidate) {
      return null;
    }
    const candidateHabitat = boundedCodexTrim(candidate.habitatLabel, MAX_CODEX_HABITAT_LEN);
    const safeMinFloor =
      typeof candidate.minFloor === 'number' &&
      Number.isInteger(candidate.minFloor) &&
      candidate.minFloor >= 1
        ? candidate.minFloor
        : null;
    const floorLabel =
      candidateHabitat.length > 0
        ? candidateHabitat
        : safeMinFloor !== null
          ? `第 ${safeMinFloor} 层`
          : '深层夜墟';
    const summary = candidate.discovered
      ? `${floorLabel}可遇「${candidate.name}」（曾遭遇未结契，战中按 [P] 结契）`
      : `${floorLabel}可寻「未知${getSafeClanMeta(candidate.clan).name} · ${getSafeElementLabel(candidate.element)}行」`;
    return { speciesId: candidate.speciesId, floorLabel, summary };
  }

  function syncFilterChipStates(): void {
    for (const btn of floorChipButtons) {
      const active = btn.dataset.filterValue === floorFilter;
      btn.classList.toggle('nc-filter-chip--active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    for (const btn of clanChipButtons) {
      const active = btn.dataset.filterValue === clanFilter;
      btn.classList.toggle('nc-filter-chip--active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    for (const btn of elementChipButtons) {
      const active = btn.dataset.filterValue === elementFilter;
      btn.classList.toggle('nc-filter-chip--active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    for (const btn of statusChipButtons) {
      const active = btn.dataset.filterValue === statusFilter;
      btn.classList.toggle('nc-filter-chip--active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    weaknessChipBtn.classList.toggle('nc-filter-chip--active', weaknessOnly);
    weaknessChipBtn.setAttribute('aria-pressed', String(weaknessOnly));
    searchClearBtn.hidden = searchQuery.length === 0;
  }

  let detailScrollRafId: number | null = null;
  let pendingDetailScrollSync = false;
  let pendingGridScrollSync = false;
  let lastDetailHasMoreBelow = false;
  let lastGridHasMoreBelow = false;
  let cachedComputedActiveExtraBottomPadPx: number | null = null;

  function cancelDetailScrollRaf(): void {
    const rafId = detailScrollRafId;
    detailScrollRafId = null;
    pendingDetailScrollSync = false;
    pendingGridScrollSync = false;
    if (rafId !== null) {
      try {
        if (
          typeof window !== 'undefined' &&
          window !== null &&
          typeof window.cancelAnimationFrame === 'function'
        ) {
          window.cancelAnimationFrame(rafId);
        }
      } catch {
        // Best-effort RAF teardown.
      }
    }
  }

  function setDetailHasMoreBelow(hasMoreBelow: boolean): void {
    if (lastDetailHasMoreBelow !== hasMoreBelow) {
      cachedComputedActiveExtraBottomPadPx = null;
    }
    lastDetailHasMoreBelow = hasMoreBelow;
    detailPane.classList.toggle('nc-codex-detail-pane--has-more-below', hasMoreBelow);
    detailWrap.classList.toggle('nc-codex-detail-wrap--has-more-below', hasMoreBelow);
    detailScrollCue.hidden = !hasMoreBelow;
  }

  function setGridHasMoreBelow(hasMoreBelow: boolean): void {
    lastGridHasMoreBelow = hasMoreBelow;
    gridWrap.classList.toggle('nc-codex-grid-wrap--has-more-below', hasMoreBelow);
    gridScrollCue.hidden = !hasMoreBelow;
  }

  function readGridHasMoreBelow(): boolean {
    const scrollHeight = gridPane.scrollHeight;
    const clientHeight = gridPane.clientHeight;
    const scrollTop = gridPane.scrollTop;
    const maxScroll = scrollHeight - clientHeight;
    const realOverflow =
      Number.isFinite(maxScroll) &&
      maxScroll > 4 &&
      Number.isFinite(scrollTop) &&
      scrollTop < maxScroll - 4;
    if (realOverflow) {
      // R69-B8V R2 ([R146-2][P1] + [R147-3][P2]): .nc-codex-grid-pane reserves 46px permanent padding-bottom for the 42px bottom fade cue.
      // When remaining scroll sits within that 46px reserve, verify real card content (gridRect.bottom) actually extends >4px below paneRect.bottom
      // (0 layout reads when maxScroll - scrollTop > 46; headless 0-height stubs fall back cleanly).
      if (maxScroll - scrollTop <= 46) {
        const paneRect = readBoundingRectSafe(gridPane);
        const gridRect = readBoundingRectSafe(gridContainer);
        if (
          paneRect !== null &&
          gridRect !== null &&
          paneRect.height > 0 &&
          gridRect.height > 0
        ) {
          return gridRect.bottom - paneRect.bottom > 4;
        }
      }
      return true;
    }
    if (!hasPendingHydrationCards()) {
      return false;
    }
    // R69-B9C Audit R158-#5c: Estimate extra rows from pending hydration cards instead of blindly
    // flashing the bottom veil on short lists that fit cleanly inside the viewport.
    const pendingCount = pendingHydrationTasks.length - pendingHydrationCursor;
    const mountedCount = renderedCardButtons.length;
    const rawClientWidth = gridPane.clientWidth;
    const cols =
      Number.isFinite(rawClientWidth) && rawClientWidth > 0
        ? Math.max(1, Math.floor((rawClientWidth - 28 + 7) / (154 + 7)))
        : 5;
    const currentRows = Math.ceil(mountedCount / cols);
    const totalRows = Math.ceil((mountedCount + pendingCount) / cols);
    const extraRows = Math.max(0, totalRows - currentRows);
    if (extraRows === 0) {
      return false;
    }
    const estimatedExtraPx = extraRows * 183;
    const paneRect = readBoundingRectSafe(gridPane);
    const gridRect = readBoundingRectSafe(gridContainer);
    if (
      paneRect !== null &&
      gridRect !== null &&
      paneRect.height > 0 &&
      gridRect.height > 0
    ) {
      return gridRect.bottom + estimatedExtraPx - paneRect.bottom > 4;
    }
    if (Number.isFinite(clientHeight) && clientHeight > 0 && Number.isFinite(scrollHeight)) {
      const estMaxScroll = scrollHeight + estimatedExtraPx - clientHeight;
      return estMaxScroll > 4 && (!Number.isFinite(scrollTop) || scrollTop < estMaxScroll - 4);
    }
    return true;
  }

  let lastSkillCardEl: HTMLElement | null = null;

  const DETAIL_RESTING_BOTTOM_PAD_PX = 12;
  // Retained for 720p scroll-cue height parity contract (locked by tests/r69-b7y & tests/r69-b8e).
  const DETAIL_ACTIVE_CUE_HEIGHT_PX = 34;
  const DETAIL_ACTIVE_VEIL_HEIGHT_PX = 52;
  const DETAIL_ACTIVE_SOLID_VEIL_PX = 28;
  const DETAIL_ACTIVE_OCCLUDING_VEIL_PX = 31;
  const DETAIL_ACTIVE_BOTTOM_PAD_PX = 48;
  const DETAIL_ACTIVE_EFFECTIVE_BOTTOM_PAD_PX = 56;
  const DETAIL_ACTIVE_PAD_DELTA_PX = DETAIL_ACTIVE_BOTTOM_PAD_PX - DETAIL_RESTING_BOTTOM_PAD_PX;
  const DETAIL_ACTIVE_EFFECTIVE_PAD_DELTA_PX =
    DETAIL_ACTIVE_EFFECTIVE_BOTTOM_PAD_PX - DETAIL_RESTING_BOTTOM_PAD_PX;

  function findLastVisibleDetailChild(): HTMLElement | null {
    const children = detailPane.children;
    if (!children || children.length === 0) {
      return null;
    }
    for (let i = children.length - 1; i >= 0; i -= 1) {
      const child = children[i] as HTMLElement | undefined;
      if (child && child.hidden !== true) {
        return child;
      }
    }
    return null;
  }

  function readActiveExtraBottomPadPx(): number {
    if (!lastDetailHasMoreBelow) {
      return 0;
    }
    let rawPad = '';
    try {
      rawPad = detailPane.style?.paddingBottom ?? '';
    } catch {
      return 0;
    }
    if (rawPad.trim().length > 0) {
      const parsedInline = Number.parseFloat(rawPad);
      if (!Number.isFinite(parsedInline) || parsedInline <= DETAIL_RESTING_BOTTOM_PAD_PX) {
        return 0;
      }
      return parsedInline - DETAIL_RESTING_BOTTOM_PAD_PX;
    }
    if (cachedComputedActiveExtraBottomPadPx !== null) {
      return cachedComputedActiveExtraBottomPadPx;
    }
    let computedPad = '';
    try {
      if (
        typeof window !== 'undefined' &&
        window !== null &&
        typeof window.getComputedStyle === 'function'
      ) {
        computedPad = window.getComputedStyle(detailPane)?.paddingBottom ?? '';
      }
    } catch {
      return 0;
    }
    const parsed = Number.parseFloat(computedPad);
    const resolved =
      !Number.isFinite(parsed) || parsed <= DETAIL_RESTING_BOTTOM_PAD_PX
        ? 0
        : parsed - DETAIL_RESTING_BOTTOM_PAD_PX;
    cachedComputedActiveExtraBottomPadPx = resolved;
    return resolved;
  }

  function readBoundingRectSafe(el: HTMLElement | null): DOMRect | null {
    if (el == null) {
      return null;
    }
    try {
      if (typeof el.getBoundingClientRect !== 'function') {
        return null;
      }
      const rect = el.getBoundingClientRect();
      return rect != null ? rect : null;
    } catch {
      return null;
    }
  }

  function syncDetailScrollCue(): void {
    if (destroyed || !openState) {
      return;
    }
    const extraActivePad = readActiveExtraBottomPadPx();
    const maxScroll = detailPane.scrollHeight - extraActivePad - detailPane.clientHeight;
    let hasMoreBelow =
      Number.isFinite(maxScroll) &&
      maxScroll > 4 &&
      Number.isFinite(detailPane.scrollTop) &&
      detailPane.scrollTop < maxScroll - 4;

    const paneRect = readBoundingRectSafe(detailPane);
    if (
      hasMoreBelow &&
      lastDetailHasMoreBelow &&
      maxScroll - detailPane.scrollTop <=
        Math.max(DETAIL_ACTIVE_PAD_DELTA_PX, DETAIL_ACTIVE_EFFECTIVE_PAD_DELTA_PX) + 4 &&
      paneRect != null &&
      paneRect.height > 0 &&
      Math.abs(paneRect.height - detailPane.clientHeight) <= 4
    ) {
      const lastChild = findLastVisibleDetailChild();
      const lastChildRect = readBoundingRectSafe(lastChild);
      if (lastChildRect != null && lastChildRect.height > 0) {
        // Guard against static dummy rects in headless DOM stubs by verifying lastChild geometry
        // tracks scrollHeight within plausible bottom-padding bounds before deducting active pad.
        const lastChildContentBottom = lastChildRect.bottom - paneRect.top + detailPane.scrollTop;
        const impliedBottomPad = detailPane.scrollHeight - lastChildContentBottom;
        if (Number.isFinite(impliedBottomPad) && impliedBottomPad >= -4 && impliedBottomPad <= 64) {
          const belowViewportRest =
            lastChildRect.bottom + DETAIL_RESTING_BOTTOM_PAD_PX - paneRect.bottom;
          if (Number.isFinite(belowViewportRest) && belowViewportRest <= 4) {
            hasMoreBelow = false;
          }
        }
      }
    }

    if (hasMoreBelow) {
      let nextCueText = lastSkillCardEl === null ? '↓ 下滑查看兽谱纪要' : '↓ 下滑查看更多技能';
      if (lastSkillCardEl !== null && paneRect != null) {
        const lastRect = readBoundingRectSafe(lastSkillCardEl);
        const cueRect = !detailScrollCue.hidden ? readBoundingRectSafe(detailScrollCue) : null;
        const measuredCueH = cueRect != null ? cueRect.height : 0;
        const occludingVeilH =
          Number.isFinite(measuredCueH) && measuredCueH > 0
            ? Math.min(measuredCueH, DETAIL_ACTIVE_OCCLUDING_VEIL_PX)
            : DETAIL_ACTIVE_OCCLUDING_VEIL_PX;
        if (
          paneRect.height > 0 &&
          lastRect != null &&
          lastRect.height > 0 &&
          lastRect.bottom < paneRect.bottom - occludingVeilH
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

  function flushPendingScrollSyncs(): void {
    const runDetail = pendingDetailScrollSync;
    const runGrid = pendingGridScrollSync;
    pendingDetailScrollSync = false;
    pendingGridScrollSync = false;
    if (destroyed || !openState) {
      return;
    }
    // Phase 1 pure read for gridPane before any DOM class writes (0 Write->Read FSL).
    const nextGridHasMore = runGrid ? readGridHasMoreBelow() : lastGridHasMoreBelow;
    if (runDetail) {
      syncDetailScrollCue();
    }
    if (runGrid && nextGridHasMore !== lastGridHasMoreBelow) {
      setGridHasMoreBelow(nextGridHasMore);
    }
  }

  function scheduleCoalescedScrollSync(): void {
    if (destroyed || !openState) {
      return;
    }
    if (
      typeof window !== 'undefined' &&
      window !== null &&
      typeof window.requestAnimationFrame === 'function'
    ) {
      if (detailScrollRafId !== null) {
        return;
      }
      let completedSync = false;
      const id = window.requestAnimationFrame(() => {
        completedSync = true;
        detailScrollRafId = null;
        flushPendingScrollSyncs();
      });
      if (!completedSync) {
        detailScrollRafId = id;
      }
    } else {
      flushPendingScrollSyncs();
    }
  }

  function queueDetailScrollCue(): void {
    if (destroyed || !openState) {
      return;
    }
    pendingDetailScrollSync = true;
    scheduleCoalescedScrollSync();
  }

  function queueGridScrollVeil(): void {
    if (destroyed || !openState) {
      return;
    }
    pendingGridScrollSync = true;
    scheduleCoalescedScrollSync();
  }

  function scheduleDetailScrollCue(): void {
    queueDetailScrollCue();
  }

  const onWindowResize = (): void => {
    if (destroyed) {
      return;
    }
    cachedComputedActiveExtraBottomPadPx = null;
    invalidateCardGeometryCache();
    queueDetailScrollCue();
    queueGridScrollVeil();
  };

  function computeDetailRenderSignature(entry: CodexEntryView | null): string {
    if (!entry) {
      return '__EMPTY__';
    }
    const boundCount = safeInt(entry.boundCount, 0);
    const revealed = entry.discovered || boundCount > 0;
    const isSkipped = boundCount <= 0 && skippedSpeciesIds.has(entry.speciesId);
    const dpr = getHiDpiRatio();
    const baseStatsSig =
      entry.baseStats != null &&
      typeof entry.baseStats === 'object' &&
      !Array.isArray(entry.baseStats)
        ? `${safeInt(entry.baseStats.maxHp, 1)}/${safeInt(entry.baseStats.atk, 1)}/${safeInt(entry.baseStats.def, 0)}/${safeInt(entry.baseStats.spd, 1)}`
        : '';
    const skillsSig = Array.isArray(entry.skills)
      ? entry.skills
          .filter((sk): sk is NonNullable<CodexEntryView['skills']>[number] => sk != null)
          .map(
            (sk) =>
              `${sk.id}${DETAIL_SIG_FIELD}${sk.name}${DETAIL_SIG_FIELD}${sk.trigger}${DETAIL_SIG_FIELD}${sk.rowTarget ?? ''}${DETAIL_SIG_FIELD}${sk.costTag ?? ''}${DETAIL_SIG_FIELD}${typeof sk.description === 'string' ? sk.description : ''}`,
          )
          .join(DETAIL_SIG_RECORD)
      : '';
    const affixesSig = Array.isArray(entry.signatureAffixes)
      ? entry.signatureAffixes
          .filter(
            (
              a: CodexEntryView['signatureAffixes'][number],
            ): a is CodexEntryView['signatureAffixes'][number] => a != null,
          )
          .map(
            (a) =>
              `${a.id}${DETAIL_SIG_FIELD}${a.name}${DETAIL_SIG_FIELD}${a.polarity}${DETAIL_SIG_FIELD}${a.summary}`,
          )
          .join(DETAIL_SIG_RECORD)
      : '';
    return [
      entry.speciesId,
      revealed ? '1' : '0',
      entry.discovered ? '1' : '0',
      String(boundCount),
      isSkipped ? '1' : '0',
      String(dpr),
      typeof entry.name === 'string' ? entry.name : '',
      String(entry.clan ?? ''),
      String(entry.element ?? ''),
      String(entry.rarity ?? ''),
      typeof entry.habitatLabel === 'string' ? entry.habitatLabel : '',
      typeof entry.bondHint === 'string' ? entry.bondHint : '',
      typeof entry.weaknessNote === 'string' ? entry.weaknessNote : '',
      typeof entry.playstyleTip === 'string' ? entry.playstyleTip : '',
      typeof entry.lore === 'string' ? entry.lore : '',
      baseStatsSig,
      skillsSig,
      affixesSig,
    ].join(DETAIL_SIG_FIELD);
  }

  function renderDetailPanel(entry: CodexEntryView | null, skipScrollReset = false): void {
    const nextDetailSig = computeDetailRenderSignature(entry);
    if (nextDetailSig === lastDetailRenderSignature && (detailPane.children?.length ?? 0) > 0) {
      return;
    }
    lastDetailRenderSignature = nextDetailSig;

    lastSkillCardEl = null;
    releaseCanvases(detailCanvases);
    detailCanvases = [];
    detailPane.replaceChildren();
    if (!skipScrollReset) {
      detailPane.scrollTop = 0;
    }

    if (lastDetailHasMoreBelow) {
      setDetailHasMoreBelow(false);
    }

    if (!entry) {
      const empty = createEl('div', 'nc-codex-empty', '未选中兽影，请调整筛选条件。');
      detailPane.appendChild(empty);
      scheduleDetailScrollCue();
      return;
    }

    const boundCount = safeInt(entry.boundCount, 0);
    const revealed = entry.discovered || boundCount > 0;
    const isSkipped = boundCount <= 0 && skippedSpeciesIds.has(entry.speciesId);
    const isSeen = boundCount <= 0 && !isSkipped && entry.discovered;
    const displayName = revealed ? entry.name : '未知之兽';
    const safeClan = resolveSafeClanId(entry.clan);
    const safeElement = resolveSafeElementId(entry.element);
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
    detailCanvases.push(portraitCanvas);
    drawEntryCreature(portraitCanvas, entry, 96);
    portraitFrame.appendChild(portraitCanvas);
    hero.appendChild(portraitFrame);

    const heroInfo = createEl('div', 'nc-detail-hero-info');
    const titleRow = createEl('div', 'nc-detail-title-row');
    const nameHeading = createEl('h3', 'nc-detail-name', displayName);
    titleRow.appendChild(nameHeading);

    const rLabel = rarityLabel(entry.rarity);
    if (rLabel) {
      const rSeal = createEl(
        'span',
        `nc-codex-card-rarity nc-codex-card-rarity--${entry.rarity}`,
        rLabel,
      );
      rSeal.style.position = 'static';
      titleRow.appendChild(rSeal);
    }
    heroInfo.appendChild(titleRow);

    // Clan + Element + Floor + Bound badges
    const badges = createEl('div', 'nc-detail-badges');

    const clanPill = createEl('span', 'nc-detail-pill');
    const clanCanvas = createEl('canvas', 'nc-canvas-icon');
    detailCanvases.push(clanCanvas);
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
    detailCanvases.push(elCanvas);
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
    wuxingPill.setAttribute('aria-label', wuxingPill.title);
    wuxingPill.appendChild(createEl('span', 'nc-codex-wuxing-pill-adv', `克${counterText}▲`));
    wuxingPill.appendChild(createEl('span', 'nc-codex-wuxing-pill-sep', ' · '));
    wuxingPill.appendChild(createEl('span', 'nc-codex-wuxing-pill-weak', `惧${weakToText}▼`));

    badges.appendChild(clanPill);
    badges.appendChild(elPill);
    badges.appendChild(wuxingPill);
    const rawHabitat = boundedCodexTrim(entry.habitatLabel, MAX_CODEX_HABITAT_LEN);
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
      const skipBtn = createEl(
        'button',
        isSkipped ? 'nc-btn nc-btn--active nc-codex-skip-btn' : 'nc-btn nc-codex-skip-btn',
        isSkipped ? '✓ 恢复追寻此兽' : '⊘ 暂不追寻（避开此兽）',
      );
      skipBtn.type = 'button';
      skipBtn.dataset.skipSpeciesId = entry.speciesId;
      skipBtn.setAttribute('aria-pressed', String(isSkipped));
      skipBtn.title = '标记个人暂略清单：该兽会从「待追寻」推荐中避开，随时可恢复';
      heroInfo.appendChild(skipBtn);
    }

    hero.appendChild(heroInfo);
    detailPane.appendChild(hero);

    // Rare / Boss Binding Condition Hint lifted above the fold so players immediately see requirements
    if (entry.bondHint) {
      const hintBox = createEl('section', 'nc-bond-hint-box');
      hintBox.appendChild(createEl('h4', 'nc-detail-section-title', '✦ 特殊结契条件'));
      hintBox.appendChild(createEl('p', 'nc-bond-hint-text', entry.bondHint));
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
          ? `已交锋记录档案（出没于${habitatDesc}）；${entry.bondHint ? `需先满足「${entry.bondHint}」，` : ''}战斗中切出挂弱夜兽或借破盾遗物叠高「虚弱」（每层 +8%），再按 [P] 尝试结契。`
          : `建议深入${habitatDesc}探查，遭遇此族系异兽后即可解锁档案并按 [P] 尝试结契。`;
      const acqEl = createEl('p', 'nc-codex-acq-text');
      populateCodexProse(acqEl, acqText, makeProseSpan);
      acqBox.appendChild(acqEl);
      detailPane.appendChild(acqBox);
    }

    // Base stats strip for revealed beasts
    if (
      revealed &&
      entry.baseStats != null &&
      typeof entry.baseStats === 'object' &&
      !Array.isArray(entry.baseStats)
    ) {
      const statsSection = createEl('section', 'nc-detail-section');
      statsSection.appendChild(createEl('h4', 'nc-detail-section-title', '基础属性'));
      const statsGrid = createEl('div', 'nc-codex-stats-grid');
      const statPairs: readonly { readonly label: string; readonly value: number }[] = [
        { label: '气血', value: safeInt(entry.baseStats.maxHp, 1) },
        { label: '攻击', value: safeInt(entry.baseStats.atk, 1) },
        { label: '防御', value: safeInt(entry.baseStats.def, 0) },
        { label: '速度', value: safeInt(entry.baseStats.spd, 1) },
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
    const rawLore = boundedCodexSlice(entry.lore, MAX_CODEX_LORE_LEN);
    let displayLore = rawLore;
    let displayPlaystyle = boundedCodexTrim(entry.playstyleTip, MAX_CODEX_TIP_LEN);
    let displayWeakness = boundedCodexTrim(entry.weaknessNote, MAX_CODEX_TIP_LEN);
    if (revealed) {
      let cleanLore = rawLore.trim();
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

    const validSkills =
      revealed && Array.isArray(entry.skills)
        ? entry.skills.filter((sk): sk is NonNullable<CodexEntryView['skills']>[number] => sk != null)
        : [];
    if (validSkills.length > 0) {
      const skillsSection = createEl('section', 'nc-detail-section nc-detail-section--skills');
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
        const trimmedCostTag = boundedCodexTrim(sk.costTag, 64);
        if (trimmedCostTag.length > 0) {
          skTags.appendChild(
            createEl('span', 'nc-codex-skill-tag nc-codex-skill-tag--cost nc-num', trimmedCostTag),
          );
        }
        skHead.appendChild(skTags);
        skCard.appendChild(skHead);
        const skDescEl = createEl('p', 'nc-codex-skill-desc');
        populateCodexProse(
          skDescEl,
          typeof sk.description === 'string' ? sk.description : '',
          makeProseSpan,
        );
        skCard.appendChild(skDescEl);
        skillList.appendChild(skCard);
        lastSkillCardEl = skCard;
      }
      skillsSection.appendChild(skillList);
      detailPane.appendChild(skillsSection);
    }

    // Lore section (clean flavor text without duplicating surfaced playstyle/weakness notes)
    const loreSection = createEl('section', 'nc-detail-section nc-detail-section--lore');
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

    const validSignatureAffixes: readonly CodexEntryView['signatureAffixes'][number][] =
      Array.isArray(entry.signatureAffixes)
        ? entry.signatureAffixes.filter(
            (
              affix: CodexEntryView['signatureAffixes'][number],
            ): affix is CodexEntryView['signatureAffixes'][number] => affix != null,
          )
        : [];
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
        const card = createEl('div', `nc-affix-card nc-affix-card--${affix.polarity}`);
        const head = createEl('div', 'nc-affix-head');
        head.appendChild(createEl('span', 'nc-affix-name', affix.name));
        head.appendChild(
          createEl(
            'span',
            `nc-affix-polarity nc-affix-polarity--${affix.polarity}`,
            getSafePolarityLabel(affix.polarity),
          ),
        );
        card.appendChild(head);
        const affixSummaryEl = createEl('p', 'nc-affix-summary');
        populateCodexProse(
          affixSummaryEl,
          typeof affix.summary === 'string' ? affix.summary : '',
          makeProseSpan,
        );
        card.appendChild(affixSummaryEl);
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
    if (
      selectedSpeciesId !== null &&
      hasPendingHydrationCards() &&
      !renderedCardButtons.some((card) => card.dataset.speciesId === selectedSpeciesId)
    ) {
      flushAllPendingHydrationSync();
    }
    const filtered = getFilteredEntries(getSafeCodexEntries(currentCodex));
    const renderedIds = new Set(
      renderedCardButtons
        .map((card) => card.dataset.speciesId)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    );
    const visibleFiltered =
      renderedIds.size > 0
        ? filtered.filter((e) => renderedIds.has(e.speciesId))
        : filtered;
    const fallbackId = renderedCardButtons[0]?.dataset.speciesId ?? null;
    const selectedEntry =
      visibleFiltered.find((e) => e.speciesId === selectedSpeciesId) ??
      (fallbackId !== null ? visibleFiltered.find((e) => e.speciesId === fallbackId) : undefined) ??
      visibleFiltered[0] ??
      filtered[0] ??
      null;
    selectedSpeciesId = selectedEntry ? selectedEntry.speciesId : null;

    for (const card of renderedCardButtons) {
      const isSelected = selectedSpeciesId !== null && card.dataset.speciesId === selectedSpeciesId;
      card.classList.toggle('nc-codex-card--selected', isSelected);
      card.setAttribute('aria-pressed', String(isSelected));
      if (isSelected) {
        card.setAttribute('aria-current', 'true');
      } else {
        card.removeAttribute('aria-current');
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
    const isSelected = selectedEntry !== null && entry.speciesId === selectedEntry.speciesId;
    const boundCount = safeInt(entry.boundCount, 0);
    const revealed = entry.discovered || boundCount > 0;
    const isSkipped = boundCount <= 0 && skippedSpeciesIds.has(entry.speciesId);
    const isSeen = boundCount <= 0 && !isSkipped && entry.discovered;
    const isUndiscovered = boundCount <= 0 && !isSkipped && !entry.discovered;
    const stateTag = boundCount > 0 ? 'b' : isSkipped ? 'k' : isSeen ? 's' : 'u';
    const affixKey = Array.isArray(entry.signatureAffixes)
      ? entry.signatureAffixes
          .filter(
            (
              a: CodexEntryView['signatureAffixes'][number],
            ): a is CodexEntryView['signatureAffixes'][number] => a != null,
          )
          .map((a) => `${a.id}:${a.polarity}`)
          .join(',')
      : '';
    const floorsKey = Array.isArray(entry.floors) ? entry.floors.join(',') : '';
    const dprKey = String(getHiDpiRatio());
    const cacheKey = `${entry.speciesId}|${entry.name}|${entry.clan}|${entry.element}|${entry.rarity}|${revealed ? '1' : '0'}|${stateTag}|${boundCount}|${entry.habitatLabel ?? ''}|${floorsKey}|${entry.bondHint ? '1' : '0'}|${affixKey}|${dprKey}`;
    const cached = cardCacheBySpecies.get(entry.speciesId);
    if (cached && cached.key === cacheKey) {
      cached.entry = entry;
      cached.revealed = revealed;
      cached.button.classList.toggle('nc-codex-card--selected', isSelected);
      cached.button.setAttribute('aria-pressed', String(isSelected));
      if (isSelected) {
        cached.button.setAttribute('aria-current', 'true');
      } else {
        cached.button.removeAttribute('aria-current');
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
    card.dataset.speciesId = entry.speciesId;
    card.setAttribute('aria-pressed', String(isSelected));
    if (isSelected) {
      card.setAttribute('aria-current', 'true');
    }

    const displayName = revealed ? entry.name : '未知之兽';
    const cardClanMeta = getSafeClanMeta(entry.clan);
    const cardRoleMeta = getSafeClanRole(entry.clan);
    const cardElementLabel = getSafeElementLabel(entry.element);
    const rawHabitatLabel = boundedCodexTrim(entry.habitatLabel, MAX_CODEX_HABITAT_LEN);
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
    card.setAttribute('aria-label', ariaParts.join('，'));

    // Rarity seal
    const rLabel = rarityLabel(entry.rarity);
    if (rLabel) {
      card.appendChild(
        createEl(
          'span',
          `nc-codex-card-rarity nc-codex-card-rarity--${entry.rarity}`,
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
    if (!drawPortraitSync) {
      creatureCanvas.width = 0;
      creatureCanvas.height = 0;
      creatureCanvas.style.width = `${SPRITE_SIZES.card}px`;
      creatureCanvas.style.height = `${SPRITE_SIZES.card}px`;
    }
    stage.appendChild(creatureCanvas);
    card.appendChild(stage);

    // Name
    card.appendChild(createEl('span', 'nc-codex-card-name', displayName));

    // 16px Clan & Element emblems (deferred cards mount emblem <canvas> lazily in paintCachedCardCanvases)
    const metaRow = createEl('div', 'nc-codex-card-meta');

    const clanTag = createEl('span', 'nc-emblem-tag');
    const clanLabel = createEl('span', undefined, cardClanMeta.short);
    let clanCanvas: HTMLCanvasElement | null = null;
    if (drawPortraitSync) {
      clanCanvas = createEl('canvas', 'nc-canvas-icon');
      clanTag.appendChild(clanCanvas);
    }
    clanTag.appendChild(clanLabel);

    const elTag = createEl('span', 'nc-emblem-tag');
    const elLabel = createEl('span', undefined, cardElementLabel);
    let elCanvas: HTMLCanvasElement | null = null;
    if (drawPortraitSync) {
      elCanvas = createEl('canvas', 'nc-canvas-icon');
      elTag.appendChild(elCanvas);
    }
    elTag.appendChild(elLabel);

    metaRow.appendChild(clanTag);
    metaRow.appendChild(elTag);
    card.appendChild(metaRow);

    // Tactical role + floor habitat row so cards are immediately actionable, never identical grey tiles
    const footerRow = createEl('div', 'nc-codex-card-foot');
    const roleText = entry.bondHint ? `✦ ${cardRoleMeta.short}` : cardRoleMeta.short;
    const roleEl = createEl('span', 'nc-codex-card-role', roleText);
    roleEl.title = roleText;
    footerRow.appendChild(roleEl);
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
    const cardCanvases: HTMLCanvasElement[] = [creatureCanvas];
    if (clanCanvas !== null) {
      cardCanvases.push(clanCanvas);
    }
    if (elCanvas !== null) {
      cardCanvases.push(elCanvas);
    }
    const nextCached: CachedCodexCard = {
      speciesId: entry.speciesId,
      key: cacheKey,
      button: card,
      portraitCanvas: creatureCanvas,
      clanTagEl: clanTag,
      clanLabelEl: clanLabel,
      elTagEl: elTag,
      elLabelEl: elLabel,
      clanCanvas,
      elCanvas,
      canvases: cardCanvases,
      entry,
      revealed,
      portraitDrawn: false,
    };
    cardCacheBySpecies.set(entry.speciesId, nextCached);
    if (drawPortraitSync) {
      paintCachedCardCanvases(nextCached);
    } else {
      pendingPortraitQueue.push(nextCached);
    }
    return card;
  }

  function pruneStaleCachedCards(safeEntries: readonly CodexEntryView[]): void {
    if (cardCacheBySpecies.size === 0) {
      return;
    }
    const liveSpeciesIds = new Set(safeEntries.map((e) => e.speciesId));
    for (const [speciesId, cachedCard] of cardCacheBySpecies) {
      if (!liveSpeciesIds.has(speciesId)) {
        releaseCanvases(cachedCard.canvases);
        cardCacheBySpecies.delete(speciesId);
      }
    }
  }

  function syncHeaderAndGuideBar(codex: CodexView, safeEntries: readonly CodexEntryView[]): void {
    const boundSpeciesCount = safeInt(codex.boundSpeciesCount, 0);
    const totalSpecies = safeInt(codex.totalSpecies, 0);
    const missingCount = Math.max(0, totalSpecies - boundSpeciesCount);
    const discoveredCount = safeInt(codex.discoveredCount, 0);
    boundCountStrong.textContent = `${boundSpeciesCount}/${totalSpecies}`;
    missingStrong.textContent = String(missingCount);
    discoveredStrong.textContent = String(discoveredCount);
    const pct = clampPct(safeInt(codex.completionPct, 0));
    const ratio = Math.max(0, Math.min(1, pct / 100));
    progressPctEl.textContent = `${pct}%`;
    progressTrack.setAttribute('aria-valuenow', String(pct));
    if (progressFill.style) {
      progressFill.style.transform = `scaleX(${ratio})`;
    }
    bonusEl.textContent = codex.globalBonusSummary;
    bonusEl.title = codex.globalBonusSummary;

    const nextTarget = resolvePreferredNextTarget(codex);
    const skippedCount = safeEntries.filter(
      (e) => safeInt(e.boundCount, 0) <= 0 && skippedSpeciesIds.has(e.speciesId),
    ).length;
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
    guideMissingBtn.setAttribute('aria-pressed', String(showingUnboundOnly));
    guideMissingBtn.className = showingUnboundOnly
      ? 'nc-btn nc-codex-guide-btn nc-btn--active'
      : 'nc-btn nc-codex-guide-btn';
  }

  function buildEmptyGridNotice(): HTMLDivElement {
    const empty = createEl('div', 'nc-codex-empty');
    empty.style.gridColumn = '1 / -1';
    const hasActiveFilters =
      floorFilter !== 'all' ||
      clanFilter !== 'all' ||
      elementFilter !== 'all' ||
      statusFilter !== 'all' ||
      weaknessOnly ||
      boundedCodexTrim(searchQuery, MAX_CODEX_QUERY_LEN).length > 0;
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
      empty.appendChild(resetBtn);
    }
    return empty;
  }

  interface PartitionedCodexView {
    readonly filtered: readonly CodexEntryView[];
    readonly useSectionedLayout: boolean;
    readonly boundEntries: readonly CodexEntryView[];
    readonly seenEntries: readonly CodexEntryView[];
    readonly undiscoveredEntries: readonly CodexEntryView[];
    readonly skippedEntries: readonly CodexEntryView[];
    readonly canCollapseUndiscovered: boolean;
    readonly hideUndiscoveredCards: boolean;
    readonly orderedEntries: readonly CodexEntryView[];
    readonly visibleEntries: readonly CodexEntryView[];
    readonly selectedEntry: CodexEntryView | null;
  }

  function partitionCodexEntries(safeEntries: readonly CodexEntryView[]): PartitionedCodexView {
    const filtered = getFilteredEntries(safeEntries);
    const useSectionedLayout = statusFilter === 'all' || statusFilter === 'unbound';
    const boundEntries: CodexEntryView[] = [];
    const seenEntries: CodexEntryView[] = [];
    const undiscoveredEntries: CodexEntryView[] = [];
    const skippedEntries: CodexEntryView[] = [];

    for (const entry of filtered) {
      const boundCount = safeInt(entry.boundCount, 0);
      const isSkipped = boundCount <= 0 && skippedSpeciesIds.has(entry.speciesId);
      if (boundCount > 0) {
        boundEntries.push(entry);
      } else if (isSkipped) {
        skippedEntries.push(entry);
      } else if (entry.discovered) {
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

    const selectedEntry =
      visibleEntries.find((e) => e.speciesId === selectedSpeciesId) ??
      visibleEntries[0] ??
      orderedEntries[0] ??
      null;

    return {
      filtered,
      useSectionedLayout,
      boundEntries,
      seenEntries,
      undiscoveredEntries,
      skippedEntries,
      canCollapseUndiscovered,
      hideUndiscoveredCards,
      orderedEntries,
      visibleEntries,
      selectedEntry,
    };
  }

  function buildCodexSectionDescriptors(partition: PartitionedCodexView): readonly {
    readonly tier: 'bound' | 'seen' | 'undiscovered' | 'skipped';
    readonly title: string;
    readonly subtitle: string;
    readonly entries: readonly CodexEntryView[];
  }[] {
    return [
      {
        tier: 'bound',
        title: '✦ 已结契入谱',
        subtitle: '永久共鸣生效，开局即享加成',
        entries: partition.boundEntries,
      },
      {
        tier: 'seen',
        title: '◎ 曾遭遇 · 尚待结契',
        subtitle: '已交锋录影，战中按 [P] 即可结契',
        entries: partition.seenEntries,
      },
      {
        tier: 'undiscovered',
        title: '◇ 尚未遭遇 · 夜雾未知',
        subtitle: '依出没层级探查，首次交锋后解锁档案',
        entries: partition.undiscoveredEntries,
      },
      {
        tier: 'skipped',
        title: '⊘ 已标暂略',
        subtitle: '已避开自动追寻推荐，可随时恢复',
        entries: partition.skippedEntries,
      },
    ];
  }

  function createCodexSectionElement(
    sec: {
      readonly tier: 'bound' | 'seen' | 'undiscovered' | 'skipped';
      readonly title: string;
      readonly subtitle: string;
      readonly entries: readonly CodexEntryView[];
    },
    canCollapseUndiscovered: boolean,
    hideUndiscoveredCards: boolean,
  ): { readonly sectionEl: HTMLElement; readonly secGrid: HTMLDivElement | null } {
    const isCollapsedUndiscovered = sec.tier === 'undiscovered' && hideUndiscoveredCards;
    const sectionEl = createEl(
      'section',
      isCollapsedUndiscovered
        ? `nc-codex-section nc-codex-section--${sec.tier} nc-codex-section--collapsed`
        : `nc-codex-section nc-codex-section--${sec.tier}`,
    );
    sectionEl.dataset.codexTier = sec.tier;
    sectionEl.setAttribute('aria-label', `${sec.title}（${sec.entries.length} 种）`);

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
      toggleBtn.setAttribute('aria-expanded', String(!hideUndiscoveredCards));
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
      return { sectionEl, secGrid: null };
    }

    const secGrid = createEl('div', 'nc-codex-grid');
    sectionEl.appendChild(secGrid);
    return { sectionEl, secGrid };
  }

  function renderCodexView(): void {
    if (!currentCodex) {
      return;
    }

    cancelPortraitBatchRaf();

    const safeEntries = getSafeCodexEntries(currentCodex);
    pruneStaleCachedCards(safeEntries);

    const activeEl = getActiveElement();
    const activeCardSpeciesId =
      activeEl !== null && isButtonElementLike(activeEl) && isNodeInside(gridContainer, activeEl)
        ? readDataAttrSafe(activeEl, 'speciesId', 'data-species-id')
        : null;

    syncHeaderAndGuideBar(currentCodex, safeEntries);
    syncFilterChipStates();

    const partition = partitionCodexEntries(safeEntries);
    renderedCardButtons = [];
    invalidateCardGeometryCache();
    gridContainer.replaceChildren();

    if (partition.filtered.length === 0) {
      gridContainer.className = 'nc-codex-grid';
      gridContainer.appendChild(buildEmptyGridNotice());
      selectedSpeciesId = null;
      if (lastGridHasMoreBelow) {
        setGridHasMoreBelow(false);
      }
      renderDetailPanel(null);
      return;
    }

    const selectedEntry = partition.selectedEntry;
    selectedSpeciesId = selectedEntry ? selectedEntry.speciesId : null;

    const deferOffscreenPortraits =
      canDeferCardPortraits() && partition.visibleEntries.length > CODEX_SYNC_PORTRAIT_LIMIT;
    const deferOffscreenCards =
      canDeferCardPortraits() && partition.visibleEntries.length > CODEX_OPEN_IMMEDIATE_CARDS;
    const selectedVisibleIndex =
      selectedEntry !== null
        ? partition.visibleEntries.findIndex((e) => e.speciesId === selectedEntry.speciesId)
        : -1;
    const canAnchorInsert = typeof gridContainer.insertBefore === 'function';
    const selectedNeedsAnchorInsert =
      deferOffscreenCards &&
      selectedEntry !== null &&
      selectedVisibleIndex >= CODEX_OPEN_IMMEDIATE_CARDS &&
      canAnchorInsert;
    const immediatePrefixLimit = !deferOffscreenCards
      ? Number.POSITIVE_INFINITY
      : selectedNeedsAnchorInsert
        ? CODEX_OPEN_IMMEDIATE_CARDS - 1
        : selectedVisibleIndex >= CODEX_OPEN_IMMEDIATE_CARDS
          ? selectedVisibleIndex + 1
          : CODEX_OPEN_IMMEDIATE_CARDS;
    const syncPortraitPrefixLimit = selectedNeedsAnchorInsert
      ? CODEX_SYNC_PORTRAIT_LIMIT - 1
      : CODEX_SYNC_PORTRAIT_LIMIT;

    if (deferOffscreenCards) {
      hydratedOrderSlots = new Array<HTMLButtonElement | null>(partition.visibleEntries.length).fill(null);
    }

    let globalOrderIndex = 0;

    const mountEntriesIntoGrid = (
      targetGrid: HTMLElement,
      entries: readonly CodexEntryView[],
    ): void => {
      const sliceStartIndex = globalOrderIndex;
      const localSelectedIdx =
        selectedNeedsAnchorInsert && selectedEntry !== null
          ? entries.findIndex((e) => e.speciesId === selectedEntry.speciesId)
          : -1;
      const selectedGlobalIndex =
        localSelectedIdx >= 0 ? sliceStartIndex + localSelectedIdx : -1;
      let anchoredSelectedCard: HTMLButtonElement | null = null;
      let anchorMounted = false;

      const ensureAnchorMounted = (): void => {
        if (anchorMounted || localSelectedIdx < 0 || selectedEntry === null) {
          return;
        }
        anchorMounted = true;
        const card = buildCodexCard(selectedEntry, selectedEntry, true);
        targetGrid.appendChild(card);
        anchoredSelectedCard = card;
        if (selectedGlobalIndex >= 0 && selectedGlobalIndex < hydratedOrderSlots.length) {
          hydratedOrderSlots[selectedGlobalIndex] = card;
        } else {
          renderedCardButtons.push(card);
        }
      };

      for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i]!;
        const orderIndex = sliceStartIndex + i;
        globalOrderIndex = orderIndex + 1;

        if (orderIndex < immediatePrefixLimit) {
          const isSelectedCard =
            selectedEntry !== null && entry.speciesId === selectedEntry.speciesId;
          const drawSync =
            !deferOffscreenPortraits ||
            isSelectedCard ||
            orderIndex < syncPortraitPrefixLimit;
          const card = buildCodexCard(entry, selectedEntry, drawSync);
          targetGrid.appendChild(card);
          if (deferOffscreenCards) {
            hydratedOrderSlots[orderIndex] = card;
          } else {
            renderedCardButtons.push(card);
          }
          continue;
        }

        ensureAnchorMounted();
        if (orderIndex === selectedGlobalIndex) {
          continue;
        }
        pendingHydrationTasks.push({
          targetGrid,
          entry,
          orderIndex,
          beforeNode:
            anchoredSelectedCard !== null && orderIndex < selectedGlobalIndex
              ? anchoredSelectedCard
              : null,
        });
      }
      ensureAnchorMounted();
    };

    if (partition.useSectionedLayout) {
      gridContainer.className = 'nc-codex-sections';
      const sections = buildCodexSectionDescriptors(partition);
      for (const sec of sections) {
        if (sec.entries.length === 0) {
          continue;
        }
        const { sectionEl, secGrid } = createCodexSectionElement(
          sec,
          partition.canCollapseUndiscovered,
          partition.hideUndiscoveredCards,
        );
        if (secGrid !== null) {
          mountEntriesIntoGrid(secGrid, sec.entries);
        }
        gridContainer.appendChild(sectionEl);
      }
    } else {
      gridContainer.className = 'nc-codex-grid';
      mountEntriesIntoGrid(gridContainer, partition.orderedEntries);
    }

    if (deferOffscreenCards) {
      rebuildRenderedCardButtonsFromSlots();
      if (!hasPendingHydrationCards()) {
        clearPendingHydration();
      }
    }

    if (activeCardSpeciesId !== null) {
      const cardToRefocus = renderedCardButtons.find(
        (card) => card.dataset.speciesId === activeCardSpeciesId,
      );
      focusElementSafely(cardToRefocus);
    }

    if (pendingPortraitQueue.length > 0 || hasPendingHydrationCards()) {
      schedulePortraitBatch();
    }

    renderDetailPanel(selectedEntry);
    queueGridScrollVeil();
  }

  // =========================================================================
  // Event Delegation & Keyboard Handling
  // =========================================================================
  const onFilterClick = (event: MouseEvent): void => {
    if (destroyed || !openState) {
      return;
    }
    const btn = findAncestorButtonWithAttr(
      event.target,
      'button[data-filter-kind]',
      'filterKind',
      'data-filter-kind',
      filterBar,
    );
    if (!btn) {
      return;
    }
    const kind = readDataAttrSafe(btn, 'filterKind', 'data-filter-kind');
    const val = readDataAttrSafe(btn, 'filterValue', 'data-filter-value');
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
    emitCodexUiSound(options, 'focus');
  };

  const onSearchInput = (): void => {
    if (destroyed || !openState) {
      return;
    }
    const nextVal = typeof searchInput.value === 'string' ? searchInput.value : '';
    if (nextVal === searchQuery) {
      return;
    }
    searchQuery = nextVal;
    searchClearBtn.hidden = searchQuery.length === 0;
    renderCodexView();
  };

  const onSearchClearClick = (): void => {
    if (destroyed || !openState) {
      return;
    }
    const rawVal = typeof searchInput.value === 'string' ? searchInput.value : '';
    if (searchQuery.length === 0 && rawVal.length === 0) {
      return;
    }
    setSearchQuery('');
    renderCodexView();
    focusElementSafely(searchInput);
    emitCodexUiSound(options, 'focus');
  };

  const onDetailClick = (event: MouseEvent): void => {
    if (destroyed || !openState) {
      return;
    }
    const btn = findAncestorButtonWithAttr(
      event.target,
      'button[data-skip-species-id]',
      'skipSpeciesId',
      'data-skip-species-id',
      detailPane,
    );
    if (!btn) {
      return;
    }
    const spId = readDataAttrSafe(btn, 'skipSpeciesId', 'data-skip-species-id')?.trim() ?? '';
    if (spId.length === 0) {
      return;
    }
    if (skippedSpeciesIds.has(spId)) {
      skippedSpeciesIds.delete(spId);
    } else {
      skippedSpeciesIds.add(spId);
    }
    if (persistSkipState) {
      saveSkippedSpecies(skippedSpeciesIds);
    }
    renderCodexView();
    const replacementSkipBtn = detailPane.querySelector?.('button[data-skip-species-id]');
    if (isFocusableLike(replacementSkipBtn)) {
      focusElementSafely(replacementSkipBtn);
    } else {
      focusElementSafely(closeBtn);
    }
    emitCodexUiSound(options, 'confirm');
  };

  const onGridClick = (event: MouseEvent): void => {
    if (destroyed || !openState) {
      return;
    }
    const action = findGridActionButton(event.target, gridContainer);
    if (action.kind === 'reset') {
      floorFilter = 'all';
      clanFilter = 'all';
      elementFilter = 'all';
      statusFilter = 'all';
      weaknessOnly = false;
      setSearchQuery('');
      renderCodexView();
      const focusTarget = renderedCardButtons[0] ?? searchInput;
      focusElementSafely(focusTarget);
      emitCodexUiSound(options, 'focus');
      return;
    }
    if (action.kind === 'toggle') {
      undiscoveredCollapsed = !undiscoveredCollapsed;
      renderCodexView();
      const replacementToggle = gridContainer.querySelector?.('button[data-toggle-undiscovered]');
      if (isFocusableLike(replacementToggle)) {
        focusElementSafely(replacementToggle);
      }
      emitCodexUiSound(options, 'focus');
      return;
    }
    let speciesId: string | null = action.kind === 'card' ? action.speciesId : null;
    if (
      speciesId === null &&
      action.kind === 'none' &&
      !action.hitBoundary &&
      event.target !== null &&
      event.target !== undefined
    ) {
      for (const candidate of renderedCardButtons) {
        if (candidate === event.target || isNodeInside(candidate, event.target)) {
          speciesId = readDataAttrSafe(candidate, 'speciesId', 'data-species-id');
          break;
        }
      }
    }
    if (!speciesId || speciesId === selectedSpeciesId) {
      return;
    }
    clearPendingLocateTarget();
    selectedSpeciesId = speciesId;
    syncSelectedCardInPlace();
    emitCodexUiSound(options, 'focus');
  };

  const onBackdropClick = (event: MouseEvent): void => {
    if (destroyed || !openState) {
      return;
    }
    if (event.target === backdrop) {
      close();
    }
  };

  const onCloseBtnClick = (): void => {
    if (destroyed || !openState) {
      return;
    }
    close();
  };

  const onGuideLocateClick = (): void => {
    if (destroyed || !openState) {
      return;
    }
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
    const parentClassList = backdrop.parentElement?.classList;
    const reduced =
      hostMotion === 'reduced'
        ? true
        : hostMotion === 'full'
          ? false
          : parentClassList?.contains('nc-motion--full')
            ? false
            : parentClassList?.contains('nc-motion--reduced')
              ? true
              : resolveEffectiveMotionMode(
                  !readCodexPersistSkipState(options) ? null : loadStoredMotionMode(),
                  detectOsReducedMotion(),
                ) === 'reduced';
    targetCard?.scrollIntoView?.({
      block: 'nearest',
      behavior: reduced ? 'auto' : 'smooth',
    });
    if (targetCard !== undefined && hasPendingHydrationCards()) {
      pendingLocateScrollTarget = targetCard;
      pendingLocateOrderIndex = hydratedOrderSlots.indexOf(targetCard);
    } else {
      clearPendingLocateTarget();
    }
    emitCodexUiSound(options, 'confirm');
  };

  const onGuideMissingClick = (): void => {
    if (destroyed || !openState) {
      return;
    }
    statusFilter = statusFilter === 'unbound' ? 'all' : 'unbound';
    renderCodexView();
    emitCodexUiSound(options, 'focus');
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
    if (target === null || target === undefined || typeof target !== 'object') {
      return false;
    }
    let isEditable = target === searchInput;
    const el = target as {
      readonly tagName?: unknown;
      readonly isContentEditable?: unknown;
      readonly isConnected?: unknown;
    };
    if (!isEditable) {
      try {
        const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
          isEditable = true;
        }
      } catch {
        // Continue checking isContentEditable independently.
      }
    }
    if (!isEditable) {
      try {
        isEditable = el.isContentEditable === true;
      } catch {
        isEditable = false;
      }
    }
    if (!isEditable) {
      return false;
    }
    try {
      if (el.isConnected === false) {
        return false;
      }
    } catch {
      // Ignore restricted/throwing isConnected getter on stubs.
    }
    if (isHiddenFlag(el)) {
      return false;
    }
    if (safeClosest(el, '[hidden]') != null) {
      return false;
    }
    return true;
  };

  const MAX_DIALOG_SCAN = 1024;
  const MAX_ANCESTOR_DEPTH = 64;

  const getComputedStyleSafe = (el: unknown): CSSStyleDeclaration | null => {
    if (typeof window === 'undefined' || window === null) {
      return null;
    }
    try {
      const fn = window.getComputedStyle;
      if (typeof fn !== 'function') {
        return null;
      }
      return fn.call(window, el as Element) ?? null;
    } catch {
      return null;
    }
  };

  const isNonElementNode = (node: unknown): boolean => {
    if (typeof node !== 'object' || node === null) {
      return true;
    }
    if (
      (typeof document !== 'undefined' && document !== null && node === document) ||
      (ownerDoc !== null && node === ownerDoc)
    ) {
      return true;
    }
    try {
      const nodeType = (node as { readonly nodeType?: unknown }).nodeType;
      return typeof nodeType === 'number' && nodeType !== 1;
    } catch {
      return false;
    }
  };

  const isHtmlRootElement = (node: unknown): boolean => {
    if (typeof node !== 'object' || node === null) {
      return false;
    }
    try {
      if (
        typeof document !== 'undefined' &&
        document !== null &&
        document.documentElement != null &&
        node === document.documentElement
      ) {
        return true;
      }
      if (ownerDoc !== null && ownerDoc.documentElement != null && node === ownerDoc.documentElement) {
        return true;
      }
      const tag = (node as { readonly tagName?: unknown }).tagName;
      return typeof tag === 'string' && tag.trim().toUpperCase() === 'HTML';
    } catch {
      return false;
    }
  };

  const getNextParent = (node: unknown): unknown => {
    if (node === null || node === undefined || typeof node !== 'object' || isHtmlRootElement(node)) {
      return null;
    }
    try {
      const parentElement = (node as { readonly parentElement?: unknown }).parentElement;
      if (parentElement !== undefined && parentElement !== null) {
        return parentElement;
      }
    } catch {
      // Fall back to parentNode below.
    }
    try {
      return (node as { readonly parentNode?: unknown }).parentNode ?? null;
    } catch {
      return null;
    }
  };

  const safeClosest = (el: unknown, selector: string): unknown => {
    if (el === null || el === undefined || typeof el !== 'object') {
      return null;
    }
    try {
      const fn = (el as { readonly closest?: unknown }).closest;
      if (typeof fn !== 'function') {
        return null;
      }
      return (fn as (sel: string) => unknown).call(el, selector) ?? null;
    } catch {
      return null;
    }
  };

  const safeGetAttribute = (el: unknown, name: string): string | null => {
    if (el === null || el === undefined || typeof el !== 'object') {
      return null;
    }
    try {
      const fn = (el as { readonly getAttribute?: unknown }).getAttribute;
      if (typeof fn !== 'function') {
        return null;
      }
      const value = (fn as (attr: string) => unknown).call(el, name);
      return typeof value === 'string' ? value : null;
    } catch {
      return null;
    }
  };

  const isHiddenFlag = (el: unknown): boolean => {
    if (el === null || el === undefined || typeof el !== 'object') {
      return false;
    }
    try {
      return (el as { readonly hidden?: unknown }).hidden === true;
    } catch {
      return false;
    }
  };

  const getInlineStyleSafe = (el: unknown): unknown => {
    if (el === null || el === undefined || typeof el !== 'object') {
      return null;
    }
    try {
      return (el as { readonly style?: unknown }).style ?? null;
    } catch {
      return null;
    }
  };

  const readStylePropSafe = (
    style: unknown,
    prop: 'display' | 'visibility' | 'zIndex' | 'position',
  ): unknown => {
    if (style === null || style === undefined || typeof style !== 'object') {
      return undefined;
    }
    try {
      return (style as Record<string, unknown>)[prop];
    } catch {
      return undefined;
    }
  };

  const isHiddenDisplay = (value: unknown): boolean =>
    typeof value === 'string' && value.trim().toLowerCase() === 'none';

  const isHiddenVisibility = (value: unknown): boolean => {
    if (typeof value !== 'string') {
      return false;
    }
    const normalized = value.trim().toLowerCase();
    return normalized === 'hidden' || normalized === 'collapse';
  };

  const isFlexOrGridDisplay = (value: unknown): boolean => {
    if (typeof value !== 'string') {
      return false;
    }
    const normalized = value.trim().toLowerCase();
    return (
      normalized === 'flex' ||
      normalized === 'inline-flex' ||
      normalized === 'grid' ||
      normalized === 'inline-grid'
    );
  };

  const isCssWideKeyword = (value: string): boolean =>
    value === 'inherit' ||
    value === 'initial' ||
    value === 'unset' ||
    value === 'revert' ||
    value === 'revert-layer';

  const parseNumericZIndex = (raw: unknown): number | null => {
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      return raw;
    }
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (trimmed !== '' && trimmed.toLowerCase() !== 'auto') {
        const parsed = Number(trimmed);
        if (Number.isFinite(parsed)) {
          return parsed;
        }
      }
    }
    return null;
  };

  const getComputedStyleCached = (
    el: unknown,
    styleCache?: Map<unknown, CSSStyleDeclaration | null>,
  ): CSSStyleDeclaration | null => {
    if (styleCache !== undefined && styleCache.has(el)) {
      return styleCache.get(el) ?? null;
    }
    const computed = getComputedStyleSafe(el);
    if (styleCache !== undefined) {
      styleCache.set(el, computed);
    }
    return computed;
  };

  const isZIndexEffectiveOnNode = (
    cur: unknown,
    inlineStyle: unknown,
    computed: CSSStyleDeclaration | null | undefined,
    styleCache?: Map<unknown, CSSStyleDeclaration | null>,
  ): boolean => {
    const inlinePosRaw = readStylePropSafe(inlineStyle, 'position');
    const inlinePos =
      typeof inlinePosRaw === 'string' ? inlinePosRaw.trim().toLowerCase() : '';
    let effectivePos = inlinePos;
    if (effectivePos === '' || isCssWideKeyword(effectivePos)) {
      const resolvedComputed =
        computed !== undefined ? computed : getComputedStyleCached(cur, styleCache);
      const computedPosRaw = readStylePropSafe(resolvedComputed, 'position');
      effectivePos =
        typeof computedPosRaw === 'string' ? computedPosRaw.trim().toLowerCase() : '';
    }
    if (effectivePos !== 'static') {
      return true;
    }
    const parent = getNextParent(cur);
    if (isNonElementNode(parent)) {
      return false;
    }
    const parentInlineRaw = readStylePropSafe(getInlineStyleSafe(parent), 'display');
    const parentInline =
      typeof parentInlineRaw === 'string' ? parentInlineRaw.trim().toLowerCase() : '';
    if (parentInline !== '' && !isCssWideKeyword(parentInline)) {
      return isFlexOrGridDisplay(parentInline);
    }
    const parentComputed = getComputedStyleCached(parent, styleCache);
    return (
      parentComputed !== null && isFlexOrGridDisplay(readStylePropSafe(parentComputed, 'display'))
    );
  };

  const isElementVisible = (
    el: unknown,
    styleCache?: Map<unknown, CSSStyleDeclaration | null>,
  ): boolean => {
    try {
      if (isNonElementNode(el)) {
        return false;
      }
      if (safeClosest(el, '[hidden]') != null) {
        return false;
      }
      // Pass 1: cheap inline/attribute ancestor walk (no getComputedStyle calls).
      let cur: unknown = el;
      let depth = 0;
      const seen = new Set<unknown>();
      const chain: unknown[] = [];
      while (
        cur !== null &&
        cur !== undefined &&
        typeof cur === 'object' &&
        depth < MAX_ANCESTOR_DEPTH
      ) {
        if (isNonElementNode(cur) || seen.has(cur)) {
          break;
        }
        seen.add(cur);
        depth += 1;
        if (isHiddenFlag(cur)) {
          return false;
        }
        const ariaHidden = safeGetAttribute(cur, 'aria-hidden');
        if (ariaHidden !== null && ariaHidden.trim().toLowerCase() === 'true') {
          return false;
        }
        if (safeGetAttribute(cur, 'hidden') !== null) {
          return false;
        }
        const inlineStyle = getInlineStyleSafe(cur);
        if (
          isHiddenDisplay(readStylePropSafe(inlineStyle, 'display')) ||
          isHiddenVisibility(readStylePropSafe(inlineStyle, 'visibility'))
        ) {
          return false;
        }
        chain.push(cur);
        if (isHtmlRootElement(cur)) {
          break;
        }
        cur = getNextParent(cur);
      }
      // Pass 2: computed display/visibility walk only on the collected ancestor chain.
      for (let i = 0; i < chain.length; i += 1) {
        const computed = getComputedStyleCached(chain[i], styleCache);
        if (
          computed !== null &&
          (isHiddenDisplay(readStylePropSafe(computed, 'display')) ||
            isHiddenVisibility(readStylePropSafe(computed, 'visibility')))
        ) {
          return false;
        }
      }
      return true;
    } catch {
      return false;
    }
  };

  const inspectVisibleDialogZIndex = (
    el: unknown,
    stopAt: unknown,
    styleCache?: Map<unknown, CSSStyleDeclaration | null>,
  ): number | null => {
    try {
      if (isNonElementNode(el)) {
        return null;
      }
      if (safeClosest(el, '[hidden]') != null) {
        return null;
      }
      // Pass 1: cheap inline/attribute ancestor walk (0 getComputedStyle calls).
      let cur: unknown = el;
      let depth = 0;
      const seen = new Set<unknown>();
      const chain: unknown[] = [];
      while (
        cur !== null &&
        cur !== undefined &&
        typeof cur === 'object' &&
        depth < MAX_ANCESTOR_DEPTH
      ) {
        if ((stopAt !== null && cur === stopAt) || isNonElementNode(cur) || seen.has(cur)) {
          break;
        }
        seen.add(cur);
        depth += 1;
        if (isHiddenFlag(cur)) {
          return null;
        }
        const ariaHidden = safeGetAttribute(cur, 'aria-hidden');
        if (ariaHidden !== null && ariaHidden.trim().toLowerCase() === 'true') {
          return null;
        }
        if (safeGetAttribute(cur, 'hidden') !== null) {
          return null;
        }
        const inlineStyle = getInlineStyleSafe(cur);
        if (
          isHiddenDisplay(readStylePropSafe(inlineStyle, 'display')) ||
          isHiddenVisibility(readStylePropSafe(inlineStyle, 'visibility'))
        ) {
          return null;
        }
        chain.push(cur);
        if (isHtmlRootElement(cur)) {
          break;
        }
        cur = getNextParent(cur);
      }
      // Pass 2: single cached getComputedStyle per node in chain for visibility + effective z-index.
      let outermost: number | null = null;
      for (let i = 0; i < chain.length; i += 1) {
        const node = chain[i];
        const computed = getComputedStyleCached(node, styleCache);
        if (
          computed !== null &&
          (isHiddenDisplay(readStylePropSafe(computed, 'display')) ||
            isHiddenVisibility(readStylePropSafe(computed, 'visibility')))
        ) {
          return null;
        }
        const inlineStyle = getInlineStyleSafe(node);
        let parsedZ = parseNumericZIndex(readStylePropSafe(inlineStyle, 'zIndex'));
        if (parsedZ === null && computed !== null) {
          parsedZ = parseNumericZIndex(readStylePropSafe(computed, 'zIndex'));
        }
        if (parsedZ !== null && isZIndexEffectiveOnNode(node, inlineStyle, computed, styleCache)) {
          outermost = parsedZ;
        }
      }
      return outermost ?? 0;
    } catch {
      return null;
    }
  };

  const getEffectiveZIndex = (
    el: unknown,
    stopAt: unknown,
    styleCache?: Map<unknown, CSSStyleDeclaration | null>,
  ): number => {
    try {
      let cur: unknown = el;
      let depth = 0;
      let outermost: number | null = null;
      const seen = new Set<unknown>();
      while (
        cur !== null &&
        cur !== undefined &&
        typeof cur === 'object' &&
        depth < MAX_ANCESTOR_DEPTH
      ) {
        if ((stopAt !== null && cur === stopAt) || isNonElementNode(cur) || seen.has(cur)) {
          break;
        }
        seen.add(cur);
        depth += 1;
        const inlineStyle = getInlineStyleSafe(cur);
        let parsedZ = parseNumericZIndex(readStylePropSafe(inlineStyle, 'zIndex'));
        let computed: CSSStyleDeclaration | null | undefined;
        if (parsedZ === null) {
          computed = getComputedStyleCached(cur, styleCache);
          if (computed !== null) {
            parsedZ = parseNumericZIndex(readStylePropSafe(computed, 'zIndex'));
          }
        }
        if (parsedZ !== null && isZIndexEffectiveOnNode(cur, inlineStyle, computed, styleCache)) {
          outermost = parsedZ;
        }
        if (isHtmlRootElement(cur)) {
          break;
        }
        cur = getNextParent(cur);
      }
      return outermost ?? 0;
    } catch {
      return 0;
    }
  };

  const findLowestCommonAncestor = (a: unknown, b: unknown): unknown => {
    try {
      if (isNonElementNode(a) || isNonElementNode(b)) {
        return null;
      }
      const ancestorsA = new Set<unknown>();
      let curA: unknown = a;
      let depthA = 0;
      while (
        curA !== null &&
        curA !== undefined &&
        typeof curA === 'object' &&
        depthA < MAX_ANCESTOR_DEPTH
      ) {
        if (isNonElementNode(curA) || ancestorsA.has(curA)) {
          break;
        }
        ancestorsA.add(curA);
        depthA += 1;
        if (isHtmlRootElement(curA)) {
          break;
        }
        curA = getNextParent(curA);
      }
      let curB: unknown = b;
      let depthB = 0;
      const seenB = new Set<unknown>();
      while (
        curB !== null &&
        curB !== undefined &&
        typeof curB === 'object' &&
        depthB < MAX_ANCESTOR_DEPTH
      ) {
        if (isNonElementNode(curB) || seenB.has(curB)) {
          break;
        }
        if (ancestorsA.has(curB)) {
          return curB;
        }
        seenB.add(curB);
        depthB += 1;
        if (isHtmlRootElement(curB)) {
          break;
        }
        curB = getNextParent(curB);
      }
      return null;
    } catch {
      return null;
    }
  };

  const hasHigherOpenDialog = (allowSameZEarlierActive = false): boolean => {
    try {
      const styleCache = new Map<unknown, CSSStyleDeclaration | null>();
      const active = getActiveElement();
      const activeDialog = safeClosest(active, '[role="dialog"]') as HTMLElement | null;

      type DialogRelation =
        | { readonly kind: 'nested'; readonly otherAbove: boolean }
        | { readonly kind: 'sibling'; readonly selfZ: number; readonly otherZ: number };

      const inspectAndCompareDialog = (
        other: unknown,
        fallbackBoundary: unknown,
      ): DialogRelation | null => {
        const lca = findLowestCommonAncestor(modal, other);
        if (lca === other) {
          if (!isElementVisible(other, styleCache)) {
            return null;
          }
          const selfRelZ = getEffectiveZIndex(modal, lca, styleCache);
          return { kind: 'nested', otherAbove: selfRelZ < 0 };
        }
        if (lca === modal) {
          const otherRelZ = inspectVisibleDialogZIndex(other, lca, styleCache);
          if (otherRelZ === null) {
            return null;
          }
          return { kind: 'nested', otherAbove: otherRelZ >= 0 };
        }
        const stopBoundary = lca ?? fallbackBoundary;
        const otherZ = inspectVisibleDialogZIndex(other, stopBoundary, styleCache);
        if (otherZ === null) {
          return null;
        }
        const selfZ = getEffectiveZIndex(modal, stopBoundary, styleCache);
        return {
          kind: 'sibling',
          selfZ,
          otherZ,
        };
      };

      const scanDialogList = (
        root: unknown,
        fallbackBoundary: unknown,
      ): {
        readonly foundSelf: boolean;
        readonly selfIdx: number;
        readonly activeDialogIdx: number;
        readonly snapshot: readonly (HTMLElement | undefined)[];
        readonly boundary: unknown;
      } | null => {
        if (root === null || root === undefined || typeof root !== 'object') {
          return null;
        }
        let dialogs: ArrayLike<Element> | null | undefined = null;
        try {
          const qsa = (
            root as { readonly querySelectorAll?: (selector: string) => ArrayLike<Element> }
          ).querySelectorAll;
          if (typeof qsa === 'function') {
            dialogs = qsa.call(root, '[role="dialog"]');
          }
        } catch {
          dialogs = null;
        }
        if (dialogs === null || dialogs === undefined) {
          return null;
        }
        let dialogCount = 0;
        try {
          const rawLen = dialogs.length;
          dialogCount =
            typeof rawLen === 'number' && Number.isFinite(rawLen) && rawLen > 0
              ? Math.min(Math.floor(rawLen), MAX_DIALOG_SCAN)
              : 0;
        } catch {
          dialogCount = 0;
        }
        let selfIdx = -1;
        let activeDialogIdx = -1;
        const snapshot: Array<HTMLElement | undefined> = [];
        for (let i = 0; i < dialogCount; i += 1) {
          let dlg: HTMLElement | undefined;
          try {
            dlg = dialogs[i] as HTMLElement | undefined;
          } catch {
            dlg = undefined;
          }
          snapshot.push(dlg);
          if (!dlg) {
            continue;
          }
          if (dlg === modal) {
            selfIdx = i;
          }
          if (activeDialog !== null && dlg === activeDialog) {
            activeDialogIdx = i;
          }
        }
        return {
          foundSelf: selfIdx >= 0,
          selfIdx,
          activeDialogIdx,
          snapshot,
          boundary: fallbackBoundary,
        };
      };

      const liveDoc = typeof document !== 'undefined' && document !== null ? document : null;
      const docRoot = liveDoc ?? ownerDoc;
      const docScan = docRoot !== null ? scanDialogList(docRoot, null) : null;
      const ownerDocScan =
        (docScan === null || !docScan.foundSelf) && ownerDoc !== null && ownerDoc !== docRoot
          ? scanDialogList(ownerDoc, null)
          : null;
      const scan =
        docScan !== null && docScan.foundSelf
          ? docScan
          : ownerDocScan !== null && ownerDocScan.foundSelf
            ? ownerDocScan
            : scanDialogList(container, container);

      if (scan !== null && scan.foundSelf) {
        let activeDialogRel: DialogRelation | null = null;
        let evaluatedActiveInDocScan = false;
        for (let i = 0; i < scan.snapshot.length; i += 1) {
          const dlg = scan.snapshot[i];
          if (!dlg || dlg === modal) {
            continue;
          }
          const rel = inspectAndCompareDialog(dlg, scan.boundary);
          if (rel === null) {
            continue;
          }
          if (i === scan.activeDialogIdx) {
            activeDialogRel = rel;
          }
          if (rel.kind === 'nested') {
            if (rel.otherAbove) {
              return true;
            }
          } else {
            const selfWinsSameZ = allowSameZEarlierActive && activeDialog === modal && rel.otherZ > 0;
            if (
              rel.otherZ > rel.selfZ ||
              (rel.otherZ === rel.selfZ && i > scan.selfIdx && !selfWinsSameZ)
            ) {
              return true;
            }
          }
        }
        if (docScan !== null && !docScan.foundSelf) {
          for (let i = 0; i < docScan.snapshot.length; i += 1) {
            const dlg = docScan.snapshot[i];
            if (!dlg || dlg === modal) {
              continue;
            }
            if (activeDialog !== null && dlg === activeDialog) {
              evaluatedActiveInDocScan = true;
            }
            const rel = inspectAndCompareDialog(dlg, null);
            if (rel === null) {
              continue;
            }
            if (rel.kind === 'nested') {
              if (rel.otherAbove) {
                return true;
              }
            } else if (
              rel.otherZ > rel.selfZ ||
              (allowSameZEarlierActive && activeDialog === dlg && rel.otherZ >= rel.selfZ)
            ) {
              return true;
            }
          }
        }
        if (activeDialog !== null && activeDialog !== modal) {
          if (scan.activeDialogIdx >= 0) {
            if (allowSameZEarlierActive && activeDialogRel !== null) {
              if (activeDialogRel.kind === 'nested') {
                return activeDialogRel.otherAbove;
              }
              if (
                activeDialogRel.otherZ > activeDialogRel.selfZ ||
                (activeDialogRel.otherZ === activeDialogRel.selfZ && activeDialogRel.otherZ > 0)
              ) {
                return true;
              }
            }
          } else if (!evaluatedActiveInDocScan) {
            const rel = inspectAndCompareDialog(activeDialog, null);
            if (rel !== null) {
              if (rel.kind === 'nested') {
                return rel.otherAbove;
              }
              return allowSameZEarlierActive ? rel.otherZ >= rel.selfZ : rel.otherZ > rel.selfZ;
            }
          }
        }
        return false;
      }

      let evaluatedActiveInDocScan = false;
      if (docScan !== null) {
        for (let i = 0; i < docScan.snapshot.length; i += 1) {
          const dlg = docScan.snapshot[i];
          if (!dlg || dlg === modal) {
            continue;
          }
          if (activeDialog !== null && dlg === activeDialog) {
            evaluatedActiveInDocScan = true;
          }
          const rel = inspectAndCompareDialog(dlg, null);
          if (rel === null) {
            continue;
          }
          if (rel.kind === 'nested') {
            if (rel.otherAbove) {
              return true;
            }
          } else if (
            rel.otherZ > rel.selfZ ||
            (allowSameZEarlierActive && activeDialog === dlg && rel.otherZ >= rel.selfZ)
          ) {
            return true;
          }
        }
      }

      if (activeDialog !== null && activeDialog !== modal && !evaluatedActiveInDocScan) {
        const rel = inspectAndCompareDialog(activeDialog, null);
        if (rel !== null) {
          if (rel.kind === 'nested') {
            return rel.otherAbove;
          }
          return allowSameZEarlierActive ? rel.otherZ >= rel.selfZ : rel.otherZ > rel.selfZ;
        }
      }
      return false;
    } catch {
      return false;
    }
  };

  const onWindowKeyDown = (event: KeyboardEvent): void => {
    if (!openState || destroyed || event.defaultPrevented) {
      return;
    }
    if (event.isComposing === true || event.key === 'Process') {
      return;
    }
    const key = event.key ?? '';
    const code = event.code ?? '';
    const noSystemModifier = !event.altKey && !event.ctrlKey && !event.metaKey;
    if (key === 'Escape') {
      if (hasHigherOpenDialog(true)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      const rawVal = typeof searchInput.value === 'string' ? searchInput.value : '';
      if (searchQuery.length > 0 || rawVal.length > 0) {
        const prevActive = getActiveElement();
        setSearchQuery('');
        renderCodexView();
        const prevHidden = prevActive !== null && isHiddenFlag(prevActive);
        if (
          prevActive === searchClearBtn ||
          (prevActive !== null && (!isNodeInside(modal, prevActive) || prevHidden))
        ) {
          focusElementSafely(searchInput);
        }
        emitCodexUiSound(options, 'focus');
        return;
      }
      if (!event.repeat) {
        close();
      }
      return;
    }
    if (!noSystemModifier) {
      return;
    }
    if (key === '/') {
      const prevActive = getActiveElement();
      if (isEditableElement(prevActive) || isEditableElement(event.target)) {
        return;
      }
      if (hasHigherOpenDialog(true)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      focusElementSafely(searchInput);
      searchInput.select?.();
      if (prevActive !== searchInput && !searchInput.disabled && !searchInput.hidden) {
        emitCodexUiSound(options, 'focus');
      }
      return;
    }
    if (
      (key === 'ArrowLeft' ||
        key === 'ArrowRight' ||
        key === 'ArrowUp' ||
        key === 'ArrowDown' ||
        key === 'Home' ||
        key === 'End') &&
      renderedCardButtons.length > 0
    ) {
      const activeEl = getActiveElement();
      if (isEditableElement(activeEl) || isEditableElement(event.target)) {
        return;
      }
      if (isNodeInside(detailPane, activeEl)) {
        return;
      }
      if ((key === 'Home' || key === 'End') && isNodeInside(filterBar, activeEl)) {
        return;
      }
      if (hasHigherOpenDialog(true)) {
        return;
      }
      clearPendingLocateTarget();
      let curIdx = renderedCardButtons.findIndex(
        (btn) => btn.dataset.speciesId === selectedSpeciesId,
      );
      if (hasPendingHydrationCards()) {
        const curCard = curIdx >= 0 ? renderedCardButtons[curIdx] : undefined;
        const selectedHasUnhydratedGap =
          curCard !== undefined &&
          hydratedOrderSlots.length > 0 &&
          hydratedOrderSlots.indexOf(curCard) !== curIdx;
        const needsFlush =
          key === 'End' ||
          curIdx < 0 ||
          (selectedHasUnhydratedGap && key !== 'Home') ||
          (key === 'ArrowRight' && curIdx >= renderedCardButtons.length - 1) ||
          (key === 'ArrowDown' && curIdx >= renderedCardButtons.length - 6);
        if (needsFlush) {
          flushAllPendingHydrationSync();
          curIdx = renderedCardButtons.findIndex(
            (btn) => btn.dataset.speciesId === selectedSpeciesId,
          );
        }
      }
      let nextCard = resolveGridArrowTarget(renderedCardButtons, curIdx, key);
      if (
        hasPendingHydrationCards() &&
        (key === 'ArrowDown' || key === 'ArrowRight') &&
        (nextCard === null || nextCard === renderedCardButtons[curIdx])
      ) {
        flushAllPendingHydrationSync();
        curIdx = renderedCardButtons.findIndex(
          (btn) => btn.dataset.speciesId === selectedSpeciesId,
        );
        nextCard = resolveGridArrowTarget(renderedCardButtons, curIdx, key);
      }
      const nextId = nextCard?.dataset.speciesId ?? null;
      if (nextCard && nextId) {
        event.preventDefault();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        if (nextId !== selectedSpeciesId) {
          selectedSpeciesId = nextId;
          syncSelectedCardInPlace();
          emitCodexUiSound(options, 'focus');
        }
        focusElementSafely(nextCard);
        nextCard.scrollIntoView?.({ block: 'nearest' });
      }
      return;
    }
    if (key === 'Tab' || code === 'Tab') {
      if (hasHigherOpenDialog(true)) {
        return;
      }
      clearPendingLocateTarget();
      if (hasPendingHydrationCards()) {
        flushAllPendingHydrationSync();
      }
      const focusables = getFocusableElements(modal);
      if (focusables.length === 0) {
        event.preventDefault();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        focusElementSafely(modal);
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!first || !last) {
        return;
      }
      const active = getActiveElement();
      const activeIndex = focusables.indexOf(active as HTMLElement);
      const insideModal = activeIndex >= 0 || active === modal;
      let targetEl: HTMLElement | null = null;
      if (event.shiftKey) {
        if (!insideModal || active === first || active === modal) {
          event.preventDefault();
          event.stopPropagation?.();
          event.stopImmediatePropagation?.();
          focusElementSafely(last);
          targetEl = last;
        } else {
          event.stopPropagation?.();
          event.stopImmediatePropagation?.();
          targetEl = activeIndex > 0 ? (focusables[activeIndex - 1] ?? null) : last;
        }
      } else if (!insideModal || active === last) {
        event.preventDefault();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        focusElementSafely(first);
        targetEl = first;
      } else {
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
        targetEl =
          active === modal
            ? first
            : activeIndex >= 0
              ? (focusables[activeIndex + 1] ?? null)
              : first;
      }
      if (targetEl !== null && (focusables.length > 1 || targetEl !== active)) {
        emitCodexUiSound(options, 'focus');
      }
    }
  };

  const onGridPaneScroll = (): void => {
    invalidateCardGeometryCache();
    queueGridScrollVeil();
  };

  filterBar.addEventListener('click', onFilterClick);
  searchInput.addEventListener('input', onSearchInput);
  searchClearBtn.addEventListener('click', onSearchClearClick);
  gridContainer.addEventListener('click', onGridClick);
  gridPane.addEventListener('scroll', onGridPaneScroll, { passive: true });
  detailPane.addEventListener('click', onDetailClick);
  backdrop.addEventListener('click', onBackdropClick);
  closeBtn.addEventListener('click', onCloseBtnClick);
  guideLocateBtn.addEventListener('click', onGuideLocateClick);
  guideMissingBtn.addEventListener('click', onGuideMissingClick);
  detailPane.addEventListener('scroll', queueDetailScrollCue, { passive: true });
  container.appendChild(backdrop);
  let attachedWinResize = false;
  try {
    if (
      typeof window !== 'undefined' &&
      window !== null &&
      typeof window.addEventListener === 'function'
    ) {
      window.addEventListener('resize', onWindowResize);
      attachedWinResize = true;
      window.addEventListener('keydown', onWindowKeyDown, true);
    }
  } catch (err) {
    if (attachedWinResize) {
      try { window.removeEventListener('resize', onWindowResize); } catch { /* ignore */ }
    }
    try { backdrop.remove(); } catch { /* ignore */ }
    throw err;
  }

  // =========================================================================
  // Controller API
  // =========================================================================
  function computeCodexSignature(codex: CodexView): string {
    const dpr = getHiDpiRatio();
    let sig = `${dpr}${DETAIL_SIG_FIELD}${codex.boundSpeciesCount}/${codex.totalSpecies}${DETAIL_SIG_FIELD}${codex.discoveredCount}${DETAIL_SIG_FIELD}${codex.completionPct}${DETAIL_SIG_FIELD}${codex.globalBonusSummary}${DETAIL_SIG_FIELD}${codex.nextTarget?.speciesId ?? ''}${DETAIL_SIG_FIELD}${codex.nextTarget?.floorLabel ?? ''}${DETAIL_SIG_FIELD}${codex.nextTarget?.summary ?? ''}`;
    for (const e of getSafeCodexEntries(codex)) {
      const affixSig = Array.isArray(e.signatureAffixes)
        ? e.signatureAffixes
            .filter(
              (
                a: CodexEntryView['signatureAffixes'][number],
              ): a is CodexEntryView['signatureAffixes'][number] => a != null,
            )
            .map(
              (a) =>
                `${a.id}${DETAIL_SIG_FIELD}${typeof a.name === 'string' ? a.name : ''}${DETAIL_SIG_FIELD}${a.polarity}${DETAIL_SIG_FIELD}${typeof a.summary === 'string' ? a.summary : ''}`,
            )
            .join(DETAIL_SIG_RECORD)
        : '';
      const statSig =
        e.baseStats != null && typeof e.baseStats === 'object' && !Array.isArray(e.baseStats)
          ? `${e.baseStats.maxHp}/${e.baseStats.atk}/${e.baseStats.def}/${e.baseStats.spd}`
          : '';
      const skillSig = Array.isArray(e.skills)
        ? e.skills
            .filter(
              (
                s: NonNullable<CodexEntryView['skills']>[number],
              ): s is NonNullable<CodexEntryView['skills']>[number] => s != null,
            )
            .map(
              (s) =>
                `${s.id}${DETAIL_SIG_FIELD}${typeof s.name === 'string' ? s.name : ''}${DETAIL_SIG_FIELD}${s.trigger}${DETAIL_SIG_FIELD}${s.costTag ?? ''}${DETAIL_SIG_FIELD}${s.rowTarget ?? ''}${DETAIL_SIG_FIELD}${typeof s.description === 'string' ? s.description : ''}`,
            )
            .join(DETAIL_SIG_RECORD)
        : '';
      const floorsSig = Array.isArray(e.floors) ? e.floors.join(',') : '';
      const nameSig = typeof e.name === 'string' ? e.name : '';
      const clanSig = String(e.clan ?? '');
      const elementSig = String(e.element ?? '');
      const raritySig = String(e.rarity ?? '');
      const bondHintSig = typeof e.bondHint === 'string' ? e.bondHint : '';
      const loreSig = typeof e.lore === 'string' ? e.lore : '';
      const minFloorSig =
        typeof e.minFloor === 'number' && Number.isFinite(e.minFloor) ? String(e.minFloor) : '';
      sig +=
        `${DETAIL_SIG_GROUP}${e.speciesId}${DETAIL_SIG_FIELD}${e.discovered ? '1' : '0'}` +
        `${DETAIL_SIG_FIELD}${e.boundCount}${DETAIL_SIG_FIELD}${e.habitatLabel ?? ''}` +
        `${DETAIL_SIG_FIELD}${floorsSig}${DETAIL_SIG_FIELD}${affixSig}${DETAIL_SIG_FIELD}${statSig}` +
        `${DETAIL_SIG_FIELD}${skillSig}${DETAIL_SIG_FIELD}${e.playstyleTip ?? ''}` +
        `${DETAIL_SIG_FIELD}${e.weaknessNote ?? ''}${DETAIL_SIG_FIELD}${nameSig}` +
        `${DETAIL_SIG_FIELD}${minFloorSig}${DETAIL_SIG_FIELD}${clanSig}` +
        `${DETAIL_SIG_FIELD}${elementSig}${DETAIL_SIG_FIELD}${raritySig}` +
        `${DETAIL_SIG_FIELD}${bondHintSig}${DETAIL_SIG_FIELD}${loreSig}`;
    }
    return sig;
  }

  function pruneBoundFromSkipped(codex: CodexView): boolean {
    if (skippedSpeciesIds.size === 0) {
      return false;
    }
    let pruned = false;
    for (const e of getSafeCodexEntries(codex)) {
      const boundCount = safeInt(safeFiniteNumberProp(e, 'boundCount', 0), 0);
      const spId = safeStringProp(e, 'speciesId', '');
      if (boundCount > 0 && spId.length > 0 && skippedSpeciesIds.delete(spId)) {
        pruned = true;
      }
    }
    if (pruned && persistSkipState) {
      saveSkippedSpecies(skippedSpeciesIds);
    }
    return pruned;
  }

  function createDocumentFragmentSafe(): DocumentFragment | null {
    const liveDoc = typeof document !== 'undefined' && document !== null ? document : null;
    const doc = canCreateElementOnDoc(liveDoc) ? liveDoc : ownerDoc;
    if (doc !== null && typeof doc.createDocumentFragment === 'function') {
      try {
        const frag = doc.createDocumentFragment();
        if (frag != null && typeof frag.appendChild === 'function') {
          return frag;
        }
      } catch {
        return null;
      }
    }
    return null;
  }

  function cancelPrewarmInternal(scheduleReleaseOnDirty: boolean): void {
    const rafId = prewarmRafId;
    const dirtyJob = prewarmJob !== null && prewarmJob.cursor > 0;
    prewarmRafId = null;
    prewarmJob = null;
    prewarmSourceCodex = null;
    if (dirtyJob) {
      // Prewarm slices already detached cached buttons into an offscreen fragment
      // or zeroed changed species canvases; invalidate warm signature so next open()
      // remounts all cards cleanly into live gridContainer via renderCodexView().
      lastCodexSignature = '';
    }
    if (rafId !== null) {
      try {
        if (
          typeof window !== 'undefined' &&
          window !== null &&
          typeof window.cancelAnimationFrame === 'function'
        ) {
          window.cancelAnimationFrame(rafId);
        }
      } catch {
        // Best-effort prewarm RAF teardown.
      }
    }
    if (scheduleReleaseOnDirty && !destroyed && !openState && dirtyJob) {
      scheduleClosedRelease();
    }
  }

  function cancelPrewarm(): void {
    cancelPrewarmInternal(true);
  }

  function rollbackPrewarmOnError(): void {
    cancelPrewarmInternal(false);
    cancelClosedReleaseTimer();
    if (destroyed || openState) {
      return;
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
    if (lastDetailHasMoreBelow) {
      setDetailHasMoreBelow(false);
    }
    if (lastGridHasMoreBelow) {
      setGridHasMoreBelow(false);
    }
    try {
      clearChildrenSafe(detailPane);
    } catch {
      // Best-effort detail cleanup on closed resource release.
    }
    try {
      clearChildrenSafe(gridContainer);
    } catch {
      // Best-effort grid cleanup on closed resource release.
    }
    lastDetailRenderSignature = '';
    lastCodexSignature = '';
    currentCodex = null;
    try {
      backdrop.hidden = true;
    } catch {
      // Best-effort backdrop hide during prewarm rollback.
    }
  }

  function stepPrewarmSlice(): void {
    prewarmRafId = null;
    if (destroyed || openState || prewarmJob === null) {
      cancelPrewarm();
      return;
    }
    const job = prewarmJob;
    try {
      if (job.cursor < job.tasks.length) {
        const end = Math.min(job.cursor + CODEX_PREWARM_BATCH_SIZE, job.tasks.length);
        for (let i = job.cursor; i < end; i += 1) {
          const task = job.tasks[i]!;
          const card = buildCodexCard(task.entry, job.selectedEntry, true);
          if (task.targetGrid !== null) {
            task.targetGrid.appendChild(card);
          } else {
            job.fallbackRoots.push(card);
          }
          job.stagedCards.push(card);
        }
        job.cursor = end;
        schedulePrewarmSlice();
        return;
      }

      // Final atomic commit slice while backdrop remains strictly hidden (0 focus steal, 0 scrollTop FSL).
      if (destroyed || openState || prewarmJob !== job) {
        cancelPrewarm();
        return;
      }
      pruneStaleCachedCards(job.safeEntries);
      currentCodex = job.codex;
      syncHeaderAndGuideBar(job.codex, job.safeEntries);
      syncFilterChipStates();
      renderedCardButtons = job.stagedCards;
      invalidateCardGeometryCache();
      selectedSpeciesId = job.selectedEntry ? job.selectedEntry.speciesId : null;
      gridContainer.className = job.gridClassName;
      if (job.fragment !== null) {
        if (typeof gridContainer.replaceChildren === 'function') {
          gridContainer.replaceChildren(job.fragment);
        } else {
          clearChildrenSafe(gridContainer);
          gridContainer.appendChild(job.fragment);
        }
      } else if (typeof gridContainer.replaceChildren === 'function') {
        gridContainer.replaceChildren(...job.fallbackRoots);
      } else {
        clearChildrenSafe(gridContainer);
        for (const root of job.fallbackRoots) {
          gridContainer.appendChild(root);
        }
      }
      if (job.stagedCards.length === 0 && lastGridHasMoreBelow) {
        setGridHasMoreBelow(false);
      }
      renderDetailPanel(job.selectedEntry, true);
      lastCodexSignature = job.signature;
      prewarmJob = null;
      prewarmSourceCodex = null;
    } catch {
      rollbackPrewarmOnError();
    }
  }

  function schedulePrewarmSlice(): void {
    if (destroyed || openState || prewarmJob === null || prewarmRafId !== null) {
      return;
    }
    if (!canDeferCardPortraits()) {
      while (!destroyed && !openState && prewarmJob !== null) {
        stepPrewarmSlice();
      }
      return;
    }
    let completedSync = false;
    const id = window.requestAnimationFrame(() => {
      completedSync = true;
      stepPrewarmSlice();
    });
    if (!completedSync && prewarmJob !== null) {
      prewarmRafId = id;
    }
  }

  function prewarm(codex: CodexView): void {
    if (destroyed || openState || codex == null || typeof codex !== 'object') {
      return;
    }
    const safeCodex = normalizeCodexSnapshot(codex);
    if (safeCodex === null) {
      return;
    }
    try {
      const pruned = pruneBoundFromSkipped(safeCodex);
      const nextSig = computeCodexSignature(safeCodex);
      if (!pruned && prewarmJob !== null && prewarmJob.signature === nextSig) {
        return;
      }
      if (!pruned && prewarmJob === null && lastCodexSignature === nextSig && !hasPendingHydrationCards()) {
        return;
      }
      cancelClosedReleaseTimer();
      cancelPrewarmInternal(false);
      cancelPortraitBatchRaf(true);
      // Invalidate any prior warm signature before slicing begins so preemption by open()/update()
      // never unhides a live gridContainer whose cached buttons were detached or canvases zeroed.
      lastCodexSignature = '';

      const safeEntries = getSafeCodexEntries(safeCodex);
      const partition = partitionCodexEntries(safeEntries);
      const fragment = createDocumentFragmentSafe();
      const fallbackRoots: HTMLElement[] = [];
      const tasks: PrewarmCardTask[] = [];
      let gridClassName = 'nc-codex-grid';

      if (partition.filtered.length === 0) {
        const empty = buildEmptyGridNotice();
        if (fragment !== null) {
          fragment.appendChild(empty);
        } else {
          fallbackRoots.push(empty);
        }
      } else if (partition.useSectionedLayout) {
        gridClassName = 'nc-codex-sections';
        const sections = buildCodexSectionDescriptors(partition);
        for (const sec of sections) {
          if (sec.entries.length === 0) {
            continue;
          }
          const { sectionEl, secGrid } = createCodexSectionElement(
            sec,
            partition.canCollapseUndiscovered,
            partition.hideUndiscoveredCards,
          );
          if (secGrid !== null) {
            for (const entry of sec.entries) {
              tasks.push({ targetGrid: secGrid, entry });
            }
          }
          if (fragment !== null) {
            fragment.appendChild(sectionEl);
          } else {
            fallbackRoots.push(sectionEl);
          }
        }
      } else {
        for (const entry of partition.orderedEntries) {
          tasks.push({ targetGrid: fragment, entry });
        }
      }

      prewarmJob = {
        codex: safeCodex,
        signature: nextSig,
        safeEntries,
        gridClassName,
        fragment,
        fallbackRoots,
        tasks,
        selectedEntry: partition.filtered.length === 0 ? null : partition.selectedEntry,
        stagedCards: [],
        cursor: 0,
      };
      prewarmSourceCodex = codex;
      schedulePrewarmSlice();
    } catch {
      rollbackPrewarmOnError();
    }
  }

  function releaseClosedResources(): void {
    closedReleaseTimerId = null;
    if (destroyed || openState) {
      return;
    }
    cancelPrewarmInternal(false);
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
    if (lastDetailHasMoreBelow) {
      setDetailHasMoreBelow(false);
    }
    if (lastGridHasMoreBelow) {
      setGridHasMoreBelow(false);
    }
    try {
      clearChildrenSafe(detailPane);
    } catch {
      // Best-effort detail cleanup on closed resource release.
    }
    try {
      clearChildrenSafe(gridContainer);
    } catch {
      // Best-effort grid cleanup on closed resource release.
    }
    lastDetailRenderSignature = '';
    lastCodexSignature = '';
    currentCodex = null;
  }

  function scheduleClosedRelease(): void {
    cancelClosedReleaseTimer();
    if (destroyed || openState) {
      return;
    }
    if (typeof setTimeout === 'function') {
      closedReleaseTimerId = setTimeout(releaseClosedResources, CODEX_CLOSED_RELEASE_DELAY_MS);
    } else {
      releaseClosedResources();
    }
  }

  function releaseClosedCache(): void {
    cancelClosedReleaseTimer();
    releaseClosedResources();
  }

  function canRestorePreviousFocusBeforeClose(): boolean {
    try {
      const target = previouslyFocused;
      if (!isFocusableLike(target) || isDocumentRootElement(target, ownerDoc)) {
        return false;
      }
      if (target.isConnected === false) {
        return false;
      }
      if ((typeof document !== 'undefined' && document !== null) || containerOwnerDoc !== null) {
        const active: unknown = getActiveElement();
        const activeEligible =
          active === null ||
          isDocumentRootElement(active, ownerDoc) ||
          isNodeInside(backdrop, active);
        if (!activeEligible) {
          return false;
        }
      }
      if (hasHigherOpenDialog(true)) {
        return false;
      }
      return isElementVisible(target);
    } catch {
      return false;
    }
  }

  function blurInternalFocus(capturedInternalActive?: unknown): void {
    const activeAfter = getActiveElement();
    if (
      activeAfter !== null &&
      ((capturedInternalActive !== undefined && activeAfter === capturedInternalActive) ||
        isNodeInside(backdrop, activeAfter))
    ) {
      try {
        (activeAfter as { readonly blur?: () => void }).blur?.();
      } catch {
        // Ignore restricted/detached DOM blur errors.
      }
    }
  }

  function restoreFocus(shouldRestore: boolean, capturedInternalActive?: unknown): void {
    const target = previouslyFocused;
    previouslyFocused = null;
    if (
      shouldRestore &&
      target !== null &&
      isFocusableLike(target) &&
      !isDocumentRootElement(target, ownerDoc)
    ) {
      focusElementSafely(target);
    }
    blurInternalFocus(capturedInternalActive);
  }

  function hideSilently(): void {
    if (!openState) {
      return;
    }
    const shouldRestore = canRestorePreviousFocusBeforeClose();
    openState = false;
    clearPendingLocateTarget();
    invalidateCardGeometryCache();
    cancelPrewarmInternal(false);
    cancelPortraitBatchRaf(false);
    cancelDetailScrollRaf();
    cachedComputedActiveExtraBottomPadPx = null;
    backdrop.hidden = true;
    restoreFocus(shouldRestore);
    scheduleClosedRelease();
  }

  function open(codex: CodexView): void {
    if (destroyed || codex == null || typeof codex !== 'object') {
      return;
    }
    const safeCodex = normalizeCodexSnapshot(codex);
    if (safeCodex === null) {
      return;
    }
    cancelClosedReleaseTimer();
    cancelPrewarmInternal(false);
    const wasClosed = !openState;
    const wasOpen = openState;
    const pruned = pruneBoundFromSkipped(safeCodex);
    const nextSig = computeCodexSignature(safeCodex);
    const codexChanged = pruned || nextSig !== lastCodexSignature;
    currentCodex = safeCodex;

    // Pre-write dialog stack check (0 Write->Read forced style recalc).
    const activeBeforeOpen = getActiveElement();
    const focusInsideBeforeOpen = !wasClosed && isNodeInside(modal, activeBeforeOpen);
    const higherOnOpen =
      wasClosed || !focusInsideBeforeOpen || codexChanged ? hasHigherOpenDialog(wasOpen) : false;

    if (wasClosed) {
      previouslyFocused =
        !higherOnOpen &&
        isFocusableLike(activeBeforeOpen) &&
        !isDocumentRootElement(activeBeforeOpen, ownerDoc) &&
        !isNodeInside(backdrop, activeBeforeOpen)
          ? activeBeforeOpen
          : null;
      openState = true;
      invalidateCardGeometryCache();
    }
    if (lastCodexSignature === '' || codexChanged) {
      lastCodexSignature = nextSig;
      try {
        renderCodexView();
      } catch (err) {
        // R69-B9E ([R159-6][P1]): Never restore stale prevSig after partial DOM wipe; always invalidate signature & scrub half-built DOM
        lastCodexSignature = '';
        lastDetailRenderSignature = '';
        cancelPortraitBatchRaf(true);
        cancelDetailScrollRaf();
        if (wasClosed) {
          openState = false;
          previouslyFocused = null;
          currentCodex = null;
          renderedCardButtons = [];
          invalidateCardGeometryCache();
          // Core [R157-3][P1]: open() canceled the idle release timer before renderCodexView(), so a
          // mid-render failure from closed state must immediately zero & release all cached/detail canvases.
          try {
            releaseClosedResources();
          } catch {
            // Best-effort closed canvas & DOM cleanup on open rollback.
          }
          try {
            clearChildrenSafe(gridContainer);
          } catch {
            // Best-effort DOM cleanup on open rollback.
          }
          try {
            clearChildrenSafe(detailPane);
          } catch {
            // Best-effort detail cleanup on open rollback.
          }
          try {
            backdrop.hidden = true;
          } catch {
            // Ignore throwing backdrop.hidden stub during rollback.
          }
        }
        throw err;
      }
      if (wasClosed && openState && !destroyed) {
        backdrop.hidden = false;
      }
    } else if (wasClosed && openState && !destroyed) {
      backdrop.hidden = false;
      resumePendingRenderedPortraits();
      scheduleDetailScrollCue();
      queueGridScrollVeil();
    }
    if (openState && !destroyed) {
      const activeAfterOpen = getActiveElement();
      const focusInsideModal = isNodeInside(modal, activeAfterOpen);
      if ((wasClosed || !focusInsideModal) && !higherOnOpen) {
        focusElementSafely(closeBtn);
      }
    }
  }

  function update(codex: CodexView): void {
    if (destroyed) {
      return;
    }
    if (!isSafeRecord(codex)) {
      cancelPrewarm();
      cancelPortraitBatchRaf(true);
      currentCodex = null;
      lastCodexSignature = '';
      hideSilently();
      return;
    }
    if (!openState) {
      // R69-B9G ([R161-10]): Same CodexView reference already queued for active prewarm
      // short-circuits in O(1) without re-normalizing all entries every frame.
      if (prewarmJob !== null && codex === prewarmSourceCodex) {
        return;
      }
      if (readPropStrict(codex, 'entries') === SAFE_PROP_THREW) {
        cancelPrewarm();
        cancelPortraitBatchRaf(true);
        currentCodex = null;
        lastCodexSignature = '';
        return;
      }
      // Preserve R26-04 closed-modal O(1) fast path: never walk entry skills/affixes while closed
      // unless an active prewarm job must be validated against an updated snapshot.
      const pruned = pruneBoundFromSkipped(codex);
      if (pruned) {
        cancelPrewarm();
        lastCodexSignature = '';
      } else if (prewarmJob !== null) {
        const safePrewarmCheck = normalizeCodexSnapshot(codex);
        if (
          safePrewarmCheck === null ||
          computeCodexSignature(safePrewarmCheck) !== prewarmJob.signature
        ) {
          cancelPrewarm();
        }
      }
      return;
    }
    const safeCodex = normalizeCodexSnapshot(codex);
    if (safeCodex === null) {
      cancelPrewarm();
      cancelPortraitBatchRaf(true);
      currentCodex = null;
      lastCodexSignature = '';
      hideSilently();
      return;
    }
    const pruned = pruneBoundFromSkipped(safeCodex);
    currentCodex = safeCodex;
    const nextSig = computeCodexSignature(safeCodex);
    if (pruned || nextSig !== lastCodexSignature) {
      lastCodexSignature = nextSig;
      try {
        renderCodexView();
      } catch (err) {
        lastCodexSignature = '';
        lastDetailRenderSignature = '';
        cancelPortraitBatchRaf(true);
        cancelDetailScrollRaf();
        throw err;
      }
    }
  }

  function close(): void {
    if (destroyed || !openState) {
      return;
    }
    hideSilently();
    onClose?.();
  }

  function isOpen(): boolean {
    return openState;
  }

  function destroy(): void {
    if (destroyed) {
      return;
    }
    const wasOpen = openState;
    let shouldRestore = false;
    let activeInsideBeforeDetach: unknown = null;
    try {
      shouldRestore = wasOpen ? canRestorePreviousFocusBeforeClose() : false;
      const curActive = getActiveElement();
      if (curActive !== null && isNodeInside(backdrop, curActive)) {
        activeInsideBeforeDetach = curActive;
      }
    } catch {
      shouldRestore = false;
    }
    destroyed = true;
    openState = false;
    cachedComputedActiveExtraBottomPadPx = null;
    try {
      // Detach global window listeners & cancel timers/RAFs FIRST inside per-call try/catch.
      try {
        if (
          typeof window !== 'undefined' &&
          window !== null &&
          typeof window.removeEventListener === 'function'
        ) {
          window.removeEventListener('resize', onWindowResize);
        }
      } catch {
        // Best-effort global listener teardown.
      }
      try {
        if (
          typeof window !== 'undefined' &&
          window !== null &&
          typeof window.removeEventListener === 'function'
        ) {
          window.removeEventListener('keydown', onWindowKeyDown, true);
        }
      } catch {
        // Best-effort global listener teardown.
      }
      cancelClosedReleaseTimer();
      cancelPrewarmInternal(false);
      cancelPortraitBatchRaf();
      // Invalidate any prior warm signature before slicing begins so preemption by open()/update()
      // never unhides a live gridContainer whose cached buttons were detached or canvases zeroed.
      lastCodexSignature = '';
      cancelDetailScrollRaf();
      try {
        filterBar.removeEventListener?.('click', onFilterClick);
      } catch {
        // Best-effort child listener teardown.
      }
      try {
        searchInput.removeEventListener?.('input', onSearchInput);
      } catch {
        // Best-effort child listener teardown.
      }
      try {
        searchClearBtn.removeEventListener?.('click', onSearchClearClick);
      } catch {
        // Best-effort child listener teardown.
      }
      try {
        gridContainer.removeEventListener?.('click', onGridClick);
      } catch {
        // Best-effort child listener teardown.
      }
      try {
        detailPane.removeEventListener?.('click', onDetailClick);
      } catch {
        // Best-effort child listener teardown.
      }
      try {
        backdrop.removeEventListener?.('click', onBackdropClick);
      } catch {
        // Best-effort child listener teardown.
      }
      try {
        closeBtn.removeEventListener?.('click', onCloseBtnClick);
      } catch {
        // Best-effort child listener teardown.
      }
      try {
        guideLocateBtn.removeEventListener?.('click', onGuideLocateClick);
      } catch {
        // Best-effort child listener teardown.
      }
      try {
        guideMissingBtn.removeEventListener?.('click', onGuideMissingClick);
      } catch {
        // Best-effort child listener teardown.
      }
      try {
        detailPane.removeEventListener?.('scroll', queueDetailScrollCue);
      } catch {
        // Best-effort child listener teardown.
      }
      try {
        gridPane.removeEventListener?.('scroll', onGridPaneScroll);
      } catch {
        // Best-effort child listener teardown.
      }
      currentCodex = null;
      releaseCanvases(detailCanvases);
      detailCanvases = [];
      for (const cachedCard of cardCacheBySpecies.values()) {
        releaseCanvases(cachedCard.canvases);
      }
      cardCacheBySpecies.clear();
      renderedCardButtons = [];
      invalidateCardGeometryCache();
      lastSkillCardEl = null;
      lastDetailRenderSignature = '';
      try {
        if (!backdrop.hidden) {
          backdrop.hidden = true;
        }
      } catch {
        // Ignore restricted DOM hidden setter errors.
      }
      lastCodexSignature = '';
      clearChildrenSafe(detailPane);
      clearChildrenSafe(gridContainer);
      try {
        backdrop.hidden = true;
      } catch {
        // Best-effort backdrop hide during teardown.
      }
      removeElementSafe(backdrop);
    } finally {
      try {
        if (wasOpen) {
          restoreFocus(shouldRestore, activeInsideBeforeDetach);
        } else {
          previouslyFocused = null;
          blurInternalFocus(activeInsideBeforeDetach);
        }
      } catch {
        previouslyFocused = null;
      }
    }
  }

  return { open, prewarm, cancelPrewarm, update, close, isOpen, destroy, releaseClosedCache };
}
