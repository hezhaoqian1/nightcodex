import { describe, expect, it, vi } from 'vitest';

import {
  FLOOR_THEMES,
  drawThemedFloorSurface,
  drawThemedWallCapRelief,
  type CorridorAxis,
  type FloorNumber,
} from '../src/render/floorThemes';
import {
  PALETTE,
  contrastRatio,
  hexToRgb,
  relativeLuminance,
  withAlpha,
} from '../src/render/palette';
import {
  EXPLORED_FLOOR_FOG_ALPHA,
  drawCorridorDepthPass,
  type DungeonRenderCell,
} from '../src/render/tiles';

const ALL_FLOORS: readonly FloorNumber[] = [1, 2, 3, 4, 5];
const ALL_AXES: readonly CorridorAxis[] = ['none', 'horizontal', 'vertical'];
const TEST_SIZES: readonly number[] = [12, 16, 24, 32, 48, 64];

type Matrix3x3 = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];

// Machado et al. (2009) severity=1.0 CVD simulation matrices
const MACHADO_PROTAN: Matrix3x3 = [
  [0.152286, 1.052583, -0.204868],
  [0.114503, 0.786281, 0.099216],
  [-0.003882, -0.048116, 1.051998],
];
const MACHADO_DEUTAN: Matrix3x3 = [
  [0.367322, 0.860646, -0.227968],
  [0.280085, 0.672501, 0.047413],
  [-0.01182, 0.04294, 0.968881],
];
const MACHADO_TRITAN: Matrix3x3 = [
  [1.255528, -0.076749, -0.178779],
  [-0.078411, 0.930809, 0.147602],
  [0.004733, 0.691367, 0.3039],
];

const CVD_MODES: readonly (readonly [string, Matrix3x3])[] = [
  ['Protanopia', MACHADO_PROTAN],
  ['Deuteranopia', MACHADO_DEUTAN],
  ['Tritanopia', MACHADO_TRITAN],
];

interface RgbFloat {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

function channelToLinear(c: number): number {
  const s = Math.max(0, Math.min(255, c)) / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function rgbLuminance(rgb: RgbFloat): number {
  return 0.2126 * channelToLinear(rgb.r) + 0.7152 * channelToLinear(rgb.g) + 0.0722 * channelToLinear(rgb.b);
}

function lumContrastRatio(l1: number, l2: number): number {
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function simulatedLuminance(hex: string, m: Matrix3x3): number {
  const { r, g, b } = hexToRgb(hex);
  const lr = channelToLinear(r);
  const lg = channelToLinear(g);
  const lb = channelToLinear(b);
  const nr = Math.max(0, Math.min(1, m[0][0] * lr + m[0][1] * lg + m[0][2] * lb));
  const ng = Math.max(0, Math.min(1, m[1][0] * lr + m[1][1] * lg + m[1][2] * lb));
  const nb = Math.max(0, Math.min(1, m[2][0] * lr + m[2][1] * lg + m[2][2] * lb));
  return 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
}

function cvdContrastRatio(fgHex: string, bgHex: string, m: Matrix3x3): number {
  return lumContrastRatio(simulatedLuminance(fgHex, m), simulatedLuminance(bgHex, m));
}

function blendOver(fg: RgbFloat, bg: RgbFloat, alpha: number): RgbFloat {
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  };
}

function rgbDist(hexA: string, hexB: string): number {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  return Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);
}

function parseStyleRgba(style: string): { readonly r: number; readonly g: number; readonly b: number; readonly a: number } | null {
  const m = /^rgba\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/.exec(style);
  if (m === null) {
    return null;
  }
  return {
    r: Number(m[1]),
    g: Number(m[2]),
    b: Number(m[3]),
    a: Number(m[4]),
  };
}

function blendOpaqueHex(fgHex: string, bgHex: string, alpha: number): string {
  const fg = hexToRgb(fgHex);
  const bg = hexToRgb(bgHex);
  const r = Math.round(fg.r * alpha + bg.r * (1 - alpha));
  const g = Math.round(fg.g * alpha + bg.g * (1 - alpha));
  const b = Math.round(fg.b * alpha + bg.b * (1 - alpha));
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`.toUpperCase();
}

interface FillRectRecord {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly style: string;
  readonly alpha: number;
}

interface StrokeRectRecord {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface ArcRecord {
  readonly cx: number;
  readonly cy: number;
  readonly rx: number;
  readonly ry: number;
  readonly startAngle: number;
  readonly endAngle: number;
  readonly transformed: boolean;
}

interface SubpathRecord {
  readonly start: { readonly x: number; readonly y: number };
  readonly points: readonly { readonly x: number; readonly y: number }[];
  readonly closedByClosePath: boolean;
  readonly op: 'fill' | 'stroke';
}

interface SpyCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly fillRects: FillRectRecord[];
  readonly strokeRects: StrokeRectRecord[];
  readonly arcs: ArcRecord[];
  readonly rectPaths: StrokeRectRecord[];
  readonly subpaths: SubpathRecord[];
  readonly calledMethods: Set<string>;
  readonly getSaveDepth: () => number;
  readonly getMinSaveDepth: () => number;
  readonly getDrawOps: () => number;
  readonly reset: () => void;
}

type FullCanvasMethod =
  | 'save'
  | 'restore'
  | 'fillRect'
  | 'strokeRect'
  | 'beginPath'
  | 'moveTo'
  | 'lineTo'
  | 'closePath'
  | 'arc'
  | 'rect'
  | 'fill'
  | 'stroke'
  | 'translate'
  | 'scale';

function createConfigurableCtx(omit: readonly FullCanvasMethod[] = []): SpyCtxHandle {
  const omitted = new Set<FullCanvasMethod>(omit);
  const fillRects: FillRectRecord[] = [];
  const strokeRects: StrokeRectRecord[] = [];
  const arcs: ArcRecord[] = [];
  const rectPaths: StrokeRectRecord[] = [];
  const subpaths: SubpathRecord[] = [];
  const calledMethods = new Set<string>();
  let saveDepth = 0;
  let minSaveDepth = 0;
  let drawOps = 0;
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  const transformStack: { readonly tx: number; readonly ty: number; readonly sx: number; readonly sy: number }[] = [];
  let pendingSubpaths: {
    start: { readonly x: number; readonly y: number };
    points: { readonly x: number; readonly y: number }[];
    closedByClosePath: boolean;
  }[] = [];
  let activeSubpath: {
    start: { readonly x: number; readonly y: number };
    points: { readonly x: number; readonly y: number }[];
    closedByClosePath: boolean;
  } | null = null;

  const base: Record<string, unknown> = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
  };

  if (!omitted.has('save')) {
    base.save = (): void => {
      calledMethods.add('save');
      saveDepth += 1;
      transformStack.push({ tx, ty, sx, sy });
    };
  }
  if (!omitted.has('restore')) {
    base.restore = (): void => {
      calledMethods.add('restore');
      saveDepth -= 1;
      if (saveDepth < minSaveDepth) {
        minSaveDepth = saveDepth;
      }
      const prev = transformStack.pop();
      if (prev !== undefined) {
        tx = prev.tx;
        ty = prev.ty;
        sx = prev.sx;
        sy = prev.sy;
      }
    };
  }
  if (!omitted.has('fillRect')) {
    base.fillRect = (x: number, y: number, w: number, h: number): void => {
      calledMethods.add('fillRect');
      drawOps += 1;
      fillRects.push({
        x,
        y,
        w,
        h,
        style: String(base.fillStyle),
        alpha: Number(base.globalAlpha),
      });
    };
  }
  if (!omitted.has('strokeRect')) {
    base.strokeRect = (x: number, y: number, w: number, h: number): void => {
      calledMethods.add('strokeRect');
      drawOps += 1;
      strokeRects.push({ x, y, w, h });
    };
  }
  if (!omitted.has('beginPath')) {
    base.beginPath = (): void => {
      calledMethods.add('beginPath');
      pendingSubpaths = [];
      activeSubpath = null;
    };
  }
  if (!omitted.has('moveTo')) {
    base.moveTo = (x: number, y: number): void => {
      calledMethods.add('moveTo');
      const pt = { x: tx + x * sx, y: ty + y * sy };
      activeSubpath = { start: pt, points: [pt], closedByClosePath: false };
      pendingSubpaths.push(activeSubpath);
    };
  }
  if (!omitted.has('lineTo')) {
    base.lineTo = (x: number, y: number): void => {
      calledMethods.add('lineTo');
      const pt = { x: tx + x * sx, y: ty + y * sy };
      if (activeSubpath === null) {
        activeSubpath = { start: pt, points: [pt], closedByClosePath: false };
        pendingSubpaths.push(activeSubpath);
      } else {
        activeSubpath.points.push(pt);
      }
    };
  }
  if (!omitted.has('closePath')) {
    base.closePath = (): void => {
      calledMethods.add('closePath');
      if (activeSubpath !== null) {
        activeSubpath.closedByClosePath = true;
      }
    };
  }
  if (!omitted.has('arc')) {
    base.arc = (cx: number, cy: number, r: number, startAngle: number, endAngle: number): void => {
      calledMethods.add('arc');
      arcs.push({
        cx: tx + cx * sx,
        cy: ty + cy * sy,
        rx: r * Math.abs(sx),
        ry: r * Math.abs(sy),
        startAngle,
        endAngle,
        transformed: tx !== 0 || ty !== 0 || sx !== 1 || sy !== 1,
      });
    };
  }
  if (!omitted.has('rect')) {
    base.rect = (x: number, y: number, w: number, h: number): void => {
      calledMethods.add('rect');
      rectPaths.push({ x: tx + x * sx, y: ty + y * sy, w: w * sx, h: h * sy });
      const p0 = { x: tx + x * sx, y: ty + y * sy };
      const p1 = { x: tx + (x + w) * sx, y: ty + y * sy };
      const p2 = { x: tx + (x + w) * sx, y: ty + (y + h) * sy };
      const p3 = { x: tx + x * sx, y: ty + (y + h) * sy };
      activeSubpath = { start: p0, points: [p0, p1, p2, p3], closedByClosePath: true };
      pendingSubpaths.push(activeSubpath);
    };
  }
  if (!omitted.has('fill')) {
    base.fill = (): void => {
      calledMethods.add('fill');
      drawOps += 1;
      for (const sp of pendingSubpaths) {
        subpaths.push({
          start: sp.start,
          points: sp.points.slice(),
          closedByClosePath: sp.closedByClosePath,
          op: 'fill',
        });
      }
    };
  }
  if (!omitted.has('stroke')) {
    base.stroke = (): void => {
      calledMethods.add('stroke');
      drawOps += 1;
      for (const sp of pendingSubpaths) {
        subpaths.push({
          start: sp.start,
          points: sp.points.slice(),
          closedByClosePath: sp.closedByClosePath,
          op: 'stroke',
        });
      }
    };
  }
  if (!omitted.has('translate')) {
    base.translate = (dx: number, dy: number): void => {
      calledMethods.add('translate');
      tx += dx * sx;
      ty += dy * sy;
    };
  }
  if (!omitted.has('scale')) {
    base.scale = (xScale: number, yScale: number): void => {
      calledMethods.add('scale');
      sx *= xScale;
      sy *= yScale;
    };
  }

  return {
    ctx: base as unknown as CanvasRenderingContext2D,
    fillRects,
    strokeRects,
    arcs,
    rectPaths,
    subpaths,
    calledMethods,
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
    getDrawOps: () => drawOps,
    reset: () => {
      fillRects.length = 0;
      strokeRects.length = 0;
      arcs.length = 0;
      rectPaths.length = 0;
      subpaths.length = 0;
      calledMethods.clear();
      saveDepth = 0;
      minSaveDepth = 0;
      drawOps = 0;
      tx = 0;
      ty = 0;
      sx = 1;
      sy = 1;
      transformStack.length = 0;
      pendingSubpaths = [];
      activeSubpath = null;
    },
  };
}

// =============================================================================
// [WORLD-AUD-5.2][P2] — 4F aqueduct explored floor & corridor trough readability
// =============================================================================

describe('[WORLD-AUD-5.2][P2] 4F aqueduct explored floorBase & corridor trough separation vs abyssBg', () => {
  it('separates 4F explored floorBase and visible/explored corridor culvert troughs cleanly above abyssBg while preserving WCAG/CVD, 2.5D ramp, and inter-floor separation', () => {
    const p4 = FLOOR_THEMES[4].palette;
    const abyssRgb = hexToRgb(p4.abyssBg);
    const baseRgb = hexToRgb(p4.floorBase);

    const lCrack = relativeLuminance(p4.crackInk);
    const lAbyss = relativeLuminance(p4.abyssBg);
    const lShadow = relativeLuminance(p4.wallShadowInk);
    const lBase = relativeLuminance(p4.floorBase);
    const lWash = relativeLuminance(p4.floorWash);
    const lFace = relativeLuminance(p4.wallFace);
    const lCap = relativeLuminance(p4.wallCap);

    // 1. Strict 4F tonal & 2.5D hierarchy
    expect(lCrack, 'L(crackInk) < L(abyssBg)').toBeLessThan(lAbyss);
    expect(lAbyss, 'L(abyssBg) < L(wallShadowInk)').toBeLessThan(lShadow);
    expect(lShadow, 'L(wallShadowInk) < L(floorBase)').toBeLessThan(lBase);
    expect(lBase, 'L(floorBase) < L(floorWash)').toBeLessThan(lWash);
    expect(lWash, 'L(floorWash) <= 0.022').toBeLessThanOrEqual(0.022);
    expect(lWash, 'L(floorWash) < L(wallFace)').toBeLessThan(lFace);
    expect(lFace, 'L(wallFace) <= 0.022').toBeLessThanOrEqual(0.022);
    expect(lCap, 'L(wallCap) in [0.039, 0.044]').toBeGreaterThanOrEqual(0.039);
    expect(lCap, 'L(wallCap) in [0.039, 0.044]').toBeLessThanOrEqual(0.044);

    const shadowRatio = lShadow / lBase;
    expect(shadowRatio, '4F L(wallShadowInk)/L(floorBase) >= 0.60').toBeGreaterThanOrEqual(0.6);
    expect(shadowRatio, '4F L(wallShadowInk)/L(floorBase) <= 0.85').toBeLessThanOrEqual(0.85);
    expect(contrastRatio(p4.wallFace, p4.floorBase), '4F CR(wallFace, floorBase) >= 1.20').toBeGreaterThanOrEqual(1.2);
    expect(contrastRatio(p4.wallCap, p4.wallFace), '4F CR(wallCap, wallFace) >= 1.38').toBeGreaterThanOrEqual(1.38);

    // 2. Explored 4F floorBase under 50% explored fog separates cleanly above abyssBg
    const expFloorRgb = blendOver(abyssRgb, baseRgb, EXPLORED_FLOOR_FOG_ALPHA);
    const lExpFloor = rgbLuminance(expFloorRgb);
    const crExpFloorVsAbyss = lumContrastRatio(lExpFloor, lAbyss);
    expect(
      crExpFloorVsAbyss,
      `4F explored floorBase CR vs abyssBg (${crExpFloorVsAbyss.toFixed(4)}:1) must clear >= 1.030:1`,
    ).toBeGreaterThanOrEqual(1.03);
    expect(expFloorRgb.r - abyssRgb.r, '4F explored floorBase dR vs abyssBg >= +1').toBeGreaterThanOrEqual(1);
    expect(expFloorRgb.g - abyssRgb.g, '4F explored floorBase dG vs abyssBg >= +5').toBeGreaterThanOrEqual(5);
    expect(expFloorRgb.b - abyssRgb.b, '4F explored floorBase dB vs abyssBg >= +5').toBeGreaterThanOrEqual(5);

    // 3. Measure ACTUAL rendered 4F corridor trough fillRect from drawThemedFloorSurface (no tautologies)
    const size = 48;
    for (const axis of ['horizontal', 'vertical'] as const) {
      const spy = createConfigurableCtx();
      drawThemedFloorSurface(spy.ctx, FLOOR_THEMES[4], 6, 3, 0, 0, size, axis);
      expect(spy.getSaveDepth()).toBe(0);

      const troughRect = spy.fillRects.find((r) =>
        axis === 'horizontal'
          ? Math.abs(r.x) < 0.1 && Math.abs(r.w - size) < 0.1 && Math.abs(r.y - size * 0.28) < 0.2
          : Math.abs(r.y) < 0.1 && Math.abs(r.h - size) < 0.1 && Math.abs(r.x - size * 0.28) < 0.2,
      );
      expect(troughRect, `4F ${axis} corridor trough fillRect must be rendered`).toBeDefined();
      const parsedTrough = troughRect !== undefined ? parseStyleRgba(troughRect.style) : null;
      expect(parsedTrough, `4F ${axis} corridor trough style must be rgba()`).not.toBeNull();
      if (parsedTrough !== null) {
        const visTroughRgb = blendOver(parsedTrough, baseRgb, parsedTrough.a);
        const lVisTrough = rgbLuminance(visTroughRgb);
        // Clearly recessed below floorBase
        expect(
          lBase - lVisTrough,
          `4F ${axis} visible trough must stay recessed below floorBase (deltaL >= 0.0020)`,
        ).toBeGreaterThanOrEqual(0.002);
        // Strictly lighter than abyssBg (never inverted darker than unexplored void!)
        expect(
          lVisTrough,
          `4F ${axis} visible trough L=${lVisTrough.toFixed(5)} must exceed abyssBg L=${lAbyss.toFixed(5)}`,
        ).toBeGreaterThan(lAbyss * 1.35);
        expect(visTroughRgb.r - abyssRgb.r, `4F ${axis} visible trough dR > 0`).toBeGreaterThan(0);
        expect(visTroughRgb.g - abyssRgb.g, `4F ${axis} visible trough dG >= 3`).toBeGreaterThanOrEqual(3);
        expect(visTroughRgb.b - abyssRgb.b, `4F ${axis} visible trough dB >= 3`).toBeGreaterThanOrEqual(3);

        // Under 50% explored veil, trough remains visibly lighter than abyssBg on EVERY RGB channel
        const expTroughRgb = blendOver(abyssRgb, visTroughRgb, EXPLORED_FLOOR_FOG_ALPHA);
        const lExpTrough = rgbLuminance(expTroughRgb);
        expect(
          lExpTrough,
          `4F ${axis} explored trough L=${lExpTrough.toFixed(5)} must stay >= 1.15x abyssBg L=${lAbyss.toFixed(5)}`,
        ).toBeGreaterThanOrEqual(lAbyss * 1.15);
        expect(expTroughRgb.r - abyssRgb.r, `4F ${axis} explored trough dR > 0`).toBeGreaterThan(0);
        expect(expTroughRgb.g - abyssRgb.g, `4F ${axis} explored trough dG >= 1.5`).toBeGreaterThanOrEqual(1.5);
        expect(expTroughRgb.b - abyssRgb.b, `4F ${axis} explored trough dB >= 1.5`).toBeGreaterThanOrEqual(1.5);
      }
    }

    // 4. WCAG 2.1 AA (>= 4.5:1) in Normal + Machado P/D/T CVD across foregrounds & markers on 4F dark grounds
    const foregrounds: readonly (readonly [string, string])[] = [
      ['textPrimary', PALETTE.textPrimary],
      ['textSecondary', PALETTE.textSecondary],
      ['textMuted', PALETTE.textMuted],
      ['amberPrimary', PALETTE.amberPrimary],
      ['amberBright', PALETTE.amberBright],
      ['allyTeal', PALETTE.allyTeal],
      ['foeOchre', PALETTE.foeOchre],
      ['dangerCoral', PALETTE.dangerCoral],
      ['jadeBright', PALETTE.jadeBright],
      ['weaknessViolet', PALETTE.weaknessViolet],
      ['clanCorrode', PALETTE.clanCorrode],
    ];
    for (const [bgName, bgHex] of [
      ['abyssBg', p4.abyssBg],
      ['floorBase', p4.floorBase],
      ['floorWash', p4.floorWash],
      ['wallFace', p4.wallFace],
    ] as const) {
      for (const [fgName, fgHex] of foregrounds) {
        expect(
          contrastRatio(fgHex, bgHex),
          `4F ${bgName} (${bgHex}) vs ${fgName} [Normal] >= 4.5:1`,
        ).toBeGreaterThanOrEqual(4.5);
        for (const [modeName, matrix] of CVD_MODES) {
          expect(
            cvdContrastRatio(fgHex, bgHex, matrix),
            `4F ${bgName} (${bgHex}) vs ${fgName} [${modeName}] >= 4.5:1`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }

    // 5. Inter-floor Euclidean RGB chromatic separation across all 10 floor pairs (1..5)
    for (let i = 0; i < ALL_FLOORS.length; i += 1) {
      for (let j = i + 1; j < ALL_FLOORS.length; j += 1) {
        const fi = ALL_FLOORS[i];
        const fj = ALL_FLOORS[j];
        if (fi === undefined || fj === undefined) continue;
        const pi = FLOOR_THEMES[fi].palette;
        const pj = FLOOR_THEMES[fj].palette;
        expect(rgbDist(pi.floorBase, pj.floorBase), `${fi}F vs ${fj}F floorBase dist >= 12`).toBeGreaterThanOrEqual(12);
        expect(rgbDist(pi.wallFace, pj.wallFace), `${fi}F vs ${fj}F wallFace dist >= 14`).toBeGreaterThanOrEqual(14);
        expect(rgbDist(pi.wallCap, pj.wallCap), `${fi}F vs ${fj}F wallCap dist >= 22`).toBeGreaterThanOrEqual(22);
      }
    }
  });

  it('keeps DOORWAY_THRESHOLD_STYLES[4] dynamically synchronized with 4F floorBase & abyssBg with zero WITH_ALPHA_CACHE churn', () => {
    const p4 = FLOOR_THEMES[4].palette;
    const expectedVisibleSubstrate = p4.floorBase.toUpperCase();
    const expectedExploredSubstrate = blendOpaqueHex(p4.abyssBg, p4.floorBase, EXPLORED_FLOOR_FOG_ALPHA);

    const makeDoorwayGrid = (fog: 'visible' | 'explored'): DungeonRenderCell[] => [
      { x: 0, y: 0, walkable: false, fog, marker: 'none', hasLantern: false },
      { x: 1, y: 0, walkable: true, fog, marker: 'none', hasLantern: false, isCorridor: false },
      { x: 2, y: 0, walkable: false, fog, marker: 'none', hasLantern: false },
      { x: 0, y: 1, walkable: true, fog, marker: 'none', hasLantern: false, isCorridor: true },
      { x: 1, y: 1, walkable: true, fog, marker: 'none', hasLantern: false, isCorridor: false },
      { x: 2, y: 1, walkable: true, fog, marker: 'none', hasLantern: false, isCorridor: true },
      { x: 0, y: 2, walkable: false, fog, marker: 'none', hasLantern: false },
      { x: 1, y: 2, walkable: true, fog, marker: 'none', hasLantern: false, isCorridor: false },
      { x: 2, y: 2, walkable: false, fog, marker: 'none', hasLantern: false },
    ];

    const visCells = makeDoorwayGrid('visible');
    const expCells = makeDoorwayGrid('explored');
    const visSpy = createConfigurableCtx();
    const expSpy = createConfigurableCtx();

    drawCorridorDepthPass(visSpy.ctx, visCells, visCells, 3, 3, null, 0, 0, 48, 4);
    drawCorridorDepthPass(expSpy.ctx, expCells, expCells, 3, 3, null, 0, 0, 48, 4);

    expect(
      visSpy.fillRects.some((r) => r.style.toUpperCase() === expectedVisibleSubstrate),
      `visible 4F doorway threshold must use dynamic floorBase (${expectedVisibleSubstrate})`,
    ).toBe(true);
    expect(
      expSpy.fillRects.some((r) => r.style.toUpperCase() === expectedExploredSubstrate),
      `explored 4F doorway threshold must use dynamic 50% abyssBg/floorBase blend (${expectedExploredSubstrate})`,
    ).toBe(true);

    // Verify every 4F palette hex hits Tier-1 PALETTE_ALPHA_TABLES with zero Tier-2 Map.set churn
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    try {
      for (const hex of [p4.abyssBg, p4.floorBase, p4.floorWash, p4.wallFace, p4.wallCap, p4.wallShadowInk, p4.crackInk]) {
        for (const alpha of [0.173, 0.389, 0.5, 0.62, 0.841]) {
          void withAlpha(hex, alpha);
        }
      }
      expect(mapSetSpy.mock.calls.length, '4F palette tokens must hit Tier-1 PALETTE_ALPHA_TABLES (0 Map.set churn)').toBe(0);
    } finally {
      mapSetSpy.mockRestore();
    }
  });
});

// =============================================================================
// [WORLD-AUD-5.3][P2] — floorThemes.ts public Canvas2D context guards
// =============================================================================

describe('[WORLD-AUD-5.3][P2] floorThemes.ts public Canvas2D context guards', () => {
  it('never throws on minimal { fillRect, beginPath, stroke, save, restore } stub passed to drawThemedFloorSurface across Floors 1..5, axes, coords, and sizes 12..64px', () => {
    let saveDepth = 0;
    const auditStub = {
      fillRect(): void {},
      beginPath(): void {},
      stroke(): void {},
      save(): void {
        saveDepth += 1;
      },
      restore(): void {
        saveDepth -= 1;
      },
    } as unknown as CanvasRenderingContext2D;

    for (const floor of ALL_FLOORS) {
      const theme = FLOOR_THEMES[floor];
      for (const axis of ALL_AXES) {
        for (const size of TEST_SIZES) {
          for (let gy = 0; gy < 4; gy += 1) {
            for (let gx = 0; gx < 4; gx += 1) {
              expect(
                () => drawThemedFloorSurface(auditStub, theme, gx, gy, 0, 0, size, axis),
                `floor=${floor} axis=${axis} size=${size} (${gx},${gy}) must not throw on minimal stub`,
              ).not.toThrow();
              expect(saveDepth, 'saveDepth must stay 0').toBe(0);
            }
          }
        }
      }
    }
  });

  it('guards every required core/path/arc method individually and degrades optional methods cleanly in drawThemedFloorSurface', () => {
    const requiredFloorMethods: readonly FullCanvasMethod[] = [
      'save',
      'restore',
      'fillRect',
      'beginPath',
      'moveTo',
      'lineTo',
      'closePath',
      'arc',
      'fill',
      'stroke',
    ];
    for (const missing of requiredFloorMethods) {
      const spy = createConfigurableCtx([missing]);
      for (const floor of ALL_FLOORS) {
        const theme = FLOOR_THEMES[floor];
        for (const axis of ALL_AXES) {
          for (let gx = 0; gx < 5; gx += 1) {
            expect(
              () => drawThemedFloorSurface(spy.ctx, theme, gx, gx + 1, 0, 0, 48, axis),
              `drawThemedFloorSurface missing "${missing}" floor=${floor} axis=${axis} must no-op cleanly`,
            ).not.toThrow();
          }
        }
      }
      expect(spy.getDrawOps(), `missing "${missing}" must emit 0 draw ops`).toBe(0);
      expect(spy.getSaveDepth(), `missing "${missing}" saveDepth === 0`).toBe(0);
      expect(spy.getMinSaveDepth(), `missing "${missing}" minSaveDepth === 0`).toBe(0);
    }

    // Optional methods (translate, scale, strokeRect, rect): omitting individually OR all together
    // must still render without throwing and preserve saveDepth === 0 across ALL 5 floors, axes, and sizes.
    const optionalFloorMethods: readonly FullCanvasMethod[] = ['translate', 'scale', 'strokeRect', 'rect'];
    const optionalCombos: readonly (readonly FullCanvasMethod[])[] = [
      ...optionalFloorMethods.map((m) => [m] as const),
      optionalFloorMethods,
    ];
    for (const omitted of optionalCombos) {
      const spy = createConfigurableCtx(omitted);
      for (const floor of ALL_FLOORS) {
        const theme = FLOOR_THEMES[floor];
        for (const axis of ALL_AXES) {
          for (const size of [12, 24, 48, 64] as const) {
            for (let gx = 0; gx < 6; gx += 1) {
              expect(
                () => drawThemedFloorSurface(spy.ctx, theme, gx, 2, 0, 0, size, axis),
                `drawThemedFloorSurface omitting [${omitted.join(',')}] floor=${floor} axis=${axis} sz=${size} must render cleanly`,
              ).not.toThrow();
            }
          }
        }
      }
      expect(spy.getDrawOps(), `omitting [${omitted.join(',')}] must still emit draw ops`).toBeGreaterThan(0);
      expect(spy.getSaveDepth(), `omitting [${omitted.join(',')}] saveDepth === 0`).toBe(0);
      expect(spy.getMinSaveDepth(), `omitting [${omitted.join(',')}] minSaveDepth === 0`).toBe(0);
    }

    // Native Canvas2D parity: when full ctx is provided, optional methods translate/scale/strokeRect are actively used.
    const fullSpy = createConfigurableCtx();
    for (const floor of ALL_FLOORS) {
      for (let gx = 0; gx < 10; gx += 1) {
        for (let gy = 0; gy < 4; gy += 1) {
          drawThemedFloorSurface(fullSpy.ctx, FLOOR_THEMES[floor], gx, gy, 0, 0, 48, 'none');
        }
      }
    }
    expect(fullSpy.calledMethods.has('translate')).toBe(true);
    expect(fullSpy.calledMethods.has('scale')).toBe(true);
    expect(fullSpy.calledMethods.has('strokeRect')).toBe(true);
    expect(fullSpy.getSaveDepth()).toBe(0);
  });

  it('never throws on minimal { beginPath, stroke, fill, moveTo, lineTo, rect } stub passed to drawThemedWallCapRelief across Floors 1..5, variants 0..1, sizes 12..64px', () => {
    let drawOps = 0;
    const auditWallStub = {
      lineCap: 'round',
      lineJoin: 'round',
      beginPath(): void {},
      stroke(): void {
        drawOps += 1;
      },
      fill(): void {
        drawOps += 1;
      },
      moveTo(): void {},
      lineTo(): void {},
      rect(): void {},
    } as unknown as CanvasRenderingContext2D;

    for (const floor of ALL_FLOORS) {
      const theme = FLOOR_THEMES[floor];
      for (const variant of [0, 1] as const) {
        for (const size of TEST_SIZES) {
          const capH = size * 0.68;
          const scale = size / 48;
          expect(
            () => drawThemedWallCapRelief(auditWallStub, theme, 0, 0, size, capH, scale, variant),
            `floor=${floor} variant=${variant} size=${size} must not throw on arc/closePath-free rect stub`,
          ).not.toThrow();
          expect(auditWallStub.lineCap).toBe('round');
          expect(auditWallStub.lineJoin).toBe('round');
        }
      }
    }
    expect(drawOps, 'minimal wall-cap stub renders degraded reliefs across all 5 floors').toBeGreaterThan(0);
  });

  it('preserves rect-free & closePath/arc-free compatibility in drawThemedWallCapRelief while 0-opping when core path methods are absent', () => {
    // 1. Rect-free mock (mon-core 1448a37 compatibility): must render with native arc & closePath
    const rectFree = createConfigurableCtx(['rect']);
    for (const floor of ALL_FLOORS) {
      for (const variant of [0, 1] as const) {
        expect(() =>
          drawThemedWallCapRelief(rectFree.ctx, FLOOR_THEMES[floor], 0, 0, 48, 32, 1, variant),
        ).not.toThrow();
      }
    }
    expect(rectFree.getDrawOps()).toBeGreaterThan(0);
    expect(rectFree.calledMethods.has('arc')).toBe(true);
    expect(rectFree.calledMethods.has('closePath')).toBe(true);
    expect(rectFree.getSaveDepth()).toBe(0);

    // 2. Ultra-minimal 5-method stub (omits rect, closePath, arc, save, restore, fillRect)
    const fiveMethodStub = createConfigurableCtx([
      'rect',
      'closePath',
      'arc',
      'save',
      'restore',
      'fillRect',
      'strokeRect',
      'translate',
      'scale',
    ]);
    for (const floor of ALL_FLOORS) {
      for (const variant of [0, 1] as const) {
        for (const size of TEST_SIZES) {
          expect(() =>
            drawThemedWallCapRelief(fiveMethodStub.ctx, FLOOR_THEMES[floor], 0, 0, size, size * 0.68, size / 48, variant),
          ).not.toThrow();
        }
      }
    }
    expect(fiveMethodStub.getDrawOps()).toBeGreaterThan(0);
    expect(fiveMethodStub.getSaveDepth()).toBe(0);

    // 3. Missing ANY single core wall-cap method (beginPath, stroke, fill, moveTo, lineTo) must safely 0-op
    const coreWallMethods: readonly FullCanvasMethod[] = ['beginPath', 'stroke', 'fill', 'moveTo', 'lineTo'];
    for (const missing of coreWallMethods) {
      const spy = createConfigurableCtx([missing]);
      for (const floor of ALL_FLOORS) {
        for (const variant of [0, 1] as const) {
          expect(() =>
            drawThemedWallCapRelief(spy.ctx, FLOOR_THEMES[floor], 0, 0, 48, 32, 1, variant),
          ).not.toThrow();
        }
      }
      expect(spy.getDrawOps(), `wallCap missing "${missing}" must emit 0 draw ops`).toBe(0);
    }
  });

  it('keeps fillLocalEllipse, traceUpperSemiArch, closeSubpathOrLineTo, and drawAqueductFloor strokeRect fallbacks geometrically sound and strictly within bounds', () => {
    const EPS = 1e-6;

    // 1. fillLocalEllipse fallback (translate/scale omitted): inscribed strictly within BOTH the native
    // ellipse bounding box [cx-rx, cx+rx] x [cy-ry, cy+ry] AND the tile bounds [tileX, tileX+size] x [tileY, tileY+size].
    let checkedNonCircularEllipses = 0;
    const tileX = 16;
    const tileY = 24;
    for (const floor of ALL_FLOORS) {
      const theme = FLOOR_THEMES[floor];
      for (const axis of ALL_AXES) {
        for (const size of [10, 12, 16, 24, 32, 48, 64] as const) {
          for (let gy = 0; gy < 4; gy += 1) {
            for (let gx = 0; gx < 6; gx += 1) {
              const full = createConfigurableCtx();
              const noXform = createConfigurableCtx(['translate', 'scale']);
              drawThemedFloorSurface(full.ctx, theme, gx, gy, tileX, tileY, size, axis);
              drawThemedFloorSurface(noXform.ctx, theme, gx, gy, tileX, tileY, size, axis);

              expect(
                noXform.arcs.length,
                `F${floor} axis=${axis} sz=${size} (${gx},${gy}) arc count parity`,
              ).toBe(full.arcs.length);

              for (let i = 0; i < full.arcs.length; i += 1) {
                const nat = full.arcs[i];
                const fb = noXform.arcs[i];
                if (nat === undefined || fb === undefined) continue;
                expect(Math.abs(fb.cx - nat.cx)).toBeLessThanOrEqual(EPS);
                expect(Math.abs(fb.cy - nat.cy)).toBeLessThanOrEqual(EPS);
                expect(Math.abs(fb.rx - fb.ry)).toBeLessThanOrEqual(EPS);
                if (!nat.transformed) continue;
                if (Math.abs(nat.rx - nat.ry) > 1e-4) {
                  checkedNonCircularEllipses += 1;
                }
                expect(
                  fb.rx,
                  `F${floor} axis=${axis} sz=${size} (${gx},${gy}) fallback r=${fb.rx.toFixed(4)} must be <= min(rx=${nat.rx.toFixed(4)}, ry=${nat.ry.toFixed(4)})`,
                ).toBeLessThanOrEqual(Math.min(nat.rx, nat.ry) + EPS);
                expect(
                  fb.cx - fb.rx,
                  `F${floor} axis=${axis} sz=${size} (${gx},${gy}) left edge inside tile`,
                ).toBeGreaterThanOrEqual(tileX - EPS);
                expect(
                  fb.cx + fb.rx,
                  `F${floor} axis=${axis} sz=${size} (${gx},${gy}) right edge inside tile`,
                ).toBeLessThanOrEqual(tileX + size + EPS);
                expect(
                  fb.cy - fb.ry,
                  `F${floor} axis=${axis} sz=${size} (${gx},${gy}) top edge inside tile`,
                ).toBeGreaterThanOrEqual(tileY - EPS);
                expect(
                  fb.cy + fb.ry,
                  `F${floor} axis=${axis} sz=${size} (${gx},${gy}) bottom edge inside tile`,
                ).toBeLessThanOrEqual(tileY + size + EPS);
              }
            }
          }
        }
      }
    }
    expect(checkedNonCircularEllipses, 'must exercise non-circular fillLocalEllipse calls').toBeGreaterThan(20);

    // 2. traceUpperSemiArch fallback (arc omitted): every native upper semi-arch (PI -> 0) across all
    // arched wall-cap variants corresponds to polyline vertices hitting apex (cx, cy - r) and right
    // spring (cx + r, cy), strictly inside [0, size] x [0, capH].
    let checkedArches = 0;
    const capSize = 48;
    const capH = 32;
    const archedCapVariants: readonly (readonly [FloorNumber, 0 | 1])[] = [
      [1, 1],
      [2, 1],
      [4, 1],
      [5, 0],
      [5, 1],
    ];
    for (const [floor, variant] of archedCapVariants) {
      const full = createConfigurableCtx();
      const noArc = createConfigurableCtx(['arc']);
      drawThemedWallCapRelief(full.ctx, FLOOR_THEMES[floor], 0, 0, capSize, capH, 1, variant);
      drawThemedWallCapRelief(noArc.ctx, FLOOR_THEMES[floor], 0, 0, capSize, capH, 1, variant);

      expect(full.arcs.length, `F${floor} v=${variant} full ctx emits upper semi-arches`).toBeGreaterThan(0);
      expect(noArc.arcs.length, `F${floor} v=${variant} arc-free ctx emits 0 arc calls`).toBe(0);

      const allPts = noArc.subpaths.flatMap((sp) => sp.points);
      expect(allPts.length).toBeGreaterThan(0);
      for (const pt of allPts) {
        expect(pt.x, `F${floor} v=${variant} vertex x inside [0, ${capSize}]`).toBeGreaterThanOrEqual(-EPS);
        expect(pt.x, `F${floor} v=${variant} vertex x inside [0, ${capSize}]`).toBeLessThanOrEqual(capSize + EPS);
        expect(pt.y, `F${floor} v=${variant} vertex y inside [0, ${capH}]`).toBeGreaterThanOrEqual(-EPS);
        expect(pt.y, `F${floor} v=${variant} vertex y inside [0, ${capH}]`).toBeLessThanOrEqual(capH + EPS);
      }

      for (const arch of full.arcs) {
        checkedArches += 1;
        const r = arch.rx;
        const hasApex = allPts.some(
          (pt) => Math.abs(pt.x - arch.cx) <= 1e-4 && Math.abs(pt.y - (arch.cy - r)) <= 1e-4,
        );
        const hasRightSpring = allPts.some(
          (pt) => Math.abs(pt.x - (arch.cx + r)) <= 1e-4 && Math.abs(pt.y - arch.cy) <= 1e-4,
        );
        expect(hasApex, `F${floor} v=${variant} arch apex (${arch.cx.toFixed(2)}, ${(arch.cy - r).toFixed(2)})`).toBe(
          true,
        );
        expect(
          hasRightSpring,
          `F${floor} v=${variant} arch right spring (${(arch.cx + r).toFixed(2)}, ${arch.cy.toFixed(2)})`,
        ).toBe(true);
      }
    }
    expect(checkedArches, 'must exercise all 10 upper semi-arch call sites across F1/F2/F4/F5').toBeGreaterThanOrEqual(10);

    // 3. closeSubpathOrLineTo fallback (closePath omitted): every closed subpath in F1 v=1 & F2 v=1
    // wall-cap relief terminates with lineTo returning to its exact moveTo origin (startX, startY).
    let checkedClosedSubpaths = 0;
    for (const [floor, variant] of [
      [1, 1],
      [2, 1],
    ] as const) {
      const full = createConfigurableCtx();
      const noClose = createConfigurableCtx(['closePath']);
      drawThemedWallCapRelief(full.ctx, FLOOR_THEMES[floor], 0, 0, capSize, capH, 1, variant);
      drawThemedWallCapRelief(noClose.ctx, FLOOR_THEMES[floor], 0, 0, capSize, capH, 1, variant);

      const fullClosed = full.subpaths.filter((sp) => sp.closedByClosePath);
      expect(fullClosed.length, `F${floor} v=${variant} must have closed relief subpaths`).toBeGreaterThan(0);
      expect(noClose.subpaths.length).toBe(full.subpaths.length);

      for (let i = 0; i < full.subpaths.length; i += 1) {
        const spFull = full.subpaths[i];
        const spFb = noClose.subpaths[i];
        if (spFull === undefined || spFb === undefined || !spFull.closedByClosePath) continue;
        checkedClosedSubpaths += 1;
        expect(spFb.closedByClosePath).toBe(false);
        const lastPt = spFb.points[spFb.points.length - 1];
        expect(lastPt).toBeDefined();
        if (lastPt !== undefined) {
          expect(Math.abs(lastPt.x - spFb.start.x), `F${floor} v=${variant} closed subpath #${i} return X`).toBeLessThanOrEqual(EPS);
          expect(Math.abs(lastPt.y - spFb.start.y), `F${floor} v=${variant} closed subpath #${i} return Y`).toBeLessThanOrEqual(EPS);
        }
      }
    }
    expect(checkedClosedSubpaths, 'must verify all 7 closed wall-cap subpaths across F1 v=1 & F2 v=1').toBeGreaterThanOrEqual(7);

    // 4. drawAqueductFloor strokeRect fallback: omitting strokeRect (both with & without rect) strokes
    // the exact grate frame rectangle (fx, fy, fw, fh) emitted by native strokeRect.
    const fullAq = createConfigurableCtx();
    const noStrokeRect = createConfigurableCtx(['strokeRect']);
    const noStrokeOrRect = createConfigurableCtx(['strokeRect', 'rect']);
    drawThemedFloorSurface(fullAq.ctx, FLOOR_THEMES[4], 2, 2, tileX, tileY, 48, 'none');
    drawThemedFloorSurface(noStrokeRect.ctx, FLOOR_THEMES[4], 2, 2, tileX, tileY, 48, 'none');
    drawThemedFloorSurface(noStrokeOrRect.ctx, FLOOR_THEMES[4], 2, 2, tileX, tileY, 48, 'none');

    expect(fullAq.strokeRects.length, '4F aqueduct room tile uses native strokeRect for grate frame').toBe(1);
    const frame = fullAq.strokeRects[0];
    expect(frame).toBeDefined();
    if (frame !== undefined) {
      expect(noStrokeRect.strokeRects.length).toBe(0);
      expect(
        noStrokeRect.rectPaths.some(
          (r) =>
            Math.abs(r.x - frame.x) <= EPS &&
            Math.abs(r.y - frame.y) <= EPS &&
            Math.abs(r.w - frame.w) <= EPS &&
            Math.abs(r.h - frame.h) <= EPS,
        ),
        'strokeRect-free aqueduct fallback uses traceRectPath(fx, fy, fw, fh) via ctx.rect',
      ).toBe(true);

      expect(noStrokeOrRect.strokeRects.length).toBe(0);
      expect(noStrokeOrRect.rectPaths.length).toBe(0);
      const matchingClosedQuad = noStrokeOrRect.subpaths.some((sp) => {
        if (sp.op !== 'stroke' || sp.points.length !== 4 || !sp.closedByClosePath) return false;
        const [p0, p1, p2, p3] = sp.points;
        if (!p0 || !p1 || !p2 || !p3) return false;
        return (
          Math.abs(p0.x - frame.x) <= EPS &&
          Math.abs(p0.y - frame.y) <= EPS &&
          Math.abs(p1.x - (frame.x + frame.w)) <= EPS &&
          Math.abs(p1.y - frame.y) <= EPS &&
          Math.abs(p2.x - (frame.x + frame.w)) <= EPS &&
          Math.abs(p2.y - (frame.y + frame.h)) <= EPS &&
          Math.abs(p3.x - frame.x) <= EPS &&
          Math.abs(p3.y - (frame.y + frame.h)) <= EPS
        );
      });
      expect(
        matchingClosedQuad,
        'strokeRect+rect-free aqueduct fallback strokes closed 4-corner polygon matching (fx, fy, fw, fh)',
      ).toBe(true);
    }
  });
});
