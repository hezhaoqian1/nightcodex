import { afterEach, describe, expect, it } from 'vitest';

import { VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES } from '../src/render/floorThemes';
import { PALETTE, hexToRgb } from '../src/render/palette';
import {
  STELE_MIST_FILAMENT_PIGMENT,
  STELE_MIST_RIBBON_PIGMENT,
  disposeTileCaches,
  drawDungeonViewport,
  drawSteleBrazierBeacon,
  drawSteleCloisterMistDriftOverlay,
  type DungeonRenderCell,
  type DungeonRenderView,
  type SteleBrazierRenderItem,
} from '../src/render/tiles';

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

type Matrix3x3 = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];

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
const MACHADO_MODES: readonly (readonly [string, Matrix3x3])[] = [
  ['Protanopia', MACHADO_PROTAN],
  ['Deuteranopia', MACHADO_DEUTAN],
  ['Tritanopia', MACHADO_TRITAN],
];

function channelToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function rgbLuminance(rgb: Rgb): number {
  return (
    0.2126 * channelToLinear(rgb.r) +
    0.7152 * channelToLinear(rgb.g) +
    0.0722 * channelToLinear(rgb.b)
  );
}

function cvdLuminance(rgb: Rgb, m: Matrix3x3): number {
  const lr = channelToLinear(rgb.r);
  const lg = channelToLinear(rgb.g);
  const lb = channelToLinear(rgb.b);
  const nr = Math.max(0, Math.min(1, m[0][0] * lr + m[0][1] * lg + m[0][2] * lb));
  const ng = Math.max(0, Math.min(1, m[1][0] * lr + m[1][1] * lg + m[1][2] * lb));
  const nb = Math.max(0, Math.min(1, m[2][0] * lr + m[2][1] * lg + m[2][2] * lb));
  return 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
}

function blendRgb(fg: Rgb, bg: Rgb, alpha: number): Rgb {
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  };
}

function contrastRatio(la: number, lb: number): number {
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function parseRgbaAlpha(color: string): number {
  const m = color.match(/rgba\([^,]+,[^,]+,[^,]+,\s*([0-9.]+)\)/);
  return m !== null && m[1] !== undefined ? Number(m[1]) : 0;
}

interface RecordedPaint {
  readonly order: number;
  readonly op: 'fill' | 'stroke';
  readonly style: string;
  readonly alpha: number;
  readonly vertexCount: number;
  readonly radius?: number;
  readonly centerX?: number;
  readonly centerY?: number;
}

interface RecordedGradient {
  readonly kind: 'radial';
  readonly x0: number;
  readonly y0: number;
  readonly r0: number;
  readonly stops: { readonly offset: number; readonly color: string }[];
}

function createAuditCtx() {
  const paints: RecordedPaint[] = [];
  const gradients: RecordedGradient[] = [];
  let order = 0;
  let fillStyle: unknown = '#000000';
  let strokeStyle: unknown = '#000000';
  let globalAlpha = 1;
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let globalCompositeOperation: GlobalCompositeOperation = 'source-over';
  let pendingVertices = 0;
  let pendingRadius: number | undefined;
  let pendingCx: number | undefined;
  let pendingCy: number | undefined;
  let sumX = 0;
  let sumY = 0;
  const stack: Array<{
    fillStyle: unknown;
    strokeStyle: unknown;
    globalAlpha: number;
    lineWidth: number;
    lineCap: CanvasLineCap;
    lineJoin: CanvasLineJoin;
    globalCompositeOperation: GlobalCompositeOperation;
  }> = [];

  const ctxObj: Record<string, unknown> = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = v;
    },
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      if (Number.isFinite(v) && v >= 0 && v <= 1) {
        globalAlpha = v;
      }
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = v;
    },
    get lineCap() {
      return lineCap;
    },
    set lineCap(v: CanvasLineCap) {
      lineCap = v;
    },
    get lineJoin() {
      return lineJoin;
    },
    set lineJoin(v: CanvasLineJoin) {
      lineJoin = v;
    },
    get globalCompositeOperation() {
      return globalCompositeOperation;
    },
    set globalCompositeOperation(v: GlobalCompositeOperation) {
      globalCompositeOperation = v;
    },
    save() {
      stack.push({
        fillStyle,
        strokeStyle,
        globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        globalCompositeOperation,
      });
    },
    restore() {
      const top = stack.pop();
      if (top !== undefined) {
        fillStyle = top.fillStyle;
        strokeStyle = top.strokeStyle;
        globalAlpha = top.globalAlpha;
        lineWidth = top.lineWidth;
        lineCap = top.lineCap;
        lineJoin = top.lineJoin;
        globalCompositeOperation = top.globalCompositeOperation;
      }
    },
    beginPath() {
      pendingVertices = 0;
      pendingRadius = undefined;
      pendingCx = undefined;
      pendingCy = undefined;
      sumX = 0;
      sumY = 0;
    },
    closePath() {},
    moveTo(x: number, y: number) {
      pendingVertices += 1;
      sumX += x;
      sumY += y;
    },
    lineTo(x: number, y: number) {
      pendingVertices += 1;
      sumX += x;
      sumY += y;
    },
    arc(x: number, y: number, r: number) {
      pendingRadius = r;
      pendingCx = x;
      pendingCy = y;
    },
    ellipse(x: number, y: number, rx: number) {
      pendingRadius = rx;
      pendingCx = x;
      pendingCy = y;
    },
    rect() {},
    clip() {},
    translate() {},
    scale() {},
    rotate() {},
    setLineDash() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    drawImage() {},
    createRadialGradient(x0: number, y0: number, r0: number) {
      const g: RecordedGradient = { kind: 'radial', x0, y0, r0, stops: [] };
      gradients.push(g);
      return {
        addColorStop(offset: number, color: string) {
          g.stops.push({ offset, color });
        },
      };
    },
    createLinearGradient() {
      return { addColorStop() {} };
    },
    fill() {
      const cx =
        pendingCx !== undefined
          ? pendingCx
          : pendingVertices > 0
            ? sumX / pendingVertices
            : undefined;
      const cy =
        pendingCy !== undefined
          ? pendingCy
          : pendingVertices > 0
            ? sumY / pendingVertices
            : undefined;
      paints.push({
        order: order++,
        op: 'fill',
        style: typeof fillStyle === 'string' ? fillStyle : 'gradient',
        alpha: globalAlpha,
        vertexCount: pendingVertices,
        ...(pendingRadius !== undefined ? { radius: pendingRadius } : {}),
        ...(cx !== undefined ? { centerX: cx } : {}),
        ...(cy !== undefined ? { centerY: cy } : {}),
      });
    },
    stroke() {
      paints.push({
        order: order++,
        op: 'stroke',
        style: typeof strokeStyle === 'string' ? strokeStyle : 'gradient',
        alpha: globalAlpha,
        vertexCount: pendingVertices,
        ...(pendingRadius !== undefined ? { radius: pendingRadius } : {}),
      });
    },
  };

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    paints,
    gradients,
    getSaveDepth: () => stack.length,
  };
}

function makeCell(
  x: number,
  y: number,
  opts: { walkable?: boolean; fog?: FogState; marker?: RoomMarker } = {},
): DungeonRenderCell {
  return {
    x,
    y,
    walkable: opts.walkable ?? true,
    fog: opts.fog ?? 'visible',
    marker: opts.marker ?? 'none',
    hasLantern: false,
  };
}

afterEach(() => {
  disposeTileCaches();
});

describe('[WORLD-AUD-16.1][P1] 2F mist Z-order, lit-brazier mist dispelling, and 3-layer WCAG/Machado co-budget', () => {
  it('1. renders 2F mist drift ribbons strictly BEFORE Pass 2b animated room seals and Pass 2c Stele Mist-Brazier beacons', () => {
    const p2 = FLOOR_THEMES[2].palette;
    const cells: DungeonRenderCell[] = [];
    for (let y = 0; y < 7; y += 1) {
      for (let x = 0; x < 9; x += 1) {
        const isWall = x === 0 || y === 0 || x === 8 || y === 6;
        cells.push(
          makeCell(x, y, {
            walkable: !isWall,
            fog: 'visible',
            marker: x === 5 && y === 3 ? 'exit' : 'none',
          }),
        );
      }
    }
    const view: DungeonRenderView = {
      floor: 2,
      width: 9,
      height: 7,
      playerX: 4,
      playerY: 3,
      cells,
      steleBraziers: [
        { x: 2, y: 3, state: 'unlit' },
        { x: 6, y: 3, state: 'lit', turnsRemaining: 5 },
      ],
    };

    const rec = createAuditCtx();
    drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 1.35, {
      skipPlayerToken: true,
    });
    expect(rec.getSaveDepth()).toBe(0);

    // Mist drift ribbons: 8-vertex tapered polygon fills in STELE_MIST_RIBBON_PIGMENT with restrained alpha (< 0.12)
    const mistRibbonOps = rec.paints.filter(
      (p) => p.op === 'fill' && p.style === STELE_MIST_RIBBON_PIGMENT && p.vertexCount === 8,
    );
    // Mist core filaments: 5-vertex polyline strokes in STELE_MIST_FILAMENT_PIGMENT
    const mistFilamentOps = rec.paints.filter(
      (p) => p.op === 'stroke' && p.style === STELE_MIST_FILAMENT_PIGMENT && p.vertexCount === 5,
    );
    expect(mistRibbonOps.length).toBeGreaterThanOrEqual(2);
    expect(mistFilamentOps.length).toBeGreaterThanOrEqual(2);

    const lastMistOrder = Math.max(
      ...mistRibbonOps.map((o) => o.order),
      ...mistFilamentOps.map((o) => o.order),
    );

    // Pass 2c Stele Mist-Brazier beacons: lit flame core (lanternCoreBright diamond) & unlit frost-jade hearth crystal (4-vertex accentBright diamond fill)
    const brazierOps = rec.paints.filter(
      (p) =>
        (p.op === 'fill' && p.style === p2.lanternCoreBright && p.vertexCount === 4) ||
        (p.op === 'fill' && p.style === p2.accentBright && p.vertexCount === 4),
    );
    expect(brazierOps.length).toBeGreaterThanOrEqual(2);
    const firstBrazierOrder = Math.min(...brazierOps.map((o) => o.order));

    // Pass 2b animated exit floor seal (ringAccent = PALETTE.amberBright) draws strictly AFTER 2F mist and BEFORE braziers
    const exitSealOps = rec.paints.filter(
      (p) =>
        p.order > lastMistOrder &&
        p.order < firstBrazierOrder &&
        p.op === 'stroke' &&
        p.style === PALETTE.amberBright,
    );

    expect(
      lastMistOrder,
      `2F mist drift (last order=${lastMistOrder}) MUST draw strictly BEFORE Stele Mist-Brazier beacons (first order=${firstBrazierOrder})`,
    ).toBeLessThan(firstBrazierOrder);
    expect(
      exitSealOps.length,
      'Pass 2b animated exit floor seal must render strictly AFTER 2F floor-hugging mist drift and BEFORE braziers',
    ).toBeGreaterThan(0);
  });

  it('2. skips active lit Stele Mist-Braziers (turnsRemaining > 0 or omitted) as cold mist emitters across all 4 tiers, while expired lit (turnsRemaining <= 0), unlit, and spent still emit', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;
    const tileSize = 48;

    // Single tile (5, 5): qualifies as landmark ('sanctuary'), player tile, AND sparse lattice anchor ((5+10)%5===0)!
    const singleCell: readonly DungeonRenderCell[] = [
      makeCell(5, 5, { walkable: true, fog: 'visible', marker: 'sanctuary' }),
    ];

    // 2a. Active lit brazier (turnsRemaining: 5 or undefined) dispels cold mist at (5,5) across all 4 emitter loops
    for (const litItem of [
      { x: 5, y: 5, state: 'lit', turnsRemaining: 5 },
      { x: 5, y: 5, state: 'lit' },
    ] as readonly SteleBrazierRenderItem[]) {
      const rec = createAuditCtx();
      drawSteleCloisterMistDriftOverlay(
        rec.ctx,
        singleCell,
        0,
        0,
        tileSize,
        theme2,
        1.2,
        5,
        5,
        800,
        600,
        [litItem],
      );
      expect(rec.getSaveDepth()).toBe(0);
      const mistFills = rec.paints.filter((p) => p.op === 'fill' && p.style === STELE_MIST_RIBBON_PIGMENT);
      expect(
        mistFills,
        `Active lit brazier (${JSON.stringify(litItem)}) must dispel cold mist at its tile`,
      ).toHaveLength(0);
    }

    // 2b. Isolated Loop-1 verification on non-landmark, non-sparse tile (4,1) ((4 + 2*1) % 5 = 1 !== 0):
    //     expired 'lit' (turnsRemaining <= 0, 0.5, -1, NaN, Infinity), 'unlit', and 'spent' emit via Loop 1 alone,
    //     while a duplicate-tile [unlit, lit] conflict is still dispelled by the active lit entry.
    const isolatedCell: readonly DungeonRenderCell[] = [
      makeCell(4, 1, { walkable: true, fog: 'visible', marker: 'none' }),
    ];
    for (const coldItem of [
      { x: 4, y: 1, state: 'lit', turnsRemaining: 0 },
      { x: 4, y: 1, state: 'lit', turnsRemaining: 0.5 },
      { x: 4, y: 1, state: 'lit', turnsRemaining: -1 },
      { x: 4, y: 1, state: 'lit', turnsRemaining: Number.NaN },
      { x: 4, y: 1, state: 'lit', turnsRemaining: Number.POSITIVE_INFINITY },
      { x: 4, y: 1, state: 'unlit' },
      { x: 4, y: 1, state: 'spent' },
    ] as readonly SteleBrazierRenderItem[]) {
      const rec = createAuditCtx();
      drawSteleCloisterMistDriftOverlay(
        rec.ctx,
        isolatedCell,
        0,
        0,
        tileSize,
        theme2,
        1.2,
        undefined,
        undefined,
        800,
        600,
        [coldItem],
      );
      expect(rec.getSaveDepth()).toBe(0);
      const mistFills = rec.paints.filter((p) => p.op === 'fill' && p.style === STELE_MIST_RIBBON_PIGMENT);
      expect(
        mistFills.length,
        `Non-burning brazier (${JSON.stringify(coldItem)}) must emit cold mist via Loop 1 alone`,
      ).toBeGreaterThanOrEqual(1);
    }

    const conflictRec = createAuditCtx();
    drawSteleCloisterMistDriftOverlay(
      conflictRec.ctx,
      isolatedCell,
      0,
      0,
      tileSize,
      theme2,
      1.2,
      undefined,
      undefined,
      800,
      600,
      [
        { x: 4, y: 1, state: 'unlit' },
        { x: 4, y: 1, state: 'lit', turnsRemaining: 3 },
      ],
    );
    expect(conflictRec.paints.filter((p) => p.op === 'fill' && p.style === STELE_MIST_RIBBON_PIGMENT)).toHaveLength(0);
  });

  it('3. guarantees worst-case 3-layer 2F stack (mist ribbon + filament + unlit brazier halo + 2F vignette stops) preserves L <= 0.024, wall/floor hierarchy, and Normal + Machado P/D/T CR >= 4.5:1', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;
    const tileSize = 48;

    // 3a. Measure actual peak mist ribbon & filament alphas from drawSteleCloisterMistDriftOverlay across full 5.4s cycle
    const mistCell: readonly DungeonRenderCell[] = [
      makeCell(3, 3, { walkable: true, fog: 'visible', marker: 'sanctuary' }),
    ];
    let peakMistMidAlpha = 0;
    let peakMistFilAlpha = 0;
    for (let s = 0; s < 54; s += 1) {
      const rec = createAuditCtx();
      drawSteleCloisterMistDriftOverlay(rec.ctx, mistCell, 0, 0, tileSize, theme2, s * 0.1, undefined, undefined, 640, 480);
      for (const p of rec.paints) {
        if (p.op === 'fill' && p.style === STELE_MIST_RIBBON_PIGMENT && p.alpha > peakMistMidAlpha) {
          peakMistMidAlpha = p.alpha;
        }
        if (p.op === 'stroke' && p.style === STELE_MIST_FILAMENT_PIGMENT && p.alpha > peakMistFilAlpha) {
          peakMistFilAlpha = p.alpha;
        }
      }
    }
    expect(peakMistMidAlpha).toBeGreaterThan(0.02);
    expect(peakMistFilAlpha).toBeGreaterThan(0.008);

    // 3b. Measure actual peak unlit brazier outer halo alpha across full breath cycle
    const r = tileSize * 0.25;
    let peakUnlitHaloAlpha = 0;
    for (let s = 0; s < 32; s += 1) {
      const rec = createAuditCtx();
      drawSteleBrazierBeacon(rec.ctx, 120, 120, tileSize, theme2, 'unlit', s * 0.1, 0, 'visible');
      for (const p of rec.paints) {
        if (p.op === 'fill' && p.style === p2.accentMid && (p.radius ?? 0) > r * 1.05 && p.alpha > peakUnlitHaloAlpha) {
          peakUnlitHaloAlpha = p.alpha;
        }
      }
    }
    expect(peakUnlitHaloAlpha).toBeGreaterThan(0.02);

    // 3c. Measure actual 2F vignette mid/dark stop alphas from drawDungeonViewport
    const vpRec = createAuditCtx();
    drawDungeonViewport(
      vpRec.ctx,
      {
        floor: 2,
        width: 5,
        height: 5,
        playerX: 2,
        playerY: 2,
        cells: [makeCell(2, 2)],
      },
      VIEWPORT.width,
      VIEWPORT.height,
      0,
      { skipPlayerToken: true },
    );
    const vig = vpRec.gradients.find((g) => g.kind === 'radial' && g.r0 > 0);
    expect(vig).toBeDefined();
    const stopMid = vig?.stops.find((s) => Math.abs(s.offset - 0.46) < 0.02);
    const stopDark = vig?.stops.find((s) => Math.abs(s.offset - 0.66) < 0.02);
    expect(stopMid).toBeDefined();
    expect(stopDark).toBeDefined();
    const vigMidAlpha = stopMid !== undefined ? parseRgbaAlpha(stopMid.color) : 0;
    const vigDarkAlpha = stopDark !== undefined ? parseRgbaAlpha(stopDark.color) : 0;
    expect(vigMidAlpha).toBeGreaterThan(0.01);
    expect(vigDarkAlpha).toBeGreaterThan(0.05);

    // 3d. Composite ALL 4 worst-case stacks over 2F floorWash (#1B1D20)
    const floorWashRgb = hexToRgb(p2.floorWash);
    const wallCapLum = rgbLuminance(hexToRgb(p2.wallCap));
    const accentMidRgb = hexToRgb(p2.accentMid);
    const accentDarkRgb = hexToRgb(p2.accentDark);
    const mistRibbonRgb = hexToRgb(STELE_MIST_RIBBON_PIGMENT);
    const mistFilamentRgb = hexToRgb(STELE_MIST_FILAMENT_PIGMENT);

    const mistOnly = blendRgb(
      mistFilamentRgb,
      blendRgb(mistRibbonRgb, floorWashRgb, peakMistMidAlpha),
      peakMistFilAlpha,
    );
    const mistPlusUnlit = blendRgb(accentMidRgb, mistOnly, peakUnlitHaloAlpha);

    const worstStacks: readonly (readonly [string, Rgb])[] = [
      ['center(mist+unlit)', mistPlusUnlit],
      ['stop0.46(mist+unlit+vigMid)', blendRgb(accentMidRgb, mistPlusUnlit, vigMidAlpha)],
      ['stop0.66(mist+unlit+vigDark)', blendRgb(accentDarkRgb, mistPlusUnlit, vigDarkAlpha)],
      ['landmark(mist+vigMid)', blendRgb(accentMidRgb, mistOnly, vigMidAlpha)],
    ];

    const fgTokens: readonly (readonly [string, Rgb])[] = [
      ['textPrimary', hexToRgb(PALETTE.textPrimary)],
      ['textMuted', hexToRgb(PALETTE.textMuted)],
      ['foeOchre', hexToRgb(PALETTE.foeOchre)],
      ['allyTeal', hexToRgb(PALETTE.allyTeal)],
      ['amberPrimary', hexToRgb(PALETTE.amberPrimary)],
      ['dangerCoral', hexToRgb(PALETTE.dangerCoral)],
      ['jadeBright', hexToRgb(PALETTE.jadeBright)],
      ['textSecondary', hexToRgb(PALETTE.textSecondary)],
      ['amberBright', hexToRgb(PALETTE.amberBright)],
      ['weaknessViolet', hexToRgb(PALETTE.weaknessViolet)],
      ['clanCorrode', hexToRgb(PALETTE.clanCorrode)],
      ['clanEcho', hexToRgb(PALETTE.clanEcho)],
      ['clanEmber', hexToRgb(PALETTE.clanEmber)],
      ['wallRimColor', hexToRgb(p2.wallRimColor)],
      ['elMetal', hexToRgb(PALETTE.elMetal)],
      ['elWood', hexToRgb(PALETTE.elWood)],
      ['elWater', hexToRgb(PALETTE.elWater)],
      ['elFire', hexToRgb(PALETTE.elFire)],
      ['elEarth', hexToRgb(PALETTE.elEarth)],
    ];

    for (const [stackLabel, bgRgb] of worstStacks) {
      const bgLum = rgbLuminance(bgRgb);
      expect(bgLum, `${stackLabel} L=${bgLum.toFixed(5)} must stay <= 0.024`).toBeLessThanOrEqual(0.024);
      // Preserve clean wall-cap > stacked-floor hierarchy
      expect(bgLum, `${stackLabel} must stay well below 2F wallCap L=${wallCapLum.toFixed(5)}`).toBeLessThan(
        wallCapLum * 0.65,
      );
      for (const [fgName, fgRgb] of fgTokens) {
        const crNormal = contrastRatio(rgbLuminance(fgRgb), bgLum);
        expect(crNormal, `${stackLabel} vs ${fgName} [Normal] >= 4.5 (got ${crNormal.toFixed(3)})`).toBeGreaterThanOrEqual(4.5);
        for (const [mode, mat] of MACHADO_MODES) {
          const crCvd = contrastRatio(cvdLuminance(fgRgb, mat), cvdLuminance(bgRgb, mat));
          expect(crCvd, `${stackLabel} vs ${fgName} [${mode}] >= 4.5 (got ${crCvd.toFixed(3)})`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });
});
