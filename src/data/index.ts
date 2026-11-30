import { AFFIXES } from './affixes';
import { ENCOUNTERS } from './encounters';
import { RELICS } from './relics';
import { SKILLS } from './skills';
import { SPECIES } from './species';
import type {
  AffixDef,
  CodexDataset,
  EncounterDef,
  RelicDef,
  SkillDef,
  SpeciesDef,
} from './types';

export * from './types';
export {
  CLAN_SUFFIX,
  ELEMENT_COUNTER,
  ELEMENT_WEAKNESS,
  STAT_BUDGET_BOUNDS,
  computeStatBudget,
  findForbiddenTerm,
  getElementMultiplier,
  validateDataset,
  type ValidationIssue,
  type ValidationResult,
  type ValidationSummary,
} from './validate';
export { SPECIES, SKILLS, RELICS, AFFIXES, ENCOUNTERS };
export {
  SANCTUARY_DEFAULT_STARTER_SPECIES_IDS,
  SANCTUARY_DIFFICULTIES,
  SANCTUARY_UNLOCK_RULES,
} from './unlocks';

function buildLookupMap<T extends { readonly id: string }>(
  items: readonly T[],
): ReadonlyMap<string, T> {
  const map = new Map<string, T>();
  for (const item of items) {
    map.set(item.id, item);
  }
  return map;
}

export const SPECIES_BY_ID: ReadonlyMap<string, SpeciesDef> = buildLookupMap(SPECIES);
export const SKILLS_BY_ID: ReadonlyMap<string, SkillDef> = buildLookupMap(SKILLS);
export const RELICS_BY_ID: ReadonlyMap<string, RelicDef> = buildLookupMap(RELICS);
export const AFFIXES_BY_ID: ReadonlyMap<string, AffixDef> = buildLookupMap(AFFIXES);
export const ENCOUNTERS_BY_ID: ReadonlyMap<string, EncounterDef> = buildLookupMap(ENCOUNTERS);

export const CODEX_DATASET: CodexDataset = {
  species: SPECIES,
  skills: SKILLS,
  relics: RELICS,
  affixes: AFFIXES,
  encounters: ENCOUNTERS,
};
