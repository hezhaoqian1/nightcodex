/**
 * Pure, Phaser-free presentation helpers shared by ExploreScene and headless tests.
 * Strictly read-only presentation logic: zero gameplay math, RNG, or state mutation.
 */

import { CONTENT_PACK } from '../data/content-pack';
import type { BattleEntrancePhase } from '../render/battleEntrance';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type FogState, type Point2D } from '../render/coords';
import { ELEMENT_LABELS, PALETTE, type ElementId } from '../render/palette';
import type {
  BattleState,
  ContentPack,
  CreatureInstance,
  EncounterTier,
  PactConditionDef,
  Rarity,
  RelicDef,
  RunState,
  SkillDef,
  SpeciesDef,
  TileKind,
  WuXingRelation,
} from '../sim/index';
import { readEotWarningDefenseMeta } from '../ui/liveAdapter';
import type { OnboardingHintView, SkillSlotView, UiViewModel, UnitView } from '../ui/viewModel';

export interface SimpleRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface StageBoxRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type MotionMode = 'full' | 'reduced';

export const MOTION_MODE_STORAGE_KEY = 'nightcodex.ui.motionMode.v1';

/**
 * Reads the persisted user animation preference (`'full'` | `'reduced'`),
 * returning `null` when unset or inaccessible (e.g., sandboxed iframe SecurityError).
 */
export function loadStoredMotionMode(): MotionMode | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const storage = window.localStorage;
    if (!storage) {
      return null;
    }
    const raw = storage.getItem(MOTION_MODE_STORAGE_KEY);
    if (raw === 'full' || raw === 'reduced') {
      return raw;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Persists the user animation preference (`'full'` | `'reduced'`) to localStorage.
 */
export function saveStoredMotionMode(mode: MotionMode): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    const storage = window.localStorage;
    if (!storage) {
      return;
    }
    storage.setItem(MOTION_MODE_STORAGE_KEY, mode);
  } catch {
    // Ignore storage quota / privacy mode / SecurityError failures
  }
}

/**
 * Resolves the effective animation presentation mode (`'full'` | `'reduced'`).
 * - Always defaults to `'full'` so players always experience the full battle entrance staging
 *   and combat animations regardless of OS `prefers-reduced-motion`.
 * - `'reduced'` (`动画：精简`) only activates when the player explicitly selects it in settings.
 * - Spatial/positional continuity (walk glide, roamer glide, battle lunge/recoil/faint) is NEVER disabled.
 */
export function resolveEffectiveMotionMode(
  storedChoice: MotionMode | null,
  _osPrefersReducedMotion: boolean,
): MotionMode {
  return storedChoice ?? 'full';
}

/**
 * Resolves whether vestibular/photosensitive stimuli (screen shake & hit-flash) should be lowered.
 * - Active whenever the player explicitly chooses `'reduced'` OR OS `prefers-reduced-motion: reduce` is on.
 */
export function resolveReducedStimulus(
  storedChoice: MotionMode | null,
  osPrefersReducedMotion: boolean,
): boolean {
  return storedChoice === 'reduced' || osPrefersReducedMotion;
}

/**
 * Safely invokes `window.matchMedia(query)`, returning `null` if unavailable,
 * nullish, malformed, or throwing (e.g., restricted iframes / embedded WebViews).
 */
export function safeMatchMedia(query: string): MediaQueryList | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    if (typeof window.matchMedia !== 'function') {
      return null;
    }
    const mql = window.matchMedia(query);
    if (mql === null || mql === undefined || typeof mql.matches !== 'boolean') {
      return null;
    }
    return mql;
  } catch {
    return null;
  }
}

export function detectOsReducedMotion(): boolean {
  return safeMatchMedia('(prefers-reduced-motion: reduce)')?.matches === true;
}

export interface StageRedrawDecisionInput {
  readonly stageDirty: boolean;
  readonly hasActiveVfx: boolean;
  readonly codexOpen: boolean;
  readonly settlementOpen: boolean;
  readonly shrineOfferOpen?: boolean;
  readonly pactReplaceOpen?: boolean;
  readonly sanctuaryOpen?: boolean;
  readonly reducedMotion: boolean;
  readonly frameAccumSec: number;
  readonly intervalSec: number;
  readonly vfxIntervalSec?: number;
}

// Tolerance below 16.67ms (1/75s = 13.33ms) absorbs Windows/DWM 60Hz VSync jitter
// (14.5-17.8ms) and 75Hz panels without dropping frames (which would otherwise double-step
// smooth glides to ~0.21-0.24 tiles on the following frame) while still pacing 120Hz/144Hz panels.
const DEFAULT_VFX_INTERVAL_SEC = 1 / 75;

/**
 * Decides whether ExploreScene should redraw its 1280x720 stage canvas on an update tick.
 * Always redraws immediately when dirty; caps active VFX redraws at 60 FPS so 120-144Hz
 * displays do not upload full textures on every vsync; pauses idle redraws when an opaque
 * modal covers the stage or `prefers-reduced-motion` is enabled.
 */
export function shouldIdleRedrawStage(input: StageRedrawDecisionInput): boolean {
  if (input.stageDirty) {
    return true;
  }
  if (
    input.codexOpen ||
    input.settlementOpen ||
    input.shrineOfferOpen === true ||
    input.pactReplaceOpen === true ||
    input.sanctuaryOpen === true
  ) {
    return false;
  }
  if (input.hasActiveVfx) {
    const vfxCap = input.vfxIntervalSec ?? DEFAULT_VFX_INTERVAL_SEC;
    return input.frameAccumSec >= vfxCap;
  }
  if (input.reducedMotion) {
    return false;
  }
  return input.frameAccumSec >= input.intervalSec;
}

const STAGE_PREVENT_DEFAULT_CODES: ReadonlySet<string> = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Space',
]);

export interface StageKeyDefaultContext {
  readonly codexOpen: boolean;
  readonly settlementOpen: boolean;
  readonly shrineOfferOpen?: boolean;
  readonly pactReplaceOpen?: boolean;
  readonly sanctuaryOpen?: boolean;
  readonly baseCampOpen?: boolean;
  readonly isInteractiveTarget: boolean;
}

/**
 * Decides whether ExploreScene should call `preventDefault()` on a stage keydown event.
 * Preserves native Spacebar activation for any focused `<button>` / interactive control
 * while still preventing unintended page scroll on non-interactive canvas/backdrop targets.
 */
export function shouldPreventStageKeyDefault(
  code: string,
  ctx: StageKeyDefaultContext,
): boolean {
  if (!STAGE_PREVENT_DEFAULT_CODES.has(code)) {
    return false;
  }
  if (code === 'Space' && ctx.isInteractiveTarget) {
    return false;
  }
  if (
    ctx.codexOpen &&
    ctx.isInteractiveTarget &&
    (code === 'ArrowUp' || code === 'ArrowDown' || code === 'ArrowLeft' || code === 'ArrowRight')
  ) {
    return false;
  }
  return true;
}

/**
 * Computes Y top coordinate for an explore encounter status pill (`追击 · 距1` / `镇守`).
 * Flips above the encounter tile when the player stands immediately south so the pill
 * never collides with the player lantern-bearer token.
 */
export function computeEncounterStatusPillY(
  encPos: Point2D,
  playerPos: Point2D,
  encCenterY: number,
  tileSize: number,
  pillH = 20,
): number {
  const playerDirectlySouth =
    playerPos.y > encPos.y &&
    playerPos.y - encPos.y <= 1 &&
    Math.abs(playerPos.x - encPos.x) <= 1;
  if (playerDirectlySouth) {
    return encCenterY - tileSize * 0.5 - pillH - 4;
  }
  return encCenterY + tileSize * 0.5 + 4;
}

/**
 * Projects the center of a DOM element's viewport bounding rect into logical canvas
 * coordinates (1280x720) so VFX targets like `bind_success` land accurately at
 * 1024x640, 1280x720, and 1920x1080 alike.
 */
export function projectDomRectToCanvas(
  domRect: SimpleRect | null | undefined,
  canvasRect: SimpleRect | null | undefined,
  viewport: { readonly width: number; readonly height: number } = VIEWPORT,
  fallback: Point2D = { x: 1096, y: 24 },
): Point2D {
  if (
    !domRect ||
    !canvasRect ||
    !Number.isFinite(canvasRect.width) ||
    !Number.isFinite(canvasRect.height) ||
    canvasRect.width <= 0 ||
    canvasRect.height <= 0 ||
    domRect.width <= 0 ||
    domRect.height <= 0
  ) {
    return fallback;
  }
  const cx = domRect.left + domRect.width * 0.5;
  const cy = domRect.top + domRect.height * 0.5;
  const normX = (cx - canvasRect.left) / canvasRect.width;
  const normY = (cy - canvasRect.top) / canvasRect.height;
  return {
    x: Math.max(24, Math.min(viewport.width - 24, Math.round(normX * viewport.width))),
    y: Math.max(12, Math.min(viewport.height - 24, Math.round(normY * viewport.height))),
  };
}

/**
 * Single source of truth for back-foe mini-plate screen geometry shared between
 * Canvas drawing and pointer hit-testing (zero hit/visual drift).
 */
export function computeBackFoeMiniPlateRect(
  pos: Point2D,
  pillW: number,
  pillH: number,
  backSpriteSize = 84,
): StageBoxRect {
  const safeW = Math.max(120, Math.min(200, Math.ceil(pillW)));
  const safeH = Math.max(22, Math.ceil(pillH));
  const minX = BATTLE_STAGE_SLOTS.foeFront.x + 80;
  const maxX = VIEWPORT.width - VIEWPORT.safePadding - safeW;
  const x = Math.max(minX, Math.min(maxX, Math.round(pos.x - safeW * 0.5)));
  const y = Math.round(pos.y + backSpriteSize * 0.5 + 8);
  return { x, y, width: safeW, height: safeH };
}

export interface BattleBackAllyHitTarget {
  readonly partyIndex: number;
  readonly pos: Point2D;
  readonly size: number;
  readonly alive: boolean;
  readonly badgeBottomY?: number;
}

const BATTLE_BACK_ALLY_BADGE_HEIGHT = 18;
const BATTLE_BACK_ALLY_BADGE_MAX_BOTTOM_Y = 410;

/**
 * Single source of truth for the bottom Y coordinate of a back-row ally's `[1]/[2]/[3]`
 * pedestal key-cap badge, shared between Canvas rendering and pointer hit-testing.
 */
export function computeBackAllyKeyBadgeBottomY(posY: number, size: number): number {
  const plinthY = posY + size * 0.37;
  const pedestalRy = size * 0.19;
  const badgeY = Math.max(
    VIEWPORT.safePadding,
    Math.min(
      BATTLE_BACK_ALLY_BADGE_MAX_BOTTOM_Y - BATTLE_BACK_ALLY_BADGE_HEIGHT,
      Math.round(plinthY + pedestalRy + 5),
    ),
  );
  return badgeY + BATTLE_BACK_ALLY_BADGE_HEIGHT;
}

const MAX_COACH_ARRAY_SCAN = 64;

function isSafeArray<T>(
  value: T,
): value is [Extract<T, readonly unknown[]>] extends [never]
  ? T & readonly unknown[]
  : Extract<T, readonly unknown[]> {
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
}

function isSafePlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !isSafeArray(value);
}

function readSafeArrayLen(arr: readonly unknown[]): number | null {
  let rawLen: unknown;
  try {
    rawLen = arr.length;
  } catch {
    return null;
  }
  return typeof rawLen === 'number' && Number.isFinite(rawLen) && rawLen > 0
    ? Math.floor(rawLen)
    : 0;
}

function safeArrayLenBounded(arr: unknown, cap = MAX_COACH_ARRAY_SCAN): number {
  if (!isSafeArray(arr)) {
    return 0;
  }
  const len = readSafeArrayLen(arr);
  return len === null || len <= 0 ? 0 : Math.min(len, cap);
}

function readOwnArrayElement(arr: readonly unknown[], idx: number): unknown {
  try {
    return Object.prototype.hasOwnProperty.call(arr, idx) ? arr[idx] : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Pure, zero-allocation hit test for living battle back-row ally pedestals.
 * Covers both the creature sprite body (`pos.x ± size * 0.56`, `pos.y - size * 0.52` to
 * `pos.y + size * 0.42`) and the pedestal + `[1]/[2]/[3]` key-cap badge directly underneath
 * (`pos.y` down to `Math.min(410, badgeBottomY + 6)`). Returns the `partyIndex` of the
 * closest matching living back-row ally, or `null` if none match / fainted / non-finite.
 */
export function hitTestBattleBackAllySlot(
  stageX: number,
  stageY: number,
  targets: readonly BattleBackAllyHitTarget[],
): number | null {
  if (!Number.isFinite(stageX) || !Number.isFinite(stageY)) {
    return null;
  }
  const maxScan = safeArrayLenBounded(targets);
  if (maxScan === 0) {
    return null;
  }

  let bestPartyIndex: number | null = null;
  let bestDistSq = Number.POSITIVE_INFINITY;

  for (let i = 0; i < maxScan; i += 1) {
    const rawTarget = readOwnArrayElement(targets, i);
    if (!rawTarget || typeof rawTarget !== 'object') {
      continue;
    }
    let partyIndex: unknown;
    let posX: unknown;
    let posY: unknown;
    let size: unknown;
    let rawBadgeBottomY: unknown;
    try {
      const target = rawTarget as BattleBackAllyHitTarget;
      if (target.alive !== true) {
        continue;
      }
      partyIndex = target.partyIndex;
      const pos = target.pos;
      if (!pos || typeof pos !== 'object') {
        continue;
      }
      posX = pos.x;
      posY = pos.y;
      size = target.size;
      rawBadgeBottomY = target.badgeBottomY;
    } catch {
      continue;
    }
    if (typeof partyIndex !== 'number' || !Number.isFinite(partyIndex) || partyIndex < 0) {
      continue;
    }
    if (
      typeof posX !== 'number' ||
      typeof posY !== 'number' ||
      !Number.isFinite(posX) ||
      !Number.isFinite(posY)
    ) {
      continue;
    }
    if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0) {
      continue;
    }

    const dx = stageX - posX;
    const absDx = Math.abs(dx);
    const bodyHalfW = size * 0.56;
    const bodyTop = posY - size * 0.52;
    const bodyBottom = posY + size * 0.42;
    const inBody = absDx <= bodyHalfW && stageY >= bodyTop && stageY <= bodyBottom;

    const resolvedBadgeBottomY =
      typeof rawBadgeBottomY === 'number' && Number.isFinite(rawBadgeBottomY)
        ? rawBadgeBottomY
        : computeBackAllyKeyBadgeBottomY(posY, size);
    const badgeHitBottom = Math.min(BATTLE_BACK_ALLY_BADGE_MAX_BOTTOM_Y, resolvedBadgeBottomY + 6);
    const plinthBottom = posY + size * 0.56;
    const inPlinth =
      absDx <= bodyHalfW && stageY >= posY && stageY <= Math.min(badgeHitBottom, plinthBottom);
    const badgeHalfW = Math.max(28, size * 0.42);
    const inBadge = absDx <= badgeHalfW && stageY >= posY && stageY <= badgeHitBottom;

    if (!inBody && !inPlinth && !inBadge) {
      continue;
    }

    const anchorY = inBody
      ? posY
      : inPlinth
        ? posY + size * 0.37
        : (Math.min(badgeHitBottom, plinthBottom) + badgeHitBottom) * 0.5;
    const dy = stageY - anchorY;
    const distSq = dx * dx + dy * dy;
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestPartyIndex = Math.floor(partyIndex);
    }
  }

  return bestPartyIndex;
}

export interface WeaknessBenchAllyHint {
  readonly slotNumber: number;
  readonly name: string;
  readonly skillName: string;
}

export interface WeaknessBenchAllyRiskHint extends WeaknessBenchAllyHint {
  readonly counteredByEnemyElement: ElementId | null;
}

const WUXING_ADVANTAGE_TARGET: Readonly<Record<ElementId, ElementId>> = {
  metal: 'wood',
  wood: 'earth',
  earth: 'water',
  water: 'fire',
  fire: 'metal',
};

const WUXING_COUNTER_BY_DEFENDER: Readonly<Record<ElementId, ElementId>> = {
  metal: 'fire',
  wood: 'metal',
  water: 'earth',
  fire: 'water',
  earth: 'wood',
};

function getWuXingCounterLabelForDefender(element: ElementId | undefined): string {
  const counterEl: ElementId =
    typeof element === 'string' &&
    Object.prototype.hasOwnProperty.call(WUXING_COUNTER_BY_DEFENDER, element)
      ? WUXING_COUNTER_BY_DEFENDER[element]
      : 'water';
  return Object.prototype.hasOwnProperty.call(ELEMENT_LABELS, counterEl)
    ? ELEMENT_LABELS[counterEl]
    : '水';
}

function isValidElementId(value: unknown): value is ElementId {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(WUXING_ADVANTAGE_TARGET, value)
  );
}

const KNOWN_BOSS_PHASE_SHIFT_ELEMENTS: Readonly<
  Record<string, Readonly<Partial<Record<2 | 3, ElementId>>>>
> = {
  f3_kiln: { 2: 'fire' },
  f5_warden_brazier: { 2: 'fire', 3: 'earth' },
  f5_abyss_fume: { 2: 'water', 3: 'wood' },
};

function hasBossElementShiftedInPhase(
  bossElement: ElementId,
  bossSpecies: SpeciesDef | undefined,
  archetypeId: unknown,
  bossPhase: number,
): boolean {
  if (bossSpecies !== undefined) {
    const rawBaseElement: unknown = bossSpecies.element;
    return isValidElementId(rawBaseElement) && bossElement !== rawBaseElement;
  }
  if (
    typeof archetypeId !== 'string' ||
    !Object.prototype.hasOwnProperty.call(KNOWN_BOSS_PHASE_SHIFT_ELEMENTS, archetypeId)
  ) {
    return false;
  }
  const phaseMap = KNOWN_BOSS_PHASE_SHIFT_ELEMENTS[archetypeId];
  if (phaseMap === undefined) {
    return false;
  }
  const shiftedAtPhase: ElementId | undefined =
    bossPhase >= 3 ? (phaseMap[3] ?? phaseMap[2]) : phaseMap[2];
  return shiftedAtPhase !== undefined && bossElement === shiftedAtPhase;
}

function getWuXingAdvantageTarget(element: unknown): ElementId | undefined {
  if (isValidElementId(element)) {
    return WUXING_ADVANTAGE_TARGET[element];
  }
  return undefined;
}

/**
 * Pure read-only helper returning the element of the first living enemy that has
 * WuXing advantage against `defenderElement`, or `null` when uncountered.
 */
export function findCounteringLivingEnemyElement(
  battle: BattleState | null,
  defenderElement: ElementId,
  coachCache?: CoachReadCache,
): ElementId | null {
  if (
    battle == null ||
    typeof battle !== 'object' ||
    getWuXingAdvantageTarget(defenderElement) === undefined
  ) {
    return null;
  }
  let rawEnemies: unknown;
  try {
    rawEnemies = battle.enemies;
  } catch {
    return null;
  }
  const maxScan = safeArrayLenBounded(rawEnemies);
  if (maxScan === 0) {
    return null;
  }
  const enemies = rawEnemies as readonly (CreatureInstance | null | undefined)[];
  for (let i = 0; i < maxScan; i += 1) {
    const foe = readOwnArrayElement(enemies, i) as CreatureInstance | null | undefined;
    if (!foe || typeof foe !== 'object') {
      continue;
    }
    let rawHp: unknown;
    try {
      rawHp = foe.hp;
    } catch {
      continue;
    }
    if (typeof rawHp !== 'number' || !Number.isFinite(rawHp) || rawHp <= 0) {
      continue;
    }
    const rawFoeEl =
      coachCache !== undefined ? coachCache.getUnitElement(foe) : readSafeUnitElement(foe);
    if (rawFoeEl === undefined) {
      continue;
    }
    const foeTarget = getWuXingAdvantageTarget(rawFoeEl);
    if (foeTarget !== undefined && foeTarget === defenderElement) {
      return rawFoeEl;
    }
  }
  return null;
}

type WeaknessSkillGate = 'charge' | 'cooldown' | 'stacks' | 'hp_pct' | 'other' | null;

interface ResolvedWeaknessSkill {
  readonly skillId: string;
  readonly skillName: string;
  readonly keyHint: string;
  readonly castable: boolean;
  readonly gate: WeaknessSkillGate;
  readonly requiredStatusId?: string;
  readonly missesFrontPrimaryFoe?: boolean;
}

const ACTIVE_SKILL_KEY_HINTS = ['J', 'K', 'L'] as const;
const MAX_COACH_RELICS_SCAN = 512;
const MAX_COACH_SKILL_IDS_SCAN = 64;
const MAX_COACH_SUPPORT_VALUE = 1_000_000;
const MAX_COACH_WEAKNESS_STACKS = 5;
const EMPTY_STATUS_ENTRIES: ReadonlyArray<readonly [string, number]> = [];

function arrayIncludesStringBounded(arr: unknown, target: string): boolean {
  const maxScan = safeArrayLenBounded(arr);
  if (maxScan === 0) {
    return false;
  }
  const list = arr as readonly unknown[];
  for (let i = 0; i < maxScan; i += 1) {
    if (readOwnArrayElement(list, i) === target) {
      return true;
    }
  }
  return false;
}

function clampCoachInt(value: number, min: number, max: number, fallback = min): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    const fb = fallback < min ? min : fallback > max ? max : fallback;
    return fb === 0 ? 0 : fb;
  }
  const floored = Math.floor(value);
  const clamped = floored < min ? min : floored > max ? max : floored;
  return clamped === 0 ? 0 : clamped;
}

function scaleSupportAmountForCoach(powerScaleBp: number, power: number): number {
  const safePower = clampCoachInt(power, 1, MAX_COACH_SUPPORT_VALUE);
  const scaleBp =
    Number.isFinite(powerScaleBp) && powerScaleBp > 0
      ? clampCoachInt(powerScaleBp, 1, 100000)
      : 10000;
  if (scaleBp === 10000) {
    return safePower;
  }
  return Math.max(
    1,
    clampCoachInt(Math.floor((safePower * scaleBp + 5000) / 10000), 1, MAX_COACH_SUPPORT_VALUE),
  );
}

function snapshotUnitStatusEntries(
  unit: CreatureInstance | null | undefined,
): ReadonlyArray<readonly [string, number]> {
  if (unit == null) {
    return EMPTY_STATUS_ENTRIES;
  }
  let rawStatuses: unknown;
  try {
    rawStatuses = unit.statuses;
  } catch {
    return EMPTY_STATUS_ENTRIES;
  }
  const maxScan = safeArrayLenBounded(rawStatuses);
  if (maxScan === 0) {
    return EMPTY_STATUS_ENTRIES;
  }
  const statusesArr = rawStatuses as readonly unknown[];
  let out: Array<readonly [string, number]> | null = null;
  for (let i = 0; i < maxScan; i += 1) {
    const st = readOwnArrayElement(statusesArr, i);
    if (!isSafePlainObject(st)) {
      continue;
    }
    const stRec = st as Record<string, unknown>;
    let rawId: unknown;
    let rawStacks: unknown;
    try {
      rawId = stRec['id'];
      if (typeof rawId !== 'string' || rawId.length === 0) {
        continue;
      }
      rawStacks = stRec['stacks'];
    } catch {
      continue;
    }
    if (typeof rawStacks === 'number' && Number.isFinite(rawStacks) && rawStacks > 0) {
      const stacks = Math.floor(rawStacks);
      if (stacks > 0) {
        if (out === null) {
          out = [];
        }
        out.push([rawId, stacks]);
      }
    }
  }
  return out ?? EMPTY_STATUS_ENTRIES;
}

function sumStatusEntries(
  entries: ReadonlyArray<readonly [string, number]>,
  statusId: string,
): number {
  if (entries.length === 0) {
    return 0;
  }
  const cap = statusId === 'pending_echo' ? MAX_COACH_SUPPORT_VALUE : 99;
  let total = 0;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    if (entry[0] === statusId) {
      total = Math.min(cap, total + entry[1]);
    }
  }
  return total;
}
const DEFAULT_FALLBACK_SKILL_IDS = ['basic_strike', 'probe_weakness'] as const;
const PROBE_WEAKNESS_DISPLAY_NAME = '压制破绽';
const NON_WEAKNESS_DESC_SKILL_IDS: ReadonlySet<string> = new Set(['corrode_dissolve']);
const NON_STRIP_SHIELD_DESC_SKILL_IDS: ReadonlySet<string> = new Set([
  'uni_cinder_thrust',
  'corrode_amalgam',
]);
const STATUS_DISPLAY_LABELS: Readonly<Record<string, string>> = {
  corrode: '腐蚀',
  seal: '印记',
  echo: '回声',
  ember: '薪火',
  weakness: '虚弱',
};
interface IdLookupCacheMeta<T> {
  readonly arrRef: readonly T[];
  readonly len: number;
  readonly hasOwn: readonly boolean[];
  readonly items: readonly unknown[];
  readonly ids: readonly unknown[];
}

const SKILL_LOOKUP_CACHE = new WeakMap<ContentPack, ReadonlyMap<string, SkillDef>>();
const SKILL_LOOKUP_META_CACHE = new WeakMap<ContentPack, IdLookupCacheMeta<SkillDef>>();
const SKILL_FROZEN_ARR_CACHE = new WeakMap<readonly SkillDef[], ReadonlyMap<string, SkillDef>>();
const RELIC_LOOKUP_CACHE = new WeakMap<ContentPack, ReadonlyMap<string, RelicDef>>();
const RELIC_LOOKUP_META_CACHE = new WeakMap<ContentPack, IdLookupCacheMeta<RelicDef>>();
const RELIC_FROZEN_ARR_CACHE = new WeakMap<readonly RelicDef[], ReadonlyMap<string, RelicDef>>();

function skillDefAppliesWeakness(skill: SkillDef | undefined): boolean {
  if (!skill) {
    return false;
  }
  try {
    if (skill.effect === 'apply_weakness') {
      return true;
    }
    const rawWeakStacks: unknown = skill.weaknessStacks;
    if (
      typeof rawWeakStacks === 'number' &&
      Number.isFinite(rawWeakStacks) &&
      rawWeakStacks > 0
    ) {
      return true;
    }
    const rawEffects: unknown = skill.effects;
    if (isSafeArray(rawEffects)) {
      const scanLen = safeArrayLenBounded(rawEffects, MAX_COACH_ARRAY_SCAN);
      for (let i = 0; i < scanLen; i += 1) {
        const eff = readOwnArrayElement(rawEffects, i);
        if (eff == null || typeof eff !== 'object') {
          continue;
        }
        const effRec = eff as Record<string, unknown>;
        const effKind: unknown = effRec['kind'];
        if (effKind === 'apply_status') {
          const effStacks: unknown = effRec['stacks'];
          if (
            effRec['statusId'] === 'weakness' &&
            typeof effStacks === 'number' &&
            Number.isFinite(effStacks) &&
            effStacks > 0
          ) {
            return true;
          }
        } else if (effKind === 'detonate_status' && effRec['bonusEffect'] === 'weakness') {
          return true;
        }
      }
    }
  } catch {
    return false;
  }
  return false;
}

function skillDefStripsShield(skill: SkillDef | undefined): boolean {
  if (!skill) {
    return false;
  }
  try {
    if (skill.effect === 'strip_shield') {
      return true;
    }
    const rawEffects: unknown = skill.effects;
    if (isSafeArray(rawEffects)) {
      const scanLen = safeArrayLenBounded(rawEffects, MAX_COACH_ARRAY_SCAN);
      for (let i = 0; i < scanLen; i += 1) {
        const eff = readOwnArrayElement(rawEffects, i) as
          | NonNullable<SkillDef['effects']>[number]
          | undefined;
        if (eff != null && typeof eff === 'object' && eff.kind === 'strip_shield') {
          return true;
        }
      }
    }
  } catch {
    return false;
  }
  return false;
}

const MAX_COACH_CONTENT_LOOKUP_SCAN = 512;
let lastFrozenLookupHadCorruptEntry = false;

function buildCachedIdLookup<T extends { readonly id: string }>(
  content: ContentPack,
  rawArr: unknown,
  packCache: WeakMap<ContentPack, ReadonlyMap<string, T>>,
  metaCache: WeakMap<ContentPack, IdLookupCacheMeta<T>>,
  frozenArrCache: WeakMap<readonly T[], ReadonlyMap<string, T>>,
  keepFirst: boolean,
): ReadonlyMap<string, T> | null {
  lastFrozenLookupHadCorruptEntry = false;
  try {
    if (!Array.isArray(rawArr)) {
      return null;
    }
  } catch {
    lastFrozenLookupHadCorruptEntry = true;
    return null;
  }
  const typedArr = rawArr as readonly T[];
  const cachedFrozen = frozenArrCache.get(typedArr);
  if (cachedFrozen !== undefined) {
    let cacheValid = true;
    try {
      const len = typedArr.length;
      for (let i = 0; i < len; i += 1) {
        const entry = typedArr[i];
        if (entry != null && typeof entry === 'object') {
          void (entry as T).id;
        }
      }
    } catch {
      cacheValid = false;
    }
    if (cacheValid) {
      return cachedFrozen;
    }
    frozenArrCache.delete(typedArr);
    packCache.delete(content);
    metaCache.delete(content);
  }
  const cachedMeta = metaCache.get(content);
  const cachedPackMap = cachedMeta !== undefined ? packCache.get(content) : undefined;
  if (cachedMeta !== undefined && cachedPackMap !== undefined) {
    if (cachedMeta.arrRef === typedArr) {
      let sigValid = true;
      try {
        const len = typedArr.length;
        if (len !== cachedMeta.len) {
          sigValid = false;
        } else {
          for (let i = 0; i < len; i += 1) {
            const hasOwn = Object.prototype.hasOwnProperty.call(typedArr, i);
            if (hasOwn !== cachedMeta.hasOwn[i]) {
              sigValid = false;
              break;
            }
            if (!hasOwn) {
              continue;
            }
            const entry: unknown = typedArr[i];
            if (!Object.is(entry, cachedMeta.items[i])) {
              sigValid = false;
              break;
            }
            if (entry != null && typeof entry === 'object') {
              const rawId: unknown = (entry as T).id;
              if (!Object.is(rawId, cachedMeta.ids[i])) {
                sigValid = false;
                break;
              }
            }
          }
        }
      } catch {
        sigValid = false;
      }
      if (sigValid) {
        return cachedPackMap;
      }
    }
    packCache.delete(content);
    metaCache.delete(content);
  }
  const rawLen = readSafeArrayLen(typedArr);
  if (rawLen === null) {
    lastFrozenLookupHadCorruptEntry = true;
    return null;
  }
  const scanLen = Math.min(rawLen, MAX_COACH_CONTENT_LOOKUP_SCAN);
  const canCachePack = rawLen <= MAX_COACH_CONTENT_LOOKUP_SCAN;
  let canCacheFrozen = canCachePack;
  let hadCorruptEntry = false;
  if (canCacheFrozen) {
    try {
      canCacheFrozen = Object.isFrozen(typedArr);
    } catch {
      canCacheFrozen = false;
    }
  }
  const metaHasOwn: boolean[] | null = canCachePack && !canCacheFrozen ? new Array(scanLen) : null;
  const metaItems: unknown[] | null = canCachePack && !canCacheFrozen ? new Array(scanLen) : null;
  const metaIds: unknown[] | null = canCachePack && !canCacheFrozen ? new Array(scanLen) : null;
  const map = new Map<string, T>();
  for (let i = 0; i < scanLen; i += 1) {
    let entry: unknown;
    let hasEntry = false;
    if (canCacheFrozen) {
      let elemDesc: PropertyDescriptor | undefined;
      let gopdFailed = false;
      try {
        elemDesc = Object.getOwnPropertyDescriptor(typedArr, i);
      } catch {
        canCacheFrozen = false;
        gopdFailed = true;
        elemDesc = undefined;
      }
      if (!gopdFailed) {
        if (elemDesc === undefined) {
          canCacheFrozen = false;
          continue;
        }
        if ('value' in elemDesc) {
          entry = elemDesc.value;
          hasEntry = true;
          if (elemDesc.writable || elemDesc.configurable) {
            canCacheFrozen = false;
          }
        } else {
          canCacheFrozen = false;
        }
      }
    }
    if (!hasEntry) {
      let ownCheck: -1 | 0 | 1 = 0;
      try {
        ownCheck = Object.prototype.hasOwnProperty.call(typedArr, i) ? 1 : 0;
      } catch {
        canCacheFrozen = false;
        hadCorruptEntry = true;
        ownCheck = -1;
      }
      if (ownCheck === 0) {
        if (metaHasOwn !== null) {
          metaHasOwn[i] = false;
          metaItems![i] = undefined;
          metaIds![i] = undefined;
        }
        continue;
      }
      try {
        entry = typedArr[i];
      } catch {
        canCacheFrozen = false;
        hadCorruptEntry = true;
        continue;
      }
    }
    if (metaHasOwn !== null) {
      metaHasOwn[i] = true;
      metaItems![i] = entry;
      metaIds![i] = undefined;
    }
    if (entry == null || typeof entry !== 'object') {
      canCacheFrozen = false;
      continue;
    }
    let rawId: unknown;
    let hasRawId = false;
    if (canCacheFrozen) {
      try {
        if (!Object.isFrozen(entry)) {
          canCacheFrozen = false;
        } else {
          const idDesc = Object.getOwnPropertyDescriptor(entry, 'id');
          if (idDesc !== undefined && 'value' in idDesc) {
            rawId = idDesc.value;
            hasRawId = true;
            if (idDesc.writable || idDesc.configurable) {
              canCacheFrozen = false;
            }
          } else {
            canCacheFrozen = false;
          }
        }
      } catch {
        canCacheFrozen = false;
      }
    }
    if (!hasRawId) {
      try {
        rawId = (entry as T).id;
      } catch {
        canCacheFrozen = false;
        hadCorruptEntry = true;
        continue;
      }
    }
    if (metaIds !== null) {
      metaIds[i] = rawId;
    }
    if (typeof rawId === 'string' && (!keepFirst || (rawId.length > 0 && !map.has(rawId)))) {
      map.set(rawId, entry as T);
    }
  }
  lastFrozenLookupHadCorruptEntry = hadCorruptEntry;
  if (!hadCorruptEntry) {
    if (canCacheFrozen) {
      frozenArrCache.set(typedArr, map);
    } else if (canCachePack && metaHasOwn !== null && metaItems !== null && metaIds !== null) {
      packCache.set(content, map);
      metaCache.set(content, {
        arrRef: typedArr,
        len: scanLen,
        hasOwn: metaHasOwn,
        items: metaItems,
        ids: metaIds,
      });
    }
  }
  return map;
}

function buildSkillLookup(content?: ContentPack): ReadonlyMap<string, SkillDef> | null {
  if (content == null || (typeof content !== 'object' && typeof content !== 'function')) {
    return null;
  }
  let rawSkills: unknown;
  try {
    rawSkills = content.skills;
  } catch {
    return null;
  }
  return buildCachedIdLookup(
    content,
    rawSkills,
    SKILL_LOOKUP_CACHE,
    SKILL_LOOKUP_META_CACHE,
    SKILL_FROZEN_ARR_CACHE,
    true,
  );
}

function readSafeUnitClan(unit: CreatureInstance): CreatureInstance['clan'] | undefined {
  try {
    const rawClan: unknown = unit.clan;
    return typeof rawClan === 'string' ? (rawClan as CreatureInstance['clan']) : undefined;
  } catch {
    return undefined;
  }
}

function readSafeUnitElement(unit: CreatureInstance): ElementId | undefined {
  try {
    const rawEl: unknown = unit.element;
    return isValidElementId(rawEl) ? rawEl : undefined;
  } catch {
    return undefined;
  }
}

function readBoundedOwnSkillIds(rawSkillIds: unknown): readonly string[] | null {
  let isArr = false;
  try {
    isArr = Array.isArray(rawSkillIds);
  } catch {
    return [];
  }
  if (!isArr) {
    return null;
  }
  const arr = rawSkillIds as readonly unknown[];
  const len = readSafeArrayLen(arr);
  if (len === null) {
    return [];
  }
  if (len === 0) {
    return null;
  }
  const maxScan = Math.min(len, MAX_COACH_SKILL_IDS_SCAN);
  const out: string[] = [];
  for (let i = 0; i < maxScan; i += 1) {
    const rawSid = readOwnArrayElement(arr, i);
    if (typeof rawSid === 'string' && rawSid.trim().length > 0) {
      out.push(rawSid);
    }
  }
  return out;
}

function readUnitBoundedSkillIds(unit: CreatureInstance): readonly string[] | null {
  let rawSkillIds: unknown;
  try {
    rawSkillIds = unit.skillIds;
  } catch {
    return [];
  }
  return readBoundedOwnSkillIds(rawSkillIds);
}

function getEffectiveSkillIds(unit: CreatureInstance): readonly string[] {
  return readUnitBoundedSkillIds(unit) ?? DEFAULT_FALLBACK_SKILL_IDS;
}

function snapshotActiveRelicIdsForCoach(
  relics: RunState['relics'] | undefined,
): readonly string[] {
  const maxRelics = safeArrayLenBounded(relics, MAX_COACH_RELICS_SCAN);
  if (maxRelics === 0) {
    return [];
  }
  const arr = relics as readonly (RunState['relics'][number] | null | undefined)[];
  const ids: string[] = [];
  for (let rIdx = 0; rIdx < maxRelics; rIdx += 1) {
    const relic = readOwnArrayElement(arr, rIdx) as RunState['relics'][number] | null | undefined;
    if (relic == null || typeof relic !== 'object') {
      continue;
    }
    let rawRelicId: unknown;
    try {
      if (relic.active !== true) {
        continue;
      }
      rawRelicId = relic.id;
    } catch {
      continue;
    }
    if (typeof rawRelicId === 'string' && rawRelicId.length > 0) {
      ids.push(rawRelicId);
    }
  }
  return ids;
}

interface CoachReadCache {
  readonly getUnitClan: (unit: CreatureInstance) => CreatureInstance['clan'] | undefined;
  readonly getUnitElement: (unit: CreatureInstance) => ElementId | undefined;
  readonly getUnitBoundedSkillIds: (unit: CreatureInstance) => readonly string[] | null;
  readonly getUnitEffectiveSkillIds: (unit: CreatureInstance) => readonly string[];
  readonly getActiveRelicIds: () => readonly string[];
}

function createCoachReadCache(
  relics: RunState['relics'] | undefined,
  activeMember?: CreatureInstance,
): CoachReadCache {
  let activeClanLoaded = false;
  let activeClanSnap: CreatureInstance['clan'] | undefined;
  let activeElementLoaded = false;
  let activeElementSnap: ElementId | undefined;
  let secondElementLoaded = false;
  let secondElementUnit: CreatureInstance | undefined;
  let secondElementSnap: ElementId | undefined;
  let activeSkillIdsLoaded = false;
  let activeSkillIdsSnap: readonly string[] | null = null;
  let relicIdsSnap: readonly string[] | undefined;
  let otherClanCache: Map<CreatureInstance, CreatureInstance['clan'] | undefined> | null = null;
  let otherElementCache: Map<CreatureInstance, ElementId | undefined> | null = null;
  let otherSkillIdsCache: Map<CreatureInstance, readonly string[] | null> | null = null;

  const getUnitClan = (unit: CreatureInstance): CreatureInstance['clan'] | undefined => {
    if (activeMember !== undefined && unit === activeMember) {
      if (!activeClanLoaded) {
        activeClanLoaded = true;
        activeClanSnap = readSafeUnitClan(unit);
      }
      return activeClanSnap;
    }
    if (otherClanCache === null) {
      otherClanCache = new Map<CreatureInstance, CreatureInstance['clan'] | undefined>();
    } else if (otherClanCache.has(unit)) {
      return otherClanCache.get(unit);
    }
    const snap = readSafeUnitClan(unit);
    otherClanCache.set(unit, snap);
    return snap;
  };

  const getUnitElement = (unit: CreatureInstance): ElementId | undefined => {
    if (activeMember !== undefined && unit === activeMember) {
      if (!activeElementLoaded) {
        activeElementLoaded = true;
        activeElementSnap = readSafeUnitElement(unit);
      }
      return activeElementSnap;
    }
    if (secondElementLoaded) {
      if (unit === secondElementUnit) {
        return secondElementSnap;
      }
    } else {
      secondElementLoaded = true;
      secondElementUnit = unit;
      secondElementSnap = readSafeUnitElement(unit);
      return secondElementSnap;
    }
    if (otherElementCache === null) {
      otherElementCache = new Map<CreatureInstance, ElementId | undefined>();
    } else if (otherElementCache.has(unit)) {
      return otherElementCache.get(unit);
    }
    const snap = readSafeUnitElement(unit);
    otherElementCache.set(unit, snap);
    return snap;
  };

  const getUnitBoundedSkillIds = (unit: CreatureInstance): readonly string[] | null => {
    if (activeMember !== undefined && unit === activeMember) {
      if (!activeSkillIdsLoaded) {
        activeSkillIdsLoaded = true;
        activeSkillIdsSnap = readUnitBoundedSkillIds(unit);
      }
      return activeSkillIdsSnap;
    }
    if (otherSkillIdsCache === null) {
      otherSkillIdsCache = new Map<CreatureInstance, readonly string[] | null>();
    } else if (otherSkillIdsCache.has(unit)) {
      return otherSkillIdsCache.get(unit) ?? null;
    }
    const snap = readUnitBoundedSkillIds(unit);
    otherSkillIdsCache.set(unit, snap);
    return snap;
  };

  const getUnitEffectiveSkillIds = (unit: CreatureInstance): readonly string[] =>
    getUnitBoundedSkillIds(unit) ?? DEFAULT_FALLBACK_SKILL_IDS;

  const getActiveRelicIds = (): readonly string[] => {
    if (relicIdsSnap === undefined) {
      relicIdsSnap = snapshotActiveRelicIdsForCoach(relics);
    }
    return relicIdsSnap;
  };

  return {
    getUnitClan,
    getUnitElement,
    getUnitBoundedSkillIds,
    getUnitEffectiveSkillIds,
    getActiveRelicIds,
  };
}

function readStatusStacks(unit: CreatureInstance | undefined, statusId: string): number {
  if (!unit) {
    return 0;
  }
  if (statusId === 'weakness') {
    try {
      const rawWeak: unknown = unit.weakness;
      return typeof rawWeak === 'number' && Number.isFinite(rawWeak) && rawWeak > 0
        ? Math.min(MAX_COACH_WEAKNESS_STACKS, Math.floor(rawWeak))
        : 0;
    } catch {
      return 0;
    }
  }
  return sumStatusEntries(snapshotUnitStatusEntries(unit), statusId);
}

function inferGateFromBlockedReason(
  blockedReason: string | null | undefined,
  costType?: SkillDef['cost']['type'],
): WeaknessSkillGate {
  if (typeof blockedReason === 'string') {
    if (blockedReason.startsWith('冷却')) return 'cooldown';
    if (blockedReason.startsWith('需充能')) return 'charge';
    if (blockedReason === '气血不足') return 'hp_pct';
    if (blockedReason.includes('「')) return 'stacks';
  }
  if (costType === 'charge' || costType === 'cooldown' || costType === 'stacks' || costType === 'hp_pct') {
    return costType;
  }
  return 'other';
}

let lastRelicLookupCorrupt = false;

function buildRelicLookup(content?: ContentPack): ReadonlyMap<string, RelicDef> | null {
  lastRelicLookupCorrupt = false;
  if (content == null || (typeof content !== 'object' && typeof content !== 'function')) {
    return null;
  }
  let rawRelics: unknown;
  try {
    rawRelics = content.relics;
  } catch {
    lastRelicLookupCorrupt = true;
    return null;
  }
  if (rawRelics === undefined || rawRelics === null) {
    return null;
  }
  try {
    if (!Array.isArray(rawRelics)) {
      return null;
    }
  } catch {
    lastRelicLookupCorrupt = true;
    return null;
  }
  const map = buildCachedIdLookup(
    content,
    rawRelics,
    RELIC_LOOKUP_CACHE,
    RELIC_LOOKUP_META_CACHE,
    RELIC_FROZEN_ARR_CACHE,
    true,
  );
  if (map === null || lastFrozenLookupHadCorruptEntry) {
    lastRelicLookupCorrupt = true;
  }
  return map;
}

function readSafeRelicSynergyMode(run: RunState): boolean {
  try {
    return run.relicSynergyMode === true;
  } catch {
    return false;
  }
}

function readSafeTriggeredOnceKeysOrFailed(
  battle: BattleState | null | undefined,
): readonly unknown[] | undefined | typeof EOT_READ_FAILED {
  if (battle == null) {
    return undefined;
  }
  let raw: unknown;
  try {
    raw = battle.triggeredOnceKeys;
  } catch {
    return EOT_READ_FAILED;
  }
  if (raw === undefined || raw === null) {
    return undefined;
  }
  try {
    if (!Array.isArray(raw)) {
      return undefined;
    }
  } catch {
    return EOT_READ_FAILED;
  }
  return readSafeArrayLen(raw) === null ? EOT_READ_FAILED : raw;
}

const COACH_SELF_HP_COST_OUT = new Int32Array(1);
const COACH_SEEN_SELF_CORRODE_ONCE_KEYS: string[] = [];
const COACH_SEEN_SCOPED_CORRODE_ONCE_KEYS: string[] = [];

function evalSelfHpCostRelicTrigger(
  relicId: string,
  rawTrig: unknown,
  trigIdx: number,
  unitClan: CreatureInstance['clan'] | undefined,
  skillElement: SkillDef['element'] | undefined,
  safeTriggeredOnceKeys: readonly unknown[] | undefined,
  triggeredOnceKeysCorrupted: boolean,
  outDelta: Int32Array,
): -1 | 0 | 1 {
  outDelta[0] = 0;
  if (rawTrig == null || typeof rawTrig !== 'object') {
    return 0;
  }
  try {
    if (Array.isArray(rawTrig)) {
      return 0;
    }
    const trig = rawTrig as Record<string, unknown>;
    const rawOp = trig['op'];
    if (rawOp == null || typeof rawOp !== 'object' || Array.isArray(rawOp)) {
      return 0;
    }
    if (trig['hook'] !== 'on_hit') {
      return 1;
    }
    const op = rawOp as Record<string, unknown>;
    if (op['op'] !== 'modify_self_hp_cost_bp') {
      return 1;
    }
    const clanFilter = trig['clanFilter'];
    if (clanFilter !== undefined && clanFilter !== unitClan) return 1;
    const elementFilter = trig['elementFilter'];
    if (elementFilter !== undefined && elementFilter !== skillElement) {
      return 1;
    }
    const rawVal = op['value'];
    const val =
      typeof rawVal === 'number' && Number.isFinite(rawVal)
        ? Math.max(-7500, Math.min(10000, Math.floor(rawVal)))
        : 0;
    if (trig['oncePerBattle'] === true) {
      if (triggeredOnceKeysCorrupted) {
        // Fail closed: skip upside discounts (< 0) when triggeredOnceKeys is corrupted; keep penalties (> 0).
        if (val < 0) {
          return 1;
        }
      } else if (arrayIncludesStringBounded(safeTriggeredOnceKeys, `relic:${relicId}:${trigIdx}`)) {
        return 1;
      }
    }
    outDelta[0] = val;
    return 1;
  } catch {
    return -1;
  }
}

function computeSelfHpCostDeltaBpForCoach(
  unit: CreatureInstance,
  skillElement: SkillDef['element'] | undefined,
  triggeredOnceKeys: readonly unknown[] | undefined | typeof EOT_READ_FAILED,
  relics: RunState['relics'] | undefined,
  content: ContentPack | undefined,
  relicSynergyMode?: boolean,
  knownUnitClan?: CreatureInstance['clan'] | undefined,
  hasKnownUnitClan?: boolean,
  knownActiveRelicIds?: readonly string[],
): number | null {
  const activeRelicIds =
    knownActiveRelicIds !== undefined
      ? knownActiveRelicIds
      : snapshotActiveRelicIdsForCoach(relics);
  if (activeRelicIds.length === 0) {
    return 0;
  }
  const relicById = buildRelicLookup(content);
  if (lastRelicLookupCorrupt) {
    return null;
  }
  if (relicById === null) {
    return 0;
  }
  let triggeredOnceKeysCorrupted = triggeredOnceKeys === EOT_READ_FAILED;
  let safeTriggeredOnceKeys: readonly unknown[] | undefined;
  if (!triggeredOnceKeysCorrupted && triggeredOnceKeys !== undefined && triggeredOnceKeys !== null) {
    try {
      if (Array.isArray(triggeredOnceKeys)) {
        if (readSafeArrayLen(triggeredOnceKeys) === null) {
          triggeredOnceKeysCorrupted = true;
        } else {
          safeTriggeredOnceKeys = triggeredOnceKeys;
        }
      }
    } catch {
      triggeredOnceKeysCorrupted = true;
    }
  }
  const unitClan = hasKnownUnitClan === true ? knownUnitClan : readSafeUnitClan(unit);
  let deltaBp = 0;
  let emberSynergyCount = 0;
  let emberId0: string | null = null;
  let emberId1: string | null = null;
  for (let rIdx = 0; rIdx < activeRelicIds.length; rIdx += 1) {
    const relicId = activeRelicIds[rIdx]!;
    const def = relicById.get(relicId);
    if (!def) continue;
    let rawEffects: unknown;
    try {
      rawEffects = def.effects;
    } catch {
      return null;
    }
    let validTrigIdx = 0;
    if (rawEffects !== undefined && rawEffects !== null) {
      let isArr = false;
      try {
        isArr = Array.isArray(rawEffects);
      } catch {
        return null;
      }
      if (isArr) {
        const effectsArr = rawEffects as readonly unknown[];
        const effLen = readSafeArrayLen(effectsArr);
        if (effLen === null) {
          return null;
        }
        const effectScanLen = Math.min(effLen, MAX_COACH_ARRAY_SCAN);
        for (let i = 0; i < effectScanLen; i += 1) {
          let hasOwn = false;
          try {
            hasOwn = Object.prototype.hasOwnProperty.call(effectsArr, i);
          } catch {
            return null;
          }
          if (!hasOwn) {
            continue;
          }
          let rawTrig: unknown;
          try {
            rawTrig = effectsArr[i];
          } catch {
            return null;
          }
          const res = evalSelfHpCostRelicTrigger(
            relicId,
            rawTrig,
            validTrigIdx,
            unitClan,
            skillElement,
            safeTriggeredOnceKeys,
            triggeredOnceKeysCorrupted,
            COACH_SELF_HP_COST_OUT,
          );
          if (res < 0) {
            return null;
          }
          if (res > 0) {
            validTrigIdx += 1;
            deltaBp += COACH_SELF_HP_COST_OUT[0]!;
          }
        }
      }
    }
    let rawDownside: unknown;
    try {
      rawDownside = def.downside;
    } catch {
      return null;
    }
    if (rawDownside !== undefined) {
      const downRes = evalSelfHpCostRelicTrigger(
        relicId,
        rawDownside,
        validTrigIdx,
        unitClan,
        skillElement,
        safeTriggeredOnceKeys,
        triggeredOnceKeysCorrupted,
        COACH_SELF_HP_COST_OUT,
      );
      if (downRes < 0) {
        return null;
      }
      if (downRes > 0) {
        deltaBp += COACH_SELF_HP_COST_OUT[0]!;
      }
    }
    if (relicSynergyMode === true && emberSynergyCount < 3) {
      let rawTags: unknown;
      try {
        rawTags = def.synergyTags;
      } catch {
        rawTags = undefined;
      }
      if (arrayIncludesStringBounded(rawTags, 'ember')) {
        if (emberId0 === null) {
          emberId0 = relicId;
          emberSynergyCount = 1;
        } else if (relicId !== emberId0) {
          if (emberId1 === null) {
            emberId1 = relicId;
            emberSynergyCount = 2;
          } else if (relicId !== emberId1) {
            emberSynergyCount = 3;
          }
        }
      }
    }
  }
  if (relicSynergyMode === true) {
    // Mirror RELIC_SYNERGY_TIER_RULES (src/sim/battle/relicSynergy.ts): Ember 2pc -1500bp / 3pc -2500bp.
    if (emberSynergyCount >= 3) {
      deltaBp -= 2500;
    } else if (emberSynergyCount >= 2) {
      deltaBp -= 1500;
    }
  }
  return Math.max(-7500, Math.min(10000, deltaBp));
}

const COACH_ON_HIT_HP_BP_OUT = new Int32Array(3);
const EOT_READ_FAILED = Symbol('eot_read_failed');
const MAX_COACH_ON_HIT_HP_BP = 5000;
const MAX_COACH_ON_HIT_STATUS_BONUS = 10;

function computeCorrodeDotPlayerForCoach(corrodeStacks: number): number {
  const s =
    typeof corrodeStacks === 'number' && Number.isFinite(corrodeStacks) && corrodeStacks > 0
      ? Math.min(99, Math.floor(corrodeStacks))
      : 0;
  return s > 0 ? Math.max(1, Math.floor((s * 9 + 2) / 4)) : 0;
}

/**
 * Evaluates a single relic `TriggeredEffect` for player `on_hit` HP (`heal_hp_bp` / `drain_hp_bp`)
 * and unscoped self-`corrode` (`apply_status`, `target === 'self'`, `statusId === 'corrode'`).
 * Returns:
 * - `-1`: hostile/revoked Proxy threw during property read (caller must fail closed)
 * - `0`: entry is not a valid TriggeredEffect (caller must NOT increment `validTrigIdx`)
 * - `1`: valid TriggeredEffect evaluated (caller increments `validTrigIdx`)
 */
function evalOnHitHpBpRelicTrigger(
  relicId: string,
  rawTrig: unknown,
  trigIdx: number,
  unitClan: CreatureInstance['clan'] | undefined,
  skillElement: SkillDef['element'] | undefined,
  safeTriggeredOnceKeys: readonly unknown[] | undefined,
  triggeredOnceKeysCorrupted: boolean,
  seenSelfCorrodeOnceKeys: string[],
  outBp: Int32Array,
): -1 | 0 | 1 {
  if (rawTrig == null || typeof rawTrig !== 'object') {
    return 0;
  }
  try {
    if (Array.isArray(rawTrig)) {
      return 0;
    }
    const trig = rawTrig as Record<string, unknown>;
    const rawOp = trig['op'];
    if (rawOp == null || typeof rawOp !== 'object' || Array.isArray(rawOp)) {
      return 0;
    }
    if (trig['hook'] !== 'on_hit') {
      return 1;
    }
    const op = rawOp as Record<string, unknown>;
    const opKind = op['op'];
    if (opKind !== 'heal_hp_bp' && opKind !== 'drain_hp_bp' && opKind !== 'apply_status') {
      return 1;
    }
    const clanFilter = trig['clanFilter'];
    if (clanFilter !== undefined && clanFilter !== unitClan) {
      return 1;
    }
    const elementFilter = trig['elementFilter'];
    if (elementFilter !== undefined && elementFilter !== skillElement) {
      return 1;
    }
    const oncePerBattle = trig['oncePerBattle'] === true;
    if (opKind === 'apply_status') {
      const rawTriggerStatusId = trig['triggerStatusId'];
      if (typeof rawTriggerStatusId === 'string' && rawTriggerStatusId.trim().length > 0) {
        return 1;
      }
      if (op['target'] !== 'self') {
        return 1;
      }
      const rawStatusId = op['statusId'];
      if (typeof rawStatusId !== 'string' || rawStatusId.trim() !== 'corrode') {
        return 1;
      }
      const rawStacks = op['stacks'];
      const stacks =
        typeof rawStacks === 'number' && Number.isFinite(rawStacks) && rawStacks > 0
          ? Math.min(MAX_COACH_ON_HIT_STATUS_BONUS, Math.floor(rawStacks))
          : 0;
      if (stacks <= 0) {
        return 1;
      }
      if (oncePerBattle) {
        const onceKey = `relic:${relicId}:${trigIdx}`;
        if (
          (!triggeredOnceKeysCorrupted &&
            arrayIncludesStringBounded(safeTriggeredOnceKeys, onceKey)) ||
          seenSelfCorrodeOnceKeys.includes(onceKey)
        ) {
          return 1;
        }
        seenSelfCorrodeOnceKeys.push(onceKey);
      }
      outBp[2] = Math.min(99, outBp[2]! + stacks);
      return 1;
    }
    const rawVal = op['value'];
    const val =
      typeof rawVal === 'number' && Number.isFinite(rawVal) && rawVal > 0
        ? Math.min(MAX_COACH_ON_HIT_HP_BP, Math.floor(rawVal))
        : 0;
    if (val <= 0) {
      return 1;
    }
    if (opKind === 'heal_hp_bp') {
      if (
        oncePerBattle &&
        (triggeredOnceKeysCorrupted ||
          arrayIncludesStringBounded(safeTriggeredOnceKeys, `relic:${relicId}:${trigIdx}`))
      ) {
        return 1;
      }
      outBp[0] = Math.min(MAX_COACH_ON_HIT_HP_BP, outBp[0]! + val);
    } else {
      if (
        oncePerBattle &&
        !triggeredOnceKeysCorrupted &&
        arrayIncludesStringBounded(safeTriggeredOnceKeys, `relic:${relicId}:${trigIdx}`)
      ) {
        return 1;
      }
      outBp[1] = Math.min(MAX_COACH_ON_HIT_HP_BP, outBp[1]! + val);
    }
    return 1;
  } catch {
    return -1;
  }
}

function computeOnHitHpRelicBpForCoach(
  skillElement: SkillDef['element'] | undefined,
  triggeredOnceKeys: readonly unknown[] | undefined | typeof EOT_READ_FAILED,
  content: ContentPack | undefined,
  relicSynergyMode: boolean | undefined,
  unitClan: CreatureInstance['clan'] | undefined,
  activeRelicIds: readonly string[],
  outBp: Int32Array,
): boolean {
  outBp[0] = 0;
  outBp[1] = 0;
  outBp[2] = 0;
  if (activeRelicIds.length === 0) {
    return true;
  }
  const relicById = buildRelicLookup(content);
  if (lastRelicLookupCorrupt) {
    return false;
  }
  if (relicById === null) {
    return true;
  }
  let triggeredOnceKeysCorrupted = triggeredOnceKeys === EOT_READ_FAILED;
  let safeTriggeredOnceKeys: readonly unknown[] | undefined;
  if (!triggeredOnceKeysCorrupted && triggeredOnceKeys !== undefined && triggeredOnceKeys !== null) {
    try {
      if (Array.isArray(triggeredOnceKeys)) {
        if (readSafeArrayLen(triggeredOnceKeys) === null) {
          triggeredOnceKeysCorrupted = true;
        } else {
          safeTriggeredOnceKeys = triggeredOnceKeys;
        }
      }
    } catch {
      triggeredOnceKeysCorrupted = true;
    }
  }
  COACH_SEEN_SELF_CORRODE_ONCE_KEYS.length = 0;
  let sustainSynergyCount = 0;
  let sustainId0: string | null = null;
  let sustainId1: string | null = null;
  try {
    for (let rIdx = 0; rIdx < activeRelicIds.length; rIdx += 1) {
      const relicId = activeRelicIds[rIdx]!;
      const def = relicById.get(relicId);
      if (!def) continue;
      let rawEffects: unknown;
      try {
        rawEffects = def.effects;
      } catch {
        outBp[0] = 0;
        outBp[1] = 0;
        outBp[2] = 0;
        return false;
      }
      let validTrigIdx = 0;
      if (rawEffects !== undefined && rawEffects !== null) {
        let isArr = false;
        try {
          isArr = Array.isArray(rawEffects);
        } catch {
          outBp[0] = 0;
          outBp[1] = 0;
          outBp[2] = 0;
          return false;
        }
        if (isArr) {
          const effectsArr = rawEffects as readonly unknown[];
          const effLen = readSafeArrayLen(effectsArr);
          if (effLen === null) {
            outBp[0] = 0;
            outBp[1] = 0;
            outBp[2] = 0;
            return false;
          }
          const maxEff = Math.min(effLen, MAX_COACH_ARRAY_SCAN);
          for (let i = 0; i < maxEff; i += 1) {
            let hasOwn = false;
            try {
              hasOwn = Object.prototype.hasOwnProperty.call(effectsArr, i);
            } catch {
              outBp[0] = 0;
              outBp[1] = 0;
              outBp[2] = 0;
              return false;
            }
            if (!hasOwn) {
              continue;
            }
            let rawTrig: unknown;
            try {
              rawTrig = effectsArr[i];
            } catch {
              outBp[0] = 0;
              outBp[1] = 0;
              outBp[2] = 0;
              return false;
            }
            const trigRes = evalOnHitHpBpRelicTrigger(
              relicId,
              rawTrig,
              validTrigIdx,
              unitClan,
              skillElement,
              safeTriggeredOnceKeys,
              triggeredOnceKeysCorrupted,
              COACH_SEEN_SELF_CORRODE_ONCE_KEYS,
              outBp,
            );
            if (trigRes < 0) {
              outBp[0] = 0;
              outBp[1] = 0;
              outBp[2] = 0;
              return false;
            }
            if (trigRes > 0) {
              validTrigIdx += 1;
            }
          }
        }
      }
      let rawDownside: unknown;
      try {
        rawDownside = def.downside;
      } catch {
        outBp[0] = 0;
        outBp[1] = 0;
        outBp[2] = 0;
        return false;
      }
      if (rawDownside !== undefined) {
        const downRes = evalOnHitHpBpRelicTrigger(
          relicId,
          rawDownside,
          validTrigIdx,
          unitClan,
          skillElement,
          safeTriggeredOnceKeys,
          triggeredOnceKeysCorrupted,
          COACH_SEEN_SELF_CORRODE_ONCE_KEYS,
          outBp,
        );
        if (downRes < 0) {
          outBp[0] = 0;
          outBp[1] = 0;
          outBp[2] = 0;
          return false;
        }
      }
      if (relicSynergyMode === true && sustainSynergyCount < 3) {
        let rawTags: unknown;
        try {
          rawTags = def.synergyTags;
        } catch {
          rawTags = undefined;
        }
        if (arrayIncludesStringBounded(rawTags, 'sustain')) {
          if (sustainId0 === null) {
            sustainId0 = relicId;
            sustainSynergyCount = 1;
          } else if (relicId !== sustainId0) {
            if (sustainId1 === null) {
              sustainId1 = relicId;
              sustainSynergyCount = 2;
            } else if (relicId !== sustainId1) {
              sustainSynergyCount = 3;
            }
          }
        }
      }
    }
  } finally {
    COACH_SEEN_SELF_CORRODE_ONCE_KEYS.length = 0;
  }
  if (relicSynergyMode === true) {
    // Mirror RELIC_SYNERGY_TIER_RULES (src/sim/battle/relicSynergy.ts): Sustain 2pc +200bp / 3pc +400bp onHitHealBp.
    if (sustainSynergyCount >= 3) {
      outBp[0] = Math.min(MAX_COACH_ON_HIT_HP_BP, outBp[0]! + 400);
    } else if (sustainSynergyCount >= 2) {
      outBp[0] = Math.min(MAX_COACH_ON_HIT_HP_BP, outBp[0]! + 200);
    }
  }
  return true;
}

function isUnsafeCoachStatusKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

function evalScopedSelfCorrodeRelicTrigger(
  relicId: string,
  rawTrig: unknown,
  trigIdx: number,
  unitClan: CreatureInstance['clan'] | undefined,
  skillElement: SkillDef['element'] | undefined,
  safeTriggeredOnceKeys: readonly unknown[] | undefined,
  triggeredOnceKeysCorrupted: boolean,
  seenOnceKeys: string[],
  outBonus: Int32Array,
): -1 | 0 | 1 {
  if (rawTrig == null || typeof rawTrig !== 'object') {
    return 0;
  }
  try {
    if (Array.isArray(rawTrig)) {
      return 0;
    }
    const trig = rawTrig as Record<string, unknown>;
    const rawOp = trig['op'];
    if (rawOp == null || typeof rawOp !== 'object' || Array.isArray(rawOp)) {
      return 0;
    }
    if (trig['hook'] !== 'on_hit') {
      return 1;
    }
    const rawTrigStatus = trig['triggerStatusId'];
    if (typeof rawTrigStatus !== 'string' || rawTrigStatus.trim() !== 'corrode') {
      return 1;
    }
    const op = rawOp as Record<string, unknown>;
    const opKind = op['op'];
    if (opKind === 'apply_status') {
      const rawStatusId = op['statusId'];
      if (
        typeof rawStatusId !== 'string' ||
        rawStatusId.trim().length === 0 ||
        isUnsafeCoachStatusKey(rawStatusId.trim())
      ) {
        return 1;
      }
    } else if (opKind !== 'apply_weakness') {
      return 1;
    }
    if (op['target'] !== 'self') {
      return 1;
    }
    const clanFilter = trig['clanFilter'];
    if (clanFilter !== undefined && clanFilter !== unitClan) {
      return 1;
    }
    const elementFilter = trig['elementFilter'];
    if (elementFilter !== undefined && elementFilter !== skillElement) {
      return 1;
    }
    const rawStacks = op['stacks'];
    const stacks =
      typeof rawStacks === 'number' && Number.isFinite(rawStacks) && rawStacks > 0
        ? Math.min(MAX_COACH_ON_HIT_STATUS_BONUS, Math.floor(rawStacks))
        : 0;
    if (stacks <= 0) {
      return 1;
    }
    if (trig['oncePerBattle'] === true) {
      const onceKey = `relic:${relicId}:${trigIdx}`;
      if (
        (!triggeredOnceKeysCorrupted &&
          arrayIncludesStringBounded(safeTriggeredOnceKeys, onceKey)) ||
        seenOnceKeys.includes(onceKey)
      ) {
        return 1;
      }
      seenOnceKeys.push(onceKey);
    }
    outBonus[0] = Math.min(MAX_COACH_ON_HIT_STATUS_BONUS, outBonus[0]! + stacks);
    return 1;
  } catch {
    return -1;
  }
}

/**
 * Mirrors `src/sim/battle/relics.ts:355-390` + `effects.ts:849-860`:
 * computes scoped `triggerStatusId === 'corrode'` + `op.target === 'self'` status bonus stacks
 * applied whenever an active skill applies `corrode` to `self` / `ally_all`.
 * Returns `-1` on corrupted/revoked Proxy reads (caller must fail closed).
 */
function computeScopedSelfCorrodeBonusForCoach(
  skillElement: SkillDef['element'] | undefined,
  triggeredOnceKeys: readonly unknown[] | undefined | typeof EOT_READ_FAILED,
  content: ContentPack | undefined,
  unitClan: CreatureInstance['clan'] | undefined,
  activeRelicIds: readonly string[],
  seenOnceKeys: string[],
): number {
  if (activeRelicIds.length === 0) {
    return 0;
  }
  const relicById = buildRelicLookup(content);
  if (lastRelicLookupCorrupt) {
    return -1;
  }
  if (relicById === null) {
    return 0;
  }
  let triggeredOnceKeysCorrupted = triggeredOnceKeys === EOT_READ_FAILED;
  let safeTriggeredOnceKeys: readonly unknown[] | undefined;
  if (!triggeredOnceKeysCorrupted && triggeredOnceKeys !== undefined && triggeredOnceKeys !== null) {
    try {
      if (Array.isArray(triggeredOnceKeys)) {
        if (readSafeArrayLen(triggeredOnceKeys) === null) {
          triggeredOnceKeysCorrupted = true;
        } else {
          safeTriggeredOnceKeys = triggeredOnceKeys;
        }
      }
    } catch {
      triggeredOnceKeysCorrupted = true;
    }
  }
  COACH_SELF_HP_COST_OUT[0] = 0;
  for (let rIdx = 0; rIdx < activeRelicIds.length; rIdx += 1) {
    const relicId = activeRelicIds[rIdx]!;
    const def = relicById.get(relicId);
    if (!def) continue;
    let rawEffects: unknown;
    try {
      rawEffects = def.effects;
    } catch {
      return -1;
    }
    let validTrigIdx = 0;
    if (rawEffects !== undefined && rawEffects !== null) {
      let isArr = false;
      try {
        isArr = Array.isArray(rawEffects);
      } catch {
        return -1;
      }
      if (isArr) {
        const effectsArr = rawEffects as readonly unknown[];
        const effLen = readSafeArrayLen(effectsArr);
        if (effLen === null) {
          return -1;
        }
        const maxEff = Math.min(effLen, MAX_COACH_ARRAY_SCAN);
        for (let i = 0; i < maxEff; i += 1) {
          let hasOwn = false;
          try {
            hasOwn = Object.prototype.hasOwnProperty.call(effectsArr, i);
          } catch {
            return -1;
          }
          if (!hasOwn) {
            continue;
          }
          let rawTrig: unknown;
          try {
            rawTrig = effectsArr[i];
          } catch {
            return -1;
          }
          const trigRes = evalScopedSelfCorrodeRelicTrigger(
            relicId,
            rawTrig,
            validTrigIdx,
            unitClan,
            skillElement,
            safeTriggeredOnceKeys,
            triggeredOnceKeysCorrupted,
            seenOnceKeys,
            COACH_SELF_HP_COST_OUT,
          );
          if (trigRes < 0) {
            return -1;
          }
          if (trigRes > 0) {
            validTrigIdx += 1;
          }
        }
      }
    }
    let rawDownside: unknown;
    try {
      rawDownside = def.downside;
    } catch {
      return -1;
    }
    if (rawDownside !== undefined) {
      const downRes = evalScopedSelfCorrodeRelicTrigger(
        relicId,
        rawDownside,
        validTrigIdx,
        unitClan,
        skillElement,
        safeTriggeredOnceKeys,
        triggeredOnceKeysCorrupted,
        seenOnceKeys,
        COACH_SELF_HP_COST_OUT,
      );
      if (downRes < 0) {
        return -1;
      }
    }
  }
  return COACH_SELF_HP_COST_OUT[0]!;
}

function keyHintToHighlightAction(keyHint: string): OnboardingHintView['highlightAction'] {
  if (keyHint === 'K') return 'skill1';
  if (keyHint === 'L') return 'skill2';
  return 'skill0';
}

function resolveNormalizedSkillKeyHint(
  rawKeyHint: unknown,
  slotIdx: number,
): (typeof ACTIVE_SKILL_KEY_HINTS)[number] {
  if (typeof rawKeyHint === 'string') {
    const upper = rawKeyHint.trim().toUpperCase();
    if (upper === 'J' || upper === 'K' || upper === 'L') {
      return upper;
    }
  }
  return ACTIVE_SKILL_KEY_HINTS[slotIdx] ?? 'J';
}

const UNSAFE_LIVE_INTERRUPT_REASON_LITERALS: ReadonlySet<string> = new Set([
  'undefined',
  'null',
  'NaN',
  'Infinity',
  '-Infinity',
  'prototype',
  '__proto__',
  'constructor',
  'toString',
  'valueOf',
]);

const MAX_LIVE_INTERRUPT_REASON_RAW_LEN = 65536;

function sanitizeLiveInterruptReason(raw: unknown): string {
  if (
    typeof raw !== 'string' ||
    raw.length === 0 ||
    raw.length > MAX_LIVE_INTERRUPT_REASON_RAW_LEN
  ) {
    return '';
  }
  const normalized = raw
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[「」『』（）()<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (
    normalized.length === 0 ||
    UNSAFE_LIVE_INTERRUPT_REASON_LITERALS.has(normalized) ||
    normalized in Object.prototype
  ) {
    return '';
  }
  let stripped = normalized
    .replace(/^[✦\u2605\u2606•·\s]+/, '')
    .replace(/^可打断[:：·\-\s]*/, '');
  if (stripped.includes('可打断')) {
    const len = stripped.length;
    const codes = new Uint16Array(len);
    let top = 0;
    for (let i = 0; i < len; i += 1) {
      const code = stripped.charCodeAt(i);
      codes[top] = code;
      top += 1;
      if (
        top >= 3 &&
        code === 0x65ad &&
        codes[top - 2] === 0x6253 &&
        codes[top - 3] === 0x53ef
      ) {
        top -= 3;
      }
    }
    if (top === 0) {
      stripped = '';
    } else if (top <= 4096) {
      stripped = String.fromCharCode(...codes.subarray(0, top));
    } else {
      let out = '';
      for (let off = 0; off < top; off += 4096) {
        out += String.fromCharCode(...codes.subarray(off, Math.min(top, off + 4096)));
      }
      stripped = out;
    }
  }
  stripped = stripped
    .replace(/^[✦\u2605\u2606•·:：\-]+/, '')
    .replace(/[✦\u2605\u2606•·:：\-]+$/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[✦\u2605\u2606•·:：\-]+/, '')
    .replace(/[✦\u2605\u2606•·:：\-]+$/, '')
    .trim();
  if (
    stripped.length === 0 ||
    stripped === '打断' ||
    stripped === '直接打断' ||
    UNSAFE_LIVE_INTERRUPT_REASON_LITERALS.has(stripped) ||
    stripped in Object.prototype
  ) {
    return '';
  }
  const codePoints = Array.from(stripped);
  return codePoints.length > 16 ? `${codePoints.slice(0, 15).join('')}…` : stripped;
}

const COACH_FORBIDDEN_NAME_PATTERNS: readonly RegExp[] = (() => {
  const enFull = ['po', 'ke', 'mon'].join('');
  const enAccent = ['po', 'k\u00e9', 'mon'].join('');
  const enShort = ['po', 'ke'].join('');
  const enPocketSpace = ['pocket', ' ', 'monster'].join('');
  const enPocketSnake = ['pocket', '_', 'monster'].join('');
  return [
    new RegExp(enFull, 'i'),
    new RegExp(enAccent, 'i'),
    new RegExp(`(?:^|[^a-z])${enShort}`, 'i'),
    new RegExp(enPocketSpace, 'i'),
    new RegExp(enPocketSnake, 'i'),
    new RegExp(['\u7cbe', '\u7075', '\u7403'].join('')),
    new RegExp(['\u5927', '\u5e08', '\u7403'].join('')),
    new RegExp(['\u5b9d', '\u53ef', '\u68a6'].join('')),
    new RegExp(['\u53e3', '\u888b', '\u5996', '\u602a'].join('')),
    new RegExp(['\u795e', '\u5947', '\u5b9d', '\u8d1d'].join('')),
    new RegExp(['\u5ba0', '\u7269', '\u5c0f', '\u7cbe', '\u7075'].join('')),
    new RegExp(['\u91ce', '\u517d'].join('')),
    new RegExp(['\u6536', '\u670d'].join('')),
    new RegExp(['\u9a6f', '\u517d'].join('')),
    new RegExp(['\u6355', '\u517d'].join('')),
    new RegExp(['\u6355', '\u83b7'].join('')),
    new RegExp(['\u6355', '\u6349'].join('')),
    new RegExp(['\u6293', '\u6355'].join('')),
    new RegExp(['\u56fe', '\u9274'].join('')),
    new RegExp(['\u9053', '\u9986'].join('')),
    new RegExp(['\u8bad', '\u7ec3', '\u5bb6'].join('')),
    new RegExp(['\u8bad', '\u7ec3', '\u5e08'].join('')),
    new RegExp(['\u7cbe', '\u7075'].join('')),
  ];
})();

const COACH_NAME_SLANG_RE = new RegExp(
  '(?:\u666e\u653b|\u6389\u8840|\u96c6\u706b|\u9762\u677f|\u6784\u7b51|\u7834\u9632|\u5927\u62db|\u771f\u4f24|\u5403\u6ee1|\u9057\u7269\u6c60|\u8840\u7ebf|\u6c14\u8840\u538b\u7ebf|\u7206\u53d1\u8f93\u51fa|\u901f\u653b\u6536\u5272)',
);
const COACH_NAME_ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD|RNG|DPS|EOT)\b/;
const COACH_NAME_UNSAFE_TOKEN_RE =
  /(?:__proto__|constructor|prototype|toString|valueOf|hasOwnProperty|isPrototypeOf|propertyIsEnumerable|toLocaleString|\bundefined\b|\bNaN\b|\bInfinity\b|\[object Object\])/i;

function sanitizeCoachName(raw: unknown): string {
  if (typeof raw !== 'string') {
    return '';
  }
  const normalized = raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200d\ufeff]/g, ' ')
    .replace(/[「」『』<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (
    normalized.length === 0 ||
    normalized.includes('\u2605') ||
    normalized.includes('\u2606') ||
    UNSAFE_LIVE_INTERRUPT_REASON_LITERALS.has(normalized) ||
    UNSAFE_LIVE_INTERRUPT_REASON_LITERALS.has(normalized.toLowerCase()) ||
    normalized in Object.prototype ||
    COACH_NAME_UNSAFE_TOKEN_RE.test(normalized) ||
    COACH_NAME_SLANG_RE.test(normalized) ||
    COACH_NAME_ENG_STAT_RE.test(normalized)
  ) {
    return '';
  }
  for (let i = 0; i < COACH_FORBIDDEN_NAME_PATTERNS.length; i += 1) {
    if (COACH_FORBIDDEN_NAME_PATTERNS[i]!.test(normalized)) {
      return '';
    }
  }
  const codePoints = Array.from(normalized);
  return codePoints.length > 16 ? `${codePoints.slice(0, 15).join('')}…` : normalized;
}

const MAX_EOT_TOOLTIP_SCAN_LEN = 256;
const EOT_PASSIVE_MARKER = '敌方回末「';

function capCoachPassiveName(name: string): string {
  const codePoints = Array.from(name);
  return codePoints.length > 10 ? `${codePoints.slice(0, 9).join('')}…` : name;
}

function extractEnemyEotPassiveLabel(
  rawTooltip: unknown,
  allowTwoNames: boolean,
): string {
  if (typeof rawTooltip !== 'string' || rawTooltip.length === 0) {
    return '敌方回末被动';
  }
  const bounded =
    rawTooltip.length > MAX_EOT_TOOLTIP_SCAN_LEN
      ? rawTooltip.slice(0, MAX_EOT_TOOLTIP_SCAN_LEN)
      : rawTooltip;
  const markerIdx = bounded.indexOf(EOT_PASSIVE_MARKER);
  if (markerIdx < 0) {
    return '敌方回末被动';
  }
  const name1Start = markerIdx + EOT_PASSIVE_MARKER.length;
  const name1End = bounded.indexOf('」', name1Start);
  if (name1End <= name1Start) {
    return '敌方回末被动';
  }
  const rawName1 = bounded.slice(name1Start, name1End);
  if (rawName1.indexOf('「') >= 0) {
    return '敌方回末被动';
  }
  const cleanName1 = sanitizeCoachName(rawName1);
  if (cleanName1.length === 0) {
    return '敌方回末被动';
  }
  const displayName1 = capCoachPassiveName(cleanName1);
  const afterClose1 = name1End + 1;
  if (afterClose1 < bounded.length) {
    const nextCh = bounded[afterClose1];
    if (nextCh === '等') {
      return `敌方回末「${displayName1}」等`;
    }
    if (nextCh === '「') {
      const name2Start = afterClose1 + 1;
      const name2End = bounded.indexOf('」', name2Start);
      if (name2End > name2Start) {
        const rawName2 = bounded.slice(name2Start, name2End);
        if (rawName2.indexOf('「') < 0) {
          const cleanName2 = sanitizeCoachName(rawName2);
          if (cleanName2 === cleanName1) {
            return `敌方回末「${displayName1}」`;
          }
          if (cleanName2.length > 0) {
            const displayName2 = capCoachPassiveName(cleanName2);
            if (
              allowTwoNames &&
              Array.from(displayName1).length + Array.from(displayName2).length <= 10
            ) {
              return `敌方回末「${displayName1}」「${displayName2}」`;
            }
            return `敌方回末「${displayName1}」等`;
          }
        }
      }
      return `敌方回末「${displayName1}」等`;
    }
  }
  return `敌方回末「${displayName1}」`;
}

interface SkillCostSnapshot {
  readonly type: SkillDef['cost']['type'] | undefined;
  readonly amount: number;
  readonly statusId: string;
  readonly from: SkillDef['cost']['from'] | undefined;
}

function readSkillCostSnapshot(
  skill: SkillDef | null | undefined,
): SkillCostSnapshot | undefined {
  if (skill == null) {
    return undefined;
  }
  const rawCost: unknown = skill.cost;
  if (rawCost === null || typeof rawCost !== 'object' || isSafeArray(rawCost)) {
    return undefined;
  }
  const costObj = rawCost as Record<string, unknown>;
  const rawType = costObj['type'];
  const type = typeof rawType === 'string' ? (rawType as SkillDef['cost']['type']) : undefined;
  const rawAmount = costObj['amount'];
  const amount =
    typeof rawAmount === 'number' && Number.isFinite(rawAmount) && rawAmount > 0
      ? Math.floor(rawAmount)
      : 0;
  const rawStatusId = costObj['statusId'];
  const statusId = typeof rawStatusId === 'string' ? rawStatusId.trim() : '';
  const rawFrom = costObj['from'];
  const from = rawFrom === 'self' || rawFrom === 'target' ? rawFrom : undefined;
  return { type, amount, statusId, from };
}

function evaluateWeaknessSkillGate(
  unit: CreatureInstance,
  skill: SkillDef,
  battle: BattleState | null,
  primaryFoe: CreatureInstance | undefined,
  options: {
    readonly turnAdvance: boolean;
    readonly slotView?: SkillSlotView;
    readonly relics?: RunState['relics'];
    readonly content?: ContentPack;
    readonly relicSynergyMode?: boolean;
    readonly requireWeaknessDetonate?: boolean;
    readonly coachCache?: CoachReadCache;
  },
): {
  readonly castable: boolean;
  readonly gate: WeaknessSkillGate;
  readonly requiredStatusId?: string;
} {
  if (skill.trigger !== 'active') {
    return { castable: false, gate: 'other' };
  }

  const cdKey = `${unit.uid}:${skill.id}`;
  const cooldowns = battle?.skillCooldowns;
  const hasCdEntry =
    cooldowns !== undefined &&
    cooldowns !== null &&
    Object.prototype.hasOwnProperty.call(cooldowns, cdKey);
  const rawCd = hasCdEntry ? cooldowns[cdKey] : 0;
  if (
    rawCd !== undefined &&
    rawCd !== null &&
    (typeof rawCd !== 'number' || !Number.isFinite(rawCd))
  ) {
    return { castable: false, gate: 'cooldown' };
  }
  const normalizedCd = typeof rawCd === 'number' && rawCd > 0 ? Math.floor(rawCd) : 0;
  const effectiveCd = options.turnAdvance ? Math.max(0, normalizedCd - 1) : normalizedCd;
  if (effectiveCd > 0) {
    return { castable: false, gate: 'cooldown' };
  }

  const cost = readSkillCostSnapshot(skill);
  const amount = cost !== undefined ? cost.amount : 0;
  if (cost !== undefined && amount > 0) {
    switch (cost.type) {
      case 'none':
      case 'cooldown':
        break;
      case 'charge': {
        const safeCharge =
          typeof unit.charge === 'number' && Number.isFinite(unit.charge) ? unit.charge : -1;
        if (safeCharge < amount) {
          return { castable: false, gate: 'charge' };
        }
        break;
      }
      case 'hp_pct': {
        if (
          typeof unit.maxHp !== 'number' ||
          !Number.isFinite(unit.maxHp) ||
          unit.maxHp <= 0 ||
          typeof unit.hp !== 'number' ||
          !Number.isFinite(unit.hp) ||
          unit.hp <= 0
        ) {
          return { castable: false, gate: 'hp_pct' };
        }
        if (!options.turnAdvance && options.slotView !== undefined) {
          if (options.slotView.castable === false && options.slotView.blockedReason === '气血不足') {
            return { castable: false, gate: 'hp_pct' };
          }
          if (options.slotView.castable === true) {
            break;
          }
        }
        const clampedBp = Math.min(10000, amount);
        const rawCost = Math.max(1, Math.floor((unit.maxHp * clampedBp) / 10000));
        const rawSkillEl: unknown = skill.element;
        const resolvedSkillEl = isValidElementId(rawSkillEl)
          ? rawSkillEl
          : options.coachCache !== undefined
            ? options.coachCache.getUnitElement(unit)
            : readSafeUnitElement(unit);
        const deltaBp = computeSelfHpCostDeltaBpForCoach(
          unit,
          resolvedSkillEl,
          readSafeTriggeredOnceKeysOrFailed(battle),
          options.relics,
          options.content,
          options.relicSynergyMode,
          options.coachCache !== undefined ? options.coachCache.getUnitClan(unit) : undefined,
          options.coachCache !== undefined,
          options.coachCache?.getActiveRelicIds(),
        );
        if (deltaBp === null) {
          return { castable: false, gate: 'hp_pct' };
        }
        const hpCost =
          deltaBp === 0
            ? rawCost
            : Math.max(1, Math.floor((rawCost * (10000 + deltaBp) + 5000) / 10000));
        if (!Number.isFinite(hpCost) || unit.hp <= hpCost) {
          return { castable: false, gate: 'hp_pct' };
        }
        break;
      }
      case 'stacks': {
        const statusId = cost.statusId;
        if (statusId.length > 0 && cost.from !== undefined) {
          const holder = cost.from === 'self' ? unit : primaryFoe;
          const rawStacks = readStatusStacks(holder, statusId);
          // Living switch advances a turn, and EOT corrode decays enemy/self corrode by 1.
          const effectiveStacks =
            options.turnAdvance && statusId === 'corrode'
              ? Math.max(0, rawStacks - 1)
              : rawStacks;
          if (effectiveStacks < amount) {
            return { castable: false, gate: 'stacks', requiredStatusId: statusId };
          }
        } else {
          const safeCharge =
            typeof unit.charge === 'number' && Number.isFinite(unit.charge) ? unit.charge : -1;
          if (safeCharge < amount) {
            return { castable: false, gate: 'charge' };
          }
        }
        break;
      }
      default:
        break;
    }
  }

  // For skills whose weakness only comes from `detonate_status(bonusEffect: 'weakness')`
  // (e.g. `corrode_sulfur`, `echo_undertow`), verify target actually holds >0 stacks to detonate.
  if (options.requireWeaknessDetonate !== false && isSafeArray(skill.effects) && skill.effects.length > 0) {
    const hasDirectWeakness = skill.effects.some(
      (eff) => eff.kind === 'apply_status' && eff.statusId === 'weakness' && eff.stacks > 0,
    );
    if (!hasDirectWeakness) {
      const detonateEffects = skill.effects.filter(
        (eff): eff is Extract<(typeof skill.effects)[number], { readonly kind: 'detonate_status' }> =>
          eff.kind === 'detonate_status' && eff.bonusEffect === 'weakness',
      );
      if (detonateEffects.length > 0) {
        const anyDetonateReady = detonateEffects.some((eff) => {
          const holder = eff.from === 'self' ? unit : primaryFoe;
          const rawStacks = readStatusStacks(holder, eff.statusId);
          const effectiveStacks =
            options.turnAdvance && eff.statusId === 'corrode'
              ? Math.max(0, rawStacks - 1)
              : rawStacks;
          return effectiveStacks > 0;
        });
        if (!anyDetonateReady) {
          return {
            castable: false,
            gate: 'stacks',
            requiredStatusId: detonateEffects[0]!.statusId,
          };
        }
      }
    }
  }

  if (!options.turnAdvance && options.slotView?.castable === false) {
    return {
      castable: false,
      gate: inferGateFromBlockedReason(options.slotView.blockedReason, cost?.type),
      ...(cost?.type === 'stacks' && cost.statusId ? { requiredStatusId: cost.statusId } : {}),
    };
  }

  return { castable: true, gate: null };
}

function slot0GainsCharge(
  unit: CreatureInstance | undefined,
  skillById: ReadonlyMap<string, SkillDef> | null,
  coachCache?: CoachReadCache,
): boolean {
  if (!unit || !Number.isFinite(unit.hp) || unit.hp <= 0 || skillById === null) {
    return false;
  }
  const skillIds =
    coachCache !== undefined
      ? coachCache.getUnitEffectiveSkillIds(unit)
      : getEffectiveSkillIds(unit);
  for (let i = 0; i < skillIds.length; i += 1) {
    const skillId = skillIds[i]!;
    const def = skillById.get(skillId);
    if (def === undefined) {
      return false;
    }
    try {
      if (def.trigger !== 'active') {
        continue;
      }
      const rawGain: unknown = def.chargeGain;
      if (typeof rawGain === 'number' && Number.isFinite(rawGain) && rawGain > 0) {
        return true;
      }
      const rawEffects: unknown = def.effects;
      if (isSafeArray(rawEffects)) {
        const effLen = safeArrayLenBounded(rawEffects, MAX_COACH_ARRAY_SCAN);
        for (let ei = 0; ei < effLen; ei += 1) {
          const eff = readOwnArrayElement(rawEffects, ei) as
            | NonNullable<SkillDef['effects']>[number]
            | undefined;
          if (eff != null && typeof eff === 'object' && eff.kind === 'gain_charge' && eff.amount > 0) {
            return true;
          }
        }
      }
      return false;
    } catch {
      return false;
    }
  }
  return false;
}

function resolvePrimaryLivingFoe(
  battle: BattleState | null,
  preferredTargetUid?: string | null,
): CreatureInstance | undefined {
  if (battle == null || typeof battle !== 'object') {
    return undefined;
  }
  let rawEnemies: unknown;
  let rawPactTargetUid: unknown;
  try {
    rawEnemies = battle.enemies;
    rawPactTargetUid = battle.pactTargetUid;
  } catch {
    return undefined;
  }
  const maxScan = safeArrayLenBounded(rawEnemies);
  if (maxScan === 0) {
    return undefined;
  }
  const enemies = rawEnemies as readonly (CreatureInstance | null | undefined)[];
  const prefUid =
    typeof preferredTargetUid === 'string' && preferredTargetUid.length > 0
      ? preferredTargetUid
      : null;
  const pactUid =
    typeof rawPactTargetUid === 'string' && rawPactTargetUid.length > 0
      ? rawPactTargetUid
      : null;
  let pactMatched: CreatureInstance | undefined;
  let firstLiving: CreatureInstance | undefined;
  for (let i = 0; i < maxScan; i += 1) {
    const foe = readOwnArrayElement(enemies, i) as CreatureInstance | null | undefined;
    if (foe == null || typeof foe !== 'object') {
      continue;
    }
    let rawHp: unknown;
    let rawUid: unknown;
    try {
      rawHp = foe.hp;
      if (typeof rawHp !== 'number' || !Number.isFinite(rawHp) || rawHp <= 0) {
        continue;
      }
      rawUid = prefUid !== null || pactUid !== null ? foe.uid : undefined;
    } catch {
      continue;
    }
    if (prefUid !== null && rawUid === prefUid) {
      return foe;
    }
    if (pactMatched === undefined && pactUid !== null && rawUid === pactUid) {
      pactMatched = foe;
    }
    if (firstLiving === undefined) {
      firstLiving = foe;
    }
  }
  return pactMatched ?? firstLiving;
}

function findPartyUnitView(
  snapshot: UiViewModel,
  unit: CreatureInstance,
  slotIndex: number,
  getUnitUid?: () => string | null,
): UnitView | undefined {
  let battleAllies: readonly (UnitView | null | undefined)[] | undefined;
  let party: readonly (UnitView | null | undefined)[] | undefined;
  try {
    battleAllies = snapshot?.battle?.allies;
  } catch {
    battleAllies = undefined;
  }
  try {
    party = snapshot?.party;
  } catch {
    party = undefined;
  }
  const battleAlliesLen = isSafeArray(battleAllies) ? readSafeArrayLen(battleAllies) : 0;
  const partyLen = isSafeArray(party) ? readSafeArrayLen(party) : 0;
  const hasBattleAllies = battleAlliesLen !== null && battleAlliesLen > 0;
  const hasParty = partyLen !== null && partyLen > 0;

  const findByUidBounded = (
    list: readonly (UnitView | null | undefined)[],
    len: number,
    targetUid: string,
  ): UnitView | undefined => {
    const maxScan = Math.min(len, MAX_COACH_ARRAY_SCAN);
    for (let i = 0; i < maxScan; i += 1) {
      let hasOwn = false;
      try {
        hasOwn = Object.prototype.hasOwnProperty.call(list, i);
      } catch {
        continue;
      }
      if (!hasOwn) {
        continue;
      }
      let entry: UnitView | null | undefined;
      try {
        entry = list[i];
        if (entry != null && entry.instanceId === targetUid) {
          return entry;
        }
      } catch {
        continue;
      }
    }
    return undefined;
  };

  if (hasBattleAllies || hasParty) {
    const unitUid =
      getUnitUid !== undefined
        ? getUnitUid()
        : (() => {
            try {
              const rawUid: unknown = unit.uid;
              return typeof rawUid === 'string' && rawUid.length > 0 ? rawUid : null;
            } catch {
              return null;
            }
          })();
    if (unitUid !== null) {
      if (hasBattleAllies && battleAllies !== undefined && battleAlliesLen !== null) {
        const byBattleId = findByUidBounded(battleAllies, battleAlliesLen, unitUid);
        if (byBattleId !== undefined) {
          return byBattleId;
        }
      }
      if (hasParty && party !== undefined && partyLen !== null) {
        const byPartyId = findByUidBounded(party, partyLen, unitUid);
        if (byPartyId !== undefined) {
          return byPartyId;
        }
      }
    }
  }
  const fallbackList = hasBattleAllies
    ? battleAllies!
    : hasParty
      ? party!
      : null;
  const fallbackLen = hasBattleAllies
    ? (battleAlliesLen ?? 0)
    : hasParty
      ? (partyLen ?? 0)
      : 0;
  if (
    fallbackList !== null &&
    Number.isInteger(slotIndex) &&
    slotIndex >= 0 &&
    slotIndex < Math.min(fallbackLen, MAX_COACH_ARRAY_SCAN)
  ) {
    try {
      if (Object.prototype.hasOwnProperty.call(fallbackList, slotIndex)) {
        return fallbackList[slotIndex] ?? undefined;
      }
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function isPartyUnitSwitchLethal(
  snapshot: UiViewModel,
  unit: CreatureInstance,
  resolvedView?: UnitView,
  knownUnitUid?: string | null,
  strictFailClosed = false,
): boolean {
  try {
    if (resolvedView != null) {
      const rawFc: unknown = resolvedView.switchForecast;
      if (rawFc !== null && typeof rawFc === 'object' && !isSafeArray(rawFc)) {
        if ((rawFc as Record<string, unknown>)['lethalRisk'] === true) {
          return true;
        }
      }
    }
    const unitUid: string | null =
      knownUnitUid !== undefined
        ? knownUnitUid
        : typeof unit.uid === 'string' && unit.uid.length > 0
          ? unit.uid
          : null;
    if (strictFailClosed && unitUid === null) {
      return true;
    }
    const scanViewListLethal = (list: readonly UnitView[] | undefined): boolean => {
      if (!isSafeArray(list)) {
        return false;
      }
      const listLen = readSafeArrayLen(list);
      if (listLen === null) {
        return true;
      }
      if (listLen === 0 || unitUid === null) {
        return false;
      }
      const maxScan = Math.min(listLen, MAX_COACH_ARRAY_SCAN);
      for (let i = 0; i < maxScan; i += 1) {
        let hasOwn = false;
        try {
          hasOwn = Object.prototype.hasOwnProperty.call(list, i);
        } catch {
          if (strictFailClosed) return true;
          continue;
        }
        if (!hasOwn) {
          continue;
        }
        const pv = list[i];
        if (pv == null) continue;
        if (pv.instanceId !== unitUid) continue;
        if (pv === resolvedView) return false;
        const rawFc: unknown = pv.switchForecast;
        if (rawFc !== null && typeof rawFc === 'object' && !isSafeArray(rawFc)) {
          if ((rawFc as Record<string, unknown>)['lethalRisk'] === true) {
            return true;
          }
        }
        return false;
      }
      return false;
    };

    const battleAllies = snapshot?.battle?.allies;
    if (strictFailClosed && resolvedView === undefined && scanViewListLethal(battleAllies)) {
      return true;
    }
    const party = snapshot?.party;
    if (party !== battleAllies && scanViewListLethal(party)) {
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

function battleHasLivingBackFoeForFrontPrimary(
  battle: BattleState | null,
  primaryFoe: CreatureInstance | undefined,
): boolean {
  let primaryRow: unknown;
  let rawEnemies: unknown;
  try {
    primaryRow = primaryFoe?.row;
    rawEnemies = battle?.enemies;
  } catch {
    return false;
  }
  if (primaryRow !== 'front') {
    return false;
  }
  const scanLen = safeArrayLenBounded(rawEnemies);
  if (scanLen === 0) {
    return false;
  }
  const enemies = rawEnemies as readonly unknown[];
  for (let i = 0; i < scanLen; i += 1) {
    const enemy = readOwnArrayElement(enemies, i);
    if (enemy == null || typeof enemy !== 'object') {
      continue;
    }
    try {
      const e = enemy as CreatureInstance;
      if (typeof e.hp === 'number' && Number.isFinite(e.hp) && e.hp > 0 && e.row === 'back') {
        return true;
      }
    } catch {
      continue;
    }
  }
  return false;
}

function resolveActiveWeaknessSkillsForUnit(
  unit: CreatureInstance | undefined,
  unitView: UnitView | undefined,
  battle: BattleState | null,
  primaryFoe: CreatureInstance | undefined,
  skillById: ReadonlyMap<string, SkillDef> | null,
  turnAdvance = false,
  relics?: RunState['relics'],
  content?: ContentPack,
  relicSynergyMode?: boolean,
  knownUnitHp?: number | null,
  coachCache?: CoachReadCache,
): readonly ResolvedWeaknessSkill[] {
  if (!unit) {
    return [];
  }
  const rawUnitHp: unknown = knownUnitHp !== undefined ? knownUnitHp : unit.hp;
  if (typeof rawUnitHp !== 'number' || !Number.isFinite(rawUnitHp) || rawUnitHp <= 0) {
    return [];
  }
  const effectiveCache = coachCache ?? createCoachReadCache(relics, unit);

  const rawUnitSkills = unitView?.skills;
  const unitSkills = isSafeArray(rawUnitSkills) ? rawUnitSkills : null;
  const hasLivingBackFoe = battleHasLivingBackFoeForFrontPrimary(battle, primaryFoe);

  const slotViewById = new Map<string, SkillSlotView>();
  if (unitSkills !== null) {
    const maxSlots = Math.min(unitSkills.length, ACTIVE_SKILL_KEY_HINTS.length);
    for (let i = 0; i < maxSlots; i += 1) {
      const slot = unitSkills[i];
      if (slot == null || typeof slot.id !== 'string') {
        continue;
      }
      slotViewById.set(slot.id, slot);
    }
  }

  const resolved: ResolvedWeaknessSkill[] = [];
  if (skillById !== null) {
    const skillIds = effectiveCache.getUnitEffectiveSkillIds(unit);
    let activeSlotIdx = 0;
    for (let i = 0; i < skillIds.length; i += 1) {
      const skillId = skillIds[i]!;
      const def = skillById.get(skillId);
      if (def !== undefined && def.trigger !== 'active') {
        continue;
      }
      if (activeSlotIdx >= ACTIVE_SKILL_KEY_HINTS.length) {
        break;
      }
      const slotView = slotViewById.get(skillId);
      const keyHint = slotView?.keyHint ?? ACTIVE_SKILL_KEY_HINTS[activeSlotIdx]!;
      activeSlotIdx += 1;

      const appliesWeakness = skillId === 'probe_weakness' || skillDefAppliesWeakness(def);
      if (!appliesWeakness) {
        continue;
      }

      const skillName =
        slotView?.name ??
        def?.name ??
        (skillId === 'probe_weakness' ? PROBE_WEAKNESS_DISPLAY_NAME : skillId);
      if (skillId === 'probe_weakness') {
        resolved.push({
          skillId,
          skillName,
          keyHint,
          castable: true,
          gate: null,
        });
        continue;
      }

      const gateInfo =
        def !== undefined
          ? evaluateWeaknessSkillGate(unit, def, battle, primaryFoe, {
              turnAdvance,
              slotView,
              relics,
              content,
              relicSynergyMode,
              coachCache: effectiveCache,
            })
          : { castable: slotView?.castable !== false, gate: null as WeaknessSkillGate };
      const missesFrontPrimaryFoe =
        hasLivingBackFoe &&
        (def !== undefined
          ? def.target !== 'enemy_all' && def.rowTarget === 'back'
          : slotView?.rowTarget === 'back');
      resolved.push({
        skillId,
        skillName,
        keyHint,
        castable: gateInfo.castable,
        gate: gateInfo.gate,
        ...(gateInfo.requiredStatusId !== undefined
          ? { requiredStatusId: gateInfo.requiredStatusId }
          : {}),
        ...(missesFrontPrimaryFoe ? { missesFrontPrimaryFoe: true } : {}),
      });
    }
    return resolved;
  }

  // Fallback when ContentPack is omitted: inspect projected SkillSlotView metadata (max 3 slots).
  if (unitSkills !== null && unitSkills.length > 0) {
    const maxSlots = Math.min(unitSkills.length, ACTIVE_SKILL_KEY_HINTS.length);
    for (let i = 0; i < maxSlots; i += 1) {
      const slot = unitSkills[i];
      if (slot == null || typeof slot.id !== 'string') {
        continue;
      }
      if (NON_WEAKNESS_DESC_SKILL_IDS.has(slot.id)) {
        continue;
      }
      const looksLikeWeakness =
        slot.id === 'probe_weakness' ||
        (typeof slot.description === 'string' && slot.description.includes('虚弱'));
      if (!looksLikeWeakness) {
        continue;
      }
      const cdRem =
        typeof slot.cooldownRemaining === 'number' && Number.isFinite(slot.cooldownRemaining)
          ? Math.max(0, Math.floor(slot.cooldownRemaining))
          : 0;
      const blockedByCdOnly =
        slot.castable === false &&
        cdRem > 0 &&
        (slot.blockedReason === null ||
          slot.blockedReason === undefined ||
          slot.blockedReason.startsWith('冷却'));
      const castable =
        turnAdvance && blockedByCdOnly ? cdRem <= 1 : slot.castable !== false;
      const gate: WeaknessSkillGate = castable
        ? null
        : inferGateFromBlockedReason(slot.blockedReason);
      const missesFrontPrimaryFoe = hasLivingBackFoe && slot.rowTarget === 'back';
      const skillName =
        typeof slot.name === 'string' && slot.name.trim().length > 0 ? slot.name : slot.id;
      const keyHint =
        typeof slot.keyHint === 'string' && slot.keyHint.length > 0
          ? slot.keyHint
          : (ACTIVE_SKILL_KEY_HINTS[i] ?? 'J');
      resolved.push({
        skillId: slot.id,
        skillName,
        keyHint,
        castable,
        gate,
        ...(missesFrontPrimaryFoe ? { missesFrontPrimaryFoe: true } : {}),
      });
    }
    return resolved;
  }

  const effectiveSkillIds = effectiveCache
    .getUnitEffectiveSkillIds(unit)
    .slice(0, ACTIVE_SKILL_KEY_HINTS.length);
  const probeIdx = effectiveSkillIds.indexOf('probe_weakness');
  if (probeIdx >= 0) {
    resolved.push({
      skillId: 'probe_weakness',
      skillName: PROBE_WEAKNESS_DISPLAY_NAME,
      keyHint: ACTIVE_SKILL_KEY_HINTS[probeIdx] ?? 'K',
      castable: true,
      gate: null,
    });
  }
  return resolved;
}

/**
 * Pure helper detecting whether a creature possesses any weakness-applying skill
 * (`apply_status` with `statusId: 'weakness'`, `detonate_status` with `bonusEffect: 'weakness'`,
 * legacy `weaknessStacks > 0` / `effect === 'apply_weakness'`, or default `[K] probe_weakness`
 * when `unit.skillIds` is empty per `combat.ts:452-478`).
 */
export function unitHasWeaknessSkill(
  unit: CreatureInstance | null | undefined,
  content?: ContentPack,
): boolean {
  if (unit == null || typeof unit !== 'object') {
    return false;
  }
  const skillIds = getEffectiveSkillIds(unit);
  const skillById = buildSkillLookup(content);
  for (const skillId of skillIds) {
    if (skillId === 'probe_weakness') {
      return true;
    }
    if (skillById !== null && skillDefAppliesWeakness(skillById.get(skillId))) {
      return true;
    }
  }
  return false;
}

interface FindWeaknessBenchAllyOptions {
  readonly skipActiveScan?: boolean;
  readonly skipLethalSwitch?: boolean;
  readonly skipBackRowForFrontFoe?: boolean;
  readonly primaryFoe?: CreatureInstance | undefined;
  readonly skillById?: ReadonlyMap<string, SkillDef> | null;
  readonly knownActiveAlive?: boolean;
  readonly coachCache?: CoachReadCache;
}

function findWeaknessBenchAllyInternal(
  state: RunState,
  snapshot: UiViewModel,
  content?: ContentPack,
  options?: FindWeaknessBenchAllyOptions,
): WeaknessBenchAllyRiskHint | null {
  if (state == null || typeof state !== 'object') {
    return null;
  }
  let rawMembers: unknown;
  let rawActiveIndex: unknown;
  try {
    rawMembers = state.party?.members;
    rawActiveIndex = state.party?.activeIndex;
  } catch {
    return null;
  }
  const maxMembersScan = safeArrayLenBounded(rawMembers);
  if (maxMembersScan === 0) {
    return null;
  }
  const members = rawMembers as readonly (CreatureInstance | null | undefined)[];
  const activeIndex =
    typeof rawActiveIndex === 'number' && Number.isInteger(rawActiveIndex) && rawActiveIndex >= 0
      ? rawActiveIndex
      : -1;
  let activeMember: CreatureInstance | null | undefined;
  if (activeIndex >= 0 && activeIndex < maxMembersScan) {
    try {
      if (Object.prototype.hasOwnProperty.call(members, activeIndex)) {
        activeMember = members[activeIndex];
      }
    } catch {
      activeMember = undefined;
    }
  }
  const effectiveCache = options?.coachCache ?? createCoachReadCache(state.relics, activeMember ?? undefined);
  const activeAlive =
    options?.knownActiveAlive !== undefined
      ? options.knownActiveAlive
      : (() => {
          let rawActiveHp: unknown;
          try {
            rawActiveHp = activeMember?.hp;
          } catch {
            return false;
          }
          return typeof rawActiveHp === 'number' && Number.isFinite(rawActiveHp) && rawActiveHp > 0;
        })();
  const primaryFoe =
    options && 'primaryFoe' in options
      ? options.primaryFoe
      : resolvePrimaryLivingFoe(state.battle, snapshot?.battle?.binding?.targetInstanceId);
  const skillById =
    options && 'skillById' in options ? (options.skillById ?? null) : buildSkillLookup(content);
  const skipLethalSwitch = options?.skipLethalSwitch !== false;
  const skipBackRowForFrontFoe = options?.skipBackRowForFrontFoe === true;

  if (activeAlive && activeMember != null && options?.skipActiveScan !== true) {
    const activeView = findPartyUnitView(snapshot, activeMember, activeIndex);
    const activeWeaknessSkills = resolveActiveWeaknessSkillsForUnit(
      activeMember,
      activeView,
      state.battle,
      primaryFoe,
      skillById,
      false,
      state.relics,
      content,
      state.relicSynergyMode,
      undefined,
      effectiveCache,
    );
    if (
      activeWeaknessSkills.some(
        (sk) => sk.castable && (!skipBackRowForFrontFoe || sk.missesFrontPrimaryFoe !== true),
      )
    ) {
      return null;
    }
  }

  // Living switch consumes a turn (CD -1, enemy corrode -1); forced switch when active fainted does not.
  const switchAdvancesTurn = activeAlive;
  let firstCounteredFallback: WeaknessBenchAllyRiskHint | null = null;

  for (let idx = 0; idx < maxMembersScan; idx += 1) {
    if (idx === activeIndex) {
      continue;
    }
    const member = readOwnArrayElement(members, idx) as CreatureInstance | null | undefined;
    if (!member || typeof member !== 'object') {
      continue;
    }
    let rawHp: unknown;
    try {
      rawHp = member.hp;
    } catch {
      continue;
    }
    if (typeof rawHp !== 'number' || !Number.isFinite(rawHp) || rawHp <= 0) {
      continue;
    }
    const memberView = findPartyUnitView(snapshot, member, idx);
    if (skipLethalSwitch && switchAdvancesTurn && isPartyUnitSwitchLethal(snapshot, member, memberView)) {
      continue;
    }
    const benchWeaknessSkills = resolveActiveWeaknessSkillsForUnit(
      member,
      memberView,
      state.battle,
      primaryFoe,
      skillById,
      switchAdvancesTurn,
      state.relics,
      content,
      state.relicSynergyMode,
      undefined,
      effectiveCache,
    );
    const readySkill = benchWeaknessSkills.find(
      (sk) => sk.castable && (!skipBackRowForFrontFoe || sk.missesFrontPrimaryFoe !== true),
    );
    if (readySkill === undefined) {
      continue;
    }

    const displayName = resolveUnitDisplayName(member, memberView, content);
    const memberEl = effectiveCache.getUnitElement(member);
    const counteredByEnemyElement =
      memberEl !== undefined
        ? findCounteringLivingEnemyElement(state.battle, memberEl, effectiveCache)
        : null;
    const candidate: WeaknessBenchAllyRiskHint = {
      slotNumber: idx + 1,
      name: displayName,
      skillName: readySkill.skillName,
      counteredByEnemyElement,
    };
    if (counteredByEnemyElement === null) {
      return candidate;
    }
    if (firstCounteredFallback === null) {
      firstCounteredFallback = candidate;
    }
  }

  return firstCounteredFallback;
}

/**
 * WuXing-counter-aware helper checking whether the active ally lacks an immediately usable
 * weakness-applying skill and, if so, selecting a living bench ally whose weakness skill
 * will be ready to cast on switch-in (mirroring sim turn-advance semantics).
 * When multiple bench allies qualify, prefers one NOT countered by any living enemy;
 * otherwise returns the first countered candidate with `counteredByEnemyElement` populated.
 */
export function findWeaknessBenchAllyWithRisk(
  state: RunState,
  snapshot: UiViewModel,
  content?: ContentPack,
): WeaknessBenchAllyRiskHint | null {
  // Preserve low-HP skill-gate inspection semantics for direct callers (e.g. R10-P2-5 hp_pct relic tests);
  // onboarding coach calls `findWeaknessBenchAllyInternal` with `skipLethalSwitch: true` for living swaps.
  return findWeaknessBenchAllyInternal(state, snapshot, content, {
    skipLethalSwitch: false,
  });
}

/**
 * Pure helper that checks whether the active ally currently lacks an immediately usable
 * weakness-applying skill and, if so, finds the best living bench ally (preferring one not
 * countered by any living enemy) whose weakness skill will be ready to cast on switch-in.
 */
export function findWeaknessBenchAlly(
  state: RunState,
  snapshot: UiViewModel,
  content?: ContentPack,
): WeaknessBenchAllyHint | null {
  const resolved = findWeaknessBenchAllyWithRisk(state, snapshot, content);
  if (resolved === null) {
    return null;
  }
  return {
    slotNumber: resolved.slotNumber,
    name: resolved.name,
    skillName: resolved.skillName,
  };
}

interface ResolvedStripShieldSkill {
  readonly skillId: string;
  readonly skillName: string;
  readonly keyHint: string;
  readonly castable: boolean;
  readonly isAoe: boolean;
  readonly missesFrontPrimaryFoe?: boolean;
}

interface StripShieldBenchAllyRiskHint {
  readonly slotNumber: number;
  readonly name: string;
  readonly skillName: string;
  readonly isAoe: boolean;
  readonly counteredByEnemyElement: ElementId | null;
  readonly missesFrontPrimaryFoe?: boolean;
}

function resolveUnitDisplayName(
  unit: CreatureInstance,
  unitView: UnitView | undefined,
  content?: ContentPack,
  fallback = '夜兽',
): string {
  const rawViewName = unitView?.name;
  if (typeof rawViewName === 'string') {
    const fromView = rawViewName.trim();
    if (fromView.length > 0) {
      return fromView;
    }
  }
  const speciesId = typeof unit?.speciesId === 'string' ? unit.speciesId : '';
  const rawPackName =
    speciesId.length > 0 ? buildSpeciesLookup(content)?.get(speciesId)?.name : undefined;
  if (typeof rawPackName === 'string') {
    const fromPack = rawPackName.trim();
    if (fromPack.length > 0) {
      return fromPack;
    }
  }
  const raw = speciesId.trim();
  return raw.length > 0 ? raw : fallback;
}

function resolveActiveStripShieldSkillsForUnit(
  unit: CreatureInstance | undefined,
  unitView: UnitView | undefined,
  battle: BattleState | null,
  targetFoe: CreatureInstance | undefined,
  skillById: ReadonlyMap<string, SkillDef> | null,
  turnAdvance = false,
  relics?: RunState['relics'],
  content?: ContentPack,
  relicSynergyMode?: boolean,
  coachCache?: CoachReadCache,
): readonly ResolvedStripShieldSkill[] {
  if (!unit || !Number.isFinite(unit.hp) || unit.hp <= 0) {
    return [];
  }
  const effectiveCache = coachCache ?? createCoachReadCache(relics, unit);

  const rawUnitSkills = unitView?.skills;
  const unitSkills = isSafeArray(rawUnitSkills) ? rawUnitSkills : null;
  const hasLivingBackFoe = battleHasLivingBackFoeForFrontPrimary(battle, targetFoe);

  const slotViewById = new Map<string, SkillSlotView>();
  if (unitSkills !== null) {
    const maxSlots = Math.min(unitSkills.length, ACTIVE_SKILL_KEY_HINTS.length);
    for (let i = 0; i < maxSlots; i += 1) {
      const slot = unitSkills[i];
      if (slot == null || typeof slot.id !== 'string') {
        continue;
      }
      slotViewById.set(slot.id, slot);
    }
  }

  const resolved: ResolvedStripShieldSkill[] = [];
  if (skillById !== null) {
    const skillIds = effectiveCache.getUnitEffectiveSkillIds(unit);
    let activeSlotIdx = 0;
    for (let i = 0; i < skillIds.length; i += 1) {
      const skillId = skillIds[i]!;
      const def = skillById.get(skillId);
      if (def !== undefined && def.trigger !== 'active') {
        continue;
      }
      if (activeSlotIdx >= ACTIVE_SKILL_KEY_HINTS.length) {
        break;
      }
      const slotView = slotViewById.get(skillId);
      const keyHint = slotView?.keyHint ?? ACTIVE_SKILL_KEY_HINTS[activeSlotIdx]!;
      activeSlotIdx += 1;

      if (!skillDefStripsShield(def)) {
        continue;
      }

      const skillName = slotView?.name ?? def?.name ?? skillId;
      const gateInfo =
        def !== undefined
          ? evaluateWeaknessSkillGate(unit, def, battle, targetFoe, {
              turnAdvance,
              slotView,
              relics,
              content,
              relicSynergyMode,
              requireWeaknessDetonate: false,
              coachCache: effectiveCache,
            })
          : { castable: slotView?.castable !== false, gate: null as WeaknessSkillGate };
      const isAoe = def?.target === 'enemy_all';
      const missesFrontPrimaryFoe =
        hasLivingBackFoe &&
        !isAoe &&
        (def !== undefined ? def.rowTarget === 'back' : slotView?.rowTarget === 'back');
      resolved.push({
        skillId,
        skillName,
        keyHint,
        castable: gateInfo.castable,
        isAoe,
        ...(missesFrontPrimaryFoe ? { missesFrontPrimaryFoe: true } : {}),
      });
    }
    return resolved;
  }

  // Fallback when ContentPack is omitted: inspect projected SkillSlotView metadata (max 3 slots).
  if (unitSkills !== null && unitSkills.length > 0) {
    const maxSlots = Math.min(unitSkills.length, ACTIVE_SKILL_KEY_HINTS.length);
    for (let i = 0; i < maxSlots; i += 1) {
      const slot = unitSkills[i];
      if (slot == null || typeof slot.id !== 'string') {
        continue;
      }
      if (NON_STRIP_SHIELD_DESC_SKILL_IDS.has(slot.id)) {
        continue;
      }
      const desc = typeof slot.description === 'string' ? slot.description : '';
      const looksLikeStripShield =
        desc.includes('剥') &&
        desc.includes('盾') &&
        !desc.includes('不会剥') &&
        !desc.includes('不剥');
      if (!looksLikeStripShield) {
        continue;
      }
      const cdRem =
        typeof slot.cooldownRemaining === 'number' && Number.isFinite(slot.cooldownRemaining)
          ? Math.max(0, Math.floor(slot.cooldownRemaining))
          : 0;
      const blockedByCdOnly =
        slot.castable === false &&
        cdRem > 0 &&
        (slot.blockedReason === null ||
          slot.blockedReason === undefined ||
          slot.blockedReason.startsWith('冷却'));
      const castable =
        turnAdvance && blockedByCdOnly ? cdRem <= 1 : slot.castable !== false;
      const isAoe =
        !desc.includes('单体') &&
        (desc.includes('全阵') || desc.includes('全体') || desc.includes('各敌'));
      const missesFrontPrimaryFoe = hasLivingBackFoe && !isAoe && slot.rowTarget === 'back';
      const skillName =
        typeof slot.name === 'string' && slot.name.trim().length > 0 ? slot.name : slot.id;
      const keyHint =
        typeof slot.keyHint === 'string' && slot.keyHint.length > 0
          ? slot.keyHint
          : (ACTIVE_SKILL_KEY_HINTS[i] ?? 'J');
      resolved.push({
        skillId: slot.id,
        skillName,
        keyHint,
        castable,
        isAoe,
        ...(missesFrontPrimaryFoe ? { missesFrontPrimaryFoe: true } : {}),
      });
    }
  }

  return resolved;
}

function pickActiveCastableStripSkill(
  activeStripSkills: readonly ResolvedStripShieldSkill[],
  targetingOtherFoe: boolean,
  manualTargetOnBoss: boolean,
  canManualTabLock: boolean,
): ResolvedStripShieldSkill | undefined {
  return (
    (targetingOtherFoe
      ? activeStripSkills.find(
          (sk) => sk.castable && sk.isAoe && sk.missesFrontPrimaryFoe !== true,
        )
      : undefined) ??
    activeStripSkills.find(
      (sk) => sk.castable && (sk.missesFrontPrimaryFoe !== true || manualTargetOnBoss),
    ) ??
    (canManualTabLock
      ? activeStripSkills.find((sk) => sk.castable && sk.missesFrontPrimaryFoe === true)
      : undefined)
  );
}

function findStripShieldBenchAllyWithRisk(
  state: RunState,
  snapshot: UiViewModel,
  boss: CreatureInstance,
  turnAdvance: boolean,
  content?: ContentPack,
  preferAoe = false,
  manualTargetOnBoss = false,
  canManualTabLock = false,
  coachCache?: CoachReadCache,
): StripShieldBenchAllyRiskHint | null {
  if (state == null || typeof state !== 'object') {
    return null;
  }
  let rawMembers: unknown;
  let rawActiveIndex: unknown;
  try {
    rawMembers = state.party?.members;
    rawActiveIndex = state.party?.activeIndex;
  } catch {
    return null;
  }
  const maxMembersScan = safeArrayLenBounded(rawMembers);
  if (maxMembersScan === 0) {
    return null;
  }
  const members = rawMembers as readonly (CreatureInstance | null | undefined)[];
  const activeIndex =
    typeof rawActiveIndex === 'number' && Number.isInteger(rawActiveIndex) && rawActiveIndex >= 0
      ? rawActiveIndex
      : -1;
  let activeMemberForCache: CreatureInstance | undefined;
  if (coachCache === undefined && activeIndex >= 0 && activeIndex < maxMembersScan) {
    try {
      if (Object.prototype.hasOwnProperty.call(members, activeIndex)) {
        activeMemberForCache = members[activeIndex] ?? undefined;
      }
    } catch {
      activeMemberForCache = undefined;
    }
  }
  const effectiveCache = coachCache ?? createCoachReadCache(state.relics, activeMemberForCache);
  const skillById = buildSkillLookup(content);
  let firstUncounteredFallback: StripShieldBenchAllyRiskHint | null = null;
  let firstCounteredAoeFallback: StripShieldBenchAllyRiskHint | null = null;
  let firstCounteredFallback: StripShieldBenchAllyRiskHint | null = null;
  let firstUncounteredBackLockFallback: StripShieldBenchAllyRiskHint | null = null;
  let firstCounteredBackLockFallback: StripShieldBenchAllyRiskHint | null = null;

  for (let idx = 0; idx < maxMembersScan; idx += 1) {
    if (idx === activeIndex) {
      continue;
    }
    const member = readOwnArrayElement(members, idx) as CreatureInstance | null | undefined;
    if (member == null || typeof member !== 'object') {
      continue;
    }
    let rawHp: unknown;
    try {
      rawHp = member.hp;
    } catch {
      continue;
    }
    if (typeof rawHp !== 'number' || !Number.isFinite(rawHp) || rawHp <= 0) {
      continue;
    }
    const memberView = findPartyUnitView(snapshot, member, idx);
    if (turnAdvance && isPartyUnitSwitchLethal(snapshot, member, memberView)) {
      continue;
    }
    const benchStripSkills = resolveActiveStripShieldSkillsForUnit(
      member,
      memberView,
      state.battle,
      boss,
      skillById,
      turnAdvance,
      state.relics,
      content,
      state.relicSynergyMode,
      effectiveCache,
    );
    const directSkill =
      (preferAoe
        ? benchStripSkills.find(
            (sk) => sk.castable && sk.isAoe && sk.missesFrontPrimaryFoe !== true,
          )
        : undefined) ??
      benchStripSkills.find(
        (sk) => sk.castable && (sk.missesFrontPrimaryFoe !== true || manualTargetOnBoss),
      );
    const backLockSkill =
      directSkill === undefined && canManualTabLock && !manualTargetOnBoss
        ? benchStripSkills.find((sk) => sk.castable && sk.missesFrontPrimaryFoe === true)
        : undefined;
    const readySkill = directSkill ?? backLockSkill;
    if (readySkill === undefined) {
      continue;
    }

    const displayName = resolveUnitDisplayName(member, memberView, content);
    const memberEl = effectiveCache.getUnitElement(member);
    const counteredByEnemyElement =
      memberEl !== undefined
        ? findCounteringLivingEnemyElement(state.battle, memberEl, effectiveCache)
        : null;
    const needsBackLock = directSkill === undefined && backLockSkill !== undefined;
    const candidate: StripShieldBenchAllyRiskHint = {
      slotNumber: idx + 1,
      name: displayName,
      skillName: readySkill.skillName,
      isAoe: readySkill.isAoe,
      counteredByEnemyElement,
      ...(needsBackLock ? { missesFrontPrimaryFoe: true } : {}),
    };
    if (needsBackLock) {
      if (counteredByEnemyElement === null) {
        if (firstUncounteredBackLockFallback === null) {
          firstUncounteredBackLockFallback = candidate;
        }
      } else if (firstCounteredBackLockFallback === null) {
        firstCounteredBackLockFallback = candidate;
      }
      continue;
    }
    if (counteredByEnemyElement === null) {
      if (!preferAoe || candidate.isAoe) {
        return candidate;
      }
      if (firstUncounteredFallback === null) {
        firstUncounteredFallback = candidate;
      }
      continue;
    }
    if (preferAoe && candidate.isAoe && firstCounteredAoeFallback === null) {
      firstCounteredAoeFallback = candidate;
    }
    if (firstCounteredFallback === null) {
      firstCounteredFallback = candidate;
    }
  }

  return (
    firstUncounteredFallback ??
    firstCounteredAoeFallback ??
    firstCounteredFallback ??
    firstUncounteredBackLockFallback ??
    firstCounteredBackLockFallback
  );
}

function evaluateBossBondConditionDirectly(
  condition: PactConditionDef,
  boss: CreatureInstance | undefined,
  battle: BattleState,
  bossShieldBroken: boolean,
  enemies: readonly (CreatureInstance | null | undefined)[],
  knownBossHp?: number | null,
  knownBossUid?: string,
  knownLivingEnemyCount?: number,
): boolean {
  if (condition.kind === 'none') {
    return true;
  }
  if (boss == null) {
    return false;
  }
  switch (condition.kind) {
    case 'shield_broken':
      return bossShieldBroken;
    case 'min_weakness': {
      const required =
        condition.value !== undefined && Number.isFinite(condition.value)
          ? Math.max(1, Math.floor(condition.value))
          : 1;
      const current = readStatusStacks(boss, 'weakness');
      return current >= required;
    }
    case 'hp_below_pct': {
      const requiredPct =
        condition.value !== undefined && Number.isFinite(condition.value)
          ? Math.max(1, Math.min(99, Math.floor(condition.value)))
          : 50;
      let rawMaxHp: unknown;
      try {
        rawMaxHp = boss.maxHp;
      } catch {
        return false;
      }
      const safeMaxHp =
        typeof rawMaxHp === 'number' && Number.isFinite(rawMaxHp)
          ? Math.max(0, Math.floor(rawMaxHp))
          : 0;
      let rawHp: unknown = knownBossHp;
      if (rawHp === undefined) {
        try {
          rawHp = boss.hp;
        } catch {
          return false;
        }
      }
      const safeHp =
        typeof rawHp === 'number' && Number.isFinite(rawHp) ? Math.max(0, Math.floor(rawHp)) : 0;
      if (safeMaxHp <= 0) {
        return false;
      }
      return safeHp <= Number.MAX_SAFE_INTEGER / 100 && safeMaxHp <= Number.MAX_SAFE_INTEGER / 100
        ? safeHp * 100 < safeMaxHp * requiredPct
        : safeHp / safeMaxHp < requiredPct / 100;
    }
    case 'clear_adds': {
      if (knownLivingEnemyCount !== undefined) {
        return knownLivingEnemyCount <= 1;
      }
      const enemiesLen = readSafeArrayLen(enemies);
      if (enemiesLen === null) {
        return false;
      }
      const maxScan = Math.min(enemiesLen, MAX_COACH_ARRAY_SCAN);
      let livingCount = 0;
      for (let i = 0; i < maxScan; i += 1) {
        let hasOwn = false;
        try {
          hasOwn = Object.prototype.hasOwnProperty.call(enemies, i);
        } catch {
          continue;
        }
        if (!hasOwn) {
          continue;
        }
        try {
          const e = enemies[i];
          if (e != null && Number.isFinite(e.hp) && e.hp > 0) {
            livingCount += 1;
          }
        } catch {
          continue;
        }
      }
      return livingCount <= 1;
    }
    case 'advantage_hits': {
      const required =
        condition.value !== undefined && Number.isFinite(condition.value)
          ? Math.max(1, Math.floor(condition.value))
          : 1;
      const byUid = battle.enemyAdvantageHitsByUid;
      let uid = knownBossUid;
      if (uid === undefined) {
        try {
          const rawUid: unknown = boss.uid;
          uid = typeof rawUid === 'string' && rawUid.length > 0 ? rawUid : undefined;
        } catch {
          uid = undefined;
        }
      }
      if (
        uid !== undefined &&
        byUid !== undefined &&
        byUid !== null &&
        typeof byUid === 'object' &&
        !isSafeArray(byUid)
      ) {
        const raw = Object.prototype.hasOwnProperty.call(byUid, uid) ? byUid[uid] : 0;
        const safe =
          typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : 0;
        return safe >= required;
      }
      const fallbackHits =
        typeof battle.enemyAdvantageHits === 'number' && Number.isFinite(battle.enemyAdvantageHits)
          ? Math.max(0, Math.floor(battle.enemyAdvantageHits))
          : 0;
      return fallbackHits >= required;
    }
  }
}

function formatFallbackBossBondConditionLabel(condition: PactConditionDef): string | null {
  switch (condition.kind) {
    case 'none':
    case 'shield_broken':
      return null;
    case 'min_weakness':
      return `目标需叠满 ${condition.value ?? 1} 层虚弱`;
    case 'clear_adds':
      return '需先清除场上随从';
    case 'advantage_hits':
      return `需以五行克制命中 ${condition.value ?? 1} 次`;
    case 'hp_below_pct':
      return `需将目标生命压至 ${condition.value ?? 50}% 以下`;
  }
}

function formatNonShieldBossBondGuidance(
  condition: PactConditionDef,
  bondConditionLabel: string,
): string {
  if (bondConditionLabel.includes('终阶')) {
    return bondConditionLabel.startsWith('需先')
      ? bondConditionLabel.slice(1)
      : bondConditionLabel.startsWith('先')
        ? bondConditionLabel
        : `先将镇守压入终阶（${bondConditionLabel}）`;
  }
  if (condition.kind === 'min_weakness' || bondConditionLabel.includes('虚弱')) {
    return `先叠「虚弱」满足结契条件（${bondConditionLabel}）`;
  }
  if (condition.kind === 'clear_adds' || bondConditionLabel.includes('随从')) {
    return `先清除随从满足结契条件（${bondConditionLabel}）`;
  }
  if (condition.kind === 'advantage_hits' || bondConditionLabel.includes('克制')) {
    if (bondConditionLabel.includes('无法解锁')) {
      return `当前队伍无法满足其结契条件（${bondConditionLabel}），专注击破即可`;
    }
    return `先以五行克制命中满足结契条件（${bondConditionLabel}）`;
  }
  if (
    condition.kind === 'hp_below_pct' ||
    bondConditionLabel.includes('生命') ||
    bondConditionLabel.includes('气血')
  ) {
    return `先压低气血满足结契条件（${bondConditionLabel}）`;
  }
  return `先满足结契条件（${bondConditionLabel}）`;
}

/**
 * Pure read-only tactical coach for Guardian Boss battles (Floors 3 & 5):
 * - Priority 0: Empty-party safety (`null`) & forced-switch guidance when active ally is fainted.
 * - Priority 1: Boss shield still intact (`!bossShieldBroken && boss.shield > 0`) — recommends
 *   active ally's castable `strip_shield` skill (highlighting `[J]/[K]/[L]`), else living bench
 *   ally with castable `strip_shield` (`[1/2/3]`), else focused WuXing shield break. When the
 *   Boss's actual bond condition is NOT `shield_broken`, guides the Boss's real `bondConditionLabel`
 *   instead of falsely claiming shield-break unlocks pacting.
 * - Priority 2: Heavy `corrode` warning on living active ally (`corrode >= 3`, or `corrode >= 2`
 *   when `hp <= maxHp * 0.35`).
 * - Priority 3: Post-shield-break pact opening (`bossShieldBroken && bossAlive && bindingView`
 *   targeting boss with `conditionMet`), highlighting `[P]` once `chancePct >= 40`; otherwise
 *   guides the Boss's unmet non-shield `bondConditionLabel` when applicable.
 * - Priority 4: Boss re-condensed shield after prior break.
 * - Priority 5: Phase 2+ Boss shifted element and now counters the active front ally (no charge,
 *   no shield, and not overriding a >=40% ready-to-pact final-phase Boss) — recommends switching to
 *   a safe non-lethal bench ally that counters (or avoids being countered by) the shifted element.
 * - Priority 6: Lethal End-of-Turn warning (`activeViewGlobal.eotWarning.lethalRisk === true`)
 *   from 1-stack/low-HP `corrode`, heavy enemy `pending_echo`, or combined EoT — recommends an
 *   immediately castable active heal/shield skill (highlighting `[J]/[K]/[L]`), else a safe
 *   non-lethal bench swap (preferring uncountered), else a sole-survivor/no-safe-swap fallback.
 */
export function resolveBossBattleTacticalHint(
  state: RunState,
  snapshot: UiViewModel,
  content?: ContentPack,
  hasManualTargetSelection = false,
): OnboardingHintView | null {
  try {
    return resolveBossBattleTacticalHintImpl(state, snapshot, content, hasManualTargetSelection);
  } catch {
    return null;
  }
}

function resolveBossBattleTacticalHintImpl(
  state: RunState,
  snapshot: UiViewModel,
  content?: ContentPack,
  hasManualTargetSelection = false,
): OnboardingHintView | null {
  try {
    if (
      state == null ||
      state.phase !== 'battle' ||
      state.battle == null ||
      state.battle.isBoss !== true
    ) {
      return null;
    }
  } catch {
    return null;
  }

  let rawEnemies: unknown;
  try {
    rawEnemies = state.battle.enemies;
  } catch {
    return null;
  }
  const enemies: readonly (CreatureInstance | null | undefined)[] = isSafeArray(rawEnemies)
    ? (rawEnemies as readonly (CreatureInstance | null | undefined)[])
    : [];
  const enemiesLen = readSafeArrayLen(enemies);
  if (enemiesLen === null || enemiesLen === 0) {
    return null;
  }

  let rawBossState: unknown;
  try {
    rawBossState = state.battle.bossState;
  } catch {
    rawBossState = undefined;
  }
  const bossState =
    rawBossState !== null && typeof rawBossState === 'object' && !isSafeArray(rawBossState)
      ? (rawBossState as NonNullable<BattleState['bossState']>)
      : null;
  let rawBossUid: unknown;
  try {
    rawBossUid = bossState?.bossUid;
  } catch {
    rawBossUid = undefined;
  }
  const bossUid = typeof rawBossUid === 'string' ? rawBossUid : undefined;

  const maxEnemiesScan = Math.min(enemiesLen, MAX_COACH_ARRAY_SCAN);
  const livingEnemies: CreatureInstance[] = [];
  const livingEnemyUids: Array<string | null> = [];
  let firstEnemySlot0: CreatureInstance | undefined;
  let firstEnemySlot0Hp: number | null = null;
  let firstEnemySlot0Uid: string | undefined;
  let matchedBoss: CreatureInstance | undefined;
  let matchedBossHp: number | null = null;
  let matchedBossUid: string | undefined;
  for (let i = 0; i < maxEnemiesScan; i += 1) {
    let hasOwn = false;
    try {
      hasOwn = Object.prototype.hasOwnProperty.call(enemies, i);
    } catch {
      continue;
    }
    if (!hasOwn) {
      continue;
    }
    let enemy: CreatureInstance | null | undefined;
    try {
      enemy = enemies[i];
    } catch {
      continue;
    }
    if (enemy == null || typeof enemy !== 'object') {
      continue;
    }
    let enemyHp: number | null = null;
    try {
      const rawHp: unknown = enemy.hp;
      if (typeof rawHp === 'number' && Number.isFinite(rawHp)) {
        enemyHp = rawHp;
      }
    } catch {
      enemyHp = null;
    }
    let enemyUidStr: string | undefined;
    try {
      const rawUid: unknown = enemy.uid;
      if (typeof rawUid === 'string' && rawUid.length > 0) {
        enemyUidStr = rawUid;
      }
    } catch {
      enemyUidStr = undefined;
    }
    if (i === 0) {
      firstEnemySlot0 = enemy;
      firstEnemySlot0Hp = enemyHp;
      firstEnemySlot0Uid = enemyUidStr;
    }
    if (bossUid !== undefined && matchedBoss === undefined && enemyUidStr === bossUid) {
      matchedBoss = enemy;
      matchedBossHp = enemyHp;
      matchedBossUid = enemyUidStr;
    }
    if (enemyHp !== null && enemyHp > 0) {
      livingEnemies.push(enemy);
      livingEnemyUids.push(enemyUidStr ?? null);
    }
  }
  if (livingEnemies.length === 0) {
    return null;
  }

  let rawMembers: unknown;
  try {
    rawMembers = state.party?.members;
  } catch {
    return null;
  }
  const members: readonly (CreatureInstance | null | undefined)[] = isSafeArray(rawMembers)
    ? (rawMembers as readonly (CreatureInstance | null | undefined)[])
    : [];
  const membersLen = readSafeArrayLen(members);
  if (membersLen === null || membersLen === 0) {
    return null;
  }
  const maxMembersScan = Math.min(membersLen, MAX_COACH_ARRAY_SCAN);
  const activePartyIndex =
    typeof state.party?.activeIndex === 'number' &&
    Number.isInteger(state.party.activeIndex) &&
    state.party.activeIndex >= 0
      ? state.party.activeIndex
      : -1;
  let activeMember: CreatureInstance | null | undefined;
  if (activePartyIndex >= 0 && activePartyIndex < maxMembersScan) {
    try {
      if (Object.prototype.hasOwnProperty.call(members, activePartyIndex)) {
        activeMember = members[activePartyIndex];
      }
    } catch {
      activeMember = undefined;
    }
  }
  if (activeMember == null) {
    return null;
  }
  let activeMemberHp: number | null = null;
  try {
    const rawActiveMemberHp: unknown = activeMember.hp;
    if (typeof rawActiveMemberHp === 'number' && Number.isFinite(rawActiveMemberHp)) {
      activeMemberHp = rawActiveMemberHp;
    }
  } catch {
    activeMemberHp = null;
  }
  const activeFainted = activeMemberHp === null || activeMemberHp <= 0;
  let activeMemberUidSnap: string | null | undefined;
  const getActiveMemberUid = (): string | null => {
    if (activeMemberUidSnap === undefined) {
      try {
        const rawUid: unknown = activeMember.uid;
        activeMemberUidSnap = typeof rawUid === 'string' && rawUid.length > 0 ? rawUid : null;
      } catch {
        activeMemberUidSnap = null;
      }
    }
    return activeMemberUidSnap;
  };
  let activeMemberMaxHpSnap: number | null | undefined;
  let activeMemberMaxHpThrew = false;
  const getActiveMemberMaxHp = (): number | null => {
    if (activeMemberMaxHpSnap === undefined) {
      try {
        const rawMaxHp: unknown = activeMember.maxHp;
        activeMemberMaxHpSnap =
          typeof rawMaxHp === 'number' && Number.isFinite(rawMaxHp) && rawMaxHp > 0
            ? rawMaxHp
            : null;
      } catch {
        activeMemberMaxHpThrew = true;
        activeMemberMaxHpSnap = null;
      }
    }
    return activeMemberMaxHpSnap;
  };
  let activeMemberStatusEntriesSnap: ReadonlyArray<readonly [string, number]> | undefined;
  const getActiveMemberStatusEntries = (): ReadonlyArray<readonly [string, number]> => {
    if (activeMemberStatusEntriesSnap === undefined) {
      activeMemberStatusEntriesSnap = snapshotUnitStatusEntries(activeMember);
    }
    return activeMemberStatusEntriesSnap;
  };
  let memberHpCache: Array<number | null | undefined> | null = null;
  const getMemberHpSafe = (idx: number, member: CreatureInstance): number | null => {
    if (idx === activePartyIndex && member === activeMember) {
      return activeMemberHp;
    }
    if (memberHpCache !== null && memberHpCache[idx] !== undefined) {
      return memberHpCache[idx] ?? null;
    }
    let hp: number | null = null;
    try {
      const rawHp: unknown = member.hp;
      if (typeof rawHp === 'number' && Number.isFinite(rawHp)) {
        hp = rawHp;
      }
    } catch {
      hp = null;
    }
    if (memberHpCache === null) {
      memberHpCache = [];
    }
    memberHpCache[idx] = hp;
    return hp;
  };
  let memberUidCache: Array<string | null | undefined> | null = null;
  const getMemberUidSafe = (idx: number, member: CreatureInstance): string | null => {
    if (idx === activePartyIndex && member === activeMember) {
      return getActiveMemberUid();
    }
    if (memberUidCache !== null && memberUidCache[idx] !== undefined) {
      return memberUidCache[idx] ?? null;
    }
    let uid: string | null = null;
    try {
      const rawUid: unknown = member.uid;
      if (typeof rawUid === 'string' && rawUid.length > 0) {
        uid = rawUid;
      }
    } catch {
      uid = null;
    }
    if (memberUidCache === null) {
      memberUidCache = [];
    }
    memberUidCache[idx] = uid;
    return uid;
  };
  let safeRelicsForCache: RunState['relics'] | undefined;
  try {
    safeRelicsForCache = state.relics;
  } catch {
    safeRelicsForCache = undefined;
  }
  const coachCache = createCoachReadCache(safeRelicsForCache, activeMember);
  const getActiveMemberElement = (): ElementId | undefined =>
    coachCache.getUnitElement(activeMember);
  const getActiveMemberClan = (): CreatureInstance['clan'] | undefined =>
    coachCache.getUnitClan(activeMember);

  const boss: CreatureInstance | undefined = matchedBoss ?? firstEnemySlot0;
  const bossHp: number | null = matchedBoss !== undefined ? matchedBossHp : firstEnemySlot0Hp;
  const bossResolvedUid: string | undefined =
    matchedBoss !== undefined ? matchedBossUid : firstEnemySlot0Uid;
  const bossAlive = boss != null && bossHp !== null && bossHp > 0;
  const bossShieldBroken = isSafeArray(state.battle.brokenEnemyUids)
    ? bossResolvedUid !== undefined &&
      arrayIncludesStringBounded(state.battle.brokenEnemyUids, bossResolvedUid)
    : state.battle.enemyShieldBroken === true;
  let bossShield = 0;
  if (bossAlive && boss != null) {
    try {
      const rawBossShield: unknown = boss.shield;
      if (typeof rawBossShield === 'number' && Number.isFinite(rawBossShield) && rawBossShield > 0) {
        bossShield = Math.max(1, Math.round(rawBossShield));
      }
    } catch {
      bossShield = 0;
    }
  }

  let bossSpeciesId = '';
  if (boss != null) {
    try {
      const rawSpId: unknown = boss.speciesId;
      if (typeof rawSpId === 'string') {
        bossSpeciesId = rawSpId;
      }
    } catch {
      bossSpeciesId = '';
    }
  }
  const bossSpecies =
    bossSpeciesId.length > 0 ? buildSpeciesLookup(content)?.get(bossSpeciesId) : undefined;
  const rawStateBondCondition: PactConditionDef | null =
    bossResolvedUid !== undefined && state.battle.pactTargetUid === bossResolvedUid
      ? (state.battle.pactFactors?.bondCondition ?? null)
      : null;
  const bossBondCondition: PactConditionDef =
    bossSpecies?.bondCondition ?? rawStateBondCondition ?? { kind: 'shield_broken' as const };
  const bossPactRequiresShieldBreak = bossBondCondition.kind === 'shield_broken';

  let snapshotBattle: NonNullable<UiViewModel['battle']> | null = null;
  try {
    const rawSnapBattle: unknown = snapshot?.battle;
    if (isSafePlainObject(rawSnapBattle)) {
      snapshotBattle = rawSnapBattle as unknown as NonNullable<UiViewModel['battle']>;
    }
  } catch {
    snapshotBattle = null;
  }
  const readSnapshotBattleActiveSkills = (): readonly SkillSlotView[] => {
    if (snapshotBattle === null) {
      return [];
    }
    try {
      const rawSkills: unknown = snapshotBattle.activeSkills;
      return isSafeArray(rawSkills) ? (rawSkills as readonly SkillSlotView[]) : [];
    } catch {
      return [];
    }
  };
  let bindingView: NonNullable<UiViewModel['battle']>['binding'] | null = null;
  let targetingOtherFoeGlobal = false;
  if (snapshotBattle !== null) {
    try {
      const rawBinding: unknown = snapshotBattle.binding;
      if (isSafePlainObject(rawBinding)) {
        const candidate = rawBinding as unknown as NonNullable<
          NonNullable<UiViewModel['battle']>['binding']
        >;
        const targetInstanceId = candidate.targetInstanceId;
        bindingView = candidate;
        targetingOtherFoeGlobal =
          bossResolvedUid !== undefined && targetInstanceId !== bossResolvedUid;
      }
    } catch {
      bindingView = null;
      targetingOtherFoeGlobal = false;
    }
  }
  const skillByIdGlobal = buildSkillLookup(content);
  const activeViewGlobal = findPartyUnitView(
    snapshot,
    activeMember,
    activePartyIndex,
    getActiveMemberUid,
  );
  let bossCostSnapCache: Map<SkillDef, SkillCostSnapshot | undefined> | null = null;
  const getBossCostSnapshot = (def: SkillDef | undefined): SkillCostSnapshot | undefined => {
    if (def === undefined) {
      return undefined;
    }
    if (bossCostSnapCache === null) {
      bossCostSnapCache = new Map<SkillDef, SkillCostSnapshot | undefined>();
    } else if (bossCostSnapCache.has(def)) {
      return bossCostSnapCache.get(def);
    }
    const snap = readSkillCostSnapshot(def);
    bossCostSnapCache.set(def, snap);
    return snap;
  };
  const isBenchSkillReadyNextTurn = (
    def: SkillDef,
    benchMember: CreatureInstance,
    knownBenchUid?: string | null,
  ): boolean => {
    const cooldowns = state.battle?.skillCooldowns;
    if (
      cooldowns !== undefined &&
      cooldowns !== null &&
      typeof cooldowns === 'object' &&
      !isSafeArray(cooldowns)
    ) {
      let rawBenchUid: unknown = knownBenchUid;
      if (knownBenchUid === undefined) {
        try {
          rawBenchUid = benchMember.uid;
        } catch {
          rawBenchUid = null;
        }
      }
      const rawDefId: unknown = def.id;
      if (
        typeof rawBenchUid === 'string' &&
        rawBenchUid.length > 0 &&
        typeof rawDefId === 'string' &&
        rawDefId.length > 0
      ) {
        const cdKey = `${rawBenchUid}:${rawDefId}`;
        if (Object.prototype.hasOwnProperty.call(cooldowns, cdKey)) {
          const rawCd = cooldowns[cdKey];
          if (
            rawCd !== undefined &&
            rawCd !== null &&
            (typeof rawCd !== 'number' || !Number.isFinite(rawCd))
          ) {
            return false;
          }
          const cd = typeof rawCd === 'number' && rawCd > 0 ? Math.floor(rawCd) : 0;
          if (cd > 1) return false;
        }
      }
    }
    const cost = getBossCostSnapshot(def);
    if (cost === undefined || cost.type === 'none' || cost.type === 'cooldown') return true;
    const amount = cost.amount;
    if (amount <= 0) return true;
    if (cost.type === 'charge') {
      const rawBenchCharge: unknown = benchMember.charge;
      return (
        typeof rawBenchCharge === 'number' &&
        Number.isFinite(rawBenchCharge) &&
        rawBenchCharge >= amount
      );
    }
    if (cost.type === 'stacks') {
      const statusId = cost.statusId;
      if (statusId.length === 0 || cost.from === undefined) {
        const rawBenchCharge: unknown = benchMember.charge;
        return (
          typeof rawBenchCharge === 'number' &&
          Number.isFinite(rawBenchCharge) &&
          rawBenchCharge >= amount
        );
      }
      const holder = cost.from === 'self' ? benchMember : boss;
      const rawStacks = readStatusStacks(holder, statusId);
      const effStacks = statusId === 'corrode' ? Math.max(0, rawStacks - 1) : rawStacks;
      return effStacks >= amount;
    }
    if (cost.type === 'hp_pct') {
      const rawBenchMaxHp: unknown = benchMember.maxHp;
      const rawBenchHp: unknown = benchMember.hp;
      if (
        typeof rawBenchMaxHp !== 'number' ||
        !Number.isFinite(rawBenchMaxHp) ||
        rawBenchMaxHp <= 0 ||
        typeof rawBenchHp !== 'number' ||
        !Number.isFinite(rawBenchHp) ||
        rawBenchHp <= 0
      ) {
        return false;
      }
      const clampedBp = Math.min(10000, amount);
      const rawCost = Math.max(1, Math.floor((rawBenchMaxHp * clampedBp) / 10000));
      const rawDefEl: unknown = def.element;
      const deltaBp = computeSelfHpCostDeltaBpForCoach(
        benchMember,
        isValidElementId(rawDefEl) ? rawDefEl : coachCache.getUnitElement(benchMember),
        readSafeTriggeredOnceKeysOrFailed(state.battle),
        state.relics,
        content,
        readSafeRelicSynergyMode(state),
        coachCache.getUnitClan(benchMember),
        true,
        coachCache.getActiveRelicIds(),
      );
      if (deltaBp === null) {
        return false;
      }
      const hpCost =
        deltaBp === 0
          ? rawCost
          : Math.max(1, Math.floor((rawCost * (10000 + deltaBp) + 5000) / 10000));
      return Number.isFinite(hpCost) && rawBenchHp > hpCost;
    }
    return true;
  };
  // Mirrors `ExploreScene.hasAutoBackRowSnipeDivergence` (`[R105-Play-1]` + `[R110-5]`):
  // when `!hasManualTargetSelection`, the highlighted target is front-row, another living back-row
  // foe exists, and at least one of the acting unit's first 3 active slots (`[J]/[K]/[L]`) holds a
  // currently castable single-target `rowTarget === 'back'` skill, the 1st `[Tab]` press locks the
  // highlighted front foe in place instead of advancing.
  const readBackSnipeStatusStacks = (
    unit: CreatureInstance | null | undefined,
    statusId: string,
  ): number => {
    if (unit == null) {
      return 0;
    }
    if (statusId === 'weakness') {
      try {
        const w = unit.weakness;
        return typeof w === 'number' && Number.isFinite(w) && w > 0
          ? Math.min(5, Math.floor(w))
          : 0;
      } catch {
        return 0;
      }
    }
    let rawStatuses: unknown;
    let statusScanLen = 0;
    try {
      rawStatuses = unit.statuses;
      if (!isSafeArray(rawStatuses)) {
        return 0;
      }
      const len = rawStatuses.length;
      if (!Number.isInteger(len) || len <= 0) {
        return 0;
      }
      statusScanLen = len > 64 ? 64 : len;
    } catch {
      return 0;
    }
    const statusArr = rawStatuses as readonly unknown[];
    let total = 0;
    for (let i = 0; i < statusScanLen; i += 1) {
      try {
        if (!Object.prototype.hasOwnProperty.call(statusArr, i)) {
          continue;
        }
        const st = statusArr[i];
        if (
          st != null &&
          typeof st === 'object' &&
          (st as { id?: unknown }).id === statusId &&
          typeof (st as { stacks?: unknown }).stacks === 'number' &&
          Number.isFinite((st as { stacks: number }).stacks) &&
          (st as { stacks: number }).stacks > 0
        ) {
          total = Math.min(99, total + Math.floor((st as { stacks: number }).stacks));
        }
      } catch {
        continue;
      }
    }
    return total;
  };
  const isBackSnipeSkillCastableNowForUnit = (
    actorUnit: CreatureInstance,
    def: SkillDef,
    firstLivingBackEnemy: CreatureInstance,
    turnAdvanceOnSwitch: boolean,
    preSnapHp?: number | null,
    getPreSnapUid?: () => string | null,
    getPreSnapMaxHp?: () => number | null,
    getPreSnapCharge?: () => number | null,
    getPreSnapClan?: () => CreatureInstance['clan'] | undefined,
    getPreSnapElement?: () => ElementId | undefined,
    knownSkillId?: string,
  ): boolean => {
    if (def.trigger !== 'active') {
      return false;
    }
    const skillCooldowns = state.battle?.skillCooldowns;
    if (
      skillCooldowns != null &&
      typeof skillCooldowns === 'object' &&
      !isSafeArray(skillCooldowns)
    ) {
      const rawActorUid: unknown =
        getPreSnapUid !== undefined ? getPreSnapUid() : actorUnit.uid;
      if (typeof rawActorUid === 'string' && rawActorUid.length > 0) {
        const rawDefId: unknown = knownSkillId !== undefined ? knownSkillId : def.id;
        if (typeof rawDefId === 'string' && rawDefId.length > 0) {
          const cdKey = `${rawActorUid}:${rawDefId}`;
          if (Object.prototype.hasOwnProperty.call(skillCooldowns, cdKey)) {
            const rawCd = skillCooldowns[cdKey];
            if (
              rawCd !== undefined &&
              rawCd !== null &&
              (typeof rawCd !== 'number' ||
                !Number.isFinite(rawCd) ||
                Math.floor(rawCd) - (turnAdvanceOnSwitch ? 1 : 0) > 0)
            ) {
              return false;
            }
          }
        }
      }
    }
    const cost = getBossCostSnapshot(def);
    if (cost === undefined || cost.type === 'none' || cost.type === 'cooldown') {
      return true;
    }
    const costAmount = cost.amount;
    if (costAmount <= 0) {
      return true;
    }
    switch (cost.type) {
      case 'charge': {
        const rawCharge: unknown =
          getPreSnapCharge !== undefined ? getPreSnapCharge() : actorUnit.charge;
        return (
          typeof rawCharge === 'number' &&
          Number.isFinite(rawCharge) &&
          rawCharge >= costAmount
        );
      }
      case 'stacks': {
        const statusId = cost.statusId;
        if (statusId.length > 0 && cost.from !== undefined) {
          const holder = cost.from === 'self' ? actorUnit : firstLivingBackEnemy;
          const rawStacks = readBackSnipeStatusStacks(holder, statusId);
          const effectiveStacks =
            turnAdvanceOnSwitch &&
            (statusId === 'corrode' || statusId === 'vulnerable' || statusId === 'charge_lock')
              ? Math.max(0, rawStacks - 1)
              : rawStacks;
          return effectiveStacks >= costAmount;
        }
        const rawCharge: unknown =
          getPreSnapCharge !== undefined ? getPreSnapCharge() : actorUnit.charge;
        return (
          typeof rawCharge === 'number' &&
          Number.isFinite(rawCharge) &&
          rawCharge >= costAmount
        );
      }
      case 'hp_pct': {
        const rawMaxHp: unknown =
          getPreSnapMaxHp !== undefined ? getPreSnapMaxHp() : actorUnit.maxHp;
        const rawHp: unknown = preSnapHp !== undefined ? preSnapHp : actorUnit.hp;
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
        const clampedBp = Math.min(10000, costAmount);
        const rawCost = Math.max(1, Math.floor((rawMaxHp * clampedBp) / 10000));
        const rawDefEl: unknown = def.element;
        const resolvedEl = isValidElementId(rawDefEl)
          ? rawDefEl
          : getPreSnapElement !== undefined
            ? getPreSnapElement()
            : coachCache.getUnitElement(actorUnit);
        const resolvedClan =
          getPreSnapClan !== undefined ? getPreSnapClan() : coachCache.getUnitClan(actorUnit);
        const deltaBp = computeSelfHpCostDeltaBpForCoach(
          actorUnit,
          resolvedEl,
          readSafeTriggeredOnceKeysOrFailed(state.battle),
          state.relics,
          content,
          readSafeRelicSynergyMode(state),
          resolvedClan,
          true,
          coachCache.getActiveRelicIds(),
        );
        if (deltaBp === null) {
          return false;
        }
        const hpCost =
          deltaBp === 0
            ? rawCost
            : Math.max(1, Math.floor((rawCost * (10000 + deltaBp) + 5000) / 10000));
        return Number.isFinite(hpCost) && rawHp > hpCost;
      }
      default:
        return true;
    }
  };
  const hasAutoBackRowSnipeDivergenceForUnit = (
    currentEnemy: CreatureInstance | undefined,
    actorUnit: CreatureInstance | null | undefined,
    actorView: UnitView | undefined,
  ): boolean => {
    if (
      hasManualTargetSelection ||
      currentEnemy === undefined ||
      currentEnemy.row !== 'front' ||
      actorUnit == null
    ) {
      return false;
    }
    const rawActorHp: unknown = actorUnit === activeMember ? activeMemberHp : actorUnit.hp;
    const actorHp =
      typeof rawActorHp === 'number' && Number.isFinite(rawActorHp) ? rawActorHp : null;
    if (actorHp === null || actorHp <= 0) {
      return false;
    }
    const firstLivingBackEnemy = livingEnemies.find(
      (enemy) => enemy.uid !== currentEnemy.uid && enemy.row === 'back',
    );
    if (firstLivingBackEnemy === undefined) {
      return false;
    }
    const turnAdvanceOnSwitch = actorUnit !== activeMember && !activeFainted;
    let localActorUidSnap: string | null | undefined;
    const getActorUid =
      actorUnit === activeMember
        ? getActiveMemberUid
        : (): string | null => {
            if (localActorUidSnap === undefined) {
              const rawUid: unknown = actorUnit.uid;
              localActorUidSnap = typeof rawUid === 'string' && rawUid.length > 0 ? rawUid : null;
            }
            return localActorUidSnap;
          };
    if (skillByIdGlobal !== null) {
      const boundedSkillIds = coachCache.getUnitBoundedSkillIds(actorUnit);
      if (boundedSkillIds === null || boundedSkillIds.length === 0) {
        return false;
      }
      let localActorMaxHpSnap: number | null | undefined;
      const getActorMaxHp = (): number | null => {
        if (localActorMaxHpSnap === undefined) {
          const rawMaxHp: unknown = actorUnit.maxHp;
          localActorMaxHpSnap =
            typeof rawMaxHp === 'number' && Number.isFinite(rawMaxHp) && rawMaxHp > 0
              ? rawMaxHp
              : null;
        }
        return localActorMaxHpSnap;
      };
      let localActorChargeSnap: number | null | undefined;
      const getActorCharge = (): number | null => {
        if (localActorChargeSnap === undefined) {
          const rawCharge: unknown = actorUnit.charge;
          localActorChargeSnap =
            typeof rawCharge === 'number' && Number.isFinite(rawCharge) ? rawCharge : null;
        }
        return localActorChargeSnap;
      };
      const getActorClan =
        actorUnit === activeMember
          ? getActiveMemberClan
          : (): CreatureInstance['clan'] | undefined => coachCache.getUnitClan(actorUnit);
      const getActorElement =
        actorUnit === activeMember
          ? getActiveMemberElement
          : (): ElementId | undefined => coachCache.getUnitElement(actorUnit);
      let activeSlotIdx = 0;
      for (let i = 0; i < boundedSkillIds.length; i += 1) {
        const sid = boundedSkillIds[i]!;
        const def = skillByIdGlobal.get(sid);
        if (def !== undefined && def.trigger !== 'active') {
          continue;
        }
        if (activeSlotIdx >= 3) {
          break;
        }
        activeSlotIdx += 1;
        if (
          def !== undefined &&
          def.target === 'enemy_active' &&
          def.rowTarget === 'back' &&
          isBackSnipeSkillCastableNowForUnit(
            actorUnit,
            def,
            firstLivingBackEnemy,
            turnAdvanceOnSwitch,
            actorHp,
            getActorUid,
            getActorMaxHp,
            getActorCharge,
            getActorClan,
            getActorElement,
            sid,
          )
        ) {
          return true;
        }
      }
      return false;
    }
    const fallbackSlots =
      isSafeArray(actorView?.skills) && actorView.skills.length > 0
        ? actorView.skills
        : actorUnit === activeMember
          ? readSnapshotBattleActiveSkills()
          : [];
    const fallbackCooldowns = state.battle?.skillCooldowns;
    const fallbackActorUid =
      fallbackCooldowns != null &&
      typeof fallbackCooldowns === 'object' &&
      !isSafeArray(fallbackCooldowns)
        ? getActorUid()
        : null;
    const slotLimit = Math.min(3, fallbackSlots.length);
    for (let i = 0; i < slotLimit; i += 1) {
      const slot = fallbackSlots[i];
      if (slot == null || slot.rowTarget !== 'back') {
        continue;
      }
      if (fallbackActorUid !== null && fallbackCooldowns != null) {
        const rawSlotId: unknown = slot.id;
        if (typeof rawSlotId === 'string' && rawSlotId.length > 0) {
          const cdKey = `${fallbackActorUid}:${rawSlotId}`;
          if (Object.prototype.hasOwnProperty.call(fallbackCooldowns, cdKey)) {
            const rawCd = fallbackCooldowns[cdKey];
            if (
              rawCd !== undefined &&
              rawCd !== null &&
              (typeof rawCd !== 'number' ||
                !Number.isFinite(rawCd) ||
                Math.floor(rawCd) - (turnAdvanceOnSwitch ? 1 : 0) > 0)
            ) {
              continue;
            }
          }
        }
      }
      const cdRem =
        typeof slot.cooldownRemaining === 'number' && Number.isFinite(slot.cooldownRemaining)
          ? Math.max(0, Math.floor(slot.cooldownRemaining))
          : 0;
      const blockedByCdOnly =
        slot.castable === false &&
        cdRem > 0 &&
        (slot.blockedReason === null ||
          slot.blockedReason === undefined ||
          slot.blockedReason.startsWith('冷却'));
      const slotCastable =
        turnAdvanceOnSwitch && blockedByCdOnly ? cdRem <= 1 : slot.castable !== false;
      if (slotCastable) {
        return true;
      }
    }
    return false;
  };
  const computeTabPressesToTarget = (
    desiredUid: string | undefined,
    actorUnit: CreatureInstance | null | undefined = activeMember,
    actorView: UnitView | undefined = activeViewGlobal,
  ): number | null => {
    if (desiredUid === undefined || bindingView === null || livingEnemies.length <= 1) {
      return null;
    }
    const desiredPos = livingEnemies.findIndex((e) => e.uid === desiredUid);
    const currentPos = livingEnemies.findIndex((e) => e.uid === bindingView.targetInstanceId);
    if (desiredPos < 0 || currentPos < 0) {
      return null;
    }
    if (desiredPos === currentPos) {
      return 0;
    }
    const cyclicDelta = (desiredPos - currentPos + livingEnemies.length) % livingEnemies.length;
    const firstTabLocksCurrent = hasAutoBackRowSnipeDivergenceForUnit(
      livingEnemies[currentPos],
      actorUnit,
      actorView,
    );
    return cyclicDelta + (firstTabLocksCurrent ? 1 : 0);
  };
  const needsMultiTabToBossForUnit = (
    actorUnit: CreatureInstance | null | undefined,
    actorView: UnitView | undefined,
  ): boolean => {
    if (!targetingOtherFoeGlobal || boss == null || bossResolvedUid === undefined || bindingView === null) {
      return false;
    }
    const tabsToBoss = computeTabPressesToTarget(bossResolvedUid, actorUnit, actorView);
    if (tabsToBoss !== null && tabsToBoss > 0) {
      return tabsToBoss > 1;
    }
    let livingAddsCount = 0;
    for (let i = 0; i < livingEnemies.length; i += 1) {
      if (livingEnemyUids[i] !== bossResolvedUid) {
        livingAddsCount += 1;
      }
    }
    return livingAddsCount >= 2;
  };
  const needsMultiTabToBoss = needsMultiTabToBossForUnit(activeMember, activeViewGlobal);
  const leadBossTabClause = needsMultiTabToBoss
    ? '先点击镇守或连按 [Tab] 切回镇守'
    : '先按 [Tab] 切回镇守';
  const formatAfterSwitchBossTabClause = (benchIdx: number): string => {
    if (!targetingOtherFoeGlobal) {
      return '后按 [Tab] 锁定镇守';
    }
    const benchMember = benchIdx >= 0 ? members[benchIdx] : undefined;
    const benchView =
      benchMember != null ? findPartyUnitView(snapshot, benchMember, benchIdx) : undefined;
    return needsMultiTabToBossForUnit(benchMember, benchView)
      ? '后点击镇守或连按 [Tab] 切回镇守'
      : '后按 [Tab] 切回镇守';
  };
  const formatBenchStripRetargetClause = (
    benchStrip: StripShieldBenchAllyRiskHint,
    manualTargetOnBoss = false,
  ): string => {
    if (benchStrip.isAoe) {
      return '';
    }
    if (!targetingOtherFoeGlobal) {
      return benchStrip.missesFrontPrimaryFoe === true && !manualTargetOnBoss
        ? '后按 [Tab] 锁定镇守，'
        : '';
    }
    const benchIdx = benchStrip.slotNumber - 1;
    const benchMember = benchIdx >= 0 ? members[benchIdx] : undefined;
    const benchView =
      benchMember != null ? findPartyUnitView(snapshot, benchMember, benchIdx) : undefined;
    return needsMultiTabToBossForUnit(benchMember, benchView)
      ? '后点击镇守或连按 [Tab] 切回镇守，'
      : '后按 [Tab] 切回镇守，';
  };

  if (activeFainted) {
    let uncounteredLivingBenchIdx = -1;
    let firstLivingBenchIdx = -1;
    for (let idx = 0; idx < maxMembersScan; idx += 1) {
      if (idx === activePartyIndex) {
        continue;
      }
      let hasOwn = false;
      try {
        hasOwn = Object.prototype.hasOwnProperty.call(members, idx);
      } catch {
        continue;
      }
      if (!hasOwn) {
        continue;
      }
      let m: CreatureInstance | null | undefined;
      try {
        m = members[idx];
      } catch {
        continue;
      }
      if (m == null || typeof m !== 'object') {
        continue;
      }
      const mHp = getMemberHpSafe(idx, m);
      if (mHp === null || mHp <= 0) {
        continue;
      }
      if (firstLivingBenchIdx < 0) {
        firstLivingBenchIdx = idx;
      }
      if (uncounteredLivingBenchIdx < 0) {
        const memberEl = coachCache.getUnitElement(m);
        if (
          memberEl === undefined ||
          findCounteringLivingEnemyElement(state.battle, memberEl, coachCache) === null
        ) {
          uncounteredLivingBenchIdx = idx;
        }
      }
    }
    const livingBenchIdx =
      uncounteredLivingBenchIdx >= 0 ? uncounteredLivingBenchIdx : firstLivingBenchIdx;
    if (livingBenchIdx < 0) {
      return null;
    }
    if (bossAlive && !bossShieldBroken && bossShield > 0) {
      const stripBench = findStripShieldBenchAllyWithRisk(
        state,
        snapshot,
        boss,
        false,
        content,
        targetingOtherFoeGlobal,
        false,
        false,
        coachCache,
      );
      if (stripBench !== null) {
        const retargetClause = formatBenchStripRetargetClause(stripBench);
        const counterWarn =
          stripBench.counteredByEnemyElement !== null
            ? `（注意遭${ELEMENT_LABELS[stripBench.counteredByEnemyElement]}行克制，换入不耗回合但后续承伤较高）`
            : '';
        return {
          mode: 'battle_attack',
          stepTag: '镇守换阵',
          text: `当前主战已倒下：按 [${stripBench.slotNumber}] 切出「${stripBench.name}」${retargetClause}施放「${stripBench.skillName}」破盾接战${counterWarn}！`,
          highlightAction: null,
        };
      }
    }
    return {
      mode: 'battle_attack',
      stepTag: '镇守换阵',
      text: `当前主战已倒下：先按 [${livingBenchIdx + 1}] 切出存活夜兽接战！`,
      highlightAction: null,
    };
  }

  let snapshotFoes: readonly UnitView[] = [];
  if (snapshotBattle !== null) {
    try {
      const rawFoes: unknown = snapshotBattle.foes;
      if (isSafeArray(rawFoes)) {
        snapshotFoes = rawFoes as readonly UnitView[];
      }
    } catch {
      snapshotFoes = [];
    }
  }
  let exactBossViewGlobal: UnitView | undefined;
  let bossView: UnitView | undefined;
  if (boss != null) {
    const foesLen = readSafeArrayLen(snapshotFoes);
    if (foesLen !== null && foesLen > 0) {
      const maxFoesScan = Math.min(foesLen, MAX_COACH_ARRAY_SCAN);
      let firstFoeView: UnitView | undefined;
      for (let i = 0; i < maxFoesScan; i += 1) {
        let hasOwn = false;
        try {
          hasOwn = Object.prototype.hasOwnProperty.call(snapshotFoes, i);
        } catch {
          continue;
        }
        if (!hasOwn) {
          continue;
        }
        let fv: UnitView | null | undefined;
        try {
          fv = snapshotFoes[i];
        } catch {
          continue;
        }
        if (fv == null) {
          continue;
        }
        if (firstFoeView === undefined) {
          firstFoeView = fv;
        }
        try {
          if (bossResolvedUid !== undefined && fv.instanceId === bossResolvedUid) {
            exactBossViewGlobal = fv;
            bossView = fv;
            break;
          }
        } catch {
          continue;
        }
      }
      if (bossView === undefined) {
        bossView = firstFoeView;
      }
    }
  }
  const bossName = (() => {
    if (boss == null) {
      return '镇庭首领';
    }
    try {
      return resolveUnitDisplayName(boss, bossView, content, '镇庭首领');
    } catch {
      return '镇庭首领';
    }
  })();

  // Priority 0.5: Boss actively charging ultimate — interrupt takes highest tactical priority
  let rawBossCharge: unknown;
  try {
    rawBossCharge = bossState?.charge;
  } catch {
    rawBossCharge = undefined;
  }
  const bossCharge =
    rawBossCharge !== null && typeof rawBossCharge === 'object' && !isSafeArray(rawBossCharge)
      ? (rawBossCharge as NonNullable<NonNullable<BattleState['bossState']>['charge']>)
      : null;
  if (bossAlive && bossCharge != null) {
    const activeView = findPartyUnitView(snapshot, activeMember, activePartyIndex, getActiveMemberUid);
    const skillById = buildSkillLookup(content);
    const targetingOtherFoe =
      bossResolvedUid !== undefined &&
      bindingView !== null &&
      bindingView.targetInstanceId !== bossResolvedUid;
    const safeInterruptKinds = isSafeArray(bossCharge.interruptKinds)
      ? bossCharge.interruptKinds
      : [];
    const wantsShieldBreak = safeInterruptKinds.includes('shield_break');
    const wantsCounterElement = safeInterruptKinds.includes('counter_element');
    const wantsMinWeakness = safeInterruptKinds.includes('min_weakness');
    const wantsChargeLock = safeInterruptKinds.includes('charge_lock');
    const wantsClearAdds = safeInterruptKinds.includes('clear_adds');
    const chargeModeTag = bossCharge.pierceShield
      ? '穿盾绝技'
      : bossCharge.targetRow === 'back'
        ? '后排狙击绝技'
        : '绝技';
    const targetedLivingAddIdx =
      targetingOtherFoe && bindingView !== null
        ? livingEnemies.findIndex((_enemy, idx) => livingEnemyUids[idx] === bindingView.targetInstanceId)
        : -1;
    const livingAddIdx =
      targetedLivingAddIdx >= 0
        ? targetedLivingAddIdx
        : livingEnemies.findIndex(
            (_enemy, idx) => bossResolvedUid === undefined || livingEnemyUids[idx] !== bossResolvedUid,
          );
    let livingAddsCount = 0;
    for (let i = 0; i < livingEnemies.length; i += 1) {
      if (bossResolvedUid === undefined || livingEnemyUids[i] !== bossResolvedUid) {
        livingAddsCount += 1;
      }
    }
    const livingAdd: CreatureInstance | undefined =
      livingAddIdx >= 0 ? (livingEnemies[livingAddIdx] ?? undefined) : undefined;
    const livingAddUid = livingAddIdx >= 0 ? (livingEnemyUids[livingAddIdx] ?? null) : null;
    const livingAddView =
      livingAddUid !== null
        ? snapshotFoes.find((f) => f != null && f.instanceId === livingAddUid)
        : undefined;
    const addName =
      livingAdd != null
        ? resolveUnitDisplayName(livingAdd, livingAddView, content, '护卫')
        : '护卫';
    const targetingAdd =
      livingAddUid !== null &&
      bindingView !== null &&
      bindingView.targetInstanceId === livingAddUid;
    const getUnitStatusStacks = (unit: CreatureInstance, statusId: string): number =>
      readStatusStacks(unit, statusId);
    const hasLivingBackFoe = livingEnemies.some((enemy) => {
      try {
        return enemy.row === 'back';
      } catch {
        return false;
      }
    });
    const manualTargetOnBoss =
      hasManualTargetSelection &&
      bossResolvedUid !== undefined &&
      bindingView !== null &&
      bindingView.targetInstanceId === bossResolvedUid;
    const unitMeetsTargetStackCost = (
      target: CreatureInstance,
      def: SkillDef,
      costSnapshot?: SkillCostSnapshot,
    ): boolean => {
      const cost = costSnapshot !== undefined ? costSnapshot : getBossCostSnapshot(def);
      if (
        cost !== undefined &&
        cost.type === 'stacks' &&
        cost.from === 'target' &&
        cost.statusId.length > 0 &&
        cost.amount > 0 &&
        getUnitStatusStacks(target, cost.statusId) < cost.amount
      ) {
        return false;
      }
      return true;
    };
    const isSlotCastableForBoss = (
      slot: SkillSlotView | null | undefined,
      def: SkillDef | undefined,
    ): boolean => {
      if (slot == null) return false;
      if (slot.castable !== false) {
        return def === undefined || unitMeetsTargetStackCost(boss, def);
      }
      const bossSkillCost = getBossCostSnapshot(def);
      if (
        def === undefined ||
        def.trigger !== 'active' ||
        bossSkillCost === undefined ||
        bossSkillCost.type !== 'stacks' ||
        bossSkillCost.from !== 'target' ||
        typeof slot.blockedReason !== 'string' ||
        !slot.blockedReason.startsWith('需目标「') ||
        (typeof slot.cooldownRemaining === 'number' && slot.cooldownRemaining > 0)
      ) {
        return false;
      }
      const cdKey = `${activeMember.uid}:${def.id}`;
      const cooldowns = state.battle?.skillCooldowns;
      const rawCd =
        cooldowns !== undefined &&
        cooldowns !== null &&
        Object.prototype.hasOwnProperty.call(cooldowns, cdKey)
          ? cooldowns[cdKey]
          : 0;
      if (
        rawCd !== undefined &&
        rawCd !== null &&
        (typeof rawCd !== 'number' || !Number.isFinite(rawCd) || rawCd > 0)
      ) {
        return false;
      }
      const previewedOtherTarget =
        targetingOtherFoe ||
        (def.target !== 'enemy_all' &&
          def.rowTarget === 'back' &&
          boss.row === 'front' &&
          hasLivingBackFoe &&
          !manualTargetOnBoss);
      return previewedOtherTarget && unitMeetsTargetStackCost(boss, def, bossSkillCost);
    };
    const skillCanPressBoss = (
      def: SkillDef,
      caster: CreatureInstance,
      requireShieldDamage: boolean,
      requireDirectHit: boolean,
      allowManualBackRowLock = false,
    ): boolean => {
      if (
        def.trigger !== 'active' ||
        def.target === 'self' ||
        def.target === 'ally_all' ||
        def.effect === 'heal' ||
        def.effect === 'shield'
      ) {
        return false;
      }
      if (
        def.target !== 'enemy_all' &&
        def.rowTarget === 'back' &&
        boss.row === 'front' &&
        hasLivingBackFoe &&
        !manualTargetOnBoss &&
        !allowManualBackRowLock
      ) {
        return false;
      }
      if (!unitMeetsTargetStackCost(boss, def)) {
        return false;
      }
      if (isSafeArray(def.effects) && def.effects.length > 0) {
        for (const ef of def.effects) {
          if (ef.kind === 'strip_shield' && !requireDirectHit) return true;
          if (ef.kind === 'damage' && ef.power > 0) {
            if (!requireShieldDamage || ef.pierceShield !== true) return true;
          }
          if (
            ef.kind === 'detonate_status' &&
            (ef.bonusEffect === undefined ||
              ef.bonusEffect === 'damage' ||
              ef.bonusEffect === 'weakness') &&
            ef.powerPerStack > 0
          ) {
            const stackSource = ef.from === 'self' ? caster : boss;
            if (getUnitStatusStacks(stackSource, ef.statusId) > 0) return true;
          }
        }
        return false;
      }
      return def.effect === 'damage' && def.power > 0;
    };
    const safeBossElement = coachCache.getUnitElement(boss);
    const counterElemLabel = getWuXingCounterLabelForDefender(safeBossElement);
    const pierceWarn = bossCharge.pierceShield ? '（无视护盾，叠盾无效）' : '';
    const bossWeakness = readStatusStacks(boss, 'weakness');
    const requiredWeakness =
      bossCharge.interruptMinWeakness !== undefined &&
      Number.isFinite(bossCharge.interruptMinWeakness)
        ? Math.max(1, Math.min(5, Math.floor(bossCharge.interruptMinWeakness)))
        : 2;
    const altInterruptParts: string[] = [];
    if (wantsShieldBreak && bossShield > 0) altInterruptParts.push('破盾');
    if (wantsCounterElement) altInterruptParts.push(`${counterElemLabel}克`);
    if (wantsMinWeakness) {
      altInterruptParts.push(bossWeakness >= requiredWeakness ? '再施弱' : '施弱');
    }
    if (wantsChargeLock) altInterruptParts.push('封能');
    const hasAltInterrupt = altInterruptParts.length > 0;
    const altInterruptSummary = altInterruptParts.join('/');
    const rawActiveSkillSlots =
      isSafeArray(activeView?.skills) && activeView.skills.length > 0
        ? activeView.skills
        : readSnapshotBattleActiveSkills();
    const activeSkillSlots = rawActiveSkillSlots.slice(0, ACTIVE_SKILL_KEY_HINTS.length);
    const isStaleBackRowLiveInterrupt = (slot: SkillSlotView): boolean => {
      if (!hasLivingBackFoe || boss.row !== 'front') {
        return false;
      }
      const def = skillById?.get(slot.id);
      if (def?.target === 'enemy_all') {
        return false;
      }
      const rowTarget = def?.rowTarget ?? slot.rowTarget;
      if (rowTarget !== 'back') {
        return false;
      }
      const reason = typeof slot.interruptReason === 'string' ? slot.interruptReason.trim() : '';
      const isClearAddsReason =
        reason.includes('清卫') ||
        (reason.length === 0 && safeInterruptKinds.length === 1 && wantsClearAdds);
      if (manualTargetOnBoss) {
        // Manually locked on front boss: single-target rowTarget='back' hits boss, not back add.
        return isClearAddsReason;
      }
      // Unlocked against front boss with living back foe: single-target rowTarget='back' auto-snipes
      // the back add (only clear_adds is reachable without [Tab], never boss-targeted interrupts).
      return !isClearAddsReason;
    };
    let liveInterruptEntry:
      | {
          readonly slot: SkillSlotView;
          readonly keyHint: (typeof ACTIVE_SKILL_KEY_HINTS)[number];
        }
      | undefined;
    for (let idx = 0; idx < activeSkillSlots.length; idx += 1) {
      const slot = activeSkillSlots[idx];
      if (
        slot != null &&
        slot.castable !== false &&
        slot.interruptsBossCharge === true &&
        typeof slot.name === 'string' &&
        slot.name.trim().length > 0 &&
        !isStaleBackRowLiveInterrupt(slot)
      ) {
        liveInterruptEntry = {
          slot,
          keyHint: resolveNormalizedSkillKeyHint(slot.keyHint, idx),
        };
        break;
      }
    }
    const liveInterruptSlot = liveInterruptEntry?.slot;
    const buildLiveInterruptHint = (entry: {
      readonly slot: SkillSlotView;
      readonly keyHint: (typeof ACTIVE_SKILL_KEY_HINTS)[number];
    }): OnboardingHintView => {
      const slotKeyHint = entry.keyHint;
      const slotName = entry.slot.name.trim();
      const reason = sanitizeLiveInterruptReason(entry.slot.interruptReason);
      const liveShieldClause =
        wantsShieldBreak && bossShield > 0 && !bossCharge.pierceShield
          ? `（余盾 ${bossShield}）`
          : '';
      const liveHeadline = bossCharge.pierceShield
        ? `${chargeModeTag}${pierceWarn}`
        : `${chargeModeTag}${liveShieldClause}`;
      const text =
        reason.length > 0
          ? `「${bossName}」正蓄力${liveHeadline}！按 [${slotKeyHint}] 施放「${slotName}」（${reason}）直接打断触发反噬！`
          : `「${bossName}」正蓄力${liveHeadline}！按 [${slotKeyHint}] 施放「${slotName}」直接打断蓄力触发反噬！`;
      return {
        mode: 'battle_attack',
        stepTag: '蓄力打断',
        text,
        highlightAction: keyHintToHighlightAction(slotKeyHint),
      };
    };
    if (wantsCounterElement) {
      const activeSlots = isSafeArray(activeView?.skills)
        ? activeView.skills.slice(0, ACTIVE_SKILL_KEY_HINTS.length)
        : [];
      const activeElementCountersBoss = (): boolean => {
        const el = getActiveMemberElement();
        return (
          safeBossElement !== undefined &&
          el !== undefined &&
          getWuXingAdvantageTarget(el) === safeBossElement
        );
      };
      const isCounterSlot = (
        slot: (typeof activeSlots)[number],
        allowElementFallback: boolean,
        allowManualBackRowLock = false,
      ): boolean => {
        if (slot == null) return false;
        const def = skillById?.get(slot.id);
        if (!isSlotCastableForBoss(slot, def)) return false;
        if (def !== undefined) {
          try {
            if (!skillCanPressBoss(def, activeMember, false, true, allowManualBackRowLock)) {
              return false;
            }
            const rawDefEl: unknown = def.element;
            const effEl = isValidElementId(rawDefEl) ? rawDefEl : getActiveMemberElement();
            return (
              safeBossElement !== undefined &&
              effEl !== undefined &&
              getWuXingAdvantageTarget(effEl) === safeBossElement
            );
          } catch {
            return false;
          }
        }
        const needsManualBackLockNoDef =
          slot.rowTarget === 'back' &&
          boss.row === 'front' &&
          hasLivingBackFoe &&
          !manualTargetOnBoss;
        if (needsManualBackLockNoDef && !allowManualBackRowLock) {
          return false;
        }
        if (needsManualBackLockNoDef) {
          // `slot.impactPreview` was projected against the auto-sniped back add, not the front boss.
          const effSummary = slot.impactPreview?.effectSummary ?? '';
          const targetSummary = slot.impactPreview?.targetSummary ?? '';
          if (
            effSummary.includes('零伤') ||
            effSummary.includes('无伤害') ||
            targetSummary.startsWith('作用于 自身') ||
            targetSummary.startsWith('作用于 我方')
          ) {
            return false;
          }
          return allowElementFallback && activeElementCountersBoss();
        }
        if (!targetingOtherFoe && slot.impactPreview !== undefined) {
          if (slot.impactPreview.matchupTone === 'advantage') {
            return true;
          }
          if (!allowElementFallback) {
            return false;
          }
          return (
            slot.impactPreview.matchupTag === '克制/被克' &&
            activeElementCountersBoss()
          );
        }
        return allowElementFallback && activeElementCountersBoss();
      };
      const counterSlot =
        (targetingOtherFoe
          ? activeSlots.find((slot) => {
              if (slot == null) return false;
              const d = skillById?.get(slot.id);
              let isEnemyAll = false;
              try {
                isEnemyAll = d?.target === 'enemy_all';
              } catch {
                isEnemyAll = false;
              }
              return isEnemyAll && isCounterSlot(slot, false, false);
            })
          : undefined) ??
        activeSlots.find((slot) => isCounterSlot(slot, false, false)) ??
        activeSlots.find((slot) => isCounterSlot(slot, true, false)) ??
        (bindingView !== null
          ? (activeSlots.find((slot) => isCounterSlot(slot, false, true)) ??
            activeSlots.find((slot) => isCounterSlot(slot, true, true)))
          : undefined);
      if (counterSlot !== undefined) {
        const def = skillById?.get(counterSlot.id);
        let isAoe = false;
        let defRowTarget: unknown = undefined;
        try {
          isAoe = def?.target === 'enemy_all';
          defRowTarget = def?.rowTarget;
        } catch {
          isAoe = false;
          defRowTarget = undefined;
        }
        const needsManualBossLock =
          !isAoe &&
          (defRowTarget ?? counterSlot.rowTarget) === 'back' &&
          boss.row === 'front' &&
          hasLivingBackFoe &&
          !manualTargetOnBoss;
        const shieldClause = bossShield > 0 && !bossCharge.pierceShield ? `（余盾 ${bossShield}）` : '';
        const chargeHeadline = bossCharge.pierceShield ? `${chargeModeTag}${pierceWarn}` : `${chargeModeTag}${shieldClause}`;
        const actionPhrase = `以${counterElemLabel}行克制技「${counterSlot.name}」优先打断触发反噬与虚弱`;
        if (targetingOtherFoe && !isAoe) {
          if (liveInterruptSlot === undefined) {
            return {
              mode: 'battle_attack',
              stepTag: '蓄力打断',
              text: `「${bossName}」正蓄力${chargeHeadline}！${leadBossTabClause}，再按 [${counterSlot.keyHint}] ${actionPhrase}！`,
              highlightAction: null,
            };
          }
        } else if (needsManualBossLock) {
          if (liveInterruptSlot === undefined) {
            return {
              mode: 'battle_attack',
              stepTag: '蓄力打断',
              text: `「${bossName}」正蓄力${chargeHeadline}！先按 [Tab] 锁定镇守，再按 [${counterSlot.keyHint}] ${actionPhrase}！`,
              highlightAction: null,
            };
          }
        } else {
          return {
            mode: 'battle_attack',
            stepTag: '蓄力打断',
            text: `「${bossName}」正蓄力${chargeHeadline}！按 [${counterSlot.keyHint}] ${actionPhrase}！`,
            highlightAction: keyHintToHighlightAction(counterSlot.keyHint),
          };
        }
      }
    }

    if (wantsShieldBreak && bossShield > 0) {
      const activeStripSkills = resolveActiveStripShieldSkillsForUnit(
        activeMember,
        activeView,
        state.battle,
        boss,
        skillById,
        false,
        state.relics,
        content,
        readSafeRelicSynergyMode(state),
        coachCache,
      );
      const activeCastableStrip = pickActiveCastableStripSkill(
        activeStripSkills,
        targetingOtherFoe,
        manualTargetOnBoss,
        bindingView !== null,
      );
      if (activeCastableStrip !== undefined) {
        const stripHeadline = bossCharge.pierceShield
          ? `穿盾绝技（无视护盾，余盾 ${bossShield}）`
          : `绝技（余盾 ${bossShield}）`;
        const needsManualBossLock =
          !activeCastableStrip.isAoe &&
          activeCastableStrip.missesFrontPrimaryFoe === true &&
          !manualTargetOnBoss;
        const stripSlot = activeSkillSlots.find(
          (slot) =>
            slot != null &&
            (slot.id === activeCastableStrip.skillId || slot.keyHint === activeCastableStrip.keyHint),
        );
        const stripReason =
          typeof stripSlot?.interruptReason === 'string' ? stripSlot.interruptReason.trim() : '';
        const stripBreaksShield =
          stripSlot?.interruptsBossCharge === true &&
          (stripReason.includes('破盾') ||
            (stripReason.length === 0 && safeInterruptKinds.length === 1 && wantsShieldBreak));
        if (targetingOtherFoe && !activeCastableStrip.isAoe) {
          if (liveInterruptSlot === undefined) {
            return {
              mode: 'battle_attack',
              stepTag: '蓄力打断',
              text: `「${bossName}」正蓄力${stripHeadline}！${leadBossTabClause}，再按 [${activeCastableStrip.keyHint}] 施放「${activeCastableStrip.skillName}」优先破盾打断触发反噬与虚弱！`,
              highlightAction: null,
            };
          }
        } else if (needsManualBossLock) {
          if (liveInterruptSlot === undefined) {
            return {
              mode: 'battle_attack',
              stepTag: '蓄力打断',
              text: `「${bossName}」正蓄力${stripHeadline}！先按 [Tab] 锁定镇守，再按 [${activeCastableStrip.keyHint}] 施放「${activeCastableStrip.skillName}」优先破盾打断触发反噬与虚弱！`,
              highlightAction: null,
            };
          }
        } else if (liveInterruptSlot === undefined || stripBreaksShield) {
          return {
            mode: 'battle_attack',
            stepTag: '蓄力打断',
            text: `「${bossName}」正蓄力${stripHeadline}！按 [${activeCastableStrip.keyHint}] 施放「${activeCastableStrip.skillName}」优先破盾打断触发反噬与虚弱！`,
            highlightAction: keyHintToHighlightAction(activeCastableStrip.keyHint),
          };
        }
      }

      const activeSlots = isSafeArray(activeView?.skills)
        ? activeView.skills.slice(0, ACTIVE_SKILL_KEY_HINTS.length)
        : [];
      const activeElementCountersBossShield = (): boolean => {
        const el = getActiveMemberElement();
        return (
          safeBossElement !== undefined &&
          el !== undefined &&
          getWuXingAdvantageTarget(el) === safeBossElement
        );
      };
      const isCounterShieldSlot = (
        slot: (typeof activeSlots)[number],
        allowElementFallback: boolean,
        allowManualBackRowLock = false,
      ): boolean => {
        if (slot == null) return false;
        const def = skillById?.get(slot.id);
        if (!isSlotCastableForBoss(slot, def)) return false;
        if (def !== undefined) {
          try {
            if (!skillCanPressBoss(def, activeMember, true, false, allowManualBackRowLock)) {
              return false;
            }
            const rawDefEl: unknown = def.element;
            const effEl = isValidElementId(rawDefEl) ? rawDefEl : getActiveMemberElement();
            return (
              safeBossElement !== undefined &&
              effEl !== undefined &&
              getWuXingAdvantageTarget(effEl) === safeBossElement
            );
          } catch {
            return false;
          }
        }
        const needsManualBackLockNoDef =
          slot.rowTarget === 'back' &&
          boss.row === 'front' &&
          hasLivingBackFoe &&
          !manualTargetOnBoss;
        if (needsManualBackLockNoDef && !allowManualBackRowLock) {
          return false;
        }
        if (needsManualBackLockNoDef) {
          // `slot.impactPreview` was projected against the auto-sniped back add, not the front boss.
          // When the back add has 0 shield, `effectSummary` omits `'穿盾'`, so also inspect `slot.description`.
          const effSummary = slot.impactPreview?.effectSummary ?? '';
          const targetSummary = slot.impactPreview?.targetSummary ?? '';
          const desc = typeof slot.description === 'string' ? slot.description : '';
          if (
            effSummary.includes('零伤') ||
            effSummary.includes('无伤害') ||
            targetSummary.startsWith('作用于 自身') ||
            targetSummary.startsWith('作用于 我方') ||
            effSummary.includes('穿盾') ||
            (desc.includes('穿盾') && !desc.includes('先扣盾'))
          ) {
            return false;
          }
          return allowElementFallback && activeElementCountersBossShield();
        }
        if (!targetingOtherFoe && slot.impactPreview !== undefined) {
          if (slot.impactPreview.matchupTone === 'advantage') {
            return true;
          }
          if (!allowElementFallback) {
            return false;
          }
          return (
            slot.impactPreview.matchupTag === '克制/被克' &&
            activeElementCountersBossShield()
          );
        }
        return allowElementFallback && activeElementCountersBossShield();
      };
      const counterShieldSlot =
        (targetingOtherFoe
          ? activeSlots.find(
              (slot) =>
                slot != null &&
                skillById?.get(slot.id)?.target === 'enemy_all' &&
                isCounterShieldSlot(slot, false, false),
            )
          : undefined) ??
        activeSlots.find((slot) => isCounterShieldSlot(slot, false, false)) ??
        activeSlots.find((slot) => isCounterShieldSlot(slot, true, false)) ??
        (bindingView !== null
          ? (activeSlots.find((slot) => isCounterShieldSlot(slot, false, true)) ??
            activeSlots.find((slot) => isCounterShieldSlot(slot, true, true)))
          : undefined);
      if (counterShieldSlot !== undefined) {
        const def = skillById?.get(counterShieldSlot.id);
        const isAoe = def?.target === 'enemy_all';
        const needsManualBossLock =
          !isAoe &&
          (def?.rowTarget ?? counterShieldSlot.rowTarget) === 'back' &&
          boss.row === 'front' &&
          hasLivingBackFoe &&
          !manualTargetOnBoss;
        const shieldClause = bossShield > 0 && !bossCharge.pierceShield ? `（余盾 ${bossShield}）` : '';
        const chargeHeadline = bossCharge.pierceShield ? `${chargeModeTag}${pierceWarn}` : `${chargeModeTag}${shieldClause}`;
        const actionPhrase = `施放克制技「${counterShieldSlot.name}」优先压盾破壁`;
        const counterShieldReason =
          typeof counterShieldSlot.interruptReason === 'string'
            ? counterShieldSlot.interruptReason.trim()
            : '';
        const counterShieldBreaksShield =
          counterShieldSlot.interruptsBossCharge === true &&
          (counterShieldReason.includes('破盾') ||
            (counterShieldReason.length === 0 &&
              safeInterruptKinds.length === 1 &&
              wantsShieldBreak));
        if (targetingOtherFoe && !isAoe) {
          if (liveInterruptSlot === undefined) {
            return {
              mode: 'battle_attack',
              stepTag: '蓄力打断',
              text: `「${bossName}」正蓄力${chargeHeadline}！${leadBossTabClause}，再按 [${counterShieldSlot.keyHint}] ${actionPhrase}！`,
              highlightAction: null,
            };
          }
        } else if (needsManualBossLock) {
          if (liveInterruptSlot === undefined) {
            return {
              mode: 'battle_attack',
              stepTag: '蓄力打断',
              text: `「${bossName}」正蓄力${chargeHeadline}！先按 [Tab] 锁定镇守，再按 [${counterShieldSlot.keyHint}] ${actionPhrase}！`,
              highlightAction: null,
            };
          }
        } else if (liveInterruptSlot === undefined || counterShieldBreaksShield) {
          return {
            mode: 'battle_attack',
            stepTag: '蓄力打断',
            text: `「${bossName}」正蓄力${chargeHeadline}！按 [${counterShieldSlot.keyHint}] ${actionPhrase}！`,
            highlightAction: keyHintToHighlightAction(counterShieldSlot.keyHint),
          };
        }
      }
    }

    let deferredControlHint: OnboardingHintView | null = null;
    if (wantsChargeLock || wantsMinWeakness) {
      const activeSlots = isSafeArray(activeView?.skills)
        ? activeView.skills.slice(0, ACTIVE_SKILL_KEY_HINTS.length)
        : [];
      const inspectControlSkill = (
        def: SkillDef,
      ): {
        readonly interrupts: boolean;
        readonly hitsAllEnemies: boolean;
        readonly needsManualBossLock: boolean;
      } => {
        if (def.trigger !== 'active' || !unitMeetsTargetStackCost(boss, def)) {
          return { interrupts: false, hitsAllEnemies: false, needsManualBossLock: false };
        }
        const backAutoSnipesAway =
          def.target !== 'enemy_all' &&
          def.rowTarget === 'back' &&
          boss.row === 'front' &&
          hasLivingBackFoe &&
          !manualTargetOnBoss;
        const canManuallyLockBack = backAutoSnipesAway && bindingView !== null;
        if (def.effects !== undefined && def.effects.length > 0) {
          let hasLockDirect = false;
          let hasLockViaTab = false;
          let lockAoe = def.target === 'enemy_all';
          let weakGainDirect = 0;
          let weakGainViaTab = 0;
          let weakAoe = def.target === 'enemy_all';
          for (const ef of def.effects) {
            if (ef.kind === 'apply_status' && ef.stacks > 0) {
              const targetsEnemyAll = ef.target === 'enemy_all';
              const targetsEnemySingle =
                ef.target !== 'self' && ef.target !== 'ally_all' && !targetsEnemyAll;
              if (!targetsEnemyAll && !targetsEnemySingle) continue;
              if (targetsEnemyAll || !backAutoSnipesAway) {
                if (ef.statusId === 'charge_lock') {
                  hasLockDirect = true;
                  if (targetsEnemyAll) lockAoe = true;
                } else if (ef.statusId === 'weakness') {
                  weakGainDirect += ef.stacks;
                  if (targetsEnemyAll) weakAoe = true;
                }
              } else if (canManuallyLockBack) {
                if (ef.statusId === 'charge_lock') {
                  hasLockViaTab = true;
                } else if (ef.statusId === 'weakness') {
                  weakGainViaTab += ef.stacks;
                }
              }
            } else if (ef.kind === 'detonate_status' && ef.bonusEffect === 'weakness') {
              if (!backAutoSnipesAway || canManuallyLockBack) {
                const stackSource = ef.from === 'self' ? activeMember : boss;
                const avail = getUnitStatusStacks(stackSource, ef.statusId);
                if (avail > 0) {
                  // Mirror effects.ts:868,939: detonate bonus weakness adds clampInt(stacks, 1, 3).
                  const gain = Math.max(1, Math.min(3, avail));
                  if (!backAutoSnipesAway) {
                    weakGainDirect += gain;
                    if (def.target === 'enemy_all') weakAoe = true;
                  } else {
                    weakGainViaTab += gain;
                  }
                }
              }
            }
          }
          if (wantsChargeLock && hasLockDirect) {
            return { interrupts: true, hitsAllEnemies: lockAoe, needsManualBossLock: false };
          }
          if (wantsMinWeakness && weakGainDirect > 0 && bossWeakness + weakGainDirect >= requiredWeakness) {
            return { interrupts: true, hitsAllEnemies: weakAoe, needsManualBossLock: false };
          }
          if (wantsChargeLock && hasLockViaTab) {
            return { interrupts: true, hitsAllEnemies: false, needsManualBossLock: true };
          }
          if (
            wantsMinWeakness &&
            weakGainDirect + weakGainViaTab > 0 &&
            bossWeakness + weakGainDirect + weakGainViaTab >= requiredWeakness
          ) {
            return { interrupts: true, hitsAllEnemies: false, needsManualBossLock: true };
          }
          return { interrupts: false, hitsAllEnemies: false, needsManualBossLock: false };
        }
        if (backAutoSnipesAway && !canManuallyLockBack) {
          return { interrupts: false, hitsAllEnemies: false, needsManualBossLock: false };
        }
        const legacyWeak =
          def.effect === 'apply_weakness'
            ? Math.max(1, def.weaknessStacks ?? 1)
            : (def.weaknessStacks ?? 0);
        if (wantsMinWeakness && legacyWeak > 0 && bossWeakness + legacyWeak >= requiredWeakness) {
          return {
            interrupts: true,
            hitsAllEnemies: def.target === 'enemy_all',
            needsManualBossLock: backAutoSnipesAway,
          };
        }
        return { interrupts: false, hitsAllEnemies: false, needsManualBossLock: false };
      };
      let directControl: {
        readonly slot: (typeof activeSlots)[number];
        readonly hitsAllEnemies: boolean;
      } | null = null;
      let tabControl: {
        readonly slot: (typeof activeSlots)[number];
        readonly hitsAllEnemies: boolean;
        readonly needsManualBossLock: boolean;
      } | null = null;
      for (const slot of activeSlots) {
        if (slot == null) continue;
        const def = skillById?.get(slot.id);
        if (def === undefined || !isSlotCastableForBoss(slot, def)) continue;
        const check = inspectControlSkill(def);
        if (!check.interrupts) continue;
        const requiresTab = check.needsManualBossLock || (targetingOtherFoe && !check.hitsAllEnemies);
        if (!requiresTab) {
          directControl = { slot, hitsAllEnemies: check.hitsAllEnemies };
          break;
        }
        if (tabControl === null) {
          tabControl = {
            slot,
            hitsAllEnemies: check.hitsAllEnemies,
            needsManualBossLock: check.needsManualBossLock,
          };
        }
      }
      const matchedControl =
        directControl !== null
          ? { ...directControl, needsManualBossLock: false }
          : tabControl;
      if (matchedControl !== null) {
        const {
          slot: controlSlot,
          hitsAllEnemies: isAoe,
          needsManualBossLock,
        } = matchedControl;
        const controlNeedsTab =
          (targetingOtherFoe && !isAoe) || (needsManualBossLock && !isAoe);
        if (!controlNeedsTab || liveInterruptSlot === undefined) {
          const controlHint: OnboardingHintView =
            targetingOtherFoe && !isAoe
              ? {
                  mode: 'battle_attack',
                  stepTag: '蓄力打断',
                  text: `「${bossName}」正蓄力${chargeModeTag}${pierceWarn}！${leadBossTabClause}，再按 [${controlSlot.keyHint}] 施放「${controlSlot.name}」施加压制打断触发反噬！`,
                  highlightAction: null,
                }
              : needsManualBossLock && !isAoe
                ? {
                    mode: 'battle_attack',
                    stepTag: '蓄力打断',
                    text: `「${bossName}」正蓄力${chargeModeTag}${pierceWarn}！先按 [Tab] 锁定镇守，再按 [${controlSlot.keyHint}] 施放「${controlSlot.name}」施加压制打断触发反噬！`,
                    highlightAction: null,
                  }
                : {
                    mode: 'battle_attack',
                    stepTag: '蓄力打断',
                    text: `「${bossName}」正蓄力${chargeModeTag}${pierceWarn}！按 [${controlSlot.keyHint}] 施放「${controlSlot.name}」施加压制打断触发反噬！`,
                    highlightAction: keyHintToHighlightAction(controlSlot.keyHint),
                  };
          if (!wantsClearAdds || !targetingAdd || livingAddsCount !== 1) {
            return controlHint;
          }
          deferredControlHint = controlHint;
        }
      }
    }

    if (wantsClearAdds && livingAdd !== undefined) {
      const activeSlots = isSafeArray(activeView?.skills)
        ? activeView.skills.slice(0, ACTIVE_SKILL_KEY_HINTS.length)
        : [];
      const manualTargetOnAdd = hasManualTargetSelection && targetingAdd;
      const skillCanHitAdd = (
        def: SkillDef | undefined,
      ): boolean => {
        if (def === undefined) {
          return true;
        }
        if (
          def.trigger !== 'active' ||
          def.target === 'self' ||
          def.target === 'ally_all' ||
          def.effect === 'heal' ||
          def.effect === 'shield'
        ) {
          return false;
        }
        if (def.target !== 'enemy_all' && !unitMeetsTargetStackCost(livingAdd, def)) {
          return false;
        }
        if (def.effects !== undefined && def.effects.length > 0) {
          for (const ef of def.effects) {
            if (ef.kind === 'damage' && ef.power > 0) return true;
            if (
              ef.kind === 'detonate_status' &&
              (ef.bonusEffect === undefined ||
                ef.bonusEffect === 'damage' ||
                ef.bonusEffect === 'weakness') &&
              ef.powerPerStack > 0
            ) {
              const stackSource = ef.from === 'self' ? activeMember : livingAdd;
              if (getUnitStatusStacks(stackSource, ef.statusId) > 0) return true;
            }
            if (ef.kind === 'strip_shield' && livingAdd.shield > 0) return true;
          }
          return false;
        }
        return def.effect === 'damage' && def.power > 0;
      };
      const firstLivingBackAdd = enemies.find(
        (enemy) =>
          enemy != null &&
          Number.isFinite(enemy.hp) &&
          enemy.hp > 0 &&
          enemy.row === 'back',
      );
      const isSlotCastableForAdd = (
        slot: SkillSlotView | null | undefined,
        def: SkillDef | undefined,
      ): boolean => {
        if (slot == null) return false;
        if (slot.castable !== false) {
          return (
            def === undefined ||
            def.target === 'enemy_all' ||
            unitMeetsTargetStackCost(livingAdd, def)
          );
        }
        const addSkillCost = getBossCostSnapshot(def);
        if (
          def === undefined ||
          def.trigger !== 'active' ||
          def.target === 'enemy_all' ||
          addSkillCost === undefined ||
          addSkillCost.type !== 'stacks' ||
          addSkillCost.from !== 'target' ||
          typeof slot.blockedReason !== 'string' ||
          !slot.blockedReason.startsWith('需目标「') ||
          (typeof slot.cooldownRemaining === 'number' && slot.cooldownRemaining > 0)
        ) {
          return false;
        }
        const cdKey = `${activeMember.uid}:${def.id}`;
        const cooldowns = state.battle?.skillCooldowns;
        const rawCd =
          cooldowns !== undefined &&
          cooldowns !== null &&
          Object.prototype.hasOwnProperty.call(cooldowns, cdKey)
            ? cooldowns[cdKey]
            : 0;
        if (
          rawCd !== undefined &&
          rawCd !== null &&
          (typeof rawCd !== 'number' || !Number.isFinite(rawCd) || rawCd > 0)
        ) {
          return false;
        }
        const autoHitsBackAdd =
          !hasManualTargetSelection &&
          def.rowTarget === 'back' &&
          livingAdd.row === 'back' &&
          firstLivingBackAdd?.uid === livingAdd.uid;
        if (!autoHitsBackAdd && bindingView === null) {
          return false;
        }
        const previewedOtherTarget =
          !targetingAdd ||
          (def.rowTarget === 'back' && hasLivingBackFoe && !manualTargetOnAdd);
        return previewedOtherTarget && unitMeetsTargetStackCost(livingAdd, def, addSkillCost);
      };
      let directAddSlot: (typeof activeSlots)[number] | undefined;
      let readySingleAddSlot: (typeof activeSlots)[number] | undefined;
      let tabSingleAddSlot: (typeof activeSlots)[number] | undefined;
      for (const slot of activeSlots) {
        if (slot == null) continue;
        const def = skillById?.get(slot.id);
        if (!isSlotCastableForAdd(slot, def)) continue;
        if (!skillCanHitAdd(def)) continue;
        const isAoe = def?.target === 'enemy_all';
        const rowTarget = def?.rowTarget ?? slot.rowTarget;
        const autoHitsAdd =
          isAoe ||
          (!hasManualTargetSelection &&
            rowTarget === 'back' &&
            livingAdd.row === 'back' &&
            firstLivingBackAdd?.uid === livingAdd.uid);
        const frontNeedsManualAddLock =
          !isAoe &&
          rowTarget === 'front' &&
          livingAdd.row === 'back' &&
          boss.row === 'front' &&
          !manualTargetOnAdd;
        const backNeedsManualAddLock =
          !isAoe &&
          rowTarget === 'back' &&
          hasLivingBackFoe &&
          !manualTargetOnAdd &&
          firstLivingBackAdd?.uid !== livingAdd.uid;
        // Skip 70%-penalized front-row single-target chipping when 2+ back adds live and
        // an alternative interrupt route exists (so bench interrupts / OR fallbacks win).
        if (frontNeedsManualAddLock && livingAddsCount >= 2 && hasAltInterrupt) {
          continue;
        }
        const slotNeedsTab =
          !autoHitsAdd && (!targetingAdd || frontNeedsManualAddLock || backNeedsManualAddLock);
        if (autoHitsAdd) {
          if (directAddSlot === undefined) directAddSlot = slot;
        } else if (!slotNeedsTab) {
          if (readySingleAddSlot === undefined) readySingleAddSlot = slot;
        } else if (tabSingleAddSlot === undefined) {
          tabSingleAddSlot = slot;
        }
      }
      const chosenSlot = targetingAdd
        ? (readySingleAddSlot ?? directAddSlot ?? tabSingleAddSlot)
        : (directAddSlot ?? readySingleAddSlot ?? tabSingleAddSlot);
      if (chosenSlot !== undefined) {
        const chosenDef = skillById?.get(chosenSlot.id);
        const chosenIsAoe = chosenDef?.target === 'enemy_all';
        const chosenRowTarget = chosenDef?.rowTarget ?? chosenSlot.rowTarget;
        const autoHitsAdd =
          chosenIsAoe ||
          (!hasManualTargetSelection &&
            chosenRowTarget === 'back' &&
            livingAdd.row === 'back' &&
            firstLivingBackAdd?.uid === livingAdd.uid);
        const chosenFrontNeedsManualAddLock =
          !chosenIsAoe &&
          chosenRowTarget === 'front' &&
          livingAdd.row === 'back' &&
          boss.row === 'front' &&
          !manualTargetOnAdd;
        const chosenBackNeedsManualAddLock =
          !chosenIsAoe &&
          chosenRowTarget === 'back' &&
          hasLivingBackFoe &&
          !manualTargetOnAdd &&
          firstLivingBackAdd?.uid !== livingAdd.uid;
        const chosenNeedsTab =
          !autoHitsAdd &&
          (!targetingAdd || chosenFrontNeedsManualAddLock || chosenBackNeedsManualAddLock);
        const multiAddPrefix =
          livingAddsCount >= 2
            ? hasAltInterrupt
              ? `走清卫线需清完剩余 ${livingAddsCount} 名护卫（亦可${altInterruptSummary}直断），`
              : `需先清完剩余 ${livingAddsCount} 名护卫才可打断，`
            : '';
        const clearActionClause =
          livingAddsCount >= 2
            ? chosenIsAoe
              ? hasAltInterrupt
                ? '群攻压低护卫以清场打断！'
                : `群攻压低剩余 ${livingAddsCount} 名护卫以触发清场打断！`
              : chosenNeedsTab
                ? '先行击破！'
                : hasAltInterrupt
                  ? `先行击破护卫「${addName}」！`
                  : `先行击破护卫「${addName}」（清完剩余 ${livingAddsCount} 名护卫后打断蓄力）！`
            : `清除护卫「${addName}」打断蓄力！`;
        const chosenReason =
          typeof chosenSlot.interruptReason === 'string' ? chosenSlot.interruptReason.trim() : '';
        const chosenClearsAdds =
          chosenReason.includes('清卫') ||
          (chosenReason.length === 0 && safeInterruptKinds.length === 1 && wantsClearAdds);
        const allowClearAddsReturn =
          liveInterruptSlot === undefined ||
          (livingAddsCount === 1 &&
            !chosenNeedsTab &&
            chosenSlot.interruptsBossCharge === true &&
            chosenClearsAdds);
        if (allowClearAddsReturn) {
          if (chosenNeedsTab) {
            const tabsToAdd = computeTabPressesToTarget(livingAdd.uid);
            const lockCurrentFrontAddInOneTab =
              chosenBackNeedsManualAddLock &&
              targetingAdd &&
              hasAutoBackRowSnipeDivergenceForUnit(livingAdd, activeMember, activeViewGlobal);
            const needsMultiTabToAdd = lockCurrentFrontAddInOneTab
              ? false
              : (chosenFrontNeedsManualAddLock || chosenBackNeedsManualAddLock) && targetingAdd
                ? true
                : tabsToAdd !== null
                  ? tabsToAdd > 1
                  : livingAddsCount >= 2;
            const addTabClause = lockCurrentFrontAddInOneTab
              ? `先按 [Tab] 锁定护卫「${addName}」`
              : needsMultiTabToAdd
                ? `先点击或连按 [Tab] 切至护卫「${addName}」`
                : `先按 [Tab] 切至护卫「${addName}」`;
            return {
              mode: 'battle_attack',
              stepTag: '蓄力打断',
              text: `「${bossName}」正蓄力${chargeModeTag}！${multiAddPrefix}${addTabClause}，再按 [${chosenSlot.keyHint}] 施放「${chosenSlot.name}」${clearActionClause}`,
              highlightAction: null,
            };
          }
          return {
            mode: 'battle_attack',
            stepTag: '蓄力打断',
            text: `「${bossName}」正蓄力${chargeModeTag}！${multiAddPrefix}按 [${chosenSlot.keyHint}] 施放「${chosenSlot.name}」${clearActionClause}`,
            highlightAction: keyHintToHighlightAction(chosenSlot.keyHint),
          };
        }
      }
    }

    if (deferredControlHint !== null) {
      return deferredControlHint;
    }

    if (liveInterruptEntry !== undefined) {
      return buildLiveInterruptHint(liveInterruptEntry);
    }

    if (bossCharge.remainingTurns >= 2) {
      if (wantsCounterElement) {
        let directBenchCounter: { readonly idx: number; readonly skillName: string } | null = null;
        let tabBenchCounter: { readonly idx: number; readonly skillName: string } | null = null;
        for (let idx = 0; idx < members.length; idx += 1) {
          const member = members[idx];
          if (idx === activePartyIndex || member == null || !Number.isFinite(member.hp) || member.hp <= 0) {
            continue;
          }
          const unitView = findPartyUnitView(snapshot, member, idx);
          if (isPartyUnitSwitchLethal(snapshot, member, unitView)) continue;
          const skillIds = coachCache.getUnitEffectiveSkillIds(member);
          let activeCount = 0;
          let memberTabSkillName: string | null = null;
          for (let sIdx = 0; sIdx < skillIds.length; sIdx += 1) {
            const sid = skillIds[sIdx]!;
            const def = skillById?.get(sid);
            if (def !== undefined && def.trigger !== 'active') {
              continue;
            }
            if (activeCount >= ACTIVE_SKILL_KEY_HINTS.length) {
              break;
            }
            activeCount += 1;
            if (def === undefined || !isBenchSkillReadyNextTurn(def, member)) {
              continue;
            }
            const rawDefEl: unknown = def.element;
            const effEl = isValidElementId(rawDefEl)
              ? rawDefEl
              : coachCache.getUnitElement(member);
            if (
              safeBossElement === undefined ||
              effEl === undefined ||
              getWuXingAdvantageTarget(effEl) !== safeBossElement
            ) {
              continue;
            }
            const isDirectBossHit =
              skillCanPressBoss(def, member, false, true, false) &&
              (!targetingOtherFoe || def.target === 'enemy_all');
            if (isDirectBossHit) {
              directBenchCounter = { idx, skillName: def.name };
              break;
            }
            if (
              bindingView !== null &&
              memberTabSkillName === null &&
              skillCanPressBoss(def, member, false, true, true)
            ) {
              memberTabSkillName = def.name;
            }
          }
          if (directBenchCounter !== null) {
            break;
          }
          if (tabBenchCounter === null && memberTabSkillName !== null) {
            tabBenchCounter = { idx, skillName: memberTabSkillName };
          }
        }
        const chosenBenchCounter = directBenchCounter ?? tabBenchCounter;
        if (chosenBenchCounter !== null) {
          const benchCounterIdx = chosenBenchCounter.idx;
          const benchCounter = members[benchCounterIdx]!;
          const benchName = resolveUnitDisplayName(
            benchCounter,
            findPartyUnitView(snapshot, benchCounter, benchCounterIdx),
            content,
          );
          const needsTabOnSwitch = directBenchCounter === null;
          const benchCounterTabClause = formatAfterSwitchBossTabClause(benchCounterIdx);
          return {
            mode: 'battle_attack',
            stepTag: '蓄力打断',
            text: needsTabOnSwitch
              ? `「${bossName}」正蓄力${chargeModeTag}${pierceWarn}！可按 [${benchCounterIdx + 1}] 切出「${benchName}」${benchCounterTabClause}，下回合施放「${chosenBenchCounter.skillName}」以${counterElemLabel}行克制打断！`
              : targetingOtherFoe
                ? `「${bossName}」正蓄力${chargeModeTag}${pierceWarn}！可按 [${benchCounterIdx + 1}] 切出「${benchName}」下回合施放「${chosenBenchCounter.skillName}」以${counterElemLabel}行克制技打断触发反噬与虚弱！`
                : `「${bossName}」正蓄力${chargeModeTag}${pierceWarn}！可按 [${benchCounterIdx + 1}] 切出「${benchName}」下回合以${counterElemLabel}行克制技打断触发反噬与虚弱！`,
            highlightAction: null,
          };
        }
      }
      if (wantsShieldBreak && bossShield > 0) {
        const benchStrip = findStripShieldBenchAllyWithRisk(
          state,
          snapshot,
          boss,
          true,
          content,
          targetingOtherFoe,
          manualTargetOnBoss,
          bindingView !== null,
          coachCache,
        );
        if (benchStrip !== null) {
          const benchStripHeadline = bossCharge.pierceShield
            ? `穿盾绝技（无视护盾，余盾 ${bossShield}）`
            : `绝技（余盾 ${bossShield}）`;
          const retargetClause = formatBenchStripRetargetClause(benchStrip, manualTargetOnBoss);
          return {
            mode: 'battle_attack',
            stepTag: '蓄力打断',
            text:
              retargetClause.length > 0
                ? `「${bossName}」正蓄力${benchStripHeadline}！可按 [${benchStrip.slotNumber}] 切出「${benchStrip.name}」${retargetClause}下回合施放「${benchStrip.skillName}」优先破盾打断！`
                : `「${bossName}」正蓄力${benchStripHeadline}！可按 [${benchStrip.slotNumber}] 切出「${benchStrip.name}」下回合施放「${benchStrip.skillName}」优先破盾打断触发反噬与虚弱！`,
            highlightAction: null,
          };
        }
      }
      if (wantsChargeLock || wantsMinWeakness) {
        let directBenchControl: {
          readonly slotNumber: number;
          readonly name: string;
          readonly skillName: string;
          readonly kindLabel: string;
        } | null = null;
        let tabBenchControl: {
          readonly slotNumber: number;
          readonly name: string;
          readonly skillName: string;
          readonly kindLabel: string;
        } | null = null;
        for (let idx = 0; idx < members.length && directBenchControl === null; idx += 1) {
          const member = members[idx];
          if (idx === activePartyIndex || member == null || !Number.isFinite(member.hp) || member.hp <= 0) {
            continue;
          }
          const memberUid = getMemberUidSafe(idx, member);
          const memberView = findPartyUnitView(snapshot, member, idx, () => memberUid);
          if (isPartyUnitSwitchLethal(snapshot, member, memberView, memberUid)) continue;
          const skillIds = coachCache.getUnitEffectiveSkillIds(member);
          let activeCount = 0;
          for (let sIdx = 0; sIdx < skillIds.length; sIdx += 1) {
            const sid = skillIds[sIdx]!;
            const def = skillById?.get(sid);
            if (def !== undefined && def.trigger !== 'active') {
              continue;
            }
            if (activeCount >= ACTIVE_SKILL_KEY_HINTS.length) break;
            activeCount += 1;
            if (def === undefined) {
              continue;
            }
            if (!isBenchSkillReadyNextTurn(def, member, memberUid)) {
              continue;
            }
            const backAutoSnipesAway =
              def.target !== 'enemy_all' &&
              def.rowTarget === 'back' &&
              boss.row === 'front' &&
              hasLivingBackFoe &&
              !manualTargetOnBoss;
            const canManuallyLockBack = backAutoSnipesAway && bindingView !== null;
            const singleTargetNeedsTab = targetingOtherFoe || backAutoSnipesAway;
            const canSingleTargetViaTab = targetingOtherFoe || canManuallyLockBack;
            let hasLockDirect = false;
            let hasLockViaTab = false;
            let weakGainDirect = 0;
            let weakGainViaTab = 0;
            if (def.effects !== undefined && def.effects.length > 0) {
              for (const ef of def.effects) {
                if (ef.kind === 'apply_status' && ef.stacks > 0) {
                  const targetsEnemyAll = ef.target === 'enemy_all';
                  const targetsEnemySingle =
                    ef.target !== 'self' && ef.target !== 'ally_all' && !targetsEnemyAll;
                  if (!targetsEnemyAll && !targetsEnemySingle) continue;
                  if (targetsEnemyAll || !singleTargetNeedsTab) {
                    if (ef.statusId === 'charge_lock') hasLockDirect = true;
                    else if (ef.statusId === 'weakness') weakGainDirect += ef.stacks;
                  } else if (canSingleTargetViaTab) {
                    if (ef.statusId === 'charge_lock') hasLockViaTab = true;
                    else if (ef.statusId === 'weakness') weakGainViaTab += ef.stacks;
                  }
                } else if (ef.kind === 'detonate_status' && ef.bonusEffect === 'weakness') {
                  const detonateHitsAll = def.target === 'enemy_all';
                  if (detonateHitsAll || !singleTargetNeedsTab || canSingleTargetViaTab) {
                    const stackSource = ef.from === 'self' ? member : boss;
                    const rawAvail = getUnitStatusStacks(stackSource, ef.statusId);
                    const avail = ef.statusId === 'corrode' ? Math.max(0, rawAvail - 1) : rawAvail;
                    if (avail > 0) {
                      const gain = Math.max(1, Math.min(3, avail));
                      if (detonateHitsAll || !singleTargetNeedsTab) weakGainDirect += gain;
                      else weakGainViaTab += gain;
                    }
                  }
                }
              }
            } else {
              const legacyHitsAll = def.target === 'enemy_all';
              if (legacyHitsAll || !singleTargetNeedsTab || canSingleTargetViaTab) {
                const legacyWeak =
                  def.effect === 'apply_weakness'
                    ? Math.max(1, def.weaknessStacks ?? 1)
                    : (def.weaknessStacks ?? 0);
                if (legacyHitsAll || !singleTargetNeedsTab) weakGainDirect = legacyWeak;
                else weakGainViaTab = legacyWeak;
              }
            }
            if (wantsChargeLock && hasLockDirect) {
              directBenchControl = {
                slotNumber: idx + 1,
                name: resolveUnitDisplayName(member, memberView, content),
                skillName: def.name,
                kindLabel: '施加封能',
              };
              break;
            }
            if (wantsMinWeakness && weakGainDirect > 0 && bossWeakness + weakGainDirect >= requiredWeakness) {
              directBenchControl = {
                slotNumber: idx + 1,
                name: resolveUnitDisplayName(member, memberView, content),
                skillName: def.name,
                kindLabel: bossWeakness >= requiredWeakness ? '再施虚弱' : '叠满虚弱',
              };
              break;
            }
            if (tabBenchControl === null) {
              if (wantsChargeLock && hasLockViaTab) {
                tabBenchControl = {
                  slotNumber: idx + 1,
                  name: resolveUnitDisplayName(member, memberView, content),
                  skillName: def.name,
                  kindLabel: '施加封能',
                };
              } else if (
                wantsMinWeakness &&
                weakGainDirect + weakGainViaTab > 0 &&
                bossWeakness + weakGainDirect + weakGainViaTab >= requiredWeakness
              ) {
                tabBenchControl = {
                  slotNumber: idx + 1,
                  name: resolveUnitDisplayName(member, memberView, content),
                  skillName: def.name,
                  kindLabel: bossWeakness >= requiredWeakness ? '再施虚弱' : '叠满虚弱',
                };
              }
            }
          }
        }
        const benchControlMatch = directBenchControl ?? tabBenchControl;
        if (benchControlMatch !== null) {
          const needsTabOnSwitch = directBenchControl === null;
          const benchControlTabClause = formatAfterSwitchBossTabClause(benchControlMatch.slotNumber - 1);
          return {
            mode: 'battle_attack',
            stepTag: '蓄力打断',
            text: needsTabOnSwitch
              ? `「${bossName}」正蓄力${chargeModeTag}${pierceWarn}！可按 [${benchControlMatch.slotNumber}] 切出「${benchControlMatch.name}」${benchControlTabClause}，下回合施放「${benchControlMatch.skillName}」${benchControlMatch.kindLabel}打断！`
              : `「${bossName}」正蓄力${chargeModeTag}${pierceWarn}！可按 [${benchControlMatch.slotNumber}] 切出「${benchControlMatch.name}」下回合施放「${benchControlMatch.skillName}」${benchControlMatch.kindLabel}打断触发反噬与虚弱！`,
            highlightAction: null,
          };
        }
      }
    }

    if (bossCharge.targetRow === 'back' && !(wantsShieldBreak && bossShield > 0)) {
      const snipeBenchIdx = members.findIndex(
        (m, idx) =>
          idx !== activePartyIndex &&
          m != null &&
          Number.isFinite(m.hp) &&
          m.hp > 0,
      );
      if (snipeBenchIdx >= 0) {
        const snipeAlly = members[snipeBenchIdx]!;
        const snipeAllyView = findPartyUnitView(snapshot, snipeAlly, snipeBenchIdx);
        const snipeAllyName = resolveUnitDisplayName(snipeAlly, snipeAllyView, content);
        const snipeAllyEl = coachCache.getUnitElement(snipeAlly);
        const weakToCharge =
          snipeAllyEl !== undefined && getWuXingAdvantageTarget(bossCharge.element) === snipeAllyEl;
        const snipeBenchLethal = isPartyUnitSwitchLethal(snapshot, snipeAlly, snipeAllyView);
        const snipeMethods: string[] = [];
        if (wantsClearAdds && livingAdd != null) {
          snipeMethods.push(
            livingAddsCount >= 2 ? `清完 ${livingAddsCount} 名护卫` : `清除护卫「${addName}」`,
          );
        }
        if (wantsCounterElement) snipeMethods.push(`${counterElemLabel}行克制`);
        if (wantsMinWeakness) {
          snipeMethods.push(bossWeakness >= requiredWeakness ? '再施虚弱' : '虚弱');
        }
        if (wantsChargeLock) snipeMethods.push('封能');
        const interruptClause =
          snipeMethods.length > 0
            ? `优先以${snipeMethods.join('/')}打断`
            : '优先按蓄力条提示打断';
        const rotateClause = snipeBenchLethal
          ? '，切忌盲目换入致死位'
          : weakToCharge
            ? `，或按 [${snipeBenchIdx + 1}] 换阵调离遭克制的后排`
            : `，或按 [${snipeBenchIdx + 1}] 换阵调换后排承伤位`;
        return {
          mode: 'battle_attack',
          stepTag: '蓄力打断',
          text: `「${bossName}」正蓄力后排狙击，将直击待命[${snipeBenchIdx + 1}]「${snipeAllyName}」！${interruptClause}${rotateClause}！`,
          highlightAction: null,
        };
      }
      const soloSnipeMethods: string[] = [];
      if (wantsClearAdds && livingAdd != null) {
        soloSnipeMethods.push(
          livingAddsCount >= 2 ? `清完 ${livingAddsCount} 名护卫` : `清除护卫「${addName}」`,
        );
      }
      if (wantsCounterElement) soloSnipeMethods.push(`${counterElemLabel}行克制`);
      if (wantsMinWeakness) {
        soloSnipeMethods.push(bossWeakness >= requiredWeakness ? '再施虚弱' : '虚弱');
      }
      if (wantsChargeLock) soloSnipeMethods.push('封能');
      const soloInterruptClause =
        soloSnipeMethods.length > 0
          ? `优先以${soloSnipeMethods.join('/')}打断`
          : '优先按蓄力条提示打断';
      return {
        mode: 'battle_attack',
        stepTag: '蓄力打断',
        text: `「${bossName}」正蓄力后排狙击（当前无存活后排，将转击前锋）！${soloInterruptClause}！`,
        highlightAction: null,
      };
    }

    const fallbackMethods: string[] = [];
    if (wantsCounterElement) fallbackMethods.push(`${counterElemLabel}行克制`);
    if (wantsShieldBreak && bossShield > 0) fallbackMethods.push('击破护盾');
    if (wantsClearAdds && livingAdd != null) {
      fallbackMethods.push(
        livingAddsCount >= 2 ? `清完 ${livingAddsCount} 名护卫` : `清除护卫「${addName}」`,
      );
    }
    if (wantsMinWeakness) {
      fallbackMethods.push(bossWeakness >= requiredWeakness ? '再施虚弱' : '虚弱');
    }
    if (wantsChargeLock) fallbackMethods.push('封能');

    const shieldTag = wantsShieldBreak && bossShield > 0 ? `余盾 ${bossShield}` : '';
    const fallbackHeadline = bossCharge.pierceShield
      ? shieldTag.length > 0
        ? `穿盾绝技（无视护盾，切忌叠盾硬扛 · ${shieldTag}）`
        : '穿盾绝技（无视护盾，切忌叠盾硬扛）'
      : shieldTag.length > 0
        ? `${chargeModeTag}（${shieldTag}）`
        : chargeModeTag;
    const counterPrefix = wantsCounterElement ? `现惧${counterElemLabel}行，` : '';
    const methodClause =
      fallbackMethods.length > 0
        ? fallbackMethods.length === 1 && wantsShieldBreak && bossShield > 0
          ? '优先集中火力击破护盾打断'
          : `优先以${fallbackMethods.join('/')}打断`
        : '优先按蓄力条提示打断';
    const tailClause = bossCharge.pierceShield ? '！' : '，避免承受全阵重击！';
    return {
      mode: 'battle_attack',
      stepTag: '蓄力打断',
      text: `「${bossName}」正蓄力${fallbackHeadline}！${counterPrefix}${methodClause}${tailClause}`,
      highlightAction: null,
    };
  }

  const rawBossPhaseForLock: unknown = bossState?.phase;
  const rawBossMaxPhasesForLock: unknown = bossState?.maxPhases;
  const safeBossPhaseForLock =
    typeof rawBossPhaseForLock === 'number' && Number.isFinite(rawBossPhaseForLock)
      ? rawBossPhaseForLock
      : null;
  const safeBossMaxPhasesForLock =
    typeof rawBossMaxPhasesForLock === 'number' && Number.isFinite(rawBossMaxPhasesForLock)
      ? rawBossMaxPhasesForLock
      : null;
  const bossPhaseLockedForPact =
    bossState != null &&
    boss != null &&
    bossUid !== undefined &&
    bossResolvedUid !== undefined &&
    bossUid === bossResolvedUid &&
    safeBossPhaseForLock !== null &&
    safeBossMaxPhasesForLock !== null &&
    safeBossPhaseForLock < safeBossMaxPhasesForLock;
  const bossPhaseLockLabel =
    bossPhaseLockedForPact && safeBossPhaseForLock !== null && safeBossMaxPhasesForLock !== null
      ? `需先将镇守压入终阶（当前 ${safeBossPhaseForLock}/${safeBossMaxPhasesForLock} 阶）`
      : null;

  const targetingBoss =
    bindingView !== null &&
    bossResolvedUid !== undefined &&
    bindingView.targetInstanceId === bossResolvedUid;
  const rawBindingBondLabel =
    bindingView !== null &&
    targetingBoss &&
    typeof bindingView.bondConditionLabel === 'string'
      ? bindingView.bondConditionLabel.trim()
      : '';
  const hasRealNonShieldBondLabel =
    !bossPactRequiresShieldBreak &&
    rawBindingBondLabel.length > 0 &&
    rawBindingBondLabel !== '需先击破其护盾';
  const exactBossView = exactBossViewGlobal;
  const bossBadge = exactBossView?.bondStatusBadge ?? null;
  const bossDirectConditionMet = evaluateBossBondConditionDirectly(
    bossBondCondition,
    boss,
    state.battle,
    bossShieldBroken,
    enemies,
    bossHp,
    bossResolvedUid,
    livingEnemies.length,
  );
  const stateBossBondCondition =
    bossResolvedUid !== undefined && state.battle.pactTargetUid === bossResolvedUid
      ? (state.battle.pactFactors?.bondCondition ?? null)
      : null;
  const offTargetNonShieldConditionUnmet =
    bossBondCondition.kind !== 'none' &&
    bossBondCondition.kind !== 'shield_broken' &&
    (bossPhaseLockedForPact
      ? !bossDirectConditionMet
      : bossBadge !== null
        ? bossBadge.met === false
        : bossResolvedUid !== undefined &&
            state.battle.pactTargetUid === bossResolvedUid &&
            typeof state.battle.pactFactors?.conditionMet === 'boolean'
          ? state.battle.pactFactors.conditionMet === false
          : !bossDirectConditionMet);
  const offTargetRealNonShieldLabel =
    !targetingBoss && !bossPactRequiresShieldBreak
      ? stateBossBondCondition !== null &&
        stateBossBondCondition.kind !== 'none' &&
        stateBossBondCondition.kind !== 'shield_broken' &&
        state.battle.pactFactors?.conditionMet === false &&
        (bossPhaseLockedForPact
          ? !bossDirectConditionMet
          : bossBadge === null || bossBadge.met === false)
        ? formatFallbackBossBondConditionLabel(stateBossBondCondition)
        : offTargetNonShieldConditionUnmet
          ? formatFallbackBossBondConditionLabel(bossBondCondition)
          : bossPhaseLockLabel
      : null;
  const unmetNonShieldBondLabel =
    bindingView !== null && hasRealNonShieldBondLabel && bindingView.conditionMet === false
      ? rawBindingBondLabel
      : offTargetRealNonShieldLabel;
  const rawUnmetNonShieldGuidance =
    unmetNonShieldBondLabel !== null
      ? formatNonShieldBossBondGuidance(bossBondCondition, unmetNonShieldBondLabel)
      : null;
  const unmetNonShieldGuidance =
    rawUnmetNonShieldGuidance !== null &&
    bossPhaseLockedForPact &&
    !rawUnmetNonShieldGuidance.includes('终阶')
      ? `${rawUnmetNonShieldGuidance}并压入终阶`
      : rawUnmetNonShieldGuidance;
  const usedPactAttempts =
    typeof state.battle.pactAttempts === 'number' && Number.isFinite(state.battle.pactAttempts)
      ? state.battle.pactAttempts
      : 0;
  const stateHasPactAttemptsRemaining =
    typeof state.battle.maxPactAttempts !== 'number' ||
    !Number.isFinite(state.battle.maxPactAttempts) ||
    state.battle.maxPactAttempts - usedPactAttempts > 0;
  const hasPactAttemptsRemaining =
    stateHasPactAttemptsRemaining &&
    (bindingView === null ||
      typeof bindingView.attemptsRemaining !== 'number' ||
      !Number.isFinite(bindingView.attemptsRemaining) ||
      bindingView.attemptsRemaining > 0);
  const bossConditionMetOffTarget =
    boss != null &&
    bossAlive &&
    !bossPhaseLockedForPact &&
    bindingView !== null &&
    !targetingBoss &&
    (bossBadge !== null
      ? bossBadge.met === true
      : bossResolvedUid !== undefined &&
          state.battle.pactTargetUid === bossResolvedUid &&
          typeof state.battle.pactFactors?.conditionMet === 'boolean'
        ? state.battle.pactFactors.conditionMet === true
        : bossDirectConditionMet);
  const metRealNonShieldBond =
    !bossPhaseLockedForPact &&
    hasPactAttemptsRemaining &&
    bindingView !== null &&
    (hasRealNonShieldBondLabel || (targetingBoss && bossBondCondition.kind === 'none')) &&
    bindingView.conditionMet === true;
  const metRealNonShieldBondOffTarget =
    !bossPhaseLockedForPact &&
    hasPactAttemptsRemaining &&
    !bossPactRequiresShieldBreak &&
    bossConditionMetOffTarget;

  // Priority 1: Boss shield still intact & boss shield not yet broken
  if (bossAlive && !bossShieldBroken && bossShield > 0) {
    const activeView = activeViewGlobal;
    const skillById = buildSkillLookup(content);
    const activeStripSkills = resolveActiveStripShieldSkillsForUnit(
      activeMember,
      activeView,
      state.battle,
      boss,
      skillById,
      false,
      state.relics,
      content,
      readSafeRelicSynergyMode(state),
      coachCache,
    );
    const targetingOtherFoe =
      bossResolvedUid !== undefined &&
      bindingView !== null &&
      bindingView.targetInstanceId !== bossResolvedUid;
    const manualTargetOnBoss = hasManualTargetSelection && targetingBoss;
    const activeCastable = pickActiveCastableStripSkill(
      activeStripSkills,
      targetingOtherFoe,
      manualTargetOnBoss,
      bindingView !== null,
    );
    if (activeCastable !== undefined) {
      const needsManualBossLock =
        !activeCastable.isAoe &&
        activeCastable.missesFrontPrimaryFoe === true &&
        !manualTargetOnBoss;
      if (targetingOtherFoe && !activeCastable.isAoe) {
        const activeOffTargetUnmetTail =
          needsMultiTabToBoss && unmetNonShieldBondLabel !== null
            ? `若欲结契：${unmetNonShieldBondLabel}${
                bossPhaseLockedForPact && !unmetNonShieldBondLabel.includes('终阶')
                  ? '并压入终阶'
                  : ''
              }`
            : unmetNonShieldGuidance !== null
              ? `若欲结契，请${unmetNonShieldGuidance}`
              : '';
        return {
          mode: 'battle_attack',
          stepTag: '镇守破盾',
          text: !hasPactAttemptsRemaining
            ? `镇守「${bossName}」尚余 ${bossShield} 盾：${leadBossTabClause}，再按 [${activeCastable.keyHint}] 施放「${activeCastable.skillName}」剥盾裂甲，集中攻破！`
            : bossPactRequiresShieldBreak
              ? bossPhaseLockLabel !== null
                ? `镇守「${bossName}」尚余 ${bossShield} 盾：${leadBossTabClause}，再按 [${activeCastable.keyHint}] 施放「${activeCastable.skillName}」破盾；${bossPhaseLockLabel}后方可结契！`
                : `镇守「${bossName}」尚余 ${bossShield} 盾：${leadBossTabClause}，再按 [${activeCastable.keyHint}] 施放「${activeCastable.skillName}」剥盾裂甲，击碎护盾后解锁 [P] 结契！`
              : unmetNonShieldGuidance !== null
                ? `镇守「${bossName}」尚余 ${bossShield} 盾：${leadBossTabClause}，再按 [${activeCastable.keyHint}] 施放「${activeCastable.skillName}」剥盾；${activeOffTargetUnmetTail}！`
                : metRealNonShieldBondOffTarget
                  ? `镇守「${bossName}」尚余 ${bossShield} 盾：结契条件已达成，${leadBossTabClause}，即可按 [P] 尝试结契，或再按 [${activeCastable.keyHint}] 施放「${activeCastable.skillName}」剥盾！`
                  : `镇守「${bossName}」尚余 ${bossShield} 盾：${leadBossTabClause}，再按 [${activeCastable.keyHint}] 施放「${activeCastable.skillName}」剥盾裂甲，击碎护盾后再推进结契或集中攻破！`,
          highlightAction: null,
        };
      }
      if (needsManualBossLock) {
        const activeLockUnmetTail =
          unmetNonShieldBondLabel !== null
            ? `若欲结契：${unmetNonShieldBondLabel}${
                bossPhaseLockedForPact && !unmetNonShieldBondLabel.includes('终阶')
                  ? '并压入终阶'
                  : ''
              }`
            : unmetNonShieldGuidance !== null
              ? `若欲结契，请${unmetNonShieldGuidance}`
              : '';
        return {
          mode: 'battle_attack',
          stepTag: '镇守破盾',
          text: !hasPactAttemptsRemaining
            ? `镇守「${bossName}」尚余 ${bossShield} 盾：先按 [Tab] 锁定镇守，再按 [${activeCastable.keyHint}] 施放「${activeCastable.skillName}」剥盾裂甲，集中攻破！`
            : bossPactRequiresShieldBreak
              ? bossPhaseLockLabel !== null
                ? `镇守「${bossName}」尚余 ${bossShield} 盾：先按 [Tab] 锁定镇守，再按 [${activeCastable.keyHint}] 施放「${activeCastable.skillName}」破盾；${bossPhaseLockLabel}后方可结契！`
                : `镇守「${bossName}」尚余 ${bossShield} 盾：先按 [Tab] 锁定镇守，再按 [${activeCastable.keyHint}] 施放「${activeCastable.skillName}」剥盾裂甲，击碎护盾后解锁 [P] 结契！`
              : unmetNonShieldGuidance !== null
                ? `镇守「${bossName}」尚余 ${bossShield} 盾：先按 [Tab] 锁定镇守，再按 [${activeCastable.keyHint}] 施放「${activeCastable.skillName}」剥盾；${activeLockUnmetTail}！`
                : metRealNonShieldBond
                  ? `镇守「${bossName}」尚余 ${bossShield} 盾：结契条件已达成，可直接按 [P] 尝试结契，或先按 [Tab] 锁定镇守再按 [${activeCastable.keyHint}] 施放「${activeCastable.skillName}」剥盾！`
                  : `镇守「${bossName}」尚余 ${bossShield} 盾：先按 [Tab] 锁定镇守，再按 [${activeCastable.keyHint}] 施放「${activeCastable.skillName}」剥盾裂甲，击碎护盾后再推进结契或集中攻破！`,
          highlightAction: null,
        };
      }
      return {
        mode: 'battle_attack',
        stepTag: '镇守破盾',
        text: !hasPactAttemptsRemaining
          ? `镇守「${bossName}」尚余 ${bossShield} 盾：先按 [${activeCastable.keyHint}] 施放「${activeCastable.skillName}」剥盾裂甲，集中攻破！`
          : bossPactRequiresShieldBreak
            ? bossPhaseLockLabel !== null
              ? `镇守「${bossName}」尚余 ${bossShield} 盾：先按 [${activeCastable.keyHint}] 施放「${activeCastable.skillName}」破盾；${bossPhaseLockLabel}后方可结契！`
              : `镇守「${bossName}」尚余 ${bossShield} 盾：先按 [${activeCastable.keyHint}] 施放「${activeCastable.skillName}」剥盾裂甲，击碎护盾后解锁 [P] 结契！`
            : unmetNonShieldGuidance !== null
              ? `镇守「${bossName}」尚余 ${bossShield} 盾：先按 [${activeCastable.keyHint}] 施放「${activeCastable.skillName}」剥盾；若欲结契，请${unmetNonShieldGuidance}！`
              : metRealNonShieldBond
                ? `镇守「${bossName}」尚余 ${bossShield} 盾：结契条件已达成，可直接按 [P] 尝试结契，或按 [${activeCastable.keyHint}] 施放「${activeCastable.skillName}」剥盾！`
                : metRealNonShieldBondOffTarget
                  ? `镇守「${bossName}」尚余 ${bossShield} 盾：结契条件已达成，${leadBossTabClause}即可按 [P] 尝试结契，或直接按 [${activeCastable.keyHint}] 施放「${activeCastable.skillName}」剥盾！`
                  : `镇守「${bossName}」尚余 ${bossShield} 盾：先按 [${activeCastable.keyHint}] 施放「${activeCastable.skillName}」剥盾裂甲，击碎护盾后再推进结契或集中攻破！`,
        highlightAction: keyHintToHighlightAction(activeCastable.keyHint),
      };
    }

    const benchStrip = findStripShieldBenchAllyWithRisk(
      state,
      snapshot,
      boss,
      true,
      content,
      targetingOtherFoe,
      manualTargetOnBoss,
      bindingView !== null,
      coachCache,
    );
    if (benchStrip !== null) {
      const retargetClause = formatBenchStripRetargetClause(benchStrip, manualTargetOnBoss);
      const benchUnmetTail =
        retargetClause.length > 0 && unmetNonShieldBondLabel !== null
          ? `若欲结契：${unmetNonShieldBondLabel}${
              bossPhaseLockedForPact && !unmetNonShieldBondLabel.includes('终阶')
                ? '并压入终阶'
                : ''
            }`
          : unmetNonShieldGuidance !== null
            ? `若欲结契，请${unmetNonShieldGuidance}`
            : '';
      return {
        mode: 'battle_attack',
        stepTag: '镇守破盾',
        text: !hasPactAttemptsRemaining
          ? `镇守「${bossName}」尚余 ${bossShield} 盾：可按 [${benchStrip.slotNumber}] 切出「${benchStrip.name}」${retargetClause}施放「${benchStrip.skillName}」破盾，集中攻破！`
          : bossPactRequiresShieldBreak
            ? bossPhaseLockLabel !== null
              ? `镇守「${bossName}」尚余 ${bossShield} 盾：可按 [${benchStrip.slotNumber}] 切出「${benchStrip.name}」${retargetClause}施放「${benchStrip.skillName}」破盾；${bossPhaseLockLabel}后方可结契！`
              : `镇守「${bossName}」尚余 ${bossShield} 盾：可按 [${benchStrip.slotNumber}] 切出「${benchStrip.name}」${retargetClause}施放「${benchStrip.skillName}」破盾，击碎护盾后解锁 [P] 结契！`
            : unmetNonShieldGuidance !== null
              ? `镇守「${bossName}」尚余 ${bossShield} 盾：可按 [${benchStrip.slotNumber}] 切出「${benchStrip.name}」${retargetClause}施放「${benchStrip.skillName}」破盾；${benchUnmetTail}！`
              : metRealNonShieldBond
                ? `镇守「${bossName}」尚余 ${bossShield} 盾：结契条件已达成，可直接按 [P] 尝试结契，或按 [${benchStrip.slotNumber}] 切出「${benchStrip.name}」${retargetClause}施放「${benchStrip.skillName}」破盾！`
                : metRealNonShieldBondOffTarget
                  ? benchStrip.isAoe
                    ? `镇守「${bossName}」尚余 ${bossShield} 盾：结契条件已达成，${leadBossTabClause}即可按 [P] 尝试结契，或直接按 [${benchStrip.slotNumber}] 切出「${benchStrip.name}」施放「${benchStrip.skillName}」破盾！`
                    : `镇守「${bossName}」尚余 ${bossShield} 盾：结契条件已达成，${leadBossTabClause}，即可按 [P] 尝试结契，或再按 [${benchStrip.slotNumber}] 切出「${benchStrip.name}」施放「${benchStrip.skillName}」破盾！`
                  : `镇守「${bossName}」尚余 ${bossShield} 盾：可按 [${benchStrip.slotNumber}] 切出「${benchStrip.name}」${retargetClause}施放「${benchStrip.skillName}」破盾，击碎护盾后再推进结契或集中攻破！`,
        highlightAction: null,
      };
    }

    return {
      mode: 'battle_attack',
      stepTag: '镇守破盾',
      text: !hasPactAttemptsRemaining
        ? `镇守「${bossName}」尚余 ${bossShield} 盾：集中攻击或用五行克制击碎护盾！`
        : bossPactRequiresShieldBreak
          ? bossPhaseLockLabel !== null
            ? `镇守「${bossName}」尚余 ${bossShield} 盾：集中攻击或用五行克制击碎护盾；${bossPhaseLockLabel}后方可结契！`
            : `镇守「${bossName}」尚余 ${bossShield} 盾：集中攻击或用五行克制击碎护盾，破盾后方可按 [P] 结契！`
          : unmetNonShieldGuidance !== null
            ? `镇守「${bossName}」尚余 ${bossShield} 盾：集中攻击或用五行克制破盾；若欲结契，请${unmetNonShieldGuidance}！`
            : metRealNonShieldBond
              ? `镇守「${bossName}」尚余 ${bossShield} 盾：结契条件已达成，可直接按 [P] 尝试结契，或集中破盾击溃！`
              : metRealNonShieldBondOffTarget
                ? `镇守「${bossName}」尚余 ${bossShield} 盾：结契条件已达成，${leadBossTabClause}即可按 [P] 尝试结契，或集中破盾击溃！`
                : `镇守「${bossName}」尚余 ${bossShield} 盾：集中攻击或用五行克制击碎护盾！`,
      highlightAction: null,
    };
  }

  // Priority 2: Heavy corrode alert on living active ally in Boss fight
  const activeCorrode = sumStatusEntries(getActiveMemberStatusEntries(), 'corrode');
  let isLowHpForCorrode = false;
  if (activeCorrode === 2 && activeMemberHp !== null) {
    const corrodeMaxHp = getActiveMemberMaxHp();
    if (corrodeMaxHp !== null) {
      isLowHpForCorrode =
        activeMemberHp <= Number.MAX_SAFE_INTEGER / 100 &&
        corrodeMaxHp <= Number.MAX_SAFE_INTEGER / 100
          ? activeMemberHp * 100 <= corrodeMaxHp * 35
          : activeMemberHp / corrodeMaxHp <= 0.35;
    }
  }
  if (activeCorrode >= 3 || (activeCorrode >= 2 && isLowHpForCorrode)) {
    let hasLivingBenchAlly = false;
    for (let idx = 0; idx < maxMembersScan; idx += 1) {
      if (idx === activePartyIndex) {
        continue;
      }
      let hasOwn = false;
      try {
        hasOwn = Object.prototype.hasOwnProperty.call(members, idx);
      } catch {
        continue;
      }
      if (!hasOwn) {
        continue;
      }
      let m: CreatureInstance | null | undefined;
      try {
        m = members[idx];
      } catch {
        continue;
      }
      if (m != null && typeof m === 'object') {
        const mHp = getMemberHpSafe(idx, m);
        if (mHp !== null && mHp > 0) {
          hasLivingBenchAlly = true;
          break;
        }
      }
    }
    return {
      mode: 'battle_attack',
      stepTag: '镇守腐毒',
      text: hasLivingBenchAlly
        ? `当前主战身中 ${activeCorrode} 层「腐蚀」，回合末将受重创并削甲，注意回复、叠盾或按 [1/2/3] 换阵止损！`
        : `当前主战身中 ${activeCorrode} 层「腐蚀」且已无替补存活，回合末将受重创并削甲，注意回复、叠盾或尽快击破收尾！`,
      highlightAction: null,
    };
  }

  // Priority 3: Boss shield broken & pact condition met (on-target or off-target)
  const bossConditionMetOnTargetP3 =
    !bossPhaseLockedForPact &&
    bindingView !== null &&
    targetingBoss &&
    bindingView.conditionMet === true;
  if (
    bossAlive &&
    bossShieldBroken &&
    bossShield === 0 &&
    bossCharge === null &&
    bindingView !== null &&
    hasPactAttemptsRemaining &&
    (bossConditionMetOnTargetP3 || bossConditionMetOffTarget)
  ) {
    const isFinalFloor =
      typeof state.floor === 'number' &&
      Number.isFinite(state.floor) &&
      typeof state.maxFloors === 'number' &&
      Number.isFinite(state.maxFloors) &&
      state.maxFloors > 0 &&
      state.floor >= state.maxFloors;
    const victoryTail = isFinalFloor ? '破晓告捷' : '解锁石阶';
    if (!targetingBoss) {
      return {
        mode: 'battle_pact',
        stepTag: '破盾契机',
        text: bossPactRequiresShieldBreak
          ? `「${bossName}」护盾已破、结契口已开！${leadBossTabClause}，叠高「虚弱」后按 [P] 尝试结契，或趁碎盾击溃${victoryTail}！`
          : `「${bossName}」护盾已破且结契条件已达成！${leadBossTabClause}，叠高「虚弱」后按 [P] 尝试结契，或趁碎盾击溃${victoryTail}！`,
        highlightAction: null,
      };
    }
    return {
      mode: 'battle_pact',
      stepTag: '破盾契机',
      text: bossPactRequiresShieldBreak
        ? `「${bossName}」护盾已破、结契口已开！叠高「虚弱」后按 [P] 尝试结契，或趁碎盾击溃${victoryTail}！`
        : `「${bossName}」护盾已破且结契条件已达成！叠高「虚弱」后按 [P] 尝试结契，或趁碎盾击溃${victoryTail}！`,
      highlightAction: bindingView.chancePct >= 40 ? 'pact' : null,
    };
  }

  // Priority 3B: Boss shield down/broken (bossShield === 0), real non-shield bond condition still unmet -> guide actual condition
  const offTargetUnmetP3B =
    !targetingBoss &&
    unmetNonShieldGuidance !== null &&
    !(stateBossBondCondition !== null && stateBossBondCondition.kind === 'shield_broken');
  if (
    bossAlive &&
    bossShield === 0 &&
    bossCharge === null &&
    bindingView !== null &&
    unmetNonShieldGuidance !== null &&
    hasPactAttemptsRemaining &&
    ((targetingBoss && hasRealNonShieldBondLabel && bindingView.conditionMet === false) ||
      offTargetUnmetP3B)
  ) {
    if (!targetingBoss && bossBondCondition.kind !== 'clear_adds') {
      const offTargetUnmetDetail =
        unmetNonShieldBondLabel !== null
          ? `${unmetNonShieldBondLabel}${
              bossPhaseLockedForPact && !unmetNonShieldBondLabel.includes('终阶')
                ? '并压入终阶'
                : ''
            }`
          : unmetNonShieldGuidance;
      return {
        mode: 'battle_pact',
        stepTag: '镇守结契',
        text: bossShieldBroken
          ? `「${bossName}」护盾已破，尚未满足结契条件：${leadBossTabClause}，${offTargetUnmetDetail}，达成后按 [P] 结契或击溃！`
          : `镇守「${bossName}」尚未满足结契条件：${leadBossTabClause}，${offTargetUnmetDetail}，达成后按 [P] 结契或击溃！`,
        highlightAction: null,
      };
    }
    return {
      mode: 'battle_pact',
      stepTag: '镇守结契',
      text: bossShieldBroken
        ? `「${bossName}」护盾已破，尚未满足结契条件：请${unmetNonShieldGuidance}，达成后即可按 [P] 结契或直接击溃！`
        : `镇守「${bossName}」尚未满足结契条件：请${unmetNonShieldGuidance}，达成后即可按 [P] 结契或直接击溃！`,
      highlightAction: null,
    };
  }

  // Priority 4: Boss re-condensed shield after prior break (e.g. Phase 2/3 transition, not charging)
  if (bossAlive && bossShieldBroken && bossShield > 0 && bossCharge === null) {
    const bossConditionMetOnTarget =
      !bossPhaseLockedForPact &&
      bindingView !== null &&
      targetingBoss &&
      bindingView.conditionMet === true;

    if (
      hasPactAttemptsRemaining &&
      (bossConditionMetOnTarget || bossConditionMetOffTarget)
    ) {
      if (!targetingBoss) {
        return {
          mode: 'battle_pact',
          stepTag: '镇守结契',
          text: `镇守「${bossName}」虽重凝 ${bossShield} 盾，但结契条件已达成：${leadBossTabClause}，再按 [P] 尝试结契！`,
          highlightAction: null,
        };
      }
      const rawChancePct = bindingView?.chancePct;
      const safeChancePct =
        typeof rawChancePct === 'number' && Number.isFinite(rawChancePct)
          ? Math.max(0, Math.min(100, Math.round(rawChancePct)))
          : null;
      const chanceTag = safeChancePct !== null ? `（${safeChancePct}%）` : '';
      return {
        mode: 'battle_pact',
        stepTag: '镇守结契',
        text: `镇守「${bossName}」虽重凝 ${bossShield} 盾，但结契条件已达成：可直接按 [P] 尝试结契${chanceTag}，或先破盾击溃！`,
        highlightAction:
          typeof rawChancePct === 'number' && Number.isFinite(rawChancePct) && rawChancePct >= 40
            ? 'pact'
            : null,
      };
    }

    const activeView = findPartyUnitView(snapshot, activeMember, activePartyIndex);
    const skillById = buildSkillLookup(content);
    const activeStripSkills = resolveActiveStripShieldSkillsForUnit(
      activeMember,
      activeView,
      state.battle,
      boss,
      skillById,
      false,
      state.relics,
      content,
      readSafeRelicSynergyMode(state),
      coachCache,
    );
    const targetingOtherFoe =
      bossResolvedUid !== undefined &&
      bindingView !== null &&
      bindingView.targetInstanceId !== bossResolvedUid;
    const manualTargetOnBoss = hasManualTargetSelection && targetingBoss;
    const activeCastable = pickActiveCastableStripSkill(
      activeStripSkills,
      targetingOtherFoe,
      manualTargetOnBoss,
      bindingView !== null,
    );
    const unmetBondClause =
      unmetNonShieldGuidance !== null && hasPactAttemptsRemaining
        ? `；若欲结契，请${unmetNonShieldGuidance}`
        : '';

    if (activeCastable !== undefined) {
      const needsManualBossLock =
        !activeCastable.isAoe &&
        activeCastable.missesFrontPrimaryFoe === true &&
        !manualTargetOnBoss;
      if (targetingOtherFoe && !activeCastable.isAoe) {
        const activeOffTargetUnmetClause =
          needsMultiTabToBoss && unmetNonShieldBondLabel !== null && hasPactAttemptsRemaining
            ? `；若欲结契：${unmetNonShieldBondLabel}${
                bossPhaseLockedForPact && !unmetNonShieldBondLabel.includes('终阶')
                  ? '并压入终阶'
                  : ''
              }`
            : unmetBondClause;
        return {
          mode: 'battle_attack',
          stepTag: '镇守破盾',
          text:
            activeOffTargetUnmetClause.length > 0
              ? `镇守「${bossName}」已重凝 ${bossShield} 盾：${leadBossTabClause}，再按 [${activeCastable.keyHint}] 施放「${activeCastable.skillName}」剥盾${activeOffTargetUnmetClause}！`
              : `镇守「${bossName}」已重凝 ${bossShield} 盾：${leadBossTabClause}，再按 [${activeCastable.keyHint}] 施放「${activeCastable.skillName}」再次剥盾裂甲！`,
          highlightAction: null,
        };
      }
      if (needsManualBossLock) {
        const activeLockUnmetClause =
          unmetNonShieldBondLabel !== null && hasPactAttemptsRemaining
            ? `；若欲结契：${unmetNonShieldBondLabel}${
                bossPhaseLockedForPact && !unmetNonShieldBondLabel.includes('终阶')
                  ? '并压入终阶'
                  : ''
              }`
            : unmetBondClause;
        return {
          mode: 'battle_attack',
          stepTag: '镇守破盾',
          text:
            activeLockUnmetClause.length > 0
              ? `镇守「${bossName}」已重凝 ${bossShield} 盾：先按 [Tab] 锁定镇守，再按 [${activeCastable.keyHint}] 施放「${activeCastable.skillName}」剥盾${activeLockUnmetClause}！`
              : `镇守「${bossName}」已重凝 ${bossShield} 盾：先按 [Tab] 锁定镇守，再按 [${activeCastable.keyHint}] 施放「${activeCastable.skillName}」再次剥盾裂甲！`,
          highlightAction: null,
        };
      }
      return {
        mode: 'battle_attack',
        stepTag: '镇守破盾',
        text:
          unmetBondClause.length > 0
            ? `镇守「${bossName}」已重凝 ${bossShield} 盾：先按 [${activeCastable.keyHint}] 施放「${activeCastable.skillName}」剥盾${unmetBondClause}！`
            : `镇守「${bossName}」已重凝 ${bossShield} 盾：按 [${activeCastable.keyHint}] 施放「${activeCastable.skillName}」再次剥盾裂甲！`,
        highlightAction: keyHintToHighlightAction(activeCastable.keyHint),
      };
    }

    const benchStrip = findStripShieldBenchAllyWithRisk(
      state,
      snapshot,
      boss,
      true,
      content,
      targetingOtherFoe,
      manualTargetOnBoss,
      bindingView !== null,
      coachCache,
    );
    if (benchStrip !== null) {
      const retargetClause = formatBenchStripRetargetClause(benchStrip, manualTargetOnBoss);
      const benchUnmetBondClause =
        retargetClause.length > 0 &&
        unmetNonShieldBondLabel !== null &&
        hasPactAttemptsRemaining
          ? `；若欲结契：${unmetNonShieldBondLabel}${
              bossPhaseLockedForPact && !unmetNonShieldBondLabel.includes('终阶')
                ? '并压入终阶'
                : ''
            }`
          : unmetBondClause;
      return {
        mode: 'battle_attack',
        stepTag: '镇守破盾',
        text:
          benchUnmetBondClause.length > 0
            ? `镇守「${bossName}」已重凝 ${bossShield} 盾：可按 [${benchStrip.slotNumber}] 切出「${benchStrip.name}」${retargetClause}施放「${benchStrip.skillName}」破盾${benchUnmetBondClause}！`
            : `镇守「${bossName}」已重凝 ${bossShield} 盾：可按 [${benchStrip.slotNumber}] 切出「${benchStrip.name}」${retargetClause}施放「${benchStrip.skillName}」再次破盾！`,
        highlightAction: null,
      };
    }

    return {
      mode: 'battle_attack',
      stepTag: '镇守破盾',
      text:
        unmetBondClause.length > 0
          ? `镇守「${bossName}」已重凝 ${bossShield} 盾：集中攻击或用五行克制破盾${unmetBondClause}！`
          : `镇守「${bossName}」已重凝 ${bossShield} 盾：集中攻击或用五行克制再次击破护盾！`,
      highlightAction: null,
    };
  }

  // Priority 5: Boss Phase 2+ element shift countering active front ally (no charge, no shield)
  const bossPhase =
    safeBossPhaseForLock !== null ? Math.floor(safeBossPhaseForLock) : 0;
  if (
    boss != null &&
    bossAlive &&
    bossCharge === null &&
    bossState != null &&
    bossResolvedUid !== undefined &&
    bossUid !== undefined &&
    bossUid === bossResolvedUid &&
    bossPhase >= 2
  ) {
    const bossElement = coachCache.getUnitElement(boss);
    if (
      bossElement !== undefined &&
      hasBossElementShiftedInPhase(bossElement, bossSpecies, bossState.archetypeId, bossPhase)
    ) {
      const activeElement = getActiveMemberElement();
      const rawBindingChancePct: unknown = bindingView?.chancePct;
      const safeBindingChancePct =
        typeof rawBindingChancePct === 'number' && Number.isFinite(rawBindingChancePct)
          ? rawBindingChancePct
          : null;
      const rawStatePactTargetUid: unknown = state.battle.pactTargetUid;
      const rawStateBossPactFactors =
        bossResolvedUid !== undefined && rawStatePactTargetUid === bossResolvedUid
          ? state.battle.pactFactors
          : undefined;
      const rawStateBossChanceBp: unknown = rawStateBossPactFactors?.chanceBp;
      const safeOffTargetBossChancePct =
        typeof rawStateBossChanceBp === 'number' && Number.isFinite(rawStateBossChanceBp)
          ? Math.max(0, Math.min(100, Math.round(rawStateBossChanceBp / 100)))
          : null;
      const readyToPactBossOnTarget =
        targetingBoss &&
        bindingView !== null &&
        bindingView.conditionMet === true &&
        safeBindingChancePct !== null &&
        safeBindingChancePct >= 40;
      const readyToPactBossOffTarget =
        !targetingBoss &&
        (bindingView !== null
          ? bossConditionMetOffTarget
          : rawStateBossPactFactors?.conditionMet === true) &&
        safeOffTargetBossChancePct !== null &&
        safeOffTargetBossChancePct >= 40;
      const readyToPactBoss =
        !bossPhaseLockedForPact &&
        hasPactAttemptsRemaining &&
        (readyToPactBossOnTarget || readyToPactBossOffTarget);

      if (
        !readyToPactBoss &&
        activeElement !== undefined &&
        getWuXingAdvantageTarget(bossElement) === activeElement
      ) {
        const benchHasReadyCounterSkill = (
          member: CreatureInstance,
          memberElement: ElementId,
          knownMemberUid: string | null,
        ): boolean => {
          if (skillByIdGlobal === null) {
            return false;
          }
          const skillIds = coachCache.getUnitEffectiveSkillIds(member);
          let activeCount = 0;
          for (let sIdx = 0; sIdx < skillIds.length; sIdx += 1) {
            const sid = skillIds[sIdx]!;
            if (sid.length === 0) {
              continue;
            }
            const def = skillByIdGlobal.get(sid);
            const defTrigger: unknown = def?.trigger;
            if (def !== undefined && defTrigger !== 'active') {
              continue;
            }
            if (activeCount >= ACTIVE_SKILL_KEY_HINTS.length) {
              break;
            }
            activeCount += 1;
            if (def === undefined || defTrigger !== 'active') {
              continue;
            }
            const defTarget: unknown = def.target;
            const defEffect: unknown = def.effect;
            if (
              (defTarget !== 'enemy_active' && defTarget !== 'enemy_all') ||
              defEffect === 'heal' ||
              defEffect === 'shield'
            ) {
              continue;
            }
            const rawSkillElement: unknown = def.element;
            const skillElement: ElementId | undefined = isValidElementId(rawSkillElement)
              ? rawSkillElement
              : rawSkillElement === undefined
                ? memberElement
                : undefined;
            if (skillElement === undefined || getWuXingAdvantageTarget(skillElement) !== bossElement) {
              continue;
            }
            if (!isBenchSkillReadyNextTurn(def, member, knownMemberUid)) {
              continue;
            }
            let dealsDamage = false;
            const rawEffects: unknown = def.effects;
            if (isSafeArray(rawEffects) && rawEffects.length > 0) {
              for (let eIdx = 0; eIdx < rawEffects.length; eIdx += 1) {
                const ef = rawEffects[eIdx] as Record<string, unknown> | null | undefined;
                if (ef == null || typeof ef !== 'object') {
                  continue;
                }
                const efKind: unknown = ef.kind;
                if (efKind === 'damage') {
                  const rawPower: unknown = ef.power;
                  if (typeof rawPower === 'number' && Number.isFinite(rawPower) && rawPower > 0) {
                    dealsDamage = true;
                    break;
                  }
                } else if (efKind === 'detonate_status') {
                  const rawBonusEffect: unknown = ef.bonusEffect;
                  const rawPowerPerStack: unknown = ef.powerPerStack;
                  if (
                    (rawBonusEffect === undefined ||
                      rawBonusEffect === 'damage' ||
                      rawBonusEffect === 'weakness') &&
                    typeof rawPowerPerStack === 'number' &&
                    Number.isFinite(rawPowerPerStack) &&
                    rawPowerPerStack > 0
                  ) {
                    const rawStatusId: unknown = ef.statusId;
                    if (typeof rawStatusId === 'string' && rawStatusId.length > 0) {
                      const stackSource = ef.from === 'self' ? member : boss;
                      const rawAvail = readStatusStacks(stackSource, rawStatusId);
                      const avail = rawStatusId === 'corrode' ? Math.max(0, rawAvail - 1) : rawAvail;
                      if (avail > 0) {
                        dealsDamage = true;
                        break;
                      }
                    }
                  }
                }
              }
            } else if (defEffect === 'damage') {
              const rawLegacyPower: unknown = def.power;
              if (
                typeof rawLegacyPower === 'number' &&
                Number.isFinite(rawLegacyPower) &&
                rawLegacyPower > 0
              ) {
                dealsDamage = true;
              }
            }
            if (dealsDamage) {
              return true;
            }
          }
          return false;
        };

        interface ShiftBenchCandidate {
          readonly idx: number;
          readonly member: CreatureInstance;
          readonly view: UnitView | undefined;
        }
        let counterBench: ShiftBenchCandidate | null = null;
        let resistantBench: ShiftBenchCandidate | null = null;
        let neutralBench: ShiftBenchCandidate | null = null;
        for (let idx = 0; idx < maxMembersScan; idx += 1) {
          if (idx === activePartyIndex) {
            continue;
          }
          let hasOwn = false;
          try {
            hasOwn = Object.prototype.hasOwnProperty.call(members, idx);
          } catch {
            continue;
          }
          if (!hasOwn) {
            continue;
          }
          let member: CreatureInstance | null | undefined;
          try {
            member = members[idx];
          } catch {
            continue;
          }
          if (member == null) {
            continue;
          }
          const memberHp = getMemberHpSafe(idx, member);
          if (memberHp === null || memberHp <= 0) {
            continue;
          }
          const memberElement = coachCache.getUnitElement(member);
          if (memberElement === undefined) {
            continue;
          }
          if (getWuXingAdvantageTarget(bossElement) === memberElement) {
            continue;
          }
          const memberUid = getMemberUidSafe(idx, member);
          const unitView = findPartyUnitView(snapshot, member, idx, () => memberUid);
          if (isPartyUnitSwitchLethal(snapshot, member, unitView, memberUid)) {
            continue;
          }
          const selfResistsBoss = getWuXingAdvantageTarget(memberElement) === bossElement;
          const countersBoss =
            skillByIdGlobal !== null
              ? benchHasReadyCounterSkill(member, memberElement, memberUid)
              : selfResistsBoss;
          if (countersBoss) {
            counterBench = { idx, member, view: unitView };
            break;
          }
          if (selfResistsBoss) {
            if (resistantBench === null) {
              resistantBench = { idx, member, view: unitView };
            }
          } else if (neutralBench === null) {
            neutralBench = { idx, member, view: unitView };
          }
        }

        const chosenBench = counterBench ?? resistantBench ?? neutralBench;
        if (chosenBench !== null) {
          const activeName = resolveUnitDisplayName(activeMember, activeViewGlobal, content);
          const benchName = resolveUnitDisplayName(chosenBench.member, chosenBench.view, content);
          const bossElemLabel = ELEMENT_LABELS[bossElement];
          const counterElemLabel = getWuXingCounterLabelForDefender(bossElement);
          const slot = chosenBench.idx + 1;
          const isCounterBench = counterBench !== null;
          return {
            mode: 'battle_attack',
            stepTag: '转阶换阵',
            text: isCounterBench
              ? `「${bossName}」转阶已转${bossElemLabel}行（克制「${activeName}」，现惧${counterElemLabel}行）：可按 [${slot}] 切出「${benchName}」避克并以${counterElemLabel}行反制！`
              : `「${bossName}」转阶已转${bossElemLabel}行（克制「${activeName}」，现惧${counterElemLabel}行）：可按 [${slot}] 切出「${benchName}」避开克制！`,
            highlightAction: null,
          };
        }
      }
    }
  }

  // Priority 6: Lethal End-of-Turn warning on living active front ally (corrode / enemy pending_echo / combined)
  if (
    bossAlive &&
    !activeFainted &&
    activeMemberHp !== null &&
    activeMemberHp > 0 &&
    (getActiveMemberMaxHp() !== null || activeMemberMaxHpThrew) &&
    activeViewGlobal != null
  ) {
    let rawEotWarning: unknown = undefined;
    try {
      rawEotWarning = activeViewGlobal.eotWarning;
    } catch {
      rawEotWarning = undefined;
    }
    if (
      rawEotWarning !== null &&
      typeof rawEotWarning === 'object' &&
      !isSafeArray(rawEotWarning)
    ) {
      const eotRecord = rawEotWarning as Record<string, unknown>;
      const readObjFieldSafe = (obj: Record<string, unknown>, key: string): unknown => {
        try {
          return obj[key];
        } catch {
          return EOT_READ_FAILED;
        }
      };
      const isCorruptedDmgField = (val: unknown): boolean =>
        val === EOT_READ_FAILED ||
        val === Number.POSITIVE_INFINITY ||
        val === Number.NEGATIVE_INFINITY ||
        (typeof val === 'number' && Number.isNaN(val));
      if (readObjFieldSafe(eotRecord, 'lethalRisk') === true) {
        const rawCorrodeDmg = readObjFieldSafe(eotRecord, 'corrodeDamage');
        const rawEchoDmg = readObjFieldSafe(eotRecord, 'echoDamage');
        const rawNetHpDmg = readObjFieldSafe(eotRecord, 'netHpDamage');
        const rawTotalDmg = readObjFieldSafe(eotRecord, 'totalDamage');

        const corrodeDmg =
          typeof rawCorrodeDmg === 'number' && Number.isFinite(rawCorrodeDmg) && rawCorrodeDmg > 0
            ? Math.min(MAX_COACH_SUPPORT_VALUE, Math.max(1, Math.round(rawCorrodeDmg)))
            : 0;
        const echoDmg =
          typeof rawEchoDmg === 'number' && Number.isFinite(rawEchoDmg) && rawEchoDmg > 0
            ? Math.min(MAX_COACH_SUPPORT_VALUE, Math.max(1, Math.round(rawEchoDmg)))
            : 0;
        const corrodeFieldCorrupted = isCorruptedDmgField(rawCorrodeDmg);
        const echoFieldCorrupted = isCorruptedDmgField(rawEchoDmg);
        const netFieldCorrupted = isCorruptedDmgField(rawNetHpDmg);
        const totalFieldCorrupted = isCorruptedDmgField(rawTotalDmg);
        const hasDirectNetHpDmg =
          !netFieldCorrupted &&
          typeof rawNetHpDmg === 'number' &&
          Number.isFinite(rawNetHpDmg) &&
          rawNetHpDmg > 0;
        const hasValidTotalDmg =
          !totalFieldCorrupted &&
          typeof rawTotalDmg === 'number' &&
          Number.isFinite(rawTotalDmg) &&
          rawTotalDmg > 0;
        const dmgCorrupted =
          !hasDirectNetHpDmg &&
          !hasValidTotalDmg &&
          (netFieldCorrupted ||
            totalFieldCorrupted ||
            corrodeFieldCorrupted ||
            echoFieldCorrupted);
        const totalDmg = hasValidTotalDmg
          ? Math.min(MAX_COACH_SUPPORT_VALUE, Math.max(1, Math.round(rawTotalDmg as number)))
          : 0;
        const rawPassiveRemainder =
          hasValidTotalDmg && !corrodeFieldCorrupted && !echoFieldCorrupted
            ? (rawTotalDmg as number) -
              (typeof rawCorrodeDmg === 'number' && Number.isFinite(rawCorrodeDmg) && rawCorrodeDmg > 0
                ? rawCorrodeDmg
                : 0) -
              (typeof rawEchoDmg === 'number' && Number.isFinite(rawEchoDmg) && rawEchoDmg > 0
                ? rawEchoDmg
                : 0)
            : 0;
        const passiveDmg =
          rawPassiveRemainder > 0 ? Math.max(0, totalDmg - corrodeDmg - echoDmg) : 0;
        const netDmg: number | null = dmgCorrupted
          ? null
          : hasDirectNetHpDmg
            ? Math.min(MAX_COACH_SUPPORT_VALUE, Math.max(1, Math.round(rawNetHpDmg)))
            : hasValidTotalDmg
              ? totalDmg
              : null;
        const survivalThresholdRaw: number | null = dmgCorrupted
          ? Number.POSITIVE_INFINITY
          : hasDirectNetHpDmg
            ? rawNetHpDmg > MAX_COACH_SUPPORT_VALUE
              ? rawNetHpDmg
              : netDmg
            : hasValidTotalDmg
              ? rawTotalDmg > MAX_COACH_SUPPORT_VALUE
                ? rawTotalDmg
                : netDmg
              : null;
        const thresholdUsesTotal = !dmgCorrupted && !hasDirectNetHpDmg && hasValidTotalDmg;

        let sourceLabel: string;
        if (passiveDmg > 0) {
          const rawTooltip = readObjFieldSafe(eotRecord, 'tooltip');
          const passiveLabel = extractEnemyEotPassiveLabel(
            rawTooltip,
            corrodeDmg === 0 && echoDmg === 0,
          );
          if (corrodeDmg > 0 && echoDmg > 0) {
            sourceLabel = `腐蚀、${passiveLabel}与余响`;
          } else if (corrodeDmg > 0) {
            sourceLabel = `腐蚀与${passiveLabel}`;
          } else if (echoDmg > 0) {
            sourceLabel = `${passiveLabel}与余响`;
          } else {
            sourceLabel = passiveLabel;
          }
        } else {
          sourceLabel =
            corrodeDmg > 0 && echoDmg > 0
              ? '腐蚀与余响'
              : corrodeDmg > 0
                ? '腐蚀'
                : echoDmg > 0
                  ? '余响'
                  : '回合末伤害';
        }
        const dmgClause = netDmg !== null ? `约 ${netDmg} 净伤致死` : '致死风险';

        let activeWeaknessSnap: number | undefined;
        let bossWeaknessSnap: number | undefined;
        let bossStatusEntriesSnap: ReadonlyArray<readonly [string, number]> | undefined;
        const readStatusStacksP6 = (
          unit: CreatureInstance | null | undefined,
          statusId: string,
        ): number => {
          if (unit == null) {
            return 0;
          }
          if (statusId === 'weakness') {
            if (unit === activeMember) {
              if (activeWeaknessSnap === undefined) {
                try {
                  const rawWeak: unknown = unit.weakness;
                  activeWeaknessSnap =
                    typeof rawWeak === 'number' && Number.isFinite(rawWeak) && rawWeak > 0
                      ? Math.min(MAX_COACH_WEAKNESS_STACKS, Math.floor(rawWeak))
                      : 0;
                } catch {
                  activeWeaknessSnap = 0;
                }
              }
              return activeWeaknessSnap;
            }
            if (boss != null && unit === boss) {
              if (bossWeaknessSnap === undefined) {
                try {
                  const rawWeak: unknown = unit.weakness;
                  bossWeaknessSnap =
                    typeof rawWeak === 'number' && Number.isFinite(rawWeak) && rawWeak > 0
                      ? Math.min(MAX_COACH_WEAKNESS_STACKS, Math.floor(rawWeak))
                      : 0;
                } catch {
                  bossWeaknessSnap = 0;
                }
              }
              return bossWeaknessSnap;
            }
            try {
              const rawWeak: unknown = unit.weakness;
              return typeof rawWeak === 'number' && Number.isFinite(rawWeak) && rawWeak > 0
                ? Math.min(MAX_COACH_WEAKNESS_STACKS, Math.floor(rawWeak))
                : 0;
            } catch {
              return 0;
            }
          }
          if (unit === activeMember) {
            return sumStatusEntries(getActiveMemberStatusEntries(), statusId);
          }
          if (boss != null && unit === boss) {
            if (bossStatusEntriesSnap === undefined) {
              bossStatusEntriesSnap = snapshotUnitStatusEntries(boss);
            }
            return sumStatusEntries(bossStatusEntriesSnap, statusId);
          }
          return readStatusStacks(unit, statusId);
        };

        const speciesByIdP6 = buildSpeciesLookup(content);
        const safeResolveUnitName = (
          unit: CreatureInstance,
          unitView: UnitView | undefined,
        ): string => {
          try {
            const fromView = sanitizeCoachName(unitView?.name);
            if (fromView.length > 0) {
              return fromView;
            }
          } catch {
            // fall through to species lookup
          }
          let speciesId = '';
          try {
            const rawSpId: unknown = unit.speciesId;
            if (typeof rawSpId === 'string') {
              speciesId = rawSpId.trim();
            }
          } catch {
            speciesId = '';
          }
          if (speciesId.length > 0) {
            try {
              const fromPack = sanitizeCoachName(speciesByIdP6?.get(speciesId)?.name);
              if (fromPack.length > 0) {
                return fromPack;
              }
            } catch {
              // fall through to sanitized speciesId
            }
            const fromId = sanitizeCoachName(speciesId);
            if (fromId.length > 0) {
              return fromId;
            }
          }
          return '夜兽';
        };

        const safeResolveSkillName = (
          slotName: string | undefined,
          def: SkillDef | undefined,
          sid: string,
        ): string => {
          const fromSlot = sanitizeCoachName(slotName);
          if (fromSlot.length > 0) {
            return fromSlot;
          }
          if (def !== undefined) {
            try {
              const fromDef = sanitizeCoachName(def.name);
              if (fromDef.length > 0) {
                return fromDef;
              }
            } catch {
              // fall through to sid
            }
          }
          const fromSid = sanitizeCoachName(sid);
          return fromSid.length > 0 ? fromSid : '回护技';
        };

        // 1. Inspect active ally's immediately castable heal/shield skill (max 3 active slots)
        interface EotSlotSnap {
          readonly id: string;
          readonly name: string;
          readonly keyHint: (typeof ACTIVE_SKILL_KEY_HINTS)[number];
          readonly castableFalse: boolean;
          readonly blockedReason: string;
          readonly cooldownRemaining: number;
          readonly costTag: string;
          readonly description: string;
          readonly effectSummary: string;
        }
        const slotSnaps: EotSlotSnap[] = [];
        let rawSkillViews: unknown = undefined;
        try {
          rawSkillViews = activeViewGlobal.skills;
        } catch {
          rawSkillViews = undefined;
        }
        let skillViewsLen = isSafeArray(rawSkillViews) ? readSafeArrayLen(rawSkillViews) : 0;
        if (skillViewsLen === null || skillViewsLen === 0) {
          try {
            rawSkillViews = snapshot?.battle?.activeSkills;
          } catch {
            rawSkillViews = undefined;
          }
          skillViewsLen = isSafeArray(rawSkillViews) ? readSafeArrayLen(rawSkillViews) : 0;
        }
        if (isSafeArray(rawSkillViews) && skillViewsLen !== null && skillViewsLen > 0) {
          const maxSlots = Math.min(skillViewsLen, ACTIVE_SKILL_KEY_HINTS.length);
          for (let i = 0; i < maxSlots; i += 1) {
            let hasOwn = false;
            try {
              hasOwn = Object.prototype.hasOwnProperty.call(rawSkillViews, i);
            } catch {
              continue;
            }
            if (!hasOwn) {
              continue;
            }
            let rawSlot: unknown = undefined;
            try {
              rawSlot = rawSkillViews[i];
            } catch {
              continue;
            }
            if (rawSlot === null || typeof rawSlot !== 'object' || isSafeArray(rawSlot)) {
              continue;
            }
            const slotRec = rawSlot as Record<string, unknown>;
            const rawId = readObjFieldSafe(slotRec, 'id');
            const id = typeof rawId === 'string' ? rawId.trim() : '';
            const rawName = readObjFieldSafe(slotRec, 'name');
            const name = typeof rawName === 'string' ? rawName.trim() : '';
            const keyHint = resolveNormalizedSkillKeyHint(readObjFieldSafe(slotRec, 'keyHint'), i);
            const castableFalse = readObjFieldSafe(slotRec, 'castable') === false;
            const rawBlockedReason = readObjFieldSafe(slotRec, 'blockedReason');
            const blockedReason = typeof rawBlockedReason === 'string' ? rawBlockedReason : '';
            const rawCdRem = readObjFieldSafe(slotRec, 'cooldownRemaining');
            const cooldownRemaining =
              typeof rawCdRem === 'number' && Number.isFinite(rawCdRem) && rawCdRem > 0
                ? Math.floor(rawCdRem)
                : 0;
            const rawCostTag = readObjFieldSafe(slotRec, 'costTag');
            const costTag = typeof rawCostTag === 'string' ? rawCostTag.trim() : '';
            const rawDesc = readObjFieldSafe(slotRec, 'description');
            const description = typeof rawDesc === 'string' ? rawDesc : '';
            const rawImpact = readObjFieldSafe(slotRec, 'impactPreview');
            let effectSummary = '';
            if (
              rawImpact !== null &&
              typeof rawImpact === 'object' &&
              !isSafeArray(rawImpact)
            ) {
              const rawSummary = readObjFieldSafe(
                rawImpact as Record<string, unknown>,
                'effectSummary',
              );
              if (typeof rawSummary === 'string') {
                effectSummary = rawSummary;
              }
            }
            slotSnaps.push({
              id,
              name,
              keyHint,
              castableFalse,
              blockedReason,
              cooldownRemaining,
              costTag,
              description,
              effectSummary,
            });
          }
        }

        const findSlotSnap = (skillId: string): EotSlotSnap | undefined => {
          for (let i = 0; i < slotSnaps.length; i += 1) {
            const snap = slotSnaps[i]!;
            if (snap.id === skillId) {
              return snap;
            }
          }
          return undefined;
        };

        let cooldownsReadFailed = false;
        let rawCooldowns: unknown = undefined;
        try {
          rawCooldowns = state.battle.skillCooldowns;
        } catch {
          cooldownsReadFailed = true;
          rawCooldowns = undefined;
        }
        const cooldownMap =
          !cooldownsReadFailed &&
          rawCooldowns !== null &&
          typeof rawCooldowns === 'object' &&
          !isSafeArray(rawCooldowns)
            ? (rawCooldowns as Record<string, unknown>)
            : null;
        const activeUidForCd = getActiveMemberUid();
        const isSkillOnBattleCooldown = (skillId: string): boolean => {
          if (cooldownsReadFailed) {
            return true;
          }
          if (cooldownMap === null || activeUidForCd === null || skillId.length === 0) {
            return false;
          }
          const cdKey = `${activeUidForCd}:${skillId}`;
          try {
            if (!Object.prototype.hasOwnProperty.call(cooldownMap, cdKey)) {
              return false;
            }
            const rawCd = cooldownMap[cdKey];
            if (rawCd === undefined || rawCd === null) {
              return false;
            }
            return typeof rawCd !== 'number' || !Number.isFinite(rawCd) || Math.floor(rawCd) > 0;
          } catch {
            return true;
          }
        };

        let cachedActiveCharge: number | null | undefined;
        const getActiveChargeSafe = (): number | null => {
          if (cachedActiveCharge === undefined) {
            try {
              const rawCharge: unknown = activeMember.charge;
              cachedActiveCharge =
                typeof rawCharge === 'number' && Number.isFinite(rawCharge) ? rawCharge : null;
            } catch {
              cachedActiveCharge = null;
            }
          }
          return cachedActiveCharge;
        };
        let cachedActiveMaxCharge: number | null | undefined;
        const getActiveMaxChargeSafe = (): number | null => {
          if (cachedActiveMaxCharge === undefined) {
            try {
              const rawMaxCharge: unknown = activeMember.maxCharge;
              cachedActiveMaxCharge =
                typeof rawMaxCharge === 'number' &&
                Number.isFinite(rawMaxCharge) &&
                rawMaxCharge > 0
                  ? clampCoachInt(rawMaxCharge, 1, MAX_COACH_SUPPORT_VALUE)
                  : 3;
            } catch {
              cachedActiveMaxCharge = null;
            }
          }
          return cachedActiveMaxCharge;
        };
        let cachedActiveShield: number | null | undefined;
        const getActiveShieldSafe = (): number | null => {
          if (cachedActiveShield === undefined) {
            try {
              const rawShield: unknown = activeMember.shield;
              if (rawShield === Number.POSITIVE_INFINITY) {
                cachedActiveShield = MAX_COACH_SUPPORT_VALUE;
              } else if (typeof rawShield === 'number' && Number.isFinite(rawShield)) {
                cachedActiveShield = clampCoachInt(rawShield, 0, MAX_COACH_SUPPORT_VALUE);
              } else {
                cachedActiveShield = null;
              }
            } catch {
              cachedActiveShield = null;
            }
          }
          return cachedActiveShield;
        };
        let cachedActivePowerScaleBp: number | null | undefined;
        const getActivePowerScaleBpSafe = (): number | null => {
          if (cachedActivePowerScaleBp === undefined) {
            try {
              const rawScale: unknown = activeMember.powerScaleBp;
              if (rawScale === undefined) {
                cachedActivePowerScaleBp = 10000;
              } else if (typeof rawScale === 'number') {
                cachedActivePowerScaleBp =
                  Number.isFinite(rawScale) && rawScale > 0
                    ? clampCoachInt(rawScale, 1, 100000)
                    : 10000;
              } else {
                cachedActivePowerScaleBp = null;
              }
            } catch {
              cachedActivePowerScaleBp = null;
            }
          }
          return cachedActivePowerScaleBp;
        };

        const primaryLivingFoe: CreatureInstance | undefined = (() => {
          let prefUid: string | null = null;
          try {
            const rawTargetUid: unknown = bindingView?.targetInstanceId;
            if (typeof rawTargetUid === 'string' && rawTargetUid.length > 0) {
              prefUid = rawTargetUid;
            }
          } catch {
            prefUid = null;
          }
          if (prefUid !== null) {
            for (let i = 0; i < livingEnemies.length; i += 1) {
              if (livingEnemyUids[i] === prefUid) {
                return livingEnemies[i];
              }
            }
          }
          let pactUid: string | null = null;
          try {
            const rawPactUid: unknown = state.battle.pactTargetUid;
            if (typeof rawPactUid === 'string' && rawPactUid.length > 0) {
              pactUid = rawPactUid;
            }
          } catch {
            pactUid = null;
          }
          if (pactUid !== null) {
            for (let i = 0; i < livingEnemies.length; i += 1) {
              if (livingEnemyUids[i] === pactUid) {
                return livingEnemies[i];
              }
            }
          }
          return livingEnemies[0] ?? boss;
        })();

        let cachedFirstLivingBackFoe: CreatureInstance | null | undefined;
        let cachedFirstLivingFrontFoe: CreatureInstance | null | undefined;
        const resolveSingleSkillTarget = (
          rowTarget: unknown,
        ): CreatureInstance | undefined => {
          if (!hasManualTargetSelection) {
            if (rowTarget === 'back') {
              if (cachedFirstLivingBackFoe === undefined) {
                let found: CreatureInstance | null = null;
                for (let i = 0; i < livingEnemies.length; i += 1) {
                  const enemy = livingEnemies[i]!;
                  try {
                    if (enemy.row === 'back') {
                      found = enemy;
                      break;
                    }
                  } catch {
                    continue;
                  }
                }
                cachedFirstLivingBackFoe = found;
              }
              if (cachedFirstLivingBackFoe !== null) {
                return cachedFirstLivingBackFoe;
              }
            } else if (rowTarget === 'front') {
              if (cachedFirstLivingFrontFoe === undefined) {
                let found: CreatureInstance | null = null;
                for (let i = 0; i < livingEnemies.length; i += 1) {
                  const enemy = livingEnemies[i]!;
                  try {
                    if (enemy.row === 'front') {
                      found = enemy;
                      break;
                    }
                  } catch {
                    continue;
                  }
                }
                cachedFirstLivingFrontFoe = found;
              }
              if (cachedFirstLivingFrontFoe !== null) {
                return cachedFirstLivingFrontFoe;
              }
            } else if (rowTarget === undefined) {
              return livingEnemies[0] ?? primaryLivingFoe;
            }
          }
          return primaryLivingFoe;
        };

        const safeStartHp = clampCoachInt(activeMemberHp, 0, MAX_COACH_SUPPORT_VALUE);

        // Pre-scan active unit's `on_turn_end` defensive passives (mirrors combat.ts:3433-3675:
        // corrode DoT runs first -> if still alive, on_turn_end passives grant heal/shield -> pending_echo fires).
        let onTurnEndPassiveDefs: SkillDef[] | null = null;
        const effectiveSkillIdsP6 =
          skillByIdGlobal !== null ? coachCache.getUnitEffectiveSkillIds(activeMember) : null;
        if (skillByIdGlobal !== null && effectiveSkillIdsP6 !== null) {
          const maxP6Scan = Math.min(effectiveSkillIdsP6.length, MAX_COACH_ARRAY_SCAN);
          for (let sIdx = 0; sIdx < maxP6Scan; sIdx += 1) {
            const rawSid = effectiveSkillIdsP6[sIdx];
            if (typeof rawSid !== 'string') continue;
            const sid = rawSid.trim();
            if (sid.length === 0) continue;
            const pDef = skillByIdGlobal.get(sid);
            if (pDef === undefined) continue;
            let pTrigger: unknown;
            try {
              pTrigger = pDef.trigger;
            } catch {
              continue;
            }
            if (pTrigger === 'on_turn_end') {
              if (onTurnEndPassiveDefs === null) {
                onTurnEndPassiveDefs = [pDef];
              } else {
                onTurnEndPassiveDefs.push(pDef);
              }
            }
          }
        }

        const applyActiveOnTurnEndPassives = (
          hpAfterCorrode: number,
          shieldAfterCorrode: number,
          postCastCharge?: number | null,
          postCastChargeLock?: number,
        ): {
          readonly hp: number;
          readonly shield: number;
          readonly grantedDefense: boolean;
          readonly passiveHealGained: number;
          readonly passiveShieldGained: number;
        } => {
          if (onTurnEndPassiveDefs === null || hpAfterCorrode <= 0) {
            return {
              hp: hpAfterCorrode,
              shield: shieldAfterCorrode,
              grantedDefense: false,
              passiveHealGained: 0,
              passiveShieldGained: 0,
            };
          }
          const scaleBp = getActivePowerScaleBpSafe();
          if (scaleBp === null) {
            return {
              hp: hpAfterCorrode,
              shield: shieldAfterCorrode,
              grantedDefense: false,
              passiveHealGained: 0,
              passiveShieldGained: 0,
            };
          }
          const maxHp = getActiveMemberMaxHp();
          const safeMaxHp =
            maxHp !== null && maxHp > 0 ? clampCoachInt(maxHp, 1, MAX_COACH_SUPPORT_VALUE) : 0;
          let curHp = hpAfterCorrode;
          let curShield = shieldAfterCorrode;
          let grantedDefense = false;
          let passiveHealGained = 0;
          let passiveShieldGained = 0;
          let curCharge = postCastCharge !== undefined ? postCastCharge : getActiveChargeSafe();
          let curChargeLock =
            postCastChargeLock !== undefined
              ? postCastChargeLock
              : readStatusStacksP6(activeMember, 'charge_lock');
          for (let pIdx = 0; pIdx < onTurnEndPassiveDefs.length; pIdx += 1) {
            if (curHp <= 0) break;
            const pDef = onTurnEndPassiveDefs[pIdx]!;
            let rawPEffs: unknown;
            let rawPChargeGain: unknown;
            try {
              rawPEffs = pDef.effects;
              rawPChargeGain = pDef.chargeGain;
            } catch {
              continue;
            }
            if (!isSafeArray(rawPEffs)) continue;
            const pEffLen = readSafeArrayLen(rawPEffs);
            if (pEffLen === null || pEffLen === 0) continue;
            let pCostSnap: SkillCostSnapshot | undefined | null = null;
            try {
              pCostSnap = getBossCostSnapshot(pDef);
            } catch {
              continue;
            }
            let pHpCost = 0;
            if (pCostSnap !== undefined && pCostSnap.amount > 0) {
              if (
                pCostSnap.type === 'charge' ||
                (pCostSnap.type === 'stacks' &&
                  (pCostSnap.statusId.length === 0 || pCostSnap.from === undefined))
              ) {
                const need = Math.min(100, pCostSnap.amount);
                if (curCharge === null || curCharge < need) continue;
                curCharge = Math.max(0, Math.floor(curCharge) - need);
              } else if (pCostSnap.type === 'hp_pct') {
                if (safeMaxHp <= 0) continue;
                const bp = clampCoachInt(pCostSnap.amount, 0, 10000);
                pHpCost = Math.max(1, Math.floor((safeMaxHp * bp) / 10000));
                if (curHp <= pHpCost) continue;
              } else if (pCostSnap.type === 'stacks') {
                const holder =
                  pCostSnap.from === 'self' ? activeMember : livingEnemies[0] ?? boss;
                if (readStatusStacksP6(holder, pCostSnap.statusId) < pCostSnap.amount) continue;
              }
            }
            if (pHpCost > 0) {
              curHp = Math.max(1, curHp - pHpCost);
            }
            const maxPEffs = Math.min(pEffLen, MAX_COACH_ARRAY_SCAN);
            for (let ei = 0; ei < maxPEffs; ei += 1) {
              let hasOwn = false;
              try {
                hasOwn = Object.prototype.hasOwnProperty.call(rawPEffs, ei);
              } catch {
                break;
              }
              if (!hasOwn) continue;
              let rawEf: unknown;
              try {
                rawEf = rawPEffs[ei];
              } catch {
                break;
              }
              if (rawEf === null || typeof rawEf !== 'object' || isSafeArray(rawEf)) continue;
              const efRec = rawEf as Record<string, unknown>;
              let efKind: unknown;
              let efPower: unknown;
              let efAmount: unknown;
              let efStatusId: unknown;
              let efTarget: unknown;
              let efStacks: unknown;
              try {
                efKind = efRec['kind'];
                if (efKind === 'heal' || efKind === 'shield') {
                  efPower = efRec['power'];
                } else if (efKind === 'gain_charge') {
                  efAmount = efRec['amount'];
                } else if (efKind === 'apply_status') {
                  efStatusId = efRec['statusId'];
                  efTarget = efRec['target'];
                  efStacks = efRec['stacks'];
                }
              } catch {
                break;
              }
              if (
                efKind === 'heal' &&
                typeof efPower === 'number' &&
                Number.isFinite(efPower) &&
                efPower > 0 &&
                safeMaxHp > 0
              ) {
                const amt = scaleSupportAmountForCoach(scaleBp, efPower);
                const healed = curHp < safeMaxHp ? Math.min(safeMaxHp - curHp, amt) : 0;
                if (healed > 0) {
                  curHp += healed;
                  passiveHealGained += healed;
                  grantedDefense = true;
                }
              } else if (
                efKind === 'shield' &&
                typeof efPower === 'number' &&
                Number.isFinite(efPower) &&
                efPower > 0
              ) {
                const amt = scaleSupportAmountForCoach(scaleBp, efPower);
                const nextShield = Math.min(MAX_COACH_SUPPORT_VALUE, curShield + amt);
                if (nextShield > curShield) {
                  passiveShieldGained += nextShield - curShield;
                  curShield = nextShield;
                  grantedDefense = true;
                }
              } else if (
                efKind === 'gain_charge' &&
                curHp > 0 &&
                curChargeLock === 0 &&
                curCharge !== null
              ) {
                const maxCh = getActiveMaxChargeSafe();
                if (maxCh !== null) {
                  const gain =
                    typeof efAmount === 'number' && Number.isFinite(efAmount)
                      ? clampCoachInt(efAmount, 1, 10)
                      : 1;
                  curCharge = Math.min(
                    maxCh,
                    clampCoachInt(curCharge, 0, MAX_COACH_SUPPORT_VALUE) + gain,
                  );
                }
              } else if (
                efKind === 'apply_status' &&
                efStatusId === 'charge_lock' &&
                (efTarget === 'self' || efTarget === 'ally_all') &&
                typeof efStacks === 'number' &&
                Number.isFinite(efStacks) &&
                efStacks > 0
              ) {
                curChargeLock = Math.min(99, curChargeLock + Math.floor(efStacks));
              }
            }
            // Mirror src/sim/battle/passives.ts:487-504: explicit `pDef.chargeGain` (clamped 0..10).
            const explicitPChargeGain =
              typeof rawPChargeGain === 'number' &&
              Number.isFinite(rawPChargeGain) &&
              rawPChargeGain > 0
                ? Math.min(10, Math.floor(rawPChargeGain))
                : 0;
            if (
              explicitPChargeGain > 0 &&
              curHp > 0 &&
              curChargeLock === 0 &&
              curCharge !== null
            ) {
              const maxCh = getActiveMaxChargeSafe();
              if (maxCh !== null) {
                curCharge = Math.min(
                  maxCh,
                  clampCoachInt(curCharge, 0, MAX_COACH_SUPPORT_VALUE) + explicitPChargeGain,
                );
              }
            }
          }
          return {
            hp: curHp,
            shield: curShield,
            grantedDefense,
            passiveHealGained,
            passiveShieldGained,
          };
        };

        const baseShieldForEot = getActiveShieldSafe() ?? 0;
        const canUseTwoPhaseEot =
          !dmgCorrupted &&
          !corrodeFieldCorrupted &&
          !echoFieldCorrupted &&
          survivalThresholdRaw !== null &&
          Number.isFinite(survivalThresholdRaw) &&
          survivalThresholdRaw <= MAX_COACH_SUPPORT_VALUE &&
          corrodeDmg + echoDmg + passiveDmg > 0;
        const rawTotalRounded = hasValidTotalDmg ? Math.round(rawTotalDmg as number) : 0;
        const rawNetRounded = hasDirectNetHpDmg ? Math.round(rawNetHpDmg as number) : 0;
        const eotDefenseMeta = canUseTwoPhaseEot ? readEotWarningDefenseMeta(eotRecord) : undefined;
        const hasExplicitPhase3Meta = eotDefenseMeta !== undefined;
        const phase3StepsFromMeta = eotDefenseMeta?.phase3Steps;
        const effectiveTotalForTwoPhase = canUseTwoPhaseEot
          ? Math.max(
              corrodeDmg + echoDmg + passiveDmg,
              rawTotalRounded,
              !hasExplicitPhase3Meta && hasDirectNetHpDmg ? rawNetRounded + baseShieldForEot : 0,
            )
          : 0;
        const hasPiercedEotPassive =
          canUseTwoPhaseEot &&
          !hasExplicitPhase3Meta &&
          passiveDmg > 0 &&
          hasDirectNetHpDmg &&
          hasValidTotalDmg &&
          baseShieldForEot > 0 &&
          rawNetRounded + baseShieldForEot > rawTotalRounded;
        const phase3PierceDmg = hasExplicitPhase3Meta
          ? Math.max(
              0,
              Math.min(MAX_COACH_SUPPORT_VALUE, Math.round(eotDefenseMeta.piercedPassiveDamage)),
            )
          : hasPiercedEotPassive
            ? rawNetRounded
            : 0;
        const phase3BaseDmg = hasExplicitPhase3Meta
          ? Math.max(0, effectiveTotalForTwoPhase - corrodeDmg - phase3PierceDmg)
          : hasPiercedEotPassive
            ? Math.max(0, Math.max(0, rawTotalRounded - rawNetRounded) - corrodeDmg)
            : Math.max(echoDmg, effectiveTotalForTwoPhase - corrodeDmg);

        const simSurvivesTwoPhaseEot = (
          startHp: number,
          startShield: number,
          addedSelfCorrode: number,
          postCastCharge?: number | null,
          postCastChargeLock?: number,
        ): {
          readonly survived: boolean;
          readonly passiveGrantedDefense: boolean;
          readonly passiveHealGained: number;
          readonly passiveShieldGained: number;
        } => {
          if (startHp <= 0) {
            return {
              survived: false,
              passiveGrantedDefense: false,
              passiveHealGained: 0,
              passiveShieldGained: 0,
            };
          }
          let extraCorrodeDmg = 0;
          if (addedSelfCorrode > 0) {
            const baseCorrodeStacks = readStatusStacksP6(activeMember, 'corrode');
            extraCorrodeDmg =
              computeCorrodeDotPlayerForCoach(baseCorrodeStacks + addedSelfCorrode) -
              computeCorrodeDotPlayerForCoach(baseCorrodeStacks);
          }
          const phase1Corrode = corrodeDmg + Math.max(0, extraCorrodeDmg);
          const blocked1 = Math.min(startShield, phase1Corrode);
          const shield1 = startShield - blocked1;
          const hp1 = startHp - (phase1Corrode - blocked1);
          if (hp1 <= 0) {
            return {
              survived: false,
              passiveGrantedDefense: false,
              passiveHealGained: 0,
              passiveShieldGained: 0,
            };
          }
          const afterPassive = applyActiveOnTurnEndPassives(
            hp1,
            shield1,
            postCastCharge,
            postCastChargeLock,
          );
          let hp3 = afterPassive.hp;
          let sh3 = afterPassive.shield;
          if (phase3StepsFromMeta !== undefined && phase3StepsFromMeta.length >= 2) {
            for (let si = 0; si + 1 < phase3StepsFromMeta.length; si += 2) {
              const stepKind = phase3StepsFromMeta[si]!;
              const stepAmt = phase3StepsFromMeta[si + 1]!;
              if (stepKind === 0) {
                const blockedStep = Math.min(sh3, stepAmt);
                sh3 -= blockedStep;
                hp3 -= stepAmt - blockedStep;
              } else if (stepKind === 1) {
                hp3 -= stepAmt;
              } else if (stepKind === 2) {
                sh3 = Math.max(0, sh3 - stepAmt);
              } else if (stepKind === 3) {
                sh3 = 0;
              }
              if (hp3 <= 0) {
                break;
              }
            }
          } else {
            const blocked3 = Math.min(sh3, phase3BaseDmg);
            hp3 = hp3 - (phase3BaseDmg - blocked3) - phase3PierceDmg;
          }
          return {
            survived: hp3 > 0,
            passiveGrantedDefense: afterPassive.grantedDefense,
            passiveHealGained: afterPassive.passiveHealGained,
            passiveShieldGained: afterPassive.passiveShieldGained,
          };
        };

        // [F2] If active unit's own affordable `on_turn_end` defensive passive (e.g. `seal_rebound`)
        // already makes the active unit survive real 2-phase EoT, suppress the false-positive alarm.
        if (canUseTwoPhaseEot && onTurnEndPassiveDefs !== null) {
          const baselineCheck = simSurvivesTwoPhaseEot(safeStartHp, baseShieldForEot, 0);
          if (baselineCheck.passiveGrantedDefense && baselineCheck.survived) {
            return null;
          }
        }

        const survivesEotCheck = (
          postHp: number,
          gainedShield: number,
          netEffectiveGain: number,
          addedSelfCorrode = 0,
          postCastCharge?: number | null,
          postCastChargeLock?: number,
        ): boolean => {
          if (netEffectiveGain <= 0 || postHp <= 0) {
            return false;
          }
          if (survivalThresholdRaw === null) {
            return addedSelfCorrode === 0;
          }
          if (!Number.isFinite(survivalThresholdRaw)) {
            return false;
          }
          if (canUseTwoPhaseEot) {
            const postShield = Math.min(MAX_COACH_SUPPORT_VALUE, baseShieldForEot + gainedShield);
            return simSurvivesTwoPhaseEot(
              postHp,
              postShield,
              addedSelfCorrode,
              postCastCharge,
              postCastChargeLock,
            ).survived;
          }
          let extraCorrodeDmg = 0;
          if (addedSelfCorrode > 0) {
            const baseCorrodeStacks = readStatusStacksP6(activeMember, 'corrode');
            extraCorrodeDmg = Math.max(
              0,
              computeCorrodeDotPlayerForCoach(baseCorrodeStacks + addedSelfCorrode) -
                computeCorrodeDotPlayerForCoach(baseCorrodeStacks),
            );
          }
          if (!thresholdUsesTotal) {
            return postHp + gainedShield > survivalThresholdRaw + extraCorrodeDmg;
          }
          return (
            postHp + Math.min(MAX_COACH_SUPPORT_VALUE, baseShieldForEot + gainedShield) >
            survivalThresholdRaw + extraCorrodeDmg
          );
        };

        const hasPositiveFoeShield = (foe: CreatureInstance | undefined): -1 | 0 | 1 => {
          if (foe == null) {
            return 0;
          }
          try {
            const rawSh: unknown = foe.shield;
            if (rawSh === Number.POSITIVE_INFINITY) {
              return 1;
            }
            return typeof rawSh === 'number' && Number.isFinite(rawSh) && Math.floor(rawSh) > 0
              ? 1
              : 0;
          } catch {
            return -1;
          }
        };

        interface ReadySurvivalSkill {
          readonly keyHint: (typeof ACTIVE_SKILL_KEY_HINTS)[number];
          readonly skillName: string;
          readonly hasHeal: boolean;
          readonly hasShield: boolean;
          readonly netDefenseScore: number;
        }
        let bestSurvivalSkill: ReadySurvivalSkill | null = null;

        if (skillByIdGlobal !== null && effectiveSkillIdsP6 !== null) {
          const maxSkillScan = Math.min(effectiveSkillIdsP6.length, MAX_COACH_ARRAY_SCAN);
          let activeSlotIdx = 0;
          for (let sIdx = 0; sIdx < maxSkillScan; sIdx += 1) {
            const rawSid = effectiveSkillIdsP6[sIdx];
            if (typeof rawSid !== 'string') {
              continue;
            }
            const sid = rawSid.trim();
            if (sid.length === 0) {
              continue;
            }
            const def = skillByIdGlobal.get(sid);
            if (def !== undefined) {
              let defTrigger: unknown = undefined;
              try {
                defTrigger = def.trigger;
              } catch {
                continue;
              }
              if (defTrigger !== 'active') {
                continue;
              }
            }
            if (activeSlotIdx >= ACTIVE_SKILL_KEY_HINTS.length) {
              break;
            }
            const slotIdxNow = activeSlotIdx;
            activeSlotIdx += 1;
            if (def === undefined) {
              continue;
            }
            const slotSnap = findSlotSnap(sid);
            if (slotSnap !== undefined && slotSnap.cooldownRemaining > 0) {
              continue;
            }
            if (isSkillOnBattleCooldown(sid)) {
              continue;
            }

            let costSnap: SkillCostSnapshot | undefined | null = null;
            try {
              costSnap = getBossCostSnapshot(def);
            } catch {
              costSnap = null;
            }
            if (costSnap === null) {
              continue;
            }
            if (slotSnap !== undefined && slotSnap.castableFalse) {
              const isReevaluatedTargetStackBlock =
                costSnap !== undefined &&
                costSnap.type === 'stacks' &&
                costSnap.from === 'target' &&
                costSnap.statusId.length > 0 &&
                slotSnap.blockedReason.startsWith('需目标「');
              if (!isReevaluatedTargetStackBlock) {
                continue;
              }
            }

            let defTarget: unknown = undefined;
            let defRowTarget: unknown = undefined;
            let defElement: unknown = undefined;
            let defChargeGain: unknown = undefined;
            try {
              defTarget = def.target;
              defRowTarget = def.rowTarget;
              defElement = def.element;
              defChargeGain = def.chargeGain;
            } catch {
              continue;
            }
            const normalizedRowTarget =
              defRowTarget === 'front' || defRowTarget === 'back' ? defRowTarget : undefined;

            let hpCost = 0;
            let chargeCost = 0;
            let costAffordable = true;
            if (costSnap !== undefined && costSnap.amount > 0) {
              switch (costSnap.type) {
                case 'none':
                case 'cooldown':
                  break;
                case 'charge': {
                  const charge = getActiveChargeSafe();
                  costAffordable = charge !== null && charge >= costSnap.amount;
                  chargeCost = costSnap.amount;
                  break;
                }
                case 'stacks': {
                  if (costSnap.statusId.length > 0 && costSnap.from !== undefined) {
                    const holder =
                      costSnap.from === 'self'
                        ? activeMember
                        : resolveSingleSkillTarget(normalizedRowTarget);
                    costAffordable =
                      readStatusStacksP6(holder, costSnap.statusId) >= costSnap.amount;
                  } else {
                    const charge = getActiveChargeSafe();
                    costAffordable = charge !== null && charge >= costSnap.amount;
                    chargeCost = costSnap.amount;
                  }
                  break;
                }
                case 'hp_pct': {
                  const maxHp = getActiveMemberMaxHp();
                  if (maxHp === null || maxHp <= 0 || safeStartHp <= 0) {
                    costAffordable = false;
                    break;
                  }
                  const safeMaxHp = clampCoachInt(maxHp, 1, MAX_COACH_SUPPORT_VALUE);
                  const clampedBp = clampCoachInt(costSnap.amount, 0, 10000);
                  const rawCost = Math.max(1, Math.floor((safeMaxHp * clampedBp) / 10000));
                  let deltaBp: number | null = 0;
                  try {
                    deltaBp = computeSelfHpCostDeltaBpForCoach(
                      activeMember,
                      isValidElementId(defElement) ? defElement : getActiveMemberElement(),
                      readSafeTriggeredOnceKeysOrFailed(state.battle),
                      safeRelicsForCache,
                      content,
                      readSafeRelicSynergyMode(state),
                      getActiveMemberClan(),
                      true,
                      coachCache.getActiveRelicIds(),
                    );
                  } catch {
                    costAffordable = false;
                    break;
                  }
                  if (deltaBp === null) {
                    costAffordable = false;
                    break;
                  }
                  hpCost =
                    deltaBp === 0
                      ? rawCost
                      : Math.max(1, Math.floor((rawCost * (10000 + deltaBp) + 5000) / 10000));
                  costAffordable = Number.isFinite(hpCost) && safeStartHp > hpCost;
                  break;
                }
                default:
                  break;
              }
            }
            if (!costAffordable) {
              continue;
            }

            let simHp = hpCost > 0 ? Math.max(1, safeStartHp - hpCost) : safeStartHp;
            const actualHpCost = safeStartHp - simHp;
            const startCharge = getActiveChargeSafe();
            let simCharge: number | null =
              startCharge !== null
                ? chargeCost > 0
                  ? Math.max(0, startCharge - chargeCost)
                  : startCharge
                : null;
            let postCastChargeLock = readStatusStacksP6(activeMember, 'charge_lock');
            let totalHealGained = 0;
            let totalShieldGained = 0;
            let addedSelfCorrodeStacks = 0;
            let skillHitsLivingFoe = false;

            let rawEffects: unknown = undefined;
            try {
              rawEffects = def.effects;
            } catch {
              continue;
            }
            const rawEffectsArr: readonly unknown[] | null = isSafeArray(rawEffects)
              ? rawEffects
              : null;
            const effectsLen = rawEffectsArr !== null ? readSafeArrayLen(rawEffectsArr) : 0;
            if (rawEffectsArr !== null && effectsLen === null) {
              continue;
            }
            if (rawEffectsArr !== null && effectsLen !== null && effectsLen > 0) {
              COACH_SEEN_SCOPED_CORRODE_ONCE_KEYS.length = 0;
              const maxEffects = Math.min(effectsLen, MAX_COACH_ARRAY_SCAN);
              let effectsValid = true;
              let simShield: number | null = null;
              let detonatedOverrides:
                | Array<{ readonly unit: CreatureInstance; readonly statusId: string; remaining: number }>
                | null = null;
              const readLiveDetonateStacks = (
                holder: CreatureInstance | undefined,
                statusId: string,
              ): number => {
                if (holder == null) {
                  return 0;
                }
                if (detonatedOverrides !== null) {
                  for (let dIdx = 0; dIdx < detonatedOverrides.length; dIdx += 1) {
                    const ov = detonatedOverrides[dIdx]!;
                    if (ov.unit === holder && ov.statusId === statusId) {
                      return ov.remaining;
                    }
                  }
                }
                return readStatusStacksP6(holder, statusId);
              };
              const recordDetonateConsume = (
                holder: CreatureInstance,
                statusId: string,
                remaining: number,
              ): void => {
                if (detonatedOverrides === null) {
                  detonatedOverrides = [{ unit: holder, statusId, remaining }];
                  return;
                }
                for (let dIdx = 0; dIdx < detonatedOverrides.length; dIdx += 1) {
                  const ov = detonatedOverrides[dIdx]!;
                  if (ov.unit === holder && ov.statusId === statusId) {
                    ov.remaining = remaining;
                    return;
                  }
                }
                detonatedOverrides.push({ unit: holder, statusId, remaining });
              };
              for (let eIdx = 0; eIdx < maxEffects; eIdx += 1) {
                let hasOwn = false;
                try {
                  hasOwn = Object.prototype.hasOwnProperty.call(rawEffectsArr, eIdx);
                } catch {
                  effectsValid = false;
                  break;
                }
                if (!hasOwn) {
                  continue;
                }
                let rawEf: unknown = undefined;
                try {
                  rawEf = rawEffectsArr[eIdx];
                } catch {
                  effectsValid = false;
                  break;
                }
                if (rawEf === null || typeof rawEf !== 'object' || isSafeArray(rawEf)) {
                  continue;
                }
                const efRec = rawEf as Record<string, unknown>;
                let efKind: unknown = undefined;
                try {
                  efKind = efRec['kind'];
                } catch {
                  effectsValid = false;
                  break;
                }
                if (efKind === 'heal') {
                  let rawPower: unknown = undefined;
                  try {
                    rawPower = efRec['power'];
                  } catch {
                    effectsValid = false;
                    break;
                  }
                  if (typeof rawPower === 'number' && Number.isFinite(rawPower) && rawPower > 0) {
                    const scaleBp = getActivePowerScaleBpSafe();
                    if (scaleBp === null) {
                      effectsValid = false;
                      break;
                    }
                    const maxHp = getActiveMemberMaxHp();
                    if (maxHp !== null && maxHp > 0) {
                      const safeMaxHp = clampCoachInt(maxHp, 1, MAX_COACH_SUPPORT_VALUE);
                      const amount = scaleSupportAmountForCoach(scaleBp, rawPower);
                      const healed = simHp < safeMaxHp ? Math.min(safeMaxHp - simHp, amount) : 0;
                      simHp += healed;
                      totalHealGained += healed;
                    }
                  }
                } else if (efKind === 'shield') {
                  let rawPower: unknown = undefined;
                  try {
                    rawPower = efRec['power'];
                  } catch {
                    effectsValid = false;
                    break;
                  }
                  if (typeof rawPower === 'number' && Number.isFinite(rawPower) && rawPower > 0) {
                    const scaleBp = getActivePowerScaleBpSafe();
                    const curShield = simShield !== null ? simShield : getActiveShieldSafe();
                    if (scaleBp === null || curShield === null) {
                      effectsValid = false;
                      break;
                    }
                    const amount = scaleSupportAmountForCoach(scaleBp, rawPower);
                    const nextShield = Math.min(MAX_COACH_SUPPORT_VALUE, curShield + amount);
                    totalShieldGained += nextShield - curShield;
                    simShield = nextShield;
                  }
                } else if (efKind === 'damage') {
                  let rawPower: unknown = undefined;
                  try {
                    rawPower = efRec['power'];
                  } catch {
                    effectsValid = false;
                    break;
                  }
                  if (
                    livingEnemies.length > 0 &&
                    (rawPower === undefined ||
                      (typeof rawPower === 'number' && Number.isFinite(rawPower) && rawPower > 0))
                  ) {
                    skillHitsLivingFoe = true;
                  }
                } else if (efKind === 'strip_shield') {
                  let rawPower: unknown = undefined;
                  try {
                    rawPower = efRec['power'];
                  } catch {
                    effectsValid = false;
                    break;
                  }
                  if (
                    livingEnemies.length > 0 &&
                    (rawPower === undefined ||
                      (typeof rawPower === 'number' && Number.isFinite(rawPower) && rawPower > 0))
                  ) {
                    if (defTarget === 'enemy_all') {
                      const maxFoes = Math.min(livingEnemies.length, MAX_COACH_ARRAY_SCAN);
                      for (let fIdx = 0; fIdx < maxFoes; fIdx += 1) {
                        const shState = hasPositiveFoeShield(livingEnemies[fIdx]);
                        if (shState < 0) {
                          effectsValid = false;
                          break;
                        }
                        if (shState > 0) {
                          skillHitsLivingFoe = true;
                        }
                      }
                      if (!effectsValid) {
                        break;
                      }
                    } else {
                      const shState = hasPositiveFoeShield(
                        resolveSingleSkillTarget(normalizedRowTarget),
                      );
                      if (shState < 0) {
                        effectsValid = false;
                        break;
                      }
                      if (shState > 0) {
                        skillHitsLivingFoe = true;
                      }
                    }
                  }
                } else if (efKind === 'gain_charge') {
                  let rawAmount: unknown = undefined;
                  try {
                    rawAmount = efRec['amount'];
                  } catch {
                    effectsValid = false;
                    break;
                  }
                  if (
                    simHp > 0 &&
                    simCharge !== null &&
                    readLiveDetonateStacks(activeMember, 'charge_lock') === 0
                  ) {
                    const maxCh = getActiveMaxChargeSafe();
                    if (maxCh !== null) {
                      const gain =
                        typeof rawAmount === 'number' && Number.isFinite(rawAmount)
                          ? clampCoachInt(rawAmount, 1, 10)
                          : 1;
                      const curCh = clampCoachInt(simCharge, 0, MAX_COACH_SUPPORT_VALUE);
                      simCharge = Math.min(maxCh, curCh + gain);
                    }
                  }
                } else if (efKind === 'apply_status') {
                  let rawStId: unknown = undefined;
                  let rawStacks: unknown = undefined;
                  let rawTarget: unknown = undefined;
                  try {
                    rawStId = efRec['statusId'];
                    rawStacks = efRec['stacks'];
                    rawTarget = efRec['target'];
                  } catch {
                    effectsValid = false;
                    break;
                  }
                  if (
                    typeof rawStId === 'string' &&
                    rawStId.length > 0 &&
                    typeof rawStacks === 'number' &&
                    Number.isFinite(rawStacks) &&
                    rawStacks > 0
                  ) {
                    const stCap = rawStId === 'weakness' ? MAX_COACH_WEAKNESS_STACKS : 99;
                    const addStacks = Math.min(stCap, Math.floor(rawStacks));
                    if (addStacks > 0) {
                      if (rawTarget === 'self' || rawTarget === 'ally_all') {
                        let finalAddStacks = addStacks;
                        if (rawStId === 'corrode') {
                          const activeRelicIdsForScoped = coachCache.getActiveRelicIds();
                          if (activeRelicIdsForScoped.length > 0) {
                            const scopedBonus = computeScopedSelfCorrodeBonusForCoach(
                              isValidElementId(defElement) ? defElement : getActiveMemberElement(),
                              readSafeTriggeredOnceKeysOrFailed(state.battle),
                              content,
                              getActiveMemberClan(),
                              activeRelicIdsForScoped,
                              COACH_SEEN_SCOPED_CORRODE_ONCE_KEYS,
                            );
                            if (scopedBonus < 0) {
                              effectsValid = false;
                              break;
                            }
                            if (scopedBonus > 0) {
                              finalAddStacks = clampCoachInt(
                                Math.floor(rawStacks) + scopedBonus,
                                1,
                                99,
                              );
                            }
                          }
                        }
                        const prev = readLiveDetonateStacks(activeMember, rawStId);
                        recordDetonateConsume(
                          activeMember,
                          rawStId,
                          Math.min(stCap, prev + finalAddStacks),
                        );
                        if (rawStId === 'corrode') {
                          addedSelfCorrodeStacks = Math.min(
                            99,
                            addedSelfCorrodeStacks + finalAddStacks,
                          );
                        }
                      } else if (rawTarget === 'enemy_all' || defTarget === 'enemy_all') {
                        const maxFoes = Math.min(livingEnemies.length, MAX_COACH_ARRAY_SCAN);
                        for (let fIdx = 0; fIdx < maxFoes; fIdx += 1) {
                          const foe = livingEnemies[fIdx]!;
                          const prev = readLiveDetonateStacks(foe, rawStId);
                          recordDetonateConsume(foe, rawStId, Math.min(stCap, prev + addStacks));
                        }
                      } else {
                        const targetFoe = resolveSingleSkillTarget(normalizedRowTarget);
                        if (targetFoe != null) {
                          const prev = readLiveDetonateStacks(targetFoe, rawStId);
                          recordDetonateConsume(targetFoe, rawStId, Math.min(stCap, prev + addStacks));
                        }
                      }
                    }
                  }
                } else if (efKind === 'detonate_status') {
                  let rawBonus: unknown = undefined;
                  let rawPps: unknown = undefined;
                  let rawStId: unknown = undefined;
                  let rawFrom: unknown = undefined;
                  let rawConsumeAll: unknown = undefined;
                  try {
                    rawBonus = efRec['bonusEffect'];
                    rawPps = efRec['powerPerStack'];
                    rawStId = efRec['statusId'];
                    rawFrom = efRec['from'];
                    rawConsumeAll = efRec['consumeAll'];
                  } catch {
                    effectsValid = false;
                    break;
                  }
                  if (
                    rawBonus !== 'shield' &&
                    livingEnemies.length > 0 &&
                    typeof rawPps === 'number' &&
                    Number.isFinite(rawPps) &&
                    rawPps > 0 &&
                    typeof rawStId === 'string' &&
                    rawStId.length > 0 &&
                    (rawFrom === 'self' || rawFrom === 'target')
                  ) {
                    const hasDetStacks =
                      rawFrom === 'self'
                        ? readLiveDetonateStacks(activeMember, rawStId) > 0
                        : defTarget === 'enemy_all'
                          ? livingEnemies.some((f) => readLiveDetonateStacks(f, rawStId) > 0)
                          : readLiveDetonateStacks(
                              resolveSingleSkillTarget(normalizedRowTarget),
                              rawStId,
                            ) > 0;
                    if (hasDetStacks) {
                      skillHitsLivingFoe = true;
                    }
                  }
                  if (
                    rawBonus === 'shield' &&
                    typeof rawPps === 'number' &&
                    Number.isFinite(rawPps) &&
                    rawPps > 0 &&
                    typeof rawStId === 'string' &&
                    rawStId.length > 0 &&
                    (rawFrom === 'self' || rawFrom === 'target')
                  ) {
                    const scaleBp = getActivePowerScaleBpSafe();
                    let curShield = simShield !== null ? simShield : getActiveShieldSafe();
                    if (scaleBp === null || curShield === null) {
                      effectsValid = false;
                      break;
                    }
                    const clampedPps = clampCoachInt(rawPps, 1, 10000);
                    const consumeAll = rawConsumeAll === true;
                    if (rawFrom === 'self') {
                      const availStacks = readLiveDetonateStacks(activeMember, rawStId);
                      if (availStacks > 0) {
                        recordDetonateConsume(
                          activeMember,
                          rawStId,
                          consumeAll ? 0 : Math.max(0, availStacks - 1),
                        );
                        const totalPower = clampCoachInt(
                          availStacks * clampedPps,
                          1,
                          MAX_COACH_SUPPORT_VALUE,
                        );
                        const scaled = scaleSupportAmountForCoach(scaleBp, totalPower);
                        const nextShield = Math.min(MAX_COACH_SUPPORT_VALUE, curShield + scaled);
                        totalShieldGained += nextShield - curShield;
                        curShield = nextShield;
                        simShield = nextShield;
                      }
                    } else if (defTarget === 'enemy_all') {
                      const maxFoes = Math.min(livingEnemies.length, MAX_COACH_ARRAY_SCAN);
                      for (let fIdx = 0; fIdx < maxFoes; fIdx += 1) {
                        const foe = livingEnemies[fIdx]!;
                        const availStacks = readLiveDetonateStacks(foe, rawStId);
                        if (availStacks > 0) {
                          recordDetonateConsume(
                            foe,
                            rawStId,
                            consumeAll ? 0 : Math.max(0, availStacks - 1),
                          );
                          const totalPower = clampCoachInt(
                            availStacks * clampedPps,
                            1,
                            MAX_COACH_SUPPORT_VALUE,
                          );
                          const scaled = scaleSupportAmountForCoach(scaleBp, totalPower);
                          const nextShield = Math.min(MAX_COACH_SUPPORT_VALUE, curShield + scaled);
                          totalShieldGained += nextShield - curShield;
                          curShield = nextShield;
                          simShield = nextShield;
                        }
                      }
                    } else {
                      const targetFoe = resolveSingleSkillTarget(normalizedRowTarget);
                      const availStacks = readLiveDetonateStacks(targetFoe, rawStId);
                      if (targetFoe != null && availStacks > 0) {
                        recordDetonateConsume(
                          targetFoe,
                          rawStId,
                          consumeAll ? 0 : Math.max(0, availStacks - 1),
                        );
                        const totalPower = clampCoachInt(
                          availStacks * clampedPps,
                          1,
                          MAX_COACH_SUPPORT_VALUE,
                        );
                        const scaled = scaleSupportAmountForCoach(scaleBp, totalPower);
                        const nextShield = Math.min(MAX_COACH_SUPPORT_VALUE, curShield + scaled);
                        totalShieldGained += nextShield - curShield;
                        curShield = nextShield;
                        simShield = nextShield;
                      }
                    }
                  }
                }
              }
              COACH_SEEN_SCOPED_CORRODE_ONCE_KEYS.length = 0;
              if (!effectsValid) {
                continue;
              }
              postCastChargeLock = readLiveDetonateStacks(activeMember, 'charge_lock');
            } else {
              let defEffect: unknown = undefined;
              let defPower: unknown = undefined;
              try {
                defEffect = def.effect;
                defPower = def.power;
              } catch {
                continue;
              }
              const isLegacyNonHit =
                defEffect === 'shield' ||
                defEffect === 'heal' ||
                defEffect === 'apply_weakness' ||
                (defEffect === 'apply_status' &&
                  !(
                    typeof defPower === 'number' &&
                    Number.isFinite(defPower) &&
                    Math.floor(defPower) > 0
                  ));
              if (!isLegacyNonHit && livingEnemies.length > 0) {
                skillHitsLivingFoe = true;
              } else if (
                typeof defPower === 'number' &&
                Number.isFinite(defPower) &&
                defPower > 0
              ) {
                const legacyAmt = clampCoachInt(defPower, 1, MAX_COACH_SUPPORT_VALUE);
                if (defEffect === 'heal') {
                  const maxHp = getActiveMemberMaxHp();
                  if (maxHp !== null && maxHp > 0) {
                    const safeMaxHp = clampCoachInt(maxHp, 1, MAX_COACH_SUPPORT_VALUE);
                    const healed = simHp < safeMaxHp ? Math.min(safeMaxHp - simHp, legacyAmt) : 0;
                    simHp += healed;
                    totalHealGained += healed;
                  }
                } else if (defEffect === 'shield') {
                  const curShield = getActiveShieldSafe();
                  if (curShield === null) {
                    continue;
                  }
                  const nextShield = Math.min(MAX_COACH_SUPPORT_VALUE, curShield + legacyAmt);
                  totalShieldGained += nextShield - curShield;
                }
              }
            }

            // Mirror combat.ts:360-379 + 2349: apply post-cast chargeGain (default +1 on `cost.type === 'none'`)
            const resolvedChargeGain =
              typeof defChargeGain === 'number' &&
              Number.isFinite(defChargeGain) &&
              defChargeGain >= 0
                ? Math.floor(defChargeGain)
                : costSnap === undefined || costSnap.type === 'none'
                  ? 1
                  : 0;
            if (
              simHp > 0 &&
              resolvedChargeGain > 0 &&
              postCastChargeLock === 0 &&
              simCharge !== null
            ) {
              const maxCh = getActiveMaxChargeSafe();
              if (maxCh !== null) {
                simCharge = Math.min(maxCh, simCharge + resolvedChargeGain);
              }
            }

            // [F5] Mirror combat.ts:2383 + relics.ts:1165-1230: apply active on_hit heal_hp_bp / drain_hp_bp
            // and unscoped self-corrode ops after skill effects whenever the skill records a living enemy hit.
            let relicDrainLoss = 0;
            if (skillHitsLivingFoe && simHp > 0) {
              const activeRelicIdsForHit = coachCache.getActiveRelicIds();
              if (activeRelicIdsForHit.length > 0) {
                const onHitOk = computeOnHitHpRelicBpForCoach(
                  isValidElementId(defElement) ? defElement : getActiveMemberElement(),
                  readSafeTriggeredOnceKeysOrFailed(state.battle),
                  content,
                  readSafeRelicSynergyMode(state),
                  getActiveMemberClan(),
                  activeRelicIdsForHit,
                  COACH_ON_HIT_HP_BP_OUT,
                );
                if (!onHitOk) {
                  continue;
                }
                const onHitHealBp = COACH_ON_HIT_HP_BP_OUT[0]!;
                const onHitDrainBp = COACH_ON_HIT_HP_BP_OUT[1]!;
                const onHitSelfCorrode = COACH_ON_HIT_HP_BP_OUT[2]!;
                if (onHitSelfCorrode > 0) {
                  addedSelfCorrodeStacks = Math.min(99, addedSelfCorrodeStacks + onHitSelfCorrode);
                }
                const maxHp = getActiveMemberMaxHp();
                if (maxHp !== null && maxHp > 0) {
                  const safeMaxHp = clampCoachInt(maxHp, 1, MAX_COACH_SUPPORT_VALUE);
                  if (onHitHealBp > 0 && simHp < safeMaxHp) {
                    const healAmt = Math.min(
                      safeMaxHp - simHp,
                      Math.max(1, Math.floor((safeMaxHp * onHitHealBp) / 10000)),
                    );
                    if (healAmt > 0) {
                      simHp += healAmt;
                      totalHealGained += healAmt;
                    }
                  }
                  if (onHitDrainBp > 0 && simHp > 1) {
                    const drainAmt = Math.max(1, Math.floor((safeMaxHp * onHitDrainBp) / 10000));
                    const nextHp = Math.max(1, simHp - drainAmt);
                    relicDrainLoss = simHp - nextHp;
                    simHp = nextHp;
                  }
                }
              }
            }

            let hasHeal = totalHealGained > 0;
            let hasShield = totalShieldGained > 0;
            let netEffectiveGain =
              totalHealGained + totalShieldGained - actualHpCost - relicDrainLoss;
            const chargeIncreasedByCast =
              canUseTwoPhaseEot &&
              onTurnEndPassiveDefs !== null &&
              simCharge !== null &&
              (startCharge === null || simCharge > startCharge);
            if (!hasHeal && !hasShield) {
              if (!chargeIncreasedByCast) {
                continue;
              }
              const unlockRes = simSurvivesTwoPhaseEot(
                simHp,
                baseShieldForEot,
                addedSelfCorrodeStacks,
                simCharge,
                postCastChargeLock,
              );
              if (!unlockRes.survived || !unlockRes.passiveGrantedDefense) {
                continue;
              }
              hasHeal = unlockRes.passiveHealGained > 0;
              hasShield = unlockRes.passiveShieldGained > 0;
              netEffectiveGain =
                unlockRes.passiveHealGained +
                unlockRes.passiveShieldGained -
                actualHpCost -
                relicDrainLoss;
              if (netEffectiveGain <= 0) {
                continue;
              }
            } else if (canUseTwoPhaseEot && onTurnEndPassiveDefs !== null) {
              const postShield = Math.min(
                MAX_COACH_SUPPORT_VALUE,
                baseShieldForEot + totalShieldGained,
              );
              const twoPhaseRes = simSurvivesTwoPhaseEot(
                simHp,
                postShield,
                addedSelfCorrodeStacks,
                simCharge,
                postCastChargeLock,
              );
              if (!twoPhaseRes.survived) {
                continue;
              }
              hasHeal = hasHeal || twoPhaseRes.passiveHealGained > 0;
              hasShield = hasShield || twoPhaseRes.passiveShieldGained > 0;
              netEffectiveGain +=
                twoPhaseRes.passiveHealGained + twoPhaseRes.passiveShieldGained;
              if (netEffectiveGain <= 0) {
                continue;
              }
            } else if (
              !survivesEotCheck(
                simHp,
                totalShieldGained,
                netEffectiveGain,
                addedSelfCorrodeStacks,
                simCharge,
                postCastChargeLock,
              )
            ) {
              continue;
            }

            const keyHint =
              slotSnap !== undefined
                ? slotSnap.keyHint
                : (ACTIVE_SKILL_KEY_HINTS[slotIdxNow] ?? 'J');
            const skillName = safeResolveSkillName(slotSnap?.name, def, sid);
            if (
              bestSurvivalSkill === null ||
              netEffectiveGain > bestSurvivalSkill.netDefenseScore
            ) {
              bestSurvivalSkill = {
                keyHint,
                skillName,
                hasHeal,
                hasShield,
                netDefenseScore: netEffectiveGain,
              };
            }
          }
        } else if (slotSnaps.length > 0) {
          for (let i = 0; i < slotSnaps.length; i += 1) {
            const snap = slotSnaps[i]!;
            if (snap.castableFalse || snap.cooldownRemaining > 0) {
              continue;
            }
            if (snap.id.length > 0 && isSkillOnBattleCooldown(snap.id)) {
              continue;
            }
            let hpCost = 0;
            const hpPctTagMatch =
              snap.costTag.match(/血-(\d+)%/) ?? snap.description.match(/自损\s*(\d+)%\s*最大气血/);
            if (hpPctTagMatch !== null) {
              const pct = Number(hpPctTagMatch[1]);
              const maxHp = getActiveMemberMaxHp();
              if (maxHp === null || maxHp <= 0 || !Number.isFinite(pct) || pct <= 0) {
                continue;
              }
              const safeMaxHp = clampCoachInt(maxHp, 1, MAX_COACH_SUPPORT_VALUE);
              hpCost = Math.max(1, Math.floor((safeMaxHp * Math.min(100, pct)) / 100));
              if (safeStartHp <= hpCost) {
                continue;
              }
            }
            let simHp = hpCost > 0 ? Math.max(1, safeStartHp - hpCost) : safeStartHp;
            const actualHpCost = safeStartHp - simHp;
            const summary = snap.effectSummary;
            const desc = snap.description;
            const healMatch = summary.match(/回血 \+(\d+)/);
            const shieldMatch = summary.match(/护盾 \+(\d+)/);
            let totalHealGained = 0;
            let totalShieldGained = 0;
            if (healMatch !== null) {
              const rawHeal = clampCoachInt(Number(healMatch[1]), 0, MAX_COACH_SUPPORT_VALUE);
              const maxHp = getActiveMemberMaxHp();
              if (maxHp !== null && maxHp > 0 && rawHeal > 0) {
                const safeMaxHp = clampCoachInt(maxHp, 1, MAX_COACH_SUPPORT_VALUE);
                const healed = simHp < safeMaxHp ? Math.min(safeMaxHp - simHp, rawHeal) : 0;
                simHp += healed;
                totalHealGained += healed;
              }
            }
            if (shieldMatch !== null) {
              const rawShield = clampCoachInt(Number(shieldMatch[1]), 0, MAX_COACH_SUPPORT_VALUE);
              const curShield = getActiveShieldSafe();
              if (curShield === null) {
                continue;
              }
              if (rawShield > 0) {
                const nextShield = Math.min(MAX_COACH_SUPPORT_VALUE, curShield + rawShield);
                totalShieldGained += nextShield - curShield;
              }
            }
            const hasKnownNumbers = healMatch !== null || shieldMatch !== null;
            if (hasKnownNumbers) {
              const hasHeal = totalHealGained > 0;
              const hasShield = totalShieldGained > 0;
              if (!hasHeal && !hasShield) {
                continue;
              }
              const netEffectiveGain = totalHealGained + totalShieldGained - actualHpCost;
              if (!survivesEotCheck(simHp, totalShieldGained, netEffectiveGain)) {
                continue;
              }
              const skillName = safeResolveSkillName(snap.name, undefined, snap.id);
              if (
                bestSurvivalSkill === null ||
                netEffectiveGain > bestSurvivalSkill.netDefenseScore
              ) {
                bestSurvivalSkill = {
                  keyHint: snap.keyHint,
                  skillName,
                  hasHeal,
                  hasShield,
                  netDefenseScore: netEffectiveGain,
                };
              }
            } else if (summary.length === 0 && survivalThresholdRaw === null) {
              const descHasHeal = /(?:自愈|回血|恢复.*气血|回复.*气血|各回\s*\d+\s*血)/.test(desc);
              const descHasShield =
                /(?:提供\s*\d+\s*点?护盾|自凝\s*\d+\s*点?护盾|自凝\s*\d+\s*盾|凝\s*\d+\s*点?护盾|化为护盾|炼成护盾|获得\s*\d+\s*点?护盾)/.test(
                  desc,
                );
              const maxHp = getActiveMemberMaxHp();
              const canHealAny = descHasHeal && maxHp !== null && simHp < maxHp;
              const canShieldAny = descHasShield && getActiveShieldSafe() !== null;
              if (!canHealAny && !canShieldAny) {
                continue;
              }
              const skillName = safeResolveSkillName(snap.name, undefined, snap.id);
              if (bestSurvivalSkill === null) {
                bestSurvivalSkill = {
                  keyHint: snap.keyHint,
                  skillName,
                  hasHeal: canHealAny,
                  hasShield: canShieldAny,
                  netDefenseScore: 1,
                };
              }
            }
          }
        }

        // 2. Find safest non-lethal living bench ally (prefer uncountered, fail-closed on throwing forecast/uid)
        interface SafeEotBench {
          readonly slot: number;
          readonly member: CreatureInstance;
          readonly view: UnitView | undefined;
        }
        let bestUncounteredBench: SafeEotBench | null = null;
        let firstCounteredBench: SafeEotBench | null = null;

        const isElementCounteredByLivingFoes = (defenderElement: ElementId): boolean => {
          const maxFoes = Math.min(livingEnemies.length, MAX_COACH_ARRAY_SCAN);
          for (let fIdx = 0; fIdx < maxFoes; fIdx += 1) {
            const foeEl = coachCache.getUnitElement(livingEnemies[fIdx]!);
            if (foeEl !== undefined && getWuXingAdvantageTarget(foeEl) === defenderElement) {
              return true;
            }
          }
          return false;
        };

        for (let idx = 0; idx < maxMembersScan; idx += 1) {
          if (idx === activePartyIndex) {
            continue;
          }
          let hasOwn = false;
          try {
            hasOwn = Object.prototype.hasOwnProperty.call(members, idx);
          } catch {
            continue;
          }
          if (!hasOwn) {
            continue;
          }
          let member: CreatureInstance | null | undefined = undefined;
          try {
            member = members[idx];
          } catch {
            continue;
          }
          if (member == null || typeof member !== 'object') {
            continue;
          }
          const benchHp = getMemberHpSafe(idx, member);
          if (benchHp === null || benchHp <= 0) {
            continue;
          }
          const benchUid = getMemberUidSafe(idx, member);
          if (benchUid === null) {
            continue;
          }
          let benchView: UnitView | undefined = undefined;
          try {
            benchView = findPartyUnitView(snapshot, member, idx, () => benchUid);
          } catch {
            continue;
          }
          if (isPartyUnitSwitchLethal(snapshot, member, benchView, benchUid, true)) {
            continue;
          }
          const benchEl = coachCache.getUnitElement(member);
          const countered =
            benchEl === undefined ? true : isElementCounteredByLivingFoes(benchEl);
          const candidate: SafeEotBench = { slot: idx + 1, member, view: benchView };
          if (!countered) {
            bestUncounteredBench = candidate;
            break;
          }
          if (firstCounteredBench === null) {
            firstCounteredBench = candidate;
          }
        }

        const safeBench = bestUncounteredBench ?? firstCounteredBench;
        const activeName = safeResolveUnitName(activeMember, activeViewGlobal);

        if (bestSurvivalSkill !== null) {
          const actionVerb =
            bestSurvivalSkill.hasHeal && bestSurvivalSkill.hasShield
              ? '回复叠盾'
              : bestSurvivalSkill.hasHeal
                ? '回复'
                : '叠盾';
          const safeBenchTail =
            safeBench !== null
              ? `，或按 [${safeBench.slot}] 切出「${safeResolveUnitName(safeBench.member, safeBench.view)}」换阵`
              : '';
          return {
            mode: 'battle_attack',
            stepTag: '回末危急',
            text: `「${activeName}」回合末将遭${sourceLabel}致死（${dmgClause}）：可先按 [${bestSurvivalSkill.keyHint}] 施放「${bestSurvivalSkill.skillName}」${actionVerb}稳线${safeBenchTail}！`,
            highlightAction: keyHintToHighlightAction(bestSurvivalSkill.keyHint),
          };
        }

        if (safeBench !== null) {
          const benchName = safeResolveUnitName(safeBench.member, safeBench.view);
          return {
            mode: 'battle_attack',
            stepTag: '回末危急',
            text: `「${activeName}」回合末将遭${sourceLabel}致死（${dmgClause}）：建议按 [${safeBench.slot}] 切出「${benchName}」换阵止损！`,
            highlightAction: null,
          };
        }

        return {
          mode: 'battle_attack',
          stepTag: '回末危急',
          text: `「${activeName}」回合末将遭${sourceLabel}致死（${dmgClause}），且暂无稳妥替补：尽力输出收尾或争取结契！`,
          highlightAction: null,
        };
      }
    }
  }

  return null;
}

function readNonNegativeInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0;
}

const MAX_RARE_BOND_CONDITION_LABEL_LEN = 36;

function stripWrappingParens(text: string): string {
  if (text.length < 2) {
    return text;
  }
  const open = text[0];
  const close = text[text.length - 1];
  if (!((open === '(' && close === ')') || (open === '（' && close === '）'))) {
    return text;
  }
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === open) {
      depth += 1;
    } else if (ch === close) {
      depth -= 1;
      if (depth === 0 && i < text.length - 1) {
        return text;
      }
    }
  }
  return depth === 0 ? text.slice(1, -1).trim() : text;
}

function sanitizeRareBondConditionLabel(raw: unknown): string {
  if (typeof raw !== 'string') {
    return '';
  }
  let cleaned = raw
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  for (let i = 0; i < 3 && cleaned.length > 0; i += 1) {
    const next = stripWrappingParens(cleaned)
      .replace(/^稀有结契条件\s*[:：]?\s*/, '')
      .trim();
    const unwrapped = stripWrappingParens(next);
    if (unwrapped === cleaned) {
      break;
    }
    cleaned = unwrapped;
  }
  if (
    cleaned.length === 0 ||
    cleaned.length > MAX_RARE_BOND_CONDITION_LABEL_LEN ||
    /^(?:undefined|null|nan)$/i.test(cleaned) ||
    /\b(?:undefined|NaN|null)\b/i.test(cleaned)
  ) {
    return '';
  }
  return cleaned;
}

function isTileExploredIfTracked(
  dungeon: RunState['dungeon'],
  x: number,
  y: number,
  width: number,
): boolean {
  let rawExplored: unknown;
  try {
    rawExplored = dungeon.explored;
  } catch {
    return false;
  }
  if (rawExplored === undefined || rawExplored === null) {
    return true;
  }
  let isArr = false;
  try {
    isArr = Array.isArray(rawExplored);
  } catch {
    return false;
  }
  if (!isArr) {
    return false;
  }
  const exploredLen = readSafeArrayLen(rawExplored as readonly unknown[]);
  if (exploredLen === null || width <= 0 || x < 0 || y < 0 || x >= width) {
    return false;
  }
  const idx = y * width + x;
  if (idx < 0 || idx >= exploredLen) {
    return false;
  }
  return readOwnArrayElement(rawExplored as readonly unknown[], idx) === true;
}

function isStairsDiscoveredAndUnlocked(
  state: RunState,
  snapshot: UiViewModel | null | undefined,
): boolean {
  let dungeon: RunState['dungeon'] | null | undefined;
  let stairsUnlocked: unknown;
  let snapStairsUnlocked: unknown;
  let snapStairsStatus: unknown;
  try {
    dungeon = state.dungeon;
    stairsUnlocked = dungeon?.stairsUnlocked;
    snapStairsUnlocked = snapshot?.dungeon?.stairsUnlocked;
    snapStairsStatus = snapshot?.dungeon?.floorTelemetry?.stairsStatus;
  } catch {
    return false;
  }
  if (
    dungeon == null ||
    stairsUnlocked !== true ||
    snapStairsUnlocked === false ||
    snapStairsStatus !== 'unlocked'
  ) {
    return false;
  }
  let rawWidth: unknown;
  let rawHeight: unknown;
  let stairsPos: RunState['dungeon']['stairsPos'] | null | undefined;
  let rawTiles: unknown;
  try {
    rawWidth = dungeon.width;
    rawHeight = dungeon.height;
    stairsPos = dungeon.stairsPos;
    rawTiles = stairsPos == null ? dungeon.tiles : undefined;
  } catch {
    return false;
  }
  const width =
    typeof rawWidth === 'number' && Number.isInteger(rawWidth) && rawWidth > 0 ? rawWidth : 0;
  const height =
    typeof rawHeight === 'number' && Number.isInteger(rawHeight) && rawHeight > 0 ? rawHeight : 0;
  if (width <= 0 || height <= 0) {
    return false;
  }
  if (stairsPos != null) {
    let sx: unknown;
    let sy: unknown;
    try {
      sx = stairsPos.x;
      sy = stairsPos.y;
    } catch {
      return false;
    }
    if (
      typeof sx !== 'number' ||
      typeof sy !== 'number' ||
      !Number.isInteger(sx) ||
      !Number.isInteger(sy) ||
      sx < 0 ||
      sy < 0 ||
      sx >= width ||
      sy >= height
    ) {
      return false;
    }
    return isTileExploredIfTracked(dungeon, sx, sy, width);
  }
  if (isSafeArray(rawTiles)) {
    const tilesArr = rawTiles as readonly unknown[];
    const tilesLen = readSafeArrayLen(tilesArr);
    if (tilesLen !== null) {
      const limit = Math.min(tilesLen, width * height, 16384);
      for (let idx = 0; idx < limit; idx += 1) {
        if (readOwnArrayElement(tilesArr, idx) !== 'stairs_down') {
          continue;
        }
        const tx = idx % width;
        const ty = Math.floor(idx / width);
        if (isTileExploredIfTracked(dungeon, tx, ty, width)) {
          return true;
        }
      }
    }
  }
  return false;
}

export function isStandingOnUnlockedStairs(
  state: RunState,
  snapshot: UiViewModel | null | undefined,
): boolean {
  let dungeon: RunState['dungeon'] | null | undefined;
  let stairsStatus: unknown;
  let stairsUnlocked: unknown;
  let snapStairsUnlocked: unknown;
  try {
    dungeon = state?.dungeon;
    stairsStatus = snapshot?.dungeon?.floorTelemetry?.stairsStatus;
    stairsUnlocked = dungeon?.stairsUnlocked;
    snapStairsUnlocked = snapshot?.dungeon?.stairsUnlocked;
  } catch {
    return false;
  }
  if (dungeon == null) {
    return false;
  }
  if (
    stairsUnlocked !== true ||
    snapStairsUnlocked === false ||
    stairsStatus === 'locked_boss' ||
    stairsStatus === 'undiscovered'
  ) {
    return false;
  }
  let px: unknown;
  let py: unknown;
  let rawWidth: unknown;
  let rawHeight: unknown;
  try {
    px = dungeon.playerPos?.x;
    py = dungeon.playerPos?.y;
    rawWidth = dungeon.width;
    rawHeight = dungeon.height;
  } catch {
    return false;
  }
  if (
    typeof px !== 'number' ||
    typeof py !== 'number' ||
    !Number.isInteger(px) ||
    !Number.isInteger(py) ||
    px < 0 ||
    py < 0
  ) {
    return false;
  }
  const width =
    typeof rawWidth === 'number' && Number.isInteger(rawWidth) && rawWidth > 0 ? rawWidth : 0;
  const height =
    typeof rawHeight === 'number' && Number.isInteger(rawHeight) && rawHeight > 0 ? rawHeight : 0;
  if (width <= 0 || height <= 0) {
    return false;
  }
  if (px >= width || py >= height) {
    return false;
  }
  if (!isTileExploredIfTracked(dungeon, px, py, width)) {
    return false;
  }
  let stairsPos: RunState['dungeon']['stairsPos'] | null | undefined;
  try {
    stairsPos = dungeon.stairsPos;
  } catch {
    return false;
  }
  if (stairsPos != null) {
    let sx: unknown;
    let sy: unknown;
    try {
      sx = stairsPos.x;
      sy = stairsPos.y;
    } catch {
      return false;
    }
    if (
      typeof sx === 'number' &&
      typeof sy === 'number' &&
      Number.isInteger(sx) &&
      Number.isInteger(sy)
    ) {
      return sx === px && sy === py;
    }
  }
  let rawTiles: unknown;
  try {
    rawTiles = dungeon.tiles;
  } catch {
    return false;
  }
  if (isSafeArray(rawTiles) && width > 0) {
    const tilesArr = rawTiles as readonly unknown[];
    const tilesLen = readSafeArrayLen(tilesArr);
    const idx = py * width + px;
    if (tilesLen !== null && idx >= 0 && idx < tilesLen) {
      return readOwnArrayElement(tilesArr, idx) === 'stairs_down';
    }
  }
  return false;
}

export function isNearUnlockedStairs(
  state: RunState,
  snapshot: UiViewModel | null | undefined,
  maxManhattanDist = 2,
): boolean {
  let dungeon: RunState['dungeon'] | null | undefined;
  let stairsUnlocked: unknown;
  let snapStairsUnlocked: unknown;
  let snapStairsStatus: unknown;
  try {
    dungeon = state?.dungeon;
    stairsUnlocked = dungeon?.stairsUnlocked;
    snapStairsUnlocked = snapshot?.dungeon?.stairsUnlocked;
    snapStairsStatus = snapshot?.dungeon?.floorTelemetry?.stairsStatus;
  } catch {
    return false;
  }
  if (dungeon == null) {
    return false;
  }
  if (
    stairsUnlocked !== true ||
    snapStairsUnlocked === false ||
    snapStairsStatus !== 'unlocked'
  ) {
    return false;
  }
  let px: unknown;
  let py: unknown;
  let sx: unknown;
  let sy: unknown;
  let rawWidth: unknown;
  let rawHeight: unknown;
  try {
    px = dungeon.playerPos?.x;
    py = dungeon.playerPos?.y;
    sx = dungeon.stairsPos?.x;
    sy = dungeon.stairsPos?.y;
    rawWidth = dungeon.width;
    rawHeight = dungeon.height;
  } catch {
    return false;
  }
  if (
    typeof px !== 'number' ||
    typeof py !== 'number' ||
    typeof sx !== 'number' ||
    typeof sy !== 'number' ||
    !Number.isInteger(px) ||
    !Number.isInteger(py) ||
    !Number.isInteger(sx) ||
    !Number.isInteger(sy) ||
    px < 0 ||
    py < 0 ||
    sx < 0 ||
    sy < 0
  ) {
    return false;
  }
  const width =
    typeof rawWidth === 'number' && Number.isInteger(rawWidth) && rawWidth > 0 ? rawWidth : 0;
  const height =
    typeof rawHeight === 'number' && Number.isInteger(rawHeight) && rawHeight > 0 ? rawHeight : 0;
  if (width <= 0 || height <= 0) {
    return false;
  }
  if (px >= width || sx >= width || py >= height || sy >= height) {
    return false;
  }
  if (!isTileExploredIfTracked(dungeon, sx, sy, width)) {
    return false;
  }
  const dist = Math.abs(px - sx) + Math.abs(py - sy);
  return dist > 0 && dist <= maxManhattanDist;
}

function resolveRemainingRoamers(
  state: RunState,
  snapshot: UiViewModel | null | undefined,
): number {
  const telemetryRoamers = snapshot?.dungeon?.floorTelemetry?.remainingRoamers;
  if (typeof telemetryRoamers === 'number' && Number.isFinite(telemetryRoamers)) {
    return telemetryRoamers > 0 ? Math.floor(telemetryRoamers) : 0;
  }
  const encounters = state.dungeon?.encounters;
  const maxEnc = safeArrayLenBounded(encounters, MAX_ROAMER_SCOUT_ENCOUNTERS);
  if (maxEnc === 0) {
    return 0;
  }
  const encArr = encounters as readonly (RunState['dungeon']['encounters'][number] | null | undefined)[];
  let count = 0;
  for (let i = 0; i < maxEnc; i += 1) {
    const enc = readOwnArrayElement(encArr, i);
    if (isSafePlainObject(enc)) {
      try {
        if (enc['resolved'] !== true) {
          count += 1;
        }
      } catch {
        continue;
      }
    }
  }
  return count;
}

function buildFloor1LandmarkHintText(
  unclaimedRelics: number,
  unclaimedSanctuaries: number,
  unopenedVaults: number,
  unspentAltars: number,
): string | null {
  if (unclaimedRelics > 0 && unclaimedSanctuaries > 0) {
    return '发现遗物神龛与篝火憩息：靠近拾取遗物并整备回血，再探更稳！';
  }
  if (unclaimedRelics > 0) {
    return '发现发光遗物神龛：靠近拾取遗物强化队伍（留意右侧遗物代价），再探更稳！';
  }
  if (unclaimedSanctuaries > 0) {
    return '发现篝火憩息处：靠近可回血复苏或安抚敌意，整备后再继续探路！';
  }
  if (unopenedVaults > 0) {
    return '发现暗库宝匣：靠近可权衡取宝与惊扰敌意，整备后再继续探路！';
  }
  if (unspentAltars > 0) {
    return '发现夜祭古坛：靠近可权衡以气血换取赐福，整备后再继续探路！';
  }
  return null;
}

function resolveFloor1ExploreOnboardingHint(
  state: RunState,
  snapshot: UiViewModel | null | undefined,
  stepsTaken: number,
  battlesWon: number,
  hasPactExperience: boolean,
): OnboardingHintView | null {
  const floorTelemetry = snapshot?.dungeon?.floorTelemetry;
  const standingOnStairs = isStandingOnUnlockedStairs(state, snapshot);
  const stairsDiscoveredUnlocked = isStairsDiscoveredAndUnlocked(state, snapshot);
  const isFinalFloor =
    typeof state.maxFloors === 'number' &&
    Number.isFinite(state.maxFloors) &&
    state.maxFloors <= 1;
  const stairsStepTag = isFinalFloor ? '通关出口 · 4/4' : '石阶下探 · 4/4';
  const unclaimedRelics = readNonNegativeInt(floorTelemetry?.discoveredUnclaimedRelics);
  const unclaimedSanctuaries = readNonNegativeInt(floorTelemetry?.discoveredUnclaimedSanctuaries);
  const unopenedVaults = readNonNegativeInt(floorTelemetry?.discoveredUnopenedVaults);
  const unspentAltars = readNonNegativeInt(floorTelemetry?.altarUnspent);
  const landmarkHintText = buildFloor1LandmarkHintText(
    unclaimedRelics,
    unclaimedSanctuaries,
    unopenedVaults,
    unspentAltars,
  );
  const remainingRoamers = resolveRemainingRoamers(state, snapshot);

  if (hasPactExperience) {
    if (standingOnStairs) {
      return {
        mode: 'explore',
        stepTag: stairsStepTag,
        text: isFinalFloor
          ? '已立于通关出口：按 [E] 完成本夜探索凯旋归营！'
          : '已立于石阶：按 [E] 下探二层（全员升级、存活回血 20%、倒下队友 25% 复苏）！',
        highlightAction: null,
      };
    }
    const hasAnyRelic = (() => {
      const maxRelics = safeArrayLenBounded(state.relics, MAX_COACH_RELICS_SCAN);
      if (maxRelics === 0) {
        return false;
      }
      const relicsArr = state.relics as readonly unknown[];
      for (let rIdx = 0; rIdx < maxRelics; rIdx += 1) {
        if (readOwnArrayElement(relicsArr, rIdx) != null) {
          return true;
        }
      }
      return false;
    })();
    if (stairsDiscoveredUnlocked && !hasAnyRelic && unclaimedRelics > 0) {
      return {
        mode: 'explore',
        stepTag: '夜墟机缘 · 3/4',
        text: isFinalFloor
          ? '凯旋前可先往发光遗物神龛拾取首件遗物，再踏通关出口按 [E] 完成本夜探索！'
          : '下探前可先往发光遗物神龛拾取首件遗物，再踏石阶按 [E] 下探二层！',
        highlightAction: null,
      };
    }
    return null;
  }

  if (battlesWon === 0) {
    if (stepsTaken <= 6) {
      return {
        mode: 'explore',
        stepTag: '初入夜墟 · 1/2',
        text: isFinalFloor
          ? 'WASD / 方向键或点击格探路，近敌开战；踩通关出口按 [E] 归营，右上 [C] 查兽谱'
          : 'WASD / 方向键或点击格探路，近敌开战；踩石阶按 [E] 下探，右上 [C] 查兽谱',
        highlightAction: null,
      };
    }
    if (standingOnStairs) {
      return {
        mode: 'explore',
        stepTag: stairsStepTag,
        text: isFinalFloor
          ? '已立于通关出口：按 [E] 完成本夜探索，也可先绕行结契入谱！'
          : '已立于石阶：按 [E] 下探二层（全员升级、存活回血 20%、倒下队友 25% 复苏），也可先绕行结契！',
        highlightAction: null,
      };
    }
    if (stairsDiscoveredUnlocked && isNearUnlockedStairs(state, snapshot, 2)) {
      return {
        mode: 'explore',
        stepTag: stairsStepTag,
        text: isFinalFloor
          ? '通关出口已启：踏上石阶按 [E] 完成本夜探索！'
          : '石阶已启：踏上石阶按 [E] 下探二层（全员升级、存活回血 20%、倒下队友 25% 复苏）！',
        highlightAction: null,
      };
    }
    if (landmarkHintText !== null) {
      return {
        mode: 'explore',
        stepTag: '夜墟机缘 · 3/4',
        text: landmarkHintText,
        highlightAction: null,
      };
    }
    if (stairsDiscoveredUnlocked && remainingRoamers === 0) {
      return {
        mode: 'explore',
        stepTag: stairsStepTag,
        text: isFinalFloor
          ? '通关出口已启：踏上石阶按 [E] 完成本夜探索！'
          : '石阶已启：踏上石阶按 [E] 下探二层（全员升级、存活回血 20%、倒下队友 25% 复苏）！',
        highlightAction: null,
      };
    }
    return {
      mode: 'explore',
      stepTag: '夜墟探路 · 1/4',
      text: '按 WASD/方向键或点击格子前行，靠近游荡夜兽开战并结契入谱！',
      highlightAction: null,
    };
  }

  // Floor 1 post-victory without any pact attempt yet
  if (standingOnStairs) {
    return {
      mode: 'explore',
      stepTag: stairsStepTag,
      text: isFinalFloor
        ? '已立于通关出口：按 [E] 完成本夜探索！'
        : '已立于石阶：按 [E] 下探二层（全员升级、存活回血 20%、倒下队友 25% 复苏）！',
      highlightAction: null,
    };
  }
  if (remainingRoamers > 0) {
    return {
      mode: 'explore',
      stepTag: '结契未试 · 3/4',
      text: isFinalFloor
        ? '已克首敌！可再寻游荡夜兽叠虚弱按 [P] 结契（永久留存兽谱共鸣），再往通关出口完成本夜探索！'
        : '已克首敌！可再寻游荡夜兽叠虚弱按 [P] 结契（永久留存兽谱共鸣），再下探二层更稳！',
      highlightAction: null,
    };
  }
  if (landmarkHintText !== null) {
    return {
      mode: 'explore',
      stepTag: '夜墟机缘 · 3/4',
      text: landmarkHintText,
      highlightAction: null,
    };
  }
  if (stairsDiscoveredUnlocked) {
    return {
      mode: 'explore',
      stepTag: stairsStepTag,
      text: isFinalFloor
        ? '通关出口已启：踏上石阶按 [E] 完成本夜探索！'
        : '石阶已启：踏上石阶按 [E] 下探二层（全员升级、存活回血 20%、倒下队友 25% 复苏）！',
      highlightAction: null,
    };
  }
  return {
    mode: 'explore',
    stepTag: isFinalFloor ? '出口寻路 · 4/4' : '石阶寻路 · 4/4',
    text: isFinalFloor
      ? '游荡夜兽已清：继续提灯探明余下房间，寻得通关出口按 [E] 完成本夜探索！'
      : '游荡夜兽已清：继续提灯探明余下房间，寻得石阶按 [E] 下探二层（全员升级并回血复苏）！',
    highlightAction: null,
  };
}

/**
 * Determines whether a brand-new Run 1 player should see progressive Floor 1 explore
 * and battle/pact guidance, or a Guardian Boss tactical shield/corrode hint.
 * Non-boss onboarding retires on prior runs (`metaRunsAttempted > 0`) and on Floor 2+
 * once the player has won a battle or tried pacting; Guardian Boss tactical hints
 * remain active on Boss encounters unless dismissed.
 */
export function resolveExploreOnboardingHint(
  state: RunState,
  snapshot: UiViewModel,
  metaRunsAttempted: number,
  dismissed: boolean,
  content?: ContentPack,
): OnboardingHintView | null {
  try {
    return resolveExploreOnboardingHintImpl(
      state,
      snapshot,
      metaRunsAttempted,
      dismissed,
      content,
    );
  } catch {
    return null;
  }
}

function resolveExploreOnboardingHintImpl(
  state: RunState,
  snapshot: UiViewModel,
  metaRunsAttempted: number,
  dismissed: boolean,
  content?: ContentPack,
): OnboardingHintView | null {
  if (dismissed || state == null || typeof state !== 'object') {
    return null;
  }
  let statePhase: unknown;
  let stateBattle: BattleState | null | undefined;
  let battleIsBoss = false;
  try {
    statePhase = state.phase;
    stateBattle = state.battle;
    battleIsBoss = stateBattle?.isBoss === true;
  } catch {
    return null;
  }
  if (statePhase === 'battle' && battleIsBoss) {
    return resolveBossBattleTacticalHint(state, snapshot, content);
  }
  const safeMetaRuns =
    typeof metaRunsAttempted === 'number' && Number.isFinite(metaRunsAttempted)
      ? metaRunsAttempted
      : 0;
  if (safeMetaRuns > 0) {
    return null;
  }

  let rawMembers: unknown;
  let rawActiveIndex: unknown;
  try {
    const party = state.party;
    rawMembers = party?.members;
    rawActiveIndex = party?.activeIndex;
  } catch {
    rawMembers = undefined;
    rawActiveIndex = undefined;
  }
  const maxMembersScan = safeArrayLenBounded(rawMembers);
  const members: readonly (CreatureInstance | null | undefined)[] =
    maxMembersScan > 0 ? (rawMembers as readonly (CreatureInstance | null | undefined)[]) : [];
  let rawPactedCount: unknown;
  let rawBattlesWon: unknown;
  let rawPactsSucceeded: unknown;
  let rawPactsAttempted: unknown;
  let rawStepsTaken: unknown;
  let rawFloor: unknown;
  try {
    rawPactedCount = state.codex?.pactedSpeciesCount;
    rawBattlesWon = state.stats?.battlesWon;
    rawPactsSucceeded = state.stats?.pactsSucceeded;
    rawPactsAttempted = state.stats?.pactsAttempted;
    rawStepsTaken = state.stats?.stepsTaken;
    rawFloor = state.floor;
  } catch {
    return null;
  }
  const pactedSpeciesCount = readNonNegativeInt(rawPactedCount);
  const battlesWon = readNonNegativeInt(rawBattlesWon);
  const pactsSucceeded = readNonNegativeInt(rawPactsSucceeded);
  const pactsAttempted = readNonNegativeInt(rawPactsAttempted);
  const stepsTaken = readNonNegativeInt(rawStepsTaken);
  const floor = typeof rawFloor === 'number' && Number.isFinite(rawFloor) ? rawFloor : 0;
  const hasPactExperience =
    pactsAttempted > 0 || pactsSucceeded > 0 || pactedSpeciesCount > maxMembersScan;

  if (statePhase === 'explore' && floor === 1) {
    let hasLivingPartyMember = false;
    for (let i = 0; i < maxMembersScan; i += 1) {
      const m = readOwnArrayElement(members, i) as CreatureInstance | null | undefined;
      if (m != null && typeof m === 'object') {
        try {
          if (typeof m.hp === 'number' && Number.isFinite(m.hp) && m.hp > 0) {
            hasLivingPartyMember = true;
            break;
          }
        } catch {
          continue;
        }
      }
    }
    if (!hasLivingPartyMember) {
      return null;
    }
    return resolveFloor1ExploreOnboardingHint(
      state,
      snapshot,
      stepsTaken,
      battlesWon,
      hasPactExperience,
    );
  }

  if (statePhase === 'battle' && stateBattle != null) {
    if (hasPactExperience || (battlesWon > 0 && floor !== 1) || maxMembersScan === 0) {
      return null;
    }

    const primaryFoe = resolvePrimaryLivingFoe(
      stateBattle,
      snapshot?.battle?.binding?.targetInstanceId,
    );
    if (primaryFoe === undefined) {
      return null;
    }

    const activePartyIndex =
      typeof rawActiveIndex === 'number' && Number.isInteger(rawActiveIndex)
        ? rawActiveIndex
        : -1;
    let activeMember: CreatureInstance | null | undefined;
    if (activePartyIndex >= 0 && activePartyIndex < maxMembersScan) {
      activeMember = readOwnArrayElement(members, activePartyIndex) as
        | CreatureInstance
        | null
        | undefined;
    }
    if (activeMember == null || typeof activeMember !== 'object') {
      return null;
    }
    let rawActiveHp: unknown;
    try {
      rawActiveHp = activeMember.hp;
    } catch {
      return null;
    }
    const activeHp =
      typeof rawActiveHp === 'number' && Number.isFinite(rawActiveHp) ? rawActiveHp : null;
    const activeFainted = activeHp === null || activeHp <= 0;
    let activeMemberUidSnap: string | null | undefined;
    const getActiveMemberUid = (): string | null => {
      if (activeMemberUidSnap === undefined) {
        let rawUid: unknown;
        try {
          rawUid = activeMember.uid;
        } catch {
          rawUid = undefined;
        }
        activeMemberUidSnap = typeof rawUid === 'string' && rawUid.length > 0 ? rawUid : null;
      }
      return activeMemberUidSnap;
    };
    const coachCache = createCoachReadCache(state.relics, activeMember);
    const getActiveMemberElement = (): ElementId | undefined =>
      coachCache.getUnitElement(activeMember);
    const getActiveMemberClan = (): CreatureInstance['clan'] | undefined =>
      coachCache.getUnitClan(activeMember);

    const bindingView = snapshot?.battle?.binding ?? null;
    const bindingAttemptsRemaining =
      typeof bindingView?.attemptsRemaining === 'number' &&
      Number.isFinite(bindingView.attemptsRemaining)
        ? Math.floor(bindingView.attemptsRemaining)
        : null;
    const maxPactAttempts =
      typeof stateBattle.maxPactAttempts === 'number' &&
      Number.isFinite(stateBattle.maxPactAttempts)
        ? Math.floor(stateBattle.maxPactAttempts)
        : null;
    const usedPactAttempts = readNonNegativeInt(stateBattle.pactAttempts);
    if (
      (bindingAttemptsRemaining !== null && bindingAttemptsRemaining <= 0) ||
      (maxPactAttempts !== null && (maxPactAttempts <= 0 || usedPactAttempts >= maxPactAttempts))
    ) {
      return null;
    }

    const conditionMet =
      bindingView !== null
        ? bindingView.conditionMet
        : stateBattle.pactFactors?.conditionMet !== false;
    const rawChanceBp = stateBattle.pactFactors?.chanceBp ?? 0;
    const rawBindingChance = bindingView?.chancePct;
    const chancePct =
      typeof rawBindingChance === 'number' && Number.isFinite(rawBindingChance)
        ? Math.max(0, Math.min(100, Math.round(rawBindingChance)))
        : Number.isFinite(rawChanceBp)
          ? Math.max(0, Math.min(100, Math.round(rawChanceBp / 100)))
          : 0;
    const foeWeakness =
      typeof primaryFoe.weakness === 'number' && Number.isFinite(primaryFoe.weakness)
        ? Math.max(0, Math.floor(primaryFoe.weakness))
        : 0;
    const isUntouched = primaryFoe.hp === primaryFoe.maxHp;
    const battleAttackTag = battlesWon === 0 ? '首战指引 · 2/2' : '结契补课';
    const battlePactTag = battlesWon === 0 ? '结契时机 · 2/2' : '结契指引';

    // When active ally has fainted, combat.ts rejects skills & [P] (`no_active_creature`) until switched.
    if (activeFainted) {
      let uncounteredLivingBenchIdx = -1;
      let firstLivingBenchIdx = -1;
      for (let idx = 0; idx < maxMembersScan; idx += 1) {
        if (idx === activePartyIndex) {
          continue;
        }
        const m = readOwnArrayElement(members, idx) as CreatureInstance | null | undefined;
        if (m == null || typeof m !== 'object') {
          continue;
        }
        let mHp: unknown;
        try {
          mHp = m.hp;
        } catch {
          continue;
        }
        if (typeof mHp !== 'number' || !Number.isFinite(mHp) || mHp <= 0) {
          continue;
        }
        if (firstLivingBenchIdx < 0) {
          firstLivingBenchIdx = idx;
        }
        if (uncounteredLivingBenchIdx < 0) {
          const memberEl = coachCache.getUnitElement(m);
          if (
            memberEl === undefined ||
            findCounteringLivingEnemyElement(stateBattle, memberEl, coachCache) === null
          ) {
            uncounteredLivingBenchIdx = idx;
          }
        }
      }
      const livingBenchIdx =
        uncounteredLivingBenchIdx >= 0 ? uncounteredLivingBenchIdx : firstLivingBenchIdx;
      if (livingBenchIdx < 0) {
        return null;
      }
      const needsWeaknessSetup =
        conditionMet === false || (foeWeakness === 0 && (isUntouched || chancePct < 40));
      if (needsWeaknessSetup) {
        const bench = findWeaknessBenchAllyInternal(state, snapshot, content, {
          skipActiveScan: true,
          skipLethalSwitch: false,
          skipBackRowForFrontFoe: true,
          primaryFoe,
          knownActiveAlive: false,
          coachCache,
        });
        if (bench !== null) {
          const counterWarn =
            bench.counteredByEnemyElement !== null
              ? `（注意遭${ELEMENT_LABELS[bench.counteredByEnemyElement]}行克制，换入不耗回合但后续承伤较高）`
              : '';
          return {
            mode: 'battle_attack',
            stepTag: battleAttackTag,
            text: `当前主战已倒下：按 [${bench.slotNumber}] 切出「${bench.name}」施放「${bench.skillName}」叠高虚弱（每层 +8% 结契率）${counterWarn}，再按 [P] 结契！`,
            highlightAction: null,
          };
        }
        return {
          mode: 'battle_attack',
          stepTag: battleAttackTag,
          text: `当前主战已倒下：先按 [${livingBenchIdx + 1}] 切出存活夜兽接战，再借挂弱技或破盾遗物叠高虚弱（每层 +8% 结契率）后按 [P] 结契！`,
          highlightAction: null,
        };
      }
      return {
        mode: 'battle_attack',
        stepTag: battleAttackTag,
        text: `当前主战已倒下：先按 [${livingBenchIdx + 1}] 切出存活夜兽接战，再按 [P] 尝试结契入谱！`,
        highlightAction: null,
      };
    }

    if (conditionMet === false) {
      const sanitizedCondLabel = sanitizeRareBondConditionLabel(bindingView?.bondConditionLabel);
      const foeShield =
        typeof primaryFoe.shield === 'number' && Number.isFinite(primaryFoe.shield)
          ? Math.max(0, Math.floor(primaryFoe.shield))
          : 0;
      const foeSpeciesDef = buildSpeciesLookup(content)?.get(primaryFoe.speciesId);
      const conditionTargetsShieldBreak =
        foeSpeciesDef?.bondCondition?.kind === 'shield_broken' ||
        sanitizedCondLabel.includes('护盾') ||
        sanitizedCondLabel.includes('破盾');
      let highlightAction: OnboardingHintView['highlightAction'] = 'skill0';
      if (foeShield > 0 && conditionTargetsShieldBreak) {
        const activeView = findPartyUnitView(
          snapshot,
          activeMember,
          activePartyIndex,
          getActiveMemberUid,
        );
        const skillById = buildSkillLookup(content);
        const activeStripSkills = resolveActiveStripShieldSkillsForUnit(
          activeMember,
          activeView,
          stateBattle,
          primaryFoe,
          skillById,
          false,
          state.relics,
          content,
          state.relicSynergyMode,
          coachCache,
        );
        const castableStrip = activeStripSkills.find(
          (sk) => sk.castable && sk.missesFrontPrimaryFoe !== true,
        );
        if (castableStrip !== undefined) {
          highlightAction = keyHintToHighlightAction(castableStrip.keyHint);
        }
      }
      return {
        mode: 'battle_attack',
        stepTag: battleAttackTag,
        text:
          sanitizedCondLabel.length > 0
            ? sanitizedCondLabel.includes('无法解锁')
              ? `此兽稀有结契条件（${sanitizedCondLabel}），直接击破即可，无需为结契叠弱。`
              : `此兽有稀有结契条件（${sanitizedCondLabel}）：先达成条件并叠高虚弱（每层 +8%），再按 [P] 结契。`
            : '此兽有稀有结契条件：先达成左侧条件并用挂弱技叠高虚弱（每层 +8%），再按 [P] 结契。',
        highlightAction,
      };
    }

    if (foeWeakness === 0 && (isUntouched || chancePct < 40)) {
      const activeView = findPartyUnitView(
        snapshot,
        activeMember,
        activePartyIndex,
        getActiveMemberUid,
      );
      const skillById = buildSkillLookup(content);
      let hasMultiLivingFoes = false;
      let autoBackSnipeName: string | null = null;
      let firstTabLocksFront = false;
      if (isUntouched) {
        let rawBattleEnemies: unknown;
        try {
          rawBattleEnemies = stateBattle.enemies;
        } catch {
          rawBattleEnemies = undefined;
        }
        const maxBattleEnemies = safeArrayLenBounded(rawBattleEnemies);
        const battleEnemies: readonly (CreatureInstance | null | undefined)[] =
          maxBattleEnemies > 0
            ? (rawBattleEnemies as readonly (CreatureInstance | null | undefined)[])
            : [];
        let livingFoeCount = 0;
        let firstLivingEnemyIdx = -1;
        let matchedBindingTargetIdx = -1;
        const bindingTargetUid =
          typeof bindingView?.targetInstanceId === 'string' && bindingView.targetInstanceId.length > 0
            ? bindingView.targetInstanceId
            : null;
        for (let i = 0; i < maxBattleEnemies; i += 1) {
          const foe = readOwnArrayElement(battleEnemies, i) as CreatureInstance | null | undefined;
          if (foe == null || typeof foe !== 'object') {
            continue;
          }
          let foeHp: unknown;
          let foeUidCheck: unknown;
          try {
            foeHp = foe.hp;
            if (typeof foeHp !== 'number' || !Number.isFinite(foeHp) || foeHp <= 0) {
              continue;
            }
            foeUidCheck =
              matchedBindingTargetIdx === -1 && bindingTargetUid !== null ? foe.uid : undefined;
          } catch {
            continue;
          }
          livingFoeCount += 1;
          if (firstLivingEnemyIdx === -1) {
            firstLivingEnemyIdx = i;
          }
          if (
            matchedBindingTargetIdx === -1 &&
            bindingTargetUid !== null &&
            typeof foeUidCheck === 'string' &&
            foeUidCheck === bindingTargetUid
          ) {
            matchedBindingTargetIdx = i;
          }
        }
        hasMultiLivingFoes = livingFoeCount >= 2;
        const defaultTargetIdx =
          matchedBindingTargetIdx >= 0 ? matchedBindingTargetIdx : firstLivingEnemyIdx;
        let defaultTargetIsFront = false;
        if (defaultTargetIdx >= 0) {
          const defaultFoe = readOwnArrayElement(battleEnemies, defaultTargetIdx);
          if (defaultFoe != null && typeof defaultFoe === 'object') {
            try {
              defaultTargetIsFront = (defaultFoe as CreatureInstance).row === 'front';
            } catch {
              defaultTargetIsFront = false;
            }
          }
        }
        if (hasMultiLivingFoes && defaultTargetIsFront && snapshot?.battle?.hasExplicitTarget !== true) {
          const autoBackSnipeIdx = resolveBackRowSnipeTargetIndex({
            enemies: battleEnemies,
            primarySkillRowTarget: 'back',
            hasManualTargetSelection: false,
            selectedTargetIndex: defaultTargetIdx,
          });
          const rawBackFoe =
            autoBackSnipeIdx !== null ? readOwnArrayElement(battleEnemies, autoBackSnipeIdx) : undefined;
          const firstLivingBackFoe =
            rawBackFoe != null && typeof rawBackFoe === 'object'
              ? (rawBackFoe as CreatureInstance)
              : undefined;
          let slot0BackSnipeCastable = false;
          if (firstLivingBackFoe != null) {
            if (skillById !== null) {
              const skillCooldowns = stateBattle.skillCooldowns;
              let activeMaxHpSnap: number | null | undefined;
              const getActiveMaxHp = (): number | null => {
                if (activeMaxHpSnap === undefined) {
                  let rawMaxHp: unknown;
                  try {
                    rawMaxHp = activeMember.maxHp;
                  } catch {
                    rawMaxHp = undefined;
                  }
                  activeMaxHpSnap =
                    typeof rawMaxHp === 'number' && Number.isFinite(rawMaxHp) && rawMaxHp > 0
                      ? rawMaxHp
                      : null;
                }
                return activeMaxHpSnap;
              };
              let activeChargeSnap: number | null | undefined;
              const getActiveCharge = (): number | null => {
                if (activeChargeSnap === undefined) {
                  let rawCharge: unknown;
                  try {
                    rawCharge = activeMember.charge;
                  } catch {
                    rawCharge = undefined;
                  }
                  activeChargeSnap =
                    typeof rawCharge === 'number' && Number.isFinite(rawCharge) ? rawCharge : null;
                }
                return activeChargeSnap;
              };
              const isBackSnipeDefCastableNow = (def: SkillDef, skillId: string): boolean => {
                if (
                  skillCooldowns != null &&
                  typeof skillCooldowns === 'object' &&
                  !isSafeArray(skillCooldowns)
                ) {
                  const rawUid = getActiveMemberUid();
                  if (rawUid !== null) {
                    if (typeof skillId === 'string' && skillId.length > 0) {
                      const cdKey = `${rawUid}:${skillId}`;
                      if (Object.prototype.hasOwnProperty.call(skillCooldowns, cdKey)) {
                        const rawCd = skillCooldowns[cdKey];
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
                }
                const cost = readSkillCostSnapshot(def);
                if (cost === undefined || cost.type === 'none' || cost.type === 'cooldown' || cost.amount <= 0) {
                  return true;
                }
                switch (cost.type) {
                  case 'charge': {
                    const rawCharge = getActiveCharge();
                    return rawCharge !== null && rawCharge >= cost.amount;
                  }
                  case 'stacks': {
                    if (cost.statusId.length > 0 && cost.from !== undefined) {
                      const holder = cost.from === 'self' ? activeMember : firstLivingBackFoe;
                      return readStatusStacks(holder, cost.statusId) >= cost.amount;
                    }
                    const rawCharge = getActiveCharge();
                    return rawCharge !== null && rawCharge >= cost.amount;
                  }
                  case 'hp_pct': {
                    const rawMaxHp = getActiveMaxHp();
                    const rawHp = activeHp;
                    if (rawMaxHp === null || rawHp === null || rawHp <= 0) {
                      return false;
                    }
                    const clampedBp = Math.min(10000, cost.amount);
                    const rawCost = Math.max(1, Math.floor((rawMaxHp * clampedBp) / 10000));
                    const rawDefEl: unknown = def.element;
                    const deltaBp = computeSelfHpCostDeltaBpForCoach(
                      activeMember,
                      isValidElementId(rawDefEl) ? rawDefEl : getActiveMemberElement(),
                      readSafeTriggeredOnceKeysOrFailed(state.battle),
                      state.relics,
                      content,
                      readSafeRelicSynergyMode(state),
                      getActiveMemberClan(),
                      true,
                      coachCache.getActiveRelicIds(),
                    );
                    if (deltaBp === null) {
                      return false;
                    }
                    const hpCost =
                      deltaBp === 0
                        ? rawCost
                        : Math.max(1, Math.floor((rawCost * (10000 + deltaBp) + 5000) / 10000));
                    return Number.isFinite(hpCost) && rawHp > hpCost;
                  }
                  default:
                    return true;
                }
              };
              const effectiveSkillIds = coachCache.getUnitEffectiveSkillIds(activeMember);
              let activeSlotIdx = 0;
              for (let i = 0; i < effectiveSkillIds.length; i += 1) {
                const sid = effectiveSkillIds[i]!;
                const def = skillById.get(sid);
                if (def !== undefined && def.trigger !== undefined && def.trigger !== 'active') {
                  continue;
                }
                if (activeSlotIdx >= 3) {
                  break;
                }
                const slotIdx = activeSlotIdx;
                activeSlotIdx += 1;
                if (
                  def !== undefined &&
                  def.target !== 'enemy_all' &&
                  def.target !== 'self' &&
                  def.target !== 'ally_all' &&
                  def.target !== 'ally_active' &&
                  def.rowTarget === 'back' &&
                  isBackSnipeDefCastableNow(def, sid)
                ) {
                  firstTabLocksFront = true;
                  if (slotIdx === 0) {
                    slot0BackSnipeCastable = true;
                  }
                  break;
                }
              }
            } else {
              const snapSkills = snapshot?.battle?.activeSkills ?? activeView?.skills;
              if (isSafeArray(snapSkills)) {
                const limit = Math.min(3, snapSkills.length);
                for (let slotIdx = 0; slotIdx < limit; slotIdx += 1) {
                  const snapSkill = snapSkills[slotIdx];
                  if (
                    snapSkill != null &&
                    snapSkill.rowTarget === 'back' &&
                    snapSkill.castable !== false
                  ) {
                    firstTabLocksFront = true;
                    if (slotIdx === 0) {
                      slot0BackSnipeCastable = true;
                    }
                  }
                }
              }
            }
          }
          if (slot0BackSnipeCastable && autoBackSnipeIdx !== null) {
            const autoBackSnipeFoe = firstLivingBackFoe;
            const rawSnapFoes: unknown = snapshot?.battle?.foes;
            const snapFoesScanLen = safeArrayLenBounded(rawSnapFoes);
            const snapFoes =
              snapFoesScanLen > 0 ? (rawSnapFoes as readonly unknown[]) : null;
            let foeUid: string | null = null;
            let foeSpeciesId: string | undefined;
            if (autoBackSnipeFoe != null) {
              try {
                const rawUid: unknown = autoBackSnipeFoe.uid;
                if (typeof rawUid === 'string' && rawUid.length > 0) {
                  foeUid = rawUid;
                }
              } catch {
                foeUid = null;
              }
              try {
                const rawSid: unknown = autoBackSnipeFoe.speciesId;
                if (typeof rawSid === 'string') {
                  foeSpeciesId = rawSid;
                }
              } catch {
                foeSpeciesId = undefined;
              }
            }
            let matchedSnapFoe: UnitView | undefined;
            if (snapFoes !== null) {
              if (foeUid !== null) {
                for (let i = 0; i < snapFoesScanLen; i += 1) {
                  const candidate = readOwnArrayElement(snapFoes, i);
                  if (candidate == null || typeof candidate !== 'object') {
                    continue;
                  }
                  try {
                    const candId: unknown = (candidate as UnitView).instanceId;
                    if (typeof candId === 'string' && candId === foeUid) {
                      matchedSnapFoe = candidate as UnitView;
                      break;
                    }
                  } catch {
                    continue;
                  }
                }
              } else if (autoBackSnipeIdx < snapFoesScanLen) {
                const candidate = readOwnArrayElement(snapFoes, autoBackSnipeIdx);
                if (candidate != null && typeof candidate === 'object') {
                  matchedSnapFoe = candidate as UnitView;
                }
              }
            }
            let rawSnapName: unknown;
            if (matchedSnapFoe !== undefined) {
              try {
                rawSnapName = matchedSnapFoe.name;
              } catch {
                rawSnapName = undefined;
              }
            }
            const rawSpeciesName =
              foeSpeciesId !== undefined
                ? buildSpeciesLookup(content)?.get(foeSpeciesId)?.name
                : undefined;
            autoBackSnipeName =
              typeof rawSnapName === 'string' && rawSnapName.trim().length > 0
                ? rawSnapName.trim()
                : typeof rawSpeciesName === 'string' && rawSpeciesName.trim().length > 0
                  ? rawSpeciesName.trim()
                  : '后排敌兽';
          }
        }
      }
      const activeWeaknessSkills = resolveActiveWeaknessSkillsForUnit(
        activeMember,
        activeView,
        state.battle,
        primaryFoe,
        skillById,
        false,
        state.relics,
        content,
        state.relicSynergyMode,
        activeHp,
        coachCache,
      );
      const activeCastable = activeWeaknessSkills.find(
        (sk) => sk.castable && sk.missesFrontPrimaryFoe !== true,
      );
      const bench =
        activeCastable === undefined
          ? findWeaknessBenchAllyInternal(state, snapshot, content, {
              skipActiveScan: true,
              skipLethalSwitch: true,
              skipBackRowForFrontFoe: true,
              primaryFoe,
              skillById,
              knownActiveAlive: true,
              coachCache,
            })
          : null;

      if (bench !== null) {
        const counterWarn =
          bench.counteredByEnemyElement !== null
            ? `（注意遭${ELEMENT_LABELS[bench.counteredByEnemyElement]}行克制，换入承伤较高）`
            : '';
        const text = isUntouched
          ? `${
              autoBackSnipeName !== null
                ? `先按 [J] 越排直击后排「${autoBackSnipeName}」（想改打前排先按 [Tab] 锁前排）`
                : firstTabLocksFront
                  ? '先按 [J] 出招（首按 [Tab] 锁前排，再按切后排）'
                  : hasMultiLivingFoes
                    ? '先按 [J] 出招（双敌按 [Tab] 切目标）'
                    : '先按 [J] 出招'
            }，或按 [${bench.slotNumber}] 切出「${bench.name}」施放「${bench.skillName}」叠高虚弱（每层 +8% 结契率）${counterWarn}，再按 [P] 结契！`
          : activeWeaknessSkills.length === 0
            ? `当前主战无挂弱技：按 [${bench.slotNumber}] 切出「${bench.name}」施放「${bench.skillName}」叠高虚弱（每层 +8% 结契率）${counterWarn}，再按 [P] 结契！`
            : `当前主战暂无可用挂弱技：按 [${bench.slotNumber}] 切出「${bench.name}」施放「${bench.skillName}」叠高虚弱（每层 +8% 结契率）${counterWarn}，再按 [P] 结契！`;
        return {
          mode: 'battle_attack',
          stepTag: battleAttackTag,
          text,
          highlightAction: 'skill0',
        };
      }

      if (activeCastable !== undefined) {
        const text = isUntouched
          ? firstTabLocksFront
            ? `先按 [${activeCastable.keyHint}] 施放「${activeCastable.skillName}」叠高虚弱（首按 [Tab] 锁前排，再按切后排；每层 +8% 结契率），再按 [P] 结契！`
            : hasMultiLivingFoes
              ? `先按 [${activeCastable.keyHint}] 施放「${activeCastable.skillName}」叠高虚弱（双敌按 [Tab] 切目标，每层 +8% 结契率），再按 [P] 结契！`
              : `先按 [${activeCastable.keyHint}] 施放「${activeCastable.skillName}」叠高虚弱（每层 +8% 结契率），再按 [P] 结契！`
          : `按 [${activeCastable.keyHint}] 施放「${activeCastable.skillName}」叠高虚弱（每层 +8% 结契率），再按 [P] 结契！`;
        return {
          mode: 'battle_attack',
          stepTag: battleAttackTag,
          text,
          highlightAction: keyHintToHighlightAction(activeCastable.keyHint),
        };
      }

      const activeGated = activeWeaknessSkills.find((sk) => sk.missesFrontPrimaryFoe !== true);
      if (activeGated !== undefined) {
        let text: string;
        if (activeGated.gate === 'charge') {
          const isChargeLocked = readStatusStacks(activeMember, 'charge_lock') > 0;
          const canGainChargeWithSlot0 = slot0GainsCharge(activeMember, skillById, coachCache);
          if (isChargeLocked) {
            text = `当前处于封能状态暂无法蓄能：先出招周旋待封能解除后再施放「${activeGated.skillName}」，或借破盾遗物叠高虚弱（每层 +8% 结契率）后按 [P] 结契！`;
          } else if (canGainChargeWithSlot0) {
            text = isUntouched
              ? `${
                  autoBackSnipeName !== null
                    ? `先按 [J] 越排直击后排「${autoBackSnipeName}」蓄能（想改打前排先按 [Tab] 锁前排）`
                    : firstTabLocksFront
                      ? '先按 [J] 出招蓄能（首按 [Tab] 锁前排，再按切后排）'
                      : hasMultiLivingFoes
                        ? '先按 [J] 出招蓄能（双敌按 [Tab] 切目标）'
                        : '先按 [J] 出招蓄能'
                }，蓄满后施放「${activeGated.skillName}」或借遗物叠高虚弱（每层 +8% 结契率），再按 [P] 结契！`
              : `敌兽尚无虚弱：先按 [J] 蓄能施放「${activeGated.skillName}」或借遗物叠高虚弱（每层 +8% 结契率），再按 [P] 结契！`;
          } else {
            text = `敌兽尚无虚弱：待充能就绪后施放「${activeGated.skillName}」，或借破盾遗物叠高虚弱（每层 +8% 结契率）后再按 [P] 结契！`;
          }
        } else if (activeGated.gate === 'cooldown') {
          text = `「${activeGated.skillName}」尚在冷却中：先用其他招式周旋待冷却结束，或借破盾遗物叠高虚弱（每层 +8% 结契率）后再按 [P] 结契！`;
        } else if (activeGated.gate === 'stacks') {
          const statusLabel =
            typeof activeGated.requiredStatusId === 'string' &&
            Object.prototype.hasOwnProperty.call(
              STATUS_DISPLAY_LABELS,
              activeGated.requiredStatusId,
            )
              ? STATUS_DISPLAY_LABELS[activeGated.requiredStatusId]!
              : '前置状态';
          text = `「${activeGated.skillName}」需先叠足「${statusLabel}」：先出招铺层后再施放挂弱，或借破盾遗物叠高虚弱（每层 +8% 结契率）后按 [P] 结契！`;
        } else if (activeGated.gate === 'hp_pct') {
          text = `当前气血不足以发动「${activeGated.skillName}」：先稳住气血或借破盾遗物叠高虚弱（每层 +8% 结契率），再按 [P] 结契！`;
        } else {
          text = `敌兽尚无虚弱：先创造条件施放「${activeGated.skillName}」或借破盾遗物叠高虚弱（每层 +8% 结契率），再按 [P] 结契！`;
        }
        return {
          mode: 'battle_attack',
          stepTag: battleAttackTag,
          text,
          highlightAction: 'skill0',
        };
      }

      return {
        mode: 'battle_attack',
        stepTag: battleAttackTag,
        text: isUntouched
          ? `${
              autoBackSnipeName !== null
                ? `先按 [J] 越排直击后排「${autoBackSnipeName}」（想改打前排先按 [Tab] 锁前排）`
                : firstTabLocksFront
                  ? '先按 [J] 出招压制（首按 [Tab] 锁前排，再按切后排）'
                  : hasMultiLivingFoes
                    ? '先按 [J] 出招压制（双敌按 [Tab] 切目标）'
                    : '先按 [J] 出招压制'
            }；借助挂弱技或破盾遗物叠高虚弱（每层 +8% 结契率）后，再按 [P] 结契入谱！`
          : '敌兽尚无虚弱（结契率偏低）：先借挂弱技或破盾遗物叠高虚弱（每层 +8% 结契率），再按 [P] 结契入谱！',
        highlightAction: 'skill0',
      };
    }

    if (foeWeakness === 0) {
      if (chancePct < 100) {
        const activeView = findPartyUnitView(
          snapshot,
          activeMember,
          activePartyIndex,
          getActiveMemberUid,
        );
        const skillById = buildSkillLookup(content);
        const activeWeaknessSkills = resolveActiveWeaknessSkillsForUnit(
          activeMember,
          activeView,
          state.battle,
          primaryFoe,
          skillById,
          false,
          state.relics,
          content,
          state.relicSynergyMode,
          activeHp,
          coachCache,
        );
        const activeCastable = activeWeaknessSkills.find(
          (sk) => sk.castable && sk.missesFrontPrimaryFoe !== true,
        );
        if (activeCastable !== undefined) {
          return {
            mode: 'battle_pact',
            stepTag: battlePactTag,
            text: `当前结契率已达 ${chancePct}%：可直接按 [P] 结契，或先按 [${activeCastable.keyHint}] 施放「${activeCastable.skillName}」叠虚弱（每层 +8%）再结契更稳！`,
            highlightAction: 'pact',
          };
        }
        const bench = findWeaknessBenchAllyInternal(state, snapshot, content, {
          skipActiveScan: true,
          skipLethalSwitch: true,
          skipBackRowForFrontFoe: true,
          primaryFoe,
          skillById,
          knownActiveAlive: true,
          coachCache,
        });
        if (bench !== null) {
          const counterWarn =
            bench.counteredByEnemyElement !== null
              ? `（注意遭${ELEMENT_LABELS[bench.counteredByEnemyElement]}行克制）`
              : '';
          return {
            mode: 'battle_pact',
            stepTag: battlePactTag,
            text: `当前结契率已达 ${chancePct}%：可直接按 [P] 结契，或先按 [${bench.slotNumber}] 切「${bench.name}」施放「${bench.skillName}」叠虚弱（每层 +8%）${counterWarn}再结契更稳！`,
            highlightAction: 'pact',
          };
        }
      }
      return {
        mode: 'battle_pact',
        stepTag: battlePactTag,
        text: `当前结契率已达 ${chancePct}%：可按 [P] 尝试结契入谱（左方金条即真实成功率，结契后永久保留）。`,
        highlightAction: 'pact',
      };
    }

    return {
      mode: 'battle_pact',
      stepTag: battlePactTag,
      text: `敌兽已现 ${foeWeakness} 层虚弱破绽！按 [P] 尝试结契入谱（左方金条即真实成功率，结契后永久保留）。`,
      highlightAction: 'pact',
    };
  }

  return null;
}

/**
 * Smooth easeOutQuint interpolation for single-tile dungeon step glides.
 * Instantly snaps to `to` when `reducedMotion` is enabled or elapsed >= duration.
 */
export function interpolateStepGlide(
  from: Point2D,
  to: Point2D,
  elapsedSec: number,
  durationSec: number,
  reducedMotion: boolean,
  mode: 'ease' | 'linear' = 'ease',
): Point2D {
  if (
    reducedMotion ||
    !Number.isFinite(elapsedSec) ||
    !Number.isFinite(durationSec) ||
    durationSec <= 0 ||
    elapsedSec >= durationSec
  ) {
    return to;
  }
  const t = Math.max(0, Math.min(1, elapsedSec / durationSec));
  if (mode === 'linear') {
    return {
      x: from.x + (to.x - from.x) * t,
      y: from.y + (to.y - from.y) * t,
    };
  }
  const inv = 1 - t;
  const inv2 = inv * inv;
  const eased = 1 - inv2 * inv2 * inv;
  return {
    x: from.x + (to.x - from.x) * eased,
    y: from.y + (to.y - from.y) * eased,
  };
}

/**
 * Computes a short damped tactile bump offset (px) when bumping into a dungeon wall.
 * Returns `{ x: 0, y: 0 }` when `reducedMotion` is enabled or elapsed is out of bounds.
 */
export function computeWallBumpOffset(
  dirX: number,
  dirY: number,
  elapsedSec: number,
  durationSec: number,
  reducedMotion: boolean,
  amplitudePx = 6,
): Point2D {
  if (
    reducedMotion ||
    !Number.isFinite(dirX) ||
    !Number.isFinite(dirY) ||
    !Number.isFinite(elapsedSec) ||
    !Number.isFinite(durationSec) ||
    durationSec <= 0 ||
    elapsedSec <= 0 ||
    elapsedSec >= durationSec
  ) {
    return { x: 0, y: 0 };
  }
  const t = Math.max(0, Math.min(1, elapsedSec / durationSec));
  const env = Math.sin(t * Math.PI) * (1 - t * 0.3);
  const mag = amplitudePx * env;
  return {
    x: dirX * mag,
    y: dirY * mag,
  };
}

/**
 * Exponentially eases a trailing damage bar down toward `target` HP after hits.
 * Snaps immediately on heals, target changes, or when `reducedMotion` is enabled.
 */
export function stepTrailingBarValue(
  displayed: number,
  target: number,
  dtSec: number,
  reducedMotion: boolean,
): number {
  const safeTarget = Number.isFinite(target) ? Math.max(0, target) : 0;
  if (
    reducedMotion ||
    !Number.isFinite(displayed) ||
    displayed <= safeTarget ||
    !Number.isFinite(dtSec) ||
    dtSec <= 0
  ) {
    return safeTarget;
  }
  const factor = 1 - Math.exp(-dtSec * 10.5);
  const next = displayed + (safeTarget - displayed) * factor;
  return Math.abs(next - safeTarget) < 0.35 ? safeTarget : next;
}

/**
 * Resolves the `targetIndex` sent in a `use_skill` input.
 * When the player has NOT manually tabbed/clicked a target and casts a `rowTarget === 'back'`
 * skill, omits `targetIndex` (`undefined`) so `src/sim` automatically snipes the back foe.
 */
export function resolveSkillDispatchTargetIndex(input: {
  readonly skillRowTarget?: 'front' | 'back';
  readonly selectedTargetIndex: number;
  readonly hasManualTargetSelection: boolean;
}): number | undefined {
  if (!input.hasManualTargetSelection && input.skillRowTarget === 'back') {
    return undefined;
  }
  return input.selectedTargetIndex;
}

const BATTLE_OUTRO_BLOCKED_KEY_CODES: ReadonlySet<string> = new Set([
  'Space',
  'Enter',
  'NumpadEnter',
  'KeyJ',
  'KeyK',
  'KeyL',
  'KeyP',
  'KeyF',
  'Tab',
  'KeyQ',
  'Digit1',
  'Digit2',
  'Digit3',
  'Numpad1',
  'Numpad2',
  'Numpad3',
]);

/**
 * Identifies battle-overlapping keys that must be swallowed while the post-battle
 * victory/pact outro is active so rapid taps on a killing blow never cancel the outro
 * or leak explore `wait`/`interact`/`flee` commands into `step()`.
 */
export function isBattleOutroBlockedKey(code: string): boolean {
  return BATTLE_OUTRO_BLOCKED_KEY_CODES.has(code);
}

/**
 * Determines whether a non-turn-consuming target-cycle action (`[Tab]`/`[Q]` or HUD target button)
 * that skips an active battle entrance should also immediately cycle targets in the same action.
 * Returns `true` ONLY during `'arrive'`, when the battle stage, enemies, and binding bar are already
 * visibly landed; never during opaque `'alert'` or `'wipe'` (blind skip-only) or `'idle'`.
 */
export function shouldForwardTargetCycleAfterEntranceSkip(
  phase: BattleEntrancePhase,
): boolean {
  return phase === 'arrive';
}

export interface PactReplaceTriggerInput {
  readonly isPreview: boolean;
  readonly phase: RunState['phase'];
  readonly partySize: number;
  readonly partyMaxSize?: number;
  readonly hasLivingActiveMember: boolean;
  readonly hasLivingEnemy: boolean;
  readonly pactConditionMet: boolean;
  readonly pactAttempts: number;
  readonly maxPactAttempts: number;
}

/**
 * Determines whether pressing `[P]` / clicking `[P] 结契` should open the full-party
 * replacement slot picker modal instead of dispatching `attempt_pact` immediately.
 */
export function shouldOpenPactReplaceModal(input: PactReplaceTriggerInput): boolean {
  if (input == null || typeof input !== 'object') {
    return false;
  }
  try {
    const cap = input.partyMaxSize ?? 3;
    return (
      !input.isPreview &&
      input.phase === 'battle' &&
      input.partySize >= cap &&
      input.hasLivingActiveMember &&
      input.hasLivingEnemy &&
      input.pactConditionMet &&
      input.pactAttempts < input.maxPactAttempts
    );
  } catch {
    return false;
  }
}

export interface PactReplaceSlotCandidate {
  readonly speciesId: string;
  readonly hp: number;
  readonly maxHp: number;
}

function resolveRarityRank(rarity: Rarity | undefined): number {
  if (rarity === 'boss') return 4;
  if (rarity === 'rare') return 3;
  if (rarity === 'uncommon') return 2;
  return 1;
}

/**
 * Read-only presentation mirror of the engine's default full-party replacement slot priority:
 * first fainted slot, else weakest bench slot (lowest rarity, then lowest HP ratio, then higher slot index).
 * Never recommends a living active combatant.
 */
export function resolveRecommendedPactReplaceSlot(
  members: readonly (PactReplaceSlotCandidate | null | undefined)[],
  activeIndex: number,
  rarityBySpecies?: ReadonlyMap<string, Rarity>,
): number {
  const maxScan = safeArrayLenBounded(members);
  if (maxScan === 0) {
    return -1;
  }
  const hasRarityMap = rarityBySpecies != null && typeof rarityBySpecies === 'object';
  let weakestBenchIdx = -1;
  let weakestRank = Number.MAX_SAFE_INTEGER;
  let weakestHp = 0;
  let weakestMaxHp = 1;

  for (let idx = 0; idx < maxScan; idx += 1) {
    const member = readOwnArrayElement(members, idx) as PactReplaceSlotCandidate | null | undefined;
    if (member == null || typeof member !== 'object') {
      continue;
    }
    let rawHp: unknown;
    let rawMaxHp: unknown;
    let rawSpeciesId: unknown;
    try {
      rawHp = member.hp;
      if (!(typeof rawHp === 'number' && rawHp > 0)) {
        return idx;
      }
      if (idx === activeIndex) {
        continue;
      }
      rawMaxHp = member.maxHp;
      rawSpeciesId = member.speciesId;
    } catch {
      continue;
    }

    let rarity: Rarity | undefined;
    if (hasRarityMap && typeof rawSpeciesId === 'string') {
      try {
        if (typeof rarityBySpecies.get === 'function') {
          rarity = rarityBySpecies.get(rawSpeciesId);
        }
      } catch {
        rarity = undefined;
      }
    }
    const rank = resolveRarityRank(rarity);
    const safeMaxHp =
      typeof rawMaxHp === 'number' && Number.isFinite(rawMaxHp)
        ? Math.max(1, Math.floor(rawMaxHp))
        : 1;
    const safeHp = Number.isFinite(rawHp)
      ? Math.max(0, Math.floor(rawHp))
      : rawHp === Number.POSITIVE_INFINITY
        ? safeMaxHp
        : 0;

    let isLowerPriority = false;
    if (weakestBenchIdx === -1) {
      isLowerPriority = true;
    } else if (rank !== weakestRank) {
      isLowerPriority = rank < weakestRank;
    } else {
      const curRatioCross = BigInt(safeHp) * BigInt(weakestMaxHp);
      const bestRatioCross = BigInt(weakestHp) * BigInt(safeMaxHp);
      if (curRatioCross !== bestRatioCross) {
        isLowerPriority = curRatioCross < bestRatioCross;
      } else {
        isLowerPriority = idx > weakestBenchIdx;
      }
    }
    if (isLowerPriority) {
      weakestBenchIdx = idx;
      weakestRank = rank;
      weakestHp = safeHp;
      weakestMaxHp = safeMaxHp;
    }
  }

  return weakestBenchIdx;
}

export interface BackRowSnipeTargetInput {
  readonly enemies: ReadonlyArray<
    { readonly hp: number; readonly row: 'front' | 'back' } | null | undefined
  >;
  readonly primarySkillRowTarget?: 'front' | 'back' | undefined;
  readonly hasManualTargetSelection: boolean;
  readonly selectedTargetIndex?: number;
}

/**
 * Returns the back-row enemy index automatically targeted by the active creature's default `[J]`
 * skill ONLY when `!hasManualTargetSelection`, `enemies.length >= 2`, at least two enemies are
 * living with a living back-row enemy, and the primary `[J]` skill has `rowTarget === 'back'`.
 * Returns `null` when manually targeted, front-row/neutral `[J]`, solo enemy, or back enemy fainted.
 */
export function resolveBackRowSnipeTargetIndex(
  input: BackRowSnipeTargetInput,
): number | null {
  if (input == null || typeof input !== 'object') {
    return null;
  }
  let hasManual: unknown;
  let rowTarget: unknown;
  let rawEnemies: unknown;
  let rawSelectedIdx: unknown;
  try {
    hasManual = input.hasManualTargetSelection;
    rowTarget = input.primarySkillRowTarget;
    if (hasManual || rowTarget !== 'back') {
      return null;
    }
    rawEnemies = input.enemies;
    rawSelectedIdx = input.selectedTargetIndex;
  } catch {
    return null;
  }
  const maxScan = safeArrayLenBounded(rawEnemies);
  if (maxScan < 2) {
    return null;
  }
  const enemies = rawEnemies as ReadonlyArray<
    { readonly hp: number; readonly row: 'front' | 'back' } | null | undefined
  >;
  let livingCount = 0;
  let backIdx = -1;
  for (let i = 0; i < maxScan; i += 1) {
    const foe = readOwnArrayElement(enemies, i) as
      | { readonly hp: number; readonly row: 'front' | 'back' }
      | null
      | undefined;
    if (foe == null || typeof foe !== 'object') {
      continue;
    }
    let rawHp: unknown;
    let rawRow: unknown;
    try {
      rawHp = foe.hp;
      if (typeof rawHp !== 'number' || !Number.isFinite(rawHp) || rawHp <= 0) {
        continue;
      }
      rawRow = backIdx === -1 ? foe.row : undefined;
    } catch {
      continue;
    }
    livingCount += 1;
    if (backIdx === -1 && rawRow === 'back') {
      backIdx = i;
    }
  }
  if (livingCount < 2 || backIdx === -1) {
    return null;
  }
  if (rawSelectedIdx !== undefined && backIdx === rawSelectedIdx) {
    return null;
  }
  return backIdx;
}

export interface BackFoeMiniToken {
  readonly text: string;
  readonly color: string;
}

/**
 * Builds the compact status/bond token row for a back-row foe mini-plate (max 3 slots,
 * with `+N` overflow). Prepends `bondStatusBadge` so X-P2-1 per-enemy bond progress stays
 * visible ahead of secondary statuses and skips redundant `弱N` when already shown by `弱x/y`.
 */
export function buildBackFoeMiniTokens(
  foe: Pick<UnitView, 'weakness' | 'statuses' | 'bondStatusBadge'>,
): readonly BackFoeMiniToken[] {
  if (foe == null || typeof foe !== 'object') {
    return [];
  }
  const allTokens: BackFoeMiniToken[] = [];
  let bondBadge: unknown;
  let rawWeakness: unknown;
  let rawStatuses: unknown;
  try {
    bondBadge = foe.bondStatusBadge;
    rawWeakness = foe.weakness;
    rawStatuses = foe.statuses;
  } catch {
    return [];
  }

  let bondLabel: string | null = null;
  let bondMet = false;
  if (bondBadge != null && typeof bondBadge === 'object') {
    try {
      const rec = bondBadge as Record<string, unknown>;
      const rawLabel = rec['label'];
      if (typeof rawLabel === 'string' && rawLabel.trim().length > 0) {
        bondLabel = rawLabel.trim();
        bondMet = rec['met'] === true;
      }
    } catch {
      bondLabel = null;
    }
  }
  if (bondLabel !== null) {
    allTokens.push({
      text: bondLabel,
      color: bondMet ? PALETTE.allyTeal : PALETTE.amberPrimary,
    });
  }

  const safeWeak =
    typeof rawWeakness === 'number' && Number.isFinite(rawWeakness)
      ? Math.max(0, Math.floor(rawWeakness))
      : 0;
  if (safeWeak > 0 && !(bondLabel !== null && bondLabel.startsWith('弱'))) {
    allTokens.push({ text: `弱${safeWeak}`, color: PALETTE.weaknessViolet });
  }

  const maxStatuses = safeArrayLenBounded(rawStatuses);
  if (maxStatuses > 0) {
    const statuses = rawStatuses as readonly (
      | NonNullable<UnitView['statuses']>[number]
      | null
      | undefined
    )[];
    for (let i = 0; i < maxStatuses; i += 1) {
      const st = readOwnArrayElement(statuses, i) as
        | NonNullable<UnitView['statuses']>[number]
        | null
        | undefined;
      if (st == null || typeof st !== 'object') {
        continue;
      }
      let rawShortLabel: unknown;
      let rawStacks: unknown;
      let rawId: unknown;
      let rawTone: unknown;
      try {
        rawShortLabel = st.shortLabel;
        rawStacks = st.stacks;
        rawId = st.id;
        rawTone = st.tone;
      } catch {
        continue;
      }
      if (
        typeof rawShortLabel !== 'string' ||
        rawShortLabel.trim().length === 0 ||
        typeof rawStacks !== 'number' ||
        !Number.isFinite(rawStacks) ||
        Math.floor(rawStacks) <= 0
      ) {
        continue;
      }
      const stStacks = Math.floor(rawStacks);
      const stSuffix = rawId === 'seal' && stStacks >= 3 ? '↓' : '';
      allTokens.push({
        text: `${rawShortLabel.trim()}${stStacks}${stSuffix}`,
        color:
          rawTone === 'corrode'
            ? PALETTE.clanCorrode
            : rawTone === 'seal'
              ? PALETTE.amberBright
              : rawTone === 'echo'
                ? PALETTE.clanEcho
                : rawTone === 'ember'
                  ? PALETTE.clanEmber
                  : PALETTE.dangerCoral,
      });
    }
  }

  if (allTokens.length > 3) {
    return [
      ...allTokens.slice(0, 2),
      { text: `+${allTokens.length - 2}`, color: PALETTE.textSecondary },
    ];
  }
  return allTokens;
}

/**
 * Fits already-capped back-row mini-plate tokens into `maxWidth` pixels, replacing any
 * overflowing trailing tokens with an explicit `+N` indicator rather than dropping them silently.
 */
export function fitBackFoeMiniTokens(
  tokens: readonly BackFoeMiniToken[],
  widths: readonly number[],
  maxWidth: number,
  gapPx: number,
  overflowBadgeWidthPx = 24,
): readonly BackFoeMiniToken[] {
  if (!isSafeArray(tokens)) {
    return [];
  }
  const rawTokenLen = readSafeArrayLen(tokens);
  if (rawTokenLen === null || rawTokenLen <= 0) {
    return [];
  }
  const tokenScanLen = Math.min(rawTokenLen, MAX_COACH_ARRAY_SCAN);
  const widthCount = safeArrayLenBounded(widths);
  const safeGap = Number.isFinite(gapPx) && gapPx > 0 ? gapPx : 0;
  const safeOverflowW =
    Number.isFinite(overflowBadgeWidthPx) && overflowBadgeWidthPx > 0 ? overflowBadgeWidthPx : 24;

  const validTokens: BackFoeMiniToken[] = [];
  const validWidths: number[] = [];
  let totalW = 0;
  for (let i = 0; i < tokenScanLen; i += 1) {
    const tok = readOwnArrayElement(tokens, i);
    if (tok == null || typeof tok !== 'object') {
      continue;
    }
    const rawW = i < widthCount ? readOwnArrayElement(widths, i) : 0;
    const w = typeof rawW === 'number' && Number.isFinite(rawW) && rawW > 0 ? rawW : 0;
    if (validTokens.length > 0) {
      totalW += safeGap;
    }
    totalW += w;
    validTokens.push(tok as BackFoeMiniToken);
    validWidths.push(w);
  }

  const presentCount = validTokens.length;
  if (presentCount === 0) {
    return [];
  }
  const isDenseExact = rawTokenLen === presentCount;
  if (presentCount <= 1 || !Number.isFinite(maxWidth) || maxWidth <= 0 || totalW <= maxWidth) {
    return isDenseExact ? tokens : validTokens;
  }

  // Keep as many leading tokens as fit alongside a trailing `+N` overflow badge (always keep token 0).
  const kept: BackFoeMiniToken[] = [];
  let usedW = 0;
  for (let i = 0; i < presentCount; i += 1) {
    const tok = validTokens[i]!;
    const w = validWidths[i]!;
    const remainingAfter = presentCount - 1 - i;
    const neededWithOverflow =
      usedW + (kept.length > 0 ? safeGap : 0) + w + (remainingAfter > 0 ? safeGap + safeOverflowW : 0);
    if (i === 0 || neededWithOverflow <= maxWidth) {
      usedW += (kept.length > 0 ? safeGap : 0) + w;
      kept.push(tok);
    } else {
      break;
    }
  }

  const droppedCount = presentCount - kept.length;
  if (droppedCount <= 0) {
    return kept;
  }
  // If the last valid token was already `+K`, merge counts cleanly into `+(K + droppedCount - 1)`
  let lastText: string | null = null;
  const lastValid = validTokens[presentCount - 1]!;
  try {
    const rawT = lastValid.text;
    if (typeof rawT === 'string') {
      lastText = rawT;
    }
  } catch {
    lastText = null;
  }
  const existingPlus = lastText !== null ? /^\+(\d+)$/.exec(lastText) : null;
  const totalOverflow = existingPlus ? Number(existingPlus[1]) + (droppedCount - 1) : droppedCount;
  return [...kept, { text: `+${totalOverflow}`, color: PALETTE.textSecondary }];
}

/**
 * Terminal resting pose for defeated units matching the end of `defeat_fade` in `vfx.ts`,
 * preventing fallen combatants from popping back upright after the collapse tween completes.
 */
export const FAINTED_RESTING_POSE = Object.freeze({
  offsetY: 27,
  scaleX: 0.86,
  scaleY: 0.68,
  alpha: 0.22,
});

/**
 * Resolves which ally occupies the front pedestal on the battle stage.
 * Always keeps the engine-designated `isActive` ally on the front pedestal even when fainted
 * (`hp <= 0`), so a bench creature is never visually promoted before the player executes
 * `switch_active`.
 */
export function resolveBattleFrontAllyIndex(allies: readonly UnitView[]): number {
  const maxScan = safeArrayLenBounded(allies);
  if (maxScan === 0) {
    return -1;
  }
  let firstLivingIdx = -1;
  let firstValidIdx = -1;
  for (let i = 0; i < maxScan; i += 1) {
    const u = readOwnArrayElement(allies, i);
    if (!isSafePlainObject(u)) {
      continue;
    }
    let isActive = false;
    try {
      isActive = u['isActive'] === true;
    } catch {
      continue;
    }
    if (isActive) {
      return i;
    }
    if (firstValidIdx < 0) {
      firstValidIdx = i;
    }
    if (firstLivingIdx < 0) {
      let rawHp: unknown;
      try {
        rawHp = u['hp'];
      } catch {
        continue;
      }
      if (typeof rawHp === 'number' && Number.isFinite(rawHp) && rawHp > 0) {
        firstLivingIdx = i;
      }
    }
  }
  return firstLivingIdx >= 0 ? firstLivingIdx : firstValidIdx;
}

/**
 * Aligns battle SFX cue delay (seconds) with staggered `motionDelayMs`, adding a small
 * 55ms intra-beat micro-stagger only for repeated `hit-light` cues within the same beat.
 */
export function computeBattleAudioDelaySec(
  motionDelayMs: number,
  mappedCue: string | null,
  hitLightIntraBeatIdx: number,
): number | undefined {
  const baseSec =
    Number.isFinite(motionDelayMs) && motionDelayMs > 0 ? motionDelayMs / 1000 : 0;
  const microSec =
    mappedCue === 'hit-light' && hitLightIntraBeatIdx > 0
      ? Math.min(0.33, hitLightIntraBeatIdx * 0.055)
      : 0;
  const totalSec = baseSec + microSec;
  return totalSec > 0 ? totalSec : undefined;
}

/**
 * Disambiguates the gold primary target lock pill on the front enemy during dual-reticle
 * battles: when the active unit's default `[J]` skill auto-snipes the back row (drawing
 * the cyan `[J] 越排目标` pill on the back foe), labels the front enemy `'◎ 结契 / 主选'`
 * so players immediately know `[J]` hits the back row while `[K]/[L]/[P]` target the front.
 */
export function resolveFrontTargetReticleLabel(hasAutoBackSnipe: boolean): string {
  return hasAutoBackSnipe ? '◎ 结契 / 主选' : '◎ 攻击目标';
}

/**
 * Formats the crisp explore-phase whisper confirming a zero-turn pre-battle lead swap.
 */
export function formatExploreLeadSwapWhisper(
  speciesName: string,
  element: ElementId,
  tick?: number,
): string {
  const safeName = speciesName.trim().length > 0 ? speciesName.trim() : '夜兽';
  const elLabel = `${ELEMENT_LABELS[element]}行`;
  const prefix =
    typeof tick === 'number' && Number.isFinite(tick) && tick > 0 ? `#${Math.floor(tick)} ` : '';
  return `${prefix}已换「${safeName}」（${elLabel}）领队 · 下战首发免耗回合`;
}

export interface ExploreLeadSwapGuardContext {
  readonly isPreview: boolean;
  readonly phase: RunState['phase'] | 'base_camp' | undefined;
  readonly codexOpen: boolean;
  readonly shrineOfferOpen: boolean;
  readonly sanctuaryOpen: boolean;
  readonly pactReplaceOpen: boolean;
  readonly settlementOpen: boolean;
  readonly hasPendingShrineOffer: boolean;
  readonly hasPendingSanctuary: boolean;
  readonly battleEntranceActive?: boolean;
  readonly targetIndex?: number;
  readonly activeIndex?: number;
  readonly members?: readonly { readonly hp: number }[];
}

const MAX_EXPLORE_LEAD_SWAP_MEMBERS = 64;

/**
 * Pure guard determining whether explore-phase `[1]/[2]/[3]` or party-slot lead swaps
 * are permitted (strictly blocked whenever any overlay/modal, battle entrance, pending
 * shrine/sanctuary, or invalid/already-active/fainted target slot is selected).
 */
export function canDispatchExploreLeadSwap(ctx: ExploreLeadSwapGuardContext): boolean {
  if (ctx == null || typeof ctx !== 'object') {
    return false;
  }
  try {
    const isPreview = ctx.isPreview;
    const phase = ctx.phase;
    const codexOpen = ctx.codexOpen;
    const shrineOfferOpen = ctx.shrineOfferOpen;
    const sanctuaryOpen = ctx.sanctuaryOpen;
    const pactReplaceOpen = ctx.pactReplaceOpen;
    const settlementOpen = ctx.settlementOpen;
    const hasPendingShrineOffer = ctx.hasPendingShrineOffer;
    const hasPendingSanctuary = ctx.hasPendingSanctuary;
    const battleEntranceActive = ctx.battleEntranceActive;
    if (
      isPreview ||
      phase !== 'explore' ||
      codexOpen ||
      shrineOfferOpen ||
      sanctuaryOpen ||
      pactReplaceOpen ||
      settlementOpen ||
      hasPendingShrineOffer ||
      hasPendingSanctuary ||
      battleEntranceActive === true
    ) {
      return false;
    }

    const targetIndex = ctx.targetIndex;
    const activeIndex = ctx.activeIndex;
    const members = ctx.members;

    if (members !== undefined && !Array.isArray(members)) {
      return false;
    }
    if (targetIndex !== undefined) {
      if (
        typeof targetIndex !== 'number' ||
        !Number.isInteger(targetIndex) ||
        targetIndex < 0 ||
        targetIndex >= MAX_EXPLORE_LEAD_SWAP_MEMBERS ||
        targetIndex === activeIndex
      ) {
        return false;
      }
      if (members !== undefined) {
        const rawLen = members.length;
        const boundedLen =
          typeof rawLen === 'number' && Number.isFinite(rawLen) && rawLen > 0
            ? Math.min(Math.floor(rawLen), MAX_EXPLORE_LEAD_SWAP_MEMBERS)
            : 0;
        if (
          targetIndex >= boundedLen ||
          !Object.prototype.hasOwnProperty.call(members, targetIndex)
        ) {
          return false;
        }
        const target = members[targetIndex];
        if (target == null || typeof target !== 'object') {
          return false;
        }
        const hp = target.hp;
        if (typeof hp !== 'number' || !Number.isFinite(hp) || hp <= 0) {
          return false;
        }
      }
    }
    return true;
  } catch {
    return false;
  }
}

export type RoamerScoutTone = 'advantage' | 'danger' | 'neutral';

export interface RoamerScoutEncounterCandidate {
  readonly id: string;
  readonly speciesId: string;
  readonly pos: Point2D;
  readonly tier: EncounterTier;
  readonly aiState?: 'idle' | 'chasing';
  readonly chasing?: boolean;
  readonly resolved?: boolean;
  readonly element?: ElementId;
}

export interface RoamerScoutPartyMember {
  readonly speciesId?: string;
  readonly element: ElementId;
  readonly hp: number;
}

export interface NearbyRoamerScoutCodexInput {
  readonly discoveredSpeciesIds?: ReadonlySet<string> | readonly string[];
  readonly entries?: RunState['codex']['entries'];
}

export interface NearbyRoamerScoutInput {
  readonly phase: RunState['phase'] | 'base_camp';
  readonly modalOpen?: boolean;
  readonly playerPos: Point2D;
  readonly encounters: readonly RoamerScoutEncounterCandidate[];
  readonly width?: number;
  readonly height?: number;
  readonly visible?: readonly boolean[];
  readonly fog?: readonly FogState[];
  readonly tiles?: readonly TileKind[] | readonly unknown[];
  readonly isTileVisible?: (pos: Point2D) => boolean;
  readonly party: {
    readonly members: readonly RoamerScoutPartyMember[];
    readonly activeIndex: number;
  };
  readonly codex?: NearbyRoamerScoutCodexInput;
  readonly content?: ContentPack;
  readonly maxRange?: number;
}

export interface NearbyRoamerScoutView {
  readonly encounterId: string;
  readonly speciesId: string;
  readonly pos: Point2D;
  readonly distance: number;
  readonly tier: EncounterTier;
  readonly isBoss: boolean;
  readonly isChasing: boolean;
  readonly discovered: boolean;
  readonly displayName: string;
  readonly element: ElementId;
  readonly elementLabel: string;
  readonly matchup: WuXingRelation;
  readonly tone: RoamerScoutTone;
  readonly counterSlotNumber: number | null;
  readonly matchupTag: string;
  readonly label: string;
}

const DEFAULT_ROAMER_SCOUT_MAX_RANGE = 6;
const MAX_ROAMER_SCOUT_ENCOUNTERS = 128;
const MAX_ROAMER_SCOUT_PARTY_MEMBERS = 64;
const MAX_ROAMER_SCOUT_CODEX_IDS = 512;
const MAX_ROAMER_SCOUT_SPECIES_ENTRIES = 512;
const ROAMER_BFS_DETOUR_TOLERANCE = 2;
const MAX_ROAMER_BFS_DEPTH = 32;
const MAX_ROAMER_BFS_GRID_CELLS = 4096;
const ROAMER_BFS_WALL = 0xfffe;
const ROAMER_BFS_BLOCKED = 0xffff;
const ROAMER_BFS_VISITED = new Uint32Array(MAX_ROAMER_BFS_GRID_CELLS);
const ROAMER_BFS_DIST = new Uint16Array(MAX_ROAMER_BFS_GRID_CELLS);
const ROAMER_BFS_QUEUE_X = new Int32Array(MAX_ROAMER_BFS_GRID_CELLS);
const ROAMER_BFS_QUEUE_Y = new Int32Array(MAX_ROAMER_BFS_GRID_CELLS);
const ROAMER_FALLBACK_VISITED = new Uint32Array(MAX_ROAMER_BFS_GRID_CELLS);
const ROAMER_FALLBACK_QUEUE_X = new Int32Array(MAX_ROAMER_BFS_GRID_CELLS);
const ROAMER_FALLBACK_QUEUE_Y = new Int32Array(MAX_ROAMER_BFS_GRID_CELLS);
const ROAMER_FALLBACK_QUEUE_D = new Uint16Array(MAX_ROAMER_BFS_GRID_CELLS);
let roamerBfsVisitStamp = 0;
let roamerFallbackVisitStamp = 0;
let roamerBfsInUse = false;
let roamerBfsHasMalformed = false;
let roamerBfsMalMinX = 0;
let roamerBfsMalMaxX = -1;
let roamerBfsMalMinY = 0;
let roamerBfsMalMaxY = -1;

function isWalkableRoamerTileKind(tile: string): boolean {
  return tile === 'floor' || tile === 'corridor' || tile === 'stairs_down';
}

function readOwnRoamerTileSafe(tiles: readonly unknown[], idx: number): string | null {
  try {
    if (!Object.prototype.hasOwnProperty.call(tiles, idx)) {
      return null;
    }
    const val = tiles[idx];
    return typeof val === 'string' ? val : null;
  } catch {
    return null;
  }
}

/**
 * Populates the zero-allocation single-source 4-neighbor walkable BFS distance grid
 * from `(px, py)` up to `bfsMaxDepth` inside `[minX..maxX] x [minY..maxY]`.
 * Caller MUST hold `roamerBfsInUse === true` and release it in `finally`.
 *
 * Mirrors `WALL_BFS_STEP_CTX` (`[R169-5]`): malformed/hole/throwing cells are marked
 * `ROAMER_BFS_BLOCKED` while tracking `[roamerBfsMalMinX..MaxX] x [MinY..MaxY]` so
 * distant malformed cells never hide clean nearby roamers.
 *
 * Returns a positive stamp on success, or `0` on queue overflow.
 */
function populateRoamerSingleSourceBfs(
  tiles: readonly unknown[],
  width: number,
  height: number,
  px: number,
  py: number,
  bfsMaxDepth: number,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  boxW: number,
): number {
  roamerBfsVisitStamp = (roamerBfsVisitStamp + 1) >>> 0;
  if (roamerBfsVisitStamp === 0) {
    ROAMER_BFS_VISITED.fill(0);
    roamerBfsVisitStamp = 1;
  }
  const stamp = roamerBfsVisitStamp;
  roamerBfsHasMalformed = false;
  roamerBfsMalMinX = width;
  roamerBfsMalMaxX = -1;
  roamerBfsMalMinY = height;
  roamerBfsMalMaxY = -1;
  let head = 0;
  let tail = 0;
  const startLocalIdx = (py - minY) * boxW + (px - minX);
  ROAMER_BFS_VISITED[startLocalIdx] = stamp;
  ROAMER_BFS_DIST[startLocalIdx] = 0;
  ROAMER_BFS_QUEUE_X[tail] = px;
  ROAMER_BFS_QUEUE_Y[tail] = py;
  tail += 1;

  while (head < tail) {
    const cx = ROAMER_BFS_QUEUE_X[head]!;
    const cy = ROAMER_BFS_QUEUE_Y[head]!;
    const cd = ROAMER_BFS_DIST[(cy - minY) * boxW + (cx - minX)]!;
    head += 1;
    const nextDist = cd + 1;
    if (nextDist > bfsMaxDepth) {
      continue;
    }
    for (let dir = 0; dir < 4; dir += 1) {
      const nx = dir === 0 ? cx + 1 : dir === 1 ? cx - 1 : cx;
      const ny = dir === 2 ? cy + 1 : dir === 3 ? cy - 1 : cy;
      if (nx < minX || nx > maxX || ny < minY || ny > maxY) {
        continue;
      }
      const nLocalIdx = (ny - minY) * boxW + (nx - minX);
      if (ROAMER_BFS_VISITED[nLocalIdx] === stamp) {
        continue;
      }
      const tile = readOwnRoamerTileSafe(tiles, ny * width + nx);
      ROAMER_BFS_VISITED[nLocalIdx] = stamp;
      if (tile === null) {
        ROAMER_BFS_DIST[nLocalIdx] = ROAMER_BFS_BLOCKED;
        roamerBfsHasMalformed = true;
        if (nx < roamerBfsMalMinX) roamerBfsMalMinX = nx;
        if (nx > roamerBfsMalMaxX) roamerBfsMalMaxX = nx;
        if (ny < roamerBfsMalMinY) roamerBfsMalMinY = ny;
        if (ny > roamerBfsMalMaxY) roamerBfsMalMaxY = ny;
        continue;
      }
      if (!isWalkableRoamerTileKind(tile)) {
        ROAMER_BFS_DIST[nLocalIdx] = tile === 'wall' ? ROAMER_BFS_WALL : ROAMER_BFS_BLOCKED;
        continue;
      }
      if (tail >= MAX_ROAMER_BFS_GRID_CELLS) {
        return 0;
      }
      ROAMER_BFS_DIST[nLocalIdx] = nextDist;
      ROAMER_BFS_QUEUE_X[tail] = nx;
      ROAMER_BFS_QUEUE_Y[tail] = ny;
      tail += 1;
    }
  }
  return stamp;
}

/**
 * Tight per-candidate 1-tile padded bounding-box BFS fallback when the candidate's
 * padded box overlaps a malformed cell encountered during single-source BFS.
 * Fails closed (`-2`) if any cell visited inside this candidate's padded box is malformed.
 */
function resolveRoamerBoxFallbackWalkDist(
  tiles: readonly unknown[],
  width: number,
  px: number,
  py: number,
  ex: number,
  ey: number,
  directDist: number,
  maxAllowedWalkDist: number,
  candMinX: number,
  candMaxX: number,
  candMinY: number,
  candMaxY: number,
): number {
  const targetTile = readOwnRoamerTileSafe(tiles, ey * width + ex);
  if (targetTile === null) {
    return -2;
  }
  if (!isWalkableRoamerTileKind(targetTile) && targetTile !== 'wall') {
    return -1;
  }
  if (directDist === 0) {
    return 0;
  }
  if (directDist === 1) {
    return 1 <= maxAllowedWalkDist ? 1 : -1;
  }
  const candBoxW = candMaxX - candMinX + 1;
  const candBoxArea = candBoxW * (candMaxY - candMinY + 1);
  if (candBoxArea <= 0 || candBoxArea > MAX_ROAMER_BFS_GRID_CELLS) {
    return -2;
  }
  roamerFallbackVisitStamp = (roamerFallbackVisitStamp + 1) >>> 0;
  if (roamerFallbackVisitStamp === 0) {
    ROAMER_FALLBACK_VISITED.fill(0);
    roamerFallbackVisitStamp = 1;
  }
  const fbStamp = roamerFallbackVisitStamp;
  let head = 0;
  let tail = 0;
  ROAMER_FALLBACK_VISITED[(py - candMinY) * candBoxW + (px - candMinX)] = fbStamp;
  ROAMER_FALLBACK_QUEUE_X[tail] = px;
  ROAMER_FALLBACK_QUEUE_Y[tail] = py;
  ROAMER_FALLBACK_QUEUE_D[tail] = 0;
  tail += 1;

  while (head < tail) {
    const cx = ROAMER_FALLBACK_QUEUE_X[head]!;
    const cy = ROAMER_FALLBACK_QUEUE_Y[head]!;
    const cd = ROAMER_FALLBACK_QUEUE_D[head]!;
    head += 1;
    const nextDist = cd + 1;
    if (nextDist > maxAllowedWalkDist) {
      continue;
    }
    for (let dir = 0; dir < 4; dir += 1) {
      const nx = dir === 0 ? cx + 1 : dir === 1 ? cx - 1 : cx;
      const ny = dir === 2 ? cy + 1 : dir === 3 ? cy - 1 : cy;
      if (nx < candMinX || nx > candMaxX || ny < candMinY || ny > candMaxY) {
        continue;
      }
      if (nx === ex && ny === ey) {
        return nextDist;
      }
      const rem = Math.abs(ex - nx) + Math.abs(ey - ny);
      if (nextDist + rem > maxAllowedWalkDist) {
        continue;
      }
      const localIdx = (ny - candMinY) * candBoxW + (nx - candMinX);
      if (ROAMER_FALLBACK_VISITED[localIdx] === fbStamp) {
        continue;
      }
      ROAMER_FALLBACK_VISITED[localIdx] = fbStamp;
      const tile = readOwnRoamerTileSafe(tiles, ny * width + nx);
      if (tile === null) {
        return -2;
      }
      if (!isWalkableRoamerTileKind(tile)) {
        continue;
      }
      if (tail >= MAX_ROAMER_BFS_GRID_CELLS) {
        return -2;
      }
      ROAMER_FALLBACK_QUEUE_X[tail] = nx;
      ROAMER_FALLBACK_QUEUE_Y[tail] = ny;
      ROAMER_FALLBACK_QUEUE_D[tail] = nextDist;
      tail += 1;
    }
  }
  return -1;
}

/**
 * Looks up the bounded walkable step distance from `(px, py)` to `(ex, ey)` using the
 * active single-source BFS stamp (falling back to tight per-candidate padded box BFS
 * only when the candidate's padded box intersects a malformed tile).
 *
 * Returns:
 * - `>= 0`: honest walkable step distance within `min(directDist + 2, bfsMaxDepth)`.
 * - `-1`: wall-separated, out-of-bounds, unknown non-walkable tile, or detour too long (skip).
 * - `-2`: malformed/hole/throwing tile read affecting this candidate (skip candidate).
 */
function resolveRoamerBfsWalkDist(
  tiles: readonly unknown[],
  width: number,
  height: number,
  px: number,
  py: number,
  stamp: number,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  boxW: number,
  ex: number,
  ey: number,
  directDist: number,
  bfsMaxDepth: number,
): number {
  if (ex < 0 || ey < 0 || ex >= width || ey >= height) {
    return -1;
  }
  if (ex < minX || ex > maxX || ey < minY || ey > maxY) {
    return -1;
  }
  const maxAllowedWalkDist = Math.min(directDist + ROAMER_BFS_DETOUR_TOLERANCE, bfsMaxDepth);
  const candMinX = Math.max(0, Math.min(px, ex) - 1);
  const candMaxX = Math.min(width - 1, Math.max(px, ex) + 1);
  const candMinY = Math.max(0, Math.min(py, ey) - 1);
  const candMaxY = Math.min(height - 1, Math.max(py, ey) + 1);
  const boxDisjointFromMalformed =
    !roamerBfsHasMalformed ||
    candMaxX < roamerBfsMalMinX ||
    candMinX > roamerBfsMalMaxX ||
    candMaxY < roamerBfsMalMinY ||
    candMinY > roamerBfsMalMaxY;
  if (!boxDisjointFromMalformed) {
    return resolveRoamerBoxFallbackWalkDist(
      tiles,
      width,
      px,
      py,
      ex,
      ey,
      directDist,
      maxAllowedWalkDist,
      candMinX,
      candMaxX,
      candMinY,
      candMaxY,
    );
  }
  const localIdx = (ey - minY) * boxW + (ex - minX);
  if (ROAMER_BFS_VISITED[localIdx] === stamp) {
    const cachedDist = ROAMER_BFS_DIST[localIdx]!;
    if (cachedDist < ROAMER_BFS_WALL) {
      return cachedDist <= maxAllowedWalkDist ? cachedDist : -1;
    }
    if (cachedDist === ROAMER_BFS_BLOCKED) {
      return -1;
    }
    // `cachedDist === ROAMER_BFS_WALL`: real sim floors never place encounters on `'wall'`,
    // but legacy synthetic ExploreScene tests can place a fixture directly on a room's
    // reachable inner wall face. Allow ONLY when directly adjacent to a reachable walkable
    // cell within detour tolerance (never across a dividing wall).
    let minAdj = ROAMER_BFS_WALL;
    for (let dir = 0; dir < 4; dir += 1) {
      const ax = dir === 0 ? ex + 1 : dir === 1 ? ex - 1 : ex;
      const ay = dir === 2 ? ey + 1 : dir === 3 ? ey - 1 : ey;
      if (ax < minX || ax > maxX || ay < minY || ay > maxY) {
        continue;
      }
      const adjLocalIdx = (ay - minY) * boxW + (ax - minX);
      if (ROAMER_BFS_VISITED[adjLocalIdx] === stamp) {
        const adjDist = ROAMER_BFS_DIST[adjLocalIdx]!;
        if (adjDist < minAdj) {
          minAdj = adjDist;
        }
      }
    }
    if (minAdj < ROAMER_BFS_WALL) {
      const wallAdjDist = minAdj + 1;
      return wallAdjDist <= maxAllowedWalkDist ? wallAdjDist : -1;
    }
    return -1;
  }
  const targetTile = readOwnRoamerTileSafe(tiles, ey * width + ex);
  if (targetTile === null) {
    return -2;
  }
  return -1;
}
interface CachedSpeciesLookupEntry {
  readonly map: ReadonlyMap<string, SpeciesDef>;
  readonly probeNodes: readonly object[];
}

const SPECIES_LOOKUP_CACHE = new WeakMap<
  readonly SpeciesDef[],
  CachedSpeciesLookupEntry
>();

let defaultSpeciesLookupMap: ReadonlyMap<string, SpeciesDef> | null = null;
let trustedContentPackSpeciesSet: WeakSet<object> | null = null;

function getDefaultSpeciesLookupMap(): ReadonlyMap<string, SpeciesDef> {
  if (defaultSpeciesLookupMap !== null) {
    return defaultSpeciesLookupMap;
  }
  const map = new Map<string, SpeciesDef>();
  const species = CONTENT_PACK.species;
  const cap = Math.min(species.length, MAX_ROAMER_SCOUT_SPECIES_ENTRIES);
  for (let i = 0; i < cap; i += 1) {
    const sp = species[i];
    if (sp !== undefined && typeof sp.id === 'string' && sp.id.length > 0) {
      map.set(sp.id, sp);
    }
  }
  defaultSpeciesLookupMap = map;
  return map;
}

function getTrustedContentPackSpeciesSet(): WeakSet<object> {
  if (trustedContentPackSpeciesSet !== null) {
    return trustedContentPackSpeciesSet;
  }
  const set = new WeakSet<object>();
  set.add(CONTENT_PACK.species);
  for (let i = 0; i < CONTENT_PACK.species.length; i += 1) {
    const sp = CONTENT_PACK.species[i];
    if (sp != null && typeof sp === 'object') {
      set.add(sp);
    }
  }
  trustedContentPackSpeciesSet = set;
  return set;
}

function assertSpeciesLookupNodesAlive(nodes: readonly object[]): void {
  for (let i = 0; i < nodes.length; i += 1) {
    Object.getPrototypeOf(nodes[i]!);
  }
}

function buildSpeciesLookupStrict(content?: ContentPack): ReadonlyMap<string, SpeciesDef> | null {
  if (content === CONTENT_PACK) {
    return getDefaultSpeciesLookupMap();
  }
  if (content == null || (typeof content !== 'object' && typeof content !== 'function')) {
    return null;
  }
  Object.getPrototypeOf(content);
  const species = content.species;
  if (species === CONTENT_PACK.species) {
    return getDefaultSpeciesLookupMap();
  }
  if (!Array.isArray(species)) {
    return null;
  }
  const cached = SPECIES_LOOKUP_CACHE.get(species);
  if (cached !== undefined) {
    if (cached.probeNodes.length > 0) {
      try {
        assertSpeciesLookupNodesAlive(cached.probeNodes);
      } catch (err) {
        SPECIES_LOOKUP_CACHE.delete(species);
        throw err;
      }
    }
    return cached.map;
  }
  const map = new Map<string, SpeciesDef>();
  const rawLen = species.length;
  const scanCap =
    typeof rawLen === 'number' && Number.isFinite(rawLen) && rawLen > 0
      ? Math.min(Math.floor(rawLen), MAX_ROAMER_SCOUT_SPECIES_ENTRIES)
      : 0;
  let canCache =
    typeof rawLen === 'number' &&
    Number.isInteger(rawLen) &&
    rawLen >= 0 &&
    rawLen <= MAX_ROAMER_SCOUT_SPECIES_ENTRIES &&
    Object.isFrozen(species);
  const trustedSpecies = canCache ? getTrustedContentPackSpeciesSet() : null;
  const probeNodes: object[] = canCache ? [species] : [];
  for (let i = 0; i < scanCap; i += 1) {
    if (canCache) {
      const elemDesc = Object.getOwnPropertyDescriptor(species, i);
      if (elemDesc === undefined) {
        canCache = false;
        continue;
      }
      if (!('value' in elemDesc) || elemDesc.writable || elemDesc.configurable) {
        canCache = false;
      }
    } else if (!Object.prototype.hasOwnProperty.call(species, i)) {
      continue;
    }
    const sp = species[i];
    if (sp != null && typeof sp === 'object') {
      if (canCache) {
        if (!Object.isFrozen(sp)) {
          canCache = false;
        } else {
          const idDesc = Object.getOwnPropertyDescriptor(sp, 'id');
          if (
            idDesc === undefined ||
            !('value' in idDesc) ||
            idDesc.writable ||
            idDesc.configurable
          ) {
            canCache = false;
          } else if (trustedSpecies !== null && !trustedSpecies.has(sp)) {
            probeNodes.push(sp);
          }
        }
      }
      const id = sp.id;
      if (typeof id === 'string' && id.length > 0) {
        map.set(id, sp);
      }
    } else {
      canCache = false;
    }
  }
  if (canCache) {
    assertSpeciesLookupNodesAlive(probeNodes);
    SPECIES_LOOKUP_CACHE.set(species, { map, probeNodes });
  }
  return map;
}

function buildSpeciesLookup(content?: ContentPack): ReadonlyMap<string, SpeciesDef> | null {
  try {
    return buildSpeciesLookupStrict(content);
  } catch {
    return null;
  }
}

function fallbackElementForSpeciesId(speciesId: string): ElementId {
  const lower = speciesId.toLowerCase();
  if (lower.includes('corrode')) return 'water';
  if (lower.includes('seal')) return 'earth';
  if (lower.includes('ember')) return 'fire';
  return 'metal';
}

function isRoamerTileVisibleSnapshot(
  rawX: number,
  rawY: number,
  x: number,
  y: number,
  isTileVisibleFn: ((pos: Point2D) => boolean) | null,
  gridWidth: number,
  gridHeight: number,
  fogGrid: readonly FogState[] | null,
  fogGridLen: number,
  visibleGrid: readonly boolean[] | null,
  visibleGridLen: number,
): boolean {
  if (isTileVisibleFn !== null) {
    return isTileVisibleFn({ x: rawX, y: rawY }) === true;
  }
  if (x < 0 || y < 0 || x >= gridWidth || y >= gridHeight) {
    return false;
  }
  const idx = y * gridWidth + x;
  if (!Number.isSafeInteger(idx) || idx < 0) {
    return false;
  }
  if (fogGrid !== null) {
    return (
      idx < fogGridLen &&
      Object.prototype.hasOwnProperty.call(fogGrid, idx) &&
      fogGrid[idx] === 'visible'
    );
  }
  if (visibleGrid !== null) {
    return (
      idx < visibleGridLen &&
      Object.prototype.hasOwnProperty.call(visibleGrid, idx) &&
      visibleGrid[idx] === true
    );
  }
  return false;
}

function isSpeciesDiscoveredForScout(
  speciesId: string,
  codex: NearbyRoamerScoutCodexInput | undefined,
): boolean {
  if (codex == null || typeof codex !== 'object' || speciesId.length === 0) {
    return false;
  }
  const ids = codex.discoveredSpeciesIds;
  if (ids !== undefined) {
    if (Array.isArray(ids)) {
      const rawLen = ids.length;
      const scanCap =
        typeof rawLen === 'number' && Number.isFinite(rawLen) && rawLen > 0
          ? Math.min(Math.floor(rawLen), MAX_ROAMER_SCOUT_CODEX_IDS)
          : 0;
      for (let i = 0; i < scanCap; i += 1) {
        if (!Object.prototype.hasOwnProperty.call(ids, i)) {
          continue;
        }
        if (ids[i] === speciesId) {
          return true;
        }
      }
      return false;
    }
    if (ids !== null && typeof ids === 'object') {
      const hasFn = (ids as ReadonlySet<string>).has;
      if (typeof hasFn === 'function') {
        return hasFn.call(ids, speciesId) === true;
      }
    }
    return false;
  }
  const entries = codex.entries;
  if (
    entries != null &&
    typeof entries === 'object' &&
    Object.prototype.hasOwnProperty.call(entries, speciesId)
  ) {
    const entry = entries[speciesId];
    if (entry == null || typeof entry !== 'object') {
      return false;
    }
    const seenCount = entry.seenCount;
    const pactedCount = entry.pactedCount;
    return (
      (typeof seenCount === 'number' && Number.isFinite(seenCount) && seenCount > 0) ||
      (typeof pactedCount === 'number' && Number.isFinite(pactedCount) && pactedCount > 0)
    );
  }
  return false;
}

/**
 * Pure read-only explore threat scout helper: selects the highest-priority visible
 * unresolved roamer within Manhattan distance `<= maxRange` (default `6`; chasing roamers
 * take priority, then smallest distance, then deterministic index), enforces anti-spoiler
 * name masking for undiscovered species, and computes WuXing matchup + best living bench
 * counter slot `[1]/[2]/[3]`.
 *
 * When `tiles` is provided, runs at most one zero-allocation bounded 4-neighbor walkable
 * BFS from `playerPos` (matching `[R163-Play-1]` `walkDist <= directDist + 2` parity),
 * filtering out wall-separated roamers and reporting honest walkable step distance.
 */
export function resolveNearbyRoamerScout(
  input: NearbyRoamerScoutInput,
): NearbyRoamerScoutView | null {
  if (input == null || typeof input !== 'object') {
    return null;
  }
  try {
    const phase = input.phase;
    const modalOpen = input.modalOpen;
    if (phase !== 'explore' || modalOpen === true) {
      return null;
    }
    const playerPos = input.playerPos;
    if (playerPos == null || typeof playerPos !== 'object') {
      return null;
    }
    const rawPx = playerPos.x;
    const rawPy = playerPos.y;
    if (
      typeof rawPx !== 'number' ||
      !Number.isFinite(rawPx) ||
      typeof rawPy !== 'number' ||
      !Number.isFinite(rawPy)
    ) {
      return null;
    }

    const party = input.party;
    if (party == null || typeof party !== 'object') {
      return null;
    }
    const members = party.members;
    if (!Array.isArray(members)) {
      return null;
    }
    const rawMembersLen = members.length;
    const memberScanCap =
      typeof rawMembersLen === 'number' && Number.isFinite(rawMembersLen) && rawMembersLen > 0
        ? Math.min(Math.floor(rawMembersLen), MAX_ROAMER_SCOUT_PARTY_MEMBERS)
        : 0;
    if (memberScanCap === 0) {
      return null;
    }
    const rawActiveIndex = party.activeIndex;
    const safeActiveIndex =
      typeof rawActiveIndex === 'number' &&
      Number.isInteger(rawActiveIndex) &&
      rawActiveIndex >= 0 &&
      rawActiveIndex < memberScanCap
        ? rawActiveIndex
        : -1;

    let hasAnyLivingAlly = false;
    let activeLiving = false;
    let activeLivingElement: ElementId | null = null;
    let firstLivingSlotNumber: number | null = null;
    let counterForMetal: number | null = null;
    let counterForWood: number | null = null;
    let counterForEarth: number | null = null;
    let counterForWater: number | null = null;
    let counterForFire: number | null = null;

    for (let i = 0; i < memberScanCap; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(members, i)) {
        continue;
      }
      const m = members[i];
      if (m == null || typeof m !== 'object') {
        continue;
      }
      const hp = m.hp;
      if (typeof hp !== 'number' || !Number.isFinite(hp) || hp <= 0) {
        continue;
      }
      hasAnyLivingAlly = true;
      const rawEl: unknown = m.element;
      const safeEl = isValidElementId(rawEl) ? rawEl : null;
      if (i === safeActiveIndex) {
        activeLiving = true;
        activeLivingElement = safeEl;
      } else {
        const slotNum = i + 1;
        if (firstLivingSlotNumber === null) {
          firstLivingSlotNumber = slotNum;
        }
        if (safeEl !== null) {
          const advTarget = WUXING_ADVANTAGE_TARGET[safeEl];
          if (advTarget === 'metal' && counterForMetal === null) {
            counterForMetal = slotNum;
          } else if (advTarget === 'wood' && counterForWood === null) {
            counterForWood = slotNum;
          } else if (advTarget === 'earth' && counterForEarth === null) {
            counterForEarth = slotNum;
          } else if (advTarget === 'water' && counterForWater === null) {
            counterForWater = slotNum;
          } else if (advTarget === 'fire' && counterForFire === null) {
            counterForFire = slotNum;
          }
        }
      }
    }
    if (!hasAnyLivingAlly) {
      return null;
    }

    const encounters = input.encounters;
    if (!Array.isArray(encounters)) {
      return null;
    }
    const rawEncLen = encounters.length;
    const encScanCap =
      typeof rawEncLen === 'number' && Number.isFinite(rawEncLen) && rawEncLen > 0
        ? Math.min(Math.floor(rawEncLen), MAX_ROAMER_SCOUT_ENCOUNTERS)
        : 0;
    if (encScanCap === 0) {
      return null;
    }

    const rawMaxRange = input.maxRange;
    const maxRange =
      typeof rawMaxRange === 'number' && Number.isFinite(rawMaxRange)
        ? Math.max(0, Math.floor(rawMaxRange))
        : DEFAULT_ROAMER_SCOUT_MAX_RANGE;
    const px = Math.floor(rawPx);
    const py = Math.floor(rawPy);

    const rawIsTileVisible = input.isTileVisible;
    const isTileVisibleFn = typeof rawIsTileVisible === 'function' ? rawIsTileVisible : null;
    const rawWidth = input.width;
    const rawHeight = input.height;
    const rawFog = input.fog;
    const rawVisible = input.visible;
    const rawTiles = input.tiles;

    let fogGrid: readonly FogState[] | null = null;
    let fogGridLen = 0;
    let visibleGrid: readonly boolean[] | null = null;
    let visibleGridLen = 0;
    let gridWidth = 0;
    let gridHeight = 0;

    if (isTileVisibleFn === null) {
      if (rawFog !== undefined) {
        if (!Array.isArray(rawFog)) {
          return null;
        }
        fogGrid = rawFog;
        const rawLen = rawFog.length;
        fogGridLen =
          typeof rawLen === 'number' && Number.isFinite(rawLen) && rawLen > 0
            ? Math.floor(rawLen)
            : 0;
      } else if (rawVisible !== undefined) {
        if (!Array.isArray(rawVisible)) {
          return null;
        }
        visibleGrid = rawVisible;
        const rawLen = rawVisible.length;
        visibleGridLen =
          typeof rawLen === 'number' && Number.isFinite(rawLen) && rawLen > 0
            ? Math.floor(rawLen)
            : 0;
      } else {
        return null;
      }
      gridWidth =
        typeof rawWidth === 'number' && Number.isFinite(rawWidth) ? Math.floor(rawWidth) : 0;
      const gridLen = fogGrid !== null ? fogGridLen : visibleGridLen;
      gridHeight =
        typeof rawHeight === 'number' && Number.isFinite(rawHeight)
          ? Math.floor(rawHeight)
          : gridWidth > 0
            ? Math.floor(gridLen / gridWidth)
            : 0;
      if (gridWidth <= 0 || gridHeight <= 0) {
        return null;
      }
    }

    let hasBest = false;
    let bestId = '';
    let bestSpeciesId = '';
    let bestRawX = 0;
    let bestRawY = 0;
    let bestTier: EncounterTier = 'common';
    let bestElement: unknown = undefined;
    let bestDist = Number.MAX_SAFE_INTEGER;
    let bestChasing = false;

    let tilesGrid: readonly unknown[] | null = null;
    let tileGridWidth = 0;
    let tileGridHeight = 0;
    let bfsMaxDepth = 0;
    let bfsMinX = 0;
    let bfsMaxX = 0;
    let bfsMinY = 0;
    let bfsMaxY = 0;
    let bfsBoxW = 0;
    let bfsStamp = 0;
    let bfsLockHeld = false;

    try {
      if (rawTiles !== undefined) {
        if (roamerBfsInUse) {
          return null;
        }
        roamerBfsInUse = true;
        bfsLockHeld = true;
        if (!Array.isArray(rawTiles)) {
          return null;
        }
        tileGridWidth =
          typeof rawWidth === 'number' && Number.isInteger(rawWidth) && rawWidth > 0 ? rawWidth : 0;
        const rawTilesLen = rawTiles.length;
        if (
          tileGridWidth <= 0 ||
          tileGridWidth > MAX_ROAMER_BFS_GRID_CELLS ||
          typeof rawTilesLen !== 'number' ||
          !Number.isInteger(rawTilesLen) ||
          rawTilesLen <= 0 ||
          rawTilesLen > MAX_ROAMER_BFS_GRID_CELLS
        ) {
          return null;
        }
        if (rawHeight === undefined) {
          if (rawTilesLen % tileGridWidth !== 0) {
            return null;
          }
          tileGridHeight = rawTilesLen / tileGridWidth;
        } else {
          tileGridHeight =
            typeof rawHeight === 'number' && Number.isInteger(rawHeight) && rawHeight > 0
              ? rawHeight
              : 0;
        }
        if (
          tileGridHeight <= 0 ||
          tileGridHeight > MAX_ROAMER_BFS_GRID_CELLS
        ) {
          return null;
        }
        const tileGridTotal = tileGridWidth * tileGridHeight;
        if (
          !Number.isSafeInteger(tileGridTotal) ||
          tileGridTotal > MAX_ROAMER_BFS_GRID_CELLS ||
          rawTilesLen !== tileGridTotal
        ) {
          return null;
        }
        if (px < 0 || py < 0 || px >= tileGridWidth || py >= tileGridHeight) {
          return null;
        }
        bfsMaxDepth =
          maxRange === 0
            ? 0
            : Math.min(maxRange + ROAMER_BFS_DETOUR_TOLERANCE, MAX_ROAMER_BFS_DEPTH);
        bfsMinX = Math.max(0, px - bfsMaxDepth);
        bfsMaxX = Math.min(tileGridWidth - 1, px + bfsMaxDepth);
        bfsMinY = Math.max(0, py - bfsMaxDepth);
        bfsMaxY = Math.min(tileGridHeight - 1, py + bfsMaxDepth);
        bfsBoxW = bfsMaxX - bfsMinX + 1;
        const bfsBoxH = bfsMaxY - bfsMinY + 1;
        const bfsBoxArea = bfsBoxW * bfsBoxH;
        if (bfsBoxArea <= 0 || bfsBoxArea > MAX_ROAMER_BFS_GRID_CELLS) {
          return null;
        }
        const startTile = readOwnRoamerTileSafe(rawTiles, py * tileGridWidth + px);
        if (startTile === null || !isWalkableRoamerTileKind(startTile)) {
          return null;
        }
        tilesGrid = rawTiles;
      }

      for (let i = 0; i < encScanCap; i += 1) {
        if (!Object.prototype.hasOwnProperty.call(encounters, i)) {
          continue;
        }
        const enc = encounters[i];
        if (enc == null || typeof enc !== 'object') {
          continue;
        }
        if (enc.resolved === true) {
          continue;
        }
        const encPos = enc.pos;
        if (encPos == null || typeof encPos !== 'object') {
          continue;
        }
        const rawEx = encPos.x;
        const rawEy = encPos.y;
        if (
          typeof rawEx !== 'number' ||
          !Number.isFinite(rawEx) ||
          typeof rawEy !== 'number' ||
          !Number.isFinite(rawEy)
        ) {
          continue;
        }
        const ex = Math.floor(rawEx);
        const ey = Math.floor(rawEy);
        if (
          !isRoamerTileVisibleSnapshot(
            rawEx,
            rawEy,
            ex,
            ey,
            isTileVisibleFn,
            gridWidth,
            gridHeight,
            fogGrid,
            fogGridLen,
            visibleGrid,
            visibleGridLen,
          )
        ) {
          continue;
        }
        const directDist = Math.abs(ex - px) + Math.abs(ey - py);
        if (!Number.isFinite(directDist) || directDist > maxRange) {
          continue;
        }
        let dist = directDist;
        if (tilesGrid !== null) {
          if (bfsStamp === 0) {
            bfsStamp = populateRoamerSingleSourceBfs(
              tilesGrid,
              tileGridWidth,
              tileGridHeight,
              px,
              py,
              bfsMaxDepth,
              bfsMinX,
              bfsMaxX,
              bfsMinY,
              bfsMaxY,
              bfsBoxW,
            );
            if (bfsStamp === 0) {
              return null;
            }
          }
          const walkDist = resolveRoamerBfsWalkDist(
            tilesGrid,
            tileGridWidth,
            tileGridHeight,
            px,
            py,
            bfsStamp,
            bfsMinX,
            bfsMaxX,
            bfsMinY,
            bfsMaxY,
            bfsBoxW,
            ex,
            ey,
            directDist,
            bfsMaxDepth,
          );
          if (walkDist < 0) {
            continue;
          }
          dist = walkDist;
        }
        const aiState = enc.aiState;
        const isChasing = aiState === 'chasing' || enc.chasing === true;
        const isBetter =
          !hasBest ||
          (isChasing && !bestChasing) ||
          (isChasing === bestChasing && dist < bestDist);
        if (!isBetter) {
          continue;
        }
        const rawId = enc.id;
        const rawSpeciesId = enc.speciesId;
        if (typeof rawId !== 'string' || typeof rawSpeciesId !== 'string') {
          continue;
        }
        const rawTier = enc.tier;
        const safeTier: EncounterTier =
          rawTier === 'boss' || rawTier === 'elite' || rawTier === 'common' ? rawTier : 'common';
        const rawElement = enc.element;

        hasBest = true;
        bestId = rawId;
        bestSpeciesId = rawSpeciesId;
        bestRawX = rawEx;
        bestRawY = rawEy;
        bestTier = safeTier;
        bestElement = rawElement;
        bestDist = dist;
        bestChasing = isChasing;
      }
    } finally {
      if (bfsLockHeld) {
        roamerBfsInUse = false;
      }
    }

    if (!hasBest) {
      return null;
    }

    const content = input.content;
    const codex = input.codex;
    const speciesLookup = buildSpeciesLookupStrict(content);
    const speciesDef = speciesLookup?.get(bestSpeciesId);
    const rawSpeciesElement: unknown =
      speciesDef != null && typeof speciesDef === 'object' ? speciesDef.element : undefined;
    const roamerElement: ElementId = isValidElementId(rawSpeciesElement)
      ? rawSpeciesElement
      : isValidElementId(bestElement)
        ? bestElement
        : fallbackElementForSpeciesId(bestSpeciesId);
    const discovered = isSpeciesDiscoveredForScout(bestSpeciesId, codex);
    const rawSpeciesName: unknown =
      discovered && speciesDef != null && typeof speciesDef === 'object'
        ? speciesDef.name
        : undefined;
    const displayName = discovered
      ? typeof rawSpeciesName === 'string' && rawSpeciesName.length > 0
        ? rawSpeciesName
        : bestSpeciesId.trim().length > 0
          ? bestSpeciesId
          : '未知异兽'
      : '未知异兽';
    const elementLabel = `${ELEMENT_LABELS[roamerElement]}行`;

    const counterSlotNumber =
      roamerElement === 'metal'
        ? counterForMetal
        : roamerElement === 'wood'
          ? counterForWood
          : roamerElement === 'earth'
            ? counterForEarth
            : roamerElement === 'water'
              ? counterForWater
              : counterForFire;

    const leadCountersRoamer =
      activeLiving &&
      activeLivingElement !== null &&
      WUXING_ADVANTAGE_TARGET[activeLivingElement] === roamerElement;
    const roamerCountersLead =
      activeLiving &&
      activeLivingElement !== null &&
      WUXING_ADVANTAGE_TARGET[roamerElement] === activeLivingElement;

    let matchup: WuXingRelation;
    let tone: RoamerScoutTone;
    let matchupTag: string;

    if (!activeLiving) {
      matchup = 'neutral';
      tone = 'danger';
      matchupTag =
        counterSlotNumber !== null
          ? `领队倒下 · 按[${counterSlotNumber}]换克制`
          : firstLivingSlotNumber !== null
            ? `领队倒下 · 按[${firstLivingSlotNumber}]换首发`
            : '领队倒下';
    } else if (leadCountersRoamer) {
      matchup = 'advantage';
      tone = 'advantage';
      matchupTag = '领队克敌 ▲';
    } else if (roamerCountersLead) {
      matchup = 'disadvantage';
      tone = 'danger';
      matchupTag =
        counterSlotNumber !== null ? `遭克 · 按[${counterSlotNumber}]换克制` : '领队遭克 ▼';
    } else {
      matchup = 'neutral';
      tone = 'neutral';
      matchupTag =
        counterSlotNumber !== null ? `可按[${counterSlotNumber}]切克制首发` : '五行平势';
    }

    const isBoss = bestTier === 'boss';
    const label = isBoss
      ? `镇守 · ${displayName} · ${elementLabel} · ${matchupTag}`
      : `${displayName} · ${elementLabel} · ${matchupTag}`;

    return {
      encounterId: bestId,
      speciesId: bestSpeciesId,
      pos: {
        x: bestRawX === 0 ? 0 : bestRawX,
        y: bestRawY === 0 ? 0 : bestRawY,
      },
      distance: bestDist,
      tier: bestTier,
      isBoss,
      isChasing: bestChasing,
      discovered,
      displayName,
      element: roamerElement,
      elementLabel,
      matchup,
      tone,
      counterSlotNumber,
      matchupTag,
      label,
    };
  } catch {
    return null;
  }
}

export interface RoamerScoutPillRectInput {
  readonly roamerPos: Point2D;
  readonly playerPos: Point2D;
  readonly roamerCenterX: number;
  readonly roamerCenterY: number;
  readonly tileSize: number;
  readonly hasStatusPill: boolean;
  readonly pillWidth: number;
  readonly pillHeight?: number;
  readonly viewportWidth?: number;
  readonly viewportHeight?: number;
  readonly hasTopBanner?: boolean;
  readonly hasRelicToast?: boolean;
  readonly hasBottomPromptPill?: boolean;
  readonly avoidRects?: readonly StageBoxRect[];
  readonly avoidRectCount?: number;
}

const MAX_ROAMER_SCOUT_AVOID_RECTS = 16;
const ROAMER_SCOUT_AVOID_PAD_X = 2;
const ROAMER_SCOUT_AVOID_PAD_Y = 4;
const ROAMER_SCOUT_RING_CLEARANCE_PX = 16;
const MAX_ROAMER_SCOUT_CAND_YS = MAX_ROAMER_SCOUT_AVOID_RECTS * 2 + 16;
const SCRATCH_ROAMER_AVOID_COORDS = new Float64Array(MAX_ROAMER_SCOUT_AVOID_RECTS * 4);
const SCRATCH_ROAMER_RING_CENTERS = new Float64Array(MAX_ROAMER_SCOUT_AVOID_RECTS * 2);
const SCRATCH_ROAMER_CAND_YS = new Float64Array(MAX_ROAMER_SCOUT_CAND_YS);
const SCRATCH_ROAMER_OVERLAP_METRICS = new Float64Array(2);
const SCRATCH_ROAMER_RING_METRICS = new Float64Array(2);
const SCRATCH_ROAMER_BEST = new Float64Array(8);
let scratchRoamerAvoidCoordsInUse = false;

function resolveRoamerScoutClampedX(
  roamerCenterX: number,
  candidateY: number,
  pillW: number,
  minX: number,
  vw: number,
): number {
  const rightLimit = candidateY < 410 ? vw - 254 : vw - VIEWPORT.safePadding;
  const clampedMaxX = Math.max(minX, rightLimit - pillW);
  return Math.max(minX, Math.min(clampedMaxX, Math.round(roamerCenterX - pillW * 0.5)));
}

function roamerScoutOverlapsHud(
  cx: number,
  cy: number,
  pillW: number,
  pillH: number,
  hasRelicToast: boolean,
  toastLeft: number,
  toastRight: number,
  toastTop: number,
  toastBottom: number,
  hasBottomPromptPill: boolean,
  promptLeft: number,
  promptRight: number,
  promptTop: number,
  promptBottom: number,
): boolean {
  if (
    hasRelicToast &&
    cx < toastRight &&
    cx + pillW > toastLeft &&
    cy < toastBottom + 4 &&
    cy + pillH > toastTop - 4
  ) {
    return true;
  }
  if (
    hasBottomPromptPill &&
    cx < promptRight &&
    cx + pillW > promptLeft &&
    cy < promptBottom + 4 &&
    cy + pillH > promptTop - 4
  ) {
    return true;
  }
  return false;
}

function computeRectIntersectionArea(
  ax: number,
  ay: number,
  aw: number,
  ah: number,
  bx: number,
  by: number,
  bw: number,
  bh: number,
): number {
  const ox = Math.min(ax + aw, bx + bw) - Math.max(ax, bx);
  const oy = Math.min(ay + ah, by + bh) - Math.max(ay, by);
  return ox > 0 && oy > 0 ? ox * oy : 0;
}

function computeRoamerAvoidMetricsInto(
  cx: number,
  cy: number,
  pillW: number,
  pillH: number,
  coords: Float64Array,
  validCount: number,
  outMetrics: Float64Array,
): void {
  let hard = 0;
  let padded = 0;
  for (let i = 0; i < validCount; i += 1) {
    const b = i * 4;
    const ax = coords[b]!;
    const ay = coords[b + 1]!;
    const aw = coords[b + 2]!;
    const ah = coords[b + 3]!;
    const ox = Math.min(cx + pillW, ax + aw) - Math.max(cx, ax);
    const oy = Math.min(cy + pillH, ay + ah) - Math.max(cy, ay);
    if (ox > 0 && oy > 0) {
      hard += ox * oy;
    }
    const pox =
      Math.min(cx + pillW, ax + aw + ROAMER_SCOUT_AVOID_PAD_X) -
      Math.max(cx, ax - ROAMER_SCOUT_AVOID_PAD_X);
    const poy =
      Math.min(cy + pillH, ay + ah + ROAMER_SCOUT_AVOID_PAD_Y) -
      Math.max(cy, ay - ROAMER_SCOUT_AVOID_PAD_Y);
    if (pox > 0 && poy > 0) {
      padded += pox * poy;
    }
  }
  outMetrics[0] = hard;
  outMetrics[1] = padded;
}

function computeRoamerRingMetricsInto(
  cx: number,
  cy: number,
  pillW: number,
  pillH: number,
  spriteX: number,
  spriteY: number,
  spriteW: number,
  spriteH: number,
  hasPlayerTile: boolean,
  playerTileX: number,
  playerTileY: number,
  ringCenters: Float64Array,
  ringCount: number,
  ringR: number,
  ringClearHalf: number,
  includeScoutSelf: boolean,
  outMetrics: Float64Array,
): void {
  let hard = 0;
  let padded = 0;
  const ringDia = ringR * 2;
  if (includeScoutSelf) {
    hard = computeRectIntersectionArea(cx, cy, pillW, pillH, spriteX, spriteY, spriteW, spriteH);
    if (hasPlayerTile) {
      hard += computeRectIntersectionArea(
        cx,
        cy,
        pillW,
        pillH,
        playerTileX,
        playerTileY,
        ringDia,
        ringDia,
      );
    }
    padded = computeRectIntersectionArea(
      cx,
      cy,
      pillW,
      pillH,
      spriteX - ROAMER_SCOUT_RING_CLEARANCE_PX,
      spriteY - ROAMER_SCOUT_RING_CLEARANCE_PX,
      spriteW + ROAMER_SCOUT_RING_CLEARANCE_PX * 2,
      spriteH + ROAMER_SCOUT_RING_CLEARANCE_PX * 2,
    );
  }
  const ringClearDia = ringClearHalf * 2;
  for (let i = 0; i < ringCount; i += 1) {
    const rb = i * 2;
    const rx = ringCenters[rb]!;
    const ry = ringCenters[rb + 1]!;
    hard += computeRectIntersectionArea(cx, cy, pillW, pillH, rx - ringR, ry - ringR, ringDia, ringDia);
    padded += computeRectIntersectionArea(
      cx,
      cy,
      pillW,
      pillH,
      rx - ringClearHalf,
      ry - ringClearHalf,
      ringClearDia,
      ringClearDia,
    );
  }
  outMetrics[0] = hard;
  outMetrics[1] = padded;
}

function tryRoamerScoutCandidate(
  cx: number,
  cy: number,
  pillW: number,
  pillH: number,
  baseX: number,
  baseY: number,
  hasRelicToast: boolean,
  toastLeft: number,
  toastRight: number,
  toastTop: number,
  toastBottom: number,
  hasBottomPromptPill: boolean,
  promptLeft: number,
  promptRight: number,
  promptTop: number,
  promptBottom: number,
  coords: Float64Array,
  validCount: number,
  spriteX: number,
  spriteY: number,
  spriteW: number,
  spriteH: number,
  hasPlayerTile: boolean,
  playerTileX: number,
  playerTileY: number,
  ringCenters: Float64Array,
  ringCount: number,
  ringR: number,
  ringClearHalf: number,
  metricsBuf: Float64Array,
  ringMetricsBuf: Float64Array,
  best: Float64Array,
  tieBreakY: boolean,
): boolean {
  const hudPenalty = roamerScoutOverlapsHud(
    cx,
    cy,
    pillW,
    pillH,
    hasRelicToast,
    toastLeft,
    toastRight,
    toastTop,
    toastBottom,
    hasBottomPromptPill,
    promptLeft,
    promptRight,
    promptTop,
    promptBottom,
  )
    ? 1
    : 0;
  if (hudPenalty > best[2]!) {
    return false;
  }
  computeRoamerAvoidMetricsInto(cx, cy, pillW, pillH, coords, validCount, metricsBuf);
  const candHard = metricsBuf[0]!;
  const candPadded = metricsBuf[1]!;
  computeRoamerRingMetricsInto(
    cx,
    cy,
    pillW,
    pillH,
    spriteX,
    spriteY,
    spriteW,
    spriteH,
    hasPlayerTile,
    playerTileX,
    playerTileY,
    ringCenters,
    ringCount,
    ringR,
    ringClearHalf,
    true,
    ringMetricsBuf,
  );
  const candSpriteHard = ringMetricsBuf[0]!;
  const candSpritePadded = ringMetricsBuf[1]!;
  const candDist = Math.abs(cy - baseY) * 2 + Math.abs(cx - baseX);
  let isBetter = false;
  if (hudPenalty !== best[2]!) {
    isBetter = hudPenalty < best[2]!;
  } else if (candHard !== best[3]!) {
    isBetter = candHard < best[3]!;
  } else if (candSpriteHard !== best[4]!) {
    isBetter = candSpriteHard < best[4]!;
  } else if (candPadded !== best[5]!) {
    isBetter = candPadded < best[5]!;
  } else if (candSpritePadded !== best[6]!) {
    isBetter = candSpritePadded < best[6]!;
  } else if (candDist !== best[7]!) {
    isBetter = candDist < best[7]!;
  } else if (tieBreakY) {
    isBetter = cy < best[1]!;
  }
  if (isBetter) {
    best[0] = cx;
    best[1] = cy;
    best[2] = hudPenalty;
    best[3] = candHard;
    best[4] = candSpriteHard;
    best[5] = candPadded;
    best[6] = candSpritePadded;
    best[7] = candDist;
  }
  return candHard === 0 && candPadded === 0 && (candSpriteHard > 0 || candSpritePadded > 0);
}

/**
 * Pure geometry helper placing the explore roamer threat scout pill cleanly above the
 * scouted roamer while strictly clamping clear of the top HUD bar, whisper bar,
 * onboarding coach strip, opaque `.nc-relic-toast` banner, top-right minimap (including
 * `1024×640` compact projection), bottom party strip, contextual stairs/sanctuary prompt
 * pill, flipped-above encounter status pills, the scouted roamer's own sprite/ring, the
 * player lantern-bearer tile, and neighboring world-space encounter status pills + outer
 * chase rings (`avoidRects`).
 */
export function computeRoamerScoutPillRect(input: RoamerScoutPillRectInput): StageBoxRect {
  if (input == null || typeof input !== 'object') {
    const fallbackX = resolveRoamerScoutClampedX(
      VIEWPORT.width * 0.5,
      96,
      120,
      VIEWPORT.safePadding,
      VIEWPORT.width,
    );
    return { x: fallbackX, y: 96, width: 120, height: 24 };
  }

  let rawPillHeight: unknown;
  let rawPillWidth: unknown;
  let rawViewportWidth: unknown;
  let rawViewportHeight: unknown;
  let rawTileSize: unknown;
  let rawCenterX: unknown;
  let rawCenterY: unknown;
  let rawHasStatusPill: unknown;
  let rawHasTopBanner: unknown;
  let rawHasRelicToast: unknown;
  let rawHasBottomPromptPill: unknown;
  let rawPlayerPos: unknown;
  let rawRoamerPos: unknown;
  let rawAvoidRects: unknown;
  let rawAvoidRectCount: unknown;
  try { rawPillHeight = input.pillHeight; } catch { rawPillHeight = undefined; }
  try { rawPillWidth = input.pillWidth; } catch { rawPillWidth = undefined; }
  try { rawViewportWidth = input.viewportWidth; } catch { rawViewportWidth = undefined; }
  try { rawViewportHeight = input.viewportHeight; } catch { rawViewportHeight = undefined; }
  try { rawTileSize = input.tileSize; } catch { rawTileSize = undefined; }
  try { rawCenterX = input.roamerCenterX; } catch { rawCenterX = undefined; }
  try { rawCenterY = input.roamerCenterY; } catch { rawCenterY = undefined; }
  try { rawHasStatusPill = input.hasStatusPill; } catch { rawHasStatusPill = false; }
  try { rawHasTopBanner = input.hasTopBanner; } catch { rawHasTopBanner = false; }
  try { rawHasRelicToast = input.hasRelicToast; } catch { rawHasRelicToast = false; }
  try { rawHasBottomPromptPill = input.hasBottomPromptPill; } catch { rawHasBottomPromptPill = false; }
  try { rawPlayerPos = input.playerPos; } catch { rawPlayerPos = undefined; }
  try { rawRoamerPos = input.roamerPos; } catch { rawRoamerPos = undefined; }
  try { rawAvoidRects = input.avoidRects; } catch { rawAvoidRects = undefined; }
  try { rawAvoidRectCount = input.avoidRectCount; } catch { rawAvoidRectCount = undefined; }

  const pillH =
    typeof rawPillHeight === 'number' && Number.isFinite(rawPillHeight)
      ? Math.max(22, Math.ceil(rawPillHeight))
      : 24;
  const pillW =
    typeof rawPillWidth === 'number' && Number.isFinite(rawPillWidth)
      ? Math.max(120, Math.ceil(rawPillWidth))
      : 120;
  const vw =
    typeof rawViewportWidth === 'number' &&
    Number.isFinite(rawViewportWidth) &&
    rawViewportWidth > 0
      ? rawViewportWidth
      : VIEWPORT.width;
  const vh =
    typeof rawViewportHeight === 'number' &&
    Number.isFinite(rawViewportHeight) &&
    rawViewportHeight > 0
      ? rawViewportHeight
      : VIEWPORT.height;
  const safeTileSize =
    typeof rawTileSize === 'number' && Number.isFinite(rawTileSize) && rawTileSize > 0
      ? rawTileSize
      : 52;
  const safeCenterX =
    typeof rawCenterX === 'number' && Number.isFinite(rawCenterX) ? rawCenterX : vw * 0.5;
  const safeCenterY =
    typeof rawCenterY === 'number' && Number.isFinite(rawCenterY) ? rawCenterY : vh * 0.5;

  let playerPosX = Number.NaN;
  let playerPosY = Number.NaN;
  if (rawPlayerPos != null && typeof rawPlayerPos === 'object') {
    try {
      const px: unknown = (rawPlayerPos as Point2D).x;
      const py: unknown = (rawPlayerPos as Point2D).y;
      if (typeof px === 'number' && Number.isFinite(px)) playerPosX = px;
      if (typeof py === 'number' && Number.isFinite(py)) playerPosY = py;
    } catch {
      playerPosX = Number.NaN;
      playerPosY = Number.NaN;
    }
  }
  let roamerPosX = Number.NaN;
  let roamerPosY = Number.NaN;
  if (rawRoamerPos != null && typeof rawRoamerPos === 'object') {
    try {
      const rx: unknown = (rawRoamerPos as Point2D).x;
      const ry: unknown = (rawRoamerPos as Point2D).y;
      if (typeof rx === 'number' && Number.isFinite(rx)) roamerPosX = rx;
      if (typeof ry === 'number' && Number.isFinite(ry)) roamerPosY = ry;
    } catch {
      roamerPosX = Number.NaN;
      roamerPosY = Number.NaN;
    }
  }
  const hasFiniteGridCoords =
    Number.isFinite(playerPosX) &&
    Number.isFinite(playerPosY) &&
    Number.isFinite(roamerPosX) &&
    Number.isFinite(roamerPosY);
  const playerDirectlySouth =
    hasFiniteGridCoords &&
    playerPosY > roamerPosY &&
    playerPosY - roamerPosY <= 1 &&
    Math.abs(playerPosX - roamerPosX) <= 1;
  const hasStatusPill = rawHasStatusPill === true;
  // R69-B8F (16781 R124 Top-4): Add +5px extra upward breathing clearance whenever the roamer
  // displays an encounter status pill (e.g. `追击 · 距N`), avoiding 1-2px tight kissing edges.
  const statusPillAboveOffset = hasStatusPill ? (playerDirectlySouth ? 29 : 5) : 0;

  const desiredY = Math.round(
    safeCenterY - safeTileSize * 0.5 - statusPillAboveOffset - pillH - 6,
  );
  const minY = rawHasTopBanner === true ? 124 : 96;
  const maxY = Math.max(minY, vh - 166 - pillH);
  let y = Math.max(minY, Math.min(maxY, desiredY));

  const minX = VIEWPORT.safePadding;
  let x = resolveRoamerScoutClampedX(safeCenterX, y, pillW, minX, vw);

  const hasRelicToast = rawHasRelicToast === true;
  const toastLeft = vw * 0.5 - 226;
  const toastRight = vw * 0.5 + 226;
  const toastTop = 56;
  const toastBottom = 206;
  if (hasRelicToast) {
    if (
      x < toastRight &&
      x + pillW > toastLeft &&
      y < toastBottom + 4 &&
      y + pillH > toastTop - 4
    ) {
      const belowRoamerY = Math.round(safeCenterY + safeTileSize * 0.5 + 6);
      const candidateY =
        !hasStatusPill && !playerDirectlySouth && belowRoamerY >= 210 ? belowRoamerY : 210;
      y = Math.min(maxY, Math.max(210, candidateY));
      x = resolveRoamerScoutClampedX(safeCenterX, y, pillW, minX, vw);
    }
  }

  const hasBottomPromptPill = rawHasBottomPromptPill === true;
  const promptTop = 471;
  const promptBottom = 501;
  const promptLeft = vw * 0.5 - 220;
  const promptRight = vw * 0.5 + 220;
  if (hasBottomPromptPill) {
    if (
      x < promptRight &&
      x + pillW > promptLeft &&
      y < promptBottom + 4 &&
      y + pillH > promptTop - 4
    ) {
      const promptSafeMinY =
        hasRelicToast && x < toastRight && x + pillW > toastLeft ? 210 : minY;
      y = Math.max(promptSafeMinY, promptTop - pillH - 6);
      x = resolveRoamerScoutClampedX(safeCenterX, y, pillW, minX, vw);
    }
  }

  // [QA-Vis-ExploreRoamerPillOverlap] & [QA-Vis-ExploreScoutPillRoamerRingClip]:
  // Shift clear of nearby world-space encounter status pills (`追击 · 距N` / `镇守`) and
  // roamer outer chase rings (+16px clearance) without covering the scouted roamer's sprite,
  // player tile, or violating top/bottom/minimap/toast/prompt bounds, using zero inner closures.
  if (rawAvoidRects !== undefined && rawAvoidRects !== null) {
    let rawLen: unknown = 0;
    let isArr = false;
    try {
      if (Array.isArray(rawAvoidRects)) {
        isArr = true;
        rawLen = rawAvoidRects.length;
      }
    } catch {
      isArr = false;
    }
    const safeArrLen =
      isArr && typeof rawLen === 'number' && Number.isFinite(rawLen) && rawLen > 0
        ? Math.floor(rawLen)
        : 0;
    const requestedLen =
      typeof rawAvoidRectCount === 'number' && Number.isFinite(rawAvoidRectCount)
        ? Math.max(0, Math.floor(rawAvoidRectCount))
        : safeArrLen;
    const scanLimit = Math.min(safeArrLen, requestedLen, MAX_ROAMER_SCOUT_AVOID_RECTS);

    if (scanLimit > 0) {
      const useScratch = !scratchRoamerAvoidCoordsInUse;
      const coords = useScratch
        ? SCRATCH_ROAMER_AVOID_COORDS
        : new Float64Array(scanLimit * 4);
      const ringCenters = useScratch
        ? SCRATCH_ROAMER_RING_CENTERS
        : new Float64Array(scanLimit * 2);
      const candYs = useScratch
        ? SCRATCH_ROAMER_CAND_YS
        : new Float64Array(MAX_ROAMER_SCOUT_CAND_YS);
      const metricsBuf = useScratch
        ? SCRATCH_ROAMER_OVERLAP_METRICS
        : new Float64Array(2);
      const ringMetricsBuf = useScratch
        ? SCRATCH_ROAMER_RING_METRICS
        : new Float64Array(2);
      const best = useScratch ? SCRATCH_ROAMER_BEST : new Float64Array(8);
      if (useScratch) {
        scratchRoamerAvoidCoordsInUse = true;
      }
      try {
        const ringR = Math.ceil(safeTileSize * 0.5);
        const ringClearHalf = ringR + ROAMER_SCOUT_RING_CLEARANCE_PX;
        const playerStageX = hasFiniteGridCoords
          ? safeCenterX + (playerPosX - roamerPosX) * safeTileSize
          : Number.NaN;
        const playerStageY = hasFiniteGridCoords
          ? safeCenterY + (playerPosY - roamerPosY) * safeTileSize
          : Number.NaN;
        const hasPlayerTile =
          hasFiniteGridCoords && Number.isFinite(playerStageX) && Number.isFinite(playerStageY);
        const playerTileX = hasPlayerTile ? playerStageX - ringR : 0;
        const playerTileY = hasPlayerTile ? playerStageY - ringR : 0;

        let validCount = 0;
        let ringCount = 0;
        let clusterMinY = Number.POSITIVE_INFINITY;
        let clusterMaxY = Number.NEGATIVE_INFINITY;
        let clusterRingMinY = Number.POSITIVE_INFINITY;
        let clusterRingMaxY = Number.NEGATIVE_INFINITY;
        const avoidArr = rawAvoidRects as readonly unknown[];
        for (let i = 0; i < scanLimit; i += 1) {
          let hasOwn = false;
          try {
            hasOwn = Object.prototype.hasOwnProperty.call(avoidArr, i);
          } catch {
            continue;
          }
          if (!hasOwn) {
            continue;
          }
          let entry: unknown;
          try {
            entry = avoidArr[i];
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
            typeof ax !== 'number' ||
            typeof ay !== 'number' ||
            typeof aw !== 'number' ||
            typeof ah !== 'number' ||
            !Number.isFinite(ax) ||
            !Number.isFinite(ay) ||
            !Number.isFinite(aw) ||
            !Number.isFinite(ah) ||
            aw <= 0 ||
            ah <= 0
          ) {
            continue;
          }
          const baseIdx = validCount * 4;
          coords[baseIdx] = ax;
          coords[baseIdx + 1] = ay;
          coords[baseIdx + 2] = aw;
          coords[baseIdx + 3] = ah;
          validCount += 1;
          if (ay < clusterMinY) clusterMinY = ay;
          if (ay + ah > clusterMaxY) clusterMaxY = ay + ah;

          // Only infer a neighboring roamer ring for encounter status pill-shaped rects
          // (skip non-roamer rects like 48x48 player tile, popups, minimap, HUD bars, and scout's own pill).
          const isStatusPillShape = ah >= 14 && ah <= 28 && aw >= 24 && aw <= 180;
          if (!isStatusPillShape) {
            continue;
          }
          const pillCx = ax + aw * 0.5;
          const expectedOwnAboveY = safeCenterY - safeTileSize * 0.5 - ah - 4;
          const expectedOwnBelowY = safeCenterY + safeTileSize * 0.5 + 4;
          const isOwnAbovePill =
            playerDirectlySouth &&
            Math.abs(pillCx - safeCenterX) <= safeTileSize * 0.6 &&
            Math.abs(ay - expectedOwnAboveY) <= 12;
          const isOwnBelowPill =
            !playerDirectlySouth &&
            Math.abs(pillCx - safeCenterX) <= safeTileSize * 0.6 &&
            Math.abs(ay - expectedOwnBelowY) <= 12;
          if (!isOwnAbovePill && !isOwnBelowPill) {
            // Detect flipped-above neighbor chaser (player 1 tile south/SW/SE of neighbor per computeEncounterStatusPillY:
            // unshifted ay = (playerStageY - tileSize) - tileSize*0.5 - ah - 4 -> candAboveCy === playerStageY - tileSize within <= 2px rounding)
            const candAboveCy = ay + ah + 4 + safeTileSize * 0.5;
            const isFlippedAbove =
              hasPlayerTile &&
              Math.abs(candAboveCy - (playerStageY - safeTileSize)) <= 2 &&
              Math.abs(playerStageX - pillCx) <= safeTileSize * 1.15;
            const ownerCy = isFlippedAbove ? candAboveCy : ay - 4 - safeTileSize * 0.5;
            const rb = ringCount * 2;
            ringCenters[rb] = pillCx;
            ringCenters[rb + 1] = ownerCy;
            ringCount += 1;
            const ringClearTop = ownerCy - ringClearHalf;
            const ringClearBottom = ownerCy + ringClearHalf;
            if (ringClearTop < clusterRingMinY) {
              clusterRingMinY = ringClearTop;
            }
            if (ringClearBottom > clusterRingMaxY) {
              clusterRingMaxY = ringClearBottom;
            }
          }
        }

        if (validCount > 0) {
          const spriteX = safeCenterX - ringR;
          const spriteY = safeCenterY - ringR;
          const spriteW = ringR * 2;
          const spriteH = spriteW;
          computeRoamerAvoidMetricsInto(x, y, pillW, pillH, coords, validCount, metricsBuf);
          const baseHard = metricsBuf[0]!;
          const basePadded = metricsBuf[1]!;
          computeRoamerRingMetricsInto(
            x,
            y,
            pillW,
            pillH,
            spriteX,
            spriteY,
            spriteW,
            spriteH,
            hasPlayerTile,
            playerTileX,
            playerTileY,
            ringCenters,
            ringCount,
            ringR,
            ringClearHalf,
            false,
            ringMetricsBuf,
          );
          const baseNeighborRingPadded = ringMetricsBuf[1]!;
          if (basePadded > 0 || baseNeighborRingPadded > 0) {
            computeRoamerRingMetricsInto(
              x,
              y,
              pillW,
              pillH,
              spriteX,
              spriteY,
              spriteW,
              spriteH,
              hasPlayerTile,
              playerTileX,
              playerTileY,
              ringCenters,
              ringCount,
              ringR,
              ringClearHalf,
              true,
              ringMetricsBuf,
            );
            const baseX = x;
            const baseY = y;
            best[0] = x;
            best[1] = y;
            best[2] = roamerScoutOverlapsHud(
              x,
              y,
              pillW,
              pillH,
              hasRelicToast,
              toastLeft,
              toastRight,
              toastTop,
              toastBottom,
              hasBottomPromptPill,
              promptLeft,
              promptRight,
              promptTop,
              promptBottom,
            )
              ? 1
              : 0;
            best[3] = baseHard;
            best[4] = ringMetricsBuf[0]!;
            best[5] = basePadded;
            best[6] = ringMetricsBuf[1]!;
            best[7] = 0;
            const softOnlyBaseline =
              baseHard === 0 && best[4]! === 0 && baseNeighborRingPadded === 0;

            let candCount = 0;
            for (let i = 0; i < validCount; i += 1) {
              const b = i * 4;
              const ay = coords[b + 1]!;
              const ah = coords[b + 3]!;
              candYs[candCount] = Math.floor(ay) - pillH - ROAMER_SCOUT_AVOID_PAD_Y;
              candCount += 1;
              candYs[candCount] = Math.ceil(ay + ah) + ROAMER_SCOUT_AVOID_PAD_Y;
              candCount += 1;
            }
            candYs[candCount] = Math.floor(clusterMinY) - pillH - ROAMER_SCOUT_AVOID_PAD_Y;
            candCount += 1;
            candYs[candCount] = Math.ceil(clusterMaxY) + ROAMER_SCOUT_AVOID_PAD_Y;
            candCount += 1;
            if (ringCount > 0) {
              if (Number.isFinite(clusterRingMinY)) {
                candYs[candCount] = Math.floor(clusterRingMinY) - pillH;
                candCount += 1;
              }
              if (Number.isFinite(clusterRingMaxY)) {
                candYs[candCount] = Math.ceil(clusterRingMaxY);
                candCount += 1;
              }
            }
            if (hasPlayerTile) {
              candYs[candCount] = Math.floor(playerTileY) - pillH - ROAMER_SCOUT_AVOID_PAD_Y;
              candCount += 1;
              candYs[candCount] = Math.ceil(playerTileY + spriteW) + ROAMER_SCOUT_AVOID_PAD_Y;
              candCount += 1;
            }
            candYs[candCount] = Math.round(safeCenterY + safeTileSize * 0.5 + 6);
            candCount += 1;
            if (hasRelicToast) {
              candYs[candCount] = toastBottom + 4;
              candCount += 1;
            }
            if (hasBottomPromptPill) {
              candYs[candCount] = promptTop - pillH - 6;
              candCount += 1;
            }
            if (!softOnlyBaseline) {
              if (playerDirectlySouth) {
                candYs[candCount] = Math.round(safeCenterY + safeTileSize * 1.5 + 6);
                candCount += 1;
              }
              candYs[candCount] = minY;
              candCount += 1;
              candYs[candCount] = maxY;
              candCount += 1;
            }

            for (let ci = 0; ci < candCount; ci += 1) {
              const candY = Math.max(minY, Math.min(maxY, Math.round(candYs[ci]!)));
              if (softOnlyBaseline && Math.abs(candY - baseY) > safeTileSize) {
                continue;
              }
              const candX = resolveRoamerScoutClampedX(safeCenterX, candY, pillW, minX, vw);
              const needsRingShift = tryRoamerScoutCandidate(
                candX,
                candY,
                pillW,
                pillH,
                baseX,
                baseY,
                hasRelicToast,
                toastLeft,
                toastRight,
                toastTop,
                toastBottom,
                hasBottomPromptPill,
                promptLeft,
                promptRight,
                promptTop,
                promptBottom,
                coords,
                validCount,
                spriteX,
                spriteY,
                spriteW,
                spriteH,
                hasPlayerTile,
                playerTileX,
                playerTileY,
                ringCenters,
                ringCount,
                ringR,
                ringClearHalf,
                metricsBuf,
                ringMetricsBuf,
                best,
                true,
              );
              if (ringCount > 0 && needsRingShift) {
                const candRightLimit = candY < 410 ? vw - 254 : vw - VIEWPORT.safePadding;
                const candMaxX = Math.max(minX, candRightLimit - pillW);
                for (let ri = 0; ri < ringCount; ri += 1) {
                  const rx = ringCenters[ri * 2]!;
                  for (let side = 0; side < 2; side += 1) {
                    const rawShiftX =
                      side === 0
                        ? Math.ceil(rx + ringClearHalf)
                        : Math.floor(rx - ringClearHalf) - pillW;
                    const shiftX = Math.max(minX, Math.min(candMaxX, rawShiftX));
                    if (shiftX !== candX) {
                      tryRoamerScoutCandidate(
                        shiftX,
                        candY,
                        pillW,
                        pillH,
                        baseX,
                        baseY,
                        hasRelicToast,
                        toastLeft,
                        toastRight,
                        toastTop,
                        toastBottom,
                        hasBottomPromptPill,
                        promptLeft,
                        promptRight,
                        promptTop,
                        promptBottom,
                        coords,
                        validCount,
                        spriteX,
                        spriteY,
                        spriteW,
                        spriteH,
                        hasPlayerTile,
                        playerTileX,
                        playerTileY,
                        ringCenters,
                        ringCount,
                        ringR,
                        ringClearHalf,
                        metricsBuf,
                        ringMetricsBuf,
                        best,
                        false,
                      );
                    }
                  }
                }
              }
            }

            // Bounded horizontal escape at baseY if all vertical candidates still collide/graze.
            if (best[3]! > 0 || best[4]! > 0 || best[6]! > 0) {
              const horizY = baseY;
              const horizRightLimit = horizY < 410 ? vw - 254 : vw - VIEWPORT.safePadding;
              const horizMaxX = Math.max(minX, horizRightLimit - pillW);
              for (let i = 0; i < validCount; i += 1) {
                const b = i * 4;
                const ax = coords[b]!;
                const aw = coords[b + 2]!;
                for (let side = 0; side < 2; side += 1) {
                  const rawCandX =
                    side === 0
                      ? Math.ceil(ax + aw) + ROAMER_SCOUT_AVOID_PAD_X
                      : Math.floor(ax) - pillW - ROAMER_SCOUT_AVOID_PAD_X;
                  const candX = Math.max(minX, Math.min(horizMaxX, rawCandX));
                  tryRoamerScoutCandidate(
                    candX,
                    horizY,
                    pillW,
                    pillH,
                    baseX,
                    baseY,
                    hasRelicToast,
                    toastLeft,
                    toastRight,
                    toastTop,
                    toastBottom,
                    hasBottomPromptPill,
                    promptLeft,
                    promptRight,
                    promptTop,
                    promptBottom,
                    coords,
                    validCount,
                    spriteX,
                    spriteY,
                    spriteW,
                    spriteH,
                    hasPlayerTile,
                    playerTileX,
                    playerTileY,
                    ringCenters,
                    ringCount,
                    ringR,
                    ringClearHalf,
                    metricsBuf,
                    ringMetricsBuf,
                    best,
                    false,
                  );
                }
              }
              for (let ri = 0; ri < ringCount; ri += 1) {
                const rx = ringCenters[ri * 2]!;
                for (let side = 0; side < 2; side += 1) {
                  const rawCandX =
                    side === 0
                      ? Math.ceil(rx + ringClearHalf)
                      : Math.floor(rx - ringClearHalf) - pillW;
                  const candX = Math.max(minX, Math.min(horizMaxX, rawCandX));
                  tryRoamerScoutCandidate(
                    candX,
                    horizY,
                    pillW,
                    pillH,
                    baseX,
                    baseY,
                    hasRelicToast,
                    toastLeft,
                    toastRight,
                    toastTop,
                    toastBottom,
                    hasBottomPromptPill,
                    promptLeft,
                    promptRight,
                    promptTop,
                    promptBottom,
                    coords,
                    validCount,
                    spriteX,
                    spriteY,
                    spriteW,
                    spriteH,
                    hasPlayerTile,
                    playerTileX,
                    playerTileY,
                    ringCenters,
                    ringCount,
                    ringR,
                    ringClearHalf,
                    metricsBuf,
                    ringMetricsBuf,
                    best,
                    false,
                  );
                }
              }
            }

            // Final fallback below scouted roamer's +16px outer ring if above/side still collide.
            if (best[3]! > 0 || best[4]! > 0 || best[6]! > 0) {
              const belowRingY = Math.max(
                minY,
                Math.min(
                  maxY,
                  Math.ceil(
                    (playerDirectlySouth ? spriteY + safeTileSize * 2 : spriteY + spriteH) +
                      ROAMER_SCOUT_RING_CLEARANCE_PX,
                  ),
                ),
              );
              const belowRingX = resolveRoamerScoutClampedX(safeCenterX, belowRingY, pillW, minX, vw);
              tryRoamerScoutCandidate(
                belowRingX,
                belowRingY,
                pillW,
                pillH,
                baseX,
                baseY,
                hasRelicToast,
                toastLeft,
                toastRight,
                toastTop,
                toastBottom,
                hasBottomPromptPill,
                promptLeft,
                promptRight,
                promptTop,
                promptBottom,
                coords,
                validCount,
                spriteX,
                spriteY,
                spriteW,
                spriteH,
                hasPlayerTile,
                playerTileX,
                playerTileY,
                ringCenters,
                ringCount,
                ringR,
                ringClearHalf,
                metricsBuf,
                ringMetricsBuf,
                best,
                false,
              );
            }

            x = best[0]!;
            y = best[1]!;
          }
        }
      } finally {
        if (useScratch) {
          scratchRoamerAvoidCoordsInUse = false;
        }
      }
    }
  }

  return { x, y, width: pillW, height: pillH };
}
