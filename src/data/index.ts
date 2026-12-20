import { AFFIXES } from './affixes';
import { ENCOUNTERS } from './encounters';
import { createImmutableReadonlyMap, deepFreezeData } from './immutable';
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

export const SPECIES_BY_ID: ReadonlyMap<string, SpeciesDef> = createImmutableReadonlyMap(
  SPECIES.map((item) => [item.id, item] as const),
);
export const SKILLS_BY_ID: ReadonlyMap<string, SkillDef> = createImmutableReadonlyMap(
  SKILLS.map((item) => [item.id, item] as const),
);
export const RELICS_BY_ID: ReadonlyMap<string, RelicDef> = createImmutableReadonlyMap(
  RELICS.map((item) => [item.id, item] as const),
);
export const AFFIXES_BY_ID: ReadonlyMap<string, AffixDef> = createImmutableReadonlyMap(
  AFFIXES.map((item) => [item.id, item] as const),
);
export const ENCOUNTERS_BY_ID: ReadonlyMap<string, EncounterDef> = createImmutableReadonlyMap(
  ENCOUNTERS.map((item) => [item.id, item] as const),
);

export const CODEX_DATASET: CodexDataset = deepFreezeData({
  species: SPECIES,
  skills: SKILLS,
  relics: RELICS,
  affixes: AFFIXES,
  encounters: ENCOUNTERS,
});
