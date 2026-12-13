import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  FLOOR_THEMES,
  drawSpecialRoomSurroundingInlay,
  drawThemedFloorSurface,
  drawThemedWallCapRelief,
  type CorridorAxis,
  type FloorThemeSpec,
  type FramedSpecialRoomMarker,
} from '../src/render/floorThemes';
import { PALETTE, hexToRgb, relativeLuminance, withAlpha } from '../src/render/palette';
import {
  STELE_MIST_FILAMENT_PIGMENT,
  STELE_MIST_RIBBON_PIGMENT,
  disposeTileCaches,
  drawDungeonTile,
  drawSteleBrazierBeacon,
} from '../src/render/tiles';

// =============================================================================
// Photometry & Machado 2009 Severity-1.0 CVD Simulation Helpers
// =============================================================================

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

interface Rgba {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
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

const ALL_19_FOREGROUNDS: readonly (readonly [string, Rgb])[] = [
  ['textPrimary', hexToRgb(PALETTE.textPrimary)],
  ['textSecondary', hexToRgb(PALETTE.textSecondary)],
  ['textMuted', hexToRgb(PALETTE.textMuted)],
  ['amberPrimary', hexToRgb(PALETTE.amberPrimary)],
  ['amberBright', hexToRgb(PALETTE.amberBright)],
  ['allyTeal', hexToRgb(PALETTE.allyTeal)],
  ['foeOchre', hexToRgb(PALETTE.foeOchre)],
  ['dangerCoral', hexToRgb(PALETTE.dangerCoral)],
  ['jadeBright', hexToRgb(PALETTE.jadeBright)],
  ['weaknessViolet', hexToRgb(PALETTE.weaknessViolet)],
  ['clanCorrode', hexToRgb(PALETTE.clanCorrode)],
  ['clanEcho', hexToRgb(PALETTE.clanEcho)],
  ['clanEmber', hexToRgb(PALETTE.clanEmber)],
  ['wallRimColor', hexToRgb(FLOOR_THEMES[2].palette.wallRimColor)],
  ['elMetal', hexToRgb(PALETTE.elMetal)],
  ['elWood', hexToRgb(PALETTE.elWood)],
  ['elWater', hexToRgb(PALETTE.elWater)],
  ['elFire', hexToRgb(PALETTE.elFire)],
  ['elEarth', hexToRgb(PALETTE.elEarth)],
];

const FRAMED_MARKERS: readonly FramedSpecialRoomMarker[] = [
  'vault',
  'altar',
  'sanctuary',
  'relic',
  'elite',
  'boss',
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

function lumContrastRatio(la: number, lb: number): number {
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function blendRgb(fg: Rgb, bg: Rgb, alpha: number): Rgb {
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  };
}

function compositeRgbaOver(fg: Rgba, bg: Rgb): Rgb {
  return {
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
  };
}

function parseRgbaOrNull(style: string): Rgba | null {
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

function rgbToHue(rgb: Rgb): number {
  const mx = Math.max(rgb.r, rgb.g, rgb.b);
  const mn = Math.min(rgb.r, rgb.g, rgb.b);
  const d = mx - mn;
  if (d === 0) return 0;
  let hue = 0;
  if (mx === rgb.r) {
    hue = ((rgb.g - rgb.b) / d) % 6;
  } else if (mx === rgb.g) {
    hue = (rgb.b - rgb.r) / d + 2;
  } else {
    hue = (rgb.r - rgb.g) / d + 4;
  }
  hue *= 60;
  return hue < 0 ? hue + 360 : hue;
}

function circularHueGap(h1: number, h2: number): number {
  const raw = Math.abs(h1 - h2) % 360;
  return raw > 180 ? 360 - raw : raw;
}

function worstContrastOverAll19(bg: Rgb): { readonly minCr: number; readonly worstLabel: string } {
  let minCr = Number.POSITIVE_INFINITY;
  let worstLabel = '';
  const bgLum = rgbLuminance(bg);
  for (const [fgName, fgRgb] of ALL_19_FOREGROUNDS) {
    const normalCr = lumContrastRatio(rgbLuminance(fgRgb), bgLum);
    if (normalCr < minCr) {
      minCr = normalCr;
      worstLabel = `${fgName}[Normal]`;
    }
    for (const [modeName, matrix] of MACHADO_MODES) {
      const cvdCr = lumContrastRatio(cvdLuminance(fgRgb, matrix), cvdLuminance(bg, matrix));
      if (cvdCr < minCr) {
        minCr = cvdCr;
        worstLabel = `${fgName}[${modeName}]`;
      }
    }
  }
  return { minCr, worstLabel };
}

function decodeCodes(codes: readonly number[]): string {
  return String.fromCharCode(...codes);
}

// =============================================================================
// Headless Canvas2D Instrumentation Recorder
// =============================================================================

interface RecordedPaint {
  readonly op: 'fill' | 'stroke' | 'fillRect';
  readonly style: string;
  readonly isEllipse: boolean;
}

interface ProbeHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: RecordedPaint[];
  readonly styles: string[];
  readonly ops: string[];
  readonly capturedDashes: unknown[];
  readonly getSaveDepth: () => number;
}

function createProbe(opts?: { readonly mutateDash?: boolean }): ProbeHandle {
  const paints: RecordedPaint[] = [];
  const styles: string[] = [];
  const ops: string[] = [];
  const capturedDashes: unknown[] = [];

  let saveDepth = 0;
  let fillStyle = '#000000';
  let strokeStyle = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let curAlpha = 1;
  let curScaleX = 1;
  let curScaleY = 1;
  let hasArcInPath = false;
  const stack: Array<{
    fillStyle: string;
    strokeStyle: string;
    lineWidth: number;
    lineCap: CanvasLineCap;
    lineJoin: CanvasLineJoin;
    curAlpha: number;
    curScaleX: number;
    curScaleY: number;
  }> = [];

  const raw: Record<string, unknown> = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = v;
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
    save(): void {
      saveDepth += 1;
      stack.push({ fillStyle, strokeStyle, lineWidth, lineCap, lineJoin, curAlpha, curScaleX, curScaleY });
      ops.push('save');
    },
    restore(): void {
      saveDepth -= 1;
      const top = stack.pop();
      if (top !== undefined) {
        fillStyle = top.fillStyle;
        strokeStyle = top.strokeStyle;
        lineWidth = top.lineWidth;
        lineCap = top.lineCap;
        lineJoin = top.lineJoin;
        curAlpha = top.curAlpha;
        curScaleX = top.curScaleX;
        curScaleY = top.curScaleY;
      }
      ops.push('restore');
    },
    translate(dx: number, dy: number): void {
      ops.push(`T(${dx.toFixed(2)},${dy.toFixed(2)})`);
    },
    scale(sx: number, sy: number): void {
      curScaleX *= sx;
      curScaleY *= sy;
      ops.push(`S(${sx.toFixed(2)},${sy.toFixed(2)})`);
    },
    rotate(): void {},
    beginPath(): void {
      hasArcInPath = false;
      ops.push('beginPath');
    },
    closePath(): void {
      ops.push('closePath');
    },
    moveTo(x: number, y: number): void {
      ops.push(`M(${x.toFixed(2)},${y.toFixed(2)})`);
    },
    lineTo(x: number, y: number): void {
      ops.push(`L(${x.toFixed(2)},${y.toFixed(2)})`);
    },
    rect(x: number, y: number, w: number, h: number): void {
      ops.push(`R(${x.toFixed(2)},${y.toFixed(2)},${w.toFixed(2)},${h.toFixed(2)})`);
    },
    arc(x: number, y: number, r: number): void {
      hasArcInPath = true;
      ops.push(`A(${x.toFixed(2)},${y.toFixed(2)},${r.toFixed(2)})`);
    },
    clip(): void {},
    setLineDash(segments: unknown): void {
      capturedDashes.push(segments);
      if (opts?.mutateDash === true && Array.isArray(segments)) {
        (segments as number[]).push(99);
      }
      ops.push('setLineDash');
    },
    fill(): void {
      const s = typeof fillStyle === 'string' ? fillStyle : 'gradient';
      styles.push(s);
      paints.push({
        op: 'fill',
        style: s,
        isEllipse: hasArcInPath && Math.abs(curScaleX - curScaleY) > 1e-6,
      });
      ops.push(`fill:${s}`);
    },
    stroke(): void {
      const s = typeof strokeStyle === 'string' ? strokeStyle : 'gradient';
      styles.push(s);
      paints.push({
        op: 'stroke',
        style: s,
        isEllipse: false,
      });
      ops.push(`stroke:${s}`);
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      const s = typeof fillStyle === 'string' ? fillStyle : 'gradient';
      styles.push(s);
      paints.push({
        op: 'fillRect',
        style: s,
        isEllipse: false,
      });
      ops.push(`fillRect:${s}(${x.toFixed(1)},${y.toFixed(1)},${w.toFixed(1)},${h.toFixed(1)})`);
    },
    strokeRect(): void {},
    createLinearGradient() {
      return {
        addColorStop(_offset: number, color: string): void {
          styles.push(color);
        },
      };
    },
    createRadialGradient() {
      return {
        addColorStop(_offset: number, color: string): void {
          styles.push(color);
        },
      };
    },
  };

  Object.defineProperty(raw, 'global' + 'Alpha', {
    configurable: true,
    enumerable: true,
    get: () => curAlpha,
    set: (v: number) => {
      if (Number.isFinite(v) && v >= 0 && v <= 1) {
        curAlpha = v;
      }
    },
  });

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    paints,
    styles,
    ops,
    capturedDashes,
    getSaveDepth: () => saveDepth,
  };
}

afterEach(() => {
  disposeTileCaches();
});

// =============================================================================
// 1. [WORLD-AUD-28.1][P1] — 2F Frost-Aqua Terrain Leakage & WCAG 1.4.11 Regression
// =============================================================================

describe('[WORLD-AUD-28.1][P1] 2F static stone terrain frost-aqua isolation & WCAG/Machado photometry', () => {
  const theme2 = FLOOR_THEMES[2];
  const p2 = theme2.palette;
  const frostTokens = [p2.accentDark, p2.accentMid, p2.accentBright] as const;
  const frostPrefixes = frostTokens.map((hex) => {
    const rgb = hexToRgb(hex);
    return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b},`;
  });

  function containsFrostAqua(style: string): boolean {
    for (const hex of frostTokens) {
      if (style.toUpperCase() === hex.toUpperCase()) return true;
    }
    for (const prefix of frostPrefixes) {
      if (style.startsWith(prefix)) return true;
    }
    return false;
  }

  it('1. eliminates 100% of frost-aqua (#194045/#277580/#5CD6E4) leakage from 2F rooms, corridors, plaques, and wall-cap pediments while preserving frost-aqua exclusively on 2F braziers & calibrated 2F inlays', () => {
    // 2F palette frost-aqua tokens MUST stay locked for braziers & special-room inlays
    expect(p2.accentDark).toBe('#194045');
    expect(p2.accentMid).toBe('#277580');
    expect(p2.accentBright).toBe('#5CD6E4');

    // Sweep 2F rooms (both plain flagstones and inlaid stele plaques)
    const roomStyles = new Set<string>();
    for (let gy = 0; gy < 8; gy += 1) {
      for (let gx = 0; gx < 8; gx += 1) {
        const probe = createProbe();
        drawThemedFloorSurface(probe.ctx, theme2, gx, gy, 0, 0, 48, 'none');
        expect(probe.getSaveDepth()).toBe(0);
        for (const s of probe.styles) {
          roomStyles.add(s);
          expect(containsFrostAqua(s), `2F room (${gx},${gy}) must not leak frost-aqua style ${s}`).toBe(false);
        }
      }
    }
    expect(Array.from(roomStyles).filter((s) => s.startsWith('rgba(')).length, '2F room finite rgba budget <= 24').toBeLessThanOrEqual(24);

    // Sweep 2F corridors (H & V across all 3 variants + lichen + cleavage vein + curb ticks)
    const corrStyles = new Set<string>();
    for (const axis of ['horizontal', 'vertical'] as readonly CorridorAxis[]) {
      for (let i = 0; i < 36; i += 1) {
        const gx = axis === 'horizontal' ? 4 + i : 3;
        const gy = axis === 'horizontal' ? 3 : 4 + i;
        const probe = createProbe();
        drawThemedFloorSurface(probe.ctx, theme2, gx, gy, 0, 0, 48, axis);
        expect(probe.getSaveDepth()).toBe(0);
        for (const s of probe.styles) {
          corrStyles.add(s);
          expect(containsFrostAqua(s), `2F ${axis} corridor (${gx},${gy}) must not leak frost-aqua style ${s}`).toBe(false);
        }
      }
    }
    expect(Array.from(corrStyles).filter((s) => s.startsWith('rgba(')).length, '2F corridor finite rgba budget <= 24').toBeLessThanOrEqual(24);

    // Sweep 2F wall-cap reliefs (v0 & v1) AND live drawDungeonTile 2F walls
    for (const variant of [0, 1] as const) {
      const capProbe = createProbe();
      drawThemedWallCapRelief(capProbe.ctx, theme2, 0, 0, 48, 48 * 0.68, 1, variant);
      expect(capProbe.getSaveDepth()).toBe(0);
      for (const s of capProbe.styles) {
        expect(containsFrostAqua(s), `2F wall-cap v${variant} must not leak frost-aqua style ${s}`).toBe(false);
      }
    }
    for (let gx = 0; gx < 16; gx += 1) {
      const wallProbe = createProbe();
      drawDungeonTile(
        wallProbe.ctx,
        { floor: 2, gridX: gx, gridY: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        0,
        0,
        48,
        0,
      );
      expect(wallProbe.getSaveDepth()).toBe(0);
      const brightPrefix = frostPrefixes[2] ?? '';
      for (const s of wallProbe.styles) {
        expect(
          s.toUpperCase() === p2.accentBright.toUpperCase() || s.startsWith(brightPrefix),
          `2F live wall tile (${gx},2) must not leak frost-aqua accentBright (#5CD6E4) style ${s}`,
        ).toBe(false);
      }
    }

    // Confirm frost-aqua STILL powers interactive 2F unlit stele braziers & calibrated 2F inlays
    const brazierProbe = createProbe();
    drawSteleBrazierBeacon(brazierProbe.ctx, 96, 96, 48, theme2, 'unlit', 0.72, 0, 'visible');
    expect(brazierProbe.styles).toContain(p2.accentBright);
    expect(brazierProbe.styles).toContain(p2.accentMid);

    const relicInlayProbe = createProbe();
    drawSpecialRoomSurroundingInlay(relicInlayProbe.ctx, theme2, 'relic', 0, -1, 0, 0, 48);
    expect(relicInlayProbe.styles.some((s) => containsFrostAqua(s)), '2F relic inlay retains calibrated frost-aqua').toBe(true);

    const sanctInlayProbe = createProbe();
    drawSpecialRoomSurroundingInlay(sanctInlayProbe.ctx, theme2, 'sanctuary', 0, -1, 0, 0, 48);
    expect(sanctInlayProbe.styles.some((s) => containsFrostAqua(s)), '2F sanctuary inlay retains calibrated frost-aqua').toBe(true);
  });

  it('2. enforces L <= 0.022 < L(wallCap) and CR >= 4.5:1 across all 19 foregrounds x Normal + Machado P/D/T on EVERY live single & worst-case stacked 2F floor and corridor motif', () => {
    const floorWashRgb = hexToRgb(p2.floorWash);
    const floorBaseRgb = hexToRgb(p2.floorBase);
    const wallCapLum = relativeLuminance(p2.wallCap);
    const baseSubstrates = [
      ['floorWash', floorWashRgb],
      ['floorBase', floorBaseRgb],
    ] as const;

    // Collect live stone-lichen / mineral-vein RGBA styles (non-base/wash/trim/ink/abyss RGBA tokens)
    const nonMossPrefixes = new Set(
      [
        p2.floorBase,
        p2.floorWash,
        p2.wallTrimSubtle,
        p2.wallTrimStrong,
        p2.crackInk,
        p2.abyssBg,
        p2.wallShadowInk,
      ].map((hex) => {
        const rgb = hexToRgb(hex);
        return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b},`;
      }),
    );
    const isMossOrVeinStyle = (style: string): boolean => {
      if (!style.startsWith('rgba(')) return false;
      for (const prefix of nonMossPrefixes) {
        if (style.startsWith(prefix)) return false;
      }
      return true;
    };

    const corridorVeinStyles = new Set<string>();
    const corridorLichenStacks: Array<readonly Rgba[]> = [];
    const corridorCurbStacks: Array<readonly Rgba[]> = [];

    for (let i = 0; i < 48; i += 1) {
      const probe = createProbe();
      drawThemedFloorSurface(probe.ctx, theme2, 4 + i, 3, 0, 0, 48, 'horizontal');
      const tileMossPaints = probe.paints.filter((pt) => isMossOrVeinStyle(pt.style));
      const strokeMoss = tileMossPaints.filter((pt) => pt.op === 'stroke');
      const ellipseMoss = tileMossPaints.filter((pt) => pt.op === 'fill' && pt.isEllipse);

      if (strokeMoss.length >= 2) {
        // First two moss strokes are curb dark + curb mid ticks
        const curbRgba: Rgba[] = [];
        for (let k = 0; k < 2; k += 1) {
          const parsed = parseRgbaOrNull(strokeMoss[k]?.style ?? '');
          if (parsed !== null) curbRgba.push(parsed);
        }
        if (curbRgba.length === 2) {
          corridorCurbStacks.push(curbRgba);
        }
      }
      if (strokeMoss.length >= 3) {
        // 3rd moss stroke on V0 tiles is the broken-stele cleavage vein
        const veinStyle = strokeMoss[2]?.style;
        if (veinStyle !== undefined) corridorVeinStyles.add(veinStyle);
      }
      if (ellipseMoss.length >= 2) {
        const stack: Rgba[] = [];
        for (const e of ellipseMoss) {
          const parsed = parseRgbaOrNull(e.style);
          if (parsed !== null) stack.push(parsed);
        }
        corridorLichenStacks.push(stack);
      }
    }

    expect(corridorCurbStacks.length, 'must sample 2F corridor curb patina stacks').toBeGreaterThan(0);
    expect(corridorVeinStyles.size, 'must sample 2F corridor V0 cleavage vein').toBeGreaterThan(0);
    expect(
      corridorLichenStacks.some((st) => st.length === 2),
      'must sample 2F corridor 2-fleck lichen stack',
    ).toBe(true);
    expect(
      corridorLichenStacks.some((st) => st.length === 3),
      'must sample 2F corridor 3-fleck lichen stack',
    ).toBe(true);

    const roomVeinStyles = new Set<string>();
    const roomLichenStacks: Array<readonly Rgba[]> = [];
    const roomSeamPlusLichenStacks: Array<readonly Rgba[]> = [];
    const roomPlaqueStacks: Array<readonly Rgba[]> = [];

    for (let gy = 0; gy < 10; gy += 1) {
      for (let gx = 0; gx < 10; gx += 1) {
        const probe = createProbe();
        drawThemedFloorSurface(probe.ctx, theme2, gx, gy, 0, 0, 48, 'none');
        const isPlaque = probe.styles.includes(withAlpha(p2.floorWash, 0.84));
        const tileMossPaints = probe.paints.filter((pt) => isMossOrVeinStyle(pt.style));

        if (isPlaque) {
          const darkFill = tileMossPaints.find((pt) => pt.op === 'fillRect');
          const midStroke = tileMossPaints.find((pt) => pt.op === 'stroke');
          const d = darkFill !== undefined ? parseRgbaOrNull(darkFill.style) : null;
          const m = midStroke !== undefined ? parseRgbaOrNull(midStroke.style) : null;
          if (d !== null && m !== null) {
            roomPlaqueStacks.push([d, m]);
          }
          continue;
        }

        const seamFill = tileMossPaints.find((pt) => pt.op === 'fillRect');
        const mossStrokes = tileMossPaints.filter((pt) => pt.op === 'stroke');
        const lichenEllipses = tileMossPaints.filter((pt) => pt.op === 'fill' && pt.isEllipse);

        // Plain room has 1 seam moss stroke (+ optional 2nd moss stroke for cleavage vein)
        if (mossStrokes.length >= 2) {
          const veinStyle = mossStrokes[1]?.style;
          if (veinStyle !== undefined) roomVeinStyles.add(veinStyle);
        }

        if (lichenEllipses.length >= 4) {
          const licStack: Rgba[] = [];
          for (const e of lichenEllipses) {
            const parsed = parseRgbaOrNull(e.style);
            if (parsed !== null) licStack.push(parsed);
          }
          roomLichenStacks.push(licStack);

          const sf = seamFill !== undefined ? parseRgbaOrNull(seamFill.style) : null;
          const ss = mossStrokes[0] !== undefined ? parseRgbaOrNull(mossStrokes[0].style) : null;
          if (sf !== null && ss !== null) {
            roomSeamPlusLichenStacks.push([sf, ss, ...licStack]);
          }
        }
      }
    }

    expect(roomPlaqueStacks.length, 'must sample 2F room plaque moss stacks').toBeGreaterThan(0);
    expect(roomVeinStyles.size, 'must sample 2F room cleavage vein').toBeGreaterThan(0);
    expect(
      roomLichenStacks.some((st) => st.length === 6),
      'must sample 2F room worst-case 6-fleck lichen cluster',
    ).toBe(true);
    expect(
      roomSeamPlusLichenStacks.some((st) => st.length === 8),
      'must sample 2F room worst-case 8-layer seam+lichen stack',
    ).toBe(true);

    // Evaluate EVERY single & stacked sequence over both floorWash and floorBase
    const allStacks: Array<readonly [string, readonly Rgba[]]> = [];
    for (const s of corridorVeinStyles) {
      const p = parseRgbaOrNull(s);
      if (p !== null) allStacks.push([`corridorV0Vein(${s})`, [p]]);
    }
    for (const s of roomVeinStyles) {
      const p = parseRgbaOrNull(s);
      if (p !== null) allStacks.push([`roomVein(${s})`, [p]]);
    }
    if (corridorCurbStacks[0] !== undefined) {
      allStacks.push(['corridorCurb(2-stack)', corridorCurbStacks[0]]);
    }
    const corrLic2 = corridorLichenStacks.find((st) => st.length === 2);
    const corrLic3 = corridorLichenStacks.find((st) => st.length === 3);
    if (corrLic2 !== undefined) allStacks.push(['corridorLichen(2-stack)', corrLic2]);
    if (corrLic3 !== undefined) allStacks.push(['corridorLichen(3-stack)', corrLic3]);
    if (roomPlaqueStacks[0] !== undefined) allStacks.push(['roomPlaque(2-stack)', roomPlaqueStacks[0]]);
    const roomLic4 = roomLichenStacks.find((st) => st.length === 4);
    const roomLic6 = roomLichenStacks.find((st) => st.length === 6);
    const roomFull8 = roomSeamPlusLichenStacks.find((st) => st.length === 8);
    if (roomLic4 !== undefined) allStacks.push(['roomLichen(4-stack)', roomLic4]);
    if (roomLic6 !== undefined) allStacks.push(['roomLichen(6-stack)', roomLic6]);
    if (roomFull8 !== undefined) allStacks.push(['roomSeam+Lichen(8-stack)', roomFull8]);

    for (const [label, layers] of allStacks) {
      for (const [subName, subRgb] of baseSubstrates) {
        let cur = subRgb;
        for (let idx = 0; idx < layers.length; idx += 1) {
          const layer = layers[idx];
          if (layer === undefined) continue;
          cur = compositeRgbaOver(layer, cur);
          const lum = rgbLuminance(cur);
          expect(
            lum,
            `${label} step ${idx + 1}/${layers.length} over ${subName} L=${lum.toFixed(5)} <= 0.022`,
          ).toBeLessThanOrEqual(0.022);
          expect(
            lum,
            `${label} step ${idx + 1}/${layers.length} over ${subName} L < wallCap(${wallCapLum.toFixed(5)})`,
          ).toBeLessThan(wallCapLum);
          const { minCr, worstLabel } = worstContrastOverAll19(cur);
          expect(
            minCr,
            `${label} step ${idx + 1}/${layers.length} over ${subName} worst CR=${minCr.toFixed(3)} (${worstLabel}) >= 4.5`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }

    // Even under peak 3-layer 2F mist + unlit halo + vignette over floorBase + 3-stack corridor lichen:
    // L <= 0.024 and CR >= 4.5:1 across all 19 foregrounds x Normal + Machado P/D/T.
    if (corrLic3 !== undefined) {
      let base3 = floorBaseRgb;
      for (const layer of corrLic3) {
        base3 = compositeRgbaOver(layer, base3);
      }
      const mistA = blendRgb(hexToRgb(STELE_MIST_RIBBON_PIGMENT), base3, 0.065);
      const mistAB = blendRgb(hexToRgb(STELE_MIST_FILAMENT_PIGMENT), mistA, 0.016);
      const plusUnlit = blendRgb(hexToRgb(p2.accentMid), mistAB, 0.024);
      const vigMid = blendRgb(hexToRgb(p2.accentMid), plusUnlit, 0.035);
      const vigDark = blendRgb(hexToRgb(p2.accentDark), plusUnlit, 0.12);
      for (const [tag, bg] of [
        ['corrLichen3+atmo+vigMid', vigMid],
        ['corrLichen3+atmo+vigDark', vigDark],
      ] as const) {
        const lum = rgbLuminance(bg);
        expect(lum, `${tag} L=${lum.toFixed(5)} <= 0.024`).toBeLessThanOrEqual(0.024);
        const { minCr, worstLabel } = worstContrastOverAll19(bg);
        expect(minCr, `${tag} CR=${minCr.toFixed(3)} (${worstLabel}) >= 4.5`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('3. keeps 2F wall-cap pediment relief moss-celadon cohesive (zero frost-aqua, H in [120°, 155°], >= 35° from frost-aqua) with Tier-1 zero-churn', () => {
    const capRgb = hexToRgb(p2.wallCap);
    const backingRgb = blendRgb(hexToRgb(p2.wallShadowInk), capRgb, 0.42);
    const capLum = rgbLuminance(capRgb);
    const rimLum = relativeLuminance(p2.wallRimColor);
    const frostHue = rgbToHue(hexToRgb(p2.accentBright));

    const pedProbe = createProbe();
    drawThemedWallCapRelief(pedProbe.ctx, theme2, 0, 0, 48, 48 * 0.68, 1, 1);
    expect(pedProbe.getSaveDepth()).toBe(0);

    const nonStonePrefixes = new Set(
      [p2.wallShadowInk, p2.crackInk, p2.wallTrimSubtle, p2.wallTrimStrong].map((hex) => {
        const rgb = hexToRgb(hex);
        return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b},`;
      }),
    );
    const patinaStyles = pedProbe.styles.filter((s) => {
      if (!s.startsWith('rgba(')) return false;
      for (const pref of nonStonePrefixes) {
        if (s.startsWith(pref)) return false;
      }
      return true;
    });

    // Pediment must still emit 3 subdued moss-celadon patina layers (wash, bar/arch, ledge catchlight)
    expect(patinaStyles).toHaveLength(3);
    for (const s of patinaStyles) {
      expect(containsFrostAqua(s), `pediment patina ${s} must not be frost-aqua`).toBe(false);
      const rgba = parseRgbaOrNull(s);
      expect(rgba).not.toBeNull();
      if (rgba === null) continue;
      const hue = rgbToHue(rgba);
      expect(hue, `pediment patina ${s} hue=${hue.toFixed(1)}° >= 120°`).toBeGreaterThanOrEqual(120);
      expect(hue, `pediment patina ${s} hue=${hue.toFixed(1)}° <= 155°`).toBeLessThanOrEqual(155);
      expect(
        circularHueGap(hue, frostHue),
        `pediment patina ${s} hue gap from frost-aqua >= 35°`,
      ).toBeGreaterThanOrEqual(35);

      const comp = compositeRgbaOver(rgba, backingRgb);
      const lum = rgbLuminance(comp);
      expect(lum, `pediment patina ${s} over backing stays below wallCap`).toBeLessThan(capLum);
      expect(lumContrastRatio(rimLum, lum), `wallRim vs pediment patina ${s} >= 4.5`).toBeGreaterThanOrEqual(4.5);
    }

    // Zero Tier-2 WITH_ALPHA_CACHE Map.set / Map.delete churn across 2F rooms, corridors, and pediments
    const setSpy = vi.spyOn(Map.prototype, 'set');
    const delSpy = vi.spyOn(Map.prototype, 'delete');
    try {
      for (let i = 0; i < 8; i += 1) {
        const rProbe = createProbe();
        drawThemedFloorSurface(rProbe.ctx, theme2, i, 2, 0, 0, 48, 'none');
        const cProbe = createProbe();
        drawThemedFloorSurface(cProbe.ctx, theme2, 4 + i, 3, 0, 0, 48, 'horizontal');
        const wProbe = createProbe();
        drawThemedWallCapRelief(wProbe.ctx, theme2, 0, 0, 48, 48 * 0.68, 1, i & 1);
      }
      expect(setSpy, '2F terrain draws must trigger 0 Tier-2 WITH_ALPHA_CACHE Map.set writes').not.toHaveBeenCalled();
      expect(delSpy, '2F terrain draws must trigger 0 Tier-2 WITH_ALPHA_CACHE Map.delete evictions').not.toHaveBeenCalled();
    } finally {
      setSpy.mockRestore();
      delSpy.mockRestore();
    }
  });
});

// =============================================================================
// 2. @mon-core [R128-5][P2] — drawSpecialRoomSurroundingInlay TOCTOU & Frozen Dash
// =============================================================================

describe('@mon-core [R128-5][P2]: drawSpecialRoomSurroundingInlay single-read theme.floor & frozen EMPTY_INLAY_LINE_DASH', () => {
  it('1. reads theme.floor at most once (eliminating TOCTOU crash when a non-idempotent getter mutates after validation) across all 6 framed markers', () => {
    const base2 = FLOOR_THEMES[2];

    for (const marker of FRAMED_MARKERS) {
      let floorReads = 0;
      const toctouTheme: FloorThemeSpec = {
        get floor() {
          floorReads += 1;
          return (floorReads === 1 ? 2 : 999) as FloorThemeSpec['floor'];
        },
        id: base2.id,
        title: base2.title,
        englishTitle: base2.englishTitle,
        motif: base2.motif,
        palette: base2.palette,
      };

      const canonical = createProbe();
      const guarded = createProbe();
      drawSpecialRoomSurroundingInlay(canonical.ctx, base2, marker, 0, -1, 0, 0, 48);
      expect(() =>
        drawSpecialRoomSurroundingInlay(guarded.ctx, toctouTheme, marker, 0, -1, 0, 0, 48),
      ).not.toThrow();

      expect(floorReads, `${marker}: theme.floor must be read exactly once`).toBe(1);
      expect(guarded.getSaveDepth()).toBe(0);
      expect(guarded.ops, `${marker}: TOCTOU single-read output must match canonical FLOOR_THEMES[2]`).toEqual(
        canonical.ops,
      );
    }

    // Also test non-idempotent getter returning undefined on 2nd read & throwing on 2nd read
    for (const secondMode of ['undefined', 'throw'] as const) {
      let reads = 0;
      const hostileTheme: FloorThemeSpec = {
        get floor() {
          reads += 1;
          if (reads === 1) return 3;
          if (secondMode === 'throw') throw new Error('second floor read boom');
          return undefined as unknown as FloorThemeSpec['floor'];
        },
        id: FLOOR_THEMES[3].id,
        title: FLOOR_THEMES[3].title,
        englishTitle: FLOOR_THEMES[3].englishTitle,
        motif: FLOOR_THEMES[3].motif,
        palette: FLOOR_THEMES[3].palette,
      };
      const rec = createProbe();
      expect(() =>
        drawSpecialRoomSurroundingInlay(rec.ctx, hostileTheme, 'vault', 1, 1, 0, 0, 48),
      ).not.toThrow();
      expect(reads, `secondMode=${secondMode}: theme.floor read exactly once`).toBe(1);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.paints.length).toBeGreaterThan(0);
    }

    // Throwing getters on theme.floor / theme.motif / theme.palette safely 0-op without touching ctx
    const throwingFloorTheme = {
      get floor() {
        throw new Error('floor getter boom');
      },
      motif: base2.motif,
      palette: base2.palette,
    } as unknown as FloorThemeSpec;
    const throwingPaletteTheme = {
      floor: 2,
      motif: base2.motif,
      get palette() {
        throw new Error('palette getter boom');
      },
    } as unknown as FloorThemeSpec;
    for (const badTheme of [throwingFloorTheme, throwingPaletteTheme]) {
      const rec = createProbe();
      expect(() =>
        drawSpecialRoomSurroundingInlay(rec.ctx, badTheme, 'relic', -1, 0, 0, 0, 48),
      ).not.toThrow();
      expect(rec.ops).toHaveLength(0);
      expect(rec.getSaveDepth()).toBe(0);
    }
  });

  it('2. passes a frozen empty array to ctx.setLineDash so hostile/mutating canvas mocks cannot corrupt shared EMPTY_INLAY_LINE_DASH state', () => {
    // Normal probe captures dash array -> must be frozen and empty
    const cleanProbe = createProbe();
    drawSpecialRoomSurroundingInlay(cleanProbe.ctx, FLOOR_THEMES[2], 'vault', 0, -1, 0, 0, 48);
    expect(cleanProbe.capturedDashes.length).toBe(1);
    const dashArg = cleanProbe.capturedDashes[0];
    expect(Array.isArray(dashArg)).toBe(true);
    expect(Object.isFrozen(dashArg), 'EMPTY_INLAY_LINE_DASH must be Object.freeze([])').toBe(true);
    expect((dashArg as readonly number[]).length).toBe(0);
    expect(() => {
      (dashArg as number[]).push(42);
    }).toThrow(TypeError);
    expect((dashArg as readonly number[]).length).toBe(0);

    // Hostile canvas mock that attempts to mutate the dash argument inside setLineDash
    const mutatingProbe = createProbe({ mutateDash: true });
    expect(() =>
      drawSpecialRoomSurroundingInlay(mutatingProbe.ctx, FLOOR_THEMES[2], 'altar', 1, 0, 0, 0, 48),
    ).not.toThrow();
    expect(mutatingProbe.getSaveDepth()).toBe(0);
    expect(mutatingProbe.paints.length).toBeGreaterThan(0);

    // Subsequent clean call still receives an uncorrupted empty frozen dash array
    const afterProbe = createProbe();
    drawSpecialRoomSurroundingInlay(afterProbe.ctx, FLOOR_THEMES[2], 'boss', -1, -1, 0, 0, 48);
    expect(afterProbe.capturedDashes).toHaveLength(1);
    const afterDash = afterProbe.capturedDashes[0];
    expect(Object.isFrozen(afterDash)).toBe(true);
    expect(afterDash).toEqual([]);
  });

  it('3. enforces static redline hygiene across src/render/floorThemes.ts', () => {
    const src = fs.readFileSync(path.resolve('src/render/floorThemes.ts'), 'utf8');
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

    const bannedBlur = 'shadow' + 'Blur';
    const bannedAlphaRe = new RegExp('\\.' + 'global' + 'Alpha\\b');
    const tsIgnore = '@' + 'ts-ignore';
    const tsExpect = '@' + 'ts-expect-error';
    const eslintDis = 'eslint-' + 'disable';

    expect(codeOnly.includes(bannedBlur)).toBe(false);
    expect(bannedAlphaRe.test(codeOnly)).toBe(false);
    expect(/:\s*any\b|\bas\s+any\b/.test(codeOnly)).toBe(false);
    expect(src.includes(tsIgnore)).toBe(false);
    expect(src.includes(tsExpect)).toBe(false);
    expect(src.includes(eslintDis)).toBe(false);
    const postfixBangRe = new RegExp('[\\w)\\]]' + '!\\s*[.[,;)]');
    expect(postfixBangRe.test(codeOnly)).toBe(false);

    const lower = src.toLowerCase();
    const forbidden = [
      decodeCodes([112, 111, 107, 101, 109, 111, 110]),
      decodeCodes([112, 111, 107, 233, 109, 111, 110]),
      decodeCodes([112, 111, 107, 101]),
      decodeCodes([112, 111, 99, 107, 101, 116, 32, 109, 111, 110, 115, 116, 101, 114]),
      decodeCodes([31934, 28789, 29699]),
      decodeCodes([22823, 24072, 29699]),
    ];
    for (const term of forbidden) {
      expect(lower.includes(term)).toBe(false);
    }
  });
});
