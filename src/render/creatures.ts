/**
 * Procedural Layered Ink-and-Jade Geometric Creature Renderer for Nightcodex (夜谱).
 *
 * Art direction:
 * - Eastern fantasy nocturnal ruins — abstract carved sumi-ink stone plates,
 *   luminous celadon-jade reliefs, restrained warm amber & WuXing mineral inlays,
 *   and smoothly bobbing floating geometric runes.
 * - Four structurally unmistakable clan silhouettes even at 32x32 pixels:
 *   1. corrode (蚀渊族): Asymmetrical fractured C-crescent arc + exiting erosion beads
 *   2. seal    (刻印族): Chamfered square stamp monolith + flanking hanging jade tablets
 *   3. echo    (幽鸣族): Concentric twin lunar chime rings + floating vertical spindle
 *   4. ember   (残薪族): Three-pointed upward spire crown over flat brazier + rising sparks
 *
 * Pure presentation layer: deterministic visual variation via FNV-1a + Mulberry32,
 * zero gameplay logic, zero external assets.
 */

import { CLAN_COLORS, ELEMENT_COLORS, PALETTE, withAlpha } from './palette';
import type { ClanId, ElementId } from './palette';
import { SPRITE_NORMALIZED, createVisualRng, hashVisualSeed } from './coords';
import { drawElementEmblem } from './emblems';

export interface CreatureRenderSpec {
  readonly speciesId: string;
  readonly clan: ClanId;
  readonly element: ElementId;
  readonly affixes?: readonly string[];
  readonly isBoss?: boolean;
  readonly undiscovered?: boolean;
  readonly facing?: 'right' | 'left';
  readonly hitFlash?: number;
}

type StyleIndex4 = 0 | 1 | 2 | 3;
type StyleIndex3 = 0 | 1 | 2;
type RenderPass = 'full' | 'undiscovered' | 'flash';
type Vec2 = readonly [number, number];

interface SpeciesVisualGenome {
  readonly phase: number;
  readonly aspectX: number;
  readonly aspectY: number;
  readonly crownStyle: StyleIndex4;
  readonly apertureStyle: StyleIndex4;
  readonly runeStyle: StyleIndex4;
  readonly flankVariant: StyleIndex3;
  readonly poiseTilt: number;
}

interface RenderMetrics {
  readonly size: number;
  readonly r: number;
  readonly isTiny: boolean;
  readonly isLarge: boolean;
  readonly rimWidth: number;
  readonly fineStroke: number;
  readonly timeSec: number;
  readonly breathY: number;
  readonly breathScale: number;
  readonly clanColor: string;
  readonly elementColor: string;
  readonly isBoss: boolean;
  readonly undiscovered: boolean;
  readonly flash: number;
}

function toStyleIndex4(val: number): StyleIndex4 {
  const idx = Math.floor(val * 4) % 4;
  if (idx === 1) return 1;
  if (idx === 2) return 2;
  if (idx === 3) return 3;
  return 0;
}

function toStyleIndex3(val: number): StyleIndex3 {
  const idx = Math.floor(val * 3) % 3;
  if (idx === 1) return 1;
  if (idx === 2) return 2;
  return 0;
}

const SPECIES_GENOME_CACHE = new Map<string, SpeciesVisualGenome>();
const MAX_SPECIES_GENOME_CACHE = 512;

function deriveSpeciesGenome(speciesId: string): SpeciesVisualGenome {
  const cached = SPECIES_GENOME_CACHE.get(speciesId);
  if (cached !== undefined) {
    return cached;
  }
  const seed = hashVisualSeed(speciesId);
  const rng = createVisualRng(seed);
  const phase = rng() * Math.PI * 2;
  // Constrain aspect shift to +/-9% (within +/-12%) so clan silhouettes remain unmistakable.
  const aspectX = 0.91 + rng() * 0.18;
  const aspectY = 0.91 + rng() * 0.18;
  const crownStyle = toStyleIndex4(rng());
  const apertureStyle = toStyleIndex4(rng());
  const runeStyle = toStyleIndex4(rng());
  const flankVariant = toStyleIndex3(rng());
  const poiseTilt = (rng() - 0.5) * 0.08;

  const genome: SpeciesVisualGenome = {
    phase,
    aspectX,
    aspectY,
    crownStyle,
    apertureStyle,
    runeStyle,
    flankVariant,
    poiseTilt,
  };
  if (SPECIES_GENOME_CACHE.size >= MAX_SPECIES_GENOME_CACHE) {
    SPECIES_GENOME_CACHE.clear();
  }
  SPECIES_GENOME_CACHE.set(speciesId, genome);
  return genome;
}

function createMetrics(
  spec: CreatureRenderSpec,
  size: number,
  timeSec: number,
  genome: SpeciesVisualGenome,
): RenderMetrics {
  const r = size * SPRITE_NORMALIZED.radiusFactor;
  const isTiny = size <= 40;
  const isLarge = size >= 96;
  const rimWidth = isTiny ? Math.max(1.6, size * 0.052) : Math.max(1.5, size * 0.025);
  const fineStroke = isTiny ? Math.max(1.2, size * 0.038) : Math.max(1.0, size * 0.015);
  const breathWave = Math.sin(timeSec * 2.1 + genome.phase);
  const breathY = breathWave * 0.03 * r;
  const breathScale = 1 + breathWave * 0.014;
  const flash =
    typeof spec.hitFlash === 'number' && Number.isFinite(spec.hitFlash)
      ? Math.max(0, Math.min(1, spec.hitFlash))
      : 0;

  return {
    size,
    r,
    isTiny,
    isLarge,
    rimWidth,
    fineStroke,
    timeSec,
    breathY,
    breathScale,
    clanColor: CLAN_COLORS[spec.clan],
    elementColor: ELEMENT_COLORS[spec.element],
    isBoss: Boolean(spec.isBoss),
    undiscovered: Boolean(spec.undiscovered),
    flash,
  };
}

function tracePolygon(ctx: CanvasRenderingContext2D, points: readonly Vec2[]): void {
  const first = points[0];
  if (!first) return;
  ctx.beginPath();
  ctx.moveTo(first[0], first[1]);
  for (let i = 1; i < points.length; i++) {
    const pt = points[i];
    if (pt) {
      ctx.lineTo(pt[0], pt[1]);
    }
  }
  ctx.closePath();
}

function traceChamferedRect(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  halfW: number,
  halfH: number,
  chamfer: number,
): void {
  const c = Math.max(0, Math.min(chamfer, halfW * 0.65, halfH * 0.65));
  const left = cx - halfW;
  const right = cx + halfW;
  const top = cy - halfH;
  const bottom = cy + halfH;

  ctx.beginPath();
  ctx.moveTo(left + c, top);
  ctx.lineTo(right - c, top);
  ctx.lineTo(right, top + c);
  ctx.lineTo(right, bottom - c);
  ctx.lineTo(right - c, bottom);
  ctx.lineTo(left + c, bottom);
  ctx.lineTo(left, bottom - c);
  ctx.lineTo(left, top + c);
  ctx.closePath();
}

function traceDiamond(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  halfW: number,
  halfH: number,
): void {
  ctx.beginPath();
  ctx.moveTo(cx, cy - halfH);
  ctx.lineTo(cx + halfW, cy);
  ctx.lineTo(cx, cy + halfH);
  ctx.lineTo(cx - halfW, cy);
  ctx.closePath();
}

function traceHexagon(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  halfW: number,
  halfH: number,
): void {
  const shoulderY = halfH * 0.48;
  ctx.beginPath();
  ctx.moveTo(cx, cy - halfH);
  ctx.lineTo(cx + halfW, cy - shoulderY);
  ctx.lineTo(cx + halfW, cy + shoulderY);
  ctx.lineTo(cx, cy + halfH);
  ctx.lineTo(cx - halfW, cy + shoulderY);
  ctx.lineTo(cx - halfW, cy - shoulderY);
  ctx.closePath();
}

const MAX_CACHED_GRADIENTS_PER_CTX = 96;
let gradientCacheByCtx = new WeakMap<CanvasRenderingContext2D, Map<string, CanvasGradient>>();

function getCachedGradient(
  ctx: CanvasRenderingContext2D,
  key: string,
  create: () => CanvasGradient,
): CanvasGradient {
  let cache = gradientCacheByCtx.get(ctx);
  if (cache === undefined) {
    cache = new Map<string, CanvasGradient>();
    gradientCacheByCtx.set(ctx, cache);
  }
  const existing = cache.get(key);
  if (existing !== undefined) {
    return existing;
  }
  const created = create();
  if (cache.size >= MAX_CACHED_GRADIENTS_PER_CTX) {
    cache.clear();
  }
  cache.set(key, created);
  return created;
}

function makeInkGradient(ctx: CanvasRenderingContext2D, topY: number, botY: number): CanvasGradient {
  const key = `ink:${Math.round(topY * 2)}:${Math.round(botY * 2)}`;
  return getCachedGradient(ctx, key, () => {
    const grad = ctx.createLinearGradient(0, topY, 0, botY);
    grad.addColorStop(0, PALETTE.inkMid);
    grad.addColorStop(0.42, PALETTE.inkDeep);
    grad.addColorStop(1, PALETTE.bgAbyss);
    return grad;
  });
}

function makeJadeGradient(ctx: CanvasRenderingContext2D, topY: number, botY: number): CanvasGradient {
  const key = `jade:${Math.round(topY * 2)}:${Math.round(botY * 2)}`;
  return getCachedGradient(ctx, key, () => {
    const grad = ctx.createLinearGradient(0, topY, 0, botY);
    grad.addColorStop(0, PALETTE.jadeBright);
    grad.addColorStop(0.32, PALETTE.jadeMid);
    grad.addColorStop(1, PALETTE.jadeDark);
    return grad;
  });
}

const WARM_IVORY_FLASH = '#FFF6DF';
const DASH_EMPTY: number[] = [];
const SCRATCH_DASH_PAIR: [number, number] = [3, 2];

function makeFlashGradient(ctx: CanvasRenderingContext2D, r: number): CanvasGradient {
  const key = `flash:${Math.round(r * 2)}`;
  return getCachedGradient(ctx, key, () => {
    const grad = ctx.createRadialGradient(0, -r * 0.1, r * 0.05, 0, 0, r * 1.08);
    grad.addColorStop(0, withAlpha(PALETTE.textPrimary, 0.94));
    grad.addColorStop(0.52, withAlpha(WARM_IVORY_FLASH, 0.88));
    grad.addColorStop(1, withAlpha(PALETTE.amberBright, 0.76));
    return grad;
  });
}

function strokeUndiscoveredHull(ctx: CanvasRenderingContext2D, m: RenderMetrics): void {
  ctx.fillStyle = PALETTE.inkDeep;
  ctx.fill();
  ctx.save();
  ctx.setLineDash(DASH_EMPTY);
  ctx.strokeStyle = withAlpha(PALETTE.borderStrong, m.isTiny ? 0.96 : 0.94);
  ctx.lineWidth = m.isTiny ? Math.max(1.5, m.rimWidth * 0.92) : Math.max(1.4, m.rimWidth * 0.92);
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.restore();
}

function strokeUndiscoveredInnerContour(ctx: CanvasRenderingContext2D, m: RenderMetrics): void {
  if (m.isTiny) return;
  ctx.save();
  SCRATCH_DASH_PAIR[0] = Math.max(2.5, m.r * 0.1);
  SCRATCH_DASH_PAIR[1] = Math.max(2, m.r * 0.07);
  ctx.setLineDash(SCRATCH_DASH_PAIR);
  ctx.strokeStyle = withAlpha(PALETTE.borderStrong, 0.45);
  ctx.lineWidth = Math.max(1.0, m.fineStroke);
  ctx.stroke();
  ctx.restore();
}

function fillAndStrokeFlash(ctx: CanvasRenderingContext2D, m: RenderMetrics): void {
  ctx.save();
  ctx.globalAlpha *= m.flash;
  ctx.fillStyle = makeFlashGradient(ctx, m.r);
  ctx.fill();
  ctx.restore();
  ctx.strokeStyle = withAlpha(WARM_IVORY_FLASH, m.flash * 0.88);
  ctx.lineWidth = Math.max(1.5, m.rimWidth * 1.0);
  ctx.stroke();
}

function drawGroundShadow(ctx: CanvasRenderingContext2D, m: RenderMetrics, clan: ClanId): void {
  if (m.isTiny) return;
  const isLevitating = clan === 'echo';
  const shadowY = SPRITE_NORMALIZED.groundY * m.r;
  const rx = m.r * (isLevitating ? 0.44 : 0.62);
  const ry = m.r * (isLevitating ? 0.08 : 0.11);

  ctx.save();
  ctx.beginPath();
  ctx.ellipse(0, shadowY, rx, ry, 0, 0, Math.PI * 2);
  const baseAlpha = m.undiscovered ? (isLevitating ? 0.28 : 0.42) : (isLevitating ? 0.36 : 0.54);
  ctx.fillStyle = withAlpha(PALETTE.bgAbyss, baseAlpha);
  ctx.fill();

  if (!m.undiscovered) {
    ctx.beginPath();
    ctx.ellipse(0, shadowY, rx * 0.56, ry * 0.42, 0, 0, Math.PI * 2);
    ctx.fillStyle = withAlpha(m.clanColor, isLevitating ? 0.11 : 0.14);
    ctx.fill();
  }
  ctx.restore();
}

function drawApertureGlyph(
  ctx: CanvasRenderingContext2D,
  style: StyleIndex4,
  cx: number,
  cy: number,
  scale: number,
  elementColor: string,
  clanColor: string,
  m: RenderMetrics,
): void {
  ctx.save();
  if (style === 0) {
    traceDiamond(ctx, cx, cy, scale * 0.72, scale);
  } else if (style === 1) {
    tracePolygon(ctx, [
      [cx, cy - scale * 1.05],
      [cx + scale * 0.34, cy - scale * 0.3],
      [cx + scale * 0.24, cy + scale * 0.45],
      [cx, cy + scale * 1.05],
      [cx - scale * 0.24, cy + scale * 0.45],
      [cx - scale * 0.34, cy - scale * 0.3],
    ]);
  } else if (style === 2) {
    traceChamferedRect(ctx, cx, cy, scale * 0.48, scale * 0.88, scale * 0.18);
  } else {
    traceHexagon(ctx, cx, cy, scale * 0.68, scale * 0.96);
  }

  ctx.fillStyle = PALETTE.inkDeep;
  ctx.fill();
  ctx.strokeStyle = withAlpha(clanColor, 0.92);
  ctx.lineWidth = Math.max(1.0, m.fineStroke);
  ctx.stroke();

  // Inner mineral spark core
  traceDiamond(ctx, cx, cy, scale * 0.34, scale * 0.46);
  ctx.fillStyle = elementColor;
  ctx.fill();
  ctx.restore();
}

function drawElementMineralMark(
  ctx: CanvasRenderingContext2D,
  element: ElementId,
  cx: number,
  cy: number,
  scale: number,
  color: string,
  m: RenderMetrics,
): void {
  if (m.isTiny) {
    // At <= 40px keep mineral inlay to a single crisp focal crystal point.
    traceDiamond(ctx, cx, cy, Math.max(1.5, scale * 0.62), Math.max(1.7, scale * 0.78));
    ctx.fillStyle = color;
    ctx.fill();
    return;
  }

  // Single source of truth: reuse canonical 1-bit WuXing emblems from ./emblems.
  drawElementEmblem(ctx, element, cx, cy, Math.max(6, scale * 2.15), {
    color,
    lineWidth: Math.max(1.15, m.fineStroke * 1.05),
  });
}

function drawFloatingRune(
  ctx: CanvasRenderingContext2D,
  style: StyleIndex4,
  x: number,
  y: number,
  rad: number,
  primaryColor: string,
  highlightColor: string,
  m: RenderMetrics,
  pass: RenderPass,
  alphaScale = 1,
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.globalAlpha *= Math.max(0, Math.min(1, alphaScale));

  const effectiveRad = m.isTiny ? Math.max(2.0, rad) : rad;

  const traceRuneShape = (): void => {
    switch (style) {
      case 0: {
        // Carved seal square
        traceChamferedRect(ctx, 0, 0, effectiveRad * 0.86, effectiveRad * 0.86, effectiveRad * 0.22);
        break;
      }
      case 1: {
        // Sharp crescent glyph
        tracePolygon(ctx, [
          [effectiveRad * 0.48, -effectiveRad * 0.92],
          [-effectiveRad * 0.26, -effectiveRad * 0.68],
          [-effectiveRad * 0.72, 0],
          [-effectiveRad * 0.26, effectiveRad * 0.68],
          [effectiveRad * 0.48, effectiveRad * 0.92],
          [-effectiveRad * 0.04, effectiveRad * 0.34],
          [-effectiveRad * 0.18, 0],
          [-effectiveRad * 0.04, -effectiveRad * 0.34],
        ]);
        break;
      }
      case 2: {
        // Vertical calligraphy brush stroke bar
        tracePolygon(ctx, [
          [0, -effectiveRad * 1.15],
          [effectiveRad * 0.42, -effectiveRad * 0.56],
          [effectiveRad * 0.32, effectiveRad * 0.72],
          [0, effectiveRad * 1.12],
          [-effectiveRad * 0.32, effectiveRad * 0.72],
          [-effectiveRad * 0.42, -effectiveRad * 0.56],
        ]);
        break;
      }
      case 3: {
        // Sharp diamond spark
        traceDiamond(ctx, 0, 0, effectiveRad * 0.76, effectiveRad * 1.08);
        break;
      }
    }
  };

  if (pass === 'flash') {
    traceRuneShape();
    ctx.fillStyle = withAlpha(WARM_IVORY_FLASH, m.flash * 0.92);
    ctx.fill();
    ctx.restore();
    return;
  }

  if (pass === 'undiscovered') {
    traceRuneShape();
    ctx.fillStyle = PALETTE.inkDeep;
    ctx.fill();
    ctx.strokeStyle = withAlpha(PALETTE.borderStrong, m.isTiny ? 0.88 : 0.84);
    ctx.lineWidth = Math.max(1.1, m.fineStroke);
    ctx.stroke();
    ctx.restore();
    return;
  }

  // Soft outer luminous glow halo on medium/large
  if (!m.isTiny) {
    const glowR = effectiveRad * 1.52;
    const glow = getCachedGradient(
      ctx,
      `rune:${primaryColor}:${Math.round(effectiveRad * 2)}`,
      () => {
        const g = ctx.createRadialGradient(0, 0, effectiveRad * 0.15, 0, 0, glowR);
        g.addColorStop(0, withAlpha(primaryColor, 0.3));
        g.addColorStop(1, withAlpha(primaryColor, 0));
        return g;
      },
    );
    ctx.beginPath();
    ctx.arc(0, 0, glowR, 0, Math.PI * 2);
    ctx.fillStyle = glow;
    ctx.fill();
  }

  // Ink framing backing + luminous jade/clan core
  traceRuneShape();
  ctx.fillStyle = primaryColor;
  ctx.fill();
  ctx.strokeStyle = PALETTE.inkDeep;
  ctx.lineWidth = m.isTiny ? 0.9 : Math.max(1.1, m.fineStroke);
  ctx.stroke();

  if (!m.isTiny) {
    traceDiamond(ctx, 0, -effectiveRad * 0.12, effectiveRad * 0.32, effectiveRad * 0.38);
    ctx.fillStyle = highlightColor;
    ctx.fill();
  }

  ctx.restore();
}

function drawCrownMod(
  ctx: CanvasRenderingContext2D,
  style: StyleIndex4,
  cx: number,
  baseY: number,
  scale: number,
  phase: number,
  m: RenderMetrics,
  pass: RenderPass,
): void {
  ctx.save();
  ctx.translate(cx, baseY);

  const renderShape = (drawFn: () => void, accentColor: string): void => {
    drawFn();
    if (pass === 'flash') {
      fillAndStrokeFlash(ctx, m);
      return;
    }
    if (pass === 'undiscovered') {
      strokeUndiscoveredHull(ctx, m);
      return;
    }
    ctx.fillStyle = PALETTE.inkMid;
    ctx.fill();
    ctx.strokeStyle = accentColor;
    ctx.lineWidth = Math.max(1.2, m.isTiny ? m.rimWidth * 0.8 : m.fineStroke * 1.15);
    ctx.lineJoin = 'round';
    ctx.stroke();
  };

  if (style === 0) {
    // Twin horn fins
    renderShape(() => {
      tracePolygon(ctx, [
        [-scale * 0.64, 0],
        [-scale * 0.86, -scale * 0.82],
        [-scale * 0.24, -scale * 0.26],
        [-scale * 0.14, 0],
      ]);
    }, PALETTE.jadeBright);
    renderShape(() => {
      tracePolygon(ctx, [
        [scale * 0.64, 0],
        [scale * 0.86, -scale * 0.82],
        [scale * 0.24, -scale * 0.26],
        [scale * 0.14, 0],
      ]);
    }, PALETTE.jadeBright);
  } else if (style === 1) {
    // Split finial crest
    renderShape(() => {
      tracePolygon(ctx, [
        [-scale * 0.46, 0],
        [-scale * 0.62, -scale * 0.78],
        [0, -scale * 0.24],
        [scale * 0.62, -scale * 0.78],
        [scale * 0.46, 0],
      ]);
    }, m.clanColor);
  } else if (style === 2) {
    // Stepped architectural eaves cap
    renderShape(() => {
      tracePolygon(ctx, [
        [-scale * 0.84, 0],
        [-scale * 0.7, -scale * 0.42],
        [-scale * 0.36, -scale * 0.42],
        [-scale * 0.28, -scale * 0.74],
        [scale * 0.28, -scale * 0.74],
        [scale * 0.36, -scale * 0.42],
        [scale * 0.7, -scale * 0.42],
        [scale * 0.84, 0],
      ]);
    }, PALETTE.jadeBright);
  } else {
    // Floating halo jewel node (phase-seeded, compact vertical excursion)
    const floatY = -scale * 0.48 + Math.sin(m.timeSec * 2.6 + phase) * scale * 0.08;
    renderShape(() => {
      traceDiamond(ctx, 0, floatY, scale * 0.42, scale * 0.48);
    }, m.clanColor);
  }

  ctx.restore();
}

function drawBossBackHalo(ctx: CanvasRenderingContext2D, m: RenderMetrics, pass: RenderPass): void {
  if (!m.isBoss) return;

  const rOuter = m.r * (m.isTiny ? 0.96 : 0.97);
  const rInner = m.r * (m.isTiny ? 0.88 : 0.86);
  const archHalfSpan = 0.33 * Math.PI; // ~59 deg each side (wide twin ceremonial arches)

  ctx.save();
  ctx.lineCap = 'butt';

  const drawArchPair = (radius: number, width: number, stroke: string, dashed = false): void => {
    ctx.save();
    if (dashed) {
      SCRATCH_DASH_PAIR[0] = Math.max(3, m.r * 0.12);
      SCRATCH_DASH_PAIR[1] = Math.max(2, m.r * 0.08);
      ctx.setLineDash(SCRATCH_DASH_PAIR);
    }
    ctx.strokeStyle = stroke;
    ctx.lineWidth = width;

    // Right ceremonial arch
    ctx.beginPath();
    ctx.arc(0, 0, radius, -archHalfSpan, archHalfSpan, false);
    ctx.stroke();

    // Left ceremonial arch
    ctx.beginPath();
    ctx.arc(0, 0, radius, Math.PI - archHalfSpan, Math.PI + archHalfSpan, false);
    ctx.stroke();
    ctx.restore();
  };

  if (pass === 'flash') {
    drawArchPair(
      (rOuter + rInner) * 0.5,
      m.isTiny ? Math.max(1.8, m.r * 0.095) : Math.max(2.0, m.r * 0.11),
      withAlpha(PALETTE.amberBright, m.flash * 0.84),
    );
    ctx.restore();
    return;
  }

  if (pass === 'undiscovered') {
    drawArchPair(rOuter, Math.max(1.4, m.rimWidth * 0.86), withAlpha(PALETTE.borderStrong, 0.84), false);
    if (!m.isTiny) {
      drawArchPair(rInner, Math.max(1.0, m.fineStroke), withAlpha(PALETTE.borderStrong, 0.42), true);
    }
    ctx.restore();
    return;
  }

  // Deep sumi-ink backing twin-arch band (kept slim at <= 40px so moat around creature stays crisp)
  drawArchPair(
    m.isTiny ? rOuter - m.r * 0.03 : (rOuter + rInner) * 0.5,
    m.isTiny ? Math.max(1.8, m.r * 0.095) : Math.max(2.4, m.r * 0.11),
    withAlpha(PALETTE.inkDeep, 0.88),
  );

  // Outer warm amber ceremonial rim
  drawArchPair(rOuter, Math.max(1.5, m.rimWidth * 0.88), withAlpha(PALETTE.amberPrimary, 0.94));

  // Inner bright amber astrolabe filigree arch
  if (!m.isTiny) {
    ctx.save();
    ctx.rotate(Math.sin(m.timeSec * 0.55) * 0.05);
    drawArchPair(rInner, Math.max(1.1, m.fineStroke * 1.1), withAlpha(PALETTE.amberBright, 0.68), true);
    ctx.restore();

    // Four ceremonial corner studs terminating the twin arches
    const studAngles: readonly number[] = [
      -archHalfSpan,
      archHalfSpan,
      Math.PI - archHalfSpan,
      Math.PI + archHalfSpan,
    ];
    for (const ang of studAngles) {
      const sx = Math.cos(ang) * rOuter;
      const sy = Math.sin(ang) * rOuter;
      traceDiamond(ctx, sx, sy, m.r * 0.05, m.r * 0.05);
      ctx.fillStyle = PALETTE.amberBright;
      ctx.fill();
    }
  }

  ctx.restore();
}

function drawBossCrownSeal(ctx: CanvasRenderingContext2D, m: RenderMetrics, pass: RenderPass): void {
  if (!m.isBoss) return;

  const crownY = -m.r * (m.isTiny ? 0.88 : 0.9) + m.breathY * 0.35;
  const s = m.r * 0.12;

  ctx.save();
  ctx.translate(0, crownY);

  const traceCrown = (): void => {
    tracePolygon(ctx, [
      [0, -s * 0.9],
      [s * 0.8, -s * 0.14],
      [s * 1.48, -s * 0.34],
      [s * 1.14, s * 0.36],
      [s * 0.5, s * 0.32],
      [0, s * 0.78],
      [-s * 0.5, s * 0.32],
      [-s * 1.14, s * 0.36],
      [-s * 1.48, -s * 0.34],
      [-s * 0.8, -s * 0.14],
    ]);
  };

  if (pass === 'flash') {
    traceCrown();
    fillAndStrokeFlash(ctx, m);
    ctx.restore();
    return;
  }

  if (pass === 'undiscovered') {
    traceCrown();
    strokeUndiscoveredHull(ctx, m);
    ctx.restore();
    return;
  }

  if (!m.isTiny) {
    const glowR = s * 1.85;
    const glow = getCachedGradient(ctx, `boss:${Math.round(s * 2)}`, () => {
      const g = ctx.createRadialGradient(0, 0, s * 0.2, 0, 0, glowR);
      g.addColorStop(0, withAlpha(PALETTE.amberBright, 0.34));
      g.addColorStop(0.55, withAlpha(PALETTE.amberPrimary, 0.14));
      g.addColorStop(1, withAlpha(PALETTE.amberPrimary, 0));
      return g;
    });
    ctx.beginPath();
    ctx.arc(0, 0, glowR, 0, Math.PI * 2);
    ctx.fillStyle = glow;
    ctx.fill();
  }

  traceCrown();
  ctx.fillStyle = PALETTE.amberPrimary;
  ctx.fill();
  ctx.strokeStyle = PALETTE.inkDeep;
  ctx.lineWidth = Math.max(1.0, m.fineStroke);
  ctx.stroke();

  traceDiamond(ctx, 0, 0, s * 0.46, s * 0.5);
  ctx.fillStyle = PALETTE.amberBright;
  ctx.fill();

  ctx.restore();
}

function drawAffixPips(
  ctx: CanvasRenderingContext2D,
  affixes: readonly string[] | undefined,
  m: RenderMetrics,
): void {
  if (m.undiscovered || m.size < 64 || !affixes || affixes.length === 0) return;

  const pipCount = Math.min(2, affixes.length);
  const pipRadius = Math.max(2.6, m.r * 0.084);
  const positions: readonly Vec2[] = [
    [-m.r * 0.9, m.r * 0.85],
    [m.r * 0.9, m.r * 0.85],
  ];

  ctx.save();
  for (let i = 0; i < pipCount; i++) {
    const affixId = affixes[i];
    const pos = positions[i];
    if (affixId === undefined || !pos) continue;

    const hash = hashVisualSeed(affixId);
    const shapeKind = hash % 3;
    const bob = Math.sin(m.timeSec * 2.3 + i * 2.1 + (hash % 17)) * m.r * 0.018;
    const px = pos[0];
    const py = pos[1] + bob;

    if (shapeKind === 0) {
      traceDiamond(ctx, px, py, pipRadius, pipRadius * 1.15);
    } else if (shapeKind === 1) {
      traceChamferedRect(ctx, px, py, pipRadius * 0.9, pipRadius * 0.9, pipRadius * 0.25);
    } else {
      tracePolygon(ctx, [
        [px, py - pipRadius * 1.15],
        [px + pipRadius, py + pipRadius * 0.75],
        [px - pipRadius, py + pipRadius * 0.75],
      ]);
    }

    ctx.fillStyle = PALETTE.inkDeep;
    ctx.fill();
    ctx.strokeStyle = i === 0 ? withAlpha(PALETTE.amberBright, 0.9) : withAlpha(m.elementColor, 0.9);
    ctx.lineWidth = Math.max(1.2, m.fineStroke);
    ctx.stroke();

    traceDiamond(ctx, px, py, pipRadius * 0.34, pipRadius * 0.34);
    ctx.fillStyle = i === 0 ? PALETTE.amberBright : m.elementColor;
    ctx.fill();
  }
  ctx.restore();
}

// ============================================================================
// CLAN 1: CORRODE (蚀渊族) — Split Crescent / Hollowed Ink Arc + Erosion Beads
// ============================================================================
function drawCorrodeClan(
  ctx: CanvasRenderingContext2D,
  g: SpeciesVisualGenome,
  m: RenderMetrics,
  element: ElementId,
  pass: RenderPass,
): void {
  const r = m.r;
  const ax = g.aspectX;
  const ay = g.aspectY;

  // Dramatic asymmetric fractured C-crescent opening toward +X (right flank void bite)
  const hullPoints: readonly Vec2[] = [
    [0.54 * ax * r, -0.68 * ay * r], // upper horn tip
    [0.10 * ax * r, -0.82 * ay * r], // upper crest ridge
    [-0.44 * ax * r, -0.70 * ay * r], // upper-back chamfer
    [-0.84 * ax * r, -0.26 * ay * r], // back shoulder
    [-0.86 * ax * r, 0.22 * ay * r], // lower back spine
    [-0.56 * ax * r, 0.66 * ay * r], // lower-back heel
    [0.02 * ax * r, 0.78 * ay * r], // bottom base
    [0.48 * ax * r, 0.68 * ay * r], // lower horn tip
    // Fractured concave void bite along +X flank:
    [0.14 * ax * r, 0.44 * ay * r],
    [-0.14 * ax * r, 0.34 * ay * r],
    [-0.28 * ax * r, 0.02 * ay * r], // deepest hollow bite apex
    [-0.12 * ax * r, -0.34 * ay * r],
    [0.20 * ax * r, -0.44 * ay * r],
  ];

  // Carved celadon-jade inner rib hugging the thick left crescent spine
  const jadeRibPoints: readonly Vec2[] = [
    [0.06 * ax * r, -0.60 * ay * r],
    [-0.36 * ax * r, -0.52 * ay * r],
    [-0.64 * ax * r, -0.18 * ay * r],
    [-0.66 * ax * r, 0.20 * ay * r],
    [-0.40 * ax * r, 0.50 * ay * r],
    [0.02 * ax * r, 0.56 * ay * r],
    [-0.18 * ax * r, 0.36 * ay * r],
    [-0.36 * ax * r, 0.02 * ay * r],
    [-0.18 * ax * r, -0.34 * ay * r],
  ];

  // Floating erosion beads drifting out of the right-side void bite
  const bob1 = Math.sin(m.timeSec * 2.5 + g.phase) * 0.05 * r;
  const bob2 = Math.sin(m.timeSec * 2.2 + g.phase + 2.1) * 0.055 * r;
  const drift1 = Math.cos(m.timeSec * 1.9 + g.phase) * 0.022 * r;
  const bead1X = 0.37 * ax * r + drift1;
  const bead1Y = -0.02 * ay * r + bob1;
  const bead2X = Math.min(0.83 * r, 0.74 * ax * r) - drift1 * 0.8;
  const bead2Y = -0.25 * ay * r + bob2;
  const bead3X = Math.min(0.8 * r, 0.66 * ax * r) + drift1 * 0.6;
  const bead3Y = 0.32 * ay * r - bob1 * 0.85;

  // Species crown mounted on upper-back spine (clamped so it never clips top edge)
  const crownBaseY = Math.max(-0.72 * r, -0.66 * ay * r);
  if (!m.isTiny || g.crownStyle !== 2) {
    drawCrownMod(
      ctx,
      g.crownStyle,
      -0.24 * ax * r,
      crownBaseY,
      r * (m.isTiny ? 0.15 : 0.19),
      g.phase,
      m,
      pass,
    );
  }

  // Species flank variation: jagged tail shard (1) or dorsal stepped fin (2) on medium/large
  if (!m.isTiny && g.flankVariant === 1) {
    tracePolygon(ctx, [
      [-0.72 * ax * r, 0.38 * ay * r],
      [-0.86 * ax * r, 0.54 * ay * r],
      [-0.56 * ax * r, 0.62 * ay * r],
    ]);
    if (pass === 'flash') {
      fillAndStrokeFlash(ctx, m);
    } else if (pass === 'undiscovered') {
      strokeUndiscoveredHull(ctx, m);
    } else {
      ctx.fillStyle = PALETTE.inkMid;
      ctx.fill();
      ctx.strokeStyle = withAlpha(m.clanColor, 0.86);
      ctx.lineWidth = Math.max(1.1, m.fineStroke);
      ctx.stroke();
    }
  } else if (!m.isTiny && g.flankVariant === 2) {
    tracePolygon(ctx, [
      [-0.74 * ax * r, -0.44 * ay * r],
      [-0.92 * ax * r, -0.14 * ay * r],
      [-0.82 * ax * r, 0.14 * ay * r],
    ]);
    if (pass === 'flash') {
      fillAndStrokeFlash(ctx, m);
    } else if (pass === 'undiscovered') {
      strokeUndiscoveredHull(ctx, m);
    } else {
      ctx.fillStyle = PALETTE.jadeDark;
      ctx.fill();
      ctx.strokeStyle = withAlpha(PALETTE.jadeBright, 0.86);
      ctx.lineWidth = Math.max(1.1, m.fineStroke);
      ctx.stroke();
    }
  }

  // Main fractured ink crescent hull
  tracePolygon(ctx, hullPoints);
  if (pass === 'flash') {
    fillAndStrokeFlash(ctx, m);
  } else if (pass === 'undiscovered') {
    strokeUndiscoveredHull(ctx, m);
    tracePolygon(ctx, jadeRibPoints);
    strokeUndiscoveredInnerContour(ctx, m);
  } else {
    ctx.fillStyle = makeInkGradient(ctx, -0.82 * ay * r, 0.78 * ay * r);
    ctx.fill();

    // Sculptural upper-left stone bevel plane (medium/large)
    if (!m.isTiny) {
      tracePolygon(ctx, [
        [0.10 * ax * r, -0.80 * ay * r],
        [-0.44 * ax * r, -0.68 * ay * r],
        [-0.82 * ax * r, -0.24 * ay * r],
        [-0.64 * ax * r, -0.18 * ay * r],
        [-0.36 * ax * r, -0.52 * ay * r],
        [0.06 * ax * r, -0.60 * ay * r],
      ]);
      ctx.fillStyle = withAlpha(PALETTE.inkWash, 0.56);
      ctx.fill();
    }

    // Crisp outer jade rim so dark ink hull pops cleanly off dark indigo
    tracePolygon(ctx, hullPoints);
    ctx.strokeStyle = withAlpha(PALETTE.jadeBright, m.isTiny ? 0.92 : 0.8);
    ctx.lineWidth = m.rimWidth;
    ctx.lineJoin = 'round';
    ctx.stroke();

    // High-contrast oxidized jade fracture lip lining the concave void bite
    ctx.beginPath();
    ctx.moveTo(0.54 * ax * r, -0.68 * ay * r);
    ctx.lineTo(0.20 * ax * r, -0.44 * ay * r);
    ctx.lineTo(-0.12 * ax * r, -0.34 * ay * r);
    ctx.lineTo(-0.28 * ax * r, 0.02 * ay * r);
    ctx.lineTo(-0.14 * ax * r, 0.34 * ay * r);
    ctx.lineTo(0.14 * ax * r, 0.44 * ay * r);
    ctx.lineTo(0.48 * ax * r, 0.68 * ay * r);
    ctx.strokeStyle = m.clanColor;
    ctx.lineWidth = m.isTiny ? Math.max(1.8, m.rimWidth * 1.08) : Math.max(1.8, m.rimWidth * 1.15);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();

    // Carved celadon-jade inner rib
    tracePolygon(ctx, jadeRibPoints);
    ctx.fillStyle = makeJadeGradient(ctx, -0.60 * ay * r, 0.56 * ay * r);
    ctx.fill();
    ctx.strokeStyle = withAlpha(PALETTE.jadeBright, m.isTiny ? 0.92 : 0.84);
    ctx.lineWidth = Math.max(1.0, m.fineStroke);
    ctx.stroke();

    // Carved bevel crease ridges across jade rib (medium/large)
    if (!m.isTiny) {
      ctx.strokeStyle = withAlpha(PALETTE.jadeDark, 0.72);
      ctx.lineWidth = Math.max(1.0, m.fineStroke);
      ctx.beginPath();
      ctx.moveTo(-0.36 * ax * r, -0.52 * ay * r);
      ctx.lineTo(-0.18 * ax * r, -0.34 * ay * r);
      ctx.moveTo(-0.40 * ax * r, 0.50 * ay * r);
      ctx.lineTo(-0.18 * ax * r, 0.36 * ay * r);
      ctx.stroke();
    }

    // Inner fracture core + WuXing mineral inlay
    const coreX = -0.47 * ax * r;
    const coreY = 0.02 * ay * r;
    if (m.isTiny) {
      traceDiamond(ctx, coreX, coreY, r * 0.14, r * 0.19);
      ctx.fillStyle = PALETTE.inkDeep;
      ctx.fill();
      drawElementMineralMark(ctx, element, coreX, coreY, r * 0.11, m.elementColor, m);
    } else {
      drawApertureGlyph(ctx, g.apertureStyle, coreX, coreY, r * 0.17, m.elementColor, m.clanColor, m);

      // Luminous mineral vein linking spine core to fracture bite apex
      ctx.beginPath();
      ctx.moveTo(coreX + r * 0.11, coreY);
      ctx.lineTo(-0.28 * ax * r, 0.02 * ay * r);
      ctx.strokeStyle = withAlpha(m.elementColor, 0.85);
      ctx.lineWidth = Math.max(1.2, m.fineStroke);
      ctx.stroke();

      if (m.isLarge) {
        drawElementMineralMark(ctx, element, -0.30 * ax * r, -0.45 * ay * r, r * 0.1, m.elementColor, m);
      }
    }
  }

  // Detached floating erosion beads exiting the void fracture
  drawFloatingRune(
    ctx,
    m.isTiny ? 3 : g.runeStyle,
    bead1X,
    bead1Y,
    r * (m.isTiny ? 0.19 : 0.16),
    m.clanColor,
    PALETTE.jadeBright,
    m,
    pass,
  );
  drawFloatingRune(
    ctx,
    m.isTiny ? 0 : g.runeStyle,
    bead2X,
    bead2Y,
    r * (m.isTiny ? 0.155 : 0.115),
    PALETTE.jadeBright,
    m.elementColor,
    m,
    pass,
  );
  if (m.isLarge) {
    drawFloatingRune(
      ctx,
      ((g.runeStyle + 2) % 4) as StyleIndex4,
      bead3X,
      bead3Y,
      r * 0.095,
      m.clanColor,
      PALETTE.textPrimary,
      m,
      pass,
      0.88,
    );
  }
}

// ============================================================================
// CLAN 2: SEAL (刻印族) — Stepped Square Monolith + Flanking Hanging Tablets
// ============================================================================
function drawSealClan(
  ctx: CanvasRenderingContext2D,
  g: SpeciesVisualGenome,
  m: RenderMetrics,
  element: ElementId,
  pass: RenderPass,
): void {
  const r = m.r;
  const ax = g.aspectX;
  const ay = g.aspectY;

  // Bold square-chamfered monolith with wide dark air channels separating flanking tablets at <= 40px.
  const halfW = (m.isTiny ? 0.43 : 0.49) * ax * r;
  const halfH = (m.isTiny ? 0.51 : 0.58) * ay * r;
  const chamfer = (m.isTiny ? 0.1 : 0.14) * r;

  const jadeHalfW = halfW * 0.7;
  const jadeHalfH = halfH * 0.7;
  const apertureHalfW = halfW * 0.37;
  const apertureHalfH = halfH * 0.37;

  // Symmetrical floating vertical hanging jade tablets (悬矩玉符) flanking left & right
  const tabletX = Math.min(0.88 * r, Math.max(halfW + 0.36 * r, 0.85 * r));
  const tabletHalfW = m.isTiny ? Math.max(1.2, r * 0.084) : r * 0.092;
  const tabletHalfH = r * (m.isTiny ? 0.3 : 0.34);
  const tabletBob = Math.sin(m.timeSec * 2.1 + g.phase) * 0.05 * r;

  // Architectural crown atop monolith (compact at <= 40px so flat square stamp reads first)
  const sealCrownY = Math.max(-0.68 * r, -halfH);
  drawCrownMod(
    ctx,
    g.crownStyle,
    0,
    sealCrownY,
    r * (m.isTiny ? 0.13 : 0.18),
    g.phase,
    m,
    pass,
  );

  // Central octagonal-chamfered ink stone monolith
  traceChamferedRect(ctx, 0, 0, halfW, halfH, chamfer);
  if (pass === 'flash') {
    fillAndStrokeFlash(ctx, m);
  } else if (pass === 'undiscovered') {
    strokeUndiscoveredHull(ctx, m);
    traceChamferedRect(ctx, 0, 0, jadeHalfW, jadeHalfH, chamfer * 0.6);
    strokeUndiscoveredInnerContour(ctx, m);
    if (!m.isTiny) {
      traceChamferedRect(ctx, 0, 0, apertureHalfW, apertureHalfH, chamfer * 0.25);
      ctx.strokeStyle = withAlpha(PALETTE.borderStrong, 0.62);
      ctx.lineWidth = Math.max(1.0, m.fineStroke);
      ctx.stroke();
    }
  } else {
    ctx.fillStyle = makeInkGradient(ctx, -halfH, halfH);
    ctx.fill();

    // Carved upper stone lintel bevel plane
    if (!m.isTiny) {
      tracePolygon(ctx, [
        [-halfW + chamfer, -halfH],
        [halfW - chamfer, -halfH],
        [halfW, -halfH + chamfer],
        [jadeHalfW, -jadeHalfH],
        [-jadeHalfW, -jadeHalfH],
        [-halfW, -halfH + chamfer],
      ]);
      ctx.fillStyle = withAlpha(PALETTE.inkWash, 0.52);
      ctx.fill();
    }

    // Bold crisp outer rim stroke so monolith stands out against dark indigo
    traceChamferedRect(ctx, 0, 0, halfW, halfH, chamfer);
    ctx.strokeStyle = withAlpha(PALETTE.jadeBright, m.isTiny ? 0.92 : 0.8);
    ctx.lineWidth = m.rimWidth;
    ctx.lineJoin = 'miter';
    ctx.stroke();

    // Bronze-amber architectural corner brackets (medium/large)
    if (!m.isTiny) {
      ctx.strokeStyle = m.clanColor;
      ctx.lineWidth = Math.max(1.4, m.rimWidth * 0.95);
      const corners: readonly Vec2[] = [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ];
      for (const corner of corners) {
        const sx = corner[0];
        const sy = corner[1];
        ctx.beginPath();
        ctx.moveTo(sx * (halfW - chamfer * 1.35), sy * halfH);
        ctx.lineTo(sx * (halfW - chamfer), sy * halfH);
        ctx.lineTo(sx * halfW, sy * (halfH - chamfer));
        ctx.lineTo(sx * halfW, sy * (halfH - chamfer * 1.35));
        ctx.stroke();
      }
    }

    // Layered carved celadon-jade inner square seal plate
    traceChamferedRect(ctx, 0, 0, jadeHalfW, jadeHalfH, chamfer * 0.55);
    ctx.fillStyle = makeJadeGradient(ctx, -jadeHalfH, jadeHalfH);
    ctx.fill();
    ctx.strokeStyle = withAlpha(PALETTE.jadeBright, 0.9);
    ctx.lineWidth = Math.max(1.1, m.fineStroke * 1.1);
    ctx.stroke();

    // Carved seal cross-notches connecting outer monolith to jade square (medium/large)
    if (!m.isTiny) {
      ctx.strokeStyle = withAlpha(m.clanColor, 0.72);
      ctx.lineWidth = Math.max(1.1, m.fineStroke);
      ctx.beginPath();
      ctx.moveTo(-halfW * 0.94, 0);
      ctx.lineTo(-jadeHalfW, 0);
      ctx.moveTo(jadeHalfW, 0);
      ctx.lineTo(halfW * 0.94, 0);
      ctx.moveTo(0, -halfH * 0.94);
      ctx.lineTo(0, -jadeHalfH);
      ctx.moveTo(0, jadeHalfH);
      ctx.lineTo(0, halfH * 0.94);
      ctx.stroke();
    }

    // Crisp recessed central square stamp aperture (回)
    traceChamferedRect(ctx, 0, 0, apertureHalfW, apertureHalfH, chamfer * 0.2);
    ctx.fillStyle = PALETTE.inkDeep;
    ctx.fill();
    ctx.strokeStyle = m.clanColor;
    ctx.lineWidth = m.isTiny ? Math.max(1.5, m.rimWidth * 0.92) : Math.max(1.6, m.rimWidth);
    ctx.stroke();

    // Species-seeded inner seal motif + WuXing mineral inlay
    if (m.isTiny) {
      drawElementMineralMark(ctx, element, 0, 0, apertureHalfW * 0.56, m.elementColor, m);
    } else {
      drawApertureGlyph(ctx, g.apertureStyle, 0, 0, apertureHalfW * 0.64, m.elementColor, PALETTE.amberBright, m);
      if (m.isLarge) {
        drawElementMineralMark(ctx, element, 0, jadeHalfH * 0.78, r * 0.085, m.elementColor, m);
      }
    }
  }

  // Symmetrical flanking hanging jade tablets (悬矩玉符) with species flank variation
  const drawTablet = (side: -1 | 1): void => {
    const tx = side * tabletX;
    const ty = side === -1 ? tabletBob : -tabletBob;

    ctx.save();
    ctx.translate(tx, ty);
    if (!m.isTiny && g.flankVariant === 1) {
      // Pointed ritual jade blade tally
      tracePolygon(ctx, [
        [0, -tabletHalfH * 1.12],
        [tabletHalfW, -tabletHalfH * 0.55],
        [tabletHalfW, tabletHalfH * 0.65],
        [0, tabletHalfH * 1.1],
        [-tabletHalfW, tabletHalfH * 0.65],
        [-tabletHalfW, -tabletHalfH * 0.55],
      ]);
    } else {
      traceChamferedRect(ctx, 0, 0, tabletHalfW, tabletHalfH, tabletHalfW * 0.38);
    }

    if (pass === 'flash') {
      fillAndStrokeFlash(ctx, m);
      ctx.restore();
      return;
    }
    if (pass === 'undiscovered') {
      strokeUndiscoveredHull(ctx, m);
      ctx.restore();
      return;
    }

    // Static local gradient bounds prevent animated tabletBob from churning gradient cache keys
    ctx.fillStyle = m.isTiny ? PALETTE.jadeMid : makeJadeGradient(ctx, -tabletHalfH, tabletHalfH);
    ctx.fill();
    ctx.strokeStyle = m.clanColor;
    ctx.lineWidth = m.isTiny ? Math.max(1.3, m.rimWidth * 0.8) : Math.max(1.3, m.rimWidth * 0.82);
    ctx.stroke();

    // Carved bronze horizontal tally notches inside hanging tablets
    if (!m.isTiny) {
      ctx.strokeStyle = PALETTE.amberBright;
      ctx.lineWidth = Math.max(1.1, m.fineStroke);
      const notchStep = tabletHalfH * 0.4;
      ctx.beginPath();
      ctx.moveTo(-tabletHalfW * 0.52, -notchStep);
      ctx.lineTo(tabletHalfW * 0.52, -notchStep);
      ctx.moveTo(-tabletHalfW * 0.52, notchStep);
      ctx.lineTo(tabletHalfW * 0.52, notchStep);
      ctx.stroke();

      if (g.flankVariant === 2) {
        traceDiamond(ctx, side * (halfW - tabletX) * 0.5, 0, r * 0.04, r * 0.04);
        ctx.fillStyle = withAlpha(PALETTE.amberBright, 0.9);
        ctx.fill();
      }
    }
    ctx.restore();
  };

  drawTablet(-1);
  drawTablet(1);

  // Subtle 3rd floating keystone rune below monolith plinth on large portrait (avoids crown collision)
  if (m.isLarge) {
    const botRuneY = halfH + r * 0.16 + Math.sin(m.timeSec * 2.4 + g.phase + 1.2) * 0.025 * r;
    drawFloatingRune(
      ctx,
      g.runeStyle,
      0,
      botRuneY,
      r * 0.08,
      m.clanColor,
      PALETTE.amberBright,
      m,
      pass,
      0.9,
    );
  }
}

// ============================================================================
// CLAN 3: ECHO (幽鸣族) — Concentric Twin Lunar Chime Rings + Vertical Spindle
// ============================================================================
function drawEchoClan(
  ctx: CanvasRenderingContext2D,
  g: SpeciesVisualGenome,
  m: RenderMetrics,
  element: ElementId,
  pass: RenderPass,
): void {
  const r = m.r;
  // Keep Echo strongly circular with generous negative-space moats between outer ring, inner ring, spindle & waves
  const ringScale = m.isTiny ? 0.96 + (g.aspectX - 0.91) * 0.24 : 0.96 + (g.aspectX - 0.91) * 0.32;
  const outerR = (m.isTiny ? 0.67 : 0.69) * ringScale * r;
  const outerBand = (m.isTiny ? 0.095 : 0.135) * r;
  const outerRimExtra = m.isTiny ? Math.max(1.5, m.rimWidth * 0.92) : m.rimWidth * 1.38;
  const outerTotalWidth = outerBand + outerRimExtra;
  const innerR = (m.isTiny ? 0.38 : 0.41) * ringScale * r;
  const innerBand = (m.isTiny ? 0.078 : 0.092) * r;

  // Subtle harmonic drift on inner jade ring (kept compact at <= 40px so concentric moats stay crisp)
  const driftAmp = m.isTiny ? 0.012 : 0.024;
  const innerOffX = Math.cos(m.timeSec * 1.8 + g.phase) * driftAmp * r;
  const innerOffY = (m.isTiny ? -0.01 : -0.02) * r + Math.sin(m.timeSec * 2.2 + g.phase) * driftAmp * r;

  // Suspended central vertical diamond spindle (clean moat inside inner jade ring)
  const spindleBob = Math.sin(m.timeSec * 2.6 + g.phase + 0.8) * (m.isTiny ? 0.022 : 0.042) * r;
  const spindleW = (m.isTiny ? 0.105 : 0.125) * r;
  const spindleH = (m.isTiny ? 0.21 : 0.32) * r;

  // Crisp open resonant tuning break at bottom of outer chime ring
  const gapHalfAngle = m.isTiny ? 0.22 * Math.PI : 0.15 * Math.PI;
  const startAng = Math.PI * 0.5 + gapHalfAngle;
  const endAng = Math.PI * 2.5 - gapHalfAngle;

  // Delayed translucent echo ghost ring (medium/large full render only)
  if (pass === 'full' && !m.isTiny) {
    const ghostShiftX = Math.sin(m.timeSec * 1.9 + g.phase - 0.55) * 0.055 * r;
    const ghostShiftY = Math.cos(m.timeSec * 1.9 + g.phase - 0.55) * 0.035 * r;
    ctx.save();
    ctx.beginPath();
    ctx.arc(ghostShiftX, ghostShiftY, outerR * 1.04, startAng, endAng, false);
    ctx.strokeStyle = withAlpha(m.clanColor, 0.25);
    ctx.lineWidth = Math.max(1.5, outerBand * 0.55);
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.restore();
  }

  // Species tuning crown node atop zenith of outer chime ring (kept compact within bounds)
  const echoCrownY = Math.max(-0.78 * r, -outerR - outerTotalWidth * 0.38);
  if (!m.isTiny || g.crownStyle === 2 || g.crownStyle === 3) {
    drawCrownMod(
      ctx,
      g.crownStyle,
      0,
      echoCrownY,
      r * (m.isTiny ? 0.11 : 0.16),
      g.phase,
      m,
      pass,
    );
  }

  const traceOuterRingArc = (): void => {
    ctx.beginPath();
    ctx.arc(0, 0, outerR, startAng, endAng, false);
  };

  if (pass === 'flash') {
    traceOuterRingArc();
    ctx.strokeStyle = withAlpha(PALETTE.textPrimary, m.flash * 0.72);
    ctx.lineWidth = outerTotalWidth;
    ctx.lineCap = 'round';
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(innerOffX, innerOffY, innerR, 0, Math.PI * 2);
    ctx.strokeStyle = withAlpha(PALETTE.amberBright, m.flash * 0.72);
    ctx.lineWidth = innerBand + Math.max(0.8, m.fineStroke * 0.6);
    ctx.stroke();
  } else if (pass === 'undiscovered') {
    // Wrapped rounded outer contour matching full silhouette thickness cleanly
    traceOuterRingArc();
    ctx.strokeStyle = withAlpha(PALETTE.borderStrong, m.isTiny ? 0.96 : 0.94);
    ctx.lineWidth = outerBand + (m.isTiny ? Math.max(1.4, m.rimWidth * 0.88) : Math.max(1.4, m.rimWidth * 1.1));
    ctx.lineCap = 'round';
    ctx.stroke();

    traceOuterRingArc();
    ctx.strokeStyle = PALETTE.inkDeep;
    ctx.lineWidth = outerBand;
    ctx.lineCap = 'round';
    ctx.stroke();

    // Inner ring contour preserved at all LOD sizes so twin-ring motif remains legible
    ctx.save();
    ctx.beginPath();
    ctx.arc(innerOffX, innerOffY, innerR, 0, Math.PI * 2);
    if (m.isTiny) {
      ctx.strokeStyle = withAlpha(PALETTE.borderStrong, 0.62);
      ctx.lineWidth = Math.max(1.0, innerBand);
      ctx.stroke();
    } else {
      strokeUndiscoveredInnerContour(ctx, m);
    }
    ctx.restore();
  } else {
    // Crisp bright outer halo rim behind dark ink ring so circle silhouette pops off indigo
    traceOuterRingArc();
    ctx.strokeStyle = withAlpha(m.clanColor, m.isTiny ? 0.92 : 0.86);
    ctx.lineWidth = outerTotalWidth;
    ctx.lineCap = 'round';
    ctx.stroke();

    // Deep sumi-ink chime ring body
    traceOuterRingArc();
    ctx.strokeStyle = PALETTE.inkDeep;
    ctx.lineWidth = outerBand;
    ctx.lineCap = 'round';
    ctx.stroke();

    // Sculptural ink-wash specular sheen along upper lunar arc
    if (!m.isTiny) {
      ctx.beginPath();
      ctx.arc(0, 0, outerR, Math.PI * 1.08, Math.PI * 1.92, false);
      ctx.strokeStyle = withAlpha(PALETTE.inkWash, 0.88);
      ctx.lineWidth = outerBand * 0.45;
      ctx.lineCap = 'round';
      ctx.stroke();
    }

    // Inner offset carved celadon-jade resonance ring
    ctx.beginPath();
    ctx.arc(innerOffX, innerOffY, innerR, 0, Math.PI * 2);
    ctx.strokeStyle = m.isTiny ? PALETTE.jadeBright : PALETTE.jadeMid;
    ctx.lineWidth = Math.max(1.15, innerBand);
    ctx.stroke();

    // Bright jade specular crescent highlight along top-left of inner ring
    if (!m.isTiny) {
      ctx.beginPath();
      ctx.arc(innerOffX, innerOffY, innerR, Math.PI * 1.02, Math.PI * 1.88, false);
      ctx.strokeStyle = PALETTE.jadeBright;
      ctx.lineWidth = Math.max(1.2, innerBand * 0.56);
      ctx.lineCap = 'round';
      ctx.stroke();
    }

    // Cardinal resonance tick inlays on outer ring (medium/large)
    if (!m.isTiny) {
      const tickAngles: readonly number[] =
        g.flankVariant === 2 ? [0, Math.PI, -Math.PI * 0.5, Math.PI * 0.25, Math.PI * 0.75] : [0, Math.PI, -Math.PI * 0.5];
      ctx.strokeStyle = withAlpha(PALETTE.jadeBright, 0.84);
      ctx.lineWidth = Math.max(1.2, m.fineStroke);
      for (const ang of tickAngles) {
        const r1 = outerR - outerBand * 0.42;
        const r2 = outerR + outerBand * 0.42;
        ctx.beginPath();
        ctx.moveTo(Math.cos(ang) * r1, Math.sin(ang) * r1);
        ctx.lineTo(Math.cos(ang) * r2, Math.sin(ang) * r2);
        ctx.stroke();
      }
    }
  }

  // Suspended central vertical spindle core
  traceDiamond(ctx, 0, spindleBob, spindleW, spindleH);
  if (pass === 'flash') {
    fillAndStrokeFlash(ctx, m);
  } else if (pass === 'undiscovered') {
    strokeUndiscoveredHull(ctx, m);
  } else {
    ctx.fillStyle = PALETTE.inkMid;
    ctx.fill();
    ctx.strokeStyle = m.clanColor;
    ctx.lineWidth = Math.max(1.15, m.isTiny ? m.rimWidth * 0.74 : m.rimWidth * 0.9);
    ctx.stroke();

    if (m.isTiny) {
      traceDiamond(ctx, 0, spindleBob, spindleW * 0.55, spindleH * 0.56);
      ctx.fillStyle = m.elementColor;
      ctx.fill();
    } else {
      drawApertureGlyph(ctx, g.apertureStyle, 0, spindleBob, spindleW * 0.92, m.elementColor, PALETTE.jadeBright, m);
      if (m.isLarge) {
        drawElementMineralMark(ctx, element, 0, innerOffY - innerR * 0.62, r * 0.08, m.elementColor, m);
      }
    }
  }

  // Floating curved sound-wave glyphs cleanly separated outside the outer chime ring
  const waveRadius = Math.min(0.93 * r, outerR + outerTotalWidth * 0.5 + r * (m.isTiny ? 0.145 : 0.125));
  const wavePulse = Math.sin(m.timeSec * 2.8 + g.phase) * 0.022 * r;
  const waveSpan = m.isTiny ? 0.17 * Math.PI : 0.16 * Math.PI;

  const drawWaveArc = (centerAngle: number, radiusOffset: number): void => {
    const rad = waveRadius + radiusOffset;
    ctx.beginPath();
    ctx.arc(0, 0, rad, centerAngle - waveSpan, centerAngle + waveSpan, false);
    if (pass === 'flash') {
      ctx.strokeStyle = withAlpha(PALETTE.amberBright, m.flash * 0.72);
      ctx.lineWidth = Math.max(1.6, m.rimWidth * 0.92);
    } else if (pass === 'undiscovered') {
      ctx.strokeStyle = withAlpha(PALETTE.borderStrong, m.isTiny ? 0.88 : 0.84);
      ctx.lineWidth = Math.max(1.3, m.fineStroke * 1.1);
    } else {
      ctx.strokeStyle = m.clanColor;
      ctx.lineWidth = Math.max(1.5, m.rimWidth * 0.9);
    }
    ctx.lineCap = 'round';
    ctx.stroke();
  };

  drawWaveArc(0, wavePulse);
  drawWaveArc(Math.PI, -wavePulse);

  // Additional floating chime bar runes at medium/large sizes
  if (!m.isTiny) {
    const chimeAngle = g.flankVariant === 0 ? -Math.PI * 0.25 : g.flankVariant === 1 ? Math.PI * 0.25 : -Math.PI * 0.34;
    const chimeOrbit = SPRITE_NORMALIZED.runeOrbitRadius * r;
    const cxRune = Math.cos(chimeAngle) * chimeOrbit;
    const cyRune = Math.sin(chimeAngle) * chimeOrbit + Math.sin(m.timeSec * 2.5 + g.phase) * 0.036 * r;
    drawFloatingRune(
      ctx,
      g.runeStyle,
      cxRune,
      cyRune,
      r * 0.095,
      m.clanColor,
      PALETTE.jadeBright,
      m,
      pass,
      0.92,
    );
    if (m.isLarge) {
      const mirrorAngle = Math.PI - chimeAngle;
      drawFloatingRune(
        ctx,
        ((g.runeStyle + 1) % 4) as StyleIndex4,
        Math.cos(mirrorAngle) * chimeOrbit,
        Math.sin(mirrorAngle) * chimeOrbit - Math.sin(m.timeSec * 2.5 + g.phase) * 0.036 * r,
        r * 0.085,
        PALETTE.jadeBright,
        m.elementColor,
        m,
        pass,
        0.85,
      );
    }
  }
}

// ============================================================================
// CLAN 4: EMBER (残薪族) — Tri-Spire Brazier + Diamond Hearth + Rising Sparks
// ============================================================================
function drawEmberClan(
  ctx: CanvasRenderingContext2D,
  g: SpeciesVisualGenome,
  m: RenderMetrics,
  element: ElementId,
  pass: RenderPass,
): void {
  const r = m.r;
  const ax = g.aspectX;
  const ay = g.aspectY;

  // Flat carved horizontal ink brazier base (generous air gap beneath levitating tri-spire)
  const brazierTopY = 0.54 * ay * r;
  const brazierBotY = 0.76 * ay * r;
  const brazierPoints: readonly Vec2[] = [
    [-0.7 * ax * r, brazierTopY - 0.04 * r],
    [-0.54 * ax * r, brazierTopY + 0.04 * r],
    [0.54 * ax * r, brazierTopY + 0.04 * r],
    [0.7 * ax * r, brazierTopY - 0.04 * r],
    [0.59 * ax * r, brazierBotY - 0.05 * r],
    [0.42 * ax * r, brazierBotY],
    [-0.42 * ax * r, brazierBotY],
    [-0.59 * ax * r, brazierBotY - 0.05 * r],
  ];

  // Species flank variation gently shifts spire flare while keeping unmistakable 3-peak crown
  const sidePeakX = g.flankVariant === 1 ? 0.61 : g.flankVariant === 2 ? 0.73 : 0.67;
  const sidePeakY = g.flankVariant === 1 ? -0.26 : g.flankVariant === 2 ? -0.4 : -0.33;
  const rawCenterPeakY = g.flankVariant === 1 ? -0.79 : -0.75;
  const peakY = Math.max(-0.86 * r, rawCenterPeakY * ay * r);

  // Three-pointed upward obsidian spire crown levitating cleanly above brazier
  const crownLift = -0.02 * r + Math.sin(m.timeSec * 2.4 + g.phase) * 0.02 * r;
  const spirePoints: readonly Vec2[] = [
    [0, peakY + crownLift], // central tall peak
    [0.23 * ax * r, -0.17 * ay * r + crownLift], // right valley
    [sidePeakX * ax * r, sidePeakY * ay * r + crownLift], // right outward spire peak
    [0.47 * ax * r, 0.19 * ay * r + crownLift], // right shoulder
    [0.22 * ax * r, 0.22 * ay * r + crownLift],
    [0, 0.25 * ay * r + crownLift], // lower diamond point levitating clearly above brazier
    [-0.22 * ax * r, 0.22 * ay * r + crownLift],
    [-0.47 * ax * r, 0.19 * ay * r + crownLift], // left shoulder
    [-sidePeakX * ax * r, sidePeakY * ay * r + crownLift], // left outward spire peak
    [-0.23 * ax * r, -0.17 * ay * r + crownLift], // left valley
  ];

  // Carved celadon-jade diamond bezel cradling warm ember hearth
  const hearthY = -0.05 * ay * r + crownLift;
  const hearthW = 0.25 * ax * r;
  const hearthH = 0.28 * ay * r;

  // Species crown variation: preserves razor-sharp central flame apex and never clips top edge
  if (g.crownStyle === 3) {
    const zenithBaseY = Math.max(-0.84 * r, peakY - 0.02 * r) + crownLift;
    drawCrownMod(ctx, 3, 0, zenithBaseY, r * (m.isTiny ? 0.1 : 0.125), g.phase, m, pass);
  } else if (!m.isTiny) {
    // Mount sculptural collar/fins along the central spire neck behind the main hull
    const collarY = (g.crownStyle === 1 ? -0.5 : -0.44) * ay * r + crownLift;
    drawCrownMod(ctx, g.crownStyle, 0, collarY, r * 0.19, g.phase, m, pass);
  }

  // 1. Flat Carved Ink Brazier Pedestal
  tracePolygon(ctx, brazierPoints);
  if (pass === 'flash') {
    fillAndStrokeFlash(ctx, m);
  } else if (pass === 'undiscovered') {
    strokeUndiscoveredHull(ctx, m);
  } else {
    ctx.fillStyle = makeInkGradient(ctx, brazierTopY, brazierBotY);
    ctx.fill();
    ctx.strokeStyle = withAlpha(PALETTE.jadeBright, 0.72);
    ctx.lineWidth = Math.max(1.3, m.rimWidth * 0.88);
    ctx.lineJoin = 'round';
    ctx.stroke();

    // Warm ember reflection strip along upper lip of brazier
    ctx.beginPath();
    ctx.moveTo(-0.63 * ax * r, brazierTopY - 0.015 * r);
    ctx.lineTo(-0.48 * ax * r, brazierTopY + 0.04 * r);
    ctx.lineTo(0.48 * ax * r, brazierTopY + 0.04 * r);
    ctx.lineTo(0.63 * ax * r, brazierTopY - 0.015 * r);
    ctx.strokeStyle = PALETTE.amberBright;
    ctx.lineWidth = m.isTiny ? Math.max(1.5, m.rimWidth * 0.9) : Math.max(1.5, m.fineStroke * 1.35);
    ctx.lineCap = 'round';
    ctx.stroke();
  }

  // 2. Tri-Spire Obsidian Crown
  tracePolygon(ctx, spirePoints);
  if (pass === 'flash') {
    fillAndStrokeFlash(ctx, m);
  } else if (pass === 'undiscovered') {
    strokeUndiscoveredHull(ctx, m);
    traceDiamond(ctx, 0, hearthY, hearthW, hearthH);
    strokeUndiscoveredInnerContour(ctx, m);
  } else {
    ctx.fillStyle = makeInkGradient(ctx, peakY, 0.25 * ay * r);
    ctx.fill();

    // Angular crystal facet plane along right side of central prism (medium/large)
    if (!m.isTiny) {
      tracePolygon(ctx, [
        [0, peakY + 0.02 * r + crownLift],
        [0.23 * ax * r, -0.17 * ay * r + crownLift],
        [0.47 * ax * r, 0.19 * ay * r + crownLift],
        [0, 0.23 * ay * r + crownLift],
      ]);
      ctx.fillStyle = withAlpha(PALETTE.inkWash, 0.48);
      ctx.fill();
    }

    // Crisp ember-amber rim outlining the sharp three-pointed spire silhouette
    tracePolygon(ctx, spirePoints);
    const rimBotY = 0.25 * ay * r;
    const rimGrad = getCachedGradient(
      ctx,
      `erim:${m.clanColor}:${Math.round(peakY * 2)}:${Math.round(rimBotY * 2)}`,
      () => {
        const g = ctx.createLinearGradient(0, peakY, 0, rimBotY);
        g.addColorStop(0, PALETTE.amberBright);
        g.addColorStop(0.52, m.clanColor);
        g.addColorStop(1, PALETTE.jadeBright);
        return g;
      },
    );
    ctx.strokeStyle = rimGrad;
    ctx.lineWidth = m.rimWidth;
    ctx.lineJoin = 'miter';
    ctx.miterLimit = 4;
    ctx.stroke();

    // 3. Carved Jade-and-Bronze Inner Diamond Hearth (translate to hearthY so gradient bounds stay static in cache)
    ctx.save();
    ctx.translate(0, hearthY);
    traceDiamond(ctx, 0, 0, hearthW, hearthH);
    ctx.fillStyle = makeJadeGradient(ctx, -hearthH, hearthH);
    ctx.fill();
    ctx.strokeStyle = withAlpha(PALETTE.jadeBright, 0.92);
    ctx.lineWidth = Math.max(1.1, m.fineStroke);
    ctx.stroke();
    ctx.restore();

    // Calm breathing warm ember core inside the jade bezel
    const emberPulse = 0.84 + 0.16 * Math.sin(m.timeSec * 3.1 + g.phase);
    traceDiamond(ctx, 0, hearthY, hearthW * 0.62, hearthH * 0.64);
    ctx.fillStyle = withAlpha(m.clanColor, emberPulse);
    ctx.fill();

    if (m.isTiny) {
      traceDiamond(ctx, 0, hearthY - hearthH * 0.06, hearthW * 0.34, hearthH * 0.4);
      ctx.fillStyle = PALETTE.amberBright;
      ctx.fill();
    } else {
      drawApertureGlyph(ctx, g.apertureStyle, 0, hearthY, hearthW * 0.56, m.elementColor, PALETTE.amberBright, m);
      if (m.isLarge) {
        drawElementMineralMark(
          ctx,
          element,
          0,
          brazierTopY + (brazierBotY - brazierTopY) * 0.54,
          r * 0.085,
          m.elementColor,
          m,
        );
      }
    }
  }

  // 4. Upward-Drifting Angular Diamond Spark Runes
  const drawSpark = (
    baseX: number,
    baseY: number,
    phaseOffset: number,
    sizeFactor: number,
    style: StyleIndex4,
  ): void => {
    let sx = baseX;
    let sy = baseY;
    let alpha = 1;

    if (m.isTiny) {
      // Keep tiny sparks perpetually bold with gentle bobbing
      sy += Math.sin(m.timeSec * 2.4 + g.phase + phaseOffset * Math.PI * 2) * 0.04 * r;
    } else {
      // Smooth cyclic ascent with soft fade at top/bottom bounds; bright at t=0
      const cycle = ((m.timeSec * 0.38 + phaseOffset) % 1 + 1) % 1;
      sy -= (cycle - 0.5) * 0.16 * r;
      sx += Math.sin(cycle * Math.PI * 2 + g.phase) * 0.024 * r;
      alpha = 0.32 + 0.68 * Math.sin(cycle * Math.PI);
    }

    drawFloatingRune(
      ctx,
      m.isTiny ? 3 : style,
      sx,
      sy,
      r * sizeFactor,
      m.clanColor,
      PALETTE.amberBright,
      m,
      pass,
      alpha,
    );
  };

  drawSpark(-0.44 * ax * r, Math.max(-0.62 * r, -0.58 * ay * r), 0.38, m.isTiny ? 0.16 : 0.13, 3);
  drawSpark(0.45 * ax * r, Math.max(-0.59 * r, -0.55 * ay * r), 0.62, m.isTiny ? 0.14 : 0.115, g.runeStyle);
  if (m.isLarge) {
    drawSpark(
      (g.flankVariant === 1 ? -0.76 : 0.76) * ax * r,
      -0.02 * ay * r,
      0.5,
      0.09,
      ((g.runeStyle + 3) % 4) as StyleIndex4,
    );
  }
}

function dispatchClanPass(
  ctx: CanvasRenderingContext2D,
  spec: CreatureRenderSpec,
  genome: SpeciesVisualGenome,
  m: RenderMetrics,
  pass: RenderPass,
): void {
  switch (spec.clan) {
    case 'corrode':
      drawCorrodeClan(ctx, genome, m, spec.element, pass);
      break;
    case 'seal':
      drawSealClan(ctx, genome, m, spec.element, pass);
      break;
    case 'echo':
      drawEchoClan(ctx, genome, m, spec.element, pass);
      break;
    case 'ember':
      drawEmberClan(ctx, genome, m, spec.element, pass);
      break;
  }
}

let sharedFlashScratch: HTMLCanvasElement | null = null;

/**
 * Releases the module-level creature hit-flash scratch canvas on scene teardown.
 */
export function disposeCreatureCaches(): void {
  gradientCacheByCtx = new WeakMap<CanvasRenderingContext2D, Map<string, CanvasGradient>>();
  if (sharedFlashScratch !== null) {
    sharedFlashScratch.width = 0;
    sharedFlashScratch.height = 0;
    sharedFlashScratch = null;
  }
}

function renderCreatureLayers(
  ctx: CanvasRenderingContext2D,
  spec: CreatureRenderSpec,
  genome: SpeciesVisualGenome,
  m: RenderMetrics,
  bodyScale: number,
  bodyOffsetY: number,
  pass: RenderPass,
  withVectorFlash = false,
): void {
  drawBossBackHalo(ctx, m, pass);
  if (withVectorFlash) {
    drawBossBackHalo(ctx, m, 'flash');
  }

  ctx.save();
  ctx.translate(0, bodyOffsetY);
  if (!m.isTiny) {
    ctx.rotate(genome.poiseTilt * 0.5);
  }
  ctx.scale(bodyScale, bodyScale);
  dispatchClanPass(ctx, spec, genome, m, pass);
  if (withVectorFlash) {
    dispatchClanPass(ctx, spec, genome, m, 'flash');
  }
  ctx.restore();

  drawBossCrownSeal(ctx, m, pass);
  if (withVectorFlash) {
    drawBossCrownSeal(ctx, m, 'flash');
  }

  drawAffixPips(ctx, spec.affixes, m);
}

function tryDrawWithSourceAtopFlash(
  ctx: CanvasRenderingContext2D,
  spec: CreatureRenderSpec,
  genome: SpeciesVisualGenome,
  m: RenderMetrics,
  bodyScale: number,
  bodyOffsetY: number,
  basePass: RenderPass,
): boolean {
  if (typeof document === 'undefined' || typeof ctx.drawImage !== 'function') {
    return false;
  }

  let scaleFactor = 1;
  if (typeof ctx.getTransform === 'function') {
    const tr = ctx.getTransform();
    const sx = Math.hypot(tr.a, tr.b);
    const sy = Math.hypot(tr.c, tr.d);
    const maxScale = Math.max(sx, sy);
    if (Number.isFinite(maxScale) && maxScale > 0) {
      scaleFactor = Math.max(1, Math.min(4, Math.ceil(maxScale)));
    }
  }

  const logicalDim = Math.max(2, Math.ceil((m.size * 1.08) / 2) * 2);
  const pixelDim = Math.max(2, Math.ceil(logicalDim * scaleFactor));

  if (!sharedFlashScratch) {
    sharedFlashScratch = document.createElement('canvas');
  }
  const scratch = sharedFlashScratch;
  // High-water mark prevents backing-store reallocation when alternating 84px & 128px hit-flashes
  if (scratch.width < pixelDim || scratch.height < pixelDim) {
    scratch.width = Math.max(scratch.width, pixelDim);
    scratch.height = Math.max(scratch.height, pixelDim);
  }

  const sCtx = scratch.getContext('2d');
  if (!sCtx) {
    return false;
  }

  sCtx.save();
  try {
    sCtx.setTransform(1, 0, 0, 1, 0, 0);
    sCtx.clearRect(0, 0, scratch.width, scratch.height);
    sCtx.setTransform(scaleFactor, 0, 0, scaleFactor, 0, 0);
    sCtx.translate(logicalDim / 2, logicalDim / 2);

    renderCreatureLayers(sCtx, spec, genome, m, bodyScale, bodyOffsetY, basePass);

    sCtx.globalCompositeOperation = 'source-atop';
    sCtx.save();
    sCtx.globalAlpha *= m.flash;
    sCtx.fillStyle = makeFlashGradient(sCtx, m.r);
    sCtx.fillRect(-logicalDim / 2, -logicalDim / 2, logicalDim, logicalDim);
    sCtx.restore();
  } finally {
    sCtx.restore();
  }

  ctx.drawImage(
    scratch,
    0,
    0,
    pixelDim,
    pixelDim,
    -logicalDim / 2,
    -logicalDim / 2,
    logicalDim,
    logicalDim,
  );
  return true;
}

/**
 * Draws a procedural layered ink-and-jade creature centered at `(cx, cy)` inside a `size x size` box.
 * Leaves caller CanvasRenderingContext2D state completely untouched.
 */
export function drawCreature(
  ctx: CanvasRenderingContext2D,
  spec: CreatureRenderSpec,
  cx: number,
  cy: number,
  size: number,
  timeSec = 0,
): void {
  if (!Number.isFinite(size) || size <= 0 || !Number.isFinite(cx) || !Number.isFinite(cy)) {
    return;
  }

  const safeTime = typeof timeSec === 'number' && Number.isFinite(timeSec) ? timeSec : 0;
  const genome = deriveSpeciesGenome(spec.speciesId);
  const m = createMetrics(spec, size, safeTime, genome);
  const basePass: RenderPass = m.undiscovered ? 'undiscovered' : 'full';
  // Frame boss bodies cleanly inside the ceremonial twin-arch back halo & below the amber crown seal.
  const bossBodyFactor = m.isTiny ? 0.7 : 0.74;
  const bodyScale = m.breathScale * (m.isBoss ? bossBodyFactor : 1);
  const bodyOffsetY =
    (SPRITE_NORMALIZED.bodyCenterY + (m.isBoss ? 0.02 : 0)) * m.r +
    m.breathY * (m.isBoss ? 0.65 : 1);

  ctx.save();
  try {
    if (typeof ctx.setLineDash === 'function') {
      ctx.setLineDash(DASH_EMPTY);
    }
    ctx.translate(cx, cy);
    if (spec.facing === 'left') {
      ctx.scale(-1, 1);
    }

    // 1. Subtle ground contact shadow beneath hull (omitted at <= 40px for crispness; never flashed)
    drawGroundShadow(ctx, m, spec.clan);

    // 2. Main creature layers with clean silhouette-conforming warm ivory-amber hit flash
    if (
      m.flash > 0 &&
      tryDrawWithSourceAtopFlash(ctx, spec, genome, m, bodyScale, bodyOffsetY, basePass)
    ) {
      return;
    }

    // Standard render path (or fallback vector flash path if offscreen canvas is unavailable)
    renderCreatureLayers(ctx, spec, genome, m, bodyScale, bodyOffsetY, basePass, m.flash > 0);
  } finally {
    ctx.restore();
  }
}

/**
 * Renders a creature into a fresh `size x size` HTMLCanvasElement.
 * Throws an explicit Error if a 2D rendering context cannot be acquired.
 */
export function renderCreatureToCanvas(
  spec: CreatureRenderSpec,
  size: number,
  timeSec = 0,
): HTMLCanvasElement {
  const pixelSize = Number.isFinite(size) && size > 0 ? Math.max(1, Math.round(size)) : 0;
  const canvas = document.createElement('canvas');
  canvas.width = pixelSize;
  canvas.height = pixelSize;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to acquire 2D rendering context for creature canvas.');
  }

  if (pixelSize > 0) {
    drawCreature(ctx, spec, pixelSize / 2, pixelSize / 2, pixelSize, timeSec);
  }
  return canvas;
}

/**
 * Pre-warms deterministic species genomes, cached Canvas2D gradients, and browser
 * path/gradient pipelines for an upcoming floor's creatures on a single tiny scratch
 * canvas so first-sight roamers and battle entry never stall mid-frame.
 */
export function prewarmCreatureRenderer(
  specs: readonly CreatureRenderSpec[],
  sizes: readonly number[],
): number {
  if (
    specs.length === 0 ||
    sizes.length === 0 ||
    typeof document === 'undefined' ||
    typeof document.createElement !== 'function'
  ) {
    return 0;
  }
  const maxSize = sizes.reduce((m, s) => (Number.isFinite(s) && s > m ? s : m), 0);
  if (maxSize <= 0) {
    return 0;
  }
  const dim = Math.max(32, Math.ceil(maxSize * 1.15));
  const scratch = document.createElement('canvas');
  scratch.width = dim;
  scratch.height = dim;
  const ctx = scratch.getContext('2d');
  if (!ctx) {
    scratch.width = 0;
    scratch.height = 0;
    return 0;
  }

  let warmed = 0;
  const seen = new Set<string>();
  try {
    for (const spec of specs) {
      for (const size of sizes) {
        if (!Number.isFinite(size) || size <= 0) {
          continue;
        }
        const key = `${spec.speciesId}|${spec.clan}|${spec.element}|${spec.isBoss ? 1 : 0}|${Math.round(size)}`;
        if (seen.has(key)) {
          continue;
        }
        seen.add(key);
        ctx.clearRect(0, 0, dim, dim);
        drawCreature(ctx, spec, dim / 2, dim / 2, size, 0);
        warmed += 1;
      }
    }
  } finally {
    scratch.width = 0;
    scratch.height = 0;
  }
  return warmed;
}
