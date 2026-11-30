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

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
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

function addSafeIds(target: Set<string>, rawList: unknown): void {
  if (!Array.isArray(rawList)) {
    return;
  }
  for (const item of rawList) {
    if (typeof item !== 'string') {
      continue;
    }
    const trimmed = item.trim();
    if (trimmed.length > 0 && !isUnsafeKey(trimmed)) {
      target.add(trimmed);
    }
  }
}

function sanitizePack(content: ContentPack | null | undefined): ContentPack {
  const base: ContentPack = isRecordObject(content) ? content : CONTENT_PACK;
  const rawSpecies = Array.isArray(base.species) ? base.species : [];
  const rawRelics = Array.isArray(base.relics) ? base.relics : [];
  return {
    ...base,
    species: rawSpecies.filter((item): item is SpeciesDef => isRecordObject(item)),
    skills: Array.isArray(base.skills) ? base.skills : [],
    affixes: Array.isArray(base.affixes) ? base.affixes : [],
    relics: rawRelics.filter((item): item is RelicDef => isRecordObject(item)),
    encounters: Array.isArray(base.encounters) ? base.encounters : [],
    ...(base.unlockRules !== undefined
      ? {
          unlockRules: Array.isArray(base.unlockRules)
            ? base.unlockRules.filter((item): item is UnlockRuleDef => isRecordObject(item))
            : [],
        }
      : {}),
    ...(base.difficulties !== undefined
      ? {
          difficulties: Array.isArray(base.difficulties)
            ? base.difficulties.filter((item): item is DifficultyDef => isRecordObject(item))
            : [],
        }
      : {}),
    ...(base.defaultStarterSpeciesIds !== undefined
      ? {
          defaultStarterSpeciesIds: Array.isArray(base.defaultStarterSpeciesIds)
            ? base.defaultStarterSpeciesIds.filter((item): item is string => typeof item === 'string')
            : [],
        }
      : {}),
  };
}

function resolveRewardTitle(
  rule: UnlockRuleDef,
  knownSpeciesById: ReadonlyMap<string, SpeciesDef>,
  knownRelicsById: ReadonlyMap<string, string>,
  knownDifficultiesById: ReadonlyMap<string, string>,
): string {
  if (typeof rule.title === 'string' && rule.title.trim().length > 0) {
    return rule.title.trim();
  }
  switch (rule.reward.kind) {
    case 'starter_species': {
      const spName = knownSpeciesById.get(rule.reward.speciesId)?.name?.trim();
      return spName && spName.length > 0 ? spName : rule.reward.speciesId;
    }
    case 'starting_relic':
      return knownRelicsById.get(rule.reward.relicId) ?? rule.reward.relicId;
    case 'difficulty':
      return knownDifficultiesById.get(rule.reward.difficultyId) ?? rule.reward.difficultyId;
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
  rule: UnlockRuleDef,
  title: string,
  remaining: number,
  target: number,
  knownSpeciesById: ReadonlyMap<string, SpeciesDef>,
): string {
  const targetNoun = formatTargetNoun(rule.reward.kind, title);
  switch (rule.condition.kind) {
    case 'codex_bound_count':
      return `距解锁${targetNoun}还差 ${remaining} 种入谱`;
    case 'clan_bound_count':
    case 'clan_complete': {
      const clanLabel = CLAN_NAME_ZH[rule.condition.clan];
      return `距解锁${targetNoun}还差 ${remaining} 种${clanLabel}入谱`;
    }
    case 'bound_species': {
      const rawSpeciesName = knownSpeciesById.get(rule.condition.speciesId)?.name?.trim();
      const speciesName =
        rawSpeciesName && rawSpeciesName.length > 0 ? rawSpeciesName : rule.condition.speciesId;
      return `距解锁${targetNoun}还需结契「${speciesName}」入谱`;
    }
    case 'reach_floor':
      return `距解锁${targetNoun}还需到达第 ${target} 层`;
    case 'runs_completed':
      return `距解锁${targetNoun}还需完成 ${remaining} 次夜行通关`;
    case 'default':
      return `已解锁${targetNoun}`;
  }
}

interface EvaluatedCandidate {
  readonly rule: UnlockRuleDef;
  readonly ruleIndex: number;
  readonly kind: SettlementUnlockGoalKind;
  readonly rewardTargetId: string;
  readonly unlockedByCondition: boolean;
  readonly remaining: number;
  readonly target: number;
  readonly actionabilityTier: 0 | 1;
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

  const knownSpeciesById = new Map<string, SpeciesDef>();
  const clanTotalCount: Record<Clan, number> = {
    corrode: 0,
    seal: 0,
    echo: 0,
    ember: 0,
  };
  for (const sp of pack.species) {
    if (!isValidTrimmedId(sp.id) || knownSpeciesById.has(sp.id) || !isClan(sp.clan)) {
      continue;
    }
    knownSpeciesById.set(sp.id, sp);
    clanTotalCount[sp.clan] += 1;
  }

  const knownRelicsById = new Map<string, string>();
  for (const relic of pack.relics) {
    if (!isValidTrimmedId(relic.id) || knownRelicsById.has(relic.id)) {
      continue;
    }
    const name = typeof relic.name === 'string' && relic.name.trim().length > 0
      ? relic.name.trim()
      : relic.id;
    knownRelicsById.set(relic.id, name);
  }

  const difficulties = resolvePackDifficulties(pack);
  const knownDifficultiesById = new Map<string, string>();
  for (const diff of difficulties) {
    if (!isValidTrimmedId(diff.id) || knownDifficultiesById.has(diff.id)) {
      continue;
    }
    const name = typeof diff.name === 'string' && diff.name.trim().length > 0
      ? diff.name.trim()
      : diff.id;
    knownDifficultiesById.set(diff.id, name);
  }

  const effectiveCodex: unknown =
    codex !== null && codex !== undefined
      ? codex
      : safeMeta !== null
        ? safeMeta['codex']
        : null;

  const boundSpeciesIds = new Set<string>();
  const clanBoundCount: Record<Clan, number> = {
    corrode: 0,
    seal: 0,
    echo: 0,
    ember: 0,
  };
  const rawEntries =
    isRecordObject(effectiveCodex) && isRecordObject(effectiveCodex['entries'])
      ? (effectiveCodex['entries'] as Record<string, unknown>)
      : null;

  if (rawEntries !== null) {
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
      if (isRecordObject(entry) && safeNonNegInt(entry['pactedCount']) > 0) {
        boundSpeciesIds.add(key);
        clanBoundCount[speciesDef.clan] += 1;
      }
    }
  }

  const totalBoundKnown = boundSpeciesIds.size;
  const bestFloor = safeNonNegInt(safeMeta?.['bestFloor']);
  const runsCompleted = safeNonNegInt(safeMeta?.['runsCompleted']);

  const unlockedStarterSet = new Set<string>(resolveDefaultStarterSpeciesIds(pack));
  addSafeIds(unlockedStarterSet, safeMeta?.['unlockedStarterIds']);

  const unlockedStartingRelicSet = new Set<string>();
  if (Array.isArray(safeMeta?.['unlockedStartingRelicIds'])) {
    addSafeIds(unlockedStartingRelicSet, safeMeta['unlockedStartingRelicIds']);
  } else if (
    Array.isArray(safeMeta?.['unlockedRelicIds']) &&
    safeMeta['codex'] === undefined &&
    safeMeta['runsAttempted'] === undefined
  ) {
    addSafeIds(unlockedStartingRelicSet, safeMeta['unlockedRelicIds']);
  }

  const unlockedDifficultySet = new Set<string>(['standard']);
  addSafeIds(unlockedDifficultySet, safeMeta?.['unlockedDifficultyIds']);

  const unlockedRuleSet = new Set<string>();
  addSafeIds(unlockedRuleSet, safeMeta?.['unlockedRuleIds']);

  const rules = resolvePackUnlockRules(pack);
  const evaluated: EvaluatedCandidate[] = [];

  for (let ruleIndex = 0; ruleIndex < rules.length; ruleIndex += 1) {
    const rule = rules[ruleIndex];
    if (
      !isRecordObject(rule) ||
      !isValidTrimmedId(rule.id) ||
      !isRecordObject(rule.reward) ||
      !isRecordObject(rule.condition)
    ) {
      continue;
    }

    let kind: SettlementUnlockGoalKind;
    let rewardTargetId: string;
    if (rule.reward.kind === 'starter_species') {
      const id = rule.reward.speciesId;
      if (!isValidTrimmedId(id) || (knownSpeciesById.size > 0 && !knownSpeciesById.has(id))) {
        continue;
      }
      kind = 'starter_species';
      rewardTargetId = id;
    } else if (rule.reward.kind === 'starting_relic') {
      const id = rule.reward.relicId;
      if (!isValidTrimmedId(id) || (knownRelicsById.size > 0 && !knownRelicsById.has(id))) {
        continue;
      }
      kind = 'starting_relic';
      rewardTargetId = id;
    } else if (rule.reward.kind === 'difficulty') {
      const id = rule.reward.difficultyId;
      if (!isValidTrimmedId(id) || !knownDifficultiesById.has(id)) {
        continue;
      }
      kind = 'difficulty';
      rewardTargetId = id;
    } else {
      continue;
    }

    let unlockedByCondition = false;
    let target = 1;
    let remaining = 0;
    let actionabilityTier: 0 | 1 = 0;

    switch (rule.condition.kind) {
      case 'default': {
        unlockedByCondition = true;
        target = 1;
        remaining = 0;
        break;
      }
      case 'bound_species': {
        const sid = rule.condition.speciesId;
        if (!isValidTrimmedId(sid) || (knownSpeciesById.size > 0 && !knownSpeciesById.has(sid))) {
          continue;
        }
        unlockedByCondition = boundSpeciesIds.has(sid);
        target = 1;
        remaining = unlockedByCondition ? 0 : 1;
        actionabilityTier = 0;
        break;
      }
      case 'codex_bound_count': {
        target = Math.max(1, safeNonNegInt(rule.condition.count));
        remaining = Math.max(0, target - totalBoundKnown);
        unlockedByCondition = remaining === 0;
        actionabilityTier = 0;
        break;
      }
      case 'clan_bound_count': {
        if (!isClan(rule.condition.clan)) {
          continue;
        }
        target = Math.max(1, safeNonNegInt(rule.condition.count));
        const current = clanBoundCount[rule.condition.clan];
        remaining = Math.max(0, target - current);
        unlockedByCondition = remaining === 0;
        actionabilityTier = 0;
        break;
      }
      case 'clan_complete': {
        if (!isClan(rule.condition.clan)) {
          continue;
        }
        target = clanTotalCount[rule.condition.clan];
        if (target <= 0) {
          continue;
        }
        const current = clanBoundCount[rule.condition.clan];
        remaining = Math.max(0, target - current);
        unlockedByCondition = remaining === 0;
        actionabilityTier = 0;
        break;
      }
      case 'reach_floor': {
        target = Math.max(1, safeNonNegInt(rule.condition.floor));
        remaining = Math.max(0, target - bestFloor);
        unlockedByCondition = remaining === 0;
        actionabilityTier = 1;
        break;
      }
      case 'runs_completed': {
        target = Math.max(1, safeNonNegInt(rule.condition.count));
        remaining = Math.max(0, target - runsCompleted);
        unlockedByCondition = remaining === 0;
        actionabilityTier = 1;
        break;
      }
      default:
        continue;
    }

    if (unlockedByCondition) {
      unlockedRuleSet.add(rule.id);
      if (kind === 'starter_species') {
        unlockedStarterSet.add(rewardTargetId);
      } else if (kind === 'starting_relic') {
        unlockedStartingRelicSet.add(rewardTargetId);
      } else {
        unlockedDifficultySet.add(rewardTargetId);
      }
    }

    evaluated.push({
      rule,
      ruleIndex,
      kind,
      rewardTargetId,
      unlockedByCondition,
      remaining,
      target,
      actionabilityTier,
    });
  }

  let best: EvaluatedCandidate | null = null;
  for (const item of evaluated) {
    if (item.unlockedByCondition || item.remaining < 1 || unlockedRuleSet.has(item.rule.id)) {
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
    best.rule,
    knownSpeciesById,
    knownRelicsById,
    knownDifficultiesById,
  );
  const label = formatGoalLabel(best.rule, title, best.remaining, best.target, knownSpeciesById);

  return {
    kind: best.kind,
    id: best.rule.id,
    title,
    remaining: best.remaining,
    label,
  };
}
