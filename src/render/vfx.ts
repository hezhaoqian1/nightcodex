/**
 * Procedural battle VFX director, zero-allocation particle pool, combat feedback
 * timing (hitstop, warm silhouette hit-flash, damped micro-shake, callouts),
 * Eastern binding seal rituals, and boss entrance staging for Nightcodex (夜谱).
 *
 * Design & accessibility redlines (`docs/ART.md` §7):
 * - Pure presentation state only: ZERO gameplay logic, damage formulas, or probability math.
 * - Deterministic visual randomness via `hashVisualSeed(event.id)` + `createVisualRng`.
 * - Photosensitivity safe: NEVER flashes full-screen white (`#FFFFFF`); hit-flash ONLY
 *   drives per-unit warm parchment/amber silhouette overlay (`hitFlash: 0..1`) for strictly 33ms.
 * - `reducedMotion`: suppresses screen shake (`0`), hit-flash strobes (`0`), and decorative
 *   particle floods while preserving positional battle motions (lunge/recoil/swap/defeat) and
 *   converting bouncy callouts into gentle fade-in-place.
 * - Hard particle pool cap of 80 pre-allocated slots with zero per-frame GC churn.
 * - Every rendered Canvas2D text uses >= 12px font size with dark ink stroke halo.
 */

import {
  BATTLE_FIXED_ANCHORS,
  BATTLE_STAGE_SLOTS,
  VIEWPORT,
  createVisualRng,
  hashVisualSeed,
  type Point2D,
} from './coords';
import { drawElementEmblem, type EmblemOptions } from './emblems';
import type { SkillVisualTier } from './fxSkillCatalog';
import { ELEMENT_COLORS, PALETTE, withAlpha, type ElementId } from './palette';
import {
  WARM_IVORY_GLOW,
  drawAoeSweepEffect,
  drawCastSigil,
  drawEarthStrike,
  drawElementProjectile,
  drawElementResidue,
  drawFireStrike,
  drawMetalStrike,
  drawUltimateSealRing,
  drawWaterStrike,
  drawWoodStrike,
  getElementalDrawOptions,
  isBackRowX,
  isValidElementId,
  resolveIvoryAlpha,
  targetRowScale,
  traceDiamond,
  traceEllipseSafe,
  traceFourPointStar,
  type ElementalDrawOptions,
} from './vfxElements';
import type { BattleEventKind, BattleEventView } from '../ui/viewModel';

export interface UnitVfxTransform {
  readonly offsetX: number;
  readonly offsetY: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly hitFlash: number;
  readonly alpha: number;
  readonly isFainting?: boolean;
}

export interface MutableUnitVfxTransform {
  offsetX: number;
  offsetY: number;
  scaleX: number;
  scaleY: number;
  hitFlash: number;
  alpha: number;
  isFainting?: boolean;
}

export type VfxTacticalHighlight = 'detonate' | 'exploit';

export interface BossChargeInterruptOptions {
  readonly element?: ElementId;
  readonly selfDamage?: number;
  readonly seed?: number;
  readonly label?: string;
}

export interface VfxTriggerContext {
  readonly sourcePos?: Point2D;
  readonly targetPos?: Point2D;
  readonly element?: ElementId;
  readonly codexButtonPos?: Point2D;
  /** Optional binding chance [0..100] purely for ring arc progress visuals during bind_attempt. */
  readonly bindChancePct?: number;
  /** Optional presentation beat delay (ms) so player strike & enemy counter-attack never cancel out. */
  readonly delayMs?: number;
  /** Optional visual intensity tier classified from skill metadata ('light' | 'heavy' | 'ultimate'). */
  readonly skillTier?: SkillVisualTier;
  /** Optional presentation flag indicating an AoE skill hit. */
  readonly isAoe?: boolean;
  /** Optional presentation flag indicating a status-detonation finisher skill. */
  readonly isDetonate?: boolean;
  /** Optional shield damage absorbed on this hit (when shield survived unbroken). */
  readonly shieldAbsorbed?: number;
  /** Optional presentation flag indicating a shield-piercing hit bypassing an active shield. */
  readonly piercesShield?: boolean;
  /** Optional 0-based hit index inside a multi-hit sequence. */
  readonly multiHitIndex?: number;
  /** Optional total hits in this cast; active when > 1. */
  readonly multiHitTotal?: number;
  /** Optional 0-based target index in an AoE hit batch. */
  readonly aoeTargetIndex?: number;
  /** Optional total targets hit by AoE; active when > 1. */
  readonly aoeTargetCount?: number;
  /** Optional farthest target anchor for cross-row AoE sweep geometry. */
  readonly aoeSpanPos?: Point2D;
  /** Optional deterministic tactical highlight routing hit visuals to crit-grade impact with 引爆▲ / 破绽▲ label. */
  readonly tacticalHighlight?: VfxTacticalHighlight;
}

export interface VfxDirectorOptions {
  readonly reducedMotion?: boolean;
  readonly reducedStimulus?: boolean;
  readonly maxParticles?: number; // default 80
  readonly calloutClarity?: boolean;
  readonly maxVisibleCallouts?: number;
  /** Optional: keep cyan echo_discharge callouts separate from direct hit/crit consolidation (default false). */
  readonly preserveEchoCallout?: boolean;
}

export type BattleVfxDirectorOptions = VfxDirectorOptions;

export const VFX_TIMING_MS = Object.freeze({
  hitFlash: 33,
  hitstopLight: 45,
  hitstopCrit: 75,
  hitstopBreak: 95,
  calloutTotal: 720,
  bindAttemptTotal: 720,
  bindSuccessTotal: 430,
  bindFailTotal: 400,
  bossIntroTotal: 1450,
} as const);

const HARD_MAX_PARTICLES = 80;
const TIME_EPSILON_MS = 0.0001;
const OS_REDUCED_STIMULUS_FLASH_FACTOR = 0.35;
const OS_REDUCED_STIMULUS_TREMOR_AMP_FACTOR = 0.35;
const OS_REDUCED_STIMULUS_PARTICLE_ALPHA_FACTOR = 0.65;
const OS_REDUCED_STIMULUS_SHAKE_FACTOR = 0.1;
const IMPACT_FLASH_MIN_INTERVAL_MS = 334;
const UNIT_HIT_FLASH_SAME_BEAT_MS = 30;
const MAX_FLASH_TRACK_UNITS = 64;
const MAX_MERGED_FLASH_SOURCES = 8;
const MAX_CAMERA_OFFSET_PX = 6;
const DEFAULT_CODEX_BUTTON_POS: Point2D = Object.freeze({ x: 1060, y: 24 });
const ZERO_POINT: Point2D = Object.freeze({ x: 0, y: 0 });
const IDENTITY_TRANSFORM: UnitVfxTransform = Object.freeze({
  offsetX: 0,
  offsetY: 0,
  scaleX: 1,
  scaleY: 1,
  hitFlash: 0,
  alpha: 1,
});

const FONT_SERIF = '"Noto Serif SC", "Source Han Serif SC", "Songti SC", "Microsoft YaHei", serif';
const FONT_SANS = '"Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';
const FONT_MONO = '"JetBrains Mono", "Cascadia Mono", "Consolas", ui-monospace, monospace';
const FONT_CALLOUT_NUM = `${FONT_MONO}, ${FONT_SANS}`;
const BOSS_BADGE_FONT = `700 14px ${FONT_SERIF}`;
const BOSS_TITLE_FONT = `700 32px ${FONT_SERIF}`;
const CALLOUT_BANNER_BG_FILL = withAlpha(PALETTE.bgAbyss, 0.84);
const CALLOUT_PILL_BG_LEVELUP_FILL = withAlpha(PALETTE.bgAbyss, 0.95);
const CALLOUT_PILL_BG_ECHO_FILL = withAlpha(PALETTE.bgAbyss, 0.94);
const CALLOUT_PILL_BG_MINOR_FILL = withAlpha(PALETTE.bgAbyss, 0.92);
const CALLOUT_PILL_BG_MAJOR_FILL = withAlpha(PALETTE.bgAbyss, 0.78);
const CALLOUT_LEVELUP_RIM_STROKE = withAlpha(PALETTE.amberPrimary, 0.72);
const CALLOUT_ECHO_RIM_STROKE = withAlpha(PALETTE.clanEcho, 0.64);
const CALLOUT_MINOR_RIM_STROKE = withAlpha(PALETTE.borderSubtle, 0.45);
const CALLOUT_DISADV_CLIMAX_RIM_STROKE = withAlpha(PALETTE.elMetal, 0.48);
const CALLOUT_DISADV_RIM_STROKE = withAlpha(PALETTE.elMetal, 0.42);
const CALLOUT_LEVELUP_ACCENT_STROKE = withAlpha(PALETTE.jadeBright, 0.78);
const CALLOUT_ECHO_ACCENT_STROKE = withAlpha(PALETTE.clanEcho, 0.76);
const CALLOUT_EMBLEM_BACKING_FILL = withAlpha(PALETTE.inkDeep, 0.88);

const BIND_CONVERGE_MS = 420;
const REDUCED_BIND_DELAY_CAP_MS = 160;
const REDUCED_STIMULUS_DEFEAT_DELAY_CAP_MS = 280;
const BIND_DISSOLVE_HOLD_TOTAL_MS = 880;
const DEFEAT_COLLAPSE_MS = 380;
const DEFEAT_HOLD_TOTAL_MS = 900;
const LUNGE_OUT_MS = 80;
const LUNGE_RETURN_MS = 140;
const LUNGE_TOTAL_MS = LUNGE_OUT_MS + LUNGE_RETURN_MS;
const RECOIL_TOTAL_MS = 160;
const MULTI_HIT_FOLLOWUP_RECOIL_PX = 8;
const MULTI_HIT_FOLLOWUP_RECOIL_MS = 110;
const MULTI_HIT_FOLLOWUP_SHAKE_SCALE = 0.55;
const MULTI_HIT_FOLLOWUP_PARTICLE_SCALE = 0.55;
const MAX_MULTI_HIT_ARC_CURVATURE = 46;
const MULTI_HIT_ARC_MAGNITUDES = [18, 34, 38, 42, 46] as const;
const MULTI_HIT_STRIKE_TILT_PATTERN = [0, 0.34, -0.34, 0.18, -0.18] as const;
const MISS_TOTAL_MS = 140;
const WEAKNESS_DROP_MS = 220;
const WEAKNESS_TOTAL_MS = 340;
const HEAL_RIPPLE_MS = 360;
const SWAP_RETREAT_MS = 150;
const SWAP_ENTER_MS = 190;
const SWAP_SEAL_MS = 340;
const DEFEAT_HOLD_MS = DEFEAT_HOLD_TOTAL_MS - DEFEAT_COLLAPSE_MS;
const BOSS_VIGNETTE_IN_MS = 350;

export const DEFEAT_TERMINAL_POSE = Object.freeze({
  offsetY: 27,
  scaleX: 0.86,
  scaleY: 0.68,
  alpha: 0.22,
});
const BOSS_HOLD_END_MS = 950;
const CALLOUT_COALESCE_WINDOW_MS = 140;
const STATUS_CALLOUT_COALESCE_WINDOW_MS = 120;
const MINOR_CALLOUT_DURATION_MS = 560;
const DEFAULT_CLARITY_MAX_VISIBLE_CALLOUTS = 4;
const CLARITY_SAME_BEAT_WINDOW_MS = 90;
const CLARITY_STAGGER_SEPARATION_MS = 35;
const CLARITY_SHIELD_BREAK_DEDUP_WINDOW_MS = 80;
const INTRA_BEAT_HITSTOP_SYNC_MAX_DELAY_MS = 180;
const CLARITY_MINOR_DURATION_MS = 400;
const CLARITY_MINOR_ALPHA_MUL = 0.56;
const STACK_DELTA_CALLOUT_RE = /^(印|鸣|蚀|弱|烬)(\s*)\+(\d+)$/;
const CLARITY_STATUS_TOKEN_RE = /^([^\s+\d]+)\s*\+(\d+)$/;
const CALLOUT_HAS_DIGIT_RE = /\d/;
const CALLOUT_POSITIVE_NUM_RE = /\d+(?:\.\d+)?/g;

const MAX_CACHED_IMPACT_FLASH_GRADIENTS_PER_CTX = 64;

interface ImpactFlashGradientCache {
  readonly bySecondary: Map<string, Map<string, CanvasGradient>>;
  size: number;
}

let impactFlashGradientCacheByCtx = new WeakMap<
  CanvasRenderingContext2D,
  ImpactFlashGradientCache
>();

function getCachedImpactFlashGradient(
  ctx: CanvasRenderingContext2D,
  secondaryColor: string,
  color: string,
): CanvasGradient | null {
  let createRadialGradient: CanvasRenderingContext2D['createRadialGradient'];
  try {
    const fn = ctx.createRadialGradient;
    if (typeof fn !== 'function') {
      return null;
    }
    createRadialGradient = fn;
  } catch {
    return null;
  }
  let cache = impactFlashGradientCacheByCtx.get(ctx);
  if (cache === undefined) {
    cache = {
      bySecondary: new Map<string, Map<string, CanvasGradient>>(),
      size: 0,
    };
    impactFlashGradientCacheByCtx.set(ctx, cache);
  }
  let inner = cache.bySecondary.get(secondaryColor);
  if (inner !== undefined) {
    const existing = inner.get(color);
    if (existing !== undefined) {
      return existing;
    }
  }
  let grad: CanvasGradient | null | undefined;
  try {
    grad = createRadialGradient.call(ctx, 0, 0, 0.08, 0, 0, 1) as
      | CanvasGradient
      | null
      | undefined;
    if (grad == null) {
      return null;
    }
    const addColorStop = grad.addColorStop;
    if (typeof addColorStop !== 'function') {
      return null;
    }
    addColorStop.call(grad, 0, withAlpha(WARM_IVORY_GLOW, 0.78));
    addColorStop.call(grad, 0.48, withAlpha(secondaryColor, 0.42));
    addColorStop.call(grad, 1, withAlpha(color, 0));
  } catch {
    return null;
  }
  if (cache.size >= MAX_CACHED_IMPACT_FLASH_GRADIENTS_PER_CTX) {
    cache.bySecondary.clear();
    cache.size = 0;
    inner = undefined;
  }
  if (inner === undefined) {
    inner = new Map<string, CanvasGradient>();
    cache.bySecondary.set(secondaryColor, inner);
  }
  inner.set(color, grad);
  cache.size += 1;
  return grad;
}

type ParticleKind =
  | 'diamond'
  | 'ink_drop'
  | 'shard'
  | 'hex_shard'
  | 'codex_shard'
  | 'converge_spark'
  | 'ember_spark'
  | 'water_drop'
  | 'leaf_blade'
  | 'metal_gleam'
  | 'rock_chunk';

interface ParticleSlot {
  active: boolean;
  kind: ParticleKind;
  ageMs: number;
  durationMs: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  ay: number;
  drag: number;
  startX: number;
  startY: number;
  ctrlX: number;
  ctrlY: number;
  endX: number;
  endY: number;
  size: number;
  angle: number;
  spin: number;
  color: string;
  accentColor: string;
  alpha: number;
  freezeDuringHitstop: boolean;
  syncDelayWithHitstop: boolean;
  suppressCoreFlare: boolean;
  isLevelUpMote: boolean;
}

type StageEffectKind =
  | 'cast_sigil'
  | 'element_projectile'
  | 'aoe_sweep'
  | 'strike_arc'
  | 'impact_flash'
  | 'element_residue'
  | 'defeat_ring'
  | 'boss_interrupt_ring'
  | 'miss_ghost'
  | 'frost_ring'
  | 'shield_absorb'
  | 'shield_pierce'
  | 'resisted_deflect'
  | 'weakness_glyph'
  | 'corrode_burst'
  | 'seal_stamp'
  | 'echo_wave'
  | 'ember_flare'
  | 'heal_ripple'
  | 'swap_pedestal'
  | 'bind_attempt'
  | 'bind_success'
  | 'bind_fail_rage'
  | 'level_up'
  | 'boss_intro';

interface MergedFlashSource {
  readonly id: string | null;
  readonly x: number;
  readonly y: number;
}

interface MergeableFlashSourceHolder {
  sourceId?: string | null;
  hasConflictingSources?: boolean;
  mergedSources?: MergedFlashSource[];
  sourceX?: number;
  sourceY?: number;
}

function recordMergedFlashSource(
  holder: MergeableFlashSourceHolder,
  incomingId: string | null,
  incomingX: number,
  incomingY: number,
): void {
  const prevId = holder.sourceId ?? null;
  const prevX = holder.sourceX;
  const prevY = holder.sourceY;
  const incomingHasPos = Number.isFinite(incomingX) && Number.isFinite(incomingY);
  const prevHasPos =
    prevX !== undefined && prevY !== undefined && Number.isFinite(prevX) && Number.isFinite(prevY);

  // Single-caster fast path: zero heap allocation when the same caster merges again
  if (holder.mergedSources === undefined && holder.hasConflictingSources !== true) {
    const samePos =
      prevHasPos &&
      incomingHasPos &&
      Math.abs(prevX - incomingX) < 2 &&
      Math.abs(prevY - incomingY) < 2;
    if (samePos) {
      if (prevId === incomingId) {
        return;
      }
      if (prevId === null && incomingId !== null) {
        holder.sourceId = incomingId;
        return;
      }
      if (prevId !== null && incomingId === null) {
        return;
      }
    } else if (!prevHasPos && !incomingHasPos) {
      if (prevId === incomingId) {
        return;
      }
      if (prevId === null && incomingId !== null) {
        holder.sourceId = incomingId;
        return;
      }
      if (prevId !== null && incomingId === null) {
        return;
      }
    } else if (!prevHasPos && incomingHasPos && (prevId === null || prevId === incomingId)) {
      if (prevId === null && incomingId !== null) {
        holder.sourceId = incomingId;
      }
      holder.sourceX = incomingX;
      holder.sourceY = incomingY;
      return;
    } else if (prevHasPos && !incomingHasPos && (incomingId === null || prevId === incomingId)) {
      return;
    }
  }

  let list = holder.mergedSources;
  if (list === undefined) {
    list = [];
    if (prevHasPos || prevId !== null) {
      list.push({
        id: prevId,
        x: prevHasPos ? prevX : Number.NaN,
        y: prevHasPos ? prevY : Number.NaN,
      });
    }
    holder.mergedSources = list;
  }

  if (incomingHasPos || incomingId !== null) {
    let alreadyPresent = false;
    let nanIdIdx = -1;
    let nullPosIdx = -1;
    for (let k = 0; k < list.length; k++) {
      const m = list[k]!;
      const mHasPos = Number.isFinite(m.x) && Number.isFinite(m.y);
      const posMatch =
        incomingHasPos &&
        mHasPos &&
        Math.abs(m.x - incomingX) < 2 &&
        Math.abs(m.y - incomingY) < 2;
      if (m.id === incomingId && (posMatch || (incomingId !== null && !incomingHasPos))) {
        alreadyPresent = true;
        break;
      }
      if (m.id !== null && incomingId === null && posMatch) {
        alreadyPresent = true;
        break;
      }
      if (
        nanIdIdx === -1 &&
        incomingId !== null &&
        m.id === incomingId &&
        incomingHasPos &&
        !mHasPos
      ) {
        nanIdIdx = k;
      }
      if (nullPosIdx === -1 && m.id === null && incomingId !== null && posMatch) {
        nullPosIdx = k;
      }
    }
    if (!alreadyPresent) {
      if (nanIdIdx !== -1 && nullPosIdx !== -1) {
        list[nullPosIdx] = { id: incomingId, x: incomingX, y: incomingY };
        list.splice(nanIdIdx, 1);
      } else if (nanIdIdx !== -1) {
        list[nanIdIdx] = { id: incomingId, x: incomingX, y: incomingY };
      } else if (nullPosIdx !== -1) {
        list[nullPosIdx] = { id: incomingId, x: incomingX, y: incomingY };
      } else if (list.length < MAX_MERGED_FLASH_SOURCES) {
        list.push({
          id: incomingId,
          x: incomingHasPos ? incomingX : Number.NaN,
          y: incomingHasPos ? incomingY : Number.NaN,
        });
      }
    }
  }

  let distinctId: string | null = null;
  let hasNullId = false;
  let conflicting = holder.hasConflictingSources === true;
  for (let k = 0; k < list.length; k++) {
    const mid = list[k]!.id;
    if (mid === null) {
      hasNullId = true;
    } else if (distinctId === null) {
      distinctId = mid;
    } else if (distinctId !== mid) {
      conflicting = true;
    }
  }
  if (incomingId !== null && ((distinctId !== null && incomingId !== distinctId) || hasNullId)) {
    conflicting = true;
  }
  if (distinctId !== null && hasNullId) {
    conflicting = true;
  }

  if (conflicting) {
    holder.sourceId = null;
    holder.hasConflictingSources = true;
  } else if (distinctId !== null) {
    holder.sourceId = distinctId;
  }
  if (incomingHasPos) {
    holder.sourceX = incomingX;
    holder.sourceY = incomingY;
  }
}

function hasAnyNonNullMergedSourceId(
  mergedSources: readonly MergedFlashSource[] | undefined,
): boolean {
  if (mergedSources === undefined) {
    return false;
  }
  for (let i = 0; i < mergedSources.length; i++) {
    if (mergedSources[i]!.id !== null) {
      return true;
    }
  }
  return false;
}

function matchesMergedSourceId(
  sourceId: string,
  mergedSources: readonly MergedFlashSource[] | undefined,
): boolean {
  if (mergedSources === undefined) {
    return false;
  }
  for (let i = 0; i < mergedSources.length; i++) {
    const mid = mergedSources[i]!.id;
    if (mid !== null && mid === sourceId) {
      return true;
    }
  }
  return false;
}

function matchesMergedSourceExactPos(
  x: number,
  y: number,
  mergedSources: readonly MergedFlashSource[] | undefined,
  candidateSourceId: string | null,
): boolean {
  if (mergedSources === undefined) {
    return false;
  }
  for (let i = 0; i < mergedSources.length; i++) {
    const ms = mergedSources[i]!;
    if (candidateSourceId !== null && ms.id !== null && ms.id !== candidateSourceId) {
      continue;
    }
    if (
      Number.isFinite(ms.x) &&
      Number.isFinite(ms.y) &&
      Math.abs(x - ms.x) < 2 &&
      Math.abs(y - ms.y) < 2
    ) {
      return true;
    }
  }
  return false;
}

function matchesMergedSourceRadius(
  x: number,
  y: number,
  mergedSources: readonly MergedFlashSource[] | undefined,
  radiusPx: number,
  useEuclidean: boolean,
  candidateSourceId: string | null,
): boolean {
  if (mergedSources === undefined) {
    return false;
  }
  const r2 = radiusPx * radiusPx;
  for (let i = 0; i < mergedSources.length; i++) {
    const ms = mergedSources[i]!;
    if (candidateSourceId !== null && ms.id !== null && ms.id !== candidateSourceId) {
      continue;
    }
    if (!Number.isFinite(ms.x) || !Number.isFinite(ms.y)) {
      continue;
    }
    const dx = x - ms.x;
    const dy = y - ms.y;
    if (useEuclidean ? dx * dx + dy * dy <= r2 : Math.abs(dx) <= radiusPx && Math.abs(dy) <= radiusPx) {
      return true;
    }
  }
  return false;
}

interface StageEffect {
  kind: StageEffectKind;
  ageMs: number;
  durationMs: number;
  freezeDuringHitstop: boolean;
  syncDelayWithHitstop?: boolean;
  rawDelayMs?: number;
  oldestSyncedRawDelayMs?: number;
  newestSyncedRawDelayMs?: number;
  oldestUnsyncedAgeMs?: number;
  newestUnsyncedAgeMs?: number;
  x: number;
  y: number;
  sourceX: number;
  sourceY: number;
  auxX: number;
  auxY: number;
  color: string;
  secondaryColor: string;
  angle: number;
  scale: number;
  seedPhase: number;
  bindChancePct: number;
  targetId: string | null;
  sourceId?: string | null;
  hasConflictingSources?: boolean;
  mergedSources?: MergedFlashSource[];
  label: string;
  isHeavy: boolean;
  element?: ElementId | null;
  skillTier?: SkillVisualTier;
  isDetonate?: boolean;
  isBackRow?: boolean;
  isBoss?: boolean;
  isCrit?: boolean;
  isDisadvantage?: boolean;
  hasShieldOverlay?: boolean;
  isShieldBreak?: boolean;
  suppressCoreFlare?: boolean;
  multiHitIndex?: number;
  readonly arcCurvature?: number;
  readonly strikeTiltOffsetRad?: number;
  spanX?: number;
  spanY?: number;
  cachedBadgeWidth?: number;
  cachedBadgeFont?: string;
  cachedBadgeCtxToken?: number;
}

type CalloutTier = 'major' | 'minor';
type CalloutCategory = 'damage' | 'break' | 'status' | 'heal' | 'other';
type CalloutDamageKind = 'hit' | 'crit' | 'echo' | 'corrode' | null;
type CalloutEffectiveness = 'advantage' | 'disadvantage' | 'neutral' | null;

interface CalloutSpawnMeta {
  readonly category: CalloutCategory;
  readonly priority: number;
  readonly numericTotal: number | null;
  readonly damageKind: CalloutDamageKind;
  readonly effectiveness: CalloutEffectiveness;
  readonly compactTokens?: string[];
  readonly isLevelUp?: boolean;
  readonly multiHitIndex?: number;
  readonly tacticalHighlight?: VfxTacticalHighlight | null;
}

interface FloatingCallout {
  ageMs: number;
  durationMs: number;
  x: number;
  y: number;
  anchorX: number;
  anchorY: number;
  baseText: string;
  repeatCount: number;
  text: string;
  fontSize: number;
  font: string;
  color: string;
  element: ElementId | null;
  banner: boolean;
  targetId: string | null;
  tier: CalloutTier;
  category: CalloutCategory;
  priority: number;
  numericTotal: number | null;
  damageKind: CalloutDamageKind;
  effectiveness: CalloutEffectiveness;
  compactTokens?: string[];
  readonly isLevelUp?: boolean;
  multiHitIndex?: number;
  tacticalHighlight?: VfxTacticalHighlight | null;
  insertionOrder: number;
  hasRendered?: boolean;
  cachedTextWidth?: number;
  cachedText?: string;
  cachedFont?: string;
  cachedCtxToken?: number;
  cachedRimStroke?: string;
  cachedRimColor?: string;
  cachedRimAlpha?: number;
  cachedMinorAccentStroke?: string;
  cachedMinorAccentColor?: string;
}

type CanvasSetTransform6Fn = (
  a: number,
  b: number,
  c: number,
  d: number,
  e: number,
  f: number,
) => void;

type CanvasNoArgVoidFn = () => void;

interface CalloutDrawBatch {
  useTransformReset: boolean;
  setTransform: CanvasSetTransform6Fn | null;
  outerSaveRestored: boolean;
  baseA: number; baseB: number; baseC: number;
  baseD: number; baseE: number; baseF: number;
  baseAlpha: number;
  baseLineCap: CanvasLineCap;
  baseMiterLimit: number;
  drawnCount: number;
  activeFont: string | null;
  activeFontApplied: boolean;
  activeGlobalAlpha: number;
  ctxToken: number;
}

interface CameraShake {
  ageMs: number;
  durationMs: number;
  amplitude: number;
  phaseX: number;
  phaseY: number;
  freqX: number;
  freqY: number;
}

type UnitMotionKind =
  | 'lunge'
  | 'recoil'
  | 'miss_sidestep'
  | 'swap_retreat'
  | 'swap_enter'
  | 'bind_tremor'
  | 'bind_dissolve'
  | 'rage_surge'
  | 'heal_lift'
  | 'defeat_fade';

interface UnitMotion {
  unitId: string;
  kind: UnitMotionKind;
  ageMs: number;
  durationMs: number;
  delayMs: number;
  holdMs?: number;
  dirX: number;
  dirY: number;
  distance: number;
  arcHeight: number;
  seedPhase: number;
  freezeDuringHitstop: boolean;
  isBindFailRage?: boolean;
}

interface UnitHitFlash {
  unitId: string;
  ageMs: number;
  durationMs: number;
  rawDelayMs?: number;
  syncDelayWithHitstop?: boolean;
  x?: number;
  y?: number;
  sourceId?: string | null;
  hasConflictingSources?: boolean;
  mergedSources?: MergedFlashSource[];
  sourceX?: number;
  sourceY?: number;
}

interface PendingHitstop {
  delayRemainingMs: number;
  readonly durationMs: number;
  readonly syncWithHitstop: boolean;
}

interface PendingBindClear {
  delayRemainingMs: number;
  readonly targetId: string | null;
}

function assertNever(_value: never): void {
  void _value;
}

function clamp(value: number, min: number, max: number): number {
  const safeMin = Number.isFinite(min) ? min : 0;
  const safeMax = Number.isFinite(max) ? Math.max(safeMin, max) : safeMin;
  if (!Number.isFinite(value)) return safeMin;
  if (value < safeMin) return safeMin;
  if (value > safeMax) return safeMax;
  return value;
}

function readFinitePointSafe(point: unknown): Point2D | undefined {
  if (point == null || (typeof point !== 'object' && typeof point !== 'function')) {
    return undefined;
  }
  try {
    const x = (point as { readonly x?: unknown }).x;
    const y = (point as { readonly y?: unknown }).y;
    if (
      typeof x === 'number' &&
      typeof y === 'number' &&
      Number.isFinite(x) &&
      Number.isFinite(y)
    ) {
      return { x, y };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function easeOutCubic(t: number): number {
  const u = 1 - clamp(t, 0, 1);
  return 1 - u * u * u;
}

function easeOutQuint(t: number): number {
  const u = 1 - clamp(t, 0, 1);
  const u2 = u * u;
  return 1 - u2 * u2 * u;
}

function easeInOutQuad(t: number): number {
  const c = clamp(t, 0, 1);
  return c < 0.5 ? 2 * c * c : 1 - Math.pow(-2 * c + 2, 2) * 0.5;
}

function easeInOutCubic(t: number): number {
  const c = clamp(t, 0, 1);
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) * 0.5;
}

function easeOutQuad(t: number): number {
  const u = 1 - clamp(t, 0, 1);
  return 1 - u * u;
}

function normalizeDirection(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
): { readonly x: number; readonly y: number } {
  const dx = toX - fromX;
  const dy = toY - fromY;
  const len = Math.hypot(dx, dy);
  if (len < 0.001) {
    return { x: 1, y: 0 };
  }
  return { x: dx / len, y: dy / len };
}

function createEmptyParticleSlot(): ParticleSlot {
  return {
    active: false,
    kind: 'diamond',
    ageMs: 0,
    durationMs: 1,
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    ay: 0,
    drag: 0,
    startX: 0,
    startY: 0,
    ctrlX: 0,
    ctrlY: 0,
    endX: 0,
    endY: 0,
    size: 4,
    angle: 0,
    spin: 0,
    color: PALETTE.textPrimary,
    accentColor: PALETTE.inkDeep,
    alpha: 1,
    freezeDuringHitstop: false,
    syncDelayWithHitstop: false,
    suppressCoreFlare: false,
    isLevelUpMote: false,
  };
}

function resolveParticleCapacity(requested: number | undefined): number {
  if (requested === undefined || !Number.isFinite(requested)) {
    return HARD_MAX_PARTICLES;
  }
  return clamp(Math.floor(requested), 0, HARD_MAX_PARTICLES);
}

function resolveMaxVisibleCallouts(
  calloutClarity: boolean,
  requested: number | undefined,
  maxPool: number,
): number {
  if (requested !== undefined && Number.isFinite(requested)) {
    return clamp(Math.floor(requested), 1, maxPool);
  }
  return calloutClarity ? DEFAULT_CLARITY_MAX_VISIBLE_CALLOUTS : maxPool;
}

function extractPositiveInt(value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) {
    return null;
  }
  const rounded = Math.round(value);
  return rounded > 0 ? rounded : null;
}

const MAX_EVENT_LABEL_LENGTH = 96;
const MAX_VISUAL_SEED_LENGTH = 128;
const MAX_TEXT_WIDTH_CACHE_TEXT_LENGTH = 128;
const MAX_TEXT_WIDTH_CACHE_FONT_LENGTH = 256;
const MAX_TEXT_WIDTH_MEASURE_LENGTH = 256;
const MAX_BOSS_VIGNETTE_DIMENSION = 4096;

function normalizeUnitId(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length === 0) {
    return null;
  }
  return raw.length > MAX_VISUAL_SEED_LENGTH ? raw.slice(0, MAX_VISUAL_SEED_LENGTH) : raw;
}

function hashVisualSeedBounded(input: string): number {
  const safeInput =
    input.length > MAX_VISUAL_SEED_LENGTH ? input.slice(0, MAX_VISUAL_SEED_LENGTH) : input;
  return hashVisualSeed(safeInput);
}

function normalizeEventLabel(label: string | undefined): string {
  if (typeof label !== 'string' || label.length === 0) {
    return '';
  }
  const bounded =
    label.length > MAX_EVENT_LABEL_LENGTH * 2
      ? label.slice(0, MAX_EVENT_LABEL_LENGTH * 2)
      : label;
  const trimmed = bounded.trim();
  return trimmed.length > MAX_EVENT_LABEL_LENGTH
    ? trimmed.slice(0, MAX_EVENT_LABEL_LENGTH)
    : trimmed;
}

function extractLabelNumberSum(label: string | undefined): number | null {
  if (typeof label !== 'string' || label.length === 0) {
    return null;
  }
  const bounded =
    label.length > MAX_TEXT_WIDTH_MEASURE_LENGTH
      ? label.slice(0, MAX_TEXT_WIDTH_MEASURE_LENGTH)
      : label;
  const matches = bounded.match(CALLOUT_POSITIVE_NUM_RE);
  if (!matches || matches.length === 0) {
    return null;
  }
  let sum = 0;
  for (let i = 0; i < matches.length; i++) {
    const parsed = Math.round(Number.parseFloat(matches[i]!));
    if (Number.isFinite(parsed) && parsed > 0) {
      sum += parsed;
    }
  }
  return sum > 0 ? sum : null;
}

function normalizeCompactStatusToken(raw: string): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  const match = CLARITY_STATUS_TOKEN_RE.exec(trimmed);
  if (match === null) {
    return trimmed;
  }
  const delta = Number.parseInt(match[2]!, 10);
  if (!Number.isFinite(delta) || delta <= 0) {
    return trimmed;
  }
  return `${match[1]!}+${delta}`;
}

function sumNullablePositive(a: number | null, b: number | null): number | null {
  if (a !== null && b !== null) {
    return a + b;
  }
  return a ?? b;
}

function getEffectivenessRank(eff: CalloutEffectiveness): number {
  if (eff === 'advantage') return 3;
  if (eff === 'neutral') return 2;
  if (eff === 'disadvantage') return 1;
  return 0;
}

function outranksCallout(a: FloatingCallout, b: FloatingCallout): boolean {
  if (a.priority !== b.priority) {
    return a.priority > b.priority;
  }
  if (Math.abs(a.ageMs - b.ageMs) > TIME_EPSILON_MS) {
    return a.ageMs < b.ageMs;
  }
  const numA = a.numericTotal ?? -1;
  const numB = b.numericTotal ?? -1;
  if (numA !== numB) {
    return numA > numB;
  }
  return a.insertionOrder > b.insertionOrder;
}

function outranksCalloutForPoolEviction(a: FloatingCallout, b: FloatingCallout): boolean {
  if (a.priority !== b.priority) {
    return a.priority > b.priority;
  }
  const aActive = a.ageMs >= 0;
  const bActive = b.ageMs >= 0;
  if (aActive !== bActive) {
    return aActive;
  }
  if (Math.abs(a.ageMs - b.ageMs) > TIME_EPSILON_MS) {
    // Among active (>=0): smaller ageMs (newer) wins; among delayed (<0): larger ageMs (activating sooner) wins.
    return aActive ? a.ageMs < b.ageMs : a.ageMs > b.ageMs;
  }
  const numA = a.numericTotal ?? -1;
  const numB = b.numericTotal ?? -1;
  if (numA !== numB) {
    return numA > numB;
  }
  return a.insertionOrder > b.insertionOrder;
}

function buildCalloutFont(
  fontSize: number,
  tier: CalloutTier,
  banner: boolean,
  calloutClarity: boolean,
  isLevelUp = false,
): string {
  const safeFs = safeFontSize(fontSize);
  const fontWeight =
    tier === 'minor' ? (isLevelUp ? 600 : calloutClarity ? 500 : 600) : 700;
  const fontStack = banner ? FONT_SERIF : FONT_CALLOUT_NUM;
  return `${fontWeight} ${safeFs}px ${fontStack}`;
}

function formatCalloutNumber(value: number | null): string {
  if (value === null || !Number.isFinite(value)) {
    return '';
  }
  return String(Math.abs(Math.round(value)));
}

function safeFontSize(sizePx: number): number {
  if (!Number.isFinite(sizePx)) {
    return VIEWPORT.minFontPx;
  }
  return Math.max(VIEWPORT.minFontPx, Math.round(sizePx));
}

function computeCalloutFadeStartMs(totalMs: number, isMinorClarity = false): number {
  const fadeDurationMs = Math.min(200, Math.round(totalMs * (isMinorClarity ? 0.24 : 0.32)));
  return Math.max(0, totalMs - fadeDurationMs);
}

function traceHexShard(ctx: CanvasRenderingContext2D, radius: number): void {
  const rx = radius;
  const ry = radius * 0.72;
  ctx.moveTo(0, -ry * 1.15);
  ctx.lineTo(rx * 0.85, -ry * 0.45);
  ctx.lineTo(rx * 0.95, ry * 0.42);
  ctx.lineTo(0, ry * 1.12);
  ctx.lineTo(-rx * 0.92, ry * 0.36);
  ctx.lineTo(-rx * 0.78, -ry * 0.52);
  ctx.closePath();
}

function traceChamferedSquare(ctx: CanvasRenderingContext2D, half: number, chamfer: number): void {
  ctx.beginPath();
  ctx.moveTo(-half + chamfer, -half);
  ctx.lineTo(half - chamfer, -half);
  ctx.lineTo(half, -half + chamfer);
  ctx.lineTo(half, half - chamfer);
  ctx.lineTo(half - chamfer, half);
  ctx.lineTo(-half + chamfer, half);
  ctx.lineTo(-half, half - chamfer);
  ctx.lineTo(-half, -half + chamfer);
  ctx.closePath();
}

function traceChamferedRect(
  ctx: CanvasRenderingContext2D,
  halfW: number,
  halfH: number,
  chamfer: number,
  beginPath: CanvasRenderingContext2D['beginPath'],
  moveTo: CanvasRenderingContext2D['moveTo'],
  lineTo: CanvasRenderingContext2D['lineTo'],
  closePath: CanvasRenderingContext2D['closePath'],
): void {
  if (
    !Number.isFinite(halfW) ||
    !Number.isFinite(halfH) ||
    !Number.isFinite(chamfer) ||
    halfW <= 0 ||
    halfH <= 0
  ) {
    return;
  }
  const c = clamp(chamfer, 0, Math.min(halfW, halfH) * 0.45);
  beginPath.call(ctx);
  moveTo.call(ctx, -halfW + c, -halfH);
  lineTo.call(ctx, halfW - c, -halfH);
  lineTo.call(ctx, halfW, -halfH + c);
  lineTo.call(ctx, halfW, halfH - c);
  lineTo.call(ctx, halfW - c, halfH);
  lineTo.call(ctx, -halfW + c, halfH);
  lineTo.call(ctx, -halfW, halfH - c);
  lineTo.call(ctx, -halfW, -halfH + c);
  closePath.call(ctx);
}

function tracePlainHitContactNotch(
  ctx: CanvasRenderingContext2D,
  dirAngle: number,
  ease: number,
  scale: number,
  backRow: boolean,
): void {
  const notchS = Math.min(scale, backRow ? 0.85 : 1.15);
  const fx = Math.cos(dirAngle);
  const fy = Math.sin(dirAngle);
  const px = -fy;
  const py = fx;
  const innerF = (6.5 + 4 * ease) * notchS;
  const outerF = (2.0 + 4 * ease) * notchS;
  const innerP = (3.2 + 2.0 * ease) * notchS;
  const outerP = (9.5 + 5.5 * ease) * notchS;

  ctx.moveTo(fx * innerF + px * innerP, fy * innerF + py * innerP);
  ctx.lineTo(fx * outerF + px * outerP, fy * outerF + py * outerP);
  ctx.moveTo(fx * innerF - px * innerP, fy * innerF - py * innerP);
  ctx.lineTo(fx * outerF - px * outerP, fy * outerF - py * outerP);
}

function getStageEffectPriority(kind: StageEffectKind): number {
  switch (kind) {
    case 'element_residue':
      return 0;
    case 'cast_sigil':
    case 'impact_flash':
      return 1;
    case 'element_projectile':
    case 'aoe_sweep':
    case 'miss_ghost':
    case 'resisted_deflect':
    case 'weakness_glyph':
    case 'seal_stamp':
      return 2;
    case 'strike_arc':
    case 'shield_absorb':
    case 'shield_pierce':
    case 'corrode_burst':
    case 'echo_wave':
    case 'ember_flare':
    case 'heal_ripple':
    case 'swap_pedestal':
      return 3;
    case 'defeat_ring':
    case 'boss_interrupt_ring':
    case 'frost_ring':
    case 'bind_attempt':
    case 'bind_success':
    case 'bind_fail_rage':
    case 'level_up':
    case 'boss_intro':
      return 4;
    default:
      assertNever(kind);
      return 0;
  }
}

const DASH_EMPTY: number[] = [];
const DASH_TELEGRAPH: number[] = [6, 5];
const DASH_MISS_GHOST: number[] = [5, 4];
const DASH_DEFEAT_SEAL: number[] = [7, 5];
const DASH_BIND_SEAL: number[] = [8, 5];
const RAGE_FANG_OFFSETS = [-22, 0, 22] as const;
const PLAIN_HIT_SPARK_OFFSETS = [0, 0.34, -0.34] as const;
const SIGN_PAIR = [-1, 1] as const;
const CALLOUT_SAMPLE_OFFSETS = [0, 25, 55, 80, 120, 200, 320, 480, 600, 720] as const;
const CALLOUT_PREFER_RIGHT_DX_ORDER = [0, 74, 148, -74, 222, 296, -128, 370] as const;
const CALLOUT_ALLY_BACK1_DX_ORDER = [50, 44, -52, 0, 74, 148, -74, 222, 296, -128, 370] as const;
const CALLOUT_FOE_FRONT_DX_ORDER = [
  148, -132, 180, 204, -168, 256, -204, 284, -228, 308, 326, 0, -94, 94,
] as const;
const CALLOUT_FAR_RIGHT_DX_ORDER = [0, 112, 212, -112, -212, -310, -400] as const;
const CALLOUT_DEFAULT_DX_ORDER = [0, 94, -94, 188, -188, 282, -282] as const;
const CALLOUT_LEVELUP_DEFAULT_DX_ORDER = [0, -72, 72, -144, 144, -216, 216, -288, 288] as const;
const CALLOUT_LEVELUP_RIGHT_DX_ORDER = [0, -72, -144, -216, -288, -360, 72, 144] as const;
const CALLOUT_DY_PHASES: readonly (readonly number[])[] = [
  [0, -14, -28, -42, -68, -106, -136],
  [36, 72, 108, 144],
];
const CALLOUT_FALLBACK_DY_ORDER = [
  0, -14, 28, -28, 56, 84, -42, 112, 140, -70, 168, -94, 196, 224,
] as const;
const CALLOUT_FALLBACK_DX_ORDER = [
  0, 72, -72, 144, -144, 216, -216, 288, -288, 360, -360, 432, -432, 504, -504, 576, -576,
] as const;
const CALLOUT_ELEMENT_EMBLEM_OPTS: Readonly<Record<ElementId, EmblemOptions>> = {
  metal: { color: ELEMENT_COLORS.metal },
  wood: { color: ELEMENT_COLORS.wood },
  water: { color: ELEMENT_COLORS.water },
  fire: { color: ELEMENT_COLORS.fire },
  earth: { color: ELEMENT_COLORS.earth },
};
const STATUS_COLOR_MAP: readonly (readonly [string, string])[] = [
  ['蚀', PALETTE.clanCorrode],
  ['印', PALETTE.amberBright],
  ['余响', PALETTE.clanEcho],
  ['鸣', PALETTE.clanEcho],
  ['烬', PALETTE.clanEmber],
  ['易', PALETTE.dangerCoral],
  ['封', PALETTE.dangerCoral],
  ['盾', PALETTE.jadeBright],
  ['充能', PALETTE.amberBright],
  ['剥盾', PALETTE.amberPrimary],
];

function setLineDashSafe(ctx: CanvasRenderingContext2D, segments: number[]): void {
  try {
    const fn = ctx.setLineDash;
    if (typeof fn === 'function') {
      fn.call(ctx, segments);
    }
  } catch {
    // Degrade cleanly on restricted/mock Canvas2D contexts without leaking ctx.save().
  }
}

type CanvasMethodKey = {
  [K in keyof CanvasRenderingContext2D]: CanvasRenderingContext2D[K] extends (
    ...args: never[]
  ) => unknown
    ? K
    : never;
}[keyof CanvasRenderingContext2D];

function readCtxMethodSafe<K extends CanvasMethodKey>(
  ctx: CanvasRenderingContext2D,
  key: K,
): CanvasRenderingContext2D[K] | null {
  try {
    const fn = ctx[key];
    return typeof fn === 'function' ? fn : null;
  } catch {
    return null;
  }
}

function readQuadraticCurveToSafe(
  ctx: CanvasRenderingContext2D,
): CanvasRenderingContext2D['quadraticCurveTo'] | null {
  return readCtxMethodSafe(ctx, 'quadraticCurveTo');
}

function traceSwapStrandSafe(
  ctx: CanvasRenderingContext2D,
  quad: CanvasRenderingContext2D['quadraticCurveTo'] | null,
  sx: number,
  sy: number,
  cx: number,
  ctrlY: number,
  ex: number,
  ey: number,
  b1x: number,
  seg1Y: number,
  b2x: number,
  seg2Y: number,
): CanvasRenderingContext2D['quadraticCurveTo'] | null {
  ctx.beginPath();
  ctx.moveTo(sx, sy);
  if (quad !== null) {
    try {
      quad.call(ctx, cx, ctrlY, ex, ey);
      return quad;
    } catch {
      ctx.beginPath();
      ctx.moveTo(sx, sy);
    }
  }
  ctx.lineTo(b1x, seg1Y);
  ctx.lineTo(b2x, seg2Y);
  ctx.lineTo(ex, ey);
  return null;
}

function setFontSafe(ctx: CanvasRenderingContext2D, font: string): boolean {
  try {
    ctx.font = font;
    return true;
  } catch {
    // Degrade cleanly on read-only/restricted Canvas2D mock contexts.
    return false;
  }
}

function applyFontSafe(ctx: CanvasRenderingContext2D, targetFont: string): boolean {
  if (setFontSafe(ctx, targetFont)) {
    return true;
  }
  try {
    return ctx.font === targetFont;
  } catch {
    return false;
  }
}

function hasVfxPathOps(ctx: CanvasRenderingContext2D): boolean {
  try {
    return (
      typeof ctx.beginPath === 'function' &&
      typeof ctx.moveTo === 'function' &&
      typeof ctx.lineTo === 'function' &&
      typeof ctx.closePath === 'function'
    );
  } catch {
    return false;
  }
}

function hasVfxBaseContext(
  ctx: CanvasRenderingContext2D | null | undefined,
): ctx is CanvasRenderingContext2D {
  if (ctx == null || (typeof ctx !== 'object' && typeof ctx !== 'function')) {
    return false;
  }
  try {
    return (
      typeof ctx.save === 'function' &&
      typeof ctx.restore === 'function' &&
      typeof ctx.translate === 'function' &&
      typeof ctx.scale === 'function' &&
      typeof ctx.rotate === 'function' &&
      typeof ctx.stroke === 'function' &&
      typeof ctx.fill === 'function'
    );
  } catch {
    return false;
  }
}

function hasVfxCanvasContext(
  ctx: CanvasRenderingContext2D | null | undefined,
  layer: 'all' | 'world' | 'overlay' = 'all',
): boolean {
  if (!hasVfxBaseContext(ctx)) {
    return false;
  }
  try {
    if (layer === 'overlay') {
      return typeof ctx.fillRect === 'function';
    }
    const hasWorldOps = hasVfxPathOps(ctx) && typeof ctx.arc === 'function';
    if (layer === 'world') {
      return hasWorldOps;
    }
    return hasWorldOps && typeof ctx.fillRect === 'function';
  } catch {
    return false;
  }
}

function traceRectPathSafe(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
): boolean {
  const beginPath = readCtxMethodSafe(ctx, 'beginPath');
  const moveTo = beginPath !== null ? readCtxMethodSafe(ctx, 'moveTo') : null;
  const lineTo = moveTo !== null ? readCtxMethodSafe(ctx, 'lineTo') : null;
  const closePath = lineTo !== null ? readCtxMethodSafe(ctx, 'closePath') : null;
  if (beginPath === null || moveTo === null || lineTo === null || closePath === null) {
    return false;
  }
  beginPath.call(ctx);
  moveTo.call(ctx, x, y);
  lineTo.call(ctx, x + w, y);
  lineTo.call(ctx, x + w, y + h);
  lineTo.call(ctx, x, y + h);
  closePath.call(ctx);
  return true;
}

function fillRectSafe(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const fn = readCtxMethodSafe(ctx, 'fillRect');
  if (fn !== null) {
    try {
      fn.call(ctx, x, y, w, h);
      return;
    } catch {
      // Fall back to path fill when optional fillRect call throws.
    }
  }
  const fillFn = readCtxMethodSafe(ctx, 'fill');
  if (fillFn !== null && traceRectPathSafe(ctx, x, y, w, h)) {
    (fillFn as CanvasNoArgVoidFn).call(ctx);
  }
}

function strokeRectSafe(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const fn = readCtxMethodSafe(ctx, 'strokeRect');
  if (fn !== null) {
    try {
      fn.call(ctx, x, y, w, h);
      return;
    } catch {
      // Fall back to path stroke when optional strokeRect call throws.
    }
  }
  const strokeFn = readCtxMethodSafe(ctx, 'stroke');
  if (strokeFn !== null && traceRectPathSafe(ctx, x, y, w, h)) {
    (strokeFn as CanvasNoArgVoidFn).call(ctx);
  }
}

function readBaseAlpha(ctx: CanvasRenderingContext2D): number {
  try {
    const raw = ctx.globalAlpha;
    return typeof raw === 'number' && Number.isFinite(raw) ? clamp(raw, 0, 1) : 1;
  } catch {
    return 1;
  }
}

function writeBaseAlphaSafe(ctx: CanvasRenderingContext2D, alpha: number): void {
  try {
    ctx.globalAlpha = Number.isFinite(alpha) ? clamp(alpha, 0, 1) : 1;
  } catch {
    // Degrade cleanly on read-only/restricted Canvas2D mock contexts without leaking ctx.save().
  }
}

const MAX_TEXT_WIDTH_CACHE = 256;
let TEXT_WIDTH_CACHE = new WeakMap<CanvasRenderingContext2D, Map<string, number>>();
let nextVfxContextToken = 1;
let VFX_CTX_TOKEN = new WeakMap<CanvasRenderingContext2D, number>();

function getVfxContextToken(ctx: CanvasRenderingContext2D): number {
  if ((typeof ctx !== 'object' && typeof ctx !== 'function') || ctx === null) {
    return 0;
  }
  try {
    let token = VFX_CTX_TOKEN.get(ctx);
    if (token === undefined) {
      token = nextVfxContextToken;
      nextVfxContextToken += 1;
      VFX_CTX_TOKEN.set(ctx, token);
    }
    return token;
  } catch {
    return 0;
  }
}

/**
 * Evicts per-context Canvas2D VFX caches (`impactFlashGradientCacheByCtx`, `TEXT_WIDTH_CACHE`,
 * and `VFX_CTX_TOKEN` active-item metric generations) on `contextrestored`, warmup canvas
 * release, or scene teardown.
 *
 * Passing `null` or `undefined` performs a global reset across all contexts; passing a specific
 * `CanvasRenderingContext2D` evicts only that context while preserving sibling contexts.
 */
export function releaseVfxContextCaches(ctx?: CanvasRenderingContext2D | null): void {
  if (ctx === undefined || ctx === null) {
    impactFlashGradientCacheByCtx = new WeakMap<
      CanvasRenderingContext2D,
      ImpactFlashGradientCache
    >();
    TEXT_WIDTH_CACHE = new WeakMap<CanvasRenderingContext2D, Map<string, number>>();
    VFX_CTX_TOKEN = new WeakMap<CanvasRenderingContext2D, number>();
    return;
  }
  if (typeof ctx !== 'object' && typeof ctx !== 'function') {
    return;
  }
  try {
    const gradCache = impactFlashGradientCacheByCtx.get(ctx);
    if (gradCache !== undefined) {
      gradCache.bySecondary.clear();
      gradCache.size = 0;
    }
    impactFlashGradientCacheByCtx.delete(ctx);
  } catch {
    // Degrade cleanly on hostile/revoked proxies or invalid WeakMap keys.
  }
  try {
    const widthCache = TEXT_WIDTH_CACHE.get(ctx);
    if (widthCache !== undefined) {
      widthCache.clear();
    }
    TEXT_WIDTH_CACHE.delete(ctx);
  } catch {
    // Degrade cleanly on hostile/revoked proxies or invalid WeakMap keys.
  }
  try {
    VFX_CTX_TOKEN.delete(ctx);
  } catch {
    // Degrade cleanly on hostile/revoked proxies or invalid WeakMap keys.
  }
}

function measureTextWidthExact(
  ctx: CanvasRenderingContext2D,
  text: string,
  font?: string,
): number | null {
  if (typeof text !== 'string' || text.length === 0) {
    return 0;
  }
  let fontKey = '';
  let measureTextFn: CanvasRenderingContext2D['measureText'];
  try {
    const fn = ctx.measureText;
    if (typeof fn !== 'function') {
      return null;
    }
    measureTextFn = fn;
    if (typeof font === 'string') {
      fontKey = font;
    } else {
      const ctxFont = ctx.font;
      fontKey = typeof ctxFont === 'string' ? ctxFont : '';
    }
  } catch {
    return null;
  }

  const canCache =
    text.length <= MAX_TEXT_WIDTH_CACHE_TEXT_LENGTH &&
    fontKey.length <= MAX_TEXT_WIDTH_CACHE_FONT_LENGTH;
  let cache: Map<string, number> | undefined;
  let cacheKey = '';
  if (canCache) {
    cacheKey = `${fontKey}\0${text}`;
    try {
      cache = TEXT_WIDTH_CACHE.get(ctx);
    } catch {
      cache = undefined;
    }
    if (cache !== undefined) {
      const cached = cache.get(cacheKey);
      if (cached !== undefined) {
        cache.delete(cacheKey);
        cache.set(cacheKey, cached);
        return cached;
      }
    }
  }

  const measureInput =
    text.length > MAX_TEXT_WIDTH_MEASURE_LENGTH
      ? text.slice(0, MAX_TEXT_WIDTH_MEASURE_LENGTH)
      : text;
  let measured: number | null = null;
  try {
    const metrics = measureTextFn.call(ctx, measureInput) as
      | { readonly width?: unknown }
      | null
      | undefined;
    if (
      metrics != null &&
      typeof metrics.width === 'number' &&
      Number.isFinite(metrics.width) &&
      metrics.width > 0
    ) {
      measured = metrics.width;
    }
  } catch {
    // Degrade cleanly on restricted/mock Canvas2D contexts.
  }
  if (measured === null) {
    return null;
  }
  if (canCache) {
    try {
      if (cache === undefined) {
        cache = new Map<string, number>();
        TEXT_WIDTH_CACHE.set(ctx, cache);
      } else if (cache.size >= MAX_TEXT_WIDTH_CACHE) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) {
          cache.delete(oldest);
        }
      }
      cache.set(cacheKey, measured);
    } catch {
      // Degrade cleanly on hostile/revoked proxy keys.
    }
  }
  return measured;
}

function estimateTextWidthFallback(text: string, fontSize: number): number {
  if (typeof text !== 'string' || text.length === 0) {
    return 0;
  }
  const limit = Math.min(text.length, MAX_TEXT_WIDTH_MEASURE_LENGTH);
  let units = 0;
  for (let i = 0; i < limit; i++) {
    units += text.charCodeAt(i) > 0x2e7f ? 1.0 : 0.62;
  }
  return units * fontSize;
}

function measureTextWidthSafe(
  ctx: CanvasRenderingContext2D,
  text: string,
  fontSize: number,
  font?: string,
): number {
  if (text.length === 0) {
    return 0;
  }
  const measured = measureTextWidthExact(ctx, text, font);
  return measured !== null ? measured : estimateTextWidthFallback(text, fontSize);
}

function drawOutlinedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  fillColor: string,
  strokeWidth: number,
  maxWidth?: number,
): void {
  if (!Number.isFinite(x) || !Number.isFinite(y) || typeof text !== 'string' || text.length === 0) {
    return;
  }
  const safeText =
    text.length > MAX_TEXT_WIDTH_MEASURE_LENGTH
      ? text.slice(0, MAX_TEXT_WIDTH_MEASURE_LENGTH)
      : text;
  const safeStrokeWidth = Number.isFinite(strokeWidth) && strokeWidth > 0 ? strokeWidth : 2;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.miterLimit = 2;
  ctx.strokeStyle = PALETTE.inkDeep;
  ctx.lineWidth = safeStrokeWidth;
  const hasMaxWidth = maxWidth !== undefined && Number.isFinite(maxWidth) && maxWidth > 0;
  const strokeTextFn = readCtxMethodSafe(ctx, 'strokeText');
  if (strokeTextFn !== null) {
    if (hasMaxWidth) {
      strokeTextFn.call(ctx, safeText, x, y, maxWidth);
    } else {
      strokeTextFn.call(ctx, safeText, x, y);
    }
  }
  ctx.fillStyle = fillColor;
  const fillTextFn = readCtxMethodSafe(ctx, 'fillText');
  if (fillTextFn !== null) {
    if (hasMaxWidth) {
      fillTextFn.call(ctx, safeText, x, y, maxWidth);
    } else {
      fillTextFn.call(ctx, safeText, x, y);
    }
  }
}

function compactInPlace<T>(items: T[], shouldKeep: (item: T) => boolean): void {
  if (items.length === 0) {
    return;
  }
  let writeIdx = 0;
  for (let readIdx = 0; readIdx < items.length; readIdx++) {
    const item = items[readIdx];
    if (item !== undefined && shouldKeep(item)) {
      items[writeIdx] = item;
      writeIdx++;
    }
  }
  items.length = writeIdx;
}

function isPendingHitstopActive(pending: PendingHitstop): boolean {
  return pending.delayRemainingMs > TIME_EPSILON_MS;
}

function isNotBossIntro(effect: StageEffect): boolean {
  return effect.kind !== 'boss_intro';
}

function isNotLevelUp(effect: StageEffect): boolean {
  return effect.kind !== 'level_up';
}

function isNotLevelUpCallout(callout: FloatingCallout): boolean {
  return callout.isLevelUp !== true;
}

function isStartedTimedItem(item: { readonly ageMs: number }): boolean {
  return item.ageMs >= 0;
}

function isUnitMotionStarted(motion: UnitMotion): boolean {
  return motion.ageMs >= motion.delayMs;
}

function isNotBindTremor(motion: UnitMotion): boolean {
  return motion.kind !== 'bind_tremor';
}

function isTimedItemActive(item: { readonly ageMs: number; readonly durationMs: number }): boolean {
  return item.ageMs + TIME_EPSILON_MS < item.durationMs;
}

function isUnitMotionActive(motion: UnitMotion): boolean {
  return (
    motion.ageMs + TIME_EPSILON_MS <
    motion.delayMs + motion.durationMs + (motion.holdMs ?? 0)
  );
}

function isStageEffectActive(effect: StageEffect): boolean {
  return effect.ageMs + TIME_EPSILON_MS < effect.durationMs;
}

function mergeCoalescedAgeMs(existingAgeMs: number, incomingAgeMs: number): number {
  if (existingAgeMs >= 0 && incomingAgeMs >= 0) {
    return Math.min(existingAgeMs, incomingAgeMs);
  }
  if (existingAgeMs < 0 && incomingAgeMs < 0) {
    return Math.max(existingAgeMs, incomingAgeMs);
  }
  return 0;
}

function getSkillTierRank(tier: SkillVisualTier | undefined, isDetonate: boolean): number {
  if (tier === 'ultimate' || isDetonate) return 3;
  if (tier === 'heavy') return 2;
  if (tier === undefined) return 1;
  return 0;
}

function computeMultiHitArcCurvature(hitIndex: number, hitTotal: number, calm: boolean): number {
  if (calm || hitTotal <= 1 || !Number.isFinite(hitIndex) || hitIndex < 0) {
    return 0;
  }
  const idx = Math.floor(hitIndex);
  const sign = idx % 2 === 0 ? 1 : -1;
  const mag = MULTI_HIT_ARC_MAGNITUDES[idx] ?? 34 + ((idx - 1) % 3) * 6;
  return clamp(sign * mag, -MAX_MULTI_HIT_ARC_CURVATURE, MAX_MULTI_HIT_ARC_CURVATURE);
}

function computeMultiHitStrikeTilt(hitIndex: number, hitTotal: number, calm: boolean): number {
  if (calm || hitTotal <= 1 || !Number.isFinite(hitIndex) || hitIndex < 0) {
    return 0;
  }
  const idx = Math.floor(hitIndex);
  return MULTI_HIT_STRIKE_TILT_PATTERN[idx % MULTI_HIT_STRIKE_TILT_PATTERN.length] ?? 0;
}

const DEFEAT_FIRE_CROWN_ANGLES: readonly [number, number, number, number] = [
  -1.08, -0.34, 0.34, 1.08,
];

const FOE_PRIMARY_PLATE_LEFT =
  BATTLE_FIXED_ANCHORS.foePrimaryPlate.cx - BATTLE_FIXED_ANCHORS.foePrimaryPlate.width * 0.5;
const FOE_PRIMARY_PLATE_RIGHT =
  BATTLE_FIXED_ANCHORS.foePrimaryPlate.cx + BATTLE_FIXED_ANCHORS.foePrimaryPlate.width * 0.5;
const FOE_PRIMARY_PLATE_Y = BATTLE_FIXED_ANCHORS.foePrimaryPlate.y;
const FOE_PRIMARY_PLATE_BOTTOM_PAD =
  BATTLE_FIXED_ANCHORS.foePrimaryPlate.y + BATTLE_FIXED_ANCHORS.foePrimaryPlate.height + 28;
const TURN_ORDER_RAIL_X = BATTLE_FIXED_ANCHORS.turnOrderRail.x;
const TURN_ORDER_RAIL_Y = BATTLE_FIXED_ANCHORS.turnOrderRail.y;
const CALLOUT_SAMPLE_COUNT = CALLOUT_SAMPLE_OFFSETS.length;

function resolveCalloutPopScale(
  reducedStimulus: boolean,
  cTier: CalloutTier,
  cCategory: CalloutCategory,
  cDamageKind: CalloutDamageKind,
  cEffectiveness: CalloutEffectiveness,
  fs: number,
): number {
  if (reducedStimulus || cTier === 'minor') {
    return 1;
  }
  if (cCategory === 'break' || cDamageKind === 'crit' || fs >= 28) {
    return 1.48;
  }
  if (cEffectiveness === 'advantage' || fs >= 24) {
    return 1.28;
  }
  return 1.12;
}

function resolveCalloutScaleAtAge(ageMs: number, peakScale: number): number {
  if (peakScale <= 1 || ageMs < 0) {
    return 1;
  }
  if (peakScale >= 1.4) {
    if (ageMs < 55) return 0.78 + 0.7 * easeOutCubic(ageMs / 55);
    if (ageMs < 110) return 1.48 - 0.52 * easeOutCubic((ageMs - 55) / 55);
    if (ageMs < 150) return 0.96 + 0.04 * easeOutQuad((ageMs - 110) / 40);
    return 1;
  }
  if (peakScale >= 1.2) {
    if (ageMs < 55) return 0.82 + 0.46 * easeOutCubic(ageMs / 55);
    if (ageMs < 110) return 1.28 - 0.3 * easeOutCubic((ageMs - 55) / 55);
    if (ageMs < 145) return 0.98 + 0.02 * easeOutQuad((ageMs - 110) / 35);
    return 1;
  }
  if (ageMs < 120) {
    const u = ageMs / 120;
    return u < 0.56
      ? 0.8 + 0.32 * easeOutCubic(u / 0.56)
      : 1.12 - 0.12 * easeOutQuint((u - 0.56) / 0.44);
  }
  return 1;
}

function estimateCalloutTextUnits(txt: string): number {
  const limit = Math.min(txt.length, MAX_TEXT_WIDTH_MEASURE_LENGTH);
  let units = 0;
  for (let idx = 0; idx < limit; idx += 1) {
    units += txt.charCodeAt(idx) > 0x2e7f ? 1.0 : 0.62;
  }
  return units;
}

function estimateCalloutHalfW(
  txt: string,
  fs: number,
  hasElement = false,
  isBanner = false,
  popScale = 1,
  isMinor = false,
): number {
  const safeScale = Number.isFinite(popScale) && popScale > 1 ? popScale : 1;
  const boundedLen = Math.min(txt.length, MAX_TEXT_WIDTH_MEASURE_LENGTH);
  const textW = estimateCalloutTextUnits(txt) * fs;
  const emblemSize = hasElement ? Math.max(16, Math.round(fs * 0.78)) : 0;
  const gap = hasElement ? 6 : 0;
  const pillPadX = isMinor ? 5 : 8;
  const pillRimW = isMinor ? 1.0 : 1.1;
  const strokeW = isMinor ? Math.max(2.6, fs * 0.19) : Math.max(4.4, fs * 0.24);
  const pillInnerW = hasElement ? emblemSize + gap + textW : textW;
  const contentW = isBanner
    ? textW + 36
    : pillInnerW + Math.max(strokeW, pillPadX * 2 + pillRimW);
  const actualHalfW = Math.ceil(contentW * 0.5 * safeScale);
  const legacyHalfW =
    Math.max(28, Math.ceil(boundedLen * fs * 0.48) + 6) +
    (hasElement ? Math.ceil(fs * 0.95) + 6 : 0) +
    (isBanner ? 20 : 0);
  return Math.max(legacyHalfW, actualHalfW);
}

function estimateCalloutHalfH(
  fs: number,
  isBanner = false,
  popScale = 1,
  isMinor = false,
  hasElement = false,
): number {
  const safeScale = Number.isFinite(popScale) && popScale > 1 ? popScale : 1;
  const emblemSize = hasElement ? Math.max(16, Math.round(fs * 0.78)) : 0;
  const pillPadY = isMinor ? 3 : 4.5;
  const pillRimW = isMinor ? 1.0 : 1.1;
  const strokeW = isMinor ? Math.max(2.6, fs * 0.19) : Math.max(4.4, fs * 0.24);
  const contentH = isBanner
    ? fs + 14
    : Math.max(fs, emblemSize) + Math.max(strokeW, pillPadY * 2 + pillRimW);
  const actualHalfH = Math.ceil(contentH * 0.5 * safeScale);
  const legacyHalfH = Math.ceil(fs * 0.6) + 4;
  return Math.max(legacyHalfH, actualHalfH);
}

function isSameClarityTarget(
  existing: FloatingCallout,
  targetId: string | null,
  x: number,
  y: number,
): boolean {
  if (targetId !== null && existing.targetId !== null) {
    return existing.targetId === targetId;
  }
  const dx = existing.anchorX - x;
  const dy = existing.anchorY - y;
  return dx * dx + dy * dy <= 28 * 28;
}

interface CalloutSweepState {
  readonly cacheX: Float32Array;
  readonly cacheHalfWPop: Float32Array;
  readonly cacheHalfHPop: Float32Array;
  readonly cacheHalfWBase: Float32Array;
  readonly cacheHalfHBase: Float32Array;
  readonly cacheSampleCount: Uint8Array;
  readonly cacheMinRefY: Float32Array;
  readonly cacheMaxRefY: Float32Array;
  readonly cacheRefY: Float32Array;
  cachedCount: number;
  hasRelicBounds: boolean;
  relicMinX: number;
  relicMaxX: number;
  relicMinY: number;
  relicMaxY: number;
  bossHudActive: boolean;
  minCy: number;
  maxCy: number;
  endOffsetY: number;
  settleOffsetY: number;
  baseHalfH: number;
  baseCrownHalfW: number;
  clampedX: number;
  startY: number;
  strictSideMinX: number;
  strictSideMaxX: number;
  sideMinX: number;
  sideMaxX: number;
  skipIdx: number;
  isLevelUp: boolean;
  hasBestStrict: boolean;
  bestStrictX: number;
  bestStrictY: number;
  bestStrictDistSq: number;
  hasBestSide: boolean;
  bestSideX: number;
  bestSideY: number;
  bestSideDistSq: number;
  hasBestAny: boolean;
  bestAnyX: number;
  bestAnyY: number;
  bestAnyDistSq: number;
  hasBestUiClear: boolean;
  bestUiClearX: number;
  bestUiClearY: number;
  bestUiClearDistSq: number;
  hasBestCoreHud: boolean;
  bestCoreHudX: number;
  bestCoreHudY: number;
  bestCoreHudDistSq: number;
}

function collidesWithCachedCallout(
  state: CalloutSweepState,
  candX: number,
  candY: number,
  halfW: number,
  halfH: number,
  skipIdx: number,
  usePopScale: boolean,
): boolean {
  const cacheX = state.cacheX;
  const cacheHalfW = usePopScale ? state.cacheHalfWPop : state.cacheHalfWBase;
  const cacheHalfH = usePopScale ? state.cacheHalfHPop : state.cacheHalfHBase;
  const cacheSamples = state.cacheSampleCount;
  const cacheMinRef = state.cacheMinRefY;
  const cacheMaxRef = state.cacheMaxRefY;
  const refYBuf = state.cacheRefY;
  const count = state.cachedCount;
  for (let i = 0; i < count; i++) {
    if (i === skipIdx) {
      continue;
    }
    const nSamples = cacheSamples[i]!;
    if (nSamples === 0) {
      continue;
    }
    if (Math.abs(cacheX[i]! - candX) >= cacheHalfW[i]! + halfW + 8) {
      continue;
    }
    const existingH = cacheHalfH[i]!;
    const minGapY = existingH + halfH + 4 > 34 ? existingH + halfH + 4 : 34;
    const minRef = cacheMinRef[i]!;
    const maxRef = cacheMaxRef[i]!;
    if (candY <= minRef - minGapY || candY >= maxRef + minGapY) {
      continue;
    }
    if (maxRef - minRef < minGapY * 2) {
      return true;
    }
    const baseOffset = i * CALLOUT_SAMPLE_COUNT;
    for (let sIdx = 0; sIdx < nSamples; sIdx += 1) {
      if (Math.abs(refYBuf[baseOffset + sIdx]! - candY) < minGapY) {
        return true;
      }
    }
  }
  return false;
}

function intersectsPhase3CoreHudRect(
  cx: number,
  topY: number,
  botY: number,
  checkHalfW: number,
  isLevelUp: boolean,
  hasRelicBounds: boolean,
  relicMinX: number,
  relicMaxX: number,
  relicMinY: number,
  relicMaxY: number,
  bossHudActive: boolean,
): boolean {
  if (topY < 56 || botY > VIEWPORT.height - 148) {
    return true;
  }
  if (cx - checkHalfW < 436 && topY < 90) {
    return true;
  }
  if (
    hasRelicBounds &&
    (!isLevelUp || relicMinY >= 400) &&
    cx + checkHalfW > relicMinX - 4 &&
    cx - checkHalfW < relicMaxX + 4 &&
    botY > relicMinY - 4 &&
    topY < relicMaxY + 4
  ) {
    return true;
  }
  if (isLevelUp) {
    return cx + checkHalfW > 1050 && topY < 316;
  }
  if (
    bossHudActive &&
    cx + checkHalfW > 234 &&
    cx - checkHalfW < 946 &&
    botY > 96 &&
    topY < 192
  ) {
    return true;
  }
  if (cx - checkHalfW < 790 && botY > 424) {
    return true;
  }
  if (
    cx + checkHalfW > FOE_PRIMARY_PLATE_LEFT - 6 &&
    cx - checkHalfW < FOE_PRIMARY_PLATE_RIGHT + 6 &&
    botY > FOE_PRIMARY_PLATE_Y - 6 &&
    topY < FOE_PRIMARY_PLATE_BOTTOM_PAD
  ) {
    return true;
  }
  if (
    topY < TURN_ORDER_RAIL_Y + 22 &&
    cx + checkHalfW > TURN_ORDER_RAIL_X - 270 &&
    cx - checkHalfW < TURN_ORDER_RAIL_X + 270
  ) {
    return true;
  }
  return false;
}

function intersectsPhase3UiDetailRect(
  cx: number,
  topY: number,
  botY: number,
  checkHalfW: number,
  baseCrownHalfW: number,
  isLevelUp: boolean,
): boolean {
  if (isLevelUp) {
    return false;
  }
  // Keep back-foe mini-plates clear (x > 860, y > 384)
  if (cx + baseCrownHalfW > 860 && botY > 384) {
    return true;
  }
  // Keep foeFront target-lock pill clear (712..848, 382..422)
  if (cx + checkHalfW > 712 && cx - checkHalfW < 848 && botY > 382 && topY < 422) {
    return true;
  }
  // Keep allyFront below-plinth clan telemetry ribbon clear (270..590, 390..424)
  if (cx + checkHalfW > 270 && cx - checkHalfW < 590 && botY > 390 && topY < 424) {
    return true;
  }
  // Keep foeBack[0] & foeBack[1] `[J]/[K] 越排满伤` pills clear across full trajectory
  if (cx + baseCrownHalfW > 892 && cx - baseCrownHalfW < 1040 && botY > 256 && topY < 288) {
    return true;
  }
  if (cx + baseCrownHalfW > 1082 && cx - baseCrownHalfW < 1230 && botY > 256 && topY < 288) {
    return true;
  }
  // Keep back-ally [2]/[3] switch key badges clear across full trajectory
  if (cx + baseCrownHalfW > 158 && cx - baseCrownHalfW < 234 && botY > 184 && topY < 296) {
    return true;
  }
  if (cx + baseCrownHalfW > 224 && cx - baseCrownHalfW < 292 && botY > 274 && topY < 392) {
    return true;
  }
  return false;
}

function intersectsPhase3CrownRect(
  cx: number,
  cy: number,
  baseCrownHalfW: number,
  baseHalfH: number,
  settleOffsetY: number,
  isLevelUp: boolean,
): boolean {
  if (isLevelUp) {
    return false;
  }
  // Keep core creature crowns clear across spawn (cy) and settled rise (cy + settleOffset)
  const settleY = cy + settleOffsetY;
  for (let pass = 0; pass < 2; pass += 1) {
    const py = pass === 0 ? cy : settleY;
    const pTop = py - baseHalfH;
    const pBot = py + baseHalfH;
    if (cx + baseCrownHalfW > 728 && cx - baseCrownHalfW < 832 && pBot > 258 && pTop < 368) {
      return true;
    }
    if (cx + baseCrownHalfW > 380 && cx - baseCrownHalfW < 480 && pBot > 258 && pTop < 368) {
      return true;
    }
    if (cx + baseCrownHalfW > 924 && cx - baseCrownHalfW < 1008 && pBot > 268 && pTop < 374) {
      return true;
    }
    if (cx + baseCrownHalfW > 1114 && cx - baseCrownHalfW < 1198 && pBot > 268 && pTop < 374) {
      return true;
    }
  }
  return false;
}

// Hoisted module-level zero-allocation sweep helper (zero per-callout closure or object GC).
const considerSweepRow = (
  state: CalloutSweepState,
  cy: number,
  rowMinX: number,
  rowMaxX: number,
  usePop: boolean,
  checkW: number,
  checkH: number,
): void => {
  if (cy < state.minCy || cy > state.maxCy) {
    return;
  }
  const baseHalfH = state.baseHalfH;
  const topY = cy + state.endOffsetY - baseHalfH;
  const botY = cy + baseHalfH;
  if (topY < 56 || botY > VIEWPORT.height - 148) {
    return;
  }

  // Precompute 16-bit Y-collision bitmask once per row (MAX_CALLOUTS === 16 <= 31).
  const cacheX = state.cacheX;
  const cacheHalfW = usePop ? state.cacheHalfWPop : state.cacheHalfWBase;
  const cacheHalfH = usePop ? state.cacheHalfHPop : state.cacheHalfHBase;
  const cacheSamples = state.cacheSampleCount;
  const cacheMinRef = state.cacheMinRefY;
  const cacheMaxRef = state.cacheMaxRefY;
  const refYBuf = state.cacheRefY;
  const count = state.cachedCount;
  const skipIdx = state.skipIdx;
  let rowYMask = 0;
  for (let i = 0; i < count; i++) {
    if (i === skipIdx) {
      continue;
    }
    const nSamples = cacheSamples[i]!;
    if (nSamples === 0) {
      continue;
    }
    const existingH = cacheHalfH[i]!;
    const minGapY = existingH + checkH + 4 > 34 ? existingH + checkH + 4 : 34;
    const minRef = cacheMinRef[i]!;
    const maxRef = cacheMaxRef[i]!;
    if (cy <= minRef - minGapY || cy >= maxRef + minGapY) {
      continue;
    }
    if (maxRef - minRef < minGapY * 2) {
      rowYMask |= 1 << i;
      continue;
    }
    const baseOffset = i * CALLOUT_SAMPLE_COUNT;
    for (let sIdx = 0; sIdx < nSamples; sIdx += 1) {
      if (Math.abs(refYBuf[baseOffset + sIdx]! - cy) < minGapY) {
        rowYMask |= 1 << i;
        break;
      }
    }
  }

  const isLevelUp = state.isLevelUp;
  const hasRelicBounds = state.hasRelicBounds;
  const relicMinX = state.relicMinX;
  const relicMaxX = state.relicMaxX;
  const relicMinY = state.relicMinY;
  const relicMaxY = state.relicMaxY;
  const bossHudActive = state.bossHudActive;
  const baseCrownHalfW = state.baseCrownHalfW;
  const settleOffsetY = state.settleOffsetY;
  const clampedX = state.clampedX;
  const dy = cy - state.startY;
  const dySq = dy * dy;
  const strictSideMinX = state.strictSideMinX;
  const strictSideMaxX = state.strictSideMaxX;
  const sideMinX = state.sideMinX;
  const sideMaxX = state.sideMaxX;
  const xPad = checkW + 8;

  for (let cx = rowMinX; cx <= rowMaxX; cx += 24) {
    if (
      intersectsPhase3CoreHudRect(
        cx,
        topY,
        botY,
        checkW,
        isLevelUp,
        hasRelicBounds,
        relicMinX,
        relicMaxX,
        relicMinY,
        relicMaxY,
        bossHudActive,
      )
    ) {
      continue;
    }
    if (rowYMask !== 0) {
      let collided = false;
      let mask = rowYMask;
      while (mask !== 0) {
        const lsb = mask & -mask;
        const idx = 31 - Math.clz32(lsb);
        mask ^= lsb;
        if (Math.abs(cacheX[idx]! - cx) < cacheHalfW[idx]! + xPad) {
          collided = true;
          break;
        }
      }
      if (collided) {
        continue;
      }
    }
    const dx = cx - clampedX;
    const distSq = dx * dx + dySq;
    if (intersectsPhase3UiDetailRect(cx, topY, botY, checkW, baseCrownHalfW, isLevelUp)) {
      if (distSq < state.bestCoreHudDistSq) {
        state.bestCoreHudDistSq = distSq;
        state.bestCoreHudX = cx;
        state.bestCoreHudY = cy;
        state.hasBestCoreHud = true;
      }
      continue;
    }
    if (!intersectsPhase3CrownRect(cx, cy, baseCrownHalfW, baseHalfH, settleOffsetY, isLevelUp)) {
      if (cx >= strictSideMinX && cx <= strictSideMaxX) {
        if (distSq < state.bestStrictDistSq) {
          state.bestStrictDistSq = distSq;
          state.bestStrictX = cx;
          state.bestStrictY = cy;
          state.hasBestStrict = true;
        }
      } else if (cx >= sideMinX && cx <= sideMaxX) {
        if (distSq < state.bestSideDistSq) {
          state.bestSideDistSq = distSq;
          state.bestSideX = cx;
          state.bestSideY = cy;
          state.hasBestSide = true;
        }
      } else if (distSq < state.bestAnyDistSq) {
        state.bestAnyDistSq = distSq;
        state.bestAnyX = cx;
        state.bestAnyY = cy;
        state.hasBestAny = true;
      }
    } else if (distSq < state.bestUiClearDistSq) {
      state.bestUiClearDistSq = distSq;
      state.bestUiClearX = cx;
      state.bestUiClearY = cy;
      state.hasBestUiClear = true;
    }
  }
};

function zeroCanvasSafe(canvas: HTMLCanvasElement | null | undefined): void {
  if (!canvas || typeof canvas !== 'object') {
    return;
  }
  try {
    canvas.width = 0;
  } catch {
    // Ignore restricted/hostile canvas width setter.
  }
  try {
    canvas.height = 0;
  } catch {
    // Ignore restricted/hostile canvas height setter.
  }
}

/**
 * Pure presentation battle VFX coordinator driving hitstop, warm hit-flash,
 * damped micro-camera shake, unit kinematics, fixed-pool geometric particles,
 * callouts, Eastern binding rituals, and boss entrance staging.
 */
export class BattleVfxDirector {
  private reducedMotion: boolean;
  private reducedStimulusExplicit: boolean;
  private bossHudActive = false;
  private readonly calloutClarity: boolean;
  private readonly preserveEchoCallout: boolean;
  private readonly maxVisibleCallouts: number;
  private nextCalloutSeq = 0;
  private calloutBudgetDirty = false;
  private readonly particleCapacity: number;
  private readonly particles: ParticleSlot[];
  private activeParticleCount = 0;
  private particleCursor = 0;

  private hitstopRemainingMs = 0;
  private readonly pendingHitstops: PendingHitstop[] = [];
  // Reusable scratch buffers (zero per-frame GC).
  private readonly frameFreezeStarts: number[] = [];
  private readonly frameFreezeEnds: number[] = [];
  private readonly transformScratch: MutableUnitVfxTransform = {
    offsetX: 0,
    offsetY: 0,
    scaleX: 1,
    scaleY: 1,
    hitFlash: 0,
    alpha: 1,
  };
  private readonly calloutPosScratch: { x: number; y: number } = { x: 0, y: 0 };
  private readonly calloutDrawBatch: CalloutDrawBatch = {
    useTransformReset: false, setTransform: null, outerSaveRestored: false,
    baseA: 1, baseB: 0, baseC: 0, baseD: 1, baseE: 0, baseF: 0,
    baseAlpha: 1, baseLineCap: 'butt', baseMiterLimit: 10, drawnCount: 0,
    activeFont: null, activeFontApplied: false, activeGlobalAlpha: Number.NaN,
    ctxToken: 0,
  };
  private readonly pendingBindClearTimers: PendingBindClear[] = [];

  private readonly stageEffects: StageEffect[] = [];
  private readonly callouts: FloatingCallout[] = [];
  private readonly shakes: CameraShake[] = [];
  private readonly unitMotions: UnitMotion[] = [];
  private readonly hitFlashes: UnitHitFlash[] = [];
  private readonly pendingExternalFlashClocksMs: number[] = [];
  private readonly pendingDroppedFlashClocksMs: number[] = [];
  private readonly pendingDroppedGlobalFlashClocksMs: number[] = [];

  private hasRelicSynergyHudBounds = false;
  private relicSynergyHudMinX = 0;
  private relicSynergyHudMaxX = 0;
  private relicSynergyHudMinY = 0;
  private relicSynergyHudMaxY = 0;

  // Monotonic real-time clock & unified <3Hz flash-rate governor trackers (reset on clear()).
  private elapsedClockMs = 0;
  private lastShownGlobalFlashClockMs = Number.NEGATIVE_INFINITY;
  private globalFlashBeatAnchorMs = Number.NEGATIVE_INFINITY;
  private lastShownImpactFlashClockMs = Number.NEGATIVE_INFINITY;
  private readonly lastShownImpactFlashByTargetMs = new Map<string, number>();
  private readonly lastShownUnitHitFlashMs = new Map<string, number>();

  private static readonly MAX_STAGE_EFFECTS = 24;
  private static readonly MAX_CALLOUTS = 16;
  private static readonly MAX_SHAKES = 4;
  private static readonly MAX_PENDING_HITSTOPS = 16;
  private static readonly MAX_PENDING_BIND_CLEARS = 8;
  private static readonly MAX_HIT_FLASHES = 16;
  private static readonly MAX_PENDING_DROPPED_FLASH_CLOCKS = 16;
  private static readonly MAX_UNIT_MOTIONS = 32;

  private readonly reprojectStageNextAges = new Float64Array(BattleVfxDirector.MAX_STAGE_EFFECTS);
  private readonly reprojectHitFlashNextAges = new Float64Array(BattleVfxDirector.MAX_HIT_FLASHES);

  private readonly calloutCacheX = new Float32Array(BattleVfxDirector.MAX_CALLOUTS);
  private readonly calloutCacheHalfWPop = new Float32Array(BattleVfxDirector.MAX_CALLOUTS);
  private readonly calloutCacheHalfHPop = new Float32Array(BattleVfxDirector.MAX_CALLOUTS);
  private readonly calloutCacheHalfWBase = new Float32Array(BattleVfxDirector.MAX_CALLOUTS);
  private readonly calloutCacheHalfHBase = new Float32Array(BattleVfxDirector.MAX_CALLOUTS);
  private readonly calloutCacheSampleCount = new Uint8Array(BattleVfxDirector.MAX_CALLOUTS);
  private readonly calloutCacheMinRefY = new Float32Array(BattleVfxDirector.MAX_CALLOUTS);
  private readonly calloutCacheMaxRefY = new Float32Array(BattleVfxDirector.MAX_CALLOUTS);
  private readonly calloutCacheRefY = new Float32Array(
    BattleVfxDirector.MAX_CALLOUTS * CALLOUT_SAMPLE_OFFSETS.length,
  );
  private readonly hudSampleOffsetY = new Float32Array(CALLOUT_SAMPLE_OFFSETS.length);
  private readonly hudSampleUsePop = new Uint8Array(CALLOUT_SAMPLE_OFFSETS.length);
  private readonly calloutSweepState: CalloutSweepState = {
    cacheX: this.calloutCacheX,
    cacheHalfWPop: this.calloutCacheHalfWPop,
    cacheHalfHPop: this.calloutCacheHalfHPop,
    cacheHalfWBase: this.calloutCacheHalfWBase,
    cacheHalfHBase: this.calloutCacheHalfHBase,
    cacheSampleCount: this.calloutCacheSampleCount,
    cacheMinRefY: this.calloutCacheMinRefY,
    cacheMaxRefY: this.calloutCacheMaxRefY,
    cacheRefY: this.calloutCacheRefY,
    cachedCount: 0,
    hasRelicBounds: false,
    relicMinX: 0,
    relicMaxX: 0,
    relicMinY: 0,
    relicMaxY: 0,
    bossHudActive: false,
    minCy: 0,
    maxCy: 0,
    endOffsetY: 0,
    settleOffsetY: 0,
    baseHalfH: 0,
    baseCrownHalfW: 0,
    clampedX: 0,
    startY: 0,
    strictSideMinX: 0,
    strictSideMaxX: 0,
    sideMinX: 0,
    sideMaxX: 0,
    skipIdx: -1,
    isLevelUp: false,
    hasBestStrict: false,
    bestStrictX: 0,
    bestStrictY: 0,
    bestStrictDistSq: Number.POSITIVE_INFINITY,
    hasBestSide: false,
    bestSideX: 0,
    bestSideY: 0,
    bestSideDistSq: Number.POSITIVE_INFINITY,
    hasBestAny: false,
    bestAnyX: 0,
    bestAnyY: 0,
    bestAnyDistSq: Number.POSITIVE_INFINITY,
    hasBestUiClear: false,
    bestUiClearX: 0,
    bestUiClearY: 0,
    bestUiClearDistSq: Number.POSITIVE_INFINITY,
    hasBestCoreHud: false,
    bestCoreHudX: 0,
    bestCoreHudY: 0,
    bestCoreHudDistSq: Number.POSITIVE_INFINITY,
  };

  private recordFlashClock(map: Map<string, number>, key: string, clockMs: number): void {
    const prev = map.get(key);
    const nextClock = prev !== undefined ? Math.max(prev, clockMs) : clockMs;
    if (prev === undefined && map.size >= MAX_FLASH_TRACK_UNITS) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) {
        map.delete(oldestKey);
      }
    }
    map.set(key, nextClock);
  }

  private recordGlobalFlashClock(clockMs: number): void {
    if (this.reducedMotion) {
      return;
    }
    if (clockMs > this.lastShownGlobalFlashClockMs) {
      this.lastShownGlobalFlashClockMs = clockMs;
    }
    if (
      this.globalFlashBeatAnchorMs === Number.NEGATIVE_INFINITY ||
      clockMs - this.globalFlashBeatAnchorMs >= IMPACT_FLASH_MIN_INTERVAL_MS ||
      (clockMs < this.globalFlashBeatAnchorMs &&
        this.globalFlashBeatAnchorMs - clockMs <= UNIT_HIT_FLASH_SAME_BEAT_MS)
    ) {
      this.globalFlashBeatAnchorMs = clockMs;
    }
  }

  private recordUnitHitFlashClock(unitId: string, clockMs: number): void {
    if (this.reducedMotion) {
      return;
    }
    this.recordFlashClock(this.lastShownUnitHitFlashMs, unitId, clockMs);
    this.recordGlobalFlashClock(clockMs);
  }

  private recordImpactFlashClock(targetId: string | null, clockMs: number): void {
    if (this.reducedMotion) {
      return;
    }
    if (clockMs > this.lastShownImpactFlashClockMs) {
      this.lastShownImpactFlashClockMs = clockMs;
    }
    if (targetId !== null) {
      this.recordFlashClock(this.lastShownImpactFlashByTargetMs, targetId, clockMs);
    }
    this.recordGlobalFlashClock(clockMs);
  }

  private recordPendingDroppedFlashClock(clockMs: number): void {
    if (this.reducedMotion || !Number.isFinite(clockMs)) {
      return;
    }
    if (clockMs <= this.elapsedClockMs + TIME_EPSILON_MS) {
      this.recordImpactFlashClock(null, clockMs);
      return;
    }
    for (let i = 0; i < this.pendingDroppedFlashClocksMs.length; i++) {
      if (Math.abs(this.pendingDroppedFlashClocksMs[i]! - clockMs) <= TIME_EPSILON_MS) {
        return;
      }
    }
    if (
      this.pendingDroppedFlashClocksMs.length >= BattleVfxDirector.MAX_PENDING_DROPPED_FLASH_CLOCKS
    ) {
      this.pendingDroppedFlashClocksMs.shift();
    }
    this.pendingDroppedFlashClocksMs.push(clockMs);
  }

  private recordPendingDroppedGlobalFlashClock(clockMs: number): void {
    if (this.reducedMotion || !Number.isFinite(clockMs)) {
      return;
    }
    if (clockMs <= this.elapsedClockMs + TIME_EPSILON_MS) {
      this.recordGlobalFlashClock(clockMs);
      return;
    }
    for (let i = 0; i < this.pendingDroppedGlobalFlashClocksMs.length; i++) {
      if (Math.abs(this.pendingDroppedGlobalFlashClocksMs[i]! - clockMs) <= TIME_EPSILON_MS) {
        return;
      }
    }
    if (
      this.pendingDroppedGlobalFlashClocksMs.length >=
      BattleVfxDirector.MAX_PENDING_DROPPED_FLASH_CLOCKS
    ) {
      this.pendingDroppedGlobalFlashClocksMs.shift();
    }
    this.pendingDroppedGlobalFlashClocksMs.push(clockMs);
  }

  private isAllowedByGlobalFlashClock(effectiveClockMs: number): boolean {
    if (this.lastShownGlobalFlashClockMs === Number.NEGATIVE_INFINITY) {
      return true;
    }
    const sinceLastGlobal = effectiveClockMs - this.lastShownGlobalFlashClockMs;
    const sinceBeatAnchor = effectiveClockMs - this.globalFlashBeatAnchorMs;
    const withinSameBeat =
      sinceLastGlobal >= -TIME_EPSILON_MS &&
      sinceLastGlobal <= UNIT_HIT_FLASH_SAME_BEAT_MS &&
      sinceBeatAnchor >= -TIME_EPSILON_MS &&
      sinceBeatAnchor <= UNIT_HIT_FLASH_SAME_BEAT_MS;
    return withinSameBeat || sinceLastGlobal >= IMPACT_FLASH_MIN_INTERVAL_MS;
  }

  private isImpactFlashAllowedAt(
    x: number,
    y: number,
    targetId: string | null,
    startAge: number,
    rawStartAge?: number,
  ): boolean {
    if (this.reducedMotion) {
      return false;
    }
    for (let i = this.stageEffects.length - 1; i >= 0; i--) {
      const existing = this.stageEffects[i];
      if (
        existing === undefined ||
        existing.kind !== 'impact_flash' ||
        existing.suppressCoreFlare === true
      ) {
        continue;
      }
      const sameUnit =
        targetId !== null && existing.targetId !== null && existing.targetId === targetId;
      const dx = existing.x - x;
      const dy = existing.y - y;
      const withinRadius = dx * dx + dy * dy <= 24 * 24;
      const matchesRawCoalesceWindow =
        existing.syncDelayWithHitstop === true &&
        existing.rawDelayMs !== undefined &&
        rawStartAge !== undefined &&
        Math.abs(-existing.rawDelayMs - rawStartAge) <= 80;
      if (
        (sameUnit || withinRadius) &&
        (Math.abs(existing.ageMs - startAge) <= 80 || matchesRawCoalesceWindow)
      ) {
        if (existing.ageMs > 0) {
          return false;
        }
        const candidateAgeMs =
          existing.ageMs < 0 && startAge < 0 ? Math.max(existing.ageMs, startAge) : 0;
        if (candidateAgeMs > existing.ageMs) {
          const candidateClockMs = this.elapsedClockMs + Math.max(0, -candidateAgeMs);
          if (
            !this.canScheduleImpactFlashAt(
              candidateClockMs,
              existing.targetId ?? targetId,
              i,
              existing.ageMs,
            )
          ) {
            return false;
          }
          return true;
        }
        return Math.abs(existing.ageMs - startAge) <= UNIT_HIT_FLASH_SAME_BEAT_MS;
      }
    }
    const effectiveClockMs = this.elapsedClockMs + Math.max(0, -startAge);
    return this.canScheduleImpactFlashAt(effectiveClockMs, targetId, -1);
  }

  private canScheduleImpactFlashAt(
    effectiveClockMs: number,
    targetId: string | null,
    skipIdx: number,
    ignorePairedHitFlashAgeMs?: number,
  ): boolean {
    // At most 1 impact_flash per >=334ms beat (preserving single-flash AoE)
    if (effectiveClockMs - this.lastShownImpactFlashClockMs < IMPACT_FLASH_MIN_INTERVAL_MS) {
      return false;
    }
    if (targetId !== null) {
      const lastTargetMs = this.lastShownImpactFlashByTargetMs.get(targetId);
      if (
        lastTargetMs !== undefined &&
        effectiveClockMs - lastTargetMs < IMPACT_FLASH_MIN_INTERVAL_MS
      ) {
        return false;
      }
    }
    // Unified <3Hz (>=334ms) global flash governor across BOTH UnitHitFlash and impact_flash
    // (permits same-beat <=30ms pairing while blocking alternating 5Hz UnitHitFlash/impact_flash strobes).
    if (!this.isAllowedByGlobalFlashClock(effectiveClockMs)) {
      return false;
    }
    for (let j = 0; j < this.stageEffects.length; j++) {
      if (j === skipIdx) {
        continue;
      }
      const other = this.stageEffects[j];
      if (other === undefined) {
        continue;
      }
      if (other.kind === 'impact_flash' && other.suppressCoreFlare !== true) {
        const otherClockMs = this.elapsedClockMs - other.ageMs;
        if (Math.abs(effectiveClockMs - otherClockMs) < IMPACT_FLASH_MIN_INTERVAL_MS) {
          return false;
        }
      } else if (
        (other.kind === 'level_up' || other.kind === 'bind_success') &&
        other.ageMs < 0 &&
        other.suppressCoreFlare !== true
      ) {
        if (
          ignorePairedHitFlashAgeMs !== undefined &&
          Math.abs(other.ageMs - ignorePairedHitFlashAgeMs) <= UNIT_HIT_FLASH_SAME_BEAT_MS
        ) {
          continue;
        }
        const otherClockMs = this.elapsedClockMs - other.ageMs;
        const diffMs = Math.abs(effectiveClockMs - otherClockMs);
        if (diffMs > UNIT_HIT_FLASH_SAME_BEAT_MS && diffMs < IMPACT_FLASH_MIN_INTERVAL_MS) {
          return false;
        }
      }
    }
    for (let j = 0; j < this.hitFlashes.length; j++) {
      const other = this.hitFlashes[j];
      if (other === undefined) {
        continue;
      }
      if (
        ignorePairedHitFlashAgeMs !== undefined &&
        other.ageMs < 0 &&
        targetId !== null &&
        other.unitId === targetId &&
        Math.abs(other.ageMs - ignorePairedHitFlashAgeMs) <= UNIT_HIT_FLASH_SAME_BEAT_MS &&
        this.canScheduleUnitHitFlashAt(
          other.unitId,
          effectiveClockMs,
          j,
          skipIdx,
          ignorePairedHitFlashAgeMs,
        )
      ) {
        continue;
      }
      const otherClockMs = this.elapsedClockMs - other.ageMs;
      const diffMs = Math.abs(effectiveClockMs - otherClockMs);
      if (diffMs > UNIT_HIT_FLASH_SAME_BEAT_MS && diffMs < IMPACT_FLASH_MIN_INTERVAL_MS) {
        return false;
      }
    }
    for (let j = 0; j < this.pendingExternalFlashClocksMs.length; j++) {
      const extClock = this.pendingExternalFlashClocksMs[j]!;
      const diffMs = Math.abs(effectiveClockMs - extClock);
      if (diffMs > UNIT_HIT_FLASH_SAME_BEAT_MS && diffMs < IMPACT_FLASH_MIN_INTERVAL_MS) {
        return false;
      }
    }
    for (let j = 0; j < this.pendingDroppedFlashClocksMs.length; j++) {
      const dropClock = this.pendingDroppedFlashClocksMs[j]!;
      if (Math.abs(effectiveClockMs - dropClock) < IMPACT_FLASH_MIN_INTERVAL_MS) {
        return false;
      }
    }
    for (let j = 0; j < this.pendingDroppedGlobalFlashClocksMs.length; j++) {
      const dropClock = this.pendingDroppedGlobalFlashClocksMs[j]!;
      const diffMs = Math.abs(effectiveClockMs - dropClock);
      if (diffMs > UNIT_HIT_FLASH_SAME_BEAT_MS && diffMs < IMPACT_FLASH_MIN_INTERVAL_MS) {
        return false;
      }
    }
    return true;
  }

  private canScheduleUnitHitFlashAt(
    unitId: string,
    effectiveClockMs: number,
    skipIdx: number,
    skipStageIdx = -1,
    ignorePairedStageAgeMs?: number,
  ): boolean {
    const prevUnitFlashMs = this.lastShownUnitHitFlashMs.get(unitId);
    if (
      prevUnitFlashMs !== undefined &&
      effectiveClockMs - prevUnitFlashMs < IMPACT_FLASH_MIN_INTERVAL_MS
    ) {
      return false;
    }
    // Unified global <3Hz (>=334ms) anti-strobe governor across ALL units and impact_flash,
    // allowing simultaneous same-beat AoE & paired impact_flash within <=30ms of the beat anchor.
    if (!this.isAllowedByGlobalFlashClock(effectiveClockMs)) {
      return false;
    }
    for (let j = 0; j < this.hitFlashes.length; j++) {
      if (j === skipIdx) {
        continue;
      }
      const other = this.hitFlashes[j];
      if (other === undefined) {
        continue;
      }
      const otherClockMs = this.elapsedClockMs - other.ageMs;
      const diffMs = Math.abs(effectiveClockMs - otherClockMs);
      if (other.unitId === unitId) {
        if (diffMs < IMPACT_FLASH_MIN_INTERVAL_MS) {
          return false;
        }
      } else if (
        diffMs > UNIT_HIT_FLASH_SAME_BEAT_MS &&
        diffMs < IMPACT_FLASH_MIN_INTERVAL_MS
      ) {
        return false;
      }
    }
    for (let j = 0; j < this.stageEffects.length; j++) {
      if (j === skipStageIdx) {
        continue;
      }
      const other = this.stageEffects[j];
      if (other === undefined) {
        continue;
      }
      const isQueuedSupersedableCelebration =
        (other.kind === 'level_up' || other.kind === 'bind_success') &&
        other.ageMs < 0 &&
        other.suppressCoreFlare !== true;
      if (
        !(other.kind === 'impact_flash' && other.suppressCoreFlare !== true) &&
        !isQueuedSupersedableCelebration
      ) {
        continue;
      }
      if (
        isQueuedSupersedableCelebration &&
        ignorePairedStageAgeMs !== undefined &&
        Math.abs(other.ageMs - ignorePairedStageAgeMs) <= UNIT_HIT_FLASH_SAME_BEAT_MS
      ) {
        continue;
      }
      const otherClockMs = this.elapsedClockMs - other.ageMs;
      const diffMs = Math.abs(effectiveClockMs - otherClockMs);
      if (diffMs > UNIT_HIT_FLASH_SAME_BEAT_MS && diffMs < IMPACT_FLASH_MIN_INTERVAL_MS) {
        return false;
      }
    }
    for (let j = 0; j < this.pendingExternalFlashClocksMs.length; j++) {
      const extClock = this.pendingExternalFlashClocksMs[j]!;
      const diffMs = Math.abs(effectiveClockMs - extClock);
      if (diffMs > UNIT_HIT_FLASH_SAME_BEAT_MS && diffMs < IMPACT_FLASH_MIN_INTERVAL_MS) {
        return false;
      }
    }
    for (let j = 0; j < this.pendingDroppedFlashClocksMs.length; j++) {
      const dropClock = this.pendingDroppedFlashClocksMs[j]!;
      const diffMs = Math.abs(effectiveClockMs - dropClock);
      if (diffMs > UNIT_HIT_FLASH_SAME_BEAT_MS && diffMs < IMPACT_FLASH_MIN_INTERVAL_MS) {
        return false;
      }
    }
    for (let j = 0; j < this.pendingDroppedGlobalFlashClocksMs.length; j++) {
      const dropClock = this.pendingDroppedGlobalFlashClocksMs[j]!;
      const diffMs = Math.abs(effectiveClockMs - dropClock);
      if (diffMs > UNIT_HIT_FLASH_SAME_BEAT_MS && diffMs < IMPACT_FLASH_MIN_INTERVAL_MS) {
        return false;
      }
    }
    return true;
  }

  private resolveEffectiveStageEffectAgeMs(fx: StageEffect): number {
    return fx.ageMs < 0 && fx.syncDelayWithHitstop === true
      ? -this.projectRealDelayForUnfrozenMs(-fx.ageMs)
      : fx.ageMs;
  }

  private resolveCoalescedSuppressCoreFlare(
    existingSuppress: boolean | undefined,
    effectSuppress: boolean | undefined,
    mergedAgeMs: number,
  ): boolean {
    if (this.isReducedStimulus() || (existingSuppress === true && effectSuppress === true)) {
      return true;
    }
    return this.wouldExceedFlashRateAt(Math.max(0, -mergedAgeMs));
  }

  private pushStageEffect(effect: StageEffect): void {
    if (
      effect.syncDelayWithHitstop === undefined &&
      effect.freezeDuringHitstop &&
      effect.ageMs < 0 &&
      -effect.ageMs < INTRA_BEAT_HITSTOP_SYNC_MAX_DELAY_MS
    ) {
      effect.syncDelayWithHitstop = true;
    }
    const incomingEffAgeMs = this.resolveEffectiveStageEffectAgeMs(effect);
    // 1. Coalesce noisy per-beat elemental sigils, flashes, projectiles, strikes & residues in place before cap checks
    if (effect.kind === 'cast_sigil' && effect.element) {
      for (let i = this.stageEffects.length - 1; i >= 0; i--) {
        const existing = this.stageEffects[i];
        if (
          existing !== undefined &&
          existing.kind === 'cast_sigil' &&
          existing.element === effect.element &&
          Math.abs(existing.x - effect.x) <= 2 &&
          Math.abs(existing.y - effect.y) <= 2 &&
          Math.abs(existing.ageMs - effect.ageMs) <= 30
        ) {
          const sameRealBeat =
            Math.abs(this.resolveEffectiveStageEffectAgeMs(existing) - incomingEffAgeMs) <=
            UNIT_HIT_FLASH_SAME_BEAT_MS;
          if (
            !sameRealBeat &&
            existing.suppressCoreFlare !== true &&
            effect.suppressCoreFlare === true &&
            (existing.ageMs < effect.ageMs ||
              effect.durationMs > existing.durationMs ||
              (effect.isCrit === true && existing.isCrit !== true))
          ) {
            continue;
          }
          if (
            getSkillTierRank(effect.skillTier, effect.isDetonate === true) >
              getSkillTierRank(existing.skillTier, existing.isDetonate === true) ||
            effect.durationMs > existing.durationMs
          ) {
            existing.skillTier = effect.skillTier;
          }
          existing.scale = Math.max(existing.scale, effect.scale);
          existing.durationMs = Math.max(existing.durationMs, effect.durationMs);
          existing.isHeavy = existing.isHeavy || effect.isHeavy;
          existing.isDetonate = existing.isDetonate === true || effect.isDetonate === true;
          const mergedAgeMs = mergeCoalescedAgeMs(existing.ageMs, effect.ageMs);
          existing.suppressCoreFlare =
            !sameRealBeat &&
            existing.suppressCoreFlare === true &&
            effect.suppressCoreFlare !== true
              ? true
              : this.resolveCoalescedSuppressCoreFlare(
                  existing.suppressCoreFlare,
                  effect.suppressCoreFlare,
                  mergedAgeMs,
                );
          existing.ageMs = mergedAgeMs;
          return;
        }
      }
    } else if (effect.kind === 'impact_flash') {
      if (this.reducedMotion) {
        return;
      }
      // 1a. Coalesce same-beat (<=30ms) flashes, earlier pull-forwards (<=80ms), and non-shield-break
      //     non-multi-hit rapid-hit upgrades (<=80ms); NEVER let a delayed (>30ms) shield_break or
      //     follow-up cross-beat event hijack an earlier beat's impact_flash before its own beat lands.
      for (let i = this.stageEffects.length - 1; i >= 0; i--) {
        const existing = this.stageEffects[i];
        if (
          existing === undefined ||
          existing.kind !== 'impact_flash' ||
          existing.suppressCoreFlare === true
        ) {
          continue;
        }
        const sameUnit =
          effect.targetId !== null &&
          existing.targetId !== null &&
          existing.targetId === effect.targetId;
        const dx = existing.x - effect.x;
        const dy = existing.y - effect.y;
        const withinRadius = dx * dx + dy * dy <= 24 * 24;
        const ageDiffMs = Math.abs(existing.ageMs - effect.ageMs);
        const rawUpgradeDiffMs =
          existing.ageMs === 0 && effect.rawDelayMs !== undefined ? effect.rawDelayMs : ageDiffMs;
        const rawPullDiffMs =
          existing.syncDelayWithHitstop === true &&
          existing.rawDelayMs !== undefined &&
          effect.rawDelayMs !== undefined
            ? Math.abs(existing.rawDelayMs - effect.rawDelayMs)
            : ageDiffMs;
        const isSameBeat = ageDiffMs <= UNIT_HIT_FLASH_SAME_BEAT_MS;
        const isEarlierPullForward =
          existing.ageMs < 0 &&
          effect.ageMs > existing.ageMs &&
          Math.min(ageDiffMs, rawPullDiffMs) <= 80;
        const isDelayedCrossBeatHijack =
          !isSameBeat &&
          effect.ageMs < existing.ageMs &&
          (effect.isShieldBreak === true || existing.multiHitIndex !== undefined);
        if (
          (sameUnit || withinRadius) &&
          (isSameBeat ||
            isEarlierPullForward ||
            (Math.min(ageDiffMs, rawUpgradeDiffMs) <= 80 && !isDelayedCrossBeatHijack))
        ) {
          // If already visible & decaying (ageMs > 0), NEVER rewind ageMs or extend duration (prevents ~14Hz self-strobing).
          if (existing.ageMs > 0) {
            return;
          }
          const prevAgeMs = existing.ageMs;
          const candidateAgeMs =
            existing.ageMs < 0 && effect.ageMs < 0
              ? Math.max(existing.ageMs, effect.ageMs)
              : 0;
          const trackedId = existing.targetId ?? effect.targetId;
          if (candidateAgeMs > prevAgeMs) {
            const candidateClockMs = this.elapsedClockMs + Math.max(0, -candidateAgeMs);
            if (
              !this.canScheduleImpactFlashAt(
                candidateClockMs,
                trackedId,
                i,
                prevAgeMs,
              )
            ) {
              return;
            }
          }
          const incomingStronger =
            effect.scale > existing.scale ||
            (effect.scale === existing.scale && effect.durationMs > existing.durationMs);
          if (incomingStronger) {
            existing.color = effect.color;
            existing.secondaryColor = effect.secondaryColor;
            existing.element = effect.element;
            existing.angle = effect.angle;
            existing.seedPhase = effect.seedPhase;
            if (effect.isBackRow !== undefined) {
              existing.isBackRow = effect.isBackRow;
            }
          }
          existing.scale = Math.max(existing.scale, effect.scale);
          existing.durationMs = Math.max(existing.durationMs, effect.durationMs);
          existing.isHeavy = existing.isHeavy || effect.isHeavy;
          existing.isShieldBreak =
            existing.isShieldBreak === true || effect.isShieldBreak === true;
          if (existing.targetId === null && trackedId !== null) {
            existing.targetId = trackedId;
          }
          if (candidateAgeMs > prevAgeMs) {
            const prevRawAgeMs =
              existing.rawDelayMs !== undefined ? -existing.rawDelayMs : prevAgeMs;
            const prevRawDelayMs =
              existing.rawDelayMs !== undefined ? existing.rawDelayMs : Math.max(0, -prevAgeMs);
            const prevSync = existing.syncDelayWithHitstop === true;
            const prevRealAgeMs = prevSync
              ? this.projectSyncedRawDelayAgeMs(prevRawDelayMs)
              : prevRawAgeMs;
            let sOldestRaw = existing.oldestSyncedRawDelayMs;
            let sNewestRaw = existing.newestSyncedRawDelayMs ?? sOldestRaw;
            if (prevSync) {
              sOldestRaw =
                sOldestRaw === undefined ? prevRawDelayMs : Math.max(sOldestRaw, prevRawDelayMs);
              sNewestRaw =
                sNewestRaw === undefined ? prevRawDelayMs : Math.min(sNewestRaw, prevRawDelayMs);
            }
            let uOldestAge = existing.oldestUnsyncedAgeMs;
            let uNewestAge = existing.newestUnsyncedAgeMs ?? uOldestAge;
            if (!prevSync) {
              uOldestAge = uOldestAge === undefined ? prevAgeMs : Math.min(uOldestAge, prevAgeMs);
              uNewestAge = uNewestAge === undefined ? prevAgeMs : Math.max(uNewestAge, prevAgeMs);
            }
            const hasSynced = sOldestRaw !== undefined && sNewestRaw !== undefined;
            const hasUnsynced = uOldestAge !== undefined && uNewestAge !== undefined;
            const sOldestRawVal = sOldestRaw ?? 0;
            const sNewestRawVal = sNewestRaw ?? 0;
            const uOldestAgeVal = uOldestAge ?? 0;
            const uNewestAgeVal = uNewestAge ?? 0;
            const sOldestAge = hasSynced ? this.projectSyncedRawDelayAgeMs(sOldestRawVal) : 0;
            const sNewestAge = hasSynced ? this.projectSyncedRawDelayAgeMs(sNewestRawVal) : 0;
            let minRawAgeMs = prevRawAgeMs;
            let maxRawAgeMs = prevRawAgeMs;
            let minRealAgeMs = Math.min(prevAgeMs, prevRealAgeMs);
            let maxRealAgeMs = Math.max(prevAgeMs, prevRealAgeMs);
            if (hasSynced) {
              if (-sOldestRawVal < minRawAgeMs) minRawAgeMs = -sOldestRawVal;
              if (-sNewestRawVal > maxRawAgeMs) maxRawAgeMs = -sNewestRawVal;
              if (sOldestAge < minRealAgeMs) minRealAgeMs = sOldestAge;
              if (sNewestAge > maxRealAgeMs) maxRealAgeMs = sNewestAge;
            }
            if (hasUnsynced) {
              if (uOldestAgeVal < minRawAgeMs) minRawAgeMs = uOldestAgeVal;
              if (uNewestAgeVal > maxRawAgeMs) maxRawAgeMs = uNewestAgeVal;
              if (uOldestAgeVal < minRealAgeMs) minRealAgeMs = uOldestAgeVal;
              if (uNewestAgeVal > maxRealAgeMs) maxRealAgeMs = uNewestAgeVal;
            }
            existing.ageMs = candidateAgeMs;
            existing.rawDelayMs = effect.rawDelayMs;
            existing.syncDelayWithHitstop = effect.syncDelayWithHitstop;
            // If pulling a delayed impact_flash forward by >30ms (single-step or cumulative across
            // multiple <=30ms steps, in synced or unsynced wall-clock time), suppress core flares
            // on any already-queued choreography/frost/level_up/bind_success effects & delayed particles
            // left >30ms behind the new beat, and keep any unshown paired UnitHitFlash synchronized on the pulled-forward beat.
            const prevStepExceeded =
              existing.ageMs - prevAgeMs > UNIT_HIT_FLASH_SAME_BEAT_MS ||
              existing.ageMs - prevRealAgeMs > UNIT_HIT_FLASH_SAME_BEAT_MS;
            const syncedExceeded =
              hasSynced &&
              (Math.abs(existing.ageMs - sOldestAge) > UNIT_HIT_FLASH_SAME_BEAT_MS ||
                Math.abs(existing.ageMs - sNewestAge) > UNIT_HIT_FLASH_SAME_BEAT_MS);
            const unsyncedExceeded =
              hasUnsynced &&
              (Math.abs(existing.ageMs - uOldestAgeVal) > UNIT_HIT_FLASH_SAME_BEAT_MS ||
                Math.abs(existing.ageMs - uNewestAgeVal) > UNIT_HIT_FLASH_SAME_BEAT_MS);
            if (prevStepExceeded || syncedExceeded || unsyncedExceeded) {
              const syncedSurvives =
                hasSynced &&
                sNewestAge >= existing.ageMs - UNIT_HIT_FLASH_SAME_BEAT_MS &&
                sOldestAge <= existing.ageMs + UNIT_HIT_FLASH_SAME_BEAT_MS;
              const unsyncedSurvives =
                hasUnsynced &&
                uNewestAgeVal >= existing.ageMs - UNIT_HIT_FLASH_SAME_BEAT_MS &&
                uOldestAgeVal <= existing.ageMs + UNIT_HIT_FLASH_SAME_BEAT_MS;
              const allPrevSuperseded = !syncedSurvives && !unsyncedSurvives;
              const mergedSources = existing.mergedSources;
              const exHasSrcId = existing.sourceId !== undefined && existing.sourceId !== null;
              const exHasAnySrcId = exHasSrcId || hasAnyNonNullMergedSourceId(mergedSources);
              let suppressedLevelUpAtPrevBeat = false;
              let hasSuppressedBindAtPrevBeat = false;
              for (let j = 0; j < this.stageEffects.length; j++) {
                const s = this.stageEffects[j];
                if (
                  s === undefined ||
                  (s.kind !== 'strike_arc' &&
                    s.kind !== 'frost_ring' &&
                    s.kind !== 'boss_interrupt_ring' &&
                    s.kind !== 'cast_sigil' &&
                    s.kind !== 'element_projectile' &&
                    s.kind !== 'aoe_sweep' &&
                    s.kind !== 'element_residue' &&
                    s.kind !== 'level_up' &&
                    s.kind !== 'bind_success')
                ) {
                  continue;
                }
                const sSameUnit =
                  trackedId !== null && s.targetId !== null && s.targetId === trackedId;
                let sNear: boolean;
                if (s.kind === 'level_up' || s.kind === 'bind_success') {
                  sNear = true;
                } else if (s.kind === 'aoe_sweep') {
                  const sSourceId = s.sourceId ?? null;
                  const sHasSrcId = sSourceId !== null;
                  const sameSourceId =
                    sHasSrcId &&
                    ((exHasSrcId && sSourceId === existing.sourceId) ||
                      matchesMergedSourceId(sSourceId, mergedSources));
                  const sourceIdConflict = sHasSrcId && exHasAnySrcId && !sameSourceId;
                  const nearSourcePos =
                    mergedSources !== undefined
                      ? matchesMergedSourceExactPos(s.sourceX, s.sourceY, mergedSources, sSourceId)
                      : !sourceIdConflict &&
                        Math.abs(s.sourceX - existing.sourceX) < 2 &&
                        Math.abs(s.sourceY - existing.sourceY) < 2;
                  const nearTargetPos =
                    !sourceIdConflict &&
                    ((Math.abs(s.x - existing.x) <= 36 && Math.abs(s.y - existing.y) <= 36) ||
                      (s.spanX !== undefined &&
                        s.spanY !== undefined &&
                        Math.abs(s.spanX - existing.x) <= 36 &&
                        Math.abs(s.spanY - existing.y) <= 36));
                  sNear = sameSourceId || nearSourcePos || nearTargetPos;
                } else if (s.kind === 'cast_sigil') {
                  const sSourceId = s.sourceId ?? null;
                  const sHasSrcId = sSourceId !== null;
                  const sameSourceId =
                    sHasSrcId &&
                    ((exHasSrcId && sSourceId === existing.sourceId) ||
                      matchesMergedSourceId(sSourceId, mergedSources));
                  const sourceIdConflict = sHasSrcId && exHasAnySrcId && !sameSourceId;
                  const sdx = s.sourceX - existing.sourceX;
                  const sdy = s.sourceY - existing.sourceY;
                  const nearSourcePos =
                    mergedSources !== undefined
                      ? matchesMergedSourceRadius(
                          s.sourceX,
                          s.sourceY,
                          mergedSources,
                          24,
                          true,
                          sSourceId,
                        )
                      : !sourceIdConflict && sdx * sdx + sdy * sdy <= 24 * 24;
                  sNear = sameSourceId || nearSourcePos;
                } else {
                  const sdx = s.x - existing.x;
                  const sdy = s.y - existing.y;
                  sNear = sdx * sdx + sdy * sdy <= 24 * 24;
                }
                const sRealAgeMs = this.resolveEffectiveStageEffectAgeMs(s);
                const matchesSupersededBeat =
                  (s.ageMs >= minRawAgeMs - UNIT_HIT_FLASH_SAME_BEAT_MS &&
                    s.ageMs <= maxRawAgeMs + UNIT_HIT_FLASH_SAME_BEAT_MS) ||
                  (s.ageMs >= minRealAgeMs - UNIT_HIT_FLASH_SAME_BEAT_MS &&
                    s.ageMs <= maxRealAgeMs + UNIT_HIT_FLASH_SAME_BEAT_MS) ||
                  (sRealAgeMs >= minRealAgeMs - UNIT_HIT_FLASH_SAME_BEAT_MS &&
                    sRealAgeMs <= maxRealAgeMs + UNIT_HIT_FLASH_SAME_BEAT_MS);
                if (
                  (sSameUnit || sNear) &&
                  matchesSupersededBeat &&
                  Math.abs(sRealAgeMs - existing.ageMs) > UNIT_HIT_FLASH_SAME_BEAT_MS
                ) {
                  s.suppressCoreFlare = true;
                  if (s.kind === 'level_up') {
                    suppressedLevelUpAtPrevBeat = true;
                  } else if (s.kind === 'bind_success') {
                    hasSuppressedBindAtPrevBeat = true;
                  }
                }
              }
              if (trackedId !== null) {
                const candidateClockMs = this.elapsedClockMs + Math.max(0, -existing.ageMs);
                for (let j = 0; j < this.hitFlashes.length; j++) {
                  const h = this.hitFlashes[j];
                  if (h === undefined || h.ageMs >= 0 || h.unitId !== trackedId) {
                    continue;
                  }
                  const hRealAgeMs =
                    h.syncDelayWithHitstop === true
                      ? this.projectSyncedRawDelayAgeMs(h.rawDelayMs ?? Math.max(0, -h.ageMs))
                      : h.ageMs;
                  const hMatchesPrevBeat =
                    (h.ageMs >= minRawAgeMs - UNIT_HIT_FLASH_SAME_BEAT_MS &&
                      h.ageMs <= maxRawAgeMs + UNIT_HIT_FLASH_SAME_BEAT_MS) ||
                    (h.ageMs >= minRealAgeMs - UNIT_HIT_FLASH_SAME_BEAT_MS &&
                      h.ageMs <= maxRealAgeMs + UNIT_HIT_FLASH_SAME_BEAT_MS) ||
                    (hRealAgeMs >= minRealAgeMs - UNIT_HIT_FLASH_SAME_BEAT_MS &&
                      hRealAgeMs <= maxRealAgeMs + UNIT_HIT_FLASH_SAME_BEAT_MS);
                  if (
                    hMatchesPrevBeat &&
                    this.canScheduleUnitHitFlashAt(h.unitId, candidateClockMs, j, i)
                  ) {
                    const hitFlashMoved = h.ageMs < existing.ageMs;
                    if (allPrevSuperseded || hitFlashMoved) {
                      h.ageMs = existing.ageMs;
                      h.rawDelayMs = existing.rawDelayMs;
                      h.syncDelayWithHitstop = existing.syncDelayWithHitstop;
                      h.x = effect.x;
                      h.y = effect.y;
                      if (allPrevSuperseded) {
                        h.sourceId = effect.sourceId;
                        h.hasConflictingSources = false;
                        h.mergedSources = undefined;
                        h.sourceX = effect.sourceX;
                        h.sourceY = effect.sourceY;
                      } else {
                        recordMergedFlashSource(
                          h,
                          effect.sourceId ?? null,
                          effect.sourceX,
                          effect.sourceY,
                        );
                      }
                      if (h.ageMs >= 0) {
                        this.recordUnitHitFlashClock(h.unitId, this.elapsedClockMs);
                      }
                    }
                  }
                }
              }
              if (allPrevSuperseded) {
                existing.sourceId = effect.sourceId;
                existing.hasConflictingSources = false;
                existing.mergedSources = undefined;
                existing.sourceX = effect.sourceX;
                existing.sourceY = effect.sourceY;
                existing.oldestSyncedRawDelayMs = undefined;
                existing.newestSyncedRawDelayMs = undefined;
                existing.oldestUnsyncedAgeMs = undefined;
                existing.newestUnsyncedAgeMs = undefined;
              } else {
                recordMergedFlashSource(
                  existing,
                  effect.sourceId ?? null,
                  effect.sourceX,
                  effect.sourceY,
                );
                if (syncedSurvives && sOldestRaw !== undefined && sNewestRaw !== undefined) {
                  const minReal = Math.max(0, -existing.ageMs - UNIT_HIT_FLASH_SAME_BEAT_MS);
                  const maxReal = Math.max(0, -existing.ageMs + UNIT_HIT_FLASH_SAME_BEAT_MS);
                  const nextOldest =
                    sOldestAge < existing.ageMs - UNIT_HIT_FLASH_SAME_BEAT_MS
                      ? this.findMaxSyncedRawWithinRealDelay(sNewestRaw, sOldestRaw, maxReal)
                      : sOldestRaw;
                  const nextNewest =
                    sNewestAge > existing.ageMs + UNIT_HIT_FLASH_SAME_BEAT_MS
                      ? this.findMinSyncedRawWithinRealDelay(sNewestRaw, nextOldest, minReal)
                      : sNewestRaw;
                  if (nextNewest <= nextOldest + TIME_EPSILON_MS) {
                    existing.oldestSyncedRawDelayMs = nextOldest;
                    existing.newestSyncedRawDelayMs = nextNewest;
                  } else {
                    existing.oldestSyncedRawDelayMs = undefined;
                    existing.newestSyncedRawDelayMs = undefined;
                  }
                } else {
                  existing.oldestSyncedRawDelayMs = undefined;
                  existing.newestSyncedRawDelayMs = undefined;
                }
                if (unsyncedSurvives && uOldestAge !== undefined && uNewestAge !== undefined) {
                  existing.oldestUnsyncedAgeMs = Math.max(
                    uOldestAge,
                    existing.ageMs - UNIT_HIT_FLASH_SAME_BEAT_MS,
                  );
                  existing.newestUnsyncedAgeMs = Math.min(
                    uNewestAge,
                    existing.ageMs + UNIT_HIT_FLASH_SAME_BEAT_MS,
                  );
                } else {
                  existing.oldestUnsyncedAgeMs = undefined;
                  existing.newestUnsyncedAgeMs = undefined;
                }
              }
              if (this.activeParticleCount > 0) {
                for (let j = 0; j < this.particleCapacity; j++) {
                  const p = this.particles[j];
                  if (p === undefined || !p.active || p.ageMs >= 0) {
                    continue;
                  }
                  const pRealAgeMs = p.syncDelayWithHitstop
                    ? -this.projectRealDelayForUnfrozenMs(-p.ageMs)
                    : p.ageMs;
                  const pMatchesSupersededBeat =
                    (p.ageMs >= minRawAgeMs - UNIT_HIT_FLASH_SAME_BEAT_MS &&
                      p.ageMs <= maxRawAgeMs + UNIT_HIT_FLASH_SAME_BEAT_MS) ||
                    (p.ageMs >= minRealAgeMs - UNIT_HIT_FLASH_SAME_BEAT_MS &&
                      p.ageMs <= maxRealAgeMs + UNIT_HIT_FLASH_SAME_BEAT_MS) ||
                    (pRealAgeMs >= minRealAgeMs - UNIT_HIT_FLASH_SAME_BEAT_MS &&
                      pRealAgeMs <= maxRealAgeMs + UNIT_HIT_FLASH_SAME_BEAT_MS);
                  if (
                    pMatchesSupersededBeat &&
                    Math.abs(pRealAgeMs - existing.ageMs) > UNIT_HIT_FLASH_SAME_BEAT_MS
                  ) {
                    const pdx = p.x - existing.x;
                    const pdy = p.y - existing.y;
                    let shouldSuppressParticle =
                      pdx * pdx + pdy * pdy <= 72 * 72 ||
                      (suppressedLevelUpAtPrevBeat && p.isLevelUpMote);
                    if (!shouldSuppressParticle && hasSuppressedBindAtPrevBeat) {
                      for (let k = 0; k < this.stageEffects.length; k++) {
                        const bs = this.stageEffects[k];
                        if (
                          bs !== undefined &&
                          bs.kind === 'bind_success' &&
                          bs.suppressCoreFlare === true &&
                          ((bs.ageMs >= minRawAgeMs - UNIT_HIT_FLASH_SAME_BEAT_MS &&
                            bs.ageMs <= maxRawAgeMs + UNIT_HIT_FLASH_SAME_BEAT_MS) ||
                            (bs.ageMs >= minRealAgeMs - UNIT_HIT_FLASH_SAME_BEAT_MS &&
                              bs.ageMs <= maxRealAgeMs + UNIT_HIT_FLASH_SAME_BEAT_MS))
                        ) {
                          const bdx = p.x - bs.x;
                          const bdy = p.y - bs.y;
                          if (bdx * bdx + bdy * bdy <= 72 * 72) {
                            shouldSuppressParticle = true;
                            break;
                          }
                        }
                      }
                    }
                    if (shouldSuppressParticle) {
                      p.suppressCoreFlare = true;
                      if (p.color === WARM_IVORY_GLOW) {
                        p.color =
                          p.accentColor !== PALETTE.inkDeep && p.accentColor !== WARM_IVORY_GLOW
                            ? p.accentColor
                            : PALETTE.amberPrimary;
                      }
                      if (p.accentColor === WARM_IVORY_GLOW) {
                        p.accentColor = PALETTE.amberPrimary;
                      }
                      if (p.alpha > 0.65) {
                        p.alpha = 0.65;
                      }
                    }
                  }
                }
              }
            } else {
              // Even on a <=30ms pull-forward, suppress any trailing choreography, level_up/bind_success,
              // and paired #FFF6DF particles left strictly >30ms behind the new beat (AUD-F1 / RedTeam 24b4ea97 P1 #1).
              const existingEffAgeMs =
                existing.syncDelayWithHitstop === true && existing.rawDelayMs !== undefined
                  ? this.projectSyncedRawDelayAgeMs(existing.rawDelayMs)
                  : existing.ageMs;
              const mergedSources = existing.mergedSources;
              const exHasSrcId = existing.sourceId !== undefined && existing.sourceId !== null;
              const exHasAnySrcId = exHasSrcId || hasAnyNonNullMergedSourceId(mergedSources);
              let suppressedLevelUpAtPrevBeat = false;
              let hasSuppressedBindAtPrevBeat = false;
              for (let j = 0; j < this.stageEffects.length; j++) {
                const s = this.stageEffects[j];
                if (
                  s === undefined ||
                  (s.kind !== 'strike_arc' &&
                    s.kind !== 'frost_ring' &&
                    s.kind !== 'boss_interrupt_ring' &&
                    s.kind !== 'cast_sigil' &&
                    s.kind !== 'element_projectile' &&
                    s.kind !== 'aoe_sweep' &&
                    s.kind !== 'element_residue' &&
                    s.kind !== 'level_up' &&
                    s.kind !== 'bind_success')
                ) {
                  continue;
                }
                const isGlobalCelebration = s.kind === 'level_up' || s.kind === 'bind_success';
                const sSameUnit =
                  trackedId !== null && s.targetId !== null && s.targetId === trackedId;
                let sNear: boolean;
                if (isGlobalCelebration) {
                  sNear = true;
                } else if (s.kind === 'aoe_sweep') {
                  const sSourceId = s.sourceId ?? null;
                  const sHasSrcId = sSourceId !== null;
                  const sameSourceId =
                    sHasSrcId &&
                    ((exHasSrcId && sSourceId === existing.sourceId) ||
                      matchesMergedSourceId(sSourceId, mergedSources));
                  const sourceIdConflict = sHasSrcId && exHasAnySrcId && !sameSourceId;
                  const nearSourcePos =
                    mergedSources !== undefined
                      ? matchesMergedSourceExactPos(s.sourceX, s.sourceY, mergedSources, sSourceId)
                      : !sourceIdConflict &&
                        Math.abs(s.sourceX - existing.sourceX) < 2 &&
                        Math.abs(s.sourceY - existing.sourceY) < 2;
                  const nearTargetPos =
                    !sourceIdConflict &&
                    ((Math.abs(s.x - existing.x) <= 36 && Math.abs(s.y - existing.y) <= 36) ||
                      (s.spanX !== undefined &&
                        s.spanY !== undefined &&
                        Math.abs(s.spanX - existing.x) <= 36 &&
                        Math.abs(s.spanY - existing.y) <= 36));
                  sNear = sameSourceId || nearSourcePos || nearTargetPos;
                } else if (s.kind === 'cast_sigil') {
                  const sSourceId = s.sourceId ?? null;
                  const sHasSrcId = sSourceId !== null;
                  const sameSourceId =
                    sHasSrcId &&
                    ((exHasSrcId && sSourceId === existing.sourceId) ||
                      matchesMergedSourceId(sSourceId, mergedSources));
                  const sourceIdConflict = sHasSrcId && exHasAnySrcId && !sameSourceId;
                  const sdx = s.sourceX - existing.sourceX;
                  const sdy = s.sourceY - existing.sourceY;
                  const nearSourcePos =
                    mergedSources !== undefined
                      ? matchesMergedSourceRadius(
                          s.sourceX,
                          s.sourceY,
                          mergedSources,
                          24,
                          true,
                          sSourceId,
                        )
                      : !sourceIdConflict && sdx * sdx + sdy * sdy <= 24 * 24;
                  sNear = sameSourceId || nearSourcePos;
                } else {
                  const sdx = s.x - existing.x;
                  const sdy = s.y - existing.y;
                  sNear = sdx * sdx + sdy * sdy <= 24 * 24;
                }
                const sRealAgeMs = this.resolveEffectiveStageEffectAgeMs(s);
                const matchesPrevBeat =
                  (s.ageMs >= minRawAgeMs - UNIT_HIT_FLASH_SAME_BEAT_MS &&
                    s.ageMs <= maxRawAgeMs + UNIT_HIT_FLASH_SAME_BEAT_MS) ||
                  (s.ageMs >= minRealAgeMs - UNIT_HIT_FLASH_SAME_BEAT_MS &&
                    s.ageMs <= maxRealAgeMs + UNIT_HIT_FLASH_SAME_BEAT_MS) ||
                  (sRealAgeMs >= minRealAgeMs - UNIT_HIT_FLASH_SAME_BEAT_MS &&
                    sRealAgeMs <= maxRealAgeMs + UNIT_HIT_FLASH_SAME_BEAT_MS);
                const sLeftBehind = isGlobalCelebration
                  ? Math.abs(sRealAgeMs - existingEffAgeMs) > UNIT_HIT_FLASH_SAME_BEAT_MS
                  : sRealAgeMs < existingEffAgeMs - UNIT_HIT_FLASH_SAME_BEAT_MS;
                if ((sSameUnit || sNear) && matchesPrevBeat && sLeftBehind) {
                  s.suppressCoreFlare = true;
                  if (s.kind === 'level_up') {
                    suppressedLevelUpAtPrevBeat = true;
                  } else if (s.kind === 'bind_success') {
                    hasSuppressedBindAtPrevBeat = true;
                  }
                }
              }
              if (this.activeParticleCount > 0) {
                for (let j = 0; j < this.particleCapacity; j++) {
                  const p = this.particles[j];
                  if (p === undefined || !p.active || p.ageMs >= 0) {
                    continue;
                  }
                  const pRealAgeMs = p.syncDelayWithHitstop
                    ? -this.projectRealDelayForUnfrozenMs(-p.ageMs)
                    : p.ageMs;
                  const pMatchesPrevBeat =
                    (p.ageMs >= minRawAgeMs - UNIT_HIT_FLASH_SAME_BEAT_MS &&
                      p.ageMs <= maxRawAgeMs + UNIT_HIT_FLASH_SAME_BEAT_MS) ||
                    (p.ageMs >= minRealAgeMs - UNIT_HIT_FLASH_SAME_BEAT_MS &&
                      p.ageMs <= maxRealAgeMs + UNIT_HIT_FLASH_SAME_BEAT_MS) ||
                    (pRealAgeMs >= minRealAgeMs - UNIT_HIT_FLASH_SAME_BEAT_MS &&
                      pRealAgeMs <= maxRealAgeMs + UNIT_HIT_FLASH_SAME_BEAT_MS);
                  const pLeftBehind =
                    pRealAgeMs < existingEffAgeMs - UNIT_HIT_FLASH_SAME_BEAT_MS;
                  const pMoteSplit =
                    Math.abs(pRealAgeMs - existingEffAgeMs) > UNIT_HIT_FLASH_SAME_BEAT_MS;
                  if (pMatchesPrevBeat && (pLeftBehind || pMoteSplit)) {
                    const pdx = p.x - existing.x;
                    const pdy = p.y - existing.y;
                    let shouldSuppressParticle =
                      (pLeftBehind && pdx * pdx + pdy * pdy <= 72 * 72) ||
                      (pMoteSplit && suppressedLevelUpAtPrevBeat && p.isLevelUpMote);
                    if (!shouldSuppressParticle && pMoteSplit && hasSuppressedBindAtPrevBeat) {
                      for (let k = 0; k < this.stageEffects.length; k++) {
                        const bs = this.stageEffects[k];
                        if (
                          bs !== undefined &&
                          bs.kind === 'bind_success' &&
                          bs.suppressCoreFlare === true &&
                          ((bs.ageMs >= minRawAgeMs - UNIT_HIT_FLASH_SAME_BEAT_MS &&
                            bs.ageMs <= maxRawAgeMs + UNIT_HIT_FLASH_SAME_BEAT_MS) ||
                            (bs.ageMs >= minRealAgeMs - UNIT_HIT_FLASH_SAME_BEAT_MS &&
                              bs.ageMs <= maxRealAgeMs + UNIT_HIT_FLASH_SAME_BEAT_MS))
                        ) {
                          const bdx = p.x - bs.x;
                          const bdy = p.y - bs.y;
                          if (bdx * bdx + bdy * bdy <= 72 * 72) {
                            shouldSuppressParticle = true;
                            break;
                          }
                        }
                      }
                    }
                    if (shouldSuppressParticle) {
                      p.suppressCoreFlare = true;
                      if (p.color === WARM_IVORY_GLOW) {
                        p.color =
                          p.accentColor !== PALETTE.inkDeep && p.accentColor !== WARM_IVORY_GLOW
                            ? p.accentColor
                            : PALETTE.amberPrimary;
                      }
                      if (p.accentColor === WARM_IVORY_GLOW) {
                        p.accentColor = PALETTE.amberPrimary;
                      }
                      if (p.alpha > 0.65) {
                        p.alpha = 0.65;
                      }
                    }
                  }
                }
              }
              if (trackedId !== null) {
                const candidateClockMs = this.elapsedClockMs + Math.max(0, -existing.ageMs);
                for (let j = 0; j < this.hitFlashes.length; j++) {
                  const h = this.hitFlashes[j];
                  if (h === undefined || h.ageMs >= 0 || h.unitId !== trackedId) {
                    continue;
                  }
                  const hRealAgeMs =
                    h.syncDelayWithHitstop === true
                      ? this.projectSyncedRawDelayAgeMs(h.rawDelayMs ?? Math.max(0, -h.ageMs))
                      : h.ageMs;
                  const hMatchesPrevBeat =
                    (h.ageMs >= minRawAgeMs - UNIT_HIT_FLASH_SAME_BEAT_MS &&
                      h.ageMs <= maxRawAgeMs + UNIT_HIT_FLASH_SAME_BEAT_MS) ||
                    (h.ageMs >= minRealAgeMs - UNIT_HIT_FLASH_SAME_BEAT_MS &&
                      h.ageMs <= maxRealAgeMs + UNIT_HIT_FLASH_SAME_BEAT_MS) ||
                    (hRealAgeMs >= minRealAgeMs - UNIT_HIT_FLASH_SAME_BEAT_MS &&
                      hRealAgeMs <= maxRealAgeMs + UNIT_HIT_FLASH_SAME_BEAT_MS);
                  const hLeftBehind =
                    h.ageMs < existing.ageMs - UNIT_HIT_FLASH_SAME_BEAT_MS ||
                    hRealAgeMs < existingEffAgeMs - UNIT_HIT_FLASH_SAME_BEAT_MS;
                  if (
                    hMatchesPrevBeat &&
                    hLeftBehind &&
                    this.canScheduleUnitHitFlashAt(h.unitId, candidateClockMs, j, i)
                  ) {
                    h.ageMs = existing.ageMs;
                    h.rawDelayMs = existing.rawDelayMs;
                    h.syncDelayWithHitstop = existing.syncDelayWithHitstop;
                    h.x = effect.x;
                    h.y = effect.y;
                    recordMergedFlashSource(
                      h,
                      effect.sourceId ?? null,
                      effect.sourceX,
                      effect.sourceY,
                    );
                    if (h.ageMs >= 0) {
                      this.recordUnitHitFlashClock(h.unitId, this.elapsedClockMs);
                    }
                  }
                }
              }
              if (hasSynced) {
                existing.oldestSyncedRawDelayMs = sOldestRaw;
                existing.newestSyncedRawDelayMs = sNewestRaw;
              }
              if (hasUnsynced) {
                existing.oldestUnsyncedAgeMs = uOldestAge;
                existing.newestUnsyncedAgeMs = uNewestAge;
              }
              recordMergedFlashSource(
                existing,
                effect.sourceId ?? null,
                effect.sourceX,
                effect.sourceY,
              );
            }
          } else {
            existing.ageMs = candidateAgeMs;
            const incomingSync = effect.syncDelayWithHitstop === true;
            const existingSync = existing.syncDelayWithHitstop === true;
            const incomingRaw = incomingSync
              ? effect.rawDelayMs !== undefined
                ? effect.rawDelayMs
                : Math.max(0, -effect.ageMs)
              : 0;
            const syncedRawDiffers =
              incomingSync &&
              existingSync &&
              (existing.rawDelayMs === undefined ||
                Math.abs(incomingRaw - existing.rawDelayMs) > TIME_EPSILON_MS);
            if (
              effect.ageMs < 0 &&
              Math.abs(existing.ageMs - effect.ageMs) <= UNIT_HIT_FLASH_SAME_BEAT_MS &&
              (effect.ageMs < existing.ageMs || incomingSync !== existingSync || syncedRawDiffers)
            ) {
              if (incomingSync) {
                existing.oldestSyncedRawDelayMs =
                  existing.oldestSyncedRawDelayMs === undefined
                    ? incomingRaw
                    : Math.max(existing.oldestSyncedRawDelayMs, incomingRaw);
                existing.newestSyncedRawDelayMs =
                  existing.newestSyncedRawDelayMs === undefined
                    ? incomingRaw
                    : Math.min(existing.newestSyncedRawDelayMs, incomingRaw);
              } else {
                existing.oldestUnsyncedAgeMs =
                  existing.oldestUnsyncedAgeMs === undefined
                    ? effect.ageMs
                    : Math.min(existing.oldestUnsyncedAgeMs, effect.ageMs);
                existing.newestUnsyncedAgeMs =
                  existing.newestUnsyncedAgeMs === undefined
                    ? effect.ageMs
                    : Math.max(existing.newestUnsyncedAgeMs, effect.ageMs);
              }
            }
            recordMergedFlashSource(
              existing,
              effect.sourceId ?? null,
              effect.sourceX,
              effect.sourceY,
            );
          }
          if (prevAgeMs < 0 && existing.ageMs >= 0) {
            this.recordImpactFlashClock(trackedId, this.elapsedClockMs);
          }
          return;
        }
      }

      // 1b. Global, per-target, and same-beat AoE <3Hz (>=334ms) flash-rate governor
      const effectiveClockMs = this.elapsedClockMs + Math.max(0, -effect.ageMs);
      if (!this.canScheduleImpactFlashAt(effectiveClockMs, effect.targetId, -1)) {
        return;
      }
    } else if (effect.kind === 'element_projectile' && effect.element) {
      for (let i = this.stageEffects.length - 1; i >= 0; i--) {
        const existing = this.stageEffects[i];
        if (
          existing === undefined ||
          existing.kind !== 'element_projectile' ||
          existing.element !== effect.element
        ) {
          continue;
        }
        if (
          effect.multiHitIndex !== undefined &&
          existing.multiHitIndex !== undefined &&
          effect.multiHitIndex !== existing.multiHitIndex &&
          !(
            this.reducedMotion ||
            this.isReducedStimulus() ||
            ((existing.arcCurvature ?? 0) === 0 && (effect.arcCurvature ?? 0) === 0)
          )
        ) {
          continue;
        }
        const sameSource =
          Math.abs(existing.sourceX - effect.sourceX) <= 2 &&
          Math.abs(existing.sourceY - effect.sourceY) <= 2;
        const sameTarget =
          effect.targetId !== null && existing.targetId !== null
            ? existing.targetId === effect.targetId
            : Math.abs(existing.x - effect.x) <= 24 && Math.abs(existing.y - effect.y) <= 24;
        if (
          sameSource &&
          sameTarget &&
          Math.abs(existing.ageMs - effect.ageMs) <= 30
        ) {
          const sameRealBeat =
            Math.abs(this.resolveEffectiveStageEffectAgeMs(existing) - incomingEffAgeMs) <=
            UNIT_HIT_FLASH_SAME_BEAT_MS;
          if (
            !sameRealBeat &&
            existing.suppressCoreFlare !== true &&
            effect.suppressCoreFlare === true &&
            (existing.ageMs < effect.ageMs ||
              effect.durationMs > existing.durationMs ||
              (effect.isCrit === true && existing.isCrit !== true))
          ) {
            continue;
          }
          const incomingTier = getSkillTierRank(effect.skillTier, effect.isDetonate === true);
          const existingTier = getSkillTierRank(existing.skillTier, existing.isDetonate === true);
          if (incomingTier > existingTier) {
            existing.skillTier = effect.skillTier;
          }
          if (
            incomingTier > existingTier ||
            effect.scale > existing.scale ||
            (effect.scale === existing.scale && effect.durationMs > existing.durationMs)
          ) {
            existing.color = effect.color;
            existing.secondaryColor = effect.secondaryColor;
          }
          existing.scale = Math.max(existing.scale, effect.scale);
          existing.durationMs = Math.max(existing.durationMs, effect.durationMs);
          existing.isHeavy = existing.isHeavy || effect.isHeavy;
          existing.isDetonate = existing.isDetonate === true || effect.isDetonate === true;
          const mergedAgeMs = mergeCoalescedAgeMs(existing.ageMs, effect.ageMs);
          existing.suppressCoreFlare =
            !sameRealBeat &&
            existing.suppressCoreFlare === true &&
            effect.suppressCoreFlare !== true
              ? true
              : this.resolveCoalescedSuppressCoreFlare(
                  existing.suppressCoreFlare,
                  effect.suppressCoreFlare,
                  mergedAgeMs,
                );
          existing.ageMs = mergedAgeMs;
          return;
        }
      }
    } else if (effect.kind === 'aoe_sweep') {
      for (let i = this.stageEffects.length - 1; i >= 0; i--) {
        const existing = this.stageEffects[i];
        if (
          existing === undefined ||
          existing.kind !== 'aoe_sweep' ||
          (existing.element ?? null) !== (effect.element ?? null)
        ) {
          continue;
        }
        const sameSource =
          effect.sourceId !== undefined &&
          effect.sourceId !== null &&
          existing.sourceId !== undefined &&
          existing.sourceId !== null
            ? existing.sourceId === effect.sourceId
            : Math.abs(existing.sourceX - effect.sourceX) <= 2 &&
              Math.abs(existing.sourceY - effect.sourceY) <= 2;
        if (
          sameSource &&
          Math.abs(existing.ageMs - effect.ageMs) <= 30
        ) {
          const sameRealBeat =
            Math.abs(this.resolveEffectiveStageEffectAgeMs(existing) - incomingEffAgeMs) <=
            UNIT_HIT_FLASH_SAME_BEAT_MS;
          if (
            !sameRealBeat &&
            existing.suppressCoreFlare !== true &&
            effect.suppressCoreFlare === true &&
            (existing.ageMs < effect.ageMs ||
              effect.durationMs > existing.durationMs ||
              (effect.isCrit === true && existing.isCrit !== true))
          ) {
            continue;
          }
          const srcX = existing.sourceX;
          const srcY = existing.sourceY;
          let nearX = existing.x;
          let nearY = existing.y;
          let nearD2 = (nearX - srcX) * (nearX - srcX) + (nearY - srcY) * (nearY - srcY);
          let farX = nearX;
          let farY = nearY;
          let farD2 = nearD2;

          // Consider existing span endpoint, incoming anchor, and incoming span endpoint without allocating
          if (
            existing.spanX !== undefined &&
            existing.spanY !== undefined &&
            Number.isFinite(existing.spanX) &&
            Number.isFinite(existing.spanY)
          ) {
            const d2 =
              (existing.spanX - srcX) * (existing.spanX - srcX) +
              (existing.spanY - srcY) * (existing.spanY - srcY);
            if (d2 < nearD2) {
              nearX = existing.spanX;
              nearY = existing.spanY;
              nearD2 = d2;
            }
            if (d2 > farD2 || (farX === nearX && farY === nearY)) {
              farX = existing.spanX;
              farY = existing.spanY;
              farD2 = d2;
            }
          }
          {
            const d2 =
              (effect.x - srcX) * (effect.x - srcX) + (effect.y - srcY) * (effect.y - srcY);
            if (d2 < nearD2) {
              nearX = effect.x;
              nearY = effect.y;
              nearD2 = d2;
            }
            if (
              d2 > farD2 ||
              (farX === nearX &&
                farY === nearY &&
                (effect.x - nearX) * (effect.x - nearX) +
                  (effect.y - nearY) * (effect.y - nearY) >
                  4)
            ) {
              farX = effect.x;
              farY = effect.y;
              farD2 = d2;
            }
          }
          if (
            effect.spanX !== undefined &&
            effect.spanY !== undefined &&
            Number.isFinite(effect.spanX) &&
            Number.isFinite(effect.spanY)
          ) {
            const d2 =
              (effect.spanX - srcX) * (effect.spanX - srcX) +
              (effect.spanY - srcY) * (effect.spanY - srcY);
            if (d2 < nearD2) {
              nearX = effect.spanX;
              nearY = effect.spanY;
              nearD2 = d2;
            }
            if (
              d2 > farD2 ||
              (farX === nearX &&
                farY === nearY &&
                (effect.spanX - nearX) * (effect.spanX - nearX) +
                  (effect.spanY - nearY) * (effect.spanY - nearY) >
                  4)
            ) {
              farX = effect.spanX;
              farY = effect.spanY;
              farD2 = d2;
            }
          }

          existing.x = nearX;
          existing.y = nearY;
          if ((farX - nearX) * (farX - nearX) + (farY - nearY) * (farY - nearY) > 4) {
            existing.spanX = farX;
            existing.spanY = farY;
            existing.angle = Math.atan2(farY - nearY, farX - nearX);
          }

          const incomingTier = getSkillTierRank(effect.skillTier, effect.isDetonate === true);
          const existingTier = getSkillTierRank(existing.skillTier, existing.isDetonate === true);
          if (incomingTier > existingTier) {
            existing.skillTier = effect.skillTier;
          }
          if (
            incomingTier > existingTier ||
            effect.scale > existing.scale ||
            (effect.scale === existing.scale && effect.durationMs > existing.durationMs)
          ) {
            existing.color = effect.color;
            existing.secondaryColor = effect.secondaryColor;
          }
          existing.scale = Math.max(existing.scale, effect.scale);
          existing.durationMs = Math.max(existing.durationMs, effect.durationMs);
          existing.isHeavy = existing.isHeavy || effect.isHeavy;
          existing.isDetonate = existing.isDetonate === true || effect.isDetonate === true;
          const mergedAgeMs = mergeCoalescedAgeMs(existing.ageMs, effect.ageMs);
          existing.suppressCoreFlare =
            !sameRealBeat &&
            existing.suppressCoreFlare === true &&
            effect.suppressCoreFlare !== true
              ? true
              : this.resolveCoalescedSuppressCoreFlare(
                  existing.suppressCoreFlare,
                  effect.suppressCoreFlare,
                  mergedAgeMs,
                );
          existing.ageMs = mergedAgeMs;
          return;
        }
      }
    } else if (effect.kind === 'strike_arc') {
      for (let i = this.stageEffects.length - 1; i >= 0; i--) {
        const existing = this.stageEffects[i];
        if (
          existing === undefined ||
          existing.kind !== 'strike_arc' ||
          (existing.element ?? null) !== (effect.element ?? null)
        ) {
          continue;
        }
        if (
          effect.multiHitIndex !== undefined &&
          existing.multiHitIndex !== undefined &&
          effect.multiHitIndex !== existing.multiHitIndex &&
          !(
            this.reducedMotion ||
            this.isReducedStimulus() ||
            ((existing.strikeTiltOffsetRad ?? 0) === 0 && (effect.strikeTiltOffsetRad ?? 0) === 0)
          )
        ) {
          continue;
        }
        const sameSource =
          Math.abs(existing.sourceX - effect.sourceX) <= 2 &&
          Math.abs(existing.sourceY - effect.sourceY) <= 2;
        const sameTarget =
          effect.targetId !== null && existing.targetId !== null
            ? existing.targetId === effect.targetId
            : Math.abs(existing.x - effect.x) <= 24 && Math.abs(existing.y - effect.y) <= 24;
        if (
          sameSource &&
          sameTarget &&
          Math.abs(existing.ageMs - effect.ageMs) <= 30
        ) {
          const sameRealBeat =
            Math.abs(this.resolveEffectiveStageEffectAgeMs(existing) - incomingEffAgeMs) <=
            UNIT_HIT_FLASH_SAME_BEAT_MS;
          if (
            !sameRealBeat &&
            existing.suppressCoreFlare !== true &&
            effect.suppressCoreFlare === true &&
            (existing.ageMs < effect.ageMs ||
              effect.durationMs > existing.durationMs ||
              (effect.isCrit === true && existing.isCrit !== true))
          ) {
            continue;
          }
          const existingCrit = existing.isCrit === true;
          const incomingCrit = effect.isCrit === true;
          const incomingTier = getSkillTierRank(effect.skillTier, effect.isDetonate === true);
          const existingTier = getSkillTierRank(existing.skillTier, existing.isDetonate === true);
          if (incomingTier > existingTier) {
            existing.skillTier = effect.skillTier;
          }
          const incomingStronger =
            (incomingCrit && !existingCrit) ||
            (incomingCrit === existingCrit &&
              (incomingTier > existingTier ||
                effect.scale > existing.scale ||
                (effect.scale === existing.scale && effect.durationMs > existing.durationMs)));
          if (incomingStronger) {
            existing.color = effect.color;
            existing.secondaryColor = effect.secondaryColor;
            existing.angle = effect.angle;
          }
          existing.isCrit = existingCrit || incomingCrit;
          existing.isDisadvantage =
            existing.isDisadvantage === true && effect.isDisadvantage === true;
          if (effect.hasShieldOverlay === true) {
            existing.hasShieldOverlay = true;
          }
          if (
            existing.multiHitIndex !== undefined &&
            (effect.multiHitIndex === undefined || effect.multiHitIndex < existing.multiHitIndex)
          ) {
            existing.multiHitIndex = effect.multiHitIndex;
          }
          existing.scale = Math.max(existing.scale, effect.scale);
          existing.durationMs = Math.max(existing.durationMs, effect.durationMs);
          existing.isHeavy = existing.isHeavy || effect.isHeavy;
          existing.isDetonate = existing.isDetonate === true || effect.isDetonate === true;
          const mergedAgeMs = mergeCoalescedAgeMs(existing.ageMs, effect.ageMs);
          existing.suppressCoreFlare =
            !sameRealBeat &&
            existing.suppressCoreFlare === true &&
            effect.suppressCoreFlare !== true
              ? true
              : this.resolveCoalescedSuppressCoreFlare(
                  existing.suppressCoreFlare,
                  effect.suppressCoreFlare,
                  mergedAgeMs,
                );
          existing.ageMs = mergedAgeMs;
          const existingHasResistedAccent =
            existing.element !== null &&
            existing.element !== undefined &&
            existing.skillTier === 'heavy';
          if (
            existing.isCrit === true ||
            existing.isHeavy === true ||
            existing.isDisadvantage !== true ||
            existingHasResistedAccent
          ) {
            this.pruneSameBeatResistedDeflect(existing);
          }
          return;
        }
      }
      const effectHasResistedAccent =
        effect.element !== null && effect.element !== undefined && effect.skillTier === 'heavy';
      if (
        effect.isCrit === true ||
        effect.isHeavy === true ||
        effect.isDisadvantage !== true ||
        effectHasResistedAccent
      ) {
        this.pruneSameBeatResistedDeflect(effect);
      }
    } else if (effect.kind === 'element_residue') {
      for (let i = this.stageEffects.length - 1; i >= 0; i--) {
        const existing = this.stageEffects[i];
        if (existing === undefined || existing.kind !== 'element_residue') {
          continue;
        }
        const sameTarget =
          effect.targetId !== null && existing.targetId !== null
            ? existing.targetId === effect.targetId
            : Math.abs(existing.x - effect.x) <= 24 && Math.abs(existing.y - effect.y) <= 24;
        if (!sameTarget) {
          continue;
        }
        const sameSimBeat = Math.abs(existing.ageMs - effect.ageMs) <= 30;
        const sameRealBeat =
          Math.abs(this.resolveEffectiveStageEffectAgeMs(existing) - incomingEffAgeMs) <= 30;
        const crossesHitstopBeatBoundary =
          !sameRealBeat &&
          ((existing.suppressCoreFlare !== true && effect.suppressCoreFlare === true) ||
            existing.ageMs < effect.ageMs);
        if (sameSimBeat && !crossesHitstopBeatBoundary) {
          // Same-beat follow-up: preserve max duration/scale so a light hit never downgrades an ultimate residue
          const incomingStronger =
            effect.durationMs > existing.durationMs ||
            (effect.durationMs === existing.durationMs && effect.scale >= existing.scale);
          if (incomingStronger) {
            existing.element = effect.element;
            existing.skillTier = effect.skillTier;
            existing.color = effect.color;
            existing.secondaryColor = effect.secondaryColor;
            existing.angle = effect.angle;
            existing.seedPhase = effect.seedPhase;
          }
          existing.scale = Math.max(existing.scale, effect.scale);
          existing.durationMs = Math.max(existing.durationMs, effect.durationMs);
          existing.isHeavy = existing.isHeavy || effect.isHeavy;
          existing.isCrit = existing.isCrit === true || effect.isCrit === true || undefined;
          existing.isDisadvantage =
            (existing.isDisadvantage === true && effect.isDisadvantage === true) || undefined;
          existing.isDetonate = existing.isDetonate === true || effect.isDetonate === true;
          const mergedAgeMs = mergeCoalescedAgeMs(existing.ageMs, effect.ageMs);
          existing.suppressCoreFlare =
            !sameRealBeat &&
            existing.suppressCoreFlare === true &&
            effect.suppressCoreFlare !== true
              ? true
              : this.resolveCoalescedSuppressCoreFlare(
                  existing.suppressCoreFlare,
                  effect.suppressCoreFlare,
                  mergedAgeMs,
                );
          existing.ageMs = mergedAgeMs;
          return;
        }
        if (existing.ageMs >= 0 && effect.ageMs >= 0) {
          // Replace stale decayed residue cleanly with the fresh beat's residue
          this.stageEffects[i] = effect;
          return;
        }
      }
    } else if (
      effect.kind === 'shield_absorb' ||
      effect.kind === 'shield_pierce' ||
      effect.kind === 'resisted_deflect'
    ) {
      if (effect.kind === 'shield_absorb' || effect.kind === 'shield_pierce') {
        for (let i = this.stageEffects.length - 1; i >= 0; i--) {
          const other = this.stageEffects[i];
          if (other === undefined || other.kind !== 'resisted_deflect') {
            continue;
          }
          const sameTarget =
            effect.targetId !== null && other.targetId !== null
              ? other.targetId === effect.targetId
              : Math.abs(other.x - effect.x) <= 24 && Math.abs(other.y - effect.y) <= 24;
          if (
            sameTarget &&
            Math.abs(other.ageMs - effect.ageMs) <= 30
          ) {
            this.stageEffects.splice(i, 1);
          }
        }
      } else {
        for (let i = this.stageEffects.length - 1; i >= 0; i--) {
          const other = this.stageEffects[i];
          if (other === undefined) {
            continue;
          }
          const isShieldConflict =
            other.kind === 'shield_absorb' || other.kind === 'shield_pierce';
          const isUpgradedStrikeConflict =
            other.kind === 'strike_arc' &&
            (other.isCrit === true ||
              other.isHeavy === true ||
              other.isDisadvantage !== true ||
              (other.element !== null &&
                other.element !== undefined &&
                other.skillTier === 'heavy'));
          if (!isShieldConflict && !isUpgradedStrikeConflict) {
            continue;
          }
          const sameTarget =
            effect.targetId !== null && other.targetId !== null
              ? other.targetId === effect.targetId
              : Math.abs(other.x - effect.x) <= 24 && Math.abs(other.y - effect.y) <= 24;
          if (
            sameTarget &&
            Math.abs(other.ageMs - effect.ageMs) <= 30
          ) {
            return;
          }
        }
      }
      for (let i = this.stageEffects.length - 1; i >= 0; i--) {
        const existing = this.stageEffects[i];
        if (existing === undefined || existing.kind !== effect.kind) {
          continue;
        }
        const sameTarget =
          effect.targetId !== null && existing.targetId !== null
            ? existing.targetId === effect.targetId
            : Math.abs(existing.x - effect.x) <= 24 && Math.abs(existing.y - effect.y) <= 24;
        if (
          sameTarget &&
          Math.abs(existing.ageMs - effect.ageMs) <= 30
        ) {
          if (
            effect.scale > existing.scale ||
            (effect.scale === existing.scale && effect.durationMs > existing.durationMs)
          ) {
            existing.color = effect.color;
            existing.secondaryColor = effect.secondaryColor;
            existing.angle = effect.angle;
          }
          existing.scale = Math.max(existing.scale, effect.scale);
          existing.durationMs = Math.max(existing.durationMs, effect.durationMs);
          existing.isHeavy = existing.isHeavy || effect.isHeavy;
          existing.ageMs = mergeCoalescedAgeMs(existing.ageMs, effect.ageMs);
          return;
        }
      }
    }

    // 2. Strict monotonic priority-tiered eviction when at the 24-slot cap
    //    Within equal priority, prefer evicting unshown negative-age delayed entries ahead of active entries.
    if (this.stageEffects.length >= BattleVfxDirector.MAX_STAGE_EFFECTS) {
      const incomingPriority = getStageEffectPriority(effect.kind);
      let evictIdx = -1;
      let lowestPriority = Number.POSITIVE_INFINITY;
      let bestIsNegative = false;
      let bestAgeMs = Number.NEGATIVE_INFINITY;
      for (let i = 0; i < this.stageEffects.length; i++) {
        const cand = this.stageEffects[i];
        if (cand === undefined) {
          continue;
        }
        const prio = getStageEffectPriority(cand.kind);
        const isNeg = cand.ageMs < 0;
        const shouldEvict =
          prio < lowestPriority ||
          (prio === lowestPriority &&
            ((isNeg && !bestIsNegative) ||
              (isNeg && bestIsNegative && cand.ageMs < bestAgeMs) ||
              (!isNeg && !bestIsNegative && cand.ageMs > bestAgeMs)));
        if (shouldEvict) {
          lowestPriority = prio;
          bestIsNegative = isNeg;
          bestAgeMs = cand.ageMs;
          evictIdx = i;
        }
      }
      if (evictIdx < 0 || lowestPriority > incomingPriority) {
        if (effect.kind === 'impact_flash' && effect.suppressCoreFlare !== true) {
          if (effect.ageMs >= 0) {
            this.recordImpactFlashClock(effect.targetId, this.elapsedClockMs);
          } else {
            this.recordPendingDroppedFlashClock(this.elapsedClockMs - effect.ageMs);
          }
        } else if (
          (effect.kind === 'level_up' || effect.kind === 'bind_success') &&
          effect.suppressCoreFlare !== true &&
          !this.isReducedStimulus()
        ) {
          if (effect.ageMs >= 0) {
            this.recordGlobalFlashClock(this.elapsedClockMs);
          } else {
            this.recordPendingDroppedGlobalFlashClock(this.elapsedClockMs - effect.ageMs);
          }
        }
        return;
      }
      const evicted = this.stageEffects[evictIdx];
      this.stageEffects.splice(evictIdx, 1);
      if (evicted !== undefined && evicted.ageMs < 0 && evicted.suppressCoreFlare !== true) {
        if (evicted.kind === 'impact_flash') {
          this.recordPendingDroppedFlashClock(this.elapsedClockMs - evicted.ageMs);
        } else if (
          (evicted.kind === 'level_up' || evicted.kind === 'bind_success') &&
          !this.isReducedStimulus()
        ) {
          this.recordPendingDroppedGlobalFlashClock(this.elapsedClockMs - evicted.ageMs);
        }
      }
    }

    this.stageEffects.push(effect);
    if (effect.kind === 'impact_flash' && effect.suppressCoreFlare !== true && effect.ageMs >= 0) {
      this.recordImpactFlashClock(effect.targetId, this.elapsedClockMs);
    } else if (
      (effect.kind === 'level_up' || effect.kind === 'bind_success') &&
      effect.suppressCoreFlare !== true &&
      effect.ageMs >= 0 &&
      !this.isReducedStimulus()
    ) {
      this.recordGlobalFlashClock(this.elapsedClockMs);
    }
  }

  private static readonly VALID_EVENT_KINDS: ReadonlySet<string> = new Set<BattleEventKind>([
    'hit',
    'crit',
    'miss',
    'shield_break',
    'weakness_add',
    'corrode_tick',
    'echo_discharge',
    'ember_recoil',
    'heal',
    'bind_attempt',
    'bind_success',
    'bind_fail_rage',
    'swap',
    'boss_intro',
    'faint',
  ]);

  constructor(options?: VfxDirectorOptions) {
    let reducedMotion = false;
    let reducedStimulusExplicit = false;
    let calloutClarity = false;
    let preserveEchoCallout = false;
    let requestedMaxVisible: number | undefined;
    let requestedMaxParticles: number | undefined;
    if (options != null && (typeof options === 'object' || typeof options === 'function')) {
      try {
        reducedMotion = options.reducedMotion === true;
        reducedStimulusExplicit = options.reducedStimulus === true;
        calloutClarity = options.calloutClarity === true;
        preserveEchoCallout = options.preserveEchoCallout === true;
        requestedMaxVisible =
          typeof options.maxVisibleCallouts === 'number' ? options.maxVisibleCallouts : undefined;
        requestedMaxParticles =
          typeof options.maxParticles === 'number' ? options.maxParticles : undefined;
      } catch {
        reducedMotion = false;
        reducedStimulusExplicit = false;
        calloutClarity = false;
        preserveEchoCallout = false;
        requestedMaxVisible = undefined;
        requestedMaxParticles = undefined;
      }
    }
    this.reducedMotion = reducedMotion;
    this.reducedStimulusExplicit = reducedStimulusExplicit;
    this.calloutClarity = calloutClarity;
    this.preserveEchoCallout = preserveEchoCallout;
    this.maxVisibleCallouts = resolveMaxVisibleCallouts(
      this.calloutClarity,
      requestedMaxVisible,
      BattleVfxDirector.MAX_CALLOUTS,
    );
    this.particleCapacity = resolveParticleCapacity(requestedMaxParticles);
    this.particles = new Array<ParticleSlot>(this.particleCapacity);
    for (let i = 0; i < this.particleCapacity; i++) {
      this.particles[i] = createEmptyParticleSlot();
    }
  }

  public setReducedMotion(enabled: boolean): void {
    this.reducedMotion = enabled === true;
    if (this.reducedMotion) {
      this.hitstopRemainingMs = 0;
      this.pendingHitstops.length = 0;
      this.hitFlashes.length = 0;
      // Purge all active & queued impact_flash stage effects and pending external flash clocks
      // in-place (zero allocations) and stamp suppressCoreFlare on surviving stage effects so
      // toggling reducedMotion false->true->false never resurrects #FFF6DF core flares or poisons <3Hz clocks.
      // Also re-time queued bind_success / bind_fail_rage / defeat_ring VFX, clear timers,
      // dissolve/rage/defeat motions, and bind callouts to <= REDUCED_BIND_DELAY_CAP_MS (160ms)
      // so live reduced-motion toggles stay synchronized with ExploreScene's 0.16s converge clamp
      // and 0.42s/0.62s outro windows.
      let stageWrite = 0;
      for (let i = 0; i < this.stageEffects.length; i += 1) {
        const fx = this.stageEffects[i];
        if (fx !== undefined && fx.kind !== 'impact_flash') {
          fx.suppressCoreFlare = true;
          if (
            (fx.kind === 'bind_success' ||
              fx.kind === 'bind_fail_rage' ||
              fx.kind === 'defeat_ring') &&
            fx.ageMs < -REDUCED_BIND_DELAY_CAP_MS
          ) {
            const prevRemainingMs = -fx.ageMs;
            if (fx.kind === 'bind_fail_rage' && fx.targetId !== null) {
              for (let mIdx = 0; mIdx < this.unitMotions.length; mIdx += 1) {
                const m = this.unitMotions[mIdx];
                if (
                  m !== undefined &&
                  m.kind === 'rage_surge' &&
                  m.isBindFailRage !== false &&
                  m.unitId === fx.targetId &&
                  m.ageMs < m.delayMs &&
                  m.delayMs - m.ageMs > REDUCED_BIND_DELAY_CAP_MS &&
                  Math.abs(m.delayMs - m.ageMs - prevRemainingMs) <= UNIT_HIT_FLASH_SAME_BEAT_MS
                ) {
                  m.delayMs = m.ageMs + REDUCED_BIND_DELAY_CAP_MS;
                }
              }
            } else if (fx.kind === 'bind_success') {
              // Keep paired back-row promotion swap_enter motions locked to the clamped bind_success beat.
              for (let mIdx = 0; mIdx < this.unitMotions.length; mIdx += 1) {
                const m = this.unitMotions[mIdx];
                if (
                  m !== undefined &&
                  m.kind === 'swap_enter' &&
                  m.ageMs < m.delayMs &&
                  m.delayMs - m.ageMs > REDUCED_BIND_DELAY_CAP_MS &&
                  Math.abs(m.delayMs - m.ageMs - prevRemainingMs) <= UNIT_HIT_FLASH_SAME_BEAT_MS
                ) {
                  m.delayMs = m.ageMs + REDUCED_BIND_DELAY_CAP_MS;
                }
              }
            }
            fx.ageMs = -REDUCED_BIND_DELAY_CAP_MS;
          }
          this.stageEffects[stageWrite] = fx;
          stageWrite += 1;
        }
      }
      this.stageEffects.length = stageWrite;
      for (let i = 0; i < this.callouts.length; i += 1) {
        const c = this.callouts[i];
        if (
          c !== undefined &&
          c.ageMs < -REDUCED_BIND_DELAY_CAP_MS &&
          (c.baseText === '结契成功 · 入谱' ||
            c.baseText === '结契失败 · 激怒' ||
            c.baseText === '结契未成 · 挣脱' ||
            c.text === '结契成功 · 入谱' ||
            c.text === '结契失败 · 激怒' ||
            c.text === '结契未成 · 挣脱')
        ) {
          c.ageMs = -REDUCED_BIND_DELAY_CAP_MS;
        }
      }
      for (let i = 0; i < this.pendingBindClearTimers.length; i += 1) {
        const timer = this.pendingBindClearTimers[i];
        if (timer !== undefined && timer.delayRemainingMs > REDUCED_BIND_DELAY_CAP_MS) {
          timer.delayRemainingMs = REDUCED_BIND_DELAY_CAP_MS;
        }
      }
      for (let i = 0; i < this.unitMotions.length; i += 1) {
        const m = this.unitMotions[i];
        if (
          m !== undefined &&
          (m.kind === 'bind_dissolve' ||
            m.kind === 'defeat_fade' ||
            (m.kind === 'rage_surge' && m.isBindFailRage === true)) &&
          m.ageMs < m.delayMs &&
          m.delayMs - m.ageMs > REDUCED_BIND_DELAY_CAP_MS
        ) {
          m.delayMs = m.ageMs + REDUCED_BIND_DELAY_CAP_MS;
        }
      }
      this.pendingExternalFlashClocksMs.length = 0;
      this.pendingDroppedFlashClocksMs.length = 0;
      this.pendingDroppedGlobalFlashClocksMs.length = 0;
      // Drop queued future shakes immediately while keeping already-started shakes
      // non-destructively muted until the next reduced-motion frame tick (preserving
      // same-frame setReducedMotion(true)->setReducedMotion(false) toggle parity).
      let shakeWrite = 0;
      for (let i = 0; i < this.shakes.length; i += 1) {
        const s = this.shakes[i];
        if (s !== undefined && s.ageMs >= 0) {
          this.shakes[shakeWrite] = s;
          shakeWrite += 1;
        }
      }
      this.shakes.length = shakeWrite;
      if (this.activeParticleCount > 0) {
        for (let i = 0; i < this.particleCapacity; i++) {
          const slot = this.particles[i];
          if (slot !== undefined) {
            slot.active = false;
            slot.ageMs = 0;
            slot.suppressCoreFlare = false;
            slot.isLevelUpMote = false;
          }
        }
        this.activeParticleCount = 0;
        this.particleCursor = 0;
      }
    }
  }

  public setReducedStimulus(enabled: boolean): void {
    this.reducedStimulusExplicit = enabled === true;
    if (this.isReducedStimulus()) {
      // Drop pending delayed external flash clocks (e.g. BossStageDirector cancels its
      // pending unleash flash under setReducedStimulus(true)) so unrendered flashes
      // never commit into the <3Hz global flash clock later.
      this.pendingExternalFlashClocksMs.length = 0;
      this.pendingDroppedFlashClocksMs.length = 0;
      this.pendingDroppedGlobalFlashClocksMs.length = 0;
      // Under OS reducedStimulus (reducedMotion: false), clamp queued defeat visuals & matching
      // defeat ash particles to <= REDUCED_STIMULUS_DEFEAT_DELAY_CAP_MS (280ms) so live toggles stay
      // 0ms-synced with ExploreScene's 0.28s unit-defeat SFX replay and 0.56s outro clamp.
      const clampDefeatForReducedStimulus = !this.reducedMotion;
      for (let i = 0; i < this.stageEffects.length; i++) {
        const fx = this.stageEffects[i];
        if (fx !== undefined) {
          fx.suppressCoreFlare = true;
          if (
            clampDefeatForReducedStimulus &&
            fx.kind === 'defeat_ring' &&
            fx.ageMs < -REDUCED_STIMULUS_DEFEAT_DELAY_CAP_MS
          ) {
            const prevAgeMs = fx.ageMs;
            fx.ageMs = -REDUCED_STIMULUS_DEFEAT_DELAY_CAP_MS;
            if (this.activeParticleCount > 0) {
              for (let pIdx = 0; pIdx < this.particleCapacity; pIdx += 1) {
                const p = this.particles[pIdx];
                if (
                  p !== undefined &&
                  p.active &&
                  p.ageMs === prevAgeMs &&
                  (p.kind === 'shard' || p.kind === 'ink_drop') &&
                  Math.hypot(p.x - fx.x, p.y - fx.y) <= 80
                ) {
                  p.ageMs = -REDUCED_STIMULUS_DEFEAT_DELAY_CAP_MS;
                }
              }
            }
          }
        }
      }
      if (clampDefeatForReducedStimulus) {
        for (let i = 0; i < this.unitMotions.length; i += 1) {
          const m = this.unitMotions[i];
          if (
            m !== undefined &&
            m.kind === 'defeat_fade' &&
            m.ageMs < m.delayMs &&
            m.delayMs - m.ageMs > REDUCED_STIMULUS_DEFEAT_DELAY_CAP_MS
          ) {
            m.delayMs = m.ageMs + REDUCED_STIMULUS_DEFEAT_DELAY_CAP_MS;
          }
        }
      }
      for (let i = 0; i < this.particles.length; i++) {
        const p = this.particles[i];
        if (p !== undefined && p.active) {
          p.suppressCoreFlare = true;
        }
      }
    }
  }

  public isReducedStimulus(): boolean {
    return this.reducedStimulusExplicit || this.reducedMotion;
  }

  public setBossHudActive(active: boolean): void {
    this.bossHudActive = active === true;
  }

  public setRelicSynergyHudBounds(
    rect:
      | {
          readonly x: number;
          readonly y: number;
          readonly width: number;
          readonly height: number;
        }
      | null
      | undefined,
  ): void {
    let rx: unknown;
    let ry: unknown;
    let rw: unknown;
    let rh: unknown;
    let valid = false;
    if (rect != null && (typeof rect === 'object' || typeof rect === 'function')) {
      try {
        rx = rect.x;
        ry = rect.y;
        rw = rect.width;
        rh = rect.height;
        valid =
          typeof rx === 'number' &&
          typeof ry === 'number' &&
          typeof rw === 'number' &&
          typeof rh === 'number' &&
          Number.isFinite(rx) &&
          Number.isFinite(ry) &&
          Number.isFinite(rw) &&
          Number.isFinite(rh) &&
          rw > 0 &&
          rh > 0;
      } catch {
        valid = false;
      }
    }
    if (valid) {
      const x = rx as number;
      const y = ry as number;
      const w = rw as number;
      const h = rh as number;
      const nextMinX = x;
      const nextMaxX = x + w;
      const nextMinY = y;
      const nextMaxY = y + h;
      const boundsChanged =
        !this.hasRelicSynergyHudBounds ||
        this.relicSynergyHudMinX !== nextMinX ||
        this.relicSynergyHudMaxX !== nextMaxX ||
        this.relicSynergyHudMinY !== nextMinY ||
        this.relicSynergyHudMaxY !== nextMaxY;
      this.hasRelicSynergyHudBounds = true;
      this.relicSynergyHudMinX = nextMinX;
      this.relicSynergyHudMaxX = nextMaxX;
      this.relicSynergyHudMinY = nextMinY;
      this.relicSynergyHudMaxY = nextMaxY;
      if (boundsChanged && this.callouts.length > 0) {
        this.repositionFreshCalloutsForRelicSynergyHud();
      }
    } else {
      this.hasRelicSynergyHudBounds = false;
    }
  }

  private repositionFreshCalloutsForRelicSynergyHud(): void {
    if (!this.hasRelicSynergyHudBounds || this.callouts.length === 0) {
      return;
    }
    const reducedStimulusNow = this.isReducedStimulus();
    for (let i = 0; i < this.callouts.length; i += 1) {
      const callout = this.callouts[i];
      if (
        callout === undefined ||
        !Number.isFinite(callout.x) ||
        !Number.isFinite(callout.y) ||
        !Number.isFinite(callout.durationMs) ||
        !Number.isFinite(callout.ageMs) ||
        callout.durationMs <= 0 ||
        callout.ageMs + TIME_EPSILON_MS >= callout.durationMs
      ) {
        continue;
      }
      if (callout.hasRendered === true && callout.ageMs > 50) {
        continue;
      }
      const isLevelUp = callout.isLevelUp === true;
      if (isLevelUp && this.relicSynergyHudMinY < 400) {
        continue;
      }
      const isMinor = callout.tier === 'minor';
      const hasEl = callout.element !== null;
      const popScale = resolveCalloutPopScale(
        reducedStimulusNow,
        callout.tier,
        callout.category,
        callout.damageKind,
        callout.effectiveness,
        callout.fontSize,
      );
      const halfW = estimateCalloutHalfW(
        callout.text,
        callout.fontSize,
        hasEl,
        callout.banner,
        popScale,
        isMinor,
      );
      const halfH = estimateCalloutHalfH(
        callout.fontSize,
        callout.banner,
        popScale,
        isMinor,
        hasEl,
      );
      const baseHalfW = estimateCalloutHalfW(
        callout.text,
        callout.fontSize,
        hasEl,
        callout.banner,
        1,
        isMinor,
      );
      const baseHalfH = estimateCalloutHalfH(
        callout.fontSize,
        callout.banner,
        1,
        isMinor,
        hasEl,
      );
      this.refreshHudSampleCache(callout.durationMs, popScale);
      if (
        !this.intersectsRelicSynergyHud(
          callout.x,
          callout.y,
          halfW,
          halfH,
          baseHalfW,
          baseHalfH,
          isLevelUp,
        )
      ) {
        continue;
      }
      const resolved = this.findClearPosition(
        callout.x,
        callout.y,
        halfW,
        halfH,
        i,
        callout.ageMs,
        callout.text,
        callout.fontSize,
        hasEl,
        callout.banner,
        callout.anchorX,
        popScale,
        callout.durationMs,
        isLevelUp,
        reducedStimulusNow,
        isMinor,
      );
      callout.x = resolved.x;
      callout.y = resolved.y;
    }
  }

  /**
   * Queries whether scheduling an external high-luminance flash (e.g. BossStageDirector unleash)
   * at `delayMs` from now would exceed the unified <3Hz (>=334ms) global flash budget,
   * permitting same-beat (<=30ms) pairing while rejecting the (30ms, 334ms) refractory band.
   */
  public wouldExceedFlashRateAt(delayMs = 0): boolean {
    const safeDelay = Number.isFinite(delayMs) ? clamp(delayMs, 0, 800) : 0;
    const effectiveClockMs = this.elapsedClockMs + safeDelay;
    if (!this.isAllowedByGlobalFlashClock(effectiveClockMs)) {
      return true;
    }
    if (this.lastShownImpactFlashClockMs !== Number.NEGATIVE_INFINITY) {
      const diffMs = Math.abs(effectiveClockMs - this.lastShownImpactFlashClockMs);
      if (diffMs > UNIT_HIT_FLASH_SAME_BEAT_MS && diffMs < IMPACT_FLASH_MIN_INTERVAL_MS) {
        return true;
      }
    }
    for (let j = 0; j < this.stageEffects.length; j++) {
      const other = this.stageEffects[j];
      if (
        other === undefined ||
        (!(other.kind === 'impact_flash' && other.suppressCoreFlare !== true) &&
          !(
            (other.kind === 'level_up' || other.kind === 'bind_success') &&
            other.ageMs < 0 &&
            other.suppressCoreFlare !== true
          ))
      ) {
        continue;
      }
      const otherClockMs = this.elapsedClockMs - other.ageMs;
      const diffMs = Math.abs(effectiveClockMs - otherClockMs);
      if (diffMs > UNIT_HIT_FLASH_SAME_BEAT_MS && diffMs < IMPACT_FLASH_MIN_INTERVAL_MS) {
        return true;
      }
    }
    for (let j = 0; j < this.hitFlashes.length; j++) {
      const other = this.hitFlashes[j];
      if (other === undefined) {
        continue;
      }
      const otherClockMs = this.elapsedClockMs - other.ageMs;
      const diffMs = Math.abs(effectiveClockMs - otherClockMs);
      if (diffMs > UNIT_HIT_FLASH_SAME_BEAT_MS && diffMs < IMPACT_FLASH_MIN_INTERVAL_MS) {
        return true;
      }
    }
    for (let j = 0; j < this.pendingExternalFlashClocksMs.length; j++) {
      const extClock = this.pendingExternalFlashClocksMs[j]!;
      const diffMs = Math.abs(effectiveClockMs - extClock);
      if (diffMs > UNIT_HIT_FLASH_SAME_BEAT_MS && diffMs < IMPACT_FLASH_MIN_INTERVAL_MS) {
        return true;
      }
    }
    for (let j = 0; j < this.pendingDroppedFlashClocksMs.length; j++) {
      const dropClock = this.pendingDroppedFlashClocksMs[j]!;
      const diffMs = Math.abs(effectiveClockMs - dropClock);
      if (diffMs > UNIT_HIT_FLASH_SAME_BEAT_MS && diffMs < IMPACT_FLASH_MIN_INTERVAL_MS) {
        return true;
      }
    }
    for (let j = 0; j < this.pendingDroppedGlobalFlashClocksMs.length; j++) {
      const dropClock = this.pendingDroppedGlobalFlashClocksMs[j]!;
      const diffMs = Math.abs(effectiveClockMs - dropClock);
      if (diffMs > UNIT_HIT_FLASH_SAME_BEAT_MS && diffMs < IMPACT_FLASH_MIN_INTERVAL_MS) {
        return true;
      }
    }
    return false;
  }

  /**
   * Registers an external high-luminance flash (e.g. BossStageDirector unleash) on the unified
   * <3Hz (>=334ms) global flash clock and suppresses any already-queued unshown BattleVfxDirector
   * flashes, core flares, and particle hot tips falling strictly inside the (30ms, 334ms) refractory band around it.
   */
  public recordExternalFlash(delayMs = 0): void {
    if (this.reducedMotion || this.isReducedStimulus()) {
      return;
    }
    const safeDelay = Number.isFinite(delayMs) ? clamp(delayMs, 0, 800) : 0;
    const flashClockMs = this.elapsedClockMs + safeDelay;
    if (safeDelay <= 0) {
      this.recordGlobalFlashClock(flashClockMs);
    } else {
      if (this.pendingExternalFlashClocksMs.length >= 8) {
        this.pendingExternalFlashClocksMs.shift();
      }
      this.pendingExternalFlashClocksMs.push(flashClockMs);
    }

    // Retroactively prune unshown queued impact_flash & UnitHitFlash inside (30ms, 334ms) of this external flash
    let stageWrite = 0;
    for (let i = 0; i < this.stageEffects.length; i++) {
      const fx = this.stageEffects[i];
      if (fx === undefined) continue;
      if (fx.kind === 'impact_flash' && fx.ageMs < 0) {
        const fxClockMs = this.elapsedClockMs - fx.ageMs;
        const diffMs = Math.abs(fxClockMs - flashClockMs);
        if (diffMs > UNIT_HIT_FLASH_SAME_BEAT_MS && diffMs < IMPACT_FLASH_MIN_INTERVAL_MS) {
          continue;
        }
      }
      if (
        fx.ageMs < 0 &&
        (fx.kind === 'strike_arc' ||
          fx.kind === 'frost_ring' ||
          fx.kind === 'boss_interrupt_ring' ||
          fx.kind === 'cast_sigil' ||
          fx.kind === 'element_projectile' ||
          fx.kind === 'aoe_sweep' ||
          fx.kind === 'element_residue' ||
          fx.kind === 'level_up' ||
          fx.kind === 'bind_success')
      ) {
        const fxRealDelayMs =
          fx.syncDelayWithHitstop === true
            ? this.projectRealDelayForUnfrozenMs(-fx.ageMs)
            : -fx.ageMs;
        const fxClockMs = this.elapsedClockMs + fxRealDelayMs;
        const diffMs = Math.abs(fxClockMs - flashClockMs);
        if (diffMs > UNIT_HIT_FLASH_SAME_BEAT_MS && diffMs < IMPACT_FLASH_MIN_INTERVAL_MS) {
          fx.suppressCoreFlare = true;
        }
      }
      this.stageEffects[stageWrite] = fx;
      stageWrite += 1;
    }
    this.stageEffects.length = stageWrite;

    if (this.pendingDroppedFlashClocksMs.length > 0) {
      let dropWrite = 0;
      for (let i = 0; i < this.pendingDroppedFlashClocksMs.length; i++) {
        const dropClock = this.pendingDroppedFlashClocksMs[i]!;
        const diffMs = Math.abs(dropClock - flashClockMs);
        if (diffMs > UNIT_HIT_FLASH_SAME_BEAT_MS && diffMs < IMPACT_FLASH_MIN_INTERVAL_MS) {
          continue;
        }
        this.pendingDroppedFlashClocksMs[dropWrite] = dropClock;
        dropWrite += 1;
      }
      this.pendingDroppedFlashClocksMs.length = dropWrite;
    }
    if (this.pendingDroppedGlobalFlashClocksMs.length > 0) {
      let dropGlobalWrite = 0;
      for (let i = 0; i < this.pendingDroppedGlobalFlashClocksMs.length; i++) {
        const dropClock = this.pendingDroppedGlobalFlashClocksMs[i]!;
        const diffMs = Math.abs(dropClock - flashClockMs);
        if (diffMs > UNIT_HIT_FLASH_SAME_BEAT_MS && diffMs < IMPACT_FLASH_MIN_INTERVAL_MS) {
          continue;
        }
        this.pendingDroppedGlobalFlashClocksMs[dropGlobalWrite] = dropClock;
        dropGlobalWrite += 1;
      }
      this.pendingDroppedGlobalFlashClocksMs.length = dropGlobalWrite;
    }

    let flashWrite = 0;
    for (let i = 0; i < this.hitFlashes.length; i++) {
      const hf = this.hitFlashes[i];
      if (hf === undefined) continue;
      if (hf.ageMs < 0) {
        const hfClockMs = this.elapsedClockMs - hf.ageMs;
        const diffMs = Math.abs(hfClockMs - flashClockMs);
        if (diffMs > UNIT_HIT_FLASH_SAME_BEAT_MS && diffMs < IMPACT_FLASH_MIN_INTERVAL_MS) {
          continue;
        }
      }
      this.hitFlashes[flashWrite] = hf;
      flashWrite += 1;
    }
    this.hitFlashes.length = flashWrite;

    if (this.activeParticleCount > 0) {
      for (let i = 0; i < this.particleCapacity; i++) {
        const p = this.particles[i];
        if (p === undefined || !p.active || p.ageMs >= 0) {
          continue;
        }
        const pRealDelayMs = p.syncDelayWithHitstop
          ? this.projectRealDelayForUnfrozenMs(-p.ageMs)
          : -p.ageMs;
        const pClockMs = this.elapsedClockMs + pRealDelayMs;
        const diffMs = Math.abs(pClockMs - flashClockMs);
        if (diffMs > UNIT_HIT_FLASH_SAME_BEAT_MS && diffMs < IMPACT_FLASH_MIN_INTERVAL_MS) {
          p.suppressCoreFlare = true;
          if (p.color === WARM_IVORY_GLOW) {
            p.color =
              p.accentColor !== PALETTE.inkDeep && p.accentColor !== WARM_IVORY_GLOW
                ? p.accentColor
                : PALETTE.amberPrimary;
          }
          if (p.accentColor === WARM_IVORY_GLOW) {
            p.accentColor = PALETTE.amberPrimary;
          }
          if (p.alpha > 0.65) {
            p.alpha = 0.65;
          }
        }
      }
    }
  }

  /**
   * Clears queued delayed external flash clocks (e.g. when a pending BossStageDirector
   * unleash flash is cancelled on turn/stage banner reset) without affecting active VFX.
   */
  public clearPendingExternalFlashes(): void {
    this.pendingExternalFlashClocksMs.length = 0;
  }

  public trigger(event: BattleEventView, ctx?: VfxTriggerContext): void {
    if (event == null || (typeof event !== 'object' && typeof event !== 'function')) {
      return;
    }
    let rawId: unknown;
    let rawKind: unknown;
    let rawSourceId: unknown;
    let rawTargetId: unknown;
    let rawValue: unknown;
    let rawEffectiveness: unknown;
    let rawLabel: unknown;
    try {
      rawId = event.id;
      rawKind = event.kind;
      rawSourceId = event.sourceId;
      rawTargetId = event.targetId;
      rawValue = event.value;
      rawEffectiveness = event.effectiveness;
      rawLabel = event.label;
    } catch {
      return;
    }
    if (typeof rawKind !== 'string' || !BattleVfxDirector.VALID_EVENT_KINDS.has(rawKind)) {
      return;
    }
    const kind = rawKind as BattleEventKind;
    const safeId =
      typeof rawId === 'string'
        ? rawId.length > MAX_VISUAL_SEED_LENGTH
          ? rawId.slice(0, MAX_VISUAL_SEED_LENGTH)
          : rawId
        : '';
    const safeEvent: BattleEventView = {
      id: safeId,
      kind,
      sourceId: normalizeUnitId(rawSourceId),
      targetId: normalizeUnitId(rawTargetId),
      value: typeof rawValue === 'number' ? rawValue : null,
      effectiveness:
        rawEffectiveness === 'advantage' ||
        rawEffectiveness === 'neutral' ||
        rawEffectiveness === 'disadvantage'
          ? rawEffectiveness
          : null,
      label: typeof rawLabel === 'string' ? normalizeEventLabel(rawLabel) : '',
    };

    let rawSourcePos: Point2D | undefined;
    let rawTargetPos: Point2D | undefined;
    let rawCodexPos: Point2D | undefined;
    let rawElement: unknown;
    let rawSkillTier: SkillVisualTier | undefined;
    let rawIsAoe = false;
    let rawIsDetonate = false;
    let rawShieldAbsorbed: number | undefined;
    let rawPiercesShield = false;
    let rawDelayMs: number | undefined;
    let rawMultiHitTotal: number | undefined;
    let rawMultiHitIndex: number | undefined;
    let rawTacticalHighlight: unknown;
    let rawAoeTargetCount: number | undefined;
    let rawAoeSpanPos: Point2D | undefined;
    let rawBindChancePct: number | undefined;
    if (ctx != null) {
      if (typeof ctx !== 'object' && typeof ctx !== 'function') {
        return;
      }
      try {
        rawSourcePos = readFinitePointSafe(ctx.sourcePos);
        rawTargetPos = readFinitePointSafe(ctx.targetPos);
        rawCodexPos = readFinitePointSafe(ctx.codexButtonPos);
        rawElement = ctx.element;
        const candTier = ctx.skillTier;
        rawSkillTier =
          candTier === 'light' || candTier === 'heavy' || candTier === 'ultimate'
            ? candTier
            : undefined;
        rawIsAoe = ctx.isAoe === true;
        rawIsDetonate = ctx.isDetonate === true;
        rawShieldAbsorbed =
          typeof ctx.shieldAbsorbed === 'number' ? ctx.shieldAbsorbed : undefined;
        rawPiercesShield = ctx.piercesShield === true;
        rawDelayMs = typeof ctx.delayMs === 'number' ? ctx.delayMs : undefined;
        rawMultiHitTotal =
          typeof ctx.multiHitTotal === 'number' ? ctx.multiHitTotal : undefined;
        rawMultiHitIndex =
          typeof ctx.multiHitIndex === 'number' ? ctx.multiHitIndex : undefined;
        rawTacticalHighlight = ctx.tacticalHighlight;
        rawAoeTargetCount =
          typeof ctx.aoeTargetCount === 'number' ? ctx.aoeTargetCount : undefined;
        rawAoeSpanPos = readFinitePointSafe(ctx.aoeSpanPos);
        rawBindChancePct =
          typeof ctx.bindChancePct === 'number' ? ctx.bindChancePct : undefined;
      } catch {
        return;
      }
    }

    const rng = createVisualRng(hashVisualSeedBounded(safeId));
    const sourcePos = rawSourcePos ?? BATTLE_STAGE_SLOTS.allyFront;
    const defaultTargetPos =
      kind === 'swap'
        ? BATTLE_STAGE_SLOTS.allyBack
        : kind === 'heal'
          ? BATTLE_STAGE_SLOTS.allyFront
          : BATTLE_STAGE_SLOTS.foeFront;
    const targetPos = rawTargetPos ?? defaultTargetPos;
    const codexPos = rawCodexPos ?? DEFAULT_CODEX_BUTTON_POS;
    const element: ElementId | null = isValidElementId(rawElement) ? rawElement : null;
    const skillTier = rawSkillTier;
    const isAoe = rawIsAoe;
    const isDetonate = rawIsDetonate;
    const safeShieldAbsorbed =
      rawShieldAbsorbed !== undefined &&
      Number.isFinite(rawShieldAbsorbed) &&
      rawShieldAbsorbed > 0
        ? rawShieldAbsorbed
        : 0;
    const piercesShield = rawPiercesShield;
    const safeDelay =
      rawDelayMs !== undefined && Number.isFinite(rawDelayMs)
        ? clamp(rawDelayMs, 0, 800)
        : 0;
    const safeMultiHitTotal =
      rawMultiHitTotal !== undefined && Number.isFinite(rawMultiHitTotal)
        ? Math.max(0, Math.floor(rawMultiHitTotal))
        : 0;
    const safeMultiHitIndex =
      safeMultiHitTotal > 1 &&
      rawMultiHitIndex !== undefined &&
      Number.isFinite(rawMultiHitIndex)
        ? Math.max(0, Math.floor(rawMultiHitIndex))
        : 0;
    const calloutMultiHitIndex: number | undefined =
      safeMultiHitTotal > 1
        ? safeMultiHitIndex
        : rawMultiHitTotal === undefined &&
            rawMultiHitIndex !== undefined &&
            Number.isFinite(rawMultiHitIndex) &&
            rawMultiHitIndex >= 0
          ? Math.floor(rawMultiHitIndex)
          : undefined;
    const tacticalHighlight: VfxTacticalHighlight | undefined =
      rawTacticalHighlight === 'detonate' || rawTacticalHighlight === 'exploit'
        ? rawTacticalHighlight
        : undefined;
    const safeAoeTargetCount =
      rawAoeTargetCount !== undefined && Number.isFinite(rawAoeTargetCount)
        ? Math.max(0, Math.floor(rawAoeTargetCount))
        : 0;
    const safeAoeSpanPos = rawAoeSpanPos;
    const isCalmMultiHitFollowUp =
      safeMultiHitIndex > 0 && (this.reducedMotion || this.isReducedStimulus());
    const dir = normalizeDirection(sourcePos.x, sourcePos.y, targetPos.x, targetPos.y);

    switch (kind) {
      case 'hit':
        if (tacticalHighlight !== undefined) {
          this.triggerCrit(
            safeEvent,
            sourcePos,
            targetPos,
            dir,
            element,
            rng,
            safeDelay,
            skillTier,
            isAoe,
            isDetonate,
            safeMultiHitIndex,
            safeMultiHitTotal,
            safeAoeTargetCount,
            safeAoeSpanPos,
            calloutMultiHitIndex,
            tacticalHighlight,
          );
        } else {
          this.triggerHit(
            safeEvent,
            sourcePos,
            targetPos,
            dir,
            element,
            rng,
            safeDelay,
            skillTier,
            isAoe,
            isDetonate,
            safeMultiHitIndex,
            safeMultiHitTotal,
            safeAoeTargetCount,
            safeAoeSpanPos,
            safeShieldAbsorbed > 0 || piercesShield,
            calloutMultiHitIndex,
          );
        }
        this.triggerShieldImpactOverlay(
          safeEvent,
          sourcePos,
          targetPos,
          dir,
          element,
          rng,
          safeDelay,
          safeShieldAbsorbed,
          piercesShield,
          isCalmMultiHitFollowUp,
        );
        break;
      case 'crit':
        this.triggerCrit(
          safeEvent,
          sourcePos,
          targetPos,
          dir,
          element,
          rng,
          safeDelay,
          skillTier,
          isAoe,
          isDetonate,
          safeMultiHitIndex,
          safeMultiHitTotal,
          safeAoeTargetCount,
          safeAoeSpanPos,
          calloutMultiHitIndex,
          undefined,
        );
        this.triggerShieldImpactOverlay(
          safeEvent,
          sourcePos,
          targetPos,
          dir,
          element,
          rng,
          safeDelay,
          safeShieldAbsorbed,
          piercesShield,
          isCalmMultiHitFollowUp,
        );
        break;
      case 'miss':
        this.triggerMiss(safeEvent, targetPos, dir, rng, safeDelay);
        break;
      case 'shield_break':
        this.triggerShieldBreak(safeEvent, targetPos, dir, rng, safeDelay);
        break;
      case 'weakness_add':
        this.triggerWeaknessAdd(safeEvent, targetPos, rng, safeDelay);
        break;
      case 'corrode_tick':
        this.triggerCorrodeTick(safeEvent, targetPos, rng, safeDelay);
        this.triggerShieldImpactOverlay(
          safeEvent,
          sourcePos,
          targetPos,
          dir,
          element,
          rng,
          safeDelay,
          safeShieldAbsorbed,
          false,
        );
        break;
      case 'echo_discharge':
        this.triggerEchoDischarge(safeEvent, sourcePos, targetPos, dir, rng, safeDelay);
        this.triggerShieldImpactOverlay(
          safeEvent,
          sourcePos,
          targetPos,
          dir,
          element,
          rng,
          safeDelay,
          safeShieldAbsorbed,
          false,
        );
        break;
      case 'ember_recoil':
        this.triggerEmberRecoil(safeEvent, targetPos, rng, safeDelay);
        break;
      case 'heal':
        this.triggerHeal(safeEvent, targetPos, rng, safeDelay);
        break;
      case 'swap':
        this.triggerSwap(safeEvent, sourcePos, targetPos, rng, safeDelay, element);
        break;
      case 'bind_attempt':
        this.triggerBindAttempt(safeEvent, targetPos, rawBindChancePct, rng);
        break;
      case 'bind_success':
        this.triggerBindSuccess(safeEvent, targetPos, codexPos, rng, safeDelay);
        break;
      case 'bind_fail_rage':
        this.triggerBindFailRage(safeEvent, targetPos, rng, safeDelay);
        break;
      case 'boss_intro':
        this.triggerBossIntro(safeEvent, rng);
        break;
      case 'faint':
        // Defeat fade VFX is driven directly by ExploreScene via triggerUnitDefeat.
        break;
      default:
        assertNever(kind);
    }
  }

  public update(dtSec: number): void {
    if (!Number.isFinite(dtSec) || dtSec <= 0) {
      return;
    }

    const realDtMs = dtSec * 1000;
    const frameStartClockMs = this.elapsedClockMs;
    this.elapsedClockMs += realDtMs;
    if (this.pendingExternalFlashClocksMs.length > 0) {
      if (this.reducedMotion || this.isReducedStimulus()) {
        this.pendingExternalFlashClocksMs.length = 0;
      } else {
        let extWrite = 0;
        for (let i = 0; i < this.pendingExternalFlashClocksMs.length; i++) {
          const extClock = this.pendingExternalFlashClocksMs[i]!;
          if (extClock <= this.elapsedClockMs + TIME_EPSILON_MS) {
            this.recordGlobalFlashClock(extClock);
          } else {
            this.pendingExternalFlashClocksMs[extWrite] = extClock;
            extWrite += 1;
          }
        }
        this.pendingExternalFlashClocksMs.length = extWrite;
      }
    }
    if (this.pendingDroppedFlashClocksMs.length > 0) {
      if (this.reducedMotion) {
        this.pendingDroppedFlashClocksMs.length = 0;
      } else {
        let dropWrite = 0;
        for (let i = 0; i < this.pendingDroppedFlashClocksMs.length; i++) {
          const dropClock = this.pendingDroppedFlashClocksMs[i]!;
          if (dropClock <= this.elapsedClockMs + TIME_EPSILON_MS) {
            this.recordImpactFlashClock(null, dropClock);
          } else {
            this.pendingDroppedFlashClocksMs[dropWrite] = dropClock;
            dropWrite += 1;
          }
        }
        this.pendingDroppedFlashClocksMs.length = dropWrite;
      }
    }
    if (this.pendingDroppedGlobalFlashClocksMs.length > 0) {
      if (this.reducedMotion) {
        this.pendingDroppedGlobalFlashClocksMs.length = 0;
      } else {
        let dropGlobalWrite = 0;
        for (let i = 0; i < this.pendingDroppedGlobalFlashClocksMs.length; i++) {
          const dropClock = this.pendingDroppedGlobalFlashClocksMs[i]!;
          if (dropClock <= this.elapsedClockMs + TIME_EPSILON_MS) {
            this.recordGlobalFlashClock(dropClock);
          } else {
            this.pendingDroppedGlobalFlashClocksMs[dropGlobalWrite] = dropClock;
            dropGlobalWrite += 1;
          }
        }
        this.pendingDroppedGlobalFlashClocksMs.length = dropGlobalWrite;
      }
    }
    this.frameFreezeStarts.length = 0;
    this.frameFreezeEnds.length = 0;

    let nextHitstopRemainingMs = 0;

    if (this.reducedMotion) {
      this.hitstopRemainingMs = 0;
      this.pendingHitstops.length = 0;
    } else {
      // 1. Account for already-active hitstop spanning [0, hitstopRemainingMs] in this frame.
      if (this.hitstopRemainingMs > TIME_EPSILON_MS) {
        const remainingAfterFrame = this.hitstopRemainingMs - realDtMs;
        if (remainingAfterFrame > nextHitstopRemainingMs) {
          nextHitstopRemainingMs = remainingAfterFrame;
        }
        const consumed = Math.min(this.hitstopRemainingMs, realDtMs);
        if (consumed > TIME_EPSILON_MS) {
          this.frameFreezeStarts.push(0);
          this.frameFreezeEnds.push(consumed);
        }
      }

      // 2. Advance pending delayed hitstops BEFORE computing simDtMs so any delayed beat
      //    landing on or before realDtMs freezes its own beat immediately on the crossing frame.
      //    2a. Cross-beat (non-synced) delayed hitstops count down in wall-clock realDtMs.
      if (this.pendingHitstops.length > 0) {
        let hasSyncedPending = false;
        for (let i = 0; i < this.pendingHitstops.length; i++) {
          const pending = this.pendingHitstops[i];
          if (pending === undefined) {
            continue;
          }
          if (pending.syncWithHitstop) {
            hasSyncedPending = true;
            continue;
          }
          const triggerTau = pending.delayRemainingMs;
          pending.delayRemainingMs -= realDtMs;
          if (pending.delayRemainingMs <= TIME_EPSILON_MS) {
            const startTau = clamp(triggerTau, 0, realDtMs);
            const endTau = startTau + pending.durationMs;
            const remainingAfterFrame = endTau - realDtMs;
            if (remainingAfterFrame > nextHitstopRemainingMs) {
              nextHitstopRemainingMs = remainingAfterFrame;
            }
            const freezeEnd = Math.min(endTau, realDtMs);
            if (freezeEnd > startTau + TIME_EPSILON_MS) {
              this.frameFreezeStarts.push(startTau);
              this.frameFreezeEnds.push(freezeEnd);
            }
          }
        }

        // 2b. Intra-beat (synced) delayed hitstops count down strictly in unfrozen sim time
        //     so follow-up multi-hit crits never prematurely trigger during Hit #0's hitstop.
        if (hasSyncedPending) {
          this.normalizeFrameFreezeIntervals();
          for (;;) {
            const availUnfrozenMs = this.computeUnfrozenDurationMs(0, realDtMs);
            let earliestIdx = -1;
            let earliestDelay = Number.POSITIVE_INFINITY;
            for (let i = 0; i < this.pendingHitstops.length; i++) {
              const pending = this.pendingHitstops[i];
              if (
                pending !== undefined &&
                pending.syncWithHitstop &&
                pending.delayRemainingMs > TIME_EPSILON_MS &&
                pending.delayRemainingMs <= availUnfrozenMs + TIME_EPSILON_MS &&
                pending.delayRemainingMs < earliestDelay
              ) {
                earliestDelay = pending.delayRemainingMs;
                earliestIdx = i;
              }
            }
            if (earliestIdx < 0) {
              break;
            }
            const fired = this.pendingHitstops[earliestIdx]!;
            const startTau = this.findRealOffsetForUnfrozenMs(fired.delayRemainingMs, realDtMs);
            fired.delayRemainingMs = 0;
            const endTau = startTau + fired.durationMs;
            const remainingAfterFrame = endTau - realDtMs;
            if (remainingAfterFrame > nextHitstopRemainingMs) {
              nextHitstopRemainingMs = remainingAfterFrame;
            }
            const freezeEnd = Math.min(endTau, realDtMs);
            if (freezeEnd > startTau + TIME_EPSILON_MS) {
              this.frameFreezeStarts.push(startTau);
              this.frameFreezeEnds.push(freezeEnd);
              this.normalizeFrameFreezeIntervals();
            }
          }

          const finalSyncedUnfrozenMs = this.computeUnfrozenDurationMs(0, realDtMs);
          for (let i = 0; i < this.pendingHitstops.length; i++) {
            const pending = this.pendingHitstops[i];
            if (
              pending !== undefined &&
              pending.syncWithHitstop &&
              pending.delayRemainingMs > TIME_EPSILON_MS
            ) {
              pending.delayRemainingMs -= finalSyncedUnfrozenMs;
            }
          }
        }

        compactInPlace(this.pendingHitstops, isPendingHitstopActive);
      }
    }

    this.hitstopRemainingMs =
      nextHitstopRemainingMs < TIME_EPSILON_MS ? 0 : nextHitstopRemainingMs;
    this.normalizeFrameFreezeIntervals();
    const simDtMs = this.computeUnfrozenDurationMs(0, realDtMs);

    this.advanceHitFlashes(realDtMs, simDtMs, frameStartClockMs);
    if (this.reducedMotion) {
      this.shakes.length = 0;
    } else {
      this.advanceTimedList(this.shakes, realDtMs);
    }
    this.advanceCallouts(realDtMs);
    if (this.calloutBudgetDirty) {
      this.enforceVisibleCalloutBudget();
    }
    this.updatePendingBindClears(realDtMs);
    this.updateUnitMotions(realDtMs, simDtMs);
    this.updateStageEffects(realDtMs, simDtMs, frameStartClockMs);
    this.updateParticles(realDtMs, simDtMs);
  }

  public skipBossIntro(): void {
    compactInPlace(this.stageEffects, isNotBossIntro);
  }

  private static readonly MAX_CONSECUTIVE_OFFSCREEN_FAILURES = 5;
  private bossVignetteCache: { canvas: HTMLCanvasElement; w: number; h: number } | null = null;
  private vignetteOffscreenFactory: object | null = null;
  private vignetteOffscreenFailures = 0;

  private recordVignetteOffscreenFailure(latchImmediately: boolean): void {
    this.vignetteOffscreenFailures = latchImmediately
      ? BattleVfxDirector.MAX_CONSECUTIVE_OFFSCREEN_FAILURES
      : this.vignetteOffscreenFailures + 1;
  }

  /**
   * Pre-allocates and rasterizes the static boss-intro vignette offscreen canvas
   * ahead of combat so entering a boss battle never hitches mid-frame.
   */
  public prewarm(width = 1280, height = 720): void {
    this.ensureBossVignetteCache(width, height, true);
  }

  private ensureBossVignetteCache(width: number, height: number, latchOnFirstFailure = false): void {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      return;
    }
    let doc: Document;
    let factory: unknown;
    try {
      if (typeof document !== 'object' || document === null) {
        return;
      }
      doc = document;
      factory = doc.createElement;
    } catch {
      return;
    }
    if (typeof factory !== 'function') {
      return;
    }
    const clampedWidth = Math.min(MAX_BOSS_VIGNETTE_DIMENSION, Math.max(1, Math.floor(width)));
    const clampedHeight = Math.min(MAX_BOSS_VIGNETTE_DIMENSION, Math.max(1, Math.floor(height)));
    if (
      this.bossVignetteCache !== null &&
      this.bossVignetteCache.w === clampedWidth &&
      this.bossVignetteCache.h === clampedHeight
    ) {
      return;
    }
    if (this.vignetteOffscreenFactory !== factory) {
      this.vignetteOffscreenFactory = factory;
      this.vignetteOffscreenFailures = 0;
    }
    if (
      this.bossVignetteCache === null &&
      this.vignetteOffscreenFailures >= BattleVfxDirector.MAX_CONSECUTIVE_OFFSCREEN_FAILURES
    ) {
      return;
    }
    const prevCache = this.bossVignetteCache;
    let off: HTMLCanvasElement | null = prevCache?.canvas ?? null;
    if (off === null) {
      try {
        off = Reflect.apply(
          factory as (tagName: string) => HTMLCanvasElement,
          doc,
          ['canvas'],
        );
      } catch {
        this.bossVignetteCache = null;
        this.recordVignetteOffscreenFailure(latchOnFirstFailure);
        return;
      }
    }
    if (!off || typeof off !== 'object' || typeof off.getContext !== 'function') {
      this.bossVignetteCache = null;
      this.recordVignetteOffscreenFailure(latchOnFirstFailure);
      zeroCanvasSafe(off);
      if (prevCache !== null && prevCache.canvas !== off) {
        zeroCanvasSafe(prevCache.canvas);
      }
      return;
    }
    // Detach cache immediately BEFORE mutating canvas dimensions so any throw/failure never leaves stale metadata.
    this.bossVignetteCache = null;
    try {
      off.width = clampedWidth;
      off.height = clampedHeight;
    } catch {
      this.recordVignetteOffscreenFailure(latchOnFirstFailure);
      zeroCanvasSafe(off);
      return;
    }
    let offCtx: CanvasRenderingContext2D | null = null;
    try {
      offCtx = off.getContext('2d');
    } catch {
      offCtx = null;
    }
    if (offCtx) {
      try {
        const createGrad = offCtx.createRadialGradient;
        const fillRect = offCtx.fillRect;
        if (typeof createGrad === 'function' && typeof fillRect === 'function') {
          const cx = clampedWidth * 0.5;
          const cy = clampedHeight * 0.5;
          const innerR = Math.min(clampedWidth, clampedHeight) * 0.24;
          const outerR = Math.hypot(cx, cy);
          const grad = createGrad.call(offCtx, cx, cy, innerR, cx, cy, outerR) as
            | CanvasGradient
            | null
            | undefined;
          if (grad != null) {
            const addColorStop = grad.addColorStop;
            if (typeof addColorStop === 'function') {
              addColorStop.call(grad, 0, withAlpha(PALETTE.bgAbyss, 0));
              addColorStop.call(grad, 1, withAlpha(PALETTE.bgAbyss, 0.72));
              const clearRect = offCtx.clearRect;
              if (typeof clearRect === 'function') {
                clearRect.call(offCtx, 0, 0, clampedWidth, clampedHeight);
              }
              offCtx.fillStyle = grad;
              fillRect.call(offCtx, 0, 0, clampedWidth, clampedHeight);
              this.bossVignetteCache = { canvas: off, w: clampedWidth, h: clampedHeight };
              return;
            }
          }
        }
      } catch {
        // Degrade cleanly on restricted/mock offscreen Canvas2D contexts.
      }
    }
    this.recordVignetteOffscreenFailure(latchOnFirstFailure);
    zeroCanvasSafe(off);
    this.bossVignetteCache = null;
  }

  public clear(releaseCaches = false): void {
    this.bossHudActive = false;
    this.hasRelicSynergyHudBounds = false;
    this.elapsedClockMs = 0;
    this.lastShownGlobalFlashClockMs = Number.NEGATIVE_INFINITY;
    this.globalFlashBeatAnchorMs = Number.NEGATIVE_INFINITY;
    this.lastShownImpactFlashClockMs = Number.NEGATIVE_INFINITY;
    this.lastShownImpactFlashByTargetMs.clear();
    this.lastShownUnitHitFlashMs.clear();
    this.pendingExternalFlashClocksMs.length = 0;
    this.pendingDroppedFlashClocksMs.length = 0;
    this.pendingDroppedGlobalFlashClocksMs.length = 0;
    this.hitstopRemainingMs = 0;
    this.pendingHitstops.length = 0;
    this.frameFreezeStarts.length = 0;
    this.frameFreezeEnds.length = 0;
    this.pendingBindClearTimers.length = 0;
    this.stageEffects.length = 0;
    this.callouts.length = 0;
    this.calloutDrawBatch.ctxToken = 0;
    this.nextCalloutSeq = 0;
    this.calloutBudgetDirty = false;
    this.calloutSweepState.cachedCount = 0;
    this.shakes.length = 0;
    this.unitMotions.length = 0;
    this.hitFlashes.length = 0;
    if (releaseCaches) {
      this.vignetteOffscreenFactory = null;
      this.vignetteOffscreenFailures = 0;
      if (this.bossVignetteCache !== null) {
        const prevVignette = this.bossVignetteCache;
        this.bossVignetteCache = null;
        zeroCanvasSafe(prevVignette.canvas);
      }
    }

    for (let i = 0; i < this.particleCapacity; i++) {
      const slot = this.particles[i];
      if (slot !== undefined) {
        slot.active = false;
        slot.ageMs = 0;
        slot.suppressCoreFlare = false;
        slot.syncDelayWithHitstop = false;
        slot.isLevelUpMote = false;
      }
    }
    this.activeParticleCount = 0;
    this.particleCursor = 0;
  }

  public getHitstopRemainingMs(): number {
    return this.hitstopRemainingMs;
  }

  public getCameraOffsetInto(out: { x: number; y: number }): { x: number; y: number } {
    let finalX = 0;
    let finalY = 0;

    if (this.shakes.length > 0 && !this.reducedMotion) {
      const calmRecoilOnly = this.isReducedStimulus();
      let rawX = 0;
      let rawY = 0;

      for (let i = 0; i < this.shakes.length; i++) {
        const shake = this.shakes[i];
        if (shake === undefined || shake.ageMs < 0 || shake.ageMs >= shake.durationMs) {
          continue;
        }
        const progress = clamp(shake.ageMs / shake.durationMs, 0, 1);
        const decay = (1 - progress) * (1 - progress);
        const amp = shake.amplitude * decay;
        if (calmRecoilOnly) {
          // Under OS reducedStimulus (default full mode), eliminate 14-22Hz oscillatory jitter:
          // emit only a gentle monotonic damped settle (0 < offset < 0.5x full, <= ~1.15px at shield_break amp=8).
          const calmAmp = amp * OS_REDUCED_STIMULUS_SHAKE_FACTOR;
          rawX += Math.cos(shake.phaseX) * calmAmp;
          rawY += Math.sin(shake.phaseY) * calmAmp;
        } else {
          rawX += Math.cos(shake.phaseX + shake.ageMs * shake.freqX) * amp;
          rawY += Math.sin(shake.phaseY + shake.ageMs * shake.freqY) * amp;
        }
      }

      // Smooth monotonic soft-saturation at +/-6px preserves strict break > crit > hit hierarchy
      // while honoring the photosensitivity displacement ceiling even when heavy shakes stack.
      const softX = MAX_CAMERA_OFFSET_PX * Math.tanh(rawX / MAX_CAMERA_OFFSET_PX);
      const softY = MAX_CAMERA_OFFSET_PX * Math.tanh(rawY / MAX_CAMERA_OFFSET_PX);
      finalX = softX === 0 ? 0 : softX;
      finalY = softY === 0 ? 0 : softY;
    }

    if (out != null && typeof out === 'object') {
      try {
        out.x = finalX;
        out.y = finalY;
        return out;
      } catch {
        // Fail closed on frozen, read-only, throwing-setter, or revoked-Proxy out objects.
      }
    }
    return { x: finalX, y: finalY };
  }

  public getCameraOffset(): Point2D {
    if (this.shakes.length === 0 || this.reducedMotion) {
      return ZERO_POINT;
    }
    return this.getCameraOffsetInto({ x: 0, y: 0 });
  }

  private computeUnitTransform(unitId: string, out: MutableUnitVfxTransform): boolean {
    const safeUnitId = normalizeUnitId(unitId);
    if (safeUnitId === null) {
      out.offsetX = 0;
      out.offsetY = 0;
      out.scaleX = 1;
      out.scaleY = 1;
      out.hitFlash = 0;
      out.alpha = 1;
      if (out.isFainting !== undefined) {
        delete out.isFainting;
      }
      return false;
    }

    let offsetX = 0;
    let offsetY = 0;
    let scaleX = 1;
    let scaleY = 1;
    let alpha = 1;
    let hitFlash = 0;
    let isFainting = false;
    let touched = false;

    if (!this.reducedMotion) {
      const flashScale = this.isReducedStimulus() ? OS_REDUCED_STIMULUS_FLASH_FACTOR : 1;
      for (let i = 0; i < this.hitFlashes.length; i++) {
        const flash = this.hitFlashes[i];
        if (
          flash !== undefined &&
          flash.unitId === safeUnitId &&
          flash.ageMs >= 0 &&
          flash.ageMs < flash.durationMs
        ) {
          const p = clamp(flash.ageMs / flash.durationMs, 0, 1);
          const val = (1 - p * 0.25) * flashScale;
          if (val > hitFlash) {
            hitFlash = val;
          }
          touched = true;
        }
      }
    }

    for (let i = 0; i < this.unitMotions.length; i++) {
      const m = this.unitMotions[i];
      if (m === undefined || m.unitId !== safeUnitId) {
        continue;
      }
      const holdMs = m.holdMs ?? 0;
      const activeTotalMs = m.durationMs + holdMs;
      if (m.kind === 'defeat_fade' && m.ageMs < m.delayMs + activeTotalMs) {
        isFainting = true;
        touched = true;
      }
      const activeAge = m.ageMs - m.delayMs;
      if (activeAge < 0 || activeAge >= activeTotalMs) {
        continue;
      }
      touched = true;
      const p = clamp(activeAge / m.durationMs, 0, 1);

      switch (m.kind) {
        case 'lunge': {
          const outRatio = LUNGE_OUT_MS / m.durationMs;
          let env: number;
          if (p <= outRatio) {
            // Immediate strike-contact snap on frame 0 so hitstop freezes the
            // attacker visibly engaged forward, then whips to peak with easeOutQuint.
            env = 0.55 + 0.45 * easeOutQuint(p / outRatio);
          } else {
            env = 1 - easeInOutCubic((p - outRatio) / (1 - outRatio));
          }
          offsetX += m.dirX * m.distance * env;
          offsetY += m.dirY * m.distance * env;
          scaleX *= 1 + 0.06 * env;
          scaleY *= 1 - 0.05 * env;
          break;
        }
        case 'recoil': {
          // Sharp impact kick with weighted cubic settle back to neutral stance.
          const peakRatio = 0.16;
          let env: number;
          if (p <= peakRatio) {
            env = 0.72 + 0.28 * easeOutCubic(p / peakRatio);
          } else {
            const ret = (p - peakRatio) / (1 - peakRatio);
            const u = 1 - ret;
            env = u * u * u;
          }
          offsetX += m.dirX * m.distance * env;
          offsetY += m.dirY * m.distance * env;
          scaleX *= 1 - 0.06 * env;
          scaleY *= 1 + 0.05 * env;
          break;
        }
        case 'miss_sidestep': {
          const env = Math.sin(Math.pow(p, 0.78) * Math.PI);
          offsetX += m.dirX * m.distance * env;
          offsetY += (m.dirY * m.distance - 4) * env;
          scaleX *= 1 - 0.04 * env;
          scaleY *= 1 + 0.03 * env;
          break;
        }
        case 'swap_retreat': {
          const e = easeInOutCubic(p);
          const arc = Math.sin(p * Math.PI);
          offsetX += m.dirX * m.distance * e;
          offsetY += m.dirY * m.distance * e - m.arcHeight * arc;
          const sc = 1 - 0.22 * e;
          scaleX *= sc;
          scaleY *= sc;
          alpha *= 1 - 0.16 * arc;
          break;
        }
        case 'swap_enter': {
          const e = easeOutQuint(p);
          const remaining = 1 - e;
          const arc = Math.sin(p * Math.PI);
          offsetX += m.dirX * m.distance * remaining;
          offsetY += m.dirY * m.distance * remaining - m.arcHeight * arc;
          const sc = 0.78 + 0.22 * e;
          scaleX *= sc;
          scaleY *= sc;
          alpha *= 0.85 + 0.15 * e;
          break;
        }
        case 'bind_tremor': {
          const rs = !this.reducedMotion && this.isReducedStimulus();
          if (rs) {
            // Smooth <2Hz single gentle settle breath (zero high-frequency tremor oscillation)
            const settle = Math.sin(p * Math.PI);
            const sign = Math.cos(m.seedPhase) >= 0 ? 1 : -1;
            const amp = m.distance * OS_REDUCED_STIMULUS_TREMOR_AMP_FACTOR;
            offsetX += sign * settle * amp;
            offsetY += settle * amp * 0.4;
          } else if (!this.reducedMotion) {
            const amp = m.distance;
            offsetX += Math.cos(m.seedPhase + activeAge * 0.095) * amp;
            offsetY += Math.sin(m.seedPhase * 1.7 + activeAge * 0.115) * amp * 0.7;
          }
          break;
        }
        case 'bind_dissolve': {
          // 0..430ms: dissolve smoothly to alpha=0, scale=0.25; 430..880ms: hold dissolved cleanly through battle outro
          const dissolveP = clamp(activeAge / VFX_TIMING_MS.bindSuccessTotal, 0, 1);
          const e = easeInOutCubic(dissolveP);
          const sc = 1 - 0.75 * e;
          scaleX *= sc;
          scaleY *= sc;
          offsetY -= m.distance * e;
          alpha *= 1 - e;
          break;
        }
        case 'rage_surge': {
          const env = Math.sin(Math.pow(p, 0.82) * Math.PI);
          const sc = 1 + 0.08 * env;
          scaleX *= sc;
          scaleY *= sc;
          const rs = !this.reducedMotion && this.isReducedStimulus();
          if (rs) {
            // Single smooth <2Hz settle lean without high-frequency oscillation
            const sign = Math.cos(m.seedPhase) >= 0 ? 1 : -1;
            offsetX += sign * m.distance * env * OS_REDUCED_STIMULUS_TREMOR_AMP_FACTOR;
          } else if (!this.reducedMotion) {
            offsetX += Math.cos(m.seedPhase + activeAge * 0.12) * m.distance * env;
          }
          break;
        }
        case 'heal_lift': {
          const env = Math.sin(Math.pow(p, 0.85) * Math.PI);
          offsetY -= m.distance * env;
          scaleY *= 1 + 0.03 * env;
          break;
        }
        case 'defeat_fade': {
          // 0..380ms: 0..16% sharp knock shudder, 16..100% weighted collapse + smooth ash fade-out to 0.22;
          // 380..900ms: hold terminal collapsed pose (offsetY: +27, scaleX: 0.86, scaleY: 0.68, alpha: 0.22)
          const collapseP = clamp(activeAge / DEFEAT_COLLAPSE_MS, 0, 1);
          const rs = !this.reducedMotion && this.isReducedStimulus();
          if (collapseP < 0.16) {
            const sp = collapseP / 0.16;
            if (rs) {
              // Single smooth non-oscillating knock-settle without back-and-forth shudder
              const sign = Math.sin(m.seedPhase) >= 0 ? 1 : -1;
              offsetX +=
                sign * Math.sin(sp * Math.PI) * 6.5 * OS_REDUCED_STIMULUS_TREMOR_AMP_FACTOR;
            } else if (!this.reducedMotion) {
              offsetX += Math.sin(m.seedPhase + sp * Math.PI * 5) * 6.5 * (1 - sp * 0.35);
            }
            offsetY += 3 * sp;
            scaleY *= 1 - 0.06 * sp;
          } else {
            const fp = clamp((collapseP - 0.16) / 0.84, 0, 1);
            const sink = fp * fp;
            offsetY += 3 + m.distance * sink;
            scaleX *= 1 - 0.14 * sink;
            scaleY *= 0.94 - 0.26 * sink;
            alpha *= 1 - 0.78 * easeInOutQuad(fp);
          }
          break;
        }
        default:
          assertNever(m.kind);
      }
    }

    if (!touched) {
      out.offsetX = 0;
      out.offsetY = 0;
      out.scaleX = 1;
      out.scaleY = 1;
      out.hitFlash = 0;
      out.alpha = 1;
      if (out.isFainting !== undefined) {
        delete out.isFainting;
      }
      return false;
    }

    out.offsetX = offsetX;
    out.offsetY = offsetY;
    out.scaleX = scaleX;
    out.scaleY = scaleY;
    out.hitFlash = clamp(hitFlash, 0, 1);
    out.alpha = clamp(alpha, 0, 1);
    if (isFainting) {
      out.isFainting = true;
    } else if (out.isFainting !== undefined) {
      delete out.isFainting;
    }
    return true;
  }

  public getUnitTransformInto(
    unitId: string,
    out: MutableUnitVfxTransform,
  ): UnitVfxTransform {
    if (out != null && typeof out === 'object') {
      try {
        this.computeUnitTransform(unitId, out);
        return out;
      } catch {
        // Fail closed on frozen, read-only, throwing-setter, or revoked-Proxy out objects.
      }
    }
    return this.getUnitTransform(unitId);
  }

  public getUnitTransform(unitId: string): UnitVfxTransform {
    const safeUnitId = normalizeUnitId(unitId);
    if (safeUnitId === null) {
      return IDENTITY_TRANSFORM;
    }
    const scratch = this.transformScratch;
    if (!this.computeUnitTransform(safeUnitId, scratch)) {
      return IDENTITY_TRANSFORM;
    }
    return {
      offsetX: scratch.offsetX,
      offsetY: scratch.offsetY,
      scaleX: scratch.scaleX,
      scaleY: scratch.scaleY,
      hitFlash: scratch.hitFlash,
      alpha: scratch.alpha,
      ...(scratch.isFainting === true ? { isFainting: true } : {}),
    };
  }

  /**
   * Triggers a crisp shudder -> collapse -> ash fade-out animation when a combatant faints.
   */
  public triggerUnitDefeat(
    unitId: string,
    pos: Point2D,
    delayMs = 0,
    options?: { readonly element?: ElementId; readonly isBoss?: boolean },
  ): void {
    const safeUnitId = normalizeUnitId(unitId);
    if (safeUnitId === null) {
      return;
    }
    let isBoss = false;
    let rawElement: unknown;
    if (options != null) {
      if (typeof options !== 'object' && typeof options !== 'function') {
        return;
      }
      try {
        isBoss = options.isBoss === true;
        rawElement = options.element;
      } catch {
        return;
      }
    }
    const safeDelay = typeof delayMs === 'number' && Number.isFinite(delayMs) ? clamp(delayMs, 0, 800) : 0;
    const element: ElementId | null = isValidElementId(rawElement) ? rawElement : null;
    const safePos = readFinitePointSafe(pos);
    const posSeedX = safePos !== undefined ? Math.round(safePos.x) : 0;
    const rng = createVisualRng(hashVisualSeedBounded(`defeat:${safeUnitId}:${posSeedX}`));
    this.pushUnitMotion({
      unitId: safeUnitId,
      kind: 'defeat_fade',
      ageMs: 0,
      durationMs: DEFEAT_COLLAPSE_MS,
      delayMs: safeDelay,
      holdMs: DEFEAT_HOLD_MS,
      dirX: 0,
      dirY: 1,
      distance: 24,
      arcHeight: 0,
      seedPhase: rng() * Math.PI * 2,
      freezeDuringHitstop: true,
    });
    if (safePos !== undefined) {
      const startAge = safeDelay > 0 ? -safeDelay : 0;
      const primaryColor = element !== null ? ELEMENT_COLORS[element] : PALETTE.jadeBright;
      const secondaryColor = PALETTE.amberBright;
      const rowScale = targetRowScale(safePos);
      this.pushStageEffect({
        kind: 'defeat_ring',
        ageMs: startAge,
        durationMs: 440,
        freezeDuringHitstop: true,
        x: safePos.x,
        y: safePos.y,
        sourceX: safePos.x,
        sourceY: safePos.y,
        auxX: 0,
        auxY: 0,
        color: primaryColor,
        secondaryColor,
        angle: rng() * Math.PI * 2,
        scale: (isBoss ? 1.24 : 1) * rowScale,
        seedPhase: rng() * Math.PI * 2,
        bindChancePct: 0,
        targetId: safeUnitId,
        label: '',
        isHeavy: true,
        element,
        isBackRow: isBackRowX(safePos.x),
        isBoss,
      });
      const defeatCount = this.resolveParticleBurstCount(10);
      const defeatDenom = Math.max(1, defeatCount - 1);
      for (let i = 0; i < defeatCount; i++) {
        const slot = this.acquireParticleSlot();
        if (!slot) break;
        const spreadX = (((i / defeatDenom) - 0.5) * 64 + (rng() - 0.5) * 10) * rowScale;
        slot.kind = i % 2 === 0 ? 'shard' : 'ink_drop';
        slot.ageMs = startAge;
        slot.durationMs = 440;
        slot.x = safePos.x + spreadX;
        slot.y = safePos.y + 8 * rowScale + (rng() - 0.5) * 26 * rowScale;
        slot.vx = (rng() - 0.5) * 32 * rowScale;
        slot.vy = -(44 + rng() * 68) * rowScale;
        slot.ay = -26 * rowScale;
        slot.drag = 1.6;
        slot.size = (4.0 + rng() * 3.0) * rowScale;
        slot.angle = rng() * Math.PI * 2;
        slot.spin = (rng() - 0.5) * 4.5;
        slot.color =
          i % 3 === 0 ? primaryColor : i % 3 === 1 ? PALETTE.amberBright : PALETTE.textMuted;
        slot.accentColor = PALETTE.inkDeep;
        slot.alpha = 0.92;
        slot.freezeDuringHitstop = true;
        slot.syncDelayWithHitstop = safeDelay > 0 && safeDelay < INTRA_BEAT_HITSTOP_SYNC_MAX_DELAY_MS;
      }
    }
  }

  /**
   * Triggers boss charge-interrupt feedback: heavy stagger recoil motion on the boss slot,
   * amber/warm-ivory interrupt shockwave ring, break-grade hitstop, damped camera shake,
   * and shatter shards — strictly governed by `<3Hz` flash-rate & reducedMotion/reducedStimulus rules.
   */
  public triggerBossChargeInterrupt(
    bossUid: string,
    pos: Point2D = BATTLE_STAGE_SLOTS.foeFront,
    delayMs = 0,
    options?: BossChargeInterruptOptions,
  ): void {
    const safeBossUid = normalizeUnitId(bossUid);
    if (safeBossUid === null) {
      return;
    }
    let rawElement: unknown;
    let rawSelfDamage: unknown;
    let rawSeed: unknown;
    let rawLabel: unknown;
    if (options != null) {
      if (typeof options !== 'object' && typeof options !== 'function') {
        return;
      }
      try {
        rawElement = options.element;
        rawSelfDamage = options.selfDamage;
        rawSeed = options.seed;
        rawLabel = options.label;
      } catch {
        return;
      }
    }
    const safePos: Point2D = readFinitePointSafe(pos) ?? BATTLE_STAGE_SLOTS.foeFront;
    const safeDelay = typeof delayMs === 'number' && Number.isFinite(delayMs) ? clamp(delayMs, 0, 800) : 0;
    const startAge = safeDelay > 0 ? -safeDelay : 0;
    const safeElement: ElementId | null = isValidElementId(rawElement)
      ? rawElement
      : null;
    const safeSelfDamage =
      typeof rawSelfDamage === 'number' && Number.isFinite(rawSelfDamage) && rawSelfDamage > 0
        ? rawSelfDamage
        : 0;
    const seedTag =
      typeof rawSeed === 'number' && Number.isFinite(rawSeed)
        ? String(Math.floor(rawSeed))
        : '0';
    const customLabel = typeof rawLabel === 'string' ? normalizeEventLabel(rawLabel) : '';
    const rng = createVisualRng(
      hashVisualSeedBounded(
        `boss_interrupt:${safeBossUid}:${Math.round(safePos.x)}:${Math.round(safePos.y)}:${seedTag}`,
      ),
    );
    const dir = normalizeDirection(
      BATTLE_STAGE_SLOTS.allyFront.x,
      BATTLE_STAGE_SLOTS.allyFront.y,
      safePos.x,
      safePos.y,
    );
    const rm = this.reducedMotion;
    const calm = rm || this.isReducedStimulus();
    const effectiveFlashDelay = this.resolveSyncedFlashDelayMs(safeDelay);
    const effectiveFlashStartAge = effectiveFlashDelay > 0 ? -effectiveFlashDelay : 0;
    const deferReproject = !calm || !this.hasSyncedPendingImpactFlash(safeBossUid);

    if (!rm) {
      this.scheduleHitstop(VFX_TIMING_MS.hitstopBreak, safeDelay, deferReproject);
      this.addCameraShake(7.2, 220, rng, safeDelay);
      this.setUnitHitFlash(
        safeBossUid,
        VFX_TIMING_MS.hitFlash,
        effectiveFlashDelay,
        safeDelay,
        safePos.x,
        safePos.y,
        null,
        safePos.x,
        safePos.y,
      );
    }

    this.pushUnitMotion({
      unitId: safeBossUid,
      kind: 'recoil',
      ageMs: 0,
      durationMs: rm ? RECOIL_TOTAL_MS : 220,
      delayMs: safeDelay,
      dirX: dir.x,
      dirY: dir.y,
      distance: rm ? 12 : safeSelfDamage > 0 ? 24 : 22,
      arcHeight: 0,
      seedPhase: 0,
      freezeDuringHitstop: true,
    });

    const rowScale = targetRowScale(safePos);
    const backRow = isBackRowX(safePos.x);
    const secondaryColor =
      safeElement !== null ? ELEMENT_COLORS[safeElement] : PALETTE.amberPrimary;
    const flashAllowed =
      !calm &&
      this.isImpactFlashAllowedAt(safePos.x, safePos.y, safeBossUid, effectiveFlashStartAge, startAge);
    const suppressCoreFlare = calm || !flashAllowed;

    this.pushStageEffect({
      kind: 'boss_interrupt_ring',
      ageMs: startAge,
      durationMs: 420,
      freezeDuringHitstop: true,
      x: safePos.x,
      y: safePos.y,
      sourceX: safePos.x,
      sourceY: safePos.y,
      auxX: dir.x,
      auxY: dir.y,
      color: PALETTE.amberBright,
      secondaryColor,
      angle: rng() * Math.PI * 2,
      scale: 1.15 * rowScale,
      seedPhase: rng() * Math.PI * 2,
      bindChancePct: 0,
      targetId: safeBossUid,
      label: '',
      isHeavy: true,
      element: safeElement,
      isBackRow: backRow,
      isBoss: true,
      suppressCoreFlare,
    });

    if (flashAllowed) {
      this.pushStageEffect({
        kind: 'impact_flash',
        ageMs: effectiveFlashStartAge,
        rawDelayMs: safeDelay,
        syncDelayWithHitstop: safeDelay > 0 && safeDelay < INTRA_BEAT_HITSTOP_SYNC_MAX_DELAY_MS,
        durationMs: 145,
        freezeDuringHitstop: false,
        x: safePos.x,
        y: safePos.y,
        sourceX: safePos.x,
        sourceY: safePos.y,
        auxX: dir.x,
        auxY: dir.y,
        color: PALETTE.amberBright,
        secondaryColor,
        angle: rng() * Math.PI * 2,
        scale: 1.45 * rowScale,
        seedPhase: rng() * Math.PI * 2,
        bindChancePct: 0,
        targetId: safeBossUid,
        label: '',
        isHeavy: true,
        element: safeElement,
        isBackRow: backRow,
        isBoss: true,
      });
    }

    const shardCount = this.resolveParticleBurstCount(14);
    const syncParticleDelay =
      safeDelay > 0 && safeDelay < INTRA_BEAT_HITSTOP_SYNC_MAX_DELAY_MS;
    for (let i = 0; i < shardCount; i++) {
      const slot = this.acquireParticleSlot();
      if (!slot) break;
      const angle = (i / Math.max(1, shardCount)) * Math.PI * 2 + (rng() - 0.5) * 0.24;
      const speed = (130 + rng() * 210) * rowScale;
      slot.kind = i % 3 === 0 ? 'diamond' : 'shard';
      slot.ageMs = startAge;
      slot.durationMs = 400;
      slot.x = safePos.x + Math.cos(angle) * (18 + rng() * 18) * rowScale;
      slot.y = safePos.y + Math.sin(angle) * (18 + rng() * 18) * rowScale;
      slot.vx = Math.cos(angle) * speed;
      slot.vy = Math.sin(angle) * speed - 32;
      slot.ay = 210;
      slot.drag = 2.4;
      slot.size = (5.0 + rng() * 4.0) * rowScale;
      slot.angle = angle;
      slot.spin = (rng() - 0.5) * 10;
      slot.color =
        i % 4 === 0
          ? suppressCoreFlare
            ? PALETTE.amberPrimary
            : WARM_IVORY_GLOW
          : i % 2 === 0
            ? PALETTE.amberBright
            : secondaryColor;
      slot.accentColor = PALETTE.inkDeep;
      slot.alpha = suppressCoreFlare ? 0.65 : 1;
      slot.freezeDuringHitstop = true;
      slot.suppressCoreFlare = suppressCoreFlare;
      slot.syncDelayWithHitstop = syncParticleDelay;
    }

    if (!rm && deferReproject) {
      this.reprojectSyncedPendingFlashes();
    }

    if (customLabel.length > 0) {
      this.spawnCallout(
        safePos.x,
        safePos.y + BATTLE_FIXED_ANCHORS.calloutOffsetY - 4,
        customLabel,
        26,
        PALETTE.amberBright,
        safeElement,
        false,
        rng,
        safeBossUid,
        'major',
        undefined,
        safeDelay,
        {
          category: 'break',
          priority: 5,
          numericTotal: null,
          damageKind: null,
          effectiveness: null,
        },
      );
    }
  }

  /**
   * Triggers a ceremonial party level-up ascension plinth, flanking golden-jade columns,
   * rising diamond motes, and level/stat banner callouts.
   */
  public triggerLevelUp(
    newLevel: number,
    anchorPos: Point2D = BATTLE_STAGE_SLOTS.allyFront,
    statsNote = '气血+3 · 攻+1 · 防+1',
    delayMs = 0,
  ): void {
    const safeLevel = typeof newLevel === 'number' && Number.isFinite(newLevel) ? Math.max(1, Math.round(newLevel)) : 1;
    const safeAnchor: Point2D = readFinitePointSafe(anchorPos) ?? BATTLE_STAGE_SLOTS.allyFront;
    const safeDelay = typeof delayMs === 'number' && Number.isFinite(delayMs) ? clamp(delayMs, 0, 800) : 0;
    const startAge = safeDelay > 0 ? -safeDelay : 0;
    const rng = createVisualRng(
      hashVisualSeedBounded(`level_up:${safeLevel}:${Math.round(safeAnchor.x)}:${Math.round(safeAnchor.y)}`),
    );

    // Preserve <3Hz flash reservation for any replaced unshown delayed level_up
    if (!this.isReducedStimulus()) {
      for (let i = 0; i < this.stageEffects.length; i++) {
        const fx = this.stageEffects[i];
        if (
          fx !== undefined &&
          fx.kind === 'level_up' &&
          fx.ageMs < 0 &&
          fx.suppressCoreFlare !== true
        ) {
          this.recordPendingDroppedGlobalFlashClock(this.elapsedClockMs - fx.ageMs);
        }
      }
    }

    // Replace any prior active/queued level_up effect, motes, & callouts so repeated calls never double-stack beams, 28 motes, or stale banners
    if (this.activeParticleCount > 0) {
      for (let i = 0; i < this.particleCapacity; i++) {
        const p = this.particles[i];
        if (p !== undefined && p.active && p.isLevelUpMote) {
          p.active = false;
          p.ageMs = 0;
          p.suppressCoreFlare = false;
          p.syncDelayWithHitstop = false;
          p.isLevelUpMote = false;
          this.activeParticleCount--;
        }
      }
      if (this.activeParticleCount < 0) {
        this.activeParticleCount = 0;
      }
    }
    compactInPlace(this.stageEffects, isNotLevelUp);
    const prevCalloutCount = this.callouts.length;
    compactInPlace(this.callouts, isNotLevelUpCallout);
    if (this.callouts.length !== prevCalloutCount) {
      this.calloutBudgetDirty = true;
    }

    const governorSuppressed = this.wouldExceedFlashRateAt(safeDelay);
    const flashAllowed =
      !this.isReducedStimulus() &&
      !this.reducedMotion &&
      !governorSuppressed;
    const suppressCoreFlare = !flashAllowed;

    this.pushStageEffect({
      kind: 'level_up',
      ageMs: startAge,
      durationMs: 1150,
      freezeDuringHitstop: false,
      x: safeAnchor.x,
      y: safeAnchor.y + 38,
      sourceX: safeAnchor.x,
      sourceY: safeAnchor.y,
      auxX: 0,
      auxY: 0,
      color: PALETTE.amberBright,
      secondaryColor: PALETTE.jadeBright,
      angle: rng() * Math.PI * 2,
      scale: 1,
      seedPhase: rng() * Math.PI * 2,
      bindChancePct: 0,
      targetId: null,
      label: `Lv.${safeLevel}`,
      isHeavy: true,
      suppressCoreFlare,
    });

    // 14 rising jade/amber/ivory diamond ascension motes within the 80-slot pool
    const moteCount = this.resolveParticleBurstCount(14);
    const moteDenom = Math.max(1, moteCount - 1);
    for (let i = 0; i < moteCount; i++) {
      const slot = this.acquireParticleSlot();
      if (!slot) break;
      const spreadX = ((i / moteDenom) - 0.5) * 84 + (rng() - 0.5) * 10;
      const isIvory = i % 3 === 2;
      slot.kind = 'diamond';
      slot.ageMs = startAge;
      slot.durationMs = 820 + Math.floor(rng() * 260);
      slot.x = safeAnchor.x + spreadX;
      slot.y = safeAnchor.y + 36 - rng() * 24;
      slot.vx = (rng() - 0.5) * 22;
      slot.vy = -(88 + rng() * 92);
      slot.ay = -28;
      slot.drag = 1.4;
      slot.size = 4.2 + rng() * 3.0;
      slot.angle = 0;
      slot.spin = (rng() - 0.5) * 3.2;
      slot.color =
        i % 3 === 0
          ? PALETTE.amberBright
          : i % 3 === 1
            ? PALETTE.jadeBright
            : suppressCoreFlare
              ? PALETTE.amberBright
              : WARM_IVORY_GLOW;
      slot.accentColor = isIvory && !suppressCoreFlare ? PALETTE.amberBright : PALETTE.inkDeep;
      slot.alpha = governorSuppressed ? 0.65 : 0.96;
      slot.freezeDuringHitstop = false;
      slot.suppressCoreFlare = suppressCoreFlare;
      slot.isLevelUpMote = true;
    }

    this.spawnCallout(
      safeAnchor.x,
      safeAnchor.y + BATTLE_FIXED_ANCHORS.calloutOffsetY - 68,
      `全队晋阶 · Lv.${safeLevel}`,
      22,
      PALETTE.amberBright,
      null,
      true,
      rng,
      null,
      'major',
      1150,
      safeDelay,
      {
        category: 'other',
        priority: 5,
        numericTotal: null,
        damageKind: null,
        effectiveness: null,
        isLevelUp: true,
      },
    );

    const trimmedNote = typeof statsNote === 'string' ? normalizeEventLabel(statsNote) : '';
    if (trimmedNote.length > 0) {
      this.spawnCallout(
        safeAnchor.x,
        safeAnchor.y + BATTLE_FIXED_ANCHORS.calloutOffsetY - 28,
        trimmedNote,
        14,
        PALETTE.textPrimary,
        null,
        false,
        rng,
        null,
        'minor',
        1050,
        safeDelay,
        {
          category: 'other',
          priority: 4,
          numericTotal: null,
          damageKind: null,
          effectiveness: null,
          isLevelUp: true,
        },
      );
    }
  }

  /**
   * Triggers a subtle enter/retreat glide on a single unit (e.g., when a living
   * back-row foe promotes into the front pedestal after the front foe faints).
   */
  public triggerUnitSwap(
    unitId: string,
    direction: 'in' | 'out',
    options?: {
      readonly fromPos?: Point2D;
      readonly toPos?: Point2D;
      readonly delayMs?: number;
    },
  ): void {
    const safeUnitId = normalizeUnitId(unitId);
    if (safeUnitId === null) {
      return;
    }
    let rawDelayMs: unknown;
    let fromPos: Point2D | undefined;
    let toPos: Point2D | undefined;
    if (options != null) {
      if (typeof options !== 'object' && typeof options !== 'function') {
        return;
      }
      try {
        rawDelayMs = options.delayMs;
        fromPos = readFinitePointSafe(options.fromPos);
        toPos = readFinitePointSafe(options.toPos);
      } catch {
        return;
      }
    }
    const safeDelay =
      typeof rawDelayMs === 'number' && Number.isFinite(rawDelayMs)
        ? clamp(rawDelayMs, 0, 800)
        : 0;

    let dirX: number;
    let dirY: number;
    let swapDist = 48;
    if (fromPos !== undefined && toPos !== undefined) {
      const dx = direction === 'in' ? fromPos.x - toPos.x : toPos.x - fromPos.x;
      const dy = direction === 'in' ? fromPos.y - toPos.y : toPos.y - fromPos.y;
      const rawDist = Math.hypot(dx, dy);
      if (rawDist > 4) {
        dirX = dx / rawDist;
        dirY = dy / rawDist;
        swapDist = clamp(rawDist * 0.45, 36, 72);
      } else {
        const fallback = normalizeDirection(0, 0, direction === 'in' ? 1 : -1, -0.25);
        dirX = fallback.x;
        dirY = fallback.y;
      }
    } else {
      const fallback = normalizeDirection(0, 0, direction === 'in' ? 1 : -1, -0.25);
      dirX = fallback.x;
      dirY = fallback.y;
    }

    this.pushUnitMotion({
      unitId: safeUnitId,
      kind: direction === 'in' ? 'swap_enter' : 'swap_retreat',
      ageMs: 0,
      durationMs: direction === 'in' ? SWAP_ENTER_MS : SWAP_RETREAT_MS,
      delayMs: safeDelay,
      dirX,
      dirY,
      distance: swapDist,
      arcHeight: direction === 'in' ? 16 : 20,
      seedPhase: 0,
      freezeDuringHitstop: false,
    });
  }

  /**
   * Clears superseded pending hitstops and unshown delayed effects/particles/shakes/hitFlashes/motions/callouts
   * (`ageMs < 0` or `ageMs < delayMs`), and fast-fades already-visible prior-turn callouts (`ageMs >= 0`)
   * when a new turn step dispatches, preventing cross-turn leakage or false coalescing.
   */
  public beginTurnStep(): void {
    this.pendingHitstops.length = 0;
    this.pendingBindClearTimers.length = 0;
    if (this.pendingExternalFlashClocksMs.length > 0) {
      let extWrite = 0;
      for (let i = 0; i < this.pendingExternalFlashClocksMs.length; i++) {
        const extClock = this.pendingExternalFlashClocksMs[i]!;
        if (extClock > this.elapsedClockMs + TIME_EPSILON_MS) {
          this.pendingExternalFlashClocksMs[extWrite] = extClock;
          extWrite += 1;
        }
      }
      this.pendingExternalFlashClocksMs.length = extWrite;
    }
    this.pendingDroppedFlashClocksMs.length = 0;
    this.pendingDroppedGlobalFlashClocksMs.length = 0;
    compactInPlace(this.stageEffects, isStartedTimedItem);
    compactInPlace(this.shakes, isStartedTimedItem);
    compactInPlace(this.hitFlashes, isStartedTimedItem);
    compactInPlace(this.unitMotions, isUnitMotionStarted);
    if (this.activeParticleCount > 0) {
      for (let i = 0; i < this.particleCapacity; i++) {
        const slot = this.particles[i];
        if (slot !== undefined && slot.active && slot.ageMs < 0) {
          slot.active = false;
          slot.ageMs = 0;
          slot.suppressCoreFlare = false;
          slot.isLevelUpMote = false;
          this.activeParticleCount--;
        }
      }
      if (this.activeParticleCount < 0) {
        this.activeParticleCount = 0;
      }
    }
    const prevCalloutCount = this.callouts.length;
    compactInPlace(this.callouts, isStartedTimedItem);
    for (let i = 0; i < this.callouts.length; i++) {
      const callout = this.callouts[i];
      if (callout !== undefined) {
        const fastFadeStart = computeCalloutFadeStartMs(
          callout.durationMs,
          callout.tier === 'minor' && this.calloutClarity,
        );
        if (callout.ageMs < fastFadeStart) {
          callout.ageMs = fastFadeStart;
        }
        callout.priority = 0;
      }
    }
    if (prevCalloutCount > 0) {
      this.calloutBudgetDirty = true;
    }
  }

  public getActiveParticleCount(): number {
    return this.activeParticleCount;
  }

  public getVisibleCalloutCount(): number {
    let count = 0;
    for (let i = 0; i < this.callouts.length; i++) {
      const c = this.callouts[i];
      if (c !== undefined && c.ageMs >= 0 && c.ageMs + TIME_EPSILON_MS < c.durationMs) {
        count += 1;
      }
    }
    return count;
  }

  public getActiveEffectCount(): number {
    return (
      this.stageEffects.length +
      this.callouts.length +
      this.shakes.length +
      this.unitMotions.length +
      this.hitFlashes.length +
      this.pendingHitstops.length +
      this.pendingBindClearTimers.length
    );
  }

  public isActive(): boolean {
    return this.getActiveEffectCount() > 0 || this.activeParticleCount > 0;
  }

  private hasActiveDefeatRing(): boolean {
    for (let i = 0; i < this.stageEffects.length; i += 1) {
      const effect = this.stageEffects[i];
      if (effect !== undefined && effect.ageMs >= 0 && effect.kind === 'defeat_ring') {
        return true;
      }
    }
    return false;
  }

  private hasActiveDrawableParticles(): boolean {
    if (this.activeParticleCount === 0 || this.reducedMotion) {
      return false;
    }
    for (let i = 0; i < this.particleCapacity; i += 1) {
      const p = this.particles[i];
      if (
        p !== undefined &&
        p.active &&
        p.ageMs >= 0 &&
        p.durationMs > 0 &&
        p.ageMs + TIME_EPSILON_MS < p.durationMs
      ) {
        return true;
      }
    }
    return false;
  }

  private hasActiveOverlayWork(): boolean {
    for (let i = 0; i < this.callouts.length; i += 1) {
      const callout = this.callouts[i];
      if (
        callout !== undefined &&
        callout.ageMs >= 0 &&
        callout.durationMs > 0 &&
        callout.ageMs + TIME_EPSILON_MS < callout.durationMs
      ) {
        return true;
      }
    }
    for (let i = 0; i < this.stageEffects.length; i += 1) {
      const effect = this.stageEffects[i];
      if (
        effect !== undefined &&
        effect.ageMs >= 0 &&
        effect.durationMs > 0 &&
        effect.ageMs + TIME_EPSILON_MS < effect.durationMs &&
        effect.kind === 'boss_intro'
      ) {
        return true;
      }
    }
    return false;
  }

  public draw(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    layer: 'all' | 'world' | 'overlay' = 'all',
  ): void {
    if (!hasVfxBaseContext(ctx)) {
      return;
    }
    let hasFullLayerContext = false;
    let hasArcFreeWorld = false;
    let hasOverlay = false;
    let hasArcFreeOverlay = false;
    try {
      hasFullLayerContext = hasVfxCanvasContext(ctx, layer);
      if (!hasFullLayerContext) {
        hasArcFreeWorld = hasVfxPathOps(ctx) && readCtxMethodSafe(ctx, 'ellipse') !== null;
        hasOverlay = readCtxMethodSafe(ctx, 'fillRect') !== null;
        if (hasOverlay) {
          hasArcFreeOverlay =
            readCtxMethodSafe(ctx, 'fillText') !== null ||
            readCtxMethodSafe(ctx, 'strokeText') !== null;
        }
      }
    } catch {
      return;
    }

    // Decouple arc-free world capability (ellipse + path ops) from overlay capability
    // (fillRect + text ops) so layer='all' on omitArc contexts keeps rendering active
    // callouts, boss_intro, and remaining arc-free particles after defeat_ring expires
    // or when no defeat_ring was triggered, while preserving strict 0-save() early
    // returns for missing-fillRect, idle, and minimal geometry-only stubs.
    let canDrawArcFreeWorldPass = false;
    let canDrawArcFreeOverlayPass = false;
    if (!hasFullLayerContext) {
      if (layer === 'world') {
        if (hasArcFreeWorld && this.hasActiveDefeatRing()) {
          canDrawArcFreeWorldPass = true;
        }
      } else if (layer === 'all' && hasOverlay) {
        const hasDefeatRing = hasArcFreeWorld && this.hasActiveDefeatRing();
        const hasOverlayWork = hasArcFreeOverlay && this.hasActiveOverlayWork();
        const hasParticleWork =
          hasArcFreeWorld && hasArcFreeOverlay && this.hasActiveDrawableParticles();
        if (hasDefeatRing || hasOverlayWork || hasParticleWork) {
          canDrawArcFreeWorldPass = hasArcFreeWorld && (hasDefeatRing || hasParticleWork);
          canDrawArcFreeOverlayPass = hasOverlay;
        }
      }
      if (!canDrawArcFreeWorldPass && !canDrawArcFreeOverlayPass) {
        return;
      }
    }
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      return;
    }

    const drawWorldPass =
      (layer === 'all' || layer === 'world') && (hasFullLayerContext || canDrawArcFreeWorldPass);
    const drawOverlayPass =
      (layer === 'all' || layer === 'overlay') &&
      (hasFullLayerContext || canDrawArcFreeOverlayPass);

    this.calloutDrawBatch.outerSaveRestored = false;
    ctx.save();
    try {
      if (drawWorldPass) {
        // 1. Ground & mid-stage geometric effects (excluding full-screen boss intro)
        for (let i = 0; i < this.stageEffects.length; i++) {
          const effect = this.stageEffects[i];
          if (effect === undefined || effect.ageMs < 0) {
            continue;
          }
          if (!hasFullLayerContext && effect.kind !== 'defeat_ring') {
            continue;
          }
          if (effect.kind !== 'boss_intro') {
            this.drawStageEffect(ctx, effect, width, height);
          }
        }

        // 2. Pooled geometric particles (all 11 particle kinds are strictly arc-free)
        this.drawParticles(ctx);
      }

      if (drawOverlayPass) {
        // 3. Floating numeric / status callouts (clamped inside viewport safe padding)
        if (
          this.calloutBudgetDirty &&
          (this.calloutClarity || this.maxVisibleCallouts < BattleVfxDirector.MAX_CALLOUTS)
        ) {
          this.enforceVisibleCalloutBudget();
        }
        const calloutCount = this.callouts.length;
        if (calloutCount > 0) {
          let hasBossIntro = false;
          for (let i = 0; i < this.stageEffects.length; i++) {
            const effect = this.stageEffects[i];
            if (effect !== undefined && effect.ageMs >= 0 && effect.kind === 'boss_intro') {
              hasBossIntro = true;
              break;
            }
          }
          const batch = this.calloutDrawBatch;
          let useTransformReset = false;
          let setTransformFn: CanvasSetTransform6Fn | null = null;
          try {
            const getTransform = ctx.getTransform;
            const setTransform = ctx.setTransform;
            if (typeof getTransform === 'function' && typeof setTransform === 'function') {
              const m = getTransform.call(ctx);
              if (
                m != null &&
                Number.isFinite(m.a) && Number.isFinite(m.b) && Number.isFinite(m.c) &&
                Number.isFinite(m.d) && Number.isFinite(m.e) && Number.isFinite(m.f)
              ) {
                batch.baseA = m.a; batch.baseB = m.b; batch.baseC = m.c;
                batch.baseD = m.d; batch.baseE = m.e; batch.baseF = m.f;
                setTransformFn = setTransform as CanvasSetTransform6Fn;
                useTransformReset = true;
              }
            }
          } catch {
            useTransformReset = false;
            setTransformFn = null;
          }
          batch.useTransformReset = useTransformReset;
          batch.setTransform = useTransformReset ? setTransformFn : null;
          batch.outerSaveRestored = false;
          batch.baseAlpha = readBaseAlpha(ctx);
          batch.drawnCount = 0;
          batch.activeFont = null;
          batch.activeFontApplied = false;
          batch.activeGlobalAlpha = Number.NaN;
          batch.ctxToken = getVfxContextToken(ctx);
          if (useTransformReset) {
            let lc: unknown;
            try {
              lc = ctx.lineCap;
            } catch {
              lc = undefined;
            }
            batch.baseLineCap = lc === 'butt' || lc === 'round' || lc === 'square' ? lc : 'butt';
            let ml: unknown;
            try {
              ml = ctx.miterLimit;
            } catch {
              ml = undefined;
            }
            batch.baseMiterLimit = typeof ml === 'number' && Number.isFinite(ml) && ml > 0 ? ml : 10;
          }
          const isolateBatchForBoss = useTransformReset && hasBossIntro;
          if (isolateBatchForBoss) ctx.save();
          try {
            for (let i = 0; i < calloutCount; i++) {
              const callout = this.callouts[i];
              if (callout === undefined || !(callout.ageMs >= 0)) continue;
              if (!batch.useTransformReset && (hasBossIntro || i < calloutCount - 1)) {
                if (batch.drawnCount === 0) {
                  ctx.textAlign = 'center';
                  ctx.textBaseline = 'middle';
                }
                if (batch.activeFont !== callout.font) {
                  batch.activeFontApplied = applyFontSafe(ctx, callout.font);
                  batch.activeFont = callout.font;
                }
                ctx.save();
                try {
                  this.drawCallout(ctx, callout, width, height, batch);
                } finally {
                  writeBaseAlphaSafe(ctx, batch.baseAlpha);
                  ctx.restore();
                }
              } else {
                this.drawCallout(ctx, callout, width, height, batch);
              }
            }
          } finally {
            batch.activeFont = null;
            batch.activeFontApplied = false;
            batch.setTransform = null;
            batch.ctxToken = 0;
            writeBaseAlphaSafe(ctx, batch.baseAlpha);
            if (isolateBatchForBoss) {
              if (batch.outerSaveRestored) {
                batch.outerSaveRestored = false;
              } else {
                ctx.restore();
              }
            }
          }
        }

        // 4. Full-viewport boss entrance staging on top of combat stage
        for (let i = 0; i < this.stageEffects.length; i++) {
          const effect = this.stageEffects[i];
          if (effect === undefined || effect.ageMs < 0) {
            continue;
          }
          if (effect.kind === 'boss_intro') {
            this.drawBossIntro(ctx, effect, width, height);
          }
        }
      }
    } finally {
      if (this.calloutDrawBatch.outerSaveRestored) {
        this.calloutDrawBatch.outerSaveRestored = false;
      } else {
        ctx.restore();
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Event Trigger Implementations (All 11 BattleEventKinds)
  // ---------------------------------------------------------------------------

  private spawnElementalChoreography(
    sourcePos: Point2D,
    targetPos: Point2D,
    dir: Point2D,
    element: ElementId,
    startAge: number,
    primaryColor: string,
    secondaryColor: string,
    targetId: string | null,
    skillTier: SkillVisualTier | undefined,
    isAoe: boolean,
    isDetonate: boolean,
    isCrit: boolean,
    isDisadvantage: boolean,
    baseSeedPhase: number,
    suppressCoreFlare: boolean,
    isMultiHitFollowUp = false,
    arcCurvature?: number,
    multiHitIndex?: number,
    sourceId: string | null = null,
  ): void {
    const angle = Math.atan2(dir.y, dir.x);
    const effectiveTier: SkillVisualTier | undefined = isDetonate ? 'ultimate' : skillTier;
    const isUltimate = effectiveTier === 'ultimate' || isDetonate;
    const damp = isDisadvantage && !isCrit ? 0.82 : 1;
    const targetBackRow = isBackRowX(targetPos.x);
    const sourceBackRow = isBackRowX(sourcePos.x);
    const targetRowMul = targetRowScale(targetPos);
    const sourceRowMul = targetRowScale(sourcePos);
    const aoeMul = isAoe ? 0.8 : 1;

    // Phase 4 (pushed first to render cleanly beneath impact burst): Post-impact elemental residue
    // Follow-up hits in a multi-hit sequence skip duplicate residue (hit #0 owns residue).
    if (!isMultiHitFollowUp) {
      const residueDurationMs =
        effectiveTier === 'ultimate'
          ? 760
          : effectiveTier === 'heavy'
            ? 580
            : effectiveTier === 'light'
              ? 440
              : isCrit
                ? 580
                : 440;
      const residueScale = Math.min(
        1.26,
        (effectiveTier === 'ultimate'
          ? 1.24
          : effectiveTier === 'heavy'
            ? 1.08
            : effectiveTier === 'light'
              ? 0.88
              : isCrit
                ? 1.06
                : 0.96) *
          damp *
          aoeMul *
          targetRowMul,
      );
      this.pushStageEffect({
        kind: 'element_residue',
        ageMs: startAge,
        durationMs: residueDurationMs,
        freezeDuringHitstop: true,
        x: targetPos.x,
        y: targetPos.y,
        sourceX: sourcePos.x,
        sourceY: sourcePos.y,
        auxX: dir.x,
        auxY: dir.y,
        color: primaryColor,
        secondaryColor,
        angle,
        scale: residueScale,
        seedPhase: baseSeedPhase + 1.13,
        bindChancePct: 0,
        targetId,
        label: '',
        isHeavy: isUltimate || isCrit,
        isCrit: isCrit || undefined,
        isDisadvantage: isDisadvantage || undefined,
        element,
        skillTier: effectiveTier,
        isDetonate,
        isBackRow: targetBackRow,
        suppressCoreFlare,
      });

      // Phase 1 (出手): Caster launch sigil centered at sourcePos (coalesced across AoE/same-beat attacks)
      // Follow-up hits in a multi-hit sequence skip duplicate cast_sigil (hit #0 owns cast sigil).
      const castDurationMs =
        effectiveTier === 'ultimate'
          ? 250
          : effectiveTier === 'heavy'
            ? 200
            : effectiveTier === 'light'
              ? 165
              : isCrit
                ? 200
                : 165;
      const castScale = Math.min(
        1.3,
        (effectiveTier === 'ultimate'
          ? 1.26
          : effectiveTier === 'heavy'
            ? 1.08
            : effectiveTier === 'light'
              ? 0.85
              : isCrit
                ? 1.08
                : 0.96) *
          (isDetonate ? 1.05 : 1) *
          (isAoe ? 1.06 : 1) *
          damp *
          sourceRowMul,
      );
      this.pushStageEffect({
        kind: 'cast_sigil',
        ageMs: startAge,
        durationMs: castDurationMs,
        freezeDuringHitstop: true,
        x: sourcePos.x,
        y: sourcePos.y,
        sourceX: sourcePos.x,
        sourceY: sourcePos.y,
        auxX: dir.x,
        auxY: dir.y,
        color: primaryColor,
        secondaryColor,
        angle,
        scale: castScale,
        seedPhase: baseSeedPhase + 2.31,
        bindChancePct: 0,
        targetId,
        sourceId,
        label: '',
        isHeavy: isUltimate || isCrit,
        element,
        skillTier: effectiveTier,
        isDetonate,
        isBackRow: sourceBackRow,
        suppressCoreFlare,
      });
    }

    // Phase 2 (弹道): Brisk elemental projectile sweeping cleanly into targetPos (145..185ms)
    const projDurationMs =
      effectiveTier === 'ultimate'
        ? 185
        : effectiveTier === 'heavy'
          ? 165
          : effectiveTier === 'light'
            ? 145
            : isCrit
              ? 165
              : 145;
    const projScale = Math.min(
      1.3,
      (effectiveTier === 'ultimate'
        ? 1.28
        : effectiveTier === 'heavy'
          ? 1.1
          : effectiveTier === 'light'
            ? 0.85
            : isCrit
              ? 1.12
              : 0.98) *
        damp *
        aoeMul *
        targetRowMul,
    );
    this.pushStageEffect({
      kind: 'element_projectile',
      ageMs: startAge,
      durationMs: projDurationMs,
      freezeDuringHitstop: true,
      x: targetPos.x,
      y: targetPos.y,
      sourceX: sourcePos.x,
      sourceY: sourcePos.y,
      auxX: dir.x,
      auxY: dir.y,
      color: primaryColor,
      secondaryColor,
      angle,
      scale: projScale,
      seedPhase: baseSeedPhase + 3.77,
      bindChancePct: 0,
      targetId,
      label: '',
      isHeavy: isUltimate || isCrit,
      element,
      skillTier: effectiveTier,
      isDetonate,
      isBackRow: targetBackRow,
      suppressCoreFlare,
      multiHitIndex,
      arcCurvature,
    });
  }

  /**
   * Spawns a unified cross-row AoE sweeping wave (`aoe_sweep`, priority 2, 0 extra particles).
   * Same-beat targets from the same caster & element coalesce in place, expanding `spanX`/`spanY`
   * across front and back rows without overlapping waves.
   */
  private spawnAoeSweep(
    sourceId: string | null,
    sourcePos: Point2D,
    targetPos: Point2D,
    aoeSpanPos: Point2D | undefined,
    dir: Point2D,
    element: ElementId | null,
    startAge: number,
    primaryColor: string,
    secondaryColor: string,
    skillTier: SkillVisualTier | undefined,
    isDetonate: boolean,
    isCrit: boolean,
    isDisadvantage: boolean,
    seedPhase: number,
    suppressCoreFlare: boolean,
  ): void {
    const effectiveTier: SkillVisualTier | undefined = isDetonate ? 'ultimate' : skillTier;
    const isUltimate = effectiveTier === 'ultimate' || isDetonate;
    const damp = isDisadvantage && !isCrit ? 0.85 : 1;
    const durationMs =
      effectiveTier === 'ultimate' ? 380 : effectiveTier === 'heavy' || isCrit ? 340 : 300;
    const sweepScale = Math.min(
      1.25,
      (effectiveTier === 'ultimate' ? 1.18 : effectiveTier === 'heavy' || isCrit ? 1.06 : 0.94) *
        damp,
    );

    let nearX = targetPos.x;
    let nearY = targetPos.y;
    let farX: number | undefined;
    let farY: number | undefined;
    if (aoeSpanPos !== undefined) {
      const targetD2 =
        (targetPos.x - sourcePos.x) * (targetPos.x - sourcePos.x) +
        (targetPos.y - sourcePos.y) * (targetPos.y - sourcePos.y);
      const spanD2 =
        (aoeSpanPos.x - sourcePos.x) * (aoeSpanPos.x - sourcePos.x) +
        (aoeSpanPos.y - sourcePos.y) * (aoeSpanPos.y - sourcePos.y);
      const sepD2 =
        (aoeSpanPos.x - targetPos.x) * (aoeSpanPos.x - targetPos.x) +
        (aoeSpanPos.y - targetPos.y) * (aoeSpanPos.y - targetPos.y);
      if (sepD2 > 4) {
        if (spanD2 < targetD2) {
          nearX = aoeSpanPos.x;
          nearY = aoeSpanPos.y;
          farX = targetPos.x;
          farY = targetPos.y;
        } else {
          farX = aoeSpanPos.x;
          farY = aoeSpanPos.y;
        }
      }
    }

    const sweepAngle =
      farX !== undefined && farY !== undefined
        ? Math.atan2(farY - nearY, farX - nearX)
        : Math.atan2(dir.y, dir.x);

    this.pushStageEffect({
      kind: 'aoe_sweep',
      ageMs: startAge,
      durationMs,
      freezeDuringHitstop: true,
      x: nearX,
      y: nearY,
      sourceX: sourcePos.x,
      sourceY: sourcePos.y,
      auxX: dir.x,
      auxY: dir.y,
      color: primaryColor,
      secondaryColor,
      angle: sweepAngle,
      scale: sweepScale,
      seedPhase: seedPhase + 4.19,
      bindChancePct: 0,
      targetId: null,
      sourceId,
      label: '',
      isHeavy: isUltimate || isCrit,
      element,
      skillTier: effectiveTier,
      isDetonate,
      isBackRow: false,
      suppressCoreFlare,
      spanX: farX,
      spanY: farY,
    });
  }

  /**
   * R7: Spawns either a sheared-hexagon piercing lance (`shield_pierce`, takes precedence)
   * when a shield-piercing skill bypasses an active shield, OR a crisp jade hexagonal
   * deflection ripple + rebounding glancing sparks (`shield_absorb`) when an unbroken
   * shield absorbs part/all of an attack.
   */
  private hasSameBeatShieldOverlay(
    kind: 'shield_absorb' | 'shield_pierce',
    targetId: string | null,
    x: number,
    y: number,
    startAge: number,
  ): boolean {
    for (let i = this.stageEffects.length - 1; i >= 0; i -= 1) {
      const existing = this.stageEffects[i];
      if (existing === undefined || existing.kind !== kind) {
        continue;
      }
      const sameTarget =
        targetId !== null && existing.targetId !== null
          ? existing.targetId === targetId
          : Math.abs(existing.x - x) <= 24 && Math.abs(existing.y - y) <= 24;
      if (sameTarget && Math.abs(existing.ageMs - startAge) <= 30) {
        return true;
      }
    }
    return false;
  }

  private triggerShieldImpactOverlay(
    event: BattleEventView,
    sourcePos: Point2D,
    targetPos: Point2D,
    dir: Point2D,
    element: ElementId | null,
    rng: () => number,
    delayMs: number,
    shieldAbsorbed: number,
    piercesShield: boolean,
    suppressFollowUpParticles = false,
  ): void {
    if (!piercesShield && shieldAbsorbed <= 0) {
      return;
    }
    const safeDelay = Number.isFinite(delayMs) ? clamp(delayMs, 0, 800) : 0;
    const startAge = safeDelay > 0 ? -safeDelay : 0;
    const targetBackRow = isBackRowX(targetPos.x);

    if (piercesShield) {
      const coalesced = this.hasSameBeatShieldOverlay(
        'shield_pierce',
        event.targetId,
        targetPos.x,
        targetPos.y,
        startAge,
      );
      const strikeAngle = Math.atan2(dir.y, dir.x);
      const lanceScale = targetBackRow ? 0.84 : 1.0;
      const elemColor = isValidElementId(element) ? ELEMENT_COLORS[element] : PALETTE.amberBright;
      this.pushStageEffect({
        kind: 'shield_pierce',
        ageMs: startAge,
        durationMs: 360,
        freezeDuringHitstop: true,
        x: targetPos.x,
        y: targetPos.y,
        sourceX: sourcePos.x,
        sourceY: sourcePos.y,
        auxX: dir.x,
        auxY: dir.y,
        color: PALETTE.amberBright,
        secondaryColor: PALETTE.elWater,
        angle: strikeAngle,
        scale: lanceScale,
        seedPhase: rng() * Math.PI * 2,
        bindChancePct: 0,
        targetId: event.targetId,
        label: '',
        isHeavy: true,
        element,
        isBackRow: targetBackRow,
        suppressCoreFlare: true,
      });

      if (!(suppressFollowUpParticles && coalesced)) {
        const sparkCount = this.resolveParticleBurstCount(4);
        for (let i = 0; i < sparkCount; i += 1) {
          const slot = this.acquireParticleSlot();
          if (!slot) break;
          const spread = (i % 2 === 0 ? 1 : -1) * (0.14 + rng() * 0.28);
          const a = strikeAngle + spread;
          const speed = (160 + rng() * 140) * lanceScale;
          slot.kind = 'metal_gleam';
          slot.ageMs = startAge;
          slot.durationMs = 210 + Math.floor(rng() * 110);
          slot.x = targetPos.x + dir.x * (16 * lanceScale);
          slot.y = targetPos.y + dir.y * (16 * lanceScale);
          slot.vx = Math.cos(a) * speed;
          slot.vy = Math.sin(a) * speed;
          slot.ay = 40;
          slot.drag = 4.6;
          slot.size = (3.0 + rng() * 2.0) * lanceScale;
          slot.angle = a;
          slot.spin = 0;
          slot.color = i % 2 === 0 ? PALETTE.amberBright : elemColor;
          slot.accentColor = PALETTE.inkDeep;
          slot.alpha = 0.9;
          slot.freezeDuringHitstop = true;
          slot.suppressCoreFlare = true;
          slot.syncDelayWithHitstop =
            startAge < 0 && -startAge < INTRA_BEAT_HITSTOP_SYNC_MAX_DELAY_MS;
        }
      }
      return;
    }

    const deflectAngle =
      event.kind === 'corrode_tick'
        ? targetPos.x > VIEWPORT.width * 0.5
          ? Math.PI
          : 0
        : Math.atan2(-dir.y, -dir.x);
    const absorbScale =
      (targetBackRow ? 0.82 : 1.0) * clamp(0.88 + shieldAbsorbed * 0.012, 0.88, 1.18);
    const absorbCoalesced = this.hasSameBeatShieldOverlay(
      'shield_absorb',
      event.targetId,
      targetPos.x,
      targetPos.y,
      startAge,
    );
    this.pushStageEffect({
      kind: 'shield_absorb',
      ageMs: startAge,
      durationMs: 320,
      freezeDuringHitstop: true,
      x: targetPos.x,
      y: targetPos.y,
      sourceX: sourcePos.x,
      sourceY: sourcePos.y,
      auxX: -dir.x,
      auxY: -dir.y,
      color: PALETTE.elWater,
      secondaryColor: PALETTE.jadeBright,
      angle: deflectAngle,
      scale: absorbScale,
      seedPhase: rng() * Math.PI * 2,
      bindChancePct: 0,
      targetId: event.targetId,
      label: '',
      isHeavy: false,
      element,
      isBackRow: targetBackRow,
      suppressCoreFlare: true,
    });

    if (!(suppressFollowUpParticles && absorbCoalesced)) {
      const reboundCount = this.resolveParticleBurstCount(4);
      const faceR = (targetBackRow ? 22 : 30) * absorbScale;
      const faceCos = Math.cos(deflectAngle);
      const faceSin = Math.sin(deflectAngle);
      for (let i = 0; i < reboundCount; i += 1) {
        const slot = this.acquireParticleSlot();
        if (!slot) break;
        const side = i % 2 === 0 ? 1 : -1;
        const bounceAngle = deflectAngle + side * (0.48 + rng() * 0.52);
        const speed = (135 + rng() * 115) * absorbScale;
        slot.kind = 'shard';
        slot.ageMs = startAge;
        slot.durationMs = 190 + Math.floor(rng() * 100);
        slot.x = targetPos.x + faceCos * faceR;
        slot.y = targetPos.y + faceSin * faceR;
        slot.vx = Math.cos(bounceAngle) * speed;
        slot.vy = Math.sin(bounceAngle) * speed;
        slot.ay = 60;
        slot.drag = 5.0;
        slot.size = Math.max(3.0, (3.4 + rng() * 2.0) * absorbScale);
        slot.angle = bounceAngle;
        slot.spin = 0;
        slot.color =
          i === 0 ? PALETTE.amberBright : i % 2 === 1 ? PALETTE.jadeBright : PALETTE.elWater;
        slot.accentColor = PALETTE.inkDeep;
        slot.alpha = 0.92;
        slot.freezeDuringHitstop = true;
        slot.suppressCoreFlare = true;
        slot.syncDelayWithHitstop =
          startAge < 0 && -startAge < INTRA_BEAT_HITSTOP_SYNC_MAX_DELAY_MS;
      }
    }
  }

  private triggerHit(
    event: BattleEventView,
    sourcePos: Point2D,
    targetPos: Point2D,
    dir: Point2D,
    element: ElementId | null,
    rng: () => number,
    delayMs = 0,
    skillTier?: SkillVisualTier,
    isAoe = false,
    isDetonate = false,
    multiHitIndex = 0,
    multiHitTotal = 0,
    aoeTargetCount = 0,
    aoeSpanPos?: Point2D,
    hasShieldOverlay = false,
    calloutMultiHitIndex?: number,
  ): void {
    const isAdvantage = event.effectiveness === 'advantage';
    const isDisadvantage = event.effectiveness === 'disadvantage';
    const effectiveTier: SkillVisualTier | undefined = isDetonate ? 'ultimate' : skillTier;
    const isUltimate = effectiveTier === 'ultimate' || isDetonate;
    const hitstopMs = isAdvantage ? VFX_TIMING_MS.hitstopCrit : VFX_TIMING_MS.hitstopLight;
    const safeDelay = Number.isFinite(delayMs) ? clamp(delayMs, 0, 800) : 0;
    const startAge = safeDelay > 0 ? -safeDelay : 0;
    const isMultiHit = multiHitTotal > 1;
    const isMultiHitFollowUp = isMultiHit && multiHitIndex > 0;
    const calm = this.reducedMotion || this.isReducedStimulus();
    const isCalmMultiHit = isMultiHit && calm;
    const arcCurvature = isMultiHit
      ? computeMultiHitArcCurvature(multiHitIndex, multiHitTotal, calm)
      : undefined;
    const strikeTiltOffsetRad = isMultiHit
      ? computeMultiHitStrikeTilt(multiHitIndex, multiHitTotal, calm)
      : undefined;

    const effectiveFlashDelay = this.resolveSyncedFlashDelayMs(safeDelay);
    const effectiveFlashStartAge = effectiveFlashDelay > 0 ? -effectiveFlashDelay : 0;
    // Target-localized warm ivory/elemental impact core burst across hitstop + initial recoil
    // Skip on resisted (disadvantage) hits, explicit light neutral hits, and multi-hit follow-ups to prevent visual strobing
    const emitImpactFlash =
      !isMultiHitFollowUp &&
      !isCalmMultiHit &&
      !isDisadvantage &&
      (isAdvantage || effectiveTier !== 'light');
    const shouldScheduleHitstop = !isMultiHitFollowUp && !isCalmMultiHit;
    const deferReproject = emitImpactFlash || !this.hasSyncedPendingImpactFlash(event.targetId);

    if (shouldScheduleHitstop) {
      this.scheduleHitstop(hitstopMs, safeDelay, deferReproject);
    }

    if (event.sourceId && !isMultiHitFollowUp && !isCalmMultiHit) {
      this.pushUnitMotion({
        unitId: event.sourceId,
        kind: 'lunge',
        ageMs: 0,
        durationMs: LUNGE_TOTAL_MS,
        delayMs: safeDelay,
        dirX: dir.x,
        dirY: dir.y,
        distance: isAdvantage ? 38 : 34,
        arcHeight: 0,
        seedPhase: 0,
        freezeDuringHitstop: true,
      });
    }

    if (event.targetId) {
      if (!isMultiHitFollowUp && !isCalmMultiHit) {
        this.setUnitHitFlash(
          event.targetId,
          VFX_TIMING_MS.hitFlash,
          effectiveFlashDelay,
          safeDelay,
          targetPos.x,
          targetPos.y,
          event.sourceId,
          sourcePos.x,
          sourcePos.y,
        );
      }
      this.pushUnitMotion({
        unitId: event.targetId,
        kind: 'recoil',
        ageMs: 0,
        durationMs:
          isMultiHitFollowUp || isCalmMultiHit ? MULTI_HIT_FOLLOWUP_RECOIL_MS : RECOIL_TOTAL_MS,
        delayMs: safeDelay,
        dirX: dir.x,
        dirY: dir.y,
        distance: isMultiHitFollowUp || isCalmMultiHit ? MULTI_HIT_FOLLOWUP_RECOIL_PX : 14,
        arcHeight: 0,
        seedPhase: 0,
        freezeDuringHitstop: true,
      });
    }

    const shakeAmp =
      effectiveTier === 'ultimate'
        ? isAdvantage
          ? 5.6
          : 4.2
        : effectiveTier === 'heavy'
          ? isAdvantage
            ? 4.8
            : 3.0
          : effectiveTier === 'light'
            ? isAdvantage
              ? 3.8
              : 1.6
            : isAdvantage
              ? 4
              : 2;
    const shakeMs =
      effectiveTier === 'ultimate'
        ? isAdvantage
          ? 195
          : 160
        : effectiveTier === 'heavy'
          ? isAdvantage
            ? 175
            : 135
          : effectiveTier === 'light'
            ? isAdvantage
              ? 155
              : 100
            : isAdvantage
              ? 160
              : 110;
    if (!isCalmMultiHit) {
      const scaledShakeAmp = isMultiHitFollowUp
        ? shakeAmp * MULTI_HIT_FOLLOWUP_SHAKE_SCALE
        : shakeAmp;
      this.addCameraShake(scaledShakeAmp, shakeMs, rng, safeDelay);
    }

    const safeElement: ElementId | null = isValidElementId(element) ? element : null;
    const primaryColor = isAdvantage
      ? PALETTE.amberBright
      : safeElement !== null
        ? ELEMENT_COLORS[safeElement]
        : isDisadvantage
          ? PALETTE.textMuted
          : PALETTE.textPrimary;
    const secondaryColor = safeElement !== null ? ELEMENT_COLORS[safeElement] : PALETTE.jadeBright;

    const flashAllowed =
      emitImpactFlash &&
      this.isImpactFlashAllowedAt(
        targetPos.x,
        targetPos.y,
        event.targetId,
        effectiveFlashStartAge,
        startAge,
      );
    const suppressCoreFlare = isMultiHitFollowUp || isCalmMultiHit || !flashAllowed;

    const strikeSeedPhase = rng() * Math.PI * 2;
    if (safeElement !== null) {
      this.spawnElementalChoreography(
        sourcePos,
        targetPos,
        dir,
        safeElement,
        startAge,
        primaryColor,
        secondaryColor,
        event.targetId,
        effectiveTier,
        isAoe,
        isDetonate,
        false,
        isDisadvantage,
        strikeSeedPhase,
        suppressCoreFlare,
        isMultiHitFollowUp,
        arcCurvature,
        isMultiHit ? multiHitIndex : undefined,
        event.sourceId,
      );
    }

    if ((aoeTargetCount > 1 || aoeSpanPos !== undefined) && !isMultiHitFollowUp) {
      this.spawnAoeSweep(
        event.sourceId,
        sourcePos,
        targetPos,
        aoeSpanPos,
        dir,
        safeElement,
        startAge,
        primaryColor,
        secondaryColor,
        effectiveTier,
        isDetonate,
        false,
        isDisadvantage,
        strikeSeedPhase,
        suppressCoreFlare,
      );
    }

    const targetBackRow = isBackRowX(targetPos.x);
    const rowScale = targetRowScale(targetPos);
    const aoeMul = isAoe ? 0.8 : 1;
    const damp = isDisadvantage ? 0.82 : 1.0;
    const tierScaleMul =
      effectiveTier === 'ultimate'
        ? 1.24
        : effectiveTier === 'heavy'
          ? 1.1
          : effectiveTier === 'light'
            ? 0.9
            : 1.0;
    const strikeScale = Math.min(
      1.45,
      (isAdvantage ? 1.18 : 1.0) * damp * tierScaleMul * aoeMul * rowScale,
    );

    const isHeavyStrike = isAdvantage || isUltimate;
    this.pushStageEffect({
      kind: 'strike_arc',
      ageMs: startAge,
      durationMs: isUltimate ? 340 : isAdvantage ? 310 : 280,
      freezeDuringHitstop: true,
      x: targetPos.x,
      y: targetPos.y,
      sourceX: sourcePos.x,
      sourceY: sourcePos.y,
      auxX: dir.x,
      auxY: dir.y,
      color: primaryColor,
      secondaryColor,
      angle: Math.atan2(dir.y, dir.x),
      scale: strikeScale,
      seedPhase: strikeSeedPhase,
      bindChancePct: 0,
      targetId: event.targetId,
      label: '',
      isHeavy: isHeavyStrike,
      isDisadvantage,
      hasShieldOverlay: hasShieldOverlay || undefined,
      element: safeElement,
      skillTier: effectiveTier,
      isDetonate,
      isBackRow: targetBackRow,
      suppressCoreFlare,
      multiHitIndex: isMultiHit ? multiHitIndex : undefined,
      strikeTiltOffsetRad,
    });

    const hasElementalResistedAccent =
      safeElement !== null && (effectiveTier === 'heavy' || isHeavyStrike);
    if (
      isDisadvantage &&
      !hasShieldOverlay &&
      multiHitIndex === 0 &&
      !isHeavyStrike &&
      !hasElementalResistedAccent
    ) {
      this.pushStageEffect({
        kind: 'resisted_deflect',
        ageMs: startAge,
        durationMs: 210,
        freezeDuringHitstop: true,
        x: targetPos.x,
        y: targetPos.y,
        sourceX: sourcePos.x,
        sourceY: sourcePos.y,
        auxX: dir.x,
        auxY: dir.y,
        color: PALETTE.elMetal,
        secondaryColor: PALETTE.textSecondary,
        angle: Math.atan2(dir.y, dir.x),
        scale: strikeScale,
        seedPhase: strikeSeedPhase,
        bindChancePct: 0,
        targetId: event.targetId,
        label: '',
        isHeavy: false,
        isDisadvantage: true,
        element: safeElement,
        skillTier: effectiveTier,
        isBackRow: targetBackRow,
        suppressCoreFlare: true,
        multiHitIndex: isMultiHit ? multiHitIndex : undefined,
      });
    }

    if (emitImpactFlash && !this.reducedMotion) {
      const flashTierMul =
        effectiveTier === 'ultimate' ? 1.12 : effectiveTier === 'heavy' ? 1.04 : 1.0;
      this.pushStageEffect({
        kind: 'impact_flash',
        ageMs: effectiveFlashStartAge,
        rawDelayMs: safeDelay,
        syncDelayWithHitstop: safeDelay > 0 && safeDelay < INTRA_BEAT_HITSTOP_SYNC_MAX_DELAY_MS,
        durationMs: isAdvantage ? 115 : 95,
        freezeDuringHitstop: false,
        x: targetPos.x,
        y: targetPos.y,
        sourceX: sourcePos.x,
        sourceY: sourcePos.y,
        auxX: dir.x,
        auxY: dir.y,
        color: primaryColor,
        secondaryColor,
        angle: Math.atan2(dir.y, dir.x),
        scale: (isAdvantage ? 1.15 : 0.95) * flashTierMul * aoeMul * rowScale,
        seedPhase: rng() * Math.PI * 2,
        bindChancePct: 0,
        targetId: event.targetId,
        sourceId: event.sourceId,
        label: '',
        isHeavy: isAdvantage,
        element: safeElement,
        isBackRow: targetBackRow,
        multiHitIndex: isMultiHit ? multiHitIndex : undefined,
      });
    }

    // Crisp elemental particles escalating by tier (default neutral=8, heavy=11, ultimate=15, AoE 0.65x, multi-hit follow-up 0.55x min 3; skipped on calm-mode follow-ups to match 1 coalesced silhouette)
    if (!(isMultiHitFollowUp && isCalmMultiHit)) {
      let particleCount =
        effectiveTier === 'ultimate'
          ? isAdvantage
            ? 18
            : 15
          : effectiveTier === 'heavy'
            ? isAdvantage
              ? 15
              : 11
            : isAdvantage
              ? 10
              : 8;
      if (isAoe) {
        particleCount = Math.max(4, Math.round(particleCount * 0.65));
      }
      if (isMultiHitFollowUp && particleCount > 0) {
        particleCount = Math.max(3, Math.round(particleCount * MULTI_HIT_FOLLOWUP_PARTICLE_SCALE));
      }
      this.spawnElementalImpactParticles(
        targetPos,
        dir,
        safeElement,
        particleCount,
        startAge,
        primaryColor,
        secondaryColor,
        false,
        rng,
        suppressCoreFlare,
        isAoe,
      );
    }

    if (shouldScheduleHitstop && deferReproject) {
      this.reprojectSyncedPendingFlashes();
    }

    const positiveHitVal = extractPositiveInt(event.value);
    const valStr = this.calloutClarity
      ? positiveHitVal !== null
        ? String(positiveHitVal)
        : ''
      : formatCalloutNumber(event.value);
    const calloutBaseY = targetPos.y + BATTLE_FIXED_ANCHORS.calloutOffsetY;
    if (isAdvantage) {
      this.spawnCallout(
        targetPos.x,
        calloutBaseY,
        valStr ? `${valStr} 克▲` : '克▲',
        26,
        PALETTE.amberBright,
        safeElement,
        false,
        rng,
        event.targetId,
        'major',
        undefined,
        safeDelay,
        {
          category: 'damage',
          priority: 4,
          numericTotal: positiveHitVal,
          damageKind: 'hit',
          effectiveness: 'advantage',
          multiHitIndex: calloutMultiHitIndex,
        },
      );
    } else if (isDisadvantage) {
      this.spawnCallout(
        targetPos.x,
        calloutBaseY,
        valStr ? `${valStr} 阻▼` : '阻▼',
        17,
        PALETTE.textSecondary,
        null,
        false,
        rng,
        event.targetId,
        'major',
        undefined,
        safeDelay,
        {
          category: 'damage',
          priority: 3,
          numericTotal: positiveHitVal,
          damageKind: 'hit',
          effectiveness: 'disadvantage',
          multiHitIndex: calloutMultiHitIndex,
        },
      );
    } else {
      const safeLabel = normalizeEventLabel(event.label);
      const neutralText =
        valStr ||
        (this.calloutClarity && event.value !== null && positiveHitVal === null
          ? '命中'
          : safeLabel || '命中');
      this.spawnCallout(
        targetPos.x,
        calloutBaseY,
        neutralText,
        20,
        PALETTE.textPrimary,
        null,
        false,
        rng,
        event.targetId,
        'major',
        undefined,
        safeDelay,
        {
          category: 'damage',
          priority: 3,
          numericTotal: positiveHitVal,
          damageKind: 'hit',
          effectiveness: 'neutral',
          multiHitIndex: calloutMultiHitIndex,
        },
      );
    }
  }

  private triggerCrit(
    event: BattleEventView,
    sourcePos: Point2D,
    targetPos: Point2D,
    dir: Point2D,
    element: ElementId | null,
    rng: () => number,
    delayMs = 0,
    skillTier?: SkillVisualTier,
    isAoe = false,
    isDetonate = false,
    multiHitIndex = 0,
    multiHitTotal = 0,
    aoeTargetCount = 0,
    aoeSpanPos?: Point2D,
    calloutMultiHitIndex?: number,
    tacticalHighlight?: VfxTacticalHighlight,
  ): void {
    const isDisadvantage = event.effectiveness === 'disadvantage';
    const safeDelay = Number.isFinite(delayMs) ? clamp(delayMs, 0, 800) : 0;
    const startAge = safeDelay > 0 ? -safeDelay : 0;
    const effectiveTier: SkillVisualTier | undefined = isDetonate ? 'ultimate' : skillTier;
    const isUltimate = effectiveTier === 'ultimate' || isDetonate;
    const isMultiHit = multiHitTotal > 1;
    const isMultiHitFollowUp = isMultiHit && multiHitIndex > 0;
    const calm = this.reducedMotion || this.isReducedStimulus();
    const isCalmMultiHit = isMultiHit && calm;
    const arcCurvature = isMultiHit
      ? computeMultiHitArcCurvature(multiHitIndex, multiHitTotal, calm)
      : undefined;
    const strikeTiltOffsetRad = isMultiHit
      ? computeMultiHitStrikeTilt(multiHitIndex, multiHitTotal, calm)
      : undefined;

    const effectiveFlashDelay = this.resolveSyncedFlashDelayMs(safeDelay);
    const effectiveFlashStartAge = effectiveFlashDelay > 0 ? -effectiveFlashDelay : 0;
    const emitImpactFlash = !isMultiHitFollowUp && !isCalmMultiHit;
    const shouldScheduleHitstop = !isCalmMultiHit;
    const deferReproject = emitImpactFlash || !this.hasSyncedPendingImpactFlash(event.targetId);

    if (shouldScheduleHitstop) {
      this.scheduleHitstop(VFX_TIMING_MS.hitstopCrit, safeDelay, deferReproject);
    }

    if (event.sourceId && !isMultiHitFollowUp && !isCalmMultiHit) {
      this.pushUnitMotion({
        unitId: event.sourceId,
        kind: 'lunge',
        ageMs: 0,
        durationMs: LUNGE_TOTAL_MS,
        delayMs: safeDelay,
        dirX: dir.x,
        dirY: dir.y,
        distance: 44,
        arcHeight: 0,
        seedPhase: 0,
        freezeDuringHitstop: true,
      });
    }

    if (event.targetId) {
      if (!isMultiHitFollowUp && !isCalmMultiHit) {
        this.setUnitHitFlash(
          event.targetId,
          VFX_TIMING_MS.hitFlash,
          effectiveFlashDelay,
          safeDelay,
          targetPos.x,
          targetPos.y,
          event.sourceId,
          sourcePos.x,
          sourcePos.y,
        );
      }
      this.pushUnitMotion({
        unitId: event.targetId,
        kind: 'recoil',
        ageMs: 0,
        durationMs:
          isMultiHitFollowUp || isCalmMultiHit ? MULTI_HIT_FOLLOWUP_RECOIL_MS : RECOIL_TOTAL_MS,
        delayMs: safeDelay,
        dirX: dir.x,
        dirY: dir.y,
        distance: isMultiHitFollowUp || isCalmMultiHit ? MULTI_HIT_FOLLOWUP_RECOIL_PX : 20,
        arcHeight: 0,
        seedPhase: 0,
        freezeDuringHitstop: true,
      });
    }

    const critShakeAmp =
      effectiveTier === 'ultimate'
        ? 7.2
        : effectiveTier === 'heavy'
          ? 6.8
          : effectiveTier === 'light'
            ? 5.8
            : 6.5;
    const critShakeMs =
      effectiveTier === 'ultimate'
        ? 220
        : effectiveTier === 'heavy'
          ? 210
          : effectiveTier === 'light'
            ? 190
            : 200;
    if (!isCalmMultiHit) {
      const scaledCritShakeAmp = isMultiHitFollowUp
        ? critShakeAmp * MULTI_HIT_FOLLOWUP_SHAKE_SCALE
        : critShakeAmp;
      this.addCameraShake(scaledCritShakeAmp, critShakeMs, rng, safeDelay);
    }

    const safeElement: ElementId | null = isValidElementId(element) ? element : null;
    const accentColor = safeElement !== null ? ELEMENT_COLORS[safeElement] : PALETTE.elFire;
    const flashAllowed =
      emitImpactFlash &&
      this.isImpactFlashAllowedAt(
        targetPos.x,
        targetPos.y,
        event.targetId,
        effectiveFlashStartAge,
        startAge,
      );
    const suppressCoreFlare = isMultiHitFollowUp || isCalmMultiHit || !flashAllowed;

    const critSeedPhase = rng() * Math.PI * 2;
    if (safeElement !== null) {
      this.spawnElementalChoreography(
        sourcePos,
        targetPos,
        dir,
        safeElement,
        startAge,
        PALETTE.amberBright,
        accentColor,
        event.targetId,
        effectiveTier,
        isAoe,
        isDetonate,
        true,
        isDisadvantage,
        critSeedPhase,
        suppressCoreFlare,
        isMultiHitFollowUp,
        arcCurvature,
        isMultiHit ? multiHitIndex : undefined,
        event.sourceId,
      );
    }

    if ((aoeTargetCount > 1 || aoeSpanPos !== undefined) && !isMultiHitFollowUp) {
      this.spawnAoeSweep(
        event.sourceId,
        sourcePos,
        targetPos,
        aoeSpanPos,
        dir,
        safeElement,
        startAge,
        PALETTE.amberBright,
        accentColor,
        effectiveTier,
        isDetonate,
        true,
        isDisadvantage,
        critSeedPhase,
        suppressCoreFlare,
      );
    }

    const rowScale = targetRowScale(targetPos);
    const aoeMul = isAoe ? 0.8 : 1;
    const tierScaleMul =
      effectiveTier === 'ultimate'
        ? 1.15
        : effectiveTier === 'heavy'
          ? 1.08
          : effectiveTier === 'light'
            ? 0.92
            : 1.0;
    const strikeScale = Math.min(1.45, 1.26 * tierScaleMul * aoeMul * rowScale);

    this.pushStageEffect({
      kind: 'strike_arc',
      ageMs: startAge,
      durationMs: isUltimate ? 390 : 360,
      freezeDuringHitstop: true,
      x: targetPos.x,
      y: targetPos.y,
      sourceX: sourcePos.x,
      sourceY: sourcePos.y,
      auxX: dir.x,
      auxY: dir.y,
      color: PALETTE.amberBright,
      secondaryColor: accentColor,
      angle: Math.atan2(dir.y, dir.x),
      scale: strikeScale,
      seedPhase: critSeedPhase,
      bindChancePct: 0,
      targetId: event.targetId,
      label: '',
      isHeavy: true,
      isDisadvantage,
      element: safeElement,
      skillTier: effectiveTier,
      isDetonate,
      isBackRow: isBackRowX(targetPos.x),
      isCrit: true,
      suppressCoreFlare,
      multiHitIndex: isMultiHit ? multiHitIndex : undefined,
      strikeTiltOffsetRad,
    });

    // Dramatic crit core impact flash burst across hitstop + initial recoil (suppressed on multi-hit follow-ups / calm)
    if (emitImpactFlash && !this.reducedMotion) {
      this.pushStageEffect({
        kind: 'impact_flash',
        ageMs: effectiveFlashStartAge,
        rawDelayMs: safeDelay,
        syncDelayWithHitstop: safeDelay > 0 && safeDelay < INTRA_BEAT_HITSTOP_SYNC_MAX_DELAY_MS,
        durationMs: 145,
        freezeDuringHitstop: false,
        x: targetPos.x,
        y: targetPos.y,
        sourceX: sourcePos.x,
        sourceY: sourcePos.y,
        auxX: dir.x,
        auxY: dir.y,
        color: PALETTE.amberBright,
        secondaryColor: accentColor,
        angle: Math.atan2(dir.y, dir.x),
        scale: 1.5 * aoeMul * rowScale,
        seedPhase: rng() * Math.PI * 2,
        bindChancePct: 0,
        targetId: event.targetId,
        sourceId: event.sourceId,
        label: '',
        isHeavy: true,
        element: safeElement,
        isBackRow: isBackRowX(targetPos.x),
        multiHitIndex: isMultiHit ? multiHitIndex : undefined,
      });
    }

    // 20 heavy elemental crit particles by default (18 light / 21 heavy / 24 ultimate, AoE 0.65x, multi-hit follow-up 0.55x min 3; skipped on calm-mode follow-ups to match 1 coalesced silhouette)
    if (!(isMultiHitFollowUp && isCalmMultiHit)) {
      let critParticles =
        effectiveTier === 'ultimate'
          ? 24
          : effectiveTier === 'heavy'
            ? 21
            : effectiveTier === 'light'
              ? 18
              : 20;
      if (isAoe) {
        critParticles = Math.max(6, Math.round(critParticles * 0.65));
      }
      if (isMultiHitFollowUp && critParticles > 0) {
        critParticles = Math.max(3, Math.round(critParticles * MULTI_HIT_FOLLOWUP_PARTICLE_SCALE));
      }
      this.spawnElementalImpactParticles(
        targetPos,
        dir,
        safeElement,
        critParticles,
        startAge,
        PALETTE.amberBright,
        accentColor,
        true,
        rng,
        suppressCoreFlare,
        isAoe,
      );
    }

    if (shouldScheduleHitstop && deferReproject) {
      this.reprojectSyncedPendingFlashes();
    }

    const positiveCritVal = extractPositiveInt(event.value);
    const valStr = this.calloutClarity
      ? positiveCritVal !== null
        ? String(positiveCritVal)
        : ''
      : formatCalloutNumber(event.value);
    const highlightTag =
      tacticalHighlight === 'detonate'
        ? '引爆▲'
        : tacticalHighlight === 'exploit'
          ? '破绽▲'
          : null;
    const relSuffix =
      event.effectiveness === 'advantage'
        ? ' 克▲'
        : event.effectiveness === 'disadvantage'
          ? ' 阻▼'
          : '';
    const text =
      highlightTag !== null
        ? valStr
          ? `${valStr} ${highlightTag}`
          : highlightTag
        : valStr
          ? `${valStr} 暴击${relSuffix}`
          : `暴击${relSuffix}`;
    this.spawnCallout(
      targetPos.x,
      targetPos.y + BATTLE_FIXED_ANCHORS.calloutOffsetY - 4,
      text,
      30,
      PALETTE.amberBright,
      safeElement,
      false,
      rng,
      event.targetId,
      'major',
      undefined,
      safeDelay,
      {
        category: 'damage',
        priority: 5,
        numericTotal: positiveCritVal,
        damageKind: highlightTag !== null ? 'hit' : 'crit',
        effectiveness: event.effectiveness ?? 'neutral',
        multiHitIndex: calloutMultiHitIndex,
        tacticalHighlight: tacticalHighlight ?? null,
      },
    );
  }

  private spawnElementalImpactParticles(
    targetPos: Point2D,
    dir: Point2D,
    element: ElementId | null,
    count: number,
    startAge: number,
    primaryColor: string,
    secondaryColor: string,
    isCrit: boolean,
    rng: () => number,
    suppressCoreFlare = false,
    isAoe = false,
  ): void {
    const effectiveCount = this.resolveParticleBurstCount(count);
    if (effectiveCount <= 0) {
      return;
    }
    const baseAngle = Math.atan2(dir.y, dir.x);
    const durationMs = isCrit ? 400 : 300;
    const denom = Math.max(1, effectiveCount - 1);
    const ivoryFallback =
      secondaryColor !== WARM_IVORY_GLOW ? secondaryColor : PALETTE.amberPrimary;
    const isTightSingleHit = !isCrit && !isAoe;
    const spreadArc = isCrit ? Math.PI * 1.65 : isAoe ? Math.PI * 1.15 : Math.PI * 0.78;
    const maxHalfCone = spreadArc * 0.5;
    const spawnJitter = isCrit ? 20 : isAoe ? 14 : 8;

    for (let i = 0; i < effectiveCount; i++) {
      const slot = this.acquireParticleSlot();
      if (!slot) break;

      const rawOffset =
        ((i / denom) - 0.5) * spreadArc + (rng() - 0.5) * (isTightSingleHit ? 0.14 : 0.28);
      const angle =
        baseAngle +
        (isTightSingleHit ? clamp(rawOffset, -maxHalfCone, maxHalfCone) : rawOffset);
      slot.ageMs = startAge;
      slot.durationMs = durationMs;
      slot.x = targetPos.x + (rng() - 0.5) * spawnJitter;
      slot.y = targetPos.y + (rng() - 0.5) * spawnJitter;
      slot.alpha = suppressCoreFlare ? 0.65 : 1;
      slot.freezeDuringHitstop = true;
      slot.suppressCoreFlare = suppressCoreFlare;
      slot.syncDelayWithHitstop =
        startAge < 0 && -startAge < INTRA_BEAT_HITSTOP_SYNC_MAX_DELAY_MS;

      if (element === 'fire') {
        const horiz = (rng() - 0.5) * (isCrit ? 190 : 120) + Math.cos(baseAngle) * (isCrit ? 75 : 42);
        slot.kind = 'ember_spark';
        slot.x = targetPos.x + ((i / denom) - 0.5) * (isCrit ? 52 : 34) + (rng() - 0.5) * 10;
        slot.y = targetPos.y + 10 + (rng() - 0.5) * 22;
        slot.vx = horiz;
        slot.vy = -(95 + rng() * (isCrit ? 175 : 120));
        slot.ay = -145; // Negative gravity: blazing cinders rise skyward!
        slot.drag = 1.6;
        slot.size = (isCrit ? 5.2 : 4.0) + rng() * (isCrit ? 4.2 : 3.0);
        slot.angle = -Math.PI * 0.5 + (rng() - 0.5) * 0.6;
        slot.spin = (rng() - 0.5) * 7;
        slot.color =
          i % 3 === 0
            ? suppressCoreFlare
              ? PALETTE.amberPrimary
              : WARM_IVORY_GLOW
            : i % 3 === 1
              ? PALETTE.amberBright
              : PALETTE.elFire;
        slot.accentColor =
          slot.color === WARM_IVORY_GLOW ? PALETTE.amberBright : PALETTE.inkDeep;
      } else if (element === 'water') {
        const speed = (isCrit ? 175 : 130) + rng() * (isCrit ? 210 : 150);
        slot.kind = 'water_drop';
        slot.vx = Math.cos(angle) * speed;
        slot.vy = Math.sin(angle) * speed - (isCrit ? 110 : 75);
        slot.ay = 290; // Gravity-arcing water droplets
        slot.drag = 1.9;
        slot.size = (isCrit ? 5.0 : 3.8) + rng() * (isCrit ? 3.8 : 2.8);
        slot.angle = angle;
        slot.spin = 0;
        slot.color =
          i % 3 === 0
            ? suppressCoreFlare
              ? ivoryFallback
              : WARM_IVORY_GLOW
            : i % 2 === 0
              ? PALETTE.elWater
              : PALETTE.jadeBright;
        slot.accentColor =
          slot.color === WARM_IVORY_GLOW ? PALETTE.elWater : PALETTE.inkDeep;
      } else if (element === 'wood') {
        const speed = (isCrit ? 165 : 120) + rng() * (isCrit ? 200 : 145);
        slot.kind = 'leaf_blade';
        slot.vx = Math.cos(angle) * speed;
        slot.vy = Math.sin(angle) * speed - (isCrit ? 55 : 34);
        slot.ay = 75; // Gently swirling petal-leaf flutter
        slot.drag = 3.4;
        slot.size = (isCrit ? 5.8 : 4.6) + rng() * (isCrit ? 3.8 : 2.8);
        slot.angle = rng() * Math.PI * 2;
        slot.spin = (i % 2 === 0 ? 1 : -1) * (10 + rng() * 8);
        slot.color =
          i % 3 === 0 ? PALETTE.amberBright : i % 2 === 0 ? PALETTE.elWood : PALETTE.jadeBright;
        slot.accentColor =
          slot.color === WARM_IVORY_GLOW ? PALETTE.elWood : PALETTE.inkDeep;
      } else if (element === 'metal') {
        const speed = (isCrit ? 290 : 220) + rng() * (isCrit ? 260 : 190);
        slot.kind = 'metal_gleam';
        slot.vx = Math.cos(angle) * speed;
        slot.vy = Math.sin(angle) * speed;
        slot.ay = 35; // Ultra-fast linear steel needle ricochets
        slot.drag = 2.6;
        slot.size = (isCrit ? 6.2 : 4.8) + rng() * (isCrit ? 4.2 : 3.0);
        slot.angle = angle;
        slot.spin = 0;
        slot.color =
          i % 3 === 0
            ? suppressCoreFlare
              ? PALETTE.amberPrimary
              : WARM_IVORY_GLOW
            : i % 3 === 1
              ? PALETTE.elMetal
              : PALETTE.amberBright;
        slot.accentColor =
          slot.color === WARM_IVORY_GLOW ? PALETTE.elMetal : PALETTE.inkDeep;
      } else if (element === 'earth') {
        slot.kind = 'rock_chunk';
        slot.x = targetPos.x + ((i / denom) - 0.5) * (isCrit ? 58 : 38) + (rng() - 0.5) * 10;
        slot.y = targetPos.y + 16 + (rng() - 0.5) * 14;
        slot.vx = ((i / denom) - 0.5) * (isCrit ? 260 : 180) + (rng() - 0.5) * 55;
        slot.vy = -(isCrit ? 195 + rng() * 175 : 140 + rng() * 125);
        slot.ay = 420; // Heavy basalt gravity slamming stone chunks back down!
        slot.drag = 1.1;
        slot.size = (isCrit ? 6.0 : 4.6) + rng() * (isCrit ? 4.0 : 2.8);
        slot.angle = rng() * Math.PI * 2;
        slot.spin = (rng() - 0.5) * 10;
        slot.color =
          i % 3 === 0 ? PALETTE.amberBright : i % 3 === 1 ? PALETTE.elEarth : PALETTE.inkMid;
        slot.accentColor = PALETTE.elEarth;
      } else {
        const speed = (isCrit ? 175 : 135) + rng() * (isCrit ? 240 : 190);
        const isInk = !isCrit && i % 3 === 0;
        slot.kind = isCrit ? (i % 4 === 0 ? 'diamond' : 'shard') : isInk ? 'ink_drop' : 'diamond';
        slot.vx = Math.cos(angle) * speed;
        slot.vy = Math.sin(angle) * speed - (isCrit ? 35 : 24);
        slot.ay = isCrit ? 260 : 220;
        slot.drag = isCrit ? 2.8 : 3.2;
        slot.size = isCrit ? 5 + rng() * 4.5 : isInk ? 4.5 + rng() * 3 : 4 + rng() * 3.5;
        slot.angle = angle;
        slot.spin = (rng() - 0.5) * (isCrit ? 12 : 9);
        slot.color = isInk
          ? PALETTE.inkWash
          : i % 2 === 0
            ? primaryColor
            : secondaryColor;
        slot.accentColor =
          slot.color === WARM_IVORY_GLOW ? PALETTE.amberBright : PALETTE.inkDeep;
      }

      if (suppressCoreFlare) {
        if (slot.color === WARM_IVORY_GLOW) {
          slot.color = ivoryFallback;
        }
        if (slot.accentColor === WARM_IVORY_GLOW) {
          slot.accentColor = PALETTE.amberPrimary;
        }
        slot.alpha = Math.min(slot.alpha, 0.65);
      }
    }
  }

  private triggerMiss(
    event: BattleEventView,
    targetPos: Point2D,
    dir: Point2D,
    rng: () => number,
    delayMs = 0,
  ): void {
    // Zero hitstop, zero camera shake, zero hit-flash
    const safeDelay = Number.isFinite(delayMs) ? clamp(delayMs, 0, 800) : 0;
    const startAge = safeDelay > 0 ? -safeDelay : 0;

    if (event.targetId) {
      this.pushUnitMotion({
        unitId: event.targetId,
        kind: 'miss_sidestep',
        ageMs: 0,
        durationMs: MISS_TOTAL_MS,
        delayMs: safeDelay,
        dirX: dir.x,
        dirY: dir.y,
        distance: 14,
        arcHeight: 0,
        seedPhase: 0,
        freezeDuringHitstop: false,
      });
    }

    this.pushStageEffect({
      kind: 'miss_ghost',
      ageMs: startAge,
      durationMs: MISS_TOTAL_MS,
      freezeDuringHitstop: false,
      x: targetPos.x,
      y: targetPos.y,
      sourceX: targetPos.x,
      sourceY: targetPos.y,
      auxX: dir.x,
      auxY: dir.y,
      color: PALETTE.inkWash,
      secondaryColor: PALETTE.borderStrong,
      angle: 0,
      scale: 1,
      seedPhase: rng() * Math.PI * 2,
      bindChancePct: 0,
      targetId: event.targetId,
      label: '',
      isHeavy: false,
    });

    this.spawnCallout(
      targetPos.x,
      targetPos.y + BATTLE_FIXED_ANCHORS.calloutOffsetY,
      '闪避',
      16,
      PALETTE.textSecondary,
      null,
      false,
      rng,
      event.targetId,
      'major',
      undefined,
      safeDelay,
      {
        category: 'other',
        priority: 3,
        numericTotal: null,
        damageKind: null,
        effectiveness: null,
      },
    );
  }

  private triggerShieldBreak(
    event: BattleEventView,
    targetPos: Point2D,
    dir: Point2D,
    rng: () => number,
    delayMs = 0,
  ): void {
    const safeDelay = Number.isFinite(delayMs) ? clamp(delayMs, 0, 800) : 0;
    const startAge = safeDelay > 0 ? -safeDelay : 0;
    const effectiveFlashDelay = this.resolveSyncedFlashDelayMs(safeDelay);
    const effectiveFlashStartAge = effectiveFlashDelay > 0 ? -effectiveFlashDelay : 0;
    const deferReproject = !this.reducedMotion || !this.hasSyncedPendingImpactFlash(event.targetId);
    this.scheduleHitstop(VFX_TIMING_MS.hitstopBreak, safeDelay, deferReproject);
    this.addCameraShake(8, 240, rng, safeDelay);

    if (event.targetId) {
      this.setUnitHitFlash(
        event.targetId,
        VFX_TIMING_MS.hitFlash,
        effectiveFlashDelay,
        safeDelay,
        targetPos.x,
        targetPos.y,
        event.sourceId,
        targetPos.x,
        targetPos.y,
      );
      this.pushUnitMotion({
        unitId: event.targetId,
        kind: 'recoil',
        ageMs: 0,
        durationMs: RECOIL_TOTAL_MS,
        delayMs: safeDelay,
        dirX: dir.x,
        dirY: dir.y,
        distance: 18,
        arcHeight: 0,
        seedPhase: 0,
        freezeDuringHitstop: true,
      });
    }

    const rowScale = targetRowScale(targetPos);
    const backRow = isBackRowX(targetPos.x);
    const flashAllowed = this.isImpactFlashAllowedAt(
      targetPos.x,
      targetPos.y,
      event.targetId,
      effectiveFlashStartAge,
      startAge,
    );
    const suppressCoreFlare = !flashAllowed;

    this.pushStageEffect({
      kind: 'frost_ring',
      ageMs: startAge,
      durationMs: 460,
      freezeDuringHitstop: true,
      x: targetPos.x,
      y: targetPos.y,
      sourceX: targetPos.x,
      sourceY: targetPos.y,
      auxX: 0,
      auxY: 0,
      color: PALETTE.elWater,
      secondaryColor: PALETTE.jadeBright,
      angle: rng() * Math.PI * 2,
      scale: 1.2 * rowScale,
      seedPhase: rng() * Math.PI * 2,
      bindChancePct: 0,
      targetId: event.targetId,
      label: '',
      isHeavy: true,
      isBackRow: backRow,
      suppressCoreFlare,
    });

    // Target-localized shatter core flash across hitstop + initial recoil
    if (!this.reducedMotion) {
      this.pushStageEffect({
        kind: 'impact_flash',
        ageMs: effectiveFlashStartAge,
        rawDelayMs: safeDelay,
        syncDelayWithHitstop: safeDelay > 0 && safeDelay < INTRA_BEAT_HITSTOP_SYNC_MAX_DELAY_MS,
        durationMs: 160,
        freezeDuringHitstop: false,
        x: targetPos.x,
        y: targetPos.y,
        sourceX: targetPos.x,
        sourceY: targetPos.y,
        auxX: 0,
        auxY: 0,
        color: PALETTE.elWater,
        secondaryColor: PALETTE.jadeBright,
        angle: rng() * Math.PI * 2,
        scale: 1.65 * rowScale,
        seedPhase: rng() * Math.PI * 2,
        bindChancePct: 0,
        targetId: event.targetId,
        sourceId: event.sourceId,
        label: '',
        isHeavy: true,
        isBackRow: backRow,
        isShieldBreak: true,
      });
    }

    // 24 big bright hexagonal elWater & jadeBright ice-jade barrier shatter shards (460ms)
    const shardCount = this.resolveParticleBurstCount(24);
    for (let i = 0; i < shardCount; i++) {
      const slot = this.acquireParticleSlot();
      if (!slot) break;

      const angle = (i / shardCount) * Math.PI * 2 + (rng() - 0.5) * 0.22;
      const speed = (135 + rng() * 255) * rowScale;
      const isWater = i % 2 === 0;

      slot.kind = 'hex_shard';
      slot.ageMs = startAge;
      slot.durationMs = 460;
      slot.x = targetPos.x + Math.cos(angle) * (24 + rng() * 22) * rowScale;
      slot.y = targetPos.y + Math.sin(angle) * (24 + rng() * 22) * rowScale;
      slot.vx = Math.cos(angle) * speed;
      slot.vy = Math.sin(angle) * speed - 38 * rowScale;
      slot.ay = 225 * rowScale;
      slot.drag = 2.2;
      slot.size = (6.5 + rng() * 5.0) * rowScale;
      slot.angle = rng() * Math.PI * 2;
      slot.spin = (rng() - 0.5) * 11;
      slot.color =
        i % 4 === 0
          ? suppressCoreFlare
            ? PALETTE.amberPrimary
            : WARM_IVORY_GLOW
          : isWater
            ? PALETTE.elWater
            : PALETTE.jadeBright;
      slot.accentColor = isWater ? PALETTE.jadeBright : PALETTE.textPrimary;
      slot.alpha = suppressCoreFlare ? 0.65 : 1;
      slot.freezeDuringHitstop = true;
      slot.suppressCoreFlare = suppressCoreFlare;
      slot.syncDelayWithHitstop =
        startAge < 0 && -startAge < INTRA_BEAT_HITSTOP_SYNC_MAX_DELAY_MS;
    }

    if (deferReproject) {
      this.reprojectSyncedPendingFlashes();
    }

    this.spawnCallout(
      targetPos.x,
      targetPos.y + BATTLE_FIXED_ANCHORS.calloutOffsetY - 4,
      '破盾',
      26,
      PALETTE.elWater,
      null,
      false,
      rng,
      event.targetId,
      'major',
      undefined,
      safeDelay,
      {
        category: 'break',
        priority: 5,
        numericTotal: null,
        damageKind: null,
        effectiveness: null,
      },
    );
  }

  private triggerWeaknessAdd(
    event: BattleEventView,
    targetPos: Point2D,
    rng: () => number,
    delayMs = 0,
  ): void {
    const safeDelay = Number.isFinite(delayMs) ? clamp(delayMs, 0, 800) : 0;
    const startAge = safeDelay > 0 ? -safeDelay : 0;
    const stacks =
      event.value !== null && Number.isFinite(event.value)
        ? Math.max(1, Math.round(event.value))
        : 1;
    const customLabel = normalizeEventLabel(event.label);
    let matchedStatusColor: string | undefined;
    for (let i = 0; i < STATUS_COLOR_MAP.length; i += 1) {
      const entry = STATUS_COLOR_MAP[i]!;
      if (customLabel.startsWith(entry[0])) {
        matchedStatusColor = entry[1];
        break;
      }
    }
    const isWeakness = matchedStatusColor === undefined;
    const calloutText = isWeakness ? `弱+${stacks}` : customLabel;
    const statusColor = matchedStatusColor ?? PALETTE.weaknessViolet;
    const isBack = isBackRowX(targetPos.x);
    const rowScale = targetRowScale(targetPos);

    if (isWeakness) {
      this.pushStageEffect({
        kind: 'weakness_glyph',
        ageMs: startAge,
        durationMs: WEAKNESS_TOTAL_MS,
        freezeDuringHitstop: false,
        x: targetPos.x,
        y: isBack ? targetPos.y - 2 : targetPos.y - 34,
        sourceX: targetPos.x,
        sourceY: isBack ? targetPos.y - 12 : targetPos.y - 58, // Drops 24px (10px back-row) over 220ms
        auxX: 0,
        auxY: isBack ? 10 : 24,
        color: statusColor,
        secondaryColor: PALETTE.textPrimary,
        angle: 0,
        scale: rowScale,
        seedPhase: rng() * Math.PI * 2,
        bindChancePct: 0,
        targetId: event.targetId,
        label: '',
        isHeavy: false,
        isBackRow: isBack,
        suppressCoreFlare: this.isReducedStimulus(),
      });
    } else if (customLabel.startsWith('印')) {
      this.pushStageEffect({
        kind: 'seal_stamp',
        ageMs: startAge,
        durationMs: 380,
        freezeDuringHitstop: false,
        x: targetPos.x,
        y: isBack ? targetPos.y + 8 : targetPos.y - 12,
        sourceX: targetPos.x,
        sourceY: isBack ? targetPos.y - 2 : targetPos.y - 44,
        auxX: 0,
        auxY: isBack ? 10 : 32,
        color: PALETTE.amberBright,
        secondaryColor: PALETTE.clanSeal,
        angle: 0,
        scale: rowScale,
        seedPhase: rng() * Math.PI * 2,
        bindChancePct: 0,
        targetId: event.targetId,
        label: '',
        isHeavy: stacks >= 2,
        isBackRow: isBack,
        suppressCoreFlare: this.isReducedStimulus(),
      });
    } else if (customLabel.startsWith('蚀')) {
      this.pushStageEffect({
        kind: 'corrode_burst',
        ageMs: startAge,
        durationMs: 360,
        freezeDuringHitstop: false,
        x: targetPos.x,
        y: targetPos.y,
        sourceX: targetPos.x,
        sourceY: targetPos.y,
        auxX: 0,
        auxY: 0,
        color: PALETTE.clanCorrode,
        secondaryColor: PALETTE.jadeBright,
        angle: rng() * Math.PI * 2,
        scale: 0.85 * rowScale,
        seedPhase: rng() * Math.PI * 2,
        bindChancePct: 0,
        targetId: event.targetId,
        label: '',
        isHeavy: false,
        isBackRow: isBack,
        suppressCoreFlare: this.isReducedStimulus(),
      });
    } else if (customLabel.startsWith('鸣') || customLabel.startsWith('余响')) {
      this.pushStageEffect({
        kind: 'echo_wave',
        ageMs: startAge,
        durationMs: 360,
        freezeDuringHitstop: false,
        x: targetPos.x,
        y: targetPos.y,
        sourceX: targetPos.x,
        sourceY: targetPos.y,
        auxX: 0,
        auxY: 0,
        color: PALETTE.clanEcho,
        secondaryColor: PALETTE.jadeBright,
        angle: 0,
        scale: 0.82 * rowScale,
        seedPhase: rng() * Math.PI * 2,
        bindChancePct: 0,
        targetId: event.targetId,
        label: '',
        isHeavy: false,
        isBackRow: isBack,
        suppressCoreFlare: this.isReducedStimulus(),
      });
    } else if (customLabel.startsWith('烬')) {
      const groundOffsetY = Math.round(24 * rowScale);
      this.pushStageEffect({
        kind: 'ember_flare',
        ageMs: startAge,
        durationMs: 360,
        freezeDuringHitstop: false,
        x: targetPos.x,
        y: targetPos.y + groundOffsetY,
        sourceX: targetPos.x,
        sourceY: targetPos.y + groundOffsetY,
        auxX: 0,
        auxY: 0,
        color: PALETTE.clanEmber,
        secondaryColor: PALETTE.amberBright,
        angle: 0,
        scale: 0.85 * rowScale,
        seedPhase: rng() * Math.PI * 2,
        bindChancePct: 0,
        targetId: event.targetId,
        label: '',
        isHeavy: false,
        isBackRow: isBack,
        suppressCoreFlare: this.isReducedStimulus(),
      });
    }

    // 6 status-tinted micro-diamonds
    const statusParticleCount = this.resolveParticleBurstCount(6);
    const statusAnchorY = isBack ? targetPos.y - 2 : targetPos.y - 34;
    for (let i = 0; i < statusParticleCount; i++) {
      const slot = this.acquireParticleSlot();
      if (!slot) break;

      const angle = (i / statusParticleCount) * Math.PI * 2 + (rng() - 0.5) * 0.35;
      const speed = (55 + rng() * 75) * rowScale;
      slot.kind = 'diamond';
      slot.ageMs = startAge;
      slot.durationMs = 300;
      slot.x = targetPos.x + (rng() - 0.5) * 10 * rowScale;
      slot.y = statusAnchorY + (rng() - 0.5) * 8 * rowScale;
      slot.vx = Math.cos(angle) * speed;
      slot.vy = Math.sin(angle) * speed + 18 * rowScale;
      slot.ay = 90 * rowScale;
      slot.drag = 3.0;
      slot.size = (3.2 + rng() * 2.4) * rowScale;
      slot.angle = angle;
      slot.spin = (rng() - 0.5) * 7;
      slot.color = statusColor;
      slot.accentColor = PALETTE.inkDeep;
      slot.alpha = 1;
      slot.freezeDuringHitstop = false;
    }

    const clarityStatusText = this.calloutClarity
      ? normalizeCompactStatusToken(calloutText)
      : calloutText;
    this.spawnCallout(
      targetPos.x,
      targetPos.y + BATTLE_FIXED_ANCHORS.calloutOffsetY + (this.calloutClarity ? 12 : -4),
      clarityStatusText,
      this.calloutClarity ? VIEWPORT.minFontPx : 13,
      statusColor,
      null,
      false,
      rng,
      event.targetId,
      'minor',
      this.calloutClarity ? CLARITY_MINOR_DURATION_MS : MINOR_CALLOUT_DURATION_MS,
      safeDelay,
      {
        category: 'status',
        priority: 1,
        numericTotal: null,
        damageKind: null,
        effectiveness: null,
        compactTokens: [clarityStatusText],
      },
    );
  }

  private triggerCorrodeTick(
    event: BattleEventView,
    targetPos: Point2D,
    rng: () => number,
    delayMs = 0,
  ): void {
    const safeDelay = Number.isFinite(delayMs) ? clamp(delayMs, 0, 800) : 0;
    const startAge = safeDelay > 0 ? -safeDelay : 0;

    if (event.targetId) {
      this.setUnitHitFlash(
        event.targetId,
        VFX_TIMING_MS.hitFlash,
        safeDelay,
        safeDelay,
        targetPos.x,
        targetPos.y,
        event.sourceId,
        targetPos.x,
        targetPos.y,
      );
      this.pushUnitMotion({
        unitId: event.targetId,
        kind: 'recoil',
        ageMs: 0,
        durationMs: 140,
        delayMs: safeDelay,
        dirX: 0,
        dirY: 1,
        distance: 6,
        arcHeight: 0,
        seedPhase: 0,
        freezeDuringHitstop: false,
      });
    }

    this.addCameraShake(1.6, 100, rng, safeDelay);

    const corrodeRowScale = targetRowScale(targetPos);
    const corrodeBackRow = isBackRowX(targetPos.x);
    this.pushStageEffect({
      kind: 'corrode_burst',
      ageMs: startAge,
      durationMs: 440,
      freezeDuringHitstop: false,
      x: targetPos.x,
      y: targetPos.y,
      sourceX: targetPos.x,
      sourceY: targetPos.y,
      auxX: 0,
      auxY: 0,
      color: PALETTE.clanCorrode,
      secondaryColor: PALETTE.jadeBright,
      angle: rng() * Math.PI * 2,
      scale: 1.08 * corrodeRowScale,
      seedPhase: rng() * Math.PI * 2,
      bindChancePct: 0,
      targetId: event.targetId,
      label: '',
      isHeavy: true,
      isBackRow: corrodeBackRow,
      suppressCoreFlare: this.isReducedStimulus(),
    });

    // 9 emerald acid droplets dissolving and dripping off the corroded target
    const corrodeDropCount = this.resolveParticleBurstCount(9);
    const corrodeDenom = Math.max(1, corrodeDropCount - 1);
    const corrodeDropBaseY = targetPos.y - (corrodeBackRow ? 6 : 16);
    for (let i = 0; i < corrodeDropCount; i++) {
      const slot = this.acquireParticleSlot();
      if (!slot) break;
      const spreadX = (((i / corrodeDenom) - 0.5) * 66 + (rng() - 0.5) * 10) * corrodeRowScale;
      slot.kind = 'ink_drop';
      slot.ageMs = startAge;
      slot.durationMs = 420;
      slot.x = targetPos.x + spreadX;
      slot.y = corrodeDropBaseY + (rng() - 0.5) * 28 * corrodeRowScale;
      slot.vx = (rng() - 0.5) * 38 * corrodeRowScale;
      slot.vy = (45 + rng() * 85) * corrodeRowScale;
      slot.ay = 220 * corrodeRowScale;
      slot.drag = 1.6;
      slot.size = (4.2 + rng() * 3.0) * corrodeRowScale;
      slot.angle = Math.PI * 0.5;
      slot.spin = (rng() - 0.5) * 4;
      slot.color = i % 3 === 0 ? PALETTE.jadeBright : PALETTE.clanCorrode;
      slot.accentColor = PALETTE.inkDeep;
      slot.alpha = 0.96;
      slot.freezeDuringHitstop = false;
    }

    const safeLabel = normalizeEventLabel(event.label);
    const corrodeNum =
      event.value === null
        ? extractLabelNumberSum(safeLabel)
        : extractPositiveInt(event.value);
    const valStr = formatCalloutNumber(event.value);
    const text = this.calloutClarity
      ? corrodeNum !== null
        ? `蚀 -${corrodeNum}`
        : '蚀'
      : safeLabel || (valStr ? `蚀 -${valStr}` : '蚀');
    this.spawnCallout(
      targetPos.x,
      targetPos.y + BATTLE_FIXED_ANCHORS.calloutOffsetY - 4,
      text,
      19,
      PALETTE.clanCorrode,
      null,
      false,
      rng,
      event.targetId,
      'major',
      undefined,
      safeDelay,
      {
        category: 'damage',
        priority: 3,
        numericTotal: corrodeNum,
        damageKind: 'corrode',
        effectiveness: null,
      },
    );
  }

  private triggerEchoDischarge(
    event: BattleEventView,
    sourcePos: Point2D,
    targetPos: Point2D,
    dir: Point2D,
    rng: () => number,
    delayMs = 0,
  ): void {
    const safeDelay = Number.isFinite(delayMs) ? clamp(delayMs, 0, 800) : 0;
    const startAge = safeDelay > 0 ? -safeDelay : 0;
    const safeLabel = normalizeEventLabel(event.label);
    const echoNum =
      event.value === null
        ? extractLabelNumberSum(safeLabel)
        : extractPositiveInt(event.value);
    const isHeavyEcho = echoNum === null || echoNum >= 10;
    const effectiveFlashDelay = this.resolveSyncedFlashDelayMs(safeDelay);
    const effectiveFlashStartAge = effectiveFlashDelay > 0 ? -effectiveFlashDelay : 0;
    const deferReproject = !this.hasSyncedPendingImpactFlash(event.targetId);
    this.scheduleHitstop(VFX_TIMING_MS.hitstopLight, safeDelay, deferReproject);
    this.addCameraShake(isHeavyEcho ? 2.8 : 1.8, isHeavyEcho ? 130 : 100, rng, safeDelay);

    if (event.targetId) {
      this.setUnitHitFlash(
        event.targetId,
        VFX_TIMING_MS.hitFlash,
        effectiveFlashDelay,
        safeDelay,
        targetPos.x,
        targetPos.y,
        event.sourceId,
        sourcePos.x,
        sourcePos.y,
      );
      this.pushUnitMotion({
        unitId: event.targetId,
        kind: 'recoil',
        ageMs: 0,
        durationMs: RECOIL_TOTAL_MS,
        delayMs: safeDelay,
        dirX: dir.x,
        dirY: dir.y,
        distance: 12,
        arcHeight: 0,
        seedPhase: 0,
        freezeDuringHitstop: true,
      });
    }

    const echoRowScale = targetRowScale(targetPos);
    this.pushStageEffect({
      kind: 'echo_wave',
      ageMs: startAge,
      durationMs: 460,
      freezeDuringHitstop: true,
      x: targetPos.x,
      y: targetPos.y,
      sourceX: sourcePos.x,
      sourceY: sourcePos.y,
      auxX: dir.x,
      auxY: dir.y,
      color: PALETTE.clanEcho,
      secondaryColor: PALETTE.jadeBright,
      angle: Math.atan2(dir.y, dir.x),
      scale: (isHeavyEcho ? 1.15 : 0.96) * echoRowScale,
      seedPhase: rng() * Math.PI * 2,
      bindChancePct: 0,
      targetId: event.targetId,
      label: '',
      isHeavy: isHeavyEcho,
      isBackRow: isBackRowX(targetPos.x),
      suppressCoreFlare: this.isReducedStimulus(),
    });

    // Moonlit lunar-chime diamond resonance shards radiating symmetrically (10 heavy / 6 routine)
    const echoShardCount = this.resolveParticleBurstCount(isHeavyEcho ? 10 : 6);
    const echoSpawnRadius = 16 * echoRowScale;
    for (let i = 0; i < echoShardCount; i++) {
      const slot = this.acquireParticleSlot();
      if (!slot) break;
      const angle = (i / echoShardCount) * Math.PI * 2 + (rng() - 0.5) * 0.2;
      const speed = (115 + rng() * 140) * echoRowScale;
      slot.kind = 'diamond';
      slot.ageMs = startAge;
      slot.durationMs = 380;
      slot.x = targetPos.x + Math.cos(angle) * echoSpawnRadius;
      slot.y = targetPos.y + Math.sin(angle) * echoSpawnRadius;
      slot.vx = Math.cos(angle) * speed;
      slot.vy = Math.sin(angle) * speed;
      slot.ay = 0;
      slot.drag = 3.4;
      slot.size = (4.0 + rng() * 3.0) * echoRowScale;
      slot.angle = angle;
      slot.spin = (rng() - 0.5) * 8;
      slot.color = i % 2 === 0 ? PALETTE.clanEcho : PALETTE.jadeBright;
      slot.accentColor = PALETTE.inkDeep;
      slot.alpha = 0.96;
      slot.freezeDuringHitstop = true;
      slot.syncDelayWithHitstop =
        startAge < 0 && -startAge < INTRA_BEAT_HITSTOP_SYNC_MAX_DELAY_MS;
    }

    if (deferReproject) {
      this.reprojectSyncedPendingFlashes();
    }

    const valStr = formatCalloutNumber(event.value);
    const text = this.calloutClarity
      ? echoNum !== null
        ? `回声 ${echoNum}`
        : '回声'
      : safeLabel || (valStr ? `余响 ${valStr}` : '余响');
    this.spawnCallout(
      targetPos.x,
      targetPos.y + BATTLE_FIXED_ANCHORS.calloutOffsetY - 6,
      text,
      21,
      PALETTE.elMetal,
      null,
      false,
      rng,
      event.targetId,
      'major',
      undefined,
      safeDelay,
      {
        category: 'damage',
        priority: 4,
        numericTotal: echoNum,
        damageKind: 'echo',
        effectiveness: null,
      },
    );
  }

  private triggerEmberRecoil(
    event: BattleEventView,
    targetPos: Point2D,
    rng: () => number,
    delayMs = 0,
  ): void {
    const safeDelay = Number.isFinite(delayMs) ? clamp(delayMs, 0, 800) : 0;
    const startAge = safeDelay > 0 ? -safeDelay : 0;

    if (event.targetId) {
      this.setUnitHitFlash(
        event.targetId,
        VFX_TIMING_MS.hitFlash,
        safeDelay,
        safeDelay,
        targetPos.x,
        targetPos.y,
        event.sourceId,
        targetPos.x,
        targetPos.y,
      );
      this.pushUnitMotion({
        unitId: event.targetId,
        kind: 'rage_surge',
        ageMs: 0,
        durationMs: 200,
        delayMs: safeDelay,
        dirX: 1,
        dirY: 0,
        distance: 2,
        arcHeight: 0,
        seedPhase: rng() * Math.PI * 2,
        freezeDuringHitstop: false,
        isBindFailRage: false,
      });
    }

    const isBack = isBackRowX(targetPos.x);
    const rowScale = targetRowScale(targetPos);
    const groundOffsetY = Math.round(30 * rowScale);
    this.pushStageEffect({
      kind: 'ember_flare',
      ageMs: startAge,
      durationMs: 420,
      freezeDuringHitstop: false,
      x: targetPos.x,
      y: targetPos.y + groundOffsetY,
      sourceX: targetPos.x,
      sourceY: targetPos.y + groundOffsetY,
      auxX: 0,
      auxY: 0,
      color: PALETTE.clanEmber,
      secondaryColor: PALETTE.amberBright,
      angle: 0,
      scale: 1.1 * rowScale,
      seedPhase: rng() * Math.PI * 2,
      bindChancePct: 0,
      targetId: event.targetId,
      label: '',
      isHeavy: true,
      isBackRow: isBack,
      suppressCoreFlare: this.isReducedStimulus(),
    });

    // 8 ascending warm ember sparks lifting from the caster's brazier
    const emberSparkCount = this.resolveParticleBurstCount(8);
    const emberDenom = Math.max(1, emberSparkCount - 1);
    const emberBaseY = targetPos.y + groundOffsetY - 4 * rowScale;
    for (let i = 0; i < emberSparkCount; i++) {
      const slot = this.acquireParticleSlot();
      if (!slot) break;
      const spreadX = (((i / emberDenom) - 0.5) * 58 + (rng() - 0.5) * 8) * rowScale;
      slot.kind = 'shard';
      slot.ageMs = startAge;
      slot.durationMs = 390;
      slot.x = targetPos.x + spreadX;
      slot.y = emberBaseY - rng() * 18 * rowScale;
      slot.vx = (rng() - 0.5) * 34 * rowScale;
      slot.vy = -(95 + rng() * 90) * rowScale;
      slot.ay = -25 * rowScale;
      slot.drag = 1.6;
      slot.size = (3.8 + rng() * 2.8) * rowScale;
      slot.angle = -Math.PI * 0.5;
      slot.spin = (rng() - 0.5) * 5;
      slot.color = i % 3 === 0 ? PALETTE.amberBright : PALETTE.clanEmber;
      slot.accentColor = PALETTE.inkDeep;
      slot.alpha = 0.96;
      slot.freezeDuringHitstop = false;
    }

    const emberNum = extractPositiveInt(event.value);
    const valStr = formatCalloutNumber(event.value);
    const text = normalizeEventLabel(event.label) || (valStr ? `燃血 -${valStr}` : '燃血');
    this.spawnCallout(
      targetPos.x,
      targetPos.y + BATTLE_FIXED_ANCHORS.calloutOffsetY - 2,
      text,
      18,
      PALETTE.clanEmber,
      null,
      false,
      rng,
      event.targetId,
      'major',
      undefined,
      safeDelay,
      {
        category: 'other',
        priority: 3,
        numericTotal: emberNum,
        damageKind: null,
        effectiveness: null,
      },
    );
  }

  private triggerHeal(
    event: BattleEventView,
    targetPos: Point2D,
    rng: () => number,
    delayMs = 0,
  ): void {
    const safeDelay = Number.isFinite(delayMs) ? clamp(delayMs, 0, 800) : 0;
    const startAge = safeDelay > 0 ? -safeDelay : 0;

    if (event.targetId) {
      this.pushUnitMotion({
        unitId: event.targetId,
        kind: 'heal_lift',
        ageMs: 0,
        durationMs: 300,
        delayMs: safeDelay,
        dirX: 0,
        dirY: -1,
        distance: 4,
        arcHeight: 0,
        seedPhase: 0,
        freezeDuringHitstop: false,
      });
    }

    const rowScale = targetRowScale(targetPos);
    const backRow = isBackRowX(targetPos.x);
    const rippleY = targetPos.y + Math.round(38 * rowScale);

    this.pushStageEffect({
      kind: 'heal_ripple',
      ageMs: startAge,
      durationMs: HEAL_RIPPLE_MS,
      freezeDuringHitstop: false,
      x: targetPos.x,
      y: rippleY,
      sourceX: targetPos.x,
      sourceY: rippleY,
      auxX: 0,
      auxY: 0,
      color: PALETTE.allyTeal,
      secondaryColor: PALETTE.jadeBright,
      angle: 0,
      scale: rowScale,
      seedPhase: rng() * Math.PI * 2,
      bindChancePct: 0,
      targetId: event.targetId,
      label: '',
      isHeavy: false,
      isBackRow: backRow,
    });

    // 9 gently rising jadeBright vertical diamond particles
    const healParticleCount = this.resolveParticleBurstCount(9);
    const healDenom = Math.max(1, healParticleCount - 1);
    for (let i = 0; i < healParticleCount; i++) {
      const slot = this.acquireParticleSlot();
      if (!slot) break;

      const spreadX = (((i / healDenom) - 0.5) * 62 + (rng() - 0.5) * 10) * rowScale;
      slot.kind = 'diamond';
      slot.ageMs = startAge;
      slot.durationMs = 360;
      slot.x = targetPos.x + spreadX;
      slot.y = targetPos.y + (30 - rng() * 24) * rowScale;
      slot.vx = (rng() - 0.5) * 18 * rowScale;
      slot.vy = -(75 + rng() * 65) * rowScale;
      slot.ay = -20 * rowScale;
      slot.drag = 1.2;
      slot.size = (3.6 + rng() * 2.6) * rowScale;
      slot.angle = 0;
      slot.spin = 0;
      slot.color = i % 3 === 0 ? PALETTE.allyTeal : PALETTE.jadeBright;
      slot.accentColor = PALETTE.inkDeep;
      slot.alpha = 0.95;
      slot.freezeDuringHitstop = false;
    }

    const amount =
      event.value !== null && Number.isFinite(event.value)
        ? Math.max(0, Math.round(event.value))
        : null;
    this.spawnCallout(
      targetPos.x,
      targetPos.y + BATTLE_FIXED_ANCHORS.calloutOffsetY,
      amount !== null ? `+${amount}` : '+回复',
      18,
      PALETTE.allyTeal,
      null,
      false,
      rng,
      event.targetId,
      'major',
      undefined,
      safeDelay,
      {
        category: 'heal',
        priority: 3,
        numericTotal: amount !== null && amount > 0 ? amount : null,
        damageKind: null,
        effectiveness: null,
      },
    );
  }

  private triggerSwap(
    event: BattleEventView,
    sourcePos: Point2D,
    targetPos: Point2D,
    rng: () => number,
    delayMs = 0,
    element: ElementId | null = null,
  ): void {
    const safeDelay = Number.isFinite(delayMs) ? clamp(delayMs, 0, 800) : 0;
    const startAge = safeDelay > 0 ? -safeDelay : 0;
    const dx = targetPos.x - sourcePos.x;
    const dy = targetPos.y - sourcePos.y;
    const rawDist = Math.hypot(dx, dy);
    const swapDist = rawDist > 4 ? clamp(rawDist * 0.45, 36, 72) : 48;
    const retreatDir =
      rawDist > 4
        ? { x: dx / rawDist, y: dy / rawDist }
        : normalizeDirection(0, 0, -1, -0.25);

    if (event.sourceId) {
      this.pushUnitMotion({
        unitId: event.sourceId,
        kind: 'swap_retreat',
        ageMs: 0,
        durationMs: SWAP_RETREAT_MS,
        delayMs: safeDelay,
        dirX: retreatDir.x,
        dirY: retreatDir.y,
        distance: swapDist,
        arcHeight: 24,
        seedPhase: 0,
        freezeDuringHitstop: false,
      });
    }

    if (event.targetId) {
      this.pushUnitMotion({
        unitId: event.targetId,
        kind: 'swap_enter',
        ageMs: 0,
        durationMs: SWAP_ENTER_MS,
        delayMs: safeDelay,
        dirX: retreatDir.x,
        dirY: retreatDir.y,
        distance: swapDist,
        arcHeight: 18,
        seedPhase: 0,
        freezeDuringHitstop: false,
      });
    }

    // Amber pedestal seal ring at the front landing pedestal (sourcePos)
    const pedestalX = sourcePos.x;
    const pedestalY = sourcePos.y + 38;
    const safeElement: ElementId | null = isValidElementId(element) ? element : null;
    this.pushStageEffect({
      kind: 'swap_pedestal',
      ageMs: startAge,
      durationMs: SWAP_SEAL_MS,
      freezeDuringHitstop: false,
      x: pedestalX,
      y: pedestalY,
      sourceX: sourcePos.x,
      sourceY: sourcePos.y,
      auxX: targetPos.x,
      auxY: targetPos.y,
      color: PALETTE.amberPrimary,
      secondaryColor: PALETTE.amberBright,
      angle: rng() * Math.PI * 2,
      scale: 1,
      seedPhase: rng() * Math.PI * 2,
      bindChancePct: 0,
      targetId: event.targetId,
      label: '',
      isHeavy: false,
      element: safeElement,
    });

    const swapParticleCount = this.resolveParticleBurstCount(6);
    for (let i = 0; i < swapParticleCount; i++) {
      const slot = this.acquireParticleSlot();
      if (!slot) break;
      const angle = (i / swapParticleCount) * Math.PI * 2 + rng() * 0.4;
      slot.kind = 'diamond';
      slot.ageMs = startAge;
      slot.durationMs = 280;
      slot.x = pedestalX + Math.cos(angle) * 28;
      slot.y = pedestalY + Math.sin(angle) * 11;
      slot.vx = Math.cos(angle) * 32;
      slot.vy = -(45 + rng() * 40);
      slot.ay = 20;
      slot.drag = 2.0;
      slot.size = 3.2 + rng() * 2;
      slot.angle = 0;
      slot.spin = (rng() - 0.5) * 4;
      slot.color = i % 2 === 0 ? PALETTE.amberPrimary : PALETTE.amberBright;
      slot.accentColor = PALETTE.inkDeep;
      slot.alpha = 0.9;
      slot.freezeDuringHitstop = false;
    }

    this.spawnCallout(
      sourcePos.x,
      sourcePos.y + BATTLE_FIXED_ANCHORS.calloutOffsetY,
      '换阵',
      16,
      PALETTE.textSecondary,
      null,
      false,
      rng,
      event.targetId,
      'major',
      undefined,
      safeDelay,
      {
        category: 'other',
        priority: 2,
        numericTotal: null,
        damageKind: null,
        effectiveness: null,
      },
    );
  }

  private triggerBindAttempt(
    event: BattleEventView,
    targetPos: Point2D,
    bindChancePct: number | undefined,
    rng: () => number,
  ): void {
    this.cancelPendingBindClears(event.targetId);
    this.clearBindAttemptForTarget(event.targetId);

    const rawChancePct =
      bindChancePct !== undefined && Number.isFinite(bindChancePct)
        ? bindChancePct
        : event.value !== null && Number.isFinite(event.value)
          ? event.value
          : 60;
    const visualChancePct = clamp(rawChancePct, 0, 100);

    const backRow = isBackRowX(targetPos.x);
    const rowScale = targetRowScale(targetPos);

    this.pushStageEffect({
      kind: 'bind_attempt',
      ageMs: 0,
      durationMs: VFX_TIMING_MS.bindAttemptTotal,
      freezeDuringHitstop: false,
      x: targetPos.x,
      y: targetPos.y,
      sourceX: targetPos.x,
      sourceY: targetPos.y,
      auxX: 0,
      auxY: 0,
      color: PALETTE.amberPrimary,
      secondaryColor: PALETTE.amberMuted,
      angle: rng() * Math.PI * 2,
      scale: 1,
      seedPhase: rng() * Math.PI * 2,
      bindChancePct: visualChancePct,
      targetId: event.targetId,
      label: '',
      isHeavy: false,
      isBackRow: backRow,
    });

    if (event.targetId) {
      this.pushUnitMotion({
        unitId: event.targetId,
        kind: 'bind_tremor',
        ageMs: 0,
        durationMs: VFX_TIMING_MS.bindAttemptTotal - BIND_CONVERGE_MS, // 300ms hold
        delayMs: BIND_CONVERGE_MS, // starts at 420ms
        dirX: 1,
        dirY: 0,
        distance: 1.5,
        arcHeight: 0,
        seedPhase: rng() * Math.PI * 2,
        freezeDuringHitstop: false,
      });
    }

    // Floating factor sparks converging into target center over 420ms
    const factorColors = [
      PALETTE.weaknessViolet,
      PALETTE.amberPrimary,
      PALETTE.allyTeal,
    ] as const;
    const convergeCount = this.resolveParticleBurstCount(12);
    const endRadius = 28 * rowScale;
    for (let i = 0; i < convergeCount; i++) {
      const slot = this.acquireParticleSlot();
      if (!slot) break;

      const angle = (i / convergeCount) * Math.PI * 2 + (rng() - 0.5) * 0.25;
      const startRadius = backRow ? 29 + rng() * 9 : 110 + rng() * 44;
      const sx = targetPos.x + Math.cos(angle) * startRadius;
      const sy = targetPos.y + Math.sin(angle) * startRadius;
      const perpAngle = angle + Math.PI * 0.5;
      const curveBend = (i % 2 === 0 ? 1 : -1) * (24 + rng() * 18) * rowScale;

      slot.kind = 'converge_spark';
      slot.ageMs = 0;
      slot.durationMs = BIND_CONVERGE_MS;
      slot.startX = sx;
      slot.startY = sy;
      slot.ctrlX = (sx + targetPos.x) * 0.5 + Math.cos(perpAngle) * curveBend;
      slot.ctrlY = (sy + targetPos.y) * 0.5 + Math.sin(perpAngle) * curveBend;
      slot.endX = targetPos.x + Math.cos(angle) * endRadius;
      slot.endY = targetPos.y + Math.sin(angle) * endRadius;
      slot.x = sx;
      slot.y = sy;
      slot.vx = 0;
      slot.vy = 0;
      slot.ay = 0;
      slot.drag = 0;
      slot.size = (3.5 + rng() * 2.2) * rowScale;
      slot.angle = angle;
      slot.spin = 6;
      slot.color = factorColors[i % factorColors.length] ?? PALETTE.amberBright;
      slot.accentColor = PALETTE.amberBright;
      slot.alpha = 1;
      slot.freezeDuringHitstop = false;
    }
  }

  private triggerBindSuccess(
    event: BattleEventView,
    targetPos: Point2D,
    codexPos: Point2D,
    rng: () => number,
    delayMs = 0,
  ): void {
    const safeDelay = Number.isFinite(delayMs) ? clamp(delayMs, 0, 800) : 0;
    const startAge = safeDelay > 0 ? -safeDelay : 0;
    let clearedTargetId: string | null;
    if (safeDelay === 0) {
      this.cancelPendingBindClears(event.targetId);
      clearedTargetId = this.clearBindAttemptForTarget(event.targetId);
    } else {
      clearedTargetId = this.findActiveBindAttemptTargetId(event.targetId);
    }
    const resolvedTargetId = event.targetId ?? clearedTargetId;
    if (safeDelay > 0) {
      this.schedulePendingBindClear(safeDelay, resolvedTargetId);
    }

    const governorSuppressed = this.wouldExceedFlashRateAt(safeDelay);
    const flashAllowed =
      !this.isReducedStimulus() &&
      !this.reducedMotion &&
      !governorSuppressed;
    const suppressCoreFlare = !flashAllowed;

    const backRow = isBackRowX(targetPos.x);
    const rowScale = targetRowScale(targetPos);

    this.pushStageEffect({
      kind: 'bind_success',
      ageMs: startAge,
      durationMs: VFX_TIMING_MS.bindSuccessTotal,
      freezeDuringHitstop: false,
      x: targetPos.x,
      y: targetPos.y,
      sourceX: targetPos.x,
      sourceY: targetPos.y,
      auxX: codexPos.x,
      auxY: codexPos.y,
      color: PALETTE.amberBright,
      secondaryColor: PALETTE.amberPrimary,
      angle: 0,
      scale: 1,
      seedPhase: rng() * Math.PI * 2,
      bindChancePct: 100,
      targetId: resolvedTargetId,
      label: '',
      isHeavy: true,
      isBackRow: backRow,
      suppressCoreFlare,
    });

    if (resolvedTargetId) {
      this.pushUnitMotion({
        unitId: resolvedTargetId,
        kind: 'bind_dissolve',
        ageMs: 0,
        durationMs: BIND_DISSOLVE_HOLD_TOTAL_MS,
        delayMs: safeDelay,
        dirX: 0,
        dirY: -1,
        distance: 10,
        arcHeight: 0,
        seedPhase: 0,
        freezeDuringHitstop: false,
      });
    }

    // 14 radiant jade/amber resonance motes dispersing cleanly from the sealed target (3 under reducedStimulus)
    const bindMoteCount = this.reducedMotion ? 0 : this.isReducedStimulus() ? 3 : 14;
    for (let i = 0; i < bindMoteCount; i++) {
      const slot = this.acquireParticleSlot();
      if (!slot) break;

      const angle = (i / bindMoteCount) * Math.PI * 2 + (rng() - 0.5) * 0.24;
      const speed = (64 + rng() * 110) * rowScale;
      slot.kind = 'diamond';
      slot.ageMs = startAge;
      slot.durationMs = VFX_TIMING_MS.bindSuccessTotal;
      slot.x = targetPos.x + Math.cos(angle) * 12 * rowScale;
      slot.y = targetPos.y + Math.sin(angle) * 12 * rowScale;
      slot.vx = Math.cos(angle) * speed;
      slot.vy = Math.sin(angle) * speed - 26 * rowScale;
      slot.ay = -22 * rowScale;
      slot.drag = 2.1;
      slot.size = (4.4 + rng() * 3.2) * rowScale;
      slot.angle = angle;
      slot.spin = (rng() - 0.5) * 6;
      slot.color =
        i % 3 === 0 ? PALETTE.jadeBright : i % 3 === 1 ? PALETTE.amberBright : PALETTE.amberPrimary;
      slot.accentColor = PALETTE.inkDeep;
      slot.alpha = governorSuppressed ? 0.65 : 1;
      slot.freezeDuringHitstop = false;
      slot.suppressCoreFlare = suppressCoreFlare;
    }

    // 14 golden-jade seal rune shards arcing toward codexTargetPos (total = 28 particles; 6 under reducedStimulus)
    const bindShardCount = this.reducedMotion ? 0 : this.isReducedStimulus() ? 3 : 14;
    for (let i = 0; i < bindShardCount; i++) {
      const slot = this.acquireParticleSlot();
      if (!slot) break;

      const spreadAngle = (i / bindShardCount) * Math.PI * 2 + rng() * 0.28;
      const sx = targetPos.x + Math.cos(spreadAngle) * (12 + rng() * 24) * rowScale;
      const sy = targetPos.y + Math.sin(spreadAngle) * (12 + rng() * 24) * rowScale;
      const midX = clamp(
        (sx + codexPos.x) * 0.5 + (rng() - 0.5) * 145,
        VIEWPORT.safePadding,
        VIEWPORT.width - VIEWPORT.safePadding,
      );
      const midY = clamp(
        (sy + codexPos.y) * 0.5 - (68 + rng() * 98),
        VIEWPORT.safePadding,
        VIEWPORT.height - VIEWPORT.safePadding,
      );

      slot.kind = 'codex_shard';
      slot.ageMs = startAge;
      slot.durationMs = 260 + Math.floor(rng() * 115);
      slot.startX = sx;
      slot.startY = sy;
      slot.ctrlX = midX;
      slot.ctrlY = midY;
      slot.endX = codexPos.x;
      slot.endY = codexPos.y;
      slot.x = sx;
      slot.y = sy;
      slot.vx = 0;
      slot.vy = 0;
      slot.ay = 0;
      slot.drag = 0;
      slot.size = (5.0 + rng() * 2.6) * rowScale;
      slot.angle = Math.atan2(midY - sy, midX - sx);
      slot.spin = 8;
      slot.color =
        i % 4 === 0 ? PALETTE.jadeBright : i % 3 === 0 ? PALETTE.textPrimary : PALETTE.amberBright;
      slot.accentColor = i % 4 === 0 ? PALETTE.jadeMid : PALETTE.amberPrimary;
      slot.alpha = governorSuppressed ? 0.65 : 1;
      slot.freezeDuringHitstop = false;
      slot.suppressCoreFlare = suppressCoreFlare;
    }

    this.spawnCallout(
      targetPos.x,
      targetPos.y + BATTLE_FIXED_ANCHORS.calloutOffsetY,
      '结契成功 · 入谱',
      20,
      PALETTE.amberBright,
      null,
      true,
      rng,
      resolvedTargetId,
      'major',
      undefined,
      safeDelay,
      {
        category: 'other',
        priority: 5,
        numericTotal: null,
        damageKind: null,
        effectiveness: null,
      },
    );
  }

  private triggerBindFailRage(
    event: BattleEventView,
    targetPos: Point2D,
    rng: () => number,
    delayMs = 0,
  ): void {
    const safeDelay = Number.isFinite(delayMs) ? clamp(delayMs, 0, 800) : 0;
    const startAge = safeDelay > 0 ? -safeDelay : 0;
    const isCalmBreakout = typeof event.label === 'string' && event.label.includes('挣脱');
    let clearedTargetId: string | null;
    if (safeDelay === 0) {
      this.cancelPendingBindClears(event.targetId);
      clearedTargetId = this.clearBindAttemptForTarget(event.targetId);
    } else {
      clearedTargetId = this.findActiveBindAttemptTargetId(event.targetId);
    }
    const resolvedTargetId = event.targetId ?? clearedTargetId;
    if (safeDelay > 0) {
      this.schedulePendingBindClear(safeDelay, resolvedTargetId);
    }
    if (isCalmBreakout) {
      this.addCameraShake(1.5, 80, rng, safeDelay);
    } else {
      this.addCameraShake(4, 140, rng, safeDelay);
    }

    const backRow = isBackRowX(targetPos.x);
    const rowScale = targetRowScale(targetPos);

    this.pushStageEffect({
      kind: 'bind_fail_rage',
      ageMs: startAge,
      durationMs: VFX_TIMING_MS.bindFailTotal,
      freezeDuringHitstop: false,
      x: targetPos.x,
      y: targetPos.y,
      sourceX: targetPos.x,
      sourceY: targetPos.y,
      auxX: 0,
      auxY: 0,
      color: isCalmBreakout ? PALETTE.textSecondary : PALETTE.dangerCoral,
      secondaryColor: isCalmBreakout ? PALETTE.amberMuted : PALETTE.amberBright,
      angle: rng() * Math.PI * 2,
      scale: 1,
      seedPhase: rng() * Math.PI * 2,
      bindChancePct: 0,
      targetId: resolvedTargetId,
      label: '',
      isHeavy: !isCalmBreakout,
      isBackRow: backRow,
    });

    if (!isCalmBreakout && resolvedTargetId) {
      this.pushUnitMotion({
        unitId: resolvedTargetId,
        kind: 'rage_surge',
        ageMs: 0,
        durationMs: 260,
        delayMs: safeDelay,
        dirX: 1,
        dirY: 0,
        distance: 2.5,
        arcHeight: 0,
        seedPhase: rng() * Math.PI * 2,
        freezeDuringHitstop: false,
        isBindFailRage: true,
      });
    }

    // Calm breakout: 4 muted slate/amber seal-break shards; enraged failure: 8 sharp coral/amber rage shards (Protanopia-safe high contrast)
    const rageShardCount = this.resolveParticleBurstCount(isCalmBreakout ? 4 : 8);
    const rageDenom = Math.max(1, rageShardCount - 1);
    for (let i = 0; i < rageShardCount; i++) {
      const slot = this.acquireParticleSlot();
      if (!slot) break;

      const angle = -Math.PI * 0.85 + (i / rageDenom) * Math.PI * 0.7 + (rng() - 0.5) * 0.16;
      const speed = (110 + rng() * 145) * rowScale;
      slot.kind = 'shard';
      slot.ageMs = startAge;
      slot.durationMs = 380;
      slot.x = targetPos.x + (rng() - 0.5) * 34 * rowScale;
      slot.y = targetPos.y + (rng() - 0.5) * 20 * rowScale;
      slot.vx = Math.cos(angle) * speed;
      slot.vy = Math.sin(angle) * speed - 40 * rowScale;
      slot.ay = 80 * rowScale;
      slot.drag = 2.0;
      slot.size = (4.6 + rng() * 3.4) * rowScale;
      slot.angle = angle;
      slot.spin = (rng() - 0.5) * 9;
      slot.color = isCalmBreakout
        ? i % 2 === 0
          ? PALETTE.textSecondary
          : PALETTE.amberPrimary
        : i % 2 === 0
          ? PALETTE.dangerCoral
          : PALETTE.amberBright;
      slot.accentColor = PALETTE.inkDeep;
      slot.alpha = 1;
      slot.freezeDuringHitstop = false;
    }

    this.spawnCallout(
      targetPos.x,
      targetPos.y + BATTLE_FIXED_ANCHORS.calloutOffsetY,
      isCalmBreakout ? '结契未成 · 挣脱' : '结契失败 · 激怒',
      isCalmBreakout ? 17 : 18,
      isCalmBreakout ? PALETTE.textSecondary : PALETTE.dangerCoral,
      null,
      false,
      rng,
      resolvedTargetId,
      'major',
      undefined,
      safeDelay,
      {
        category: 'other',
        priority: 3,
        numericTotal: null,
        damageKind: null,
        effectiveness: null,
      },
    );
  }

  private triggerBossIntro(event: BattleEventView, rng: () => number): void {
    // Replace any previous boss intro so vignette never double-stacks
    this.skipBossIntro();

    this.pushStageEffect({
      kind: 'boss_intro',
      ageMs: 0,
      durationMs: VFX_TIMING_MS.bossIntroTotal,
      freezeDuringHitstop: false,
      x: VIEWPORT.width * 0.5,
      y: VIEWPORT.height * 0.44,
      sourceX: 0,
      sourceY: 0,
      auxX: 0,
      auxY: 0,
      color: PALETTE.amberPrimary,
      secondaryColor: PALETTE.dangerCoral,
      angle: 0,
      scale: 1,
      seedPhase: rng() * Math.PI * 2,
      bindChancePct: 0,
      targetId: event.targetId,
      label: normalizeEventLabel(event.label) || '镇庭首领',
      isHeavy: true,
    });
  }

  // ---------------------------------------------------------------------------
  // Internal State Helpers & Fixed-Pool Management
  // ---------------------------------------------------------------------------

  private pruneSameBeatResistedDeflect(strike: StageEffect): void {
    for (let i = this.stageEffects.length - 1; i >= 0; i--) {
      const other = this.stageEffects[i];
      if (other === undefined || other.kind !== 'resisted_deflect') {
        continue;
      }
      const sameTarget =
        strike.targetId !== null && other.targetId !== null
          ? other.targetId === strike.targetId
          : Math.abs(other.x - strike.x) <= 24 && Math.abs(other.y - strike.y) <= 24;
      if (sameTarget && Math.abs(other.ageMs - strike.ageMs) <= 30) {
        this.stageEffects.splice(i, 1);
      }
    }
  }

  private applyHitstop(durationMs: number): void {
    if (this.reducedMotion) {
      return;
    }
    if (durationMs > this.hitstopRemainingMs) {
      this.hitstopRemainingMs = durationMs;
    }
  }

  private projectSyncedRawDelayAgeMs(rawDelayMs: number): number {
    return rawDelayMs > TIME_EPSILON_MS && rawDelayMs < INTRA_BEAT_HITSTOP_SYNC_MAX_DELAY_MS
      ? -this.projectRealDelayForUnfrozenMs(rawDelayMs)
      : -rawDelayMs;
  }

  private findMaxSyncedRawWithinRealDelay(
    minRaw: number,
    maxRaw: number,
    maxRealDelay: number,
  ): number {
    if (-this.projectSyncedRawDelayAgeMs(minRaw) > maxRealDelay + TIME_EPSILON_MS) {
      return minRaw - 1;
    }
    if (-this.projectSyncedRawDelayAgeMs(maxRaw) <= maxRealDelay + TIME_EPSILON_MS) {
      return maxRaw;
    }
    let lo = minRaw;
    let hi = maxRaw;
    for (let iter = 0; iter < 12; iter += 1) {
      const mid = (lo + hi) * 0.5;
      if (-this.projectSyncedRawDelayAgeMs(mid) <= maxRealDelay + TIME_EPSILON_MS) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    return lo;
  }

  private findMinSyncedRawWithinRealDelay(
    minRaw: number,
    maxRaw: number,
    minRealDelay: number,
  ): number {
    if (minRaw > maxRaw + TIME_EPSILON_MS) {
      return maxRaw + 1;
    }
    if (-this.projectSyncedRawDelayAgeMs(maxRaw) < minRealDelay - TIME_EPSILON_MS) {
      return maxRaw + 1;
    }
    if (-this.projectSyncedRawDelayAgeMs(minRaw) >= minRealDelay - TIME_EPSILON_MS) {
      return minRaw;
    }
    let lo = minRaw;
    let hi = maxRaw;
    for (let iter = 0; iter < 12; iter += 1) {
      const mid = (lo + hi) * 0.5;
      if (-this.projectSyncedRawDelayAgeMs(mid) >= minRealDelay - TIME_EPSILON_MS) {
        hi = mid;
      } else {
        lo = mid;
      }
    }
    return hi;
  }

  private suppressSplitBeatChoreographyAndParticles(
    targetId: string | null,
    x: number,
    y: number,
    rawStartAgeMs: number,
    flashAgeMs: number,
    sourceId?: string | null,
    sourceX?: number,
    sourceY?: number,
    mergedSources?: readonly MergedFlashSource[],
    rawEndAgeMs?: number,
  ): void {
    const minRawAgeMs = Math.min(rawStartAgeMs, rawEndAgeMs ?? rawStartAgeMs);
    const maxRawAgeMs = Math.max(rawStartAgeMs, rawEndAgeMs ?? rawStartAgeMs);
    const hasSrcId = sourceId !== undefined && sourceId !== null;
    const hasAnySrcId = hasSrcId || hasAnyNonNullMergedSourceId(mergedSources);
    for (let j = 0; j < this.stageEffects.length; j++) {
      const s = this.stageEffects[j];
      if (
        s === undefined ||
        (s.kind !== 'strike_arc' &&
          s.kind !== 'frost_ring' &&
          s.kind !== 'boss_interrupt_ring' &&
          s.kind !== 'cast_sigil' &&
          s.kind !== 'element_projectile' &&
          s.kind !== 'aoe_sweep' &&
          s.kind !== 'element_residue' &&
          s.kind !== 'level_up' &&
          s.kind !== 'bind_success')
      ) {
        continue;
      }
      const sSameUnit = targetId !== null && s.targetId !== null && s.targetId === targetId;
      let sNear: boolean;
      if (s.kind === 'level_up' || s.kind === 'bind_success') {
        sNear = true;
      } else if (s.kind === 'aoe_sweep') {
        const sSourceId = s.sourceId ?? null;
        const sHasSrcId = sSourceId !== null;
        const sameSourceId =
          sHasSrcId &&
          ((hasSrcId && sSourceId === sourceId) ||
            matchesMergedSourceId(sSourceId, mergedSources));
        const sourceIdConflict = sHasSrcId && hasAnySrcId && !sameSourceId;
        const nearSourcePos =
          mergedSources !== undefined
            ? matchesMergedSourceExactPos(s.sourceX, s.sourceY, mergedSources, sSourceId)
            : !sourceIdConflict &&
              sourceX !== undefined &&
              sourceY !== undefined &&
              Math.abs(s.sourceX - sourceX) < 2 &&
              Math.abs(s.sourceY - sourceY) < 2;
        const nearTargetPos =
          !sourceIdConflict &&
          ((Math.abs(s.x - x) <= 36 && Math.abs(s.y - y) <= 36) ||
            (s.spanX !== undefined &&
              s.spanY !== undefined &&
              Math.abs(s.spanX - x) <= 36 &&
              Math.abs(s.spanY - y) <= 36));
        sNear = sameSourceId || nearSourcePos || nearTargetPos;
      } else if (s.kind === 'cast_sigil') {
        const sSourceId = s.sourceId ?? null;
        const sHasSrcId = sSourceId !== null;
        const sameSourceId =
          sHasSrcId &&
          ((hasSrcId && sSourceId === sourceId) ||
            matchesMergedSourceId(sSourceId, mergedSources));
        const sourceIdConflict = sHasSrcId && hasAnySrcId && !sameSourceId;
        const nearSourcePos =
          mergedSources !== undefined
            ? matchesMergedSourceRadius(s.sourceX, s.sourceY, mergedSources, 24, false, sSourceId)
            : !sourceIdConflict &&
              sourceX !== undefined &&
              sourceY !== undefined &&
              Math.abs(s.sourceX - sourceX) <= 24 &&
              Math.abs(s.sourceY - sourceY) <= 24;
        sNear = sameSourceId || nearSourcePos;
      } else {
        sNear = targetId === null && Math.abs(s.x - x) <= 36 && Math.abs(s.y - y) <= 36;
      }
      if (!sSameUnit && !sNear) {
        continue;
      }
      const sRealAgeMs = this.resolveEffectiveStageEffectAgeMs(s);
      if (
        s.ageMs >= minRawAgeMs - UNIT_HIT_FLASH_SAME_BEAT_MS &&
        s.ageMs <= maxRawAgeMs + UNIT_HIT_FLASH_SAME_BEAT_MS &&
        Math.abs(sRealAgeMs - flashAgeMs) > UNIT_HIT_FLASH_SAME_BEAT_MS
      ) {
        s.suppressCoreFlare = true;
      }
    }
    if (this.activeParticleCount > 0) {
      for (let j = 0; j < this.particleCapacity; j++) {
        const p = this.particles[j];
        if (p === undefined || !p.active || p.ageMs >= 0 || p.suppressCoreFlare) {
          continue;
        }
        const pRealAgeMs = p.syncDelayWithHitstop
          ? -this.projectRealDelayForUnfrozenMs(-p.ageMs)
          : p.ageMs;
        if (
          p.ageMs >= minRawAgeMs - UNIT_HIT_FLASH_SAME_BEAT_MS &&
          p.ageMs <= maxRawAgeMs + UNIT_HIT_FLASH_SAME_BEAT_MS &&
          Math.abs(pRealAgeMs - flashAgeMs) > UNIT_HIT_FLASH_SAME_BEAT_MS
        ) {
          p.suppressCoreFlare = true;
          if (p.color === WARM_IVORY_GLOW) {
            p.color =
              p.accentColor !== PALETTE.inkDeep && p.accentColor !== WARM_IVORY_GLOW
                ? p.accentColor
                : PALETTE.amberPrimary;
          }
          if (p.accentColor === WARM_IVORY_GLOW) {
            p.accentColor = PALETTE.amberPrimary;
          }
          if (p.alpha > 0.65) {
            p.alpha = 0.65;
          }
        }
      }
    }
  }

  private canShiftSyncedFlashTo(
    nextClockMs: number,
    unitId: string | null,
    prevAgeMs: number,
    skipStageIdx: number,
    skipHitFlashIdx: number,
    stageShiftMask: number,
    hitShiftMask: number,
  ): boolean {
    if (!this.isAllowedByGlobalFlashClock(nextClockMs)) {
      return false;
    }
    if (
      skipStageIdx >= 0 &&
      nextClockMs - this.lastShownImpactFlashClockMs < IMPACT_FLASH_MIN_INTERVAL_MS
    ) {
      return false;
    }
    if (unitId !== null) {
      const prevUnitMs = this.lastShownUnitHitFlashMs.get(unitId);
      if (prevUnitMs !== undefined && nextClockMs - prevUnitMs < IMPACT_FLASH_MIN_INTERVAL_MS) {
        return false;
      }
      const prevTargetMs = this.lastShownImpactFlashByTargetMs.get(unitId);
      if (
        skipStageIdx >= 0 &&
        prevTargetMs !== undefined &&
        nextClockMs - prevTargetMs < IMPACT_FLASH_MIN_INTERVAL_MS
      ) {
        return false;
      }
    }
    for (let j = 0; j < this.stageEffects.length; j++) {
      if (j === skipStageIdx) {
        continue;
      }
      const other = this.stageEffects[j];
      if (other === undefined) {
        continue;
      }
      if (other.kind === 'impact_flash' && other.suppressCoreFlare !== true) {
        const otherShifting =
          j < this.reprojectStageNextAges.length && (stageShiftMask & (1 << j)) !== 0;
        const otherFinalAge = otherShifting ? this.reprojectStageNextAges[j]! : other.ageMs;
        const otherClockMs = this.elapsedClockMs - otherFinalAge;
        const diffMs = Math.abs(nextClockMs - otherClockMs);
        if (skipStageIdx >= 0) {
          if (diffMs < IMPACT_FLASH_MIN_INTERVAL_MS) {
            return false;
          }
        } else {
          const sameOrigBeat =
            other.ageMs < 0 && Math.abs(other.ageMs - prevAgeMs) <= UNIT_HIT_FLASH_SAME_BEAT_MS;
          if (sameOrigBeat) {
            if (!otherShifting || diffMs > UNIT_HIT_FLASH_SAME_BEAT_MS) {
              return false;
            }
          } else if (
            diffMs > UNIT_HIT_FLASH_SAME_BEAT_MS &&
            diffMs < IMPACT_FLASH_MIN_INTERVAL_MS
          ) {
            return false;
          }
        }
      } else if (
        (other.kind === 'level_up' || other.kind === 'bind_success') &&
        other.ageMs < 0 &&
        other.suppressCoreFlare !== true
      ) {
        const otherClockMs = this.elapsedClockMs - other.ageMs;
        const diffMs = Math.abs(nextClockMs - otherClockMs);
        if (diffMs > UNIT_HIT_FLASH_SAME_BEAT_MS && diffMs < IMPACT_FLASH_MIN_INTERVAL_MS) {
          return false;
        }
      }
    }
    for (let j = 0; j < this.hitFlashes.length; j++) {
      if (j === skipHitFlashIdx) {
        continue;
      }
      const other = this.hitFlashes[j];
      if (other === undefined) {
        continue;
      }
      const otherShifting =
        j < this.reprojectHitFlashNextAges.length && (hitShiftMask & (1 << j)) !== 0;
      const otherFinalAge = otherShifting ? this.reprojectHitFlashNextAges[j]! : other.ageMs;
      const otherClockMs = this.elapsedClockMs - otherFinalAge;
      const diffMs = Math.abs(nextClockMs - otherClockMs);
      const sameOrigBeat =
        other.ageMs < 0 && Math.abs(other.ageMs - prevAgeMs) <= UNIT_HIT_FLASH_SAME_BEAT_MS;
      if (sameOrigBeat) {
        if (!otherShifting || diffMs > UNIT_HIT_FLASH_SAME_BEAT_MS) {
          return false;
        }
      } else if (unitId !== null && other.unitId === unitId && skipHitFlashIdx >= 0) {
        if (diffMs < IMPACT_FLASH_MIN_INTERVAL_MS) {
          return false;
        }
      } else if (
        diffMs > UNIT_HIT_FLASH_SAME_BEAT_MS &&
        diffMs < IMPACT_FLASH_MIN_INTERVAL_MS
      ) {
        return false;
      }
    }
    for (let j = 0; j < this.pendingExternalFlashClocksMs.length; j++) {
      const extClock = this.pendingExternalFlashClocksMs[j]!;
      const diffMs = Math.abs(nextClockMs - extClock);
      if (diffMs > UNIT_HIT_FLASH_SAME_BEAT_MS && diffMs < IMPACT_FLASH_MIN_INTERVAL_MS) {
        return false;
      }
    }
    for (let j = 0; j < this.pendingDroppedFlashClocksMs.length; j++) {
      const dropClock = this.pendingDroppedFlashClocksMs[j]!;
      if (Math.abs(nextClockMs - dropClock) < IMPACT_FLASH_MIN_INTERVAL_MS) {
        return false;
      }
    }
    for (let j = 0; j < this.pendingDroppedGlobalFlashClocksMs.length; j++) {
      const dropClock = this.pendingDroppedGlobalFlashClocksMs[j]!;
      const diffMs = Math.abs(nextClockMs - dropClock);
      if (diffMs > UNIT_HIT_FLASH_SAME_BEAT_MS && diffMs < IMPACT_FLASH_MIN_INTERVAL_MS) {
        return false;
      }
    }
    return true;
  }

  private reprojectSyncedPendingFlashes(): void {
    const stageCount = Math.min(this.stageEffects.length, this.reprojectStageNextAges.length);
    const hitCount = Math.min(this.hitFlashes.length, this.reprojectHitFlashNextAges.length);

    let stageCandidateMask = 0;
    let stageShiftMask = 0;
    for (let i = 0; i < stageCount; i++) {
      const effect = this.stageEffects[i];
      if (
        effect === undefined ||
        effect.kind !== 'impact_flash' ||
        effect.suppressCoreFlare === true ||
        effect.ageMs >= 0 ||
        effect.syncDelayWithHitstop !== true ||
        effect.rawDelayMs === undefined ||
        effect.rawDelayMs <= TIME_EPSILON_MS
      ) {
        continue;
      }
      const nextDelay = this.projectRealDelayForUnfrozenMs(effect.rawDelayMs);
      const nextAge = -nextDelay;
      if (nextAge < effect.ageMs) {
        this.reprojectStageNextAges[i] = nextAge;
        const bit = 1 << i;
        stageCandidateMask |= bit;
        stageShiftMask |= bit;
      }
    }

    let hitCandidateMask = 0;
    let hitShiftMask = 0;
    for (let i = 0; i < hitCount; i++) {
      const flash = this.hitFlashes[i];
      if (
        flash === undefined ||
        flash.ageMs >= 0 ||
        flash.syncDelayWithHitstop !== true ||
        flash.rawDelayMs === undefined ||
        flash.rawDelayMs <= TIME_EPSILON_MS
      ) {
        continue;
      }
      const nextDelay = this.projectRealDelayForUnfrozenMs(flash.rawDelayMs);
      const nextAge = -nextDelay;
      if (nextAge < flash.ageMs) {
        this.reprojectHitFlashNextAges[i] = nextAge;
        const bit = 1 << i;
        hitCandidateMask |= bit;
        hitShiftMask |= bit;
      }
    }

    if ((stageCandidateMask | hitCandidateMask) !== 0) {
      let changed = true;
      while (changed) {
        changed = false;
        for (let i = 0; i < stageCount; i++) {
          const bit = 1 << i;
          if ((stageShiftMask & bit) === 0) {
            continue;
          }
          const effect = this.stageEffects[i]!;
          const nextClockMs = this.elapsedClockMs - this.reprojectStageNextAges[i]!;
          if (
            !this.canShiftSyncedFlashTo(
              nextClockMs,
              effect.targetId,
              effect.ageMs,
              i,
              -1,
              stageShiftMask,
              hitShiftMask,
            )
          ) {
            stageShiftMask &= ~bit;
            changed = true;
          }
        }
        for (let i = 0; i < hitCount; i++) {
          const bit = 1 << i;
          if ((hitShiftMask & bit) === 0) {
            continue;
          }
          const flash = this.hitFlashes[i]!;
          const nextClockMs = this.elapsedClockMs - this.reprojectHitFlashNextAges[i]!;
          if (
            !this.canShiftSyncedFlashTo(
              nextClockMs,
              flash.unitId,
              flash.ageMs,
              -1,
              i,
              stageShiftMask,
              hitShiftMask,
            )
          ) {
            hitShiftMask &= ~bit;
            changed = true;
          }
        }
      }

      for (let i = 0; i < stageCount; i++) {
        const bit = 1 << i;
        if ((stageCandidateMask & bit) === 0) {
          continue;
        }
        const effect = this.stageEffects[i]!;
        const nextAge = this.reprojectStageNextAges[i]!;
        if ((stageShiftMask & bit) !== 0) {
          effect.ageMs = nextAge;
        } else if (effect.ageMs - nextAge > UNIT_HIT_FLASH_SAME_BEAT_MS) {
          this.suppressSplitBeatChoreographyAndParticles(
            effect.targetId,
            effect.x,
            effect.y,
            -effect.rawDelayMs!,
            effect.ageMs,
            effect.sourceId,
            effect.sourceX,
            effect.sourceY,
            effect.mergedSources,
          );
        }
      }

      for (let i = 0; i < hitCount; i++) {
        const bit = 1 << i;
        if ((hitCandidateMask & bit) === 0) {
          continue;
        }
        const flash = this.hitFlashes[i]!;
        const nextAge = this.reprojectHitFlashNextAges[i]!;
        if ((hitShiftMask & bit) !== 0) {
          flash.ageMs = nextAge;
        } else if (flash.ageMs - nextAge > UNIT_HIT_FLASH_SAME_BEAT_MS) {
          const rawStartAge = -flash.rawDelayMs!;
          let fx = flash.x;
          let fy = flash.y;
          let fSourceId = flash.sourceId;
          let fSourceX = flash.sourceX;
          let fSourceY = flash.sourceY;
          if (
            fx === undefined ||
            fy === undefined ||
            fSourceX === undefined ||
            fSourceY === undefined
          ) {
            for (let j = this.stageEffects.length - 1; j >= 0; j--) {
              const s = this.stageEffects[j];
              if (
                s !== undefined &&
                (s.kind === 'strike_arc' ||
                  s.kind === 'frost_ring' ||
                  s.kind === 'boss_interrupt_ring') &&
                s.targetId === flash.unitId &&
                Math.abs(s.ageMs - rawStartAge) <= UNIT_HIT_FLASH_SAME_BEAT_MS
              ) {
                if (fx === undefined) fx = s.x;
                if (fy === undefined) fy = s.y;
                if (fSourceX === undefined) fSourceX = s.sourceX;
                if (fSourceY === undefined) fSourceY = s.sourceY;
                if (fSourceId === undefined) fSourceId = s.sourceId;
                break;
              }
            }
          }
          this.suppressSplitBeatChoreographyAndParticles(
            flash.unitId,
            fx ?? Number.NaN,
            fy ?? Number.NaN,
            rawStartAge,
            flash.ageMs,
            fSourceId,
            fSourceX,
            fSourceY,
            flash.mergedSources,
          );
        }
      }
    }

    // Revalidate merged synced/unsynced beat bounds across ALL pending impact_flashes
    // (including unsynced primaries holding synced merged beats or unshifted flashes affected by mid-gap hitstops).
    for (let i = 0; i < this.stageEffects.length; i++) {
      const effect = this.stageEffects[i];
      if (
        effect === undefined ||
        effect.kind !== 'impact_flash' ||
        effect.ageMs >= 0 ||
        (effect.oldestSyncedRawDelayMs === undefined && effect.oldestUnsyncedAgeMs === undefined)
      ) {
        continue;
      }
      const finalAge = effect.ageMs;
      if (effect.oldestSyncedRawDelayMs !== undefined) {
        const sOldestRaw = effect.oldestSyncedRawDelayMs;
        const sNewestRaw = effect.newestSyncedRawDelayMs ?? sOldestRaw;
        const sOldestAge = this.projectSyncedRawDelayAgeMs(sOldestRaw);
        const sNewestAge = this.projectSyncedRawDelayAgeMs(sNewestRaw);
        if (
          Math.abs(sOldestAge - finalAge) > UNIT_HIT_FLASH_SAME_BEAT_MS ||
          Math.abs(sNewestAge - finalAge) > UNIT_HIT_FLASH_SAME_BEAT_MS
        ) {
          this.suppressSplitBeatChoreographyAndParticles(
            effect.targetId,
            effect.x,
            effect.y,
            -sOldestRaw,
            finalAge,
            effect.sourceId,
            effect.sourceX,
            effect.sourceY,
            effect.mergedSources,
            -sNewestRaw,
          );
          const syncedSurvives =
            sNewestAge >= finalAge - UNIT_HIT_FLASH_SAME_BEAT_MS &&
            sOldestAge <= finalAge + UNIT_HIT_FLASH_SAME_BEAT_MS;
          if (!syncedSurvives) {
            effect.oldestSyncedRawDelayMs = undefined;
            effect.newestSyncedRawDelayMs = undefined;
          } else {
            const minReal = Math.max(0, -finalAge - UNIT_HIT_FLASH_SAME_BEAT_MS);
            const maxReal = Math.max(0, -finalAge + UNIT_HIT_FLASH_SAME_BEAT_MS);
            const nextOldest =
              sOldestAge < finalAge - UNIT_HIT_FLASH_SAME_BEAT_MS
                ? this.findMaxSyncedRawWithinRealDelay(sNewestRaw, sOldestRaw, maxReal)
                : sOldestRaw;
            const nextNewest =
              sNewestAge > finalAge + UNIT_HIT_FLASH_SAME_BEAT_MS
                ? this.findMinSyncedRawWithinRealDelay(sNewestRaw, nextOldest, minReal)
                : sNewestRaw;
            if (nextNewest <= nextOldest + TIME_EPSILON_MS) {
              effect.oldestSyncedRawDelayMs = nextOldest;
              effect.newestSyncedRawDelayMs = nextNewest;
            } else {
              effect.oldestSyncedRawDelayMs = undefined;
              effect.newestSyncedRawDelayMs = undefined;
            }
          }
        }
      }
      if (effect.oldestUnsyncedAgeMs !== undefined) {
        const uOldestAge = effect.oldestUnsyncedAgeMs;
        const uNewestAge = effect.newestUnsyncedAgeMs ?? uOldestAge;
        if (
          Math.abs(uOldestAge - finalAge) > UNIT_HIT_FLASH_SAME_BEAT_MS ||
          Math.abs(uNewestAge - finalAge) > UNIT_HIT_FLASH_SAME_BEAT_MS
        ) {
          this.suppressSplitBeatChoreographyAndParticles(
            effect.targetId,
            effect.x,
            effect.y,
            uOldestAge,
            finalAge,
            effect.sourceId,
            effect.sourceX,
            effect.sourceY,
            effect.mergedSources,
            uNewestAge,
          );
          const unsyncedSurvives =
            uNewestAge >= finalAge - UNIT_HIT_FLASH_SAME_BEAT_MS &&
            uOldestAge <= finalAge + UNIT_HIT_FLASH_SAME_BEAT_MS;
          if (!unsyncedSurvives) {
            effect.oldestUnsyncedAgeMs = undefined;
            effect.newestUnsyncedAgeMs = undefined;
          } else {
            effect.oldestUnsyncedAgeMs = Math.max(
              uOldestAge,
              finalAge - UNIT_HIT_FLASH_SAME_BEAT_MS,
            );
            effect.newestUnsyncedAgeMs = Math.min(
              uNewestAge,
              finalAge + UNIT_HIT_FLASH_SAME_BEAT_MS,
            );
          }
        }
      }
    }
  }

  private hasSyncedPendingImpactFlash(targetId?: string | null): boolean {
    for (let i = 0; i < this.stageEffects.length; i++) {
      const effect = this.stageEffects[i];
      if (
        effect !== undefined &&
        effect.kind === 'impact_flash' &&
        effect.suppressCoreFlare !== true &&
        effect.ageMs < 0 &&
        ((effect.syncDelayWithHitstop === true &&
          effect.rawDelayMs !== undefined &&
          effect.rawDelayMs > TIME_EPSILON_MS) ||
          (effect.oldestSyncedRawDelayMs !== undefined &&
            effect.oldestSyncedRawDelayMs > TIME_EPSILON_MS)) &&
        (targetId === undefined ||
          (targetId !== null && effect.targetId !== null && effect.targetId === targetId))
      ) {
        return true;
      }
    }
    return false;
  }

  private scheduleHitstop(durationMs: number, delayMs = 0, deferReproject = false): void {
    if (this.reducedMotion) {
      return;
    }
    if (delayMs > 0) {
      while (this.pendingHitstops.length >= BattleVfxDirector.MAX_PENDING_HITSTOPS) {
        this.pendingHitstops.shift();
      }
      this.pendingHitstops.push({
        delayRemainingMs: delayMs,
        durationMs,
        syncWithHitstop: delayMs < INTRA_BEAT_HITSTOP_SYNC_MAX_DELAY_MS,
      });
      if (!deferReproject) {
        this.reprojectSyncedPendingFlashes();
      }
      return;
    }
    this.applyHitstop(durationMs);
    if (!deferReproject) {
      this.reprojectSyncedPendingFlashes();
    }
  }

  private setUnitHitFlash(
    unitId: string,
    durationMs: number,
    delayMs = 0,
    rawDelayMs?: number,
    x?: number,
    y?: number,
    sourceId?: string | null,
    sourceX?: number,
    sourceY?: number,
  ): void {
    if (this.reducedMotion) {
      return;
    }
    const startAge = delayMs > 0 ? -delayMs : 0;
    const effectiveRawDelay = rawDelayMs !== undefined ? Math.max(0, rawDelayMs) : Math.max(0, delayMs);
    const rawStartAge = effectiveRawDelay > 0 ? -effectiveRawDelay : 0;
    const syncWithHitstop =
      effectiveRawDelay > 0 && effectiveRawDelay < INTRA_BEAT_HITSTOP_SYNC_MAX_DELAY_MS;
    for (let i = 0; i < this.hitFlashes.length; i++) {
      const existing = this.hitFlashes[i];
      const matchesActiveSameUnitContinuation =
        existing !== undefined &&
        existing.unitId === unitId &&
        existing.ageMs >= 0 &&
        Math.abs(existing.ageMs - rawStartAge) < 30 &&
        (existing.ageMs === 0 || -startAge <= UNIT_HIT_FLASH_SAME_BEAT_MS);
      if (
        existing !== undefined &&
        existing.unitId === unitId &&
        (Math.abs(existing.ageMs - startAge) < 30 || matchesActiveSameUnitContinuation)
      ) {
        if (existing.ageMs >= 0 && startAge === 0) {
          // Continuous already-lit refresh within 30ms (no dark->bright strobe transition),
          // advancing both per-unit and global flash clocks so the next dark->bright peak obeys >=334ms.
          existing.ageMs = 0;
          existing.durationMs = durationMs;
          existing.rawDelayMs = 0;
          existing.syncDelayWithHitstop = false;
          if (x !== undefined) existing.x = x;
          if (y !== undefined) existing.y = y;
          if (sourceId !== undefined) existing.sourceId = sourceId;
          existing.hasConflictingSources = false;
          existing.mergedSources = undefined;
          if (sourceX !== undefined) existing.sourceX = sourceX;
          if (sourceY !== undefined) existing.sourceY = sourceY;
          this.recordUnitHitFlashClock(unitId, this.elapsedClockMs);
        } else {
          const prevAge = existing.ageMs;
          const candidateAge = mergeCoalescedAgeMs(existing.ageMs, startAge);
          if (prevAge < 0 && candidateAge > prevAge) {
            const candidateClockMs = this.elapsedClockMs + Math.max(0, -candidateAge);
            if (this.canScheduleUnitHitFlashAt(unitId, candidateClockMs, i)) {
              existing.ageMs = candidateAge;
              existing.rawDelayMs = effectiveRawDelay;
              existing.syncDelayWithHitstop = syncWithHitstop;
              if (x !== undefined) existing.x = x;
              if (y !== undefined) existing.y = y;
              if (sourceId !== undefined || (sourceX !== undefined && sourceY !== undefined)) {
                recordMergedFlashSource(
                  existing,
                  sourceId ?? null,
                  sourceX ?? Number.NaN,
                  sourceY ?? Number.NaN,
                );
              }
            }
          } else {
            existing.ageMs = candidateAge;
            if (candidateAge >= 0) {
              existing.rawDelayMs = 0;
              existing.syncDelayWithHitstop = false;
            }
            if (existing.x === undefined && x !== undefined) existing.x = x;
            if (existing.y === undefined && y !== undefined) existing.y = y;
            if (sourceId !== undefined || (sourceX !== undefined && sourceY !== undefined)) {
              recordMergedFlashSource(
                existing,
                sourceId ?? null,
                sourceX ?? Number.NaN,
                sourceY ?? Number.NaN,
              );
            }
          }
          existing.durationMs = Math.max(existing.durationMs, durationMs);
          if ((prevAge < 0 || existing.ageMs < prevAge) && existing.ageMs >= 0) {
            this.recordUnitHitFlashClock(unitId, this.elapsedClockMs);
          }
        }
        return;
      }
    }

    // Global & per-unit <3Hz (>=334ms) anti-strobe governor once outside the <=30ms same-beat window
    const effectiveClockMs = this.elapsedClockMs + Math.max(0, -startAge);
    if (!this.canScheduleUnitHitFlashAt(unitId, effectiveClockMs, -1)) {
      return;
    }

    while (this.hitFlashes.length >= BattleVfxDirector.MAX_HIT_FLASHES) {
      const evicted = this.hitFlashes.shift();
      if (evicted !== undefined && evicted.ageMs < 0) {
        this.recordPendingDroppedGlobalFlashClock(this.elapsedClockMs - evicted.ageMs);
      }
    }
    this.hitFlashes.push({
      unitId,
      ageMs: startAge,
      durationMs,
      rawDelayMs: effectiveRawDelay,
      syncDelayWithHitstop: syncWithHitstop,
      x,
      y,
      sourceId,
      sourceX,
      sourceY,
    });
    if (startAge >= 0) {
      this.recordUnitHitFlashClock(unitId, this.elapsedClockMs);
    }
  }

  private pushUnitMotion(motion: UnitMotion): void {
    for (let i = 0; i < this.unitMotions.length; i++) {
      const existing = this.unitMotions[i];
      if (
        existing !== undefined &&
        existing.unitId === motion.unitId &&
        existing.kind === motion.kind &&
        Math.abs(existing.delayMs - motion.delayMs) < 30
      ) {
        this.unitMotions[i] = motion;
        return;
      }
    }
    while (this.unitMotions.length >= BattleVfxDirector.MAX_UNIT_MOTIONS) {
      this.unitMotions.shift();
    }
    this.unitMotions.push(motion);
  }

  private findActiveBindAttemptTargetId(targetId: string | null): string | null {
    for (let i = this.stageEffects.length - 1; i >= 0; i--) {
      const effect = this.stageEffects[i];
      if (
        effect !== undefined &&
        effect.kind === 'bind_attempt' &&
        (targetId === null || effect.targetId === null || effect.targetId === targetId)
      ) {
        if (effect.targetId !== null) {
          return effect.targetId;
        }
      }
    }
    return null;
  }

  private schedulePendingBindClear(delayMs: number, targetId: string | null): void {
    while (this.pendingBindClearTimers.length >= BattleVfxDirector.MAX_PENDING_BIND_CLEARS) {
      this.pendingBindClearTimers.shift();
    }
    this.pendingBindClearTimers.push({
      delayRemainingMs: delayMs,
      targetId,
    });
  }

  private cancelPendingBindClears(targetId: string | null): void {
    if (this.pendingBindClearTimers.length === 0) {
      return;
    }
    let writeIdx = 0;
    for (let readIdx = 0; readIdx < this.pendingBindClearTimers.length; readIdx++) {
      const timer = this.pendingBindClearTimers[readIdx];
      if (timer === undefined) {
        continue;
      }
      if (timer.targetId === targetId || timer.targetId === null || targetId === null) {
        continue;
      }
      this.pendingBindClearTimers[writeIdx] = timer;
      writeIdx++;
    }
    this.pendingBindClearTimers.length = writeIdx;
  }

  private updatePendingBindClears(realDtMs: number): void {
    if (this.pendingBindClearTimers.length === 0) {
      return;
    }
    let writeIdx = 0;
    for (let readIdx = 0; readIdx < this.pendingBindClearTimers.length; readIdx++) {
      const timer = this.pendingBindClearTimers[readIdx];
      if (timer === undefined) {
        continue;
      }
      timer.delayRemainingMs -= realDtMs;
      if (timer.delayRemainingMs <= TIME_EPSILON_MS) {
        this.clearBindAttemptForTarget(timer.targetId);
      } else {
        this.pendingBindClearTimers[writeIdx] = timer;
        writeIdx++;
      }
    }
    this.pendingBindClearTimers.length = writeIdx;
  }

  private clearBindAttemptForTarget(targetId: string | null): string | null {
    let clearedAny = false;
    let clearedTargetId: string | null = null;
    if (this.stageEffects.length > 0) {
      let writeIdx = 0;
      for (let readIdx = 0; readIdx < this.stageEffects.length; readIdx++) {
        const effect = this.stageEffects[readIdx];
        if (effect === undefined) {
          continue;
        }
        if (
          effect.kind === 'bind_attempt' &&
          (targetId === null || effect.targetId === null || effect.targetId === targetId)
        ) {
          clearedAny = true;
          if (effect.targetId !== null) {
            clearedTargetId = effect.targetId;
          }
        } else {
          this.stageEffects[writeIdx] = effect;
          writeIdx++;
        }
      }
      this.stageEffects.length = writeIdx;
    }

    if (targetId !== null) {
      if (this.unitMotions.length > 0) {
        let writeIdx = 0;
        for (let readIdx = 0; readIdx < this.unitMotions.length; readIdx++) {
          const motion = this.unitMotions[readIdx];
          if (motion === undefined) {
            continue;
          }
          if (!(motion.kind === 'bind_tremor' && motion.unitId === targetId)) {
            this.unitMotions[writeIdx] = motion;
            writeIdx++;
          }
        }
        this.unitMotions.length = writeIdx;
      }
    } else if (clearedAny) {
      compactInPlace(this.unitMotions, isNotBindTremor);
    }

    if (clearedAny) {
      for (let i = 0; i < this.particleCapacity; i++) {
        const slot = this.particles[i];
        if (slot !== undefined && slot.active && slot.kind === 'converge_spark') {
          slot.active = false;
          slot.isLevelUpMote = false;
          this.activeParticleCount--;
        }
      }
      if (this.activeParticleCount < 0) {
        this.activeParticleCount = 0;
      }
    }

    return clearedTargetId;
  }

  private addCameraShake(
    amplitude: number,
    durationMs: number,
    rng: () => number,
    delayMs = 0,
  ): void {
    if (this.reducedMotion) {
      return;
    }
    // Keep initial cos(phaseX) >= 0.82 so shake offset is visibly non-zero right on impact.
    const signX = rng() < 0.5 ? 0 : Math.PI;
    const signY = rng() < 0.5 ? Math.PI * 0.5 : Math.PI * 1.5;
    while (this.shakes.length >= BattleVfxDirector.MAX_SHAKES) {
      this.shakes.shift();
    }
    this.shakes.push({
      ageMs: delayMs > 0 ? -delayMs : 0,
      durationMs,
      amplitude,
      phaseX: signX + (rng() - 0.5) * 0.7,
      phaseY: signY + (rng() - 0.5) * 0.7,
      freqX: 0.088 + rng() * 0.025,
      freqY: 0.112 + rng() * 0.025,
    });
  }

  private enforceVisibleCalloutBudget(): void {
    this.calloutBudgetDirty = false;
    if (!this.calloutClarity && this.maxVisibleCallouts >= BattleVfxDirector.MAX_CALLOUTS) {
      return;
    }
    let visibleCount = 0;
    for (let i = 0; i < this.callouts.length; i++) {
      const c = this.callouts[i];
      if (c !== undefined && c.ageMs >= 0 && c.ageMs + TIME_EPSILON_MS < c.durationMs) {
        visibleCount += 1;
      }
    }
    while (visibleCount > this.maxVisibleCallouts) {
      let worstIdx = -1;
      let worst: FloatingCallout | undefined;
      for (let i = 0; i < this.callouts.length; i++) {
        const cand = this.callouts[i];
        if (
          cand === undefined ||
          cand.ageMs < 0 ||
          cand.ageMs + TIME_EPSILON_MS >= cand.durationMs
        ) {
          continue;
        }
        if (worst === undefined || outranksCallout(worst, cand)) {
          worst = cand;
          worstIdx = i;
        }
      }
      if (worstIdx < 0) {
        break;
      }
      this.callouts.splice(worstIdx, 1);
      visibleCount -= 1;
    }
  }

  private refreshHudSampleCache(totalMs: number, popScale: number): void {
    const safeTotalMs = Number.isFinite(totalMs) && totalMs > 0 ? totalMs : 0;
    const hudSampleOffsetY = this.hudSampleOffsetY;
    const hudSampleUsePop = this.hudSampleUsePop;
    const lastIdx = CALLOUT_SAMPLE_COUNT - 1;
    for (let sIdx = 0; sIdx < CALLOUT_SAMPLE_COUNT; sIdx += 1) {
      const dt = CALLOUT_SAMPLE_OFFSETS[sIdx]!;
      const clampedDt = sIdx === lastIdx ? safeTotalMs : dt < safeTotalMs ? dt : safeTotalMs;
      hudSampleOffsetY[sIdx] = this.computeCalloutOffsetY(clampedDt, safeTotalMs);
      hudSampleUsePop[sIdx] = resolveCalloutScaleAtAge(clampedDt, popScale) > 1.01 ? 1 : 0;
    }
  }

  private intersectsRelicSynergyHud(
    candX: number,
    candY: number,
    halfW: number,
    halfH: number,
    baseHalfW: number,
    baseHalfH: number,
    isLevelUp: boolean,
  ): boolean {
    if (!this.hasRelicSynergyHudBounds || (isLevelUp && this.relicSynergyHudMinY < 400)) {
      return false;
    }
    const minX = this.relicSynergyHudMinX - 4;
    const maxX = this.relicSynergyHudMaxX + 4;
    const minY = this.relicSynergyHudMinY - 4;
    const maxY = this.relicSynergyHudMaxY + 4;
    if (candX + halfW <= minX || candX - halfW >= maxX) {
      return false;
    }
    const hudSampleOffsetY = this.hudSampleOffsetY;
    const hudSampleUsePop = this.hudSampleUsePop;
    for (let sIdx = 0; sIdx < CALLOUT_SAMPLE_COUNT; sIdx += 1) {
      const drawY = candY + hudSampleOffsetY[sIdx]!;
      const usePop = hudSampleUsePop[sIdx] === 1;
      const effHalfW = usePop ? halfW : baseHalfW;
      const effHalfH = usePop ? halfH : baseHalfH;
      const topY = drawY - effHalfH;
      const botY = drawY + effHalfH;
      if (
        candX + effHalfW > minX &&
        candX - effHalfW < maxX &&
        botY > minY &&
        topY < maxY
      ) {
        return true;
      }
    }
    const endOffsetY = hudSampleOffsetY[CALLOUT_SAMPLE_COUNT - 1]!;
    const endTopY = candY + endOffsetY - baseHalfH;
    const endBotY = candY + baseHalfH;
    return endBotY > minY && endTopY < maxY;
  }

  private intersectsHudExclusion(
    candX: number,
    candY: number,
    halfW: number,
    halfH: number,
    baseHalfW: number,
    baseHalfH: number,
    isLevelUp: boolean,
  ): boolean {
    // Never overlap active .nc-relic-synergy-hud chips (battle-only when y < 400) or expanded
    // bottom-right .nc-relic-panel / .nc-synergy-strip (y >= 400, protected on both battle & explore isLevelUp)
    if (
      this.intersectsRelicSynergyHud(
        candX,
        candY,
        halfW,
        halfH,
        baseHalfW,
        baseHalfH,
        isLevelUp,
      )
    ) {
      return true;
    }
    const hudSampleOffsetY = this.hudSampleOffsetY;
    const hudSampleUsePop = this.hudSampleUsePop;
    for (let sIdx = 0; sIdx < CALLOUT_SAMPLE_COUNT; sIdx += 1) {
      const drawY = candY + hudSampleOffsetY[sIdx]!;
      const usePop = hudSampleUsePop[sIdx] === 1;
      const effHalfW = usePop ? halfW : baseHalfW;
      const effHalfH = usePop ? halfH : baseHalfH;
      const topY = drawY - effHalfH;
      const botY = drawY + effHalfH;
      if (topY < 56 || botY > VIEWPORT.height - 148) {
        return true;
      }
      // Never overlap top-left .nc-whisper-bar (x: 16..426, y: 58..84 + safety margin)
      if (candX - effHalfW < 436 && topY < 90) {
        return true;
      }
      if (isLevelUp) {
        // Explore-stage level-up banners exclude ONLY explore HUD zones (top bar, whisper bar, top-right 222px minimap, bottom party dock, expanded bottom-right relic panel)
        if (candX + effHalfW > 1032 && topY < 344) {
          return true;
        }
        continue;
      }
      // Never overlap Boss HUD Bar + Charge Strip (x: 234..946, y: 96..192) during boss battles
      if (
        this.bossHudActive &&
        candX + effHalfW > 234 &&
        candX - effHalfW < 946 &&
        botY > 96 &&
        topY < 192
      ) {
        return true;
      }
      // Never overlap foePrimaryPlate, its sub-ribbon (y=199..219), or wide 4-unit turnOrderRail
      if (
        candX + effHalfW > FOE_PRIMARY_PLATE_LEFT - 6 &&
        candX - effHalfW < FOE_PRIMARY_PLATE_RIGHT + 6 &&
        botY > FOE_PRIMARY_PLATE_Y - 6 &&
        topY < FOE_PRIMARY_PLATE_BOTTOM_PAD
      ) {
        return true;
      }
      if (
        topY < TURN_ORDER_RAIL_Y + 22 &&
        candX + effHalfW > TURN_ORDER_RAIL_X - 270 &&
        candX - effHalfW < TURN_ORDER_RAIL_X + 270
      ) {
        return true;
      }
      // Never overlap foeFront target reticle & creature crown (712..848, 244..382)
      if (
        candX + effHalfW > 712 &&
        candX - effHalfW < 848 &&
        botY > 244 &&
        topY < 382
      ) {
        return true;
      }
      // Never overlap foeFront target-lock pill below front-foe plinth (712..848, 382..422)
      if (
        candX + effHalfW > 712 &&
        candX - effHalfW < 848 &&
        botY > 382 &&
        topY < 422
      ) {
        return true;
      }
      // Never overlap allyFront creature crown (368..492, 248..376) or its below-plinth clan telemetry ribbon (270..590, 390..424)
      if (
        candX + effHalfW > 368 &&
        candX - effHalfW < 492 &&
        botY > 248 &&
        topY < 376
      ) {
        return true;
      }
      if (
        candX + effHalfW > 270 &&
        candX - effHalfW < 590 &&
        botY > 390 &&
        topY < 424
      ) {
        return true;
      }
      // Never overlap .nc-binding-bar (12..790, y >= 424)
      if (candX - effHalfW < 790 && botY > 424) {
        return true;
      }
      // Never overlap foeBackSlots[0] (966, 334) `[J]/[K] 越排满伤` pill (892..1040, 256..288) or creature crown & shatter ring (916..1016, 256..382)
      if (
        candX + effHalfW > 892 &&
        candX - effHalfW < 1040 &&
        botY > 256 &&
        topY < 288
      ) {
        return true;
      }
      if (
        candX + effHalfW > 916 &&
        candX - effHalfW < 1016 &&
        botY > 256 &&
        topY < 382
      ) {
        return true;
      }
      // Never overlap foeBackSlots[1] (1156, 334) `[J]/[K] 越排满伤` pill (1082..1230, 256..288) or creature crown & shatter ring (1106..1206, 256..382)
      if (
        candX + effHalfW > 1082 &&
        candX - effHalfW < 1230 &&
        botY > 256 &&
        topY < 288
      ) {
        return true;
      }
      if (
        candX + effHalfW > 1106 &&
        candX - effHalfW < 1206 &&
        botY > 256 &&
        topY < 382
      ) {
        return true;
      }
      // Never overlap upper allyBack[0] sprite/plinth/[2] key badge (148..244, 174..296) or lower allyBack[1] crown/[3] key badge (218..298, 270..392)
      if (
        candX + effHalfW > 148 &&
        candX - effHalfW < 244 &&
        botY > 174 &&
        topY < 296
      ) {
        return true;
      }
      if (
        candX + effHalfW > 218 &&
        candX - effHalfW < 298 &&
        botY > 270 &&
        topY < 392
      ) {
        return true;
      }
      // Never overlap foeBack mini-plate below back-row foe slot (minX = foeFront.x + 80 = 860)
      if (candX + effHalfW > 860 && botY > 382) {
        return true;
      }
    }
    return false;
  }

  private refreshCalloutCollisionCache(
    candStartAge: number,
    totalMs: number,
    reducedStimulus: boolean,
  ): void {
    const count = Math.min(this.callouts.length, BattleVfxDirector.MAX_CALLOUTS);
    this.calloutSweepState.cachedCount = count;
    const candStart = candStartAge < 0 ? -candStartAge : 0;
    const candEnd = totalMs - candStartAge;
    const refYBuf = this.calloutCacheRefY;
    for (let i = 0; i < count; i++) {
      const existing = this.callouts[i];
      if (existing === undefined) {
        this.calloutCacheSampleCount[i] = 0;
        continue;
      }
      const existingEnd = existing.durationMs - existing.ageMs;
      if (existingEnd <= 0) {
        this.calloutCacheSampleCount[i] = 0;
        continue;
      }
      const existingStart = existing.ageMs < 0 ? -existing.ageMs : 0;
      const overlapStart = existingStart > candStart ? existingStart : candStart;
      const overlapEnd = existingEnd < candEnd ? existingEnd : candEnd;
      if (overlapEnd <= overlapStart) {
        this.calloutCacheSampleCount[i] = 0;
        continue;
      }
      const existingAgeAtOverlapStart = existing.ageMs + overlapStart;
      const existingPopScale =
        existingAgeAtOverlapStart >= 150
          ? 1
          : resolveCalloutPopScale(
              reducedStimulus,
              existing.tier,
              existing.category,
              existing.damageKind,
              existing.effectiveness,
              existing.fontSize,
            );
      const hasEl = existing.element !== null;
      const existingIsMinor = existing.tier === 'minor';
      this.calloutCacheX[i] = existing.x;
      this.calloutCacheHalfWPop[i] = estimateCalloutHalfW(
        existing.text,
        existing.fontSize,
        hasEl,
        existing.banner,
        existingPopScale,
        existingIsMinor,
      );
      this.calloutCacheHalfHPop[i] = estimateCalloutHalfH(
        existing.fontSize,
        existing.banner,
        existingPopScale,
        existingIsMinor,
        hasEl,
      );
      this.calloutCacheHalfWBase[i] = estimateCalloutHalfW(
        existing.text,
        existing.fontSize,
        hasEl,
        existing.banner,
        1,
        existingIsMinor,
      );
      this.calloutCacheHalfHBase[i] = estimateCalloutHalfH(
        existing.fontSize,
        existing.banner,
        1,
        existingIsMinor,
        hasEl,
      );

      const baseOffset = i * CALLOUT_SAMPLE_COUNT;
      let validSamples = 0;
      let minRef = Number.POSITIVE_INFINITY;
      let maxRef = Number.NEGATIVE_INFINITY;
      const existingY = existing.y;
      const existingAge = existing.ageMs;
      const existingDur = existing.durationMs;
      for (let sIdx = 0; sIdx < CALLOUT_SAMPLE_COUNT; sIdx += 1) {
        const dt = overlapStart + CALLOUT_SAMPLE_OFFSETS[sIdx]!;
        if (dt > overlapEnd) {
          break;
        }
        const refY =
          existingY +
          this.computeCalloutOffsetY(existingAge + dt, existingDur) -
          this.computeCalloutOffsetY(candStartAge + dt, totalMs);
        refYBuf[baseOffset + validSamples] = refY;
        if (refY < minRef) minRef = refY;
        if (refY > maxRef) maxRef = refY;
        validSamples += 1;
      }
      this.calloutCacheSampleCount[i] = validSamples;
      this.calloutCacheMinRefY[i] = minRef;
      this.calloutCacheMaxRefY[i] = maxRef;
    }
  }

  private collidesWithExistingCallout(
    candX: number,
    candY: number,
    halfW: number,
    halfH: number,
    skipIdx: number,
    usePopScale: boolean,
  ): boolean {
    return collidesWithCachedCallout(
      this.calloutSweepState,
      candX,
      candY,
      halfW,
      halfH,
      skipIdx,
      usePopScale,
    );
  }

  private setCalloutScratchPos(rx: number, ry: number): { x: number; y: number } {
    this.calloutPosScratch.x = rx;
    this.calloutPosScratch.y = ry;
    return this.calloutPosScratch;
  }

  private intersectsPhase3CoreHud(
    cx: number,
    topY: number,
    botY: number,
    checkHalfW: number,
    isLevelUp: boolean,
  ): boolean {
    return intersectsPhase3CoreHudRect(
      cx,
      topY,
      botY,
      checkHalfW,
      isLevelUp,
      this.hasRelicSynergyHudBounds,
      this.relicSynergyHudMinX,
      this.relicSynergyHudMaxX,
      this.relicSynergyHudMinY,
      this.relicSynergyHudMaxY,
      this.bossHudActive,
    );
  }

  private findClearPosition(
    startX: number,
    startY: number,
    halfW: number,
    halfH: number,
    skipIdx: number,
    candStartAge: number,
    candText: string,
    candFs: number,
    candHasElement: boolean,
    candBanner: boolean,
    sideAnchorX: number,
    popScale: number,
    totalMs: number,
    isLevelUp: boolean,
    reducedStimulus: boolean,
    candIsMinor = false,
  ): { x: number; y: number } {
    this.refreshHudSampleCache(totalMs, popScale);
    this.refreshCalloutCollisionCache(candStartAge, totalMs, reducedStimulus);
    const endOffsetY = this.computeCalloutOffsetY(totalMs, totalMs);
    const settleOffsetY = this.computeCalloutOffsetY(140, totalMs);
    const boundMinX = Math.max(64, halfW + VIEWPORT.safePadding);
    const boundMaxX = Math.min(VIEWPORT.width - 64, VIEWPORT.width - halfW - VIEWPORT.safePadding);
    const clampedX = clamp(startX, boundMinX, boundMaxX);

    // Target-side midline anchoring (battle only; skipped for explore-stage isLevelUp banners):
    // foe callouts (>= 640) stay on foe side (>= 550, left edge >= 500),
    // ally callouts (< 640) stay on ally side (<= 730, right edge <= 780).
    const isFoeAnchor = !isLevelUp && sideAnchorX >= 640;
    const sideMinX = isLevelUp
      ? boundMinX
      : isFoeAnchor
        ? Math.max(boundMinX, 550)
        : boundMinX;
    const sideMaxX = isLevelUp
      ? boundMaxX
      : isFoeAnchor
        ? boundMaxX
        : Math.min(boundMaxX, 730);
    const strictSideMinX = isLevelUp
      ? boundMinX
      : isFoeAnchor
        ? Math.min(sideMaxX, Math.max(sideMinX, 500 + halfW))
        : boundMinX;
    const strictSideMaxX = isLevelUp
      ? boundMaxX
      : isFoeAnchor
        ? sideMaxX
        : Math.max(sideMinX, Math.min(sideMaxX, 780 - halfW));

    const baseHalfW = estimateCalloutHalfW(
      candText,
      candFs,
      candHasElement,
      candBanner,
      1,
      candIsMinor,
    );
    const baseHalfH = estimateCalloutHalfH(candFs, candBanner, 1, candIsMinor, candHasElement);

    if (
      clampedX >= strictSideMinX &&
      clampedX <= strictSideMaxX &&
      !this.intersectsHudExclusion(clampedX, startY, halfW, halfH, baseHalfW, baseHalfH, isLevelUp) &&
      !this.collidesWithExistingCallout(clampedX, startY, halfW, halfH, skipIdx, true)
    ) {
      return this.setCalloutScratchPos(clampedX, startY);
    }
    // Phase 1: stay at or above crown (dy <= 0); route front-foe callouts cleanly into enemy-side right/tight flank sky
    // Phase 2: only fall back below crown (dy > 0) in non-crown lanes if all above-crown lanes are occupied
    const isAllyBack1Zone = !isLevelUp && clampedX >= 220 && clampedX <= 280;
    const preferRight = clampedX < 280;
    const isFoeFrontZone = !isLevelUp && clampedX >= 640 && clampedX <= 900;
    const dxOrder: readonly number[] = isLevelUp
      ? clampedX + halfW > 1050
        ? CALLOUT_LEVELUP_RIGHT_DX_ORDER
        : CALLOUT_LEVELUP_DEFAULT_DX_ORDER
      : isAllyBack1Zone
        ? CALLOUT_ALLY_BACK1_DX_ORDER
        : preferRight
          ? CALLOUT_PREFER_RIGHT_DX_ORDER
          : isFoeFrontZone
            ? CALLOUT_FOE_FRONT_DX_ORDER
            : clampedX > 900
              ? CALLOUT_FAR_RIGHT_DX_ORDER
              : CALLOUT_DEFAULT_DX_ORDER;
    for (let pIdx = 0; pIdx < CALLOUT_DY_PHASES.length; pIdx += 1) {
      const dyOrder = CALLOUT_DY_PHASES[pIdx]!;
      for (let xIdx = 0; xIdx < dxOrder.length; xIdx += 1) {
        const cx = clampedX + dxOrder[xIdx]!;
        if (cx < strictSideMinX || cx > strictSideMaxX) {
          continue;
        }
        for (let yIdx = 0; yIdx < dyOrder.length; yIdx += 1) {
          const cy = startY + dyOrder[yIdx]!;
          if (
            !this.intersectsHudExclusion(cx, cy, halfW, halfH, baseHalfW, baseHalfH, isLevelUp) &&
            !this.collidesWithExistingCallout(cx, cy, halfW, halfH, skipIdx, true)
          ) {
            return this.setCalloutScratchPos(cx, cy);
          }
        }
      }
      // Wide crit/advantage callouts near the stage edge may have boundMaxX/boundMinX between dx steps
      const edgeX = isFoeAnchor ? strictSideMaxX : strictSideMinX;
      if (edgeX >= strictSideMinX && edgeX <= strictSideMaxX) {
        for (let yIdx = 0; yIdx < dyOrder.length; yIdx += 1) {
          const cy = startY + dyOrder[yIdx]!;
          if (
            !this.intersectsHudExclusion(edgeX, cy, halfW, halfH, baseHalfW, baseHalfH, isLevelUp) &&
            !this.collidesWithExistingCallout(edgeX, cy, halfW, halfH, skipIdx, true)
          ) {
            return this.setCalloutScratchPos(edgeX, cy);
          }
        }
      }
    }
    // Phase 3: crowded AoE fallback — never stack two callouts pixel-on-pixel; keep strictly clear of
    // top-HUD / whisper-bar / bottom-dock / (explore minimap OR battle binding-bar/bossHud/foePrimaryPlate/turnOrderRail)
    // AND preserve creature-crown boxes & back-foe mini-plates in battle (relaxed tight padding).
    const crownTextW = estimateCalloutTextUnits(candText) * candFs;
    const crownEmblemW = candHasElement ? Math.max(16, Math.round(candFs * 0.78)) + 6 : 0;
    const crownPadX = candIsMinor ? 5 : 8;
    const crownRimW = candIsMinor ? 1.0 : 1.1;
    const crownStrokeW = candIsMinor ? Math.max(2.6, candFs * 0.19) : Math.max(4.4, candFs * 0.24);
    const crownContentW = candBanner
      ? crownTextW + 36
      : crownEmblemW + crownTextW + Math.max(crownStrokeW, crownPadX * 2 + crownRimW);
    const crownEmblemHalfW = candHasElement ? Math.ceil(candFs * 0.85) : 0;
    const baseCrownHalfW = Math.max(
      20,
      Math.ceil(crownContentW * 0.5),
      Math.ceil(candText.length * candFs * 0.4) + crownEmblemHalfW + (candBanner ? 18 : 0),
    );

    for (let dyIdx = 0; dyIdx < CALLOUT_FALLBACK_DY_ORDER.length; dyIdx += 1) {
      const cy = startY + CALLOUT_FALLBACK_DY_ORDER[dyIdx]!;
      const topY = cy + endOffsetY - baseHalfH;
      const botY = cy + baseHalfH;
      if (topY < 56 || botY > VIEWPORT.height - 148) {
        continue;
      }
      for (let dxIdx = 0; dxIdx < CALLOUT_FALLBACK_DX_ORDER.length; dxIdx += 1) {
        const cx = clampedX + CALLOUT_FALLBACK_DX_ORDER[dxIdx]!;
        if (cx < sideMinX || cx > sideMaxX) {
          continue;
        }
        if (
          this.intersectsPhase3CoreHud(cx, topY, botY, halfW, isLevelUp) ||
          intersectsPhase3UiDetailRect(cx, topY, botY, halfW, baseCrownHalfW, isLevelUp) ||
          intersectsPhase3CrownRect(cx, cy, baseCrownHalfW, baseHalfH, settleOffsetY, isLevelUp)
        ) {
          continue;
        }
        if (!this.collidesWithExistingCallout(cx, cy, halfW, halfH, skipIdx, true)) {
          return this.setCalloutScratchPos(cx, cy);
        }
      }
    }
    // Single-pass deterministic fallback sweep (preserving creature crowns & mini-plates, zero heap allocations):
    // strictly prefers target-side strict -> target-side relaxed -> full-stage (only for legacy !calloutClarity bursts).
    const minCy = Math.ceil(56 + baseHalfH - endOffsetY);
    const maxCy = Math.floor(VIEWPORT.height - 148 - baseHalfH);
    const sweepMinX = this.calloutClarity ? sideMinX : boundMinX;
    const sweepMaxX = this.calloutClarity ? sideMaxX : boundMaxX;
    const sweep = this.calloutSweepState;
    sweep.hasRelicBounds = this.hasRelicSynergyHudBounds;
    sweep.relicMinX = this.relicSynergyHudMinX;
    sweep.relicMaxX = this.relicSynergyHudMaxX;
    sweep.relicMinY = this.relicSynergyHudMinY;
    sweep.relicMaxY = this.relicSynergyHudMaxY;
    sweep.bossHudActive = this.bossHudActive;
    sweep.minCy = minCy;
    sweep.maxCy = maxCy;
    sweep.endOffsetY = endOffsetY;
    sweep.settleOffsetY = settleOffsetY;
    sweep.baseHalfH = baseHalfH;
    sweep.baseCrownHalfW = baseCrownHalfW;
    sweep.clampedX = clampedX;
    sweep.startY = startY;
    sweep.strictSideMinX = strictSideMinX;
    sweep.strictSideMaxX = strictSideMaxX;
    sweep.sideMinX = sideMinX;
    sweep.sideMaxX = sideMaxX;
    sweep.skipIdx = skipIdx;
    sweep.isLevelUp = isLevelUp;
    sweep.hasBestStrict = false;
    sweep.bestStrictX = 0;
    sweep.bestStrictY = 0;
    sweep.bestStrictDistSq = Number.POSITIVE_INFINITY;
    sweep.hasBestSide = false;
    sweep.bestSideX = 0;
    sweep.bestSideY = 0;
    sweep.bestSideDistSq = Number.POSITIVE_INFINITY;
    sweep.hasBestAny = false;
    sweep.bestAnyX = 0;
    sweep.bestAnyY = 0;
    sweep.bestAnyDistSq = Number.POSITIVE_INFINITY;
    sweep.hasBestUiClear = false;
    sweep.bestUiClearX = 0;
    sweep.bestUiClearY = 0;
    sweep.bestUiClearDistSq = Number.POSITIVE_INFINITY;
    sweep.hasBestCoreHud = false;
    sweep.bestCoreHudX = 0;
    sweep.bestCoreHudY = 0;
    sweep.bestCoreHudDistSq = Number.POSITIVE_INFINITY;

    for (let cy = minCy; cy <= maxCy; cy += 16) {
      considerSweepRow(sweep, cy, sweepMinX, sweepMaxX, true, halfW, halfH);
    }
    if (sweep.hasBestStrict) {
      return this.setCalloutScratchPos(sweep.bestStrictX, sweep.bestStrictY);
    }
    if (sweep.hasBestSide) {
      return this.setCalloutScratchPos(sweep.bestSideX, sweep.bestSideY);
    }
    if (sweep.hasBestAny) {
      return this.setCalloutScratchPos(sweep.bestAnyX, sweep.bestAnyY);
    }
    // Emergency single-row check immediately below the top-left whisper bar (y = 90) so tight 16-event bursts never skip the open alley above allyBack[0]
    const whisperAlleyCy = Math.ceil(90 + baseHalfH - endOffsetY);
    considerSweepRow(sweep, whisperAlleyCy, sweepMinX, sweepMaxX, true, halfW, halfH);
    if (sweep.hasBestStrict) {
      return this.setCalloutScratchPos(sweep.bestStrictX, sweep.bestStrictY);
    }
    if (sweep.hasBestSide) {
      return this.setCalloutScratchPos(sweep.bestSideX, sweep.bestSideY);
    }
    if (sweep.hasBestAny) {
      return this.setCalloutScratchPos(sweep.bestAnyX, sweep.bestAnyY);
    }
    // Extreme legacy (!calloutClarity) crowded burst fallback: relax transient pop margin to base box
    // BEFORE ever sacrificing creature-crown or back-foe mini-plate clearance.
    if (!this.calloutClarity && this.callouts.length >= 6) {
      const relaxedMinX = Math.max(64, baseHalfW + VIEWPORT.safePadding);
      const relaxedMaxX = Math.min(
        VIEWPORT.width - 64,
        VIEWPORT.width - baseHalfW - VIEWPORT.safePadding,
      );
      for (let cy = minCy; cy <= maxCy; cy += 16) {
        considerSweepRow(sweep, cy, relaxedMinX, relaxedMaxX, false, baseHalfW, baseHalfH);
      }
      considerSweepRow(
        sweep,
        whisperAlleyCy,
        relaxedMinX,
        relaxedMaxX,
        false,
        baseHalfW,
        baseHalfH,
      );
      if (sweep.hasBestStrict) {
        return this.setCalloutScratchPos(sweep.bestStrictX, sweep.bestStrictY);
      }
      if (sweep.hasBestSide) {
        return this.setCalloutScratchPos(sweep.bestSideX, sweep.bestSideY);
      }
      if (sweep.hasBestAny) {
        return this.setCalloutScratchPos(sweep.bestAnyX, sweep.bestAnyY);
      }
      if (baseCrownHalfW < baseHalfW) {
        const tightMinX = Math.max(64, baseCrownHalfW + VIEWPORT.safePadding);
        const tightMaxX = Math.min(
          VIEWPORT.width - 64,
          VIEWPORT.width - baseCrownHalfW - VIEWPORT.safePadding,
        );
        for (let cy = minCy; cy <= maxCy; cy += 16) {
          considerSweepRow(sweep, cy, tightMinX, tightMaxX, false, baseCrownHalfW, baseHalfH);
        }
        considerSweepRow(
          sweep,
          whisperAlleyCy,
          tightMinX,
          tightMaxX,
          false,
          baseCrownHalfW,
          baseHalfH,
        );
        if (sweep.hasBestStrict) {
          return this.setCalloutScratchPos(sweep.bestStrictX, sweep.bestStrictY);
        }
        if (sweep.hasBestSide) {
          return this.setCalloutScratchPos(sweep.bestSideX, sweep.bestSideY);
        }
        if (sweep.hasBestAny) {
          return this.setCalloutScratchPos(sweep.bestAnyX, sweep.bestAnyY);
        }
      }
    }
    if (sweep.hasBestUiClear) {
      return this.setCalloutScratchPos(sweep.bestUiClearX, sweep.bestUiClearY);
    }
    if (sweep.hasBestCoreHud) {
      return this.setCalloutScratchPos(sweep.bestCoreHudX, sweep.bestCoreHudY);
    }
    return this.setCalloutScratchPos(clamp(clampedX, sideMinX, sideMaxX), startY);
  }

  private spawnCallout(
    x: number,
    y: number,
    text: string,
    fontSize: number,
    color: string,
    element: ElementId | null,
    banner: boolean,
    rng: () => number,
    targetId: string | null = null,
    tier: CalloutTier = 'major',
    durationMs?: number,
    delayMs = 0,
    meta?: CalloutSpawnMeta,
  ): void {
    const safeDelay = Number.isFinite(delayMs) ? clamp(delayMs, 0, 800) : 0;
    const startAge = safeDelay > 0 ? -safeDelay : 0;
    text =
      typeof text === 'string'
        ? text.length > MAX_TEXT_WIDTH_MEASURE_LENGTH
          ? text.slice(0, MAX_TEXT_WIDTH_MEASURE_LENGTH)
          : text
        : '';
    const safeElement: ElementId | null = isValidElementId(element) ? element : null;
    const safeFs = safeFontSize(fontSize);
    const category: CalloutCategory =
      meta?.category ?? (tier === 'minor' ? 'status' : 'other');
    let priority: number =
      meta?.priority ?? (banner ? 5 : tier === 'minor' ? 1 : 3);
    const numericTotal: number | null = meta?.numericTotal ?? null;
    const damageKind: CalloutDamageKind = meta?.damageKind ?? null;
    const effectiveness: CalloutEffectiveness = meta?.effectiveness ?? null;
    const incomingMultiHitIndex: number | undefined =
      meta?.multiHitIndex !== undefined && Number.isFinite(meta.multiHitIndex)
        ? Math.max(0, Math.floor(meta.multiHitIndex))
        : undefined;
    const incomingTacticalHighlight: VfxTacticalHighlight | null =
      meta?.tacticalHighlight === 'detonate' || meta?.tacticalHighlight === 'exploit'
        ? meta.tacticalHighlight
        : null;
    const compactTokens: string[] | undefined =
      meta?.compactTokens !== undefined ? [...meta.compactTokens] : undefined;

    const reducedStimulusNow = this.isReducedStimulus();
    const candPopScale = resolveCalloutPopScale(
      reducedStimulusNow,
      tier,
      category,
      damageKind,
      effectiveness,
      safeFs,
    );

    const totalMs =
      durationMs !== undefined && Number.isFinite(durationMs) && durationMs > 0
        ? durationMs
        : tier === 'minor'
          ? this.calloutClarity
            ? CLARITY_MINOR_DURATION_MS
            : MINOR_CALLOUT_DURATION_MS
          : VFX_TIMING_MS.calloutTotal;
    const isLevelUp = meta?.isLevelUp === true;

    if (this.calloutClarity) {
      // A. Same-target, same-beat status delta compaction (e.g. '鸣+1'+'鸣+1'->'鸣+2', '鸣+1'+'印+1'->'鸣+1 印+1', max 2 tokens)
      if (category === 'status') {
        const incomingToken = compactTokens?.[0] ?? normalizeCompactStatusToken(text);
        const inMatch = CLARITY_STATUS_TOKEN_RE.exec(incomingToken);
        for (let i = this.callouts.length - 1; i >= 0; i--) {
          const existing = this.callouts[i];
          if (
            existing === undefined ||
            existing.category !== 'status' ||
            !isSameClarityTarget(existing, targetId, x, y) ||
            Math.abs(existing.ageMs - startAge) > CLARITY_SAME_BEAT_WINDOW_MS + TIME_EPSILON_MS
          ) {
            continue;
          }
          const tokens =
            existing.compactTokens !== undefined
              ? existing.compactTokens
              : [normalizeCompactStatusToken(existing.text)];
          let merged = false;
          if (inMatch !== null) {
            const inPrefix = inMatch[1]!;
            const inDelta = Number.parseInt(inMatch[2]!, 10);
            if (Number.isFinite(inDelta) && inDelta > 0) {
              for (let tIdx = 0; tIdx < tokens.length; tIdx++) {
                const tok = tokens[tIdx]!;
                const exMatch = CLARITY_STATUS_TOKEN_RE.exec(tok);
                if (exMatch !== null && exMatch[1] === inPrefix) {
                  const exDelta = Number.parseInt(exMatch[2]!, 10);
                  if (Number.isFinite(exDelta) && exDelta > 0) {
                    tokens[tIdx] = `${inPrefix}+${exDelta + inDelta}`;
                    merged = true;
                    break;
                  }
                }
              }
            }
          }
          let changed = merged;
          if (!merged && tokens.length < 2 && !tokens.includes(incomingToken)) {
            tokens.push(incomingToken);
            changed = true;
          }
          if (!changed) {
            return;
          }
          const nextText = tokens.join(' ');
          const nextAge = mergeCoalescedAgeMs(existing.ageMs, startAge);
          existing.compactTokens = tokens;
          existing.baseText = nextText;
          existing.text = nextText;
          existing.ageMs = nextAge;
          existing.durationMs = Math.max(existing.durationMs, totalMs);
          existing.cachedTextWidth = undefined;
          existing.cachedCtxToken = undefined;
          const nextPopScale = resolveCalloutPopScale(
            reducedStimulusNow,
            existing.tier,
            existing.category,
            existing.damageKind,
            existing.effectiveness,
            existing.fontSize,
          );
          const existingIsMinor = existing.tier === 'minor';
          const nextHalfW = estimateCalloutHalfW(
            existing.text,
            existing.fontSize,
            existing.element !== null,
            existing.banner,
            nextPopScale,
            existingIsMinor,
          );
          const nextHalfH = estimateCalloutHalfH(
            existing.fontSize,
            existing.banner,
            nextPopScale,
            existingIsMinor,
            existing.element !== null,
          );
          const resolved = this.findClearPosition(
            existing.x,
            existing.y,
            nextHalfW,
            nextHalfH,
            i,
            nextAge,
            existing.text,
            existing.fontSize,
            existing.element !== null,
            existing.banner,
            existing.anchorX,
            nextPopScale,
            existing.durationMs,
            existing.isLevelUp === true,
            reducedStimulusNow,
            existingIsMinor,
          );
          existing.x = resolved.x;
          existing.y = resolved.y;
          this.calloutBudgetDirty = true;
          this.enforceVisibleCalloutBudget();
          return;
        }
      }

      // B. Same-target, same-beat damage consolidation (sum numbers, promote crit > tacticalHighlight > advantage > neutral > disadvantage, keep echo distinct from neutral/disadvantage direct hits while merging echo+echo, elevated crit/advantage climax+echo when preserveEchoCallout is off, and corrode+corrode)
      if (category === 'damage' && damageKind !== null) {
        for (let i = this.callouts.length - 1; i >= 0; i--) {
          const existing = this.callouts[i];
          if (
            existing === undefined ||
            existing.category !== 'damage' ||
            existing.damageKind === null ||
            !isSameClarityTarget(existing, targetId, x, y)
          ) {
            continue;
          }
          const ageDeltaMs = Math.abs(existing.ageMs - startAge);
          if (ageDeltaMs > CLARITY_SAME_BEAT_WINDOW_MS + TIME_EPSILON_MS) {
            continue;
          }
          const isMultiHitDistinct =
            (incomingMultiHitIndex !== undefined &&
              existing.multiHitIndex !== undefined &&
              incomingMultiHitIndex !== existing.multiHitIndex) ||
            ((incomingMultiHitIndex !== undefined || existing.multiHitIndex !== undefined) &&
              ageDeltaMs >= CLARITY_STAGGER_SEPARATION_MS - TIME_EPSILON_MS);
          if (isMultiHitDistinct) {
            continue;
          }
          const exKind = existing.damageKind;
          const isCrossEchoMix = (exKind === 'echo') !== (damageKind === 'echo');
          if (
            isCrossEchoMix &&
            (this.preserveEchoCallout ||
              ageDeltaMs >= CLARITY_STAGGER_SEPARATION_MS - TIME_EPSILON_MS ||
              incomingMultiHitIndex !== undefined ||
              existing.multiHitIndex !== undefined)
          ) {
            continue;
          }
          const bothCorrode = exKind === 'corrode' && damageKind === 'corrode';
          const bothEcho = exKind === 'echo' && damageKind === 'echo';
          const bothDirect =
            (exKind === 'hit' || exKind === 'crit') &&
            (damageKind === 'hit' || damageKind === 'crit');
          const isEchoDirectClimaxMerge =
            (exKind === 'echo' &&
              (damageKind === 'crit' || (damageKind === 'hit' && effectiveness === 'advantage'))) ||
            (damageKind === 'echo' &&
              (exKind === 'crit' || (exKind === 'hit' && existing.effectiveness === 'advantage')));
          if (!bothCorrode && !bothEcho && !bothDirect && !isEchoDirectClimaxMerge) {
            continue;
          }
          let targetIdx = i;
          let mergedTotal = sumNullablePositive(existing.numericTotal, numericTotal);
          let mergedAge = mergeCoalescedAgeMs(existing.ageMs, startAge);
          let mergedDurationMs = Math.max(existing.durationMs, totalMs);
          let nextDamageKind: CalloutDamageKind;
          let nextEff: CalloutEffectiveness;
          let nextFs: number;
          let nextColor: string;
          let nextPriority: number;
          let nextElement: ElementId | null;
          let nextText: string;
          let nextHighlight: VfxTacticalHighlight | null = null;

          if (bothCorrode) {
            nextDamageKind = 'corrode';
            nextEff = null;
            nextFs = Math.max(existing.fontSize, safeFs);
            nextColor = PALETTE.clanCorrode;
            nextPriority = Math.max(existing.priority, priority);
            nextElement = null;
            nextText = mergedTotal !== null ? `蚀 -${mergedTotal}` : '蚀';
          } else if (bothEcho) {
            nextDamageKind = 'echo';
            nextEff = null;
            nextFs = Math.max(existing.fontSize, safeFs);
            nextColor = PALETTE.elMetal;
            nextPriority = Math.max(existing.priority, priority);
            nextElement = null;
            nextText = mergedTotal !== null ? `回声 ${mergedTotal}` : '回声';
          } else {
            let mergedIsCrit = exKind === 'crit' || damageKind === 'crit';
            const exHighlight = existing.tacticalHighlight ?? null;
            let mergedHighlight: VfxTacticalHighlight | null = mergedIsCrit
              ? null
              : incomingTacticalHighlight === 'detonate' || exHighlight === 'detonate'
                ? 'detonate'
                : (incomingTacticalHighlight ?? exHighlight);
            const exEff = exKind === 'echo' ? null : existing.effectiveness;
            const inEff = damageKind === 'echo' ? null : effectiveness;
            let mergedEff: CalloutEffectiveness =
              getEffectivenessRank(inEff) >= getEffectivenessRank(exEff)
                ? (inEff ?? exEff ?? 'neutral')
                : (exEff ?? 'neutral');
            const incomingPromotes =
              (damageKind === 'crit' && exKind !== 'crit') ||
              (incomingTacticalHighlight !== null && exHighlight === null) ||
              (incomingTacticalHighlight === 'detonate' && exHighlight === 'exploit') ||
              getEffectivenessRank(inEff) > getEffectivenessRank(exEff);
            let mergedElement: ElementId | null =
              mergedIsCrit || mergedHighlight !== null || mergedEff === 'advantage'
                ? incomingPromotes
                  ? (safeElement ?? existing.element)
                  : (existing.element ?? safeElement)
                : null;

            if (mergedIsCrit || mergedHighlight !== null || mergedEff === 'advantage') {
              for (let j = this.callouts.length - 1; j >= 0; j--) {
                if (j === targetIdx) {
                  continue;
                }
                const sibling = this.callouts[j];
                if (
                  sibling === undefined ||
                  sibling.category !== 'damage' ||
                  sibling.damageKind === null ||
                  sibling.damageKind === 'corrode' ||
                  !isSameClarityTarget(sibling, targetId, x, y)
                ) {
                  continue;
                }
                const sibAgeDeltaMs = Math.abs(sibling.ageMs - startAge);
                if (sibAgeDeltaMs > CLARITY_SAME_BEAT_WINDOW_MS + TIME_EPSILON_MS) {
                  continue;
                }
                const sibMultiHitDistinct =
                  (incomingMultiHitIndex !== undefined &&
                    sibling.multiHitIndex !== undefined &&
                    incomingMultiHitIndex !== sibling.multiHitIndex) ||
                  ((incomingMultiHitIndex !== undefined || sibling.multiHitIndex !== undefined) &&
                    sibAgeDeltaMs >= CLARITY_STAGGER_SEPARATION_MS - TIME_EPSILON_MS);
                if (sibMultiHitDistinct) {
                  continue;
                }
                if (
                  sibling.damageKind === 'echo' &&
                  (this.preserveEchoCallout ||
                    sibAgeDeltaMs >= CLARITY_STAGGER_SEPARATION_MS - TIME_EPSILON_MS ||
                    incomingMultiHitIndex !== undefined ||
                    existing.multiHitIndex !== undefined)
                ) {
                  continue;
                }
                mergedTotal = sumNullablePositive(mergedTotal, sibling.numericTotal);
                mergedAge = mergeCoalescedAgeMs(mergedAge, sibling.ageMs);
                mergedDurationMs = Math.max(mergedDurationMs, sibling.durationMs);
                const sibIsCrit = sibling.damageKind === 'crit';
                const sibHighlight = sibling.tacticalHighlight ?? null;
                const sibEff = sibling.damageKind === 'echo' ? null : sibling.effectiveness;
                const sibPromotes =
                  (sibIsCrit && !mergedIsCrit) ||
                  (sibHighlight !== null && mergedHighlight === null) ||
                  (sibHighlight === 'detonate' && mergedHighlight === 'exploit') ||
                  getEffectivenessRank(sibEff) > getEffectivenessRank(mergedEff);
                mergedIsCrit = mergedIsCrit || sibIsCrit;
                mergedHighlight = mergedIsCrit
                  ? null
                  : sibHighlight === 'detonate' || mergedHighlight === 'detonate'
                    ? 'detonate'
                    : (mergedHighlight ?? sibHighlight);
                if (getEffectivenessRank(sibEff) > getEffectivenessRank(mergedEff)) {
                  mergedEff = sibEff ?? mergedEff;
                }
                mergedElement = sibPromotes
                  ? (sibling.element ?? mergedElement)
                  : (mergedElement ?? sibling.element);
                this.callouts.splice(j, 1);
                if (j < targetIdx) {
                  targetIdx -= 1;
                }
              }
            }

            nextDamageKind = mergedIsCrit ? 'crit' : 'hit';
            nextEff = mergedEff;
            nextHighlight = mergedIsCrit ? null : mergedHighlight;
            nextFs =
              mergedIsCrit || nextHighlight !== null
                ? 30
                : mergedEff === 'advantage'
                  ? 26
                  : mergedEff === 'disadvantage'
                    ? 17
                    : 20;
            nextColor =
              mergedIsCrit || nextHighlight !== null || mergedEff === 'advantage'
                ? PALETTE.amberBright
                : mergedEff === 'disadvantage'
                  ? PALETTE.textSecondary
                  : PALETTE.textPrimary;
            nextPriority =
              mergedIsCrit || nextHighlight !== null ? 5 : mergedEff === 'advantage' ? 4 : 3;
            nextElement =
              mergedIsCrit || nextHighlight !== null || mergedEff === 'advantage'
                ? mergedElement
                : null;
            if (mergedIsCrit) {
              const relSuffix =
                mergedEff === 'advantage' ? ' 克▲' : mergedEff === 'disadvantage' ? ' 阻▼' : '';
              nextText =
                mergedTotal !== null ? `${mergedTotal} 暴击${relSuffix}` : `暴击${relSuffix}`;
            } else if (nextHighlight !== null) {
              const highlightTag = nextHighlight === 'detonate' ? '引爆▲' : '破绽▲';
              nextText = mergedTotal !== null ? `${mergedTotal} ${highlightTag}` : highlightTag;
            } else if (mergedEff === 'advantage') {
              nextText = mergedTotal !== null ? `${mergedTotal} 克▲` : '克▲';
            } else if (mergedEff === 'disadvantage') {
              nextText = mergedTotal !== null ? `${mergedTotal} 阻▼` : '阻▼';
            } else {
              nextText = mergedTotal !== null ? String(mergedTotal) : existing.baseText || text;
            }
          }

          existing.numericTotal = mergedTotal;
          existing.damageKind = nextDamageKind;
          existing.effectiveness = nextEff;
          existing.tacticalHighlight = nextHighlight;
          if (existing.fontSize !== nextFs) {
            existing.fontSize = nextFs;
            existing.font = buildCalloutFont(
              nextFs,
              existing.tier,
              existing.banner,
              this.calloutClarity,
              existing.isLevelUp === true,
            );
          }
          existing.color = nextColor;
          existing.priority = nextPriority;
          existing.element = nextElement;
          existing.baseText = nextText;
          existing.text = nextText;
          existing.ageMs = mergedAge;
          existing.durationMs = mergedDurationMs;
          existing.cachedTextWidth = undefined;
          existing.cachedCtxToken = undefined;
          const nextPopScale = resolveCalloutPopScale(
            reducedStimulusNow,
            existing.tier,
            existing.category,
            existing.damageKind,
            existing.effectiveness,
            existing.fontSize,
          );
          const existingIsMinor = existing.tier === 'minor';
          const nextHalfW = estimateCalloutHalfW(
            existing.text,
            existing.fontSize,
            existing.element !== null,
            existing.banner,
            nextPopScale,
            existingIsMinor,
          );
          const nextHalfH = estimateCalloutHalfH(
            existing.fontSize,
            existing.banner,
            nextPopScale,
            existingIsMinor,
            existing.element !== null,
          );
          const resolved = this.findClearPosition(
            existing.x,
            existing.y,
            nextHalfW,
            nextHalfH,
            targetIdx,
            mergedAge,
            existing.text,
            existing.fontSize,
            existing.element !== null,
            existing.banner,
            existing.anchorX,
            nextPopScale,
            existing.durationMs,
            existing.isLevelUp === true,
            reducedStimulusNow,
            existingIsMinor,
          );
          existing.x = resolved.x;
          existing.y = resolved.y;
          this.calloutBudgetDirty = true;
          this.enforceVisibleCalloutBudget();
          return;
        }
      }

      // C. Same-target, same-beat heal numeric consolidation
      if (category === 'heal') {
        for (let i = this.callouts.length - 1; i >= 0; i--) {
          const existing = this.callouts[i];
          if (
            existing === undefined ||
            existing.category !== 'heal' ||
            !isSameClarityTarget(existing, targetId, x, y) ||
            Math.abs(existing.ageMs - startAge) > CLARITY_SAME_BEAT_WINDOW_MS + TIME_EPSILON_MS
          ) {
            continue;
          }
          const nextTotal = sumNullablePositive(existing.numericTotal, numericTotal);
          const nextText = nextTotal !== null ? `+${nextTotal}` : existing.baseText;
          const nextAge = mergeCoalescedAgeMs(existing.ageMs, startAge);
          existing.numericTotal = nextTotal;
          existing.baseText = nextText;
          existing.text = nextText;
          existing.ageMs = nextAge;
          existing.durationMs = Math.max(existing.durationMs, totalMs);
          existing.cachedTextWidth = undefined;
          existing.cachedCtxToken = undefined;
          const nextPopScale = resolveCalloutPopScale(
            reducedStimulusNow,
            existing.tier,
            existing.category,
            existing.damageKind,
            existing.effectiveness,
            existing.fontSize,
          );
          const existingIsMinor = existing.tier === 'minor';
          const nextHalfW = estimateCalloutHalfW(
            existing.text,
            existing.fontSize,
            existing.element !== null,
            existing.banner,
            nextPopScale,
            existingIsMinor,
          );
          const nextHalfH = estimateCalloutHalfH(
            existing.fontSize,
            existing.banner,
            nextPopScale,
            existingIsMinor,
            existing.element !== null,
          );
          const resolved = this.findClearPosition(
            existing.x,
            existing.y,
            nextHalfW,
            nextHalfH,
            i,
            nextAge,
            existing.text,
            existing.fontSize,
            existing.element !== null,
            existing.banner,
            existing.anchorX,
            nextPopScale,
            existing.durationMs,
            existing.isLevelUp === true,
            reducedStimulusNow,
            existingIsMinor,
          );
          existing.x = resolved.x;
          existing.y = resolved.y;
          this.calloutBudgetDirty = true;
          this.enforceVisibleCalloutBudget();
          return;
        }
      }

      // D. Cross-target same-beat shield_break cap: always preserve one priority-5 prominent 破盾,
      //    while letting secondary simultaneous breaks yield priority to crit/advantage damage numbers.
      if (category === 'break') {
        for (let i = this.callouts.length - 1; i >= 0; i--) {
          const existing = this.callouts[i];
          if (
            existing !== undefined &&
            existing.category === 'break' &&
            existing.priority >= 5 &&
            !isSameClarityTarget(existing, targetId, x, y) &&
            Math.abs(existing.ageMs - startAge) <=
              CLARITY_SHIELD_BREAK_DEDUP_WINDOW_MS + TIME_EPSILON_MS
          ) {
            priority = 2;
            break;
          }
        }
      }
    }

    // 1. De-clutter simultaneous stack-delta micro-callouts on the same unit in-place (legacy mode: '印 +1' + '印 +1' -> '印 +2').
    if (!this.calloutClarity && targetId !== null) {
      const incomingMatch = STACK_DELTA_CALLOUT_RE.exec(text);
      if (incomingMatch !== null) {
        const prefix = incomingMatch[1]!;
        const incomingSep = incomingMatch[2] ?? '';
        const incomingDelta = Number.parseInt(incomingMatch[3]!, 10);
        if (Number.isFinite(incomingDelta) && incomingDelta > 0) {
          for (let i = this.callouts.length - 1; i >= 0; i--) {
            const existing = this.callouts[i];
            if (existing === undefined || existing.targetId !== targetId) {
              continue;
            }
            const samePhase =
              startAge < 0
                ? existing.ageMs < 0 && Math.abs(existing.ageMs - startAge) <= 30
                : existing.ageMs >= 0
                  ? existing.ageMs < CALLOUT_COALESCE_WINDOW_MS
                  : -existing.ageMs <= 30;
            if (!samePhase) {
              continue;
            }
            const existingMatch = STACK_DELTA_CALLOUT_RE.exec(existing.text);
            if (existingMatch === null || existingMatch[1] !== prefix) {
              continue;
            }
            const existingDelta = Number.parseInt(existingMatch[3]!, 10);
            if (!Number.isFinite(existingDelta) || existingDelta <= 0) {
              continue;
            }
            const sep = existingMatch[2] ?? incomingSep;
            const nextText = `${prefix}${sep}+${existingDelta + incomingDelta}`;
            const nextAge = startAge < 0 ? Math.max(existing.ageMs, startAge) : 0;
            existing.baseText = nextText;
            existing.text = nextText;
            existing.ageMs = nextAge;
            existing.durationMs = Math.max(existing.durationMs, totalMs);
            existing.cachedTextWidth = undefined;
            existing.cachedCtxToken = undefined;
            const nextPopScale = resolveCalloutPopScale(
              reducedStimulusNow,
              existing.tier,
              existing.category,
              existing.damageKind,
              existing.effectiveness,
              existing.fontSize,
            );
            const existingIsMinor = existing.tier === 'minor';
            const nextHalfW = estimateCalloutHalfW(
              existing.text,
              existing.fontSize,
              existing.element !== null,
              existing.banner,
              nextPopScale,
              existingIsMinor,
            );
            const nextHalfH = estimateCalloutHalfH(
              existing.fontSize,
              existing.banner,
              nextPopScale,
              existingIsMinor,
              existing.element !== null,
            );
            const resolved = this.findClearPosition(
              existing.x,
              existing.y,
              nextHalfW,
              nextHalfH,
              i,
              nextAge,
              existing.text,
              existing.fontSize,
              existing.element !== null,
              existing.banner,
              existing.anchorX,
              nextPopScale,
              existing.durationMs,
              existing.isLevelUp === true,
              reducedStimulusNow,
              existingIsMinor,
            );
            existing.x = resolved.x;
            existing.y = resolved.y;
            this.calloutBudgetDirty = true;
            this.enforceVisibleCalloutBudget();
            return;
          }
        }
      }
    }

    // 1b. Coalesce identical non-numeric status callouts (e.g. duplicate '破盾' / '闪避')
    //     on the same target within the same beat / active window (<= 120ms) cleanly in-place
    //     so multi-beat / echo exchanges never stack overlapping duplicate status labels.
    if (!CALLOUT_HAS_DIGIT_RE.test(text)) {
      for (let i = this.callouts.length - 1; i >= 0; i--) {
        const existing = this.callouts[i];
        if (existing === undefined || existing.baseText !== text) {
          continue;
        }
        const sameTarget =
          targetId !== null
            ? existing.targetId === targetId
            : existing.targetId === null &&
              Math.abs(existing.anchorX - x) <= 24 &&
              Math.abs(existing.anchorY - y) <= 24;
        if (!sameTarget) {
          continue;
        }
        if (Math.abs(existing.ageMs - startAge) <= STATUS_CALLOUT_COALESCE_WINDOW_MS + TIME_EPSILON_MS) {
          const nextAge =
            existing.ageMs < 0 && startAge < 0 ? Math.max(existing.ageMs, startAge) : 0;
          existing.ageMs = nextAge;
          existing.durationMs = Math.max(existing.durationMs, totalMs);
          existing.text = existing.baseText;
          const nextPopScale = resolveCalloutPopScale(
            reducedStimulusNow,
            existing.tier,
            existing.category,
            existing.damageKind,
            existing.effectiveness,
            existing.fontSize,
          );
          const existingIsMinor = existing.tier === 'minor';
          const nextHalfW = estimateCalloutHalfW(
            existing.text,
            existing.fontSize,
            existing.element !== null,
            existing.banner,
            nextPopScale,
            existingIsMinor,
          );
          const nextHalfH = estimateCalloutHalfH(
            existing.fontSize,
            existing.banner,
            nextPopScale,
            existingIsMinor,
            existing.element !== null,
          );
          const resolved = this.findClearPosition(
            existing.x,
            existing.y,
            nextHalfW,
            nextHalfH,
            i,
            nextAge,
            existing.text,
            existing.fontSize,
            existing.element !== null,
            existing.banner,
            existing.anchorX,
            nextPopScale,
            existing.durationMs,
            existing.isLevelUp === true,
            reducedStimulusNow,
            existingIsMinor,
          );
          existing.x = resolved.x;
          existing.y = resolved.y;
          this.calloutBudgetDirty = true;
          this.enforceVisibleCalloutBudget();
          return;
        }
      }
    }

    // 2. Coalesce identical same-tick burst callouts on the same target (legacy mode: 3-hit '9 阻▼' -> '9 阻▼ ×3')
    if (!this.calloutClarity) {
      for (let i = this.callouts.length - 1; i >= 0; i--) {
        const existing = this.callouts[i];
        if (existing === undefined) {
          continue;
        }
        const sameBurstPhase =
          startAge < 0
            ? existing.ageMs < 0 && Math.abs(existing.ageMs - startAge) <= 20
            : existing.ageMs >= 0
              ? existing.ageMs <= 20
              : -existing.ageMs <= 20;
        if (
          sameBurstPhase &&
          existing.baseText === text &&
          Math.abs(existing.anchorX - x) <= 24 &&
          Math.abs(existing.anchorY - y) <= 24
        ) {
          existing.repeatCount += 1;
          existing.text = `${existing.baseText} ×${existing.repeatCount}`;
          const nextAge = startAge < 0 ? Math.max(existing.ageMs, startAge) : 0;
          existing.ageMs = nextAge;
          existing.durationMs = Math.max(existing.durationMs, totalMs);
          existing.cachedTextWidth = undefined;
          existing.cachedCtxToken = undefined;
          const nextPopScale = resolveCalloutPopScale(
            reducedStimulusNow,
            existing.tier,
            existing.category,
            existing.damageKind,
            existing.effectiveness,
            existing.fontSize,
          );
          const existingIsMinor = existing.tier === 'minor';
          const nextHalfW = estimateCalloutHalfW(
            existing.text,
            existing.fontSize,
            existing.element !== null,
            existing.banner,
            nextPopScale,
            existingIsMinor,
          );
          const nextHalfH = estimateCalloutHalfH(
            existing.fontSize,
            existing.banner,
            nextPopScale,
            existingIsMinor,
            existing.element !== null,
          );
          const resolved = this.findClearPosition(
            existing.x,
            existing.y,
            nextHalfW,
            nextHalfH,
            i,
            nextAge,
            existing.text,
            existing.fontSize,
            existing.element !== null,
            existing.banner,
            existing.anchorX,
            nextPopScale,
            existing.durationMs,
            existing.isLevelUp === true,
            reducedStimulusNow,
            existingIsMinor,
          );
          existing.x = resolved.x;
          existing.y = resolved.y;
          this.calloutBudgetDirty = true;
          this.enforceVisibleCalloutBudget();
          return;
        }
      }
    }

    const insertionOrder = ++this.nextCalloutSeq;
    const incomingPreview: FloatingCallout = {
      ageMs: startAge,
      durationMs: totalMs,
      x,
      y,
      anchorX: x,
      anchorY: y,
      baseText: text,
      repeatCount: 1,
      text,
      fontSize: safeFs,
      font: buildCalloutFont(safeFs, tier, banner, this.calloutClarity, isLevelUp),
      color,
      element: safeElement,
      banner,
      targetId,
      tier,
      category,
      priority,
      numericTotal,
      damageKind,
      effectiveness,
      ...(incomingMultiHitIndex !== undefined ? { multiHitIndex: incomingMultiHitIndex } : {}),
      ...(incomingTacticalHighlight !== null ? { tacticalHighlight: incomingTacticalHighlight } : {}),
      ...(compactTokens !== undefined ? { compactTokens } : {}),
      isLevelUp: meta?.isLevelUp === true,
      insertionOrder,
      hasRendered: false,
    };

    if (this.calloutClarity) {
      // Pre-check active budget when spawning an immediately visible callout:
      // low-priority status callouts yield silently without jostling high-priority placements,
      // while higher-priority callouts evict the doomed callout before positioning.
      if (startAge >= 0) {
        let visibleCount = 0;
        let worstVisIdx = -1;
        let worstVis: FloatingCallout | undefined;
        for (let i = 0; i < this.callouts.length; i++) {
          const cand = this.callouts[i];
          if (
            cand === undefined ||
            cand.ageMs < 0 ||
            cand.ageMs + TIME_EPSILON_MS >= cand.durationMs
          ) {
            continue;
          }
          visibleCount += 1;
          if (worstVis === undefined || outranksCallout(worstVis, cand)) {
            worstVis = cand;
            worstVisIdx = i;
          }
        }
        if (visibleCount >= this.maxVisibleCallouts && worstVis !== undefined) {
          if (outranksCallout(worstVis, incomingPreview)) {
            return;
          }
          if (worstVisIdx >= 0) {
            this.callouts.splice(worstVisIdx, 1);
          }
        }
      }

      // Priority-aware eviction if total queue (including delayed beats) hits MAX_CALLOUTS.
      // Never evict an active visible callout (ageMs >= 0) ahead of any pending delayed callout (ageMs < 0)
      // when an unshown delayed callout arrives!
      while (this.callouts.length >= BattleVfxDirector.MAX_CALLOUTS) {
        let worstDelayedIdx = -1;
        let worstDelayed: FloatingCallout | undefined;
        let worstAnyIdx = -1;
        let worstAny: FloatingCallout | undefined;
        for (let i = 0; i < this.callouts.length; i++) {
          const cand = this.callouts[i];
          if (cand === undefined) {
            continue;
          }
          if (cand.ageMs < 0) {
            if (worstDelayed === undefined || outranksCalloutForPoolEviction(worstDelayed, cand)) {
              worstDelayed = cand;
              worstDelayedIdx = i;
            }
          }
          if (worstAny === undefined || outranksCalloutForPoolEviction(worstAny, cand)) {
            worstAny = cand;
            worstAnyIdx = i;
          }
        }
        const targetWorst =
          incomingPreview.ageMs < 0 && worstDelayed !== undefined ? worstDelayed : worstAny;
        const evictIdx =
          incomingPreview.ageMs < 0 && worstDelayed !== undefined ? worstDelayedIdx : worstAnyIdx;
        if (targetWorst === undefined) {
          break;
        }
        if (incomingPreview.ageMs < 0 && targetWorst.ageMs >= 0) {
          if (incomingPreview.priority <= targetWorst.priority) {
            return;
          }
        } else if (outranksCalloutForPoolEviction(targetWorst, incomingPreview)) {
          return;
        }
        if (evictIdx >= 0) {
          this.callouts.splice(evictIdx, 1);
        } else {
          this.callouts.shift();
        }
      }
    } else {
      while (this.callouts.length >= BattleVfxDirector.MAX_CALLOUTS) {
        this.callouts.shift();
      }
    }

    const candIsMinor = tier === 'minor';
    const candHalfW = estimateCalloutHalfW(
      text,
      safeFs,
      safeElement !== null,
      banner,
      candPopScale,
      candIsMinor,
    );
    const candHalfH = estimateCalloutHalfH(
      safeFs,
      banner,
      candPopScale,
      candIsMinor,
      safeElement !== null,
    );
    const minX = Math.max(64, candHalfW + VIEWPORT.safePadding);
    const maxX = Math.min(VIEWPORT.width - 64, VIEWPORT.width - candHalfW - VIEWPORT.safePadding);
    const jitterX = isLevelUp ? 0 : (rng() * 2 - 1) * 10;
    const baseX = clamp(x + jitterX, minX, maxX);
    // Keep back-row foe burst callouts elevated clear of `[J] 越排目标` pill (y=262..282) & crown (y <= 236),
    // and vertically stagger multi-hit combo segments so rapid 2-3 hit popups climb cleanly without stacking.
    const multiHitStaggerY =
      incomingMultiHitIndex !== undefined && incomingMultiHitIndex > 0
        ? -Math.min(incomingMultiHitIndex, 3) * 26
        : 0;
    const rawBaseY = y + multiHitStaggerY;
    const baseY = !isLevelUp && baseX > 880 ? Math.min(rawBaseY, 236) : rawBaseY;
    const resolved = this.findClearPosition(
      baseX,
      baseY,
      candHalfW,
      candHalfH,
      -1,
      startAge,
      text,
      safeFs,
      safeElement !== null,
      banner,
      x,
      candPopScale,
      totalMs,
      isLevelUp,
      reducedStimulusNow,
      candIsMinor,
    );

    incomingPreview.x = resolved.x;
    incomingPreview.y = resolved.y;
    this.callouts.push(incomingPreview);
    this.calloutBudgetDirty = true;
    this.enforceVisibleCalloutBudget();
  }

  private computeCalloutOffsetY(ageMs: number, totalMs: number): number {
    if (this.isReducedStimulus()) {
      return 0;
    }
    if (ageMs < 120) {
      return -36 * easeOutQuint(clamp(ageMs / 120, 0, 1));
    }
    const fadeStart = Math.max(120, computeCalloutFadeStartMs(totalMs));
    if (ageMs < fadeStart) {
      return -36 - 6 * easeOutQuad(clamp((ageMs - 120) / Math.max(1, fadeStart - 120), 0, 1));
    }
    return -42 - 6 * easeInOutCubic(clamp((ageMs - fadeStart) / Math.max(1, totalMs - fadeStart), 0, 1));
  }

  private resolveParticleBurstCount(normalCount: number): number {
    if (this.reducedMotion || normalCount <= 0) {
      return 0;
    }
    return normalCount;
  }

  /**
   * Acquires a slot from the pre-allocated fixed pool (zero allocations).
   * If full, recycles the slot with highest lifetime progress (breaking ties
   * in FIFO ring order from `particleCursor`) so the hard cap of
   * `particleCapacity` (<= 80) is strictly respected.
   */
  private acquireParticleSlot(): ParticleSlot | null {
    if (this.reducedMotion || this.particleCapacity <= 0) {
      return null;
    }

    // 1. Fast search for an inactive slot starting from cursor
    for (let step = 0; step < this.particleCapacity; step++) {
      const idx = (this.particleCursor + step) % this.particleCapacity;
      const slot = this.particles[idx];
      if (slot !== undefined && !slot.active) {
        slot.active = true;
        slot.ageMs = 0;
        slot.suppressCoreFlare = false;
        slot.syncDelayWithHitstop = false;
        slot.isLevelUpMote = false;
        this.activeParticleCount++;
        this.particleCursor = (idx + 1) % this.particleCapacity;
        return slot;
      }
    }

    // 2. Pool saturated: recycle the oldest (highest normalized progress) active slot,
    //    scanning from `particleCursor` so equal-age slots recycle in FIFO order.
    let oldestIdx = this.particleCursor % this.particleCapacity;
    let maxProgress = Number.NEGATIVE_INFINITY;
    for (let step = 0; step < this.particleCapacity; step++) {
      const idx = (this.particleCursor + step) % this.particleCapacity;
      const slot = this.particles[idx];
      if (slot === undefined) continue;
      const progress = slot.durationMs > 0 ? slot.ageMs / slot.durationMs : 1;
      if (progress > maxProgress) {
        maxProgress = progress;
        oldestIdx = idx;
      }
    }

    const recycled = this.particles[oldestIdx];
    if (recycled === undefined) {
      return null;
    }
    recycled.active = true;
    recycled.ageMs = 0;
    recycled.suppressCoreFlare = false;
    recycled.syncDelayWithHitstop = false;
    recycled.isLevelUpMote = false;
    this.particleCursor = (oldestIdx + 1) % this.particleCapacity;
    return recycled;
  }

  // ---------------------------------------------------------------------------
  // In-Place Update Passes (Zero Per-Frame Array Allocations)
  // ---------------------------------------------------------------------------

  private advanceHitFlashes(dtMs: number, simDtMs: number, frameStartClockMs: number): void {
    if (this.hitFlashes.length === 0) {
      return;
    }
    for (let i = 0; i < this.hitFlashes.length; i++) {
      const flash = this.hitFlashes[i];
      if (flash === undefined) {
        continue;
      }
      const prevAgeMs = flash.ageMs;
      flash.ageMs += dtMs;
      if (
        prevAgeMs < 0 &&
        flash.ageMs < 0 &&
        flash.rawDelayMs !== undefined &&
        flash.rawDelayMs > 0
      ) {
        flash.rawDelayMs = Math.max(
          0,
          flash.rawDelayMs - (flash.syncDelayWithHitstop === true ? simDtMs : dtMs),
        );
      }
      if (
        !this.reducedMotion &&
        prevAgeMs < 0 &&
        flash.ageMs >= 0 &&
        flash.ageMs + TIME_EPSILON_MS < flash.durationMs
      ) {
        const crossClockMs = frameStartClockMs + Math.min(dtMs, -prevAgeMs);
        this.recordUnitHitFlashClock(flash.unitId, crossClockMs);
      }
    }
    compactInPlace(this.hitFlashes, isTimedItemActive);
  }

  private advanceTimedList<T extends { ageMs: number; readonly durationMs: number }>(
    items: T[],
    dtMs: number,
  ): void {
    if (items.length === 0) {
      return;
    }
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item !== undefined) {
        item.ageMs += dtMs;
      }
    }
    compactInPlace(items, isTimedItemActive);
  }

  private advanceCallouts(dtMs: number): void {
    if (this.callouts.length === 0) {
      return;
    }
    let anyExpired = false;
    for (let i = 0; i < this.callouts.length; i++) {
      const c = this.callouts[i];
      if (c === undefined) {
        continue;
      }
      const prevAgeMs = c.ageMs;
      c.ageMs += dtMs;
      if (c.ageMs + TIME_EPSILON_MS >= c.durationMs) {
        anyExpired = true;
        this.calloutBudgetDirty = true;
      } else if (prevAgeMs < 0 && c.ageMs >= 0) {
        this.calloutBudgetDirty = true;
      }
    }
    if (anyExpired) {
      compactInPlace(this.callouts, isTimedItemActive);
    }
  }

  private normalizeFrameFreezeIntervals(): void {
    const count = this.frameFreezeStarts.length;
    if (count <= 1) {
      return;
    }
    // In-place insertion sort by start time (count is typically <= 4; zero allocations)
    for (let i = 1; i < count; i++) {
      const s = this.frameFreezeStarts[i]!;
      const e = this.frameFreezeEnds[i]!;
      let j = i - 1;
      while (j >= 0 && this.frameFreezeStarts[j]! > s) {
        this.frameFreezeStarts[j + 1] = this.frameFreezeStarts[j]!;
        this.frameFreezeEnds[j + 1] = this.frameFreezeEnds[j]!;
        j -= 1;
      }
      this.frameFreezeStarts[j + 1] = s;
      this.frameFreezeEnds[j + 1] = e;
    }
    // Merge overlapping intervals in place
    let writeIdx = 0;
    for (let i = 1; i < count; i++) {
      const nextS = this.frameFreezeStarts[i]!;
      const nextE = this.frameFreezeEnds[i]!;
      if (nextS <= this.frameFreezeEnds[writeIdx]! + TIME_EPSILON_MS) {
        if (nextE > this.frameFreezeEnds[writeIdx]!) {
          this.frameFreezeEnds[writeIdx] = nextE;
        }
      } else {
        writeIdx += 1;
        this.frameFreezeStarts[writeIdx] = nextS;
        this.frameFreezeEnds[writeIdx] = nextE;
      }
    }
    this.frameFreezeStarts.length = writeIdx + 1;
    this.frameFreezeEnds.length = writeIdx + 1;
  }

  private computeUnfrozenDurationMs(startOffsetMs: number, endOffsetMs: number): number {
    const span = endOffsetMs - startOffsetMs;
    if (span <= TIME_EPSILON_MS) {
      return 0;
    }
    const count = this.frameFreezeStarts.length;
    if (count === 0) {
      return span;
    }
    let frozenMs = 0;
    for (let i = 0; i < count; i++) {
      const fStart = this.frameFreezeStarts[i]!;
      const fEnd = this.frameFreezeEnds[i]!;
      if (fEnd <= startOffsetMs) {
        continue;
      }
      if (fStart >= endOffsetMs) {
        break;
      }
      const overlapStart = fStart > startOffsetMs ? fStart : startOffsetMs;
      const overlapEnd = fEnd < endOffsetMs ? fEnd : endOffsetMs;
      if (overlapEnd > overlapStart) {
        frozenMs += overlapEnd - overlapStart;
      }
    }
    const unfrozen = span - frozenMs;
    return unfrozen > TIME_EPSILON_MS ? unfrozen : 0;
  }

  private findRealOffsetForUnfrozenMs(targetUnfrozenMs: number, maxRealMs: number): number {
    let rem = targetUnfrozenMs;
    let cursor = 0;
    const count = this.frameFreezeStarts.length;
    for (let i = 0; i < count; i++) {
      const fStart = this.frameFreezeStarts[i]!;
      const fEnd = this.frameFreezeEnds[i]!;
      if (fStart > cursor) {
        const gap = fStart - cursor;
        if (rem <= gap + TIME_EPSILON_MS) {
          return clamp(cursor + rem, 0, maxRealMs);
        }
        rem -= gap;
      }
      if (fEnd > cursor) {
        cursor = fEnd;
      }
    }
    return clamp(cursor + rem, 0, maxRealMs);
  }

  /**
   * Read-only, zero-allocation inverse projection of `findRealOffsetForUnfrozenMs`:
   * maps an intra-beat unfrozen delay (`syncDelayWithHitstop === true`) to its true
   * wall-clock landing offset from `this.elapsedClockMs`, accounting for active
   * `hitstopRemainingMs` and all earlier queued `pendingHitstops`.
   */
  private projectRealDelayForUnfrozenMs(unfrozenDelayMs: number): number {
    if (!Number.isFinite(unfrozenDelayMs) || unfrozenDelayMs <= TIME_EPSILON_MS) {
      return 0;
    }
    let realTime = this.hitstopRemainingMs > TIME_EPSILON_MS ? this.hitstopRemainingMs : 0;
    const pendingCount = Math.min(this.pendingHitstops.length, 30);
    if (pendingCount === 0) {
      return realTime + unfrozenDelayMs;
    }
    let unfrozen = 0;
    let appliedMask = 0;
    for (let iter = 0; iter <= pendingCount; iter++) {
      const remTarget = unfrozenDelayMs - unfrozen;
      if (remTarget <= TIME_EPSILON_MS) {
        return realTime;
      }
      let minGap = Number.POSITIVE_INFINITY;
      for (let i = 0; i < pendingCount; i++) {
        if ((appliedMask & (1 << i)) !== 0) {
          continue;
        }
        const p = this.pendingHitstops[i];
        if (p === undefined || p.delayRemainingMs <= TIME_EPSILON_MS) {
          appliedMask |= 1 << i;
          continue;
        }
        if (p.syncWithHitstop) {
          if (p.delayRemainingMs + TIME_EPSILON_MS < unfrozenDelayMs) {
            const gap = p.delayRemainingMs > unfrozen ? p.delayRemainingMs - unfrozen : 0;
            if (gap < minGap) {
              minGap = gap;
            }
          }
        } else if (p.delayRemainingMs <= realTime + TIME_EPSILON_MS) {
          minGap = 0;
        } else {
          const gap = p.delayRemainingMs - realTime;
          if (gap + TIME_EPSILON_MS < remTarget && gap < minGap) {
            minGap = gap;
          }
        }
      }
      if (!Number.isFinite(minGap)) {
        return realTime + remTarget;
      }
      unfrozen += minGap;
      realTime += minGap;
      let maxEndReal = realTime;
      for (let i = 0; i < pendingCount; i++) {
        if ((appliedMask & (1 << i)) !== 0) {
          continue;
        }
        const p = this.pendingHitstops[i];
        if (p === undefined) {
          appliedMask |= 1 << i;
          continue;
        }
        if (p.syncWithHitstop) {
          if (
            p.delayRemainingMs + TIME_EPSILON_MS < unfrozenDelayMs &&
            p.delayRemainingMs <= unfrozen + TIME_EPSILON_MS
          ) {
            appliedMask |= 1 << i;
            const endReal = realTime + p.durationMs;
            if (endReal > maxEndReal) {
              maxEndReal = endReal;
            }
          }
        } else if (p.delayRemainingMs <= realTime + TIME_EPSILON_MS) {
          appliedMask |= 1 << i;
          const endReal = p.delayRemainingMs + p.durationMs;
          if (endReal > maxEndReal) {
            maxEndReal = endReal;
          }
        }
      }
      realTime = maxEndReal;
    }
    return realTime + Math.max(0, unfrozenDelayMs - unfrozen);
  }

  private resolveSyncedFlashDelayMs(safeDelay: number): number {
    return safeDelay > 0 && safeDelay < INTRA_BEAT_HITSTOP_SYNC_MAX_DELAY_MS
      ? this.projectRealDelayForUnfrozenMs(safeDelay)
      : safeDelay;
  }

  private updateUnitMotions(realDtMs: number, simDtMs: number): void {
    if (this.unitMotions.length === 0) {
      return;
    }
    for (let i = 0; i < this.unitMotions.length; i++) {
      const motion = this.unitMotions[i];
      if (motion === undefined) {
        continue;
      }
      if (motion.ageMs < motion.delayMs) {
        const waitRem = motion.delayMs - motion.ageMs;
        const syncWait =
          motion.freezeDuringHitstop && motion.delayMs < INTRA_BEAT_HITSTOP_SYNC_MAX_DELAY_MS;
        if (syncWait) {
          if (simDtMs + TIME_EPSILON_MS < waitRem) {
            motion.ageMs += simDtMs;
          } else {
            motion.ageMs = motion.delayMs + Math.max(0, simDtMs - waitRem);
          }
        } else if (realDtMs + TIME_EPSILON_MS < waitRem) {
          motion.ageMs += realDtMs;
        } else {
          const crossOffset = clamp(waitRem, 0, realDtMs);
          const activeAdvance = motion.freezeDuringHitstop
            ? this.computeUnfrozenDurationMs(crossOffset, realDtMs)
            : Math.max(0, realDtMs - crossOffset);
          motion.ageMs = motion.delayMs + activeAdvance;
        }
      } else {
        motion.ageMs += motion.freezeDuringHitstop ? simDtMs : realDtMs;
      }
    }
    compactInPlace(this.unitMotions, isUnitMotionActive);
  }

  private updateStageEffects(realDtMs: number, simDtMs: number, frameStartClockMs: number): void {
    if (this.stageEffects.length === 0) {
      return;
    }
    for (let i = 0; i < this.stageEffects.length; i++) {
      const effect = this.stageEffects[i];
      if (effect === undefined) {
        continue;
      }
      if (effect.ageMs < 0) {
        const waitRem = -effect.ageMs;
        const syncWait = effect.freezeDuringHitstop && effect.syncDelayWithHitstop === true;
        if (syncWait) {
          if (simDtMs + TIME_EPSILON_MS < waitRem) {
            effect.ageMs += simDtMs;
          } else {
            effect.ageMs = Math.max(0, simDtMs - waitRem);
          }
        } else if (realDtMs + TIME_EPSILON_MS < waitRem) {
          effect.ageMs += realDtMs;
          if (effect.kind === 'impact_flash') {
            if (effect.rawDelayMs !== undefined && effect.rawDelayMs > 0) {
              effect.rawDelayMs = Math.max(
                0,
                effect.rawDelayMs - (effect.syncDelayWithHitstop === true ? simDtMs : realDtMs),
              );
            }
            if (effect.oldestSyncedRawDelayMs !== undefined) {
              const nextOldest = effect.oldestSyncedRawDelayMs - simDtMs;
              const nextNewest =
                (effect.newestSyncedRawDelayMs ?? effect.oldestSyncedRawDelayMs) - simDtMs;
              if (nextOldest > TIME_EPSILON_MS) {
                effect.oldestSyncedRawDelayMs = nextOldest;
                effect.newestSyncedRawDelayMs = Math.max(0, nextNewest);
              } else {
                effect.oldestSyncedRawDelayMs = undefined;
                effect.newestSyncedRawDelayMs = undefined;
              }
            }
            if (effect.oldestUnsyncedAgeMs !== undefined) {
              const nextOldest = effect.oldestUnsyncedAgeMs + realDtMs;
              const nextNewest =
                (effect.newestUnsyncedAgeMs ?? effect.oldestUnsyncedAgeMs) + realDtMs;
              if (nextOldest < -TIME_EPSILON_MS) {
                effect.oldestUnsyncedAgeMs = nextOldest;
                effect.newestUnsyncedAgeMs = Math.min(0, nextNewest);
              } else {
                effect.oldestUnsyncedAgeMs = undefined;
                effect.newestUnsyncedAgeMs = undefined;
              }
            }
          }
        } else {
          const crossOffset = clamp(waitRem, 0, realDtMs);
          const activeAdvance = effect.freezeDuringHitstop
            ? this.computeUnfrozenDurationMs(crossOffset, realDtMs)
            : Math.max(0, realDtMs - crossOffset);
          effect.ageMs = activeAdvance;
          if (effect.kind === 'impact_flash') {
            effect.oldestSyncedRawDelayMs = undefined;
            effect.newestSyncedRawDelayMs = undefined;
            effect.oldestUnsyncedAgeMs = undefined;
            effect.newestUnsyncedAgeMs = undefined;
          }
          if (!this.reducedMotion && effect.ageMs + TIME_EPSILON_MS < effect.durationMs) {
            if (effect.kind === 'impact_flash' && effect.suppressCoreFlare !== true) {
              const crossClockMs = frameStartClockMs + crossOffset;
              this.recordImpactFlashClock(effect.targetId, crossClockMs);
            } else if (
              (effect.kind === 'level_up' || effect.kind === 'bind_success') &&
              effect.suppressCoreFlare !== true &&
              !this.isReducedStimulus()
            ) {
              const crossClockMs = frameStartClockMs + crossOffset;
              this.recordGlobalFlashClock(crossClockMs);
            }
          }
        }
      } else {
        effect.ageMs += effect.freezeDuringHitstop ? simDtMs : realDtMs;
      }
    }
    compactInPlace(this.stageEffects, isStageEffectActive);
  }

  private updateParticles(realDtMs: number, simDtMs: number): void {
    if (this.activeParticleCount === 0) {
      return;
    }

    const reducedStimulus = this.isReducedStimulus();
    for (let i = 0; i < this.particleCapacity; i++) {
      const p = this.particles[i];
      if (p === undefined || !p.active) {
        continue;
      }

      let activeStepMs: number;
      if (p.ageMs < 0) {
        const waitRem = -p.ageMs;
        const syncWait = p.freezeDuringHitstop && p.syncDelayWithHitstop;
        if (syncWait) {
          if (simDtMs + TIME_EPSILON_MS < waitRem) {
            p.ageMs += simDtMs;
            continue;
          }
          activeStepMs = Math.max(0, simDtMs - waitRem);
          p.ageMs = activeStepMs;
        } else {
          if (realDtMs + TIME_EPSILON_MS < waitRem) {
            p.ageMs += realDtMs;
            continue;
          }
          const crossOffset = clamp(waitRem, 0, realDtMs);
          activeStepMs = p.freezeDuringHitstop
            ? this.computeUnfrozenDurationMs(crossOffset, realDtMs)
            : Math.max(0, realDtMs - crossOffset);
          p.ageMs = activeStepMs;
        }
      } else {
        activeStepMs = p.freezeDuringHitstop ? simDtMs : realDtMs;
        if (activeStepMs <= 0) {
          continue;
        }
        p.ageMs += activeStepMs;
      }

      if (p.ageMs + TIME_EPSILON_MS >= p.durationMs) {
        p.active = false;
        p.isLevelUpMote = false;
        this.activeParticleCount--;
        continue;
      }

      if (p.kind === 'codex_shard' || p.kind === 'converge_spark') {
        const rawT = clamp(p.ageMs / p.durationMs, 0, 1);
        const t = p.kind === 'codex_shard' ? easeInOutQuad(rawT) : easeOutCubic(rawT);
        const inv = 1 - t;
        p.x = inv * inv * p.startX + 2 * inv * t * p.ctrlX + t * t * p.endX;
        p.y = inv * inv * p.startY + 2 * inv * t * p.ctrlY + t * t * p.endY;
        const tanX = 2 * inv * (p.ctrlX - p.startX) + 2 * t * (p.endX - p.ctrlX);
        const tanY = 2 * inv * (p.ctrlY - p.startY) + 2 * t * (p.endY - p.ctrlY);
        if (Math.hypot(tanX, tanY) > 0.01) {
          p.angle = Math.atan2(tanY, tanX);
        }
      } else if (activeStepMs > 0) {
        const dtSec = activeStepMs / 1000;
        const damping = p.drag > 0 ? Math.exp(-p.drag * dtSec) : 1;
        p.vx = p.vx * damping;
        p.vy = (p.vy + p.ay * dtSec) * damping;
        p.x += p.vx * dtSec;
        p.y += p.vy * dtSec;
        if (!reducedStimulus) {
          p.angle += p.spin * dtSec;
        }
      }
    }

    if (this.activeParticleCount < 0) {
      this.activeParticleCount = 0;
    }
  }

  // ---------------------------------------------------------------------------
  // Canvas2D Rendering Passes
  // ---------------------------------------------------------------------------

  private drawParticles(ctx: CanvasRenderingContext2D): void {
    if (this.activeParticleCount === 0 || this.reducedMotion) {
      return;
    }

    const baseAlpha = readBaseAlpha(ctx);
    const reducedStimulus = this.isReducedStimulus();
    for (let i = 0; i < this.particleCapacity; i++) {
      const p = this.particles[i];
      if (p === undefined || !p.active || p.ageMs < 0) {
        continue;
      }

      const t = clamp(p.ageMs / p.durationMs, 0, 1);
      // Impact bursts render at full crisp opacity from frame 0 (including while frozen during hitstop);
      // only ritual converging sparks ease in gently with a visible floor.
      const fadeIn =
        p.kind === 'converge_spark' ? (t < 0.12 ? 0.4 + 0.6 * (t / 0.12) : 1) : 1;
      const fadeOut = t > 0.65 ? 1 - (t - 0.65) / 0.35 : 1;
      const isIvoryParticle = p.color === WARM_IVORY_GLOW;
      const suppressFlare = reducedStimulus || p.suppressCoreFlare;
      const drawColor =
        suppressFlare && isIvoryParticle
          ? p.accentColor !== PALETTE.inkDeep && p.accentColor !== WARM_IVORY_GLOW
            ? p.accentColor
            : PALETTE.amberBright
          : p.color;
      const drawAccentColor =
        suppressFlare && (isIvoryParticle || p.accentColor === WARM_IVORY_GLOW)
          ? PALETTE.inkDeep
          : p.accentColor;
      const stimulusMul = reducedStimulus ? OS_REDUCED_STIMULUS_PARTICLE_ALPHA_FACTOR : 1;
      const alpha = clamp(p.alpha * fadeIn * fadeOut * stimulusMul, 0, 1);
      if (alpha <= 0.01) {
        continue;
      }

      ctx.save();
      try {
        writeBaseAlphaSafe(ctx, baseAlpha * alpha);

        switch (p.kind) {
        case 'diamond':
        case 'converge_spark': {
          const sc = p.kind === 'converge_spark' ? 0.65 + 0.55 * (1 - t) : 1 - 0.25 * t;
          ctx.translate(p.x, p.y);
          ctx.rotate(p.angle);
          ctx.beginPath();
          traceDiamond(ctx, 0, 0, p.size * 0.72 * sc, p.size * 1.15 * sc);
          ctx.fillStyle = drawColor;
          ctx.fill();
          ctx.strokeStyle = drawAccentColor;
          ctx.lineWidth = 1;
          ctx.stroke();
          break;
        }

        case 'ink_drop': {
          const sc = 1 - 0.3 * t;
          const speedAngle =
            Math.hypot(p.vx, p.vy) > 5 ? Math.atan2(p.vy, p.vx) : p.angle;
          ctx.translate(p.x, p.y);
          ctx.rotate(speedAngle);
          ctx.beginPath();
          ctx.moveTo(p.size * 1.3 * sc, 0);
          ctx.lineTo(0, p.size * 0.58 * sc);
          ctx.lineTo(-p.size * 1.1 * sc, 0);
          ctx.lineTo(0, -p.size * 0.58 * sc);
          ctx.closePath();
          ctx.fillStyle = drawColor;
          ctx.fill();
          ctx.strokeStyle = PALETTE.borderStrong;
          ctx.lineWidth = 0.9;
          ctx.stroke();
          break;
        }

        case 'shard': {
          const sc = 1 - 0.28 * t;
          ctx.translate(p.x, p.y);
          ctx.rotate(p.angle);
          ctx.beginPath();
          ctx.moveTo(p.size * 1.55 * sc, 0);
          ctx.lineTo(-p.size * 0.4 * sc, p.size * 0.48 * sc);
          ctx.lineTo(-p.size * 1.15 * sc, 0);
          ctx.lineTo(-p.size * 0.4 * sc, -p.size * 0.48 * sc);
          ctx.closePath();
          ctx.fillStyle = drawColor;
          ctx.fill();
          ctx.strokeStyle = drawAccentColor;
          ctx.lineWidth = 1;
          ctx.stroke();
          break;
        }

        case 'hex_shard': {
          const sc = 1 - 0.22 * t;
          ctx.translate(p.x, p.y);
          ctx.rotate(p.angle);
          ctx.beginPath();
          traceHexShard(ctx, p.size * sc);
          ctx.fillStyle = drawColor;
          ctx.fill();
          ctx.strokeStyle = drawAccentColor;
          ctx.lineWidth = 1.25;
          ctx.stroke();
          break;
        }

        case 'codex_shard': {
          // Framerate-independent golden ribbon wake trailing along Bezier tangent
          const wakeLen = 18 * Math.sin(t * Math.PI);
          if (wakeLen > 1) {
            ctx.beginPath();
            ctx.moveTo(p.x - Math.cos(p.angle) * wakeLen, p.y - Math.sin(p.angle) * wakeLen);
            ctx.lineTo(p.x, p.y);
            ctx.strokeStyle = withAlpha(drawAccentColor, 0.8);
            ctx.lineWidth = 2.2;
            ctx.lineCap = 'round';
            ctx.stroke();
          }

          ctx.translate(p.x, p.y);
          ctx.rotate(p.angle);
          const sc = 0.85 + 0.38 * Math.sin(t * Math.PI);
          ctx.beginPath();
          traceDiamond(ctx, 0, 0, p.size * 1.25 * sc, p.size * 0.56 * sc);
          ctx.fillStyle = drawColor;
          ctx.fill();
          ctx.strokeStyle = PALETTE.inkDeep;
          ctx.lineWidth = 1;
          ctx.stroke();
          break;
        }

        case 'ember_spark': {
          // Rising jagged flame cinder with bright warm-ivory hot tip
          const sc = 1 - 0.3 * t;
          const velAngle = Math.hypot(p.vx, p.vy) > 5 ? Math.atan2(p.vy, p.vx) : p.angle;
          ctx.translate(p.x, p.y);
          ctx.rotate(velAngle);
          ctx.beginPath();
          ctx.moveTo(p.size * 1.65 * sc, 0);
          ctx.lineTo(p.size * 0.15 * sc, p.size * 0.58 * sc);
          ctx.lineTo(-p.size * 0.65 * sc, p.size * 0.24 * sc);
          ctx.lineTo(-p.size * 1.35 * sc, 0);
          ctx.lineTo(-p.size * 0.65 * sc, -p.size * 0.24 * sc);
          ctx.lineTo(p.size * 0.15 * sc, -p.size * 0.58 * sc);
          ctx.closePath();
          ctx.fillStyle = drawColor;
          ctx.fill();
          ctx.strokeStyle = drawAccentColor;
          ctx.lineWidth = 0.9;
          ctx.stroke();
          // Hot inner cinder streak (suppressed under reducedStimulus or <3Hz governor flare suppression)
          if (!suppressFlare) {
            ctx.beginPath();
            ctx.moveTo(-p.size * 0.4 * sc, 0);
            ctx.lineTo(p.size * 0.95 * sc, 0);
            ctx.strokeStyle = WARM_IVORY_GLOW;
            ctx.lineWidth = 1.1;
            ctx.stroke();
          }
          break;
        }

        case 'water_drop': {
          // Velocity-aligned curved teardrop water bead with specular highlight
          const sc = 1 - 0.25 * t;
          const velAngle = Math.hypot(p.vx, p.vy) > 5 ? Math.atan2(p.vy, p.vx) : p.angle;
          const r = Math.max(1.2, p.size * sc);
          ctx.translate(p.x, p.y);
          ctx.rotate(velAngle);
          ctx.beginPath();
          ctx.moveTo(-r * 1.45, 0);
          const waterQuad = readQuadraticCurveToSafe(ctx);
          let drewWaterQuad = false;
          if (waterQuad !== null) {
            try {
              waterQuad.call(ctx, r * 0.15, -r * 0.9, r * 0.95, 0);
              waterQuad.call(ctx, r * 0.15, r * 0.9, -r * 1.45, 0);
              drewWaterQuad = true;
            } catch {
              ctx.beginPath();
              ctx.moveTo(-r * 1.45, 0);
            }
          }
          if (!drewWaterQuad) {
            ctx.lineTo(r * 0.2, -r * 0.65);
            ctx.lineTo(r * 0.95, 0);
            ctx.lineTo(r * 0.2, r * 0.65);
          }
          ctx.closePath();
          ctx.fillStyle = drawColor;
          ctx.fill();
          ctx.strokeStyle = drawAccentColor;
          ctx.lineWidth = 0.9;
          ctx.stroke();
          break;
        }

        case 'leaf_blade': {
          // Spinning botanical leaf/petal shard with central midrib vein
          const sc = 1 - 0.2 * t;
          const r = Math.max(1.4, p.size * sc);
          ctx.translate(p.x, p.y);
          ctx.rotate(p.angle);
          ctx.beginPath();
          ctx.moveTo(-r * 1.25, 0);
          const leafQuad = readQuadraticCurveToSafe(ctx);
          let drewLeafQuad = false;
          if (leafQuad !== null) {
            try {
              leafQuad.call(ctx, 0, -r * 0.92, r * 1.25, 0);
              leafQuad.call(ctx, 0, r * 0.92, -r * 1.25, 0);
              drewLeafQuad = true;
            } catch {
              ctx.beginPath();
              ctx.moveTo(-r * 1.25, 0);
            }
          }
          if (!drewLeafQuad) {
            ctx.lineTo(0, -r * 0.62);
            ctx.lineTo(r * 1.25, 0);
            ctx.lineTo(0, r * 0.62);
          }
          ctx.closePath();
          ctx.fillStyle = drawColor;
          ctx.fill();
          ctx.strokeStyle = drawAccentColor;
          ctx.lineWidth = 0.95;
          ctx.stroke();
          // Central leaf midrib vein
          ctx.beginPath();
          ctx.moveTo(-r * 0.85, 0);
          ctx.lineTo(r * 0.85, 0);
          ctx.strokeStyle = PALETTE.jadeBright;
          ctx.lineWidth = 0.9;
          ctx.stroke();
          break;
        }

        case 'metal_gleam': {
          // High-velocity razor-thin steel needle ricochet spark + glint tail
          const sc = 1 - 0.26 * t;
          const velAngle = Math.hypot(p.vx, p.vy) > 5 ? Math.atan2(p.vy, p.vx) : p.angle;
          const len = Math.max(2.5, p.size * 2.4 * sc);
          const halfW = Math.max(0.8, p.size * 0.34 * sc);
          ctx.translate(p.x, p.y);
          ctx.rotate(velAngle);
          // Metallic streak wake (suppressed under reducedStimulus or <3Hz governor flare suppression)
          if (!suppressFlare) {
            ctx.beginPath();
            ctx.moveTo(-len * 1.35, 0);
            ctx.lineTo(len * 0.4, 0);
            ctx.strokeStyle = withAlpha(WARM_IVORY_GLOW, 0.72);
            ctx.lineWidth = 1.2;
            ctx.stroke();
          }
          // Razor needle body
          ctx.beginPath();
          ctx.moveTo(len, 0);
          ctx.lineTo(0, halfW);
          ctx.lineTo(-len * 0.75, 0);
          ctx.lineTo(0, -halfW);
          ctx.closePath();
          ctx.fillStyle = drawColor;
          ctx.fill();
          ctx.strokeStyle = drawAccentColor;
          ctx.lineWidth = 0.9;
          ctx.stroke();
          break;
        }

        case 'rock_chunk': {
          // Chunky 5-sided angular basalt boulder shard with mineral bevel
          const sc = 1 - 0.16 * t;
          const r = Math.max(1.8, p.size * sc);
          ctx.translate(p.x, p.y);
          ctx.rotate(p.angle);
          ctx.beginPath();
          ctx.moveTo(-r * 0.85, -r * 0.45);
          ctx.lineTo(r * 0.15, -r * 1.05);
          ctx.lineTo(r * 1.02, -r * 0.22);
          ctx.lineTo(r * 0.58, r * 0.92);
          ctx.lineTo(-r * 0.78, r * 0.68);
          ctx.closePath();
          ctx.fillStyle = drawColor;
          ctx.fill();
          ctx.strokeStyle = PALETTE.inkDeep;
          ctx.lineWidth = 1.2;
          ctx.stroke();
          // Chiseled mineral ridge bevel
          ctx.beginPath();
          ctx.moveTo(-r * 0.55, -r * 0.2);
          ctx.lineTo(r * 0.12, -r * 0.68);
          ctx.lineTo(r * 0.65, -r * 0.12);
          ctx.strokeStyle = drawAccentColor;
          ctx.lineWidth = 1.0;
          ctx.stroke();
          break;
        }

          default:
            assertNever(p.kind);
        }
      } finally {
        writeBaseAlphaSafe(ctx, baseAlpha);
        ctx.restore();
      }
    }
  }

  private drawStageEffect(
    ctx: CanvasRenderingContext2D,
    effect: StageEffect,
    width: number,
    height: number,
  ): void {
    if (effect.ageMs < 0) {
      return;
    }
    const elemOpts = getElementalDrawOptions(this.reducedMotion, this.isReducedStimulus());
    switch (effect.kind) {
      case 'cast_sigil':
        drawCastSigil(ctx, effect, elemOpts);
        break;
      case 'element_projectile':
        drawElementProjectile(ctx, effect, elemOpts);
        break;
      case 'aoe_sweep':
        drawAoeSweepEffect(ctx, effect, elemOpts);
        break;
      case 'strike_arc':
        this.drawStrikeArc(ctx, effect);
        break;
      case 'impact_flash':
        this.drawImpactFlash(ctx, effect);
        break;
      case 'element_residue':
        drawElementResidue(ctx, effect, elemOpts);
        break;
      case 'defeat_ring':
        this.drawDefeatRing(ctx, effect);
        break;
      case 'level_up':
        this.drawLevelUp(ctx, effect);
        break;
      case 'miss_ghost':
        this.drawMissGhost(ctx, effect);
        break;
      case 'frost_ring':
        this.drawFrostRing(ctx, effect);
        break;
      case 'boss_interrupt_ring':
        this.drawBossInterruptRing(ctx, effect);
        break;
      case 'shield_absorb':
        this.drawShieldAbsorb(ctx, effect);
        break;
      case 'shield_pierce':
        this.drawShieldPierce(ctx, effect);
        break;
      case 'resisted_deflect':
        this.drawResistedDeflectMark(ctx, effect);
        break;
      case 'weakness_glyph':
        this.drawWeaknessGlyph(ctx, effect);
        break;
      case 'corrode_burst':
        this.drawCorrodeBurst(ctx, effect);
        break;
      case 'seal_stamp':
        this.drawSealStamp(ctx, effect);
        break;
      case 'echo_wave':
        this.drawEchoWave(ctx, effect);
        break;
      case 'ember_flare':
        this.drawEmberFlare(ctx, effect);
        break;
      case 'heal_ripple':
        this.drawHealRipple(ctx, effect);
        break;
      case 'swap_pedestal':
        this.drawSwapPedestal(ctx, effect);
        break;
      case 'bind_attempt':
        this.drawBindAttempt(ctx, effect);
        break;
      case 'bind_success':
        this.drawBindSuccess(ctx, effect, width, height);
        break;
      case 'bind_fail_rage':
        this.drawBindFailRage(ctx, effect);
        break;
      case 'boss_intro':
        this.drawBossIntro(ctx, effect, width, height);
        break;
      default:
        assertNever(effect.kind);
    }
  }

  private drawStrikeArc(ctx: CanvasRenderingContext2D, effect: StageEffect): void {
    if (
      !Number.isFinite(effect.x) ||
      !Number.isFinite(effect.y) ||
      !Number.isFinite(effect.ageMs) ||
      !Number.isFinite(effect.durationMs) ||
      effect.durationMs <= 0 ||
      !Number.isFinite(effect.scale) ||
      effect.scale <= 0
    ) {
      return;
    }
    const t = clamp(effect.ageMs / effect.durationMs, 0, 1);
    // Bold full-opacity punch on t = 0..0.24 (including hitstop freeze & recoil entry), smooth decay after
    const alpha = t < 0.24 ? 1 : 1 - easeOutQuad((t - 0.24) / 0.76);
    if (alpha <= 0.01) return;

    const rm = this.reducedMotion;
    const rs = !rm && this.isReducedStimulus();
    const calm = rm || rs;
    const e = calm ? 0.45 : easeOutCubic(t);
    const isCrit = effect.isCrit === true;
    const isUltimate = effect.skillTier === 'ultimate' || effect.isDetonate === true;
    const backRow = effect.isBackRow ?? isBackRowX(effect.x);
    const elemOpts = getElementalDrawOptions(rm, this.isReducedStimulus());
    const untypedAlphaScale = rs ? 0.68 : 1;

    ctx.save();
    let dashed = false;
    try {
      // Keep dashed ground telegraph ONLY for untyped fallback hits; elemental strikes use full 4-phase projectile
      if (
        !isValidElementId(effect.element) &&
        t < 0.55 &&
        Number.isFinite(effect.sourceX) &&
        Number.isFinite(effect.sourceY)
      ) {
        const lineAlpha = (1 - t / 0.55) * (rm ? 0.28 : 0.44 * untypedAlphaScale);
        ctx.strokeStyle = withAlpha(effect.color, lineAlpha);
        ctx.lineWidth = effect.isHeavy ? 2.2 : 1.3;
        dashed = true;
        setLineDashSafe(ctx, DASH_TELEGRAPH);
        ctx.beginPath();
        ctx.moveTo(effect.sourceX, effect.sourceY + 34);
        ctx.lineTo(effect.x, effect.y + 34);
        ctx.stroke();
        setLineDashSafe(ctx, DASH_EMPTY);
        dashed = false;
      }

      ctx.translate(effect.x, effect.y);

      switch (effect.element) {
        case 'fire':
          drawFireStrike(ctx, effect, t, e, alpha, elemOpts);
          break;
        case 'water':
          drawWaterStrike(ctx, effect, t, e, alpha, elemOpts);
          break;
        case 'wood':
          drawWoodStrike(ctx, effect, t, e, alpha, elemOpts);
          break;
        case 'metal':
          drawMetalStrike(ctx, effect, t, e, alpha, elemOpts);
          break;
        case 'earth':
          drawEarthStrike(ctx, effect, t, e, alpha, elemOpts);
          break;
        default: {
          // Fallback calligraphic dark-ink slash arc
          const fallbackTilt =
            !calm &&
            effect.strikeTiltOffsetRad !== undefined &&
            Number.isFinite(effect.strikeTiltOffsetRad)
              ? clamp(effect.strikeTiltOffsetRad, -Math.PI * 0.5, Math.PI * 0.5)
              : 0;
          ctx.save();
          try {
            ctx.rotate((Number.isFinite(effect.angle) ? effect.angle : 0) - 0.45 + fallbackTilt);
            const radius = Math.min(backRow ? 44 : 68, (36 + 20 * e) * effect.scale);
            const sweep = Math.PI * (calm ? 0.72 : 0.72 + 0.14 * t);

            ctx.lineCap = 'round';
            ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * (rm ? 0.45 : 0.88 * untypedAlphaScale));
            ctx.lineWidth = Math.max(1.2, (effect.isHeavy ? 8.5 : 5.8) * (1 - t * 0.42));
            ctx.beginPath();
            ctx.arc(0, 0, radius, -sweep * 0.5, sweep * 0.5);
            ctx.stroke();

            ctx.strokeStyle = withAlpha(effect.color, alpha * (rm ? 0.5 : untypedAlphaScale));
            ctx.lineWidth = Math.max(0.9, (effect.isHeavy ? 4.4 : 2.9) * (1 - t * 0.42));
            ctx.beginPath();
            ctx.arc(0, 0, radius, -sweep * 0.46, sweep * 0.46);
            ctx.stroke();
          } finally {
            ctx.restore();
          }
          break;
        }
      }

    if (isUltimate && !isCrit) {
      drawUltimateSealRing(ctx, effect, t, e, alpha, elemOpts);
    }

    if (isCrit) {
      this.drawCritImpactOverlay(ctx, effect, t, e, alpha, elemOpts);
      this.drawCritBreakthroughSlash(ctx, effect, t, e, alpha, elemOpts);
    } else if (effect.isHeavy && effect.isDisadvantage !== true) {
      // Crisp 4-point star-diamond impact spark on advantage/ultimate hits
      // (stroke-only in reducedMotion or governor-suppressed flare, attenuated in reducedStimulus)
      const suppressFlare = effect.suppressCoreFlare === true;
      const starR = Math.min(backRow ? 32 : 44, (20 + 14 * e) * effect.scale);
      ctx.beginPath();
      traceFourPointStar(ctx, 0, 0, starR, starR * 0.22);
      if (!rm && !suppressFlare) {
        ctx.fillStyle = withAlpha(
          effect.secondaryColor,
          alpha * (this.isReducedStimulus() ? 0.24 : 0.62),
        );
        ctx.fill();
      }
      const rawStrokeAlpha = alpha * (rm ? 0.4 : this.isReducedStimulus() ? 0.68 : 1);
      ctx.strokeStyle = withAlpha(
        effect.color,
        suppressFlare ? Math.min(0.45, rawStrokeAlpha) : rawStrokeAlpha,
      );
      ctx.lineWidth = 1.4;
      ctx.stroke();
    } else {
      const safeElement: ElementId | null = isValidElementId(effect.element)
        ? effect.element
        : null;
      const isElemental = safeElement !== null;
      // Reduced-motion static elemental hit-tick during hit snap window (t <= 0.76),
      // gated identically to Lever 1 so shielded/blocked/pierce, disadvantaged, and
      // multi-hit follow-up strikes never stack or clutter shield overlays.
      // (reducedStimulus && !rm already renders strictly 1 static Lever-1 contact mark
      // below with alpha <= 0.36, avoiding double-stacked static marks.)
      if (
        rm &&
        safeElement !== null &&
        t <= 0.76 &&
        effect.isDisadvantage !== true &&
        effect.hasShieldOverlay !== true &&
        (effect.multiHitIndex === undefined || effect.multiHitIndex === 0)
      ) {
        this.drawCalmElementalHitTick(
          ctx,
          safeElement,
          effect.scale,
          backRow,
          t,
          alpha,
        );
      }

      if (
        !rm &&
        effect.isDisadvantage !== true &&
        effect.hasShieldOverlay !== true &&
        (effect.multiHitIndex === undefined || effect.multiHitIndex === 0)
      ) {
        // Unresisted plain single-hit directional contact focal accent (0 fills, 0 #FFF6DF, 0 curves on metal)
        const dirAngle = Number.isFinite(effect.angle) ? effect.angle : 0;
        const accentColor =
          effect.color === WARM_IVORY_GLOW ? PALETTE.amberPrimary : effect.color;
        const s = effect.scale;

        // 1. Three crisp forward exit spark ticks along angle + [0, 0.34, -0.34] (t in [0, 0.52], skipped in reducedStimulus)
        if (!rs && isElemental && t <= 0.52) {
          const sparkFade = 1 - easeOutQuad(clamp(t / 0.52, 0, 1));
          const sparkAlpha = alpha * sparkFade;
          if (sparkAlpha > 0.01) {
            const r0 = 10 * s;
            const r1 = (18 + 14 * e) * s;
            ctx.lineCap = effect.element === 'metal' ? 'butt' : 'round';
            ctx.beginPath();
            for (let i = 0; i < PLAIN_HIT_SPARK_OFFSETS.length; i++) {
              const ang = dirAngle + PLAIN_HIT_SPARK_OFFSETS[i]!;
              const ca = Math.cos(ang);
              const sa = Math.sin(ang);
              ctx.moveTo(ca * r0, sa * r0);
              ctx.lineTo(ca * r1, sa * r1);
            }
            ctx.strokeStyle = withAlpha(PALETTE.inkDeep, sparkAlpha * 0.86);
            ctx.lineWidth = Math.max(1.8, 3.2 * (1 - t * 0.55));
            ctx.stroke();

            ctx.beginPath();
            for (let i = 0; i < PLAIN_HIT_SPARK_OFFSETS.length; i++) {
              const ang = dirAngle + PLAIN_HIT_SPARK_OFFSETS[i]!;
              const ca = Math.cos(ang);
              const sa = Math.sin(ang);
              ctx.moveTo(ca * r0, sa * r0);
              ctx.lineTo(ca * r1, sa * r1);
            }
            ctx.strokeStyle = withAlpha(accentColor, sparkAlpha * 0.94);
            ctx.lineWidth = Math.max(1.0, 1.6 * (1 - t * 0.55));
            ctx.stroke();
          }
        }

        // 2. Tight contact follow-through arc (0.62 rad sweep, t in [0, 0.58];
        //    metal renders a crisp 2-segment angular chevron polyline with 0 curves & 0 arc bloat;
        //    reducedStimulus renders only an attenuated static contact mark <= 0.40)
        if (t <= 0.58) {
          const arcFade = 1 - easeOutQuad(clamp(t / 0.58, 0, 1));
          const arcAlpha = rs
            ? Math.min(0.36, alpha * arcFade * 0.36)
            : alpha * arcFade * 0.78;
          if (arcAlpha > 0.01) {
            const arcEase = rs ? 0.45 : e;
            const arcR = (16 + 14 * arcEase) * s;
            const halfSweep = 0.31;
            const drawContactNotch =
              !calm &&
              t < 0.55 &&
              (effect.skillTier === undefined || effect.skillTier === 'light');
            if (effect.element === 'metal') {
              const wingR = arcR * 0.92;
              const tipR = arcR * 1.12;
              const aLeft = dirAngle - halfSweep;
              const aRight = dirAngle + halfSweep;
              const lx = Math.cos(aLeft) * wingR;
              const ly = Math.sin(aLeft) * wingR;
              const tx = Math.cos(dirAngle) * tipR;
              const ty = Math.sin(dirAngle) * tipR;
              const rx = Math.cos(aRight) * wingR;
              const ry = Math.sin(aRight) * wingR;
              ctx.lineCap = 'butt';
              ctx.lineJoin = 'miter';
              if (!rs) {
                ctx.beginPath();
                ctx.moveTo(lx, ly);
                ctx.lineTo(tx, ty);
                ctx.lineTo(rx, ry);
                if (drawContactNotch) {
                  tracePlainHitContactNotch(ctx, dirAngle, e, s, backRow);
                }
                ctx.strokeStyle = withAlpha(PALETTE.inkDeep, arcAlpha * 0.82);
                ctx.lineWidth = Math.max(2.0, 3.6 * (1 - t * 0.45));
                ctx.stroke();
              }
              ctx.beginPath();
              ctx.moveTo(lx, ly);
              ctx.lineTo(tx, ty);
              ctx.lineTo(rx, ry);
              if (drawContactNotch) {
                tracePlainHitContactNotch(ctx, dirAngle, e, s, backRow);
              }
              ctx.strokeStyle = withAlpha(accentColor, arcAlpha);
              ctx.lineWidth = Math.max(1.1, (rs ? 1.8 : 2.0) * (1 - t * 0.45));
              ctx.stroke();
            } else {
              ctx.lineCap = 'round';
              if (!rs && isElemental) {
                ctx.beginPath();
                ctx.arc(0, 0, arcR, dirAngle - halfSweep, dirAngle + halfSweep);
                if (drawContactNotch) {
                  tracePlainHitContactNotch(ctx, dirAngle, e, s, backRow);
                }
                ctx.strokeStyle = withAlpha(PALETTE.inkDeep, arcAlpha * 0.82);
                ctx.lineWidth = Math.max(2.0, 3.7 * (1 - t * 0.45));
                ctx.stroke();
              }
              ctx.beginPath();
              ctx.arc(0, 0, arcR, dirAngle - halfSweep, dirAngle + halfSweep);
              if (drawContactNotch) {
                tracePlainHitContactNotch(ctx, dirAngle, e, s, backRow);
              }
              ctx.strokeStyle = withAlpha(accentColor, arcAlpha);
              ctx.lineWidth = Math.max(1.1, (rs ? 1.8 : 2.1) * (1 - t * 0.45));
              ctx.stroke();
            }
          }
        }
      }
    }
    } finally {
      if (dashed) {
        setLineDashSafe(ctx, DASH_EMPTY);
      }
      ctx.restore();
    }
  }

  private drawResistedDeflectMark(ctx: CanvasRenderingContext2D, effect: StageEffect): void {
    if (
      !Number.isFinite(effect.x) ||
      !Number.isFinite(effect.y) ||
      !Number.isFinite(effect.ageMs) ||
      effect.ageMs < 0 ||
      !Number.isFinite(effect.durationMs) ||
      effect.durationMs <= 0 ||
      !Number.isFinite(effect.scale) ||
      effect.scale <= 0 ||
      effect.hasShieldOverlay === true ||
      effect.isHeavy === true ||
      effect.isCrit === true ||
      (effect.multiHitIndex !== undefined && effect.multiHitIndex > 0)
    ) {
      return;
    }

    const t = clamp(effect.ageMs / effect.durationMs, 0, 1);
    const fade = t < 0.2 ? 1 : 1 - easeOutQuad((t - 0.2) / 0.8);
    const rm = this.reducedMotion;
    const rs = !rm && this.isReducedStimulus();
    const calm = rm || rs;
    const strokeAlpha = calm
      ? Math.min(0.34, fade * (rm ? 0.32 : 0.34))
      : Math.min(0.48, fade * 0.48);
    if (!Number.isFinite(strokeAlpha) || strokeAlpha <= 0.01) return;

    const backRow = effect.isBackRow ?? isBackRowX(effect.x);
    const maxR = backRow ? 24 : 32;
    const baseR = Math.min(maxR, (backRow ? 21 : 28) * effect.scale);
    if (!Number.isFinite(baseR) || baseR <= 1) return;

    const dirAngle = Number.isFinite(effect.angle) ? effect.angle : 0;
    const recoilE = calm ? 0.35 : easeOutCubic(t);
    const apexX = -(baseR * (0.22 + 0.14 * recoilE));
    const wingX = apexX - baseR * 0.2;
    const wingY = baseR * 0.56;
    const tickStartX = apexX - baseR * 0.14;
    const tickStartY = -baseR * 0.08;
    const tickEndX = apexX - baseR * 0.44;
    const tickEndY = -baseR * 0.26;

    ctx.save();
    try {
      ctx.translate(effect.x, effect.y);
      ctx.rotate(dirAngle);
      ctx.lineCap = 'butt';
      ctx.lineJoin = 'miter';
      ctx.strokeStyle = withAlpha(calm ? PALETTE.textSecondary : PALETTE.elMetal, strokeAlpha);
      ctx.lineWidth = calm
        ? backRow
          ? 1.5
          : 1.8
        : Math.max(1.2, (backRow ? 1.7 : 2.1) * (1 - t * 0.25));
      ctx.beginPath();
      ctx.moveTo(wingX, -wingY);
      ctx.lineTo(apexX, 0);
      ctx.lineTo(wingX, wingY);
      ctx.moveTo(tickStartX, tickStartY);
      ctx.lineTo(tickEndX, tickEndY);
      ctx.stroke();
    } finally {
      ctx.restore();
    }
  }

  private drawCalmElementalHitTick(
    ctx: CanvasRenderingContext2D,
    element: ElementId,
    scale: number,
    backRow: boolean,
    t: number,
    alpha: number,
  ): void {
    if (!isValidElementId(element)) return;
    const tickFade = t <= 0.6 ? 1 : 1 - clamp((t - 0.6) / 0.16, 0, 1);
    const tickAlpha = Math.sqrt(clamp(alpha, 0, 1)) * tickFade * 0.41;
    if (!Number.isFinite(tickAlpha) || tickAlpha <= 0.01) return;

    const r = Math.min(backRow ? 24 : 32, 29 * scale);
    if (!Number.isFinite(r) || r <= 1) return;

    ctx.save();
    try {
      ctx.strokeStyle = withAlpha(ELEMENT_COLORS[element], tickAlpha);
      ctx.lineWidth = 2.15;
      ctx.beginPath();

      switch (element) {
        case 'metal': {
          // Crisp angled straight miter X-notch with bevel tips (0 curves, 0 arcs)
          ctx.lineCap = 'butt';
          ctx.lineJoin = 'miter';
          const inner = r * 0.26;
          const outer = r * 0.96;
          const ix = inner * 0.78;
          const iy = inner * 0.62;
          const ox = outer * 0.78;
          const oy = outer * 0.62;
          const bevel = r * 0.2;
          ctx.moveTo(-ox, -oy);
          ctx.lineTo(-ix, -iy);
          ctx.moveTo(ix, iy);
          ctx.lineTo(ox, oy);
          ctx.moveTo(-ox, oy);
          ctx.lineTo(-ix, iy);
          ctx.moveTo(ix, -iy);
          ctx.lineTo(ox, -oy);
          ctx.moveTo(ox - bevel, -oy);
          ctx.lineTo(ox, -oy);
          ctx.lineTo(ox, -oy + bevel);
          ctx.moveTo(-ox + bevel, oy);
          ctx.lineTo(-ox, oy);
          ctx.lineTo(-ox, oy - bevel);
          break;
        }
        case 'wood': {
          // Twin opposing leaf-cut straight diagonal notches
          ctx.lineCap = 'round';
          ctx.lineJoin = 'miter';
          ctx.moveTo(r * 0.18, -r * 0.76);
          ctx.lineTo(r * 0.8, -r * 0.26);
          ctx.lineTo(r * 0.24, -r * 0.14);
          ctx.moveTo(-r * 0.18, r * 0.76);
          ctx.lineTo(-r * 0.8, r * 0.26);
          ctx.lineTo(-r * 0.24, r * 0.14);
          ctx.moveTo(-r * 0.56, r * 0.34);
          ctx.lineTo(-r * 0.14, r * 0.08);
          ctx.moveTo(r * 0.14, -r * 0.08);
          ctx.lineTo(r * 0.56, -r * 0.34);
          break;
        }
        case 'water': {
          // Centered crisp static concentric half-arc ripple ticks (with ctx.arc fallback)
          ctx.lineCap = 'round';
          const rOuter = r * 0.92;
          const rInner = r * 0.56;
          const waterArc = readCtxMethodSafe(ctx, 'arc');
          if (waterArc !== null) {
            const aOut = Math.PI * 0.36;
            const aIn = Math.PI * 0.28;
            ctx.moveTo(Math.cos(-aOut) * rOuter, Math.sin(-aOut) * rOuter);
            waterArc.call(ctx, 0, 0, rOuter, -aOut, aOut);
            ctx.moveTo(Math.cos(Math.PI - aOut) * rOuter, Math.sin(Math.PI - aOut) * rOuter);
            waterArc.call(ctx, 0, 0, rOuter, Math.PI - aOut, Math.PI + aOut);
            ctx.moveTo(Math.cos(-aIn) * rInner, Math.sin(-aIn) * rInner);
            waterArc.call(ctx, 0, 0, rInner, -aIn, aIn);
            ctx.moveTo(Math.cos(Math.PI - aIn) * rInner, Math.sin(Math.PI - aIn) * rInner);
            waterArc.call(ctx, 0, 0, rInner, Math.PI - aIn, Math.PI + aIn);
          } else {
            ctx.moveTo(rOuter * 0.45, -rOuter * 0.82);
            ctx.lineTo(rOuter, 0);
            ctx.lineTo(rOuter * 0.45, rOuter * 0.82);
            ctx.moveTo(-rOuter * 0.45, -rOuter * 0.82);
            ctx.lineTo(-rOuter, 0);
            ctx.lineTo(-rOuter * 0.45, rOuter * 0.82);
            ctx.moveTo(rInner * 0.5, -rInner * 0.72);
            ctx.lineTo(rInner, 0);
            ctx.lineTo(rInner * 0.5, rInner * 0.72);
            ctx.moveTo(-rInner * 0.5, -rInner * 0.72);
            ctx.lineTo(-rInner, 0);
            ctx.lineTo(-rInner * 0.5, rInner * 0.72);
          }
          break;
        }
        case 'fire': {
          // Sharp upward twin flame-spark V-notches
          ctx.lineCap = 'round';
          ctx.lineJoin = 'miter';
          ctx.moveTo(-r * 0.48, r * 0.12);
          ctx.lineTo(0, -r * 0.92);
          ctx.lineTo(r * 0.48, r * 0.12);
          ctx.moveTo(-r * 0.74, r * 0.36);
          ctx.lineTo(-r * 0.36, -r * 0.34);
          ctx.lineTo(-r * 0.08, r * 0.16);
          ctx.moveTo(r * 0.08, r * 0.16);
          ctx.lineTo(r * 0.36, -r * 0.34);
          ctx.lineTo(r * 0.74, r * 0.36);
          break;
        }
        case 'earth': {
          // Squared 90-degree corner bracket fracture ticks
          ctx.lineCap = 'butt';
          ctx.lineJoin = 'miter';
          const box = r * 0.68;
          const arm = r * 0.34;
          ctx.moveTo(-box, -box + arm);
          ctx.lineTo(-box, -box);
          ctx.lineTo(-box + arm, -box);
          ctx.moveTo(box - arm, -box);
          ctx.lineTo(box, -box);
          ctx.lineTo(box, -box + arm);
          ctx.moveTo(box, box - arm);
          ctx.lineTo(box, box);
          ctx.lineTo(box - arm, box);
          ctx.moveTo(-box + arm, box);
          ctx.lineTo(-box, box);
          ctx.lineTo(-box, box - arm);
          ctx.moveTo(-box * 1.12, 0);
          ctx.lineTo(-box * 0.78, 0);
          ctx.moveTo(box * 0.78, 0);
          ctx.lineTo(box * 1.12, 0);
          break;
        }
        default:
          assertNever(element);
          break;
      }

      ctx.stroke();
    } finally {
      ctx.restore();
    }
  }

  private drawCritImpactOverlay(
    ctx: CanvasRenderingContext2D,
    effect: StageEffect,
    t: number,
    e: number,
    alpha: number,
    opts: ElementalDrawOptions,
  ): void {
    const s = effect.scale;
    const rm = opts.reducedMotion;
    const rs = opts.reducedStimulus;
    const backRow = effect.isBackRow ?? isBackRowX(effect.x);
    const suppressFlare = effect.suppressCoreFlare === true;
    const suppressIvory = suppressFlare || rs;

    const maxOuterR = backRow ? 44 : 68;
    const maxInnerR = backRow ? 34 : 52;
    const maxLongR = backRow ? 36 : 56;

    // 1. Expanding dual impact shockwave rings (frozen static halo in calm modes)
    const outerRingR = Math.min(maxOuterR, (34 + 66 * e) * s);
    const innerEase = rm || rs ? e : easeOutQuad(t);
    const innerRingR = Math.min(maxInnerR, (22 + 44 * innerEase) * s);
    ctx.beginPath();
    ctx.arc(0, 0, outerRingR, 0, Math.PI * 2);
    ctx.strokeStyle = withAlpha(
      PALETTE.amberBright,
      rm ? Math.min(0.45, alpha * 0.45) : alpha * (rs ? 0.58 : 0.92),
    );
    ctx.lineWidth = Math.max(1.2, (rm ? 2.0 : 3.4) * (1 - t * 0.55));
    ctx.stroke();

    const innerRingColor =
      (rm || suppressIvory) && effect.secondaryColor === WARM_IVORY_GLOW
        ? PALETTE.amberPrimary
        : effect.secondaryColor;
    ctx.beginPath();
    ctx.arc(0, 0, innerRingR, 0, Math.PI * 2);
    ctx.strokeStyle = withAlpha(
      innerRingColor,
      rm ? Math.min(0.38, alpha * 0.38) : alpha * (rs ? 0.52 : 0.78),
    );
    ctx.lineWidth = Math.max(1, (rm ? 1.4 : 2.0) * (1 - t * 0.5));
    ctx.stroke();

    // 2. 8-point radiant starburst cross-flare (calm stroke-only accent in reducedMotion or full-mode governor-suppressed flare)
    const longR = Math.min(maxLongR, (42 + 24 * e) * s);
    const diagR = longR * 0.62;
    const innerR = longR * 0.17;
    ctx.beginPath();
    for (let i = 0; i < 16; i++) {
      const ang = (i / 16) * Math.PI * 2;
      const r = i % 4 === 0 ? longR : i % 2 === 0 ? diagR : innerR;
      const px = Math.cos(ang) * r;
      const py = Math.sin(ang) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    if (!rm && (rs || !suppressFlare)) {
      ctx.fillStyle = withAlpha(PALETTE.amberBright, alpha * (rs ? 0.24 : 0.52));
      ctx.fill();
    }
    const starIvoryAlpha = suppressIvory ? 0 : resolveIvoryAlpha(alpha * 0.92, opts);
    if (starIvoryAlpha > 0.005) {
      ctx.strokeStyle = withAlpha(WARM_IVORY_GLOW, starIvoryAlpha);
    } else {
      ctx.strokeStyle = withAlpha(
        PALETTE.amberBright,
        alpha * (rm ? 0.36 : suppressIvory ? 0.42 : 0.55),
      );
    }
    ctx.lineWidth = rm ? 1.2 : 1.6;
    ctx.stroke();

    // Crisp hot warm-ivory 4-point core flare (damped non-ivory amber core in reducedStimulus for comfortFills &
    // steady/live parity; suppressed in reducedMotion or when <3Hz governor suppresses impact_flash in full mode)
    if (!rm && (rs || !suppressFlare)) {
      const coreR = longR * 0.45;
      const coreIn = coreR * 0.2;
      if (rs) {
        if (Number.isFinite(alpha) && alpha * 0.84 > 0.005) {
          ctx.beginPath();
          traceFourPointStar(ctx, 0, 0, coreR, coreIn);
          ctx.fillStyle = withAlpha(PALETTE.amberPrimary, alpha * 0.24);
          ctx.fill();
        }
      } else {
        const coreIvoryAlpha = resolveIvoryAlpha(alpha * 0.84, opts);
        if (coreIvoryAlpha > 0.005) {
          ctx.beginPath();
          traceFourPointStar(ctx, 0, 0, coreR, coreIn);
          ctx.fillStyle = withAlpha(WARM_IVORY_GLOW, coreIvoryAlpha);
          ctx.fill();
        }
      }
    }
  }

  private drawCritBreakthroughSlash(
    ctx: CanvasRenderingContext2D,
    effect: StageEffect,
    t: number,
    e: number,
    alpha: number,
    opts: ElementalDrawOptions,
  ): void {
    // Moment F: Asymmetric piercing breakthrough long slash + counter-diagonal fracture + 3 outward back-side sparks.
    // Strictly gated to full unsuppressed mode (!rm && !rs && !suppressFlare), pure stroke() (0 ctx.fill() so
    // comfortFills === fullFills holds 100%), zero temporary allocations, zero blur glow, hard front/back HUD caps.
    const rm = opts.reducedMotion;
    const rs = opts.reducedStimulus;
    const suppressFlare = effect.suppressCoreFlare === true;
    if (rm || rs || suppressFlare) {
      return;
    }

    const s = effect.scale;
    if (
      !Number.isFinite(s) ||
      s <= 0 ||
      !Number.isFinite(t) ||
      t < 0 ||
      t >= 0.58 ||
      !Number.isFinite(e) ||
      !Number.isFinite(alpha) ||
      alpha <= 0.01
    ) {
      return;
    }

    // Crisp kinetic impact snap window (holds peak across hitstop/recoil t <= 0.24, smoothly dissipates by t = 0.58)
    const fadeU = t <= 0.24 ? 0 : clamp((t - 0.24) / 0.34, 0, 1);
    const slashAlpha = clamp(alpha, 0, 1) * (1 - fadeU * fadeU);
    if (!Number.isFinite(slashAlpha) || slashAlpha <= 0.01) {
      return;
    }

    const safeE = clamp(e, 0, 1);
    const backRow = effect.isBackRow ?? isBackRowX(effect.x);
    const maxOuterR = backRow ? 44 : 68;
    const outerRingR = Math.min(maxOuterR, (34 + 66 * safeE) * s);
    const safeAngle = Number.isFinite(effect.angle) ? effect.angle : 0;
    const dirSign = Math.cos(safeAngle) >= 0 ? 1 : -1;
    const accentColor = effect.secondaryColor || PALETTE.amberPrimary;
    const widthDecay = 1 - t * 0.45;

    // 1. Asymmetric piercing breakthrough long slash (collinear through origin, shallow diagonal tilt)
    const entryReach = backRow ? Math.min(50, 40 * s) : Math.min(78, 62 * s);
    const exitReach = backRow
      ? Math.min(76, (56 + 20 * safeE) * s)
      : Math.min(122, (88 + 34 * safeE) * s);
    const mainMaxY = backRow ? 34 : 58;
    const mainX0 = -dirSign * entryReach;
    const mainY0 = -Math.min(mainMaxY, entryReach * 0.38);
    const mainX1 = dirSign * exitReach;
    const mainY1 = Math.min(mainMaxY, exitReach * 0.38);

    // 2. Counter-diagonal secondary fracture short slash
    const crossReach = backRow ? Math.min(48, 40 * s) : Math.min(76, 62 * s);
    const crossMaxY = backRow ? 36 : 60;
    const crossX0 = -dirSign * crossReach;
    const crossY0 = Math.min(crossMaxY, crossReach * 0.72);
    const crossX1 = dirSign * crossReach;
    const crossY1 = -crossY0;

    // 3. Three piercing back-side outward-flung spark trails (1.45x..1.85x outerRingR, zero temporary allocations)
    const sparkMaxY = backRow ? 38 : 62;
    const sp0Cos = Math.cos(-0.44);
    const sp0Sin = Math.sin(-0.44);
    const sp0R0 = outerRingR * (1.02 + 0.08 * safeE);
    const sp0R1 = outerRingR * (1.46 + 0.16 * safeE);
    const sp0X0 = dirSign * sp0Cos * sp0R0;
    const sp0Y0 = clamp(sp0Sin * sp0R0, -sparkMaxY, sparkMaxY);
    const sp0X1 = dirSign * sp0Cos * sp0R1;
    const sp0Y1 = clamp(sp0Sin * sp0R1, -sparkMaxY, sparkMaxY);

    const sp1Cos = Math.cos(-0.1);
    const sp1Sin = Math.sin(-0.1);
    const sp1R0 = outerRingR * (1.06 + 0.1 * safeE);
    const sp1R1 = outerRingR * (1.58 + 0.27 * safeE);
    const sp1X0 = dirSign * sp1Cos * sp1R0;
    const sp1Y0 = clamp(sp1Sin * sp1R0, -sparkMaxY, sparkMaxY);
    const sp1X1 = dirSign * sp1Cos * sp1R1;
    const sp1Y1 = clamp(sp1Sin * sp1R1, -sparkMaxY, sparkMaxY);

    const sp2Cos = Math.cos(0.5);
    const sp2Sin = Math.sin(0.5);
    const sp2R0 = outerRingR * (1.0 + 0.08 * safeE);
    const sp2R1 = outerRingR * (1.45 + 0.2 * safeE);
    const sp2X0 = dirSign * sp2Cos * sp2R0;
    const sp2Y0 = clamp(sp2Sin * sp2R0, -sparkMaxY, sparkMaxY);
    const sp2X1 = dirSign * sp2Cos * sp2R1;
    const sp2Y1 = clamp(sp2Sin * sp2R1, -sparkMaxY, sparkMaxY);

    ctx.save();
    try {
      ctx.lineCap = 'round';
      ctx.lineJoin = 'miter';

      // A. Counter-diagonal cross fracture short slash (inkDeep backing -> secondaryColor sharp edge)
      ctx.beginPath();
      ctx.moveTo(crossX0, crossY0);
      ctx.lineTo(crossX1, crossY1);
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, slashAlpha * 0.84);
      ctx.lineWidth = Math.max(2.4, (backRow ? 3.8 : 5.2) * widthDecay);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(crossX0, crossY0);
      ctx.lineTo(crossX1, crossY1);
      ctx.strokeStyle = withAlpha(accentColor, slashAlpha * 0.92);
      ctx.lineWidth = Math.max(1.2, (backRow ? 1.9 : 2.6) * widthDecay);
      ctx.stroke();

      // B. Three back-side outward-flung spark trails (inkDeep backing -> amberBright flank pair + accent jet)
      ctx.beginPath();
      ctx.moveTo(sp0X0, sp0Y0);
      ctx.lineTo(sp0X1, sp0Y1);
      ctx.moveTo(sp1X0, sp1Y0);
      ctx.lineTo(sp1X1, sp1Y1);
      ctx.moveTo(sp2X0, sp2Y0);
      ctx.lineTo(sp2X1, sp2Y1);
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, slashAlpha * 0.86);
      ctx.lineWidth = Math.max(2.0, (backRow ? 3.2 : 4.2) * widthDecay);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(sp0X0, sp0Y0);
      ctx.lineTo(sp0X1, sp0Y1);
      ctx.moveTo(sp2X0, sp2Y0);
      ctx.lineTo(sp2X1, sp2Y1);
      ctx.strokeStyle = withAlpha(PALETTE.amberBright, slashAlpha * 0.95);
      ctx.lineWidth = Math.max(1.1, (backRow ? 1.6 : 2.2) * widthDecay);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(sp1X0, sp1Y0);
      ctx.lineTo(sp1X1, sp1Y1);
      ctx.strokeStyle = withAlpha(accentColor, slashAlpha * 0.95);
      ctx.lineWidth = Math.max(1.2, (backRow ? 1.8 : 2.4) * widthDecay);
      ctx.stroke();

      // C. Primary asymmetric piercing breakthrough long slash (inkDeep -> amberBright -> warm ivory hot core)
      ctx.beginPath();
      ctx.moveTo(mainX0, mainY0);
      ctx.lineTo(mainX1, mainY1);
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, slashAlpha * 0.9);
      ctx.lineWidth = Math.max(3.6, (backRow ? 5.6 : 7.8) * widthDecay);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(mainX0, mainY0);
      ctx.lineTo(mainX1, mainY1);
      ctx.strokeStyle = withAlpha(PALETTE.amberBright, slashAlpha * 0.96);
      ctx.lineWidth = Math.max(2.0, (backRow ? 3.2 : 4.4) * widthDecay);
      ctx.stroke();

      const slashIvoryAlpha = resolveIvoryAlpha(slashAlpha * 0.94, opts);
      if (slashIvoryAlpha > 0.005) {
        ctx.beginPath();
        ctx.moveTo(mainX0 * 0.88, mainY0 * 0.88);
        ctx.lineTo(mainX1 * 0.92, mainY1 * 0.92);
        ctx.strokeStyle = withAlpha(WARM_IVORY_GLOW, slashIvoryAlpha);
        ctx.lineWidth = Math.max(1.0, (backRow ? 1.3 : 1.8) * widthDecay);
        ctx.stroke();
      }
    } finally {
      ctx.restore();
    }
  }

  private drawImpactFlash(ctx: CanvasRenderingContext2D, effect: StageEffect): void {
    // Photosensitivity redline: suppress target flash strobe completely in reducedMotion
    if (
      this.reducedMotion ||
      !Number.isFinite(effect.x) ||
      !Number.isFinite(effect.y) ||
      !Number.isFinite(effect.ageMs) ||
      !Number.isFinite(effect.durationMs) ||
      effect.durationMs <= 0 ||
      !Number.isFinite(effect.scale) ||
      effect.scale <= 0
    ) {
      return;
    }
    const holdMs = Math.min(VFX_TIMING_MS.hitFlash, effect.durationMs * 0.4);
    const t =
      effect.ageMs <= holdMs
        ? 0
        : clamp((effect.ageMs - holdMs) / Math.max(1, effect.durationMs - holdMs), 0, 1);
    const isCalmStimulus = this.isReducedStimulus();
    const e = isCalmStimulus ? 0.45 : easeOutCubic(t);
    const stimulusScale = isCalmStimulus ? OS_REDUCED_STIMULUS_FLASH_FACTOR : 1;
    const alpha = (1 - easeOutQuad(t)) * stimulusScale;
    if (alpha <= 0.01) return;

    const backRow = effect.isBackRow ?? isBackRowX(effect.x);
    const maxCoreR = backRow ? 36 : 56;
    const coreR = Math.min(maxCoreR, (30 + 20 * e) * effect.scale);
    const safeCoreR = Math.max(1, coreR);
    ctx.save();
    try {
      ctx.translate(effect.x, effect.y);

      const suppressFlare = effect.suppressCoreFlare === true || isCalmStimulus;
      const coreColor = suppressFlare
        ? effect.secondaryColor !== WARM_IVORY_GLOW
          ? effect.secondaryColor
          : PALETTE.amberPrimary
        : WARM_IVORY_GLOW;

      // Tight target-localized warm ivory-gold & elemental radial core burst (NEVER full-screen; cached per-ctx)
      if (!suppressFlare) {
        const grad = getCachedImpactFlashGradient(ctx, effect.secondaryColor, effect.color);
        if (grad !== null) {
          const prevAlpha = readBaseAlpha(ctx);
          ctx.save();
          try {
            ctx.scale(safeCoreR, safeCoreR);
            writeBaseAlphaSafe(ctx, prevAlpha * alpha);
            ctx.beginPath();
            ctx.arc(0, 0, 1, 0, Math.PI * 2);
            ctx.fillStyle = grad;
            ctx.fill();
          } finally {
            writeBaseAlphaSafe(ctx, prevAlpha);
            ctx.restore();
          }
        } else {
          ctx.beginPath();
          ctx.arc(0, 0, coreR * 0.65, 0, Math.PI * 2);
          ctx.fillStyle = withAlpha(coreColor, alpha * 0.45);
          ctx.fill();
        }
      } else if (isCalmStimulus) {
        // Soft damped non-ivory core circle under reducedStimulus: 0 #FFF6DF, 0 radial glare,
        // 1 gentle fill preserving comfortFills === fullFills and steady-state/live-toggle parity.
        ctx.beginPath();
        ctx.arc(0, 0, coreR * 0.52, 0, Math.PI * 2);
        ctx.fillStyle = withAlpha(coreColor, alpha * 0.24);
        ctx.fill();
      }

      // Crisp bright inner core ring
      ctx.beginPath();
      ctx.arc(0, 0, Math.max(2, coreR * 0.42), 0, Math.PI * 2);
      ctx.strokeStyle = withAlpha(coreColor, alpha * (suppressFlare ? 0.52 : 0.88));
      ctx.lineWidth = Math.max(1.1, (effect.isHeavy ? 2.6 : 1.8) * (1 - t * 0.5));
      ctx.stroke();

      // Tight lens glint cross right on struck silhouette center
      const streak = coreR * (effect.isHeavy ? 0.92 : 0.66);
      ctx.beginPath();
      ctx.moveTo(-streak, 0);
      ctx.lineTo(streak, 0);
      ctx.moveTo(0, -streak * 0.62);
      ctx.lineTo(0, streak * 0.62);
      ctx.strokeStyle = withAlpha(coreColor, alpha * (suppressFlare ? 0.48 : 0.82));
      ctx.lineWidth = Math.max(1, (effect.isHeavy ? 2.2 : 1.5) * (1 - t * 0.45));
      ctx.lineCap = 'round';
      ctx.stroke();
    } finally {
      ctx.restore();
    }
  }

  private drawDefeatRing(ctx: CanvasRenderingContext2D, effect: StageEffect): void {
    // Pure stroke-only soul-seal collapse ring + double octagonal crack ring + 8-ray soul-cleave
    // (ZERO ctx.fill() calls so reducedMotion particle-fill redlines & exact 10-ash-fill invariants remain spotless).
    if (
      !Number.isFinite(effect.x) ||
      !Number.isFinite(effect.y) ||
      !Number.isFinite(effect.ageMs) ||
      !Number.isFinite(effect.durationMs) ||
      effect.durationMs <= 0 ||
      !Number.isFinite(effect.scale) ||
      effect.scale <= 0
    ) {
      return;
    }
    const t = clamp(effect.ageMs / effect.durationMs, 0, 1);
    const rm = this.reducedMotion;
    const rs = !rm && this.isReducedStimulus();
    const calm = rm || rs;
    const e = calm ? 0.55 : easeOutCubic(t);
    const rawAlpha =
      t < 0.24 ? 0.92 + 0.08 * (t / 0.24) : 1 - easeInOutQuad((t - 0.24) / 0.76);
    const alpha = rawAlpha * (rm ? 0.55 : rs ? 0.65 : 1);
    if (alpha <= 0.01) return;

    const s = effect.scale;
    const isBoss = effect.isBoss === true;
    const backRow = effect.isBackRow ?? isBackRowX(effect.x);
    const groundY = backRow ? 24 : 30;
    const outerRx = Math.min(backRow ? 62 : 96, (36 + 38 * e) * s);
    const outerRy = outerRx * 0.36;
    const innerRx = Math.max(8, (30 - 16 * e) * s);
    const innerRy = innerRx * 0.36;

    ctx.save();
    let dashed = false;
    try {
    ctx.translate(effect.x, effect.y);

    // 1. Expanding outer jade-bright (or element-tinted) dissipation ring with ink contrast backing
    ctx.beginPath();
    traceEllipseSafe(ctx, 0, groundY, outerRx, outerRy);
    ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * (rm ? 0.45 : 0.82));
    ctx.lineWidth = Math.max(2.0, 4.4 * (1 - t * 0.45));
    ctx.stroke();
    ctx.strokeStyle = withAlpha(effect.color, alpha * 0.95);
    ctx.lineWidth = Math.max(1.3, 2.8 * (1 - t * 0.45));
    ctx.stroke();

    // 2. Contracting fractured inner soul-seal ring (dashed)
    ctx.beginPath();
    traceEllipseSafe(ctx, 0, groundY, innerRx, innerRy);
    ctx.strokeStyle = withAlpha(effect.secondaryColor, alpha * 0.88);
    ctx.lineWidth = Math.max(1.1, 2.0 * (1 - t * 0.45));
    dashed = true;
    setLineDashSafe(ctx, DASH_DEFEAT_SEAL);
    ctx.stroke();
    setLineDashSafe(ctx, DASH_EMPTY);
    dashed = false;

    // 3. Bold double octagonal crack ring (frozen rotation in reducedMotion & reducedStimulus)
    const octRx = (26 + 16 * e) * s;
    const octRy = octRx * 0.36;
    const octRot = calm ? -effect.angle : -effect.angle - t * 1.15;
    ctx.beginPath();
    for (let v = 0; v < 8; v++) {
      const a = octRot + (v / 8) * Math.PI * 2;
      const px = Math.cos(a) * octRx;
      const py = groundY + Math.sin(a) * octRy;
      if (v === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * (rm ? 0.4 : 0.85));
    ctx.lineWidth = Math.max(1.6, 3.6 * (1 - t * 0.4));
    ctx.stroke();
    ctx.strokeStyle = withAlpha(PALETTE.jadeBright, alpha * 0.92);
    ctx.lineWidth = Math.max(1.1, 2.1 * (1 - t * 0.4));
    ctx.stroke();

    // Inner counter-octagonal fracture rim
    const octInRx = octRx * 0.72;
    const octInRy = octRy * 0.72;
    const octInRot = calm ? effect.angle + Math.PI / 8 : effect.angle + Math.PI / 8 + t * 0.85;
    ctx.beginPath();
    for (let v = 0; v < 8; v++) {
      const a = octInRot + (v / 8) * Math.PI * 2;
      const px = Math.cos(a) * octInRx;
      const py = groundY + Math.sin(a) * octInRy;
      if (v === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.strokeStyle = withAlpha(effect.secondaryColor, alpha * 0.82);
    ctx.lineWidth = Math.max(0.9, 1.5 * (1 - t * 0.4));
    ctx.stroke();

    // 4. Eight bold fractured cardinal soul-cleave shatter streaks (frozen rotation in calm modes)
    const cleaveSpin = calm ? 0 : t * 0.45;
    for (let i = 0; i < 8; i++) {
      const ang = effect.angle + (i / 8) * Math.PI * 2 + cleaveSpin;
      const r0 = innerRx * 0.65;
      const r1 = Math.min(backRow ? 64 : 108, outerRx + (i % 2 === 0 ? 15 : 8) * e * s);
      const x0 = Math.cos(ang) * r0;
      const y0 = groundY + Math.sin(ang) * r0 * 0.36;
      const x1 = Math.cos(ang) * r1;
      const y1 = groundY + Math.sin(ang) * r1 * 0.36;

      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * (rm ? 0.4 : 0.78));
      ctx.lineWidth = i % 2 === 0 ? 3.2 : 2.2;
      ctx.stroke();

      ctx.strokeStyle = withAlpha(
        i % 2 === 0 ? effect.color : effect.secondaryColor,
        alpha * 0.92,
      );
      ctx.lineWidth = i % 2 === 0 ? 1.8 : 1.25;
      ctx.stroke();
    }

    // 5. Extra grand boss concentric seal ring & dashed rim when defeating a boss encounter
    if (isBoss) {
      const bossRx = Math.min(backRow ? 64 : 108, (54 + 48 * e) * s);
      const bossRy = bossRx * 0.36;
      ctx.beginPath();
      traceEllipseSafe(ctx, 0, groundY, bossRx, bossRy);
      ctx.strokeStyle = withAlpha(PALETTE.amberBright, alpha * 0.92);
      ctx.lineWidth = Math.max(1.2, 3.0 * (1 - t * 0.45));
      ctx.stroke();

      ctx.beginPath();
      traceEllipseSafe(ctx, 0, groundY, bossRx * 0.86, bossRy * 0.86);
      ctx.strokeStyle = withAlpha(PALETTE.dangerCoral, alpha * 0.78);
      ctx.lineWidth = Math.max(1, 1.6 * (1 - t * 0.4));
      dashed = true;
      setLineDashSafe(ctx, DASH_BIND_SEAL);
      ctx.stroke();
      setLineDashSafe(ctx, DASH_EMPTY);
      dashed = false;
    }

    // 5b. Crisp elemental finishing-blow converging seal-cleave frame (t in [0, 0.65], stroke-only, omitted in reducedMotion)
    if (!rm && t <= 0.65) {
      this.drawDefeatElementalAccent(ctx, effect, t, rs, s, backRow);
    }

    // 5c. Full-mode mid-body soul-shatter fissure cross & contracting 4-bracket collapse frame
    //     (pure stroke-only, depth 2, zero curves, strictly omitted in calm modes to preserve rm/rs invariants)
    if (!calm && t <= 0.78) {
      const ft = clamp(t / 0.78, 0, 1);
      const fissureEnv =
        ft < 0.16 ? 0.78 + 0.22 * (ft / 0.16) : 1 - easeInOutQuad((ft - 0.16) / 0.84);
      const fissureAlpha = alpha * fissureEnv;
      if (fissureAlpha > 0.01) {
        const centerY = backRow ? -6 : -10;
        const minLocalY = backRow ? -34 : -66;
        const maxLocalY = backRow ? 34 : 52;
        const rFissure = Math.min(
          backRow ? (isBoss ? 38 : 34) : isBoss ? 64 : 54,
          (28 + 22 * e) * s,
        );
        const fx = rFissure * 0.84;
        const fy = rFissure * 0.62;
        const kink = Math.max(3.2, rFissure * 0.13);

        const p0x = -fx;
        const p0y = clamp(centerY - fy, minLocalY, maxLocalY);
        const p1x = -fx * 0.32 + kink * 0.55;
        const p1y = clamp(centerY - fy * 0.34 - kink * 0.72, minLocalY, maxLocalY);
        const p2x = fx * 0.32 - kink * 0.55;
        const p2y = clamp(centerY + fy * 0.34 + kink * 0.72, minLocalY, maxLocalY);
        const p3x = fx;
        const p3y = clamp(centerY + fy, minLocalY, maxLocalY);

        const q0x = fx * 0.92;
        const q0y = clamp(centerY - fy * 0.96, minLocalY, maxLocalY);
        const q1x = fx * 0.28 + kink * 0.62;
        const q1y = clamp(centerY - fy * 0.26 + kink * 0.68, minLocalY, maxLocalY);
        const q2x = -fx * 0.28 - kink * 0.62;
        const q2y = clamp(centerY + fy * 0.26 - kink * 0.68, minLocalY, maxLocalY);
        const q3x = -fx * 0.92;
        const q3y = clamp(centerY + fy * 0.96, minLocalY, maxLocalY);

        ctx.lineCap = 'butt';
        ctx.lineJoin = 'miter';

        // 2-layer ink-backed diagonal jagged 3-segment soul-shatter X-fissure
        ctx.beginPath();
        ctx.moveTo(p0x, p0y);
        ctx.lineTo(p1x, p1y);
        ctx.lineTo(p2x, p2y);
        ctx.lineTo(p3x, p3y);
        ctx.moveTo(q0x, q0y);
        ctx.lineTo(q1x, q1y);
        ctx.lineTo(q2x, q2y);
        ctx.lineTo(q3x, q3y);
        ctx.strokeStyle = withAlpha(PALETTE.inkDeep, fissureAlpha * 0.88);
        ctx.lineWidth = Math.max(2.6, (4.8 - ft * 2.2) * (isBoss ? 1.12 : 1));
        ctx.stroke();
        ctx.strokeStyle = withAlpha(effect.color, fissureAlpha * 0.96);
        ctx.lineWidth = Math.max(1.3, (2.4 - ft * 1.1) * (isBoss ? 1.1 : 1));
        ctx.stroke();

        // Bright amber inner core crack hugging the central jagged X-intersection
        ctx.beginPath();
        ctx.moveTo(-fx * 0.68, clamp(centerY - fy * 0.68, minLocalY, maxLocalY));
        ctx.lineTo(p1x, p1y);
        ctx.lineTo(p2x, p2y);
        ctx.lineTo(fx * 0.68, clamp(centerY + fy * 0.68, minLocalY, maxLocalY));
        ctx.moveTo(fx * 0.64, clamp(centerY - fy * 0.66, minLocalY, maxLocalY));
        ctx.lineTo(q1x, q1y);
        ctx.lineTo(q2x, q2y);
        ctx.lineTo(-fx * 0.64, clamp(centerY + fy * 0.66, minLocalY, maxLocalY));
        ctx.strokeStyle = withAlpha(PALETTE.amberBright, fissureAlpha * 0.92);
        ctx.lineWidth = Math.max(1.0, 1.5 - ft * 0.5);
        ctx.stroke();

        // Contracting 4-bracket inward seal collapse around creature core
        const rOut = Math.min(backRow ? (isBoss ? 38 : 36) : isBoss ? 62 : 56, 46 * s);
        const rIn = Math.min(backRow ? (isBoss ? 24 : 22) : isBoss ? 38 : 34, 24 * s);
        const rBracket = rOut - (rOut - rIn) * e;
        const bx = rBracket * 0.86;
        const by = rBracket * 0.68;
        const armX = Math.max(7, bx * 0.38);
        const armY = Math.max(6, by * 0.42);

        ctx.beginPath();
        for (let i = 0; i < 4; i++) {
          const sx = i === 0 || i === 3 ? -1 : 1;
          const sy = i < 2 ? -1 : 1;
          ctx.moveTo(
            sx * (bx - armX),
            clamp(centerY + sy * (by - armY * 0.18), minLocalY, maxLocalY),
          );
          ctx.lineTo(sx * bx, clamp(centerY + sy * by, minLocalY, maxLocalY));
          ctx.lineTo(
            sx * (bx - armX * 0.18),
            clamp(centerY + sy * (by - armY), minLocalY, maxLocalY),
          );
        }
        ctx.strokeStyle = withAlpha(PALETTE.inkDeep, fissureAlpha * 0.84);
        ctx.lineWidth = Math.max(2.2, (4.0 - ft * 1.6) * (isBoss ? 1.15 : 1));
        ctx.stroke();
        ctx.strokeStyle = withAlpha(PALETTE.amberBright, fissureAlpha * (isBoss ? 0.95 : 0.92));
        ctx.lineWidth = Math.max(1.2, (isBoss ? 2.6 : 2.2) - ft * 0.8);
        ctx.stroke();

        // Boss KO outer dangerCoral seal-collapse echo frame
        if (isBoss) {
          const bx2 = Math.min(backRow ? 36 : 62, bx * 1.12);
          const by2 = Math.min(backRow ? 28 : 48, by * 1.12);
          const armX2 = Math.max(8, bx2 * 0.36);
          const armY2 = Math.max(7, by2 * 0.4);
          ctx.beginPath();
          for (let i = 0; i < 4; i++) {
            const sx = i === 0 || i === 3 ? -1 : 1;
            const sy = i < 2 ? -1 : 1;
            ctx.moveTo(
              sx * (bx2 - armX2),
              clamp(centerY + sy * (by2 - armY2 * 0.18), minLocalY, maxLocalY),
            );
            ctx.lineTo(sx * bx2, clamp(centerY + sy * by2, minLocalY, maxLocalY));
            ctx.lineTo(
              sx * (bx2 - armX2 * 0.18),
              clamp(centerY + sy * (by2 - armY2), minLocalY, maxLocalY),
            );
          }
          ctx.strokeStyle = withAlpha(PALETTE.inkDeep, fissureAlpha * 0.72);
          ctx.lineWidth = Math.max(1.8, 3.0 - ft * 0.8);
          ctx.stroke();
          ctx.strokeStyle = withAlpha(PALETTE.dangerCoral, fissureAlpha * 0.9);
          ctx.lineWidth = Math.max(1.2, 1.8 - ft * 0.5);
          ctx.stroke();
        }
      }
    }

    // 6. Vertical ascending spirit light-columns & 16 rising glowing spirit motes (skipped in reducedMotion)
    if (!rm) {
      ctx.lineCap = 'round';
      const colCount = isBoss ? 7 : 5;
      const colDenom = Math.max(1, colCount - 1);
      const centerColW = Math.max(0.9, (calm ? 2.4 : 2.8) * (1 - t * 0.4));
      const sideColW = Math.max(0.9, (calm ? 1.4 : 1.7) * (1 - t * 0.4));

      // Full-mode batched dark-ink contrast backing strictly beneath all bright spirit beams
      if (!calm) {
        // Outer flanking column ink backing
        ctx.beginPath();
        for (let c = 0; c < colCount; c++) {
          const norm = (c / colDenom) * 2 - 1;
          if (Math.abs(norm) <= 0.55) continue;
          const cx = norm * (isBoss ? 48 : 34) * s;
          const colH = Math.min(
            backRow ? 58 : 96,
            (56 + (1 - Math.abs(norm)) * 46) * (0.35 + 0.65 * e) * s,
          );
          ctx.moveTo(cx, groundY - 4);
          ctx.lineTo(cx, groundY - 4 - colH);
        }
        ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.56);
        ctx.lineWidth = sideColW + 2.2;
        ctx.stroke();

        // Inner core column ink backing (bolder halo around center dissolution beams)
        ctx.beginPath();
        for (let c = 0; c < colCount; c++) {
          const norm = (c / colDenom) * 2 - 1;
          if (Math.abs(norm) > 0.55) continue;
          const cx = norm * (isBoss ? 48 : 34) * s;
          const colH = Math.min(
            backRow ? 58 : 96,
            (56 + (1 - Math.abs(norm)) * 46) * (0.35 + 0.65 * e) * s,
          );
          ctx.moveTo(cx, groundY - 4);
          ctx.lineTo(cx, groundY - 4 - colH);
        }
        ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.72);
        ctx.lineWidth = centerColW + 2.2;
        ctx.stroke();
      }

      for (let c = 0; c < colCount; c++) {
        const norm = (c / colDenom) * 2 - 1;
        const cx = norm * (isBoss ? 48 : 34) * s;
        const colH = Math.min(
          backRow ? 58 : 96,
          (56 + (1 - Math.abs(norm)) * 46) * (0.35 + 0.65 * e) * s,
        );
        const colW = c === Math.floor(colCount / 2) ? centerColW : sideColW;
        const colAlpha = alpha * ((calm ? 0.64 : 0.78) - Math.abs(norm) * (calm ? 0.2 : 0.18));
        ctx.beginPath();
        ctx.moveTo(cx, groundY - 4);
        ctx.lineTo(cx, groundY - 4 - colH);
        ctx.strokeStyle = withAlpha(
          c % 2 === 0 ? PALETTE.jadeBright : PALETTE.amberBright,
          rs ? Math.min(0.55, colAlpha) : colAlpha,
        );
        ctx.lineWidth = colW;
        ctx.stroke();
      }

      const riseScale = Math.min(1.15, s);
      const minMoteY = backRow ? -35 : -82;
      const moteAlpha = rs ? Math.min(0.55, alpha * 0.8) : alpha * 0.92;
      for (let i = 0; i < 16; i++) {
        const phase = effect.seedPhase + i * 1.6180339;
        const spreadX = (((i + 0.5) / 16) - 0.5) * 78 * s + Math.sin(phase * 2.3) * 8 * riseScale;
        const speedMul = 0.75 + ((i * 7) % 5) * 0.14;
        const swayX = rs ? 0 : Math.sin(phase + t * 4.8) * 6;
        const startY = (backRow ? 18 : 22) + Math.cos(phase * 1.7) * (backRow ? 9 : 12);
        const curY = Math.max(minMoteY, startY - (14 + 84 * e * speedMul) * riseScale);
        const curX = spreadX + swayX;
        const moteH = (5.5 + (i % 3) * 2.2) * (calm ? 0.8 : 1 - t * 0.35);
        const moteColor =
          i % 3 === 0
            ? PALETTE.jadeBright
            : i % 3 === 1
              ? PALETTE.amberBright
              : PALETTE.textPrimary;

        ctx.beginPath();
        ctx.moveTo(curX, curY - moteH);
        ctx.lineTo(curX, curY + moteH * 0.5);
        ctx.moveTo(curX - moteH * 0.42, curY - moteH * 0.25);
        ctx.lineTo(curX + moteH * 0.42, curY - moteH * 0.25);
        ctx.strokeStyle = withAlpha(moteColor, moteAlpha);
        ctx.lineWidth = calm ? Math.max(1, 1.8 - t * 0.5) : Math.max(1.2, 2.2 - t * 0.5);
        ctx.stroke();
      }
    }
    } finally {
      if (dashed) {
        setLineDashSafe(ctx, DASH_EMPTY);
      }
      ctx.restore();
    }
  }

  private drawDefeatElementalAccent(
    ctx: CanvasRenderingContext2D,
    effect: StageEffect,
    t: number,
    rs: boolean,
    s: number,
    backRow: boolean,
  ): void {
    const u = clamp(t / 0.65, 0, 1);
    const rawAccentAlpha =
      u < 0.18 ? 0.68 + 0.32 * (u / 0.18) : 1 - easeInOutQuad((u - 0.18) / 0.82);
    const accentAlpha = rs ? Math.min(0.34, rawAccentAlpha * 0.34) : rawAccentAlpha;
    if (accentAlpha <= 0.01) {
      return;
    }

    // Strictly bounded inside r <= 58 * scale AND clear of enemy nameplate (y <= 219),
    // [J]/[K] snipe pills (y: 256..288 on back row), and back-row mini-plates (y >= 384).
    const maxR = backRow ? Math.min(43, 55 * s) : Math.min(66, 55 * s);
    const convE = rs ? 0.45 : easeOutCubic(u);
    const outerR = maxR * (1 - 0.28 * convE);
    const innerR = maxR * (0.64 - 0.22 * convE);
    const el = effect.element ?? null;

    ctx.save();
    try {
      // Under reducedStimulus: frozen progress (0.45), restrained opacity (<= 0.34), minimal static ticks only.
      if (rs) {
        ctx.lineCap = 'butt';
        ctx.lineJoin = 'miter';
        const tickOuter = outerR * 0.94;
        const tickInner = Math.max(innerR, tickOuter - 12 * Math.min(1, s));
        ctx.beginPath();
        for (let i = 0; i < 4; i++) {
          const ang = i * (Math.PI * 0.5);
          const ca = Math.cos(ang);
          const sa = Math.sin(ang);
          ctx.moveTo(ca * tickOuter, sa * tickOuter);
          ctx.lineTo(ca * tickInner, sa * tickInner);
        }
        ctx.strokeStyle = withAlpha(PALETTE.inkDeep, accentAlpha * 0.78);
        ctx.lineWidth = 2.6;
        ctx.stroke();
        ctx.strokeStyle = withAlpha(effect.color, accentAlpha);
        ctx.lineWidth = 1.4;
        ctx.stroke();
        return;
      }

      if (el === 'metal') {
      // 4 sharp cardinal inward-pointing angular blade ticks (pure moveTo/lineTo, lineCap='butt', 0 curves)
      ctx.lineCap = 'butt';
      ctx.lineJoin = 'miter';
      const shoulderR = outerR * 0.9;
      const wingSpread = 0.14;
      ctx.beginPath();
      for (let i = 0; i < 4; i++) {
        const ang = i * (Math.PI * 0.5);
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const tipX = ca * innerR;
        const tipY = sa * innerR;
        const leftA = ang - wingSpread;
        const rightA = ang + wingSpread;
        ctx.moveTo(Math.cos(leftA) * shoulderR, Math.sin(leftA) * shoulderR);
        ctx.lineTo(tipX, tipY);
        ctx.lineTo(Math.cos(rightA) * shoulderR, Math.sin(rightA) * shoulderR);
        ctx.moveTo(ca * outerR, sa * outerR);
        ctx.lineTo(tipX, tipY);
      }
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, accentAlpha * 0.82);
      ctx.lineWidth = Math.max(2.0, 3.6 * (1 - u * 0.35));
      ctx.stroke();
      ctx.strokeStyle = withAlpha(effect.color, accentAlpha * 0.95);
      ctx.lineWidth = Math.max(1.2, 2.2 * (1 - u * 0.35));
      ctx.stroke();

      // Secondary sharp inner cardinal glint ticks
      const glintOuter = innerR * 1.16;
      const glintInner = innerR * 0.82;
      ctx.beginPath();
      for (let i = 0; i < 4; i++) {
        const ang = i * (Math.PI * 0.5);
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        ctx.moveTo(ca * glintOuter, sa * glintOuter);
        ctx.lineTo(ca * glintInner, sa * glintInner);
      }
      ctx.strokeStyle = withAlpha(effect.secondaryColor, accentAlpha * 0.82);
      ctx.lineWidth = Math.max(1.0, 1.45 * (1 - u * 0.35));
      ctx.stroke();
    } else if (el === 'wood') {
      // 4 diagonal barbed seal chevrons curving inward slightly
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      let quad = readQuadraticCurveToSafe(ctx);
      const wingR = outerR * 0.96;
      const ctrlR = outerR * 0.78;
      const barbOuterR = outerR * 0.98;
      ctx.beginPath();
      for (let i = 0; i < 4; i++) {
        const ang = Math.PI * 0.25 + i * (Math.PI * 0.5);
        const tipX = Math.cos(ang) * innerR;
        const tipY = Math.sin(ang) * innerR;
        const leftA = ang - 0.26;
        const rightA = ang + 0.26;
        const leftCtrlA = ang - 0.13;
        const rightCtrlA = ang + 0.13;
        ctx.moveTo(Math.cos(leftA) * wingR, Math.sin(leftA) * wingR);
        let drewQuad = false;
        if (quad !== null) {
          try {
            quad.call(ctx, Math.cos(leftCtrlA) * ctrlR, Math.sin(leftCtrlA) * ctrlR, tipX, tipY);
            quad.call(
              ctx,
              Math.cos(rightCtrlA) * ctrlR,
              Math.sin(rightCtrlA) * ctrlR,
              Math.cos(rightA) * wingR,
              Math.sin(rightA) * wingR,
            );
            drewQuad = true;
          } catch {
            quad = null;
            ctx.moveTo(Math.cos(leftA) * wingR, Math.sin(leftA) * wingR);
          }
        }
        if (!drewQuad) {
          ctx.lineTo(tipX, tipY);
          ctx.lineTo(Math.cos(rightA) * wingR, Math.sin(rightA) * wingR);
        }
      }
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, accentAlpha * 0.8);
      ctx.lineWidth = Math.max(2.0, 3.4 * (1 - u * 0.35));
      ctx.stroke();
      ctx.strokeStyle = withAlpha(effect.color, accentAlpha * 0.94);
      ctx.lineWidth = Math.max(1.2, 2.0 * (1 - u * 0.35));
      ctx.stroke();

      // Secondary diagonal outer barb spines
      ctx.beginPath();
      for (let i = 0; i < 4; i++) {
        const ang = Math.PI * 0.25 + i * (Math.PI * 0.5);
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        ctx.moveTo(ca * barbOuterR, sa * barbOuterR);
        ctx.lineTo(ca * (innerR * 1.12), sa * (innerR * 1.12));
      }
      ctx.strokeStyle = withAlpha(effect.secondaryColor, accentAlpha * 0.78);
      ctx.lineWidth = Math.max(1.0, 1.4 * (1 - u * 0.35));
      ctx.stroke();
    } else if (el === 'water') {
      // 2 concentric broken ripple arc pairs (arc segments with safe polygonal fallback)
      ctx.lineCap = 'round';
      const accentArc = readCtxMethodSafe(ctx, 'arc');
      const r1 = outerR * 0.98;
      const r2 = Math.min(r1 * 0.74, innerR * 1.18);
      const baseA1 = 0.25 + u * 0.35;
      const sweep1 = 1.05;
      const baseA2 = Math.PI * 0.5 + 0.32 - u * 0.42;
      const sweep2 = 0.95;

      // Outer broken ripple arc pair
      ctx.beginPath();
      for (let pair = 0; pair < 2; pair++) {
        const a0 = baseA1 + pair * Math.PI;
        const a1 = a0 + sweep1;
        ctx.moveTo(Math.cos(a0) * r1, Math.sin(a0) * r1);
        if (accentArc !== null) {
          accentArc.call(ctx, 0, 0, r1, a0, a1);
        } else {
          for (let seg = 1; seg <= 6; seg++) {
            const a = a0 + (sweep1 * seg) / 6;
            ctx.lineTo(Math.cos(a) * r1, Math.sin(a) * r1);
          }
        }
      }
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, accentAlpha * 0.8);
      ctx.lineWidth = Math.max(2.0, 3.5 * (1 - u * 0.35));
      ctx.stroke();
      ctx.strokeStyle = withAlpha(effect.color, accentAlpha * 0.94);
      ctx.lineWidth = Math.max(1.2, 2.1 * (1 - u * 0.35));
      ctx.stroke();

      // Inner broken ripple arc pair
      ctx.beginPath();
      for (let pair = 0; pair < 2; pair++) {
        const a0 = baseA2 + pair * Math.PI;
        const a1 = a0 + sweep2;
        ctx.moveTo(Math.cos(a0) * r2, Math.sin(a0) * r2);
        if (accentArc !== null) {
          accentArc.call(ctx, 0, 0, r2, a0, a1);
        } else {
          for (let seg = 1; seg <= 6; seg++) {
            const a = a0 + (sweep2 * seg) / 6;
            ctx.lineTo(Math.cos(a) * r2, Math.sin(a) * r2);
          }
        }
      }
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, accentAlpha * 0.72);
      ctx.lineWidth = Math.max(1.6, 2.8 * (1 - u * 0.35));
      ctx.stroke();
      ctx.strokeStyle = withAlpha(effect.secondaryColor, accentAlpha * 0.84);
      ctx.lineWidth = Math.max(1.0, 1.6 * (1 - u * 0.35));
      ctx.stroke();
    } else if (el === 'fire') {
      // 4 crisp ascending flame-crown angular darts
      ctx.lineCap = 'butt';
      ctx.lineJoin = 'miter';
      ctx.beginPath();
      for (let i = 0; i < 4; i++) {
        const ang = -Math.PI * 0.5 + DEFEAT_FIRE_CROWN_ANGLES[i]!;
        const isInnerSpire = i === 1 || i === 2;
        const tipR = outerR * (isInnerSpire ? 0.98 : 0.9);
        const baseR = innerR * 0.92;
        const midR = (tipR + baseR) * 0.56;
        const tipX = Math.cos(ang) * tipR;
        const tipY = Math.sin(ang) * tipR;
        ctx.moveTo(Math.cos(ang - 0.14) * midR, Math.sin(ang - 0.14) * midR);
        ctx.lineTo(tipX, tipY);
        ctx.lineTo(Math.cos(ang + 0.14) * midR, Math.sin(ang + 0.14) * midR);
        ctx.moveTo(Math.cos(ang) * baseR, Math.sin(ang) * baseR);
        ctx.lineTo(tipX, tipY);
      }
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, accentAlpha * 0.82);
      ctx.lineWidth = Math.max(2.0, 3.5 * (1 - u * 0.35));
      ctx.stroke();
      ctx.strokeStyle = withAlpha(effect.color, accentAlpha * 0.95);
      ctx.lineWidth = Math.max(1.2, 2.2 * (1 - u * 0.35));
      ctx.stroke();

      // Secondary inner flame dart cores
      ctx.beginPath();
      for (let i = 0; i < 4; i++) {
        const ang = -Math.PI * 0.5 + DEFEAT_FIRE_CROWN_ANGLES[i]!;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const tipR = outerR * (i === 1 || i === 2 ? 0.86 : 0.78);
        const baseR = innerR * 0.96;
        ctx.moveTo(ca * baseR, sa * baseR);
        ctx.lineTo(ca * tipR, sa * tipR);
      }
      ctx.strokeStyle = withAlpha(effect.secondaryColor, accentAlpha * 0.82);
      ctx.lineWidth = Math.max(1.0, 1.45 * (1 - u * 0.35));
      ctx.stroke();
    } else if (el === 'earth') {
      // 4 monolithic cardinal corner brackets (moveTo/lineTo L-brackets)
      ctx.lineCap = 'square';
      ctx.lineJoin = 'miter';
      const boxHalf = outerR * 0.68;
      const arm = Math.min(13.5, Math.max(7, boxHalf * 0.44));
      ctx.beginPath();
      for (let i = 0; i < 4; i++) {
        const sx = i === 0 || i === 3 ? -1 : 1;
        const sy = i < 2 ? -1 : 1;
        ctx.moveTo(sx * (boxHalf - arm), sy * boxHalf);
        ctx.lineTo(sx * boxHalf, sy * boxHalf);
        ctx.lineTo(sx * boxHalf, sy * (boxHalf - arm));
      }
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, accentAlpha * 0.84);
      ctx.lineWidth = Math.max(2.4, 4.2 * (1 - u * 0.3));
      ctx.stroke();
      ctx.strokeStyle = withAlpha(effect.color, accentAlpha * 0.95);
      ctx.lineWidth = Math.max(1.5, 2.6 * (1 - u * 0.3));
      ctx.stroke();

      // Secondary inset monolithic corner step
      const inHalf = boxHalf * 0.76;
      const inArm = arm * 0.62;
      ctx.beginPath();
      for (let i = 0; i < 4; i++) {
        const sx = i === 0 || i === 3 ? -1 : 1;
        const sy = i < 2 ? -1 : 1;
        ctx.moveTo(sx * (inHalf - inArm), sy * inHalf);
        ctx.lineTo(sx * inHalf, sy * inHalf);
        ctx.lineTo(sx * inHalf, sy * (inHalf - inArm));
      }
      ctx.strokeStyle = withAlpha(effect.secondaryColor, accentAlpha * 0.8);
      ctx.lineWidth = Math.max(1.0, 1.5 * (1 - u * 0.3));
      ctx.stroke();
    } else {
      // Untyped (null): 4 clean cardinal corner ticks
      ctx.lineCap = 'butt';
      ctx.lineJoin = 'miter';
      const tickOuter = outerR * 0.92;
      const tickInner = outerR * 0.68;
      ctx.beginPath();
      for (let i = 0; i < 4; i++) {
        const ang = i * (Math.PI * 0.5);
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        ctx.moveTo(ca * tickOuter, sa * tickOuter);
        ctx.lineTo(ca * tickInner, sa * tickInner);
      }
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, accentAlpha * 0.78);
      ctx.lineWidth = Math.max(1.8, 3.0 * (1 - u * 0.35));
      ctx.stroke();
      ctx.strokeStyle = withAlpha(effect.color, accentAlpha * 0.9);
      ctx.lineWidth = Math.max(1.1, 1.8 * (1 - u * 0.35));
      ctx.stroke();
    }
    } finally {
      ctx.restore();
    }
  }

  private drawLevelUp(ctx: CanvasRenderingContext2D, effect: StageEffect): void {
    if (
      !Number.isFinite(effect.x) ||
      !Number.isFinite(effect.y) ||
      !Number.isFinite(effect.ageMs) ||
      !Number.isFinite(effect.durationMs) ||
      effect.durationMs <= 0
    ) {
      return;
    }
    const t = clamp(effect.ageMs / effect.durationMs, 0, 1);
    const rm = this.reducedMotion;
    const rs = !rm && this.isReducedStimulus();
    const elemOpts = getElementalDrawOptions(rm, rs);
    const e = rs ? 0.55 : easeOutCubic(t);
    const midE = rs ? 0.55 : easeOutQuad(t);
    const rawAlpha =
      t < 0.14
        ? 0.35 + 0.65 * (t / 0.14)
        : t < 0.72
          ? 1
          : 1 - easeInOutQuad((t - 0.72) / 0.28);
    if (rawAlpha <= 0.01) return;

    ctx.save();
    let dashed = false;
    try {
    ctx.translate(effect.x, effect.y);

    // Reduced motion: static soft concentric plinth ellipses fading cleanly (0 fills, 0 ivory, alpha <= 0.45)
    if (rm) {
      ctx.beginPath();
      traceEllipseSafe(ctx, 0, 0, 48, 17);
      ctx.strokeStyle = withAlpha(PALETTE.amberBright, rawAlpha * 0.45);
      ctx.lineWidth = 2.0;
      ctx.stroke();

      ctx.beginPath();
      traceEllipseSafe(ctx, 0, 0, 32, 11.5);
      ctx.strokeStyle = withAlpha(PALETTE.jadeBright, rawAlpha * 0.4);
      ctx.lineWidth = 1.4;
      ctx.stroke();
      return;
    }

    const alpha = rawAlpha * (rs ? 0.58 : 1);
    const suppressFlare = effect.suppressCoreFlare === true;

    // 1. Concentric plinth seal ellipses (static calm radii under reducedStimulus)
    const outerRx = 28 + 56 * e;
    const midRx = 20 + 40 * midE;
    const innerRx = 14 + 26 * e;

    ctx.beginPath();
    traceEllipseSafe(ctx, 0, 0, outerRx, outerRx * 0.34);
    ctx.strokeStyle = withAlpha(PALETTE.amberBright, alpha * 0.9);
    ctx.lineWidth = Math.max(1.1, 2.6 * (1 - t * 0.4));
    ctx.stroke();

    ctx.beginPath();
    traceEllipseSafe(ctx, 0, 0, midRx, midRx * 0.34);
    ctx.strokeStyle = withAlpha(PALETTE.jadeBright, alpha * 0.84);
    ctx.lineWidth = Math.max(1, 1.9 * (1 - t * 0.35));
    ctx.stroke();

    ctx.beginPath();
    traceEllipseSafe(ctx, 0, 0, innerRx, innerRx * 0.34);
    if (rs || suppressFlare) {
      ctx.strokeStyle = withAlpha(PALETTE.amberBright, alpha * 0.62);
    } else {
      ctx.strokeStyle = withAlpha(WARM_IVORY_GLOW, resolveIvoryAlpha(rawAlpha * 0.72, elemOpts));
    }
    ctx.lineWidth = 1.2;
    dashed = true;
    setLineDashSafe(ctx, DASH_BIND_SEAL);
    ctx.stroke();
    setLineDashSafe(ctx, DASH_EMPTY);
    dashed = false;

    // 2. Soft translucent center wash (<= 0.16) + flanking golden-jade ascent columns at |dx| = 34..42px
    //    so the ally's face & silhouette remain cleanly framed instead of sliced by bright center bars.
    ctx.lineCap = 'round';
    const colH = 82 + 74 * e;
    ctx.beginPath();
    ctx.moveTo(0, -4);
    ctx.lineTo(0, -colH * 0.82);
    ctx.strokeStyle = withAlpha(PALETTE.amberBright, alpha * 0.16);
    ctx.lineWidth = 18;
    ctx.stroke();

    const innerColAlpha = rs ? Math.min(0.45, alpha * 0.75) : alpha * 0.78;
    const outerColAlpha = rs ? Math.min(0.45, alpha * 0.66) : alpha * 0.66;
    for (let sIdx = 0; sIdx < SIGN_PAIR.length; sIdx++) {
      const side = SIGN_PAIR[sIdx]!;
      const innerX = side * 34;
      const outerX = side * 42;
      ctx.beginPath();
      ctx.moveTo(innerX, 0);
      ctx.lineTo(innerX, -colH);
      ctx.strokeStyle = withAlpha(PALETTE.amberBright, innerColAlpha);
      ctx.lineWidth = Math.max(1.2, 2.5 * (1 - t * 0.35));
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(outerX, 0);
      ctx.lineTo(outerX, -colH * 0.82);
      ctx.strokeStyle = withAlpha(PALETTE.jadeBright, outerColAlpha);
      ctx.lineWidth = Math.max(1, 1.6 * (1 - t * 0.35));
      ctx.stroke();
    }

    // 3. Three geometric crown chevrons with flanking jade diamond accents (static mid-height under reducedStimulus)
    for (let ring = 0; ring < 3; ring++) {
      const localT = rs ? 0.5 : clamp((t - ring * 0.14) / 0.72, 0, 1);
      if (!rs && (localT <= 0.01 || localT >= 0.99)) {
        continue;
      }
      const sinEnv = rs ? 1 : Math.sin(localT * Math.PI);
      const ringAlpha = alpha * sinEnv;
      const liftY = rs ? -(74 + ring * 22) : -(48 + 92 * easeOutCubic(localT));
      const span = rs ? 28 - ring * 2 : 22 + (1 - localT) * 14;

      ctx.beginPath();
      ctx.moveTo(-span, liftY + 8);
      ctx.lineTo(0, liftY - 6);
      ctx.lineTo(span, liftY + 8);
      if (ring % 2 === 0 || rs || suppressFlare) {
        ctx.strokeStyle = withAlpha(PALETTE.amberBright, ringAlpha * 0.86);
      } else {
        ctx.strokeStyle = withAlpha(
          WARM_IVORY_GLOW,
          resolveIvoryAlpha(rawAlpha * sinEnv * 0.84, elemOpts),
        );
      }
      ctx.lineWidth = Math.max(1, 2.0 * (1 - localT * 0.3));
      ctx.stroke();

      for (let sIdx = 0; sIdx < SIGN_PAIR.length; sIdx++) {
        const side = SIGN_PAIR[sIdx]!;
        ctx.beginPath();
        traceDiamond(ctx, side * (span + 5), liftY + 6, 3.2, 3.2);
        ctx.fillStyle = withAlpha(PALETTE.jadeBright, ringAlpha * 0.86);
        ctx.fill();
      }
    }
    } finally {
      if (dashed) {
        setLineDashSafe(ctx, DASH_EMPTY);
      }
      ctx.restore();
    }
  }

  private drawMissGhost(ctx: CanvasRenderingContext2D, effect: StageEffect): void {
    const t = clamp(effect.ageMs / effect.durationMs, 0, 1);
    const rm = this.reducedMotion;
    const rs = !rm && this.isReducedStimulus();
    const calm = rm || rs;
    const ghostAlpha = 0.3 * (1 - t) * (rm ? 0.72 : rs ? 0.75 : 1);
    if (ghostAlpha <= 0.005) return;

    ctx.save();
    let dashed = false;
    try {
      ctx.translate(effect.x, effect.y);
      // Layered abstract ink-and-jade echo afterimage silhouette (stroke-only in reducedMotion)
      ctx.beginPath();
      traceDiamond(ctx, 0, -2, 30, 40);
      if (!rm) {
        ctx.fillStyle = withAlpha(effect.color, ghostAlpha);
        ctx.fill();
      }
      ctx.strokeStyle = withAlpha(effect.secondaryColor, ghostAlpha * 1.15);
      ctx.lineWidth = 1.5;
      dashed = true;
      setLineDashSafe(ctx, DASH_MISS_GHOST);
      ctx.stroke();
      setLineDashSafe(ctx, DASH_EMPTY);
      dashed = false;

      // Subtle directional evade motion lines aligned with evade vector
      const slide = calm ? 10 : 10 + 10 * t;
      const evadeAngle = Math.atan2(effect.auxY, effect.auxX);
      ctx.rotate(evadeAngle);
      ctx.strokeStyle = withAlpha(PALETTE.textMuted, ghostAlpha * 1.1);
      ctx.lineWidth = 1.25;
      for (let i = -1; i <= 1; i++) {
        const ly = i * 16;
        ctx.beginPath();
        ctx.moveTo(-14, ly);
        ctx.lineTo(slide, ly);
        ctx.stroke();
      }
    } finally {
      if (dashed) {
        setLineDashSafe(ctx, DASH_EMPTY);
      }
      ctx.restore();
    }
  }

  private drawShieldAbsorb(ctx: CanvasRenderingContext2D, effect: StageEffect): void {
    if (
      !Number.isFinite(effect.x) ||
      !Number.isFinite(effect.y) ||
      !Number.isFinite(effect.ageMs) ||
      effect.ageMs < 0 ||
      !Number.isFinite(effect.durationMs) ||
      effect.durationMs <= 0 ||
      !Number.isFinite(effect.scale) ||
      effect.scale <= 0
    ) {
      return;
    }

    const t = clamp(effect.ageMs / effect.durationMs, 0, 1);
    const rm = this.reducedMotion;
    const rs = !rm && this.isReducedStimulus();
    const alphaScale = rm ? 0.52 : rs ? 0.72 : 1;
    const rawAlpha = t < 0.16 ? 0.45 + 0.55 * (t / 0.16) : 1 - easeInOutQuad((t - 0.16) / 0.84);
    const alpha = rawAlpha * alphaScale;
    if (!Number.isFinite(alpha) || alpha <= 0.01) return;

    const backRow = effect.isBackRow ?? isBackRowX(effect.x);
    const maxHexR = backRow ? 46 : 64;
    const maxOuterR = maxHexR + 10;
    const s = effect.scale;
    const e = rm || rs ? 0.48 : easeOutCubic(t);
    const hexR = Math.min(maxHexR, (30 + 22 * e) * s);
    const arcR = Math.min(maxHexR + 4, (34 + 18 * e) * s);
    const facingAngle = Number.isFinite(effect.angle) ? effect.angle : 0;
    const widthDecay = rs ? 0.82 : 1 - t * 0.45;
    const innerWidthDecay = rs ? 0.82 : 1 - t * 0.4;

    const baseAlpha = readBaseAlpha(ctx);
    ctx.save();
    try {
      ctx.translate(effect.x, effect.y);
      writeBaseAlphaSafe(ctx, baseAlpha * alpha);

      // 1. Concentric hexagonal jade shield ripple (flat-top hex matching statusAura shield)
      ctx.beginPath();
      for (let v = 0; v < 6; v += 1) {
        const a = (v / 6) * Math.PI * 2;
        const vx = Math.cos(a) * hexR;
        const vy = Math.sin(a) * hexR * 0.88;
        if (v === 0) {
          ctx.moveTo(vx, vy);
        } else {
          ctx.lineTo(vx, vy);
        }
      }
      ctx.closePath();
      if (!rm && !rs) {
        ctx.fillStyle = withAlpha(effect.color, 0.08);
        ctx.fill();
      }
      const hexLineWidth = Math.max(1.1, (rm ? 1.5 : 2.2) * widthDecay);
      ctx.lineJoin = 'round';
      if (!rm) {
        ctx.strokeStyle = withAlpha(PALETTE.inkDeep, 0.84);
        ctx.lineWidth = hexLineWidth + 1.8;
        ctx.stroke();
      }
      ctx.strokeStyle = withAlpha(effect.color, 0.88);
      ctx.lineWidth = hexLineWidth;
      ctx.stroke();

      // 2. Directional facing deflection shield arcs toward attacker (strictly last two ctx.arc calls)
      ctx.rotate(facingAngle);
      ctx.lineCap = 'round';
      const primaryArcWidth = Math.max(1.2, (rm ? 2.0 : 3.4) * widthDecay);
      ctx.beginPath();
      ctx.arc(0, 0, arcR, -0.92, 0.92);
      if (!rm) {
        ctx.strokeStyle = withAlpha(PALETTE.inkDeep, 0.9);
        ctx.lineWidth = primaryArcWidth + 2.2;
        ctx.stroke();
      }
      ctx.strokeStyle = withAlpha(effect.color, 0.96);
      ctx.lineWidth = primaryArcWidth;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(0, 0, arcR * 0.84, -0.68, 0.68);
      ctx.strokeStyle = withAlpha(effect.secondaryColor, 0.82);
      ctx.lineWidth = Math.max(1.0, (rm ? 1.2 : 1.9) * innerWidthDecay);
      ctx.stroke();

      // 3. Incoming-face glancing contact wedge & outward rebounding graze ticks
      if (!rm) {
        const clampedScale = Math.min(s, 1.25);
        const apexX = Math.min(maxOuterR - 3, arcR + (rs ? 3.5 : 2.0 + 2.5 * e));
        const wingBack = Math.min(11, (backRow ? 7.5 : 10) * clampedScale);
        const wingSpan = Math.min(14, (backRow ? 9.5 : 12.5) * clampedScale);
        const wingX = Math.max(arcR * 0.35, apexX - wingBack);
        const wedgeWidth = rs
          ? backRow
            ? 1.8
            : 2.2
          : Math.max(1.5, (backRow ? 2.2 : 2.8) * (1 - t * 0.35));

        ctx.lineJoin = 'miter';
        ctx.beginPath();
        ctx.moveTo(wingX, -wingSpan);
        ctx.lineTo(apexX, 0);
        ctx.lineTo(wingX, wingSpan);
        ctx.strokeStyle = withAlpha(PALETTE.inkDeep, 0.92);
        ctx.lineWidth = wedgeWidth + 2.2;
        ctx.stroke();

        ctx.strokeStyle = withAlpha(PALETTE.amberPrimary, 0.96);
        ctx.lineWidth = wedgeWidth;
        ctx.stroke();

        if (!rs) {
          const tickBaseR = Math.min(maxOuterR - 5, arcR * 0.94);
          const tickOutR = Math.min(maxOuterR, arcR + 5 + 9 * e);
          const flankWidth = Math.max(1.3, (backRow ? 1.6 : 1.9) * (1 - t * 0.3));
          const centerWidth = Math.max(1.5, (backRow ? 1.9 : 2.3) * (1 - t * 0.3));
          for (let k = -1; k <= 1; k += 1) {
            const ta = k * 0.56;
            const cA = Math.cos(ta);
            const sA = Math.sin(ta);
            const isCenter = k === 0;
            const startR = isCenter ? Math.min(maxOuterR - 4, apexX - 1.5) : tickBaseR;
            const tickW = isCenter ? centerWidth : flankWidth;
            ctx.beginPath();
            ctx.moveTo(cA * startR, sA * startR);
            ctx.lineTo(cA * tickOutR, sA * tickOutR);
            ctx.strokeStyle = withAlpha(PALETTE.inkDeep, 0.86);
            ctx.lineWidth = tickW + 1.8;
            ctx.stroke();

            ctx.strokeStyle = withAlpha(
              isCenter ? PALETTE.amberPrimary : PALETTE.jadeBright,
              isCenter ? 0.95 : 0.88,
            );
            ctx.lineWidth = tickW;
            ctx.stroke();
          }
        }
      }
    } finally {
      writeBaseAlphaSafe(ctx, baseAlpha);
      ctx.restore();
    }
  }

  private drawShieldPierce(ctx: CanvasRenderingContext2D, effect: StageEffect): void {
    const t = clamp(effect.ageMs / effect.durationMs, 0, 1);
    const rm = this.reducedMotion;
    const rs = !rm && this.isReducedStimulus();
    const alphaScale = rm ? 0.54 : rs ? 0.72 : 1;
    const rawAlpha = t < 0.14 ? 0.5 + 0.5 * (t / 0.14) : 1 - easeInOutQuad((t - 0.14) / 0.86);
    const alpha = rawAlpha * alphaScale;
    if (alpha <= 0.01) return;

    const backRow = effect.isBackRow ?? isBackRowX(effect.x);
    const maxHexR = backRow ? 42 : 58;
    const s = effect.scale;
    const e = rm || rs ? 0.5 : easeOutCubic(t);
    const hexR = Math.min(maxHexR, 34 * s);
    const splitGap = (rm || rs ? 5 : 4 + 14 * e) * s;
    const lanceHalf = Math.min(backRow ? 54 : 78, (44 + 24 * e) * s);

    ctx.save();
    try {
      ctx.translate(effect.x, effect.y);
      ctx.rotate(effect.angle);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'miter';

      // 1. Bisected jade hexagonal barrier halves parting perpendicular to the piercing lance
      for (let sideIdx = 0; sideIdx < SIGN_PAIR.length; sideIdx += 1) {
        const sign = SIGN_PAIR[sideIdx]!;
        const yShift = sign * splitGap;
        ctx.beginPath();
        ctx.moveTo(-hexR, yShift);
        ctx.lineTo(-hexR * 0.5, yShift + sign * hexR * 0.84);
        ctx.lineTo(hexR * 0.5, yShift + sign * hexR * 0.84);
        ctx.lineTo(hexR, yShift);
        ctx.strokeStyle = withAlpha(effect.secondaryColor, alpha * 0.84);
        ctx.lineWidth = Math.max(1.2, (rm ? 1.5 : 2.2) * (1 - t * 0.4));
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(-hexR * 0.78, yShift);
        ctx.lineTo(-hexR * 0.38, yShift + sign * hexR * 0.64);
        ctx.lineTo(hexR * 0.38, yShift + sign * hexR * 0.64);
        ctx.lineTo(hexR * 0.78, yShift);
        ctx.strokeStyle = withAlpha(PALETTE.jadeBright, alpha * 0.56);
        ctx.lineWidth = 1.1;
        ctx.stroke();
      }

      // 2. Razor-sharp amber-gold piercing lance cleanly slicing through the split gap
      ctx.beginPath();
      ctx.moveTo(-lanceHalf * 0.92, 0);
      ctx.lineTo(lanceHalf, 0);
      ctx.strokeStyle = withAlpha(effect.color, alpha * 0.96);
      ctx.lineWidth = Math.max(1.4, (rm ? 2.0 : 3.4) * (1 - t * 0.45));
      ctx.stroke();

      // Entry notch + exit spearhead (stroke-only in reducedMotion, zero #FFF6DF/#FFFFFF)
      const tipX = lanceHalf;
      const tipBack = lanceHalf - 12 * s;
      const tipWing = 5.5 * s;
      ctx.beginPath();
      ctx.moveTo(tipX, 0);
      ctx.lineTo(tipBack, -tipWing);
      ctx.lineTo(tipBack + 3 * s, 0);
      ctx.lineTo(tipBack, tipWing);
      ctx.closePath();
      if (!rm) {
        ctx.fillStyle = withAlpha(effect.color, alpha * (rs ? 0.5 : 0.82));
        ctx.fill();
      }
      ctx.strokeStyle = withAlpha(effect.color, alpha * 0.92);
      ctx.lineWidth = 1.3;
      ctx.stroke();
    } finally {
      ctx.restore();
    }
  }

  private drawFrostRing(ctx: CanvasRenderingContext2D, effect: StageEffect): void {
    const t = clamp(effect.ageMs / effect.durationMs, 0, 1);
    const rm = this.reducedMotion;
    const rs = this.isReducedStimulus();
    const calm = rm || rs;
    const elemOpts = getElementalDrawOptions(rm, rs);
    const alphaScale = rm ? 0.56 : rs ? 0.72 : 1;
    const rawAlpha = t < 0.18 ? 1 : 1 - easeInOutQuad((t - 0.18) / 0.82);
    const alpha = rawAlpha * alphaScale;
    if (alpha <= 0.01) return;

    const backRow = effect.isBackRow ?? isBackRowX(effect.x);
    const maxOuterR = backRow ? 44 : 68;
    const maxDomeR = backRow ? 34 : 52;
    const maxInnerR = backRow ? 36 : 56;
    const s = effect.scale;
    const e = calm ? 0.45 : easeOutCubic(t);
    const outerR = Math.min(maxOuterR, (40 + 42 * e) * s);
    const domeR = Math.min(maxDomeR, (28 + 32 * e) * s);
    const innerR = Math.min(maxInnerR, (24 + 34 * e) * s);

    ctx.save();
    try {
      ctx.translate(effect.x, effect.y);
      ctx.rotate(calm ? effect.angle : effect.angle + t * 0.35);

      // 1. Radial shatter dome wash (stroke-only in reducedMotion) + expanding outer frost shockwave ring
      ctx.beginPath();
      ctx.arc(0, 0, domeR, 0, Math.PI * 2);
      if (!rm) {
        ctx.fillStyle = withAlpha(effect.color, alpha * 0.14);
        ctx.fill();
      }
      ctx.strokeStyle = withAlpha(effect.secondaryColor, alpha * 0.86);
      ctx.lineWidth = Math.max(1.1, (rm ? 1.8 : 2.6) * (1 - t * 0.55));
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(0, 0, outerR, 0, Math.PI * 2);
      ctx.strokeStyle = withAlpha(effect.color, alpha * 0.96);
      ctx.lineWidth = Math.max(1.2, (rm ? 2.2 : 4.2) * (1 - t * 0.6));
      ctx.stroke();

      // 2. Six jagged fracture lightning bolts radiating from center (skipped in reducedMotion: calm ring only)
      const suppressFlare = effect.suppressCoreFlare === true;
      const coreFlareMul = suppressFlare ? 0 : 1;
      if (!rm) {
        ctx.lineCap = 'round';
        ctx.lineJoin = 'miter';
        const maxJag = Math.min(9 * s, maxOuterR * 0.12);
        for (let bolt = 0; bolt < 6; bolt++) {
          const a = (bolt / 6) * Math.PI * 2 + 0.26;
          const cosA = Math.cos(a);
          const sinA = Math.sin(a);
          const perpX = -sinA;
          const perpY = cosA;
          const boltLen = Math.min(maxOuterR, outerR * (0.86 + (bolt % 2) * 0.14));
          const jagA = (bolt % 2 === 0 ? 1 : -1) * maxJag;
          const jagB = -jagA * 0.82;

          const x1 = cosA * boltLen * 0.32 + perpX * jagA;
          const y1 = sinA * boltLen * 0.32 + perpY * jagA;
          const x2 = cosA * boltLen * 0.66 + perpX * jagB;
          const y2 = sinA * boltLen * 0.66 + perpY * jagB;
          const x3 = cosA * boltLen;
          const y3 = sinA * boltLen;

          // Outer icy lightning glow
          ctx.beginPath();
          ctx.moveTo(cosA * 6, sinA * 6);
          ctx.lineTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.lineTo(x3, y3);
          ctx.strokeStyle = withAlpha(effect.color, alpha * 0.92);
          ctx.lineWidth = Math.max(1.2, 3.2 * (1 - t * 0.5));
          ctx.stroke();

          // Inner bright warm-ivory crack core (attenuated under reducedStimulus or governor-suppressed flare)
          const boltIvoryAlpha = resolveIvoryAlpha(rawAlpha * 0.94 * coreFlareMul, elemOpts);
          if (boltIvoryAlpha > 0.005) {
            ctx.beginPath();
            ctx.moveTo(cosA * 6, sinA * 6);
            ctx.lineTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.lineTo(x3, y3);
            ctx.strokeStyle = withAlpha(WARM_IVORY_GLOW, boltIvoryAlpha);
            ctx.lineWidth = Math.max(0.9, 1.5 * (1 - t * 0.5));
            ctx.stroke();
          }
        }
      }

      // 3. Fractured hexagonal barrier segments (strictly bounded <= maxOuterR)
      const splitOffset = Math.min(Math.max(0, maxOuterR - innerR), (calm ? 3 : 12 * e) * s);
      for (let side = 0; side < 6; side++) {
        const a0 = (side / 6) * Math.PI * 2 + 0.08;
        const a1 = ((side + 1) / 6) * Math.PI * 2 - 0.08;
        const midA = (a0 + a1) * 0.5;
        const ox = Math.cos(midA) * splitOffset;
        const oy = Math.sin(midA) * splitOffset;

        if (!rm) {
          ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.84);
          ctx.lineWidth = Math.max(1.6, 4.4 * (1 - t * 0.45));
          ctx.beginPath();
          ctx.moveTo(ox + Math.cos(a0) * innerR, oy + Math.sin(a0) * innerR);
          ctx.lineTo(ox + Math.cos(a1) * innerR, oy + Math.sin(a1) * innerR);
          ctx.stroke();
        }

        if (side % 2 === 0) {
          ctx.strokeStyle = withAlpha(effect.secondaryColor, alpha * 0.95);
        } else {
          const segIvory = resolveIvoryAlpha(rawAlpha * 0.95 * coreFlareMul, elemOpts);
          ctx.strokeStyle =
            segIvory > 0.005
              ? withAlpha(WARM_IVORY_GLOW, segIvory)
              : withAlpha(effect.color, alpha * 0.72);
        }
        ctx.lineWidth = Math.max(1.1, (rm ? 1.5 : 2.4) * (1 - t * 0.45));
        ctx.beginPath();
        ctx.moveTo(ox + Math.cos(a0) * innerR, oy + Math.sin(a0) * innerR);
        ctx.lineTo(ox + Math.cos(a1) * innerR, oy + Math.sin(a1) * innerR);
        ctx.stroke();
      }
    } finally {
      ctx.restore();
    }
  }

  private drawBossInterruptRing(ctx: CanvasRenderingContext2D, effect: StageEffect): void {
    if (
      !Number.isFinite(effect.x) ||
      !Number.isFinite(effect.y) ||
      !Number.isFinite(effect.ageMs) ||
      !Number.isFinite(effect.durationMs) ||
      effect.durationMs <= 0 ||
      !Number.isFinite(effect.scale) ||
      effect.scale <= 0
    ) {
      return;
    }
    const t = clamp(effect.ageMs / effect.durationMs, 0, 1);
    const rm = this.reducedMotion;
    const rs = this.isReducedStimulus();
    const calm = rm || rs;
    const elemOpts = getElementalDrawOptions(rm, rs);
    const alphaScale = rm ? 0.56 : rs ? 0.72 : 1;
    const rawAlpha = t < 0.16 ? 1 : 1 - easeInOutQuad((t - 0.16) / 0.84);
    const alpha = rawAlpha * alphaScale;
    if (alpha <= 0.01) {
      return;
    }

    const backRow = effect.isBackRow ?? isBackRowX(effect.x);
    const maxOuterR = backRow ? 42 : 66;
    const maxInnerR = backRow ? 32 : 50;
    const s = effect.scale;
    const e = calm ? 0.45 : easeOutCubic(t);
    const outerR = Math.min(maxOuterR, (36 + 38 * e) * s);
    const innerR = Math.min(maxInnerR, (22 + 28 * e) * s);
    const suppressFlare = effect.suppressCoreFlare === true || calm;
    const coreFlareMul = suppressFlare ? 0 : 1;

    ctx.save();
    ctx.translate(effect.x, effect.y);
    ctx.rotate(calm ? effect.angle : effect.angle + t * 0.28);

    // 1. Expanding amber charge-rupture shockwave ring (stroke-only in reducedMotion)
    ctx.beginPath();
    ctx.arc(0, 0, outerR, 0, Math.PI * 2);
    if (!rm) {
      ctx.fillStyle = withAlpha(effect.color, alpha * 0.12);
      ctx.fill();
    }
    ctx.strokeStyle = withAlpha(effect.color, alpha * 0.96);
    ctx.lineWidth = Math.max(1.2, (rm ? 2.0 : 4.0) * (1 - t * 0.55));
    ctx.stroke();

    // 2. Inner broken-seal resonance ring
    ctx.beginPath();
    ctx.arc(0, 0, innerR, 0, Math.PI * 2);
    ctx.strokeStyle = withAlpha(effect.secondaryColor, alpha * 0.86);
    ctx.lineWidth = Math.max(1.1, (rm ? 1.5 : 2.5) * (1 - t * 0.5));
    ctx.stroke();

    // 3. Eight crisp amber / warm-ivory rupture spokes (omitted in reducedMotion; zero #FFF6DF in calm or <3Hz-throttled mode)
    if (!rm) {
      ctx.lineCap = 'round';
      const ivoryAlpha = resolveIvoryAlpha(rawAlpha * 0.9 * coreFlareMul, elemOpts);
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        const cosA = Math.cos(a);
        const sinA = Math.sin(a);
        const spokeStart = Math.max(6, innerR * 0.48);
        const spokeEnd = Math.min(maxOuterR, outerR * (i % 2 === 0 ? 1 : 0.84));
        ctx.beginPath();
        ctx.moveTo(cosA * spokeStart, sinA * spokeStart);
        ctx.lineTo(cosA * spokeEnd, sinA * spokeEnd);
        ctx.strokeStyle = withAlpha(
          i % 2 === 0 ? effect.color : effect.secondaryColor,
          alpha * 0.9,
        );
        ctx.lineWidth = Math.max(1.1, (i % 2 === 0 ? 2.8 : 2.0) * (1 - t * 0.48));
        ctx.stroke();

        if (i % 2 === 0 && ivoryAlpha > 0.005) {
          ctx.beginPath();
          ctx.moveTo(cosA * spokeStart, sinA * spokeStart);
          ctx.lineTo(cosA * (spokeStart + (spokeEnd - spokeStart) * 0.72), sinA * (spokeStart + (spokeEnd - spokeStart) * 0.72));
          ctx.strokeStyle = withAlpha(WARM_IVORY_GLOW, ivoryAlpha);
          ctx.lineWidth = Math.max(0.9, 1.4 * (1 - t * 0.48));
          ctx.stroke();
        }
      }
    }

    // 4. Four shattered charge-sigil arcs pushed outward cleanly within maxOuterR
    const tipPeakOffset = 5 * s;
    const splitOffset = Math.min(
      Math.max(0, maxOuterR - innerR - tipPeakOffset),
      (calm ? 3 : 11 * e) * s,
    );
    const tipR = Math.min(maxOuterR - splitOffset, innerR + tipPeakOffset);
    for (let q = 0; q < 4; q++) {
      const midA = (q / 4) * Math.PI * 2 + Math.PI * 0.25;
      const a0 = midA - 0.36;
      const a1 = midA + 0.36;
      const ox = Math.cos(midA) * splitOffset;
      const oy = Math.sin(midA) * splitOffset;

      if (!rm) {
        ctx.beginPath();
        ctx.moveTo(ox + Math.cos(a0) * innerR, oy + Math.sin(a0) * innerR);
        ctx.lineTo(ox + Math.cos(midA) * tipR, oy + Math.sin(midA) * tipR);
        ctx.lineTo(ox + Math.cos(a1) * innerR, oy + Math.sin(a1) * innerR);
        ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.82);
        ctx.lineWidth = Math.max(1.5, 4.0 * (1 - t * 0.45));
        ctx.stroke();
      }

      const arcIvory = resolveIvoryAlpha(rawAlpha * 0.92 * coreFlareMul, elemOpts);
      ctx.beginPath();
      ctx.moveTo(ox + Math.cos(a0) * innerR, oy + Math.sin(a0) * innerR);
      ctx.lineTo(ox + Math.cos(midA) * tipR, oy + Math.sin(midA) * tipR);
      ctx.lineTo(ox + Math.cos(a1) * innerR, oy + Math.sin(a1) * innerR);
      ctx.strokeStyle =
        arcIvory > 0.005
          ? withAlpha(WARM_IVORY_GLOW, arcIvory)
          : withAlpha(effect.color, alpha * 0.92);
      ctx.lineWidth = Math.max(1.1, (rm ? 1.5 : 2.3) * (1 - t * 0.45));
      ctx.stroke();
    }

    ctx.restore();
  }

  private drawWeaknessGlyph(ctx: CanvasRenderingContext2D, effect: StageEffect): void {
    if (
      !Number.isFinite(effect.x) ||
      !Number.isFinite(effect.y) ||
      !Number.isFinite(effect.ageMs) ||
      !Number.isFinite(effect.durationMs) ||
      effect.durationMs <= 0 ||
      !Number.isFinite(effect.scale) ||
      effect.scale <= 0
    ) {
      return;
    }
    const dropT = clamp(effect.ageMs / WEAKNESS_DROP_MS, 0, 1);
    const fadeStart = WEAKNESS_DROP_MS;
    const rm = this.reducedMotion;
    const rs = !rm && this.isReducedStimulus();
    const calm = rm || rs;
    const alphaScale = rm ? 0.68 : rs ? 0.78 : 1;
    const alpha =
      (effect.ageMs <= fadeStart
        ? clamp(effect.ageMs / 55, 0.25, 1)
        : 1 - clamp((effect.ageMs - fadeStart) / Math.max(1, effect.durationMs - fadeStart), 0, 1)) *
      alphaScale;
    if (alpha <= 0.01) return;

    const hasFiniteDrop = Number.isFinite(effect.sourceY) && Number.isFinite(effect.auxY);
    const curY =
      calm || !hasFiniteDrop ? effect.y : effect.sourceY + effect.auxY * easeOutCubic(dropT);
    const backRow = effect.isBackRow ?? isBackRowX(effect.x);
    const maxGlyphR = backRow ? 18 : 26;
    const r = Math.min(maxGlyphR, 16 * effect.scale);
    const s = r / 16;
    const crackSplit = (calm ? 4 : 2.5 + 3.5 * easeOutQuad(dropT)) * s;

    const baseAlpha = readBaseAlpha(ctx);
    ctx.save();
    try {
      ctx.translate(effect.x, curY);
      writeBaseAlphaSafe(ctx, baseAlpha * alpha);
      ctx.lineJoin = 'miter';
      ctx.lineCap = 'square';

      // Dark ink halo behind fractured violet diamond
      ctx.strokeStyle = PALETTE.inkDeep;
      ctx.lineWidth = 4.2;
      ctx.beginPath();
      ctx.moveTo(-crackSplit * 0.4, -r);
      ctx.lineTo(-r - crackSplit * 0.4, 0);
      ctx.lineTo(-crackSplit * 0.4, r);
      ctx.moveTo(crackSplit * 0.4, -r);
      ctx.lineTo(r + crackSplit * 0.4, 0);
      ctx.lineTo(crackSplit * 0.4, r);
      ctx.stroke();

      // Fractured weaknessViolet diamond halves
      ctx.strokeStyle = effect.color;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(-crackSplit * 0.4, -r);
      ctx.lineTo(-r - crackSplit * 0.4, 0);
      ctx.lineTo(-crackSplit * 0.4, r);
      ctx.moveTo(crackSplit * 0.4, -r);
      ctx.lineTo(r + crackSplit * 0.4, 0);
      ctx.lineTo(crackSplit * 0.4, r);
      ctx.stroke();

      // Inner downward fracture chevron
      ctx.beginPath();
      ctx.moveTo(-6 * s, -3 * s);
      ctx.lineTo(0, 6 * s);
      ctx.lineTo(6 * s, -3 * s);
      ctx.strokeStyle = effect.secondaryColor;
      ctx.lineWidth = 1.8;
      ctx.stroke();

      // Full-mode only (+1 ctx.stroke()): symmetric flanking chevron registration brackets
      // giving standard weakness glyphs a crisp crisp-edged silhouette strictly bounded within
      // |y| <= r (0 fills, 0 ivory/white, 0 curves, honors suppressCoreFlare).
      if (!calm) {
        const suppressFlare = effect.suppressCoreFlare === true;
        const dropEase = easeOutQuad(dropT);
        const sideOuter = Math.min(
          backRow ? 34 : 42,
          r + crackSplit * 0.4 + (6.4 - 1.8 * dropEase) * s,
        );
        const accentY = Math.min(r * 0.72, 9.5 * s);
        const wingAlpha = suppressFlare ? Math.min(0.45, alpha * 0.5) : alpha * 0.88;
        writeBaseAlphaSafe(ctx, baseAlpha * wingAlpha);
        ctx.lineWidth = Math.max(1.1, 1.55 * (1 - dropT * 0.15));
        ctx.lineCap = 'butt';
        ctx.lineJoin = 'miter';
        ctx.strokeStyle = effect.color;
        ctx.beginPath();
        const wingX = sideOuter - 4.5 * s;
        ctx.moveTo(-wingX, -accentY);
        ctx.lineTo(-sideOuter, 0);
        ctx.lineTo(-wingX, accentY);
        ctx.moveTo(wingX, -accentY);
        ctx.lineTo(sideOuter, 0);
        ctx.lineTo(wingX, accentY);
        ctx.stroke();
      }
    } finally {
      writeBaseAlphaSafe(ctx, baseAlpha);
      ctx.restore();
    }
  }

  private drawCorrodeBurst(ctx: CanvasRenderingContext2D, effect: StageEffect): void {
    if (
      !Number.isFinite(effect.x) ||
      !Number.isFinite(effect.y) ||
      !Number.isFinite(effect.ageMs) ||
      !Number.isFinite(effect.durationMs) ||
      effect.durationMs <= 0 ||
      !Number.isFinite(effect.scale) ||
      effect.scale <= 0
    ) {
      return;
    }
    const t = clamp(effect.ageMs / effect.durationMs, 0, 1);
    const rm = this.reducedMotion;
    const rs = !rm && this.isReducedStimulus();
    const calm = rm || rs;
    const e = calm ? 0.45 : easeOutCubic(t);
    const alphaScale = rm ? 0.6 : rs ? 0.74 : 1;
    const alpha = (1 - t) * (t < 0.14 ? t / 0.14 : 1) * alphaScale;
    if (alpha <= 0.01) return;

    const baseAngle = Number.isFinite(effect.angle) ? effect.angle : 0;
    const backRow = effect.isBackRow ?? isBackRowX(effect.x);
    const maxCorrodeR = backRow ? 30 : 54;
    const r = Math.min(maxCorrodeR, (24 + 34 * e) * effect.scale);
    const outerArcWidth = backRow
      ? effect.isHeavy
        ? 2.5
        : 1.9
      : effect.isHeavy
        ? 3.2
        : 2.2;
    const innerArcWidth = backRow
      ? effect.isHeavy
        ? 1.7
        : 1.3
      : effect.isHeavy
        ? 2.1
        : 1.5;
    const innerRatio = backRow ? 0.78 : 0.72;
    const baseAlpha = readBaseAlpha(ctx);
    ctx.save();
    try {
      ctx.translate(effect.x, effect.y);
      writeBaseAlphaSafe(ctx, baseAlpha * alpha);
      ctx.lineCap = 'round';

      // Fractured twin C-crescent acid arcs echoing corrode clan silhouette
      ctx.strokeStyle = effect.color;
      ctx.lineWidth = Math.max(1, outerArcWidth * (1 - t * 0.4));
      ctx.beginPath();
      ctx.arc(0, 0, r, baseAngle + 0.35, baseAngle + Math.PI * 1.15);
      ctx.stroke();

      ctx.strokeStyle = effect.secondaryColor;
      ctx.lineWidth = innerArcWidth;
      ctx.beginPath();
      ctx.arc(0, 0, r * innerRatio, baseAngle + Math.PI * 1.35, baseAngle + Math.PI * 2.05);
      ctx.stroke();

      // Dissolving erosion beads orbiting rim (skipped in reducedMotion; frozen in reducedStimulus)
      if (!rm) {
        const beadCount = effect.isHeavy ? 6 : 4;
        const orbitSpeed = rs ? 0 : 0.8;
        const beadDrop = rs ? 0 : 10 * t;
        const beadRadius = rs ? 2.2 : 2.8 * (1 - t * 0.45);
        ctx.fillStyle = effect.color;
        for (let i = 0; i < beadCount; i += 1) {
          const a = baseAngle + (i / beadCount) * Math.PI * 2 + t * orbitSpeed;
          const bx = Math.cos(a) * (r + 4 * e);
          const by = Math.sin(a) * (r * 0.85) + beadDrop;
          ctx.beginPath();
          ctx.arc(bx, by, beadRadius, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Full-mode crisp radial acid-etch fracture ticks (stroke-only; skipped in calm modes)
      if (!calm) {
        const suppressFlare = effect.suppressCoreFlare === true;
        const tickCount = effect.isHeavy ? 4 : 3;
        const span = Math.PI * 0.78;
        const startAng = baseAngle + 0.44;
        const innerR = r * 0.84;
        const outerR = r * (effect.isHeavy ? 1.18 : 1.13);
        ctx.strokeStyle = suppressFlare
          ? withAlpha(effect.color, 0.45)
          : effect.secondaryColor;
        ctx.lineWidth = Math.max(1, (effect.isHeavy ? 1.85 : 1.45) * (1 - t * 0.38));
        ctx.lineCap = 'butt';
        ctx.beginPath();
        for (let i = 0; i < tickCount; i += 1) {
          const frac = tickCount > 1 ? i / (tickCount - 1) : 0.5;
          const ang = startAng + frac * span;
          const ca = Math.cos(ang);
          const sa = Math.sin(ang);
          const x1 = ca * outerR;
          const y1 = sa * outerR;
          ctx.moveTo(ca * innerR, sa * innerR);
          ctx.lineTo(x1, y1);
          if (effect.isHeavy) {
            const barbLen = Math.min(backRow ? 4.8 : 8, 4.2 * effect.scale * (1 - t * 0.35));
            const ba = ang + 0.62;
            ctx.moveTo(x1, y1);
            ctx.lineTo(x1 - Math.cos(ba) * barbLen, y1 - Math.sin(ba) * barbLen);
          }
        }
        ctx.stroke();
      }
    } finally {
      writeBaseAlphaSafe(ctx, baseAlpha);
      ctx.restore();
    }
  }

  private drawSealStamp(ctx: CanvasRenderingContext2D, effect: StageEffect): void {
    if (
      !Number.isFinite(effect.x) ||
      !Number.isFinite(effect.y) ||
      !Number.isFinite(effect.ageMs) ||
      !Number.isFinite(effect.durationMs) ||
      effect.durationMs <= 0 ||
      !Number.isFinite(effect.scale) ||
      effect.scale <= 0
    ) {
      return;
    }
    const dropT = clamp(effect.ageMs / 180, 0, 1);
    const fadeStart = effect.durationMs * 0.62;
    const rm = this.reducedMotion;
    const rs = !rm && this.isReducedStimulus();
    const alphaScale = rm ? 0.68 : rs ? 0.78 : 1;
    const alpha =
      (effect.ageMs < fadeStart
        ? 1
        : 1 - clamp((effect.ageMs - fadeStart) / Math.max(1, effect.durationMs - fadeStart), 0, 1)) *
      alphaScale;
    if (alpha <= 0.01) return;

    const calm = rm || rs;
    const hasFiniteDrop = Number.isFinite(effect.sourceY) && Number.isFinite(effect.auxY);
    const curY =
      calm || !hasFiniteDrop ? effect.y : effect.sourceY + effect.auxY * easeOutCubic(dropT);
    const backRow = effect.isBackRow ?? isBackRowX(effect.x);
    const s = effect.scale;
    const half = Math.min(
      backRow ? 18 : 28,
      (effect.isHeavy ? 20 : 17) * s * (calm ? 1 : 1.16 - 0.16 * easeOutCubic(dropT)),
    );
    const cham = Math.min(half * 0.4, 5 * s);

    const baseAlpha = readBaseAlpha(ctx);
    ctx.save();
    try {
      ctx.translate(effect.x, curY);
      writeBaseAlphaSafe(ctx, baseAlpha * alpha);

      // Chamfered square stone seal stamp frame (hoisted module helper, stroke-only in reducedMotion)
      traceChamferedSquare(ctx, half, cham);
      if (!rm) {
        ctx.fillStyle = withAlpha(PALETTE.inkDeep, 0.72);
        ctx.fill();
      }
      ctx.strokeStyle = effect.color;
      ctx.lineWidth = 2.4;
      ctx.stroke();

      // Inner jade-amber seal glyph bars
      ctx.strokeStyle = effect.secondaryColor;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(-half * 0.5, -half * 0.35);
      ctx.lineTo(half * 0.5, -half * 0.35);
      ctx.moveTo(0, -half * 0.5);
      ctx.lineTo(0, half * 0.5);
      ctx.moveTo(-half * 0.45, half * 0.35);
      ctx.lineTo(half * 0.45, half * 0.35);
      ctx.stroke();

      // Full-mode engraved outer registration corner brackets locking onto seal rim (stroke-only; skipped in calm modes)
      if (!calm) {
        const suppressFlare = effect.suppressCoreFlare === true;
        const lockEase = easeOutCubic(dropT);
        const bHalf = Math.min(backRow ? 22 : 34, half + (6.2 - 3.0 * lockEase) * s);
        const arm = Math.min(bHalf * 0.45, (effect.isHeavy ? 6.2 : 5.0) * s);
        ctx.strokeStyle = suppressFlare
          ? withAlpha(effect.secondaryColor, 0.45)
          : effect.secondaryColor;
        ctx.lineWidth = effect.isHeavy ? 1.75 : 1.45;
        ctx.lineCap = 'butt';
        ctx.lineJoin = 'miter';
        ctx.beginPath();
        ctx.moveTo(-bHalf, -bHalf + arm);
        ctx.lineTo(-bHalf, -bHalf);
        ctx.lineTo(-bHalf + arm, -bHalf);
        ctx.moveTo(bHalf - arm, -bHalf);
        ctx.lineTo(bHalf, -bHalf);
        ctx.lineTo(bHalf, -bHalf + arm);
        ctx.moveTo(bHalf, bHalf - arm);
        ctx.lineTo(bHalf, bHalf);
        ctx.lineTo(bHalf - arm, bHalf);
        ctx.moveTo(-bHalf + arm, bHalf);
        ctx.lineTo(-bHalf, bHalf);
        ctx.lineTo(-bHalf, bHalf - arm);
        ctx.stroke();
      }
    } finally {
      writeBaseAlphaSafe(ctx, baseAlpha);
      ctx.restore();
    }
  }

  private drawEchoWave(ctx: CanvasRenderingContext2D, effect: StageEffect): void {
    if (
      !Number.isFinite(effect.x) ||
      !Number.isFinite(effect.y) ||
      !Number.isFinite(effect.ageMs) ||
      !Number.isFinite(effect.durationMs) ||
      effect.durationMs <= 0 ||
      !Number.isFinite(effect.scale) ||
      effect.scale <= 0
    ) {
      return;
    }
    const t = clamp(effect.ageMs / effect.durationMs, 0, 1);
    const rm = this.reducedMotion;
    const rs = !rm && this.isReducedStimulus();
    const calm = rm || rs;
    const e = calm ? 0.45 : easeOutCubic(t);
    const innerE = calm ? 0.45 : easeOutQuad(t);
    const alphaScale = rm ? 0.6 : rs ? 0.74 : 1;
    // Keep impact discharge rings crisp on frame 0 (including while frozen during hitstop).
    const alpha = (1 - t) * (t < 0.12 ? 0.65 + 0.35 * (t / 0.12) : 1) * alphaScale;
    if (alpha <= 0.01) return;

    ctx.save();
    let dashed = false;
    try {
      // Subtle acoustic directional tether from caster to target on both heavy (<=0.58, lw 2, t<0.6)
      // and routine/non-heavy (<=0.36, lw 1.3, t<0.55, full-mode only so calm stays coordinate-frozen) echo discharge.
      const hasFiniteSource = Number.isFinite(effect.sourceX) && Number.isFinite(effect.sourceY);
      const tetherDx = hasFiniteSource ? effect.sourceX - effect.x : 0;
      const tetherDy = hasFiniteSource ? effect.sourceY - effect.y : 0;
      const tetherDist = Math.hypot(tetherDx, tetherDy);
      const tetherFadeEnd = effect.isHeavy ? 0.6 : 0.55;
      const suppressFlare = effect.suppressCoreFlare === true;
      const showTether =
        hasFiniteSource &&
        t < tetherFadeEnd &&
        Number.isFinite(tetherDist) &&
        tetherDist > 24 &&
        (effect.isHeavy || !calm);
      if (showTether) {
        const tetherBaseAlpha = effect.isHeavy
          ? !calm && suppressFlare
            ? 0.32
            : 0.58
          : suppressFlare
            ? 0.24
            : 0.34;
        const tetherAlpha = (1 - t / tetherFadeEnd) * tetherBaseAlpha * alphaScale;
        ctx.strokeStyle = withAlpha(effect.color, tetherAlpha);
        ctx.lineWidth = effect.isHeavy ? 2 : 1.3;
        dashed = true;
        setLineDashSafe(ctx, DASH_BIND_SEAL);
        ctx.beginPath();
        ctx.moveTo(effect.sourceX, effect.sourceY);
        ctx.lineTo(effect.x, effect.y);
        ctx.stroke();
        setLineDashSafe(ctx, DASH_EMPTY);
        dashed = false;
      }

      // Concentric twin lunar chime ripple rings
      ctx.translate(effect.x, effect.y);
      const backRow = effect.isBackRow ?? isBackRowX(effect.x);
      const maxEchoOuterR = backRow ? 38 : 58;
      const rOuter = Math.min(maxEchoOuterR, (20 + 52 * e) * effect.scale);
      const rInner = Math.min(rOuter * 0.68, (12 + 34 * innerE) * effect.scale);

      ctx.strokeStyle = withAlpha(effect.color, alpha * 0.94);
      ctx.lineWidth = Math.max(1, (effect.isHeavy ? 3.0 : 2.0) * (1 - t * 0.45));
      ctx.beginPath();
      ctx.arc(0, 0, rOuter, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = withAlpha(effect.secondaryColor, alpha * 0.78);
      ctx.lineWidth = Math.max(0.9, 1.6 * (1 - t * 0.4));
      ctx.beginPath();
      ctx.arc(0, 0, rInner, 0, Math.PI * 2);
      ctx.stroke();

      // Full-mode only (+1 ctx.stroke()): cardinal harmonic chime node diamonds +
      // twin opposing resonance arc-brackets outside rInner + tether midpoint tuning-node tick
      // (0 fills, 0 ivory/white, strictly bounded within maxEchoOuterR, honors suppressCoreFlare).
      if (!calm) {
        const nodeR = Math.min(
          maxEchoOuterR * 0.14,
          (effect.isHeavy ? 5.2 : 3.8) * effect.scale * (1 - t * 0.35),
        );
        const accentAlpha = suppressFlare
          ? Math.min(0.45, alpha * 0.52)
          : alpha * (effect.isHeavy ? 0.88 : 0.78);
        ctx.strokeStyle = withAlpha(
          suppressFlare ? effect.color : effect.secondaryColor,
          accentAlpha,
        );
        ctx.lineWidth = Math.max(1, (effect.isHeavy ? 1.55 : 1.35) * (1 - t * 0.35));
        ctx.lineJoin = 'miter';
        ctx.lineCap = 'butt';
        ctx.beginPath();
        for (let i = 0; i < 4; i += 1) {
          const ang = i * (Math.PI * 0.5);
          const nx = Math.cos(ang) * rOuter;
          const ny = Math.sin(ang) * rOuter;
          ctx.moveTo(nx, ny - nodeR);
          ctx.lineTo(nx + nodeR, ny);
          ctx.lineTo(nx, ny + nodeR);
          ctx.lineTo(nx - nodeR, ny);
          ctx.closePath();
        }
        const rBracket = Math.min(
          maxEchoOuterR,
          Math.min(rOuter, rInner + Math.max(2.5 * effect.scale, (rOuter - rInner) * 0.54)),
        );
        if (rBracket > rInner + 0.5) {
          const waveAngle = Number.isFinite(effect.angle) ? effect.angle : 0;
          const bracketHalfSpan = effect.isHeavy ? 0.56 : 0.46;
          const a0Start = waveAngle - bracketHalfSpan;
          const a0End = waveAngle + bracketHalfSpan;
          ctx.moveTo(Math.cos(a0Start) * rBracket, Math.sin(a0Start) * rBracket);
          ctx.arc(0, 0, rBracket, a0Start, a0End);
          const a1Start = waveAngle + Math.PI - bracketHalfSpan;
          const a1End = waveAngle + Math.PI + bracketHalfSpan;
          ctx.moveTo(Math.cos(a1Start) * rBracket, Math.sin(a1Start) * rBracket);
          ctx.arc(0, 0, rBracket, a1Start, a1End);
        }
        if (showTether) {
          const mx = tetherDx * 0.5;
          const my = tetherDy * 0.5;
          const midBase = effect.isHeavy ? 5.4 : 4.0;
          const midR = Math.min(
            backRow ? 5.5 : 8,
            midBase * effect.scale * (1 - t / tetherFadeEnd),
          );
          if (midR > 0.8) {
            ctx.moveTo(mx, my - midR);
            ctx.lineTo(mx + midR, my);
            ctx.lineTo(mx, my + midR);
            ctx.lineTo(mx - midR, my);
            ctx.closePath();
          }
        }
        ctx.stroke();
      }
    } finally {
      if (dashed) {
        setLineDashSafe(ctx, DASH_EMPTY);
      }
      ctx.restore();
    }
  }

  private drawEmberFlare(ctx: CanvasRenderingContext2D, effect: StageEffect): void {
    if (
      !Number.isFinite(effect.x) ||
      !Number.isFinite(effect.y) ||
      !Number.isFinite(effect.ageMs) ||
      !Number.isFinite(effect.durationMs) ||
      effect.durationMs <= 0 ||
      !Number.isFinite(effect.scale) ||
      effect.scale <= 0
    ) {
      return;
    }
    const t = clamp(effect.ageMs / effect.durationMs, 0, 1);
    const rm = this.reducedMotion;
    const rs = !rm && this.isReducedStimulus();
    const calm = rm || rs;
    const e = calm ? 0.45 : easeOutCubic(t);
    const alphaScale = rm ? 0.6 : rs ? 0.74 : 1;
    const alpha = (1 - t) * (t < 0.14 ? t / 0.14 : 1) * alphaScale;
    if (alpha <= 0.01) return;

    const backRow = effect.isBackRow ?? isBackRowX(effect.x);
    const maxEmberRx = backRow ? 42 : 66;
    const rx = Math.min(maxEmberRx, (22 + 38 * e) * effect.scale);
    const ry = rx * 0.34;
    ctx.save();
    try {
      ctx.translate(effect.x, effect.y);

      // Brazier ground flare ring (stroke-only in reducedMotion)
      ctx.beginPath();
      traceEllipseSafe(ctx, 0, 0, rx, ry);
      if (!rm) {
        ctx.fillStyle = withAlpha(effect.color, alpha * 0.16);
        ctx.fill();
      }
      ctx.strokeStyle = withAlpha(effect.color, alpha * 0.9);
      ctx.lineWidth = Math.max(1, 2.2 * (1 - t * 0.45));
      ctx.stroke();

      // Rising three-pointed ember spire silhouette (static in reducedMotion, row-scaled on back row)
      const rowScale = backRow ? 0.74 : 1;
      const liftY = -26 * e * rowScale;
      const spireH = Math.min(backRow ? 26 : 44, (24 + 14 * e) * effect.scale);
      ctx.beginPath();
      ctx.moveTo(-16 * rowScale, liftY + 4);
      ctx.lineTo(-9 * rowScale, liftY - spireH * 0.6);
      ctx.lineTo(-4 * rowScale, liftY - 2);
      ctx.lineTo(0, liftY - spireH);
      ctx.lineTo(4 * rowScale, liftY - 2);
      ctx.lineTo(9 * rowScale, liftY - spireH * 0.6);
      ctx.lineTo(16 * rowScale, liftY + 4);
      ctx.strokeStyle = withAlpha(effect.secondaryColor, alpha * 0.85);
      ctx.lineWidth = 1.8;
      ctx.stroke();

      // Full-mode twin ascending cinder-diamond outline sparks flanking the spire (stroke-only; skipped in calm modes)
      if (!calm) {
        const suppressFlare = effect.suppressCoreFlare === true;
        const sideX = Math.min(maxEmberRx * 0.78, (12 + 7 * e) * effect.scale);
        const dHalf = Math.min(backRow ? 5.5 : 8, (4.2 - 1.2 * t) * effect.scale);
        const leftY = liftY - spireH * 0.48;
        const rightY = liftY - spireH * 0.64;
        ctx.strokeStyle = withAlpha(
          effect.color,
          suppressFlare ? Math.min(0.45, alpha * 0.5) : alpha * 0.9,
        );
        ctx.lineWidth = Math.max(1, 1.55 * (1 - t * 0.35));
        ctx.lineJoin = 'miter';
        ctx.beginPath();
        ctx.moveTo(-sideX, leftY - dHalf);
        ctx.lineTo(-sideX + dHalf * 0.78, leftY);
        ctx.lineTo(-sideX, leftY + dHalf);
        ctx.lineTo(-sideX - dHalf * 0.78, leftY);
        ctx.closePath();
        ctx.moveTo(sideX, rightY - dHalf);
        ctx.lineTo(sideX + dHalf * 0.78, rightY);
        ctx.lineTo(sideX, rightY + dHalf);
        ctx.lineTo(sideX - dHalf * 0.78, rightY);
        ctx.closePath();
        ctx.stroke();
      }
    } finally {
      ctx.restore();
    }
  }

  private drawHealRipple(ctx: CanvasRenderingContext2D, effect: StageEffect): void {
    if (
      !Number.isFinite(effect.x) ||
      !Number.isFinite(effect.y) ||
      !Number.isFinite(effect.ageMs) ||
      !Number.isFinite(effect.durationMs) ||
      effect.durationMs <= 0 ||
      !Number.isFinite(effect.scale) ||
      effect.scale <= 0
    ) {
      return;
    }
    const t = clamp(effect.ageMs / effect.durationMs, 0, 1);
    const rm = this.reducedMotion;
    const rs = !rm && this.isReducedStimulus();
    const calm = rm || rs;
    const e = calm ? 0.45 : easeOutCubic(t);
    const alphaScale = rm ? 0.62 : rs ? 0.75 : 1;
    const alpha = (1 - t) * (t < 0.15 ? t / 0.15 : 1) * alphaScale;
    if (alpha <= 0.01) return;

    const backRow = effect.isBackRow ?? isBackRowX(effect.x);
    const rx = Math.min(backRow ? 44 : 68, (20 + 54 * e) * effect.scale);
    const ry = rx * 0.36;

    ctx.save();
    try {
      ctx.translate(effect.x, effect.y);

      // Soft outer ground ripple (allyTeal, stroke-only in reducedMotion)
      ctx.beginPath();
      traceEllipseSafe(ctx, 0, 0, rx, ry);
      if (!rm) {
        ctx.fillStyle = withAlpha(effect.color, alpha * 0.14);
        ctx.fill();
      }
      ctx.strokeStyle = withAlpha(effect.color, alpha * 0.9);
      ctx.lineWidth = Math.max(1, 2.2 * (1 - t * 0.45));
      ctx.stroke();

      // Inner jadeBright echo ripple
      ctx.beginPath();
      traceEllipseSafe(ctx, 0, 0, rx * 0.64, ry * 0.64);
      ctx.strokeStyle = withAlpha(effect.secondaryColor, alpha * 0.72);
      ctx.lineWidth = 1.3;
      ctx.stroke();

      // Full-mode ascending jade-vitality canopy accent (stroke-only; skipped in calm modes)
      if (!calm) {
        const liftY = -(10 + 28 * e) * effect.scale;
        const sideX = rx * 0.42;
        const tickH = (6.5 - 1.5 * t) * effect.scale;
        const tickW = tickH * 0.48;
        const leftY = liftY;
        const centerY = liftY - 8 * effect.scale;
        const rightY = liftY - 5 * effect.scale;

        ctx.strokeStyle = withAlpha(effect.secondaryColor, alpha * 0.84);
        ctx.lineWidth = Math.max(1, 1.45 * (1 - t * 0.32));
        ctx.lineCap = 'round';
        ctx.beginPath();
        // Left cross-mote (-sideX, leftY)
        ctx.moveTo(-sideX, leftY - tickH);
        ctx.lineTo(-sideX, leftY + tickH);
        ctx.moveTo(-sideX - tickW, leftY);
        ctx.lineTo(-sideX + tickW, leftY);
        // Center cross-mote (0, centerY)
        ctx.moveTo(0, centerY - tickH);
        ctx.lineTo(0, centerY + tickH);
        ctx.moveTo(-tickW, centerY);
        ctx.lineTo(tickW, centerY);
        // Right cross-mote (+sideX, rightY)
        ctx.moveTo(sideX, rightY - tickH);
        ctx.lineTo(sideX, rightY + tickH);
        ctx.moveTo(sideX - tickW, rightY);
        ctx.lineTo(sideX + tickW, rightY);
        ctx.stroke();
      }
    } finally {
      ctx.restore();
    }
  }

  private drawSwapPedestal(ctx: CanvasRenderingContext2D, effect: StageEffect): void {
    if (
      !Number.isFinite(effect.ageMs) ||
      !Number.isFinite(effect.durationMs) ||
      effect.durationMs <= 0 ||
      !Number.isFinite(effect.x) ||
      !Number.isFinite(effect.y)
    ) {
      return;
    }
    const t = clamp(effect.ageMs / effect.durationMs, 0, 1);
    const rm = this.reducedMotion;
    const rs = !rm && this.isReducedStimulus();
    const calm = rm || rs;
    const e = calm ? 0.45 : easeOutCubic(t);
    const alphaScale = rm ? 0.62 : rs ? 0.75 : 1;
    const alpha = (t < 0.18 ? t / 0.18 : 1 - (t - 0.18) / 0.82) * alphaScale;
    if (alpha <= 0.01) return;

    const safeElement: ElementId | null = isValidElementId(effect.element) ? effect.element : null;
    if (
      Number.isFinite(effect.auxX) &&
      Number.isFinite(effect.auxY) &&
      Number.isFinite(effect.sourceX) &&
      Number.isFinite(effect.sourceY)
    ) {
      const dx = effect.sourceX - effect.auxX;
      const dy = effect.sourceY - effect.auxY;
      const dist = Math.hypot(dx, dy);
      if (Number.isFinite(dist) && dist >= 24) {
        this.drawSwapTrajectoryRibbon(
          ctx,
          effect.auxX,
          effect.auxY,
          effect.sourceX,
          effect.sourceY,
          dx,
          dy,
          dist,
          t,
          alpha,
          safeElement,
          rm,
          rs,
        );
      }
    }

    const rx = 26 + 44 * e;
    const ry = rx * 0.38;
    const innerRingColor = safeElement !== null ? ELEMENT_COLORS[safeElement] : effect.secondaryColor;

    ctx.save();
    let dashed = false;
    try {
      ctx.translate(effect.x, effect.y);

      // Amber pedestal carved seal ring
      ctx.beginPath();
      traceEllipseSafe(ctx, 0, 0, rx, ry);
      ctx.strokeStyle = withAlpha(effect.color, alpha * 0.92);
      ctx.lineWidth = 2.2;
      ctx.stroke();

      ctx.beginPath();
      traceEllipseSafe(ctx, 0, 0, rx * 0.76, ry * 0.76);
      ctx.strokeStyle = withAlpha(innerRingColor, alpha * 0.68);
      ctx.lineWidth = 1.2;
      dashed = true;
      setLineDashSafe(ctx, DASH_DEFEAT_SEAL);
      ctx.stroke();
      setLineDashSafe(ctx, DASH_EMPTY);
      dashed = false;

      // 4 pedestal diamond notches (static in reducedMotion & reducedStimulus)
      const notchSpin = rm || rs ? 0 : t * 1.4;
      for (let i = 0; i < 4; i++) {
        const a = effect.angle + (i / 4) * Math.PI * 2 + notchSpin;
        const nx = Math.cos(a) * rx;
        const ny = Math.sin(a) * ry;
        ctx.beginPath();
        traceDiamond(ctx, nx, ny, 4.2, 3.2);
        if (rm) {
          ctx.strokeStyle = withAlpha(effect.secondaryColor, alpha);
          ctx.lineWidth = 1.1;
          ctx.stroke();
        } else {
          ctx.fillStyle = withAlpha(effect.secondaryColor, alpha);
          ctx.fill();
        }
      }
    } finally {
      if (dashed) {
        setLineDashSafe(ctx, DASH_EMPTY);
      }
      ctx.restore();
    }
  }

  private drawSwapTrajectoryRibbon(
    ctx: CanvasRenderingContext2D,
    auxX: number,
    auxY: number,
    sourceX: number,
    sourceY: number,
    dx: number,
    dy: number,
    dist: number,
    t: number,
    alpha: number,
    element: ElementId | null,
    rm: boolean,
    rs: boolean,
  ): void {
    if (
      !Number.isFinite(auxX) ||
      !Number.isFinite(auxY) ||
      !Number.isFinite(sourceX) ||
      !Number.isFinite(sourceY) ||
      !Number.isFinite(dx) ||
      !Number.isFinite(dy) ||
      !Number.isFinite(dist) ||
      dist <= 0 ||
      !Number.isFinite(t) ||
      !Number.isFinite(alpha) ||
      alpha <= 0.01
    ) {
      return;
    }
    const ux = dx / dist;
    const uy = dy / dist;
    const startTrim = Math.min(18, dist * 0.14);
    const endTrim = Math.min(20, dist * 0.16);
    const sx = auxX + ux * startTrim;
    const sy = auxY + uy * startTrim;
    const ex = sourceX - ux * endTrim;
    const ey = sourceY - uy * endTrim;
    const validElement = isValidElementId(element);
    const innerAccent = validElement ? ELEMENT_COLORS[element] : PALETTE.amberBright;
    const outerAnchor = validElement ? PALETTE.jadeMid : PALETTE.jadeBright;
    const isMetal = element === 'metal';

    ctx.save();
    let dashed = false;
    try {
    ctx.lineCap = isMetal ? 'butt' : 'round';
    ctx.lineJoin = isMetal ? 'miter' : 'round';

    if (rm) {
      // Static minimal faint directional chevron (alpha <= 0.30, 0 motion, 0 fills)
      const px = sx + (ex - sx) * 0.62;
      const py = sy + (ey - sy) * 0.62;
      const headAngle = Math.atan2(ey - sy, ex - sx);
      const wingLen = 8;
      const spread = 0.56;
      const aL = headAngle + Math.PI - spread;
      const aR = headAngle + Math.PI + spread;
      ctx.strokeStyle = withAlpha(innerAccent, alpha * 0.46);
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(px + Math.cos(aL) * wingLen, py + Math.sin(aL) * wingLen);
      ctx.lineTo(px, py);
      ctx.lineTo(px + Math.cos(aR) * wingLen, py + Math.sin(aR) * wingLen);
      ctx.stroke();
      return;
    }

    if (rs) {
      // Statically frozen dashed directional connector line + static chevron (alpha <= 0.34, 0 travel)
      dashed = true;
      setLineDashSafe(ctx, DASH_DEFEAT_SEAL);
      ctx.strokeStyle = withAlpha(outerAnchor, alpha * 0.42);
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(ex, ey);
      ctx.stroke();
      setLineDashSafe(ctx, DASH_EMPTY);
      dashed = false;

      const px = sx + (ex - sx) * 0.62;
      const py = sy + (ey - sy) * 0.62;
      const headAngle = Math.atan2(ey - sy, ex - sx);
      const wingLen = 8.5;
      const spread = 0.56;
      const aL = headAngle + Math.PI - spread;
      const aR = headAngle + Math.PI + spread;
      ctx.strokeStyle = withAlpha(innerAccent, alpha * 0.44);
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(px + Math.cos(aL) * wingLen, py + Math.sin(aL) * wingLen);
      ctx.lineTo(px, py);
      ctx.lineTo(px + Math.cos(aR) * wingLen, py + Math.sin(aR) * wingLen);
      ctx.stroke();
      return;
    }

    // Full mode: dual-strand curved/beveled swap arc + traveling jade/elemental chevron arrowhead
    const mx = (sx + ex) * 0.5;
    const my = (sy + ey) * 0.5;
    const lift = clamp(dist * 0.16, 16, 36);
    const rawCy = my - lift;
    const cy = rawCy < 72 ? Math.max(72, Math.min(sy, ey)) : rawCy;
    const cx = mx;
    let quad = !isMetal ? readQuadraticCurveToSafe(ctx) : null;
    const b1x = sx + (cx - sx) * 0.55;
    const b1y = sy + (cy - sy) * 0.72;
    const b2x = ex + (cx - ex) * 0.55;
    const b2y = ey + (cy - ey) * 0.72;
    const widthFade = 1 - t * 0.35;

    // 1. Subtle dark-ink backing strand for contrast against indigo stage
    quad = traceSwapStrandSafe(ctx, quad, sx, sy, cx, cy, ex, ey, b1x, b1y, b2x, b2y);
    ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.58);
    ctx.lineWidth = Math.max(2.1, 4.8 * widthFade);
    ctx.stroke();

    // 2. Outer jade anchor strand
    const outerCy = Math.max(68, cy - 4);
    const outerB1y = Math.max(68, b1y - 4);
    const outerB2y = Math.max(68, b2y - 4);
    quad = traceSwapStrandSafe(ctx, quad, sx, sy, cx, outerCy, ex, ey, b1x, outerB1y, b2x, outerB2y);
    ctx.strokeStyle = withAlpha(PALETTE.jadeBright, alpha * 0.86);
    ctx.lineWidth = Math.max(1.5, 2.7 * widthFade);
    ctx.stroke();

    // 3. Inner elemental/gold highlight strand
    const innerCy = Math.min(378, cy + 3);
    const innerB1y = Math.min(378, b1y + 3);
    const innerB2y = Math.min(378, b2y + 3);
    quad = traceSwapStrandSafe(ctx, quad, sx, sy, cx, innerCy, ex, ey, b1x, innerB1y, b2x, innerB2y);
    ctx.strokeStyle = withAlpha(innerAccent, alpha * 0.96);
    ctx.lineWidth = Math.max(1.3, 2.2 * widthFade);
    ctx.stroke();

    // 4. Traveling chevron arrowhead advancing from back slot to front pedestal
    const travelU = clamp(0.16 + 0.79 * easeOutCubic(t), 0.16, 0.95);
    let px: number;
    let py: number;
    let tx: number;
    let ty: number;
    if (quad !== null) {
      const inv = 1 - travelU;
      px = inv * inv * sx + 2 * inv * travelU * cx + travelU * travelU * ex;
      py = inv * inv * sy + 2 * inv * travelU * cy + travelU * travelU * ey;
      tx = 2 * inv * (cx - sx) + 2 * travelU * (ex - cx);
      ty = 2 * inv * (cy - sy) + 2 * travelU * (ey - cy);
    } else if (travelU < 1 / 3) {
      const uSeg = travelU * 3;
      px = sx + (b1x - sx) * uSeg;
      py = sy + (b1y - sy) * uSeg;
      tx = b1x - sx;
      ty = b1y - sy;
    } else if (travelU < 2 / 3) {
      const uSeg = (travelU - 1 / 3) * 3;
      px = b1x + (b2x - b1x) * uSeg;
      py = b1y + (b2y - b1y) * uSeg;
      tx = b2x - b1x;
      ty = b2y - b1y;
    } else {
      const uSeg = (travelU - 2 / 3) * 3;
      px = b2x + (ex - b2x) * uSeg;
      py = b2y + (ey - b2y) * uSeg;
      tx = ex - b2x;
      ty = ey - b2y;
    }

    const headAngle = Math.atan2(ty, tx);
    const spread = 0.56;
    const aL = headAngle + Math.PI - spread;
    const aR = headAngle + Math.PI + spread;
    const wingLen = 10.5;
    const wLx = px + Math.cos(aL) * wingLen;
    const wLy = py + Math.sin(aL) * wingLen;
    const wRx = px + Math.cos(aR) * wingLen;
    const wRy = py + Math.sin(aR) * wingLen;

    ctx.lineJoin = 'miter';
    ctx.beginPath();
    ctx.moveTo(wLx, wLy);
    ctx.lineTo(px, py);
    ctx.lineTo(wRx, wRy);
    ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.72);
    ctx.lineWidth = Math.max(2.0, 3.2 * widthFade);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(wLx, wLy);
    ctx.lineTo(px, py);
    ctx.lineTo(wRx, wRy);
    ctx.strokeStyle = withAlpha(innerAccent, alpha * 0.95);
    ctx.lineWidth = Math.max(1.2, 1.8 * widthFade);
    ctx.stroke();

    // Trailing echo chevron 7px behind lead tip
    const trailX = px - Math.cos(headAngle) * 7;
    const trailY = py - Math.sin(headAngle) * 7;
    const trailWing = 7.0;
    ctx.beginPath();
    ctx.moveTo(trailX + Math.cos(aL) * trailWing, trailY + Math.sin(aL) * trailWing);
    ctx.lineTo(trailX, trailY);
    ctx.lineTo(trailX + Math.cos(aR) * trailWing, trailY + Math.sin(aR) * trailWing);
    ctx.strokeStyle = withAlpha(outerAnchor, alpha * 0.65);
    ctx.lineWidth = Math.max(1.0, 1.2 * widthFade);
    ctx.stroke();

    // 5. Full-mode horizontal ground landing settle ring once ribbon reaches the landing half (t >= 0.32)
    if (t >= 0.32) {
      const settleEllipse = readCtxMethodSafe(ctx, 'ellipse');
      const settleArc = settleEllipse === null ? readCtxMethodSafe(ctx, 'arc') : null;
      if (settleEllipse !== null || settleArc !== null) {
        const isBackLanding = isBackRowX(sourceX);
        const rowScale = isBackLanding ? 0.74 : 1;
        const maxSettleRx = isBackLanding ? 44 : 64;
        const settleT = clamp((t - 0.32) / 0.68, 0, 1);
        const settleEase = easeOutCubic(settleT);
        const settleRx = Math.min(maxSettleRx, (28 + 34 * settleEase) * rowScale);
        const settleRy = settleRx * 0.34;
        const settleY = sourceY + Math.round(34 * rowScale);
        const settleEnv =
          settleT < 0.18 ? 0.45 + 0.55 * (settleT / 0.18) : 1 - (settleT - 0.18) / 0.82;
        const settleAlpha = alpha * settleEnv * 0.88;
        if (settleAlpha > 0.01 && Number.isFinite(settleRx) && Number.isFinite(settleRy)) {
          const settleBegin = readCtxMethodSafe(ctx, 'beginPath');
          const settleStroke = settleBegin !== null ? readCtxMethodSafe(ctx, 'stroke') : null;
          if (settleBegin !== null && settleStroke !== null) {
            const safeRx = Math.max(0.001, settleRx);
            const safeRy = Math.max(0.001, settleRy);
            let traced = false;
            if (settleEllipse !== null) {
              settleBegin.call(ctx);
              settleEllipse.call(ctx, sourceX, settleY, safeRx, safeRy, 0, 0, Math.PI * 2);
              traced = true;
            } else if (settleArc !== null) {
              const scaleY = safeRy / safeRx;
              if (Number.isFinite(scaleY)) {
                settleBegin.call(ctx);
                ctx.save();
                try {
                  ctx.translate(sourceX, settleY);
                  ctx.scale(1, scaleY);
                  settleArc.call(ctx, 0, 0, safeRx, 0, Math.PI * 2);
                } finally {
                  ctx.restore();
                }
                traced = true;
              }
            }
            if (traced) {
              ctx.strokeStyle = withAlpha(PALETTE.jadeBright, settleAlpha);
              ctx.lineWidth = Math.max(1.2, (2.4 - 0.8 * settleT) * rowScale);
              (settleStroke as CanvasNoArgVoidFn).call(ctx);
            }
          }
        }
      }
    }
    } finally {
      if (dashed) {
        setLineDashSafe(ctx, DASH_EMPTY);
      }
      ctx.restore();
    }
  }

  private drawBindAttempt(ctx: CanvasRenderingContext2D, effect: StageEffect): void {
    const convergeT = clamp(effect.ageMs / BIND_CONVERGE_MS, 0, 1);
    const isHold = effect.ageMs >= BIND_CONVERGE_MS;
    const holdDuration = Math.max(1, effect.durationMs - BIND_CONVERGE_MS);
    const holdT = isHold ? clamp((effect.ageMs - BIND_CONVERGE_MS) / holdDuration, 0, 1) : 0;
    const rm = this.reducedMotion;
    const rs = !rm && this.isReducedStimulus();
    const calm = rm || rs;
    const alphaScale = rm ? 0.65 : rs ? 0.75 : 1;

    const backRow = effect.isBackRow ?? isBackRowX(effect.x);
    const convergeEase = calm ? 0.85 : easeOutCubic(convergeT);
    const outerR = backRow ? 40 - 12 * convergeEase : 112 - 44 * convergeEase;
    const innerR = backRow ? 31 - 10 * convergeEase : 88 - 38 * convergeEase;
    const alpha =
      clamp(effect.ageMs / 90, 0.15, 1) *
      (holdT > 0.85 ? 1 - (holdT - 0.85) / 0.15 : 1) *
      alphaScale;
    if (alpha <= 0.01) return;

    ctx.save();
    try {
      ctx.translate(effect.x, effect.y);

      // 1. Four converging ink lock rays from corners (back-row clamped inside HUD-clear band)
      const cornerStart = backRow ? 50 : 124;
      const rayTip = backRow
        ? Math.min(cornerStart - 2, outerR + 3 + (1 - convergeEase) * 8)
        : Math.min(cornerStart - 2, outerR + 6 + (1 - convergeEase) * 26);
      for (let i = 0; i < 4; i++) {
        const cornerAngle = Math.PI * 0.25 + (i * Math.PI) * 0.5;
        const cosA = Math.cos(cornerAngle);
        const sinA = Math.sin(cornerAngle);
        const sx = cosA * cornerStart;
        const sy = sinA * cornerStart;
        const ex = cosA * rayTip;
        const ey = sinA * rayTip;

        ctx.strokeStyle = withAlpha(PALETTE.inkWash, alpha * 0.82);
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(ex, ey);
        ctx.stroke();

        ctx.strokeStyle = withAlpha(PALETTE.amberPrimary, alpha * 0.88);
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(sx * 0.92, sy * 0.92);
        ctx.lineTo(ex, ey);
        ctx.stroke();

        // Corner lock diamond pin (stroke-only in reducedMotion)
        ctx.beginPath();
        traceDiamond(ctx, ex, ey, 4, 4);
        if (rm) {
          ctx.strokeStyle = withAlpha(PALETTE.amberBright, alpha);
          ctx.lineWidth = 1.1;
          ctx.stroke();
        } else {
          ctx.fillStyle = withAlpha(PALETTE.amberBright, alpha);
          ctx.fill();
        }
      }

      // 2. Outer amberMuted notched 8-direction ring (frozen in reducedMotion & reducedStimulus)
      const spinMul = rm || rs ? 0 : 1;
      ctx.save();
      try {
        ctx.rotate(effect.angle + (convergeEase * 1.15 + holdT * 0.12) * spinMul);
        ctx.beginPath();
        ctx.arc(0, 0, outerR, 0, Math.PI * 2);
        ctx.strokeStyle = withAlpha(effect.secondaryColor, alpha * 0.95);
        ctx.lineWidth = 2.4;
        ctx.stroke();

        for (let dirIdx = 0; dirIdx < 8; dirIdx++) {
          const a = (dirIdx / 8) * Math.PI * 2;
          const tickLen = backRow ? (dirIdx % 2 === 0 ? 6 : 4) : dirIdx % 2 === 0 ? 9 : 5;
          ctx.beginPath();
          ctx.moveTo(
            Math.cos(a) * (outerR - tickLen * 0.5),
            Math.sin(a) * (outerR - tickLen * 0.5),
          );
          ctx.lineTo(
            Math.cos(a) * (outerR + tickLen * 0.5),
            Math.sin(a) * (outerR + tickLen * 0.5),
          );
          ctx.strokeStyle = withAlpha(
            dirIdx % 2 === 0 ? PALETTE.amberPrimary : PALETTE.amberMuted,
            alpha,
          );
          ctx.lineWidth = dirIdx % 2 === 0 ? 2 : 1.3;
          ctx.stroke();
        }
      } finally {
        ctx.restore();
      }

      // 3. Inner counter-rotating amberPrimary segmented arc ring (frozen in reducedMotion)
      ctx.save();
      try {
        ctx.rotate(-effect.angle - (convergeEase * 1.75 + holdT * 0.18) * spinMul);
        ctx.strokeStyle = withAlpha(effect.color, alpha * 0.92);
        ctx.lineWidth = 2.2;
        for (let seg = 0; seg < 4; seg++) {
          const startA = (seg / 4) * Math.PI * 2 + 0.16;
          const endA = ((seg + 1) / 4) * Math.PI * 2 - 0.16;
          ctx.beginPath();
          ctx.arc(0, 0, innerR, startA, endA);
          ctx.stroke();
        }
      } finally {
        ctx.restore();
      }

      // 4. Visual progress arc filling clockwise to bindChancePct during lock hold (statically frozen in calm modes)
      const progressSweepRatio =
        (effect.bindChancePct / 100) *
        (calm ? 0.72 : isHold ? 0.35 + 0.65 * easeOutCubic(holdT) : 0.35 * convergeEase);
      if (progressSweepRatio > 0.005) {
        const startAngle = -Math.PI * 0.5;
        const endAngle = startAngle + Math.PI * 2 * progressSweepRatio;
        ctx.beginPath();
        ctx.arc(0, 0, innerR - 6, startAngle, endAngle);
        ctx.strokeStyle = withAlpha(PALETTE.amberBright, alpha);
        ctx.lineWidth = 3;
        ctx.lineCap = 'round';
        ctx.stroke();

        const tipX = Math.cos(endAngle) * (innerR - 6);
        const tipY = Math.sin(endAngle) * (innerR - 6);
        ctx.beginPath();
        traceDiamond(ctx, tipX, tipY, 4.5, 4.5);
        if (rm) {
          ctx.strokeStyle = withAlpha(PALETTE.textPrimary, alpha);
          ctx.lineWidth = 1.1;
          ctx.stroke();
        } else {
          ctx.fillStyle = withAlpha(PALETTE.textPrimary, alpha);
          ctx.fill();
        }
      }
    } finally {
      ctx.restore();
    }
  }

  private drawBindSuccess(
    ctx: CanvasRenderingContext2D,
    effect: StageEffect,
    width: number = VIEWPORT.width,
    height: number = VIEWPORT.height,
  ): void {
    if (
      !Number.isFinite(effect.x) ||
      !Number.isFinite(effect.y) ||
      !Number.isFinite(effect.ageMs) ||
      effect.ageMs < 0 ||
      !Number.isFinite(effect.durationMs) ||
      effect.durationMs <= 0 ||
      !Number.isFinite(effect.scale) ||
      effect.scale <= 0
    ) {
      return;
    }

    const t = clamp(effect.ageMs / effect.durationMs, 0, 1);
    const rm = this.reducedMotion;
    const rs = this.isReducedStimulus();
    const calm = rm || rs;
    const elemOpts = getElementalDrawOptions(rm, rs);
    const alphaScale = rm ? 0.6 : rs ? 0.72 : 1;
    const e = rm ? 0.45 : rs ? 0 : easeOutCubic(t);
    const quadE = rm ? 0.45 : rs ? 0 : easeOutQuad(t);
    const stampIn = clamp(t / 0.25, 0, 1);
    const rawAlpha = t < 0.7 ? 1 : 1 - (t - 0.7) / 0.3;
    const alpha = rawAlpha * alphaScale;
    if (alpha <= 0.01) return;

    const backRow = effect.isBackRow ?? isBackRowX(effect.x);
    const s = effect.scale;
    const seedPhase = Number.isFinite(effect.seedPhase) ? effect.seedPhase : 0;

    // 1. Central carved solid seal flare + radiant concentric resonance shockwaves at targetPos
    const baseAlpha = readBaseAlpha(ctx);
    ctx.save();
    try {
      ctx.translate(effect.x, effect.y);
      writeBaseAlphaSafe(ctx, baseAlpha * alpha);

      // Three concentric jade-and-amber resonance shockwaves (static calm rings in reducedMotion/reducedStimulus,
      // drawn in unscaled world space with strict back-row & front-row HUD clearance caps)
      const outerRingR = Math.min(backRow ? 44 : 68, (backRow ? 26 + 18 * e : 38 + 30 * e) * s);
      const jadeRingR = Math.min(backRow ? 34 : 52, (backRow ? 19 + 15 * quadE : 26 + 26 * quadE) * s);
      const innerRingR = Math.min(backRow ? 26 : 40, (backRow ? 15 + 11 * e : 20 + 20 * e) * s);

      ctx.beginPath();
      ctx.arc(0, 0, outerRingR, 0, Math.PI * 2);
      ctx.strokeStyle = withAlpha(effect.color, 0.88 * (1 - t * 0.52));
      ctx.lineWidth = Math.max(1.2, 3.0 * (1 - t * 0.45));
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(0, 0, jadeRingR, 0, Math.PI * 2);
      ctx.strokeStyle = withAlpha(PALETTE.jadeBright, 0.86 * (1 - t * 0.48));
      ctx.lineWidth = Math.max(1, 2.2 * (1 - t * 0.42));
      ctx.stroke();

      ctx.save();
      let dashed = false;
      try {
        ctx.rotate(calm ? seedPhase : seedPhase + t * 0.9);
        ctx.beginPath();
        ctx.arc(0, 0, innerRingR, 0, Math.PI * 2);
        const innerRingIvory =
          rs || effect.suppressCoreFlare === true ? 0 : resolveIvoryAlpha(0.78 * (1 - t * 0.5), elemOpts);
        ctx.strokeStyle =
          innerRingIvory > 0.005
            ? withAlpha(WARM_IVORY_GLOW, innerRingIvory)
            : withAlpha(PALETTE.amberPrimary, 0.52 * (1 - t * 0.5));
        ctx.lineWidth = 1.4;
        dashed = true;
        setLineDashSafe(ctx, DASH_BIND_SEAL);
        ctx.stroke();
        setLineDashSafe(ctx, DASH_EMPTY);
        dashed = false;
      } finally {
        if (dashed) {
          setLineDashSafe(ctx, DASH_EMPTY);
        }
        ctx.restore();
      }

      // 8-direction radiant ceremonial starburst rays behind seal stamp
      const rayInner = backRow ? 18 : 26;
      const rayCap = backRow ? 42 : 64;
      ctx.lineCap = 'round';
      for (let i = 0; i < 8; i++) {
        const ang = (i / 8) * Math.PI * 2 + seedPhase * 0.25;
        const r0 = Math.min(rayInner, rayInner * s);
        const r1 = Math.min(
          rayCap,
          (backRow
            ? (i % 2 === 0 ? 32 : 25) + 10 * e
            : (i % 2 === 0 ? 48 : 38) + 16 * e) * s,
        );
        ctx.beginPath();
        ctx.moveTo(Math.cos(ang) * r0, Math.sin(ang) * r0);
        ctx.lineTo(Math.cos(ang) * r1, Math.sin(ang) * r1);
        ctx.strokeStyle = withAlpha(
          i % 2 === 0 ? PALETTE.amberBright : PALETTE.jadeBright,
          0.84 * (1 - t * 0.55),
        );
        ctx.lineWidth = i % 2 === 0 ? 2.2 : 1.4;
        ctx.stroke();
      }

      // Carved square seal outer jade-trimmed border + inner amberBright emblem (stroke-only in reducedMotion)
      const stampScale = calm ? 1 : 1.38 - 0.38 * easeOutCubic(stampIn);
      const half = backRow ? 16 : 22;
      const framePad = backRow ? 3 : 4;
      const innerInset = backRow ? 3 : 4;
      const outerDiamondR = backRow ? 7 : 9.5;
      const innerDiamondR = backRow ? 3.5 : 4.5;

      ctx.save();
      try {
        ctx.scale(stampScale, stampScale);

        if (!rm) {
          ctx.fillStyle = withAlpha(PALETTE.inkDeep, 0.88);
          fillRectSafe(ctx, -half - framePad, -half - framePad, (half + framePad) * 2, (half + framePad) * 2);
        }

        ctx.strokeStyle = PALETTE.jadeBright;
        ctx.lineWidth = 1.6;
        strokeRectSafe(ctx, -half - framePad, -half - framePad, (half + framePad) * 2, (half + framePad) * 2);

        if (rm) {
          ctx.strokeStyle = effect.color;
          ctx.lineWidth = 1.6;
          strokeRectSafe(ctx, -half, -half, half * 2, half * 2);
        } else {
          ctx.fillStyle = rs ? withAlpha(effect.color, 0.55) : effect.color;
          fillRectSafe(ctx, -half, -half, half * 2, half * 2);
        }

        ctx.strokeStyle = rm ? PALETTE.amberBright : PALETTE.textOnAmber;
        ctx.lineWidth = rm ? 1.4 : 2;
        strokeRectSafe(
          ctx,
          -half + innerInset,
          -half + innerInset,
          (half - innerInset) * 2,
          (half - innerInset) * 2,
        );

        // Inner carved geometric star-diamond inside the seal stamp (stroke-only in reducedMotion)
        ctx.beginPath();
        traceDiamond(ctx, 0, 0, outerDiamondR, outerDiamondR);
        if (rm) {
          ctx.strokeStyle = PALETTE.amberBright;
          ctx.lineWidth = 1.3;
          ctx.stroke();
        } else {
          ctx.fillStyle = PALETTE.textOnAmber;
          ctx.fill();
        }
        ctx.beginPath();
        traceDiamond(ctx, 0, 0, innerDiamondR, innerDiamondR);
        if (rm) {
          ctx.strokeStyle = PALETTE.jadeBright;
          ctx.lineWidth = 1.1;
          ctx.stroke();
        } else {
          ctx.fillStyle = PALETTE.jadeBright;
          ctx.fill();
        }

        // Full-mode only (+1 ctx.stroke()): engraved jade-amber 4-corner seal-lock registration brackets
        // snapping inward onto the carved seal frame (0 extra fills, 0 #FFF6DF/#FFFFFF, 0 curves, honors suppressCoreFlare)
        if (!calm) {
          const snapT = clamp(t / 0.28, 0, 1);
          const snapE = easeOutCubic(snapT);
          const lockHalf = half + framePad + 3 + (1 - snapE) * (backRow ? 5 : 7);
          const arm = backRow ? 6 : 8;
          const suppressFlare = effect.suppressCoreFlare === true;
          const bracketAlpha = suppressFlare
            ? Math.min(0.45, 0.42 * (1 - t * 0.45))
            : 0.92 * (1 - t * 0.42);
          ctx.lineCap = 'butt';
          ctx.lineJoin = 'miter';
          ctx.strokeStyle = withAlpha(
            suppressFlare ? PALETTE.amberPrimary : PALETTE.amberBright,
            bracketAlpha,
          );
          ctx.lineWidth = backRow ? 1.5 : 1.9;
          ctx.beginPath();
          for (let xi = 0; xi < SIGN_PAIR.length; xi++) {
            const sx = SIGN_PAIR[xi]!;
            for (let yi = 0; yi < SIGN_PAIR.length; yi++) {
              const sy = SIGN_PAIR[yi]!;
              const cx = sx * lockHalf;
              const cy = sy * lockHalf;
              ctx.moveTo(cx - sx * arm, cy);
              ctx.lineTo(cx, cy);
              ctx.lineTo(cx, cy - sy * arm);
            }
          }
          ctx.stroke();
        }
      } finally {
        ctx.restore();
      }
    } finally {
      writeBaseAlphaSafe(ctx, baseAlpha);
      ctx.restore();
    }

    // 2. Arrival triple-ring warm amber & jade ripple at codexButtonPos (synced with arriving shards)
    if (t >= 0.5 && Number.isFinite(effect.auxX) && Number.isFinite(effect.auxY)) {
      const viewW = Number.isFinite(width) && width > 0 ? width : VIEWPORT.width;
      const viewH = Number.isFinite(height) && height > 0 ? height : VIEWPORT.height;
      const arrivalT = clamp((t - 0.5) / 0.5, 0, 1);
      const arrivalAlpha = (1 - arrivalT) * alphaScale;
      const arrivalE = calm ? 0.5 : easeOutCubic(arrivalT);
      const arrivalQuad = calm ? 0.5 : easeOutQuad(arrivalT);
      const edgeClearance = Math.min(
        effect.auxX,
        viewW - effect.auxX,
        effect.auxY,
        viewH - effect.auxY,
      );
      // Leave 2px margin for outer ring half-stroke (lineWidth 2.4 -> 1.2px) so zero stroke clips viewport edges
      const maxArrivalR = edgeClearance - 2;
      if (arrivalAlpha > 0.001 && maxArrivalR > 0) {
        const arrivalScale = Math.min(1, maxArrivalR / 50);
        const r1 = (12 + 38 * arrivalE) * arrivalScale;
        const r2 = (8 + 26 * arrivalE) * arrivalScale;
        const r3 = (5 + 16 * arrivalQuad) * arrivalScale;

        ctx.save();
        try {
          ctx.translate(effect.auxX, effect.auxY);
          writeBaseAlphaSafe(ctx, baseAlpha * arrivalAlpha);

          ctx.beginPath();
          ctx.arc(0, 0, r1, 0, Math.PI * 2);
          ctx.strokeStyle = withAlpha(PALETTE.amberPrimary, 0.92);
          ctx.lineWidth = 2.4;
          ctx.stroke();

          ctx.beginPath();
          ctx.arc(0, 0, r2, 0, Math.PI * 2);
          ctx.strokeStyle = PALETTE.amberBright;
          ctx.lineWidth = 1.8;
          ctx.stroke();

          ctx.beginPath();
          ctx.arc(0, 0, r3, 0, Math.PI * 2);
          ctx.strokeStyle = withAlpha(PALETTE.jadeBright, 0.92);
          ctx.lineWidth = 1.4;
          ctx.stroke();
        } finally {
          writeBaseAlphaSafe(ctx, baseAlpha);
          ctx.restore();
        }
      }
    }
  }

  private drawBindFailRage(ctx: CanvasRenderingContext2D, effect: StageEffect): void {
    const t = clamp(effect.ageMs / effect.durationMs, 0, 1);
    const rm = this.reducedMotion;
    const rs = !rm && this.isReducedStimulus();
    const calm = rm || rs;
    const e = calm ? 0.35 : easeOutCubic(t);
    const alphaScale = rm ? 0.58 : rs ? 0.72 : 1;
    const alpha = (1 - easeInOutQuad(t)) * alphaScale;
    if (alpha <= 0.01) return;

    ctx.save();
    try {
      ctx.translate(effect.x, effect.y);

      // 1. Three jagged fractured bronze/coral arcs (statically frozen in calm modes, row-bounded)
      const backRow = effect.isBackRow ?? isBackRowX(effect.x);
      const baseR = backRow ? 26 : 42;
      const toothOut = backRow ? 4 : 6;
      for (let i = 0; i < 3; i++) {
        const centerAngle = effect.angle + (i * Math.PI * 2) / 3;
        const flyDist = backRow ? (calm ? 5 : 14 * e) : calm ? 8 : 20 * e;
        const spin = calm ? 0 : (i % 2 === 0 ? 1 : -1) * 0.45 * e;
        const ox = Math.cos(centerAngle) * flyDist;
        const oy = Math.sin(centerAngle) * flyDist;

        ctx.save();
        try {
          ctx.translate(ox, oy);
          ctx.rotate(spin);

          const startA = centerAngle - 0.56;
          const endA = centerAngle + 0.56;
          ctx.strokeStyle = withAlpha(i === 1 ? effect.secondaryColor : effect.color, alpha);
          ctx.lineWidth = backRow ? 2.6 : 3.2;
          ctx.lineCap = 'butt';
          ctx.beginPath();
          ctx.arc(0, 0, baseR, startA, endA);
          ctx.stroke();

          // Jagged fracture teeth at both broken ends of the arc (zero per-frame array allocation)
          ctx.strokeStyle = withAlpha(PALETTE.amberPrimary, alpha * 0.85);
          ctx.lineWidth = backRow ? 1.6 : 2;
          for (let endIdx = 0; endIdx < 2; endIdx += 1) {
            const tipA = endIdx === 0 ? startA : endA;
            const nx = Math.cos(tipA);
            const ny = Math.sin(tipA);
            const tx = nx * baseR;
            const ty = ny * baseR;
            ctx.beginPath();
            ctx.moveTo(tx - nx * toothOut, ty - ny * toothOut);
            ctx.lineTo(tx + nx * toothOut, ty + ny * toothOut);
            ctx.stroke();
          }
        } finally {
          ctx.restore();
        }
      }

      // 2. Rising sharp rage fangs above target (enraged failure only; statically frozen in calm modes, row-bounded)
      if (effect.isHeavy === true) {
        const riseY = backRow ? (calm ? -22 : -18 - 10 * e) : calm ? -34 : -28 - 20 * e;
        for (let i = 0; i < RAGE_FANG_OFFSETS.length; i++) {
          const fx = (RAGE_FANG_OFFSETS[i] ?? 0) * (backRow ? 0.78 : 1);
          const fangH = backRow ? (i === 1 ? 11 : 8) : i === 1 ? 16 : 12;
          const fangW = backRow ? (i === 1 ? 5.2 : 4.2) : i === 1 ? 7 : 5.5;
          const fy = riseY - (i === 1 ? (backRow ? 3 : 5) : 0);

          ctx.beginPath();
          ctx.moveTo(fx, fy - fangH);
          ctx.lineTo(fx + fangW, fy + 2);
          ctx.lineTo(fx, fy - 4);
          ctx.lineTo(fx - fangW, fy + 2);
          ctx.closePath();
          if (!rm) {
            ctx.fillStyle = withAlpha(i === 1 ? effect.color : effect.secondaryColor, alpha);
            ctx.fill();
          }
          ctx.strokeStyle = withAlpha(
            rm ? (i === 1 ? effect.color : effect.secondaryColor) : PALETTE.inkDeep,
            alpha * 0.9,
          );
          ctx.lineWidth = 1.2;
          ctx.stroke();
        }
      }
    } finally {
      ctx.restore();
    }
  }

  private drawBossIntro(
    ctx: CanvasRenderingContext2D,
    effect: StageEffect,
    width: number,
    height: number,
  ): void {
    const age = effect.ageMs;
    const total = effect.durationMs;

    // 0..350ms ramp vignette to 0.72; 350..950ms hold; 950..1450ms fade cleanly
    let vignetteAlpha = 0;
    if (age < BOSS_VIGNETTE_IN_MS) {
      vignetteAlpha = 0.72 * easeOutCubic(age / BOSS_VIGNETTE_IN_MS);
    } else if (age < BOSS_HOLD_END_MS) {
      vignetteAlpha = 0.72;
    } else {
      const fadeOutT = clamp((age - BOSS_HOLD_END_MS) / Math.max(1, total - BOSS_HOLD_END_MS), 0, 1);
      vignetteAlpha = 0.72 * (1 - easeInOutQuad(fadeOutT));
    }

    if (vignetteAlpha > 0.005) {
      const vignetteBaseAlpha = readBaseAlpha(ctx);
      ctx.save();
      try {
        let drewCached = false;
        let canUseDocCanvas = false;
        try {
          canUseDocCanvas =
            typeof document === 'object' &&
            document !== null &&
            typeof document.createElement === 'function' &&
            typeof ctx.drawImage === 'function';
        } catch {
          canUseDocCanvas = false;
        }
        if (canUseDocCanvas) {
          const vignetteW = Math.min(MAX_BOSS_VIGNETTE_DIMENSION, Math.max(1, Math.floor(width)));
          const vignetteH = Math.min(MAX_BOSS_VIGNETTE_DIMENSION, Math.max(1, Math.floor(height)));
          this.ensureBossVignetteCache(vignetteW, vignetteH);
          if (
            this.bossVignetteCache !== null &&
            this.bossVignetteCache.w === vignetteW &&
            this.bossVignetteCache.h === vignetteH
          ) {
            const cachedVignette = this.bossVignetteCache;
            writeBaseAlphaSafe(ctx, vignetteBaseAlpha * clamp(vignetteAlpha / 0.72, 0, 1));
            try {
              if (vignetteW === width && vignetteH === height) {
                ctx.drawImage(cachedVignette.canvas, 0, 0);
              } else {
                ctx.drawImage(cachedVignette.canvas, 0, 0, width, height);
              }
              this.vignetteOffscreenFailures = 0;
              drewCached = true;
            } catch {
              if (this.bossVignetteCache === cachedVignette) {
                this.bossVignetteCache = null;
              }
              this.recordVignetteOffscreenFailure(false);
              zeroCanvasSafe(cachedVignette.canvas);
              writeBaseAlphaSafe(ctx, vignetteBaseAlpha);
              drewCached = false;
            }
          }
        }
        if (!drewCached) {
          let grad: CanvasGradient | null = null;
          try {
            const createGrad = ctx.createRadialGradient;
            if (typeof createGrad === 'function') {
              const cx = width * 0.5;
              const cy = height * 0.5;
              const innerR = Math.min(width, height) * 0.24;
              const outerR = Math.hypot(cx, cy);
              const candidate = createGrad.call(ctx, cx, cy, innerR, cx, cy, outerR) as
                | CanvasGradient
                | null
                | undefined;
              if (candidate != null) {
                const addStop = candidate.addColorStop;
                if (typeof addStop === 'function') {
                  addStop.call(candidate, 0, withAlpha(PALETTE.bgAbyss, 0));
                  addStop.call(candidate, 1, withAlpha(PALETTE.bgAbyss, vignetteAlpha));
                  grad = candidate;
                }
              }
            }
          } catch {
            grad = null;
          }
          ctx.fillStyle = grad ?? withAlpha(PALETTE.bgAbyss, vignetteAlpha * 0.55);
          fillRectSafe(ctx, 0, 0, width, height);
        }
      } finally {
        writeBaseAlphaSafe(ctx, vignetteBaseAlpha);
        ctx.restore();
      }
    }

    // Horizontal ink band & ceremonial seal title (350..1450ms)
    if (age < BOSS_VIGNETTE_IN_MS) {
      return;
    }

    const calm = this.isReducedStimulus();
    let bandAlpha = 1;
    let unfold = 1;
    if (age < BOSS_VIGNETTE_IN_MS + 140) {
      const inT = clamp((age - BOSS_VIGNETTE_IN_MS) / 140, 0, 1);
      const easeIn = easeOutCubic(inT);
      unfold = calm ? 1 : easeIn;
      bandAlpha = easeIn;
    } else if (age >= BOSS_HOLD_END_MS) {
      const outT = clamp((age - BOSS_HOLD_END_MS) / Math.max(1, total - BOSS_HOLD_END_MS), 0, 1);
      bandAlpha = 1 - easeInOutQuad(outT);
    }

    if (bandAlpha <= 0.01) {
      return;
    }

    const bandHeight = Math.min(116, Math.max(96, Math.round(height * 0.165)));
    const bandCenterY = Math.round(height * 0.44);
    const bandTop = Math.round(bandCenterY - bandHeight * 0.5);
    const bandWidth = width * unfold;
    const bandLeft = (width - bandWidth) * 0.5;

    const bandBaseAlpha = readBaseAlpha(ctx);
    ctx.save();
    try {
      writeBaseAlphaSafe(ctx, bandBaseAlpha * bandAlpha);

      // 86% bgAbyss ink band
      ctx.fillStyle = withAlpha(PALETTE.bgAbyss, 0.86);
      fillRectSafe(ctx, bandLeft, bandTop, bandWidth, bandHeight);

      // Crisp 1px amberPrimary top & bottom hairlines
      ctx.fillStyle = PALETTE.amberPrimary;
      fillRectSafe(ctx, bandLeft, bandTop, bandWidth, 1);
      fillRectSafe(ctx, bandLeft, bandTop + bandHeight - 1, bandWidth, 1);

      // Clip watermark, seal badge, and boss title cleanly inside the unfolding ink band
      try {
        const beginPath = ctx.beginPath;
        const rect = ctx.rect;
        const clip = ctx.clip;
        if (
          typeof beginPath === 'function' &&
          typeof rect === 'function' &&
          typeof clip === 'function'
        ) {
          beginPath.call(ctx);
          rect.call(ctx, bandLeft, bandTop, bandWidth, bandHeight);
          (clip as CanvasNoArgVoidFn).call(ctx);
        }
      } catch {
        // Degrade cleanly on throwing/restricted Canvas2D rect/clip getters or calls.
      }

      // Faint bronze-amber astrolabe watermark behind title
      const cx = width * 0.5;
      const astrolabeBegin = readCtxMethodSafe(ctx, 'beginPath');
      const astrolabeArc = astrolabeBegin !== null ? readCtxMethodSafe(ctx, 'arc') : null;
      const astrolabeStroke = astrolabeArc !== null ? readCtxMethodSafe(ctx, 'stroke') : null;
      if (astrolabeBegin !== null && astrolabeArc !== null && astrolabeStroke !== null) {
        ctx.save();
        try {
          ctx.translate(cx, bandCenterY);
          ctx.rotate(calm ? effect.seedPhase : effect.seedPhase + (age / 1000) * 0.25);
          ctx.strokeStyle = withAlpha(PALETTE.amberMuted, 0.32);
          ctx.lineWidth = 1.2;
          astrolabeBegin.call(ctx);
          astrolabeArc.call(ctx, 0, 0, bandHeight * 0.44, 0, Math.PI * 2);
          (astrolabeStroke as CanvasNoArgVoidFn).call(ctx);
        } finally {
          ctx.restore();
        }
      }

      // Ceremonial dangerCoral seal badge ("镇庭首领") above/aligned with title
      const badgeFontSize = safeFontSize(14);
      const badgeText = '镇庭首领';
      const badgeFont = BOSS_BADGE_FONT;
      const badgeFontApplied = applyFontSafe(ctx, badgeFont);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const ctxToken = getVfxContextToken(ctx);
      let badgeTextW = effect.cachedBadgeWidth;
      if (
        badgeTextW === undefined ||
        ctxToken === 0 ||
        effect.cachedBadgeFont !== badgeFont ||
        effect.cachedBadgeCtxToken !== ctxToken
      ) {
        const measuredBadgeW = badgeFontApplied ? measureTextWidthExact(ctx, badgeText, badgeFont) : null;
        if (measuredBadgeW !== null) {
          badgeTextW = measuredBadgeW;
          if (ctxToken !== 0) {
            effect.cachedBadgeWidth = measuredBadgeW;
            effect.cachedBadgeFont = badgeFont;
            effect.cachedBadgeCtxToken = ctxToken;
          } else {
            effect.cachedBadgeWidth = undefined;
            effect.cachedBadgeFont = undefined;
            effect.cachedBadgeCtxToken = undefined;
          }
        } else {
          badgeTextW = estimateTextWidthFallback(badgeText, badgeFontSize);
          effect.cachedBadgeWidth = undefined;
          effect.cachedBadgeFont = undefined;
          effect.cachedBadgeCtxToken = undefined;
        }
      }
      const badgeW = Math.max(82, Math.round(badgeTextW + 22));
      const badgeH = 24;
      const badgeY = bandTop + 24;
      const badgeLeft = Math.round(cx - badgeW * 0.5);

      ctx.fillStyle = PALETTE.dangerCoral;
      fillRectSafe(ctx, badgeLeft, Math.round(badgeY - badgeH * 0.5), badgeW, badgeH);
      ctx.strokeStyle = PALETTE.amberBright;
      ctx.lineWidth = 1;
      strokeRectSafe(
        ctx,
        badgeLeft - 2,
        Math.round(badgeY - badgeH * 0.5) - 2,
        badgeW + 4,
        badgeH + 4,
      );

      ctx.fillStyle = PALETTE.textOnAmber;
      const badgeFillText = readCtxMethodSafe(ctx, 'fillText');
      if (badgeFillText !== null) {
        badgeFillText.call(ctx, badgeText, cx, badgeY + 0.5);
      }

      // 32px serif boss title (`event.label`)
      applyFontSafe(ctx, BOSS_TITLE_FONT);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const titleY = bandTop + bandHeight - 32;
      const maxTitleW = Math.max(40, width - VIEWPORT.safePadding * 2);
      drawOutlinedText(ctx, effect.label, cx, titleY, PALETTE.textPrimary, 4.5, maxTitleW);
    } finally {
      writeBaseAlphaSafe(ctx, bandBaseAlpha);
      ctx.restore();
    }
  }

  private drawCallout(
    ctx: CanvasRenderingContext2D,
    callout: FloatingCallout,
    width: number,
    height: number,
    batch: CalloutDrawBatch,
  ): void {
    const age = callout.ageMs;
    const total = callout.durationMs;
    if (
      !Number.isFinite(age) ||
      !Number.isFinite(total) ||
      total <= 0 ||
      !Number.isFinite(callout.x) ||
      !Number.isFinite(callout.y) ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width <= 0 ||
      height <= 0 ||
      age < 0 ||
      age + TIME_EPSILON_MS >= total
    ) {
      return;
    }
    callout.hasRendered = true;

    const isMinor = callout.tier === 'minor';
    const isLevelUpMinor = isMinor && callout.isLevelUp === true;
    const isSubtleMinor = isMinor && !isLevelUpMinor;
    const isEchoDamage = !isMinor && callout.damageKind === 'echo';
    const isClimaxPop =
      callout.category === 'break' ||
      callout.damageKind === 'crit' ||
      callout.tacticalHighlight != null ||
      callout.fontSize >= 28;
    const isAdvantagePop =
      !isClimaxPop &&
      (callout.effectiveness === 'advantage' || callout.fontSize >= 24);
    const fadeStart = computeCalloutFadeStartMs(total, isMinor && this.calloutClarity);
    const yOffset = this.computeCalloutOffsetY(age, total);
    let scale = 1;
    let alpha = 1;

    if (this.isReducedStimulus()) {
      // Gentle fade-in-place without bouncy overshoot or vertical hop (80ms ramp so hit frames read crisply)
      if (age < 80) {
        alpha = clamp(age / 80, 0, 1);
      } else if (age > fadeStart) {
        alpha = 1 - clamp((age - fadeStart) / Math.max(1, total - fadeStart), 0, 1);
      }
      scale = 1;
    } else if (isMinor) {
      // Minor stack ticks: gentle 0.9 -> 1.0 scale-in without bouncy 1.12 overshoot
      if (age < 120) {
        scale = 0.9 + 0.1 * easeOutCubic(age / 120);
        alpha = 1;
      } else if (age < fadeStart) {
        scale = 1;
        alpha = 1;
      } else {
        const outT = clamp((age - fadeStart) / Math.max(1, total - fadeStart), 0, 1);
        scale = 1;
        alpha = 1 - easeInOutCubic(outT);
      }
    } else if (isClimaxPop) {
      // Major climax callouts (crit 30px / shield break 26px): snappy elastic pop-scale 0.78 -> 1.48 -> 0.96 -> 1.0
      if (age < 150) {
        alpha = 1;
        if (age < 55) {
          scale = 0.78 + 0.7 * easeOutCubic(age / 55);
        } else if (age < 110) {
          scale = 1.48 - 0.52 * easeOutCubic((age - 55) / 55);
        } else {
          scale = 0.96 + 0.04 * easeOutQuad((age - 110) / 40);
        }
      } else if (age < fadeStart) {
        scale = 1;
        alpha = 1;
      } else {
        const outT = clamp((age - fadeStart) / Math.max(1, total - fadeStart), 0, 1);
        scale = 1;
        alpha = 1 - easeInOutCubic(outT);
      }
    } else if (isAdvantagePop) {
      // Advantage callouts (26px 克▲): crisp elastic pop-scale 0.82 -> 1.28 -> 0.98 -> 1.0 (distinct from crit 1.48x)
      if (age < 145) {
        alpha = 1;
        if (age < 55) {
          scale = 0.82 + 0.46 * easeOutCubic(age / 55);
        } else if (age < 110) {
          scale = 1.28 - 0.3 * easeOutCubic((age - 55) / 55);
        } else {
          scale = 0.98 + 0.02 * easeOutQuad((age - 110) / 35);
        }
      } else if (age < fadeStart) {
        scale = 1;
        alpha = 1;
      } else {
        const outT = clamp((age - fadeStart) / Math.max(1, total - fadeStart), 0, 1);
        scale = 1;
        alpha = 1 - easeInOutCubic(outT);
      }
    } else {
      // 0..120ms: scale 0.8 -> 1.12 -> 1.0 & crisp quintic rise -36px at full contrast from frame 0
      if (age < 120) {
        const t = age / 120;
        alpha = 1;
        if (t < 0.56) {
          scale = 0.8 + 0.32 * easeOutCubic(t / 0.56);
        } else {
          scale = 1.12 - 0.12 * easeOutQuint((t - 0.56) / 0.44);
        }
      } else if (age < fadeStart) {
        scale = 1;
        alpha = 1;
      } else {
        const outT = clamp((age - fadeStart) / Math.max(1, total - fadeStart), 0, 1);
        scale = 1;
        alpha = 1 - easeInOutCubic(outT);
      }
    }

    if (isSubtleMinor) {
      alpha *= this.calloutClarity ? CLARITY_MINOR_ALPHA_MUL : 0.90;
    }

    const minVisibleAlpha = isSubtleMinor && this.calloutClarity ? 0.08 : 0.01;
    if (alpha <= minVisibleAlpha) {
      return;
    }

    const fontSize = safeFontSize(callout.fontSize);
    const strokeWidth = isLevelUpMinor
      ? Math.max(3.4, fontSize * 0.24)
      : isMinor
        ? this.calloutClarity
          ? 2.0
          : Math.max(2.6, fontSize * 0.19)
        : isEchoDamage
          ? Math.max(5.4, fontSize * 0.26)
          : Math.max(4.4, fontSize * 0.24);
    const font = callout.font;

    const baseAlpha = batch.baseAlpha;
    const composedAlpha = clamp(baseAlpha * alpha, 0, 1);

    let restoredFallbackSave = false;
    if (batch.useTransformReset && batch.drawnCount > 0) {
      try {
        batch.setTransform?.call(
          ctx,
          batch.baseA,
          batch.baseB,
          batch.baseC,
          batch.baseD,
          batch.baseE,
          batch.baseF,
        );
      } catch {
        batch.useTransformReset = false;
        batch.setTransform = null;
        ctx.restore();
        batch.outerSaveRestored = true;
        ctx.save();
        batch.outerSaveRestored = false;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        batch.activeFont = null;
        batch.activeFontApplied = false;
        batch.activeGlobalAlpha = Number.NaN;
        restoredFallbackSave = true;
      }
    }
    if (batch.drawnCount === 0) {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
    }
    let fontApplied = batch.activeFont === font && batch.activeFontApplied;
    if (batch.activeFont !== font) {
      fontApplied = applyFontSafe(ctx, font);
      batch.activeFont = font;
      batch.activeFontApplied = fontApplied;
    }
    if (restoredFallbackSave) {
      ctx.save();
    }
    try {
      if (batch.useTransformReset) {
        if (batch.activeGlobalAlpha !== composedAlpha) {
          writeBaseAlphaSafe(ctx, composedAlpha);
          batch.activeGlobalAlpha = composedAlpha;
        }
      } else {
        writeBaseAlphaSafe(ctx, composedAlpha);
      }
      batch.drawnCount += 1;

      const ctxToken = batch.ctxToken;
      let textW = callout.cachedTextWidth;
      if (
        textW === undefined ||
        ctxToken === 0 ||
        callout.cachedText !== callout.text ||
        callout.cachedFont !== font ||
        callout.cachedCtxToken !== ctxToken
      ) {
        const measuredTextW = fontApplied ? measureTextWidthExact(ctx, callout.text, font) : null;
        if (measuredTextW !== null) {
          textW = measuredTextW;
          if (ctxToken !== 0) {
            callout.cachedTextWidth = measuredTextW;
            callout.cachedText = callout.text;
            callout.cachedFont = font;
            callout.cachedCtxToken = ctxToken;
          } else {
            callout.cachedTextWidth = undefined;
            callout.cachedText = undefined;
            callout.cachedFont = undefined;
            callout.cachedCtxToken = undefined;
          }
        } else {
          textW = estimateTextWidthFallback(callout.text, fontSize);
          callout.cachedTextWidth = undefined;
          callout.cachedText = undefined;
          callout.cachedFont = undefined;
          callout.cachedCtxToken = undefined;
        }
      }
      const padX = 18;
      const calloutElement: ElementId | null = isValidElementId(callout.element)
        ? callout.element
        : null;
      const emblemSize = calloutElement !== null ? Math.max(16, Math.round(fontSize * 0.78)) : 0;
      const gap = calloutElement !== null ? 6 : 0;
      const safeTextW = Number.isFinite(textW) && textW > 0 ? textW : 0;
      const pillPadX = isMinor ? 5 : 8;
      const pillPadY = isMinor ? 3 : 4.5;
      const pillRimW = isMinor ? 1.0 : isEchoDamage ? 1.4 : 1.1;
      const pillInnerW = calloutElement !== null ? emblemSize + gap + safeTextW : safeTextW;
      const contentW = callout.banner
        ? textW + padX * 2
        : pillInnerW + Math.max(strokeWidth, pillPadX * 2 + pillRimW);
      const contentH = callout.banner
        ? fontSize + 14
        : Math.max(fontSize, emblemSize) + Math.max(strokeWidth, pillPadY * 2 + pillRimW);
      const halfW = contentW * 0.5 * scale;
      const halfH = contentH * 0.5 * scale;

      const safePad = VIEWPORT.safePadding;
      const minX = safePad + halfW;
      const maxX = width - safePad - halfW;
      const drawX = minX <= maxX ? clamp(callout.x, minX, maxX) : width * 0.5;
      const minY = safePad + halfH;
      const maxY = height - safePad - halfH;
      const drawY = minY <= maxY ? clamp(callout.y + yOffset, minY, maxY) : height * 0.5;

      ctx.translate(drawX, drawY);
      ctx.scale(scale, scale);

      if (callout.banner) {
        const boxW = textW + padX * 2;
        const boxH = fontSize + 14;
        ctx.fillStyle = CALLOUT_BANNER_BG_FILL;
        fillRectSafe(ctx, -boxW * 0.5, -boxH * 0.5, boxW, boxH);
        ctx.fillStyle = PALETTE.amberPrimary;
        fillRectSafe(ctx, -boxW * 0.5, -boxH * 0.5, boxW, 1);
        fillRectSafe(ctx, -boxW * 0.5, boxH * 0.5 - 1, boxW, 1);
      } else {
        const pillHalfW = pillInnerW * 0.5 + pillPadX;
        const pillHalfH = Math.max(fontSize, emblemSize) * 0.5 + pillPadY;
        const pillChamfer = isMinor ? 3 : 4;
        const pillBegin = readCtxMethodSafe(ctx, 'beginPath');
        const pillMove = pillBegin !== null ? readCtxMethodSafe(ctx, 'moveTo') : null;
        const pillLine = pillMove !== null ? readCtxMethodSafe(ctx, 'lineTo') : null;
        const pillClose = pillLine !== null ? readCtxMethodSafe(ctx, 'closePath') : null;
        const pillFill = pillClose !== null ? readCtxMethodSafe(ctx, 'fill') : null;

        if (isSubtleMinor) {
          // Boost dark-abyss contrast bed behind minor clarity tags while keeping locked text alpha intact
          const subtleBedAlpha = clamp(baseAlpha * clamp(alpha * 1.62, 0, 0.94), 0, 1);
          writeBaseAlphaSafe(ctx, subtleBedAlpha);
          if (batch.useTransformReset) {
            batch.activeGlobalAlpha = subtleBedAlpha;
          }
        }
        ctx.fillStyle = isLevelUpMinor
          ? CALLOUT_PILL_BG_LEVELUP_FILL
          : isEchoDamage
            ? CALLOUT_PILL_BG_ECHO_FILL
            : isMinor
              ? CALLOUT_PILL_BG_MINOR_FILL
              : CALLOUT_PILL_BG_MAJOR_FILL;
        if (
          pillBegin !== null &&
          pillMove !== null &&
          pillLine !== null &&
          pillClose !== null &&
          pillFill !== null
        ) {
          traceChamferedRect(
            ctx,
            pillHalfW,
            pillHalfH,
            pillChamfer,
            pillBegin,
            pillMove,
            pillLine,
            pillClose,
          );
          (pillFill as CanvasNoArgVoidFn).call(ctx);
          const pillStroke = readCtxMethodSafe(ctx, 'stroke');
          if (pillStroke !== null) {
            let rimStroke: string;
            if (isLevelUpMinor) {
              rimStroke = CALLOUT_LEVELUP_RIM_STROKE;
            } else if (isEchoDamage) {
              rimStroke = CALLOUT_ECHO_RIM_STROKE;
            } else if (isMinor) {
              rimStroke = CALLOUT_MINOR_RIM_STROKE;
            } else if (callout.effectiveness === 'disadvantage') {
              rimStroke = isClimaxPop || isAdvantagePop ? CALLOUT_DISADV_CLIMAX_RIM_STROKE : CALLOUT_DISADV_RIM_STROKE;
            } else {
              const rimColor = callout.color;
              const rimAlpha = isClimaxPop || isAdvantagePop ? 0.48 : 0.34;
              if (callout.cachedRimStroke !== undefined && callout.cachedRimColor === rimColor && callout.cachedRimAlpha === rimAlpha) {
                rimStroke = callout.cachedRimStroke;
              } else {
                rimStroke = withAlpha(rimColor, rimAlpha);
                callout.cachedRimStroke = rimStroke;
                callout.cachedRimColor = rimColor;
                callout.cachedRimAlpha = rimAlpha;
              }
            }
            if (batch.useTransformReset && batch.drawnCount > 1) {
              ctx.lineCap = batch.baseLineCap;
              ctx.miterLimit = batch.baseMiterLimit;
            }
            ctx.lineJoin = 'miter';
            ctx.strokeStyle = rimStroke;
            ctx.lineWidth = pillRimW;
            (pillStroke as CanvasNoArgVoidFn).call(ctx);
            if (isMinor || isEchoDamage) {
              const insetX = Math.max(0, pillHalfW - pillChamfer);
              const insetY = Math.max(0, pillHalfH - 0.5);
              let accentStroke: string;
              if (isLevelUpMinor) {
                accentStroke = CALLOUT_LEVELUP_ACCENT_STROKE;
              } else if (isEchoDamage) {
                accentStroke = CALLOUT_ECHO_ACCENT_STROKE;
              } else {
                let minorAccentStroke = callout.cachedMinorAccentStroke;
                if (minorAccentStroke === undefined || callout.cachedMinorAccentColor !== callout.color) {
                  minorAccentStroke = withAlpha(callout.color, 0.64);
                  callout.cachedMinorAccentStroke = minorAccentStroke;
                  callout.cachedMinorAccentColor = callout.color;
                }
                accentStroke = minorAccentStroke;
              }
              ctx.lineCap = 'butt';
              pillBegin.call(ctx);
              pillMove.call(ctx, -insetX, -insetY);
              pillLine.call(ctx, insetX, -insetY);
              pillMove.call(ctx, -insetX, insetY);
              pillLine.call(ctx, insetX, insetY);
              ctx.strokeStyle = accentStroke;
              ctx.lineWidth = pillRimW;
              (pillStroke as CanvasNoArgVoidFn).call(ctx);
            }
          }
        } else {
          const pillFillRect = readCtxMethodSafe(ctx, 'fillRect');
          if (pillFillRect !== null) {
            pillFillRect.call(ctx, -pillHalfW, -pillHalfH, pillHalfW * 2, pillHalfH * 2);
          }
        }
        if (isSubtleMinor) {
          writeBaseAlphaSafe(ctx, composedAlpha);
          if (batch.useTransformReset) {
            batch.activeGlobalAlpha = composedAlpha;
          }
        }
      }

      const maxTextW = Math.max(32, width - safePad * 2 - (callout.banner ? padX * 2 : 0));
      // Under calloutClarity (locked 0.56 alpha), subtle-minor status tags use moonlit textPrimary
      // for WCAG 2.1 AA (>= 4.5:1) over the dark abyss pill while twin inset rails retain semantic hues.
      const textFillColor =
        this.calloutClarity && isSubtleMinor ? PALETTE.textPrimary : callout.color;

      if (calloutElement !== null) {
        const totalW = emblemSize + gap + textW;
        const emblemX = -totalW * 0.5 + emblemSize * 0.5;
        const textCenterX = emblemX + emblemSize * 0.5 + gap + textW * 0.5;

        // Dark ink backing circle so 1-bit WuXing emblem pops cleanly over bright facets
        const emblemBegin = readCtxMethodSafe(ctx, 'beginPath');
        const emblemArc = emblemBegin !== null ? readCtxMethodSafe(ctx, 'arc') : null;
        const emblemFill = emblemArc !== null ? readCtxMethodSafe(ctx, 'fill') : null;
        if (emblemBegin !== null && emblemArc !== null && emblemFill !== null) {
          emblemBegin.call(ctx);
          emblemArc.call(ctx, emblemX, 0, emblemSize * 0.56, 0, Math.PI * 2);
          ctx.fillStyle = CALLOUT_EMBLEM_BACKING_FILL;
          (emblemFill as CanvasNoArgVoidFn).call(ctx);
        }

        drawElementEmblem(
          ctx,
          calloutElement,
          emblemX,
          0,
          emblemSize,
          CALLOUT_ELEMENT_EMBLEM_OPTS[calloutElement],
        );

        drawOutlinedText(ctx, callout.text, textCenterX, 0, textFillColor, strokeWidth, maxTextW);
      } else {
        drawOutlinedText(ctx, callout.text, 0, 0, textFillColor, strokeWidth, maxTextW);
      }
    } finally {
      if (restoredFallbackSave) {
        writeBaseAlphaSafe(ctx, batch.baseAlpha);
        ctx.restore();
      }
    }
  }
}
