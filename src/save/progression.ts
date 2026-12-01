/**
 * Pure deterministic M3 Hub & Meta Progression rules for Nightcodex (夜谱).
 *
 * Architectural boundaries:
 * - Lives strictly outside `src/sim/**`; imports types strictly from `../sim/index`
 *   and default `CONTENT_PACK` from `../data/content-pack`.
 * - Pure integer evaluation: zero floating-point math, zero `Date.now()` / `Math.random()`.
 * - Authoritatively derives unlocked starters, starting relics, and difficulties from
 *   persistent codex & career counters so tampered hub selections can never leak into `Loadout`.
 */

import { CONTENT_PACK } from '../data/content-pack';
import type {
  Clan,
  CodexEntry,
  CodexSnapshot,
  ContentPack,
  DifficultyDef,
  Loadout,
  RunState,
  SpeciesDef,
  UnlockRuleDef,
} from '../sim/index';
import {
  DIFFICULTY_IDS,
  MAX_BEST_FLOOR,
  MAX_BOUNDED_RUN_INT,
  MAX_CODEX_ENTRIES,
  MAX_DEATH_CAUSE_LEN,
  MAX_ID_ARRAY_LEN,
  MAX_ID_LENGTH,
  MAX_META_UNLOCK_NOTICES,
  MAX_RELICS,
  buildChronicleEntryFromRunState,
  compareCodeUnits,
  isNonNegSafeInt,
  isPositiveSafeInt,
  isUnsafeKey,
  isValidBoundedId,
  isValidDifficultyId,
  recordRunChronicleEntry,
  safeNonNegInt,
  sanitizeChronicleForMeta,
  sanitizeDifficultyRecordsForMeta,
  updateDifficultyRecords,
  type DifficultyId,
  type DifficultyRecordsMap,
  type RunChronicleEntry,
} from './chronicleCore';

export const DEFAULT_STARTER_SPECIES_IDS = ['echo_eave', 'corrode_moss', 'ember_candle'] as const;

export const DEFAULT_DIFFICULTIES: readonly DifficultyDef[] = [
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

export const DEFAULT_UNLOCK_RULES: readonly UnlockRuleDef[] = [
  {
    id: 'default_starter_echo_eave',
    order: 1,
    reward: { kind: 'starter_species', speciesId: 'echo_eave' },
    condition: { kind: 'default' },
    title: '檐鸣兽',
    conditionLabel: '初始解锁',
    detail: '初始首发夜兽：越排游击与回声清场。',
  },
  {
    id: 'default_starter_corrode_moss',
    order: 2,
    reward: { kind: 'starter_species', speciesId: 'corrode_moss' },
    condition: { kind: 'default' },
    title: '苔蚀兽',
    conditionLabel: '初始解锁',
    detail: '初始首发夜兽：叠蚀压弱与稳健结契。',
  },
  {
    id: 'default_starter_ember_candle',
    order: 3,
    reward: { kind: 'starter_species', speciesId: 'ember_candle' },
    condition: { kind: 'default' },
    title: '烛烬兽',
    conditionLabel: '初始解锁',
    detail: '初始首发夜兽：燃血蓄薪与爆燃速攻。',
  },
  {
    id: 'default_difficulty_standard',
    order: 4,
    reward: { kind: 'difficulty', difficultyId: 'standard' },
    condition: { kind: 'default' },
    title: '常规夜行',
    conditionLabel: '初始解锁',
    detail: '标准夜行难度，适合稳步推进与结契入谱。',
  },
  {
    id: 'starter_corrode_rust',
    order: 10,
    reward: { kind: 'starter_species', speciesId: 'corrode_rust' },
    condition: { kind: 'clan_bound_count', clan: 'corrode', count: 3 },
    title: '锈蚀兽',
    conditionLabel: '蚀渊族入谱 3 种夜兽',
    detail: '解锁蚀渊族破壁首发夜兽「锈蚀兽」，专克重盾前排。',
  },
  {
    id: 'starter_seal_vermilion',
    order: 11,
    reward: { kind: 'starter_species', speciesId: 'seal_vermilion' },
    condition: { kind: 'clan_bound_count', clan: 'seal', count: 3 },
    title: '朱印兽',
    conditionLabel: '刻印族入谱 3 种夜兽',
    detail: '解锁刻印族火行首发夜兽「朱印兽」，擅借印记穿盾收割。',
  },
  {
    id: 'starter_echo_well',
    order: 12,
    reward: { kind: 'starter_species', speciesId: 'echo_well' },
    condition: { kind: 'clan_bound_count', clan: 'echo', count: 3 },
    title: '井鸣兽',
    conditionLabel: '幽鸣族入谱 3 种夜兽',
    detail: '解锁幽鸣族辅助首发夜兽「井鸣兽」，群愈渡能并安抚敌意。',
  },
  {
    id: 'starter_ember_shrine',
    order: 13,
    reward: { kind: 'starter_species', speciesId: 'ember_shrine' },
    condition: { kind: 'clan_bound_count', clan: 'ember', count: 3 },
    title: '龛烬兽',
    conditionLabel: '残薪族入谱 3 种夜兽',
    detail: '解锁残薪族木行首发夜兽「龛烬兽」，受创蓄薪并炼薪为盾。',
  },
  {
    id: 'relic_start_night_lantern',
    order: 20,
    reward: { kind: 'starting_relic', relicId: 'relic_night_lantern' },
    condition: { kind: 'codex_bound_count', count: 6 },
    title: '夜巡竹灯',
    conditionLabel: '兽谱累计入谱 6 种夜兽',
    detail: '解锁起始遗物「夜巡竹灯」：探索视野 +1，撤退敌意增幅减半。',
  },
  {
    id: 'relic_start_vermilion_cord',
    order: 21,
    reward: { kind: 'starting_relic', relicId: 'relic_vermilion_cord' },
    condition: { kind: 'codex_bound_count', count: 10 },
    title: '朱砂契绳',
    conditionLabel: '兽谱累计入谱 10 种夜兽',
    detail: '解锁起始遗物「朱砂契绳」：结契成功率 +18%，直伤略降。',
  },
  {
    id: 'relic_start_bronze_ruler',
    order: 22,
    reward: { kind: 'starting_relic', relicId: 'relic_bronze_ruler' },
    condition: { kind: 'codex_bound_count', count: 16 },
    title: '青铜镇尺',
    conditionLabel: '兽谱累计入谱 16 种夜兽',
    detail: '解锁起始遗物「青铜镇尺」：每战开场首发获得 14 点护盾。',
  },
  {
    id: 'starter_corrode_abyss',
    order: 30,
    reward: { kind: 'starter_species', speciesId: 'corrode_abyss' },
    condition: { kind: 'clan_complete', clan: 'corrode' },
    title: '渊蚀兽',
    conditionLabel: '蚀渊族全谱入谱',
    detail: '解锁蚀渊族稀有首发夜兽「渊蚀兽」，回合末自动续蚀控场。',
  },
  {
    id: 'starter_seal_script',
    order: 31,
    reward: { kind: 'starter_species', speciesId: 'seal_script' },
    condition: { kind: 'clan_complete', clan: 'seal' },
    title: '篆印兽',
    conditionLabel: '刻印族全谱入谱',
    detail: '解锁刻印族稀有首发夜兽「篆印兽」，极速封能与厚盾控场。',
  },
  {
    id: 'starter_echo_chime',
    order: 32,
    reward: { kind: 'starter_species', speciesId: 'echo_chime' },
    condition: { kind: 'clan_complete', clan: 'echo' },
    title: '磬鸣兽',
    conditionLabel: '幽鸣族全谱入谱',
    detail: '解锁幽鸣族稀有首发夜兽「磬鸣兽」，换阵震全阵并叠回声。',
  },
  {
    id: 'starter_ember_kiln',
    order: 33,
    reward: { kind: 'starter_species', speciesId: 'ember_kiln' },
    condition: { kind: 'clan_complete', clan: 'ember' },
    title: '窑烬兽',
    conditionLabel: '残薪族全谱入谱',
    detail: '解锁残薪族稀有首发夜兽「窑烬兽」，穿盾焚阵重焰核心。',
  },
  {
    id: 'difficulty_ashen',
    order: 40,
    reward: { kind: 'difficulty', difficultyId: 'ashen' },
    condition: { kind: 'codex_bound_count', count: 12 },
    title: '灰烬深夜',
    conditionLabel: '兽谱累计入谱 12 种夜兽',
    detail: '解锁深夜试炼「灰烬深夜」：敌强 +12%、初始敌盾 +3、每层起始敌意 +5。',
  },
  {
    id: 'difficulty_abyssal',
    order: 41,
    reward: { kind: 'difficulty', difficultyId: 'abyssal' },
    condition: { kind: 'runs_completed', count: 1 },
    title: '渊夜试炼',
    conditionLabel: '完成 1 次夜行通关',
    detail: '解锁高阶难度「渊夜试炼」：敌强 +25%、初始敌盾 +6、每层起始敌意 +10。',
  },
];

export interface HubLastRunSummary {
  readonly outcome: 'victory' | 'gameover';
  readonly floorReached: number;
  readonly maxFloors: number;
  readonly newlyPactedSpeciesIds: readonly string[];
  readonly battlesWon: number;
  readonly difficultyId: string;
  readonly deathCause: string | null;
  readonly relicsCollected?: number;
  readonly codexBoundBefore?: number;
}

export interface MetaUnlockNotice {
  readonly id: string;
  readonly kind: 'starter_species' | 'starting_relic' | 'difficulty';
  readonly title: string;
  readonly detail: string;
  readonly speciesId?: string;
  readonly relicId?: string;
  readonly difficultyId?: string;
}

export interface MetaProgress {
  readonly codex: CodexSnapshot;
  readonly unlockedRelicIds: readonly string[];
  readonly bestFloor: number;
  readonly runsCompleted: number;
  readonly runsAttempted: number;
  readonly unlockedStarterIds?: readonly string[];
  readonly unlockedStartingRelicIds?: readonly string[];
  readonly unlockedDifficultyIds?: readonly string[];
  readonly unlockedRuleIds?: readonly string[];
  readonly selectedStarterIds?: readonly string[];
  readonly selectedStartingRelicId?: string | null;
  readonly selectedDifficultyId?: string;
  readonly lastRunSummary?: HubLastRunSummary | null;
  readonly lastRunUnlocks?: readonly MetaUnlockNotice[];
  readonly chronicle?: readonly RunChronicleEntry[];
  readonly difficultyRecords?: DifficultyRecordsMap;
}

export interface EvaluatedUnlockRule {
  readonly rule: UnlockRuleDef;
  readonly unlocked: boolean;
  readonly current: number;
  readonly target: number;
  readonly remaining: number;
  readonly progressLabel: string;
}

export interface MetaEvaluationResult {
  readonly unlockedStarterIds: readonly string[];
  readonly unlockedStartingRelicIds: readonly string[];
  readonly unlockedDifficultyIds: readonly string[];
  readonly unlockedRuleIds: readonly string[];
  readonly rules: readonly EvaluatedUnlockRule[];
}

export interface HubSelectionInput {
  readonly starterIds?: readonly string[];
  readonly startingRelicId?: string | null;
  readonly difficultyId?: string;
}

export type HubSelectionResult =
  | { readonly ok: true; readonly meta: MetaProgress }
  | { readonly ok: false; readonly reason: string };

function isValidTrimmedId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value === value.trim() &&
    !isUnsafeKey(value)
  );
}

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function canonicalizeSafeIdList(
  existing: readonly string[],
  added?: readonly string[],
  allowedIds?: ReadonlySet<string>,
): readonly string[] {
  const merged: string[] = [];
  if (Array.isArray(existing)) {
    for (const raw of existing) {
      if (typeof raw !== 'string') {
        continue;
      }
      const trimmed = raw.trim();
      if (
        trimmed.length > 0 &&
        !isUnsafeKey(trimmed) &&
        (allowedIds === undefined || allowedIds.has(trimmed)) &&
        !merged.includes(trimmed)
      ) {
        merged.push(trimmed);
      }
    }
  }
  if (Array.isArray(added)) {
    for (const raw of added) {
      if (typeof raw !== 'string') {
        continue;
      }
      const trimmed = raw.trim();
      if (
        trimmed.length > 0 &&
        !isUnsafeKey(trimmed) &&
        (allowedIds === undefined || allowedIds.has(trimmed)) &&
        !merged.includes(trimmed)
      ) {
        merged.push(trimmed);
      }
    }
  }
  merged.sort(compareCodeUnits);
  return merged;
}

export function mergeCodexMonotonic(
  prev: CodexSnapshot | undefined,
  incoming: CodexSnapshot,
  authoritativeTotal: number | null = null,
  filter?: {
    readonly knownSpeciesIds?: ReadonlySet<string>;
    readonly knownAffixIds?: ReadonlySet<string>;
  },
): CodexSnapshot {
  const knownSpeciesIds = filter?.knownSpeciesIds;
  const knownAffixIds = filter?.knownAffixIds;
  const incomingObj = isRecordObject(incoming) ? incoming : null;
  const incomingEntries =
    incomingObj !== null && isRecordObject(incomingObj['entries'])
      ? (incomingObj['entries'] as Record<string, unknown>)
      : null;

  if (prev === undefined || !isRecordObject(prev)) {
    const cloned: Record<string, CodexEntry> = {};
    let pactedSpeciesCount = 0;
    if (incomingEntries !== null) {
      for (const key of Object.keys(incomingEntries)) {
        if (!isValidTrimmedId(key) || (knownSpeciesIds !== undefined && !knownSpeciesIds.has(key))) {
          continue;
        }
        const entry = Object.prototype.hasOwnProperty.call(incomingEntries, key)
          ? incomingEntries[key]
          : undefined;
        if (isRecordObject(entry)) {
          const pactedCount = isNonNegSafeInt(entry['pactedCount'])
            ? Math.min(MAX_BOUNDED_RUN_INT, entry['pactedCount'])
            : 0;
          const rawSeenCount = isNonNegSafeInt(entry['seenCount'])
            ? Math.min(MAX_BOUNDED_RUN_INT, entry['seenCount'])
            : 0;
          const seenCount = Math.max(pactedCount, rawSeenCount);
          if (pactedCount > 0) {
            pactedSpeciesCount += 1;
          }
          cloned[key] = {
            speciesId: key,
            seenCount,
            pactedCount,
            discoveredAffixes: canonicalizeSafeIdList(
              entry['discoveredAffixes'] as readonly string[],
              undefined,
              knownAffixIds,
            ),
          };
        }
      }
    }
    const rawTotal =
      authoritativeTotal !== null
        ? authoritativeTotal
        : incomingObj !== null && isNonNegSafeInt(incomingObj['totalSpeciesCount'])
          ? incomingObj['totalSpeciesCount']
          : 0;
    const totalSpeciesCount = Math.max(rawTotal, pactedSpeciesCount);
    const globalBonusBp =
      totalSpeciesCount > 0
        ? Math.min(1000, Math.floor((pactedSpeciesCount * 1000) / totalSpeciesCount))
        : 0;
    return {
      entries: cloned,
      pactedSpeciesCount,
      totalSpeciesCount,
      globalBonusBp,
    };
  }

  const prevEntries = isRecordObject(prev.entries)
    ? (prev.entries as Record<string, unknown>)
    : null;
  const mergedEntries: Record<string, CodexEntry> = {};
  if (prevEntries !== null) {
    for (const key of Object.keys(prevEntries)) {
      if (!isValidTrimmedId(key) || (knownSpeciesIds !== undefined && !knownSpeciesIds.has(key))) {
        continue;
      }
      const entry = Object.prototype.hasOwnProperty.call(prevEntries, key)
        ? prevEntries[key]
        : undefined;
      if (isRecordObject(entry)) {
        const pactedCount = isNonNegSafeInt(entry['pactedCount'])
          ? Math.min(MAX_BOUNDED_RUN_INT, entry['pactedCount'])
          : 0;
        const rawSeenCount = isNonNegSafeInt(entry['seenCount'])
          ? Math.min(MAX_BOUNDED_RUN_INT, entry['seenCount'])
          : 0;
        mergedEntries[key] = {
          speciesId: key,
          seenCount: Math.max(pactedCount, rawSeenCount),
          pactedCount,
          discoveredAffixes: canonicalizeSafeIdList(
            entry['discoveredAffixes'] as readonly string[],
            undefined,
            knownAffixIds,
          ),
        };
      }
    }
  }

  if (incomingEntries !== null) {
    for (const key of Object.keys(incomingEntries)) {
      if (!isValidTrimmedId(key) || (knownSpeciesIds !== undefined && !knownSpeciesIds.has(key))) {
        continue;
      }
      const entry = Object.prototype.hasOwnProperty.call(incomingEntries, key)
        ? incomingEntries[key]
        : undefined;
      if (!isRecordObject(entry)) {
        continue;
      }
      const incomingPacted = isNonNegSafeInt(entry['pactedCount'])
        ? Math.min(MAX_BOUNDED_RUN_INT, entry['pactedCount'])
        : 0;
      const incomingSeenRaw = isNonNegSafeInt(entry['seenCount'])
        ? Math.min(MAX_BOUNDED_RUN_INT, entry['seenCount'])
        : 0;
      const incomingSeen = Math.max(incomingPacted, incomingSeenRaw);
      const existing = Object.prototype.hasOwnProperty.call(mergedEntries, key)
        ? mergedEntries[key]
        : undefined;
      if (existing === undefined) {
        mergedEntries[key] = {
          speciesId: key,
          seenCount: incomingSeen,
          pactedCount: incomingPacted,
          discoveredAffixes: canonicalizeSafeIdList(
            entry['discoveredAffixes'] as readonly string[],
            undefined,
            knownAffixIds,
          ),
        };
      } else {
        const nextPacted = Math.max(existing.pactedCount, incomingPacted);
        const nextSeen = Math.max(existing.seenCount, incomingSeen, nextPacted);
        mergedEntries[key] = {
          speciesId: key,
          seenCount: nextSeen,
          pactedCount: nextPacted,
          discoveredAffixes: canonicalizeSafeIdList(
            existing.discoveredAffixes,
            entry['discoveredAffixes'] as readonly string[],
            knownAffixIds,
          ),
        };
      }
    }
  }

  let pactedSpeciesCount = 0;
  for (const key of Object.keys(mergedEntries)) {
    const entry = mergedEntries[key];
    if (entry !== undefined && entry.pactedCount > 0) {
      pactedSpeciesCount += 1;
    }
  }
  const incomingTotal =
    incomingObj !== null && isPositiveSafeInt(incomingObj['totalSpeciesCount'])
      ? incomingObj['totalSpeciesCount']
      : 0;
  const prevTotal = isPositiveSafeInt(prev.totalSpeciesCount) ? prev.totalSpeciesCount : 0;
  const baseTotal =
    authoritativeTotal !== null
      ? authoritativeTotal
      : incomingTotal > 0
        ? incomingTotal
        : prevTotal;
  const totalSpeciesCount = Math.max(baseTotal, pactedSpeciesCount);
  const globalBonusBp =
    totalSpeciesCount > 0
      ? Math.min(1000, Math.floor((pactedSpeciesCount * 1000) / totalSpeciesCount))
      : 0;

  return {
    entries: mergedEntries,
    pactedSpeciesCount,
    totalSpeciesCount,
    globalBonusBp,
  };
}

export function resolveDefaultStarterSpeciesIds(content?: ContentPack): readonly string[] {
  const pack = content ?? CONTENT_PACK;
  const knownSpeciesIds = new Set(pack.species.map((s) => s.id));
  const hasSpeciesCatalog = knownSpeciesIds.size > 0;

  const pickFrom = (candidates: readonly string[]): string[] => {
    const picked: string[] = [];
    for (const raw of candidates) {
      if (typeof raw !== 'string') {
        continue;
      }
      const trimmed = raw.trim();
      if (
        trimmed.length === 0 ||
        isUnsafeKey(trimmed) ||
        picked.includes(trimmed) ||
        (hasSpeciesCatalog && !knownSpeciesIds.has(trimmed))
      ) {
        continue;
      }
      picked.push(trimmed);
      if (picked.length >= 3) {
        break;
      }
    }
    return picked;
  };

  if (pack.defaultStarterSpeciesIds !== undefined && pack.defaultStarterSpeciesIds.length > 0) {
    const fromPack = pickFrom(pack.defaultStarterSpeciesIds);
    if (fromPack.length > 0) {
      return fromPack;
    }
  }

  const fromDefault = pickFrom(DEFAULT_STARTER_SPECIES_IDS);
  if (fromDefault.length > 0) {
    return fromDefault;
  }

  if (hasSpeciesCatalog) {
    const sortedSpeciesIds = pack.species.map((s) => s.id).sort(compareCodeUnits);
    const fromSpecies = pickFrom(sortedSpeciesIds);
    if (fromSpecies.length > 0) {
      return fromSpecies;
    }
  }
  return [...DEFAULT_STARTER_SPECIES_IDS];
}

export function resolvePackDifficulties(content?: ContentPack): readonly DifficultyDef[] {
  const pack = content ?? CONTENT_PACK;
  const rawList =
    pack.difficulties !== undefined && pack.difficulties.length > 0
      ? pack.difficulties
      : DEFAULT_DIFFICULTIES;

  const seen = new Set<string>();
  const deduped: DifficultyDef[] = [];
  for (const diff of rawList) {
    if (!isValidTrimmedId(diff.id) || seen.has(diff.id)) {
      continue;
    }
    seen.add(diff.id);
    deduped.push(diff);
  }

  if (!seen.has('standard')) {
    const fallbackStandard = DEFAULT_DIFFICULTIES[0];
    if (fallbackStandard !== undefined) {
      deduped.unshift(fallbackStandard);
    }
  }

  const safeOrder = (v: number): number =>
    Number.isFinite(v) ? Math.floor(v) : Number.MAX_SAFE_INTEGER;
  deduped.sort((a, b) => {
    const ao = safeOrder(a.order);
    const bo = safeOrder(b.order);
    if (ao !== bo) {
      return ao < bo ? -1 : 1;
    }
    return compareCodeUnits(a.id, b.id);
  });
  return deduped;
}

export function resolvePackUnlockRules(content?: ContentPack): readonly UnlockRuleDef[] {
  const pack = content ?? CONTENT_PACK;
  const rawRules = pack.unlockRules !== undefined ? pack.unlockRules : DEFAULT_UNLOCK_RULES;

  const seen = new Set<string>();
  const deduped: UnlockRuleDef[] = [];
  for (const rule of rawRules) {
    if (!isValidTrimmedId(rule.id) || seen.has(rule.id)) {
      continue;
    }
    seen.add(rule.id);
    deduped.push(rule);
  }

  const safeOrder = (v: number): number =>
    Number.isFinite(v) ? Math.floor(v) : Number.MAX_SAFE_INTEGER;
  deduped.sort((a, b) => {
    const ao = safeOrder(a.order);
    const bo = safeOrder(b.order);
    if (ao !== bo) {
      return ao < bo ? -1 : 1;
    }
    return compareCodeUnits(a.id, b.id);
  });
  return deduped;
}

export function evaluateMetaProgress(
  meta: MetaProgress | null,
  content?: ContentPack,
): MetaEvaluationResult {
  const pack = content ?? CONTENT_PACK;
  const knownSpeciesById = new Map<string, SpeciesDef>();
  const clanTotalCount: Record<Clan, number> = {
    corrode: 0,
    seal: 0,
    echo: 0,
    ember: 0,
  };
  for (const sp of pack.species) {
    if (!isValidTrimmedId(sp.id) || knownSpeciesById.has(sp.id)) {
      continue;
    }
    knownSpeciesById.set(sp.id, sp);
    clanTotalCount[sp.clan] += 1;
  }

  const knownRelicIds = new Set(pack.relics.map((r) => r.id));
  const difficulties = resolvePackDifficulties(pack);
  const knownDifficultyIds = new Set(difficulties.map((d) => d.id));

  const boundSpeciesIds = new Set<string>();
  const clanBoundCount: Record<Clan, number> = {
    corrode: 0,
    seal: 0,
    echo: 0,
    ember: 0,
  };

  const rawEntries = meta?.codex?.entries;
  if (
    rawEntries !== undefined &&
    rawEntries !== null &&
    typeof rawEntries === 'object' &&
    !Array.isArray(rawEntries)
  ) {
    for (const key of Object.keys(rawEntries)) {
      if (isUnsafeKey(key)) {
        continue;
      }
      const speciesDef = knownSpeciesById.get(key);
      if (speciesDef === undefined) {
        continue;
      }
      const entry = Object.prototype.hasOwnProperty.call(rawEntries, key)
        ? rawEntries[key]
        : undefined;
      if (
        entry !== undefined &&
        entry !== null &&
        typeof entry === 'object' &&
        safeNonNegInt(entry.pactedCount) > 0
      ) {
        boundSpeciesIds.add(key);
        clanBoundCount[speciesDef.clan] += 1;
      }
    }
  }

  const totalBoundKnown = boundSpeciesIds.size;
  const bestFloor = safeNonNegInt(meta?.bestFloor);
  const runsCompleted = safeNonNegInt(meta?.runsCompleted);

  const rules = resolvePackUnlockRules(pack);
  const evaluatedRules: EvaluatedUnlockRule[] = [];

  const unlockedStarterIds: string[] = [...resolveDefaultStarterSpeciesIds(pack)];
  const unlockedStarterSet = new Set<string>(unlockedStarterIds);
  const unlockedStartingRelicIds: string[] = [];
  const unlockedStartingRelicSet = new Set<string>();
  const unlockedDifficultyIds: string[] = ['standard'];
  const unlockedDifficultySet = new Set<string>(unlockedDifficultyIds);
  const unlockedRuleIds: string[] = [];

  for (const rule of rules) {
    let unlocked = false;
    let current = 0;
    let target = 1;
    let progressLabel = '0/1';

    switch (rule.condition.kind) {
      case 'default': {
        unlocked = true;
        current = 1;
        target = 1;
        progressLabel = '已解锁';
        break;
      }
      case 'bound_species': {
        const isBound = boundSpeciesIds.has(rule.condition.speciesId);
        current = isBound ? 1 : 0;
        target = 1;
        unlocked = isBound;
        progressLabel = `${current}/1`;
        break;
      }
      case 'codex_bound_count': {
        target = Math.max(1, safeNonNegInt(rule.condition.count));
        current = totalBoundKnown;
        unlocked = current >= target;
        progressLabel = `${Math.min(current, target)}/${target}`;
        break;
      }
      case 'clan_bound_count': {
        target = Math.max(1, safeNonNegInt(rule.condition.count));
        current = clanBoundCount[rule.condition.clan] ?? 0;
        unlocked = current >= target;
        progressLabel = `${Math.min(current, target)}/${target}`;
        break;
      }
      case 'clan_complete': {
        const clanTotal = clanTotalCount[rule.condition.clan] ?? 0;
        target = clanTotal;
        current = clanBoundCount[rule.condition.clan] ?? 0;
        unlocked = clanTotal > 0 && current >= clanTotal;
        progressLabel = clanTotal > 0 ? `${Math.min(current, clanTotal)}/${clanTotal}` : '0/0';
        break;
      }
      case 'reach_floor': {
        target = Math.max(1, safeNonNegInt(rule.condition.floor));
        current = bestFloor;
        unlocked = current >= target;
        progressLabel = `${Math.min(current, target)}/${target}`;
        break;
      }
      case 'runs_completed': {
        target = Math.max(1, safeNonNegInt(rule.condition.count));
        current = runsCompleted;
        unlocked = current >= target;
        progressLabel = `${Math.min(current, target)}/${target}`;
        break;
      }
      default: {
        const _exhaustive: never = rule.condition;
        void _exhaustive;
        break;
      }
    }

    const remaining =
      rule.condition.kind === 'clan_complete' && target === 0
        ? 1
        : Math.max(0, target - current);

    let rewardTargetValid = false;
    switch (rule.reward.kind) {
      case 'starter_species': {
        const id = rule.reward.speciesId;
        rewardTargetValid =
          isValidTrimmedId(id) && (knownSpeciesById.size === 0 || knownSpeciesById.has(id));
        break;
      }
      case 'starting_relic': {
        const id = rule.reward.relicId;
        rewardTargetValid =
          isValidTrimmedId(id) && (knownRelicIds.size === 0 || knownRelicIds.has(id));
        break;
      }
      case 'difficulty': {
        const id = rule.reward.difficultyId;
        rewardTargetValid = isValidTrimmedId(id) && knownDifficultyIds.has(id);
        break;
      }
      default: {
        const _exhaustive: never = rule.reward;
        void _exhaustive;
        break;
      }
    }

    const effectiveUnlocked = unlocked && rewardTargetValid;

    evaluatedRules.push({
      rule,
      unlocked: effectiveUnlocked,
      current,
      target,
      remaining,
      progressLabel,
    });

    if (!effectiveUnlocked) {
      continue;
    }

    unlockedRuleIds.push(rule.id);

    switch (rule.reward.kind) {
      case 'starter_species': {
        const id = rule.reward.speciesId;
        if (!unlockedStarterSet.has(id)) {
          unlockedStarterSet.add(id);
          unlockedStarterIds.push(id);
        }
        break;
      }
      case 'starting_relic': {
        const id = rule.reward.relicId;
        if (!unlockedStartingRelicSet.has(id)) {
          unlockedStartingRelicSet.add(id);
          unlockedStartingRelicIds.push(id);
        }
        break;
      }
      case 'difficulty': {
        const id = rule.reward.difficultyId;
        if (!unlockedDifficultySet.has(id)) {
          unlockedDifficultySet.add(id);
          unlockedDifficultyIds.push(id);
        }
        break;
      }
      default: {
        const _exhaustive: never = rule.reward;
        void _exhaustive;
        break;
      }
    }
  }

  return {
    unlockedStarterIds,
    unlockedStartingRelicIds,
    unlockedDifficultyIds,
    unlockedRuleIds,
    rules: evaluatedRules,
  };
}

export function createDefaultMetaProgress(content?: ContentPack): MetaProgress {
  const pack = content ?? CONTENT_PACK;
  const defaultStarters = resolveDefaultStarterSpeciesIds(pack);
  const base: MetaProgress = {
    codex: {
      entries: {},
      pactedSpeciesCount: 0,
      totalSpeciesCount: Math.max(1, pack.species.length),
      globalBonusBp: 0,
    },
    unlockedRelicIds: [],
    bestFloor: 0,
    runsCompleted: 0,
    runsAttempted: 0,
  };
  const evaluated = evaluateMetaProgress(base, pack);
  return {
    ...base,
    unlockedStarterIds: evaluated.unlockedStarterIds,
    unlockedStartingRelicIds: evaluated.unlockedStartingRelicIds,
    unlockedDifficultyIds: evaluated.unlockedDifficultyIds,
    unlockedRuleIds: evaluated.unlockedRuleIds,
    selectedStarterIds: [...defaultStarters],
    selectedStartingRelicId: null,
    selectedDifficultyId: 'standard',
    lastRunSummary: null,
    lastRunUnlocks: [],
  };
}

export function resolveValidSelectedStarterIds(
  candidate: readonly string[] | undefined,
  unlockedStarterSet: ReadonlySet<string>,
  fallbackStarters: readonly string[],
): readonly string[] {
  if (!Array.isArray(candidate) || candidate.length < 1 || candidate.length > 3) {
    return [...fallbackStarters];
  }
  const seen = new Set<string>();
  const picked: string[] = [];
  for (const id of candidate) {
    if (!isValidTrimmedId(id) || seen.has(id) || !unlockedStarterSet.has(id)) {
      return [...fallbackStarters];
    }
    seen.add(id);
    picked.push(id);
  }
  return picked.length > 0 ? picked : [...fallbackStarters];
}

export function resolveValidSelectedStartingRelicId(
  candidate: string | null | undefined,
  unlockedRelicSet: ReadonlySet<string>,
): string | null {
  if (candidate === null || candidate === undefined) {
    return null;
  }
  if (!isValidTrimmedId(candidate) || !unlockedRelicSet.has(candidate)) {
    return null;
  }
  return candidate;
}

export function resolveValidSelectedDifficultyId(
  candidate: string | undefined,
  unlockedDifficultySet: ReadonlySet<string>,
): string {
  if (candidate === undefined || !isValidTrimmedId(candidate) || !unlockedDifficultySet.has(candidate)) {
    return 'standard';
  }
  return candidate;
}

export function buildUnlockedRuleMap(
  evaluated: MetaEvaluationResult,
): ReadonlyMap<string, UnlockRuleDef> {
  const unlockedIds = new Set(evaluated.unlockedRuleIds);
  const map = new Map<string, UnlockRuleDef>();
  for (let i = 0; i < evaluated.rules.length; i += 1) {
    const item = evaluated.rules[i]!;
    if (item.unlocked && unlockedIds.has(item.rule.id)) {
      map.set(item.rule.id, item.rule);
    }
  }
  return map;
}

export function cloneHubLastRunSummary(summary: HubLastRunSummary): HubLastRunSummary {
  return {
    outcome: summary.outcome,
    floorReached: summary.floorReached,
    maxFloors: summary.maxFloors,
    newlyPactedSpeciesIds: [...summary.newlyPactedSpeciesIds],
    battlesWon: summary.battlesWon,
    difficultyId: summary.difficultyId,
    deathCause: summary.deathCause,
    ...(summary.relicsCollected !== undefined ? { relicsCollected: summary.relicsCollected } : {}),
    ...(summary.codexBoundBefore !== undefined
      ? { codexBoundBefore: summary.codexBoundBefore }
      : {}),
  };
}

export function cloneMetaUnlockNotices(
  notices: readonly MetaUnlockNotice[],
): readonly MetaUnlockNotice[] {
  return notices.map((notice) => ({
    id: notice.id,
    kind: notice.kind,
    title: notice.title,
    detail: notice.detail,
    ...(notice.speciesId !== undefined ? { speciesId: notice.speciesId } : {}),
    ...(notice.relicId !== undefined ? { relicId: notice.relicId } : {}),
    ...(notice.difficultyId !== undefined ? { difficultyId: notice.difficultyId } : {}),
  }));
}

export function updateHubSelection(
  meta: MetaProgress,
  selection: HubSelectionInput,
  content?: ContentPack,
): HubSelectionResult {
  const pack = content ?? CONTENT_PACK;
  const safeMeta: MetaProgress = isRecordObject(meta) ? meta : createDefaultMetaProgress(pack);
  const safeSelection: HubSelectionInput = isRecordObject(selection) ? selection : {};
  const evaluated = evaluateMetaProgress(safeMeta, pack);
  const unlockedStarterSet = new Set(evaluated.unlockedStarterIds);
  const unlockedRelicSet = new Set(evaluated.unlockedStartingRelicIds);
  const unlockedDifficultySet = new Set(evaluated.unlockedDifficultyIds);
  const fallbackStarters = resolveDefaultStarterSpeciesIds(pack);

  let nextStarterIds: readonly string[];
  if (safeSelection.starterIds !== undefined) {
    if (
      !Array.isArray(safeSelection.starterIds) ||
      safeSelection.starterIds.length < 1 ||
      safeSelection.starterIds.length > 3
    ) {
      return { ok: false, reason: 'invalid_starter_count' };
    }
    const seen = new Set<string>();
    const validated: string[] = [];
    for (const id of safeSelection.starterIds) {
      if (!isValidTrimmedId(id) || seen.has(id)) {
        return { ok: false, reason: 'duplicate_or_invalid_starter' };
      }
      if (!unlockedStarterSet.has(id)) {
        return { ok: false, reason: 'locked_or_unknown_starter' };
      }
      seen.add(id);
      validated.push(id);
    }
    nextStarterIds = validated;
  } else {
    nextStarterIds = resolveValidSelectedStarterIds(
      safeMeta.selectedStarterIds,
      unlockedStarterSet,
      fallbackStarters,
    );
  }

  let nextStartingRelicId: string | null;
  if (safeSelection.startingRelicId !== undefined) {
    if (safeSelection.startingRelicId === null) {
      nextStartingRelicId = null;
    } else if (
      !isValidTrimmedId(safeSelection.startingRelicId) ||
      !unlockedRelicSet.has(safeSelection.startingRelicId)
    ) {
      return { ok: false, reason: 'locked_or_unknown_relic' };
    } else {
      nextStartingRelicId = safeSelection.startingRelicId;
    }
  } else {
    nextStartingRelicId = resolveValidSelectedStartingRelicId(
      safeMeta.selectedStartingRelicId,
      unlockedRelicSet,
    );
  }

  let nextDifficultyId: string;
  if (safeSelection.difficultyId !== undefined) {
    if (
      !isValidTrimmedId(safeSelection.difficultyId) ||
      !unlockedDifficultySet.has(safeSelection.difficultyId)
    ) {
      return { ok: false, reason: 'locked_or_unknown_difficulty' };
    }
    nextDifficultyId = safeSelection.difficultyId;
  } else {
    nextDifficultyId = resolveValidSelectedDifficultyId(
      safeMeta.selectedDifficultyId,
      unlockedDifficultySet,
    );
  }

  return {
    ok: true,
    meta: {
      ...safeMeta,
      unlockedStarterIds: evaluated.unlockedStarterIds,
      unlockedStartingRelicIds: evaluated.unlockedStartingRelicIds,
      unlockedDifficultyIds: evaluated.unlockedDifficultyIds,
      unlockedRuleIds: evaluated.unlockedRuleIds,
      selectedStarterIds: nextStarterIds,
      selectedStartingRelicId: nextStartingRelicId,
      selectedDifficultyId: nextDifficultyId,
      lastRunSummary: safeMeta.lastRunSummary ?? null,
      lastRunUnlocks: Array.isArray(safeMeta.lastRunUnlocks) ? safeMeta.lastRunUnlocks : [],
    },
  };
}

export interface HubRunLoadoutOptions {
  readonly maxFloors?: number;
  readonly shrineChoiceMode?: boolean;
  readonly sanctuaryMode?: boolean;
  readonly vaultMode?: boolean;
  readonly altarMode?: boolean;
  readonly trapMode?: boolean;
  readonly floorThemeMode?: boolean;
  readonly dedupeFloorEncounters?: boolean;
  readonly battleRewardMode?: boolean;
  readonly relicSynergyMode?: boolean;
  readonly eliteTrialMode?: boolean;
  readonly secretRoomMode?: boolean;
  readonly rollStarterAffixes?: boolean;
}

export function buildHubRunLoadout(
  meta: MetaProgress | null,
  content?: ContentPack,
  options?: HubRunLoadoutOptions,
): Loadout {
  const pack = content ?? CONTENT_PACK;
  const evaluated = evaluateMetaProgress(meta, pack);
  const unlockedStarterSet = new Set(evaluated.unlockedStarterIds);
  const unlockedRelicSet = new Set(evaluated.unlockedStartingRelicIds);
  const unlockedDifficultySet = new Set(evaluated.unlockedDifficultyIds);
  const fallbackStarters = resolveDefaultStarterSpeciesIds(pack);

  const validStarterIds = resolveValidSelectedStarterIds(
    meta?.selectedStarterIds,
    unlockedStarterSet,
    fallbackStarters,
  );
  const validRelicId = resolveValidSelectedStartingRelicId(
    meta?.selectedStartingRelicId,
    unlockedRelicSet,
  );
  const validDifficultyId = resolveValidSelectedDifficultyId(
    meta?.selectedDifficultyId,
    unlockedDifficultySet,
  );

  const difficulties = resolvePackDifficulties(pack);
  const selectedDifficultyDef = difficulties.find((d) => d.id === validDifficultyId);
  const resolvedMaxFloors =
    options?.maxFloors !== undefined
      ? options.maxFloors
      : selectedDifficultyDef?.maxFloors !== undefined
        ? selectedDifficultyDef.maxFloors
        : undefined;

  return {
    starterParty: validStarterIds.map((speciesId) => ({ speciesId })),
    content: pack,
    ...(meta?.codex !== undefined ? { codex: meta.codex } : {}),
    ...(Array.isArray(meta?.unlockedRelicIds)
      ? { unlockedRelicIds: [...meta.unlockedRelicIds] }
      : {}),
    ...(validRelicId !== null ? { startingRelicIds: [validRelicId] } : {}),
    ...(validDifficultyId !== 'standard' ? { difficultyId: validDifficultyId } : {}),
    ...(resolvedMaxFloors !== undefined ? { maxFloors: resolvedMaxFloors } : {}),
    ...(options?.rollStarterAffixes !== undefined
      ? { rollStarterAffixes: options.rollStarterAffixes }
      : {}),
    ...(options?.shrineChoiceMode !== undefined
      ? { shrineChoiceMode: options.shrineChoiceMode }
      : {}),
    ...(options?.sanctuaryMode !== undefined ? { sanctuaryMode: options.sanctuaryMode } : {}),
    ...(options?.vaultMode !== undefined ? { vaultMode: options.vaultMode } : {}),
    ...(options?.altarMode === true ? { altarMode: true } : {}),
    ...(options?.trapMode === true ? { trapMode: true } : {}),
    ...(options?.floorThemeMode === true ? { floorThemeMode: true } : {}),
    ...(options?.dedupeFloorEncounters === true ? { dedupeFloorEncounters: true } : {}),
    ...(options?.battleRewardMode === true ? { battleRewardMode: true } : {}),
    ...(options?.relicSynergyMode === true ? { relicSynergyMode: true } : {}),
    ...(options?.eliteTrialMode === true ? { eliteTrialMode: true } : {}),
    ...(options?.secretRoomMode === true ? { secretRoomMode: true } : {}),
  };
}

function buildUnlockNoticeFromRule(rule: UnlockRuleDef): MetaUnlockNotice {
  const detail =
    typeof rule.detail === 'string' && rule.detail.trim().length > 0
      ? rule.detail.trim()
      : rule.conditionLabel;
  switch (rule.reward.kind) {
    case 'starter_species':
      return {
        id: rule.id,
        kind: 'starter_species',
        title: rule.title,
        detail,
        speciesId: rule.reward.speciesId,
      };
    case 'starting_relic':
      return {
        id: rule.id,
        kind: 'starting_relic',
        title: rule.title,
        detail,
        relicId: rule.reward.relicId,
      };
    case 'difficulty':
      return {
        id: rule.id,
        kind: 'difficulty',
        title: rule.title,
        detail,
        difficultyId: rule.reward.difficultyId,
      };
    default: {
      const _exhaustive: never = rule.reward;
      return _exhaustive;
    }
  }
}

function normalizePrevMetaForNonTerminal(
  prevMeta: MetaProgress | null | undefined,
  pack: ContentPack,
): MetaProgress {
  if (!isRecordObject(prevMeta)) {
    return createDefaultMetaProgress(pack);
  }
  const unlockedRelicIds: string[] = [];
  if (Array.isArray(prevMeta.unlockedRelicIds)) {
    for (const raw of prevMeta.unlockedRelicIds) {
      if (typeof raw !== 'string') {
        continue;
      }
      const trimmed = raw.trim();
      if (
        isValidBoundedId(trimmed, MAX_ID_LENGTH) &&
        !unlockedRelicIds.includes(trimmed) &&
        unlockedRelicIds.length < MAX_ID_ARRAY_LEN
      ) {
        unlockedRelicIds.push(trimmed);
      }
    }
  }
  unlockedRelicIds.sort(compareCodeUnits);
  const bestFloor = Math.min(MAX_BEST_FLOOR, safeNonNegInt(prevMeta.bestFloor));
  const runsCompleted = Math.min(MAX_BOUNDED_RUN_INT, safeNonNegInt(prevMeta.runsCompleted));
  const runsAttempted = Math.min(
    MAX_BOUNDED_RUN_INT,
    Math.max(runsCompleted, safeNonNegInt(prevMeta.runsAttempted)),
  );
  const authoritativeTotal = pack.species.length > 0 ? pack.species.length : null;
  const emptyCodex: CodexSnapshot = {
    entries: {},
    pactedSpeciesCount: 0,
    totalSpeciesCount: Math.max(1, pack.species.length),
    globalBonusBp: 0,
  };
  const sanitizedCodex = mergeCodexMonotonic(prevMeta.codex, emptyCodex, authoritativeTotal);
  const base: MetaProgress = {
    codex: sanitizedCodex,
    unlockedRelicIds,
    bestFloor,
    runsCompleted,
    runsAttempted,
  };
  const evaluated = evaluateMetaProgress(base, pack);
  const unlockedStarterSet = new Set(evaluated.unlockedStarterIds);
  const unlockedRelicSet = new Set(evaluated.unlockedStartingRelicIds);
  const unlockedDifficultySet = new Set(evaluated.unlockedDifficultyIds);
  const fallbackStarters = resolveDefaultStarterSpeciesIds(pack);
  const preservedChronicle = sanitizeChronicleForMeta(
    prevMeta.chronicle,
    bestFloor,
    runsCompleted,
    runsAttempted,
    unlockedDifficultySet,
  );
  const preservedDifficultyRecords = sanitizeDifficultyRecordsForMeta(
    prevMeta.difficultyRecords,
    bestFloor,
    runsCompleted,
    runsAttempted,
    unlockedDifficultySet,
  );

  return {
    ...base,
    unlockedStarterIds: evaluated.unlockedStarterIds,
    unlockedStartingRelicIds: evaluated.unlockedStartingRelicIds,
    unlockedDifficultyIds: evaluated.unlockedDifficultyIds,
    unlockedRuleIds: evaluated.unlockedRuleIds,
    selectedStarterIds: resolveValidSelectedStarterIds(
      prevMeta.selectedStarterIds,
      unlockedStarterSet,
      fallbackStarters,
    ),
    selectedStartingRelicId: resolveValidSelectedStartingRelicId(
      prevMeta.selectedStartingRelicId,
      unlockedRelicSet,
    ),
    selectedDifficultyId: resolveValidSelectedDifficultyId(
      prevMeta.selectedDifficultyId,
      unlockedDifficultySet,
    ),
    lastRunSummary: prevMeta.lastRunSummary ?? null,
    lastRunUnlocks: Array.isArray(prevMeta.lastRunUnlocks) ? [...prevMeta.lastRunUnlocks] : [],
    ...(preservedChronicle !== undefined ? { chronicle: preservedChronicle } : {}),
    ...(preservedDifficultyRecords !== undefined
      ? { difficultyRecords: preservedDifficultyRecords }
      : {}),
  };
}

export function settleRunToMeta(
  prevMeta: MetaProgress | null,
  terminalState: RunState,
  content?: ContentPack,
  options?: { readonly alreadyCountedAttempt?: boolean; readonly recordedOrder?: number },
): MetaProgress {
  const pack = content ?? CONTENT_PACK;
  if (
    terminalState === null ||
    terminalState === undefined ||
    typeof terminalState !== 'object' ||
    (terminalState.phase !== 'victory' && terminalState.phase !== 'gameover')
  ) {
    return normalizePrevMetaForNonTerminal(prevMeta, pack);
  }

  const before = evaluateMetaProgress(prevMeta, pack);
  const beforeRuleSet = new Set(before.unlockedRuleIds);

  const unlockedRelicIds: string[] = [];
  if (Array.isArray(prevMeta?.unlockedRelicIds)) {
    for (const raw of prevMeta.unlockedRelicIds) {
      if (typeof raw !== 'string') {
        continue;
      }
      const trimmed = raw.trim();
      if (
        isValidBoundedId(trimmed, MAX_ID_LENGTH) &&
        !unlockedRelicIds.includes(trimmed) &&
        unlockedRelicIds.length < MAX_ID_ARRAY_LEN
      ) {
        unlockedRelicIds.push(trimmed);
      }
    }
  }
  if (Array.isArray(terminalState.relics)) {
    for (const relic of terminalState.relics) {
      const trimmed = typeof relic?.id === 'string' ? relic.id.trim() : '';
      if (
        isValidBoundedId(trimmed, MAX_ID_LENGTH) &&
        !unlockedRelicIds.includes(trimmed) &&
        unlockedRelicIds.length < MAX_ID_ARRAY_LEN
      ) {
        unlockedRelicIds.push(trimmed);
      }
    }
  }
  unlockedRelicIds.sort(compareCodeUnits);

  const authoritativeTotal = pack.species.length > 0 ? pack.species.length : null;
  const mergedCodex = mergeCodexMonotonic(prevMeta?.codex, terminalState.codex, authoritativeTotal);

  const isVictory = terminalState.phase === 'victory';
  const rawStats = isRecordObject(terminalState.stats) ? terminalState.stats : null;
  const rawFloorReached = Math.max(
    1,
    safeNonNegInt(terminalState.floor),
    safeNonNegInt(rawStats?.maxFloorReached),
  );
  const floorReached = Math.min(MAX_BEST_FLOOR, rawFloorReached);
  const maxFloors = Math.min(
    MAX_BEST_FLOOR,
    Math.max(1, safeNonNegInt(terminalState.maxFloors), floorReached),
  );
  const bestFloor = Math.min(
    MAX_BEST_FLOOR,
    Math.max(safeNonNegInt(prevMeta?.bestFloor), floorReached),
  );

  const prevCompleted = Math.min(MAX_BOUNDED_RUN_INT, safeNonNegInt(prevMeta?.runsCompleted));
  const prevAttempted = Math.min(
    MAX_BOUNDED_RUN_INT,
    Math.max(prevCompleted, safeNonNegInt(prevMeta?.runsAttempted)),
  );
  const runsCompleted = Math.min(MAX_BOUNDED_RUN_INT, prevCompleted + (isVictory ? 1 : 0));
  const runsAttempted = Math.min(
    MAX_BOUNDED_RUN_INT,
    options?.alreadyCountedAttempt === true
      ? Math.max(1, runsCompleted, prevAttempted)
      : Math.max(1, runsCompleted, prevAttempted + 1),
  );

  const mergedBase: MetaProgress = {
    codex: mergedCodex,
    unlockedRelicIds,
    bestFloor,
    runsCompleted,
    runsAttempted,
  };

  const after = evaluateMetaProgress(mergedBase, pack);
  const afterRuleSet = new Set(after.unlockedRuleIds);
  const lastRunUnlocks: MetaUnlockNotice[] = [];
  for (const evaluatedRule of after.rules) {
    if (
      lastRunUnlocks.length < MAX_META_UNLOCK_NOTICES &&
      evaluatedRule.unlocked &&
      afterRuleSet.has(evaluatedRule.rule.id) &&
      !beforeRuleSet.has(evaluatedRule.rule.id)
    ) {
      lastRunUnlocks.push(buildUnlockNoticeFromRule(evaluatedRule.rule));
    }
  }

  const newlyPactedSpeciesIds: string[] = [];
  const rawNewlyPacted = Array.isArray(rawStats?.newlyPactedSpeciesIds)
    ? rawStats.newlyPactedSpeciesIds
    : [];
  for (const rawId of rawNewlyPacted) {
    if (typeof rawId !== 'string' || newlyPactedSpeciesIds.length >= MAX_ID_ARRAY_LEN) {
      continue;
    }
    const trimmed = rawId.trim();
    const codexEntry =
      isValidBoundedId(trimmed, MAX_ID_LENGTH) &&
      Object.prototype.hasOwnProperty.call(mergedCodex.entries, trimmed)
        ? mergedCodex.entries[trimmed]
        : undefined;
    if (
      codexEntry !== undefined &&
      codexEntry.pactedCount > 0 &&
      !newlyPactedSpeciesIds.includes(trimmed)
    ) {
      newlyPactedSpeciesIds.push(trimmed);
    }
  }

  const unlockedStarterSet = new Set(after.unlockedStarterIds);
  const unlockedRelicSet = new Set(after.unlockedStartingRelicIds);
  const unlockedDifficultySet = new Set(after.unlockedDifficultyIds);
  const fallbackStarters = resolveDefaultStarterSpeciesIds(pack);

  const difficultyId =
    typeof terminalState.difficultyId === 'string' &&
    isValidTrimmedId(terminalState.difficultyId) &&
    unlockedDifficultySet.has(terminalState.difficultyId)
      ? terminalState.difficultyId
      : 'standard';

  const relicsCollected = Array.isArray(terminalState.relics)
    ? Math.min(MAX_RELICS, terminalState.relics.length)
    : 0;
  const maxPossibleBefore = Math.max(
    0,
    mergedCodex.pactedSpeciesCount - newlyPactedSpeciesIds.length,
  );
  const rawPrevCodexBound = !isRecordObject(prevMeta)
    ? 0
    : safeNonNegInt(isRecordObject(prevMeta.codex) ? prevMeta.codex.pactedSpeciesCount : 0);
  const codexBoundBefore = Math.min(MAX_CODEX_ENTRIES, maxPossibleBefore, rawPrevCodexBound);

  const trimmedDeathCause =
    !isVictory && typeof rawStats?.deathCause === 'string'
      ? rawStats.deathCause.trim().slice(0, MAX_DEATH_CAUSE_LEN).trim()
      : '';
  const sanitizedDeathCause =
    trimmedDeathCause.length > 0 && !isUnsafeKey(trimmedDeathCause) ? trimmedDeathCause : null;

  const lastRunSummary: HubLastRunSummary = {
    outcome: isVictory ? 'victory' : 'gameover',
    floorReached,
    maxFloors,
    newlyPactedSpeciesIds,
    battlesWon: Math.min(MAX_BOUNDED_RUN_INT, safeNonNegInt(rawStats?.battlesWon)),
    difficultyId,
    deathCause: sanitizedDeathCause,
    relicsCollected,
    codexBoundBefore,
  };

  // Update bounded Run Chronicle (newest-first, <= 10) & Per-Difficulty Mastery Records
  // via shared `chronicleCore` helpers with strict `MAX_BOUNDED_RUN_INT` aggregate sum caps.
  const chronicleDifficulty: DifficultyId = isValidDifficultyId(difficultyId)
    ? difficultyId
    : 'standard';
  const runTurns = Math.min(
    MAX_BOUNDED_RUN_INT,
    Math.max(safeNonNegInt(terminalState.tick), safeNonNegInt(rawStats?.stepsTaken)),
  );

  const prevChronicle =
    sanitizeChronicleForMeta(
      prevMeta?.chronicle,
      bestFloor,
      runsCompleted,
      runsAttempted,
      unlockedDifficultySet,
    ) ?? [];
  let maxPrevRunNumber = 0;
  for (let i = 0; i < prevChronicle.length; i += 1) {
    if (prevChronicle[i]!.runNumber > maxPrevRunNumber) {
      maxPrevRunNumber = prevChronicle[i]!.runNumber;
    }
  }

  const prevDiffRecords =
    sanitizeDifficultyRecordsForMeta(
      prevMeta?.difficultyRecords,
      bestFloor,
      prevCompleted,
      prevAttempted,
      unlockedDifficultySet,
    ) ?? {};
  const difficultyRecords = updateDifficultyRecords(
    prevDiffRecords,
    {
      difficulty: chronicleDifficulty,
      outcome: isVictory ? 'victory' : 'defeat',
      maxFloor: floorReached,
      turns: runTurns,
    },
    {
      maxTotalRuns: MAX_BOUNDED_RUN_INT,
      maxTotalVictories: runsCompleted,
    },
  );

  let sumDiffRuns = 0;
  let sumDiffVictories = 0;
  for (const diff of DIFFICULTY_IDS) {
    const rec = Object.prototype.hasOwnProperty.call(difficultyRecords, diff)
      ? difficultyRecords[diff]
      : undefined;
    if (rec !== undefined) {
      sumDiffRuns += rec.runs;
      sumDiffVictories += rec.victories;
    }
  }

  const finalRunsCompleted = Math.min(MAX_BOUNDED_RUN_INT, Math.max(runsCompleted, sumDiffVictories));
  const finalRunsAttempted = Math.min(
    MAX_BOUNDED_RUN_INT,
    Math.max(runsAttempted, finalRunsCompleted, sumDiffRuns),
  );
  const runNumber = Math.min(
    MAX_BOUNDED_RUN_INT,
    Math.max(finalRunsAttempted, maxPrevRunNumber + 1),
  );
  const recordedOrder =
    options?.recordedOrder !== undefined && isNonNegSafeInt(options.recordedOrder)
      ? options.recordedOrder
      : undefined;

  const knownSpeciesIds = new Set(pack.species.map((sp) => sp.id));
  const newChronicleEntry = buildChronicleEntryFromRunState(terminalState, {
    runNumber,
    difficulty: chronicleDifficulty,
    floorReached,
    knownSpeciesIds,
    ...(recordedOrder !== undefined ? { recordedOrder } : {}),
  });
  const chronicle = recordRunChronicleEntry(prevChronicle, newChronicleEntry);

  return {
    ...mergedBase,
    runsCompleted: finalRunsCompleted,
    runsAttempted: finalRunsAttempted,
    unlockedStarterIds: after.unlockedStarterIds,
    unlockedStartingRelicIds: after.unlockedStartingRelicIds,
    unlockedDifficultyIds: after.unlockedDifficultyIds,
    unlockedRuleIds: after.unlockedRuleIds,
    selectedStarterIds: resolveValidSelectedStarterIds(
      prevMeta?.selectedStarterIds,
      unlockedStarterSet,
      fallbackStarters,
    ),
    selectedStartingRelicId: resolveValidSelectedStartingRelicId(
      prevMeta?.selectedStartingRelicId,
      unlockedRelicSet,
    ),
    selectedDifficultyId: resolveValidSelectedDifficultyId(
      prevMeta?.selectedDifficultyId,
      unlockedDifficultySet,
    ),
    lastRunSummary,
    lastRunUnlocks,
    chronicle,
    difficultyRecords,
  };
}
