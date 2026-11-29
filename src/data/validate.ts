import {
  CLANS,
  ELEMENTS,
  RARITIES,
  ROLES,
  ROWS,
  SKILL_TARGETS,
  SKILL_TRIGGERS,
  STATUS_IDS,
  type BaseStats,
  type ClanId,
  type CodexDataset,
  type Element,
  type Rarity,
  type RelicModifier,
} from './types';

export const ELEMENT_COUNTER: Readonly<Record<Element, Element>> = {
  metal: 'wood',
  wood: 'earth',
  earth: 'water',
  water: 'fire',
  fire: 'metal',
};

export const ELEMENT_WEAKNESS: Readonly<Record<Element, Element>> = {
  wood: 'metal',
  earth: 'wood',
  water: 'earth',
  fire: 'water',
  metal: 'fire',
};

export function getElementMultiplier(attacker: Element, defender: Element): number {
  if (ELEMENT_COUNTER[attacker] === defender) {
    return 1.35;
  }
  if (ELEMENT_COUNTER[defender] === attacker) {
    return 0.75;
  }
  return 1.0;
}

export const CLAN_SUFFIX: Readonly<Record<ClanId, string>> = {
  corrode: '蚀兽',
  seal: '印兽',
  echo: '鸣兽',
  ember: '烬兽',
};

export const STAT_BUDGET_BOUNDS: Readonly<Record<Rarity, readonly [number, number]>> = {
  common: [80, 96],
  uncommon: [88, 106],
  rare: [96, 114],
  boss: [108, 130],
};

export function computeStatBudget(stats: BaseStats): number {
  return Math.round(stats.hp / 4 + stats.atk * 2 + stats.def * 2 + stats.spd * 1.5);
}

export interface ValidationIssue {
  readonly code: string;
  readonly severity: 'error' | 'warning';
  readonly path: string;
  readonly message: string;
}

export interface ValidationSummary {
  readonly speciesCount: number;
  readonly skillCount: number;
  readonly relicCount: number;
  readonly affixCount: number;
  readonly encounterCount: number;
  readonly maxFloor: number;
  readonly errorCount: number;
  readonly warningCount: number;
}

export interface ValidationResult {
  readonly ok: boolean;
  readonly errors: readonly ValidationIssue[];
  readonly warnings: readonly ValidationIssue[];
  readonly summary: ValidationSummary;
}

const SNAKE_CASE_ID_RE = /^[a-z][a-z0-9_]*$/;
const SPECIES_NAME_RE = /^[\u4e00-\u9fff]{3,5}$/;
const SKILL_NAME_RE = /^[\u4e00-\u9fff]{2,4}$/;
const RELIC_NAME_RE = /^[\u4e00-\u9fff]{2,6}$/;
const AFFIX_NAME_RE = /^[\u4e00-\u9fff]{2,4}$/;

const ELEMENT_SET: ReadonlySet<string> = new Set(ELEMENTS);
const CLAN_SET: ReadonlySet<string> = new Set(CLANS);
const RARITY_SET: ReadonlySet<string> = new Set(RARITIES);
const NON_BOSS_RARITY_SET: ReadonlySet<string> = new Set(['common', 'uncommon', 'rare']);
const ROLE_SET: ReadonlySet<string> = new Set(ROLES);
const ROW_SET: ReadonlySet<string> = new Set(ROWS);
const STATUS_SET: ReadonlySet<string> = new Set(STATUS_IDS);
const TRIGGER_SET: ReadonlySet<string> = new Set(SKILL_TRIGGERS);
const TARGET_SET: ReadonlySet<string> = new Set(SKILL_TARGETS);
const RELIC_CATEGORY_SET: ReadonlySet<string> = new Set(['combat', 'dungeon', 'bond']);
const ENCOUNTER_KIND_SET: ReadonlySet<string> = new Set(['normal', 'elite', 'boss']);

type RelicDirectionKind = 'mult_higher_better' | 'mult_lower_better' | 'add_higher_better' | 'add_lower_better';

const RELIC_MODIFIER_DIRECTION: Readonly<Record<RelicModifier['type'], RelicDirectionKind>> = {
  damage_mult: 'mult_higher_better',
  max_hp_mult: 'mult_higher_better',
  incoming_damage_mult: 'mult_lower_better',
  self_hp_cost_mult: 'mult_lower_better',
  clan_status_bonus: 'add_higher_better',
  bond_rate_bonus: 'add_higher_better',
  start_shield: 'add_higher_better',
  start_charge: 'add_higher_better',
  heal_between_floors: 'add_higher_better',
  echo_ratio_bonus: 'add_higher_better',
  weakness_on_break: 'add_higher_better',
  hostility_delta: 'add_lower_better',
  evade_cost_delta: 'add_lower_better',
};

interface ForbiddenRule {
  readonly label: string;
  readonly pattern: RegExp;
}

function buildForbiddenRules(): readonly ForbiddenRule[] {
  const enFull = ['po', 'ke', 'mon'].join('');
  const enAccent = ['po', 'k\u00e9', 'mon'].join('');
  const enShort = ['po', 'ke'].join('');
  const enPocketSpace = ['pocket', ' ', 'monster'].join('');
  const enPocketSnake = ['pocket', '_', 'monster'].join('');
  const zhBall = ['\u7cbe', '\u7075', '\u7403'].join('');
  const zhMasterBall = ['\u5927', '\u5e08', '\u7403'].join('');
  const zhFranchiseA = ['\u5b9d', '\u53ef', '\u68a6'].join('');
  const zhFranchiseB = ['\u53e3', '\u888b', '\u5996', '\u602a'].join('');
  const zhFranchiseC = ['\u795e', '\u5947', '\u5b9d', '\u8d1d'].join('');
  const zhFranchiseD = ['\u5ba0', '\u7269', '\u5c0f', '\u7cbe', '\u7075'].join('');
  const zhWildBeast = ['\u91ce', '\u517d'].join('');
  const zhCapture = ['\u6536', '\u670d'].join('');
  const zhTameBeast = ['\u9a6f', '\u517d'].join('');
  const zhTrapBeast = ['\u6355', '\u517d'].join('');
  const zhCatchA = ['\u6355', '\u83b7'].join('');
  const zhCatchB = ['\u6355', '\u6349'].join('');
  const zhCatchC = ['\u6293', '\u6355'].join('');
  const zhDex = ['\u56fe', '\u9274'].join('');
  const zhGym = ['\u9053', '\u9986'].join('');
  const zhTrainerA = ['\u8bad', '\u7ec3', '\u5bb6'].join('');
  const zhTrainerB = ['\u8bad', '\u7ec3', '\u5e08'].join('');
  const zhSpirit = ['\u7cbe', '\u7075'].join('');

  return [
    { label: 'forbidden_en_full', pattern: new RegExp(enFull, 'i') },
    { label: 'forbidden_en_accent', pattern: new RegExp(enAccent, 'i') },
    { label: 'forbidden_en_short', pattern: new RegExp(`(?:^|[^a-z])${enShort}`, 'i') },
    { label: 'forbidden_en_pocket_space', pattern: new RegExp(enPocketSpace, 'i') },
    { label: 'forbidden_en_pocket_snake', pattern: new RegExp(enPocketSnake, 'i') },
    { label: 'forbidden_zh_orb', pattern: new RegExp(zhBall) },
    { label: 'forbidden_zh_master_orb', pattern: new RegExp(zhMasterBall) },
    { label: 'forbidden_zh_franchise_a', pattern: new RegExp(zhFranchiseA) },
    { label: 'forbidden_zh_franchise_b', pattern: new RegExp(zhFranchiseB) },
    { label: 'forbidden_zh_franchise_c', pattern: new RegExp(zhFranchiseC) },
    { label: 'forbidden_zh_franchise_d', pattern: new RegExp(zhFranchiseD) },
    { label: 'forbidden_zh_wild_beast', pattern: new RegExp(zhWildBeast) },
    { label: 'forbidden_zh_capture', pattern: new RegExp(zhCapture) },
    { label: 'forbidden_zh_tame_beast', pattern: new RegExp(zhTameBeast) },
    { label: 'forbidden_zh_trap_beast', pattern: new RegExp(zhTrapBeast) },
    { label: 'forbidden_zh_catch_a', pattern: new RegExp(zhCatchA) },
    { label: 'forbidden_zh_catch_b', pattern: new RegExp(zhCatchB) },
    { label: 'forbidden_zh_catch_c', pattern: new RegExp(zhCatchC) },
    { label: 'forbidden_zh_dex', pattern: new RegExp(zhDex) },
    { label: 'forbidden_zh_gym', pattern: new RegExp(zhGym) },
    { label: 'forbidden_zh_trainer_a', pattern: new RegExp(zhTrainerA) },
    { label: 'forbidden_zh_trainer_b', pattern: new RegExp(zhTrainerB) },
    { label: 'forbidden_zh_spirit', pattern: new RegExp(zhSpirit) },
  ];
}

const FORBIDDEN_RULES: readonly ForbiddenRule[] = buildForbiddenRules();

export function findForbiddenTerm(text: string): string | null {
  for (const rule of FORBIDDEN_RULES) {
    if (rule.pattern.test(text)) {
      return rule.label;
    }
  }
  return null;
}

function scanStringsRecursively(
  value: unknown,
  path: string,
  addError: (code: string, path: string, message: string) => void,
): void {
  if (typeof value === 'string') {
    const matchedRule = findForbiddenTerm(value);
    if (matchedRule !== null) {
      addError(
        'FORBIDDEN_TERM',
        path,
        `Originality red line violated (${matchedRule}) at ${path}.`,
      );
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const [i, entry] of value.entries()) {
      scanStringsRecursively(entry, `${path}[${i}]`, addError);
    }
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) {
      const nextPath = path.length > 0 ? `${path}.${key}` : key;
      scanStringsRecursively(entry, nextPath, addError);
    }
  }
}

function isPositiveFinite(n: number): boolean {
  return typeof n === 'number' && Number.isFinite(n) && n > 0;
}

function isNonNegativeFinite(n: number): boolean {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0;
}

function validateRelicModifier(
  mod: RelicModifier,
  role: 'benefit' | 'drawback',
  path: string,
  addError: (code: string, path: string, message: string) => void,
): void {
  if (!Number.isFinite(mod.value) || mod.value === 0) {
    addError(
      role === 'benefit' ? 'ZERO_RELIC_BENEFIT' : 'ZERO_RELIC_DRAWBACK',
      `${path}.${role}.value`,
      `Relic ${role} value must be a non-zero finite number (got ${String(mod.value)}).`,
    );
    return;
  }

  const direction = RELIC_MODIFIER_DIRECTION[mod.type];
  if (direction === undefined) {
    addError(
      'INVALID_RELIC_MODIFIER_TYPE',
      `${path}.${role}.type`,
      `Unknown relic modifier type "${String(mod.type)}".`,
    );
    return;
  }

  const isMult = direction === 'mult_higher_better' || direction === 'mult_lower_better';
  if (isMult && (mod.value <= 0 || mod.value === 1)) {
    addError(
      role === 'benefit' ? 'NOOP_RELIC_BENEFIT' : 'NOOP_RELIC_DRAWBACK',
      `${path}.${role}.value`,
      `Multiplier modifier "${mod.type}" must be > 0 and !== 1 (got ${mod.value}).`,
    );
    return;
  }

  let validDirection = false;
  switch (direction) {
    case 'mult_higher_better':
      validDirection = role === 'benefit' ? mod.value > 1 : mod.value > 0 && mod.value < 1;
      break;
    case 'mult_lower_better':
      validDirection = role === 'benefit' ? mod.value > 0 && mod.value < 1 : mod.value > 1;
      break;
    case 'add_higher_better':
      validDirection = role === 'benefit' ? mod.value > 0 : mod.value < 0;
      break;
    case 'add_lower_better':
      validDirection = role === 'benefit' ? mod.value < 0 : mod.value > 0;
      break;
  }

  if (!validDirection) {
    addError(
      role === 'benefit' ? 'WRONG_RELIC_BENEFIT_DIRECTION' : 'WRONG_RELIC_DRAWBACK_DIRECTION',
      `${path}.${role}.value`,
      `Relic ${role} "${mod.type}" has inverted direction value ${mod.value} (${role} must not act as its opposite).`,
    );
  }

  if (mod.clan !== undefined && !CLAN_SET.has(mod.clan)) {
    addError('INVALID_CLAN', `${path}.${role}.clan`, `Invalid clan "${String(mod.clan)}".`);
  }
  if (mod.element !== undefined && !ELEMENT_SET.has(mod.element)) {
    addError('INVALID_ELEMENT', `${path}.${role}.element`, `Invalid element "${String(mod.element)}".`);
  }
  if (mod.statusId !== undefined && !STATUS_SET.has(mod.statusId)) {
    addError('INVALID_STATUS', `${path}.${role}.statusId`, `Invalid statusId "${String(mod.statusId)}".`);
  }
}

export function validateDataset(dataset: CodexDataset): ValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  const addError = (code: string, path: string, message: string): void => {
    errors.push({ code, severity: 'error', path, message });
  };
  const addWarning = (code: string, path: string, message: string): void => {
    warnings.push({ code, severity: 'warning', path, message });
  };

  // 1. Originality red line scan over every string in the dataset
  scanStringsRecursively(dataset, '', addError);

  // Track unique IDs globally (warning on cross-collection clash) and per collection (error)
  const globalIds = new Map<string, string>();
  const registerId = (
    collection: string,
    localSet: Set<string>,
    id: string,
    path: string,
  ): void => {
    if (typeof id !== 'string' || id.trim().length === 0) {
      addError('EMPTY_ID', path, `ID must be a non-empty string.`);
      return;
    }
    if (!SNAKE_CASE_ID_RE.test(id)) {
      addError('INVALID_ID_FORMAT', path, `ID "${id}" must match snake_case (/^[a-z][a-z0-9_]*$/).`);
    }
    if (localSet.has(id)) {
      addError('DUPLICATE_ID', path, `Duplicate ID "${id}" in ${collection}.`);
    } else {
      localSet.add(id);
    }
    const existingGlobal = globalIds.get(id);
    if (existingGlobal !== undefined && existingGlobal !== collection) {
      addWarning(
        'GLOBAL_ID_COLLISION',
        path,
        `ID "${id}" appears in both ${existingGlobal} and ${collection}.`,
      );
    } else {
      globalIds.set(id, collection);
    }
  };

  // 2. Validate Skills
  const skillIdSet = new Set<string>();
  const skillNameSet = new Set<string>();
  const skillMap = new Map<string, (typeof dataset.skills)[number]>();

  for (const [i, skill] of dataset.skills.entries()) {
    const basePath = `skills[${i}]`;
    registerId('skills', skillIdSet, skill.id, `${basePath}.id`);
    if (!skillMap.has(skill.id)) {
      skillMap.set(skill.id, skill);
    }

    if (!SKILL_NAME_RE.test(skill.name)) {
      addError(
        'INVALID_SKILL_NAME',
        `${basePath}.name`,
        `Skill name "${skill.name}" must be 2-4 Chinese characters.`,
      );
    }
    if (skillNameSet.has(skill.name)) {
      addError('DUPLICATE_NAME', `${basePath}.name`, `Duplicate skill name "${skill.name}".`);
    } else {
      skillNameSet.add(skill.name);
    }

    if (skill.clan !== 'universal' && !CLAN_SET.has(skill.clan)) {
      addError('INVALID_CLAN', `${basePath}.clan`, `Invalid skill clan "${String(skill.clan)}".`);
    }
    if (!ELEMENT_SET.has(skill.element)) {
      addError('INVALID_ELEMENT', `${basePath}.element`, `Invalid skill element "${String(skill.element)}".`);
    }
    if (!TRIGGER_SET.has(skill.trigger)) {
      addError('INVALID_TRIGGER', `${basePath}.trigger`, `Invalid skill trigger "${String(skill.trigger)}".`);
    }
    if (!TARGET_SET.has(skill.target)) {
      addError('INVALID_TARGET', `${basePath}.target`, `Invalid skill target "${String(skill.target)}".`);
    }
    if (skill.description.trim().length === 0) {
      addError('MISSING_SKILL_DESCRIPTION', `${basePath}.description`, `Skill "${skill.id}" must have a description.`);
    }

    // Validate skill cost
    switch (skill.cost.type) {
      case 'none':
        break;
      case 'hp_pct':
        if (!Number.isFinite(skill.cost.value) || skill.cost.value <= 0 || skill.cost.value > 0.4) {
          addError(
            'INVALID_HP_PCT_COST',
            `${basePath}.cost.value`,
            `Skill "${skill.id}" hp_pct cost must be in (0, 0.4], got ${skill.cost.value}.`,
          );
        }
        break;
      case 'charge':
        if (!Number.isFinite(skill.cost.value) || skill.cost.value < 1) {
          addError(
            'INVALID_CHARGE_COST',
            `${basePath}.cost.value`,
            `Skill "${skill.id}" charge cost must be >= 1, got ${skill.cost.value}.`,
          );
        }
        break;
      case 'cooldown':
        if (!Number.isInteger(skill.cost.value) || skill.cost.value < 1) {
          addError(
            'INVALID_COOLDOWN_COST',
            `${basePath}.cost.value`,
            `Skill "${skill.id}" cooldown cost must be an integer >= 1, got ${skill.cost.value}.`,
          );
        }
        break;
      case 'stacks':
        if (!STATUS_SET.has(skill.cost.statusId)) {
          addError(
            'INVALID_STACKS_COST',
            `${basePath}.cost.statusId`,
            `Skill "${skill.id}" stacks cost has invalid statusId "${String(skill.cost.statusId)}".`,
          );
        }
        if (!Number.isFinite(skill.cost.value) || skill.cost.value < 1) {
          addError(
            'INVALID_STACKS_COST',
            `${basePath}.cost.value`,
            `Skill "${skill.id}" stacks cost must be >= 1, got ${skill.cost.value}.`,
          );
        }
        break;
    }

    if (skill.effects.length === 0) {
      addError('EMPTY_SKILL_EFFECTS', `${basePath}.effects`, `Skill "${skill.id}" must define at least 1 effect.`);
    }

    for (const [j, eff] of skill.effects.entries()) {
      const effPath = `${basePath}.effects[${j}]`;
      if (
        (eff.kind === 'damage' || eff.kind === 'shield' || eff.kind === 'heal') &&
        eff.power === undefined
      ) {
        addError(
          'MISSING_EFFECT_POWER',
          `${effPath}.power`,
          `Effect "${eff.kind}" requires positive power.`,
        );
      }
      if (eff.power !== undefined && !isPositiveFinite(eff.power)) {
        addError('INVALID_EFFECT_POWER', `${effPath}.power`, `Effect power must be > 0, got ${eff.power}.`);
      }
      if (eff.hits !== undefined && (!Number.isInteger(eff.hits) || eff.hits < 1)) {
        addError('INVALID_EFFECT_HITS', `${effPath}.hits`, `Effect hits must be an integer >= 1, got ${eff.hits}.`);
      }
      if (
        eff.echoRatio !== undefined &&
        (!Number.isFinite(eff.echoRatio) || eff.echoRatio <= 0 || eff.echoRatio > 1)
      ) {
        addError(
          'INVALID_ECHO_RATIO',
          `${effPath}.echoRatio`,
          `Effect echoRatio must be in (0, 1], got ${eff.echoRatio}.`,
        );
      }
      if (eff.kind === 'calm_hostility') {
        if (
          eff.hostilityDelta === undefined ||
          !Number.isFinite(eff.hostilityDelta) ||
          eff.hostilityDelta >= 0
        ) {
          addError(
            'INVALID_HOSTILITY_DELTA',
            `${effPath}.hostilityDelta`,
            `calm_hostility effect requires finite hostilityDelta < 0, got ${String(eff.hostilityDelta)}.`,
          );
        }
      }
      if (eff.kind === 'gain_charge') {
        if (eff.chargeGain === undefined || !isPositiveFinite(eff.chargeGain)) {
          addError(
            'INVALID_CHARGE_GAIN',
            `${effPath}.chargeGain`,
            `gain_charge effect requires finite chargeGain > 0, got ${String(eff.chargeGain)}.`,
          );
        }
      }
      if (eff.kind === 'apply_status') {
        if (eff.status === undefined) {
          addError('MISSING_STATUS_PAYLOAD', effPath, `apply_status effect requires status payload.`);
        } else {
          if (!STATUS_SET.has(eff.status.statusId)) {
            addError('INVALID_STATUS', `${effPath}.status.statusId`, `Invalid status "${String(eff.status.statusId)}".`);
          }
          if (!isPositiveFinite(eff.status.stacks)) {
            addError('INVALID_STATUS_STACKS', `${effPath}.status.stacks`, `Status stacks must be > 0.`);
          }
        }
      }
      if (eff.kind === 'detonate_status') {
        if (eff.detonate === undefined) {
          addError('MISSING_DETONATE_PAYLOAD', effPath, `detonate_status effect requires detonate payload.`);
        } else {
          if (!STATUS_SET.has(eff.detonate.statusId)) {
            addError(
              'INVALID_STATUS',
              `${effPath}.detonate.statusId`,
              `Invalid detonate status "${String(eff.detonate.statusId)}".`,
            );
          }
          if (!isPositiveFinite(eff.detonate.powerPerStack)) {
            addError(
              'INVALID_DETONATE_POWER',
              `${effPath}.detonate.powerPerStack`,
              `Detonate powerPerStack must be > 0.`,
            );
          }
        }
      }
    }
  }

  // 3. Validate Species
  const speciesIdSet = new Set<string>();
  const speciesNameSet = new Set<string>();
  const referencedSkillIds = new Set<string>();

  for (const [i, sp] of dataset.species.entries()) {
    const basePath = `species[${i}]`;
    registerId('species', speciesIdSet, sp.id, `${basePath}.id`);

    if (!SPECIES_NAME_RE.test(sp.name)) {
      addError(
        'INVALID_SPECIES_NAME',
        `${basePath}.name`,
        `Species name "${sp.name}" must be 3-5 Chinese characters.`,
      );
    }
    if (speciesNameSet.has(sp.name)) {
      addError('DUPLICATE_NAME', `${basePath}.name`, `Duplicate species name "${sp.name}".`);
    } else {
      speciesNameSet.add(sp.name);
    }

    if (!CLAN_SET.has(sp.clan)) {
      addError('INVALID_CLAN', `${basePath}.clan`, `Invalid species clan "${String(sp.clan)}".`);
    } else {
      const expectedSuffix = CLAN_SUFFIX[sp.clan];
      if (!sp.name.endsWith(expectedSuffix)) {
        addError(
          'INVALID_CLAN_SUFFIX',
          `${basePath}.name`,
          `Species "${sp.name}" (clan "${sp.clan}") must end with "${expectedSuffix}".`,
        );
      }
    }

    if (!ELEMENT_SET.has(sp.element) || ELEMENT_WEAKNESS[sp.element] === undefined) {
      addError('INVALID_ELEMENT', `${basePath}.element`, `Invalid species element "${String(sp.element)}".`);
    }
    if (!RARITY_SET.has(sp.rarity)) {
      addError('INVALID_RARITY', `${basePath}.rarity`, `Invalid species rarity "${String(sp.rarity)}".`);
    }
    if (!ROLE_SET.has(sp.role)) {
      addError('INVALID_ROLE', `${basePath}.role`, `Invalid species role "${String(sp.role)}".`);
    }
    if (!ROW_SET.has(sp.preferredRow)) {
      addError('INVALID_ROW', `${basePath}.preferredRow`, `Invalid preferredRow "${String(sp.preferredRow)}".`);
    }

    if (sp.weaknessNote.trim().length === 0) {
      addError('MISSING_WEAKNESS_NOTE', `${basePath}.weaknessNote`, `Species "${sp.id}" must declare weaknessNote.`);
    }
    if (sp.weaknessTags.length === 0 || sp.weaknessTags.some((tag) => tag.trim().length === 0)) {
      addError('MISSING_WEAKNESS_TAGS', `${basePath}.weaknessTags`, `Species "${sp.id}" must have >= 1 non-empty weaknessTags.`);
    }
    if (sp.lore.trim().length === 0) {
      addError('MISSING_LORE', `${basePath}.lore`, `Species "${sp.id}" must have lore text.`);
    }
    if (sp.playstyleTip !== undefined && sp.playstyleTip.trim().length === 0) {
      addError(
        'EMPTY_PLAYSTYLE_TIP',
        `${basePath}.playstyleTip`,
        `Species "${sp.id}" playstyleTip must be non-empty when provided.`,
      );
    }

    if (!Number.isFinite(sp.baseBondRate) || sp.baseBondRate < 0.15 || sp.baseBondRate > 0.55) {
      addError(
        'INVALID_BOND_RATE',
        `${basePath}.baseBondRate`,
        `Species "${sp.id}" baseBondRate must be in [0.15, 0.55], got ${sp.baseBondRate}.`,
      );
    }
    if (!Number.isFinite(sp.baseHostility) || sp.baseHostility < 10 || sp.baseHostility > 60) {
      addError(
        'INVALID_HOSTILITY',
        `${basePath}.baseHostility`,
        `Species "${sp.id}" baseHostility must be in [10, 60], got ${sp.baseHostility}.`,
      );
    }

    const { hp, atk, def, spd } = sp.stats;
    if (!isPositiveFinite(hp) || !isPositiveFinite(atk) || !isPositiveFinite(def) || !isPositiveFinite(spd)) {
      addError('INVALID_STATS', `${basePath}.stats`, `Species "${sp.id}" stats must all be positive finite numbers.`);
    } else {
      if (RARITY_SET.has(sp.rarity)) {
        const budget = computeStatBudget(sp.stats);
        const [minBudget, maxBudget] = STAT_BUDGET_BOUNDS[sp.rarity];
        if (budget < minBudget || budget > maxBudget) {
          addError(
            'STAT_BUDGET_OUT_OF_RANGE',
            `${basePath}.stats`,
            `Species "${sp.id}" (${sp.rarity}) stat budget ${budget} is outside [${minBudget}, ${maxBudget}].`,
          );
        }
      }
      if (hp >= 115 && atk >= 22 && def >= 18 && spd >= 16) {
        addError(
          'OMNIPOTENT_SPECIES',
          `${basePath}.stats`,
          `Species "${sp.id}" exceeds omnipotence ceiling (hp>=115, atk>=22, def>=18, spd>=16 simultaneously).`,
        );
      }
      if (!(def <= 12 || spd <= 11 || hp <= 90 || atk <= 15)) {
        addError(
          'MISSING_STAT_SHORTBOARD',
          `${basePath}.stats`,
          `Species "${sp.id}" must have at least one clear stat shortboard (def<=12, spd<=11, hp<=90, or atk<=15).`,
        );
      }
    }

    if (sp.startingShield !== undefined && !isNonNegativeFinite(sp.startingShield)) {
      addError(
        'INVALID_STARTING_SHIELD',
        `${basePath}.startingShield`,
        `Species "${sp.id}" startingShield must be >= 0.`,
      );
    }

    if (sp.rarity === 'rare' || sp.rarity === 'boss') {
      if (sp.bondCondition === undefined) {
        addError(
          'MISSING_BOND_CONDITION',
          `${basePath}.bondCondition`,
          `Species "${sp.id}" (${sp.rarity}) must define a bondCondition.`,
        );
      } else {
        if (sp.bondCondition.description.trim().length === 0) {
          addError(
            'EMPTY_BOND_CONDITION_DESC',
            `${basePath}.bondCondition.description`,
            `Species "${sp.id}" bondCondition requires non-empty description.`,
          );
        }
        if (sp.bondCondition.type === 'min_weakness' && sp.bondCondition.stacks < 1) {
          addError('INVALID_BOND_CONDITION', `${basePath}.bondCondition.stacks`, `min_weakness stacks must be >= 1.`);
        }
        if (
          sp.bondCondition.type === 'hp_below_pct' &&
          (!Number.isFinite(sp.bondCondition.pct) ||
            sp.bondCondition.pct <= 0 ||
            sp.bondCondition.pct >= 100)
        ) {
          addError(
            'INVALID_BOND_CONDITION',
            `${basePath}.bondCondition.pct`,
            `hp_below_pct pct must be in (0, 100).`,
          );
        }
        if (sp.bondCondition.type === 'element_counter_hit' && !ELEMENT_SET.has(sp.bondCondition.element)) {
          addError('INVALID_BOND_CONDITION', `${basePath}.bondCondition.element`, `Invalid bondCondition element.`);
        }
      }
    }

    // Validate species skill references and anti-deadlock invariant
    if (sp.skillIds.length !== 3) {
      addError(
        'INVALID_SKILL_COUNT',
        `${basePath}.skillIds`,
        `Species "${sp.id}" must reference exactly 3 skills, got ${sp.skillIds.length}.`,
      );
    }
    const localSkills = new Set<string>();
    let hasZeroCostActive = false;
    let activeSkillCount = 0;

    for (const [s, skillId] of sp.skillIds.entries()) {
      if (localSkills.has(skillId)) {
        addError(
          'SPECIES_DUPLICATE_SKILL',
          `${basePath}.skillIds[${s}]`,
          `Species "${sp.id}" references skill "${skillId}" more than once.`,
        );
      } else {
        localSkills.add(skillId);
      }

      const resolvedSkill = skillMap.get(skillId);
      if (resolvedSkill === undefined) {
        addError(
          'BROKEN_SKILL_REF',
          `${basePath}.skillIds[${s}]`,
          `Species "${sp.id}" references missing skill "${skillId}".`,
        );
      } else {
        referencedSkillIds.add(skillId);
        if (resolvedSkill.trigger === 'active') {
          activeSkillCount += 1;
          if (resolvedSkill.cost.type === 'none') {
            hasZeroCostActive = true;
          }
        }
      }
    }

    if (activeSkillCount < 2) {
      addError(
        'SPECIES_INSUFFICIENT_ACTIVE_SKILLS',
        `${basePath}.skillIds`,
        `Species "${sp.id}" must have at least 2 active skills, got ${activeSkillCount}.`,
      );
    }

    if (!hasZeroCostActive) {
      addError(
        'SPECIES_NO_ZERO_COST_ACTIVE',
        `${basePath}.skillIds`,
        `Species "${sp.id}" must have at least 1 active skill with cost.type === "none" to prevent deadlock.`,
      );
    }
  }

  // Check for orphan skills
  for (const [i, skill] of dataset.skills.entries()) {
    if (!referencedSkillIds.has(skill.id)) {
      addError(
        'ORPHAN_SKILL',
        `skills[${i}].id`,
        `Skill "${skill.id}" (${skill.name}) is not referenced by any species.`,
      );
    }
  }

  // 4. Validate Relics
  const relicIdSet = new Set<string>();
  const relicNameSet = new Set<string>();

  for (const [i, relic] of dataset.relics.entries()) {
    const basePath = `relics[${i}]`;
    registerId('relics', relicIdSet, relic.id, `${basePath}.id`);

    if (!RELIC_NAME_RE.test(relic.name)) {
      addError(
        'INVALID_RELIC_NAME',
        `${basePath}.name`,
        `Relic name "${relic.name}" must be 2-6 Chinese characters.`,
      );
    }
    if (relicNameSet.has(relic.name)) {
      addError('DUPLICATE_NAME', `${basePath}.name`, `Duplicate relic name "${relic.name}".`);
    } else {
      relicNameSet.add(relic.name);
    }

    if (!RELIC_CATEGORY_SET.has(relic.category)) {
      addError('INVALID_RELIC_CATEGORY', `${basePath}.category`, `Invalid relic category "${String(relic.category)}".`);
    }
    if (!NON_BOSS_RARITY_SET.has(relic.rarity)) {
      addError('INVALID_RELIC_RARITY', `${basePath}.rarity`, `Invalid relic rarity "${String(relic.rarity)}".`);
    }
    if (relic.synergyTags.length === 0 || relic.synergyTags.some((t) => t.trim().length === 0)) {
      addError('MISSING_SYNERGY_TAGS', `${basePath}.synergyTags`, `Relic "${relic.id}" must have >= 1 synergy tag.`);
    }
    if (relic.benefitText.trim().length === 0) {
      addError('MISSING_BENEFIT_TEXT', `${basePath}.benefitText`, `Relic "${relic.id}" requires benefitText.`);
    }
    if (relic.drawbackText.trim().length === 0) {
      addError('MISSING_DRAWBACK_TEXT', `${basePath}.drawbackText`, `Relic "${relic.id}" requires drawbackText.`);
    }
    if (relic.lore.trim().length === 0) {
      addError('MISSING_LORE', `${basePath}.lore`, `Relic "${relic.id}" requires lore.`);
    }

    validateRelicModifier(relic.benefit, 'benefit', basePath, addError);
    validateRelicModifier(relic.drawback, 'drawback', basePath, addError);
  }

  // 5. Validate Affixes
  const affixIdSet = new Set<string>();
  const affixNameSet = new Set<string>();

  for (const [i, affix] of dataset.affixes.entries()) {
    const basePath = `affixes[${i}]`;
    registerId('affixes', affixIdSet, affix.id, `${basePath}.id`);

    if (!AFFIX_NAME_RE.test(affix.name)) {
      addError(
        'INVALID_AFFIX_NAME',
        `${basePath}.name`,
        `Affix name "${affix.name}" must be 2-4 Chinese characters.`,
      );
    }
    if (affixNameSet.has(affix.name)) {
      addError('DUPLICATE_NAME', `${basePath}.name`, `Duplicate affix name "${affix.name}".`);
    } else {
      affixNameSet.add(affix.name);
    }

    if (!NON_BOSS_RARITY_SET.has(affix.rarity)) {
      addError('INVALID_AFFIX_RARITY', `${basePath}.rarity`, `Invalid affix rarity "${String(affix.rarity)}".`);
    }
    if (affix.description.trim().length === 0) {
      addError('MISSING_AFFIX_DESC', `${basePath}.description`, `Affix "${affix.id}" requires description.`);
    }
    if (affix.bonusStatus !== undefined && !STATUS_SET.has(affix.bonusStatus)) {
      addError('INVALID_STATUS', `${basePath}.bonusStatus`, `Invalid affix bonusStatus "${String(affix.bonusStatus)}".`);
    }

    const flatValues = Object.values(affix.statMods).filter(
      (v): v is number => typeof v === 'number' && Number.isFinite(v) && v !== 0,
    );
    const pctValues = affix.statPctMods
      ? Object.values(affix.statPctMods).filter(
          (v): v is number => typeof v === 'number' && Number.isFinite(v) && v !== 0,
        )
      : [];
    if (flatValues.length === 0 && pctValues.length === 0 && affix.bonusStatus === undefined) {
      addError(
        'EMPTY_AFFIX',
        basePath,
        `Affix "${affix.id}" must provide at least one non-zero stat modifier or bonusStatus.`,
      );
    }
  }

  // 6. Validate Encounters & Floor Coverage
  const encounterIdSet = new Set<string>();
  let maxFloor = 0;

  if (dataset.encounters.length === 0) {
    addError('NO_ENCOUNTERS', 'encounters', `Dataset must define at least 1 encounter.`);
  }

  for (const [i, enc] of dataset.encounters.entries()) {
    const basePath = `encounters[${i}]`;
    registerId('encounters', encounterIdSet, enc.id, `${basePath}.id`);

    if (enc.name.trim().length === 0) {
      addError('INVALID_ENCOUNTER_NAME', `${basePath}.name`, `Encounter "${enc.id}" must have a non-empty name.`);
    }
    if (!ENCOUNTER_KIND_SET.has(enc.kind)) {
      addError(
        'INVALID_ENCOUNTER_KIND',
        `${basePath}.kind`,
        `Encounter "${enc.id}" has invalid kind "${String(enc.kind)}".`,
      );
    }
    if (!Number.isInteger(enc.floorMin) || enc.floorMin < 1) {
      addError('INVALID_FLOOR_RANGE', `${basePath}.floorMin`, `Encounter "${enc.id}" floorMin must be integer >= 1.`);
    }
    if (!Number.isInteger(enc.floorMax) || enc.floorMax < enc.floorMin) {
      addError('INVALID_FLOOR_RANGE', `${basePath}.floorMax`, `Encounter "${enc.id}" floorMax must be >= floorMin.`);
    } else if (enc.floorMax > maxFloor) {
      maxFloor = enc.floorMax;
    }
    if (!isPositiveFinite(enc.weight)) {
      addError('INVALID_ENCOUNTER_WEIGHT', `${basePath}.weight`, `Encounter "${enc.id}" weight must be > 0.`);
    }
    if (!isNonNegativeFinite(enc.rewardRelicChoices)) {
      addError(
        'INVALID_REWARD_CHOICES',
        `${basePath}.rewardRelicChoices`,
        `Encounter "${enc.id}" rewardRelicChoices must be >= 0.`,
      );
    }
    if (enc.enemies.length === 0) {
      addError('EMPTY_ENCOUNTER_ENEMIES', `${basePath}.enemies`, `Encounter "${enc.id}" must have >= 1 enemy.`);
    }

    for (const [j, slot] of enc.enemies.entries()) {
      const slotPath = `${basePath}.enemies[${j}]`;
      if (!speciesIdSet.has(slot.speciesId)) {
        addError(
          'BROKEN_ENCOUNTER_SPECIES_REF',
          `${slotPath}.speciesId`,
          `Encounter "${enc.id}" references missing species "${slot.speciesId}".`,
        );
      }
      if (!ROW_SET.has(slot.row)) {
        addError('INVALID_ROW', `${slotPath}.row`, `Invalid encounter slot row "${String(slot.row)}".`);
      }
      if (!isPositiveFinite(slot.levelScale)) {
        addError('INVALID_LEVEL_SCALE', `${slotPath}.levelScale`, `Encounter slot levelScale must be > 0.`);
      }
      if (slot.extraShield !== undefined && !isNonNegativeFinite(slot.extraShield)) {
        addError('INVALID_EXTRA_SHIELD', `${slotPath}.extraShield`, `Encounter slot extraShield must be >= 0.`);
      }
    }
  }

  for (let floor = 1; floor <= maxFloor; floor += 1) {
    const covering = dataset.encounters.filter((e) => e.floorMin <= floor && floor <= e.floorMax);
    const normals = covering.filter((e) => e.kind === 'normal');
    const nonBosses = covering.filter((e) => e.kind !== 'boss');
    const bosses = covering.filter((e) => e.kind === 'boss');

    if (normals.length === 0) {
      addError(
        'FLOOR_MISSING_NORMAL',
        `encounters`,
        `Floor ${floor} must have at least 1 normal encounter.`,
      );
    }
    if (floor % 3 === 0 && bosses.length === 0) {
      addError(
        'FLOOR_MISSING_BOSS',
        `encounters`,
        `Floor ${floor} (divisible by 3) must have at least 1 boss encounter.`,
      );
    }
    for (const enc of nonBosses) {
      if (!enc.allowEvade && nonBosses.length < 2) {
        addError(
          'UNSOLVABLE_NON_BOSS_CHOICE',
          `encounters`,
          `Non-boss encounter "${enc.id}" on floor ${floor} disables evade without >= 2 floor choices.`,
        );
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    summary: {
      speciesCount: dataset.species.length,
      skillCount: dataset.skills.length,
      relicCount: dataset.relics.length,
      affixCount: dataset.affixes.length,
      encounterCount: dataset.encounters.length,
      maxFloor,
      errorCount: errors.length,
      warningCount: warnings.length,
    },
  };
}
