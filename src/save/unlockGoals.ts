/**
 * Pure, deterministic actionable unlock-goal resolver for Settlement (结算台) in Nightcodex (夜谱).
 *
 * Architectural boundaries:
 * - Lives strictly outside `src/sim/**`; imports simulation types only from `../sim/index`,
 *   default content pack from `../data/content-pack`, and rule resolution from `./progression`.
 * - Pure integer evaluation: zero floating-point math, zero `Date.now()` / `Math.random()`,
 *   and zero mutation of inputs.
 * - Never throws or returns `NaN` on null, undefined, or malformed codex/meta/pack inputs.
 */

import { CONTENT_PACK } from '../data/content-pack';
import type {
  Clan,
  CodexSnapshot,
  ContentPack,
  DifficultyDef,
  RelicDef,
  SpeciesDef,
  UnlockRuleDef,
} from '../sim/index';
import {
  resolveDefaultStarterSpeciesIds,
  resolvePackDifficulties,
  resolvePackUnlockRules,
  type MetaProgress,
} from './progression';

export type SettlementUnlockGoalKind = 'starter_species' | 'starting_relic' | 'difficulty';

export interface SettlementUnlockGoal {
  readonly kind: SettlementUnlockGoalKind;
  readonly id: string;
  readonly title: string;
  readonly remaining: number;
  readonly label: string;
}

export interface SettlementUnlockGoalMeta {
  readonly bestFloor?: number;
  readonly runsCompleted?: number;
  readonly runsAttempted?: number;
  readonly unlockedStarterIds?: readonly string[];
  readonly unlockedStartingRelicIds?: readonly string[];
  readonly unlockedRelicIds?: readonly string[];
  readonly unlockedDifficultyIds?: readonly string[];
  readonly unlockedRuleIds?: readonly string[];
  readonly codex?: CodexSnapshot | null;
}

const CLAN_NAME_ZH: Readonly<Record<Clan, string>> = {
  corrode: '蚀渊族',
  seal: '刻印族',
  echo: '幽鸣族',
  ember: '残薪族',
};

const KIND_PRIORITY: Readonly<Record<SettlementUnlockGoalKind, number>> = {
  starter_species: 0,
  starting_relic: 1,
  difficulty: 2,
};

const MAX_SAFE_PACK_SCAN = 2048;
const PROP_READ_FAILED = Symbol('unlock_goals_prop_read_failed');

function isRecordObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  try {
    return !Array.isArray(value);
  } catch {
    return false;
  }
}

function safeReadProp(obj: unknown, key: string): unknown {
  if (obj === null || typeof obj !== 'object') {
    return undefined;
  }
  try {
    return (obj as Record<string, unknown>)[key];
  } catch {
    return PROP_READ_FAILED;
  }
}

function safeReadOwnProp(obj: Record<string, unknown>, key: string): unknown {
  try {
    return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
  } catch {
    return PROP_READ_FAILED;
  }
}

function safeBoundedArrayScan<T>(
  raw: unknown,
  accept: (item: unknown) => item is T,
  maxLen: number = MAX_SAFE_PACK_SCAN,
): T[] {
  if (raw === null || typeof raw !== 'object') {
    return [];
  }
  let len: unknown;
  try {
    if (!Array.isArray(raw)) {
      return [];
    }
    len = (raw as readonly unknown[]).length;
  } catch {
    return [];
  }
  if (typeof len !== 'number' || !Number.isSafeInteger(len) || len <= 0) {
    return [];
  }
  const arr = raw as readonly unknown[];
  const bound = Math.min(len, maxLen);
  const out: T[] = [];
  for (let i = 0; i < bound; i += 1) {
    try {
      if (!Object.prototype.hasOwnProperty.call(arr, i)) {
        continue;
      }
      const item = arr[i];
      if (accept(item)) {
        out.push(item);
      }
    } catch {
      continue;
    }
  }
  return out;
}

function isUnsafeKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

function isValidTrimmedId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value === value.trim() &&
    !isUnsafeKey(value)
  );
}

function isClan(value: unknown): value is Clan {
  return value === 'corrode' || value === 'seal' || value === 'echo' || value === 'ember';
}

function safeNonNegInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.min(Number.MAX_SAFE_INTEGER, Math.floor(value))
    : 0;
}

function sanitizePack(content: ContentPack | null | undefined): ContentPack {
  if (content === CONTENT_PACK || !isRecordObject(content)) {
    return CONTENT_PACK;
  }
  const rawVersion = safeReadProp(content, 'version');
  const rawSpecies = safeReadProp(content, 'species');
  const rawSkills = safeReadProp(content, 'skills');
  const rawAffixes = safeReadProp(content, 'affixes');
  const rawRelics = safeReadProp(content, 'relics');
  const rawEncounters = safeReadProp(content, 'encounters');
  const rawUnlockRules = safeReadProp(content, 'unlockRules');
  const rawDifficulties = safeReadProp(content, 'difficulties');
  const rawDefaultStarters = safeReadProp(content, 'defaultStarterSpeciesIds');

  return {
    version:
      typeof rawVersion === 'number' && Number.isFinite(rawVersion)
        ? rawVersion
        : CONTENT_PACK.version,
    species: safeBoundedArrayScan(rawSpecies, isRecordObject) as unknown as SpeciesDef[],
    skills: safeBoundedArrayScan(rawSkills, isRecordObject) as unknown as ContentPack['skills'],
    affixes: safeBoundedArrayScan(rawAffixes, isRecordObject) as unknown as ContentPack['affixes'],
    relics: safeBoundedArrayScan(rawRelics, isRecordObject) as unknown as RelicDef[],
    encounters: safeBoundedArrayScan(
      rawEncounters,
      isRecordObject,
    ) as unknown as ContentPack['encounters'],
    ...(rawUnlockRules !== undefined
      ? {
          unlockRules: safeBoundedArrayScan(
            rawUnlockRules,
            isRecordObject,
          ) as unknown as UnlockRuleDef[],
        }
      : {}),
    ...(rawDifficulties !== undefined
      ? {
          difficulties: safeBoundedArrayScan(
            rawDifficulties,
            isRecordObject,
          ) as unknown as DifficultyDef[],
        }
      : {}),
    ...(rawDefaultStarters !== undefined
      ? {
          defaultStarterSpeciesIds: safeBoundedArrayScan(
            rawDefaultStarters,
            (item): item is string => typeof item === 'string',
          ),
        }
      : {}),
  };
}

interface SafeSpeciesInfo {
  readonly clan: Clan;
  readonly name: string;
}

type EvaluatedConditionKind =
  | 'default'
  | 'bound_species'
  | 'codex_bound_count'
  | 'clan_bound_count'
  | 'clan_complete'
  | 'reach_floor'
  | 'runs_completed';

interface EvaluatedCandidate {
  readonly ruleId: string;
  readonly ruleTitle: string;
  readonly ruleIndex: number;
  readonly kind: SettlementUnlockGoalKind;
  readonly rewardTargetId: string;
  readonly conditionKind: EvaluatedConditionKind;
  readonly conditionClan?: Clan;
  readonly conditionSpeciesId?: string;
  readonly unlockedByCondition: boolean;
  readonly remaining: number;
  readonly target: number;
  readonly actionabilityTier: 0 | 1;
}

function resolveRewardTitle(
  candidate: EvaluatedCandidate,
  knownSpeciesById: ReadonlyMap<string, SafeSpeciesInfo>,
  knownRelicsById: ReadonlyMap<string, string>,
  knownDifficultiesById: ReadonlyMap<string, string>,
): string {
  if (candidate.ruleTitle.length > 0) {
    return candidate.ruleTitle;
  }
  switch (candidate.kind) {
    case 'starter_species': {
      const spName = knownSpeciesById.get(candidate.rewardTargetId)?.name ?? '';
      return spName.length > 0 ? spName : candidate.rewardTargetId;
    }
    case 'starting_relic':
      return knownRelicsById.get(candidate.rewardTargetId) ?? candidate.rewardTargetId;
    case 'difficulty':
      return knownDifficultiesById.get(candidate.rewardTargetId) ?? candidate.rewardTargetId;
  }
}

function formatTargetNoun(kind: SettlementUnlockGoalKind, title: string): string {
  switch (kind) {
    case 'starter_species':
      return `新首发「${title}」`;
    case 'starting_relic':
      return `开局遗物「${title}」`;
    case 'difficulty':
      return `新难度「${title}」`;
  }
}

function formatGoalLabel(
  candidate: EvaluatedCandidate,
  title: string,
  knownSpeciesById: ReadonlyMap<string, SafeSpeciesInfo>,
): string {
  const targetNoun = formatTargetNoun(candidate.kind, title);
  switch (candidate.conditionKind) {
    case 'codex_bound_count':
      return `距解锁${targetNoun}还差 ${candidate.remaining} 种入谱`;
    case 'clan_bound_count':
    case 'clan_complete': {
      const clanLabel =
        candidate.conditionClan !== undefined ? CLAN_NAME_ZH[candidate.conditionClan] : '';
      return `距解锁${targetNoun}还差 ${candidate.remaining} 种${clanLabel}入谱`;
    }
    case 'bound_species': {
      const sid = candidate.conditionSpeciesId ?? '';
      const rawSpeciesName = knownSpeciesById.get(sid)?.name ?? '';
      const speciesName = rawSpeciesName.length > 0 ? rawSpeciesName : sid;
      return `距解锁${targetNoun}还需结契「${speciesName}」入谱`;
    }
    case 'reach_floor':
      return `距解锁${targetNoun}还需到达第 ${candidate.target} 层`;
    case 'runs_completed':
      return `距解锁${targetNoun}还需完成 ${candidate.remaining} 次夜行通关`;
    case 'default':
      return `已解锁${targetNoun}`;
  }
}

/**
 * Resolves the single closest still-locked meta unlock goal for Settlement presentation.
 *
 * Ranking order (deterministic):
 * 1. Actionable codex/clan/species pacting rules before floor/clear milestones
 * 2. Smaller remaining gap (`remaining >= 1`)
 * 3. Reward kind priority: `starter_species` before `starting_relic` before `difficulty`
 * 4. Deterministic pack rule order (`resolvePackUnlockRules`)
 */
export function resolveNextSettlementUnlockGoal(
  codex: CodexSnapshot | null | undefined,
  content?: ContentPack | null,
  meta?: MetaProgress | SettlementUnlockGoalMeta | null,
): SettlementUnlockGoal | null {
  const pack = sanitizePack(content);
  const safeMeta = isRecordObject(meta) ? meta : null;

  const knownSpeciesById = new Map<string, SafeSpeciesInfo>();
  const clanTotalCount: Record<Clan, number> = {
    corrode: 0,
    seal: 0,
    echo: 0,
    ember: 0,
  };
  for (let i = 0; i < pack.species.length; i += 1) {
    const sp = pack.species[i];
    const spId = safeReadProp(sp, 'id');
    const spClan = safeReadProp(sp, 'clan');
    if (!isValidTrimmedId(spId) || knownSpeciesById.has(spId) || !isClan(spClan)) {
      continue;
    }
    const rawSpName = safeReadProp(sp, 'name');
    const spName =
      typeof rawSpName === 'string' && rawSpName.trim().length > 0 ? rawSpName.trim() : '';
    knownSpeciesById.set(spId, { clan: spClan, name: spName });
    clanTotalCount[spClan] += 1;
  }

  const knownRelicsById = new Map<string, string>();
  for (let i = 0; i < pack.relics.length; i += 1) {
    const relic = pack.relics[i];
    const relicId = safeReadProp(relic, 'id');
    if (!isValidTrimmedId(relicId) || knownRelicsById.has(relicId)) {
      continue;
    }
    const rawRelicName = safeReadProp(relic, 'name');
    const name =
      typeof rawRelicName === 'string' && rawRelicName.trim().length > 0
        ? rawRelicName.trim()
        : relicId;
    knownRelicsById.set(relicId, name);
  }

  let difficulties: readonly DifficultyDef[] = [];
  try {
    difficulties = resolvePackDifficulties(pack);
  } catch {
    difficulties = [];
  }
  const knownDifficultiesById = new Map<string, string>();
  for (let i = 0; i < difficulties.length; i += 1) {
    const diff = difficulties[i];
    const diffId = safeReadProp(diff, 'id');
    if (!isValidTrimmedId(diffId) || knownDifficultiesById.has(diffId)) {
      continue;
    }
    const rawDiffName = safeReadProp(diff, 'name');
    const name =
      typeof rawDiffName === 'string' && rawDiffName.trim().length > 0
        ? rawDiffName.trim()
        : diffId;
    knownDifficultiesById.set(diffId, name);
  }

  let effectiveCodex: unknown = null;
  if (codex !== null && codex !== undefined) {
    effectiveCodex = codex;
  } else if (safeMeta !== null) {
    const rawMetaCodex = safeReadProp(safeMeta, 'codex');
    effectiveCodex = rawMetaCodex === PROP_READ_FAILED ? null : rawMetaCodex;
  }

  const boundSpeciesIds = new Set<string>();
  const clanBoundCount: Record<Clan, number> = {
    corrode: 0,
    seal: 0,
    echo: 0,
    ember: 0,
  };
  const entriesCandidate = isRecordObject(effectiveCodex)
    ? safeReadProp(effectiveCodex, 'entries')
    : null;
  const rawEntries = isRecordObject(entriesCandidate) ? entriesCandidate : null;

  if (rawEntries !== null) {
    for (const [key, speciesInfo] of knownSpeciesById) {
      if (isUnsafeKey(key)) {
        continue;
      }
      const entry = safeReadOwnProp(rawEntries, key);
      if (isRecordObject(entry) && safeNonNegInt(safeReadProp(entry, 'pactedCount')) > 0) {
        boundSpeciesIds.add(key);
        clanBoundCount[speciesInfo.clan] += 1;
      }
    }
  }

  const totalBoundKnown = boundSpeciesIds.size;
  const bestFloor = safeMeta !== null ? safeNonNegInt(safeReadProp(safeMeta, 'bestFloor')) : 0;
  const runsCompleted =
    safeMeta !== null ? safeNonNegInt(safeReadProp(safeMeta, 'runsCompleted')) : 0;

  // Derive unlocked sets strictly from authoritative progress (codex + bestFloor +
  // runsCompleted + pack defaults), matching evaluateMetaProgress() without trusting
  // cached meta.unlocked*Ids or in-run shrine loot unlockedRelicIds.
  let defaultStarters: readonly string[] = [];
  try {
    defaultStarters = resolveDefaultStarterSpeciesIds(pack);
  } catch {
    defaultStarters = [];
  }
  const unlockedStarterSet = new Set<string>(defaultStarters);
  const unlockedStartingRelicSet = new Set<string>();
  const unlockedDifficultySet = new Set<string>(['standard']);
  const unlockedRuleSet = new Set<string>();

  let rules: readonly UnlockRuleDef[] = [];
  try {
    rules = resolvePackUnlockRules(pack);
  } catch {
    rules = [];
  }
  const evaluated: EvaluatedCandidate[] = [];

  for (let ruleIndex = 0; ruleIndex < rules.length; ruleIndex += 1) {
    const rule = rules[ruleIndex];
    if (!isRecordObject(rule)) {
      continue;
    }
    const ruleId = safeReadProp(rule, 'id');
    const reward = safeReadProp(rule, 'reward');
    const condition = safeReadProp(rule, 'condition');
    const rawRuleTitle = safeReadProp(rule, 'title');
    if (
      !isValidTrimmedId(ruleId) ||
      !isRecordObject(reward) ||
      !isRecordObject(condition)
    ) {
      continue;
    }
    const ruleTitle =
      typeof rawRuleTitle === 'string' && rawRuleTitle.trim().length > 0
        ? rawRuleTitle.trim()
        : '';

    const rewardKind = safeReadProp(reward, 'kind');
    let kind: SettlementUnlockGoalKind;
    let rewardTargetId: string;
    if (rewardKind === 'starter_species') {
      const id = safeReadProp(reward, 'speciesId');
      if (!isValidTrimmedId(id) || (knownSpeciesById.size > 0 && !knownSpeciesById.has(id))) {
        continue;
      }
      kind = 'starter_species';
      rewardTargetId = id;
    } else if (rewardKind === 'starting_relic') {
      const id = safeReadProp(reward, 'relicId');
      if (!isValidTrimmedId(id) || (knownRelicsById.size > 0 && !knownRelicsById.has(id))) {
        continue;
      }
      kind = 'starting_relic';
      rewardTargetId = id;
    } else if (rewardKind === 'difficulty') {
      const id = safeReadProp(reward, 'difficultyId');
      if (!isValidTrimmedId(id) || !knownDifficultiesById.has(id)) {
        continue;
      }
      kind = 'difficulty';
      rewardTargetId = id;
    } else {
      continue;
    }

    const conditionKind = safeReadProp(condition, 'kind');
    let unlockedByCondition = false;
    let target = 1;
    let remaining = 0;
    let actionabilityTier: 0 | 1 = 0;
    let conditionClan: Clan | undefined;
    let conditionSpeciesId: string | undefined;

    switch (conditionKind) {
      case 'default': {
        unlockedByCondition = true;
        target = 1;
        remaining = 0;
        break;
      }
      case 'bound_species': {
        const sid = safeReadProp(condition, 'speciesId');
        if (!isValidTrimmedId(sid) || (knownSpeciesById.size > 0 && !knownSpeciesById.has(sid))) {
          continue;
        }
        conditionSpeciesId = sid;
        unlockedByCondition = boundSpeciesIds.has(sid);
        target = 1;
        remaining = unlockedByCondition ? 0 : 1;
        actionabilityTier = 0;
        break;
      }
      case 'codex_bound_count': {
        target = Math.max(1, safeNonNegInt(safeReadProp(condition, 'count')));
        remaining = Math.max(0, target - totalBoundKnown);
        unlockedByCondition = remaining === 0;
        actionabilityTier = 0;
        break;
      }
      case 'clan_bound_count': {
        const clan = safeReadProp(condition, 'clan');
        if (!isClan(clan)) {
          continue;
        }
        conditionClan = clan;
        target = Math.max(1, safeNonNegInt(safeReadProp(condition, 'count')));
        const current = clanBoundCount[clan];
        remaining = Math.max(0, target - current);
        unlockedByCondition = remaining === 0;
        actionabilityTier = 0;
        break;
      }
      case 'clan_complete': {
        const clan = safeReadProp(condition, 'clan');
        if (!isClan(clan)) {
          continue;
        }
        conditionClan = clan;
        target = clanTotalCount[clan];
        if (target <= 0) {
          continue;
        }
        const current = clanBoundCount[clan];
        remaining = Math.max(0, target - current);
        unlockedByCondition = remaining === 0;
        actionabilityTier = 0;
        break;
      }
      case 'reach_floor': {
        target = Math.max(1, safeNonNegInt(safeReadProp(condition, 'floor')));
        remaining = Math.max(0, target - bestFloor);
        unlockedByCondition = remaining === 0;
        actionabilityTier = 1;
        break;
      }
      case 'runs_completed': {
        target = Math.max(1, safeNonNegInt(safeReadProp(condition, 'count')));
        remaining = Math.max(0, target - runsCompleted);
        unlockedByCondition = remaining === 0;
        actionabilityTier = 1;
        break;
      }
      default:
        continue;
    }

    if (unlockedByCondition) {
      unlockedRuleSet.add(ruleId);
      if (kind === 'starter_species') {
        unlockedStarterSet.add(rewardTargetId);
      } else if (kind === 'starting_relic') {
        unlockedStartingRelicSet.add(rewardTargetId);
      } else {
        unlockedDifficultySet.add(rewardTargetId);
      }
    }

    evaluated.push({
      ruleId,
      ruleTitle,
      ruleIndex,
      kind,
      rewardTargetId,
      conditionKind,
      ...(conditionClan !== undefined ? { conditionClan } : {}),
      ...(conditionSpeciesId !== undefined ? { conditionSpeciesId } : {}),
      unlockedByCondition,
      remaining,
      target,
      actionabilityTier,
    });
  }

  let best: EvaluatedCandidate | null = null;
  for (const item of evaluated) {
    if (item.unlockedByCondition || item.remaining < 1 || unlockedRuleSet.has(item.ruleId)) {
      continue;
    }
    if (item.kind === 'starter_species' && unlockedStarterSet.has(item.rewardTargetId)) {
      continue;
    }
    if (item.kind === 'starting_relic' && unlockedStartingRelicSet.has(item.rewardTargetId)) {
      continue;
    }
    if (item.kind === 'difficulty' && unlockedDifficultySet.has(item.rewardTargetId)) {
      continue;
    }

    if (best === null) {
      best = item;
      continue;
    }
    if (item.actionabilityTier !== best.actionabilityTier) {
      if (item.actionabilityTier < best.actionabilityTier) {
        best = item;
      }
      continue;
    }
    if (item.remaining !== best.remaining) {
      if (item.remaining < best.remaining) {
        best = item;
      }
      continue;
    }
    const itemKindRank = KIND_PRIORITY[item.kind];
    const bestKindRank = KIND_PRIORITY[best.kind];
    if (itemKindRank !== bestKindRank) {
      if (itemKindRank < bestKindRank) {
        best = item;
      }
      continue;
    }
    if (item.ruleIndex < best.ruleIndex) {
      best = item;
    }
  }

  if (best === null) {
    return null;
  }

  const title = resolveRewardTitle(
    best,
    knownSpeciesById,
    knownRelicsById,
    knownDifficultiesById,
  );
  const label = formatGoalLabel(best, title, knownSpeciesById);

  return {
    kind: best.kind,
    id: best.ruleId,
    title,
    remaining: best.remaining,
    label,
  };
}
