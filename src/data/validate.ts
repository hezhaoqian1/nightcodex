import { deepFreezeData } from './immutable';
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
  type EncounterDef,
  type Rarity,
  type RelicModifier,
  type SkillEffect,
} from './types';

export const ELEMENT_COUNTER: Readonly<Record<Element, Element>> = deepFreezeData({
  metal: 'wood',
  wood: 'earth',
  earth: 'water',
  water: 'fire',
  fire: 'metal',
});

export const ELEMENT_WEAKNESS: Readonly<Record<Element, Element>> = deepFreezeData({
  wood: 'metal',
  earth: 'wood',
  water: 'earth',
  fire: 'water',
  metal: 'fire',
});

export function getElementMultiplier(attacker: Element, defender: Element): number {
  switch (attacker) {
    case 'metal':
      return defender === 'wood' ? 1.35 : defender === 'fire' ? 0.75 : 1.0;
    case 'wood':
      return defender === 'earth' ? 1.35 : defender === 'metal' ? 0.75 : 1.0;
    case 'earth':
      return defender === 'water' ? 1.35 : defender === 'wood' ? 0.75 : 1.0;
    case 'water':
      return defender === 'fire' ? 1.35 : defender === 'earth' ? 0.75 : 1.0;
    case 'fire':
      return defender === 'metal' ? 1.35 : defender === 'water' ? 0.75 : 1.0;
    default:
      return 1.0;
  }
}

export const CLAN_SUFFIX: Readonly<Record<ClanId, string>> = deepFreezeData({
  corrode: '蚀兽',
  seal: '印兽',
  echo: '鸣兽',
  ember: '烬兽',
});

export const STAT_BUDGET_BOUNDS: Readonly<Record<Rarity, readonly [number, number]>> = deepFreezeData({
  common: [80, 96],
  uncommon: [88, 106],
  rare: [96, 114],
  boss: [108, 130],
});

export function computeStatBudget(stats: BaseStats): number {
  if (stats === null || typeof stats !== 'object') {
    return Number.NaN;
  }
  let hp: unknown;
  let atk: unknown;
  let def: unknown;
  let spd: unknown;
  try {
    hp = stats.hp;
    atk = stats.atk;
    def = stats.def;
    spd = stats.spd;
  } catch {
    return Number.NaN;
  }
  if (
    typeof hp !== 'number' ||
    typeof atk !== 'number' ||
    typeof def !== 'number' ||
    typeof spd !== 'number' ||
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

function safeIsArray(value: unknown): value is readonly unknown[] {
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
}

function isRecord<T>(value: T): value is NonNullable<T> {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  try {
    return !Array.isArray(value);
  } catch {
    return false;
  }
}

const SNAPSHOT_THREW_SENTINEL: unique symbol = Symbol('SNAPSHOT_THREW');
const SNAPSHOT_TYPED_ARRAY_SENTINEL: unique symbol = Symbol('SNAPSHOT_TYPED_ARRAY');
const SNAPSHOT_SPARSE_ARRAYS = new WeakSet<object>();
const SNAPSHOT_THREW_ARRAYS = new WeakSet<object>();
const SNAPSHOT_PRECOMPUTED_DISPLAY = new WeakMap<object, string>();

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
  if (value === SNAPSHOT_TYPED_ARRAY_SENTINEL) {
    return '[TypedArray]';
  }
  if (typeof value === 'symbol') {
    return value.toString();
  }
  if (typeof value === 'object' && SNAPSHOT_PRECOMPUTED_DISPLAY.has(value)) {
    return SNAPSHOT_PRECOMPUTED_DISPLAY.get(value)!;
  }
  if (safeIsArray(value)) {
    return '[Array]';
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

type DenseArraySnapshot<T> =
  | { readonly ok: true; readonly items: readonly T[] }
  | { readonly ok: false; readonly reason: 'not_array' | 'sparse' | 'threw' };

function snapshotDenseArray<T>(value: unknown): DenseArraySnapshot<T> {
  if (value === SNAPSHOT_THREW_SENTINEL) {
    return { ok: false, reason: 'threw' };
  }
  if (!safeIsArray(value)) {
    return { ok: false, reason: 'not_array' };
  }
  if (SNAPSHOT_THREW_ARRAYS.has(value)) {
    return { ok: false, reason: 'threw' };
  }
  if (SNAPSHOT_SPARSE_ARRAYS.has(value)) {
    return { ok: false, reason: 'sparse' };
  }
  try {
    const len = value.length;
    if (!Number.isSafeInteger(len) || len < 0) {
      return { ok: false, reason: 'sparse' };
    }
    if (len === 0) {
      return { ok: true, items: [] };
    }
    const keys = Object.keys(value);
    if (keys.length < len) {
      return { ok: false, reason: 'sparse' };
    }
    // ES OrdinaryOwnPropertyKeys orders all integer array indices (< 2^32 - 1) first in ascending numeric
    // order before expando keys. Since keys.length >= len here, this loop is O(populated keys) and also
    // catches sparse arrays padded with expando properties.
    for (let i = 0; i < len; i += 1) {
      if (keys[i] !== String(i)) {
        return { ok: false, reason: 'sparse' };
      }
    }
    const items: T[] = [];
    for (let i = 0; i < len; i += 1) {
      items.push(value[i] as T);
    }
    return { ok: true, items };
  } catch {
    return { ok: false, reason: 'threw' };
  }
}

interface SnapshotResult {
  readonly root: unknown;
  readonly extraScanItems: readonly { readonly value: unknown; readonly path: string }[];
}

/**
 * [R171-3][P1] Single-pass iterative deep snapshot of an untrusted dataset before BOTH
 * string scanning and schema validation. Every own/inherited property and array length/element
 * is read strictly ONCE into plain data-only clones so flipping getters / hostile Proxies can
 * never diverge between `scanStringsRecursively` and schema checks (zero TOCTOU).
 */
function snapshotDatasetForValidation(
  rootValue: unknown,
  addError: (code: string, path: string, message: string) => void,
): SnapshotResult {
  const extraScanItems: Array<{ readonly value: unknown; readonly path: string }> = [];
  if (rootValue === null || typeof rootValue !== 'object') {
    return { root: rootValue, extraScanItems };
  }

  const seen = new WeakMap<object, unknown>();
  const holder: { root: unknown } = { root: undefined };

  type WorkItem = {
    readonly raw: unknown;
    readonly path: string;
    readonly assign: (snapped: unknown) => void;
  };
  const stack: WorkItem[] = [
    {
      raw: rootValue,
      path: '',
      assign: (snapped) => {
        holder.root = snapped;
      },
    },
  ];

  while (stack.length > 0) {
    const { raw, path, assign } = stack.pop()!;
    if (raw === null || typeof raw !== 'object') {
      assign(raw);
      continue;
    }
    const obj = raw as object;
    if (seen.has(obj)) {
      assign(seen.get(obj));
      continue;
    }

    let isArr: boolean;
    try {
      isArr = Array.isArray(obj);
    } catch {
      addError('INVALID_ENTRY', path, `Failed to inspect object at ${path || '<root>'}.`);
      assign(SNAPSHOT_THREW_SENTINEL);
      continue;
    }

    if (isArr) {
      let len: number;
      let keys: string[];
      try {
        len = (obj as readonly unknown[]).length;
        keys = Object.keys(obj);
      } catch {
        addError('INVALID_ENTRY', path, `Failed to read array metadata at ${path || '<root>'}.`);
        const failedArr: unknown[] = [];
        SNAPSHOT_THREW_ARRAYS.add(failedArr);
        seen.set(obj, failedArr);
        assign(failedArr);
        continue;
      }

      let isDense = Number.isSafeInteger(len) && len >= 0 && keys.length >= len;
      if (isDense) {
        for (let i = 0; i < len; i += 1) {
          if (keys[i] !== String(i)) {
            isDense = false;
            break;
          }
        }
      }

      if (isDense) {
        const clone: unknown[] = new Array<unknown>(len);
        seen.set(obj, clone);
        assign(clone);
        let readFailed = false;
        const elemPairs: Array<{ readonly idx: number; readonly val: unknown; readonly elemPath: string }> = [];
        for (let i = 0; i < len; i += 1) {
          const elemPath = `${path}[${String(i)}]`;
          let elem: unknown;
          try {
            elem = Reflect.get(obj, i);
          } catch {
            addError('INVALID_ENTRY', elemPath, `Failed to read array element at ${elemPath}.`);
            SNAPSHOT_THREW_ARRAYS.add(clone);
            readFailed = true;
            break;
          }
          elemPairs.push({ idx: i, val: elem, elemPath });
        }
        // Capture both enumerable and non-enumerable expando keys beyond dense [0..len-1] once for string scan
        let allArrNames: string[];
        try {
          allArrNames = Object.getOwnPropertyNames(obj);
        } catch {
          allArrNames = keys;
        }
        const extraKeys: string[] = [];
        for (let k = 0; k < allArrNames.length; k += 1) {
          const name = allArrNames[k]!;
          if (name === 'length') continue;
          if (ARRAY_INDEX_KEY_RE.test(name)) {
            const idx = Number(name);
            if (idx >= 0 && idx < len) continue;
          }
          extraKeys.push(name);
        }
        for (let k = extraKeys.length - 1; k >= 0; k -= 1) {
          const key = extraKeys[k]!;
          const nextPath = path.length > 0 ? `${path}.${key}` : key;
          let expandoVal: unknown;
          try {
            expandoVal = Reflect.get(obj, key);
          } catch {
            addError('INVALID_ENTRY', nextPath, `Failed to read property at ${nextPath}.`);
            continue;
          }
          stack.push({
            raw: expandoVal,
            path: nextPath,
            assign: (snapped) => {
              extraScanItems.push({ value: snapped, path: nextPath });
            },
          });
        }
        for (let i = elemPairs.length - 1; i >= 0; i -= 1) {
          const pair = elemPairs[i]!;
          stack.push({
            raw: pair.val,
            path: pair.elemPath,
            assign: (snapped) => {
              if (readFailed) {
                extraScanItems.push({ value: snapped, path: pair.elemPath });
              } else {
                clone[pair.idx] = snapped;
              }
            },
          });
        }
        continue;
      }

      // Sparse or invalid-length array: mark sparse without O(length) allocation,
      // while still snapshotting populated own keys (O(populated)) for FORBIDDEN_TERM scanning.
      const sparseClone: unknown[] = [];
      SNAPSHOT_SPARSE_ARRAYS.add(sparseClone);
      seen.set(obj, sparseClone);
      assign(sparseClone);
      let sparseNames: string[];
      try {
        sparseNames = Object.getOwnPropertyNames(obj);
      } catch {
        sparseNames = keys;
      }
      for (let k = sparseNames.length - 1; k >= 0; k -= 1) {
        const key = sparseNames[k]!;
        if (key === 'length') continue;
        const nextPath = ARRAY_INDEX_KEY_RE.test(key)
          ? `${path}[${key}]`
          : path.length > 0
            ? `${path}.${key}`
            : key;
        let elem: unknown;
        try {
          elem = Reflect.get(obj, key);
        } catch {
          addError('INVALID_ENTRY', nextPath, `Failed to read property at ${nextPath}.`);
          continue;
        }
        stack.push({
          raw: elem,
          path: nextPath,
          assign: (snapped) => {
            extraScanItems.push({ value: snapped, path: nextPath });
          },
        });
      }
      continue;
    }

    // [R121-1][R121-2] Only genuine internal-slot ArrayBufferView (TypedArray/DataView) skips index expansion;
    // fail closed with INVALID_ENTRY and a non-record sentinel (never the live object) to prevent both
    // O(N) DoS and unscanned expando/TOCTOU smuggling.
    if (ArrayBuffer.isView(obj)) {
      addError('INVALID_ENTRY', path || '<root>', `TypedArray/DataView value is not permitted at ${path || '<root>'}.`);
      seen.set(obj, SNAPSHOT_TYPED_ARRAY_SENTINEL);
      assign(SNAPSHOT_TYPED_ARRAY_SENTINEL);
      continue;
    }

    let proto: object | null;
    let reflectedKeys: (string | symbol)[];
    try {
      proto = Object.getPrototypeOf(obj);
      reflectedKeys = Reflect.ownKeys(obj);
    } catch {
      addError('INVALID_ENTRY', path, `Failed to enumerate object keys at ${path || '<root>'}.`);
      assign(SNAPSHOT_THREW_SENTINEL);
      continue;
    }

    const ownKeys: string[] = [];
    let hasToPrimitive = false;
    let hasToStringTag = false;
    for (let i = 0; i < reflectedKeys.length; i += 1) {
      const k = reflectedKeys[i]!;
      if (typeof k === 'string') {
        ownKeys.push(k);
      } else if (k === Symbol.toPrimitive) {
        hasToPrimitive = true;
      } else if (k === Symbol.toStringTag) {
        hasToStringTag = true;
      }
    }

    const clone: Record<PropertyKey, unknown> = proto === null ? Object.create(null) : {};
    seen.set(obj, clone);
    assign(clone);

    // [R121-4][R121-R2-1] Precompute display string ONCE at snapshot time for Symbol display keys
    // without EVER invoking live obj.toString(), obj.valueOf(), obj[Symbol.toPrimitive](), or double-reading Symbol.toStringTag.
    const ownEnumMap = new Map<string, boolean>();
    for (let k = 0; k < ownKeys.length; k += 1) {
      const key = ownKeys[k]!;
      try {
        const desc = Object.getOwnPropertyDescriptor(obj, key);
        ownEnumMap.set(key, desc?.enumerable === true);
      } catch {
        ownEnumMap.set(key, true);
      }
    }
    if (hasToStringTag) {
      try {
        const tag = Reflect.get(obj, Symbol.toStringTag);
        SNAPSHOT_PRECOMPUTED_DISPLAY.set(
          clone,
          typeof tag === 'string' ? `[object ${tag}]` : '[object Object]',
        );
      } catch {
        SNAPSHOT_PRECOMPUTED_DISPLAY.set(clone, '[Unprintable Object]');
      }
    } else if (hasToPrimitive) {
      SNAPSHOT_PRECOMPUTED_DISPLAY.set(clone, '[Unprintable Object]');
    }

    // Collect own + inherited non-Object.prototype string keys once, preserving own enumerability
    const allKeys: Array<{ readonly key: string; readonly enumerable: boolean }> = [];
    const seenKeys = new Set<string>();
    for (let k = 0; k < ownKeys.length; k += 1) {
      const key = ownKeys[k]!;
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        allKeys.push({ key, enumerable: ownEnumMap.get(key) === true });
      }
    }
    let curProto = proto;
    let protoDepth = 0;
    const seenProtos = new Set<object>();
    while (curProto !== null && curProto !== Object.prototype && protoDepth < 16 && !seenProtos.has(curProto)) {
      seenProtos.add(curProto);
      protoDepth += 1;
      try {
        const pKeys = Object.getOwnPropertyNames(curProto);
        for (let k = 0; k < pKeys.length; k += 1) {
          const key = pKeys[k]!;
          if (key !== 'constructor' && !seenKeys.has(key)) {
            seenKeys.add(key);
            // Inherited properties are non-enumerable on own-key iteration (Object.entries/Object.keys)
            // while still accessible via property read and scanned for FORBIDDEN_TERM.
            allKeys.push({ key, enumerable: false });
          }
        }
        curProto = Object.getPrototypeOf(curProto);
      } catch {
        addError('INVALID_ENTRY', path || '<root>', `Failed to inspect prototype chain at ${path || '<root>'}.`);
        break;
      }
    }
    // [R121-3] Fail closed if prototype chain exceeded max depth or hit a cycle
    if (curProto !== null && curProto !== Object.prototype) {
      addError('INVALID_ENTRY', path || '<root>', `Prototype chain exceeded maximum depth at ${path || '<root>'}.`);
    }

    for (let k = allKeys.length - 1; k >= 0; k -= 1) {
      const { key, enumerable } = allKeys[k]!;
      const nextPath = path.length > 0 ? `${path}.${key}` : key;
      let val: unknown;
      try {
        val = Reflect.get(obj, key);
      } catch {
        addError('INVALID_ENTRY', nextPath, `Failed to read property at ${nextPath}.`);
        Object.defineProperty(clone, key, {
          value: SNAPSHOT_THREW_SENTINEL,
          enumerable: false,
          writable: true,
          configurable: true,
        });
        continue;
      }
      stack.push({
        raw: val,
        path: nextPath,
        assign: (snapped) => {
          Object.defineProperty(clone, key, {
            value: snapped,
            enumerable,
            writable: true,
            configurable: true,
          });
        },
      });
    }
  }

  return { root: holder.root, extraScanItems };
}

function hasOnlyNonEmptyStrings(value: unknown): boolean {
  const snap = snapshotDenseArray<unknown>(value);
  if (!snap.ok || snap.items.length === 0) {
    return false;
  }
  for (let k = 0; k < snap.items.length; k += 1) {
    const item: unknown = snap.items[k];
    if (typeof item !== 'string' || item.trim().length === 0) {
      return false;
    }
  }
  return true;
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

function scanStringsRecursively(
  rootValue: unknown,
  rootPath: string,
  addError: (code: string, path: string, message: string) => void,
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
      let isArr: boolean;
      try {
        isArr = Array.isArray(value);
      } catch {
        addError('INVALID_ENTRY', path, `Failed to inspect object at ${path}.`);
        continue;
      }
      if (isArr) {
        // Iterate only populated own keys via Object.keys to avoid O(array.length) sparse-array CPU DoS.
        // Push in reverse order so DFS traversal preserves left-to-right ordering.
        let keys: string[];
        try {
          keys = Object.keys(value);
        } catch {
          addError('INVALID_ENTRY', path, `Failed to enumerate array keys at ${path}.`);
          continue;
        }
        for (let k = keys.length - 1; k >= 0; k -= 1) {
          const key = keys[k]!;
          const nextPath = ARRAY_INDEX_KEY_RE.test(key)
            ? `${path}[${key}]`
            : path.length > 0
              ? `${path}.${key}`
              : key;
          let elem: unknown;
          try {
            elem = Reflect.get(value, key);
          } catch {
            addError('INVALID_ENTRY', nextPath, `Failed to read property at ${nextPath}.`);
            continue;
          }
          stack.push({ value: elem, path: nextPath });
        }
        continue;
      }
      if (ArrayBuffer.isView(value)) {
        continue;
      }
      let keys: string[];
      try {
        keys = Object.getOwnPropertyNames(value);
      } catch {
        addError('INVALID_ENTRY', path, `Failed to enumerate object keys at ${path}.`);
        continue;
      }
      for (let k = keys.length - 1; k >= 0; k -= 1) {
        const key = keys[k]!;
        const nextPath = path.length > 0 ? `${path}.${key}` : key;
        let entry: unknown;
        try {
          entry = Reflect.get(value, key);
        } catch {
          addError('INVALID_ENTRY', nextPath, `Failed to read property at ${nextPath}.`);
          continue;
        }
        stack.push({ value: entry, path: nextPath });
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
): void {
  if (!isRecord(mod)) {
    addError('INVALID_ENTRY', `${path}.${role}`, `Relic ${role} must be a non-null object.`);
    return;
  }
  // Single-read local snapshots (defense-in-depth alongside dataset-wide snapshotDatasetForValidation)
  const modValue = mod.value;
  const modType = mod.type;
  const modClan = mod.clan;
  const modElement = mod.element;
  const modStatusId = mod.statusId;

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

export function validateDataset(rawDataset: CodexDataset): ValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  const addError = (code: string, path: string, message: string): void => {
    errors.push({ code, severity: 'error', path, message });
  };
  const addWarning = (code: string, path: string, message: string): void => {
    warnings.push({ code, severity: 'warning', path, message });
  };

  // 0. [R171-3][P1] Single-read deep snapshot of entire input before BOTH string scanning and schema validation
  const snapshot = snapshotDatasetForValidation(rawDataset, addError);
  const dataset = snapshot.root as CodexDataset;

  // 1. Originality red line scan over every string in the single-read snapshot (incl. sparse/expando payloads)
  scanStringsRecursively(dataset, '', addError);
  for (let i = 0; i < snapshot.extraScanItems.length; i += 1) {
    const item = snapshot.extraScanItems[i]!;
    scanStringsRecursively(item.value, item.path, addError);
  }

  if (!isRecord(dataset)) {
    if (snapshot.root !== SNAPSHOT_THREW_SENTINEL) {
      addError('INVALID_ENTRY', '', 'Dataset must be a non-null object.');
    }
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

  const readCollection = <T>(name: keyof CodexDataset): readonly T[] => {
    try {
      const value: unknown = dataset[name];
      const snap = snapshotDenseArray<T>(value);
      if (!snap.ok) {
        if (snap.reason === 'not_array') {
          addError('INVALID_ENTRY', String(name), `Dataset.${String(name)} must be an array.`);
        } else if (snap.reason === 'sparse') {
          addError('INVALID_ENTRY', String(name), `Sparse array is not allowed at ${String(name)}.`);
        } else {
          addError('INVALID_ENTRY', String(name), `Reading dataset.${String(name)} threw an error.`);
        }
        return [];
      }
      return snap.items;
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

  for (let i = 0; i < skills.length; i += 1) {
    const basePath = `skills[${i}]`;
    try {
    const skill = skills[i];
    if (!isRecord(skill)) {
      addError('INVALID_ENTRY', basePath, `Skill entry at ${basePath} must be a non-null object.`);
      continue;
    }
    const skillIdLabel = safeDisplay(skill.id);
    registerId('skills', skillIdSet, skill.id, `${basePath}.id`);
    if (typeof skill.id === 'string' && skill.id.trim().length > 0 && !skillMap.has(skill.id)) {
      skillMap.set(skill.id, skill);
    }

    if (typeof skill.name !== 'string' || !SKILL_NAME_RE.test(skill.name)) {
      addError(
        'INVALID_SKILL_NAME',
        `${basePath}.name`,
        `Skill name "${safeDisplay(skill.name)}" must be 2-4 Chinese characters.`,
      );
    }
    if (typeof skill.name === 'string') {
      if (skillNameSet.has(skill.name)) {
        addError('DUPLICATE_NAME', `${basePath}.name`, `Duplicate skill name "${skill.name}".`);
      } else {
        skillNameSet.add(skill.name);
      }
    }

    if (skill.clan !== 'universal' && !CLAN_SET.has(skill.clan)) {
      addError('INVALID_CLAN', `${basePath}.clan`, `Invalid skill clan "${safeDisplay(skill.clan)}".`);
    }
    if (!ELEMENT_SET.has(skill.element)) {
      addError('INVALID_ELEMENT', `${basePath}.element`, `Invalid skill element "${safeDisplay(skill.element)}".`);
    }
    if (!TRIGGER_SET.has(skill.trigger)) {
      addError('INVALID_TRIGGER', `${basePath}.trigger`, `Invalid skill trigger "${safeDisplay(skill.trigger)}".`);
    }
    if (!TARGET_SET.has(skill.target)) {
      addError('INVALID_TARGET', `${basePath}.target`, `Invalid skill target "${safeDisplay(skill.target)}".`);
    }
    if (typeof skill.description !== 'string' || skill.description.trim().length === 0) {
      addError('MISSING_SKILL_DESCRIPTION', `${basePath}.description`, `Skill "${skillIdLabel}" must have a description.`);
    }
    if (!hasOnlyNonEmptyStrings(skill.tags)) {
      addError('MISSING_SKILL_TAGS', `${basePath}.tags`, `Skill "${skillIdLabel}" must have >= 1 non-empty tags.`);
    }
    if (
      skill.chargeGain !== undefined &&
      (!Number.isSafeInteger(skill.chargeGain) || skill.chargeGain < 0 || skill.chargeGain > MAX_SKILL_HITS)
    ) {
      addError(
        'INVALID_CHARGE_GAIN',
        `${basePath}.chargeGain`,
        `Skill "${skillIdLabel}" chargeGain must be an integer in [0, ${String(MAX_SKILL_HITS)}], got ${safeDisplay(skill.chargeGain)}.`,
      );
    }

    // Validate skill cost (single-read snapshot against getter TOCTOU)
    const rawCost = skill.cost;
    if (!isRecord(rawCost)) {
      addError('INVALID_SKILL_COST_TYPE', `${basePath}.cost`, `Skill "${skillIdLabel}" cost must be a non-null object.`);
    } else {
      const costType = rawCost.type;
      switch (costType) {
        case 'none':
          break;
        case 'hp_pct': {
          const costVal = rawCost.value;
          if (!Number.isFinite(costVal) || costVal <= 0 || costVal > 0.4) {
            addError(
              'INVALID_HP_PCT_COST',
              `${basePath}.cost.value`,
              `Skill "${skillIdLabel}" hp_pct cost must be in (0, 0.4], got ${safeDisplay(costVal)}.`,
            );
          }
          break;
        }
        case 'charge': {
          const costVal = rawCost.value;
          if (!Number.isSafeInteger(costVal) || costVal < 1 || costVal > MAX_SKILL_HITS) {
            addError(
              'INVALID_CHARGE_COST',
              `${basePath}.cost.value`,
              `Skill "${skillIdLabel}" charge cost must be an integer in [1, ${String(MAX_SKILL_HITS)}], got ${safeDisplay(costVal)}.`,
            );
          }
          break;
        }
        case 'cooldown': {
          const costVal = rawCost.value;
          if (!Number.isSafeInteger(costVal) || costVal < 1 || costVal > MAX_SKILL_HITS) {
            addError(
              'INVALID_COOLDOWN_COST',
              `${basePath}.cost.value`,
              `Skill "${skillIdLabel}" cooldown cost must be an integer in [1, ${String(MAX_SKILL_HITS)}], got ${safeDisplay(costVal)}.`,
            );
          }
          break;
        }
        case 'stacks': {
          const costStatusId = rawCost.statusId;
          const costVal = rawCost.value;
          const costFrom = rawCost.from;
          if (!STATUS_SET.has(costStatusId)) {
            addError(
              'INVALID_STACKS_COST',
              `${basePath}.cost.statusId`,
              `Skill "${skillIdLabel}" stacks cost has invalid statusId "${safeDisplay(costStatusId)}".`,
            );
          }
          if (!Number.isSafeInteger(costVal) || costVal < 1 || costVal > MAX_SKILL_HITS) {
            addError(
              'INVALID_STACKS_COST',
              `${basePath}.cost.value`,
              `Skill "${skillIdLabel}" stacks cost must be an integer in [1, ${String(MAX_SKILL_HITS)}], got ${safeDisplay(costVal)}.`,
            );
          }
          if (!DETONATE_FROM_SET.has(costFrom)) {
            addError(
              'INVALID_STACKS_COST',
              `${basePath}.cost.from`,
              `Skill "${skillIdLabel}" stacks cost has invalid from "${safeDisplay(costFrom)}".`,
            );
          }
          break;
        }
        default:
          addError(
            'INVALID_SKILL_COST_TYPE',
            `${basePath}.cost.type`,
            `Skill "${skillIdLabel}" has unknown cost type "${safeDisplay(costType)}".`,
          );
          break;
      }
    }

    const effectsSnap = snapshotDenseArray<SkillEffect>(skill.effects);
    if (!effectsSnap.ok) {
      if (effectsSnap.reason === 'not_array') {
        addError('EMPTY_SKILL_EFFECTS', `${basePath}.effects`, `Skill "${skillIdLabel}" must define at least 1 effect.`);
      } else if (effectsSnap.reason === 'sparse') {
        addError('INVALID_ENTRY', `${basePath}.effects`, `Sparse array is not allowed at ${basePath}.effects.`);
      } else {
        addError('INVALID_ENTRY', `${basePath}.effects`, `Reading ${basePath}.effects threw an error.`);
      }
      continue;
    }
    if (effectsSnap.items.length === 0) {
      addError('EMPTY_SKILL_EFFECTS', `${basePath}.effects`, `Skill "${skillIdLabel}" must define at least 1 effect.`);
      continue;
    }

    for (let j = 0; j < effectsSnap.items.length; j += 1) {
      const eff = effectsSnap.items[j]!;
      const effPath = `${basePath}.effects[${j}]`;
      if (!isRecord(eff)) {
        addError('INVALID_ENTRY', effPath, `Skill effect at ${effPath} must be a non-null object.`);
        continue;
      }
      if (!SKILL_EFFECT_KIND_SET.has(eff.kind)) {
        addError('INVALID_EFFECT_KIND', `${effPath}.kind`, `Unknown skill effect kind "${safeDisplay(eff.kind)}".`);
        continue;
      }
      if (
        (eff.kind === 'damage' || eff.kind === 'shield' || eff.kind === 'heal' || eff.kind === 'strip_shield') &&
        eff.power === undefined
      ) {
        addError(
          'MISSING_EFFECT_POWER',
          `${effPath}.power`,
          `Effect "${eff.kind}" requires positive integer power.`,
        );
      }
      if (
        eff.power !== undefined &&
        (!Number.isSafeInteger(eff.power) || eff.power < 1 || eff.power > MAX_SKILL_POWER)
      ) {
        addError(
          'INVALID_EFFECT_POWER',
          `${effPath}.power`,
          `Effect power must be an integer in [1, ${String(MAX_SKILL_POWER)}], got ${safeDisplay(eff.power)}.`,
        );
      }
      if (
        eff.hits !== undefined &&
        (!Number.isSafeInteger(eff.hits) || eff.hits < 1 || eff.hits > MAX_SKILL_HITS)
      ) {
        addError(
          'INVALID_EFFECT_HITS',
          `${effPath}.hits`,
          `Effect hits must be an integer in [1, ${String(MAX_SKILL_HITS)}], got ${safeDisplay(eff.hits)}.`,
        );
      }
      if (eff.pierceShield !== undefined && typeof eff.pierceShield !== 'boolean') {
        addError(
          'INVALID_PIERCE_SHIELD',
          `${effPath}.pierceShield`,
          `Effect pierceShield must be a boolean when provided, got ${safeDisplay(eff.pierceShield)}.`,
        );
      }
      if (
        eff.echoRatio !== undefined &&
        (!Number.isFinite(eff.echoRatio) || eff.echoRatio <= 0 || eff.echoRatio > 1)
      ) {
        addError(
          'INVALID_ECHO_RATIO',
          `${effPath}.echoRatio`,
          `Effect echoRatio must be in (0, 1], got ${safeDisplay(eff.echoRatio)}.`,
        );
      }
      if (eff.kind === 'calm_hostility') {
        if (
          eff.hostilityDelta === undefined ||
          !Number.isSafeInteger(eff.hostilityDelta) ||
          eff.hostilityDelta >= 0 ||
          eff.hostilityDelta < -MAX_SKILL_POWER
        ) {
          addError(
            'INVALID_HOSTILITY_DELTA',
            `${effPath}.hostilityDelta`,
            `calm_hostility effect requires integer hostilityDelta in [${String(-MAX_SKILL_POWER)}, -1], got ${safeDisplay(eff.hostilityDelta)}.`,
          );
        }
      }
      if (eff.kind === 'gain_charge') {
        if (
          eff.chargeGain === undefined ||
          !Number.isSafeInteger(eff.chargeGain) ||
          eff.chargeGain < 1 ||
          eff.chargeGain > MAX_SKILL_HITS
        ) {
          addError(
            'INVALID_CHARGE_GAIN',
            `${effPath}.chargeGain`,
            `gain_charge effect requires integer chargeGain in [1, ${String(MAX_SKILL_HITS)}], got ${safeDisplay(eff.chargeGain)}.`,
          );
        }
      }
      if (eff.kind === 'apply_status') {
        if (!isRecord(eff.status)) {
          addError('MISSING_STATUS_PAYLOAD', effPath, `apply_status effect requires status payload.`);
        } else {
          if (!STATUS_SET.has(eff.status.statusId)) {
            addError('INVALID_STATUS', `${effPath}.status.statusId`, `Invalid status "${safeDisplay(eff.status.statusId)}".`);
          }
          if (
            !Number.isSafeInteger(eff.status.stacks) ||
            eff.status.stacks < 1 ||
            eff.status.stacks > MAX_SKILL_HITS
          ) {
            addError(
              'INVALID_STATUS_STACKS',
              `${effPath}.status.stacks`,
              `Status stacks must be an integer in [1, ${String(MAX_SKILL_HITS)}].`,
            );
          }
          if (!STATUS_TARGET_SET.has(eff.status.target)) {
            addError('INVALID_STATUS_TARGET', `${effPath}.status.target`, `Invalid status target "${safeDisplay(eff.status.target)}".`);
          }
        }
      }
      if (eff.kind === 'detonate_status') {
        if (!isRecord(eff.detonate)) {
          addError('MISSING_DETONATE_PAYLOAD', effPath, `detonate_status effect requires detonate payload.`);
        } else {
          if (!STATUS_SET.has(eff.detonate.statusId)) {
            addError(
              'INVALID_STATUS',
              `${effPath}.detonate.statusId`,
              `Invalid detonate status "${safeDisplay(eff.detonate.statusId)}".`,
            );
          }
          if (
            !Number.isSafeInteger(eff.detonate.powerPerStack) ||
            eff.detonate.powerPerStack < 1 ||
            eff.detonate.powerPerStack > MAX_SKILL_POWER
          ) {
            addError(
              'INVALID_DETONATE_POWER',
              `${effPath}.detonate.powerPerStack`,
              `Detonate powerPerStack must be an integer in [1, ${String(MAX_SKILL_POWER)}], got ${safeDisplay(eff.detonate.powerPerStack)}.`,
            );
          }
          if (
            !DETONATE_FROM_SET.has(eff.detonate.from) ||
            typeof eff.detonate.consumeAll !== 'boolean' ||
            (eff.detonate.bonusEffect !== undefined && !DETONATE_BONUS_SET.has(eff.detonate.bonusEffect))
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
    if (!isRecord(sp)) {
      addError('INVALID_ENTRY', basePath, `Species entry at ${basePath} must be a non-null object.`);
      continue;
    }
    const spIdRaw = sp.id;
    const spRarity = sp.rarity;
    const spElement = sp.element;
    const spIdLabel = safeDisplay(spIdRaw);
    registerId('species', speciesIdSet, spIdRaw, `${basePath}.id`);
    // Strictly first-wins parity with content-pack.ts: lock first occurrence even if its rarity is invalid
    if (
      typeof spIdRaw === 'string' &&
      spIdRaw.trim().length > 0 &&
      !speciesRarityById.has(spIdRaw)
    ) {
      speciesRarityById.set(spIdRaw, RARITY_SET.has(spRarity) ? spRarity : undefined);
    }

    if (typeof sp.name !== 'string' || !SPECIES_NAME_RE.test(sp.name)) {
      addError(
        'INVALID_SPECIES_NAME',
        `${basePath}.name`,
        `Species name "${safeDisplay(sp.name)}" must be 3-5 Chinese characters.`,
      );
    }
    if (typeof sp.name === 'string') {
      if (speciesNameSet.has(sp.name)) {
        addError('DUPLICATE_NAME', `${basePath}.name`, `Duplicate species name "${sp.name}".`);
      } else {
        speciesNameSet.add(sp.name);
      }
    }

    if (!CLAN_SET.has(sp.clan)) {
      addError('INVALID_CLAN', `${basePath}.clan`, `Invalid species clan "${safeDisplay(sp.clan)}".`);
    } else {
      const expectedSuffix = CLAN_SUFFIX[sp.clan];
      if (typeof sp.name === 'string' && !sp.name.endsWith(expectedSuffix)) {
        addError(
          'INVALID_CLAN_SUFFIX',
          `${basePath}.name`,
          `Species "${sp.name}" (clan "${sp.clan}") must end with "${expectedSuffix}".`,
        );
      }
    }

    if (!ELEMENT_SET.has(spElement) || ELEMENT_WEAKNESS[spElement] === undefined) {
      addError('INVALID_ELEMENT', `${basePath}.element`, `Invalid species element "${safeDisplay(spElement)}".`);
    }
    if (!RARITY_SET.has(spRarity)) {
      addError('INVALID_RARITY', `${basePath}.rarity`, `Invalid species rarity "${safeDisplay(spRarity)}".`);
    }
    if (!ROLE_SET.has(sp.role)) {
      addError('INVALID_ROLE', `${basePath}.role`, `Invalid species role "${safeDisplay(sp.role)}".`);
    }
    if (!ROW_SET.has(sp.preferredRow)) {
      addError('INVALID_ROW', `${basePath}.preferredRow`, `Invalid preferredRow "${safeDisplay(sp.preferredRow)}".`);
    }

    if (typeof sp.weaknessNote !== 'string' || sp.weaknessNote.trim().length === 0) {
      addError('MISSING_WEAKNESS_NOTE', `${basePath}.weaknessNote`, `Species "${spIdLabel}" must declare weaknessNote.`);
    }
    if (!hasOnlyNonEmptyStrings(sp.weaknessTags)) {
      addError('MISSING_WEAKNESS_TAGS', `${basePath}.weaknessTags`, `Species "${spIdLabel}" must have >= 1 non-empty weaknessTags.`);
    }
    if (typeof sp.lore !== 'string' || sp.lore.trim().length === 0) {
      addError('MISSING_LORE', `${basePath}.lore`, `Species "${spIdLabel}" must have lore text.`);
    }
    if (sp.playstyleTip !== undefined && (typeof sp.playstyleTip !== 'string' || sp.playstyleTip.trim().length === 0)) {
      addError(
        'EMPTY_PLAYSTYLE_TIP',
        `${basePath}.playstyleTip`,
        `Species "${spIdLabel}" playstyleTip must be non-empty when provided.`,
      );
    }

    if (!Number.isFinite(sp.baseBondRate) || sp.baseBondRate < 0.15 || sp.baseBondRate > 0.55) {
      addError(
        'INVALID_BOND_RATE',
        `${basePath}.baseBondRate`,
        `Species "${spIdLabel}" baseBondRate must be in [0.15, 0.55], got ${safeDisplay(sp.baseBondRate)}.`,
      );
    }
    if (!Number.isInteger(sp.baseHostility) || sp.baseHostility < 10 || sp.baseHostility > 60) {
      addError(
        'INVALID_HOSTILITY',
        `${basePath}.baseHostility`,
        `Species "${spIdLabel}" baseHostility must be an integer in [10, 60], got ${safeDisplay(sp.baseHostility)}.`,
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

    if (
      sp.startingShield !== undefined &&
      (!Number.isSafeInteger(sp.startingShield) || sp.startingShield < 0 || sp.startingShield > MAX_SKILL_POWER)
    ) {
      addError(
        'INVALID_STARTING_SHIELD',
        `${basePath}.startingShield`,
        `Species "${spIdLabel}" startingShield must be an integer in [0, ${String(MAX_SKILL_POWER)}], got ${safeDisplay(sp.startingShield)}.`,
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
      if (!isRecord(spBondCondition) || !BOND_CONDITION_TYPE_SET.has(spBondCondition.type)) {
        addError(
          'INVALID_BOND_CONDITION',
          `${basePath}.bondCondition`,
          `Species "${spIdLabel}" has invalid bondCondition type.`,
        );
      } else {
        const condType = spBondCondition.type;
        if (typeof spBondCondition.description !== 'string' || spBondCondition.description.trim().length === 0) {
          addError(
            'EMPTY_BOND_CONDITION_DESC',
            `${basePath}.bondCondition.description`,
            `Species "${spIdLabel}" bondCondition requires non-empty description.`,
          );
        }
        if (
          condType === 'min_weakness' &&
          (!Number.isSafeInteger(spBondCondition.stacks) ||
            spBondCondition.stacks < 1 ||
            spBondCondition.stacks > MAX_SKILL_HITS)
        ) {
          addError(
            'INVALID_BOND_CONDITION',
            `${basePath}.bondCondition.stacks`,
            `min_weakness stacks must be an integer in [1, ${String(MAX_SKILL_HITS)}].`,
          );
        }
        if (
          condType === 'hp_below_pct' &&
          (!Number.isInteger(spBondCondition.pct) ||
            spBondCondition.pct <= 0 ||
            spBondCondition.pct >= 100)
        ) {
          addError(
            'INVALID_BOND_CONDITION',
            `${basePath}.bondCondition.pct`,
            `hp_below_pct pct must be an integer in (0, 100), got ${safeDisplay(spBondCondition.pct)}.`,
          );
        }
        if (condType === 'element_counter_hit') {
          const condElem = spBondCondition.element;
          if (!ELEMENT_SET.has(condElem) || (ELEMENT_SET.has(spElement) && condElem !== ELEMENT_WEAKNESS[spElement])) {
            addError(
              'INVALID_BOND_CONDITION',
              `${basePath}.bondCondition.element`,
              `Invalid bondCondition element "${safeDisplay(condElem)}" for species element "${safeDisplay(spElement)}".`,
            );
          }
        }
      }
    }

    // Validate species skill references and anti-deadlock invariant (single-read dense snapshot)
    const rawSkillIds = sp.skillIds;
    const skillIdsSnap = snapshotDenseArray<string>(rawSkillIds);
    if (!skillIdsSnap.ok) {
      if (skillIdsSnap.reason === 'sparse') {
        addError('INVALID_ENTRY', `${basePath}.skillIds`, `Sparse array is not allowed at ${basePath}.skillIds.`);
      } else if (skillIdsSnap.reason === 'threw') {
        addError('INVALID_ENTRY', `${basePath}.skillIds`, `Reading ${basePath}.skillIds threw an error.`);
      }
      addError(
        'INVALID_SKILL_COUNT',
        `${basePath}.skillIds`,
        `Species "${spIdLabel}" must reference exactly 3 skills, got ${safeDisplay(rawSkillIds)}.`,
      );
    } else if (skillIdsSnap.items.length !== 3) {
      addError(
        'INVALID_SKILL_COUNT',
        `${basePath}.skillIds`,
        `Species "${spIdLabel}" must reference exactly 3 skills, got ${String(skillIdsSnap.items.length)}.`,
      );
    }
    const localSkills = new Set<string>();
    let hasZeroCostActive = false;
    let activeSkillCount = 0;

    const skillIdItems = skillIdsSnap.ok ? skillIdsSnap.items : [];
    for (let s = 0; s < skillIdItems.length; s += 1) {
      const skillId = skillIdItems[s]!;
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
          if (isRecord(resolvedSkill.cost) && resolvedSkill.cost.type === 'none') {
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
    try {
      const skill = skills[i];
      if (!isRecord(skill) || typeof skill.id !== 'string') {
        continue;
      }
      if (!referencedSkillIds.has(skill.id)) {
        addError(
          'ORPHAN_SKILL',
          `skills[${i}].id`,
          `Skill "${skill.id}" (${safeDisplay(skill.name)}) is not referenced by any species.`,
        );
      }
    } catch {
      addError('INVALID_ENTRY', `skills[${i}]`, `Skill entry at skills[${i}] threw while reading properties.`);
    }
  }

  // 4. Validate Relics
  const relicIdSet = new Set<string>();
  const relicNameSet = new Set<string>();

  for (let i = 0; i < relics.length; i += 1) {
    const basePath = `relics[${i}]`;
    try {
    const relic = relics[i];
    if (!isRecord(relic)) {
      addError('INVALID_ENTRY', basePath, `Relic entry at ${basePath} must be a non-null object.`);
      continue;
    }
    const relicIdLabel = safeDisplay(relic.id);
    registerId('relics', relicIdSet, relic.id, `${basePath}.id`);

    if (typeof relic.name !== 'string' || !RELIC_NAME_RE.test(relic.name)) {
      addError(
        'INVALID_RELIC_NAME',
        `${basePath}.name`,
        `Relic name "${safeDisplay(relic.name)}" must be 2-6 Chinese characters.`,
      );
    }
    if (typeof relic.name === 'string') {
      if (relicNameSet.has(relic.name)) {
        addError('DUPLICATE_NAME', `${basePath}.name`, `Duplicate relic name "${relic.name}".`);
      } else {
        relicNameSet.add(relic.name);
      }
    }

    if (!RELIC_CATEGORY_SET.has(relic.category)) {
      addError('INVALID_RELIC_CATEGORY', `${basePath}.category`, `Invalid relic category "${safeDisplay(relic.category)}".`);
    }
    if (!NON_BOSS_RARITY_SET.has(relic.rarity)) {
      addError('INVALID_RELIC_RARITY', `${basePath}.rarity`, `Invalid relic rarity "${safeDisplay(relic.rarity)}".`);
    }
    if (!hasOnlyNonEmptyStrings(relic.synergyTags)) {
      addError('MISSING_SYNERGY_TAGS', `${basePath}.synergyTags`, `Relic "${relicIdLabel}" must have >= 1 synergy tag.`);
    }
    if (typeof relic.benefitText !== 'string' || relic.benefitText.trim().length === 0) {
      addError('MISSING_BENEFIT_TEXT', `${basePath}.benefitText`, `Relic "${relicIdLabel}" requires benefitText.`);
    }
    if (typeof relic.drawbackText !== 'string' || relic.drawbackText.trim().length === 0) {
      addError('MISSING_DRAWBACK_TEXT', `${basePath}.drawbackText`, `Relic "${relicIdLabel}" requires drawbackText.`);
    }
    if (typeof relic.lore !== 'string' || relic.lore.trim().length === 0) {
      addError('MISSING_LORE', `${basePath}.lore`, `Relic "${relicIdLabel}" requires lore.`);
    }

    validateRelicModifier(relic.benefit, 'benefit', basePath, addError);
    validateRelicModifier(relic.drawback, 'drawback', basePath, addError);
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
    if (!isRecord(affix)) {
      addError('INVALID_ENTRY', basePath, `Affix entry at ${basePath} must be a non-null object.`);
      continue;
    }
    const affixIdLabel = safeDisplay(affix.id);
    registerId('affixes', affixIdSet, affix.id, `${basePath}.id`);

    if (typeof affix.name !== 'string' || !AFFIX_NAME_RE.test(affix.name)) {
      addError(
        'INVALID_AFFIX_NAME',
        `${basePath}.name`,
        `Affix name "${safeDisplay(affix.name)}" must be 2-4 Chinese characters.`,
      );
    }
    if (typeof affix.name === 'string') {
      if (affixNameSet.has(affix.name)) {
        addError('DUPLICATE_NAME', `${basePath}.name`, `Duplicate affix name "${affix.name}".`);
      } else {
        affixNameSet.add(affix.name);
      }
    }

    if (!NON_BOSS_RARITY_SET.has(affix.rarity)) {
      addError('INVALID_AFFIX_RARITY', `${basePath}.rarity`, `Invalid affix rarity "${safeDisplay(affix.rarity)}".`);
    }
    if (typeof affix.description !== 'string' || affix.description.trim().length === 0) {
      addError('MISSING_AFFIX_DESC', `${basePath}.description`, `Affix "${affixIdLabel}" requires description.`);
    }
    const rawBonusStatus = affix.bonusStatus;
    if (rawBonusStatus !== undefined && !STATUS_SET.has(rawBonusStatus)) {
      addError('INVALID_STATUS', `${basePath}.bonusStatus`, `Invalid affix bonusStatus "${safeDisplay(rawBonusStatus)}".`);
    }

    const rawStatMods = affix.statMods;
    const statModsEntries = isRecord(rawStatMods) ? Object.entries(rawStatMods) : null;
    if (statModsEntries === null) {
      addError('INVALID_AFFIX_STAT_MOD', `${basePath}.statMods`, `Affix "${affixIdLabel}" statMods must be an object.`);
    } else {
      for (const [statKey, val] of statModsEntries) {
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
      }
    }
    const rawStatPctMods = affix.statPctMods;
    const statPctModsEntries = rawStatPctMods !== undefined && isRecord(rawStatPctMods) ? Object.entries(rawStatPctMods) : null;
    if (rawStatPctMods !== undefined) {
      if (statPctModsEntries === null) {
        addError('INVALID_AFFIX_STAT_MOD', `${basePath}.statPctMods`, `Affix "${affixIdLabel}" statPctMods must be an object.`);
      } else {
        for (const [statKey, val] of statPctModsEntries) {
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
        }
      }
    }

    const flatValues =
      statModsEntries !== null
        ? statModsEntries
            .filter(([k, v]) => AFFIX_STAT_KEY_SET.has(k) && typeof v === 'number' && Number.isFinite(v) && v !== 0)
            .map(([, v]) => v as number)
        : [];
    const pctValues =
      statPctModsEntries !== null
        ? statPctModsEntries
            .filter(([k, v]) => AFFIX_STAT_KEY_SET.has(k) && typeof v === 'number' && Number.isFinite(v) && v !== 0)
            .map(([, v]) => v as number)
        : [];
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
    if (!isRecord(enc)) {
      addError('INVALID_ENTRY', basePath, `Encounter entry at ${basePath} must be a non-null object.`);
      continue;
    }
    const encIdLabel = safeDisplay(enc.id);
    registerId('encounters', encounterIdSet, enc.id, `${basePath}.id`);

    if (typeof enc.name !== 'string' || enc.name.trim().length === 0) {
      addError('INVALID_ENCOUNTER_NAME', `${basePath}.name`, `Encounter "${encIdLabel}" must have a non-empty name.`);
    }
    const encKind = enc.kind;
    const encAllowEvade = enc.allowEvade;
    const encIdRaw = enc.id;
    const floorMin = enc.floorMin;
    const floorMax = enc.floorMax;
    if (!ENCOUNTER_KIND_SET.has(encKind)) {
      addError(
        'INVALID_ENCOUNTER_KIND',
        `${basePath}.kind`,
        `Encounter "${encIdLabel}" has invalid kind "${safeDisplay(encKind)}".`,
      );
    }
    const floorMinValid = Number.isInteger(floorMin) && floorMin >= 1 && floorMin <= MAX_VALID_FLOOR;
    if (!floorMinValid) {
      addError(
        'INVALID_FLOOR_RANGE',
        `${basePath}.floorMin`,
        `Encounter "${encIdLabel}" floorMin must be integer in [1, ${String(MAX_VALID_FLOOR)}].`,
      );
    }
    const floorMaxValid =
      Number.isInteger(floorMax) &&
      floorMax >= 1 &&
      floorMax <= MAX_VALID_FLOOR &&
      (!floorMinValid || floorMax >= floorMin);
    if (!floorMaxValid) {
      addError(
        'INVALID_FLOOR_RANGE',
        `${basePath}.floorMax`,
        `Encounter "${encIdLabel}" floorMax must be integer in [floorMin, ${String(MAX_VALID_FLOOR)}].`,
      );
    } else if (floorMinValid && floorMax > maxFloor) {
      maxFloor = Math.min(floorMax, MAX_VALID_FLOOR);
    }
    const encWeight = enc.weight;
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
      !Number.isSafeInteger(enc.rewardRelicChoices) ||
      enc.rewardRelicChoices < 0 ||
      enc.rewardRelicChoices > MAX_REWARD_RELIC_CHOICES
    ) {
      addError(
        'INVALID_REWARD_CHOICES',
        `${basePath}.rewardRelicChoices`,
        `Encounter "${encIdLabel}" rewardRelicChoices must be an integer in [0, ${String(MAX_REWARD_RELIC_CHOICES)}], got ${safeDisplay(enc.rewardRelicChoices)}.`,
      );
    }
    const enemiesSnap = snapshotDenseArray<EncounterDef['enemies'][number]>(enc.enemies);
    if (!enemiesSnap.ok) {
      if (enemiesSnap.reason === 'not_array') {
        addError('EMPTY_ENCOUNTER_ENEMIES', `${basePath}.enemies`, `Encounter "${encIdLabel}" must have >= 1 enemy.`);
      } else if (enemiesSnap.reason === 'sparse') {
        addError('INVALID_ENTRY', `${basePath}.enemies`, `Sparse array is not allowed at ${basePath}.enemies.`);
      } else {
        addError('INVALID_ENTRY', `${basePath}.enemies`, `Reading ${basePath}.enemies threw an error.`);
      }
      continue;
    }
    if (enemiesSnap.items.length === 0) {
      addError('EMPTY_ENCOUNTER_ENEMIES', `${basePath}.enemies`, `Encounter "${encIdLabel}" must have >= 1 enemy.`);
      continue;
    }

    for (let j = 0; j < enemiesSnap.items.length; j += 1) {
      const slot = enemiesSnap.items[j]!;
      const slotPath = `${basePath}.enemies[${j}]`;
      if (!isRecord(slot)) {
        addError('INVALID_ENTRY', slotPath, `Encounter slot at ${slotPath} must be a non-null object.`);
        continue;
      }
      if (!speciesIdSet.has(slot.speciesId)) {
        addError(
          'BROKEN_ENCOUNTER_SPECIES_REF',
          `${slotPath}.speciesId`,
          `Encounter "${encIdLabel}" references missing species "${safeDisplay(slot.speciesId)}".`,
        );
      }
      if (!ROW_SET.has(slot.row)) {
        addError('INVALID_ROW', `${slotPath}.row`, `Invalid encounter slot row "${safeDisplay(slot.row)}".`);
      }
      if (!isPositiveFinite(slot.levelScale) || slot.levelScale > MAX_LEVEL_SCALE) {
        addError(
          'INVALID_LEVEL_SCALE',
          `${slotPath}.levelScale`,
          `Encounter slot levelScale must be in (0, ${String(MAX_LEVEL_SCALE)}], got ${safeDisplay(slot.levelScale)}.`,
        );
      }
      if (
        slot.extraShield !== undefined &&
        (!Number.isSafeInteger(slot.extraShield) || slot.extraShield < 0 || slot.extraShield > MAX_SKILL_POWER)
      ) {
        addError(
          'INVALID_EXTRA_SHIELD',
          `${slotPath}.extraShield`,
          `Encounter slot extraShield must be an integer in [0, ${String(MAX_SKILL_POWER)}], got ${safeDisplay(slot.extraShield)}.`,
        );
      }
    }

    // Mirror content-pack.ts slot selection (filter named non-empty slots BEFORE index-0/lead selection)
    // to detect fully shadowed encounters that would vanish from CONTENT_PACK.encounters
    if (floorMinValid && floorMaxValid && ENCOUNTER_KIND_SET.has(encKind) && weightValid) {
      const isNamedSlot = (slot: EncounterDef['enemies'][number]): boolean =>
        isRecord(slot) && typeof slot.speciesId === 'string' && slot.speciesId.trim().length > 0;
      const namedEnemies = enemiesSnap.items.filter(isNamedSlot);
      const isHighTierLead = (slot: EncounterDef['enemies'][number]): boolean => {
        const rarity = speciesRarityById.get(slot.speciesId.trim());
        return rarity === 'rare' || rarity === 'boss';
      };
      const selectedSlots =
        encKind === 'normal' || namedEnemies.length <= 1
          ? namedEnemies
          : encKind === 'boss'
            ? (() => {
                const highTierLeads = namedEnemies.filter(isHighTierLead);
                return highTierLeads.length > 0 ? highTierLeads : namedEnemies.slice(0, 1);
              })()
            : namedEnemies.filter((s, idx) => idx === 0 || isHighTierLead(s));
      if (selectedSlots.length > 0) {
        const encId = typeof encIdRaw === 'string' ? encIdRaw.trim() : '';
        let claimedAny = false;
        for (const slot of selectedSlots) {
          const key = `${String(floorMin)}|${String(floorMax)}|${slot.speciesId.trim()}|${encKind}`;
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
            `Encounter "${encIdLabel}" has all selected slots shadowed by earlier encounters in (${String(floorMin)}..${String(floorMax)}, ${encKind}) and would be dropped from CONTENT_PACK.`,
          );
        }
      }
    }
    if (floorMinValid && floorMaxValid) {
      safeFloorEncounters.push({
        id: encIdRaw,
        floorMin,
        floorMax,
        kind: encKind,
        allowEvade: encAllowEvade,
      });
    }
    } catch {
      addError('INVALID_ENTRY', basePath, `Encounter entry at ${basePath} threw while reading properties.`);
    }
  }

  maxFloor = Math.min(maxFloor, MAX_VALID_FLOOR);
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
