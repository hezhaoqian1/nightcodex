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
  if (
    typeof attacker !== 'string' ||
    typeof defender !== 'string' ||
    !Object.prototype.hasOwnProperty.call(ELEMENT_COUNTER, attacker) ||
    !Object.prototype.hasOwnProperty.call(ELEMENT_COUNTER, defender)
  ) {
    return 1.0;
  }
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
  if (stats === null || typeof stats !== 'object') {
    return Number.NaN;
  }
  const hp = stats.hp;
  const atk = stats.atk;
  const def = stats.def;
  const spd = stats.spd;
  if (
    !Number.isFinite(hp) ||
    !Number.isFinite(atk) ||
    !Number.isFinite(def) ||
    !Number.isFinite(spd)
  ) {
    return Number.NaN;
  }
  return Math.round(hp / 4 + atk * 2 + def * 2 + spd * 1.5);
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
const MAX_VALID_FLOOR = 100;
const MAX_ENCOUNTER_WEIGHT = 1_000_000;
const SKILL_EFFECT_KIND_SET: ReadonlySet<string> = new Set([
  'damage',
  'shield',
  'heal',
  'apply_status',
  'detonate_status',
  'gain_charge',
  'strip_shield',
  'calm_hostility',
]);
const STATUS_TARGET_SET: ReadonlySet<string> = new Set(['self', 'target', 'ally_all', 'enemy_all']);
const DETONATE_FROM_SET: ReadonlySet<string> = new Set(['self', 'target']);
const DETONATE_BONUS_SET: ReadonlySet<string> = new Set(['damage', 'shield', 'weakness']);
const BOND_CONDITION_TYPE_SET: ReadonlySet<string> = new Set([
  'shield_broken',
  'min_weakness',
  'hp_below_pct',
  'element_counter_hit',
]);
const AFFIX_STAT_KEY_SET: ReadonlySet<string> = new Set(['hp', 'atk', 'def', 'spd']);
const RELIC_MODIFIER_ALLOWED_SCOPES: Readonly<
  Partial<Record<RelicModifier['type'], Readonly<{ clan?: true; element?: true; statusId?: true }>>>
> = {
  damage_mult: { clan: true, element: true },
  clan_status_bonus: { clan: true, statusId: true },
  echo_ratio_bonus: { clan: true },
};
const RELIC_INTEGER_MODIFIER_TYPES: ReadonlySet<RelicModifier['type']> = new Set([
  'start_shield',
  'start_charge',
  'hostility_delta',
  'clan_status_bonus',
  'weakness_on_break',
]);

function isRecord<T>(value: T): value is NonNullable<T> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function safeDisplay(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint' ||
    value === null ||
    value === undefined
  ) {
    return String(value);
  }
  if (typeof value === 'symbol') {
    return value.toString();
  }
  try {
    if (typeof value === 'object' && Object.getPrototypeOf(value) === null) {
      return '[Object: null prototype]';
    }
    return String(value);
  } catch {
    try {
      return Object.prototype.toString.call(value);
    } catch {
      return '[Unprintable Object]';
    }
  }
}

function isValidArrayLength(len: unknown): len is number {
  return typeof len === 'number' && Number.isSafeInteger(len) && len >= 0 && len <= 0xffffffff;
}

function isSparseArray(arr: readonly unknown[], knownLen?: number): boolean {
  const len = knownLen ?? arr.length;
  if (!isValidArrayLength(len)) {
    return true;
  }
  if (len === 0) {
    return false;
  }
  const keys = Object.keys(arr);
  if (keys.length < len) {
    return true;
  }
  // ES OrdinaryOwnPropertyKeys orders all integer array indices (< 2^32 - 1) first in ascending numeric
  // order before expando keys. Since keys.length >= len here, this loop is O(populated keys) and also
  // catches sparse arrays padded with expando properties.
  for (let i = 0; i < len; i += 1) {
    if (keys[i] !== String(i)) {
      return true;
    }
  }
  return false;
}

function hasOnlyNonEmptyStrings(
  value: unknown,
  onItem?: (item: string, index: number) => void,
): boolean {
  if (!Array.isArray(value)) {
    return false;
  }
  const len = value.length;
  if (!isValidArrayLength(len) || len === 0 || isSparseArray(value, len)) {
    return false;
  }
  let allValid = true;
  for (let k = 0; k < len; k += 1) {
    const item: unknown = value[k];
    if (typeof item === 'string') {
      onItem?.(item, k);
      if (item.trim().length === 0) {
        allValid = false;
      }
    } else {
      allValid = false;
    }
  }
  return allValid;
}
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
  if (typeof text !== 'string') {
    return null;
  }
  for (const rule of FORBIDDEN_RULES) {
    if (rule.pattern.test(text)) {
      return rule.label;
    }
  }
  return null;
}

const ARRAY_INDEX_KEY_RE = /^(?:0|[1-9]\d*)$/;
const MAX_SCAN_PROTO_DEPTH = 32;
const BUILTIN_PROTOTYPES: ReadonlySet<object> = new Set<object>([
  Object.prototype,
  Array.prototype,
  Function.prototype,
  RegExp.prototype,
  Date.prototype,
  Map.prototype,
  Set.prototype,
  Error.prototype,
]);

const DATASET_COLLECTION_KEYS: ReadonlySet<string> = new Set([
  'skills',
  'species',
  'relics',
  'affixes',
  'encounters',
]);

interface ArrayIndexSnapshot {
  readonly indexOverrides: ReadonlyMap<string, unknown>;
  readonly throwingIndices: ReadonlySet<string>;
}

function scanStringsRecursively(
  rootValue: unknown,
  rootPath: string,
  addError: (code: string, path: string, message: string) => void,
  rootOverrides?: ReadonlyMap<string, unknown>,
  skipMissingOverrideKeys?: ReadonlySet<string>,
  collectionIndexSnapshots?: WeakMap<object, ArrayIndexSnapshot>,
): void {
  const seen = new WeakSet<object>();
  const stack: Array<{ readonly value: unknown; readonly path: string }> = [
    { value: rootValue, path: rootPath },
  ];

  while (stack.length > 0) {
    const current = stack.pop()!;
    const { value, path } = current;
    if (typeof value === 'string') {
      const matchedRule = findForbiddenTerm(value);
      if (matchedRule !== null) {
        addError(
          'FORBIDDEN_TERM',
          path,
          `Originality red line violated (${matchedRule}) at ${path}.`,
        );
      }
      continue;
    }
    if (value !== null && typeof value === 'object') {
      if (seen.has(value)) {
        continue;
      }
      seen.add(value);
      const isArr = Array.isArray(value);
      const isRoot = value === rootValue;
      const arrSnap = collectionIndexSnapshots?.get(value);
      const pushFallbackOverrides = (visitedKeysSet?: ReadonlySet<string>): void => {
        if (isRoot && rootOverrides !== undefined) {
          for (const [overrideKey, overrideVal] of rootOverrides.entries()) {
            if (visitedKeysSet === undefined || !visitedKeysSet.has(overrideKey)) {
              const nextPath = path.length > 0 ? `${path}.${overrideKey}` : overrideKey;
              stack.push({ value: overrideVal, path: nextPath });
            }
          }
        }
        if (arrSnap !== undefined) {
          for (const [idxKey, idxVal] of arrSnap.indexOverrides.entries()) {
            if (visitedKeysSet === undefined || !visitedKeysSet.has(idxKey)) {
              stack.push({ value: idxVal, path: `${path}[${idxKey}]` });
            }
          }
        }
      };
      let ownKeys: string[];
      try {
        // Use Object.getOwnPropertyNames to cover non-enumerable own keys while staying O(populated keys) on sparse arrays.
        ownKeys = Object.getOwnPropertyNames(value);
      } catch {
        addError(
          'INVALID_ENTRY',
          path,
          isArr ? `Failed to enumerate array keys at ${path}.` : `Failed to enumerate object keys at ${path}.`,
        );
        pushFallbackOverrides();
        continue;
      }
      let nextProto: object | null;
      try {
        nextProto = Object.getPrototypeOf(value) as object | null;
      } catch {
        addError('INVALID_ENTRY', path, `Failed to inspect prototype chain at ${path}.`);
        pushFallbackOverrides();
        continue;
      }
      let keys: readonly string[];
      if (nextProto === null || BUILTIN_PROTOTYPES.has(nextProto)) {
        // Hot fast-path for standard plain objects/arrays: zero Set/array wrapper allocations.
        keys = ownKeys;
      } else {
        const mergedKeys: string[] = [];
        const visitedKeys = new Set<string>();
        for (let idx = 0; idx < ownKeys.length; idx += 1) {
          const key = ownKeys[idx]!;
          if (isArr && key === 'length') {
            continue;
          }
          if (!visitedKeys.has(key)) {
            visitedKeys.add(key);
            mergedKeys.push(key);
          }
        }
        const visitedProtos = new Set<object>([value]);
        let proto: object | null = nextProto;
        let protoDepth = 0;
        let enumerationFailed = false;
        while (
          proto !== null &&
          !BUILTIN_PROTOTYPES.has(proto) &&
          !visitedProtos.has(proto) &&
          protoDepth < MAX_SCAN_PROTO_DEPTH
        ) {
          visitedProtos.add(proto);
          protoDepth += 1;
          let protoKeys: string[];
          try {
            protoKeys = Object.getOwnPropertyNames(proto);
          } catch {
            addError(
              'INVALID_ENTRY',
              path,
              isArr ? `Failed to enumerate array keys at ${path}.` : `Failed to enumerate object keys at ${path}.`,
            );
            enumerationFailed = true;
            break;
          }
          for (let idx = 0; idx < protoKeys.length; idx += 1) {
            const key = protoKeys[idx]!;
            if (!visitedKeys.has(key)) {
              visitedKeys.add(key);
              mergedKeys.push(key);
            }
          }
          try {
            proto = Object.getPrototypeOf(proto) as object | null;
          } catch {
            addError('INVALID_ENTRY', path, `Failed to inspect prototype chain at ${path}.`);
            enumerationFailed = true;
            break;
          }
        }
        if (enumerationFailed) {
          pushFallbackOverrides();
          continue;
        }
        keys = mergedKeys;
      }
      const needTrackVisited = (isRoot && rootOverrides !== undefined) || arrSnap !== undefined;
      const visitedHere = needTrackVisited ? new Set<string>() : undefined;
      for (let k = keys.length - 1; k >= 0; k -= 1) {
        const key = keys[k]!;
        if (isArr && key === 'length') {
          continue;
        }
        visitedHere?.add(key);
        const nextPath =
          isArr && ARRAY_INDEX_KEY_RE.test(key)
            ? `${path}[${key}]`
            : path.length > 0
              ? `${path}.${key}`
              : key;
        let entry: unknown;
        if (isRoot && rootOverrides !== undefined && rootOverrides.has(key)) {
          entry = rootOverrides.get(key);
        } else if (isRoot && skipMissingOverrideKeys !== undefined && skipMissingOverrideKeys.has(key)) {
          continue;
        } else if (arrSnap !== undefined && arrSnap.indexOverrides.has(key)) {
          entry = arrSnap.indexOverrides.get(key);
        } else if (arrSnap !== undefined && arrSnap.throwingIndices.has(key)) {
          continue;
        } else {
          try {
            entry = Reflect.get(value, key);
          } catch {
            addError('INVALID_ENTRY', nextPath, `Failed to read property at ${nextPath}.`);
            continue;
          }
        }
        stack.push({ value: entry, path: nextPath });
      }
      if (needTrackVisited) {
        pushFallbackOverrides(visitedHere);
      }
    }
  }
}

const MAX_SKILL_POWER = 10_000;
const MAX_SKILL_HITS = 20;
const MAX_LEVEL_SCALE = 100;
const MAX_RELIC_MODIFIER_ABS = 10_000;
const MAX_AFFIX_STAT_MOD_ABS = 10_000;
const MAX_AFFIX_STAT_PCT_ABS = 100;
const MAX_REWARD_RELIC_CHOICES = 20;

const UNSUPPORTED_RELIC_DRAWBACK_TYPES: ReadonlySet<string> = new Set([
  'clan_status_bonus',
  'start_shield',
  'start_charge',
  'weakness_on_break',
]);

function isPositiveFinite(n: number): boolean {
  return typeof n === 'number' && Number.isFinite(n) && n > 0;
}

function isPositiveInteger(n: number): boolean {
  return Number.isSafeInteger(n) && n > 0;
}

function validateRelicModifier(
  mod: RelicModifier,
  role: 'benefit' | 'drawback',
  path: string,
  addError: (code: string, path: string, message: string) => void,
  checkForbiddenStr?: (value: unknown, path: string) => void,
): void {
  if (!isRecord(mod)) {
    addError('INVALID_ENTRY', `${path}.${role}`, `Relic ${role} must be a non-null object.`);
    return;
  }
  const modValue = mod.value;
  const modType = mod.type;
  const modClan = mod.clan;
  const modElement = mod.element;
  const modStatusId = mod.statusId;
  checkForbiddenStr?.(modType, `${path}.${role}.type`);
  checkForbiddenStr?.(modClan, `${path}.${role}.clan`);
  checkForbiddenStr?.(modElement, `${path}.${role}.element`);
  checkForbiddenStr?.(modStatusId, `${path}.${role}.statusId`);

  if (!Number.isFinite(modValue) || modValue === 0) {
    addError(
      role === 'benefit' ? 'ZERO_RELIC_BENEFIT' : 'ZERO_RELIC_DRAWBACK',
      `${path}.${role}.value`,
      `Relic ${role} value must be a non-zero finite number (got ${safeDisplay(modValue)}).`,
    );
    return;
  }

  const direction =
    typeof modType === 'string' && Object.prototype.hasOwnProperty.call(RELIC_MODIFIER_DIRECTION, modType)
      ? RELIC_MODIFIER_DIRECTION[modType]
      : undefined;
  if (direction === undefined) {
    addError(
      'INVALID_RELIC_MODIFIER_TYPE',
      `${path}.${role}.type`,
      `Unknown relic modifier type "${safeDisplay(modType)}".`,
    );
    return;
  }

  if (RELIC_INTEGER_MODIFIER_TYPES.has(modType) && !Number.isSafeInteger(modValue)) {
    addError(
      'INVALID_RELIC_MODIFIER_VALUE',
      `${path}.${role}.value`,
      `Relic ${role} "${modType}" value must be a safe integer (got ${safeDisplay(modValue)}).`,
    );
  } else if (Math.abs(modValue) > MAX_RELIC_MODIFIER_ABS) {
    addError(
      'INVALID_RELIC_MODIFIER_VALUE',
      `${path}.${role}.value`,
      `Relic ${role} "${modType}" magnitude must be <= ${String(MAX_RELIC_MODIFIER_ABS)} (got ${safeDisplay(modValue)}).`,
    );
  }

  const isMult = direction === 'mult_higher_better' || direction === 'mult_lower_better';
  if (isMult && (modValue <= 0 || modValue === 1)) {
    addError(
      role === 'benefit' ? 'NOOP_RELIC_BENEFIT' : 'NOOP_RELIC_DRAWBACK',
      `${path}.${role}.value`,
      `Multiplier modifier "${modType}" must be > 0 and !== 1 (got ${safeDisplay(modValue)}).`,
    );
    return;
  }

  let validDirection = false;
  switch (direction) {
    case 'mult_higher_better':
      validDirection = role === 'benefit' ? modValue > 1 : modValue > 0 && modValue < 1;
      break;
    case 'mult_lower_better':
      validDirection = role === 'benefit' ? modValue > 0 && modValue < 1 : modValue > 1;
      break;
    case 'add_higher_better':
      validDirection = role === 'benefit' ? modValue > 0 : modValue < 0;
      break;
    case 'add_lower_better':
      validDirection = role === 'benefit' ? modValue < 0 : modValue > 0;
      break;
  }

  if (!validDirection) {
    addError(
      role === 'benefit' ? 'WRONG_RELIC_BENEFIT_DIRECTION' : 'WRONG_RELIC_DRAWBACK_DIRECTION',
      `${path}.${role}.value`,
      `Relic ${role} "${modType}" has inverted direction value ${safeDisplay(modValue)} (${role} must not act as its opposite).`,
    );
  }

  if (modClan !== undefined && !CLAN_SET.has(modClan)) {
    addError('INVALID_CLAN', `${path}.${role}.clan`, `Invalid clan "${safeDisplay(modClan)}".`);
  }
  if (modElement !== undefined && !ELEMENT_SET.has(modElement)) {
    addError('INVALID_ELEMENT', `${path}.${role}.element`, `Invalid element "${safeDisplay(modElement)}".`);
  }
  if (modStatusId !== undefined && !STATUS_SET.has(modStatusId)) {
    addError('INVALID_STATUS', `${path}.${role}.statusId`, `Invalid statusId "${safeDisplay(modStatusId)}".`);
  }
  if (modType === 'clan_status_bonus' && role === 'benefit' && modStatusId === undefined) {
    addError(
      'MISSING_RELIC_STATUS_ID',
      `${path}.${role}.statusId`,
      `Relic benefit "clan_status_bonus" requires an explicit statusId to prevent sim/content-pack wildcard divergence.`,
    );
  }
  if (role === 'drawback' && UNSUPPORTED_RELIC_DRAWBACK_TYPES.has(modType)) {
    addError(
      'UNSUPPORTED_RELIC_DRAWBACK',
      `${path}.${role}`,
      `Relic drawback "${modType}" is disallowed because sim.ts and content-pack.ts diverge semantically.`,
    );
  }
  const allowedScopes =
    typeof modType === 'string' && Object.prototype.hasOwnProperty.call(RELIC_MODIFIER_ALLOWED_SCOPES, modType)
      ? RELIC_MODIFIER_ALLOWED_SCOPES[modType]
      : undefined;
  const statusIdAllowed =
    allowedScopes?.statusId === true && !(modType === 'clan_status_bonus' && (role === 'drawback' || modValue < 0));
  if (
    (modClan !== undefined && allowedScopes?.clan !== true) ||
    (modElement !== undefined && allowedScopes?.element !== true) ||
    (modStatusId !== undefined && !statusIdAllowed)
  ) {
    addError(
      'UNSUPPORTED_RELIC_SCOPE',
      `${path}.${role}`,
      `Relic modifier "${modType}" does not support the provided clan/element/statusId scope filter.`,
    );
  }
}

const THROWING_SLOT_SENTINEL = Symbol('THROWING_SLOT');

export function validateDataset(dataset: CodexDataset): ValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  const forbiddenPaths = new Set<string>();
  const addError = (code: string, path: string, message: string): void => {
    if (code === 'FORBIDDEN_TERM') {
      if (forbiddenPaths.has(path)) {
        return;
      }
      forbiddenPaths.add(path);
    }
    errors.push({ code, severity: 'error', path, message });
  };
  const checkForbiddenStr = (value: unknown, path: string): void => {
    if (typeof value === 'string') {
      const matchedRule = findForbiddenTerm(value);
      if (matchedRule !== null) {
        addError(
          'FORBIDDEN_TERM',
          path,
          `Originality red line violated (${matchedRule}) at ${path}.`,
        );
      }
    }
  };
  const addWarning = (code: string, path: string, message: string): void => {
    warnings.push({ code, severity: 'warning', path, message });
  };

  if (!isRecord(dataset)) {
    scanStringsRecursively(dataset, '', addError);
    addError('INVALID_ENTRY', '', 'Dataset must be a non-null object.');
    return {
      ok: false,
      errors,
      warnings,
      summary: {
        speciesCount: 0,
        skillCount: 0,
        relicCount: 0,
        affixCount: 0,
        encounterCount: 0,
        maxFloor: 0,
        errorCount: errors.length,
        warningCount: warnings.length,
      },
    };
  }

  const snapshottedCollections = new Map<string, unknown>();
  const collectionIndexSnapshots = new WeakMap<object, ArrayIndexSnapshot>();
  const readCollection = <T>(name: keyof CodexDataset): readonly T[] => {
    try {
      const value: unknown = dataset[name];
      if (!Array.isArray(value)) {
        snapshottedCollections.set(String(name), value);
        addError('INVALID_ENTRY', String(name), `Dataset.${String(name)} must be an array.`);
        return [];
      }
      const len = value.length;
      if (!isValidArrayLength(len) || isSparseArray(value, len)) {
        snapshottedCollections.set(String(name), value);
        addError('INVALID_ENTRY', String(name), `Sparse array is not allowed at ${String(name)}.`);
        return [];
      }
      const snap: T[] = [];
      const indexOverrides = new Map<string, unknown>();
      const throwingIndices = new Set<string>();
      for (let idx = 0; idx < len; idx += 1) {
        try {
          const item = value[idx] as T;
          snap.push(item);
          indexOverrides.set(String(idx), item);
        } catch {
          snap.push(THROWING_SLOT_SENTINEL as unknown as T);
          throwingIndices.add(String(idx));
          addError('INVALID_ENTRY', `${String(name)}[${String(idx)}]`, `Reading ${String(name)}[${String(idx)}] threw an error.`);
        }
      }
      // Keep original array object in rootOverrides so non-index expando/prototype keys are still scanned,
      // while per-index snapshot overrides guarantee 0..len-1 elements are never re-read or index-shifted.
      snapshottedCollections.set(String(name), value);
      if (!collectionIndexSnapshots.has(value)) {
        collectionIndexSnapshots.set(value, { indexOverrides, throwingIndices });
      }
      return snap;
    } catch {
      addError('INVALID_ENTRY', String(name), `Reading dataset.${String(name)} threw an error.`);
      return [];
    }
  };
  const skills = readCollection<CodexDataset['skills'][number]>('skills');
  const species = readCollection<CodexDataset['species'][number]>('species');
  const relics = readCollection<CodexDataset['relics'][number]>('relics');
  const affixes = readCollection<CodexDataset['affixes'][number]>('affixes');
  const encounters = readCollection<CodexDataset['encounters'][number]>('encounters');

  // 1. Originality red line scan over every string in the dataset using the exact snapshotted
  // top-level collections (never re-reading dataset.{skills,species,relics,affixes,encounters} a 2nd time).
  scanStringsRecursively(
    dataset,
    '',
    addError,
    snapshottedCollections,
    DATASET_COLLECTION_KEYS,
    collectionIndexSnapshots,
  );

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
  const skillMap = new Map<string, { readonly trigger: unknown; readonly costType: unknown }>();
  const skillMetaByIndex: (readonly [string, string] | undefined)[] = new Array(skills.length);

  for (let i = 0; i < skills.length; i += 1) {
    const basePath = `skills[${i}]`;
    try {
    const skill = skills[i];
    if ((skill as unknown) === THROWING_SLOT_SENTINEL) {
      continue;
    }
    if (!isRecord(skill)) {
      addError('INVALID_ENTRY', basePath, `Skill entry at ${basePath} must be a non-null object.`);
      continue;
    }
    const skillId = skill.id;
    const skillIdLabel = safeDisplay(skillId);
    const skillName = skill.name;
    const skillTrigger = skill.trigger;
    const skillCost = skill.cost;
    const skillCostType = isRecord(skillCost) ? skillCost.type : undefined;
    checkForbiddenStr(skillId, `${basePath}.id`);
    checkForbiddenStr(skillName, `${basePath}.name`);
    checkForbiddenStr(skillTrigger, `${basePath}.trigger`);
    checkForbiddenStr(skillCostType, `${basePath}.cost.type`);
    registerId('skills', skillIdSet, skillId, `${basePath}.id`);
    if (typeof skillId === 'string') {
      skillMetaByIndex[i] = [skillId, safeDisplay(skillName)];
      if (skillId.trim().length > 0 && !skillMap.has(skillId)) {
        skillMap.set(skillId, { trigger: skillTrigger, costType: skillCostType });
      }
    }

    if (typeof skillName !== 'string' || !SKILL_NAME_RE.test(skillName)) {
      addError(
        'INVALID_SKILL_NAME',
        `${basePath}.name`,
        `Skill name "${safeDisplay(skillName)}" must be 2-4 Chinese characters.`,
      );
    }
    if (typeof skillName === 'string') {
      if (skillNameSet.has(skillName)) {
        addError('DUPLICATE_NAME', `${basePath}.name`, `Duplicate skill name "${skillName}".`);
      } else {
        skillNameSet.add(skillName);
      }
    }

    const skillClan = skill.clan;
    checkForbiddenStr(skillClan, `${basePath}.clan`);
    if (skillClan !== 'universal' && !CLAN_SET.has(skillClan)) {
      addError('INVALID_CLAN', `${basePath}.clan`, `Invalid skill clan "${safeDisplay(skillClan)}".`);
    }
    const skillElement = skill.element;
    checkForbiddenStr(skillElement, `${basePath}.element`);
    if (!ELEMENT_SET.has(skillElement)) {
      addError('INVALID_ELEMENT', `${basePath}.element`, `Invalid skill element "${safeDisplay(skillElement)}".`);
    }
    if (!TRIGGER_SET.has(skillTrigger)) {
      addError('INVALID_TRIGGER', `${basePath}.trigger`, `Invalid skill trigger "${safeDisplay(skillTrigger)}".`);
    }
    const skillTarget = skill.target;
    checkForbiddenStr(skillTarget, `${basePath}.target`);
    if (!TARGET_SET.has(skillTarget)) {
      addError('INVALID_TARGET', `${basePath}.target`, `Invalid skill target "${safeDisplay(skillTarget)}".`);
    }
    const skillDesc = skill.description;
    checkForbiddenStr(skillDesc, `${basePath}.description`);
    if (typeof skillDesc !== 'string' || skillDesc.trim().length === 0) {
      addError('MISSING_SKILL_DESCRIPTION', `${basePath}.description`, `Skill "${skillIdLabel}" must have a description.`);
    }
    const skillTags = skill.tags;
    if (!hasOnlyNonEmptyStrings(skillTags, (item, idx) => checkForbiddenStr(item, `${basePath}.tags[${idx}]`))) {
      addError('MISSING_SKILL_TAGS', `${basePath}.tags`, `Skill "${skillIdLabel}" must have >= 1 non-empty tags.`);
    }
    const skillChargeGain = skill.chargeGain;
    if (
      skillChargeGain !== undefined &&
      (!Number.isSafeInteger(skillChargeGain) || skillChargeGain < 0 || skillChargeGain > MAX_SKILL_HITS)
    ) {
      addError(
        'INVALID_CHARGE_GAIN',
        `${basePath}.chargeGain`,
        `Skill "${skillIdLabel}" chargeGain must be an integer in [0, ${String(MAX_SKILL_HITS)}], got ${safeDisplay(skillChargeGain)}.`,
      );
    }

    // Validate skill cost
    if (!isRecord(skillCost)) {
      addError('INVALID_SKILL_COST_TYPE', `${basePath}.cost`, `Skill "${skillIdLabel}" cost must be a non-null object.`);
    } else {
      switch (skillCostType) {
        case 'none':
          break;
        case 'hp_pct': {
          const hpCostVal = (skillCost as { value?: unknown }).value;
          if (!Number.isFinite(hpCostVal) || (hpCostVal as number) <= 0 || (hpCostVal as number) > 0.4) {
            addError(
              'INVALID_HP_PCT_COST',
              `${basePath}.cost.value`,
              `Skill "${skillIdLabel}" hp_pct cost must be in (0, 0.4], got ${safeDisplay(hpCostVal)}.`,
            );
          }
          break;
        }
        case 'charge': {
          const chargeVal = (skillCost as { value?: unknown }).value;
          if (!Number.isSafeInteger(chargeVal) || (chargeVal as number) < 1 || (chargeVal as number) > MAX_SKILL_HITS) {
            addError(
              'INVALID_CHARGE_COST',
              `${basePath}.cost.value`,
              `Skill "${skillIdLabel}" charge cost must be an integer in [1, ${String(MAX_SKILL_HITS)}], got ${safeDisplay(chargeVal)}.`,
            );
          }
          break;
        }
        case 'cooldown': {
          const cdVal = (skillCost as { value?: unknown }).value;
          if (!Number.isSafeInteger(cdVal) || (cdVal as number) < 1 || (cdVal as number) > MAX_SKILL_HITS) {
            addError(
              'INVALID_COOLDOWN_COST',
              `${basePath}.cost.value`,
              `Skill "${skillIdLabel}" cooldown cost must be an integer in [1, ${String(MAX_SKILL_HITS)}], got ${safeDisplay(cdVal)}.`,
            );
          }
          break;
        }
        case 'stacks': {
          const stStatusId = (skillCost as { statusId?: unknown }).statusId;
          const stVal = (skillCost as { value?: unknown }).value;
          const stFrom = (skillCost as { from?: unknown }).from;
          checkForbiddenStr(stStatusId, `${basePath}.cost.statusId`);
          checkForbiddenStr(stFrom, `${basePath}.cost.from`);
          if (!STATUS_SET.has(stStatusId as never)) {
            addError(
              'INVALID_STACKS_COST',
              `${basePath}.cost.statusId`,
              `Skill "${skillIdLabel}" stacks cost has invalid statusId "${safeDisplay(stStatusId)}".`,
            );
          }
          if (!Number.isSafeInteger(stVal) || (stVal as number) < 1 || (stVal as number) > MAX_SKILL_HITS) {
            addError(
              'INVALID_STACKS_COST',
              `${basePath}.cost.value`,
              `Skill "${skillIdLabel}" stacks cost must be an integer in [1, ${String(MAX_SKILL_HITS)}], got ${safeDisplay(stVal)}.`,
            );
          }
          if (!DETONATE_FROM_SET.has(stFrom as string)) {
            addError(
              'INVALID_STACKS_COST',
              `${basePath}.cost.from`,
              `Skill "${skillIdLabel}" stacks cost has invalid from "${safeDisplay(stFrom)}".`,
            );
          }
          break;
        }
        default:
          addError(
            'INVALID_SKILL_COST_TYPE',
            `${basePath}.cost.type`,
            `Skill "${skillIdLabel}" has unknown cost type "${safeDisplay(skillCostType)}".`,
          );
          break;
      }
    }

    const skillEffectsRaw = skill.effects;
    const skillEffectsArr = Array.isArray(skillEffectsRaw) ? skillEffectsRaw : null;
    const skillEffectsLen = skillEffectsArr !== null ? skillEffectsArr.length : -1;
    if (skillEffectsArr === null || (isValidArrayLength(skillEffectsLen) && skillEffectsLen === 0)) {
      addError('EMPTY_SKILL_EFFECTS', `${basePath}.effects`, `Skill "${skillIdLabel}" must define at least 1 effect.`);
      continue;
    }
    if (!isValidArrayLength(skillEffectsLen) || isSparseArray(skillEffectsArr, skillEffectsLen)) {
      addError('INVALID_ENTRY', `${basePath}.effects`, `Sparse array is not allowed at ${basePath}.effects.`);
      continue;
    }
    const skillEffects: (typeof skill.effects)[number][] = [];
    for (let j = 0; j < skillEffectsLen; j += 1) {
      skillEffects.push(skillEffectsArr[j]!);
    }

    for (let j = 0; j < skillEffects.length; j += 1) {
      const eff = skillEffects[j];
      const effPath = `${basePath}.effects[${j}]`;
      if (!isRecord(eff)) {
        addError('INVALID_ENTRY', effPath, `Skill effect at ${effPath} must be a non-null object.`);
        continue;
      }
      const effKind = eff.kind;
      checkForbiddenStr(effKind, `${effPath}.kind`);
      if (!SKILL_EFFECT_KIND_SET.has(effKind)) {
        addError('INVALID_EFFECT_KIND', `${effPath}.kind`, `Unknown skill effect kind "${safeDisplay(effKind)}".`);
        continue;
      }
      const effPower = eff.power;
      if (
        (effKind === 'damage' || effKind === 'shield' || effKind === 'heal' || effKind === 'strip_shield') &&
        effPower === undefined
      ) {
        addError(
          'MISSING_EFFECT_POWER',
          `${effPath}.power`,
          `Effect "${effKind}" requires positive integer power.`,
        );
      }
      if (
        effPower !== undefined &&
        (!Number.isSafeInteger(effPower) || effPower < 1 || effPower > MAX_SKILL_POWER)
      ) {
        addError(
          'INVALID_EFFECT_POWER',
          `${effPath}.power`,
          `Effect power must be an integer in [1, ${String(MAX_SKILL_POWER)}], got ${safeDisplay(effPower)}.`,
        );
      }
      const effHits = eff.hits;
      if (
        effHits !== undefined &&
        (!Number.isSafeInteger(effHits) || effHits < 1 || effHits > MAX_SKILL_HITS)
      ) {
        addError(
          'INVALID_EFFECT_HITS',
          `${effPath}.hits`,
          `Effect hits must be an integer in [1, ${String(MAX_SKILL_HITS)}], got ${safeDisplay(effHits)}.`,
        );
      }
      const effPierceShield = eff.pierceShield;
      if (effPierceShield !== undefined && typeof effPierceShield !== 'boolean') {
        addError(
          'INVALID_PIERCE_SHIELD',
          `${effPath}.pierceShield`,
          `Effect pierceShield must be a boolean when provided, got ${safeDisplay(effPierceShield)}.`,
        );
      }
      const effEchoRatio = eff.echoRatio;
      if (
        effEchoRatio !== undefined &&
        (!Number.isFinite(effEchoRatio) || effEchoRatio <= 0 || effEchoRatio > 1)
      ) {
        addError(
          'INVALID_ECHO_RATIO',
          `${effPath}.echoRatio`,
          `Effect echoRatio must be in (0, 1], got ${safeDisplay(effEchoRatio)}.`,
        );
      }
      if (effKind === 'calm_hostility') {
        const effHostilityDelta = eff.hostilityDelta;
        if (
          effHostilityDelta === undefined ||
          !Number.isSafeInteger(effHostilityDelta) ||
          effHostilityDelta >= 0 ||
          effHostilityDelta < -MAX_SKILL_POWER
        ) {
          addError(
            'INVALID_HOSTILITY_DELTA',
            `${effPath}.hostilityDelta`,
            `calm_hostility effect requires integer hostilityDelta in [${String(-MAX_SKILL_POWER)}, -1], got ${safeDisplay(effHostilityDelta)}.`,
          );
        }
      }
      if (effKind === 'gain_charge') {
        const effChargeGain = eff.chargeGain;
        if (
          effChargeGain === undefined ||
          !Number.isSafeInteger(effChargeGain) ||
          effChargeGain < 1 ||
          effChargeGain > MAX_SKILL_HITS
        ) {
          addError(
            'INVALID_CHARGE_GAIN',
            `${effPath}.chargeGain`,
            `gain_charge effect requires integer chargeGain in [1, ${String(MAX_SKILL_HITS)}], got ${safeDisplay(effChargeGain)}.`,
          );
        }
      }
      if (effKind === 'apply_status') {
        const effStatus = eff.status;
        if (!isRecord(effStatus)) {
          addError('MISSING_STATUS_PAYLOAD', effPath, `apply_status effect requires status payload.`);
        } else {
          const stStatusId = effStatus.statusId;
          const stStacks = effStatus.stacks;
          const stTarget = effStatus.target;
          checkForbiddenStr(stStatusId, `${effPath}.status.statusId`);
          checkForbiddenStr(stTarget, `${effPath}.status.target`);
          if (!STATUS_SET.has(stStatusId)) {
            addError('INVALID_STATUS', `${effPath}.status.statusId`, `Invalid status "${safeDisplay(stStatusId)}".`);
          }
          if (
            !Number.isSafeInteger(stStacks) ||
            stStacks < 1 ||
            stStacks > MAX_SKILL_HITS
          ) {
            addError(
              'INVALID_STATUS_STACKS',
              `${effPath}.status.stacks`,
              `Status stacks must be an integer in [1, ${String(MAX_SKILL_HITS)}].`,
            );
          }
          if (!STATUS_TARGET_SET.has(stTarget)) {
            addError('INVALID_STATUS_TARGET', `${effPath}.status.target`, `Invalid status target "${safeDisplay(stTarget)}".`);
          }
        }
      }
      if (effKind === 'detonate_status') {
        const effDetonate = eff.detonate;
        if (!isRecord(effDetonate)) {
          addError('MISSING_DETONATE_PAYLOAD', effPath, `detonate_status effect requires detonate payload.`);
        } else {
          const detStatusId = effDetonate.statusId;
          const detPowerPerStack = effDetonate.powerPerStack;
          const detFrom = effDetonate.from;
          const detConsumeAll = effDetonate.consumeAll;
          const detBonusEffect = effDetonate.bonusEffect;
          checkForbiddenStr(detStatusId, `${effPath}.detonate.statusId`);
          checkForbiddenStr(detFrom, `${effPath}.detonate.from`);
          checkForbiddenStr(detBonusEffect, `${effPath}.detonate.bonusEffect`);
          if (!STATUS_SET.has(detStatusId)) {
            addError(
              'INVALID_STATUS',
              `${effPath}.detonate.statusId`,
              `Invalid detonate status "${safeDisplay(detStatusId)}".`,
            );
          }
          if (
            !Number.isSafeInteger(detPowerPerStack) ||
            detPowerPerStack < 1 ||
            detPowerPerStack > MAX_SKILL_POWER
          ) {
            addError(
              'INVALID_DETONATE_POWER',
              `${effPath}.detonate.powerPerStack`,
              `Detonate powerPerStack must be an integer in [1, ${String(MAX_SKILL_POWER)}], got ${safeDisplay(detPowerPerStack)}.`,
            );
          }
          if (
            !DETONATE_FROM_SET.has(detFrom) ||
            typeof detConsumeAll !== 'boolean' ||
            (detBonusEffect !== undefined && !DETONATE_BONUS_SET.has(detBonusEffect))
          ) {
            addError(
              'INVALID_DETONATE_PAYLOAD',
              `${effPath}.detonate`,
              `Detonate payload has invalid from/consumeAll/bonusEffect.`,
            );
          }
        }
      }
    }
    } catch {
      addError('INVALID_ENTRY', basePath, `Skill entry at ${basePath} threw while reading properties.`);
    }
  }

  // 3. Validate Species
  const speciesIdSet = new Set<string>();
  const speciesNameSet = new Set<string>();
  const referencedSkillIds = new Set<string>();

  const speciesRarityById = new Map<string, Rarity | undefined>();

  for (let i = 0; i < species.length; i += 1) {
    const basePath = `species[${i}]`;
    try {
    const sp = species[i];
    if ((sp as unknown) === THROWING_SLOT_SENTINEL) {
      continue;
    }
    if (!isRecord(sp)) {
      addError('INVALID_ENTRY', basePath, `Species entry at ${basePath} must be a non-null object.`);
      continue;
    }
    const spId = sp.id;
    const spIdLabel = safeDisplay(spId);
    const spRarity = sp.rarity;
    checkForbiddenStr(spId, `${basePath}.id`);
    checkForbiddenStr(spRarity, `${basePath}.rarity`);
    registerId('species', speciesIdSet, spId, `${basePath}.id`);
    // Strictly first-wins parity with content-pack.ts: lock first occurrence even if its rarity is invalid
    if (
      typeof spId === 'string' &&
      spId.trim().length > 0 &&
      !speciesRarityById.has(spId)
    ) {
      speciesRarityById.set(spId, RARITY_SET.has(spRarity) ? spRarity : undefined);
    }

    const spName = sp.name;
    checkForbiddenStr(spName, `${basePath}.name`);
    if (typeof spName !== 'string' || !SPECIES_NAME_RE.test(spName)) {
      addError(
        'INVALID_SPECIES_NAME',
        `${basePath}.name`,
        `Species name "${safeDisplay(spName)}" must be 3-5 Chinese characters.`,
      );
    }
    if (typeof spName === 'string') {
      if (speciesNameSet.has(spName)) {
        addError('DUPLICATE_NAME', `${basePath}.name`, `Duplicate species name "${spName}".`);
      } else {
        speciesNameSet.add(spName);
      }
    }

    const spClan = sp.clan;
    checkForbiddenStr(spClan, `${basePath}.clan`);
    if (!CLAN_SET.has(spClan)) {
      addError('INVALID_CLAN', `${basePath}.clan`, `Invalid species clan "${safeDisplay(spClan)}".`);
    } else {
      const expectedSuffix = CLAN_SUFFIX[spClan];
      if (typeof spName === 'string' && !spName.endsWith(expectedSuffix)) {
        addError(
          'INVALID_CLAN_SUFFIX',
          `${basePath}.name`,
          `Species "${spName}" (clan "${spClan}") must end with "${expectedSuffix}".`,
        );
      }
    }

    const spElement = sp.element;
    checkForbiddenStr(spElement, `${basePath}.element`);
    if (!ELEMENT_SET.has(spElement) || ELEMENT_WEAKNESS[spElement] === undefined) {
      addError('INVALID_ELEMENT', `${basePath}.element`, `Invalid species element "${safeDisplay(spElement)}".`);
    }
    if (!RARITY_SET.has(spRarity)) {
      addError('INVALID_RARITY', `${basePath}.rarity`, `Invalid species rarity "${safeDisplay(spRarity)}".`);
    }
    const spRole = sp.role;
    checkForbiddenStr(spRole, `${basePath}.role`);
    if (!ROLE_SET.has(spRole)) {
      addError('INVALID_ROLE', `${basePath}.role`, `Invalid species role "${safeDisplay(spRole)}".`);
    }
    const spPreferredRow = sp.preferredRow;
    checkForbiddenStr(spPreferredRow, `${basePath}.preferredRow`);
    if (!ROW_SET.has(spPreferredRow)) {
      addError('INVALID_ROW', `${basePath}.preferredRow`, `Invalid preferredRow "${safeDisplay(spPreferredRow)}".`);
    }

    const spWeaknessNote = sp.weaknessNote;
    checkForbiddenStr(spWeaknessNote, `${basePath}.weaknessNote`);
    if (typeof spWeaknessNote !== 'string' || spWeaknessNote.trim().length === 0) {
      addError('MISSING_WEAKNESS_NOTE', `${basePath}.weaknessNote`, `Species "${spIdLabel}" must declare weaknessNote.`);
    }
    const spWeaknessTags = sp.weaknessTags;
    if (!hasOnlyNonEmptyStrings(spWeaknessTags, (item, idx) => checkForbiddenStr(item, `${basePath}.weaknessTags[${idx}]`))) {
      addError('MISSING_WEAKNESS_TAGS', `${basePath}.weaknessTags`, `Species "${spIdLabel}" must have >= 1 non-empty weaknessTags.`);
    }
    const spLore = sp.lore;
    checkForbiddenStr(spLore, `${basePath}.lore`);
    if (typeof spLore !== 'string' || spLore.trim().length === 0) {
      addError('MISSING_LORE', `${basePath}.lore`, `Species "${spIdLabel}" must have lore text.`);
    }
    const spPlaystyleTip = sp.playstyleTip;
    checkForbiddenStr(spPlaystyleTip, `${basePath}.playstyleTip`);
    if (spPlaystyleTip !== undefined && (typeof spPlaystyleTip !== 'string' || spPlaystyleTip.trim().length === 0)) {
      addError(
        'EMPTY_PLAYSTYLE_TIP',
        `${basePath}.playstyleTip`,
        `Species "${spIdLabel}" playstyleTip must be non-empty when provided.`,
      );
    }

    const spBaseBondRate = sp.baseBondRate;
    if (!Number.isFinite(spBaseBondRate) || spBaseBondRate < 0.15 || spBaseBondRate > 0.55) {
      addError(
        'INVALID_BOND_RATE',
        `${basePath}.baseBondRate`,
        `Species "${spIdLabel}" baseBondRate must be in [0.15, 0.55], got ${safeDisplay(spBaseBondRate)}.`,
      );
    }
    const spBaseHostility = sp.baseHostility;
    if (!Number.isInteger(spBaseHostility) || spBaseHostility < 10 || spBaseHostility > 60) {
      addError(
        'INVALID_HOSTILITY',
        `${basePath}.baseHostility`,
        `Species "${spIdLabel}" baseHostility must be an integer in [10, 60], got ${safeDisplay(spBaseHostility)}.`,
      );
    }

    const spStats = sp.stats;
    if (!isRecord(spStats)) {
      addError('INVALID_STATS', `${basePath}.stats`, `Species "${spIdLabel}" stats must be a non-null object.`);
    } else {
      const { hp, atk, def, spd } = spStats;
      if (
        !isPositiveInteger(hp) ||
        !isPositiveInteger(atk) ||
        !isPositiveInteger(def) ||
        !isPositiveInteger(spd)
      ) {
        addError('INVALID_STATS', `${basePath}.stats`, `Species "${spIdLabel}" stats must all be positive integers.`);
      } else {
        if (RARITY_SET.has(spRarity)) {
          const budget = computeStatBudget({ hp, atk, def, spd });
          const [minBudget, maxBudget] = STAT_BUDGET_BOUNDS[spRarity];
          if (!Number.isFinite(budget) || budget < minBudget || budget > maxBudget) {
            addError(
              'STAT_BUDGET_OUT_OF_RANGE',
              `${basePath}.stats`,
              `Species "${spIdLabel}" (${spRarity}) stat budget ${budget} is outside [${minBudget}, ${maxBudget}].`,
            );
          }
        }
        if (hp >= 115 && atk >= 22 && def >= 18 && spd >= 16) {
          addError(
            'OMNIPOTENT_SPECIES',
            `${basePath}.stats`,
            `Species "${spIdLabel}" exceeds omnipotence ceiling (hp>=115, atk>=22, def>=18, spd>=16 simultaneously).`,
          );
        }
        if (!(def <= 12 || spd <= 11 || hp <= 90 || atk <= 15)) {
          addError(
            'MISSING_STAT_SHORTBOARD',
            `${basePath}.stats`,
            `Species "${spIdLabel}" must have at least one clear stat shortboard (def<=12, spd<=11, hp<=90, or atk<=15).`,
          );
        }
      }
    }

    const spStartingShield = sp.startingShield;
    if (
      spStartingShield !== undefined &&
      (!Number.isSafeInteger(spStartingShield) || spStartingShield < 0 || spStartingShield > MAX_SKILL_POWER)
    ) {
      addError(
        'INVALID_STARTING_SHIELD',
        `${basePath}.startingShield`,
        `Species "${spIdLabel}" startingShield must be an integer in [0, ${String(MAX_SKILL_POWER)}], got ${safeDisplay(spStartingShield)}.`,
      );
    }

    const spBondCondition = sp.bondCondition;
    if ((spRarity === 'rare' || spRarity === 'boss') && spBondCondition === undefined) {
      addError(
        'MISSING_BOND_CONDITION',
        `${basePath}.bondCondition`,
        `Species "${spIdLabel}" (${spRarity}) must define a bondCondition.`,
      );
    }
    if (spBondCondition !== undefined) {
      const bcType = isRecord(spBondCondition) ? spBondCondition.type : undefined;
      checkForbiddenStr(bcType, `${basePath}.bondCondition.type`);
      if (!isRecord(spBondCondition) || !BOND_CONDITION_TYPE_SET.has(bcType as never)) {
        addError(
          'INVALID_BOND_CONDITION',
          `${basePath}.bondCondition`,
          `Species "${spIdLabel}" has invalid bondCondition type.`,
        );
      } else {
        const bcRec = spBondCondition as Record<string, unknown>;
        const bcDesc = bcRec.description;
        checkForbiddenStr(bcDesc, `${basePath}.bondCondition.description`);
        if (typeof bcDesc !== 'string' || bcDesc.trim().length === 0) {
          addError(
            'EMPTY_BOND_CONDITION_DESC',
            `${basePath}.bondCondition.description`,
            `Species "${spIdLabel}" bondCondition requires non-empty description.`,
          );
        }
        if (bcType === 'min_weakness') {
          const bcStacks = bcRec.stacks;
          if (!Number.isSafeInteger(bcStacks) || (bcStacks as number) < 1 || (bcStacks as number) > MAX_SKILL_HITS) {
            addError(
              'INVALID_BOND_CONDITION',
              `${basePath}.bondCondition.stacks`,
              `min_weakness stacks must be an integer in [1, ${String(MAX_SKILL_HITS)}].`,
            );
          }
        }
        if (bcType === 'hp_below_pct') {
          const bcPct = bcRec.pct;
          if (!Number.isInteger(bcPct) || (bcPct as number) <= 0 || (bcPct as number) >= 100) {
            addError(
              'INVALID_BOND_CONDITION',
              `${basePath}.bondCondition.pct`,
              `hp_below_pct pct must be an integer in (0, 100), got ${safeDisplay(bcPct)}.`,
            );
          }
        }
        if (bcType === 'element_counter_hit') {
          const bcElement = bcRec.element;
          checkForbiddenStr(bcElement, `${basePath}.bondCondition.element`);
          if (
            !ELEMENT_SET.has(bcElement as never) ||
            (ELEMENT_SET.has(spElement) && bcElement !== ELEMENT_WEAKNESS[spElement])
          ) {
            addError(
              'INVALID_BOND_CONDITION',
              `${basePath}.bondCondition.element`,
              `Invalid bondCondition element "${safeDisplay(bcElement)}" for species element "${safeDisplay(spElement)}".`,
            );
          }
        }
      }
    }

    // Validate species skill references and anti-deadlock invariant (single-read + manual dense index copy to block .entries()/iterator hijack)
    const skillIdsRaw = sp.skillIds;
    const skillIdsArr = Array.isArray(skillIdsRaw) ? skillIdsRaw : null;
    const skillIdsLen = skillIdsArr !== null ? skillIdsArr.length : -1;
    const skillIdsSparse =
      skillIdsArr !== null && (!isValidArrayLength(skillIdsLen) || isSparseArray(skillIdsArr, skillIdsLen));
    if (skillIdsSparse) {
      addError('INVALID_ENTRY', `${basePath}.skillIds`, `Sparse array is not allowed at ${basePath}.skillIds.`);
    }
    if (skillIdsArr === null || !isValidArrayLength(skillIdsLen) || skillIdsLen !== 3) {
      addError(
        'INVALID_SKILL_COUNT',
        `${basePath}.skillIds`,
        `Species "${spIdLabel}" must reference exactly 3 skills, got ${skillIdsArr === null ? safeDisplay(skillIdsRaw) : safeDisplay(skillIdsLen)}.`,
      );
    }
    const skillIdsDense: string[] = [];
    if (skillIdsArr !== null && !skillIdsSparse) {
      for (let s = 0; s < skillIdsLen; s += 1) {
        const ref = skillIdsArr[s]!;
        checkForbiddenStr(ref, `${basePath}.skillIds[${s}]`);
        skillIdsDense.push(ref);
      }
    }
    const localSkills = new Set<string>();
    let hasZeroCostActive = false;
    let activeSkillCount = 0;

    for (let s = 0; s < skillIdsDense.length; s += 1) {
      const skillId = skillIdsDense[s]!;
      const skillRefLabel = safeDisplay(skillId);
      if (localSkills.has(skillId)) {
        addError(
          'SPECIES_DUPLICATE_SKILL',
          `${basePath}.skillIds[${s}]`,
          `Species "${spIdLabel}" references skill "${skillRefLabel}" more than once.`,
        );
      } else {
        localSkills.add(skillId);
      }

      const resolvedSkill = skillMap.get(skillId);
      if (resolvedSkill === undefined) {
        addError(
          'BROKEN_SKILL_REF',
          `${basePath}.skillIds[${s}]`,
          `Species "${spIdLabel}" references missing skill "${skillRefLabel}".`,
        );
      } else {
        referencedSkillIds.add(skillId);
        if (resolvedSkill.trigger === 'active') {
          activeSkillCount += 1;
          if (resolvedSkill.costType === 'none') {
            hasZeroCostActive = true;
          }
        }
      }
    }

    if (activeSkillCount < 2) {
      addError(
        'SPECIES_INSUFFICIENT_ACTIVE_SKILLS',
        `${basePath}.skillIds`,
        `Species "${spIdLabel}" must have at least 2 active skills, got ${activeSkillCount}.`,
      );
    }

    if (!hasZeroCostActive) {
      addError(
        'SPECIES_NO_ZERO_COST_ACTIVE',
        `${basePath}.skillIds`,
        `Species "${spIdLabel}" must have at least 1 active skill with cost.type === "none" to prevent deadlock.`,
      );
    }
    } catch {
      addError('INVALID_ENTRY', basePath, `Species entry at ${basePath} threw while reading properties.`);
    }
  }

  // Check for orphan skills
  for (let i = 0; i < skills.length; i += 1) {
    const meta = skillMetaByIndex[i];
    if (meta === undefined) {
      continue;
    }
    const [skillId, skillNameLabel] = meta;
    if (!referencedSkillIds.has(skillId)) {
      addError(
        'ORPHAN_SKILL',
        `skills[${i}].id`,
        `Skill "${skillId}" (${skillNameLabel}) is not referenced by any species.`,
      );
    }
  }

  // 4. Validate Relics
  const relicIdSet = new Set<string>();
  const relicNameSet = new Set<string>();

  for (let i = 0; i < relics.length; i += 1) {
    const basePath = `relics[${i}]`;
    try {
    const relic = relics[i];
    if ((relic as unknown) === THROWING_SLOT_SENTINEL) {
      continue;
    }
    if (!isRecord(relic)) {
      addError('INVALID_ENTRY', basePath, `Relic entry at ${basePath} must be a non-null object.`);
      continue;
    }
    const relicId = relic.id;
    const relicIdLabel = safeDisplay(relicId);
    checkForbiddenStr(relicId, `${basePath}.id`);
    registerId('relics', relicIdSet, relicId, `${basePath}.id`);

    const relicName = relic.name;
    checkForbiddenStr(relicName, `${basePath}.name`);
    if (typeof relicName !== 'string' || !RELIC_NAME_RE.test(relicName)) {
      addError(
        'INVALID_RELIC_NAME',
        `${basePath}.name`,
        `Relic name "${safeDisplay(relicName)}" must be 2-6 Chinese characters.`,
      );
    }
    if (typeof relicName === 'string') {
      if (relicNameSet.has(relicName)) {
        addError('DUPLICATE_NAME', `${basePath}.name`, `Duplicate relic name "${relicName}".`);
      } else {
        relicNameSet.add(relicName);
      }
    }

    const relicCategory = relic.category;
    checkForbiddenStr(relicCategory, `${basePath}.category`);
    if (!RELIC_CATEGORY_SET.has(relicCategory)) {
      addError('INVALID_RELIC_CATEGORY', `${basePath}.category`, `Invalid relic category "${safeDisplay(relicCategory)}".`);
    }
    const relicRarity = relic.rarity;
    checkForbiddenStr(relicRarity, `${basePath}.rarity`);
    if (!NON_BOSS_RARITY_SET.has(relicRarity)) {
      addError('INVALID_RELIC_RARITY', `${basePath}.rarity`, `Invalid relic rarity "${safeDisplay(relicRarity)}".`);
    }
    const relicSynergyTags = relic.synergyTags;
    if (!hasOnlyNonEmptyStrings(relicSynergyTags, (item, idx) => checkForbiddenStr(item, `${basePath}.synergyTags[${idx}]`))) {
      addError('MISSING_SYNERGY_TAGS', `${basePath}.synergyTags`, `Relic "${relicIdLabel}" must have >= 1 synergy tag.`);
    }
    const relicBenefitText = relic.benefitText;
    checkForbiddenStr(relicBenefitText, `${basePath}.benefitText`);
    if (typeof relicBenefitText !== 'string' || relicBenefitText.trim().length === 0) {
      addError('MISSING_BENEFIT_TEXT', `${basePath}.benefitText`, `Relic "${relicIdLabel}" requires benefitText.`);
    }
    const relicDrawbackText = relic.drawbackText;
    checkForbiddenStr(relicDrawbackText, `${basePath}.drawbackText`);
    if (typeof relicDrawbackText !== 'string' || relicDrawbackText.trim().length === 0) {
      addError('MISSING_DRAWBACK_TEXT', `${basePath}.drawbackText`, `Relic "${relicIdLabel}" requires drawbackText.`);
    }
    const relicLore = relic.lore;
    checkForbiddenStr(relicLore, `${basePath}.lore`);
    if (typeof relicLore !== 'string' || relicLore.trim().length === 0) {
      addError('MISSING_LORE', `${basePath}.lore`, `Relic "${relicIdLabel}" requires lore.`);
    }

    validateRelicModifier(relic.benefit, 'benefit', basePath, addError, checkForbiddenStr);
    validateRelicModifier(relic.drawback, 'drawback', basePath, addError, checkForbiddenStr);
    } catch {
      addError('INVALID_ENTRY', basePath, `Relic entry at ${basePath} threw while reading properties.`);
    }
  }

  // 5. Validate Affixes
  const affixIdSet = new Set<string>();
  const affixNameSet = new Set<string>();

  for (let i = 0; i < affixes.length; i += 1) {
    const basePath = `affixes[${i}]`;
    try {
    const affix = affixes[i];
    if ((affix as unknown) === THROWING_SLOT_SENTINEL) {
      continue;
    }
    if (!isRecord(affix)) {
      addError('INVALID_ENTRY', basePath, `Affix entry at ${basePath} must be a non-null object.`);
      continue;
    }
    const affixId = affix.id;
    const affixIdLabel = safeDisplay(affixId);
    checkForbiddenStr(affixId, `${basePath}.id`);
    registerId('affixes', affixIdSet, affixId, `${basePath}.id`);

    const affixName = affix.name;
    checkForbiddenStr(affixName, `${basePath}.name`);
    if (typeof affixName !== 'string' || !AFFIX_NAME_RE.test(affixName)) {
      addError(
        'INVALID_AFFIX_NAME',
        `${basePath}.name`,
        `Affix name "${safeDisplay(affixName)}" must be 2-4 Chinese characters.`,
      );
    }
    if (typeof affixName === 'string') {
      if (affixNameSet.has(affixName)) {
        addError('DUPLICATE_NAME', `${basePath}.name`, `Duplicate affix name "${affixName}".`);
      } else {
        affixNameSet.add(affixName);
      }
    }

    const affixRarity = affix.rarity;
    checkForbiddenStr(affixRarity, `${basePath}.rarity`);
    if (!NON_BOSS_RARITY_SET.has(affixRarity)) {
      addError('INVALID_AFFIX_RARITY', `${basePath}.rarity`, `Invalid affix rarity "${safeDisplay(affixRarity)}".`);
    }
    const affixDesc = affix.description;
    checkForbiddenStr(affixDesc, `${basePath}.description`);
    if (typeof affixDesc !== 'string' || affixDesc.trim().length === 0) {
      addError('MISSING_AFFIX_DESC', `${basePath}.description`, `Affix "${affixIdLabel}" requires description.`);
    }
    const rawBonusStatus = affix.bonusStatus;
    checkForbiddenStr(rawBonusStatus, `${basePath}.bonusStatus`);
    if (rawBonusStatus !== undefined && !STATUS_SET.has(rawBonusStatus)) {
      addError('INVALID_STATUS', `${basePath}.bonusStatus`, `Invalid affix bonusStatus "${safeDisplay(rawBonusStatus)}".`);
    }

    const rawStatMods = affix.statMods;
    const statModsValid = isRecord(rawStatMods);
    const flatValues: number[] = [];
    if (!statModsValid) {
      addError('INVALID_AFFIX_STAT_MOD', `${basePath}.statMods`, `Affix "${affixIdLabel}" statMods must be an object.`);
    } else {
      for (const [statKey, val] of Object.entries(rawStatMods)) {
        checkForbiddenStr(val, `${basePath}.statMods.${statKey}`);
        if (!AFFIX_STAT_KEY_SET.has(statKey)) {
          addError(
            'INVALID_AFFIX_STAT_MOD',
            `${basePath}.statMods.${statKey}`,
            `Affix "${affixIdLabel}" has unknown statMods key "${statKey}".`,
          );
          continue;
        }
        if (
          val !== undefined &&
          (typeof val !== 'number' || !Number.isSafeInteger(val) || Math.abs(val) > MAX_AFFIX_STAT_MOD_ABS)
        ) {
          addError(
            'INVALID_AFFIX_STAT_MOD',
            `${basePath}.statMods.${statKey}`,
            `Affix "${affixIdLabel}" statMods.${statKey} must be an integer within [-${String(MAX_AFFIX_STAT_MOD_ABS)}, ${String(MAX_AFFIX_STAT_MOD_ABS)}], got ${safeDisplay(val)}.`,
          );
        }
        if (typeof val === 'number' && Number.isFinite(val) && val !== 0) {
          flatValues.push(val);
        }
      }
    }

    const rawStatPctMods = affix.statPctMods;
    const pctValues: number[] = [];
    if (rawStatPctMods !== undefined) {
      if (!isRecord(rawStatPctMods)) {
        addError('INVALID_AFFIX_STAT_MOD', `${basePath}.statPctMods`, `Affix "${affixIdLabel}" statPctMods must be an object.`);
      } else {
        for (const [statKey, val] of Object.entries(rawStatPctMods)) {
          checkForbiddenStr(val, `${basePath}.statPctMods.${statKey}`);
          if (!AFFIX_STAT_KEY_SET.has(statKey)) {
            addError(
              'INVALID_AFFIX_STAT_MOD',
              `${basePath}.statPctMods.${statKey}`,
              `Affix "${affixIdLabel}" has unknown statPctMods key "${statKey}".`,
            );
            continue;
          }
          if (
            val !== undefined &&
            (typeof val !== 'number' || !Number.isFinite(val) || Math.abs(val) > MAX_AFFIX_STAT_PCT_ABS)
          ) {
            addError(
              'INVALID_AFFIX_STAT_MOD',
              `${basePath}.statPctMods.${statKey}`,
              `Affix "${affixIdLabel}" statPctMods.${statKey} must be a finite number within [-${String(MAX_AFFIX_STAT_PCT_ABS)}, ${String(MAX_AFFIX_STAT_PCT_ABS)}], got ${safeDisplay(val)}.`,
            );
          }
          if (typeof val === 'number' && Number.isFinite(val) && val !== 0) {
            pctValues.push(val);
          }
        }
      }
    }

    if (flatValues.length === 0 && pctValues.length === 0 && rawBonusStatus === undefined) {
      addError(
        'EMPTY_AFFIX',
        basePath,
        `Affix "${affixIdLabel}" must provide at least one non-zero stat modifier or bonusStatus.`,
      );
    }
    } catch {
      addError('INVALID_ENTRY', basePath, `Affix entry at ${basePath} threw while reading properties.`);
    }
  }

  // 6. Validate Encounters & Floor Coverage
  const encounterIdSet = new Set<string>();
  const claimedSlotOwner = new Map<string, string>();
  const safeFloorEncounters: {
    readonly id: unknown;
    readonly floorMin: number;
    readonly floorMax: number;
    readonly kind: unknown;
    readonly allowEvade: unknown;
  }[] = [];
  let maxFloor = 0;

  if (encounters.length === 0) {
    addError('NO_ENCOUNTERS', 'encounters', `Dataset must define at least 1 encounter.`);
  }

  for (let i = 0; i < encounters.length; i += 1) {
    const basePath = `encounters[${i}]`;
    try {
    const enc = encounters[i];
    if ((enc as unknown) === THROWING_SLOT_SENTINEL) {
      continue;
    }
    if (!isRecord(enc)) {
      addError('INVALID_ENTRY', basePath, `Encounter entry at ${basePath} must be a non-null object.`);
      continue;
    }
    const encIdRaw = enc.id;
    const encName = enc.name;
    const encKind = enc.kind;
    const encFloorMin = enc.floorMin;
    const encFloorMax = enc.floorMax;
    const encWeight = enc.weight;
    const encAllowEvade = enc.allowEvade;
    const encRewardChoices = enc.rewardRelicChoices;
    const encEnemiesRaw = enc.enemies;

    const encIdLabel = safeDisplay(encIdRaw);
    checkForbiddenStr(encIdRaw, `${basePath}.id`);
    checkForbiddenStr(encName, `${basePath}.name`);
    checkForbiddenStr(encKind, `${basePath}.kind`);
    registerId('encounters', encounterIdSet, encIdRaw, `${basePath}.id`);

    if (typeof encName !== 'string' || encName.trim().length === 0) {
      addError('INVALID_ENCOUNTER_NAME', `${basePath}.name`, `Encounter "${encIdLabel}" must have a non-empty name.`);
    }
    if (!ENCOUNTER_KIND_SET.has(encKind)) {
      addError(
        'INVALID_ENCOUNTER_KIND',
        `${basePath}.kind`,
        `Encounter "${encIdLabel}" has invalid kind "${safeDisplay(encKind)}".`,
      );
    }
    const floorMinValid = Number.isInteger(encFloorMin) && encFloorMin >= 1 && encFloorMin <= MAX_VALID_FLOOR;
    if (!floorMinValid) {
      addError(
        'INVALID_FLOOR_RANGE',
        `${basePath}.floorMin`,
        `Encounter "${encIdLabel}" floorMin must be integer in [1, ${String(MAX_VALID_FLOOR)}].`,
      );
    }
    const floorMaxValid =
      Number.isInteger(encFloorMax) &&
      encFloorMax >= 1 &&
      encFloorMax <= MAX_VALID_FLOOR &&
      (!floorMinValid || encFloorMax >= encFloorMin);
    if (!floorMaxValid) {
      addError(
        'INVALID_FLOOR_RANGE',
        `${basePath}.floorMax`,
        `Encounter "${encIdLabel}" floorMax must be integer in [floorMin, ${String(MAX_VALID_FLOOR)}].`,
      );
    } else if (floorMinValid && encFloorMax > maxFloor) {
      maxFloor = encFloorMax;
    }
    const weightValid = Number.isInteger(encWeight) && encWeight >= 1 && encWeight <= MAX_ENCOUNTER_WEIGHT;
    if (!weightValid) {
      addError(
        'INVALID_ENCOUNTER_WEIGHT',
        `${basePath}.weight`,
        `Encounter "${encIdLabel}" weight must be an integer in [1, ${String(MAX_ENCOUNTER_WEIGHT)}].`,
      );
    }
    if (typeof encAllowEvade !== 'boolean') {
      addError(
        'INVALID_ALLOW_EVADE',
        `${basePath}.allowEvade`,
        `Encounter "${encIdLabel}" allowEvade must be a boolean, got ${safeDisplay(encAllowEvade)}.`,
      );
    }
    if (
      !Number.isSafeInteger(encRewardChoices) ||
      encRewardChoices < 0 ||
      encRewardChoices > MAX_REWARD_RELIC_CHOICES
    ) {
      addError(
        'INVALID_REWARD_CHOICES',
        `${basePath}.rewardRelicChoices`,
        `Encounter "${encIdLabel}" rewardRelicChoices must be an integer in [0, ${String(MAX_REWARD_RELIC_CHOICES)}], got ${safeDisplay(encRewardChoices)}.`,
      );
    }
    const encEnemiesArr = Array.isArray(encEnemiesRaw) ? encEnemiesRaw : null;
    const encEnemiesLen = encEnemiesArr !== null ? encEnemiesArr.length : -1;
    if (encEnemiesArr === null || (isValidArrayLength(encEnemiesLen) && encEnemiesLen === 0)) {
      addError('EMPTY_ENCOUNTER_ENEMIES', `${basePath}.enemies`, `Encounter "${encIdLabel}" must have >= 1 enemy.`);
      continue;
    }
    if (!isValidArrayLength(encEnemiesLen) || isSparseArray(encEnemiesArr, encEnemiesLen)) {
      addError('INVALID_ENTRY', `${basePath}.enemies`, `Sparse array is not allowed at ${basePath}.enemies.`);
      continue;
    }
    const encEnemies: (typeof enc.enemies)[number][] = [];
    for (let k = 0; k < encEnemiesLen; k += 1) {
      encEnemies.push(encEnemiesArr[k]!);
    }
    const namedEnemyIds: string[] = [];

    for (let j = 0; j < encEnemies.length; j += 1) {
      const slot = encEnemies[j];
      const slotPath = `${basePath}.enemies[${j}]`;
      if (!isRecord(slot)) {
        addError('INVALID_ENTRY', slotPath, `Encounter slot at ${slotPath} must be a non-null object.`);
        continue;
      }
      const slotSpeciesId = slot.speciesId;
      const slotRow = slot.row;
      const slotLevelScale = slot.levelScale;
      const slotExtraShield = slot.extraShield;
      checkForbiddenStr(slotSpeciesId, `${slotPath}.speciesId`);
      checkForbiddenStr(slotRow, `${slotPath}.row`);
      if (typeof slotSpeciesId === 'string' && slotSpeciesId.trim().length > 0) {
        namedEnemyIds.push(slotSpeciesId.trim());
      }
      if (!speciesIdSet.has(slotSpeciesId)) {
        addError(
          'BROKEN_ENCOUNTER_SPECIES_REF',
          `${slotPath}.speciesId`,
          `Encounter "${encIdLabel}" references missing species "${safeDisplay(slotSpeciesId)}".`,
        );
      }
      if (!ROW_SET.has(slotRow)) {
        addError('INVALID_ROW', `${slotPath}.row`, `Invalid encounter slot row "${safeDisplay(slotRow)}".`);
      }
      if (!isPositiveFinite(slotLevelScale) || slotLevelScale > MAX_LEVEL_SCALE) {
        addError(
          'INVALID_LEVEL_SCALE',
          `${slotPath}.levelScale`,
          `Encounter slot levelScale must be in (0, ${String(MAX_LEVEL_SCALE)}], got ${safeDisplay(slotLevelScale)}.`,
        );
      }
      if (
        slotExtraShield !== undefined &&
        (!Number.isSafeInteger(slotExtraShield) || slotExtraShield < 0 || slotExtraShield > MAX_SKILL_POWER)
      ) {
        addError(
          'INVALID_EXTRA_SHIELD',
          `${slotPath}.extraShield`,
          `Encounter slot extraShield must be an integer in [0, ${String(MAX_SKILL_POWER)}], got ${safeDisplay(slotExtraShield)}.`,
        );
      }
    }

    // Mirror content-pack.ts slot selection (filter named non-empty slots BEFORE index-0/lead selection)
    // to detect fully shadowed encounters that would vanish from CONTENT_PACK.encounters
    if (floorMinValid && floorMaxValid && ENCOUNTER_KIND_SET.has(encKind) && weightValid) {
      const isHighTierLead = (speciesId: string): boolean => {
        const rarity = speciesRarityById.get(speciesId);
        return rarity === 'rare' || rarity === 'boss';
      };
      const selectedSpeciesIds =
        encKind === 'normal' || namedEnemyIds.length <= 1
          ? namedEnemyIds
          : encKind === 'boss'
            ? (() => {
                const highTierLeads = namedEnemyIds.filter(isHighTierLead);
                return highTierLeads.length > 0 ? highTierLeads : namedEnemyIds.slice(0, 1);
              })()
            : namedEnemyIds.filter((id, idx) => idx === 0 || isHighTierLead(id));
      if (selectedSpeciesIds.length > 0) {
        const encId = typeof encIdRaw === 'string' ? encIdRaw.trim() : '';
        let claimedAny = false;
        for (const spId of selectedSpeciesIds) {
          const key = `${String(encFloorMin)}|${String(encFloorMax)}|${spId}|${encKind}`;
          const owner = claimedSlotOwner.get(key);
          if (owner === undefined) {
            claimedSlotOwner.set(key, encId);
            claimedAny = true;
          } else if (owner.length > 0 && owner === encId) {
            claimedAny = true;
          }
        }
        if (!claimedAny) {
          addError(
            'SHADOWED_ENCOUNTER',
            basePath,
            `Encounter "${encIdLabel}" has all selected slots shadowed by earlier encounters in (${String(encFloorMin)}..${String(encFloorMax)}, ${encKind}) and would be dropped from CONTENT_PACK.`,
          );
        }
      }
    }
    if (floorMinValid && floorMaxValid) {
      safeFloorEncounters.push({
        id: encIdRaw,
        floorMin: encFloorMin,
        floorMax: encFloorMax,
        kind: encKind,
        allowEvade: encAllowEvade,
      });
    }
    } catch {
      addError('INVALID_ENTRY', basePath, `Encounter entry at ${basePath} threw while reading properties.`);
    }
  }

  for (let floor = 1; floor <= maxFloor; floor += 1) {
    const covering = safeFloorEncounters.filter(
      (e) => e.floorMin <= floor && floor <= e.floorMax,
    );
    const normals = covering.filter((e) => e.kind === 'normal');
    const nonBosses = covering.filter((e) => e.kind === 'normal' || e.kind === 'elite');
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
      if ((enc.allowEvade === false || floor >= 5) && nonBosses.length < 2) {
        addError(
          'UNSOLVABLE_NON_BOSS_CHOICE',
          `encounters`,
          `Non-boss encounter "${safeDisplay(enc.id)}" on floor ${floor} disables evade without >= 2 floor choices.`,
        );
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    summary: {
      speciesCount: species.length,
      skillCount: skills.length,
      relicCount: relics.length,
      affixCount: affixes.length,
      encounterCount: encounters.length,
      maxFloor,
      errorCount: errors.length,
      warningCount: warnings.length,
    },
  };
}
