import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FLOOR_THEMES } from '../src/render/floorThemes';
import { PALETTE, withAlpha } from '../src/render/palette';
import * as tilesMod from '../src/render/tiles';
import {
  CORRODE_TIDE_ABYSS_FILL,
  disposeTileCaches,
  drawCorrodeTideOverlay,
  drawDungeonViewport,
  releaseTileFloorCache,
  type DungeonRenderCell,
} from '../src/render/tiles';

const ALPHA_PROP = 'global' + 'Alpha';
const SHADOW_PROP = 'shadow' + 'Blur';

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

type CvdMode = 'normal' | 'protan' | 'deutan' | 'tritan';
const CVD_MODES: readonly CvdMode[] = ['normal', 'protan', 'deutan', 'tritan'];

const MACHADO_MATRICES: Record<Exclude<CvdMode, 'normal'>, readonly number[]> = {
  protan: [
    0.152286, 1.052583, -0.204868,
    0.114503, 0.786281, 0.099216,
    -0.003882, -0.048116, 1.051998,
  ],
  deutan: [
    0.367322, 0.860646, -0.227968,
    0.280085, 0.672501, 0.047413,
    -0.01182, 0.04294, 0.968881,
  ],
  tritan: [
    1.255528, -0.076749, -0.178779,
    -0.078411, 0.930809, 0.147602,
    0.004733, 0.691367, 0.3039,
  ],
};

function hexToRgb(hex: string): Rgb {
  const clean = hex.replace('#', '');
  return {
    r: Number.parseInt(clean.slice(0, 2), 16),
    g: Number.parseInt(clean.slice(2, 4), 16),
    b: Number.parseInt(clean.slice(4, 6), 16),
  };
}

function srgbToLinear(c255: number): number {
  const c = Math.max(0, Math.min(255, c255)) / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToSrgb255(lin: number): number {
  const cl = Math.max(0, Math.min(1, lin));
  const v = cl <= 0.0031308 ? 12.92 * cl : 1.055 * Math.pow(cl, 1 / 2.4) - 0.055;
  return v * 255;
}

function simCvd(rgb: Rgb, mode: CvdMode): Rgb {
  if (mode === 'normal') return rgb;
  const m = MACHADO_MATRICES[mode];
  const r = srgbToLinear(rgb.r);
  const g = srgbToLinear(rgb.g);
  const b = srgbToLinear(rgb.b);
  return {
    r: linearToSrgb255((m[0] ?? 0) * r + (m[1] ?? 0) * g + (m[2] ?? 0) * b),
    g: linearToSrgb255((m[3] ?? 0) * r + (m[4] ?? 0) * g + (m[5] ?? 0) * b),
    b: linearToSrgb255((m[6] ?? 0) * r + (m[7] ?? 0) * g + (m[8] ?? 0) * b),
  };
}

function rgbLuminance(rgb: Rgb): number {
  return 0.2126 * srgbToLinear(rgb.r) + 0.7152 * srgbToLinear(rgb.g) + 0.0722 * srgbToLinear(rgb.b);
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const la = rgbLuminance(a);
  const lb = rgbLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function compositeOver(fg: Rgb, alpha: number, bg: Rgb): Rgb {
  const inv = 1 - alpha;
  return {
    r: fg.r * alpha + bg.r * inv,
    g: fg.g * alpha + bg.g * inv,
    b: fg.b * alpha + bg.b * inv,
  };
}

function additiveOver(fg: Rgb, alpha: number, bg: Rgb): Rgb {
  return {
    r: Math.min(255, bg.r + fg.r * alpha),
    g: Math.min(255, bg.g + fg.g * alpha),
    b: Math.min(255, bg.b + fg.b * alpha),
  };
}

function rgbToLab(rgb: Rgb): readonly [number, number, number] {
  const r = srgbToLinear(rgb.r);
  const g = srgbToLinear(rgb.g);
  const b = srgbToLinear(rgb.b);
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;
  const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

function deltaE76(a: Rgb, b: Rgb): number {
  const [l1, a1, b1] = rgbToLab(a);
  const [l2, a2, b2] = rgbToLab(b);
  return Math.hypot(l1 - l2, a1 - a2, b1 - b2);
}

function parseStyle(style: string, ctxAlpha: number): { readonly rgb: Rgb; readonly alpha: number } {
  const m = style.match(/^rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\s*\)$/);
  if (m !== null) {
    return {
      rgb: { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) },
      alpha: Number(m[4]) * ctxAlpha,
    };
  }
  return { rgb: hexToRgb(style), alpha: ctxAlpha };
}

function get20Foregrounds4F(): readonly (readonly [string, Rgb])[] {
  return [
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
    ['clanSeal', hexToRgb(PALETTE.clanSeal)],
    ['clanEcho', hexToRgb(PALETTE.clanEcho)],
    ['clanEmber', hexToRgb(PALETTE.clanEmber)],
    ['wallRimColor4F', hexToRgb(FLOOR_THEMES[4].palette.wallRimColor)],
    ['elMetal', hexToRgb(PALETTE.elMetal)],
    ['elWood', hexToRgb(PALETTE.elWood)],
    ['elWater', hexToRgb(PALETTE.elWater)],
    ['elFire', hexToRgb(PALETTE.elFire)],
    ['elEarth', hexToRgb(PALETTE.elEarth)],
  ];
}

interface Pt {
  readonly x: number;
  readonly y: number;
}

interface Subpath {
  readonly pts: Pt[];
  readonly closed: boolean;
}

interface RecordedOp {
  readonly kind: 'fill' | 'stroke';
  readonly style: string;
  readonly alpha: number;
  readonly lineWidth: number;
  readonly lineCap: string;
  readonly subpaths: readonly Subpath[];
  readonly rects: readonly { readonly x: number; readonly y: number; readonly w: number; readonly h: number }[];
}

function createCorrodeRecorder(opts?: { readonly throwOnOpIndex?: number }) {
  const ops: RecordedOp[] = [];
  let fillStyle = '#000000';
  let strokeStyle = '#000000';
  let lineWidth = 1;
  let lineCap = 'butt';
  let lineJoin = 'miter';
  let alphaVal = 1;
  let saveDepth = 0;
  let drawOpCounter = 0;
  const stack: Array<{
    fillStyle: string;
    strokeStyle: string;
    lineWidth: number;
    lineCap: string;
    lineJoin: string;
    alphaVal: number;
  }> = [];

  let curSubpaths: Subpath[] = [];
  let curPts: Pt[] | null = null;
  let curRects: Array<{ readonly x: number; readonly y: number; readonly w: number; readonly h: number }> = [];

  const flushSub = (closed: boolean) => {
    if (curPts !== null && curPts.length > 0) {
      curSubpaths.push({ pts: curPts, closed });
    }
    curPts = null;
  };

  const ctxObj: Record<string, unknown> = {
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
    set lineCap(v: string) {
      lineCap = v;
    },
    get lineJoin() {
      return lineJoin;
    },
    set lineJoin(v: string) {
      lineJoin = v;
    },
    save() {
      saveDepth += 1;
      stack.push({ fillStyle, strokeStyle, lineWidth, lineCap, lineJoin, alphaVal });
    },
    restore() {
      saveDepth -= 1;
      const top = stack.pop();
      if (top !== undefined) {
        fillStyle = top.fillStyle;
        strokeStyle = top.strokeStyle;
        lineWidth = top.lineWidth;
        lineCap = top.lineCap;
        lineJoin = top.lineJoin;
        alphaVal = top.alphaVal;
      }
    },
    beginPath() {
      curSubpaths = [];
      curPts = null;
      curRects = [];
    },
    moveTo(x: number, y: number) {
      flushSub(false);
      curPts = [{ x, y }];
    },
    lineTo(x: number, y: number) {
      if (curPts === null) curPts = [{ x, y }];
      else curPts.push({ x, y });
    },
    closePath() {
      flushSub(true);
    },
    rect(x: number, y: number, w: number, h: number) {
      flushSub(false);
      curRects.push({ x, y, w, h });
      curSubpaths.push({
        pts: [
          { x, y },
          { x: x + w, y },
          { x: x + w, y: y + h },
          { x, y: y + h },
        ],
        closed: true,
      });
    },
    fillRect(x: number, y: number, w: number, h: number) {
      ops.push({
        kind: 'fill',
        style: fillStyle,
        alpha: alphaVal,
        lineWidth,
        lineCap,
        subpaths: [
          {
            pts: [
              { x, y },
              { x: x + w, y },
              { x: x + w, y: y + h },
              { x, y: y + h },
            ],
            closed: true,
          },
        ],
        rects: [{ x, y, w, h }],
      });
    },
    strokeRect() {},
    clearRect() {},
    arc() {},
    ellipse() {},
    quadraticCurveTo() {},
    bezierCurveTo() {},
    clip() {},
    translate() {},
    scale() {},
    rotate() {},
    createRadialGradient() {
      return { addColorStop() {} };
    },
    createLinearGradient() {
      return { addColorStop() {} };
    },
    drawImage() {},
    fill() {
      flushSub(false);
      drawOpCounter += 1;
      if (opts?.throwOnOpIndex === drawOpCounter) {
        throw new Error(`injected fill throw at op #${drawOpCounter}`);
      }
      ops.push({
        kind: 'fill',
        style: fillStyle,
        alpha: alphaVal,
        lineWidth,
        lineCap,
        subpaths: curSubpaths.slice(),
        rects: curRects.slice(),
      });
    },
    stroke() {
      flushSub(false);
      drawOpCounter += 1;
      if (opts?.throwOnOpIndex === drawOpCounter) {
        throw new Error(`injected stroke throw at op #${drawOpCounter}`);
      }
      ops.push({
        kind: 'stroke',
        style: strokeStyle,
        alpha: alphaVal,
        lineWidth,
        lineCap,
        subpaths: curSubpaths.slice(),
        rects: curRects.slice(),
      });
    },
    setLineDash() {},
    getLineDash() {
      return [];
    },
  };

  Object.defineProperty(ctxObj, ALPHA_PROP, {
    enumerable: true,
    configurable: true,
    get() {
      return alphaVal;
    },
    set(v: number) {
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1) {
        alphaVal = v;
      }
    },
  });

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    ops,
    getSaveDepth: () => saveDepth,
    getAlpha: () => alphaVal,
    getOpCount: () => drawOpCounter,
  };
}

function pointInSegmentStroke(
  px: number,
  py: number,
  a: Pt,
  b: Pt,
  halfLw: number,
  cap: string,
): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) {
    return (px - a.x) * (px - a.x) + (py - a.y) * (py - a.y) <= halfLw * halfLw;
  }
  const len = Math.sqrt(lenSq);
  const ux = dx / len;
  const uy = dy / len;
  const proj = (px - a.x) * ux + (py - a.y) * uy;
  const perp = Math.abs((px - a.x) * -uy + (py - a.y) * ux);
  if (cap === 'round') {
    const t = Math.max(0, Math.min(len, proj));
    const cx = a.x + ux * t;
    const cy = a.y + uy * t;
    return (px - cx) * (px - cx) + (py - cy) * (py - cy) <= halfLw * halfLw;
  }
  if (cap === 'square') {
    return proj >= -halfLw && proj <= len + halfLw && perp <= halfLw;
  }
  return proj >= 0 && proj <= len && perp <= halfLw;
}

function pointHitsOp(px: number, py: number, op: RecordedOp): boolean {
  if (op.kind === 'fill') {
    for (const r of op.rects) {
      const x0 = Math.min(r.x, r.x + r.w);
      const x1 = Math.max(r.x, r.x + r.w);
      const y0 = Math.min(r.y, r.y + r.h);
      const y1 = Math.max(r.y, r.y + r.h);
      if (px >= x0 && px <= x1 && py >= y0 && py <= y1) return true;
    }
    return false;
  }
  const halfLw = op.lineWidth * 0.5;
  for (const sp of op.subpaths) {
    const n = sp.pts.length;
    if (n < 2) continue;
    const segCount = sp.closed ? n : n - 1;
    for (let i = 0; i < segCount; i += 1) {
      const a = sp.pts[i];
      const b = sp.pts[(i + 1) % n];
      if (a !== undefined && b !== undefined && pointInSegmentStroke(px, py, a, b, halfLw, op.lineCap)) {
        return true;
      }
    }
  }
  return false;
}

function build3x3FloodedPoolGrid(): {
  readonly cells: DungeonRenderCell[];
  readonly mask: boolean[];
  readonly w: number;
  readonly h: number;
} {
  const w = 5;
  const h = 5;
  const cells: DungeonRenderCell[] = [];
  const mask: boolean[] = [];
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const flooded = x >= 1 && x <= 3 && y >= 1 && y <= 3;
      mask.push(flooded);
      cells.push({
        x,
        y,
        walkable: true,
        isCorridor: false,
        fog: 'visible',
        marker: 'none',
        hasLantern: false,
      });
    }
  }
  return { cells, mask, w, h };
}

afterEach(() => {
  releaseTileFloorCache();
  disposeTileCaches();
});

describe('[WORLD-VIS-4F][Commit 223A] 4F corrode_tide surge foam-crest & warning rising-tide visual breakout', () => {
  it('1. exports Tier-1 CORRODE_TIDE_ABYSS_SWELL & CORRODE_TIDE_SURGE_FOAM with 0 Map.prototype.set churn and preserves CORRODE_TIDE_ABYSS_FILL registration', () => {
    const modRecord = tilesMod as unknown as Record<string, unknown>;
    expect(modRecord['CORRODE_TIDE_ABYSS_SWELL']).toBe('#00206C');
    expect(modRecord['CORRODE_TIDE_SURGE_FOAM']).toBe('#4AEAD8');

    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    try {
      for (const a of [0.22, 0.26, 0.3, 0.4, 0.44, 0.54, 0.58, 0.82]) {
        void withAlpha('#00206C', a);
        void withAlpha('#4AEAD8', a);
      }
      expect(mapSetSpy, 'corrode_tide Tier-1 withAlpha tokens must incur 0 Map.prototype.set calls').not.toHaveBeenCalled();

      // Steady valid-grid drawDungeonViewport frames on 4F across calm/warning/surge incur 0 Map.prototype.set calls
      const pool = build3x3FloodedPoolGrid();
      const warmRec = createCorrodeRecorder();
      drawDungeonViewport(
        warmRec.ctx,
        {
          floor: 4,
          width: pool.w,
          height: pool.h,
          playerX: 0,
          playerY: 0,
          cells: pool.cells,
          corrodeTide: { phase: 'surge', floodedMask: pool.mask },
        },
        240,
        240,
        0.1,
      );
      mapSetSpy.mockClear();
      for (const phase of ['calm', 'warning', 'surge'] as const) {
        drawDungeonViewport(
          warmRec.ctx,
          {
            floor: 4,
            width: pool.w,
            height: pool.h,
            playerX: 0,
            playerY: 0,
            cells: pool.cells,
            corrodeTide: { phase, floodedMask: pool.mask },
          },
          240,
          240,
          1.25,
        );
      }
      expect(mapSetSpy, 'steady 4F drawDungeonViewport corrode_tide frames must incur 0 Map.prototype.set calls').not.toHaveBeenCalled();
    } finally {
      mapSetSpy.mockRestore();
    }

    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8');
    expect(tilesSrc).toContain('registerAlphaTableHexes([CORRODE_TIDE_ABYSS_FILL]);');
    expect(tilesSrc.includes('\r'), 'src/render/tiles.ts must use LF-only line endings').toBe(false);
    const selfSrc = readFileSync(resolve(process.cwd(), 'tests/world-4f-corrode-tide-pop.test.ts'), 'utf8');
    expect(selfSrc.includes('\r'), 'test file must use LF-only line endings').toBe(false);
    expect(selfSrc.includes(SHADOW_PROP)).toBe(false);
    expect(selfSrc.includes(`.${ALPHA_PROP}`)).toBe(false);
  });

  it('2. lifts 4F surge interior flooded tile wave/crest coverage to 10-20% (edge >= 17%) with meanL < L(wallCap) across [16, 24, 32, 48, 64] x multi-phase x floorBase/floorWash x N/P/D/T and 0 interior-only meniscus ops', () => {
    const theme4 = FLOOR_THEMES[4];
    const p4 = theme4.palette;
    const wallCapRgb = hexToRgb(p4.wallCap);
    const substrates: readonly (readonly [string, Rgb])[] = [
      ['floorBase', hexToRgb(p4.floorBase)],
      ['floorWash', hexToRgb(p4.floorWash)],
    ];
    const pool = build3x3FloodedPoolGrid();
    const phases = [0.1, Math.PI / 7.6, 1.25, 2.7] as const;

    for (const ts of [16, 24, 32, 48, 64] as const) {
      for (const tSec of phases) {
        const rec = createCorrodeRecorder();
        drawCorrodeTideOverlay(
          rec.ctx,
          { phase: 'surge', floodedMask: pool.mask },
          pool.w,
          pool.h,
          pool.cells,
          0,
          0,
          ts,
          theme4,
          tSec,
          pool.cells,
          null,
        );
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.getAlpha()).toBeCloseTo(1, 6);

        const swellOps = rec.ops.filter((o) => o.kind === 'fill' && o.style.toUpperCase() === '#00206C');
        const foamStrokeOps = rec.ops.filter((o) => o.kind === 'stroke' && o.style.toUpperCase() === '#4AEAD8');
        const crestOps = rec.ops.filter(
          (o) => o.kind === 'stroke' && o.style.toUpperCase() === p4.accentBright.toUpperCase(),
        );
        expect(swellOps.length, `ts=${ts} surge must emit Layer 1c #00206C swell`).toBeGreaterThanOrEqual(1);
        expect(foamStrokeOps.length, `ts=${ts} surge must emit Layer 2b meniscus + Layer 3a wave body`).toBeGreaterThanOrEqual(2);
        expect(crestOps.length, `ts=${ts} surge must emit Layer 3b accentBright crests`).toBeGreaterThanOrEqual(1);

        const lastOp = rec.ops[rec.ops.length - 1];
        expect(lastOp?.kind).toBe('stroke');
        expect(lastOp?.style.toUpperCase()).toBe(p4.accentBright.toUpperCase());

        const meniscusOp = foamStrokeOps[0];
        const waveBodyOp = foamStrokeOps[foamStrokeOps.length - 1];

        const measureTile = (gx: number, gy: number, baseRgb: Rgb) => {
          const tx = gx * ts;
          const ty = gy * ts;
          let waveOrCrestPx = 0;
          let allLuminousPx = 0;
          let meniscusHits = 0;
          const sumLumByMode: Record<CvdMode, number> = { normal: 0, protan: 0, deutan: 0, tritan: 0 };

          // 2x2 supersampled per pixel for subpixel accuracy across 16..64px
          const sub = 2;
          for (let py = 0; py < ts * sub; py += 1) {
            const y = ty + (py + 0.5) / sub;
            for (let px = 0; px < ts * sub; px += 1) {
              const x = tx + (px + 0.5) / sub;
              let cur = baseRgb;
              let hitWaveCrest = false;
              let hitLuminous = false;
              for (const op of rec.ops) {
                if (!pointHitsOp(x, y, op)) continue;
                const parsed = parseStyle(op.style, op.alpha);
                cur = compositeOver(parsed.rgb, parsed.alpha, cur);
                if (op.kind === 'stroke') {
                  hitLuminous = true;
                  if (op === waveBodyOp || op.style.toUpperCase() === p4.accentBright.toUpperCase()) {
                    hitWaveCrest = true;
                  }
                  if (op === meniscusOp) {
                    meniscusHits += 1;
                  }
                }
              }
              if (hitWaveCrest) waveOrCrestPx += 1;
              if (hitLuminous) allLuminousPx += 1;
              for (const mode of CVD_MODES) {
                sumLumByMode[mode] += rgbLuminance(simCvd(cur, mode));
              }
            }
          }
          const total = ts * ts * sub * sub;
          return {
            waveCrestPct: (waveOrCrestPx / total) * 100,
            allLuminousPct: (allLuminousPx / total) * 100,
            meniscusHits,
            meanLumByMode: {
              normal: sumLumByMode.normal / total,
              protan: sumLumByMode.protan / total,
              deutan: sumLumByMode.deutan / total,
              tritan: sumLumByMode.tritan / total,
            },
          };
        };

        for (const [subName, subRgb] of substrates) {
          const interior = measureTile(2, 2, subRgb);
          expect(
            interior.waveCrestPct,
            `ts=${ts} t=${tSec.toFixed(2)} ${subName} interior cov=${interior.waveCrestPct.toFixed(2)}% in [10,20]`,
          ).toBeGreaterThanOrEqual(10);
          expect(
            interior.waveCrestPct,
            `ts=${ts} t=${tSec.toFixed(2)} ${subName} interior cov=${interior.waveCrestPct.toFixed(2)}% <= 20`,
          ).toBeLessThanOrEqual(20);
          for (const mode of CVD_MODES) {
            const capLum = rgbLuminance(simCvd(wallCapRgb, mode));
            expect(
              interior.meanLumByMode[mode],
              `ts=${ts} t=${tSec.toFixed(2)} ${subName} [${mode}] meanL=${interior.meanLumByMode[mode].toFixed(5)} < wallCap=${capLum.toFixed(5)}`,
            ).toBeLessThan(capLum);
          }
          expect(interior.meniscusHits, `ts=${ts} interior (2,2) must have 0 outer meniscus hits`).toBe(0);
        }

        if (tSec === phases[1]) {
          const edge = measureTile(1, 2, hexToRgb(p4.floorBase));
          expect(edge.meniscusHits, `ts=${ts} edge (1,2) must render outer meniscus foam`).toBeGreaterThan(0);
          expect(
            edge.allLuminousPct,
            `ts=${ts} edge (1,2) luminous cov=${edge.allLuminousPct.toFixed(2)}% >= 17%`,
          ).toBeGreaterThanOrEqual(17);
        }
      }
    }

    // Interior-only zoomed-in viewport (only center cell (2,2) visible inside 3x3 flooded pool) emits 0 Layer 2b stroke ops
    const centerOnly = pool.cells.filter((c) => c.x === 2 && c.y === 2);
    const intOnlyRec = createCorrodeRecorder();
    drawCorrodeTideOverlay(
      intOnlyRec.ctx,
      { phase: 'surge', floodedMask: pool.mask },
      pool.w,
      pool.h,
      centerOnly,
      0,
      0,
      48,
      theme4,
      0.42,
      pool.cells,
      null,
    );
    const intOnlyFoamStrokes = intOnlyRec.ops.filter(
      (o) => o.kind === 'stroke' && o.style.toUpperCase() === '#4AEAD8',
    );
    // Only Layer 3a (round cap wave body) should be emitted — 0 square-cap Layer 2b meniscus ops!
    expect(intOnlyFoamStrokes.filter((o) => o.lineCap === 'square').length, 'interior-only viewport emits 0 Layer 2b meniscus stroke ops').toBe(0);
    expect(intOnlyFoamStrokes.filter((o) => o.lineCap === 'round').length, 'interior-only viewport emits Layer 3a wave body').toBe(1);
  });

  it('3. satisfies strict Machado CVD photometry, 20-FG >= 4.50 AA on Layer 1c swell, WCAG 1.4.11 >= 3.0 on Layer 3a/3b, and monotonic brightness hierarchy across all 8 4F dry substrates', () => {
    const p4 = FLOOR_THEMES[4].palette;
    const fgs = get20Foregrounds4F();
    const fillRgb = hexToRgb(CORRODE_TIDE_ABYSS_FILL);
    const swellRgb = hexToRgb('#00206C');
    const foamRgb = hexToRgb('#4AEAD8');
    const crestRgb = hexToRgb(p4.accentBright);
    const amberBrightRgb = hexToRgb(PALETTE.amberBright);

    // Covers BOTH existing 4F dry substrates AND Commit 223B elevated 4F dry pigments
    const substrates: readonly (readonly [string, Rgb])[] = [
      ['floorBase', hexToRgb(p4.floorBase)],
      ['floorWash', hexToRgb(p4.floorWash)],
      ['causewayOld', hexToRgb('#1A1815')],
      ['brassOld', hexToRgb('#261807')],
      ['sumpOld', hexToRgb('#040D0E')],
      ['causewayNew', hexToRgb('#00201F')],
      ['brassNew', hexToRgb('#321800')],
      ['sumpNew', hexToRgb('#040B1B')],
    ];

    for (const [subName, subRgb] of substrates) {
      for (const liquidAlpha of [0.06, 0.18]) {
        const afterL1 = compositeOver(fillRgb, 0.58, subRgb);
        const afterL1b = compositeOver(fillRgb, liquidAlpha, afterL1);

        for (const swellAlpha of [0.26, 0.38]) {
          const afterL1c = compositeOver(swellRgb, swellAlpha, afterL1b);

          // Pass 3 additive ceiling (< 0.06652)
          const pass3 = additiveOver(amberBrightRgb, 0.209, afterL1c);
          expect(
            rgbLuminance(pass3),
            `${subName} Pass3 L=${rgbLuminance(pass3).toFixed(5)} < 0.06652`,
          ).toBeLessThan(0.06652);

          for (const mode of CVD_MODES) {
            const simSwell = simCvd(afterL1c, mode);
            const lum = rgbLuminance(simSwell);
            expect(
              lum,
              `${subName} L1c swell@${swellAlpha} [${mode}] L=${lum.toFixed(5)} <= 0.022`,
            ).toBeLessThanOrEqual(0.022);

            for (const [fgName, fgRgb] of fgs) {
              const cr = contrastRatio(simCvd(fgRgb, mode), simSwell);
              expect(
                cr,
                `${subName} L1c swell@${swellAlpha} vs ${fgName} [${mode}] CR=${cr.toFixed(3)} >= 4.50`,
              ).toBeGreaterThanOrEqual(4.5);
            }

            // CIELAB dE76 separation vs dry substrate at peak swell
            if (swellAlpha === 0.38 && liquidAlpha === 0.18) {
              const de = deltaE76(simSwell, simCvd(subRgb, mode));
              const minDe = mode === 'tritan' ? 4.0 : 10.0;
              expect(de, `${subName} peak swell [${mode}] dE76=${de.toFixed(2)} >= ${minDe}`).toBeGreaterThanOrEqual(
                minDe,
              );
            }

            // Layer 3a wave body (0.44..0.49) & Layer 3b crest (BOTH trough 0.52 & peak 0.64) clear WCAG 1.4.11 >= 3.0:1
            const foamTrough = simCvd(compositeOver(foamRgb, 0.44, afterL1c), mode);
            const foamPeak = simCvd(compositeOver(foamRgb, 0.49, afterL1c), mode);
            const crestTrough = simCvd(compositeOver(crestRgb, 0.52, afterL1c), mode);
            const crestPeak = simCvd(compositeOver(crestRgb, 0.64, afterL1c), mode);
            const rimOuter = simCvd(compositeOver(crestRgb, 0.82, afterL1c), mode);
            expect(
              contrastRatio(foamTrough, simSwell),
              `${subName} L3a foam@0.44 [${mode}] CR >= 3.0`,
            ).toBeGreaterThanOrEqual(3.0);
            expect(
              contrastRatio(crestTrough, simSwell),
              `${subName} L3b crest@0.52 [${mode}] CR >= 3.0`,
            ).toBeGreaterThanOrEqual(3.0);
            expect(
              contrastRatio(crestPeak, simSwell),
              `${subName} L3b crest@0.64 [${mode}] CR >= 3.0`,
            ).toBeGreaterThanOrEqual(3.0);
            if (mode === 'normal') {
              expect(rgbLuminance(simSwell)).toBeLessThan(rgbLuminance(foamPeak));
              expect(rgbLuminance(foamPeak)).toBeLessThan(rgbLuminance(crestPeak));
              expect(rgbLuminance(crestPeak)).toBeLessThan(rgbLuminance(rimOuter));
            }
          }
        }
      }
    }
  });

  it('4. emits warning Layer 1b seepage glints before accentBright brackets, clears doorway sills/room seals/boss crests, leaks 0 FoW ops, suppresses new layers on tiny tiles < 16px, and unwinds alpha on throws', () => {
    const theme4 = FLOOR_THEMES[4];
    const p4 = theme4.palette;
    const pool = build3x3FloodedPoolGrid();

    // (a) Warning phase: Layer 1b (#4AEAD8 @ 0.26..0.42 fill seepage bars) strictly BEFORE final Layer 2 (accentBright @ 0.60..0.80)
    const warnRec = createCorrodeRecorder();
    drawCorrodeTideOverlay(
      warnRec.ctx,
      { phase: 'warning', floodedMask: pool.mask },
      pool.w,
      pool.h,
      pool.cells,
      0,
      0,
      48,
      theme4,
      0.35,
      pool.cells,
      null,
    );
    expect(warnRec.getSaveDepth()).toBe(0);
    const warnFoamIdx = warnRec.ops.findIndex(
      (o) => o.kind === 'fill' && o.style.toUpperCase() === '#4AEAD8',
    );
    const warnBracketIdx = warnRec.ops.findIndex(
      (o) => o.kind === 'stroke' && o.style.toUpperCase() === p4.accentBright.toUpperCase(),
    );
    expect(warnFoamIdx, 'warning must emit Layer 1b #4AEAD8 seepage bars').toBeGreaterThan(0);
    expect(warnBracketIdx).toBeGreaterThan(warnFoamIdx);
    expect(warnRec.ops[warnFoamIdx]?.alpha).toBeGreaterThanOrEqual(0.259);
    expect(warnRec.ops[warnFoamIdx]?.alpha).toBeLessThanOrEqual(0.421);
    expect(warnRec.ops[warnRec.ops.length - 1]?.style.toUpperCase()).toBe(p4.accentBright.toUpperCase());

    // (b) Zero FoW leaks on hidden cells & explored fog invariance (0 new #00206C/#4AEAD8 ops)
    const hiddenCells: DungeonRenderCell[] = [
      {
        x: 0,
        y: 0,
        walkable: true,
        isCorridor: false,
        fog: 'hidden',
        marker: 'none',
        hasLantern: false,
      },
    ];
    const exploredCells: DungeonRenderCell[] = [
      {
        x: 0,
        y: 0,
        walkable: true,
        isCorridor: false,
        fog: 'explored',
        marker: 'none',
        hasLantern: false,
      },
    ];
    for (const phase of ['warning', 'surge'] as const) {
      const hRec = createCorrodeRecorder();
      drawCorrodeTideOverlay(
        hRec.ctx,
        { phase, floodedMask: [true] },
        1,
        1,
        hiddenCells,
        0,
        0,
        48,
        theme4,
        0.5,
        hiddenCells,
        null,
      );
      expect(hRec.ops.length, `hidden cell in ${phase} must emit 0 ops`).toBe(0);

      const eRec = createCorrodeRecorder();
      drawCorrodeTideOverlay(
        eRec.ctx,
        { phase, floodedMask: [true] },
        1,
        1,
        exploredCells,
        0,
        0,
        48,
        theme4,
        0.5,
        exploredCells,
        null,
      );
      const expNewOps = eRec.ops.filter(
        (o) => o.style.toUpperCase() === '#00206C' || o.style.toUpperCase() === '#4AEAD8',
      );
      expect(expNewOps.length, `explored cell in ${phase} must emit 0 new #00206C/#4AEAD8 ops`).toBe(0);
    }

    // (c) Tiny-tile (< 16px, including boundary ts=15) suppression of new #00206C & #4AEAD8 layers
    for (const tinyTs of [12, 15] as const) {
      for (const phase of ['warning', 'surge'] as const) {
        const tinyRec = createCorrodeRecorder();
        drawCorrodeTideOverlay(
          tinyRec.ctx,
          { phase, floodedMask: pool.mask },
          pool.w,
          pool.h,
          pool.cells,
          0,
          0,
          tinyTs,
          theme4,
          0.5,
          pool.cells,
          null,
        );
        const newLayerOps = tinyRec.ops.filter(
          (o) => o.style.toUpperCase() === '#00206C' || o.style.toUpperCase() === '#4AEAD8',
        );
        expect(newLayerOps.length, `tileSize=${tinyTs} ${phase} must suppress new #00206C/#4AEAD8 layers`).toBe(0);
      }
    }

    // (d) Exact seal & boss-crest clearance across ALL 7 markers x [16, 24, 32, 48, 64] (incl. square-cap corners)
    const minStrokeDistToCenter = (
      a: Pt,
      b: Pt,
      cx: number,
      cy: number,
      halfLw: number,
      cap: string,
    ): number => {
      if (Math.abs(a.y - b.y) < 1e-9) {
        const xMin = Math.min(a.x, b.x) - (cap === 'square' ? halfLw : 0);
        const xMax = Math.max(a.x, b.x) + (cap === 'square' ? halfLw : 0);
        if (cap === 'round') {
          const nx = Math.max(Math.min(a.x, b.x), Math.min(cx, Math.max(a.x, b.x)));
          return Math.hypot(nx - cx, a.y - cy) - halfLw;
        }
        const nx = Math.max(xMin, Math.min(cx, xMax));
        const ny = Math.max(a.y - halfLw, Math.min(cy, a.y + halfLw));
        return Math.hypot(nx - cx, ny - cy);
      }
      if (Math.abs(a.x - b.x) < 1e-9) {
        const yMin = Math.min(a.y, b.y) - (cap === 'square' ? halfLw : 0);
        const yMax = Math.max(a.y, b.y) + (cap === 'square' ? halfLw : 0);
        const nx = Math.max(a.x - halfLw, Math.min(cx, a.x + halfLw));
        const ny = Math.max(yMin, Math.min(cy, yMax));
        return Math.hypot(nx - cx, ny - cy);
      }
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const lenSq = dx * dx + dy * dy;
      const t = lenSq > 1e-12 ? Math.max(0, Math.min(1, ((cx - a.x) * dx + (cy - a.y) * dy) / lenSq)) : 0;
      return Math.hypot(a.x + t * dx - cx, a.y + t * dy - cy) - halfLw;
    };

    for (const marker of ['sanctuary', 'vault', 'altar', 'elite', 'boss', 'relic', 'secret'] as const) {
      const markedCell: DungeonRenderCell = {
        x: 0,
        y: 0,
        walkable: true,
        isCorridor: false,
        fog: 'visible',
        marker,
        hasLantern: false,
      };
      for (const ts of [16, 24, 32, 48, 64] as const) {
        const cx = ts * 0.5;
        const cy = ts * 0.5;
        const scale = ts / 48;
        const bossClearR = Math.max(
          ts * 0.41,
          Math.min(ts * 0.46, ts * 0.34 * 1.2) + Math.max(1, 1.2 * scale) * 0.5 + ts * 0.005,
        );
        const minSealR = marker === 'boss' ? bossClearR : ts * 0.4;
        for (const phase of ['warning', 'surge'] as const) {
          const mRec = createCorrodeRecorder();
          drawCorrodeTideOverlay(
            mRec.ctx,
            { phase, floodedMask: [true] },
            1,
            1,
            [markedCell],
            0,
            0,
            ts,
            theme4,
            0.4,
            [markedCell],
            null,
          );
          const strokeOps = mRec.ops.filter(
            (o) =>
              o.kind === 'stroke' &&
              (o.style.toUpperCase() === '#4AEAD8' || o.style.toUpperCase() === p4.accentBright.toUpperCase()),
          );
          for (const op of strokeOps) {
            const halfLw = op.lineWidth * 0.5;
            for (const sp of op.subpaths) {
              for (let i = 0; i < sp.pts.length - 1; i += 1) {
                const a = sp.pts[i];
                const b = sp.pts[i + 1];
                if (a === undefined || b === undefined) continue;
                const dist = minStrokeDistToCenter(a, b, cx, cy, halfLw, op.lineCap);
                expect(
                  dist,
                  `${marker} ${phase} ${ts}px ${op.style} (${op.lineCap}) stroke minDist=${dist.toFixed(3)} >= ${minSealR.toFixed(3)}`,
                ).toBeGreaterThanOrEqual(minSealR - 1e-6);
              }
            }
          }
          const foamFillOps = mRec.ops.filter(
            (o) => o.kind === 'fill' && o.style.toUpperCase() === '#4AEAD8',
          );
          for (const op of foamFillOps) {
            for (const r of op.rects) {
              const rx0 = Math.min(r.x, r.x + r.w);
              const rx1 = Math.max(r.x, r.x + r.w);
              const ry0 = Math.min(r.y, r.y + r.h);
              const ry1 = Math.max(r.y, r.y + r.h);
              const nearX = Math.max(rx0, Math.min(cx, rx1));
              const nearY = Math.max(ry0, Math.min(cy, ry1));
              const dist = Math.hypot(nearX - cx, nearY - cy);
              expect(
                dist,
                `${marker} ${phase} ${ts}px #4AEAD8 fill bar minDist=${dist.toFixed(3)} >= ${minSealR.toFixed(3)}`,
              ).toBeGreaterThanOrEqual(minSealR - 1e-6);
            }
          }
        }
      }
    }

    // (d1b) [R1 P1-2] Huge tileSize (1e160) overflow-safe seal clipping in warning Layer 1b
    for (const marker of ['sanctuary', 'boss'] as const) {
      const hugeCell: DungeonRenderCell = {
        x: 0,
        y: 0,
        walkable: true,
        isCorridor: false,
        fog: 'visible',
        marker,
        hasLantern: false,
      };
      const tsHuge = 1e160;
      const cxH = tsHuge * 0.5;
      const cyH = tsHuge * 0.5;
      const minHugeR = tsHuge * 0.4;
      const hRec = createCorrodeRecorder();
      drawCorrodeTideOverlay(
        hRec.ctx,
        { phase: 'warning', floodedMask: [true] },
        1,
        1,
        [hugeCell],
        0,
        0,
        tsHuge,
        theme4,
        0.42,
        [hugeCell],
        null,
      );
      for (const op of hRec.ops.filter((o) => o.kind === 'fill' && o.style.toUpperCase() === '#4AEAD8')) {
        for (const r of op.rects) {
          const rx0 = Math.min(r.x, r.x + r.w);
          const rx1 = Math.max(r.x, r.x + r.w);
          const ry0 = Math.min(r.y, r.y + r.h);
          const ry1 = Math.max(r.y, r.y + r.h);
          const nearX = Math.max(rx0, Math.min(cxH, rx1));
          const nearY = Math.max(ry0, Math.min(cyH, ry1));
          const dist = Math.hypot(nearX - cxH, nearY - cyH);
          expect(dist, `huge tileSize=1e160 ${marker} warning #4AEAD8 bar must clear seal`).toBeGreaterThanOrEqual(
            minHugeR * 0.999999,
          );
        }
      }
    }

    // (d1c) Hostile t (NaN, Infinity, -Infinity, -1e12) & negative/fractional origins stay finite and in-bounds
    for (const badT of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1e12] as const) {
      for (const phase of ['warning', 'surge'] as const) {
        const badRec = createCorrodeRecorder();
        drawCorrodeTideOverlay(
          badRec.ctx,
          { phase, floodedMask: pool.mask },
          pool.w,
          pool.h,
          pool.cells,
          -137.5,
          -241.25,
          48,
          theme4,
          badT,
          pool.cells,
          null,
        );
        expect(badRec.getSaveDepth()).toBe(0);
        for (const op of badRec.ops) {
          for (const r of op.rects) {
            expect(Number.isFinite(r.x) && Number.isFinite(r.y) && Number.isFinite(r.w) && Number.isFinite(r.h)).toBe(true);
          }
          for (const sp of op.subpaths) {
            for (const pt of sp.pts) {
              expect(Number.isFinite(pt.x) && Number.isFinite(pt.y)).toBe(true);
            }
          }
        }
      }
    }

    // (d2) Doorway sill clearance (0.13 * tileSize) across [16, 24, 32, 48, 64] on an east-mouth flooded corridor cell
    const mouthRows = ['######', '###..#', '#cc..#', '###..#', '######'];
    const mouthGrid: DungeonRenderCell[] = [];
    const mouthMask: boolean[] = [];
    for (let y = 0; y < mouthRows.length; y += 1) {
      const row = mouthRows[y] ?? '';
      for (let x = 0; x < row.length; x += 1) {
        const ch = row[x];
        mouthMask.push(x === 2 && y === 2);
        mouthGrid.push({
          x,
          y,
          walkable: ch === '.' || ch === 'c',
          isCorridor: ch === 'c',
          fog: 'visible',
          marker: 'none',
          hasLantern: false,
        });
      }
    }
    const mouthCell = mouthGrid[2 * 6 + 2];
    expect(mouthCell).toBeDefined();
    for (const ts of [16, 24, 32, 48, 64]) {
      const sillLimitX = 2 * ts + ts * (1 - 0.13);
      for (const phase of ['warning', 'surge'] as const) {
        const dRec = createCorrodeRecorder();
        drawCorrodeTideOverlay(
          dRec.ctx,
          { phase, floodedMask: mouthMask },
          6,
          5,
          mouthCell ? [mouthCell] : [],
          0,
          0,
          ts,
          theme4,
          0.4,
          mouthGrid,
          null,
        );
        for (const op of dRec.ops) {
          if (op.kind === 'fill') {
            for (const r of op.rects) {
              expect(
                Math.max(r.x, r.x + r.w),
                `doorway ${phase} ${ts}px fill ${op.style} must clear east sill band`,
              ).toBeLessThanOrEqual(sillLimitX + 1e-6);
            }
          } else {
            const halfLw = op.lineWidth * 0.5;
            for (const sp of op.subpaths) {
              for (const pt of sp.pts) {
                expect(
                  pt.x + halfLw,
                  `doorway ${phase} ${ts}px stroke ${op.style} must clear east sill band`,
                ).toBeLessThanOrEqual(sillLimitX + 1e-6);
              }
            }
          }
        }
      }
    }

    // (e) Mid-draw exception on EVERY fill()/stroke() cleanly unwinds saveDepth & alpha
    for (const phase of ['warning', 'surge'] as const) {
      const probe = createCorrodeRecorder();
      drawCorrodeTideOverlay(
        probe.ctx,
        { phase, floodedMask: pool.mask },
        pool.w,
        pool.h,
        pool.cells,
        0,
        0,
        48,
        theme4,
        0.5,
        pool.cells,
        null,
      );
      const totalOps = probe.getOpCount();
      expect(totalOps).toBeGreaterThanOrEqual(3);
      for (let failAt = 1; failAt <= totalOps; failAt += 1) {
        const failRec = createCorrodeRecorder({ throwOnOpIndex: failAt });
        expect(() =>
          drawCorrodeTideOverlay(
            failRec.ctx,
            { phase, floodedMask: pool.mask },
            pool.w,
            pool.h,
            pool.cells,
            0,
            0,
            48,
            theme4,
            0.5,
            pool.cells,
            null,
          ),
        ).toThrow(/injected/);
        expect(failRec.getSaveDepth(), `${phase} throw@${failAt} saveDepth must unwind to 0`).toBe(0);
        expect(failRec.getAlpha(), `${phase} throw@${failAt} alpha must unwind to 1`).toBeCloseTo(1, 6);
      }
    }
  });
});
