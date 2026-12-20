import type { ContentPack, RelicInstance } from '../types';

export const RELIC_SYNERGY_TAGS = Object.freeze([
  'corrode',
  'ember',
  'echo',
  'seal',
  'bond',
  'breaker',
  'sustain',
  'burst',
] as const);

export type RelicSynergyTag = (typeof RELIC_SYNERGY_TAGS)[number];

export type RelicSynergyTier = 1 | 2;

export interface RelicSynergyTierBonus {
  readonly offenseBp?: number;
  readonly detonateOffenseBp?: number;
  readonly defenseBp?: number;
  readonly echoDamageBp?: number;
  readonly echoRatioDeltaBp?: number;
  readonly selfHpCostDeltaBp?: number;
  readonly pactBonusBp?: number;
  readonly breakWeaknessEnemyStacks?: number;
  readonly onHitHealBp?: number;
  readonly floorHealDeltaBp?: number;
  readonly battleStartShieldActive?: number;
  readonly battleStartChargeParty?: number;
  readonly battleStartHostilityDelta?: number;
}

export interface RelicSynergyTierRule {
  readonly tag: RelicSynergyTag;
  readonly tier: RelicSynergyTier;
  readonly threshold: 2 | 3;
  readonly bonus: RelicSynergyTierBonus;
}

export interface ActiveRelicSynergy {
  readonly tag: RelicSynergyTag;
  readonly count: number;
  readonly activeTier: RelicSynergyTier;
  readonly nextThreshold: 3 | null;
}

export interface RelicSynergyAggregatedBonus {
  readonly offenseBp: number;
  readonly detonateOffenseBp: number;
  readonly defenseBp: number;
  readonly echoDamageBp: number;
  readonly echoRatioDeltaBp: number;
  readonly selfHpCostDeltaBp: number;
  readonly pactBonusBp: number;
  readonly breakWeaknessEnemyStacks: number;
  readonly onHitHealBp: number;
  readonly floorHealDeltaBp: number;
  readonly battleStartShieldActive: number;
  readonly battleStartChargeParty: number;
  readonly battleStartHostilityDelta: number;
}

export interface RelicSynergyEvaluation {
  readonly counts: Readonly<Record<RelicSynergyTag, number>>;
  readonly activeTiers: readonly ActiveRelicSynergy[];
  readonly bonuses: RelicSynergyAggregatedBonus;
}

const MIN_MULT_DELTA_BP = -7500;
const MAX_MULT_DELTA_BP = 20000;
const MIN_ECHO_RATIO_DELTA_BP = -10000;
const MAX_ECHO_RATIO_DELTA_BP = 20000;
const MIN_SELF_HP_COST_DELTA_BP = -7500;
const MAX_SELF_HP_COST_DELTA_BP = 10000;
const MAX_PACT_BONUS_BP = 5000;
const MAX_STATUS_BONUS = 10;
const MAX_HP_BP_OP = 5000;
const MAX_FLOOR_HEAL_DELTA_BP = 5000;
const MAX_FLAT_SHIELD = 10000;
const MAX_FLAT_CHARGE = 10;
const MAX_HOSTILITY_DELTA = 1000;
const MAX_CONTENT_RELICS_SCAN = 2048;
const MAX_RUN_RELICS_SCAN = 512;
const MAX_SYNERGY_TAGS_SCAN = 32;

const SLOT_SKIP = Object.freeze({});
const SLOT_ABORT = Object.freeze({});

const HAS_OWN = Object.prototype.hasOwnProperty;

const RELIC_SYNERGY_TAG_BIT: ReadonlyMap<string, number> = new Map(
  RELIC_SYNERGY_TAGS.map((tag, idx) => [tag, 1 << idx]),
);

const FROZEN_RELIC_TAG_MASK_BY_ID_CACHE = new WeakMap<
  readonly unknown[],
  ReadonlyMap<string, number>
>();

const UNCACHEABLE_FROZEN_RELICS_CACHE = new WeakSet<readonly unknown[]>();

export const RELIC_SYNERGY_TIER_RULES: readonly RelicSynergyTierRule[] = Object.freeze([
  Object.freeze({
    tag: 'corrode',
    tier: 1,
    threshold: 2,
    bonus: Object.freeze({ detonateOffenseBp: 800 }),
  }),
  Object.freeze({
    tag: 'corrode',
    tier: 2,
    threshold: 3,
    bonus: Object.freeze({ detonateOffenseBp: 1500, offenseBp: 400 }),
  }),
  Object.freeze({
    tag: 'ember',
    tier: 1,
    threshold: 2,
    bonus: Object.freeze({ offenseBp: 600, selfHpCostDeltaBp: -1500 }),
  }),
  Object.freeze({
    tag: 'ember',
    tier: 2,
    threshold: 3,
    bonus: Object.freeze({ offenseBp: 1200, selfHpCostDeltaBp: -2500 }),
  }),
  Object.freeze({
    tag: 'echo',
    tier: 1,
    threshold: 2,
    bonus: Object.freeze({ echoDamageBp: 800, battleStartChargeParty: 1 }),
  }),
  Object.freeze({
    tag: 'echo',
    tier: 2,
    threshold: 3,
    bonus: Object.freeze({ echoDamageBp: 1500, echoRatioDeltaBp: 1500, battleStartChargeParty: 1 }),
  }),
  Object.freeze({
    tag: 'seal',
    tier: 1,
    threshold: 2,
    bonus: Object.freeze({ battleStartShieldActive: 5, defenseBp: -500 }),
  }),
  Object.freeze({
    tag: 'seal',
    tier: 2,
    threshold: 3,
    bonus: Object.freeze({ battleStartShieldActive: 10, defenseBp: -1000 }),
  }),
  Object.freeze({
    tag: 'bond',
    tier: 1,
    threshold: 2,
    bonus: Object.freeze({ pactBonusBp: 700 }),
  }),
  Object.freeze({
    tag: 'bond',
    tier: 2,
    threshold: 3,
    bonus: Object.freeze({ pactBonusBp: 1400, battleStartHostilityDelta: -8 }),
  }),
  Object.freeze({
    tag: 'breaker',
    tier: 1,
    threshold: 2,
    bonus: Object.freeze({ breakWeaknessEnemyStacks: 1, offenseBp: 400 }),
  }),
  Object.freeze({
    tag: 'breaker',
    tier: 2,
    threshold: 3,
    bonus: Object.freeze({ breakWeaknessEnemyStacks: 2, offenseBp: 900 }),
  }),
  Object.freeze({
    tag: 'sustain',
    tier: 1,
    threshold: 2,
    bonus: Object.freeze({ floorHealDeltaBp: 800, onHitHealBp: 200 }),
  }),
  Object.freeze({
    tag: 'sustain',
    tier: 2,
    threshold: 3,
    bonus: Object.freeze({ floorHealDeltaBp: 1500, onHitHealBp: 400 }),
  }),
  Object.freeze({
    tag: 'burst',
    tier: 1,
    threshold: 2,
    bonus: Object.freeze({ offenseBp: 700, battleStartChargeParty: 1 }),
  }),
  Object.freeze({
    tag: 'burst',
    tier: 2,
    threshold: 3,
    bonus: Object.freeze({ offenseBp: 1300, battleStartChargeParty: 1, detonateOffenseBp: 500 }),
  }),
]);

const TIER_1_BONUS_BY_TAG_INDEX: readonly (RelicSynergyTierBonus | undefined)[] = Object.freeze(
  RELIC_SYNERGY_TAGS.map(
    (tag) => RELIC_SYNERGY_TIER_RULES.find((rule) => rule.tag === tag && rule.tier === 1)?.bonus,
  ),
);

const TIER_2_BONUS_BY_TAG_INDEX: readonly (RelicSynergyTierBonus | undefined)[] = Object.freeze(
  RELIC_SYNERGY_TAGS.map(
    (tag) => RELIC_SYNERGY_TIER_RULES.find((rule) => rule.tag === tag && rule.tier === 2)?.bonus,
  ),
);

export const EMPTY_RELIC_SYNERGY_COUNTS: Readonly<Record<RelicSynergyTag, number>> = Object.freeze({
  corrode: 0,
  ember: 0,
  echo: 0,
  seal: 0,
  bond: 0,
  breaker: 0,
  sustain: 0,
  burst: 0,
});

export const EMPTY_RELIC_SYNERGY_BONUSES: RelicSynergyAggregatedBonus = Object.freeze({
  offenseBp: 0,
  detonateOffenseBp: 0,
  defenseBp: 0,
  echoDamageBp: 0,
  echoRatioDeltaBp: 0,
  selfHpCostDeltaBp: 0,
  pactBonusBp: 0,
  breakWeaknessEnemyStacks: 0,
  onHitHealBp: 0,
  floorHealDeltaBp: 0,
  battleStartShieldActive: 0,
  battleStartChargeParty: 0,
  battleStartHostilityDelta: 0,
});

export const EMPTY_RELIC_SYNERGY_EVALUATION: RelicSynergyEvaluation = Object.freeze({
  counts: EMPTY_RELIC_SYNERGY_COUNTS,
  activeTiers: Object.freeze([]),
  bonuses: EMPTY_RELIC_SYNERGY_BONUSES,
});

function clampInt(value: number, min: number, max: number, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    const safeFallback = fallback < min ? min : fallback > max ? max : fallback;
    return safeFallback === 0 ? 0 : safeFallback;
  }
  const floored = Math.floor(value);
  const clamped = floored < min ? min : floored > max ? max : floored;
  return clamped === 0 ? 0 : clamped;
}

function safeIsArray(value: unknown): value is readonly unknown[] {
  if (value === null || value === undefined || typeof value !== 'object') {
    return false;
  }
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
}

function isNonArrayObject(value: unknown): value is Record<string, unknown> {
  if (value === null || value === undefined || typeof value !== 'object') {
    return false;
  }
  try {
    return !Array.isArray(value);
  } catch {
    return false;
  }
}

function safeGetProp(obj: unknown, key: string): unknown {
  if (!isNonArrayObject(obj)) {
    return undefined;
  }
  try {
    return obj[key];
  } catch {
    return undefined;
  }
}

function safeReadArrayLength(arr: readonly unknown[]): number {
  try {
    const len: unknown = arr.length;
    if (typeof len !== 'number' || !Number.isInteger(len) || len < 0) {
      return -1;
    }
    return len;
  } catch {
    return -1;
  }
}

function safeIsFrozen(value: object): boolean {
  try {
    return Object.isFrozen(value);
  } catch {
    return false;
  }
}

function isFrozenDataDescriptor(
  desc: PropertyDescriptor | undefined,
): desc is PropertyDescriptor {
  return (
    desc !== undefined &&
    desc.configurable === false &&
    desc.writable === false &&
    desc.get === undefined &&
    desc.set === undefined &&
    HAS_OWN.call(desc, 'value')
  );
}

function verifyFrozenArrayLength(arr: readonly unknown[], expectedLen: number): boolean {
  let lenDesc: PropertyDescriptor | undefined;
  try {
    lenDesc = Object.getOwnPropertyDescriptor(arr, 'length');
  } catch {
    return false;
  }
  if (!isFrozenDataDescriptor(lenDesc) || !Object.is(lenDesc.value, expectedLen)) {
    return false;
  }
  try {
    return Object.is(arr.length, expectedLen);
  } catch {
    return false;
  }
}

function safeReadArraySlot(arr: readonly unknown[], index: number): unknown {
  let hasOwn: boolean;
  try {
    hasOwn = HAS_OWN.call(arr, index);
  } catch {
    return safeIsArray(arr) ? SLOT_SKIP : SLOT_ABORT;
  }
  if (!hasOwn) {
    return SLOT_SKIP;
  }
  try {
    return arr[index];
  } catch {
    return safeIsArray(arr) ? SLOT_SKIP : SLOT_ABORT;
  }
}

function tryBuildFrozenTagMaskCache(
  contentRelics: readonly unknown[],
  contentRelicsLen: number,
): ReadonlyMap<string, number> | null {
  if (
    contentRelicsLen > MAX_CONTENT_RELICS_SCAN ||
    !verifyFrozenArrayLength(contentRelics, contentRelicsLen)
  ) {
    return null;
  }

  const tagMaskById = new Map<string, number>();
  for (let i = 0; i < contentRelicsLen; i += 1) {
    let slotDesc: PropertyDescriptor | undefined;
    try {
      slotDesc = Object.getOwnPropertyDescriptor(contentRelics, i);
    } catch {
      return null;
    }
    if (!isFrozenDataDescriptor(slotDesc)) {
      return null;
    }
    let def: unknown;
    try {
      def = contentRelics[i];
    } catch {
      return null;
    }
    if (!Object.is(def, slotDesc.value) || !isNonArrayObject(def) || !safeIsFrozen(def)) {
      return null;
    }

    let idDesc: PropertyDescriptor | undefined;
    try {
      idDesc = Object.getOwnPropertyDescriptor(def, 'id');
    } catch {
      return null;
    }
    if (!isFrozenDataDescriptor(idDesc)) {
      return null;
    }
    let defId: unknown;
    try {
      defId = def['id'];
    } catch {
      return null;
    }
    if (!Object.is(defId, idDesc.value) || typeof defId !== 'string' || defId.length === 0) {
      return null;
    }

    // Refuse to cache packs with duplicate IDs so each cached id maps to one unique frozen slot index.
    if (tagMaskById.has(defId)) {
      return null;
    }

    let tagsDesc: PropertyDescriptor | undefined;
    try {
      tagsDesc = Object.getOwnPropertyDescriptor(def, 'synergyTags');
    } catch {
      return null;
    }
    if (!isFrozenDataDescriptor(tagsDesc)) {
      return null;
    }
    let rawSynergyTags: unknown;
    try {
      rawSynergyTags = def['synergyTags'];
    } catch {
      return null;
    }
    if (!Object.is(rawSynergyTags, tagsDesc.value)) {
      return null;
    }

    let tagMask = 0;
    if (rawSynergyTags !== undefined) {
      if (safeIsArray(rawSynergyTags)) {
        const tagsLen = safeReadArrayLength(rawSynergyTags);
        if (
          tagsLen < 0 ||
          tagsLen > MAX_SYNERGY_TAGS_SCAN ||
          !safeIsFrozen(rawSynergyTags) ||
          !verifyFrozenArrayLength(rawSynergyTags, tagsLen)
        ) {
          return null;
        }
        for (let j = 0; j < tagsLen; j += 1) {
          let tagDesc: PropertyDescriptor | undefined;
          try {
            tagDesc = Object.getOwnPropertyDescriptor(rawSynergyTags, j);
          } catch {
            return null;
          }
          if (!isFrozenDataDescriptor(tagDesc)) {
            return null;
          }
          let rawTag: unknown;
          try {
            rawTag = rawSynergyTags[j];
          } catch {
            return null;
          }
          if (!Object.is(rawTag, tagDesc.value)) {
            return null;
          }
          if (typeof rawTag === 'string') {
            const bit = RELIC_SYNERGY_TAG_BIT.get(rawTag);
            if (bit !== undefined) {
              tagMask |= bit;
            }
          } else if (rawTag !== null && rawTag !== undefined && typeof rawTag === 'object') {
            return null;
          }
        }
      } else if (rawSynergyTags !== null && typeof rawSynergyTags === 'object') {
        return null;
      }
    }

    tagMaskById.set(defId, (i << 8) | tagMask);
  }

  return tagMaskById;
}

function readUncachedDefTagMask(def: unknown): number {
  const rawSynergyTags = safeGetProp(def, 'synergyTags');
  if (!safeIsArray(rawSynergyTags)) {
    return 0;
  }
  const tagsLen = safeReadArrayLength(rawSynergyTags);
  if (tagsLen <= 0) {
    return 0;
  }
  const tagsScanLen = tagsLen > MAX_SYNERGY_TAGS_SCAN ? MAX_SYNERGY_TAGS_SCAN : tagsLen;
  let seenTagMask = 0;
  for (let j = 0; j < tagsScanLen; j += 1) {
    const rawTag = safeReadArraySlot(rawSynergyTags, j);
    if (rawTag === SLOT_ABORT) {
      return 0;
    }
    if (rawTag === SLOT_SKIP || typeof rawTag !== 'string') {
      continue;
    }
    const bit = RELIC_SYNERGY_TAG_BIT.get(rawTag);
    if (bit !== undefined) {
      seenTagMask |= bit;
    }
  }
  return seenTagMask;
}

/**
 * Pure, deterministic evaluation of relic tag resonance tiers (2-piece and 3-piece)
 * from unique active `RelicInstance` entries resolved strictly against `content.relics`.
 */
export function evaluateRelicSynergies(
  relics: readonly RelicInstance[],
  content?: ContentPack,
): RelicSynergyEvaluation {
  if (relics === null || relics === undefined || typeof relics !== 'object') {
    return EMPTY_RELIC_SYNERGY_EVALUATION;
  }
  let runRelicsLen: number;
  try {
    if (!Array.isArray(relics)) {
      return EMPTY_RELIC_SYNERGY_EVALUATION;
    }
    const rawLen: unknown = relics.length;
    if (typeof rawLen !== 'number' || !Number.isInteger(rawLen) || rawLen <= 0) {
      return EMPTY_RELIC_SYNERGY_EVALUATION;
    }
    runRelicsLen = rawLen;
  } catch {
    return EMPTY_RELIC_SYNERGY_EVALUATION;
  }

  if (content === null || content === undefined || typeof content !== 'object') {
    return EMPTY_RELIC_SYNERGY_EVALUATION;
  }
  let contentRelics: readonly unknown[];
  let contentRelicsLen: number;
  try {
    if (Array.isArray(content)) {
      return EMPTY_RELIC_SYNERGY_EVALUATION;
    }
    const rawContentRelics: unknown = (content as unknown as Record<string, unknown>)['relics'];
    if (
      rawContentRelics === null ||
      rawContentRelics === undefined ||
      typeof rawContentRelics !== 'object' ||
      !Array.isArray(rawContentRelics)
    ) {
      return EMPTY_RELIC_SYNERGY_EVALUATION;
    }
    const rawLen: unknown = rawContentRelics.length;
    if (typeof rawLen !== 'number' || !Number.isInteger(rawLen) || rawLen <= 0) {
      return EMPTY_RELIC_SYNERGY_EVALUATION;
    }
    contentRelics = rawContentRelics;
    contentRelicsLen = rawLen;
  } catch {
    return EMPTY_RELIC_SYNERGY_EVALUATION;
  }

  let cachedTagMaskById = FROZEN_RELIC_TAG_MASK_BY_ID_CACHE.get(contentRelics);
  if (
    cachedTagMaskById === undefined &&
    contentRelicsLen <= MAX_CONTENT_RELICS_SCAN &&
    !UNCACHEABLE_FROZEN_RELICS_CACHE.has(contentRelics) &&
    safeIsFrozen(contentRelics)
  ) {
    const builtCache = tryBuildFrozenTagMaskCache(contentRelics, contentRelicsLen);
    if (builtCache !== null) {
      FROZEN_RELIC_TAG_MASK_BY_ID_CACHE.set(contentRelics, builtCache);
      cachedTagMaskById = builtCache;
    } else {
      UNCACHEABLE_FROZEN_RELICS_CACHE.add(contentRelics);
    }
  }

  let defsById: Map<string, unknown> | undefined;
  if (cachedTagMaskById !== undefined) {
    if (cachedTagMaskById.size === 0) {
      return EMPTY_RELIC_SYNERGY_EVALUATION;
    }
  } else {
    defsById = new Map<string, unknown>();
    const contentScanLen =
      contentRelicsLen > MAX_CONTENT_RELICS_SCAN ? MAX_CONTENT_RELICS_SCAN : contentRelicsLen;
    for (let i = 0; i < contentScanLen; i += 1) {
      let def: unknown;
      let defId: unknown;
      try {
        if (!HAS_OWN.call(contentRelics, i)) {
          continue;
        }
        def = contentRelics[i];
        if (def === null || def === undefined || typeof def !== 'object' || Array.isArray(def)) {
          continue;
        }
        defId = (def as Record<string, unknown>)['id'];
      } catch {
        if (!safeIsArray(contentRelics)) {
          return EMPTY_RELIC_SYNERGY_EVALUATION;
        }
        continue;
      }
      if (typeof defId === 'string' && defId.length > 0 && !defsById.has(defId)) {
        defsById.set(defId, def);
      }
    }
    if (defsById.size === 0) {
      return EMPTY_RELIC_SYNERGY_EVALUATION;
    }
  }

  let cCorrode = 0;
  let cEmber = 0;
  let cEcho = 0;
  let cSeal = 0;
  let cBond = 0;
  let cBreaker = 0;
  let cSustain = 0;
  let cBurst = 0;
  let anyCounted = false;

  let firstRelicId = '';
  let seenRelicIds: Set<string> | null = null;
  const runScanLen = runRelicsLen > MAX_RUN_RELICS_SCAN ? MAX_RUN_RELICS_SCAN : runRelicsLen;
  for (let i = 0; i < runScanLen; i += 1) {
    let relicId: unknown;
    try {
      if (!HAS_OWN.call(relics, i)) {
        continue;
      }
      const relic: unknown = relics[i];
      if (
        relic === null ||
        relic === undefined ||
        typeof relic !== 'object' ||
        Array.isArray(relic)
      ) {
        continue;
      }
      if ((relic as Record<string, unknown>)['active'] !== true) {
        continue;
      }
      relicId = (relic as Record<string, unknown>)['id'];
    } catch {
      if (!safeIsArray(relics)) {
        return EMPTY_RELIC_SYNERGY_EVALUATION;
      }
      continue;
    }

    if (typeof relicId !== 'string' || relicId.length === 0) {
      continue;
    }
    if (firstRelicId.length === 0) {
      firstRelicId = relicId;
    } else if (seenRelicIds === null) {
      if (relicId === firstRelicId) {
        continue;
      }
      if (runScanLen > 2) {
        seenRelicIds = new Set<string>();
        seenRelicIds.add(firstRelicId);
        seenRelicIds.add(relicId);
      }
    } else {
      if (seenRelicIds.has(relicId)) {
        continue;
      }
      seenRelicIds.add(relicId);
    }

    let tagMask: number;
    if (cachedTagMaskById !== undefined) {
      const packed = cachedTagMaskById.get(relicId);
      if (packed === undefined) {
        continue;
      }
      const candidateMask = packed & 0xff;
      if (candidateMask === 0) {
        continue;
      }
      const defIndex = packed >>> 8;
      try {
        const def: unknown = contentRelics[defIndex];
        if (
          def === null ||
          def === undefined ||
          typeof def !== 'object' ||
          Array.isArray(def) ||
          (def as Record<string, unknown>)['id'] !== relicId
        ) {
          continue;
        }
        const tags: unknown = (def as Record<string, unknown>)['synergyTags'];
        if (
          tags === null ||
          tags === undefined ||
          typeof tags !== 'object' ||
          !Array.isArray(tags)
        ) {
          continue;
        }
        const tLen: unknown = tags.length;
        if (
          typeof tLen !== 'number' ||
          !Number.isInteger(tLen) ||
          tLen <= 0 ||
          tLen > MAX_SYNERGY_TAGS_SCAN
        ) {
          continue;
        }
        for (let j = 0; j < tLen; j += 1) {
          void tags[j];
        }
      } catch {
        if (!safeIsArray(contentRelics)) {
          return EMPTY_RELIC_SYNERGY_EVALUATION;
        }
        continue;
      }
      tagMask = candidateMask;
    } else {
      const def = defsById!.get(relicId);
      if (def === undefined) {
        continue;
      }
      tagMask = readUncachedDefTagMask(def);
      if (tagMask === 0) {
        continue;
      }
    }

    anyCounted = true;
    if ((tagMask & 1) !== 0) cCorrode += 1;
    if ((tagMask & 2) !== 0) cEmber += 1;
    if ((tagMask & 4) !== 0) cEcho += 1;
    if ((tagMask & 8) !== 0) cSeal += 1;
    if ((tagMask & 16) !== 0) cBond += 1;
    if ((tagMask & 32) !== 0) cBreaker += 1;
    if ((tagMask & 64) !== 0) cSustain += 1;
    if ((tagMask & 128) !== 0) cBurst += 1;
  }

  if (!anyCounted) {
    return EMPTY_RELIC_SYNERGY_EVALUATION;
  }

  const counts: Record<RelicSynergyTag, number> = {
    corrode: cCorrode,
    ember: cEmber,
    echo: cEcho,
    seal: cSeal,
    bond: cBond,
    breaker: cBreaker,
    sustain: cSustain,
    burst: cBurst,
  };

  if ((cCorrode | cEmber | cEcho | cSeal | cBond | cBreaker | cSustain | cBurst) < 2) {
    return {
      counts,
      activeTiers: [],
      bonuses: EMPTY_RELIC_SYNERGY_BONUSES,
    };
  }

  const activeTiers: ActiveRelicSynergy[] = [];
  let offenseBp = 0;
  let detonateOffenseBp = 0;
  let defenseBp = 0;
  let echoDamageBp = 0;
  let echoRatioDeltaBp = 0;
  let selfHpCostDeltaBp = 0;
  let pactBonusBp = 0;
  let breakWeaknessEnemyStacks = 0;
  let onHitHealBp = 0;
  let floorHealDeltaBp = 0;
  let battleStartShieldActive = 0;
  let battleStartChargeParty = 0;
  let battleStartHostilityDelta = 0;

  for (let i = 0; i < RELIC_SYNERGY_TAGS.length; i += 1) {
    const tag = RELIC_SYNERGY_TAGS[i]!;
    const count = counts[tag];
    if (count < 2) {
      continue;
    }
    const activeTier: RelicSynergyTier = count >= 3 ? 2 : 1;
    activeTiers.push({
      tag,
      count,
      activeTier,
      nextThreshold: activeTier === 1 ? 3 : null,
    });
    const b = activeTier === 2 ? TIER_2_BONUS_BY_TAG_INDEX[i] : TIER_1_BONUS_BY_TAG_INDEX[i];
    if (b === undefined) {
      continue;
    }
    if (b.offenseBp !== undefined) offenseBp += b.offenseBp;
    if (b.detonateOffenseBp !== undefined) detonateOffenseBp += b.detonateOffenseBp;
    if (b.defenseBp !== undefined) defenseBp += b.defenseBp;
    if (b.echoDamageBp !== undefined) echoDamageBp += b.echoDamageBp;
    if (b.echoRatioDeltaBp !== undefined) echoRatioDeltaBp += b.echoRatioDeltaBp;
    if (b.selfHpCostDeltaBp !== undefined) selfHpCostDeltaBp += b.selfHpCostDeltaBp;
    if (b.pactBonusBp !== undefined) pactBonusBp += b.pactBonusBp;
    if (b.breakWeaknessEnemyStacks !== undefined) {
      breakWeaknessEnemyStacks += b.breakWeaknessEnemyStacks;
    }
    if (b.onHitHealBp !== undefined) onHitHealBp += b.onHitHealBp;
    if (b.floorHealDeltaBp !== undefined) floorHealDeltaBp += b.floorHealDeltaBp;
    if (b.battleStartShieldActive !== undefined) {
      battleStartShieldActive += b.battleStartShieldActive;
    }
    if (b.battleStartChargeParty !== undefined) {
      battleStartChargeParty += b.battleStartChargeParty;
    }
    if (b.battleStartHostilityDelta !== undefined) {
      battleStartHostilityDelta += b.battleStartHostilityDelta;
    }
  }

  if (activeTiers.length === 0) {
    return {
      counts,
      activeTiers: [],
      bonuses: EMPTY_RELIC_SYNERGY_BONUSES,
    };
  }

  return {
    counts,
    activeTiers,
    bonuses: {
      offenseBp: clampInt(offenseBp, MIN_MULT_DELTA_BP, MAX_MULT_DELTA_BP),
      detonateOffenseBp: clampInt(detonateOffenseBp, MIN_MULT_DELTA_BP, MAX_MULT_DELTA_BP),
      defenseBp: clampInt(defenseBp, MIN_MULT_DELTA_BP, MAX_MULT_DELTA_BP),
      echoDamageBp: clampInt(echoDamageBp, MIN_MULT_DELTA_BP, MAX_MULT_DELTA_BP),
      echoRatioDeltaBp: clampInt(echoRatioDeltaBp, MIN_ECHO_RATIO_DELTA_BP, MAX_ECHO_RATIO_DELTA_BP),
      selfHpCostDeltaBp: clampInt(
        selfHpCostDeltaBp,
        MIN_SELF_HP_COST_DELTA_BP,
        MAX_SELF_HP_COST_DELTA_BP,
      ),
      pactBonusBp: clampInt(pactBonusBp, -MAX_PACT_BONUS_BP, MAX_PACT_BONUS_BP),
      breakWeaknessEnemyStacks: clampInt(breakWeaknessEnemyStacks, 0, MAX_STATUS_BONUS),
      onHitHealBp: clampInt(onHitHealBp, 0, MAX_HP_BP_OP),
      floorHealDeltaBp: clampInt(
        floorHealDeltaBp,
        -MAX_FLOOR_HEAL_DELTA_BP,
        MAX_FLOOR_HEAL_DELTA_BP,
      ),
      battleStartShieldActive: clampInt(battleStartShieldActive, 0, MAX_FLAT_SHIELD),
      battleStartChargeParty: clampInt(battleStartChargeParty, 0, MAX_FLAT_CHARGE),
      battleStartHostilityDelta: clampInt(
        battleStartHostilityDelta,
        -MAX_HOSTILITY_DELTA,
        MAX_HOSTILITY_DELTA,
      ),
    },
  };
}
