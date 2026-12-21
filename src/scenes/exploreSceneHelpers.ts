import type { AmbienceFloorTheme, ElementalCombatSfxParams } from '../audio/synth';
import { CONTENT_PACK } from '../data/content-pack';
import type { BattleEntranceSnapshot } from '../render/battleEntrance';
import {
  drawFloorBattleDaisAtmosphere,
  type BattleStageAtmosphereParams,
} from '../render/battleStageAtmosphere';
import { resolveBossHudLayout } from '../render/bossStage';
import {
  BATTLE_FIXED_ANCHORS,
  BATTLE_STAGE_SLOTS,
  SPRITE_SIZES,
  VIEWPORT,
  type Point2D,
} from '../render/coords';
import type { CreatureRenderSpec } from '../render/creatures';
import { drawElementEmblem } from '../render/emblems';
import type { HaloTextAtlas } from '../render/haloTextAtlas';
import { PALETTE, withAlpha, type ElementId } from '../render/palette';
import type {
  CorrodeTideRenderState,
  CourtyardHearthRenderItem,
  CourtyardHearthRenderState,
  DungeonRenderCell,
  DungeonRenderView,
  PatrolLanternRenderItem,
  SteleBrazierRenderItem,
} from '../render/tiles';
import {
  META_SCHEMA_VERSION,
  hasNewRelics,
  type BootSaveNotice,
  type MetaProgress,
} from '../save/storage';
import type {
  AltarNode,
  CodexSnapshot,
  ContentPack,
  Direction,
  DungeonFloor,
  EliteTrialChoice,
  EliteTrialKind,
  EliteTrialNode,
  EncounterNode,
  EncounterTier,
  FloorEncounterEntry,
  FloorThemeRuntimeState,
  Input,
  PatrolLanternNode,
  Point,
  Rarity,
  RelicDef,
  RunState,
  SanctuaryNode,
  SecretRoomNode,
  ShrineNode,
  SimEvent,
  SkillDef,
  SpeciesDef,
  TileKind,
  TrapNode,
  VaultNode,
} from '../sim/index';
import { resolveVisualClanForSpecies } from '../ui/liveAdapter';
import type {
  AffixView,
  BattleEventView,
  BindingTelemetryView,
  BattleView,
  DungeonView,
  RelicView,
  SaveNoticeView,
  ShrineOfferView,
  StatusEffectView,
  UiViewModel,
  UnitView,
} from '../ui/viewModel';
import {
  computeRoamerScoutPillRect,
  resolveRecommendedPactReplaceSlot,
  type NearbyRoamerScoutView,
  type PactReplaceSlotCandidate,
  type StageBoxRect,
} from './sceneHelpers';

const EMPTY_STRING_ARRAY: readonly string[] = Object.freeze([]);
const ZERO_POINT: Point2D = Object.freeze({ x: 0, y: 0 });

function clamp(value: number, min: number, max: number): number {
  if (value < min) {
    return min;
  }
  if (value > max) {
    return max;
  }
  return value;
}

function isHelperTileVisible(floor: DungeonFloor, pos: Point): boolean {
  if (
    floor == null ||
    pos == null ||
    !Array.isArray(floor.visible) ||
    !Number.isInteger(floor.width) ||
    !Number.isInteger(floor.height) ||
    floor.width <= 0 ||
    floor.height <= 0 ||
    !Number.isInteger(pos.x) ||
    !Number.isInteger(pos.y) ||
    pos.x < 0 ||
    pos.y < 0 ||
    pos.x >= floor.width ||
    pos.y >= floor.height
  ) {
    return false;
  }
  return floor.visible[pos.y * floor.width + pos.x] === true;
}

export function traceOctagonPath(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  chamferX: number,
  chamferY: number,
  scaleX: number,
  scaleY: number,
  offsetY: number,
): void {
  const ox = rx * scaleX;
  const oy = ry * scaleY;
  const cxChamfer = chamferX * scaleX;
  const cyChamfer = chamferY * scaleY;
  const py = cy + offsetY;
  ctx.beginPath();
  ctx.moveTo(cx - cxChamfer, py - oy);
  ctx.lineTo(cx + cxChamfer, py - oy);
  ctx.lineTo(cx + ox, py - cyChamfer);
  ctx.lineTo(cx + ox, py + cyChamfer);
  ctx.lineTo(cx + cxChamfer, py + oy);
  ctx.lineTo(cx - cxChamfer, py + oy);
  ctx.lineTo(cx - ox, py + cyChamfer);
  ctx.lineTo(cx - ox, py - cyChamfer);
  ctx.closePath();
}

export function traceDiamondPath(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  scaleX: number,
  scaleY: number,
  offsetY: number,
): void {
  const ox = rx * scaleX;
  const oy = ry * scaleY;
  const py = cy + offsetY;
  ctx.beginPath();
  ctx.moveTo(cx, py - oy);
  ctx.lineTo(cx + ox, py);
  ctx.lineTo(cx, py + oy);
  ctx.lineTo(cx - ox, py);
  ctx.closePath();
}

export function isValidElementId(el: string | undefined): el is ElementId {
  return (
    el === 'metal' || el === 'wood' || el === 'water' || el === 'fire' || el === 'earth'
  );
}

const MIN_SWAP_ENDPOINT_DIST_SQ = 100 * 100;

function isSeparatedFromAnchor(pos: Point2D | undefined, anchor: Point2D): pos is Point2D {
  if (pos === undefined || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) {
    return false;
  }
  const dx = pos.x - anchor.x;
  const dy = pos.y - anchor.y;
  return dx * dx + dy * dy >= MIN_SWAP_ENDPOINT_DIST_SQ;
}

/**
 * Resolves the back-row endpoint (`targetPos`) for a `swap` battle event so it stays cleanly
 * separated (>= 100px) from `BATTLE_FIXED_ANCHORS.swapLanding` (`sourcePos`), preferring the
 * incoming ally's exact pre-swap back-row slot (`[1]`/`[2]`/`[3]`) without collapsing onto `allyFront`.
 */
export function resolveSwapBackRowPos(
  battleEv: BattleEventView,
  prevPosById: ReadonlyMap<string, Point2D>,
  posById: ReadonlyMap<string, Point2D>,
  fallbackPosById: ReadonlyMap<string, Point2D>,
): Point2D {
  const landing = BATTLE_FIXED_ANCHORS.swapLanding;
  if (battleEv.targetId !== null) {
    const prevIncoming = prevPosById.get(battleEv.targetId);
    if (isSeparatedFromAnchor(prevIncoming, landing)) {
      return prevIncoming;
    }
  }
  if (battleEv.sourceId !== null) {
    const prevOutgoing = prevPosById.get(battleEv.sourceId);
    if (isSeparatedFromAnchor(prevOutgoing, landing)) {
      return prevOutgoing;
    }
    const fallbackOutgoing = fallbackPosById.get(battleEv.sourceId);
    if (isSeparatedFromAnchor(fallbackOutgoing, landing)) {
      return fallbackOutgoing;
    }
    const currentOutgoing = posById.get(battleEv.sourceId);
    if (isSeparatedFromAnchor(currentOutgoing, landing)) {
      return currentOutgoing;
    }
  }
  if (battleEv.targetId !== null) {
    const fallbackIncoming = fallbackPosById.get(battleEv.targetId);
    if (isSeparatedFromAnchor(fallbackIncoming, landing)) {
      return fallbackIncoming;
    }
    const currentIncoming = posById.get(battleEv.targetId);
    if (isSeparatedFromAnchor(currentIncoming, landing)) {
      return currentIncoming;
    }
  }
  return BATTLE_STAGE_SLOTS.allyBack;
}

/**
 * Resolves the active incoming actor ID for a `swap` battle event so beat transitions
 * separate opposing-actor exchanges cleanly while keeping same-actor swap->attack chains aligned.
 */
export function resolveSwapBeatActorId(
  battleEv: BattleEventView,
  nextPosById: ReadonlyMap<string, Point2D>,
): string | null {
  const landing = BATTLE_FIXED_ANCHORS.swapLanding;
  const targetId = battleEv.targetId;
  const sourceId = battleEv.sourceId;
  if (targetId !== null && sourceId !== null) {
    const nextSourcePos = nextPosById.get(sourceId);
    const nextTargetPos = nextPosById.get(targetId);
    if (
      nextSourcePos !== undefined &&
      !isSeparatedFromAnchor(nextSourcePos, landing) &&
      isSeparatedFromAnchor(nextTargetPos, landing)
    ) {
      return sourceId;
    }
  }
  return targetId ?? sourceId;
}

export interface DeferredElementalBeatAudioEntry {
  readonly kind: 'elemental';
  readonly beat: number;
  readonly delaySec: number;
  readonly kindPriority: number;
  readonly eventIdx: number;
  readonly params: ElementalCombatSfxParams;
}

export interface DeferredBattleEventBeatAudioEntry {
  readonly kind: 'battle_event';
  readonly beat: number;
  readonly delaySec: number;
  readonly kindPriority: number;
  readonly eventIdx: number;
  readonly battleEv: BattleEventView;
  readonly element: ElementId | undefined;
  readonly audioDelaySec: number | undefined;
}

export interface DeferredBuffGainBeatAudioEntry {
  readonly kind: 'buff_gain';
  readonly beat: number;
  readonly delaySec: number;
  readonly kindPriority: number;
  readonly eventIdx: number;
  readonly statusId: string;
  readonly element: ElementId | undefined;
  readonly audioDelaySec: number | undefined;
}

export interface DeferredEvadeWhooshBeatAudioEntry {
  readonly kind: 'evade_whoosh';
  readonly beat: number;
  readonly delaySec: number;
  readonly kindPriority: number;
  readonly eventIdx: number;
  readonly element: ElementId | undefined;
  readonly audioDelaySec: number | undefined;
}

export type DeferredBeatAudioEntry =
  | DeferredElementalBeatAudioEntry
  | DeferredBattleEventBeatAudioEntry
  | DeferredBuffGainBeatAudioEntry
  | DeferredEvadeWhooshBeatAudioEntry;

export function compareDeferredBeatAudio(
  a: DeferredBeatAudioEntry,
  b: DeferredBeatAudioEntry,
): number {
  if (a.beat !== b.beat) {
    return a.beat - b.beat;
  }
  const delayDelta = a.delaySec - b.delaySec;
  if (Math.abs(delayDelta) > 1e-6) {
    return delayDelta;
  }
  if (a.kindPriority !== b.kindPriority) {
    return a.kindPriority - b.kindPriority;
  }
  const aWave = a.kind === 'elemental' ? (a.params.multiHitIndex ?? 0) : 0;
  const bWave = b.kind === 'elemental' ? (b.params.multiHitIndex ?? 0) : 0;
  if (aWave !== bWave) {
    return aWave - bWave;
  }
  return a.eventIdx - b.eventIdx;
}

export function computeCombatAudioHitRank(battleEv: BattleEventView): number {
  return (
    (battleEv.kind === 'crit' ? 4 : 0) +
    (battleEv.effectiveness === 'advantage'
      ? 3
      : battleEv.effectiveness === 'disadvantage'
        ? 1
        : 2)
  );
}

const MAX_DRAW_SCOUT_AVOID_RECTS = 16;
const SCRATCH_DRAW_SCOUT_AVOID_RECTS: Array<{
  x: number;
  y: number;
  width: number;
  height: number;
}> = Array.from({ length: MAX_DRAW_SCOUT_AVOID_RECTS }, () => ({
  x: 0,
  y: 0,
  width: 0,
  height: 0,
}));
const SCRATCH_SCOUT_ROAMER_POS: { x: number; y: number } = { x: 0, y: 0 };
const SCRATCH_SCOUT_PLAYER_POS: { x: number; y: number } = { x: 0, y: 0 };
let scratchDrawScoutInUse = false;

const SCRATCH_ROAMER_SCOUT_PILL_INPUT: {
  roamerPos: Point2D;
  playerPos: Point2D;
  roamerCenterX: number;
  roamerCenterY: number;
  tileSize: number;
  hasStatusPill: boolean;
  pillWidth: number;
  pillHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  hasTopBanner: boolean;
  hasRelicToast: boolean;
  hasBottomPromptPill: boolean;
  avoidRects: readonly StageBoxRect[] | undefined;
  avoidRectCount: number;
} = {
  roamerPos: ZERO_POINT,
  playerPos: ZERO_POINT,
  roamerCenterX: 0,
  roamerCenterY: 0,
  tileSize: 52,
  hasStatusPill: false,
  pillWidth: 160,
  pillHeight: 24,
  viewportWidth: VIEWPORT.width,
  viewportHeight: VIEWPORT.height,
  hasTopBanner: false,
  hasRelicToast: false,
  hasBottomPromptPill: false,
  avoidRects: undefined,
  avoidRectCount: 0,
};

const MAX_BACK_SNIPE_KEYS_SCAN = 64;

export function formatBackSnipeKeyPrefix(backSnipeKeys: readonly string[]): string {
  let rawLen: unknown;
  try {
    if (!Array.isArray(backSnipeKeys)) return '';
    rawLen = backSnipeKeys.length;
  } catch {
    return '';
  }
  if (typeof rawLen !== 'number' || !Number.isFinite(rawLen) || rawLen <= 0) {
    return '';
  }
  const scanLen =
    rawLen > MAX_BACK_SNIPE_KEYS_SCAN ? MAX_BACK_SNIPE_KEYS_SCAN : Math.floor(rawLen);
  let prefix = '';
  for (let i = 0; i < scanLen; i += 1) {
    let hasOwn: boolean;
    try {
      hasOwn = Object.prototype.hasOwnProperty.call(backSnipeKeys, i);
    } catch {
      return '';
    }
    if (!hasOwn) continue;
    let rawKey: unknown;
    try {
      rawKey = backSnipeKeys[i];
    } catch {
      continue;
    }
    if (typeof rawKey !== 'string') continue;
    if (prefix.length > 0) prefix += '/';
    prefix += `[${rawKey}]`;
  }
  try {
    if (!Array.isArray(backSnipeKeys)) return '';
  } catch {
    return '';
  }
  return prefix;
}

export interface ViewportMetrics {
  readonly tileSize: number;
  readonly originX: number;
  readonly originY: number;
}

export interface MutableViewportMetrics {
  tileSize: number;
  originX: number;
  originY: number;
}

export const MAX_EXPLORE_DISENGAGE_GRACE_STEPS = 3;

const CACHED_CHASE_PILL_LABELS: readonly string[] = Array.from(
  { length: 33 },
  (_, d) => `追击 · 距${d}`,
);
const CACHED_BOSS_PILL_LABELS: readonly string[] = Array.from(
  { length: 33 },
  (_, d) => `镇守 · 距${d}`,
);
const CACHED_DISENGAGE_PILL_LABELS: readonly string[] = Array.from(
  { length: MAX_EXPLORE_DISENGAGE_GRACE_STEPS + 1 },
  (_, s) => `脱战 · ${s}步`,
);

export function getEncounterStatusPillLabel(
  chasing: boolean,
  dist: number,
  disengageGraceSteps = 0,
): string {
  if (Number.isInteger(disengageGraceSteps) && disengageGraceSteps > 0) {
    const clamped =
      disengageGraceSteps > MAX_EXPLORE_DISENGAGE_GRACE_STEPS
        ? MAX_EXPLORE_DISENGAGE_GRACE_STEPS
        : disengageGraceSteps;
    return CACHED_DISENGAGE_PILL_LABELS[clamped]!;
  }
  if (Number.isInteger(dist) && dist >= 0 && dist < CACHED_CHASE_PILL_LABELS.length) {
    return chasing ? CACHED_CHASE_PILL_LABELS[dist]! : CACHED_BOSS_PILL_LABELS[dist]!;
  }
  return chasing ? `追击 · 距${dist}` : `镇守 · 距${dist}`;
}

function deepFreeze<T>(value: T, seen?: WeakSet<object>): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  const obj = value as unknown as object;
  if (ArrayBuffer.isView(obj) || obj instanceof Map || obj instanceof Set) {
    return value;
  }
  const visited = seen ?? new WeakSet<object>();
  if (visited.has(obj)) {
    return value;
  }
  visited.add(obj);
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i += 1) {
      deepFreeze(obj[i], visited);
    }
  } else {
    const keys = Object.keys(obj);
    for (let i = 0; i < keys.length; i += 1) {
      deepFreeze((obj as Record<string, unknown>)[keys[i]!], visited);
    }
  }
  if (!Object.isFrozen(obj)) {
    Object.freeze(obj);
  }
  return value;
}

const rejectReadonlySetMutation = (): never => {
  throw new TypeError('Cannot mutate readonly Set');
};

const rejectReadonlyMapMutation = (): never => {
  throw new TypeError('Cannot mutate readonly Map');
};

const NATIVE_SET_ALGEBRA_METHODS: ReadonlyArray<
  readonly [string, (this: Set<unknown>, other: unknown) => unknown]
> = (
  [
    'union',
    'intersection',
    'difference',
    'symmetricDifference',
    'isSubsetOf',
    'isSupersetOf',
    'isDisjointFrom',
  ] as const
).flatMap((name) => {
  const fn = (Set.prototype as unknown as Record<string, unknown>)[name];
  return typeof fn === 'function'
    ? ([[name, fn as (this: Set<unknown>, other: unknown) => unknown]] as const)
    : [];
});

function createImmutableReadonlySet<T>(values: Iterable<T>): ReadonlySet<T> {
  const backing = new Set<T>();
  for (const v of values) {
    backing.add(deepFreeze(v));
  }
  const exposed = Object.create(Set.prototype) as Set<T>;
  const descriptors: PropertyDescriptorMap = {
    size: { get: () => backing.size },
    has: { value: (v: T) => backing.has(v) },
    values: { value: () => backing.values() },
    keys: { value: () => backing.keys() },
    entries: { value: () => backing.entries() },
    forEach: {
      value: (cb: (v: T, v2: T, set: Set<T>) => void, thisArg?: unknown) => {
        backing.forEach((v) => cb.call(thisArg, v, v, exposed));
      },
    },
    [Symbol.iterator]: { value: () => backing.values() },
    add: { value: rejectReadonlySetMutation },
    delete: { value: rejectReadonlySetMutation },
    clear: { value: rejectReadonlySetMutation },
  };
  for (let i = 0; i < NATIVE_SET_ALGEBRA_METHODS.length; i += 1) {
    const [name, fn] = NATIVE_SET_ALGEBRA_METHODS[i]!;
    descriptors[name] = { value: (other: unknown) => fn.call(backing as Set<unknown>, other) };
  }
  Object.defineProperties(exposed, descriptors);
  return Object.freeze(exposed);
}

function createImmutableReadonlyMap<K, V>(entries: Iterable<readonly [K, V]>): ReadonlyMap<K, V> {
  const backing = new Map<K, V>();
  for (const [k, v] of entries) {
    backing.set(deepFreeze(k), deepFreeze(v));
  }
  const exposed = Object.create(Map.prototype) as Map<K, V>;
  Object.defineProperties(exposed, {
    size: { get: () => backing.size },
    get: { value: (k: K) => backing.get(k) },
    has: { value: (k: K) => backing.has(k) },
    values: { value: () => backing.values() },
    keys: { value: () => backing.keys() },
    entries: { value: () => backing.entries() },
    forEach: {
      value: (cb: (v: V, k: K, map: Map<K, V>) => void, thisArg?: unknown) => {
        backing.forEach((v, k) => cb.call(thisArg, v, k, exposed));
      },
    },
    [Symbol.iterator]: { value: () => backing.entries() },
    set: { value: rejectReadonlyMapMutation },
    delete: { value: rejectReadonlyMapMutation },
    clear: { value: rejectReadonlyMapMutation },
    getOrInsert: { value: rejectReadonlyMapMutation },
    getOrInsertComputed: { value: rejectReadonlyMapMutation },
  });
  return Object.freeze(exposed);
}

export const SKILL_DEF_BY_ID: ReadonlyMap<string, SkillDef> = createImmutableReadonlyMap(
  CONTENT_PACK.skills.map((sk) => [sk.id, sk] as const),
);
export interface SkillDetonateHighlightMeta {
  readonly isAoe: boolean;
  readonly baseDamageHitsBeforeDetonate: number;
  readonly hasPostDetonateDamage: boolean;
  readonly postDetonateDamageHits: number;
  readonly postDetonatePreDamageApplyCount: number;
  readonly offensiveDetonate: {
    readonly statusId: string;
    readonly from: 'self' | 'target';
    readonly consumeAll: boolean;
  } | null;
  readonly detonateConsume: {
    readonly statusId: string;
    readonly from: 'self' | 'target';
    readonly consumeAll: boolean;
    readonly isOffensive: boolean;
  } | null;
}
export const SKILL_DETONATE_HIGHLIGHT_META_BY_ID: ReadonlyMap<string, SkillDetonateHighlightMeta> = createImmutableReadonlyMap(
  CONTENT_PACK.skills.map((sk) => {
    const effects = Array.isArray(sk.effects) ? sk.effects : [];
    let baseDamageHitsBeforeDetonate = 0;
    let hasPostDetonateDamage = false;
    let postDetonateDamageHits = 0;
    let postDetonatePreDamageApplyCount = 0;
    let sawDetonate = false;
    let offensiveDetonate: SkillDetonateHighlightMeta['offensiveDetonate'] = null;
    let detonateConsume: SkillDetonateHighlightMeta['detonateConsume'] = null;
    for (let i = 0; i < effects.length; i += 1) {
      const e = effects[i];
      if (e == null) continue;
      if (e.kind === 'detonate_status') {
        if (!sawDetonate) {
          sawDetonate = true;
          const consumeAll = e.consumeAll === true;
          const isOffensive = e.bonusEffect !== 'shield';
          detonateConsume = { statusId: e.statusId, from: e.from, consumeAll, isOffensive };
          if (isOffensive) {
            offensiveDetonate = { statusId: e.statusId, from: e.from, consumeAll };
          }
        }
        continue;
      }
      if (
        e.kind === 'apply_status' &&
        sawDetonate &&
        !hasPostDetonateDamage &&
        detonateConsume !== null &&
        e.statusId === detonateConsume.statusId
      ) {
        const matchesOwnerSide =
          detonateConsume.from === 'self'
            ? e.target === 'self' || e.target === 'ally_all'
            : e.target === 'target' || e.target === 'enemy_all';
        if (matchesOwnerSide) {
          postDetonatePreDamageApplyCount += 1;
        }
        continue;
      }
      if (e.kind === 'damage') {
        if (!sawDetonate) {
          baseDamageHitsBeforeDetonate += Math.max(1, Math.floor(e.hits ?? 1));
        } else {
          hasPostDetonateDamage = true;
          postDetonateDamageHits += Math.max(1, Math.floor(e.hits ?? 1));
        }
      }
    }
    return [
      sk.id,
      {
        isAoe: sk.target === 'enemy_all',
        baseDamageHitsBeforeDetonate,
        hasPostDetonateDamage,
        postDetonateDamageHits,
        postDetonatePreDamageApplyCount,
        offensiveDetonate,
        detonateConsume,
      },
    ] as const;
  }),
);
export const ACTIVE_BACK_SNIPE_SKILL_IDS: ReadonlySet<string> = createImmutableReadonlySet(
  CONTENT_PACK.skills
    .filter(
      (sk) =>
        sk.trigger === 'active' &&
        sk.target === 'enemy_active' &&
        sk.rowTarget === 'back',
    )
    .map((sk) => sk.id),
);

export interface BackSnipeUnitCastCheckLike {
  readonly uid?: string;
  readonly hp?: number;
  readonly maxHp?: number;
  readonly charge?: number;
  readonly weakness?: number;
  readonly statuses?: ReadonlyArray<
    { readonly id?: string; readonly stacks?: number } | null | undefined
  >;
}

const MAX_BACK_SNIPE_STATUS_SCAN = 64;

function readStatusStacksForBackSnipeCastCheck(
  unit: BackSnipeUnitCastCheckLike | null | undefined,
  statusId: string,
): number {
  if (unit == null || typeof unit !== 'object') {
    return 0;
  }
  try {
    if (statusId === 'weakness') {
      const rawWeakness: unknown = unit.weakness;
      return typeof rawWeakness === 'number' && Number.isFinite(rawWeakness) && rawWeakness > 0
        ? Math.min(5, Math.floor(rawWeakness))
        : 0;
    }
    const rawStatuses: unknown = unit.statuses;
    if (!Array.isArray(rawStatuses)) {
      return 0;
    }
    const rawLen: unknown = rawStatuses.length;
    const scanLen =
      typeof rawLen === 'number' && Number.isFinite(rawLen) && rawLen > 0
        ? Math.min(MAX_BACK_SNIPE_STATUS_SCAN, Math.floor(rawLen))
        : 0;
    let total = 0;
    for (let i = 0; i < scanLen; i += 1) {
      let st: { readonly id?: unknown; readonly stacks?: unknown } | null | undefined;
      try {
        if (!Object.prototype.hasOwnProperty.call(rawStatuses, i)) {
          continue;
        }
        st = rawStatuses[i] as
          | { readonly id?: unknown; readonly stacks?: unknown }
          | null
          | undefined;
      } catch {
        continue;
      }
      if (st == null || typeof st !== 'object') {
        continue;
      }
      try {
        if (st.id !== statusId) {
          continue;
        }
        const stStacks = st.stacks;
        if (typeof stStacks === 'number' && Number.isFinite(stStacks) && stStacks > 0) {
          total = Math.min(99, total + Math.floor(stStacks));
          if (total >= 99) {
            break;
          }
        }
      } catch {
        continue;
      }
    }
    return total;
  } catch {
    return 0;
  }
}

export function isActiveBackSnipeSkillCastableNow(
  activeMember: BackSnipeUnitCastCheckLike,
  def: SkillDef,
  skillCooldowns: Readonly<Record<string, number>> | null | undefined,
  firstLivingBackEnemy: BackSnipeUnitCastCheckLike | null,
): boolean {
  try {
    if (
      activeMember == null ||
      typeof activeMember !== 'object' ||
      def == null ||
      typeof def !== 'object'
    ) {
      return false;
    }
    if (def.trigger !== 'active') {
      return false;
    }
    const rawUid: unknown = activeMember.uid;
    if (
      skillCooldowns != null &&
      typeof skillCooldowns === 'object' &&
      !Array.isArray(skillCooldowns) &&
      typeof rawUid === 'string' &&
      rawUid.length > 0
    ) {
      const rawDefId: unknown = def.id;
      if (typeof rawDefId === 'string' && rawDefId.length > 0) {
        const cdKey = `${rawUid}:${rawDefId}`;
        if (Object.prototype.hasOwnProperty.call(skillCooldowns, cdKey)) {
          const rawCd: unknown = skillCooldowns[cdKey];
          if (
            rawCd !== undefined &&
            rawCd !== null &&
            (typeof rawCd !== 'number' || !Number.isFinite(rawCd) || Math.floor(rawCd) > 0)
          ) {
            return false;
          }
        }
      }
    }

    const rawCost: unknown = def.cost;
    if (rawCost === null || typeof rawCost !== 'object' || Array.isArray(rawCost)) {
      return true;
    }
    const costObj = rawCost as Record<string, unknown>;
    const costType = costObj['type'];
    if (costType === 'none' || costType === 'cooldown') {
      return true;
    }
    const rawCostAmount = costObj['amount'];
    const costAmount =
      typeof rawCostAmount === 'number' && Number.isFinite(rawCostAmount) && rawCostAmount > 0
        ? Math.floor(rawCostAmount)
        : 0;
    if (costAmount <= 0) {
      return true;
    }
    const rawCostStatusId = costObj['statusId'];
    const costStatusId = typeof rawCostStatusId === 'string' ? rawCostStatusId.trim() : '';
    const rawCostFrom = costObj['from'];
    const costFrom = rawCostFrom === 'self' || rawCostFrom === 'target' ? rawCostFrom : undefined;
    switch (costType) {
      case 'charge': {
        const rawCharge: unknown = activeMember.charge;
        return typeof rawCharge === 'number' && Number.isFinite(rawCharge) && rawCharge >= costAmount;
      }
      case 'stacks': {
        if (costStatusId.length > 0 && costFrom !== undefined) {
          const holder = costFrom === 'self' ? activeMember : firstLivingBackEnemy;
          return readStatusStacksForBackSnipeCastCheck(holder, costStatusId) >= costAmount;
        }
        const rawCharge: unknown = activeMember.charge;
        return typeof rawCharge === 'number' && Number.isFinite(rawCharge) && rawCharge >= costAmount;
      }
      case 'hp_pct': {
        const rawMaxHp: unknown = activeMember.maxHp;
        const rawHp: unknown = activeMember.hp;
        if (
          typeof rawMaxHp !== 'number' ||
          !Number.isFinite(rawMaxHp) ||
          rawMaxHp <= 0 ||
          typeof rawHp !== 'number' ||
          !Number.isFinite(rawHp) ||
          rawHp <= 0
        ) {
          return false;
        }
        const safeHp = Math.floor(rawHp);
        if (safeHp <= 0) {
          return false;
        }
        const safeMaxHp = Math.max(1, Math.min(1_000_000, Math.floor(rawMaxHp)));
        const clampedBp = Math.min(10000, costAmount);
        const hpCost = Math.max(1, Math.floor((safeMaxHp * clampedBp) / 10000));
        return safeHp > hpCost;
      }
      default:
        return true;
    }
  } catch {
    return false;
  }
}

export const ON_TURN_END_SKILL_IDS: ReadonlySet<string> = createImmutableReadonlySet(
  CONTENT_PACK.skills.filter((sk) => sk.trigger === 'on_turn_end').map((sk) => sk.id),
);
export const ON_TURN_END_PRE_DMG_VULN_COUNT_BY_SKILL_ID: ReadonlyMap<string, number> = (() => {
  const map = new Map<string, number>();
  for (const sk of CONTENT_PACK.skills) {
    if (sk.trigger !== 'on_turn_end' || !Array.isArray(sk.effects)) continue;
    let preDmgVulnCount = 0;
    let hasOffensiveAfter = false;
    for (let i = 0; i < sk.effects.length; i += 1) {
      const eff = sk.effects[i];
      if (eff == null) continue;
      if (
        eff.kind === 'apply_status' &&
        eff.statusId === 'vulnerable' &&
        (eff.target === 'target' || eff.target === 'enemy_all')
      ) {
        preDmgVulnCount += 1;
      } else if (
        eff.kind === 'damage' ||
        (eff.kind === 'detonate_status' && eff.bonusEffect !== 'shield')
      ) {
        if (preDmgVulnCount > 0) {
          hasOffensiveAfter = true;
        }
        break;
      }
    }
    if (hasOffensiveAfter && preDmgVulnCount > 0) {
      map.set(sk.id, preDmgVulnCount);
    }
  }
  return createImmutableReadonlyMap(map);
})();
export const NON_ACTIVE_SKILL_IDS: ReadonlySet<string> = createImmutableReadonlySet([
  ...CONTENT_PACK.skills.filter((sk) => sk.trigger !== 'active').map((sk) => sk.id),
  'echo_discharge',
]);
export const PIERCE_HIT_COUNT_BY_SKILL_ID: ReadonlyMap<string, number> = (() => {
  const map = new Map<string, number>();
  for (const sk of CONTENT_PACK.skills) {
    if (sk.effects === undefined) continue;
    let hasDetonate = false;
    let pierceHits = 0;
    for (const eff of sk.effects) {
      if (eff.kind === 'detonate_status') {
        hasDetonate = true;
      } else if (eff.kind === 'damage' && eff.pierceShield === true) {
        pierceHits += Math.max(1, Math.floor(eff.hits ?? 1));
      }
    }
    if (hasDetonate && pierceHits > 0) {
      map.set(sk.id, pierceHits);
    }
  }
  return createImmutableReadonlyMap(map);
})();
export const RELIC_DEF_BY_ID: ReadonlyMap<string, RelicDef> = createImmutableReadonlyMap(
  CONTENT_PACK.relics.map((relic) => [relic.id, relic] as const),
);

export const BATTLE_BACK_SPRITE_SIZE = 84;
export const ENCOUNTER_FLOOR_RING_INK_BACKING = withAlpha(PALETTE.inkDeep, 0.82);
export const BATTLE_ARRIVE_BANNER_SCALE = 0.88;
export const BATTLE_BOSS_ARRIVE_BANNER_SCALE = 0.86;
export const BATTLE_ARRIVE_BANNER_PEAK_SCALE = 1.18;
export const BATTLE_ARRIVE_BANNER_HALF_HEIGHT = 42;

export const AUTOWALK_CRUMB_INK_FULL = withAlpha(PALETTE.inkDeep, 0.72);
export const AUTOWALK_CRUMB_DOT_FULL = withAlpha(PALETTE.amberBright, 0.56);
export const AUTOWALK_CRUMB_HALO_FULL = withAlpha(PALETTE.amberPrimary, 0.24);
export const AUTOWALK_CRUMB_INK_CALM = withAlpha(PALETTE.inkDeep, 0.68);
export const AUTOWALK_CRUMB_DOT_CALM = withAlpha(PALETTE.amberPrimary, 0.52);
export const AUTOWALK_DEST_INK_FULL = withAlpha(PALETTE.inkDeep, 0.78);
export const AUTOWALK_DEST_BRACKET_FULL = withAlpha(PALETTE.amberBright, 0.72);
export const AUTOWALK_DEST_INK_CALM = withAlpha(PALETTE.inkDeep, 0.74);
export const AUTOWALK_DEST_BRACKET_CALM = withAlpha(PALETTE.amberPrimary, 0.58);
export const HOVER_PATH_DOT_INK_FULL = withAlpha(PALETTE.inkDeep, 0.92);
export const HOVER_PATH_DOT_INK_CALM = withAlpha(PALETTE.inkDeep, 0.9);
export const HOVER_PATH_DOT_SAFE_FULL = withAlpha(PALETTE.amberPrimary, 0.94);
export const HOVER_PATH_DOT_SAFE_CALM = withAlpha(PALETTE.amberPrimary, 0.86);
export const HOVER_PATH_DOT_SAFE_HALO = withAlpha(PALETTE.amberPrimary, 0.24);
export const HOVER_PATH_DOT_INTERACT_FULL = withAlpha(PALETTE.amberBright, 0.96);
export const HOVER_PATH_DOT_INTERACT_CALM = withAlpha(PALETTE.amberBright, 0.88);
export const HOVER_PATH_DOT_INTERACT_HALO = withAlpha(PALETTE.amberBright, 0.24);
export const HOVER_PATH_DOT_HAZARD_FULL = withAlpha(PALETTE.dangerCoral, 0.98);
export const HOVER_PATH_DOT_HAZARD_CALM = withAlpha(PALETTE.dangerCoral, 0.94);
export const HOVER_PATH_DOT_HAZARD_HALO = withAlpha(PALETTE.dangerCoral, 0.24);
export const HOVER_RETICLE_INK_FULL = withAlpha(PALETTE.inkDeep, 0.92);
export const HOVER_RETICLE_INK_CALM = withAlpha(PALETTE.inkDeep, 0.88);
export const HOVER_RETICLE_SAFE_FULL = withAlpha(PALETTE.amberPrimary, 0.94);
export const HOVER_RETICLE_SAFE_CALM = withAlpha(PALETTE.amberPrimary, 0.86);
export const HOVER_RETICLE_SAFE_FILL = withAlpha(PALETTE.amberPrimary, 0.12);
export const HOVER_RETICLE_INTERACT_FULL = withAlpha(PALETTE.amberBright, 0.96);
export const HOVER_RETICLE_INTERACT_CALM = withAlpha(PALETTE.amberBright, 0.88);
export const HOVER_RETICLE_INTERACT_FILL = withAlpha(PALETTE.amberBright, 0.14);
export const HOVER_RETICLE_HAZARD_FULL = withAlpha(PALETTE.dangerCoral, 0.98);
export const HOVER_RETICLE_HAZARD_CALM = withAlpha(PALETTE.dangerCoral, 0.94);
export const HOVER_RETICLE_HAZARD_FILL = withAlpha(PALETTE.dangerCoral, 0.14);
export const ALTAR_RING_INK_BACKING = withAlpha(PALETTE.inkDeep, 0.82);
export const ALTAR_RING_EXPLORED_STROKE = withAlpha(PALETTE.weaknessViolet, 0.78);
export const ALTAR_RING_INNER_AMBER_VIS = withAlpha(PALETTE.amberBright, 0.84);
export const ALTAR_RING_INNER_AMBER_EXP = withAlpha(PALETTE.amberPrimary, 0.78);
export const ALTAR_SPENT_DIM_FILL_VIS = withAlpha(PALETTE.inkDeep, 0.58);
export const ALTAR_SPENT_DIM_FILL_EXP = withAlpha(PALETTE.inkDeep, 0.48);
export const ALTAR_SPENT_RING_VIS = withAlpha(PALETTE.textMuted, 0.84);
export const ALTAR_SPENT_RING_EXP = withAlpha(PALETTE.textMuted, 0.76);
export const ALTAR_SPENT_PIP_INK = withAlpha(PALETTE.inkDeep, 0.88);
export const ALTAR_SPENT_PIP_VIS = withAlpha(PALETTE.textMuted, 0.88);
export const ALTAR_SPENT_PIP_EXP = withAlpha(PALETTE.textMuted, 0.8);
export const ALTAR_PROMPT_PILL_BG = withAlpha(PALETTE.bgAbyss, 0.94);
export const DIR_VECTOR: Readonly<Record<Direction, { readonly dx: number; readonly dy: number }>> =
  deepFreeze({
    up: { dx: 0, dy: -1 },
    down: { dx: 0, dy: 1 },
    left: { dx: -1, dy: 0 },
    right: { dx: 1, dy: 0 },
  });
export const DASH_CORRODE_RING: readonly number[] = deepFreeze([7, 5]);
export const DASH_SEAL_SLOW: readonly number[] = deepFreeze([4, 4]);
export const DASH_RETICLE_WIDE: readonly number[] = deepFreeze([6, 4]);
export const DASH_STAIRS_LOCKED: readonly number[] = deepFreeze([5, 3]);
export const DASH_SANCTUARY_SPENT: readonly number[] = deepFreeze([4, 3]);
export const DASH_VAULT_OPENED: readonly number[] = deepFreeze([3, 3]);
export const DASH_ALTAR_SPENT: readonly number[] = deepFreeze([4, 3]);
export const DASH_ENCOUNTER_DISENGAGED: readonly number[] = deepFreeze([4, 3]);
export const DASH_WARMUP: readonly number[] = deepFreeze([5, 4]);
export const DASH_EMPTY: readonly number[] = deepFreeze([]);

export interface BootSaveNoticeOptions {
  readonly metaMigratedFromVersion?: 1;
  readonly metaBoundCount?: number;
  readonly metaTotalCount?: number;
}

export function resolveBootSaveNotice(
  notice: BootSaveNotice,
  metaDegraded: boolean,
  runDegraded: boolean,
  state: RunState,
  persistRun = true,
  options?: BootSaveNoticeOptions,
): SaveNoticeView | null {
  const boundCount = state.codex.pactedSpeciesCount;
  const totalCount = state.codex.totalSpeciesCount;
  const migratedFrom = options?.metaMigratedFromVersion;
  const migratedBoundCount = options?.metaBoundCount ?? boundCount;
  const migratedTotalCount = options?.metaTotalCount ?? totalCount;

  if (metaDegraded && notice === 'resumed') {
    return {
      tone: 'warn',
      text: `▲ 兽谱异常（原槽已保护）· 续接第${state.floor}/${state.maxFloors}层 ${state.stats.stepsTaken}步`,
    };
  }
  if (metaDegraded && runDegraded) {
    if (!persistRun) {
      return {
        tone: 'warn',
        text: '▲ 兽谱异常（原兽谱与局内原槽已保护）· 临时记录启程',
      };
    }
    return {
      tone: 'warn',
      text: '▲ 局内存档已清理，兽谱异常（原槽已保护）· 已开新夜潜',
    };
  }
  if (metaDegraded) {
    if (!persistRun) {
      return {
        tone: 'warn',
        text: '▲ 兽谱存档异常（原槽已保护）· 以临时记录启程',
      };
    }
    return {
      tone: 'warn',
      text: '▲ 兽谱存档异常（原槽已保护）· 已开新夜潜并仅存局内',
    };
  }
  if (runDegraded || notice === 'run_degraded') {
    if (!persistRun) {
      return {
        tone: 'warn',
        text: '▲ 无法校验兽谱（局内原槽已保护）· 以临时记录启程',
      };
    }
    if (migratedFrom !== undefined) {
      return {
        tone: 'warn',
        text: `▲ 局内存档异常已清理 · 兽谱已由 v${migratedFrom} 迁移至 v${META_SCHEMA_VERSION}（${migratedBoundCount}/${migratedTotalCount}）`,
      };
    }
    return {
      tone: 'warn',
      text: `▲ 局内存档异常已清理 · 保留兽谱 ${boundCount}/${totalCount} 重开`,
    };
  }
  if (notice === 'resumed') {
    if (migratedFrom !== undefined) {
      return {
        tone: 'saved',
        text: `✓ 已续接存档 · 第${state.floor}/${state.maxFloors}层 ${state.stats.stepsTaken}步 · 兽谱已由 v${migratedFrom} 迁移至 v${META_SCHEMA_VERSION}（${migratedBoundCount}/${migratedTotalCount}）`,
      };
    }
    return {
      tone: 'saved',
      text: `✓ 已续接存档 · 第${state.floor}/${state.maxFloors}层 ${state.stats.stepsTaken}步 · 兽谱 ${boundCount}/${totalCount}`,
    };
  }
  if (notice === 'meta_loaded') {
    if (migratedFrom !== undefined) {
      return {
        tone: 'saved',
        text: `✓ 兽谱已由 v${migratedFrom} 迁移至 v${META_SCHEMA_VERSION} · 已恢复 ${migratedBoundCount}/${migratedTotalCount} · 提灯启程`,
      };
    }
    return {
      tone: 'saved',
      text: `✓ 已恢复兽谱 ${boundCount}/${totalCount} · 提灯启程`,
    };
  }
  return null;
}

export function mapFloorNumberToFootstepTheme(floor: number | undefined): AmbienceFloorTheme {
  switch (floor) {
    case 2:
      return 'stele_mist';
    case 3:
      return 'patrol_lantern';
    case 4:
      return 'corrode_tide';
    case 5:
      return 'bell_echo';
    default:
      return 'standard_lantern';
  }
}

export function resolveMovedFootstepFloorTheme(
  state: RunState,
  eventFloor: number | undefined,
): AmbienceFloorTheme {
  if (state.floorThemeMode === true) {
    const ruleId = state.floorTheme?.ruleId;
    switch (ruleId) {
      case 'standard_lantern':
      case 'stele_mist':
      case 'patrol_lantern':
      case 'corrode_tide':
      case 'bell_echo':
        return ruleId;
      default:
        break;
    }
  }
  const floor =
    typeof eventFloor === 'number' && Number.isFinite(eventFloor) ? eventFloor : state.floor;
  return mapFloorNumberToFootstepTheme(floor);
}

export type DeferredBattleTurnAction =
  | { readonly kind: 'skill'; readonly skillIndex: number }
  | { readonly kind: 'switch'; readonly memberIndex: number }
  | { readonly kind: 'pact'; readonly codexOnly?: boolean };

export function isSameBattleTurnAction(
  a: DeferredBattleTurnAction | null | undefined,
  b: DeferredBattleTurnAction | null | undefined,
): boolean {
  if (a == null || b == null || a.kind !== b.kind) {
    return false;
  }
  switch (a.kind) {
    case 'skill':
      return b.kind === 'skill' && a.skillIndex === b.skillIndex;
    case 'switch':
      return b.kind === 'switch' && a.memberIndex === b.memberIndex;
    case 'pact':
      return b.kind === 'pact' && Boolean(a.codexOnly) === Boolean(b.codexOnly);
  }
}

export function toBattleTurnActionFromInput(input: Input): DeferredBattleTurnAction | null {
  switch (input.type) {
    case 'use_skill':
      return { kind: 'skill', skillIndex: input.skillIndex };
    case 'switch_active':
      return { kind: 'switch', memberIndex: input.memberIndex };
    case 'attempt_pact':
      return input.replaceSlotIndex === -1 ? { kind: 'pact', codexOnly: true } : { kind: 'pact' };
    default:
      return null;
  }
}

/**
 * Enriches a generic `action_ignored: 'pact_condition_not_met'` whisper with the
 * target's exact unmet bond condition & live progress from `BindingTelemetryView`,
 * keeping `'尚未满足稀有结契条件'` intact and free of forbidden terms.
 */
const EMBEDDED_PHASE_PROGRESS_RE = /[（(]\s*(?:当前\s*)?\d+\s*\/\s*\d+\s*阶\s*[）)]/;
const PHASE_PROGRESS_TOKEN_RE = /^\d+\/\d+阶$/;

function hasEmbeddedBondProgress(label: string, progress: string): boolean {
  const compactProgress = progress.replace(/\s+/g, '');
  if (compactProgress.length === 0) {
    return false;
  }
  if (PHASE_PROGRESS_TOKEN_RE.test(compactProgress) && EMBEDDED_PHASE_PROGRESS_RE.test(label)) {
    return true;
  }
  let openIdx = -1;
  for (let i = 0; i < label.length; i += 1) {
    const ch = label[i];
    if (ch === '（' || ch === '(') {
      openIdx = i + 1;
    } else if ((ch === '）' || ch === ')') && openIdx >= 0) {
      if (label.slice(openIdx, i).replace(/\s+/g, '').includes(compactProgress)) {
        return true;
      }
      openIdx = -1;
    }
  }
  return false;
}

export function formatPactConditionBlockedWhisper(
  baseWhisper: string | null,
  binding: BindingTelemetryView | null | undefined,
): string | null {
  if (
    typeof baseWhisper !== 'string' ||
    baseWhisper.trim().length === 0 ||
    !baseWhisper.includes('尚未满足稀有结契条件') ||
    binding == null ||
    binding.conditionMet === true
  ) {
    return baseWhisper;
  }
  const rawLabel = typeof binding.bondConditionLabel === 'string' ? binding.bondConditionLabel.trim() : '';
  if (rawLabel.length === 0) {
    return baseWhisper;
  }
  const rawProgress =
    typeof binding.bondConditionProgress === 'string' ? binding.bondConditionProgress.trim() : '';
  let progressSuffix = '';
  if (rawProgress.length > 0) {
    if (!hasEmbeddedBondProgress(rawLabel, rawProgress)) {
      progressSuffix = `（${rawProgress}）`;
    }
  } else if (
    !rawLabel.includes('剩盾') &&
    !EMBEDDED_PHASE_PROGRESS_RE.test(rawLabel) &&
    rawLabel.includes('护盾') &&
    typeof binding.targetShield === 'number'
  ) {
    const shieldFloor = Number.isFinite(binding.targetShield)
      ? Math.floor(binding.targetShield)
      : 0;
    if (shieldFloor > 0) {
      progressSuffix = `（剩盾 ${shieldFloor}）`;
    }
  }
  const targetName = typeof binding.targetName === 'string' ? binding.targetName.trim() : '';
  if (targetName.length > 0 && !rawLabel.includes(targetName)) {
    return `${baseWhisper} · ${targetName}${progressSuffix}：${rawLabel}`;
  }
  return `${baseWhisper}${progressSuffix}：${rawLabel}`;
}

type SpeciesRarityLookup =
  | ReadonlyMap<string, Rarity>
  | Readonly<Record<string, Rarity | undefined>>;

function resolvePactReplaceRarityRank(rarity: Rarity | undefined): number {
  if (rarity === 'boss') return 4;
  if (rarity === 'rare') return 3;
  if (rarity === 'uncommon') return 2;
  return 1;
}

function lookupPactReplaceRarity(
  rarityBySpeciesId: SpeciesRarityLookup | undefined,
  speciesId: string,
): Rarity | undefined {
  if (rarityBySpeciesId == null) {
    return undefined;
  }
  if (
    rarityBySpeciesId instanceof Map ||
    typeof (rarityBySpeciesId as { get?: unknown }).get === 'function'
  ) {
    return (rarityBySpeciesId as ReadonlyMap<string, Rarity>).get(speciesId);
  }
  return Object.prototype.hasOwnProperty.call(rarityBySpeciesId, speciesId)
    ? (rarityBySpeciesId as Readonly<Record<string, Rarity | undefined>>)[speciesId]
    : undefined;
}

function toPactReplaceRarityMap(
  rarityBySpeciesId: SpeciesRarityLookup | undefined,
): ReadonlyMap<string, Rarity> | undefined {
  if (rarityBySpeciesId == null) {
    return undefined;
  }
  if (
    rarityBySpeciesId instanceof Map ||
    typeof (rarityBySpeciesId as { get?: unknown }).get === 'function'
  ) {
    return rarityBySpeciesId as ReadonlyMap<string, Rarity>;
  }
  const map = new Map<string, Rarity>();
  for (const [speciesId, rarity] of Object.entries(rarityBySpeciesId)) {
    if (rarity !== undefined) {
      map.set(speciesId, rarity);
    }
  }
  return map;
}

/**
 * Duplicate-species-aware wrapper around `resolveRecommendedPactReplaceSlot`.
 * When pacting a target whose species already exists on a non-living-active slot,
 * recommends replacing that duplicate slot instead of sacrificing a distinct role/element.
 * Ranks duplicate candidates with deterministic integer-only comparisons:
 * 1) fainted (`hp <= 0`) before living (`hp > 0`),
 * 2) lower HP ratio (`aHp * bMaxHp < bHp * aMaxHp`),
 * 3) lower rarity (`common < uncommon < rare < boss`),
 * 4) higher `slotIndex` on ties.
 * Never recommends a living active member (`slotIdx === activeIndex && member.hp > 0`).
 * When the living active member matches `targetSpeciesId` and no non-living-active
 * duplicate exists in `members`, returns `-1` (recommending `[0] 仅结契入谱` instead
 * of sacrificing a distinct bench species).
 * Falls back identically to `resolveRecommendedPactReplaceSlot` when no member matches
 * `targetSpeciesId` or `targetSpeciesId` is absent.
 */
export function resolveDuplicateAwarePactReplaceSlot(
  members: readonly (PactReplaceSlotCandidate | null | undefined)[],
  activeIndex: number,
  rarityBySpeciesId?: SpeciesRarityLookup,
  targetSpeciesId?: string | null,
): number {
  if (!Array.isArray(members)) {
    return -1;
  }
  const normalizedTargetSpeciesId =
    typeof targetSpeciesId === 'string' ? targetSpeciesId.trim() : '';

  if (normalizedTargetSpeciesId.length > 0) {
    let bestIdx = -1;
    let bestFainted = false;
    let bestHp = 0;
    let bestMaxHp = 1;
    let bestRarityRank = Number.MAX_SAFE_INTEGER;
    let hasLivingActiveDuplicate = false;

    for (let slotIdx = 0; slotIdx < members.length; slotIdx += 1) {
      const member = members[slotIdx];
      if (member == null) {
        continue;
      }
      if (member.speciesId !== normalizedTargetSpeciesId) {
        continue;
      }
      if (slotIdx === activeIndex && member.hp > 0) {
        hasLivingActiveDuplicate = true;
        continue;
      }

      const safeMaxHp = Number.isFinite(member.maxHp) ? Math.max(1, Math.floor(member.maxHp)) : 1;
      const isFainted = !(member.hp > 0);
      const safeHp = Number.isFinite(member.hp)
        ? Math.max(0, Math.floor(member.hp))
        : member.hp === Number.POSITIVE_INFINITY
          ? safeMaxHp
          : 0;
      const rarityRank = resolvePactReplaceRarityRank(
        lookupPactReplaceRarity(rarityBySpeciesId, member.speciesId),
      );

      let isBetter = false;
      if (bestIdx === -1) {
        isBetter = true;
      } else if (isFainted !== bestFainted) {
        isBetter = isFainted;
      } else {
        const curRatioCross = BigInt(safeHp) * BigInt(bestMaxHp);
        const bestRatioCross = BigInt(bestHp) * BigInt(safeMaxHp);
        if (curRatioCross !== bestRatioCross) {
          isBetter = curRatioCross < bestRatioCross;
        } else if (rarityRank !== bestRarityRank) {
          isBetter = rarityRank < bestRarityRank;
        } else {
          isBetter = slotIdx > bestIdx;
        }
      }

      if (isBetter) {
        bestIdx = slotIdx;
        bestFainted = isFainted;
        bestHp = safeHp;
        bestMaxHp = safeMaxHp;
        bestRarityRank = rarityRank;
      }
    }

    if (bestIdx !== -1) {
      return bestIdx;
    }
    if (hasLivingActiveDuplicate) {
      return -1;
    }
  }

  return resolveRecommendedPactReplaceSlot(
    members as readonly PactReplaceSlotCandidate[],
    activeIndex,
    toPactReplaceRarityMap(rarityBySpeciesId),
  );
}

const EXPLORE_PRESERVED_OUTCOME_EVENTS: ReadonlySet<string> = new Set<
  SimEvent['type'] | 'courtyard_hearth_kindled'
>([
  'boss_defeated',
  'encounters_dispersed',
  'elite_trial_resolved',
  'fled',
  'shrine_claimed',
  'battle_reward_claimed',
  'battle_reward_skipped',
  'reward_chosen',
  'sanctuary_entered',
  'sanctuary_resolved',
  'vault_entered',
  'vault_resolved',
  'altar_entered',
  'altar_resolved',
  'elite_trial_entered',
  'secret_room_revealed',
  'secret_room_claimed',
  'trap_triggered',
  'corrode_tide_surge',
  'stele_brazier_ignited',
  'courtyard_hearth_kindled',
  'floor_descended',
  'run_started',
  'run_restarted',
]);

const COMBAT_ONLY_WHISPER_EVENTS: ReadonlySet<SimEvent['type']> = new Set([
  'shield_broken',
  'weakness_applied',
  'status_applied',
  'status_damage',
  'attack_resolved',
  'attack_missed',
  'unit_fainted',
  'pact_attempted',
  'boss_appeared',
  'boss_phase_changed',
  'boss_charge_started',
  'boss_charge_interrupted',
  'boss_ultimate_unleashed',
  'boss_summoned',
  'boss_element_shifted',
]);

export const PLAYER_REJECTED_ACTION_REASONS: ReadonlySet<string> = createImmutableReadonlySet([
  'insufficient_charge',
  'insufficient_stacks',
  'insufficient_hp',
  'skill_on_cooldown',
  'passive_skill_not_castable',
  'boss_locks_stairs',
  'target_fainted',
  'member_fainted',
  'member_already_active',
  'cannot_flee_encounter',
  'stacks_lost_mid_turn',
  'pact_condition_invalidated_mid_turn',
]);

const STALE_COMBAT_WHISPER_RE =
  /护盾碎裂|破绽大开|破绽叠加|削减护盾|蚀渊侵蚀发作|残薪燃血消耗|首领开始蓄力|首领倾泻(?:绝技|大招)|打断成功！|打断「|五行转相|五行连转|五行转为|唤出增援|召唤「|镇守转入第|转入[二三]阶段|连破二\/三阶段?|并开始蓄力|层镇守现身|施加「/;

export function resolveExploreLatestEventLine(
  state: RunState | null,
  rawWhisper: string | null | undefined,
  options?: { readonly hasPendingExploreOffer?: boolean },
): string | null | undefined {
  if (state === null || state.phase !== 'explore' || state.battle !== null) {
    return rawWhisper;
  }
  if (options?.hasPendingExploreOffer === true) {
    return rawWhisper;
  }
  const rawEvents = readSafeSceneProp(state, 'lastEvents');
  let events: readonly SimEvent[] = [];
  let scanCount = 0;
  if (rawEvents !== SCENE_PROP_READ_FAILED && rawEvents !== null && typeof rawEvents === 'object') {
    try {
      if (Array.isArray(rawEvents)) {
        const len = rawEvents.length;
        if (typeof len === 'number' && Number.isInteger(len) && len > 0) {
          events = rawEvents as readonly SimEvent[];
          scanCount = len < 256 ? len : 256;
        }
      }
    } catch {
      events = [];
      scanCount = 0;
    }
  }
  let battleToExploreIdx = -1;
  let hasPreservedOutcome = false;
  let hasExploreStepEvent = false;
  let hasCombatOnlyEvent = false;
  let lastSucceededPactEv: Extract<SimEvent, { readonly type: 'pact_resolved' }> | null = null;
  let lastFailedPactEv: Extract<SimEvent, { readonly type: 'pact_resolved' }> | null = null;
  for (let i = 0; i < scanCount; i += 1) {
    let ev: unknown;
    try {
      ev = events[i];
    } catch {
      continue;
    }
    if (!isSafeNonArrayObject(ev)) {
      continue;
    }
    const evType = readSafeSceneProp(ev, 'type');
    if (typeof evType !== 'string') {
      continue;
    }
    if (
      evType === 'phase_changed' &&
      readSafeSceneProp(ev, 'from') === 'battle' &&
      readSafeSceneProp(ev, 'to') === 'explore'
    ) {
      battleToExploreIdx = i;
    }
    if (evType === 'pact_resolved') {
      const pactEv = ev as unknown as Extract<SimEvent, { readonly type: 'pact_resolved' }>;
      if (readSafeSceneProp(ev, 'succeeded') === true) {
        hasPreservedOutcome = true;
        lastSucceededPactEv = pactEv;
      } else {
        lastFailedPactEv = pactEv;
        hasCombatOnlyEvent = true;
      }
    } else if (EXPLORE_PRESERVED_OUTCOME_EVENTS.has(evType)) {
      hasPreservedOutcome = true;
    }
    if (
      evType === 'moved' ||
      evType === 'move_blocked' ||
      evType === 'waited' ||
      evType === 'encounter_moved'
    ) {
      hasExploreStepEvent = true;
    }
    if (COMBAT_ONLY_WHISPER_EVENTS.has(evType as SimEvent['type'])) {
      hasCombatOnlyEvent = true;
    }
  }

  const isStaleCombatText =
    typeof rawWhisper === 'string' && STALE_COMBAT_WHISPER_RE.test(rawWhisper);

  if (battleToExploreIdx >= 0 && (!hasPreservedOutcome || isStaleCombatText)) {
    let postBattleHeal = 0;
    for (let i = battleToExploreIdx - 1; i >= 0; i -= 1) {
      let ev: unknown;
      try {
        ev = events[i];
      } catch {
        break;
      }
      if (!isSafeNonArrayObject(ev) || readSafeSceneProp(ev, 'type') !== 'heal_resolved') {
        break;
      }
      const rawAmount = readSafeSceneProp(ev, 'amount');
      if (typeof rawAmount === 'number' && Number.isFinite(rawAmount) && rawAmount > 0) {
        postBattleHeal += Math.floor(rawAmount);
      }
    }
    const tick = typeof state.tick === 'number' && Number.isFinite(state.tick) ? Math.floor(state.tick) : 0;
    const prefix = tick > 0 ? `#${tick} ` : '';
    const victoryTail =
      postBattleHeal > 0
        ? `胜出脱战 · 休整回复 +${postBattleHeal} 气血`
        : '胜出脱战 · 继续探索夜墟';
    if (lastSucceededPactEv !== null) {
      const rawSpeciesId =
        typeof lastSucceededPactEv.speciesId === 'string'
          ? lastSucceededPactEv.speciesId.trim()
          : '';
      const name =
        rawSpeciesId.length > 0
          ? (SPECIES_NAME_BY_ID.get(rawSpeciesId) ?? rawSpeciesId)
          : '未知异兽';
      const pctSuffix = Number.isFinite(lastSucceededPactEv.chanceBp)
        ? `（${Math.max(0, Math.min(100, Math.round(lastSucceededPactEv.chanceBp / 100)))}%）`
        : '';
      const sep = pctSuffix.length > 0 ? '· ' : ' · ';
      return `${prefix}结契成功！${name} 已结契入谱${pctSuffix}${sep}${victoryTail}`;
    }
    if (!hasPreservedOutcome && lastFailedPactEv !== null) {
      const pctSuffix = Number.isFinite(lastFailedPactEv.chanceBp)
        ? `（${Math.max(0, Math.min(100, Math.round(lastFailedPactEv.chanceBp / 100)))}%）`
        : '';
      const sep = pctSuffix.length > 0 ? '· ' : ' · ';
      return `${prefix}结契未果${pctSuffix}${sep}${victoryTail}`;
    }
    return `${prefix}${victoryTail}`;
  }

  if (isStaleCombatText || (!hasPreservedOutcome && hasCombatOnlyEvent && !hasExploreStepEvent)) {
    return null;
  }

  return rawWhisper;
}

export function computeViewportMetrics(
  dungeon: DungeonRenderView,
  width: number,
  height: number,
  focusPos?: Point2D,
  out?: MutableViewportMetrics,
): ViewportMetrics {
  const rawTileSize = Math.floor(
    Math.min((width * 0.72) / dungeon.width, (height * 0.76) / dungeon.height),
  );
  const tileSize = Math.max(48, Math.min(64, rawTileSize));
  const fx = focusPos != null && Number.isFinite(focusPos.x) ? focusPos.x : dungeon.playerX;
  const fy = focusPos != null && Number.isFinite(focusPos.y) ? focusPos.y : dungeon.playerY;
  const isResting = Math.abs(fx - Math.round(fx)) < 1e-4 && Math.abs(fy - Math.round(fy)) < 1e-4;
  const rawOriginX = width * 0.5 - (fx + 0.5) * tileSize;
  const rawOriginY = height * 0.5 - (fy + 0.5) * tileSize;
  const originX = isResting ? Math.round(rawOriginX) : rawOriginX;
  const originY = isResting ? Math.round(rawOriginY) : rawOriginY;
  if (out != null) {
    out.tileSize = tileSize;
    out.originX = originX;
    out.originY = originY;
    return out;
  }
  return { tileSize, originX, originY };
}

export interface ExploreClickDungeonLike {
  readonly width: number;
  readonly height: number;
  readonly tiles: readonly TileKind[];
  readonly playerPos: Point;
  readonly stairsPos?: Point | null;
  readonly stairsUnlocked?: boolean;
  readonly shrines?: readonly ShrineNode[] | null;
  readonly sanctuaries?: readonly SanctuaryNode[] | null;
  readonly vaults?: readonly VaultNode[] | null;
  readonly altars?: readonly AltarNode[] | null;
  readonly eliteTrials?: readonly EliteTrialNode[] | null;
  readonly secretRooms?: readonly SecretRoomNode[] | null;
  readonly visible?: readonly boolean[] | null;
  readonly explored?: readonly boolean[] | null;
}

export interface ResolveExploreClickActionParams {
  readonly stageX: number;
  readonly stageY: number;
  readonly tileSize: number;
  readonly originX: number;
  readonly originY: number;
  readonly dungeon: ExploreClickDungeonLike | null | undefined;
  readonly canAct: boolean;
  readonly sanctuaryMode?: boolean;
  readonly vaultMode?: boolean;
  readonly altarMode?: boolean;
  readonly eliteTrialMode?: boolean;
  readonly secretRoomMode?: boolean;
}

export type ExploreClickAction =
  | { readonly type: 'move'; readonly dir: Direction }
  | { readonly type: 'interact' }
  | { readonly type: 'descend' };

interface MutableExploreClickParams {
  stageX: number;
  stageY: number;
  tileSize: number;
  originX: number;
  originY: number;
  dungeon: ExploreClickDungeonLike | null;
  canAct: boolean;
  sanctuaryMode: boolean;
  vaultMode: boolean;
  altarMode: boolean;
  eliteTrialMode: boolean;
  secretRoomMode: boolean;
}

export const SCRATCH_EXPLORE_CLICK_PARAMS: MutableExploreClickParams = {
  stageX: 0,
  stageY: 0,
  tileSize: 52,
  originX: 0,
  originY: 0,
  dungeon: null,
  canAct: false,
  sanctuaryMode: false,
  vaultMode: false,
  altarMode: false,
  eliteTrialMode: false,
  secretRoomMode: false,
};

export function isWalkableExploreTileKind(tile: unknown): boolean {
  return tile === 'floor' || tile === 'corridor' || tile === 'stairs_down';
}

function isExploreStepWalkable(
  tiles: readonly TileKind[],
  width: number,
  height: number,
  px: number,
  py: number,
  dir: Direction,
): boolean {
  const sx = px + (dir === 'right' ? 1 : dir === 'left' ? -1 : 0);
  const sy = py + (dir === 'down' ? 1 : dir === 'up' ? -1 : 0);
  if (sx < 0 || sx >= width || sy < 0 || sy >= height) {
    return false;
  }
  return isWalkableExploreTileKind(tiles[sy * width + sx]);
}

function resolveExploreLandmarkActionAtTile(
  dungeon: ExploreClickDungeonLike,
  tileX: number,
  tileY: number,
  sanctuaryEnabled: boolean,
  vaultEnabled: boolean,
  altarEnabled: boolean,
  eliteTrialEnabled: boolean,
  secretRoomEnabled: boolean,
): 'descend' | 'interact' | null {
  const MAX_SCENE_POI_SCAN = 256;
  const readBoundedSceneArrayLen = (raw: unknown): number => {
    try {
      if (!Array.isArray(raw)) {
        return 0;
      }
      const len = raw.length;
      if (!Number.isInteger(len) || len <= 0) {
        return 0;
      }
      return len > MAX_SCENE_POI_SCAN ? MAX_SCENE_POI_SCAN : len;
    } catch {
      return 0;
    }
  };
  const SCENE_PROP_READ_FAILED = Symbol('scene_prop_read_failed');
  const readScenePropSafe = (obj: unknown, key: string): unknown => {
    try {
      if (obj === null || typeof obj !== 'object') {
        return undefined;
      }
      return (obj as Record<string, unknown>)[key];
    } catch {
      return SCENE_PROP_READ_FAILED;
    }
  };
  const stairsPos = readScenePropSafe(dungeon, 'stairsPos');
  if (
    readScenePropSafe(dungeon, 'stairsUnlocked') === true &&
    stairsPos !== null &&
    stairsPos !== undefined &&
    typeof stairsPos === 'object'
  ) {
    const sx = readScenePropSafe(stairsPos, 'x');
    const sy = readScenePropSafe(stairsPos, 'y');
    if (
      typeof sx === 'number' &&
      typeof sy === 'number' &&
      Number.isInteger(sx) &&
      Number.isInteger(sy) &&
      sx === tileX &&
      sy === tileY
    ) {
      return 'descend';
    }
  }
  const matchesPoiTile = (node: unknown, flagKey: string, wantFlag: boolean, requireRevealed = false): boolean => {
    if (node === null || typeof node !== 'object') {
      return false;
    }
    if (requireRevealed && readScenePropSafe(node, 'revealed') !== true) {
      return false;
    }
    const flagVal = readScenePropSafe(node, flagKey);
    if (flagVal === SCENE_PROP_READ_FAILED || (wantFlag ? flagVal !== true : Boolean(flagVal))) {
      return false;
    }
    const pos = readScenePropSafe(node, 'pos');
    if (pos === null || typeof pos !== 'object') {
      return false;
    }
    return readScenePropSafe(pos, 'x') === tileX && readScenePropSafe(pos, 'y') === tileY;
  };
  const scanPoiList = (rawList: unknown, flagKey: string, requireRevealed = false): boolean => {
    const scanLen = readBoundedSceneArrayLen(rawList);
    if (scanLen <= 0) {
      return false;
    }
    const list = rawList as readonly unknown[];
    for (let i = 0; i < scanLen; i += 1) {
      let node: unknown;
      try {
        if (!Object.prototype.hasOwnProperty.call(list, i)) {
          continue;
        }
        node = list[i];
      } catch {
        continue;
      }
      if (matchesPoiTile(node, flagKey, false, requireRevealed)) {
        return true;
      }
    }
    return false;
  };

  if (scanPoiList(readScenePropSafe(dungeon, 'shrines'), 'claimed')) {
    return 'interact';
  }
  if (sanctuaryEnabled && scanPoiList(readScenePropSafe(dungeon, 'sanctuaries'), 'used')) {
    return 'interact';
  }
  if (vaultEnabled && scanPoiList(readScenePropSafe(dungeon, 'vaults'), 'opened')) {
    return 'interact';
  }
  if (altarEnabled && scanPoiList(readScenePropSafe(dungeon, 'altars'), 'used')) {
    return 'interact';
  }
  if (eliteTrialEnabled && scanPoiList(readScenePropSafe(dungeon, 'eliteTrials'), 'resolved')) {
    return 'interact';
  }
  if (secretRoomEnabled && scanPoiList(readScenePropSafe(dungeon, 'secretRooms'), 'claimed', true)) {
    return 'interact';
  }
  return null;
}

export function resolveExploreClickAction(
  params: ResolveExploreClickActionParams,
): ExploreClickAction | null {
  try {
    return resolveExploreClickActionImpl(params);
  } catch {
    return null;
  }
}

function resolveExploreClickActionImpl(
  params: ResolveExploreClickActionParams,
): ExploreClickAction | null {
  if (params === null || params === undefined || !params.canAct) {
    return null;
  }
  const { stageX, stageY, tileSize, originX, originY, dungeon } = params;
  if (
    !Number.isFinite(stageX) ||
    !Number.isFinite(stageY) ||
    !Number.isFinite(tileSize) ||
    tileSize <= 0 ||
    !Number.isFinite(originX) ||
    !Number.isFinite(originY)
  ) {
    return null;
  }
  if (dungeon === null || dungeon === undefined || typeof dungeon !== 'object') {
    return null;
  }
  const width = dungeon.width;
  const height = dungeon.height;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    !Array.isArray(dungeon.tiles) ||
    dungeon.tiles.length < width * height
  ) {
    return null;
  }
  const playerPos = dungeon.playerPos;
  if (
    playerPos === null ||
    playerPos === undefined ||
    !Number.isInteger(playerPos.x) ||
    !Number.isInteger(playerPos.y) ||
    playerPos.x < 0 ||
    playerPos.x >= width ||
    playerPos.y < 0 ||
    playerPos.y >= height
  ) {
    return null;
  }

  const tx = Math.floor((stageX - originX) / tileSize);
  const ty = Math.floor((stageY - originY) / tileSize);
  if (
    !Number.isInteger(tx) ||
    !Number.isInteger(ty) ||
    tx < 0 ||
    ty < 0 ||
    tx >= width ||
    ty >= height
  ) {
    return null;
  }

  const px = playerPos.x;
  const py = playerPos.y;

  // Case A: Clicked player's own tile -> descend on unlocked stairs, or interact on active landmark
  if (tx === px && ty === py) {
    const landmarkAction = resolveExploreLandmarkActionAtTile(
      dungeon,
      px,
      py,
      params.sanctuaryMode !== false,
      params.vaultMode !== false,
      params.altarMode !== false,
      params.eliteTrialMode !== false,
      params.secretRoomMode !== false,
    );
    return landmarkAction !== null ? { type: landmarkAction } : null;
  }

  // Case B: Clicked another tile -> 1-step cardinal move toward (tx, ty)
  const dx = tx - px;
  const dy = ty - py;
  const absDx = Math.abs(dx);
  const absDy = Math.abs(dy);
  const clickedIdx = ty * width + tx;
  const clickedTile = dungeon.tiles[clickedIdx];

  if (absDx + absDy === 1) {
    if (typeof clickedTile !== 'string') {
      return null;
    }
    if (clickedTile === 'wall') {
      if (Array.isArray(dungeon.visible) && dungeon.visible[clickedIdx] !== true) {
        return null;
      }
    } else if (!isWalkableExploreTileKind(clickedTile)) {
      return null;
    }
    const dir: Direction = dx === 1 ? 'right' : dx === -1 ? 'left' : dy === 1 ? 'down' : 'up';
    return { type: 'move', dir };
  }

  // Non-adjacent clicks (|dx| + |dy| > 1): ignore solid walls, sparse/invalid tiles, and unexplored/unlit void tiles
  if (!isWalkableExploreTileKind(clickedTile)) {
    return null;
  }
  if (
    Array.isArray(dungeon.explored) &&
    dungeon.explored[clickedIdx] !== true &&
    (!Array.isArray(dungeon.visible) || dungeon.visible[clickedIdx] !== true)
  ) {
    return null;
  }

  const primaryDir: Direction =
    absDx >= absDy ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up';
  const secondaryDir: Direction | null =
    dx !== 0 && dy !== 0
      ? absDx >= absDy
        ? dy > 0
          ? 'down'
          : 'up'
        : dx > 0
          ? 'right'
          : 'left'
      : null;

  if (isExploreStepWalkable(dungeon.tiles, width, height, px, py, primaryDir)) {
    return { type: 'move', dir: primaryDir };
  }
  if (
    secondaryDir !== null &&
    isExploreStepWalkable(dungeon.tiles, width, height, px, py, secondaryDir)
  ) {
    return { type: 'move', dir: secondaryDir };
  }
  return { type: 'move', dir: primaryDir };
}

export const MAX_EXPLORE_AUTOWALK_STEPS = 128;
export const MAX_EXPLORE_AUTOWALK_GRID_CELLS = 65536;
export const MAX_EXPLORE_AUTOWALK_GRID_DIM = 32767;
export const EXPLORE_AUTOWALK_DIR_UP = 0;
export const EXPLORE_AUTOWALK_DIR_DOWN = 1;
export const EXPLORE_AUTOWALK_DIR_LEFT = 2;
export const EXPLORE_AUTOWALK_DIR_RIGHT = 3;

const EXPLORE_AUTOWALK_CODE_TO_DIR: readonly Direction[] = ['up', 'down', 'left', 'right'];
const EXPLORE_AUTOWALK_DX = new Int8Array([0, 0, -1, 1]);
const EXPLORE_AUTOWALK_DY = new Int8Array([-1, 1, 0, 0]);

export function exploreAutoWalkDirCodeToDirection(code: number): Direction | null {
  return code === 0 || code === 1 || code === 2 || code === 3
    ? EXPLORE_AUTOWALK_CODE_TO_DIR[code]!
    : null;
}

export interface ExploreAutoWalkCorrodeTideLike {
  readonly period?: number;
  readonly turn?: number;
  readonly phase?: 'calm' | 'warning' | 'surge';
  readonly floodedMask: readonly boolean[];
}

export interface ExploreAutoWalkDungeonLike {
  readonly width: number;
  readonly height: number;
  readonly tiles: readonly TileKind[];
  readonly explored: readonly boolean[];
  readonly visible?: readonly boolean[] | null;
  readonly playerPos: Point;
  readonly traps?: readonly TrapNode[] | null;
  readonly encounters?: readonly EncounterNode[] | null;
}

function computeExploreCorrodeTidePhase(
  turn: number,
  period: number,
): 'calm' | 'warning' | 'surge' {
  if (!Number.isFinite(turn) || !Number.isFinite(period)) {
    return 'calm';
  }
  const normalizedPeriod = Math.floor(period);
  if (normalizedPeriod <= 1 || !Number.isSafeInteger(normalizedPeriod)) {
    return 'calm';
  }
  const normalizedTurn = Math.floor(turn);
  const rem = normalizedTurn % normalizedPeriod;
  const mod = rem < 0 ? rem + normalizedPeriod : rem === 0 ? 0 : rem;
  if (mod === normalizedPeriod - 1) {
    return 'surge';
  }
  if (mod === normalizedPeriod - 2) {
    return 'warning';
  }
  return 'calm';
}

export function resolveExploreCorrodeTideCurrentTurn(
  corrodeTide: ExploreAutoWalkCorrodeTideLike | null | undefined,
  floorThemeTurn?: number,
): number | null {
  if (typeof floorThemeTurn === 'number' && Number.isFinite(floorThemeTurn)) {
    const clamped = Math.max(0, Math.floor(floorThemeTurn));
    return Number.isSafeInteger(clamped) ? clamped : null;
  }
  if (
    corrodeTide != null &&
    typeof corrodeTide === 'object' &&
    typeof corrodeTide.turn === 'number' &&
    Number.isFinite(corrodeTide.turn)
  ) {
    const clamped = Math.max(0, Math.floor(corrodeTide.turn));
    return Number.isSafeInteger(clamped) ? clamped : null;
  }
  return null;
}

const MAX_RELICS_SCAN = 128;

export function countValidRelics(relics: unknown): number {
  let rawLen: unknown;
  try {
    if (!Array.isArray(relics)) {
      return 0;
    }
    rawLen = relics.length;
  } catch {
    return 0;
  }
  if (typeof rawLen !== 'number' || !Number.isFinite(rawLen) || rawLen <= 0) {
    return 0;
  }
  const scanLen = rawLen > MAX_RELICS_SCAN ? MAX_RELICS_SCAN : Math.floor(rawLen);
  let count = 0;
  for (let i = 0; i < scanLen; i += 1) {
    let hasOwn: boolean;
    try {
      hasOwn = Object.prototype.hasOwnProperty.call(relics, i);
    } catch {
      return 0;
    }
    if (!hasOwn) continue;
    let relic: unknown;
    try {
      relic = relics[i];
    } catch {
      continue;
    }
    if (relic == null || typeof relic !== 'object') continue;
    let rawId: unknown;
    try {
      rawId = (relic as { id?: unknown }).id;
    } catch {
      continue;
    }
    if (typeof rawId === 'string' && rawId.trim().length > 0) {
      count += 1;
    }
  }
  try {
    if (!Array.isArray(relics)) return 0;
  } catch {
    return 0;
  }
  return count;
}

export function findLastValidRelicId(relics: unknown): string | undefined {
  let rawLen: unknown;
  try {
    if (!Array.isArray(relics)) {
      return undefined;
    }
    rawLen = relics.length;
  } catch {
    return undefined;
  }
  if (typeof rawLen !== 'number' || !Number.isFinite(rawLen) || rawLen <= 0) {
    return undefined;
  }
  const scanLen = rawLen > MAX_RELICS_SCAN ? MAX_RELICS_SCAN : Math.floor(rawLen);
  for (let i = scanLen - 1; i >= 0; i -= 1) {
    let hasOwn: boolean;
    try {
      hasOwn = Object.prototype.hasOwnProperty.call(relics, i);
    } catch {
      return undefined;
    }
    if (!hasOwn) continue;
    let relic: unknown;
    try {
      relic = relics[i];
    } catch {
      continue;
    }
    if (relic == null || typeof relic !== 'object') continue;
    let rawId: unknown;
    try {
      rawId = (relic as { id?: unknown }).id;
    } catch {
      continue;
    }
    if (typeof rawId === 'string') {
      const trimmed = rawId.trim();
      if (trimmed.length > 0) {
        try {
          if (!Array.isArray(relics)) return undefined;
        } catch {
          return undefined;
        }
        return trimmed;
      }
    }
  }
  return undefined;
}

export function isCodexChangeSeenOnly(prev: CodexSnapshot, next: CodexSnapshot): boolean {
  if (prev === next || prev == null || next == null || typeof prev !== 'object' || typeof next !== 'object') {
    return false;
  }
  if (
    prev.pactedSpeciesCount !== next.pactedSpeciesCount ||
    prev.totalSpeciesCount !== next.totalSpeciesCount ||
    prev.globalBonusBp !== next.globalBonusBp
  ) {
    return false;
  }
  const prevEntries = prev.entries;
  const nextEntries = next.entries;
  if (
    prevEntries == null ||
    nextEntries == null ||
    typeof prevEntries !== 'object' ||
    typeof nextEntries !== 'object'
  ) {
    return false;
  }
  const prevKeys = Object.keys(prevEntries);
  for (let i = 0; i < prevKeys.length; i += 1) {
    const key = prevKeys[i]!;
    if (!Object.prototype.hasOwnProperty.call(nextEntries, key)) {
      return false;
    }
  }
  const nextKeys = Object.keys(nextEntries);
  let anySeenDiff = false;
  for (let i = 0; i < nextKeys.length; i += 1) {
    const key = nextKeys[i]!;
    const p = Object.prototype.hasOwnProperty.call(prevEntries, key) ? prevEntries[key] : undefined;
    const n = nextEntries[key];
    if (p === n) {
      continue;
    }
    if (n == null || typeof n !== 'object') {
      return false;
    }
    if (p != null && typeof p !== 'object') {
      return false;
    }
    const pPacted = p != null ? p.pactedCount : 0;
    if (pPacted !== n.pactedCount) {
      return false;
    }
    const pAff = p != null && Array.isArray(p.discoveredAffixes) ? p.discoveredAffixes : EMPTY_STRING_ARRAY;
    const nAff = Array.isArray(n.discoveredAffixes) ? n.discoveredAffixes : null;
    if (nAff === null || pAff.length !== nAff.length) {
      return false;
    }
    for (let j = 0; j < nAff.length; j += 1) {
      if (pAff[j] !== nAff[j]) {
        return false;
      }
    }
    const pSeen = p != null ? p.seenCount : 0;
    if (pSeen !== n.seenCount) {
      anySeenDiff = true;
    }
  }
  return anySeenDiff;
}

const MAX_SCENE_RELICS_SCAN = 512;

export function hasNewRelicsSafe(meta: MetaProgress | null, state: RunState): boolean {
  let rawRelics: unknown;
  let relicsLen = 0;
  try {
    if (state === null || state === undefined || typeof state !== 'object') {
      return false;
    }
    rawRelics = state.relics;
    if (!Array.isArray(rawRelics)) {
      return false;
    }
    const len = rawRelics.length;
    if (!Number.isInteger(len) || len <= 0) {
      return false;
    }
    relicsLen = len > MAX_SCENE_RELICS_SCAN ? MAX_SCENE_RELICS_SCAN : len;
  } catch {
    return false;
  }
  const relicsArr = rawRelics as readonly unknown[];
  let hasMalformed = false;
  for (let i = 0; i < relicsLen; i += 1) {
    let relic: unknown;
    try {
      if (!Object.prototype.hasOwnProperty.call(relicsArr, i)) {
        hasMalformed = true;
        break;
      }
      relic = relicsArr[i];
      if (
        relic === null ||
        relic === undefined ||
        typeof relic !== 'object' ||
        typeof (relic as { id?: unknown }).id !== 'string' ||
        ((relic as { id: string }).id).trim().length === 0
      ) {
        hasMalformed = true;
        break;
      }
    } catch {
      hasMalformed = true;
      break;
    }
  }
  if (!hasMalformed) {
    try {
      return hasNewRelics(meta, state);
    } catch {
      return false;
    }
  }
  const isUnsafeRelicKey = (k: string): boolean =>
    k === '__proto__' || k === 'constructor' || k === 'prototype';
  let unlockedSet: Set<string> | null = null;
  try {
    const rawUnlocked =
      meta !== null && meta !== undefined && typeof meta === 'object'
        ? meta.unlockedRelicIds
        : null;
    if (Array.isArray(rawUnlocked)) {
      const uLen =
        Number.isInteger(rawUnlocked.length) && rawUnlocked.length > 0
          ? Math.min(rawUnlocked.length, MAX_SCENE_RELICS_SCAN)
          : 0;
      unlockedSet = new Set<string>();
      for (let i = 0; i < uLen; i += 1) {
        let entry: unknown;
        try {
          if (!Object.prototype.hasOwnProperty.call(rawUnlocked, i)) {
            continue;
          }
          entry = rawUnlocked[i];
        } catch {
          continue;
        }
        if (typeof entry === 'string') {
          const trimmed = entry.trim();
          if (trimmed.length > 0 && !isUnsafeRelicKey(trimmed)) {
            unlockedSet.add(trimmed);
          }
        }
      }
    }
  } catch {
    unlockedSet = null;
  }
  for (let i = 0; i < relicsLen; i += 1) {
    let rawId: unknown;
    try {
      if (!Object.prototype.hasOwnProperty.call(relicsArr, i)) {
        continue;
      }
      const relic = relicsArr[i];
      if (relic === null || relic === undefined || typeof relic !== 'object') {
        continue;
      }
      rawId = (relic as { id?: unknown }).id;
    } catch {
      continue;
    }
    if (typeof rawId !== 'string') {
      continue;
    }
    const trimmedId = rawId.trim();
    if (trimmedId.length === 0 || isUnsafeRelicKey(trimmedId)) {
      continue;
    }
    if (unlockedSet === null || !unlockedSet.has(trimmedId)) {
      return true;
    }
  }
  return false;
}
export function willCorrodeTideSurgeOnNextStep(
  corrodeTide: ExploreAutoWalkCorrodeTideLike | null | undefined,
  floorThemeTurn?: number,
): boolean {
  return willCorrodeTideSurgeAfterSteps(corrodeTide, 1, floorThemeTurn);
}

export function willCorrodeTideSurgeAfterSteps(
  corrodeTide: ExploreAutoWalkCorrodeTideLike | null | undefined,
  steps: number,
  floorThemeTurn?: number,
): boolean {
  if (
    corrodeTide == null ||
    typeof corrodeTide !== 'object' ||
    !Number.isSafeInteger(steps) ||
    steps <= 0
  ) {
    return false;
  }
  const rawPeriod = corrodeTide.period;
  if (rawPeriod === undefined) {
    return steps === 1 && corrodeTide.phase === 'warning';
  }
  if (typeof rawPeriod !== 'number' || !Number.isFinite(rawPeriod)) {
    return false;
  }
  const normalizedPeriod = Math.floor(rawPeriod);
  if (normalizedPeriod <= 1 || !Number.isSafeInteger(normalizedPeriod)) {
    return false;
  }
  const rawTurn =
    typeof floorThemeTurn === 'number' && Number.isFinite(floorThemeTurn)
      ? floorThemeTurn
      : typeof corrodeTide.turn === 'number' && Number.isFinite(corrodeTide.turn)
        ? corrodeTide.turn
        : 0;
  const clampedTurn = Math.max(0, Math.floor(rawTurn));
  const a = clampedTurn % normalizedPeriod;
  const b = steps % normalizedPeriod;
  const arrivalMod = a >= normalizedPeriod - b ? a - (normalizedPeriod - b) : a + b;
  return arrivalMod === normalizedPeriod - 1;
}

// Pre-allocated zero-GC BFS scratch buffers (resized atomically up to MAX_EXPLORE_AUTOWALK_GRID_CELLS).
let autoWalkBfsCapacity = 4096;

export function normalizeExploreDisengageGraceSteps(raw: unknown, tier: EncounterTier): number {
  if (
    tier !== 'boss' &&
    typeof raw === 'number' &&
    Number.isInteger(raw) &&
    raw > 0
  ) {
    return raw > MAX_EXPLORE_DISENGAGE_GRACE_STEPS ? MAX_EXPLORE_DISENGAGE_GRACE_STEPS : raw;
  }
  return 0;
}

export function getExploreEncounterDisengageGraceSteps(enc: EncounterNode): number {
  if (enc == null || enc.resolved !== false) {
    return 0;
  }
  return normalizeExploreDisengageGraceSteps(enc.disengageGraceSteps, enc.tier);
}

let autoWalkBfsVisitedStamp = new Uint32Array(autoWalkBfsCapacity);
let autoWalkBfsHazardStamp = new Uint32Array(autoWalkBfsCapacity);
let autoWalkBfsGraceStamp = new Uint32Array(autoWalkBfsCapacity);
let autoWalkBfsGraceMaxStep = new Uint8Array(autoWalkBfsCapacity);
let autoWalkBfsQueue = new Int32Array(autoWalkBfsCapacity);
let autoWalkBfsParentIdx = new Int32Array(autoWalkBfsCapacity);
let autoWalkBfsParentDir = new Uint8Array(autoWalkBfsCapacity);
let autoWalkBfsDist = new Uint16Array(autoWalkBfsCapacity);
let autoWalkBfsVisitToken = 0;
let autoWalkBfsHazardToken = 0;

function ensureAutoWalkBfsCapacity(requiredCells: number): boolean {
  if (
    !Number.isInteger(requiredCells) ||
    requiredCells <= 0 ||
    requiredCells > MAX_EXPLORE_AUTOWALK_GRID_CELLS
  ) {
    return false;
  }
  if (requiredCells <= autoWalkBfsCapacity) {
    return true;
  }
  let nextCap = autoWalkBfsCapacity;
  while (nextCap < requiredCells && nextCap < MAX_EXPLORE_AUTOWALK_GRID_CELLS) {
    nextCap *= 2;
  }
  if (nextCap > MAX_EXPLORE_AUTOWALK_GRID_CELLS) {
    nextCap = MAX_EXPLORE_AUTOWALK_GRID_CELLS;
  }
  try {
    // Allocate all 8 buffers into locals first so a thrown RangeError never corrupts static state.
    const nextVisitedStamp = new Uint32Array(nextCap);
    const nextHazardStamp = new Uint32Array(nextCap);
    const nextGraceStamp = new Uint32Array(nextCap);
    const nextGraceMaxStep = new Uint8Array(nextCap);
    const nextQueue = new Int32Array(nextCap);
    const nextParentIdx = new Int32Array(nextCap);
    const nextParentDir = new Uint8Array(nextCap);
    const nextDist = new Uint16Array(nextCap);
    autoWalkBfsVisitedStamp = nextVisitedStamp;
    autoWalkBfsHazardStamp = nextHazardStamp;
    autoWalkBfsGraceStamp = nextGraceStamp;
    autoWalkBfsGraceMaxStep = nextGraceMaxStep;
    autoWalkBfsQueue = nextQueue;
    autoWalkBfsParentIdx = nextParentIdx;
    autoWalkBfsParentDir = nextParentDir;
    autoWalkBfsDist = nextDist;
    autoWalkBfsCapacity = nextCap;
    autoWalkBfsVisitToken = 0;
    autoWalkBfsHazardToken = 0;
    return true;
  } catch {
    return false;
  }
}

/**
 * Pure zero-GC cardinal BFS pathfinder over explored, safe dungeon tiles.
 *
 * - Safety caps: Rejects grids with `width > 32767`, `height > 32767`, or `width * height > 65536`,
 *   and rejects non-`Int16Array` `outStepX`/`outStepY` buffers without mutation.
 * - Fog-of-War Honesty: Only traverses tiles where `explored[idx] === true` AND `isWalkableExploreTileKind(tiles[idx])`.
 *   When `Array.isArray(dungeon.visible)`, only unresolved encounters on currently visible tiles
 *   (`visible[idx] === true`) are avoided so unseen monsters in dark explored rooms are never leaked.
 * - Hazard & Encounter Avoidance: Never routes through intermediate tiles with an active visible trap
 *   (`!triggered && !disarmed && visible !== false`), a visible undefeated encounter (`!resolved`), or
 *   an active 4F `corrode_tide` flooded tile (so guaranteed dry connectivity is preferred), unless
 *   that tile is the exact clicked destination `(targetX, targetY)` itself.
 * - Writes step direction codes (`0=up, 1=down, 2=left, 3=right`) into `outDirCodes` and optional
 *   step coordinates into `outStepX`/`outStepY`. Returns step count (`0` if unreachable/invalid/capped).
 */
export function computeExploreAutoWalkPath(
  dungeon: ExploreAutoWalkDungeonLike | null | undefined,
  targetX: number,
  targetY: number,
  outDirCodes: Uint8Array,
  outStepX?: Int16Array | null,
  outStepY?: Int16Array | null,
  maxSteps = MAX_EXPLORE_AUTOWALK_STEPS,
  corrodeTide?: ExploreAutoWalkCorrodeTideLike | null,
  requireVisibleMask = false,
  trapMode = true,
): number {
  if (
    dungeon === null ||
    dungeon === undefined ||
    typeof dungeon !== 'object' ||
    !(outDirCodes instanceof Uint8Array) ||
    outDirCodes.length <= 0 ||
    (outStepX != null && !(outStepX instanceof Int16Array)) ||
    (outStepY != null && !(outStepY instanceof Int16Array))
  ) {
    return 0;
  }
  const width = dungeon.width;
  const height = dungeon.height;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    width > MAX_EXPLORE_AUTOWALK_GRID_DIM ||
    height > MAX_EXPLORE_AUTOWALK_GRID_DIM
  ) {
    return 0;
  }
  const totalCells = width * height;
  if (
    !Number.isSafeInteger(totalCells) ||
    totalCells <= 0 ||
    totalCells > MAX_EXPLORE_AUTOWALK_GRID_CELLS ||
    !Array.isArray(dungeon.tiles) ||
    dungeon.tiles.length < totalCells ||
    !Array.isArray(dungeon.explored) ||
    dungeon.explored.length < totalCells
  ) {
    return 0;
  }
  const playerPos = dungeon.playerPos;
  if (
    playerPos === null ||
    playerPos === undefined ||
    !Number.isInteger(playerPos.x) ||
    !Number.isInteger(playerPos.y) ||
    playerPos.x < 0 ||
    playerPos.x >= width ||
    playerPos.y < 0 ||
    playerPos.y >= height
  ) {
    return 0;
  }
  if (
    !Number.isInteger(targetX) ||
    !Number.isInteger(targetY) ||
    targetX < 0 ||
    targetX >= width ||
    targetY < 0 ||
    targetY >= height
  ) {
    return 0;
  }
  const px = playerPos.x;
  const py = playerPos.y;
  if (targetX === px && targetY === py) {
    return 0;
  }

  let effectiveMaxSteps =
    typeof maxSteps === 'number' && Number.isFinite(maxSteps)
      ? Math.floor(maxSteps)
      : MAX_EXPLORE_AUTOWALK_STEPS;
  if (effectiveMaxSteps > MAX_EXPLORE_AUTOWALK_STEPS) {
    effectiveMaxSteps = MAX_EXPLORE_AUTOWALK_STEPS;
  }
  if (effectiveMaxSteps > outDirCodes.length) {
    effectiveMaxSteps = outDirCodes.length;
  }
  if (outStepX != null && effectiveMaxSteps > outStepX.length) {
    effectiveMaxSteps = outStepX.length;
  }
  if (outStepY != null && effectiveMaxSteps > outStepY.length) {
    effectiveMaxSteps = outStepY.length;
  }
  if (effectiveMaxSteps <= 0) {
    return 0;
  }

  const startIdx = py * width + px;
  const targetIdx = targetY * width + targetX;
  const tiles = dungeon.tiles;
  const explored = dungeon.explored;
  const visible: readonly boolean[] | null = Array.isArray(dungeon.visible)
    ? dungeon.visible
    : null;

  // Target itself must be explored and a valid walkable TileKind (rejects walls & sparse holes)
  if (explored[targetIdx] !== true || !isWalkableExploreTileKind(tiles[targetIdx])) {
    return 0;
  }

  if (!ensureAutoWalkBfsCapacity(totalCells)) {
    return 0;
  }

  autoWalkBfsVisitToken += 1;
  if (autoWalkBfsVisitToken >= 0xfffffff0) {
    autoWalkBfsVisitedStamp.fill(0);
    autoWalkBfsVisitToken = 1;
  }
  const visitToken = autoWalkBfsVisitToken;

  autoWalkBfsHazardToken += 1;
  if (autoWalkBfsHazardToken >= 0xfffffff0) {
    autoWalkBfsHazardStamp.fill(0);
    autoWalkBfsGraceStamp.fill(0);
    autoWalkBfsHazardToken = 1;
  }
  const hazardToken = autoWalkBfsHazardToken;

  // Mark intermediate active visible traps as impassable (destination tile remains allowed)
  const trapEnabled = trapMode !== false;
  const traps = trapEnabled ? dungeon.traps : null;
  if (Array.isArray(traps)) {
    for (let i = 0; i < traps.length; i += 1) {
      const trap: TrapNode | null | undefined = traps[i];
      if (
        trap != null &&
        trap.triggered !== true &&
        trap.disarmed !== true &&
        trap.visible !== false &&
        trap.pos != null &&
        Number.isInteger(trap.pos.x) &&
        Number.isInteger(trap.pos.y) &&
        trap.pos.x >= 0 &&
        trap.pos.x < width &&
        trap.pos.y >= 0 &&
        trap.pos.y < height
      ) {
        const idx = trap.pos.y * width + trap.pos.x;
        if (idx !== startIdx && idx !== targetIdx) {
          autoWalkBfsHazardStamp[idx] = hazardToken;
        }
      }
    }
  }

  // Mark intermediate visible undefeated encounters as impassable (and for visible chasing
  // encounters whose tile is not the clicked target, also mark their 4 in-bounds orthogonal
  // ambush-ring neighbors except `startIdx`/`targetIdx` so auto-walk and hover previews detour
  // around enemy first-strike ambush rings without leaking unseen fog encounters).
  const encounters = dungeon.encounters;
  if (Array.isArray(encounters)) {
    for (let i = 0; i < encounters.length; i += 1) {
      const enc: EncounterNode | null | undefined = encounters[i];
      if (
        enc != null &&
        enc.resolved !== true &&
        enc.pos != null &&
        Number.isInteger(enc.pos.x) &&
        Number.isInteger(enc.pos.y) &&
        enc.pos.x >= 0 &&
        enc.pos.x < width &&
        enc.pos.y >= 0 &&
        enc.pos.y < height
      ) {
        const idx = enc.pos.y * width + enc.pos.x;
        if (
          idx !== startIdx &&
          idx !== targetIdx &&
          (visible !== null ? visible[idx] === true : !requireVisibleMask)
        ) {
          const graceSteps = getExploreEncounterDisengageGraceSteps(enc);
          if (graceSteps >= 2) {
            if (autoWalkBfsHazardStamp[idx] !== hazardToken) {
              const maxStep = graceSteps - 1;
              if (autoWalkBfsGraceStamp[idx] !== hazardToken) {
                autoWalkBfsGraceStamp[idx] = hazardToken;
                autoWalkBfsGraceMaxStep[idx] = maxStep;
              } else if (maxStep < autoWalkBfsGraceMaxStep[idx]!) {
                autoWalkBfsGraceMaxStep[idx] = maxStep;
              }
            }
          } else {
            autoWalkBfsHazardStamp[idx] = hazardToken;
            if (enc.aiState === 'chasing') {
              for (let dirCode = 0; dirCode < 4; dirCode += 1) {
                const nx = enc.pos.x + EXPLORE_AUTOWALK_DX[dirCode]!;
                const ny = enc.pos.y + EXPLORE_AUTOWALK_DY[dirCode]!;
                if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
                  continue;
                }
                const nIdx = ny * width + nx;
                if (nIdx !== startIdx && nIdx !== targetIdx) {
                  autoWalkBfsHazardStamp[nIdx] = hazardToken;
                }
              }
            }
          }
        }
      }
    }
  }

  // Avoid explored intermediate 4F corrode_tide flooded tiles lazily during BFS expansion
  // (O(visited) instead of O(W*H) pre-scan; destination tile itself remains allowed).
  const activeFloodedMask: readonly boolean[] | null =
    corrodeTide != null &&
    typeof corrodeTide === 'object' &&
    Array.isArray(corrodeTide.floodedMask) &&
    (corrodeTide.period === undefined ||
      (Number.isFinite(corrodeTide.period) && Math.floor(corrodeTide.period) > 1))
      ? corrodeTide.floodedMask
      : null;
  const activeFloodedMaskLen = activeFloodedMask !== null ? activeFloodedMask.length : 0;

  // Standard 4-directional shortest-path BFS using module-level typed arrays
  let qHead = 0;
  let qTail = 0;
  autoWalkBfsVisitedStamp[startIdx] = visitToken;
  autoWalkBfsDist[startIdx] = 0;
  autoWalkBfsParentIdx[startIdx] = -1;
  autoWalkBfsQueue[qTail] = startIdx;
  qTail += 1;

  let found = false;
  while (qHead < qTail) {
    const curIdx = autoWalkBfsQueue[qHead]!;
    qHead += 1;
    const curDist = autoWalkBfsDist[curIdx]!;
    if (curDist >= effectiveMaxSteps) {
      continue;
    }
    const cx = curIdx % width;
    const cy = (curIdx - cx) / width;
    const nextDist = curDist + 1;

    for (let dirCode = 0; dirCode < 4; dirCode += 1) {
      const nx = cx + EXPLORE_AUTOWALK_DX[dirCode]!;
      const ny = cy + EXPLORE_AUTOWALK_DY[dirCode]!;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
        continue;
      }
      const nIdx = ny * width + nx;
      if (autoWalkBfsVisitedStamp[nIdx] === visitToken) {
        continue;
      }
      if (explored[nIdx] !== true || !isWalkableExploreTileKind(tiles[nIdx])) {
        continue;
      }
      if (autoWalkBfsHazardStamp[nIdx] === hazardToken) {
        continue;
      }
      if (
        autoWalkBfsGraceStamp[nIdx] === hazardToken &&
        nextDist > autoWalkBfsGraceMaxStep[nIdx]!
      ) {
        continue;
      }
      if (
        nIdx !== targetIdx &&
        activeFloodedMask !== null &&
        nIdx < activeFloodedMaskLen &&
        activeFloodedMask[nIdx] === true
      ) {
        continue;
      }
      autoWalkBfsVisitedStamp[nIdx] = visitToken;
      autoWalkBfsParentIdx[nIdx] = curIdx;
      autoWalkBfsParentDir[nIdx] = dirCode;
      autoWalkBfsDist[nIdx] = nextDist;
      if (nIdx === targetIdx) {
        found = true;
        break;
      }
      if (nextDist < effectiveMaxSteps) {
        autoWalkBfsQueue[qTail] = nIdx;
        qTail += 1;
      }
    }
    if (found) {
      break;
    }
  }

  if (!found) {
    return 0;
  }

  const pathLen = autoWalkBfsDist[targetIdx]!;
  if (pathLen <= 0 || pathLen > effectiveMaxSteps) {
    return 0;
  }

  let cur = targetIdx;
  for (let i = pathLen - 1; i >= 0; i -= 1) {
    outDirCodes[i] = autoWalkBfsParentDir[cur]!;
    const remX = cur % width;
    if (outStepX != null) {
      outStepX[i] = remX;
    }
    if (outStepY != null) {
      outStepY[i] = (cur - remX) / width;
    }
    cur = autoWalkBfsParentIdx[cur]!;
  }
  return pathLen;
}

export type ExploreHoverTileKind = 'none' | 'safe' | 'interact' | 'hazard';

export interface ExploreHoverDungeonLike extends ExploreClickDungeonLike {
  readonly traps?: readonly TrapNode[] | null;
  readonly encounters?: readonly EncounterNode[] | null;
}

export interface ClassifyExploreHoverTileParams {
  readonly dungeon: ExploreHoverDungeonLike | null | undefined;
  readonly tileX: number;
  readonly tileY: number;
  readonly canAct?: boolean;
  readonly isAutoWalkActive?: boolean;
  readonly pathLen?: number;
  readonly sanctuaryMode?: boolean;
  readonly vaultMode?: boolean;
  readonly altarMode?: boolean;
  readonly eliteTrialMode?: boolean;
  readonly secretRoomMode?: boolean;
  readonly trapMode?: boolean;
  readonly corrodeTide?: ExploreAutoWalkCorrodeTideLike | null;
  readonly floorThemeTurn?: number;
}

interface MutableExploreHoverParams {
  dungeon: ExploreHoverDungeonLike | null;
  tileX: number;
  tileY: number;
  canAct: boolean;
  isAutoWalkActive: boolean;
  pathLen: number | undefined;
  sanctuaryMode: boolean;
  vaultMode: boolean;
  altarMode: boolean;
  eliteTrialMode: boolean;
  secretRoomMode: boolean;
  trapMode: boolean;
  corrodeTide: ExploreAutoWalkCorrodeTideLike | null;
  floorThemeTurn: number | undefined;
}

export const SCRATCH_EXPLORE_HOVER_PARAMS: MutableExploreHoverParams = {
  dungeon: null,
  tileX: -1,
  tileY: -1,
  canAct: false,
  isAutoWalkActive: false,
  pathLen: undefined,
  sanctuaryMode: false,
  vaultMode: false,
  altarMode: false,
  eliteTrialMode: false,
  secretRoomMode: false,
  trapMode: false,
  corrodeTide: null,
  floorThemeTurn: undefined,
};

const SCRATCH_HOVER_CLASSIFY_DIRS = new Uint8Array(MAX_EXPLORE_AUTOWALK_STEPS);

export function hashExploreHoverSteps(
  stepX: Int16Array,
  stepY: Int16Array,
  len: number,
): number {
  let hash = 2166136261;
  for (let i = 0; i < len; i += 1) {
    hash = Math.imul(hash ^ (stepX[i]! & 0xffff), 16777619);
    hash = Math.imul(hash ^ (stepY[i]! & 0xffff), 16777619);
  }
  return hash >>> 0;
}

/**
 * Pure, zero-GC classifier for Explore canvas hover tile reticles (`R73`).
 * Enforces strict FOV honesty: never leaks unseen (`visible[idx] !== true`) encounters,
 * unrevealed secret rooms, or hidden (`visible === false`) traps.
 */
export function classifyExploreHoverTileKind(
  params: ClassifyExploreHoverTileParams | null | undefined,
): ExploreHoverTileKind {
  if (
    params == null ||
    typeof params !== 'object' ||
    params.canAct === false ||
    params.isAutoWalkActive === true
  ) {
    return 'none';
  }
  const dungeon = params.dungeon;
  if (dungeon == null || typeof dungeon !== 'object') {
    return 'none';
  }
  const width = dungeon.width;
  const height = dungeon.height;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    width > MAX_EXPLORE_AUTOWALK_GRID_DIM ||
    height > MAX_EXPLORE_AUTOWALK_GRID_DIM
  ) {
    return 'none';
  }
  const totalCells = width * height;
  if (
    !Number.isSafeInteger(totalCells) ||
    totalCells <= 0 ||
    totalCells > MAX_EXPLORE_AUTOWALK_GRID_CELLS ||
    !Array.isArray(dungeon.tiles) ||
    dungeon.tiles.length < totalCells
  ) {
    return 'none';
  }
  const hasExplored = Array.isArray(dungeon.explored);
  if (dungeon.explored != null && (!hasExplored || dungeon.explored.length < totalCells)) {
    return 'none';
  }
  const playerPos = dungeon.playerPos;
  if (
    playerPos == null ||
    !Number.isInteger(playerPos.x) ||
    !Number.isInteger(playerPos.y) ||
    playerPos.x < 0 ||
    playerPos.x >= width ||
    playerPos.y < 0 ||
    playerPos.y >= height
  ) {
    return 'none';
  }
  const tileX = params.tileX;
  const tileY = params.tileY;
  if (
    !Number.isInteger(tileX) ||
    !Number.isInteger(tileY) ||
    tileX < 0 ||
    tileX >= width ||
    tileY < 0 ||
    tileY >= height
  ) {
    return 'none';
  }

  const sanctuaryEnabled = params.sanctuaryMode !== false;
  const vaultEnabled = params.vaultMode !== false;
  const altarEnabled = params.altarMode !== false;
  const eliteTrialEnabled = params.eliteTrialMode !== false;
  const secretRoomEnabled = params.secretRoomMode !== false;
  const trapEnabled = params.trapMode !== false;

  const px = playerPos.x;
  const py = playerPos.y;
  const dist = Math.abs(tileX - px) + Math.abs(tileY - py);

  // Own tile: mirror resolveExploreClickAction ('descend' | 'interact')
  if (dist === 0) {
    return resolveExploreLandmarkActionAtTile(
      dungeon,
      px,
      py,
      sanctuaryEnabled,
      vaultEnabled,
      altarEnabled,
      eliteTrialEnabled,
      secretRoomEnabled,
    ) !== null
      ? 'interact'
      : 'none';
  }

  const idx = tileY * width + tileX;
  const tile = dungeon.tiles[idx];
  const hasVisible = Array.isArray(dungeon.visible);

  // Adjacent visible unrevealed unclaimed cracked secret wall -> 'interact'
  if (dist === 1 && tile === 'wall') {
    if (
      secretRoomEnabled &&
      hasVisible &&
      dungeon.visible[idx] === true &&
      Array.isArray(dungeon.secretRooms)
    ) {
      for (let i = 0; i < dungeon.secretRooms.length; i += 1) {
        const sr = dungeon.secretRooms[i];
        if (
          sr != null &&
          typeof sr === 'object' &&
          sr.revealed === false &&
          sr.claimed === false &&
          isInBoundsGridPoint(sr.crackedWallPos, width, height) &&
          sr.crackedWallPos.x === tileX &&
          sr.crackedWallPos.y === tileY
        ) {
          return 'interact';
        }
      }
    }
    return 'none';
  }

  // Must be explored and a valid walkable TileKind
  if (!isWalkableExploreTileKind(tile) || !hasExplored || dungeon.explored![idx] !== true) {
    return 'none';
  }

  // Determine step count / reachability for multi-tile destinations
  let effectiveSteps = 1;
  if (dist >= 2) {
    if (params.pathLen !== undefined) {
      if (
        typeof params.pathLen !== 'number' ||
        !Number.isInteger(params.pathLen) ||
        params.pathLen < dist ||
        params.pathLen > MAX_EXPLORE_AUTOWALK_STEPS
      ) {
        return 'none';
      }
      effectiveSteps = params.pathLen;
      if (effectiveSteps === 2 && hasVisible && Array.isArray(dungeon.encounters)) {
        const visibleMask = dungeon.visible!;
        const encounters = dungeon.encounters;
        for (let i = 0; i < encounters.length; i += 1) {
          const enc: EncounterNode | null | undefined = encounters[i];
          if (
            enc != null &&
            enc.resolved !== true &&
            enc.aiState === 'chasing' &&
            enc.pos != null &&
            enc.pos.x === tileX &&
            enc.pos.y === tileY &&
            visibleMask[idx] === true
          ) {
            return 'none';
          }
        }
      }
    } else {
      const computedLen = computeExploreAutoWalkPath(
        dungeon as ExploreAutoWalkDungeonLike,
        tileX,
        tileY,
        SCRATCH_HOVER_CLASSIFY_DIRS,
        null,
        null,
        MAX_EXPLORE_AUTOWALK_STEPS,
        params.corrodeTide,
        true,
        trapEnabled,
      );
      if (computedLen < 2) {
        return 'none';
      }
      if (hasVisible && Array.isArray(dungeon.encounters)) {
        const firstDirCode = SCRATCH_HOVER_CLASSIFY_DIRS[0]!;
        const step0X = px + EXPLORE_AUTOWALK_DX[firstDirCode]!;
        const step0Y = py + EXPLORE_AUTOWALK_DY[firstDirCode]!;
        const visibleMask = dungeon.visible!;
        const encounters = dungeon.encounters;
        for (let i = 0; i < encounters.length; i += 1) {
          const enc: EncounterNode | null | undefined = encounters[i];
          if (
            enc == null ||
            enc.resolved === true ||
            enc.aiState !== 'chasing' ||
            enc.pos == null ||
            !Number.isInteger(enc.pos.x) ||
            !Number.isInteger(enc.pos.y) ||
            enc.pos.x < 0 ||
            enc.pos.x >= width ||
            enc.pos.y < 0 ||
            enc.pos.y >= height
          ) {
            continue;
          }
          if (
            visibleMask[enc.pos.y * width + enc.pos.x] === true &&
            Math.abs(enc.pos.x - step0X) + Math.abs(enc.pos.y - step0Y) <= 1
          ) {
            return 'none';
          }
        }
      }
      effectiveSteps = computedLen;
    }
  }

  // Priority 1: Hazard (visible unresolved encounter, visible chasing ambush ring,
  // explored visible active trap, or surging 4F tide)
  if (hasVisible && Array.isArray(dungeon.encounters)) {
    const visibleMask = dungeon.visible!;
    const encounters = dungeon.encounters;
    for (let i = 0; i < encounters.length; i += 1) {
      const enc: EncounterNode | null | undefined = encounters[i];
      if (
        enc == null ||
        enc.resolved === true ||
        enc.pos == null ||
        !Number.isInteger(enc.pos.x) ||
        !Number.isInteger(enc.pos.y) ||
        enc.pos.x < 0 ||
        enc.pos.x >= width ||
        enc.pos.y < 0 ||
        enc.pos.y >= height
      ) {
        continue;
      }
      const encIdx = enc.pos.y * width + enc.pos.x;
      if (visibleMask[encIdx] !== true) {
        continue;
      }
      const graceSteps = getExploreEncounterDisengageGraceSteps(enc);
      if (enc.pos.x === tileX && enc.pos.y === tileY) {
        if (graceSteps < 2 || effectiveSteps > graceSteps - 1) {
          return 'hazard';
        }
        continue;
      }
      if (
        enc.aiState === 'chasing' &&
        Math.abs(enc.pos.x - tileX) + Math.abs(enc.pos.y - tileY) <= 1
      ) {
        if (graceSteps < 2 || effectiveSteps > graceSteps - 1) {
          return 'hazard';
        }
      }
    }
  }

  if (trapEnabled && Array.isArray(dungeon.traps)) {
    for (let i = 0; i < dungeon.traps.length; i += 1) {
      const trap = dungeon.traps[i];
      if (
        trap != null &&
        trap.triggered !== true &&
        trap.disarmed !== true &&
        trap.visible !== false &&
        trap.pos != null &&
        trap.pos.x === tileX &&
        trap.pos.y === tileY
      ) {
        return 'hazard';
      }
    }
  }

  const corrodeTide = params.corrodeTide;
  if (
    corrodeTide != null &&
    typeof corrodeTide === 'object' &&
    Array.isArray(corrodeTide.floodedMask) &&
    corrodeTide.floodedMask[idx] === true &&
    willCorrodeTideSurgeAfterSteps(corrodeTide, effectiveSteps, params.floorThemeTurn)
  ) {
    return 'hazard';
  }

  // Priority 2: Explored unlocked stairs / active landmark
  if (
    resolveExploreLandmarkActionAtTile(
      dungeon,
      tileX,
      tileY,
      sanctuaryEnabled,
      vaultEnabled,
      altarEnabled,
      eliteTrialEnabled,
      secretRoomEnabled,
    ) !== null
  ) {
    return 'interact';
  }

  // Priority 3: Reachable safe floor/corridor tile
  return 'safe';
}

const MAX_STAGE_DUNGEON_CELLS = 16384;
const MAX_STAGE_SECRET_ROOMS = 64;
const MAX_STAGE_THEME_ITEMS = 64;

function isStillArray(value: unknown): boolean {
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
}

function safeBoundedSceneArrayLen(arr: unknown, cap: number): number {
  try {
    if (!Array.isArray(arr)) return 0;
    const rawLen = arr.length;
    if (typeof rawLen !== 'number' || !Number.isFinite(rawLen) || rawLen <= 0) {
      return 0;
    }
    return rawLen > cap ? cap : Math.floor(rawLen);
  } catch {
    return 0;
  }
}

function resolvePatrolLanternRenderItems(
  rawLanterns: readonly PatrolLanternNode[] | undefined,
): readonly PatrolLanternRenderItem[] | undefined {
  const scanLen = safeBoundedSceneArrayLen(rawLanterns, MAX_STAGE_THEME_ITEMS);
  if (scanLen === 0) {
    return undefined;
  }
  const src = rawLanterns as readonly PatrolLanternNode[];
  const items: PatrolLanternRenderItem[] = [];
  for (let i = 0; i < scanLen; i += 1) {
    let hasOwn: boolean;
    try {
      hasOwn = Object.prototype.hasOwnProperty.call(src, i);
    } catch {
      return undefined;
    }
    if (!hasOwn) continue;
    let lantern: unknown;
    try {
      lantern = src[i];
    } catch {
      continue;
    }
    if (!isSafeNonArrayObject(lantern)) {
      continue;
    }
    const route = readSafeSceneProp(lantern, 'route');
    const routeIndex = readSafeSceneProp(lantern, 'routeIndex');
    let len: unknown = 0;
    try {
      if (!Array.isArray(route)) continue;
      len = route.length;
    } catch {
      continue;
    }
    if (
      typeof len !== 'number' ||
      !Number.isInteger(len) ||
      len <= 0 ||
      typeof routeIndex !== 'number' ||
      !Number.isFinite(routeIndex)
    ) {
      continue;
    }
    const floored = Math.floor(routeIndex);
    const idx = ((floored % len) + len) % len;
    let pt: unknown;
    try {
      pt = route[idx];
    } catch {
      continue;
    }
    if (!isSafeNonArrayObject(pt)) {
      continue;
    }
    const ptX = readSafeSceneProp(pt, 'x');
    const ptY = readSafeSceneProp(pt, 'y');
    if (
      typeof ptX !== 'number' ||
      typeof ptY !== 'number' ||
      !Number.isFinite(ptX) ||
      !Number.isFinite(ptY)
    ) {
      continue;
    }
    const lightRadius = readSafeSceneProp(lantern, 'lightRadius');
    const hasValidRadius =
      typeof lightRadius === 'number' &&
      Number.isFinite(lightRadius) &&
      lightRadius > 0;
    items.push(
      hasValidRadius ? { x: ptX, y: ptY, lightRadius } : { x: ptX, y: ptY },
    );
  }
  if (!isStillArray(src)) {
    return undefined;
  }
  return items.length > 0 ? items : undefined;
}

function resolveSteleBrazierRenderItems(
  rawBraziers: FloorThemeRuntimeState['steleBraziers'],
  fallbackViewBraziers: DungeonView['steleBraziers'],
  hasFloorTheme: boolean,
): readonly SteleBrazierRenderItem[] | undefined {
  if (hasFloorTheme) {
    const scanLen = safeBoundedSceneArrayLen(rawBraziers, MAX_STAGE_THEME_ITEMS);
    if (scanLen === 0) {
      return undefined;
    }
    const src = rawBraziers as readonly unknown[];
    const items: SteleBrazierRenderItem[] = [];
    for (let i = 0; i < scanLen; i += 1) {
      let hasOwn: boolean;
      try {
        hasOwn = Object.prototype.hasOwnProperty.call(src, i);
      } catch {
        return undefined;
      }
      if (!hasOwn) continue;
      let brazier: unknown;
      try {
        brazier = src[i];
      } catch {
        continue;
      }
      if (!isSafeNonArrayObject(brazier)) {
        continue;
      }
      const pos = readSafeSceneProp(brazier, 'pos');
      const bState = readSafeSceneProp(brazier, 'state');
      if (
        !isSafeNonArrayObject(pos) ||
        (bState !== 'unlit' && bState !== 'lit' && bState !== 'spent')
      ) {
        continue;
      }
      const posX = readSafeSceneProp(pos, 'x');
      const posY = readSafeSceneProp(pos, 'y');
      if (
        typeof posX !== 'number' ||
        typeof posY !== 'number' ||
        !Number.isInteger(posX) ||
        !Number.isInteger(posY)
      ) {
        continue;
      }
      const rawTurns = readSafeSceneProp(brazier, 'turnsRemaining');
      const turnsRemaining =
        typeof rawTurns === 'number' && Number.isFinite(rawTurns)
          ? Math.max(0, Math.floor(rawTurns))
          : 0;
      const rawRadius = readSafeSceneProp(brazier, 'lightRadius');
      const hasValidRadius =
        typeof rawRadius === 'number' &&
        Number.isFinite(rawRadius) &&
        rawRadius > 0;
      items.push({
        x: posX,
        y: posY,
        state: bState,
        turnsRemaining: bState === 'lit' ? turnsRemaining : 0,
        ...(hasValidRadius ? { lightRadius: rawRadius } : {}),
      });
    }
    if (!isStillArray(src)) {
      return undefined;
    }
    return items.length > 0 ? items : undefined;
  }

  const scanLen = safeBoundedSceneArrayLen(fallbackViewBraziers, MAX_STAGE_THEME_ITEMS);
  if (scanLen === 0) {
    return undefined;
  }
  const src = fallbackViewBraziers as readonly unknown[];
  const items: SteleBrazierRenderItem[] = [];
  for (let i = 0; i < scanLen; i += 1) {
    let hasOwn: boolean;
    try {
      hasOwn = Object.prototype.hasOwnProperty.call(src, i);
    } catch {
      return undefined;
    }
    if (!hasOwn) continue;
    let item: unknown;
    try {
      item = src[i];
    } catch {
      continue;
    }
    if (!isSafeNonArrayObject(item)) {
      continue;
    }
    const itemX = readSafeSceneProp(item, 'x');
    const itemY = readSafeSceneProp(item, 'y');
    const itemState = readSafeSceneProp(item, 'state');
    if (
      typeof itemX !== 'number' ||
      typeof itemY !== 'number' ||
      !Number.isInteger(itemX) ||
      !Number.isInteger(itemY) ||
      (itemState !== 'unlit' && itemState !== 'lit' && itemState !== 'spent')
    ) {
      continue;
    }
    const rawTurns = readSafeSceneProp(item, 'turnsRemaining');
    const turnsRemaining =
      typeof rawTurns === 'number' && Number.isFinite(rawTurns)
        ? Math.max(0, Math.floor(rawTurns))
        : 0;
    const rawRadius = readSafeSceneProp(item, 'lightRadius');
    const hasValidRadius =
      typeof rawRadius === 'number' &&
      Number.isFinite(rawRadius) &&
      rawRadius > 0;
    items.push({
      x: itemX,
      y: itemY,
      state: itemState,
      turnsRemaining: itemState === 'lit' ? turnsRemaining : 0,
      ...(hasValidRadius ? { lightRadius: rawRadius } : {}),
    });
  }
  if (!isStillArray(src)) {
    return undefined;
  }
  return items.length > 0 ? items : undefined;
}

const COURTYARD_HEARTH_SCENE_SCAN_LIMIT = 16;
const COURTYARD_HEARTH_SCENE_DEFAULT_KINDLED_RADIUS = 5;
const COURTYARD_HEARTH_SCENE_DEFAULT_EMBER_RADIUS = 2;
const SCENE_PROP_READ_FAILED = Symbol('scene_prop_read_failed');

function readSafeSceneProp(obj: object, key: string): unknown {
  try {
    return (obj as Record<string, unknown>)[key];
  } catch {
    return SCENE_PROP_READ_FAILED;
  }
}

function isSafeNonArrayObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  try {
    return !Array.isArray(value);
  } catch {
    return false;
  }
}

function resolveCourtyardHearthRenderItems(
  rawFloorHearths: unknown,
  fallbackViewHearths: unknown,
  hasFloorTheme: boolean,
  floor: unknown,
  gridWidth: number,
  gridHeight: number,
): readonly CourtyardHearthRenderItem[] | undefined {
  const source = hasFloorTheme ? rawFloorHearths : fallbackViewHearths;
  if (source === undefined || source === null || source === SCENE_PROP_READ_FAILED) {
    return undefined;
  }
  if (floor !== 1) {
    return undefined;
  }
  let isArr = false;
  try {
    isArr = Array.isArray(source);
  } catch {
    return undefined;
  }
  if (!isArr) {
    return undefined;
  }
  let rawLen: unknown;
  try {
    rawLen = (source as readonly unknown[]).length;
  } catch {
    return undefined;
  }
  if (typeof rawLen !== 'number' || !Number.isInteger(rawLen) || rawLen <= 0) {
    return undefined;
  }
  const hasValidDims =
    Number.isInteger(gridWidth) && Number.isInteger(gridHeight) && gridWidth > 0 && gridHeight > 0;
  if (!hasValidDims) {
    return undefined;
  }
  const scanLimit =
    rawLen < COURTYARD_HEARTH_SCENE_SCAN_LIMIT ? rawLen : COURTYARD_HEARTH_SCENE_SCAN_LIMIT;
  let items: CourtyardHearthRenderItem[] | undefined;

  for (let i = 0; i < scanLimit; i += 1) {
    let hasOwn: boolean;
    try {
      hasOwn = Object.prototype.hasOwnProperty.call(source, i);
    } catch {
      return undefined;
    }
    if (!hasOwn) continue;
    let entry: unknown;
    try {
      entry = (source as readonly unknown[])[i];
    } catch {
      continue;
    }
    if (!isSafeNonArrayObject(entry)) {
      continue;
    }
    let rawX: unknown;
    let rawY: unknown;
    if (hasFloorTheme) {
      const rawPos = readSafeSceneProp(entry, 'pos');
      if (!isSafeNonArrayObject(rawPos)) {
        continue;
      }
      rawX = readSafeSceneProp(rawPos, 'x');
      rawY = readSafeSceneProp(rawPos, 'y');
    } else {
      rawX = readSafeSceneProp(entry, 'x');
      rawY = readSafeSceneProp(entry, 'y');
    }
    if (
      typeof rawX !== 'number' ||
      typeof rawY !== 'number' ||
      !Number.isInteger(rawX) ||
      !Number.isInteger(rawY) ||
      rawX < 0 ||
      rawX >= gridWidth ||
      rawY < 0 ||
      rawY >= gridHeight
    ) {
      continue;
    }
    const rawState = readSafeSceneProp(entry, 'state');
    if (rawState !== 'dim' && rawState !== 'kindled' && rawState !== 'embers') {
      continue;
    }
    const rawTurns = readSafeSceneProp(entry, 'turnsRemaining');
    if (rawTurns === SCENE_PROP_READ_FAILED) {
      continue;
    }
    const rawKindledRadius = readSafeSceneProp(entry, 'kindledRadius');
    if (rawKindledRadius === SCENE_PROP_READ_FAILED) {
      continue;
    }
    const rawEmberRadius = readSafeSceneProp(entry, 'emberRadius');
    if (rawEmberRadius === SCENE_PROP_READ_FAILED) {
      continue;
    }

    let effectiveState: CourtyardHearthRenderState = rawState;
    let effectiveTurns = 0;
    if (rawState === 'kindled') {
      const flooredTurns =
        typeof rawTurns === 'number' && Number.isFinite(rawTurns) ? Math.floor(rawTurns) : 0;
      if (flooredTurns > 0 && Number.isSafeInteger(flooredTurns)) {
        effectiveTurns = flooredTurns;
      } else {
        effectiveState = 'embers';
        effectiveTurns = 0;
      }
    }
    const kindledRadius =
      typeof rawKindledRadius === 'number' &&
      Number.isFinite(rawKindledRadius) &&
      rawKindledRadius > 0
        ? Math.max(1, Math.min(8, rawKindledRadius))
        : COURTYARD_HEARTH_SCENE_DEFAULT_KINDLED_RADIUS;
    const emberRadius =
      typeof rawEmberRadius === 'number' && Number.isFinite(rawEmberRadius) && rawEmberRadius > 0
        ? Math.max(1, Math.min(4, rawEmberRadius))
        : COURTYARD_HEARTH_SCENE_DEFAULT_EMBER_RADIUS;

    if (items === undefined) {
      items = [];
    }
    items.push({
      x: rawX + 0,
      y: rawY + 0,
      state: effectiveState,
      turnsRemaining: effectiveTurns,
      kindledRadius,
      emberRadius,
    });
  }
  if (!isStillArray(source)) {
    return undefined;
  }
  return items;
}

function resolveCorrodeTideRenderState(
  rawTide: FloorThemeRuntimeState['corrodeTide'],
  width: number,
  height: number,
): CorrodeTideRenderState | undefined {
  if (!isSafeNonArrayObject(rawTide)) {
    return undefined;
  }
  const phase = readSafeSceneProp(rawTide, 'phase');
  if (phase !== 'calm' && phase !== 'warning' && phase !== 'surge') {
    return undefined;
  }
  const mask = readSafeSceneProp(rawTide, 'floodedMask');
  const expectedCells =
    Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0
      ? width * height
      : 0;
  try {
    if (!Array.isArray(mask) || (expectedCells > 0 && mask.length < expectedCells)) {
      return undefined;
    }
  } catch {
    return undefined;
  }
  return {
    phase,
    floodedMask: mask,
  };
}

export function isInBoundsGridPoint(pos: unknown, width: number, height: number): pos is Point {
  if (!isSafeNonArrayObject(pos)) {
    return false;
  }
  const x = readSafeSceneProp(pos, 'x');
  const y = readSafeSceneProp(pos, 'y');
  return (
    typeof x === 'number' &&
    typeof y === 'number' &&
    Number.isInteger(x) &&
    Number.isInteger(y) &&
    x >= 0 &&
    x < width &&
    y >= 0 &&
    y < height
  );
}

export function buildStageDungeonView(
  dungeon: DungeonView,
  floorTheme?: FloorThemeRuntimeState,
  secretRooms?: readonly SecretRoomNode[],
): DungeonRenderView {
  if (!isSafeNonArrayObject(dungeon)) {
    return {
      width: 0,
      height: 0,
      playerX: 0,
      playerY: 0,
      cells: [],
    };
  }
  const rawWidth = readSafeSceneProp(dungeon, 'width');
  const rawHeight = readSafeSceneProp(dungeon, 'height');
  const rawPlayerX = readSafeSceneProp(dungeon, 'playerX');
  const rawPlayerY = readSafeSceneProp(dungeon, 'playerY');
  const gridWidth = rawWidth === SCENE_PROP_READ_FAILED ? 0 : (rawWidth as number);
  const gridHeight = rawHeight === SCENE_PROP_READ_FAILED ? 0 : (rawHeight as number);
  const playerX = rawPlayerX === SCENE_PROP_READ_FAILED ? 0 : (rawPlayerX as number);
  const playerY = rawPlayerY === SCENE_PROP_READ_FAILED ? 0 : (rawPlayerY as number);

  let secretOverrides: Map<number, 'wall' | 'floor'> | null = null;
  let claimedSecretClear: Set<number> | null = null;
  const secretScanLen = safeBoundedSceneArrayLen(secretRooms, MAX_STAGE_SECRET_ROOMS);
  if (
    secretScanLen > 0 &&
    Number.isInteger(gridWidth) &&
    Number.isInteger(gridHeight) &&
    gridWidth > 0 &&
    gridHeight > 0
  ) {
    const srcSecrets = secretRooms as readonly SecretRoomNode[];
    for (let i = 0; i < secretScanLen; i += 1) {
      let hasOwn: boolean;
      try {
        hasOwn = Object.prototype.hasOwnProperty.call(srcSecrets, i);
      } catch {
        secretOverrides = null;
        claimedSecretClear = null;
        break;
      }
      if (!hasOwn) continue;
      let sr: unknown;
      try {
        sr = srcSecrets[i];
      } catch {
        continue;
      }
      if (!isSafeNonArrayObject(sr)) {
        continue;
      }
      const revealed = readSafeSceneProp(sr, 'revealed');
      const claimed = readSafeSceneProp(sr, 'claimed');
      if (typeof revealed !== 'boolean' || typeof claimed !== 'boolean') {
        continue;
      }
      if (!revealed && !claimed) {
        const crackedPos = readSafeSceneProp(sr, 'crackedWallPos');
        if (isSafeNonArrayObject(crackedPos)) {
          const px = readSafeSceneProp(crackedPos, 'x');
          const py = readSafeSceneProp(crackedPos, 'y');
          if (
            typeof px === 'number' &&
            typeof py === 'number' &&
            Number.isInteger(px) &&
            Number.isInteger(py) &&
            px >= 0 &&
            px < gridWidth &&
            py >= 0 &&
            py < gridHeight
          ) {
            if (secretOverrides === null) {
              secretOverrides = new Map();
            }
            secretOverrides.set(py * gridWidth + px, 'wall');
          }
        }
      } else if (revealed && !claimed) {
        const roomPos = readSafeSceneProp(sr, 'pos');
        if (isSafeNonArrayObject(roomPos)) {
          const px = readSafeSceneProp(roomPos, 'x');
          const py = readSafeSceneProp(roomPos, 'y');
          if (
            typeof px === 'number' &&
            typeof py === 'number' &&
            Number.isInteger(px) &&
            Number.isInteger(py) &&
            px >= 0 &&
            px < gridWidth &&
            py >= 0 &&
            py < gridHeight
          ) {
            if (secretOverrides === null) {
              secretOverrides = new Map();
            }
            secretOverrides.set(py * gridWidth + px, 'floor');
          }
        }
      } else if (claimed) {
        const roomPos = readSafeSceneProp(sr, 'pos');
        if (isSafeNonArrayObject(roomPos)) {
          const px = readSafeSceneProp(roomPos, 'x');
          const py = readSafeSceneProp(roomPos, 'y');
          if (
            typeof px === 'number' &&
            typeof py === 'number' &&
            Number.isInteger(px) &&
            Number.isInteger(py) &&
            px >= 0 &&
            px < gridWidth &&
            py >= 0 &&
            py < gridHeight
          ) {
            if (claimedSecretClear === null) {
              claimedSecretClear = new Set();
            }
            claimedSecretClear.add(py * gridWidth + px);
          }
        }
      }
    }
    if (!isStillArray(srcSecrets)) {
      secretOverrides = null;
      claimedSecretClear = null;
    }
  }

  const rawCellsProp = readSafeSceneProp(dungeon, 'cells');
  const cellScanLen = safeBoundedSceneArrayLen(rawCellsProp, MAX_STAGE_DUNGEON_CELLS);
  const cells: DungeonRenderCell[] = [];
  if (cellScanLen > 0) {
    type StageSourceCell = DungeonView['cells'][number];
    const rawCells = rawCellsProp as readonly StageSourceCell[];
    for (let i = 0; i < cellScanLen; i += 1) {
      let hasOwn: boolean;
      try {
        hasOwn = Object.prototype.hasOwnProperty.call(rawCells, i);
      } catch {
        cells.length = 0;
        break;
      }
      if (!hasOwn) continue;
      let cell: unknown;
      try {
        cell = rawCells[i];
      } catch {
        continue;
      }
      if (!isSafeNonArrayObject(cell)) {
        continue;
      }
      let cellX: number;
      let cellY: number;
      let cellWalkable: boolean;
      let cellFog: StageSourceCell['fog'];
      let cellMarker: StageSourceCell['marker'];
      let cellHasLantern: boolean;
      let cellIsCorridor: unknown;
      try {
        const rec = cell as unknown as StageSourceCell;
        cellX = rec.x;
        cellY = rec.y;
        cellWalkable = rec.walkable;
        cellFog = rec.fog;
        cellMarker = rec.marker;
        cellHasLantern = rec.hasLantern;
        cellIsCorridor = rec.isCorridor;
      } catch {
        continue;
      }
      const baseMarker =
        cellMarker === 'encounter' ||
        cellMarker === 'boss' ||
        cellMarker === 'vault' ||
        cellMarker === 'trap'
          ? 'none'
          : cellMarker;
      let marker = baseMarker;
      if (cellFog === 'hidden') {
        if (marker === 'secret') {
          marker = 'none';
        }
      } else if (
        (secretOverrides !== null || claimedSecretClear !== null) &&
        Number.isInteger(cellX) &&
        Number.isInteger(cellY) &&
        cellX >= 0 &&
        cellX < gridWidth &&
        cellY >= 0 &&
        cellY < gridHeight
      ) {
        const idx = cellY * gridWidth + cellX;
        const expectedTerrain = secretOverrides?.get(idx);
        if (expectedTerrain === 'wall') {
          if (!cellWalkable && marker === 'none') {
            marker = 'secret';
          }
        } else if (expectedTerrain === 'floor') {
          if (cellWalkable && marker === 'none') {
            marker = 'secret';
          }
        } else if (claimedSecretClear?.has(idx) === true && marker === 'secret') {
          marker = 'none';
        }
      }
      cells.push({
        x: cellX,
        y: cellY,
        walkable: cellWalkable,
        fog: cellFog,
        marker,
        hasLantern: cellHasLantern,
        ...(typeof cellIsCorridor === 'boolean' ? { isCorridor: cellIsCorridor } : {}),
        ...((cellFog === 'visible' || cellFog === 'explored') &&
        (cellMarker === 'vault' || cellMarker === 'boss')
          ? { framingMarker: cellMarker }
          : {}),
      });
    }
    if (!isStillArray(rawCells)) {
      cells.length = 0;
    }
  }

  const hasFloorTheme = floorTheme !== undefined;
  const floorThemeObj = isSafeNonArrayObject(floorTheme) ? floorTheme : null;
  const floorThemeRuleId =
    floorThemeObj !== null ? readSafeSceneProp(floorThemeObj, 'ruleId') : undefined;
  const rawPatrolLanterns =
    floorThemeObj !== null ? readSafeSceneProp(floorThemeObj, 'patrolLanterns') : undefined;
  const patrolLanterns = resolvePatrolLanternRenderItems(
    rawPatrolLanterns === SCENE_PROP_READ_FAILED
      ? undefined
      : (rawPatrolLanterns as FloorThemeRuntimeState['patrolLanterns']),
  );
  const rawSteleBraziers =
    floorThemeObj !== null && floorThemeRuleId === 'stele_mist'
      ? readSafeSceneProp(floorThemeObj, 'steleBraziers')
      : undefined;
  const rawDungeonSteleBraziers = readSafeSceneProp(dungeon, 'steleBraziers');
  const steleBraziers = resolveSteleBrazierRenderItems(
    rawSteleBraziers === SCENE_PROP_READ_FAILED
      ? undefined
      : (rawSteleBraziers as FloorThemeRuntimeState['steleBraziers']),
    rawDungeonSteleBraziers === SCENE_PROP_READ_FAILED
      ? undefined
      : (rawDungeonSteleBraziers as DungeonView['steleBraziers']),
    hasFloorTheme,
  );
  const rawDungeonFloor = readSafeSceneProp(dungeon, 'floor');
  const safeDungeonFloor =
    typeof rawDungeonFloor === 'number' && Number.isFinite(rawDungeonFloor)
      ? rawDungeonFloor
      : undefined;
  const rawCourtyardHearths =
    floorThemeObj !== null && floorThemeRuleId === 'standard_lantern'
      ? readSafeSceneProp(floorThemeObj, 'courtyardHearths')
      : undefined;
  const fallbackDungeonTheme = !hasFloorTheme ? readSafeSceneProp(dungeon, 'floorTheme') : undefined;
  const fallbackThemeAllowsHearths =
    fallbackDungeonTheme === undefined ||
    (isSafeNonArrayObject(fallbackDungeonTheme) &&
      readSafeSceneProp(fallbackDungeonTheme, 'ruleId') === 'standard_lantern');
  const fallbackViewHearths =
    !hasFloorTheme && fallbackThemeAllowsHearths
      ? readSafeSceneProp(dungeon, 'courtyardHearths')
      : undefined;
  const courtyardHearths = resolveCourtyardHearthRenderItems(
    rawCourtyardHearths === SCENE_PROP_READ_FAILED ? undefined : rawCourtyardHearths,
    fallbackViewHearths === SCENE_PROP_READ_FAILED ? undefined : fallbackViewHearths,
    hasFloorTheme,
    safeDungeonFloor,
    gridWidth,
    gridHeight,
  );
  const rawCorrodeTide =
    floorThemeObj !== null ? readSafeSceneProp(floorThemeObj, 'corrodeTide') : undefined;
  const corrodeTide = resolveCorrodeTideRenderState(
    rawCorrodeTide === SCENE_PROP_READ_FAILED
      ? undefined
      : (rawCorrodeTide as FloorThemeRuntimeState['corrodeTide']),
    gridWidth,
    gridHeight,
  );

  return {
    ...(safeDungeonFloor !== undefined ? { floor: safeDungeonFloor } : {}),
    width: gridWidth,
    height: gridHeight,
    playerX,
    playerY,
    cells,
    ...(patrolLanterns !== undefined ? { patrolLanterns } : {}),
    ...(steleBraziers !== undefined ? { steleBraziers } : {}),
    ...(courtyardHearths !== undefined ? { courtyardHearths } : {}),
    ...(corrodeTide !== undefined ? { corrodeTide } : {}),
  };
}

export function safeInt(value: number, min = 0): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.max(min, Math.round(value));
}

export interface BattleArriveBannerLayout {
  readonly boxLeft: number;
  readonly boxWidth: number;
  readonly directorWidth: number;
  readonly scale: number;
  readonly centerX: number;
  readonly centerY: number;
  readonly translateX: number;
  readonly translateY: number;
}

function buildBattleArriveBannerLayout(
  viewportWidth: number,
  viewportHeight: number,
): BattleArriveBannerLayout {
  const safeW =
    Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : VIEWPORT.width;
  const safeH =
    Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : VIEWPORT.height;
  const plate = BATTLE_FIXED_ANCHORS.foePrimaryPlate;
  const rail = BATTLE_FIXED_ANCHORS.turnOrderRail;
  const plateLeft = plate.cx - plate.width * 0.5;
  // Position Round-1 / Boss-Entry arrive banner in the open upper-left sky clear of all 5 zones:
  // 1) Top whisper bar (Y <= 84) & turnOrderRail (Y = 68±19 -> bottom 87, floor > 96)
  // 2) [2] back-ally sprite top (allyBack.y=222, visual hull top ~185 / head Y>=190)
  // 3) allyFront Round-1 on_enter floater column (X = 385..465, Y = 100..210)
  // 4) foePrimaryPlate (X = 646..914, Y = 104..194)
  // 5) Viewport safePadding (16px)
  const allyFrontFloaterLeft = BATTLE_STAGE_SLOTS.allyFront.x - 45;
  const rightLimit = Math.min(
    safeW - VIEWPORT.safePadding,
    plateLeft - 10,
    allyFrontFloaterLeft - 7,
  );
  const leftLimit = VIEWPORT.safePadding + 2;
  const boxWidth = Math.max(220, rightLimit - leftLimit);
  const boxLeft = Math.max(VIEWPORT.safePadding, rightLimit - boxWidth);
  const centerX = boxLeft + boxWidth * 0.5;

  const scale = BATTLE_ARRIVE_BANNER_SCALE;
  const directorWidth = boxWidth / scale;
  const peakHalfH =
    BATTLE_ARRIVE_BANNER_HALF_HEIGHT * BATTLE_ARRIVE_BANNER_PEAK_SCALE * scale;
  const topFloor = Math.max(rail.y + 28, 96);
  const backAllyVisualTop = BATTLE_STAGE_SLOTS.allyBack.y - BATTLE_BACK_SPRITE_SIZE * 0.44;
  const bottomCeiling = Math.min(
    backAllyVisualTop,
    186,
    BATTLE_STAGE_SLOTS.allyFront.y - SPRITE_SIZES.portrait * 0.5 - 8,
  );
  const minCenterY = Math.ceil(topFloor + peakHalfH);
  const maxCenterY = Math.min(
    Math.floor(bottomCeiling - peakHalfH),
    safeH - VIEWPORT.safePadding - BATTLE_ARRIVE_BANNER_HALF_HEIGHT,
  );
  const centerY =
    minCenterY <= maxCenterY
      ? minCenterY
      : clamp(
          Math.round((topFloor + bottomCeiling) * 0.5),
          VIEWPORT.safePadding + BATTLE_ARRIVE_BANNER_HALF_HEIGHT,
          Math.max(
            VIEWPORT.safePadding + BATTLE_ARRIVE_BANNER_HALF_HEIGHT,
            safeH - VIEWPORT.safePadding - BATTLE_ARRIVE_BANNER_HALF_HEIGHT,
          ),
        );
  const rawDirectorCy = clamp(
    safeH * 0.42,
    VIEWPORT.safePadding + BATTLE_ARRIVE_BANNER_HALF_HEIGHT,
    Math.max(
      VIEWPORT.safePadding + BATTLE_ARRIVE_BANNER_HALF_HEIGHT,
      safeH - VIEWPORT.safePadding - BATTLE_ARRIVE_BANNER_HALF_HEIGHT,
    ),
  );
  return {
    boxLeft,
    boxWidth,
    directorWidth,
    scale,
    centerX,
    centerY,
    translateX: boxLeft,
    translateY: centerY - rawDirectorCy * scale,
  };
}

const DEFAULT_BATTLE_ARRIVE_BANNER_LAYOUT: BattleArriveBannerLayout = Object.freeze(
  buildBattleArriveBannerLayout(VIEWPORT.width, VIEWPORT.height),
);

export function computeBattleArriveBannerLayout(
  viewportWidth: number,
  viewportHeight: number,
): BattleArriveBannerLayout {
  if (viewportWidth === VIEWPORT.width && viewportHeight === VIEWPORT.height) {
    return DEFAULT_BATTLE_ARRIVE_BANNER_LAYOUT;
  }
  return buildBattleArriveBannerLayout(viewportWidth, viewportHeight);
}

function buildBossArriveBannerLayout(
  viewportWidth: number,
  viewportHeight: number,
): BattleArriveBannerLayout {
  const safeW =
    Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : VIEWPORT.width;
  const safeH =
    Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : VIEWPORT.height;
  const safePad = VIEWPORT.safePadding;
  const bossHud = resolveBossHudLayout(safeW);
  const bossHudBottom = bossHud.y + bossHud.totalHeightWithCharge;
  const warningStripH = 42;
  const warningTop =
    safeH <= 650
      ? clamp(
          Math.min(Math.round(safeH * 0.42) + 73, safeH - 256 - warningStripH),
          safePad,
          Math.max(safePad, safeH - 256 - warningStripH),
        )
      : clamp(
          Math.round(safeH * 0.42) + 52,
          safePad,
          Math.max(safePad, safeH - 324 - warningStripH),
        );

  const scale = BATTLE_BOSS_ARRIVE_BANNER_SCALE;
  const settledHalfH = BATTLE_ARRIVE_BANNER_HALF_HEIGHT * scale;
  const peakHalfH =
    BATTLE_ARRIVE_BANNER_HALF_HEIGHT * BATTLE_ARRIVE_BANNER_PEAK_SCALE * scale;
  // Centered compact boss tablet strictly below drawBossHudBar (+charge strip) and lifted above
  // front-row sprite midline & drawBossEntranceWarning across both 1280x720 and 1024x640.
  const minCenterY = Math.ceil(bossHudBottom + 41 + settledHalfH);
  const maxCenterY = Math.min(
    Math.floor(warningTop - peakHalfH - 4),
    safeH - safePad - settledHalfH,
  );
  const centerY =
    minCenterY <= maxCenterY
      ? minCenterY
      : clamp(
          Math.round((bossHudBottom + warningTop) * 0.5),
          safePad + settledHalfH,
          Math.max(safePad + settledHalfH, safeH - safePad - settledHalfH),
        );

  const centerX = safeW * 0.5;
  // Compact box trims lateral flanking bars & width so allyFront, allyBack, foeBack stay 100% clear
  // and foeFront's boss silhouette stays cleanly readable even during pre-unlock arrive hold.
  const maxAvailBoxW = Math.max(160, safeW - safePad * 2);
  const boxWidth = Math.min(maxAvailBoxW, 296 * scale);
  const directorWidth = boxWidth / scale;
  const boxLeft = centerX - boxWidth * 0.5;

  const rawDirectorCy = clamp(
    safeH * 0.42,
    safePad + BATTLE_ARRIVE_BANNER_HALF_HEIGHT,
    Math.max(
      safePad + BATTLE_ARRIVE_BANNER_HALF_HEIGHT,
      safeH - safePad - BATTLE_ARRIVE_BANNER_HALF_HEIGHT,
    ),
  );

  return {
    boxLeft,
    boxWidth,
    directorWidth,
    scale,
    centerX,
    centerY,
    translateX: boxLeft,
    translateY: centerY - rawDirectorCy * scale,
  };
}

const DEFAULT_BOSS_ARRIVE_BANNER_LAYOUT: BattleArriveBannerLayout = Object.freeze(
  buildBossArriveBannerLayout(VIEWPORT.width, VIEWPORT.height),
);

export function computeBossArriveBannerLayout(
  viewportWidth: number,
  viewportHeight: number,
): BattleArriveBannerLayout {
  if (viewportWidth === VIEWPORT.width && viewportHeight === VIEWPORT.height) {
    return DEFAULT_BOSS_ARRIVE_BANNER_LAYOUT;
  }
  return buildBossArriveBannerLayout(viewportWidth, viewportHeight);
}

const BOSS_ARRIVE_WIPE_END_MS = 880;
const BOSS_ARRIVE_OVERLAY_FADE_START_MS = 200; // elapsed = 1080ms (preserves 0.89s & 1.08s arrive holds at 1.0)
const BOSS_ARRIVE_OVERLAY_FADE_END_MS = 320; // elapsed = 1200ms (0.0 at Turn-1 inputLocked===false unlock)

export function computeBossArriveOverlayAlphaScale(
  entSnap: BattleEntranceSnapshot | null | undefined,
): number {
  if (entSnap == null || !entSnap.active || entSnap.phase !== 'arrive') {
    return 1;
  }
  // Once Turn-1 interactive input unlocks (`inputLocked === false`, e.g. boss @ 1200ms
  // or reduced @ 340ms), keep boss entrance overlays completely clear so the boss silhouette
  // has 0% occlusion at the first interactive frame. Strict `=== false` preserves partial
  // synthetic test snapshots that omit `inputLocked`.
  if (entSnap.inputLocked === false) {
    return 0;
  }
  if (
    entSnap.mode === 'boss' &&
    typeof entSnap.elapsedMs === 'number' &&
    Number.isFinite(entSnap.elapsedMs)
  ) {
    const arriveElapsed = entSnap.elapsedMs - BOSS_ARRIVE_WIPE_END_MS;
    if (arriveElapsed <= BOSS_ARRIVE_OVERLAY_FADE_START_MS) {
      return 1;
    }
    if (arriveElapsed >= BOSS_ARRIVE_OVERLAY_FADE_END_MS) {
      return 0;
    }
    const t =
      (arriveElapsed - BOSS_ARRIVE_OVERLAY_FADE_START_MS) /
      (BOSS_ARRIVE_OVERLAY_FADE_END_MS - BOSS_ARRIVE_OVERLAY_FADE_START_MS);
    const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) * (-2 * t + 2) * 0.5;
    return clamp(1 - eased, 0, 1);
  }
  return 1;
}

export function projectFallbackBattleRewardOffer(state: RunState | null): ShrineOfferView | null {
  if (state === null || state.phase !== 'explore' || state.battleRewardMode !== true) {
    return null;
  }
  const offer = state.pendingBattleReward;
  if (offer === undefined || offer === null || !Array.isArray(offer.relicIds)) {
    return null;
  }
  const encounterId = typeof offer.encounterId === 'string' ? offer.encounterId.trim() : '';
  if (encounterId.length === 0) {
    return null;
  }
  const options: RelicView[] = [];
  const seen = new Set<string>();
  for (const rawId of offer.relicIds) {
    if (typeof rawId !== 'string') {
      continue;
    }
    const id = rawId.trim();
    if (id.length === 0 || seen.has(id)) {
      continue;
    }
    seen.add(id);
    const def = RELIC_DEF_BY_ID.get(id);
    options.push({
      id,
      name: def?.name ?? id,
      category: def?.category ?? 'combat',
      upside: def?.upsideSummary ?? '遗物增益生效中',
      downside: def?.downsideSummary ?? '无额外代价',
      charges: null,
      active: true,
    });
  }
  if (options.length === 0) {
    return null;
  }
  return {
    shrineId: `battle_reward:${encounterId}`,
    source: offer.source === 'boss' ? 'boss' : 'elite',
    options,
  };
}

export function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, width * 0.5, height * 0.5));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  if (typeof ctx.quadraticCurveTo === 'function') {
    ctx.quadraticCurveTo(x + width, y, x + width, y + r);
    ctx.lineTo(x + width, y + height - r);
    ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
    ctx.lineTo(x + r, y + height);
    ctx.quadraticCurveTo(x, y + height, x, y + height - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
  } else {
    ctx.lineTo(x + width, y + r);
    ctx.lineTo(x + width, y + height - r);
    ctx.lineTo(x + width - r, y + height);
    ctx.lineTo(x + r, y + height);
    ctx.lineTo(x, y + height - r);
    ctx.lineTo(x, y + r);
    ctx.lineTo(x + r, y);
  }
  ctx.closePath();
}

let activeHaloTextAtlas: HaloTextAtlas | null = null;
let activeHaloTextAtlasCtx: CanvasRenderingContext2D | null = null;

function tryDrawHaloTextViaActiveAtlas(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  fillColor: string,
  strokeWidth: number,
  maxWidth: number | undefined,
): boolean {
  const atlas = activeHaloTextAtlas;
  if (atlas === null || activeHaloTextAtlasCtx !== ctx) {
    return false;
  }
  let font: string;
  let textAlign: CanvasTextAlign;
  let textBaseline: CanvasTextBaseline;
  try {
    const rawFont: unknown = ctx.font;
    if (typeof rawFont !== 'string' || rawFont.length === 0) {
      return false;
    }
    font = rawFont;
    textAlign = ctx.textAlign;
    textBaseline = ctx.textBaseline;
  } catch {
    return false;
  }
  try {
    return atlas.tryDrawHaloText(ctx, {
      text,
      x,
      y,
      font,
      fillColor,
      strokeColor: PALETTE.inkDeep,
      strokeWidth,
      textAlign,
      textBaseline,
      ...(maxWidth !== undefined ? { maxWidth } : {}),
    });
  } catch {
    return false;
  }
}

export function drawHaloText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  fillColor: string,
  strokeWidth = 3,
  maxWidth?: number,
): void {
  if (ctx == null || typeof ctx !== 'object' || typeof ctx.fillText !== 'function') {
    return;
  }
  if (tryDrawHaloTextViaActiveAtlas(ctx, text, x, y, fillColor, strokeWidth, maxWidth)) {
    return;
  }
  const hasSaveRestore =
    typeof ctx.save === 'function' && typeof ctx.restore === 'function';
  const hasStrokeText = typeof ctx.strokeText === 'function';
  let didSave = false;
  if (hasSaveRestore) {
    ctx.save();
    didSave = true;
  }
  try {
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.miterLimit = 2;
    ctx.strokeStyle = PALETTE.inkDeep;
    ctx.lineWidth = strokeWidth;
    if (maxWidth !== undefined) {
      if (hasStrokeText) {
        ctx.strokeText(text, x, y, maxWidth);
      }
      ctx.fillStyle = fillColor;
      ctx.fillText(text, x, y, maxWidth);
    } else {
      if (hasStrokeText) {
        ctx.strokeText(text, x, y);
      }
      ctx.fillStyle = fillColor;
      ctx.fillText(text, x, y);
    }
  } finally {
    if (didSave) {
      ctx.restore();
    }
  }
}

/**
 * Caller-guarded variant of `drawHaloText` for hot-path methods already wrapped in
 * `ctx.save()` / `ctx.restore()` with no subsequent geometric strokes relying on
 * default lineCap/lineJoin. Eliminates redundant nested save/restore pairs on the stage canvas.
 */
export function drawHaloTextInPlace(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  fillColor: string,
  strokeWidth = 3,
  maxWidth?: number,
): void {
  if (ctx == null || typeof ctx !== 'object' || typeof ctx.fillText !== 'function') {
    return;
  }
  if (tryDrawHaloTextViaActiveAtlas(ctx, text, x, y, fillColor, strokeWidth, maxWidth)) {
    return;
  }
  const hasStrokeText = typeof ctx.strokeText === 'function';
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.miterLimit = 2;
  ctx.strokeStyle = PALETTE.inkDeep;
  ctx.lineWidth = strokeWidth;
  if (maxWidth !== undefined) {
    if (hasStrokeText) {
      ctx.strokeText(text, x, y, maxWidth);
    }
    ctx.fillStyle = fillColor;
    ctx.fillText(text, x, y, maxWidth);
  } else {
    if (hasStrokeText) {
      ctx.strokeText(text, x, y);
    }
    ctx.fillStyle = fillColor;
    ctx.fillText(text, x, y);
  }
}

export function drawCornerBrackets(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  len: number,
  color: string,
): void {
  ctx.save();
  try {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.lineCap = 'square';
    ctx.beginPath();
    // Top-left
    ctx.moveTo(x, y + len);
    ctx.lineTo(x, y);
    ctx.lineTo(x + len, y);
    // Top-right
    ctx.moveTo(x + w - len, y);
    ctx.lineTo(x + w, y);
    ctx.lineTo(x + w, y + len);
    // Bottom-left
    ctx.moveTo(x, y + h - len);
    ctx.lineTo(x, y + h);
    ctx.lineTo(x + len, y + h);
    // Bottom-right
    ctx.moveTo(x + w - len, y + h);
    ctx.lineTo(x + w, y + h);
    ctx.lineTo(x + w, y + h - len);
    ctx.stroke();
  } finally {
    ctx.restore();
  }
}

export interface RoamerScoutPillRectCacheEntry {
  roamerX: number;
  roamerY: number;
  playerX: number;
  playerY: number;
  roamerCenterX: number;
  roamerCenterY: number;
  tileSize: number;
  hasStatusPill: boolean;
  pillWidth: number;
  pillHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  hasTopBanner: boolean;
  hasRelicToast: boolean;
  hasBottomPromptPill: boolean;
  avoidCount: number;
  avoidCoords: number[];
  rect: StageBoxRect;
}

export interface PrimaryFoeStatusChip {
  readonly text: string;
  readonly color: string;
}

interface MutableAffixSlotSnap {
  readonly present: boolean;
  readonly rawItem: unknown;
  readonly idValue: unknown;
}

type CachedAffixIdsEntry =
  | {
      readonly kind: 'immutable';
      readonly result: readonly string[];
      readonly rawLen: number;
      readonly slots: readonly MutableAffixSlotSnap[];
    }
  | {
      readonly kind: 'mutable';
      readonly result: readonly string[];
      readonly rawLen: number;
      readonly slots: readonly MutableAffixSlotSnap[];
    };

interface MutableStatusSlotSnap {
  readonly present: boolean;
  readonly rawItem: unknown;
  readonly checkFields: 0 | 1 | 2 | 4;
  readonly shortLabel: unknown;
  readonly stacks: unknown;
  readonly id: unknown;
  readonly tone: unknown;
}

type CachedPrimaryFoeStatusChipsEntry =
  | {
      readonly kind: 'immutable';
      readonly result: readonly PrimaryFoeStatusChip[];
      readonly rawLen: number;
      readonly slots: readonly MutableStatusSlotSnap[];
    }
  | {
      readonly kind: 'mutable';
      readonly result: readonly PrimaryFoeStatusChip[];
      readonly rawLen: number;
      readonly slots: readonly MutableStatusSlotSnap[];
    };

const AFFIX_IDS_CACHE = new WeakMap<readonly AffixView[], CachedAffixIdsEntry>();
const EMPTY_PRIMARY_FOE_STATUS_CHIPS: readonly PrimaryFoeStatusChip[] = Object.freeze([]);
const PRIMARY_FOE_STATUS_CHIPS_CACHE = new WeakMap<
  readonly StatusEffectView[],
  CachedPrimaryFoeStatusChipsEntry
>();

const MAX_CACHED_SCENE_LIST_SCAN = 64;

function isImmutableAffixCacheValid(
  affixes: readonly AffixView[],
  rawLen: number,
  cached: Extract<CachedAffixIdsEntry, { readonly kind: 'immutable' }>,
): boolean {
  if (rawLen !== cached.rawLen) {
    return false;
  }
  try {
    Object.getPrototypeOf(affixes);
    const slots = cached.slots;
    for (let i = 0; i < slots.length; i += 1) {
      const slot = slots[i]!;
      if (!slot.present) {
        return false;
      }
      const liveItem: unknown = affixes[i];
      if (!Object.is(liveItem, slot.rawItem)) {
        return false;
      }
      if (liveItem !== null && (typeof liveItem === 'object' || typeof liveItem === 'function')) {
        Object.getPrototypeOf(liveItem as object);
        const liveId = (liveItem as { id?: unknown }).id;
        if (!Object.is(liveId, slot.idValue)) {
          return false;
        }
      }
    }
    return true;
  } catch {
    return false;
  }
}

function isImmutableStatusChipsCacheValid(
  statuses: readonly StatusEffectView[],
  rawLen: number,
  cached: Extract<CachedPrimaryFoeStatusChipsEntry, { readonly kind: 'immutable' }>,
): boolean {
  if (rawLen !== cached.rawLen) {
    return false;
  }
  try {
    Object.getPrototypeOf(statuses);
    const slots = cached.slots;
    for (let i = 0; i < slots.length; i += 1) {
      const slot = slots[i]!;
      if (!slot.present) {
        return false;
      }
      const liveItem: unknown = statuses[i];
      if (!Object.is(liveItem, slot.rawItem)) {
        return false;
      }
      if (slot.checkFields >= 1) {
        if (liveItem === null || (typeof liveItem !== 'object' && typeof liveItem !== 'function')) {
          return false;
        }
        Object.getPrototypeOf(liveItem as object);
        const st = liveItem as {
          shortLabel?: unknown;
          stacks?: unknown;
          id?: unknown;
          tone?: unknown;
        };
        if (!Object.is(st.shortLabel, slot.shortLabel)) {
          return false;
        }
        if (slot.checkFields >= 2) {
          if (!Object.is(st.stacks, slot.stacks)) {
            return false;
          }
          if (slot.checkFields >= 4) {
            if (!Object.is(st.id, slot.id) || !Object.is(st.tone, slot.tone)) {
              return false;
            }
          }
        }
      }
    }
    return true;
  } catch {
    return false;
  }
}

function matchesOwnDataProp(obj: object, prop: string, expected: unknown): boolean {
  const desc = Object.getOwnPropertyDescriptor(obj, prop);
  if (desc === undefined || desc.get !== undefined || desc.set !== undefined) {
    return false;
  }
  const liveVal: unknown = (obj as Record<string, unknown>)[prop];
  return Object.is(liveVal, desc.value) && Object.is(liveVal, expected);
}

function isMutableAffixCacheValid(
  affixes: readonly AffixView[],
  rawLen: number,
  cached: Extract<CachedAffixIdsEntry, { readonly kind: 'mutable' }>,
): boolean {
  if (rawLen !== cached.rawLen) {
    return false;
  }
  try {
    const lenDesc = Object.getOwnPropertyDescriptor(affixes, 'length');
    if (
      lenDesc === undefined ||
      lenDesc.get !== undefined ||
      lenDesc.set !== undefined ||
      !Object.is(rawLen, lenDesc.value)
    ) {
      return false;
    }
    const slots = cached.slots;
    for (let i = 0; i < slots.length; i += 1) {
      const slot = slots[i]!;
      const elemDesc = Object.getOwnPropertyDescriptor(affixes, i);
      if (!slot.present) {
        if (elemDesc !== undefined) {
          return false;
        }
        continue;
      }
      if (elemDesc === undefined || elemDesc.get !== undefined || elemDesc.set !== undefined) {
        return false;
      }
      const liveItem: unknown = affixes[i];
      if (!Object.is(liveItem, elemDesc.value) || !Object.is(liveItem, slot.rawItem)) {
        return false;
      }
      if (liveItem !== null && (typeof liveItem === 'object' || typeof liveItem === 'function')) {
        if (!matchesOwnDataProp(liveItem as object, 'id', slot.idValue)) {
          return false;
        }
      }
    }
    return true;
  } catch {
    return false;
  }
}

function isMutableStatusChipsCacheValid(
  statuses: readonly StatusEffectView[],
  rawLen: number,
  cached: Extract<CachedPrimaryFoeStatusChipsEntry, { readonly kind: 'mutable' }>,
): boolean {
  if (rawLen !== cached.rawLen) {
    return false;
  }
  try {
    const lenDesc = Object.getOwnPropertyDescriptor(statuses, 'length');
    if (
      lenDesc === undefined ||
      lenDesc.get !== undefined ||
      lenDesc.set !== undefined ||
      !Object.is(rawLen, lenDesc.value)
    ) {
      return false;
    }
    const slots = cached.slots;
    for (let i = 0; i < slots.length; i += 1) {
      const slot = slots[i]!;
      const elemDesc = Object.getOwnPropertyDescriptor(statuses, i);
      if (!slot.present) {
        if (elemDesc !== undefined) {
          return false;
        }
        continue;
      }
      if (elemDesc === undefined || elemDesc.get !== undefined || elemDesc.set !== undefined) {
        return false;
      }
      const liveItem: unknown = statuses[i];
      if (!Object.is(liveItem, elemDesc.value) || !Object.is(liveItem, slot.rawItem)) {
        return false;
      }
      if (slot.checkFields >= 1) {
        if (liveItem === null || (typeof liveItem !== 'object' && typeof liveItem !== 'function')) {
          return false;
        }
        const obj = liveItem as object;
        if (!matchesOwnDataProp(obj, 'shortLabel', slot.shortLabel)) {
          return false;
        }
        if (slot.checkFields >= 2) {
          if (!matchesOwnDataProp(obj, 'stacks', slot.stacks)) {
            return false;
          }
          if (slot.checkFields >= 4) {
            if (
              !matchesOwnDataProp(obj, 'id', slot.id) ||
              !matchesOwnDataProp(obj, 'tone', slot.tone)
            ) {
              return false;
            }
          }
        }
      }
    }
    return true;
  } catch {
    return false;
  }
}

export function getCachedAffixIds(affixes: readonly AffixView[] | null | undefined): readonly string[] {
  let rawLen: unknown;
  try {
    if (!Array.isArray(affixes)) {
      return EMPTY_STRING_ARRAY;
    }
    rawLen = affixes.length;
  } catch {
    return EMPTY_STRING_ARRAY;
  }
  if (typeof rawLen !== 'number' || !Number.isFinite(rawLen) || rawLen <= 0) {
    return EMPTY_STRING_ARRAY;
  }
  const cached = AFFIX_IDS_CACHE.get(affixes);
  if (cached !== undefined) {
    if (cached.kind === 'immutable') {
      if (isImmutableAffixCacheValid(affixes, rawLen, cached)) {
        return cached.result;
      }
    } else if (isMutableAffixCacheValid(affixes, rawLen, cached)) {
      return cached.result;
    }
    AFFIX_IDS_CACHE.delete(affixes);
  }
  const scanLen = rawLen > MAX_CACHED_SCENE_LIST_SCAN ? MAX_CACHED_SCENE_LIST_SCAN : Math.floor(rawLen);
  let canCache = Number.isInteger(rawLen) && rawLen > 0;
  let allImmutable = canCache && rawLen <= MAX_CACHED_SCENE_LIST_SCAN;
  try {
    if (canCache) {
      const lenDesc = Object.getOwnPropertyDescriptor(affixes, 'length');
      if (
        lenDesc === undefined ||
        lenDesc.get !== undefined ||
        lenDesc.set !== undefined ||
        !Object.is(rawLen, lenDesc.value)
      ) {
        canCache = false;
        allImmutable = false;
      } else if (allImmutable) {
        allImmutable = Object.isFrozen(affixes) && !lenDesc.writable && !lenDesc.configurable;
      }
    }
  } catch {
    canCache = false;
    allImmutable = false;
  }
  let ids: string[] | null = null;
  const mutableSlots: MutableAffixSlotSnap[] = [];
  for (let i = 0; i < scanLen; i += 1) {
    let elemDesc: PropertyDescriptor | undefined;
    let elemDescChecked = false;
    try {
      elemDesc = Object.getOwnPropertyDescriptor(affixes, i);
      elemDescChecked = true;
    } catch {
      canCache = false;
      allImmutable = false;
    }
    if (elemDescChecked && elemDesc === undefined) {
      allImmutable = false;
      if (canCache) {
        mutableSlots.push({ present: false, rawItem: undefined, idValue: undefined });
      }
      continue;
    }
    if (elemDescChecked && elemDesc !== undefined) {
      if (elemDesc.get !== undefined || elemDesc.set !== undefined) {
        canCache = false;
        allImmutable = false;
      } else if (allImmutable && (elemDesc.writable || elemDesc.configurable)) {
        allImmutable = false;
      }
    }
    let rawItem: unknown;
    try {
      rawItem = affixes[i];
    } catch {
      return EMPTY_STRING_ARRAY;
    }
    if (canCache && elemDesc !== undefined && !Object.is(rawItem, elemDesc.value)) {
      canCache = false;
      allImmutable = false;
    }
    if (rawItem === null || (typeof rawItem !== 'object' && typeof rawItem !== 'function')) {
      if (canCache) {
        mutableSlots.push({ present: true, rawItem, idValue: undefined });
      }
      continue;
    }
    let idDesc: PropertyDescriptor | undefined;
    try {
      if (canCache || allImmutable) {
        idDesc = Object.getOwnPropertyDescriptor(rawItem, 'id');
        if (idDesc === undefined || idDesc.get !== undefined || idDesc.set !== undefined) {
          canCache = false;
          allImmutable = false;
        } else if (allImmutable) {
          if (idDesc.writable || idDesc.configurable || !Object.isFrozen(rawItem)) {
            allImmutable = false;
          }
        }
      }
    } catch {
      canCache = false;
      allImmutable = false;
    }
    let id: unknown;
    try {
      id = (rawItem as { id?: unknown }).id;
    } catch {
      canCache = false;
      allImmutable = false;
      continue;
    }
    if (canCache && idDesc !== undefined && !Object.is(id, idDesc.value)) {
      canCache = false;
      allImmutable = false;
    }
    if (canCache) {
      mutableSlots.push({ present: true, rawItem, idValue: id });
    }
    if (typeof id === 'string') {
      if (ids === null) {
        ids = [];
      }
      ids.push(id);
    }
  }
  let postLen: unknown;
  try {
    if (!Array.isArray(affixes)) {
      return EMPTY_STRING_ARRAY;
    }
    postLen = affixes.length;
  } catch {
    return EMPTY_STRING_ARRAY;
  }
  if (postLen !== rawLen) {
    canCache = false;
    allImmutable = false;
  }
  const result: readonly string[] = ids !== null ? Object.freeze(ids) : EMPTY_STRING_ARRAY;
  if (allImmutable && canCache && mutableSlots.length === scanLen) {
    const immEntry: Extract<CachedAffixIdsEntry, { readonly kind: 'immutable' }> = {
      kind: 'immutable',
      result,
      rawLen,
      slots: mutableSlots,
    };
    if (isImmutableAffixCacheValid(affixes, rawLen, immEntry)) {
      try {
        AFFIX_IDS_CACHE.set(affixes, immEntry);
      } catch {
        // ignore if revoked mid-call
      }
    }
  } else if (canCache && mutableSlots.length === scanLen) {
    try {
      AFFIX_IDS_CACHE.set(affixes, { kind: 'mutable', result, rawLen, slots: mutableSlots });
    } catch {
      // ignore if revoked mid-call
    }
  }
  return result;
}

export function getCachedPrimaryFoeStatusChips(
  statuses: readonly StatusEffectView[] | null | undefined,
): readonly PrimaryFoeStatusChip[] {
  let rawLen: unknown;
  try {
    if (!Array.isArray(statuses)) {
      return EMPTY_PRIMARY_FOE_STATUS_CHIPS;
    }
    rawLen = statuses.length;
  } catch {
    return EMPTY_PRIMARY_FOE_STATUS_CHIPS;
  }
  if (typeof rawLen !== 'number' || !Number.isFinite(rawLen) || rawLen <= 0) {
    return EMPTY_PRIMARY_FOE_STATUS_CHIPS;
  }
  const cached = PRIMARY_FOE_STATUS_CHIPS_CACHE.get(statuses);
  if (cached !== undefined) {
    if (cached.kind === 'immutable') {
      if (isImmutableStatusChipsCacheValid(statuses, rawLen, cached)) {
        return cached.result;
      }
    } else if (isMutableStatusChipsCacheValid(statuses, rawLen, cached)) {
      return cached.result;
    }
    PRIMARY_FOE_STATUS_CHIPS_CACHE.delete(statuses);
  }
  const scanLen = rawLen > MAX_CACHED_SCENE_LIST_SCAN ? MAX_CACHED_SCENE_LIST_SCAN : Math.floor(rawLen);
  let canCache = Number.isInteger(rawLen) && rawLen > 0;
  let allImmutable = canCache && rawLen <= MAX_CACHED_SCENE_LIST_SCAN;
  try {
    if (canCache) {
      const lenDesc = Object.getOwnPropertyDescriptor(statuses, 'length');
      if (
        lenDesc === undefined ||
        lenDesc.get !== undefined ||
        lenDesc.set !== undefined ||
        !Object.is(rawLen, lenDesc.value)
      ) {
        canCache = false;
        allImmutable = false;
      } else if (allImmutable) {
        allImmutable = Object.isFrozen(statuses) && !lenDesc.writable && !lenDesc.configurable;
      }
    }
  } catch {
    canCache = false;
    allImmutable = false;
  }
  let chips: PrimaryFoeStatusChip[] | null = null;
  const mutableSlots: MutableStatusSlotSnap[] = [];
  for (let i = 0; i < scanLen; i += 1) {
    let elemDesc: PropertyDescriptor | undefined;
    let elemDescChecked = false;
    try {
      elemDesc = Object.getOwnPropertyDescriptor(statuses, i);
      elemDescChecked = true;
    } catch {
      canCache = false;
      allImmutable = false;
    }
    if (elemDescChecked && elemDesc === undefined) {
      allImmutable = false;
      if (canCache) {
        mutableSlots.push({
          present: false,
          rawItem: undefined,
          checkFields: 0,
          shortLabel: undefined,
          stacks: undefined,
          id: undefined,
          tone: undefined,
        });
      }
      continue;
    }
    if (elemDescChecked && elemDesc !== undefined) {
      if (elemDesc.get !== undefined || elemDesc.set !== undefined) {
        canCache = false;
        allImmutable = false;
      } else if (allImmutable && (elemDesc.writable || elemDesc.configurable)) {
        allImmutable = false;
      }
    }
    let rawItem: unknown;
    try {
      rawItem = statuses[i];
    } catch {
      return EMPTY_PRIMARY_FOE_STATUS_CHIPS;
    }
    if (canCache && elemDesc !== undefined && !Object.is(rawItem, elemDesc.value)) {
      canCache = false;
      allImmutable = false;
    }
    if (rawItem === null || (typeof rawItem !== 'object' && typeof rawItem !== 'function')) {
      if (canCache) {
        mutableSlots.push({
          present: true,
          rawItem,
          checkFields: 0,
          shortLabel: undefined,
          stacks: undefined,
          id: undefined,
          tone: undefined,
        });
      }
      continue;
    }
    const inspectItemOwnDataDesc = (prop: string): PropertyDescriptor | undefined => {
      if (!canCache && !allImmutable) {
        return undefined;
      }
      try {
        const desc = Object.getOwnPropertyDescriptor(rawItem, prop);
        if (desc === undefined || desc.get !== undefined || desc.set !== undefined) {
          canCache = false;
          allImmutable = false;
          return undefined;
        }
        if (allImmutable && (desc.writable || desc.configurable)) {
          allImmutable = false;
        }
        return desc;
      } catch {
        canCache = false;
        allImmutable = false;
        return undefined;
      }
    };
    if (allImmutable) {
      try {
        if (!Object.isFrozen(rawItem)) {
          allImmutable = false;
        }
      } catch {
        canCache = false;
        allImmutable = false;
      }
    }
    let shortLabel: unknown;
    let stacks: unknown;
    let id: unknown;
    let tone: unknown;
    try {
      const st = rawItem as {
        shortLabel?: unknown;
        stacks?: unknown;
        id?: unknown;
        tone?: unknown;
      };
      const shortDesc = inspectItemOwnDataDesc('shortLabel');
      shortLabel = st.shortLabel;
      if (canCache && shortDesc !== undefined && !Object.is(shortLabel, shortDesc.value)) {
        canCache = false;
        allImmutable = false;
      }
      if (typeof shortLabel !== 'string') {
        if (canCache) {
          mutableSlots.push({
            present: true,
            rawItem,
            checkFields: 1,
            shortLabel,
            stacks: undefined,
            id: undefined,
            tone: undefined,
          });
        }
        continue;
      }

      const stacksDesc = inspectItemOwnDataDesc('stacks');
      stacks = st.stacks;
      if (canCache && stacksDesc !== undefined && !Object.is(stacks, stacksDesc.value)) {
        canCache = false;
        allImmutable = false;
      }
      if (typeof stacks !== 'number' || !Number.isFinite(stacks)) {
        if (canCache) {
          mutableSlots.push({
            present: true,
            rawItem,
            checkFields: 2,
            shortLabel,
            stacks,
            id: undefined,
            tone: undefined,
          });
        }
        continue;
      }

      const idDesc = inspectItemOwnDataDesc('id');
      id = st.id;
      if (canCache && idDesc !== undefined && !Object.is(id, idDesc.value)) {
        canCache = false;
        allImmutable = false;
      }

      const toneDesc = inspectItemOwnDataDesc('tone');
      tone = st.tone;
      if (canCache && toneDesc !== undefined && !Object.is(tone, toneDesc.value)) {
        canCache = false;
        allImmutable = false;
      }
    } catch {
      canCache = false;
      allImmutable = false;
      continue;
    }
    if (canCache) {
      mutableSlots.push({
        present: true,
        rawItem,
        checkFields: 4,
        shortLabel,
        stacks,
        id,
        tone,
      });
    }
    const trimmed = shortLabel.trim();
    if (trimmed.length === 0) continue;
    const stStacks = Math.floor(stacks);
    if (stStacks <= 0) continue;
    const text = `${trimmed}${stStacks}${id === 'seal' && stStacks >= 3 ? '↓' : ''}`;
    const color =
      tone === 'corrode'
        ? PALETTE.clanCorrode
        : tone === 'seal'
          ? PALETTE.amberBright
          : tone === 'echo'
            ? PALETTE.clanEcho
            : tone === 'ember'
              ? PALETTE.clanEmber
              : PALETTE.dangerCoral;
    if (chips === null) {
      chips = [];
    }
    chips.push(Object.freeze({ text, color }));
  }
  let postLen: unknown;
  try {
    if (!Array.isArray(statuses)) {
      return EMPTY_PRIMARY_FOE_STATUS_CHIPS;
    }
    postLen = statuses.length;
  } catch {
    return EMPTY_PRIMARY_FOE_STATUS_CHIPS;
  }
  if (postLen !== rawLen) {
    canCache = false;
    allImmutable = false;
  }
  const result: readonly PrimaryFoeStatusChip[] =
    chips !== null ? Object.freeze(chips) : EMPTY_PRIMARY_FOE_STATUS_CHIPS;
  if (allImmutable && canCache && mutableSlots.length === scanLen) {
    const immEntry: Extract<CachedPrimaryFoeStatusChipsEntry, { readonly kind: 'immutable' }> = {
      kind: 'immutable',
      result,
      rawLen,
      slots: mutableSlots,
    };
    if (isImmutableStatusChipsCacheValid(statuses, rawLen, immEntry)) {
      try {
        PRIMARY_FOE_STATUS_CHIPS_CACHE.set(statuses, immEntry);
      } catch {
        // ignore if revoked mid-call
      }
    }
  } else if (canCache && mutableSlots.length === scanLen) {
    try {
      PRIMARY_FOE_STATUS_CHIPS_CACHE.set(statuses, {
        kind: 'mutable',
        result,
        rawLen,
        slots: mutableSlots,
      });
    } catch {
      // ignore if revoked mid-call
    }
  }
  return result;
}

export const BATTLE_VEIL_SKY_TOP = withAlpha(PALETTE.bgAbyss, 0.88);
export const BATTLE_VEIL_SKY_UPPER = withAlpha(PALETTE.bgAbyss, 0.84);
export const BATTLE_VEIL_HORIZON_MID = withAlpha(PALETTE.bgAbyss, 0.76);
export const BATTLE_VEIL_FOREGROUND_BOT = withAlpha(PALETTE.bgAbyss, 0.85);
export const BATTLE_VEIL_CLEAR = withAlpha(PALETTE.bgAbyss, 0);
export const BATTLE_VEIL_VIGNETTE_MID = withAlpha(PALETTE.bgAbyss, 0.22);
export const BATTLE_VEIL_VIGNETTE_EDGE = withAlpha(PALETTE.bgAbyss, 0.68);
export const BATTLE_VEIL_FALLBACK = withAlpha(PALETTE.bgAbyss, 0.82);

export const BATTLE_COURT_TRAY_OUTER = withAlpha(PALETTE.inkDeep, 0.54);
export const BATTLE_COURT_TRAY_MID = withAlpha(PALETTE.bgIndigo, 0.30);
export const BATTLE_COURT_TRAY_INNER = withAlpha(PALETTE.inkDeep, 0.28);
export const BATTLE_COURT_TRAY_RIM = withAlpha(PALETTE.borderSubtle, 0.24);

const BATTLE_DAIS_FLOOR_FILL = withAlpha(PALETTE.inkDeep, 0.24);
const BATTLE_DAIS_OUTER_RING = withAlpha(PALETTE.borderSubtle, 0.44);
const BATTLE_DAIS_INNER_RING = withAlpha(PALETTE.borderSubtle, 0.26);
const BATTLE_DAIS_NOTCH_STROKE = withAlpha(PALETTE.borderStrong, 0.34);
const BATTLE_DAIS_ALLY_RIM = withAlpha(PALETTE.allyTeal, 0.12);
const BATTLE_DAIS_FOE_RIM = withAlpha(PALETTE.foeOchre, 0.12);

type MutableBattleStageAtmosphereParams = {
  -readonly [K in keyof BattleStageAtmosphereParams]: BattleStageAtmosphereParams[K];
};

const BATTLE_DAIS_ATMOSPHERE_SCRATCH: MutableBattleStageAtmosphereParams = {
  floor: 1,
  width: VIEWPORT.width,
  height: VIEWPORT.height,
  daisCx: 605,
  daisCy: 356,
  outerRx: 330,
  outerRy: 62,
  innerRx: 278,
  innerRy: 49,
  elapsedSec: 0,
  reducedMotion: false,
  reducedStimulus: false,
  isBoss: false,
};

const BATTLE_BOSS_ALTAR_CREST = withAlpha(PALETTE.amberMuted, 0.28);
const BATTLE_BOSS_ALTAR_PHASE2 = withAlpha(PALETTE.amberPrimary, 0.22);
const BATTLE_BOSS_ALTAR_PHASE2_INNER = withAlpha(PALETTE.amberPrimary, 0.14);
const BATTLE_BOSS_ALTAR_CHARGE_HALO = withAlpha(PALETTE.dangerCoral, 0.14);

const PLINTH_FRONT_CONTACT_SHADOW = withAlpha(PALETTE.inkDeep, 0.42);
const PLINTH_SHADOW_FRONT = withAlpha(PALETTE.bgAbyss, 0.76);
const PLINTH_SHADOW_BACK = withAlpha(PALETTE.bgAbyss, 0.58);
const PLINTH_SHADOW_FAINTED = withAlpha(PALETTE.bgAbyss, 0.54);
const PLINTH_FACE_FRONT = withAlpha(PALETTE.bgPanel, 0.95);
const PLINTH_FACE_BACK = withAlpha(PALETTE.bgPanel, 0.80);
const PLINTH_FACE_FAINTED = withAlpha(PALETTE.bgIndigo, 0.80);
const PLINTH_BORDER_FAINTED = withAlpha(PALETTE.borderSubtle, 0.55);
const PLINTH_CRACK_INK = withAlpha(PALETTE.inkDeep, 0.55);
const PLINTH_CRACK_HIGHLIGHT = withAlpha(PALETTE.borderStrong, 0.35);

const PLINTH_ALLY_BORDER_FRONT = withAlpha(PALETTE.allyTeal, 0.94);
const PLINTH_ALLY_BORDER_BACK = withAlpha(PALETTE.allyTeal, 0.54);
const PLINTH_ALLY_INNER_FRONT = withAlpha(PALETTE.jadeMid, 0.66);
const PLINTH_ALLY_INNER_BACK = withAlpha(PALETTE.jadeMid, 0.36);
const PLINTH_ALLY_CHEVRON = withAlpha(PALETTE.allyTeal, 0.90);

const PLINTH_BOSS_AURA = withAlpha(PALETTE.amberPrimary, 0.42);
const PLINTH_BOSS_BORDER_FRONT = withAlpha(PALETTE.amberBright, 0.95);
const PLINTH_BOSS_BORDER_BACK = withAlpha(PALETTE.amberBright, 0.56);
const PLINTH_FOE_BORDER_FRONT = withAlpha(PALETTE.foeOchre, 0.94);
const PLINTH_FOE_BORDER_BACK = withAlpha(PALETTE.foeOchre, 0.52);
const PLINTH_FOE_INNER_FRONT = withAlpha(PALETTE.foeOchre, 0.58);
const PLINTH_FOE_INNER_BACK = withAlpha(PALETTE.foeOchre, 0.30);

export const FACTION_RIM_ALLY_OUTER_FRONT = withAlpha(PALETTE.allyTeal, 0.13);
export const FACTION_RIM_ALLY_OUTER_BACK = withAlpha(PALETTE.allyTeal, 0.09);
export const FACTION_RIM_ALLY_CORE_FRONT = withAlpha(PALETTE.jadeBright, 0.08);
export const FACTION_RIM_ALLY_CORE_BACK = withAlpha(PALETTE.jadeBright, 0.05);
export const FACTION_RIM_FOE_OUTER_FRONT = withAlpha(PALETTE.foeOchre, 0.14);
export const FACTION_RIM_FOE_OUTER_BACK = withAlpha(PALETTE.foeOchre, 0.09);
export const FACTION_RIM_FOE_CORE_FRONT = withAlpha(PALETTE.amberPrimary, 0.09);
export const FACTION_RIM_FOE_CORE_BACK = withAlpha(PALETTE.amberPrimary, 0.05);

export const ENCOUNTER_FLOOR_RING_NORMAL_CUSHION = withAlpha(PALETTE.foeOchre, 0.12);
export const ENCOUNTER_FLOOR_RING_NORMAL_STROKE = withAlpha(PALETTE.foeOchre, 0.78);
export const ENCOUNTER_FLOOR_RING_DISENGAGED_CUSHION = withAlpha(PALETTE.allyTeal, 0.1);
export const ENCOUNTER_FLOOR_RING_DISENGAGED_STROKE = withAlpha(PALETTE.allyTeal, 0.72);
export const ENCOUNTER_STATUS_PILL_BG = 'rgba(11, 15, 26, 0.92)';
export const ENCOUNTER_STATUS_PILL_DISENGAGED_BG = 'rgba(10, 22, 32, 0.94)';
export const DISENGAGED_ENCOUNTER_SPRITE_ALPHA = 0.48;

export function safeSetLineDash(
  ctx: CanvasRenderingContext2D | null | undefined,
  segments: readonly number[],
): void {
  if (ctx == null) {
    return;
  }
  try {
    if (typeof ctx.setLineDash === 'function') {
      ctx.setLineDash(segments as number[]);
    }
  } catch {
    // Degrade cleanly on minimal or throwing canvas mocks so finally blocks always restore ctx.
  }
}

export function traceEllipseSafe(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
): void {
  ctx.beginPath();
  if (
    rx <= 0 ||
    ry <= 0 ||
    !Number.isFinite(cx) ||
    !Number.isFinite(cy) ||
    !Number.isFinite(rx) ||
    !Number.isFinite(ry)
  ) {
    return;
  }
  if (typeof ctx.ellipse === 'function') {
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    return;
  }
  ctx.save();
  try {
    ctx.translate(cx, cy);
    ctx.scale(rx, ry);
    ctx.arc(0, 0, 1, 0, Math.PI * 2);
  } finally {
    ctx.restore();
  }
}

export function traceEllipticalArcSafe(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  startAngle: number,
  endAngle: number,
): void {
  ctx.beginPath();
  if (
    rx <= 0 ||
    ry <= 0 ||
    !Number.isFinite(cx) ||
    !Number.isFinite(cy) ||
    !Number.isFinite(rx) ||
    !Number.isFinite(ry) ||
    !Number.isFinite(startAngle) ||
    !Number.isFinite(endAngle)
  ) {
    return;
  }
  if (typeof ctx.ellipse === 'function') {
    ctx.ellipse(cx, cy, rx, ry, 0, startAngle, endAngle);
    return;
  }
  ctx.save();
  try {
    ctx.translate(cx, cy);
    ctx.scale(rx, ry);
    ctx.arc(0, 0, 1, startAngle, endAngle);
  } finally {
    ctx.restore();
  }
}

export function isBattleUnitObject(u: unknown): u is UnitView {
  return u != null && typeof u === 'object' && !Array.isArray(u);
}

export function normalizeBossStage(
  bossStage: BattleView['bossStage'] | null | undefined,
): NonNullable<BattleView['bossStage']> | null {
  return bossStage != null && typeof bossStage === 'object' && !Array.isArray(bossStage)
    ? bossStage
    : null;
}

export function getFiniteGlobalAlpha(ctx: CanvasRenderingContext2D): number {
  return typeof ctx.globalAlpha === 'number' && Number.isFinite(ctx.globalAlpha)
    ? clamp(ctx.globalAlpha, 0, 1)
    : 1;
}

function drawFaintedPlinthCrackSeal(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  isFront: boolean,
): void {
  const x0 = cx - rx * 0.46;
  const y0 = cy - ry * 0.42;
  const x1 = cx - rx * 0.08;
  const y1 = cy + ry * 0.05;
  const x2 = cx + rx * 0.14;
  const y2 = cy - ry * 0.06;
  const x3 = cx + rx * 0.48;
  const y3 = cy + ry * 0.42;
  const bx = cx - rx * 0.24;
  const by = cy + ry * 0.40;

  // Weathered moonlit bevel along the upper lip of the fissure
  ctx.strokeStyle = PLINTH_CRACK_HIGHLIGHT;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x0, y0 - 1);
  ctx.lineTo(x1, y1 - 1);
  ctx.lineTo(x2, y2 - 1);
  ctx.lineTo(x3, y3 - 1);
  ctx.moveTo(x1, y1 - 1);
  ctx.lineTo(bx, by - 1);
  ctx.stroke();

  // Deep cracked-ink diagonal seal across the extinguished stele face
  ctx.strokeStyle = PLINTH_CRACK_INK;
  ctx.lineWidth = isFront ? 1.9 : 1.5;
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.lineTo(x3, y3);
  ctx.moveTo(x1, y1);
  ctx.lineTo(bx, by);
  ctx.stroke();
}

export function drawOctagonalPlinth(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  isFront: boolean,
  isFainted = false,
): void {
  const chamferX = rx * 0.56;
  const chamferY = ry * 0.56;

  ctx.save();
  try {
    // Deeper grounded ink contact shadow ellipse anchors living foreground units
    if (isFront && !isFainted) {
      traceEllipseSafe(ctx, cx, cy + 7, rx * 1.16, ry * 1.24);
      ctx.fillStyle = PLINTH_FRONT_CONTACT_SHADOW;
      ctx.fill();
    }

    // Cast stone shadow (tighter for back-row & fainted steles to reinforce front/back depth)
    if (isFainted) {
      traceOctagonPath(ctx, cx, cy, rx, ry, chamferX, chamferY, 1.04, 1.06, 4);
      ctx.fillStyle = PLINTH_SHADOW_FAINTED;
    } else if (isFront) {
      traceOctagonPath(ctx, cx, cy, rx, ry, chamferX, chamferY, 1.09, 1.14, 6);
      ctx.fillStyle = PLINTH_SHADOW_FRONT;
    } else {
      traceOctagonPath(ctx, cx, cy, rx, ry, chamferX, chamferY, 1.03, 1.06, 4);
      ctx.fillStyle = PLINTH_SHADOW_BACK;
    }
    ctx.fill();

    // Carved stone base thickness
    traceOctagonPath(ctx, cx, cy, rx, ry, chamferX, chamferY, 1, 1, isFainted ? 3 : isFront ? 4.5 : 3.5);
    ctx.fillStyle = PALETTE.inkDeep;
    ctx.fill();

    // Top face
    traceOctagonPath(ctx, cx, cy, rx, ry, chamferX, chamferY, 1, 1, 0);
    ctx.fillStyle = isFainted
      ? PLINTH_FACE_FAINTED
      : isFront
        ? PLINTH_FACE_FRONT
        : PLINTH_FACE_BACK;
    ctx.fill();
    ctx.strokeStyle = isFainted
      ? PLINTH_BORDER_FAINTED
      : isFront
        ? PLINTH_ALLY_BORDER_FRONT
        : PLINTH_ALLY_BORDER_BACK;
    ctx.lineWidth = isFainted ? (isFront ? 1.5 : 1.15) : isFront ? 2.1 : 1.3;
    ctx.stroke();

    if (isFainted) {
      // Lights-out weathered stele: omit active jade ring & chevron, carve cracked-ink seal
      drawFaintedPlinthCrackSeal(ctx, cx, cy, rx, ry, isFront);
    } else {
      // Inner carved jade ring
      traceOctagonPath(ctx, cx, cy, rx, ry, chamferX, chamferY, 0.76, 0.74, 0);
      ctx.strokeStyle = isFront ? PLINTH_ALLY_INNER_FRONT : PLINTH_ALLY_INNER_BACK;
      ctx.lineWidth = isFront ? 1.1 : 0.9;
      ctx.stroke();

      // Subtle ally chevron marker on front rim for shape redundancy
      if (isFront) {
        ctx.fillStyle = PLINTH_ALLY_CHEVRON;
        ctx.beginPath();
        ctx.moveTo(cx, cy + ry - 2);
        ctx.lineTo(cx + 6, cy + ry - 8);
        ctx.lineTo(cx - 6, cy + ry - 8);
        ctx.closePath();
        ctx.fill();
      }
    }
  } finally {
    ctx.restore();
  }
}

export function drawDiamondPlinth(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  isFront: boolean,
  isBoss: boolean,
  isFainted = false,
): void {
  ctx.save();
  try {
    // Deeper grounded ink contact shadow ellipse anchors living foreground units
    if (isFront && !isFainted) {
      traceEllipseSafe(ctx, cx, cy + 7, rx * 1.12, ry * 1.24);
      ctx.fillStyle = PLINTH_FRONT_CONTACT_SHADOW;
      ctx.fill();
    }

    // Cast stone shadow (tighter for back-row & fainted steles to reinforce front/back depth)
    if (isFainted) {
      traceDiamondPath(ctx, cx, cy, rx, ry, 1.05, 1.07, 4);
      ctx.fillStyle = PLINTH_SHADOW_FAINTED;
    } else if (isFront) {
      traceDiamondPath(ctx, cx, cy, rx, ry, 1.11, 1.16, 6);
      ctx.fillStyle = PLINTH_SHADOW_FRONT;
    } else {
      traceDiamondPath(ctx, cx, cy, rx, ry, 1.04, 1.07, 4);
      ctx.fillStyle = PLINTH_SHADOW_BACK;
    }
    ctx.fill();

    // Boss aura ring (living boss only; omitted when fainted)
    if (isBoss && !isFainted) {
      traceDiamondPath(ctx, cx, cy, rx, ry, 1.16, 1.18, 0);
      ctx.strokeStyle = PLINTH_BOSS_AURA;
      ctx.lineWidth = 1.5;
      safeSetLineDash(ctx, DASH_RETICLE_WIDE);
      try {
        ctx.stroke();
      } finally {
        safeSetLineDash(ctx, DASH_EMPTY);
      }
    }

    // Stone base thickness
    traceDiamondPath(ctx, cx, cy, rx, ry, 1, 1, isFainted ? 3 : isFront ? 4.5 : 3.5);
    ctx.fillStyle = PALETTE.inkDeep;
    ctx.fill();

    // Top face
    traceDiamondPath(ctx, cx, cy, rx, ry, 1, 1, 0);
    ctx.fillStyle = isFainted
      ? PLINTH_FACE_FAINTED
      : isFront
        ? PLINTH_FACE_FRONT
        : PLINTH_FACE_BACK;
    ctx.fill();
    ctx.strokeStyle = isFainted
      ? PLINTH_BORDER_FAINTED
      : isFront
        ? isBoss
          ? PLINTH_BOSS_BORDER_FRONT
          : PLINTH_FOE_BORDER_FRONT
        : isBoss
          ? PLINTH_BOSS_BORDER_BACK
          : PLINTH_FOE_BORDER_BACK;
    ctx.lineWidth = isFainted ? (isFront ? 1.5 : 1.15) : isFront ? 2.1 : 1.3;
    ctx.stroke();

    if (isFainted) {
      // Lights-out weathered stele: omit active facet ring, carve cracked-ink diagonal seal
      drawFaintedPlinthCrackSeal(ctx, cx, cy, rx, ry, isFront);
    } else {
      // Inner carved facet
      traceDiamondPath(ctx, cx, cy, rx, ry, 0.72, 0.7, 0);
      ctx.strokeStyle = isFront ? PLINTH_FOE_INNER_FRONT : PLINTH_FOE_INNER_BACK;
      ctx.lineWidth = isFront ? 1.1 : 0.9;
      ctx.stroke();
    }
  } finally {
    ctx.restore();
  }
}

export function drawBattleDuelingDais(
  ctx: CanvasRenderingContext2D,
  battle: BattleView,
  animTimeSec: number,
  floor: number,
  stageWidth: number,
  stageHeight: number,
  reducedMotion: boolean,
  reducedStimulus: boolean,
): void {
  const cx = 605;
  const cy = 356;
  const rx = 330;
  const ry = 62;
  const innerRx = 278;
  const innerRy = 49;
  const calmMode = reducedMotion || reducedStimulus;
  const bossStage = normalizeBossStage(battle.bossStage);

  ctx.save();
  try {
    // 1. Twin-ring carved stone dueling dais grounded on the mid-ground horizon tray
    traceEllipseSafe(ctx, cx, cy, rx, ry);
    ctx.fillStyle = BATTLE_DAIS_FLOOR_FILL;
    ctx.fill();

    // 1b. Floor-specific procedural architectural atmosphere & ambient rim depth (strictly beneath twin stone rings & units)
    BATTLE_DAIS_ATMOSPHERE_SCRATCH.floor = floor;
    BATTLE_DAIS_ATMOSPHERE_SCRATCH.width = stageWidth;
    BATTLE_DAIS_ATMOSPHERE_SCRATCH.height = stageHeight;
    BATTLE_DAIS_ATMOSPHERE_SCRATCH.daisCx = cx;
    BATTLE_DAIS_ATMOSPHERE_SCRATCH.daisCy = cy;
    BATTLE_DAIS_ATMOSPHERE_SCRATCH.outerRx = rx;
    BATTLE_DAIS_ATMOSPHERE_SCRATCH.outerRy = ry;
    BATTLE_DAIS_ATMOSPHERE_SCRATCH.innerRx = innerRx;
    BATTLE_DAIS_ATMOSPHERE_SCRATCH.innerRy = innerRy;
    BATTLE_DAIS_ATMOSPHERE_SCRATCH.elapsedSec = animTimeSec;
    BATTLE_DAIS_ATMOSPHERE_SCRATCH.reducedMotion = reducedMotion;
    BATTLE_DAIS_ATMOSPHERE_SCRATCH.reducedStimulus = reducedStimulus;
    BATTLE_DAIS_ATMOSPHERE_SCRATCH.isBoss = bossStage !== null;
    const preAtmoAlpha = getFiniteGlobalAlpha(ctx);
    try {
      drawFloorBattleDaisAtmosphere(ctx, BATTLE_DAIS_ATMOSPHERE_SCRATCH);
    } finally {
      try {
        ctx.globalAlpha = preAtmoAlpha;
      } catch {
        // Degrade cleanly on read-only/throwing canvas mocks.
      }
    }

    traceEllipseSafe(ctx, cx, cy, rx, ry);
    ctx.strokeStyle = BATTLE_DAIS_OUTER_RING;
    ctx.lineWidth = 1.4;
    ctx.stroke();

    traceEllipseSafe(ctx, cx, cy, innerRx, innerRy);
    ctx.strokeStyle = BATTLE_DAIS_INNER_RING;
    ctx.lineWidth = 1;
    ctx.stroke();

    // 4 cardinal architectural stone notch ticks linking outer & inner court rings
    ctx.strokeStyle = BATTLE_DAIS_NOTCH_STROKE;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(cx, cy - ry - 4);
    ctx.lineTo(cx, cy - innerRy + 2);
    ctx.moveTo(cx, cy + innerRy - 2);
    ctx.lineTo(cx, cy + ry + 4);
    ctx.moveTo(cx - rx - 7, cy);
    ctx.lineTo(cx - innerRx + 4, cy);
    ctx.moveTo(cx + innerRx - 4, cy);
    ctx.lineTo(cx + rx + 7, cy);
    ctx.stroke();

    // Restrained left-ally (allyTeal@0.12) & right-foe (foeOchre@0.12) side-rim floor accents
    traceEllipticalArcSafe(ctx, cx, cy, rx - 4, ry - 1.5, Math.PI * 0.72, Math.PI * 1.28);
    ctx.strokeStyle = BATTLE_DAIS_ALLY_RIM;
    ctx.lineWidth = 3.2;
    ctx.stroke();

    traceEllipticalArcSafe(ctx, cx, cy, rx - 4, ry - 1.5, -Math.PI * 0.28, Math.PI * 0.28);
    ctx.strokeStyle = BATTLE_DAIS_FOE_RIM;
    ctx.lineWidth = 3.2;
    ctx.stroke();

    // 2. Boss ancient-altar outer diamond-crest floor inscription beneath units
    if (bossStage !== null) {
      // Phase I calm base ancient-altar diamond crest
      traceDiamondPath(ctx, cx, cy, 368, 76, 1, 1, 0);
      ctx.strokeStyle = BATTLE_BOSS_ALTAR_CREST;
      ctx.lineWidth = 1.35;
      ctx.stroke();

      // Subtle cardinal altar vertex brackets
      ctx.beginPath();
      ctx.moveTo(cx - 8, cy - 76);
      ctx.lineTo(cx + 8, cy - 76);
      ctx.moveTo(cx - 8, cy + 76);
      ctx.lineTo(cx + 8, cy + 76);
      ctx.moveTo(cx - 374, cy);
      ctx.lineTo(cx - 362, cy);
      ctx.moveTo(cx + 362, cy);
      ctx.lineTo(cx + 374, cy);
      ctx.stroke();

      // Phase II+ outer double-diamond altar engraving
      if ((bossStage.phase ?? 1) >= 2) {
        traceDiamondPath(ctx, cx, cy, 396, 84, 1, 1, 0);
        ctx.strokeStyle = BATTLE_BOSS_ALTAR_PHASE2;
        ctx.lineWidth = 1.3;
        ctx.stroke();

        traceDiamondPath(ctx, cx, cy, 344, 69, 1, 1, 0);
        ctx.strokeStyle = BATTLE_BOSS_ALTAR_PHASE2_INNER;
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      // Active boss charge: low-frequency dangerCoral outer warning halo (<= 0.14 alpha; static in calm mode)
      const bossAlive =
        bossStage.hp === undefined ||
        (typeof bossStage.hp === 'number' && Number.isFinite(bossStage.hp) && bossStage.hp > 0);
      if (bossAlive && bossStage.charge != null) {
        const safeTime = Number.isFinite(animTimeSec) ? animTimeSec : 0;
        const chargeAlphaScale = calmMode
          ? 1
          : 0.72 + 0.28 * (0.5 + 0.5 * Math.sin(safeTime * 2.2));
        const baseAlpha = getFiniteGlobalAlpha(ctx);
        ctx.save();
        try {
          ctx.globalAlpha = baseAlpha * chargeAlphaScale;
          traceDiamondPath(ctx, cx, cy, 412, 88, 1, 1, 0);
          ctx.strokeStyle = BATTLE_BOSS_ALTAR_CHARGE_HALO;
          ctx.lineWidth = 3.6;
          ctx.stroke();

          traceEllipseSafe(ctx, cx, cy, rx + 12, ry + 4);
          ctx.strokeStyle = BATTLE_BOSS_ALTAR_CHARGE_HALO;
          ctx.lineWidth = 1.4;
          ctx.stroke();
        } finally {
          ctx.globalAlpha = baseAlpha;
          ctx.restore();
        }
      }
    }
  } finally {
    ctx.restore();
  }
}

export const UNSAFE_CODEX_KEYS: ReadonlySet<string> = createImmutableReadonlySet([
  '__proto__',
  'constructor',
  'prototype',
]);

export const SPECIES_NAME_BY_ID: ReadonlyMap<string, string> = createImmutableReadonlyMap(
  CONTENT_PACK.species.map((sp) => [sp.id, sp.name] as const),
);

export function buildPreRunSettlementBaseline(
  currentMeta: MetaProgress | null,
  terminalState: RunState,
  preRunBestFloor: number | null = null,
  preRunUnlockedRelicIds: readonly string[] | null = null,
  extraRewindSpeciesIds: readonly string[] = [],
): MetaProgress | null {
  if (currentMeta === null) {
    return null;
  }

  const rewindIds = new Set<string>();
  for (const rawId of terminalState.stats.newlyPactedSpeciesIds) {
    if (
      typeof rawId === 'string' &&
      rawId.length > 0 &&
      !UNSAFE_CODEX_KEYS.has(rawId) &&
      (terminalState.codex.entries[rawId]?.pactedCount ?? 0) > 0
    ) {
      rewindIds.add(rawId);
    }
  }
  for (const rawId of extraRewindSpeciesIds) {
    if (
      typeof rawId === 'string' &&
      rawId.length > 0 &&
      !UNSAFE_CODEX_KEYS.has(rawId) &&
      (terminalState.codex.entries[rawId]?.pactedCount ?? 0) > 0
    ) {
      rewindIds.add(rawId);
    }
  }

  let baselineCodex: CodexSnapshot = currentMeta.codex;
  if (rewindIds.size > 0) {
    const nextEntries: Record<string, CodexSnapshot['entries'][string]> = {};
    let pactedCount = 0;
    for (const [speciesId, entry] of Object.entries(currentMeta.codex.entries)) {
      if (UNSAFE_CODEX_KEYS.has(speciesId)) {
        continue;
      }
      if (rewindIds.has(speciesId) && entry.pactedCount > 0) {
        nextEntries[speciesId] = {
          ...entry,
          pactedCount: 0,
        };
      } else {
        nextEntries[speciesId] = entry;
        if (entry.pactedCount > 0) {
          pactedCount += 1;
        }
      }
    }
    const totalSpecies = Math.max(1, currentMeta.codex.totalSpeciesCount);
    baselineCodex = {
      ...currentMeta.codex,
      entries: nextEntries,
      pactedSpeciesCount: pactedCount,
      globalBonusBp: Math.min(1000, Math.floor((pactedCount * 1000) / totalSpecies)),
    };
  }

  const rawFloor =
    typeof terminalState.floor === 'number' && Number.isFinite(terminalState.floor)
      ? Math.floor(terminalState.floor)
      : 1;
  const rawMaxFloor =
    typeof terminalState.stats?.maxFloorReached === 'number' &&
    Number.isFinite(terminalState.stats.maxFloorReached)
      ? Math.floor(terminalState.stats.maxFloorReached)
      : rawFloor;
  const terminalFloor = Math.min(1000, Math.max(1, rawFloor, rawMaxFloor));
  const bestFloor =
    preRunBestFloor !== null &&
    Number.isFinite(preRunBestFloor) &&
    preRunBestFloor >= 0 &&
    currentMeta.bestFloor <= terminalFloor
      ? Math.min(currentMeta.bestFloor, Math.floor(preRunBestFloor))
      : currentMeta.bestFloor;

  const terminalRelicIds = new Set<string>(
    Array.isArray(terminalState.relics)
      ? terminalState.relics
          .filter((r) => r != null && typeof r.id === 'string')
          .map((r) => r.id)
      : [],
  );
  const preRunRelicSet =
    preRunUnlockedRelicIds !== null ? new Set<string>(preRunUnlockedRelicIds) : null;
  const unlockedRelicIds =
    preRunRelicSet !== null
      ? currentMeta.unlockedRelicIds.filter(
          (id) => preRunRelicSet.has(id) || !terminalRelicIds.has(id),
        )
      : currentMeta.unlockedRelicIds;

  return {
    ...currentMeta,
    codex: baselineCodex,
    bestFloor,
    unlockedRelicIds,
  };
}

const PREWARM_ELITE_TRIAL_FALLBACK_PAIRS: Readonly<
  Record<EliteTrialKind, readonly [string, string]>
> = {
  iron_gauntlet: ['wild_seal_01', 'wild_corrode_01'],
  ember_crucible: ['wild_ember_01', 'wild_corrode_01'],
  echo_duel: ['wild_echo_01', 'wild_seal_01'],
};

interface PrewarmBossPhaseSpec {
  readonly archetypeId: string;
  readonly floor: number;
  readonly minFloor?: number;
  readonly encounterIds: readonly string[];
  readonly leadSpeciesIds: readonly string[];
  readonly summonSpeciesIds: readonly string[];
  readonly shiftElements: readonly ElementId[];
}

// Read-only mirror of src/sim/boss/registry.ts summon species & phaseTransitions[].shiftElementTo
// (enforced by tests/r57-floor-prewarm-perf.test.ts) to avoid forbidden deep imports into ../sim/boss/*
// from src/scenes/ExploreScene.ts.
const PREWARM_BOSS_PHASE_SPECS: readonly PrewarmBossPhaseSpec[] = [
  {
    archetypeId: 'f3_abyss',
    floor: 3,
    encounterIds: ['enc_f3_boss_abyss'],
    leadSpeciesIds: ['corrode_abyss'],
    summonSpeciesIds: ['corrode_silt'],
    shiftElements: [],
  },
  {
    archetypeId: 'f3_kiln',
    floor: 3,
    encounterIds: ['enc_f3_boss_kiln'],
    leadSpeciesIds: ['ember_kiln'],
    summonSpeciesIds: [],
    shiftElements: ['fire'],
  },
  {
    archetypeId: 'f3_fume',
    floor: 3,
    encounterIds: ['enc_f3_boss_fume'],
    leadSpeciesIds: ['corrode_fume'],
    summonSpeciesIds: ['corrode_moss'],
    shiftElements: [],
  },
  {
    archetypeId: 'f5_warden_brazier',
    floor: 5,
    minFloor: 5,
    encounterIds: ['enc_f5_elite_warden_brazier', 'enc_f5_boss_warden_brazier'],
    leadSpeciesIds: ['ember_brazier'],
    summonSpeciesIds: ['ember_candle'],
    shiftElements: ['fire', 'earth'],
  },
  {
    archetypeId: 'f5_abyss_fume',
    floor: 5,
    minFloor: 5,
    encounterIds: ['enc_f5_elite_abyss_fume', 'enc_f5_boss_abyss_fume'],
    leadSpeciesIds: ['corrode_fume'],
    summonSpeciesIds: ['corrode_moss'],
    shiftElements: ['water', 'wood'],
  },
];

function matchesPrewarmBossFloor(spec: PrewarmBossPhaseSpec, floor: number): boolean {
  if (spec.minFloor !== undefined) {
    return floor >= spec.minFloor;
  }
  return spec.floor === floor;
}

function resolvePrewarmBossPhaseSpecByArchetypeId(
  archetypeId: unknown,
): PrewarmBossPhaseSpec | undefined {
  if (typeof archetypeId !== 'string') {
    return undefined;
  }
  const normalized = archetypeId.trim();
  if (normalized.length === 0) {
    return undefined;
  }
  for (const spec of PREWARM_BOSS_PHASE_SPECS) {
    if (spec.archetypeId === normalized) {
      return spec;
    }
  }
  return undefined;
}

function resolvePrewarmBossPhaseSpec(
  floor: number,
  encounterId: string,
  leadSpeciesId: string,
): PrewarmBossPhaseSpec | undefined {
  if (!Number.isSafeInteger(floor) || floor < 1) {
    return undefined;
  }
  const normalizedEncounterId = encounterId.trim();
  const normalizedLeadSpeciesId = leadSpeciesId.trim();

  if (normalizedEncounterId.length > 0) {
    for (const spec of PREWARM_BOSS_PHASE_SPECS) {
      if (
        matchesPrewarmBossFloor(spec, floor) &&
        spec.encounterIds.includes(normalizedEncounterId)
      ) {
        return spec;
      }
    }
  }

  if (normalizedLeadSpeciesId.length > 0) {
    for (const spec of PREWARM_BOSS_PHASE_SPECS) {
      if (
        matchesPrewarmBossFloor(spec, floor) &&
        spec.leadSpeciesIds.includes(normalizedLeadSpeciesId)
      ) {
        return spec;
      }
    }
  }

  return undefined;
}

function comparePrewarmCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isUnsafePrewarmKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

function isValidPrewarmEliteTrialKind(kind: unknown): kind is EliteTrialKind {
  return kind === 'iron_gauntlet' || kind === 'ember_crucible' || kind === 'echo_duel';
}

function matchesPrewarmEliteTrialPrimaryClan(species: SpeciesDef, kind: EliteTrialKind): boolean {
  if (kind === 'iron_gauntlet') {
    return species.clan === 'seal';
  }
  if (kind === 'ember_crucible') {
    return species.clan === 'ember';
  }
  return species.clan === 'echo';
}

function matchesPrewarmEliteTrialAffinity(species: SpeciesDef, kind: EliteTrialKind): boolean {
  if (kind === 'iron_gauntlet') {
    return species.clan === 'seal' || species.element === 'metal' || species.element === 'earth';
  }
  if (kind === 'ember_crucible') {
    return species.clan === 'ember' || species.element === 'fire';
  }
  return species.clan === 'echo' || species.element === 'metal' || species.element === 'water';
}

function hashPrewarmEncounterSelectionUint32(
  seed: number,
  floor: number,
  encounterId: string,
  tier: string,
): number {
  let h = 0x811c9dc5;
  const mixUint32 = (value: number): void => {
    const u = value >>> 0;
    h = Math.imul(h ^ (u & 0xff), 0x01000193) >>> 0;
    h = Math.imul(h ^ ((u >>> 8) & 0xff), 0x01000193) >>> 0;
    h = Math.imul(h ^ ((u >>> 16) & 0xff), 0x01000193) >>> 0;
    h = Math.imul(h ^ ((u >>> 24) & 0xff), 0x01000193) >>> 0;
  };
  const mixString = (text: string): void => {
    mixUint32(text.length);
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      h = Math.imul(h ^ (code & 0xff), 0x01000193) >>> 0;
      h = Math.imul(h ^ ((code >>> 8) & 0xff), 0x01000193) >>> 0;
    }
  };
  mixUint32(Number.isFinite(seed) ? (seed | 0) >>> 0 : 0);
  mixUint32(Number.isFinite(floor) ? (floor | 0) >>> 0 : 0);
  mixString(encounterId);
  mixString(tier);
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

function safePrewarmReadProp(obj: unknown, key: string): unknown {
  if (obj === null || obj === undefined || typeof obj !== 'object') {
    return undefined;
  }
  try {
    return (obj as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

function safePrewarmReadString(obj: unknown, key: string): string {
  const raw = safePrewarmReadProp(obj, key);
  return typeof raw === 'string' ? raw : '';
}

function safePrewarmBoundedArrayLength(value: unknown, maxLen: number): number {
  try {
    if (!Array.isArray(value)) {
      return -1;
    }
    const rawLen = value.length;
    if (typeof rawLen !== 'number' || !Number.isFinite(rawLen) || rawLen <= 0) {
      return 0;
    }
    return rawLen > maxLen ? maxLen : Math.floor(rawLen);
  } catch {
    return -1;
  }
}

function safePrewarmReadArrayElement(arr: unknown, idx: number): unknown {
  try {
    if (!Object.prototype.hasOwnProperty.call(arr, idx)) {
      return undefined;
    }
    return (arr as readonly unknown[])[idx];
  } catch {
    return undefined;
  }
}

const PREWARM_MAX_CONTENT_SPECIES = 512;
const PREWARM_MAX_CONTENT_ENCOUNTERS = 1024;
const PREWARM_MAX_DUNGEON_ENCOUNTERS = 64;
const PREWARM_MAX_ELITE_TRIALS = 32;
const PREWARM_MAX_COMBATANTS = 16;

function resolvePrewarmEffectiveEncounterFloor(
  floorIndex: number,
  rawEncounters: unknown,
  tierFilter?: EncounterTier,
): number {
  const encLen = safePrewarmBoundedArrayLength(rawEncounters, PREWARM_MAX_CONTENT_ENCOUNTERS);
  let maxEncounterFloor = -Infinity;
  for (let i = 0; i < encLen; i += 1) {
    const entry = safePrewarmReadArrayElement(rawEncounters, i);
    if (entry == null || typeof entry !== 'object') {
      continue;
    }
    let tier: unknown;
    let rawSpeciesId: unknown;
    let weight: unknown;
    let floorMin: unknown;
    let floorMax: unknown;
    try {
      const rec = entry as FloorEncounterEntry;
      tier = rec.tier;
      rawSpeciesId = rec.speciesId;
      weight = rec.weight;
      floorMin = rec.floorMin;
      floorMax = rec.floorMax;
    } catch {
      continue;
    }
    if (tierFilter !== undefined && tier !== tierFilter) {
      continue;
    }
    const speciesId = typeof rawSpeciesId === 'string' ? rawSpeciesId.trim() : '';
    if (
      speciesId.length === 0 ||
      typeof weight !== 'number' ||
      !Number.isFinite(weight) ||
      weight <= 0 ||
      typeof floorMin !== 'number' ||
      !Number.isFinite(floorMin) ||
      typeof floorMax !== 'number' ||
      !Number.isFinite(floorMax)
    ) {
      continue;
    }
    if (floorIndex >= floorMin && floorIndex <= floorMax) {
      return floorIndex;
    }
    if (floorMax > maxEncounterFloor) {
      maxEncounterFloor = floorMax;
    }
  }
  return Number.isFinite(maxEncounterFloor)
    ? Math.min(floorIndex, maxEncounterFloor)
    : floorIndex;
}

function resolveMatchedFloorEncounterDefsForPrewarm(
  leadId: string,
  encounterTier: unknown,
  floor: number,
  effectiveFloor: number,
  rawEncounters: unknown,
): readonly FloorEncounterEntry[] {
  const encLen = safePrewarmBoundedArrayLength(rawEncounters, PREWARM_MAX_CONTENT_ENCOUNTERS);
  if (leadId.length === 0 || encLen <= 0) {
    return [];
  }
  interface ValidatedFloorEncounterRef {
    readonly entry: FloorEncounterEntry;
    readonly tier: unknown;
    readonly floorMin: number;
    readonly floorMax: number;
    readonly hasPartner: boolean;
  }
  const matchingLead: ValidatedFloorEncounterRef[] = [];
  const onFloor: ValidatedFloorEncounterRef[] = [];
  for (let i = 0; i < encLen; i += 1) {
    const raw = safePrewarmReadArrayElement(rawEncounters, i);
    if (raw == null || typeof raw !== 'object') {
      continue;
    }
    let speciesId: unknown;
    let weight: unknown;
    let floorMin: unknown;
    let floorMax: unknown;
    let tier: unknown;
    let partnerSpeciesId: unknown;
    try {
      const rec = raw as FloorEncounterEntry;
      speciesId = rec.speciesId;
      weight = rec.weight;
      floorMin = rec.floorMin;
      floorMax = rec.floorMax;
      tier = rec.tier;
      partnerSpeciesId = rec.partnerSpeciesId;
    } catch {
      continue;
    }
    if (
      typeof speciesId !== 'string' ||
      speciesId.trim() !== leadId ||
      typeof weight !== 'number' ||
      !Number.isFinite(weight) ||
      weight <= 0 ||
      typeof floorMin !== 'number' ||
      !Number.isFinite(floorMin) ||
      typeof floorMax !== 'number' ||
      !Number.isFinite(floorMax)
    ) {
      continue;
    }
    const ref: ValidatedFloorEncounterRef = {
      entry: raw as FloorEncounterEntry,
      tier,
      floorMin,
      floorMax,
      hasPartner: typeof partnerSpeciesId === 'string' && partnerSpeciesId.trim().length > 0,
    };
    matchingLead.push(ref);
    if (floorMin <= effectiveFloor && effectiveFloor <= floorMax) {
      onFloor.push(ref);
    }
  }

  const exact = onFloor.filter((entry) => entry.tier === encounterTier);
  if (exact.length > 0) {
    return exact.map((entry) => entry.entry);
  }

  if (encounterTier === 'boss') {
    const eliteFallback = onFloor.filter((entry) => entry.tier === 'elite');
    if (eliteFallback.length > 0) {
      return eliteFallback.map((entry) => entry.entry);
    }
    const clampedBossFloor = resolvePrewarmEffectiveEncounterFloor(floor, rawEncounters, 'boss');
    if (clampedBossFloor !== effectiveFloor) {
      const clampedBossEntries = matchingLead.filter(
        (entry) =>
          entry.tier === 'boss' &&
          entry.floorMin <= clampedBossFloor &&
          clampedBossFloor <= entry.floorMax,
      );
      if (clampedBossEntries.length > 0) {
        return clampedBossEntries.map((entry) => entry.entry);
      }
    }
    const commonFallback = onFloor.filter((entry) => entry.tier === 'common');
    if (commonFallback.length > 0) {
      return commonFallback.map((entry) => entry.entry);
    }
  }

  return onFloor.filter((entry) => entry.hasPartner).map((entry) => entry.entry);
}

function resolvePrewarmEliteTrialEnemyPair(
  trialId: string,
  trialKind: EliteTrialKind,
  floor: number,
  seed: number,
  effectiveFloor: number,
  rawSpecies: unknown,
  rawEncounters: unknown,
): readonly [string, string] | null {
  const speciesLen = safePrewarmBoundedArrayLength(rawSpecies, PREWARM_MAX_CONTENT_SPECIES);
  const encLen = safePrewarmBoundedArrayLength(rawEncounters, PREWARM_MAX_CONTENT_ENCOUNTERS);
  if (speciesLen <= 0 && encLen <= 0) {
    return PREWARM_ELITE_TRIAL_FALLBACK_PAIRS[trialKind];
  }

  const validSpecies: Array<{ readonly id: string; readonly sp: SpeciesDef }> = [];
  for (let i = 0; i < speciesLen; i += 1) {
    const raw = safePrewarmReadArrayElement(rawSpecies, i);
    if (raw == null || typeof raw !== 'object') {
      continue;
    }
    let id: unknown;
    let clan: unknown;
    let element: unknown;
    let rarity: unknown;
    try {
      const rec = raw as SpeciesDef;
      id = rec.id;
      clan = rec.clan;
      element = rec.element;
      rarity = rec.rarity;
    } catch {
      continue;
    }
    if (typeof id !== 'string') {
      continue;
    }
    const trimmed = id.trim();
    if (trimmed.length === 0 || isUnsafePrewarmKey(trimmed)) {
      continue;
    }
    validSpecies.push({
      id: trimmed,
      sp: { id: trimmed, clan, element, rarity } as SpeciesDef,
    });
  }
  validSpecies.sort((a, b) => comparePrewarmCodeUnits(a.id, b.id));
  const speciesById = new Map<string, SpeciesDef>();
  for (let i = 0; i < validSpecies.length; i += 1) {
    const item = validSpecies[i]!;
    if (!speciesById.has(item.id)) {
      speciesById.set(item.id, item.sp);
    }
  }

  const floorEliteSet = new Set<string>();
  const floorNonBossSet = new Set<string>();
  for (let i = 0; i < encLen; i += 1) {
    const raw = safePrewarmReadArrayElement(rawEncounters, i);
    if (raw == null || typeof raw !== 'object') {
      continue;
    }
    let tier: unknown;
    let floorMin: unknown;
    let floorMax: unknown;
    let speciesId: unknown;
    let weight: unknown;
    try {
      const rec = raw as FloorEncounterEntry;
      tier = rec.tier;
      floorMin = rec.floorMin;
      floorMax = rec.floorMax;
      speciesId = rec.speciesId;
      weight = rec.weight;
    } catch {
      continue;
    }
    if (
      tier === 'boss' ||
      typeof floorMin !== 'number' ||
      typeof floorMax !== 'number' ||
      !Number.isFinite(floorMin) ||
      !Number.isFinite(floorMax) ||
      effectiveFloor < floorMin ||
      effectiveFloor > floorMax ||
      typeof speciesId !== 'string' ||
      typeof weight !== 'number' ||
      !Number.isFinite(weight) ||
      weight <= 0
    ) {
      continue;
    }
    const id = speciesId.trim();
    if (id.length === 0 || isUnsafePrewarmKey(id)) {
      continue;
    }
    const sp = speciesById.get(id);
    if (sp?.rarity === 'boss') {
      continue;
    }
    floorNonBossSet.add(id);
    if (tier === 'elite') {
      floorEliteSet.add(id);
    }
  }

  const floorEliteIds = [...floorEliteSet].sort(comparePrewarmCodeUnits);
  const floorNonBossIds = [...floorNonBossSet].sort(comparePrewarmCodeUnits);
  const allNonBossIds = [...speciesById.entries()]
    .filter(([, sp]) => sp.rarity !== 'boss')
    .map(([id]) => id)
    .sort(comparePrewarmCodeUnits);
  const allSpeciesIds = [...speciesById.keys()].sort(comparePrewarmCodeUnits);

  const filterByPrimaryClan = (ids: readonly string[]): readonly string[] =>
    ids.filter((id) => {
      const sp = speciesById.get(id);
      return sp !== undefined && matchesPrewarmEliteTrialPrimaryClan(sp, trialKind);
    });
  const filterByAffinity = (ids: readonly string[]): readonly string[] =>
    ids.filter((id) => {
      const sp = speciesById.get(id);
      return sp !== undefined && matchesPrewarmEliteTrialAffinity(sp, trialKind);
    });

  const prioritizedPools: readonly (readonly string[])[] = [
    filterByPrimaryClan(floorEliteIds),
    filterByAffinity(floorEliteIds),
    filterByPrimaryClan(floorNonBossIds),
    filterByAffinity(floorNonBossIds),
    floorEliteIds,
    floorNonBossIds,
    filterByPrimaryClan(allNonBossIds),
    filterByAffinity(allNonBossIds),
    allNonBossIds,
    allSpeciesIds,
  ];

  let leadSpeciesId: string | undefined;
  for (const pool of prioritizedPools) {
    if (pool.length > 0) {
      const roll = hashPrewarmEncounterSelectionUint32(seed, floor, `${trialId}:lead`, trialKind);
      leadSpeciesId = pool[roll % pool.length];
      break;
    }
  }
  if (leadSpeciesId === undefined) {
    return PREWARM_ELITE_TRIAL_FALLBACK_PAIRS[trialKind];
  }

  let partnerSpeciesId: string | undefined;
  for (const pool of prioritizedPools) {
    const distinct = pool.filter((id) => id !== leadSpeciesId);
    if (distinct.length > 0) {
      const roll = hashPrewarmEncounterSelectionUint32(
        seed,
        floor,
        `${trialId}:partner`,
        trialKind,
      );
      partnerSpeciesId = distinct[roll % distinct.length];
      break;
    }
  }
  return [leadSpeciesId, partnerSpeciesId ?? leadSpeciesId];
}

/**
 * Collects ONLY the actual species that can appear in battle on the current floor in strict
 * priority order (party -> active battle -> actual floor encounters + matched partners/slots +
 * boss phase summons -> unresolved elite trial pairs) so floor descent prewarm stays bounded
 * strictly below the 32-entry `railSpriteCache` cap without blanket floor-pool scanning.
 */
export function collectFloorPrewarmCreatureSpecs(
  runState: RunState | null,
  fallbackBattleVm: UiViewModel['battle'] | null = null,
  content: ContentPack = CONTENT_PACK,
): CreatureRenderSpec[] {
  const specs: CreatureRenderSpec[] = [];
  const seenSpec = new Set<string>();
  const isDefaultContent = content === CONTENT_PACK;
  const rawContentSpecies = isDefaultContent
    ? CONTENT_PACK.species
    : safePrewarmReadProp(content, 'species');
  const rawContentEncounters = isDefaultContent
    ? CONTENT_PACK.encounters
    : safePrewarmReadProp(content, 'encounters');
  let resolvedVisualContent: ContentPack | undefined = isDefaultContent ? CONTENT_PACK : undefined;
  let visualContentResolved = isDefaultContent;
  const getSafeVisualContent = (): ContentPack | undefined => {
    if (!visualContentResolved) {
      visualContentResolved = true;
      const spLen = safePrewarmBoundedArrayLength(rawContentSpecies, PREWARM_MAX_CONTENT_SPECIES);
      if (spLen >= 0) {
        const safeSpecies: Array<{
          readonly id: string;
          readonly clan: unknown;
          readonly element: unknown;
        }> = [];
        for (let i = 0; i < spLen; i += 1) {
          const item = safePrewarmReadArrayElement(rawContentSpecies, i);
          if (item == null || typeof item !== 'object') {
            continue;
          }
          try {
            const rec = item as {
              readonly id?: unknown;
              readonly clan?: unknown;
              readonly element?: unknown;
            };
            if (typeof rec.id === 'string') {
              safeSpecies.push({ id: rec.id, clan: rec.clan, element: rec.element });
            }
          } catch {
            continue;
          }
        }
        resolvedVisualContent = { species: safeSpecies } as unknown as ContentPack;
      }
    }
    return resolvedVisualContent;
  };

  const addSpeciesSpec = (
    speciesId: unknown,
    facing: 'right' | 'left',
    isBoss = false,
    elementOverride?: ElementId,
  ): void => {
    if (typeof speciesId !== 'string') {
      return;
    }
    const trimmedId = speciesId.trim();
    if (trimmedId.length === 0) {
      return;
    }
    const visual = resolveVisualClanForSpecies(trimmedId, getSafeVisualContent());
    const resolvedElement: ElementId =
      typeof elementOverride === 'string' && isValidElementId(elementOverride)
        ? elementOverride
        : visual.element;
    const key = `${trimmedId}|${visual.clan}|${resolvedElement}|${facing}|${isBoss ? 1 : 0}`;
    if (seenSpec.has(key)) {
      return;
    }
    seenSpec.add(key);
    specs.push({
      speciesId: trimmedId,
      clan: visual.clan,
      element: resolvedElement,
      facing,
      isBoss,
    });
  };

  const addBossPhasePrewarm = (bossSpec: PrewarmBossPhaseSpec | undefined): void => {
    if (bossSpec === undefined) {
      return;
    }
    const summonLen = safePrewarmBoundedArrayLength(
      bossSpec.summonSpeciesIds,
      PREWARM_MAX_COMBATANTS,
    );
    for (let i = 0; i < summonLen; i += 1) {
      const summonSpeciesId = bossSpec.summonSpeciesIds[i];
      if (typeof summonSpeciesId === 'string') {
        addSpeciesSpec(summonSpeciesId, 'left', false);
      }
    }
    const shiftLen = safePrewarmBoundedArrayLength(bossSpec.shiftElements, PREWARM_MAX_COMBATANTS);
    const leadLen = safePrewarmBoundedArrayLength(bossSpec.leadSpeciesIds, PREWARM_MAX_COMBATANTS);
    if (shiftLen > 0 && leadLen > 0) {
      for (let i = 0; i < shiftLen; i += 1) {
        const shiftElement = bossSpec.shiftElements[i];
        for (let j = 0; j < leadLen; j += 1) {
          const leadSpeciesId = bossSpec.leadSpeciesIds[j];
          if (typeof leadSpeciesId === 'string') {
            addSpeciesSpec(leadSpeciesId, 'left', true, shiftElement);
          }
        }
      }
    }
  };

  if (runState != null) {
    const rawFloor = safePrewarmReadProp(runState, 'floor');
    const floor =
      typeof rawFloor === 'number' && Number.isFinite(rawFloor)
        ? Math.max(1, Math.floor(rawFloor))
        : 1;
    const rawSeed = safePrewarmReadProp(runState, 'seed');
    const seed = typeof rawSeed === 'number' && Number.isFinite(rawSeed) ? rawSeed : 0;
    const effectiveFloor = resolvePrewarmEffectiveEncounterFloor(floor, rawContentEncounters);

    // Priority 1: Live party members
    const partyObj = safePrewarmReadProp(runState, 'party');
    const partyMembers = safePrewarmReadProp(partyObj, 'members');
    const partyMembersLen = safePrewarmBoundedArrayLength(partyMembers, PREWARM_MAX_COMBATANTS);
    for (let idx = 0; idx < partyMembersLen; idx += 1) {
      const member = safePrewarmReadArrayElement(partyMembers, idx);
      const memberSpecies = safePrewarmReadString(member, 'speciesId');
      if (memberSpecies.length === 0) {
        continue;
      }
      addSpeciesSpec(memberSpecies, 'right', false);
    }

    // Priority 2: Currently active battle enemies (mid-battle load/restore) + active boss summons
    const battle = safePrewarmReadProp(runState, 'battle');
    const battleEnemies = safePrewarmReadProp(battle, 'enemies');
    const battleEnemiesLen = safePrewarmBoundedArrayLength(battleEnemies, PREWARM_MAX_COMBATANTS);
    if (battle != null && battleEnemiesLen >= 0) {
      const battleIsBoss = safePrewarmReadProp(battle, 'isBoss') === true;
      const bossState = safePrewarmReadProp(battle, 'bossState');
      const rawBossUid = safePrewarmReadProp(bossState, 'bossUid');
      const battleBossUid =
        typeof rawBossUid === 'string' && rawBossUid.length > 0 ? rawBossUid : null;
      let leadEnemySpecies = '';
      let matchedBossSpecies = '';
      for (let idx = 0; idx < battleEnemiesLen; idx += 1) {
        const enemy = safePrewarmReadArrayElement(battleEnemies, idx);
        const speciesId = safePrewarmReadString(enemy, 'speciesId');
        if (speciesId.length === 0) {
          continue;
        }
        if (leadEnemySpecies.length === 0) {
          leadEnemySpecies = speciesId;
        }
        const explicitIsBoss = safePrewarmReadProp(enemy, 'isBoss') === true;
        const enemyUid = safePrewarmReadProp(enemy, 'uid');
        const matchesBossUid = battleBossUid !== null && enemyUid === battleBossUid;
        const enemyIsBoss =
          explicitIsBoss || (battleIsBoss && (battleBossUid !== null ? matchesBossUid : idx === 0));
        if (matchedBossSpecies.length === 0 && (explicitIsBoss || matchesBossUid)) {
          matchedBossSpecies = speciesId;
        }
        const rawElement = safePrewarmReadProp(enemy, 'element');
        const liveElement =
          typeof rawElement === 'string' && isValidElementId(rawElement) ? rawElement : undefined;
        addSpeciesSpec(speciesId, 'left', enemyIsBoss, liveElement);
      }
      if (battleIsBoss) {
        const resolvedLeadSpecies =
          matchedBossSpecies.length > 0 ? matchedBossSpecies : leadEnemySpecies;
        const battleEncounterId = safePrewarmReadString(battle, 'encounterId');
        const bossArchetypeId = safePrewarmReadProp(bossState, 'archetypeId');
        addBossPhasePrewarm(
          resolvePrewarmBossPhaseSpecByArchetypeId(bossArchetypeId) ??
            resolvePrewarmBossPhaseSpec(floor, battleEncounterId, resolvedLeadSpecies),
        );
      }
    }

    const dungeonObj = safePrewarmReadProp(runState, 'dungeon');

    // Priority 3: Actual unresolved floor encounters + matched partner/enemySlots + boss phase summons
    interface SafePrewarmEncounterRef {
      readonly id: string;
      readonly speciesId: string;
      readonly tier: unknown;
    }
    const unresolvedEncounters: SafePrewarmEncounterRef[] = [];
    const dungeonEncounters = safePrewarmReadProp(dungeonObj, 'encounters');
    const dungeonEncountersLen = safePrewarmBoundedArrayLength(
      dungeonEncounters,
      PREWARM_MAX_DUNGEON_ENCOUNTERS,
    );
    for (let idx = 0; idx < dungeonEncountersLen; idx += 1) {
      const enc = safePrewarmReadArrayElement(dungeonEncounters, idx);
      if (enc == null || typeof enc !== 'object') {
        continue;
      }
      let resolved: unknown;
      try {
        resolved = (enc as { readonly resolved?: unknown }).resolved;
      } catch {
        continue;
      }
      if (resolved === true) {
        continue;
      }
      const encSpeciesId = safePrewarmReadProp(enc, 'speciesId');
      if (typeof encSpeciesId !== 'string') {
        continue;
      }
      const encTier = safePrewarmReadProp(enc, 'tier');
      const encId = safePrewarmReadString(enc, 'id');
      unresolvedEncounters.push({ id: encId, speciesId: encSpeciesId, tier: encTier });
      addSpeciesSpec(encSpeciesId, 'left', encTier === 'boss');
    }

    for (let idx = 0; idx < unresolvedEncounters.length; idx += 1) {
      const enc = unresolvedEncounters[idx]!;
      const encIsBoss = enc.tier === 'boss';
      const leadId = enc.speciesId.trim();
      const matchedDefs = resolveMatchedFloorEncounterDefsForPrewarm(
        leadId,
        enc.tier,
        floor,
        effectiveFloor,
        rawContentEncounters,
      );
      for (let d = 0; d < matchedDefs.length; d += 1) {
        const encDef = matchedDefs[d]!;
        const partnerSpeciesId = safePrewarmReadString(encDef, 'partnerSpeciesId');
        if (partnerSpeciesId.length > 0) {
          addSpeciesSpec(partnerSpeciesId, 'left', false);
        }
        const rawEnemySlots = safePrewarmReadProp(encDef, 'enemySlots');
        const enemySlotsLen = safePrewarmBoundedArrayLength(rawEnemySlots, PREWARM_MAX_COMBATANTS);
        for (let s = 0; s < enemySlotsLen; s += 1) {
          const slot = safePrewarmReadArrayElement(rawEnemySlots, s);
          const slotSpeciesId = safePrewarmReadString(slot, 'speciesId');
          if (slotSpeciesId.length === 0) {
            continue;
          }
          const slotIsBoss = encIsBoss && slotSpeciesId.trim() === leadId;
          addSpeciesSpec(slotSpeciesId, 'left', slotIsBoss);
        }
        if (encIsBoss) {
          const defEncounterId = safePrewarmReadString(encDef, 'encounterId');
          addBossPhasePrewarm(resolvePrewarmBossPhaseSpec(floor, defEncounterId, leadId));
        }
      }
      if (encIsBoss) {
        addBossPhasePrewarm(resolvePrewarmBossPhaseSpec(floor, enc.id, leadId));
        addBossPhasePrewarm(resolvePrewarmBossPhaseSpec(floor, '', leadId));
      }
    }

    // Priority 4: Unresolved elite trials (exact deterministic pair per trial)
    const dungeonEliteTrials = safePrewarmReadProp(dungeonObj, 'eliteTrials');
    const dungeonEliteTrialsLen = safePrewarmBoundedArrayLength(
      dungeonEliteTrials,
      PREWARM_MAX_ELITE_TRIALS,
    );
    for (let idx = 0; idx < dungeonEliteTrialsLen; idx += 1) {
      const trial = safePrewarmReadArrayElement(dungeonEliteTrials, idx);
      if (trial == null || typeof trial !== 'object') {
        continue;
      }
      let resolved: unknown;
      try {
        resolved = (trial as { readonly resolved?: unknown }).resolved;
      } catch {
        continue;
      }
      if (resolved === true) {
        continue;
      }
      const trialId = safePrewarmReadProp(trial, 'id');
      const trialKind = safePrewarmReadProp(trial, 'kind');
      if (typeof trialId !== 'string' || !isValidPrewarmEliteTrialKind(trialKind)) {
        continue;
      }
      const pair = resolvePrewarmEliteTrialEnemyPair(
        trialId,
        trialKind,
        floor,
        seed,
        effectiveFloor,
        rawContentSpecies,
        rawContentEncounters,
      );
      if (pair !== null) {
        addSpeciesSpec(pair[0], 'left', false);
        addSpeciesSpec(pair[1], 'left', false);
      }
    }
  } else if (fallbackBattleVm != null) {
    const fallbackAllies = safePrewarmReadProp(fallbackBattleVm, 'allies');
    const fallbackAlliesLen = safePrewarmBoundedArrayLength(
      fallbackAllies,
      PREWARM_MAX_COMBATANTS,
    );
    for (let idx = 0; idx < fallbackAlliesLen; idx += 1) {
      const ally = safePrewarmReadArrayElement(fallbackAllies, idx);
      const allySpecies = safePrewarmReadString(ally, 'speciesId');
      if (allySpecies.length > 0) {
        addSpeciesSpec(allySpecies, 'right', false);
      }
    }
    const fallbackFoes = safePrewarmReadProp(fallbackBattleVm, 'foes');
    const fallbackFoesLen = safePrewarmBoundedArrayLength(fallbackFoes, PREWARM_MAX_COMBATANTS);
    for (let idx = 0; idx < fallbackFoesLen; idx += 1) {
      const foe = safePrewarmReadArrayElement(fallbackFoes, idx);
      const foeSpecies = safePrewarmReadString(foe, 'speciesId');
      if (foeSpecies.length > 0) {
        const rawFoeElement = safePrewarmReadProp(foe, 'element');
        const foeElement =
          typeof rawFoeElement === 'string' && isValidElementId(rawFoeElement)
            ? rawFoeElement
            : undefined;
        const foeIsBoss = Boolean(safePrewarmReadProp(foe, 'isBoss'));
        addSpeciesSpec(foeSpecies, 'left', foeIsBoss, foeElement);
      }
    }
  }

  return specs;
}

export function normalizeMetaProgressCodexForPack(
  meta: MetaProgress,
  authoritativeTotal: number,
): MetaProgress {
  const codex = meta.codex;
  if (!Number.isSafeInteger(authoritativeTotal) || authoritativeTotal < 1 || codex == null) {
    return meta;
  }
  const pacted =
    typeof codex.pactedSpeciesCount === 'number' &&
    Number.isSafeInteger(codex.pactedSpeciesCount) &&
    codex.pactedSpeciesCount >= 0
      ? codex.pactedSpeciesCount
      : 0;
  const prevTotal =
    typeof codex.totalSpeciesCount === 'number' &&
    Number.isSafeInteger(codex.totalSpeciesCount) &&
    codex.totalSpeciesCount >= 0
      ? codex.totalSpeciesCount
      : 0;
  const totalSpeciesCount = Math.max(prevTotal, authoritativeTotal, pacted);
  const globalBonusBp =
    totalSpeciesCount > 0 ? Math.min(1000, Math.floor((pacted * 1000) / totalSpeciesCount)) : 0;
  if (codex.totalSpeciesCount === totalSpeciesCount && codex.globalBonusBp === globalBonusBp) {
    return meta;
  }
  return {
    ...meta,
    codex: {
      ...codex,
      totalSpeciesCount,
      globalBonusBp,
    },
  };
}

export function getActiveHaloTextAtlas(): HaloTextAtlas | null {
  return activeHaloTextAtlas;
}

export function getActiveHaloTextAtlasCtx(): CanvasRenderingContext2D | null {
  return activeHaloTextAtlasCtx;
}

export function setActiveHaloTextAtlasState(
  atlas: HaloTextAtlas | null,
  ctx: CanvasRenderingContext2D | null,
): void {
  activeHaloTextAtlas = atlas;
  activeHaloTextAtlasCtx = ctx;
}

export function isExploreAutoWalkStepBlockedByHazard(
  dungeon: DungeonFloor,
  nextX: number,
  nextY: number,
  isFinalStep: boolean,
  destHadVisibleTrap: boolean,
  destEncounterId: string | null | undefined,
  rawAllowedSurgeTurn: number | null | undefined,
  corrodeTide?: ExploreAutoWalkCorrodeTideLike | null,
  floorThemeTurn?: number,
  trapMode = true,
): boolean {
  if (
    dungeon == null ||
    typeof dungeon !== 'object' ||
    !Number.isInteger(dungeon.width) ||
    !Number.isInteger(dungeon.height) ||
    dungeon.width <= 0 ||
    dungeon.height <= 0 ||
    !Array.isArray(dungeon.tiles) ||
    !Array.isArray(dungeon.explored) ||
    !Number.isInteger(nextX) ||
    !Number.isInteger(nextY) ||
    nextX < 0 ||
    nextX >= dungeon.width ||
    nextY < 0 ||
    nextY >= dungeon.height
  ) {
    return true;
  }
  const idx = nextY * dungeon.width + nextX;
  if (
    idx < 0 ||
    idx >= dungeon.tiles.length ||
    idx >= dungeon.explored.length ||
    !isWalkableExploreTileKind(dungeon.tiles[idx]) ||
    dungeon.explored[idx] !== true
  ) {
    return true;
  }
  if (trapMode !== false && Array.isArray(dungeon.traps)) {
    for (let i = 0; i < dungeon.traps.length; i += 1) {
      const trap = dungeon.traps[i];
      if (
        trap != null &&
        trap.triggered !== true &&
        trap.disarmed !== true &&
        trap.visible !== false &&
        trap.pos != null &&
        trap.pos.x === nextX &&
        trap.pos.y === nextY
      ) {
        if (!isFinalStep || destHadVisibleTrap !== true) {
          return true;
        }
      }
    }
  }
  const hasVisibleMask = Array.isArray(dungeon.visible);
  if (hasVisibleMask && Array.isArray(dungeon.encounters)) {
    const visibleMask = dungeon.visible;
    const allowedDestEncounterId =
      typeof destEncounterId === 'string' &&
      destEncounterId.length > 0
        ? destEncounterId
        : null;
    for (let i = 0; i < dungeon.encounters.length; i += 1) {
      const enc: EncounterNode | null | undefined = dungeon.encounters[i];
      if (
        enc == null ||
        enc.resolved === true ||
        enc.pos == null ||
        !Number.isInteger(enc.pos.x) ||
        !Number.isInteger(enc.pos.y) ||
        enc.pos.x < 0 ||
        enc.pos.x >= dungeon.width ||
        enc.pos.y < 0 ||
        enc.pos.y >= dungeon.height
      ) {
        continue;
      }
      const encIdx = enc.pos.y * dungeon.width + enc.pos.x;
      if (visibleMask[encIdx] !== true) {
        continue;
      }
      if (getExploreEncounterDisengageGraceSteps(enc) >= 2) {
        continue;
      }
      const sameTile = enc.pos.x === nextX && enc.pos.y === nextY;
      if (sameTile) {
        if (
          !isFinalStep ||
          allowedDestEncounterId === null ||
          typeof enc.id !== 'string' ||
          enc.id !== allowedDestEncounterId
        ) {
          return true;
        }
        continue;
      }
      if (
        enc.aiState === 'chasing' &&
        Math.abs(enc.pos.x - nextX) + Math.abs(enc.pos.y - nextY) <= 1
      ) {
        return true;
      }
    }
  }
  if (
    corrodeTide != null &&
    typeof corrodeTide === 'object' &&
    Array.isArray(corrodeTide.floodedMask) &&
    corrodeTide.floodedMask[idx] === true &&
    willCorrodeTideSurgeOnNextStep(corrodeTide, floorThemeTurn)
  ) {
    const currentCorrodeTurn = resolveExploreCorrodeTideCurrentTurn(corrodeTide, floorThemeTurn);
    const nextArrivalTurn =
      currentCorrodeTurn !== null && Number.isSafeInteger(currentCorrodeTurn + 1)
        ? currentCorrodeTurn + 1
        : null;
    const allowedSurgeTurn =
      typeof rawAllowedSurgeTurn === 'number' &&
      Number.isSafeInteger(rawAllowedSurgeTurn) &&
      rawAllowedSurgeTurn >= 0
        ? rawAllowedSurgeTurn
        : null;
    if (!isFinalStep || allowedSurgeTurn === null || nextArrivalTurn !== allowedSurgeTurn) {
      return true;
    }
  }
  return false;
}

export function drawExploreSanctuaryHearths(
  ctx: CanvasRenderingContext2D,
  dungeon: DungeonFloor,
  metrics: ViewportMetrics,
  animTime: number,
  sanctuaryMode: boolean,
  calm: boolean,
): void {
  if (sanctuaryMode !== true) {
    return;
  }
  const sanctuaries = dungeon.sanctuaries;
  if (!Array.isArray(sanctuaries) || sanctuaries.length === 0) {
    return;
  }
  const visibleArr = Array.isArray(dungeon.visible) ? dungeon.visible : null;
  const exploredArr = Array.isArray(dungeon.explored) ? dungeon.explored : null;
  if (
    (visibleArr === null && exploredArr === null) ||
    !Number.isInteger(dungeon.width) ||
    !Number.isInteger(dungeon.height) ||
    dungeon.width <= 0 ||
    dungeon.height <= 0
  ) {
    return;
  }
  const { tileSize, originX, originY } = metrics;
  if (
    !Number.isFinite(tileSize) ||
    tileSize <= 0 ||
    !Number.isFinite(originX) ||
    !Number.isFinite(originY)
  ) {
    return;
  }
  const safeTime = Number.isFinite(animTime) ? animTime : 0;
  
  const pulse = calm ? 0.5 : 0.5 + 0.5 * Math.sin(safeTime * 2.8);

  ctx.save();
  try {
    for (const sanctuary of sanctuaries) {
      if (
        sanctuary == null ||
        !isInBoundsGridPoint(sanctuary.pos, dungeon.width, dungeon.height)
      ) {
        continue;
      }
      const idx = sanctuary.pos.y * dungeon.width + sanctuary.pos.x;
      const vis = visibleArr !== null && visibleArr[idx] === true;
      const exp = exploredArr !== null && exploredArr[idx] === true;
      if (!vis && !exp) {
        continue;
      }
      const cx = originX + (sanctuary.pos.x + 0.5) * tileSize;
      const cy = originY + (sanctuary.pos.y + 0.5) * tileSize;

      if (!sanctuary.used) {
        if (vis) {
          // Zero-allocation concentric teal-jade lantern glow around unused sanctuary hearth
          const auraR = tileSize * (0.48 + 0.04 * pulse);
          ctx.fillStyle = withAlpha(PALETTE.allyTeal, 0.1 + 0.06 * pulse);
          ctx.beginPath();
          ctx.arc(cx, cy, auraR, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = withAlpha(PALETTE.jadeBright, 0.1 + 0.05 * pulse);
          ctx.beginPath();
          ctx.arc(cx, cy, tileSize * 0.34, 0, Math.PI * 2);
          ctx.fill();

          ctx.strokeStyle = withAlpha(PALETTE.jadeBright, 0.7 + 0.24 * pulse);
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.arc(cx, cy, tileSize * (0.4 + 0.025 * pulse), 0, Math.PI * 2);
          ctx.stroke();

          ctx.strokeStyle = withAlpha(PALETTE.allyTeal, 0.85);
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          ctx.arc(cx, cy, tileSize * 0.31, 0, Math.PI * 2);
          ctx.stroke();
        } else {
          ctx.strokeStyle = withAlpha(PALETTE.allyTeal, 0.58);
          ctx.lineWidth = 1.3;
          ctx.beginPath();
          ctx.arc(cx, cy, tileSize * 0.36, 0, Math.PI * 2);
          ctx.stroke();
        }
      } else {
        // Spent hearth: dimmed ash ring + high-contrast center ember pip (>= 3.8:1 across 1F–5F & CVD)
        const ashAlpha = vis ? 0.72 : 0.62;
        ctx.fillStyle = withAlpha(PALETTE.inkDeep, ashAlpha * 0.6);
        ctx.beginPath();
        ctx.arc(cx, cy, tileSize * 0.28, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = withAlpha(PALETTE.textMuted, ashAlpha);
        ctx.lineWidth = 1.5;
        safeSetLineDash(ctx, DASH_SANCTUARY_SPENT);
        ctx.beginPath();
        ctx.arc(cx, cy, tileSize * 0.3, 0, Math.PI * 2);
        ctx.stroke();
        safeSetLineDash(ctx, DASH_EMPTY);

        const pipR = Math.max(2, tileSize * 0.06);
        ctx.fillStyle = withAlpha(PALETTE.inkDeep, 0.88);
        ctx.beginPath();
        ctx.arc(cx, cy, pipR + 1, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = withAlpha(PALETTE.textMuted, vis ? 0.88 : 0.78);
        ctx.beginPath();
        ctx.arc(cx, cy, pipR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } finally {
    safeSetLineDash(ctx, DASH_EMPTY);
    ctx.restore();
  }
}

export function drawExploreVaultLandmark(
  ctx: CanvasRenderingContext2D,
  dungeon: DungeonFloor,
  metrics: ViewportMetrics,
  animTime: number,
  vaultMode: boolean,
  calm: boolean,
): void {
  if (vaultMode !== true) {
    return;
  }
  const vaults = dungeon.vaults;
  if (!Array.isArray(vaults) || vaults.length === 0) {
    return;
  }
  const visibleArr = Array.isArray(dungeon.visible) ? dungeon.visible : null;
  const exploredArr = Array.isArray(dungeon.explored) ? dungeon.explored : null;
  if (
    (visibleArr === null && exploredArr === null) ||
    !Number.isInteger(dungeon.width) ||
    !Number.isInteger(dungeon.height) ||
    dungeon.width <= 0 ||
    dungeon.height <= 0
  ) {
    return;
  }
  const { tileSize, originX, originY } = metrics;
  if (
    !Number.isFinite(tileSize) ||
    tileSize <= 0 ||
    !Number.isFinite(originX) ||
    !Number.isFinite(originY)
  ) {
    return;
  }
  const safeTime = Number.isFinite(animTime) ? animTime : 0;
  
  const pulse = calm ? 0.5 : 0.5 + 0.5 * Math.sin(safeTime * 2.6);

  ctx.save();
  try {
    ctx.lineCap = 'square';
    ctx.lineJoin = 'miter';
    safeSetLineDash(ctx, DASH_EMPTY);

    for (const vault of vaults) {
      if (vault == null || !isInBoundsGridPoint(vault.pos, dungeon.width, dungeon.height)) {
        continue;
      }
      const idx = vault.pos.y * dungeon.width + vault.pos.x;
      const vis = visibleArr !== null && visibleArr[idx] === true;
      const exp = exploredArr !== null && exploredArr[idx] === true;
      if (!vis && !exp) {
        continue;
      }
      const cx = originX + (vault.pos.x + 0.5) * tileSize;
      const cy = originY + (vault.pos.y + 0.5) * tileSize;
      if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
        continue;
      }

      if (!vault.opened) {
        const ringR = tileSize * (0.41 + 0.02 * pulse);
        const halfW = tileSize * 0.27;
        const lidTopW = tileSize * 0.2;
        const topY = cy - tileSize * 0.21;
        const shoulderY = cy - tileSize * 0.1;
        const seamY = cy - tileSize * 0.01;
        const botY = cy + tileSize * 0.21;

        if (vis) {
          // Subtle warm amber lantern aura (zero allocations)
          ctx.fillStyle = withAlpha(PALETTE.amberPrimary, 0.12 + 0.06 * pulse);
          ctx.beginPath();
          ctx.arc(cx, cy, tileSize * (0.48 + 0.03 * pulse), 0, Math.PI * 2);
          ctx.fill();

          // Outer jade seal ring (>= 6.5:1 across Normal/Protanopia/Deuteranopia)
          ctx.strokeStyle = withAlpha(PALETTE.jadeBright, 0.78 + 0.2 * pulse);
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
          ctx.stroke();
        } else {
          ctx.strokeStyle = withAlpha(PALETTE.jadeBright, 0.72);
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(cx, cy, tileSize * 0.39, 0, Math.PI * 2);
          ctx.stroke();
        }

        // Bronze sealed treasure coffer silhouette
        ctx.fillStyle = PALETTE.inkDeep;
        ctx.beginPath();
        ctx.moveTo(cx - halfW, shoulderY);
        ctx.lineTo(cx - lidTopW, topY);
        ctx.lineTo(cx + lidTopW, topY);
        ctx.lineTo(cx + halfW, shoulderY);
        ctx.lineTo(cx + halfW, botY);
        ctx.lineTo(cx - halfW, botY);
        ctx.closePath();
        ctx.fill();

        ctx.strokeStyle = vis ? PALETTE.amberBright : withAlpha(PALETTE.amberBright, 0.82);
        ctx.lineWidth = 1.9;
        ctx.stroke();

        // Horizontal lid seam + twin vertical bronze clasp straps
        const strapX = halfW * 0.46;
        ctx.strokeStyle = vis ? PALETTE.amberPrimary : withAlpha(PALETTE.amberPrimary, 0.8);
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(cx - halfW, seamY);
        ctx.lineTo(cx + halfW, seamY);
        ctx.moveTo(cx - strapX, shoulderY);
        ctx.lineTo(cx - strapX, botY);
        ctx.moveTo(cx + strapX, shoulderY);
        ctx.lineTo(cx + strapX, botY);
        ctx.stroke();

        // Central jade seal diamond clasp
        const sealR = Math.max(3, tileSize * 0.095);
        ctx.fillStyle = vis ? PALETTE.jadeBright : withAlpha(PALETTE.jadeBright, 0.82);
        ctx.beginPath();
        ctx.moveTo(cx, seamY - sealR);
        ctx.lineTo(cx + sealR * 0.88, seamY);
        ctx.lineTo(cx, seamY + sealR);
        ctx.lineTo(cx - sealR * 0.88, seamY);
        ctx.closePath();
        ctx.fill();
      } else {
        // Opened vault: subdued unsealed bronze stone plinth (>= 3.0:1 across Normal/Protanopia/Deuteranopia)
        const plinthAlpha = vis ? 0.88 : 0.78;
        const baseW = tileSize * 0.25;
        const baseH = tileSize * 0.16;

        ctx.strokeStyle = withAlpha(PALETTE.textMuted, plinthAlpha);
        ctx.lineWidth = 1.4;
        safeSetLineDash(ctx, DASH_VAULT_OPENED);
        ctx.beginPath();
        ctx.arc(cx, cy, tileSize * 0.34, 0, Math.PI * 2);
        ctx.stroke();
        safeSetLineDash(ctx, DASH_EMPTY);

        ctx.fillStyle = PALETTE.inkDeep;
        ctx.fillRect(cx - baseW, cy - baseH * 0.35, baseW * 2, baseH * 1.45);
        ctx.strokeStyle = withAlpha(PALETTE.textMuted, plinthAlpha);
        ctx.lineWidth = 1.6;
        ctx.strokeRect(cx - baseW, cy - baseH * 0.35, baseW * 2, baseH * 1.45);

        // Unsealed tilted bronze lid rim resting behind the open cavity
        ctx.strokeStyle = withAlpha(PALETTE.elEarth, plinthAlpha);
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(cx - baseW * 0.92, cy - baseH * 0.55);
        ctx.lineTo(cx + baseW * 0.78, cy - baseH * 1.25);
        ctx.stroke();
      }
    }
  } finally {
    safeSetLineDash(ctx, DASH_EMPTY);
    ctx.restore();
  }
}

export function drawExploreEliteTrialLandmark(
  ctx: CanvasRenderingContext2D,
  dungeon: DungeonFloor,
  metrics: ViewportMetrics,
  animTime: number,
  eliteTrialMode: boolean,
  calm: boolean,
): void {
  if (eliteTrialMode !== true) {
    return;
  }
  const trials = dungeon.eliteTrials;
  if (!Array.isArray(trials) || trials.length === 0) {
    return;
  }
  const visibleArr = Array.isArray(dungeon.visible) ? dungeon.visible : null;
  const exploredArr = Array.isArray(dungeon.explored) ? dungeon.explored : null;
  if (
    (visibleArr === null && exploredArr === null) ||
    !Number.isInteger(dungeon.width) ||
    !Number.isInteger(dungeon.height) ||
    dungeon.width <= 0 ||
    dungeon.height <= 0
  ) {
    return;
  }
  const { tileSize, originX, originY } = metrics;
  if (
    !Number.isFinite(tileSize) ||
    tileSize <= 0 ||
    !Number.isFinite(originX) ||
    !Number.isFinite(originY)
  ) {
    return;
  }
  
  const safeTime = Number.isFinite(animTime) ? animTime : 0;
  const pulse = calm ? 0.5 : 0.5 + 0.5 * Math.sin(safeTime * 2.5);

  ctx.save();
  try {
    safeSetLineDash(ctx, DASH_EMPTY);
    for (let i = 0; i < trials.length; i += 1) {
      const trial: EliteTrialNode | undefined = trials[i];
      if (trial == null || !isInBoundsGridPoint(trial.pos, dungeon.width, dungeon.height)) {
        continue;
      }
      const tx: number = trial.pos.x;
      const ty: number = trial.pos.y;
      const idx = ty * dungeon.width + tx;
      const vis = visibleArr !== null && visibleArr[idx] === true;
      const exp = exploredArr !== null && exploredArr[idx] === true;
      if (!vis && !exp) {
        continue;
      }
      const cx = originX + (tx + 0.5) * tileSize;
      const cy = originY + (ty + 0.5) * tileSize;
      if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
        continue;
      }
      const outerR = tileSize * (trial.resolved ? 0.34 : 0.42 + (vis ? 0.02 * pulse : 0));
      const innerR = tileSize * 0.24;
      const accentColor = trial.resolved ? PALETTE.textMuted : PALETTE.dangerCoral;
      const innerColor = trial.resolved ? PALETTE.textMuted : PALETTE.amberPrimary;

      if (!trial.resolved && vis) {
        ctx.fillStyle = withAlpha(PALETTE.dangerCoral, 0.1 + 0.05 * pulse);
        ctx.beginPath();
        ctx.arc(cx, cy, tileSize * (0.46 + 0.02 * pulse), 0, Math.PI * 2);
        ctx.fill();
      }

      // Crisp dark-ink backed diamond crest for Elite Trial Chamber
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, 0.92);
      ctx.lineWidth = 3.8;
      ctx.beginPath();
      ctx.moveTo(cx, cy - outerR);
      ctx.lineTo(cx + outerR, cy);
      ctx.lineTo(cx, cy + outerR);
      ctx.lineTo(cx - outerR, cy);
      ctx.closePath();
      ctx.stroke();

      ctx.strokeStyle = withAlpha(accentColor, trial.resolved ? 0.48 : vis ? 0.85 + 0.14 * pulse : 0.6);
      ctx.lineWidth = 1.9;
      ctx.beginPath();
      ctx.moveTo(cx, cy - outerR);
      ctx.lineTo(cx + outerR, cy);
      ctx.lineTo(cx, cy + outerR);
      ctx.lineTo(cx - outerR, cy);
      ctx.closePath();
      ctx.stroke();

      ctx.strokeStyle = withAlpha(innerColor, trial.resolved ? 0.4 : vis ? 0.92 : 0.55);
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(cx, cy - innerR);
      ctx.lineTo(cx + innerR, cy);
      ctx.lineTo(cx, cy + innerR);
      ctx.lineTo(cx - innerR, cy);
      ctx.closePath();
      ctx.stroke();
    }
  } finally {
    safeSetLineDash(ctx, DASH_EMPTY);
    ctx.restore();
  }
}

export function drawExploreTrapLandmark(
  ctx: CanvasRenderingContext2D,
  dungeon: DungeonFloor,
  metrics: ViewportMetrics,
  animTime: number,
  trapMode: boolean,
  calm: boolean,
): void {
  if (trapMode !== true) {
    return;
  }
  const traps = dungeon.traps;
  if (!Array.isArray(traps) || traps.length === 0) {
    return;
  }
  const visibleArr = Array.isArray(dungeon.visible) ? dungeon.visible : null;
  const exploredArr = Array.isArray(dungeon.explored) ? dungeon.explored : null;
  if (
    (visibleArr === null && exploredArr === null) ||
    !Number.isInteger(dungeon.width) ||
    !Number.isInteger(dungeon.height) ||
    dungeon.width <= 0 ||
    dungeon.height <= 0
  ) {
    return;
  }
  const { tileSize, originX, originY } = metrics;
  if (
    !Number.isFinite(tileSize) ||
    tileSize <= 0 ||
    !Number.isFinite(originX) ||
    !Number.isFinite(originY)
  ) {
    return;
  }
  const safeTime = Number.isFinite(animTime) ? animTime : 0;
  
  const pulse = calm ? 0.5 : 0.5 + 0.5 * Math.sin(safeTime * 3.1);

  ctx.save();
  try {
    ctx.lineCap = 'square';
    ctx.lineJoin = 'miter';
    safeSetLineDash(ctx, DASH_EMPTY);

    for (let i = 0; i < traps.length; i += 1) {
      const trap: TrapNode | null | undefined = traps[i];
      if (
        trap == null ||
        trap.visible === false ||
        !isInBoundsGridPoint(trap.pos, dungeon.width, dungeon.height)
      ) {
        continue;
      }
      const tx: number = trap.pos.x;
      const ty: number = trap.pos.y;
      const idx = ty * dungeon.width + tx;
      const vis = visibleArr !== null && visibleArr[idx] === true;
      const exp = exploredArr !== null && exploredArr[idx] === true;
      if (!vis && !exp) {
        continue;
      }
      const cx = originX + (tx + 0.5) * tileSize;
      const cy = originY + (ty + 0.5) * tileSize;
      if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
        continue;
      }

      if (trap.triggered === true || trap.disarmed === true) {
        // Triggered / disarmed spent plate: flattened darkened plate with muted borderStrong rim & recessed cross slot (>= 3.0:1 across 1F-5F & CVD)
        const half = tileSize * 0.25;
        const cham = tileSize * 0.06;
        const rimColor = vis ? PALETTE.borderStrong : withAlpha(PALETTE.borderStrong, 0.88);
        const slotColor = vis
          ? withAlpha(PALETTE.borderStrong, 0.92)
          : withAlpha(PALETTE.borderStrong, 0.88);

        ctx.fillStyle = PALETTE.inkDeep;
        ctx.beginPath();
        ctx.moveTo(cx - half + cham, cy - half);
        ctx.lineTo(cx + half - cham, cy - half);
        ctx.lineTo(cx + half, cy - half + cham);
        ctx.lineTo(cx + half, cy + half - cham);
        ctx.lineTo(cx + half - cham, cy + half);
        ctx.lineTo(cx - half + cham, cy + half);
        ctx.lineTo(cx - half, cy + half - cham);
        ctx.lineTo(cx - half, cy - half + cham);
        ctx.closePath();
        ctx.fill();

        ctx.strokeStyle = rimColor;
        ctx.lineWidth = 1.4;
        ctx.stroke();

        // Recessed spent cross slot
        const arm = half * 0.56;
        ctx.strokeStyle = slotColor;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(cx - arm, cy);
        ctx.lineTo(cx + arm, cy);
        ctx.moveTo(cx, cy - arm);
        ctx.lineTo(cx, cy + arm);
        ctx.stroke();
        continue;
      }

      if (trap.kind === 'spike_plate') {
        // 断刃石板: chamfered dark slate iron plate + twin opposing jagged steel-coral blade wedges + textPrimary edge glint
        const half = tileSize * 0.3;
        const cham = tileSize * 0.075;
        const coralColor = vis ? PALETTE.dangerCoral : withAlpha(PALETTE.dangerCoral, 0.86);
        const glintColor = vis ? PALETTE.textPrimary : withAlpha(PALETTE.textPrimary, 0.86);

        ctx.fillStyle = PALETTE.inkDeep;
        ctx.beginPath();
        ctx.moveTo(cx - half + cham, cy - half);
        ctx.lineTo(cx + half - cham, cy - half);
        ctx.lineTo(cx + half, cy - half + cham);
        ctx.lineTo(cx + half, cy + half - cham);
        ctx.lineTo(cx + half - cham, cy + half);
        ctx.lineTo(cx - half + cham, cy + half);
        ctx.lineTo(cx - half, cy + half - cham);
        ctx.lineTo(cx - half, cy - half + cham);
        ctx.closePath();
        ctx.fill();

        ctx.strokeStyle = coralColor;
        ctx.lineWidth = 1.8;
        ctx.stroke();

        // Recessed center pressure seam
        ctx.strokeStyle = vis ? PALETTE.borderStrong : withAlpha(PALETTE.borderStrong, 0.88);
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(cx, cy - half * 0.72);
        ctx.lineTo(cx, cy + half * 0.72);
        ctx.stroke();

        // Twin opposing jagged steel-coral blade wedges (left & right inward teeth)
        const outerX = half * 0.78;
        const tipX = half * 0.14;
        const midX = half * 0.44;
        const topY = half * 0.62;
        const midToothY = half * 0.24;

        ctx.fillStyle = coralColor;
        ctx.beginPath();
        // Left jagged double-tooth blade
        ctx.moveTo(cx - outerX, cy - topY);
        ctx.lineTo(cx - tipX, cy - midToothY);
        ctx.lineTo(cx - midX, cy);
        ctx.lineTo(cx - tipX, cy + midToothY);
        ctx.lineTo(cx - outerX, cy + topY);
        ctx.closePath();
        // Right jagged double-tooth blade
        ctx.moveTo(cx + outerX, cy - topY);
        ctx.lineTo(cx + tipX, cy - midToothY);
        ctx.lineTo(cx + midX, cy);
        ctx.lineTo(cx + tipX, cy + midToothY);
        ctx.lineTo(cx + outerX, cy + topY);
        ctx.closePath();
        ctx.fill();

        // Crisp steel edge glint along inward cutting edges
        ctx.strokeStyle = glintColor;
        ctx.lineWidth = 1.35;
        ctx.beginPath();
        ctx.moveTo(cx - outerX * 0.88, cy - topY * 0.86);
        ctx.lineTo(cx - tipX, cy - midToothY);
        ctx.lineTo(cx - midX, cy);
        ctx.lineTo(cx - tipX, cy + midToothY);
        ctx.moveTo(cx + outerX * 0.88, cy - topY * 0.86);
        ctx.lineTo(cx + tipX, cy - midToothY);
        ctx.lineTo(cx + midX, cy);
        ctx.lineTo(cx + tipX, cy + midToothY);
        ctx.stroke();
      } else if (trap.kind === 'ember_vent') {
        // 余烬风口: recessed bronze vent grill with 3 glowing warm-amber vent slots (deterministic breathing under full motion, static under reduced motion)
        const outerR = tileSize * 0.31;
        const rimColor = vis ? PALETTE.amberPrimary : withAlpha(PALETTE.amberPrimary, 0.86);
        const slotBaseColor = vis ? PALETTE.amberPrimary : withAlpha(PALETTE.amberPrimary, 0.86);
        const slotCoreColor = vis
          ? withAlpha(PALETTE.amberBright, 0.86 + 0.14 * pulse)
          : withAlpha(PALETTE.amberBright, 0.86);

        if (vis) {
          ctx.fillStyle = withAlpha(PALETTE.amberPrimary, 0.11 + 0.08 * pulse);
          ctx.beginPath();
          ctx.arc(cx, cy, tileSize * (0.4 + 0.03 * pulse), 0, Math.PI * 2);
          ctx.fill();
        }

        // Recessed circular bronze vent housing
        ctx.fillStyle = PALETTE.inkDeep;
        ctx.beginPath();
        ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = rimColor;
        ctx.lineWidth = 1.9;
        ctx.stroke();

        // 3 glowing warm-amber horizontal vent slots
        const slotH = Math.max(2.4, tileSize * 0.072);
        const coreH = Math.max(1.2, slotH * 0.48);
        const slotGap = tileSize * 0.145;
        for (let s = -1; s <= 1; s += 1) {
          const sy = cy + s * slotGap;
          const halfLen = s === 0 ? outerR * 0.66 : outerR * 0.5;
          ctx.fillStyle = slotBaseColor;
          ctx.fillRect(cx - halfLen, sy - slotH * 0.5, halfLen * 2, slotH);
          ctx.fillStyle = slotCoreColor;
          ctx.fillRect(cx - halfLen * 0.82, sy - coreH * 0.5, halfLen * 1.64, coreH);
        }
      } else {
        // 蚀雾机关 (corrode_snare): concentric stone snare ring with jade-violet tension filaments & inner core
        const outerR = tileSize * 0.31;
        const innerR = tileSize * 0.155;
        const jadeColor = vis ? PALETTE.jadeBright : withAlpha(PALETTE.jadeBright, 0.86);
        const violetColor = vis ? PALETTE.weaknessViolet : withAlpha(PALETTE.weaknessViolet, 0.86);

        if (vis) {
          ctx.fillStyle = withAlpha(PALETTE.jadeBright, 0.08 + 0.05 * pulse);
          ctx.beginPath();
          ctx.arc(cx, cy, tileSize * (0.39 + 0.02 * pulse), 0, Math.PI * 2);
          ctx.fill();
        }

        // Recessed stone snare bed
        ctx.fillStyle = PALETTE.inkDeep;
        ctx.beginPath();
        ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
        ctx.fill();

        // Outer jade snare ring
        ctx.strokeStyle = jadeColor;
        ctx.lineWidth = 1.85;
        ctx.stroke();

        // 4 diagonal tension filaments anchoring outer ring to inner snare ring
        const diag = 0.70710678;
        const fOut = outerR * 0.94;
        const fIn = innerR * 1.04;
        ctx.strokeStyle = jadeColor;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(cx - fOut * diag, cy - fOut * diag);
        ctx.lineTo(cx - fIn * diag, cy - fIn * diag);
        ctx.moveTo(cx + fOut * diag, cy - fOut * diag);
        ctx.lineTo(cx + fIn * diag, cy - fIn * diag);
        ctx.moveTo(cx - fOut * diag, cy + fOut * diag);
        ctx.lineTo(cx - fIn * diag, cy + fIn * diag);
        ctx.moveTo(cx + fOut * diag, cy + fOut * diag);
        ctx.lineTo(cx + fIn * diag, cy + fIn * diag);
        ctx.stroke();

        // Inner violet tension ring
        ctx.strokeStyle = violetColor;
        ctx.lineWidth = 1.45;
        ctx.beginPath();
        ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
        ctx.stroke();

        // Central violet snare diamond core
        const coreR = Math.max(3, tileSize * 0.085);
        ctx.fillStyle = violetColor;
        ctx.beginPath();
        ctx.moveTo(cx, cy - coreR);
        ctx.lineTo(cx + coreR, cy);
        ctx.lineTo(cx, cy + coreR);
        ctx.lineTo(cx - coreR, cy);
        ctx.closePath();
        ctx.fill();
      }
    }
  } finally {
    safeSetLineDash(ctx, DASH_EMPTY);
    ctx.restore();
  }
}

export function drawExploreResolvedRemnants(
  ctx: CanvasRenderingContext2D,
  dungeon: DungeonFloor,
  metrics: ViewportMetrics,
  pactedEncounterIds: ReadonlySet<string> | null | undefined,
): void {
  if (!Array.isArray(dungeon.encounters) || dungeon.encounters.length === 0) {
    return;
  }
  const visibleArr = Array.isArray(dungeon.visible) ? dungeon.visible : null;
  const exploredArr = Array.isArray(dungeon.explored) ? dungeon.explored : null;
  if (
    (visibleArr === null && exploredArr === null) ||
    !Number.isInteger(dungeon.width) ||
    !Number.isInteger(dungeon.height) ||
    dungeon.width <= 0 ||
    dungeon.height <= 0
  ) {
    return;
  }
  const { tileSize, originX, originY } = metrics;
  if (
    !Number.isFinite(tileSize) ||
    tileSize <= 0 ||
    !Number.isFinite(originX) ||
    !Number.isFinite(originY)
  ) {
    return;
  }
  ctx.save();
  try {
    for (const enc of dungeon.encounters) {
      if (
        enc == null ||
        !enc.resolved ||
        !isInBoundsGridPoint(enc.pos, dungeon.width, dungeon.height)
      ) {
        continue;
      }
      const idx = enc.pos.y * dungeon.width + enc.pos.x;
      const vis = visibleArr !== null && visibleArr[idx] === true;
      const exp = exploredArr !== null && exploredArr[idx] === true;
      if (!vis && !exp) {
        continue;
      }
      const cx = originX + (enc.pos.x + 0.5) * tileSize;
      const cy = originY + (enc.pos.y + 0.5) * tileSize;
      const pactedAlpha = vis ? 0.72 : 0.58;
      const defeatedAlpha = vis ? 0.84 : 0.76;
      const wasPacted = pactedEncounterIds?.has(enc.id) === true;
      if (wasPacted) {
        ctx.strokeStyle = withAlpha(PALETTE.jadeBright, pactedAlpha);
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(cx, cy, tileSize * 0.24, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = withAlpha(PALETTE.jadeBright, pactedAlpha * 0.7);
        ctx.beginPath();
        ctx.arc(cx, cy, 2.5, 0, Math.PI * 2);
        ctx.fill();
      } else {
        const arm = tileSize * 0.16;
        ctx.strokeStyle = withAlpha(PALETTE.textMuted, defeatedAlpha);
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(cx - arm, cy - arm);
        ctx.lineTo(cx + arm, cy + arm);
        ctx.moveTo(cx + arm, cy - arm);
        ctx.lineTo(cx - arm, cy + arm);
        ctx.stroke();
      }
    }
  } finally {
    ctx.restore();
  }
}

export function drawExploreChasingTrails(
  ctx: CanvasRenderingContext2D,
  dungeon: DungeonFloor,
  metrics: ViewportMetrics,
  chasingTrails: ReadonlyMap<string, readonly Point[]> | null | undefined,
): void {
  if (!Array.isArray(dungeon.encounters) || dungeon.encounters.length === 0) {
    return;
  }
  const { tileSize, originX, originY } = metrics;

  ctx.save();
  try {
    const inkBacking = withAlpha(PALETTE.inkDeep, 0.88);
    for (const enc of dungeon.encounters) {
      if (enc == null || enc.resolved || enc.aiState !== 'chasing') {
        continue;
      }
      const trail = chasingTrails?.get(enc.id);
      if (trail === undefined || trail.length < 2) {
        continue;
      }

      const segmentCount = trail.length - 1;
      for (let i = 0; i < segmentCount; i += 1) {
        const ptA = trail[i];
        const ptB = trail[i + 1];
        if (
          ptA === undefined ||
          ptB === undefined ||
          !isHelperTileVisible(dungeon, ptA) ||
          !isHelperTileVisible(dungeon, ptB)
        ) {
          continue;
        }

        const ax = originX + (ptA.x + 0.5) * tileSize;
        const ay = originY + (ptA.y + 0.5) * tileSize;
        const bx = originX + (ptB.x + 0.5) * tileSize;
        const by = originY + (ptB.y + 0.5) * tileSize;
        const t = (i + 1) / segmentCount;

        // Dark-ink solid backing stroke beneath dashed trajectory segment (>= 4.5:1 across 1F–5F & CVD)
        safeSetLineDash(ctx, DASH_EMPTY);
        ctx.strokeStyle = inkBacking;
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();

        // Warm amber-ochre dashed trajectory segment
        safeSetLineDash(ctx, DASH_RETICLE_WIDE);
        ctx.strokeStyle = withAlpha(PALETTE.foeOchre, 0.86 + 0.12 * t);
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();

        // Glowing midpoint pip with dark-ink backing
        const midX = (ax + bx) * 0.5;
        const midY = (ay + by) * 0.5;
        const midR = 2 + 1.1 * t;
        safeSetLineDash(ctx, DASH_EMPTY);
        ctx.fillStyle = inkBacking;
        ctx.beginPath();
        ctx.arc(midX, midY, midR + 1, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = withAlpha(PALETTE.amberBright, 0.72 + 0.26 * t);
        ctx.beginPath();
        ctx.arc(midX, midY, midR, 0, Math.PI * 2);
        ctx.fill();
      }

      // Fading footprint rings along historical steps (dark-ink backing + high-contrast amber/ochre)
      safeSetLineDash(ctx, DASH_EMPTY);
      for (let i = 0; i < segmentCount; i += 1) {
        const pt = trail[i];
        if (pt === undefined || !isHelperTileVisible(dungeon, pt)) {
          continue;
        }
        const cx = originX + (pt.x + 0.5) * tileSize;
        const cy = originY + (pt.y + 0.5) * tileSize;
        const t = (i + 1) / segmentCount;
        const ringR = 4 + 2.4 * t;
        const dotR = 2 + 1.4 * t;

        ctx.strokeStyle = inkBacking;
        ctx.lineWidth = 3.4;
        ctx.beginPath();
        ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = withAlpha(PALETTE.amberPrimary, 0.72 + 0.26 * t);
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
        ctx.stroke();

        ctx.fillStyle = inkBacking;
        ctx.beginPath();
        ctx.arc(cx, cy, dotR + 1, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = withAlpha(PALETTE.foeOchre, 0.86 + 0.12 * t);
        ctx.beginPath();
        ctx.arc(cx, cy, dotR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } finally {
    safeSetLineDash(ctx, DASH_EMPTY);
    ctx.restore();
  }
}

export function drawExploreRoamerScoutPill(
  ctx: CanvasRenderingContext2D,
  scout: NearbyRoamerScoutView,
  textW: number,
  playerPos: Point,
  roamerCenterX: number,
  roamerCenterY: number,
  tileSize: number,
  viewportWidth: number,
  viewportHeight: number,
  hasTopBanner: boolean,
  hasBottomPromptPill: boolean,
  hasRelicToast: boolean,
  hasDisengagedStatusPill: boolean,
  cachedRect: RoamerScoutPillRectCacheEntry | null | undefined,
  avoidRects?: readonly StageBoxRect[],
  avoidRectCount?: number,
): RoamerScoutPillRectCacheEntry | null {
  if (
    ctx === null ||
    ctx === undefined ||
    typeof ctx !== 'object' ||
    scout === null ||
    scout === undefined ||
    typeof scout !== 'object' ||
    playerPos === null ||
    playerPos === undefined ||
    typeof playerPos !== 'object' ||
    typeof textW !== 'number' ||
    !Number.isFinite(textW) ||
    textW < 0 ||
    typeof roamerCenterX !== 'number' ||
    !Number.isFinite(roamerCenterX) ||
    typeof roamerCenterY !== 'number' ||
    !Number.isFinite(roamerCenterY) ||
    typeof tileSize !== 'number' ||
    !Number.isFinite(tileSize) ||
    tileSize <= 0 ||
    typeof viewportWidth !== 'number' ||
    !Number.isFinite(viewportWidth) ||
    viewportWidth <= VIEWPORT.safePadding * 2 ||
    typeof viewportHeight !== 'number' ||
    !Number.isFinite(viewportHeight) ||
    viewportHeight <= 0
  ) {
    return null;
  }

  let hasCtxDrawMethods = false;
  try {
    hasCtxDrawMethods =
      typeof ctx.beginPath === 'function' &&
      typeof ctx.moveTo === 'function' &&
      typeof ctx.lineTo === 'function' &&
      typeof ctx.fill === 'function' &&
      typeof ctx.stroke === 'function' &&
      typeof ctx.fillRect === 'function';
  } catch {
    return null;
  }
  if (!hasCtxDrawMethods) {
    return null;
  }

  // Read all scout/playerPos fields into locals BEFORE acquiring scratch buffers so a re-entrant,
  // throwing, or revoked-Proxy getter can never corrupt in-flight scratch state or throw uncaught.
  let scoutPosX: number;
  let scoutPosY: number;
  let playerPosX: number;
  let playerPosY: number;
  let hasStatusPill: boolean;
  let scoutTone: NearbyRoamerScoutView['tone'];
  let scoutCounterSlot: number | null;
  let scoutElement: NearbyRoamerScoutView['element'];
  let scoutLabel: string;
  try {
    const rawScoutPos = scout.pos;
    if (rawScoutPos === null || rawScoutPos === undefined || typeof rawScoutPos !== 'object') {
      return null;
    }
    const sx: unknown = rawScoutPos.x;
    const sy: unknown = rawScoutPos.y;
    const px: unknown = playerPos.x;
    const py: unknown = playerPos.y;
    if (
      typeof sx !== 'number' ||
      !Number.isFinite(sx) ||
      typeof sy !== 'number' ||
      !Number.isFinite(sy) ||
      typeof px !== 'number' ||
      !Number.isFinite(px) ||
      typeof py !== 'number' ||
      !Number.isFinite(py)
    ) {
      return null;
    }
    const rawLabel: unknown = scout.label;
    if (typeof rawLabel !== 'string' || rawLabel.length === 0) {
      return null;
    }
    scoutPosX = sx;
    scoutPosY = sy;
    playerPosX = px;
    playerPosY = py;
    hasStatusPill = Boolean(scout.isChasing) || Boolean(scout.isBoss) || Boolean(hasDisengagedStatusPill);
    scoutTone = scout.tone;
    scoutCounterSlot = scout.counterSlotNumber ?? null;
    scoutElement = scout.element;
    scoutLabel = rawLabel;
  } catch {
    return null;
  }

  const emblemPadLeft = 26;
  const padRight = 10;
  const pillW = Math.min(
    viewportWidth - VIEWPORT.safePadding * 2,
    textW + emblemPadLeft + padRight,
  );
  if (!Number.isFinite(pillW) || pillW <= 0) {
    return null;
  }
  const pillH = 24;
  const safeTopBanner = Boolean(hasTopBanner);
  const safeBottomPrompt = Boolean(hasBottomPromptPill);
  const safeRelicToast = Boolean(hasRelicToast);

  let existingCachedRect: RoamerScoutPillRectCacheEntry | null = null;
  if (cachedRect !== null && cachedRect !== undefined && typeof cachedRect === 'object') {
    existingCachedRect = cachedRect;
  }
  let nextCachedRect: RoamerScoutPillRectCacheEntry | null = existingCachedRect;

  const useScratch = !scratchDrawScoutInUse;
  if (useScratch) {
    scratchDrawScoutInUse = true;
  }
  const avoidSlots: Array<{ x: number; y: number; width: number; height: number }> = useScratch
    ? SCRATCH_DRAW_SCOUT_AVOID_RECTS
    : [];

  let rectX = 0;
  let rectY = 0;
  let rectW = pillW;
  let rectH = pillH;
  try {
    // Snapshot valid avoid rects once into slots (zero per-frame heap alloc when non-reentrant).
    let validAvoidCount = 0;
    if (avoidRects !== undefined && avoidRects !== null) {
      let rawArrLen: unknown = 0;
      let isArr = false;
      try {
        if (Array.isArray(avoidRects)) {
          isArr = true;
          rawArrLen = avoidRects.length;
        }
      } catch {
        isArr = false;
      }
      const safeArrLen =
        isArr && typeof rawArrLen === 'number' && Number.isFinite(rawArrLen) && rawArrLen > 0
          ? Math.floor(rawArrLen)
          : 0;
      const requestedLen =
        typeof avoidRectCount === 'number' && Number.isFinite(avoidRectCount)
          ? Math.max(0, Math.floor(avoidRectCount))
          : safeArrLen;
      const scanLimit = Math.min(safeArrLen, requestedLen, MAX_DRAW_SCOUT_AVOID_RECTS);
      for (let i = 0; i < scanLimit; i += 1) {
        let hasOwn = false;
        try {
          hasOwn = Object.prototype.hasOwnProperty.call(avoidRects, i);
        } catch {
          continue;
        }
        if (!hasOwn) {
          continue;
        }
        let entry: unknown;
        try {
          entry = avoidRects[i];
        } catch {
          continue;
        }
        if (entry === null || typeof entry !== 'object') {
          continue;
        }
        let ax: unknown;
        let ay: unknown;
        let aw: unknown;
        let ah: unknown;
        try {
          const r = entry as StageBoxRect;
          ax = r.x;
          ay = r.y;
          aw = r.width;
          ah = r.height;
        } catch {
          continue;
        }
        if (
          typeof ax === 'number' &&
          typeof ay === 'number' &&
          typeof aw === 'number' &&
          typeof ah === 'number' &&
          Number.isFinite(ax) &&
          Number.isFinite(ay) &&
          Number.isFinite(aw) &&
          Number.isFinite(ah) &&
          aw > 0 &&
          ah > 0
        ) {
          if (useScratch) {
            const slot = avoidSlots[validAvoidCount]!;
            slot.x = ax;
            slot.y = ay;
            slot.width = aw;
            slot.height = ah;
          } else {
            avoidSlots.push({ x: ax, y: ay, width: aw, height: ah });
          }
          validAvoidCount += 1;
        }
      }
    }

    let prevCachedRect: RoamerScoutPillRectCacheEntry | null = existingCachedRect;
    let cacheHit = false;
    if (prevCachedRect !== null) {
      try {
        let avoidMatchesCache = false;
        if (prevCachedRect.avoidCount === validAvoidCount) {
          const prevCoords = prevCachedRect.avoidCoords;
          if (Array.isArray(prevCoords) && prevCoords.length >= validAvoidCount * 4) {
            avoidMatchesCache = true;
            for (let i = 0; i < validAvoidCount; i += 1) {
              const slot = avoidSlots[i]!;
              const b = i * 4;
              if (
                prevCoords[b] !== slot.x ||
                prevCoords[b + 1] !== slot.y ||
                prevCoords[b + 2] !== slot.width ||
                prevCoords[b + 3] !== slot.height
              ) {
                avoidMatchesCache = false;
                break;
              }
            }
          }
        }
        if (
          avoidMatchesCache &&
          prevCachedRect.roamerX === scoutPosX &&
          prevCachedRect.roamerY === scoutPosY &&
          prevCachedRect.playerX === playerPosX &&
          prevCachedRect.playerY === playerPosY &&
          prevCachedRect.roamerCenterX === roamerCenterX &&
          prevCachedRect.roamerCenterY === roamerCenterY &&
          prevCachedRect.tileSize === tileSize &&
          prevCachedRect.hasStatusPill === hasStatusPill &&
          prevCachedRect.pillWidth === pillW &&
          prevCachedRect.pillHeight === pillH &&
          prevCachedRect.viewportWidth === viewportWidth &&
          prevCachedRect.viewportHeight === viewportHeight &&
          prevCachedRect.hasTopBanner === safeTopBanner &&
          prevCachedRect.hasRelicToast === safeRelicToast &&
          prevCachedRect.hasBottomPromptPill === safeBottomPrompt
        ) {
          const candidateRect = prevCachedRect.rect;
          if (candidateRect !== null && candidateRect !== undefined && typeof candidateRect === 'object') {
            const cx = candidateRect.x;
            const cy = candidateRect.y;
            const cw = candidateRect.width;
            const ch = candidateRect.height;
            if (
              typeof cx === 'number' &&
              Number.isFinite(cx) &&
              typeof cy === 'number' &&
              Number.isFinite(cy) &&
              typeof cw === 'number' &&
              Number.isFinite(cw) &&
              cw > 0 &&
              typeof ch === 'number' &&
              Number.isFinite(ch) &&
              ch > 0
            ) {
              rectX = cx;
              rectY = cy;
              rectW = cw;
              rectH = ch;
              cacheHit = true;
            }
          }
        }
      } catch {
        prevCachedRect = null;
        nextCachedRect = null;
        cacheHit = false;
      }
    }

    if (!cacheHit) {
      let computedRect: StageBoxRect;
      if (useScratch) {
        SCRATCH_SCOUT_ROAMER_POS.x = scoutPosX;
        SCRATCH_SCOUT_ROAMER_POS.y = scoutPosY;
        SCRATCH_SCOUT_PLAYER_POS.x = playerPosX;
        SCRATCH_SCOUT_PLAYER_POS.y = playerPosY;
        SCRATCH_ROAMER_SCOUT_PILL_INPUT.roamerPos = SCRATCH_SCOUT_ROAMER_POS;
        SCRATCH_ROAMER_SCOUT_PILL_INPUT.playerPos = SCRATCH_SCOUT_PLAYER_POS;
        SCRATCH_ROAMER_SCOUT_PILL_INPUT.roamerCenterX = roamerCenterX;
        SCRATCH_ROAMER_SCOUT_PILL_INPUT.roamerCenterY = roamerCenterY;
        SCRATCH_ROAMER_SCOUT_PILL_INPUT.tileSize = tileSize;
        SCRATCH_ROAMER_SCOUT_PILL_INPUT.hasStatusPill = hasStatusPill;
        SCRATCH_ROAMER_SCOUT_PILL_INPUT.pillWidth = pillW;
        SCRATCH_ROAMER_SCOUT_PILL_INPUT.pillHeight = pillH;
        SCRATCH_ROAMER_SCOUT_PILL_INPUT.viewportWidth = viewportWidth;
        SCRATCH_ROAMER_SCOUT_PILL_INPUT.viewportHeight = viewportHeight;
        SCRATCH_ROAMER_SCOUT_PILL_INPUT.hasTopBanner = safeTopBanner;
        SCRATCH_ROAMER_SCOUT_PILL_INPUT.hasRelicToast = safeRelicToast;
        SCRATCH_ROAMER_SCOUT_PILL_INPUT.hasBottomPromptPill = safeBottomPrompt;
        SCRATCH_ROAMER_SCOUT_PILL_INPUT.avoidRects =
          validAvoidCount > 0 ? avoidSlots : undefined;
        SCRATCH_ROAMER_SCOUT_PILL_INPUT.avoidRectCount = validAvoidCount;
        try {
          computedRect = computeRoamerScoutPillRect(SCRATCH_ROAMER_SCOUT_PILL_INPUT);
        } finally {
          SCRATCH_ROAMER_SCOUT_PILL_INPUT.roamerPos = ZERO_POINT;
          SCRATCH_ROAMER_SCOUT_PILL_INPUT.playerPos = ZERO_POINT;
          SCRATCH_ROAMER_SCOUT_PILL_INPUT.avoidRects = undefined;
          SCRATCH_ROAMER_SCOUT_PILL_INPUT.avoidRectCount = 0;
        }
      } else {
        computedRect = computeRoamerScoutPillRect({
          roamerPos: { x: scoutPosX, y: scoutPosY },
          playerPos: { x: playerPosX, y: playerPosY },
          roamerCenterX,
          roamerCenterY,
          tileSize,
          hasStatusPill,
          pillWidth: pillW,
          pillHeight: pillH,
          viewportWidth,
          viewportHeight,
          hasTopBanner: safeTopBanner,
          hasRelicToast: safeRelicToast,
          hasBottomPromptPill: safeBottomPrompt,
          avoidRects: validAvoidCount > 0 ? avoidSlots : undefined,
          avoidRectCount: validAvoidCount,
        });
      }
      rectX = computedRect.x;
      rectY = computedRect.y;
      rectW = computedRect.width;
      rectH = computedRect.height;
      const makeFreshCacheEntry = (): RoamerScoutPillRectCacheEntry => {
        const avoidCoords = new Array<number>(validAvoidCount * 4);
        for (let i = 0; i < validAvoidCount; i += 1) {
          const slot = avoidSlots[i]!;
          const b = i * 4;
          avoidCoords[b] = slot.x;
          avoidCoords[b + 1] = slot.y;
          avoidCoords[b + 2] = slot.width;
          avoidCoords[b + 3] = slot.height;
        }
        return {
          roamerX: scoutPosX,
          roamerY: scoutPosY,
          playerX: playerPosX,
          playerY: playerPosY,
          roamerCenterX,
          roamerCenterY,
          tileSize,
          hasStatusPill,
          pillWidth: pillW,
          pillHeight: pillH,
          viewportWidth,
          viewportHeight,
          hasTopBanner: safeTopBanner,
          hasRelicToast: safeRelicToast,
          hasBottomPromptPill: safeBottomPrompt,
          avoidCount: validAvoidCount,
          avoidCoords,
          rect: computedRect,
        };
      };
      if (prevCachedRect === null) {
        nextCachedRect = makeFreshCacheEntry();
      } else {
        try {
          prevCachedRect.roamerX = scoutPosX;
          prevCachedRect.roamerY = scoutPosY;
          prevCachedRect.playerX = playerPosX;
          prevCachedRect.playerY = playerPosY;
          prevCachedRect.roamerCenterX = roamerCenterX;
          prevCachedRect.roamerCenterY = roamerCenterY;
          prevCachedRect.tileSize = tileSize;
          prevCachedRect.hasStatusPill = hasStatusPill;
          prevCachedRect.pillWidth = pillW;
          prevCachedRect.pillHeight = pillH;
          prevCachedRect.viewportWidth = viewportWidth;
          prevCachedRect.viewportHeight = viewportHeight;
          prevCachedRect.hasTopBanner = safeTopBanner;
          prevCachedRect.hasRelicToast = safeRelicToast;
          prevCachedRect.hasBottomPromptPill = safeBottomPrompt;
          prevCachedRect.avoidCount = validAvoidCount;
          let prevCoords = prevCachedRect.avoidCoords;
          if (!Array.isArray(prevCoords)) {
            prevCoords = new Array<number>(validAvoidCount * 4);
            prevCachedRect.avoidCoords = prevCoords;
          }
          const neededLen = validAvoidCount * 4;
          if (prevCoords.length < neededLen) {
            prevCoords.length = neededLen;
          }
          for (let i = 0; i < validAvoidCount; i += 1) {
            const slot = avoidSlots[i]!;
            const b = i * 4;
            prevCoords[b] = slot.x;
            prevCoords[b + 1] = slot.y;
            prevCoords[b + 2] = slot.width;
            prevCoords[b + 3] = slot.height;
          }
          prevCachedRect.rect = computedRect;
          nextCachedRect = prevCachedRect;
        } catch {
          nextCachedRect = makeFreshCacheEntry();
        }
      }
    }
  } catch {
    return null;
  } finally {
    if (useScratch) {
      scratchDrawScoutInUse = false;
    }
  }

  const borderColor =
    scoutTone === 'advantage'
      ? PALETTE.allyTeal
      : scoutTone === 'danger'
        ? PALETTE.dangerCoral
        : scoutCounterSlot !== null
          ? PALETTE.amberPrimary
          : PALETTE.borderStrong;
  const textColor =
    scoutTone === 'advantage'
      ? PALETTE.jadeBright
      : scoutTone === 'danger'
        ? PALETTE.dangerCoral
        : scoutCounterSlot !== null
          ? PALETTE.amberBright
          : PALETTE.textPrimary;

  // All input validation, Proxy guards, and scratch-buffer geometry are complete above;
  // draw operations run unswallowed so caller `ctx.save(); try { ... } finally { ctx.restore(); }`
  // unwinds cleanly to `saveDepth === 0` on mid-draw canvas errors (`[83b670dd P2-1b]`).
  traceRoundedRect(ctx, rectX, rectY, rectW, rectH, 4);
  ctx.fillStyle = 'rgba(11, 15, 26, 0.94)';
  ctx.fill();
  ctx.strokeStyle = borderColor;
  ctx.lineWidth = 1.4;
  ctx.stroke();

  // Left semantic accent stripe
  ctx.fillStyle = borderColor;
  ctx.fillRect(rectX + 1, rectY + 1, 3, rectH - 2);

  // Colorblind-safe WuXing geometric emblem
  const midY = rectY + rectH * 0.5;
  drawElementEmblem(ctx, scoutElement, rectX + 14, midY, 14);

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  drawHaloTextInPlace(
    ctx,
    scoutLabel,
    rectX + emblemPadLeft,
    midY + 0.5,
    textColor,
    2.4,
    rectW - emblemPadLeft - padRight + 2,
  );
  return nextCachedRect;
}

export interface BrowserSeedSyncLocationLike {
  readonly href?: string;
  readonly pathname?: string;
  readonly search?: string;
  readonly hash?: string;
}

export interface BrowserSeedSyncHistoryLike {
  readonly state?: unknown;
  replaceState?: (data: unknown, unused: string, url?: string | URL | null) => void;
}

export interface BrowserSeedSyncWindowLike {
  readonly location?: BrowserSeedSyncLocationLike | null;
  readonly history?: BrowserSeedSyncHistoryLike | null;
}

export interface SyncBrowserSeedQueryParamOptions {
  readonly isPreview?: boolean;
  readonly win?: BrowserSeedSyncWindowLike | null;
}

export const MAX_SEED_SYNC_URL_LENGTH = 65_536;

/**
 * Pure URL helper that updates an existing valid `?seed=` query parameter to `nextSeed`.
 *
 * - Returns `null` when `?seed=` is absent or invalid per `parseBootQuery` rules
 *   (never pollutes clean URLs and never converts normal persistent-save URLs like
 *   `?seed=` or `?seed=abc` into isolated seed mode).
 * - Returns `null` when `rawUrl` exceeds `MAX_SEED_SYNC_URL_LENGTH` (O(1) stall guard).
 * - Returns `null` when `nextSeed` is not a non-negative safe integer.
 * - Returns `null` when the existing single `?seed=` already equals `String(nextSeed)`.
 * - Preserves origin/pathname prefix, all other query params + order, and `#hash`.
 */
export function buildSeedSyncedUrl(rawUrl: string, nextSeed: number): string | null {
  if (
    typeof rawUrl !== 'string' ||
    rawUrl.length === 0 ||
    rawUrl.length > MAX_SEED_SYNC_URL_LENGTH
  ) {
    return null;
  }
  if (typeof nextSeed !== 'number' || !Number.isSafeInteger(nextSeed) || nextSeed < 0) {
    return null;
  }

  const hashIndex = rawUrl.indexOf('#');
  const beforeHash = hashIndex >= 0 ? rawUrl.slice(0, hashIndex) : rawUrl;
  const hash = hashIndex >= 0 ? rawUrl.slice(hashIndex) : '';
  const queryIndex = beforeHash.indexOf('?');
  if (queryIndex < 0) {
    return null;
  }

  const prefix = beforeHash.slice(0, queryIndex);
  const rawQuery = beforeHash.slice(queryIndex + 1);
  if (rawQuery.length === 0) {
    return null;
  }

  const params = new URLSearchParams(rawQuery);
  const rawExistingSeed = params.get('seed')?.trim();
  if (rawExistingSeed === undefined || !/^-?\d+$/.test(rawExistingSeed)) {
    return null;
  }
  const parsedExistingSeed = Number(rawExistingSeed);
  if (!Number.isSafeInteger(parsedExistingSeed)) {
    return null;
  }

  const nextSeedStr = String(nextSeed);
  const existingSeeds = params.getAll('seed');
  if (existingSeeds.length === 1 && existingSeeds[0] === nextSeedStr) {
    return null;
  }

  params.set('seed', nextSeedStr);
  const nextQuery = params.toString();
  if (nextQuery.length === 0) {
    return null;
  }

  const updatedUrl = `${prefix}?${nextQuery}${hash}`;
  return updatedUrl === rawUrl ? null : updatedUrl;
}

/**
 * Syncs an existing valid browser `?seed=` query parameter via `history.replaceState` after
 * a restart or new-seed run transition.
 *
 * - Strictly no-op when `isPreview` is true, `nextSeed` is invalid, `?seed=` is absent or
 *   invalid per `parseBootQuery`, URL exceeds `MAX_SEED_SYNC_URL_LENGTH`, or `?seed=`
 *   already equals `String(nextSeed)`.
 * - Uses `history.replaceState(history.state ?? null, '', updatedUrl)` (never `pushState` or reload).
 * - Single-read guarded in `try/catch` (including `globalThis.window`) so headless Node,
 *   restricted iframes, and throwing getters (`SecurityError`, etc.) never throw or block restart.
 */
export function syncBrowserSeedQueryParam(
  nextSeed: number,
  options?: SyncBrowserSeedQueryParamOptions,
): boolean {
  if (typeof nextSeed !== 'number' || !Number.isSafeInteger(nextSeed) || nextSeed < 0) {
    return false;
  }

  try {
    const hasOptionsObj = options != null && typeof options === 'object';
    if (hasOptionsObj && options.isPreview === true) {
      return false;
    }

    const win: BrowserSeedSyncWindowLike | null | undefined =
      hasOptionsObj && 'win' in options
        ? options.win
        : ((globalThis as { readonly window?: unknown }).window as
            | BrowserSeedSyncWindowLike
            | null
            | undefined);
    if (win == null || typeof win !== 'object') {
      return false;
    }

    const loc = win.location;
    if (loc == null || typeof loc !== 'object') {
      return false;
    }

    const rawHref = loc.href;
    let currentUrl: string;
    if (typeof rawHref === 'string' && rawHref.length > 0) {
      if (rawHref.length > MAX_SEED_SYNC_URL_LENGTH) {
        return false;
      }
      currentUrl = rawHref;
    } else {
      const rawSearch = loc.search;
      if (
        typeof rawSearch !== 'string' ||
        rawSearch.length === 0 ||
        rawSearch.length > MAX_SEED_SYNC_URL_LENGTH
      ) {
        return false;
      }
      const rawPathname = loc.pathname;
      const rawHash = loc.hash;
      const pathname = typeof rawPathname === 'string' ? rawPathname : '';
      const rawHashStr = typeof rawHash === 'string' ? rawHash : '';
      const needsSearchPrefix = rawSearch.charCodeAt(0) !== 63; // '?'
      const needsHashPrefix = rawHashStr.length > 0 && rawHashStr.charCodeAt(0) !== 35; // '#'
      const totalLen =
        pathname.length +
        rawSearch.length +
        (needsSearchPrefix ? 1 : 0) +
        rawHashStr.length +
        (needsHashPrefix ? 1 : 0);
      if (totalLen > MAX_SEED_SYNC_URL_LENGTH) {
        return false;
      }
      const search = needsSearchPrefix ? `?${rawSearch}` : rawSearch;
      const hash =
        rawHashStr.length > 0 ? (needsHashPrefix ? `#${rawHashStr}` : rawHashStr) : '';
      currentUrl = `${pathname}${search}${hash}`;
    }

    const updatedUrl = buildSeedSyncedUrl(currentUrl, nextSeed);
    if (updatedUrl === null) {
      return false;
    }

    const hist = win.history;
    if (hist == null || typeof hist !== 'object') {
      return false;
    }
    const replaceState = hist.replaceState;
    if (typeof replaceState !== 'function') {
      return false;
    }

    const currentState = hist.state ?? null;
    replaceState.call(hist, currentState, '', updatedUrl);
    return true;
  } catch {
    return false;
  }
}

export interface ExploreMoveKeyResolution {
  readonly code: string;
  readonly dir: Direction;
}

const EXPLORE_MOVE_KEY_UP_ARROW: ExploreMoveKeyResolution = Object.freeze({
  code: 'ArrowUp',
  dir: 'up',
});
const EXPLORE_MOVE_KEY_UP_W: ExploreMoveKeyResolution = Object.freeze({
  code: 'KeyW',
  dir: 'up',
});
const EXPLORE_MOVE_KEY_DOWN_ARROW: ExploreMoveKeyResolution = Object.freeze({
  code: 'ArrowDown',
  dir: 'down',
});
const EXPLORE_MOVE_KEY_DOWN_S: ExploreMoveKeyResolution = Object.freeze({
  code: 'KeyS',
  dir: 'down',
});
const EXPLORE_MOVE_KEY_LEFT_ARROW: ExploreMoveKeyResolution = Object.freeze({
  code: 'ArrowLeft',
  dir: 'left',
});
const EXPLORE_MOVE_KEY_LEFT_A: ExploreMoveKeyResolution = Object.freeze({
  code: 'KeyA',
  dir: 'left',
});
const EXPLORE_MOVE_KEY_RIGHT_ARROW: ExploreMoveKeyResolution = Object.freeze({
  code: 'ArrowRight',
  dir: 'right',
});
const EXPLORE_MOVE_KEY_RIGHT_D: ExploreMoveKeyResolution = Object.freeze({
  code: 'KeyD',
  dir: 'right',
});

const EXPLORE_MOVE_BY_CODE: Readonly<Record<string, ExploreMoveKeyResolution>> = Object.freeze({
  ArrowUp: EXPLORE_MOVE_KEY_UP_ARROW,
  KeyW: EXPLORE_MOVE_KEY_UP_W,
  ArrowDown: EXPLORE_MOVE_KEY_DOWN_ARROW,
  KeyS: EXPLORE_MOVE_KEY_DOWN_S,
  ArrowLeft: EXPLORE_MOVE_KEY_LEFT_ARROW,
  KeyA: EXPLORE_MOVE_KEY_LEFT_A,
  ArrowRight: EXPLORE_MOVE_KEY_RIGHT_ARROW,
  KeyD: EXPLORE_MOVE_KEY_RIGHT_D,
});

const EXPLORE_MOVE_BY_KEY: Readonly<Record<string, ExploreMoveKeyResolution>> = Object.freeze({
  ArrowUp: EXPLORE_MOVE_KEY_UP_ARROW,
  w: EXPLORE_MOVE_KEY_UP_W,
  W: EXPLORE_MOVE_KEY_UP_W,
  ArrowDown: EXPLORE_MOVE_KEY_DOWN_ARROW,
  s: EXPLORE_MOVE_KEY_DOWN_S,
  S: EXPLORE_MOVE_KEY_DOWN_S,
  ArrowLeft: EXPLORE_MOVE_KEY_LEFT_ARROW,
  a: EXPLORE_MOVE_KEY_LEFT_A,
  A: EXPLORE_MOVE_KEY_LEFT_A,
  ArrowRight: EXPLORE_MOVE_KEY_RIGHT_ARROW,
  d: EXPLORE_MOVE_KEY_RIGHT_D,
  D: EXPLORE_MOVE_KEY_RIGHT_D,
});

/**
 * Resolves WASD / Arrow movement input to a canonical frozen `{ code, dir }` descriptor
 * with zero per-keystroke allocations. Uses `event.code` first, falling back to `event.key`
 * ONLY when `event.code` is missing or empty (matching KeyB/KeyT/KeyC conventions).
 */
export function resolveExploreMoveKey(
  code: unknown,
  key?: unknown,
): ExploreMoveKeyResolution | null {
  if (typeof code === 'string' && code.length > 0) {
    return Object.prototype.hasOwnProperty.call(EXPLORE_MOVE_BY_CODE, code)
      ? EXPLORE_MOVE_BY_CODE[code]!
      : null;
  }
  if (typeof key === 'string' && key.length > 0) {
    return Object.prototype.hasOwnProperty.call(EXPLORE_MOVE_BY_KEY, key)
      ? EXPLORE_MOVE_BY_KEY[key]!
      : null;
  }
  return null;
}

export interface ExploreOutroMoveGuardContext {
  readonly isPreview: boolean;
  readonly phase: RunState['phase'] | undefined;
  readonly isRepeat: boolean;
  readonly isBattleEntranceLocked: boolean;
  readonly isAnyModalOrPendingChoiceOpen: boolean;
}

/**
 * Fail-closed guard determining whether a fresh explore movement press (WASD / Arrow)
 * is allowed to fast-finish an active battle outro and execute an explore move.
 */
export function canFastFinishBattleOutroForExploreMove(
  ctx: ExploreOutroMoveGuardContext,
): boolean {
  if (ctx == null || typeof ctx !== 'object') {
    return false;
  }
  try {
    return (
      ctx.isPreview === false &&
      ctx.phase === 'explore' &&
      ctx.isRepeat === false &&
      ctx.isBattleEntranceLocked === false &&
      ctx.isAnyModalOrPendingChoiceOpen === false
    );
  } catch {
    return false;
  }
}

export interface PostBattleExitMoveBufferContext {
  readonly isPreview: boolean;
  readonly phase: RunState['phase'] | undefined;
  readonly hasActiveBattle: boolean;
  readonly isRepeat: boolean;
  readonly isBattleEntranceLocked: boolean;
  readonly isAnyModalOrPendingChoiceOpen: boolean;
  readonly hasQueuedBattleExitAction: boolean;
}

/**
 * Fail-closed guard determining whether a fresh non-repeat WASD / Arrow press may be
 * buffered (1-slot latest-wins) behind an already-queued battle action (`flee` or
 * cadence-deferred turn action) so rapid post-flee / post-kill movement is never swallowed.
 * Strictly returns `false` while `battleEntrance` is input-locked (preserving R102 inertia guard).
 */
export function canBufferPostBattleExitMove(ctx: PostBattleExitMoveBufferContext): boolean {
  if (ctx == null || typeof ctx !== 'object') {
    return false;
  }
  try {
    return (
      ctx.isPreview === false &&
      ctx.phase === 'battle' &&
      ctx.hasActiveBattle === true &&
      ctx.isRepeat === false &&
      ctx.isBattleEntranceLocked === false &&
      ctx.isAnyModalOrPendingChoiceOpen === false &&
      ctx.hasQueuedBattleExitAction === true
    );
  } catch {
    return false;
  }
}

/**
 * Returns `true` when battle outro presentation state is active (finite positive timer
 * or retained outro view snapshot) and requires clean teardown on fast-finish or dispatch.
 */
export function hasActiveBattleOutroState(
  remainingSec: unknown,
  hasOutroView: boolean,
): boolean {
  if (hasOutroView === true) {
    return true;
  }
  return typeof remainingSec === 'number' && Number.isFinite(remainingSec) && remainingSec > 0;
}

export const MAX_DECLINED_ELITE_TRIALS_TRACKED = 32;
const MAX_ELITE_TRIAL_NODES_SCAN = 64;
const MAX_ELITE_TRIAL_EVENTS_SCAN = 64;
const MAX_ELITE_TRIAL_PARTY_SCAN = 16;

const URGENT_SUPPRESSED_ELITE_TRIAL_MOVE_EVENTS: ReadonlySet<string> = new Set([
  'corrode_tide_surge',
  'stele_brazier_ignited',
  'courtyard_hearth_kindled',
  'unit_fainted',
  'status_damage',
  'trap_triggered',
  'secret_room_revealed',
  'secret_room_claimed',
  'encounters_dispersed',
  'floor_descended',
  'phase_changed',
]);

function readSafeTrimmedNonEmptyString(obj: object, key: string): string | null {
  const raw = readSafeSceneProp(obj, key);
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readSafeFiniteInt(obj: object, key: string, fallback: number): number {
  const raw = readSafeSceneProp(obj, key);
  return typeof raw === 'number' && Number.isFinite(raw) ? Math.trunc(raw) : fallback;
}

function readSafePointCoords(rawPos: unknown): { readonly x: number; readonly y: number } | null {
  if (!isSafeNonArrayObject(rawPos)) {
    return null;
  }
  const x = readSafeSceneProp(rawPos, 'x');
  const y = readSafeSceneProp(rawPos, 'y');
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    !Number.isInteger(x) ||
    !Number.isInteger(y)
  ) {
    return null;
  }
  return { x, y };
}

function readSafeBoundedArray(raw: unknown): readonly unknown[] | null {
  if (typeof raw !== 'object' || raw === null) {
    return null;
  }
  try {
    if (!Array.isArray(raw)) {
      return null;
    }
    const len = raw.length;
    if (typeof len !== 'number' || !Number.isFinite(len) || len <= 0) {
      return null;
    }
    return raw;
  } catch {
    return null;
  }
}

function getSafeBoundedScanCount(arr: readonly unknown[], cap: number): number {
  try {
    const len = arr.length;
    if (typeof len !== 'number' || !Number.isFinite(len) || len <= 0) {
      return 0;
    }
    return Math.min(Math.floor(len), cap);
  } catch {
    return 0;
  }
}

function readOwnArrayElementSafe(arr: readonly unknown[], index: number): unknown {
  try {
    if (!Object.prototype.hasOwnProperty.call(arr, index)) {
      return undefined;
    }
    return arr[index];
  } catch {
    return undefined;
  }
}

function buildDeclinedEliteTrialKey(
  stateObj: object,
  dungeonObj: object,
  trialId: string,
  posX: number,
  posY: number,
): string {
  const seedPart = readSafeFiniteInt(stateObj, 'seed', 0);
  const floorPart = readSafeFiniteInt(stateObj, 'floor', 1);
  const floorIdxPart = readSafeFiniteInt(dungeonObj, 'floorIndex', 0);
  return `${seedPart}|${floorPart}|${floorIdxPart}|${trialId}|${posX},${posY}`;
}

function hasPendingModeStringOrFailed(
  state: object,
  modeKey: string,
  pendingKey: string,
): boolean {
  const mode = readSafeSceneProp(state, modeKey);
  if (mode === SCENE_PROP_READ_FAILED) {
    return true;
  }
  if (mode !== true) {
    return false;
  }
  const rawPending = readSafeSceneProp(state, pendingKey);
  if (rawPending === SCENE_PROP_READ_FAILED) {
    return true;
  }
  return typeof rawPending === 'string' && rawPending.trim().length > 0;
}

/**
 * Resolves a canonical session key for an active pending Elite Trial standing on the player's
 * current tile (`phase === 'explore'`, `eliteTrialMode === true`, unresolved node at `playerPos`).
 * Fails closed (`null`) on null, non-explore, disabled mode, missing/resolved trial, or hostile Proxies.
 */
export function resolvePendingEliteTrialDeclineKey(
  state: RunState | null | undefined,
): string | null {
  if (!isSafeNonArrayObject(state)) {
    return null;
  }
  if (
    readSafeSceneProp(state, 'phase') !== 'explore' ||
    readSafeSceneProp(state, 'eliteTrialMode') !== true
  ) {
    return null;
  }
  const pendingId = readSafeTrimmedNonEmptyString(state, 'pendingEliteTrialId');
  if (pendingId === null) {
    return null;
  }
  const dungeon = readSafeSceneProp(state, 'dungeon');
  if (!isSafeNonArrayObject(dungeon)) {
    return null;
  }
  const playerPos = readSafePointCoords(readSafeSceneProp(dungeon, 'playerPos'));
  if (playerPos === null) {
    return null;
  }
  const trials = readSafeBoundedArray(readSafeSceneProp(dungeon, 'eliteTrials'));
  if (trials === null) {
    return null;
  }
  const scanCount = getSafeBoundedScanCount(trials, MAX_ELITE_TRIAL_NODES_SCAN);
  for (let i = 0; i < scanCount; i += 1) {
    const node = readOwnArrayElementSafe(trials, i);
    if (!isSafeNonArrayObject(node)) {
      continue;
    }
    if (
      readSafeSceneProp(node, 'id') === pendingId &&
      readSafeSceneProp(node, 'resolved') !== true
    ) {
      const nodePos = readSafePointCoords(readSafeSceneProp(node, 'pos'));
      if (nodePos !== null && nodePos.x === playerPos.x && nodePos.y === playerPos.y) {
        return buildDeclinedEliteTrialKey(state, dungeon, pendingId, nodePos.x, nodePos.y);
      }
    }
  }
  return null;
}

/**
 * Resolves the canonical decline key for a specific `trialId` from the dungeon's `eliteTrials`
 * array (falling back to `playerPos` if the node entry omits coordinates).
 */
export function resolveEliteTrialDeclineKeyAtPos(
  state: RunState | null | undefined,
  trialId: unknown,
): string | null {
  if (!isSafeNonArrayObject(state) || typeof trialId !== 'string') {
    return null;
  }
  const trimmedId = trialId.trim();
  if (trimmedId.length === 0) {
    return null;
  }
  if (readSafeSceneProp(state, 'eliteTrialMode') !== true) {
    return null;
  }
  const dungeon = readSafeSceneProp(state, 'dungeon');
  if (!isSafeNonArrayObject(dungeon)) {
    return null;
  }
  const trials = readSafeBoundedArray(readSafeSceneProp(dungeon, 'eliteTrials'));
  if (trials !== null) {
    const scanCount = getSafeBoundedScanCount(trials, MAX_ELITE_TRIAL_NODES_SCAN);
    for (let i = 0; i < scanCount; i += 1) {
      const node = readOwnArrayElementSafe(trials, i);
      if (!isSafeNonArrayObject(node)) {
        continue;
      }
      if (readSafeSceneProp(node, 'id') === trimmedId) {
        const nodePos = readSafePointCoords(readSafeSceneProp(node, 'pos'));
        if (nodePos !== null) {
          return buildDeclinedEliteTrialKey(state, dungeon, trimmedId, nodePos.x, nodePos.y);
        }
      }
    }
  }
  const playerPos = readSafePointCoords(readSafeSceneProp(dungeon, 'playerPos'));
  if (playerPos === null) {
    return null;
  }
  return buildDeclinedEliteTrialKey(state, dungeon, trimmedId, playerPos.x, playerPos.y);
}

/**
 * Finds the last `elite_trial_resolved` event in `state.lastEvents` (bounded scan).
 */
export function findResolvedEliteTrialChoiceEvent(
  state: RunState | null | undefined,
): { readonly eliteTrialId: string; readonly choice: EliteTrialChoice } | null {
  if (!isSafeNonArrayObject(state) || readSafeSceneProp(state, 'eliteTrialMode') !== true) {
    return null;
  }
  const events = readSafeBoundedArray(readSafeSceneProp(state, 'lastEvents'));
  if (events === null) {
    return null;
  }
  const scanCount = getSafeBoundedScanCount(events, MAX_ELITE_TRIAL_EVENTS_SCAN);
  for (let i = scanCount - 1; i >= 0; i -= 1) {
    const ev = readOwnArrayElementSafe(events, i);
    if (!isSafeNonArrayObject(ev)) {
      continue;
    }
    if (readSafeSceneProp(ev, 'type') !== 'elite_trial_resolved') {
      continue;
    }
    const eliteTrialId = readSafeTrimmedNonEmptyString(ev, 'eliteTrialId');
    const choice = readSafeSceneProp(ev, 'choice');
    if (eliteTrialId !== null && (choice === 'accept' || choice === 'leave')) {
      return { eliteTrialId, choice };
    }
  }
  return null;
}

/**
 * Records a declined Elite Trial key into a bounded Set (`<= MAX_DECLINED_ELITE_TRIALS_TRACKED`).
 * Fails closed silently on revoked-Proxy Sets, non-Set values, or throwing Set operations, and
 * evicts oldest entries (including malformed non-string heads) so size never exceeds the cap.
 */
export function recordDeclinedEliteTrialKey(
  declinedKeys: Set<string> | null | undefined,
  key: string | null | undefined,
): void {
  if (typeof key !== 'string' || key.length === 0) {
    return;
  }
  try {
    if (!(declinedKeys instanceof Set)) {
      return;
    }
    if (declinedKeys.has(key)) {
      declinedKeys.delete(key);
    }
    let guard = 0;
    while (declinedKeys.size >= MAX_DECLINED_ELITE_TRIALS_TRACKED && guard < 1024) {
      guard += 1;
      const oldest = declinedKeys.values().next();
      if (oldest.done) {
        break;
      }
      const prevSize = declinedKeys.size;
      declinedKeys.delete(oldest.value);
      if (declinedKeys.size >= prevSize) {
        break;
      }
    }
    if (declinedKeys.size >= MAX_DECLINED_ELITE_TRIALS_TRACKED) {
      return;
    }
    declinedKeys.add(key);
  } catch {
    return;
  }
}

/**
 * Returns `true` when any higher-priority pending explore offer or defeated party blocks
 * `choose_elite_trial` in `src/sim/index.ts`, failing closed (`true`) on malformed/throwing states.
 */
export function hasBlockingHigherPriorityExploreOffer(
  state: RunState | null | undefined,
): boolean {
  if (!isSafeNonArrayObject(state)) {
    return true;
  }
  if (readSafeSceneProp(state, 'phase') !== 'explore') {
    return true;
  }
  const rawParty = readSafeSceneProp(state, 'party');
  if (!isSafeNonArrayObject(rawParty)) {
    return true;
  }
  const members = readSafeBoundedArray(readSafeSceneProp(rawParty, 'members'));
  if (members === null) {
    return true;
  }
  let hasLiving = false;
  const memberCount = getSafeBoundedScanCount(members, MAX_ELITE_TRIAL_PARTY_SCAN);
  for (let i = 0; i < memberCount; i += 1) {
    const m = readOwnArrayElementSafe(members, i);
    if (!isSafeNonArrayObject(m)) {
      continue;
    }
    const hp = readSafeSceneProp(m, 'hp');
    if (typeof hp === 'number' && Number.isFinite(hp) && hp > 0) {
      hasLiving = true;
      break;
    }
  }
  if (!hasLiving) {
    return true;
  }
  const pendingShrine = readSafeSceneProp(state, 'pendingShrineOffer');
  if (pendingShrine === SCENE_PROP_READ_FAILED || pendingShrine != null) {
    return true;
  }
  const rewardMode = readSafeSceneProp(state, 'battleRewardMode');
  if (rewardMode === SCENE_PROP_READ_FAILED) {
    return true;
  }
  if (rewardMode === true) {
    const pendingReward = readSafeSceneProp(state, 'pendingBattleReward');
    if (pendingReward === SCENE_PROP_READ_FAILED || pendingReward != null) {
      return true;
    }
  }
  if (
    hasPendingModeStringOrFailed(state, 'sanctuaryMode', 'pendingSanctuaryId') ||
    hasPendingModeStringOrFailed(state, 'vaultMode', 'pendingVaultId') ||
    hasPendingModeStringOrFailed(state, 'altarMode', 'pendingAltarId')
  ) {
    return true;
  }
  return false;
}

/**
 * Returns `true` when `rawEvents` contains a genuine `elite_trial_entered` event
 * (optionally matching `expectedTrialId`), failing closed on null/malformed/revoked inputs.
 */
export function hasEnteredEliteTrialEvent(
  rawEvents: readonly SimEvent[] | null | undefined,
  expectedTrialId?: unknown,
): boolean {
  const events = readSafeBoundedArray(rawEvents);
  if (events === null) {
    return false;
  }
  const targetId =
    typeof expectedTrialId === 'string' && expectedTrialId.trim().length > 0
      ? expectedTrialId.trim()
      : null;
  const scanCount = getSafeBoundedScanCount(events, MAX_ELITE_TRIAL_EVENTS_SCAN);
  for (let i = 0; i < scanCount; i += 1) {
    const ev = readOwnArrayElementSafe(events, i);
    if (!isSafeNonArrayObject(ev)) {
      continue;
    }
    if (readSafeSceneProp(ev, 'type') !== 'elite_trial_entered') {
      continue;
    }
    if (targetId === null) {
      return true;
    }
    if (readSafeTrimmedNonEmptyString(ev, 'eliteTrialId') === targetId) {
      return true;
    }
  }
  return false;
}

/**
 * Filters `elite_trial_entered` (and malformed entries with throwing/non-string `type`) out of
 * a suppressed move step's events while preserving `moved`, `encounter_moved`, floor-theme bursts,
 * and damage/faint signals.
 */
export function filterSuppressedEliteTrialMoveEvents(
  rawEvents: readonly SimEvent[] | null | undefined,
): readonly SimEvent[] {
  const events = readSafeBoundedArray(rawEvents);
  if (events === null) {
    return [];
  }
  const scanCount = getSafeBoundedScanCount(events, MAX_ELITE_TRIAL_EVENTS_SCAN);
  const filtered: SimEvent[] = [];
  for (let i = 0; i < scanCount; i += 1) {
    const ev = readOwnArrayElementSafe(events, i);
    if (!isSafeNonArrayObject(ev)) {
      continue;
    }
    const evType = readSafeSceneProp(ev, 'type');
    if (typeof evType !== 'string' || evType.length === 0 || evType === 'elite_trial_entered') {
      continue;
    }
    filtered.push(ev as unknown as SimEvent);
  }
  return filtered;
}

/**
 * Returns `true` when the filtered move step contains an urgent/headline event (e.g. floor
 * theme surge, brazier/hearth ignition, trap, or HP/faint damage) whose whisper must not be
 * shadowed by the suppressed Elite Trial pass-through cue.
 */
export function hasUrgentExploreMoveEvent(
  rawEvents: readonly SimEvent[] | null | undefined,
): boolean {
  const events = readSafeBoundedArray(rawEvents);
  if (events === null) {
    return false;
  }
  const scanCount = getSafeBoundedScanCount(events, MAX_ELITE_TRIAL_EVENTS_SCAN);
  for (let i = 0; i < scanCount; i += 1) {
    const ev = readOwnArrayElementSafe(events, i);
    if (!isSafeNonArrayObject(ev)) {
      continue;
    }
    const evType = readSafeSceneProp(ev, 'type');
    if (typeof evType === 'string' && URGENT_SUPPRESSED_ELITE_TRIAL_MOVE_EVENTS.has(evType)) {
      return true;
    }
  }
  return false;
}

/**
 * Formats a concise non-blocking whisper when walking back over an already-declined
 * Elite Trial altar so the player knows intentional re-entry is 1 key/click away.
 */
export function formatSuppressedEliteTrialWalkWhisper(tick: unknown): string {
  const prefix =
    typeof tick === 'number' && Number.isFinite(tick) && Math.trunc(tick) > 0
      ? `#${Math.trunc(tick)} `
      : '';
  return `${prefix}已暂离精锐试炼坛 · 按 [E] 或点击脚下古坛可重开`;
}

const MAX_EMPTY_INTERACT_NODES_SCAN = 256;
const MAX_EMPTY_INTERACT_EVENTS_SCAN = 64;
const MAX_EMPTY_INTERACT_GRID_DIM = 128;
const MAX_EMPTY_INTERACT_GRID_CELLS =
  MAX_EMPTY_INTERACT_GRID_DIM * MAX_EMPTY_INTERACT_GRID_DIM;

function hasBareExploreInteractEvent(rawEvents: unknown): boolean {
  if (typeof rawEvents !== 'object' || rawEvents === null) {
    return false;
  }
  let len: number;
  try {
    if (!Array.isArray(rawEvents)) {
      return false;
    }
    const rawLen = rawEvents.length;
    if (
      typeof rawLen !== 'number' ||
      !Number.isInteger(rawLen) ||
      rawLen <= 0 ||
      rawLen > MAX_EMPTY_INTERACT_EVENTS_SCAN
    ) {
      return false;
    }
    len = rawLen;
  } catch {
    return false;
  }
  const events = rawEvents as readonly unknown[];
  for (let i = 0; i < len; i += 1) {
    let ev: unknown;
    try {
      if (!Object.prototype.hasOwnProperty.call(events, i)) {
        return false;
      }
      ev = events[i];
    } catch {
      return false;
    }
    if (!isSafeNonArrayObject(ev) || readSafeSceneProp(ev, 'type') !== 'interacted') {
      return false;
    }
  }
  return true;
}

function hasAnyPendingExploreOfferForInteract(state: RunState): boolean {
  const pendingShrine = readSafeSceneProp(state, 'pendingShrineOffer');
  if (pendingShrine === SCENE_PROP_READ_FAILED || pendingShrine != null) {
    return true;
  }
  const rewardMode = readSafeSceneProp(state, 'battleRewardMode');
  if (rewardMode === SCENE_PROP_READ_FAILED) {
    return true;
  }
  if (rewardMode === true) {
    const pendingReward = readSafeSceneProp(state, 'pendingBattleReward');
    if (pendingReward === SCENE_PROP_READ_FAILED || pendingReward != null) {
      return true;
    }
  }
  return (
    hasPendingModeStringOrFailed(state, 'sanctuaryMode', 'pendingSanctuaryId') ||
    hasPendingModeStringOrFailed(state, 'vaultMode', 'pendingVaultId') ||
    hasPendingModeStringOrFailed(state, 'altarMode', 'pendingAltarId') ||
    hasPendingModeStringOrFailed(state, 'eliteTrialMode', 'pendingEliteTrialId')
  );
}

function hasMatchingPoiAtPos(
  rawList: unknown,
  px: number,
  py: number,
  predicate: (node: Record<string, unknown>) => boolean,
): boolean {
  const list = readSafeBoundedArray(rawList);
  if (list === null) {
    return false;
  }
  const scanCount = getSafeBoundedScanCount(list, MAX_EMPTY_INTERACT_NODES_SCAN);
  for (let i = 0; i < scanCount; i += 1) {
    const item = readOwnArrayElementSafe(list, i);
    if (!isSafeNonArrayObject(item)) {
      continue;
    }
    const pos = readSafePointCoords(readSafeSceneProp(item, 'pos'));
    if (pos === null || pos.x !== px || pos.y !== py) {
      continue;
    }
    if (predicate(item)) {
      return true;
    }
  }
  return false;
}

/**
 * Returns `true` when `(px, py)` holds an already-spent/resolved explore landmark
 * (claimed shrine, used sanctuary/altar, opened vault, resolved elite trial, revealed
 * & claimed secret room, kindled/embers 1F courtyard hearth, or lit/spent 2F stele brazier).
 * Fails closed (`false`) on null/malformed/revoked-Proxy inputs and bounds every array scan.
 */
export function hasSpentExploreLandmarkAtPos(
  state: RunState | null | undefined,
  px: number,
  py: number,
): boolean {
  if (!isSafeNonArrayObject(state) || !Number.isInteger(px) || !Number.isInteger(py)) {
    return false;
  }
  const dungeon = readSafeSceneProp(state, 'dungeon');
  if (!isSafeNonArrayObject(dungeon)) {
    return false;
  }
  if (
    hasMatchingPoiAtPos(
      readSafeSceneProp(dungeon, 'shrines'),
      px,
      py,
      (n) => readSafeSceneProp(n, 'claimed') === true,
    )
  ) {
    return true;
  }
  if (
    readSafeSceneProp(state, 'sanctuaryMode') === true &&
    hasMatchingPoiAtPos(
      readSafeSceneProp(dungeon, 'sanctuaries'),
      px,
      py,
      (n) => readSafeSceneProp(n, 'used') === true,
    )
  ) {
    return true;
  }
  if (
    readSafeSceneProp(state, 'vaultMode') === true &&
    hasMatchingPoiAtPos(
      readSafeSceneProp(dungeon, 'vaults'),
      px,
      py,
      (n) => readSafeSceneProp(n, 'opened') === true,
    )
  ) {
    return true;
  }
  if (
    readSafeSceneProp(state, 'altarMode') === true &&
    hasMatchingPoiAtPos(
      readSafeSceneProp(dungeon, 'altars'),
      px,
      py,
      (n) => readSafeSceneProp(n, 'used') === true,
    )
  ) {
    return true;
  }
  if (
    readSafeSceneProp(state, 'eliteTrialMode') === true &&
    hasMatchingPoiAtPos(
      readSafeSceneProp(dungeon, 'eliteTrials'),
      px,
      py,
      (n) => readSafeSceneProp(n, 'resolved') === true,
    )
  ) {
    return true;
  }
  if (
    readSafeSceneProp(state, 'secretRoomMode') === true &&
    hasMatchingPoiAtPos(
      readSafeSceneProp(dungeon, 'secretRooms'),
      px,
      py,
      (n) =>
        readSafeSceneProp(n, 'revealed') === true &&
        readSafeSceneProp(n, 'claimed') === true,
    )
  ) {
    return true;
  }
  if (readSafeSceneProp(state, 'floorThemeMode') === true) {
    const floorTheme = readSafeSceneProp(state, 'floorTheme');
    if (isSafeNonArrayObject(floorTheme)) {
      const ruleId = readSafeSceneProp(floorTheme, 'ruleId');
      if (
        ruleId === 'standard_lantern' &&
        hasMatchingPoiAtPos(
          readSafeSceneProp(floorTheme, 'courtyardHearths'),
          px,
          py,
          (n) => {
            const st = readSafeSceneProp(n, 'state');
            return st === 'kindled' || st === 'embers';
          },
        )
      ) {
        return true;
      }
      if (
        ruleId === 'stele_mist' &&
        hasMatchingPoiAtPos(
          readSafeSceneProp(floorTheme, 'steleBraziers'),
          px,
          py,
          (n) => {
            const st = readSafeSceneProp(n, 'state');
            return st === 'lit' || st === 'spent';
          },
        )
      ) {
        return true;
      }
    }
  }
  return false;
}

function readSafeArrayWithLimit(
  raw: unknown,
  cap: number,
): { readonly arr: readonly unknown[]; readonly limit: number } | null {
  if (typeof raw !== 'object' || raw === null) {
    return null;
  }
  try {
    if (!Array.isArray(raw)) {
      return null;
    }
    const len = raw.length;
    if (typeof len !== 'number' || !Number.isFinite(len) || len <= 0) {
      return null;
    }
    const limit = Math.min(Math.floor(len), cap);
    return limit > 0 ? { arr: raw, limit } : null;
  } catch {
    return null;
  }
}

function isExploreStairsDiscovered(
  dungeon: Record<string, unknown>,
  stairsPos: { readonly x: number; readonly y: number } | null,
): boolean {
  const rawWidth = readSafeSceneProp(dungeon, 'width');
  const rawHeight = readSafeSceneProp(dungeon, 'height');
  if (
    typeof rawWidth !== 'number' ||
    !Number.isInteger(rawWidth) ||
    rawWidth <= 0 ||
    rawWidth > MAX_EMPTY_INTERACT_GRID_DIM ||
    typeof rawHeight !== 'number' ||
    !Number.isInteger(rawHeight) ||
    rawHeight <= 0 ||
    rawHeight > MAX_EMPTY_INTERACT_GRID_DIM
  ) {
    return false;
  }
  const width = rawWidth;
  const height = rawHeight;
  const totalCells = width * height;
  const explored = readSafeArrayWithLimit(
    readSafeSceneProp(dungeon, 'explored'),
    MAX_EMPTY_INTERACT_GRID_CELLS,
  );
  if (explored === null) {
    return false;
  }
  if (stairsPos !== null) {
    if (
      stairsPos.x < 0 ||
      stairsPos.x >= width ||
      stairsPos.y < 0 ||
      stairsPos.y >= height
    ) {
      return false;
    }
    const stairsIdx = stairsPos.y * width + stairsPos.x;
    if (stairsIdx < 0 || stairsIdx >= explored.limit) {
      return false;
    }
    try {
      return (
        Object.prototype.hasOwnProperty.call(explored.arr, stairsIdx) &&
        explored.arr[stairsIdx] === true
      );
    } catch {
      return false;
    }
  }
  const tiles = readSafeArrayWithLimit(
    readSafeSceneProp(dungeon, 'tiles'),
    MAX_EMPTY_INTERACT_GRID_CELLS,
  );
  if (tiles === null) {
    return false;
  }
  const scanCells = Math.min(totalCells, explored.limit, tiles.limit);
  for (let i = 0; i < scanCells; i += 1) {
    try {
      if (
        !Object.prototype.hasOwnProperty.call(explored.arr, i) ||
        explored.arr[i] !== true
      ) {
        continue;
      }
      if (
        Object.prototype.hasOwnProperty.call(tiles.arr, i) &&
        tiles.arr[i] === 'stairs_down'
      ) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Formats a concise 1-line explore whisper when pressing `[E]` / `[Enter]` on an empty
 * explore tile or already-spent landmark.
 */
export function formatExploreEmptyInteractWhisper(
  options:
    | {
        readonly tick?: unknown;
        readonly spentPoi: boolean;
        readonly stairsUnlocked: boolean;
        readonly stairsRevealed?: boolean;
        readonly isFinalFloor?: boolean;
      }
    | null
    | undefined,
): string {
  const safeOptions = isSafeNonArrayObject(options) ? options : null;
  const rawTick = safeOptions !== null ? readSafeSceneProp(safeOptions, 'tick') : undefined;
  const spentPoi =
    safeOptions !== null && readSafeSceneProp(safeOptions, 'spentPoi') === true;
  const stairsUnlocked =
    safeOptions !== null && readSafeSceneProp(safeOptions, 'stairsUnlocked') === true;
  const rawStairsRevealed =
    safeOptions !== null ? readSafeSceneProp(safeOptions, 'stairsRevealed') : undefined;
  const stairsRevealed =
    rawStairsRevealed === undefined ? true : rawStairsRevealed === true;
  const isFinalFloor =
    safeOptions !== null && readSafeSceneProp(safeOptions, 'isFinalFloor') === true;
  const prefix =
    typeof rawTick === 'number' && Number.isFinite(rawTick) && Math.trunc(rawTick) > 0
      ? `#${Math.trunc(rawTick)} `
      : '';
  if (spentPoi) {
    if (!stairsUnlocked) {
      return `${prefix}此处古迹已启闭，无须再探`;
    }
    if (!stairsRevealed) {
      return isFinalFloor
        ? `${prefix}此处古迹已启闭 · 继续探索寻找通关出口`
        : `${prefix}此处古迹已启闭 · 继续探索寻找下层石阶`;
    }
    return isFinalFloor
      ? `${prefix}此处古迹已启闭 · 循小地图石阶可赴通关出口`
      : `${prefix}此处古迹已启闭 · 循小地图石阶可下潜`;
  }
  if (!stairsUnlocked) {
    return `${prefix}此处无可交互地标，请移至古坛、宝库或石阶处按 [E]`;
  }
  if (!stairsRevealed) {
    return isFinalFloor
      ? `${prefix}此处无可交互地标 · 继续探索寻找通关出口`
      : `${prefix}此处无可交互地标 · 继续探索寻找通往下层石阶`;
  }
  return isFinalFloor
    ? `${prefix}此处无可交互地标 · 循小地图石阶可前往通关出口`
    : `${prefix}此处无可交互地标 · 循小地图石阶可前往下层`;
}

/**
 * Resolves a concise transient whisper when `{ type: 'interact' }` in `explore` phase
 * emits a bare `'interacted'` event on an empty tile or already-spent POI.
 * Returns `null` for non-explore phases, pending offers, stairs tiles, real POI activations,
 * `action_ignored` steps, or malformed/revoked-Proxy inputs.
 */
export function resolveExploreEmptyInteractWhisper(
  prevState: RunState | null | undefined,
  nextState: RunState | null | undefined,
): string | null {
  if (!isSafeNonArrayObject(prevState) || !isSafeNonArrayObject(nextState)) {
    return null;
  }
  if (
    readSafeSceneProp(prevState, 'phase') !== 'explore' ||
    readSafeSceneProp(nextState, 'phase') !== 'explore'
  ) {
    return null;
  }
  const prevBattle = readSafeSceneProp(prevState, 'battle');
  const nextBattle = readSafeSceneProp(nextState, 'battle');
  if (
    (prevBattle !== null && prevBattle !== undefined) ||
    (nextBattle !== null && nextBattle !== undefined)
  ) {
    return null;
  }
  if (hasAnyPendingExploreOfferForInteract(nextState)) {
    return null;
  }
  if (!hasBareExploreInteractEvent(readSafeSceneProp(nextState, 'lastEvents'))) {
    return null;
  }
  const dungeon = readSafeSceneProp(nextState, 'dungeon');
  if (!isSafeNonArrayObject(dungeon)) {
    return null;
  }
  const playerPos = readSafePointCoords(readSafeSceneProp(dungeon, 'playerPos'));
  if (playerPos === null) {
    return null;
  }
  const rawStairsPos = readSafeSceneProp(dungeon, 'stairsPos');
  if (rawStairsPos === SCENE_PROP_READ_FAILED) {
    return null;
  }
  let stairsPos: { readonly x: number; readonly y: number } | null = null;
  if (rawStairsPos != null) {
    if (!isSafeNonArrayObject(rawStairsPos)) {
      return null;
    }
    stairsPos = readSafePointCoords(rawStairsPos);
    if (stairsPos === null || (stairsPos.x === playerPos.x && stairsPos.y === playerPos.y)) {
      return null;
    }
  } else {
    const rawW = readSafeSceneProp(dungeon, 'width');
    const rawH = readSafeSceneProp(dungeon, 'height');
    const rawTiles = readSafeSceneProp(dungeon, 'tiles');
    if (
      typeof rawW === 'number' &&
      typeof rawH === 'number' &&
      Number.isInteger(rawW) &&
      Number.isInteger(rawH) &&
      rawW > 0 &&
      rawH > 0 &&
      rawW <= 128 &&
      rawH <= 128 &&
      playerPos.x >= 0 &&
      playerPos.x < rawW &&
      playerPos.y >= 0 &&
      playerPos.y < rawH &&
      Array.isArray(rawTiles)
    ) {
      const idx = playerPos.y * rawW + playerPos.x;
      try {
        if (
          Object.prototype.hasOwnProperty.call(rawTiles, idx) &&
          rawTiles[idx] === 'stairs_down'
        ) {
          return null;
        }
      } catch {
        return null;
      }
    }
  }
  const stairsUnlocked = readSafeSceneProp(dungeon, 'stairsUnlocked') === true;
  const stairsRevealed = stairsUnlocked && isExploreStairsDiscovered(dungeon, stairsPos);
  const rawFloor = readSafeSceneProp(nextState, 'floor');
  const rawMaxFloors = readSafeSceneProp(nextState, 'maxFloors');
  const safeFloor =
    typeof rawFloor === 'number' && Number.isFinite(rawFloor) ? Math.trunc(rawFloor) : 0;
  const safeMaxFloors =
    typeof rawMaxFloors === 'number' && Number.isFinite(rawMaxFloors)
      ? Math.trunc(rawMaxFloors)
      : 0;
  const isFinalFloor =
    safeFloor >= 1 && safeMaxFloors >= 1 && safeFloor >= safeMaxFloors;
  const spentPoi = hasSpentExploreLandmarkAtPos(nextState, playerPos.x, playerPos.y);
  const tick = readSafeSceneProp(nextState, 'tick');
  return formatExploreEmptyInteractWhisper({
    tick,
    spentPoi,
    stairsUnlocked,
    stairsRevealed,
    isFinalFloor,
  });
}

/**
 * Brief impact-confirmation guard beat for battle-overlapping confirm keys (`Space`/`Enter`/`NumpadEnter`)
 * during post-battle victory/pact outro: absorbs accidental killing-blow double-taps immediately after
 * battle exit while letting deliberate follow-up confirms fast-finish the outro crisply without waiting
 * the full 740ms–1180ms tail.
 */
export const BATTLE_OUTRO_CONFIRM_GUARD_SEC = 0.22;
export const BATTLE_OUTRO_CONFIRM_GUARD_REDUCED_SEC = 0.14;

export type ExploreOutroConfirmAction = 'dismiss' | 'interact';

/**
 * Maps a confirm key (`Space` -> `'dismiss'`, `Enter`/`NumpadEnter` -> `'interact'`), with empty-code
 * fallback to `event.key`, failing closed on all battle-only and hostile inputs.
 */
export function resolveExploreConfirmOutroAction(
  code: unknown,
  key?: unknown,
): ExploreOutroConfirmAction | null {
  if (typeof code === 'string' && code.length > 0) {
    if (code === 'Space') {
      return 'dismiss';
    }
    if (code === 'Enter' || code === 'NumpadEnter') {
      return 'interact';
    }
    return null;
  }
  if (typeof key === 'string' && key.length > 0) {
    if (key === ' ') {
      return 'dismiss';
    }
    if (key === 'Enter') {
      return 'interact';
    }
  }
  return null;
}

const MAX_INTERACT_FLOOR_THEME_NODES = 64;
const MAX_INTERACT_PARTY_SCAN = 64;

function readSafeArrayLenOnce(
  raw: unknown,
  cap: number,
  rejectOverCap = false,
): { readonly arr: readonly unknown[]; readonly scanLen: number; readonly exactLen: number } | null {
  if (typeof raw !== 'object' || raw === null) {
    return null;
  }
  try {
    if (!Array.isArray(raw)) {
      return null;
    }
    const len = raw.length;
    if (typeof len !== 'number' || !Number.isInteger(len) || len <= 0) {
      return null;
    }
    if (rejectOverCap && len > cap) {
      return null;
    }
    return { arr: raw, scanLen: len > cap ? cap : len, exactLen: len };
  } catch {
    return null;
  }
}

function hasLivingExplorePartyMember(rawParty: unknown): boolean {
  if (!isSafeNonArrayObject(rawParty)) {
    return false;
  }
  const membersSnap = readSafeArrayLenOnce(
    readSafeSceneProp(rawParty, 'members'),
    MAX_INTERACT_PARTY_SCAN,
    false,
  );
  if (membersSnap === null) {
    return false;
  }
  for (let i = 0; i < membersSnap.scanLen; i += 1) {
    const member = readOwnArrayElementSafe(membersSnap.arr, i);
    if (!isSafeNonArrayObject(member)) {
      continue;
    }
    const hp = readSafeSceneProp(member, 'hp');
    if (typeof hp === 'number' && Number.isFinite(hp) && hp > 0) {
      return true;
    }
  }
  return false;
}

function isPendingModeIdSetOrFailed(state: object, pendingKey: string): boolean {
  const rawPending = readSafeSceneProp(state, pendingKey);
  if (rawPending === SCENE_PROP_READ_FAILED) {
    return true;
  }
  return typeof rawPending === 'string' && rawPending.trim().length > 0;
}

function hasMatchingInteractPoiAtPos(
  rawList: unknown,
  px: number,
  py: number,
  flagKey: string,
): boolean {
  const snap = readSafeArrayLenOnce(rawList, MAX_EMPTY_INTERACT_NODES_SCAN, false);
  if (snap === null) {
    return false;
  }
  for (let i = 0; i < snap.scanLen; i += 1) {
    const item = readOwnArrayElementSafe(snap.arr, i);
    if (!isSafeNonArrayObject(item) || readSafeSceneProp(item, flagKey) !== false) {
      continue;
    }
    const pos = readSafePointCoords(readSafeSceneProp(item, 'pos'));
    if (pos !== null && pos.x === px && pos.y === py) {
      return true;
    }
  }
  return false;
}

function hasMatchingFloorThemeNodeAtPos(
  rawList: unknown,
  px: number,
  py: number,
  wantState: 'dim' | 'unlit',
): boolean {
  const snap = readSafeArrayLenOnce(rawList, MAX_INTERACT_FLOOR_THEME_NODES, true);
  if (snap === null) {
    return false;
  }
  for (let i = 0; i < snap.scanLen; i += 1) {
    const item = readOwnArrayElementSafe(snap.arr, i);
    if (!isSafeNonArrayObject(item)) {
      continue;
    }
    const id = readSafeSceneProp(item, 'id');
    if (typeof id !== 'string' || id.length === 0) {
      continue;
    }
    if (readSafeSceneProp(item, 'state') !== wantState) {
      continue;
    }
    const rawPos = readSafeSceneProp(item, 'pos');
    if (!isSafeNonArrayObject(rawPos)) {
      continue;
    }
    const x = readSafeSceneProp(rawPos, 'x');
    const y = readSafeSceneProp(rawPos, 'y');
    if (
      typeof x === 'number' &&
      Number.isSafeInteger(x) &&
      typeof y === 'number' &&
      Number.isSafeInteger(y) &&
      x === px &&
      y === py
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Fail-closed check determining whether `{ type: 'interact' }` at the player's current
 * explore position would activate a real, usable landmark (unlocked stairs, unclaimed shrine,
 * unused sanctuary/altar, unopened vault, unresolved elite trial, claimable secret room,
 * adjacent unrevealed cracked secret wall, dim 1F courtyard hearth, or unlit 2F stele brazier).
 * Snapshots every mode flag, pending offer, array `.length`, and element strictly once (zero
 * TOCTOU) and fails closed on dead party, malformed/revoked `stairsPos`, or hostile inputs.
 */
export function hasUsableExploreInteractTargetAtPlayer(
  state: RunState | null | undefined,
): boolean {
  if (!isSafeNonArrayObject(state)) {
    return false;
  }
  if (readSafeSceneProp(state, 'phase') !== 'explore') {
    return false;
  }
  const battle = readSafeSceneProp(state, 'battle');
  if (battle !== null && battle !== undefined) {
    return false;
  }
  if (!hasLivingExplorePartyMember(readSafeSceneProp(state, 'party'))) {
    return false;
  }
  const pendingShrine = readSafeSceneProp(state, 'pendingShrineOffer');
  if (pendingShrine === SCENE_PROP_READ_FAILED || pendingShrine != null) {
    return false;
  }
  const rewardMode = readSafeSceneProp(state, 'battleRewardMode');
  if (rewardMode === SCENE_PROP_READ_FAILED) {
    return false;
  }
  if (rewardMode === true) {
    const pendingReward = readSafeSceneProp(state, 'pendingBattleReward');
    if (pendingReward === SCENE_PROP_READ_FAILED || pendingReward != null) {
      return false;
    }
  }
  const sanctuaryMode = readSafeSceneProp(state, 'sanctuaryMode');
  if (sanctuaryMode === SCENE_PROP_READ_FAILED) {
    return false;
  }
  if (sanctuaryMode === true && isPendingModeIdSetOrFailed(state, 'pendingSanctuaryId')) {
    return false;
  }
  const vaultMode = readSafeSceneProp(state, 'vaultMode');
  if (vaultMode === SCENE_PROP_READ_FAILED) {
    return false;
  }
  if (vaultMode === true && isPendingModeIdSetOrFailed(state, 'pendingVaultId')) {
    return false;
  }
  const altarMode = readSafeSceneProp(state, 'altarMode');
  if (altarMode === SCENE_PROP_READ_FAILED) {
    return false;
  }
  if (altarMode === true && isPendingModeIdSetOrFailed(state, 'pendingAltarId')) {
    return false;
  }
  const eliteTrialMode = readSafeSceneProp(state, 'eliteTrialMode');
  if (eliteTrialMode === SCENE_PROP_READ_FAILED) {
    return false;
  }
  if (eliteTrialMode === true && isPendingModeIdSetOrFailed(state, 'pendingEliteTrialId')) {
    return false;
  }

  const dungeon = readSafeSceneProp(state, 'dungeon');
  if (!isSafeNonArrayObject(dungeon)) {
    return false;
  }
  const playerPos = readSafePointCoords(readSafeSceneProp(dungeon, 'playerPos'));
  if (playerPos === null) {
    return false;
  }
  const px = playerPos.x;
  const py = playerPos.y;
  const rawStairsPos = readSafeSceneProp(dungeon, 'stairsPos');
  if (rawStairsPos === SCENE_PROP_READ_FAILED) {
    return false;
  }
  if (rawStairsPos != null) {
    const stairsPos = readSafePointCoords(rawStairsPos);
    if (stairsPos === null) {
      return false;
    }
    if (stairsPos.x === px && stairsPos.y === py) {
      return readSafeSceneProp(dungeon, 'stairsUnlocked') === true;
    }
  }
  if (hasMatchingInteractPoiAtPos(readSafeSceneProp(dungeon, 'shrines'), px, py, 'claimed')) {
    return true;
  }
  if (
    sanctuaryMode === true &&
    hasMatchingInteractPoiAtPos(readSafeSceneProp(dungeon, 'sanctuaries'), px, py, 'used')
  ) {
    return true;
  }
  if (
    vaultMode === true &&
    hasMatchingInteractPoiAtPos(readSafeSceneProp(dungeon, 'vaults'), px, py, 'opened')
  ) {
    return true;
  }
  if (
    altarMode === true &&
    hasMatchingInteractPoiAtPos(readSafeSceneProp(dungeon, 'altars'), px, py, 'used')
  ) {
    return true;
  }
  if (
    eliteTrialMode === true &&
    hasMatchingInteractPoiAtPos(readSafeSceneProp(dungeon, 'eliteTrials'), px, py, 'resolved')
  ) {
    return true;
  }
  const secretRoomMode = readSafeSceneProp(state, 'secretRoomMode');
  if (secretRoomMode === SCENE_PROP_READ_FAILED) {
    return false;
  }
  if (secretRoomMode === true) {
    const srSnap = readSafeArrayLenOnce(
      readSafeSceneProp(dungeon, 'secretRooms'),
      MAX_EMPTY_INTERACT_NODES_SCAN,
      false,
    );
    if (srSnap !== null) {
      let gridLoaded = false;
      let gridWidth = 0;
      let gridHeight = 0;
      let gridTiles: readonly unknown[] | null = null;
      for (let i = 0; i < srSnap.scanLen; i += 1) {
        const item = readOwnArrayElementSafe(srSnap.arr, i);
        if (!isSafeNonArrayObject(item)) {
          continue;
        }
        const id = readSafeSceneProp(item, 'id');
        if (typeof id !== 'string' || id.trim().length === 0) {
          continue;
        }
        const kind = readSafeSceneProp(item, 'kind');
        if (kind !== 'relic_cache' && kind !== 'shrine_alcove' && kind !== 'lore_vault') {
          continue;
        }
        const revealed = readSafeSceneProp(item, 'revealed');
        if (typeof revealed !== 'boolean') {
          continue;
        }
        if (readSafeSceneProp(item, 'claimed') !== false) {
          continue;
        }
        const pos = readSafePointCoords(readSafeSceneProp(item, 'pos'));
        const cw = readSafePointCoords(readSafeSceneProp(item, 'crackedWallPos'));
        if (pos === null || cw === null) {
          continue;
        }
        if (revealed) {
          if (pos.x === px && pos.y === py) {
            return true;
          }
          continue;
        }
        if (Math.abs(cw.x - px) + Math.abs(cw.y - py) !== 1) {
          continue;
        }
        if (!gridLoaded) {
          gridLoaded = true;
          const rawW = readSafeSceneProp(dungeon, 'width');
          const rawH = readSafeSceneProp(dungeon, 'height');
          const width =
            typeof rawW === 'number' &&
            Number.isInteger(rawW) &&
            rawW >= 3 &&
            rawW <= MAX_EMPTY_INTERACT_GRID_DIM
              ? rawW
              : 0;
          const height =
            typeof rawH === 'number' &&
            Number.isInteger(rawH) &&
            rawH >= 3 &&
            rawH <= MAX_EMPTY_INTERACT_GRID_DIM
              ? rawH
              : 0;
          if (width > 0 && height > 0) {
            const expectedCells = width * height;
            const tilesSnap = readSafeArrayLenOnce(
              readSafeSceneProp(dungeon, 'tiles'),
              MAX_EMPTY_INTERACT_GRID_CELLS,
              true,
            );
            if (tilesSnap !== null && tilesSnap.exactLen === expectedCells) {
              gridWidth = width;
              gridHeight = height;
              gridTiles = tilesSnap.arr;
            }
          }
        }
        if (
          gridTiles !== null &&
          cw.x >= 1 &&
          cw.x <= gridWidth - 2 &&
          cw.y >= 1 &&
          cw.y <= gridHeight - 2
        ) {
          const tileIdx = cw.y * gridWidth + cw.x;
          if (readOwnArrayElementSafe(gridTiles, tileIdx) === 'wall') {
            return true;
          }
        }
      }
    }
  }
  const floorThemeMode = readSafeSceneProp(state, 'floorThemeMode');
  if (floorThemeMode === SCENE_PROP_READ_FAILED) {
    return false;
  }
  if (floorThemeMode === true) {
    const floorTheme = readSafeSceneProp(state, 'floorTheme');
    if (isSafeNonArrayObject(floorTheme)) {
      const ruleId = readSafeSceneProp(floorTheme, 'ruleId');
      if (
        ruleId === 'standard_lantern' &&
        hasMatchingFloorThemeNodeAtPos(
          readSafeSceneProp(floorTheme, 'courtyardHearths'),
          px,
          py,
          'dim',
        )
      ) {
        return true;
      }
      if (
        ruleId === 'stele_mist' &&
        hasMatchingFloorThemeNodeAtPos(
          readSafeSceneProp(floorTheme, 'steleBraziers'),
          px,
          py,
          'unlit',
        )
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Identifies a canonical explore interact press (`KeyE`, or empty-code fallback `e`/`E`).
 */
export function resolveExploreInteractKey(code: unknown, key?: unknown): boolean {
  if (typeof code === 'string' && code.length > 0) {
    return code === 'KeyE';
  }
  return key === 'e' || key === 'E';
}

export interface ExploreOutroConfirmGuardContext {
  readonly isPreview: boolean;
  readonly phase: RunState['phase'] | undefined;
  readonly isRepeat: boolean;
  readonly isBattleEntranceLocked: boolean;
  readonly isAnyModalOrPendingChoiceOpen: boolean;
  readonly hasActiveBattleOutro: boolean;
  readonly outroElapsedSec: number;
  readonly reducedMotion: boolean;
  readonly code: unknown;
  readonly key?: unknown;
  readonly hasUsableInteractTarget?: boolean;
}

/**
 * Fail-closed guard determining whether a fresh non-repeat confirm press (`Space`/`Enter`/`NumpadEnter`)
 * has cleared the brief killing-blow impact beat and may cleanly fast-finish an active battle outro:
 * - `Space` always resolves to `'dismiss'` (in-place dismiss, 0 ticks, preserves victory/pact whisper),
 * - `Enter`/`NumpadEnter` resolves to `'interact'` only when `hasUsableInteractTarget === true`,
 *   otherwise `'dismiss'` (in-place dismiss, avoiding empty/spent-tile whisper overwrites).
 */
export function canFastFinishBattleOutroForExploreConfirm(
  ctx: ExploreOutroConfirmGuardContext,
): ExploreOutroConfirmAction | null {
  if (!isSafeNonArrayObject(ctx)) {
    return null;
  }
  const isPreview = readSafeSceneProp(ctx, 'isPreview');
  const phase = readSafeSceneProp(ctx, 'phase');
  const isRepeat = readSafeSceneProp(ctx, 'isRepeat');
  const isBattleEntranceLocked = readSafeSceneProp(ctx, 'isBattleEntranceLocked');
  const isAnyModalOrPendingChoiceOpen = readSafeSceneProp(ctx, 'isAnyModalOrPendingChoiceOpen');
  const hasActiveBattleOutro = readSafeSceneProp(ctx, 'hasActiveBattleOutro');
  const outroElapsedSec = readSafeSceneProp(ctx, 'outroElapsedSec');
  const reducedMotion = readSafeSceneProp(ctx, 'reducedMotion');
  const hasUsableInteractTarget = readSafeSceneProp(ctx, 'hasUsableInteractTarget');
  if (
    isPreview !== false ||
    phase !== 'explore' ||
    isRepeat !== false ||
    isBattleEntranceLocked !== false ||
    isAnyModalOrPendingChoiceOpen !== false ||
    hasActiveBattleOutro !== true ||
    typeof reducedMotion !== 'boolean' ||
    typeof outroElapsedSec !== 'number' ||
    !Number.isFinite(outroElapsedSec) ||
    outroElapsedSec < 0 ||
    (hasUsableInteractTarget !== undefined && typeof hasUsableInteractTarget !== 'boolean')
  ) {
    return null;
  }
  const guardSec = reducedMotion
    ? BATTLE_OUTRO_CONFIRM_GUARD_REDUCED_SEC
    : BATTLE_OUTRO_CONFIRM_GUARD_SEC;
  if (outroElapsedSec + 1e-6 < guardSec) {
    return null;
  }
  const code = readSafeSceneProp(ctx, 'code');
  const key = readSafeSceneProp(ctx, 'key');
  if (code === SCENE_PROP_READ_FAILED || key === SCENE_PROP_READ_FAILED) {
    return null;
  }
  const confirmAction = resolveExploreConfirmOutroAction(code, key);
  if (confirmAction === null) {
    return null;
  }
  return confirmAction === 'interact' && hasUsableInteractTarget === true
    ? 'interact'
    : 'dismiss';
}

export interface ExploreOutroPointerDismissGuardContext {
  readonly isPreview: boolean;
  readonly phase: RunState['phase'] | undefined;
  readonly hasActiveBattleOutro: boolean;
  readonly isBattleEntranceLocked: boolean;
  readonly isAnyModalOrPendingChoiceOpen: boolean;
}

/**
 * Fail-closed guard determining whether a primary canvas click may dismiss an active battle outro
 * in place (0 ticks consumed, 0 blind movement) to return immediately to explore stage control.
 */
export function canFastFinishBattleOutroForPointerClick(
  ctx: ExploreOutroPointerDismissGuardContext,
): boolean {
  if (!isSafeNonArrayObject(ctx)) {
    return false;
  }
  return (
    readSafeSceneProp(ctx, 'isPreview') === false &&
    readSafeSceneProp(ctx, 'phase') === 'explore' &&
    readSafeSceneProp(ctx, 'hasActiveBattleOutro') === true &&
    readSafeSceneProp(ctx, 'isBattleEntranceLocked') === false &&
    readSafeSceneProp(ctx, 'isAnyModalOrPendingChoiceOpen') === false
  );
}

/**
 * Returns `true` when an active battle outro belongs to a Boss victory whose banner/audio
 * must be flushed & preserved on early dismiss instead of hard-resetting `bossStageDirector`.
 */
export function shouldPreserveBossVictoryOnOutroDismiss(
  pendingCeremonies: unknown,
  lastEvents: unknown,
  outroBossStage: unknown,
): boolean {
  const ceremonies = readSafeBoundedArray(pendingCeremonies);
  if (ceremonies !== null) {
    const n = getSafeBoundedScanCount(ceremonies, 32);
    for (let i = 0; i < n; i += 1) {
      const entry = readOwnArrayElementSafe(ceremonies, i);
      if (isSafeNonArrayObject(entry) && readSafeSceneProp(entry, 'isVictoryCeremony') === true) {
        return true;
      }
    }
  }
  const events = readSafeBoundedArray(lastEvents);
  if (events !== null) {
    const n = getSafeBoundedScanCount(events, 64);
    for (let i = 0; i < n; i += 1) {
      const ev = readOwnArrayElementSafe(events, i);
      if (isSafeNonArrayObject(ev) && readSafeSceneProp(ev, 'type') === 'boss_defeated') {
        return true;
      }
    }
  }
  if (!isSafeNonArrayObject(outroBossStage)) {
    return false;
  }
  try {
    return normalizeBossStage(outroBossStage as unknown as BattleView['bossStage']) !== null;
  } catch {
    return false;
  }
}

/**
 * Resolves a fresh explore action (`'move'` or `'interact'`) from a key press during explore
 * or post-battle exit buffering, with empty-code fallback and zero prototype pollution.
 */
export function resolveExploreMoveOrInteractAction(
  code: unknown,
  key?: unknown,
):
  | { readonly kind: 'move'; readonly code: string; readonly dir: Direction }
  | { readonly kind: 'interact' }
  | null {
  const move = resolveExploreMoveKey(code, key);
  if (move !== null) {
    return { kind: 'move', code: move.code, dir: move.dir };
  }
  return resolveExploreInteractKey(code, key) ? { kind: 'interact' } : null;
}

/**
 * Advances `battleOutroElapsedSec` safely on finite positive `dtSec`, sanitizing non-finite
 * or negative initial values to `0` and clamping finite overflow so bare prototype stubs and
 * extreme values never produce `NaN` or `Infinity`.
 */
export function advanceBattleOutroElapsedSec(prevElapsedSec: unknown, dtSec: number): number {
  const base =
    typeof prevElapsedSec === 'number' && Number.isFinite(prevElapsedSec) && prevElapsedSec > 0
      ? prevElapsedSec
      : 0;
  if (!Number.isFinite(dtSec) || dtSec <= 0) {
    return base;
  }
  const next = base + dtSec;
  return Number.isFinite(next) ? next : base;
}

/**
 * Resolves the post-battle outro key decision in one single-pass helper call (strictly reading
 * every `ctx` property at most once — zero TOCTOU double-reads):
 * - `'dismiss'` when `Space`, or `Enter`/`NumpadEnter` without a usable landmark, clears the impact guard beat,
 * - `'interact'` when `Enter`/`NumpadEnter` with `hasUsableInteractTarget === true` clears the impact guard beat,
 * - `'block'` when the key is a battle-overlapping key or early confirm key that must be swallowed,
 * - `null` when the key is allowed to fall through (e.g. WASD/Arrows/`KeyE`/`Escape`) or on
 *   preview / inactive-outro / hostile-input fail-closed conditions.
 */
export function resolveBattleOutroKeyDecision(
  ctx: ExploreOutroConfirmGuardContext,
  isBlockedOutroKey: (code: string) => boolean,
): ExploreOutroConfirmAction | 'block' | null {
  if (!isSafeNonArrayObject(ctx)) {
    return null;
  }
  const isPreview = readSafeSceneProp(ctx, 'isPreview');
  const hasActiveBattleOutro = readSafeSceneProp(ctx, 'hasActiveBattleOutro');
  if (isPreview !== false || hasActiveBattleOutro !== true) {
    return null;
  }
  const phase = readSafeSceneProp(ctx, 'phase');
  const isRepeat = readSafeSceneProp(ctx, 'isRepeat');
  const isBattleEntranceLocked = readSafeSceneProp(ctx, 'isBattleEntranceLocked');
  const isAnyModalOrPendingChoiceOpen = readSafeSceneProp(ctx, 'isAnyModalOrPendingChoiceOpen');
  const outroElapsedSec = readSafeSceneProp(ctx, 'outroElapsedSec');
  const reducedMotion = readSafeSceneProp(ctx, 'reducedMotion');
  const hasUsableInteractTarget = readSafeSceneProp(ctx, 'hasUsableInteractTarget');
  const code = readSafeSceneProp(ctx, 'code');
  const key = readSafeSceneProp(ctx, 'key');
  if (
    code === SCENE_PROP_READ_FAILED ||
    key === SCENE_PROP_READ_FAILED ||
    hasUsableInteractTarget === SCENE_PROP_READ_FAILED
  ) {
    return null;
  }
  const confirmAction = resolveExploreConfirmOutroAction(code, key);
  if (
    confirmAction !== null &&
    phase === 'explore' &&
    isRepeat === false &&
    isBattleEntranceLocked === false &&
    isAnyModalOrPendingChoiceOpen === false &&
    typeof reducedMotion === 'boolean' &&
    typeof outroElapsedSec === 'number' &&
    Number.isFinite(outroElapsedSec) &&
    outroElapsedSec >= 0 &&
    (hasUsableInteractTarget === undefined || typeof hasUsableInteractTarget === 'boolean')
  ) {
    const guardSec = reducedMotion
      ? BATTLE_OUTRO_CONFIRM_GUARD_REDUCED_SEC
      : BATTLE_OUTRO_CONFIRM_GUARD_SEC;
    if (outroElapsedSec + 1e-6 >= guardSec) {
      return confirmAction === 'interact' && hasUsableInteractTarget === true
        ? 'interact'
        : 'dismiss';
    }
  }
  if (confirmAction !== null) {
    return 'block';
  }
  if (typeof code === 'string' && typeof isBlockedOutroKey === 'function') {
    try {
      if (isBlockedOutroKey(code) === true) {
        return 'block';
      }
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Computes the base post-battle outro duration in seconds for a battle victory/pact exit.
 */
export function computeBaseBattleOutroDurationSec(
  pactSucceeded: boolean,
  hasStagedBindConverge: boolean,
  reducedMotion: boolean,
  reducedStimulus: boolean,
): number {
  const isReducedMotion = reducedMotion === true;
  const isReducedStimulus = reducedStimulus === true;
  if (pactSucceeded === true) {
    if (hasStagedBindConverge === true) {
      return isReducedMotion ? 0.62 : isReducedStimulus ? 0.96 : 1.18;
    }
    return isReducedMotion ? 0.46 : isReducedStimulus ? 0.64 : 0.82;
  }
  return isReducedMotion ? 0.42 : isReducedStimulus ? 0.56 : 0.74;
}

/**
 * Computes the live calm-mode clamp ceiling for `battleOutroRemainingSec` when switching into
 * `reducedMotion` or OS `reducedStimulus` mid-outro.
 */
export function computeCalmBattleOutroClampSec(
  reducedMotion: boolean,
  hideFoePlate: boolean,
  nonStagedPact: boolean,
): number {
  const hideFoe = hideFoePlate === true;
  const nonStaged = nonStagedPact === true;
  if (reducedMotion === true) {
    return hideFoe ? (nonStaged ? 0.46 : 0.62) : 0.42;
  }
  return hideFoe ? (nonStaged ? 0.64 : 0.96) : 0.56;
}

/**
 * Converts a buffered post-battle exit token (`Direction | 'interact'`) into a sim `Input`,
 * returning `null` for empty/unrecognized values.
 */
export function toQueuedPostBattleExitInput(
  token: Direction | 'interact' | null | undefined,
): Input | null {
  if (token === 'interact') {
    return { type: 'interact' };
  }
  if (token === 'up' || token === 'down' || token === 'left' || token === 'right') {
    return { type: 'move', dir: token };
  }
  return null;
}

/**
 * Evaluates whether a battle-outro key decision should be resolved from positional scene flags
 * without allocating a guard context object inside `ExploreScene.ts`.
 */
export function resolveBattleOutroKeyPress(
  phase: RunState['phase'] | undefined,
  isRepeat: boolean,
  isBattleEntranceLocked: boolean,
  isAnyModalOrPendingChoiceOpen: boolean,
  outroElapsedSec: number,
  reducedMotion: boolean,
  code: unknown,
  key: unknown,
  isBlockedOutroKey: (c: string) => boolean,
  hasUsableInteractTarget?: boolean,
): ExploreOutroConfirmAction | 'block' | null {
  return resolveBattleOutroKeyDecision(
    {
      isPreview: false,
      phase,
      isRepeat,
      isBattleEntranceLocked,
      isAnyModalOrPendingChoiceOpen,
      hasActiveBattleOutro: true,
      outroElapsedSec,
      reducedMotion,
      code,
      key,
      ...(hasUsableInteractTarget !== undefined ? { hasUsableInteractTarget } : {}),
    },
    isBlockedOutroKey,
  );
}
