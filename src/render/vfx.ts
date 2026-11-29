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
import { drawElementEmblem } from './emblems';
import { ELEMENT_COLORS, PALETTE, withAlpha, type ElementId } from './palette';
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

export interface VfxTriggerContext {
  readonly sourcePos?: Point2D;
  readonly targetPos?: Point2D;
  readonly element?: ElementId;
  readonly codexButtonPos?: Point2D;
  /** Optional binding chance [0..100] purely for ring arc progress visuals during bind_attempt. */
  readonly bindChancePct?: number;
  /** Optional presentation beat delay (ms) so player strike & enemy counter-attack never cancel out. */
  readonly delayMs?: number;
}

export interface VfxDirectorOptions {
  readonly reducedMotion?: boolean;
  readonly maxParticles?: number; // default 80
}

export const VFX_TIMING_MS = {
  hitFlash: 33,
  hitstopLight: 45,
  hitstopCrit: 75,
  hitstopBreak: 95,
  calloutTotal: 720,
  bindAttemptTotal: 720,
  bindSuccessTotal: 430,
  bindFailTotal: 400,
  bossIntroTotal: 1450,
} as const;

const HARD_MAX_PARTICLES = 80;
const TIME_EPSILON_MS = 0.0001;
const REDUCED_MOTION_SHAKE_FACTOR = 0;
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

const BIND_CONVERGE_MS = 420;
const BIND_DISSOLVE_HOLD_TOTAL_MS = 880;
const DEFEAT_COLLAPSE_MS = 380;
const DEFEAT_HOLD_TOTAL_MS = 900;
const LUNGE_OUT_MS = 80;
const LUNGE_RETURN_MS = 140;
const LUNGE_TOTAL_MS = LUNGE_OUT_MS + LUNGE_RETURN_MS;
const RECOIL_TOTAL_MS = 160;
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
const STACK_DELTA_CALLOUT_RE = /^(印|鸣|蚀|弱|烬)(\s*)\+(\d+)$/;
const CALLOUT_HAS_DIGIT_RE = /\d/;

type ParticleKind =
  | 'diamond'
  | 'ink_drop'
  | 'shard'
  | 'hex_shard'
  | 'codex_shard'
  | 'converge_spark';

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
}

type StageEffectKind =
  | 'strike_arc'
  | 'miss_ghost'
  | 'frost_ring'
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
  | 'boss_intro';

interface StageEffect {
  kind: StageEffectKind;
  ageMs: number;
  durationMs: number;
  freezeDuringHitstop: boolean;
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
  label: string;
  isHeavy: boolean;
}

type CalloutTier = 'major' | 'minor';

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
  color: string;
  element: ElementId | null;
  banner: boolean;
  targetId: string | null;
  tier: CalloutTier;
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
}

interface UnitHitFlash {
  unitId: string;
  ageMs: number;
  durationMs: number;
}

interface PendingHitstop {
  delayRemainingMs: number;
  readonly durationMs: number;
}

function assertNever(_value: never): void {
  void _value;
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function isFinitePoint(point: Point2D | undefined): point is Point2D {
  return (
    point !== undefined &&
    Number.isFinite(point.x) &&
    Number.isFinite(point.y)
  );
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
  };
}

function resolveParticleCapacity(requested: number | undefined): number {
  if (requested === undefined || !Number.isFinite(requested)) {
    return HARD_MAX_PARTICLES;
  }
  return clamp(Math.floor(requested), 0, HARD_MAX_PARTICLES);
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

function computeCalloutFadeStartMs(totalMs: number): number {
  const fadeDurationMs = Math.min(200, Math.round(totalMs * 0.32));
  return Math.max(0, totalMs - fadeDurationMs);
}

function traceDiamond(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  halfW: number,
  halfH: number,
): void {
  ctx.moveTo(cx, cy - halfH);
  ctx.lineTo(cx + halfW, cy);
  ctx.lineTo(cx, cy + halfH);
  ctx.lineTo(cx - halfW, cy);
  ctx.closePath();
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

function traceEllipseSafe(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
): void {
  const safeRx = Math.max(0.001, rx);
  const safeRy = Math.max(0.001, ry);
  if (typeof ctx.ellipse === 'function') {
    ctx.ellipse(cx, cy, safeRx, safeRy, 0, 0, Math.PI * 2);
    return;
  }
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(1, safeRy / safeRx);
  ctx.arc(0, 0, safeRx, 0, Math.PI * 2);
  ctx.restore();
}

function setLineDashSafe(ctx: CanvasRenderingContext2D, segments: number[]): void {
  if (typeof ctx.setLineDash === 'function') {
    ctx.setLineDash(segments);
  }
}

function measureTextWidthSafe(
  ctx: CanvasRenderingContext2D,
  text: string,
  fontSize: number,
): number {
  if (typeof ctx.measureText === 'function') {
    const metrics = ctx.measureText(text);
    if (metrics && Number.isFinite(metrics.width)) {
      return metrics.width;
    }
  }
  let units = 0;
  for (let i = 0; i < text.length; i++) {
    units += text.charCodeAt(i) > 0x2e7f ? 1.0 : 0.62;
  }
  return units * fontSize;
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
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.miterLimit = 2;
  ctx.strokeStyle = PALETTE.inkDeep;
  ctx.lineWidth = strokeWidth;
  if (typeof ctx.strokeText === 'function') {
    if (maxWidth !== undefined && Number.isFinite(maxWidth) && maxWidth > 0) {
      ctx.strokeText(text, x, y, maxWidth);
    } else {
      ctx.strokeText(text, x, y);
    }
  }
  ctx.fillStyle = fillColor;
  if (typeof ctx.fillText === 'function') {
    if (maxWidth !== undefined && Number.isFinite(maxWidth) && maxWidth > 0) {
      ctx.fillText(text, x, y, maxWidth);
    } else {
      ctx.fillText(text, x, y);
    }
  }
}

function compactInPlace<T>(items: T[], shouldKeep: (item: T) => boolean): void {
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

/**
 * Pure presentation battle VFX coordinator driving hitstop, warm hit-flash,
 * damped micro-camera shake, unit kinematics, fixed-pool geometric particles,
 * callouts, Eastern binding rituals, and boss entrance staging.
 */
export class BattleVfxDirector {
  private reducedMotion: boolean;
  private readonly particleCapacity: number;
  private readonly particles: ParticleSlot[];
  private activeParticleCount = 0;
  private particleCursor = 0;

  private hitstopRemainingMs = 0;
  private readonly pendingHitstops: PendingHitstop[] = [];
  // Reusable scratch buffers for merged hitstop intervals within a single update() step (zero per-frame GC).
  private readonly frameFreezeStarts: number[] = [];
  private readonly frameFreezeEnds: number[] = [];

  private readonly stageEffects: StageEffect[] = [];
  private readonly callouts: FloatingCallout[] = [];
  private readonly shakes: CameraShake[] = [];
  private readonly unitMotions: UnitMotion[] = [];
  private readonly hitFlashes: UnitHitFlash[] = [];

  private static readonly MAX_STAGE_EFFECTS = 24;
  private static readonly MAX_CALLOUTS = 16;
  private static readonly MAX_SHAKES = 4;

  private pushStageEffect(effect: StageEffect): void {
    while (this.stageEffects.length >= BattleVfxDirector.MAX_STAGE_EFFECTS) {
      this.stageEffects.shift();
    }
    this.stageEffects.push(effect);
  }

  constructor(options?: VfxDirectorOptions) {
    this.reducedMotion = options?.reducedMotion === true;
    this.particleCapacity = resolveParticleCapacity(options?.maxParticles);
    this.particles = new Array<ParticleSlot>(this.particleCapacity);
    for (let i = 0; i < this.particleCapacity; i++) {
      this.particles[i] = createEmptyParticleSlot();
    }
  }

  public setReducedMotion(enabled: boolean): void {
    this.reducedMotion = enabled === true;
  }

  public trigger(event: BattleEventView, ctx?: VfxTriggerContext): void {
    const rng = createVisualRng(hashVisualSeed(event.id));
    const kind: BattleEventKind = event.kind;
    const sourcePos = isFinitePoint(ctx?.sourcePos)
      ? ctx.sourcePos
      : BATTLE_STAGE_SLOTS.allyFront;
    const defaultTargetPos =
      kind === 'swap'
        ? BATTLE_STAGE_SLOTS.allyBack
        : kind === 'heal'
          ? BATTLE_STAGE_SLOTS.allyFront
          : BATTLE_STAGE_SLOTS.foeFront;
    const targetPos = isFinitePoint(ctx?.targetPos)
      ? ctx.targetPos
      : defaultTargetPos;
    const codexPos = isFinitePoint(ctx?.codexButtonPos)
      ? ctx.codexButtonPos
      : DEFAULT_CODEX_BUTTON_POS;
    const element = ctx?.element ?? null;
    const safeDelay =
      ctx?.delayMs !== undefined && Number.isFinite(ctx.delayMs)
        ? clamp(ctx.delayMs, 0, 800)
        : 0;
    const dir = normalizeDirection(sourcePos.x, sourcePos.y, targetPos.x, targetPos.y);

    switch (kind) {
      case 'hit':
        this.triggerHit(event, sourcePos, targetPos, dir, element, rng, safeDelay);
        break;
      case 'crit':
        this.triggerCrit(event, sourcePos, targetPos, dir, element, rng, safeDelay);
        break;
      case 'miss':
        this.triggerMiss(event, targetPos, dir, rng, safeDelay);
        break;
      case 'shield_break':
        this.triggerShieldBreak(event, targetPos, dir, rng, safeDelay);
        break;
      case 'weakness_add':
        this.triggerWeaknessAdd(event, targetPos, rng, safeDelay);
        break;
      case 'corrode_tick':
        this.triggerCorrodeTick(event, targetPos, rng, safeDelay);
        break;
      case 'echo_discharge':
        this.triggerEchoDischarge(event, sourcePos, targetPos, dir, rng, safeDelay);
        break;
      case 'ember_recoil':
        this.triggerEmberRecoil(event, targetPos, rng, safeDelay);
        break;
      case 'heal':
        this.triggerHeal(event, targetPos, rng, safeDelay);
        break;
      case 'swap':
        this.triggerSwap(event, sourcePos, targetPos, rng);
        break;
      case 'bind_attempt':
        this.triggerBindAttempt(event, targetPos, ctx?.bindChancePct, rng);
        break;
      case 'bind_success':
        this.triggerBindSuccess(event, targetPos, codexPos, rng);
        break;
      case 'bind_fail_rage':
        this.triggerBindFailRage(event, targetPos, rng);
        break;
      case 'boss_intro':
        this.triggerBossIntro(event, rng);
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
    this.frameFreezeStarts.length = 0;
    this.frameFreezeEnds.length = 0;

    let nextHitstopRemainingMs = 0;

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
    if (this.pendingHitstops.length > 0) {
      for (let i = 0; i < this.pendingHitstops.length; i++) {
        const pending = this.pendingHitstops[i];
        if (pending === undefined) {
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
      compactInPlace(
        this.pendingHitstops,
        (pending) => pending.delayRemainingMs > TIME_EPSILON_MS,
      );
    }

    this.hitstopRemainingMs =
      nextHitstopRemainingMs < TIME_EPSILON_MS ? 0 : nextHitstopRemainingMs;
    this.normalizeFrameFreezeIntervals();
    const simDtMs = this.computeUnfrozenDurationMs(0, realDtMs);

    this.advanceTimedList(this.hitFlashes, realDtMs);
    this.advanceTimedList(this.shakes, realDtMs);
    this.advanceTimedList(this.callouts, realDtMs);
    this.updateUnitMotions(realDtMs, simDtMs);
    this.updateStageEffects(realDtMs, simDtMs);
    this.updateParticles(realDtMs, simDtMs);
  }

  public skipBossIntro(): void {
    compactInPlace(this.stageEffects, (effect) => effect.kind !== 'boss_intro');
  }

  private bossVignetteCache: { canvas: HTMLCanvasElement; w: number; h: number } | null = null;

  /**
   * Pre-allocates and rasterizes the static boss-intro vignette offscreen canvas
   * ahead of combat so entering a boss battle never hitches mid-frame.
   */
  public prewarm(width = 1280, height = 720): void {
    this.ensureBossVignetteCache(width, height);
  }

  private ensureBossVignetteCache(width: number, height: number): void {
    if (
      typeof document === 'undefined' ||
      typeof document.createElement !== 'function' ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width <= 0 ||
      height <= 0
    ) {
      return;
    }
    if (
      this.bossVignetteCache !== null &&
      this.bossVignetteCache.w === width &&
      this.bossVignetteCache.h === height
    ) {
      return;
    }
    const off = this.bossVignetteCache?.canvas ?? document.createElement('canvas');
    off.width = width;
    off.height = height;
    const offCtx = off.getContext('2d');
    if (offCtx && typeof offCtx.createRadialGradient === 'function') {
      const cx = width * 0.5;
      const cy = height * 0.5;
      const innerR = Math.min(width, height) * 0.24;
      const outerR = Math.hypot(cx, cy);
      const grad = offCtx.createRadialGradient(cx, cy, innerR, cx, cy, outerR);
      grad.addColorStop(0, withAlpha(PALETTE.bgAbyss, 0));
      grad.addColorStop(1, withAlpha(PALETTE.bgAbyss, 0.72));
      offCtx.clearRect(0, 0, width, height);
      offCtx.fillStyle = grad;
      offCtx.fillRect(0, 0, width, height);
      this.bossVignetteCache = { canvas: off, w: width, h: height };
    }
  }

  public clear(releaseCaches = false): void {
    this.hitstopRemainingMs = 0;
    this.pendingHitstops.length = 0;
    this.frameFreezeStarts.length = 0;
    this.frameFreezeEnds.length = 0;
    this.stageEffects.length = 0;
    this.callouts.length = 0;
    this.shakes.length = 0;
    this.unitMotions.length = 0;
    this.hitFlashes.length = 0;
    if (releaseCaches && this.bossVignetteCache !== null) {
      this.bossVignetteCache.canvas.width = 0;
      this.bossVignetteCache.canvas.height = 0;
      this.bossVignetteCache = null;
    }

    for (let i = 0; i < this.particleCapacity; i++) {
      const slot = this.particles[i];
      if (slot !== undefined) {
        slot.active = false;
        slot.ageMs = 0;
      }
    }
    this.activeParticleCount = 0;
    this.particleCursor = 0;
  }

  public getHitstopRemainingMs(): number {
    return this.hitstopRemainingMs;
  }

  public getCameraOffset(): Point2D {
    if (this.shakes.length === 0) {
      return ZERO_POINT;
    }

    let rawX = 0;
    let rawY = 0;
    let maxAmplitude = 0;

    for (let i = 0; i < this.shakes.length; i++) {
      const shake = this.shakes[i];
      if (shake === undefined || shake.ageMs < 0 || shake.ageMs >= shake.durationMs) {
        continue;
      }
      const progress = clamp(shake.ageMs / shake.durationMs, 0, 1);
      const decay = (1 - progress) * (1 - progress);
      const amp = shake.amplitude * decay;
      rawX += Math.cos(shake.phaseX + shake.ageMs * shake.freqX) * amp;
      rawY += Math.sin(shake.phaseY + shake.ageMs * shake.freqY) * amp;
      if (shake.amplitude > maxAmplitude) {
        maxAmplitude = shake.amplitude;
      }
    }

    const cap = Math.max(maxAmplitude, 6);
    rawX = clamp(rawX, -cap, cap);
    rawY = clamp(rawY, -cap, cap);

    const scale = this.reducedMotion ? REDUCED_MOTION_SHAKE_FACTOR : 1;
    return {
      x: rawX * scale,
      y: rawY * scale,
    };
  }

  public getUnitTransform(unitId: string): UnitVfxTransform {
    if (!unitId) {
      return IDENTITY_TRANSFORM;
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
      for (let i = 0; i < this.hitFlashes.length; i++) {
        const flash = this.hitFlashes[i];
        if (
          flash !== undefined &&
          flash.unitId === unitId &&
          flash.ageMs >= 0 &&
          flash.ageMs < flash.durationMs
        ) {
          const p = clamp(flash.ageMs / flash.durationMs, 0, 1);
          const val = 1 - p * 0.25;
          if (val > hitFlash) {
            hitFlash = val;
          }
          touched = true;
        }
      }
    }

    for (let i = 0; i < this.unitMotions.length; i++) {
      const m = this.unitMotions[i];
      if (m === undefined || m.unitId !== unitId) {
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
          const tremorScale = this.reducedMotion ? REDUCED_MOTION_SHAKE_FACTOR : 1;
          const amp = m.distance * tremorScale;
          offsetX += Math.cos(m.seedPhase + activeAge * 0.095) * amp;
          offsetY += Math.sin(m.seedPhase * 1.7 + activeAge * 0.115) * amp * 0.7;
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
          const tremorScale = this.reducedMotion ? REDUCED_MOTION_SHAKE_FACTOR : 1;
          offsetX += Math.cos(m.seedPhase + activeAge * 0.12) * m.distance * env * tremorScale;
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
          const shudderScale = this.reducedMotion ? REDUCED_MOTION_SHAKE_FACTOR : 1;
          if (collapseP < 0.16) {
            const sp = collapseP / 0.16;
            offsetX += Math.sin(m.seedPhase + sp * Math.PI * 5) * 6.5 * (1 - sp * 0.35) * shudderScale;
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
      return IDENTITY_TRANSFORM;
    }

    return {
      offsetX,
      offsetY,
      scaleX,
      scaleY,
      hitFlash: clamp(hitFlash, 0, 1),
      alpha: clamp(alpha, 0, 1),
      ...(isFainting ? { isFainting: true } : {}),
    };
  }

  /**
   * Triggers a crisp shudder -> collapse -> ash fade-out animation when a combatant faints.
   */
  public triggerUnitDefeat(unitId: string, pos: Point2D, delayMs = 0): void {
    if (!unitId) {
      return;
    }
    const safeDelay = Number.isFinite(delayMs) ? clamp(delayMs, 0, 800) : 0;
    const rng = createVisualRng(hashVisualSeed(`defeat:${unitId}:${Math.round(pos.x)}`));
    this.pushUnitMotion({
      unitId,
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
    if (isFinitePoint(pos)) {
      const startAge = safeDelay > 0 ? -safeDelay : 0;
      for (let i = 0; i < 10; i++) {
        const slot = this.acquireParticleSlot();
        if (!slot) break;
        const spreadX = ((i / 9) - 0.5) * 64 + (rng() - 0.5) * 10;
        slot.kind = i % 2 === 0 ? 'shard' : 'ink_drop';
        slot.ageMs = startAge;
        slot.durationMs = 440;
        slot.x = pos.x + spreadX;
        slot.y = pos.y + 8 + (rng() - 0.5) * 26;
        slot.vx = (rng() - 0.5) * 32;
        slot.vy = -(36 + rng() * 58);
        slot.ay = -18;
        slot.drag = 1.8;
        slot.size = 3.6 + rng() * 2.8;
        slot.angle = rng() * Math.PI * 2;
        slot.spin = (rng() - 0.5) * 4;
        slot.color = i % 3 === 0 ? PALETTE.jadeDark : PALETTE.textMuted;
        slot.accentColor = PALETTE.inkDeep;
        slot.alpha = 0.86;
        slot.freezeDuringHitstop = true;
      }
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
    if (!unitId) {
      return;
    }
    const safeDelay =
      options?.delayMs !== undefined && Number.isFinite(options.delayMs)
        ? clamp(options.delayMs, 0, 800)
        : 0;
    const fromPos = isFinitePoint(options?.fromPos) ? options.fromPos : undefined;
    const toPos = isFinitePoint(options?.toPos) ? options.toPos : undefined;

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
      unitId,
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
   * Clears superseded pending hitstops and unshown delayed callouts (`ageMs < 0`),
   * and fast-fades already-visible prior-turn callouts (`ageMs >= 0`) when a new turn
   * step dispatches, preventing cross-turn callout leakage or false coalescing.
   */
  public beginTurnStep(): void {
    this.pendingHitstops.length = 0;
    compactInPlace(this.callouts, (callout) => callout.ageMs >= 0);
    for (let i = 0; i < this.callouts.length; i++) {
      const callout = this.callouts[i];
      if (callout !== undefined) {
        const fastFadeStart = computeCalloutFadeStartMs(callout.durationMs);
        if (callout.ageMs < fastFadeStart) {
          callout.ageMs = fastFadeStart;
        }
      }
    }
  }

  public getActiveParticleCount(): number {
    return this.activeParticleCount;
  }

  public getActiveEffectCount(): number {
    return (
      this.stageEffects.length +
      this.callouts.length +
      this.shakes.length +
      this.unitMotions.length +
      this.hitFlashes.length +
      this.pendingHitstops.length
    );
  }

  public draw(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    layer: 'all' | 'world' | 'overlay' = 'all',
  ): void {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      return;
    }

    ctx.save();
    try {
      if (layer === 'all' || layer === 'world') {
        // 1. Ground & mid-stage geometric effects (excluding full-screen boss intro)
        for (let i = 0; i < this.stageEffects.length; i++) {
          const effect = this.stageEffects[i];
          if (effect === undefined || effect.ageMs < 0) {
            continue;
          }
          if (effect.kind !== 'boss_intro') {
            this.drawStageEffect(ctx, effect, width, height);
          }
        }

        // 2. Pooled geometric particles
        this.drawParticles(ctx);
      }

      if (layer === 'all' || layer === 'overlay') {
        // 3. Floating numeric / status callouts (clamped inside viewport safe padding)
        for (let i = 0; i < this.callouts.length; i++) {
          const callout = this.callouts[i];
          if (callout !== undefined && callout.ageMs >= 0) {
            this.drawCallout(ctx, callout, width, height);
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
      ctx.restore();
    }
  }

  // ---------------------------------------------------------------------------
  // Event Trigger Implementations (All 11 BattleEventKinds)
  // ---------------------------------------------------------------------------

  private triggerHit(
    event: BattleEventView,
    sourcePos: Point2D,
    targetPos: Point2D,
    dir: Point2D,
    element: ElementId | null,
    rng: () => number,
    delayMs = 0,
  ): void {
    const isAdvantage = event.effectiveness === 'advantage';
    const isDisadvantage = event.effectiveness === 'disadvantage';
    const hitstopMs = isAdvantage ? VFX_TIMING_MS.hitstopCrit : VFX_TIMING_MS.hitstopLight;
    const safeDelay = Number.isFinite(delayMs) ? clamp(delayMs, 0, 800) : 0;
    const startAge = safeDelay > 0 ? -safeDelay : 0;
    this.scheduleHitstop(hitstopMs, safeDelay);

    if (event.sourceId) {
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
      this.setUnitHitFlash(event.targetId, VFX_TIMING_MS.hitFlash, safeDelay);
      this.pushUnitMotion({
        unitId: event.targetId,
        kind: 'recoil',
        ageMs: 0,
        durationMs: RECOIL_TOTAL_MS,
        delayMs: safeDelay,
        dirX: dir.x,
        dirY: dir.y,
        distance: 14,
        arcHeight: 0,
        seedPhase: 0,
        freezeDuringHitstop: true,
      });
    }

    this.addCameraShake(isAdvantage ? 4 : 2, isAdvantage ? 160 : 110, rng, safeDelay);

    const primaryColor = isAdvantage
      ? PALETTE.amberBright
      : element
        ? ELEMENT_COLORS[element]
        : isDisadvantage
          ? PALETTE.textMuted
          : PALETTE.textPrimary;
    const secondaryColor = element ? ELEMENT_COLORS[element] : PALETTE.jadeBright;

    this.pushStageEffect({
      kind: 'strike_arc',
      ageMs: startAge,
      durationMs: isAdvantage ? 260 : 210,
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
      scale: isAdvantage ? 1.15 : 0.92,
      seedPhase: rng() * Math.PI * 2,
      bindChancePct: 0,
      targetId: event.targetId,
      label: '',
      isHeavy: isAdvantage,
    });

    // 6-8 geometric diamond / ink particles (280ms)
    const particleCount = 6 + Math.floor(rng() * 3);
    const baseAngle = Math.atan2(dir.y, dir.x);
    for (let i = 0; i < particleCount; i++) {
      const slot = this.acquireParticleSlot();
      if (!slot) break;

      const spread = (rng() - 0.5) * Math.PI * 1.15;
      const angle = baseAngle + spread;
      const speed = 135 + rng() * 190;
      const isInk = i % 3 === 0;
      const color = isInk
        ? PALETTE.inkWash
        : i % 2 === 0
          ? primaryColor
          : secondaryColor;

      slot.kind = isInk ? 'ink_drop' : 'diamond';
      slot.ageMs = startAge;
      slot.durationMs = 280;
      slot.x = targetPos.x + (rng() - 0.5) * 14;
      slot.y = targetPos.y + (rng() - 0.5) * 14;
      slot.vx = Math.cos(angle) * speed;
      slot.vy = Math.sin(angle) * speed - 24;
      slot.ay = 220;
      slot.drag = 3.2;
      slot.size = isInk ? 4.5 + rng() * 3 : 4 + rng() * 3.5;
      slot.angle = angle;
      slot.spin = (rng() - 0.5) * 9;
      slot.color = color;
      slot.accentColor = PALETTE.inkDeep;
      slot.alpha = 1;
      slot.freezeDuringHitstop = true;
    }

    const valStr = formatCalloutNumber(event.value);
    const calloutBaseY = targetPos.y + BATTLE_FIXED_ANCHORS.calloutOffsetY;
    if (isAdvantage) {
      this.spawnCallout(
        targetPos.x,
        calloutBaseY,
        valStr ? `${valStr} 克▲` : '克▲',
        24,
        PALETTE.amberBright,
        element,
        false,
        rng,
        event.targetId,
        'major',
        undefined,
        safeDelay,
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
      );
    } else {
      this.spawnCallout(
        targetPos.x,
        calloutBaseY,
        valStr || event.label || '命中',
        20,
        PALETTE.textPrimary,
        null,
        false,
        rng,
        event.targetId,
        'major',
        undefined,
        safeDelay,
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
  ): void {
    const safeDelay = Number.isFinite(delayMs) ? clamp(delayMs, 0, 800) : 0;
    const startAge = safeDelay > 0 ? -safeDelay : 0;
    this.scheduleHitstop(VFX_TIMING_MS.hitstopCrit, safeDelay);

    if (event.sourceId) {
      this.pushUnitMotion({
        unitId: event.sourceId,
        kind: 'lunge',
        ageMs: 0,
        durationMs: LUNGE_TOTAL_MS,
        delayMs: safeDelay,
        dirX: dir.x,
        dirY: dir.y,
        distance: 42,
        arcHeight: 0,
        seedPhase: 0,
        freezeDuringHitstop: true,
      });
    }

    if (event.targetId) {
      this.setUnitHitFlash(event.targetId, VFX_TIMING_MS.hitFlash, safeDelay);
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

    this.addCameraShake(4, 160, rng, safeDelay);

    const accentColor = element ? ELEMENT_COLORS[element] : PALETTE.elFire;
    this.pushStageEffect({
      kind: 'strike_arc',
      ageMs: startAge,
      durationMs: 280,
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
      scale: 1.32,
      seedPhase: rng() * Math.PI * 2,
      bindChancePct: 0,
      targetId: event.targetId,
      label: '',
      isHeavy: true,
    });

    // 14 sharp ember/amber geometric shards (380ms)
    const baseAngle = Math.atan2(dir.y, dir.x);
    for (let i = 0; i < 14; i++) {
      const slot = this.acquireParticleSlot();
      if (!slot) break;

      const angle = baseAngle + ((i / 14) - 0.5) * Math.PI * 1.65 + (rng() - 0.5) * 0.25;
      const speed = 175 + rng() * 240;
      const color =
        i % 3 === 0
          ? PALETTE.amberBright
          : i % 3 === 1
            ? PALETTE.amberPrimary
            : accentColor;

      slot.kind = i % 4 === 0 ? 'diamond' : 'shard';
      slot.ageMs = startAge;
      slot.durationMs = 380;
      slot.x = targetPos.x + (rng() - 0.5) * 16;
      slot.y = targetPos.y + (rng() - 0.5) * 16;
      slot.vx = Math.cos(angle) * speed;
      slot.vy = Math.sin(angle) * speed - 35;
      slot.ay = 260;
      slot.drag = 2.8;
      slot.size = 5 + rng() * 4.5;
      slot.angle = angle;
      slot.spin = (rng() - 0.5) * 12;
      slot.color = color;
      slot.accentColor = PALETTE.inkDeep;
      slot.alpha = 1;
      slot.freezeDuringHitstop = true;
    }

    const valStr = formatCalloutNumber(event.value);
    const relSuffix =
      event.effectiveness === 'advantage'
        ? ' 克▲'
        : event.effectiveness === 'disadvantage'
          ? ' 阻▼'
          : '';
    const text = valStr ? `${valStr} 暴击${relSuffix}` : `暴击${relSuffix}`;
    this.spawnCallout(
      targetPos.x,
      targetPos.y + BATTLE_FIXED_ANCHORS.calloutOffsetY - 4,
      text,
      24,
      PALETTE.amberBright,
      element,
      false,
      rng,
      event.targetId,
      'major',
      undefined,
      safeDelay,
    );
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
    this.scheduleHitstop(VFX_TIMING_MS.hitstopBreak, safeDelay);
    this.addCameraShake(6, 220, rng, safeDelay);

    if (event.targetId) {
      this.setUnitHitFlash(event.targetId, VFX_TIMING_MS.hitFlash, safeDelay);
      this.pushUnitMotion({
        unitId: event.targetId,
        kind: 'recoil',
        ageMs: 0,
        durationMs: RECOIL_TOTAL_MS,
        delayMs: safeDelay,
        dirX: dir.x,
        dirY: dir.y,
        distance: 14,
        arcHeight: 0,
        seedPhase: 0,
        freezeDuringHitstop: true,
      });
    }

    this.pushStageEffect({
      kind: 'frost_ring',
      ageMs: startAge,
      durationMs: 420,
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
      scale: 1,
      seedPhase: rng() * Math.PI * 2,
      bindChancePct: 0,
      targetId: event.targetId,
      label: '',
      isHeavy: true,
    });

    // 20 hexagonal elWater & jadeBright ice-jade shatter shards (460ms)
    for (let i = 0; i < 20; i++) {
      const slot = this.acquireParticleSlot();
      if (!slot) break;

      const angle = (i / 20) * Math.PI * 2 + (rng() - 0.5) * 0.24;
      const speed = 120 + rng() * 220;
      const isWater = i % 2 === 0;

      slot.kind = 'hex_shard';
      slot.ageMs = startAge;
      slot.durationMs = 460;
      slot.x = targetPos.x + Math.cos(angle) * (24 + rng() * 20);
      slot.y = targetPos.y + Math.sin(angle) * (24 + rng() * 20);
      slot.vx = Math.cos(angle) * speed;
      slot.vy = Math.sin(angle) * speed - 30;
      slot.ay = 210;
      slot.drag = 2.4;
      slot.size = 5.5 + rng() * 4.5;
      slot.angle = rng() * Math.PI * 2;
      slot.spin = (rng() - 0.5) * 10;
      slot.color = isWater ? PALETTE.elWater : PALETTE.jadeBright;
      slot.accentColor = isWater ? PALETTE.jadeBright : PALETTE.textPrimary;
      slot.alpha = 1;
      slot.freezeDuringHitstop = true;
    }

    this.spawnCallout(
      targetPos.x,
      targetPos.y + BATTLE_FIXED_ANCHORS.calloutOffsetY - 4,
      '破盾',
      18,
      PALETTE.elWater,
      null,
      false,
      rng,
      event.targetId,
      'major',
      undefined,
      safeDelay,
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
    const customLabel = event.label?.trim() ?? '';
    const statusColorMap: readonly [string, string][] = [
      ['蚀', PALETTE.clanCorrode],
      ['印', PALETTE.amberBright],
      ['余响', PALETTE.clanEcho],
      ['鸣', PALETTE.clanEcho],
      ['烬', PALETTE.clanEmber],
      ['易', PALETTE.dangerCoral],
      ['封', PALETTE.dangerCoral],
    ];
    const matchedStatus = statusColorMap.find(([prefix]) => customLabel.startsWith(prefix));
    const isWeakness = matchedStatus === undefined;
    const calloutText = isWeakness ? `弱+${stacks}` : customLabel;
    const statusColor = matchedStatus ? matchedStatus[1] : PALETTE.weaknessViolet;

    if (isWeakness) {
      this.pushStageEffect({
        kind: 'weakness_glyph',
        ageMs: startAge,
        durationMs: WEAKNESS_TOTAL_MS,
        freezeDuringHitstop: false,
        x: targetPos.x,
        y: targetPos.y - 34,
        sourceX: targetPos.x,
        sourceY: targetPos.y - 58, // Drops 24px over 220ms
        auxX: 0,
        auxY: 24,
        color: statusColor,
        secondaryColor: PALETTE.textPrimary,
        angle: 0,
        scale: 1,
        seedPhase: rng() * Math.PI * 2,
        bindChancePct: 0,
        targetId: event.targetId,
        label: '',
        isHeavy: false,
      });
    } else if (customLabel.startsWith('印')) {
      this.pushStageEffect({
        kind: 'seal_stamp',
        ageMs: startAge,
        durationMs: 380,
        freezeDuringHitstop: false,
        x: targetPos.x,
        y: targetPos.y - 12,
        sourceX: targetPos.x,
        sourceY: targetPos.y - 44,
        auxX: 0,
        auxY: 32,
        color: PALETTE.amberBright,
        secondaryColor: PALETTE.clanSeal,
        angle: 0,
        scale: 1,
        seedPhase: rng() * Math.PI * 2,
        bindChancePct: 0,
        targetId: event.targetId,
        label: '',
        isHeavy: stacks >= 2,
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
        scale: 0.85,
        seedPhase: rng() * Math.PI * 2,
        bindChancePct: 0,
        targetId: event.targetId,
        label: '',
        isHeavy: false,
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
        scale: 0.82,
        seedPhase: rng() * Math.PI * 2,
        bindChancePct: 0,
        targetId: event.targetId,
        label: '',
        isHeavy: false,
      });
    } else if (customLabel.startsWith('烬')) {
      this.pushStageEffect({
        kind: 'ember_flare',
        ageMs: startAge,
        durationMs: 360,
        freezeDuringHitstop: false,
        x: targetPos.x,
        y: targetPos.y + 24,
        sourceX: targetPos.x,
        sourceY: targetPos.y + 24,
        auxX: 0,
        auxY: 0,
        color: PALETTE.clanEmber,
        secondaryColor: PALETTE.amberBright,
        angle: 0,
        scale: 0.85,
        seedPhase: rng() * Math.PI * 2,
        bindChancePct: 0,
        targetId: event.targetId,
        label: '',
        isHeavy: false,
      });
    }

    // 6 status-tinted micro-diamonds
    for (let i = 0; i < 6; i++) {
      const slot = this.acquireParticleSlot();
      if (!slot) break;

      const angle = (i / 6) * Math.PI * 2 + (rng() - 0.5) * 0.35;
      const speed = 55 + rng() * 75;
      slot.kind = 'diamond';
      slot.ageMs = startAge;
      slot.durationMs = 300;
      slot.x = targetPos.x + (rng() - 0.5) * 10;
      slot.y = targetPos.y - 34 + (rng() - 0.5) * 8;
      slot.vx = Math.cos(angle) * speed;
      slot.vy = Math.sin(angle) * speed + 18;
      slot.ay = 90;
      slot.drag = 3.0;
      slot.size = 3.2 + rng() * 2.4;
      slot.angle = angle;
      slot.spin = (rng() - 0.5) * 7;
      slot.color = statusColor;
      slot.accentColor = PALETTE.inkDeep;
      slot.alpha = 1;
      slot.freezeDuringHitstop = false;
    }

    this.spawnCallout(
      targetPos.x,
      targetPos.y + BATTLE_FIXED_ANCHORS.calloutOffsetY - 4,
      calloutText,
      13,
      statusColor,
      null,
      false,
      rng,
      event.targetId,
      'minor',
      MINOR_CALLOUT_DURATION_MS,
      safeDelay,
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
      this.setUnitHitFlash(event.targetId, VFX_TIMING_MS.hitFlash, safeDelay);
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
      scale: 1.08,
      seedPhase: rng() * Math.PI * 2,
      bindChancePct: 0,
      targetId: event.targetId,
      label: '',
      isHeavy: true,
    });

    // 9 emerald acid droplets dissolving and dripping off the corroded target
    for (let i = 0; i < 9; i++) {
      const slot = this.acquireParticleSlot();
      if (!slot) break;
      const spreadX = ((i / 8) - 0.5) * 66 + (rng() - 0.5) * 10;
      slot.kind = 'ink_drop';
      slot.ageMs = startAge;
      slot.durationMs = 420;
      slot.x = targetPos.x + spreadX;
      slot.y = targetPos.y - 16 + (rng() - 0.5) * 28;
      slot.vx = (rng() - 0.5) * 38;
      slot.vy = 45 + rng() * 85;
      slot.ay = 220;
      slot.drag = 1.6;
      slot.size = 4.2 + rng() * 3.0;
      slot.angle = Math.PI * 0.5;
      slot.spin = (rng() - 0.5) * 4;
      slot.color = i % 3 === 0 ? PALETTE.jadeBright : PALETTE.clanCorrode;
      slot.accentColor = PALETTE.inkDeep;
      slot.alpha = 0.96;
      slot.freezeDuringHitstop = false;
    }

    const valStr = formatCalloutNumber(event.value);
    const text = event.label?.trim() || (valStr ? `蚀 -${valStr}` : '蚀');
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
    this.scheduleHitstop(VFX_TIMING_MS.hitstopLight, safeDelay);
    this.addCameraShake(2.8, 130, rng, safeDelay);

    if (event.targetId) {
      this.setUnitHitFlash(event.targetId, VFX_TIMING_MS.hitFlash, safeDelay);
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
      scale: 1.15,
      seedPhase: rng() * Math.PI * 2,
      bindChancePct: 0,
      targetId: event.targetId,
      label: '',
      isHeavy: true,
    });

    // 10 moonlit lunar-chime diamond resonance shards radiating symmetrically
    for (let i = 0; i < 10; i++) {
      const slot = this.acquireParticleSlot();
      if (!slot) break;
      const angle = (i / 10) * Math.PI * 2 + (rng() - 0.5) * 0.2;
      const speed = 115 + rng() * 140;
      slot.kind = 'diamond';
      slot.ageMs = startAge;
      slot.durationMs = 380;
      slot.x = targetPos.x + Math.cos(angle) * 16;
      slot.y = targetPos.y + Math.sin(angle) * 16;
      slot.vx = Math.cos(angle) * speed;
      slot.vy = Math.sin(angle) * speed;
      slot.ay = 0;
      slot.drag = 3.4;
      slot.size = 4.0 + rng() * 3.0;
      slot.angle = angle;
      slot.spin = (rng() - 0.5) * 8;
      slot.color = i % 2 === 0 ? PALETTE.clanEcho : PALETTE.jadeBright;
      slot.accentColor = PALETTE.inkDeep;
      slot.alpha = 0.96;
      slot.freezeDuringHitstop = true;
    }

    const valStr = formatCalloutNumber(event.value);
    const text = event.label?.trim() || (valStr ? `余响 ${valStr}` : '余响');
    this.spawnCallout(
      targetPos.x,
      targetPos.y + BATTLE_FIXED_ANCHORS.calloutOffsetY - 6,
      text,
      21,
      PALETTE.clanEcho,
      null,
      false,
      rng,
      event.targetId,
      'major',
      undefined,
      safeDelay,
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
      this.setUnitHitFlash(event.targetId, VFX_TIMING_MS.hitFlash, safeDelay);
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
      });
    }

    this.pushStageEffect({
      kind: 'ember_flare',
      ageMs: startAge,
      durationMs: 420,
      freezeDuringHitstop: false,
      x: targetPos.x,
      y: targetPos.y + 30,
      sourceX: targetPos.x,
      sourceY: targetPos.y + 30,
      auxX: 0,
      auxY: 0,
      color: PALETTE.clanEmber,
      secondaryColor: PALETTE.amberBright,
      angle: 0,
      scale: 1.1,
      seedPhase: rng() * Math.PI * 2,
      bindChancePct: 0,
      targetId: event.targetId,
      label: '',
      isHeavy: true,
    });

    // 8 ascending warm ember sparks lifting from the caster's brazier
    for (let i = 0; i < 8; i++) {
      const slot = this.acquireParticleSlot();
      if (!slot) break;
      const spreadX = ((i / 7) - 0.5) * 58 + (rng() - 0.5) * 8;
      slot.kind = 'shard';
      slot.ageMs = startAge;
      slot.durationMs = 390;
      slot.x = targetPos.x + spreadX;
      slot.y = targetPos.y + 26 - rng() * 18;
      slot.vx = (rng() - 0.5) * 34;
      slot.vy = -(95 + rng() * 90);
      slot.ay = -25;
      slot.drag = 1.6;
      slot.size = 3.8 + rng() * 2.8;
      slot.angle = -Math.PI * 0.5;
      slot.spin = (rng() - 0.5) * 5;
      slot.color = i % 3 === 0 ? PALETTE.amberBright : PALETTE.clanEmber;
      slot.accentColor = PALETTE.inkDeep;
      slot.alpha = 0.96;
      slot.freezeDuringHitstop = false;
    }

    const valStr = formatCalloutNumber(event.value);
    const text = event.label?.trim() || (valStr ? `燃血 -${valStr}` : '燃血');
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

    this.pushStageEffect({
      kind: 'heal_ripple',
      ageMs: startAge,
      durationMs: HEAL_RIPPLE_MS,
      freezeDuringHitstop: false,
      x: targetPos.x,
      y: targetPos.y + 38,
      sourceX: targetPos.x,
      sourceY: targetPos.y + 38,
      auxX: 0,
      auxY: 0,
      color: PALETTE.allyTeal,
      secondaryColor: PALETTE.jadeBright,
      angle: 0,
      scale: 1,
      seedPhase: rng() * Math.PI * 2,
      bindChancePct: 0,
      targetId: event.targetId,
      label: '',
      isHeavy: false,
    });

    // 9 gently rising jadeBright vertical diamond particles
    for (let i = 0; i < 9; i++) {
      const slot = this.acquireParticleSlot();
      if (!slot) break;

      const spreadX = ((i / 8) - 0.5) * 62 + (rng() - 0.5) * 10;
      slot.kind = 'diamond';
      slot.ageMs = startAge;
      slot.durationMs = 360;
      slot.x = targetPos.x + spreadX;
      slot.y = targetPos.y + 30 - rng() * 24;
      slot.vx = (rng() - 0.5) * 18;
      slot.vy = -(75 + rng() * 65);
      slot.ay = -20;
      slot.drag = 1.2;
      slot.size = 3.6 + rng() * 2.6;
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
    );
  }

  private triggerSwap(
    event: BattleEventView,
    sourcePos: Point2D,
    targetPos: Point2D,
    rng: () => number,
  ): void {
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
        delayMs: 0,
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
        delayMs: 0,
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
    this.pushStageEffect({
      kind: 'swap_pedestal',
      ageMs: 0,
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
    });

    for (let i = 0; i < 6; i++) {
      const slot = this.acquireParticleSlot();
      if (!slot) break;
      const angle = (i / 6) * Math.PI * 2 + rng() * 0.4;
      slot.kind = 'diamond';
      slot.ageMs = 0;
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
    );
  }

  private triggerBindAttempt(
    event: BattleEventView,
    targetPos: Point2D,
    bindChancePct: number | undefined,
    rng: () => number,
  ): void {
    this.clearBindAttemptForTarget(event.targetId);

    const rawChancePct =
      bindChancePct !== undefined && Number.isFinite(bindChancePct)
        ? bindChancePct
        : event.value !== null && Number.isFinite(event.value)
          ? event.value
          : 60;
    const visualChancePct = clamp(rawChancePct, 0, 100);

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
    for (let i = 0; i < 12; i++) {
      const slot = this.acquireParticleSlot();
      if (!slot) break;

      const angle = (i / 12) * Math.PI * 2 + (rng() - 0.5) * 0.25;
      const startRadius = 110 + rng() * 44;
      const sx = targetPos.x + Math.cos(angle) * startRadius;
      const sy = targetPos.y + Math.sin(angle) * startRadius;
      const perpAngle = angle + Math.PI * 0.5;
      const curveBend = (i % 2 === 0 ? 1 : -1) * (24 + rng() * 18);

      slot.kind = 'converge_spark';
      slot.ageMs = 0;
      slot.durationMs = BIND_CONVERGE_MS;
      slot.startX = sx;
      slot.startY = sy;
      slot.ctrlX = (sx + targetPos.x) * 0.5 + Math.cos(perpAngle) * curveBend;
      slot.ctrlY = (sy + targetPos.y) * 0.5 + Math.sin(perpAngle) * curveBend;
      slot.endX = targetPos.x + Math.cos(angle) * 28;
      slot.endY = targetPos.y + Math.sin(angle) * 28;
      slot.x = sx;
      slot.y = sy;
      slot.vx = 0;
      slot.vy = 0;
      slot.ay = 0;
      slot.drag = 0;
      slot.size = 3.5 + rng() * 2.2;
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
  ): void {
    const clearedTargetId = this.clearBindAttemptForTarget(event.targetId);
    const resolvedTargetId = event.targetId ?? clearedTargetId;

    this.pushStageEffect({
      kind: 'bind_success',
      ageMs: 0,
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
    });

    if (resolvedTargetId) {
      this.pushUnitMotion({
        unitId: resolvedTargetId,
        kind: 'bind_dissolve',
        ageMs: 0,
        durationMs: BIND_DISSOLVE_HOLD_TOTAL_MS,
        delayMs: 0,
        dirX: 0,
        dirY: -1,
        distance: 10,
        arcHeight: 0,
        seedPhase: 0,
        freezeDuringHitstop: false,
      });
    }

    // 16 warm amber diamond motes gently dispersing
    for (let i = 0; i < 16; i++) {
      const slot = this.acquireParticleSlot();
      if (!slot) break;

      const angle = (i / 16) * Math.PI * 2 + (rng() - 0.5) * 0.25;
      const speed = 55 + rng() * 95;
      slot.kind = 'diamond';
      slot.ageMs = 0;
      slot.durationMs = VFX_TIMING_MS.bindSuccessTotal;
      slot.x = targetPos.x + Math.cos(angle) * 10;
      slot.y = targetPos.y + Math.sin(angle) * 10;
      slot.vx = Math.cos(angle) * speed;
      slot.vy = Math.sin(angle) * speed - 22;
      slot.ay = -18;
      slot.drag = 2.2;
      slot.size = 3.8 + rng() * 3.0;
      slot.angle = angle;
      slot.spin = (rng() - 0.5) * 5;
      slot.color = i % 2 === 0 ? PALETTE.amberBright : PALETTE.amberPrimary;
      slot.accentColor = PALETTE.inkDeep;
      slot.alpha = 1;
      slot.freezeDuringHitstop = false;
    }

    // 12 golden seal shards arcing toward codexTargetPos (default (1060, 24))
    for (let i = 0; i < 12; i++) {
      const slot = this.acquireParticleSlot();
      if (!slot) break;

      const spreadAngle = (i / 12) * Math.PI * 2 + rng() * 0.3;
      const sx = targetPos.x + Math.cos(spreadAngle) * (12 + rng() * 22);
      const sy = targetPos.y + Math.sin(spreadAngle) * (12 + rng() * 22);
      const midX = (sx + codexPos.x) * 0.5 + (rng() - 0.5) * 140;
      const midY = Math.min(sy, codexPos.y) - (65 + rng() * 95);

      slot.kind = 'codex_shard';
      slot.ageMs = 0;
      slot.durationMs = 260 + Math.floor(rng() * 110);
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
      slot.size = 4.6 + rng() * 2.4;
      slot.angle = Math.atan2(midY - sy, midX - sx);
      slot.spin = 8;
      slot.color = i % 3 === 0 ? PALETTE.textPrimary : PALETTE.amberBright;
      slot.accentColor = PALETTE.amberPrimary;
      slot.alpha = 1;
      slot.freezeDuringHitstop = false;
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
    );
  }

  private triggerBindFailRage(
    event: BattleEventView,
    targetPos: Point2D,
    rng: () => number,
  ): void {
    const clearedTargetId = this.clearBindAttemptForTarget(event.targetId);
    const resolvedTargetId = event.targetId ?? clearedTargetId;
    this.addCameraShake(4, 140, rng);

    this.pushStageEffect({
      kind: 'bind_fail_rage',
      ageMs: 0,
      durationMs: VFX_TIMING_MS.bindFailTotal,
      freezeDuringHitstop: false,
      x: targetPos.x,
      y: targetPos.y,
      sourceX: targetPos.x,
      sourceY: targetPos.y,
      auxX: 0,
      auxY: 0,
      color: PALETTE.dangerCoral,
      secondaryColor: PALETTE.foeOchre,
      angle: rng() * Math.PI * 2,
      scale: 1,
      seedPhase: rng() * Math.PI * 2,
      bindChancePct: 0,
      targetId: resolvedTargetId,
      label: '',
      isHeavy: true,
    });

    if (resolvedTargetId) {
      this.pushUnitMotion({
        unitId: resolvedTargetId,
        kind: 'rage_surge',
        ageMs: 0,
        durationMs: 260,
        delayMs: 0,
        dirX: 1,
        dirY: 0,
        distance: 2.5,
        arcHeight: 0,
        seedPhase: rng() * Math.PI * 2,
        freezeDuringHitstop: false,
      });
    }

    // 8 sharp coral/ochre rage shards rising outward
    for (let i = 0; i < 8; i++) {
      const slot = this.acquireParticleSlot();
      if (!slot) break;

      const angle = -Math.PI * 0.85 + (i / 7) * Math.PI * 0.7 + (rng() - 0.5) * 0.16;
      const speed = 110 + rng() * 145;
      slot.kind = 'shard';
      slot.ageMs = 0;
      slot.durationMs = 380;
      slot.x = targetPos.x + (rng() - 0.5) * 34;
      slot.y = targetPos.y + (rng() - 0.5) * 20;
      slot.vx = Math.cos(angle) * speed;
      slot.vy = Math.sin(angle) * speed - 40;
      slot.ay = 80;
      slot.drag = 2.0;
      slot.size = 4.6 + rng() * 3.4;
      slot.angle = angle;
      slot.spin = (rng() - 0.5) * 9;
      slot.color = i % 2 === 0 ? PALETTE.dangerCoral : PALETTE.foeOchre;
      slot.accentColor = PALETTE.inkDeep;
      slot.alpha = 1;
      slot.freezeDuringHitstop = false;
    }

    this.spawnCallout(
      targetPos.x,
      targetPos.y + BATTLE_FIXED_ANCHORS.calloutOffsetY,
      '结契失败 · 激怒',
      18,
      PALETTE.dangerCoral,
      null,
      false,
      rng,
      resolvedTargetId,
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
      label: event.label.trim() || '镇庭首领',
      isHeavy: true,
    });
  }

  // ---------------------------------------------------------------------------
  // Internal State Helpers & Fixed-Pool Management
  // ---------------------------------------------------------------------------

  private applyHitstop(durationMs: number): void {
    if (durationMs > this.hitstopRemainingMs) {
      this.hitstopRemainingMs = durationMs;
    }
  }

  private scheduleHitstop(durationMs: number, delayMs = 0): void {
    if (delayMs > 0) {
      this.pendingHitstops.push({
        delayRemainingMs: delayMs,
        durationMs,
      });
      return;
    }
    this.applyHitstop(durationMs);
  }

  private setUnitHitFlash(unitId: string, durationMs: number, delayMs = 0): void {
    const startAge = delayMs > 0 ? -delayMs : 0;
    for (let i = 0; i < this.hitFlashes.length; i++) {
      const existing = this.hitFlashes[i];
      if (
        existing !== undefined &&
        existing.unitId === unitId &&
        Math.abs(existing.ageMs - startAge) < 30
      ) {
        existing.ageMs = startAge;
        existing.durationMs = durationMs;
        return;
      }
    }
    this.hitFlashes.push({
      unitId,
      ageMs: startAge,
      durationMs,
    });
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
    this.unitMotions.push(motion);
  }

  private clearBindAttemptForTarget(targetId: string | null): string | null {
    let clearedAny = false;
    let clearedTargetId: string | null = null;
    compactInPlace(this.stageEffects, (effect) => {
      if (
        effect.kind === 'bind_attempt' &&
        (targetId === null || effect.targetId === null || effect.targetId === targetId)
      ) {
        clearedAny = true;
        if (effect.targetId !== null) {
          clearedTargetId = effect.targetId;
        }
        return false;
      }
      return true;
    });

    if (targetId !== null) {
      compactInPlace(
        this.unitMotions,
        (motion) => !(motion.kind === 'bind_tremor' && motion.unitId === targetId),
      );
    } else if (clearedAny) {
      compactInPlace(this.unitMotions, (motion) => motion.kind !== 'bind_tremor');
    }

    if (clearedAny) {
      for (let i = 0; i < this.particleCapacity; i++) {
        const slot = this.particles[i];
        if (slot !== undefined && slot.active && slot.kind === 'converge_spark') {
          slot.active = false;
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
  ): void {
    const safeDelay = Number.isFinite(delayMs) ? clamp(delayMs, 0, 800) : 0;
    const startAge = safeDelay > 0 ? -safeDelay : 0;
    const safeFs = safeFontSize(fontSize);
    const estimateHalfW = (txt: string, fs: number): number =>
      Math.max(28, Math.ceil(txt.length * fs * 0.48) + 6);

    const totalMs =
      durationMs !== undefined && Number.isFinite(durationMs) && durationMs > 0
        ? durationMs
        : tier === 'minor'
          ? MINOR_CALLOUT_DURATION_MS
          : VFX_TIMING_MS.calloutTotal;
    const sampleOffsets = [0, 25, 50, 80, 120, 200, 320, 480, 600, 720] as const;
    const plate = BATTLE_FIXED_ANCHORS.foePrimaryPlate;
    const plateLeft = plate.cx - plate.width * 0.5;
    const plateRight = plate.cx + plate.width * 0.5;
    const rail = BATTLE_FIXED_ANCHORS.turnOrderRail;

    const intersectsHudExclusion = (
      candX: number,
      candY: number,
      halfW: number,
      halfH: number,
    ): boolean => {
      for (const dt of sampleOffsets) {
        const drawY = candY + this.computeCalloutOffsetY(Math.min(dt, totalMs), totalMs);
        // Never overlap top-left .nc-whisper-bar (x: 16..426, y: 58..84 + safety margin)
        if (candX - halfW < 436 && drawY - halfH < 90) {
          return true;
        }
        // Never overlap foePrimaryPlate, its sub-ribbon (y=199..219), or wide 4-unit turnOrderRail
        if (
          candX + halfW > plateLeft - 6 &&
          candX - halfW < plateRight + 6 &&
          drawY + halfH > plate.y - 6 &&
          drawY - halfH < plate.y + plate.height + 28
        ) {
          return true;
        }
        if (
          drawY - halfH < rail.y + 22 &&
          candX + halfW > rail.x - 270 &&
          candX - halfW < rail.x + 270
        ) {
          return true;
        }
        // Never overlap foeFront target reticle & creature crown (712..848, 244..382)
        if (
          candX + halfW > 712 &&
          candX - halfW < 848 &&
          drawY + halfH > 244 &&
          drawY - halfH < 382
        ) {
          return true;
        }
        // Never overlap allyFront creature crown (368..492, 248..376) or its below-plinth clan telemetry ribbon (270..590, 390..424)
        if (
          candX + halfW > 368 &&
          candX - halfW < 492 &&
          drawY + halfH > 248 &&
          drawY - halfH < 376
        ) {
          return true;
        }
        if (
          candX + halfW > 270 &&
          candX - halfW < 590 &&
          drawY + halfH > 390 &&
          drawY - halfH < 424
        ) {
          return true;
        }
        // Never overlap .nc-binding-bar (12..790, y >= 424)
        if (candX - halfW < 790 && drawY + halfH > 424) {
          return true;
        }
        // Never overlap foeBack creature crown & shatter ring (918..1014, 280..382)
        if (
          candX + halfW > 918 &&
          candX - halfW < 1014 &&
          drawY + halfH > 280 &&
          drawY - halfH < 382
        ) {
          return true;
        }
        // Never overlap upper allyBack[0] sprite/plinth (148..244, 174..274) or lower allyBack[1] crown (218..298, 314..394)
        if (
          candX + halfW > 148 &&
          candX - halfW < 244 &&
          drawY + halfH > 174 &&
          drawY - halfH < 274
        ) {
          return true;
        }
        if (
          candX + halfW > 218 &&
          candX - halfW < 298 &&
          drawY + halfH > 314 &&
          drawY - halfH < 394
        ) {
          return true;
        }
        // Never overlap foeBack mini-plate below back-row foe slot (minX = foeFront.x + 80 = 860)
        if (candX + halfW > 860 && drawY + halfH > 382) {
          return true;
        }
        if (drawY - halfH < 56 || drawY + halfH > VIEWPORT.height - 148) {
          return true;
        }
      }
      return false;
    };

    const collidesWithExisting = (
      candX: number,
      candY: number,
      halfW: number,
      halfH: number,
      skipIdx = -1,
      candStartAge = startAge,
    ): boolean => {
      const candStart = Math.max(0, -candStartAge);
      const candEnd = totalMs - candStartAge;
      for (let i = 0; i < this.callouts.length; i++) {
        if (i === skipIdx) {
          continue;
        }
        const existing = this.callouts[i];
        if (existing === undefined) {
          continue;
        }
        const existingHalfW = estimateHalfW(existing.text, existing.fontSize);
        const existingHalfH = Math.ceil(existing.fontSize * 0.6) + 4;
        if (Math.abs(existing.x - candX) >= existingHalfW + halfW + 8) {
          continue;
        }
        const existingStart = Math.max(0, -existing.ageMs);
        const existingEnd = existing.durationMs - existing.ageMs;
        if (existingEnd <= 0) {
          continue;
        }
        const overlapStart = Math.max(existingStart, candStart);
        const overlapEnd = Math.min(existingEnd, candEnd);
        if (overlapEnd <= overlapStart) {
          continue;
        }
        const minGapY = Math.max(34, existingHalfH + halfH + 4);
        for (const offset of sampleOffsets) {
          const dt = overlapStart + offset;
          if (dt > overlapEnd) {
            break;
          }
          const existingDrawY =
            existing.y +
            this.computeCalloutOffsetY(existing.ageMs + dt, existing.durationMs);
          const candDrawY =
            candY + this.computeCalloutOffsetY(candStartAge + dt, totalMs);
          if (Math.abs(existingDrawY - candDrawY) < minGapY) {
            return true;
          }
        }
      }
      return false;
    };

    const findClearPosition = (
      startX: number,
      startY: number,
      halfW: number,
      halfH: number,
      skipIdx = -1,
      candStartAge = startAge,
    ): { x: number; y: number } => {
      const boundMinX = Math.max(64, halfW + 12);
      const boundMaxX = Math.min(VIEWPORT.width - 64, VIEWPORT.width - halfW - 12);
      const clampedX = clamp(startX, boundMinX, boundMaxX);
      const isClear = (candX: number, candY: number): boolean =>
        !intersectsHudExclusion(candX, candY, halfW, halfH) &&
        !collidesWithExisting(candX, candY, halfW, halfH, skipIdx, candStartAge);
      if (isClear(clampedX, startY)) {
        return { x: clampedX, y: startY };
      }
      // Phase 1: stay at or above crown (dy <= 0); route front-foe callouts cleanly into center/right flank sky
      // Phase 2: only fall back below crown (dy > 0) in non-crown lanes if all above-crown lanes are occupied
      const preferRight = clampedX < 280;
      const isFoeFrontZone = clampedX >= 640 && clampedX <= 900;
      const dxOrder = preferRight
        ? [0, 94, 188, -94, 282, -188, 376]
        : isFoeFrontZone
          ? [-204, 204, -228, 228, -284, 284, 0, -94, 94]
          : clampedX > 900
            ? [0, 112, 212, -112, -212, -310, -400]
            : [0, 94, -94, 188, -188, 282, -282];
      const dyPhases: readonly (readonly number[])[] = [
        [0, -34, -68, -106, -136],
        [36, 72, 108, 144],
      ];
      for (const dyOrder of dyPhases) {
        for (const dx of dxOrder) {
          const cx = clampedX + dx;
          if (cx < boundMinX || cx > boundMaxX) {
            continue;
          }
          for (const dy of dyOrder) {
            const cy = startY + dy;
            if (isClear(cx, cy)) {
              return { x: cx, y: cy };
            }
          }
        }
      }
      return { x: clampedX, y: startY };
    };

    // 1. De-clutter simultaneous stack-delta micro-callouts on the same unit in-place (e.g. '印 +1' + '印 +1' -> '印 +2').
    if (targetId !== null) {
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
                : existing.ageMs >= 0 && existing.ageMs < CALLOUT_COALESCE_WINDOW_MS;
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
            const nextHalfW = estimateHalfW(nextText, existing.fontSize);
            const nextHalfH = Math.ceil(existing.fontSize * 0.6) + 4;
            const nextAge = startAge < 0 ? Math.max(existing.ageMs, startAge) : 0;
            existing.baseText = nextText;
            existing.text = nextText;
            existing.ageMs = nextAge;
            existing.durationMs = totalMs;
            const resolved = findClearPosition(existing.x, existing.y, nextHalfW, nextHalfH, i, nextAge);
            existing.x = resolved.x;
            existing.y = resolved.y;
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
          const nextHalfW = estimateHalfW(existing.text, existing.fontSize);
          const nextHalfH = Math.ceil(existing.fontSize * 0.6) + 4;
          const resolved = findClearPosition(existing.x, existing.y, nextHalfW, nextHalfH, i, nextAge);
          existing.x = resolved.x;
          existing.y = resolved.y;
          return;
        }
      }
    }

    // 2. Coalesce identical same-tick burst callouts on the same target (e.g. 3-hit '9 阻▼' -> '9 阻▼ ×3')
    for (let i = this.callouts.length - 1; i >= 0; i--) {
      const existing = this.callouts[i];
      if (existing === undefined) {
        continue;
      }
      const sameBurstPhase =
        startAge < 0
          ? existing.ageMs < 0 && Math.abs(existing.ageMs - startAge) <= 20
          : existing.ageMs >= 0 && existing.ageMs <= 20;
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
        const nextHalfW = estimateHalfW(existing.text, existing.fontSize);
        const nextHalfH = Math.ceil(existing.fontSize * 0.6) + 4;
        const resolved = findClearPosition(existing.x, existing.y, nextHalfW, nextHalfH, i, nextAge);
        existing.x = resolved.x;
        existing.y = resolved.y;
        return;
      }
    }

    while (this.callouts.length >= BattleVfxDirector.MAX_CALLOUTS) {
      this.callouts.shift();
    }
    const candHalfW = estimateHalfW(text, safeFs);
    const candHalfH = Math.ceil(safeFs * 0.6) + 4;
    const minX = Math.max(64, candHalfW + 12);
    const maxX = Math.min(VIEWPORT.width - 64, VIEWPORT.width - candHalfW - 12);
    const jitterX = (rng() * 2 - 1) * 10;
    const baseX = clamp(x + jitterX, minX, maxX);
    // Keep back-row foe burst callouts elevated clear of the back-foe shatter ring (y <= 264)
    const baseY = baseX > 880 ? Math.min(y, 264) : y;
    const resolved = findClearPosition(baseX, baseY, candHalfW, candHalfH, -1, startAge);

    this.callouts.push({
      ageMs: startAge,
      durationMs: totalMs,
      x: resolved.x,
      y: resolved.y,
      anchorX: x,
      anchorY: y,
      baseText: text,
      repeatCount: 1,
      text,
      fontSize: safeFs,
      color,
      element,
      banner,
      targetId,
      tier,
    });
  }

  private computeCalloutOffsetY(ageMs: number, totalMs: number): number {
    if (this.reducedMotion) {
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

  /**
   * Acquires a slot from the pre-allocated fixed pool (zero allocations).
   * If full, recycles the slot with highest lifetime progress (breaking ties
   * in FIFO ring order from `particleCursor`) so the hard cap of
   * `particleCapacity` (<= 80) is strictly respected.
   */
  private acquireParticleSlot(): ParticleSlot | null {
    if (this.particleCapacity <= 0) {
      return null;
    }

    // 1. Fast search for an inactive slot starting from cursor
    for (let step = 0; step < this.particleCapacity; step++) {
      const idx = (this.particleCursor + step) % this.particleCapacity;
      const slot = this.particles[idx];
      if (slot !== undefined && !slot.active) {
        slot.active = true;
        slot.ageMs = 0;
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
    this.particleCursor = (oldestIdx + 1) % this.particleCapacity;
    return recycled;
  }

  // ---------------------------------------------------------------------------
  // In-Place Update Passes (Zero Per-Frame Array Allocations)
  // ---------------------------------------------------------------------------

  private advanceTimedList<T extends { ageMs: number; readonly durationMs: number }>(
    items: T[],
    dtMs: number,
  ): void {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item !== undefined) {
        item.ageMs += dtMs;
      }
    }
    compactInPlace(items, (item) => item.ageMs + TIME_EPSILON_MS < item.durationMs);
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

  private updateUnitMotions(realDtMs: number, simDtMs: number): void {
    for (let i = 0; i < this.unitMotions.length; i++) {
      const motion = this.unitMotions[i];
      if (motion === undefined) {
        continue;
      }
      if (motion.ageMs < motion.delayMs) {
        const waitRem = motion.delayMs - motion.ageMs;
        if (realDtMs + TIME_EPSILON_MS < waitRem) {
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
    compactInPlace(
      this.unitMotions,
      (motion) =>
        motion.ageMs + TIME_EPSILON_MS <
        motion.delayMs + motion.durationMs + (motion.holdMs ?? 0),
    );
  }

  private updateStageEffects(realDtMs: number, simDtMs: number): void {
    for (let i = 0; i < this.stageEffects.length; i++) {
      const effect = this.stageEffects[i];
      if (effect === undefined) {
        continue;
      }
      if (effect.ageMs < 0) {
        const waitRem = -effect.ageMs;
        if (realDtMs + TIME_EPSILON_MS < waitRem) {
          effect.ageMs += realDtMs;
        } else {
          const crossOffset = clamp(waitRem, 0, realDtMs);
          const activeAdvance = effect.freezeDuringHitstop
            ? this.computeUnfrozenDurationMs(crossOffset, realDtMs)
            : Math.max(0, realDtMs - crossOffset);
          effect.ageMs = activeAdvance;
        }
      } else {
        effect.ageMs += effect.freezeDuringHitstop ? simDtMs : realDtMs;
      }
    }
    compactInPlace(
      this.stageEffects,
      (effect) => effect.ageMs + TIME_EPSILON_MS < effect.durationMs,
    );
  }

  private updateParticles(realDtMs: number, simDtMs: number): void {
    if (this.activeParticleCount === 0) {
      return;
    }

    for (let i = 0; i < this.particleCapacity; i++) {
      const p = this.particles[i];
      if (p === undefined || !p.active) {
        continue;
      }

      let activeStepMs: number;
      if (p.ageMs < 0) {
        const waitRem = -p.ageMs;
        if (realDtMs + TIME_EPSILON_MS < waitRem) {
          p.ageMs += realDtMs;
          continue;
        }
        const crossOffset = clamp(waitRem, 0, realDtMs);
        activeStepMs = p.freezeDuringHitstop
          ? this.computeUnfrozenDurationMs(crossOffset, realDtMs)
          : Math.max(0, realDtMs - crossOffset);
        p.ageMs = activeStepMs;
      } else {
        activeStepMs = p.freezeDuringHitstop ? simDtMs : realDtMs;
        if (activeStepMs <= 0) {
          continue;
        }
        p.ageMs += activeStepMs;
      }

      if (p.ageMs + TIME_EPSILON_MS >= p.durationMs) {
        p.active = false;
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
        p.angle += p.spin * dtSec;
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
      const alpha = clamp(p.alpha * fadeIn * fadeOut, 0, 1);
      if (alpha <= 0.01) {
        continue;
      }

      ctx.save();
      ctx.globalAlpha = alpha;

      switch (p.kind) {
        case 'diamond':
        case 'converge_spark': {
          const sc = p.kind === 'converge_spark' ? 0.65 + 0.55 * (1 - t) : 1 - 0.25 * t;
          ctx.translate(p.x, p.y);
          ctx.rotate(p.angle);
          ctx.beginPath();
          traceDiamond(ctx, 0, 0, p.size * 0.72 * sc, p.size * 1.15 * sc);
          ctx.fillStyle = p.color;
          ctx.fill();
          ctx.strokeStyle = p.accentColor;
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
          ctx.fillStyle = p.color;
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
          ctx.fillStyle = p.color;
          ctx.fill();
          ctx.strokeStyle = p.accentColor;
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
          ctx.fillStyle = p.color;
          ctx.fill();
          ctx.strokeStyle = p.accentColor;
          ctx.lineWidth = 1.25;
          ctx.stroke();
          break;
        }

        case 'codex_shard': {
          // Framerate-independent golden ribbon wake trailing along Bezier tangent
          const wakeLen = 16 * Math.sin(t * Math.PI);
          if (wakeLen > 1) {
            ctx.beginPath();
            ctx.moveTo(p.x - Math.cos(p.angle) * wakeLen, p.y - Math.sin(p.angle) * wakeLen);
            ctx.lineTo(p.x, p.y);
            ctx.strokeStyle = withAlpha(p.accentColor, 0.75);
            ctx.lineWidth = 2;
            ctx.lineCap = 'round';
            ctx.stroke();
          }

          ctx.translate(p.x, p.y);
          ctx.rotate(p.angle);
          const sc = 0.85 + 0.35 * Math.sin(t * Math.PI);
          ctx.beginPath();
          traceDiamond(ctx, 0, 0, p.size * 1.25 * sc, p.size * 0.56 * sc);
          ctx.fillStyle = p.color;
          ctx.fill();
          ctx.strokeStyle = PALETTE.inkDeep;
          ctx.lineWidth = 1;
          ctx.stroke();
          break;
        }

        default:
          assertNever(p.kind);
      }

      ctx.restore();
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
    switch (effect.kind) {
      case 'strike_arc':
        this.drawStrikeArc(ctx, effect);
        break;
      case 'miss_ghost':
        this.drawMissGhost(ctx, effect);
        break;
      case 'frost_ring':
        this.drawFrostRing(ctx, effect);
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
        this.drawBindSuccess(ctx, effect);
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
    const t = clamp(effect.ageMs / effect.durationMs, 0, 1);
    const alpha = 1 - easeOutQuad(t);
    if (alpha <= 0.01) return;

    ctx.save();
    // Subtle ground directional telegraph line from attacker to defender
    if (t < 0.55) {
      const lineAlpha = (1 - t / 0.55) * 0.42;
      ctx.strokeStyle = withAlpha(effect.color, lineAlpha);
      ctx.lineWidth = effect.isHeavy ? 2 : 1.25;
      setLineDashSafe(ctx, [6, 5]);
      ctx.beginPath();
      ctx.moveTo(effect.sourceX, effect.sourceY + 34);
      ctx.lineTo(effect.x, effect.y + 34);
      ctx.stroke();
      setLineDashSafe(ctx, []);
    }

    // Crisp calligraphic geometric slash arc across target
    ctx.translate(effect.x, effect.y);
    ctx.rotate(effect.angle - 0.45);
    const radius = (34 + 18 * easeOutCubic(t)) * effect.scale;
    const sweep = Math.PI * (0.68 + 0.14 * t);

    ctx.lineCap = 'round';
    ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.85);
    ctx.lineWidth = (effect.isHeavy ? 8 : 5.5) * (1 - t * 0.45);
    ctx.beginPath();
    ctx.arc(0, 0, radius, -sweep * 0.5, sweep * 0.5);
    ctx.stroke();

    ctx.strokeStyle = withAlpha(effect.color, alpha);
    ctx.lineWidth = (effect.isHeavy ? 4.2 : 2.8) * (1 - t * 0.45);
    ctx.beginPath();
    ctx.arc(0, 0, radius, -sweep * 0.46, sweep * 0.46);
    ctx.stroke();

    // Central geometric 4-point star-diamond impact spark on crit / advantage
    if (effect.isHeavy) {
      const starR = (22 + 16 * easeOutCubic(t)) * effect.scale;
      const innerR = starR * 0.22;
      ctx.rotate(0.45);
      ctx.beginPath();
      ctx.moveTo(0, -starR);
      ctx.lineTo(innerR, -innerR);
      ctx.lineTo(starR, 0);
      ctx.lineTo(innerR, innerR);
      ctx.lineTo(0, starR);
      ctx.lineTo(-innerR, innerR);
      ctx.lineTo(-starR, 0);
      ctx.lineTo(-innerR, -innerR);
      ctx.closePath();
      ctx.fillStyle = withAlpha(effect.secondaryColor, alpha * 0.72);
      ctx.fill();
      ctx.strokeStyle = withAlpha(effect.color, alpha);
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }

    ctx.restore();
  }

  private drawMissGhost(ctx: CanvasRenderingContext2D, effect: StageEffect): void {
    const t = clamp(effect.ageMs / effect.durationMs, 0, 1);
    const ghostAlpha = 0.3 * (1 - t);
    if (ghostAlpha <= 0.005) return;

    ctx.save();
    ctx.translate(effect.x, effect.y);
    // Layered abstract ink-and-jade echo afterimage silhouette at 0.30 peak alpha
    ctx.beginPath();
    traceDiamond(ctx, 0, -2, 30, 40);
    ctx.fillStyle = withAlpha(effect.color, ghostAlpha);
    ctx.fill();
    ctx.strokeStyle = withAlpha(effect.secondaryColor, ghostAlpha * 1.15);
    ctx.lineWidth = 1.5;
    setLineDashSafe(ctx, [5, 4]);
    ctx.stroke();
    setLineDashSafe(ctx, []);

    // Subtle directional evade motion lines aligned with evade vector
    const slide = 10 + 10 * t;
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
    ctx.restore();
  }

  private drawFrostRing(ctx: CanvasRenderingContext2D, effect: StageEffect): void {
    const t = clamp(effect.ageMs / effect.durationMs, 0, 1);
    const e = easeOutCubic(t);
    const alpha = 1 - easeInOutQuad(t);
    if (alpha <= 0.01) return;

    const outerR = 36 + 74 * e;
    const innerR = 26 + 52 * e;

    ctx.save();
    ctx.translate(effect.x, effect.y);
    ctx.rotate(effect.angle + t * 0.35);

    // Expanding crisp frost ring
    ctx.beginPath();
    ctx.arc(0, 0, outerR, 0, Math.PI * 2);
    ctx.strokeStyle = withAlpha(effect.color, alpha * 0.95);
    ctx.lineWidth = Math.max(1.2, 3.6 * (1 - t * 0.65));
    ctx.stroke();

    // Inner fractured hexagonal jade ward silhouette expanding & splitting
    ctx.strokeStyle = withAlpha(effect.secondaryColor, alpha * 0.9);
    ctx.lineWidth = Math.max(1, 2.2 * (1 - t * 0.5));
    for (let side = 0; side < 6; side++) {
      const a0 = (side / 6) * Math.PI * 2 + 0.08;
      const a1 = ((side + 1) / 6) * Math.PI * 2 - 0.08;
      const splitOffset = 6 * e;
      const midA = (a0 + a1) * 0.5;
      const ox = Math.cos(midA) * splitOffset;
      const oy = Math.sin(midA) * splitOffset;
      ctx.beginPath();
      ctx.moveTo(ox + Math.cos(a0) * innerR, oy + Math.sin(a0) * innerR);
      ctx.lineTo(ox + Math.cos(a1) * innerR, oy + Math.sin(a1) * innerR);
      ctx.stroke();
    }

    ctx.restore();
  }

  private drawWeaknessGlyph(ctx: CanvasRenderingContext2D, effect: StageEffect): void {
    const dropT = clamp(effect.ageMs / WEAKNESS_DROP_MS, 0, 1);
    const fadeStart = WEAKNESS_DROP_MS;
    const alpha =
      effect.ageMs <= fadeStart
        ? clamp(effect.ageMs / 55, 0.25, 1)
        : 1 - clamp((effect.ageMs - fadeStart) / (effect.durationMs - fadeStart), 0, 1);
    if (alpha <= 0.01) return;

    const curY = effect.sourceY + effect.auxY * easeOutCubic(dropT);
    const crackSplit = 2.5 + 3.5 * easeOutQuad(dropT);
    const r = 16;

    ctx.save();
    ctx.translate(effect.x, curY);
    ctx.globalAlpha = alpha;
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
    ctx.moveTo(-6, -3);
    ctx.lineTo(0, 6);
    ctx.lineTo(6, -3);
    ctx.strokeStyle = effect.secondaryColor;
    ctx.lineWidth = 1.8;
    ctx.stroke();

    ctx.restore();
  }

  private drawCorrodeBurst(ctx: CanvasRenderingContext2D, effect: StageEffect): void {
    const t = clamp(effect.ageMs / effect.durationMs, 0, 1);
    const e = easeOutCubic(t);
    const alpha = (1 - t) * (t < 0.14 ? t / 0.14 : 1);
    if (alpha <= 0.01) return;

    const r = (24 + 34 * e) * effect.scale;
    ctx.save();
    ctx.translate(effect.x, effect.y);
    ctx.globalAlpha = alpha;
    ctx.lineCap = 'round';

    // Fractured twin C-crescent acid arcs echoing corrode clan silhouette
    ctx.strokeStyle = effect.color;
    ctx.lineWidth = effect.isHeavy ? 3.2 * (1 - t * 0.4) : 2.2 * (1 - t * 0.4);
    ctx.beginPath();
    ctx.arc(0, 0, r, effect.angle + 0.35, effect.angle + Math.PI * 1.15);
    ctx.stroke();

    ctx.strokeStyle = effect.secondaryColor;
    ctx.lineWidth = effect.isHeavy ? 2.1 : 1.5;
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.72, effect.angle + Math.PI * 1.35, effect.angle + Math.PI * 2.05);
    ctx.stroke();

    // Dissolving erosion beads orbiting rim
    const beadCount = effect.isHeavy ? 6 : 4;
    ctx.fillStyle = effect.color;
    for (let i = 0; i < beadCount; i += 1) {
      const a = effect.angle + (i / beadCount) * Math.PI * 2 + t * 0.8;
      const bx = Math.cos(a) * (r + 4 * e);
      const by = Math.sin(a) * (r * 0.85) + 10 * t;
      ctx.beginPath();
      ctx.arc(bx, by, 2.8 * (1 - t * 0.45), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawSealStamp(ctx: CanvasRenderingContext2D, effect: StageEffect): void {
    const dropT = clamp(effect.ageMs / 180, 0, 1);
    const fadeStart = effect.durationMs * 0.62;
    const alpha =
      effect.ageMs < fadeStart
        ? 1
        : 1 - clamp((effect.ageMs - fadeStart) / Math.max(1, effect.durationMs - fadeStart), 0, 1);
    if (alpha <= 0.01) return;

    const curY = effect.sourceY + effect.auxY * easeOutCubic(dropT);
    const half = (effect.isHeavy ? 20 : 17) * (1.16 - 0.16 * easeOutCubic(dropT));
    const cham = 5;

    ctx.save();
    ctx.translate(effect.x, curY);
    ctx.globalAlpha = alpha;

    // Chamfered square stone seal stamp frame
    const traceStamp = (s: number, c: number): void => {
      ctx.beginPath();
      ctx.moveTo(-s + c, -s);
      ctx.lineTo(s - c, -s);
      ctx.lineTo(s, -s + c);
      ctx.lineTo(s, s - c);
      ctx.lineTo(s - c, s);
      ctx.lineTo(-s + c, s);
      ctx.lineTo(-s, s - c);
      ctx.lineTo(-s, -s + c);
      ctx.closePath();
    };

    traceStamp(half, cham);
    ctx.fillStyle = withAlpha(PALETTE.inkDeep, 0.72);
    ctx.fill();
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
    ctx.restore();
  }

  private drawEchoWave(ctx: CanvasRenderingContext2D, effect: StageEffect): void {
    const t = clamp(effect.ageMs / effect.durationMs, 0, 1);
    const e = easeOutCubic(t);
    // Keep impact discharge rings crisp on frame 0 (including while frozen during hitstop).
    const alpha = (1 - t) * (t < 0.12 ? 0.65 + 0.35 * (t / 0.12) : 1);
    if (alpha <= 0.01) return;

    ctx.save();
    // Subtle harmonic tether line from caster to target on echo discharge
    if (
      effect.isHeavy &&
      t < 0.6 &&
      Math.hypot(effect.x - effect.sourceX, effect.y - effect.sourceY) > 24
    ) {
      const tetherAlpha = (1 - t / 0.6) * 0.58;
      ctx.strokeStyle = withAlpha(effect.color, tetherAlpha);
      ctx.lineWidth = 2;
      setLineDashSafe(ctx, [8, 5]);
      ctx.beginPath();
      ctx.moveTo(effect.sourceX, effect.sourceY);
      ctx.lineTo(effect.x, effect.y);
      ctx.stroke();
      setLineDashSafe(ctx, []);
    }

    // Concentric twin lunar chime ripple rings
    ctx.translate(effect.x, effect.y);
    const rOuter = (20 + 52 * e) * effect.scale;
    const rInner = (12 + 34 * easeOutQuad(t)) * effect.scale;

    ctx.strokeStyle = withAlpha(effect.color, alpha * 0.94);
    ctx.lineWidth = (effect.isHeavy ? 3.0 : 2.0) * (1 - t * 0.45);
    ctx.beginPath();
    ctx.arc(0, 0, rOuter, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = withAlpha(effect.secondaryColor, alpha * 0.78);
    ctx.lineWidth = 1.6 * (1 - t * 0.4);
    ctx.beginPath();
    ctx.arc(0, 0, rInner, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  private drawEmberFlare(ctx: CanvasRenderingContext2D, effect: StageEffect): void {
    const t = clamp(effect.ageMs / effect.durationMs, 0, 1);
    const e = easeOutCubic(t);
    const alpha = (1 - t) * (t < 0.14 ? t / 0.14 : 1);
    if (alpha <= 0.01) return;

    const rx = (22 + 38 * e) * effect.scale;
    const ry = rx * 0.34;
    ctx.save();
    ctx.translate(effect.x, effect.y);

    // Brazier ground flare ring
    ctx.beginPath();
    traceEllipseSafe(ctx, 0, 0, rx, ry);
    ctx.fillStyle = withAlpha(effect.color, alpha * 0.16);
    ctx.fill();
    ctx.strokeStyle = withAlpha(effect.color, alpha * 0.9);
    ctx.lineWidth = 2.2 * (1 - t * 0.45);
    ctx.stroke();

    // Rising three-pointed ember spire silhouette
    const liftY = -26 * e;
    const spireH = (24 + 14 * e) * effect.scale;
    ctx.beginPath();
    ctx.moveTo(-16, liftY + 4);
    ctx.lineTo(-9, liftY - spireH * 0.6);
    ctx.lineTo(-4, liftY - 2);
    ctx.lineTo(0, liftY - spireH);
    ctx.lineTo(4, liftY - 2);
    ctx.lineTo(9, liftY - spireH * 0.6);
    ctx.lineTo(16, liftY + 4);
    ctx.strokeStyle = withAlpha(effect.secondaryColor, alpha * 0.85);
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.restore();
  }

  private drawHealRipple(ctx: CanvasRenderingContext2D, effect: StageEffect): void {
    const t = clamp(effect.ageMs / effect.durationMs, 0, 1);
    const e = easeOutCubic(t);
    const alpha = (1 - t) * (t < 0.15 ? t / 0.15 : 1);
    if (alpha <= 0.01) return;

    const rx = 20 + 54 * e;
    const ry = rx * 0.36;

    ctx.save();
    ctx.translate(effect.x, effect.y);

    // Soft outer ground ripple (allyTeal)
    ctx.beginPath();
    traceEllipseSafe(ctx, 0, 0, rx, ry);
    ctx.fillStyle = withAlpha(effect.color, alpha * 0.14);
    ctx.fill();
    ctx.strokeStyle = withAlpha(effect.color, alpha * 0.9);
    ctx.lineWidth = 2.2 * (1 - t * 0.45);
    ctx.stroke();

    // Inner jadeBright echo ripple
    ctx.beginPath();
    traceEllipseSafe(ctx, 0, 0, rx * 0.64, ry * 0.64);
    ctx.strokeStyle = withAlpha(effect.secondaryColor, alpha * 0.72);
    ctx.lineWidth = 1.3;
    ctx.stroke();

    ctx.restore();
  }

  private drawSwapPedestal(ctx: CanvasRenderingContext2D, effect: StageEffect): void {
    const t = clamp(effect.ageMs / effect.durationMs, 0, 1);
    const e = easeOutCubic(t);
    const alpha = t < 0.18 ? t / 0.18 : 1 - (t - 0.18) / 0.82;
    if (alpha <= 0.01) return;

    const rx = 26 + 44 * e;
    const ry = rx * 0.38;

    ctx.save();
    ctx.translate(effect.x, effect.y);

    // Amber pedestal carved seal ring
    ctx.beginPath();
    traceEllipseSafe(ctx, 0, 0, rx, ry);
    ctx.strokeStyle = withAlpha(effect.color, alpha * 0.92);
    ctx.lineWidth = 2.2;
    ctx.stroke();

    ctx.beginPath();
    traceEllipseSafe(ctx, 0, 0, rx * 0.76, ry * 0.76);
    ctx.strokeStyle = withAlpha(effect.secondaryColor, alpha * 0.68);
    ctx.lineWidth = 1.2;
    setLineDashSafe(ctx, [7, 5]);
    ctx.stroke();
    setLineDashSafe(ctx, []);

    // 4 rotating pedestal diamond notches
    for (let i = 0; i < 4; i++) {
      const a = effect.angle + (i / 4) * Math.PI * 2 + t * 1.4;
      const nx = Math.cos(a) * rx;
      const ny = Math.sin(a) * ry;
      ctx.beginPath();
      traceDiamond(ctx, nx, ny, 4.2, 3.2);
      ctx.fillStyle = withAlpha(effect.secondaryColor, alpha);
      ctx.fill();
    }

    ctx.restore();
  }

  private drawBindAttempt(ctx: CanvasRenderingContext2D, effect: StageEffect): void {
    const convergeT = clamp(effect.ageMs / BIND_CONVERGE_MS, 0, 1);
    const isHold = effect.ageMs >= BIND_CONVERGE_MS;
    const holdDuration = Math.max(1, effect.durationMs - BIND_CONVERGE_MS);
    const holdT = isHold ? clamp((effect.ageMs - BIND_CONVERGE_MS) / holdDuration, 0, 1) : 0;

    const convergeEase = easeOutCubic(convergeT);
    const outerR = 112 - 44 * convergeEase; // 112px -> 68px
    const innerR = 88 - 38 * convergeEase; // 88px -> 50px
    const alpha = clamp(effect.ageMs / 90, 0.15, 1) * (holdT > 0.85 ? 1 - (holdT - 0.85) / 0.15 : 1);
    if (alpha <= 0.01) return;

    ctx.save();
    ctx.translate(effect.x, effect.y);

    // 1. Four converging ink lock rays from corners
    const cornerStart = 148;
    const rayTip = outerR + 6 + (1 - convergeEase) * 44;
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

      // Corner lock diamond pin
      ctx.beginPath();
      traceDiamond(ctx, ex, ey, 4, 4);
      ctx.fillStyle = withAlpha(PALETTE.amberBright, alpha);
      ctx.fill();
    }

    // 2. Outer amberMuted notched 8-direction ring (clockwise)
    ctx.save();
    ctx.rotate(effect.angle + convergeEase * 1.15 + holdT * 0.12);
    ctx.beginPath();
    ctx.arc(0, 0, outerR, 0, Math.PI * 2);
    ctx.strokeStyle = withAlpha(effect.secondaryColor, alpha * 0.95);
    ctx.lineWidth = 2.4;
    ctx.stroke();

    for (let dirIdx = 0; dirIdx < 8; dirIdx++) {
      const a = (dirIdx / 8) * Math.PI * 2;
      const tickLen = dirIdx % 2 === 0 ? 9 : 5;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * (outerR - tickLen * 0.5), Math.sin(a) * (outerR - tickLen * 0.5));
      ctx.lineTo(Math.cos(a) * (outerR + tickLen * 0.5), Math.sin(a) * (outerR + tickLen * 0.5));
      ctx.strokeStyle = withAlpha(
        dirIdx % 2 === 0 ? PALETTE.amberPrimary : PALETTE.amberMuted,
        alpha,
      );
      ctx.lineWidth = dirIdx % 2 === 0 ? 2 : 1.3;
      ctx.stroke();
    }
    ctx.restore();

    // 3. Inner counter-rotating amberPrimary segmented arc ring
    ctx.save();
    ctx.rotate(-effect.angle - convergeEase * 1.75 - holdT * 0.18);
    ctx.strokeStyle = withAlpha(effect.color, alpha * 0.92);
    ctx.lineWidth = 2.2;
    for (let seg = 0; seg < 4; seg++) {
      const startA = (seg / 4) * Math.PI * 2 + 0.16;
      const endA = ((seg + 1) / 4) * Math.PI * 2 - 0.16;
      ctx.beginPath();
      ctx.arc(0, 0, innerR, startA, endA);
      ctx.stroke();
    }
    ctx.restore();

    // 4. Visual progress arc filling clockwise to bindChancePct during lock hold
    const progressSweepRatio =
      (effect.bindChancePct / 100) * (isHold ? 0.35 + 0.65 * easeOutCubic(holdT) : 0.35 * convergeEase);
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
      ctx.fillStyle = withAlpha(PALETTE.textPrimary, alpha);
      ctx.fill();
    }

    ctx.restore();
  }

  private drawBindSuccess(ctx: CanvasRenderingContext2D, effect: StageEffect): void {
    const t = clamp(effect.ageMs / effect.durationMs, 0, 1);
    const stampIn = clamp(t / 0.25, 0, 1);
    const alpha = t < 0.7 ? 1 : 1 - (t - 0.7) / 0.3;
    if (alpha <= 0.01) return;

    // 1. Central carved solid seal flare at targetPos
    ctx.save();
    ctx.translate(effect.x, effect.y);
    const stampScale = 1.32 - 0.32 * easeOutCubic(stampIn);
    ctx.scale(stampScale, stampScale);
    ctx.globalAlpha = alpha;

    // Expanding warm golden aura ring
    const ringR = 36 + 34 * easeOutCubic(t);
    ctx.beginPath();
    ctx.arc(0, 0, ringR, 0, Math.PI * 2);
    ctx.strokeStyle = withAlpha(effect.color, 0.78 * (1 - t * 0.5));
    ctx.lineWidth = 2.4;
    ctx.stroke();

    // Carved square seal outer border + solid inner amberBright emblem
    const half = 22;
    ctx.fillStyle = withAlpha(PALETTE.inkDeep, 0.84);
    ctx.fillRect(-half - 3, -half - 3, (half + 3) * 2, (half + 3) * 2);

    ctx.fillStyle = effect.color;
    ctx.fillRect(-half, -half, half * 2, half * 2);

    ctx.strokeStyle = PALETTE.textOnAmber;
    ctx.lineWidth = 2;
    ctx.strokeRect(-half + 4, -half + 4, (half - 4) * 2, (half - 4) * 2);

    // Inner carved geometric star-diamond inside the seal stamp
    ctx.beginPath();
    traceDiamond(ctx, 0, 0, 9, 9);
    ctx.fillStyle = PALETTE.textOnAmber;
    ctx.fill();
    ctx.beginPath();
    traceDiamond(ctx, 0, 0, 4, 4);
    ctx.fillStyle = effect.color;
    ctx.fill();
    ctx.restore();

    // 2. Arrival dual-ring warm amber ripple at codexButtonPos (synced with arriving shards)
    if (t >= 0.5) {
      const arrivalT = clamp((t - 0.5) / 0.5, 0, 1);
      const arrivalAlpha = 1 - arrivalT;
      const r1 = 10 + 32 * easeOutCubic(arrivalT);
      const r2 = 6 + 22 * easeOutCubic(arrivalT);

      ctx.save();
      ctx.translate(effect.auxX, effect.auxY);
      ctx.beginPath();
      ctx.arc(0, 0, r1, 0, Math.PI * 2);
      ctx.strokeStyle = withAlpha(PALETTE.amberPrimary, arrivalAlpha * 0.9);
      ctx.lineWidth = 2.2;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(0, 0, r2, 0, Math.PI * 2);
      ctx.strokeStyle = withAlpha(PALETTE.amberBright, arrivalAlpha);
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.restore();
    }
  }

  private drawBindFailRage(ctx: CanvasRenderingContext2D, effect: StageEffect): void {
    const t = clamp(effect.ageMs / effect.durationMs, 0, 1);
    const e = easeOutCubic(t);
    const alpha = 1 - easeInOutQuad(t);
    if (alpha <= 0.01) return;

    ctx.save();
    ctx.translate(effect.x, effect.y);

    // 1. Three jagged fractured bronze/coral arcs flying outward
    const baseR = 54;
    for (let i = 0; i < 3; i++) {
      const centerAngle = effect.angle + (i * Math.PI * 2) / 3;
      const flyDist = 42 * e;
      const spin = (i % 2 === 0 ? 1 : -1) * 0.45 * e;
      const ox = Math.cos(centerAngle) * flyDist;
      const oy = Math.sin(centerAngle) * flyDist;

      ctx.save();
      ctx.translate(ox, oy);
      ctx.rotate(spin);

      const startA = centerAngle - 0.56;
      const endA = centerAngle + 0.56;
      ctx.strokeStyle = withAlpha(i === 1 ? effect.secondaryColor : effect.color, alpha);
      ctx.lineWidth = 3.2;
      ctx.lineCap = 'butt';
      ctx.beginPath();
      ctx.arc(0, 0, baseR, startA, endA);
      ctx.stroke();

      // Jagged fracture teeth at both broken ends of the arc
      for (const tipA of [startA, endA]) {
        const tx = Math.cos(tipA) * baseR;
        const ty = Math.sin(tipA) * baseR;
        const nx = Math.cos(tipA);
        const ny = Math.sin(tipA);
        ctx.beginPath();
        ctx.moveTo(tx - nx * 6, ty - ny * 6);
        ctx.lineTo(tx + nx * 8, ty + ny * 8);
        ctx.strokeStyle = withAlpha(PALETTE.amberPrimary, alpha * 0.85);
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.restore();
    }

    // 2. Rising sharp rage fangs above target
    const riseY = -36 - 28 * e;
    const fangOffsets = [-22, 0, 22] as const;
    for (let i = 0; i < fangOffsets.length; i++) {
      const fx = fangOffsets[i] ?? 0;
      const fangH = i === 1 ? 18 : 13;
      const fangW = i === 1 ? 7 : 5.5;
      const fy = riseY - (i === 1 ? 6 : 0);

      ctx.beginPath();
      ctx.moveTo(fx, fy - fangH);
      ctx.lineTo(fx + fangW, fy + 2);
      ctx.lineTo(fx, fy - 4);
      ctx.lineTo(fx - fangW, fy + 2);
      ctx.closePath();
      ctx.fillStyle = withAlpha(i === 1 ? effect.color : effect.secondaryColor, alpha);
      ctx.fill();
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.9);
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }

    ctx.restore();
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
      ctx.save();
      let drewCached = false;
      if (typeof document !== 'undefined' && typeof ctx.drawImage === 'function') {
        this.ensureBossVignetteCache(width, height);
        if (this.bossVignetteCache !== null) {
          ctx.globalAlpha *= clamp(vignetteAlpha / 0.72, 0, 1);
          ctx.drawImage(this.bossVignetteCache.canvas, 0, 0);
          drewCached = true;
        }
      }
      if (!drewCached) {
        if (typeof ctx.createRadialGradient === 'function') {
          const cx = width * 0.5;
          const cy = height * 0.5;
          const innerR = Math.min(width, height) * 0.24;
          const outerR = Math.hypot(cx, cy);
          const grad = ctx.createRadialGradient(cx, cy, innerR, cx, cy, outerR);
          grad.addColorStop(0, withAlpha(PALETTE.bgAbyss, 0));
          grad.addColorStop(1, withAlpha(PALETTE.bgAbyss, vignetteAlpha));
          ctx.fillStyle = grad;
          ctx.fillRect(0, 0, width, height);
        } else {
          ctx.fillStyle = withAlpha(PALETTE.bgAbyss, vignetteAlpha * 0.55);
          ctx.fillRect(0, 0, width, height);
        }
      }
      ctx.restore();
    }

    // Horizontal ink band & ceremonial seal title (350..1450ms)
    if (age < BOSS_VIGNETTE_IN_MS) {
      return;
    }

    let bandAlpha = 1;
    let unfold = 1;
    if (age < BOSS_VIGNETTE_IN_MS + 140) {
      const inT = clamp((age - BOSS_VIGNETTE_IN_MS) / 140, 0, 1);
      const easeIn = easeOutCubic(inT);
      unfold = this.reducedMotion ? 1 : easeIn;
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

    ctx.save();
    ctx.globalAlpha = bandAlpha;

    // 86% bgAbyss ink band
    ctx.fillStyle = withAlpha(PALETTE.bgAbyss, 0.86);
    ctx.fillRect(bandLeft, bandTop, bandWidth, bandHeight);

    // Crisp 1px amberPrimary top & bottom hairlines
    ctx.fillStyle = PALETTE.amberPrimary;
    ctx.fillRect(bandLeft, bandTop, bandWidth, 1);
    ctx.fillRect(bandLeft, bandTop + bandHeight - 1, bandWidth, 1);

    // Clip watermark, seal badge, and boss title cleanly inside the unfolding ink band
    if (typeof ctx.rect === 'function' && typeof ctx.clip === 'function') {
      ctx.beginPath();
      ctx.rect(bandLeft, bandTop, bandWidth, bandHeight);
      ctx.clip();
    }

    // Faint bronze-amber astrolabe watermark behind title
    const cx = width * 0.5;
    ctx.save();
    ctx.translate(cx, bandCenterY);
    ctx.rotate(this.reducedMotion ? effect.seedPhase : effect.seedPhase + (age / 1000) * 0.25);
    ctx.strokeStyle = withAlpha(PALETTE.amberMuted, 0.32);
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(0, 0, bandHeight * 0.44, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // Ceremonial dangerCoral seal badge ("镇庭首领") above/aligned with title
    const badgeFontSize = safeFontSize(14);
    const badgeText = '镇庭首领';
    ctx.font = `700 ${badgeFontSize}px ${FONT_SERIF}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const badgeTextW = measureTextWidthSafe(ctx, badgeText, badgeFontSize);
    const badgeW = Math.max(82, Math.round(badgeTextW + 22));
    const badgeH = 24;
    const badgeY = bandTop + 24;
    const badgeLeft = Math.round(cx - badgeW * 0.5);

    ctx.fillStyle = PALETTE.dangerCoral;
    ctx.fillRect(badgeLeft, Math.round(badgeY - badgeH * 0.5), badgeW, badgeH);
    ctx.strokeStyle = PALETTE.amberBright;
    ctx.lineWidth = 1;
    ctx.strokeRect(
      badgeLeft - 2,
      Math.round(badgeY - badgeH * 0.5) - 2,
      badgeW + 4,
      badgeH + 4,
    );

    ctx.fillStyle = PALETTE.textOnAmber;
    if (typeof ctx.fillText === 'function') {
      ctx.fillText(badgeText, cx, badgeY + 0.5);
    }

    // 32px serif boss title (`event.label`)
    const titleFontSize = safeFontSize(32);
    ctx.font = `700 ${titleFontSize}px ${FONT_SERIF}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const titleY = bandTop + bandHeight - 32;
    const maxTitleW = Math.max(40, width - VIEWPORT.safePadding * 2);
    drawOutlinedText(ctx, effect.label, cx, titleY, PALETTE.textPrimary, 4.5, maxTitleW);

    ctx.restore();
  }

  private drawCallout(
    ctx: CanvasRenderingContext2D,
    callout: FloatingCallout,
    width: number,
    height: number,
  ): void {
    const age = callout.ageMs;
    const total = callout.durationMs;
    if (age < 0 || age >= total) {
      return;
    }

    const isMinor = callout.tier === 'minor';
    const fadeStart = computeCalloutFadeStartMs(total);
    const yOffset = this.computeCalloutOffsetY(age, total);
    let scale = 1;
    let alpha = 1;

    if (this.reducedMotion) {
      // Gentle fade-in-place without bouncy overshoot or vertical hop
      if (age < 140) {
        alpha = clamp(age / 140, 0, 1);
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

    if (isMinor) {
      alpha *= 0.82;
    }

    if (alpha <= 0.01) {
      return;
    }

    const fontSize = safeFontSize(callout.fontSize);
    const strokeWidth = isMinor
      ? Math.max(2.6, fontSize * 0.19)
      : Math.max(3.5, fontSize * 0.2);
    const fontWeight = isMinor ? 600 : 700;
    const fontStack = callout.banner ? FONT_SERIF : `${FONT_MONO}, ${FONT_SANS}`;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.font = `${fontWeight} ${fontSize}px ${fontStack}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const textW = measureTextWidthSafe(ctx, callout.text, fontSize);
    const padX = 18;
    const emblemSize = callout.element !== null ? Math.max(16, Math.round(fontSize * 0.78)) : 0;
    const gap = callout.element !== null ? 6 : 0;
    const contentW = callout.banner
      ? textW + padX * 2
      : callout.element !== null
        ? emblemSize + gap + textW + strokeWidth
        : textW + strokeWidth;
    const contentH = callout.banner
      ? fontSize + 14
      : Math.max(fontSize, emblemSize) + strokeWidth;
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
      ctx.fillStyle = withAlpha(PALETTE.bgAbyss, 0.84);
      ctx.fillRect(-boxW * 0.5, -boxH * 0.5, boxW, boxH);
      ctx.fillStyle = PALETTE.amberPrimary;
      ctx.fillRect(-boxW * 0.5, -boxH * 0.5, boxW, 1);
      ctx.fillRect(-boxW * 0.5, boxH * 0.5 - 1, boxW, 1);
    }

    const maxTextW = Math.max(32, width - safePad * 2 - (callout.banner ? padX * 2 : 0));

    if (callout.element !== null) {
      const totalW = emblemSize + gap + textW;
      const emblemX = -totalW * 0.5 + emblemSize * 0.5;
      const textCenterX = emblemX + emblemSize * 0.5 + gap + textW * 0.5;

      // Dark ink backing circle so 1-bit WuXing emblem pops cleanly over bright facets
      ctx.beginPath();
      ctx.arc(emblemX, 0, emblemSize * 0.56, 0, Math.PI * 2);
      ctx.fillStyle = withAlpha(PALETTE.inkDeep, 0.88);
      ctx.fill();

      drawElementEmblem(ctx, callout.element, emblemX, 0, emblemSize, {
        color: ELEMENT_COLORS[callout.element],
      });

      drawOutlinedText(ctx, callout.text, textCenterX, 0, callout.color, strokeWidth, maxTextW);
    } else {
      drawOutlinedText(ctx, callout.text, 0, 0, callout.color, strokeWidth, maxTextW);
    }

    ctx.restore();
  }
}
